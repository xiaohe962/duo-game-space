/**
 * Google Gemini REST 协议适配器（浏览器直连 ?key= 模式）
 *
 * 特性：
 * - 保持 ?key= 查询参数直连（避免引入额外 CORS 预检与第三方中转拦截）
 * - 响应体超时保护 + 外部 AbortSignal 取消（取消不会误触发冷却）
 * - 空文本响应（MAX_TOKENS / SAFETY / 空候选）走可降级临时故障而非直接 throw
 * - 配置降级（thinkingConfig / responseMimeType / generationConfig / systemInstruction）严格扣减总预算
 * - 原生 systemInstruction 支持与自动回退
 * - 能力缓存按 cacheKey|modelId 隔离并设 24h TTL；fallback 缓存设 6h / 30m TTL
 * - 模型发现仅保留 gemini-*（自然排除 gemma-*）
 */

import {
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_MODEL_LIST_TIMEOUT_MS,
  GeminiModelInfo,
  LLMCallResult,
  RequestTimeoutError,
  cleanJsonOutput,
  fetchTextWithTimeout,
  isUserAbortError,
  normalizeGeminiBaseUrl,
  normalizeGeminiModel,
  sanitizeApiKey,
  sleepMs,
} from './types';

const EXCLUDED_GEMINI_MODEL_RE =
  /(embedding|embed|aqa|imagen|veo|lyria|tts|audio|whisper|speech|transcribe|omni|realtime|live|native-audio|robotics|computer-use|deep-research|learnlm|nano-banana|-image|image-gen|image-preview|tuning)/i;

type GeminiThinkingMode = 'budget_zero' | 'level_minimal' | 'none';

interface GeminiModelCaps {
  useJsonMime: boolean;
  useGenerationConfig: boolean;
  thinkingMode: GeminiThinkingMode;
  useSystemInstruction: boolean;
  expiresAt?: number;
}

interface GeminiFallbackEntry {
  model: string;
  permanent: boolean;
  expiresAt: number;
}

interface DiscoveredGeminiCacheEntry {
  ids: string[];
  expiresAt: number;
}

const GEMINI_CACHE_STORAGE_KEY = 'duo_gemini_model_cache_v3';
const LLM_FALLBACK_ATTEMPT_TIMEOUT_MS = 10000;
const LLM_GEMINI_OVERALL_TIMEOUT_MS = 28000;
const GEMINI_DISCOVERY_TTL_MS = 10 * 60 * 1000;
const GEMINI_CAPS_TTL_MS = 24 * 60 * 60 * 1000;
const GEMINI_FALLBACK_PERMANENT_TTL_MS = 6 * 60 * 60 * 1000;
const GEMINI_FALLBACK_TRANSIENT_TTL_MS = 30 * 60 * 1000;
const GEMINI_COOLDOWN_UNAVAILABLE_MS = 30 * 60 * 1000;
const GEMINI_COOLDOWN_ZERO_QUOTA_MS = 10 * 60 * 1000;
const GEMINI_COOLDOWN_OVERLOADED_MS = 3 * 60 * 1000;
const GEMINI_COOLDOWN_SERVER_OR_TIMEOUT_MS = 2 * 60 * 1000;
const GEMINI_COOLDOWN_RATE_LIMIT_MS = 60 * 1000;
const MIN_REMAINING_MS_FOR_RETRY = 2500;

const resolvedGeminiModelCache = new Map<string, string>();
const fallbackGeminiModelCache = new Map<string, GeminiFallbackEntry>();
const discoveredGeminiModelsCache = new Map<string, DiscoveredGeminiCacheEntry>();
const cooldownGeminiModelCache = new Map<string, number>();
const geminiModelCapsCache = new Map<string, GeminiModelCaps>();
let geminiCacheHydrated = false;

function pruneExpiredGeminiEntries(now = Date.now()): void {
  for (const [k, exp] of cooldownGeminiModelCache.entries()) {
    if (!Number.isFinite(exp) || exp <= now) {
      cooldownGeminiModelCache.delete(k);
    }
  }
  for (const [k, entry] of discoveredGeminiModelsCache.entries()) {
    if (!entry || !Array.isArray(entry.ids) || entry.ids.length === 0 || entry.expiresAt <= now) {
      discoveredGeminiModelsCache.delete(k);
    }
  }
  for (const [k, entry] of fallbackGeminiModelCache.entries()) {
    if (!entry || !entry.model || !Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) {
      fallbackGeminiModelCache.delete(k);
    }
  }
  for (const [k, entry] of geminiModelCapsCache.entries()) {
    if (!entry || !Number.isFinite(entry.expiresAt) || (entry.expiresAt ?? 0) <= now) {
      geminiModelCapsCache.delete(k);
    }
  }
}

