# DUOSPACE · 双人极简互动空间 状态快照 (PROGRESS.md)

## 1. 核心架构与部署配置
- **托管平台**：Cloudflare Workers Static Assets（[wrangler.toml](wrangler.toml) + [worker.js](worker.js)，自动化拉取 GitHub `main` 分支构建 `./out` 纯静态产物）。
- **线上生产地址**：`https://duo-game-space.a8425w.workers.dev/`
- **架构铁律**：100% Next.js 纯静态导出（`output: 'export'`，`images: { unoptimized: true }`），零服务端 API 路由与 SSR，客户端直连 Supabase SDK（可选 `/sb-proxy` 同域边缘反代）与大模型 REST 接口。
- **自动推送机制**：本地 `npm run build` 预检通过后，自动提交并 push 到 GitHub `main` 分支。

## 2. 全站主题配色规范（已锁定）
- **烟青煤灰 (Deep Slate Indigo)**：`#545E79` —— 主操作按钮、行动点、发言气泡、深色卡片主体；
- **丁香青蓝 (Muted Lavender Blue)**：`#83949C` / `#BDC6E3` —— 次级交互元素、通用卡片与输入框浅边框；
- **清霜淡水蓝 (Soft Periwinkle Ice)**：`#D9E2EC` / `#EEF2F6` —— 高亮气泡胶囊、选中卡片浅底、徽章背景；
- **精致冷暗灰 (Dark Accent)**：`#2C3345` / `#33405C` —— 顶部导航栏 Header、深色弹窗底色与主文字；
- **全局护眼底色 (Base Page Fill)**：`#EEF2F6` —— 沉浸温润双人空间底色。

## 3. 本轮完成：双人联机全链路性能优化 + 全局共享 AI 设置
1. **阶段一 & 二（全局会话与单频道架构）**：
   - 彻底移除 `PairAuthContext` 12 秒写库心跳死循环，改为 **Realtime Presence** 毫秒级在线感知；
   - 实现 `localStorage` SWR 乐观首屏 0ms 秒开渲染与后台静默房间校验；
   - 合并全站为全局唯一房间频道 `duo_room_${pairCode}`，暴露 `sendBroadcast`/`onBroadcast` 事件总线（`DRAW:*` / `GUESS:*` / `MOMENTS:*` / `ROOM:*`），彻底淘汰各页面独立通道与 `postgres_changes`；
   - 增加切后台 >30 秒自动释放连接、切回前台重连恢复；在 `layout.tsx` 注入 Supabase `preconnect`/`dns-prefetch`；使用 `next/dynamic` 懒加载 `GlobalSettingsModal`。
   - 同步完成 **全局设置与房间双端共享 AI Key**（`Navbar.tsx` 齿轮入口 + `GlobalSettingsModal` + `guessAI.ts` `ROOM:AI_CONFIG_SYNC`）。
2. **阶段三（Moments 动态空间性能重构）**：
   - 5 张表查询改为 `Promise.all` 并发，移除 `fetchAllData` 对 `posts.length` 的依赖；
   - 接入 `.limit(30)` 逆序游标分页与顶部「加载更早记录」增量拉取；
   - 图片传输升级：取消 800ms 强行塞 Base64 进库，Storage 上传超时放宽至 5000ms，成功后通过 `MOMENTS:IMAGE_READY` 双端热替换为 CDN URL。
3. **阶段四（GuessWhat 二十问优化）**：
   - `guess_questions` 与 `guess_records` 改为 `Promise.all` 并发查询，移除 `selectedTheme` 对初始化的依赖；
   - 全面改用增量广播载荷按 `id` 幂等合并。
4. **阶段五（你画我猜帧压缩与断线恢复）**：
   - `getNormalizedPoint` 截断 4 位小数 + 紧凑元组阵列 `c_batch` 传输压缩，单包体积减少约 65%~70%；
   - 新增 `DRAW:SYNC_REQ` / `DRAW:SYNC_RES` 分片重连画布恢复协议。
5. **阶段六（复合索引与 Cloudflare Workers 边缘反代）**：
   - 新增 `supabase/migration_v5_perf_indexes.sql`（高频复合索引）与 `supabase/migration_v4_room_ai_config.sql`；
   - 新增 `wrangler.toml` 与 `worker.js`（支持 `/sb-proxy/*` WebSocket/REST 透传反代及 `/_next/static/*` immutable 强缓存），`client.ts` 支持 `NEXT_PUBLIC_SUPABASE_PROXY_PATH` 可选反代开关。

## 4. 验证与构建结论
- **类型检查与静态编译**：`npx tsc --noEmit` 零报错，`npm run build` Exit code 0，全站 8 个静态路由成功导出至 `./out`。
