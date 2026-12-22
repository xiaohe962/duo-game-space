'use client';

import React, { useEffect, useState } from 'react';
import { AssetType, BadgeBalance, BadgeLog, BadgeType, LegacyBadgeType } from '@/lib/types';
import { X, Wallet, Plus, Minus, Sparkles, Send, AlertCircle } from 'lucide-react';
import confetti from 'canvas-confetti';

export type LedgerTab = 'balances' | 'logs' | 'adjust';

export interface AssetConfigItem {
  name: string;
  shortName: string;
  emoji: string;
  unit: string;
  color: string;
  bg: string;
  border: string;
  activeChip: string;
  defaultAmount: number;
  minAmount: number;
  maxAmount: number;
  quickAmounts: { label: string; value: number }[];
  scaleHint?: string;
  legacy?: false;
}

export interface LegacyBadgeConfigItem {
  name: string;
  emoji: string;
  unit: string;
  color: string;
  bg: string;
  border: string;
  legacy: true;
}

export const ACTIVE_ASSET_TYPES: AssetType[] = ['meow_coin', 'meow_card', 'flower'];

export const ASSET_CONFIG: Record<AssetType, AssetConfigItem> = {
  meow_coin: {
    name: '喵喵币',
    shortName: '币',
    emoji: '🪙',
    unit: '枚',
    color: 'text-amber-700',
    bg: 'bg-amber-50',
    border: 'border-amber-200',
    activeChip: 'border-amber-600 bg-amber-600 text-white',
    defaultAmount: 1000,
    minAmount: 1,
    maxAmount: 1000000,
    quickAmounts: [
      { label: '1k', value: 1000 },
      { label: '2k', value: 2000 },
      { label: '5k', value: 5000 },
      { label: '10k', value: 10000 },
      { label: '50k', value: 50000 },
    ],
    scaleHint: '千级计量 · 单次 1 ~ 1,000,000 枚',
  },
  meow_card: {
    name: '喵喵卡',
    shortName: '卡',
    emoji: '🎟️',
    unit: '张',
    color: 'text-indigo-700',
    bg: 'bg-indigo-50',
    border: 'border-indigo-200',
    activeChip: 'border-indigo-600 bg-indigo-600 text-white',
    defaultAmount: 1,
    minAmount: 1,
    maxAmount: 999,
    quickAmounts: [
      { label: '1', value: 1 },
      { label: '2', value: 2 },
      { label: '3', value: 3 },
      { label: '5', value: 5 },
      { label: '10', value: 10 },
    ],
    scaleHint: '单次 1 ~ 999 张',
  },
  flower: {
    name: '小红花',
    shortName: '花',
    emoji: '🌸',
    unit: '朵',
    color: 'text-rose-600',
    bg: 'bg-rose-50',
    border: 'border-rose-200',
    activeChip: 'border-rose-600 bg-rose-600 text-white',
    defaultAmount: 1,
    minAmount: 1,
    maxAmount: 999,
    quickAmounts: [
      { label: '1', value: 1 },
      { label: '2', value: 2 },
      { label: '5', value: 5 },
      { label: '10', value: 10 },
      { label: '20', value: 20 },
    ],
    scaleHint: '单次 1 ~ 999 朵',
  },
};

export const LEGACY_BADGE_CONFIG: Record<LegacyBadgeType, LegacyBadgeConfigItem> = {
  star: {
    name: '小星星',
    emoji: '🌟',
    unit: '颗',
    color: 'text-amber-600',
    bg: 'bg-amber-50/70',
    border: 'border-amber-200/70',
    legacy: true,
  },
  coffee: {
    name: '爱心咖啡',
    emoji: '☕',
    unit: '杯',
    color: 'text-amber-800',
    bg: 'bg-amber-100/40',
    border: 'border-amber-300/70',
    legacy: true,
  },
  hug: {
    name: '温暖抱抱',
    emoji: '🤗',
    unit: '个',
    color: 'text-indigo-600',
    bg: 'bg-indigo-50/70',
    border: 'border-indigo-200/70',
    legacy: true,
  },
};

// 兼容导出：仅保留映射能力，新代码请优先使用 ASSET_CONFIG / getAssetDisplayConfig
export const BADGE_CONFIG = {
  ...ASSET_CONFIG,
  ...LEGACY_BADGE_CONFIG,
};

