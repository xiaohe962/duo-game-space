import type { callLLM } from '@/lib/ai/guessAI';
import {
  SOUP_TYPE_META,
  type TurtleSoupKeyPoint,
  type TurtleSoupMessage,
  type TurtleSoupSnapshot,
  type TurtleSoupType,
  type TurtleSoupVerdict,
} from '../turtleSoup/types';

/**
 * 剥离 Markdown 代码围栏并用正则兜底提取 JSON 对象
 */
function parseStrictJsonObject(raw: string): any {
  const trimmed = (raw || '').trim();
  const candidates: string[] = [trimmed];

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidates.unshift(fenceMatch[1].trim());
  }

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    candidates.push(trimmed.slice(start, end + 1).trim());
  }

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // continue
    }
  }
  throw new Error('AI 返回格式不符合要求，请点击重试');
}

function isSafetyOrRefusalError(err: unknown, rawText?: string): boolean {
  const msg = `${err instanceof Error ? err.message : String(err || '')} ${rawText || ''}`.toLowerCase();
  return /block=safety|safety|prohibited|content.?policy|policy.?violation|refus|harm|violence|gore|无法回答|无法生成|抱歉，我不能|违反安全/i.test(
    msg
  );
}

function wrapTurtleSoupAIError(err: unknown, soupType: TurtleSoupType): Error {
  const raw = err instanceof Error ? err.message : String(err || 'AI 请求失败');
  if (soupType === 'black' && isSafetyOrRefusalError(err)) {
    return new Error(
      '当前模型对该「黑汤」暗黑题材触发了安全拦截或拒答。建议切换为「人工主持」模式游玩，或在设置中更换其他大模型。'
    );
  }
  if (isSafetyOrRefusalError(err)) {
    return new Error('当前模型触发了内容安全拦截，请尝试换一道题、更换模型或切换为「人工主持」模式。');
  }
  return err instanceof Error ? err : new Error(raw);
}

function formatHistoryForJudge(messages: TurtleSoupMessage[]): string {
  const qa = messages.filter((m) => m.msg_type === 'question' || m.msg_type === 'guess_bottom' || m.msg_type === 'hint');
  if (qa.length === 0) return '暂无历史问答。';
  return qa
    .slice(-30)
    .map((m, i) => {
      const tag =
        m.msg_type === 'question'
          ? '提问'
          : m.msg_type === 'guess_bottom'
          ? '猜汤底'
          : '提示';
      const v = m.verdict ? ` -> ${m.verdict}` : '';
      return `${i + 1}. [${tag}] ${m.content}${v}`;
    })
    .join('\n');
}

function normalizeMatchedIds(raw: unknown, keyPoints: TurtleSoupKeyPoint[], existing: number[]): number[] {
  const validIds = new Set(keyPoints.map((kp) => kp.id));
  const merged = new Set<number>(existing.filter((id) => validIds.has(id)));
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const n = Number(item);
      if (Number.isInteger(n) && validIds.has(n)) {
        merged.add(n);
      }
    }
  }
  return Array.from(merged).sort((a, b) => a - b);
}

/**
 * 1. AI 现场随机出题
 */
