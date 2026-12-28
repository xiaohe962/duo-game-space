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
import { BUILTIN_SYNC_PROMPTS } from '@/lib/data/syncMatchPrompts';
import {
  buildReportSnapshot,
  evaluateRoundMatch,
  type PlayerSlot,
  type SyncAnswerPayload,
  type SyncCategory,
  type SyncCustomPrompt,
  type SyncPromptPayload,
  type SyncPromptSource,
  type SyncPromptType,
  type SyncReportSnapshot,
  type SyncRoundState,
  type SyncSession,
} from './types';

function lsKeySessions(roomCode: string) { return `duo_sync_sessions_v1_${roomCode}`; }
function lsKeyRounds(roomCode: string) { return `duo_sync_rounds_v1_${roomCode}`; }
function lsKeyAnswers(roomCode: string) { return `duo_sync_answers_v1_${roomCode}`; }
function lsKeyCustom(roomCode: string) { return `duo_sync_custom_v1_${roomCode}`; }
function lsKeyHistory(roomCode: string) { return `duo_sync_history_v1_${roomCode}`; }
function lsKeyMockPosts(roomCode: string) { return `duo_sync_mock_posts_v1_${roomCode}`; }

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

interface LocalAnswerRow {
  id: string;
  round_id: string;
  player_slot: PlayerSlot;
  answer_payload: SyncAnswerPayload;
  locked_at: string;
}

function normalizeSessionRow(row: any): SyncSession {
  return {
    ...row,
    categories: Array.isArray(row.categories) ? row.categories : [],
    prompt_types: Array.isArray(row.prompt_types) ? row.prompt_types : [],
    total_answered: Number(row.total_answered || 0),
    matched_count: Number(row.matched_count || 0),
    match_rate: Number(row.match_rate || 0),
    report_snapshot: row.report_snapshot || null,
    moment_post_id: row.moment_post_id || null,
  };
}

function normalizeRoundState(row: any): SyncRoundState {
  return {
    ...row,
    round_index: Number(row.round_index || 0),
    manual_match_votes: Array.isArray(row.manual_match_votes)
      ? row.manual_match_votes.filter((x: any) => x === 'host' || x === 'guest')
      : [],
    next_ready_slots: Array.isArray(row.next_ready_slots)
      ? row.next_ready_slots.filter((x: any) => x === 'host' || x === 'guest')
      : [],
    my_answer: row.my_answer ?? null,
    my_locked_at: row.my_locked_at ?? null,
    partner_locked: Boolean(row.partner_locked),
    partner_answer: row.revealed_at ? (row.partner_answer ?? null) : null,
  };
}

export async function fetchActiveOrLatestSyncSession(
  roomCode: string,
  mySlot: PlayerSlot
): Promise<{ session: SyncSession | null; rounds: SyncRoundState[] }> {
  if (!roomCode) return { session: null, rounds: [] };

  if (!isSupabaseConfigured) {
    const sessions = readJson<SyncSession[]>(lsKeySessions(roomCode), []);
    const playing = sessions
      .filter((s) => s.status === 'playing')
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
    const chosen = playing[0] || sessions.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))[0] || null;
    if (!chosen) return { session: null, rounds: [] };
    return getLocalSessionState(roomCode, chosen.id, mySlot);
  }

  const { data: rows, error } = await supabase
    .from('sync_match_sessions')
    .select('id, status, updated_at')
    .eq('room_code', roomCode)
    .order('updated_at', { ascending: false })
    .limit(5);
  if (error) throw error;

  const list = rows || [];
  const target = list.find((s: any) => s.status === 'playing') || list[0];
  if (!target) return { session: null, rounds: [] };

  return fetchSyncSessionState(roomCode, target.id, mySlot);
}

