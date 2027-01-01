'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowUpDown,
  DatabaseBackup,
  Dices,
  Filter,
  Globe2,
  MapPin,
  MoreHorizontal,
  Plus,
  Search,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { usePairAuth } from '@/context/PairAuthContext';
import { useFoodMap } from '@/hooks/useFoodMap';
import { FOOD_CATEGORIES, SHOP_STATUS_LIST, SHOP_STATUS_META } from '@/lib/food/constants';
import {
  enrichDishes,
  extractAllKnownCities,
  extractCitiesForRegion,
  filterAndSortDishes,
} from '@/lib/food/filters';
import { computeFoodMapStats, getRegionLabel } from '@/lib/food/regions';
import type {
  DrawerSnap,
  EnrichedDish,
  FoodCategory,
  FoodFilterState,
  FoodShop,
  FoodSortBy,
  FoodStatusFilter,
} from '@/lib/food/types';
import { FoodMapCanvas } from '@/components/food/FoodMapCanvas';
import { BottomDrawer } from '@/components/food/BottomDrawer';
import { DishCard } from '@/components/food/DishCard';
import { DishDetailSheet } from '@/components/food/DishDetailSheet';
import { DishFormSheet } from '@/components/food/DishFormSheet';
import { ShopFormSheet } from '@/components/food/ShopFormSheet';
import { RandomPickerModal } from '@/components/food/RandomPickerModal';
import { RegionManagerModal } from '@/components/food/RegionManagerModal';
import { BackupModal } from '@/components/food/BackupModal';

const STATUS_FILTER_OPTIONS: Array<{ value: FoodStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  ...SHOP_STATUS_LIST.map((st) => ({ value: st as FoodStatusFilter, label: SHOP_STATUS_META[st].label })),
  { value: 'no_shop', label: '暂无店铺' },
];

export default function FoodMapPage() {
  const { pairCode } = usePairAuth();
  return <FoodMapRoom key={pairCode} />;
}

