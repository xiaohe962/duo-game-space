import { callLLM } from '@/lib/ai/guessAI';
import {
  SYNC_CATEGORY_META,
  SYNC_TYPE_META,
  type SyncCategory,
  type SyncPromptPayload,
  type SyncPromptType,
} from '@/lib/syncMatch/types';

export interface GeneratedSyncPrompt {
  category: SyncCategory;
  prompt_type: SyncPromptType;
  payload: SyncPromptPayload;
}

function parseJsonObject(raw: string): any {
  const trimmed = (raw || '').trim();
  const cands = [trimmed];
  const m = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (m && m[1]) cands.unshift(m[1].trim());
  const a = trimmed.indexOf('{');
  const b = trimmed.lastIndexOf('}');
  if (a !== -1 && b > a) cands.push(trimmed.slice(a, b + 1).trim());
  for (const c of cands) {
    try {
      const obj = JSON.parse(c);
      if (obj && typeof obj === 'object') return obj;
    } catch {}
  }
  throw new Error('AI 返回格式异常，请重试');
}

function validateGeneratedItem(
  item: any,
  allowedCategories: SyncCategory[],
  allowedTypes: SyncPromptType[]
): GeneratedSyncPrompt | null {
  const cat = allowedCategories.includes(item?.category)
    ? (item.category as SyncCategory)
    : allowedCategories[0];
  const pt = allowedTypes.includes(item?.prompt_type)
    ? (item.prompt_type as SyncPromptType)
    : null;
  const p = item?.payload || {};
  const question = typeof p.question === 'string' ? p.question.trim() : '';
  if (!pt || !question) return null;

  if (pt === 'binary') {
    const opts = Array.isArray(p.options) ? Array.from(new Set<string>(
      p.options.map((x: unknown) => typeof x === 'string' ? x.trim() : '').filter(Boolean)
    )) : [];
    if (opts.length < 2) return null;
    return { category: cat, prompt_type: 'binary', payload: { question, options: [opts[0], opts[1]] } };
  }
  if (pt === 'four_choice') {
    const opts = Array.isArray(p.options) ? Array.from(new Set<string>(
      p.options.map((x: unknown) => typeof x === 'string' ? x.trim() : '').filter(Boolean)
    )) : [];
    if (opts.length < 4) return null;
    return { category: cat, prompt_type: 'four_choice', payload: { question, options: [opts[0], opts[1], opts[2], opts[3]] } };
  }
  if (pt === 'slider') {
    const minLabel = String(p.min_label || '').trim() || '完全不';
    const maxLabel = String(p.max_label || '').trim() || '非常想';
    return { category: cat, prompt_type: 'slider', payload: { question, min_label: minLabel, max_label: maxLabel } };
  }
  return {
    category: cat,
    prompt_type: 'word',
    payload: { question, placeholder: String(p.placeholder || '输入一个短词').trim() },
  };
}

/**
 * 可选附加：AI 按主题一次生成 5～8 道「默契同频」题目
 */
export async function generateSyncPromptsByTopic(params: {
  topic: string;
  categories: SyncCategory[];
  promptTypes: SyncPromptType[];
  count?: number;
  pairCode?: string;
  signal?: AbortSignal;
}): Promise<GeneratedSyncPrompt[]> {
  const count = Math.min(8, Math.max(5, params.count || 6));
  const cats = params.categories.length > 0 ? params.categories : ['daily', 'romance', 'know_each_other', 'right_now'] as SyncCategory[];
  const types = params.promptTypes.length > 0 ? params.promptTypes : ['binary', 'four_choice', 'slider', 'word'] as SyncPromptType[];

  const catDesc = cats.map((c) => `${c}(${SYNC_CATEGORY_META[c].label})`).join('、');
  const typeDesc = types.map((t) => `${t}(${SYNC_TYPE_META[t].label})`).join('、');

  const systemPrompt = `你是双人轻互动游戏「默契同频」的出题策划。题目要自然有趣、贴近生活，拒绝油腻说教和重复水题。严格只输出合法 JSON。`;

  const userPrompt = `请围绕主题【${params.topic.trim()}】生成 ${count} 道题目：
- 允许分类：${catDesc}
- 允许题型：${typeDesc}（尽量均匀覆盖所选题型）
- 各题型 payload 结构：
  - binary: { "question": "...", "options": ["选项A", "选项B"] }
  - four_choice: { "question": "...", "options": ["A", "B", "C", "D"] }
  - slider: { "question": "...", "min_label": "左端描述", "max_label": "右端描述" }
  - word: { "question": "...", "placeholder": "输入一个短词" }

严格返回：
{
  "prompts": [
    {
      "category": "${cats[0]}",
      "prompt_type": "${types[0]}",
      "payload": { ... }
    }
  ]
}`;

  const raw = await callLLM(systemPrompt, userPrompt, 0.85, {
    maxTokens: 1200,
    timeoutMs: 22000,
    pairCode: params.pairCode,
    signal: params.signal,
  });
  const parsed = parseJsonObject(raw);
  const list = Array.isArray(parsed?.prompts) ? parsed.prompts : [];
  const valid: GeneratedSyncPrompt[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const ok = validateGeneratedItem(item, cats, types);
    if (!ok) continue;
    const key = ok.payload.question.replace(/[\s?？。！!]/g, '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    valid.push(ok);
    if (valid.length === count) break;
  }
  if (valid.length === 0) {
    throw new Error('AI 未生成合法的题目，请换个主题词或重试');
  }
  return valid;
}
