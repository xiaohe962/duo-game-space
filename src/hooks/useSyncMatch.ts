'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isMissingSchemaError, isSupabaseConfigured, supabase } from '@/lib/supabase/client';
import {
  syncUpdate,
  addCustomSyncPrompts,
  appendSyncRound,
  createSyncSession,
  deleteCustomSyncPrompt,
  fetchActiveOrLatestSyncSession,
  fetchCustomSyncPrompts,
  fetchSyncSessionState,
  finishSyncSession,
  markNextReady,
  pickNextCandidate,
  publishSyncMatchReportPost,
  saveCustomSyncPrompt,
  submitSyncAnswer,
  voteSyncWordMatch,
  type DrawPromptCandidate,
} from '@/lib/syncMatch/storage';
import {
  buildReportSnapshot,
  type PlayerSlot,
  type SyncAnswerPayload,
  type SyncCategory,
  type SyncCustomPrompt,
  type SyncPromptPayload,
  type SyncPromptType,
  type SyncRevealMode,
  type SyncRoundState,
  type SyncSession,
} from '@/lib/syncMatch/types';

interface UseSyncMatchOptions {
  roomCode: string | null;
  mySlot: PlayerSlot;
  myUserId: string;
  myNickname: string;
  partnerOnline: boolean;
  reconnectTick: number;
  sendBroadcast: (event: string, payload?: any) => void;
  onBroadcast: (event: string, handler: (payload: any) => void) => () => void;
}

const REVEAL_MODE_KEY = 'duo_sync_reveal_mode_v1';

