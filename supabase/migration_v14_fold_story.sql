-- ========================================================
-- DUOSPACE v14: 「盲写折纸故事」双人轻互动游戏数据库迁移脚本
-- 执行前提：已执行 migration_v8_accounts_and_match_codes.sql
-- 核心安全设计（与「默契同频」防偷看架构一致）：
--   1. fold_story_lines 为严格隔离表：REVOKE 全部客户端直连权限，
--      且绝不加入 supabase_realtime publication，彻底杜绝通过 WebSocket 偷看更早段落。
--   2. 全部读写走校对 auth.uid() 真实 slot + FOR UPDATE 行锁的 SECURITY DEFINER RPC：
--      - get_fold_story_state(p_session_id, p_player_slot)
--      - submit_fold_line(p_session_id, p_player_slot, p_author_name, p_content, p_twist_card)
--      - undo_last_fold_line(p_session_id, p_player_slot)
--      - get_fold_story_pending_info(p_room_code)
--   3. 同一房间同时最多保留 1 本 status = 'writing' 的进行中草稿（部分唯一索引）。
--   4. 完全不依赖 AI，不触碰喵喵币 / 喵喵卡 / 小红花等资产系统。
-- ========================================================

-- 0. 幂等确保 couple_posts 存在可空 meta JSONB 列（向后兼容全部旧动态）
ALTER TABLE IF EXISTS public.couple_posts
  ADD COLUMN IF NOT EXISTS meta JSONB;

