import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const supabaseAnonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
const rawProxyPath = (process.env.NEXT_PUBLIC_SUPABASE_PROXY_PATH || '').trim();

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
  supabaseAnonKey &&
  !supabaseUrl.includes('your-project')
);

/**
 * 同域边缘反代路径支持：
 * 若配置了 NEXT_PUBLIC_SUPABASE_PROXY_PATH（如 /sb-proxy），在生产域下优先走同域反代以降低跨海 TLS 与抖动；
 * 未配置或本地 localhost 调试时自动回退直连 NEXT_PUBLIC_SUPABASE_URL。
 */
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

export const effectiveSupabaseUrl = isUsingSupabaseProxy
  ? `${window.location.origin}${normalizedProxyPath}`
  : supabaseUrl;

// 即使开发者初次未填 key，也初始化安全兜底客户端，防止组件报 undefined 致命崩溃
export const supabase: SupabaseClient = createClient(
  effectiveSupabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  {
    auth: {
      persistSession: false,
    },
    realtime: {
      params: {
        eventsPerSecond: 30, // 优化高频画笔广播
      },
    },
  }
);
