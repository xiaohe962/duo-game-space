import { turtleAI } from '@/lib/ai/turtleWorker';
import { createUuid, isSupabaseConfigured, supabase } from '@/lib/supabase/client';
import type { CouplePost } from '@/lib/types';
import {
  MODE_META,
  SOUP_TYPE_META,
  type PlayerSlot,
  type TurtleSoupCustomPuzzle,
  type TurtleSoupKeyPoint,
  type TurtleSoupMessage,
  type TurtleSoupMode,
  type TurtleSoupMsgRole,
  type TurtleSoupMsgType,
  type TurtleSoupSession,
  type TurtleSoupSnapshot,
  type TurtleSoupSource,
  type TurtleSoupStatus,
  type TurtleSoupType,
  type TurtleSoupVerdict,
} from './types';

function lsKeySessions(roomCode: string) {
  return `duo_turtle_sessions_v1_${roomCode}`;
}
function lsKeyMessages(roomCode: string) {
  return `duo_turtle_messages_v1_${roomCode}`;
}
function lsKeyCustomPuzzles(roomCode: string) {
  return `duo_turtle_custom_puzzles_v1_${roomCode}`;
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, val: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

function normalizeSession(row: any): TurtleSoupSession {
  return {
    ...row,
    matched_point_ids: Array.isArray(row.matched_point_ids)
      ? row.matched_point_ids.map(Number).filter(Number.isFinite)
      : [],
    pinned_message_ids: Array.isArray(row.pinned_message_ids)
      ? row.pinned_message_ids.map(String)
      : [],
    reveal_votes: Array.isArray(row.reveal_votes)
      ? row.reveal_votes.filter((x: any) => x === 'host' || x === 'guest')
      : [],
    hint_count: Number.isFinite(Number(row.hint_count)) ? Number(row.hint_count) : 0,
    puzzle_snapshot: { title: '', surface: '', bottom: '', ...row.puzzle_snapshot,
      key_points: Array.isArray(row.puzzle_snapshot?.key_points) ? row.puzzle_snapshot.key_points : [] },
  };
}

function normalizeCustomPuzzle(row: any): TurtleSoupCustomPuzzle {
  return {
    ...row,
    key_points: Array.isArray(row.key_points)
      ? row.key_points.map((kp: any, idx: number) => ({
          id: Number.isInteger(Number(kp?.id)) && Number(kp?.id) > 0 ? Number(kp.id) : idx + 1,
          text: String(kp?.text || '').trim(),
        }))
      : [],
  };
}

export async function fetchLatestTurtleSoupSession(
  roomCode: string,
  userId?: string | null,
  preferredId?: string,
): Promise<{ session: TurtleSoupSession | null; messages: TurtleSoupMessage[] }> {
  if (!roomCode) return { session: null, messages: [] };

  if (!isSupabaseConfigured) {
    const sessions = readJson<TurtleSoupSession[]>(lsKeySessions(roomCode), []);
    const allMsgs = readJson<TurtleSoupMessage[]>(lsKeyMessages(roomCode), []);
    // 优先恢复进行中的对局；若为 solo_ai 仅在创建者一致或本地无区分时恢复
    const playing = sessions
      .filter((s) => s.status === 'playing' && (s.mode !== 'solo_ai' || !userId || !s.created_by || s.created_by === userId))
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
    const chosen = playing[0] || sessions.find(s => s.mode !== 'solo_ai' || s.created_by === userId);
    if (!chosen) return { session: null, messages: [] };
    return {
      session: normalizeSession(chosen),
      messages: allMsgs
        .filter((m) => m.session_id === chosen.id)
        .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')),
    };
  }

  const { data: row, error: sErr } = await supabase.rpc('turtle_current', {
    p_room_code: roomCode, p_session_id: preferredId || null,
  });
  if (sErr) throw sErr;
  const session = row ? normalizeSession(row) : null;
  if (!session) return { session: null, messages: [] };

  const messages: TurtleSoupMessage[] = [];
  for (;;) {
    const {data, error} = await supabase.from('turtle_soup_messages').select('*')
      .eq('session_id', session.id).order('created_at').order('id').range(messages.length, messages.length+199);
    if (error) throw error;
    messages.push(...(data || []));
    if (!data || data.length < 200) break;
  }
  return { session, messages };
}

export async function createTurtleSoupSession(params: {
  roomCode: string;
  createdBy: string | null;
  mode: TurtleSoupMode;
  hostSlot: PlayerSlot | null;
  currentTurnSlot: PlayerSlot | null;
  puzzleSource: TurtleSoupSource;
  puzzleId: string | null;
  soupType: TurtleSoupType;
  snapshot?: TurtleSoupSnapshot;
  previousSessionId?: string;
  difficulty: 1 | 2 | 3;
  signal?: AbortSignal;
}): Promise<TurtleSoupSession> {
  if (isSupabaseConfigured) {
    const { snapshot, signal, ...options } = params;
    if (params.puzzleSource === 'ai') return normalizeSession(await turtleAI(params.roomCode, 'start', options, signal));
    const {data, error} = await supabase.rpc('turtle_start', {p_options: options});
    if (error) throw error;
    return normalizeSession(data);
  }
  if (!params.snapshot) throw new Error('演示模式请选择自定义题目');
  const now = new Date().toISOString();
  const row: TurtleSoupSession = {
    id: createUuid(),
    room_code: params.roomCode,
    created_by: params.createdBy,
    mode: params.mode,
    host_slot: params.hostSlot,
    current_turn_slot: params.currentTurnSlot,
    puzzle_source: params.puzzleSource,
    puzzle_id: params.puzzleId,
    soup_type: params.soupType,
    puzzle_snapshot: params.snapshot,
    matched_point_ids: [],
    status: 'playing',
    hint_count: 0,
    pinned_message_ids: [],
    reveal_votes: [],
    ai_recap: null,
    moment_post_id: null,
    started_at: now,
    ended_at: null,
    created_at: now,
    updated_at: now,
  };

  const prev = readJson<TurtleSoupSession[]>(lsKeySessions(params.roomCode), []);
  writeJson(lsKeySessions(params.roomCode), [row, ...prev.filter(s => s.id !== params.previousSessionId)].slice(0,20));
  return row;
}

export async function turtleAction(sessionId: string, action: string, payload: object = {}) {
  const {data,error} = await supabase.rpc('turtle_action',{ p_session_id: sessionId, p_action: action, p_data: payload });
  if (error) throw error;
  return normalizeSession(data);
}

export async function patchTurtleSoupSession(
  roomCode: string,
  sessionId: string,
  patch: Partial<
    Pick<
      TurtleSoupSession,
      | 'current_turn_slot'
      | 'matched_point_ids'
      | 'status'
      | 'hint_count'
      | 'pinned_message_ids'
      | 'reveal_votes'
      | 'ai_recap'
      | 'moment_post_id'
      | 'ended_at'
    >
  >
): Promise<TurtleSoupSession> {
  const now = new Date().toISOString();
  const payload = { ...patch, updated_at: now };

  if (!isSupabaseConfigured) {
    const list = readJson<TurtleSoupSession[]>(lsKeySessions(roomCode), []);
    const idx = list.findIndex((s) => s.id === sessionId);
    if (idx === -1) throw new Error('对局不存在');
    const updated = { ...list[idx], ...payload };
    list[idx] = updated;
    writeJson(lsKeySessions(roomCode), list);
    return normalizeSession(updated);
  }

  const { data, error } = await supabase
    .from('turtle_soup_sessions')
    .update(payload)
    .eq('id', sessionId)
    .eq('room_code', roomCode)
    .select('*')
    .single();
  if (error) throw error;
  return normalizeSession(data);
}

export async function appendTurtleSoupMessage(params: {
  sessionId: string;
  roomCode: string;
  role: TurtleSoupMsgRole;
  senderSlot: PlayerSlot | null;
  senderName: string;
  msgType: TurtleSoupMsgType;
  content: string;
  verdict?: TurtleSoupVerdict | null;
}): Promise<TurtleSoupMessage> {
  const row: TurtleSoupMessage = {
    id: createUuid(),
    session_id: params.sessionId,
    room_code: params.roomCode,
    role: params.role,
    sender_slot: params.senderSlot,
    sender_name: params.senderName,
    msg_type: params.msgType,
    content: params.content,
    verdict: params.verdict ?? null,
    created_at: new Date().toISOString(),
  };

  if (!isSupabaseConfigured) {
    const prev = readJson<TurtleSoupMessage[]>(lsKeyMessages(params.roomCode), []);
    writeJson(lsKeyMessages(params.roomCode), [...prev, row]);
    return row;
  }

  const { data, error } = await supabase
    .from('turtle_soup_messages')
    .insert(row)
    .select('*')
    .single();
  if (error) throw error;
  return data as TurtleSoupMessage;
}

export async function updateTurtleSoupMessageVerdict(
  roomCode: string,
  messageId: string,
  verdict: TurtleSoupVerdict
): Promise<TurtleSoupMessage> {
  if (!isSupabaseConfigured) {
    const list = readJson<TurtleSoupMessage[]>(lsKeyMessages(roomCode), []);
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx === -1) throw new Error('消息不存在');
    list[idx] = { ...list[idx], verdict };
    writeJson(lsKeyMessages(roomCode), list);
    return list[idx];
  }

  const { data, error } = await supabase
    .from('turtle_soup_messages')
    .update({ verdict })
    .eq('id', messageId)
    .eq('room_code', roomCode)
    .select('*')
    .single();
  if (error) throw error;
  return data as TurtleSoupMessage;
}