-- 1. 房间成员鉴权与 slot 解析辅助函数
CREATE OR REPLACE FUNCTION public.get_fold_room_slot(p_room_code text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN r.host_account_id = auth.uid() THEN 'host'
    WHEN r.guest_account_id = auth.uid() THEN 'guest'
    ELSE NULL
  END
  FROM public.couple_rooms r
  WHERE r.code = p_room_code
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_fold_room_member(p_room_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.get_fold_room_slot(p_room_code) IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.get_fold_room_slot(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_fold_room_member(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_fold_room_slot(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_fold_room_member(text) TO authenticated;

-- 2. 会话表
CREATE TABLE IF NOT EXISTS public.fold_story_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  mode VARCHAR(20) NOT NULL CHECK (mode IN ('free_write', 'classic_slots')),
  classic_blind_all BOOLEAN NOT NULL DEFAULT false,
  theme VARCHAR(20) NOT NULL CHECK (theme IN ('funny', 'campus', 'sweet', 'mystery', 'scifi')),
  target_lines INTEGER NOT NULL CHECK (
    (mode = 'free_write' AND target_lines IN (6, 8, 10, 12))
    OR (mode = 'classic_slots' AND target_lines = 5)
  ),
  current_line_count INTEGER NOT NULL DEFAULT 0 CHECK (current_line_count >= 0),
  current_turn_slot VARCHAR(16) NOT NULL CHECK (current_turn_slot IN ('host', 'guest')),
  pending_twist_card TEXT,
  pending_twist_rerolls INTEGER NOT NULL DEFAULT 0 CHECK (pending_twist_rerolls >= 0 AND pending_twist_rerolls <= 2),
  status VARCHAR(16) NOT NULL DEFAULT 'writing' CHECK (status IN ('writing', 'revealed', 'abandoned')),
  moment_post_id UUID,
  created_by_slot VARCHAR(16) NOT NULL CHECK (created_by_slot IN ('host', 'guest')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fold_story_sessions_room_updated
  ON public.fold_story_sessions (room_code, updated_at DESC);

-- 单一进行中故事约束：同房间同时最多 1 本 writing 会话
CREATE UNIQUE INDEX IF NOT EXISTS uq_fold_story_active_room
  ON public.fold_story_sessions (room_code)
  WHERE status = 'writing';

-- 3. 段落隔离表（严禁开放给普通客户端直连与 Realtime publication）
CREATE TABLE IF NOT EXISTS public.fold_story_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.fold_story_sessions(id) ON DELETE CASCADE,
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  line_index INTEGER NOT NULL CHECK (line_index >= 1),
  slot_label TEXT,
  author_slot VARCHAR(16) NOT NULL CHECK (author_slot IN ('host', 'guest')),
  author_name VARCHAR(64) NOT NULL DEFAULT '',
  content TEXT NOT NULL CHECK (length(trim(content)) > 0),
  twist_card TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_fold_story_lines_session_index UNIQUE (session_id, line_index)
);

CREATE INDEX IF NOT EXISTS idx_fold_story_lines_session_idx
  ON public.fold_story_lines (session_id, line_index ASC);

-- 4. RLS 与权限
ALTER TABLE public.fold_story_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fold_story_lines ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.fold_story_sessions TO authenticated;
REVOKE ALL ON public.fold_story_lines FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "fold_story_sessions_all" ON public.fold_story_sessions;
CREATE POLICY "fold_story_sessions_all" ON public.fold_story_sessions
  FOR ALL TO authenticated
  USING (public.is_fold_room_member(room_code))
  WITH CHECK (public.is_fold_room_member(room_code));

-- 5. 防偷看 RPC：get_fold_story_state
CREATE OR REPLACE FUNCTION public.get_fold_story_state(
  p_session_id UUID,
  p_player_slot TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.fold_story_sessions%ROWTYPE;
  v_real_slot text;
  v_last_line public.fold_story_lines%ROWTYPE;
  v_has_last boolean := false;
  v_can_undo boolean := false;
  v_last_payload JSONB := NULL;
  v_lines JSONB := '[]'::jsonb;
  v_folded_count integer := 0;
BEGIN
  SELECT * INTO v_session FROM public.fold_story_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_real_slot := public.get_fold_room_slot(v_session.room_code);
  IF v_real_slot IS NULL THEN
    RAISE EXCEPTION '无权访问该房间';
  END IF;
  IF p_player_slot IS NOT NULL AND p_player_slot <> v_real_slot THEN
    RAISE EXCEPTION '玩家身份不匹配';
  END IF;

  IF v_session.status = 'revealed' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'session_id', l.session_id,
          'line_index', l.line_index,
          'slot_label', l.slot_label,
          'author_slot', l.author_slot,
          'author_name', l.author_name,
          'content', l.content,
          'twist_card', l.twist_card,
          'created_at', l.created_at
        )
        ORDER BY l.line_index ASC
      ),
      '[]'::jsonb
    )
    INTO v_lines
    FROM public.fold_story_lines l
    WHERE l.session_id = p_session_id;

    RETURN jsonb_build_object(
      'session', to_jsonb(v_session),
      'can_undo', false,
      'folded_count', 0,
      'last_line', NULL,
      'lines', v_lines
    );
  END IF;

  -- writing / abandoned：绝不下发全部段落
  SELECT * INTO v_last_line
  FROM public.fold_story_lines
  WHERE session_id = p_session_id
  ORDER BY line_index DESC
  LIMIT 1;
  v_has_last := FOUND;

  IF v_has_last THEN
    v_can_undo := (v_session.status = 'writing' AND v_last_line.author_slot = v_real_slot);

    IF v_session.mode = 'classic_slots' AND v_session.classic_blind_all AND v_last_line.author_slot <> v_real_slot THEN
      -- 全盲经典模式：对非作者不返回内容明文
      v_folded_count := v_session.current_line_count;
      v_last_payload := jsonb_build_object(
        'line_index', v_last_line.line_index,
        'slot_label', v_last_line.slot_label,
        'author_slot', v_last_line.author_slot,
        'author_name', v_last_line.author_name,
        'content', NULL,
        'twist_card', NULL,
        'created_at', v_last_line.created_at,
        'blind_hidden', true
      );
    ELSE
      -- 默认仅返回最后一句全文用于接龙，更早段落折叠计数
      v_folded_count := GREATEST(0, v_session.current_line_count - 1);
      v_last_payload := jsonb_build_object(
        'line_index', v_last_line.line_index,
        'slot_label', v_last_line.slot_label,
        'author_slot', v_last_line.author_slot,
        'author_name', v_last_line.author_name,
        'content', v_last_line.content,
        'twist_card', v_last_line.twist_card,
        'created_at', v_last_line.created_at,
        'blind_hidden', false
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'can_undo', v_can_undo,
    'folded_count', v_folded_count,
    'last_line', v_last_payload,
    'lines', '[]'::jsonb
  );
END;
$$;

-- 6. 提交新句 RPC：submit_fold_line（带 FOR UPDATE 行锁与字数校验）
CREATE OR REPLACE FUNCTION public.submit_fold_line(
  p_session_id UUID,
  p_player_slot TEXT,
  p_author_name TEXT,
  p_content TEXT,
  p_twist_card TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.fold_story_sessions%ROWTYPE;
  v_real_slot text;
  v_other_slot text;
  v_clean_content text;
  v_len integer;
  v_next_index integer;
  v_slot_label text := NULL;
  v_final_twist text;
  v_new_line public.fold_story_lines%ROWTYPE;
  v_slot_labels text[] := ARRAY['时间', '地点', '人物', '事件', '结局'];
  v_now TIMESTAMPTZ := now();
  v_all_lines JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO v_session
  FROM public.fold_story_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '故事不存在';
  END IF;

  v_real_slot := public.get_fold_room_slot(v_session.room_code);
  IF v_real_slot IS NULL THEN
    RAISE EXCEPTION '无权访问该房间';
  END IF;
  IF p_player_slot IS NOT NULL AND p_player_slot <> v_real_slot THEN
    RAISE EXCEPTION '玩家身份不匹配';
  END IF;

  IF v_session.status <> 'writing' THEN
    RAISE EXCEPTION '当前故事已结束，无法继续写入';
  END IF;
  IF v_session.current_turn_slot <> v_real_slot THEN
    RAISE EXCEPTION '当前轮到对方书写，请稍候';
  END IF;

  v_clean_content := trim(COALESCE(p_content, ''));
  v_len := char_length(v_clean_content);

  IF v_session.mode = 'free_write' THEN
    IF v_len < 8 OR v_len > 60 THEN
      RAISE EXCEPTION '自由折纸每句需在 8～60 字之间（当前 % 字）', v_len;
    END IF;
  ELSE
    IF v_len < 2 OR v_len > 30 THEN
      RAISE EXCEPTION '经典填空每格需在 2～30 字之间（当前 % 字）', v_len;
    END IF;
  END IF;

  v_next_index := v_session.current_line_count + 1;
  IF v_session.mode = 'classic_slots' AND v_next_index >= 1 AND v_next_index <= 5 THEN
    v_slot_label := v_slot_labels[v_next_index];
  END IF;

  v_final_twist := NULLIF(trim(COALESCE(p_twist_card, v_session.pending_twist_card, '')), '');
  v_other_slot := CASE WHEN v_real_slot = 'host' THEN 'guest' ELSE 'host' END;

  INSERT INTO public.fold_story_lines (
    session_id, room_code, line_index, slot_label, author_slot, author_name, content, twist_card, created_at
  )
  VALUES (
    p_session_id,
    v_session.room_code,
    v_next_index,
    v_slot_label,
    v_real_slot,
    left(COALESCE(NULLIF(trim(p_author_name), ''), '玩家'), 64),
    v_clean_content,
    v_final_twist,
    v_now
  )
  RETURNING * INTO v_new_line;

  IF v_next_index >= v_session.target_lines THEN
    UPDATE public.fold_story_sessions
    SET
      current_line_count = v_next_index,
      pending_twist_card = NULL,
      pending_twist_rerolls = 0,
      status = 'revealed',
      ended_at = v_now,
      updated_at = v_now
    WHERE id = p_session_id
    RETURNING * INTO v_session;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'session_id', l.session_id,
          'line_index', l.line_index,
          'slot_label', l.slot_label,
          'author_slot', l.author_slot,
          'author_name', l.author_name,
          'content', l.content,
          'twist_card', l.twist_card,
          'created_at', l.created_at
        )
        ORDER BY l.line_index ASC
      ),
      '[]'::jsonb
    )
    INTO v_all_lines
    FROM public.fold_story_lines l
    WHERE l.session_id = p_session_id;

    RETURN jsonb_build_object(
      'session', to_jsonb(v_session),
      'can_undo', false,
      'folded_count', 0,
      'last_line', NULL,
      'lines', v_all_lines
    );
  END IF;

  UPDATE public.fold_story_sessions
  SET
    current_line_count = v_next_index,
    current_turn_slot = v_other_slot,
    pending_twist_card = NULL,
    pending_twist_rerolls = 0,
    updated_at = v_now
  WHERE id = p_session_id
  RETURNING * INTO v_session;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'can_undo', true,
    'folded_count', GREATEST(0, v_next_index - 1),
    'last_line', jsonb_build_object(
      'line_index', v_new_line.line_index,
      'slot_label', v_new_line.slot_label,
      'author_slot', v_new_line.author_slot,
      'author_name', v_new_line.author_name,
      'content', v_new_line.content,
      'twist_card', v_new_line.twist_card,
      'created_at', v_new_line.created_at,
      'blind_hidden', false
    ),
    'lines', '[]'::jsonb
  );
