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

const OWN_ECHO_TTL_MS = 5000;
const REALTIME_DEBOUNCE_MS = 350;

function normalizeTs(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? String(ms) : value;
}

export function useFoodMap(roomId: string | null, authorName: string, reconnectTick: number) {
  const [dataset, setDataset] = useState<FoodDataset>(createEmptyDataset);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const pendingReloadRef = useRef(false);
  // 记录本端刚写入并已合并进本地状态的 row 签名，精确过滤自身 Realtime 回声而不漏掉对端并发变更
  const ownEchoMapRef = useRef<Map<string, { version: string; expiresAt: number }>>(new Map());

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2400);
  }, []);

  const markOwnEcho = useCallback((table: string, id: string, version: string) => {
    const now = Date.now();
    // 顺手清理过期条目，保持 Map 体积可控
    if (ownEchoMapRef.current.size > 120) {
      ownEchoMapRef.current.forEach((v, k) => {
        if (v.expiresAt <= now) ownEchoMapRef.current.delete(k);
      });
    }
    ownEchoMapRef.current.set(`${table}:${id}`, {
      version,
      expiresAt: now + OWN_ECHO_TTL_MS,
    });
  }, []);

  const isOwnEcho = useCallback((table: string, payload: any): boolean => {
    const eventType = String(payload?.eventType || '').toUpperCase();
    const row = eventType === 'DELETE' ? payload?.old : payload?.new;
    const id = row?.id;
    if (!id) return false;
    const key = `${table}:${id}`;
    const entry = ownEchoMapRef.current.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= Date.now()) {
      ownEchoMapRef.current.delete(key);
      return false;
    }
    if (eventType === 'DELETE') {
      return entry.version === 'DELETE';
    }
    if (table === 'food_dish_regions') {
      return entry.version === 'INSERT' && eventType === 'INSERT';
    }
    const incomingVersion = normalizeTs(row?.updated_at || row?.created_at);
    return Boolean(entry.version && incomingVersion && entry.version === incomingVersion);
  }, []);

  const load = useCallback(
    async (silent = false) => {
      if (refetchTimerRef.current) {
        clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
      if (!roomId) {
        setDataset(createEmptyDataset());
        setLoading(false);
        return;
      }
      if (inFlightRef.current) {
        pendingReloadRef.current = true;
        return;
      }
      inFlightRef.current = true;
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
        inFlightRef.current = false;
        if (!silent) setLoading(false);
        if (pendingReloadRef.current) {
          pendingReloadRef.current = false;
          refetchTimerRef.current = setTimeout(() => {
            refetchTimerRef.current = null;
            void load(true);
          }, REALTIME_DEBOUNCE_MS);
        }
      }
    },
    [roomId]
  );

  // 初次加载与断线重连后刷新
  useEffect(() => {
    load(false);
  }, [load, reconnectTick]);

  // 订阅 4 张美食表 Realtime postgres_changes（过滤自身回声 + 防抖合并多表事件）
  useEffect(() => {
    if (!roomId || !isSupabaseConfigured) return;

    const scheduleRefetch = (table: string) => (payload: any) => {
      if (isOwnEcho(table, payload)) return;
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => {
        refetchTimerRef.current = null;
        void load(true);
      }, REALTIME_DEBOUNCE_MS);
    };

    const channelName = `food_map_${roomId}_${Math.random().toString(36).slice(2, 8)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_overseas_regions', filter: `room_id=eq.${roomId}` },
        scheduleRefetch('food_overseas_regions')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_dishes', filter: `room_id=eq.${roomId}` },
        scheduleRefetch('food_dishes')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_dish_regions', filter: `room_id=eq.${roomId}` },
        scheduleRefetch('food_dish_regions')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'food_shops', filter: `room_id=eq.${roomId}` },
        scheduleRefetch('food_shops')
      )
      .subscribe();

    return () => {
      if (refetchTimerRef.current) {
        clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [roomId, load, isOwnEcho]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleSaveDish = useCallback(
    async (input: UpsertDishInput) => {
      if (!roomId) return;
      // 若为编辑，先记下会被替换掉的旧关联行 ID，精确过滤随后的 DELETE 回声
      const oldRegionIds = input.id
        ? dataset.dishRegions.filter((r) => r.dish_id === input.id).map((r) => r.id)
        : [];
      oldRegionIds.forEach((rid) => markOwnEcho('food_dish_regions', rid, 'DELETE'));

      const { dish, regions, createdShop } = await saveDish(roomId, input);
      markOwnEcho('food_dishes', dish.id, normalizeTs(dish.updated_at || dish.created_at));
      regions.forEach((r) => markOwnEcho('food_dish_regions', r.id, 'INSERT'));
      if (createdShop) {
        markOwnEcho('food_shops', createdShop.id, normalizeTs(createdShop.updated_at || createdShop.created_at));
      }

      setDataset((prev) => ({
        ...prev,
        dishes: [dish, ...prev.dishes.filter((d) => d.id !== dish.id)],
        dishRegions: [
          ...prev.dishRegions.filter((r) => r.dish_id !== dish.id),
          ...regions,
        ],
        shops: createdShop
          ? [createdShop, ...prev.shops.filter((s) => s.id !== createdShop.id)]
          : prev.shops,
      }));
      showToast(input.id ? '已保存菜品修改' : '已添加菜品');
    },
    [roomId, dataset.dishRegions, markOwnEcho, showToast]
  );

  const handleAppendRegions = useCallback(
    async (dishId: string, regionKeys: string[]) => {
      if (!roomId) return;
      const added = await appendRegionsToDish(roomId, dishId, regionKeys, authorName);
      added.forEach((r) => markOwnEcho('food_dish_regions', r.id, 'INSERT'));
      // appendRegionsToDish 同步更新了 food_dishes.updated_at，仅触发 1 次温和对账，直接合并已知行
      setDataset((prev) => {
        const existingIds = new Set(prev.dishRegions.map((r) => r.id));
        const uniqueAdded = added.filter((r) => !existingIds.has(r.id));
        const nowIso = new Date().toISOString();
        const targetDish = prev.dishes.find((d) => d.id === dishId);
        const updatedDish = targetDish
          ? { ...targetDish, updated_by_name: authorName, updated_at: nowIso }
          : null;
        return {
          ...prev,
          dishes: updatedDish
            ? [updatedDish, ...prev.dishes.filter((d) => d.id !== dishId)]
            : prev.dishes,
          dishRegions: [...prev.dishRegions, ...uniqueAdded],
        };
      });
      showToast('已合并追加地区');
    },
    [roomId, authorName, markOwnEcho, showToast]
  );

  const handleDeleteDish = useCallback(
    async (dishId: string) => {
      if (!roomId) return;
      markOwnEcho('food_dishes', dishId, 'DELETE');
      dataset.dishRegions
        .filter((r) => r.dish_id === dishId)
        .forEach((r) => markOwnEcho('food_dish_regions', r.id, 'DELETE'));
      dataset.shops
        .filter((s) => s.dish_id === dishId)
        .forEach((s) => markOwnEcho('food_shops', s.id, 'DELETE'));

      await deleteDish(roomId, dishId);
      setDataset((prev) => ({
        ...prev,
        dishes: prev.dishes.filter((d) => d.id !== dishId),
        dishRegions: prev.dishRegions.filter((r) => r.dish_id !== dishId),
        shops: prev.shops.filter((s) => s.dish_id !== dishId),
      }));
      showToast('已删除菜品及关联店铺');
    },
    [roomId, dataset.dishRegions, dataset.shops, markOwnEcho, showToast]
  );

  const handleSaveShop = useCallback(
    async (input: UpsertShopInput) => {
      if (!roomId) return;
      const saved = await saveShop(roomId, input);
      const shopVer = normalizeTs(saved.updated_at || saved.created_at);
      markOwnEcho('food_shops', saved.id, shopVer);
      // saveShop 同步将所属 dish.updated_at 设为同一时间戳 now
      markOwnEcho('food_dishes', saved.dish_id, shopVer);

      setDataset((prev) => {
        const targetDish = prev.dishes.find((d) => d.id === saved.dish_id);
        const updatedDish = targetDish
          ? { ...targetDish, updated_by_name: authorName, updated_at: saved.updated_at }
          : null;
        return {
          ...prev,
          dishes: updatedDish
            ? [updatedDish, ...prev.dishes.filter((d) => d.id !== saved.dish_id)]
            : prev.dishes,
          shops: [saved, ...prev.shops.filter((s) => s.id !== saved.id)],
        };
      });
      showToast(input.id ? '已保存店铺修改' : '已添加推荐店铺');
    },
    [roomId, authorName, markOwnEcho, showToast]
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
        const saved = await updateShopStatus(roomId, shop.id, shop.dish_id, nextStatus, authorName);
        const shopVer = normalizeTs(saved.updated_at || saved.created_at);
        markOwnEcho('food_shops', saved.id, shopVer);
        markOwnEcho('food_dishes', shop.dish_id, shopVer);
        setDataset((prev) => ({
          ...prev,
          shops: prev.shops.map((s) => (s.id === saved.id ? saved : s)),
        }));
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
    [roomId, authorName, markOwnEcho, showToast]
  );

  const handleDeleteShop = useCallback(
    async (shopId: string) => {
      if (!roomId) return;
      markOwnEcho('food_shops', shopId, 'DELETE');
      await deleteShop(roomId, shopId);
      setDataset((prev) => ({
        ...prev,
        shops: prev.shops.filter((s) => s.id !== shopId),
      }));
      showToast('已删除店铺');
    },
    [roomId, markOwnEcho, showToast]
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
