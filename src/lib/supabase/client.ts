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

const proxiedFetch: typeof fetch | undefined = useSplitFetchProxy
  ? (input, init) => {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
          ? input.toString()
          : typeof Request !== 'undefined' && input instanceof Request
          ? input.url
          : String(input);

      const nextUrl = rawUrl.startsWith(supabaseUrl)
        ? `${proxyOriginPrefix}${rawUrl.slice(supabaseUrl.length)}`
        : rawUrl;

      if (typeof Request !== 'undefined' && input instanceof Request) {
        if (nextUrl !== input.url) {
          return fetch(nextUrl, (init ?? input) as unknown as RequestInit);
        }
        return fetch(input, init);
      }
      return fetch(nextUrl, init);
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
      persistSession: false,
    },
    ...(proxiedFetch ? { global: { fetch: proxiedFetch } } : {}),
    realtime: {
      params: {
        eventsPerSecond: 30, // 优化高频画笔广播
      },
    },
  }
);
