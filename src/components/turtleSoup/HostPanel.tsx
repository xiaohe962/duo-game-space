'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Eye, Loader2, Sparkles, Trophy } from 'lucide-react';
import { generateTurtleSoupHint } from '@/lib/ai/turtleSoupAI';
import { isAIConfigured } from '@/lib/ai/guessAI';
import {
  type TurtleSoupMessage,
  type TurtleSoupSession,
  type TurtleSoupVerdict,
} from '@/lib/turtleSoup/types';

interface HostPanelProps {
  pairCode: string;
  session: TurtleSoupSession;
  messages: TurtleSoupMessage[];
  onAnswerQuestion: (messageId: string, verdict: TurtleSoupVerdict, note?: string) => Promise<void>;
  onToggleKeyPoint: (pointId: number) => Promise<void>;
  onSettle: (status: 'solved' | 'revealed') => Promise<void>;
  onOpenAISettings: () => void;
}

export function HostPanel({
  pairCode,
  session,
  messages,
  onAnswerQuestion,
  onToggleKeyPoint,
  onSettle,
  onOpenAISettings,
}: HostPanelProps) {
  const [note, setNote] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [aiSuggestion, setAiSuggestion] = useState<string | null>(null);
  const [aiSuggestLoading, setAiSuggestLoading] = useState(false);

  const pendingQuestions = messages.filter(
    (m) => (m.msg_type === 'question' || m.msg_type === 'guess_bottom') && !m.verdict
  );
  const activePending = pendingQuestions[0] || null;
  const pending = useRef<AbortController | null>(null);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  useEffect(() => {
    setAiSuggestLoading(false);
    setAiSuggestion(null);
    setSuggestionError(null);
    setNote('');
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [pairCode, session.id, activePending?.id]);

  const handleVerdict = async (verdict: TurtleSoupVerdict) => {
    if (!activePending || busyId) return;
    setBusyId(activePending.id);
    try {
      await onAnswerQuestion(activePending.id, verdict, note);
      setNote('');
    } catch (e: any) {
      window.alert(e?.message || '判定失败，提示仍保留');
    } finally {
      setBusyId(null);
    }
  };

  const handleAISuggest = async () => {
    if (!isAIConfigured(pairCode || undefined)) {
      onOpenAISettings();
      return;
    }
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setAiSuggestLoading(true);
    setSuggestionError(null);
    setAiSuggestion(null);
    try {
      const text = await generateTurtleSoupHint({
        snapshot: session.puzzle_snapshot,
        soupType: session.soup_type,
        matchedPointIds: session.matched_point_ids,
        history: messages,
        pairCode: pairCode || undefined,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setAiSuggestion(text);
    } catch (err: any) {
      if (!controller.signal.aborted) setSuggestionError(err?.message || '建议生成失败，请重试');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setAiSuggestLoading(false);
      }
    }
  };

  return (
    <div
      className="bg-amber-50/60 border border-amber-200 rounded-2xl p-3.5 space-y-3"
      data-testid="host-only-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
          <Eye className="w-4 h-4 text-amber-700" />
          <span>主持人专属视图（侦探不可见汤底）</span>
        </div>
        <button
          type="button"
          disabled={aiSuggestLoading}
          onClick={handleAISuggest}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-amber-300 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 shrink-0"
        >
          {aiSuggestLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
          AI 引导建议
        </button>
      </div>

      {/* 汤底正文 */}
      <div className="p-2.5 rounded-xl bg-white border border-amber-200/80 space-y-1">
        <div className="text-[10px] font-bold text-amber-700 uppercase">完整汤底</div>
        <p className="text-xs text-[#2C3345] leading-relaxed">{session.puzzle_snapshot.bottom}</p>
      </div>

      {/* 核心真相点勾选（实时同步侦探进度 x/N） */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-bold text-amber-900">
          核心真相点勾选（{session.matched_point_ids.length}/{session.puzzle_snapshot.key_points.length}）
        </div>
        <div className="space-y-1">
          {session.puzzle_snapshot.key_points.map((kp) => {
            const checked = session.matched_point_ids.includes(kp.id);
            return (
              <button
                key={kp.id}
                type="button"
                onClick={() => onToggleKeyPoint(kp.id)}
                className={`w-full px-2.5 py-1.5 rounded-lg border text-left flex items-start gap-2 text-xs transition-colors ${
                  checked
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-white border-amber-200 text-[#3D465C] hover:bg-amber-50'
                }`}
              >
                <span
                  className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                    checked ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-amber-300 bg-white'
                  }`}
                >
                  {checked && <Check className="w-3 h-3" />}
                </span>
                <span className="leading-snug">{kp.text}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* AI 仅主持人可见建议 */}
      {suggestionError && <p role="alert" className="text-xs text-rose-700">{suggestionError}</p>}
      {aiSuggestion && (
        <div className="p-2.5 rounded-xl bg-white border border-indigo-200 text-xs text-indigo-900 flex items-start gap-2">
          <Sparkles className="w-3.5 h-3.5 text-indigo-500 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <span className="font-bold text-[10px] text-indigo-600 block">仅主持人可见建议</span>
            <span>{aiSuggestion}</span>
          </div>
          <button
            type="button"
            disabled={!activePending || Boolean(busyId)}
            onClick={() => setNote(aiSuggestion)}
            className="text-[10px] text-indigo-600 font-semibold underline shrink-0"
          >
            填入提示
          </button>
        </div>
      )}

      {/* 待判定问题 4 大按钮 */}
      {activePending ? (
        <div className="p-3 rounded-xl bg-white border border-[#545E79]/40 space-y-2.5">
          <div className="space-y-0.5">
            <span className="text-[10px] font-bold text-[#545E79]">
              待判定（{activePending.msg_type === 'guess_bottom' ? '猜汤底' : '提问'} · 来自 {activePending.sender_name}）
            </span>
            <p className="text-sm font-bold text-[#2C3345]">{activePending.content}</p>
          </div>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="可选：附加一句简短人工提示"
            className="w-full px-3 py-1.5 rounded-lg border border-[#CAD4EE] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
          />

          <div className="grid grid-cols-4 gap-1.5">
            <button
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => handleVerdict('YES')}
              className="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold active:scale-95 transition-transform"
            >
              是
            </button>
            <button
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => handleVerdict('NO')}
              className="py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold active:scale-95 transition-transform"
            >
              不是
            </button>
            <button
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => handleVerdict('IRRELEVANT')}
              className="py-2.5 rounded-xl bg-slate-500 hover:bg-slate-600 text-white text-xs font-bold active:scale-95 transition-transform"
            >
              无关
            </button>
            <button
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => handleVerdict('PARTIAL')}
              className="py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold active:scale-95 transition-transform"
            >
              接近了
            </button>
          </div>
        </div>
      ) : (
        <div className="text-xs text-amber-800/80 text-center py-1">暂无待判定的侦探提问</div>
      )}

      {/* 结算快捷按钮 */}
      <div className="grid grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          onClick={() => {
            if (window.confirm('确认判定侦探已成功还原汤底吗？')) onSettle('solved');
          }}
          className="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1"
        >
          <Trophy className="w-3.5 h-3.5" />
          判定还原成功
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.confirm('确认直接揭晓汤底结束本局吗？')) onSettle('revealed');
          }}
          className="py-2 rounded-xl bg-white hover:bg-[#EEF3FD] border border-[#BDC6E3] text-[#2C3345] text-xs font-bold inline-flex items-center justify-center gap-1"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          揭晓汤底
        </button>
      </div>
    </div>
  );
}