function hydrateGeminiCaches(): void {
  if (geminiCacheHydrated || typeof window === 'undefined') return;
  geminiCacheHydrated = true;
  const now = Date.now();
  try {
    const raw = localStorage.getItem(GEMINI_CACHE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);

    if (parsed?.resolved && typeof parsed.resolved === 'object') {
      for (const [k, v] of Object.entries(parsed.resolved)) {
        if (typeof v === 'string' && v) resolvedGeminiModelCache.set(k, v);
      }
    }
    if (parsed?.fallback && typeof parsed.fallback === 'object') {
      for (const [k, v] of Object.entries(parsed.fallback)) {
        const entry = v as Partial<GeminiFallbackEntry>;
        if (
          typeof entry?.model === 'string' &&
          entry.model &&
          typeof entry.expiresAt === 'number' &&
          entry.expiresAt > now
        ) {
          fallbackGeminiModelCache.set(k, {
            model: entry.model,
            permanent: Boolean(entry.permanent),
            expiresAt: entry.expiresAt,
          });
        }
      }
    }
    if (parsed?.discovered && typeof parsed.discovered === 'object') {
      for (const [k, v] of Object.entries(parsed.discovered)) {
        const entry = v as Partial<DiscoveredGeminiCacheEntry>;
        if (
          Array.isArray(entry?.ids) &&
          entry.ids.length > 0 &&
          typeof entry.expiresAt === 'number' &&
          entry.expiresAt > now
        ) {
          const ids = entry.ids.filter((id): id is string => typeof id === 'string' && !!id);
          if (ids.length > 0) {
            discoveredGeminiModelsCache.set(k, { ids, expiresAt: entry.expiresAt });
          }
        }
      }
    }
    if (parsed?.cooldown && typeof parsed.cooldown === 'object') {
      for (const [k, v] of Object.entries(parsed.cooldown)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > now) {
          cooldownGeminiModelCache.set(k, v);
        }
      }
    }
    if (parsed?.caps && typeof parsed.caps === 'object') {
      for (const [k, v] of Object.entries(parsed.caps)) {
        const c = v as Partial<GeminiModelCaps>;
        const validThinking =
          c?.thinkingMode === 'budget_zero' ||
          c?.thinkingMode === 'level_minimal' ||
          c?.thinkingMode === 'none';
        if (
          typeof c?.useJsonMime === 'boolean' &&
          typeof c?.useGenerationConfig === 'boolean' &&
          validThinking &&
          typeof c?.useSystemInstruction === 'boolean' &&
          typeof c?.expiresAt === 'number' &&
          c.expiresAt > now
        ) {
          geminiModelCapsCache.set(k, {
            useJsonMime: c.useJsonMime,
            useGenerationConfig: c.useGenerationConfig,
            thinkingMode: c.thinkingMode!,
            useSystemInstruction: c.useSystemInstruction,
            expiresAt: c.expiresAt,
          });
        }
      }
    }
  } catch {}
}

function persistGeminiCaches(): void {
  if (typeof window === 'undefined') return;
  pruneExpiredGeminiEntries();
  try {
    const payload = {
      resolved: Object.fromEntries(resolvedGeminiModelCache.entries()),
      fallback: Object.fromEntries(fallbackGeminiModelCache.entries()),
      discovered: Object.fromEntries(discoveredGeminiModelsCache.entries()),
      cooldown: Object.fromEntries(cooldownGeminiModelCache.entries()),
      caps: Object.fromEntries(geminiModelCapsCache.entries()),
    };
    localStorage.setItem(GEMINI_CACHE_STORAGE_KEY, JSON.stringify(payload));
  } catch {}
}

function isGeminiModelCoolingDown(cacheKey: string, modelId: string): boolean {
  const key = `${cacheKey}|${modelId}`;
  const exp = cooldownGeminiModelCache.get(key);
  if (!exp) return false;
  if (exp <= Date.now()) {
    cooldownGeminiModelCache.delete(key);
    return false;
  }
  return true;
}

function markGeminiModelCooldown(cacheKey: string, modelId: string, cooldownMs: number): void {
  if (!modelId || cooldownMs <= 0) return;
  cooldownGeminiModelCache.set(`${cacheKey}|${modelId}`, Date.now() + cooldownMs);
}

function clearGeminiModelCooldown(cacheKey: string, modelId: string): void {
  cooldownGeminiModelCache.delete(`${cacheKey}|${modelId}`);
}

export function clearGeminiModelCaches(): void {
  resolvedGeminiModelCache.clear();
  fallbackGeminiModelCache.clear();
  discoveredGeminiModelsCache.clear();
  cooldownGeminiModelCache.clear();
  geminiModelCapsCache.clear();
  geminiCacheHydrated = true;
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(GEMINI_CACHE_STORAGE_KEY);
      localStorage.removeItem('duo_gemini_model_cache_v2');
      localStorage.removeItem('duo_gemini_model_cache_v1');
    } catch {}
  }
}

function getDefaultThinkingMode(modelId: string): GeminiThinkingMode {
  const lower = modelId.toLowerCase();
  if (lower.includes('thinking') || lower.includes('pro')) return 'none';
  // 实测：2.5-flash 与 3.1-flash-lite 用 thinkingBudget:0 更快（1.5s vs 5.0s）
  if (/^gemini-(?:2\.5-flash|3\.1-flash-lite)(?:$|[-_])/.test(lower)) {
    return 'budget_zero';
  }
  // 实测：3.5-flash-lite / flash-lite-latest / 3-flash-preview 需用 thinkingLevel:'minimal'（budget:0 会报 400 invalid argument）
  if (
    lower === 'gemini-flash-lite-latest' ||
    lower === 'gemini-flash-latest' ||
    /^gemini-3(?:\.\d+)?-flash(?:-lite)?(?:$|[-_])/.test(lower)
  ) {
    return 'level_minimal';
  }
  return 'none';
}

