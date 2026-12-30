'use client';

import React, { useState } from 'react';
import {
  Calendar,
  ExternalLink,
  MapPin,
  Pencil,
  Plus,
  Star,
  Store,
  Trash2,
} from 'lucide-react';
import { CATEGORY_META } from '@/lib/food/constants';
import {
  formatPrice,
  formatRating,
  formatStatusSummary,
  isValidHttpUrl,
} from '@/lib/food/filters';
import { getRegionLabel } from '@/lib/food/regions';
import type { EnrichedDish, FoodOverseasRegion, FoodShop, ShopStatus } from '@/lib/food/types';
import { BottomSheetModal } from './BottomSheetModal';
import { DishThumb } from './CategoryIcon';
import { ConfirmDialog } from './ConfirmDialog';
import { StatusBubbleMenu } from './StatusBubbleMenu';

interface DishDetailSheetProps {
  dish: EnrichedDish | null;
  overseasRegions: FoodOverseasRegion[];
  onClose: () => void;
  onEditDish: (dish: EnrichedDish) => void;
  onDeleteDish: (dishId: string, expected: string) => Promise<void>;
  onAddShop: (dish: EnrichedDish) => void;
  onEditShop: (dish: EnrichedDish, shop: FoodShop) => void;
  onDeleteShop: (shop: FoodShop) => Promise<void>;
  onChangeShopStatus: (shop: FoodShop, nextStatus: ShopStatus) => void;
}