function getLocalSessionState(
  roomCode: string,
  sessionId: string,
  mySlot: PlayerSlot
): { session: SyncSession | null; rounds: SyncRoundState[] } {
  const sessions = readJson<SyncSession[]>(lsKeySessions(roomCode), []);
  const session = sessions.find((s) => s.id === sessionId) || null;
  if (!session) return { session: null, rounds: [] };
  const allRounds = readJson<any[]>(lsKeyRounds(roomCode), []);
  const allAnswers = readJson<LocalAnswerRow[]>(lsKeyAnswers(roomCode), []);
  const otherSlot: PlayerSlot = mySlot === 'host' ? 'guest' : 'host';

  const rounds: SyncRoundState[] = allRounds
    .filter((r) => r.session_id === sessionId)
    .sort((a, b) => a.round_index - b.round_index)
    .map((r) => {
      const myA = allAnswers.find((a) => a.round_id === r.id && a.player_slot === mySlot);
      const ptA = allAnswers.find((a) => a.round_id === r.id && a.player_slot === otherSlot);
      return normalizeRoundState({
        ...r,
        my_answer: myA?.answer_payload ?? null,
        my_locked_at: myA?.locked_at ?? null,
        partner_locked: Boolean(ptA),
        // 防偷看：仅当双方已揭晓（revealed_at 非空）才返回对方答案明文
        partner_answer: r.revealed_at ? (ptA?.answer_payload ?? null) : null,
      });
    });

  return { session: normalizeSessionRow(session), rounds };
}

export async function fetchSyncSessionState(
  roomCode: string,
  sessionId: string,
  mySlot: PlayerSlot
): Promise<{ session: SyncSession | null; rounds: SyncRoundState[] }> {
  if (!isSupabaseConfigured) {
    return getLocalSessionState(roomCode, sessionId, mySlot);
  }
  const { data, error } = await supabase.rpc('get_sync_session_state', {
    p_session_id: sessionId,
    p_player_slot: mySlot,
  });
  if (error) throw error;
  if (!data || !data.session) return { session: null, rounds: [] };
  return {
    session: normalizeSessionRow(data.session),
    rounds: ((data.rounds || []) as any[]).map(normalizeRoundState),
  };
}

const SYNC_PENDING_RPC_MISSING_KEY = 'rpc_get_sync_pending_count';

export async function fetchSyncPendingCount(roomCode: string, mySlot?: PlayerSlot): Promise<number> {
  if (!roomCode) return 0;
  if (!isSupabaseConfigured) {
    const slot: PlayerSlot = mySlot || 'host';
    const otherSlot: PlayerSlot = slot === 'host' ? 'guest' : 'host';
    const sessions = readJson<SyncSession[]>(lsKeySessions(roomCode), []);
    const playingIds = new Set(sessions.filter((s) => s.status === 'playing').map((s) => s.id));
    if (playingIds.size === 0) return 0;
    const rounds = readJson<any[]>(lsKeyRounds(roomCode), []).filter((r) => playingIds.has(r.session_id));
    const answers = readJson<LocalAnswerRow[]>(lsKeyAnswers(roomCode), []);
    let count = 0;
    for (const r of rounds) {
      const ptHas = answers.some((a) => a.round_id === r.id && a.player_slot === otherSlot);
      const myHas = answers.some((a) => a.round_id === r.id && a.player_slot === slot);
      if (ptHas && !myHas) count++;
    }
    return count;
  }

  if (isSchemaMissingCooldownActive(SYNC_PENDING_RPC_MISSING_KEY)) return 0;
  const { data, error } = await supabase.rpc('get_sync_pending_count', { p_room_code: roomCode });
  if (error) {
    if (isMissingSchemaError(error)) {
      markSchemaMissingCooldown(SYNC_PENDING_RPC_MISSING_KEY);
    }
    return 0;
  }
  clearSchemaMissingCooldown(SYNC_PENDING_RPC_MISSING_KEY);
  return Number(data || 0);
}

