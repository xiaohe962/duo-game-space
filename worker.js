/**
 * DUOSPACE Cloudflare Workers Static Assets 边缘加速入口
 * 功能：
 * 1. /sb-proxy/* ：同域反代至 Supabase（完整透传 HTTP 方法、认证请求头及 WebSocket 握手），减少跨海二次握手与抖动
 * 2. /_next/static/* ：补充长期强缓存头 immutable，提升二次访问首屏秒开体验
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Supabase 同域反代路由（含 REST API、Storage 与 Realtime WebSocket）
    if (url.pathname.startsWith('/sb-proxy')) {
      const upstreamBase = (env.SUPABASE_UPSTREAM_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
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

      // 构造代理请求头：剔除原有 host，让目标节点按 upstreamBase 校验 SNI 与 Host
      const proxyHeaders = new Headers(request.headers);
      proxyHeaders.set('Host', upstreamUrl.host);

      const proxyRequest = new Request(upstreamUrl.toString(), {
        method: request.method,
        headers: proxyHeaders,
        body: request.method !== 'GET' && request.method !== 'HEAD' ? request.body : undefined,
        redirect: 'manual',
      });

      const response = await fetch(proxyRequest);

      // WebSocket 101 升级响应直接透传，不得包装 new Response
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

    // 2. 静态构建产物（带 Content Hash 的 JS/CSS）启用强缓存 immutable
    if (url.pathname.startsWith('/_next/static/')) {
      const assetResponse = await env.ASSETS.fetch(request);
      const cachedHeaders = new Headers(assetResponse.headers);
      cachedHeaders.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers: cachedHeaders,
      });
    }

    // 3. 其余静态资源与页面交由 Cloudflare Assets 托管返回
    return env.ASSETS.fetch(request);
  },
};
