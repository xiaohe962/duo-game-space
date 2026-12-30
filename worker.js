import { handleTurtle } from './worker/turtle.js';

// Best-effort burst control per Worker isolate. Limits are bounded in memory.
const windows = new Map();
function allowed(request, ai) {
  const key = (ai ? 'ai:' : 'sb:') + (request.headers.get('CF-Connecting-IP') || 'unknown');
  const now = Date.now();
  let item = windows.get(key);
  if (!item || now >= item.until) {
    if (windows.size >= 4096) windows.delete(windows.keys().next().value);
    item = { count: 0, until: now + 60000 };
    windows.set(key, item);
  }
  return ++item.count <= (ai ? 24 : 480);
}

async function limitBody(request, max) {
  if (!request.body) return request;
  if (Number(request.headers.get('Content-Length')) > max) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const headers = new Headers(request.headers);
  headers.delete('Content-Length');
  return new Request(request.url, { method: request.method, headers, body: new Blob(chunks) });
}

function buildProxyError(status, code, message) {
  return new Response(JSON.stringify({ error: message, code }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Proxy-By': 'duospace-edge-worker',
      'X-Proxy-Error': code,

      'Access-Control-Expose-Headers': 'X-Proxy-By, X-Proxy-Error',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Supabase 同域反代路由（含 REST API、Storage 与 Realtime WebSocket）
    const ai = url.pathname === '/turtle-ai';
    if (ai || url.pathname === '/sb-proxy' || url.pathname.startsWith('/sb-proxy/')) {
      const origin = request.headers.get('Origin');
      if ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
        return buildProxyError(403, 'denied', '仅支持本站请求');
      }
      if (!allowed(request, ai)) return buildProxyError(429, 'limited', '请求过于频繁，请稍后重试');
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: {
          'Access-Control-Allow-Origin': url.origin,
          'Access-Control-Allow-Methods': 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'apikey,authorization,content-type,prefer,range,x-client-info,x-upsert,cache-control',
          'Access-Control-Max-Age': '86400',
        } });
      }
      if (!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(request.method)) {
        return buildProxyError(405, 'method', '不支持此请求方式');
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
        if (parsedUpstream.protocol !== 'https:' || parsedUpstream.username || parsedUpstream.password) {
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
      if (!ai && (upstreamUrl.origin !== parsedUpstream.origin ||
          !/^\/(auth|rest|storage|realtime)\/v1(?:\/|$)/.test(upstreamUrl.pathname))) {
        return buildProxyError(403, 'path', '不支持此服务路径');
      }
      request = await limitBody(request, ai ? 16384 : 8 * 1024 * 1024);
      if (!request) return buildProxyError(413, 'too_large', '请求内容过大');
      if (ai) {
        try {
          return await handleTurtle(request, env, parsedUpstream.origin);
        } catch {
          return buildProxyError(502, 'judge_failed', '裁判暂不可用，请检查模型与服务端配置');
        }
      }

      // 复制请求头并剥离 Cloudflare / 代理附加头，避免触发同托管于 CF 的 Supabase Error 1000 或 WAF 拦截
      const proxyHeaders = new Headers();
      for (const [key, value] of request.headers.entries()) {
        const lower = key.toLowerCase();
        if (
          lower.startsWith('cf-') ||
          lower.startsWith('x-forwarded-') ||
          lower === 'x-real-ip' ||
          lower === 'true-client-ip' ||
          lower === 'cookie' || lower === 'host'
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
        ...(hasBody && request.body ? { body: request.body, duplex: 'half' } : {}),
        redirect: 'manual',
        ...(request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
          ? {} : { signal: AbortSignal.timeout(30000) }),
      });

      let response;
      try {
        response = await fetch(proxyRequest);
      } catch (err) {
        return buildProxyError(
          502,
          'upstream_failed',
          'Supabase 暂时无法连接，请稍后重试'
        );
      }

      // WebSocket 101 升级响应直接原生透传
      if (response.status === 101) {
        return response;
      }

      const resHeaders = new Headers(response.headers);
      resHeaders.delete('Access-Control-Allow-Origin');
      resHeaders.delete('Set-Cookie');
      resHeaders.set('Cache-Control', 'private, no-store');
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