export async function generateTurtleSoupPuzzle(params: {
  soupType: TurtleSoupType;
  difficulty: 1 | 2 | 3;
  invoke: typeof callLLM;
  signal?: AbortSignal;
  pairCode?: string;
}): Promise<TurtleSoupSnapshot> {
  const meta = SOUP_TYPE_META[params.soupType];
  const diffText = params.difficulty === 1 ? '简单（线索直观）' : params.difficulty === 2 ? '中等（需要转折）' : '困难（多步推理）';
  const safetyNote =
    params.soupType === 'black'
      ? '题材偏悬疑暗黑但请控制在文学推理尺度内，避免血腥细节描写，确保推理严谨自洽。'
      : params.soupType === 'clear' || params.soupType === 'couple'
      ? '风格必须轻松、温馨、搞笑或充满日常脑洞，严禁出现凶杀、死亡、尸体、犯罪、暴力或恐怖元素。确保逻辑完全自洽、恍然大悟。'
      : '请确保逻辑完全自洽、无漏洞，汤面短小精悍吊胃口，汤底恍然大悟。';

  const systemPrompt = `你是资深海龟汤（情境猜谜）出题作家。
请严格输出合法 JSON 对象，不要附加任何解释或 Markdown。`;

  const userPrompt = `请创作一道全新的中文海龟汤：
- 汤种：${meta.label}（${meta.desc}）
- 难度：${diffText}
- 要求：${safetyNote}
- key_points 必须提炼出 3～4 条最精炼的核心真相点，id 从 1 开始递增。

返回格式：
{
  "title": "简短标题（2~8字）",
  "surface": "汤面（50~150字）",
  "bottom": "完整汤底（80~260字）",
  "key_points": [
    { "id": 1, "text": "核心真相点1" },
    { "id": 2, "text": "核心真相点2" },
    { "id": 3, "text": "核心真相点3" }
  ]
}`;

  try {
    const raw = await params.invoke(systemPrompt, userPrompt, 0.9, {
      maxTokens: 700,
      timeoutMs: 20000,
      signal: params.signal,
      pairCode: params.pairCode,
    });
    const parsed = parseStrictJsonObject(raw);
    const title = String(parsed.title || '').trim();
    const surface = String(parsed.surface || '').trim();
    const bottom = String(parsed.bottom || '').trim();
    if (!title || !surface || !bottom) {
      throw new Error('AI 生成的题目缺少标题、汤面或汤底，请重试');
    }
    const rawPoints = Array.isArray(parsed.key_points) ? parsed.key_points : [];
    const keyPoints: TurtleSoupKeyPoint[] = rawPoints
      .map((kp: any, idx: number) => ({
        id: Number.isInteger(Number(kp?.id)) && Number(kp?.id) > 0 ? Number(kp.id) : idx + 1,
        text: String(typeof kp === 'string' ? kp : kp?.text || '').trim(),
      }))
      .filter((kp: TurtleSoupKeyPoint) => kp.text.length > 0)
      .slice(0, 4);

    if (keyPoints.length < 2) {
      throw new Error('AI 生成的核心真相点不足，请点击重试');
    }
    return {
      title,
      surface,
      bottom,
      key_points: keyPoints.map((kp, i) => ({ id: i + 1, text: kp.text })),
    };
  } catch (err) {
    throw wrapTurtleSoupAIError(err, params.soupType);
  }
}

/**
 * 2. 自定义题库：AI 帮我拆解核心真相点
 */
export async function extractTurtleSoupKeyPoints(params: {
  title: string;
  surface: string;
  bottom: string;
  soupType: TurtleSoupType;
  invoke: typeof callLLM;
  signal?: AbortSignal;
  pairCode?: string;
}): Promise<TurtleSoupKeyPoint[]> {
  const systemPrompt = `你是海龟汤结构化编辑助手。请根据给定的汤面和汤底，提炼出 3～4 条最关键、可供裁判判定进度的核心真相点。严格输出纯 JSON。`;
  const userPrompt = `标题：${params.title || '未命名'}
汤面：${params.surface}
汤底：${params.bottom}

请返回：
{
  "key_points": [
    { "id": 1, "text": "简洁的核心真相点1" },
    { "id": 2, "text": "简洁的核心真相点2" },
    { "id": 3, "text": "简洁的核心真相点3" }
  ]
}`;

  try {
    const raw = await params.invoke(systemPrompt, userPrompt, 0.2, {
      maxTokens: 320,
      signal: params.signal,
      pairCode: params.pairCode,
    });
    const parsed = parseStrictJsonObject(raw);
    const list = Array.isArray(parsed.key_points) ? parsed.key_points : [];
    const points = list
      .map((kp: any, idx: number) => ({
        id: idx + 1,
        text: String(typeof kp === 'string' ? kp : kp?.text || '').trim(),
      }))
      .filter((kp: TurtleSoupKeyPoint) => kp.text.length > 0)
      .slice(0, 4);
    if (points.length === 0) throw new Error('未能拆解出核心真相点，请补充汤底描述后重试');
    return points;
  } catch (err) {
    throw wrapTurtleSoupAIError(err, params.soupType);
  }
}

export interface JudgeQuestionResult {
  verdict: Exclude<TurtleSoupVerdict, 'SOLVED' | 'NOT_YET'>;
  matched_point_ids: number[];
}

/**
 * 3. AI 裁判：普通提问（严格传统，不返回任何吐槽或简评）
 */
