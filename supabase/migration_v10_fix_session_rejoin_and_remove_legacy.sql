-- ========================================================
-- DUOSPACE v10: 修复会话加载 Bug + 原房间自动重聚 + 移除旧房间认领功能
-- 执行前提：已执行 migration_v8_accounts_and_match_codes.sql（无论是否执行过 v9 均可直接执行）
-- 作用：
--   1. 修复 get_my_room_session() 中 v_active_code record 未赋值导致
--      “record v_active_code is not assigned yet”报错的致命 Bug
--      （直接导致已配对玩家登录后无法自动进入房间、匹配码界面显示“玩家 / @account”）。
--   2. 新增 public.room_member_history 表记录房间历史成员（含原角色 host/guest），
--      并自动回填现有 couple_rooms 与 room_match_codes 中的成员关系：
--      - 两名玩家曾经进入过同一房间，退出后重新通过匹配码匹配时，自动回到原房间
--        并恢复各自的原始角色（确保动态作者、喵喵币/喵喵卡/小红花账本归属不错位）。
--      - 自动删除未被使用的临时等待房；有历史的房间保留为 status='closed'。
--   3. 彻底删除绑定原有旧房间的 RPC：DROP FUNCTION IF EXISTS public.claim_legacy_room(text, text, text)
--   4. 保留并完善 leave_current_room() / create_room_match_code() / join_room_by_match_code()，
--      零 unassigned record 风险；全部业务 RPC 仅授权 authenticated。
-- ========================================================

-- 1. 移除绑定原有旧房间的 RPC（保留 couple_rooms 历史数据零破坏）
DROP FUNCTION IF EXISTS public.claim_legacy_room(text, text, text);

