'use client';

import React from 'react';
import { AlertTriangle } from 'lucide-react';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  isOpen,
  title,
  description,
  confirmText = '确认',
  cancelText = '取消',
  danger = true,
  loading = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in"
      onClick={loading ? undefined : onCancel}
      data-testid="confirm-dialog"
    >
      <div
        className="w-full max-w-xs bg-white rounded-2xl border border-[#BDC6E3] shadow-2xl p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-2.5">
          <span
            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
              danger ? 'bg-rose-50 text-rose-600' : 'bg-[#EEF3FD] text-[#545E79]'
            }`}
          >
            <AlertTriangle className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[#2C3345]">{title}</h3>
            <p className="text-xs text-[#64708F] mt-1 leading-relaxed">{description}</p>
          </div>
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="flex-1 py-2 rounded-xl border border-[#BDC6E3] text-[#545E79] hover:bg-[#F5F8FE] text-xs font-semibold transition-colors"
          >
            {cancelText}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            data-testid="confirm-dialog-ok"
            className={`flex-1 py-2 rounded-xl text-white text-xs font-semibold transition-colors ${
              danger
                ? 'bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300'
                : 'bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE]'
            }`}
          >
            {loading ? '处理中...' : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
