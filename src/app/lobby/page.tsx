'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import { fetchSyncPendingCount } from '@/lib/syncMatch/storage';
import { fetchFoldStoryPendingInfo } from '@/lib/foldStory/storage';
import type { FoldStoryPendingInfo } from '@/lib/foldStory/types';
import {
  HelpCircle,
  Palette,
  Activity,
  MapPin,
  Search,
  HeartHandshake,
  FileText,
  Link2,
  ArrowRight,
  Info,
  X,
  Sparkles,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';

interface ModuleInfo {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  color: string;
  bgColor: string;
  textColor: string;
  href: string;
  icon: any;
  overview: string;
  rules: string[];
  tips: string;
}

const MODULE_DETAILS: Record<string, ModuleInfo> = {
  guess: {
    id: 'guess',
    title: 'GuessWhat',
    subtitle: '经典二十问是非猜词',
    badge: '20-Q',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#EEF3FD]',
    textColor: 'text-[#545E79]',
    href: '/guess',
    icon: HelpCircle,
    overview: '经典的二十问（20 Questions）游戏。一人出题一人猜，通过一系列只能回答“是/否/不确定”的问题抽丝剥茧探寻秘密词条。',
    rules: [
      '出题人可在预设词库中挑选一个秘密词，亦可自由输入任意词汇。',
      '猜词人每次输入一个是非疑问句，出题人根据客观事实判定：【是】、【否】或【不确定/无关】。',
      '猜词人自由提问，不限次数，直至猜中或认输。',
      '每局结束后支持一键互换角色再战，战绩双方自动沉淀记录。',
    ],
    tips: '建议先从大范围分类切入（如“这是活的生物吗？”、“在日常生活中常见吗？”），逐步锁定范围后再提问具体属性。',
  },
  draw: {
    id: 'draw',
    title: '你画我猜',
    subtitle: '双人极速实时画板',
    badge: 'CANVAS',
    color: 'border-[#BDC6E3]',
    bgColor: 'bg-[#D8E2FD]',
    textColor: 'text-[#3D465C]',
    href: '/draw',
    icon: Palette,
    overview: '专为平板、触控笔与手机优化的实时画板对战。画师执笔挥洒创意，猜词人实时观摩并在对话框发起竞猜，毫秒级网络同步。',
    rules: [
      '每局开始时系统随机提供 4 个候选词供画师挑选，支持换一批。',
      '选定后进入 120 秒作画时间。开局仅向猜词人透漏字数（如“2个字”）。',
      '倒计时进入 60 秒后，系统自动解锁词条分类线索（如“分类：水果”），不再透露多余文字，保持竞猜张力。',
      '画板提供精选预制颜色与专业 2D HSV 自选色板，支持 1~40px 自由滑动调节粗细与整笔撤回。',
    ],
    tips: '善用不同粗细与鲜明对比色先勾勒主体轮廓，再补充细节特征；猜词人可多次快速发消息尝试。',
  },
  moments: {
    id: 'moments',
    title: '动态空间',
    subtitle: '双人私密互动流与资产账本',
    badge: 'FEED',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#CAD4EE]/50',
    textColor: 'text-[#545E79]',
    href: '/moments',
    icon: Activity,
    overview: '双人专属的私密朋友圈与日常留言备忘墙。支持图文混排、图片直传、剪贴板截图、手绘便签以及专属资产账本（喵喵币、喵喵卡、小红花）。',
    rules: [
      '资产账本：喵喵币、喵喵卡、小红花，支持双方互相增减与流水记录。',
      '多媒体与涂鸦：支持直接上传本地图片、在输入框直接粘贴截图（Ctrl+V），以及使用即兴手绘板涂鸦插入。',
      '楼中楼与表态：点击动态可引用回复展开对话树，底部支持快捷表态表情一键点赞。',
      '快捷状态打卡：一键打卡当前状态（在路上、学习中、晚安等），即时同步给对方。',
    ],
    tips: '完成生活小约定或游戏胜利时，可以在资产账本里为 TA 发放喵喵币、喵喵卡或小红花；重要备忘可直接配图发出。',
  },
  food: {
    id: 'food',
    title: '美食地图',
    subtitle: '双人私密吃货收藏夹',
    badge: 'MAP',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#EEF3FD]',
    textColor: 'text-[#545E79]',
    href: '/food',
    icon: MapPin,
    overview: '独立于游戏资产的双人美食收藏地图。支持点亮中国 34 个省级行政区与可自定义海外大区，以「菜品百科 + 店铺体验」两层结构沉淀共同的吃喝记忆。',
    rules: [
      '上半屏矢量地图支持自由缩放与拖动：缩放至世界视角时中国自动合并高亮并汇总角标，放大回到中国视角拆分为各省独立高亮。',
      '支持一菜多地关联（如 A、B 两地各 +1 角标，总数按菜品 ID 去重），并内置「今天吃啥」随机抽签。',
      '店铺支持三态管理（想吃 / 已吃过 / 避雷）、10 分制评分、人均价格与共同短评，双端实时同步。',
      '支持海外大区自定义与国家归属迁移，并提供带校验的 JSON 导入/导出备份。',
    ],
    tips: '点击地图上的省份或大区可筛选对应美食并展开二级城市胶囊；拖拉抽屉手柄可切换收起 / 半屏 / 全屏三档视图。',
  },
  turtleSoup: {
    id: 'turtleSoup',
    title: '海龟汤',
    subtitle: '双人/单人情境推理',
    badge: 'SOUP',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#D8E2FD]',
    textColor: 'text-[#3D465C]',
    href: '/turtle-soup',
    icon: Search,
    overview: '经典情境猜谜（海龟汤）推理游戏。内置清汤、红汤、黑汤、恋爱与日常四大汤种共 20 道精选逻辑题，也支持 AI 现场出题与房间自定义题库。',
    rules: [
      '支持三种模式：双人合作（AI 裁判、强制轮流与跳过）、人工主持（汤底严密隔离、手动勾选真相点进度）、单人练手（AI 裁判自由提问）。',
      '普通提问仅返回「是 / 不是 / 无关 / 接近了」四枚徽章，不剧透吐槽；可点击钉选将关键问答加入共享线索板。',
      'AI 裁判模式下整局共享 3 次模糊方向提示；结算后支持一键发布纯结果战报到动态空间（无剧透）。',
    ],
    tips: '双人合作模式点击「直接看汤底」需双方均确认才会揭晓，防止误触剧透！',
  },
  syncMatch: {
    id: 'syncMatch',
    title: '默契同频',
    subtitle: '同题同选 · 异步补答',
    badge: 'SYNC',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#EEF3FD]',
    textColor: 'text-[#545E79]',
    href: '/sync-match',
    icon: HeartHandshake,
    overview: '轻松无压力的双人默契问答。内置 60 道精选题目，涵盖日常偏好、恋爱脑洞、了解彼此与此刻状态四大分类，以及二选一、四选一、滑条与联想短词四种题型。',
    rules: [
      '严格防偷看机制：锁定答案前对方无法看到你的选择，集齐双方答案后同步翻牌（支持「仪式翻牌」与「极速展开」切换）。',
      '支持实时与异步衔接：对方不在线时可先往后连抽，TA 上线后首页显示待作答角标，进入即定位到未答题补答。',
      '随时点击「结束结算」即可生成默契战报卡，并可发布极简战报到动态空间（点击查看详情回看全题）。',
    ],
    tips: '联想短词题若字面不同但意思相通，双方都点「算我们默契！」即可改判命中！',
  },
  foldStory: {
    id: 'foldStory',
    title: '盲写折纸故事',
    subtitle: '只看上一句接龙 · 折叠揭晓',
    badge: 'FOLD',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#D8E2FD]',
    textColor: 'text-[#3D465C]',
    href: '/fold-story',
    icon: FileText,
    overview: '双人联机接龙，不需要 AI。每次只看上一句，也可开启经典全盲填空，写完后逐段揭晓。',
    rules: [
      '支持两种模式：自由折纸（6/8/10/12 句，每句 8–60 字）与经典填空（固定 5 步：时间/地点/人物/事件/结局，可选全盲不看上一格）。',
      '内置 5 种画风共 35 条脑洞开头与 30 张折纸任务卡，首句支持随机抽开头，每轮可抽 1 张任务卡增加戏剧性。',
      '对方尚未接句前支持「撤回重写」并自动回填草稿；揭晓后可发布极简卡片到动态空间，点击详情重播折纸展开动画。',
    ],
    tips: '同一房间同时最多保留 1 本进行中的故事草稿，随时随地接一句刚刚好！',
  },
};

export default function LobbyPage() {
  const router = useRouter();
  const {
    pairCode,
    nickname,
    room,
    isHost,
    isPaired,
    isLoading,
    partnerOnline,
    partnerNickname,
    connectionStatus,
    onBroadcast,
    reconnectTick,
    reconnectNow,
  } = usePairAuth();

  const [activeInfoKey, setActiveInfoKey] = useState<string | null>(null);
  const [syncPendingCount, setSyncPendingCount] = useState<number>(0);
  const [foldPendingInfo, setFoldPendingInfo] = useState<FoldStoryPendingInfo | null>(null);

  useEffect(() => {
    if (!pairCode) {
      setSyncPendingCount(0);
      setFoldPendingInfo(null);
      return;
    }
    let active = true;
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const mySlot = isHost ? 'host' : 'guest';
    const reload = () => {
      const id = ++seq;
      void fetchSyncPendingCount(pairCode, mySlot).then(n => {
        if (active && id === seq) setSyncPendingCount(n);
      }).catch(() => {});
      void fetchFoldStoryPendingInfo(pairCode, mySlot).then(info => {
        if (active && id === seq) setFoldPendingInfo(info);
      }).catch(() => {});
    };
    const schedule = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      timer = setTimeout(reload, 220);
    };
    reload();
    const off = ['SYNC:LOCKED','SYNC:SESSION_UPDATE','FOLD:EVENT'].map(name => onBroadcast(name, schedule));
    document.addEventListener('visibilitychange', schedule);
    return () => {
      active = false;
      clearTimeout(timer);
      off.forEach(fn => fn());
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [pairCode, isHost, reconnectTick, onBroadcast]);

  useEffect(() => {
    if (!isLoading && !pairCode) {
      router.replace('/');
    }
  }, [isLoading, pairCode, router]);

  if (isLoading || !pairCode) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-slate-300 border-t-blue-600 animate-spin" />
        <p className="text-xs text-slate-500 font-mono">连接中...</p>
      </div>
    );
  }

  const activeModule = activeInfoKey ? MODULE_DETAILS[activeInfoKey] : null;

  return (
    <div className="w-full min-w-0 max-w-4xl mx-auto px-3 sm:px-4 py-3 sm:py-5 space-y-3 sm:space-y-4">
      {/* 顶部超紧凑深色状态条：减少无用信息，释放视觉面积 */}
      <div className="rounded-xl bg-[#2C3345] border border-[#3D465C] px-3.5 py-2.5 text-white shadow-xs flex flex-wrap items-center justify-between gap-2.5">
        {/* 左侧：昵称搭档与在线状态 */}
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-bold tracking-tight min-w-0">
            <span className="truncate max-w-[120px]">{nickname}</span>
            <span className="text-slate-400 font-mono">&</span>
            <span className="text-[#D8E2FD] truncate max-w-[120px]">{partnerNickname}</span>
          </div>

          <div
            className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono border ${
              partnerOnline
                ? 'bg-[#3D465C] text-[#BDC6E3] border-[#545E79]'
                : 'bg-[#1D2230] text-slate-400 border-slate-700'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${partnerOnline ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
            <span>{partnerOnline ? 'TA 在线' : 'TA 离线'}</span>
          </div>

          <div
            className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono border ${
              connectionStatus === 'connected'
                ? 'bg-emerald-950/50 text-emerald-300 border-emerald-700/60'
                : connectionStatus === 'error'
                ? 'bg-rose-950/60 text-rose-200 border-rose-700/60'
                : connectionStatus === 'unconfigured'
                ? 'bg-slate-800 text-slate-300 border-slate-600'
                : 'bg-amber-950/50 text-amber-200 border-amber-700/60'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                connectionStatus === 'connected'
                  ? 'bg-emerald-400'
                  : connectionStatus === 'error'
                  ? 'bg-rose-400'
                  : connectionStatus === 'unconfigured'
                  ? 'bg-slate-400'
                  : 'bg-amber-400 animate-pulse'
              }`}
            />
            <span>
              {connectionStatus === 'connected'
                ? '已连接'
                : connectionStatus === 'connecting'
                ? '连接中'
                : connectionStatus === 'reconnecting'
                ? '重连中'
                : connectionStatus === 'error'
                ? '异常'
                : '本地模式'}
            </span>
            {(connectionStatus === 'error' || connectionStatus === 'reconnecting') && (
              <button
                type="button"
                onClick={reconnectNow}
                className="ml-0.5 inline-flex items-center hover:text-white"
                title="重试"
              >
                <RefreshCw className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        </div>

      </div>

      {!isPaired && (
        <div className="rounded-xl border border-[#BDC6E3] bg-white px-3.5 py-2.5 text-xs text-[#2C3345] flex flex-wrap items-center justify-between gap-2 shadow-xs">
          <div className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-[#545E79] shrink-0" />
            <span>
              {room?.status === 'closed'
                ? '上一房间已结束。'
                : '未配对。'}
            </span>
          </div>
          <Link
            href="/"
            className="px-3 py-1 rounded-lg bg-[#545E79] hover:bg-[#3D465C] text-white text-[11px] font-semibold transition-colors shrink-0"
          >
            去配对
          </Link>
        </div>
      )}

      {connectionStatus === 'unconfigured' && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            本地演示模式，跨设备无法联机。
          </span>
        </div>
      )}

      {/* 模块选择主入口卡片：精简内容，仅保留标题，简介折叠至感叹号里 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {Object.values(MODULE_DETAILS).map((mod) => {
          const Icon = mod.icon;
          return (
            <div
              key={mod.id}
              className="relative flex flex-col justify-between p-4 rounded-xl bg-white border border-[#BDC6E3] hover:border-[#545E79] hover:shadow-md transition-all group"
            >
              {/* 卡片头部：图标 + 标题 + 感叹号详情触发器 */}
              <div className="flex items-center justify-between">
                <Link
                  href={mod.href}
                  className="flex items-center gap-2.5 flex-1 min-w-0"
                >
                  <div
                    className={`w-9 h-9 rounded-lg ${mod.bgColor} ${mod.textColor} flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform border border-[#BDC6E3]/60`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="truncate">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <h2 className="text-sm font-bold text-[#2C3345] group-hover:text-[#545E79] transition-colors truncate">
                        {mod.title}
                      </h2>
                      {mod.id === 'syncMatch' && syncPendingCount > 0 && (
                        <span
                          className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold shrink-0"
                          data-testid="lobby-sync-pending-badge"
                        >
                          有 {syncPendingCount} 题待作答
                        </span>
                      )}
                      {mod.id === 'foldStory' && foldPendingInfo?.is_my_turn && (
                        <span
                          className="px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold shrink-0"
                          data-testid="lobby-fold-pending-badge"
                        >
                          {foldPendingInfo.next_slot_label
                            ? `等你填「${foldPendingInfo.next_slot_label}」`
                            : `等你接第 ${foldPendingInfo.next_line_index} 句`}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-[#64708F] font-mono block">
                      {mod.subtitle}
                    </span>
                  </div>
                </Link>

                {/* 感叹号简介折叠按钮 */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setActiveInfoKey(mod.id);
                  }}
                  title="玩法说明"
                  className="w-7 h-7 rounded-full bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#545E79] hover:text-[#2C3345] flex items-center justify-center border border-[#BDC6E3] transition-colors shrink-0 ml-1 active:scale-95"
                >
                  <Info className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* 卡片底部直达链接 */}
              <Link
                href={mod.href}
                className="mt-3 pt-2.5 border-t border-[#CAD4EE]/40 flex items-center justify-between text-xs font-semibold text-[#545E79] group-hover:text-[#2C3345] transition-colors"
              >
                <span className="font-mono text-[11px]">进入</span>
                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
              </Link>
            </div>
          );
        })}
      </div>

      {/* 感叹号展开的丰富简介与玩法规则弹窗 */}
      {activeModule && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-[#BDC6E3] overflow-hidden flex flex-col max-h-[85vh]">
            {/* 弹窗头部 */}
            <div className="p-3.5 sm:p-4 border-b border-[#CAD4EE]/50 flex items-center justify-between bg-[#EEF3FD]">
              <div className="flex items-center gap-2">
                <div
                  className={`w-7 h-7 rounded-lg ${activeModule.bgColor} ${activeModule.textColor} flex items-center justify-center border border-[#BDC6E3]/60`}
                >
                  <activeModule.icon className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-xs sm:text-sm font-bold text-[#2C3345]">
                    {activeModule.title}
                  </h3>
                  <span className="text-[10px] text-[#64708F] font-mono">
                    {activeModule.subtitle}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveInfoKey(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-[#2C3345] hover:bg-[#D8E2FD]/60 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 弹窗核心内容（滚动区） */}
            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs text-[#2C3345] leading-relaxed">
              {/* 核心概述 */}
              <div className="p-3 rounded-xl bg-[#F7FAFE] border border-[#CAD4EE]/60 text-[#2C3345] font-medium">
                {activeModule.overview}
              </div>

              {/* 详细规则列表 */}
              <div>
                <h4 className="text-xs font-bold text-[#2C3345] mb-2 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#545E79]" />
                  规则说明
                </h4>
                <ul className="space-y-1.5 pl-1">
                  {activeModule.rules.map((rule, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="w-4 h-4 rounded-full bg-[#D8E2FD] text-[#545E79] text-[10px] font-mono font-bold flex items-center justify-center shrink-0 mt-0.5">
                        {idx + 1}
                      </span>
                      <span>{rule}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* 战术与玩法小贴士 */}
              <div className="p-3 rounded-xl bg-[#EEF3FD] border border-[#BDC6E3] text-[#3D465C]">
                <span className="font-bold text-[11px] block mb-0.5">贴士</span>
                <span className="text-[11px] leading-normal">{activeModule.tips}</span>
              </div>
            </div>

            {/* 弹窗底部操作 */}
            <div className="p-3 border-t border-[#CAD4EE]/50 flex items-center justify-between bg-[#F7FAFE]">
              <button
                type="button"
                onClick={() => setActiveInfoKey(null)}
                className="px-3.5 py-1.5 rounded-lg border border-[#BDC6E3] text-xs font-medium text-[#545E79] hover:bg-white"
              >
                关闭
              </button>
              <Link
                href={activeModule.href}
                className="px-4 py-1.5 rounded-lg bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-semibold shadow-xs flex items-center gap-1 active:scale-95 transition-all"
              >
                <span>进入</span>
                <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
