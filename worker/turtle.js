import {
  generateTurtleSoupPuzzle, judgeTurtleSoupQuestion, judgeTurtleSoupGuessBottom,
  generateTurtleSoupHint, generateTurtleSoupRecap,
} from '../src/lib/ai/turtleLogic.ts';

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (message, status) => json({ error: message }, status);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const geminiBase = 'https://generativelanguage.googleapis.com';
const bases = ['https://api.deepseek.com', 'https://api.deepseek.com/v1',
  'https://api.siliconflow.cn/v1', 'https://api.openai.com/v1', 'https://api.openai.com'];

const EXCLUDED_GEMINI_RE =
  /(embedding|embed|aqa|imagen|veo|lyria|tts|audio|whisper|speech|transcribe|omni|realtime|live|native-audio|robotics|computer-use|deep-research|learnlm|nano-banana|-image|image-gen|image-preview|tuning)/i;

function scoreGeminiModel(id) {
  const lower = id.toLowerCase();
  let score = lower.startsWith('gemini-') ? 1000 : 0;
  if (lower.includes('flash-lite') || lower.includes('flash-8b')) score += 340;
  else if (lower.includes('flash')) score += 290;
  else if (lower.includes('pro')) score += 180;
  else if (/(helium|argon|carbon|hydrogen|neon)/.test(lower)) score += 120;
  else score += 100;
  const ver = lower.match(/^gemini-(\d+(?:\.\d+)?)/);
  if (ver) score += parseFloat(ver[1]) * 10;
  else if (lower === 'gemini-flash-lite-latest') score += 45;
  else if (lower === 'gemini-flash-latest') score += 20;
  if (lower.includes('exp')) score += 10;
  else if (lower.includes('preview')) score += 25;
  else if (lower.includes('alpha') || lower.includes('beta')) score += 15;
  else score += 70;
  if (lower.includes('thinking')) score -= 50;
  if (/-\d{2}-\d{2}$/.test(lower) || /-\d{4}$/.test(lower)) score -= 5;
  return score;
}

function defaultGeminiThinkingConfig(modelId) {
  const lower = modelId.toLowerCase();
  if (lower.includes('thinking') || lower.includes('pro')) return null;
  if (/^gemini-(?:2\.5-flash|3\.1-flash-lite)(?:$|[-_])/.test(lower)) {
    return { thinkingBudget: 0 };
  }
  if (
    lower === 'gemini-flash-lite-latest' ||
    lower === 'gemini-flash-latest' ||
    /^gemini-3(?:\.\d+)?-flash(?:-lite)?(?:$|[-_])/.test(lower)
  ) {
    return { thinkingLevel: 'minimal' };
  }
  return null;
}

