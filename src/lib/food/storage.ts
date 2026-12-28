import { createUuid, isSupabaseConfigured, isValidUuid, supabase } from '@/lib/supabase/client';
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
    if (ds.overseasRegions.length === 0) {
      ds.overseasRegions = buildDefaultOverseasRows(roomId);
      writeLocalDataset(roomId, ds);
    }
    return ds;
  } catch {
    const seeded: FoodDataset = {
      overseasRegions: buildDefaultOverseasRows(roomId),
      dishes: [],
      dishRegions: [],
      shops: [],
    };
    writeLocalDataset(roomId, seeded);
    return seeded;
  }
}

function writeLocalDataset(roomId: string, dataset: FoodDataset): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(localStorageKey(roomId), JSON.stringify(dataset));
  } catch {}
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

export async function fetchFoodDataset(roomId: string): Promise<FoodDataset> {
  if (!roomId) return createEmptyDataset();
  if (!isSupabaseConfigured) {
    return readLocalDataset(roomId);
  }

  const [ovRes, dishRes, relRes, shopRes] = await Promise.all([
    supabase
      .from('food_overseas_regions')
      .select('*')
      .eq('room_id', roomId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    supabase
      .from('food_dishes')
      .select('*')
      .eq('room_id', roomId)
      .order('updated_at', { ascending: false }),
    supabase.from('food_dish_regions').select('*').eq('room_id', roomId),
    supabase
      .from('food_shops')
      .select('*')
      .eq('room_id', roomId)
      .order('updated_at', { ascending: false }),
  ]);

  if (ovRes.error) throw ovRes.error;
  if (dishRes.error) throw dishRes.error;
  if (relRes.error) throw relRes.error;
  if (shopRes.error) throw shopRes.error;

  let overseasRegions = (ovRes.data || []) as FoodOverseasRegion[];

  // 首次进入房间：自动初始化 7 个默认海外大区（保持菜品为空）
  if (overseasRegions.length === 0) {
    const defaults = buildDefaultOverseasRows(roomId);
    const { error: seedErr } = await supabase
      .from('food_overseas_regions')
      .upsert(defaults, { onConflict: 'room_id,name', ignoreDuplicates: true });
    if (!seedErr) {
      const refetch = await supabase
        .from('food_overseas_regions')
        .select('*')
        .eq('room_id', roomId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });
      if (!refetch.error && refetch.data) {
        overseasRegions = refetch.data as FoodOverseasRegion[];
      }
    }
  }

  return {
    overseasRegions,
    dishes: (dishRes.data || []) as FoodDish[],
    dishRegions: (relRes.data || []) as FoodDishRegion[],
    shops: ((shopRes.data || []) as any[]).map(normalizeShopRow),
  };
}

export interface FoodEchoEntry {
  table: 'food_overseas_regions' | 'food_dishes' | 'food_dish_regions' | 'food_shops';
  id: string;
  version: string;
}

export interface UpsertDishInput {
  id?: string;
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
  onPrepareEcho?: (entries: FoodEchoEntry[]) => void
): Promise<{ dish: FoodDish; regions: FoodDishRegion[]; createdShop?: FoodShop }> {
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
    return { dish: dishRow, regions: regionRows, createdShop: firstShopRow };
  }

  if (onPrepareEcho) {
    const echoes: FoodEchoEntry[] = [
      { table: 'food_dishes', id: dishId, version: String(Date.parse(now)) },
      ...regionRows.map((r) => ({ table: 'food_dish_regions' as const, id: r.id, version: 'INSERT' })),
    ];
    if (firstShopRow) {
      echoes.push({ table: 'food_shops', id: firstShopRow.id, version: String(Date.parse(now)) });
    }
    onPrepareEcho(echoes);
  }

  let savedDish: FoodDish;
  if (isNew) {
    const { data, error } = await supabase.from('food_dishes').insert(dishRow).select('*').single();
    if (error) throw error;
    savedDish = data as FoodDish;
  } else {
    const { data, error } = await supabase
      .from('food_dishes')
      .update({
        name: dishRow.name,
        category: dishRow.category,
        tags: dishRow.tags,
        description: dishRow.description,
        image_url: dishRow.image_url,
        guide_url: dishRow.guide_url,
        updated_by_name: input.authorName,
        updated_at: now,
      })
      .eq('id', dishId)
      .eq('room_id', roomId)
      .select('*')
      .single();
    if (error) throw error;
    savedDish = data as FoodDish;

    const { error: delErr } = await supabase
      .from('food_dish_regions')
      .delete()
      .eq('dish_id', dishId)
      .eq('room_id', roomId);
    if (delErr) throw delErr;
  }

  const { data: savedRegions, error: relErr } = await supabase
    .from('food_dish_regions')
    .insert(regionRows)
    .select('*');
  if (relErr) throw relErr;

  let createdShop: FoodShop | undefined;
  if (firstShopRow) {
    const { data: shopData, error: shopErr } = await supabase
      .from('food_shops')
      .insert(firstShopRow)
      .select('*')
      .single();
    if (shopErr) throw shopErr;
    createdShop = normalizeShopRow(shopData);
  }

  return {
    dish: savedDish,
    regions: (savedRegions || []) as FoodDishRegion[],
    createdShop,
  };
}

