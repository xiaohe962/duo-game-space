/** 房间密钥仅在当前页面会话内缓存。本机个人密钥保留原有存储位置。 */
import {
  supabase,
  isSupabaseConfigured,
  isSchemaMissingCooldownActive,
  markSchemaMissingCooldown,
  clearSchemaMissingCooldown,
} from '@/lib/supabase/client';
import {
  AIConfig,
  AIConfigScope,
  AIProvider,
  DEFAULT_OPENAI_MODEL,
  normalizeGeminiModel,
  sanitizeApiKey,
  validateAIBaseUrl,
} from './types';
import { clearGeminiModelCaches } from './geminiAdapter';

export const STORAGE_KEY_PERSONAL = 'duo_guess_ai_config';
export const AI_CONFIG_UPDATED_EVENT = 'duo_ai_config_updated';

export function getRoomAIConfigStorageKey(pairCode: string): string {
  return `duo_room_ai_config_${pairCode}`;
}

export function getAIConfigFingerprint(cfg: AIConfig | null | undefined): string {
  if (!cfg || cfg.provider === 'none' || !cfg.apiKey) return '';
  return [
    cfg.provider,
    cfg.apiKey,
    cfg.baseUrl || '',
    cfg.model || '',
    cfg.updatedAt || '',
    cfg.updatedBy || '',
  ].join('|');
}

export function dispatchAIConfigUpdated(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AI_CONFIG_UPDATED_EVENT));
}

const ROOM_AI_MISSING_KEY = 'room_ai_configs';
const roomCache = new Map<string, AIConfig>();
const roomReads = new Map<string, Promise<AIConfig | null>>();
const roomWrites = new Map<string, AbortController>();
const missingTableMessage = '房间共享配置尚未初始化，请先完成数据库升级。可切到「仅存本机」使用。';

export function invalidateRoomAIRequests(pairCode?: string | null): void {
  const codes = pairCode ? [pairCode] : Array.from(new Set([
    ...roomReads.keys(), ...roomWrites.keys(), ...roomCache.keys(),
  ]));
  for (const code of codes) {
    roomReads.delete(code);
    roomWrites.get(code)?.abort();
    roomWrites.delete(code);
    roomCache.delete(code);
  }
  if (isSupabaseConfigured && typeof window !== 'undefined') {
    try {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith('duo_room_ai_config_')) localStorage.removeItem(k);
      }
    } catch { /* 禁用本地存储时仍允许使用当前会话 */ }
  }
}

function checkRoomError(error: { code?: string; message?: string } | null): void {
  if (!error) return;
  if (error.code === '42P01' || error.code === 'PGRST205') {
    markSchemaMissingCooldown(ROOM_AI_MISSING_KEY);
    throw new Error(missingTableMessage);
  }
  throw new Error('房间共享配置同步失败，请检查登录状态与网络后重试');
}

function normalizeLoadedConfig(
  parsed: Partial<AIConfig> | null | undefined,
  scope: AIConfigScope
): AIConfig | null {
  if (!parsed || typeof parsed.apiKey !== 'string') return null;
  try { validateAIBaseUrl(parsed.baseUrl); } catch { return null; }
  const key = sanitizeApiKey(parsed.apiKey);
  if (!key) return null;
  const rawProvider = parsed.provider;
  const provider: AIProvider =
    rawProvider === 'gemini' || rawProvider === 'openai'
      ? rawProvider
      : key.startsWith('sk-')
      ? 'openai'
      : 'gemini';
  const model =
    provider === 'openai'
      ? parsed.model?.trim() || DEFAULT_OPENAI_MODEL
      : normalizeGeminiModel(parsed.model);

  return {
    provider,
    apiKey: key,
    baseUrl: parsed.baseUrl?.trim() || undefined,
    model,
    updatedBy: scope === 'room' ? parsed.updatedBy?.trim() || undefined : undefined,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    ownerAccountId:
      scope === 'room' && typeof parsed.ownerAccountId === 'string'
        ? parsed.ownerAccountId
        : undefined,
    scope,
  };
}

function mapRoomConfigRow(row: any): AIConfig | null {
  if (!row || !row.owner_account_id) return null;
  return normalizeLoadedConfig(
    {
      provider: row.provider,
      apiKey: row.api_key,
      baseUrl: row.base_url || undefined,
      model: row.model || '',
      updatedBy: row.updated_by || undefined,
      updatedAt: row.updated_at || undefined,
      ownerAccountId: row.owner_account_id || undefined,
    },
    'room'
  );
}

export function getRoomAIConfig(pairCode?: string): AIConfig | null {
  if (typeof window === 'undefined' || !pairCode) return null;
  if (isSupabaseConfigured) return roomCache.get(pairCode) ?? null;
  try {
    const raw = localStorage.getItem(getRoomAIConfigStorageKey(pairCode));
    if (!raw) return null;
    return normalizeLoadedConfig(JSON.parse(raw) as Partial<AIConfig>, 'room');
  } catch {
    return null;
  }
}

