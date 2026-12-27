'use client';

import React, { useState, useMemo } from 'react';
import {
  AlertCircle,
  BookOpen,
  Edit3,
  Loader2,
  Play,
  Settings,
  Sparkles,
  UserCheck,
  Users,
  User,
} from 'lucide-react';
import { isAIConfigured, getAIModelDisplayName } from '@/lib/ai/guessAI';
import { generateTurtleSoupPuzzle } from '@/lib/ai/turtleSoupAI';
import { getBuiltinPuzzlesByType } from '@/lib/data/turtleSoupPuzzles';
import {
  MODE_META,
  SOUP_TYPE_META,
  SOUP_TYPES,
  type PlayerSlot,
  type TurtleSoupCustomPuzzle,
  type TurtleSoupMode,
  type TurtleSoupSnapshot,
  type TurtleSoupSource,
  type TurtleSoupType,
} from '@/lib/turtleSoup/types';

interface TurtleSoupSetupProps {
  pairCode: string;
  mySlot: PlayerSlot;
  customPuzzles: TurtleSoupCustomPuzzle[];
  onOpenAISettings: () => void;
  onOpenCustomManager: () => void;
  onStart: (params: {
    mode: TurtleSoupMode;
    hostSlot: PlayerSlot | null;
    puzzleSource: TurtleSoupSource;
    puzzleId: string | null;
    soupType: TurtleSoupType;
    snapshot: TurtleSoupSnapshot;
  }) => Promise<void>;
}

