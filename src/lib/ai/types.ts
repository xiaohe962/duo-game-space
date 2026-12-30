/**
 * AI 核心公共类型、常量与纯客户端基础工具（零 Node 服务端依赖，兼容 static export）
 */

export type AIProvider = 'gemini' | 'openai' | 'none';

export type AIConfigScope = 'room' | 'personal';

export interface AIConfig {
  provider: AIProvider;
  apiKey: string;
  baseUrl?: string;
  model: string;
  updatedBy?: string;
  updatedAt?: string;
  ownerAccountId?: string;
  scope?: AIConfigScope;
}

export interface GeminiModelInfo {
  id: string;
  displayName: string;
}

export interface OpenAIModelInfo {
  id: string;
  ownedBy?: string;
}

export interface LLMCallOptions {
  maxTokens?: number;
  timeoutMs?: number;
  pairCode?: string;
  signal?: AbortSignal;
  responseFormat?: 'json' | 'text';
}

export interface LLMCallResult {
  text: string;
  resolvedModel: string;
  fallbackUsed: boolean;
}

export interface AITestResult {
  ok: boolean;
  latencyMs: number;
  resolvedModel?: string;
  fallbackUsed?: boolean;
  error?: string;
}

export interface AICandidateWord {
  name: string;
  note: string;
  difficulty?: string;
}

export interface AIDrawCandidateWord {
  name: string;
  theme: string;
  drawHint: string;
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface AIRecommendation {
  questions: Array<{ question: string; rationale: string }>;
}

export interface AIStageHint {
  direction: string;
  hint: string;
}

export type OffTrackStatus = 'effective' | 'possible_off_track' | 'insufficient_info';

export interface AIOffTrackResult {
  status: OffTrackStatus;
  rationale: string;
  source: 'ai' | 'heuristic';
  fallbackReason?: string;
}

export interface AIFactCheckResult {
  suggestedAnswer: 'yes' | 'no' | 'uncertain';
  explanation: string;
}

export interface OpenAIPreset {
  id: 'deepseek' | 'siliconflow' | 'openai' | 'custom';
  label: string;
  baseUrl: string;
  defaultModel: string;
}

export const DEFAULT_OPENAI_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_OPENAI_MODEL = 'deepseek-chat';
export const DEFAULT_LLM_TIMEOUT_MS = 15000;
export const DEFAULT_MODEL_LIST_TIMEOUT_MS = 8000;

export const OPENAI_PRESETS: readonly OpenAIPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    defaultModel: '',
  },
] as const;

export function sanitizeApiKey(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/[\s\u200B-\u200D\uFEFF]/g, '').replace(/^['"]+|['"]+$/g, '');
}

/** 禁止将凭证发送至未加密的远程端点。保留本机调试代理。 */
export function validateAIBaseUrl(raw?: string): void {
  if (!raw?.trim()) return;
  let url: URL;
  try { url = new URL(raw.trim()); }
  catch { throw new Error('请填写完整的 HTTPS 服务地址，或留空使用默认地址'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('远程服务地址必须使用 HTTPS');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('服务地址只需域名和路径，请移除账号、密码、查询参数和片段');
  }
}

export function normalizeGeminiModel(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return '';
  return trimmed.replace(/^models\//i, '').replace(/:generateContent$/i, '').trim();
}

export function normalizeGeminiBaseUrl(raw?: string): { origin: string; apiVersion: 'v1beta' | 'v1' } {
  validateAIBaseUrl(raw);
  let base = (raw || '').trim().replace(/\/+$/, '');
  if (!base) {
    return { origin: 'https://generativelanguage.googleapis.com', apiVersion: 'v1beta' };
  }
  base = base.replace(/\/models$/i, '').replace(/\/openai$/i, '').replace(/\/models$/i, '');
  if (/\/v1beta$/i.test(base)) {
    return { origin: base.replace(/\/v1beta$/i, ''), apiVersion: 'v1beta' };
  }
  if (/\/v1$/i.test(base)) {
    return { origin: base.replace(/\/v1$/i, ''), apiVersion: 'v1' };
  }
  return { origin: base, apiVersion: 'v1beta' };
}

export class RequestTimeoutError extends Error {
  timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`AI 请求超时（${Math.max(1, Math.round(timeoutMs / 1000))}s），请重试或切换更快的模型`);
    this.name = 'RequestTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class RequestAbortedError extends Error {
  constructor(message = '已取消 AI 请求') {
    super(message);
    this.name = 'RequestAbortedError';
  }
}

export function isUserAbortError(err: unknown): boolean {
  return err instanceof RequestAbortedError;
}

export function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new RequestAbortedError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RequestAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 合并超时与外部 AbortSignal，并将 `res.text()` 响应体读取纳入超时与取消控制
 */
export async function fetchTextWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<{ status: number; ok: boolean; text: string }> {
  if (externalSignal?.aborted) {
    throw new RequestAbortedError();
  }

  const effectiveTimeoutMs = Math.max(500, timeoutMs);
  if (typeof AbortController === 'undefined') {
    const res = await fetch(url, { ...init, redirect: 'error' });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  }

  const controller = new AbortController();
  let timedOut = false;
  let abortedByCaller = false;

  const onExternalAbort = () => {
    abortedByCaller = true;
    controller.abort();
  };

  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, effectiveTimeoutMs);

  try {
    const res = await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  } catch (err: any) {
    if (abortedByCaller || externalSignal?.aborted) {
      throw new RequestAbortedError();
    }
    if (timedOut || err?.name === 'AbortError') {
      throw new RequestTimeoutError(effectiveTimeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * 使用平衡括号扫描从大模型输出中提取首个完整 JSON 对象或数组
 */
export function extractBalancedJson(raw: string): string {
  const input = (raw || '').trim();
  if (!input) return '';

  const candidates: string[] = [];
  const fenceMatch = input.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidates.push(fenceMatch[1].trim());
  }
  candidates.push(input);

  const scanBalanced = (src: string): string | null => {
    let startIdx = -1;
    let stack: string[] = [];
    let inString = false;
    let escaped = false;

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (startIdx === -1) {
        if (ch === '{' || ch === '[') {
          startIdx = i;
          stack = [ch === '{' ? '}' : ']'];
          inString = false;
          escaped = false;
        }
        continue;
      }

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        stack.push('}');
      } else if (ch === '[') {
        stack.push(']');
      } else if (ch === '}' || ch === ']') {
        if (stack[stack.length - 1] === ch) {
          stack.pop();
          if (stack.length === 0) {
            const slice = src.slice(startIdx, i + 1).trim();
            try {
              JSON.parse(slice);
              return slice;
            } catch {
              startIdx = -1;
              stack = [];
            }
          }
        } else {
          startIdx = -1;
          stack = [];
        }
      }
    }
    return null;
  };

  for (const cand of candidates) {
    try {
      JSON.parse(cand);
      return cand;
    } catch {
      const extracted = scanBalanced(cand);
      if (extracted) return extracted;
    }
  }

  return fenceMatch?.[1]?.trim() || input;
}

export function cleanJsonOutput(raw: string): string {
  return extractBalancedJson(raw);
}
