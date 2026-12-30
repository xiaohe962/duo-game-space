/**
 * 统一 AI 调用调度层（纯前端 BYOK 直连）
 *
 * 提供：
 * - callLLMWithMeta: 返回文本 + 实际命中模型 + 是否发生降级
 * - callLLM: 兼容旧调用方（返回纯文本）
 * - callAIJson<T>: 平衡括号 JSON 提取 + 可选校验 + 友好中文报错
 * - testAIConnection: 配置保存前的连通性探活测试
 */

import {
  AIProvider,
  AITestResult,
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_OPENAI_MODEL,
  LLMCallOptions,
  LLMCallResult,
  extractBalancedJson,
  isUserAbortError,
  normalizeGeminiModel,
  sanitizeApiKey,
} from './types';
import { getAIConfig } from './config';
import { callOpenAI, isReasoningModel } from './openaiAdapter';
import { callGemini } from './geminiAdapter';

export async function callLLMWithMeta(
  systemPrompt: string,
  userPrompt: string,
  temperature = 0.7,
  options?: LLMCallOptions
): Promise<LLMCallResult> {
  const config = getAIConfig(options?.pairCode);

  if (!config.apiKey || config.provider === 'none') {
    throw new Error('未配置 API Key，请点击右上角设置按钮填入 Gemini 或 DeepSeek 密钥');
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  const responseFormat = options?.responseFormat ?? 'json';

  if (config.provider === 'openai') {
    return callOpenAI({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model || DEFAULT_OPENAI_MODEL,
      systemPrompt,
      userPrompt,
      temperature,
      maxTokens: options?.maxTokens,
      timeoutMs,
      responseFormat,
      signal: options?.signal,
    });
  }

  if (config.provider === 'gemini') {
    return callGemini({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      systemPrompt,
      userPrompt,
      temperature,
      maxTokens: options?.maxTokens,
      timeoutMs,
      responseFormat,
      signal: options?.signal,
    });
  }

  throw new Error('未支持的大模型服务商');
}

export async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  temperature = 0.7,
  options?: LLMCallOptions
): Promise<string> {
  const result = await callLLMWithMeta(systemPrompt, userPrompt, temperature, options);
  return result.text;
}

export interface CallAIJsonParams<T> {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  pairCode?: string;
  signal?: AbortSignal;
  validate?: (data: unknown) => data is T;
}

export async function callAIJson<T = any>(params: CallAIJsonParams<T>): Promise<T> {
  const result = await callLLMWithMeta(
    params.systemPrompt,
    params.userPrompt,
    params.temperature ?? 0.7,
    {
      maxTokens: params.maxTokens,
      timeoutMs: params.timeoutMs,
      pairCode: params.pairCode,
      signal: params.signal,
      responseFormat: 'json',
    }
  );

  const jsonStr = extractBalancedJson(result.text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error('AI 返回的数据格式异常，请重试或切换模型');
  }

  if (params.validate && !params.validate(parsed)) {
    throw new Error('AI 返回的数据格式异常，请重试或切换模型');
  }

  return parsed as T;
}

function verifyTestResponse(text: string) {
  try {
    if (JSON.parse(extractBalancedJson(text))?.ok === true) return;
  } catch { /* 提示用户检查模型是否支持游戏需要的输出格式 */ }
  throw new Error('已连上服务，但模型没有按要求返回测试结果，请换个模型再试');
}

export async function testAIConnection(params: {
  provider: AIProvider;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  signal?: AbortSignal;
}): Promise<AITestResult> {
  const startedAt = Date.now();
  const cleanKey = sanitizeApiKey(params.apiKey);

  if (!cleanKey || params.provider === 'none') {
    return {
      ok: false,
      latencyMs: 0,
      error: '请先填入有效的 API Key',
    };
  }

  const systemPrompt = '你是一个连通性测试助手。';
  const userPrompt = '请直接返回 JSON：{"ok":true}';

  try {
    if (params.provider === 'openai') {
      const targetModel = params.model?.trim() || DEFAULT_OPENAI_MODEL;
      const reasoning = isReasoningModel(targetModel);
      const res = await callOpenAI({
        apiKey: cleanKey,
        baseUrl: params.baseUrl?.trim() || undefined,
        model: targetModel,
        systemPrompt,
        userPrompt,
        temperature: 0,
        maxTokens: reasoning ? 512 : 64,
        timeoutMs: reasoning ? 30000 : 12000,
        responseFormat: 'json',
        signal: params.signal,
      });
      verifyTestResponse(res.text);
      return {
        ok: true,
        latencyMs: Math.max(1, Date.now() - startedAt),
        resolvedModel: res.resolvedModel,
        fallbackUsed: false,
      };
    }

    if (params.provider === 'gemini') {
      const res = await callGemini({
        apiKey: cleanKey,
        baseUrl: params.baseUrl?.trim() || undefined,
        model: normalizeGeminiModel(params.model) || undefined,
        systemPrompt,
        userPrompt,
        temperature: 0,
        maxTokens: 64,
        timeoutMs: 12000,
        responseFormat: 'json',
        signal: params.signal,
      });
      verifyTestResponse(res.text);
      return {
        ok: true,
        latencyMs: Math.max(1, Date.now() - startedAt),
        resolvedModel: res.resolvedModel,
        fallbackUsed: res.fallbackUsed,
      };
    }

    return {
      ok: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      error: '未支持的大模型服务商',
    };
  } catch (err) {
    if (isUserAbortError(err)) {
      return {
        ok: false,
        latencyMs: Math.max(1, Date.now() - startedAt),
        error: '已取消测试',
      };
    }
    return {
      ok: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      error: err instanceof Error ? err.message : '连接测试失败，请检查密钥与网络',
    };
  }
}
