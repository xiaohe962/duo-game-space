export type FoodCategory =
  | '正餐'
  | '小吃'
  | '主食面点'
  | '烧烤火锅'
  | '甜品饮品'
  | '特产伴手礼'
  | '其他';

export type ShopStatus = 'want' | 'eaten' | 'avoid';

export type DishRegionType = 'cn_province' | 'overseas';

export type FoodStatusFilter = 'all' | ShopStatus | 'no_shop';

export type FoodSortBy = 'updated' | 'rating' | 'price';

export type DrawerSnap = 'collapsed' | 'half' | 'full';

export interface FoodOverseasRegion {
  id: string;
  room_id: string;
  name: string;
  country_codes: string[];
  is_default: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface FoodDish {
  id: string;
  room_id: string;
  name: string;
  category: FoodCategory | null;
  tags: string[];
  description: string | null;
  image_url: string | null;
  guide_url: string | null;
  created_by_name: string;
  updated_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface FoodDishRegion {
  id: string;
  room_id: string;
  dish_id: string;
  region_type: DishRegionType;
  region_key: string; // 'cn:<adcode>' or 'ov:<region_id>'
  created_at: string;
}

export interface FoodShop {
  id: string;
  room_id: string;
  dish_id: string;
  name: string;
  status: ShopStatus;
  rating: number | null; // 0 ~ 10, 1 decimal
  avg_price: number | null;
  region_key: string | null;
  city: string | null;
  must_order: string | null;
  avoid_note: string | null;
  review: string | null;
  link_url: string | null;
  visited_at: string | null; // YYYY-MM-DD
  source: string | null;
  created_by_name: string;
  updated_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface FoodDataset {
  revision?: number;
  overseasRegions: FoodOverseasRegion[];
  dishes: FoodDish[];
  dishRegions: FoodDishRegion[];
  shops: FoodShop[];
}

export interface EnrichedDish extends FoodDish {
  regionKeys: string[];
  regions: FoodDishRegion[];
  shops: FoodShop[];
  filteredShops: FoodShop[];
  statusCounts: Record<ShopStatus, number>;
  maxRating: number | null;
  minPrice: number | null;
  latestActivityAt: string;
}

export interface FoodFilterState {
  search: string;
  regionKey: string | null; // 'cn:<adcode>', 'ov:<id>', 'cn:__all__', or null
  city: string | null;
  status: FoodStatusFilter;
  category: FoodCategory | 'all';
  sortBy: FoodSortBy;
}

export interface FoodBackupPayload {
  app: 'duospace-food-map';
  version: 1;
  exported_at: string;
  room_id?: string;
  data: {
    overseas_regions: Array<{
      id: string;
      name: string;
      country_codes: string[];
      is_default: boolean;
      sort_order: number;
    }>;
    dishes: Array<{
      id: string;
      name: string;
      category: FoodCategory | null;
      tags: string[];
      description: string | null;
      image_url: string | null;
      guide_url: string | null;
      created_by_name: string;
      updated_by_name: string;
      created_at?: string;
      updated_at?: string;
    }>;
    dish_regions: Array<{
      dish_id: string;
      region_type: DishRegionType;
      region_key: string;
    }>;
    shops: Array<{
      id: string;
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
      created_by_name: string;
      updated_by_name: string;
      created_at?: string;
      updated_at?: string;
    }>;
  };
}