function getGeminiCacheKey(origin: string, apiVersion: string, apiKey: string): string {
  let hash = 0;
  for (let i = 0; i < apiKey.length; i++) {
    hash = ((hash << 5) - hash + apiKey.charCodeAt(i)) | 0;
  }
  return `${origin}|${apiVersion}|${apiKey.length}:${hash}`;
}

function scoreGeminiModel(id: string): number {
  const lower = id.toLowerCase();
  let score = lower.startsWith('gemini-') ? 1000 : 0;
  // 实时双人互动优先选择极速低配额压力的 flash-lite / flash-8b 系列
  if (lower.includes('flash-lite') || lower.includes('flash-8b')) score += 340;
  else if (lower.includes('flash')) score += 290;
  else if (lower.includes('pro')) score += 180;
  else if (/(helium|argon|carbon|hydrogen|neon)/.test(lower)) score += 120;
  else score += 100;

  const ver = lower.match(/^gemini-(\d+(?:\.\d+)?)/);
  if (ver) score += parseFloat(ver[1]) * 10;
  else if (lower === 'gemini-flash-lite-latest') score += 45;
  else if (lower === 'gemini-flash-latest') score += 20;

  if (lower.includes('exp')) score += 10;
  else if (lower.includes('preview')) score += 25;
  else if (lower.includes('alpha') || lower.includes('beta')) score += 15;
  else score += 70;

  if (lower.includes('thinking')) score -= 50;
  if (/-\d{2}-\d{2}$/.test(lower) || /-\d{4}$/.test(lower)) score -= 5;
  return score;
}

interface ParsedGeminiError {
  status: number;
  rawMessage: string;
  errorStatus: string;
  isModelUnavailable: boolean;
  isResponseMimeUnsupported: boolean;
  isConfigArgUnsupported: boolean;
  isThinkingConfigUnsupported: boolean;
  isSystemInstructionUnsupported: boolean;
  isRegionBlocked: boolean;
  isInvalidApiKey: boolean;
  isQuotaExceeded: boolean;
  isZeroQuotaModel: boolean;
  isOverloaded: boolean;
  isServerError: boolean;
  isTimeout: boolean;
  isEmptyResponse: boolean;
  isTransient: boolean;
  suggestedModel: string | null;
}

function parseGeminiError(status: number, rawText: string, attemptedModel?: string): ParsedGeminiError {
  let rawMessage = rawText.trim();
  let errorStatus = '';
  try {
    const parsed = JSON.parse(rawText);
    if (parsed?.error?.message) rawMessage = String(parsed.error.message).trim();
    if (parsed?.error?.status) errorStatus = String(parsed.error.status).trim();
  } catch {}
  if (rawMessage.length > 480) rawMessage = rawMessage.slice(0, 480) + '...';
  const lower = rawMessage.toLowerCase();

  const isModelUnavailable =
    status === 404 ||
    /no longer available|not found|not supported for generatecontent|model .* not supported|invalid model|unexpected model name|deprecated|retired/i.test(
      rawMessage
    );
  const isSystemInstructionUnsupported =
    status === 400 &&
    /systeminstruction|system_instruction|developer instruction|system instruction.*not supported/i.test(rawMessage);
  const isResponseMimeUnsupported =
    status === 400 &&
    !isSystemInstructionUnsupported &&
    /responsemimetype|response_mime_type|json mode|json output|unknown name.*response|structured output/i.test(rawMessage);
  const isThinkingConfigUnsupported =
    status === 400 &&
    !isSystemInstructionUnsupported &&
    /thinking|thinkingconfig|thinking_config|thinkingbudget|thinking_budget/i.test(rawMessage);
  const isConfigArgUnsupported =
    status === 400 &&
    !isSystemInstructionUnsupported &&
    !isThinkingConfigUnsupported &&
    /generationconfig|generation_config|temperature|maxoutputtokens|max_output_tokens|unknown name/i.test(rawMessage);
  const isRegionBlocked = /user location is not supported|location is not supported/i.test(lower);
  const isInvalidApiKey =
    /api.?key.*(not valid|invalid|expired|missing|not found)|api_key_invalid/i.test(rawMessage) ||
    errorStatus === 'API_KEY_INVALID';
  const isQuotaExceeded = status === 429 || errorStatus === 'RESOURCE_EXHAUSTED' || /quota|rate limit/i.test(lower);
  const isZeroQuotaModel = isQuotaExceeded && /limit:\s*0\b/i.test(rawMessage);
  const isOverloaded =
    status === 503 ||
    errorStatus === 'UNAVAILABLE' ||
    /high demand|overloaded|temporarily unavailable|try again later|service unavailable|capacity/i.test(rawMessage);
  const isServerError =
    status === 500 ||
    status === 502 ||
    status === 504 ||
    errorStatus === 'INTERNAL' ||
    errorStatus === 'DEADLINE_EXCEEDED';
  const isTransient = isOverloaded || isServerError || (isQuotaExceeded && !isZeroQuotaModel);

  let suggestedModel: string | null = null;
  const m = rawMessage.match(/use\s+(?:models\/)?(gemini-[a-z0-9._-]+)/i);
  if (m && m[1]) {
    const cand = normalizeGeminiModel(m[1]).replace(/[.,;:]+$/, '');
    if (cand && cand !== attemptedModel) suggestedModel = cand;
  }

  return {
    status,
    rawMessage,
    errorStatus,
    isModelUnavailable,
    isResponseMimeUnsupported,
    isConfigArgUnsupported,
    isThinkingConfigUnsupported,
    isSystemInstructionUnsupported,
    isRegionBlocked,
    isInvalidApiKey,
    isQuotaExceeded,
    isZeroQuotaModel,
    isOverloaded,
    isServerError,
    isTimeout: false,
    isEmptyResponse: false,
    isTransient,
    suggestedModel,
  };
}

