import { CHINA_PROVINCE_MAP, FOOD_CATEGORIES, SHOP_STATUS_LIST } from './constants';
import { isValidHttpUrl } from './filters';
import type {
  DishRegionType,
  FoodBackupPayload,
  FoodCategory,
  FoodDataset,
  ShopStatus,
} from './types';

export function buildFoodBackupPayload(dataset: FoodDataset, roomId?: string): FoodBackupPayload {
  return {
    app: 'duospace-food-map',
    version: 1,
    exported_at: new Date().toISOString(),
    ...(roomId ? { room_id: roomId } : {}),
    data: {
      overseas_regions: dataset.overseasRegions.map((r) => ({
        id: r.id,
        name: r.name,
        country_codes: Array.isArray(r.country_codes) ? r.country_codes : [],
        is_default: Boolean(r.is_default),
        sort_order: Number.isFinite(r.sort_order) ? r.sort_order : 0,
      })),
      dishes: dataset.dishes.map((d) => ({
        id: d.id,
        name: d.name,
        category: d.category,
        tags: Array.isArray(d.tags) ? d.tags : [],
        description: d.description,
        image_url: d.image_url,
        guide_url: d.guide_url,
        created_by_name: d.created_by_name,
        updated_by_name: d.updated_by_name,
        created_at: d.created_at,
        updated_at: d.updated_at,
      })),
      dish_regions: dataset.dishRegions.map((dr) => ({
        dish_id: dr.dish_id,
        region_type: dr.region_type,
        region_key: dr.region_key,
      })),
      shops: dataset.shops.map((s) => ({
        id: s.id,
        dish_id: s.dish_id,
        name: s.name,
        status: s.status,
        rating: s.rating,
        avg_price: s.avg_price,
        region_key: s.region_key,
        city: s.city,
        must_order: s.must_order,
        avoid_note: s.avoid_note,
        review: s.review,
        link_url: s.link_url,
        visited_at: s.visited_at,
        source: s.source,
        created_by_name: s.created_by_name,
        updated_by_name: s.updated_by_name,
        created_at: s.created_at,
        updated_at: s.updated_at,
      })),
    },
  };
}

