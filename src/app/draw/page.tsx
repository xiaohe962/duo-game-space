'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import { THEMES, getRandomWords, WordItem } from '@/lib/data/wordBank';
import { DrawSession, DrawMessage, DrawStrokePayload, DrawStrokePoint } from '@/lib/types';
import { supabase, isSupabaseConfigured, createUuid, isValidUuid } from '@/lib/supabase/client';
import { soundEffects } from '@/lib/audio/sound';
import confetti from 'canvas-confetti';
import CustomColorPicker from '@/components/draw/CustomColorPicker';
import {
  isAIConfigured,
  getAIModelDisplayName,
  generateDrawWordCandidates,
  isUserAbortError,
} from '@/lib/ai/guessAI';

const GlobalSettingsModal = dynamic(() => import('@/components/common/GlobalSettingsModal'), {
  ssr: false,
});

// 紧凑笔迹帧元组：[strokeId, color, size, fromX, fromY, toX, toY, ctrlX?, ctrlY?]
type CompactStrokeTuple = [string, string, number, number, number, number, number, number?, number?];

function encodeCompactStroke(s: DrawStrokePayload): CompactStrokeTuple | null {
  if (s.type !== 'draw' || !s.from || !s.to) return null;
  const base: CompactStrokeTuple = [
    s.strokeId || '',
    s.color || '#0f172a',
    s.size || 4,
    s.from.x,
    s.from.y,
    s.to.x,
    s.to.y,
  ];
  if (s.control && (s.control.x !== s.from.x || s.control.y !== s.from.y)) {
    base.push(s.control.x, s.control.y);
  }
  return base;
}

const SYNC_RETRY_DELAYS_MS = [0, 600, 1500, 3000];
const SNAPSHOT_INTERVAL_MS = 1200;
const getStrokeDedupeKey = (s: DrawStrokePayload): string => `${s.strokeId || ''}:${s.from?.x ?? ''},${s.from?.y ?? ''}:${s.to?.x ?? ''},${s.to?.y ?? ''}`;

function decodeCompactStroke(t: CompactStrokeTuple): DrawStrokePayload {
  const from = { x: t[3], y: t[4] };
  const to = { x: t[5], y: t[6] };
  const control =
    t[7] !== undefined && t[8] !== undefined ? { x: t[7], y: t[8] } : undefined;
  return {
    type: 'draw',
    strokeId: t[0] || undefined,
    color: t[1],
    size: t[2],
    from,
    to,
    control,
  };
}
import {
  Palette,
  Sparkles,
  Timer,
  RotateCcw,
  Trash2,
  Undo2,
  Send,
  Trophy,
  Eraser,
  MessageSquare,
  Pipette,
  Check,
  RefreshCw,
  Sliders,
  Settings,
  Loader2,
  AlertTriangle,
} from 'lucide-react';

// 精确控制在 11 种高频预制颜色（包含主题深烟青 #545E79、丁香暮蓝 #BDC6E3 与淡冰蓝 #D8E2FD），第 12 个格子为自选调色器
const PRESET_COLORS = [
  '#2C3345', // 调色盘主暗色
  '#545E79', // 调色盘深烟青 (核心主色)
  '#BDC6E3', // 调色盘丁香暮蓝 (核心辅色)
  '#D8E2FD', // 调色盘淡冰蓝紫 (核心浅色)
  '#ffffff', // 纯白
  '#ef4444', // 鲜红
  '#f97316', // 暖橙
  '#eab308', // 明黄
  '#10b981', // 翡翠绿
  '#2563eb', // 皇家蓝
  '#ec4899', // 玫瑰粉
];

