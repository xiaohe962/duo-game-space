'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { extractTurtleSoupKeyPoints } from '@/lib/ai/turtleSoupAI';
import { isAIConfigured } from '@/lib/ai/guessAI';
import {
  SOUP_TYPE_META,
  SOUP_TYPES,
  type TurtleSoupCustomPuzzle,
  type TurtleSoupKeyPoint,
  type TurtleSoupType,
} from '@/lib/turtleSoup/types';

interface CustomPuzzleModalProps {
  isOpen: boolean;
  pairCode: string;
  puzzles: TurtleSoupCustomPuzzle[];
  onClose: () => void;
  onOpenAISettings: () => void;
  onSave: (params: {
    id?: string;
    soupType: TurtleSoupType;
    title: string;
    surface: string;
    bottom: string;
    keyPoints: TurtleSoupKeyPoint[];
  }) => Promise<void>;
  onDelete: (puzzleId: string) => Promise<void>;
}

export function CustomPuzzleModal({
  isOpen,
  pairCode,
  puzzles,
  onClose,
  onOpenAISettings,
  onSave,
  onDelete,
}: CustomPuzzleModalProps) {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [soupType, setSoupType] = useState<TurtleSoupType>('clear');
  const [title, setTitle] = useState('');
  const [surface, setSurface] = useState('');
  const [bottom, setBottom] = useState('');
  const [keyPoints, setKeyPoints] = useState<string[]>(['', '', '']);
  const [aiLoading, setAiLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const extracting = useRef<AbortController | null>(null);
  const cancelExtract = () => {
    extracting.current?.abort();
    extracting.current = null;
    setAiLoading(false);
  };
  useEffect(() => {
    setAiLoading(false);
    return () => {
      extracting.current?.abort();
      extracting.current = null;
    };
  }, [isOpen, pairCode, editingId]);

  if (!isOpen) return null;

  const startNew = () => {
    setEditingId('new');
    setSoupType('clear');
    setTitle('');
    setSurface('');
    setBottom('');
    setKeyPoints(['', '', '']);
    setError(null);
  };

  const startEdit = (p: TurtleSoupCustomPuzzle) => {
    setEditingId(p.id);
    setSoupType(p.soup_type);
    setTitle(p.title);
    setSurface(p.surface);
    setBottom(p.bottom);
    const arr = p.key_points.map((kp) => kp.text);
    while (arr.length < 3) arr.push('');
    setKeyPoints(arr.slice(0, 4));
    setError(null);
  };

  const handleAIExtract = async () => {
    if (saving) return;
    if (extracting.current) {
      cancelExtract();
      return;
    }
    if (!isAIConfigured(pairCode || undefined)) {
      onOpenAISettings();
      return;
    }
    if (!surface.trim() || !bottom.trim()) {
      setError('请先填写「汤面」与「汤底」，再点击 AI 拆解');
      return;
    }
    const controller = new AbortController();
    extracting.current = controller;
    setAiLoading(true);
    setError(null);
    try {
      const pts = await extractTurtleSoupKeyPoints({
        title: title.trim(),
        surface: surface.trim(),
        bottom: bottom.trim(),
        soupType,
        pairCode: pairCode || undefined,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setKeyPoints(pts.map((p) => p.text));
    } catch (err: any) {
      if (!controller.signal.aborted) setError(err?.message || 'AI 拆解核心真相点失败，请重试或手动填写');
    } finally {
      if (extracting.current === controller) {
        extracting.current = null;
        setAiLoading(false);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || extracting.current) return;
    setError(null);
    if (!title.trim() || !surface.trim() || !bottom.trim()) {
      setError('标题、汤面和汤底均为必填项');
      return;
    }
    const cleanPoints: TurtleSoupKeyPoint[] = keyPoints
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text, idx) => ({ id: idx + 1, text }));
    if (cleanPoints.length === 0) {
      setError('请至少填写 1 条核心真相点（也可点击 AI 一键拆解）');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        id: editingId === 'new' || !editingId ? undefined : editingId,
        soupType,
        title: title.trim(),
        surface: surface.trim(),
        bottom: bottom.trim(),
        keyPoints: cleanPoints,
      });
      setEditingId(null);
    } catch (err: any) {
      setError(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end sm:items-center sm:justify-center bg-slate-900/55 backdrop-blur-xs animate-fade-in"
      onClick={onClose}
      data-testid="custom-puzzle-modal"
    >
      <div
        className="w-full sm:max-w-lg h-[90dvh] sm:h-auto sm:max-h-[86dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-[#BDC6E3] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#CAD4EE] bg-[#F5F8FE] flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-[#2C3345]">
              {editingId ? (editingId === 'new' ? '新建自定义题目' : '编辑自定义题目') : '房间自定义题库'}
            </h3>
            <p className="text-[11px] text-[#64708F]">共 {puzzles.length} 道房间专属海龟汤</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              onClose();
            }}
            aria-label="关闭"
            className="w-8 h-8 rounded-full bg-white border border-[#CAD4EE] text-[#545E79] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          {error && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {!editingId ? (
            puzzles.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#64708F] border border-dashed border-[#CAD4EE] rounded-xl bg-[#F5F8FE]">
                还没有自定义题目，点击下方按钮创建第一道吧！
              </div>
            ) : (
              <div className="space-y-2">
                {puzzles.map((p) => {
                  const meta = SOUP_TYPE_META[p.soup_type];
                  return (
                    <div
                      key={p.id}
                      className="p-3 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 ${meta.badge}`}>
                            {meta.label}
                          </span>
                          <span className="text-sm font-bold text-[#2C3345] truncate">{p.title}</span>
                        </div>
                  {p.bottom && <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => startEdit(p)}
                            className="p-1.5 rounded-lg bg-white border border-[#CAD4EE] text-[#545E79] hover:bg-[#EEF3FD]"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (window.confirm(`确定删除自定义题目「${p.title}」吗？`)) {
                          onDelete(p.id).catch(e => setError(e?.message || '删除失败'));
                              }
                            }}
                            className="p-1.5 rounded-lg bg-white border border-rose-200 text-rose-500 hover:bg-rose-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                  </div>}
                      </div>
                      <p className="text-xs text-[#64708F] line-clamp-2">{p.surface}</p>
                      <p className="text-[10px] text-[#9BA8C8]">
                  {p.point_count ?? p.key_points.length} 条核心真相点 · 由 {p.created_by || '玩家'} 创建
                      </p>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <form id="custom-puzzle-form" onSubmit={handleSubmit} onChange={cancelExtract} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-[#2C3345] mb-1.5">汤种</label>
                <div className="flex flex-wrap gap-1.5">
                  {SOUP_TYPES.map((t) => {
                    const meta = SOUP_TYPE_META[t];
                    const active = soupType === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => { cancelExtract(); setSoupType(t); }}
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                          active
                            ? 'bg-[#545E79] text-white border-[#545E79]'
                            : 'bg-white text-[#545E79] border-[#CAD4EE]'
                        }`}
                      >
                        {meta.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#2C3345] mb-1">标题</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="例如：失踪的钥匙"
                  className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#2C3345] mb-1">汤面（玩家可见）</label>
                <textarea
                  value={surface}
                  onChange={(e) => setSurface(e.target.value)}
                  rows={3}
                  placeholder="写下引人好奇的谜面..."
                  className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79] resize-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#2C3345] mb-1">汤底（完整真相）</label>
                <textarea
                  value={bottom}
                  onChange={(e) => setBottom(e.target.value)}
                  rows={3}
                  placeholder="写下无漏洞的完整真相..."
                  className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79] resize-none"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-[#2C3345]">核心真相点（3~4 条）</label>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleAIExtract}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EEF3FD] hover:bg-[#D8E2FD] border border-[#BDC6E3] text-[11px] font-semibold text-[#545E79]"
                  >
                    {aiLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                    {aiLoading ? '取消拆解' : 'AI 帮我拆解'}
                  </button>
                </div>

                {keyPoints.map((kp, idx) => (
                  <input
                    key={idx}
                    type="text"
                    value={kp}
                    onChange={(e) => {
                      const next = [...keyPoints];
                      next[idx] = e.target.value;
                      setKeyPoints(next);
                    }}
                    placeholder={`核心真相点 ${idx + 1}`}
                    className="w-full px-3 py-1.5 rounded-lg border border-[#CAD4EE] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                  />
                ))}

                {keyPoints.length < 4 && (
                  <button
                    type="button"
                    onClick={() => { cancelExtract(); setKeyPoints([...keyPoints, '']); }}
                    className="text-[11px] text-[#545E79] hover:underline font-semibold"
                  >
                    + 增加一条真相点
                  </button>
                )}
              </div>
            </form>
          )}
        </div>

        <div className="shrink-0 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-[#CAD4EE] bg-white">
          {!editingId ? (
            <button
              type="button"
              onClick={startNew}
              className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              新建自定义题目
            </button>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setError(null);
                }}
                className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] text-[#545E79] text-xs font-semibold"
              >
                返回列表
              </button>
              <button
                type="submit"
                form="custom-puzzle-form"
                disabled={saving || aiLoading}
                className="flex-[2] py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold"
              >
                {saving ? '保存中...' : '保存题目'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
