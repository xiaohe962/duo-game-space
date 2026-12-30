import { createUuid, isMissingSchemaError, isSupabaseConfigured, supabase } from '@/lib/supabase/client';
import { DEFAULT_OVERSEAS_REGIONS } from './constants';
import { normalizeDishName, normalizeShopName, sanitizeHttpUrl } from './filters';
import { makeOvRegionKey, parseRegionKey } from './regions';
import type {
  DishRegionType,
  FoodBackupPayload,
  FoodCategory,
  FoodDataset,
  FoodDish,
  FoodDishRegion,
  FoodOverseasRegion,
  FoodShop,
  ShopStatus,
} from './types';

function localStorageKey(roomId: string): string {
  return `duo_food_map_v1_${roomId}`;
}

export function createEmptyDataset(): FoodDataset {
  return {
    overseasRegions: [],
    dishes: [],
    dishRegions: [],
    shops: [],
  };
}

function buildDefaultOverseasRows(roomId: string): FoodOverseasRegion[] {
  const now = new Date().toISOString();
  return DEFAULT_OVERSEAS_REGIONS.map((seed) => ({
    id: createUuid(),
    room_id: roomId,
    name: seed.name,
    country_codes: [...seed.country_codes],
    is_default: true,
    sort_order: seed.sort_order,
    created_at: now,
    updated_at: now,
  }));
}

function readLocalDataset(roomId: string): FoodDataset {
  if (typeof window === 'undefined') return createEmptyDataset();
  try {
    const raw = localStorage.getItem(localStorageKey(roomId));
    if (!raw) {
      const seeded: FoodDataset = {
        overseasRegions: buildDefaultOverseasRows(roomId),
        dishes: [],
        dishRegions: [],
        shops: [],
      };
      writeLocalDataset(roomId, seeded);
      return seeded;
    }
    const parsed = JSON.parse(raw) as Partial<FoodDataset>;
    const ds: FoodDataset = {
      overseasRegions: Array.isArray(parsed.overseasRegions) ? parsed.overseasRegions : [],
      dishes: Array.isArray(parsed.dishes) ? parsed.dishes : [],
      dishRegions: Array.isArray(parsed.dishRegions) ? parsed.dishRegions : [],
      shops: Array.isArray(parsed.shops) ? parsed.shops : [],
    };
    return ds;
  } catch {
    throw new Error('本机美食记录暂时无法读取，已保留原有数据，请检查浏览器存储');
  }
}

function writeLocalDataset(roomId: string, dataset: FoodDataset): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(localStorageKey(roomId), JSON.stringify(dataset));
  } catch { throw new Error('本机存储空间不足或被禁用，未保存修改'); }
}

function normalizeNumberOrNull(v: any): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeShopRow(row: any): FoodShop {
  return {
    ...row,
    rating: normalizeNumberOrNull(row.rating),
    avg_price: normalizeNumberOrNull(row.avg_price),
  };
}

function foodError(err: { message: string; code?: string }): Error {
  if (isMissingSchemaError(err)) return new Error('美食地图尚未升级，请先完成 v11 和 v16 数据库迁移');
  if (err.code === '23505') return new Error('记录已存在，请刷新后核对');
  if (err.code === 'P0001') return new Error(err.message);
  return new Error('美食地图同步失败，请检查网络并刷新核对后再试');
}

async function writeFood(roomId: string, action: string, body: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.rpc('apply_food_change', {
    p_room_id: roomId, p_action: action, p_body: body,
  });
  if (error) throw foodError(error);
}

interface FoodPage extends FoodDataset {
  revision: number;
  dishId: string | null;
  unchanged?: boolean;
}