export async function createSyncSession(params: {
  roomCode: string;
  createdBy: string | null;
  categories: SyncCategory[];
  promptTypes: SyncPromptType[];
}): Promise<SyncSession> {
  const now = new Date().toISOString();
  const row: SyncSession = {
    id: createUuid(),
    room_code: params.roomCode,
    categories: params.categories,
    prompt_types: params.promptTypes,
    status: 'playing',
    total_answered: 0,
    matched_count: 0,
    match_rate: 0,
    report_snapshot: null,
    moment_post_id: null,
    created_by: params.createdBy,
    started_at: now,
    ended_at: null,
    created_at: now,
    updated_at: now,
  };

  if (!isSupabaseConfigured) {
    const prev = readJson<SyncSession[]>(lsKeySessions(params.roomCode), []);
    writeJson(lsKeySessions(params.roomCode), [row, ...prev].slice(0, 30));
    return row;
  }

  const safeCreator =
    row.created_by && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.created_by)
      ? row.created_by
      : null;

  const { data, error } = await supabase
    .from('sync_match_sessions')
    .insert({ ...row, created_by: safeCreator })
    .select('*')
    .single();
  if (error) throw error;
  return normalizeSessionRow(data);
}

export async function finishSyncSession(params: {
  roomCode: string;
  sessionId: string;
  rounds: SyncRoundState[];
  mySlot: PlayerSlot;
}): Promise<SyncSession> {
  const snapshot: SyncReportSnapshot = buildReportSnapshot(params.rounds, params.mySlot);
  const now = new Date().toISOString();
  const patch = {
    status: 'finished' as const,
    total_answered: snapshot.total_answered,
    matched_count: snapshot.matched_count,
    match_rate: snapshot.match_rate,
    report_snapshot: snapshot,
    ended_at: now,
    updated_at: now,
  };

  if (!isSupabaseConfigured) {
    const list = readJson<SyncSession[]>(lsKeySessions(params.roomCode), []);
    const idx = list.findIndex((s) => s.id === params.sessionId);
    if (idx === -1) throw new Error('会话不存在');
    const updated = { ...list[idx], ...patch };
    list[idx] = updated;
    writeJson(lsKeySessions(params.roomCode), list);
    return normalizeSessionRow(updated);
  }

  const { data, error } = await supabase
    .from('sync_match_sessions')
    .update(patch)
    .eq('id', params.sessionId)
    .eq('room_code', params.roomCode)
    .select('*')
    .single();
  if (error) throw error;
  return normalizeSessionRow(data);
}

export interface DrawPromptCandidate {
  prompt_key: string;
  prompt_source: SyncPromptSource;
  prompt_id: string | null;
  category: SyncCategory;
  prompt_type: SyncPromptType;
  prompt_payload: SyncPromptPayload;
}

export async function fetchPlayedPromptKeys(roomCode: string): Promise<Set<string>> {
  if (!isSupabaseConfigured) {
    return new Set(readJson<string[]>(lsKeyHistory(roomCode), []));
  }
  const { data, error } = await supabase
    .from('sync_match_played_history')
    .select('prompt_key')
    .eq('room_code', roomCode);
  if (error) return new Set();
  return new Set((data || []).map((r: any) => String(r.prompt_key)));
}

export async function markPromptPlayed(roomCode: string, promptKey: string): Promise<void> {
  if (!promptKey) return;
  if (!isSupabaseConfigured) {
    const set = new Set(readJson<string[]>(lsKeyHistory(roomCode), []));
    set.add(promptKey);
    writeJson(lsKeyHistory(roomCode), Array.from(set));
    return;
  }
  await supabase
    .from('sync_match_played_history')
    .upsert({ room_code: roomCode, prompt_key: promptKey, played_at: new Date().toISOString() }, { onConflict: 'room_code,prompt_key' });
}

export async function clearPlayedPromptKeys(roomCode: string, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  if (!isSupabaseConfigured) {
    const delSet = new Set(keys);
    const next = readJson<string[]>(lsKeyHistory(roomCode), []).filter((k) => !delSet.has(k));
    writeJson(lsKeyHistory(roomCode), next);
    return;
  }
  await supabase
    .from('sync_match_played_history')
    .delete()
    .eq('room_code', roomCode)
    .in('prompt_key', keys);
}