export function getPersonalAIConfig(): AIConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PERSONAL);
    if (!raw) return null;
    return normalizeLoadedConfig(JSON.parse(raw) as Partial<AIConfig>, 'personal');
  } catch {
    return null;
  }
}

/**
 * 获取当前有效的 AI 配置（不再隐式读取 localStorage 中的 duo_pair_code）
 * 优先级：显式传入 pairCode 的房间共享配置 > 个人本机配置
 */
export function getAIConfig(pairCode?: string): AIConfig {
  if (typeof window !== 'undefined') {
    if (pairCode) {
      const roomCfg = getRoomAIConfig(pairCode);
      if (roomCfg) return roomCfg;
    }

    const personalCfg = getPersonalAIConfig();
    if (personalCfg) return personalCfg;
  }

  return {
    provider: 'none',
    apiKey: '',
    model: 'none',
  };
}

/**
 * 仅保存个人本机 AI 配置（不会写入房间共享缓存或云端）
 */
export function saveAIConfig(config: {
  provider: AIProvider;
  apiKey: string;
  baseUrl?: string;
  model?: string;
}): void {
  if (typeof window === 'undefined') return;
  const cleanKey = sanitizeApiKey(config.apiKey);
  if (!cleanKey || config.provider === 'none') {
    throw new Error('请输入有效的 API Key');
  }
  validateAIBaseUrl(config.baseUrl);
  const cleaned: AIConfig = {
    provider: config.provider,
    apiKey: cleanKey,
    baseUrl: config.baseUrl?.trim() || undefined,
    model:
      config.provider === 'openai'
        ? config.model?.trim() || DEFAULT_OPENAI_MODEL
        : normalizeGeminiModel(config.model),
    updatedAt: new Date().toISOString(),
    scope: 'personal',
  };
  localStorage.setItem(STORAGE_KEY_PERSONAL, JSON.stringify(cleaned));
  clearGeminiModelCaches();
  dispatchAIConfigUpdated();
}

/**
 * 将远端房间配置行写入本地房间缓存（绝不覆盖个人配置，按指纹去重）
 */
export function applyRemoteRoomAIConfigRow(
  pairCode: string,
  row: any
): { changed: boolean; config: AIConfig | null } {
  const cfg = mapRoomConfigRow(row);
  if (!pairCode || (row && row.pair_code !== pairCode)) {
    return { changed: false, config: null };
  }
  roomReads.delete(pairCode);
  if (!cfg) return { changed: clearLocalRoomAIConfig(pairCode, true), config: null };
  const changed = getAIConfigFingerprint(getRoomAIConfig(pairCode)) !== getAIConfigFingerprint(cfg);
  roomCache.set(pairCode, cfg);
  if (changed) {
    clearGeminiModelCaches();
    dispatchAIConfigUpdated();
  }
  return { changed, config: cfg };
}

export function clearLocalRoomAIConfig(pairCode: string, emitIfChanged = false): boolean {
  if (typeof window === 'undefined' || !pairCode) return false;
  roomReads.delete(pairCode);
  const existed = Boolean(getRoomAIConfig(pairCode));
  roomCache.delete(pairCode);
  if (!isSupabaseConfigured) localStorage.removeItem(getRoomAIConfigStorageKey(pairCode));
  if (!emitIfChanged || existed) {
    clearGeminiModelCaches();
    dispatchAIConfigUpdated();
  }
  return existed;
}

