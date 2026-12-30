export type SyncCategory = 'daily' | 'romance' | 'know_each_other' | 'right_now';

export type SyncPromptType = 'binary' | 'four_choice' | 'slider' | 'word';

export type SyncPromptSource = 'builtin' | 'custom' | 'ai';

export type SyncSessionStatus = 'playing' | 'finished';

export type SyncRevealMode = 'ritual' | 'instant';

export type PlayerSlot = 'host' | 'guest';

export interface SyncBinaryPayload {
  question: string;
  options: [string, string];
}

export interface SyncFourChoicePayload {
  question: string;
  options: [string, string, string, string];
}

export interface SyncSliderPayload {
  question: string;
  min_label: string;
  max_label: string;
}

export interface SyncWordPayload {
  question: string;
  placeholder?: string;
}

export type SyncPromptPayload =
  | SyncBinaryPayload
  | SyncFourChoicePayload
  | SyncSliderPayload
  | SyncWordPayload;

export interface SyncAnswerPayload {
  value: string | number;
}

export interface BuiltinSyncPrompt {
  id: string;
  category: SyncCategory;
  prompt_type: SyncPromptType;
  payload: SyncPromptPayload;
}

export interface SyncCustomPrompt {
  id: string;
  room_code: string;
  category: SyncCategory;
  prompt_type: SyncPromptType;
  payload: SyncPromptPayload;
  created_by: string;
  created_at: string;
  updated_at?: string;
}

export interface SyncReportItem {
  round_index: number;
  category: SyncCategory;
  prompt_type: SyncPromptType;
  question: string;
  options?: string[];
  min_label?: string;
  max_label?: string;
  is_matched: boolean;
  match_score: number;
  host_answer_label: string;
  guest_answer_label: string;
  host_raw: string | number;
  guest_raw: string | number;
}

export interface SyncReportSnapshot {
  total_answered: number;
  matched_count: number;
  match_rate: number;
  most_aligned: SyncReportItem | null;
  biggest_diff: SyncReportItem | null;
  rounds: SyncReportItem[];
  finished_at: string;
}

