'use client';

import React, { useState } from 'react';
import { AlertCircle, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  SYNC_CATEGORIES,
  SYNC_CATEGORY_META,
  SYNC_PROMPT_TYPES,
  SYNC_TYPE_META,
  type SyncCategory,
  type SyncCustomPrompt,
  type SyncPromptPayload,
  type SyncPromptType,
} from '@/lib/syncMatch/types';

interface CustomPromptModalProps {
  isOpen: boolean;
  prompts: SyncCustomPrompt[];
  onClose: () => void;
  onSave: (params: {
    id?: string;
    category: SyncCategory;
    promptType: SyncPromptType;
    payload: SyncPromptPayload;
  }) => Promise<void>;
  onDelete: (promptId: string) => Promise<void>;
}

export function CustomPromptModal({
  isOpen,
  prompts,
  onClose,
  onSave,
  onDelete,
}: CustomPromptModalProps) {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [category, setCategory] = useState<SyncCategory>('daily');
  const [promptType, setPromptType] = useState<SyncPromptType>('binary');
  const [question, setQuestion] = useState('');
  const [opts, setOpts] = useState<string[]>(['', '', '', '']);
  const [minLabel, setMinLabel] = useState('');
  const [maxLabel, setMaxLabel] = useState('');
  const [placeholder, setPlaceholder] = useState('输入一个短词');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!isOpen) return null;

  const startNew = () => {
    setEditingId('new');
    setCategory('daily');
    setPromptType('binary');
    setQuestion('');
    setOpts(['', '', '', '']);
    setMinLabel('');
    setMaxLabel('');
    setPlaceholder('输入一个短词');
    setError(null);
  };

  const startEdit = (p: SyncCustomPrompt) => {
    setEditingId(p.id);
    setCategory(p.category);
    setPromptType(p.prompt_type);
    const pay = p.payload as any;
    setQuestion(pay.question || '');
    const nextOpts = ['', '', '', ''];
    if (Array.isArray(pay.options)) {
      pay.options.forEach((v: string, i: number) => {
        if (i < 4) nextOpts[i] = v;
      });
    }
    setOpts(nextOpts);
    setMinLabel(pay.min_label || '');
    setMaxLabel(pay.max_label || '');
    setPlaceholder(pay.placeholder || '输入一个短词');
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const q = question.trim();
    if (!q) {
      setError('请填写题干内容');
      return;
    }

    let payload: SyncPromptPayload;
    if (promptType === 'binary') {
      const a = opts[0].trim();
      const b = opts[1].trim();
      if (!a || !b) {
        setError('二选一题型需要填写两个选项');
        return;
      }
      payload = { question: q, options: [a, b] };
    } else if (promptType === 'four_choice') {
      const cleaned = opts.slice(0, 4).map((x) => x.trim());
      if (cleaned.some((x) => !x)) {
        setError('四选一题型需要完整填写 4 个选项');
        return;
      }
      payload = { question: q, options: [cleaned[0], cleaned[1], cleaned[2], cleaned[3]] };
    } else if (promptType === 'slider') {
      payload = {
        question: q,
        min_label: minLabel.trim() || '完全不',
        max_label: maxLabel.trim() || '非常符合',
      };
    } else {
      payload = { question: q, placeholder: placeholder.trim() || '输入一个短词' };
    }

    setSaving(true);
    try {
      await onSave({
        id: editingId === 'new' || !editingId ? undefined : editingId,
        category,
        promptType,
        payload,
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
      className="fixed inset-0 z-50 flex flex-col justify-end sm:items-center sm:justify-center bg-slate-900/55 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg h-[88dvh] sm:h-auto sm:max-h-[85dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-[#BDC6E3] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#CAD4EE] bg-[#F5F8FE] flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-[#2C3345]">
              {editingId ? (editingId === 'new' ? '新建自定义题目' : '编辑自定义题目') : '房间自定义题库'}
            </h3>
            <p className="text-[11px] text-[#64708F]">共 {prompts.length} 道房间专属题</p>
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
            prompts.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#64708F] border border-dashed border-[#CAD4EE] rounded-xl bg-[#F5F8FE]">
                还没有自定义题目，快写几道只有你们俩懂的专属题吧！
              </div>
            ) : (
              <div className="space-y-2">
                {prompts.map((p) => (
                  <div
                    key={p.id}
                    className="p-3 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${SYNC_CATEGORY_META[p.category].bg} ${SYNC_CATEGORY_META[p.category].text} ${SYNC_CATEGORY_META[p.category].border}`}>
                          {SYNC_CATEGORY_META[p.category].label}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-white border border-[#CAD4EE] text-[10px] text-[#545E79]">
                          {SYNC_TYPE_META[p.prompt_type].label}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-[#2C3345]">{(p.payload as any).question}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => startEdit(p)}
                        className="p-1.5 rounded-lg bg-white border border-[#CAD4EE] text-[#545E79]"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm('确定删除这道自定义题吗？')) onDelete(p.id);
                        }}
                        className="p-1.5 rounded-lg bg-white border border-rose-200 text-rose-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <form id="sync-custom-form" onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-[#2C3345] mb-1.5">分类</label>
                <div className="grid grid-cols-2 gap-1.5">
                  {SYNC_CATEGORIES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setCategory(c)}
                      className={`py-1.5 rounded-lg text-xs font-semibold border ${
                        category === c
                          ? 'bg-[#545E79] text-white border-[#545E79]'
                          : 'bg-white text-[#545E79] border-[#CAD4EE]'
                      }`}
                    >
                      {SYNC_CATEGORY_META[c].label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#2C3345] mb-1.5">题型</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {SYNC_PROMPT_TYPES.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setPromptType(t)}
                      className={`py-1.5 rounded-lg text-xs font-semibold border ${
                        promptType === t
                          ? 'bg-[#545E79] text-white border-[#545E79]'
                          : 'bg-white text-[#545E79] border-[#CAD4EE]'
                      }`}
                    >
                      {SYNC_TYPE_META[t].label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#2C3345] mb-1">题干</label>
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="输入题目内容..."
                  className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                />
              </div>

              {(promptType === 'binary' || promptType === 'four_choice') && (
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-[#2C3345]">
                    选项（{promptType === 'binary' ? '2 个' : '4 个'}）
                  </label>
                  {(promptType === 'binary' ? [0, 1] : [0, 1, 2, 3]).map((idx) => (
                    <input
                      key={idx}
                      type="text"
                      value={opts[idx]}
                      onChange={(e) => {
                        const next = [...opts];
                        next[idx] = e.target.value;
                        setOpts(next);
                      }}
                      placeholder={`选项 ${String.fromCharCode(65 + idx)}`}
                      className="w-full px-3 py-1.5 rounded-lg border border-[#CAD4EE] text-base sm:text-xs text-[#2C3345]"
                    />
                  ))}
                </div>
              )}

              {promptType === 'slider' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#545E79] mb-1">左端标签 (0)</label>
                    <input
                      type="text"
                      value={minLabel}
                      onChange={(e) => setMinLabel(e.target.value)}
                      placeholder="例如：完全不想"
                      className="w-full px-3 py-1.5 rounded-lg border border-[#CAD4EE] text-base sm:text-xs text-[#2C3345]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#545E79] mb-1">右端标签 (100)</label>
                    <input
                      type="text"
                      value={maxLabel}
                      onChange={(e) => setMaxLabel(e.target.value)}
                      placeholder="例如：超级想"
                      className="w-full px-3 py-1.5 rounded-lg border border-[#CAD4EE] text-base sm:text-xs text-[#2C3345]"
                    />
                  </div>
                </div>
              )}

              {promptType === 'word' && (
                <div>
                  <label className="block text-[11px] font-semibold text-[#545E79] mb-1">输入框提示语</label>
                  <input
                    type="text"
                    value={placeholder}
                    onChange={(e) => setPlaceholder(e.target.value)}
                    placeholder="输入一个短词"
                    className="w-full px-3 py-1.5 rounded-lg border border-[#CAD4EE] text-base sm:text-xs text-[#2C3345]"
                  />
                </div>
              )}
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
                form="sync-custom-form"
                disabled={saving}
                className="flex-[2] py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold"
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
