'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isMissingSchemaError, isSupabaseConfigured, supabase } from '@/lib/supabase/client';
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
  const inFlightRef = useRef(false);
  const pendingReloadRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (refetchTimerRef.current) {
        clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
      if (!roomCode) {
        setSession(null);
        setMessages([]);
        setCustomPuzzles([]);
        setLoading(false);
        return;
      }
      if (inFlightRef.current) {
        pendingReloadRef.current = true;
        return;
      }
      inFlightRef.current = true;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [{ session: s, messages: m }, custom] = await Promise.all([
          fetchLatestTurtleSoupSession(roomCode, myUserId),
          fetchCustomTurtleSoupPuzzles(roomCode),
        ]);
        setSession(s);
        setMessages(m);
        setCustomPuzzles(custom);
      } catch (err: any) {
        const raw = err?.message || '加载海龟汤数据失败';
        if (isMissingSchemaError(err)) {
          setError('尚未初始化海龟汤数据表，请在 Supabase SQL Editor 中执行 supabase/migration_v12_turtle_soup.sql。');
        } else {
          setError(raw);
        }
      } finally {
        inFlightRef.current = false;
        if (!silent) setLoading(false);
        if (pendingReloadRef.current) {
          pendingReloadRef.current = false;
          refetchTimerRef.current = setTimeout(() => {
            refetchTimerRef.current = null;
            void loadAll(true);
          }, 260);
        }
      }
    },
    [roomCode, myUserId]
  );

  useEffect(() => {
    loadAll(false);
  }, [loadAll, reconnectTick]);

  // 订阅 AI 思考锁广播（双人合作模式防并发提交）
  useEffect(() => {
    const offLock = onBroadcast('TURTLE:LOCK', (payload: any) => {
      if (!payload || payload.roomCode !== roomCode) return;
      if (payload.slot === mySlot) return;
      if (sessionRef.current && payload.sessionId !== sessionRef.current.id) return;
      setPartnerThinking(Boolean(payload.locked));
    });
    const offSync = onBroadcast('TURTLE:SYNC', (payload: any) => {
      if (!payload || payload.roomCode !== roomCode) return;
      loadAll(true);
    });
    return () => {
      offLock();
      offSync();
    };
  }, [roomCode, mySlot, onBroadcast, loadAll]);

  // 订阅 Supabase Realtime postgres_changes（卸载时完整清理）
  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured) return;

    const scheduleRefetch = () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => loadAll(true), 160);
    };

    const channelName = `turtle_soup_${roomCode}_${Math.random().toString(36).slice(2, 8)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'turtle_soup_sessions', filter: `room_code=eq.${roomCode}` },
        scheduleRefetch
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'turtle_soup_messages', filter: `room_code=eq.${roomCode}` },
        scheduleRefetch
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'turtle_soup_custom_puzzles', filter: `room_code=eq.${roomCode}` },
        scheduleRefetch
      )
      .subscribe();

    return () => {
      if (refetchTimerRef.current) {
        clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [roomCode, loadAll]);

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
      snapshot: TurtleSoupSnapshot;
    }) => {
      if (!roomCode) return;
      setRetryable(null);
      const currentTurnSlot: PlayerSlot | null =
        params.mode === 'coop_ai' ? mySlot : null;

      const created = await createTurtleSoupSession({
        roomCode,
        createdBy: myUserId,
        mode: params.mode,
        hostSlot: params.mode === 'human_host' ? params.hostSlot : null,
        currentTurnSlot,
        puzzleSource: params.puzzleSource,
        puzzleId: params.puzzleId,
        soupType: params.soupType,
        snapshot: params.snapshot,
      });

      setSession(created);
      setMessages([]);
      notifySync();
      showToast('新对局已开始');
    },
    [roomCode, mySlot, myUserId, notifySync, showToast]
  );

  const leaveToSetup = useCallback(() => {
    setSession(null);
    setMessages([]);
    setRetryable(null);
  }, []);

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
      notifySync();
      showToast(params.id ? '已更新自定义题目' : '已保存自定义题目');
    },
    [roomCode, myNickname, notifySync, showToast]
  );

  const handleDeleteCustomPuzzle = useCallback(
    async (puzzleId: string) => {
      if (!roomCode) return;
      await deleteCustomTurtleSoupPuzzle(roomCode, puzzleId);
      setCustomPuzzles((prev) => prev.filter((p) => p.id !== puzzleId));
      notifySync();
      showToast('已删除自定义题目');
    },
    [roomCode, notifySync, showToast]
  );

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
    startNewSession,
    leaveToSetup,
    submitQuestion,
    submitGuessBottom,
    requestAIHint,
    skipTurn,
    toggleRevealVote,
    hostAnswerQuestion,
    hostToggleKeyPoint,
    hostSettleSession,
    togglePinMessage,
    publishToMoments,
    handleSaveCustomPuzzle,
    handleDeleteCustomPuzzle,
  };
}
