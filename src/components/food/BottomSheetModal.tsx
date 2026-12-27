'use client';

import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface BottomSheetModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}

export function BottomSheetModal({
  isOpen,
  onClose,
  title,
  subtitle,
  headerRight,
  footer,
  children,
  testId,
}: BottomSheetModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end sm:items-center sm:justify-center bg-slate-900/55 backdrop-blur-xs animate-fade-in"
      onClick={onClose}
      data-testid={testId}
    >
      <div
        className="w-full sm:max-w-lg h-[92dvh] sm:h-auto sm:max-h-[88dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-[#BDC6E3] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 pt-3 pb-3 border-b border-[#CAD4EE]/70 bg-[#F5F8FE] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-[#2C3345] truncate">{title}</h2>
            {subtitle && (
              <p className="text-[11px] text-[#64708F] truncate mt-0.5">{subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {headerRight}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="w-8 h-8 rounded-full bg-white hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[#545E79] flex items-center justify-center transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-4">
          {children}
        </div>

        {footer && (
          <div className="shrink-0 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-[#CAD4EE]/70 bg-white">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