export async function appendRegionsToDish(
  roomId: string,
  dishId: string,
  newRegionKeys: string[],
  authorName: string,
  onPrepareEcho?: (entries: FoodEchoEntry[]) => void
): Promise<FoodDishRegion[]> {
  const now = new Date().toISOString();
  const cleanKeys = Array.from(new Set(newRegionKeys.map((k) => k.trim()).filter(Boolean)));
  if (cleanKeys.length === 0) return [];

  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    const existingKeys = new Set(ds.dishRegions.filter((r) => r.dish_id === dishId).map((r) => r.region_key));
    const added: FoodDishRegion[] = [];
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
      added.push(row);
    }
    const d = ds.dishes.find((x) => x.id === dishId);
    if (d) {
      d.updated_by_name = authorName;
      d.updated_at = now;
    }
    writeLocalDataset(roomId, ds);
    return added;
  }

  const rows: FoodDishRegion[] = cleanKeys.map((key) => ({
    id: createUuid(),
    room_id: roomId,
    dish_id: dishId,
    region_type: parseRegionKey(key)?.type || 'cn_province',
    region_key: key,
    created_at: now,
  }));

  if (onPrepareEcho) {
    onPrepareEcho([
      ...rows.map((r) => ({ table: 'food_dish_regions' as const, id: r.id, version: 'INSERT' })),
      { table: 'food_dishes', id: dishId, version: String(Date.parse(now)) },
    ]);
  }

  const { data, error } = await supabase
    .from('food_dish_regions')
    .upsert(rows, { onConflict: 'dish_id,region_key', ignoreDuplicates: true })
    .select('*');
  if (error) throw error;

  await supabase
    .from('food_dishes')
    .update({ updated_by_name: authorName, updated_at: now })
    .eq('id', dishId)
    .eq('room_id', roomId);

  return (data || []) as FoodDishRegion[];
}

export async function deleteDish(roomId: string, dishId: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    ds.dishes = ds.dishes.filter((d) => d.id !== dishId);
    ds.dishRegions = ds.dishRegions.filter((r) => r.dish_id !== dishId);
    ds.shops = ds.shops.filter((s) => s.dish_id !== dishId);
    writeLocalDataset(roomId, ds);
    return;
  }
  const { error } = await supabase.from('food_dishes').delete().eq('id', dishId).eq('room_id', roomId);
  if (error) throw error;
}

export interface UpsertShopInput {
  id?: string;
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
  onPrepareEcho?: (entries: FoodEchoEntry[]) => void
): Promise<FoodShop> {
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
    return row;
  }

  if (onPrepareEcho) {
    const ver = String(Date.parse(now));
    onPrepareEcho([
      { table: 'food_shops', id: shopId, version: ver },
      { table: 'food_dishes', id: input.dish_id, version: ver },
    ]);
  }

  let saved: FoodShop;
  if (isNew) {
    const { data, error } = await supabase.from('food_shops').insert(row).select('*').single();
    if (error) throw error;
    saved = normalizeShopRow(data);
  } else {
    const { data, error } = await supabase
      .from('food_shops')
      .update({
        name: row.name,
        status: row.status,
        rating: row.rating,
        avg_price: row.avg_price,
        region_key: row.region_key,
        city: row.city,
        must_order: row.must_order,
        avoid_note: row.avoid_note,
        review: row.review,
        link_url: row.link_url,
        visited_at: row.visited_at,
        source: row.source,
        updated_by_name: input.authorName,
        updated_at: now,
      })
      .eq('id', shopId)
      .eq('room_id', roomId)
      .select('*')
      .single();
    if (error) throw error;
    saved = normalizeShopRow(data);
  }

  await supabase
    .from('food_dishes')
    .update({ updated_by_name: input.authorName, updated_at: now })
    .eq('id', input.dish_id)
    .eq('room_id', roomId);

  return saved;
}

