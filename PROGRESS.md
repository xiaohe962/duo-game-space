# DUOSPACE · 双人极简互动空间 状态快照 (PROGRESS.md)

## 1. 核心架构与部署配置
- **托管平台**：Cloudflare Workers Static Assets（[wrangler.toml](wrangler.toml) + [worker.js](worker.js) + [public/_headers](public/_headers)）。
- **线上生产地址**：`https://duo-game-space.a8425w.workers.dev/`
- **架构铁律**：100% Next.js 纯静态导出（`output: 'export'`，`images: { unoptimized: true }`），零服务端 API 路由与 SSR。
- **自动推送机制**：本地 `npm run build` 预检通过后，自动提交并 push 到 GitHub `main` 分支。

## 2. 近期核心演进与状态
1. **边缘代理与静态缓存下沉**：
   - `public/_headers` 为 `/_next/static/*` 配置 `immutable` 长期缓存，`wrangler.toml` 将 `run_worker_first` 收敛至 `["/sb-proxy", "/sb-proxy/*"]`；
   - `worker.js` 剥离 `cf-*`/`x-forwarded-*` 等上游冲突头并完整透传 HTTP 与 WebSocket 握手；`src/lib/supabase/client.ts` 支持 `NEXT_PUBLIC_SUPABASE_WS_DIRECT='true'` 动静分离。
2. **实时同步、移动端唤醒与并发一致性（含 `5a34858` 修复）**：
   - `PairAuthContext` 维护全局唯一房间频道与 Presence 在线感知，支持 5 秒状态环形缓存、`visibilitychange` 防唤醒反杀及 `pagehide` 快速 `untrack`；
   - 统一数据库记录 UUID 主键与状态竞态防护，[migration_v7_replica_identity.sql](supabase/migration_v7_replica_identity.sql) 为核心同步表开启 `REPLICA IDENTITY FULL`；
   - GuessWhat 采用单调毫秒时间戳 `rev` 与 `reset: true` 跳过策略；你画我猜采用 `0~10000` 整型压缩、45ms 微批次与 3 秒防抖快照（结算时显式清空）；动态空间采用 `Blob URL` 单阶段图传、30 条/4KB 缓存保护及 `increment_badge_balance` 原子 RPC。
3. **Gemini 503 高负载自动降级与冷却**：
   - `src/lib/ai/guessAI.ts` 新增 `503/UNAVAILABLE`、`500/502/504`、瞬时 `429` 与 `AbortError` 超时的识别及自动模型降级（避免单模型高负载卡死），并提高非零思考模式输出上限至 `max(maxTokens * 4, 2048)`；
   - 持久化模型临时冷却（`503` 3 分钟 / `5xx`/超时 2 分钟 / `429` 1 分钟 / `limit:0` 10 分钟 / `404` 30 分钟）与 10 分钟模型发现列表缓存，总预算 28s / 降级单次 10s，单模型瞬态故障自动退避重试 1 次。
4. **独立「美食地图」模块（`/food`）**：
   - 使用 `d3-geo` + `d3-zoom` + `topojson-client` 渲染离线矢量地图，静态数据落盘于 `public/geo/`（`china_provinces.json` + `countries-110m.json`），零外部地图 CDN 依赖；对 DataV GeoJSON 执行球面绕向修正（含 `100000_JD`），剔除世界底图 `156`/`158`/`344`/`446` 重叠区，缩放阈值自动合并/拆分中国区域与角标；
   - 两层数据结构（菜品百科层 + 店铺体验层，一菜多地）与三档吸附抽屉（收起/半屏/全屏），支持跨层状态筛选与 0 店筛选、3 态气泡切状态、重名追加地区提醒、「今天吃啥」随机抽签、7 个默认海外大区及国家迁移/安全删除转移、带版本与枚举校验的 JSON 导入/导出备份；
   - 数据库脚本见 [migration_v11_food_map.sql](supabase/migration_v11_food_map.sql)（4 张独立表 + `is_food_room_member` RLS + 索引 + `REPLICA IDENTITY FULL` + Realtime 订阅），无 Supabase 配置时自动回退 `localStorage` 演示模式。
5. **独立「海龟汤」推理游戏模块（`/turtle-soup`）**：
   - 复用 `guessAI.ts` 导出的 `callLLM`（零重复降级/冷却逻辑）、`GlobalSettingsModal` 与 `couple_posts` 纯结果动态发布（无资产耦合、零剧透）；
   - 四大汤种（清汤/红汤/黑汤/恋爱与日常）共 20 道精选本地逻辑题库、AI 现场随机出题、自定义题库（含 AI 拆解核心真相点）与黑汤安全拦截友好提示；
   - 三种模式（`coop_ai` 轮流/跳过/双人投票看汤底/共享 3 次提示、`human_host` 汤底严密隔离/手动勾选进度/4 大按钮判定、`solo_ai` 自由提问/二次确认看汤底）、5 档筛选气泡、共享线索板（无便签区）及 Realtime 同步；
   - 数据库脚本见 [migration_v12_turtle_soup.sql](supabase/migration_v12_turtle_soup.sql)（3 张表 + `is_turtle_soup_room_member` RLS + 索引 + `REPLICA IDENTITY FULL` + Realtime 订阅）。
