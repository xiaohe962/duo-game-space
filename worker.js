/**
 * DUOSPACE Cloudflare Workers Static Assets 边缘加速入口
 * 功能：
 * 1. /sb-proxy/* ：同域反代至 Supabase（剥离 cf-* / x-forwarded-* 冲突头，完整透传 HTTP 与 WebSocket 握手）
 * 2. 静态资源缓存（/_next/static/* immutable）已下沉至 public/_headers，由 Cloudflare Static Assets 零计费直接命中
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Supabase 同域反代路由（含 REST API、Storage 与 Realtime WebSocket）
    if (url.pathname.startsWith('/sb-proxy')) {
      const upstreamBase = (env.SUPABASE_UPSTREAM_URL || env.NEXT_PUBLIC_SUPABASE_URL || '')
        .trim()
        .replace(/\/+$/, '');
      if (!upstreamBase) {
        return new Response(
          JSON.stringify({
            error: 'SUPABASE_UPSTREAM_URL 未在 Cloudflare Worker 环境变量中配置',
          }),
          {
            status: 502,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }
        );
      }

      const targetPath = url.pathname.replace(/^\/sb-proxy/, '') || '/';
      const upstreamUrl = new URL(targetPath + url.search, upstreamBase);

      // 复制请求头并剥离 Cloudflare / 代理附加头，避免触发同托管于 CF 的 Supabase Error 1000 或 WAF 拦截
      const proxyHeaders = new Headers();
      for (const [key, value] of request.headers.entries()) {
        const lower = key.toLowerCase();
        if (
          lower.startsWith('cf-') ||
          lower.startsWith('x-forwarded-') ||
          lower === 'x-real-ip' ||
          lower === 'true-client-ip' ||
          lower === 'host'
        ) {
          continue;
        }
        proxyHeaders.set(key, value);
      }
      proxyHeaders.set('Host', upstreamUrl.host);

      const proxyRequest = new Request(upstreamUrl.toString(), {
        method: request.method,
        headers: proxyHeaders,
        body: request.method !== 'GET' && request.method !== 'HEAD' ? request.body : undefined,
        redirect: 'manual',
      });

      const response = await fetch(proxyRequest);

      // WebSocket 101 升级响应直接原生透传
      if (response.status === 101) {
        return response;
      }

      const resHeaders = new Headers(response.headers);
      resHeaders.set('X-Proxy-By', 'duospace-edge-worker');
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: resHeaders,
      });
    }

    // 2. 其余静态资源与页面交由 Cloudflare Assets 托管直接返回
    return env.ASSETS.fetch(request);
  },
};
