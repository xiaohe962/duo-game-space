'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createUuid, isMissingSchemaError, isSupabaseConfigured, supabase } from '@/lib/supabase/client';
import { turtleAI } from '@/lib/ai/turtleWorker';
import { turtleAction } from '@/lib/turtleSoup/storage';
import {
  generateTurtleSoupHint,
  generateTurtleSoupRecap,
  judgeTurtleSoupGuessBottom,
  judgeTurtleSoupQuestion,
} from '@/lib/ai/turtleSoupAI';
import {
  appendTurtleSoupMessage,
  createTurtleSoupSession,
  deleteCustomTurtleSoupPuzzle,
  fetchCustomTurtleSoupPuzzles,
  fetchLatestTurtleSoupSession,
  patchTurtleSoupSession,
  publishTurtleSoupResultPost,
  saveCustomTurtleSoupPuzzle,
  updateTurtleSoupMessageVerdict,
} from '@/lib/turtleSoup/storage';
import {
  MAX_HINTS,
  VERDICT_META,
  type PlayerSlot,
  type TurtleSoupCustomPuzzle,
  type TurtleSoupKeyPoint,
  type TurtleSoupMessage,
  type TurtleSoupMode,
  type TurtleSoupSession,
  type TurtleSoupSnapshot,
  type TurtleSoupSource,
  type TurtleSoupType,
  type TurtleSoupVerdict,
} from '@/lib/turtleSoup/types';

interface UseTurtleSoupOptions {
  roomCode: string | null;
  accountId?: string;
  mySlot: PlayerSlot;
  myUserId: string;
  myNickname: string;
  partnerNickname: string;
  reconnectTick: number;
  sendBroadcast: (event: string, payload?: any) => void;
  onBroadcast: (event: string, handler: (payload: any) => void) => () => void;
}

export interface RetryableAction {
  type: 'question' | 'guess_bottom' | 'hint';
  content?: string;
  messageId?: string;
  error: string;
}

