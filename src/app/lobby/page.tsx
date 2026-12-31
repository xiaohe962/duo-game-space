'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { PairCats } from '@/components/PairCats';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import { fetchSyncPendingCount } from '@/lib/syncMatch/storage';
import { fetchFoldStoryPendingInfo } from '@/lib/foldStory/storage';
import type { FoldStoryPendingInfo } from '@/lib/foldStory/types';
import {
  HelpCircle,
  Palette,
  NotebookPen,
  MapPin,
  Search,
  HeartHandshake,
  FileText,
  Link2,
  ArrowRight,
  Info,
  X,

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
    title: '猜词',
    subtitle: '轮流提问，猜出对方的词',
    badge: '20-Q',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#EEF3FD]',
    textColor: 'text-[#545E79]',
    href: '/guess',
    icon: HelpCircle,
    overview: '一个人想好一个词，另一个人靠提问猜出来。',
    rules: [
      '出题人可在预设词库中挑选一个秘密词，亦可自由输入任意词汇。',
      '猜词人每次输入一个是非疑问句，出题人根据客观事实判定：【是】、【否】或【不确定/无关】。',
      '猜词人自由提问，不限次数，直至猜中或认输。',
      '结束后可以交换角色再玩一局。',
    ],
    tips: '先问大范围的问题，比如“它是活的吗？”',
  },
  draw: {
    id: 'draw',
    title: '你画我猜',
    subtitle: '一个人画，一个人猜',
    badge: 'CANVAS',
    color: 'border-[#BDC6E3]',
    bgColor: 'bg-[#D8E2FD]',
    textColor: 'text-[#3D465C]',
    href: '/draw',
    icon: Palette,
    overview: '画的人选词，猜的人有两分钟看画猜答案。',
    rules: [
      '每局开始时系统随机提供 4 个候选词供画师挑选，支持换一批。',
      '选定后进入 120 秒作画时间。开局仅向猜词人透露字数（如“2个字”）。',
      '倒计时进入 60 秒后，系统自动解锁词条分类线索（如“分类：水果”），不再透露多余文字，保持竞猜张力。',
      '画板提供精选预制颜色与专业 2D HSV 自选色板，支持 1~40px 自由滑动调节粗细与整笔撤回。',
    ],
    tips: '先画轮廓，再补最容易认出来的细节。',
  },
  moments: {
    id: 'moments',
    title: '动态空间',
    subtitle: '发动态，记收支',
    badge: 'FEED',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#CAD4EE]/50',
    textColor: 'text-[#545E79]',
    href: '/moments',
    icon: NotebookPen,
    overview: '分享今天的照片、涂鸦和小事，也可以给对方送小红花。',
    rules: [
      '资产账本：喵喵币、喵喵卡、小红花，支持双方互相增减与流水记录。',
      '多媒体与涂鸦：支持直接上传本地图片、在输入框直接粘贴截图（Ctrl+V），以及使用即兴手绘板涂鸦插入。',
      '楼中楼与表态：点击动态可引用回复展开对话树，底部支持快捷表态表情一键点赞。',
      '快捷状态打卡：一键打卡当前状态（在路上、学习中、晚安等），即时同步给对方。',
    ],
    tips: '截图可以直接粘贴到输入框。',
  },
  food: {
    id: 'food',
    title: '美食地图',
    subtitle: '收藏想吃的店',
    badge: 'MAP',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#EEF3FD]',
    textColor: 'text-[#545E79]',
    href: '/food',
    icon: MapPin,
    overview: '把想吃的菜和喜欢的店标在地图上。',
    rules: [
      '上半屏矢量地图支持自由缩放与拖动：缩放至世界视角时中国自动合并高亮并汇总角标，放大回到中国视角拆分为各省独立高亮。',
      '支持一菜多地关联（如 A、B 两地各 +1 角标，总数按菜品 ID 去重），并内置「今天吃啥」随机抽签。',
      '店铺支持三态管理（想吃 / 已吃过 / 避雷）、10 分制评分、人均价格与共同短评，双端实时同步。',
      '支持海外大区自定义与国家归属迁移，并提供带校验的 JSON 导入/导出备份。',
    ],
    tips: '不知道吃什么时，可以从收藏里随机挑一道。',
  },
  turtleSoup: {
    id: 'turtleSoup',
    title: '海龟汤',
    subtitle: '用是非问答还原真相',
    badge: 'SOUP',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#D8E2FD]',
    textColor: 'text-[#3D465C]',
    href: '/turtle-soup',
    icon: Search,
    overview: '从一段有点奇怪的故事开始，靠提问找出背后的原因。',
    rules: [
      '支持三种模式：双人合作（AI 裁判、强制轮流与跳过）、人工主持（汤底严密隔离、手动勾选真相点进度）、单人练手（AI 裁判自由提问）。',
      '普通提问仅返回「是 / 不是 / 无关 / 接近了」四枚徽章，不剧透吐槽；可点击钉选将关键问答加入共享线索板。',
      'AI 裁判模式下整局共享 3 次模糊方向提示；结算后支持一键发布纯结果战报到动态空间（无剧透）。',
    ],
    tips: '一次只问一件事，回答会更好判断。',
  },
  syncMatch: {
    id: 'syncMatch',
    title: '默契同频',
    subtitle: '同一道题，两个人的答案',
    badge: 'SYNC',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#EEF3FD]',
    textColor: 'text-[#545E79]',
    href: '/sync-match',
    icon: HeartHandshake,
    overview: '各自答同一道题，答完再一起看结果。',
    rules: [
      '严格防偷看机制：锁定答案前对方无法看到你的选择，集齐双方答案后同步翻牌（支持「仪式翻牌」与「极速展开」切换）。',
      '支持实时与异步衔接：对方不在线时可先往后连抽，TA 上线后首页显示待作答角标，进入即定位到未答题补答。',
      '随时点击「结束结算」即可生成默契战报卡，并可发布极简战报到动态空间（点击查看详情回看全题）。',
    ],
    tips: '两个词意思相近时，双方都可以点「算我们默契！」。',
  },
  foldStory: {
    id: 'foldStory',
    title: '盲写折纸故事',
    subtitle: '只看上一句，轮流往下写',
    badge: 'FOLD',
    color: 'border-[#545E79]',
    bgColor: 'bg-[#D8E2FD]',
    textColor: 'text-[#3D465C]',
    href: '/fold-story',
    icon: FileText,
    overview: '轮流接着上一句写故事，也可以试试全盲填空。',
    rules: [
      '支持两种模式：自由折纸（6/8/10/12 句，每句 8–60 字）与经典填空（固定 5 步：时间/地点/人物/事件/结局，可选全盲不看上一格）。',
      '内置 5 种画风共 35 条脑洞开头与 30 张折纸任务卡，首句支持随机抽开头，每轮可抽 1 张任务卡增加戏剧性。',
      '对方尚未接句前支持「撤回重写」并自动回填草稿；揭晓后可发布极简卡片到动态空间，点击详情重播折纸展开动画。',
    ],
    tips: '同一房间一次只能写一个故事，没写完可以下次继续。',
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

    partnerNickname,
    connectionStatus,
    onBroadcast,
    reconnectTick,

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
    <div className="lobby-home w-full max-w-[760px] mx-auto px-5 sm:px-8 pt-5 sm:pt-10 pb-10">
      <div className="flex items-center justify-between gap-3 mb-4 sm:mb-6">
        <h1 className="flex flex-wrap items-center min-w-0 gap-x-2 text-[22px] sm:text-[28px] font-semibold tracking-tight">
          <span className="max-w-full truncate">{nickname}</span>
          {isPaired && <>
            <span className="font-serif italic font-normal text-[#8a948c]">&amp;</span>
            <span className="max-w-full truncate">{partnerNickname}</span>
          </>}
        </h1>
        <PairCats className="w-[68px] h-[68px] sm:w-[84px] sm:h-[84px] shrink-0" />
      </div>
      {!isPaired && (
        <div className="flex justify-between items-center gap-2 mb-4 text-sm">
          <span>{room?.status === 'closed' ? '上个房间已结束' : '还没配对'}</span>
          <Link href="/" className="flex items-center gap-2 py-2 px-4 rounded-full text-white bg-[#296659]">
            <Link2 className="size-4" />去配对
          </Link>
        </div>
      )}
      {connectionStatus === 'unconfigured' && <p className="text-xs text-amber-800 mb-4">本地演示模式，跨设备无法联机。</p>}
      {[
        { name: '日常', items: ['moments','food'] },
        { name: '一起玩', items: ['guess','draw','turtleSoup','syncMatch','foldStory'] },
      ].map(({name,items}, index) => (
        <section key={name} className={index ? 'mt-6 sm:mt-8' : ''}>
          <h2 className="text-sm font-semibold mb-2.5 text-[#61716b]">{name}</h2>
          <div className={index ? 'game-list' : 'grid grid-cols-2 gap-3 sm:gap-4'}>
            {items.map(id => {
              const mod = MODULE_DETAILS[id];
              const Icon = mod.icon;
              return (
                <div key={id} className={`room-item ${index ? 'game-item' : 'daily-item'}`} data-module={id}>
                  <Link href={mod.href} className="room-link">
                    <Icon className="room-icon" strokeWidth={1.7} />
                    <div className="min-w-0">
                      <h3 className="font-semibold text-[15px] sm:text-base">{mod.title}</h3>
                      <p className="mt-0.5 text-xs sm:text-[13px] text-[#65716d]">{mod.subtitle}</p>
                    </div>
                    {id === 'syncMatch' && syncPendingCount > 0 && (
                      <span className="pending-note" data-testid="lobby-sync-pending-badge">{syncPendingCount} 题待答</span>
                    )}
                    {id === 'foldStory' && foldPendingInfo?.is_my_turn && (
                      <span className="pending-note" data-testid="lobby-fold-pending-badge">
                        {foldPendingInfo.next_slot_label ? `等你填「${foldPendingInfo.next_slot_label}」` : `等你接第 ${foldPendingInfo.next_line_index} 句`}
                      </span>
                    )}
                  </Link>
                  <button type="button" className="room-info" aria-label={mod.title + '玩法说明'} title="玩法说明" onClick={() => setActiveInfoKey(mod.id)}>
                    <Info size={16} />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      ))}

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

                  规则说明
                </h4>
                <ul className="space-y-1.5 pl-1">
                  {activeModule.rules.map((rule, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="w-4 h-4 rounded-full bg-[#D8E2FD] text-[#545E79] text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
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
                <span className="text-sm leading-relaxed">{activeModule.tips}</span>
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
