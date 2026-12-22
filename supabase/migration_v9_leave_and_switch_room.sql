-- ========================================================
-- DUOSPACE v9: 退出房间 / 解除配对 / 安全切换房间迁移脚本
-- 执行前提：已执行 migration_v8_accounts_and_match_codes.sql
-- 作用：
--   1. 新增 leave_current_room() RPC，真正解除当前账号与房间的绑定
--      - 空等待房（无伴侣且无历史记录）直接删除
--      - 房主退出且伴侣仍在时：解绑房主并置 status='closed'（保留历史记录，伴侣侧可无痛离开或自动解绑开新房）
--      - 队员退出且房主仍在时：解绑队员并置 status='waiting'（保留历史记录，房主可重新生成匹配码或自行退出）
--   2. 升级 create_room_match_code / join_room_by_match_code / claim_legacy_room：
--      - 自动解绑 status='closed' 或房主已离开的孤立房间，彻底避免“已在双人房间无法生成匹配码”死锁
--      - 若账号确实处于活跃双人房间，返回 already_paired=true 及当前房间信息以便前端自动对账跳转
--   3. 升级 get_my_room_session()：按 paired -> waiting -> closed 优先级恢复房间
-- ========================================================

-- 1. 内部辅助：判断房间是否包含历史业务数据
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
      OR EXISTS (SELECT 1 FROM public.draw_sessions WHERE pair_code = p_room_code);
END;
$$;

REVOKE ALL ON FUNCTION public._room_has_history(text) FROM PUBLIC, anon, authenticated;

-- 2. 内部辅助：从指定房间解绑单个账号（保留历史与对方数据；若空且无历史则删除）
CREATE OR REPLACE FUNCTION public._detach_account_from_room(p_room_code text, p_uid uuid, p_force_close boolean DEFAULT true)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_room public.couple_rooms%ROWTYPE;
  v_new_host uuid;
  v_new_guest uuid;
  v_has_history boolean;
BEGIN
  SELECT * INTO v_room
  FROM public.couple_rooms
  WHERE code = p_room_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;

  v_new_host := v_room.host_account_id;
  v_new_guest := v_room.guest_account_id;

  IF v_new_host = p_uid THEN
    v_new_host := NULL;
  END IF;
  IF v_new_guest = p_uid THEN
    v_new_guest := NULL;
  END IF;

  DELETE FROM public.room_match_codes WHERE room_code = v_room.code;

  v_has_history := public._room_has_history(v_room.code);

  IF v_new_host IS NULL AND v_new_guest IS NULL THEN
    IF v_has_history THEN
      UPDATE public.couple_rooms
      SET host_account_id = NULL,
          guest_account_id = NULL,
          status = 'closed',
          updated_at = now()
      WHERE code = v_room.code;
      RETURN 'closed_kept_history';
    ELSE
      DELETE FROM public.couple_rooms WHERE code = v_room.code;
      RETURN 'deleted';
    END IF;
  END IF;

  IF v_new_host IS NULL THEN
    -- 房主已离开但队员尚未离开：标记为 closed，队员端收到通知且可一键/自动解绑加入新房
    UPDATE public.couple_rooms
    SET host_account_id = NULL,
        guest_account_id = v_new_guest,
        status = 'closed',
        updated_at = now()
    WHERE code = v_room.code;
    RETURN 'host_left';
  END IF;

  -- 队员离开但房主仍在：恢复为 waiting，房主可继续使用原房间生成新匹配码或自行退出
  UPDATE public.couple_rooms
  SET host_account_id = v_new_host,
      guest_account_id = NULL,
      status = CASE WHEN p_force_close AND v_room.status = 'closed' THEN 'closed' ELSE 'waiting' END,
      updated_at = now()
  WHERE code = v_room.code;
  RETURN 'guest_left';
END;
$$;

