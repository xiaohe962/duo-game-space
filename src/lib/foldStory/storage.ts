import {
  clearSchemaMissingCooldown,
  createUuid,
  isMissingSchemaError,
  isSchemaMissingCooldownActive,
  isSupabaseConfigured,
  markSchemaMissingCooldown,
  supabase,
} from '@/lib/supabase/client';
import type { CouplePost } from '@/lib/types';
import {
  CLASSIC_SLOT_LABELS,
  FOLD_MODE_META,
  FOLD_THEME_META,
  getCharLength,
  getNextSlotLabel,
  type FoldStoryLine,
  type FoldStoryMode,
  type FoldStoryPendingInfo,
  type FoldStorySession,
  type FoldStoryStatePayload,
  type FoldStoryTheme,
  type PlayerSlot,
} from './types';

function lsKeySessions(roomCode: string) { return `duo_fold_sessions_v1_${roomCode}`; }
function lsKeyLines(roomCode: string) { return `duo_fold_lines_v1_${roomCode}`; }
function lsKeyMockPosts(roomCode: string) { return `duo_fold_mock_posts_v1_${roomCode}`; }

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

function normalizeSession(row: any): FoldStorySession {
  return {
    ...row,
    classic_blind_all: Boolean(row.classic_blind_all),
    target_lines: Number(row.target_lines || 10),
    current_line_count: Number(row.current_line_count || 0),
    pending_twist_card: row.pending_twist_card || null,
    pending_twist_rerolls: Number(row.pending_twist_rerolls || 0),
    moment_post_id: row.moment_post_id || null,
  };
}

function buildLocalState(
  roomCode: string,
  sessionId: string,
  mySlot: PlayerSlot
): FoldStoryStatePayload | null {
  const sessions = readJson<FoldStorySession[]>(lsKeySessions(roomCode), []);
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) return null;

  const allLines = readJson<FoldStoryLine[]>(lsKeyLines(roomCode), [])
    .filter((l) => l.session_id === sessionId)
    .sort((a, b) => a.line_index - b.line_index);

  if (session.status === 'revealed') {
    return {
      session: normalizeSession(session),
      can_undo: false,
      folded_count: 0,
      last_line: null,
      lines: allLines,
    };
  }

  const last = allLines[allLines.length - 1] || null;
  const canUndo = Boolean(last && session.status === 'writing' && last.author_slot === mySlot);
  if (!last) {
    return {
      session: normalizeSession(session),
      can_undo: false,
      folded_count: 0,
      last_line: null,
      lines: [],
    };
  }

  if (session.mode === 'classic_slots' && session.classic_blind_all && last.author_slot !== mySlot) {
    return {
      session: normalizeSession(session),
      can_undo: false,
      folded_count: session.current_line_count,
      last_line: {
        line_index: last.line_index,
        slot_label: last.slot_label,
        author_slot: last.author_slot,
        author_name: last.author_name,
        content: null,
        twist_card: null,
        created_at: last.created_at,
        blind_hidden: true,
      },
      lines: [],
    };
  }

  return {
    session: normalizeSession(session),
    can_undo: canUndo,
    folded_count: Math.max(0, session.current_line_count - 1),
    last_line: { ...last, blind_hidden: false },
    lines: [],
  };
}

export async function fetchFoldStoryState(
  roomCode: string,
  sessionId: string,
  mySlot: PlayerSlot
): Promise<FoldStoryStatePayload | null> {
  if (!isSupabaseConfigured) {
    return buildLocalState(roomCode, sessionId, mySlot);
  }
  const { data, error } = await supabase.rpc('get_fold_story_state', {
    p_session_id: sessionId,
    p_player_slot: mySlot,
  });
  if (error) throw error;
  if (!data || !data.session) return null;
  return {
    session: normalizeSession(data.session),
    can_undo: Boolean(data.can_undo),
    folded_count: Number(data.folded_count || 0),
    last_line: data.last_line || null,
    lines: Array.isArray(data.lines) ? data.lines : [],
  };
}