/**
 * 防并发重复造题：写入新回合（遇 UNIQUE(session_id, round_index) 冲突时回读已有回合）
 */
export async function appendSyncRound(params: {
  roomCode: string;
  sessionId: string;
  roundIndex: number;
  candidate: DrawPromptCandidate;
  createdBySlot: PlayerSlot;
}): Promise<SyncRoundState> {
  const now = new Date().toISOString();
  const baseRow = {
    id: createUuid(),
    session_id: params.sessionId,
    room_code: params.roomCode,
    round_index: params.roundIndex,
    prompt_source: params.candidate.prompt_source,
    prompt_id: params.candidate.prompt_id,
    category: params.candidate.category,
    prompt_type: params.candidate.prompt_type,
    prompt_payload: params.candidate.prompt_payload,
    revealed_at: null,
    is_matched: null,
    match_score: null,
    manual_match_votes: [] as PlayerSlot[],
    next_ready_slots: [] as PlayerSlot[],
    created_by_slot: params.createdBySlot,
    created_at: now,
  };

  if (params.candidate.prompt_key) {
    await markPromptPlayed(params.roomCode, params.candidate.prompt_key);
  }

  if (!isSupabaseConfigured) {
    const rounds = readJson<any[]>(lsKeyRounds(params.roomCode), []);
    const existing = rounds.find(
      (r) => r.session_id === params.sessionId && r.round_index === params.roundIndex
    );
    if (existing) return normalizeRoundState(existing);
    writeJson(lsKeyRounds(params.roomCode), [...rounds, baseRow]);
    return normalizeRoundState(baseRow);
  }

  const { data, error } = await supabase
    .from('sync_match_rounds')
    .insert(baseRow)
    .select('*')
    .single();
  if (error) {
    if (error.code === '23505') {
      const { data: existing } = await supabase
        .from('sync_match_rounds')
        .select('*')
        .eq('session_id', params.sessionId)
        .eq('round_index', params.roundIndex)
        .single();
      if (existing) return normalizeRoundState(existing);
    }
    throw error;
  }
  return normalizeRoundState(data);
}

export async function pickNextCandidate(params: {
  roomCode: string;
  categories: SyncCategory[];
  promptTypes: SyncPromptType[];
  customPrompts: SyncCustomPrompt[];
  sourceMode: 'mixed' | 'custom_only';
  aiQueue: DrawPromptCandidate[];
}): Promise<{ candidate: DrawPromptCandidate | null; resetNotice: boolean; remainingAiQueue: DrawPromptCandidate[] }> {
  if (params.aiQueue.length > 0) {
    const [head, ...rest] = params.aiQueue;
    return { candidate: head, resetNotice: false, remainingAiQueue: rest };
  }

  const catSet = new Set(params.categories);
  const typeSet = new Set(params.promptTypes);

  const customPool: DrawPromptCandidate[] = params.customPrompts
    .filter((p) => catSet.has(p.category) && typeSet.has(p.prompt_type))
    .map((p) => ({
      prompt_key: `custom:${p.id}`,
      prompt_source: 'custom',
      prompt_id: p.id,
      category: p.category,
      prompt_type: p.prompt_type,
      prompt_payload: p.payload,
    }));

  const builtinPool: DrawPromptCandidate[] =
    params.sourceMode === 'custom_only'
      ? []
      : BUILTIN_SYNC_PROMPTS.filter((p) => catSet.has(p.category) && typeSet.has(p.prompt_type)).map((p) => ({
          prompt_key: `builtin:${p.id}`,
          prompt_source: 'builtin',
          prompt_id: p.id,
          category: p.category,
          prompt_type: p.prompt_type,
          prompt_payload: p.payload,
        }));

  const allPool = [...customPool, ...builtinPool];
  if (allPool.length === 0) {
    return { candidate: null, resetNotice: false, remainingAiQueue: [] };
  }

  const played = await fetchPlayedPromptKeys(params.roomCode);
  let unplayed = allPool.filter((c) => !played.has(c.prompt_key));
  let resetNotice = false;

  if (unplayed.length === 0) {
    await clearPlayedPromptKeys(
      params.roomCode,
      allPool.map((c) => c.prompt_key)
    );
    unplayed = allPool;
    resetNotice = true;
  }

  const chosen = unplayed[Math.floor(Math.random() * unplayed.length)];
  return { candidate: chosen, resetNotice, remainingAiQueue: [] };
}