6. **独立「默契同频」双人轻互动模块（`/sync-match`）**：
   - 60 道精选内置题库（4 分类 × 15 题，二选一/四选一/滑条/联想短词各 15 题）、房间自定义题库、可选 AI 主题出题（复用 `callLLM`）及 `sync_match_played_history` 去重随机抽题；
   - 严格防偷看机制：[migration_v13_sync_match.sql](supabase/migration_v13_sync_match.sql) 隔离 `sync_match_answers`（禁止客户端直连且不入 Realtime publication），全部答案读写走校对 `auth.uid()` 身份的 `SECURITY DEFINER` RPC，Broadcast 仅传 `{ locked: true }`；
   - 支持实时翻牌（仪式感 `3-2-1` / 极速展开）、异步连抽与补答定位（首页显示 `有 X 题待作答` 角标）、滑条双气泡差值连线、`word` 题「算我们默契！」改判投票、随时结算战报卡；
   - 动态空间最小扩展支持极简战报卡片（`couple_posts.meta` JSONB + `post_type: 'sync_match_report'`），点击「查看详情」弹出完整战报，兼容全部旧动态与海龟汤动态。
7. **独立「盲写折纸故事」模块（`/fold-story`）**：
   - 纯本地零 AI 零资产耦合：5 种画风 × 7 条共 35 条脑洞开头、10 条经典「时间」灵感词、30 张通用「折纸任务卡」；
   - 严格防偷看隔离：[migration_v14_fold_story.sql](supabase/migration_v14_fold_story.sql) 撤销 `fold_story_lines` 客户端直连权限且不入 Realtime publication，全部读写走校对 `auth.uid()` 真实 `slot` + `FOR UPDATE` 行锁的 `SECURITY DEFINER` RPC，部分唯一索引约束同房间最多 1 本 `writing` 草稿；
   - 支持自由折纸（`6/8/10/12` 句，8–60 字）与经典填空（固定 5 步，2–30 字，可选全盲不看上一格）、撤回重写自动回填草稿与任务卡、3D `rotateX` 折纸逐段展开/自动连翻/全部展开/重播、主页异步待接句角标；
   - 动态空间最小扩展支持极简卡片（`post_type: 'fold_story_report'`），点击「查看详情」弹出全文并支持重播折纸展开动画。
8. **AI 接入安全加固与架构模块化重构（纯前端 BYOK + 受控表 + 无密钥广播）**：
   - 将原 1,437 行 `src/lib/ai/guessAI.ts` 拆分为 6 个模块：[types.ts](src/lib/ai/types.ts)、[config.ts](src/lib/ai/config.ts)、[openaiAdapter.ts](src/lib/ai/openaiAdapter.ts)、[geminiAdapter.ts](src/lib/ai/geminiAdapter.ts)、[client.ts](src/lib/ai/client.ts)、[guessAI.ts](src/lib/ai/guessAI.ts)（保留全部兼容导出与 `callLLM`）；
   - 数据库脚本见 [migration_v12_room_ai_security.sql](supabase/migration_v12_room_ai_security.sql)：新增 `is_pair_room_member(text)`、`room_ai_configs` 独立表（严格 RLS + `REPLICA IDENTITY FULL` + Realtime）、安全 PL/pgSQL 迁移旧 `user_status` `ai_config` 并删 `couple_rooms.ai_config`、`couple_rooms` `AFTER UPDATE` 退房自动清理本人 Key 触发器、收紧 `user_status` RLS；
   - `config.ts` 与 `PairAuthContext.tsx` 彻底隔离房间键（`duo_room_ai_config_${pairCode}`）与个人键（`duo_guess_ai_config`），`getAIConfig(pairCode)` 取消隐式读 `duo_pair_code`（并同步给 `turtleSoupAI.ts`、`syncMatchAI.ts` 及调用方补齐可选 `pairCode` 透传），远端返回 `null` 主动清僵尸 Key，Broadcast 仅发无密钥变更信号，`room_ai_configs` 表未创建时自动降级旧 `user_status`；
   - OpenAI/Gemini 适配器增强：`normalizeOpenAIEndpoint` 智能路径与 404 回退、响应体超时与 `AbortSignal` 取消、推理模型参数兼容与 400 回退、429/5xx 退避重试、`listOpenAIModels`、Gemini 原生 `systemInstruction` 与回退、空文本走降级与冷却、能力/fallback 缓存 TTL 与 key 隔离、排除 `gemma-*`、`callAIJson` 平衡括号提取与中文错误、`testAIConnection`；
   - `GlobalSettingsModal.tsx` 拆分 `useEffect`（修复改昵称清空未保存 AI 配置 Bug）、增加保存范围切换与准确隐私说明、OpenAI 预设/模型拉取/连接测试、内联报错与 `saving` 锁；`guess/page.tsx` 与 `draw/page.tsx` 增加轮次 epoch 与中止竞态防护、内联非阻塞错误条、排重/分类/`drawHint` 与顶栏长模型名截断；移除无引用的 `AISettingsModal.tsx`，`.env.example` 补充静态导出安全提醒。
