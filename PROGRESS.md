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

## 3. 2026-12-28 双账号（`visitor1` / `visitor2`）线上全功能巡检与复核修复
1. **线上实测已验证正常（含 `4dd3751`、`a2053c5`、`b3f44b8`）**：
   - 账号与配对：双账号登录、退出账号重登、`GlobalSettingsModal` 改昵称并实时同步至对端（已恢复原昵称）、退出房间、生成 6 位匹配码并重新配对回 `/lobby`（已恢复双端配对态）；
   - 大厅与设置：Presence 在线感知、整页跳转跨页 `sessionStorage` 冷却（`room_ai_configs` / `get_sync_pending_count` / `get_fold_story_pending_info` 在 `/`→`/lobby`→`/food`→`/turtle-soup`→`/sync-match`→`/fold-story` 全链路仅首次各触发 1 次 404，零额外 4xx）、设置弹窗固定底部栏（1280×800 与 390×844 均完整可见）；
   - `/food` 报错态：未建表报错时正确隐藏「添加第一道美食」空状态引导并展示 `migration_v11_food_map.sql` 提示与重试按钮；
   - `你画我猜`：R6 选词态与三阶段徽章/揭晓、画笔实时同步、整笔撤销同步（`(2321,2601) → (0,0)`）、清屏同步（`(1923,2175) → (0,0)`）、错/对竞猜结算、互换角色进入下一轮；
   - `GuessWhat`：自定义出题与 IME 防误提交、不透题、提问/回答同步、猜对与认输揭晓、互换角色进入下一轮；
   - `动态空间`：发帖实时同步、表情表态同步、引用回复条与消息同步、资产账本弹窗与涂鸦弹窗打开、测试数据删除清理（`deleted=2, leftover=false`）；
   - 移动端 `390×844` 全 8 路由零横向溢出；非缺失表/RPC 零意外 HTTP 错误与零 `pageerror`。
2. **代码问题修复（含首轮 `4dd3751`、复核加固 `a2053c5`/`b3f44b8` 与本轮审查修复）**：
   - [migration_v12_room_ai_security.sql](supabase/migration_v12_room_ai_security.sql)：修复旧 Key 迁移 SQL 在标准字符串下误用 `'\u200B-\u200D\uFEFF'` 正则 Bug；兼容 camelCase `updatedAt` 时间戳；将 `trg_cleanup_room_ai_config_on_leave` 改为 `DEFERRABLE INITIALLY DEFERRED` 约束触发器并复查提交时真实槽位，防止 `join_room_by_match_code` 同事务内临时置空槽位时误删共享 AI Key；
   - [client.ts](src/lib/supabase/client.ts) + [config.ts](src/lib/ai/config.ts) + [syncMatch/storage.ts](src/lib/syncMatch/storage.ts) + [foldStory/storage.ts](src/lib/foldStory/storage.ts)：新增 `isMissingSchemaError` 与基于内存 + `sessionStorage` 的 5 分钟缺失表/RPC 冷却辅助函数（解决首轮纯内存冷却在 Next.js 静态导出多页整页跳转时仍重复触发 6 次 `room_ai_configs` 404 的问题）；修复 `clearLocalRoomAIConfig` 在本地无缓存时仍无条件清空 Gemini 模型缓存的问题；主动保存/清除共享 Key 时重置冷却；
   - [food/page.tsx](src/app/food/page.tsx)：当加载报错（如未建表）且菜品为空时隐藏误导性的「还没有记录任何美食 / 添加第一道美食」空状态引导；
   - [draw/page.tsx](src/app/draw/page.tsx)：修复顶栏状态徽章在选词与结算阶段仍显示「作画中 / 竞猜中」的问题（改为 `选词中 / 等待选词 / 已结算`），并在 `settled` 阶段让猜词方顶栏揭晓正确答案；
   - [guess/page.tsx](src/app/guess/page.tsx)：自定义词语输入框补齐回车键（`Enter`）直接出题并拦截中文输入法合成期（`!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229`）；补充 `handleSelectWord` 阶段/角色防重入校验并清理跨回合残留输入（`customWord`、`questionInput`、`guessInput`）；
   - [moments/page.tsx](src/app/moments/page.tsx)：聊天输入框 `onKeyDown` 回车发送补齐 `!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229` 拦截，修复中文输入法确认候选词误发送问题；
   - [GlobalSettingsModal.tsx](src/components/common/GlobalSettingsModal.tsx)：将「清除 / 取消 / 保存」与 `saveError` 错误提示一并固定于底部栏（`form="global-settings-form"`），确保矮桌面与移动端任何滚动位置点击保存均能立即看到操作栏与报错信息；
   - [useFoodMap.ts](src/hooks/useFoodMap.ts) / [useTurtleSoup.ts](src/hooks/useTurtleSoup.ts) / [useSyncMatch.ts](src/hooks/useSyncMatch.ts) / [useFoldStory.ts](src/hooks/useFoldStory.ts)：统一改用 `isMissingSchemaError` 展示含 SQL 文件名的明确中文提示。

