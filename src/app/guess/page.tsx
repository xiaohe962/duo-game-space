'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import {
  THEMES,
  ThemeType,
  getRandomWords,
  WordItem,
} from '@/lib/data/wordBank';
import {
  GuessSession,
  GuessQuestion,
  GuessRecord,
  AnswerType,
} from '@/lib/types';
import { isSupabaseConfigured, createUuid } from '@/lib/supabase/client';
import { olderRound, playGame, type GameAction, type GuessState } from '@/lib/wordGames';
import { soundEffects } from '@/lib/audio/sound';
import confetti from 'canvas-confetti';
import {
  HelpCircle,
  Sparkles,
  Send,
  RotateCcw,
  RefreshCw,
  CheckCircle2,
  XCircle,
  HelpCircle as QuestionIcon,
  Trophy,
  ArrowRight,
  User,
  Lightbulb,
  MessageCircle,
  Flag,
  AlertTriangle,
  Settings,
  Compass,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Undo2,
} from 'lucide-react';
const GlobalSettingsModal = dynamic(() => import('@/components/common/GlobalSettingsModal'), {
  ssr: false,
});
import {
  isAIConfigured,
  getAIModelDisplayName,
  generateQuestionRecommendations,
  generateStageHint,
  evaluateOffTrackWarning,
  generateWordCandidates,
  verifyQuestionFact,
  isUserAbortError,
  AIFactCheckResult,
  AIOffTrackResult,
} from '@/lib/ai/guessAI';