export function triggerDownloadJson(payload: FoodBackupPayload): void {
  const dateStr = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `duospace-food-map-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface BackupValidationResult {
  ok: boolean;
  error?: string;
  payload?: FoodBackupPayload;
  summary?: {
    regions: number;
    dishes: number;
    dishRegions: number;
    shops: number;
  };
}

const VALID_CATEGORY_SET = new Set<string>(FOOD_CATEGORIES);
const VALID_STATUS_SET = new Set<string>(SHOP_STATUS_LIST);
const VALID_REGION_TYPES = new Set<string>(['cn_province', 'overseas']);

export function validateFoodBackupJson(rawText: string): BackupValidationResult {
  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'JSON 格式解析失败，请确认文件内容完整且为合法 JSON。' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: '备份文件根结构无效。' };
  }
  if (parsed.app !== 'duospace-food-map') {
    return { ok: false, error: '不是有效的 DuoSpace 美食地图备份文件（缺少 app 标识）。' };
  }
  if (parsed.version !== 1) {
    return { ok: false, error: `不支持的备份版本：${String(parsed.version)}（当前仅支持 version: 1）。` };
  }

  const data = parsed.data;
  if (!data || typeof data !== 'object') {
    return { ok: false, error: '备份文件缺少 data 字段。' };
  }
  if (
    !Array.isArray(data.overseas_regions) ||
    !Array.isArray(data.dishes) ||
    !Array.isArray(data.dish_regions) ||
    !Array.isArray(data.shops)
  ) {
    return { ok: false, error: '备份文件数据结构不完整（缺少大区/菜品/关联/店铺数组）。' };
  }

  // 校验海外大区
  const regionIds = new Set<string>();
  const regionNames = new Set<string>();
  const shopIds = new Set<string>();
  const validKey = (key: unknown) => typeof key === 'string' && (
    (key.startsWith('ov:') && regionIds.has(key.slice(3))) ||
    (key.startsWith('cn:') && CHINA_PROVINCE_MAP.has(key.slice(3)))
  );
  const validDates = (entry: Record<string, unknown>) =>
    [entry.created_at, entry.updated_at].every((d) => d == null || (typeof d === 'string' && Number.isFinite(Date.parse(d))));
  for (let i = 0; i < data.overseas_regions.length; i++) {
    const r = data.overseas_regions[i];
    if (!r || typeof r.id !== 'string' || !r.id.trim() || typeof r.name !== 'string' || !r.name.trim()) {
      return { ok: false, error: `第 ${i + 1} 个海外大区缺少 id 或 name。` };
    }
    if (!Array.isArray(r.country_codes)) {
      return { ok: false, error: `海外大区「${r.name}」的 country_codes 必须是数组。` };
    }
    if (regionIds.has(r.id.trim()) || regionNames.has(r.name.trim()) || r.name.trim().length > 64) {
      return { ok: false, error: '海外大区名称过长或存在重复名称、重复编号。' };
    }
    regionIds.add(r.id.trim());
    regionNames.add(r.name.trim());
  }

  // 校验菜品
  const dishIds = new Set<string>();
  for (let i = 0; i < data.dishes.length; i++) {
    const d = data.dishes[i];
    if (!d || typeof d.id !== 'string' || !d.id.trim() || typeof d.name !== 'string' || !d.name.trim()) {
      return { ok: false, error: `第 ${i + 1} 道菜品缺少 id 或 name。` };
    }
    if (d.category !== null && d.category !== undefined && d.category !== '') {
      if (!VALID_CATEGORY_SET.has(String(d.category))) {
        return { ok: false, error: `菜品「${d.name}」使用了非法品类：${String(d.category)}。` };
      }
    }
    if (d.guide_url && !isValidHttpUrl(String(d.guide_url))) {
      return { ok: false, error: `菜品「${d.name}」的攻略链接仅支持 http:// 或 https://。` };
    }
    if (d.image_url && !isValidHttpUrl(String(d.image_url))) {
      return { ok: false, error: `菜品「${d.name}」的图片链接仅支持 http:// 或 https://。` };
    }
    if (dishIds.has(d.id.trim()) || d.name.trim().length > 120 || !validDates(d)) {
      return { ok: false, error: '菜品编号重复、名称过长或创建时间不正确。' };
    }
    dishIds.add(d.id.trim());
  }

  // 校验菜品-地区关联
  for (let i = 0; i < data.dish_regions.length; i++) {
    const dr = data.dish_regions[i];
    if (!dr || !dishIds.has(dr.dish_id)) {
      return { ok: false, error: `第 ${i + 1} 条地区关联指向了不存在的菜品。` };
    }
    if (!VALID_REGION_TYPES.has(dr.region_type)) {
      return { ok: false, error: `第 ${i + 1} 条地区关联包含非法 region_type：${String(dr.region_type)}。` };
    }
    if (typeof dr.region_key !== 'string' || !dr.region_key.trim()) {
      return { ok: false, error: `第 ${i + 1} 条地区关联缺少 region_key。` };
    }
    if (!validKey(dr.region_key) || (dr.region_type === 'overseas') !== dr.region_key.startsWith('ov:')) {
      return { ok: false, error: `第 ${i + 1} 条地区关联的地区标识和类型不匹配。` };
    }
    if (dr.region_type === 'overseas') {
      const ovId = dr.region_key.replace(/^ov:/, '');
      if (!regionIds.has(ovId)) {
        return { ok: false, error: `第 ${i + 1} 条海外地区关联引用了未定义的大区：${dr.region_key}。` };
      }
    }
  }

  // 校验店铺（严格拒绝已废弃的「仅收集」等非法状态）
  for (let i = 0; i < data.shops.length; i++) {
    const s = data.shops[i];
    if (!s || typeof s.id !== 'string' || !s.id.trim() || typeof s.name !== 'string' || !s.name.trim()) {
      return { ok: false, error: `第 ${i + 1} 家店铺缺少 id 或 name。` };
    }
    if (shopIds.has(s.id.trim()) || s.name.trim().length > 120 || !validDates(s)) {
      return { ok: false, error: '店铺编号重复、店名过长或创建时间不正确。' };
    }
    shopIds.add(s.id.trim());
    if (s.region_key && !validKey(s.region_key)) {
      return { ok: false, error: `店铺「${s.name}」指向了不存在的地区。` };
    }
    if (s.visited_at && (typeof s.visited_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.visited_at)
      || !Number.isFinite(Date.parse(s.visited_at)) || new Date(s.visited_at).toISOString().slice(0, 10) !== s.visited_at)) {
      return { ok: false, error: `店铺「${s.name}」的到访日期不正确。` };
    }
    if (!dishIds.has(s.dish_id)) {
      return { ok: false, error: `店铺「${s.name}」指向了不存在的菜品。` };
    }
    if (typeof s.status !== 'string' || !VALID_STATUS_SET.has(s.status)) {
      return {
        ok: false,
        error: `店铺「${s.name}」状态非法（仅允许 want / eaten / avoid，不支持「${String(s.status)}」）。`,
      };
    }
    if (s.rating !== null && s.rating !== undefined && s.rating !== '') {
      const r = Number(s.rating);
      if (!Number.isFinite(r) || r < 0 || r > 10) {
        return { ok: false, error: `店铺「${s.name}」评分超出 0~10 范围：${String(s.rating)}。` };
      }
    }
    if (s.avg_price !== null && s.avg_price !== undefined && s.avg_price !== '') {
      const p = Number(s.avg_price);
      if (!Number.isFinite(p) || p < 0 || p > 99999999.99) {
        return { ok: false, error: `店铺「${s.name}」人均价格不能为负数：${String(s.avg_price)}。` };
      }
    }
    if (s.link_url && !isValidHttpUrl(String(s.link_url))) {
      return { ok: false, error: `店铺「${s.name}」的外链仅支持 http:// 或 https://。` };
    }
  }

  const normalized: FoodBackupPayload = {
    app: 'duospace-food-map',
    version: 1,
    exported_at: typeof parsed.exported_at === 'string' ? parsed.exported_at : new Date().toISOString(),
    data: {
      overseas_regions: data.overseas_regions.map((r: any, idx: number) => ({
        id: r.id.trim(),
        name: r.name.trim(),
        country_codes: Array.from(new Set((r.country_codes as any[]).map((c) => String(c).padStart(3, '0')))),
        is_default: Boolean(r.is_default),
        sort_order: Number.isFinite(Number(r.sort_order)) ? Number(r.sort_order) : idx + 1,
      })),
      dishes: data.dishes.map((d: any) => ({
        id: d.id.trim(),
        name: d.name.trim(),
        category: d.category ? (String(d.category) as FoodCategory) : null,
        tags: Array.isArray(d.tags) ? d.tags.map((t: any) => String(t).trim()).filter(Boolean) : [],
        description: d.description ? String(d.description) : null,
        image_url: d.image_url ? String(d.image_url).trim() : null,
        guide_url: d.guide_url ? String(d.guide_url).trim() : null,
        created_by_name: String(d.created_by_name || ''),
        updated_by_name: String(d.updated_by_name || ''),
        created_at: typeof d.created_at === 'string' ? d.created_at : undefined,
        updated_at: typeof d.updated_at === 'string' ? d.updated_at : undefined,
      })),
      dish_regions: data.dish_regions.map((dr: any) => ({
        dish_id: String(dr.dish_id).trim(),
        region_type: dr.region_type as DishRegionType,
        region_key: String(dr.region_key).trim(),
      })),
      shops: data.shops.map((s: any) => ({
        id: s.id.trim(),
        dish_id: String(s.dish_id).trim(),
        name: s.name.trim(),
        status: s.status as ShopStatus,
        rating:
          s.rating === null || s.rating === undefined || s.rating === ''
            ? null
            : Math.round(Number(s.rating) * 10) / 10,
        avg_price:
          s.avg_price === null || s.avg_price === undefined || s.avg_price === ''
            ? null
            : Number(s.avg_price),
        region_key: s.region_key ? String(s.region_key).trim() : null,
        city: s.city ? String(s.city).trim() : null,
        must_order: s.must_order ? String(s.must_order) : null,
        avoid_note: s.avoid_note ? String(s.avoid_note) : null,
        review: s.review ? String(s.review) : null,
        link_url: s.link_url ? String(s.link_url).trim() : null,
        visited_at: s.visited_at ? String(s.visited_at).slice(0, 10) : null,
        source: s.source ? String(s.source) : null,
        created_by_name: String(s.created_by_name || ''),
        updated_by_name: String(s.updated_by_name || ''),
        created_at: typeof s.created_at === 'string' ? s.created_at : undefined,
        updated_at: typeof s.updated_at === 'string' ? s.updated_at : undefined,
      })),
    },
  };

  return {
    ok: true,
    payload: normalized,
    summary: {
      regions: normalized.data.overseas_regions.length,
      dishes: normalized.data.dishes.length,
      dishRegions: normalized.data.dish_regions.length,
      shops: normalized.data.shops.length,
    },
  };
}
