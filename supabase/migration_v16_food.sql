-- 先执行 v11。每次操作按房间串行提交，Realtime 只需订阅一行版本号。
BEGIN;

CREATE TABLE IF NOT EXISTS public.food_map_revisions (
  room_id VARCHAR(4) PRIMARY KEY REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  revision BIGINT NOT NULL DEFAULT 0,
  dish_id UUID -- NULL 表示导入或大区变更，需要完整刷新
);
ALTER TABLE public.food_map_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.food_map_revisions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.food_map_revisions TO authenticated;
DROP POLICY IF EXISTS food_revision_read ON public.food_map_revisions;
CREATE POLICY food_revision_read ON public.food_map_revisions FOR SELECT TO authenticated
  USING (public.is_food_room_member(room_id));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
    AND schemaname = 'public' AND tablename = 'food_map_revisions') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.food_map_revisions;
  END IF;
END $$;

-- 单页同一快照，每张表至多 250 行。翻页前客户端比对版本，避免多人编辑时漏导。
CREATE OR REPLACE FUNCTION public.read_food_map_page(
  p_room_id text, p_known_revision bigint DEFAULT NULL, p_page integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  v_revision bigint;
  v_dish_id uuid;
  v_offset bigint := p_page::bigint * 250;
BEGIN
  IF NOT public.is_food_room_member(p_room_id) THEN RAISE EXCEPTION '当前账号未加入该房间'; END IF;
  IF p_page IS NULL OR p_page < 0 THEN RAISE EXCEPTION '美食地图页码不正确'; END IF;
  SELECT revision, dish_id INTO v_revision, v_dish_id
    FROM public.food_map_revisions WHERE room_id = p_room_id;
  v_revision := coalesce(v_revision, 0);
  IF v_revision = p_known_revision THEN
    RETURN jsonb_build_object('revision', v_revision, 'unchanged', true);
  END IF;
  IF p_known_revision IS DISTINCT FROM v_revision - 1 THEN v_dish_id := NULL; END IF;

  RETURN jsonb_build_object(
    'revision', v_revision, 'dishId', v_dish_id,
    'overseasRegions', coalesce((SELECT jsonb_agg(t) FROM (
      SELECT * FROM public.food_overseas_regions WHERE room_id = p_room_id AND v_dish_id IS NULL
      ORDER BY id LIMIT 250 OFFSET v_offset) t), '[]'::jsonb),
    'dishes', coalesce((SELECT jsonb_agg(t) FROM (
      SELECT * FROM public.food_dishes WHERE room_id = p_room_id AND (v_dish_id IS NULL OR id = v_dish_id)
      ORDER BY id LIMIT 250 OFFSET v_offset) t), '[]'::jsonb),
    'dishRegions', coalesce((SELECT jsonb_agg(t) FROM (
      SELECT * FROM public.food_dish_regions WHERE room_id = p_room_id AND (v_dish_id IS NULL OR dish_id = v_dish_id)
      ORDER BY id LIMIT 250 OFFSET v_offset) t), '[]'::jsonb),
    'shops', coalesce((SELECT jsonb_agg(t) FROM (
      SELECT * FROM public.food_shops WHERE room_id = p_room_id AND (v_dish_id IS NULL OR dish_id = v_dish_id)
      ORDER BY id LIMIT 250 OFFSET v_offset) t), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_food_change(
  p_room_id text, p_action text, p_body jsonb
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_revision bigint;
  v_dish_id uuid;
  v_id uuid := (p_body->>'id')::uuid;
  v_expected timestamptz := (p_body->>'expected')::timestamptz;
  v_dish public.food_dishes%ROWTYPE;
  v_shop public.food_shops%ROWTYPE;
  v_source text;
  v_target text;
  v_now timestamptz;
  v_author text := left(coalesce(p_body->>'author', ''), 64);
  v_codes text[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_food_room_member(p_room_id) THEN
    RAISE EXCEPTION '当前账号未加入该房间';
  END IF;
  PERFORM 1 FROM public.couple_rooms WHERE code = p_room_id
    AND (host_account_id = auth.uid() OR guest_account_id = auth.uid()) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间已变更，请重新进入'; END IF;
  v_now := clock_timestamp();
  SELECT coalesce((SELECT revision FROM public.food_map_revisions WHERE room_id = p_room_id), 0)
    INTO v_revision;

  IF p_action IN ('seed', 'merge', 'overwrite') THEN
    IF p_action = 'seed' THEN
      IF v_revision > 0 OR EXISTS (SELECT 1 FROM public.food_overseas_regions WHERE room_id = p_room_id)
        THEN RETURN v_revision; END IF;
    ELSE
      IF (p_body->>'revision')::bigint IS DISTINCT FROM v_revision THEN
        RAISE EXCEPTION '对方刚刚修改了美食地图，请刷新核对后再次确认导入';
      END IF;
      IF jsonb_typeof(p_body->'regions') IS DISTINCT FROM 'array'
        OR jsonb_typeof(p_body->'dishes') IS DISTINCT FROM 'array'
        OR jsonb_typeof(p_body->'links') IS DISTINCT FROM 'array'
        OR jsonb_typeof(p_body->'shops') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION '备份数据不完整';
      END IF;
    END IF;
    IF p_action = 'overwrite' THEN
      IF jsonb_array_length(p_body->'dishes') = 0 AND EXISTS (
        SELECT 1 FROM public.food_dishes WHERE room_id = p_room_id
      ) THEN RAISE EXCEPTION '不能用空菜谱覆盖现有菜品'; END IF;
      DELETE FROM public.food_dishes WHERE room_id = p_room_id;
      DELETE FROM public.food_overseas_regions WHERE room_id = p_room_id;
    END IF;

    -- 合并仅增加新大区，保留原有归属。永不按外部备份的主键更新另一房间的行。
    INSERT INTO public.food_overseas_regions(id, room_id, name, country_codes, is_default, sort_order)
      SELECT r.id, p_room_id, r.name, r.country_codes, r.is_default, r.sort_order
      FROM jsonb_populate_recordset(NULL::public.food_overseas_regions, p_body->'regions') r;
    IF p_action <> 'seed' THEN
      INSERT INTO public.food_dishes(id, room_id, name, category, tags, description, image_url, guide_url,
        created_by_name, updated_by_name, created_at, updated_at)
        SELECT d.id, p_room_id, d.name, d.category, d.tags, d.description, d.image_url, d.guide_url,
          d.created_by_name, d.updated_by_name, d.created_at, d.updated_at
        FROM jsonb_populate_recordset(NULL::public.food_dishes, p_body->'dishes') d;
      INSERT INTO public.food_dish_regions(id, room_id, dish_id, region_type, region_key)
        SELECT r.id, p_room_id, r.dish_id, r.region_type, r.region_key
        FROM jsonb_populate_recordset(NULL::public.food_dish_regions, p_body->'links') r;
      INSERT INTO public.food_shops(id, room_id, dish_id, name, status, rating, avg_price, region_key, city,
        must_order, avoid_note, review, link_url, visited_at, source, created_by_name, updated_by_name, created_at, updated_at)
        SELECT s.id, p_room_id, s.dish_id, s.name, s.status, s.rating, s.avg_price, s.region_key, s.city,
          s.must_order, s.avoid_note, s.review, s.link_url, s.visited_at, s.source,
          s.created_by_name, s.updated_by_name, s.created_at, s.updated_at
        FROM jsonb_populate_recordset(NULL::public.food_shops, p_body->'shops') s;
      IF EXISTS (
        SELECT 1 FROM (
          SELECT dish_id FROM public.food_dish_regions WHERE room_id = p_room_id
          UNION ALL SELECT dish_id FROM public.food_shops WHERE room_id = p_room_id
        ) a WHERE NOT EXISTS (
          SELECT 1 FROM public.food_dishes WHERE id = a.dish_id AND room_id = p_room_id
        )
      ) THEN RAISE EXCEPTION '备份中存在不属于该房间的菜品关联'; END IF;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.food_overseas_regions r, unnest(r.country_codes) c
      WHERE r.room_id = p_room_id GROUP BY c HAVING count(*) > 1
    ) THEN RAISE EXCEPTION '同一国家不能归属多个海外大区'; END IF;

  ELSIF p_action IN ('create_dish', 'edit_dish', 'append_regions') THEN
    v_dish_id := v_id;
    IF coalesce(jsonb_array_length(p_body->'links'), 0) = 0 THEN RAISE EXCEPTION '请至少选择一个地区'; END IF;
    IF p_action = 'append_regions' THEN
      UPDATE public.food_dishes SET updated_by_name = v_author, updated_at = v_now
        WHERE id = v_dish_id AND room_id = p_room_id;
      IF NOT FOUND THEN RAISE EXCEPTION '菜品已不存在'; END IF;
    ELSE
      v_dish := jsonb_populate_record(NULL::public.food_dishes, p_body->'dish');
      IF p_action = 'create_dish' THEN
        INSERT INTO public.food_dishes(id, room_id, name, category, tags, description, image_url, guide_url,
          created_by_name, updated_by_name, created_at, updated_at)
          VALUES (v_dish_id, p_room_id, v_dish.name, v_dish.category, v_dish.tags, v_dish.description,
            v_dish.image_url, v_dish.guide_url, v_author, v_author, v_now, v_now);
        IF p_body->'shop' IS NOT NULL THEN
          v_shop := jsonb_populate_record(NULL::public.food_shops, p_body->'shop');
          INSERT INTO public.food_shops(id, room_id, dish_id, name, status, rating, avg_price, region_key, city,
            review, created_by_name, updated_by_name, created_at, updated_at)
            VALUES (v_shop.id, p_room_id, v_dish_id, v_shop.name, v_shop.status, v_shop.rating, v_shop.avg_price,
              v_shop.region_key, v_shop.city, v_shop.review, v_author, v_author, v_now, v_now);
        END IF;
      ELSE
        UPDATE public.food_dishes SET name = v_dish.name, category = v_dish.category, tags = v_dish.tags,
          description = v_dish.description, image_url = v_dish.image_url, guide_url = v_dish.guide_url,
          updated_by_name = v_author, updated_at = v_now
          WHERE id = v_dish_id AND room_id = p_room_id AND updated_at = v_expected;
        IF NOT FOUND THEN RAISE EXCEPTION '菜品已变更，请重新打开并核对'; END IF;
        DELETE FROM public.food_dish_regions WHERE dish_id = v_dish_id AND room_id = p_room_id
          AND region_key NOT IN (SELECT value->>'region_key' FROM jsonb_array_elements(p_body->'links'));
      END IF;
    END IF;
    INSERT INTO public.food_dish_regions(id, room_id, dish_id, region_type, region_key)
      SELECT r.id, p_room_id, v_dish_id, r.region_type, r.region_key
      FROM jsonb_populate_recordset(NULL::public.food_dish_regions, p_body->'links') r
      ON CONFLICT (dish_id, region_key) DO NOTHING;

  ELSIF p_action = 'delete_dish' THEN
    v_dish_id := v_id;
    DELETE FROM public.food_dishes WHERE room_id = p_room_id AND id = v_id AND updated_at = v_expected;
    IF NOT FOUND THEN RAISE EXCEPTION '菜品已变更，请核对后重试'; END IF;

  ELSIF p_action IN ('create_shop', 'edit_shop', 'shop_status', 'delete_shop') THEN
    v_dish_id := (p_body->>'dishId')::uuid;
    UPDATE public.food_dishes SET updated_by_name = v_author, updated_at = v_now
      WHERE room_id = p_room_id AND id = v_dish_id;
    IF NOT FOUND THEN RAISE EXCEPTION '菜品已不存在'; END IF;
    IF p_action = 'shop_status' THEN
      UPDATE public.food_shops SET status = p_body->>'status', updated_by_name = v_author, updated_at = v_now
        WHERE id = v_id AND room_id = p_room_id AND dish_id = v_dish_id AND updated_at = v_expected;
    ELSIF p_action = 'delete_shop' THEN
      DELETE FROM public.food_shops WHERE id = v_id AND room_id = p_room_id AND dish_id = v_dish_id AND updated_at = v_expected;
    ELSE
      v_shop := jsonb_populate_record(NULL::public.food_shops, p_body->'shop');
      IF p_action = 'create_shop' THEN
        INSERT INTO public.food_shops(id, room_id, dish_id, name, status, rating, avg_price, region_key, city,
          must_order, avoid_note, review, link_url, visited_at, source, created_by_name, updated_by_name, created_at, updated_at)
          VALUES (v_id, p_room_id, v_dish_id, v_shop.name, v_shop.status, v_shop.rating, v_shop.avg_price,
            v_shop.region_key, v_shop.city, v_shop.must_order, v_shop.avoid_note, v_shop.review, v_shop.link_url,
            v_shop.visited_at, v_shop.source, v_author, v_author, v_now, v_now);
      ELSE
        UPDATE public.food_shops SET name = v_shop.name, status = v_shop.status, rating = v_shop.rating,
          avg_price = v_shop.avg_price, region_key = v_shop.region_key, city = v_shop.city, must_order = v_shop.must_order,
          avoid_note = v_shop.avoid_note, review = v_shop.review, link_url = v_shop.link_url, visited_at = v_shop.visited_at,
          source = v_shop.source, updated_by_name = v_author, updated_at = v_now
          WHERE id = v_id AND room_id = p_room_id AND dish_id = v_dish_id AND updated_at = v_expected;
      END IF;
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION '店铺已变更，请重新打开并核对'; END IF;

  ELSIF p_action IN ('create_region', 'edit_region') THEN
    v_codes := ARRAY(SELECT DISTINCT value FROM jsonb_array_elements_text(p_body->'codes'));
    IF nullif(trim(p_body->>'name'), '') IS NULL THEN RAISE EXCEPTION '请填写大区名称'; END IF;
    UPDATE public.food_overseas_regions r SET updated_at = v_now,
      country_codes = ARRAY(SELECT c FROM unnest(r.country_codes) c WHERE c <> ALL(v_codes))
      WHERE r.room_id = p_room_id AND r.id <> v_id AND r.country_codes && v_codes;
    IF p_action = 'create_region' THEN
      INSERT INTO public.food_overseas_regions(id, room_id, name, country_codes, sort_order, updated_at)
        VALUES (v_id, p_room_id, trim(p_body->>'name'), v_codes,
          (SELECT coalesce(max(sort_order), 0) + 1 FROM public.food_overseas_regions WHERE room_id = p_room_id), v_now);
    ELSE
      UPDATE public.food_overseas_regions SET name = trim(p_body->>'name'), country_codes = v_codes, updated_at = v_now
        WHERE room_id = p_room_id AND id = v_id AND updated_at = v_expected;
      IF NOT FOUND THEN RAISE EXCEPTION '大区已变更，请重新打开并核对'; END IF;
    END IF;

  ELSIF p_action = 'delete_region' THEN
    v_source := 'ov:' || v_id::text;
    v_target := 'ov:' || (p_body->>'target')::uuid::text;
    IF v_target IS NOT NULL AND (v_source = v_target OR NOT EXISTS (
      SELECT 1 FROM public.food_overseas_regions WHERE room_id = p_room_id AND id = (p_body->>'target')::uuid
    )) THEN RAISE EXCEPTION '请选择有效的转移大区'; END IF;
    IF v_target IS NULL AND (
      EXISTS (SELECT 1 FROM public.food_dish_regions WHERE room_id = p_room_id AND region_key = v_source)
      OR EXISTS (SELECT 1 FROM public.food_shops WHERE room_id = p_room_id AND region_key = v_source)
    ) THEN RAISE EXCEPTION '仍有关联菜品或店铺，请选择转移大区'; END IF;
    UPDATE public.food_dishes SET updated_at = v_now WHERE room_id = p_room_id AND id IN (
      SELECT dish_id FROM public.food_dish_regions WHERE room_id = p_room_id AND region_key = v_source
      UNION ALL SELECT dish_id FROM public.food_shops WHERE room_id = p_room_id AND region_key = v_source
    );
    DELETE FROM public.food_dish_regions src USING public.food_dish_regions dst
      WHERE src.room_id = p_room_id AND dst.room_id = p_room_id AND src.dish_id = dst.dish_id
        AND src.region_key = v_source AND dst.region_key = v_target;
    UPDATE public.food_dish_regions SET region_key = v_target WHERE room_id = p_room_id AND region_key = v_source;
    UPDATE public.food_shops SET region_key = v_target, updated_at = v_now WHERE room_id = p_room_id AND region_key = v_source;
    DELETE FROM public.food_overseas_regions WHERE room_id = p_room_id AND id = v_id AND updated_at = v_expected;
    IF NOT FOUND THEN RAISE EXCEPTION '大区已变更，请重新打开并核对'; END IF;
  ELSE
    RAISE EXCEPTION '无法识别的美食地图操作';
  END IF;

  -- 区域标识是字符串，需额外检查才等效于外键。
  IF p_action IN ('create_dish', 'edit_dish', 'append_regions', 'create_shop', 'edit_shop', 'merge', 'overwrite')
    AND EXISTS (
      SELECT 1 FROM (
        SELECT region_key FROM public.food_dish_regions WHERE room_id = p_room_id AND (v_dish_id IS NULL OR dish_id = v_dish_id)
        UNION ALL SELECT region_key FROM public.food_shops WHERE room_id = p_room_id AND (v_dish_id IS NULL OR dish_id = v_dish_id)
      ) x WHERE x.region_key LIKE 'ov:%' AND NOT EXISTS (
        SELECT 1 FROM public.food_overseas_regions WHERE room_id = p_room_id AND 'ov:' || id::text = x.region_key
      )
    ) THEN RAISE EXCEPTION '海外大区不存在或已被删除，请重新选择'; END IF;

  INSERT INTO public.food_map_revisions(room_id, revision, dish_id) VALUES (p_room_id, v_revision + 1, v_dish_id)
    ON CONFLICT (room_id) DO UPDATE SET revision = excluded.revision, dish_id = excluded.dish_id;
  RETURN v_revision + 1;
END;
$$;

-- 所有写操作经过一个事务，避免旧页面分步骤覆盖数据或跳过通知。
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.food_dishes, public.food_dish_regions,
  public.food_shops, public.food_overseas_regions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.read_food_map_page(text, bigint, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.apply_food_change(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.read_food_map_page(text, bigint, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.apply_food_change(text, text, jsonb) TO authenticated;
COMMIT;