export async function judgeTurtleSoupQuestion(params: {
  snapshot: TurtleSoupSnapshot;
  soupType: TurtleSoupType;
  matchedPointIds: number[];
  history: TurtleSoupMessage[];
  question: string;
  invoke: typeof callLLM;
  signal?: AbortSignal;
  pairCode?: string;
}): Promise<JudgeQuestionResult> {
  const systemPrompt = `你是极其严谨克制的海龟汤裁判。
只能根据汤底客观事实回答玩家的是非问题，绝对禁止剧透，禁止输出任何多余文字或吐槽。
verdict 只能取以下四个值之一：
- "YES"：问题陈述完全符合汤底事实
- "NO"：问题陈述与汤底事实不符
- "IRRELEVANT"：与解开核心汤底无关
- "PARTIAL"：方向接近或只说对了一部分

同时检查玩家至今为止的提问（包含当前提问）是否明确触及/猜中了某个核心真相点（key_points），把已命中的所有 id 填入 matched_point_ids（整数数组，保留已命中项）。
严格只返回 JSON。`;

  const userPrompt = `【汤面】${params.snapshot.surface}
【汤底】${params.snapshot.bottom}
【核心真相点】
${params.snapshot.key_points.map((kp) => `${kp.id}. ${kp.text}`).join('\n')}
【当前已命中 ID】${JSON.stringify(params.matchedPointIds)}
【历史问答】
${formatHistoryForJudge(params.history)}
【本轮提问】${params.question}

请严格返回：
{ "verdict": "YES" | "NO" | "IRRELEVANT" | "PARTIAL", "matched_point_ids": [1] }`;

  try {
    const raw = await params.invoke(systemPrompt, userPrompt, 0.1, {
      maxTokens: 160,
      signal: params.signal,
      pairCode: params.pairCode,
    });
    const parsed = parseStrictJsonObject(raw);
    const v = String(parsed.verdict || '').toUpperCase().trim();
    const valid = ['YES', 'NO', 'IRRELEVANT', 'PARTIAL'];
    if (!valid.includes(v)) {
      throw new Error('AI 裁判返回了无效判定结果，请点击重试');
    }
    return {
      verdict: v as JudgeQuestionResult['verdict'],
      matched_point_ids: normalizeMatchedIds(
        parsed.matched_point_ids,
        params.snapshot.key_points,
        params.matchedPointIds
      ),
    };
  } catch (err) {
    throw wrapTurtleSoupAIError(err, params.soupType);
  }
}

export interface JudgeGuessResult {
  passed: boolean;
  matched_point_ids: number[];
  missing_nudge: string;
  recap: string | null;
}

/**
 * 4. AI 裁判：提交猜汤底
 */
export async function judgeTurtleSoupGuessBottom(params: {
  snapshot: TurtleSoupSnapshot;
  soupType: TurtleSoupType;
  matchedPointIds: number[];
  history: TurtleSoupMessage[];
  guess: string;
  invoke: typeof callLLM;
  signal?: AbortSignal;
  pairCode?: string;
}): Promise<JudgeGuessResult> {
  const questionCount = params.history.filter((m) => m.msg_type === 'question').length;
  const systemPrompt = `你是严谨但友好的海龟汤裁判。
请判定玩家提交的「汤底猜测」是否完整还原了全部核心真相点（意思一致即可，不必逐字相同）。
- 若未完全还原：passed 为 false，更新已命中的 matched_point_ids，missing_nudge 给一句不超过 35 字且绝对不剧透的模糊引导（严禁提及汤底或未命中真相点中的任何具体名词、道具或原因，例如不要说出钥匙/雨伞/矮小/凶器等答案词，只能指向抽象的排查维度如“再想想天气或随身条件带来了什么差异”），recap 为 null。
- 若已完整还原：passed 为 true，matched_point_ids 填入所有核心点 id，missing_nudge 为 ""，recap 给一段 40~90 字的简短复盘（点出历史提问中最关键的一问与总提问数 ${questionCount} 次）。
严格只返回 JSON。`;

  const userPrompt = `【汤面】${params.snapshot.surface}
【标准汤底】${params.snapshot.bottom}
【核心真相点】
${params.snapshot.key_points.map((kp) => `${kp.id}. ${kp.text}`).join('\n')}
【当前已命中 ID】${JSON.stringify(params.matchedPointIds)}
【历史问答】
${formatHistoryForJudge(params.history)}
【玩家猜测汤底】${params.guess}

请严格返回：
{
  "passed": true | false,
  "matched_point_ids": [1, 2],
  "missing_nudge": "未通过时给一句不剧透的模糊引导，通过则为空字符串",
  "recap": "通过时给出简短复盘，未通过则为 null"
}`;

  try {
    const raw = await params.invoke(systemPrompt, userPrompt, 0.2, {
      maxTokens: 320,
      signal: params.signal,
      pairCode: params.pairCode,
    });
    const parsed = parseStrictJsonObject(raw);
    if (typeof parsed.passed !== 'boolean') {
      throw new Error('AI 裁判没有明确给出通过或未通过，请重新判定');
    }
    const passed = parsed.passed;
    const matched = passed
      ? params.snapshot.key_points.map((kp) => kp.id)
      : normalizeMatchedIds(
          parsed.matched_point_ids,
          params.snapshot.key_points,
          params.matchedPointIds
        );
    return {
      passed,
      matched_point_ids: matched,
      missing_nudge: passed
        ? ''
        : String(parsed.missing_nudge || '大方向已经接近了，再仔细想想还有哪个关键细节没有串起来。').trim(),
      recap: passed
        ? parsed.recap
          ? String(parsed.recap).trim()
          : null
        : null,
    };
  } catch (err) {
    throw wrapTurtleSoupAIError(err, params.soupType);
  }
}