9. **目录迁移与可移植性检查**：
   - 本地项目已整体迁移至独立目录 `duospace`；全仓源码、`.bat` 脚本（均采用 `cd /d "%~dp0"`）与说明文档已清理完毕，零旧绝对路径硬编码依赖。

## 3. 2026-12-28 双账号（`visitor1` / `visitor2`）线上全功能巡检与修复
1. **已验证正常**：
   - 双账号登录与 6 位匹配码配对（含从 `closed` 历史房间直接重配）、大厅 Presence 在线感知与规则弹窗、移动端 `390×844` 全 8 路由零横向溢出；
   - `GlobalSettingsModal` 改昵称保留未保存 AI Key；`你画我猜`（选词、不透题、实时画笔同步 2318px、错误/正确竞猜与结算）；`GuessWhat`（自定义出题、不透题、提问/回答同步、直接猜中结算）；`动态空间`（发帖实时同步、涂鸦/打卡弹窗、删除清理）；
   - 本地 `out/` 静态产物演示模式验证 `/food`、`/turtle-soup`、`/sync-match`、`/fold-story` 与固定页脚设置弹窗均零报错。
2. **本次已修复代码问题**：
   - [migration_v12_room_ai_security.sql](supabase/migration_v12_room_ai_security.sql)：修复旧 Key 迁移 SQL 在 PostgreSQL 标准字符串下使用 `'\u200B-\u200D\uFEFF'` 导致正则异常或误删字符的 Bug，改为 `translate(regexp_replace(..., '\s+', '', 'g'), chr(8203)||chr(8204)||chr(8205)||chr(65279), '')`；
   - [config.ts](src/lib/ai/config.ts)：为缺失 `room_ai_configs` 表（`PGRST205`/`42P01`）增加 5 分钟内存冷却（根治每次登录/切页重复 21+ 次 404 请求风暴），主动保存时重置冷却；远端无配置时改为复用 `clearLocalRoomAIConfig(pairCode, true)` 避免无本地缓存也触发事件；
   - [client.ts](src/lib/supabase/client.ts) + [useFoodMap.ts](src/hooks/useFoodMap.ts) / [useTurtleSoup.ts](src/hooks/useTurtleSoup.ts) / [useSyncMatch.ts](src/hooks/useSyncMatch.ts) / [useFoldStory.ts](src/hooks/useFoldStory.ts)：新增 `isMissingSchemaError` 识别 PostgREST `PGRST205`/`PGRST202` 与 `Could not find the table/function`，未建表时展示明确中文 SQL 执行提示而非英文 schema cache 报错；
   - [syncMatch/storage.ts](src/lib/syncMatch/storage.ts) & [foldStory/storage.ts](src/lib/foldStory/storage.ts)：为大厅待办角标 RPC（`get_sync_pending_count` / `get_fold_story_pending_info`）增加 5 分钟缺失冷却，避免每次进大厅重复 404；
   - [GlobalSettingsModal.tsx](src/components/common/GlobalSettingsModal.tsx)：将「清除 / 取消 / 保存」移出滚动区域改为固定底部栏（`form="global-settings-form"`），解决矮桌面视口（1280×800）按钮被裁切问题。

## 4. 待办 SQL（线上数据库实测尚未执行，需用户在 Supabase SQL Editor 依次运行）
- **线上实测缺失（均返回 `PGRST205` / `PGRST202`）**：
  1. `supabase/migration_v11_food_map.sql`（缺失 `food_overseas_regions`、`food_dishes`、`food_dish_regions`、`food_shops`）
  2. `supabase/migration_v12_turtle_soup.sql`（缺失 `turtle_soup_sessions`、`turtle_soup_custom_puzzles` 等）
  3. `supabase/migration_v13_sync_match.sql`（缺失 `sync_match_sessions`、`sync_match_custom_prompts` 及 RPC `get_sync_pending_count` 等）
  4. `supabase/migration_v14_fold_story.sql`（缺失 `fold_story_sessions` 及 RPC `get_fold_story_pending_info` 等）
  5. `supabase/migration_v12_room_ai_security.sql`（缺失 `room_ai_configs`，已修复迁移正则 Bug）
- **前置脚本（按需确认）**：`migration_v5_perf_indexes.sql`、`migration_v6_atomic_perf.sql`、`migration_v7_replica_identity.sql`、`migration_v8_accounts_and_match_codes.sql`、`migration_v10_fix_session_rejoin_and_remove_legacy.sql`。
- **执行 SQL 后的下一步**：重新对 `visitor1` / `visitor2` 执行 `/food`、`/turtle-soup`、`/sync-match`、`/fold-story` 与房间共享 AI Key 的线上双端联机回归测试（以及 Cloudflare 重新部署后的 `room_ai_configs` 冷却与设置弹窗实测）。