export function getAssetDisplayConfig(type: string): {
  name: string;
  emoji: string;
  unit: string;
  color: string;
  bg: string;
  border: string;
  legacy: boolean;
} {
  if (type in ASSET_CONFIG) {
    const cfg = ASSET_CONFIG[type as AssetType];
    return { ...cfg, legacy: false };
  }
  if (type in LEGACY_BADGE_CONFIG) {
    return LEGACY_BADGE_CONFIG[type as LegacyBadgeType];
  }
  return {
    name: type || '未知资产',
    emoji: '🏷️',
    unit: '个',
    color: 'text-slate-600',
    bg: 'bg-slate-50',
    border: 'border-slate-200',
    legacy: true,
  };
}

export function formatAssetCount(value: number, type: string, compact = false): string {
  const num = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';

  if (type === 'meow_coin' && compact) {
    if (abs >= 1000000) {
      const m = (abs / 1000000).toFixed(abs % 1000000 === 0 ? 0 : 2).replace(/\.?0+$/, '');
      return `${sign}${m}m`;
    }
    if (abs >= 1000) {
      const k = (abs / 1000).toFixed(abs % 1000 === 0 ? 0 : 2).replace(/\.?0+$/, '');
      return `${sign}${k}k`;
    }
  }

  return `${sign}${abs.toLocaleString('zh-CN')}`;
}

// 统一判定两条 user_id 是否指向同一房间角色（兼容 host/guest 与 pair_{code}_{role}）
export function isSameUserInRoom(storedUserId: string | undefined | null, targetUserId: string | undefined | null): boolean {
  if (!storedUserId || !targetUserId) return false;
  if (storedUserId === targetUserId) return true;
  const getRole = (uid: string): 'host' | 'guest' | null => {
    if (uid === 'host' || uid.endsWith('_host') || uid.includes('host')) return 'host';
    if (uid === 'guest' || uid.endsWith('_guest') || uid.includes('guest')) return 'guest';
    return null;
  };
  const storedRole = getRole(storedUserId);
  const targetRole = getRole(targetUserId);
  return storedRole !== null && storedRole === targetRole;
}

interface BadgeLedgerModalProps {
  isOpen: boolean;
  onClose: () => void;
  pairCode: string;
  userId: string;
  nickname: string;
  partnerNickname: string;
  partnerUserId: string;
  balances: BadgeBalance[];
  logs: BadgeLog[];
  onAddBadge: (
    receiverId: string,
    receiverNickname: string,
    badgeType: BadgeType,
    delta: number,
    reason: string,
    postId?: string
  ) => Promise<void>;
  prefilledPostId?: string | null;
  defaultTab?: LedgerTab;
  defaultAssetType?: AssetType;
}

