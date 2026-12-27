'use client';

import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HeartHandshake,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  SYNC_CATEGORY_META,
  SYNC_TYPE_META,
  type SyncReportItem,
  type SyncReportSnapshot,
} from '@/lib/syncMatch/types';

function HighlightItemCard({
  title,
  item,
  tone,
  hostLabel,
  guestLabel,
}: {
  title: string;
  item: SyncReportItem;
  tone: 'emerald' | 'amber';
  hostLabel: string;
  guestLabel: string;
}) {
  const cls =
    tone === 'emerald'
      ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
      : 'bg-amber-50/70 border-amber-200 text-amber-900';
  return (
    <div className={`p-3 rounded-xl border space-y-1.5 ${cls}`}>
      <div className="flex items-center justify-between text-[11px] font-bold">
        <span>{title}</span>
        <span className="font-mono">得分 {item.match_score}</span>
      </div>
      <p className="text-xs font-bold text-[#2C3345] leading-snug">{item.question}</p>
      <div className="grid grid-cols-2 gap-1.5 text-[11px] pt-0.5">
        <div className="px-2 py-1 rounded-lg bg-white/90 border border-black/5 truncate">
          <span className="text-[#64708F]">{hostLabel}：</span>
          <strong className="text-[#2C3345]">{item.host_answer_label}</strong>
        </div>
        <div className="px-2 py-1 rounded-lg bg-white/90 border border-black/5 truncate">
          <span className="text-[#64708F]">{guestLabel}：</span>
          <strong className="text-[#2C3345]">{item.guest_answer_label}</strong>
        </div>
      </div>
    </div>
  );
}

export function SyncReportCard({
  snapshot,
  hostLabel = '房主',
  guestLabel = '队员',
  alreadyPublished,
  publishing,
  onPublish,
  onPlayAgain,
}: {
  snapshot: SyncReportSnapshot;
  hostLabel?: string;
  guestLabel?: string;
  alreadyPublished?: boolean;
  publishing?: boolean;
  onPublish?: () => Promise<void>;
  onPlayAgain?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      className="bg-white rounded-2xl border border-[#BDC6E3] shadow-sm p-4 space-y-4"
      data-testid="sync-report-card"
    >
      {/* 头部与总默契率 */}
      <div className="rounded-2xl bg-[#2C3345] text-white p-4 text-center space-y-1.5">
        <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 text-[11px] font-semibold">
          <HeartHandshake className="w-3.5 h-3.5 text-[#D8E2FD]" />
          <span>默契同频 · 结算战报</span>
        </div>
        <div className="text-4xl font-extrabold font-mono tracking-tight text-[#D8E2FD]">
          {snapshot.match_rate}%
        </div>
        <div className="text-xs text-slate-300">
          共揭晓 <strong className="text-white font-mono">{snapshot.total_answered}</strong> 题 · 命中{' '}
          <strong className="text-emerald-300 font-mono">{snapshot.matched_count}</strong> 题
        </div>
      </div>

      {/* 最同频 & 最大分歧 */}
      <div className="space-y-2.5">
        {snapshot.most_aligned && (
          <HighlightItemCard
            title="最同频一题"
            item={snapshot.most_aligned}
            tone="emerald"
            hostLabel={hostLabel}
            guestLabel={guestLabel}
          />
        )}
        {snapshot.biggest_diff &&
          snapshot.biggest_diff.round_index !== snapshot.most_aligned?.round_index && (
            <HighlightItemCard
              title="最大分歧一题"
              item={snapshot.biggest_diff}
              tone="amber"
              hostLabel={hostLabel}
              guestLabel={guestLabel}
            />
          )}
      </div>

      {/* 每题回顾清单 */}
      {snapshot.rounds.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="w-full py-2 px-3 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] text-xs font-bold text-[#545E79] flex items-center justify-between"
          >
            <span>本局每题对比清单（{snapshot.rounds.length}）</span>
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {expanded && (
            <div className="space-y-1.5">
              {snapshot.rounds.map((r) => (
                <div
                  key={r.round_index}
                  className="p-2.5 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE]/80 space-y-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="font-mono text-[10px] text-[#9BA8C8]">#{r.round_index + 1}</span>
                      <span className="px-1.5 py-0.5 rounded bg-white border border-[#CAD4EE] text-[10px] text-[#545E79] shrink-0">
                        {SYNC_CATEGORY_META[r.category]?.label || r.category} · {SYNC_TYPE_META[r.prompt_type]?.label || r.prompt_type}
                      </span>
                    </div>
                    <span
                      className={`inline-flex items-center gap-0.5 text-[10px] font-bold shrink-0 ${
                        r.is_matched ? 'text-emerald-700' : 'text-[#64708F]'
                      }`}
                    >
                      {r.is_matched ? <CheckCircle2 className="w-3 h-3" /> : <Sparkles className="w-3 h-3" />}
                      {r.is_matched ? '同频' : `${r.match_score}分`}
                    </span>
                  </div>
                  <p className="font-semibold text-[#2C3345]">{r.question}</p>
                  <div className="text-[11px] text-[#64708F] flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>{hostLabel}：<strong className="text-[#2C3345]">{r.host_answer_label}</strong></span>
                    <span>{guestLabel}：<strong className="text-[#2C3345]">{r.guest_answer_label}</strong></span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {(onPublish || onPlayAgain) && (
        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          {onPublish && (
            <button
              type="button"
              disabled={alreadyPublished || publishing}
              onClick={onPublish}
              data-testid="sync-publish-report-btn"
              className={`flex-1 py-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 ${
                alreadyPublished
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#2C3345] border border-[#BDC6E3]'
              }`}
            >
              {alreadyPublished ? (
                <>
                  <Check className="w-4 h-4" />
                  已发布战报动态
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  {publishing ? '发布中...' : '发布战报到动态空间'}
                </>
              )}
            </button>
          )}
          {onPlayAgain && (
            <button
              type="button"
              onClick={onPlayAgain}
              className="flex-1 py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              再来一局
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * 可复用战报详情弹窗（供动态空间「查看详情」按钮调用）
 */
export function SyncReportDetailModal({
  isOpen,
  snapshot,
  hostLabel,
  guestLabel,
  onClose,
}: {
  isOpen: boolean;
  snapshot: SyncReportSnapshot | null;
  hostLabel?: string;
  guestLabel?: string;
  onClose: () => void;
}) {
  if (!isOpen || !snapshot) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end sm:items-center sm:justify-center bg-slate-900/60 backdrop-blur-xs animate-fade-in"
      onClick={onClose}
      data-testid="sync-report-detail-modal"
    >
      <div
        className="w-full sm:max-w-lg max-h-[88dvh] bg-[#F5F8FE] rounded-t-2xl sm:rounded-2xl border border-[#BDC6E3] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 bg-white border-b border-[#CAD4EE] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#2C3345]">默契同频 · 战报详情</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭战报详情"
            className="w-8 h-8 rounded-full bg-[#F5F8FE] border border-[#CAD4EE] text-[#545E79] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SyncReportCard
            snapshot={snapshot}
            hostLabel={hostLabel}
            guestLabel={guestLabel}
          />
        </div>
      </div>
    </div>
  );
}
