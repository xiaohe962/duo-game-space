'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '@/lib/supabase/client';
import { pickRandomTwistCard } from '@/lib/data/foldStoryData';
import {
  abandonFoldStorySession,
  createFoldStorySession,
  fetchActiveOrLatestFoldStory,
  fetchFoldStoryState,
  publishFoldStoryReportPost,
  savePendingTwistCard,
  submitFoldLine,
  undoLastFoldLine,
} from '@/lib/foldStory/storage';
import type {
  FoldStoryMode,
  FoldStoryStatePayload,
  FoldStoryTheme,
  PlayerSlot,
} from '@/lib/foldStory/types';

interface UseFoldStoryOptions {
  roomCode: string | null;
  mySlot: PlayerSlot;
  myUserId: string;
  myNickname: string;
  reconnectTick: number;
  sendBroadcast: (event: string, payload?: any) => void;
  onBroadcast: (event: string, handler: (payload: any) => void) => () => void;
}

export function useFoldStory({
  roomCode,
  mySlot,
  myUserId,
  myNickname,
  reconnectTick,
  sendBroadcast,
  onBroadcast,
}: UseFoldStoryOptions) {
  const [state, setState] = useState<FoldStoryStatePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [publishingMoment, setPublishingMoment] = useState(false);

  const stateRef = useRef<FoldStoryStatePayload | null>(null);
  stateRef.current = state;
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!roomCode) {
        setState(null);
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setError(null);
      try {
        const next = await fetchActiveOrLatestFoldStory(roomCode, mySlot);
        setState(next);
      } catch (err: any) {
        const raw = err?.message || '加载盲写折纸故事失败';
        if (/relation .* does not exist|function .* does not exist/i.test(raw)) {
          setError('尚未初始化折纸故事数据表或 RPC，请在 Supabase SQL Editor 执行 migration_v14_fold_story.sql。');
        } else {
          setError(raw);
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [roomCode, mySlot]
  );

  useEffect(() => {
    loadAll(false);
  }, [loadAll, reconnectTick]);

  // 轻量 Broadcast：绝不含正文，收到信号后经防偷看 RPC 刷新权威视图
  useEffect(() => {
    const offSignal = onBroadcast('FOLD:EVENT', (payload: any) => {
      if (!payload || payload.roomCode !== roomCode) return;
      const curId = stateRef.current?.session.id;
      if (payload.event === 'abandoned' || !curId || curId !== payload.session_id) {
        loadAll(true);
        return;
      }
      fetchFoldStoryState(roomCode!, payload.session_id, mySlot)
        .then((next) => {
          if (next) setState(next);
        })
        .catch(() => {});
    });
    return () => {
      offSignal();
    };
  }, [roomCode, mySlot, onBroadcast, loadAll]);

  // Supabase Realtime 仅订阅会话元信息表（绝不包含 fold_story_lines！）
  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured) return;
    const scheduleRefetch = () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => {
        const curId = stateRef.current?.session.id;
        if (!curId) {
          loadAll(true);
          return;
        }
        fetchFoldStoryState(roomCode, curId, mySlot)
          .then((next) => {
            if (next) setState(next);
            else loadAll(true);
          })
          .catch(() => {});
      }, 180);
    };

    const channelName = `fold_story_${roomCode}_${Math.random().toString(36).slice(2, 8)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'fold_story_sessions', filter: `room_code=eq.${roomCode}` },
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
  }, [roomCode, mySlot, loadAll]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const broadcastEvent = useCallback(
    (event: 'submitted' | 'undone' | 'twist' | 'revealed' | 'abandoned', sessionId: string, meta?: Partial<{ current_line_count: number; current_turn_slot: PlayerSlot; status: string }>) => {
      if (!roomCode) return;
      sendBroadcast('FOLD:EVENT', {
        roomCode,
        session_id: sessionId,
        event,
        ...meta,
      });
    },
    [roomCode, sendBroadcast]
  );

  const startNewStory = useCallback(
    async (params: {
      mode: FoldStoryMode;
      classicBlindAll: boolean;
      theme: FoldStoryTheme;
      targetLines: number;
    }) => {
      if (!roomCode) return;
      setBusy(true);
      try {
        // 若已有 writing 会话，先置为 abandoned 保持单房间最多 1 本进行中草稿
        const cur = stateRef.current?.session;
        if (cur && cur.status === 'writing') {
          await abandonFoldStorySession(roomCode, cur.id);
          broadcastEvent('abandoned', cur.id, { status: 'abandoned' });
        }
        const created = await createFoldStorySession({
          roomCode,
          mode: params.mode,
          classicBlindAll: params.classicBlindAll,
          theme: params.theme,
          targetLines: params.targetLines,
          mySlot,
        });
        setState(created);
        broadcastEvent('submitted', created.session.id, {
          current_line_count: 0,
          current_turn_slot: mySlot,
          status: 'writing',
        });
        showToast('新折纸故事已开张！');
      } finally {
        setBusy(false);
      }
    },
    [roomCode, mySlot, broadcastEvent, showToast]
  );

  const abandonCurrent = useCallback(async () => {
    const cur = stateRef.current?.session;
    if (!roomCode || !cur) return;
    setBusy(true);
    try {
      await abandonFoldStorySession(roomCode, cur.id);
      broadcastEvent('abandoned', cur.id, { status: 'abandoned' });
      setState(null);
      showToast('已放弃当前草稿');
    } finally {
      setBusy(false);
    }
  }, [roomCode, broadcastEvent, showToast]);

  const drawOrRerollTwist = useCallback(async () => {
    const cur = stateRef.current?.session;
    if (!roomCode || !cur || cur.status !== 'writing' || cur.current_turn_slot !== mySlot) return;
    // 每轮允许主动抽 1 张，再换 1 次（pending_twist_rerolls: 0 -> 1 -> 2）
    if (cur.pending_twist_card && cur.pending_twist_rerolls >= 1) {
      showToast('本轮任务卡已更换过 1 次啦');
      return;
    }
    const nextCard = pickRandomTwistCard(cur.pending_twist_card);
    const nextRerolls = cur.pending_twist_card ? cur.pending_twist_rerolls + 1 : 0;
    await savePendingTwistCard(roomCode, cur.id, nextCard, nextRerolls);
    setState((prev) =>
      prev
        ? {
            ...prev,
            session: {
              ...prev.session,
              pending_twist_card: nextCard,
              pending_twist_rerolls: nextRerolls,
            },
          }
        : prev
    );
    broadcastEvent('twist', cur.id, {
      current_line_count: cur.current_line_count,
      current_turn_slot: cur.current_turn_slot,
      status: cur.status,
    });
  }, [roomCode, mySlot, broadcastEvent, showToast]);

  const submitLine = useCallback(
    async (content: string): Promise<boolean> => {
      const cur = stateRef.current?.session;
      if (!roomCode || !cur || busy) return false;
      setBusy(true);
      try {
        const nextState = await submitFoldLine({
          roomCode,
          sessionId: cur.id,
          mySlot,
          authorName: myNickname,
          content,
          twistCard: cur.pending_twist_card,
        });
        setState(nextState);
        broadcastEvent(
          nextState.session.status === 'revealed' ? 'revealed' : 'submitted',
          nextState.session.id,
          {
            current_line_count: nextState.session.current_line_count,
            current_turn_slot: nextState.session.current_turn_slot,
            status: nextState.session.status,
          }
        );
        if (nextState.session.status === 'revealed') {
          showToast('故事完成，准备折纸揭晓！');
        } else {
          showToast('已折好递给对方');
        }
        return true;
      } catch (err: any) {
        showToast(err?.message || '提交失败，请重试');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [roomCode, mySlot, myNickname, busy, broadcastEvent, showToast]
  );

  const undoLastLine = useCallback(async (): Promise<{ content: string; twistCard: string | null } | null> => {
    const cur = stateRef.current?.session;
    if (!roomCode || !cur || busy) return null;
    setBusy(true);
    try {
      const res = await undoLastFoldLine(roomCode, cur.id, mySlot);
      const refreshed = await fetchFoldStoryState(roomCode, cur.id, mySlot);
      if (refreshed) setState(refreshed);
      broadcastEvent('undone', cur.id, {
        current_line_count: res.session.current_line_count,
        current_turn_slot: res.session.current_turn_slot,
        status: res.session.status,
      });
      showToast('已撤回上一句，内容已帮你填回输入框');
      return { content: res.undoneContent, twistCard: res.undoneTwistCard };
    } catch (err: any) {
      showToast(err?.message || '撤回失败');
      await loadAll(true);
      return null;
    } finally {
      setBusy(false);
    }
  }, [roomCode, mySlot, busy, broadcastEvent, showToast, loadAll]);

  const publishToMoments = useCallback(async () => {
    const cur = stateRef.current?.session;
    if (!cur || cur.status !== 'revealed' || cur.moment_post_id || publishingMoment) return;
    setPublishingMoment(true);
    try {
      const post = await publishFoldStoryReportPost({
        session: cur,
        authorId: myUserId,
        authorNickname: myNickname,
        broadcastFn: sendBroadcast,
      });
      setState((prev) =>
        prev ? { ...prev, session: { ...prev.session, moment_post_id: post.id } } : prev
      );
      showToast('已发布到动态空间（不含正文）');
    } catch (err: any) {
      showToast(err?.message || '发布动态失败');
    } finally {
      setPublishingMoment(false);
    }
  }, [myUserId, myNickname, publishingMoment, sendBroadcast, showToast]);

  return {
    state,
    session: state?.session || null,
    loading,
    busy,
    error,
    toast,
    publishingMoment,
    refresh: () => loadAll(false),
    clearToSetup: () => setState(null),
    startNewStory,
    abandonCurrent,
    drawOrRerollTwist,
    submitLine,
    undoLastLine,
    publishToMoments,
  };
}
