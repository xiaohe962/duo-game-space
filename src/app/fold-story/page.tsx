'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  Dices,
  FilePlus2,
  Loader2,
  Lock,
  Send,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { usePairAuth } from '@/context/PairAuthContext';
import { useFoldStory } from '@/hooks/useFoldStory';
import { CLASSIC_TIME_CHIPS, pickRandomOpener } from '@/lib/data/foldStoryData';
import {
  FOLD_MODE_META,
  FOLD_THEME_META,
  getCharLength,
  getNextSlotLabel,
  type PlayerSlot,
} from '@/lib/foldStory/types';
import { FoldStorySetup } from '@/components/foldStory/FoldStorySetup';
import { OrigamiRevealView } from '@/components/foldStory/OrigamiRevealView';

export default function FoldStoryPage() {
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

  const {
    state,
    session,
    loading,
    busy,
    error,
    toast,
    publishingMoment,
    refresh,
    clearToSetup,
    startNewStory,
    abandonCurrent,
    drawOrRerollTwist,
    submitLine,
    undoLastLine,
    publishToMoments,
  } = useFoldStory({
    roomCode: pairCode,
    mySlot,
    myUserId: userId,
    myNickname: nickname || '我',
    reconnectTick,
    sendBroadcast,
    onBroadcast,
  });

  const draftKey = session && account
    ? `duo_fold_draft:${account.id}:${session.id}:${session.current_line_count}`
    : null;
  const [draftState, setDraftState] = useState<{ key: string | null; value: string }>({key: null, value: ''});
  const draft = draftState.key === draftKey ? draftState.value : '';
  const setDraft = (value: string, key = draftKey) => {
    setDraftState({ key, value });
    if (!key) return;
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch { /* 浏览器禁用存储时仍允许在本页编辑 */ }
  };
  const [showAbandonModal, setShowAbandonModal] = useState(false);
  const [showUndoConfirm, setShowUndoConfirm] = useState(false);

  useEffect(() => {
    if (!authLoading && !pairCode) {
      router.replace('/');
    }
  }, [authLoading, pairCode, router]);

  useEffect(() => {
    setShowUndoConfirm(false);
    setShowAbandonModal(false);
    if (!draftKey) return;
    try {
      setDraftState({ key: draftKey, value: sessionStorage.getItem(draftKey) || '' });
    } catch { /* 仅使用内存草稿 */ }
  }, [draftKey]);

  if (authLoading || !pairCode) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-xs text-[#64708F]">
        加载中...
      </div>
    );
  }

  const isWriting = session?.status === 'writing';
  const isMyTurn = Boolean(session && isWriting && session.current_turn_slot === mySlot);
  const nextLineIndex = session ? session.current_line_count + 1 : 1;
  const nextSlotLabel = session
    ? getNextSlotLabel(session.mode, session.current_line_count)
    : null;
  const modeMeta = session ? FOLD_MODE_META[session.mode] : null;
  const themeMeta = session ? FOLD_THEME_META[session.theme] : null;
  const isNearEnd = Boolean(
    session &&
      session.mode === 'free_write' &&
      isWriting &&
      session.target_lines - session.current_line_count <= 2 &&
      session.current_line_count > 0
  );

  const charLen = getCharLength(draft);
  const minChars = modeMeta?.minChars ?? 8;
  const maxChars = modeMeta?.maxChars ?? 60;
  const charValid = charLen >= minChars && charLen <= maxChars;
  const charTooShort = charLen > 0 && charLen < minChars;
  const charTooLong = charLen > maxChars;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMyTurn || !charValid || busy) return;
    const ok = await submitLine(draft);
    if (ok) {
      setDraft('');
    }
  };

  const handleRandomOpener = () => {
    if (!session) return;
    setDraft(pickRandomOpener(session.theme, draft.trim()));
  };

  const handleConfirmUndo = async () => {
    setShowUndoConfirm(false);
    const res = await undoLastLine();
    if (res) {
      const key = account && session
        ? `duo_fold_draft:${account.id}:${session.id}:${session.current_line_count - 1}`
        : null;
      setDraft(res.content, key);
    }
  };

  return (
    <div className="w-full h-[calc(100dvh-2.75rem-env(safe-area-inset-top))] sm:h-[calc(100dvh-3rem-env(safe-area-inset-top))] flex flex-col overflow-hidden bg-[#EEF3FD]">
      {loading ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-[#64708F]">
          <Loader2 className="w-5 h-5 animate-spin text-[#545E79]" />
          <span className="text-xs">正在同步折纸故事...</span>
        </div>
      ) : error ? (
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-white rounded-2xl border border-rose-200 p-4 text-center space-y-3">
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
          <FoldStorySetup busy={busy} onStart={startNewStory} />
        </div>
      ) : session.status === 'revealed' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <div className="max-w-2xl mx-auto">
            <OrigamiRevealView
              session={session}
              lines={state?.lines || []}
              alreadyPublished={Boolean(session.moment_post_id)}
              publishing={publishingMoment}
              onPublish={publishToMoments}
              onPlayAgain={clearToSetup}
            />
          </div>
        </div>
      ) : (
        /* 写作态（移动端 100dvh 防止虚拟键盘顶起错位） */
        <div className="flex-1 min-h-0 flex flex-col w-full max-w-2xl mx-auto overflow-hidden">
          {/* 顶部进度条 */}
          <div className="shrink-0 bg-white border-b border-[#CAD4EE] px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
              {themeMeta && (
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${themeMeta.bg} ${themeMeta.text} ${themeMeta.border}`}>
                  {themeMeta.label}
                </span>
              )}
              <span className="text-xs font-bold text-[#2C3345] font-mono">
                {session.mode === 'classic_slots'
                  ? `第 ${Math.min(nextLineIndex, 5)} / 5 步${nextSlotLabel ? ` · ${nextSlotLabel}` : ''}`
                  : `第 ${Math.min(nextLineIndex, session.target_lines)} / ${session.target_lines} 句`}
              </span>
              {isNearEnd && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-[10px] font-semibold text-amber-800">
                  快到结尾啦，准备收束
                </span>
              )}
            </div>

            <button
              type="button"
                disabled={busy}
              onClick={() => setShowAbandonModal(true)}
              data-testid="fold-new-story-btn"
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F5F8FE] hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[11px] font-semibold text-[#545E79]"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>开新本</span>
            </button>
          </div>

          {/* 中间纸页折叠预览区 */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-4 space-y-3">
            {/* 已折叠叠层占位 */}
            {(state?.folded_count || 0) > 0 && (
              <div
                className="relative mx-2 pt-2"
                data-testid="fold-folded-stack"
              >
                <div className="h-2.5 mx-4 rounded-t-xl bg-[#D8E2FD] border border-b-0 border-[#BDC6E3]" />
                <div className="h-2.5 mx-2 rounded-t-xl bg-[#E5ECFA] border border-b-0 border-[#BDC6E3]" />
                <div className="px-4 py-3 rounded-xl bg-[#F5F8FE] border border-[#BDC6E3] text-center text-xs text-[#64708F] font-medium flex items-center justify-center gap-1.5 shadow-2xs">
                  <Lock className="w-3.5 h-3.5 text-[#9BA8C8]" />
                  <span>上方已折叠 {state?.folded_count} 段，写完一起揭晓</span>
                </div>
              </div>
            )}

            {/* 上一句预览（严格盲写：全盲经典模式下非作者不可见正文） */}
            {state?.last_line && !state.last_line.blind_hidden && (
              <div
                className="bg-white rounded-2xl border border-[#BDC6E3] border-l-4 border-l-[#545E79] p-4 shadow-sm space-y-1.5"
                data-testid="fold-last-line-card"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[#9BA8C8]">#{state.last_line.line_index}</span>
                    {state.last_line.slot_label && (
                      <span className="px-1.5 py-0.5 rounded bg-[#2C3345] text-white text-[10px] font-bold">
                        {state.last_line.slot_label}
                      </span>
                    )}
                    <span className="font-bold text-[#545E79]">
                      {state.last_line.author_slot === mySlot ? '我刚写的' : `${state.last_line.author_name} 刚写的`}
                    </span>
                  </div>
                  <span className="text-[10px] text-[#9BA8C8]">
                    {isMyTurn ? '请接着这句往下写' : '已折好'}
                  </span>
                </div>
                <p className="text-sm sm:text-base text-[#2C3345] leading-relaxed whitespace-pre-wrap break-words">
                  {state.last_line.content}
                </p>
              </div>
            )}

            {state?.last_line?.blind_hidden && (
              <div
                className="bg-[#F5F8FE] rounded-2xl border border-dashed border-[#BDC6E3] p-5 text-center space-y-1"
                data-testid="fold-blind-hidden-card"
              >
                <Lock className="w-5 h-5 mx-auto text-[#9BA8C8]" />
                <p className="text-xs font-bold text-[#545E79]">全盲填空模式</p>
                <p className="text-[11px] text-[#64708F]">
                  对方已完成「{state.last_line.slot_label || `第 ${state.last_line.line_index} 步`}」，揭晓前保密哦！
                </p>
              </div>
            )}

            {/* 首句空态引导 */}
            {session.current_line_count === 0 && (
              <div className="bg-white rounded-2xl border border-dashed border-[#BDC6E3] p-5 text-center space-y-2">
                  <p className="text-sm font-bold text-[#2C3345]">{isMyTurn ? '由你写下故事的第一笔！' : '等待对方写下故事的第一笔'}</p>
                <p className="text-xs text-[#64708F]">
                  {session.mode === 'classic_slots'
                    ? '按顺序填完「时间 → 地点 → 人物 → 事件 → 结局」，最后展开看离谱结局。'
                    : '写完第一句后折起来交给对方，每人只能看到上一句。'}
                </p>
              </div>
            )}

            {/* 等待对方态 + 撤回重写 */}
            {!isMyTurn && (
              <div
                className="bg-white rounded-2xl border border-[#BDC6E3] p-5 text-center space-y-3 shadow-xs"
                data-testid="fold-waiting-card"
              >
                <div className="w-10 h-10 mx-auto rounded-full bg-[#EEF3FD] text-[#545E79] flex items-center justify-center">
                  <Lock className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-bold text-[#2C3345]">
                    已折好递给 {partnerNickname}
                  </p>
                  <p className="text-xs text-[#64708F]">
                    等 ta 接{nextSlotLabel ? `「${nextSlotLabel}」` : `第 ${nextLineIndex} 句`}
                  </p>
                </div>

                {state?.can_undo && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setShowUndoConfirm(true)}
                    data-testid="fold-undo-btn"
                    className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-xs font-bold text-amber-800"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    <span>撤回重写</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 底部单手友好输入栏 */}
          {isMyTurn && (
            <div className="shrink-0 bg-white border-t border-[#CAD4EE] px-3 pt-2.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] space-y-2">
              {/* 折纸任务卡展示 */}
              {session.pending_twist_card && (
                <div
                  className="px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-between gap-2 text-xs text-indigo-900"
                  data-testid="fold-active-twist-card"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span className="font-semibold truncate">{session.pending_twist_card}</span>
                  </div>
                  {session.pending_twist_rerolls < 1 && (
                    <button
                      type="button"
                        disabled={busy}
                      onClick={drawOrRerollTwist}
                      className="text-[11px] font-bold text-indigo-600 underline shrink-0"
                    >
                      换一张
                    </button>
                  )}
                </div>
              )}

              {/* 辅助快捷按钮行：首句随机开头 / 经典时间灵感 / 抽折纸任务卡 */}
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {session.current_line_count === 0 && session.mode === 'free_write' && (
                  <button
                    type="button"
                      disabled={busy}
                    onClick={handleRandomOpener}
                    data-testid="fold-random-opener-btn"
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#EEF3FD] hover:bg-[#D8E2FD] border border-[#BDC6E3] text-[11px] font-semibold text-[#3D465C]"
                  >
                    <Dices className="w-3 h-3" />
                    <span>🎲 随机抽个开头</span>
                  </button>
                )}

                {session.current_line_count === 0 &&
                  session.mode === 'classic_slots' &&
                  CLASSIC_TIME_CHIPS.slice(0, 6).map((chip) => (
                    <button
                      key={chip}
                      type="button"
                        disabled={busy}
                      onClick={() => setDraft(chip)}
                      className="shrink-0 px-2.5 py-1 rounded-full bg-[#F5F8FE] hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[11px] font-medium text-[#545E79]"
                    >
                      {chip}
                    </button>
                  ))}

                {!session.pending_twist_card && (
                  <button
                    type="button"
                      disabled={busy}
                    onClick={drawOrRerollTwist}
                    data-testid="fold-draw-twist-btn"
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-semibold text-indigo-700"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>🎴 抽折纸任务卡</span>
                  </button>
                )}
              </div>

              <form onSubmit={handleSubmit} className="space-y-1.5">
                <textarea
                  rows={2}
                    disabled={busy}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    session.mode === 'classic_slots'
                      ? `填写「${nextSlotLabel || '内容'}」（${minChars}～${maxChars} 字）`
                      : `接下去写一段（${minChars}～${maxChars} 字）`
                  }
                  data-testid="fold-input"
                  className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] bg-[#F5F8FE] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-2 focus:ring-[#545E79] resize-none"
                />

                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-[11px] font-mono font-semibold ${
                      charTooShort || charTooLong ? 'text-rose-600' : charValid ? 'text-emerald-700' : 'text-[#9BA8C8]'
                    }`}
                    data-testid="fold-char-counter"
                  >
                    {charLen} / {maxChars} 字（需 {minChars}～{maxChars} 字）
                  </span>

                  <button
                    type="submit"
                    disabled={busy || !charValid}
                    data-testid="fold-submit-btn"
                    className="px-4 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs shrink-0"
                  >
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>{nextLineIndex >= session.target_lines ? '写完并揭晓！' : '折好递给TA'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* 开新本 / 放弃草稿确认弹窗 */}
      {showAbandonModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={() => setShowAbandonModal(false)}
        >
          <div
            className="bg-white rounded-2xl border border-[#BDC6E3] p-5 max-w-xs w-full shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-[#2C3345]">要放弃当前草稿吗？</h3>
            <p className="text-xs text-[#64708F] leading-relaxed">
              同一房间同时只保留 1 本正在写的折纸故事。放弃后当前进度将不可继续书写。
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowAbandonModal(false)}
                className="flex-1 py-2 rounded-xl border border-[#BDC6E3] text-[#545E79] text-xs font-semibold"
              >
                继续写这本
              </button>
              <button
                type="button"
                onClick={async () => {
                  setShowAbandonModal(false);
                  await abandonCurrent();
                }}
                className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
              >
                放弃并重开
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 撤回重写二次确认弹窗 */}
      {showUndoConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={() => setShowUndoConfirm(false)}
        >
          <div
            className="bg-white rounded-2xl border border-[#BDC6E3] p-5 max-w-xs w-full shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-[#2C3345]">确认撤回上一句吗？</h3>
            <p className="text-xs text-[#64708F] leading-relaxed">
              仅在对方还未接句时可撤回；撤回后内容和任务卡会自动填回输入框方便修改。
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowUndoConfirm(false)}
                className="flex-1 py-2 rounded-xl border border-[#BDC6E3] text-[#545E79] text-xs font-semibold"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmUndo}
                data-testid="fold-undo-confirm-btn"
                className="flex-1 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
              >
                确认撤回
              </button>
            </div>
          </div>
        </div>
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