export default function BadgeLedgerModal({
  isOpen,
  onClose,
  userId,
  nickname,
  partnerNickname,
  partnerUserId,
  balances,
  logs,
  onAddBadge,
  prefilledPostId,
  defaultTab,
  defaultAssetType,
}: BadgeLedgerModalProps) {
  const [tab, setTab] = useState<LedgerTab>('balances');
  const [selectedTarget, setSelectedTarget] = useState<'partner' | 'self'>('partner');
  const [selectedAsset, setSelectedAsset] = useState<AssetType>('meow_coin');
  const [amount, setAmount] = useState<number | string>(ASSET_CONFIG.meow_coin.defaultAmount);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // 每次打开弹窗时同步初始视图与资产类型，防止残留上一次的状态
  useEffect(() => {
    if (!isOpen) return;
    const initialAsset: AssetType = defaultAssetType ?? 'meow_coin';
    const initialTab: LedgerTab = defaultTab ?? (prefilledPostId ? 'adjust' : 'balances');
    setSelectedAsset(initialAsset);
    setAmount(ASSET_CONFIG[initialAsset].defaultAmount);
    setDirection(1);
    setReason('');
    setSelectedTarget('partner');
    setTab(initialTab);
  }, [isOpen, defaultTab, defaultAssetType, prefilledPostId]);

  if (!isOpen) return null;

  const activeCfg = ASSET_CONFIG[selectedAsset];

  const getBalanceCount = (targetUid: string, assetType: AssetType) => {
    if (!targetUid) return 0;
    const item = balances.find(
      (b) => b && b.badge_type === assetType && isSameUserInRoom(b.user_id, targetUid)
    );
    return item ? item.count : 0;
  };

  const targetUserId = selectedTarget === 'partner' ? partnerUserId : userId;
  const targetCurrentBalance = getBalanceCount(targetUserId, selectedAsset);
  const parsedAmount = typeof amount === 'number' ? amount : parseInt(amount, 10);
  const safePositiveAmount = Number.isFinite(parsedAmount)
    ? Math.min(activeCfg.maxAmount, Math.max(activeCfg.minAmount, parsedAmount))
    : activeCfg.defaultAmount;
  const willClampToZero = direction < 0 && safePositiveAmount > targetCurrentBalance;

  const handleSelectAsset = (type: AssetType) => {
    setSelectedAsset(type);
    setAmount(ASSET_CONFIG[type].defaultAmount);
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalAmount = safePositiveAmount;
    const finalDelta = direction * finalAmount;
    const finalReason = reason.trim() || (direction > 0 ? '发放' : '扣除');

    setSubmitting(true);
    const receiverId = selectedTarget === 'partner' ? partnerUserId : userId;
    const receiverNick = selectedTarget === 'partner' ? partnerNickname : nickname;

    try {
      await onAddBadge(
        receiverId,
        receiverNick,
        selectedAsset,
        finalDelta,
        finalReason,
        prefilledPostId || undefined
      );

      confetti({ particleCount: 50, spread: 60, origin: { y: 0.5 } });
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([30, 50, 30]);
      }

      setReason('');
      setAmount(activeCfg.defaultAmount);
      setDirection(1);
      setTab('logs');
    } catch (err) {
      console.error('更新资产失败:', err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-white rounded-2xl max-w-lg w-full max-h-[88dvh] flex flex-col shadow-2xl border border-[#BDC6E3] overflow-hidden">
        {/* 顶部标题栏 */}
        <div className="p-4 border-b border-[#BDC6E3]/60 flex items-center justify-between bg-[#F5F8FE]">
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-xl bg-[#D8E2FD] text-[#545E79] flex items-center justify-center">
              <Wallet className="w-4 h-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-[#2C3345] flex items-center gap-1.5 font-mono">
                情侣资产账本
              </h3>
              <p className="text-[11px] text-slate-500">喵喵币 · 喵喵卡 · 小红花 收支与奖惩记录</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-[#EEF3FD] transition-colors"
            aria-label="关闭资产账本"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 选项卡切换 */}
        <div className="flex border-b border-[#BDC6E3]/60 p-1 bg-[#EEF3FD] text-xs font-medium">
          <button
            onClick={() => setTab('balances')}
            className={`flex-1 py-1.5 rounded-lg transition-all ${
              tab === 'balances'
                ? 'bg-white text-[#2C3345] font-bold shadow-xs'
                : 'text-slate-600 hover:text-[#2C3345]'
            }`}
          >
            双方持有资产
          </button>
          <button
            onClick={() => setTab('logs')}
            className={`flex-1 py-1.5 rounded-lg transition-all ${
              tab === 'logs'
                ? 'bg-white text-[#2C3345] font-bold shadow-xs'
                : 'text-slate-600 hover:text-[#2C3345]'
            }`}
          >
            收支明细流水 ({logs.length})
          </button>
          <button
            onClick={() => setTab('adjust')}
            className={`flex-1 py-1.5 rounded-lg transition-all flex items-center justify-center gap-1 ${
              tab === 'adjust'
                ? 'bg-[#545E79] text-white font-bold shadow-xs'
                : 'text-[#545E79] hover:bg-[#D8E2FD]/50'
            }`}
          >
            <Plus className="w-3 h-3" />
            增减资产
          </button>
        </div>

        {/* 内容主体 */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* 视图 1：双方持有资产看板 */}
          {tab === 'balances' && (
            <div className="space-y-4">
              {/* 我的资产 */}
              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200/80">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-xs font-bold text-slate-800 flex items-center gap-1">
                    <span>👑 我的资产 ({nickname})</span>
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">MINE</span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {ACTIVE_ASSET_TYPES.map((type) => {
                    const cfg = ASSET_CONFIG[type];
                    const cnt = getBalanceCount(userId, type);
                    const isCoin = type === 'meow_coin';
                    return (
                      <button
                        key={type}
                        type="button"
                        onClick={() => {
                          setSelectedTarget('self');
                          handleSelectAsset(type);
                          setTab('adjust');
                        }}
                        className={`p-2.5 rounded-xl border text-center transition-all hover:scale-[1.02] active:scale-[0.98] ${cfg.bg} ${cfg.border}`}
                      >
                        <span className="text-xl block mb-0.5">{cfg.emoji}</span>
                        <span className={`text-sm font-black block font-mono leading-tight ${cfg.color}`}>
                          {formatAssetCount(cnt, type, false)}
                        </span>
                        <span className="text-[10px] text-slate-500 font-medium block mt-0.5">
                          {cfg.name} · {cfg.unit}
                        </span>
                        {isCoin && cnt >= 1000 && (
                          <span className="text-[9px] text-amber-600/80 font-mono block mt-0.5">
                            ≈ {formatAssetCount(cnt, type, true)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 队友的资产 */}
              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200/80">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-xs font-bold text-slate-800 flex items-center gap-1">
                    <span>✨ {partnerNickname} 的资产</span>
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">PARTNER</span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {ACTIVE_ASSET_TYPES.map((type) => {
                    const cfg = ASSET_CONFIG[type];
                    const cnt = getBalanceCount(partnerUserId, type);
                    const isCoin = type === 'meow_coin';
                    return (
                      <button
                        key={type}
                        type="button"
                        onClick={() => {
                          setSelectedTarget('partner');
                          handleSelectAsset(type);
                          setTab('adjust');
                        }}
                        className={`p-2.5 rounded-xl border text-center transition-all hover:scale-[1.02] active:scale-[0.98] ${cfg.bg} ${cfg.border}`}
                      >
                        <span className="text-xl block mb-0.5">{cfg.emoji}</span>
                        <span className={`text-sm font-black block font-mono leading-tight ${cfg.color}`}>
                          {formatAssetCount(cnt, type, false)}
                        </span>
                        <span className="text-[10px] text-slate-500 font-medium block mt-0.5">
                          {cfg.name} · {cfg.unit}
                        </span>
                        {isCoin && cnt >= 1000 && (
                          <span className="text-[9px] text-amber-600/80 font-mono block mt-0.5">
                            ≈ {formatAssetCount(cnt, type, true)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-1 text-center">
                <button
                  onClick={() => setTab('adjust')}
                  className="px-4 py-2 rounded-xl bg-[#545E79] text-white text-xs font-semibold hover:bg-[#3D465C] transition-all inline-flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                  <span>发放 / 扣除资产</span>
                </button>
              </div>
            </div>
          )}

          {/* 视图 2：收支明细流水 */}
          {tab === 'logs' && (
            <div className="space-y-2.5">
              {logs.length === 0 ? (
                <div className="text-center py-12 text-slate-400 text-xs">
                  暂无资产变动记录，快去给对方发放第一笔资产吧！
                </div>
              ) : (
                logs.map((log) => {
                  const cfg = getAssetDisplayConfig(log.badge_type);
                  const isPositive = log.delta > 0;
                  const absDelta = Math.abs(log.delta);
                  return (
                    <div
                      key={log.id}
                      className="p-3 rounded-xl border border-slate-100 bg-slate-50 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-lg shrink-0">{cfg.emoji}</span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-semibold text-slate-900 truncate">
                              <span className="text-blue-600">@{log.sender_nickname}</span>
                              <span className="text-slate-400 mx-1">
                                {isPositive ? '发放给' : '扣除了'}
                              </span>
                              <span className="text-purple-600">@{log.receiver_nickname}</span>
                            </p>
                            {cfg.legacy && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-500 text-[9px] font-medium shrink-0">
                                旧徽章
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-600 mt-0.5 truncate">
                            {cfg.name} · 理由：{log.reason || (isPositive ? '发放' : '扣除')}
                          </p>
                          <span className="text-[9px] text-slate-400 font-mono">
                            {new Date(log.created_at).toLocaleString()}
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span
                          className={`font-black font-mono text-xs px-2 py-1 rounded-lg inline-flex items-baseline gap-0.5 ${
                            isPositive
                              ? 'text-emerald-700 bg-emerald-50 border border-emerald-200/70'
                              : 'text-rose-700 bg-rose-50 border border-rose-200/70'
                          }`}
                        >
                          <span>{isPositive ? '+' : '-'}{formatAssetCount(absDelta, log.badge_type, false)}</span>
                          <span className="text-[10px] font-semibold">{cfg.unit}</span>
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* 视图 3：增减资产 */}
          {tab === 'adjust' && (
            <form onSubmit={handleAdjustSubmit} className="space-y-3.5">
              {prefilledPostId && (
                <div className="px-3 py-2 rounded-xl bg-blue-50 border border-blue-200/80 text-[11px] text-blue-700 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>本次资产变动将关联所选动态记录</span>
                </div>
              )}

              {/* 对象选择 */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  1. 选择对象
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedTarget('partner')}
                    className={`py-2 px-3 rounded-xl border text-xs font-medium transition-all ${
                      selectedTarget === 'partner'
                        ? 'border-rose-500 bg-rose-50 text-rose-700 font-bold'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {direction > 0 ? '发放给' : '扣除自'} {partnerNickname}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedTarget('self')}
                    className={`py-2 px-3 rounded-xl border text-xs font-medium transition-all ${
                      selectedTarget === 'self'
                        ? 'border-blue-500 bg-blue-50 text-blue-700 font-bold'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {direction > 0 ? '发放给自己' : '扣除自己'} ({nickname})
                  </button>
                </div>
              </div>

              {/* 资产类型 */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  2. 选择资产类型
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {ACTIVE_ASSET_TYPES.map((type) => {
                    const cfg = ASSET_CONFIG[type];
                    const active = selectedAsset === type;
                    return (
                      <button
                        type="button"
                        key={type}
                        onClick={() => handleSelectAsset(type)}
                        className={`p-2.5 rounded-xl border text-center transition-all ${
                          active
                            ? 'border-[#545E79] bg-[#545E79] text-white font-bold scale-[1.03] shadow-md'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-white'
                        }`}
                      >
                        <span className="text-xl block">{cfg.emoji}</span>
                        <span className="text-[11px] mt-0.5 block font-semibold">{cfg.name}</span>
                        <span className={`text-[9px] block ${active ? 'text-[#D8E2FD]' : 'text-slate-400'}`}>
                          单位：{cfg.unit}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 方向与变动数量 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700">
                    3. 增减变动数量
                  </label>
                  {activeCfg.scaleHint && (
                    <span className="text-[10px] text-slate-400 font-mono">
                      {activeCfg.scaleHint}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5 flex-1">
                    <button
                      type="button"
                      onClick={() => setDirection(1)}
                      className={`flex-1 py-2 rounded-xl text-xs font-mono font-bold border transition-all flex items-center justify-center gap-1 ${
                        direction === 1
                          ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-white'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>增加</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDirection(-1)}
                      className={`flex-1 py-2 rounded-xl text-xs font-mono font-bold border transition-all flex items-center justify-center gap-1 ${
                        direction === -1
                          ? 'bg-rose-600 border-rose-600 text-white shadow-xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-white'
                      }`}
                    >
                      <Minus className="w-3.5 h-3.5" />
                      <span>扣除</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-1 shrink-0 bg-slate-50 px-2.5 py-1 rounded-xl border border-slate-200">
                    <span className="text-[11px] font-medium text-slate-400">数量:</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={amount}
                      onChange={(e) => {
                        const val = e.target.value.replace(/[^\d]/g, '');
                        if (val === '') {
                          setAmount('');
                        } else {
                          const parsed = parseInt(val, 10);
                          if (!isNaN(parsed)) {
                            setAmount(Math.min(activeCfg.maxAmount, Math.max(0, parsed)));
                          }
                        }
                      }}
                      onBlur={() => {
                        const parsed = typeof amount === 'number' ? amount : parseInt(amount, 10);
                        if (!Number.isFinite(parsed) || parsed < activeCfg.minAmount) {
                          setAmount(activeCfg.defaultAmount);
                        }
                      }}
                      className={`${selectedAsset === 'meow_coin' ? 'w-20' : 'w-14'} text-center font-mono font-bold text-xs bg-white border border-slate-200 rounded-md py-1 focus:outline-none focus:ring-1 focus:ring-slate-900`}
                    />
                    <span className="text-[11px] text-slate-500">{activeCfg.unit}</span>
                  </div>
                </div>

                {/* 快捷数量芯片 */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] text-slate-400 shrink-0">快捷:</span>
                  {activeCfg.quickAmounts.map((q) => {
                    const selected = safePositiveAmount === q.value && amount !== '';
                    return (
                      <button
                        key={q.value}
                        type="button"
                        onClick={() => setAmount(q.value)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold border transition-all ${
                          selected
                            ? activeCfg.activeChip
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-white hover:border-slate-300'
                        }`}
                      >
                        {direction > 0 ? '+' : '-'}{q.label}
                      </button>
                    );
                  })}
                </div>

                {/* 扣除超出当前余额时的友好提示 */}
                {willClampToZero && (
                  <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200/80 text-[11px] text-amber-800 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      当前余额 {formatAssetCount(targetCurrentBalance, selectedAsset, false)} {activeCfg.unit}，扣除后将按规则归零（最低为 0）
                    </span>
                  </div>
                )}
              </div>

              {/* 理由说明 (非必填) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-700">
                    4. 填写变动理由 (选填)
                  </label>
                  <span className="text-[10px] text-slate-400">选填</span>
                </div>
                <input
                  type="text"
                  placeholder="填写变动理由（如：游戏获胜、完成约定、兑换奖励）..."
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={50}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-slate-900 bg-slate-50"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-slate-300 text-white text-xs font-bold shadow-md transition-all flex items-center justify-center gap-1.5 active:scale-98"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? '正在入账...'
                    : `确认${direction > 0 ? '发放' : '扣除'} ${formatAssetCount(safePositiveAmount, selectedAsset, false)} ${activeCfg.unit}${activeCfg.name}`}
                </span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
