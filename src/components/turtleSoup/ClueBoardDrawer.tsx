'use client';

import React from 'react';
import { Pin, PinOff, X } from 'lucide-react';
import { VERDICT_META, type TurtleSoupMessage } from '@/lib/turtleSoup/types';

interface ClueBoardContentProps {
  pinnedMessages: TurtleSoupMessage[];
  onUnpin: (messageId: string) => void;
}

export function ClueBoardContent({ pinnedMessages, onUnpin }: ClueBoardContentProps) {
  if (pinnedMessages.length === 0) {
    return (
      <div className="py-8 px-3 text-center rounded-xl border border-dashed border-[#CAD4EE] bg-[#F5F8FE]/70 space-y-1">
        <Pin className="w-5 h-5 mx-auto text-[#9BA8C8]" />
        <p className="text-xs font-medium text-[#64708F]">线索板暂时为空</p>
        <p className="text-[11px] text-[#9BA8C8]">点击问答卡片旁的钉选图标即可加入</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {pinnedMessages.map((msg) => {
        const vMeta = msg.verdict ? VERDICT_META[msg.verdict] : null;
        return (
          <div
            key={msg.id}
            className="p-2.5 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] space-y-1"
            data-testid={`clue-item-${msg.id}`}
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs text-[#2C3345] leading-relaxed font-medium break-words">
                {msg.content}
              </p>
              <button
                type="button"
                onClick={() => onUnpin(msg.id)}
                title="移出线索板"
                className="p-1 rounded-md text-[#9BA8C8] hover:text-rose-500 hover:bg-white shrink-0"
              >
                <PinOff className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-[#9BA8C8] truncate">{msg.sender_name}</span>
              {vMeta && (
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${vMeta.bg} ${vMeta.text} ${vMeta.border}`}>
                  {vMeta.label}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface ClueBoardMobileDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  pinnedMessages: TurtleSoupMessage[];
  onUnpin: (messageId: string) => void;
}

export function ClueBoardMobileDrawer({
  isOpen,
  onClose,
  pinnedMessages,
  onUnpin,
}: ClueBoardMobileDrawerProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end bg-slate-900/50 backdrop-blur-xs animate-fade-in"
      onClick={onClose}
      data-testid="clue-board-drawer"
    >
      <div
        className="w-full max-h-[72dvh] bg-white rounded-t-2xl border-t border-[#BDC6E3] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#CAD4EE] bg-[#F5F8FE] flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-sm font-bold text-[#2C3345]">
            <Pin className="w-4 h-4 text-[#545E79]" />
            <span>共享线索板（{pinnedMessages.length}）</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭线索板"
            className="w-7 h-7 rounded-full bg-white border border-[#CAD4EE] text-[#545E79] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <ClueBoardContent pinnedMessages={pinnedMessages} onUnpin={onUnpin} />
        </div>
      </div>
    </div>
  );
}
