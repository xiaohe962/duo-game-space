'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Dices, MapPin, RefreshCw, Sparkles, Star } from 'lucide-react';
import { FOOD_CATEGORIES, SHOP_STATUS_LIST, SHOP_STATUS_META } from '@/lib/food/constants';
import {
  buildRandomPool,
  formatPrice,
  formatRating,
  type RandomPickCandidate,
} from '@/lib/food/filters';
import { getRegionLabel } from '@/lib/food/regions';
import type {
  EnrichedDish,
  FoodCategory,
  FoodOverseasRegion,
  FoodStatusFilter,
} from '@/lib/food/types';
import { BottomSheetModal } from './BottomSheetModal';
import { DishThumb } from './CategoryIcon';

interface RandomPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  allDishes: EnrichedDish[];
  overseasRegions: FoodOverseasRegion[];
  currentRegionKey: string | null;
  onViewDishDetail: (dishId: string) => void;
}

export function RandomPickerModal({
  isOpen,
  onClose,
  allDishes,
  overseasRegions,
  currentRegionKey,
  onViewDishDetail,
}: RandomPickerModalProps) {
  const [mode, setMode] = useState<'dish' | 'shop'>('dish');
  const [useCurrentRegion, setUseCurrentRegion] = useState(Boolean(currentRegionKey));
  const [statusFilter, setStatusFilter] = useState<FoodStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<FoodCategory | 'all'>('all');
  const [excludeAvoid, setExcludeAvoid] = useState(true);
  const [includeNoShop, setIncludeNoShop] = useState(true);

  const [rolling, setRolling] = useState(false);
  const [currentPick, setCurrentPick] = useState<RandomPickCandidate | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (isOpen) {
      setUseCurrentRegion(Boolean(currentRegionKey));
      setCurrentPick(null);
      setRolling(false);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, [isOpen, currentRegionKey]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const pool = useMemo(
    () =>
      buildRandomPool({
        enriched: allDishes,
        mode,
        regionKey: useCurrentRegion ? currentRegionKey : null,
        status: statusFilter,
        category: categoryFilter,
        excludeAvoid,
        includeNoShopDishes: includeNoShop,
      }),
    [allDishes, mode, useCurrentRegion, currentRegionKey, statusFilter, categoryFilter, excludeAvoid, includeNoShop]
  );

  const handleDraw = () => {
    if (pool.length === 0 || rolling) return;
    if (timerRef.current) clearInterval(timerRef.current);
    setRolling(true);

    let tick = 0;
    const totalTicks = pool.length === 1 ? 3 : 12;
    timerRef.current = setInterval(() => {
      tick++;
      const idx = Math.floor(Math.random() * pool.length);
      setCurrentPick(pool[idx]);
      if (tick >= totalTicks) {
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = null;
        const finalIdx = Math.floor(Math.random() * pool.length);
        setCurrentPick(pool[finalIdx]);
        setRolling(false);
      }
    }, 65);
  };

  return (
    <BottomSheetModal
      isOpen={isOpen}
      onClose={onClose}
      title="今天吃啥"
      subtitle={`当前候选池：${pool.length} ${mode === 'dish' ? '道菜品' : '家店铺'}`}
      testId="random-picker-modal"
      footer={
        <div className="flex items-center gap-2">
          {currentPick && !rolling ? (
            <>
              <button
                type="button"
                onClick={handleDraw}
                disabled={pool.length === 0}
                className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] bg-white hover:bg-[#F5F8FE] text-[#545E79] text-xs font-bold inline-flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                再抽一次
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onViewDishDetail(currentPick.dish.id);
                }}
                data-testid="picker-view-detail-btn"
                className="flex-1 py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold"
              >
                查看详情
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleDraw}
              disabled={pool.length === 0 || rolling}
              data-testid="picker-draw-btn"
              className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs"
            >
              <Dices className={`w-4 h-4 ${rolling ? 'animate-spin' : ''}`} />
              {rolling ? '抽签中...' : pool.length === 0 ? '候选池为空' : '开始抽签'}
            </button>
          )}
        </div>
      }
    >
      {/* 模式切换 */}
      <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#EEF3FD] border border-[#CAD4EE]">
        <button
          type="button"
          onClick={() => {
            setMode('dish');
            setCurrentPick(null);
          }}
          data-picker-mode="dish"
          className={`py-2 rounded-lg text-xs font-bold transition-all ${
            mode === 'dish' ? 'bg-white text-[#2C3345] shadow-2xs' : 'text-[#64708F]'
          }`}
        >
          抽菜品
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('shop');
            setCurrentPick(null);
          }}
          data-picker-mode="shop"
          className={`py-2 rounded-lg text-xs font-bold transition-all ${
            mode === 'shop' ? 'bg-white text-[#2C3345] shadow-2xs' : 'text-[#64708F]'
          }`}
        >
          抽店铺
        </button>
      </div>

      {/* 结果展示卡片 */}
      <div
        className={`rounded-2xl border p-4 min-h-[124px] flex items-center justify-center transition-all ${
          currentPick
            ? rolling
              ? 'bg-[#EEF3FD] border-[#545E79] scale-[0.99]'
              : 'bg-white border-[#545E79] shadow-md'
            : 'bg-[#F5F8FE] border-dashed border-[#CAD4EE]'
        }`}
        data-testid="picker-result-card"
      >
        {!currentPick ? (
          <div className="text-center space-y-1.5 text-[#64708F]">
            <Sparkles className="w-6 h-6 mx-auto text-[#9BA8C8]" />
            <p className="text-xs font-medium">
              {pool.length > 0 ? '点下方按钮，交给命运决定这顿吃什么' : '调整筛选项以扩大候选池'}
            </p>
          </div>
        ) : (
          <div className="w-full flex items-center gap-3">
            <DishThumb
              imageUrl={currentPick.dish.image_url}
              category={currentPick.dish.category}
              alt={currentPick.dish.name}
              className="w-16 h-16 rounded-xl"
            />
            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#545E79] text-white">
                  {rolling ? '抽取中' : '就决定是它'}
                </span>
                {currentPick.dish.category && (
                  <span className="text-[10px] text-[#64708F]">{currentPick.dish.category}</span>
                )}
              </div>
              <h3 className="text-base font-extrabold text-[#2C3345] truncate">
                {currentPick.mode === 'shop' && currentPick.shop
                  ? currentPick.shop.name
                  : currentPick.dish.name}
              </h3>
              {currentPick.mode === 'shop' && currentPick.shop ? (
                <div className="flex items-center gap-2 text-xs text-[#545E79] flex-wrap">
                  <span>菜品：{currentPick.dish.name}</span>
                  {currentPick.shop.city && <span>{currentPick.shop.city}</span>}
                  {currentPick.shop.rating !== null && (
                    <span className="inline-flex items-center gap-0.5 font-mono font-bold text-amber-700">
                      <Star className="w-3 h-3 fill-amber-400 text-amber-500" />
                      {formatRating(currentPick.shop.rating)}
                    </span>
                  )}
                  {currentPick.shop.avg_price !== null && (
                    <span className="font-mono">{formatPrice(currentPick.shop.avg_price)}</span>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-xs text-[#64708F] flex-wrap">
                  {currentPick.dish.regionKeys.map((k) => (
                    <span key={k} className="inline-flex items-center gap-0.5">
                      <MapPin className="w-3 h-3" />
                      {getRegionLabel(k, overseasRegions, true)}
                    </span>
                  ))}
                  {currentPick.dish.shops.length > 0 && (
                    <span className="text-[#9BA8C8]">· {currentPick.dish.shops.length} 家店</span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 抽签条件 */}
      <div className="space-y-3 pt-1">
        <div className="flex flex-wrap gap-2">
          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] text-xs font-medium text-[#2C3345] cursor-pointer">
            <input
              type="checkbox"
              checked={excludeAvoid}
              onChange={(e) => setExcludeAvoid(e.target.checked)}
              className="accent-[#545E79]"
            />
            <span>排除避雷</span>
          </label>

          {mode === 'dish' && (
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] text-xs font-medium text-[#2C3345] cursor-pointer">
              <input
                type="checkbox"
                checked={includeNoShop}
                onChange={(e) => setIncludeNoShop(e.target.checked)}
                className="accent-[#545E79]"
              />
              <span>包含 0 店菜品</span>
            </label>
          )}

          {currentRegionKey && (
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] text-xs font-medium text-[#2C3345] cursor-pointer">
              <input
                type="checkbox"
                checked={useCurrentRegion}
                onChange={(e) => setUseCurrentRegion(e.target.checked)}
                className="accent-[#545E79]"
              />
              <span>仅限当前地区（{getRegionLabel(currentRegionKey, overseasRegions, true)}）</span>
            </label>
          )}
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] font-semibold text-[#64708F]">状态范围</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-2.5 py-1 rounded-full text-xs border ${
                statusFilter === 'all'
                  ? 'bg-[#545E79] text-white border-[#545E79] font-semibold'
                  : 'bg-white text-[#545E79] border-[#CAD4EE]'
              }`}
            >
              全部
            </button>
            {SHOP_STATUS_LIST.map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded-full text-xs border ${
                  statusFilter === st
                    ? 'bg-[#545E79] text-white border-[#545E79] font-semibold'
                    : 'bg-white text-[#545E79] border-[#CAD4EE]'
                }`}
              >
                {SHOP_STATUS_META[st].label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] font-semibold text-[#64708F]">品类范围</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`px-2.5 py-1 rounded-full text-xs border ${
                categoryFilter === 'all'
                  ? 'bg-[#545E79] text-white border-[#545E79] font-semibold'
                  : 'bg-white text-[#545E79] border-[#CAD4EE]'
              }`}
            >
              全部
            </button>
            {FOOD_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-2.5 py-1 rounded-full text-xs border ${
                  categoryFilter === cat
                    ? 'bg-[#545E79] text-white border-[#545E79] font-semibold'
                    : 'bg-white text-[#545E79] border-[#CAD4EE]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>
      </div>
    </BottomSheetModal>
  );
}
