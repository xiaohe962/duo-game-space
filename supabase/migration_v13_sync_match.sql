-- ========================================================
-- DUOSPACE v13: 「默契同频」双人轻互动游戏数据库迁移脚本
-- 执行前提：已执行 migration_v8_accounts_and_match_codes.sql
-- 核心安全设计：
--   1. sync_match_answers 为隔离表：禁止客户端直连 SELECT/INSERT/UPDATE/DELETE，
--      且绝不加入 supabase_realtime publication，彻底杜绝未揭晓前偷看对方答案。
--   2. 所有答案读写统一通过 SECURITY DEFINER RPC（校对 auth.uid() 在 couple_rooms 的真实 slot）：
--      - submit_sync_answer(p_round_id, p_player_slot, p_answer_payload)
--      - get_sync_session_state(p_session_id, p_player_slot)
--      - vote_sync_word_match(p_round_id, p_player_slot)
--      - get_sync_pending_count(p_room_code)
--      - get_sync_report_detail(p_session_id)
--   3. couple_posts 幂等增加可空 meta JSONB 列，向后兼容全部旧动态与海龟汤动态。
--   4. 完全独立，不触碰喵喵币 / 喵喵卡 / 小红花等资产系统。
-- ========================================================

-- 0. 扩展 couple_posts 关联战报元数据列（向后兼容，可空）
ALTER TABLE IF EXISTS public.couple_posts
  ADD COLUMN IF NOT EXISTS meta JSONB;

-- 1. 房间成员鉴权与 slot 解析辅助函数
CREATE OR REPLACE FUNCTION public.get_sync_room_slot(p_room_code text)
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