-- 2. 房间历史成员表（禁止客户端直连读写，仅 SECURITY DEFINER RPC 操作）
CREATE TABLE IF NOT EXISTS public.room_member_history (
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role VARCHAR(10) NOT NULL CHECK (role IN ('host', 'guest')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_paired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (room_code, account_id)
);

CREATE INDEX IF NOT EXISTS idx_room_member_history_account
  ON public.room_member_history (account_id, last_paired_at DESC);

ALTER TABLE public.room_member_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.room_member_history FROM PUBLIC, anon, authenticated;

-- 2.1 回填当前仍绑定在 couple_rooms 的成员
INSERT INTO public.room_member_history (room_code, account_id, role, joined_at, last_paired_at)
SELECT code, host_account_id, 'host', COALESCE(created_at, now()), COALESCE(host_last_active, updated_at, now())
FROM public.couple_rooms
WHERE host_account_id IS NOT NULL
ON CONFLICT (room_code, account_id) DO NOTHING;

INSERT INTO public.room_member_history (room_code, account_id, role, joined_at, last_paired_at)
SELECT code, guest_account_id, 'guest', COALESCE(created_at, now()), COALESCE(guest_last_active, updated_at, now())
FROM public.couple_rooms
WHERE guest_account_id IS NOT NULL
ON CONFLICT (room_code, account_id) DO NOTHING;

-- 2.2 尽可能从仍留存的 room_match_codes 回填已配对过的历史成员
INSERT INTO public.room_member_history (room_code, account_id, role, joined_at, last_paired_at)
SELECT rmc.room_code, rmc.created_by, 'host', rmc.created_at, rmc.created_at
FROM public.room_match_codes rmc
INNER JOIN public.couple_rooms r ON r.code = rmc.room_code
WHERE rmc.created_by IS NOT NULL
ON CONFLICT (room_code, account_id) DO NOTHING;

INSERT INTO public.room_member_history (room_code, account_id, role, joined_at, last_paired_at)
SELECT rmc.room_code, rmc.used_by, 'guest', COALESCE(rmc.used_at, rmc.created_at), COALESCE(rmc.used_at, rmc.created_at)
FROM public.room_match_codes rmc
INNER JOIN public.couple_rooms r ON r.code = rmc.room_code
WHERE rmc.used_by IS NOT NULL
ON CONFLICT (room_code, account_id) DO NOTHING;

-- 3. 内部辅助：判断房间是否包含历史业务数据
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

-- 4. 内部辅助：记录房间历史成员（支持更新最近配对时间与角色）
CREATE OR REPLACE FUNCTION public._record_room_member(
  p_room_code text,
  p_uid uuid,
  p_role text,
  p_update_role boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF p_room_code IS NULL OR p_uid IS NULL OR p_role NOT IN ('host', 'guest') THEN
    RETURN;
  END IF;

  INSERT INTO public.room_member_history (room_code, account_id, role, joined_at, last_paired_at)
  VALUES (p_room_code, p_uid, p_role, now(), now())
  ON CONFLICT (room_code, account_id) DO UPDATE SET
    role = CASE WHEN p_update_role THEN EXCLUDED.role ELSE public.room_member_history.role END,
    last_paired_at = GREATEST(public.room_member_history.last_paired_at, EXCLUDED.last_paired_at);
END;
$$;

REVOKE ALL ON FUNCTION public._record_room_member(text, uuid, text, boolean) FROM PUBLIC, anon, authenticated;

-- 5. 内部辅助：判断房间是否曾有 >= 2 名不同账号进入过
CREATE OR REPLACE FUNCTION public._room_ever_paired(p_room_code text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cnt int := 0;
BEGIN
  SELECT count(DISTINCT account_id)::int INTO v_cnt
  FROM public.room_member_history
  WHERE room_code = p_room_code;
  RETURN COALESCE(v_cnt, 0) >= 2;
END;
$$;

REVOKE ALL ON FUNCTION public._room_ever_paired(text) FROM PUBLIC, anon, authenticated;

-- 6. 内部辅助：从指定房间解绑单个账号（解绑前先记录成员历史；有历史或曾配对满 2 人则保留为 closed）
CREATE OR REPLACE FUNCTION public._detach_account_from_room(
  p_room_code text,
  p_uid uuid,
  p_force_close boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_room public.couple_rooms%ROWTYPE;
  v_new_host uuid;
  v_new_guest uuid;
  v_should_keep boolean := false;
BEGIN
  SELECT * INTO v_room
  FROM public.couple_rooms
  WHERE code = p_room_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;

  -- 解绑前持久化当前双方成员关系，确保未来重配能回到原房间
  IF v_room.host_account_id IS NOT NULL THEN
    PERFORM public._record_room_member(v_room.code, v_room.host_account_id, 'host', false);
  END IF;
  IF v_room.guest_account_id IS NOT NULL THEN
    PERFORM public._record_room_member(v_room.code, v_room.guest_account_id, 'guest', false);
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

  v_should_keep := public._room_has_history(v_room.code)
                OR public._room_ever_paired(v_room.code);

  IF v_new_host IS NULL AND v_new_guest IS NULL THEN
    IF v_should_keep THEN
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
    UPDATE public.couple_rooms
    SET host_account_id = NULL,
        guest_account_id = v_new_guest,
        status = 'closed',
        updated_at = now()
    WHERE code = v_room.code;
    RETURN 'host_left';
  END IF;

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

-- 7. 退出当前房间（仅解绑账号与房间，不退出登录、不销毁历史记录与成员关系）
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
    'has_history', false,
    'ever_paired', false,
    'left_room_codes', to_jsonb(v_left_codes),
    'left_role', v_last_role,
    'detach_result', v_last_result,
    'server_now', now()
  );
END;
$$;

-- 8. 修复：获取当前登录用户资料与房间会话（显式标量变量，彻底消除 record 未赋值报错）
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

  -- 确保当前在房成员已写入历史成员表（便于旧数据无缝支持原房重聚）
  IF v_room.status = 'paired' THEN
    IF v_room.host_account_id IS NOT NULL THEN
      PERFORM public._record_room_member(v_room.code, v_room.host_account_id, 'host', false);
    END IF;
    IF v_room.guest_account_id IS NOT NULL THEN
      PERFORM public._record_room_member(v_room.code, v_room.guest_account_id, 'guest', false);
    END IF;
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

-- 9. 升级：创建 / 刷新 2 分钟临时匹配码（自动解绑已解散/孤立房间，不写入假配对历史）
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

-- 10. 升级：输入 6 位临时匹配码加入房间（若两人曾进入同一房间，自动回到原房间并恢复原角色与历史数据）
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

-- 11. 权限收敛：仅 authenticated 登录用户可调用业务 RPC
REVOKE ALL ON FUNCTION public.leave_current_room() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_room_session() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_room_match_code() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_room_by_match_code(text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.leave_current_room() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_room_session() TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_room_match_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_room_by_match_code(text) TO authenticated;
