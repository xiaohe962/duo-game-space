'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isMissingSchemaError, isSupabaseConfigured, supabase } from '@/lib/supabase/client';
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
  const version = useRef(0);
  const ignoreRevealed = useRef(false);
  const writing = useRef(false);
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const loadAll = useCallback(
    async (silent = false, targetId?: string) => {
      const seq = ++version.current;
      if (!roomCode) {
        setState(null);
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setError(null);
      try {
        const next = targetId
          ? await fetchFoldStoryState(roomCode, targetId, mySlot)
          : await fetchActiveOrLatestFoldStory(roomCode, mySlot);
        if (seq !== version.current || writing.current) return;
        if (next?.session.status === 'writing') ignoreRevealed.current = false;
        setState(next?.session.status === 'abandoned' || ignoreRevealed.current ? null : next);
      } catch (err: any) {
        if (seq !== version.current) return;
        const raw = err?.message || '加载盲写折纸故事失败';
        if (isMissingSchemaError(err)) {
          setError('折纸故事数据表未初始化，请确认已执行 v14 和 v17 迁移。');
        } else {
          setError(raw);
        }
      } finally {
        if (seq === version.current) setLoading(false);
      }
    },
    [roomCode, mySlot]
  );

  useEffect(() => {
    loadAll(false);
    return () => { version.current++; };
  }, [loadAll, reconnectTick]);

  // 广播与表变更共用一次刷新，换局或放弃时重新定位当前故事。
  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured) return;
    let full = false;
    const schedule = (id?: string, abandoned = false) => {
      const current = stateRef.current?.session;
      full ||= abandoned || !id || id !== current?.id;
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => {
        const sessionId = full ? undefined : id;
        full = false;
        void loadAll(true, sessionId);
      }, 160);
    };
    const offSignal = onBroadcast('FOLD:EVENT', (p) => {
      if (p?.roomCode === roomCode) schedule(p.session_id, p.event === 'abandoned');
    });
    const channelName = `fold_story_${roomCode}_${Math.random().toString(36).slice(2, 8)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'fold_story_sessions', filter: `room_code=eq.${roomCode}` },
        ({ new: row }) => schedule((row as any)?.id, (row as any)?.status === 'abandoned')
      )
      .subscribe();

    return () => {
      offSignal();
      if (refetchTimerRef.current) {
        clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [roomCode, loadAll, onBroadcast]);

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
      if (!roomCode || writing.current || stateRef.current?.session.status === 'writing') return;
      writing.current = true;
      setBusy(true);
      try {
        const created = await createFoldStorySession({
          roomCode,
          mode: params.mode,
          classicBlindAll: params.classicBlindAll,
          theme: params.theme,
          targetLines: params.targetLines,
          mySlot,
        });
        ignoreRevealed.current = false;
        setState(created);
        broadcastEvent('submitted', created.session.id, {
          current_line_count: 0,
          current_turn_slot: mySlot,
          status: 'writing',
        });
        showToast('新折纸故事已开张！');
      } catch (e: any) {
        showToast(e?.message || '新建失败，请稍后重试');
        void loadAll(true);
      } finally {
        writing.current = false;
        setBusy(false);
      }
    },
    [roomCode, mySlot, broadcastEvent, showToast, loadAll]
  );

  const abandonCurrent = useCallback(async () => {
    const cur = stateRef.current?.session;
    if (!roomCode || !cur || writing.current) return;
    writing.current = true;
    setBusy(true);
    try {
      await abandonFoldStorySession(roomCode, cur.id, cur.updated_at);
      ignoreRevealed.current = true;
      broadcastEvent('abandoned', cur.id, { status: 'abandoned' });
      setState(null);
      showToast('已放弃当前草稿');
    } catch (e: any) {
      showToast(e?.message || '放弃草稿失败，请稍后重试');
      void loadAll(true);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }, [roomCode, broadcastEvent, showToast, loadAll]);

  const drawOrRerollTwist = useCallback(async () => {
    const cur = stateRef.current?.session;
    if (!roomCode || !cur || cur.status !== 'writing' || cur.current_turn_slot !== mySlot) return;
    if (writing.current) return;
    if (cur.pending_twist_card && cur.pending_twist_rerolls >= 1) {
      showToast('本轮任务卡已更换过 1 次啦');
      return;
    }
    const nextCard = pickRandomTwistCard(cur.pending_twist_card);
    const nextRerolls = cur.pending_twist_card ? cur.pending_twist_rerolls + 1 : 0;
    writing.current = true;
    setBusy(true);
    try {
      const updated = await savePendingTwistCard(roomCode, cur, mySlot, nextCard, nextRerolls);
      setState(updated);
      broadcastEvent('twist', cur.id);
    } catch (e: any) {
      showToast(e?.message || '抽卡失败，请稍后重试');
      void loadAll(true);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }, [roomCode, mySlot, broadcastEvent, showToast, loadAll]);

  const submitLine = useCallback(
    async (content: string): Promise<boolean> => {
      const cur = stateRef.current?.session;
      if (!roomCode || !cur || busy || writing.current) return false;
      writing.current = true;
      setBusy(true);
      try {
        const nextState = await submitFoldLine({
          version: cur.updated_at,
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
        void loadAll(true);
        return false;
      } finally {
        writing.current = false;
        setBusy(false);
      }
    },
    [roomCode, mySlot, myNickname, busy, broadcastEvent, showToast, loadAll]
  );

  const undoLastLine = useCallback(async (): Promise<{ content: string; twistCard: string | null } | null> => {
    const cur = stateRef.current?.session;
    if (!roomCode || !cur || busy || writing.current) return null;
    writing.current = true;
    setBusy(true);
    try {
      const res = await undoLastFoldLine(roomCode, cur.id, mySlot, cur.updated_at);
      setState(res.state);
      broadcastEvent('undone', cur.id);
      showToast('已撤回上一句，内容已帮你填回输入框');
      return { content: res.undoneContent, twistCard: res.undoneTwistCard };
    } catch (err: any) {
      showToast(err?.message || '撤回失败');
      void loadAll(true);
      return null;
    } finally {
      writing.current = false;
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
    clearToSetup: () => { ignoreRevealed.current = true; setState(null); },
    startNewStory,
    abandonCurrent,
    drawOrRerollTwist,
    submitLine,
    undoLastLine,
    publishToMoments,
  };
}