export async function fetchFoodDataset(
  roomId: string, previous?: FoodDataset, signal?: AbortSignal
): Promise<FoodDataset> {
  if (!roomId) return createEmptyDataset();
  if (!isSupabaseConfigured) return readLocalDataset(roomId);

  // 仅在版本连续时拉取单道菜。分页期间有新提交则放弃整批并有限次重读。
  for (let attempt = 0; attempt < 3; attempt++) {
    const next = createEmptyDataset();
    for (let page = 0; ; page++) {
      const rpc = supabase.rpc('read_food_map_page', {
        p_room_id: roomId, p_known_revision: previous?.revision ?? null, p_page: page,
      });
      const { data, error } = await (signal ? rpc.abortSignal(signal) : rpc);
      if (error) throw foodError(error);
      const rows = data as FoodPage;
      if (rows.unchanged && previous) return previous;
      if (page > 0 && rows.revision !== next.revision) break;
      next.revision = rows.revision;
      next.dishes.push(...rows.dishes);
      next.shops.push(...rows.shops.map(normalizeShopRow));
      next.dishRegions.push(...rows.dishRegions);
      next.overseasRegions.push(...rows.overseasRegions);

      if ([rows.dishes, rows.shops, rows.dishRegions, rows.overseasRegions].some((a) => a.length >= 250)) continue;
      if (rows.dishId && previous) {
        next.overseasRegions = previous.overseasRegions;
        next.dishes.push(...previous.dishes.filter((r) => r.id !== rows.dishId));
        next.shops.push(...previous.shops.filter((r) => r.dish_id !== rows.dishId));
        next.dishRegions.push(...previous.dishRegions.filter((r) => r.dish_id !== rows.dishId));
      }
      if (rows.revision === 0 && !next.overseasRegions.length) {
        if (signal?.aborted) throw new Error('已停止读取');
        await writeFood(roomId, 'seed', { regions: buildDefaultOverseasRows(roomId) });
        break;
      }
      next.overseasRegions = [...next.overseasRegions].sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at));
      next.dishes.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      next.shops.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return next;
    }
  }
  throw new Error('美食地图正在被修改，请稍后刷新再试');
}

export interface UpsertDishInput {
  id?: string;
  expected?: string;
  name: string;
  category: FoodCategory | null;
  tags: string[];
  description: string | null;
  image_url: string | null;
  guide_url: string | null;
  regionKeys: string[];
  authorName: string;
  firstShop?: {
    name: string;
    status: ShopStatus;
    rating: number | null;
    avg_price: number | null;
    region_key: string | null;
    city: string | null;
    review: string | null;
  } | null;
}

export async function saveDish(
  roomId: string,
  input: UpsertDishInput,
): Promise<void> {
  const now = new Date().toISOString();
  const isNew = !input.id;
  const dishId = input.id || createUuid();
  const cleanKeys = Array.from(new Set(input.regionKeys.map((k) => k.trim()).filter(Boolean)));
  if (cleanKeys.length === 0) {
    throw new Error('请至少选择一个关联地区');
  }
  const dishRow: FoodDish = {
    id: dishId,
    room_id: roomId,
    name: input.name.trim(),
    category: input.category || null,
    tags: input.tags,
    description: input.description?.trim() || null,
    image_url: sanitizeHttpUrl(input.image_url),
    guide_url: sanitizeHttpUrl(input.guide_url),
    created_by_name: input.authorName,
    updated_by_name: input.authorName,
    created_at: now,
    updated_at: now,
  };

  const regionRows: FoodDishRegion[] = cleanKeys.map((key) => {
    const parsed = parseRegionKey(key);
    const regionType: DishRegionType = parsed?.type || 'cn_province';
    return {
      id: createUuid(),
      room_id: roomId,
      dish_id: dishId,
      region_type: regionType,
      region_key: key,
      created_at: now,
    };
  });

  const firstShopRow: FoodShop | undefined =
    isNew && input.firstShop && input.firstShop.name.trim()
      ? {
          id: createUuid(),
          room_id: roomId,
          dish_id: dishId,
          name: input.firstShop.name.trim(),
          status: input.firstShop.status || 'eaten',
          rating: input.firstShop.rating,
          avg_price: input.firstShop.avg_price,
          region_key: input.firstShop.region_key || cleanKeys[0] || null,
          city: input.firstShop.city?.trim() || null,
          must_order: null,
          avoid_note: null,
          review: input.firstShop.review?.trim() || null,
          link_url: null,
          visited_at: null,
          source: null,
          created_by_name: input.authorName,
          updated_by_name: input.authorName,
          created_at: now,
          updated_at: now,
        }
      : undefined;

  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    if (isNew) {
      ds.dishes.unshift(dishRow);
    } else {
      const idx = ds.dishes.findIndex((d) => d.id === dishId);
      if (idx !== -1) {
        dishRow.created_by_name = ds.dishes[idx].created_by_name;
        dishRow.created_at = ds.dishes[idx].created_at;
        ds.dishes[idx] = dishRow;
      } else {
        ds.dishes.unshift(dishRow);
      }
      ds.dishRegions = ds.dishRegions.filter((r) => r.dish_id !== dishId);
    }
    ds.dishRegions.push(...regionRows);
    if (firstShopRow) ds.shops.unshift(firstShopRow);
    writeLocalDataset(roomId, ds);
    return;
  }

  await writeFood(roomId, isNew ? 'create_dish' : 'edit_dish', {
    id: dishId, dish: dishRow, links: regionRows, shop: firstShopRow,
    expected: input.expected, author: input.authorName,
  });
}