function makeTimeoutGeminiError(timeoutMs: number): ParsedGeminiError {
  return {
    status: 408,
    rawMessage: `请求超时（${Math.max(1, Math.round(timeoutMs / 1000))}s）`,
    errorStatus: 'DEADLINE_EXCEEDED',
    isModelUnavailable: false,
    isResponseMimeUnsupported: false,
    isConfigArgUnsupported: false,
    isThinkingConfigUnsupported: false,
    isSystemInstructionUnsupported: false,
    isRegionBlocked: false,
    isInvalidApiKey: false,
    isQuotaExceeded: false,
    isZeroQuotaModel: false,
    isOverloaded: false,
    isServerError: false,
    isTimeout: true,
    isEmptyResponse: false,
    isTransient: true,
    suggestedModel: null,
  };
}

function makeEmptyResponseGeminiError(modelId: string, detail: string): ParsedGeminiError {
  return {
    status: 502,
    rawMessage: `Gemini (${modelId}) 未返回有效文本${detail ? ` (${detail})` : ''}`,
    errorStatus: 'EMPTY_RESPONSE',
    isModelUnavailable: false,
    isResponseMimeUnsupported: false,
    isConfigArgUnsupported: false,
    isThinkingConfigUnsupported: false,
    isSystemInstructionUnsupported: false,
    isRegionBlocked: false,
    isInvalidApiKey: false,
    isQuotaExceeded: false,
    isZeroQuotaModel: false,
    isOverloaded: false,
    isServerError: true,
    isTimeout: false,
    isEmptyResponse: true,
    isTransient: true,
    suggestedModel: null,
  };
}

function getGeminiCooldownMs(err: ParsedGeminiError): number {
  if (err.isModelUnavailable) return GEMINI_COOLDOWN_UNAVAILABLE_MS;
  if (err.isZeroQuotaModel) return GEMINI_COOLDOWN_ZERO_QUOTA_MS;
  if (err.isOverloaded) return GEMINI_COOLDOWN_OVERLOADED_MS;
  if (err.isTimeout || err.isServerError || err.isEmptyResponse) return GEMINI_COOLDOWN_SERVER_OR_TIMEOUT_MS;
  if (err.isQuotaExceeded) return GEMINI_COOLDOWN_RATE_LIMIT_MS;
  return 0;
}

function formatGeminiErrorMessage(err: ParsedGeminiError, model?: string, triedCount = 1): string {
  const detail = err.rawMessage || `HTTP ${err.status}`;
  const fallbackNote = triedCount > 1 ? `（已自动尝试 ${triedCount} 个模型）` : '';
  if (err.isRegionBlocked) {
    return `当前网络地区不支持 Gemini API (${err.status})，请切换节点或改用 DeepSeek。详情: ${detail}`;
  }
  if (err.isInvalidApiKey) {
    return `Gemini API Key 无效 (${err.status}): ${detail}`;
  }
  if (err.isOverloaded) {
    return `Gemini 当前高负载不可用 (${err.status})${model ? ` [${model}]` : ''}${fallbackNote}，请稍后重试或在设置中切换模型/DeepSeek。详情: ${detail}`;
  }
  if (err.isTimeout) {
    return `Gemini 请求超时${model ? ` [${model}]` : ''}${fallbackNote}，请稍后重试或切换更快的模型`;
  }
  if (err.isEmptyResponse) {
    return `${detail}${fallbackNote}`;
  }
  if (err.isQuotaExceeded) {
    return `Gemini 配额或速率受限 (${err.status})${model ? ` [${model}]` : ''}${fallbackNote}: ${detail}`;
  }
  if (err.isModelUnavailable) {
    return `Gemini 模型不可用 (${err.status})${model ? ` [${model}]` : ''}${fallbackNote}: ${detail}`;
  }
  if (err.isServerError) {
    return `Gemini 服务临时异常 (${err.status})${model ? ` [${model}]` : ''}${fallbackNote}，请稍后重试。详情: ${detail}`;
  }
  return `Gemini 请求失败 (${err.status})${model ? ` [${model}]` : ''}: ${detail}`;
}