export function useTurtleSoup({
  roomCode,
  accountId,
  mySlot,
  myUserId,
  myNickname,
  partnerNickname,
  reconnectTick,
  sendBroadcast,
  onBroadcast,
}: UseTurtleSoupOptions) {
  const [session, setSession] = useState<TurtleSoupSession | null>(null);
  const [messages, setMessages] = useState<TurtleSoupMessage[]>([]);
  const [customPuzzles, setCustomPuzzles] = useState<TurtleSoupCustomPuzzle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aiThinking, setAiThinking] = useState(false);
  const [partnerThinking, setPartnerThinking] = useState(false);
  const [retryable, setRetryable] = useState<RetryableAction | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [publishingMoment, setPublishingMoment] = useState(false);

  const sessionRef = useRef<TurtleSoupSession | null>(null);
  sessionRef.current = session;
  const messagesRef = useRef<TurtleSoupMessage[]>([]);
  messagesRef.current = messages;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentRoom = useRef(roomCode);
  currentRoom.current = roomCode;
  const lastSession = useRef<string | undefined>(undefined);
  const controller = useRef<AbortController | null>(null);
  const setup = useRef(false);
  const [resumable, setResumable] = useState<{ id: string; mode: TurtleSoupMode }[]>([]);
  const seq = useRef(0);
  const customSeq = useRef(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const loadCustom = useCallback(async () => {
    const id = ++customSeq.current;
    if (!roomCode) return;
    try {
      const rows = await fetchCustomTurtleSoupPuzzles(roomCode);
      if (id === customSeq.current) setCustomPuzzles(rows);
    } catch { showToast('自定义题库加载失败，请刷新重试'); }
  }, [roomCode, showToast]);

  const loadAll = useCallback(async (silent = false, prefer = lastSession.current) => {
    const id = ++seq.current;
    if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
    if (!roomCode) { setLoading(false); return; }
    if (setup.current) {
      if (isSupabaseConfigured) {
        const { data, error } = await supabase.from('turtle_soup_sessions')
          .select('id,mode').eq('room_code', roomCode).eq('status','playing')
          .is('archived_at',null).order('created_at',{ascending:false}).limit(2);
        if (id === seq.current && setup.current) {
          if (error) showToast('暂时无法读取可继续的对局，请稍后重试');
          else setResumable(data ?? []);
        }
      }
      if (id === seq.current) setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const next = await fetchLatestTurtleSoupSession(roomCode, accountId || myUserId, prefer);
      if (id !== seq.current || currentRoom.current !== roomCode || setup.current) return;
      if (next.session?.id !== sessionRef.current?.id) setRetryable(null);
      lastSession.current = next.session?.id;
      setSession(next.session);
      setMessages(next.messages);
      setError(null);
    } catch (e: any) {
      if (id === seq.current) setError(isMissingSchemaError(e) ? '请先完成海龟汤 v12、v17 数据库迁移' : e.message || '同步失败，请重试');
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [roomCode, accountId, myUserId, showToast]);

  useEffect(() => {
    setup.current = false;
    lastSession.current = undefined;
    setResumable([]);
    setSession(null); setMessages([]); setCustomPuzzles([]); setRetryable(null);
    return () => { ++seq.current; ++customSeq.current; controller.current?.abort(); };
  }, [roomCode, accountId]);
  useEffect(() => { void loadAll(); void loadCustom(); }, [loadAll, loadCustom, reconnectTick]);

  // 服务端短租约是唯一的思考锁，关页或丢广播不会永久锁住另一端。
  useEffect(() => {
    const remaining = Date.parse(session?.ai_busy_until || '') - Date.now();
    setPartnerThinking(remaining > 0);
    if (remaining > 0) {
      const timer = setTimeout(() => {
        setPartnerThinking(false);
        void loadAll(true);
      }, Math.min(remaining + 500, 76000));
      return () => clearTimeout(timer);
    }
  }, [session?.ai_busy_until, session?.id, loadAll]);

  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured) return;
    const schedule = () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => void loadAll(true),180);
    };
    const off = onBroadcast('TURTLE:SYNC', p => {
      if (p?.roomCode !== roomCode) return;
      if (p.custom) void loadCustom();
      else schedule();
    });
    const filter = `room_code=eq.${roomCode}`;
    const channel = supabase.channel('turtle_' + createUuid())
      .on('postgres_changes', {event:'*',schema:'public',table:'turtle_soup_sessions',filter}, schedule)
      .on('postgres_changes', {event:'*',schema:'public',table:'turtle_soup_custom_puzzles',filter}, () => void loadCustom())
      .subscribe();
    return () => {
      off();
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      void supabase.removeChannel(channel);
    };
  }, [roomCode, loadAll, loadCustom, onBroadcast]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const broadcastLock = useCallback(
    (sessionId: string, locked: boolean) => {
      if (!roomCode) return;
      sendBroadcast('TURTLE:LOCK', { roomCode, sessionId, slot: mySlot, locked });
    },
    [roomCode, mySlot, sendBroadcast]
  );

  const notifySync = useCallback(() => {
    if (!roomCode) return;
    sendBroadcast('TURTLE:SYNC', { roomCode });
  }, [roomCode, sendBroadcast]);

  const otherSlot: PlayerSlot = mySlot === 'host' ? 'guest' : 'host';

  const startNewSession = useCallback(
    async (params: {
      mode: TurtleSoupMode;
      hostSlot: PlayerSlot | null;
      puzzleSource: TurtleSoupSource;
      puzzleId: string | null;
      soupType: TurtleSoupType;
      snapshot?: TurtleSoupSnapshot;
      difficulty: 1 | 2 | 3;
    }) => {
      if (!roomCode || controller.current) return;
      const task = new AbortController();
      controller.current = task;
      try {
      setRetryable(null);
      const currentTurnSlot: PlayerSlot | null =
        params.mode === 'coop_ai' ? mySlot : null;

      const created = await createTurtleSoupSession({
        roomCode,
        createdBy: accountId || myUserId,
        previousSessionId: lastSession.current,
        difficulty: params.difficulty,
        signal: task.signal,
        mode: params.mode,
        hostSlot: params.mode === 'human_host' ? params.hostSlot : null,
        currentTurnSlot,
        puzzleSource: params.puzzleSource,
        puzzleId: params.puzzleId,
        soupType: params.soupType,
        snapshot: params.snapshot,
      });

      if (task.signal.aborted) return;
      setup.current = false;
      lastSession.current = created.id;
      setSession(created);
      setMessages([]);
      notifySync();
      if (isSupabaseConfigured) await loadAll(true, created.id);
      showToast('新对局已开始');
      } finally { if (controller.current === task) controller.current = null; }
    },
    [roomCode, mySlot, myUserId, accountId, notifySync, showToast, loadAll]
  );

  const leaveToSetup = useCallback(() => {
    if (controller.current) { showToast('请等待裁判完成'); return; }
    if (sessionRef.current?.status === 'playing' && !window.confirm('返回开局设置？再次开启同类对局会将本局归档。')) return;
    setup.current = true; ++seq.current;
    setResumable([]);
    void loadAll(true);
    setPartnerThinking(false);
    setSession(null);
    setMessages([]);
    setRetryable(null);
  }, [showToast, loadAll]);

  // 普通提问（coop_ai / solo_ai / human_host）
  const submitQuestion = useCallback(
    async (rawText: string, existingMsgId?: string) => {
      const cur = sessionRef.current;
      if (!cur || !roomCode || cur.status !== 'playing') return;
      const text = rawText.trim();
      if (!text) return;

      if (cur.mode === 'coop_ai' && cur.current_turn_slot !== mySlot) {
        showToast('请等待对方先提问');
        return;
      }

      setRetryable(null);

      // 人工主持模式：只写入玩家问题，等待真人主持人判定
      if (cur.mode === 'human_host') {
        const msg = await appendTurtleSoupMessage({
          sessionId: cur.id,
          roomCode,
          role: 'player',
          senderSlot: mySlot,
          senderName: myNickname,
          msgType: 'question',
          content: text,
        });
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        notifySync();
        return;
      }

      // AI 裁判模式（coop_ai / solo_ai）
      setAiThinking(true);
      broadcastLock(cur.id, true);
      let msgId = existingMsgId;

      try {
        if (!msgId) {
          const inserted = await appendTurtleSoupMessage({
            sessionId: cur.id,
            roomCode,
            role: 'player',
            senderSlot: mySlot,
            senderName: myNickname,
            msgType: 'question',
            content: text,
          });
          msgId = inserted.id;
          setMessages((prev) => (prev.some((m) => m.id === inserted.id) ? prev : [...prev, inserted]));
        }

        const res = await judgeTurtleSoupQuestion({
          snapshot: cur.puzzle_snapshot,
          soupType: cur.soup_type,
          matchedPointIds: cur.matched_point_ids,
          history: messagesRef.current,
          question: text,
          pairCode: roomCode || undefined,
        });

        const updatedMsg = await updateTurtleSoupMessageVerdict(roomCode, msgId, res.verdict);
        setMessages((prev) => prev.map((m) => (m.id === updatedMsg.id ? updatedMsg : m)));

        const nextTurn: PlayerSlot | null =
          cur.mode === 'coop_ai' ? otherSlot : cur.current_turn_slot;

        const patchedSession = await patchTurtleSoupSession(roomCode, cur.id, {
          matched_point_ids: res.matched_point_ids,
          current_turn_slot: nextTurn,
        });
        setSession(patchedSession);
        notifySync();
      } catch (err: any) {
        setRetryable({
          type: 'question',
          content: text,
          messageId: msgId,
          error: err?.message || 'AI 裁判判定失败，请点击重试',
        });
      } finally {
        setAiThinking(false);
        broadcastLock(cur.id, false);
      }
    },
    [roomCode, mySlot, otherSlot, myNickname, broadcastLock, notifySync, showToast]
  );

  // 提交猜汤底
  const submitGuessBottom = useCallback(
    async (rawGuess: string, existingMsgId?: string) => {
      const cur = sessionRef.current;
      if (!cur || !roomCode || cur.status !== 'playing') return;
      const guess = rawGuess.trim();
      if (!guess) return;

      if (cur.mode === 'coop_ai' && cur.current_turn_slot !== mySlot) {
        showToast('请等待对方回合结束');
        return;
      }

      setRetryable(null);

      // 人工主持模式
      if (cur.mode === 'human_host') {
        const msg = await appendTurtleSoupMessage({
          sessionId: cur.id,
          roomCode,
          role: 'player',
          senderSlot: mySlot,
          senderName: myNickname,
          msgType: 'guess_bottom',
          content: guess,
        });
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        notifySync();
        showToast('已提交猜测，等待主持人判定');
        return;
      }

      setAiThinking(true);
      broadcastLock(cur.id, true);
      let msgId = existingMsgId;

      try {
        if (!msgId) {
          const inserted = await appendTurtleSoupMessage({
            sessionId: cur.id,
            roomCode,
            role: 'player',
            senderSlot: mySlot,
            senderName: myNickname,
            msgType: 'guess_bottom',
            content: guess,
          });
          msgId = inserted.id;
          setMessages((prev) => (prev.some((m) => m.id === inserted.id) ? prev : [...prev, inserted]));
        }

        const res = await judgeTurtleSoupGuessBottom({
          snapshot: cur.puzzle_snapshot,
          soupType: cur.soup_type,
          matchedPointIds: cur.matched_point_ids,
          history: messagesRef.current,
          guess,
          pairCode: roomCode || undefined,
        });

        const updatedMsg = await updateTurtleSoupMessageVerdict(
          roomCode,
          msgId,
          res.passed ? 'SOLVED' : 'NOT_YET'
        );
        setMessages((prev) => prev.map((m) => (m.id === updatedMsg.id ? updatedMsg : m)));

        if (res.passed) {
          let recap = res.recap;
          if (!recap) {
            recap = await generateTurtleSoupRecap({
              snapshot: cur.puzzle_snapshot,
              soupType: cur.soup_type,
              history: messagesRef.current,
              pairCode: roomCode || undefined,
            });
          }
          const patched = await patchTurtleSoupSession(roomCode, cur.id, {
            status: 'solved',
            matched_point_ids: res.matched_point_ids,
            ai_recap: recap,
            ended_at: new Date().toISOString(),
          });
          setSession(patched);
          showToast('恭喜！成功还原汤底');
        } else {
          const nudgeMsg = await appendTurtleSoupMessage({
            sessionId: cur.id,
            roomCode,
            role: 'ai',
            senderSlot: null,
            senderName: 'AI 裁判',
            msgType: 'system',
            content: res.missing_nudge,
          });
          setMessages((prev) => [...prev, nudgeMsg]);
          const patched = await patchTurtleSoupSession(roomCode, cur.id, {
            matched_point_ids: res.matched_point_ids,
          });
          setSession(patched);
        }
        notifySync();
      } catch (err: any) {
        setRetryable({
          type: 'guess_bottom',
          content: guess,
          messageId: msgId,
          error: err?.message || 'AI 判定猜汤底失败，请重试',
        });
      } finally {
        setAiThinking(false);
        broadcastLock(cur.id, false);
      }
    },
    [roomCode, mySlot, myNickname, broadcastLock, notifySync, showToast]
  );

  // 请求 AI 提示（不剧透模糊方向，共享上限 3 次，不强制切回合）
  const requestAIHint = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur || !roomCode || cur.status !== 'playing') return;
    if (cur.hint_count >= MAX_HINTS) {
      showToast('本局 3 次 AI 提示已用完');
      return;
    }

    setRetryable(null);
    setAiThinking(true);
    broadcastLock(cur.id, true);
    try {
      const hint = await generateTurtleSoupHint({
        snapshot: cur.puzzle_snapshot,
        soupType: cur.soup_type,
        matchedPointIds: cur.matched_point_ids,
        history: messagesRef.current,
        pairCode: roomCode || undefined,
      });

      const hintMsg = await appendTurtleSoupMessage({
        sessionId: cur.id,
        roomCode,
        role: 'ai',
        senderSlot: null,
        senderName: 'AI 提示',
        msgType: 'hint',
        content: hint,
      });
      setMessages((prev) => [...prev, hintMsg]);

      const patched = await patchTurtleSoupSession(roomCode, cur.id, {
        hint_count: cur.hint_count + 1,
      });
      setSession(patched);
      notifySync();
    } catch (err: any) {
      setRetryable({
        type: 'hint',
        error: err?.message || '获取提示失败，请重试',
      });
    } finally {
      setAiThinking(false);
      broadcastLock(cur.id, false);
    }
  }, [roomCode, broadcastLock, notifySync, showToast]);

  // 跳过回合（仅 coop_ai 当前回合方）
  const skipTurn = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur || !roomCode || cur.mode !== 'coop_ai' || cur.status !== 'playing') return;
    if (cur.current_turn_slot !== mySlot) return;

    const sysMsg = await appendTurtleSoupMessage({
      sessionId: cur.id,
      roomCode,
      role: 'system',
      senderSlot: mySlot,
      senderName: '系统',
      msgType: 'skip_turn',
      content: `${myNickname} 跳过了本轮，轮到 ${partnerNickname} 先问`,
    });
    setMessages((prev) => [...prev, sysMsg]);

    const patched = await patchTurtleSoupSession(roomCode, cur.id, {
      current_turn_slot: otherSlot,
    });
    setSession(patched);
    notifySync();
  }, [roomCode, mySlot, otherSlot, myNickname, partnerNickname, notifySync]);

  // 看汤底投票（coop_ai 需双方确认；solo_ai 直接确认后揭晓）
  const toggleRevealVote = useCallback(
    async (forceSoloReveal = false) => {
      const cur = sessionRef.current;
      if (!cur || !roomCode || cur.status !== 'playing') return;

      if (cur.mode === 'solo_ai' && forceSoloReveal) {
        const patched = await patchTurtleSoupSession(roomCode, cur.id, {
          status: 'revealed',
          ended_at: new Date().toISOString(),
        });
        setSession(patched);
        notifySync();
        return;
      }

      if (cur.mode === 'coop_ai') {
        const votes = new Set<PlayerSlot>(cur.reveal_votes || []);
        if (votes.has(mySlot)) {
          votes.delete(mySlot);
        } else {
          votes.add(mySlot);
        }
        const nextVotes = Array.from(votes);
        const bothAgreed = nextVotes.includes('host') && nextVotes.includes('guest');
        const patched = await patchTurtleSoupSession(roomCode, cur.id, {
          reveal_votes: nextVotes,
          ...(bothAgreed
            ? { status: 'revealed' as const, ended_at: new Date().toISOString() }
            : {}),
        });
        setSession(patched);
        notifySync();
        if (bothAgreed) {
          showToast('双方已同意，汤底已揭晓');
        }
      }
    },
    [roomCode, mySlot, notifySync, showToast]
  );

  // 人工主持：回复侦探提问
  const hostAnswerQuestion = useCallback(
    async (messageId: string, verdict: TurtleSoupVerdict, optionalNote?: string) => {
      const cur = sessionRef.current;
      if (!cur || !roomCode || cur.mode !== 'human_host' || cur.host_slot !== mySlot) return;

      const updatedMsg = await updateTurtleSoupMessageVerdict(roomCode, messageId, verdict);
      setMessages((prev) => prev.map((m) => (m.id === updatedMsg.id ? updatedMsg : m)));

      const cleanNote = (optionalNote || '').trim();
      if (cleanNote) {
        const noteMsg = await appendTurtleSoupMessage({
          sessionId: cur.id,
          roomCode,
          role: 'host',
          senderSlot: mySlot,
          senderName: `${myNickname}（主持）`,
          msgType: 'hint',
          content: cleanNote,
        });
        setMessages((prev) => [...prev, noteMsg]);
      }

      notifySync();
      showToast(`已判定：${VERDICT_META[verdict].label}`);
    },
    [roomCode, mySlot, myNickname, notifySync, showToast]
  );

  // 人工主持：手动勾选/取消核心真相点进度
  const hostToggleKeyPoint = useCallback(
    async (pointId: number) => {
      const cur = sessionRef.current;
      if (!cur || !roomCode || cur.mode !== 'human_host' || cur.host_slot !== mySlot) return;

      const set = new Set<number>(cur.matched_point_ids);
      if (set.has(pointId)) set.delete(pointId);
      else set.add(pointId);
      const nextIds = Array.from(set).sort((a, b) => a - b);

      const patched = await patchTurtleSoupSession(roomCode, cur.id, {
        matched_point_ids: nextIds,
      });
      setSession(patched);
      notifySync();
    },
    [roomCode, mySlot, notifySync]
  );

  // 人工主持：结算（判定还原成功 / 揭晓汤底）
  const hostSettleSession = useCallback(
    async (nextStatus: 'solved' | 'revealed') => {
      const cur = sessionRef.current;
      if (!cur || !roomCode || cur.mode !== 'human_host' || cur.host_slot !== mySlot) return;

      const patch: Parameters<typeof patchTurtleSoupSession>[2] = {
        status: nextStatus,
        ended_at: new Date().toISOString(),
        ...(nextStatus === 'solved'
          ? { matched_point_ids: cur.puzzle_snapshot.key_points.map((kp) => kp.id) }
          : {}),
      };
      const patched = await patchTurtleSoupSession(roomCode, cur.id, patch);
      setSession(patched);
      notifySync();
      showToast(nextStatus === 'solved' ? '已判定还原成功' : '已揭晓汤底');
    },
    [roomCode, mySlot, notifySync, showToast]
  );

  // 钉选 / 取消钉选线索板消息
  const togglePinMessage = useCallback(
    async (messageId: string) => {
      const cur = sessionRef.current;
      if (!cur || !roomCode) return;
      const set = new Set(cur.pinned_message_ids);
      if (set.has(messageId)) set.delete(messageId);
      else set.add(messageId);
      const nextPinned = Array.from(set);
      setSession({ ...cur, pinned_message_ids: nextPinned });
      const patched = await patchTurtleSoupSession(roomCode, cur.id, {
        pinned_message_ids: nextPinned,
      });
      setSession(patched);
      notifySync();
    },
    [roomCode, notifySync]
  );

  // 结算发布纯结果动态到情侣空间（防重复提交）
  const publishToMoments = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur || cur.moment_post_id || publishingMoment) return;
    setPublishingMoment(true);
    try {
      const questionCount = messagesRef.current.filter((m) => m.msg_type === 'question').length;
      const post = await publishTurtleSoupResultPost({
        session: cur,
        questionCount,
        authorId: myUserId,
        authorNickname: myNickname,
        broadcastFn: sendBroadcast,
      });
      setSession((prev) => (prev ? { ...prev, moment_post_id: post.id } : prev));
      showToast('已发布纯结果动态到动态空间');
    } catch (err: any) {
      showToast(err?.message || '发布动态失败');
    } finally {
      setPublishingMoment(false);
    }
  }, [myUserId, myNickname, publishingMoment, sendBroadcast, showToast]);

  const handleSaveCustomPuzzle = useCallback(
    async (params: {
      id?: string;
      soupType: TurtleSoupType;
      title: string;
      surface: string;
      bottom: string;
      keyPoints: TurtleSoupKeyPoint[];
    }) => {
      if (!roomCode) return;
      const saved = await saveCustomTurtleSoupPuzzle({
        ...params,
        roomCode,
        createdBy: myNickname,
      });
      setCustomPuzzles((prev) => {
        const exists = prev.some((p) => p.id === saved.id);
        return exists ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...prev];
      });
      sendBroadcast('TURTLE:SYNC', { roomCode, custom: true });
      showToast(params.id ? '已更新自定义题目' : '已保存自定义题目');
    },
    [roomCode, myNickname, sendBroadcast, showToast]
  );

  const handleDeleteCustomPuzzle = useCallback(
    async (puzzleId: string) => {
      if (!roomCode) return;
      await deleteCustomTurtleSoupPuzzle(roomCode, puzzleId);
      setCustomPuzzles((prev) => prev.filter((p) => p.id !== puzzleId));
      sendBroadcast('TURTLE:SYNC', { roomCode, custom: true });
      showToast('已删除自定义题目');
    },
    [roomCode, sendBroadcast, showToast]
  );

  const runOnline = async (action: string, data: object = {}) => {
    const cur = sessionRef.current;
    if (!cur || !roomCode || controller.current) throw new Error('操作进行中，请稍后再试');
    const task = new AbortController();
    controller.current = task;
    try {
      const updated = await turtleAction(cur.id, action, data);
      if (task.signal.aborted || lastSession.current !== cur.id) return;
      setSession(updated);
      notifySync();
      await loadAll(true);
    } finally { if (controller.current === task) controller.current = null; }
  };
  const manual = async (action: string, data: object = {}) => {
    try { await runOnline(action,data); }
    catch (e: any) { showToast(e?.message || '操作未完成，请重试'); void loadAll(true); }
  };
  const judge = async (type: RetryableAction['type'], content = '', requestId = createUuid()) => {
    const cur = sessionRef.current;
    if (!roomCode || !cur || controller.current) throw new Error('操作进行中，请稍后再试');
    setRetryable(null);
    if (cur.mode === 'human_host') {
      try { await runOnline(type, {id: requestId, content}); }
      catch (e: any) { setRetryable({type, content, messageId: requestId, error: e?.message || '提交失败'}); }
      return;
    }
    const task = new AbortController();
    controller.current = task;
    setAiThinking(true);
    try {
      await turtleAI(roomCode,type === 'guess_bottom' ? 'guess' : type, {
        sessionId: cur.id, requestId,
        question: type === 'question' ? content : undefined, guess: type === 'guess_bottom' ? content : undefined,
      }, task.signal);
      if (!task.signal.aborted) notifySync();
    } catch (e: any) {
      if (!task.signal.aborted && lastSession.current === cur.id)
        setRetryable({ type, content, messageId: requestId, error: e?.message || '判定失败，请重试' });
    } finally {
      if (controller.current === task) {
        controller.current = null;
        setAiThinking(false);
        if (!task.signal.aborted) await loadAll(true);
      }
    }
  };
  const online = isSupabaseConfigured;
  return {
    session,
    messages,
    customPuzzles,
    loading,
    error,
    aiThinking,
    partnerThinking,
    retryable,
    clearRetryable: () => setRetryable(null),
    toast,
    publishingMoment,
    refresh: () => loadAll(false),
    resumable,
    resume: (id: string) => {
      if (controller.current) return;
      setup.current = false;
      lastSession.current = id;
      void loadAll(false, id);
    },
    startNewSession,
    leaveToSetup,
    submitQuestion: online ? (s: string, id?: string) => judge('question',s,id) : submitQuestion,
    submitGuessBottom: online ? (s: string, id?: string) => judge('guess_bottom',s,id) : submitGuessBottom,
    requestAIHint: online ? (id?: string) => judge('hint','',id) : requestAIHint,
    skipTurn: online ? () => manual('skip') : skipTurn,
    toggleRevealVote: online ? (force?: boolean) => manual('reveal',{enabled:force || !session?.reveal_votes.includes(mySlot)}) : toggleRevealVote,
    hostAnswerQuestion: online ? (id: string, verdict: TurtleSoupVerdict, content?: string) => runOnline('judge',{id,verdict,content}) : hostAnswerQuestion,
    hostToggleKeyPoint: online ? (point: number) => manual('point',{point,enabled:!session?.matched_point_ids.includes(point)}) : hostToggleKeyPoint,
    hostSettleSession: online ? (action: 'solved'|'revealed') => manual(action) : hostSettleSession,
    togglePinMessage: online ? (id: string) => manual('pin',{id,enabled:!session?.pinned_message_ids.includes(id)}) : togglePinMessage,
    publishToMoments,
    handleSaveCustomPuzzle,
    handleDeleteCustomPuzzle,
  };
}
