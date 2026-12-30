/**
 * OpenAI / DeepSeek 兼容协议适配器
 *
 * 特性：
 * - 智能 endpoint 规范化（支持纯域名、任意版本路径、完整 /chat/completions）
 * - 纯域名 404 时自动回退 /chat/completions
 * - 响应体超时保护 + 外部 AbortSignal 取消
 * - 推理模型自动放大 max_tokens、省略 temperature、放宽超时
 * - 400 参数兼容重试（response_format / max_completion_tokens）
 * - 429 / 5xx 退避重试 1 次
 * - 模型列表拉取（listOpenAIModels）
 */

import {
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_MODEL_LIST_TIMEOUT_MS,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  LLMCallResult,
  OpenAIModelInfo,
  RequestTimeoutError,
  cleanJsonOutput,
  fetchTextWithTimeout,
  isUserAbortError,
  sanitizeApiKey,
  validateAIBaseUrl,
  sleepMs,
} from './types';

export interface NormalizedOpenAIEndpoint {
  primary: string;
  fallback?: string;
}

export function normalizeOpenAIEndpoint(raw?: string): NormalizedOpenAIEndpoint {
  validateAIBaseUrl(raw);
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { primary: `${DEFAULT_OPENAI_BASE_URL}/chat/completions` };
  }

  if (/\/chat\/completions$/i.test(trimmed)) {
    return { primary: trimmed };
  }

  let hasPathSegment = false;
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/, '');
    hasPathSegment = pathname.length > 0;
  } catch {
    // 非标准 URL（例如相对代理路径），按是否含额外路径段判断
    hasPathSegment = /\/[^/]+/.test(trimmed.replace(/^https?:\/\//i, ''));
  }

  if (hasPathSegment) {
    return { primary: `${trimmed}/chat/completions` };
  }

  return {
    primary: `${trimmed}/v1/chat/completions`,
    fallback: `${trimmed}/chat/completions`,
  };
}

export function resolveOpenAIModelsEndpoint(raw?: string): NormalizedOpenAIEndpoint {
  const chatEndpoint = normalizeOpenAIEndpoint(raw);
  return {
    primary: chatEndpoint.primary.replace(/\/chat\/completions$/i, '/models'),
    fallback: chatEndpoint.fallback
      ? chatEndpoint.fallback.replace(/\/chat\/completions$/i, '/models')
      : undefined,
  };
}

export function isReasoningModel(model: string): boolean {
  const raw = (model || '').trim();
  const base = raw.split('/').pop() || raw;
  return (
    /(reasoner|thinking|^(?:o1|o3|o4)(?:[-_]|$))/i.test(raw) ||
    /(reasoner|thinking|^(?:o1|o3|o4)(?:[-_]|$))/i.test(base)
  );
}

function extractOpenAIContent(data: any): string {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map((part: any) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('\n')
      .trim();
  }
  return '';
}

function formatOpenAIErrorMessage(status: number, rawText: string, model: string): string {
  let detail = (rawText || '').trim();
  try {
    const parsed = JSON.parse(rawText);
    if (parsed?.error?.message) detail = String(parsed.error.message).trim();
  } catch {}
  if (detail.length > 260) detail = detail.slice(0, 260) + '...';

  if (status === 401) {
    return `API Key 无效或鉴权失败 (401)${detail ? `：${detail}` : '，请检查密钥是否完整'}`;
  }
  if (status === 402) {
    return `账户余额不足 (402)${detail ? `：${detail}` : '，请充值后再试'}`;
  }
  if (status === 429) {
    return `请求限流或配额不足 (429) [${model}]${detail ? `：${detail}` : '，请稍后重试'}`;
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return `模型服务繁忙 (${status}) [${model}]${detail ? `：${detail}` : '，请稍后重试'}`;
  }
  return `AI 请求失败 (${status}) [${model}]${detail ? `：${detail}` : ''}`;
}

export interface CallOpenAIParams {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  responseFormat?: 'json' | 'text';
  signal?: AbortSignal;
}

export async function callOpenAI(params: CallOpenAIParams): Promise<LLMCallResult> {
  const apiKey = sanitizeApiKey(params.apiKey);
  if (!apiKey) {
    throw new Error('未配置 API Key，请在设置中填入 DeepSeek / OpenAI 密钥');
  }

  const model = (params.model || '').trim() || DEFAULT_OPENAI_MODEL;
  const reasoning = isReasoningModel(model);
  const wantJson = params.responseFormat !== 'text';
  const endpointInfo = normalizeOpenAIEndpoint(params.baseUrl);
  const baseTimeout = params.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  const effectiveTimeoutMs = reasoning ? Math.max(baseTimeout, 30000) : baseTimeout;
  const deadline = Date.now() + effectiveTimeoutMs;
  const rawMaxTokens = params.maxTokens ?? 512;
  const effectiveMaxTokens = reasoning
    ? Math.max(rawMaxTokens * 4, 2048)
    : rawMaxTokens;

  let endpoint = endpointInfo.primary;
  let triedEndpointFallback = false;
  let useResponseFormat = wantJson;
  let triedStripResponseFormat = false;
  let useMaxCompletionTokens = false;
  let triedMaxCompletionTokens = false;
  let triedTransientRetry = false;
  let appendJsonConstraint = false;

  const buildBody = (): string => {
    const userContent =
      wantJson && appendJsonConstraint
        ? `${params.userPrompt}\n\n请只返回严格合法的 JSON 对象，不要附加任何解释文字或 Markdown 代码块。`
        : params.userPrompt;

    const payload: Record<string, any> = {
      model,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: userContent },
      ],
    };

    if (!reasoning && typeof params.temperature === 'number') {
      payload.temperature = params.temperature;
    }
    if (useMaxCompletionTokens) {
      payload.max_completion_tokens = effectiveMaxTokens;
    } else {
      payload.max_tokens = effectiveMaxTokens;
    }
    if (useResponseFormat) {
      payload.response_format = { type: 'json_object' };
    }
    return JSON.stringify(payload);
  };

  for (let attempt = 0; attempt < 6; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < 500) throw new RequestTimeoutError(effectiveTimeoutMs);
    let res: { status: number; ok: boolean; text: string };
    try {
      res = await fetchTextWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: buildBody(),
        },
        remaining,
        params.signal
      );
    } catch (err) {
      if (isUserAbortError(err)) throw err;
      if (err instanceof RequestTimeoutError) {
        throw new Error(`AI 请求超时（${Math.round(err.timeoutMs / 1000)}s）[${model}]，请重试或切换更快的模型`);
      }
      throw new Error(`网络请求失败 [${model}]：${err instanceof Error ? err.message : '请检查网络或 Base URL'}`);
    }

    if (!res.ok) {
      if (res.status === 404 && endpointInfo.fallback && !triedEndpointFallback) {
        triedEndpointFallback = true;
        endpoint = endpointInfo.fallback;
        continue;
      }

      if (res.status === 400) {
        if (
          useResponseFormat &&
          !triedStripResponseFormat &&
          /response_format|json_object/i.test(res.text)
        ) {
          useResponseFormat = false;
          triedStripResponseFormat = true;
          appendJsonConstraint = true;
          continue;
        }
        if (
          !useMaxCompletionTokens &&
          !triedMaxCompletionTokens &&
          /max_completion_tokens/i.test(res.text)
        ) {
          useMaxCompletionTokens = true;
          triedMaxCompletionTokens = true;
          continue;
        }
      }

      if (
        !triedTransientRetry && deadline - Date.now() > 1500 &&
        (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504)
      ) {
        triedTransientRetry = true;
        await sleepMs(700, params.signal);
        continue;
      }

      throw new Error(formatOpenAIErrorMessage(res.status, res.text, model));
    }

    let data: any;
    try {
      data = JSON.parse(res.text);
    } catch {
      throw new Error(`AI 服务返回了非 JSON 响应 [${model}]，请检查 Base URL 是否正确`);
    }

    const content = extractOpenAIContent(data);
    if (!content) {
      const finishReason = data?.choices?.[0]?.finish_reason;
      const errMsg = data?.error?.message;
      const detail = [
        finishReason && `finish_reason=${finishReason}`,
        errMsg && `error=${String(errMsg).slice(0, 160)}`,
      ]
        .filter(Boolean)
        .join(', ');
      throw new Error(`大模型未返回有效文本 [${model}]${detail ? `（${detail}）` : ''}`);
    }

    return {
      text: wantJson ? cleanJsonOutput(content) : content,
      resolvedModel: typeof data?.model === 'string' && data.model.trim() ? data.model.trim() : model,
      fallbackUsed: false,
    };
  }

  throw new Error(`AI 请求重试次数已达上限 [${model}]，请稍后重试`);
}

