-- ========================================================
-- DUOSPACE 联机稳定性与并发安全迁移脚本 (v6)
-- 说明：请在 Supabase Dashboard -> SQL Editor 中粘贴执行
-- ========================================================

-- 1. 为你画我猜会话表补充防刷新画布快照字段
ALTER TABLE public.draw_sessions
  ADD COLUMN IF NOT EXISTS strokes_snapshot jsonb;

-- 2. 徽章/小红花余额原子增减 RPC，消除双端并发写入覆盖丢失
CREATE OR REPLACE FUNCTION public.increment_badge_balance(
  p_pair_code text,
  p_role text,
  p_badge_type text,
  p_delta int
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id text;
  v_new_count int;
BEGIN
  IF p_role IN ('host', 'guest') THEN
    v_user_id := 'pair_' || p_pair_code || '_' || p_role;
  ELSE
    v_user_id := p_role;
  END IF;

  INSERT INTO public.badge_balances (pair_code, user_id, badge_type, count, updated_at)
  VALUES (p_pair_code, v_user_id, p_badge_type, GREATEST(0, p_delta), now())
  ON CONFLICT (pair_code, user_id, badge_type)
  DO UPDATE SET
    count = GREATEST(0, public.badge_balances.count + p_delta),
    updated_at = now()
  RETURNING public.badge_balances.count INTO v_new_count;

  RETURN v_new_count;
END;
$$;

GRANT EXECUTE ON FUNCTION public.increment_badge_balance(text, text, text, int) TO anon, authenticated;
