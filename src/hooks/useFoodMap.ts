'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { isSupabaseConfigured, supabase } from '@/lib/supabase/client';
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

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : '同步失败，请刷新核对';

export function useFoodMap(roomId: string | null, authorName: string, reconnectTick: number) {
  const [dataset, setDataset] = useState<FoodDataset>(createEmptyDataset);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cache = useRef<FoodDataset | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const mounted = useRef(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);

  const load = useCallback(async () => {
    if (!roomId || !mounted.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (!cache.current) setLoading(true);
    try {
      const next = await fetchFoodDataset(roomId, cache.current, controller.signal);
      if (controller.signal.aborted) return;
      cache.current = next;
      setDataset(next);
      setError(null);
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [roomId]);

  useEffect(() => {
    mounted.current = true;
    cache.current = undefined;
    return () => {
      mounted.current = false;
      request.current?.abort();
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [roomId]);

  useEffect(() => {
    void load();
  }, [load, reconnectTick]);

  useEffect(() => {
    if (!roomId || !isSupabaseConfigured) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (revision?: number) => {
      if (closed || (revision !== undefined && (cache.current?.revision ?? -1) >= revision)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (closed || writing.current) return;
        if (revision === undefined || (cache.current?.revision ?? -1) < revision) void load();
      }, 300);
    };
    // 一次事务只通知一个版本号。重新订阅时补齐断线期间发生的变更。
    const channel = supabase.channel('food_map_' + roomId + '_' + Math.random().toString(36).slice(2))
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'food_map_revisions', filter: 'room_id=eq.' + roomId },
        (change) => schedule('revision' in change.new ? Number(change.new.revision) : undefined))
      .subscribe((status) => { if (status === 'SUBSCRIBED') schedule(); });
    return () => {
      closed = true;
      clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [load, roomId]);

  // 不自动重发写请求。写后读取失败也只提示刷新，避免重复添加。
  async function commit<T>(write: (code: string, data: FoodDataset) => Promise<T>, message: string): Promise<T> {
    if (!roomId || !cache.current || !mounted.current) throw new Error('请等待地图加载完成');
    if (writing.current) throw new Error('上一项修改还在保存，请稍候');
    writing.current = true;
    try {
      const result = await write(roomId, cache.current);
      if (mounted.current) showToast(message);
      return result;
    } finally {
      writing.current = false;
      await load();
    }
  }

  return {
    dataset, loading, error, toast, refresh: load,
    handleSaveDish: (input: UpsertDishInput) =>
      commit((code) => saveDish(code, input), input.id ? '已保存菜品修改' : '已添加菜品'),
    handleAppendRegions: (id: string, keys: string[]) =>
      commit((code) => appendRegionsToDish(code, id, keys, authorName), '已合并追加地区'),
    handleDeleteDish: (id: string, expected: string) =>
      commit((code) => deleteDish(code, id, expected), '已删除菜品及关联店铺'),
    handleSaveShop: (input: UpsertShopInput) =>
      commit((code) => saveShop(code, input), input.id ? '已保存店铺修改' : '已添加推荐店铺'),
    handleQuickShopStatus: async (shop: FoodShop, status: ShopStatus) => {
      try {
        await commit((code) => updateShopStatus(code, shop.id, shop.dish_id, status, authorName, shop.updated_at), '已更新店铺状态');
      } catch (err) {
        showToast(errorMessage(err));
      }
    },
    handleDeleteShop: (shop: FoodShop) =>
      commit((code) => deleteShop(code, shop, authorName), '已删除店铺'),
    handleSaveRegion: (params: { id?: string; expected?: string; name: string; country_codes: string[] }) =>
      commit((code) => saveOverseasRegionWithMigrations(code, params), params.id ? '已更新海外大区' : '已新建海外大区'),
    handleDeleteRegion: (id: string, expected: string, target?: string) =>
      commit((code) => deleteOverseasRegionSafely(code, id, expected, target), '已删除海外大区'),
    handleImportBackup: (payload: FoodBackupPayload, mode: 'merge' | 'overwrite', revision?: number) =>
      commit((code, data) => {
        if (data.revision !== revision) throw new Error('地图刚刚有更新，请重新选择文件核对');
        return importFoodBackup(code, payload, mode, authorName, data);
      }, mode === 'overwrite' ? '已覆盖导入备份' : '已合并导入备份'),
  };
}