export function useSyncMatch({
  roomCode,
  mySlot,
  myUserId,
  myNickname,
  partnerOnline,
  reconnectTick,
  sendBroadcast,
  onBroadcast,
}: UseSyncMatchOptions) {
  const [session, setSession] = useState<SyncSession | null>(null);
  const [rounds, setRounds] = useState<SyncRoundState[]>([]);
  const [customPrompts, setCustomPrompts] = useState<SyncCustomPrompt[]>([]);
  const [activeRoundIdx, setActiveRoundIdx] = useState<number>(0);
  const [sourceMode, setSourceMode] = useState<'mixed' | 'custom_only'>('mixed');
  const [aiQueue, setAiQueue] = useState<DrawPromptCandidate[]>([]);
  const [revealMode, setRevealModeState] = useState<SyncRevealMode>('ritual');
  const [countdownRoundId, setCountdownRoundId] = useState<string | null>(null);
  const [countdownNum, setCountdownNum] = useState<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [publishingMoment, setPublishingMoment] = useState(false);
  const [showSetupView, setShowSetupView] = useState(true);

  const currentRoom = useRef(roomCode);
  currentRoom.current = roomCode;
  useEffect(() => { setAiQueue([]); }, [roomCode]);

  const sessionRef = useRef<SyncSession | null>(null);
  sessionRef.current = session;
  const roundsRef = useRef<SyncRoundState[]>([]);
  roundsRef.current = rounds;
  const query = useRef(0);
  const activeIndex = useRef(0);
  activeIndex.current = activeRoundIdx;
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let saved: string | null = null;
    try { saved = localStorage.getItem(REVEAL_MODE_KEY); } catch {}
    if (saved === 'instant' || saved === 'ritual') {
      setRevealModeState(saved);
    }
  }, []);

  const setRevealMode = useCallback((mode: SyncRevealMode) => {
    setRevealModeState(mode);
    if (typeof window !== 'undefined') {
      try { localStorage.setItem(REVEAL_MODE_KEY, mode); } catch {}
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const clearCountdown = useCallback(() => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdownRoundId(null);
    setCountdownNum(null);
  }, []);

  const triggerRitualCountdown = useCallback(
    (roundId: string) => {
      clearCountdown();
      setCountdownRoundId(roundId);
      setCountdownNum(3);
      let left = 3;
      countdownTimerRef.current = setInterval(() => {
        left--;
        if (left <= 0) {
          clearCountdown();
        } else {
          setCountdownNum(left);
        }
      }, 650);
    },
    [clearCountdown]
  );

  // 定位到第一道自己未作答的已有回合；全部答完则定位到最后一题
  const pickFocusRoundIndex = useCallback((list: SyncRoundState[]) => {
    if (list.length === 0) return 0;
    const pending = list.findIndex(r => r.partner_locked && !r.my_locked_at && !r.my_answer);
    if (pending >= 0) return pending;
    const firstUnanswered = list.findIndex((r) => !r.my_locked_at && !r.my_answer);
    return firstUnanswered !== -1 ? firstUnanswered : list.length - 1;
  }, []);

  const loadAll = useCallback(
    async (silent = false, autoEnterPlaying = false) => {
      const seq = ++query.current;
      if (!roomCode) {
        setSession(null);
        setRounds([]);
        setCustomPrompts([]);
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [{ session: s, rounds: rs }, custom] = await Promise.all([
          fetchActiveOrLatestSyncSession(roomCode, mySlot),
          fetchCustomSyncPrompts(roomCode),
        ]);
        if (seq !== query.current) return;
        const previous = roundsRef.current[activeIndex.current];
        const same = sessionRef.current?.id === s?.id;
        if (!same || !silent) setActiveRoundIdx(pickFocusRoundIndex(rs));
        else if (previous?.revealed_at && rs[activeIndex.current]?.next_ready_slots.length === 2 && rs.length > roundsRef.current.length)
          setActiveRoundIdx(pickFocusRoundIndex(rs));
        if (s?.status === 'playing') setSourceMode(s.source_mode || 'mixed');
        setSession(s);
        setRounds(rs);
        setCustomPrompts(custom);
        if (!silent) {
          setActiveRoundIdx(pickFocusRoundIndex(rs));
          if (autoEnterPlaying && s?.status === 'playing') {
            setShowSetupView(false);
          }
        }
      } catch (err: any) {
        if (seq !== query.current) return;
        const raw = err?.message || '加载默契同频数据失败';
        if (isMissingSchemaError(err)) {
          setError('尚未初始化默契同频数据表或 RPC，请在 Supabase SQL Editor 执行 supabase/migration_v13_sync_match.sql。');
        } else {
          setError(raw);
        }
      } finally {
        if (seq === query.current) setLoading(false);
      }
    },
    [roomCode, mySlot, pickFocusRoundIndex]
  );

  useEffect(() => {
    void loadAll(false, false);
    return () => { query.current++; };
  }, [loadAll, reconnectTick]);

  // Broadcast 严格防偷看：仅接收 locked: true 状态信号，绝不通过广播传输答案明文
  useEffect(() => {
    const offLocked = onBroadcast('SYNC:LOCKED', (payload: any) => {
      if (!payload || payload.roomCode !== roomCode) return;
      if (payload.player_slot === mySlot) return;
      const id = payload.round_id;
      void loadAll(true).then(() => {
        if (revealMode === 'ritual' && partnerOnline && roundsRef.current.some(r => r.id === id && r.my_answer))
          triggerRitualCountdown(id);
      });
    });

    const offRoundUpdate = onBroadcast('SYNC:ROUND_UPDATE', (payload: any) => {
      if (!payload || payload.roomCode !== roomCode) return;
      void loadAll(true);
    });

    const offSessionUpdate = onBroadcast('SYNC:SESSION_UPDATE', (payload: any) => {
      if (!payload || payload.roomCode !== roomCode) return;
      loadAll(true, false);
    });

    return () => {
      offLocked();
      offRoundUpdate();
      offSessionUpdate();
    };
  }, [roomCode, mySlot, onBroadcast, loadAll, revealMode, partnerOnline, triggerRitualCountdown]);

  // Supabase Realtime 仅订阅非敏感表（绝对不包含 sync_match_answers！）
  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured) return;

    const scheduleRefetch = () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => {
        void loadAll(true);
      }, 180);
    };

    const channelName = `sync_match_${roomCode}_${Math.random().toString(36).slice(2, 8)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'sync_match_sessions', filter: `room_code=eq.${roomCode}` },
        scheduleRefetch
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'sync_match_rounds', filter: `room_code=eq.${roomCode}` },
        scheduleRefetch
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'sync_match_custom_prompts', filter: `room_code=eq.${roomCode}` },
        () => {
          fetchCustomSyncPrompts(roomCode).then(setCustomPrompts).catch(() => {});
        }
      )
      .subscribe();

    return () => {
      if (refetchTimerRef.current) {
        clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [roomCode, mySlot, loadAll]);

  useEffect(() => {
    return () => {
      clearCountdown();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [clearCountdown]);

  const continueActiveSession = useCallback(() => {
    if (!session) return;
    setActiveRoundIdx(pickFocusRoundIndex(rounds));
    setShowSetupView(false);
  }, [session, rounds, pickFocusRoundIndex]);

  const drawAndAppendNextRound = useCallback(
    async (
      targetSession: SyncSession,
      existingRounds: SyncRoundState[],
      useSourceMode: 'mixed' | 'custom_only',
      useAiQueue: DrawPromptCandidate[]
    ) => {
      if (!roomCode) return;

      // 防止并发重复造题：若已有当前玩家未作答的新回合，直接跳转过去
      const unansweredIdx = existingRounds.findIndex((r) => !r.my_locked_at && !r.my_answer);
      if (unansweredIdx !== -1) {
        setActiveRoundIdx(unansweredIdx);
        return;
      }

      const { candidate, resetNotice, resetKeys, remainingAiQueue } = await pickNextCandidate({
        roomCode,
        categories: targetSession.categories,
        promptTypes: targetSession.prompt_types,
        customPrompts,
        sourceMode: targetSession.source_mode || useSourceMode,
        aiQueue: isSupabaseConfigured ? targetSession.ai_queue || [] : useAiQueue,
      });
      if (!candidate) {
        showToast('当前筛选范围内暂无可用题目，请勾选更多分类/题型');
        return;
      }
      if (resetNotice) {
        showToast('这一组题都玩遍啦，已为你重置新一轮');
      }

      const nextIndex =
        existingRounds.length > 0
          ? Math.max(...existingRounds.map((r) => r.round_index)) + 1
          : 0;

      const created = await appendSyncRound({
        roomCode,
        sessionId: targetSession.id,
        roundIndex: nextIndex,
        candidate,
        resetKeys,
        createdBySlot: mySlot,
      });
      if (!isSupabaseConfigured) setAiQueue(remainingAiQueue);
      if (isSupabaseConfigured) {
        const next = await fetchSyncSessionState(roomCode,targetSession.id,mySlot);
        if (next.session) setSession(next.session);
        setRounds(next.rounds);
        setActiveRoundIdx(Math.max(0,next.rounds.findIndex(r => r.id === created.id)));
        sendBroadcast('SYNC:ROUND_UPDATE', { roomCode, session_id: targetSession.id, round_id: created.id });
        return;
      }
      setRounds((prev) => {
        if (prev.some((r) => r.id === created.id)) return prev;
        const next = [...prev, created].sort((a, b) => a.round_index - b.round_index);
        setActiveRoundIdx(next.findIndex((r) => r.id === created.id));
        return next;
      });
      sendBroadcast('SYNC:ROUND_UPDATE', { roomCode, session_id: targetSession.id, round_id: created.id });
    },
    [roomCode, customPrompts, mySlot, sendBroadcast, showToast]
  );

  const startNewSession = useCallback(
    async (params: {
      categories: SyncCategory[];
      promptTypes: SyncPromptType[];
      sourceMode: 'mixed' | 'custom_only';
    }) => {
      if (!roomCode) return;
      if (params.categories.length === 0 || params.promptTypes.length === 0) {
        showToast('请至少选择一个分类和一个题型');
        return;
      }
      setBusy(true);
      try {
        if (busy) return;
        const queue = aiQueue.filter(q => params.categories.includes(q.category) && params.promptTypes.includes(q.prompt_type));
        if (params.sourceMode === 'custom_only' && !queue.length &&
            !customPrompts.some(q => params.categories.includes(q.category) && params.promptTypes.includes(q.prompt_type))) {
          showToast('所选范围没有自定义题，请先添加或调整分类');
          return;
        }
        setSourceMode(params.sourceMode);
        const created = await createSyncSession({
          roomCode,
          createdBy: myUserId,
          categories: params.categories,
          promptTypes: params.promptTypes,
          sourceMode: params.sourceMode, aiQueue: queue,
          previous: sessionRef.current?.id,
        });
        setSession(created);
        setRounds([]);
        setActiveRoundIdx(0);
        setShowSetupView(false);
        if (isSupabaseConfigured) setAiQueue([]);
        await drawAndAppendNextRound(created, [], params.sourceMode, queue);
        sendBroadcast('SYNC:SESSION_UPDATE', { roomCode, session_id: created.id });
      } catch (e: any) {
        showToast(e?.message || '开局失败，请重试');
        void loadAll(true);
      } finally {
        setBusy(false);
      }
    },
    [roomCode, myUserId, aiQueue, customPrompts, busy, loadAll, showToast, drawAndAppendNextRound, sendBroadcast]
  );

  const lockAnswer = useCallback(
    async (round: SyncRoundState, payload: SyncAnswerPayload) => {
      if (!roomCode || !sessionRef.current || busy) return;
      const curSession = sessionRef.current;
      const wasPartnerAlreadyLocked = round.partner_locked;
      setBusy(true);
      try {
        const res = await submitSyncAnswer(roomCode, round.id, mySlot, payload);
        // 严格防偷看：广播中绝不含答案内容！
        sendBroadcast('SYNC:LOCKED', {
          roomCode,
          session_id: curSession.id,
          round_id: round.id,
          player_slot: mySlot,
          locked: true,
        });

        const { session: ns, rounds: nrs } = await fetchSyncSessionState(roomCode, curSession.id, mySlot);
        if (ns) setSession(ns);
        setRounds(nrs);

        // 实时双方齐集时若开启仪式感模式则播放 3-2-1 翻牌；异步补答直接揭晓不拖沓
        if (res.revealed && !wasPartnerAlreadyLocked && revealMode === 'ritual' && partnerOnline) {
          triggerRitualCountdown(round.id);
        } else if (res.revealed && wasPartnerAlreadyLocked) {
          showToast('补答完成，已直接揭晓结果！');
        }
      } catch (err: any) {
        showToast(err?.message || '锁定答案失败，请重试');
      } finally {
        setBusy(false);
      }
    },
    [roomCode, mySlot, busy, revealMode, partnerOnline, sendBroadcast, triggerRitualCountdown, showToast]
  );

  const handleVoteWordMatch = useCallback(
    async (roundId: string) => {
      if (!roomCode || !sessionRef.current) return;
      const curSession = sessionRef.current;
      try {
        const res = await voteSyncWordMatch(roomCode, roundId, mySlot);
        setRounds((prev) =>
          prev.map((r) =>
            r.id === roundId
              ? {
                  ...r,
                  manual_match_votes: res.manual_match_votes,
                  is_matched: res.is_matched,
                  match_score: res.match_score,
                }
              : r
          )
        );
        sendBroadcast('SYNC:ROUND_UPDATE', { roomCode, session_id: curSession.id, round_id: roundId });
        if (res.is_matched) {
          showToast('双方达成一致，已改判为默契命中！');
        }
      } catch (err: any) {
        showToast(err?.message || '投票失败');
      }
    },
    [roomCode, mySlot, sendBroadcast, showToast]
  );

  // 点击「下一题」（双方 2/2 就绪后共同推进）
  const handleNextReady = useCallback(
    async (round: SyncRoundState) => {
      if (!roomCode || !sessionRef.current || busy) return;
      const curSession = sessionRef.current;
      setBusy(true);
      try {
        const nextSlots = await markNextReady(roomCode, round.id, mySlot);
        setRounds((prev) =>
          prev.map((r) => (r.id === round.id ? { ...r, next_ready_slots: nextSlots } : r))
        );
        sendBroadcast('SYNC:ROUND_UPDATE', { roomCode, session_id: curSession.id, round_id: round.id });

        if (nextSlots.includes('host') && nextSlots.includes('guest')) {
          clearCountdown();
          await drawAndAppendNextRound(curSession, roundsRef.current, sourceMode, aiQueue);
        }
      } catch (e: any) {
        showToast(e?.message || '下一题同步失败，请重试');
        void loadAll(true);
      } finally {
        setBusy(false);
      }
    },
    [roomCode, mySlot, busy, sendBroadcast, clearCountdown, drawAndAppendNextRound, sourceMode, aiQueue, showToast, loadAll]
  );

  // 「直接下一题」/「先答下一题」（防挂机 & 异步连抽）
  const handleForceNext = useCallback(async () => {
    if (!roomCode || !sessionRef.current || busy) return;
    const curSession = sessionRef.current;
    clearCountdown();
    setBusy(true);
    try {
      // 若当前不是最后一题且后面有未答回合，先往后切
      const curRounds = roundsRef.current;
      const nextUnansweredAfter = curRounds.findIndex(
        (r, idx) => idx > activeRoundIdx && !r.my_locked_at && !r.my_answer
      );
      if (nextUnansweredAfter !== -1) {
        setActiveRoundIdx(nextUnansweredAfter);
        return;
      }
      // 否则抽新题（内部仍会先防重检查是否存在更早未答回合）
      const nextIdx = curRounds.findIndex((r) => !r.my_locked_at && !r.my_answer);
      if (nextIdx !== -1 && nextIdx !== activeRoundIdx) {
        setActiveRoundIdx(nextIdx);
        return;
      }
      await drawAndAppendNextRound(curSession, curRounds, sourceMode, aiQueue);
    } catch (err: any) {
      showToast(err?.message || '抽取下一题失败');
    } finally {
      setBusy(false);
    }
  }, [roomCode, busy, activeRoundIdx, sourceMode, aiQueue, clearCountdown, drawAndAppendNextRound, showToast]);

  const handleFinishSession = useCallback(async () => {
    if (!roomCode || !sessionRef.current || busy) return;
    const revealedCount = roundsRef.current.filter((r) => Boolean(r.revealed_at)).length;
    if (revealedCount === 0) {
      showToast('至少需要 1 道已揭晓题目才能生成战报');
      return;
    }
    if (roundsRef.current.some(r => !r.revealed_at) && !window.confirm('还存在未揭晓的题目。结算后不能再补答，确定结束？')) return;
    setBusy(true);
    try {
      const updated = await finishSyncSession({
        roomCode,
        sessionId: sessionRef.current.id,
        rounds: roundsRef.current,
        mySlot,
      });
      setSession(updated);
      setShowSetupView(false);
      sendBroadcast('SYNC:SESSION_UPDATE', { roomCode, session_id: updated.id });
      showToast('已生成本局默契战报！');
    } catch (err: any) {
      showToast(err?.message || '结算失败');
    } finally {
      setBusy(false);
    }
  }, [roomCode, mySlot, busy, sendBroadcast, showToast]);

  const handlePublishReport = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur || cur.moment_post_id || publishingMoment) return;
    setPublishingMoment(true);
    try {
      const snapshot = cur.report_snapshot || buildReportSnapshot(roundsRef.current, mySlot);
      const post = await publishSyncMatchReportPost({
        session: cur,
        snapshot,
        authorId: myUserId,
        authorNickname: myNickname,
        broadcastFn: sendBroadcast,
      });
      setSession((prev) => (prev ? { ...prev, moment_post_id: post.id } : prev));
      showToast('战报已发布到动态空间');
    } catch (err: any) {
      showToast(err?.message || '发布战报失败');
    } finally {
      setPublishingMoment(false);
    }
  }, [mySlot, myUserId, myNickname, publishingMoment, sendBroadcast, showToast]);

  const handleSaveCustom = useCallback(
    async (params: {
      id?: string;
      category: SyncCategory;
      promptType: SyncPromptType;
      payload: SyncPromptPayload;
    }) => {
      if (!roomCode) return;
      const saved = await saveCustomSyncPrompt({
        ...params,
        roomCode,
        createdBy: myNickname,
      });
      setCustomPrompts((prev) => {
        const exists = prev.some((p) => p.id === saved.id);
        return exists ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...prev];
      });
      showToast(params.id ? '已更新自定义题目' : '已添加自定义题目');
    },
    [roomCode, myNickname, showToast]
  );

  const handleDeleteCustom = useCallback(
    async (promptId: string) => {
      if (!roomCode) return;
      await deleteCustomSyncPrompt(roomCode, promptId);
      setCustomPrompts((prev) => prev.filter((p) => p.id !== promptId));
      showToast('已删除自定义题目');
    },
    [roomCode, showToast]
  );

  const enqueueAIPrompts = useCallback(
    async (
      generated: Array<{ category: SyncCategory; prompt_type: SyncPromptType; payload: SyncPromptPayload }>,
      saveToCustom: boolean
    ) => {
      if (!roomCode || currentRoom.current !== roomCode) throw new Error('房间已改变，请重新出题');
      const queued: DrawPromptCandidate[] = generated.map((item, idx) => ({
        prompt_key: `ai:${Date.now()}_${idx}`,
        prompt_source: 'ai',
        prompt_id: null,
        category: item.category,
        prompt_type: item.prompt_type,
        prompt_payload: item.payload,
      }));
      if (isSupabaseConfigured && roomCode && session?.status === 'playing' && !showSetupView) {
        const next = await syncUpdate(roomCode,session.id,'queue',queued);
        if (currentRoom.current !== roomCode) return;
        setSession(prev => prev?.id === session.id ? {...prev, ai_queue:next} : prev);
        sendBroadcast('SYNC:SESSION_UPDATE',{roomCode,session_id:session.id});
      } else setAiQueue(prev => [...prev,...queued]);
      const summary = `已加入 ${queued.length} 道 AI 主题题`;
      if (saveToCustom) {
        try {
          const saved = await addCustomSyncPrompts(roomCode, myNickname, generated);
          if (currentRoom.current !== roomCode) return;
          const ids = new Set(saved.map(item => item.id));
          setCustomPrompts(prev => [...saved, ...prev.filter(item => !ids.has(item.id))]);
        } catch {
          if (currentRoom.current === roomCode) showToast(summary + '，题库保存未确认，请查看自定义题库');
          return;
        }
      }
      showToast(summary + (saveToCustom ? '，已保存到题库' : ''));
    },
    [roomCode, session, showSetupView, sendBroadcast, myNickname, showToast]
  );

  const activeRound = rounds[activeRoundIdx] || null;
  const pendingUnansweredCount = rounds.filter((r) => r.partner_locked && !r.my_locked_at && !r.my_answer).length;
  const revealedCount = rounds.filter((r) => Boolean(r.revealed_at)).length;

  return {
    session,
    rounds,
    activeRound,
    activeRoundIdx,
    setActiveRoundIdx,
    customPrompts,
    sourceMode,
    setSourceMode,
    aiQueueCount: !showSetupView && isSupabaseConfigured ? session?.ai_queue?.length || 0 : aiQueue.length,
    revealMode,
    setRevealMode,
    countdownRoundId,
    countdownNum,
    showSetupView,
    setShowSetupView,
    pendingUnansweredCount,
    revealedCount,
    loading,
    busy,
    error,
    toast,
    publishingMoment,
    refresh: () => loadAll(false, false),
    continueActiveSession,
    startNewSession,
    lockAnswer,
    handleVoteWordMatch,
    handleNextReady,
    handleForceNext,
    handleFinishSession,
    handlePublishReport,
    handleSaveCustom,
    handleDeleteCustom,
    enqueueAIPrompts,
  };
}