export async function fetchActiveOrLatestFoldStory(
  roomCode: string,
  mySlot: PlayerSlot
): Promise<FoldStoryStatePayload | null> {
  if (!roomCode) return null;
  if (!isSupabaseConfigured) {
    const sessions = readJson<FoldStorySession[]>(lsKeySessions(roomCode), []);
    const writing = sessions.find((s) => s.status === 'writing');
    const chosen =
      writing ||
      sessions
        .filter((s) => s.status === 'revealed')
        .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))[0] ||
      null;
    if (!chosen) return null;
    return buildLocalState(roomCode, chosen.id, mySlot);
  }

  const { data, error } = await supabase
    .from('fold_story_sessions')
    .select('id, status, updated_at')
    .eq('room_code', roomCode)
    .in('status', ['writing', 'revealed'])
    .order('updated_at', { ascending: false })
    .limit(5);
  if (error) throw error;

  const list = data || [];
  const chosen = list.find((s: any) => s.status === 'writing') || list[0];
  if (!chosen) return null;
  return fetchFoldStoryState(roomCode, chosen.id, mySlot);
}

const FOLD_PENDING_RPC_MISSING_KEY = 'rpc_get_fold_story_pending_info';

export async function fetchFoldStoryPendingInfo(
  roomCode: string,
  mySlot?: PlayerSlot
): Promise<FoldStoryPendingInfo | null> {
  if (!roomCode) return null;
  if (!isSupabaseConfigured) {
    const slot: PlayerSlot = mySlot || 'host';
    const sessions = readJson<FoldStorySession[]>(lsKeySessions(roomCode), []);
    const s = sessions.find((x) => x.status === 'writing');
    if (!s) return null;
    return {
      session_id: s.id,
      mode: s.mode,
      current_line_count: s.current_line_count,
      target_lines: s.target_lines,
      next_line_index: s.current_line_count + 1,
      next_slot_label: getNextSlotLabel(s.mode, s.current_line_count),
      is_my_turn: s.current_turn_slot === slot,
    };
  }
  if (isSchemaMissingCooldownActive(FOLD_PENDING_RPC_MISSING_KEY)) return null;
  const { data, error } = await supabase.rpc('get_fold_story_pending_info', {
    p_room_code: roomCode,
  });
  if (error) {
    if (isMissingSchemaError(error)) {
      markSchemaMissingCooldown(FOLD_PENDING_RPC_MISSING_KEY);
    }
    return null;
  }
  clearSchemaMissingCooldown(FOLD_PENDING_RPC_MISSING_KEY);
  if (!data) return null;
  return data as FoldStoryPendingInfo;
}

export async function createFoldStorySession(params: {
  roomCode: string;
  mode: FoldStoryMode;
  classicBlindAll: boolean;
  theme: FoldStoryTheme;
  targetLines: number;
  mySlot: PlayerSlot;
}): Promise<FoldStoryStatePayload> {
  const now = new Date().toISOString();
  const target = params.mode === 'classic_slots' ? 5 : params.targetLines;
  const row: FoldStorySession = {
    id: createUuid(),
    room_code: params.roomCode,
    mode: params.mode,
    classic_blind_all: params.mode === 'classic_slots' ? params.classicBlindAll : false,
    theme: params.theme,
    target_lines: target,
    current_line_count: 0,
    current_turn_slot: params.mySlot,
    pending_twist_card: null,
    pending_twist_rerolls: 0,
    status: 'writing',
    moment_post_id: null,
    created_by_slot: params.mySlot,
    started_at: now,
    ended_at: null,
    created_at: now,
    updated_at: now,
  };

  if (!isSupabaseConfigured) {
    const prev = readJson<FoldStorySession[]>(lsKeySessions(params.roomCode), []);
    // 确保单房间仅 1 本 writing
    const updated = prev.map((s) =>
      s.status === 'writing' ? { ...s, status: 'abandoned' as const, updated_at: now } : s
    );
    writeJson(lsKeySessions(params.roomCode), [row, ...updated].slice(0, 30));
    return {
      session: row,
      can_undo: false,
      folded_count: 0,
      last_line: null,
      lines: [],
    };
  }

  const { data, error } = await supabase
    .from('fold_story_sessions')
    .insert(row)
    .select('*')
    .single();
  if (error) throw error;
  return {
    session: normalizeSession(data),
    can_undo: false,
    folded_count: 0,
    last_line: null,
    lines: [],
  };
}