REVOKE ALL ON FUNCTION public._detach_account_from_room(text, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- 3. 退出当前房间（仅解绑当前账号与房间，不退出登录账号，不销毁历史记录）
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
    'left_room_codes', to_jsonb(v_left_codes),
    'left_role', v_last_role,
    'detach_result', v_last_result,
    'server_now', now()
  );
END;
$$;

-- 4. 升级：获取当前登录用户资料与房间会话（优先 paired -> waiting -> closed）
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
  v_role text;
  v_user_id text;
  v_active_code record;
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

  IF v_role = 'host' AND v_room.status <> 'closed' AND v_room.guest_account_id IS NULL THEN
    SELECT match_code, expires_at INTO v_active_code
    FROM public.room_match_codes
    WHERE room_code = v_room.code AND used_at IS NULL AND expires_at > now()
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'profile', to_jsonb(v_profile),
    'room', to_jsonb(v_room) - 'host_pin' - 'guest_pin',
    'role', v_role,
    'user_id', v_user_id,
    'active_match_code', CASE
      WHEN v_active_code.match_code IS NOT NULL THEN
        jsonb_build_object('code', v_active_code.match_code, 'expires_at', v_active_code.expires_at)
      ELSE NULL
    END,
    'server_now', now()
  );
END;
$$;

-- 5. 升级：创建 / 刷新 2 分钟临时匹配码（自动解绑已解散/孤立房间）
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

  DELETE FROM public.room_match_codes WHERE expires_at <= now() OR used_at IS NOT NULL;

  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE host_account_id = v_uid OR guest_account_id = v_uid
    ORDER BY (CASE WHEN status = 'paired' THEN 0 WHEN status = 'waiting' THEN 1 ELSE 2 END), updated_at DESC
    FOR UPDATE
  LOOP
    -- 已解散或房主已离开的孤立房间：自动安全解绑，允许直接开启新房间
    IF v_existing.status = 'closed'
       OR (v_existing.host_account_id IS NULL AND v_existing.guest_account_id = v_uid) THEN
      PERFORM public._detach_account_from_room(v_existing.code, v_uid, true);
      CONTINUE;
    END IF;

    IF v_existing.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '您已在双人房间中，无法重复生成匹配码；如需加入新房间，请先点击「退出房间」',
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'server_now', now()
      );
    END IF;

    IF v_existing.host_account_id = v_uid AND NOT v_found_room THEN
      v_room := v_existing;
      v_found_room := true;
      DELETE FROM public.room_match_codes WHERE room_code = v_room.code;
    END IF;
  END LOOP;

  IF NOT v_found_room THEN
    LOOP
      v_tries := v_tries + 1;
      IF v_tries > 60 THEN
        RETURN jsonb_build_object('ok', false, 'error', '分配房间失败，请稍后重试');
      END IF;
      v_room_code := public._random_digits(4);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.couple_rooms WHERE code = v_room_code);
    END LOOP;

    INSERT INTO public.couple_rooms (
      code, status, host_user_id, host_nickname, host_pin, guest_pin, host_account_id, host_last_active, updated_at
    )
    VALUES (
      v_room_code, 'waiting', 'pair_' || v_room_code || '_host', v_profile.nickname, NULL, NULL, v_uid, now(), now()
    )
    RETURNING * INTO v_room;
  END IF;

  v_tries := 0;
  v_expires := now() + interval '2 minutes';
  LOOP
    v_tries := v_tries + 1;
    IF v_tries > 60 THEN
      RETURN jsonb_build_object('ok', false, 'error', '生成匹配码失败，请重试');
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
    'room', to_jsonb(v_room) - 'host_pin' - 'guest_pin',
    'role', 'host',
    'user_id', v_room.host_user_id,
    'match_code', v_match_code,
    'expires_at', v_expires,
    'server_now', now()
  );
END;
$$;

