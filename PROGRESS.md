# DUOSPACE · 双人极简互动空间 状态快照 (PROGRESS.md)

## 1. 核心架构与部署配置
- **托管平台**：Cloudflare Workers Static Assets（[wrangler.toml](wrangler.toml) + [worker.js](worker.js) + [public/_headers](public/_headers)）。
- **线上生产地址**：`https://duo-game-space.a8425w.workers.dev/`
- **架构铁律**：100% Next.js 纯静态导出（`output: 'export'`，`images: { unoptimized: true }`），零服务端 API 路由与 SSR。
- **自动推送机制**：本地 `npm run build` 预检通过后，自动提交并 push 到 GitHub `main` 分支。

## 2. 本轮完成：联机稳定性、跨海延迟与存储并发深度调优
1. **阶段一（边缘缓存、反代净化与动静分离）**：
   - 静态缓存 `/_next/static/*` 下沉至 `public/_headers`（`immutable` 零 Worker 计费）；`wrangler.toml` `run_worker_first` 收敛至 `["/sb-proxy/*"]`；
   - `worker.js` 转发前剥离 `cf-*`、`x-forwarded-*` 等上游冲突头，消除同源 CF 反代 Error 1000 / WAF 拦截；
   - `client.ts` 支持 `NEXT_PUBLIC_SUPABASE_WS_DIRECT='true'` 动静分离（REST 走 `/sb-proxy`，WebSocket 直连源站）；`layout.tsx` 仅在非代理或 WS 直连时按需注入 `preconnect`。
2. **阶段二（移动端防反杀、5s 环形缓存与上线对账）**：
   - `PairAuthContext` 新增 `hiddenAtRef` 与 `document.visibilityState !== 'hidden'` 校验，阻止 iOS/微信冻结定时器唤醒反杀新连接；
   - 新增 5 秒状态事件缓存 `recentEventsRef`，新挂载监听器立即回放未过期状态帧；`partnerOnline` 变 `true` 后延迟 800ms 触发静默对账。
3. **阶段三（你画我猜整型编码、限流余量与防刷新快照）**：
   - 微批次间隔由 35ms 调为 45ms（~22fps），`getNormalizedPoint` 改为 `0~10000` 整数编码（渲染统一 `/ 10000`）；
   - `DRAW:SYNC_RES` 每 80 段分片加入 50ms 间隔防限流；`pointerup`/清屏/撤回触发 3 秒防抖快照写入 `draw_sessions.strokes_snapshot`。
4. **阶段四（动态空间单阶段图传、缓存保护与收敛查询）**：
   - 改用本地 `Blob URL` 零等待乐观上屏（卸载/替换自动 `revokeObjectURL`），传毕 Storage（5000ms 超时）后单次 `INSERT` + 单次 `MOMENTS:NEW_POST` 广播；
   - `persistPostsCache` 限制最近 30 条且剥离 >4KB Base64；`badge_logs` 限 20 条，`post_reactions` 按当页 `postIds` `.in('post_id', ...)` 精确查询。
5. **阶段五（Guess 单调版本号、原子 RPC 与防撞房）**：
   - `GUESS:STATE_UPDATE` 附带单调递增逻辑版本号 `rev`，严格丢弃乱序旧帧；
   - 新增 `supabase/migration_v6_atomic_perf.sql`（含 `draw_sessions.strokes_snapshot` 与 `increment_badge_balance` 原子 RPC）并在 `moments/page.tsx` 接入；
   - `generateSafe4DigitCode` 过滤四连号/顺子/对称号/高频黑名单并支持撞房自动重试，默认随机非规律 4 位 PIN。

## 3. 验证与构建结论
- **待办 SQL**：需在 Supabase SQL Editor 执行 `supabase/migration_v5_perf_indexes.sql` 与 `supabase/migration_v6_atomic_perf.sql`。
