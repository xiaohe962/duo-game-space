'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import { THEMES, getRandomWords, WordItem } from '@/lib/data/wordBank';
import { DrawSession, DrawMessage, DrawStrokePayload, DrawStrokePoint } from '@/lib/types';
import { supabase, isSupabaseConfigured, createUuid } from '@/lib/supabase/client';
import { olderRound, playGame, type GameAction, type DrawState } from '@/lib/wordGames';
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
const SNAPSHOT_INTERVAL_MS = 4500;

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
    chunkBuffer.current.clear();
    chunkVersion.current = -1;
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
    chunkBuffer.current.clear();
    chunkVersion.current = -1;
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
        sendBroadcast('DRAW:SYNC_REQ', {requestId, requesterId:userId, sessionId:cur.id});
      }, delay)
    );
    syncRetryTimersRef.current.push(setTimeout(() => {
      if (syncActiveRequestIdRef.current === requestId) clearSyncRetryTimers();
    },10000));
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
  const [syncError, setSyncError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const offset = useRef(0);
  const roomCode = useRef(pairCode);
  roomCode.current = pairCode;
  const loadSeq = useRef(0);
  const activePointer = useRef<number | null>(null);
  const boardSeq = useRef(0);
  const chunkBuffer = useRef(new Map<number, CompactStrokeTuple[]>());
  const chunkVersion = useRef(-1);
  const retryPending = useRef(false);

  const appendMessages = useCallback((incoming: DrawMessage[]) => {
    setMessages(prev => {
      const seen = new Set(prev.map(m => m.id));
      const extra = incoming.filter(m => !seen.has(m.id));
      return extra.length ? [...prev, ...extra].sort((a,b) => a.created_at.localeCompare(b.created_at)) : prev;
    });
  }, []);

  const applyState = useCallback((state: DrawState) => {
    const next = state.session;
    const previous = sessionRef.current;
    if (roomCode.current !== next.pair_code || olderRound(next, previous)) return;
    const switched = previous?.id !== next.id;
    const start = switched || previous?.status === 'word_selection' && next.status === 'drawing';
    if (start || next.status !== 'drawing') {
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      snapshotTimerRef.current = flushTimerRef.current = null;
      snapshotDirtyRef.current = false;
      snapshotLastSavedAtRef.current = 0;
      strokeBufferRef.current = [];
      resetSyncState();
      activePointer.current = null;
      isDrawingRef.current = false;
      if (start) {
        boardSeq.current = 0;
        strokeHistoryRef.current = [];
        setInputGuess('');
        aiWordsAbortRef.current?.abort();
        setAiWordsLoading(false);
        setAiWordsError(null);
        if (next.status === 'word_selection') setCandidateWords([]);
        redrawAll();
      }
    }
    if (!switched && previous?.status === 'drawing' && next.status === 'settled' && next.winner_id) {
      (document.activeElement as HTMLElement | null)?.blur();
      triggerVictoryConfetti();
    }
    if (state.now) offset.current = state.now - Date.now();
    sessionRef.current = next;
    isPainterRef.current = next.painter_id === userId;
    setSession(next);
    if (switched) setMessages(state.messages);
    else appendMessages(state.messages);
    if (Array.isArray(state.board) && state.seq != null &&
      (start || state.seq > boardSeq.current) && !snapshotDirtyRef.current) {
      boardSeq.current = state.seq;
      strokeHistoryRef.current = state.board.map(decodeCompactStroke);
      redrawAll();
    }
  }, [resetSyncState, userId, triggerVictoryConfetti, appendMessages]);

  const initOrFetchSession = useCallback(async () => {
    if (!pairCode) return;
    const seq = ++loadSeq.current;
    if (!isSupabaseConfigured) {
      if (sessionRef.current?.pair_code === pairCode) return;
      applyState({session:{
        id: createUuid(), pair_code: pairCode, round_number: 1,
        status: 'word_selection', painter_id: userId, guesser_id: isHost ? guestId : hostId,
        word:'', category:'', hint:'', remaining_seconds:120, winner_id:null,
        scores:{host:0,guest:0},created_at:new Date().toISOString(),ended_at:null,
      }, messages:[], now:Date.now()});
      return;
    }
    try {
      const state = await playGame('draw',pairCode,null,'load');
      if (seq === loadSeq.current) applyState(state);
    } catch (err) {
      if (seq === loadSeq.current) setSyncError(err instanceof Error ? err.message : '读取对局失败');
    }
  }, [pairCode, userId, isHost, hostId, guestId, applyState]);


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
      if (!initial.length) return;
      setCandidateWords(initial);
      setUsedWordNames((prev) => [...prev, ...initial.map((w) => w.name)]);
    }
  }, [candidateWords.length, selectedTheme]);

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

    const unsubStroke = onBroadcast('DRAW:STROKE', payload => {
      const cur = sessionRef.current;
      if (!cur || isPainterRef.current || cur.status !== 'drawing' || payload?.sessionId !== cur.id
        || !Number.isSafeInteger(payload.seq) || payload.seq <= boardSeq.current) return;
      if (payload.seq !== boardSeq.current + 1 && payload.type !== 'clear') {
        if (!syncAwaitingRef.current) requestSyncWithRetry();
        return;
      }
      boardSeq.current = payload.seq;
      handleRemoteStroke(payload);
    });

    const refreshIfChanged = (row?: Pick<DrawSession,'id'|'revision'>) => {
      if (!row?.id) return;
      if (dbSyncTimerRef.current) clearTimeout(dbSyncTimerRef.current);
      dbSyncTimerRef.current = setTimeout(() => {
        const current = sessionRef.current;
        if (current?.id !== row.id || (current.revision ?? -1) < (row.revision ?? 0)) void initOrFetchSession();
      }, 90);
    };
    const unsubGameState = onBroadcast('DRAW:GAME_STATE', event => {
      refreshIfChanged(event);
      if (event?.message?.id && event.message.session_id === sessionRef.current?.id) {
        appendMessages([event.message]);
        soundEffects.playDing();
      }
    });
    const unsubDb = onBroadcast('DB:DRAW_CHANGED', event => {
      const row = event?.change?.new;
      if (event?.table === 'draw_sessions') refreshIfChanged(row);
      if (event?.table === 'draw_messages' && row?.id && row.session_id === sessionRef.current?.id) {
        appendMessages([row]);
      }
    });

    let responding = 0;
    const unsubSyncReq = onBroadcast('DRAW:SYNC_REQ', async payload => {
      const cur = sessionRef.current;
      if (!isPainterRef.current || !cur || cur.status !== 'drawing' || payload?.sessionId !== cur.id ||
        !payload.requestId) return;
      flushStrokes();
      const ticket = ++responding;
      const seq = boardSeq.current;
      const compact = strokeHistoryRef.current.map(encodeCompactStroke).filter((s): s is CompactStrokeTuple => !!s);
      const totalChunks = Math.max(1, Math.ceil(compact.length / 320));
      for (let i = 0; i < totalChunks; i++) {
        if (ticket !== responding || sessionRef.current?.id !== cur.id || sessionRef.current.status !== 'drawing') return;
        sendBroadcast('DRAW:SYNC_RES', { requestId: payload.requestId, sessionId: cur.id, seq,
          chunkIndex:i, totalChunks, items:compact.slice(i*320,(i+1)*320) });
        if (i + 1 < totalChunks) await new Promise(resolve => setTimeout(resolve, 60));
      }
    });

    const unsubSyncRes = onBroadcast('DRAW:SYNC_RES', payload => {
      const cur = sessionRef.current;
      if (isPainterRef.current || !cur || cur.status !== 'drawing' || !syncAwaitingRef.current ||
        payload?.sessionId !== cur.id || payload.requestId !== syncActiveRequestIdRef.current) return;
      const {seq,chunkIndex,totalChunks,items} = payload;
      if (!Number.isSafeInteger(seq) || seq < boardSeq.current || seq < chunkVersion.current ||
          !Number.isInteger(chunkIndex) || !Number.isInteger(totalChunks) || chunkIndex < 0 ||
          chunkIndex >= totalChunks || !Array.isArray(items)) return;
      if (chunkVersion.current !== seq) {
        chunkBuffer.current.clear();
        chunkVersion.current = seq;
      }
      chunkBuffer.current.set(chunkIndex, items);
      if (chunkBuffer.current.size !== totalChunks) return;
      const full: DrawStrokePayload[] = [];
      for (let i=0; i<totalChunks; i++) {
        const part = chunkBuffer.current.get(i);
        if (!part) return;
        for (const item of part) full.push(decodeCompactStroke(item));
      }
      clearSyncRetryTimers();
      chunkBuffer.current.clear();
      boardSeq.current = seq;
      strokeHistoryRef.current = full; // Empty is authoritative after clear/undo.
      redrawAll();
    });

    return () => {
      responding++;
      clearSyncRetryTimers();
      if (dbSyncTimerRef.current) clearTimeout(dbSyncTimerRef.current);
      unsubStroke(); unsubGameState(); unsubSyncReq(); unsubSyncRes(); unsubDb();
    };
  }, [pairCode,onBroadcast,sendBroadcast,initOrFetchSession,clearSyncRetryTimers,requestSyncWithRetry,appendMessages]);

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
        type: 'c_batch', sessionId:sessionRef.current?.id, seq:++boardSeq.current,
        items: compactItems,
      });
    }

    nonDrawItems.forEach((item) => {
      sendBroadcast('DRAW:STROKE', {...item,sessionId:sessionRef.current?.id,seq:++boardSeq.current});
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
      }, 85);
      }
    },
    [flushStrokes, pairCode]
  );

  const saving = useRef(false);
  const persistSnapshotNow = useCallback(async () => {
    const cur = sessionRef.current;
    if (!isSupabaseConfigured || !pairCode || !cur || cur.pair_code !== pairCode ||
        !isPainterRef.current || !snapshotDirtyRef.current || cur.status !== 'drawing') return;
    if (saving.current) { retryPending.current = true; return; }
    flushStrokes();
    const seq = boardSeq.current;
    const strokes = strokeHistoryRef.current.map(encodeCompactStroke).filter(Boolean);
    snapshotLastSavedAtRef.current = Date.now();
    saving.current = true;
    try {
      const { data, error } = await supabase.rpc('duo_draw', {
        p_room:pairCode,p_id:cur.id,p_action:'snapshot',p_args:{seq,strokes},
      });
      if (sessionRef.current?.id !== cur.id) return;
      if (error) throw error;
      if (data?.session) applyState(data);
      else if (seq === boardSeq.current && !strokeBufferRef.current.length) snapshotDirtyRef.current = false;
    } catch {
      if (sessionRef.current?.id === cur.id && sessionRef.current.status === 'drawing')
        setSyncError('画布未保存，联网后请重试');
    } finally {
      saving.current = false;
      if (retryPending.current) { retryPending.current=false; void persistSnapshotNow(); }
    }
  }, [pairCode,flushStrokes,applyState]);

  useEffect(() => {
    const save = () => { if (document.hidden) void persistSnapshotNow(); };
    const retry = () => { void persistSnapshotNow(); };
    document.addEventListener('visibilitychange',save);
    window.addEventListener('online',retry);
    window.addEventListener('pagehide',retry);
    return () => {
      document.removeEventListener('visibilitychange',save);
      window.removeEventListener('online',retry);
      window.removeEventListener('pagehide',retry);
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      void persistSnapshotNow();
    };
  }, [persistSnapshotNow]);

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
      sendBroadcast('DRAW:STROKE', {...stroke,sessionId:sessionRef.current?.id,seq:++boardSeq.current});
    },
    [flushStrokes, pairCode, sendBroadcast]
  );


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
    const lw = Math.max(0.75, (stroke.size || 4) * rect.width / 480);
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
    if (!e.isPrimary || activePointer.current !== null) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      if (typeof canvas.setPointerCapture === 'function' && e.pointerId !== undefined) {
        canvas.setPointerCapture(e.pointerId);
      }
    } catch (_) {}

    const point = getNormalizedPoint(e);
    if (!point) return;

    activePointer.current = e.pointerId;
    const strokeId = 's_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
    currentStrokeIdRef.current = strokeId;
    isDrawingRef.current = true;
    lastPointRef.current = point;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !isPainter || session?.status !== 'drawing') return;
    if (e.pointerId !== activePointer.current) return;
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
    if (e.pointerId !== activePointer.current) return;
    activePointer.current = null;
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
            Math.max(0.75, currentSize * rect.width / 960),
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
  const act = useCallback(async (action: GameAction, args: {text?:string;theme?:string;hint?:string;aliases?:string[];swap?:boolean} = {}) => {
    const cur = sessionRef.current;
    if (!cur || !pairCode || cur.pair_code !== pairCode || inFlight.current) return false;
    inFlight.current = true;
    setSubmitting(true);
    setSyncError('');
    try {
      if (isSupabaseConfigured) {
        const result = await playGame('draw',pairCode,cur.id,action,args);
        if (roomCode.current !== pairCode) return false;
        applyState(result);
        const row = result.session;
        sendBroadcast('DRAW:GAME_STATE', {id:row.id, revision:row.revision,
          message: action === 'message' && row.status === 'drawing' ? result.messages[0] : undefined});
      } else {
        const next = {...cur};
        const local: DrawMessage[] = [];
        const now = Date.now();
        if (action === 'restart' || action === 'next') {
          const painter = action === 'restart' ? hostId : args.swap ? cur.guesser_id : cur.painter_id;
          Object.assign(next, {id:createUuid(), status:'word_selection', round_number:action === 'restart'?1:cur.round_number+1,
            word:'',hint:'',category:'',winner_id:null,ended_at:null,painter_id:painter,
            guesser_id:painter===hostId?guestId:hostId,created_at:new Date(now).toISOString(),
            scores:action==='restart'?{host:0,guest:0}:cur.scores});
        } else if (action === 'take') {
          next.painter_id = userId; next.guesser_id = userId===hostId?guestId:hostId;
        } else if (action === 'select') {
          next.status='drawing'; next.word=args.text!; next.category=args.theme!;
          next.scores={...next.scores, round_start_time:now};
        } else if (action==='timeout') {
          next.status='settled'; next.ended_at=new Date(now).toISOString();
        } else if (action==='message') {
          const correct = !isPainterRef.current && args.text===cur.word;
          local.push({id:createUuid(),pair_code:pairCode,session_id:cur.id,sender_id:userId,
            sender_nickname:nickname,message:args.text!,is_system:false,is_correct:correct,created_at:new Date(now).toISOString()});
          if (correct) {
            next.status='settled'; next.winner_id=userId; next.ended_at=new Date(now).toISOString();
            const role = userId === hostId ? 'host':'guest';
            next.scores = {...cur.scores,[role]:cur.scores[role]+10};
          }
        }
        applyState({session:next,messages:local,now});
      }
      return true;
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : '提交失败，请重新同步');
      if (action !== 'timeout') void initOrFetchSession();
      return false;
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [pairCode,applyState,sendBroadcast,initOrFetchSession,hostId,guestId,nickname,userId]);

  const secondsLeft = (s: DrawSession) => {
    const start = s.scores?.round_start_time ?? Date.parse(s.created_at);
    return Math.min(120, Math.max(0, Math.ceil((start + 120000 - Date.now() - offset.current) / 1000)));
  };
  useEffect(() => {
    if (session?.status !== 'drawing') return;
    let active = true;
    let pending = false;
    let attempts = 0;
    const tick = async () => {
      const cur = sessionRef.current;
      if (!active || cur?.id !== session.id || cur.status !== 'drawing') return;
      const left = secondsLeft(cur);
      setRemainingTime(left);
      if (left || pending || inFlight.current || attempts >= 3) return;
      attempts++;
      pending = true;
      await act('timeout');
      pending = false;
    };
    const resume = () => { if (!document.hidden) { attempts = 0; void tick(); } };
    void tick();
    const timer = setInterval(tick,1000);
    document.addEventListener('visibilitychange',resume);
    return () => {active=false; clearInterval(timer); document.removeEventListener('visibilitychange',resume);};
  }, [session?.id,session?.status,act]);

  const handleRestartGame = () => { if (window.confirm('确定重新开始？本局积分将重置。')) void act('restart'); };
  const handleTakeOverPainter = () => act('take');
  const handleSelectWord = (word: WordItem) => act('select', {text:word.name,theme:word.theme,hint:word.drawHint,aliases:word.aliases});
  const handleStartNextRound = (swap:boolean) => act('next',{swap});
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || session.status !== 'drawing' || !inputGuess.trim()) return;
    if (!secondsLeft(session)) { void act('timeout'); return; }
    if (await act('message',{text:inputGuess.trim()})) setInputGuess(prev => prev === inputGuess ? '' : prev);
  };

  const getGuesserWordMask = () => {
    if (!session || session.status === 'word_selection') return '选词中...';
    if (session.status === 'settled') return session.word;
    const len = session.word_length || Array.from(session.word || '').length;
    if (remainingTime > 60) {
      // 刚开始的时候只告诉字数
      return `${Array(len).fill('_').join(' ')} (${len}字)`;
    }
    // 60秒后再告诉类别，仅此而已
    return `${session.category || '日常'} · ${Array(len).fill('_').join(' ')} (${len}字)`;
  };

  const errorBanner = syncError && (
    <div role="alert" className="fixed top-14 z-[70] inset-x-2 mx-auto max-w-md text-sm rounded-xl bg-rose-50 p-3 text-rose-800">
      {syncError}
      <button className="ml-2 underline" onClick={() => {
        setSyncError(''); void persistSnapshotNow(); void initOrFetchSession();
      }}>重新同步</button>
    </div>
  );
  if (!session && syncError) return errorBanner;
  if (isLoading || !pairCode || !session || session.pair_code !== pairCode) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-slate-300 border-t-blue-600 animate-spin" />
        <p className="text-xs text-slate-500 font-mono">加载中...</p>
      </div>
    );
  }

  return (
    <div className="h-[calc(100dvh-2.75rem-env(safe-area-inset-top))] sm:h-[calc(100dvh-3rem-env(safe-area-inset-top))] w-full min-w-0 max-w-6xl mx-auto px-2 sm:px-4 py-1.5 flex flex-col justify-between space-y-1.5 overflow-y-auto">
      {errorBanner}
      {submitting && <span role="status" className="fixed top-14 right-3 z-[60] bg-white p-1 text-xs rounded">提交中…</span>}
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
              {aiModelName === '未配置' ? '配置 AI' : 'AI 设置'}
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
                        className="text-[10px] text-[#545E79]/80 mt-1 leading-snug line-clamp-2"
                        title={word.drawHint}
                      >
                        {word.drawHint}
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
        <div className="flex-1 flex flex-col gap-1.5 min-h-[390px] h-full overflow-hidden">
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
                value={inputGuess} maxLength={1000} disabled={session.status !== 'drawing' || remainingTime <= 0}
                onChange={(e) => setInputGuess(e.target.value)}
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#545E79] bg-[#F7FAFE] text-[#2C3345]"
              />
              <button
                type="submit"
                disabled={submitting || !inputGuess.trim() || session.status !== 'drawing' || remainingTime <= 0}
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