-- 6. 升级：输入 6 位临时匹配码加入房间（自动清理已解散/孤立/空等待房间）
CREATE OR REPLACE FUNCTION public.join_room_by_match_code(p_match_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text := regexp_replace(COALESCE(p_match_code, ''), '\D', '', 'g');
  v_profile public.user_profiles%ROWTYPE;
  v_existing public.couple_rooms%ROWTYPE;
  v_mc public.room_match_codes%ROWTYPE;
  v_room public.couple_rooms%ROWTYPE;
  v_fail_count int;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '请先登录');
  END IF;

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

  v_profile := public._ensure_user_profile(v_uid);

  SELECT * INTO v_mc
  FROM public.room_match_codes
  WHERE match_code = v_code AND used_at IS NULL AND expires_at > now()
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

  IF v_room.host_account_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '不能加入自己生成的匹配码');
  END IF;

  IF v_room.guest_account_id IS NOT NULL AND v_room.guest_account_id <> v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '该房间已满员');
  END IF;

  -- 检查并清理调用者名下的其他房间（已解散/孤立房间自动解绑，空等待房自动删除）
  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE (host_account_id = v_uid OR guest_account_id = v_uid) AND code <> v_room.code
    ORDER BY (CASE WHEN status = 'paired' THEN 0 WHEN status = 'waiting' THEN 1 ELSE 2 END), updated_at DESC
    FOR UPDATE
  LOOP
    IF v_existing.status = 'closed'
       OR (v_existing.host_account_id IS NULL AND v_existing.guest_account_id = v_uid) THEN
      PERFORM public._detach_account_from_room(v_existing.code, v_uid, true);
      CONTINUE;
    END IF;

    IF v_existing.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '您已绑定其他双人房间，请先点击「退出房间」后再加入新房间',
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'server_now', now()
      );
    END IF;

    IF public._room_has_history(v_existing.code) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '您当前房间已有历史记录，请先点击「退出房间」（保留历史）后再加入新房间',
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'server_now', now()
      );
    END IF;

    DELETE FROM public.couple_rooms WHERE code = v_existing.code;
  END LOOP;

  UPDATE public.couple_rooms
  SET
    guest_account_id = v_uid,
    guest_user_id = COALESCE(guest_user_id, 'pair_' || code || '_guest'),
    guest_nickname = v_profile.nickname,
    status = 'paired',
    guest_last_active = now(),
    updated_at = now()
  WHERE code = v_room.code
  RETURNING * INTO v_room;

  UPDATE public.room_match_codes
  SET used_at = now(), used_by = v_uid
  WHERE id = v_mc.id;

  DELETE FROM public.room_match_codes WHERE room_code = v_room.code AND id <> v_mc.id;

  RETURN jsonb_build_object(
    'ok', true,
    'room', to_jsonb(v_room) - 'host_pin' - 'guest_pin',
    'role', 'guest',
    'user_id', v_room.guest_user_id,
    'pair_code', v_room.code,
    'server_now', now()
  );
END;
$$;

