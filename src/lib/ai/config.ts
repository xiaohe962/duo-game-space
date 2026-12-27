/**
 * AI 配置读写、作用域隔离（房间共享 vs 个人本机）与 Supabase 云端同步
 *
 * 原则：
 * 1. 房间共享配置仅读写 `duo_room_ai_config_${pairCode}`，个人配置仅读写 `duo_guess_ai_config`；
 * 2. saveRoomSharedAIConfig / clearRoomAIConfig / 房间同步事件严禁覆写或误删个人配置；
 * 3. 切换至独立表 `room_ai_configs`（表未创建时平滑降级到旧 `user_status` 并 warn）；
 * 4. 所有写/删操作显式检查 Supabase 返回 error，失败抛出中文错误，不静默吞错；
 * 5. Broadcast 仅发送无密钥变更通知，杜绝 apiKey 经广播泄露；
 * 6. 远端查询成功返回 null 时主动清理本地房间缓存，根治“僵尸 Key”回魂。
 */

import { supabase, isSupabaseConfigured } from '@/lib/supabase/client';
import {
  AIConfig,
  AIConfigScope,
  AIProvider,
  DEFAULT_OPENAI_MODEL,
  normalizeGeminiModel,
  sanitizeApiKey,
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

export function dispatchAIConfigUpdated(detail?: AIConfig | null): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AI_CONFIG_UPDATED_EVENT, { detail: detail ?? null }));
}

function isRoomAIConfigsTableMissingError(error: any): boolean {
  const code = String(error?.code || '');
  const message = String(error?.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /room_ai_configs.*does not exist|could not find the table.*room_ai_configs/i.test(message)
  );
}

