'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import {
  LogOut, ArrowLeft, Settings, RefreshCw,
} from 'lucide-react';

const GlobalSettingsModal = dynamic(() => import('@/components/common/GlobalSettingsModal'), {
  ssr: false,
});

const CONNECTION_META = {
  connected: { dot: 'bg-emerald-400', label: '已连接', title: '已连接' },
  connecting: { dot: 'bg-amber-400 animate-pulse', label: '连接中', title: '连接中' },
  reconnecting: { dot: 'bg-amber-400 animate-pulse', label: '重连中', title: '重连中' },
  error: { dot: 'bg-rose-400', label: '重试', title: '连接异常，点击重试' },
  unconfigured: { dot: 'bg-slate-400', label: '本地模式', title: '本地演示模式' },
} as const;

export function Navbar() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    account,
    pairCode,
    nickname,
    partnerOnline,
    isPaired,
    partnerNickname,
    connectionStatus,
    reconnectNow,
    leaveRoom,
    signOutAccount,
    role,
  } = usePairAuth();
  const [showSignOutModal, setShowSignOutModal] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [leavingRoom, setLeavingRoom] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [showGlobalSettings, setShowGlobalSettings] = useState(false);

  if (!pairCode || pathname === '/') return null;

  const isLobby = pathname === '/lobby';
  const connMeta = CONNECTION_META[connectionStatus];
  const accountLabel = account?.username || nickname || '账户';

  const pageTitle = Object.entries({
    '/draw': '你画我猜', '/guess': '猜词', '/moments': '动态空间', '/food': '美食地图',
    '/turtle-soup': '海龟汤', '/sync-match': '默契同频', '/fold-story': '盲写折纸故事',
  }).find(([path]) => pathname.startsWith(path))?.[1];

  const handleConfirmLeaveRoom = async () => {
    setLeavingRoom(true);
    setModalError(null);
    try {
      await leaveRoom();
      setShowSignOutModal(false);
      router.replace('/');
    } catch (err: any) {
      setModalError(err?.message || '退出房间失败，请重试');
    } finally {
      setLeavingRoom(false);
    }
  };

  const handleConfirmSignOut = async () => {
    setSigningOut(true);
    setModalError(null);
    try {
      await signOutAccount();
      setShowSignOutModal(false);
      router.replace('/');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '退出登录失败，请重试');
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <>
      <header className="sticky top-0 z-40 h-[calc(2.75rem+env(safe-area-inset-top))] sm:h-[calc(3rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] bg-[#f8f8f4] border-b border-[#e2e6df]">
        <div className="flex gap-2 items-center justify-between h-full max-w-6xl mx-auto px-3 sm:px-6">
          {isLobby ? (
            <Link href="/lobby" className="flex items-center gap-2 duo-wordmark text-lg tracking-tight">
              <img src="/logo.png" alt="喵喵空间" width={28} height={28} className="size-7 rounded-lg object-cover ring-1 ring-black/5 shrink-0" />
              <span>喵喵空间</span>
            </Link>
          ) : (
            <button type="button" onClick={() => router.push('/lobby')} aria-label="返回主页"
              className="flex items-center gap-2 h-full min-w-0 font-semibold text-sm hover:text-[#1c6958]">
              <ArrowLeft className="size-[18px] shrink-0" /><span className="truncate">{pageTitle || '主页'}</span>
            </button>
          )}
          <div className="flex items-center shrink-0 text-[#51605b]">
            {connectionStatus !== 'connected' && (
              <button type="button" onClick={reconnectNow} disabled={connectionStatus === 'unconfigured'}
                title={connMeta.title} aria-label={connMeta.label}
                className="flex items-center gap-1 h-10 px-2 text-xs text-amber-800 disabled:text-[#65716c]">
                <RefreshCw className="size-3.5" /><span className="hidden sm:inline">{connMeta.label}</span>
              </button>
            )}
            {isPaired && <div title={`${partnerNickname} ${partnerOnline ? '在线' : '离线'}`} className="flex items-center gap-1.5 pr-3 sm:pr-4 text-xs">
              <span className={`size-[7px] rounded-full ${partnerOnline ? 'bg-[#378361]' : 'bg-[#a3aba6]'}`} />
              <span className="hidden sm:block truncate max-w-[100px]">{partnerNickname}</span>
              <span><span className="sm:hidden">对方</span>{partnerOnline ? '在线' : '离线'}</span>
            </div>}
            <button type="button" onClick={() => setShowGlobalSettings(true)}
              aria-label="设置" title={`${accountLabel} · ${role === 'host' ? '房主' : '队员'} · 设置`}
              className="flex h-10 items-center gap-2 justify-center min-w-10 px-2 hover:text-[#1c6958]">
              <span className="hidden md:inline text-xs max-w-[120px] truncate">{accountLabel}</span>
              <Settings className="size-[18px]" />
            </button>
            <button type="button" onClick={() => { setModalError(null); setShowSignOutModal(true); }}
              title="退出" aria-label="退出" className="grid size-10 place-items-center hover:text-red-700">
              <LogOut className="size-[17px]" />
            </button>
          </div>
        </div>
      </header>

      {showGlobalSettings && (
        <GlobalSettingsModal
          isOpen={showGlobalSettings}
          onClose={() => setShowGlobalSettings(false)}
          onConfigSaved={() => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('duo_ai_config_updated'));
            }
          }}
        />
      )}

      {showSignOutModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-[#2C3345] border border-[#3D465C] rounded-2xl p-5 max-w-xs w-full shadow-2xl text-slate-100">
            <h3 className="text-sm font-bold text-white mb-1.5">退出</h3>
            <p className="text-xs text-slate-400 mb-3 leading-relaxed">
              • <span className="text-slate-200 font-semibold">退出房间</span>：解绑房间，保留登录态与历史。<br />
              • <span className="text-slate-200 font-semibold">退出账号</span>：仅退出本机{account?.username ? ` @${account.username}` : ''}，绑定保留。
            </p>
            {modalError && (
              <div className="mb-3 p-2.5 rounded-xl bg-red-950/60 border border-red-700/70 text-[11px] text-red-200 leading-relaxed">
                {modalError}
              </div>
            )}
            <div className="space-y-2">
              <button
                type="button"
                onClick={handleConfirmLeaveRoom}
                disabled={leavingRoom || signingOut}
                className="w-full py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:bg-amber-900 text-white text-xs font-semibold transition-colors"
              >
                {leavingRoom ? '退出中...' : '退出房间'}
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowSignOutModal(false)}
                  disabled={leavingRoom || signingOut}
                  className="flex-1 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-medium hover:bg-slate-800 transition-colors"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSignOut}
                  disabled={leavingRoom || signingOut}
                  className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-red-900 text-white text-xs font-semibold transition-colors"
                >
                  {signingOut ? '退出中...' : '退出账号'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