export async function updateShopStatus(
  roomId: string,
  shopId: string,
  dishId: string,
  status: ShopStatus,
  authorName: string,
  onPrepareEcho?: (entries: FoodEchoEntry[]) => void
): Promise<FoodShop> {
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
    return s;
  }

  if (onPrepareEcho) {
    const ver = String(Date.parse(now));
    onPrepareEcho([
      { table: 'food_shops', id: shopId, version: ver },
      { table: 'food_dishes', id: dishId, version: ver },
    ]);
  }

  const { data, error } = await supabase
    .from('food_shops')
    .update({ status, updated_by_name: authorName, updated_at: now })
    .eq('id', shopId)
    .eq('room_id', roomId)
    .select('*')
    .single();
  if (error) throw error;

  await supabase
    .from('food_dishes')
    .update({ updated_by_name: authorName, updated_at: now })
    .eq('id', dishId)
    .eq('room_id', roomId);

  return normalizeShopRow(data);
}

export async function deleteShop(roomId: string, shopId: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    ds.shops = ds.shops.filter((s) => s.id !== shopId);
    writeLocalDataset(roomId, ds);
    return;
  }
  const { error } = await supabase.from('food_shops').delete().eq('id', shopId).eq('room_id', roomId);
  if (error) throw error;
}

export async function saveOverseasRegionWithMigrations(
  roomId: string,
  params: {
    id?: string;
    name: string;
    country_codes: string[];
    sort_order?: number;
  }
): Promise<FoodOverseasRegion[]> {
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
    return ds.overseasRegions;
  }

  // 拉取当前大区列表以执行国家归属迁移
  const { data: existingData, error: listErr } = await supabase
    .from('food_overseas_regions')
    .select('*')
    .eq('room_id', roomId)
    .order('sort_order', { ascending: true });
  if (listErr) throw listErr;
  const existing = (existingData || []) as FoodOverseasRegion[];

  for (const r of existing) {
    if (r.id === regionId) continue;
    const filtered = (r.country_codes || []).filter((c) => !codeSet.has(String(c).padStart(3, '0')));
    if (filtered.length !== (r.country_codes || []).length) {
      const { error: migErr } = await supabase
        .from('food_overseas_regions')
        .update({ country_codes: filtered, updated_at: now })
        .eq('id', r.id)
        .eq('room_id', roomId);
      if (migErr) throw migErr;
    }
  }

  if (isNew) {
    const nextSort =
      params.sort_order ??
      (existing.length > 0 ? Math.max(...existing.map((r) => r.sort_order)) + 1 : 1);
    const { error: insErr } = await supabase.from('food_overseas_regions').insert({
      id: regionId,
      room_id: roomId,
      name: cleanName,
      country_codes: cleanCodes,
      is_default: false,
      sort_order: nextSort,
      created_at: now,
      updated_at: now,
    });
    if (insErr) throw insErr;
  } else {
    const { error: updErr } = await supabase
      .from('food_overseas_regions')
      .update({ name: cleanName, country_codes: cleanCodes, updated_at: now })
      .eq('id', regionId)
      .eq('room_id', roomId);
    if (updErr) throw updErr;
  }

  const { data: finalData, error: finalErr } = await supabase
    .from('food_overseas_regions')
    .select('*')
    .eq('room_id', roomId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (finalErr) throw finalErr;
  return (finalData || []) as FoodOverseasRegion[];
}

