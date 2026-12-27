/**
 * GuessWhat 纯客户端 AI 驱动服务
 * 
 * 架构特性：
 * 1. 100% 浏览器客户端直连（纯静态 Next.js 兼容，零 Node.js 服务端路由依赖）；
 * 2. 跨平台密钥支持：优先读取用户在设置弹窗中保存在 localStorage 的密钥，未设置时回退读取 NEXT_PUBLIC_* 环境变量；
 * 3. 兼容双大模型协议：Google Gemini (官方 REST API) 与 OpenAI / DeepSeek (REST API)；
 * 4. 内置离线降级策略：在无网络或未配置 API Key 时，思路评估等功能可自动切换为启发式规则，保障核心游戏体验不中断。
 */

import { supabase, isSupabaseConfigured } from '@/lib/supabase/client';

export type AIProvider = 'gemini' | 'openai' | 'none';

export interface AIConfig {
  provider: AIProvider;
  apiKey: string;
  baseUrl?: string;
  model: string;
  updatedBy?: string;
}

export interface AICandidateWord {
  name: string;
  note: string;
  difficulty?: string;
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
}

export interface AIFactCheckResult {
  suggestedAnswer: 'yes' | 'no' | 'uncertain';
  explanation: string;
}

const STORAGE_KEY = 'duo_guess_ai_config';
export const DEFAULT_OPENAI_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_OPENAI_MODEL = 'deepseek-chat';