CREATE OR REPLACE FUNCTION public.is_sync_room_member(p_room_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.get_sync_room_slot(p_room_code) IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.get_sync_room_slot(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_sync_room_member(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_sync_room_slot(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_sync_room_member(text) TO authenticated;

-- 词条标准化辅助（用于 word 题型数据库事务内自动判同频）
CREATE OR REPLACE FUNCTION public.normalize_sync_word(p_raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(
    regexp_replace(
      COALESCE(p_raw, ''),
      '[\s,，.。!！?？;；:：、''"“”‘’()（）\[\]【】·\-—_~～]+',
      '',
      'g'
    )
  );
$$;

-- 2. 会话表
CREATE TABLE IF NOT EXISTS public.sync_match_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  categories JSONB NOT NULL DEFAULT '["daily","romance","know_each_other","right_now"]'::jsonb,
  prompt_types JSONB NOT NULL DEFAULT '["binary","four_choice","slider","word"]'::jsonb,
  status VARCHAR(16) NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'finished')),
  total_answered INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  match_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  report_snapshot JSONB,
  moment_post_id UUID,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sync_match_sessions_room_updated
  ON public.sync_match_sessions (room_code, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_sync_match_sessions_room_status
  ON public.sync_match_sessions (room_code, status);

-- 3. 回合表（仅存题目与状态元数据，绝不存放未揭晓答案明文）
CREATE TABLE IF NOT EXISTS public.sync_match_rounds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.sync_match_sessions(id) ON DELETE CASCADE,
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  round_index INTEGER NOT NULL CHECK (round_index >= 0),
  prompt_source VARCHAR(16) NOT NULL CHECK (prompt_source IN ('builtin', 'custom', 'ai')),
  prompt_id TEXT,
  category VARCHAR(32) NOT NULL CHECK (category IN ('daily', 'romance', 'know_each_other', 'right_now')),
  prompt_type VARCHAR(16) NOT NULL CHECK (prompt_type IN ('binary', 'four_choice', 'slider', 'word')),
  prompt_payload JSONB NOT NULL,
  revealed_at TIMESTAMPTZ,
  is_matched BOOLEAN,
  match_score INTEGER CHECK (match_score IS NULL OR (match_score >= 0 AND match_score <= 100)),
  manual_match_votes JSONB NOT NULL DEFAULT '[]'::jsonb,
  next_ready_slots JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_slot VARCHAR(16) CHECK (created_by_slot IS NULL OR created_by_slot IN ('host', 'guest')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sync_match_rounds_session_index UNIQUE (session_id, round_index)
);

CREATE INDEX IF NOT EXISTS idx_sync_match_rounds_session_idx
  ON public.sync_match_rounds (session_id, round_index ASC);

CREATE INDEX IF NOT EXISTS idx_sync_match_rounds_room
  ON public.sync_match_rounds (room_code);

-- 4. 隔离答案表（禁止直连读写，禁止加入 Realtime publication）
CREATE TABLE IF NOT EXISTS public.sync_match_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id UUID NOT NULL REFERENCES public.sync_match_rounds(id) ON DELETE CASCADE,
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  player_slot VARCHAR(16) NOT NULL CHECK (player_slot IN ('host', 'guest')),
  answer_payload JSONB NOT NULL,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sync_match_answers_round_slot UNIQUE (round_id, player_slot)
);

CREATE INDEX IF NOT EXISTS idx_sync_match_answers_round
  ON public.sync_match_answers (round_id);

-- 5. 房间自定义题库表
CREATE TABLE IF NOT EXISTS public.sync_match_custom_prompts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  category VARCHAR(32) NOT NULL CHECK (category IN ('daily', 'romance', 'know_each_other', 'right_now')),
  prompt_type VARCHAR(16) NOT NULL CHECK (prompt_type IN ('binary', 'four_choice', 'slider', 'word')),
  payload JSONB NOT NULL,
  created_by VARCHAR(64) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sync_match_custom_prompts_room
  ON public.sync_match_custom_prompts (room_code, created_at DESC);

-- 6. 已玩题目去重记录表
CREATE TABLE IF NOT EXISTS public.sync_match_played_history (
  room_code VARCHAR(4) NOT NULL REFERENCES public.couple_rooms(code) ON DELETE CASCADE,
  prompt_key TEXT NOT NULL,
  played_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (room_code, prompt_key)
);

-- 7. 启用 RLS
ALTER TABLE public.sync_match_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_match_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_match_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_match_custom_prompts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_match_played_history ENABLE ROW LEVEL SECURITY;

-- 非敏感表授予 authenticated 房间成员权限
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sync_match_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sync_match_rounds TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sync_match_custom_prompts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sync_match_played_history TO authenticated;

-- 严格撤销 sync_match_answers 的直接表访问权限（仅允许 SECURITY DEFINER RPC 操作）
REVOKE ALL ON public.sync_match_answers FROM PUBLIC, anon, authenticated;

-- sync_match_sessions policies
DROP POLICY IF EXISTS "sync_match_sessions_all" ON public.sync_match_sessions;
CREATE POLICY "sync_match_sessions_all" ON public.sync_match_sessions
  FOR ALL TO authenticated
  USING (public.is_sync_room_member(room_code))
  WITH CHECK (public.is_sync_room_member(room_code));

-- sync_match_rounds policies
DROP POLICY IF EXISTS "sync_match_rounds_all" ON public.sync_match_rounds;
CREATE POLICY "sync_match_rounds_all" ON public.sync_match_rounds
  FOR ALL TO authenticated
  USING (public.is_sync_room_member(room_code))
  WITH CHECK (public.is_sync_room_member(room_code));

-- sync_match_custom_prompts policies
DROP POLICY IF EXISTS "sync_match_custom_prompts_all" ON public.sync_match_custom_prompts;
CREATE POLICY "sync_match_custom_prompts_all" ON public.sync_match_custom_prompts
  FOR ALL TO authenticated
  USING (public.is_sync_room_member(room_code))
  WITH CHECK (public.is_sync_room_member(room_code));

-- sync_match_played_history policies
DROP POLICY IF EXISTS "sync_match_played_history_all" ON public.sync_match_played_history;
CREATE POLICY "sync_match_played_history_all" ON public.sync_match_played_history
  FOR ALL TO authenticated
  USING (public.is_sync_room_member(room_code))
  WITH CHECK (public.is_sync_room_member(room_code));

-- 8. 核心防偷看 RPC：submit_sync_answer
CREATE OR REPLACE FUNCTION public.submit_sync_answer(
  p_round_id UUID,
  p_player_slot TEXT,
  p_answer_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_round public.sync_match_rounds%ROWTYPE;
  v_real_slot text;
  v_other_slot text;
  v_other_answer JSONB;
  v_is_matched boolean := false;
  v_match_score integer := 0;
  v_my_val numeric;
  v_other_val numeric;
  v_diff numeric;
  v_now TIMESTAMPTZ := now();
  v_total_answered integer;
  v_matched_count integer;
  v_match_rate numeric(5,2);
  v_answers_count integer;
BEGIN
  SELECT * INTO v_round FROM public.sync_match_rounds WHERE id = p_round_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '回合不存在';
  END IF;

  v_real_slot := public.get_sync_room_slot(v_round.room_code);
  IF v_real_slot IS NULL THEN
    RAISE EXCEPTION '无权访问该房间';
  END IF;
  -- 以服务端 auth.uid() 绑定身份为准，防止伪造 slot 偷看对方答案
  IF p_player_slot IS NOT NULL AND p_player_slot <> v_real_slot THEN
    RAISE EXCEPTION '玩家身份不匹配';
  END IF;

  v_other_slot := CASE WHEN v_real_slot = 'host' THEN 'guest' ELSE 'host' END;

  INSERT INTO public.sync_match_answers (round_id, room_code, player_slot, answer_payload, locked_at)
  VALUES (p_round_id, v_round.room_code, v_real_slot, p_answer_payload, v_now)
  ON CONFLICT (round_id, player_slot) DO NOTHING;

  SELECT COUNT(*) INTO v_answers_count
  FROM public.sync_match_answers
  WHERE round_id = p_round_id;

  IF v_answers_count < 2 THEN
    RETURN jsonb_build_object(
      'locked', true,
      'revealed', false,
      'my_answer', (
        SELECT answer_payload FROM public.sync_match_answers
        WHERE round_id = p_round_id AND player_slot = v_real_slot
      ),
      'partner_locked', false
    );
  END IF;

  -- 集齐 2 份答案：事务内判定并揭晓
  SELECT answer_payload INTO v_other_answer
  FROM public.sync_match_answers
  WHERE round_id = p_round_id AND player_slot = v_other_slot;

  SELECT answer_payload INTO p_answer_payload
  FROM public.sync_match_answers
  WHERE round_id = p_round_id AND player_slot = v_real_slot;

  IF v_round.revealed_at IS NULL THEN
    IF v_round.prompt_type IN ('binary', 'four_choice') THEN
      v_is_matched := COALESCE(p_answer_payload->>'value', '') <> ''
        AND COALESCE(p_answer_payload->>'value', '') = COALESCE(v_other_answer->>'value', '');
      v_match_score := CASE WHEN v_is_matched THEN 100 ELSE 0 END;
    ELSIF v_round.prompt_type = 'slider' THEN
      v_my_val := COALESCE((p_answer_payload->>'value')::numeric, 50);
      v_other_val := COALESCE((v_other_answer->>'value')::numeric, 50);
      v_diff := abs(v_my_val - v_other_val);
      v_is_matched := v_diff <= 15;
      v_match_score := GREATEST(0, LEAST(100, round(100 - v_diff)::integer));
    ELSIF v_round.prompt_type = 'word' THEN
      v_is_matched := public.normalize_sync_word(p_answer_payload->>'value') <> ''
        AND public.normalize_sync_word(p_answer_payload->>'value') = public.normalize_sync_word(v_other_answer->>'value');
      v_match_score := CASE WHEN v_is_matched THEN 100 ELSE 0 END;
    END IF;

    UPDATE public.sync_match_rounds
    SET
      revealed_at = v_now,
      is_matched = v_is_matched,
      match_score = v_match_score
    WHERE id = p_round_id
    RETURNING * INTO v_round;

    -- 刷新会话实时汇总统计
    SELECT
      COUNT(*) FILTER (WHERE revealed_at IS NOT NULL),
      COUNT(*) FILTER (WHERE revealed_at IS NOT NULL AND is_matched IS TRUE)
    INTO v_total_answered, v_matched_count
    FROM public.sync_match_rounds
    WHERE session_id = v_round.session_id;

    v_match_rate := CASE WHEN v_total_answered > 0
      THEN round((v_matched_count::numeric / v_total_answered::numeric) * 100, 1)
      ELSE 0 END;

    UPDATE public.sync_match_sessions
    SET
      total_answered = v_total_answered,
      matched_count = v_matched_count,
      match_rate = v_match_rate,
      updated_at = v_now
    WHERE id = v_round.session_id;
  END IF;

  RETURN jsonb_build_object(
    'locked', true,
    'revealed', true,
    'revealed_at', v_round.revealed_at,
    'is_matched', v_round.is_matched,
    'match_score', v_round.match_score,
    'my_answer', p_answer_payload,
    'partner_answer', v_other_answer,
    'partner_locked', true
  );
END;
$$;

-- 9. 核心防偷看 RPC：get_sync_session_state
CREATE OR REPLACE FUNCTION public.get_sync_session_state(
  p_session_id UUID,
  p_player_slot TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.sync_match_sessions%ROWTYPE;
  v_real_slot text;
  v_other_slot text;
  v_rounds JSONB;
BEGIN
  SELECT * INTO v_session FROM public.sync_match_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_real_slot := public.get_sync_room_slot(v_session.room_code);
  IF v_real_slot IS NULL THEN
    RAISE EXCEPTION '无权访问该房间';
  END IF;
  IF p_player_slot IS NOT NULL AND p_player_slot <> v_real_slot THEN
    RAISE EXCEPTION '玩家身份不匹配';
  END IF;

  v_other_slot := CASE WHEN v_real_slot = 'host' THEN 'guest' ELSE 'host' END;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'session_id', r.session_id,
        'room_code', r.room_code,
        'round_index', r.round_index,
        'prompt_source', r.prompt_source,
        'prompt_id', r.prompt_id,
        'category', r.category,
        'prompt_type', r.prompt_type,
        'prompt_payload', r.prompt_payload,
        'revealed_at', r.revealed_at,
        'is_matched', r.is_matched,
        'match_score', r.match_score,
        'manual_match_votes', r.manual_match_votes,
        'next_ready_slots', r.next_ready_slots,
        'created_by_slot', r.created_by_slot,
        'created_at', r.created_at,
        'my_answer', my_a.answer_payload,
        'my_locked_at', my_a.locked_at,
        'partner_locked', (pt_a.id IS NOT NULL),
        -- 关键防偷看：仅当双方已揭晓（revealed_at IS NOT NULL）才返回对方答案明文
        'partner_answer', CASE WHEN r.revealed_at IS NOT NULL THEN pt_a.answer_payload ELSE NULL END
      )
      ORDER BY r.round_index ASC
    ),
    '[]'::jsonb
  )
  INTO v_rounds
  FROM public.sync_match_rounds r
  LEFT JOIN public.sync_match_answers my_a
    ON my_a.round_id = r.id AND my_a.player_slot = v_real_slot
  LEFT JOIN public.sync_match_answers pt_a
    ON pt_a.round_id = r.id AND pt_a.player_slot = v_other_slot
  WHERE r.session_id = p_session_id;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'rounds', v_rounds,
    'my_slot', v_real_slot
  );
END;
$$;

-- 10. word 题型「算我们默契！」投票 RPC
CREATE OR REPLACE FUNCTION public.vote_sync_word_match(
  p_round_id UUID,
  p_player_slot TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_round public.sync_match_rounds%ROWTYPE;
  v_real_slot text;
  v_votes jsonb;
  v_has_host boolean;
  v_has_guest boolean;
  v_total_answered integer;
  v_matched_count integer;
  v_match_rate numeric(5,2);
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_round FROM public.sync_match_rounds WHERE id = p_round_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '回合不存在';
  END IF;
  IF v_round.prompt_type <> 'word' OR v_round.revealed_at IS NULL THEN
    RAISE EXCEPTION '仅已揭晓的同频联想词支持改判';
  END IF;

  v_real_slot := public.get_sync_room_slot(v_round.room_code);
  IF v_real_slot IS NULL THEN
    RAISE EXCEPTION '无权访问该房间';
  END IF;
  IF p_player_slot IS NOT NULL AND p_player_slot <> v_real_slot THEN
    RAISE EXCEPTION '玩家身份不匹配';
  END IF;

  v_votes := COALESCE(v_round.manual_match_votes, '[]'::jsonb);
  IF NOT (v_votes ? v_real_slot) THEN
    v_votes := v_votes || to_jsonb(v_real_slot);
  END IF;

  v_has_host := (v_votes ? 'host');
  v_has_guest := (v_votes ? 'guest');

  UPDATE public.sync_match_rounds
  SET
    manual_match_votes = v_votes,
    is_matched = CASE WHEN (v_has_host AND v_has_guest) THEN true ELSE is_matched END,
    match_score = CASE WHEN (v_has_host AND v_has_guest) THEN 100 ELSE match_score END
  WHERE id = p_round_id
  RETURNING * INTO v_round;

  IF v_has_host AND v_has_guest THEN
    SELECT
      COUNT(*) FILTER (WHERE revealed_at IS NOT NULL),
      COUNT(*) FILTER (WHERE revealed_at IS NOT NULL AND is_matched IS TRUE)
    INTO v_total_answered, v_matched_count
    FROM public.sync_match_rounds
    WHERE session_id = v_round.session_id;

    v_match_rate := CASE WHEN v_total_answered > 0
      THEN round((v_matched_count::numeric / v_total_answered::numeric) * 100, 1)
      ELSE 0 END;

    UPDATE public.sync_match_sessions
    SET
      total_answered = v_total_answered,
      matched_count = v_matched_count,
      match_rate = v_match_rate,
      updated_at = v_now
    WHERE id = v_round.session_id;
  END IF;

  RETURN jsonb_build_object(
    'manual_match_votes', v_round.manual_match_votes,
    'is_matched', v_round.is_matched,
    'match_score', v_round.match_score
  );
END;
$$;

-- 11. 首页待补答角标计数 RPC（仅计数，不暴露答案）
CREATE OR REPLACE FUNCTION public.get_sync_pending_count(p_room_code text)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_real_slot text;
  v_other_slot text;
  v_count integer;
BEGIN
  v_real_slot := public.get_sync_room_slot(p_room_code);
  IF v_real_slot IS NULL THEN
    RETURN 0;
  END IF;
  v_other_slot := CASE WHEN v_real_slot = 'host' THEN 'guest' ELSE 'host' END;

  SELECT COUNT(*)::integer INTO v_count
  FROM public.sync_match_rounds r
  JOIN public.sync_match_sessions s ON s.id = r.session_id
  JOIN public.sync_match_answers pt_a ON pt_a.round_id = r.id AND pt_a.player_slot = v_other_slot
  LEFT JOIN public.sync_match_answers my_a ON my_a.round_id = r.id AND my_a.player_slot = v_real_slot
  WHERE s.room_code = p_room_code
    AND s.status = 'playing'
    AND my_a.id IS NULL;

  RETURN COALESCE(v_count, 0);
END;
$$;

-- 12. 战报详情查询 RPC（仅返回已揭晓回合及双方答案）
CREATE OR REPLACE FUNCTION public.get_sync_report_detail(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.sync_match_sessions%ROWTYPE;
  v_rounds JSONB;
BEGIN
  SELECT * INTO v_session FROM public.sync_match_sessions WHERE id = p_session_id;
  IF NOT FOUND OR NOT public.is_sync_room_member(v_session.room_code) THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'round_index', r.round_index,
        'category', r.category,
        'prompt_type', r.prompt_type,
        'prompt_payload', r.prompt_payload,
        'is_matched', r.is_matched,
        'match_score', r.match_score,
        'host_answer', ha.answer_payload,
        'guest_answer', ga.answer_payload
      )
      ORDER BY r.round_index ASC
    ),
    '[]'::jsonb
  )
  INTO v_rounds
  FROM public.sync_match_rounds r
  LEFT JOIN public.sync_match_answers ha ON ha.round_id = r.id AND ha.player_slot = 'host'
  LEFT JOIN public.sync_match_answers ga ON ga.round_id = r.id AND ga.player_slot = 'guest'
  WHERE r.session_id = p_session_id
    AND r.revealed_at IS NOT NULL;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'revealed_rounds', v_rounds
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_sync_answer(UUID, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_sync_session_state(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.vote_sync_word_match(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_sync_pending_count(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_sync_report_detail(UUID) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.submit_sync_answer(UUID, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_sync_session_state(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.vote_sync_word_match(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_sync_pending_count(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_sync_report_detail(UUID) TO authenticated;

-- 13. Realtime 仅开放非敏感表（绝对不包含 sync_match_answers！）
ALTER TABLE public.sync_match_sessions REPLICA IDENTITY FULL;
ALTER TABLE public.sync_match_rounds REPLICA IDENTITY FULL;
ALTER TABLE public.sync_match_custom_prompts REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'sync_match_sessions',
    'sync_match_rounds',
    'sync_match_custom_prompts'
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
