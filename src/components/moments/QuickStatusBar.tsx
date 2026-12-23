'use client';

import React from 'react';
import { Sparkles } from 'lucide-react';

interface QuickStatusBarProps {
  onSelectStatus: (icon: string, text: string) => void;
  disabled?: boolean;
}

export const STATUS_PRESETS = [
  { icon: '📍', text: '在路上' },
  { icon: '🔋', text: '没电了' },
  { icon: '☕', text: '学习中' },
  { icon: '🌙', text: '晚安打卡' },
  { icon: '🎮', text: '游戏中' },
  { icon: '💼', text: '打工人' },
  { icon: '🍜', text: '干饭啦' },
  { icon: '✨', text: '想你啦' },
];

export default function QuickStatusBar({ onSelectStatus, disabled }: QuickStatusBarProps) {
  return (
    <div className="w-full min-w-0 max-w-full flex flex-wrap items-center gap-1.5 py-0.5">
      <div className="flex items-center gap-1 text-[11px] font-mono text-[#545E79] shrink-0 mr-0.5">
        <Sparkles className="w-3 h-3 text-[#545E79]" />
        <span>打卡</span>
      </div>
      {STATUS_PRESETS.map((item) => (
        <button
          key={item.text}
          type="button"
          disabled={disabled}
          onClick={() => onSelectStatus(item.icon, item.text)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[#EEF3FD] hover:bg-white text-[#2C3345] hover:text-[#545E79] border border-[#BDC6E3] hover:border-[#545E79] transition-all shadow-2xs active:scale-95 disabled:opacity-50 max-w-full shrink-0"
        >
          <span>{item.icon}</span>
          <span>{item.text}</span>
        </button>
      ))}
    </div>
  );
}
