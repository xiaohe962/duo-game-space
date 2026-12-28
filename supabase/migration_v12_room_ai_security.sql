-- ========================================================
-- DUOSPACE v12: 房间共享 AI 配置安全加固迁移脚本
-- 方案：纯前端直连（BYOK）+ 独立受控表 room_ai_configs + 无密钥广播
-- 执行前提：已执行 migration_v8_accounts_and_match_codes.sql
-- 特点：
--   1. 新增通用房间成员鉴权函数 public.is_pair_room_member(text)
--   2. 新增独立表 public.room_ai_configs（严格 RLS，仅当前房间双人成员可见/可改，上传者可撤回）
--   3. 安全迁入 user_status 中的历史 ai_config（逐条异常隔离，避免脏 JSON 回滚整段迁移）
--   4. 清理 user_status 旧 ai_config 记录与 couple_rooms.ai_config 冗余列
--   5. 退房自动清理本人上传的共享 Key（AFTER UPDATE 触发器，防孤儿 Key 泄露）
--   6. 收紧 user_status RLS 为房间成员受控策略，并为 room_ai_configs 开启 REPLICA IDENTITY FULL + Realtime
--   7. 幂等安全，可重复执行
-- ========================================================

-- 1. 通用房间成员鉴权辅助函数
CREATE OR REPLACE FUNCTION public.is_pair_room_member(p_pair_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.couple_rooms r
    WHERE r.code = p_pair_code
      AND (r.host_account_id = auth.uid() OR r.guest_account_id = auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION public.is_pair_room_member(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_pair_room_member(text) TO authenticated;

-- 2. 独立共享 AI 配置表
CREATE TABLE IF NOT EXISTS public.room_ai_configs (
  pair_code VARCHAR(4) PRIMARY KEY REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  provider VARCHAR(16) NOT NULL CHECK (provider IN ('gemini', 'openai')),
  api_key TEXT NOT NULL CHECK (length(trim(api_key)) > 0),
  base_url TEXT,
  model TEXT NOT NULL DEFAULT '',
  owner_account_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by VARCHAR(64),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. 安全迁移历史 ai_config 并清理旧脏数据
DO $$
DECLARE
  rec RECORD;
  parsed JSONB;
  v_provider TEXT;
  v_api_key TEXT;
  v_base_url TEXT;
  v_model TEXT;
  v_updated_by TEXT;
  v_updated_at TIMESTAMPTZ;
BEGIN
  IF to_regclass('public.user_status') IS NOT NULL THEN
    FOR rec IN
      SELECT pair_code, status_text, updated_at
      FROM public.user_status
      WHERE status_icon = 'ai_config'
        AND user_id = 'room_ai_config_' || pair_code
    LOOP
      BEGIN
        IF rec.status_text IS NULL OR length(trim(rec.status_text)) = 0 THEN
          CONTINUE;
        END IF;

        parsed := rec.status_text::jsonb;
        v_provider := lower(trim(COALESCE(parsed->>'provider', '')));
        v_api_key := translate(
          regexp_replace(COALESCE(parsed->>'apiKey', ''), '\s+', '', 'g'),
          chr(8203) || chr(8204) || chr(8205) || chr(65279),
          ''
        );

        IF v_provider = '' AND v_api_key LIKE 'sk-%' THEN
          v_provider := 'openai';
        END IF;

        IF v_provider NOT IN ('gemini', 'openai') OR length(trim(v_api_key)) = 0 THEN
          CONTINUE;
        END IF;

        v_base_url := NULLIF(trim(COALESCE(parsed->>'baseUrl', '')), '');
        v_model := COALESCE(trim(parsed->>'model'), '');
        v_updated_by := NULLIF(left(trim(COALESCE(parsed->>'updatedBy', '')), 64), '');

        BEGIN
          v_updated_at := COALESCE(
            NULLIF(trim(COALESCE(parsed->>'updatedAt', parsed->>'updated_at', '')), '')::timestamptz,
            rec.updated_at,
            now()
          );
        EXCEPTION WHEN OTHERS THEN
          v_updated_at := COALESCE(rec.updated_at, now());
        END;

        INSERT INTO public.room_ai_configs (
          pair_code,
          provider,
          api_key,
          base_url,
          model,
          owner_account_id,
          updated_by,
          updated_at
        )
        VALUES (
          rec.pair_code,
          v_provider,
          v_api_key,
          v_base_url,
          v_model,
          NULL,
          v_updated_by,
          v_updated_at
        )
        ON CONFLICT (pair_code) DO NOTHING;
      EXCEPTION WHEN OTHERS THEN
        -- 单条脏 JSON 或外键失配时跳过，避免整段迁移回滚
        CONTINUE;
      END;
    END LOOP;

    DELETE FROM public.user_status
    WHERE status_icon = 'ai_config';
  END IF;
END$$;

ALTER TABLE IF EXISTS public.couple_rooms
  DROP COLUMN IF EXISTS ai_config;

-- 4. 退房自动清理本人上传的共享 Key（延迟约束触发器：避开同事务内角色互换重绑时的临时 NULL 误删）
CREATE OR REPLACE FUNCTION public.cleanup_room_ai_config_on_leave()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cur_host UUID;
  v_cur_guest UUID;
BEGIN
  SELECT host_account_id, guest_account_id
  INTO v_cur_host, v_cur_guest
  FROM public.couple_rooms
  WHERE code = NEW.code;

  -- 若房间已删除，则外键级联已清理
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF OLD.host_account_id IS NOT NULL
     AND OLD.host_account_id IS DISTINCT FROM v_cur_host
     AND OLD.host_account_id IS DISTINCT FROM v_cur_guest THEN
    DELETE FROM public.room_ai_configs
    WHERE pair_code = NEW.code
      AND owner_account_id = OLD.host_account_id;
  END IF;

  IF OLD.guest_account_id IS NOT NULL
     AND OLD.guest_account_id IS DISTINCT FROM v_cur_host
     AND OLD.guest_account_id IS DISTINCT FROM v_cur_guest THEN
    DELETE FROM public.room_ai_configs
    WHERE pair_code = NEW.code
      AND owner_account_id = OLD.guest_account_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cleanup_room_ai_config_on_leave ON public.couple_rooms;
CREATE CONSTRAINT TRIGGER trg_cleanup_room_ai_config_on_leave
  AFTER UPDATE OF host_account_id, guest_account_id ON public.couple_rooms
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.cleanup_room_ai_config_on_leave();

-- 5. 严格 RLS 策略（room_ai_configs + user_status）
ALTER TABLE public.room_ai_configs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.room_ai_configs FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.room_ai_configs TO authenticated;

DROP POLICY IF EXISTS "room_ai_configs_select" ON public.room_ai_configs;
DROP POLICY IF EXISTS "room_ai_configs_insert" ON public.room_ai_configs;
DROP POLICY IF EXISTS "room_ai_configs_update" ON public.room_ai_configs;
DROP POLICY IF EXISTS "room_ai_configs_delete" ON public.room_ai_configs;

CREATE POLICY "room_ai_configs_select"
  ON public.room_ai_configs
  FOR SELECT
  TO authenticated
  USING (public.is_pair_room_member(pair_code));

CREATE POLICY "room_ai_configs_insert"
  ON public.room_ai_configs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_pair_room_member(pair_code));

CREATE POLICY "room_ai_configs_update"
  ON public.room_ai_configs
  FOR UPDATE
  TO authenticated
  USING (public.is_pair_room_member(pair_code))
  WITH CHECK (public.is_pair_room_member(pair_code));

CREATE POLICY "room_ai_configs_delete"
  ON public.room_ai_configs
  FOR DELETE
  TO authenticated
  USING (public.is_pair_room_member(pair_code) OR owner_account_id = auth.uid());

DO $$
BEGIN
  IF to_regclass('public.user_status') IS NOT NULL THEN
    ALTER TABLE public.user_status ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Allow public read-write for user_status" ON public.user_status;
    DROP POLICY IF EXISTS "Public user_status access" ON public.user_status;
    DROP POLICY IF EXISTS "user_status_member_all" ON public.user_status;

    CREATE POLICY "user_status_member_all"
      ON public.user_status
      FOR ALL
      TO authenticated
      USING (public.is_pair_room_member(pair_code))
      WITH CHECK (public.is_pair_room_member(pair_code));
  END IF;
END$$;

-- 6. Realtime 同步与 REPLICA IDENTITY FULL（保证 DELETE 携带 old.pair_code）
ALTER TABLE public.room_ai_configs REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'room_ai_configs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.room_ai_configs;
  END IF;
END$$;
