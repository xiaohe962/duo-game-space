'use client';

import React, { useEffect, useState, useRef } from 'react';
import {
  Check,
  ChevronDown,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  FOLD_MODE_META,
  FOLD_THEME_META,
  type FoldStoryLine,
  type FoldStorySession,
} from '@/lib/foldStory/types';

interface OrigamiRevealViewProps {
  session: FoldStorySession;
  lines: FoldStoryLine[];
  startAllExpanded?: boolean;
  alreadyPublished?: boolean;
  publishing?: boolean;
  onPublish?: () => Promise<void>;
  onPlayAgain?: () => void;
}

export function OrigamiRevealView({
  session,
  lines,
  startAllExpanded = false,
  alreadyPublished = false,
  publishing = false,
  onPublish,
  onPlayAgain,
}: OrigamiRevealViewProps) {
  const [revealedCount, setRevealedCount] = useState<number>(
    startAllExpanded ? lines.length : Math.min(1, lines.length)
  );
  const [autoPlaying, setAutoPlaying] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (startAllExpanded) {
      setRevealedCount(lines.length);
    }
  }, [lines.length, startAllExpanded]);

  useEffect(() => {
    if (!autoPlaying) {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      return;
    }
    timerRef.current = setInterval(() => {
      setRevealedCount((prev) => {
        if (prev >= lines.length) {
          setAutoPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 850);
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [autoPlaying, lines.length]);

  const allOpen = revealedCount >= lines.length;
  const themeMeta = FOLD_THEME_META[session.theme];
  const modeMeta = FOLD_MODE_META[session.mode];

  const handleRevealNext = () => {
    setAutoPlaying(false);
    setRevealedCount((prev) => Math.min(lines.length, prev + 1));
  };

  const handleExpandAll = () => {
    setAutoPlaying(false);
    setRevealedCount(lines.length);
  };

  const handleReplay = () => {
    setAutoPlaying(false);
    setRevealedCount(lines.length > 0 ? 1 : 0);
  };

  return (
    <div className="space-y-3" data-testid="fold-reveal-view">
      {/* 头部信纸信息 */}
      <div className="bg-white rounded-2xl border border-[#BDC6E3] p-4 shadow-xs flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${themeMeta.bg} ${themeMeta.text} ${themeMeta.border}`}>
              {themeMeta.label}
            </span>
            <span className="px-2 py-0.5 rounded-md bg-[#EEF3FD] text-[#3D465C] border border-[#CAD4EE] text-[10px] font-semibold">
              {modeMeta.label}
            </span>
            <span className="text-[11px] font-mono text-[#64708F]">
              共 {lines.length} 句
            </span>
          </div>
          <h2 className="text-base font-extrabold text-[#2C3345]">折纸展开 · 完整故事</h2>
        </div>

        <button
          type="button"
          onClick={handleReplay}
          data-testid="fold-replay-btn"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F5F8FE] hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[11px] font-semibold text-[#545E79]"
        >
          <RotateCcw className="w-3 h-3" />
          <span>重播展开</span>
        </button>
      </div>

      {/* 折纸段落堆叠（3D rotateX 沿水平折痕自上而下翻开） */}
      <div
        className="space-y-0 rounded-2xl overflow-hidden border border-[#BDC6E3] shadow-sm bg-[#F5F8FE]"
        style={{ perspective: '1000px' }}
      >
        {lines.map((line, idx) => {
          const isOpen = idx < revealedCount;
          const isHostAuthor = line.author_slot === 'host';
          return (
            <div
              key={line.id || line.line_index}
              className={`border-b last:border-b-0 border-[#CAD4EE]/80 transition-[transform,opacity,max-height] duration-500 ease-out origin-top motion-reduce:transition-none motion-reduce:transform-none ${
                isHostAuthor ? 'bg-white' : 'bg-[#FAFBFD]'
              }`}
              style={{
                transform: isOpen ? 'rotateX(0deg)' : 'rotateX(-14deg)',
                opacity: isOpen ? 1 : 0.72,
                maxHeight: isOpen ? '320px' : '34px',
                overflow: 'hidden',
                willChange: revealedCount < lines.length ? 'transform, opacity' : 'auto',
              }}
              data-testid={`fold-line-${line.line_index}`}
              data-open={isOpen ? 'true' : 'false'}
            >
              {isOpen ? (
                <div
                  className={`p-3.5 pl-4 border-l-4 space-y-1.5 ${
                    isHostAuthor ? 'border-l-[#545E79]' : 'border-l-amber-400'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] font-mono text-[#9BA8C8]">#{line.line_index}</span>
                      {line.slot_label && (
                        <span className="px-1.5 py-0.5 rounded bg-[#2C3345] text-white text-[10px] font-bold">
                          {line.slot_label}
                        </span>
                      )}
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          isHostAuthor
                            ? 'bg-[#EEF3FD] text-[#3D465C]'
                            : 'bg-amber-50 text-amber-800 border border-amber-200/70'
                        }`}
                      >
                        {line.author_name || (isHostAuthor ? '房主' : '队员')}
                      </span>
                    </div>
                  </div>

                  <p className="text-sm text-[#2C3345] leading-relaxed whitespace-pre-wrap break-words">
                    {line.content}
                  </p>

                  {line.twist_card && (
                    <div className="flex justify-end pt-0.5">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200/80 text-[10px] font-medium text-indigo-700">
                        <Sparkles className="w-2.5 h-2.5" />
                        {line.twist_card}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="h-[34px] px-4 bg-gradient-to-b from-[#e4ece7] to-[#f1f5f2] flex items-center justify-between text-[11px] text-[#6a7a74]">
                  <span className="font-mono">#{line.line_index}{line.slot_label ? ` · ${line.slot_label}` : ''}</span>
                  <span className="w-10 h-0.5 rounded-full bg-[#c5d0ca]" />
                  <span>已折起</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 未全部展开时：三枚折纸控制按钮 */}
      {!allOpen && (
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={handleRevealNext}
            data-testid="fold-next-btn"
            className="py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold inline-flex items-center justify-center gap-1 shadow-xs"
          >
            <ChevronDown className="w-3.5 h-3.5" />
            <span>翻开下一段</span>
          </button>

          <button
            type="button"
            onClick={() => setAutoPlaying((v) => !v)}
            data-testid="fold-auto-btn"
            className={`py-2.5 rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1 ${
              autoPlaying
                ? 'bg-amber-50 border-amber-300 text-amber-800'
                : 'bg-white border-[#BDC6E3] text-[#545E79]'
            }`}
          >
            {autoPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{autoPlaying ? '暂停连翻' : '自动连翻'}</span>
          </button>

          <button
            type="button"
            onClick={handleExpandAll}
            data-testid="fold-expand-all-btn"
            className="py-2.5 rounded-xl bg-[#EEF3FD] hover:bg-[#D8E2FD] border border-[#BDC6E3] text-[#2C3345] text-xs font-bold inline-flex items-center justify-center gap-1"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>全部展开</span>
          </button>
        </div>
      )}

      {/* 底部发布与重开操作 */}
      {(onPublish || onPlayAgain) && (
        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          {onPublish && (
            <button
              type="button"
              disabled={alreadyPublished || publishing}
              onClick={onPublish}
              data-testid="fold-publish-btn"
              className={`flex-1 py-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 ${
                alreadyPublished
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#2C3345] border border-[#BDC6E3]'
              }`}
            >
              {alreadyPublished ? (
                <>
                  <Check className="w-4 h-4" />
                  已发布到动态空间
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  {publishing ? '发布中...' : '发布到动态空间（极简卡片）'}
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
              <Sparkles className="w-3.5 h-3.5" />
              再写一本
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 动态空间复用的折纸故事详情弹窗
 */
export function FoldStoryDetailModal({
  isOpen,
  session,
  lines,
  onClose,
}: {
  isOpen: boolean;
  session: FoldStorySession | null;
  lines: FoldStoryLine[];
  onClose: () => void;
}) {
  if (!isOpen || !session) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end sm:items-center sm:justify-center bg-slate-900/60 backdrop-blur-xs animate-fade-in"
      onClick={onClose}
      data-testid="fold-detail-modal"
    >
      <div
        className="w-full sm:max-w-lg max-h-[88dvh] bg-[#EEF3FD] rounded-t-2xl sm:rounded-2xl border border-[#BDC6E3] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 bg-white border-b border-[#CAD4EE] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#2C3345]">盲写折纸故事 · 全文详情</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="w-8 h-8 rounded-full bg-[#F5F8FE] border border-[#CAD4EE] text-[#545E79] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <OrigamiRevealView session={session} lines={lines} startAllExpanded />
        </div>
      </div>
    </div>
  );
}
