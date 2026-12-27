import { CHINA_ALL_KEY, getRegionLabel, parseRegionKey } from './regions';
import type {
  EnrichedDish,
  FoodCategory,
  FoodDataset,
  FoodFilterState,
  FoodOverseasRegion,
  FoodShop,
  FoodStatusFilter,
  ShopStatus,
} from './types';

export function isValidHttpUrl(raw?: string | null): boolean {
  const s = (raw || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeHttpUrl(raw?: string | null): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  return isValidHttpUrl(s) ? s : null;
}

export function normalizeDishName(name?: string | null): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeShopName(name?: string | null): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function parseTagsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、\s#]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12)
    )
  );
}

export function formatRating(rating: number | null | undefined): string {
  if (rating === null || rating === undefined || Number.isNaN(Number(rating))) return '';
  const n = Number(rating);
  return Number.isInteger(n) ? `${n.toFixed(1)}` : `${n.toFixed(1)}`;
}

export function formatPrice(price: number | null | undefined): string {
  if (price === null || price === undefined || Number.isNaN(Number(price))) return '';
  const n = Number(price);
  return `¥${Number.isInteger(n) ? n : n.toFixed(0)}/人`;
}

export function formatStatusSummary(counts: Record<ShopStatus, number>, total: number): string {
  if (total === 0) return '暂无店铺';
  const parts: string[] = [];
  if (counts.eaten > 0) parts.push(`${counts.eaten} 已吃过`);
  if (counts.want > 0) parts.push(`${counts.want} 想吃`);
  if (counts.avoid > 0) parts.push(`${counts.avoid} 避雷`);
  return parts.join(' · ');
}

export function enrichDishes(dataset: FoodDataset): EnrichedDish[] {
  const regionsByDish = new Map<string, typeof dataset.dishRegions>();
  for (const rel of dataset.dishRegions) {
    const arr = regionsByDish.get(rel.dish_id) || [];
    arr.push(rel);
    regionsByDish.set(rel.dish_id, arr);
  }

  const shopsByDish = new Map<string, FoodShop[]>();
  for (const shop of dataset.shops) {
    const arr = shopsByDish.get(shop.dish_id) || [];
    arr.push(shop);
    shopsByDish.set(shop.dish_id, arr);
  }

  return dataset.dishes.map((dish) => {
    const regions = regionsByDish.get(dish.id) || [];
    const regionKeys = regions.map((r) => r.region_key);
    const shops = (shopsByDish.get(dish.id) || [])
      .slice()
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));

    const statusCounts: Record<ShopStatus, number> = { want: 0, eaten: 0, avoid: 0 };
    let maxRating: number | null = null;
    let minPrice: number | null = null;
    let latestActivityAt = dish.updated_at || dish.created_at || '';

    for (const s of shops) {
      statusCounts[s.status] = (statusCounts[s.status] || 0) + 1;
      if (s.rating !== null && s.rating !== undefined && !Number.isNaN(Number(s.rating))) {
        const rv = Number(s.rating);
        if (maxRating === null || rv > maxRating) maxRating = rv;
      }
      if (s.avg_price !== null && s.avg_price !== undefined && !Number.isNaN(Number(s.avg_price))) {
        const pv = Number(s.avg_price);
        if (minPrice === null || pv < minPrice) minPrice = pv;
      }
      if (s.updated_at && s.updated_at > latestActivityAt) {
        latestActivityAt = s.updated_at;
      }
    }

    return {
      ...dish,
      regionKeys,
      regions,
      shops,
      filteredShops: shops,
      statusCounts,
      maxRating,
      minPrice,
      latestActivityAt,
    };
  });
}

function dishMatchesRegion(dish: EnrichedDish, regionKey: string | null): boolean {
  if (!regionKey) return true;
  if (regionKey === CHINA_ALL_KEY) {
    return dish.regionKeys.some((k) => parseRegionKey(k)?.type === 'cn_province');
  }
  return dish.regionKeys.includes(regionKey);
}