export async function abandonFoldStorySession(roomCode: string, sessionId: string): Promise<void> {
  const now = new Date().toISOString();
  if (!isSupabaseConfigured) {
    const list = readJson<FoldStorySession[]>(lsKeySessions(roomCode), []);
    const idx = list.findIndex((s) => s.id === sessionId);
    if (idx !== -1) {
      list[idx] = { ...list[idx], status: 'abandoned', ended_at: now, updated_at: now };
      writeJson(lsKeySessions(roomCode), list);
    }
    return;
  }
  const { error } = await supabase
    .from('fold_story_sessions')
    .update({ status: 'abandoned', ended_at: now, updated_at: now })
    .eq('id', sessionId)
    .eq('room_code', roomCode);
  if (error) throw error;
}

export async function savePendingTwistCard(
  roomCode: string,
  sessionId: string,
  twistCard: string | null,
  rerolls: number
): Promise<void> {
  const now = new Date().toISOString();
  if (!isSupabaseConfigured) {
    const list = readJson<FoldStorySession[]>(lsKeySessions(roomCode), []);
    const idx = list.findIndex((s) => s.id === sessionId);
    if (idx !== -1) {
      list[idx] = {
        ...list[idx],
        pending_twist_card: twistCard,
        pending_twist_rerolls: rerolls,
        updated_at: now,
      };
      writeJson(lsKeySessions(roomCode), list);
    }
    return;
  }
  const { error } = await supabase
    .from('fold_story_sessions')
    .update({
      pending_twist_card: twistCard,
      pending_twist_rerolls: rerolls,
      updated_at: now,
    })
    .eq('id', sessionId)
    .eq('room_code', roomCode);
  if (error) throw error;
}

export async function submitFoldLine(params: {
  roomCode: string;
  sessionId: string;
  mySlot: PlayerSlot;
  authorName: string;
  content: string;
  twistCard: string | null;
}): Promise<FoldStoryStatePayload> {
  if (!isSupabaseConfigured) {
    const now = new Date().toISOString();
    const sessions = readJson<FoldStorySession[]>(lsKeySessions(params.roomCode), []);
    const sIdx = sessions.findIndex((s) => s.id === params.sessionId);
    if (sIdx === -1) throw new Error('故事不存在');
    const s = sessions[sIdx];
    if (s.status !== 'writing') throw new Error('当前故事已结束，无法继续写入');
    if (s.current_turn_slot !== params.mySlot) throw new Error('当前轮到对方书写，请稍候');

    const clean = params.content.trim();
    const len = getCharLength(clean);
    const meta = FOLD_MODE_META[s.mode];
    if (len < meta.minChars || len > meta.maxChars) {
      throw new Error(`${meta.label}需在 ${meta.minChars}～${meta.maxChars} 字之间（当前 ${len} 字）`);
    }

    const nextIdx = s.current_line_count + 1;
    const slotLabel =
      s.mode === 'classic_slots' ? CLASSIC_SLOT_LABELS[nextIdx - 1] || null : null;
    const finalTwist = (params.twistCard || s.pending_twist_card || '').trim() || null;

    const lineRow: FoldStoryLine = {
      id: createUuid(),
      session_id: s.id,
      line_index: nextIdx,
      slot_label: slotLabel,
      author_slot: params.mySlot,
      author_name: params.authorName || '我',
      content: clean,
      twist_card: finalTwist,
      created_at: now,
    };

    const lines = readJson<FoldStoryLine[]>(lsKeyLines(params.roomCode), []);
    writeJson(lsKeyLines(params.roomCode), [...lines, lineRow]);

    const finished = nextIdx >= s.target_lines;
    const otherSlot: PlayerSlot = params.mySlot === 'host' ? 'guest' : 'host';
    sessions[sIdx] = {
      ...s,
      current_line_count: nextIdx,
      current_turn_slot: finished ? s.current_turn_slot : otherSlot,
      pending_twist_card: null,
      pending_twist_rerolls: 0,
      status: finished ? 'revealed' : 'writing',
      ended_at: finished ? now : null,
      updated_at: now,
    };
    writeJson(lsKeySessions(params.roomCode), sessions);

    return buildLocalState(params.roomCode, s.id, params.mySlot)!;
  }

  const { data, error } = await supabase.rpc('submit_fold_line', {
    p_session_id: params.sessionId,
    p_player_slot: params.mySlot,
    p_author_name: params.authorName,
    p_content: params.content,
    p_twist_card: params.twistCard,
  });
  if (error) throw error;
  return {
    session: normalizeSession(data.session),
    can_undo: Boolean(data.can_undo),
    folded_count: Number(data.folded_count || 0),
    last_line: data.last_line || null,
    lines: Array.isArray(data.lines) ? data.lines : [],
  };
}

