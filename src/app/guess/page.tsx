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
import { supabase, isSupabaseConfigured, createUuid, isValidUuid } from '@/lib/supabase/client';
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
  const revRef = useRef<number>(0);
  const dbSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionRef = useRef<GuessSession | null>(null);
  sessionRef.current = session;
  // 防护本端刚完成选词后的瞬态陈旧 DB 回声把 secret_word 覆写回 null
  const recentLocalSelectRef = useRef<{ sessionId: string; secretWord: string; until: number } | null>(null);

  const initOrFetchSession = useCallback(async () => {
    if (!pairCode) return;

    if (!isSupabaseConfigured) {
      const localWords = getRandomWords(4, selectedThemeRef.current);
      setCandidateWords(localWords);
      const mockSession: GuessSession = {
        id: 'mock-guess-session',
        pair_code: pairCode,
        round_number: 1,
        status: 'word_selection',
        master_id: hostId,
        guesser_id: guestId,
        theme: selectedThemeRef.current,
        secret_word: null,
        secret_word_category: null,
        secret_word_note: null,
        questions_count: 0,
        wrong_guesses_count: 0,
        result: null,
        created_at: new Date().toISOString(),
        ended_at: null,
      };
      setSession(mockSession);
      setLoading(false);
      return;
    }

    try {
      const { data: activeSession } = await supabase
        .from('guess_sessions')
        .select('*')
        .eq('pair_code', pairCode)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (activeSession) {
        const isRecognizedMaster =
          activeSession.master_id === hostId ||
          activeSession.master_id === guestId ||
          activeSession.master_id.includes('host') ||
          activeSession.master_id.includes('guest');

        let sessionObj = activeSession as GuessSession;
        if (!isRecognizedMaster && activeSession.status === 'word_selection') {
          sessionObj = {
            ...sessionObj,
            master_id: hostId,
            guesser_id: guestId,
          };
          supabase
            .from('guess_sessions')
            .update({ master_id: hostId, guesser_id: guestId })
            .eq('id', activeSession.id);
        }

        const guard = recentLocalSelectRef.current;
        if (
          guard &&
          guard.sessionId === sessionObj.id &&
          guard.until > Date.now() &&
          !sessionObj.secret_word &&
          sessionObj.status === 'word_selection'
        ) {
          sessionObj = {
            ...sessionObj,
            status: 'playing',
            secret_word: guard.secretWord,
          };
        }
        setSession(sessionObj);
        const sessionTs = new Date(
          (sessionObj as any).updated_at || sessionObj.created_at || Date.now()
        ).getTime();
        if (!Number.isNaN(sessionTs)) {
          revRef.current = Math.max(revRef.current, sessionTs);
        }

        // 并发查询问题与猜词记录，消除串行瀑布流
        const [qRes, rRes] = await Promise.all([
          supabase
            .from('guess_questions')
            .select('*')
            .eq('session_id', activeSession.id)
            .order('question_number', { ascending: true }),
          supabase
            .from('guess_records')
            .select('*')
            .eq('session_id', activeSession.id)
            .order('created_at', { ascending: true }),
        ]);

        setQuestions((qRes.data as GuessQuestion[]) || []);
        setRecords((rRes.data as GuessRecord[]) || []);
      } else {
        const { data: newSession } = await supabase
          .from('guess_sessions')
          .insert({
            pair_code: pairCode,
            round_number: 1,
            status: 'word_selection',
            master_id: hostId,
            guesser_id: guestId,
            theme: selectedThemeRef.current,
          })
          .select()
          .single();

        if (newSession) {
          setSession(newSession as GuessSession);
          const createdTs = new Date(
            (newSession as any).updated_at || newSession.created_at || Date.now()
          ).getTime();
          if (!Number.isNaN(createdTs)) {
            revRef.current = Math.max(revRef.current, createdTs);
          }
        }
      }
    } catch (e) {
      console.error('拉取 GuessWhat 会话失败:', e);
    } finally {
      setLoading(false);
    }
  }, [pairCode, hostId, guestId]);

  useEffect(() => {
    initOrFetchSession();
  }, [initOrFetchSession, reconnectTick]);

  useEffect(() => {
    setCandidateWords(getRandomWords(4, selectedTheme));
  }, [selectedTheme]);

  // 订阅全局单频道 GUESS:STATE_UPDATE（支持单调版本号 rev 防乱序与增量按 id 幂等合并）
  useEffect(() => {
    if (!pairCode) return;

    const unsub = onBroadcast('GUESS:STATE_UPDATE', (payload: {
      rev?: number;
      session?: GuessSession | null;
      question?: GuessQuestion;
      deletedQuestionId?: string;
      record?: GuessRecord;
      reset?: boolean;
      sound?: 'ding' | 'victory';
    }) => {
      if (!payload) return;
      if (payload.reset) {
        revRef.current = Math.max(
          revRef.current,
          typeof payload.rev === 'number' ? payload.rev : Date.now()
        );
      } else if (typeof payload.rev === 'number') {
        if (payload.rev <= revRef.current) return;
        revRef.current = payload.rev;
      }
      if (payload.session) {
        const incoming = payload.session;
        setSession((prev) => {
          if (
            !payload.reset &&
            incoming.status === 'playing' &&
            !incoming.secret_word &&
            prev?.id === incoming.id &&
            prev?.secret_word
          ) {
            return { ...incoming, secret_word: prev.secret_word };
          }
          return incoming;
        });
      }
      if (payload.reset) {
        recentLocalSelectRef.current = null;
        setQuestions([]);
        setRecords([]);
        setCustomWord('');
        setQuestionInput('');
        setGuessInput('');
        resetRoundAIState();
      }
      if (payload.deletedQuestionId) {
        const delId = payload.deletedQuestionId;
        factCheckAbortsRef.current[delId]?.abort();
        delete factCheckAbortsRef.current[delId];
        setQuestions((prev) => prev.filter((q) => q.id !== delId));
        setFactChecks((prev) => {
          if (!(delId in prev)) return prev;
          const next = { ...prev };
          delete next[delId];
          return next;
        });
      }
      if (payload.question) {
        const incomingQ = payload.question;
        setQuestions((prev) => {
          const idx = prev.findIndex((q) => q.id === incomingQ.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = incomingQ;
            return next;
          }
          return [...prev, incomingQ].sort((a, b) => a.question_number - b.question_number);
        });
      }
      if (payload.record) {
        const incomingR = payload.record;
        setRecords((prev) => {
          if (prev.some((r) => r.id === incomingR.id)) return prev;
          return [...prev, incomingR];
        });
      }

      if (payload.sound === 'ding') soundEffects.playDing();
      if (payload.sound === 'victory') {
        soundEffects.playVictory();
        confetti({ particleCount: 120, spread: 80, origin: { y: 0.6 } });
      }
    });

    const unsubDb = onBroadcast('DB:GUESS_CHANGED', (evt: { table?: string; change?: any }) => {
      if (!evt?.table || !evt?.change) return;
      const { table, change } = evt;
      const row = change?.new;
      const curSession = sessionRef.current;

      if (table === 'guess_questions') {
        if (change.eventType === 'DELETE') {
          const delId = change?.old?.id;
          if (delId) {
            setQuestions((prev) => prev.filter((q) => q.id !== delId));
          }
          return;
        }
        if (row?.id && curSession?.id === row.session_id) {
          setQuestions((prev) => {
            const idx = prev.findIndex((q) => q.id === row.id);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = { ...next[idx], ...row };
              return next;
            }
            return [...prev, row as GuessQuestion].sort((a, b) => a.question_number - b.question_number);
          });
        }
        return;
      }

      if (table === 'guess_records' && row?.id && curSession?.id === row.session_id) {
        setRecords((prev) => {
          if (prev.some((r) => r.id === row.id)) return prev;
          return [...prev, row as GuessRecord];
        });
        return;
      }

      if (table === 'guess_sessions') {
        const isDelete = change.eventType === 'DELETE';
        if (!isDelete) {
          if (!row?.id) return;
          const guard = recentLocalSelectRef.current;
          if (
            guard &&
            guard.sessionId === row.id &&
            guard.until > Date.now() &&
            row.status === 'word_selection' &&
            !row.secret_word
          ) {
            return;
          }
          const changed =
            !curSession ||
            curSession.id !== row.id ||
            curSession.status !== row.status ||
            curSession.round_number !== row.round_number ||
            curSession.master_id !== row.master_id ||
            curSession.guesser_id !== row.guesser_id ||
            curSession.theme !== row.theme ||
            curSession.secret_word !== row.secret_word ||
            curSession.result !== row.result ||
            curSession.questions_count !== row.questions_count ||
            curSession.wrong_guesses_count !== row.wrong_guesses_count;
          if (!changed) return;
        }
        if (dbSyncTimerRef.current) clearTimeout(dbSyncTimerRef.current);
        dbSyncTimerRef.current = setTimeout(() => {
          dbSyncTimerRef.current = null;
          initOrFetchSession();
        }, 450);
      }
    });

    return () => {
      if (dbSyncTimerRef.current) {
        clearTimeout(dbSyncTimerRef.current);
        dbSyncTimerRef.current = null;
      }
      unsub();
      unsubDb();
    };
  }, [pairCode, onBroadcast, initOrFetchSession]);

  const broadcastDelta = (delta: {
    session?: GuessSession | null;
    question?: GuessQuestion;
    deletedQuestionId?: string;
    record?: GuessRecord;
    reset?: boolean;
    sound?: 'ding' | 'victory';
  }) => {
    if (!pairCode) return;
    const nextRev = Math.max(Date.now(), revRef.current + 1);
    revRef.current = nextRev;
    sendBroadcast('GUESS:STATE_UPDATE', {
      ...delta,
      rev: nextRev,
    });
  };

  const handleCategoryChange = (theme: string) => {
    setSelectedTheme(theme);
    setCandidateWords(getRandomWords(4, theme));
  };

  const handleSelectWord = async (word: WordItem | { name: string; theme: string; note?: string }) => {
    if (!session || session.status !== 'word_selection' || !isMaster) return;
    const updated: GuessSession = {
      ...session,
      status: 'playing',
      theme: word.theme,
      secret_word: word.name,
      secret_word_category: word.theme,
      secret_word_note: word.note || null,
    };

    recentLocalSelectRef.current = {
      sessionId: updated.id,
      secretWord: word.name,
      until: Date.now() + 4000,
    };
    setSession(updated);
    setCustomWord('');

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error } = await supabase
        .from('guess_sessions')
        .update({
          status: 'playing',
          theme: word.theme,
          secret_word: word.name,
          secret_word_category: word.theme,
          secret_word_note: word.note || null,
        })
        .eq('id', session.id);
      if (error) console.warn('更新选词状态失败:', error.message);
    }

    soundEffects.playPop();
    broadcastDelta({ session: updated, sound: 'ding' });
  };

  const handleAskQuestion = async (text: string) => {
    const qText = text.trim();
    if (!qText || !session) return;
    setSubmitting(true);

    const nextNumber =
      questions.length > 0
        ? Math.max(...questions.map((item) => item.question_number || 0)) + 1
        : 1;
    const newQ: GuessQuestion = {
      id: createUuid(),
      session_id: session.id,
      pair_code: pairCode || '',
      question_number: nextNumber,
      text: qText,
      answer: null,
      answered_at: null,
      created_at: new Date().toISOString(),
    };

    const nextQuestions = [...questions, newQ];
    const nextSession = { ...session, questions_count: nextQuestions.length };

    setQuestions(nextQuestions);
    setSession(nextSession);
    setQuestionInput('');
    setSubmitting(false);

    soundEffects.playPop();
    broadcastDelta({ session: nextSession, question: newQ, sound: 'ding' });

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error: qErr } = await supabase.from('guess_questions').insert({
        id: newQ.id,
        session_id: session.id,
        pair_code: pairCode,
        question_number: newQ.question_number,
        text: qText,
      });
      if (qErr) console.warn('写入提问失败:', qErr.message);
      const { error: sErr } = await supabase
        .from('guess_sessions')
        .update({ questions_count: nextQuestions.length })
        .eq('id', session.id);
      if (sErr) console.warn('更新提问计数失败:', sErr.message);
    }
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
    if (!session || q.answer) return;
    const nextQuestions = questions.filter((item) => item.id !== q.id);
    const nextSession = { ...session, questions_count: nextQuestions.length };

    setQuestions(nextQuestions);
    setSession(nextSession);
    setFactChecks((prev) => {
      if (!(q.id in prev)) return prev;
      const next = { ...prev };
      delete next[q.id];
      return next;
    });
    fillQuestionInput(q.text);

    soundEffects.playPop();
    broadcastDelta({ session: nextSession, deletedQuestionId: q.id });

    if (isSupabaseConfigured && isValidUuid(q.id)) {
      const { error: delErr } = await supabase.from('guess_questions').delete().eq('id', q.id);
      if (delErr) console.warn('撤回提问失败:', delErr.message);
      if (isValidUuid(session.id)) {
        const { error: sErr } = await supabase
          .from('guess_sessions')
          .update({ questions_count: nextQuestions.length })
          .eq('id', session.id);
        if (sErr) console.warn('更新提问计数失败:', sErr.message);
      }
    }
  };

  const handleAnswerQuestion = async (qId: string, ans: AnswerType) => {
    if (!session) return;
    const answeredAt = new Date().toISOString();
    let updatedQ: GuessQuestion | undefined;
    const nextQuestions = questions.map((q) => {
      if (q.id === qId) {
        updatedQ = { ...q, answer: ans, answered_at: answeredAt };
        return updatedQ;
      }
      return q;
    });

    setQuestions(nextQuestions);
    soundEffects.playDing();
    if (updatedQ) {
      broadcastDelta({ question: updatedQ, sound: 'ding' });
    }

    if (isSupabaseConfigured && isValidUuid(qId)) {
      const { error } = await supabase
        .from('guess_questions')
        .update({
          answer: ans,
          answered_at: answeredAt,
        })
        .eq('id', qId);
      if (error) console.warn('更新回答失败:', error.message);
    }
  };

  const handleMakeGuess = async (e: React.FormEvent) => {
    e.preventDefault();
    const gText = guessInput.trim();
    if (!gText || !session || !session.secret_word) return;

    setSubmitting(true);
    const isCorrect = gText === session.secret_word;

    const newRecord: GuessRecord = {
      id: createUuid(),
      session_id: session.id,
      pair_code: pairCode || '',
      guess_text: gText,
      is_correct: isCorrect,
      created_at: new Date().toISOString(),
    };

    const nextRecords = [...records, newRecord];
    let nextSession = { ...session };

    if (isCorrect) {
      nextSession.status = 'settled';
      nextSession.result = 'guessed';
      nextSession.ended_at = new Date().toISOString();
      soundEffects.playVictory();
      confetti({ particleCount: 150, spread: 80, origin: { y: 0.6 } });
    } else {
      nextSession.wrong_guesses_count = (nextSession.wrong_guesses_count || 0) + 1;
      soundEffects.playPop();
    }

    setRecords(nextRecords);
    setSession(nextSession);
    setGuessInput('');
    setSubmitting(false);

    broadcastDelta({
      session: nextSession,
      record: newRecord,
      sound: isCorrect ? 'victory' : 'ding',
    });

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error: rErr } = await supabase.from('guess_records').insert({
        id: newRecord.id,
        session_id: session.id,
        pair_code: pairCode,
        guess_text: gText,
        is_correct: isCorrect,
      });
      if (rErr) console.warn('写入猜词记录失败:', rErr.message);

      if (isCorrect) {
        const { error: sErr } = await supabase
          .from('guess_sessions')
          .update({
            status: 'settled',
            result: 'guessed',
            ended_at: nextSession.ended_at,
          })
          .eq('id', session.id);
        if (sErr) console.warn('更新猜中结算失败:', sErr.message);
      } else {
        const { error: sErr } = await supabase
          .from('guess_sessions')
          .update({ wrong_guesses_count: nextSession.wrong_guesses_count })
          .eq('id', session.id);
        if (sErr) console.warn('更新错误次数失败:', sErr.message);
      }
    }
  };

  const handleRefreshWords = () => {
    setCandidateWords(getRandomWords(4, selectedTheme));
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
  const handleProvideHint = async (hintText: string) => {
    const text = hintText.trim();
    if (!text || !session) return;
    const nextNumber =
      questions.length > 0
        ? Math.max(...questions.map((item) => item.question_number || 0)) + 1
        : 1;
    const hintQ: GuessQuestion = {
      id: createUuid(),
      session_id: session.id,
      pair_code: pairCode || '',
      question_number: nextNumber,
      text: `💡 线索提示：${text}`,
      answer: 'yes',
      answered_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    };
    const nextQuestions = [...questions, hintQ];
    setQuestions(nextQuestions);
    soundEffects.playDing();
    broadcastDelta({ question: hintQ, sound: 'ding' });

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error } = await supabase.from('guess_questions').insert({
        id: hintQ.id,
        session_id: session.id,
        pair_code: pairCode,
        question_number: hintQ.question_number,
        text: hintQ.text,
        answer: 'yes',
        answered_at: hintQ.answered_at,
      });
      if (error) console.warn('写入线索提示失败:', error.message);
    }
  };

  // 原版放弃本局（认输并揭晓秘密词语，带防误触确认）
  const handleSurrender = async () => {
    if (!session || !session.secret_word) return;
    if (!window.confirm('确定要放弃本局并揭晓秘密词语吗？')) return;

    const nextSession: GuessSession = {
      ...session,
      status: 'settled',
      result: 'surrendered',
      ended_at: new Date().toISOString(),
    };
    setSession(nextSession);
    soundEffects.playPop();
    broadcastDelta({ session: nextSession, sound: 'ding' });

    if (isSupabaseConfigured && isValidUuid(session.id)) {
      const { error } = await supabase
        .from('guess_sessions')
        .update({
          status: 'settled',
          result: 'surrendered',
          ended_at: nextSession.ended_at,
        })
        .eq('id', session.id);
      if (error) console.warn('更新认输状态失败:', error.message);
    }
  };

  // 重置/重新开始第 1 轮
  const handleRestartGame = async () => {
    if (!pairCode) return;
    if (!window.confirm('确定要重新开始对局吗？')) return;

    const restartedSession: GuessSession = {
      id: createUuid(),
      pair_code: pairCode,
      round_number: 1,
      status: 'word_selection',
      master_id: hostId,
      guesser_id: guestId,
      theme: selectedTheme,
      secret_word: null,
      secret_word_category: null,
      secret_word_note: null,
      questions_count: 0,
      wrong_guesses_count: 0,
      result: null,
      created_at: new Date().toISOString(),
      ended_at: null,
    };

    recentLocalSelectRef.current = null;
    setSession(restartedSession);
    setQuestions([]);
    setRecords([]);
    setCustomWord('');
    setQuestionInput('');
    setGuessInput('');
    resetRoundAIState();
    setCandidateWords(getRandomWords(4, selectedTheme));
    soundEffects.playDing();
    broadcastDelta({ session: restartedSession, reset: true, sound: 'ding' });

    if (isSupabaseConfigured) {
      const { error } = await supabase.from('guess_sessions').insert({
        id: restartedSession.id,
        pair_code: pairCode,
        round_number: 1,
        status: 'word_selection',
        master_id: hostId,
        guesser_id: guestId,
        theme: selectedTheme,
      });
      if (error) console.warn('重开 GuessWhat 对局失败:', error.message);
    }
  };

  // 抢占/切换为出题人
  const handleTakeOverMaster = async () => {
    if (!pairCode) return;
    const myMasterId = isHost ? hostId : guestId;
    const otherGuesserId = isHost ? guestId : hostId;
    const updatedSession: GuessSession = {
      ...(session || {
        id: createUuid(),
        pair_code: pairCode,
        round_number: 1,
        status: 'word_selection',
        theme: selectedTheme,
        secret_word: null,
        secret_word_category: null,
        secret_word_note: null,
        questions_count: 0,
        wrong_guesses_count: 0,
        result: null,
        created_at: new Date().toISOString(),
        ended_at: null,
      }),
      status: 'word_selection',
      master_id: myMasterId,
      guesser_id: otherGuesserId,
    };

    recentLocalSelectRef.current = null;
    setSession(updatedSession);
    setQuestions([]);
    setRecords([]);
    setCustomWord('');
    setQuestionInput('');
    setGuessInput('');
    resetRoundAIState();
    soundEffects.playDing();
    broadcastDelta({ session: updatedSession, reset: true, sound: 'ding' });

    if (isSupabaseConfigured) {
      if (session && isValidUuid(session.id)) {
        const { error } = await supabase
          .from('guess_sessions')
          .update({
            status: 'word_selection',
            master_id: myMasterId,
            guesser_id: otherGuesserId,
          })
          .eq('id', session.id);
        if (error) console.warn('抢占出题人更新失败:', error.message);
      } else {
        const { error } = await supabase.from('guess_sessions').insert({
          id: updatedSession.id,
          pair_code: pairCode,
          round_number: 1,
          status: 'word_selection',
          master_id: myMasterId,
          guesser_id: otherGuesserId,
          theme: selectedTheme,
        });
        if (error) console.warn('抢占出题人建局失败:', error.message);
      }
    }
  };

  // 开始新的一轮
  const handleStartNewRound = async (swapRoles: boolean) => {
    if (!pairCode || !session) return;
    const nextMasterId = swapRoles ? session.guesser_id : session.master_id;
    const nextGuesserId = swapRoles ? session.master_id : session.guesser_id;

    const nextSession: GuessSession = {
      id: createUuid(),
      pair_code: pairCode,
      round_number: (session.round_number || 1) + 1,
      status: 'word_selection',
      master_id: nextMasterId,
      guesser_id: nextGuesserId,
      theme: selectedTheme,
      secret_word: null,
      secret_word_category: null,
      secret_word_note: null,
      questions_count: 0,
      wrong_guesses_count: 0,
      result: null,
      created_at: new Date().toISOString(),
      ended_at: null,
    };

    recentLocalSelectRef.current = null;
    setSession(nextSession);
    setQuestions([]);
    setRecords([]);
    setCustomWord('');
    setQuestionInput('');
    setGuessInput('');
    resetRoundAIState();
    setCandidateWords(getRandomWords(4, selectedTheme));
    soundEffects.playDing();
    broadcastDelta({ session: nextSession, reset: true, sound: 'ding' });

    if (isSupabaseConfigured) {
      const { error } = await supabase.from('guess_sessions').insert({
        id: nextSession.id,
        pair_code: pairCode,
        round_number: nextSession.round_number,
        status: 'word_selection',
        master_id: nextMasterId,
        guesser_id: nextGuesserId,
        theme: selectedTheme,
      });
      if (error) console.warn('开启新一轮 GuessWhat 失败:', error.message);
    }
  };

  if (loading || !session) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center space-y-3">
        <div className="w-8 h-8 rounded-full border-2 border-[#545E79] border-t-transparent animate-spin" />
        <p className="text-xs text-[#64708F] font-mono">加载中...</p>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 max-w-6xl mx-auto space-y-4 px-2 sm:px-4 py-2">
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
            <span className="max-w-[120px] sm:max-w-[160px] truncate">AI: {aiModelName}</span>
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
                  value={customWord}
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
                            q.text.startsWith('💡 线索提示')
                              ? 'bg-amber-50/70 border-amber-200'
                              : 'bg-[#F7FAFE] border-[#BDC6E3]/60'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span
                              className={`font-medium leading-relaxed ${
                                q.text.startsWith('💡 线索提示')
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
                                {!isMaster && !q.text.startsWith('💡 线索提示') && (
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
                      value={questionInput}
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
                    value={guessInput}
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
                {questions.length} 次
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
