'use client';

import React, { useRef, useState, useCallback, useEffect } from 'react';
import type { DrawerSnap } from '@/lib/food/types';

interface BottomDrawerProps {
  snap: DrawerSnap;
  onSnapChange: (snap: DrawerSnap) => void;
  containerRef: React.RefObject<HTMLDivElement | null>;
  header: React.ReactNode;
  children: React.ReactNode;
}

const COLLAPSED_MIN_PX = 166;
const HALF_RATIO = 0.52;
const FULL_RATIO = 0.94;

export function BottomDrawer({
  snap,
  onSnapChange,
  containerRef,
  header,
  children,
}: BottomDrawerProps) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const [containerH, setContainerH] = useState(720);
  const [isDragging, setIsDragging] = useState(false);
  const dragRafRef = useRef<number | null>(null);
  const pendingHeightRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    startY: number;
    startH: number;
    lastY: number;
    lastTime: number;
    moved: boolean;
    pointerId: number;
  } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 100) setContainerH(h);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
      if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
    };
  }, [containerRef]);

  const snapHeights: Record<DrawerSnap, number> = {
    collapsed: Math.min(COLLAPSED_MIN_PX, Math.round(containerH * 0.34)),
    half: Math.round(containerH * HALF_RATIO),
    full: Math.round(containerH * FULL_RATIO),
  };

  const activeHeight = snapHeights[snap];

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // 忽略点击在按钮或输入框上的事件，防止阻断正常交互
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, input, select, textarea, a')) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}
      setIsDragging(true);
      dragStateRef.current = {
        startY: e.clientY,
        startH: snapHeights[snap],
        lastY: e.clientY,
        lastTime: performance.now(),
        moved: false,
        pointerId: e.pointerId,
      };
    },
    [snap, snapHeights.collapsed, snapHeights.half, snapHeights.full]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragStateRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      const dy = st.startY - e.clientY;
      if (Math.abs(dy) > 4) st.moved = true;
      st.lastY = e.clientY;
      st.lastTime = performance.now();
      const minH = snapHeights.collapsed - 12;
      const maxH = snapHeights.full + 10;
      pendingHeightRef.current = Math.max(minH, Math.min(maxH, st.startH + dy));
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          const h = pendingHeightRef.current;
          if (h !== null && drawerRef.current) {
            drawerRef.current.style.height = `${h}px`;
            drawerRef.current.dataset.drawerHeight = String(Math.round(h));
          }
        });
      }
    },
    [snapHeights.collapsed, snapHeights.full]
  );

  const finishDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragStateRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      dragStateRef.current = null;
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      pendingHeightRef.current = null;
      setIsDragging(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}

      if (!st.moved) {
        if (drawerRef.current) {
          drawerRef.current.style.height = `${snapHeights[snap]}px`;
        }
        // 轻点手柄在三档之间循环
        const next: DrawerSnap =
          snap === 'collapsed' ? 'half' : snap === 'half' ? 'full' : 'half';
        onSnapChange(next);
        return;
      }

      const dyTotal = st.startY - e.clientY;
      const curH = Math.max(
        snapHeights.collapsed,
        Math.min(snapHeights.full, st.startH + dyTotal)
      );

      let nextSnap: DrawerSnap;
      const threshold = 48;
      if (dyTotal > threshold && snap === 'collapsed') {
        nextSnap = curH > (snapHeights.half + snapHeights.full) / 2 ? 'full' : 'half';
      } else if (dyTotal > threshold && snap === 'half') {
        nextSnap = 'full';
      } else if (dyTotal < -threshold && snap === 'full') {
        nextSnap = curH < (snapHeights.collapsed + snapHeights.half) / 2 ? 'collapsed' : 'half';
      } else if (dyTotal < -threshold && snap === 'half') {
        nextSnap = 'collapsed';
      } else {
        const entries: Array<[DrawerSnap, number]> = [
          ['collapsed', Math.abs(curH - snapHeights.collapsed)],
          ['half', Math.abs(curH - snapHeights.half)],
          ['full', Math.abs(curH - snapHeights.full)],
        ];
        entries.sort((a, b) => a[1] - b[1]);
        nextSnap = entries[0][0];
      }

      if (drawerRef.current) {
        drawerRef.current.style.height = `${snapHeights[nextSnap]}px`;
        drawerRef.current.dataset.drawerHeight = String(Math.round(snapHeights[nextSnap]));
      }
      onSnapChange(nextSnap);
    },
    [snap, snapHeights.collapsed, snapHeights.half, snapHeights.full, onSnapChange]
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragStateRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      dragStateRef.current = null;
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      pendingHeightRef.current = null;
      setIsDragging(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      if (drawerRef.current) {
        drawerRef.current.style.height = `${snapHeights[snap]}px`;
        drawerRef.current.dataset.drawerHeight = String(Math.round(snapHeights[snap]));
      }
    },
    [snap, snapHeights.collapsed, snapHeights.half, snapHeights.full]
  );

  return (
    <section
      ref={drawerRef}
      className="absolute inset-x-0 bottom-0 z-20 flex flex-col bg-white rounded-t-2xl border-t border-[#BDC6E3] shadow-[0_-8px_28px_rgba(44,51,69,0.14)]"
      style={{
        height: `${activeHeight}px`,
        transition: isDragging ? 'none' : 'height 240ms cubic-bezier(0.22, 1, 0.36, 1)',
        willChange: isDragging ? 'height' : 'auto',
      }}
      data-testid="food-bottom-drawer"
      data-drawer-snap={snap}
      data-drawer-height={Math.round(activeHeight)}
    >
      {/* 拖拉手柄 + 顶部工具条（touch-action: none，避免与地图缩放或列表滚动冲突） */}
      <div
        className="shrink-0 bg-white rounded-t-2xl select-none cursor-grab active:cursor-grabbing border-b border-[#CAD4EE]/60 relative z-30"
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={handlePointerCancel}
        data-testid="food-drawer-handle"
      >
        <div className="pt-2 pb-1 flex items-center justify-center">
          <span className="w-10 h-1.5 rounded-full bg-[#CAD4EE]" aria-hidden="true" />
        </div>
        {header}
      </div>

      {/* 可滚动列表内容区 */}
      <div
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-[#F5F8FE] px-3 py-2.5 pb-[max(1rem,env(safe-area-inset-bottom))]"
        style={{ touchAction: 'pan-y', contain: 'layout style' }}
      >
        {children}
      </div>
    </section>
  );
}
