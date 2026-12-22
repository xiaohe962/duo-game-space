-- ========================================================
-- DUOSPACE v8: 唯一账号密码登录 + 2 分钟临时匹配码迁移脚本
-- 执行前提：Supabase Dashboard -> Authentication -> Providers -> Email
--          已开启 Email，并关闭 "Confirm email"
-- 特点：幂等安全、零破坏性迁移，完整保留既有房间与历史聊天/资产数据
-- ========================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. 用户资料表（username 全局唯一且不区分大小写，nickname 支持中文）
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username VARCHAR(24) NOT NULL CHECK (username ~ '^[a-zA-Z0-9_]{3,24}$'),
  nickname VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_profiles_username_lower
  ON public.user_profiles (lower(username));

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- 2. 注册触发器：auth.users 插入时原子创建 user_profiles
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_username text;
  v_nickname text;
BEGIN
  v_username := lower(trim(COALESCE(
    NEW.raw_user_meta_data->>'username',
    split_part(COALESCE(NEW.email, ''), '@', 1)
  )));
  IF v_username !~ '^[a-z0-9_]{3,24}$' THEN
    v_username := 'u_' || substr(replace(NEW.id::text, '-', ''), 1, 12);
  END IF;

  v_nickname := trim(COALESCE(NEW.raw_user_meta_data->>'nickname', v_username));
  IF v_nickname = '' THEN
    v_nickname := v_username;
  END IF;

  INSERT INTO public.user_profiles (id, username, nickname, updated_at)
  VALUES (NEW.id, v_username, left(v_nickname, 64), now())
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- 3. couple_rooms 绑定账号外键（保留 code / host_user_id / guest_user_id / 旧 pin 列用于一次性认领）
ALTER TABLE public.couple_rooms
  ADD COLUMN IF NOT EXISTS host_account_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS guest_account_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_couple_rooms_host_account
  ON public.couple_rooms (host_account_id)
  WHERE host_account_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_couple_rooms_guest_account
  ON public.couple_rooms (guest_account_id)
  WHERE guest_account_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_couple_rooms_distinct_accounts'
  ) THEN
    ALTER TABLE public.couple_rooms
      ADD CONSTRAINT chk_couple_rooms_distinct_accounts
      CHECK (
        host_account_id IS NULL
        OR guest_account_id IS NULL
        OR host_account_id <> guest_account_id
      );
  END IF;
END$$;

-- 创建 user_profiles RLS 策略（置于 couple_rooms 新增外键列之后，确保引用列已存在）
DROP POLICY IF EXISTS "Users can view own or partner profile" ON public.user_profiles;
CREATE POLICY "Users can view own or partner profile"
  ON public.user_profiles FOR SELECT TO authenticated
  USING (
    auth.uid() = id
    OR EXISTS (
      SELECT 1 FROM public.couple_rooms r
      WHERE (r.host_account_id = auth.uid() AND r.guest_account_id = public.user_profiles.id)
         OR (r.guest_account_id = auth.uid() AND r.host_account_id = public.user_profiles.id)
    )
  );

-- 收紧 couple_rooms 权限：仅房间成员可读，写入统一走 SECURITY DEFINER RPC（保留 Realtime UPDATE 推送）
DROP POLICY IF EXISTS "Allow public read-write for couple_rooms" ON public.couple_rooms;
DROP POLICY IF EXISTS "Room members can read own room" ON public.couple_rooms;
CREATE POLICY "Room members can read own room"
  ON public.couple_rooms FOR SELECT TO authenticated
  USING (auth.uid() = host_account_id OR auth.uid() = guest_account_id);

-- 4. 2 分钟临时匹配码表 & 防爆破尝试记录表（禁止客户端直连读写）
CREATE TABLE IF NOT EXISTS public.room_match_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  match_code VARCHAR(6) UNIQUE NOT NULL,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_room_match_codes_room ON public.room_match_codes (room_code);
CREATE INDEX IF NOT EXISTS idx_room_match_codes_expires ON public.room_match_codes (expires_at);