function FoodMapRoom() {
  const router = useRouter();
  const { pairCode, nickname, isLoading: authLoading, reconnectTick } = usePairAuth();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const authorName = nickname || '我';
  const {
    dataset,
    loading,
    error,
    toast,
    refresh,
    handleSaveDish,
    handleAppendRegions,
    handleDeleteDish,
    handleSaveShop,
    handleQuickShopStatus,
    handleDeleteShop,
    handleSaveRegion,
    handleDeleteRegion,
    handleImportBackup,
  } = useFoodMap(pairCode, authorName, reconnectTick);

  const [drawerSnap, setDrawerSnap] = useState<DrawerSnap>('half');
  const [showFilters, setShowFilters] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  const [filter, setFilter] = useState<FoodFilterState>({
    search: '',
    regionKey: null,
    city: null,
    status: 'all',
    category: 'all',
    sortBy: 'updated',
  });

  // 弹层状态（地图始终保持挂载在底部，开关弹层严格不丢失缩放与中心位置）
  const [detailDishId, setDetailDishId] = useState<string | null>(null);
  const [dishFormOpen, setDishFormOpen] = useState(false);
  const [editingDish, setEditingDish] = useState<EnrichedDish | null>(null);
  const [shopFormOpen, setShopFormOpen] = useState(false);
  const [shopFormDish, setShopFormDish] = useState<EnrichedDish | null>(null);
  const [editingShop, setEditingShop] = useState<FoodShop | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [regionManagerOpen, setRegionManagerOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);

  useEffect(() => {
    if (!authLoading && !pairCode) {
      router.replace('/');
    }
  }, [authLoading, pairCode, router]);

  useEffect(() => {
    if (!showMoreMenu) return;
    const onOutside = (e: MouseEvent | TouchEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
    };
  }, [showMoreMenu]);

  const stats = useMemo(() => computeFoodMapStats(dataset), [dataset]);
  const enrichedAll = useMemo(() => enrichDishes(dataset), [dataset]);
  const knownCities = useMemo(() => extractAllKnownCities(dataset.shops), [dataset.shops]);

  const availableCities = useMemo(
    () => (filter.regionKey ? extractCitiesForRegion(enrichedAll, filter.regionKey) : []),
    [enrichedAll, filter.regionKey]
  );

  const visibleDishes = useMemo(
    () => filterAndSortDishes(enrichedAll, filter, dataset.overseasRegions),
    [enrichedAll, filter, dataset.overseasRegions]
  );

  const activeDetailDish = useMemo(
    () => (detailDishId ? enrichedAll.find((d) => d.id === detailDishId) || null : null),
    [detailDishId, enrichedAll]
  );

  const activeFilterCount =
    (filter.status !== 'all' ? 1 : 0) +
    (filter.category !== 'all' ? 1 : 0);

  const handleSelectMapRegion = (regionKey: string | null) => {
    setFilter((prev) => ({
      ...prev,
      regionKey,
      city: null,
    }));
    if (regionKey && drawerSnap === 'collapsed') {
      setDrawerSnap('half');
    }
  };

  const openCreateDish = () => {
    setEditingDish(null);
    setDishFormOpen(true);
  };

  const openEditDish = (dish: EnrichedDish) => {
    setEditingDish(dish);
    setDishFormOpen(true);
  };

  const openAddShop = (dish: EnrichedDish) => {
    setShopFormDish(dish);
    setEditingShop(null);
    setShopFormOpen(true);
  };

  const openEditShop = (dish: EnrichedDish, shop: FoodShop) => {
    setShopFormDish(dish);
    setEditingShop(shop);
    setShopFormOpen(true);
  };

  const clearAllFilters = () => {
    setFilter((prev) => ({
      ...prev,
      search: '',
      regionKey: null,
      city: null,
      status: 'all',
      category: 'all',
    }));
  };

  if (authLoading || !pairCode) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-xs text-[#64708F]">
        加载中...
      </div>
    );
  }

  const drawerHeader = (
    <div className="px-3 pb-2 space-y-2">
      {/* 轻量统计条 */}
      <div className="flex items-center justify-between gap-2 text-[11px] text-[#545E79]">
        <div className="font-medium truncate" data-testid="food-stats-bar">
          已点亮 <span className="font-bold text-[#2C3345] font-mono">{stats.litProvinceCount}</span> 省 /{' '}
          <span className="font-bold text-[#2C3345] font-mono">{stats.litOverseasCount}</span> 大区 · 共{' '}
          <span className="font-bold text-[#2C3345] font-mono">{stats.totalDishCount}</span> 道特色菜
        </div>
        {(filter.regionKey || filter.city || filter.status !== 'all' || filter.category !== 'all' || filter.search) && (
          <button
            type="button"
            onClick={clearAllFilters}
            className="text-[11px] text-[#545E79] hover:text-[#2C3345] underline shrink-0"
          >
            重置筛选
          </button>
        )}
      </div>

      {/* 搜索框 */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-[#9BA8C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={filter.search}
          onChange={(e) => setFilter((prev) => ({ ...prev, search: e.target.value }))}
          placeholder="搜索菜名、店名、省/大区、城市、标签..."
          data-testid="food-search-input"
          className="w-full pl-8 pr-8 py-2 rounded-xl border border-[#CAD4EE] bg-[#F5F8FE] text-base sm:text-xs text-[#2C3345] placeholder:text-[#9BA8C8] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
        />
        {filter.search && (
          <button
            type="button"
            onClick={() => setFilter((prev) => ({ ...prev, search: '' }))}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9BA8C8] hover:text-[#545E79]"
            aria-label="清空搜索"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* 快捷操作工具行（左侧可横滑，右侧更多菜单与添加菜品常驻） */}
      <div className="flex items-center gap-1.5">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1 py-0.5">
          <button
            type="button"
            onClick={() => {
              setShowFilters((v) => !v);
              if (drawerSnap === 'collapsed') setDrawerSnap('half');
            }}
            data-testid="food-filter-toggle"
            className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              showFilters || activeFilterCount > 0
                ? 'bg-[#EEF3FD] text-[#2C3345] border-[#545E79]'
                : 'bg-white text-[#545E79] border-[#CAD4EE]'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>筛选{activeFilterCount > 0 ? `(${activeFilterCount})` : ''}</span>
          </button>

          <div className="shrink-0 relative inline-flex items-center">
            <ArrowUpDown className="w-3 h-3 text-[#64708F] absolute left-2 pointer-events-none" />
            <select
              value={filter.sortBy}
              onChange={(e) => setFilter((prev) => ({ ...prev, sortBy: e.target.value as FoodSortBy }))}
              aria-label="排序方式"
              data-testid="food-sort-select"
              className="pl-6 pr-1.5 py-1.5 rounded-lg border border-[#CAD4EE] bg-white text-xs font-semibold text-[#545E79] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
            >
              <option value="updated">最近更新</option>
              <option value="rating">最高分</option>
              <option value="price">最低人均</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            data-testid="food-picker-open-btn"
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#2C3345] border border-[#BDC6E3] transition-colors"
          >
            <Dices className="w-3.5 h-3.5 text-[#545E79]" />
            <span>抽签</span>
          </button>
        </div>

        {/* 更多菜单：管理海外大区 / 备份导入导出 */}
        <div ref={moreMenuRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setShowMoreMenu((v) => !v)}
            data-testid="food-more-menu-btn"
            aria-label="大区管理与备份"
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-white hover:bg-[#F5F8FE] border border-[#CAD4EE] text-[#545E79]"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {showMoreMenu && (
            <div className="absolute right-0 top-full mt-1.5 z-50 w-40 bg-white rounded-xl border border-[#BDC6E3] shadow-xl py-1 animate-fade-in">
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  setRegionManagerOpen(true);
                }}
                data-testid="open-region-manager-btn"
                className="w-full px-3 py-2 text-left text-xs font-medium text-[#2C3345] hover:bg-[#EEF3FD] flex items-center gap-2"
              >
                <Globe2 className="w-3.5 h-3.5 text-[#545E79]" />
                <span>管理海外大区</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  setBackupOpen(true);
                }}
                data-testid="open-backup-btn"
                className="w-full px-3 py-2 text-left text-xs font-medium text-[#2C3345] hover:bg-[#EEF3FD] flex items-center gap-2"
              >
                <DatabaseBackup className="w-3.5 h-3.5 text-[#545E79]" />
                <span>备份与导入</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={openCreateDish}
          data-testid="food-add-dish-btn"
          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-[#545E79] hover:bg-[#3D465C] text-white shadow-xs transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>添加</span>
        </button>
      </div>
    </div>
  );

  return (
    <div
      ref={containerRef}
      className="relative w-full h-[calc(100dvh-2.75rem-env(safe-area-inset-top))] sm:h-[calc(100dvh-3rem-env(safe-area-inset-top))] overflow-hidden bg-[#EEF3FD]"
    >
      {/* 上半屏 / 全背景矢量地图（始终挂载，弹层打开/关闭严格保持缩放与中心位置） */}
      <div className="absolute inset-0">
        <FoodMapCanvas
          overseasRegions={dataset.overseasRegions}
          stats={stats}
          selectedRegionKey={filter.regionKey}
          onSelectRegion={handleSelectMapRegion}
        />
      </div>

      {/* 下半屏三档吸附抽屉 */}
      <BottomDrawer
        snap={drawerSnap}
        onSnapChange={setDrawerSnap}
        containerRef={containerRef}
        header={drawerHeader}
      >
        <div className="space-y-2.5 max-w-2xl mx-auto">
          {/* 展开的筛选项面板 */}
          {showFilters && (
            <div className="p-3 rounded-2xl bg-white border border-[#CAD4EE] space-y-2.5 animate-fade-in">
              <div className="space-y-1.5">
                <span className="block text-[11px] font-bold text-[#545E79]">状态</span>
                <div className="flex flex-wrap gap-1.5">
                  {STATUS_FILTER_OPTIONS.map((opt) => {
                    const active = filter.status === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-filter-status={opt.value}
                        onClick={() => setFilter((prev) => ({ ...prev, status: opt.value }))}
                        className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${
                          active
                            ? 'bg-[#545E79] text-white border-[#545E79]'
                            : 'bg-[#F5F8FE] text-[#545E79] border-[#CAD4EE]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11px] font-bold text-[#545E79]">品类</span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFilter((prev) => ({ ...prev, category: 'all' }))}
                    className={`px-2.5 py-1 rounded-full text-xs font-medium border ${
                      filter.category === 'all'
                        ? 'bg-[#545E79] text-white border-[#545E79]'
                        : 'bg-[#F5F8FE] text-[#545E79] border-[#CAD4EE]'
                    }`}
                  >
                    全部
                  </button>
                  {FOOD_CATEGORIES.map((cat) => {
                    const active = filter.category === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setFilter((prev) => ({ ...prev, category: cat as FoodCategory }))}
                        className={`px-2.5 py-1 rounded-full text-xs font-medium border ${
                          active
                            ? 'bg-[#545E79] text-white border-[#545E79]'
                            : 'bg-[#F5F8FE] text-[#545E79] border-[#CAD4EE]'
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 当前选中地区芯片 + 对应城市二级筛选胶囊 */}
          {filter.regionKey && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setFilter((prev) => ({ ...prev, regionKey: null, city: null }))}
                data-testid="selected-region-chip"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#2C3345] text-white text-xs font-semibold shadow-2xs"
              >
                <MapPin className="w-3 h-3" />
                <span>{getRegionLabel(filter.regionKey, dataset.overseasRegions, false)}</span>
                <X className="w-3 h-3 ml-0.5 text-[#D8E2FD]" />
              </button>

              {availableCities.map((city) => {
                const active = filter.city === city;
                return (
                  <button
                    key={city}
                    type="button"
                    data-city-chip={city}
                    onClick={() =>
                      setFilter((prev) => ({ ...prev, city: prev.city === city ? null : city }))
                    }
                    className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${
                      active
                        ? 'bg-[#545E79] text-white border-[#545E79]'
                        : 'bg-white text-[#545E79] border-[#CAD4EE] hover:border-[#545E79]'
                    }`}
                  >
                    {city}
                  </button>
                );
              })}
            </div>
          )}

          {/* 错误提示 */}
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center justify-between gap-2">
              <span className="leading-relaxed">{error}</span>
              <button
                type="button"
                onClick={refresh}
                className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold shrink-0"
              >
                重试
              </button>
            </div>
          )}

          {/* 列表内容 */}
          {loading ? (
            <div className="py-12 text-center text-xs text-[#64708F]">正在同步美食地图...</div>
          ) : error && dataset.dishes.length === 0 ? null : dataset.dishes.length === 0 ? (
            <div
              className="py-10 px-5 rounded-2xl bg-white border border-dashed border-[#BDC6E3] text-center space-y-3"
              data-testid="food-empty-guide"
            >
              <div className="w-12 h-12 mx-auto rounded-2xl bg-[#EEF3FD] text-[#545E79] flex items-center justify-center border border-[#CAD4EE]">
                <UtensilsCrossed className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-[#2C3345]">还没有记录任何美食</h3>
                <p className="text-xs text-[#64708F] leading-relaxed">
                  点亮你们去过或想去的地方，记下招牌菜与宝藏小店。
                </p>
              </div>
              <button
                type="button"
                onClick={openCreateDish}
                className="px-4 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs"
              >
                <Plus className="w-4 h-4" />
                添加第一道美食
              </button>
            </div>
          ) : visibleDishes.length === 0 ? (
            <div className="py-10 px-4 rounded-2xl bg-white border border-[#CAD4EE] text-center space-y-2">
              <p className="text-xs text-[#64708F]">当前筛选条件下没有匹配的菜品</p>
              <button
                type="button"
                onClick={clearAllFilters}
                className="px-3 py-1.5 rounded-lg bg-[#EEF3FD] text-[#545E79] text-xs font-semibold border border-[#CAD4EE]"
              >
                清除筛选条件
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleDishes.map((dish) => (
                <DishCard
                  key={dish.id}
                  dish={dish}
                  overseasRegions={dataset.overseasRegions}
                  statusFilterActive={filter.status !== 'all' && filter.status !== 'no_shop'}
                  onOpenDetail={(id) => setDetailDishId(id)}
                  onQuickChangeShopStatus={handleQuickShopStatus}
                />
              ))}
            </div>
          )}
        </div>
      </BottomDrawer>

      {/* 轻量 Toast（置于顶栏下方，避免遮挡底部弹层主按钮） */}
      {toast && (
        <div className="fixed top-[calc(3.5rem+env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-[80] px-4 py-2 rounded-full bg-[#273933]/95 text-white text-xs font-semibold shadow-lg pointer-events-none animate-fade-in">
          {toast}
        </div>
      )}

      {/* 底部全高弹层与管理弹窗 */}
      <DishDetailSheet
        dish={activeDetailDish}
        overseasRegions={dataset.overseasRegions}
        onClose={() => setDetailDishId(null)}
        onEditDish={openEditDish}
        onDeleteDish={handleDeleteDish}
        onAddShop={openAddShop}
        onEditShop={openEditShop}
        onDeleteShop={handleDeleteShop}
        onChangeShopStatus={handleQuickShopStatus}
      />

      <DishFormSheet
        isOpen={dishFormOpen}
        editingDish={editingDish}
        allDishes={enrichedAll}
        overseasRegions={dataset.overseasRegions}
        knownCities={knownCities}
        defaultRegionKey={filter.regionKey}
        authorName={authorName}
        onClose={() => {
          setDishFormOpen(false);
          setEditingDish(null);
        }}
        onSave={handleSaveDish}
        onMergeRegionsToExisting={async (existingId, keys) => {
          await handleAppendRegions(existingId, keys);
        }}
        onJumpEditExisting={(existing) => {
          setEditingDish(existing);
        }}
      />

      <ShopFormSheet
        isOpen={shopFormOpen}
        dish={shopFormDish}
        editingShop={editingShop}
        overseasRegions={dataset.overseasRegions}
        knownCities={knownCities}
        authorName={authorName}
        onClose={() => {
          setShopFormOpen(false);
          setShopFormDish(null);
          setEditingShop(null);
        }}
        onSave={handleSaveShop}
      />

      <RandomPickerModal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        allDishes={enrichedAll}
        overseasRegions={dataset.overseasRegions}
        currentRegionKey={filter.regionKey}
        onViewDishDetail={(dishId) => setDetailDishId(dishId)}
      />

      <RegionManagerModal
        isOpen={regionManagerOpen}
        onClose={() => setRegionManagerOpen(false)}
        overseasRegions={dataset.overseasRegions}
        dishRegions={dataset.dishRegions}
        shops={dataset.shops}
        onSaveRegion={handleSaveRegion}
        onDeleteRegion={handleDeleteRegion}
      />

      <BackupModal
        isOpen={backupOpen}
        onClose={() => setBackupOpen(false)}
        roomId={pairCode}
        dataset={dataset}
        onImport={handleImportBackup}
      />
    </div>
  );
}