export default function DrawPage() {
  const router = useRouter();
  const {
    pairCode,
    userId,
    nickname,
    room,
    isPaired,
    isHost,
    partnerNickname,
    isLoading,
    reconnectTick,
    sendBroadcast,
    onBroadcast,
  } = usePairAuth();

  // 会话状态
  const [session, setSession] = useState<DrawSession | null>(null);
  const [messages, setMessages] = useState<DrawMessage[]>([]);
  const [candidateWords, setCandidateWords] = useState<WordItem[]>([]);
  const [inputGuess, setInputGuess] = useState('');
  const [remainingTime, setRemainingTime] = useState<number>(120);

  // 画板绘图配置（默认采用主题深烟青 #545E79，自选色预设为丁香暮蓝 #BDC6E3）
  const [brushColor, setBrushColor] = useState<string>('#545E79');
  const [customColor, setCustomColor] = useState<string>('#BDC6E3');
  const [showCustomPicker, setShowCustomPicker] = useState<boolean>(false);
  const [brushSize, setBrushSize] = useState<number>(6);
  const [isEraser, setIsEraser] = useState<boolean>(false);
  const [showClearConfirm, setShowClearConfirm] = useState<boolean>(false);

  // AI 密钥设置与选题生成状态
  const [showAISettings, setShowAISettings] = useState(false);
  const [aiModelName, setAiModelName] = useState<string>('未配置');
  const [aiWordsLoading, setAiWordsLoading] = useState(false);
  const [aiWordsError, setAiWordsError] = useState<string | null>(null);
  const [selectedTheme, setSelectedTheme] = useState<string>('全部');
  const [usedWordNames, setUsedWordNames] = useState<string[]>([]);
  const aiWordsAbortRef = useRef<AbortController | null>(null);
  const usedWordNamesRef = useRef<string[]>([]);
  usedWordNamesRef.current = usedWordNames;
  const selectedThemeRef = useRef<string>(selectedTheme);
  selectedThemeRef.current = selectedTheme;

  useEffect(() => {
    return () => {
      aiWordsAbortRef.current?.abort();
    };
  }, []);

  // 角色固定标准 ID
  const hostId = pairCode ? `pair_${pairCode}_host` : '';
  const guestId = pairCode ? `pair_${pairCode}_guest` : '';

  // 画板引用与贝塞尔平滑缓存
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef<boolean>(false);
  const currentStrokeIdRef = useRef<string | null>(null);
  const lastPointRef = useRef<DrawStrokePoint | null>(null);
  const strokeHistoryRef = useRef<DrawStrokePayload[]>([]);
  const syncRequestedRoundRef = useRef<number | null>(null);

  // 笔迹微批次聚合缓冲队列与计时器（45ms ~22fps，为 30fps 限流留出安全余量）
  const strokeBufferRef = useRef<DrawStrokePayload[]>([]);
  const flushTimerRef = useRef<any>(null);
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotLastSavedAtRef = useRef<number>(0);
  const snapshotDirtyRef = useRef<boolean>(false);
  const syncStagingRef = useRef<DrawStrokePayload[]>([]);
  const syncStagingRequestIdRef = useRef<string | null>(null);
  const syncStagingEpochRef = useRef<number>(0);
  const syncEpochRef = useRef<number>(0);
  const syncAwaitingRef = useRef<boolean>(false);
  const syncActiveRequestIdRef = useRef<string | null>(null);
  const syncRetryTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const syncRedrawTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dbSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 状态快照 Ref（用于在 resize/timer 等回调中安全读取当前阶段，避免闭包陈旧与不必要的重复触发）
  const sessionRef = useRef<DrawSession | null>(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const roomRef = useRef<any>(room);
  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  // 稳健角色判定（严格按 host/guest 特征码判定，彻底消除身份互换后两端均卡在选词等待的 bug）
  const isPainter = session
    ? session.painter_id === userId ||
      (session.painter_id.includes('host') && isHost) ||
      (session.painter_id.includes('guest') && !isHost)
    : isHost;
  const isPainterRef = useRef<boolean>(isPainter);
  isPainterRef.current = isPainter;

  const clearSyncRetryTimers = useCallback(() => {
    if (syncRetryTimersRef.current.length > 0) {
      syncRetryTimersRef.current.forEach((t) => clearTimeout(t));
      syncRetryTimersRef.current = [];
    }
    syncAwaitingRef.current = false;
    syncActiveRequestIdRef.current = null;
  }, []);

  const resetSyncState = useCallback(() => {
    syncEpochRef.current += 1;
    syncStagingRef.current = [];
    syncStagingRequestIdRef.current = null;
    syncRequestedRoundRef.current = null;
    if (syncRedrawTimerRef.current) {
      clearTimeout(syncRedrawTimerRef.current);
      syncRedrawTimerRef.current = null;
    }
    clearSyncRetryTimers();
  }, [clearSyncRetryTimers]);

  const requestSyncWithRetry = useCallback(() => {
    const cur = sessionRef.current;
    if (!pairCode || !cur || cur.status !== 'drawing' || isPainterRef.current) return;
    clearSyncRetryTimers();
    const reqEpoch = syncEpochRef.current;
    const targetRound = cur.round_number;
    const requestId = `sync_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    syncAwaitingRef.current = true;
    syncActiveRequestIdRef.current = requestId;
    syncRequestedRoundRef.current = targetRound;
    syncRetryTimersRef.current = SYNC_RETRY_DELAYS_MS.map((delay) =>
      setTimeout(() => {
        if (!syncAwaitingRef.current || syncActiveRequestIdRef.current !== requestId) return;
        if (syncEpochRef.current !== reqEpoch) return;
        const latest = sessionRef.current;
        if (!latest || latest.status !== 'drawing' || latest.round_number !== targetRound) return;
        if (isPainterRef.current) {
          clearSyncRetryTimers();
          return;
        }
        sendBroadcast('DRAW:SYNC_REQ', { requestId, requesterId: userId, roundNumber: targetRound });
      }, delay)
    );
  }, [pairCode, userId, sendBroadcast, clearSyncRetryTimers]);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [canvasDimensions, setCanvasDimensions] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  // 严格按 4:3 黄金比例根据容器空间计算画布尺寸，保证多端绝对等比无变形
  const updateCanvasDimensions = useCallback(() => {
    // 关键：在结算浮层展示时直接冻结尺寸计算，防止移动端软键盘收起时引发多轮画布跳动
    if (sessionRef.current?.status === 'settled') return;

    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const targetRatio = 4 / 3;
    const padding = 10;
    const availW = Math.max(100, rect.width - padding);
    const availH = Math.max(100, rect.height - padding);

    let w = availW;
    let h = w / targetRatio;
    if (h > availH) {
      h = availH;
      w = h * targetRatio;
    }

    setCanvasDimensions({ width: Math.round(w), height: Math.round(h) });
  }, []);

  // 消息自动吸底
  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    if (!isLoading && !pairCode) {
      router.replace('/');
    }
  }, [isLoading, pairCode, router]);

  // 高清屏 (Retina / 2K+ 平板) 物理像素校准
  const calibrateCanvasResolution = useCallback(() => {
    // 关键：在结算浮层展示时直接冻结分辨率校准，杜绝 canvas.width 重置引发的黑白屏闪烁
    if (sessionRef.current?.status === 'settled') return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;

    if (rect.width > 0 && rect.height > 0) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(dpr, dpr);
    }
    redrawAll();
  }, []);

  // 窗口尺寸变更防抖监听（150ms 防抖，彻底消除手机端键盘弹出/收起过程中高频触发引起的剧烈卡顿与闪烁）
  useEffect(() => {
    updateCanvasDimensions();
    let resizeTimer: any = null;
    const handleResize = () => {
      if (sessionRef.current?.status === 'settled') return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        updateCanvasDimensions();
      }, 150);
    };
    window.addEventListener('resize', handleResize);
    return () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      window.removeEventListener('resize', handleResize);
    };
  }, [updateCanvasDimensions]);

  useEffect(() => {
    if (canvasDimensions.width > 0 && canvasDimensions.height > 0) {
      calibrateCanvasResolution();
    }
  }, [canvasDimensions, calibrateCanvasResolution]);

  // 当进入作画阶段时，自动执行物理尺寸校准（移除 settled 触发，避免结算时二次闪屏）
  useEffect(() => {
    if (session?.status === 'drawing') {
      const timer = setTimeout(() => {
        updateCanvasDimensions();
        calibrateCanvasResolution();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [session?.status, updateCanvasDimensions, calibrateCanvasResolution]);

  // 初始化或拉取现有对局
  const initOrFetchSession = useCallback(async () => {
    if (!pairCode) return;

    if (!isSupabaseConfigured) {
      const words = getRandomWords(4);
      setCandidateWords(words);
      const mockSession: DrawSession = {
        id: 'mock-draw-' + Date.now(),
        pair_code: pairCode,
        round_number: 1,
        status: 'word_selection',
        painter_id: userId,
        guesser_id: 'guest_user',
        word: '',
        category: '',
        hint: '',
        remaining_seconds: 120,
        winner_id: null,
        scores: { host: 0, guest: 0 },
        created_at: new Date().toISOString(),
        ended_at: null,
      };
      setSession(mockSession);
      return;
    }

    try {
      const { data: activeSession } = await supabase
        .from('draw_sessions')
        .select('*')
        .eq('pair_code', pairCode)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (activeSession) {
        // 自愈检测：若数据库中的旧画师身份无法匹配任何一端（旧版本残留），自动自愈将画师重置给房主
        const isRecognizedPainter =
          activeSession.painter_id === hostId ||
          activeSession.painter_id === guestId ||
          activeSession.painter_id.includes('host') ||
          activeSession.painter_id.includes('guest');

        let sessionObj = activeSession as DrawSession;
        if (!isRecognizedPainter && activeSession.status === 'word_selection') {
          sessionObj = {
            ...sessionObj,
            painter_id: hostId,
            guesser_id: guestId,
          };
          supabase
            .from('draw_sessions')
            .update({ painter_id: hostId, guesser_id: guestId })
            .eq('id', activeSession.id);
        }

        setSession(sessionObj);

        // 若当前处于作画中且数据库存有防刷新快照，直接本地预恢复画布
        if (
          sessionObj.status === 'drawing' &&
          Array.isArray(sessionObj.strokes_snapshot) &&
          sessionObj.strokes_snapshot.length > 0 &&
          strokeHistoryRef.current.length === 0
        ) {
          strokeHistoryRef.current = (sessionObj.strokes_snapshot as CompactStrokeTuple[]).map(
            decodeCompactStroke
          );
          setTimeout(() => redrawAll(), 90);
        }

        const { data: msgList } = await supabase
          .from('draw_messages')
          .select('*')
          .eq('session_id', activeSession.id)
          .order('created_at', { ascending: true });
        setMessages((msgList as DrawMessage[]) || []);
      } else {
        const partnerId = isHost
          ? (roomRef.current?.guest_user_id || guestId)
          : (roomRef.current?.host_user_id || hostId);
        const { data: newSession } = await supabase
          .from('draw_sessions')
          .insert({
            pair_code: pairCode,
            round_number: 1,
            status: 'word_selection',
            painter_id: userId,
            guesser_id: partnerId,
          })
          .select()
          .single();

        if (newSession) setSession(newSession as DrawSession);
      }
    } catch (e) {
      console.error('初始化你画我猜失败:', e);
    }
  }, [pairCode, userId, isHost, hostId, guestId]);

  useEffect(() => {
    initOrFetchSession();
  }, [initOrFetchSession, reconnectTick]);

  // 猜题方进入作画或重连时发起退避同步拉取
  useEffect(() => {
    if (!pairCode || !session || session.status !== 'drawing' || isPainter) {
      clearSyncRetryTimers();
      return;
    }
    requestSyncWithRetry();
    return () => clearSyncRetryTimers();
  }, [pairCode, session?.id, session?.status, session?.round_number, isPainter, reconnectTick, requestSyncWithRetry, clearSyncRetryTimers]);

  // 切回前台主动补拉画布
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => {
      if (document.visibilityState === 'visible' && sessionRef.current?.status === 'drawing' && !isPainterRef.current) {
        requestSyncWithRetry();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [requestSyncWithRetry]);

  // 胜利彩蛋轻量粒子动画（移动端专属调优：控制粒子数与生存周期，杜绝手机端 GPU 复合图层过载与闪烁）
  const triggerVictoryConfetti = useCallback(() => {
    soundEffects.playVictory();
    try {
      const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
      confetti({
        particleCount: isMobile ? 28 : 55,
        spread: 60,
        origin: { y: 0.5 },
        ticks: isMobile ? 65 : 120,
        disableForReducedMotion: true,
      });
    } catch (_) {}
  }, []);

  const refreshAIStatus = useCallback(() => {
    setAiModelName(getAIModelDisplayName(pairCode || undefined));
  }, [pairCode]);

  useEffect(() => {
    refreshAIStatus();
    if (typeof window === 'undefined') return;
    const handler = () => refreshAIStatus();
    window.addEventListener('duo_ai_config_updated', handler);
    return () => window.removeEventListener('duo_ai_config_updated', handler);
  }, [refreshAIStatus]);

  // 每局固定锁定 4 个候选词，避免组件渲染或重连时题目不断跳变
  useEffect(() => {
    if (candidateWords.length === 0) {
      const themeArg = selectedThemeRef.current === '全部' ? undefined : selectedThemeRef.current;
      const initial = getRandomWords(4, themeArg, usedWordNames);
      setCandidateWords(initial);
      setUsedWordNames((prev) => [...prev, ...initial.map((w) => w.name)]);
    }
  }, [candidateWords.length, usedWordNames]);

  const handleSelectTheme = (theme: string) => {
    if (theme === selectedTheme) return;
    aiWordsAbortRef.current?.abort();
    aiWordsAbortRef.current = null;
    setAiWordsLoading(false);
    setAiWordsError(null);
    setSelectedTheme(theme);
    const themeArg = theme === '全部' ? undefined : theme;
    const nextWords = getRandomWords(4, themeArg, usedWordNamesRef.current);
    setCandidateWords(nextWords);
    setUsedWordNames((prev) => [...prev, ...nextWords.map((w) => w.name)]);
    soundEffects.playPop();
  };

  // 主动换一批候选题目（携带分类并优先排除历史已出词条）
  const handleRefreshWords = () => {
    setAiWordsError(null);
    const themeArg = selectedTheme === '全部' ? undefined : selectedTheme;
    const nextWords = getRandomWords(4, themeArg, usedWordNames);
    setCandidateWords(nextWords);
    setUsedWordNames((prev) => [...prev, ...nextWords.map((w) => w.name)]);
    soundEffects.playPop();
  };

  // 调用大模型生成具象新词条（携带分类、历史排重、显式 pairCode 与取消控制）
  const handleGenerateAIWords = async () => {
    const effectivePairCode = pairCode || undefined;
    if (!isAIConfigured(effectivePairCode)) {
      setShowAISettings(true);
      return;
    }
    aiWordsAbortRef.current?.abort();
    const controller = new AbortController();
    aiWordsAbortRef.current = controller;

    setAiWordsError(null);
    setAiWordsLoading(true);
    try {
      const aiWords = await generateDrawWordCandidates({
        theme: selectedTheme,
        count: 4,
        excludeWords: usedWordNames,
        pairCode: effectivePairCode,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (aiWords && aiWords.length > 0) {
        const mapped: WordItem[] = aiWords.map((w, idx) => ({
          id: 'ai_draw_' + Date.now() + '_' + idx,
          name: w.name,
          theme: w.theme,
          difficulty: w.difficulty || 'easy',
          note: w.drawHint,
          drawHint: w.drawHint,
        }));
        setCandidateWords(mapped);
        setUsedWordNames((prev) => [...prev, ...mapped.map((m) => m.name)]);
        soundEffects.playDing();
      } else {
        setAiWordsError('AI 未返回新的候选词条，请重试');
      }
    } catch (err: any) {
      if (controller.signal.aborted || isUserAbortError(err)) return;
      setAiWordsError(err?.message || 'AI 题库生成失败');
    } finally {
      if (aiWordsAbortRef.current === controller) aiWordsAbortRef.current = null;
      if (!controller.signal.aborted) setAiWordsLoading(false);
    }
  };

  // 通过全局唯一房间通道订阅 DRAW:* 实时笔迹、状态与断线恢复同步
  useEffect(() => {
    if (!pairCode) return;

    const unsubStroke = onBroadcast('DRAW:STROKE', (payload: any) => {
      if (payload) handleRemoteStroke(payload);
    });

    const unsubGameState = onBroadcast('DRAW:GAME_STATE', (payload: any) => {
      if (!payload) return;
      if (payload.session) {
        const curSession = sessionRef.current;
        if (payload.session.status === 'settled') {
          if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
          snapshotDirtyRef.current = false;
          clearSyncRetryTimers();
        }
        if (
          payload.session.status === 'word_selection' ||
          payload.clearCanvas ||
          (curSession && payload.session.round_number !== curSession.round_number)
        ) {
          if (flushTimerRef.current) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
          if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
          snapshotDirtyRef.current = false;
          snapshotLastSavedAtRef.current = 0;
          strokeHistoryRef.current = [];
          strokeBufferRef.current = [];
          resetSyncState();
          setInputGuess('');
          const canvas = canvasRef.current;
          if (canvas) {
            const ctx = canvas.getContext('2d');
            const rect = canvas.getBoundingClientRect();
            if (ctx) ctx.clearRect(0, 0, rect.width, rect.height);
          }
        }
        setSession(payload.session);
      }
      if (payload.messages) setMessages(payload.messages);
      if (payload.event === 'CORRECT') {
        triggerVictoryConfetti();
      } else if (payload.event === 'DING') {
        soundEffects.playDing();
      }
    });

    // 仅画师响应 DRAW:SYNC_REQ 分片回传
    const unsubSyncReq = onBroadcast('DRAW:SYNC_REQ', async (payload: any) => {
      if (!isPainterRef.current) return;
      const cur = sessionRef.current;
      if (!cur || cur.status !== 'drawing') return;
      if (payload?.roundNumber && payload.roundNumber !== cur.round_number) return;
      const reqEpoch = syncEpochRef.current;
      const targetRound = cur.round_number;
      const requestId = typeof payload?.requestId === 'string' ? payload.requestId : undefined;
      const compactAll: CompactStrokeTuple[] = [];
      strokeHistoryRef.current.forEach((s) => {
        const t = encodeCompactStroke(s);
        if (t) compactAll.push(t);
      });
      if (compactAll.length === 0) {
        sendBroadcast('DRAW:SYNC_RES', { requestId, roundNumber: targetRound, chunkIndex: 0, totalChunks: 1, items: [] });
        return;
      }
      const CHUNK_SIZE = 80;
      const totalChunks = Math.ceil(compactAll.length / CHUNK_SIZE);
      for (let i = 0; i < totalChunks; i++) {
        if (!isPainterRef.current || syncEpochRef.current !== reqEpoch || sessionRef.current?.status !== 'drawing' || sessionRef.current?.round_number !== targetRound) return;
        sendBroadcast('DRAW:SYNC_RES', { requestId, roundNumber: targetRound, chunkIndex: i, totalChunks, items: compactAll.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE) });
        if (i < totalChunks - 1) await new Promise((r) => setTimeout(r, 50));
      }
    });

    const flushSyncRedraw = (expectedEpoch: number) => {
      if (syncRedrawTimerRef.current) { clearTimeout(syncRedrawTimerRef.current); syncRedrawTimerRef.current = null; }
      if (expectedEpoch !== syncEpochRef.current || syncStagingRef.current.length === 0) return;
      const seen = new Set<string>();
      const merged: DrawStrokePayload[] = [];
      const pushUnique = (s: DrawStrokePayload) => {
        const k = getStrokeDedupeKey(s);
        if (seen.has(k)) return;
        seen.add(k);
        merged.push(s);
      };
      syncStagingRef.current.forEach(pushUnique);
      strokeHistoryRef.current.forEach(pushUnique);
      syncStagingRef.current = [];
      syncStagingRequestIdRef.current = null;
      strokeHistoryRef.current = merged;
      redrawAll();
    };

    const unsubSyncRes = onBroadcast('DRAW:SYNC_RES', (payload: any) => {
      const cur = sessionRef.current;
      if (!cur || cur.status !== 'drawing') return;
      if (payload?.roundNumber && payload.roundNumber !== cur.round_number) return;
      if (!Array.isArray(payload?.items)) return;
      const reqId: string | null = typeof payload.requestId === 'string' ? payload.requestId : null;
      if (syncActiveRequestIdRef.current && reqId && reqId !== syncActiveRequestIdRef.current) return;
      if (syncAwaitingRef.current) clearSyncRetryTimers();
      if (payload.items.length === 0) return;
      const curEpoch = syncEpochRef.current;
      if ((payload.chunkIndex === 0 && (!reqId || reqId !== syncStagingRequestIdRef.current)) || syncStagingEpochRef.current !== curEpoch) {
        syncStagingRef.current = [];
        syncStagingRequestIdRef.current = reqId;
        syncStagingEpochRef.current = curEpoch;
      }
      const existing = new Set<string>([
        ...strokeHistoryRef.current.map(getStrokeDedupeKey),
        ...syncStagingRef.current.map(getStrokeDedupeKey),
      ]);
      const decoded = (payload.items as CompactStrokeTuple[])
        .filter((t) => {
          const k = `${t[0] || ''}:${t[3]},${t[4]}:${t[5]},${t[6]}`;
          if (existing.has(k)) return false;
          existing.add(k);
          return true;
        })
        .map(decodeCompactStroke);
      if (decoded.length > 0) syncStagingRef.current = [...syncStagingRef.current, ...decoded];
      const totalChunks = typeof payload.totalChunks === 'number' ? payload.totalChunks : 1;
      if (payload.chunkIndex >= totalChunks - 1) {
        flushSyncRedraw(curEpoch);
      } else {
        if (syncRedrawTimerRef.current) clearTimeout(syncRedrawTimerRef.current);
        syncRedrawTimerRef.current = setTimeout(() => flushSyncRedraw(curEpoch), 600);
      }
    });

    const unsubDb = onBroadcast('DB:DRAW_CHANGED', (evt: { table?: string; change?: any }) => {
      if (!evt?.table || !evt?.change) return;
      const { table, change } = evt;
      const row = change?.new;
      const curSession = sessionRef.current;

      if (table === 'draw_messages' && row?.id && curSession?.id === row.session_id) {
        setMessages((prev) => {
          if (prev.some((m) => m.id === row.id)) return prev;
          return [...prev, row as DrawMessage];
        });
        return;
      }

      if (table === 'draw_sessions' && row?.id) {
        const curScores = (curSession?.scores || {}) as any;
        const nextScores = (row.scores || {}) as any;
        const changed =
          !curSession ||
          curSession.id !== row.id ||
          curSession.status !== row.status ||
          curSession.painter_id !== row.painter_id ||
          curSession.guesser_id !== row.guesser_id ||
          curSession.word !== row.word ||
          curSession.winner_id !== row.winner_id ||
          curSession.round_number !== row.round_number ||
          curScores.host !== nextScores.host ||
          curScores.guest !== nextScores.guest ||
          curScores.round_start_time !== nextScores.round_start_time;
        if (!changed) return;

        if (dbSyncTimerRef.current) clearTimeout(dbSyncTimerRef.current);
        dbSyncTimerRef.current = setTimeout(() => {
          dbSyncTimerRef.current = null;
          initOrFetchSession();
        }, 450);
      }
    });

    return () => {
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (syncRedrawTimerRef.current) clearTimeout(syncRedrawTimerRef.current);
      clearSyncRetryTimers();
      if (dbSyncTimerRef.current) {
        clearTimeout(dbSyncTimerRef.current);
        dbSyncTimerRef.current = null;
      }
      unsubStroke();
      unsubGameState();
      unsubSyncReq();
      unsubSyncRes();
      unsubDb();
    };
  }, [pairCode, onBroadcast, sendBroadcast, triggerVictoryConfetti, initOrFetchSession, clearSyncRetryTimers, resetSyncState]);

  // 笔迹微批次聚合发射：将 35ms 内的高频笔迹压缩为紧凑元组数组 c_batch，体积减小约 65%~70%
  const flushStrokes = useCallback(() => {
    if (strokeBufferRef.current.length === 0) return;
    const strokesToSend = [...strokeBufferRef.current];
    strokeBufferRef.current = [];
    if (!pairCode) return;

    const compactItems: CompactStrokeTuple[] = [];
    const nonDrawItems: DrawStrokePayload[] = [];

    strokesToSend.forEach((s) => {
      const t = encodeCompactStroke(s);
      if (t) {
        compactItems.push(t);
      } else {
        nonDrawItems.push(s);
      }
    });

    if (compactItems.length > 0) {
      sendBroadcast('DRAW:STROKE', {
        type: 'c_batch',
        items: compactItems,
      });
    }

    nonDrawItems.forEach((item) => {
      sendBroadcast('DRAW:STROKE', item);
    });
  }, [pairCode, sendBroadcast]);

  const queueStroke = useCallback(
    (stroke: DrawStrokePayload) => {
      if (!pairCode) return;
      strokeHistoryRef.current.push(stroke);
      strokeBufferRef.current.push(stroke);

      // 启动固定 45ms (~22fps) 微批次聚合，为 30fps 限流留出安全余量
      if (!flushTimerRef.current) {
        flushTimerRef.current = setTimeout(() => {
          flushTimerRef.current = null;
          flushStrokes();
        }, 45);
      }
    },
    [flushStrokes, pairCode]
  );

  const persistSnapshotNow = useCallback(async () => {
    if (!isSupabaseConfigured || !pairCode || !isPainterRef.current) return;
    const cur = sessionRef.current;
    if (!cur || cur.status !== 'drawing' || !isValidUuid(cur.id)) return;
    snapshotLastSavedAtRef.current = Date.now();
    snapshotDirtyRef.current = false;
    const compactAll: CompactStrokeTuple[] = [];
    strokeHistoryRef.current.forEach((s) => {
      const t = encodeCompactStroke(s);
      if (t) compactAll.push(t);
    });
    try {
      await supabase.from('draw_sessions').update({ strokes_snapshot: compactAll }).eq('id', cur.id);
    } catch (err) {
      console.warn('保存画布快照异常:', err);
    }
  }, [pairCode]);

  // 1.2s 节流 + 防抖持久化快照（连续作画至少每 1.2s 落库一次）
  const scheduleSnapshotSave = useCallback(() => {
    if (!isSupabaseConfigured || !pairCode || !isPainterRef.current) return;
    snapshotDirtyRef.current = true;
    const elapsed = Date.now() - snapshotLastSavedAtRef.current;
    if (elapsed >= SNAPSHOT_INTERVAL_MS) {
      if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
      void persistSnapshotNow();
      return;
    }
    if (snapshotTimerRef.current) return;
    snapshotTimerRef.current = setTimeout(() => {
      snapshotTimerRef.current = null;
      if (snapshotDirtyRef.current) void persistSnapshotNow();
    }, Math.max(50, SNAPSHOT_INTERVAL_MS - elapsed));
  }, [pairCode, persistSnapshotNow]);

  const broadcastImmediate = useCallback(
    (stroke: DrawStrokePayload) => {
      if (!pairCode) return;
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      flushStrokes();
      sendBroadcast('DRAW:STROKE', stroke);
    },
    [flushStrokes, pairCode, sendBroadcast]
  );

  const broadcastState = (
    nextSession: DrawSession,
    nextMessages: DrawMessage[],
    event?: 'CORRECT' | 'DING',
    clearCanvas?: boolean
  ) => {
    if (!pairCode) return;
    sendBroadcast('DRAW:GAME_STATE', {
      session: nextSession,
      messages: nextMessages,
      event,
      clearCanvas,
    });
  };

  // 画布坐标重放（0~10000 整型归一化坐标映射回真实画布尺寸）
  const drawSegmentOnCtx = (
    ctx: CanvasRenderingContext2D,
    rect: DOMRect,
    stroke: DrawStrokePayload
  ) => {
    if (stroke.type !== 'draw' || !stroke.from || !stroke.to) return;
    const toX = (v: number) => (v / 10000) * rect.width;
    const toY = (v: number) => (v / 10000) * rect.height;

    const x1 = toX(stroke.from.x), y1 = toY(stroke.from.y);
    const x2 = toX(stroke.to.x), y2 = toY(stroke.to.y);
    const color = stroke.color || '#0f172a';
    const lw = Math.max(1, stroke.size || 4);
    const nearZero = (x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1) < 0.25;
    const curved = stroke.control
      ? (toX(stroke.control.x) - x1) ** 2 + (toY(stroke.control.y) - y1) ** 2 >= 0.25
      : false;
    if (nearZero && !curved) {
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(x1, y1, Math.max(0.75, lw / 2), 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.moveTo(x1, y1);
    if (stroke.control) {
      ctx.quadraticCurveTo(toX(stroke.control.x), toY(stroke.control.y), x2, y2);
    } else {
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  };

  const redrawAll = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();

    ctx.clearRect(0, 0, rect.width, rect.height);

    strokeHistoryRef.current.forEach((stroke) => {
      drawSegmentOnCtx(ctx, rect, stroke);
    });
  };

  const handleRemoteStroke = (stroke: DrawStrokePayload | { type: 'c_batch'; items: CompactStrokeTuple[] }) => {
    if (stroke.type === 'c_batch' && Array.isArray((stroke as any).items)) {
      const decodedStrokes = ((stroke as any).items as CompactStrokeTuple[]).map(decodeCompactStroke);
      handleRemoteStroke({ type: 'batch', strokes: decodedStrokes });
      return;
    }

    const stdStroke = stroke as DrawStrokePayload;
    if (stdStroke.type === 'batch' && stdStroke.strokes) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const rect = canvas.getBoundingClientRect();

      stdStroke.strokes.forEach((s) => {
        if (s.type === 'draw' && s.from && s.to) {
          drawSegmentOnCtx(ctx, rect, s);
          strokeHistoryRef.current.push(s);
        } else if (s.type === 'clear') {
          ctx.clearRect(0, 0, rect.width, rect.height);
          strokeHistoryRef.current = [];
          resetSyncState();
        } else if (s.type === 'undo') {
          if (s.strokeId) {
            strokeHistoryRef.current = strokeHistoryRef.current.filter(
              (item) => item.strokeId !== s.strokeId
            );
          } else {
            strokeHistoryRef.current.pop();
          }
          redrawAll();
        }
      });
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();

    if (stdStroke.type === 'clear') {
      ctx.clearRect(0, 0, rect.width, rect.height);
      strokeHistoryRef.current = [];
      resetSyncState();
      return;
    }

    if (stdStroke.type === 'undo') {
      if (stdStroke.strokeId) {
        strokeHistoryRef.current = strokeHistoryRef.current.filter(
          (s) => s.strokeId !== stdStroke.strokeId
        );
      } else {
        strokeHistoryRef.current.pop();
      }
      redrawAll();
      return;
    }

    if (stdStroke.type === 'draw' && stdStroke.from && stdStroke.to) {
      drawSegmentOnCtx(ctx, rect, stdStroke);
      strokeHistoryRef.current.push(stdStroke);
    }
  };

  // 精准映射 CSS 坐标为 0 ~ 10000 整型归一化比例（压缩 JSON 体积约 35%）
  const getNormalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>): DrawStrokePoint | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();

    const rawX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const rawY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return {
      x: Math.round(rawX * 10000),
      y: Math.round(rawY * 10000),
    };
  };

  // Pointer Events 平板触控笔与防误触处理
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isPainter || session?.status !== 'drawing') return;
    if (e.isPrimary === false) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      if (typeof canvas.setPointerCapture === 'function' && e.pointerId !== undefined) {
        canvas.setPointerCapture(e.pointerId);
      }
    } catch (_) {}

    const point = getNormalizedPoint(e);
    if (!point) return;

    const strokeId = 's_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
    currentStrokeIdRef.current = strokeId;
    isDrawingRef.current = true;
    lastPointRef.current = point;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !isPainter || session?.status !== 'drawing') return;
    if (e.isPrimary === false) return;
    const currentPoint = getNormalizedPoint(e);
    if (!currentPoint || !lastPointRef.current) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();

    // 过滤无意义微小位移（平方小于 8px 时忽略，大幅削减高刷触控产生的冗余包，降低传输延迟）
    const dx = ((currentPoint.x - lastPointRef.current.x) / 10000) * rect.width;
    const dy = ((currentPoint.y - lastPointRef.current.y) / 10000) * rect.height;
    if (dx * dx + dy * dy < 2) return;

    const currentColor = isEraser ? '#ffffff' : brushColor;
    const currentSize = isEraser ? brushSize * 2 : brushSize;

    // 中点二次贝塞尔平滑滤波（保持 0 ~ 10000 整型）
    const midPoint: DrawStrokePoint = {
      x: Math.round((lastPointRef.current.x + currentPoint.x) / 2),
      y: Math.round((lastPointRef.current.y + currentPoint.y) / 2),
    };

    const strokePayload: DrawStrokePayload = {
      type: 'draw',
      strokeId: currentStrokeIdRef.current || undefined,
      color: currentColor,
      size: currentSize,
      from: lastPointRef.current,
      to: midPoint,
      control: lastPointRef.current,
    };

    drawSegmentOnCtx(ctx, rect, strokePayload);
    queueStroke(strokePayload);
    scheduleSnapshotSave();

    lastPointRef.current = midPoint;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // 处理单击点按画点情况
    if (isDrawingRef.current && lastPointRef.current && currentStrokeIdRef.current) {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const rect = canvas.getBoundingClientRect();
        if (ctx) {
          const currentColor = isEraser ? '#ffffff' : brushColor;
          const currentSize = isEraser ? brushSize * 2 : brushSize;
          ctx.fillStyle = currentColor;
          ctx.beginPath();
          ctx.arc(
            (lastPointRef.current.x / 10000) * rect.width,
            (lastPointRef.current.y / 10000) * rect.height,
            Math.max(0.75, currentSize / 2),
            0,
            Math.PI * 2
          );
          ctx.fill();

          const dotPayload: DrawStrokePayload = {
            type: 'draw',
            strokeId: currentStrokeIdRef.current,
            color: currentColor,
            size: currentSize,
            from: lastPointRef.current,
            to: lastPointRef.current,
          };
          queueStroke(dotPayload);
        }
      }
    }

    // 抬笔立即发射剩余点位并触发快照保存
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    flushStrokes();
    scheduleSnapshotSave();

    isDrawingRef.current = false;
    lastPointRef.current = null;
    currentStrokeIdRef.current = null;
    try {
      if (typeof canvasRef.current?.releasePointerCapture === 'function' && e.pointerId !== undefined) {
        canvasRef.current.releasePointerCapture(e.pointerId);
      }
    } catch (err) {}
  };

  // 清空画板
  const handleConfirmClear = () => {
    if (!isPainter) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    if (ctx) ctx.clearRect(0, 0, rect.width, rect.height);
    if (flushTimerRef.current) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
    if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
    snapshotDirtyRef.current = false;
    snapshotLastSavedAtRef.current = 0;
    strokeHistoryRef.current = [];
    strokeBufferRef.current = [];
    resetSyncState();
    broadcastImmediate({ type: 'clear' });
    scheduleSnapshotSave();
    setShowClearConfirm(false);
  };

  // 撤销上一笔（按完整笔划 strokeId 批量移除，瞬时可见撤回效果）
  const handleUndo = () => {
    if (!isPainter || strokeHistoryRef.current.length === 0) return;

    // 寻找末尾最后一个有效的 strokeId
    let targetStrokeId: string | undefined;
    for (let i = strokeHistoryRef.current.length - 1; i >= 0; i--) {
      if (strokeHistoryRef.current[i].strokeId) {
        targetStrokeId = strokeHistoryRef.current[i].strokeId;
        break;
      }
    }

    if (targetStrokeId) {
      strokeHistoryRef.current = strokeHistoryRef.current.filter(
        (s) => s.strokeId !== targetStrokeId
      );
      redrawAll();
      broadcastImmediate({ type: 'undo', strokeId: targetStrokeId });
      scheduleSnapshotSave();
    } else {
      // 容错兜底
      strokeHistoryRef.current.pop();
      redrawAll();
      broadcastImmediate({ type: 'undo' });
      scheduleSnapshotSave();
    }
  };

  // 120 秒高精度绝对时间同步倒计时（彻底解决退出重进重置为 120 秒及双端时间不同步的问题）
  const getRemainingSeconds = useCallback((currSession: DrawSession | null): number => {
    if (!currSession || currSession.status !== 'drawing') return 120;
    const start =
      (currSession.scores as any)?.round_start_time ||
      (currSession.created_at ? new Date(currSession.created_at).getTime() : Date.now());
    const elapsed = Math.floor((Date.now() - start) / 1000);
    return Math.max(0, 120 - elapsed);
  }, []);

  useEffect(() => {
    if (session?.status !== 'drawing') return;
    setRemainingTime(getRemainingSeconds(session));

    const timer = setInterval(() => {
      const left = getRemainingSeconds(session);
      setRemainingTime(left);
      if (left <= 0) {
        clearInterval(timer);
        if (isPainter) {
          handleTimeUp();
        }
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [session?.status, (session?.scores as any)?.round_start_time, getRemainingSeconds, isPainter]);

  const handleTimeUp = async () => {
    const cur = sessionRef.current || session;
    if (!cur || cur.status === 'settled') return;
    if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
    snapshotDirtyRef.current = false;
    clearSyncRetryTimers();
    const endedAt = new Date().toISOString();
    const nextSession: DrawSession = {
      ...cur,
      status: 'settled',
      ended_at: endedAt,
    };
    setSession(nextSession);
    broadcastState(nextSession, messages);

    if (isSupabaseConfigured && isValidUuid(cur.id)) {
      const { error } = await supabase
        .from('draw_sessions')
        .update({
          status: 'settled',
          ended_at: endedAt,
          strokes_snapshot: null,
        })
        .eq('id', cur.id);
      if (error) console.warn('超时结算写入失败:', error.message);
    }
  };

  // 重新开始第 1 局对决
  const handleRestartGame = async () => {
    if (!pairCode) return;
    const restartedSession: DrawSession = {
      id: createUuid(),
      pair_code: pairCode,
      round_number: 1,
      status: 'word_selection',
      painter_id: hostId,
      guesser_id: guestId,
      word: '',
      category: '',
      hint: '',
      remaining_seconds: 120,
      winner_id: null,
      scores: { host: 0, guest: 0 },
      created_at: new Date().toISOString(),
      ended_at: null,
    };

    if (flushTimerRef.current) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
    if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
    snapshotDirtyRef.current = false;
    snapshotLastSavedAtRef.current = 0;
    strokeHistoryRef.current = [];
    strokeBufferRef.current = [];
    resetSyncState();
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const rect = canvas.getBoundingClientRect();
      if (ctx) ctx.clearRect(0, 0, rect.width, rect.height);
    }

    aiWordsAbortRef.current?.abort();
    aiWordsAbortRef.current = null;
    setAiWordsLoading(false);
    setAiWordsError(null);
    const restartedWords = getRandomWords(
      4,
      selectedTheme === '全部' ? undefined : selectedTheme,
      usedWordNames
    );
    setSession(restartedSession);
    setMessages([]);
    setInputGuess('');
    setCandidateWords(restartedWords);
    setUsedWordNames((prev) => [...prev, ...restartedWords.map((w) => w.name)]);
    soundEffects.playPop();

    broadcastState(restartedSession, [], 'DING', true);

    if (isSupabaseConfigured) {
      const { error } = await supabase.from('draw_sessions').insert({
        id: restartedSession.id,
        pair_code: pairCode,
        round_number: 1,
        status: 'word_selection',
        painter_id: hostId,
        guesser_id: guestId,
        scores: { host: 0, guest: 0 },
      });
      if (error) console.warn('重开你画我猜失败:', error.message);
    }
  };

  // 强制切换画师身份（彻底解决两端互相等待死锁，给用户一键脱困能力）
  const handleTakeOverPainter = async () => {
    if (!session || !pairCode) return;
    const newPainterId = userId;
    const newGuesserId = isHost ? guestId : hostId;
    const nextSession: DrawSession = {
      ...session,
      status: 'word_selection',
      painter_id: newPainterId,
      guesser_id: newGuesserId,
      word: '',
      category: '',
      hint: '',
    };
    aiWordsAbortRef.current?.abort();
    aiWordsAbortRef.current = null;
    setAiWordsLoading(false);
    setAiWordsError(null);
    const takeoverWords = getRandomWords(
      4,
      selectedTheme === '全部' ? undefined : selectedTheme,
      usedWordNames
    );
    resetSyncState();
    setSession(nextSession);
    setInputGuess('');
    setCandidateWords(takeoverWords);
    setUsedWordNames((prev) => [...prev, ...takeoverWords.map((w) => w.name)]);
    soundEffects.playDing();
    broadcastState(nextSession, messages, 'DING');

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error } = await supabase
        .from('draw_sessions')
        .update({
          status: 'word_selection',
          painter_id: newPainterId,
          guesser_id: newGuesserId,
          word: '',
          category: '',
          hint: '',
        })
        .eq('id', session.id);
      if (error) console.warn('切换画师写入失败:', error.message);
    }
  };

  // 画师选题
  const handleSelectWord = async (word: WordItem) => {
    if (!session) return;
    const roundStartTime = Date.now();
    const nextSession: DrawSession = {
      ...session,
      status: 'drawing',
      word: word.name,
      category: word.theme,
      hint: word.drawHint || `一种常见的${word.theme}`,
      remaining_seconds: 120,
      scores: {
        ...(session.scores || { host: 0, guest: 0 }),
        round_start_time: roundStartTime,
      },
    };

    if (flushTimerRef.current) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
    if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
    snapshotDirtyRef.current = false;
    snapshotLastSavedAtRef.current = 0;
    strokeHistoryRef.current = [];
    strokeBufferRef.current = [];
    resetSyncState();
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const rect = canvas.getBoundingClientRect();
      if (ctx) ctx.clearRect(0, 0, rect.width, rect.height);
    }

    setSession(nextSession);
    setInputGuess('');
    setRemainingTime(120);

    const startMsg: DrawMessage = {
      id: createUuid(),
      pair_code: pairCode || '',
      session_id: session.id,
      sender_id: 'system',
      sender_nickname: '系统',
      message: '竞猜开始（120s）',
      is_system: true,
      is_correct: false,
      created_at: new Date().toISOString(),
    };
    const nextMsgs = [...messages, startMsg];
    setMessages(nextMsgs);

    broadcastState(nextSession, nextMsgs, 'DING', true);

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error: sErr } = await supabase
        .from('draw_sessions')
        .update({
          status: 'drawing',
          word: word.name,
          category: word.theme,
          hint: word.drawHint || `一种常见的${word.theme}`,
          remaining_seconds: 120,
          scores: nextSession.scores,
          strokes_snapshot: [],
        })
        .eq('id', session.id);
      if (sErr) console.warn('选词更新失败:', sErr.message);
      const { error: mErr } = await supabase.from('draw_messages').insert({
        id: startMsg.id,
        pair_code: pairCode,
        session_id: session.id,
        sender_id: 'system',
        sender_nickname: '系统',
        message: startMsg.message,
        is_system: true,
      });
      if (mErr) console.warn('写入系统开局消息失败:', mErr.message);
    }
  };

  // 发送消息或竞猜
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = inputGuess.trim();
    if (!text || !session) return;

    const isCorrect = text === session.word && !isPainter;
    const newMsg: DrawMessage = {
      id: createUuid(),
      pair_code: pairCode || '',
      session_id: session.id,
      sender_id: userId,
      sender_nickname: nickname,
      message: text,
      is_system: false,
      is_correct: isCorrect,
      created_at: new Date().toISOString(),
    };

    const nextMsgs = [...messages, newMsg];
    let nextSession = { ...session };

    if (isCorrect) {
      if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
      snapshotDirtyRef.current = false;
      clearSyncRetryTimers();
      // 1. 立即失焦手机端软键盘，杜绝键盘收起动画与 fixed 结算浮层冲突引起卡顿与视口跳动
      if (typeof document !== 'undefined') {
        (document.activeElement as HTMLElement)?.blur();
      }

      nextSession.status = 'settled';
      nextSession.winner_id = userId;
      nextSession.ended_at = new Date().toISOString();
      const currentHostScore = session.scores?.host || 0;
      const currentGuestScore = session.scores?.guest || 0;
      nextSession.scores = {
        ...session.scores,
        host: isHost ? currentHostScore + 10 : currentHostScore,
        guest: !isHost ? currentGuestScore + 10 : currentGuestScore,
      };

      const systemWinMsg: DrawMessage = {
        id: createUuid(),
        pair_code: pairCode || '',
        session_id: session.id,
        sender_id: 'system',
        sender_nickname: '系统',
        message: `${nickname} 猜中「${session.word}」+10`,
        is_system: true,
        is_correct: true,
        created_at: new Date().toISOString(),
      };
      nextMsgs.push(systemWinMsg);

      triggerVictoryConfetti();
    }

    setMessages(nextMsgs);
    setSession(nextSession);
    setInputGuess('');

    broadcastState(nextSession, nextMsgs, isCorrect ? 'CORRECT' : 'DING');

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error: mErr } = await supabase.from('draw_messages').insert({
        id: newMsg.id,
        pair_code: pairCode,
        session_id: session.id,
        sender_id: userId,
        sender_nickname: nickname,
        message: text,
        is_correct: isCorrect,
      });
      if (mErr) console.warn('写入竞猜消息失败:', mErr.message);

      if (isCorrect) {
        const { error: sErr } = await supabase
          .from('draw_sessions')
          .update({
            status: 'settled',
            winner_id: userId,
            scores: nextSession.scores,
            ended_at: nextSession.ended_at,
            strokes_snapshot: null,
          })
          .eq('id', session.id);
        if (sErr) console.warn('更新猜中结算失败:', sErr.message);
      }
    }
  };

  // 下一轮对决（彻底修复身份互换后两端均卡在“等待对方挑选题目”的严重 bug）
  const handleStartNextRound = async (swapRoles: boolean) => {
    if (!session || !pairCode) return;

    // 严谨计算上一轮画师究竟是房主还是队员
    const lastPainterIsHost =
      session.painter_id.includes('host') ||
      (session.painter_id === userId ? isHost : !isHost);

    const nextPainter = swapRoles
      ? (lastPainterIsHost ? guestId : hostId)
      : (lastPainterIsHost ? hostId : guestId);
    const nextGuesser = nextPainter === hostId ? guestId : hostId;

    const nextRound = (session.round_number || 1) + 1;
    const nextSession: DrawSession = {
      id: createUuid(),
      pair_code: pairCode,
      round_number: nextRound,
      status: 'word_selection',
      painter_id: nextPainter,
      guesser_id: nextGuesser,
      word: '',
      category: '',
      hint: '',
      remaining_seconds: 120,
      winner_id: null,
      scores: session.scores || { host: 0, guest: 0 },
      created_at: new Date().toISOString(),
      ended_at: null,
    };

    if (flushTimerRef.current) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
    if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
    snapshotDirtyRef.current = false;
    snapshotLastSavedAtRef.current = 0;
    strokeHistoryRef.current = [];
    strokeBufferRef.current = [];
    resetSyncState();
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const rect = canvas.getBoundingClientRect();
      if (ctx) ctx.clearRect(0, 0, rect.width, rect.height);
    }

    aiWordsAbortRef.current?.abort();
    aiWordsAbortRef.current = null;
    setAiWordsLoading(false);
    setAiWordsError(null);
    const nextRoundWords = getRandomWords(
      4,
      selectedTheme === '全部' ? undefined : selectedTheme,
      usedWordNames
    );
    setSession(nextSession);
    setMessages([]);
    setInputGuess('');
    setCandidateWords(nextRoundWords);
    setUsedWordNames((prev) => [...prev, ...nextRoundWords.map((w) => w.name)]);

    broadcastState(nextSession, [], 'DING', true);

    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('draw_sessions')
        .insert({
          id: nextSession.id,
          pair_code: pairCode,
          round_number: nextRound,
          status: 'word_selection',
          painter_id: nextPainter,
          guesser_id: nextGuesser,
          scores: session.scores || { host: 0, guest: 0 },
        })
        .select()
        .single();
      if (error) console.warn('开启下一轮你画我猜失败:', error.message);
      if (data) setSession(data as DrawSession);
    }
  };

  const getGuesserWordMask = () => {
    if (!session?.word) return '选词中...';
    if (session.status === 'settled') return session.word;
    const len = session.word.length;
    if (remainingTime > 60) {
      // 刚开始的时候只告诉字数
      return `${Array(len).fill('_').join(' ')} (${len}字)`;
    }
    // 60秒后再告诉类别，仅此而已
    return `${session.category || '日常'} · ${Array(len).fill('_').join(' ')} (${len}字)`;
  };

  if (isLoading || !pairCode) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-slate-300 border-t-blue-600 animate-spin" />
        <p className="text-xs text-slate-500 font-mono">加载中...</p>
      </div>
    );
  }

  return (
    <div className="h-[calc(100dvh-2.75rem-env(safe-area-inset-top))] sm:h-[calc(100dvh-3rem-env(safe-area-inset-top))] w-full min-w-0 max-w-6xl mx-auto px-2 sm:px-4 py-1.5 flex flex-col justify-between space-y-1.5 overflow-hidden">
      {/* 极简紧凑顶部栏：支持手机两行自适应，防止内容拥挤 */}
      <div className="bg-white rounded-xl px-2.5 sm:px-3 py-1.5 border border-[#BDC6E3] shadow-xs flex flex-wrap items-center justify-between gap-y-1.5 gap-x-2 shrink-0">
        {/* 左侧：局数徽章 + 角色状态 */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <span className="px-2 py-0.5 rounded-md bg-[#545E79] text-white font-mono font-bold text-xs shadow-xs">
            R{session?.round_number || 1}
          </span>
          <span className="text-xs font-semibold text-[#2C3345] flex items-center gap-1">
            {session?.status === 'settled' ? (
              <span className="text-[#545E79] flex items-center gap-1 font-bold">
                🏁 已结算
              </span>
            ) : session?.status === 'word_selection' ? (
              <span className="text-[#545E79] flex items-center gap-1 font-bold">
                {isPainter ? '📝 选词中' : '⏳ 等待选词'}
              </span>
            ) : isPainter ? (
              <span className="text-[#545E79] flex items-center gap-1 font-bold">
                <Palette className="w-3.5 h-3.5 text-[#545E79]" /> 作画中
              </span>
            ) : (
              <span className="text-[#487265] flex items-center gap-1 font-bold">
                👀 竞猜中
              </span>
            )}
          </span>
        </div>

        {/* 右侧：AI设置 + 重新开始 + 倒计时 + 退出 */}
        <div className="flex items-center gap-1.5 sm:gap-2 order-2 sm:order-3">
          {/* AI 密钥设置按钮 */}
          <button
            type="button"
            onClick={() => setShowAISettings(true)}
            className="px-2 sm:px-2.5 py-1 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#545E79] hover:text-[#2C3345] text-xs font-semibold flex items-center gap-1 transition-all active:scale-95 border border-[#BDC6E3]/60 shadow-2xs min-w-0"
            title={`AI: ${aiModelName}`}
          >
            <Settings className="w-3.5 h-3.5 shrink-0" />
            <span className="text-[11px] sm:text-xs max-w-[120px] sm:max-w-[160px] truncate">
              AI: {aiModelName}
            </span>
          </button>

          {/* 重新开始按钮 */}
          <button
            type="button"
            onClick={handleRestartGame}
            className="px-2 sm:px-2.5 py-1 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#545E79] hover:text-[#2C3345] text-xs font-semibold flex items-center gap-1 transition-all active:scale-95 border border-[#BDC6E3]/60"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[#545E79]" />
            <span className="text-[11px] sm:text-xs">重新开始</span>
          </button>

          {session?.status === 'drawing' && (
            <div
              className={`flex items-center gap-1 px-2 sm:px-2.5 py-0.5 rounded-lg text-xs font-bold font-mono transition-colors ${
                remainingTime <= 30
                  ? 'bg-rose-500 text-white animate-pulse'
                  : 'bg-[#545E79] text-white'
              }`}
            >
              <Timer className="w-3.5 h-3.5 text-[#D8E2FD]" />
              <span>{remainingTime}s</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => router.push('/lobby')}
            className="px-2 py-0.5 rounded-lg text-[#64708F] hover:text-[#2C3345] hover:bg-[#EEF3FD] transition-colors text-xs touch-manipulation select-none cursor-pointer"
          >
            退出
          </button>
        </div>

        {/* 题目胶囊（开局仅显示字数，60s后仅显示分类）手机端放第二行，大屏居中 */}
        <div className="order-3 sm:order-2 w-full sm:w-auto px-2.5 sm:px-3 py-1 sm:py-0.5 rounded-lg bg-[#EEF3FD] border border-[#BDC6E3] flex items-center justify-center sm:justify-start gap-1.5 shadow-inner">
          <span className="text-[10px] text-[#64708F] font-mono font-medium">题目:</span>
          <span className="text-xs font-bold text-[#2C3345] font-mono tracking-wider truncate">
            {isPainter ? session?.word || '选词中...' : getGuesserWordMask()}
          </span>
        </div>
      </div>

      {/* 阶段 1：画师挑选词条 */}
      {session?.status === 'word_selection' && (
        <div className="bg-white rounded-2xl p-6 md:p-10 border border-[#BDC6E3] shadow-sm flex-1 flex flex-col justify-center">
          {isPainter ? (
            <div className="space-y-4 max-w-md mx-auto text-center">
              <div className="w-10 h-10 rounded-xl bg-[#EEF3FD] text-[#545E79] mx-auto flex items-center justify-center border border-[#BDC6E3]">
                <Palette className="w-5 h-5" />
              </div>
              <h2 className="text-base font-bold text-[#2C3345]">选择作画词条</h2>

              {/* 分类筛选标签 */}
              <div className="flex flex-wrap gap-1.5 justify-center">
                {THEMES.map((theme) => (
                  <button
                    key={theme}
                    type="button"
                    onClick={() => handleSelectTheme(theme)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                      selectedTheme === theme
                        ? 'bg-[#545E79] text-white shadow-xs'
                        : 'bg-[#EEF3FD] text-[#545E79] hover:bg-[#D8E2FD] border border-[#BDC6E3]/60'
                    }`}
                  >
                    {theme}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                {candidateWords.map((word) => (
                  <button
                    key={word.id}
                    onClick={() => handleSelectWord(word)}
                    className="p-3.5 rounded-xl bg-[#F7FAFE] hover:bg-[#EEF3FD] border border-[#BDC6E3] hover:border-[#545E79] text-left transition-all shadow-xs group min-w-0"
                  >
                    <span className="text-xs font-bold text-[#2C3345] group-hover:text-[#545E79] block">
                      {word.name}
                    </span>
                    <span className="text-[10px] text-[#64708F] mt-0.5 block">
                      {word.theme}
                    </span>
                    {word.drawHint && (
                      <span
                        className="text-[10px] text-[#545E79]/80 mt-1 block truncate"
                        title={word.drawHint}
                      >
                        提示：{word.drawHint}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              {/* 换词与 AI 灵感题库操作栏 */}
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleRefreshWords}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#BDC6E3] hover:border-[#545E79] bg-[#EEF3FD] hover:bg-white text-xs text-[#545E79] hover:text-[#2C3345] font-medium transition-all shadow-xs active:scale-95"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#545E79]" />
                  <span>换一批</span>
                </button>

                <button
                  type="button"
                  onClick={handleGenerateAIWords}
                  disabled={aiWordsLoading}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-medium transition-all shadow-2xs active:scale-95"
                >
                  {aiWordsLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-[#D8E2FD]" />
                  )}
                  <span>{aiWordsLoading ? '生成中...' : 'AI 题库'}</span>
                </button>
                {aiWordsLoading && (
                  <button
                    type="button"
                    onClick={() => {
                      aiWordsAbortRef.current?.abort();
                      aiWordsAbortRef.current = null;
                      setAiWordsLoading(false);
                    }}
                    className="inline-flex items-center px-3 py-2 rounded-xl border border-[#BDC6E3] text-[#545E79] hover:bg-slate-50 text-xs font-medium"
                  >
                    取消
                  </button>
                )}
              </div>

              {aiWordsError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-700 flex flex-wrap items-center justify-between gap-2 text-left">
                  <span className="flex items-start gap-1.5 min-w-0 flex-1 break-words">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{aiWordsError}</span>
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleGenerateAIWords}
                      className="px-2 py-0.5 rounded-md bg-white border border-rose-200 text-rose-700 hover:bg-rose-100 font-semibold"
                    >
                      重试
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAISettings(true)}
                      className="px-2 py-0.5 rounded-md bg-white border border-[#BDC6E3] text-[#545E79] hover:bg-[#EEF3FD] font-semibold"
                    >
                      AI 设置
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="py-12 sm:py-16 text-center space-y-4 max-w-sm mx-auto">
              <div className="w-12 h-12 mx-auto rounded-xl bg-[#EEF3FD] text-[#545E79] flex items-center justify-center shadow-xs border border-[#BDC6E3]">
                <Sparkles className="w-6 h-6 text-[#545E79]" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#2C3345]">
                  {partnerNickname} 正在选词...
                </h3>
              </div>

              {/* 一键摆脱死锁与强制切换/重置操作区 */}
              <div className="flex flex-col sm:flex-row gap-2 pt-2 justify-center">
                <button
                  type="button"
                  onClick={handleTakeOverPainter}
                  className="px-4 py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white font-semibold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 active:scale-95 touch-manipulation cursor-pointer"
                >
                  <Palette className="w-3.5 h-3.5" />
                  <span>换我来画</span>
                </button>
                <button
                  type="button"
                  onClick={handleRestartGame}
                  className="px-4 py-2.5 rounded-xl border border-[#BDC6E3] hover:border-[#545E79] bg-[#EEF3FD] hover:bg-white text-[#545E79] font-semibold text-xs shadow-xs transition-all flex items-center justify-center gap-1.5 active:scale-95 touch-manipulation cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-[#545E79]" />
                  <span>重置对局</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 阶段 2：作画与竞猜主面板（全平台统一上下布局：上方画板最大化撑满屏幕，下方放置紧凑竞猜聊天框，彻底释放 Pad 与大屏空间利用率） */}
      {(session?.status === 'drawing' || session?.status === 'settled') && (
        <div className="flex-1 flex flex-col gap-1.5 min-h-0 h-full overflow-hidden">
          {/* 上半部：画板与工具条区域（占据全宽，自适应伸缩占据绝大部分屏幕） */}
          <div className="flex-1 min-h-0 flex flex-col space-y-1.5 overflow-hidden">
            {/* Canvas 画板容器（固定 4:3 比例容器，绝对消除不同设备屏幕比例导致的图形拉伸变形） */}
            <div
              ref={containerRef}
              className="relative bg-[#EEF3FD] rounded-xl border border-[#BDC6E3] shadow-xs p-1 flex-1 flex items-center justify-center min-h-[180px] overflow-hidden"
              style={{ touchAction: 'none', overscrollBehavior: 'none' }}
            >
              <div
                style={{
                  width: canvasDimensions.width > 0 ? `${canvasDimensions.width}px` : '100%',
                  height: canvasDimensions.height > 0 ? `${canvasDimensions.height}px` : 'auto',
                  aspectRatio: '4 / 3',
                  maxWidth: '100%',
                  maxHeight: '100%',
                }}
                className="relative bg-white rounded-lg border border-[#BDC6E3]/60 shadow-sm overflow-hidden flex items-center justify-center"
              >
                <canvas
                  ref={canvasRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className={`touch-drawing w-full h-full block bg-white cursor-crosshair ${
                    !isPainter || session?.status === 'settled' ? 'pointer-events-none' : ''
                  }`}
                  style={{ touchAction: 'none' }}
                />

                {!isPainter && session?.status === 'drawing' && (
                  <div className="absolute top-2 left-2 pointer-events-none bg-[#2C3345]/85 text-[#D8E2FD] backdrop-blur-sm px-2 py-0.5 rounded text-[10px] font-mono border border-[#545E79]/50">
                    {partnerNickname} 作画中
                  </div>
                )}
              </div>
            </div>

            {/* 画师工具条（11 预设色 + 1 自选色 | 撤销 & 清屏 (放在粗细左边) | 笔刷粗细滑块 & 预览 & 橡皮擦） */}
            {isPainter && (
              <div className="bg-white rounded-xl p-2 border border-[#BDC6E3] shadow-xs flex flex-wrap items-center justify-between gap-2 shrink-0">
                {/* 11 色预设色盘 + 第 12 格自选色 */}
                <div className="flex items-center flex-wrap gap-1">
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        setBrushColor(c);
                        setIsEraser(false);
                      }}
                      style={{ backgroundColor: c }}
                      className={`w-5 h-5 rounded-md border transition-all ${
                        brushColor === c && !isEraser
                          ? 'scale-125 ring-2 ring-[#545E79] border-white shadow-sm'
                          : 'border-slate-300 hover:scale-110'
                      }`}
                    />
                  ))}

                  {/* 第 12 个格子：自选色与 HSV 专业色板 */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowCustomPicker(!showCustomPicker)}
                      style={{ backgroundColor: customColor }}
                      title="自选色"
                      className={`relative w-5 h-5 rounded-md border transition-all flex items-center justify-center ${
                        brushColor === customColor && !isEraser
                          ? 'scale-125 ring-2 ring-[#545E79] border-white shadow-md'
                          : 'border-slate-300 hover:scale-110'
                      }`}
                    >
                      <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-gradient-to-tr from-pink-500 via-amber-400 to-cyan-400 border border-white shadow-xs" />
                    </button>

                    {/* 自选色居中浮层弹窗（绝对不超出网页视口边界） */}
                    {showCustomPicker && (
                      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/40 backdrop-blur-xs animate-fade-in">
                        <div
                          className="fixed inset-0"
                          onClick={() => setShowCustomPicker(false)}
                        />
                        <div className="relative z-10 shadow-2xl max-w-[95vw] max-h-[90vh]">
                          <CustomColorPicker
                            color={customColor}
                            onChange={(newHex) => {
                              setCustomColor(newHex);
                              setBrushColor(newHex);
                              setIsEraser(false);
                            }}
                            onClose={() => setShowCustomPicker(false)}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* 撤销与一键清空：移到笔画粗细的左侧 */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleUndo}
                    className="px-2 py-1 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#545E79] text-xs flex items-center gap-1 font-medium transition-all active:scale-95 border border-[#BDC6E3]/60"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    <span>撤销</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowClearConfirm(true)}
                    className="px-2 py-1 rounded-lg bg-[#EEF3FD] hover:bg-red-50 hover:text-red-600 text-[#545E79] text-xs flex items-center gap-1 font-medium transition-all border border-[#BDC6E3]/60"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>清屏</span>
                  </button>
                </div>

                {/* 粗细自由滑动调节与笔刷尺寸视觉预览圆点（位于撤销清屏右边） */}
                <div className="flex items-center gap-1.5 bg-[#F7FAFE] px-2 py-1 rounded-lg border border-[#BDC6E3]">
                  {/* 实时尺寸预览圆点 */}
                  <div
                    className="w-5 h-5 rounded-md bg-white border border-[#BDC6E3] flex items-center justify-center shrink-0"
                  >
                    <div
                      style={{
                        width: Math.min(18, Math.max(2, brushSize)),
                        height: Math.min(18, Math.max(2, brushSize)),
                        backgroundColor: isEraser ? '#BDC6E3' : brushColor,
                      }}
                      className="rounded-full shadow-xs transition-all"
                    />
                  </div>

                  {/* 连续自由滑动条 (1~40px) */}
                  <div className="flex items-center gap-1">
                    <input
                      type="range"
                      min={1}
                      max={40}
                      step={1}
                      value={brushSize}
                      onChange={(e) => setBrushSize(Number(e.target.value))}
                      className="w-14 sm:w-20 accent-[#545E79] h-1.5 bg-[#CAD4EE] rounded-lg cursor-pointer"
                    />
                    <span className="text-[10px] font-mono font-bold text-[#2C3345] w-6 text-right">
                      {brushSize}px
                    </span>
                  </div>

                  {/* 橡皮擦切换 */}
                  <button
                    type="button"
                    onClick={() => setIsEraser(!isEraser)}
                    className={`p-1 rounded-lg border transition-all ${
                      isEraser
                        ? 'bg-[#545E79] text-white border-[#545E79]'
                        : 'border-[#BDC6E3] text-[#545E79] hover:bg-white'
                    }`}
                    title="橡皮擦"
                  >
                    <Eraser className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 下半部：聊天与竞猜互动区（置于画板下方横向满宽，高度紧凑，保障画板最大可视区） */}
          <div className="bg-white rounded-xl p-2 sm:p-2.5 border border-[#BDC6E3] shadow-xs flex flex-col justify-between shrink-0 h-[130px] sm:h-[145px] md:h-[160px] overflow-hidden">
            <div className="flex items-center justify-between pb-1 border-b border-[#CAD4EE]/50 shrink-0">
              <h3 className="text-xs font-bold text-[#2C3345] flex items-center gap-1 font-mono">
                <MessageSquare className="w-3.5 h-3.5 text-[#545E79]" />
                竞猜
              </h3>
            </div>

            {/* 消息滚动流（自动吸底） */}
            <div
              ref={chatScrollRef}
              className="flex-1 min-h-0 overflow-y-auto space-y-1 py-1 pr-1 no-scrollbar text-xs"
            >
              {messages.length === 0 ? (
                <div className="py-8 text-center text-[#64708F] text-xs font-mono">
                  暂无消息
                </div>
              ) : (
                messages.map((m) => {
                  if (m.is_system) {
                    return (
                      <div
                        key={m.id}
                        className="py-1 px-2 rounded-lg bg-[#EEF3FD] text-[#545E79] text-center text-[10px] font-mono border border-[#BDC6E3]/50"
                      >
                        {m.message}
                      </div>
                    );
                  }
                  const isMine = m.sender_id === userId;
                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                    >
                      <span className="text-[9px] text-[#64708F] mb-0.5 font-mono">
                        {m.sender_nickname}
                      </span>
                      <div
                        className={`px-2.5 py-1 rounded-lg max-w-[85%] break-words ${
                          m.is_correct
                            ? 'bg-[#487265] text-white font-bold shadow-xs'
                            : isMine
                            ? 'bg-[#545E79] text-white'
                            : 'bg-[#EEF3FD] text-[#2C3345] border border-[#BDC6E3]/60'
                        }`}
                      >
                        {m.message}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* 底部输入框 */}
            <form onSubmit={handleSendMessage} className="pt-1.5 border-t border-[#CAD4EE]/50 flex gap-1.5 shrink-0">
              <input
                type="text"
                placeholder={isPainter ? '发消息...' : '输入答案...'}
                value={inputGuess}
                onChange={(e) => setInputGuess(e.target.value)}
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#545E79] bg-[#F7FAFE] text-[#2C3345]"
              />
              <button
                type="submit"
                disabled={!inputGuess.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-semibold shadow-xs transition-all flex items-center gap-1 font-mono shrink-0 active:scale-95"
              >
                <Send className="w-3 h-3" />
                {isPainter ? '发' : '猜'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 阶段 3：回合结算浮层弹窗（覆盖在画板之上，秒开无延迟，消除页面重排白屏与闪烁） */}
      {session?.status === 'settled' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1D2230]/75 animate-fade-in">
          <div className="bg-white rounded-2xl p-6 sm:p-8 border border-[#BDC6E3] shadow-2xl text-center space-y-4 max-w-sm w-full">
            <div className="w-12 h-12 rounded-2xl bg-[#545E79] text-white mx-auto flex items-center justify-center shadow-md border border-[#64708F]">
              <Trophy className="w-6 h-6 text-[#D8E2FD]" />
            </div>

            <div>
              <h2 className="text-base font-bold text-[#2C3345]">
                {session.winner_id ? '猜中了' : '时间到'}
              </h2>
              <p className="text-xs text-[#64708F] mt-1 font-mono">
                正确答案: <strong className="text-sm font-bold text-[#2C3345]">{session.word}</strong>
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => handleStartNextRound(true)}
                className="flex-1 py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white font-semibold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 touch-manipulation cursor-pointer active:scale-95"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                互换再来一局
              </button>
              <button
                type="button"
                onClick={() => handleStartNextRound(false)}
                className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] text-[#545E79] font-semibold text-xs hover:bg-[#EEF3FD] transition-colors touch-manipulation cursor-pointer active:scale-95"
              >
                继续
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 一键清空画板二次确认弹窗 */}
      {showClearConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1D2230]/75 animate-fade-in">
          <div className="bg-white rounded-2xl p-5 max-w-xs w-full shadow-2xl border border-slate-200 text-center">
            <h3 className="text-sm font-bold text-slate-900 mb-1.5">清空画板？</h3>
            <p className="text-xs text-slate-500 mb-4">双方画板将同步清空。</p>
            <div className="flex gap-2">
              <button
                onClick={() => setShowClearConfirm(false)}
                className="flex-1 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                onClick={handleConfirmClear}
                className="flex-1 py-2 rounded-xl bg-red-600 text-white text-xs font-semibold hover:bg-red-700"
              >
                确认清空
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 懒加载全局共享 AI 密钥设置弹窗 */}
      {showAISettings && (
        <GlobalSettingsModal
          isOpen={showAISettings}
          onClose={() => setShowAISettings(false)}
          onConfigSaved={refreshAIStatus}
        />
      )}
    </div>
  );
}