async function writeRoomConfig(pairCode: string, cfg: AIConfig | null): Promise<void> {
  if (roomWrites.has(pairCode)) throw new Error('正在同步配置，请稍候');
  roomReads.delete(pairCode);
  if (!isSupabaseConfigured) {
    if (cfg) {
      localStorage.setItem(getRoomAIConfigStorageKey(pairCode), JSON.stringify(cfg));
      clearGeminiModelCaches();
      dispatchAIConfigUpdated();
    } else clearLocalRoomAIConfig(pairCode);
    return;
  }
  const controller = new AbortController();
  const { signal } = controller;
  roomWrites.set(pairCode, controller);
  const requireCurrent = () => {
    if (signal.aborted) throw new Error('房间已切换，请在当前房间重新设置');
  };
  try {
    clearSchemaMissingCooldown(ROOM_AI_MISSING_KEY);
    if (!cfg) {
      const { error } = await supabase.from('room_ai_configs').delete()
        .eq('pair_code', pairCode).abortSignal(signal);
      requireCurrent();
      checkRoomError(error);
      clearLocalRoomAIConfig(pairCode);
      return;
    }
    const { data: userData, error: userError } = await supabase.auth.getUser();
    requireCurrent();
    if (userError || !userData?.user?.id) throw new Error('无法确认当前账号，请重新登录后保存');
    cfg.ownerAccountId = userData.user.id;
    const { data, error } = await supabase.from('room_ai_configs').upsert({
      pair_code: pairCode,
      provider: cfg.provider,
      api_key: cfg.apiKey,
      base_url: cfg.baseUrl || null,
      model: cfg.model || '',
      owner_account_id: cfg.ownerAccountId,
      updated_by: cfg.updatedBy || null,
      updated_at: cfg.updatedAt,
    }, { onConflict: 'pair_code' }).select().abortSignal(signal).single();
    requireCurrent();
    checkRoomError(error);
    if (!data?.owner_account_id) throw new Error('未收到保存确认，请刷新后核对配置');
    applyRemoteRoomAIConfigRow(pairCode, data);
  } finally {
    if (roomWrites.get(pairCode) === controller) roomWrites.delete(pairCode);
  }
}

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
}): Promise<AIConfig> {
  const { pairCode, config, authorNickname, broadcastFn } = params;
  if (!pairCode) throw new Error('未连接房间，请切换到「仅存本机」');
  validateAIBaseUrl(config.baseUrl);

  const cleanKey = sanitizeApiKey(config.apiKey);
  if (!cleanKey || (config.provider !== 'gemini' && config.provider !== 'openai')) {
    throw new Error('请选择服务商并输入有效的 API Key');
  }

  const nowIso = new Date().toISOString();
  const cleaned: AIConfig = {
    provider: config.provider,
    apiKey: cleanKey,
    baseUrl: config.baseUrl?.trim() || undefined,
    model:
      config.provider === 'openai'
        ? config.model?.trim() || DEFAULT_OPENAI_MODEL
        : normalizeGeminiModel(config.model),
    updatedBy: authorNickname || '房内玩家',
    updatedAt: nowIso,
    scope: 'room',
  };

  await writeRoomConfig(pairCode, cleaned);
  if (isSupabaseConfigured && broadcastFn) {
    try {
      broadcastFn('ROOM:AI_CONFIG_SYNC', {
        pairCode,
        action: 'updated',
        updatedAt: nowIso,
        authorNickname: authorNickname || '队友',
      });
    } catch (err) {
      console.warn('广播房间 AI 配置变更通知异常:', err);
    }
  }

  return cleaned;
}

// 同一房间合并在途读取。保存、删除、切房或收到新行后，旧读取不得回填。
export function pullRemoteRoomAIConfig(pairCode: string): Promise<AIConfig | null> {
  if (!pairCode || !isSupabaseConfigured || roomWrites.has(pairCode)) {
    return Promise.resolve(getRoomAIConfig(pairCode));
  }
  if (isSchemaMissingCooldownActive(ROOM_AI_MISSING_KEY)) return Promise.resolve(null);
  const existing = roomReads.get(pairCode);
  if (existing) return existing;
  const request: Promise<AIConfig | null> = Promise.resolve().then(async () => {
    try {
      if (roomReads.get(pairCode) !== request) return getRoomAIConfig(pairCode);
      const { data, error } = await supabase.from('room_ai_configs')
        .select('pair_code, provider, api_key, base_url, model, owner_account_id, updated_by, updated_at')
        .eq('pair_code', pairCode).maybeSingle();
      if (roomReads.get(pairCode) !== request) return getRoomAIConfig(pairCode);
      checkRoomError(error);
      return applyRemoteRoomAIConfigRow(pairCode, data).config;
    } catch {
      if (roomReads.get(pairCode) === request && isSchemaMissingCooldownActive(ROOM_AI_MISSING_KEY)) {
        clearLocalRoomAIConfig(pairCode, true);
        console.warn(missingTableMessage);
      }
      return getRoomAIConfig(pairCode);
    } finally {
      if (roomReads.get(pairCode) === request) roomReads.delete(pairCode);
    }
  });
  roomReads.set(pairCode, request);
  return request;
}

export async function clearRoomAIConfig(
  pairCode?: string,
  broadcastFn?: (event: string, payload?: any) => void
): Promise<void> {
  if (!pairCode) throw new Error('未连接房间，请重新连接后再清除配置');
  await writeRoomConfig(pairCode, null);
  if (isSupabaseConfigured && broadcastFn) {
    broadcastFn('ROOM:AI_CONFIG_CLEAR', {
      pairCode, action: 'cleared', updatedAt: new Date().toISOString(),
    });
  }
}

export function clearPersonalAIConfig(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(STORAGE_KEY_PERSONAL);
  clearGeminiModelCaches();
  dispatchAIConfigUpdated();
}

export function clearAIConfig(): void {
  clearPersonalAIConfig();
}

export function isAIConfigured(pairCode?: string): boolean {
  const config = getAIConfig(pairCode);
  return config.provider !== 'none' && !!config.apiKey;
}

export function getAIModelDisplayName(pairCode?: string): string {
  const config = getAIConfig(pairCode);
  if (config.provider === 'openai') {
    const short = (config.model || '').split('/').pop()?.trim() || DEFAULT_OPENAI_MODEL;
    const lower = short.toLowerCase();
    if (lower === 'deepseek-chat') return 'DeepSeek';
    if (lower.includes('deepseek-reasoner')) return 'deepseek-reasoner';
    if (lower.includes('deepseek-r1')) return 'deepseek-r1';
    return short;
  }
  if (config.provider === 'gemini') {
    return config.model ? config.model : 'Gemini (自动)';
  }
  return '未配置';
}