export async function appendRegionsToDish(
  roomId: string,
  dishId: string,
  newRegionKeys: string[],
  authorName: string,
): Promise<void> {
  const now = new Date().toISOString();
  const cleanKeys = Array.from(new Set(newRegionKeys.map((k) => k.trim()).filter(Boolean)));
  if (cleanKeys.length === 0) return;

  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    const existingKeys = new Set(ds.dishRegions.filter((r) => r.dish_id === dishId).map((r) => r.region_key));
    for (const key of cleanKeys) {
      if (existingKeys.has(key)) continue;
      const parsed = parseRegionKey(key);
      const row: FoodDishRegion = {
        id: createUuid(),
        room_id: roomId,
        dish_id: dishId,
        region_type: parsed?.type || 'cn_province',
        region_key: key,
        created_at: now,
      };
      ds.dishRegions.push(row);
    }
    const d = ds.dishes.find((x) => x.id === dishId);
    if (d) {
      d.updated_by_name = authorName;
      d.updated_at = now;
    }
    writeLocalDataset(roomId, ds);
    return;
  }
  const rows: FoodDishRegion[] = cleanKeys.map((key) => ({
    id: createUuid(),
    room_id: roomId,
    dish_id: dishId,
    region_type: parseRegionKey(key)?.type || 'cn_province',
    region_key: key,
    created_at: now,
  }));

  await writeFood(roomId, 'append_regions', { id: dishId, links: rows, author: authorName });
}

export async function deleteDish(roomId: string, dishId: string, expected: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    ds.dishes = ds.dishes.filter((d) => d.id !== dishId);
    ds.dishRegions = ds.dishRegions.filter((r) => r.dish_id !== dishId);
    ds.shops = ds.shops.filter((s) => s.dish_id !== dishId);
    writeLocalDataset(roomId, ds);
    return;
  }
  await writeFood(roomId, 'delete_dish', { id: dishId, expected });
}

export interface UpsertShopInput {
  id?: string;
  expected?: string;
  dish_id: string;
  name: string;
  status: ShopStatus;
  rating: number | null;
  avg_price: number | null;
  region_key: string | null;
  city: string | null;
  must_order: string | null;
  avoid_note: string | null;
  review: string | null;
  link_url: string | null;
  visited_at: string | null;
  source: string | null;
  authorName: string;
}