export async function undoLastFoldLine(
  roomCode: string,
  sessionId: string,
  mySlot: PlayerSlot
): Promise<{ session: FoldStorySession; undoneContent: string; undoneTwistCard: string | null }> {
  if (!isSupabaseConfigured) {
    const now = new Date().toISOString();
    const sessions = readJson<FoldStorySession[]>(lsKeySessions(roomCode), []);
    const sIdx = sessions.findIndex((s) => s.id === sessionId);
    if (sIdx === -1) throw new Error('故事不存在');
    const s = sessions[sIdx];
    if (s.status !== 'writing') throw new Error('故事已揭晓或已结束，无法撤回');

    const lines = readJson<FoldStoryLine[]>(lsKeyLines(roomCode), []);
    const sLines = lines.filter((l) => l.session_id === sessionId).sort((a, b) => a.line_index - b.line_index);
    const last = sLines[sLines.length - 1];
    if (!last) throw new Error('当前还没有可撤回的段落');
    if (last.author_slot !== mySlot) throw new Error('对方已接句，无法撤回');

    writeJson(lsKeyLines(roomCode), lines.filter((l) => l.id !== last.id));
    const updated: FoldStorySession = {
      ...s,
      current_line_count: Math.max(0, s.current_line_count - 1),
      current_turn_slot: mySlot,
      pending_twist_card: last.twist_card,
      pending_twist_rerolls: 0,
      updated_at: now,
    };
    sessions[sIdx] = updated;
    writeJson(lsKeySessions(roomCode), sessions);
    return {
      session: updated,
      undoneContent: last.content || '',
      undoneTwistCard: last.twist_card,
    };
  }

  const { data, error } = await supabase.rpc('undo_last_fold_line', {
    p_session_id: sessionId,
    p_player_slot: mySlot,
  });
  if (error) throw error;
  return {
    session: normalizeSession(data.session),
    undoneContent: String(data.undone_content || ''),
    undoneTwistCard: data.undone_twist_card || null,
  };
}

/**
 * 发布极简「盲写折纸故事」动态到情侣空间（严禁铺开任何正文！）
 */
export async function publishFoldStoryReportPost(params: {
  session: FoldStorySession;
  authorId: string;
  authorNickname: string;
  broadcastFn?: (event: string, payload?: any) => void;
}): Promise<CouplePost> {
  const { session, authorId, authorNickname, broadcastFn } = params;
  const modeLabel = FOLD_MODE_META[session.mode].label;
  const themeLabel = FOLD_THEME_META[session.theme].label;
  const newId = createUuid();
  const content = `📄 盲写折纸故事｜${modeLabel} · ${themeLabel} · ${session.current_line_count} 句`;
  const meta = {
    kind: 'fold_story_report',
    session_id: session.id,
    mode: session.mode,
    theme: session.theme,
    line_count: session.current_line_count,
    ended_at: session.ended_at || session.updated_at,
  };

  const post: CouplePost = {
    id: newId,
    pair_code: session.room_code,
    author_id: authorId,
    author_nickname: authorNickname,
    content,
    image_url: null,
    mood: '📄',
    parent_id: null,
    post_type: 'fold_story_report',
    meta,
    created_at: new Date().toISOString(),
  };

  if (broadcastFn) {
    try {
      broadcastFn('MOMENTS:NEW_POST', post);
    } catch {}
  }

  if (!isSupabaseConfigured) {
    const prev = readJson<CouplePost[]>(lsKeyMockPosts(session.room_code), []);
    writeJson(lsKeyMockPosts(session.room_code), [post, ...prev]);
    const list = readJson<FoldStorySession[]>(lsKeySessions(session.room_code), []);
    const idx = list.findIndex((s) => s.id === session.id);
    if (idx !== -1) {
      list[idx].moment_post_id = newId;
      writeJson(lsKeySessions(session.room_code), list);
    }
    return post;
  }

  const { error } = await supabase.from('couple_posts').insert({
    id: newId,
    pair_code: session.room_code,
    author_id: authorId,
    author_nickname: authorNickname,
    content,
    image_url: null,
    mood: '📄',
    parent_id: null,
    post_type: 'fold_story_report',
    meta,
  });
  if (error) throw error;

  await supabase
    .from('fold_story_sessions')
    .update({ moment_post_id: newId, updated_at: new Date().toISOString() })
    .eq('id', session.id)
    .eq('room_code', session.room_code);

  return post;
}