/**
 * 5. AI 提示（不剧透模糊方向，<=40字）
 */
export async function generateTurtleSoupHint(params: {
  snapshot: TurtleSoupSnapshot;
  soupType: TurtleSoupType;
  matchedPointIds: number[];
  history: TurtleSoupMessage[];
  invoke: typeof callLLM;
  signal?: AbortSignal;
  pairCode?: string;
}): Promise<string> {
  const unmatched = params.snapshot.key_points.filter(
    (kp) => !params.matchedPointIds.includes(kp.id)
  );
  const systemPrompt = `你是海龟汤推理助手。请基于尚未命中的核心真相点和已有提问流，给出一句不剧透答案的模糊思考方向引导。
严格要求：
1. 绝对不能直接说出关键名词、凶手、答案或汤底原文；
2. 不超过 40 个汉字；
3. 严格返回 JSON：{ "hint": "..." }。`;

  const userPrompt = `【汤面】${params.snapshot.surface}
【汤底】${params.snapshot.bottom}
【未命中的核心真相点】
${(unmatched.length > 0 ? unmatched : params.snapshot.key_points).map((kp) => `- ${kp.text}`).join('\n')}
【历史问答】
${formatHistoryForJudge(params.history)}

请返回：{ "hint": "一句不超过40字的不剧透方向引导" }`;

  try {
    const raw = await params.invoke(systemPrompt, userPrompt, 0.5, {
      maxTokens: 140,
      signal: params.signal,
      pairCode: params.pairCode,
    });
    const parsed = parseStrictJsonObject(raw);
    const hint = String(parsed.hint || '').trim();
    if (!hint) throw new Error('AI 未返回有效提示，请重试');
    return hint.slice(0, 60);
  } catch (err) {
    throw wrapTurtleSoupAIError(err, params.soupType);
  }
}

/**
 * 6. 轻量复盘补充请求（当 guess 判定通过但 recap 为空时调用）
 */
export async function generateTurtleSoupRecap(params: {
  snapshot: TurtleSoupSnapshot;
  soupType: TurtleSoupType;
  history: TurtleSoupMessage[];
  invoke: typeof callLLM;
  signal?: AbortSignal;
  pairCode?: string;
}): Promise<string> {
  const questionCount = params.history.filter((m) => m.msg_type === 'question').length;
  const systemPrompt = `你是海龟汤复盘主持。请用 40~80 字简短总结这场还原过程，点出最关键的一问与总提问次数。严格返回 JSON：{ "recap": "..." }。`;
  const userPrompt = `【标题】${params.snapshot.title}
【总提问次数】${questionCount}
【历史问答】
${formatHistoryForJudge(params.history)}

请返回：{ "recap": "..." }`;

  try {
    const raw = await params.invoke(systemPrompt, userPrompt, 0.4, {
      maxTokens: 200,
      signal: params.signal,
      pairCode: params.pairCode,
    });
    const parsed = parseStrictJsonObject(raw);
    return String(parsed.recap || `共经历 ${questionCount} 次提问成功还原真相，推理节奏非常清晰！`).trim();
  } catch {
    return `共经历 ${questionCount} 次提问成功还原真相，推理节奏非常清晰！`;
  }
}
