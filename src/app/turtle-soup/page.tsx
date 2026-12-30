'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  Lightbulb,
  Loader2,
  Pin,
  RefreshCw,
  Send,
  Settings,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import { usePairAuth } from '@/context/PairAuthContext';
import { useTurtleSoup } from '@/hooks/useTurtleSoup';
import { getAIModelDisplayName, isAIConfigured } from '@/lib/ai/guessAI';
import {
  MAX_HINTS,
  MODE_META,
  SOUP_TYPE_META,
  VERDICT_META,
  type PlayerSlot,
  type TurtleSoupFilter,
} from '@/lib/turtleSoup/types';
import { TurtleSoupSetup } from '@/components/turtleSoup/TurtleSoupSetup';
import { CustomPuzzleModal } from '@/components/turtleSoup/CustomPuzzleModal';
import {
  ClueBoardContent,
  ClueBoardMobileDrawer,
} from '@/components/turtleSoup/ClueBoardDrawer';
import { HostPanel } from '@/components/turtleSoup/HostPanel';
import { SettlementCard } from '@/components/turtleSoup/SettlementCard';

const GlobalSettingsModal = dynamic(() => import('@/components/common/GlobalSettingsModal'), {
  ssr: false,
});

const FILTER_OPTIONS: Array<{ value: TurtleSoupFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'YES', label: '是' },
  { value: 'PARTIAL', label: '接近了' },
  { value: 'NO', label: '不是' },
  { value: 'IRRELEVANT', label: '无关' },
];