export interface SubmitAnswerResult {
  locked: boolean;
  revealed: boolean;
  revealed_at?: string;
  is_matched?: boolean;
  match_score?: number;
  my_answer: SyncAnswerPayload;
  partner_answer?: SyncAnswerPayload | null;
  partner_locked: boolean;
}

export async function submitSyncAnswer(
  roomCode: string,
  roundId: string,
  mySlot: PlayerSlot,
  answerPayload: SyncAnswerPayload
): Promise<SubmitAnswerResult> {
  if (!isSupabaseConfigured) {
    const now = new Date().toISOString();
    const answers = readJson<LocalAnswerRow[]>(lsKeyAnswers(roomCode), []);
    if (!answers.some((a) => a.round_id === roundId && a.player_slot === mySlot)) {
      answers.push({
        id: createUuid(),
        round_id: roundId,
        player_slot: mySlot,
        answer_payload: answerPayload,
        locked_at: now,
      });
      writeJson(lsKeyAnswers(roomCode), answers);
    }

    const otherSlot: PlayerSlot = mySlot === 'host' ? 'guest' : 'host';
    const myA = answers.find((a) => a.round_id === roundId && a.player_slot === mySlot)!;
    const ptA = answers.find((a) => a.round_id === roundId && a.player_slot === otherSlot);
    if (!ptA) {
      return {
        locked: true,
        revealed: false,
        my_answer: myA.answer_payload,
        partner_locked: false,
      };
    }

    const rounds = readJson<any[]>(lsKeyRounds(roomCode), []);
    const rIdx = rounds.findIndex((r) => r.id === roundId);
    if (rIdx === -1) throw new Error('回合不存在');
    const r = rounds[rIdx];
    if (!r.revealed_at) {
      const evalRes = evaluateRoundMatch(r.prompt_type, myA.answer_payload, ptA.answer_payload);
      r.revealed_at = now;
      r.is_matched = evalRes.is_matched;
      r.match_score = evalRes.match_score;
      rounds[rIdx] = r;
      writeJson(lsKeyRounds(roomCode), rounds);

      // 更新本地会话统计
      const sessions = readJson<SyncSession[]>(lsKeySessions(roomCode), []);
      const sIdx = sessions.findIndex((s) => s.id === r.session_id);
      if (sIdx !== -1) {
        const sRounds = rounds.filter((x) => x.session_id === r.session_id && x.revealed_at);
        const total = sRounds.length;
        const matched = sRounds.filter((x) => x.is_matched).length;
        sessions[sIdx] = {
          ...sessions[sIdx],
          total_answered: total,
          matched_count: matched,
          match_rate: total > 0 ? Math.round((matched / total) * 1000) / 10 : 0,
          updated_at: now,
        };
        writeJson(lsKeySessions(roomCode), sessions);
      }
    }

    return {
      locked: true,
      revealed: true,
      revealed_at: r.revealed_at,
      is_matched: r.is_matched,
      match_score: r.match_score,
      my_answer: myA.answer_payload,
      partner_answer: ptA.answer_payload,
      partner_locked: true,
    };
  }

  const { data, error } = await supabase.rpc('submit_sync_answer', {
    p_round_id: roundId,
    p_player_slot: mySlot,
    p_answer_payload: answerPayload,
  });
  if (error) throw error;
  return data as SubmitAnswerResult;
}

