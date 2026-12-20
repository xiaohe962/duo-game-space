# DUOSPACE · 双人极简互动空间

一个专为双人互动打造的纯静态前端 Web 应用，集成了实时联机画板对战、经典二十问猜词与专属动态聊天空间，采用全端自适应设计，深度适配电脑、平板及手机端触控体验。

---

## 核心模块

### 1. GuessWhat（经典二十问猜词）
* 支持房内双人实时提问、回答（是 / 否 / 不确定）与猜词结算，支持随时互换角色；
* 支持接入房间共享大模型 API Key（DeepSeek / Gemini），提供 AI 灵感词库、推荐下一问、阶段提示与事实查证。

### 2. 你画我猜 (Draw & Guess)
* **毫秒级实时笔迹同步**：基于 Supabase Realtime 单频道多路复用与 `0~10000` 整型压缩微批次广播；
* **平板与触控深度优化**：4:3 自适应画板、手写笔防误触与高分屏坐标校准；
* **丰富画笔与选色**：预设调色盘、自定义 Hex 拾色器、多档笔刷调节、整笔撤销与防刷新画布快照。

### 3. 动态空间 (Moments)
* **即时对话墙**：支持图文混排、剪贴板粘贴截图、手绘涂鸦与楼中楼引用回复；
* **小红花与徽章账本**：内置原子并发增减 RPC 记账、快捷状态打卡与表情贴纸表态；
* **跨设备登录**：基于安全非规律 4 位房间码与独立 PIN 绑定，支持多设备无缝重连。

---

## 技术栈

* **前端框架**：Next.js 15（App Router + 纯静态导出 `output: 'export'`）
* **交互界面**：React 19 / TypeScript / Tailwind CSS / Canvas Pointer Events
* **实时与存储**：Supabase（PostgreSQL + Realtime Broadcast / Presence + Storage）
* **部署托管**：Cloudflare Workers Static Assets（`https://duo-game-space.a8425w.workers.dev/`）

---

## 本地开发与同步指南

### 1. 克隆项目与安装依赖
```bash
git clone https://github.com/xiaohe962/duo-game-space.git duospace
cd duospace
npm install
```

### 2. 配置环境变量
复制 `.env.example` 为 `.env.local`，填写你的 Supabase 项目参数（`NEXT_PUBLIC_SUPABASE_URL` 与 `NEXT_PUBLIC_SUPABASE_ANON_KEY`）。

### 3. 启动与构建
* **本地开发**：运行 `npm run dev` 或直接双击 `[双击启动] 开发服务器.bat`，浏览器访问 `http://localhost:3000`；
* **静态构建**：运行 `npm run build`，纯静态产物将导出至 `./out` 目录；
* **推送同步**：运行 `push_to_github.bat` 自动提交并推送至 GitHub `main` 分支，触发 Cloudflare Workers 自动部署。
