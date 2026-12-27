-- ========================================================
-- DUOSPACE v12: 「海龟汤」推理游戏模块数据库迁移脚本
-- 执行前提：已执行 migration_v8_accounts_and_match_codes.sql
-- 特点：
--   1. 完全独立，不触碰喵喵币 / 喵喵卡 / 小红花等资产系统
--   2. 基于 couple_rooms.code (room_code) + auth.uid() 严格房间隔离
--   3. 全部 3 张表开启 RLS、索引、REPLICA IDENTITY FULL 与 Realtime 推送
--   4. 幂等安全，可重复执行
-- ========================================================

-- 0. 房间成员鉴权辅助函数
CREATE OR REPLACE FUNCTION public.is_turtle_soup_room_member(p_room_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.couple_rooms r
    WHERE r.code = p_room_code
      AND (r.host_account_id = auth.uid() OR r.guest_account_id = auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION public.is_turtle_soup_room_member(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_turtle_soup_room_member(text) TO authenticated;

-- 1. 海龟汤对局会话表
CREATE TABLE IF NOT EXISTS public.turtle_soup_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  mode VARCHAR(16) NOT NULL CHECK (mode IN ('coop_ai', 'human_host', 'solo_ai')),
  host_slot VARCHAR(16) CHECK (host_slot IS NULL OR host_slot IN ('host', 'guest')),
  current_turn_slot VARCHAR(16) CHECK (current_turn_slot IS NULL OR current_turn_slot IN ('host', 'guest')),
  puzzle_source VARCHAR(16) NOT NULL CHECK (puzzle_source IN ('builtin', 'ai', 'custom')),
  puzzle_id TEXT,
  soup_type VARCHAR(16) NOT NULL CHECK (soup_type IN ('clear', 'red', 'black', 'couple')),
  puzzle_snapshot JSONB NOT NULL,
  matched_point_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(16) NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'solved', 'revealed')),
  hint_count INTEGER NOT NULL DEFAULT 0 CHECK (hint_count >= 0 AND hint_count <= 3),
  pinned_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  reveal_votes JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_recap TEXT,
  moment_post_id UUID,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_turtle_soup_sessions_room_updated
  ON public.turtle_soup_sessions (room_code, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_turtle_soup_sessions_room_status
  ON public.turtle_soup_sessions (room_code, status);

-- 2. 海龟汤问答与系统消息表（外键级联删除）
CREATE TABLE IF NOT EXISTS public.turtle_soup_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.turtle_soup_sessions(id) ON DELETE CASCADE,
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('player', 'host', 'ai', 'system')),
  sender_slot VARCHAR(16),
  sender_name VARCHAR(64) NOT NULL DEFAULT '',
  msg_type VARCHAR(24) NOT NULL CHECK (msg_type IN ('question', 'guess_bottom', 'hint', 'skip_turn', 'system')),
  content TEXT NOT NULL DEFAULT '',
  verdict VARCHAR(16) CHECK (
    verdict IS NULL OR verdict IN ('YES', 'NO', 'IRRELEVANT', 'PARTIAL', 'SOLVED', 'NOT_YET')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_turtle_soup_messages_session_created
  ON public.turtle_soup_messages (session_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_turtle_soup_messages_room
  ON public.turtle_soup_messages (room_code);

-- 3. 房间自定义题库表
CREATE TABLE IF NOT EXISTS public.turtle_soup_custom_puzzles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  soup_type VARCHAR(16) NOT NULL CHECK (soup_type IN ('clear', 'red', 'black', 'couple')),
  title VARCHAR(120) NOT NULL CHECK (length(trim(title)) > 0),
  surface TEXT NOT NULL CHECK (length(trim(surface)) > 0),
  bottom TEXT NOT NULL CHECK (length(trim(bottom)) > 0),
  key_points JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by VARCHAR(64) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_turtle_soup_custom_puzzles_room_created
  ON public.turtle_soup_custom_puzzles (room_code, created_at DESC);

-- 4. 启用 RLS 并授权 authenticated 房间成员读写
ALTER TABLE public.turtle_soup_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.turtle_soup_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.turtle_soup_custom_puzzles ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.turtle_soup_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.turtle_soup_messages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.turtle_soup_custom_puzzles TO authenticated;

-- turtle_soup_sessions policies
DROP POLICY IF EXISTS "turtle_soup_sessions_select" ON public.turtle_soup_sessions;
DROP POLICY IF EXISTS "turtle_soup_sessions_insert" ON public.turtle_soup_sessions;
DROP POLICY IF EXISTS "turtle_soup_sessions_update" ON public.turtle_soup_sessions;
DROP POLICY IF EXISTS "turtle_soup_sessions_delete" ON public.turtle_soup_sessions;

CREATE POLICY "turtle_soup_sessions_select" ON public.turtle_soup_sessions
  FOR SELECT TO authenticated USING (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_sessions_insert" ON public.turtle_soup_sessions
  FOR INSERT TO authenticated WITH CHECK (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_sessions_update" ON public.turtle_soup_sessions
  FOR UPDATE TO authenticated USING (public.is_turtle_soup_room_member(room_code)) WITH CHECK (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_sessions_delete" ON public.turtle_soup_sessions
  FOR DELETE TO authenticated USING (public.is_turtle_soup_room_member(room_code));

-- turtle_soup_messages policies
DROP POLICY IF EXISTS "turtle_soup_messages_select" ON public.turtle_soup_messages;
DROP POLICY IF EXISTS "turtle_soup_messages_insert" ON public.turtle_soup_messages;
DROP POLICY IF EXISTS "turtle_soup_messages_update" ON public.turtle_soup_messages;
DROP POLICY IF EXISTS "turtle_soup_messages_delete" ON public.turtle_soup_messages;

CREATE POLICY "turtle_soup_messages_select" ON public.turtle_soup_messages
  FOR SELECT TO authenticated USING (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_messages_insert" ON public.turtle_soup_messages
  FOR INSERT TO authenticated WITH CHECK (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_messages_update" ON public.turtle_soup_messages
  FOR UPDATE TO authenticated USING (public.is_turtle_soup_room_member(room_code)) WITH CHECK (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_messages_delete" ON public.turtle_soup_messages
  FOR DELETE TO authenticated USING (public.is_turtle_soup_room_member(room_code));

-- turtle_soup_custom_puzzles policies
DROP POLICY IF EXISTS "turtle_soup_custom_puzzles_select" ON public.turtle_soup_custom_puzzles;
DROP POLICY IF EXISTS "turtle_soup_custom_puzzles_insert" ON public.turtle_soup_custom_puzzles;
DROP POLICY IF EXISTS "turtle_soup_custom_puzzles_update" ON public.turtle_soup_custom_puzzles;
DROP POLICY IF EXISTS "turtle_soup_custom_puzzles_delete" ON public.turtle_soup_custom_puzzles;

CREATE POLICY "turtle_soup_custom_puzzles_select" ON public.turtle_soup_custom_puzzles
  FOR SELECT TO authenticated USING (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_custom_puzzles_insert" ON public.turtle_soup_custom_puzzles
  FOR INSERT TO authenticated WITH CHECK (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_custom_puzzles_update" ON public.turtle_soup_custom_puzzles
  FOR UPDATE TO authenticated USING (public.is_turtle_soup_room_member(room_code)) WITH CHECK (public.is_turtle_soup_room_member(room_code));
CREATE POLICY "turtle_soup_custom_puzzles_delete" ON public.turtle_soup_custom_puzzles
  FOR DELETE TO authenticated USING (public.is_turtle_soup_room_member(room_code));

-- 5. 开启 Realtime 与 REPLICA IDENTITY FULL
ALTER TABLE public.turtle_soup_sessions REPLICA IDENTITY FULL;
ALTER TABLE public.turtle_soup_messages REPLICA IDENTITY FULL;
ALTER TABLE public.turtle_soup_custom_puzzles REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'turtle_soup_sessions',
    'turtle_soup_messages',
    'turtle_soup_custom_puzzles'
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