## 4. SQL 迁移执行与线上双端复测结论（2026-12-28）
- **全部 5 份迁移脚本已在线上 Supabase 执行并验证通过（全路由 `HTTP_ERRORS: []`、`PAGE_ERRORS: []`，零迁移警告）**：
  1. `supabase/migration_v11_food_map.sql`：实测新建一菜多地（2 省）、Realtime 双端同步、重名提醒、添加店铺（`201`，`rating: 9.2`、`avg_price: 55`）、3 态气泡切状态（`已吃过 → 想吃`）双端实时同步、随机抽签、级联删除清理至 `共 0 道特色菜` 全部通过；
  2. `supabase/migration_v12_turtle_soup.sql`：实测 `human_host` 模式主持面板展示与侦探端汤底严格隔离、实时提问、主持人判「是」同步、钉选计数切换（`0 → 1 → 0`）、揭晓结算全部通过；
  3. `supabase/migration_v13_sync_match.sql`：实测开局、单方锁定等待、对端防偷看隔离（未锁不露答案）、双方答齐揭晓、结算战报卡全部通过；
  4. `supabase/migration_v14_fold_story.sql`：实测经典填空开局、撤回重写回填草稿、盲写折叠堆叠、5 句接龙完成与全部展开揭晓全部通过；
  5. `supabase/migration_v12_room_ai_security.sql`：实测 `room_ai_configs` 写入、双端实时同步、清除及刷新后无僵尸 Key 全部通过。
- **待后续按需优化的小项（非阻断）**：
  - `/food` 单次 `POST`/`PATCH` 会触发多次 `postgres_changes` 引起的重复全量 `GET` 刷新（可后续对 `loadDataset` 做轻防抖）；
  - `src/app/draw/page.tsx` 的 `inputGuess` 在重开/下一轮可考虑顺手清空。

## 5. 真实 Google 测试 Key（`AQ.` 新格式）全量 AI 功能实测与优化（2026-12-28）
- **实测发现（浏览器直连 Edge 27 模型基准 + 全部 13 项 AI 功能实测）**：
  - `AQ.` 新格式密钥在浏览器 `v1beta ?key=` 直连可用；`gemini-2.5-flash` / `2.5-flash-lite` / `2.5-pro` / `4-argon` 对新用户已 `404` 下线；
  - `gemini-3.8/3.7/3.5-flash` 普遍 `503` 或 15s 超时，而 `flash-lite` 系列极速稳定（`gemini-flash-lite-latest` 2.2s、`gemini-3.1-flash-lite` 1.4s、`gemini-3.5-flash-lite` 2.3s、`gemini-3-flash-preview` 1.1s）；
  - 原 `scoreGeminiModel` 把重型 `flash` 排在 `flash-lite` 前导致自动匹配容易耗尽总预算；
  - `gemini-3.5-flash-lite` 与 `gemini-flash-lite-latest` 拒绝 `thinkingBudget: 0`（返回通用 `400 invalid argument`），必须用 `thinkingLevel: 'minimal'`；`gemini-3.1-flash-lite` 用 `thinkingBudget: 0` 更快（1.5s vs 5.0s）；
  - `EXCLUDED_GEMINI_MODEL_RE` 漏排了 `transcribe`（400）与 `omni`（429）；`gemini-3-flash-preview` 在 `finish=MAX_TOKENS` 时返回截断文本 `"Here is the JSON"` 绕过空文本检查；
  - Prompt 实战问题：`guess.stageHint` 易脑补具体类别；`turtle.judgeGuess` 的 `missing_nudge` 易剧透未命中道具；`turtle.genClear`（清汤）易跑偏到凶杀题材；`guess.words` 易照搬示例词。
