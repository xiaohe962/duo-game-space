'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import {
  Gamepad2,
  LogOut,
  ArrowLeft,
  UserCheck,
  Palette,
  HelpCircle,
  Activity,
  MapPin,
  Search,
  HeartHandshake,
  FileText,
  Settings,
  AtSign,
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

  const getPlateInfo = () => {
    if (pathname.startsWith('/draw')) return { title: '你画我猜', icon: Palette };
    if (pathname.startsWith('/guess')) return { title: 'GuessWhat', icon: HelpCircle };
    if (pathname.startsWith('/moments')) return { title: '动态空间', icon: Activity };
    if (pathname.startsWith('/food')) return { title: '美食地图', icon: MapPin };
    if (pathname.startsWith('/turtle-soup')) return { title: '海龟汤', icon: Search };
    if (pathname.startsWith('/sync-match')) return { title: '默契同频', icon: HeartHandshake };
    if (pathname.startsWith('/fold-story')) return { title: '盲写折纸故事', icon: FileText };
    return { title: '', icon: null };
  };

  const plateInfo = getPlateInfo();
  const PlateIcon = plateInfo.icon;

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
      <header className="sticky top-0 z-40 h-[calc(2.75rem+env(safe-area-inset-top))] sm:h-[calc(3rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] bg-[#2C3345] border-b border-[#3D465C] text-slate-100 shadow-xs transition-all">
        <div className="max-w-6xl mx-auto h-full px-3 sm:px-4 flex items-center justify-between gap-2">
          {isLobby ? (
            <Link href="/lobby" className="flex items-center gap-2 group shrink-0">
              <div className="w-7 h-7 rounded-lg bg-[#545E79] group-hover:bg-[#64708F] flex items-center justify-center text-white shadow-sm transition-colors border border-[#64708F]">
                <Gamepad2 className="w-4 h-4 text-[#D8E2FD]" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="font-extrabold tracking-tight text-white text-sm">DUOSPACE</span>
                <span className="text-[10px] text-[#D8E2FD] font-medium">主页</span>
              </div>
            </Link>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => router.push('/lobby')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#3D465C] hover:bg-[#545E79] active:bg-[#2C3345] text-[#D8E2FD] text-xs font-semibold transition-colors touch-manipulation select-none cursor-pointer border border-[#545E79] shrink-0"
                title="返回主页"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span><span className="hidden sm:inline">返回</span>主页</span>
              </button>
              {plateInfo.title && (
                <div className="flex items-center gap-1.5 pl-2 border-l border-[#545E79] min-w-0">
                  {PlateIcon && <PlateIcon className="w-3.5 h-3.5 text-[#BDC6E3] shrink-0" />}
                  <span className="text-xs sm:text-sm font-bold text-white tracking-wide truncate">
                    {plateInfo.title}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div className="hidden sm:flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#3D465C] text-[#D8E2FD] border border-[#545E79] text-[10px] font-mono">
              <UserCheck className="w-3 h-3 text-[#BDC6E3]" />
              <span>{role === 'host' ? '房主' : '队员'}</span>
            </div>

            <button
              type="button"
              onClick={() => setShowGlobalSettings(true)}
              title="设置"
            aria-label="设置"
              className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#3D465C] hover:bg-[#545E79] text-slate-100 text-[11px] font-mono border border-[#545E79] transition-colors max-w-[128px] sm:max-w-[172px]"
            >
              <AtSign className="w-3 h-3 text-[#BDC6E3] shrink-0" />
              <span className="font-bold text-[#D8E2FD] truncate">{accountLabel}</span>
              <Settings className="w-3 h-3 text-[#BDC6E3] shrink-0 ml-0.5" />
            </button>

            <button
              type="button"
              onClick={() => {
                if (connectionStatus === 'error' || connectionStatus === 'reconnecting') {
                  reconnectNow();
                }
              }}
              title={connMeta.title}
              className={`flex items-center gap-1 px-1.5 py-1 rounded-md bg-[#3D465C]/80 border border-[#545E79] text-[10px] font-mono ${
                connectionStatus === 'error' ? 'hover:bg-[#545E79] cursor-pointer text-rose-200' : 'text-slate-300 cursor-default'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${connMeta.dot}`} />
              <span className="hidden md:inline">{connMeta.label}</span>
            </button>

            <div
              className="flex items-center gap-1 px-1.5 py-1 rounded-md bg-[#3D465C]/80 border border-[#545E79] text-[10px] font-mono"
              title={partnerOnline ? `${partnerNickname} 在线` : `${partnerNickname} 离线`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  partnerOnline ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'
                }`}
              />
              <span className="hidden sm:inline text-slate-300 truncate max-w-[60px]">{partnerNickname}</span>
            </div>

            <button
              type="button"
              onClick={() => { setModalError(null); setShowSignOutModal(true); }}
              title="退出"
              className="p-1 rounded-md hover:bg-[#3D465C] text-slate-300 hover:text-red-400 transition-colors ml-0.5"
            >
              <LogOut className="w-3.5 h-3.5" />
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
