import {
  CHINA_PROVINCES,
  CHINA_PROVINCE_MAP,
  DEFAULT_OVERSEAS_REGIONS,
} from './constants';
import type {
  DishRegionType,
  FoodDataset,
  FoodDishRegion,
  FoodOverseasRegion,
} from './types';

export const CN_PREFIX = 'cn:';
export const OV_PREFIX = 'ov:';
export const CHINA_ALL_KEY = 'cn:__all__';

export function makeCnRegionKey(adcode: string): string {
  return `${CN_PREFIX}${String(adcode).trim()}`;
}

export function makeOvRegionKey(regionId: string): string {
  return `${OV_PREFIX}${String(regionId).trim()}`;
}

export function parseRegionKey(
  key: string | null | undefined
): { type: DishRegionType; id: string } | null {
  if (!key) return null;
  if (key.startsWith(CN_PREFIX)) {
    const id = key.slice(CN_PREFIX.length).trim();
    return id ? { type: 'cn_province', id } : null;
  }
  if (key.startsWith(OV_PREFIX)) {
    const id = key.slice(OV_PREFIX.length).trim();
    return id ? { type: 'overseas', id } : null;
  }
  return null;
}

export function getRegionLabel(
  key: string | null | undefined,
  overseasRegions: FoodOverseasRegion[],
  short = true
): string {
  if (!key) return '';
  if (key === CHINA_ALL_KEY) return '中国';
  const parsed = parseRegionKey(key);
  if (!parsed) return key;
  if (parsed.type === 'cn_province') {
    const meta = CHINA_PROVINCE_MAP.get(parsed.id);
    if (!meta) return parsed.id;
    return short ? meta.shortName : meta.name;
  }
  const ov = overseasRegions.find((r) => r.id === parsed.id);
  return ov ? ov.name : '海外';
}

export function getRegionCenter(
  key: string,
  overseasRegions: FoodOverseasRegion[]
): [number, number] | null {
  const parsed = parseRegionKey(key);
  if (!parsed) return null;
  if (parsed.type === 'cn_province') {
    return CHINA_PROVINCE_MAP.get(parsed.id)?.center ?? null;
  }
  const ov = overseasRegions.find((r) => r.id === parsed.id);
  if (!ov) return null;
  const seed = DEFAULT_OVERSEAS_REGIONS.find((s) => s.name === ov.name);
  return seed?.labelCenter ?? null;
}

export interface FoodMapStats {
  /** 已点亮中国省级数量（0~34） */
  litProvinceCount: number;
  /** 已点亮海外大区数量 */
  litOverseasCount: number;
  /** 按菜品 ID 去重后的总特色菜数量 */
  totalDishCount: number;
  /** 中国全部关联的去重菜品数量（用于世界视角合并角标） */
  chinaTotalDishCount: number;
  /** 每个 region_key（cn:<adcode> 或 ov:<id>）对应的去重菜品数量（一菜多地时各 +1） */
  countsByRegion: Map<string, number>;
}

export function computeFoodMapStats(
  dataset: FoodDataset
): FoodMapStats {
  const dishIds = new Set(dataset.dishes.map((d) => d.id));
  const validOverseasIds = new Set(dataset.overseasRegions.map((r) => r.id));

  const regionDishSets = new Map<string, Set<string>>();
  const chinaDishSet = new Set<string>();
  const litProvinces = new Set<string>();
  const litOverseas = new Set<string>();

  for (const rel of dataset.dishRegions) {
    if (!dishIds.has(rel.dish_id)) continue;
    const parsed = parseRegionKey(rel.region_key);
    if (!parsed) continue;
    if (parsed.type === 'cn_province' && !CHINA_PROVINCE_MAP.has(parsed.id)) continue;
    if (parsed.type === 'overseas' && !validOverseasIds.has(parsed.id)) continue;

    let set = regionDishSets.get(rel.region_key);
    if (!set) {
      set = new Set<string>();
      regionDishSets.set(rel.region_key, set);
    }
    set.add(rel.dish_id);

    if (parsed.type === 'cn_province') {
      litProvinces.add(parsed.id);
      chinaDishSet.add(rel.dish_id);
    } else {
      litOverseas.add(parsed.id);
    }
  }

  const countsByRegion = new Map<string, number>();
  for (const [k, s] of regionDishSets.entries()) {
    countsByRegion.set(k, s.size);
  }

  return {
    litProvinceCount: litProvinces.size,
    litOverseasCount: litOverseas.size,
    totalDishCount: dishIds.size,
    chinaTotalDishCount: chinaDishSet.size,
    countsByRegion,
  };
}

export function buildCountryToRegionMap(
  overseasRegions: FoodOverseasRegion[]
): Map<string, FoodOverseasRegion> {
  const map = new Map<string, FoodOverseasRegion>();
  for (const region of overseasRegions) {
    for (const raw of region.country_codes || []) {
      const code = String(raw).padStart(3, '0');
      if (!map.has(code)) {
        map.set(code, region);
      }
    }
  }
  return map;
}

export function findRegionOptions(overseasRegions: FoodOverseasRegion[]): {
  china: Array<{ key: string; label: string; fullName: string; type: DishRegionType }>;
  overseas: Array<{ key: string; label: string; fullName: string; type: DishRegionType }>;
} {
  return {
    china: CHINA_PROVINCES.map((p) => ({
      key: makeCnRegionKey(p.adcode),
      label: p.shortName,
      fullName: p.name,
      type: 'cn_province' as const,
    })),
    overseas: overseasRegions
      .slice()
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'zh-CN'))
      .map((r) => ({
        key: makeOvRegionKey(r.id),
        label: r.name,
        fullName: r.name,
        type: 'overseas' as const,
      })),
  };
}

export function countDishesInOverseasRegion(
  regionId: string,
  dishRegions: FoodDishRegion[]
): number {
  const key = makeOvRegionKey(regionId);
  const set = new Set<string>();
  for (const rel of dishRegions) {
    if (rel.region_key === key) set.add(rel.dish_id);
  }
  return set.size;
}
