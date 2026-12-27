'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Check } from 'lucide-react';
import { SHOP_STATUS_LIST, SHOP_STATUS_META } from '@/lib/food/constants';
import type { ShopStatus } from '@/lib/food/types';

interface StatusBubbleMenuProps {
  status: ShopStatus;
  onChange: (nextStatus: ShopStatus) => void;
  disabled?: boolean;
  shopId?: string;
}

export function StatusBubbleMenu({
  status,
  onChange,
  disabled = false,
  shopId,
}: StatusBubbleMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const meta = SHOP_STATUS_META[status];

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        data-testid={shopId ? `status-trigger-${shopId}` : 'status-trigger'}
        data-status={status}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-all active:scale-95 ${meta.bg} ${meta.text} ${meta.border}`}
        title="点击切换状态"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
        <span>{meta.label}</span>
      </button>

      {open && (
        <div
          className="absolute right-0 bottom-full mb-1.5 z-50 bg-white rounded-xl border border-[#BDC6E3] shadow-lg p-1 flex items-center gap-1 min-w-max animate-fade-in"
          role="menu"
          data-testid="status-bubble-menu"
        >
          {SHOP_STATUS_LIST.map((st) => {
            const stMeta = SHOP_STATUS_META[st];
            const active = st === status;
            return (
              <button
                key={st}
                type="button"
                role="menuitem"
                data-pick-status={st}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  if (st !== status) onChange(st);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-all active:scale-95 ${
                  active
                    ? `${stMeta.bg} ${stMeta.text} ${stMeta.border}`
                    : 'bg-white text-[#545E79] border-transparent hover:bg-[#F5F8FE]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${stMeta.dot}`} />
                <span>{stMeta.label}</span>
                {active && <Check className="w-3 h-3" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
