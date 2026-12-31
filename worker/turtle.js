import {
  generateTurtleSoupPuzzle, judgeTurtleSoupQuestion, judgeTurtleSoupGuessBottom,
  generateTurtleSoupHint, generateTurtleSoupRecap,
} from '../src/lib/ai/turtleLogic.ts';
import { EXCLUDED_GEMINI_MODEL_RE, scoreGeminiModel, getDefaultThinkingMode } from '../src/lib/ai/geminiModels.ts';

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (message, status) => json({ error: message }, status);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const geminiBase = 'https://generativelanguage.googleapis.com';
const bases = ['https://api.deepseek.com', 'https://api.deepseek.com/v1',
  'https://api.siliconflow.cn/v1', 'https://api.openai.com/v1', 'https://api.openai.com'];

// Only fixed, local error messages may reach the player. Never forward upstream response bodies.
class ProviderError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function providerError(status) {
  if (status === 429) return new ProviderError(429, 'AI 请求过于频繁或额度已用完，请稍后再试或检查配额');
  if (status === 401 || status === 403) return new ProviderError(400, 'AI 密钥无效或没有访问权限，请在设置中测试连接');
  if (status === 404) return new ProviderError(400, '所选模型不可用，请在 AI 设置中重新选择');
  if (status === 400) return new ProviderError(400, '模型不支持当前参数，请在 AI 设置中测试或更换模型');
  if (status === 408) return new ProviderError(504, 'AI 响应超时，请稍后重试');
  return new ProviderError(502, 'AI 服务暂时繁忙，请稍后重试');
}

function sanitizeServiceKey(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/^Bearer\s+/i, '').trim();
  return s;
}

function isValidHeaderSecret(s) {
  return /^[\x21-\x7e]{16,4096}$/.test(s);
}

async function fetchNoRedirect(url, options) {
  const res = await fetch(url, { ...options, redirect: 'manual' });
  if (res.status >= 300 && res.status < 400) {
    throw providerError(502);
  }
  return res;
}