export interface SyncSession {
  id: string;
  room_code: string;
  categories: SyncCategory[];
  prompt_types: SyncPromptType[];
  source_mode?: 'mixed' | 'custom_only';
  ai_queue?: import('./storage').DrawPromptCandidate[];
  status: SyncSessionStatus;
  total_answered: number;
  matched_count: number;
  match_rate: number;
  report_snapshot: SyncReportSnapshot | null;
  moment_post_id: string | null;
  created_by: string | null;
  started_at: string;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncRoundState {
  id: string;
  session_id: string;
  room_code: string;
  round_index: number;
  prompt_source: SyncPromptSource;
  prompt_id: string | null;
  category: SyncCategory;
  prompt_type: SyncPromptType;
  prompt_payload: SyncPromptPayload;
  revealed_at: string | null;
  is_matched: boolean | null;
  match_score: number | null;
  manual_match_votes: PlayerSlot[];
  next_ready_slots: PlayerSlot[];
  created_by_slot: PlayerSlot | null;
  created_at: string;
  my_answer: SyncAnswerPayload | null;
  my_locked_at: string | null;
  partner_locked: boolean;
  partner_answer: SyncAnswerPayload | null;
}

export const SYNC_CATEGORIES: SyncCategory[] = ['daily', 'romance', 'know_each_other', 'right_now'];
export const SYNC_PROMPT_TYPES: SyncPromptType[] = ['binary', 'four_choice', 'slider', 'word'];

export const SYNC_CATEGORY_META: Record<
  SyncCategory,
  { label: string; desc: string; bg: string; text: string; border: string }
> = {
  daily: { label: '日常偏好', desc: '吃喝玩乐小习惯', bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200' },
  romance: { label: '恋爱脑洞', desc: '心意与奇思妙想', bg: 'bg-pink-50', text: 'text-pink-700', border: 'border-pink-200' },
  know_each_other: { label: '了解彼此', desc: '性格与小默契', bg: 'bg-[#EEF3FD]', text: 'text-[#3D465C]', border: 'border-[#BDC6E3]' },
  right_now: { label: '此刻状态', desc: '当下心情与能量', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200' },
};

export const SYNC_TYPE_META: Record<
  SyncPromptType,
  { label: string; desc: string }
> = {
  binary: { label: '二选一', desc: '直觉 A vs B' },
  four_choice: { label: '四选一', desc: '趣味场景题' },
  slider: { label: '程度滑条', desc: '0～100 刻度' },
  word: { label: '联想短词', desc: '同时填一个词' },
};

export function normalizeSyncWord(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(/[\s,，.。!！?？;；:：、'"“”‘’()（）\[\]【】·\-—_~～]+/g, '')
    .trim();
}

export function evaluateRoundMatch(
  promptType: SyncPromptType,
  a: SyncAnswerPayload,
  b: SyncAnswerPayload
): { is_matched: boolean; match_score: number } {
  if (promptType === 'binary' || promptType === 'four_choice') {
    const va = String(a?.value ?? '');
    const vb = String(b?.value ?? '');
    const matched = va !== '' && va === vb;
    return { is_matched: matched, match_score: matched ? 100 : 0 };
  }
  if (promptType === 'slider') {
    const na = Number(a?.value ?? 50);
    const nb = Number(b?.value ?? 50);
    const diff = Math.abs(na - nb);
    return {
      is_matched: diff <= 15,
      match_score: Math.max(0, Math.min(100, Math.round(100 - diff))),
    };
  }
  const wa = normalizeSyncWord(String(a?.value ?? ''));
  const wb = normalizeSyncWord(String(b?.value ?? ''));
  const matched = wa !== '' && wa === wb;
  return { is_matched: matched, match_score: matched ? 100 : 0 };
}

export function formatAnswerLabel(
  promptType: SyncPromptType,
  payload: SyncPromptPayload,
  answer: SyncAnswerPayload | null | undefined
): string {
  if (!answer) return '未作答';
  if (promptType === 'binary' || promptType === 'four_choice') {
    const opts = (payload as SyncBinaryPayload | SyncFourChoicePayload).options || [];
    const raw = String(answer.value ?? '');
    const idx = Number(raw);
    if (Number.isInteger(idx) && idx >= 0 && idx < opts.length) {
      return opts[idx];
    }
    return raw || '未作答';
  }
  if (promptType === 'slider') {
    const v = Number(answer.value);
    return Number.isFinite(v) ? `${Math.round(v)} 分` : '未作答';
  }
  return String(answer.value || '未作答');
}

export function buildReportSnapshot(
  rounds: SyncRoundState[],
  mySlot: PlayerSlot
): SyncReportSnapshot {
  const revealed = rounds.filter((r) => Boolean(r.revealed_at));
  const items: SyncReportItem[] = revealed.map((r) => {
    const hostAnswer = mySlot === 'host' ? r.my_answer : r.partner_answer;
    const guestAnswer = mySlot === 'guest' ? r.my_answer : r.partner_answer;
    const p = r.prompt_payload as any;
    return {
      round_index: r.round_index,
      category: r.category,
      prompt_type: r.prompt_type,
      question: String(p?.question || ''),
      options: Array.isArray(p?.options) ? p.options : undefined,
      min_label: p?.min_label,
      max_label: p?.max_label,
      is_matched: Boolean(r.is_matched),
      match_score: Number.isFinite(Number(r.match_score)) ? Number(r.match_score) : 0,
      host_answer_label: formatAnswerLabel(r.prompt_type, r.prompt_payload, hostAnswer),
      guest_answer_label: formatAnswerLabel(r.prompt_type, r.prompt_payload, guestAnswer),
      host_raw: hostAnswer?.value ?? '',
      guest_raw: guestAnswer?.value ?? '',
    };
  });

  const totalAnswered = items.length;
  const matchedCount = items.filter((i) => i.is_matched).length;
  const matchRate = totalAnswered > 0 ? Math.round((matchedCount / totalAnswered) * 1000) / 10 : 0;

  let mostAligned: SyncReportItem | null = null;
  let biggestDiff: SyncReportItem | null = null;

  if (items.length > 0) {
    mostAligned = [...items].sort((a, b) => {
      if (a.is_matched !== b.is_matched) return a.is_matched ? -1 : 1;
      if (b.match_score !== a.match_score) return b.match_score - a.match_score;
      return a.round_index - b.round_index;
    })[0];

    biggestDiff = [...items].sort((a, b) => {
      if (a.match_score !== b.match_score) return a.match_score - b.match_score;
      if (a.is_matched !== b.is_matched) return a.is_matched ? 1 : -1;
      return a.round_index - b.round_index;
    })[0];
  }

  return {
    total_answered: totalAnswered,
    matched_count: matchedCount,
    match_rate: matchRate,
    most_aligned: mostAligned,
    biggest_diff: biggestDiff,
    rounds: items,
    finished_at: new Date().toISOString(),
  };
}
