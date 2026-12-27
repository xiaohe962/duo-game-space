'use client';

import React, { useState } from 'react';
import { FileText, Loader2, Play } from 'lucide-react';
import {
  FOLD_MODE_META,
  FOLD_THEME_META,
  FOLD_THEMES,
  FREE_WRITE_LENGTH_OPTIONS,
  type FoldStoryMode,
  type FoldStoryTheme,
} from '@/lib/foldStory/types';

interface FoldStorySetupProps {
  busy: boolean;
  onStart: (params: {
    mode: FoldStoryMode;
    classicBlindAll: boolean;
    theme: FoldStoryTheme;
    targetLines: number;
  }) => Promise<void>;
}

export function FoldStorySetup({ busy, onStart }: FoldStorySetupProps) {
  const [mode, setMode] = useState<FoldStoryMode>('free_write');
  const [targetLines, setTargetLines] = useState<number>(10);
  const [classicBlindAll, setClassicBlindAll] = useState(false);
  const [theme, setTheme] = useState<FoldStoryTheme>('funny');

  return (
    <div className="w-full max-w-2xl mx-auto px-3 sm:px-4 py-4">
      <section className="bg-white rounded-2xl border border-[#BDC6E3] p-4 shadow-xs space-y-4">
        <div className="flex items-center gap-2.5">
          <span className="w-9 h-9 rounded-xl bg-[#EEF3FD] text-[#545E79] border border-[#CAD4EE] flex items-center justify-center">
            <FileText className="w-5 h-5" />
          </span>
          <div>
            <h1 className="text-base font-extrabold text-[#2C3345]">盲写折纸故事</h1>
            <p className="text-xs text-[#64708F]">每人只看上一句接龙，写完一起展开大笑</p>
          </div>
        </div>

        {/* 1. 模式选择 */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-[#2C3345]">1. 选择模式</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(['free_write', 'classic_slots'] as FoldStoryMode[]).map((m) => {
              const meta = FOLD_MODE_META[m];
              const active = mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  data-fold-mode={m}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    active
                      ? 'bg-[#EEF3FD] border-[#545E79] ring-1 ring-[#545E79]'
                      : 'bg-[#F5F8FE] border-[#CAD4EE] hover:border-[#545E79]/60'
                  }`}
                >
                  <div className="text-xs font-bold text-[#2C3345]">{meta.label}</div>
                  <p className="text-[11px] text-[#64708F] mt-1">{meta.desc}</p>
                </button>
              );
            })}
          </div>

          {mode === 'free_write' ? (
            <div className="flex items-center gap-2 pt-1">
              <span className="text-xs font-medium text-[#64708F] shrink-0">句数：</span>
              {FREE_WRITE_LENGTH_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setTargetLines(n)}
                  data-fold-len={n}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-bold font-mono border ${
                    targetLines === n
                      ? 'bg-[#545E79] text-white border-[#545E79]'
                      : 'bg-white text-[#545E79] border-[#CAD4EE]'
                  }`}
                >
                  {n} 句
                </button>
              ))}
            </div>
          ) : (
            <label className="flex items-center gap-2 p-2.5 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] text-xs text-[#3D465C] cursor-pointer">
              <input
                type="checkbox"
                checked={classicBlindAll}
                onChange={(e) => setClassicBlindAll(e.target.checked)}
                data-testid="fold-classic-blind-check"
                className="accent-[#545E79]"
              />
              <span>全盲填模式（连上一格也不看，纯靠脑洞碰撞）</span>
            </label>
          )}
        </div>

        {/* 2. 画风选择 */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-[#2C3345]">2. 选择画风</div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {FOLD_THEMES.map((t) => {
              const meta = FOLD_THEME_META[t];
              const active = theme === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTheme(t)}
                  data-fold-theme={t}
                  className={`p-2 rounded-xl border text-center transition-all ${
                    active
                      ? `${meta.bg} ${meta.text} ${meta.border} ring-1 ring-current`
                      : 'bg-white text-[#545E79] border-[#CAD4EE]'
                  }`}
                >
                  <div className="text-xs font-bold">{meta.label}</div>
                  <div className="text-[10px] opacity-80 mt-0.5">{meta.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => onStart({ mode, classicBlindAll, theme, targetLines })}
          data-testid="fold-start-btn"
          className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-xs"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
          <span>折好第一页，开始写</span>
        </button>
      </section>
    </div>
  );
}