// Per-isolate, per-endpoint and per-key. Retain only the digest and the model IDs.
const discoveries = new Map();
async function discover(prefix, headers) {
  const bytes = new TextEncoder().encode(prefix + '\n' + headers['x-goog-api-key']);
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join('.');
  const cached = discoveries.get(id);
  if (cached && Date.now() < cached.expiresAt) return cached.models;
  const until = Date.now() + 8000;
  const load = async () => {
    const response = await fetchNoRedirect(prefix + '/models?pageSize=100', {
      headers, signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
    });
    if (!response.ok) throw providerError(response.status === 400 ? 401 : response.status);
    return (await response.json()).models || [];
  };
  let choices;
  try {
    choices = await load().catch(err => {
      if (!(err instanceof TypeError) || until - Date.now() < 1500) throw err;
      return load();
    });
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw providerError(err.name === 'TimeoutError' ? 408 : 502);
  }
  const models = choices
    .filter(m => /^models\/gemini-[\w.-]+$/.test(m.name || '') &&
      !EXCLUDED_GEMINI_MODEL_RE.test(m.name) &&
      (!Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent')))
    .map(m => m.name.slice(7))
    .sort((a, b) => scoreGeminiModel(b) - scoreGeminiModel(a) || a.localeCompare(b))
    .slice(0, 3);
  if (!models.length) throw providerError(404);
  if (discoveries.size >= 64) discoveries.delete(discoveries.keys().next().value);
  discoveries.set(id, { models, expiresAt: Date.now() + 600000 });
  return models;
}

// Never let a request choose an arbitrary server to receive the puzzle or the key.
function provider(config, env) {
  const gemini = config.provider === 'gemini';
  if (!gemini && config.provider !== 'openai') return null;
  const key = config.apiKey;
  if (typeof key !== 'string' || !key || /[\s\x00-\x1f]/.test(key) || key.length > 2048) return null;
  const base = String(config.baseUrl || (gemini ? geminiBase : bases[0]))
    .trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
    .replace(gemini ? /\/(?:models|openai)$/i : /\/$/, '');
  const extra = (env.TURTLE_AI_BASES || '').split(',').map(x => x.trim().replace(/\/+$/, '')).filter(Boolean);
  const allowed = gemini ? [geminiBase, geminiBase + '/v1beta', geminiBase + '/v1'] : bases;
  if (!base.startsWith('https://') || ![...allowed, ...extra].includes(base)) return null;
  const model = String(config.model || '').replace(/^models\//, '');
  if (model && !/^[\w./:-]{1,160}$/.test(model)) return null;
  return async (system, prompt, temperature, options) => {
    const headers = { 'Content-Type': 'application/json' };
    const budget = options.maxTokens || 700;
    const perCallTimeout = Math.min(options.timeoutMs || 20000, 22000);
    if (gemini) {
      const prefix = /\/v1(beta)?$/.test(base) ? base : base + '/v1beta';
      headers['x-goog-api-key'] = key;
      const deadline = Date.now() + perCallTimeout;
      const candidates = !model || model === 'auto' ? await discover(prefix, headers) : [model];
      let attemptsLeft = 6;
      let lastStatus = 503;
      let networkRetried = false;
      for (const selected of [...candidates]) {
        const target = prefix + '/models/' + encodeURIComponent(selected) + ':generateContent';
        const mode = getDefaultThinkingMode(selected);
        let thinkingConfig = mode === 'budget_zero' ? { thinkingBudget: 0 }
          : mode === 'level_minimal' ? { thinkingLevel: 'minimal' } : null;
        let useJsonMime = true;
        while (attemptsLeft > 0 && deadline - Date.now() > 500) {
          attemptsLeft--;
          const maxOutputTokens = !thinkingConfig
            ? Math.max(budget * 4, 2048)
            : thinkingConfig.thinkingLevel
              ? Math.max(budget * 4, 1024)
              : Math.max(budget, 512);
          const generationConfig = {
            temperature,
            maxOutputTokens,
            ...(useJsonMime ? { responseMimeType: 'application/json' } : {}),
            ...(thinkingConfig ? { thinkingConfig } : {}),
          };
          let data;
          try {
            const res = await fetchNoRedirect(target, {
              method: 'POST', headers,
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: system }] },
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig,
              }),
              signal: AbortSignal.timeout(Math.min(deadline - Date.now(), candidates.length > 1 ? 9500 : perCallTimeout)),
            });
            data = await res.json().catch(err => {
              if (err.name === 'TimeoutError' || err.name === 'AbortError') throw err;
              return {};
            });
            if (!res.ok) {
              lastStatus = res.status;
              if (res.status === 400) {
                const reason = String(data?.error?.message || '');
                if (/api.?key/i.test(reason) || data?.error?.details?.some(d => d.reason === 'API_KEY_INVALID'))
                  throw providerError(401);
                if (thinkingConfig && /thinking|invalid.?argument/i.test(reason)) {
                  thinkingConfig = thinkingConfig.thinkingBudget === 0 ? { thinkingLevel: 'minimal' } : null;
                  continue;
                }
                if (useJsonMime && /response.?mime|json mode|structured output/i.test(reason)) {
                  useJsonMime = false;
                  continue;
                }
              }
              if (res.status === 401 || res.status === 403) throw providerError(res.status);
              if (res.status === 400 && candidates.length === 1) throw providerError(400);
              // On 404, 429, 5xx, or model-specific 400, try next candidate model.
              break;
            }
          } catch (err) {
            if (err instanceof ProviderError) throw err;
            if (err instanceof TypeError) {
              if (networkRetried || deadline - Date.now() < 1500) throw providerError(502);
              networkRetried = true;
              lastStatus = 502;
              continue;
            }
            lastStatus = err.name === 'TimeoutError' || err.name === 'AbortError' ? 408 : 502;
            break;
          }
          const cand = data?.candidates?.[0];
          if (data?.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCKLIST|RECITATION|SPII/.test(cand?.finishReason))
            throw new ProviderError(422, '模型拒绝了本次内容，请换个问法、题材或使用人工主持');
          const text = cand?.content?.parts?.filter(p => !p.thought).map(p => p.text).join('') || '';
          lastStatus = 502;
          if (!text.trim()) break;
          if (cand?.finishReason === 'MAX_TOKENS') {
            try { JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); }
            catch { break; }
          }
          // Prefer the model that actually responded for subsequent turns in this isolate.
          if (candidates[0] !== selected) {
            candidates.splice(candidates.indexOf(selected), 1);
            candidates.unshift(selected);
          }
          return text;
        }
      }
      throw providerError(lastStatus);
    }

    headers.Authorization = 'Bearer ' + key;
    const chosenModel = model || 'deepseek-chat';
    const isReasoning = /(reasoner|thinking|^(?:o1|o3|o4)(?:[-_]|$))/i.test(chosenModel);
    const target = base + (new URL(base).pathname === '/' ? '/v1' : '') + '/chat/completions';
    const body = {
      model: chosenModel,
      ...(isReasoning ? {} : { temperature }),
      max_tokens: isReasoning ? Math.max(budget * 4, 2048) : Math.max(budget, 512),
      stream: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    };
    const res = await fetchNoRedirect(target, {
      method: 'POST', headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout(isReasoning ? 30000 : perCallTimeout),
    });
    if (!res.ok) throw providerError(res.status);
    const data = await res.json();
    const rawContent = data.choices?.[0]?.message?.content;
    const text = Array.isArray(rawContent)
      ? rawContent.map(p => (typeof p === 'string' ? p : p?.text || '')).join('')
      : rawContent;
    if (typeof text !== 'string' || !text.trim()) throw new Error('empty');
    return text;
  };
}

