'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { AlertCircle } from 'lucide-react';
import { SHOP_STATUS_LIST, SHOP_STATUS_META } from '@/lib/food/constants';
import { isValidHttpUrl } from '@/lib/food/filters';
import { findRegionOptions, getRegionLabel } from '@/lib/food/regions';
import type { EnrichedDish, FoodOverseasRegion, FoodShop, ShopStatus } from '@/lib/food/types';
import type { UpsertShopInput } from '@/lib/food/storage';
import { BottomSheetModal } from './BottomSheetModal';

interface ShopFormSheetProps {
  isOpen: boolean;
  dish: EnrichedDish | null;
  editingShop: FoodShop | null;
  overseasRegions: FoodOverseasRegion[];
  knownCities: string[];
  authorName: string;
  onClose: () => void;
  onSave: (input: UpsertShopInput) => Promise<void>;
}

export function ShopFormSheet({
  isOpen,
  dish,
  editingShop,
  overseasRegions,
  knownCities,
  authorName,
  onClose,
  onSave,
}: ShopFormSheetProps) {
  const [name, setName] = useState('');
  const [status, setStatus] = useState<ShopStatus>('eaten');
  const [rating, setRating] = useState('');
  const [avgPrice, setAvgPrice] = useState('');
  const [regionKey, setRegionKey] = useState('');
  const [city, setCity] = useState('');
  const [mustOrder, setMustOrder] = useState('');
  const [avoidNote, setAvoidNote] = useState('');
  const [review, setReview] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [visitedAt, setVisitedAt] = useState('');
  const [source, setSource] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const regionOptions = useMemo(() => findRegionOptions(overseasRegions), [overseasRegions]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSaving(false);
    if (editingShop) {
      setName(editingShop.name);
      setStatus(editingShop.status);
      setRating(editingShop.rating !== null && editingShop.rating !== undefined ? String(editingShop.rating) : '');
      setAvgPrice(editingShop.avg_price !== null && editingShop.avg_price !== undefined ? String(editingShop.avg_price) : '');
      setRegionKey(editingShop.region_key || '');
      setCity(editingShop.city || '');
      setMustOrder(editingShop.must_order || '');
      setAvoidNote(editingShop.avoid_note || '');
      setReview(editingShop.review || '');
      setLinkUrl(editingShop.link_url || '');
      setVisitedAt(editingShop.visited_at || '');
      setSource(editingShop.source || '');
    } else {
      setName('');
      // 新建店铺默认状态：已吃过 (eaten)
      setStatus('eaten');
      setRating('');
      setAvgPrice('');
      setRegionKey(dish?.regionKeys[0] || '');
      setCity('');
      setMustOrder('');
      setAvoidNote('');
      setReview('');
      setLinkUrl('');
      setVisitedAt('');
      setSource('');
    }
  }, [isOpen, editingShop, dish]);

  const citySuggestions = useMemo(() => {
    const kw = city.trim().toLowerCase();
    if (!kw) return knownCities.slice(0, 8);
    return knownCities.filter((c) => c.toLowerCase().includes(kw) && c !== city.trim()).slice(0, 8);
  }, [city, knownCities]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!dish) return;
    setError(null);

    if (!name.trim()) {
      setError('请填写店铺名称');
      return;
    }
    const rVal = rating.trim() === '' ? null : Number(rating);
    if (rVal !== null && (!Number.isFinite(rVal) || rVal < 0 || rVal > 10)) {
      setError('评分需在 0 ~ 10 分之间（支持一位小数，如 8.5）');
      return;
    }
    const pVal = avgPrice.trim() === '' ? null : Number(avgPrice);
    if (pVal !== null && (!Number.isFinite(pVal) || pVal < 0)) {
      setError('人均价格不能为负数');
      return;
    }
    if (linkUrl.trim() && !isValidHttpUrl(linkUrl)) {
      setError('店铺外链仅支持 http:// 或 https://');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        expected: editingShop?.updated_at,
        id: editingShop?.id,
        dish_id: dish.id,
        name: name.trim(),
        status,
        rating: rVal !== null ? Math.round(rVal * 10) / 10 : null,
        avg_price: pVal,
        region_key: regionKey || null,
        city: city.trim() || null,
        must_order: mustOrder.trim() || null,
        avoid_note: avoidNote.trim() || null,
        review: review.trim() || null,
        link_url: linkUrl.trim() || null,
        visited_at: visitedAt.trim() || null,
        source: source.trim() || null,
        authorName,
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheetModal
      isOpen={isOpen}
      onClose={onClose}
      title={editingShop ? '编辑店铺' : '添加店铺'}
      subtitle={dish ? `关联菜品：${dish.name}` : undefined}
      testId="shop-form-sheet"
      footer={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] text-[#545E79] hover:bg-[#F5F8FE] text-xs font-semibold"
          >
            取消
          </button>
          <button
            type="submit"
            form="food-shop-form"
            disabled={saving}
            data-testid="shop-form-submit"
            className="flex-[2] py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold shadow-xs"
          >
            {saving ? '保存中...' : editingShop ? '保存修改' : '添加店铺'}
          </button>
        </div>
      }
    >
      <form id="food-shop-form" onSubmit={handleSubmit} className="space-y-3.5">
        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div>
          <label className="block text-xs font-bold text-[#2C3345] mb-1">
            店名 <span className="text-rose-500">*</span>
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：猪肉婆私房菜（容桂总店）"
            data-testid="shop-name-input"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-2 focus:ring-[#545E79]"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-[#2C3345] mb-1.5">体验状态</label>
          <div className="grid grid-cols-3 gap-2">
            {SHOP_STATUS_LIST.map((st) => {
              const meta = SHOP_STATUS_META[st];
              const active = status === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatus(st)}
                  data-shop-status-opt={st}
                  className={`py-2 rounded-xl text-xs font-semibold border transition-all ${
                    active
                      ? `${meta.bg} ${meta.text} ${meta.border} ring-1 ring-current`
                      : 'bg-white text-[#64708F] border-[#CAD4EE] hover:bg-[#F5F8FE]'
                  }`}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#545E79] mb-1">评分（0~10）</label>
            <input
              type="number"
              min={0}
              max={10}
              step={0.1}
              value={rating}
              onChange={(e) => setRating(e.target.value)}
              placeholder="如 8.5"
              className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#545E79] mb-1">人均（元）</label>
            <input
              type="number"
              min={0}
              step={1}
              value={avgPrice}
              onChange={(e) => setAvgPrice(e.target.value)}
              placeholder="如 120"
              className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#545E79] mb-1">所属地区（可选）</label>
            <select
              value={regionKey}
              onChange={(e) => setRegionKey(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] bg-white text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
            >
              <option value="">不限</option>
              {dish && dish.regionKeys.length > 0 && (
                <optgroup label="当前菜品关联地区">
                  {dish.regionKeys.map((k) => (
                    <option key={k} value={k}>
                      {getRegionLabel(k, overseasRegions, false)}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="国内省份">
                {regionOptions.china.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.fullName}
                  </option>
                ))}
              </optgroup>
              <optgroup label="海外大区">
                {regionOptions.overseas.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.fullName}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#545E79] mb-1">城市 / 商圈</label>
            <input
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              list="food-shop-city-list"
              placeholder="如 顺德容桂"
              className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
            />
            <datalist id="food-shop-city-list">
              {knownCities.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
        </div>

        {citySuggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] text-[#9BA8C8]">历史城市：</span>
            {citySuggestions.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCity(c)}
                className="px-2 py-0.5 rounded-full bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#545E79] text-[10px] font-medium border border-[#CAD4EE]"
              >
                {c}
              </button>
            ))}
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-[#545E79] mb-1">必点菜</label>
          <input
            type="text"
            value={mustOrder}
            onChange={(e) => setMustOrder(e.target.value)}
            placeholder="例如：招牌鱼生、烧鹅、双皮奶"
            className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
          />
        </div>

        {status === 'avoid' && (
          <div>
            <label className="block text-xs font-semibold text-rose-700 mb-1">避雷备注</label>
            <textarea
              value={avoidNote}
              onChange={(e) => setAvoidNote(e.target.value)}
              rows={2}
              placeholder="踩雷原因（例如：排队久、偏咸、性价比低）"
              className="w-full px-3 py-2 rounded-xl border border-rose-200 bg-rose-50/40 text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-rose-400 resize-none"
            />
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-[#545E79] mb-1">共同短评 / 总结</label>
          <textarea
            value={review}
            onChange={(e) => setReview(e.target.value)}
            rows={2}
            placeholder="记下你们对这家店的共同印象..."
            className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79] resize-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#545E79] mb-1">品尝/记录日期</label>
            <input
              type="date"
              value={visitedAt}
              onChange={(e) => setVisitedAt(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#545E79] mb-1">信息来源</label>
            <input
              type="text"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="小红书 / 朋友推荐"
              className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#545E79] mb-1">
            店铺外链（仅支持 http/https）
          </label>
          <input
            type="url"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://..."
            className="w-full px-3 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] font-mono focus:outline-none focus:ring-1 focus:ring-[#545E79]"
          />
        </div>
      </form>
    </BottomSheetModal>
  );
}