ALTER TABLE public.room_match_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.room_match_codes FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.match_code_attempts (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_match_code_attempts_user_time
  ON public.match_code_attempts (user_id, attempted_at DESC);

ALTER TABLE public.match_code_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.match_code_attempts FROM PUBLIC, anon, authenticated;

-- 5. 内部辅助：确保当前用户存在 user_profiles（兼容触发器生效前已创建的账号）
CREATE OR REPLACE FUNCTION public._ensure_user_profile(p_uid uuid)
RETURNS public.user_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_profile public.user_profiles\%ROWTYPE;
  v_email text;
  v_meta jsonb;
  v_username text;
  v_nickname text;
BEGIN
  SELECT * INTO v_profile FROM public.user_profiles WHERE id = p_uid;
  IF FOUND THEN
    RETURN v_profile;
  END IF;

  SELECT email, raw_user_meta_data INTO v_email, v_meta FROM auth.users WHERE id = p_uid;
  v_username := lower(trim(COALESCE(
    v_meta->>'username',
    split_part(COALESCE(v_email, ''), '@', 1)
  )));
  IF v_username !~ '^[a-z0-9_]{3,24}$' THEN
    v_username := 'u_' || substr(replace(p_uid::text, '-', ''), 1, 12);
  END IF;
  v_nickname := trim(COALESCE(v_meta->>'nickname', v_username));
  IF v_nickname = '' THEN
    v_nickname := v_username;
  END IF;

  INSERT INTO public.user_profiles (id, username, nickname, updated_at)
  VALUES (p_uid, v_username, left(v_nickname, 64), now())
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    SELECT * INTO v_profile FROM public.user_profiles WHERE id = p_uid;
  END IF;
  RETURN v_profile;
END;
$$;

REVOKE ALL ON FUNCTION public._ensure_user_profile(uuid) FROM PUBLIC, anon, authenticated;

-- 6. 内部辅助：无偏加密随机数字码（纯 get_byte 位运算，规避动态 x'..'::bit 报错）
CREATE OR REPLACE FUNCTION public._random_digits(p_digits int)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_mod bigint;
  v_limit bigint;
  v_bytes bytea;
  v_rand bigint;
BEGIN
  IF p_digits < 1 OR p_digits > 9 THEN
    RAISE EXCEPTION 'p_digits out of range';
  END IF;
  v_mod := power(10::bigint, p_digits)::bigint;
  v_limit := (2147483648::bigint / v_mod) * v_mod;
  LOOP
    v_bytes := gen_random_bytes(4);
    v_rand := ((get_byte(v_bytes, 0) & 127)::bigint << 24)
            | (get_byte(v_bytes, 1)::bigint << 16)
            | (get_byte(v_bytes, 2)::bigint << 8)
            | get_byte(v_bytes, 3)::bigint;
    IF v_rand < v_limit THEN
      RETURN lpad((v_rand % v_mod)::text, p_digits, '0');
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public._random_digits(int) FROM PUBLIC, anon, authenticated;

-- 7. 获取当前登录用户资料与房间会话（跨设备恢复入口）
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
  ORDER BY (CASE WHEN status = 'paired' THEN 0 ELSE 1 END), updated_at DESC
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

  IF v_role = 'host' AND v_room.guest_account_id IS NULL THEN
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

-- 8. 创建 / 刷新 2 分钟临时匹配码（房主端；复用尚未绑定伴侣账号的既有房间）
CREATE OR REPLACE FUNCTION public.create_room_match_code()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.user_profiles%ROWTYPE;
  v_room public.couple_rooms%ROWTYPE;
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

  SELECT * INTO v_room
  FROM public.couple_rooms
  WHERE host_account_id = v_uid OR guest_account_id = v_uid
  LIMIT 1;

  IF FOUND THEN
    IF v_room.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', '您已在双人房间中，无法重复生成匹配码');
    END IF;
    IF v_room.host_account_id <> v_uid THEN
      RETURN jsonb_build_object('ok', false, 'error', '仅房主可生成临时匹配码');
    END IF;
    -- 复用尚未绑定伴侣账号的等待房间/旧房，作废旧匹配码
    DELETE FROM public.room_match_codes WHERE room_code = v_room.code;
  ELSE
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

-- 9. 输入 6 位临时匹配码加入房间（伴侣端，含 2 分钟 5 次防爆破限流）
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
  v_has_history boolean;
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
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', '目标房间不存在');
  END IF;

  IF v_room.host_account_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '不能加入自己生成的匹配码');
  END IF;

  IF v_room.guest_account_id IS NOT NULL AND v_room.guest_account_id <> v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '该房间已满员');
  END IF;

  -- 检查调用者是否已有其他房间（仅允许自动清理空等待房）
  SELECT * INTO v_existing
  FROM public.couple_rooms
  WHERE (host_account_id = v_uid OR guest_account_id = v_uid) AND code <> v_room.code
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', '您已绑定其他双人房间，无法重复加入');
    END IF;
    SELECT EXISTS (SELECT 1 FROM public.couple_posts WHERE pair_code = v_existing.code)
        OR EXISTS (SELECT 1 FROM public.badge_balances WHERE pair_code = v_existing.code)
        OR EXISTS (SELECT 1 FROM public.guess_sessions WHERE pair_code = v_existing.code)
        OR EXISTS (SELECT 1 FROM public.draw_sessions WHERE pair_code = v_existing.code)
      INTO v_has_history;
    IF v_has_history THEN
      RETURN jsonb_build_object('ok', false, 'error', '您当前房间已有历史记录，无法自动覆盖加入');
    END IF;
    DELETE FROM public.couple_rooms WHERE code = v_existing.code;
  END IF;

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

