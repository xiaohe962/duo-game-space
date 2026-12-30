'use client';

import React, { useRef, useState, useEffect, useCallback } from 'react';
import { X, RotateCcw, Trash2, Check, Eraser, Palette } from 'lucide-react';
import CustomColorPicker from '@/components/draw/CustomColorPicker';

interface DoodleModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveDoodle: (dataUrl: string) => void;
}

// 统一标准 11 种高频预制颜色，第 12 格为自选调色器
const PRESET_COLORS = [
  '#2C3345', // 典雅黛黑
  '#545E79', // 烟青靛灰 (主题主色)
  '#BDC6E3', // 丁香暮蓝 (主题副色)
  '#D8E2FD', // 冰蓝高光 (主题底色)
  '#ffffff', // 纯白
  '#ef4444', // 鲜红
  '#f97316', // 暖橙
  '#eab308', // 明黄
  '#10b981', // 翡翠绿
  '#06b6d4', // 湖水青
  '#ec4899', // 玫瑰粉
];

export default function DoodleModal({ isOpen, onClose, onSaveDoodle }: DoodleModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [color, setColor] = useState<string>('#545E79');
  const [customColor, setCustomColor] = useState<string>('#BDC6E3');
  const [showCustomPicker, setShowCustomPicker] = useState<boolean>(false);
  const [size, setSize] = useState<number>(6);
  const [isEraser, setIsEraser] = useState<boolean>(false);

  const activePointer = useRef<number | null>(null);
  const logicalSize = useRef({ width: 1, height: 1 });
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const historyRef = useRef<ImageData[]>([]);

  // 校准画板分辨率并填充纯白背景
  const initCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // 只在打开时确定画布像素，旋转屏幕后仍使用同一幅画和撤销历史。
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    logicalSize.current = { width, height };
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      historyRef.current = [ctx.getImageData(0, 0, canvas.width, canvas.height)];
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    initCanvas();
    return () => {
      activePointer.current = null;
      lastPoint.current = null;
      historyRef.current = [];
    };
  }, [isOpen, initCanvas]);

  if (!isOpen) return null;

  const saveState = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // 上限约 20 MiB，防止高分屏平板上连续绘画占满内存。
    const limit = Math.max(2, Math.min(25, Math.floor((20 * 1024 * 1024) / (canvas.width * canvas.height * 4))));
    if (historyRef.current.length >= limit) historyRef.current.shift();
    historyRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
  };

  const canvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * logicalSize.current.width / Math.max(1, rect.width),
      y: (e.clientY - rect.top) * logicalSize.current.height / Math.max(1, rect.height),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || activePointer.current !== null || !e.isPrimary || e.button !== 0) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch { return; }
    activePointer.current = e.pointerId;
    lastPoint.current = canvasPoint(e);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointer.current !== e.pointerId || !lastPoint.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const currentPoint = canvasPoint(e);

    const currentColor = isEraser ? '#ffffff' : color;
    const currentSize = isEraser ? size * 2.5 : size;

    // 二次贝塞尔曲线平滑滤波
    const midPoint = {
      x: (lastPoint.current.x + currentPoint.x) / 2,
      y: (lastPoint.current.y + currentPoint.y) / 2,
    };

    ctx.beginPath();
    ctx.strokeStyle = currentColor;
    ctx.lineWidth = currentSize;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.moveTo(lastPoint.current.x, lastPoint.current.y);
    ctx.quadraticCurveTo(lastPoint.current.x, lastPoint.current.y, midPoint.x, midPoint.y);
    ctx.stroke();

    lastPoint.current = midPoint;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointer.current !== e.pointerId) return;
    activePointer.current = null;
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx && lastPoint.current && e.type === 'pointerup') {
      // 补齐平滑滤波留下的末段；单击时也会留下完整圆点。
      const end = canvasPoint(e);
      const width = isEraser ? size * 2.5 : size;
      ctx.strokeStyle = ctx.fillStyle = isEraser ? '#ffffff' : color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(lastPoint.current.x, lastPoint.current.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(end.x, end.y, width / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    lastPoint.current = null;
    saveState();
  };

  // 撤销上一笔（按完整操作回退）
  const handleUndo = () => {
    const canvas = canvasRef.current;
    if (!canvas || activePointer.current !== null || historyRef.current.length <= 1) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    historyRef.current.pop();
    const prev = historyRef.current[historyRef.current.length - 1];
    if (prev) {
      ctx.putImageData(prev, 0, 0);
    }
  };

  // 清空画板
  const handleClear = () => {
    const canvas = canvasRef.current;
    if (!canvas || activePointer.current !== null) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, logicalSize.current.width, logicalSize.current.height);
    saveState();
  };

  const handleConfirm = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const maxWidth = 540;
      const exportWidth = Math.min(maxWidth, canvas.width);
      const exportHeight = Math.round((canvas.height * exportWidth) / canvas.width);
      const offscreen = document.createElement('canvas');
      offscreen.width = exportWidth;
      offscreen.height = exportHeight;
      const ctx = offscreen.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, exportWidth, exportHeight);
        ctx.drawImage(canvas, 0, 0, exportWidth, exportHeight);
        const dataUrl = offscreen.toDataURL('image/jpeg', 0.68);
        onSaveDoodle(dataUrl);
      } else {
        onSaveDoodle(canvas.toDataURL('image/jpeg', 0.68));
      }
    } catch (_) {
      onSaveDoodle(canvas.toDataURL('image/jpeg', 0.65));
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-[#BDC6E3] max-h-[92dvh] overflow-y-auto overscroll-contain">
        {/* 顶部标题栏 */}
        <div className="p-3 border-b border-[#BDC6E3]/60 flex items-center justify-between bg-[#F5F8FE]">
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-[#D8E2FD] text-[#545E79] flex items-center justify-center">
              <Palette className="w-4 h-4" />
            </span>
            <div>
              <span className="text-xs font-bold text-[#2C3345] block">手绘涂鸦</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-[#EEF3FD]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 画布区域 */}
        <div
          className="p-3 bg-[#EEF3FD] flex justify-center"
          style={{ touchAction: 'none', overscrollBehavior: 'none' }}
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
              onLostPointerCapture={handlePointerUp}
            className="w-full aspect-[4/3] h-auto bg-white rounded-xl shadow-inner ring-1 ring-[#BDC6E3] cursor-crosshair"
            style={{ touchAction: 'none' }}
          />
        </div>

        {/* 工具栏 */}
        <div className="p-3 border-t border-slate-100 space-y-2.5 bg-white relative">
          {/* 第一排：11 色预设 + 第 12 格自选色 + 笔刷粗细无级滑动条 */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            {/* 色盘：11 预设色 + 1 自选色 */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {PRESET_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  onClick={() => {
                    setColor(c);
                    setIsEraser(false);
                  }}
                  style={{ backgroundColor: c }}
                  className={`w-5 h-5 rounded-md border transition-transform ${
                    color === c && !isEraser
                      ? 'scale-125 ring-2 ring-slate-900 shadow-sm border-white'
                      : 'border-slate-200 hover:scale-110'
                  }`}
                />
              ))}

              {/* 第 12 格：自选色 */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowCustomPicker(!showCustomPicker)}
                  style={{ backgroundColor: customColor }}
                  title="自选色"
                  className={`relative w-5 h-5 rounded-md border transition-transform flex items-center justify-center ${
                    color === customColor && !isEraser
                      ? 'scale-125 ring-2 ring-blue-500 shadow-sm border-white'
                      : 'border-slate-200 hover:scale-110'
                  }`}
                >
                  <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-gradient-to-tr from-pink-500 via-amber-400 to-cyan-400 border border-white shadow-xs" />
                </button>

                {showCustomPicker && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/40 backdrop-blur-xs animate-fade-in">
                    <div
                      className="fixed inset-0"
                      onClick={() => setShowCustomPicker(false)}
                    />
                    <div className="relative z-10 shadow-2xl max-w-[95vw] max-h-[90vh]">
                      <CustomColorPicker
                        color={customColor}
                        onChange={(newHex) => {
                          setCustomColor(newHex);
                          setColor(newHex);
                          setIsEraser(false);
                        }}
                        onClose={() => setShowCustomPicker(false)}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 撤销与清空：位于笔画粗细左侧 */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleUndo}
                className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs flex items-center gap-1 transition-all active:scale-95"
              >
                <RotateCcw className="w-3 h-3" />
                <span>撤销</span>
              </button>
              <button
                type="button"
                onClick={handleClear}
                className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-red-50 hover:text-red-600 text-slate-600 text-xs flex items-center gap-1 transition-all"
              >
                <Trash2 className="w-3 h-3" />
                <span>清空</span>
              </button>
            </div>

            {/* 粗细自由滑动调节与实时预览圆点 */}
            <div className="flex items-center gap-1.5 bg-slate-50 px-2 py-1 rounded-lg border border-slate-200">
              {/* 实时预览圆点 */}
              <div
                className="w-5 h-5 rounded-md bg-white border border-slate-200 flex items-center justify-center shrink-0"
              >
                <div
                  style={{
                    width: Math.min(16, Math.max(2, size)),
                    height: Math.min(16, Math.max(2, size)),
                    backgroundColor: isEraser ? '#94a3b8' : color,
                  }}
                  className="rounded-full shadow-xs transition-all"
                />
              </div>

              {/* 自由无级滑动条 (1~40px) */}
              <div className="flex items-center gap-1">
                <input
                  type="range"
                  min={1}
                  max={40}
                  step={1}
                  value={size}
                  onChange={(e) => setSize(Number(e.target.value))}
                  className="w-14 sm:w-20 accent-[#545E79] h-1.5 bg-[#EEF3FD] rounded-lg cursor-pointer"
                />
                <span className="text-[10px] font-mono font-bold text-slate-700 w-6 text-right">
                  {size}px
                </span>
              </div>

              {/* 橡皮擦 */}
              <button
                type="button"
                onClick={() => setIsEraser(!isEraser)}
                className={`p-1 rounded-md border text-xs transition-all flex items-center gap-1 ${
                  isEraser
                    ? 'bg-[#545E79] text-white border-[#545E79]'
                    : 'bg-white text-slate-600 border-[#BDC6E3] hover:bg-[#EEF3FD]'
                }`}
                title="橡皮擦"
              >
                <Eraser className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 第二排：确认插入动态 */}
          <div className="flex items-center justify-end pt-1 border-t border-[#BDC6E3]/50">
            <button
              type="button"
              onClick={handleConfirm}
              className="px-4 py-1.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold shadow-md transition-all flex items-center gap-1.5"
            >
              <Check className="w-3.5 h-3.5" />
              <span>插入</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