export function sanitizeApiKey(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/[\s\u200B-\u200D\uFEFF]/g, '').replace(/^['"]+|['"]+$/g, '');
}

export function normalizeGeminiModel(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return '';
  return trimmed.replace(/^models\//i, '').replace(/:generateContent$/i, '').trim();
}

export function normalizeGeminiBaseUrl(raw?: string): { origin: string; apiVersion: 'v1beta' | 'v1' } {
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

function normalizeLoadedConfig(parsed: Partial<AIConfig>): AIConfig | null {
  const key = sanitizeApiKey(parsed.apiKey);
  if (!key) return null;
  const provider: AIProvider =
    parsed.provider || (key.startsWith('sk-') ? 'openai' : 'gemini');
  const model =
    provider === 'openai'
      ? parsed.model?.trim() || DEFAULT_OPENAI_MODEL
      : normalizeGeminiModel(parsed.model);
  return {
    provider,
    apiKey: key,
    baseUrl: parsed.baseUrl?.trim() || undefined,
    model,
    updatedBy: parsed.updatedBy,
  };
}

/**
 * 获取当前房间或个人的 AI 配置
 * 优先级：房间共享配置 (若已配对) > 个人本地配置 > 环境变量
 */
export function getAIConfig(pairCode?: string): AIConfig {
  if (typeof window !== 'undefined') {
    // 自动探测当前所在的房间码
    const effectiveCode = pairCode || localStorage.getItem('duo_pair_code');

    // 1. 优先读取当前房间的共享配置
    if (effectiveCode) {
      try {
        const roomStored = localStorage.getItem(`duo_room_ai_config_${effectiveCode}`);
        if (roomStored) {
          const parsed = JSON.parse(roomStored) as Partial<AIConfig>;
          const norm = normalizeLoadedConfig(parsed);
          if (norm) return norm;
        }
      } catch (_) {}
    }

    // 2. 读取个人设备本地配置
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<AIConfig>;
        const norm = normalizeLoadedConfig(parsed);
        if (norm) return { ...norm, updatedBy: undefined };
      }
    } catch (_) {}
  }

  // 3. 回退环境变量
  const geminiEnv = sanitizeApiKey(process.env.NEXT_PUBLIC_GEMINI_API_KEY);
  const openaiEnv = sanitizeApiKey(process.env.NEXT_PUBLIC_OPENAI_API_KEY || process.env.NEXT_PUBLIC_DEEPSEEK_API_KEY);

  if (openaiEnv) {
    const baseUrl = process.env.NEXT_PUBLIC_OPENAI_BASE_URL?.trim() || 'https://api.deepseek.com';
    const isDeepSeek = baseUrl.includes('deepseek');
    return {
      provider: 'openai',
      apiKey: openaiEnv,
      baseUrl,
      model: process.env.NEXT_PUBLIC_OPENAI_MODEL?.trim() || (isDeepSeek ? 'deepseek-chat' : 'gpt-4o-mini'),
    };
  }

  if (geminiEnv) {
    return {
      provider: 'gemini',
      apiKey: geminiEnv,
      baseUrl: process.env.NEXT_PUBLIC_GEMINI_BASE_URL?.trim(),
      model: normalizeGeminiModel(process.env.NEXT_PUBLIC_GEMINI_MODEL),
    };
  }

  return {
    provider: 'none',
    apiKey: '',
    model: 'none',
  };
}

/**
 * 保存 AI 配置到浏览器 localStorage（个人级别）
 */
export function saveAIConfig(config: {
  provider: AIProvider;
  apiKey: string;
  baseUrl?: string;
  model?: string;
}): void {
  if (typeof window === 'undefined') return;
  const cleaned: AIConfig = {
    provider: config.provider,
    apiKey: sanitizeApiKey(config.apiKey),
    baseUrl: config.baseUrl?.trim() || undefined,
    model: config.provider === 'openai' ? (config.model?.trim() || DEFAULT_OPENAI_MODEL) : normalizeGeminiModel(config.model),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
  clearGeminiModelCaches();
}

/**
 * 保存并向全房间共享 AI 配置（双端实时同步 + 云端持久化）
 */
export async function saveRoomSharedAIConfig(params: {
  pairCode: string;
  config: {
    provider: AIProvider;
    apiKey: string;
    baseUrl?: string;
    model?: string;
  };
  authorNickname?: string;
  broadcastFn?: (event: string, payload?: any) => void;
}): Promise<void> {
  const { pairCode, config, authorNickname, broadcastFn } = params;
  if (!pairCode) {
    saveAIConfig(config);
    return;
  }

  const cleaned: AIConfig = {
    provider: config.provider,
    apiKey: sanitizeApiKey(config.apiKey),
    baseUrl: config.baseUrl?.trim() || undefined,
    model: config.provider === 'openai' ? (config.model?.trim() || DEFAULT_OPENAI_MODEL) : normalizeGeminiModel(config.model),
    updatedBy: authorNickname || '房内玩家',
  };

  if (typeof window !== 'undefined') {
    // 写入房间共享本地缓存
    localStorage.setItem(`duo_room_ai_config_${pairCode}`, JSON.stringify(cleaned));
    // 同时更新个人默认配置
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
  }
  clearGeminiModelCaches();

  // 远端持久化与实时广播（复用全局单频道，不再额外创建 room_* 连接）
  if (isSupabaseConfigured) {
    if (broadcastFn) {
      try {
        broadcastFn('ROOM:AI_CONFIG_SYNC', {
          pairCode,
          config: cleaned,
          authorNickname: authorNickname || '队友',
        });
      } catch (err) {
        console.warn('实时广播房间 AI 配置异常:', err);
      }
    }

    try {
      // 持久化到 user_status 键值记录
      await supabase.from('user_status').upsert({
        user_id: `room_ai_config_${pairCode}`,
        pair_code: pairCode,
        status_icon: 'ai_config',
        status_text: JSON.stringify({
          ...cleaned,
          updated_at: new Date().toISOString(),
        }),
        updated_at: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('房间 AI 配置云端持久化异常:', err);
    }
  }
}

/**
 * 从云端主动拉取当前房间的共享 AI 配置
 */
export async function pullRemoteRoomAIConfig(pairCode: string): Promise<AIConfig | null> {
  if (!pairCode || !isSupabaseConfigured) return null;
  try {
    const { data } = await supabase
      .from('user_status')
      .select('status_text')
      .eq('user_id', `room_ai_config_${pairCode}`)
      .maybeSingle();

    if (data?.status_text) {
      const parsed = JSON.parse(data.status_text);
      const cfg = normalizeLoadedConfig(parsed);
      if (cfg) {
        if (typeof window !== 'undefined') {
          localStorage.setItem(`duo_room_ai_config_${pairCode}`, JSON.stringify(cfg));
        }
        return cfg;
      }
    }
  } catch (err) {
    console.warn('拉取房间共享 AI 配置异常:', err);
  }
  return null;
}

/**
 * 清除房间或本地存储的 AI 配置
 */
export async function clearRoomAIConfig(
  pairCode?: string,
  broadcastFn?: (event: string, payload?: any) => void
): Promise<void> {
  if (typeof window !== 'undefined') {
    clearGeminiModelCaches();
    localStorage.removeItem(STORAGE_KEY);
    if (pairCode) {
      localStorage.removeItem(`duo_room_ai_config_${pairCode}`);
    }
  }

  if (isSupabaseConfigured && pairCode) {
    if (broadcastFn) {
      try {
        broadcastFn('ROOM:AI_CONFIG_CLEAR', { pairCode });
      } catch (_) {}
    }
    try {
      await supabase
        .from('user_status')
        .delete()
        .eq('user_id', `room_ai_config_${pairCode}`);
    } catch (_) {}
  }
}

/**
 * 清理本地存储的 AI 配置
 */
export function clearAIConfig(): void {
  clearRoomAIConfig();
}

/**
 * 判断是否已配置可用 AI
 */
export function isAIConfigured(pairCode?: string): boolean {
  const config = getAIConfig(pairCode);
  return config.provider !== 'none' && !!config.apiKey;
}

/**
 * 获取友好的模型展示名称
 */
export function getAIModelDisplayName(pairCode?: string): string {
  const config = getAIConfig(pairCode);
  if (config.provider === 'openai') {
    if (config.model.includes('deepseek')) return 'DeepSeek';
    return config.model;
  }
  if (config.provider === 'gemini') {
    return 'Gemini';
  }
  return '未配置';
}

function cleanJsonOutput(raw: string): string {
  let cleaned = raw.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  } else {
    if (cleaned.startsWith('```json')) cleaned = cleaned.slice(7);
    else if (cleaned.startsWith('```')) cleaned = cleaned.slice(3);
    if (cleaned.endsWith('```')) cleaned = cleaned.slice(0, -3);
    cleaned = cleaned.trim();
  }
  try {
    JSON.parse(cleaned);
    return cleaned;
  } catch {
    const a = cleaned.indexOf('{');
    const b = cleaned.lastIndexOf('}');
    if (a !== -1 && b > a) return cleaned.slice(a, b + 1).trim();
    return cleaned;
  }
}

export interface GeminiModelInfo {
  id: string;
  displayName: string;
}

const EXCLUDED_GEMINI_MODEL_RE =
  /(embedding|embed|aqa|imagen|veo|lyria|tts|audio|whisper|speech|realtime|live|native-audio|robotics|computer-use|deep-research|learnlm|nano-banana|-image|image-gen|image-preview|tuning)/i;

interface GeminiModelCaps {
  useJsonMime: boolean;
  useGenerationConfig: boolean;
  useThinkingZero: boolean;
}

interface GeminiFallbackEntry {
  model: string;
  permanent: boolean;
}

interface DiscoveredGeminiCacheEntry {
  ids: string[];
  expiresAt: number;
}

const GEMINI_CACHE_STORAGE_KEY = 'duo_gemini_model_cache_v1';
const LLM_TIMEOUT_MS = 15000;
const LLM_FALLBACK_ATTEMPT_TIMEOUT_MS = 10000;
const LLM_GEMINI_OVERALL_TIMEOUT_MS = 28000;
const MODEL_LIST_TIMEOUT_MS = 8000;
const GEMINI_DISCOVERY_TTL_MS = 10 * 60 * 1000;
const GEMINI_COOLDOWN_UNAVAILABLE_MS = 30 * 60 * 1000;
const GEMINI_COOLDOWN_ZERO_QUOTA_MS = 10 * 60 * 1000;
const GEMINI_COOLDOWN_OVERLOADED_MS = 3 * 60 * 1000;
const GEMINI_COOLDOWN_SERVER_OR_TIMEOUT_MS = 2 * 60 * 1000;
const GEMINI_COOLDOWN_RATE_LIMIT_MS = 60 * 1000;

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
        if (typeof v === 'string' && v) {
          fallbackGeminiModelCache.set(k, { model: v, permanent: true });
        } else if (v && typeof v === 'object') {
          const entry = v as Partial<GeminiFallbackEntry>;
          if (typeof entry.model === 'string' && entry.model) {
            fallbackGeminiModelCache.set(k, {
              model: entry.model,
              permanent: Boolean(entry.permanent),
            });
          }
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
        if (
          typeof c?.useJsonMime === 'boolean' &&
          typeof c?.useGenerationConfig === 'boolean' &&
          typeof c?.useThinkingZero === 'boolean'
        ) {
          geminiModelCapsCache.set(k, {
            useJsonMime: c.useJsonMime,
            useGenerationConfig: c.useGenerationConfig,
            useThinkingZero: c.useThinkingZero,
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
    } catch {}
  }
}

function supportsZeroThinkingBudget(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (lower.includes('thinking') || lower.includes('pro')) return false;
  return /^gemini-(?:2\.5-flash|flash-latest|flash-lite-latest)/.test(lower);
}

class RequestTimeoutError extends Error {
  timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`AI 请求超时（${Math.round(timeoutMs / 1000)}s），请重试或切换更快的模型`);
    this.name = 'RequestTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new RequestTimeoutError(timeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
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
  if (lower.includes('flash') && !lower.includes('flash-lite') && !lower.includes('flash-8b')) score += 300;
  else if (lower.includes('flash-lite') || lower.includes('flash-8b')) score += 270;
  else if (lower.includes('pro')) score += 180;
  else score += 100;
  const ver = lower.match(/^gemini-(\d+(?:\.\d+)?)/);
  if (ver) score += parseFloat(ver[1]) * 10;
  else if (lower === 'gemini-flash-latest') score += 35;
  else if (lower === 'gemini-flash-lite-latest') score += 25;
  if (lower.includes('exp')) score += 10;
  else if (lower.includes('preview')) score += 30;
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
  isRegionBlocked: boolean;
  isInvalidApiKey: boolean;
  isQuotaExceeded: boolean;
  isZeroQuotaModel: boolean;
  isOverloaded: boolean;
  isServerError: boolean;
  isTimeout: boolean;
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
    /no longer available|not found|not supported for generatecontent|model .* not supported|invalid model|unexpected model name|deprecated|retired/i.test(rawMessage);
  const isResponseMimeUnsupported =
    status === 400 &&
    /responsemimetype|response_mime_type|json mode|json output|unknown name.*response|structured output/i.test(rawMessage);
  const isThinkingConfigUnsupported =
    status === 400 &&
    /thinking|thinkingconfig|thinking_config|thinkingbudget|thinking_budget/i.test(rawMessage);
  const isConfigArgUnsupported =
    status === 400 &&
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
    status, rawMessage, errorStatus, isModelUnavailable, isResponseMimeUnsupported,
    isConfigArgUnsupported, isThinkingConfigUnsupported, isRegionBlocked, isInvalidApiKey, isQuotaExceeded,
    isZeroQuotaModel, isOverloaded, isServerError, isTimeout: false, isTransient, suggestedModel,
  };
}

function makeTimeoutGeminiError(timeoutMs: number): ParsedGeminiError {
  return {
    status: 408,
    rawMessage: `请求超时（${Math.round(timeoutMs / 1000)}s）`,
    errorStatus: 'DEADLINE_EXCEEDED',
    isModelUnavailable: false,
    isResponseMimeUnsupported: false,
    isConfigArgUnsupported: false,
    isThinkingConfigUnsupported: false,
    isRegionBlocked: false,
    isInvalidApiKey: false,
    isQuotaExceeded: false,
    isZeroQuotaModel: false,
    isOverloaded: false,
    isServerError: false,
    isTimeout: true,
    isTransient: true,
    suggestedModel: null,
  };
}

function getGeminiCooldownMs(err: ParsedGeminiError): number {
  if (err.isModelUnavailable) return GEMINI_COOLDOWN_UNAVAILABLE_MS;
  if (err.isZeroQuotaModel) return GEMINI_COOLDOWN_ZERO_QUOTA_MS;
  if (err.isOverloaded) return GEMINI_COOLDOWN_OVERLOADED_MS;
  if (err.isTimeout || err.isServerError) return GEMINI_COOLDOWN_SERVER_OR_TIMEOUT_MS;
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

export async function listGeminiModels(params: { apiKey: string; baseUrl?: string }): Promise<GeminiModelInfo[]> {
  const apiKey = sanitizeApiKey(params.apiKey);
  if (!apiKey) throw new Error('请先填入 Gemini API Key');
  const { origin, apiVersion } = normalizeGeminiBaseUrl(params.baseUrl);
  const all: GeminiModelInfo[] = [];
  const seen = new Set<string>();
  let pageToken = '';
  for (let page = 0; page < 5; page++) {
    const qs = new URLSearchParams({ key: apiKey, pageSize: '100' });
    if (pageToken) qs.set('pageToken', pageToken);
    const res = await fetchWithTimeout(`${origin}/${apiVersion}/models?${qs.toString()}`, {}, MODEL_LIST_TIMEOUT_MS);
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(formatGeminiErrorMessage(parseGeminiError(res.status, errText)));
    }
    const data = await res.json();
    const items = Array.isArray(data?.models) ? data.models : [];
    for (const item of items) {
      const id = normalizeGeminiModel(item?.name);
      if (!id || seen.has(id)) continue;
      if (
        Array.isArray(item?.supportedGenerationMethods) &&
        !item.supportedGenerationMethods.includes('generateContent')
      ) continue;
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
  const fallback = parts.find((p: any) => p && typeof p.text === 'string' && p.text.trim());
  return fallback ? String(fallback.text).trim() : '';
}

/**
 * 统一大模型纯前端请求分发器
 */
export async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  temperature = 0.7,
  options?: { maxTokens?: number; timeoutMs?: number }
): Promise<string> {
  const maxTokens = options?.maxTokens;
  const timeoutMs = options?.timeoutMs ?? LLM_TIMEOUT_MS;
  const config = getAIConfig();

  if (!config.apiKey || config.provider === 'none') {
    throw new Error('未配置 API Key，请点击右上角设置按钮填入 Gemini 或 DeepSeek 密钥');
  }

  // 1. OpenAI / DeepSeek REST 接口
  if (config.provider === 'openai') {
    const baseUrl = (config.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
    const endpoint = `${baseUrl}/chat/completions`;

    const bodyPayload: Record<string, any> = {
      model: config.model || 'deepseek-chat',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature,
      response_format: { type: 'json_object' },
    };
    if (maxTokens) bodyPayload.max_tokens = maxTokens;

    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(bodyPayload),
      },
      timeoutMs
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 401) {
        throw new Error('API Key 鉴权失败 (401)，请检查密钥是否完整或余额是否充足');
      }
      throw new Error(`AI 请求失败 (${res.status}): ${errText.slice(0, 150)}`);
    }

    const data = await res.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('大模型未返回有效文本');
    return cleanJsonOutput(content);
  }

  // 2. Google Gemini REST 接口
  if (config.provider === 'gemini') {
    hydrateGeminiCaches();
    const apiKey = sanitizeApiKey(config.apiKey);
    const { origin, apiVersion } = normalizeGeminiBaseUrl(config.baseUrl);
    const configuredModel = normalizeGeminiModel(config.model);
    const cacheKey = getGeminiCacheKey(origin, apiVersion, apiKey);
    const promptText = `${systemPrompt}\n\n${userPrompt}`;

    const invokeGenerate = async (
      modelId: string,
      opts: GeminiModelCaps,
      attemptTimeoutMs: number
    ): Promise<{ ok: true; text: string } | { ok: false; err: ParsedGeminiError }> => {
      const body: Record<string, any> = {
        contents: [
          {
            parts: [
              {
                text: opts.useJsonMime
                  ? promptText
                  : `${promptText}\n\n请只返回严格合法的 JSON 对象，不要附加任何解释或 Markdown 代码块。`,
              },
            ],
          },
        ],
      };
      if (opts.useGenerationConfig) {
        const genConfig: Record<string, any> = { temperature };
        if (opts.useJsonMime) genConfig.responseMimeType = 'application/json';
        if (opts.useThinkingZero) {
          genConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        if (maxTokens) {
          // 兼容可能仍开启思考的模型，避免思考 token 占用导致 JSON 截断
          genConfig.maxOutputTokens = opts.useThinkingZero ? maxTokens : Math.max(maxTokens * 4, 2048);
        }
        body.generationConfig = genConfig;
      }
      const endpoint = `${origin}/${apiVersion}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      let res: Response;
      try {
        res = await fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
          attemptTimeoutMs
        );
      } catch (err: any) {
        if (err instanceof RequestTimeoutError) {
          return { ok: false, err: makeTimeoutGeminiError(err.timeoutMs) };
        }
        throw err;
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return { ok: false, err: parseGeminiError(res.status, errText, modelId) };
      }
      const data = await res.json();
      const text = extractGeminiText(data);
      if (!text) {
        const blockReason = data?.promptFeedback?.blockReason;
        const finishReason = data?.candidates?.[0]?.finishReason;
        const detail = [blockReason && `block=${blockReason}`, finishReason && `finish=${finishReason}`]
          .filter(Boolean)
          .join(', ');
        throw new Error(`Gemini (${modelId}) 未返回有效文本${detail ? ` (${detail})` : ''}`);
      }
      return { ok: true, text: cleanJsonOutput(text) };
    };

    const invokeWithConfigFallback = async (
      modelId: string,
      attemptTimeoutMs: number
    ): Promise<{ ok: true; text: string } | { ok: false; err: ParsedGeminiError }> => {
      const capsKey = `${origin}|${apiVersion}|${modelId}`;
      const cachedCaps = geminiModelCapsCache.get(capsKey);
      let opts: GeminiModelCaps = cachedCaps
        ? { ...cachedCaps }
        : {
            useJsonMime: true,
            useGenerationConfig: true,
            useThinkingZero: supportsZeroThinkingBudget(modelId),
          };
      let changed = false;

      let res = await invokeGenerate(modelId, opts, attemptTimeoutMs);
      if (!res.ok && opts.useThinkingZero && res.err.isThinkingConfigUnsupported) {
        opts = { ...opts, useThinkingZero: false };
        changed = true;
        res = await invokeGenerate(modelId, opts, attemptTimeoutMs);
      }
      if (!res.ok && opts.useJsonMime && res.err.isResponseMimeUnsupported) {
        opts = { ...opts, useJsonMime: false };
        changed = true;
        res = await invokeGenerate(modelId, opts, attemptTimeoutMs);
      }
      if (!res.ok && opts.useGenerationConfig && res.err.isConfigArgUnsupported) {
        opts = { useJsonMime: false, useGenerationConfig: false, useThinkingZero: false };
        changed = true;
        res = await invokeGenerate(modelId, opts, attemptTimeoutMs);
      }
      if (res.ok && (changed || !cachedCaps)) {
        geminiModelCapsCache.set(capsKey, opts);
        persistGeminiCaches();
      }
      return res;
    };

    const loadDiscoveredIds = async (): Promise<string[]> => {
      const cached = discoveredGeminiModelsCache.get(cacheKey);
      if (cached && cached.ids.length > 0 && cached.expiresAt > Date.now()) {
        return cached.ids;
      }
      const models = await listGeminiModels({ apiKey, baseUrl: config.baseUrl });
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
    const cachedFallback = configuredModel
      ? fallbackGeminiModelCache.get(`${cacheKey}|${configuredModel}`)
      : undefined;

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
        } catch (err: any) {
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
        } catch (err: any) {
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

    const overallDeadline = Date.now() + Math.max(timeoutMs * 2, LLM_GEMINI_OVERALL_TIMEOUT_MS);
    let lastErr: ParsedGeminiError | null = null;
    let lastModel = '';
    const maxAttempts = 6;
    let usedSingleModelRetry = false;

    while (queue.length > 0 && tried.size < maxAttempts) {
      const remainingMs = overallDeadline - Date.now();
      if (tried.size > 0 && remainingMs < 2500) break;

      const candidate = queue.shift()!;
      if (tried.has(candidate)) continue;
      tried.add(candidate);
      lastModel = candidate;

      const attemptTimeoutMs =
        tried.size === 1
          ? Math.min(timeoutMs, Math.max(4000, remainingMs))
          : Math.min(timeoutMs, LLM_FALLBACK_ATTEMPT_TIMEOUT_MS, Math.max(4000, remainingMs));

      const outcome = await invokeWithConfigFallback(candidate, attemptTimeoutMs);
      if (outcome.ok) {
        clearGeminiModelCooldown(cacheKey, candidate);
        if (!configuredModel) {
          resolvedGeminiModelCache.set(cacheKey, candidate);
        } else if (candidate !== configuredModel) {
          fallbackGeminiModelCache.set(`${cacheKey}|${configuredModel}`, {
            model: candidate,
            permanent: configuredFailedPermanently,
          });
        }
        persistGeminiCaches();
        return outcome.text;
      }

      lastErr = outcome.err;
      if (outcome.err.isRegionBlocked || outcome.err.isInvalidApiKey) {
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

      if (!discoveredAttempted && queue.length === 0) {
        discoveredAttempted = true;
        try {
          const ids = await loadDiscoveredIds();
          for (const id of ids) enqueue(id);
        } catch {
          // 忽略模型发现异常，继续尝试队列或抛出原始错误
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
        await sleepMs(700);
        const retryTimeoutMs = Math.min(timeoutMs, LLM_FALLBACK_ATTEMPT_TIMEOUT_MS, Math.max(4000, overallDeadline - Date.now()));
        const retryOutcome = await invokeWithConfigFallback(candidate, retryTimeoutMs);
        if (retryOutcome.ok) {
          clearGeminiModelCooldown(cacheKey, candidate);
          persistGeminiCaches();
          return retryOutcome.text;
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

  throw new Error('未支持的大模型服务商');
}

/**
 * 格式化已回答的公开问答
 */
function formatPublicQA(questions: Array<{ text: string; answer?: string | null }>): string {
  const answered = questions.filter((q) => !!q.answer);
  if (answered.length === 0) return '暂无历史提问。';
  const map: Record<string, string> = { yes: '【是】', no: '【不是】', uncertain: '【不确定】' };
  return answered
    .map((q, i) => `${i + 1}. 问题: "${q.text}" -> 回答: ${map[q.answer || ''] || '未知'}`)
    .join('\n');
}

/**
 * 1. 猜题人：推荐下一问
 */
export async function generateQuestionRecommendations(params: {
  theme: string;
  questions: Array<{ text: string; answer?: string | null }>;
}): Promise<AIRecommendation> {
  const qaHistory = formatPublicQA(params.questions);
  const systemPrompt = `你是一款双人实时猜词游戏（二十问/海龟汤）的猜词辅助 AI。
猜词方试图推断出秘密词语。你不知道秘密词语是什么。
请根据公开的问答历史，给出 3 个高信息增益的二分是非问题。必须可用「是」、「不是」或「不确定」明确回答，不可直接猜具体词。`;

  const userPrompt = `主题: ${params.theme}
历史问答:
${qaHistory}

请返回严格 JSON：
{
  "questions": [
    { "question": "它是活着的生物吗？", "rationale": "通过生物属性快速排查大类" },
    { "question": "它常见于家庭室内吗？", "rationale": "界定出现场景" },
    { "question": "它的尺寸比成年人更大吗？", "rationale": "缩小体型尺度" }
  ]
}`;

  const jsonStr = await callLLM(systemPrompt, userPrompt, 0.7, { maxTokens: 320 });
  const parsed = JSON.parse(jsonStr);
  const list = parsed.questions || [];
  return {
    questions: list.slice(0, 3).map((item: any) => ({
      question: String(item.question || '').trim(),
      rationale: String(item.rationale || '').trim(),
    })),
  };
}

/**
 * 2. 猜题人：阶段启发提示
 */
export async function generateStageHint(params: {
  theme: string;
  questions: Array<{ text: string; answer?: string | null }>;
}): Promise<AIStageHint> {
  const qaHistory = formatPublicQA(params.questions);
  const systemPrompt = `你是一款双人猜词游戏的启发式助手。
猜词方正在寻找突破方向。请从宏观属性（如用途、出现场景、材质、年代等）给出一句启发。不得泄露具体词语。`;

  const userPrompt = `主题: ${params.theme}
历史问答:
${qaHistory}

请返回严格 JSON：
{
  "direction": "建议探索维度（例如：使用场景或功能用途）",
  "hint": "目前的提问主要集中在物理外观，可以尝试询问它的功能用途或使用频次。"
}`;

  const jsonStr = await callLLM(systemPrompt, userPrompt, 0.7, { maxTokens: 180 });
  const parsed = JSON.parse(jsonStr);
  return {
    direction: String(parsed.direction || '特征探索'),
    hint: String(parsed.hint || '可以尝试从使用场景或功能方向展开提问。'),
  };
}

/**
 * 3. 启发式离线规则偏航评估
 */
function heuristicOffTrack(questions: Array<{ text: string; answer?: string | null }>): AIOffTrackResult {
  const answered = questions.filter((q) => !!q.answer);
  if (answered.length < 2) {
    return {
      status: 'insufficient_info',
      rationale: '当前已完成问答较少，请继续自由提问。',
    };
  }
  if (answered.length >= 3) {
    const recent3 = answered.slice(-3);
    if (recent3.every((q) => q.answer === 'no')) {
      return {
        status: 'possible_off_track',
        rationale: '最近连续 3 题均为否定回答，当前细分方向可能已到死胡同，建议跳出当前维度重新划定范围。',
      };
    }
  }
  const uncertainCount = answered.filter((q) => q.answer === 'uncertain').length;
  if (uncertainCount >= 2) {
    return {
      status: 'possible_off_track',
      rationale: '多次得到「不确定」回答，说明当前维度较难界定，建议换成更明确客观的标准。',
    };
  }
  return {
    status: 'effective',
    rationale: '提问逻辑稳步推进中，继续保持当前探索节奏。',
  };
}

/**
 * 4. 猜题人：提问偏航预警评估
 */
export async function evaluateOffTrackWarning(params: {
  theme: string;
  questions: Array<{ text: string; answer?: string | null }>;
}): Promise<AIOffTrackResult> {
  const answeredCount = params.questions.filter((q) => !!q.answer).length;
  if (!isAIConfigured() || answeredCount < 2) {
    return heuristicOffTrack(params.questions);
  }

  const qaHistory = formatPublicQA(params.questions);
  const systemPrompt = `你是一名逻辑与推理策略评估专家。请分析双人猜词游戏中猜词人目前的提问策略。
有效推进返回 "effective"；如果明显钻牛角尖或连续撞墙返回 "possible_off_track"；问答过少返回 "insufficient_info"。`;

  const userPrompt = `主题: ${params.theme}
历史问答:
${qaHistory}

请返回严格 JSON：
{
  "status": "effective" | "possible_off_track" | "insufficient_info",
  "rationale": "简短判定依据"
}`;

  try {
    const jsonStr = await callLLM(systemPrompt, userPrompt, 0.3, { maxTokens: 140 });
    const parsed = JSON.parse(jsonStr);
    const valid = ['effective', 'possible_off_track', 'insufficient_info'];
    const status = valid.includes(parsed.status) ? parsed.status : 'insufficient_info';
    return {
      status: status as OffTrackStatus,
      rationale: String(parsed.rationale || '保持当前探索思路即可。'),
    };
  } catch {
    return heuristicOffTrack(params.questions);
  }
}

/**
 * 5. 出题人：AI 灵感题库生成
 */
export async function generateWordCandidates(params: {
  theme: string;
  count?: number;
}): Promise<AICandidateWord[]> {
  const count = params.count || 4;
  const systemPrompt = `你是一款双人实时猜词游戏的题目设计专家。
请根据出题人指定的主题，生成一组富有创意、特征鲜明且适合二十问二分探索的词条。同一批词条不可重复。`;

  const userPrompt = `主题: ${params.theme}
数量: ${count} 个

要求：
1. 词条贴合分类，具有趣味性与辨识度；
2. 每个词条附带 10~25 字生动的提示/注释 (note)。

请返回严格 JSON：
{
  "words": [
    { "name": "北极熊", "note": "生活在极北冰原上的庞然巨兽" }
  ]
}`;

  const jsonStr = await callLLM(systemPrompt, userPrompt, 0.85, { maxTokens: 380 });
  const parsed = JSON.parse(jsonStr);
  const list = parsed.words || parsed.candidates || [];
  return list.slice(0, count).map((item: any) => ({
    name: String(item.name || '').trim(),
    note: String(item.note || '').trim(),
  }));
}

/**
 * 6. 出题人：事实查证助手
 */
export async function verifyQuestionFact(params: {
  secretWord: string;
  theme: string;
  questionText: string;
}): Promise<AIFactCheckResult> {
  const systemPrompt = `你是一名严谨的百科事实查证助手。
在猜词游戏中，出题人设定的秘密词条是【${params.secretWord}】（分类：${params.theme}）。
猜词人提出了一个是非问题。你需要帮助出题人客观核实事实。`;

  const userPrompt = `秘密词条: ${params.secretWord}
分类: ${params.theme}
猜词人问题: "${params.questionText}"

请判断该问题针对此秘密词条的答案应当是「是(yes)」、「不是(no)」还是「不确定/因情况而异(uncertain)」，并给出简明事实依据。

请返回严格 JSON：
{
  "suggestedAnswer": "yes" | "no" | "uncertain",
  "explanation": "简要事实依据（30字以内）"
}`;

  const jsonStr = await callLLM(systemPrompt, userPrompt, 0.2, { maxTokens: 140 });
  const parsed = JSON.parse(jsonStr);
  const valid = ['yes', 'no', 'uncertain'];
  const suggestedAnswer = valid.includes(parsed.suggestedAnswer) ? parsed.suggestedAnswer : 'uncertain';
  return {
    suggestedAnswer: suggestedAnswer as 'yes' | 'no' | 'uncertain',
    explanation: String(parsed.explanation || '请根据常识做出判断。'),
  };
}

export interface AIDrawCandidateWord {
  name: string;
  theme: string;
  drawHint: string;
  difficulty: 'easy' | 'medium' | 'hard';
}

/**
 * 7. 你画我猜：AI 智能生成适合手绘与竞猜的具象词条（具备历史排重能力）
 */
export async function generateDrawWordCandidates(params: {
  theme?: string;
  count?: number;
  excludeWords?: string[];
}): Promise<AIDrawCandidateWord[]> {
  const count = params.count || 4;
  const themeDesc =
    params.theme && params.theme !== '全部'
      ? `所属分类范围：【${params.theme}】。`
      : '涵盖水果、动物、日常用品、食物、交通建筑、自然等丰富类目。';
  const excludeText =
    params.excludeWords && params.excludeWords.length > 0
      ? `\n必须排除以下近期已经出现过的词条，绝不可重复：${params.excludeWords.slice(-50).join('、')}。`
      : '';

  const systemPrompt = `你是一款双人实时在线“你画我猜”游戏的资深出题专家。
你的任务是为画师生成一组极富画面感、特征直观、易于通过简单线条与颜色画出并供对方竞猜的词条。同一批词条内部绝对不可同名。`;

  const userPrompt = `【出题要求】
1. ${themeDesc}
2. 数量：生成恰好 ${count} 个互不相同的新词条。
3. 纯具象原则：必须是具体有形、可用简单画笔表现的物体（例如：水杯、小黄鸭、热气球、汉堡包、向日葵等），严禁抽象哲学概念（如“自由”、“时间”、“悲伤”等难以画出的词汇）。
4. 词长限制：词语长度严格为 2 到 4 个汉字。
5. 作画线索提示 (drawHint)：为每个词提供 15 字以内的趣味半程提示（例如：“一种两片圆面包夹肉饼的快餐”）。
6. 难度设定：默认适合普通玩家作画，兼顾辨识度与趣味性。${excludeText}

请严格返回如下 JSON 格式：
{
  "words": [
    {
      "name": "长颈鹿",
      "theme": "动物",
      "drawHint": "一种脖子极长的高大非洲动物",
      "difficulty": "easy"
    }
  ]
}`;

  const jsonStr = await callLLM(systemPrompt, userPrompt, 0.85, { maxTokens: 420 });
  const parsed = JSON.parse(jsonStr);
  const list = parsed.words || parsed.candidates || [];

  const seen = new Set<string>();
  const results: AIDrawCandidateWord[] = [];

  for (const item of list) {
    const name = String(item.name || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    results.push({
      name,
      theme: String(item.theme || params.theme || '生活').trim(),
      drawHint: String(item.drawHint || `一种常见的${item.theme || '事物'}`).trim(),
      difficulty: 'easy',
    });
    if (results.length >= count) break;
  }

  return results;
}

