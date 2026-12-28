import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const supabaseAnonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
const rawProxyPath = (process.env.NEXT_PUBLIC_SUPABASE_PROXY_PATH || '').trim();
const isWsDirect = (process.env.NEXT_PUBLIC_SUPABASE_WS_DIRECT || '').trim() === 'true';

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
  supabaseAnonKey &&
  !supabaseUrl.includes('your-project')
);

const isBrowser = typeof window !== 'undefined';
const isLocalHost =
  isBrowser && ['localhost', '127.0.0.1'].includes(window.location.hostname);

export const isUsingSupabaseProxy = Boolean(
  isBrowser &&
  !isLocalHost &&
  rawProxyPath &&
  rawProxyPath !== 'false' &&
  rawProxyPath !== 'direct'
);

const normalizedProxyPath =
  rawProxyPath && rawProxyPath.startsWith('/') ? rawProxyPath.replace(/\/+$/, '') : '/sb-proxy';

const proxyOriginPrefix = isBrowser ? `${window.location.origin}${normalizedProxyPath}` : '';

/**
 * 若开启代理且开启 NEXT_PUBLIC_SUPABASE_WS_DIRECT='true'：
 *   - clientUrl 保持原始 supabaseUrl，让 Realtime WebSocket 直连亚太/源站，避免免费版 CF 绕道；
 *   - global.fetch 拦截将 REST / Storage HTTP 请求透明重定向至同域 /sb-proxy 走 HTTP/3 边缘反代。
 * 若开启代理且未开启 WS 直连：
 *   - REST 与 WebSocket 统一走同域 /sb-proxy。
 */
const useSplitFetchProxy = isUsingSupabaseProxy && isWsDirect && isSupabaseConfigured;

export const effectiveSupabaseUrl =
  isUsingSupabaseProxy && !useSplitFetchProxy ? proxyOriginPrefix : supabaseUrl;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,24}$/;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function usernameToAuthEmail(username: string): string {
  return `${normalizeUsername(username)}@duospace.app`;
}

export function isValidUuid(str: string | null | undefined): boolean {
  if (!str) return false;
  return UUID_REGEX.test(str);
}

/**
 * 判断错误是否为数据库表/视图或 RPC 函数尚未创建（兼容 PostgreSQL 与 PostgREST schema cache 错误码）
 */
export function isMissingSchemaError(err: any): boolean {
  const code = String(err?.code || '');
  const message = String(err?.message || '');
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    /relation .* does not exist|function .* does not exist|could not find the table|could not find the function/i.test(
      message
    )
  );
}

const DEFAULT_SCHEMA_MISSING_TTL_MS = 5 * 60 * 1000;
const schemaMissingMemoryMap = new Map<string, number>();

function getSchemaCooldownStorageKey(key: string): string {
  return `duo_schema_missing_${key}`;
}

export function isSchemaMissingCooldownActive(key: string): boolean {
  const now = Date.now();
  const memUntil = schemaMissingMemoryMap.get(key) || 0;
  if (now < memUntil) return true;
  if (memUntil > 0 && now >= memUntil) {
    schemaMissingMemoryMap.delete(key);
  }
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(getSchemaCooldownStorageKey(key));
    if (!raw) return false;
    const until = Number(raw);
    if (Number.isFinite(until) && now < until) {
      schemaMissingMemoryMap.set(key, until);
      return true;
    }
    window.sessionStorage.removeItem(getSchemaCooldownStorageKey(key));
  } catch {
    // 忽略隐私模式或禁用 storage 异常
  }
  return false;
}

export function markSchemaMissingCooldown(
  key: string,
  ttlMs: number = DEFAULT_SCHEMA_MISSING_TTL_MS
): boolean {
  const alreadyActive = isSchemaMissingCooldownActive(key);
  const until = Date.now() + ttlMs;
  schemaMissingMemoryMap.set(key, until);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(getSchemaCooldownStorageKey(key), String(until));
    } catch {
      // 忽略 storage 异常
    }
  }
  return !alreadyActive;
}

export function clearSchemaMissingCooldown(key: string): void {
  schemaMissingMemoryMap.delete(key);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(getSchemaCooldownStorageKey(key));
    } catch {
      // 忽略 storage 异常
    }
  }
}