export default function GuessPage() {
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
  const [session, setSession] = useState<GuessSession | null>(null);
  const [questions, setQuestions] = useState<GuessQuestion[]>([]);
  const [records, setRecords] = useState<GuessRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // 出题选题面板状态
  const [selectedTheme, setSelectedTheme] = useState<string>('日常物品');
  const [candidateWords, setCandidateWords] = useState<WordItem[]>([]);
  const [customWord, setCustomWord] = useState('');

  // 猜词人输入框
  const [questionInput, setQuestionInput] = useState('');
  const [guessInput, setGuessInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // AI 弹窗与状态
  const [showAISettings, setShowAISettings] = useState(false);
  const [aiModelName, setAiModelName] = useState<string>('未配置');
  const [aiAction, setAiAction] = useState<'recommend' | 'hint' | 'offtrack' | null>(null);
  const aiLoading = aiAction !== null;
  const questionInputRef = useRef<HTMLInputElement | null>(null);
  const [aiWordsLoading, setAiWordsLoading] = useState(false);
  const [aiWordsError, setAiWordsError] = useState<string | null>(null);
  const [aiError, setAiError] = useState<{
    message: string;
    retryAction?: 'recommend' | 'hint' | 'offtrack';
  } | null>(null);
  const [usedAIWords, setUsedAIWords] = useState<string[]>([]);
  const [aiRecommendations, setAiRecommendations] = useState<
    Array<{ question: string; rationale: string }> | null
  >(null);
  const [stageHint, setStageHint] = useState<{ direction: string; hint: string } | null>(null);
  const [offTrackResult, setOffTrackResult] = useState<AIOffTrackResult | null>(null);
  const [factChecks, setFactChecks] = useState<
    Record<string, { loading: boolean; result?: AIFactCheckResult; error?: string }>
  >({});

  // AI 竞态防护与中止控制器
  const roundEpochRef = useRef<number>(0);
  const aiAbortRef = useRef<AbortController | null>(null);
  const aiWordsAbortRef = useRef<AbortController | null>(null);
  const factCheckAbortsRef = useRef<Record<string, AbortController>>({});
  const questionsRef = useRef<GuessQuestion[]>([]);
  questionsRef.current = questions;

  const resetRoundAIState = useCallback(() => {
    roundEpochRef.current += 1;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    aiWordsAbortRef.current?.abort();
    aiWordsAbortRef.current = null;
    Object.values(factCheckAbortsRef.current).forEach((c) => c.abort());
    factCheckAbortsRef.current = {};
    setAiAction(null);
    setAiWordsLoading(false);
    setAiWordsError(null);
    setAiError(null);
    setAiRecommendations(null);
    setStageHint(null);
    setOffTrackResult(null);
    setFactChecks({});
    setUsedAIWords([]);
  }, []);

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort();
      aiWordsAbortRef.current?.abort();
      Object.values(factCheckAbortsRef.current).forEach((c) => c.abort());
    };
  }, []);

  // 快捷问题预设
  const QUICK_QUESTIONS = [
    '这是活的生物吗？',
    '这是日常生活中常见的人造物品吗？',
    '体积比一个篮球大吗？',
    '在家里或者办公室常见吗？',
    '和吃的东西或美食有关吗？',
    '它的价格通常很昂贵吗？',
  ];

  // 角色判定
  const hostId = `pair_${pairCode}_host`;
  const guestId = `pair_${pairCode}_guest`;
  const isMaster = session
    ? session.master_id === userId ||
      (session.master_id.includes('host') && isHost) ||
      (session.master_id.includes('guest') && !isHost)
    : isHost;
  const myRoleName = isMaster ? '出题人 (回答 是/否)' : '猜词人 (提问与竞猜)';

  useEffect(() => {
    if (!isLoading && !pairCode) {
      router.replace('/');
    }
  }, [isLoading, pairCode, router]);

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

  const selectedThemeRef = useRef(selectedTheme);
  selectedThemeRef.current = selectedTheme;
  // 状态帧单调递增逻辑版本号，防止弱网乱序到达的旧帧覆盖最新问答
  const sessionRef = useRef<GuessSession | null>(null);
  const busy = useRef(false);
  const [syncError, setSyncError] = useState('');
  const roomRef = useRef(pairCode);
  roomRef.current = pairCode;
  const loadSequence = useRef(0);

  const applyState = useCallback(({session: next, questions: qs, records: rs}: GuessState) => {
    const prev = sessionRef.current;
    if (roomRef.current !== next.pair_code || olderRound(next, prev)) return;
    if (prev?.id !== next.id || prev.master_id !== next.master_id) {
      resetRoundAIState();
      setQuestionInput('');
      setCustomWord('');
      setGuessInput('');
      setCandidateWords(getRandomWords(4, selectedThemeRef.current));
    } else if (next.status === 'settled' && prev.status === 'playing' && next.result === 'guessed') {
      soundEffects.playVictory();
      confetti({ particleCount: 120, spread: 80, origin: { y: 0.6 } });
    } else if (next.revision !== prev.revision) soundEffects.playDing();
    sessionRef.current = next;
    setSession(next);
    setQuestions(qs);
    setRecords(rs);
    setLoading(false);
  }, [resetRoundAIState]);

  const initOrFetchSession = useCallback(async () => {
    if (!pairCode) return;
    const seq = ++loadSequence.current;
    try {
      if (!isSupabaseConfigured) {
        if (sessionRef.current?.pair_code !== pairCode) {
          applyState({session: {
            id: createUuid(), pair_code: pairCode, round_number: 1, status: 'word_selection',
            master_id: hostId, guesser_id: guestId, theme: selectedThemeRef.current,
            secret_word: null, secret_word_category: null, secret_word_note: null,
            questions_count: 0, wrong_guesses_count: 0, result: null,
            created_at: new Date().toISOString(), ended_at: null,
          }, questions: [], records: []});
        }
        return;
      }
      const state = await playGame('guess', pairCode, null, 'load', {theme: selectedThemeRef.current});
      if (seq === loadSequence.current) applyState(state);
    } catch (err) {
      if (seq === loadSequence.current) setSyncError(err instanceof Error ? err.message : '读取对局失败');
    } finally {
      if (seq === loadSequence.current) setLoading(false);
    }
  }, [pairCode, hostId, guestId, applyState]);

  useEffect(() => {
    void initOrFetchSession();
    return () => { loadSequence.current++; };
  }, [initOrFetchSession, reconnectTick]);

  // One lightweight revision notice per change. Only the RPC can return the private word.
  useEffect(() => {
    if (!pairCode) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (row?: Pick<GuessSession, 'id'|'revision'>) => {
      if (!row?.id) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const cur = sessionRef.current;
        if (cur?.id === row.id && (cur?.revision ?? -1) >= (row.revision ?? 0)) return;
        void initOrFetchSession();
      }, 100);
    };
    const off = onBroadcast('GUESS:STATE_UPDATE', schedule);
    const db = onBroadcast('DB:GUESS_CHANGED', event => {
      if (event?.table === 'guess_sessions') schedule(event.change?.new);
    });
    return () => { off(); db(); clearTimeout(timer); };
  }, [pairCode, onBroadcast, initOrFetchSession]);

  async function act(action: GameAction, args: {text?: string; theme?: string; note?: string;
    aliases?: string[]; qid?: string; answer?: AnswerType; swap?: boolean} = {}) {
    if (!session || !pairCode || busy.current || session.pair_code !== pairCode) return false;
    busy.current = true;
    setSubmitting(true);
    setSyncError('');
    try {
      if (isSupabaseConfigured) {
        const state = await playGame('guess', pairCode, session.id, action, args);
        if (roomRef.current !== pairCode) return false;
        applyState(state);
        sendBroadcast('GUESS:STATE_UPDATE', {id: state.session.id, revision: state.session.revision});
      } else {
        // Single-device preview. Never send its state to another client.
        const next = {...session};
        let qs = questions, rs = records;
        const now = new Date().toISOString();
        const text = args.text ?? '';
        if (action === 'restart' || action === 'next') {
          const master = action === 'restart' ? hostId : args.swap ? session.guesser_id : session.master_id;
          Object.assign(next, {id: createUuid(), round_number: action === 'restart' ? 1 : next.round_number+1,
            master_id: master, guesser_id: master === hostId ? guestId : hostId, status: 'word_selection',
            secret_word: null, secret_word_note: null, secret_word_category: null, result: null,
            created_at: now, ended_at: null, wrong_guesses_count: 0});
          qs = []; rs = [];
        } else if (action === 'take') {
          next.master_id = userId;
          next.guesser_id = isHost ? guestId : hostId;
        } else if (action === 'select') {
          next.status = 'playing';
          next.secret_word = text;
          next.secret_word_category = next.theme = args.theme || '自定义主题';
          next.secret_word_note = args.note ?? null;
        } else if (action === 'ask' || action === 'hint') {
          const hint = action === 'hint';
          qs = [...questions, {id:createUuid(), session_id: next.id, pair_code: pairCode,
            question_number: (questions[questions.length-1]?.question_number || 0) + 1,
            is_hint: hint, text: hint ? '💡 线索提示：'+text : text, answer: hint ? 'yes' : null,
            answered_at: hint ? now : null, created_at: now}];
        } else if (action === 'recall') qs = questions.filter(q => q.id !== args.qid);
        else if (action === 'answer') qs = questions.map(q => q.id === args.qid ? {...q, answer: args.answer!, answered_at: now} : q);
        else if (action === 'guess') {
          const correct = text === next.secret_word;
          rs = [...records, {id: createUuid(),session_id: next.id,pair_code: pairCode,guess_text: text,is_correct:correct,created_at:now}];
          if (correct) { next.status = 'settled'; next.result = 'guessed'; } else next.wrong_guesses_count++;
        } else if (action === 'surrender') { next.status='settled'; next.result='surrendered'; }
        next.questions_count = qs.filter(q => !q.is_hint).length;
        applyState({session:next,questions:qs,records:rs});
      }
      soundEffects.playPop();
      return true;
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : '保存失败，请重新同步');
      void initOrFetchSession();
      return false;
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }

  const handleCategoryChange = (theme: string) => {
    aiWordsAbortRef.current?.abort();
    setAiWordsLoading(false);
    setSelectedTheme(theme);
    setCandidateWords(getRandomWords(4, theme));
  };
  const handleSelectWord = (word: Pick<WordItem,'name'|'theme'|'note'|'aliases'>) =>
    act('select', {text:word.name,theme:word.theme,note:word.note,aliases:word.aliases});
  const handleAskQuestion = async (text: string) => {
    if (text.trim() && await act('ask',{text:text.trim()})) setQuestionInput('');
  };

  const fillQuestionInput = useCallback((text: string) => {
    setQuestionInput(text);
    requestAnimationFrame(() => {
      const el = questionInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(text.length, text.length);
      }
    });
  }, []);

  const handleRecallQuestion = async (q: GuessQuestion) => {
    if (q.answer || !(await act('recall',{qid:q.id}))) return;
    factCheckAbortsRef.current[q.id]?.abort();
    fillQuestionInput(q.text);
  };
  const handleAnswerQuestion = (qid: string, answer: AnswerType) => act('answer',{qid, answer});
  const handleMakeGuess = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = guessInput.trim();
    if (text && await act('guess',{text})) setGuessInput(prev => prev === guessInput ? '' : prev);
  };

  const handleRefreshWords = () => {
    setCandidateWords(getRandomWords(4, selectedTheme, candidateWords.map(w => w.name)));
    soundEffects.playPop();
  };

  // 出题人：AI 灵感题库生成（带排重、取消与轮次校验）
  const handleGenerateAIWords = async () => {
    const effectivePairCode = pairCode || undefined;
    if (!isAIConfigured(effectivePairCode)) {
      setShowAISettings(true);
      return;
    }
    aiWordsAbortRef.current?.abort();
    const controller = new AbortController();
    aiWordsAbortRef.current = controller;
    const epoch = roundEpochRef.current;

    setAiWordsError(null);
    setAiWordsLoading(true);
    try {
      const excludeWords = Array.from(
        new Set([...usedAIWords, ...candidateWords.map((w) => w.name)])
      );
      const generated = await generateWordCandidates({
        theme: selectedTheme,
        count: 4,
        excludeWords,
        pairCode: effectivePairCode,
        signal: controller.signal,
      });
      if (epoch !== roundEpochRef.current || controller.signal.aborted) return;
      if (generated && generated.length > 0) {
        setCandidateWords(
          generated.map((w, idx) => ({
            id: 'ai_' + Date.now() + '_' + idx,
            name: w.name,
            theme: selectedTheme,
            difficulty: 'medium' as const,
            note: w.note,
          }))
        );
        setUsedAIWords((prev) => [...prev, ...generated.map((w) => w.name)]);
        soundEffects.playDing();
      } else {
        setAiWordsError('AI 未返回新的候选词条，请重试');
      }
    } catch (err: any) {
      if (epoch !== roundEpochRef.current || controller.signal.aborted || isUserAbortError(err)) {
        return;
      }
      setAiWordsError(err?.message || 'AI 题库生成失败');
    } finally {
      if (aiWordsAbortRef.current === controller) aiWordsAbortRef.current = null;
      if (epoch === roundEpochRef.current) setAiWordsLoading(false);
    }
  };

  // 出题人：事实查证助手（轮次与问题存在性双重校验）
  const handleFactCheck = async (question: GuessQuestion) => {
    if (!session?.secret_word) return;
    const effectivePairCode = pairCode || undefined;
    if (!isAIConfigured(effectivePairCode)) {
      setShowAISettings(true);
      return;
    }

    factCheckAbortsRef.current[question.id]?.abort();
    const controller = new AbortController();
    factCheckAbortsRef.current[question.id] = controller;
    const epoch = roundEpochRef.current;

    setFactChecks((prev) => ({
      ...prev,
      [question.id]: { loading: true },
    }));

    try {
      const res = await verifyQuestionFact({
        secretWord: session.secret_word,
        theme: session.theme || '通用',
        questionText: question.text,
        pairCode: effectivePairCode,
        signal: controller.signal,
      });
      if (
        epoch !== roundEpochRef.current ||
        controller.signal.aborted ||
        !questionsRef.current.some((q) => q.id === question.id)
      ) {
        return;
      }
      setFactChecks((prev) => ({
        ...prev,
        [question.id]: { loading: false, result: res },
      }));
    } catch (err: any) {
      if (
        epoch !== roundEpochRef.current ||
        controller.signal.aborted ||
        isUserAbortError(err) ||
        !questionsRef.current.some((q) => q.id === question.id)
      ) {
        return;
      }
      setFactChecks((prev) => ({
        ...prev,
        [question.id]: { loading: false, error: err?.message || '查证失败' },
      }));
    } finally {
      if (factCheckAbortsRef.current[question.id] === controller) {
        delete factCheckAbortsRef.current[question.id];
      }
    }
  };

  const handleCancelAIAction = () => {
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setAiAction(null);
  };

  // 猜词人：请求 AI 推荐下一问
  const handleRequestAIRecommend = async () => {
    const effectivePairCode = pairCode || undefined;
    if (!isAIConfigured(effectivePairCode)) {
      setShowAISettings(true);
      return;
    }
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    const epoch = roundEpochRef.current;

    setAiError(null);
    setAiAction('recommend');
    try {
      const res = await generateQuestionRecommendations({
        theme: session?.theme || '通用',
        questions,
        pairCode: effectivePairCode,
        signal: controller.signal,
      });
      if (epoch !== roundEpochRef.current || controller.signal.aborted) return;
      setAiRecommendations(res.questions);
    } catch (err: any) {
      if (epoch !== roundEpochRef.current || controller.signal.aborted || isUserAbortError(err)) {
        return;
      }
      setAiError({
        message: err?.message || 'AI 推荐失败',
        retryAction: 'recommend',
      });
    } finally {
      if (aiAbortRef.current === controller) aiAbortRef.current = null;
      if (epoch === roundEpochRef.current) setAiAction(null);
    }
  };

  // 猜词人：请求 AI 阶段提示
  const handleRequestAIHint = async () => {
    const effectivePairCode = pairCode || undefined;
    if (!isAIConfigured(effectivePairCode)) {
      setShowAISettings(true);
      return;
    }
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    const epoch = roundEpochRef.current;

    setAiError(null);
    setAiAction('hint');
    try {
      const res = await generateStageHint({
        theme: session?.theme || '通用',
        questions,
        pairCode: effectivePairCode,
        signal: controller.signal,
      });
      if (epoch !== roundEpochRef.current || controller.signal.aborted) return;
      setStageHint(res);
    } catch (err: any) {
      if (epoch !== roundEpochRef.current || controller.signal.aborted || isUserAbortError(err)) {
        return;
      }
      setAiError({
        message: err?.message || 'AI 提示生成失败',
        retryAction: 'hint',
      });
    } finally {
      if (aiAbortRef.current === controller) aiAbortRef.current = null;
      if (epoch === roundEpochRef.current) setAiAction(null);
    }
  };

  // 猜词人：请求偏航评估
  const handleEvaluateOffTrack = async () => {
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    const epoch = roundEpochRef.current;

    setAiError(null);
    setAiAction('offtrack');
    try {
      const res = await evaluateOffTrackWarning({
        theme: session?.theme || '通用',
        questions,
        pairCode: pairCode || undefined,
        signal: controller.signal,
      });
      if (epoch !== roundEpochRef.current || controller.signal.aborted) return;
      setOffTrackResult(res);
    } catch (err: any) {
      if (epoch !== roundEpochRef.current || controller.signal.aborted || isUserAbortError(err)) {
        return;
      }
      setAiError({
        message: err?.message || '评估失败',
        retryAction: 'offtrack',
      });
    } finally {
      if (aiAbortRef.current === controller) aiAbortRef.current = null;
      if (epoch === roundEpochRef.current) setAiAction(null);
    }
  };

  // 出题人提供线索提示
  const handleProvideHint = (text: string) => act('hint', {text});
  const handleSurrender = () => {
    if (window.confirm('确定要放弃本局并揭晓秘密词语吗？')) void act('surrender');
  };
  const handleRestartGame = () => {
    if (window.confirm('确定要重新开始对局吗？')) void act('restart',{theme:selectedTheme});
  };
  const handleTakeOverMaster = () => act('take');
  const handleStartNewRound = (swap: boolean) => act('next',{swap,theme:selectedTheme});

  const errorBanner = syncError && (
    <div role="alert" className="mx-auto p-3 text-sm bg-rose-50 text-rose-800 rounded-xl">
      {syncError}
      <button className="ml-3 underline" onClick={() => { setSyncError(''); void initOrFetchSession(); }}>重新同步</button>
    </div>
  );
  if (!loading && !session && syncError) return errorBanner;
  if (loading || !session || session.pair_code !== pairCode) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center space-y-3">
        <div className="w-8 h-8 rounded-full border-2 border-[#545E79] border-t-transparent animate-spin" />
        <p className="text-xs text-[#64708F] font-mono">加载中...</p>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 max-w-6xl mx-auto space-y-4 px-2 sm:px-4 py-2">
      {errorBanner}
      {submitting && <p role="status" className="text-center text-sm">正在保存…</p>}
      {/* 顶部状态与操作栏 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white px-4 py-3 rounded-2xl border border-[#BDC6E3] shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-xs font-bold text-[#2C3345] font-mono uppercase tracking-wider">
              第 {session.round_number || 1} 轮
            </span>
          </div>

          <div className="h-4 w-px bg-[#BDC6E3]" />

          <div className="flex items-center gap-1.5 text-xs text-[#2C3345]">
            <span className="font-semibold">{myRoleName}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* AI 密钥设置按钮 */}
          <button
            type="button"
            onClick={() => setShowAISettings(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#BDC6E3] hover:border-[#545E79] bg-[#EEF3FD] hover:bg-white text-[#545E79] text-xs font-semibold transition-all active:scale-95 shadow-2xs min-w-0"
            title={`AI: ${aiModelName}`}
          >
            <Settings className="w-3.5 h-3.5 shrink-0" />
            <span className="max-w-[120px] sm:max-w-[160px] truncate">{aiModelName === '未配置' ? '配置 AI' : 'AI 设置'}</span>
          </button>

          {/* 阶段 2 放弃本局按钮 */}
          {session.status === 'playing' && (
            <button
              type="button"
              onClick={handleSurrender}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 hover:border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold transition-all active:scale-95 shadow-2xs"
            >
              <Flag className="w-3.5 h-3.5" />
              <span>放弃本局</span>
            </button>
          )}

          {/* 重置本局按钮 */}
          <button
            type="button"
            onClick={handleRestartGame}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#BDC6E3] hover:border-[#545E79] bg-white text-[#545E79] hover:text-[#2C3345] text-xs font-semibold transition-all active:scale-95 shadow-2xs"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>重新开始</span>
          </button>
        </div>
      </div>

      {/* 阶段 1：出题选题阶段 */}
      {session.status === 'word_selection' && (
        <div className="bg-white rounded-2xl p-6 md:p-8 border border-[#BDC6E3] shadow-xs">
          {isMaster ? (
            <div className="space-y-6">
              <div className="text-center max-w-md mx-auto">
                <span className="w-10 h-10 rounded-xl bg-[#EEF3FD] text-[#545E79] inline-flex items-center justify-center mb-2 border border-[#BDC6E3]">
                  <Lightbulb className="w-5 h-5" />
                </span>
                <h2 className="text-base font-bold text-[#2C3345]">选择秘密词语</h2>
              </div>

              {/* 主题标签快速切换 */}
              <div className="flex flex-wrap gap-1.5 justify-center">
                {THEMES.map((theme) => (
                  <button
                    key={theme}
                    onClick={() => handleCategoryChange(theme)}
                    className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                      selectedTheme === theme
                        ? 'bg-[#545E79] text-white shadow-xs'
                        : 'bg-[#EEF3FD] text-[#545E79] hover:bg-[#D8E2FD] border border-[#BDC6E3]/60'
                    }`}
                  >
                    {theme}
                  </button>
                ))}
              </div>

              {/* 候选词卡片网格 */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {candidateWords.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => handleSelectWord(item)}
                    className="p-3.5 rounded-xl border border-[#BDC6E3] bg-[#F7FAFE] hover:bg-[#EEF3FD] hover:border-[#545E79] text-left transition-all group shadow-xs"
                  >
                    <span className="text-xs font-bold text-[#2C3345] group-hover:text-[#545E79] block">
                      {item.name}
                    </span>
                    <span className="text-[11px] text-[#64708F] mt-1 block line-clamp-2 leading-relaxed">
                      {item.note || item.theme}
                    </span>
                  </button>
                ))}
              </div>

              {/* 换词与 AI 灵感题库操作栏 */}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleRefreshWords}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#BDC6E3] hover:border-[#545E79] bg-[#EEF3FD] hover:bg-white text-xs text-[#545E79] font-medium transition-all shadow-2xs active:scale-95"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>换一批题目</span>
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
                  <span>{aiWordsLoading ? '生成中...' : 'AI 灵感题库'}</span>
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
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-700 flex flex-wrap items-center justify-between gap-2">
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
                      检查 AI 设置
                    </button>
                  </div>
                </div>
              )}

              {/* 自定义词语输入 */}
              <div className="pt-4 border-t border-[#CAD4EE]/40 flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  placeholder="自定义词语..."
                  value={customWord} maxLength={100}
                  onChange={(e) => setCustomWord(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      !e.nativeEvent.isComposing &&
                      e.nativeEvent.keyCode !== 229 &&
                      customWord.trim()
                    ) {
                      e.preventDefault();
                      handleSelectWord({
                        name: customWord.trim(),
                        theme: '自定义主题',
                        note: '自定义词语',
                      });
                    }
                  }}
                  className="flex-1 min-w-0 px-3.5 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#545E79] bg-[#F7FAFE] text-[#2C3345]"
                />
                <button
                  onClick={() => {
                    if (customWord.trim()) {
                      handleSelectWord({
                        name: customWord.trim(),
                        theme: '自定义主题',
                        note: '自定义词语',
                      });
                    }
                  }}
                  disabled={!customWord.trim()}
                  className="px-5 py-2 rounded-xl bg-[#545E79] disabled:bg-[#CAD4EE] text-white text-xs font-semibold hover:bg-[#3D465C] transition-colors active:scale-95"
                >
                  确定
                </button>
              </div>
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

              <div className="flex flex-col sm:flex-row gap-2 pt-2 justify-center">
                <button
                  type="button"
                  onClick={handleTakeOverMaster}
                  className="px-4 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white font-semibold text-xs shadow-xs transition-all flex items-center justify-center gap-1.5 active:scale-95"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>换我出题</span>
                </button>
                <button
                  type="button"
                  onClick={handleRestartGame}
                  className="px-4 py-2 rounded-xl border border-[#BDC6E3] hover:border-[#545E79] bg-[#EEF3FD] hover:bg-white text-[#545E79] font-semibold text-xs shadow-2xs transition-all flex items-center justify-center gap-1.5 active:scale-95"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>重置对局</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 阶段 2：问答与猜词阶段 */}
      {session.status === 'playing' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* 左侧：提问时间轴 (占2列) */}
          <div className="md:col-span-2 space-y-4">
            <div className="bg-white rounded-2xl p-5 border border-[#BDC6E3] shadow-xs min-h-[380px] flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between pb-2.5 border-b border-[#CAD4EE]/40 mb-3">
                  <h3 className="text-xs font-bold text-[#2C3345] flex items-center gap-1.5 font-mono uppercase">
                    <MessageCircle className="w-4 h-4 text-[#545E79]" />
                    提问记录 ({questions.length})
                  </h3>
                  <div className="flex items-center gap-3 text-[11px] text-[#64708F] font-mono">
                    {session.theme && (
                      <span className="bg-[#EEF3FD] px-2 py-0.5 rounded text-[#545E79] font-medium border border-[#BDC6E3]/60">
                        分类: {session.theme}
                      </span>
                    )}
                    <span>错误猜测: {session.wrong_guesses_count || 0}</span>
                  </div>
                </div>

                {/* 问答列表 */}
                {questions.length === 0 ? (
                  <div className="py-16 text-center text-[#64708F] text-xs">
                    暂无提问
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1 no-scrollbar">
                    {questions.map((q) => {
                      const fc = factChecks[q.id];
                      return (
                        <div
                          key={q.id}
                          className={`p-3 rounded-xl border text-xs space-y-2 transition-all ${
                            q.is_hint
                              ? 'bg-amber-50/70 border-amber-200'
                              : 'bg-[#F7FAFE] border-[#BDC6E3]/60'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span
                              className={`font-medium leading-relaxed ${
                                q.is_hint
                                  ? 'text-amber-900 font-bold'
                                  : 'text-[#2C3345]'
                              }`}
                            >
                              #{q.question_number} {q.text}
                            </span>

                            {/* 回答标识 */}
                            {q.answer === 'yes' && (
                              <span className="px-2 py-0.5 rounded-md bg-[#545E79] text-white font-bold text-[11px] flex items-center gap-1 shrink-0">
                                <CheckCircle2 className="w-3 h-3 text-[#D8E2FD]" /> 是
                              </span>
                            )}
                            {q.answer === 'no' && (
                              <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 font-bold text-[11px] flex items-center gap-1 shrink-0 border border-rose-200">
                                <XCircle className="w-3 h-3" /> 不是
                              </span>
                            )}
                            {q.answer === 'uncertain' && (
                              <span className="px-2 py-0.5 rounded-md bg-[#EEF3FD] text-[#545E79] font-bold text-[11px] flex items-center gap-1 shrink-0 border border-[#BDC6E3]">
                                <QuestionIcon className="w-3 h-3" /> 不确定
                              </span>
                            )}
                            {!q.answer && (
                              <div className="flex items-center gap-1.5 shrink-0">
                                {!isMaster && !q.is_hint && (
                                  <button
                                    type="button"
                                    onClick={() => handleRecallQuestion(q)}
                                    className="px-2 py-0.5 rounded-md bg-white hover:bg-rose-50 text-[#545E79] hover:text-rose-600 text-[10px] font-medium border border-[#BDC6E3] hover:border-rose-200 flex items-center gap-0.5 transition-colors active:scale-95"
                                    title="撤回并填入输入框"
                                  >
                                    <Undo2 className="w-3 h-3" />
                                    <span>撤回</span>
                                  </button>
                                )}
                                <span className="px-2 py-0.5 rounded-md bg-[#EEF3FD] text-[#64708F] text-[10px] font-mono border border-[#BDC6E3]/60">
                                  WAITING
                                </span>
                              </div>
                            )}
                          </div>

                          {/* 出题人事实查证展示 */}
                          {fc?.result && (
                            <div className="p-2 rounded-lg bg-indigo-50/70 border border-indigo-200 text-[11px] text-indigo-950 flex items-start gap-1.5">
                              <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                              <div>
                                <span className="font-bold">
                                  AI 查证建议：
                                  {fc.result.suggestedAnswer === 'yes'
                                    ? '是'
                                    : fc.result.suggestedAnswer === 'no'
                                    ? '否'
                                    : '不确定'}
                                </span>
                                <span className="ml-1 text-indigo-800">
                                  ({fc.result.explanation})
                                </span>
                              </div>
                            </div>
                          )}

                          {fc?.error && (
                            <div className="text-[11px] text-rose-500">
                              查证异常: {fc.error}
                            </div>
                          )}

                          {/* 出题人回答与 AI 查证按钮栏 */}
                          {isMaster && !q.answer && (
                            <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#CAD4EE]/40">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleAnswerQuestion(q.id, 'yes')}
                                  className="px-3 py-1 rounded-lg bg-[#545E79] hover:bg-[#3D465C] text-white font-semibold text-xs flex items-center gap-1 shadow-2xs active:scale-95"
                                >
                                  <CheckCircle2 className="w-3 h-3 text-[#D8E2FD]" /> 是
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleAnswerQuestion(q.id, 'no')}
                                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs flex items-center gap-1 shadow-2xs active:scale-95"
                                >
                                  <XCircle className="w-3 h-3" /> 否
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleAnswerQuestion(q.id, 'uncertain')}
                                  className="px-3 py-1 rounded-lg bg-[#BDC6E3] hover:bg-[#CAD4EE] text-[#2C3345] font-semibold text-xs flex items-center gap-1 shadow-2xs active:scale-95"
                                >
                                  <QuestionIcon className="w-3 h-3" /> 不确定
                                </button>
                              </div>

                              {/* AI 百科查证小按钮 */}
                              <button
                                type="button"
                                onClick={() => handleFactCheck(q)}
                                disabled={fc?.loading}
                                className="px-2.5 py-1 rounded-lg border border-[#BDC6E3] hover:border-[#545E79] bg-white text-[#545E79] text-[11px] font-medium flex items-center gap-1 transition-all active:scale-95"
                                title="核查事实"
                              >
                                {fc?.loading ? (
                                  <Loader2 className="w-3 h-3 animate-spin text-[#545E79]" />
                                ) : (
                                  <Sparkles className="w-3 h-3 text-[#545E79]" />
                                )}
                                <span>AI 查证</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* 出题人线索快捷提示 */}
                {isMaster && (
                  <div className="pt-3 mt-3 border-t border-[#CAD4EE]/40 space-y-1.5">
                    <span className="text-[11px] font-bold text-[#545E79] flex items-center gap-1">
                      <Lightbulb className="w-3.5 h-3.5 text-[#545E79]" />
                      快捷提示
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          handleProvideHint(
                            `字数提示：这个词一共有 ${session.secret_word?.length || 2} 个字`
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] border border-[#BDC6E3] text-[#545E79] text-[11px] font-medium transition-colors"
                      >
                        字数 ({session.secret_word?.length || 2}字)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleProvideHint(`首字提示：第一个字是“${session.secret_word?.[0] || ''}”`)
                        }
                        className="px-2.5 py-1 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] border border-[#BDC6E3] text-[#545E79] text-[11px] font-medium transition-colors"
                      >
                        首字 ({session.secret_word?.[0] || ''})
                      </button>
                      {session.secret_word_category && (
                        <button
                          type="button"
                          onClick={() =>
                            handleProvideHint(`分类：属于【${session.secret_word_category}】`)
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] border border-[#BDC6E3] text-[#545E79] text-[11px] font-medium transition-colors"
                        >
                          分类提示
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 猜词人提问输入与 AI 思路助手 */}
              {!isMaster && (
                <div className="pt-3 mt-3 border-t border-[#CAD4EE]/40 space-y-2.5">
                  {/* AI 思路助手面板 */}
                  <div className="bg-[#F5F8FE] rounded-xl border border-[#BDC6E3] p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-[#2C3345]">
                        <Sparkles className="w-3.5 h-3.5 text-[#545E79]" />
                        <span>AI 思路助手</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleRequestAIRecommend}
                          disabled={aiLoading}
                          className="px-2.5 py-1 rounded-lg bg-white border border-[#BDC6E3] hover:border-[#545E79] text-[11px] font-medium text-[#545E79] flex items-center gap-1 shadow-2xs active:scale-95"
                        >
                          {aiAction === 'recommend' ? (
                            <Loader2 className="w-3 h-3 animate-spin text-[#545E79]" />
                          ) : (
                            <Lightbulb className="w-3 h-3 text-[#545E79]" />
                          )}
                          <span>{aiAction === 'recommend' ? '思考中...' : '推荐下一问'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleRequestAIHint}
                          disabled={aiLoading}
                          className="px-2.5 py-1 rounded-lg bg-white border border-[#BDC6E3] hover:border-[#545E79] text-[11px] font-medium text-[#545E79] flex items-center gap-1 shadow-2xs active:scale-95"
                        >
                          {aiAction === 'hint' ? (
                            <Loader2 className="w-3 h-3 animate-spin text-[#545E79]" />
                          ) : (
                            <Compass className="w-3 h-3 text-[#545E79]" />
                          )}
                          <span>{aiAction === 'hint' ? '思考中...' : '阶段提示'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleEvaluateOffTrack}
                          disabled={aiLoading}
                          className="px-2.5 py-1 rounded-lg bg-white border border-[#BDC6E3] hover:border-[#545E79] text-[11px] font-medium text-[#545E79] flex items-center gap-1 shadow-2xs active:scale-95"
                        >
                          {aiAction === 'offtrack' ? (
                            <Loader2 className="w-3 h-3 animate-spin text-[#545E79]" />
                          ) : (
                            <AlertTriangle className="w-3 h-3 text-[#545E79]" />
                          )}
                          <span>{aiAction === 'offtrack' ? '评估中...' : '偏航评估'}</span>
                        </button>
                        {aiLoading && (
                          <button
                            type="button"
                            onClick={handleCancelAIAction}
                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-medium text-[#64708F]"
                          >
                            取消
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 非阻塞内联 AI 错误提示条 */}
                    {aiError && (
                      <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-700 flex flex-wrap items-center justify-between gap-2 animate-fade-in">
                        <span className="flex items-start gap-1.5 min-w-0 flex-1 break-words">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{aiError.message}</span>
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {aiError.retryAction && (
                            <button
                              type="button"
                              onClick={() => {
                                if (aiError.retryAction === 'recommend') void handleRequestAIRecommend();
                                else if (aiError.retryAction === 'hint') void handleRequestAIHint();
                                else if (aiError.retryAction === 'offtrack') void handleEvaluateOffTrack();
                              }}
                              className="px-2 py-0.5 rounded-md bg-white border border-rose-200 text-rose-700 hover:bg-rose-100 font-semibold"
                            >
                              重试
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setShowAISettings(true)}
                            className="px-2 py-0.5 rounded-md bg-white border border-[#BDC6E3] text-[#545E79] hover:bg-[#EEF3FD] font-semibold"
                          >
                            检查 AI 设置
                          </button>
                        </div>
                      </div>
                    )}

                    {/* AI 推荐问题展示 (一键填入输入框) */}
                    {aiRecommendations && aiRecommendations.length > 0 && (
                      <div className="space-y-1.5 pt-1 border-t border-[#CAD4EE]/40 animate-fade-in">
                        <span className="text-[10px] text-[#64708F] block font-mono">
                          推荐问题：
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                          {aiRecommendations.map((rec, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => fillQuestionInput(rec.question)}
                              className="p-2 rounded-lg bg-white border border-[#BDC6E3] hover:border-[#545E79] text-left transition-all group shadow-2xs"
                            >
                              <span className="text-[11px] font-semibold text-[#2C3345] group-hover:text-[#545E79] block">
                                {rec.question}
                              </span>
                              <span className="text-[10px] text-[#64708F] mt-0.5 block line-clamp-1">
                                {rec.rationale}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* AI 阶段提示展示 */}
                    {stageHint && (
                      <div className="p-2.5 rounded-lg bg-white border border-[#BDC6E3] text-xs text-[#2C3345] space-y-1 animate-fade-in">
                        <div className="font-bold text-[#545E79] flex items-center gap-1 text-[11px]">
                          <Compass className="w-3.5 h-3.5" />
                          <span>方向：{stageHint.direction}</span>
                        </div>
                        <p className="text-[11px] text-[#64708F] leading-relaxed">
                          {stageHint.hint}
                        </p>
                      </div>
                    )}

                    {/* AI 偏航评估展示（区分 AI 评估 vs 本地规则及降级原因） */}
                    {offTrackResult && (
                      <div
                        className={`p-2.5 rounded-lg border text-xs leading-relaxed animate-fade-in space-y-1 ${
                          offTrackResult.status === 'effective'
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                            : offTrackResult.status === 'possible_off_track'
                            ? 'bg-amber-50/70 border-amber-300 text-amber-950'
                            : 'bg-white border-[#BDC6E3] text-[#64708F]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[11px]">
                            {offTrackResult.status === 'effective'
                              ? '✔ 推进正常'
                              : offTrackResult.status === 'possible_off_track'
                              ? '⚠ 可能偏航'
                              : 'ℹ 信息补充中'}
                          </span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-medium border shrink-0 ${
                              offTrackResult.source === 'ai'
                                ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                                : 'bg-slate-100 border-slate-200 text-slate-600'
                            }`}
                          >
                            {offTrackResult.source === 'ai' ? 'AI 评估' : '本地规则'}
                          </span>
                        </div>
                        <p className="text-[11px]">{offTrackResult.rationale}</p>
                        {offTrackResult.fallbackReason && (
                          <p className="text-[10px] opacity-80 break-words">
                            降级原因：{offTrackResult.fallbackReason}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 提问输入表单 */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleAskQuestion(questionInput);
                    }}
                    className="flex gap-2"
                  >
                    <input
                      ref={questionInputRef}
                      type="text"
                      disabled={submitting}
                      placeholder="输入是非问题..."
                      value={questionInput} maxLength={1000}
                      onChange={(e) => setQuestionInput(e.target.value)}
                      className="flex-1 min-w-0 px-3.5 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#545E79] bg-[#F7FAFE] text-[#2C3345] disabled:bg-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={!questionInput.trim() || submitting}
                      className="px-4 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-semibold shadow-xs transition-all flex items-center gap-1 shrink-0 active:scale-95"
                    >
                      <Send className="w-3.5 h-3.5" /> 提问
                    </button>
                  </form>

                  {/* 预设快捷问题 */}
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_QUESTIONS.slice(0, 3).map((qq, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => fillQuestionInput(qq)}
                        className="text-[11px] px-2.5 py-1 rounded-lg bg-[#EEF3FD] text-[#545E79] hover:bg-[#D8E2FD] border border-[#BDC6E3] transition-colors"
                      >
                        + {qq}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 右侧：正式竞猜面板与历史猜测 (占1列) */}
          <div className="space-y-4">
            <div className="bg-white rounded-2xl p-5 border border-[#BDC6E3] shadow-xs space-y-4">
              <h3 className="text-xs font-bold text-[#2C3345] flex items-center gap-1.5 font-mono uppercase">
                <Trophy className="w-4 h-4 text-[#545E79]" />
                正式竞猜
              </h3>

              {!isMaster ? (
                <form onSubmit={handleMakeGuess} className="space-y-3">
                  <input
                    type="text"
                    placeholder="输入猜词..."
                    value={guessInput} maxLength={1000}
                    onChange={(e) => setGuessInput(e.target.value)}
                    className="w-full min-w-0 px-3 py-2 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-base sm:text-sm font-bold text-center bg-[#F7FAFE] text-[#2C3345]"
                  />
                  <button
                    type="submit"
                    disabled={!guessInput.trim() || submitting}
                    className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-bold text-xs shadow-xs transition-all active:scale-95"
                  >
                    提交猜词
                  </button>

                  {/* 猜词人放弃本局 */}
                  <button
                    type="button"
                    onClick={handleSurrender}
                    className="w-full py-2 rounded-xl border border-rose-200 hover:border-rose-300 text-rose-600 hover:bg-rose-50 text-xs font-semibold flex items-center justify-center gap-1 transition-all active:scale-95"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>放弃本局</span>
                  </button>
                </form>
              ) : (
                <div className="p-3.5 rounded-xl bg-[#F7FAFE] border border-[#BDC6E3]/60 text-xs text-[#545E79] leading-relaxed">
                  <div className="font-semibold text-[#2C3345] mb-1">秘密词语：{session.secret_word || '同步中...'}</div>
                  <div className="text-[11px] text-[#64708F]">{partnerNickname} 竞猜中...</div>
                </div>
              )}

              {/* 历史猜测列表 */}
              <div className="pt-3 border-t border-[#CAD4EE]/40">
                <span className="text-[11px] font-mono text-[#64708F] block mb-2 uppercase">
                  猜测历史 ({records.length})
                </span>
                {records.length === 0 ? (
                  <p className="text-xs text-slate-300 font-mono">暂无猜测</p>
                ) : (
                  <div className="space-y-1.5 max-h-[160px] overflow-y-auto no-scrollbar">
                    {records.map((r) => (
                      <div
                        key={r.id}
                        className={`px-3 py-1.5 rounded-lg text-xs flex items-center justify-between ${
                          r.is_correct
                            ? 'bg-[#EEF3FD] text-[#545E79] font-bold border border-[#BDC6E3]'
                            : 'bg-[#F7FAFE] text-[#64708F] border border-[#BDC6E3]/60'
                        }`}
                      >
                        <span>{r.guess_text}</span>
                        <span className="font-mono text-[11px]">
                          {r.is_correct ? '正确 🎯' : '错误 ❌'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 阶段 3：回合结算页 */}
      {session.status === 'settled' && (
        <div className="bg-white rounded-2xl p-8 border border-[#BDC6E3] shadow-lg text-center space-y-5 max-w-md mx-auto animate-fade-in my-auto">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#545E79] text-white flex items-center justify-center shadow-md border border-[#64708F]">
            <Trophy className="w-7 h-7 text-[#D8E2FD]" />
          </div>

          <div>
            <h2 className="text-lg font-bold text-[#2C3345]">
              {session.result === 'guessed'
                ? '🎉 猜出秘密词语！'
                : '🏳️ 已放弃本局'}
            </h2>
            <p className="text-xs text-[#64708F] mt-1 font-mono">
              秘密词语: <strong className="text-sm text-[#2C3345] font-bold">{session.secret_word}</strong>
              {session.secret_word_category && (
                <span className="text-[#64708F] ml-1">({session.secret_word_category})</span>
              )}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 py-2 bg-[#F7FAFE] rounded-xl border border-[#BDC6E3] text-xs">
            <div>
              <span className="text-[#64708F] block text-[11px] font-mono">提问次数</span>
              <strong className="text-xs font-bold text-[#2C3345] font-mono">
                {questions.filter(q => !q.is_hint).length} 次
              </strong>
            </div>
            <div>
              <span className="text-[#64708F] block text-[11px] font-mono">错误猜测</span>
              <strong className="text-xs font-bold text-[#2C3345] font-mono">
                {session.wrong_guesses_count || 0}
              </strong>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
            <button
              onClick={() => handleStartNewRound(true)}
              className="flex-1 py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white font-semibold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 active:scale-95 touch-manipulation cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              互换再来一局
            </button>
            <button
              onClick={() => handleStartNewRound(false)}
              className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] text-[#545E79] font-semibold text-xs hover:bg-[#EEF3FD] transition-colors active:scale-95 touch-manipulation cursor-pointer"
            >
              继续
            </button>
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