-- 7. 升级：一次性认领旧房间（同样支持自动解绑已解散/孤立房间）
CREATE OR REPLACE FUNCTION public.claim_legacy_room(
  p_room_code text,
  p_pin text,
  p_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text := trim(COALESCE(p_room_code, ''));
  v_pin text := trim(COALESCE(p_pin, ''));
  v_profile public.user_profiles%ROWTYPE;
  v_room public.couple_rooms%ROWTYPE;
  v_stored_pin text;
  v_fail_count int;
  v_existing public.couple_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '请先登录');
  END IF;

  DELETE FROM public.match_code_attempts
  WHERE user_id = v_uid AND attempted_at < now() - interval '2 minutes';

  SELECT count(*) INTO v_fail_count
  FROM public.match_code_attempts
  WHERE user_id = v_uid AND attempted_at >= now() - interval '2 minutes';

  IF v_fail_count >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', '尝试次数过多，请 2 分钟后再试');
  END IF;

  IF p_role NOT IN ('host', 'guest') THEN
    RETURN jsonb_build_object('ok', false, 'error', '角色参数无效');
  END IF;

  IF v_code !~ '^\d{4}$' OR v_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', '请输入正确的 4 位旧房间码和原 PIN');
  END IF;

  v_profile := public._ensure_user_profile(v_uid);

  SELECT * INTO v_room FROM public.couple_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.match_code_attempts (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('ok', false, 'error', '房间号或 PIN 不正确');
  END IF;

  v_stored_pin := CASE WHEN p_role = 'host' THEN v_room.host_pin ELSE v_room.guest_pin END;
  IF v_stored_pin IS NULL OR v_stored_pin = '' OR v_stored_pin <> v_pin THEN
    INSERT INTO public.match_code_attempts (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('ok', false, 'error', '房间号或 PIN 不正确');
  END IF;

  IF p_role = 'host' AND v_room.host_account_id IS NOT NULL AND v_room.host_account_id <> v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '该房主身份已被绑定');
  END IF;
  IF p_role = 'guest' AND v_room.guest_account_id IS NOT NULL AND v_room.guest_account_id <> v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '该队员身份已被绑定');
  END IF;

  FOR v_existing IN
    SELECT * FROM public.couple_rooms
    WHERE (host_account_id = v_uid OR guest_account_id = v_uid) AND code <> v_room.code
    ORDER BY (CASE WHEN status = 'paired' THEN 0 WHEN status = 'waiting' THEN 1 ELSE 2 END), updated_at DESC
    FOR UPDATE
  LOOP
    IF v_existing.status = 'closed'
       OR (v_existing.host_account_id IS NULL AND v_existing.guest_account_id = v_uid) THEN
      PERFORM public._detach_account_from_room(v_existing.code, v_uid, true);
      CONTINUE;
    END IF;

    IF v_existing.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '您已绑定其他双人房间，请先点击「退出房间」后再认领旧房间',
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'server_now', now()
      );
    END IF;

    IF public._room_has_history(v_existing.code) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'already_paired', true,
        'error', '当前房间已有历史记录，请先点击「退出房间」（保留历史）后再认领旧房间',
        'room', to_jsonb(v_existing) - 'host_pin' - 'guest_pin',
        'role', CASE WHEN v_existing.host_account_id = v_uid THEN 'host' ELSE 'guest' END,
        'user_id', CASE WHEN v_existing.host_account_id = v_uid THEN v_existing.host_user_id ELSE COALESCE(v_existing.guest_user_id, 'pair_' || v_existing.code || '_guest') END,
        'server_now', now()
      );
    END IF;

    DELETE FROM public.couple_rooms WHERE code = v_existing.code;
  END LOOP;

  IF p_role = 'host' THEN
    UPDATE public.couple_rooms
    SET host_account_id = v_uid,
        host_nickname = COALESCE(NULLIF(v_profile.nickname, ''), host_nickname),
        status = CASE WHEN guest_account_id IS NOT NULL THEN 'paired' ELSE 'waiting' END,
        host_last_active = now(),
        updated_at = now()
    WHERE code = v_room.code
    RETURNING * INTO v_room;
  ELSE
    UPDATE public.couple_rooms
    SET guest_account_id = v_uid,
        guest_user_id = COALESCE(guest_user_id, 'pair_' || code || '_guest'),
        guest_nickname = COALESCE(NULLIF(v_profile.nickname, ''), guest_nickname),
        status = 'paired',
        guest_last_active = now(),
        updated_at = now()
    WHERE code = v_room.code
    RETURNING * INTO v_room;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'room', to_jsonb(v_room) - 'host_pin' - 'guest_pin',
    'role', p_role,
    'user_id', CASE WHEN p_role = 'host' THEN v_room.host_user_id ELSE v_room.guest_user_id END,
    'pair_code', v_room.code,
    'server_now', now()
  );
END;
$$;

-- 8. 权限收敛：仅 authenticated 登录用户可调用业务 RPC
REVOKE ALL ON FUNCTION public.leave_current_room() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_room_session() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_room_match_code() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_room_by_match_code(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_legacy_room(text, text, text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.leave_current_room() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_room_session() TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_room_match_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_room_by_match_code(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_legacy_room(text, text, text) TO authenticated;
