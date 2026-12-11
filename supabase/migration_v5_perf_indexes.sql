-- ========================================================
-- DUOSPACE 联机与加载性能优化：数据库复合索引迁移脚本 (v5)
-- 说明：请在 Supabase Dashboard -> SQL Editor 中粘贴执行
-- ========================================================

-- 1. 动态空间：按房间码 + 时间倒序分页拉取最近动态
CREATE INDEX IF NOT EXISTS idx_couple_posts_pair_created_desc
  ON public.couple_posts (pair_code, created_at DESC);

-- 2. 你画我猜：按房间码 + 时间倒序拉取消息与对局
CREATE INDEX IF NOT EXISTS idx_draw_messages_pair_created_desc
  ON public.draw_messages (pair_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_draw_sessions_pair_created_desc
  ON public.draw_sessions (pair_code, created_at DESC);

-- 3. GuessWhat：按房间码 + 时间拉取提问与猜词记录
CREATE INDEX IF NOT EXISTS idx_guess_questions_pair_created_asc
  ON public.guess_questions (pair_code, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_guess_records_pair_created_desc
  ON public.guess_records (pair_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_guess_sessions_pair_created_desc
  ON public.guess_sessions (pair_code, created_at DESC);

-- 4. 徽章流水、表态、余额与状态表索引
CREATE INDEX IF NOT EXISTS idx_badge_logs_pair_created_desc
  ON public.badge_logs (pair_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_post_reactions_pair_code
  ON public.post_reactions (pair_code);

CREATE INDEX IF NOT EXISTS idx_badge_balances_pair_code
  ON public.badge_balances (pair_code);

CREATE INDEX IF NOT EXISTS idx_user_status_pair_code
  ON public.user_status (pair_code);
