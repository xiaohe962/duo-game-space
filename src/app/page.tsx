'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import { PlayerRole } from '@/lib/types';
import {
  Gamepad2,
  ArrowRight,
  Palette,
  HelpCircle,
  Activity,
  LogIn,
  UserPlus,
  Copy,
  Check,
  RefreshCw,
  Clock,
  LogOut,
  Link2,
  Unlink,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  History,
} from 'lucide-react';

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export default function HomePage() {
  const router = useRouter();
  const {
    account,
    isAuthenticated,
    isPaired,
    isLoading,
    pairCode,
    room,
    nickname,
    activeMatchCode,
    serverClockOffsetMs,
    signInWithAccount,
    signUpWithAccount,
    signOutAccount,
    leaveRoom,
    generateMatchCode,
    joinByMatchCode,
    claimLegacyRoom,
  } = usePairAuth();

  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [regNickname, setRegNickname] = useState('');
  const [showPwd, setShowPwd] = useState(false);

  const [pairTab, setPairTab] = useState<'host' | 'join'>('host');
  const [inputMatchCode, setInputMatchCode] = useState('');
  const [copiedMatch, setCopiedMatch] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [showLegacy, setShowLegacy] = useState(false);
  const [legacyCode, setLegacyCode] = useState('');
  const [legacyPin, setLegacyPin] = useState('');
  const [legacyRole, setLegacyRole] = useState<PlayerRole>('guest');

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isLoading && isAuthenticated && isPaired) {
      router.replace('/lobby');
    }
  }, [isLoading, isAuthenticated, isPaired, router]);

  useEffect(() => {
    if (!activeMatchCode) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [activeMatchCode]);

  const remainingSec = useMemo(() => {
    if (!activeMatchCode) return 0;
    const exp = Date.parse(activeMatchCode.expires_at);
    if (!Number.isFinite(exp)) return 0;
    return Math.max(0, Math.ceil((exp - (nowMs + serverClockOffsetMs)) / 1000));
  }, [activeMatchCode, nowMs, serverClockOffsetMs]);

  const hasActiveMatch = Boolean(activeMatchCode && remainingSec > 0);

  if (isLoading || (isAuthenticated && isPaired)) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-slate-300 border-t-blue-600 animate-spin" />
        <p className="text-xs text-slate-500 font-mono">LOADING SESSION...</p>
      </div>
    );
  }

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await signInWithAccount(username, password);
    } catch (err: any) {
      setError(err?.message || '登录失败，请检查账号或密码');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }
    setSubmitting(true);
    try {
      await signUpWithAccount(username, password, regNickname);
      setPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      setError(err?.message || '注册失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGenerateMatch = async () => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await generateMatchCode();
      setCopiedMatch(false);
      setNotice('已生成 2 分钟有效的临时匹配码，发送给对方即可连接');
    } catch (err: any) {
      setError(err?.message || '生成匹配码失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyMatch = async () => {
    if (!activeMatchCode || !hasActiveMatch) return;
    try {
      await navigator.clipboard.writeText(activeMatchCode.code);
      setCopiedMatch(true);
      setTimeout(() => setCopiedMatch(false), 1800);
    } catch (_) {
      setNotice('请长按或手动复制匹配码：' + activeMatchCode.code);
    }
  };

  const handleJoinMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!/^\d{6}$/.test(inputMatchCode)) {
      setError('请输入完整的 6 位数字临时匹配码');
      return;
    }
    setSubmitting(true);
    try {
      await joinByMatchCode(inputMatchCode);
      router.push('/lobby');
    } catch (err: any) {
      setError(err?.message || '匹配码无效或已过期');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClaimLegacy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await claimLegacyRoom(legacyCode, legacyPin, legacyRole);
      router.push('/lobby');
    } catch (err: any) {
      setError(err?.message || '认领旧房间失败，请核对房间号与原 PIN');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLeaveRoom = async () => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await leaveRoom();
      setCopiedMatch(false);
      setNotice('已退出上一房间（历史记录已保留），现在可以重新生成匹配码或加入新房间');
    } catch (err: any) {
      setError(err?.message || '退出房间失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setError(null);
    setNotice(null);
    await signOutAccount();
  };

  return (
    <div className="min-h-dvh max-w-md mx-auto px-4 py-8 md:py-14 flex flex-col justify-center">
      <div className="text-center mb-6">
        <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-[#545E79] text-white shadow-xl shadow-[#545E79]/20 mb-3 border border-[#64708F]">
          <Gamepad2 className="w-6 h-6 text-[#D8E2FD]" />
        </div>
        <h1 className="text-2xl font-black text-[#2C3345] tracking-tight">DUOSPACE</h1>
        <p className="mt-1 text-xs text-[#545E79] font-mono font-medium">
          {isAuthenticated
            ? '双人配对连接 · 两分钟临时匹配码'
            : '双人极简互动空间 · 账号密码跨设备同步'}
        </p>
      </div>

      <div className="bg-white rounded-2xl p-6 md:p-7 shadow-sm border border-[#BDC6E3]">
        {error && (
          <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-600 leading-relaxed space-y-2">
            <div>{error}</div>
            {isAuthenticated && (error.includes('退出房间') || error.includes('已在双人房间') || error.includes('已绑定其他')) && (
              <button
                type="button"
                onClick={handleLeaveRoom}
                disabled={submitting}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:bg-amber-300 text-white text-[11px] font-semibold"
              >
                <Unlink className="w-3 h-3" />
                {submitting ? '正在退出房间...' : '立即退出当前房间'}
              </button>
            )}
          </div>
        )}
        {notice && (
          <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 leading-relaxed">
            {notice}
          </div>
        )}

        {!isAuthenticated ? (
          <>
            <div className="flex bg-[#EEF3FD] p-1 rounded-xl mb-5 border border-[#BDC6E3]/60">
              <button
                type="button"
                onClick={() => {
                  setAuthTab('login');
                  setError(null);
                  setNotice(null);
                }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${
                  authTab === 'login'
                    ? 'bg-white text-[#2C3345] shadow-xs'
                    : 'text-[#64708F] hover:text-[#2C3345]'
                }`}
              >
                <LogIn className="w-3.5 h-3.5 text-[#545E79]" />
                账号登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab('register');
                  setError(null);
                  setNotice(null);
                }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${
                  authTab === 'register'
                    ? 'bg-white text-[#2C3345] shadow-xs'
                    : 'text-[#64708F] hover:text-[#2C3345]'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5 text-[#545E79]" />
                注册新账号
              </button>
            </div>

            {authTab === 'login' ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">唯一账号</label>
                  <input
                    type="text"
                    autoComplete="username"
                    placeholder="3~24 位字母、数字或下划线"
                    value={username}
                    onChange={(e) => setUsername(e.target.value.trim())}
                    maxLength={24}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-xs bg-[#F7FAFE] text-[#2C3345] font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">登录密码</label>
                  <div className="relative">
                    <input
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder="请输入登录密码"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full pl-3.5 pr-10 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-xs bg-[#F7FAFE] text-[#2C3345]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64708F] hover:text-[#2C3345]"
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                    >
                      {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 active:scale-95"
                >
                  {submitting ? '正在登录...' : '登录并同步空间'}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <form onSubmit={handleRegister} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">设置唯一账号</label>
                  <input
                    type="text"
                    autoComplete="username"
                    placeholder="例如：xiaoyi_01（不区分大小写）"
                    value={username}
                    onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, ''))}
                    maxLength={24}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-xs bg-[#F7FAFE] text-[#2C3345] font-mono"
                  />
                  <p className="text-[10px] text-[#64708F] mt-1">3~24 位英文字母、数字或下划线，任意设备凭此账号登录。</p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">显示昵称（支持中文）</label>
                  <input
                    type="text"
                    placeholder="例如：小益"
                    value={regNickname}
                    onChange={(e) => setRegNickname(e.target.value)}
                    maxLength={24}
                    className="w-full px-3.5 py-2 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-xs bg-[#F7FAFE] text-[#2C3345]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">设置密码（至少 6 位）</label>
                  <div className="relative">
                    <input
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="请输入登录密码"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full pl-3.5 pr-10 py-2 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-xs bg-[#F7FAFE] text-[#2C3345]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64708F] hover:text-[#2C3345]"
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                    >
                      {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">确认密码</label>
                  <input
                    type={showPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="请再次输入密码"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-xs bg-[#F7FAFE] text-[#2C3345]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 active:scale-95"
                >
                  {submitting ? '正在注册...' : '注册账号并继续'}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </>
        ) : (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[#EEF3FD] border border-[#BDC6E3]/70">
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#2C3345] truncate">{nickname}</p>
                <p className="text-[11px] font-mono text-[#64708F] truncate">@{account?.username || 'account'}</p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {pairCode && (
                  <button
                    type="button"
                    onClick={handleLeaveRoom}
                    disabled={submitting}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 text-[11px] font-medium text-amber-800"
                    title="解除当前房间绑定并保留登录状态"
                  >
                    <Unlink className="w-3 h-3" />
                    退出房间
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#BDC6E3] bg-white hover:bg-slate-50 text-[11px] font-medium text-[#545E79]"
                  title="仅退出本设备账号登录"
                >
                  <LogOut className="w-3 h-3" />
                  退出账号
                </button>
              </div>
            </div>

            {pairCode && !isPaired && (
              <div className={`p-2.5 rounded-xl border text-[11px] leading-relaxed ${room?.status === 'closed' ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-[#F7FAFE] border-[#CAD4EE] text-[#545E79]'}`}>
                {room?.status === 'closed'
                  ? '上一房间已结束或对方已退出；你可以直接发起新匹配、输入新匹配码，或点击「退出房间」清理旧状态。'
                  : `当前处于等待配对房间（#${pairCode}），可继续生成/刷新匹配码，或点击「退出房间」重新开始。`}
              </div>
            )}

            <div className="flex bg-[#EEF3FD] p-1 rounded-xl border border-[#BDC6E3]/60">
              <button
                type="button"
                onClick={() => {
                  setPairTab('host');
                  setError(null);
                  setNotice(null);
                }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${
                  pairTab === 'host'
                    ? 'bg-white text-[#2C3345] shadow-xs'
                    : 'text-[#64708F] hover:text-[#2C3345]'
                }`}
              >
                <Clock className="w-3.5 h-3.5 text-[#545E79]" />
                发起匹配
              </button>
              <button
                type="button"
                onClick={() => {
                  setPairTab('join');
                  setError(null);
                  setNotice(null);
                }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${
                  pairTab === 'join'
                    ? 'bg-white text-[#2C3345] shadow-xs'
                    : 'text-[#64708F] hover:text-[#2C3345]'
                }`}
              >
                <Link2 className="w-3.5 h-3.5 text-[#545E79]" />
                输入匹配码
              </button>
            </div>

            {pairTab === 'host' ? (
              <div className="space-y-4">
                {hasActiveMatch && activeMatchCode ? (
                  <div className="p-4 rounded-xl bg-[#F7FAFE] border border-[#BDC6E3] text-center space-y-3">
                    <p className="text-[11px] font-medium text-[#64708F]">将此 6 位临时匹配码发给对方（单次有效）</p>
                    <div className="text-3xl font-black font-mono tracking-[0.28em] text-[#2C3345] select-all pl-[0.28em]">
                      {activeMatchCode.code}
                    </div>
                    <div className="flex items-center justify-center gap-1.5 text-xs font-mono text-amber-700 bg-amber-50 border border-amber-200 rounded-lg py-1 px-2.5 w-fit mx-auto">
                      <Clock className="w-3.5 h-3.5" />
                      <span>剩余 {formatCountdown(remainingSec)}</span>
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleCopyMatch}
                        className="flex-1 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        {copiedMatch ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedMatch ? '已复制' : '复制匹配码'}
                      </button>
                      <button
                        type="button"
                        onClick={handleGenerateMatch}
                        disabled={submitting}
                        className="px-3 py-2 rounded-xl border border-[#BDC6E3] bg-white hover:bg-[#EEF3FD] text-[#2C3345] text-xs font-semibold flex items-center justify-center gap-1"
                        title="作废当前码并重新生成"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${submitting ? 'animate-spin' : ''}`} />
                        换新码
                      </button>
                    </div>
                    <p className="text-[10px] text-[#64708F]">对方连接成功后，本页面将自动跳转至大厅。</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-xs text-[#64708F] leading-relaxed">
                      生成一个 <span className="font-bold text-[#2C3345]">2 分钟有效</span> 的一次性 6 位数字匹配码。连接一次后立即失效，双方以后直接用各自账号登录即可重连。
                    </p>
                    <button
                      type="button"
                      onClick={handleGenerateMatch}
                      disabled={submitting}
                      className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 active:scale-95"
                    >
                      {submitting ? '正在生成...' : (activeMatchCode ? '匹配码已过期，重新生成' : '生成 2 分钟临时匹配码')}
                      <RefreshCw className={`w-3.5 h-3.5 ${submitting ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                )}

                {pairCode && (
                  <Link
                    href="/lobby"
                    className="block text-center text-[11px] font-medium text-[#545E79] hover:underline"
                  >
                    暂不等待，先进入空间大厅看看 →
                  </Link>
                )}
              </div>
            ) : (
              <form onSubmit={handleJoinMatch} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">对方生成的 6 位临时匹配码</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    placeholder="000000"
                    value={inputMatchCode}
                    onChange={(e) => setInputMatchCode(e.target.value.replace(/\D/g, ''))}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-center font-mono text-2xl tracking-[0.25em] bg-[#F7FAFE] text-[#2C3345] font-bold"
                  />
                  <p className="text-[10px] text-[#64708F] mt-1">匹配码有效期为 2 分钟，且连续输错 5 次将临时冷却 2 分钟。</p>
                </div>
                <button
                  type="submit"
                  disabled={submitting || inputMatchCode.length !== 6}
                  className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 active:scale-95"
                >
                  {submitting ? '正在验证连接...' : '连接并进入空间'}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            )}

            <div className="pt-3 border-t border-[#CAD4EE]/60">
              <button
                type="button"
                onClick={() => setShowLegacy((v) => !v)}
                className="w-full flex items-center justify-between text-[11px] font-medium text-[#64708F] hover:text-[#2C3345] py-1"
              >
                <span className="flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" />
                  绑定已有旧房间（保留历史聊天与资产）
                </span>
                {showLegacy ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {showLegacy && (
                <form onSubmit={handleClaimLegacy} className="mt-3 space-y-3 p-3.5 rounded-xl bg-[#F7FAFE] border border-[#BDC6E3]/80">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-medium text-[#2C3345] mb-1">原 4 位房间码</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        placeholder="0000"
                        value={legacyCode}
                        onChange={(e) => setLegacyCode(e.target.value.replace(/\D/g, ''))}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[#BDC6E3] text-xs font-mono bg-white text-[#2C3345]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-[#2C3345] mb-1">原 PIN 密钥</label>
                      <input
                        type="text"
                        placeholder="原 PIN"
                        value={legacyPin}
                        onChange={(e) => setLegacyPin(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[#BDC6E3] text-xs font-mono bg-white text-[#2C3345]"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setLegacyRole('guest')}
                      className={`py-1.5 rounded-lg border text-[11px] font-medium ${
                        legacyRole === 'guest'
                          ? 'border-[#545E79] bg-[#EEF3FD] text-[#2C3345] font-bold'
                          : 'border-[#BDC6E3] bg-white text-[#64708F]'
                      }`}
                    >
                      原队员（角色 B）
                    </button>
                    <button
                      type="button"
                      onClick={() => setLegacyRole('host')}
                      className={`py-1.5 rounded-lg border text-[11px] font-medium ${
                        legacyRole === 'host'
                          ? 'border-[#545E79] bg-[#EEF3FD] text-[#2C3345] font-bold'
                          : 'border-[#BDC6E3] bg-white text-[#64708F]'
                      }`}
                    >
                      原房主（角色 A）
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={submitting || legacyCode.length !== 4 || !legacyPin.trim()}
                    className="w-full py-2 rounded-lg bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-[11px] font-semibold"
                  >
                    {submitting ? '正在校验认领...' : '一次性绑定到当前账号'}
                  </button>
                </form>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="mt-8 grid grid-cols-3 gap-2 text-center">
        <div className="p-3 rounded-xl bg-white border border-[#BDC6E3] shadow-xs">
          <HelpCircle className="w-4 h-4 mx-auto text-[#545E79] mb-1" />
          <p className="text-xs font-bold text-[#2C3345]">GuessWhat</p>
          <p className="text-[10px] text-[#64708F] mt-0.5">20问对决</p>
        </div>
        <div className="p-3 rounded-xl bg-white border border-[#BDC6E3] shadow-xs">
          <Palette className="w-4 h-4 mx-auto text-[#64708F] mb-1" />
          <p className="text-xs font-bold text-[#2C3345]">你画我猜</p>
          <p className="text-[10px] text-[#64708F] mt-0.5">平板触控画板</p>
        </div>
        <div className="p-3 rounded-xl bg-white border border-[#BDC6E3] shadow-xs">
          <Activity className="w-4 h-4 mx-auto text-[#545E79] mb-1" />
          <p className="text-xs font-bold text-[#2C3345]">动态空间</p>
          <p className="text-[10px] text-[#64708F] mt-0.5">资产账本互动</p>
        </div>
      </div>
    </div>
  );
}