export async function voteSyncWordMatch(
  roomCode: string,
  roundId: string,
  mySlot: PlayerSlot
): Promise<{ manual_match_votes: PlayerSlot[]; is_matched: boolean; match_score: number }> {
  if (!isSupabaseConfigured) {
    const rounds = readJson<any[]>(lsKeyRounds(roomCode), []);
    const idx = rounds.findIndex((r) => r.id === roundId);
    if (idx === -1) throw new Error('回合不存在');
    const r = rounds[idx];
    const votes = new Set<PlayerSlot>(r.manual_match_votes || []);
    votes.add(mySlot);
    r.manual_match_votes = Array.from(votes);
    if (votes.has('host') && votes.has('guest')) {
      r.is_matched = true;
      r.match_score = 100;
      const sessions = readJson<SyncSession[]>(lsKeySessions(roomCode), []);
      const sIdx = sessions.findIndex((s) => s.id === r.session_id);
      if (sIdx !== -1) {
        const sRounds = rounds.filter((x) => x.session_id === r.session_id && x.revealed_at);
        const total = sRounds.length;
        const matched = sRounds.filter((x) => x.is_matched).length;
        sessions[sIdx] = {
          ...sessions[sIdx],
          total_answered: total,
          matched_count: matched,
          match_rate: total > 0 ? Math.round((matched / total) * 1000) / 10 : 0,
          updated_at: new Date().toISOString(),
        };
        writeJson(lsKeySessions(roomCode), sessions);
      }
    }
    rounds[idx] = r;
    writeJson(lsKeyRounds(roomCode), rounds);
    return {
      manual_match_votes: r.manual_match_votes,
      is_matched: Boolean(r.is_matched),
      match_score: Number(r.match_score || 0),
    };
  }

  const { data, error } = await supabase.rpc('vote_sync_word_match', {
    p_round_id: roundId,
    p_player_slot: mySlot,
  });
  if (error) throw error;
  return data;
}

export async function markNextReady(
  roomCode: string,
  roundId: string,
  mySlot: PlayerSlot
): Promise<PlayerSlot[]> {
  if (!isSupabaseConfigured) {
    const rounds = readJson<any[]>(lsKeyRounds(roomCode), []);
    const idx = rounds.findIndex((r) => r.id === roundId);
    if (idx === -1) return [mySlot];
    const set = new Set<PlayerSlot>(rounds[idx].next_ready_slots || []);
    set.add(mySlot);
    rounds[idx].next_ready_slots = Array.from(set);
    writeJson(lsKeyRounds(roomCode), rounds);
    return rounds[idx].next_ready_slots;
  }

  const { data: cur } = await supabase
    .from('sync_match_rounds')
    .select('next_ready_slots')
    .eq('id', roundId)
    .eq('room_code', roomCode)
    .single();
  const set = new Set<PlayerSlot>(Array.isArray(cur?.next_ready_slots) ? cur.next_ready_slots : []);
  set.add(mySlot);
  const next = Array.from(set);
  await supabase
    .from('sync_match_rounds')
    .update({ next_ready_slots: next })
    .eq('id', roundId)
    .eq('room_code', roomCode);
  return next;
}

export async function fetchCustomSyncPrompts(roomCode: string): Promise<SyncCustomPrompt[]> {
  if (!roomCode) return [];
  if (!isSupabaseConfigured) {
    return readJson<SyncCustomPrompt[]>(lsKeyCustom(roomCode), []);
  }
  const { data, error } = await supabase
    .from('sync_match_custom_prompts')
    .select('*')
    .eq('room_code', roomCode)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []) as SyncCustomPrompt[];
}