- **已落地优化**：
  - [geminiAdapter.ts](src/lib/ai/geminiAdapter.ts)：排除 `transcribe|omni`；升级 `thinkingMode`（`budget_zero` / `level_minimal` / `none`）与 `duo_gemini_model_cache_v3`，按模型选默认模式并支持 `400 invalid argument` 自动逐级降级；`scoreGeminiModel` 提升 `flash-lite`/`flash-8b` 优先级；JSON 模式下检测 `finishReason=MAX_TOKENS` 截断非 JSON 并触发自动降级；
  - [guessAI.ts](src/lib/ai/guessAI.ts) & [turtleSoupAI.ts](src/lib/ai/turtleSoupAI.ts)：加固 `generateStageHint`（禁脑补类别）、`generateWordCandidates`（禁照搬示例词）、`generateTurtleSoupPuzzle`（清汤/恋爱禁凶杀死亡恐怖）、`judgeTurtleSoupGuessBottom`（`missing_nudge` 禁剧透未命中名词/道具）；
  - [GlobalSettingsModal.tsx](src/components/common/GlobalSettingsModal.tsx)：密钥占位符更新为 `AIza... 或 AQ....`，推荐模型提示更新为 `gemini-3.1-flash-lite` / `gemini-3.5-flash-lite`。
- **优化后验证**：`tsc --noEmit` 退出码 `0`；`npm run build` 12/12 静态页面导出成功；AI 单测 **10/10 通过**；真实 `AQ.` 密钥在 `GlobalSettingsModal` 实测获取 22 个纯文本模型、首选 `gemini-flash-lite-latest`、**「测试连接」`1288ms` 一次通过**；`GuessWhat` 真实 UI 灵感题库、`stageHint`（无脑补）、`judgeGuessNoSpoiler`（无剧透）均已实测通过；未向云端写入任何测试密钥。

## 6. 2026-12-28 全模块复测与流畅度/同步深度修复
1. **已推送上线并实测（`e835ba4`，含 `bbea011`，已推至 `origin main`）**：
   - [src/app/page.tsx](src/app/page.tsx)：未配对首页底部预览卡片补齐全部 7 个互动模块，桌面 `1280×800` 与移动 `390×844` 均零溢出；
   - [src/app/draw/page.tsx](src/app/draw/page.tsx)：在 `handleRestartGame`、`handleTakeOverPainter`、`handleSelectWord`、`handleStartNextRound` 及远端重置帧中主动清空 `inputGuess`（线上双端实测 `both_cleared`）；
   - [src/components/food/FoodMapCanvas.tsx](src/components/food/FoodMapCanvas.tsx)：缩放/拖拽改为直接通过 `rAF` / DOM `ref` 更新 `<g transform>`，仅在跨视角阈值或手势结束时提交 React 状态；修复 `d3Zoom` 因窗口尺寸变化反复卸载重绑（线上缩放 `131` 帧、最大帧间隔 `22ms`，本地验证中国/世界视角平滑切换）；
   - [src/components/food/BottomDrawer.tsx](src/components/food/BottomDrawer.tsx)：拖拽期间直接通过 `rAF` 更新容器 DOM `height`（`willChange` + `contain: layout style`），仅在松手时提交吸附档位；
   - [src/components/foldStory/OrigamiRevealView.tsx](src/components/foldStory/OrigamiRevealView.tsx)：过渡属性收敛为 `transition-[transform,opacity,max-height]` 并加 GPU 合成提示；
   - [src/hooks/useTurtleSoup.ts](src/hooks/useTurtleSoup.ts)：为 `loadAll` 增加并发合并锁，防 `TURTLE:SYNC` 与 `postgres_changes` 叠加重复查询；
   - [src/app/guess/page.tsx](src/app/guess/page.tsx)：增加 `recentLocalSelectRef` 本地选词保护（并在重置/接管/新一轮时清空）与 `playing` 态局部空词防覆盖；
   - 线上复测：`e835ba4` 已部署；`lobby`（7 卡 + Header）、`GlobalSettingsModal`（桌面/移动底部栏均可见）、`draw`（选词 + `inputGuess` 双端清空）、`moments`（发帖与对端实时同步）、`turtle-soup`、`sync-match`、`fold-story`（5 句完成态展开）全部正常加载；移动 `390×844` 全 8 路由零横向溢出；测试数据（`__sync_ok__` 等菜品与 `__live_moment_check__` 动态）已清理归零。