export function extractCitiesForRegion(
  dishes: EnrichedDish[],
  regionKey: string | null
): string[] {
  const cities = new Set<string>();
  for (const dish of dishes) {
    if (!dishMatchesRegion(dish, regionKey)) continue;
    for (const shop of dish.shops) {
      const c = (shop.city || '').trim();
      if (!c) continue;
      if (!regionKey) {
        cities.add(c);
      } else if (regionKey === CHINA_ALL_KEY) {
        if (!shop.region_key || parseRegionKey(shop.region_key)?.type === 'cn_province') {
          cities.add(c);
        }
      } else if (!shop.region_key || shop.region_key === regionKey) {
        cities.add(c);
      }
    }
  }
  return Array.from(cities).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function extractAllKnownCities(shops: FoodShop[]): string[] {
  const set = new Set<string>();
  for (const s of shops) {
    const c = (s.city || '').trim();
    if (c) set.add(c);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function filterAndSortDishes(
  enriched: EnrichedDish[],
  filter: FoodFilterState,
  overseasRegions: FoodOverseasRegion[]
): EnrichedDish[] {
  const kw = filter.search.trim().toLowerCase();

  const results: EnrichedDish[] = [];

  for (const dish of enriched) {
    // 1. 地区筛选
    if (!dishMatchesRegion(dish, filter.regionKey)) continue;

    // 2. 品类筛选
    if (filter.category !== 'all' && dish.category !== filter.category) continue;

    // 3. 城市筛选（任一店铺匹配，且未选 regionKey 时全局匹配）
    const cityMatchShops = filter.city
      ? dish.shops.filter((s) => (s.city || '').trim() === filter.city)
      : dish.shops;
    if (filter.city && cityMatchShops.length === 0) continue;

    // 4. 关键词搜索（菜名、店名、省/大区、城市、标签）
    if (kw) {
      const regionLabels = dish.regionKeys
        .map((k) => `${getRegionLabel(k, overseasRegions, true)} ${getRegionLabel(k, overseasRegions, false)}`)
        .join(' ');
      const tagText = (dish.tags || []).join(' ');
      const shopText = dish.shops.map((s) => `${s.name} ${s.city || ''} ${s.must_order || ''}`).join(' ');
      const hay = `${dish.name} ${dish.category || ''} ${tagText} ${regionLabels} ${shopText}`.toLowerCase();
      if (!hay.includes(kw)) continue;
    }

    // 5. 状态筛选：命中规则——任一店铺命中即展示该菜品，且卡片内嵌仅显示命中的店铺
    let displayShops = cityMatchShops;
    if (filter.status === 'no_shop') {
      if (dish.shops.length !== 0) continue;
      displayShops = [];
    } else if (filter.status !== 'all') {
      displayShops = cityMatchShops.filter((s) => s.status === filter.status);
      if (displayShops.length === 0) continue;
    }

    // 在城市筛选或状态筛选生效时计算卡片展示用极值，无城市/状态筛选时保留全店极值
    const activeShops = filter.status !== 'all' && filter.status !== 'no_shop' ? displayShops : dish.shops;
    let sortMaxRating: number | null = null;
    let sortMinPrice: number | null = null;
    for (const s of activeShops) {
      if (s.rating !== null && s.rating !== undefined && !Number.isNaN(Number(s.rating))) {
        const rv = Number(s.rating);
        if (sortMaxRating === null || rv > sortMaxRating) sortMaxRating = rv;
      }
      if (s.avg_price !== null && s.avg_price !== undefined && !Number.isNaN(Number(s.avg_price))) {
        const pv = Number(s.avg_price);
        if (sortMinPrice === null || pv < sortMinPrice) sortMinPrice = pv;
      }
    }

    results.push({
      ...dish,
      filteredShops: displayShops,
      maxRating: sortMaxRating,
      minPrice: sortMinPrice,
    });
  }

  results.sort((a, b) => {
    if (filter.sortBy === 'rating') {
      const ra = a.maxRating;
      const rb = b.maxRating;
      if (ra === null && rb === null) return (b.latestActivityAt || '').localeCompare(a.latestActivityAt || '');
      if (ra === null) return 1;
      if (rb === null) return -1;
      if (rb !== ra) return rb - ra;
      return (b.latestActivityAt || '').localeCompare(a.latestActivityAt || '');
    }
    if (filter.sortBy === 'price') {
      const pa = a.minPrice;
      const pb = b.minPrice;
      if (pa === null && pb === null) return (b.latestActivityAt || '').localeCompare(a.latestActivityAt || '');
      if (pa === null) return 1;
      if (pb === null) return -1;
      if (pa !== pb) return pa - pb;
      return (b.latestActivityAt || '').localeCompare(a.latestActivityAt || '');
    }
    return (b.latestActivityAt || '').localeCompare(a.latestActivityAt || '');
  });

  return results;
}

export interface RandomPickCandidate {
  mode: 'dish' | 'shop';
  dish: EnrichedDish;
  shop?: FoodShop;
}

export function buildRandomPool(params: {
  enriched: EnrichedDish[];
  mode: 'dish' | 'shop';
  regionKey: string | null;
  status: FoodStatusFilter;
  category: FoodCategory | 'all';
  excludeAvoid: boolean;
  includeNoShopDishes: boolean;
}): RandomPickCandidate[] {
  const { enriched, mode, regionKey, status, category, excludeAvoid, includeNoShopDishes } = params;
  const pool: RandomPickCandidate[] = [];

  for (const dish of enriched) {
    if (!dishMatchesRegion(dish, regionKey)) continue;
    if (category !== 'all' && dish.category !== category) continue;

    if (mode === 'dish') {
      const hasShops = dish.shops.length > 0;
      if (!hasShops) {
        if (includeNoShopDishes && (status === 'all' || status === 'no_shop')) {
          pool.push({ mode: 'dish', dish });
        }
        continue;
      }
      if (status === 'no_shop') continue;
      if (excludeAvoid && dish.shops.every((s) => s.status === 'avoid')) continue;
      if (status !== 'all' && !dish.shops.some((s) => s.status === status)) continue;
      pool.push({ mode: 'dish', dish });
    } else {
      for (const shop of dish.shops) {
        if (excludeAvoid && shop.status === 'avoid') continue;
        if (status === 'no_shop') continue;
        if (status !== 'all' && shop.status !== status) continue;
        pool.push({ mode: 'shop', dish, shop });
      }
    }
  }

  return pool;
}