END;
$$;

-- 7. 撤回重写 RPC：undo_last_fold_line（带 FOR UPDATE 行锁，对方已接句严禁撤回）
CREATE OR REPLACE FUNCTION public.undo_last_fold_line(
  p_session_id UUID,
  p_player_slot TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.fold_story_sessions%ROWTYPE;
  v_real_slot text;
  v_last_line public.fold_story_lines%ROWTYPE;
  v_now TIMESTAMPTZ := now();
BEGIN
  SELECT * INTO v_session
  FROM public.fold_story_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '故事不存在';
  END IF;

  v_real_slot := public.get_fold_room_slot(v_session.room_code);
  IF v_real_slot IS NULL THEN
    RAISE EXCEPTION '无权访问该房间';
  END IF;
  IF p_player_slot IS NOT NULL AND p_player_slot <> v_real_slot THEN
    RAISE EXCEPTION '玩家身份不匹配';
  END IF;

  IF v_session.status <> 'writing' THEN
    RAISE EXCEPTION '故事已揭晓或已结束，无法撤回';
  END IF;

  SELECT * INTO v_last_line
  FROM public.fold_story_lines
  WHERE session_id = p_session_id
  ORDER BY line_index DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION '当前还没有可撤回的段落';
  END IF;

  IF v_last_line.author_slot <> v_real_slot THEN
    RAISE EXCEPTION '对方已接句，无法撤回';
  END IF;

  DELETE FROM public.fold_story_lines WHERE id = v_last_line.id;

  UPDATE public.fold_story_sessions
  SET
    current_line_count = GREATEST(0, v_session.current_line_count - 1),
    current_turn_slot = v_real_slot,
    pending_twist_card = v_last_line.twist_card,
    pending_twist_rerolls = 0,
    updated_at = v_now
  WHERE id = p_session_id
  RETURNING * INTO v_session;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'undone_content', v_last_line.content,
    'undone_twist_card', v_last_line.twist_card
  );
