# DUOSPACE · 双人极简互动空间 状态快照 (PROGRESS.md)

## 1. 核心架构与部署配置
- **托管平台**：Cloudflare Workers Static Assets（[wrangler.toml](wrangler.toml) + [worker.js](worker.js) + [public/_headers](public/_headers)）。
- **线上生产地址**：`https://duo-game-space.a8425w.workers.dev/`
- **架构铁律**：100% Next.js 纯静态导出（`output: 'export'`，`images: { unoptimized: true }`），零服务端 API 路由与 SSR。
- **自动推送机制**：本地 `npm run build` 预检通过后，自动提交并 push 到 GitHub `main` 分支。

## 2. 本轮完成：联机边界竞态与资源细节收口（基于 `cf03aa5`）
1. **GuessWhat 单调时间戳 `rev`（`src/app/guess/page.tsx`）**：
   - 改用单调递增毫秒时间戳 `Math.max(Date.now(), revRef.current + 1)`，初始化时从数据库 `updated_at`/`created_at` 恢复 `revRef`；`reset: true` 重置指令跳过丢弃拦截。
2. **动静分离 `Request` 兼容性与持久化外链还原（`src/lib/supabase/client.ts`、`src/app/moments/page.tsx`）**：
   - `proxiedFetch` 支持 `Request` 入参直接透传 `fetch(nextUrl, initOrReq)`，防止移动端上传 `Blob` 报错 `Body is unusable`；
   - `normalizeSupabasePublicUrl` 将反代前缀还原为原始 `NEXT_PUBLIC_SUPABASE_URL` 后再写入数据库与广播。
3. **你画我猜结算清快照与分片去重重绘（`src/app/draw/page.tsx`）**：
   - 超时/猜中进入 `settled` 时取消 3 秒防抖快照定时器并写入 `strokes_snapshot: null`；
   - `DRAW:SYNC_RES` 按 `strokeId` + 线段坐标暂存去重，仅在尾片（或 600ms 兜底）统一执行一次 `redrawAll()`。
4. **防初进房双倍查库与 `pagehide` 加速离线（`src/context/PairAuthContext.tsx`）**：
   - 新增 `mountedAtRef` 区分初进房与 >3s 后的中途重连再触发 800ms 对账；注册 `pagehide` 立即执行 `channel.untrack()`。

## 3. 待办 SQL 与构建验证
- **待办 SQL**：请在 Supabase SQL Editor 执行 `supabase/migration_v5_perf_indexes.sql` 与 `supabase/migration_v6_atomic_perf.sql`。