export async function listOpenAIModels(params: {
  apiKey: string;
  baseUrl?: string;
  signal?: AbortSignal;
}): Promise<OpenAIModelInfo[]> {
  const apiKey = sanitizeApiKey(params.apiKey);
  if (!apiKey) throw new Error('请先填入 API Key');

  const endpoints = resolveOpenAIModelsEndpoint(params.baseUrl);
  let target = endpoints.primary;
  let triedFallback = false;

  const deadline = Date.now() + DEFAULT_MODEL_LIST_TIMEOUT_MS;
  for (let i = 0; i < 2; i++) {
    const remaining = deadline - Date.now();
    if (remaining < 500) throw new RequestTimeoutError(DEFAULT_MODEL_LIST_TIMEOUT_MS);
    const res = await fetchTextWithTimeout(
      target,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      },
      remaining,
      params.signal
    );

    if (!res.ok) {
      if (res.status === 404 && endpoints.fallback && !triedFallback) {
        triedFallback = true;
        target = endpoints.fallback;
        continue;
      }
      throw new Error(formatOpenAIErrorMessage(res.status, res.text, 'models'));
    }

    let data: any;
    try {
      data = JSON.parse(res.text);
    } catch {
      throw new Error('模型列表接口返回格式异常，请检查 Base URL');
    }

    const items = Array.isArray(data?.data) ? data.data : [];
    const seen = new Set<string>();
    const list: OpenAIModelInfo[] = [];
    for (const item of items) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push({
        id,
        ownedBy: typeof item?.owned_by === 'string' ? item.owned_by : undefined,
      });
    }
    list.sort((a, b) => a.id.localeCompare(b.id));
    return list;
  }

  return [];
}