export async function saveShop(
  roomId: string,
  input: UpsertShopInput,
): Promise<void> {
  const now = new Date().toISOString();
  const isNew = !input.id;
  const shopId = input.id || createUuid();
  const row: FoodShop = {
    id: shopId,
    room_id: roomId,
    dish_id: input.dish_id,
    name: input.name.trim(),
    status: input.status || 'eaten',
    rating: input.rating !== null && Number.isFinite(input.rating) ? Math.round(input.rating * 10) / 10 : null,
    avg_price: input.avg_price !== null && Number.isFinite(input.avg_price) ? input.avg_price : null,
    region_key: input.region_key || null,
    city: input.city?.trim() || null,
    must_order: input.must_order?.trim() || null,
    avoid_note: input.avoid_note?.trim() || null,
    review: input.review?.trim() || null,
    link_url: sanitizeHttpUrl(input.link_url),
    visited_at: input.visited_at?.trim() || null,
    source: input.source?.trim() || null,
    created_by_name: input.authorName,
    updated_by_name: input.authorName,
    created_at: now,
    updated_at: now,
  };

  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    if (isNew) {
      ds.shops.unshift(row);
    } else {
      const idx = ds.shops.findIndex((s) => s.id === shopId);
      if (idx !== -1) {
        row.created_by_name = ds.shops[idx].created_by_name;
        row.created_at = ds.shops[idx].created_at;
        ds.shops[idx] = row;
      } else {
        ds.shops.unshift(row);
      }
    }
    const d = ds.dishes.find((x) => x.id === input.dish_id);
    if (d) {
      d.updated_by_name = input.authorName;
      d.updated_at = now;
    }
    writeLocalDataset(roomId, ds);
    return;
  }
  await writeFood(roomId, isNew ? 'create_shop' : 'edit_shop', {
    id: shopId, dishId: input.dish_id, shop: row, expected: input.expected, author: input.authorName,
  });
}

export async function updateShopStatus(
  roomId: string,
  shopId: string,
  dishId: string,
  status: ShopStatus,
  authorName: string,
  expected: string,
): Promise<void> {
  const now = new Date().toISOString();
  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    const s = ds.shops.find((x) => x.id === shopId);
    if (!s) throw new Error('店铺不存在');
    s.status = status;
    s.updated_by_name = authorName;
    s.updated_at = now;
    const d = ds.dishes.find((x) => x.id === dishId);
    if (d) {
      d.updated_by_name = authorName;
      d.updated_at = now;
    }
    writeLocalDataset(roomId, ds);
    return;
  }
  await writeFood(roomId, 'shop_status', { id: shopId, dishId, status, author: authorName, expected });
}

export async function deleteShop(roomId: string, shop: FoodShop, authorName: string): Promise<void> {
  const shopId = shop.id;
  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    ds.shops = ds.shops.filter((s) => s.id !== shopId);
    writeLocalDataset(roomId, ds);
    return;
  }
  await writeFood(roomId, 'delete_shop', { id: shopId, dishId: shop.dish_id, expected: shop.updated_at, author: authorName });
}

export async function saveOverseasRegionWithMigrations(
  roomId: string,
  params: {
    id?: string;
    expected?: string;
    name: string;
    country_codes: string[];
    sort_order?: number;
  }
): Promise<void> {
  const now = new Date().toISOString();
  const cleanName = params.name.trim();
  if (!cleanName) throw new Error('大区名称不能为空');
  const cleanCodes = Array.from(new Set(params.country_codes.map((c) => String(c).padStart(3, '0'))));
  const codeSet = new Set(cleanCodes);
  const regionId = params.id || createUuid();
  const isNew = !params.id;

  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    // 自动从其他大区剥离被迁移的国家
    for (const r of ds.overseasRegions) {
      if (r.id === regionId) continue;
      if (r.country_codes.some((c) => codeSet.has(c))) {
        r.country_codes = r.country_codes.filter((c) => !codeSet.has(c));
        r.updated_at = now;
      }
    }
    if (isNew) {
      const nextSort =
        params.sort_order ??
        (ds.overseasRegions.length > 0
          ? Math.max(...ds.overseasRegions.map((r) => r.sort_order)) + 1
          : 1);
      ds.overseasRegions.push({
        id: regionId,
        room_id: roomId,
        name: cleanName,
        country_codes: cleanCodes,
        is_default: false,
        sort_order: nextSort,
        created_at: now,
        updated_at: now,
      });
    } else {
      const target = ds.overseasRegions.find((r) => r.id === regionId);
      if (!target) throw new Error('大区不存在');
      target.name = cleanName;
      target.country_codes = cleanCodes;
      target.updated_at = now;
    }
    writeLocalDataset(roomId, ds);
    return;
  }
  await writeFood(roomId, isNew ? 'create_region' : 'edit_region', {
    id: regionId, name: cleanName, codes: cleanCodes, expected: params.expected,
  });
}

