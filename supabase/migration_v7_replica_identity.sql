-- ========================================================
-- DUOSPACE Realtime DELETE 过滤兜底修复迁移脚本 (v7)
-- 说明：请在 Supabase Dashboard -> SQL Editor 中粘贴执行
-- 背景：couple_rooms(code)、couple_posts(pair_code)、post_reactions(pair_code)
--       和 user_status(pair_code) 在前端订阅了非主键列 filter；开启 REPLICA IDENTITY FULL
--       后，PostgreSQL WAL 才会携带完整 old 行供 DELETE/UPDATE 过滤与回调读取。
-- ========================================================

ALTER TABLE public.couple_rooms REPLICA IDENTITY FULL;
ALTER TABLE public.couple_posts REPLICA IDENTITY FULL;
ALTER TABLE public.post_reactions REPLICA IDENTITY FULL;
ALTER TABLE public.user_status REPLICA IDENTITY FULL;