END;
$$;

-- 8. 首页异步待接句角标 RPC（零正文泄露）
CREATE OR REPLACE FUNCTION public.get_fold_story_pending_info(p_room_code text)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_real_slot text;
  v_session public.fold_story_sessions%ROWTYPE;
  v_slot_labels text[] := ARRAY['时间', '地点', '人物', '事件', '结局'];
  v_next_index integer;
  v_next_label text := NULL;
BEGIN
  v_real_slot := public.get_fold_room_slot(p_room_code);
  IF v_real_slot IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_session
  FROM public.fold_story_sessions
  WHERE room_code = p_room_code
    AND status = 'writing'
  ORDER BY updated_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_next_index := v_session.current_line_count + 1;
  IF v_session.mode = 'classic_slots' AND v_next_index >= 1 AND v_next_index <= 5 THEN
    v_next_label := v_slot_labels[v_next_index];
  END IF;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'mode', v_session.mode,
    'current_line_count', v_session.current_line_count,
    'target_lines', v_session.target_lines,
    'next_line_index', v_next_index,
    'next_slot_label', v_next_label,
    'is_my_turn', (v_session.current_turn_slot = v_real_slot)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_fold_story_state(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_fold_line(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.undo_last_fold_line(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_fold_story_pending_info(TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_fold_story_state(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_fold_line(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.undo_last_fold_line(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_fold_story_pending_info(TEXT) TO authenticated;

-- 9. Realtime 仅开放会话元信息表（绝对不包含 fold_story_lines！）
ALTER TABLE public.fold_story_sessions REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'fold_story_sessions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.fold_story_sessions;
  END IF;
END$$;
