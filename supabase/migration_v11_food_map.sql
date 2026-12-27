-- ========================================================
-- DUOSPACE v11: 独立「美食地图」模块数据库迁移脚本
-- 执行前提：已执行 migration_v8_accounts_and_match_codes.sql
-- 特点：
--   1. 完全独立于资产系统（喵喵币 / 喵喵卡 / 小红花）
--   2. 基于 couple_rooms.code (room_id) + auth.uid() 严格房间隔离
--   3. 4 张核心表均启用 RLS、索引、REPLICA IDENTITY FULL 与 Realtime 推送
--   4. 幂等安全，可重复执行
-- ========================================================

-- 0. 房间成员鉴权辅助函数（供 RLS 策略复用，避免重复子查询）
CREATE OR REPLACE FUNCTION public.is_food_room_member(p_room_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.couple_rooms r
    WHERE r.code = p_room_id
      AND (r.host_account_id = auth.uid() OR r.guest_account_id = auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION public.is_food_room_member(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_food_room_member(text) TO authenticated;

-- 1. 海外大区表
CREATE TABLE IF NOT EXISTS public.food_overseas_regions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  name VARCHAR(64) NOT NULL,
  country_codes TEXT[] NOT NULL DEFAULT '{}',
  is_default BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_food_overseas_regions_room_name UNIQUE (room_id, name)
);

CREATE INDEX IF NOT EXISTS idx_food_overseas_regions_room_sort
  ON public.food_overseas_regions (room_id, sort_order, created_at);

-- 2. 菜品百科层
CREATE TABLE IF NOT EXISTS public.food_dishes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL CHECK (length(trim(name)) > 0),
  category VARCHAR(32) CHECK (
    category IS NULL OR category IN ('正餐', '小吃', '主食面点', '烧烤火锅', '甜品饮品', '特产伴手礼', '其他')
  ),
  tags TEXT[] NOT NULL DEFAULT '{}',
  description TEXT,
  image_url TEXT,
  guide_url TEXT,
  created_by_name VARCHAR(64) NOT NULL DEFAULT '',
  updated_by_name VARCHAR(64) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_food_dishes_room_updated
  ON public.food_dishes (room_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_food_dishes_room_name_lower
  ON public.food_dishes (room_id, lower(trim(name)));

-- 3. 菜品 <-> 地区关联表（支持一菜多地：region_key 为 'cn:<adcode>' 或 'ov:<region_id>'）
CREATE TABLE IF NOT EXISTS public.food_dish_regions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  dish_id UUID NOT NULL REFERENCES public.food_dishes(id) ON DELETE CASCADE,
  region_type VARCHAR(16) NOT NULL CHECK (region_type IN ('cn_province', 'overseas')),
  region_key VARCHAR(64) NOT NULL CHECK (length(trim(region_key)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_food_dish_regions_dish_region UNIQUE (dish_id, region_key)
);

CREATE INDEX IF NOT EXISTS idx_food_dish_regions_room_region
  ON public.food_dish_regions (room_id, region_key);

CREATE INDEX IF NOT EXISTS idx_food_dish_regions_dish
  ON public.food_dish_regions (dish_id);

-- 4. 店铺体验层（随菜品级联删除，status 默认 eaten）
CREATE TABLE IF NOT EXISTS public.food_shops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  dish_id UUID NOT NULL REFERENCES public.food_dishes(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL CHECK (length(trim(name)) > 0),
  status VARCHAR(16) NOT NULL DEFAULT 'eaten' CHECK (status IN ('want', 'eaten', 'avoid')),
  rating NUMERIC(3,1) CHECK (rating IS NULL OR (rating >= 0 AND rating <= 10)),
  avg_price NUMERIC(10,2) CHECK (avg_price IS NULL OR avg_price >= 0),
  region_key VARCHAR(64),
  city VARCHAR(64),
  must_order TEXT,
  avoid_note TEXT,
  review TEXT,
  link_url TEXT,
  visited_at DATE,
  source VARCHAR(120),
  created_by_name VARCHAR(64) NOT NULL DEFAULT '',
  updated_by_name VARCHAR(64) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_food_shops_room_status
  ON public.food_shops (room_id, status);

CREATE INDEX IF NOT EXISTS idx_food_shops_room_region_city
  ON public.food_shops (room_id, region_key, city);

CREATE INDEX IF NOT EXISTS idx_food_shops_dish
  ON public.food_shops (dish_id);

-- 5. 启用 RLS 并配置 authenticated 房间成员读写策略
ALTER TABLE public.food_overseas_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_dishes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_dish_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_shops ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_overseas_regions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_dishes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_dish_regions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_shops TO authenticated;

-- food_overseas_regions policies
DROP POLICY IF EXISTS "food_overseas_regions_select" ON public.food_overseas_regions;
DROP POLICY IF EXISTS "food_overseas_regions_insert" ON public.food_overseas_regions;
DROP POLICY IF EXISTS "food_overseas_regions_update" ON public.food_overseas_regions;
DROP POLICY IF EXISTS "food_overseas_regions_delete" ON public.food_overseas_regions;

CREATE POLICY "food_overseas_regions_select" ON public.food_overseas_regions
  FOR SELECT TO authenticated USING (public.is_food_room_member(room_id));
CREATE POLICY "food_overseas_regions_insert" ON public.food_overseas_regions
  FOR INSERT TO authenticated WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_overseas_regions_update" ON public.food_overseas_regions
  FOR UPDATE TO authenticated USING (public.is_food_room_member(room_id)) WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_overseas_regions_delete" ON public.food_overseas_regions
  FOR DELETE TO authenticated USING (public.is_food_room_member(room_id));

-- food_dishes policies
DROP POLICY IF EXISTS "food_dishes_select" ON public.food_dishes;
DROP POLICY IF EXISTS "food_dishes_insert" ON public.food_dishes;
DROP POLICY IF EXISTS "food_dishes_update" ON public.food_dishes;
DROP POLICY IF EXISTS "food_dishes_delete" ON public.food_dishes;

CREATE POLICY "food_dishes_select" ON public.food_dishes
  FOR SELECT TO authenticated USING (public.is_food_room_member(room_id));
CREATE POLICY "food_dishes_insert" ON public.food_dishes
  FOR INSERT TO authenticated WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_dishes_update" ON public.food_dishes
  FOR UPDATE TO authenticated USING (public.is_food_room_member(room_id)) WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_dishes_delete" ON public.food_dishes
  FOR DELETE TO authenticated USING (public.is_food_room_member(room_id));

-- food_dish_regions policies
DROP POLICY IF EXISTS "food_dish_regions_select" ON public.food_dish_regions;
DROP POLICY IF EXISTS "food_dish_regions_insert" ON public.food_dish_regions;
DROP POLICY IF EXISTS "food_dish_regions_update" ON public.food_dish_regions;
DROP POLICY IF EXISTS "food_dish_regions_delete" ON public.food_dish_regions;

CREATE POLICY "food_dish_regions_select" ON public.food_dish_regions
  FOR SELECT TO authenticated USING (public.is_food_room_member(room_id));
CREATE POLICY "food_dish_regions_insert" ON public.food_dish_regions
  FOR INSERT TO authenticated WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_dish_regions_update" ON public.food_dish_regions
  FOR UPDATE TO authenticated USING (public.is_food_room_member(room_id)) WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_dish_regions_delete" ON public.food_dish_regions
  FOR DELETE TO authenticated USING (public.is_food_room_member(room_id));

-- food_shops policies
DROP POLICY IF EXISTS "food_shops_select" ON public.food_shops;
DROP POLICY IF EXISTS "food_shops_insert" ON public.food_shops;
DROP POLICY IF EXISTS "food_shops_update" ON public.food_shops;
DROP POLICY IF EXISTS "food_shops_delete" ON public.food_shops;

CREATE POLICY "food_shops_select" ON public.food_shops
  FOR SELECT TO authenticated USING (public.is_food_room_member(room_id));
CREATE POLICY "food_shops_insert" ON public.food_shops
  FOR INSERT TO authenticated WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_shops_update" ON public.food_shops
  FOR UPDATE TO authenticated USING (public.is_food_room_member(room_id)) WITH CHECK (public.is_food_room_member(room_id));
CREATE POLICY "food_shops_delete" ON public.food_shops
  FOR DELETE TO authenticated USING (public.is_food_room_member(room_id));

-- 6. 开启 Realtime 同步与 REPLICA IDENTITY FULL（保障 DELETE/UPDATE 带完整 old 行以供 room_id 过滤）
ALTER TABLE public.food_overseas_regions REPLICA IDENTITY FULL;
ALTER TABLE public.food_dishes REPLICA IDENTITY FULL;
ALTER TABLE public.food_dish_regions REPLICA IDENTITY FULL;
ALTER TABLE public.food_shops REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'food_overseas_regions',
    'food_dishes',
    'food_dish_regions',
    'food_shops'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END$$;