// Never let a request choose an arbitrary server to receive the puzzle or the key.
function provider(config, env) {
  const gemini = config.provider === 'gemini';
  if (!gemini && config.provider !== 'openai') return null;
  const key = config.apiKey;
  if (typeof key !== 'string' || !key || /[\s\x00-\x1f]/.test(key) || key.length > 2048) return null;
  const base = String(config.baseUrl || (gemini ? geminiBase : bases[0]))
    .trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  const extra = (env.TURTLE_AI_BASES || '').split(',').map(x => x.trim().replace(/\/+$/, '')).filter(Boolean);
  const allowed = gemini ? [geminiBase, geminiBase + '/v1beta', geminiBase + '/v1'] : bases;
  if (!base.startsWith('https://') || ![...allowed, ...extra].includes(base)) return null;
  const model = String(config.model || '').replace(/^models\//, '');
  if (model && !/^[\w./:-]{1,160}$/.test(model)) return null;
  return async (system, prompt, temperature, options) => {
    const headers = { 'Content-Type': 'application/json' };
    const budget = options.maxTokens || 700;
    const perCallTimeout = Math.min(options.timeoutMs || 18000, 20000);
    if (gemini) {
      const prefix = /\/v1(beta)?$/.test(base) ? base : base + '/v1beta';
      headers['x-goog-api-key'] = key;
      let candidates;
      if (!model || model === 'auto') {
        const list = await fetch(prefix + '/models?pageSize=100', {
          headers, redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        if (!list.ok) throw new Error('models');
        const choices = (await list.json()).models || [];
        candidates = choices
          .filter(m => /^models\/gemini-/.test(m.name || '') &&
            !EXCLUDED_GEMINI_RE.test(m.name || '') &&
            (!Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent')))
          .map(m => m.name.slice(7))
          .sort((a, b) => scoreGeminiModel(b) - scoreGeminiModel(a) || a.localeCompare(b))
          .slice(0, 3);
        if (candidates.length === 0) throw new Error('model');
      } else {
        candidates = [model];
      }

      const deadline = Date.now() + perCallTimeout;
      let lastErr = new Error('provider');
      for (const selected of candidates) {
        const remaining = deadline - Date.now();
        if (remaining < 1500) break;
        const target = prefix + '/models/' + encodeURIComponent(selected) + ':generateContent';
        const attempt = async (thinkingConfig, useJsonMime) => {
          const generationConfig = {
            temperature,
            maxOutputTokens: thinkingConfig ? budget : Math.max(budget + 1024, 2048),
            ...(useJsonMime ? { responseMimeType: 'application/json' } : {}),
            ...(thinkingConfig ? { thinkingConfig } : {}),
          };
          const res = await fetch(target, {
            method: 'POST', headers, redirect: 'error',
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              generationConfig,
            }),
            signal: AbortSignal.timeout(Math.min(remaining, candidates.length > 1 ? 10000 : perCallTimeout)),
          });
          if (!res.ok) return { ok: false, status: res.status };
          const data = await res.json();
          const cand = data.candidates?.[0];
          const text = cand?.content?.parts?.filter(p => !p.thought).map(p => p.text).join('') || '';
          if (!text.trim()) return { ok: false, status: 502 };
          if (cand?.finishReason === 'MAX_TOKENS') {
            try { JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); }
            catch { return { ok: false, status: 502 }; }
          }
          return { ok: true, text };
        };

        const tc = defaultGeminiThinkingConfig(selected);
        let out = await attempt(tc, true);
        if (!out.ok && out.status === 400 && tc) {
          out = await attempt(tc.thinkingBudget === 0 ? { thinkingLevel: 'minimal' } : null, true);
        }
        if (!out.ok && out.status === 400) {
          out = await attempt(null, false);
        }
        if (out.ok) return out.text;
        lastErr = new Error('provider');
        if (out.status === 401 || out.status === 403) break;
      }
      throw lastErr;
    }

    headers.Authorization = 'Bearer ' + key;
    const target = base + (new URL(base).pathname === '/' ? '/v1' : '') + '/chat/completions';
    const body = { model: model || 'deepseek-chat', temperature, max_tokens: budget, stream: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
    const res = await fetch(target, {
      method: 'POST', headers, redirect: 'error', body: JSON.stringify(body),
      signal: AbortSignal.timeout(perCallTimeout),
    });
    if (!res.ok) throw new Error('provider');
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('empty');
    return text;
  };
}

export async function handleTurtle(request, env, origin) {
  if (request.method !== 'POST' || !request.headers.get('content-type')?.startsWith('application/json'))
    return fail('仅支持 JSON 请求', 405);
  const token = request.headers.get('Authorization');
  if (!/^Bearer \S+$/.test(token || '')) return fail('需要登录', 401);
  const service = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!service) return fail('请在 Worker 中配置海龟汤裁判所需的服务端密钥', 503);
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
  const auth = await fetch(origin + '/auth/v1/user', {
    headers: userHeaders, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!auth.ok) return fail('登录过期，请重新登录', 401);
  const uid = (await auth.json()).id;
  if (!uuid.test(uid)) return fail('登录过期', 401);
  async function rpc(name, args, asUser = false) {
    const headers = asUser ? userHeaders : { ...userHeaders, Authorization: 'Bearer ' + service };
    const res = await fetch(origin + '/rest/v1/rpc/' + name, {
      method: 'POST', headers, body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error('database');
    return res.status === 204 ? null : res.json();
  }
  if (action === 'start') {
    if (params.roomCode !== roomCode || !['clear','red','black','couple'].includes(params.soupType) ||
        ![1,2,3].includes(params.difficulty) || !['solo_ai','coop_ai','human_host'].includes(params.mode))
      return fail('出题设置无效', 400);
    if (!(await rpc('duo_is_member', { p_pair_code: roomCode }, true))) return fail('请先加入该房间', 403);
    const snapshot = await generateTurtleSoupPuzzle({ invoke, difficulty: params.difficulty, soupType: params.soupType });
    const created = await rpc('turtle_ai_start', { p_uid: uid, p_options: {
      roomCode, mode: params.mode, hostSlot: params.hostSlot, soupType: params.soupType,
      puzzleSource: 'ai', puzzleId: null, previousSessionId: params.previousSessionId || null,
    }, p_snapshot: snapshot });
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
  } catch {
    await rpc('turtle_ai_finish', { ...ids, p_result: null }).catch(() => {});
    return fail('裁判未完成，请检查模型配置或刷新后重试', 502);
  }
}
