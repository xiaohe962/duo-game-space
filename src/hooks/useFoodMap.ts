'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { isMissingSchemaError, isSupabaseConfigured, supabase } from '@/lib/supabase/client';
import {
  appendRegionsToDish,
  createEmptyDataset,
  deleteDish,
  deleteOverseasRegionSafely,
  deleteShop,
  fetchFoodDataset,
  importFoodBackup,
  saveDish,
  saveOverseasRegionWithMigrations,
  saveShop,
  updateShopStatus,
  type UpsertDishInput,
  type UpsertShopInput,
} from '@/lib/food/storage';
import type { FoodBackupPayload, FoodDataset, FoodShop, ShopStatus } from '@/lib/food/types';

export function useFoodMap(roomId: string | null, authorName: string, reconnectTick: number) {
  const [dataset, setDataset] = useState<FoodDataset>(createEmptyDataset);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2400);
  }, []);

  const load = useCallback(
    async (silent = false) => {
      if (!roomId) {
        setDataset(createEmptyDataset());
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setError(null);
      try {
        const next = await fetchFoodDataset(roomId);
        setDataset(next);
      } catch (err: any) {
        const raw = err?.message || '加载美食地图数据失败';
        if (isMissingSchemaError(err)) {
          setError('尚未初始化美食地图数据表，请在 Supabase SQL Editor 中执行 supabase/migration_v11_food_map.sql。');
        } else {
          setError(raw);
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [roomId]
  );

  // 初次加载与断线重连后刷新
  useEffect(() => {
    load(false);
  }, [load, reconnectTick]);

  // 订阅 4 张美食表 Realtime postgres_changes（卸载时完整清理 channel）
  useEffect(() => {
    if (!roomId || !isSupabaseConfigured) return;

    const scheduleRefetch = () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => {
        load(true);
      }, 180);
    };

    const channelName = `food_map_${roomId}_${Math.random().toString(36).slice(2, 8)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_overseas_regions', filter: `room_id=eq.${roomId}` },
        scheduleRefetch
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_dishes', filter: `room_id=eq.${roomId}` },
        scheduleRefetch
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_dish_regions', filter: `room_id=eq.${roomId}` },
        scheduleRefetch
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_shops', filter: `room_id=eq.${roomId}` },
        scheduleRefetch
      )
      .subscribe();

    return () => {
      if (refetchTimerRef.current) {
        clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [roomId, load]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleSaveDish = useCallback(
    async (input: UpsertDishInput) => {
      if (!roomId) return;
      await saveDish(roomId, input);
      await load(true);
      showToast(input.id ? '已保存菜品修改' : '已添加菜品');
    },
    [roomId, load, showToast]
  );

  const handleAppendRegions = useCallback(
    async (dishId: string, regionKeys: string[]) => {
      if (!roomId) return;
      await appendRegionsToDish(roomId, dishId, regionKeys, authorName);
      await load(true);
      showToast('已合并追加地区');
    },
    [roomId, authorName, load, showToast]
  );

  const handleDeleteDish = useCallback(
    async (dishId: string) => {
      if (!roomId) return;
      await deleteDish(roomId, dishId);
      setDataset((prev) => ({
        ...prev,
        dishes: prev.dishes.filter((d) => d.id !== dishId),
        dishRegions: prev.dishRegions.filter((r) => r.dish_id !== dishId),
        shops: prev.shops.filter((s) => s.dish_id !== dishId),
      }));
      showToast('已删除菜品及关联店铺');
    },
    [roomId, showToast]
  );

  const handleSaveShop = useCallback(
    async (input: UpsertShopInput) => {
      if (!roomId) return;
      await saveShop(roomId, input);
      await load(true);
      showToast(input.id ? '已保存店铺修改' : '已添加推荐店铺');
    },
    [roomId, load, showToast]
  );

  const handleQuickShopStatus = useCallback(
    async (shop: FoodShop, nextStatus: ShopStatus) => {
      if (!roomId) return;
      // 乐观更新
      const prevStatus = shop.status;
      setDataset((prev) => ({
        ...prev,
        shops: prev.shops.map((s) =>
          s.id === shop.id ? { ...s, status: nextStatus, updated_by_name: authorName } : s
        ),
      }));
      try {
        await updateShopStatus(roomId, shop.id, shop.dish_id, nextStatus, authorName);
        showToast('已更新店铺状态');
      } catch (err: any) {
        // 回滚
        setDataset((prev) => ({
          ...prev,
          shops: prev.shops.map((s) => (s.id === shop.id ? { ...s, status: prevStatus } : s)),
        }));
        showToast(err?.message || '状态更新失败');
      }
    },
    [roomId, authorName, showToast]
  );

  const handleDeleteShop = useCallback(
    async (shopId: string) => {
      if (!roomId) return;
      await deleteShop(roomId, shopId);
      setDataset((prev) => ({
        ...prev,
        shops: prev.shops.filter((s) => s.id !== shopId),
      }));
      showToast('已删除店铺');
    },
    [roomId, showToast]
  );

  const handleSaveRegion = useCallback(
    async (params: { id?: string; name: string; country_codes: string[] }) => {
      if (!roomId) return;
      const nextRegions = await saveOverseasRegionWithMigrations(roomId, params);
      setDataset((prev) => ({ ...prev, overseasRegions: nextRegions }));
      showToast(params.id ? '已更新海外大区' : '已新建海外大区');
    },
    [roomId, showToast]
  );

  const handleDeleteRegion = useCallback(
    async (regionId: string, transferToRegionId?: string) => {
      if (!roomId) return;
      const nextDataset = await deleteOverseasRegionSafely(roomId, regionId, transferToRegionId);
      setDataset(nextDataset);
      showToast('已删除海外大区');
    },
    [roomId, showToast]
  );

  const handleImportBackup = useCallback(
    async (payload: FoodBackupPayload, mode: 'merge' | 'overwrite') => {
      if (!roomId) return { importedDishes: 0, importedShops: 0, importedRegions: 0 };
      const res = await importFoodBackup(roomId, payload, mode, authorName);
      await load(true);
      showToast(mode === 'overwrite' ? '已覆盖导入备份' : '已合并导入备份');
      return res;
    },
    [roomId, authorName, load, showToast]
  );

  return {
    dataset,
    loading,
    error,
    toast,
    refresh: () => load(false),
    handleSaveDish,
    handleAppendRegions,
    handleDeleteDish,
    handleSaveShop,
    handleQuickShopStatus,
    handleDeleteShop,
    handleSaveRegion,
    handleDeleteRegion,
    handleImportBackup,
  };
}