export async function listGeminiModels(params: {
  apiKey: string;
  baseUrl?: string;
  signal?: AbortSignal;
  deadline?: number;
}): Promise<GeminiModelInfo[]> {
  const apiKey = sanitizeApiKey(params.apiKey);
  if (!apiKey) throw new Error('请先填入 Gemini API Key');
  const { origin, apiVersion } = normalizeGeminiBaseUrl(params.baseUrl);
  const all: GeminiModelInfo[] = [];
  const seen = new Set<string>();
  const deadline = Math.min(params.deadline ?? Infinity, Date.now() + DEFAULT_MODEL_LIST_TIMEOUT_MS);
  let pageToken = '';

  for (let page = 0; page < 5; page++) {
    const remaining = deadline - Date.now();
    if (remaining < 500) {
      if (all.length > 0) break;
      throw new RequestTimeoutError(DEFAULT_MODEL_LIST_TIMEOUT_MS);
    }
    const qs = new URLSearchParams({ pageSize: '100' });
    if (pageToken) qs.set('pageToken', pageToken);
    const res = await fetchTextWithTimeout(
      `${origin}/${apiVersion}/models?${qs.toString()}`,
      { headers: { 'x-goog-api-key': apiKey } },
      remaining,
      params.signal
    );
    if (!res.ok) {
      throw new Error(formatGeminiErrorMessage(parseGeminiError(res.status, res.text)));
    }
    let data: any;
    try {
      data = JSON.parse(res.text);
    } catch {
      throw new Error('Gemini 模型列表返回格式异常，请检查 Base URL');
    }
    const items = Array.isArray(data?.models) ? data.models : [];
    for (const item of items) {
      const id = normalizeGeminiModel(item?.name);
      if (!id || seen.has(id)) continue;
      // 严格仅保留 gemini-* 文本生成模型（自动排除 gemma-* 等）
      if (!id.toLowerCase().startsWith('gemini-')) continue;
      if (
        Array.isArray(item?.supportedGenerationMethods) &&
        !item.supportedGenerationMethods.includes('generateContent')
      ) {
        continue;
      }
      if (EXCLUDED_GEMINI_MODEL_RE.test(id)) continue;
      seen.add(id);
      all.push({ id, displayName: String(item?.displayName || id).trim() });
    }
    pageToken = typeof data?.nextPageToken === 'string' ? data.nextPageToken : '';
    if (!pageToken) break;
  }

  all.sort((a, b) => scoreGeminiModel(b.id) - scoreGeminiModel(a.id) || a.id.localeCompare(b.id));
  return all;
}

function extractGeminiText(data: any): string {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  const nonThought = parts
    .filter((p: any) => p && !p.thought && typeof p.text === 'string' && p.text.trim())
    .map((p: any) => p.text as string);
  if (nonThought.length > 0) return nonThought.join('\n').trim();
  return '';
}

export interface CallGeminiParams {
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

export async function callGemini(params: CallGeminiParams): Promise<LLMCallResult> {
  hydrateGeminiCaches();
  const apiKey = sanitizeApiKey(params.apiKey);
  if (!apiKey) {
    throw new Error('未配置 Gemini API Key，请在设置中填入密钥');
  }

  const { origin, apiVersion } = normalizeGeminiBaseUrl(params.baseUrl);
  const configuredModel = normalizeGeminiModel(params.model);
  const cacheKey = getGeminiCacheKey(origin, apiVersion, apiKey);
  const wantJson = params.responseFormat !== 'text';
  const timeoutMs = params.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  // 模型发现、参数兼容、切换模型和重试共同使用一次操作的时间与请求预算。
  const overallDeadline = Date.now() + Math.max(timeoutMs, LLM_GEMINI_OVERALL_TIMEOUT_MS);
  let requestsLeft = 5;
  const maxTokens = params.maxTokens;
  const temperature = typeof params.temperature === 'number' ? params.temperature : 0.7;

  const invokeGenerate = async (
    modelId: string,
    opts: GeminiModelCaps,
    attemptTimeoutMs: number
  ): Promise<{ ok: true; text: string } | { ok: false; err: ParsedGeminiError }> => {
    if (requestsLeft <= 0 || overallDeadline - Date.now() < 500) {
      throw new Error('已达到本次 AI 请求的等待或重试上限，请稍后再试');
    }
    requestsLeft--;
    const jsonSuffix =
      wantJson && !opts.useJsonMime
        ? '\n\n请只返回严格合法的 JSON 对象，不要附加任何解释或 Markdown 代码块。'
        : '';
    const userContent = opts.useSystemInstruction
      ? `${params.userPrompt}${jsonSuffix}`
      : `${params.systemPrompt}\n\n${params.userPrompt}${jsonSuffix}`;

    const body: Record<string, any> = {
      contents: [{ parts: [{ text: userContent }] }],
    };

    if (opts.useSystemInstruction && params.systemPrompt.trim()) {
      body.systemInstruction = {
        parts: [{ text: params.systemPrompt }],
      };
    }

    if (opts.useGenerationConfig) {
      const genConfig: Record<string, any> = { temperature };
      if (wantJson && opts.useJsonMime) genConfig.responseMimeType = 'application/json';
      if (opts.thinkingMode === 'budget_zero') {
        genConfig.thinkingConfig = { thinkingBudget: 0 };
      } else if (opts.thinkingMode === 'level_minimal') {
        genConfig.thinkingConfig = { thinkingLevel: 'minimal' };
      }
      if (maxTokens) {
        // 未关闭思考时放大输出上限，防止思考 token 占用导致 JSON 截断
        genConfig.maxOutputTokens = opts.thinkingMode === 'none' ? Math.max(maxTokens * 4, 2048) : maxTokens;
      }
      body.generationConfig = genConfig;
    }

    const endpoint = `${origin}/${apiVersion}/models/${encodeURIComponent(modelId)}:generateContent`;
    let res: { status: number; ok: boolean; text: string };
    try {
      res = await fetchTextWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(body),
        },
        Math.min(attemptTimeoutMs, overallDeadline - Date.now()),
        params.signal
      );
    } catch (err) {
      if (isUserAbortError(err)) throw err;
      if (err instanceof RequestTimeoutError) {
        return { ok: false, err: makeTimeoutGeminiError(err.timeoutMs) };
      }
      throw err;
    }