-- 10. 一次性认领旧房间（保留历史聊天与喵喵币/喵喵卡/小红花资产）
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
  v_fail_count int;
  v_stored_pin text;
  v_existing public.couple_rooms%ROWTYPE;
  v_has_history boolean;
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
  IF COALESCE(v_stored_pin, '') = '' OR v_stored_pin <> v_pin THEN
    INSERT INTO public.match_code_attempts (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('ok', false, 'error', '房间号或 PIN 不正确');
  END IF;

  IF p_role = 'host' AND v_room.host_account_id IS NOT NULL AND v_room.host_account_id <> v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '该房主身份已被绑定');
  END IF;
  IF p_role = 'guest' AND v_room.guest_account_id IS NOT NULL AND v_room.guest_account_id <> v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', '该队员身份已被绑定');
  END IF;

  SELECT * INTO v_existing
  FROM public.couple_rooms
  WHERE (host_account_id = v_uid OR guest_account_id = v_uid) AND code <> v_room.code
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.guest_account_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', '您已绑定其他双人房间');
    END IF;
    SELECT EXISTS (SELECT 1 FROM public.couple_posts WHERE pair_code = v_existing.code)
        OR EXISTS (SELECT 1 FROM public.badge_balances WHERE pair_code = v_existing.code)
        OR EXISTS (SELECT 1 FROM public.guess_sessions WHERE pair_code = v_existing.code)
        OR EXISTS (SELECT 1 FROM public.draw_sessions WHERE pair_code = v_existing.code)
      INTO v_has_history;
    IF v_has_history THEN
      RETURN jsonb_build_object('ok', false, 'error', '当前房间已有历史记录，无法自动覆盖');
    END IF;
    DELETE FROM public.couple_rooms WHERE code = v_existing.code;
  END IF;

  IF p_role = 'host' THEN
    UPDATE public.couple_rooms
    SET host_account_id = v_uid,
        host_nickname = COALESCE(NULLIF(v_profile.nickname, ''), host_nickname),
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

-- 11. 同步更新昵称（同时更新 user_profiles 与 couple_rooms）
CREATE OR REPLACE FUNCTION public.update_my_nickname(p_nickname text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_nick text := left(trim(COALESCE(p_nickname, '')), 64);
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '请先登录');
  END IF;
  IF v_nick = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', '昵称不能为空');
  END IF;

  PERFORM public._ensure_user_profile(v_uid);

  UPDATE public.user_profiles SET nickname = v_nick, updated_at = now() WHERE id = v_uid;
  UPDATE public.couple_rooms SET host_nickname = v_nick, updated_at = now() WHERE host_account_id = v_uid;
  UPDATE public.couple_rooms SET guest_nickname = v_nick, updated_at = now() WHERE guest_account_id = v_uid;

  RETURN jsonb_build_object('ok', true, 'nickname', v_nick);
END;
$$;

-- 12. 权限收敛：仅 authenticated 登录用户可调用业务 RPC
REVOKE ALL ON FUNCTION public.get_my_room_session() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_room_match_code() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_room_by_match_code(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_legacy_room(text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_my_nickname(text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_my_room_session() TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_room_match_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_room_by_match_code(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_legacy_room(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_my_nickname(text) TO authenticated;
