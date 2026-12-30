-- DuoSpace v15. Requires v10, v11, both v12 migrations, v13 and v14.
-- Apply before the new static export. Private channels require authenticated Realtime.
BEGIN;

CREATE OR REPLACE FUNCTION public.duo_slot_id(p_pair_code text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN r.host_account_id = auth.uid() THEN 'pair_' || r.code || '_host'
    WHEN r.guest_account_id = auth.uid() THEN 'pair_' || r.code || '_guest'
  END
  FROM public.couple_rooms r WHERE r.code = p_pair_code;
$$;

CREATE OR REPLACE FUNCTION public.duo_is_member(p_pair_code text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_pair_room_member(p_pair_code);
$$;

REVOKE ALL ON FUNCTION public.duo_slot_id(text), public.duo_is_member(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.duo_slot_id(text), public.duo_is_member(text) TO authenticated;

-- Replace broad legacy policies. Later migrations may further restrict game writes/columns.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['couple_posts', 'post_reactions', 'badge_balances', 'badge_logs',
    'guess_sessions', 'guess_questions', 'guess_records', 'draw_sessions', 'draw_messages']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Allow public read-write for ' || t, t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', t);
    EXECUTE format('DROP POLICY IF EXISTS duo_member ON public.%I', t);
    IF t IN ('couple_posts', 'post_reactions', 'badge_balances', 'badge_logs') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t);
      EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
      EXECUTE format('CREATE POLICY duo_member ON public.%I FOR SELECT TO authenticated USING (public.duo_is_member(pair_code))', t);
    ELSE
      EXECUTE format('CREATE POLICY duo_member ON public.%I FOR ALL TO authenticated USING (public.duo_is_member(pair_code)) WITH CHECK (public.duo_is_member(pair_code))', t);
    END IF;
  END LOOP;
END $$;

-- Quoting a message must never make the reply disappear when its parent is deleted.
ALTER TABLE public.couple_posts DROP CONSTRAINT IF EXISTS couple_posts_parent_id_fkey;
ALTER TABLE public.couple_posts ADD CONSTRAINT couple_posts_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES public.couple_posts(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.duo_post_in_room(p_post_id uuid, p_pair_code text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.duo_is_member(p_pair_code) AND EXISTS (
    SELECT 1 FROM public.couple_posts WHERE id = p_post_id AND pair_code = p_pair_code
  );
$$;
REVOKE ALL ON FUNCTION public.duo_post_in_room(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.duo_post_in_room(uuid,text) TO authenticated;

GRANT INSERT(id, pair_code, author_id, author_nickname, content, image_url, mood, parent_id, post_type, meta)
  ON public.couple_posts TO authenticated;
GRANT INSERT(id, pair_code, post_id, user_id, user_nickname, emoji)
  ON public.post_reactions TO authenticated;
GRANT DELETE ON public.couple_posts, public.post_reactions TO authenticated;
DROP POLICY IF EXISTS duo_post_add ON public.couple_posts;
CREATE POLICY duo_post_add ON public.couple_posts FOR INSERT TO authenticated WITH CHECK (
  author_id = public.duo_slot_id(pair_code)
  AND (parent_id IS NULL OR public.duo_post_in_room(parent_id, pair_code))
  AND (image_url IS NULL OR octet_length(image_url) <= 8192)
);
DROP POLICY IF EXISTS duo_post_remove ON public.couple_posts;
CREATE POLICY duo_post_remove ON public.couple_posts FOR DELETE TO authenticated
  USING (author_id = public.duo_slot_id(pair_code));
DROP POLICY IF EXISTS duo_reaction_add ON public.post_reactions;
CREATE POLICY duo_reaction_add ON public.post_reactions FOR INSERT TO authenticated WITH CHECK (
  user_id = public.duo_slot_id(pair_code) AND public.duo_post_in_room(post_id, pair_code)
);
DROP POLICY IF EXISTS duo_reaction_remove ON public.post_reactions;
CREATE POLICY duo_reaction_remove ON public.post_reactions FOR DELETE TO authenticated
  USING (user_id = public.duo_slot_id(pair_code));

DROP POLICY IF EXISTS "Public user_status access" ON public.user_status;
DROP POLICY IF EXISTS "Allow public read-write for user_status" ON public.user_status;
DROP POLICY IF EXISTS user_status_member_all ON public.user_status;
DROP POLICY IF EXISTS duo_status_read ON public.user_status;
CREATE POLICY duo_status_read ON public.user_status FOR SELECT TO authenticated
  USING (public.duo_is_member(pair_code) AND status_icon <> 'ai_config');
REVOKE ALL ON public.user_status FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_status TO authenticated;

-- Check-in status and its matching post succeed or fail together.
CREATE OR REPLACE FUNCTION public.duo_check_in(p_pair_code text, p_icon text, p_text text, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sender text;
  v_nick text;
  v_post public.couple_posts%ROWTYPE;
  v_status public.user_status%ROWTYPE;
BEGIN
  v_sender := public.duo_slot_id(p_pair_code);
  IF v_sender IS NULL OR p_id IS NULL OR COALESCE(length(trim(p_icon)),0) NOT BETWEEN 1 AND 32
     OR COALESCE(length(trim(p_text)),0) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION '请检查房间和打卡内容';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 15));
  SELECT * INTO v_post FROM public.couple_posts WHERE id = p_id;
  IF FOUND THEN
    IF v_post.pair_code <> p_pair_code OR v_post.author_id <> v_sender
       OR v_post.post_type IS DISTINCT FROM 'status' THEN
      RAISE EXCEPTION '该操作编号已使用';
    END IF;
    SELECT * INTO v_status FROM public.user_status WHERE user_id = v_sender AND pair_code = p_pair_code;
    RETURN jsonb_build_object('post',v_post,'status',v_status);
  END IF;
  SELECT nickname INTO v_nick FROM public.user_profiles WHERE id = auth.uid();
  INSERT INTO public.couple_posts (id,pair_code,author_id,author_nickname,content,mood,post_type)
  VALUES (p_id,p_pair_code,v_sender,v_nick,'打卡状态：' || p_icon || ' ' || p_text,p_icon,'status')
  RETURNING * INTO v_post;
  INSERT INTO public.user_status (user_id,pair_code,status_icon,status_text,updated_at)
  VALUES (v_sender,p_pair_code,p_icon,p_text,now())
  ON CONFLICT (user_id) DO UPDATE SET status_icon = EXCLUDED.status_icon,
    status_text = EXCLUDED.status_text, updated_at = EXCLUDED.updated_at
  RETURNING * INTO v_status;
  RETURN jsonb_build_object('post',v_post,'status',v_status);
END $$;
REVOKE ALL ON FUNCTION public.duo_check_in(text,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.duo_check_in(text,text,text,uuid) TO authenticated;

-- Both slot owners may grant/deduct to themselves or their partner as before.
-- The operation UUID is also the log key and can be replayed safely after a lost response.
REVOKE ALL ON FUNCTION public.increment_badge_balance(text,text,text,integer) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.adjust_badge(
  p_pair_code text, p_recipient text, p_badge_type text, p_delta integer,
  p_reason text, p_post_id uuid, p_operation_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.couple_rooms%ROWTYPE;
  v_sender text;
  v_sender_name text;
  v_recipient_name text;
  v_log public.badge_logs%ROWTYPE;
  v_balance public.badge_balances%ROWTYPE;
  v_change integer;
BEGIN
  SELECT * INTO r FROM public.couple_rooms WHERE code = p_pair_code
    AND auth.uid() IN (host_account_id, guest_account_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '请先加入房间'; END IF;
  v_sender := public.duo_slot_id(p_pair_code);
  v_sender_name := CASE WHEN auth.uid() = r.host_account_id THEN r.host_nickname ELSE r.guest_nickname END;
  IF p_recipient = 'pair_' || r.code || '_host' AND r.host_account_id IS NOT NULL THEN
    v_recipient_name := r.host_nickname;
  ELSIF p_recipient = 'pair_' || r.code || '_guest' AND r.guest_account_id IS NOT NULL THEN
    v_recipient_name := r.guest_nickname;
  ELSE
    RAISE EXCEPTION '对方尚未加入或已退出房间';
  END IF;
  IF p_operation_id IS NULL OR p_badge_type IS NULL OR p_badge_type NOT IN ('meow_coin','meow_card','flower')
    OR p_delta IS NULL OR p_delta = 0 OR abs(p_delta::bigint) > (CASE WHEN p_badge_type = 'meow_coin' THEN 1000000 ELSE 999 END)
    OR length(COALESCE(p_reason,'')) > 50 THEN
    RAISE EXCEPTION '请检查资产类别、数量或备注长度';
  END IF;
  SELECT * INTO v_log FROM public.badge_logs WHERE id = p_operation_id;
  IF FOUND THEN
    IF v_log.pair_code <> p_pair_code OR v_log.sender_id <> v_sender
       OR v_log.receiver_id <> p_recipient OR v_log.badge_type <> p_badge_type THEN
      RAISE EXCEPTION '该操作编号已使用';
    END IF;
    SELECT * INTO v_balance FROM public.badge_balances WHERE pair_code = p_pair_code
      AND user_id = p_recipient AND badge_type = p_badge_type;
    RETURN jsonb_build_object('balance',v_balance,'log',v_log);
  END IF;
  IF p_post_id IS NOT NULL AND NOT public.duo_post_in_room(p_post_id,p_pair_code) THEN
    RAISE EXCEPTION '关联的消息已不存在';
  END IF;
  INSERT INTO public.badge_balances(pair_code,user_id,badge_type,count)
  VALUES (p_pair_code,p_recipient,p_badge_type,0) ON CONFLICT DO NOTHING;
  SELECT * INTO v_balance FROM public.badge_balances WHERE pair_code = p_pair_code
    AND user_id = p_recipient AND badge_type = p_badge_type FOR UPDATE;
  v_change := GREATEST(-v_balance.count, p_delta);
  IF v_change = 0 THEN RAISE EXCEPTION '余额为零，没有可扣除的资产'; END IF;
  IF v_balance.count::bigint + v_change > 2147483647 THEN RAISE EXCEPTION '余额已达上限'; END IF;
  UPDATE public.badge_balances SET count = count + v_change, updated_at = clock_timestamp()
    WHERE pair_code = p_pair_code AND user_id = p_recipient AND badge_type = p_badge_type
    RETURNING * INTO v_balance;
  INSERT INTO public.badge_logs(id,pair_code,sender_id,sender_nickname,receiver_id,
    receiver_nickname,badge_type,delta,reason,post_id,created_at)
  VALUES (p_operation_id,p_pair_code,v_sender,v_sender_name,p_recipient,
    v_recipient_name,p_badge_type,v_change,p_reason,p_post_id,v_balance.updated_at)
  RETURNING * INTO v_log;
  RETURN jsonb_build_object('balance',v_balance,'log',v_log);
END $$;
REVOKE ALL ON FUNCTION public.adjust_badge(text,text,text,integer,text,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_badge(text,text,text,integer,text,uuid,uuid) TO authenticated;

-- Existing images stay at their original paths. New clients exchange paths, never signed URLs.
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('chat-media','chat-media',false,2097152,ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;
DROP POLICY IF EXISTS "Allow public select on chat-media" ON storage.objects;
DROP POLICY IF EXISTS "Allow public insert on chat-media" ON storage.objects;
DROP POLICY IF EXISTS "Allow public update on chat-media" ON storage.objects;
DROP POLICY IF EXISTS "Allow public delete on chat-media" ON storage.objects;
DROP POLICY IF EXISTS duo_media_read ON storage.objects;
DROP POLICY IF EXISTS duo_media_upload ON storage.objects;
CREATE POLICY duo_media_read ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'chat-media' AND public.duo_is_member((storage.foldername(name))[1])
);
CREATE POLICY duo_media_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK (
  bucket_id = 'chat-media' AND public.duo_is_member((storage.foldername(name))[1])
  AND name ~ '^[0-9]{4}/[a-f0-9-]{36}/[0-9]+[.]jpg$'
);

-- Realtime Authorization. All game pages share this authenticated room topic.
DROP POLICY IF EXISTS duo_realtime_receive ON realtime.messages;
DROP POLICY IF EXISTS duo_realtime_send ON realtime.messages;
CREATE POLICY duo_realtime_receive ON realtime.messages FOR SELECT TO authenticated USING (
  extension IN ('broadcast','presence') AND realtime.topic() ~ '^duo_room_[0-9]{4}$'
  AND public.duo_is_member(right(realtime.topic(),4))
);
CREATE POLICY duo_realtime_send ON realtime.messages FOR INSERT TO authenticated WITH CHECK (
  extension IN ('broadcast','presence') AND realtime.topic() ~ '^duo_room_[0-9]{4}$'
  AND public.duo_is_member(right(realtime.topic(),4))
);

-- No key with unknown ownership should become visible to the next pair. An existing
-- member can still explicitly clear an old configuration or submit a new personal key.
ALTER POLICY room_ai_configs_select ON public.room_ai_configs USING (
  public.duo_is_member(pair_code) AND EXISTS (
    SELECT 1 FROM public.couple_rooms r WHERE r.code = room_ai_configs.pair_code
      AND room_ai_configs.owner_account_id IN (r.host_account_id, r.guest_account_id)
  )
);
ALTER POLICY room_ai_configs_insert ON public.room_ai_configs
  WITH CHECK (public.duo_is_member(pair_code) AND owner_account_id = auth.uid());
ALTER POLICY room_ai_configs_update ON public.room_ai_configs
  USING (public.duo_is_member(pair_code))
  WITH CHECK (public.duo_is_member(pair_code) AND owner_account_id = auth.uid());

-- An old v12 config with no current owner is hidden by SELECT RLS, so a normal
-- upsert cannot reach it. Replace only that invalid row on an explicit new save.
CREATE OR REPLACE FUNCTION public.duo_replace_unowned_config()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.owner_account_id = auth.uid() AND public.duo_is_member(NEW.pair_code) THEN
    DELETE FROM public.room_ai_configs c WHERE c.pair_code = NEW.pair_code
      AND NOT EXISTS (
        SELECT 1 FROM public.couple_rooms r WHERE r.code = c.pair_code
        AND c.owner_account_id IN (r.host_account_id, r.guest_account_id)
      );
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.duo_replace_unowned_config() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_duo_replace_unowned_config ON public.room_ai_configs;
CREATE TRIGGER trg_duo_replace_unowned_config BEFORE INSERT ON public.room_ai_configs
FOR EACH ROW EXECUTE FUNCTION public.duo_replace_unowned_config();

CREATE OR REPLACE FUNCTION public.cleanup_room_ai_config_on_leave()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- The v12 deferred trigger sees the final binding, including after role restoration.
  DELETE FROM public.room_ai_configs c WHERE c.pair_code = NEW.code
    AND NOT EXISTS (
      SELECT 1 FROM public.couple_rooms r WHERE r.code = NEW.code
        AND c.owner_account_id IN (r.host_account_id, r.guest_account_id)
    );
  RETURN NEW;
END $$;

-- Lone players can use the lobby before the first pairing. Preserve their work too.
CREATE OR REPLACE FUNCTION public._room_has_history(p_room_code text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.couple_posts WHERE pair_code = p_room_code)
      OR EXISTS (SELECT 1 FROM public.badge_balances WHERE pair_code = p_room_code)
      OR EXISTS (SELECT 1 FROM public.badge_logs WHERE pair_code = p_room_code)
      OR EXISTS (SELECT 1 FROM public.guess_sessions WHERE pair_code = p_room_code)
      OR EXISTS (SELECT 1 FROM public.draw_sessions WHERE pair_code = p_room_code)
    OR EXISTS (SELECT 1 FROM public.food_dishes WHERE room_id = p_room_code)
    OR EXISTS (SELECT 1 FROM public.food_overseas_regions WHERE room_id = p_room_code AND (NOT is_default OR updated_at <> created_at))
    OR EXISTS (SELECT 1 FROM public.turtle_soup_sessions WHERE room_code = p_room_code)
    OR EXISTS (SELECT 1 FROM public.turtle_soup_custom_puzzles WHERE room_code = p_room_code)
    OR EXISTS (SELECT 1 FROM public.sync_match_sessions WHERE room_code = p_room_code)
    OR EXISTS (SELECT 1 FROM public.sync_match_custom_prompts WHERE room_code = p_room_code)
    OR EXISTS (SELECT 1 FROM public.sync_match_played_history WHERE room_code = p_room_code)
      OR EXISTS (SELECT 1 FROM public.fold_story_sessions WHERE room_code = p_room_code);
END $$;

CREATE OR REPLACE FUNCTION public.leave_current_room()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.user_profiles%ROWTYPE;
  v_room public.couple_rooms%ROWTYPE;
  v_left_codes text[] := ARRAY[]::text[];
  v_last_role text := NULL;
  v_last_result text := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '请先登录');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text, 15));
  v_profile := public._ensure_user_profile(v_uid);

  FOR v_room IN
    SELECT * FROM public.couple_rooms
    WHERE host_account_id = v_uid OR guest_account_id = v_uid
    ORDER BY (CASE WHEN status = 'paired' THEN 0 WHEN status = 'waiting' THEN 1 ELSE 2 END), updated_at DESC
    FOR UPDATE
  LOOP
    v_last_role := CASE WHEN v_room.host_account_id = v_uid THEN 'host' ELSE 'guest' END;
    v_last_result := public._detach_account_from_room(v_room.code, v_uid, true);
    v_left_codes := array_append(v_left_codes, v_room.code);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'profile', to_jsonb(v_profile),
    'room', NULL,
    'role', NULL,
    'user_id', NULL,
    'active_match_code', NULL,
    'has_history', false,
    'ever_paired', false,
    'left_room_codes', to_jsonb(v_left_codes),
    'left_role', v_last_role,
    'detach_result', v_last_result,
    'server_now', now()
  );
END;
$$;

-- Restore missing historical slots only once, not on every login/reconnect.
CREATE OR REPLACE FUNCTION public.get_my_room_session()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.user_profiles%ROWTYPE;
  v_room public.couple_rooms%ROWTYPE;
  v_role text := NULL;
  v_user_id text := NULL;
  v_match_code text := NULL;
  v_match_expires timestamptz := NULL;
  v_has_history boolean := false;
  v_ever_paired boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '未登录');
  END IF;

  v_profile := public._ensure_user_profile(v_uid);

  SELECT * INTO v_room
  FROM public.couple_rooms
  WHERE host_account_id = v_uid OR guest_account_id = v_uid
  ORDER BY (CASE WHEN status = 'paired' THEN 0 WHEN status = 'waiting' THEN 1 ELSE 2 END), updated_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'profile', to_jsonb(v_profile),
      'room', NULL,
      'role', NULL,
      'user_id', NULL,
      'active_match_code', NULL,
      'has_history', false,
      'ever_paired', false,
      'server_now', now()
    );
  END IF;

  IF v_room.host_account_id = v_uid THEN
    v_role := 'host';
    v_user_id := v_room.host_user_id;
  ELSE
    v_role := 'guest';
    v_user_id := COALESCE(v_room.guest_user_id, 'pair_' || v_room.code || '_guest');
  END IF;

  IF v_room.status = 'paired' THEN
    INSERT INTO public.room_member_history(room_code,account_id,role)
    SELECT v_room.code, x.account_id, x.role
    FROM (VALUES (v_room.host_account_id,'host'), (v_room.guest_account_id,'guest')) AS x(account_id,role)
    WHERE x.account_id IS NOT NULL
    ON CONFLICT (room_code,account_id) DO NOTHING;
  END IF;
  IF v_role = 'host' AND v_room.status <> 'closed' AND v_room.guest_account_id IS NULL THEN
    SELECT match_code, expires_at INTO v_match_code, v_match_expires
    FROM public.room_match_codes
    WHERE room_code = v_room.code AND used_at IS NULL AND expires_at > now()
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  v_has_history := public._room_has_history(v_room.code);
  v_ever_paired := public._room_ever_paired(v_room.code);

  RETURN jsonb_build_object(
    'ok', true,
    'profile', to_jsonb(v_profile),
    'room', to_jsonb(v_room) - 'host_pin' - 'guest_pin',
    'role', v_role,
    'user_id', v_user_id,
    'active_match_code', CASE
      WHEN v_match_code IS NOT NULL AND v_match_expires IS NOT NULL THEN
        jsonb_build_object('code', v_match_code, 'expires_at', v_match_expires)
      ELSE NULL
    END,
    'has_history', v_has_history,
    'ever_paired', v_ever_paired,
    'server_now', now()
  );
END;
$$;

-- Never reuse a vacated guest slot for a stranger. A previous pair can be restored
-- by join_room_by_match_code using their two historical account IDs in either order.
CREATE OR REPLACE FUNCTION public.create_room_match_code()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.user_profiles%ROWTYPE;
  v_existing public.couple_rooms%ROWTYPE;
  v_room public.couple_rooms%ROWTYPE;
  v_found_room boolean := false;
  v_room_code text;
  v_match_code text;
  v_expires timestamptz;
  v_tries int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '请先登录');
  END IF;

  v_profile := public._ensure_user_profile(v_uid);

  PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text, 15));
  DELETE FROM public.room_match_codes WHERE expires_at <= now() OR used_at IS NOT NULL;

  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE host_account_id = v_uid OR guest_account_id = v_uid
    ORDER BY (CASE WHEN status = 'paired' THEN 0 WHEN status = 'waiting' THEN 1 ELSE 2 END), updated_at DESC
    FOR UPDATE
  LOOP
    IF v_existing.status = 'closed'
       OR (v_existing.host_account_id IS NULL AND v_existing.guest_account_id = v_uid) THEN
      PERFORM public._detach_account_from_room(v_existing.code, v_uid, true);
      CONTINUE;
    END IF;

    IF v_existing.status = 'paired' AND v_existing.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '您已在双人房间中，无法重复生成匹配码；如需重新匹配，请先点击「退出房间」',
        'profile', to_jsonb(v_profile),
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'has_history', public._room_has_history(v_existing.code),
        'ever_paired', public._room_ever_paired(v_existing.code),
        'server_now', now()
      );
    END IF;

    IF public._room_ever_paired(v_existing.code) OR v_existing.guest_user_id IS NOT NULL THEN
      PERFORM public._detach_account_from_room(v_existing.code, v_uid, true);
      CONTINUE;
    END IF;
    IF v_existing.host_account_id = v_uid AND NOT v_found_room THEN
      v_room := v_existing;
      v_found_room := true;
      DELETE FROM public.room_match_codes WHERE room_code = v_room.code;
    END IF;
  END LOOP;

  IF NOT v_found_room THEN
    -- A never-paired personal draft can be recovered by its original host.
    SELECT r.* INTO v_room FROM public.couple_rooms r
    JOIN public.room_member_history h ON h.room_code = r.code AND h.account_id = v_uid AND h.role = 'host'
    WHERE r.status = 'closed' AND r.host_account_id IS NULL AND r.guest_account_id IS NULL
      AND r.guest_user_id IS NULL AND NOT public._room_ever_paired(r.code)
      AND public._room_has_history(r.code)
    ORDER BY r.updated_at DESC LIMIT 1 FOR UPDATE OF r;
    IF FOUND THEN
      UPDATE public.couple_rooms SET host_account_id = v_uid, status = 'waiting',
        host_nickname = v_profile.nickname, updated_at = now() WHERE code = v_room.code
        RETURNING * INTO v_room;
      v_found_room := true;
    END IF;
  END IF;

  IF NOT v_found_room THEN
    LOOP
      v_tries := v_tries + 1;
      IF v_tries > 60 THEN RAISE EXCEPTION '分配房间失败，请稍后重试'; END IF;
      v_room_code := public._random_digits(4);
      -- Avoid handing old uploads (including abandoned attachments) to a different pair.
      IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'chat-media'
                 AND name LIKE v_room_code || '/%') THEN CONTINUE; END IF;
      INSERT INTO public.couple_rooms (
        code,status,host_user_id,host_nickname,host_pin,guest_pin,host_account_id
      ) VALUES (
        v_room_code,'waiting','pair_' || v_room_code || '_host',v_profile.nickname,NULL,NULL,v_uid
      ) ON CONFLICT (code) DO NOTHING RETURNING * INTO v_room;
      EXIT WHEN FOUND;
    END LOOP;
  END IF;
  v_tries := 0;
  v_expires := now() + interval '2 minutes';
  LOOP
    v_tries := v_tries + 1;
    IF v_tries > 60 THEN
      RAISE EXCEPTION '生成匹配码失败，请重试';
    END IF;
    v_match_code := public._random_digits(6);
    BEGIN
      INSERT INTO public.room_match_codes (room_code, match_code, created_by, expires_at)
      VALUES (v_room.code, v_match_code, v_uid, v_expires);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'profile', to_jsonb(v_profile),
    'room', to_jsonb(v_room) - 'host_pin' - 'guest_pin',
    'role', 'host',
    'user_id', v_room.host_user_id,
    'match_code', v_match_code,
    'expires_at', v_expires,
    'has_history', public._room_has_history(v_room.code),
    'ever_paired', public._room_ever_paired(v_room.code),
    'server_now', now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.join_room_by_match_code(p_match_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text := regexp_replace(COALESCE(p_match_code, ''), '\D', '', 'g');
  v_joiner_profile public.user_profiles%ROWTYPE;
  v_creator_profile public.user_profiles%ROWTYPE;
  v_final_host_profile public.user_profiles%ROWTYPE;
  v_final_guest_profile public.user_profiles%ROWTYPE;
  v_mc public.room_match_codes%ROWTYPE;
  v_room public.couple_rooms%ROWTYPE;
  v_prev_room public.couple_rooms%ROWTYPE;
  v_target_room public.couple_rooms%ROWTYPE;
  v_existing public.couple_rooms%ROWTYPE;
  v_creator_uid uuid;
  v_target_code text;
  v_replaced_room_code text := NULL;
  v_has_prev_room boolean := false;
  v_creator_prev_role text := NULL;
  v_joiner_prev_role text := NULL;
  v_final_host_uid uuid;
  v_final_guest_uid uuid;
  v_joiner_role text;
  v_joiner_user_id text;
  v_fail_count int;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '请先登录');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text, 16));
  DELETE FROM public.match_code_attempts
  WHERE user_id = v_uid AND attempted_at < now() - interval '2 minutes';

  SELECT count(*) INTO v_fail_count
  FROM public.match_code_attempts
  WHERE user_id = v_uid AND attempted_at >= now() - interval '2 minutes';

  IF v_fail_count >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', '尝试次数过多，请 2 分钟后再试');
  END IF;

  IF length(v_code) <> 6 THEN
    RETURN jsonb_build_object('ok', false, 'error', '请输入 6 位数字匹配码');
  END IF;

  v_joiner_profile := public._ensure_user_profile(v_uid);

  -- Acquire both participant locks in the same order even if two clients join each other.
  SELECT created_by INTO v_creator_uid FROM public.room_match_codes
    WHERE match_code = v_code AND used_at IS NULL AND expires_at > now();
  IF v_creator_uid IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(LEAST(v_creator_uid, v_uid)::text, 15));
    PERFORM pg_advisory_xact_lock(hashtextextended(GREATEST(v_creator_uid, v_uid)::text, 15));
  END IF;
  SELECT * INTO v_mc
  FROM public.room_match_codes
  WHERE match_code = v_code AND used_at IS NULL AND created_by = v_creator_uid AND expires_at > clock_timestamp()
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.match_code_attempts (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('ok', false, 'error', '匹配码无效或已过期，请让对方重新生成');
  END IF;

  SELECT * INTO v_room FROM public.couple_rooms WHERE code = v_mc.room_code FOR UPDATE;
  IF NOT FOUND OR v_room.status = 'closed' OR v_room.host_account_id IS NULL THEN
    DELETE FROM public.room_match_codes WHERE id = v_mc.id;
    RETURN jsonb_build_object('ok', false, 'error', '目标房间已失效，请让对方重新生成匹配码');
  END IF;

  v_creator_uid := v_room.host_account_id;
  IF v_creator_uid = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '不能加入自己生成的匹配码');
  END IF;

  IF v_room.guest_account_id IS NOT NULL AND v_room.guest_account_id <> v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '该房间已满员');
  END IF;

  -- 先查找两人是否曾经进入过同一房间（且目前未被第三方占用）
  SELECT r.* INTO v_prev_room
  FROM public.couple_rooms r
  INNER JOIN public.room_member_history h1 ON h1.room_code = r.code AND h1.account_id = v_creator_uid
  INNER JOIN public.room_member_history h2 ON h2.room_code = r.code AND h2.account_id = v_uid
  WHERE (r.host_account_id IS NULL OR r.host_account_id IN (v_creator_uid, v_uid))
    AND (r.guest_account_id IS NULL OR r.guest_account_id IN (v_creator_uid, v_uid))
    AND h1.role <> h2.role
    AND NOT EXISTS (SELECT 1 FROM public.room_member_history h3
      WHERE h3.room_code = r.code AND h3.account_id NOT IN (v_creator_uid, v_uid))
  ORDER BY
    (CASE WHEN r.status = 'paired' THEN 0 WHEN r.status = 'waiting' THEN 1 ELSE 2 END),
    public._room_has_history(r.code) DESC,
    GREATEST(h1.last_paired_at, h2.last_paired_at) DESC,
    r.updated_at DESC
  LIMIT 1
  FOR UPDATE OF r;

  IF FOUND THEN
    v_has_prev_room := true;
    v_target_code := v_prev_room.code;
  ELSE
    IF public._room_ever_paired(v_room.code) OR v_room.guest_user_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', '请让房主重新生成匹配码，再进入新房间');
    END IF;
    v_target_code := v_room.code;
  END IF;

  -- Phase 1: 纯校验（零写入），确保失败返回时不误删临时房间或旧状态
  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE (host_account_id = v_uid OR guest_account_id = v_uid)
      AND code <> v_target_code
      AND code <> v_room.code
    ORDER BY (CASE WHEN status = 'paired' THEN 0 WHEN status = 'waiting' THEN 1 ELSE 2 END), updated_at DESC
    FOR UPDATE
  LOOP
    IF v_existing.status = 'closed'
       OR (v_existing.host_account_id IS NULL AND v_existing.guest_account_id = v_uid) THEN
      CONTINUE;
    END IF;

    IF v_existing.status = 'paired' AND v_existing.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '您已绑定其他双人房间，请先点击「退出房间」后再加入新房间',
        'profile', to_jsonb(v_joiner_profile),
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'has_history', public._room_has_history(v_existing.code),
        'ever_paired', public._room_ever_paired(v_existing.code),
        'server_now', now()
      );
    END IF;

    IF public._room_has_history(v_existing.code) OR public._room_ever_paired(v_existing.code) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '您当前房间已有历史记录，请先点击「退出房间」（保留历史）后再加入新房间',
        'profile', to_jsonb(v_joiner_profile),
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'has_history', public._room_has_history(v_existing.code),
        'ever_paired', public._room_ever_paired(v_existing.code),
        'server_now', now()
      );
    END IF;
  END LOOP;

  -- 同时确认匹配码创建者未意外绑定在除当前临时房/目标原房外的活跃房间
  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE (host_account_id = v_creator_uid OR guest_account_id = v_creator_uid)
      AND code <> v_target_code
      AND code <> v_room.code
    FOR UPDATE
  LOOP
    IF v_existing.status <> 'closed'
       AND NOT (v_existing.host_account_id IS NULL AND v_existing.guest_account_id = v_creator_uid) THEN
      RETURN jsonb_build_object('ok', false, 'error', '对方当前已在其他活跃房间中，请让对方重新生成匹配码');
    END IF;
  END LOOP;

  -- 确定目标房间内的最终角色分配（重聚时优先还原各自原角色以保住资产与作者归属）
  IF v_has_prev_room THEN
    SELECT role INTO v_creator_prev_role
    FROM public.room_member_history
    WHERE room_code = v_target_code AND account_id = v_creator_uid;

    SELECT role INTO v_joiner_prev_role
    FROM public.room_member_history
    WHERE room_code = v_target_code AND account_id = v_uid;

    IF v_creator_prev_role = 'host' AND v_joiner_prev_role = 'guest' THEN
      v_final_host_uid := v_creator_uid;
      v_final_guest_uid := v_uid;
    ELSIF v_creator_prev_role = 'guest' AND v_joiner_prev_role = 'host' THEN
      v_final_host_uid := v_uid;
      v_final_guest_uid := v_creator_uid;
    ELSE
      v_final_host_uid := v_creator_uid;
      v_final_guest_uid := v_uid;
    END IF;
  ELSE
    v_final_host_uid := v_creator_uid;
    v_final_guest_uid := v_uid;
  END IF;

  -- Phase 2: 校验全部通过后执行原子状态切换
  UPDATE public.room_match_codes
  SET used_at = now(), used_by = v_uid
  WHERE id = v_mc.id;

  -- 2.1 若需要切回原房间且原房间 != 临时匹配码房间，先解绑/清理临时匹配房
  IF v_target_code <> v_room.code THEN
    v_replaced_room_code := v_room.code;
    DELETE FROM public.room_match_codes WHERE room_code IN (v_room.code, v_target_code);
    PERFORM public._detach_account_from_room(v_room.code, v_creator_uid, true);
  END IF;

  -- 2.2 清理调用者名下其他已解散/孤立/空等待房间（防止唯一索引冲突）
  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE (host_account_id = v_uid OR guest_account_id = v_uid)
      AND code <> v_target_code
    FOR UPDATE
  LOOP
    PERFORM public._detach_account_from_room(v_existing.code, v_uid, true);
  END LOOP;

  -- 2.3 清理创建者名下其他已解散/孤立房间（防止唯一索引冲突）
  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE (host_account_id = v_creator_uid OR guest_account_id = v_creator_uid)
      AND code <> v_target_code
    FOR UPDATE
  LOOP
    PERFORM public._detach_account_from_room(v_existing.code, v_creator_uid, true);
  END LOOP;

  -- 2.4 先清空目标原房槽位再绑定，避免 host/guest 角色互换时触发唯一索引冲突
  UPDATE public.couple_rooms
  SET host_account_id = NULL,
      guest_account_id = NULL
  WHERE code = v_target_code;

  v_final_host_profile := public._ensure_user_profile(v_final_host_uid);
  v_final_guest_profile := public._ensure_user_profile(v_final_guest_uid);

  UPDATE public.couple_rooms
  SET host_account_id = v_final_host_uid,
      host_user_id = COALESCE(NULLIF(host_user_id, ''), 'pair_' || code || '_host'),
      host_nickname = COALESCE(NULLIF(v_final_host_profile.nickname, ''), host_nickname),
      guest_account_id = v_final_guest_uid,
      guest_user_id = COALESCE(NULLIF(guest_user_id, ''), 'pair_' || code || '_guest'),
      guest_nickname = COALESCE(NULLIF(v_final_guest_profile.nickname, ''), guest_nickname),
      status = 'paired',
      host_last_active = now(),
      guest_last_active = now(),
      updated_at = now()
  WHERE code = v_target_code
  RETURNING * INTO v_target_room;

  -- 2.5 记录/刷新双方在目标房间的历史成员关系
  PERFORM public._record_room_member(v_target_room.code, v_final_host_uid, 'host', true);
  PERFORM public._record_room_member(v_target_room.code, v_final_guest_uid, 'guest', true);

  DELETE FROM public.room_match_codes WHERE room_code = v_target_room.code;

  v_joiner_role := CASE WHEN v_final_host_uid = v_uid THEN 'host' ELSE 'guest' END;
  v_joiner_user_id := CASE WHEN v_joiner_role = 'host' THEN v_target_room.host_user_id ELSE v_target_room.guest_user_id END;

  RETURN jsonb_build_object(
    'ok', true,
    'profile', to_jsonb(v_joiner_profile),
    'room', to_jsonb(v_target_room) - 'host_pin' - 'guest_pin',
    'role', v_joiner_role,
    'user_id', v_joiner_user_id,
    'pair_code', v_target_room.code,
    'restored_room', v_has_prev_room,
    'replaced_room_code', v_replaced_room_code,
    'has_history', public._room_has_history(v_target_room.code),
    'ever_paired', true,
    'server_now', now()
  );
END;
$$;


COMMIT;