2. **线上复测新发现并已推送上线复测通过（`3f13057` + `221e677`，均已推至 `origin main` 并部署生效）**：
   - **`3f13057`（`perf(food)`）**：[src/lib/food/storage.ts](src/lib/food/storage.ts) + [src/hooks/useFoodMap.ts](src/hooks/useFoodMap.ts) — 新增 `onPrepareEcho` 回调在发起 HTTP 写入**之前**预登记精确行 ID 与时间戳签名（同时保留并发合并锁与 350ms 防抖）；**线上 `221e677` 实测确认**：单次 `POST`（3 表写入）**`postGetCount: 0`**、单次 `PATCH`（状态切换 2 表写入）**`patchGetCount: 0`**、单次 `DELETE` **`delGetCount: 0`**，对端 `v2` 实时同步新菜品（`v2Dish: true`），测试数据已清零（`foodCleanZero: true`）；
   - **`221e677`（重大同步 Bug 修复）**：[src/context/PairAuthContext.tsx](src/context/PairAuthContext.tsx) 分发的事件名与 `draw/page.tsx`、`guess/page.tsx` 订阅的 `DB:DRAW_CHANGED` / `DB:GUESS_CHANGED` 不匹配（且漏订 `guess_records` 及 `guess_questions` 的 `UPDATE`/`DELETE`），导致 Postgres Realtime 兜底完全断链。已统一对齐事件名与 `{ table, change }` 负载，并补齐 `guess_questions` `DELETE` 同步；**线上 `221e677` 实测确认**：`v1` 选词 `PATCH 204` 后 `v2` 立即触发 `DB:GUESS_CHANGED` 进入竞猜态（`v1HasPanda: true`、`v2HasQBox: true`），`v2` 提问后 `v1` 实时收到（`v1SawQ: true`）。
3. **当前已知未验证项**：
   - 本轮复审与线上补测已补充完成 `/draw` 双端全流程、`/guess` 回答「是」与猜中结算、`/fold-story` 重播展开及 `favicon.ico` 根因定位；详见第 7 节。

## 7. 2026-12-28 第二轮独立复审、性能修复与线上补测
1. **新发现并已在本地修复的真实问题（已通过 `tsc --noEmit` + `npm run build` 13/13，本地待网络恢复后推送 `origin main`）**：
   - [src/components/food/FoodMapCanvas.tsx](src/components/food/FoodMapCanvas.tsx)（提交 `196ef7b`）：**线上实测证实**在 `221e677` 上点击「切换世界视角」按钮的 `280ms` 动画期间，`animateTransformTo` 逐帧调用 `sel.call(zoomBeh.transform, next)` 触发 `d3-zoom` 同步 `end` 事件，导致 **26~30 次全图 React SVG 重绘**（`path` `stroke-width` 连续变更），绕过了 `<g transform>` 直写优化且用户手势无法中断动画。已增加 `animRafRef` + `skipZoomCommitRef` + `cancelAnimation()`：中间帧保留 `d3-zoom` 内部 `__zoom` 同步但跳过 `setTransform`（跨中/外视角阈值仍即时切换），用户主动拖拽/滚轮时即时打断动画，末帧做唯一一次状态提交。
   - [src/components/food/BottomDrawer.tsx](src/components/food/BottomDrawer.tsx)（`196ef7b` + 本轮补充提交）：① 拆分 `handlePointerCancel`，防止系统取消触控手势（未移动 >4px）被误判为轻点切换档位；② **线上实测捕获未捕获异常** `Failed to execute 'setPointerCapture' on 'Element': No active pointer with the given id is found.`，已将 `setPointerCapture` 补齐 `try/catch`。
   - [src/components/foldStory/OrigamiRevealView.tsx](src/components/foldStory/OrigamiRevealView.tsx)（`196ef7b`）：修正 `willChange` 时机（展开播放期间 `revealedCount < lines.length` 保持 `'transform, opacity'`，全部展开后恢复 `'auto'`）。
   - [public/favicon.ico](public/favicon.ico) + [src/app/icon.svg](src/app/icon.svg) + [src/components/Navbar.tsx](src/components/Navbar.tsx) + [src/app/layout.tsx](src/app/layout.tsx)（`196ef7b`）：**线上确认全部控制台 404 均来自缺失 `/favicon.ico`**；补齐离线 `favicon.ico`（4,286 字节）与 `icon.svg`（本地静态构建实测均返回 `200`、零控制台 404），为顶栏设置按钮补齐 `aria-label="设置"`，并更新页面简介涵盖全部 7 个模块。
2. **线上 `221e677` 双账号（`visitor1`/`visitor2`）补测结论**：
   - `/draw/` **完整双端全流程通过**：选词（`烤鸡腿`）、画笔同步（`0 → 356`）、整笔撤销同步（`→ 0`）、重画与清屏同步（`330 → 0`）、作画期间隐藏答案、错/对竞猜结算、揭晓答案、`互换再来一局` 角色互换；
   - `/guess/` **主体通过**：`重新开始`（需确认 `dialog`）、自定义出题、严格隐藏秘密词、撤回自动回填草稿、提问 Q2 同步至房主、回答「是」实时同步至猜词端、错/对猜词结算均通过；Q1 在 1600ms 单次采样窗口内未先确认 `masterSawQ1: true`，撤回 `DELETE` 瞬态端到端未单独复核；
   - `/food/`：抽屉拖拽松手 `240ms` 过渡动画正常（`521px → 605px → 707px`），`POST` `postGets: 0`，临时残留菜品 `__verify_dish__` 已使用 `dish-delete-trigger` + `confirm-dialog-ok` 彻底清理归零（`共 0 道`）；
   - `/fold-story/`：双端加载与 `重播展开` 动画通过；`/sync-match/`：双端加载与选题界面正常；`/turtle-soup/`：`human_host` 房主见汤底、侦探端隔离正常；移动端 `390×844` 全 8 路由横向溢出全为 `0`。
