-- ========================================================
-- 双人互动空间 - 房间共享 AI 配置扩展脚本 (v4.0)
-- 目的：支持房间内任意一位玩家配置 API Key 后，双端实时共享 AI 算力
-- ========================================================

-- 1. 为 couple_rooms 房间表增加 ai_config JSONB 字段
ALTER TABLE IF EXISTS public.couple_rooms
ADD COLUMN IF NOT EXISTS ai_config JSONB DEFAULT NULL;

-- 2. 确保 user_status 表的 RLS 允许房间成员读取与写入共享扩展信息
ALTER TABLE IF EXISTS public.user_status ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies 
        WHERE tablename = 'user_status' AND policyname = 'Public user_status access'
    ) THEN
        CREATE POLICY "Public user_status access"
        ON public.user_status
        FOR ALL
        USING (true)
        WITH CHECK (true);
    END IF;
END $$;