export async function saveCustomSyncPrompt(params: {
  id?: string;
  roomCode: string;
  category: SyncCategory;
  promptType: SyncPromptType;
  payload: SyncPromptPayload;
  createdBy: string;
}): Promise<SyncCustomPrompt> {
  const now = new Date().toISOString();
  const isNew = !params.id;
  const row: SyncCustomPrompt = {
    id: params.id || createUuid(),
    room_code: params.roomCode,
    category: params.category,
    prompt_type: params.promptType,
    payload: params.payload,
    created_by: params.createdBy,
    created_at: now,
    updated_at: now,
  };

  if (!isSupabaseConfigured) {
    const list = readJson<SyncCustomPrompt[]>(lsKeyCustom(params.roomCode), []);
    if (isNew) {
      writeJson(lsKeyCustom(params.roomCode), [row, ...list]);
    } else {
      const idx = list.findIndex((x) => x.id === row.id);
      if (idx !== -1) {
        row.created_at = list[idx].created_at;
        list[idx] = row;
      } else list.unshift(row);
      writeJson(lsKeyCustom(params.roomCode), list);
    }
    return row;
  }

  if (isNew) {
    const { data, error } = await supabase
      .from('sync_match_custom_prompts')
      .insert(row)
      .select('*')
      .single();
    if (error) throw error;
    return data as SyncCustomPrompt;
  }

  const { data, error } = await supabase
    .from('sync_match_custom_prompts')
    .update({
      category: row.category,
      prompt_type: row.prompt_type,
      payload: row.payload,
      updated_at: now,
    })
    .eq('id', row.id)
    .eq('room_code', params.roomCode)
    .select('*')
    .single();
  if (error) throw error;
  return data as SyncCustomPrompt;
}

export async function deleteCustomSyncPrompt(roomCode: string, promptId: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const list = readJson<SyncCustomPrompt[]>(lsKeyCustom(roomCode), []);
    writeJson(lsKeyCustom(roomCode), list.filter((x) => x.id !== promptId));
    return;
  }
  const { error } = await supabase
    .from('sync_match_custom_prompts')
    .delete()
    .eq('id', promptId)
    .eq('room_code', roomCode);
  if (error) throw error;
}

/**
 * 发布极简「默契同频」战报动态到情侣空间（动态流只展示最简概览，完整详情存入 meta.report_snapshot）
 */
export async function publishSyncMatchReportPost(params: {
  session: SyncSession;
  snapshot: SyncReportSnapshot;
  authorId: string;
  authorNickname: string;
  broadcastFn?: (event: string, payload?: any) => void;
}): Promise<CouplePost> {
  const { session, snapshot, authorId, authorNickname, broadcastFn } = params;
  const newId = createUuid();
  const content = `💫 默契同频战报｜共 ${snapshot.total_answered} 题 · 默契率 ${snapshot.match_rate}%`;
  const meta = {
    kind: 'sync_match_report',
    session_id: session.id,
    total_answered: snapshot.total_answered,
    matched_count: snapshot.matched_count,
    match_rate: snapshot.match_rate,
    report_snapshot: snapshot,
  };

  const post: CouplePost = {
    id: newId,
    pair_code: session.room_code,
    author_id: authorId,
    author_nickname: authorNickname,
    content,
    image_url: null,
    mood: '💫',
    parent_id: null,
    post_type: 'sync_match_report',
    meta,
    created_at: new Date().toISOString(),
  };

  if (broadcastFn) {
    try {
      broadcastFn('MOMENTS:NEW_POST', post);
    } catch {}
  }

  if (!isSupabaseConfigured) {
    const prevPosts = readJson<CouplePost[]>(lsKeyMockPosts(session.room_code), []);
    writeJson(lsKeyMockPosts(session.room_code), [post, ...prevPosts]);
    const sessions = readJson<SyncSession[]>(lsKeySessions(session.room_code), []);
    const idx = sessions.findIndex((s) => s.id === session.id);
    if (idx !== -1) {
      sessions[idx].moment_post_id = newId;
      writeJson(lsKeySessions(session.room_code), sessions);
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
    mood: '💫',
    parent_id: null,
    post_type: 'sync_match_report',
    meta,
  });
  if (error) throw error;

  await supabase
    .from('sync_match_sessions')
    .update({ moment_post_id: newId, updated_at: new Date().toISOString() })
    .eq('id', session.id)
    .eq('room_code', session.room_code);

  return post;
}