3. **当前待办 / 未验证项**：
   - **推送阻断**：本轮 `git push origin main` 两次分别报 `Recv failure: Connection was reset` 与 `Failed to connect to github.com:443 after 21076 ms`，本地新提交待网络恢复后推送以触发 Cloudflare Workers 部署；
   - **上线后待复测**：`196ef7b` + `BottomDrawer` 修复上线后需复测生产环境 `FoodMapCanvas` `世界视角` 动画 `paths` 变更次数（预期从 `26~30` 降至 `≤2`）、生产环境 `/favicon.ico` & `/icon.svg` `200`（零控制台 404）以及 `Navbar` `aria-label="设置"` 弹窗；
   - **未覆盖双端链路**：`/food/` `v2` 打开详情弹窗时店铺三态实时更新及 `patchGets`/`delGets` 复核、`/guess/` 轮询确认 `masterSawQ1: true` 后再撤回 `DELETE`、`/turtle-soup/` 侦探端提问与判「是」同步、`/sync-match/` 本轮未重跑写入型锁定揭晓、未调用真实大模型 API。

## 8. 2026-12-28 `34d6036` 部署后线上全量专项复测结论（全绿）
- **推送与部署**：`475b2e7..34d6036` 已成功推送至 `origin main` 并部署上线 `https://duo-game-space.a8425w.workers.dev/`。
- **专项复测结果（`visitor1` / `visitor2` 双账号，零 `HTTP_ERRORS`、零 `CONSOLE_ERRORS`、零 `PAGE_ERRORS`）**：
  - 静态资源与无障碍：`/favicon.ico` `200`、`/icon.svg` `200`、`meta[name="description"]` 涵盖全部 7 大模块、`header button[aria-label="设置"]` 可见且正常打开设置弹窗；
  - `FoodMapCanvas` 动画：`世界视角` 280ms 过渡期间 `gTransformMut: 33`、`pathStrokeMut: 418`（约 `209 paths × 2` 次 React 提交：跨视角阈值 1 次 + 动画结束 1 次，由每帧全量重绘降至 2 次）；
  - `BottomDrawer` 安全：失效 `pointerId: 999` 触发 `pointerdown` + `pointercancel` 零 `pageerror`，且抽屉档位未误切换；
  - `/food/` 实时与去重：`food_patch_gets: 0`、`food_del_gets: 0`；独立复测 `visitor2` 打开详情弹窗期间 `visitor1` 切换店铺状态（`已吃过 → 想吃`）在 **`1522ms`** 内实时同步更新，测试菜品已清理归零（`共 0 道`）；
  - `/guess/` 撤回同步：确认房主已见 Q1 后猜词端点击「撤回」，草稿成功回填且房主端 Q1 同步删除；
  - `/turtle-soup/` 判定闭环：`visitor2` 提问 → `visitor1` 判「是」→ `visitor2` 实时显示「是」徽章 → 结算干净。

## 9. 2026-12-30 `v15`–`v19` 安全与架构升级本地验收（暂缓推送 `origin main`）
- **状态说明**：工作区已合入 `UPGRADE-v15-v19.md` 对应的全套改动（`migration_v15_room_privacy.sql`、`migration_v16_food.sql`、`migration_v17_games.sql`、`migration_v18_word_games.sql`、`migration_v19_game_reports.sql`、`worker.js`、`worker/turtle.js`、`wrangler.toml`、`tests/` 及前后端配套改造）。**因旧版网页与 `v15`–`v19` 新权限不兼容，本地仅提交不推送 `origin main`，防止 Cloudflare 自动部署提前破坏线上生产环境。**
- **审查与补强**：
  - 确认此前流畅性与无障碍修复（`FoodMapCanvas` 动画节流、`BottomDrawer` `try/catch` + `handlePointerCancel`、`OrigamiRevealView` `willChange`、`favicon.ico`/`icon.svg`、`Navbar` `aria-label="设置"`、`layout.tsx` 7 模块简介）以及 `bbea011` 的 `geminiAdapter.ts` 优化（`flash-lite` 优先、`thinkingMode`、`transcribe|omni` 过滤）与 `turtleLogic.ts` Prompt 加固均完好保留；
  - 补强 [worker/turtle.js](worker/turtle.js)：修复 Gemini `auto` 选模原先取首个匹配 `gemini-.*flash`（易命中 `404` 下线的 `2.5-flash`、`429` 的 `omni-*` 或 `503` 的 `3.8-flash`）的问题，同步接入 `flash-lite` 优先排序、排除 `transcribe|omni|tts` 等非文本模型、`thinkingConfig`（`budget_zero`/`level_minimal`/`none`）与 `responseMimeType: 'application/json'` 自动降级、`MAX_TOKENS` 截断回退与备选模型切换，保持 SSRF 白名单、`redirect: 'error'`、`x-goog-api-key` 请求头与零日志记录。