export async function deleteOverseasRegionSafely(
  roomId: string,
  regionId: string,
  transferToRegionId?: string
): Promise<FoodDataset> {
  const sourceKey = makeOvRegionKey(regionId);
  const targetKey = transferToRegionId ? makeOvRegionKey(transferToRegionId) : null;

  if (!isSupabaseConfigured) {
    const ds = readLocalDataset(roomId);
    const affected = ds.dishRegions.filter((r) => r.region_key === sourceKey);
    if (affected.length > 0 && !targetKey) {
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
    return ds;
  }

  const { data: affectedData, error: affErr } = await supabase
    .from('food_dish_regions')
    .select('*')
    .eq('room_id', roomId)
    .eq('region_key', sourceKey);
  if (affErr) throw affErr;
  const affected = (affectedData || []) as FoodDishRegion[];

  if (affected.length > 0 && !targetKey) {
    throw new Error('该大区下仍有关联菜品，请先选择目标大区进行转移。');
  }

  if (targetKey && affected.length > 0) {
    const { data: existingTarget } = await supabase
      .from('food_dish_regions')
      .select('dish_id')
      .eq('room_id', roomId)
      .eq('region_key', targetKey);
    const targetDishIds = new Set((existingTarget || []).map((x: any) => x.dish_id));

    for (const rel of affected) {
      if (targetDishIds.has(rel.dish_id)) {
        await supabase.from('food_dish_regions').delete().eq('id', rel.id).eq('room_id', roomId);
      } else {
        targetDishIds.add(rel.dish_id);
        await supabase
          .from('food_dish_regions')
          .update({ region_key: targetKey })
          .eq('id', rel.id)
          .eq('room_id', roomId);
      }
    }

    await supabase
      .from('food_shops')
      .update({ region_key: targetKey })
      .eq('room_id', roomId)
      .eq('region_key', sourceKey);
  }

  const { error: delErr } = await supabase
    .from('food_overseas_regions')
    .delete()
    .eq('id', regionId)
    .eq('room_id', roomId);
  if (delErr) throw delErr;

  return fetchFoodDataset(roomId);
}

export async function importFoodBackup(
  roomId: string,
  payload: FoodBackupPayload,
  mode: 'merge' | 'overwrite',
  authorName: string
): Promise<{ importedDishes: number; importedShops: number; importedRegions: number }> {
  const now = new Date().toISOString();
  const baseDataset: FoodDataset =
    mode === 'overwrite'
      ? createEmptyDataset()
      : await fetchFoodDataset(roomId);

  // 1. 构建大区 ID 映射（按 ID 或名称去重）
  const regionIdMap = new Map<string, string>();
  const nextRegions: FoodOverseasRegion[] = [...baseDataset.overseasRegions];
  let importedRegions = 0;

  for (const r of payload.data.overseas_regions) {
    const byId = nextRegions.find((x) => x.id === r.id);
    const byName = nextRegions.find((x) => x.name.trim().toLowerCase() === r.name.trim().toLowerCase());
    const matched = mode === 'merge' ? byId || byName : undefined;
    if (matched) {
      regionIdMap.set(r.id, matched.id);
      continue;
    }
    const newId = isValidUuid(r.id) && !nextRegions.some((x) => x.id === r.id) ? r.id : createUuid();
    regionIdMap.set(r.id, newId);
    // 确保国家归属不冲突
    const codeSet = new Set(r.country_codes);
    for (const prev of nextRegions) {
      prev.country_codes = prev.country_codes.filter((c) => !codeSet.has(c));
    }
    nextRegions.push({
      id: newId,
      room_id: roomId,
      name: r.name,
      country_codes: [...r.country_codes],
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
    const newId = isValidUuid(d.id) && !nextDishes.some((x) => x.id === d.id) ? d.id : createUuid();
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
    if (!newDishId || !newKey) continue;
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
    if (!newDishId) continue;
    const nameKey = `${newDishId}::${normalizeShopName(s.name)}`;
    if (mode === 'merge' && (shopIdSet.has(s.id) || shopNameKeySet.has(nameKey))) {
      continue;
    }
    const newId = isValidUuid(s.id) && !shopIdSet.has(s.id) ? s.id : createUuid();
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

  if (mode === 'overwrite') {
    await supabase.from('food_shops').delete().eq('room_id', roomId);
    await supabase.from('food_dish_regions').delete().eq('room_id', roomId);
    await supabase.from('food_dishes').delete().eq('room_id', roomId);
    await supabase.from('food_overseas_regions').delete().eq('room_id', roomId);
  }

  if (nextRegions.length > 0) {
    const { error } = await supabase
      .from('food_overseas_regions')
      .upsert(nextRegions, { onConflict: 'id' });
    if (error) throw error;
  }
  const dishesToInsert = mode === 'overwrite' ? nextDishes : nextDishes.slice(baseDataset.dishes.length);
  if (dishesToInsert.length > 0) {
    const { error } = await supabase.from('food_dishes').insert(dishesToInsert);
    if (error) throw error;
  }
  const relsToInsert =
    mode === 'overwrite' ? nextDishRegions : nextDishRegions.slice(baseDataset.dishRegions.length);
  if (relsToInsert.length > 0) {
    const { error } = await supabase.from('food_dish_regions').insert(relsToInsert);
    if (error) throw error;
  }
  const shopsToInsert = mode === 'overwrite' ? nextShops : nextShops.slice(baseDataset.shops.length);
  if (shopsToInsert.length > 0) {
    const { error } = await supabase.from('food_shops').insert(shopsToInsert);
    if (error) throw error;
  }

  return { importedDishes, importedShops, importedRegions };
}