    if (!res.ok) {
      return { ok: false, err: parseGeminiError(res.status, res.text, modelId) };
    }

    let data: any;
    try {
      data = JSON.parse(res.text);
    } catch {
      return { ok: false, err: makeEmptyResponseGeminiError(modelId, 'invalid_json_body') };
    }

    const text = extractGeminiText(data);
    const finishReason = data?.candidates?.[0]?.finishReason;
    if (!text) {
      const blockReason = data?.promptFeedback?.blockReason;
      if (blockReason || /SAFETY|BLOCKLIST|PROHIBITED_CONTENT|RECITATION|SPII/i.test(finishReason || '')) {
        throw new Error('当前模型因内容安全限制无法生成，请调整题材后再试');
      }
      const detail = [blockReason && `block=${blockReason}`, finishReason && `finish=${finishReason}`]
        .filter(Boolean)
        .join(', ');
      return { ok: false, err: makeEmptyResponseGeminiError(modelId, detail) };
    }

    const finalOutput = wantJson ? cleanJsonOutput(text) : text;
    if (wantJson && finishReason === 'MAX_TOKENS') {
      try {
        JSON.parse(finalOutput);
      } catch {
        throw new Error('模型返回的内容太长，未能完整生成，请缩短题目或更换模型');
      }
    }

