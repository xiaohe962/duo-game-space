'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Plus, Store, X } from 'lucide-react';
import { FOOD_CATEGORIES, SHOP_STATUS_LIST, SHOP_STATUS_META } from '@/lib/food/constants';
import { isValidHttpUrl, normalizeDishName, parseTagsInput } from '@/lib/food/filters';
import { CHINA_ALL_KEY, getRegionLabel } from '@/lib/food/regions';
import type { EnrichedDish, FoodCategory, FoodOverseasRegion, ShopStatus } from '@/lib/food/types';
import type { UpsertDishInput } from '@/lib/food/storage';
import { BottomSheetModal } from './BottomSheetModal';
import { RegionMultiPicker } from './RegionMultiPicker';

interface DishFormSheetProps {
  isOpen: boolean;
  editingDish: EnrichedDish | null;
  allDishes: EnrichedDish[];
  overseasRegions: FoodOverseasRegion[];
  knownCities: string[];
  defaultRegionKey: string | null;
  authorName: string;
  onClose: () => void;
  onSave: (input: UpsertDishInput) => Promise<void>;
  onMergeRegionsToExisting: (existingDishId: string, regionKeys: string[]) => Promise<void>;
  onJumpEditExisting: (existingDish: EnrichedDish) => void;
}

export function DishFormSheet({
  isOpen,
  editingDish,
  allDishes,
  overseasRegions,
  knownCities,
  defaultRegionKey,
  authorName,
  onClose,
  onSave,
  onMergeRegionsToExisting,
  onJumpEditExisting,
}: DishFormSheetProps) {
  const [name, setName] = useState('');
  const [regionKeys, setRegionKeys] = useState<string[]>([]);
  const [category, setCategory] = useState<FoodCategory | ''>('');
  const [tagsText, setTagsText] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [guideUrl, setGuideUrl] = useState('');
  const [showOptional, setShowOptional] = useState(false);

  // 可选：顺手同时添加第一家店（默认 eaten）
  const [addFirstShop, setAddFirstShop] = useState(false);
  const [shopName, setShopName] = useState('');
  const [shopStatus, setShopStatus] = useState<ShopStatus>('eaten');
  const [shopRating, setShopRating] = useState('');
  const [shopPrice, setShopPrice] = useState('');
  const [shopCity, setShopCity] = useState('');
  const [shopReview, setShopReview] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSaving(false);
    if (editingDish) {
      setName(editingDish.name);
      setRegionKeys(editingDish.regionKeys);
      setCategory(editingDish.category || '');
      setTagsText((editingDish.tags || []).join('，'));
      setDescription(editingDish.description || '');
      setImageUrl(editingDish.image_url || '');
      setGuideUrl(editingDish.guide_url || '');
      setShowOptional(
        Boolean(
          editingDish.category ||
            editingDish.tags?.length ||
            editingDish.description ||
            editingDish.image_url ||
            editingDish.guide_url
        )
      );
      setAddFirstShop(false);
    } else {
      setName('');
      const initialKey =
        defaultRegionKey && defaultRegionKey !== CHINA_ALL_KEY ? [defaultRegionKey] : [];
      setRegionKeys(initialKey);
      setCategory('');
      setTagsText('');
      setDescription('');
      setImageUrl('');
      setGuideUrl('');
      setShowOptional(false);
      setAddFirstShop(false);
      setShopName('');
      setShopStatus('eaten');
      setShopRating('');
      setShopPrice('');
      setShopCity('');
      setShopReview('');
    }
  }, [isOpen, editingDish, defaultRegionKey]);

  const duplicateDish = useMemo(() => {
    const norm = normalizeDishName(name);
    if (!norm) return null;
    return (
      allDishes.find(
        (d) => d.id !== editingDish?.id && normalizeDishName(d.name) === norm
      ) || null
    );
  }, [name, allDishes, editingDish]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    const cleanName = name.trim();
    if (!cleanName) {
      setError('请填写菜品名称');
      return;
    }
    if (regionKeys.length === 0) {
      setError('请至少选择一个关联地区');
      return;
    }
    if (imageUrl.trim() && !isValidHttpUrl(imageUrl)) {
      setError('图片链接仅支持 http:// 或 https://');
      return;
    }
    if (guideUrl.trim() && !isValidHttpUrl(guideUrl)) {
      setError('攻略链接仅支持 http:// 或 https://');
      return;
    }

    let firstShop: UpsertDishInput['firstShop'] = null;
    if (!editingDish && addFirstShop && shopName.trim()) {
      const rVal = shopRating.trim() === '' ? null : Number(shopRating);
      if (rVal !== null && (!Number.isFinite(rVal) || rVal < 0 || rVal > 10)) {
        setError('店铺评分需在 0 ~ 10 分之间');
        return;
      }
      const pVal = shopPrice.trim() === '' ? null : Number(shopPrice);
      if (pVal !== null && (!Number.isFinite(pVal) || pVal < 0)) {
        setError('人均价格不能为负数');
        return;
      }
      firstShop = {
        name: shopName.trim(),
        status: shopStatus,
        rating: rVal !== null ? Math.round(rVal * 10) / 10 : null,
        avg_price: pVal,
        region_key: regionKeys[0] || null,
        city: shopCity.trim() || null,
        review: shopReview.trim() || null,
      };
    }

    setSaving(true);
    try {
      await onSave({
        expected: editingDish?.updated_at,
        id: editingDish?.id,
        name: cleanName,
        category: (category || null) as FoodCategory | null,
        tags: parseTagsInput(tagsText),
        description: description.trim() || null,
        image_url: imageUrl.trim() || null,
        guide_url: guideUrl.trim() || null,
        regionKeys,
        authorName,
        firstShop,
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickMerge = async () => {
    if (!duplicateDish) return;
    if (regionKeys.length === 0) {
      setError('请先在下方选择要追加的地区');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onMergeRegionsToExisting(duplicateDish.id, regionKeys);
      onClose();
    } catch (err: any) {
      setError(err?.message || '追加地区失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheetModal
      isOpen={isOpen}
      onClose={onClose}
      title={editingDish ? '编辑菜品' : '添加美食'}
      subtitle={editingDish ? '修改菜品信息或关联地区' : '只需填写名称和地区即可快速记录'}
      testId="dish-form-sheet"
      footer={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] text-[#545E79] hover:bg-[#F5F8FE] text-xs font-semibold transition-colors"
          >
            取消
          </button>
          <button
            type="submit"
            form="food-dish-form"
            disabled={saving}
            data-testid="dish-form-submit"
            className="flex-[2] py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold shadow-xs transition-colors"
          >
            {saving ? '保存中...' : editingDish ? '保存修改' : '保存菜品'}
          </button>
        </div>
      }
    >
      <form id="food-dish-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* 必填 1：菜品名称 */}
        <div className="space-y-1.5">
          <label className="block text-xs font-bold text-[#2C3345]">
            菜品名称 <span className="text-rose-500">*</span>
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：顺德鱼生、兰州牛肉面、博多豚骨拉面"
            data-testid="dish-name-input"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#BDC6E3] bg-white text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-2 focus:ring-[#545E79]"
          />

          {/* 重名防重提示 */}
          {duplicateDish && (
            <div
              className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2"
              data-testid="duplicate-dish-alert"
            >
              <p className="font-medium">
                已有同名菜品「{duplicateDish.name}」，是否直接追加地区？
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleQuickMerge}
                  data-testid="duplicate-merge-btn"
                  className="px-2.5 py-1 rounded-lg bg-[#545E79] hover:bg-[#3D465C] text-white text-[11px] font-semibold"
                >
                  一键追加所选地区
                </button>
                <button
                  type="button"
                  onClick={() => onJumpEditExisting(duplicateDish)}
                  className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-800 hover:bg-amber-100 text-[11px] font-semibold"
                >
                  去编辑该菜品
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 必填 2：关联地区多选 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-bold text-[#2C3345]">
              关联地区（可多选） <span className="text-rose-500">*</span>
            </label>
            <span className="text-[11px] text-[#64708F]">已选 {regionKeys.length} 个</span>
          </div>

          {regionKeys.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pb-1">
              {regionKeys.map((k) => (
                <span
                  key={k}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#545E79] text-white text-[11px] font-medium"
                >
                  <span>{getRegionLabel(k, overseasRegions, true)}</span>
                  <button
                    type="button"
                    onClick={() => setRegionKeys(regionKeys.filter((x) => x !== k))}
                    className="hover:text-rose-200"
                    aria-label="移除地区"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <RegionMultiPicker
            overseasRegions={overseasRegions}
            selectedKeys={regionKeys}
            onChange={setRegionKeys}
          />
        </div>

        {/* 可选字段收纳区 */}
        <div className="rounded-xl border border-[#CAD4EE] bg-[#F5F8FE]/50 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowOptional((v) => !v)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-[#545E79]"
          >
            <span>补充详情（品类、标签、图片、攻略链接）</span>
            {showOptional ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {showOptional && (
            <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-[#CAD4EE]/60 bg-white">
              <div>
                <label className="block text-[11px] font-semibold text-[#545E79] mb-1.5">品类</label>
                <div className="flex flex-wrap gap-1.5">
                  {FOOD_CATEGORIES.map((cat) => {
                    const active = category === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setCategory(active ? '' : cat)}
                        className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                          active
                            ? 'bg-[#545E79] text-white border-[#545E79] font-semibold'
                            : 'bg-[#F5F8FE] text-[#545E79] border-[#CAD4EE] hover:border-[#545E79]'
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#545E79] mb-1">
                  风味标签（空格或逗号分隔）
                </label>
                <input
                  type="text"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="例如：鲜甜，脆爽，夜宵"
                  className="w-full px-3 py-2 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#545E79] mb-1">简介</label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  placeholder="风味特点、时令或吃法备注"
                  className="w-full px-3 py-2 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79] resize-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#545E79] mb-1">
                  外链图片 URL（仅支持 http/https）
                </label>
                <input
                  type="url"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3 py-2 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] font-mono focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#545E79] mb-1">
                  通用攻略链接（仅支持 http/https）
                </label>
                <input
                  type="url"
                  value={guideUrl}
                  onChange={(e) => setGuideUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3 py-2 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] font-mono focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                />
              </div>
            </div>
          )}
        </div>

        {/* 新建时顺手一键同时添加第一家店（不强制） */}
        {!editingDish && (
          <div className="rounded-xl border border-[#CAD4EE] bg-[#F5F8FE]/50 overflow-hidden">
            <button
              type="button"
              onClick={() => setAddFirstShop((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-[#545E79]"
            >
              <span className="inline-flex items-center gap-1.5">
                <Store className="w-3.5 h-3.5" />
                顺手添加第一家店铺（可选）
              </span>
              {addFirstShop ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
            </button>

            {addFirstShop && (
              <div className="px-3.5 pb-3.5 pt-2 space-y-2.5 border-t border-[#CAD4EE]/60 bg-white">
                <input
                  type="text"
                  value={shopName}
                  onChange={(e) => setShopName(e.target.value)}
                  placeholder="店铺名称"
                  className="w-full px-3 py-2 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                />

                <div className="flex items-center gap-1.5">
                  {SHOP_STATUS_LIST.map((st) => {
                    const meta = SHOP_STATUS_META[st];
                    const active = shopStatus === st;
                    return (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setShopStatus(st)}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                          active
                            ? `${meta.bg} ${meta.text} ${meta.border}`
                            : 'bg-white text-[#64708F] border-[#CAD4EE]'
                        }`}
                      >
                        {meta.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.1}
                    value={shopRating}
                    onChange={(e) => setShopRating(e.target.value)}
                    placeholder="评分 0-10"
                    className="px-2.5 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                  />
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={shopPrice}
                    onChange={(e) => setShopPrice(e.target.value)}
                    placeholder="人均 ¥"
                    className="px-2.5 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                  />
                  <input
                    type="text"
                    value={shopCity}
                    onChange={(e) => setShopCity(e.target.value)}
                    list="food-known-cities-dishform"
                    placeholder="城市/商圈"
                    className="px-2.5 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                  />
                  <datalist id="food-known-cities-dishform">
                    {knownCities.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>

                <input
                  type="text"
                  value={shopReview}
                  onChange={(e) => setShopReview(e.target.value)}
                  placeholder="一句话短评（可选）"
                  className="w-full px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                />
              </div>
            )}
          </div>
        )}
      </form>
    </BottomSheetModal>
  );
}