- **本地验证通过项**：
  - `npx tsc --noEmit`：退出码 `0`；
  - `npm run build`：退出码 `0`（`13/13` 静态页面导出 `./out`）；
  - `node tests/repair-smoke.cjs`：PASS；
  - `node tests/static-pages.cjs msedge`：PASS（`390×844` 全 8 路由 + 画板横竖屏旋转，零报错）；
  - `worker/turtle.js` Gemini 自动选模/降级/截断回退单测：2/2 PASS；
  - `src/lib/ai/*` 单测：10/10 PASS（已适配 `x-goog-api-key`、`Event` 与 `MAX_TOKENS` 显式报错）。
- **本地未跑项（环境限制）**：
  - `tests/migrations.cjs` 需要单独解包的 PGlite 包目录，本机未安装 `@electric-sql/pglite`；
  - 本机未安装 `wrangler`，且正式部署前需先完成数据库备份、执行 `v15`–`v19` SQL、设置 Cloudflare Secrets。
- **发布前人工操作见 `UPGRADE-v15-v19.md`**：完成备份 → 逐份执行 `v15`→`v19` → 核实私有 Realtime/`chat-media`/发布表 → 配置 Cloudflare Worker `SUPABASE_UPSTREAM_URL` 与 Secret `SUPABASE_SERVICE_ROLE_KEY`（及可选 `TURTLE_AI_BASES`）→ 同步推送并部署 Worker 与新版 `./out` → 双端强制刷新重新登录并用测试账号全链路验收。

## 10. 2026-12-30 `v15`–`v19` 线上核查、Realtime 清理与正式上线验收
- **线上数据库核查（`gydwparknokzgunmbjxl`）**：
  - 确认 `v12`–`v19` 全部已在线上库生效（`duospace_private` 存在、`duo_rpc_only_*` 为 `RESTRICTIVE`、`chat-media` 为私有、`turtle_soup_sessions` 未揭晓无汤底、`guess_sessions`/`draw_sessions` 敏感列已清零且历史记录保留）；
  - 已将不再被前端订阅的 `public.room_ai_configs` 与 `public.turtle_soup_custom_puzzles` 移出 `supabase_realtime` publication（剩余 22 张业务表，无隐私表暴露）。
- **Cloudflare Worker 正式上线**：
  - 确认 Secret `SUPABASE_SERVICE_ROLE_KEY` 已在 `duo-game-space` 设置完成（仅核对名称，未读取值）；
  - 在 [wrangler.toml](wrangler.toml) 新增公开 `[vars] SUPABASE_UPSTREAM_URL = "https://gydwparknokzgunmbjxl.supabase.co"`；
  - 使用线上公开 `NEXT_PUBLIC_SUPABASE_URL` 与公开 `anon` JWT（直连模式，零 `service_role`）重新构建 `./out` 并验证通过，执行 `wrangler deploy` 部署上线；
  - **当前线上 Worker 版本 ID**：`734c1597-8a98-4e50-9a2c-a6671df0487b`（升级前回滚版本：`db672bdd-f1b9-40f4-8c02-5fc080ad3cab`；Secret 设置中间版本：`b6b8758a-b603-4e0b-a30a-f47c38e9e8d5`）。
- **线上验收结果（零 `pageerror`、零 `httpError`、零测试脏数据残留）**：
  - 全部 9 个静态路由返回 `200 OK`；
  - `/sb-proxy` 跨站与非法路径均拦截返回 `403`，`/sb-proxy/auth/v1/health` 正常转发至源站；
  - `/turtle-ai` 拦截 `GET`（`405`）、跨站（`403`）与未登录 `POST`（`401`）；登录后空参探测返回 `400 {"error":"参数不完整"}`（证实 `SUPABASE_UPSTREAM_URL` 与 `SUPABASE_SERVICE_ROLE_KEY` 均已就绪）；
  - 私有 `chat-media` 公开直链与跨房间（`visitor2` 访问房间 `1921`）均拦截返回 `400`；
  - 房间 `4333` 下 `/food`（`read_food_map_page` `200` + `unchanged: true` 增量缓存）、`/guess`（`duo_guess` 无 `secret_word`）、`/draw`（`duo_draw` 无 `current_word`）、`/turtle-soup`（`turtle_current` 未揭晓不露汤底）、`/sync-match`、`/fold-story` 全部正常加载、零剧透。