    return { ok: true, text: finalOutput };
  };

  const isInvalidArgForThinking = (err: ParsedGeminiError): boolean =>
    err.isThinkingConfigUnsupported ||
    (err.status === 400 && /invalid argument/i.test(err.rawMessage));

  const invokeWithConfigFallback = async (
    modelId: string,
    baseAttemptTimeoutMs: number,
    overallDeadline: number
  ): Promise<{ ok: true; text: string } | { ok: false; err: ParsedGeminiError }> => {
    // 按 cacheKey|modelId 隔离不同 API Key / 端点
    const capsKey = `${cacheKey}|${modelId}`;
    const cachedCaps = geminiModelCapsCache.get(capsKey);
    const now = Date.now();
    const validCached =
      cachedCaps && Number.isFinite(cachedCaps.expiresAt) && (cachedCaps.expiresAt ?? 0) > now
        ? cachedCaps
        : undefined;

    let opts: GeminiModelCaps = validCached
      ? { ...validCached }
      : {
          useJsonMime: wantJson,
          useGenerationConfig: true,
          thinkingMode: getDefaultThinkingMode(modelId),
          useSystemInstruction: true,
        };
    let changed = false;

    const computeRemainingTimeout = () => Math.min(baseAttemptTimeoutMs, overallDeadline - Date.now());

    let res = await invokeGenerate(modelId, opts, Math.max(1000, computeRemainingTimeout()));
    if (!res.ok && opts.useSystemInstruction && res.err.isSystemInstructionUnsupported) {
      if (overallDeadline - Date.now() < MIN_REMAINING_MS_FOR_RETRY) return res;
      opts = { ...opts, useSystemInstruction: false };
      changed = true;
      res = await invokeGenerate(modelId, opts, computeRemainingTimeout());
    }
    if (!res.ok && opts.thinkingMode === 'budget_zero' && isInvalidArgForThinking(res.err)) {
      if (overallDeadline - Date.now() < MIN_REMAINING_MS_FOR_RETRY) return res;
      opts = { ...opts, thinkingMode: 'level_minimal' };
      changed = true;
      res = await invokeGenerate(modelId, opts, computeRemainingTimeout());
    }
    if (!res.ok && opts.thinkingMode === 'level_minimal' && isInvalidArgForThinking(res.err)) {
      if (overallDeadline - Date.now() < MIN_REMAINING_MS_FOR_RETRY) return res;
      opts = { ...opts, thinkingMode: 'none' };
      changed = true;
      res = await invokeGenerate(modelId, opts, computeRemainingTimeout());
    }
    if (!res.ok && wantJson && opts.useJsonMime && res.err.isResponseMimeUnsupported) {
      if (overallDeadline - Date.now() < MIN_REMAINING_MS_FOR_RETRY) return res;
      opts = { ...opts, useJsonMime: false };
      changed = true;
      res = await invokeGenerate(modelId, opts, computeRemainingTimeout());
    }
    if (!res.ok && opts.useGenerationConfig && res.err.isConfigArgUnsupported) {
      if (overallDeadline - Date.now() < MIN_REMAINING_MS_FOR_RETRY) return res;
      opts = {
        ...opts,
        useJsonMime: false,
        useGenerationConfig: false,
        thinkingMode: 'none',
      };
      changed = true;
      res = await invokeGenerate(modelId, opts, computeRemainingTimeout());
    }

    if (res.ok && (changed || !validCached)) {
      geminiModelCapsCache.set(capsKey, {
        ...opts,
        expiresAt: Date.now() + GEMINI_CAPS_TTL_MS,
      });
      persistGeminiCaches();
    }
    return res;
  };

  const loadDiscoveredIds = async (): Promise<string[]> => {
    const cached = discoveredGeminiModelsCache.get(cacheKey);
    if (cached && cached.ids.length > 0 && cached.expiresAt > Date.now()) {
      return cached.ids;
    }
    const models = await listGeminiModels({ apiKey, baseUrl: params.baseUrl, signal: params.signal, deadline: overallDeadline });
    const ids = models.map((m) => m.id);
    if (ids.length > 0) {
      discoveredGeminiModelsCache.set(cacheKey, {
        ids,
        expiresAt: Date.now() + GEMINI_DISCOVERY_TTL_MS,
      });
      persistGeminiCaches();
    }
    return ids;
  };

  pruneExpiredGeminiEntries();
  const tried = new Set<string>();
  const queue: string[] = [];
  const cooledBackup: string[] = [];

  const enqueue = (id?: string | null, preferFront = false) => {
    const norm = normalizeGeminiModel(id || '');
    if (!norm || tried.has(norm)) return;
    if (isGeminiModelCoolingDown(cacheKey, norm)) {
      if (!queue.includes(norm) && !cooledBackup.includes(norm)) {
        cooledBackup.push(norm);
      }
      return;
    }
    const cooledIdx = cooledBackup.indexOf(norm);
    if (cooledIdx !== -1) cooledBackup.splice(cooledIdx, 1);
    const existingIdx = queue.indexOf(norm);
    if (existingIdx !== -1) {
      if (preferFront && existingIdx > 0) {
        queue.splice(existingIdx, 1);
        queue.unshift(norm);
      }
      return;
    }
    if (preferFront) queue.unshift(norm);
    else queue.push(norm);
  };

  let discoveredAttempted = false;
  let configuredFailedPermanently = false;
  const cachedFallbackRaw = configuredModel
    ? fallbackGeminiModelCache.get(`${cacheKey}|${configuredModel}`)
    : undefined;
  const cachedFallback =
    cachedFallbackRaw && cachedFallbackRaw.expiresAt > Date.now() ? cachedFallbackRaw : undefined;

  if (configuredModel) {
    const configuredCooling = isGeminiModelCoolingDown(cacheKey, configuredModel);
    if (cachedFallback && (cachedFallback.permanent || configuredCooling)) {
      enqueue(cachedFallback.model);
      enqueue(configuredModel);
    } else {
      enqueue(configuredModel);
      if (cachedFallback) enqueue(cachedFallback.model);
    }
    if (queue.length === 0) {
      discoveredAttempted = true;
      try {
        const ids = await loadDiscoveredIds();
        for (const id of ids) enqueue(id);
      } catch (err) {
        if (isUserAbortError(err)) throw err;
        if (cooledBackup.length === 0) throw err;
      }
    }
  } else {
    const cachedResolved = resolvedGeminiModelCache.get(cacheKey);
    if (cachedResolved && !isGeminiModelCoolingDown(cacheKey, cachedResolved)) {
      enqueue(cachedResolved);
    } else {
      if (cachedResolved) enqueue(cachedResolved);
      discoveredAttempted = true;
      try {
        const ids = await loadDiscoveredIds();
        for (const id of ids) enqueue(id);
      } catch (err) {
        if (isUserAbortError(err)) throw err;
        if (queue.length === 0 && cooledBackup.length === 0) throw err;
      }
    }
    if (queue.length === 0 && cooledBackup.length === 0) {
      throw new Error('当前 Gemini API Key 下未找到支持 generateContent 的可用文本模型，请在设置中手动填写模型名称或改用 DeepSeek。');
    }
  }

  if (queue.length === 0 && cooledBackup.length > 0) {
    queue.push(...cooledBackup.splice(0, cooledBackup.length));
  }

  let lastErr: ParsedGeminiError | null = null;
  let lastModel = '';
  const maxAttempts = 3;
  let usedSingleModelRetry = false;

  while (queue.length > 0 && tried.size < maxAttempts && requestsLeft > 0) {
    const remainingMs = overallDeadline - Date.now();
    if (remainingMs < MIN_REMAINING_MS_FOR_RETRY) break;

    const candidate = queue.shift()!;
    if (tried.has(candidate)) continue;
    tried.add(candidate);
    lastModel = candidate;

    const attemptTimeoutMs =
      tried.size === 1
        ? Math.min(timeoutMs, Math.max(4000, remainingMs))
        : Math.min(timeoutMs, LLM_FALLBACK_ATTEMPT_TIMEOUT_MS, Math.max(4000, remainingMs));

    const outcome = await invokeWithConfigFallback(candidate, attemptTimeoutMs, overallDeadline);
    if (outcome.ok) {
      clearGeminiModelCooldown(cacheKey, candidate);
      const fallbackUsed = Boolean(configuredModel && candidate !== configuredModel);
      if (!configuredModel) {
        resolvedGeminiModelCache.set(cacheKey, candidate);
      } else if (fallbackUsed) {
        const ttl = configuredFailedPermanently
          ? GEMINI_FALLBACK_PERMANENT_TTL_MS
          : GEMINI_FALLBACK_TRANSIENT_TTL_MS;
        fallbackGeminiModelCache.set(`${cacheKey}|${configuredModel}`, {
          model: candidate,
          permanent: configuredFailedPermanently,
          expiresAt: Date.now() + ttl,
        });
      }
      persistGeminiCaches();
      return {
        text: outcome.text,
        resolvedModel: candidate,
        fallbackUsed,
      };
    }

    lastErr = outcome.err;
    if (outcome.err.isRegionBlocked || outcome.err.isInvalidApiKey) {
      throw new Error(formatGeminiErrorMessage(outcome.err, candidate, tried.size));
    }

    if (outcome.err.isQuotaExceeded && !outcome.err.isZeroQuotaModel) {
      markGeminiModelCooldown(cacheKey, candidate, getGeminiCooldownMs(outcome.err));
      throw new Error(formatGeminiErrorMessage(outcome.err, candidate, tried.size));
    }
    const isPermanentFail = outcome.err.isModelUnavailable || outcome.err.isZeroQuotaModel;
    const shouldFallback = isPermanentFail || outcome.err.isTransient;
    if (!shouldFallback) {
      throw new Error(formatGeminiErrorMessage(outcome.err, candidate, tried.size));
    }

    if (configuredModel && candidate === configuredModel && isPermanentFail) {
      configuredFailedPermanently = true;
    }

    const cooldownMs = getGeminiCooldownMs(outcome.err);
    if (cooldownMs > 0) {
      markGeminiModelCooldown(cacheKey, candidate, cooldownMs);
    }

    if (candidate === resolvedGeminiModelCache.get(cacheKey) && isPermanentFail) {
      resolvedGeminiModelCache.delete(cacheKey);
    }
    if (configuredModel && candidate === fallbackGeminiModelCache.get(`${cacheKey}|${configuredModel}`)?.model) {
      fallbackGeminiModelCache.delete(`${cacheKey}|${configuredModel}`);
    }
    persistGeminiCaches();

    if (outcome.err.suggestedModel) {
      enqueue(outcome.err.suggestedModel, true);
    }

    if (requestsLeft === 0 || overallDeadline - Date.now() < MIN_REMAINING_MS_FOR_RETRY) break;
    if (!discoveredAttempted && queue.length === 0) {
      discoveredAttempted = true;
      try {
        const ids = await loadDiscoveredIds();
        for (const id of ids) enqueue(id);
      } catch (err) {
        if (isUserAbortError(err)) throw err;
      }
    }

    // 若账号下仅剩唯一候选模型且遇到非超时瞬态波动（如 503/429），退避重试 1 次
    if (
      !usedSingleModelRetry &&
      queue.length === 0 &&
      cooledBackup.length === 0 &&
      tried.size === 1 &&
      outcome.err.isTransient &&
      !outcome.err.isTimeout &&
      overallDeadline - Date.now() > 6000
    ) {
      usedSingleModelRetry = true;
      await sleepMs(700, params.signal);
      const retryTimeoutMs = Math.min(
        timeoutMs,
        LLM_FALLBACK_ATTEMPT_TIMEOUT_MS,
        Math.max(4000, overallDeadline - Date.now())
      );
      const retryOutcome = await invokeWithConfigFallback(candidate, retryTimeoutMs, overallDeadline);
      if (retryOutcome.ok) {
        clearGeminiModelCooldown(cacheKey, candidate);
        persistGeminiCaches();
        return {
          text: retryOutcome.text,
          resolvedModel: candidate,
          fallbackUsed: Boolean(configuredModel && candidate !== configuredModel),
        };
      }
      lastErr = retryOutcome.err;
      if (retryOutcome.err.isRegionBlocked || retryOutcome.err.isInvalidApiKey) {
        throw new Error(formatGeminiErrorMessage(retryOutcome.err, candidate, tried.size));
      }
    }
  }

  if (lastErr) {
    throw new Error(formatGeminiErrorMessage(lastErr, lastModel, tried.size));
  }
  throw new Error('未找到可用的 Gemini 模型，请在设置中点击获取可用模型或改用 DeepSeek。');
}