export async function fetchCustomTurtleSoupPuzzles(roomCode: string): Promise<TurtleSoupCustomPuzzle[]> {
  if (!roomCode) return [];
  if (!isSupabaseConfigured) {
    return readJson<TurtleSoupCustomPuzzle[]>(lsKeyCustomPuzzles(roomCode), []).map(normalizeCustomPuzzle);
  }
  const {data,error} = await supabase.rpc('turtle_puzzle_catalog',{p_room_code:roomCode});
  if (error) throw error;
  return ((data || []) as any[]).map(normalizeCustomPuzzle);
}

export async function saveCustomTurtleSoupPuzzle(params: {
  id?: string;
  roomCode: string;
  soupType: TurtleSoupType;
  title: string;
  surface: string;
  bottom: string;
  keyPoints: TurtleSoupKeyPoint[];
  createdBy: string;
}): Promise<TurtleSoupCustomPuzzle> {
  const now = new Date().toISOString();
  const isNew = !params.id;
  const row: TurtleSoupCustomPuzzle = {
    id: params.id || createUuid(),
    room_code: params.roomCode,
    soup_type: params.soupType,
    title: params.title.trim(),
    surface: params.surface.trim(),
    bottom: params.bottom.trim(),
    key_points: params.keyPoints.map((kp, idx) => ({ id: idx + 1, text: kp.text.trim() })).filter((kp) => kp.text),
    created_by: params.createdBy,
    created_at: now,
    updated_at: now,
  };

  if (!isSupabaseConfigured) {
    const list = readJson<TurtleSoupCustomPuzzle[]>(lsKeyCustomPuzzles(params.roomCode), []);
    if (isNew) {
      writeJson(lsKeyCustomPuzzles(params.roomCode), [row, ...list]);
    } else {
      const idx = list.findIndex((p) => p.id === row.id);
      if (idx !== -1) {
        row.created_at = list[idx].created_at;
        list[idx] = row;
      } else {
        list.unshift(row);
      }
      writeJson(lsKeyCustomPuzzles(params.roomCode), list);
    }
    return row;
  }

  if (isNew) {
    const { data, error } = await supabase
      .from('turtle_soup_custom_puzzles')
      .insert(row)
      .select('*')
      .single();
    if (error) throw error;
    return normalizeCustomPuzzle(data);
  }
  const { data, error } = await supabase
    .from('turtle_soup_custom_puzzles')
    .update({
      soup_type: row.soup_type,
      title: row.title,
      surface: row.surface,
      bottom: row.bottom,
      key_points: row.key_points,
      updated_at: now,
    })
    .eq('id', row.id)
    .eq('room_code', params.roomCode)
    .select('*')
    .single();
  if (error) throw error;
  return normalizeCustomPuzzle(data);
}

