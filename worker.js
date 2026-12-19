/**
 * DUOSPACE Cloudflare Workers Static Assets 边缘加速入口
 * 功能：
 * 1. /sb-proxy & /sb-proxy/* ：同域反代至 Supabase（剥离 cf-* / x-forwarded-* 冲突头，完整透传 HTTP 与 WebSocket 握手）
 * 2. 静态资源缓存（/_next/static/* immutable）已下沉至 public/_headers，由 Cloudflare Static Assets 零计费直接命中
 */

function buildProxyError(status, code, message) {
  return new Response(JSON.stringify({ error: message, code }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Proxy-By': 'duospace-edge-worker',
      'X-Proxy-Error': code,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'X-Proxy-By, X-Proxy-Error',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Supabase 同域反代路由（含 REST API、Storage 与 Realtime WebSocket）
    if (url.pathname === '/sb-proxy' || url.pathname.startsWith('/sb-proxy/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': request.headers.get('Origin') || '*',
            'Access-Control-Allow-Methods': 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS',
            'Access-Control-Allow-Headers':
              request.headers.get('Access-Control-Request-Headers') ||
              'apikey,authorization,content-type,prefer,range,x-client-info,x-upsert,cache-control',
            'Access-Control-Max-Age': '86400',
            'X-Proxy-By': 'duospace-edge-worker',
          },
        });
      }

      const upstreamBase = (env.SUPABASE_UPSTREAM_URL || env.NEXT_PUBLIC_SUPABASE_URL || '')
        .trim()
        .replace(/\/+$/, '');
      if (!upstreamBase) {
        return buildProxyError(
          502,
          'unconfigured',
          'SUPABASE_UPSTREAM_URL 未在 Cloudflare Worker 环境变量中配置'
        );
      }

      let parsedUpstream;
      try {
        parsedUpstream = new URL(upstreamBase);
        if (parsedUpstream.protocol !== 'https:' && parsedUpstream.protocol !== 'http:') {
          throw new Error('unsupported protocol');
        }
      } catch (_) {
        return buildProxyError(
          502,
          'unconfigured',
          'SUPABASE_UPSTREAM_URL 格式无效，请填写完整的 https://xxx.supabase.co 地址'
        );
      }

      const targetPath = url.pathname.replace(/^\/sb-proxy/, '') || '/';
      const upstreamUrl = new URL(targetPath + url.search, parsedUpstream.origin);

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

      const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
      const proxyRequest = new Request(upstreamUrl.toString(), {
        method: request.method,
        headers: proxyHeaders,
        body: hasBody ? request.body : undefined,
        redirect: 'manual',
      });

      let response;
      try {
        response = await fetch(proxyRequest);
      } catch (err) {
        return buildProxyError(
          502,
          'upstream_failed',
          `Supabase 上游请求失败: ${err && err.message ? err.message : 'network error'}`
        );
      }

      // WebSocket 101 升级响应直接原生透传
      if (response.status === 101) {
        return response;
      }

      const resHeaders = new Headers(response.headers);
      resHeaders.set('X-Proxy-By', 'duospace-edge-worker');
      const existingExpose = resHeaders.get('Access-Control-Expose-Headers');
      const exposeSet = new Set(
        (existingExpose || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
      exposeSet.add('X-Proxy-By');
      exposeSet.add('X-Proxy-Error');
      resHeaders.set('Access-Control-Expose-Headers', Array.from(exposeSet).join(', '));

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
