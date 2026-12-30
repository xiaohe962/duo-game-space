'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Sparkles, X } from 'lucide-react';
import { isAIConfigured } from '@/lib/ai/guessAI';
import { generateSyncPromptsByTopic, type GeneratedSyncPrompt } from '@/lib/ai/syncMatchAI';
import type { SyncCategory, SyncPromptType } from '@/lib/syncMatch/types';

interface AITopicModalProps {
  isOpen: boolean;
  pairCode: string;
  queueCount: number;
  categories: SyncCategory[];
  promptTypes: SyncPromptType[];
  onClose: () => void;
  onOpenAISettings: () => void;
  onEnqueue: (items: GeneratedSyncPrompt[], saveToCustom: boolean) => Promise<void>;
}

export function AITopicModal({
  isOpen,
  pairCode,
  queueCount,
  categories,
  promptTypes,
  onClose,
  onOpenAISettings,
  onEnqueue,
}: AITopicModalProps) {
  const [topic, setTopic] = useState('');
  const [saveToCustom, setSaveToCustom] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pending = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setLoading(false);
    setSaving(false);
    setError(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [isOpen, pairCode]);

  const close = () => {
    if (saving) return;
    pending.current?.abort();
    onClose();
  };

  if (!isOpen) return null;

  const aiReady = isAIConfigured(pairCode || undefined);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending.current) return;
    if (!aiReady) {
      onOpenAISettings();
      return;
    }
    if (queueCount + 6 > 60) {
      setError('待答题最多 60 道，请先答几道再生成新题');
      return;
    }
    if (!categories.length || !promptTypes.length) {
      setError('请先选择至少一个分类和一种题型');
      return;
    }
    if (!topic.trim()) {
      setError('请输入主题词（如：周末旅行、考研复习、奶茶甜品）');
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError(null);
    try {
      const items = await generateSyncPromptsByTopic({
        topic: topic.trim(),
        categories,
        promptTypes,
        count: 6,
        pairCode: pairCode || undefined,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setSaving(true);
      await onEnqueue(items, saveToCustom);
      if (controller.signal.aborted) return;
      setTopic('');
      onClose();
    } catch (err: any) {
      if (!controller.signal.aborted) setError(err?.message || 'AI 生成失败，请重试');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(false);
        setSaving(false);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/55 backdrop-blur-xs"
      onClick={close}
    >
      <div
        className="w-full max-w-sm bg-white rounded-2xl border border-[#BDC6E3] shadow-2xl p-5 space-y-3.5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-[#545E79]" />
            <h3 className="text-sm font-bold text-[#2C3345]">AI 按主题出题</h3>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={saving}
            aria-label={loading && !saving ? '取消生成并关闭' : '关闭'}
            className="p-1 rounded-lg hover:bg-[#F5F8FE] text-[#64708F]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-[#64708F] leading-relaxed">
          输入一个主题，AI 将按当前筛选的分类与题型生成 6 道默契问答并优先排入队列。
        </p>

        {!aiReady && (
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
            <span>尚未配置 API Key</span>
            <button
              type="button"
              onClick={onOpenAISettings}
              className="px-2.5 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-bold"
            >
              去配置
            </button>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleGenerate} className="space-y-3">
          <input
            type="text"
            value={topic}
            maxLength={120}
            disabled={loading}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="例如：周末旅行、奶茶甜品、考研复习"
            className="w-full px-3.5 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-2 focus:ring-[#545E79]"
          />

          <label className="flex items-center gap-2 text-xs text-[#545E79] cursor-pointer">
            <input
              type="checkbox"
              checked={saveToCustom}
              disabled={loading}
              onChange={(e) => setSaveToCustom(e.target.checked)}
              className="accent-[#545E79]"
            />
            <span>同时保存到房间自定义题库</span>
          </label>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {saving ? '正在加入队列…' : loading ? '正在生成题目，关闭可取消' : '生成并加入本局'}
          </button>
        </form>
      </div>
    </div>
  );
}