export async function deleteOverseasRegionSafely(
  roomId: string,
  regionId: string,
  expected: string,
  transferToRegionId?: string
): Promise<void> {
  const sourceKey = makeOvRegionKey(regionId);
  const targetKey = transferToRegionId ? makeOvRegionKey(transferToRegionId) : null;

  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    const affected = ds.dishRegions.filter((r) => r.region_key === sourceKey);
    if ((affected.length > 0 || ds.shops.some((s) => s.region_key === sourceKey)) && !targetKey) {
      throw new Error('该大区下仍有关联菜品，请先选择目标大区进行转移。');
    }
    if (targetKey) {
      const targetExists = new Set(
        ds.dishRegions.filter((r) => r.region_key === targetKey).map((r) => r.dish_id)
      );
      const nextRels: FoodDishRegion[] = [];
      for (const r of ds.dishRegions) {
        if (r.region_key === sourceKey) {
          if (!targetExists.has(r.dish_id)) {
            targetExists.add(r.dish_id);
            nextRels.push({ ...r, region_key: targetKey });
          }
        } else {
          nextRels.push(r);
        }
      }
      ds.dishRegions = nextRels;
      for (const s of ds.shops) {
        if (s.region_key === sourceKey) s.region_key = targetKey;
      }
    }
    ds.overseasRegions = ds.overseasRegions.filter((r) => r.id !== regionId);
    writeLocalDataset(roomId, ds);
    return;
  }
  await writeFood(roomId, 'delete_region', { id: regionId, target: transferToRegionId, expected });
}

