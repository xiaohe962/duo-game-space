'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { PairCats } from '@/components/PairCats';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import {
  ArrowRight,
  Copy,
  Check,
  RefreshCw,
  Clock,
  LogOut,
  Link2,
  Unlink,
  Eye,
  EyeOff,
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
    sessionError,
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
    refreshSessionRoom,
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
    const expires = Date.parse(activeMatchCode.expires_at);
    setNowMs(Date.now());
    if (!Number.isFinite(expires) || expires <= Date.now() + serverClockOffsetMs) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
      if (Date.now() + serverClockOffsetMs >= expires) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [activeMatchCode, serverClockOffsetMs]);

  const remainingSec = useMemo(() => {
    if (!activeMatchCode) return 0;
    const exp = Date.parse(activeMatchCode.expires_at);
    if (!Number.isFinite(exp)) return 0;
    return Math.max(0, Math.ceil((exp - (nowMs + serverClockOffsetMs)) / 1000));
  }, [activeMatchCode, nowMs, serverClockOffsetMs]);

  const hasActiveMatch = Boolean(activeMatchCode && remainingSec > 0);

  useEffect(() => {
    if (!isAuthenticated) return;
    setPassword('');
    setConfirmPassword('');
    setShowPwd(false);
  }, [isAuthenticated]);

  const displayNickname =
    account?.nickname ||
    (nickname && nickname !== '玩家' ? nickname : '') ||
    account?.username ||
    '未命名玩家';

  if (isLoading || (isAuthenticated && isPaired)) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-slate-300 border-t-blue-600 animate-spin" />
        <p className="text-xs text-slate-500 ">加载中...</p>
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
      setNotice('匹配码已生成');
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

  const handleLeaveRoom = async () => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await leaveRoom();
      setCopiedMatch(false);
      setNotice('已退出房间。原来的两人重新配对可恢复历史，换人会进入独立房间。');
    } catch (err: any) {
      setError(err?.message || '退出房间失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await signOutAccount();
      setInputMatchCode('');
      setPassword('');
      setConfirmPassword('');
      setShowPwd(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '退出失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="entry-page w-full max-w-[420px] mx-auto px-5 py-8 sm:py-12 flex flex-col justify-center flex-1">
      <div className="text-center">
        <PairCats className="block w-[108px] h-[108px] sm:w-[120px] sm:h-[120px] mx-auto mb-3.5" />
        <h1 className="duo-wordmark text-[29px] tracking-tight">喵喵空间</h1>
        <p className="mt-1 text-sm text-[#66736e]">{isAuthenticated ? '和对方配对' : '两个人的小空间'}</p>
      </div>
      <div className="entry-panel rounded-[22px] bg-white px-6 py-7 sm:px-8 sm:py-8">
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
        {isAuthenticated && sessionError && (
          <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 leading-relaxed space-y-2">
            <div>{sessionError}</div>
            <button
              type="button"
              onClick={() => {
                void refreshSessionRoom();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold"
            >
              <RefreshCw className="w-3 h-3" />
              重试同步会话
            </button>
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
                登录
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
                注册
              </button>
            </div>

            {authTab === 'login' ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium mb-1.5">账号</label>
                  <input aria-label="账号"
                    type="text"
                    autoComplete="username"
                    placeholder="输入账号"
                    value={username}
                    onChange={(e) => setUsername(e.target.value.trim())}
                    maxLength={24}
                    className="w-full min-w-0 px-3.5 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-base sm:text-sm bg-[#F7FAFE] text-[#2C3345] "
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">密码</label>
                  <div className="relative">
                    <input aria-label="密码"
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder="输入密码"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full min-w-0 pl-3.5 pr-10 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-base sm:text-sm bg-[#F7FAFE] text-[#2C3345]"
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
                  className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs  transition-all flex items-center justify-center gap-1.5 active:scale-[.99]"
                >
                  {submitting ? '登录中...' : '登录'}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <form onSubmit={handleRegister} className="space-y-3.5">
                <div>
                  <label className="block text-sm font-medium mb-1.5">账号</label>
                  <input aria-label="账号"
                    type="text"
                    autoComplete="username"
                    placeholder="xiaoyi_01"
                    value={username}
                    onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, ''))}
                    maxLength={24}
                    className="w-full min-w-0 px-3.5 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-base sm:text-sm bg-[#F7FAFE] text-[#2C3345] "
                  />
                  <p className="text-[10px] text-[#64708F] mt-1">3~24 位字母、数字或下划线</p>
                </div>

                <div>
                  <label className="block text-sm font-medium mb-1.5">昵称</label>
                  <input aria-label="昵称"
                    type="text"
                    placeholder="支持中文"
                    value={regNickname}
                    onChange={(e) => setRegNickname(e.target.value)}
                    maxLength={24}
                    className="w-full min-w-0 px-3.5 py-2 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-base sm:text-sm bg-[#F7FAFE] text-[#2C3345]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#2C3345] mb-1.5">密码</label>
                  <div className="relative">
                    <input aria-label="密码"
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="至少 6 位"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full min-w-0 pl-3.5 pr-10 py-2 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-base sm:text-sm bg-[#F7FAFE] text-[#2C3345]"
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
                  <label className="block text-sm font-medium mb-1.5">确认密码</label>
                  <input aria-label="确认密码"
                    type={showPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="再次输入密码"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full min-w-0 px-3.5 py-2 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-base sm:text-sm bg-[#F7FAFE] text-[#2C3345]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs  transition-all flex items-center justify-center gap-1.5 active:scale-[.99]"
                >
                  {submitting ? '注册中...' : '注册'}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#EEF3FD] border border-[#BDC6E3]/70">
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#2C3345] truncate">{displayNickname}</p>
                {account?.username && (
                  <p className="text-[11px]  text-[#64708F] truncate">@{account.username}</p>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {pairCode && (
                  <button
                    type="button"
                    onClick={handleLeaveRoom}
                    disabled={submitting}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 text-[11px] font-medium text-amber-800"
                  >
                    <Unlink className="w-3 h-3" />
                    退出房间
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSignOut}
                  disabled={submitting}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#BDC6E3] bg-white hover:bg-slate-50 text-[11px] font-medium text-[#545E79]"
                >
                  <LogOut className="w-3 h-3" />
                  退出账号
                </button>
              </div>
            </div>

            {pairCode && !isPaired && (
              <div className={`p-2.5 rounded-xl border text-[11px] leading-relaxed ${room?.status === 'closed' ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-[#F7FAFE] border-[#CAD4EE] text-[#545E79]'}`}>
                {room?.status === 'closed'
                  ? '上一房间已结束，可直接重新匹配或退出房间。'
                  : `等待配对中（#${pairCode}）`}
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
                    <p className="text-[11px] font-medium text-[#64708F]">单次有效</p>
                    <div className="text-2xl sm:text-3xl font-black  tracking-[0.2em] sm:tracking-[0.28em] text-[#2C3345] select-all pl-[0.2em] sm:pl-[0.28em]">
                      {activeMatchCode.code}
                    </div>
                    <div className="flex items-center justify-center gap-1.5 text-xs  text-amber-700 bg-amber-50 border border-amber-200 rounded-lg py-1 px-2.5 w-fit mx-auto">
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
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${submitting ? 'animate-spin' : ''}`} />
                        换新码
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-xs text-[#64708F] leading-relaxed">
                      6 位一次性匹配码，2 分钟有效。
                    </p>
                    <button
                      type="button"
                      onClick={handleGenerateMatch}
                      disabled={submitting}
                      className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs  transition-all flex items-center justify-center gap-1.5 active:scale-[.99]"
                    >
                      {submitting ? '生成中...' : (activeMatchCode ? '重新生成' : '生成匹配码')}
                      <RefreshCw className={`w-3.5 h-3.5 ${submitting ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                )}

                {pairCode && (
                  <Link
                    href="/lobby"
                    className="block text-center text-[11px] font-medium text-[#545E79] hover:underline"
                  >
                    先自己逛逛 →
                  </Link>
                )}
              </div>
            ) : (
              <form onSubmit={handleJoinMatch} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium mb-1.5">6 位匹配码</label>
                  <input aria-label="6 位匹配码"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    placeholder="000000"
                    value={inputMatchCode}
                    onChange={(e) => setInputMatchCode(e.target.value.replace(/\D/g, ''))}
                    className="w-full min-w-0 px-3 py-2.5 rounded-xl border border-[#BDC6E3] focus:outline-none focus:ring-2 focus:ring-[#545E79] text-center  text-xl sm:text-2xl tracking-[0.18em] sm:tracking-[0.25em] bg-[#F7FAFE] text-[#2C3345] font-bold"
                  />
                  <p className="text-[10px] text-[#64708F] mt-1">匹配码 2 分钟内有效，输错 5 次需等 2 分钟</p>
                </div>
                <button
                  type="submit"
                  disabled={submitting || inputMatchCode.length !== 6}
                  className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white font-semibold text-xs  transition-all flex items-center justify-center gap-1.5 active:scale-[.99]"
                >
                  {submitting ? '连接中...' : '连接'}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            )}

          </div>
        )}
      </div>

    </div>
  );
}