function normalizeLoadedConfig(
  parsed: Partial<AIConfig> | null | undefined,
  scope: AIConfigScope
): AIConfig | null {
  if (!parsed) return null;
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
  if (!row) return null;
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
 * 优先级：显式传入 pairCode 的房间共享配置 > 个人本机配置 > 环境变量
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

  const geminiEnv = sanitizeApiKey(process.env.NEXT_PUBLIC_GEMINI_API_KEY);
  const openaiEnv = sanitizeApiKey(
    process.env.NEXT_PUBLIC_OPENAI_API_KEY || process.env.NEXT_PUBLIC_DEEPSEEK_API_KEY
  );

  if (openaiEnv) {
    const baseUrl = process.env.NEXT_PUBLIC_OPENAI_BASE_URL?.trim() || 'https://api.deepseek.com';
    const isDeepSeek = baseUrl.includes('deepseek');
    return {
      provider: 'openai',
      apiKey: openaiEnv,
      baseUrl,
      model:
        process.env.NEXT_PUBLIC_OPENAI_MODEL?.trim() ||
        (isDeepSeek ? 'deepseek-chat' : 'gpt-4o-mini'),
      scope: 'personal',
    };
  }

  if (geminiEnv) {
    return {
      provider: 'gemini',
      apiKey: geminiEnv,
      baseUrl: process.env.NEXT_PUBLIC_GEMINI_BASE_URL?.trim(),
      model: normalizeGeminiModel(process.env.NEXT_PUBLIC_GEMINI_MODEL),
      scope: 'personal',
    };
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
  dispatchAIConfigUpdated(cleaned);
}

/**
 * 将远端房间配置行写入本地房间缓存（绝不覆盖个人配置，按指纹去重）
 */
export function applyRemoteRoomAIConfigRow(
  pairCode: string,
  row: any
): { changed: boolean; config: AIConfig | null } {
  const cfg = mapRoomConfigRow(row);
  if (!pairCode) return { changed: false, config: cfg };

  if (!cfg) {
    const hadLocal = clearLocalRoomAIConfig(pairCode, true);
    return { changed: hadLocal, config: null };
  }

  const prev = getRoomAIConfig(pairCode);
  const changed = getAIConfigFingerprint(prev) !== getAIConfigFingerprint(cfg);

  if (typeof window !== 'undefined') {
    localStorage.setItem(getRoomAIConfigStorageKey(pairCode), JSON.stringify(cfg));
  }
  if (changed) {
    clearGeminiModelCaches();
    dispatchAIConfigUpdated(cfg);
  }
  return { changed, config: cfg };
}

/**
 * 仅清除本地房间共享配置缓存（不触碰个人配置）
 */
export function clearLocalRoomAIConfig(pairCode: string, emitIfChanged = false): boolean {
  if (typeof window === 'undefined' || !pairCode) return false;
  const storageKey = getRoomAIConfigStorageKey(pairCode);
  const existed = localStorage.getItem(storageKey) !== null;
  localStorage.removeItem(storageKey);
  clearGeminiModelCaches();
  if (!emitIfChanged || existed) {
    dispatchAIConfigUpdated(null);
  }
  return existed;
}

/**
 * 保存房间共享 AI 配置（云端写入独立表 room_ai_configs + 无密钥广播）
 * 严禁覆写个人配置 duo_guess_ai_config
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
}): Promise<AIConfig> {
  const { pairCode, config, authorNickname, broadcastFn } = params;
  if (!pairCode) {
    saveAIConfig(config);
    return getPersonalAIConfig()!;
  }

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

  if (isSupabaseConfigured) {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) {
      console.warn('读取当前登录账号异常:', userError.message);
    }
    const ownerAccountId = userData?.user?.id || undefined;
    cleaned.ownerAccountId = ownerAccountId;

    const { error } = await supabase.from('room_ai_configs').upsert(
      {
        pair_code: pairCode,
        provider: cleaned.provider,
        api_key: cleaned.apiKey,
        base_url: cleaned.baseUrl || null,
        model: cleaned.model || '',
        owner_account_id: ownerAccountId || null,
        updated_by: cleaned.updatedBy || null,
        updated_at: nowIso,
      },
      { onConflict: 'pair_code' }
    );

    if (error) {
      if (isRoomAIConfigsTableMissingError(error)) {
        console.warn(
          '[AI Config] 尚未检测到 room_ai_configs 表，临时回退写入旧表 user_status。请尽快执行 supabase/migration_v12_room_ai_security.sql'
        );
        const { error: legacyErr } = await supabase.from('user_status').upsert({
          user_id: `room_ai_config_${pairCode}`,
          pair_code: pairCode,
          status_icon: 'ai_config',
          status_text: JSON.stringify({
            provider: cleaned.provider,
            apiKey: cleaned.apiKey,
            baseUrl: cleaned.baseUrl,
            model: cleaned.model,
            updatedBy: cleaned.updatedBy,
            updated_at: nowIso,
          }),
          updated_at: nowIso,
        });
        if (legacyErr) {
          throw new Error(`保存房间共享 AI 配置失败：${legacyErr.message}`);
        }
      } else {
        throw new Error(`保存房间共享 AI 配置失败：${error.message}`);
      }
    }
  }

  if (typeof window !== 'undefined') {
    localStorage.setItem(getRoomAIConfigStorageKey(pairCode), JSON.stringify(cleaned));
  }
  clearGeminiModelCaches();
  dispatchAIConfigUpdated(cleaned);

  // 无密钥轻量广播，仅通知对端重新拉取远端配置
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

/**
 * 从云端拉取房间共享 AI 配置（查询成功且 data === null 时主动清理本地缓存，根治僵尸 Key）
 */
export async function pullRemoteRoomAIConfig(pairCode: string): Promise<AIConfig | null> {
  if (!pairCode || !isSupabaseConfigured) return getRoomAIConfig(pairCode);

  try {
    const { data, error } = await supabase
      .from('room_ai_configs')
      .select('pair_code, provider, api_key, base_url, model, owner_account_id, updated_by, updated_at')
      .eq('pair_code', pairCode)
      .maybeSingle();

    if (error) {
      if (isRoomAIConfigsTableMissingError(error)) {
        console.warn(
          '[AI Config] 尚未检测到 room_ai_configs 表，临时回退读取旧表 user_status。请尽快执行 supabase/migration_v12_room_ai_security.sql'
        );
        const { data: legacyData, error: legacyErr } = await supabase
          .from('user_status')
          .select('status_text, updated_at')
          .eq('user_id', `room_ai_config_${pairCode}`)
          .maybeSingle();

        if (legacyErr) {
          console.warn('拉取旧表房间共享 AI 配置异常（保留本地缓存）:', legacyErr.message);
          return getRoomAIConfig(pairCode);
        }

        if (!legacyData?.status_text) {
          if (typeof window !== 'undefined') {
            localStorage.removeItem(getRoomAIConfigStorageKey(pairCode));
          }
          clearGeminiModelCaches();
          dispatchAIConfigUpdated(null);
          return null;
        }

        let parsed: any = null;
        try {
          parsed = JSON.parse(legacyData.status_text);
        } catch {
          parsed = null;
        }
        const cfg = normalizeLoadedConfig(
          parsed
            ? {
                ...parsed,
                updatedAt: parsed.updatedAt || parsed.updated_at || legacyData.updated_at,
              }
            : null,
          'room'
        );
        if (!cfg) {
          if (typeof window !== 'undefined') {
            localStorage.removeItem(getRoomAIConfigStorageKey(pairCode));
          }
          clearGeminiModelCaches();
          dispatchAIConfigUpdated(null);
          return null;
        }
        const prev = getRoomAIConfig(pairCode);
        const changed = getAIConfigFingerprint(prev) !== getAIConfigFingerprint(cfg);
        if (typeof window !== 'undefined') {
          localStorage.setItem(getRoomAIConfigStorageKey(pairCode), JSON.stringify(cfg));
        }
        if (changed) {
          clearGeminiModelCaches();
          dispatchAIConfigUpdated(cfg);
        }
        return cfg;
      }

      console.warn('拉取房间共享 AI 配置异常（保留本地缓存）:', error.message);
      return getRoomAIConfig(pairCode);
    }

    if (!data) {
      if (typeof window !== 'undefined') {
        localStorage.removeItem(getRoomAIConfigStorageKey(pairCode));
      }
      clearGeminiModelCaches();
      dispatchAIConfigUpdated(null);
      return null;
    }

    const cfg = mapRoomConfigRow(data);
    if (!cfg) {
      if (typeof window !== 'undefined') {
        localStorage.removeItem(getRoomAIConfigStorageKey(pairCode));
      }
      clearGeminiModelCaches();
      dispatchAIConfigUpdated(null);
      return null;
    }

    const prev = getRoomAIConfig(pairCode);
    const changed = getAIConfigFingerprint(prev) !== getAIConfigFingerprint(cfg);
    if (typeof window !== 'undefined') {
      localStorage.setItem(getRoomAIConfigStorageKey(pairCode), JSON.stringify(cfg));
    }
    if (changed) {
      clearGeminiModelCaches();
      dispatchAIConfigUpdated(cfg);
    }
    return cfg;
  } catch (err) {
    console.warn('拉取房间共享 AI 配置异常（保留本地缓存）:', err);
    return getRoomAIConfig(pairCode);
  }
}

/**
 * 清除房间共享配置（传入 pairCode 时绝不误删个人本机配置）
 */
export async function clearRoomAIConfig(
  pairCode?: string,
  broadcastFn?: (event: string, payload?: any) => void
): Promise<void> {
  if (!pairCode) {
    clearPersonalAIConfig();
    return;
  }

  if (isSupabaseConfigured) {
    const { error } = await supabase
      .from('room_ai_configs')
      .delete()
      .eq('pair_code', pairCode);

    if (error) {
      if (isRoomAIConfigsTableMissingError(error)) {
        console.warn(
          '[AI Config] 尚未检测到 room_ai_configs 表，临时回退清理旧表 user_status。请尽快执行 supabase/migration_v12_room_ai_security.sql'
        );
        const { error: legacyErr } = await supabase
          .from('user_status')
          .delete()
          .eq('user_id', `room_ai_config_${pairCode}`);
        if (legacyErr) {
          throw new Error(`清除房间共享 AI 配置失败：${legacyErr.message}`);
        }
      } else {
        throw new Error(`清除房间共享 AI 配置失败：${error.message}`);
      }
    }
  }

  if (typeof window !== 'undefined') {
    localStorage.removeItem(getRoomAIConfigStorageKey(pairCode));
  }
  clearGeminiModelCaches();
  dispatchAIConfigUpdated(null);

  if (isSupabaseConfigured && broadcastFn) {
    try {
      broadcastFn('ROOM:AI_CONFIG_CLEAR', {
        pairCode,
        action: 'cleared',
        updatedAt: new Date().toISOString(),
      });
    } catch {}
  }
}

export function clearPersonalAIConfig(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(STORAGE_KEY_PERSONAL);
  clearGeminiModelCaches();
  dispatchAIConfigUpdated(null);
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
