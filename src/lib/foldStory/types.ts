export type FoldStoryMode = 'free_write' | 'classic_slots';

export type FoldStoryTheme = 'funny' | 'campus' | 'sweet' | 'mystery' | 'scifi';

export type FoldStoryStatus = 'writing' | 'revealed' | 'abandoned';

export type PlayerSlot = 'host' | 'guest';

export const CLASSIC_SLOT_LABELS = ['时间', '地点', '人物', '事件', '结局'] as const;

export const FREE_WRITE_LENGTH_OPTIONS = [6, 8, 10, 12] as const;

export interface FoldStorySession {
  id: string;
  room_code: string;
  mode: FoldStoryMode;
  classic_blind_all: boolean;
  theme: FoldStoryTheme;
  target_lines: number;
  current_line_count: number;
  current_turn_slot: PlayerSlot;
  pending_twist_card: string | null;
  pending_twist_rerolls: number;
  status: FoldStoryStatus;
  moment_post_id: string | null;
  created_by_slot: PlayerSlot;
  started_at: string;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FoldStoryLine {
  id?: string;
  session_id?: string;
  line_index: number;
  slot_label: string | null;
  author_slot: PlayerSlot;
  author_name: string;
  content: string | null;
  twist_card: string | null;
  twist_rerolls?: number;
  created_at: string;
  blind_hidden?: boolean;
}

export interface FoldStoryStatePayload {
  session: FoldStorySession;
  can_undo: boolean;
  folded_count: number;
  last_line: FoldStoryLine | null;
  lines: FoldStoryLine[];
}

export interface FoldStoryPendingInfo {
  session_id: string;
  mode: FoldStoryMode;
  current_line_count: number;
  target_lines: number;
  next_line_index: number;
  next_slot_label: string | null;
  is_my_turn: boolean;
}

export const FOLD_THEMES: FoldStoryTheme[] = ['funny', 'campus', 'sweet', 'mystery', 'scifi'];

export const FOLD_THEME_META: Record<
  FoldStoryTheme,
  { label: string; desc: string; bg: string; text: string; border: string }
> = {
  funny: { label: '搞笑', desc: '脑洞翻车名场面', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200' },
  campus: { label: '校园', desc: '课堂操场与青春', bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200' },
  sweet: { label: '甜趣', desc: '轻快心动日常', bg: 'bg-pink-50', text: 'text-pink-700', border: 'border-pink-200' },
  mystery: { label: '悬疑', desc: '意外线索与反转', bg: 'bg-[#EEF3FD]', text: 'text-[#3D465C]', border: 'border-[#BDC6E3]' },
  scifi: { label: '科幻', desc: '时空与奇幻装置', bg: 'bg-indigo-50', text: 'text-indigo-700', border: 'border-indigo-200' },
};

export const FOLD_MODE_META: Record<
  FoldStoryMode,
  { label: string; desc: string; minChars: number; maxChars: number }
> = {
  free_write: {
    label: '自由折纸',
    desc: '只看上一句接龙，6/8/10/12 句可选',
    minChars: 8,
    maxChars: 60,
  },
  classic_slots: {
    label: '经典填空',
    desc: '固定 5 步：时间 / 地点 / 人物 / 事件 / 结局',
    minChars: 2,
    maxChars: 30,
  },
};

export function getCharLength(raw: string): number {
  return Array.from((raw || '').trim()).length;
}

export function getNextSlotLabel(mode: FoldStoryMode, currentLineCount: number): string | null {
  if (mode !== 'classic_slots') return null;
  const idx = currentLineCount; // line_index = currentLineCount + 1 -> 0-based index is currentLineCount
  return idx >= 0 && idx < CLASSIC_SLOT_LABELS.length ? CLASSIC_SLOT_LABELS[idx] : null;
}
