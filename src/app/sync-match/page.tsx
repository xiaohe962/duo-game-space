'use client';

import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  Edit3,
  Flag,
  HeartHandshake,
  Loader2,
  Play,
  Settings,
  Sparkles,
  Zap,
} from 'lucide-react';
import { usePairAuth } from '@/context/PairAuthContext';
import { useSyncMatch } from '@/hooks/useSyncMatch';
import { isAIConfigured, getAIModelDisplayName } from '@/lib/ai/guessAI';
import {
  buildReportSnapshot,
  SYNC_CATEGORIES,
  SYNC_CATEGORY_META,
  SYNC_PROMPT_TYPES,
  SYNC_TYPE_META,
  type PlayerSlot,
  type SyncCategory,
  type SyncPromptType,
} from '@/lib/syncMatch/types';
import { SyncRoundCard } from '@/components/syncMatch/SyncRoundCard';
import { SyncReportCard } from '@/components/syncMatch/SyncReportCard';
import { CustomPromptModal } from '@/components/syncMatch/CustomPromptModal';
import { AITopicModal } from '@/components/syncMatch/AITopicModal';

const GlobalSettingsModal = dynamic(() => import('@/components/common/GlobalSettingsModal'), {
  ssr: false,
});

export default function SyncMatchPage() {
  const router = useRouter();
  const {
    pairCode,
    userId,
    nickname,
    partnerNickname,
    partnerOnline,
    isHost,
    isLoading: authLoading,
    reconnectTick,
    sendBroadcast,
    onBroadcast,
  } = usePairAuth();

  const mySlot: PlayerSlot = isHost ? 'host' : 'guest';
  const hostLabel = isHost ? nickname || '我' : partnerNickname || '房主';
  const guestLabel = isHost ? partnerNickname || '队员' : nickname || '我';

  const {
    session,
    rounds,
    activeRound,
    activeRoundIdx,
    setActiveRoundIdx,
    customPrompts,
    aiQueueCount,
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
    refresh,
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
  } = useSyncMatch({
    roomCode: pairCode,
    mySlot,
    myUserId: userId,
    myNickname: nickname || '我',
    partnerOnline,
    reconnectTick,
    sendBroadcast,
    onBroadcast,
  });

  const [selectedCats, setSelectedCats] = useState<SyncCategory[]>([...SYNC_CATEGORIES]);
  const [selectedTypes, setSelectedTypes] = useState<SyncPromptType[]>([...SYNC_PROMPT_TYPES]);
  const [setupSourceMode, setSetupSourceMode] = useState<'mixed' | 'custom_only'>('mixed');
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [showAITopicModal, setShowAITopicModal] = useState(false);
  const [showAISettings, setShowAISettings] = useState(false);
  const [aiModelName, setAiModelName] = useState('未配置');

  useEffect(() => {
    if (!authLoading && !pairCode) {
      router.replace('/');
    }
  }, [authLoading, pairCode, router]);

  useEffect(() => {
    const sync = () => setAiModelName(getAIModelDisplayName(pairCode || undefined));
    sync();
    if (typeof window === 'undefined') return;
    window.addEventListener('duo_ai_config_updated', sync);
    return () => window.removeEventListener('duo_ai_config_updated', sync);
  }, [pairCode]);

  const toggleCat = (c: SyncCategory) => {
    setSelectedCats((prev) =>
      prev.includes(c) ? (prev.length > 1 ? prev.filter((x) => x !== c) : prev) : [...prev, c]
    );
  };

  const toggleType = (t: SyncPromptType) => {
    setSelectedTypes((prev) =>
      prev.includes(t) ? (prev.length > 1 ? prev.filter((x) => x !== t) : prev) : [...prev, t]
    );
  };

  const handleStartNewFromSetup = async () => {
    if (session?.status === 'playing' && !window.confirm(
      '新开一局会结束当前对局，未揭晓题目将无法补答。若要保留战报，请先继续这一局并结算。确认开启新一局？'
    )) return;
    await startNewSession({
      categories: selectedCats,
      promptTypes: selectedTypes,
      sourceMode: setupSourceMode,
    });
  };

  if (authLoading || !pairCode) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-xs text-[#64708F]">
        加载中...
      </div>
    );
  }

  const aiReady = isAIConfigured(pairCode || undefined);
  const activeSnapshot =
    session?.status === 'finished'
      ? session.report_snapshot || buildReportSnapshot(rounds, mySlot)
      : null;

  return (
    <div className="w-full min-h-[calc(100dvh-2.75rem-env(safe-area-inset-top))] sm:min-h-[calc(100dvh-3rem-env(safe-area-inset-top))] bg-[#EEF3FD] flex flex-col">
      <div className="w-full max-w-2xl mx-auto px-3 sm:px-4 py-3 sm:py-4 flex-1 flex flex-col gap-3">
        {loading ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-[#64708F] py-16">
            <Loader2 className="w-5 h-5 animate-spin text-[#545E79]" />
            <span className="text-xs">正在同步默契同频...</span>
          </div>
        ) : error ? (
          <div className="bg-white rounded-2xl border border-rose-200 p-5 text-center space-y-3">
            <AlertCircle className="w-6 h-6 text-rose-500 mx-auto" />
            <p className="text-xs text-rose-700 leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={refresh}
              className="px-4 py-2 rounded-xl bg-[#545E79] text-white text-xs font-bold"
            >
              重试
            </button>
          </div>
        ) : showSetupView || !session ? (
          <div className="space-y-3">
            {/* 若存在进行中的对局，提供醒目的「继续」入口 */}
            {session?.status === 'playing' && (
              <div className="bg-white rounded-2xl border border-[#545E79] p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-extrabold text-[#2C3345]">有一局正在进行中</span>
                    {pendingUnansweredCount > 0 && (
                      <span
                        className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold"
                        data-testid="sync-setup-pending-badge"
                      >
                        有 {pendingUnansweredCount} 题待作答
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#64708F]">
                    已揭晓 {revealedCount} 题 · 当前默契率 {session.match_rate}%
                  </p>
                </div>
                <button
                  type="button"
                  onClick={continueActiveSession}
                  data-testid="sync-continue-btn"
                  className="px-4 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold shrink-0"
                >
                  继续这一局
                </button>
              </div>
            )}

            {/* 新建对局设置卡 */}
            <section className="bg-white rounded-2xl border border-[#BDC6E3] p-4 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-8 h-8 rounded-lg bg-[#EEF3FD] text-[#545E79] flex items-center justify-center border border-[#CAD4EE]">
                    <HeartHandshake className="w-4 h-4" />
                  </span>
                  <div>
                    <h1 className="text-base font-extrabold text-[#2C3345]">默契同频</h1>
                    <p className="text-[11px] text-[#64708F]">都答完后，再看对方怎么选</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setRevealMode(revealMode === 'ritual' ? 'instant' : 'ritual')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[#F5F8FE] border border-[#CAD4EE] text-[11px] font-semibold text-[#545E79]"
                  title="切换揭晓演出方式"
                >
                  <Zap className="w-3 h-3" />
                  <span>{revealMode === 'ritual' ? '仪式翻牌' : '极速展开'}</span>
                </button>
              </div>

              {/* 分类多选 */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-[#2C3345]">筛选分类（可多选）</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {SYNC_CATEGORIES.map((c) => {
                    const meta = SYNC_CATEGORY_META[c];
                    const active = selectedCats.includes(c);
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => toggleCat(c)}
                        data-sync-cat={c}
                        className={`p-2.5 rounded-xl border text-left transition-all ${
                          active
                            ? `${meta.bg} ${meta.text} ${meta.border} ring-1 ring-current`
                            : 'bg-white/70 text-[#7a8782] border-[#d9e0db] opacity-70 hover:opacity-100'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 text-xs font-bold">
                          <span>{meta.label}</span>
                          {active && <span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" />}
                        </div>
                        <div className="text-[10px] opacity-80 mt-0.5">{meta.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 题型多选 */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-[#2C3345]">筛选题型（可多选）</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {SYNC_PROMPT_TYPES.map((t) => {
                    const meta = SYNC_TYPE_META[t];
                    const active = selectedTypes.includes(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => toggleType(t)}
                        data-sync-type={t}
                        className={`p-2 rounded-xl border text-center transition-all ${
                          active
                            ? 'bg-[#edf2ee] text-[#273933] border-[#296659] ring-1 ring-[#296659]'
                            : 'bg-white/70 text-[#7a8782] border-[#d9e0db] opacity-70 hover:opacity-100'
                        }`}
                      >
                        <div className="flex items-center justify-center gap-1 text-xs font-bold">
                          {active && <span className="w-1.5 h-1.5 rounded-full bg-[#296659] shrink-0" />}
                          <span>{meta.label}</span>
                        </div>
                        <div className="text-[10px] opacity-80">{meta.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 题库来源与 AI 扩展 */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#EEF3FD]">
                <div className="inline-flex rounded-lg bg-[#EEF3FD] p-0.5 border border-[#CAD4EE]">
                  <button
                    type="button"
                    onClick={() => setSetupSourceMode('mixed')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold ${
                      setupSourceMode === 'mixed' ? 'bg-white text-[#2C3345] shadow-2xs' : 'text-[#64708F]'
                    }`}
                  >
                    混合题库
                  </button>
                  <button
                    type="button"
                    onClick={() => setSetupSourceMode('custom_only')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold ${
                      setupSourceMode === 'custom_only' ? 'bg-white text-[#2C3345] shadow-2xs' : 'text-[#64708F]'
                    }`}
                  >
                    仅自定义
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowCustomModal(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F5F8FE] hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[11px] font-semibold text-[#545E79]"
                  >
                    <Edit3 className="w-3 h-3" />
                    <span>自定义({customPrompts.length})</span>
                  </button>

                  {aiReady ? (
                    <button
                      type="button"
                      onClick={() => setShowAITopicModal(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-semibold text-indigo-700"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>AI 主题出题{aiQueueCount > 0 ? `(${aiQueueCount})` : ''}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowAISettings(true)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white border border-[#CAD4EE] text-[11px] text-[#9BA8C8] hover:text-[#545E79]"
                      title="配置 AI Key 后可使用按主题出题"
                    >
                      <Settings className="w-3 h-3" />
                      <span>AI 出题</span>
                    </button>
                  )}
                </div>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={handleStartNewFromSetup}
                data-testid="sync-start-btn"
                className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-xs"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                <span>开启新一局</span>
              </button>
            </section>
          </div>
        ) : session.status === 'finished' && activeSnapshot ? (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setShowSetupView(true)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#545E79] hover:text-[#2C3345]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回开局页
            </button>
            <SyncReportCard
              snapshot={activeSnapshot}
              hostLabel={hostLabel}
              guestLabel={guestLabel}
              alreadyPublished={Boolean(session.moment_post_id)}
              publishing={publishingMoment}
              onPublish={handlePublishReport}
              onPlayAgain={() => setShowSetupView(true)}
            />
          </div>
        ) : (
          <div className="space-y-3">
            {/* 对局顶部控制栏 */}
            <div className="bg-white rounded-2xl border border-[#CAD4EE] px-3 py-2 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setShowSetupView(true)}
                  className="p-1.5 rounded-lg bg-[#F5F8FE] hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[#545E79]"
                  title="返回开局设置"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <div className="text-xs text-[#545E79] truncate">
                  已揭晓 <strong className="text-[#2C3345] font-mono">{revealedCount}</strong> · 默契{' '}
                  <strong className="text-emerald-700 font-mono">{session.match_rate}%</strong>
                </div>
                {pendingUnansweredCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold shrink-0">
                    待补答 {pendingUnansweredCount}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setRevealMode(revealMode === 'ritual' ? 'instant' : 'ritual')}
                  className="px-2 py-1 rounded-lg bg-[#F5F8FE] border border-[#CAD4EE] text-[10px] font-semibold text-[#545E79]"
                >
                  {revealMode === 'ritual' ? '仪式翻牌' : '极速展开'}
                </button>
                {aiReady && (
                  <button
                    type="button"
                    onClick={() => setShowAITopicModal(true)}
                    className="p-1.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700"
                    title={`AI 按主题出题（当前队列 ${aiQueueCount} 题）`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || revealedCount === 0}
                  onClick={handleFinishSession}
                  data-testid="sync-finish-btn"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#2C3345] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-[11px] font-bold"
                >
                  <Flag className="w-3 h-3" />
                  <span>结束结算</span>
                </button>
              </div>
            </div>

            {/* 回合跳转胶囊条（支持回看历史 & 一键定位待补答） */}
            {rounds.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {rounds.map((r, idx) => {
                  const isActive = idx === activeRoundIdx;
                  const isRev = Boolean(r.revealed_at);
                  const needCatchUp = r.partner_locked && !r.my_locked_at && !r.my_answer;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setActiveRoundIdx(idx)}
                      className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold font-mono border transition-colors ${
                        isActive
                          ? 'bg-[#2C3345] text-white border-[#2C3345]'
                          : needCatchUp
                          ? 'bg-amber-100 text-amber-800 border-amber-300'
                          : isRev
                          ? r.is_matched
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-white text-[#545E79] border-[#CAD4EE]'
                          : 'bg-[#EEF3FD] text-[#545E79] border-[#BDC6E3]'
                      }`}
                    >
                      #{r.round_index + 1}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 当前回合卡片 */}
            {activeRound ? (
              <SyncRoundCard
                round={activeRound}
                mySlot={mySlot}
                myNickname={nickname || '我'}
                partnerNickname={partnerNickname || 'TA'}
                busy={busy}
                countdownNum={countdownRoundId === activeRound.id ? countdownNum : null}
                hasMoreUnanswered={rounds.some(
                  (r, i) => i !== activeRoundIdx && !r.my_locked_at && !r.my_answer
                )}
                onLockAnswer={(payload) => lockAnswer(activeRound, payload)}
                onVoteWordMatch={() => handleVoteWordMatch(activeRound.id)}
                onNextReady={() => handleNextReady(activeRound)}
                onForceNext={handleForceNext}
              />
            ) : (
              <div className="bg-white rounded-2xl border border-[#CAD4EE] p-8 text-center space-y-3">
                <p className="text-xs text-[#64708F]">当前还没有题目</p>
                <button
                  type="button"
                  onClick={handleForceNext}
                  className="px-4 py-2 rounded-xl bg-[#545E79] text-white text-xs font-bold"
                >
                  抽取第一题
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 自定义题库弹窗 */}
      <CustomPromptModal
        isOpen={showCustomModal}
        prompts={customPrompts}
        onClose={() => setShowCustomModal(false)}
        onSave={handleSaveCustom}
        onDelete={handleDeleteCustom}
      />

      {/* AI 按主题出题弹窗 */}
      <AITopicModal
        key={pairCode + ':' + (showSetupView ? 'setup' : session?.id + ':' + session?.status)}
        isOpen={showAITopicModal}
        queueCount={aiQueueCount}
        pairCode={pairCode}
        categories={!showSetupView && session?.status === 'playing' ? session.categories : selectedCats}
        promptTypes={!showSetupView && session?.status === 'playing' ? session.prompt_types : selectedTypes}
        onClose={() => setShowAITopicModal(false)}
        onOpenAISettings={() => setShowAISettings(true)}
        onEnqueue={enqueueAIPrompts}
      />

      {/* AI 全局设置弹窗 */}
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
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[80] px-4 py-2 rounded-full bg-[#2C3345] text-white text-xs font-semibold shadow-lg pointer-events-none animate-fade-in">
          {toast}
        </div>
      )}
    </div>
  );
}