- **待人工顺手点验项（非阻断）**：
  - 自动化点击 `/food`「新增 → 删除」临时菜因 `workers.dev` 瞬时波动超时未跑完，数据库确认无残留（仅房间 `0325` 真实菜品「熘肉段」）；建议站长手动点开 `/food` 试添删一次；
  - 真实大模型 `/turtle-ai` 判定未在测试中消耗个人 Key，配置房间 AI Key 后在 `/turtle-soup` 实际提问一轮即可；
  - `visitor1` 当前为未配对态、`visitor2` 在房间 `4333`（未改动其配对关系），后续如需双号测试可自行重新配对。

## 11. 2027-01-01 品牌升级（喵喵空间 + 新 Logo）与海龟汤 `/turtle-ai` `502` 根因修复上线
- **品牌升级**：
  - 使用用户提供的 2000×2000 双猫爱心图生成全套轻量化图标：[public/logo.png](public/logo.png)、[public/favicon.ico](public/favicon.ico)（16/32/48）、[public/apple-touch-icon.png](public/apple-touch-icon.png)、[src/app/icon.png](src/app/icon.png)、[src/app/apple-icon.png](src/app/apple-icon.png)，并移除旧 `src/app/icon.svg`；
  - 更新 [PairCats.tsx](src/components/PairCats.tsx)、[Navbar.tsx](src/components/Navbar.tsx)、[layout.tsx](src/app/layout.tsx)、[page.tsx](src/app/page.tsx)、[lobby/page.tsx](src/app/lobby/page.tsx)，将主页/导航栏/标签页标题统一改为 **「喵喵空间」**。
- **海龟汤 `/turtle-ai` 线上 `502 judge_failed` 根因修复（[worker/turtle.js](worker/turtle.js)）**：
  - **线上实测定位**：旧版 Worker 在进入 `handleTurtle()` 鉴权步骤即抛未捕获异常返回 `502`，而 `/sb-proxy/auth/v1/user` 返回 `200`；
  - **修复措施**：① 对 `env.SUPABASE_SERVICE_ROLE_KEY` 执行去空白/引号/前缀清洗与合法字符校验（格式异常直接返回安全 `503` 提示，不泄露密钥）；② 兼容新格式 `sb_secret_` 密钥（调 RPC 时仅传 `apikey`，不误传 `Authorization: Bearer sb_secret_...`）；③ `redirect: 'error'` 改为 `redirect: 'manual'` + 显式拦截 `3xx`；④ 拆分安全分阶段错误提示；⑤ 修复 Gemini `3.x` 三个隐患（`thinkingLevel: 'minimal'` / `budget_zero` / `none` 放宽 `maxOutputTokens` 防截断、通用 `400 invalid argument` 触发思考模式逐级降级、候选 `429`/`404`/`5xx` 自动切换备选模型）。
- **验证与部署**：
  - 本地 `tsc --noEmit`、`tests/repair-smoke.cjs`、新增 `worker/turtle.js` 专项单测（`sb_secret_`、清洗、降级、429 切换、`maxOutputTokens`）全部通过；
  - 正式版 `./out` 构建通过并部署上线，**当前线上 Worker 版本 ID**：`7c5498ae-b872-4d1a-883b-0b31b3d5c1fb`（上一版本 `734c1597-8a98-4e50-9a2c-a6671df0487b`）；
  - 线上实测全绿：`title` 含「喵喵空间」、`logo.png`/`favicon.ico`/`apple-icon.png` 全 `200`；`/turtle-ai` 探针从全面 `502` 恢复为 `hint-bad-session → 409`、`start-not-member → 403`、`start-dummy-gemini → 400`、`start-openai-dummy → 400`。
  - *注*：未用真实用户 AI Key 消耗额度的前提下，建议站长在海龟汤实际发 1 个问题做最终确认。

