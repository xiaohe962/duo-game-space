'use client';

import React, { useState } from 'react';
import { ChevronDown, ChevronUp, MapPin, Star } from 'lucide-react';
import { CATEGORY_META } from '@/lib/food/constants';
import { formatPrice, formatRating, formatStatusSummary } from '@/lib/food/filters';
import { getRegionLabel } from '@/lib/food/regions';
import type { EnrichedDish, FoodOverseasRegion, FoodShop, ShopStatus } from '@/lib/food/types';
import { DishThumb } from './CategoryIcon';
import { StatusBubbleMenu } from './StatusBubbleMenu';

interface DishCardProps {
  dish: EnrichedDish;
  overseasRegions: FoodOverseasRegion[];
  statusFilterActive: boolean;
  onOpenDetail: (dishId: string) => void;
  onQuickChangeShopStatus: (shop: FoodShop, nextStatus: ShopStatus) => void;
}

export function DishCard({
  dish,
  overseasRegions,
  statusFilterActive,
  onOpenDetail,
  onQuickChangeShopStatus,
}: DishCardProps) {
  const [expanded, setExpanded] = useState(false);

  const catMeta = dish.category ? CATEGORY_META[dish.category] : null;
  const shopCount = dish.shops.length;
  const listToShow = dish.filteredShops;
  const visibleShops = expanded || statusFilterActive ? listToShow : listToShow.slice(0, 3);
  const hiddenCount = !expanded && !statusFilterActive ? Math.max(0, listToShow.length - 3) : 0;

  const statusSummaryText = formatStatusSummary(dish.statusCounts, shopCount);
  const recentActor = dish.updated_by_name || dish.created_by_name || '双人记录';
  const regionLabels = dish.regionKeys.map((k) => getRegionLabel(k, overseasRegions, true)).filter(Boolean);

  return (
    <article
      className="bg-white rounded-2xl border border-[#CAD4EE] hover:border-[#545E79]/60 shadow-[0_1px_4px_rgba(44,51,69,0.05)] overflow-visible transition-colors"
      data-testid={`dish-card-${dish.id}`}
      data-dish-name={dish.name}
    >
      {/* 上半部：缩略图 + 菜品核心信息 */}
      <button
        type="button"
        onClick={() => onOpenDetail(dish.id)}
        className="w-full text-left p-3 flex items-start gap-3"
      >
        <DishThumb
          imageUrl={dish.image_url}
          category={dish.category}
          alt={dish.name}
          className="w-16 h-16 rounded-xl"
          iconClassName="w-6 h-6"
        />

        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#2C3345] leading-snug truncate">
              {dish.name}
            </h3>
            {dish.maxRating !== null && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200/80 text-[11px] font-bold font-mono shrink-0">
                <Star className="w-3 h-3 fill-amber-400 text-amber-500" />
                {formatRating(dish.maxRating)}
              </span>
            )}
          </div>

          {/* 品类 + 地区标签 */}
          <div className="flex flex-wrap items-center gap-1">
            {catMeta && (
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-semibold border ${catMeta.bg} ${catMeta.text} ${catMeta.border}`}
              >
                {catMeta.label}
              </span>
            )}
            {regionLabels.map((label, i) => (
              <span
                key={`${dish.regionKeys[i]}-${i}`}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[#EEF3FD] text-[#545E79] border border-[#CAD4EE]/80"
              >
                <MapPin className="w-2.5 h-2.5" />
                {label}
              </span>
            ))}
          </div>

          {/* 状态汇总小签 */}
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span
              className={`font-medium ${
                shopCount === 0 ? 'text-[#9BA8C8]' : 'text-[#545E79]'
              }`}
            >
              {statusSummaryText}
            </span>
            {dish.minPrice !== null && (
              <span className="text-[#64708F] font-mono text-[11px]">
                低至 {formatPrice(dish.minPrice)}
              </span>
            )}
          </div>
        </div>
      </button>

      {/* 内嵌店铺列表 */}
      {visibleShops.length > 0 && (
        <div className="px-3 pb-2 space-y-1.5 border-t border-[#EEF3FD] pt-2">
          {visibleShops.map((shop) => (
            <div
              key={shop.id}
              onClick={() => onOpenDetail(dish.id)}
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[#F5F8FE] hover:bg-[#EEF3FD] transition-colors cursor-pointer"
              data-testid={`dish-shop-row-${shop.id}`}
            >
              <div className="min-w-0 flex-1 flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-semibold text-[#2C3345] truncate max-w-[140px]">
                  {shop.name}
                </span>
                {shop.city && (
                  <span className="text-[10px] text-[#64708F] bg-white px-1.5 py-0.5 rounded border border-[#CAD4EE]/60">
                    {shop.city}
                  </span>
                )}
                {shop.rating !== null && (
                  <span className="text-[10px] font-mono font-bold text-amber-700">
                    {formatRating(shop.rating)}分
                  </span>
                )}
                {shop.avg_price !== null && (
                  <span className="text-[10px] font-mono text-[#64708F]">
                    {formatPrice(shop.avg_price)}
                  </span>
                )}
              </div>

              <StatusBubbleMenu
                status={shop.status}
                shopId={shop.id}
                onChange={(nextStatus) => onQuickChangeShopStatus(shop, nextStatus)}
              />
            </div>
          ))}

          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(true);
              }}
              className="w-full py-1 rounded-lg text-[11px] font-semibold text-[#545E79] hover:bg-[#EEF3FD] flex items-center justify-center gap-1 transition-colors"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              展开全部 {listToShow.length} 家
            </button>
          )}

          {expanded && listToShow.length > 3 && !statusFilterActive && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(false);
              }}
              className="w-full py-1 rounded-lg text-[11px] font-medium text-[#64708F] hover:bg-[#EEF3FD] flex items-center justify-center gap-1 transition-colors"
            >
              <ChevronUp className="w-3.5 h-3.5" />
              收起店铺
            </button>
          )}
        </div>
      )}

      {/* 底部轻量留痕行 */}
      <div className="px-3 py-1.5 border-t border-[#F1F5FB] flex items-center justify-between text-[10px] text-[#9BA8C8]">
        <span className="truncate">最近由 {recentActor} 更新</span>
        <span className="font-mono shrink-0">{(dish.latestActivityAt || '').slice(0, 10)}</span>
      </div>
    </article>
  );
}