export async function deleteCustomTurtleSoupPuzzle(roomCode: string, puzzleId: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const list = readJson<TurtleSoupCustomPuzzle[]>(lsKeyCustomPuzzles(roomCode), []);
    writeJson(
      lsKeyCustomPuzzles(roomCode),
      list.filter((p) => p.id !== puzzleId)
    );
    return;
  }
  const { error } = await supabase
    .from('turtle_soup_custom_puzzles')
    .delete()
    .eq('id', puzzleId)
    .eq('room_code', roomCode);
  if (error) throw error;
}

export function formatElapsedTime(startedAt: string, endedAt: string | null): string {
  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '1 分钟内';
  const totalSec = Math.floor((end - start) / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min === 0) return `${sec} 秒`;
  return `${min} 分 ${sec} 秒`;
}

/**
 * 复用现有 couple_posts 动态表发布「纯结果」动态
 * 严格禁止包含：汤名、汤面、汤底、具体问答内容、关键一问原文
 */
export async function publishTurtleSoupResultPost(params: {
  session: TurtleSoupSession;
  questionCount: number;
  authorId: string;
  authorNickname: string;
  broadcastFn?: (event: string, payload?: any) => void;
}): Promise<CouplePost> {
  const { session, questionCount, authorId, authorNickname, broadcastFn } = params;
  const soupLabel = SOUP_TYPE_META[session.soup_type].label;
  const modeLabel = MODE_META[session.mode].shortLabel;
  const outcomeLabel = session.status === 'solved' ? '成功还原' : '揭晓汤底';
  const totalPoints = session.puzzle_snapshot.point_count ?? session.puzzle_snapshot.key_points.length;
  const matchedCount = session.matched_point_ids.length;
  const elapsed = formatElapsedTime(session.started_at, session.ended_at);

  const content = [
    `🐢 海龟汤战报｜${outcomeLabel}`,
    `• 汤种：${soupLabel} · 模式：${modeLabel}`,
    `• 进度：命中核心真相 ${matchedCount}/${totalPoints}`,
    `• 统计：提问 ${questionCount} 次 · 提示 ${session.hint_count}/3 · 用时 ${elapsed}`,
  ].join('\n');

  const newId = createUuid();
  const post: CouplePost = {
    id: newId,
    pair_code: session.room_code,
    author_id: authorId,
    author_nickname: authorNickname,
    content,
    image_url: null,
    mood: '🐢',
    parent_id: null,
    post_type: 'normal',
    created_at: new Date().toISOString(),
  };

  if (!isSupabaseConfigured) {
    // 本地演示模式下也写入 session 的 moment_post_id 防重复提交
    await patchTurtleSoupSession(session.room_code, session.id, { moment_post_id: newId });
    broadcastFn?.('MOMENTS:NEW_POST', post);
    return post;
  }

  const { data, error } = await supabase.rpc('duo_publish_report', {
    p_room:session.room_code, p_session:session.id, p_game:'turtle', p_content:content, p_meta:post.meta ?? {},
  });
  if (error || !data?.id) throw new Error(error?.message || '战报发布失败');
  broadcastFn?.('MOMENTS:NEW_POST', data);
  return data as CouplePost;
}