## 12. 2027-01-01 美食地图投影斜切变形与窗口居中修复上线
- **问题定位**：线上实拍截图确认旧版 [FoodMapCanvas.tsx](src/components/food/FoodMapCanvas.tsx) 使用默认 `0°` 经线居中的 `geoNaturalEarth1()`，导致位于东经 `105°` 的中国整体向右斜切扭曲 ~20°；同时桌面端窗口尺寸变化后未重新居中（中国偏左），`<svg>` 缺显式 `preserveAspectRatio`，且 `translateExtent` 写死。
- **修复内容（[FoodMapCanvas.tsx](src/components/food/FoodMapCanvas.tsx)）**：
  - 统一改用正交保角 `geoMercator().scale(126)`（世界视角拟合范围 `[-180, -56]` ~ `[180, 78]` 防止高纬极地压缩其他大洲）；中国分省完全端正、世界各大洲完整无撕裂；
  - 将 `nineDashFeature` 纳入 `chinaFitTransform` 边界并设 `safeBottom = viewH * 0.47`，确保海南与九段线完整露在半屏抽屉上方；
  - 显式声明 `preserveAspectRatio="xMidYMid meet"`；
  - 动态更新 `translateExtent` 并在容器尺寸变化 >2px 时按当前视角重新居中（不销毁重建 `d3-zoom`）。
- **验证与上线**：
  - `npx tsc --noEmit` 与正式版 `npm run build` 均退出码 `0`；
  - 部署上线至 Cloudflare Worker，**当前线上版本 ID**：`4664af6d-e0fc-4e3b-a624-21c4da481aef`（上一版本 `7c5498ae-b872-4d1a-883b-0b31b3d5c1fb`）；
  - 线上实拍验收 `390×844` 分省视角、`390×844` 世界视角与 `1280×800` 桌面视角全部端正居中、零报错（`errs: []`）。

## 13. 2027-01-01 双账号全模块实测与 8 项体验/视觉打磨上线
- **双账号实测结论（`visitor1` & `visitor2` 已通过 6 位匹配码重新配对，零 `pageerror`、零 `console error`、零横向溢出、零防剧透泄露）**：
  - 配对与大厅：6 位匹配码重配成功、双端 Presence 在线同步、桌面/移动零溢出；
  - 美食地图：一菜两省（四川+广东）实时同步至 `v2`、去重计数（`共 1 道`）、世界视角合并角标（`cn:ALL = 1`）、添加店铺、抽签弹窗、级联删除归零（`共 0 道`）；
  - 动态空间：发帖实时同步 `v1 -> v2` 并清理；
  - 猜词：秘密词严格隐藏、Q1 实时同步至房主；
  - 你画我猜：选词「樱桃」严格隐藏、画笔实时同步、猜中结算正常；
  - 海龟汤：`human_host` 房主面板隔离严格、侦探提问与判「是」实时同步；
  - 默契同频、盲写折纸故事：双端加载、零溢出。
- **已落地并部署的 8 项体验与视觉打磨**：
  1. [constants.ts](src/lib/food/constants.ts) & [FoodMapCanvas.tsx](src/components/food/FoodMapCanvas.tsx)：地图点亮省份/角标/按钮色板对齐「喵喵空间」森林绿（`#296659` / `#1E4D43` / `#173A32`），与图例完全一致；
  2. [food/page.tsx](src/app/food/page.tsx)：Toast 移至顶栏下方（`top-[calc(3.5rem+env(safe-area-inset-top))]`），不再遮挡底部弹层的「添加推荐店铺」主按钮；
  3. [moments/page.tsx](src/app/moments/page.tsx)：顶部资产栏由深蓝灰改为白底绿边清爽卡片，仅在对方有状态打卡时显示状态，去掉重复在线/离线文字；
  4. [draw/page.tsx](src/app/draw/page.tsx)：选词卡片 `drawHint` 改为 `line-clamp-2` 完整可读；
  5. [OrigamiRevealView.tsx](src/components/foldStory/OrigamiRevealView.tsx)：未翻开的折纸段落改为 `34px` 折痕条并显示 `#X · 步骤名 已折起`；
  6. [sync-match/page.tsx](src/app/sync-match/page.tsx)：筛选项补齐选中圆点与未选弱化对比；
  7. [globals.css](src/app/globals.css)：统一 `#CAD4EE` 禁用按钮背景为柔和鼠尾草灰 `#d8e0dc`；
  8. [GlobalSettingsModal.tsx](src/components/common/GlobalSettingsModal.tsx) & [Navbar.tsx](src/components/Navbar.tsx)：设置滚动区加 `pb-4` 防文字裁切，顶栏在线指示与用户名拉开间距。
- **上线版本**：**Cloudflare Worker 版本 ID**：`75c1ed60-80d7-4ee2-8750-fd70ee02067a`（上一版本 `4664af6d-e0fc-4e3b-a624-21c4da481aef`）；上线后已复拍 5 张手机端效果图全绿且测试菜品清零（`cleaned: true, errs: []`）。