export async function handleTurtle(request, env, origin) {
  if (request.method !== 'POST' || !request.headers.get('content-type')?.startsWith('application/json'))
    return fail('仅支持 JSON 请求', 405);
  const token = request.headers.get('Authorization');
  if (!/^Bearer \S+$/.test(token || '')) return fail('需要登录', 401);
  const rawService = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!rawService) return fail('请在 Worker 中配置海龟汤裁判所需的服务端密钥', 503);
  const service = sanitizeServiceKey(rawService);
  if (!isValidHeaderSecret(service)) {
    return fail('服务端密钥格式有误（可能包含空格、换行或引号），请重新设置 SUPABASE_SERVICE_ROLE_KEY', 503);
  }
  const isOpaqueSecret = service.startsWith('sb_secret_');
  const input = await request.json().catch(() => null);
  if (!input || !input.params || !input.config) return fail('参数不完整', 400);
  const { params, action, config, roomCode } = input;
  if (!['question','guess','hint','start'].includes(action) || !/^\d{4}$/.test(roomCode)) return fail('无效操作', 400);
  const invoke = provider(config, env);
  if (!invoke) return fail('模型地址未授权或密钥无效，请确认 AI 设置', 400);
  const content = action === 'question' ? params.question : action === 'guess' ? params.guess : '';
  if (action !== 'start' && (!uuid.test(params.sessionId) || !uuid.test(params.requestId) ||
    typeof content !== 'string' || content.length > 2000 || (action !== 'hint' && !content.trim())))
    return fail('请刷新后重新提交', 400);

  // User credentials only for Auth and the caller's own membership check.
  const userHeaders = { apikey: service, Authorization: token, 'Content-Type': 'application/json' };
  let auth;
  try {
    auth = await fetchNoRedirect(origin + '/auth/v1/user', {
      headers: userHeaders, signal: AbortSignal.timeout(8000),
    });
  } catch {
    return fail('认证服务连接失败，请检查 SUPABASE_UPSTREAM_URL 或稍后重试', 502);
  }
  if (auth.status === 401) return fail('登录过期，请重新登录', 401);
  if (!auth.ok) return fail('认证服务校验失败，请检查 SUPABASE_SERVICE_ROLE_KEY 配置', 502);
  const authBody = await auth.json().catch(() => null);
  const uid = authBody?.id;
  if (!uuid.test(uid)) return fail('登录过期', 401);
  async function rpc(name, args, asUser = false) {
    const headers = asUser
      ? userHeaders
      : isOpaqueSecret
        ? { apikey: service, 'Content-Type': 'application/json' }
        : { ...userHeaders, Authorization: 'Bearer ' + service };
    const res = await fetchNoRedirect(origin + '/rest/v1/rpc/' + name, {
      method: 'POST', headers, body: JSON.stringify(args), signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error('database');
    return res.status === 204 ? null : res.json();
  }
  if (action === 'start') {
    if (params.roomCode !== roomCode || !['clear','red','black','couple'].includes(params.soupType) ||
        ![1,2,3].includes(params.difficulty) || !['solo_ai','coop_ai','human_host'].includes(params.mode))
      return fail('出题设置无效', 400);
    let isMember;
    try {
      isMember = await rpc('duo_is_member', { p_pair_code: roomCode }, true);
    } catch {
      return fail('房间成员校验失败，请检查服务端密钥与数据库迁移', 502);
    }
    if (!isMember) return fail('请先加入该房间', 403);
    let snapshot;
    try {
      snapshot = await generateTurtleSoupPuzzle({ invoke, difficulty: params.difficulty, soupType: params.soupType });
    } catch (err) {
      if (err instanceof ProviderError) return fail(err.message, err.status);
      return fail('AI 未能生成完整题目，请换个题材或稍后再试', 502);
    }
    let created;
    try {
      created = await rpc('turtle_ai_start', { p_uid: uid, p_options: {
        roomCode, mode: params.mode, hostSlot: params.hostSlot, soupType: params.soupType,
        puzzleSource: 'ai', puzzleId: null, previousSessionId: params.previousSessionId || null,
      }, p_snapshot: snapshot });
    } catch {
      return fail('开局写入失败，请检查数据库状态或刷新后重试', 502);
    }
    return json(created);
  }
  const ids = { p_uid: uid, p_session_id: params.sessionId, p_request_id: params.requestId };
  let state;
  try {
    state = await rpc('turtle_ai_context', { ...ids, p_action: action, p_content: content });
  } catch {
    return fail('本回合或提示次数已变化，或裁判正在处理，请稍后刷新', 409);
  }
  if (!state) return fail('对局不存在或已结束', 409);
  if (state.completed) return json({ ok: true });
  try {
    const args = { ...state, invoke };
    let result;
    if (action === 'question') result = await judgeTurtleSoupQuestion({ ...args, question: content });
    else if (action === 'hint') result = { hint: await generateTurtleSoupHint(args) };
    else {
      result = await judgeTurtleSoupGuessBottom({ ...args, guess: content });
      if (result.passed && !result.recap) {
        result.recap = await generateTurtleSoupRecap(args).catch(() => '已成功还原汤底。');
      }
    }
    await rpc('turtle_ai_finish', { ...ids, p_result: result });
    return json({ ok: true });
  } catch (err) {
    await rpc('turtle_ai_finish', { ...ids, p_result: null }).catch(() => {});
    if (err instanceof ProviderError) return fail(err.message, err.status);
    return fail('裁判未完成，请检查模型配置或刷新后重试', 502);
  }
}