export function DishDetailSheet({
  dish,
  overseasRegions,
  onClose,
  onEditDish,
  onDeleteDish,
  onAddShop,
  onEditShop,
  onDeleteShop,
  onChangeShopStatus,
}: DishDetailSheetProps) {
  const [deleteVersion, setDeleteVersion] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deletingShop, setDeletingShop] = useState<FoodShop | null>(null);
  const [busy, setBusy] = useState(false);

  if (!dish) return null;

  const catMeta = dish.category ? CATEGORY_META[dish.category] : null;
  const safeGuideUrl = isValidHttpUrl(dish.guide_url) ? dish.guide_url!.trim() : null;

  const handleConfirmDeleteDish = async () => {
    if (!deleteVersion || busy) return;
    setDeleteError('');
    setBusy(true);
    try {
      await onDeleteDish(dish.id, deleteVersion);
      setDeleteVersion(null);
      onClose();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '删除失败，请稍后重试');
      setDeleteVersion(null);
      setDeletingShop(null);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDeleteShop = async () => {
    if (!deletingShop) return;
    setDeleteError('');
    setBusy(true);
    try {
      await onDeleteShop(deletingShop);
      setDeletingShop(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '删除失败，请稍后重试');
      setDeleteVersion(null);
      setDeletingShop(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <BottomSheetModal
        isOpen={Boolean(dish)}
        onClose={onClose}
        title={dish.name}
        subtitle={formatStatusSummary(dish.statusCounts, dish.shops.length)}
        testId="dish-detail-sheet"
        headerRight={
          <>
            <button
              type="button"
              onClick={() => onEditDish(dish)}
              className="px-2.5 py-1.5 rounded-full bg-white hover:bg-[#EEF3FD] border border-[#CAD4EE] text-[#545E79] text-xs font-semibold inline-flex items-center gap-1"
            >
              <Pencil className="w-3.5 h-3.5" />
              编辑
            </button>
            <button
              type="button"
              onClick={() => setDeleteVersion(dish.updated_at)}
              data-testid="dish-delete-trigger"
              className="w-8 h-8 rounded-full bg-white hover:bg-rose-50 border border-[#CAD4EE] hover:border-rose-200 text-rose-500 flex items-center justify-center"
              title="删除菜品"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </>
        }
        footer={
          <button
            type="button"
            onClick={() => onAddShop(dish)}
            data-testid="detail-add-shop-btn"
            className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition-colors"
          >
            <Plus className="w-4 h-4" />
            添加推荐店铺
          </button>
        }
      >
        {/* 菜品封面与元信息 */}
        <div className="flex items-start gap-3">
          <DishThumb
            imageUrl={dish.image_url}
            category={dish.category}
            alt={dish.name}
            className="w-20 h-20 rounded-2xl"
            iconClassName="w-8 h-8"
          />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {catMeta && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${catMeta.bg} ${catMeta.text} ${catMeta.border}`}
                >
                  {catMeta.label}
                </span>
              )}
              {dish.regionKeys.map((k) => (
                <span
                  key={k}
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#EEF3FD] text-[#545E79] border border-[#CAD4EE]"
                >
                  <MapPin className="w-3 h-3" />
                  {getRegionLabel(k, overseasRegions, false)}
                </span>
              ))}
            </div>

            {dish.tags?.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {dish.tags.map((t) => (
                  <span
                    key={t}
                    className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-medium"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}

            {safeGuideUrl && (
              <a
                href={safeGuideUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#545E79] hover:text-[#2C3345] underline underline-offset-2"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                查看攻略链接
              </a>
            )}
          </div>
        </div>

        {dish.description && (
          <div className="p-3 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE]/70 text-xs text-[#3D465C] leading-relaxed">
            {dish.description}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#9BA8C8] px-0.5">
          <span>由 {dish.created_by_name || '双人'} 添加 · {(dish.created_at || '').slice(0, 10)}</span>
          <span>最近由 {dish.updated_by_name || '双人'} 更新 · {(dish.updated_at || '').slice(0, 10)}</span>
        </div>

        {/* 店铺列表 */}
        <div className="space-y-2.5 pt-2 border-t border-[#CAD4EE]/60">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-[#2C3345] flex items-center gap-1.5">
              <Store className="w-3.5 h-3.5 text-[#545E79]" />
              店铺记录（{dish.shops.length}）
            </h3>
          </div>

          {dish.shops.length === 0 ? (
            <div className="py-6 text-center rounded-xl border border-dashed border-[#CAD4EE] bg-[#F5F8FE]/60">
              <p className="text-xs text-[#64708F]">这道菜还没有关联店铺</p>
              <button
                type="button"
                onClick={() => onAddShop(dish)}
                className="mt-2 px-3 py-1.5 rounded-lg bg-white border border-[#BDC6E3] text-xs font-semibold text-[#545E79] hover:bg-[#EEF3FD]"
              >
                + 记下第一家店
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {dish.shops.map((shop) => {
                const safeShopLink = isValidHttpUrl(shop.link_url) ? shop.link_url!.trim() : null;
                return (
                  <div
                    key={shop.id}
                    className="p-3 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] space-y-2"
                    data-testid={`detail-shop-card-${shop.id}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-bold text-[#2C3345]">{shop.name}</span>
                          {shop.city && (
                            <span className="px-1.5 py-0.5 rounded bg-white border border-[#CAD4EE] text-[10px] text-[#545E79]">
                              {shop.city}
                            </span>
                          )}
                          {shop.region_key && (
                            <span className="text-[10px] text-[#9BA8C8]">
                              {getRegionLabel(shop.region_key, overseasRegions, true)}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-1 text-xs">
                          {shop.rating !== null && (
                            <span className="inline-flex items-center gap-0.5 font-mono font-bold text-amber-700">
                              <Star className="w-3 h-3 fill-amber-400 text-amber-500" />
                              {formatRating(shop.rating)} 分
                            </span>
                          )}
                          {shop.avg_price !== null && (
                            <span className="font-mono text-[#545E79]">
                              {formatPrice(shop.avg_price)}
                            </span>
                          )}
                          {shop.visited_at && (
                            <span className="inline-flex items-center gap-0.5 text-[11px] text-[#9BA8C8]">
                              <Calendar className="w-3 h-3" />
                              {shop.visited_at}
                            </span>
                          )}
                        </div>
                      </div>

                      <StatusBubbleMenu
                        status={shop.status}
                        shopId={shop.id}
                        onChange={(nextStatus) => onChangeShopStatus(shop, nextStatus)}
                      />
                    </div>

                    {shop.must_order && (
                      <p className="text-xs text-[#3D465C]">
                        <span className="font-semibold text-[#545E79]">必点：</span>
                        {shop.must_order}
                      </p>
                    )}

                    {shop.avoid_note && (
                      <p className="text-xs text-rose-700 bg-rose-50 px-2.5 py-1.5 rounded-lg border border-rose-200/80">
                        <span className="font-semibold">避雷：</span>
                        {shop.avoid_note}
                      </p>
                    )}

                    {shop.review && (
                      <p className="text-xs text-[#545E79] leading-relaxed bg-white px-2.5 py-1.5 rounded-lg border border-[#CAD4EE]/60">
                        {shop.review}
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#CAD4EE]/50 text-[11px]">
                      <div className="flex items-center gap-2 min-w-0 text-[#9BA8C8]">
                        {shop.source && <span className="truncate">来源：{shop.source}</span>}
                        {safeShopLink && (
                          <a
                            href={safeShopLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-[#545E79] font-semibold hover:underline shrink-0"
                          >
                            <ExternalLink className="w-3 h-3" />
                            外链
                          </a>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onEditShop(dish, shop)}
                          className="text-[#545E79] hover:text-[#2C3345] font-semibold inline-flex items-center gap-0.5"
                        >
                          <Pencil className="w-3 h-3" />
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingShop(shop)}
                          className="text-rose-500 hover:text-rose-700 font-semibold inline-flex items-center gap-0.5"
                        >
                          <Trash2 className="w-3 h-3" />
                          删除
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {deleteError && <p role="alert" className="text-xs text-rose-700">{deleteError}</p>}
      </BottomSheetModal>

      <ConfirmDialog
        isOpen={Boolean(deleteVersion)}
        title={`删除菜品「${dish.name}」？`}
        description={`将同步删除该菜品下的 ${dish.shops.length} 家推荐店铺，删除后不可恢复。`}
        confirmText="确认删除"
        loading={busy}
        onCancel={() => setDeleteVersion(null)}
        onConfirm={handleConfirmDeleteDish}
      />

      <ConfirmDialog
        isOpen={Boolean(deletingShop)}
        title={`删除店铺「${deletingShop?.name || ''}」？`}
        description="删除后该店铺的评分与短评将不可恢复。"
        confirmText="确认删除"
        loading={busy}
        onCancel={() => setDeletingShop(null)}
        onConfirm={handleConfirmDeleteShop}
      />
    </>
  );
}
