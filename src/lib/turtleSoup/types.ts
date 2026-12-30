export type TurtleSoupMode = 'coop_ai' | 'human_host' | 'solo_ai';

export type TurtleSoupType = 'clear' | 'red' | 'black' | 'couple';

export type TurtleSoupSource = 'builtin' | 'ai' | 'custom';

export type TurtleSoupStatus = 'playing' | 'solved' | 'revealed';

export type TurtleSoupMsgRole = 'player' | 'host' | 'ai' | 'system';

export type TurtleSoupMsgType = 'question' | 'guess_bottom' | 'hint' | 'skip_turn' | 'system';

export type TurtleSoupVerdict = 'YES' | 'NO' | 'IRRELEVANT' | 'PARTIAL' | 'SOLVED' | 'NOT_YET';

export type TurtleSoupFilter = 'all' | 'YES' | 'PARTIAL' | 'NO' | 'IRRELEVANT';

export type PlayerSlot = 'host' | 'guest';

export interface TurtleSoupKeyPoint {
  id: number;
  text: string;
}

export interface TurtleSoupSnapshot {
  point_count?: number;
  title: string;
  surface: string;
  bottom: string;
  key_points: TurtleSoupKeyPoint[];
}

export interface BuiltinTurtleSoupPuzzle {
  id: string;
  soup_type: TurtleSoupType;
  title: string;
  difficulty: 1 | 2 | 3;
}

export interface TurtleSoupCustomPuzzle extends TurtleSoupSnapshot {
  id: string;
  room_code: string;
  soup_type: TurtleSoupType;
  created_by: string;
  created_at: string;
  updated_at?: string;
}

export interface TurtleSoupSession {
  ai_busy_until?: string | null;
  id: string;
  room_code: string;
  created_by: string | null;
  mode: TurtleSoupMode;
  host_slot: PlayerSlot | null;
  current_turn_slot: PlayerSlot | null;
  puzzle_source: TurtleSoupSource;
  puzzle_id: string | null;
  soup_type: TurtleSoupType;
  puzzle_snapshot: TurtleSoupSnapshot;
  matched_point_ids: number[];
  status: TurtleSoupStatus;
  hint_count: number;
  pinned_message_ids: string[];
  reveal_votes: PlayerSlot[];
  ai_recap: string | null;
  moment_post_id: string | null;
  started_at: string;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TurtleSoupMessage {
  id: string;
  session_id: string;
  room_code: string;
  role: TurtleSoupMsgRole;
  sender_slot: PlayerSlot | null;
  sender_name: string;
  msg_type: TurtleSoupMsgType;
  content: string;
  verdict: TurtleSoupVerdict | null;
  created_at: string;
}

export const SOUP_TYPE_META: Record<
  TurtleSoupType,
  { label: string; desc: string; bg: string; text: string; border: string; badge: string }
> = {
  clear: {
    label: '清汤',
    desc: '日常脑洞 / 温馨 / 搞笑',
    bg: 'bg-emerald-50',
    text: 'text-emerald-700',
    border: 'border-emerald-200',
    badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
  red: {
    label: '红汤',
    desc: '悬疑推理 / 细思极恐',
    bg: 'bg-rose-50',
    text: 'text-rose-700',
    border: 'border-rose-200',
    badge: 'bg-rose-100 text-rose-800 border-rose-200',
  },
  black: {
    label: '黑汤',
    desc: '暗黑题材 / 偏重口',
    bg: 'bg-slate-800',
    text: 'text-slate-100',
    border: 'border-slate-700',
    badge: 'bg-slate-800 text-slate-100 border-slate-700',
  },
  couple: {
    label: '恋爱与日常',
    desc: '轻松甜趣向',
    bg: 'bg-pink-50',
    text: 'text-pink-700',
    border: 'border-pink-200',
    badge: 'bg-pink-100 text-pink-800 border-pink-200',
  },
};

export const SOUP_TYPES: TurtleSoupType[] = ['clear', 'red', 'black', 'couple'];

export const MODE_META: Record<
  TurtleSoupMode,
  { label: string; shortLabel: string; desc: string; needsAI: boolean }
> = {
  coop_ai: {
    label: '双人合作 · AI 裁判',
    shortLabel: '双人合作',
    desc: '两人轮流提问，共享提示与线索板',
    needsAI: true,
  },
  human_host: {
    label: '人工主持 · 真人裁判',
    shortLabel: '人工主持',
    desc: '一人当主持看汤底判定，另一人推理',
    needsAI: false,
  },
  solo_ai: {
    label: '单人练手 · AI 裁判',
    shortLabel: '单人练手',
    desc: '随时独自开局，自由连续提问',
    needsAI: true,
  },
};

export const VERDICT_META: Record<
  TurtleSoupVerdict,
  { label: string; bg: string; text: string; border: string }
> = {
  YES: { label: '是', bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200' },
  NO: { label: '不是', bg: 'bg-rose-50', text: 'text-rose-700', border: 'border-rose-200' },
  IRRELEVANT: { label: '无关', bg: 'bg-slate-100', text: 'text-slate-600', border: 'border-slate-200' },
  PARTIAL: { label: '接近了', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200' },
  SOLVED: { label: '还原成功', bg: 'bg-emerald-600', text: 'text-white', border: 'border-emerald-600' },
  NOT_YET: { label: '还差一点', bg: 'bg-[#EEF3FD]', text: 'text-[#3D465C]', border: 'border-[#BDC6E3]' },
};

export const MAX_HINTS = 3;