export function TurtleSoupSetup({
  pairCode,
  mySlot,
  customPuzzles,
  onOpenAISettings,
  onOpenCustomManager,
  onStart,
}: TurtleSoupSetupProps) {
  const [mode, setMode] = useState<TurtleSoupMode>('coop_ai');
  const [humanHostIsMe, setHumanHostIsMe] = useState(true);
  const [source, setSource] = useState<TurtleSoupSource>('builtin');
  const [soupType, setSoupType] = useState<TurtleSoupType>('clear');
  const [difficulty, setDifficulty] = useState<1 | 2 | 3>(2);
  const [selectedBuiltinId, setSelectedBuiltinId] = useState<string>('');
  const [selectedCustomId, setSelectedCustomId] = useState<string>('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const aiReady = isAIConfigured(pairCode || undefined);
  const aiModelName = getAIModelDisplayName(pairCode || undefined);
  const needsAI = MODE_META[mode].needsAI || source === 'ai';

  const builtinList = useMemo(() => getBuiltinPuzzlesByType(soupType), [soupType]);
  const filteredCustomList = useMemo(
    () => customPuzzles.filter((p) => p.soup_type === soupType),
    [customPuzzles, soupType]
  );

  const handleStart = async () => {
    setError(null);
    if (needsAI && !aiReady) {
      setError('当前模式或 AI 出题需要配置 API Key，请先点击下方按钮设置。');
      return;
    }

    const hostSlot: PlayerSlot | null =
      mode === 'human_host' ? (humanHostIsMe ? mySlot : mySlot === 'host' ? 'guest' : 'host') : null;

    setStarting(true);
    try {
      if (source === 'builtin') {
        const chosen =
          builtinList.find((p) => p.id === selectedBuiltinId) ||
          builtinList[Math.floor(Math.random() * builtinList.length)];
        if (!chosen) throw new Error('暂无该汤种的内置题目');
        await onStart({
          mode,
          hostSlot,
          puzzleSource: 'builtin',
          puzzleId: chosen.id,
          soupType: chosen.soup_type,
          snapshot: {
            title: chosen.title,
            surface: chosen.surface,
            bottom: chosen.bottom,
            key_points: chosen.key_points,
          },
        });
      } else if (source === 'custom') {
        const chosen =
          filteredCustomList.find((p) => p.id === selectedCustomId) || filteredCustomList[0];
        if (!chosen) throw new Error('当前汤种下暂无自定义题目，请先新建或切换汤种');
        await onStart({
          mode,
          hostSlot,
          puzzleSource: 'custom',
          puzzleId: chosen.id,
          soupType: chosen.soup_type,
          snapshot: {
            title: chosen.title,
            surface: chosen.surface,
            bottom: chosen.bottom,
            key_points: chosen.key_points,
          },
        });
      } else {
        const generated = await generateTurtleSoupPuzzle({
          soupType,
          difficulty,
          pairCode: pairCode || undefined,
        });
        await onStart({
          mode,
          hostSlot,
          puzzleSource: 'ai',
          puzzleId: null,
          soupType,
          snapshot: generated,
        });
      }
    } catch (err: any) {
      setError(err?.message || '开局失败，请重试');
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="w-full max-w-2xl mx-auto px-3 sm:px-4 py-4 space-y-4">
      <div className="bg-white rounded-2xl border border-[#BDC6E3] p-4 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-extrabold text-[#2C3345]">海龟汤</h1>
            <p className="text-xs text-[#64708F]">通过是非提问抽丝剥茧，还原完整真相</p>
          </div>
          <button
            type="button"
            onClick={onOpenAISettings}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] border border-[#BDC6E3] text-[11px] font-semibold text-[#545E79]"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{aiReady ? `AI: ${aiModelName}` : '配置 AI'}</span>
          </button>
        </div>

        {/* 1. 模式选择 */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-[#2C3345]">1. 选择模式</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(['coop_ai', 'human_host', 'solo_ai'] as TurtleSoupMode[]).map((m) => {
              const meta = MODE_META[m];
              const active = mode === m;
              const Icon = m === 'coop_ai' ? Users : m === 'human_host' ? UserCheck : User;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    setError(null);
                  }}
                  data-soup-mode={m}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    active
                      ? 'bg-[#EEF3FD] border-[#545E79] ring-1 ring-[#545E79]'
                      : 'bg-[#F5F8FE] border-[#CAD4EE] hover:border-[#545E79]/60'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#2C3345]">
                    <Icon className="w-3.5 h-3.5 text-[#545E79]" />
                    <span>{meta.shortLabel}</span>
                  </div>
                  <p className="text-[11px] text-[#64708F] mt-1 leading-snug">{meta.desc}</p>
                </button>
              );
            })}
          </div>

          {mode === 'human_host' && (
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setHumanHostIsMe(true)}
                className={`flex-1 py-2 rounded-xl text-xs font-semibold border ${
                  humanHostIsMe
                    ? 'bg-[#545E79] text-white border-[#545E79]'
                    : 'bg-white text-[#545E79] border-[#CAD4EE]'
                }`}
              >
                我当主持人（看汤底）
              </button>
              <button
                type="button"
                onClick={() => setHumanHostIsMe(false)}
                className={`flex-1 py-2 rounded-xl text-xs font-semibold border ${
                  !humanHostIsMe
                    ? 'bg-[#545E79] text-white border-[#545E79]'
                    : 'bg-white text-[#545E79] border-[#CAD4EE]'
                }`}
              >
                对方当主持人（我来猜）
              </button>
            </div>
          )}
        </div>

        {/* 2. 汤种选择 */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-[#2C3345]">2. 选择汤种</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {SOUP_TYPES.map((t) => {
              const meta = SOUP_TYPE_META[t];
              const active = soupType === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setSoupType(t);
                    setSelectedBuiltinId('');
                    setSelectedCustomId('');
                  }}
                  data-soup-type={t}
                  className={`p-2.5 rounded-xl border text-left transition-all ${
                    active
                      ? t === 'black'
                        ? 'bg-slate-800 text-white border-slate-900 ring-1 ring-slate-900'
                        : `${meta.bg} ${meta.text} ${meta.border} ring-1 ring-current`
                      : 'bg-white text-[#545E79] border-[#CAD4EE] hover:bg-[#F5F8FE]'
                  }`}
                >
                  <div className="text-xs font-bold">{meta.label}</div>
                  <div className={`text-[10px] mt-0.5 ${active && t === 'black' ? 'text-slate-300' : 'opacity-80'}`}>
                    {meta.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. 题库来源 */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#2C3345]">3. 题库来源</span>
            <button
              type="button"
              onClick={onOpenCustomManager}
              className="text-[11px] font-semibold text-[#545E79] hover:underline inline-flex items-center gap-1"
            >
              <Edit3 className="w-3 h-3" />
              管理自定义题库（{customPuzzles.length}）
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setSource('builtin')}
              data-soup-source="builtin"
              className={`py-2 px-2 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1 ${
                source === 'builtin'
                  ? 'bg-[#545E79] text-white border-[#545E79]'
                  : 'bg-white text-[#545E79] border-[#CAD4EE]'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>精选内置</span>
            </button>
            <button
              type="button"
              onClick={() => setSource('ai')}
              data-soup-source="ai"
              className={`py-2 px-2 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1 ${
                source === 'ai'
                  ? 'bg-[#545E79] text-white border-[#545E79]'
                  : 'bg-white text-[#545E79] border-[#CAD4EE]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI 出题</span>
            </button>
            <button
              type="button"
              onClick={() => setSource('custom')}
              data-soup-source="custom"
              className={`py-2 px-2 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1 ${
                source === 'custom'
                  ? 'bg-[#545E79] text-white border-[#545E79]'
                  : 'bg-white text-[#545E79] border-[#CAD4EE]'
              }`}
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>自定义</span>
            </button>
          </div>

          {source === 'builtin' && (
            <select
              value={selectedBuiltinId}
              onChange={(e) => setSelectedBuiltinId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-[#CAD4EE] bg-[#F5F8FE] text-xs text-[#2C3345]"
            >
              <option value="">随机抽取一道（共 {builtinList.length} 题）</option>
              {builtinList.map((p, idx) => (
                <option key={p.id} value={p.id}>
                  #{idx + 1} · {p.title}（难度 {'★'.repeat(p.difficulty)}）
                </option>
              ))}
            </select>
          )}

          {source === 'ai' && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-[#64708F] shrink-0">难度：</span>
              {([1, 2, 3] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDifficulty(d)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border ${
                    difficulty === d
                      ? 'bg-[#EEF3FD] text-[#2C3345] border-[#545E79]'
                      : 'bg-white text-[#64708F] border-[#CAD4EE]'
                  }`}
                >
                  {d === 1 ? '简单' : d === 2 ? '中等' : '困难'}
                </button>
              ))}
            </div>
          )}

          {source === 'custom' && (
            filteredCustomList.length === 0 ? (
              <div className="p-3 rounded-xl bg-[#F5F8FE] border border-dashed border-[#CAD4EE] text-xs text-[#64708F] flex items-center justify-between gap-2">
                <span>当前汤种下暂无自定义题目</span>
                <button
                  type="button"
                  onClick={onOpenCustomManager}
                  className="px-2.5 py-1 rounded-lg bg-white border border-[#BDC6E3] text-[#545E79] font-semibold"
                >
                  去新建
                </button>
              </div>
            ) : (
              <select
                value={selectedCustomId}
                onChange={(e) => setSelectedCustomId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#CAD4EE] bg-[#F5F8FE] text-xs text-[#2C3345]"
              >
                {filteredCustomList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}（{p.key_points.length} 个真相点）
                  </option>
                ))}
              </select>
            )
          )}
        </div>

        {/* 未配置 AI Key 提示 */}
        {needsAI && !aiReady && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
            <span>当前选择需要配置大模型 API Key</span>
            <button
              type="button"
              onClick={onOpenAISettings}
              className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold shrink-0"
            >
              立即配置
            </button>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          disabled={starting}
          onClick={handleStart}
          data-testid="turtle-start-btn"
          className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-xs transition-colors"
        >
          {starting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              {source === 'ai' ? 'AI 正在构思题目...' : '开局中...'}
            </>
          ) : (
            <>
              <Play className="w-4 h-4" />
              开始一局
            </>
          )}
        </button>
      </div>
    </div>
  );
}