export default function TurtleSoupPage() {
  const router = useRouter();
  const {
    account,
    pairCode,
    userId,
    nickname,
    partnerNickname,
    isHost,
    isLoading: authLoading,
    reconnectTick,
    sendBroadcast,
    onBroadcast,
  } = usePairAuth();

  const mySlot: PlayerSlot = isHost ? 'host' : 'guest';
  const partnerSlot: PlayerSlot = mySlot === 'host' ? 'guest' : 'host';

  const {
    session,
    messages,
    customPuzzles,
    loading,
    error,
    aiThinking,
    partnerThinking,
    retryable,
    clearRetryable,
    toast,
    publishingMoment,
    refresh,
    resumable,
    resume,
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
  } = useTurtleSoup({
    accountId: account?.id,
    roomCode: pairCode,
    mySlot,
    myUserId: userId,
    myNickname: nickname || '我',
    partnerNickname: partnerNickname || 'TA',
    reconnectTick,
    sendBroadcast,
    onBroadcast,
  });

  const [showAISettings, setShowAISettings] = useState(false);
  const [aiModelName, setAiModelName] = useState('未配置');
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [showClueDrawer, setShowClueDrawer] = useState(false);
  const [showSoloRevealConfirm, setShowSoloRevealConfirm] = useState(false);

  const [inputMode, setInputMode] = useState<'question' | 'guess_bottom'>('question');
  const [draft, setDraft] = useState('');
  const [filter, setFilter] = useState<TurtleSoupFilter>('all');
  const streamEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!authLoading && !pairCode) {
      router.replace('/');
    }
  }, [authLoading, pairCode, router]);

  useEffect(() => {
    const syncModel = () => setAiModelName(getAIModelDisplayName(pairCode || undefined));
    syncModel();
    if (typeof window === 'undefined') return;
    window.addEventListener('duo_ai_config_updated', syncModel);
    return () => window.removeEventListener('duo_ai_config_updated', syncModel);
  }, [pairCode]);

  // 刷新后恢复当前对局的筛选档位
  useEffect(() => {
    if (!session?.id || typeof window === 'undefined') return;
    let saved: string | null = null;
    try { saved = localStorage.getItem(`duo_turtle_filter_${session.id}`); } catch {}
    if (saved && ['all', 'YES', 'PARTIAL', 'NO', 'IRRELEVANT'].includes(saved)) {
      setFilter(saved as TurtleSoupFilter);
    } else {
      setFilter('all');
    }
  }, [session?.id]);

  const handleSetFilter = (next: TurtleSoupFilter) => {
    setFilter(next);
    if (session?.id && typeof window !== 'undefined') {
      try { localStorage.setItem(`duo_turtle_filter_${session.id}`, next); } catch {}
    }
  };

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, session?.status]);

  const filteredMessages = useMemo(() => {
    if (filter === 'all') return messages;
    return messages.filter((m) => m.msg_type === 'question' && m.verdict === filter);
  }, [messages, filter]);

  const pinnedMessages = useMemo(() => {
    if (!session) return [];
    const pinSet = new Set(session.pinned_message_ids);
    return messages.filter((m) => pinSet.has(m.id));
  }, [messages, session]);

  const isHumanHostRole = Boolean(
    session && session.mode === 'human_host' && session.host_slot === mySlot
  );
  const isPlaying = session?.status === 'playing';
  const isLockedByAI = aiThinking || partnerThinking;
  const isCoopWaitingPartner = Boolean(
    session && session.mode === 'coop_ai' && isPlaying && session.current_turn_slot !== mySlot
  );
  const inputDisabled = Boolean(isLockedByAI || isCoopWaitingPartner);

  const myVotedReveal = Boolean(session?.reveal_votes.includes(mySlot));
  const partnerVotedReveal = Boolean(session?.reveal_votes.includes(partnerSlot));
  const totalPoints = session?.puzzle_snapshot.point_count ?? session?.puzzle_snapshot.key_points.length ?? 0;
  const matchedCount = session?.matched_point_ids.length || 0;
  const hintsLeft = Math.max(0, MAX_HINTS - (session?.hint_count || 0));

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || inputDisabled || !session) return;
    if (session.mode !== 'human_host' && !isAIConfigured(pairCode || undefined)) {
      setShowAISettings(true);
      return;
    }
    setDraft('');
    try {
      if (inputMode === 'question') await submitQuestion(text);
      else await submitGuessBottom(text);
    } catch { setDraft(prev => prev || text); }
  };

  const handleRetry = async () => {
    if (!retryable) return;
    if (retryable.type === 'question' && retryable.content) {
      await submitQuestion(retryable.content, retryable.messageId);
    } else if (retryable.type === 'guess_bottom' && retryable.content) {
      await submitGuessBottom(retryable.content, retryable.messageId);
    } else if (retryable.type === 'hint') {
      await requestAIHint(retryable.messageId);
    }
  };

  if (authLoading || !pairCode) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-xs text-[#64708F]">
        加载中...
      </div>
    );
  }

  return (
    <div className="w-full h-[calc(100dvh-2.75rem-env(safe-area-inset-top))] sm:h-[calc(100dvh-3rem-env(safe-area-inset-top))] flex flex-col overflow-hidden bg-[#EEF3FD]">
      {loading ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-[#64708F]">
          <Loader2 className="w-5 h-5 animate-spin text-[#545E79]" />
          <span className="text-xs">正在同步海龟汤对局...</span>
        </div>
      ) : error ? (
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-white rounded-2xl border border-rose-200 p-4 space-y-3 text-center">
            <AlertCircle className="w-6 h-6 text-rose-500 mx-auto" />
            <p className="text-xs text-rose-700 leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={refresh}
              className="px-4 py-2 rounded-xl bg-[#545E79] text-white text-xs font-bold"
            >
              重新加载
            </button>
          </div>
        </div>
      ) : !session ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          {resumable.length > 0 && (
            <div className="flex justify-center gap-2 pt-3">
              {resumable.map(game => (
                <button key={game.id} type="button" onClick={() => resume(game.id)}
                  className="rounded-xl bg-white text-[#545E79] px-4 py-3 text-sm font-semibold">
                  继续{game.mode === 'solo_ai' ? '单人练习' : '双人对局'}
                </button>
              ))}
            </div>
          )}
          <TurtleSoupSetup
            pairCode={pairCode}
            mySlot={mySlot}
            customPuzzles={customPuzzles}
            onOpenAISettings={() => setShowAISettings(true)}
            onOpenCustomManager={() => setShowCustomModal(true)}
            onStart={startNewSession}
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 w-full max-w-6xl mx-auto flex flex-col lg:grid lg:grid-cols-[1fr_290px] overflow-hidden">
          {/* 左侧主游戏区 */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* 顶部紧凑状态栏 */}
            <div className="shrink-0 bg-white border-b border-[#CAD4EE] px-3 py-2 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    disabled={isLockedByAI}
                    onClick={leaveToSetup}
                    className="p-1.5 rounded-lg bg-[#F5F8FE] hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[#545E79] shrink-0"
                    title="返回开局设置"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </button>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold border shrink-0 ${
                      SOUP_TYPE_META[session.soup_type].badge
                    }`}
                  >
                    {SOUP_TYPE_META[session.soup_type].label}
                  </span>
                  <span className="text-xs font-bold text-[#2C3345] truncate">
                    {MODE_META[session.mode].shortLabel}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {/* 进度条 */}
                  <span
                    className="px-2 py-1 rounded-full bg-[#EEF3FD] border border-[#BDC6E3] text-[11px] font-bold text-[#2C3345] font-mono"
                    data-testid="turtle-progress-badge"
                  >
                    真相 {matchedCount}/{totalPoints}
                  </span>

                  {/* 移动端线索板抽屉入口 */}
                  <button
                    type="button"
                    onClick={() => setShowClueDrawer(true)}
                    data-testid="clue-drawer-open-btn"
                    className="lg:hidden inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[#F5F8FE] border border-[#CAD4EE] text-[11px] font-semibold text-[#545E79]"
                  >
                    <Pin className="w-3 h-3" />
                    <span>{pinnedMessages.length}</span>
                  </button>

                  {session.mode !== 'human_host' && (
                    <button
                      type="button"
                      onClick={() => setShowAISettings(true)}
                      className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[#F5F8FE] border border-[#CAD4EE] text-[11px] text-[#545E79]"
                      title="AI 设置"
                    >
                      <Settings className="w-3 h-3" />
                      <span>{aiModelName}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 5 档筛选气泡 + 操作 */}
              <div className="flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
                <div className="flex items-center gap-1 shrink-0">
                  {FILTER_OPTIONS.map((opt) => {
                    const active = filter === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-turtle-filter={opt.value}
                        onClick={() => handleSetFilter(opt.value)}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                          active
                            ? 'bg-[#545E79] text-white border-[#545E79]'
                            : 'bg-[#F5F8FE] text-[#545E79] border-[#CAD4EE]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {isPlaying && session.mode !== 'human_host' && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isLockedByAI || hintsLeft === 0}
                      onClick={() => {
                        if (!isAIConfigured(pairCode || undefined)) {
                          setShowAISettings(true);
                          return;
                        }
                        requestAIHint();
                      }}
                      data-testid="turtle-hint-btn"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-amber-50 hover:bg-amber-100 disabled:opacity-50 border border-amber-200 text-[11px] font-semibold text-amber-800"
                    >
                      <Lightbulb className="w-3 h-3" />
                      <span>提示 {hintsLeft}/{MAX_HINTS}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isLockedByAI}
                      onClick={() => {
                        if (session.mode === 'solo_ai') {
                          setShowSoloRevealConfirm(true);
                        } else {
                          toggleRevealVote(false);
                        }
                      }}
                      data-testid="turtle-reveal-btn"
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-full border text-[11px] font-semibold ${
                        myVotedReveal
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-white text-[#64708F] border-[#CAD4EE] hover:bg-[#F5F8FE]'
                      }`}
                    >
                      <Eye className="w-3 h-3" />
                      <span>
                        {session.mode === 'coop_ai' && session.reveal_votes.length > 0
                          ? `看汤底(${session.reveal_votes.length}/2)`
                          : '看汤底'}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* 双人合作：对方请求看汤底确认条 */}
              {isPlaying && session.mode === 'coop_ai' && partnerVotedReveal && !myVotedReveal && (
                <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-xs text-amber-900">
                  <span>对方想看汤底，是否同意？（1/2）</span>
                  <button
                    type="button"
                    onClick={() => toggleRevealVote(false)}
                    data-testid="agree-reveal-btn"
                    className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold shrink-0"
                  >
                    同意揭晓
                  </button>
                </div>
              )}

              {isPlaying && session.mode === 'coop_ai' && myVotedReveal && !partnerVotedReveal && (
                <div className="px-3 py-1.5 rounded-xl bg-[#EEF3FD] border border-[#BDC6E3] flex items-center justify-between gap-2 text-xs text-[#3D465C]">
                  <span>已投票看汤底，等待对方确认（1/2）</span>
                  <button
                    type="button"
                    onClick={() => toggleRevealVote(false)}
                    className="text-[11px] font-semibold underline shrink-0"
                  >
                    取消
                  </button>
                </div>
              )}
            </div>

            {/* 中间滚动区：汤面 + 主持人面板 / 问答流 / 结算卡片 */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-3">
              {/* 汤面卡片（双方永远可见） */}
              <section
                className="bg-white rounded-2xl border border-[#BDC6E3] p-3.5 shadow-xs space-y-1.5"
                data-testid="turtle-surface-card"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-extrabold text-[#2C3345]">
                    {session.puzzle_snapshot.title}
                  </h2>
                  <span className="text-[10px] text-[#9BA8C8] font-mono">
                    已命中核心真相 {matchedCount} / {totalPoints}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-[#3D465C] leading-relaxed">
                  {session.puzzle_snapshot.surface}
                </p>
              </section>

              {/* 人工主持专属面板：严格仅 host_slot 在 playing 期间可见，侦探端 DOM 完全不渲染汤底与 key_points */}
              {isPlaying && isHumanHostRole && (
                <HostPanel
                  pairCode={pairCode}
                  session={session}
                  messages={messages}
                  onAnswerQuestion={hostAnswerQuestion}
                  onToggleKeyPoint={hostToggleKeyPoint}
                  onSettle={hostSettleSession}
                  onOpenAISettings={() => setShowAISettings(true)}
                />
              )}

              {/* 结算卡片 */}
              {!isPlaying && (
                <SettlementCard
                  session={session}
                  messages={messages}
                  publishing={publishingMoment}
                  onPublishToMoments={publishToMoments}
                  onPlayAgain={leaveToSetup}
                />
              )}

              {/* 问答消息流 */}
              <div className="space-y-2">
                {filteredMessages.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[#9BA8C8]">
                    {filter === 'all'
                      ? '还没有提问，先问一个能用「是 / 不是」回答的问题吧。'
                      : '当前筛选条件下暂无问答记录'}
                  </div>
                ) : (
                  filteredMessages.map((msg) => {
                    const isPinned = session.pinned_message_ids.includes(msg.id);
                    const vMeta = msg.verdict ? VERDICT_META[msg.verdict] : null;
                    const canPin = msg.msg_type === 'question' || msg.msg_type === 'guess_bottom' || msg.msg_type === 'hint';

                    if (msg.msg_type === 'skip_turn' || msg.role === 'system') {
                      return (
                        <div key={msg.id} className="text-center py-1">
                          <span className="inline-block px-3 py-1 rounded-full bg-white/80 border border-[#CAD4EE] text-[11px] text-[#64708F]">
                            {msg.content}
                          </span>
                        </div>
                      );
                    }

                    if (msg.msg_type === 'hint') {
                      return (
                        <div
                          key={msg.id}
                          className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-start justify-between gap-2"
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                              <span className="text-[10px] font-bold text-amber-700 block">
                                {msg.sender_name}
                              </span>
                              <p className="text-xs text-amber-900 leading-relaxed">{msg.content}</p>
                            </div>
                          </div>
                          {canPin && (
                            <button
                              type="button"
                              onClick={() => togglePinMessage(msg.id)}
                              className={`p-1 rounded-md shrink-0 ${
                                isPinned
                                  ? 'text-[#545E79] bg-white border border-[#545E79]/40'
                                  : 'text-[#9BA8C8] hover:text-[#545E79]'
                              }`}
                              title={isPinned ? '移出线索板' : '钉选到线索板'}
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={msg.id}
                        className={`p-3 rounded-2xl bg-white border shadow-2xs space-y-1.5 ${
                          msg.msg_type === 'guess_bottom'
                            ? 'border-[#545E79]/60 bg-[#F5F8FE]'
                            : 'border-[#CAD4EE]'
                        }`}
                        data-testid={`soup-msg-${msg.id}`}
                        data-verdict={msg.verdict || ''}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] font-semibold text-[#64708F]">
                                {msg.sender_name}
                              </span>
                              {msg.msg_type === 'guess_bottom' && (
                                <span className="px-1.5 py-0.5 rounded bg-[#545E79] text-white text-[10px] font-bold">
                                  猜汤底
                                </span>
                              )}
                            </div>
                            <p className="text-xs sm:text-sm text-[#2C3345] leading-relaxed break-words">
                              {msg.content}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {vMeta ? (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${vMeta.bg} ${vMeta.text} ${vMeta.border}`}
                                data-testid={`soup-verdict-${msg.id}`}
                              >
                                {vMeta.label}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-500 border border-slate-200">
                                待判定
                              </span>
                            )}

                            {canPin && (
                              <button
                                type="button"
                                onClick={() => togglePinMessage(msg.id)}
                                data-testid={`pin-msg-${msg.id}`}
                                className={`p-1 rounded-md border transition-colors ${
                                  isPinned
                                    ? 'bg-[#EEF3FD] text-[#545E79] border-[#545E79]/50'
                                    : 'bg-transparent text-[#9BA8C8] border-transparent hover:bg-[#F5F8FE] hover:text-[#545E79]'
                                }`}
                                title={isPinned ? '移出线索板' : '钉选到线索板'}
                              >
                                <Pin className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}

                {isLockedByAI && (
                  <div className="p-2.5 rounded-xl bg-white border border-[#BDC6E3] text-xs text-[#545E79] flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>AI 裁判思考中…</span>
                  </div>
                )}

                {retryable && (
                  <div
                    className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 space-y-2"
                    data-testid="turtle-retry-banner"
                  >
                    <p className="leading-relaxed">{retryable.error}</p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={isLockedByAI}
                        onClick={handleRetry}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold"
                      >
                        <RefreshCw className="w-3 h-3" />
                        重试判定
                      </button>
                      <button
                        type="button"
                        onClick={clearRetryable}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-600 text-[11px]"
                      >
                        关闭提示
                      </button>
                    </div>
                  </div>
                )}

                <div ref={streamEndRef} />
              </div>
            </div>

            {/* 底部单手友好输入栏（主持人无需在输入框发言，仅侦探与合作玩家展示） */}
            {isPlaying && !isHumanHostRole && (
              <div className="shrink-0 bg-white border-t border-[#CAD4EE] px-3 pt-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg bg-[#EEF3FD] p-0.5 border border-[#CAD4EE]">
                    <button
                      type="button"
                      onClick={() => setInputMode('question')}
                      data-input-mode="question"
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                        inputMode === 'question'
                          ? 'bg-white text-[#2C3345] shadow-2xs'
                          : 'text-[#64708F]'
                      }`}
                    >
                      普通提问
                    </button>
                    <button
                      type="button"
                      onClick={() => setInputMode('guess_bottom')}
                      data-input-mode="guess_bottom"
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                        inputMode === 'guess_bottom'
                          ? 'bg-[#545E79] text-white shadow-2xs'
                          : 'text-[#64708F]'
                      }`}
                    >
                      我要猜汤底
                    </button>
                  </div>

                  {session.mode === 'coop_ai' && !isCoopWaitingPartner && (
                    <button
                      type="button"
                      disabled={isLockedByAI}
                      onClick={skipTurn}
                      data-testid="turtle-skip-turn-btn"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F5F8FE] hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[11px] font-semibold text-[#545E79]"
                    >
                      <SkipForward className="w-3 h-3" />
                      <span>这轮跳过</span>
                    </button>
                  )}

                  {session.mode === 'coop_ai' && isCoopWaitingPartner && (
                    <span className="text-[11px] font-medium text-[#9BA8C8]">
                      等待 {partnerNickname} 提问
                    </span>
                  )}
                </div>

                <form onSubmit={handleSend} className="flex items-center gap-2">
                  <input
                    maxLength={2000}
                    type="text"
                    value={draft}
                    disabled={inputDisabled}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={
                      isCoopWaitingPartner
                        ? '等待对方提问...'
                        : inputMode === 'question'
                        ? '输入一个可用「是/不是」回答的问题...'
                        : '完整描述你推理出的汤底真相...'
                    }
                    data-testid="turtle-input"
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-[#BDC6E3] bg-[#F5F8FE] disabled:bg-slate-100 disabled:text-slate-400 text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-2 focus:ring-[#545E79]"
                  />
                  <button
                    type="submit"
                    disabled={inputDisabled || !draft.trim()}
                    data-testid="turtle-send-btn"
                    className="px-3.5 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{inputMode === 'question' ? '提问' : '猜汤底'}</span>
                  </button>
                </form>
              </div>
            )}
          </div>

          {/* 桌面/平板宽屏右侧共享线索板（无自由推理便签草稿区） */}
          <aside className="hidden lg:flex flex-col min-h-0 bg-white border-l border-[#CAD4EE] overflow-hidden">
            <div className="shrink-0 px-4 py-3 border-b border-[#CAD4EE] bg-[#F5F8FE] flex items-center gap-1.5">
              <Pin className="w-4 h-4 text-[#545E79]" />
              <h3 className="text-xs font-bold text-[#2C3345]">
                共享线索板（{pinnedMessages.length}）
              </h3>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-3">
              <ClueBoardContent
                pinnedMessages={pinnedMessages}
                onUnpin={togglePinMessage}
              />
            </div>
          </aside>
        </div>
      )}

      {/* 移动端线索板抽屉 */}
      <ClueBoardMobileDrawer
        isOpen={showClueDrawer}
        onClose={() => setShowClueDrawer(false)}
        pinnedMessages={pinnedMessages}
        onUnpin={togglePinMessage}
      />

      {/* 单人练手看汤底二次确认 */}
      {showSoloRevealConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={() => setShowSoloRevealConfirm(false)}
        >
          <div
            className="bg-white rounded-2xl border border-[#BDC6E3] p-5 max-w-xs w-full shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-[#2C3345]">确定直接看汤底吗？</h3>
            <p className="text-xs text-[#64708F] leading-relaxed">
              揭晓后本局将直接结束，不再继续提问。
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowSoloRevealConfirm(false)}
                className="flex-1 py-2 rounded-xl border border-[#BDC6E3] text-[#545E79] text-xs font-semibold"
              >
                继续推理
              </button>
              <button
                type="button"
                onClick={async () => {
                  setShowSoloRevealConfirm(false);
                  await toggleRevealVote(true);
                }}
                className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
              >
                确认揭晓
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 自定义题库弹窗 */}
      <CustomPuzzleModal
        key={pairCode}
        isOpen={showCustomModal}
        pairCode={pairCode}
        puzzles={customPuzzles}
        onClose={() => setShowCustomModal(false)}
        onOpenAISettings={() => setShowAISettings(true)}
        onSave={handleSaveCustomPuzzle}
        onDelete={handleDeleteCustomPuzzle}
      />

      {/* 复用全局 AI 设置弹窗 */}
      {showAISettings && (
        <GlobalSettingsModal
          isOpen={showAISettings}
          onClose={() => setShowAISettings(false)}
          onConfigSaved={() => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('duo_ai_config_updated'));
            }
          }}
        />
      )}

      {/* 轻量 Toast */}
      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[80] px-4 py-2 rounded-full bg-[#2C3345] text-white text-xs font-semibold shadow-lg pointer-events-none animate-fade-in">
          {toast}
        </div>
      )}
    </div>
  );
}