/**
 * 生成客户端标准 UUID v4（优先使用 crypto.randomUUID，兼容低版本 WebView / 非 HTTPS 局域网）
 */
export function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getRequestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return (input.method || 'GET').toUpperCase();
  }
  return 'GET';
}

function extractRawUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return String(input);
}

function executeFetch(url: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (typeof Request !== 'undefined' && input instanceof Request) {
    if (url !== input.url) {
      const rewritten = new Request(url, input);
      return init ? fetch(rewritten, init) : fetch(rewritten);
    }
    return fetch(input, init);
  }
  return fetch(url, init);
}

function isStreamBody(body: BodyInit | null | undefined): boolean {
  return typeof ReadableStream !== 'undefined' && body instanceof ReadableStream;
}

const customFetch: typeof fetch | undefined = isBrowser && isSupabaseConfigured
  ? async (input, init) => {
      const rawUrl = extractRawUrl(input);
      const method = getRequestMethod(input, init);
      const isIdempotent = method === 'GET' || method === 'HEAD';

      // 模式 A：动静分离代理，/sb-proxy 失败或未配置环境变量时平滑回退直连
      if (useSplitFetchProxy && rawUrl.startsWith(supabaseUrl)) {
        const proxiedUrl = `${proxyOriginPrefix}${rawUrl.slice(supabaseUrl.length)}`;
        const canCloneRequest =
          typeof Request !== 'undefined' && input instanceof Request && !input.bodyUsed;
        const canRetryBody = isIdempotent || !isStreamBody(init?.body);
        const fallbackReq = canCloneRequest && canRetryBody ? input.clone() : null;

        try {
          const res = await executeFetch(proxiedUrl, input, init);
          const proxyErr = res.headers.get('X-Proxy-Error');
          if (proxyErr === 'unconfigured' && (fallbackReq || !(input instanceof Request)) && canRetryBody) {
            return await executeFetch(rawUrl, fallbackReq ?? input, init);
          }
          if (isIdempotent && (res.status === 502 || res.status === 503 || res.status === 504)) {
            return await executeFetch(rawUrl, fallbackReq ?? input, init);
          }
          return res;
        } catch (err) {
          if ((fallbackReq || !(input instanceof Request)) && isIdempotent) {
            return await executeFetch(rawUrl, fallbackReq ?? input, init);
          }
          throw err;
        }
      }

      // 模式 B：直连或全量代理模式下，对偶发网络中断（如 ERR_CONNECTION_CLOSED）的幂等读请求做 1 次轻量重试
      const canCloneForRetry =
        isIdempotent && typeof Request !== 'undefined' && input instanceof Request && !input.bodyUsed;
      const backupInput = canCloneForRetry ? input.clone() : input;
      try {
        return await executeFetch(rawUrl, input, init);
      } catch (err) {
        if (isIdempotent) {
          await new Promise((r) => setTimeout(r, 250));
          return await executeFetch(rawUrl, backupInput, init);
        }
        throw err;
      }
    }
  : undefined;

/**
 * 将同域反代拼出的公共资源 URL 还原为标准 Supabase Storage 公开地址，避免数据库绑定反代前缀
 */
export function normalizeSupabasePublicUrl(url: string): string {
  if (!url || !supabaseUrl || !proxyOriginPrefix) return url;
  if (url.startsWith(proxyOriginPrefix)) {
    return `${supabaseUrl}${url.slice(proxyOriginPrefix.length)}`;
  }
  return url;
}

// 即使开发者初次未填 key，也初始化安全兜底客户端，防止组件报 undefined 致命崩溃
export const supabase: SupabaseClient = createClient(
  effectiveSupabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
    ...(customFetch ? { global: { fetch: customFetch } } : {}),
    realtime: {
      heartbeatIntervalMs: 15000,
      reconnectAfterMs: (tries: number) => {
        const schedule = [500, 1000, 2000, 5000, 8000];
        const idx = Math.max(0, tries - 1);
        return schedule[Math.min(idx, schedule.length - 1)];
      },
      params: {
        eventsPerSecond: 30, // 优化高频画笔广播
      },
    },
  }
);