export async function importFoodBackup(
  roomId: string,
  payload: FoodBackupPayload,
  mode: 'merge' | 'overwrite',
  authorName: string,
  current: FoodDataset
): Promise<{ importedDishes: number; importedShops: number; importedRegions: number }> {
  const now = new Date().toISOString();
  const baseDataset: FoodDataset =
    mode === 'overwrite'
      ? createEmptyDataset()
      : current;

  // 1. 构建大区 ID 映射（按 ID 或名称去重）
  if (mode === 'overwrite' && !payload.data.dishes.length && current.dishes.length) {
    throw new Error('不能用空菜谱覆盖已有菜品');
  }
  const regionIdMap = new Map<string, string>();
  const nextRegions: FoodOverseasRegion[] = [...baseDataset.overseasRegions];
  let importedRegions = 0;
  const takenCodes = new Set(nextRegions.flatMap((region) => region.country_codes));

  for (const r of payload.data.overseas_regions) {
    const byId = nextRegions.find((x) => x.id === r.id);
    const byName = nextRegions.find((x) => x.name.trim().toLowerCase() === r.name.trim().toLowerCase());
    const matched = mode === 'merge' ? byId || byName : undefined;
    if (matched) {
      regionIdMap.set(r.id, matched.id);
      continue;
    }
    const newId = createUuid();
    regionIdMap.set(r.id, newId);
    // 确保国家归属不冲突
    // 合并时只认领尚未归类的国家，不改动原有大区。
    const codes = r.country_codes.filter((c) => !takenCodes.has(c));
    codes.forEach((c) => takenCodes.add(c));
    nextRegions.push({
      id: newId,
      room_id: roomId,
      name: r.name,
      country_codes: codes,
      is_default: r.is_default,
      sort_order: r.sort_order,
      created_at: now,
      updated_at: now,
    });
    importedRegions++;
  }

  // 2. 构建菜品 ID 映射（按 ID 或标准化菜名去重）
  const dishIdMap = new Map<string, string>();
  const nextDishes: FoodDish[] = [...baseDataset.dishes];
  let importedDishes = 0;

  for (const d of payload.data.dishes) {
    const byId = nextDishes.find((x) => x.id === d.id);
    const byName = nextDishes.find((x) => normalizeDishName(x.name) === normalizeDishName(d.name));
    const matched = mode === 'merge' ? byId || byName : undefined;
    if (matched) {
      dishIdMap.set(d.id, matched.id);
      continue;
    }
    const newId = createUuid();
    dishIdMap.set(d.id, newId);
    nextDishes.push({
      id: newId,
      room_id: roomId,
      name: d.name,
      category: d.category,
      tags: [...d.tags],
      description: d.description,
      image_url: sanitizeHttpUrl(d.image_url),
      guide_url: sanitizeHttpUrl(d.guide_url),
      created_by_name: d.created_by_name || authorName,
      updated_by_name: d.updated_by_name || authorName,
      created_at: d.created_at || now,
      updated_at: d.updated_at || now,
    });
    importedDishes++;
  }

  const remapRegionKey = (key: string | null): string | null => {
    if (!key) return null;
    if (key.startsWith('ov:')) {
      const oldOvId = key.slice(3);
      const mapped = regionIdMap.get(oldOvId);
      return mapped ? makeOvRegionKey(mapped) : null;
    }
    return key;
  };

  // 3. 构建菜品-地区关联（按 dish_id + region_key 去重）
  const relPairSet = new Set(baseDataset.dishRegions.map((r) => `${r.dish_id}::${r.region_key}`));
  const nextDishRegions: FoodDishRegion[] = [...baseDataset.dishRegions];
  for (const dr of payload.data.dish_regions) {
    const newDishId = dishIdMap.get(dr.dish_id);
    const newKey = remapRegionKey(dr.region_key);
    if (!newDishId || !newKey) throw new Error('备份地区关联失效');
    const pk = `${newDishId}::${newKey}`;
    if (relPairSet.has(pk)) continue;
    relPairSet.add(pk);
    nextDishRegions.push({
      id: createUuid(),
      room_id: roomId,
      dish_id: newDishId,
      region_type: dr.region_type,
      region_key: newKey,
      created_at: now,
    });
  }

  // 4. 构建店铺（按 ID 或 菜品ID + 标准化店名 去重）
  const shopIdSet = new Set(baseDataset.shops.map((s) => s.id));
  const shopNameKeySet = new Set(
    baseDataset.shops.map((s) => `${s.dish_id}::${normalizeShopName(s.name)}`)
  );
  const nextShops: FoodShop[] = [...baseDataset.shops];
  let importedShops = 0;

  for (const s of payload.data.shops) {
    const newDishId = dishIdMap.get(s.dish_id);
    if (!newDishId) throw new Error('备份店铺关联失效');
    const nameKey = `${newDishId}::${normalizeShopName(s.name)}`;
    if (mode === 'merge' && (shopIdSet.has(s.id) || shopNameKeySet.has(nameKey))) {
      continue;
    }
    const newId = createUuid();
    shopIdSet.add(newId);
    shopNameKeySet.add(nameKey);
    nextShops.push({
      id: newId,
      room_id: roomId,
      dish_id: newDishId,
      name: s.name,
      status: s.status,
      rating: s.rating,
      avg_price: s.avg_price,
      region_key: remapRegionKey(s.region_key),
      city: s.city,
      must_order: s.must_order,
      avoid_note: s.avoid_note,
      review: s.review,
      link_url: sanitizeHttpUrl(s.link_url),
      visited_at: s.visited_at,
      source: s.source,
      created_by_name: s.created_by_name || authorName,
      updated_by_name: s.updated_by_name || authorName,
      created_at: s.created_at || now,
      updated_at: s.updated_at || now,
    });
    importedShops++;
  }

  if (!isSupabaseConfigured) {
    writeLocalDataset(roomId, {
      overseasRegions: nextRegions,
      dishes: nextDishes,
      dishRegions: nextDishRegions,
      shops: nextShops,
    });
    return { importedDishes, importedShops, importedRegions };
  }

  await writeFood(roomId, mode, {
    revision: current.revision,
    regions: nextRegions.slice(baseDataset.overseasRegions.length),
    dishes: nextDishes.slice(baseDataset.dishes.length),
    links: nextDishRegions.slice(baseDataset.dishRegions.length),
    shops: nextShops.slice(baseDataset.shops.length),
  });
  return { importedDishes, importedShops, importedRegions };
}
