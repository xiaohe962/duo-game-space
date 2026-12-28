'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import type { RealtimeChannel, User } from '@supabase/supabase-js';
import { ActiveMatchCode, CoupleRoom, PlayerRole, UserProfile } from '@/lib/types';
import {
  supabase,
  isSupabaseConfigured,
  USERNAME_REGEX,
  normalizeUsername,
  usernameToAuthEmail,
} from '@/lib/supabase/client';
import {
  pullRemoteRoomAIConfig,
  applyRemoteRoomAIConfigRow,
  clearLocalRoomAIConfig,
  clearGeminiModelCaches,
} from '@/lib/ai/guessAI';

type BroadcastHandler = (payload: any) => void;

export type RealtimeConnectionStatus =
  | 'unconfigured'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

interface PendingBroadcastItem {
  event: string;
  payload: any;
  queuedAt: number;
}

interface SessionRpcResult {
  ok: boolean;
  error?: string;
  profile?: UserProfile | null;
  room?: CoupleRoom | null;
  role?: PlayerRole | null;
  user_id?: string | null;
  pair_code?: string | null;
  match_code?: string | null;
  expires_at?: string | null;
  active_match_code?: ActiveMatchCode | null;
  already_paired?: boolean;
  left_room_codes?: string[];
  left_role?: PlayerRole | null;
  detach_result?: string | null;
  restored_room?: boolean;
  replaced_room_code?: string | null;
  has_history?: boolean;
  ever_paired?: boolean;
  server_now?: string | null;
}

interface PairAuthContextType {
  account: UserProfile | null;
  isAuthenticated: boolean;
  isPartnerAccountBound: boolean;
  activeMatchCode: ActiveMatchCode | null;
  serverClockOffsetMs: number;
  pairCode: string | null;
  userId: string;
  role: PlayerRole;
  nickname: string;
  room: CoupleRoom | null;
  isHost: boolean;
  isPaired: boolean;
  isLoading: boolean;
  sessionError: string | null;
  partnerOnline: boolean;
  partnerNickname: string;
  connectionStatus: RealtimeConnectionStatus;
  reconnectTick: number;
  signUpWithAccount: (username: string, password: string, nickname: string) => Promise<void>;
  signInWithAccount: (username: string, password: string) => Promise<void>;
  signOutAccount: () => Promise<void>;
  generateMatchCode: () => Promise<ActiveMatchCode>;
  joinByMatchCode: (code: string) => Promise<string>;
  leaveRoom: () => Promise<void>;
  unbind: () => void;
  updateNickname: (newNickname: string) => Promise<void>;
  refreshRoom: () => Promise<void>;
  refreshSessionRoom: () => Promise<void>;
  reconnectNow: () => void;
  sendBroadcast: (event: string, payload?: any) => void;
  onBroadcast: (event: string, handler: BroadcastHandler) => () => void;
}

const PairAuthContext = createContext<PairAuthContextType | null>(null);

const STORAGE_KEY_CODE = 'duo_pair_code';
const STORAGE_KEY_ROLE = 'duo_role';
const STORAGE_KEY_NICKNAME = 'duo_nickname';
const STORAGE_KEY_ROOM_CACHE = 'duo_room_cache';
const STORAGE_KEY_MOCK_ACCOUNT = 'duo_mock_account';
const STORAGE_KEY_MOCK_ROOM = 'duo_mock_room';
const STORAGE_KEY_MOCK_MATCH = 'duo_mock_match_code';

const BG_RELEASE_DELAY_MS = 30000;
const RECENT_EVENT_TTL_MS = 5000;
const PENDING_BROADCAST_TTL_MS = 15000;
const MAX_PENDING_BROADCASTS = 50;
const RETRY_RECONNECT_DELAY_MS = 5000;

const STATE_SYNC_EVENTS = new Set([
  'DRAW:GAME_STATE',
  'GUESS:STATE_UPDATE',
  'ROOM:PARTNER_JOINED',
  'ROOM:NICKNAME_UPDATE',
]);

const EPHEMERAL_EVENTS = new Set(['DRAW:STROKE']);

function sanitizeRoomRow(row: CoupleRoom | null | undefined): CoupleRoom | null {
  if (!row) return null;
  const copy = { ...(row as CoupleRoom & { host_pin?: string; guest_pin?: string }) };
  delete copy.host_pin;
  delete copy.guest_pin;
  return copy;
}

function extractProfileFromAuthUser(user: User | null | undefined): UserProfile | null {
  if (!user?.id) return null;
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const metaUsername = typeof meta.username === 'string' ? meta.username : '';
  const emailPrefix =
    typeof user.email === 'string' && user.email.includes('@')
      ? user.email.split('@')[0]
      : '';
  const candidate = normalizeUsername(metaUsername || emailPrefix);
  const username = USERNAME_REGEX.test(candidate) ? candidate : '';
  const metaNick = typeof meta.nickname === 'string' ? meta.nickname.trim() : '';
  const nick = metaNick || username;
  if (!username && !nick) return null;
  return {
    id: user.id,
    username,
    nickname: nick,
    created_at: user.created_at || new Date().toISOString(),
    updated_at: user.updated_at || new Date().toISOString(),
  };
}

function mapAuthError(rawMessage: string | undefined): string {
  const msg = (rawMessage || '').trim();
  const lower = msg.toLowerCase();
  if (lower.includes('invalid login credentials')) return '账号或密码错误';
  if (lower.includes('user already registered')) return '该账号已被注册，请直接登录或更换账号';
  if (lower.includes('email not confirmed')) {
    return '账号尚未完成验证，请在 Supabase 后台关闭 Confirm email';
  }
  if (lower.includes('password should be at least')) return '密码长度不足，请至少输入 6 位字符';
  if (lower.includes('rate limit') || lower.includes('too many requests')) return '操作过于频繁，请稍后再试';
  if (lower.includes('signup is disabled') || lower.includes('signups not allowed')) return '后台已关闭注册功能';
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed')
  ) {
    return '网络连接异常，请检查网络或代理设置后重试';
  }
  return msg || '认证请求失败，请稍后重试';
}

function clearLocalDuoCaches() {
  if (typeof window === 'undefined') return;
  try {
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith('duo_')) localStorage.removeItem(k);
    });
  } catch (_) {}
}

function clearRoomLocalCaches(roomCodes: string[] = []) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY_CODE);
    localStorage.removeItem(STORAGE_KEY_ROLE);
    localStorage.removeItem(STORAGE_KEY_MOCK_ROOM);
    localStorage.removeItem(STORAGE_KEY_MOCK_MATCH);
    clearGeminiModelCaches();
    for (const code of roomCodes) {
      if (code) {
        localStorage.removeItem(`${STORAGE_KEY_ROOM_CACHE}_${code}`);
        localStorage.removeItem(`duo_room_ai_config_${code}`);
      }
    }
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith(`${STORAGE_KEY_ROOM_CACHE}_`)) {
        localStorage.removeItem(k);
      }
    });
  } catch (_) {}
}

function generateMockDigits(len: number): string {
  const bytes = new Uint8Array(len);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => String(b % 10)).join('');
  }
  let out = '';
  for (let i = 0; i < len; i++) out += String(Math.floor(Math.random() * 10));
  return out;
}

function syncRealtimeAuth(token: string | undefined | null) {
  if (!isSupabaseConfigured || !token) return;
  try {
    supabase.realtime.setAuth(token);
  } catch (_) {}
}

export function PairAuthProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<UserProfile | null>(null);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const [authInitialized, setAuthInitialized] = useState<boolean>(false);

  const [pairCode, setPairCode] = useState<string | null>(null);
  const [role, setRole] = useState<PlayerRole>('host');
  const [nickname, setNickname] = useState<string>('玩家');
  const [room, setRoom] = useState<CoupleRoom | null>(null);
  const [activeMatchCode, setActiveMatchCode] = useState<ActiveMatchCode | null>(null);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState<number>(0);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [partnerOnline, setPartnerOnline] = useState<boolean>(false);
  const [connectionStatus, setConnectionStatus] = useState<RealtimeConnectionStatus>(
    isSupabaseConfigured ? 'connecting' : 'unconfigured'
  );
  const [reconnectTick, setReconnectTick] = useState<number>(0);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const channelPairCodeRef = useRef<string | null>(null);
  const channelSubscribedRef = useRef<boolean>(false);
  const hadChannelSubscribedRef = useRef<boolean>(false);
  const hadChannelDisconnectRef = useRef<boolean>(false);
  const pendingBroadcastsRef = useRef<PendingBroadcastItem[]>([]);
  const retryReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptsRef = useRef<number>(0);
  const listenersRef = useRef<Map<string, Set<BroadcastHandler>>>(new Map());
  const recentEventsRef = useRef<Map<string, { payload: any; ts: number }>>(new Map());
  const bgReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hiddenAtRef = useRef<number>(0);
  const isDormantRef = useRef<boolean>(false);
  const prevPartnerOnlineRef = useRef<boolean>(false);
  const partnerSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedAtRef = useRef<number>(Date.now());
  const [channelEpoch, setChannelEpoch] = useState<number>(0);

  const sessionUserIdRef = useRef<string | null>(null);
  const sessionFetchSeqRef = useRef<number>(0);
  const pairCodeRef = useRef<string | null>(pairCode);
  const roleRef = useRef<PlayerRole>(role);
  const nicknameRef = useRef<string>(nickname);
  const roomRef = useRef<CoupleRoom | null>(room);
  const accountRef = useRef<UserProfile | null>(account);
  pairCodeRef.current = pairCode;
  roleRef.current = role;
  nicknameRef.current = nickname;
  roomRef.current = room;
  accountRef.current = account;

  const isAuthenticated = Boolean(account || sessionUserId);
  const userId = pairCode ? `pair_${pairCode}_${role}` : '';
  const partnerUserId = pairCode ? `pair_${pairCode}_${role === 'host' ? 'guest' : 'host'}` : '';
  const userIdRef = useRef<string>(userId);
  userIdRef.current = userId;
  const isHost = role === 'host';
  const isPartnerAccountBound = Boolean(room && room.host_account_id && room.guest_account_id);
  const isPaired = Boolean(
    room && room.status === 'paired' && (room.guest_account_id || room.guest_user_id)
  );
  const partnerNickname = isHost
    ? (room?.guest_nickname || '队友')
    : (room?.host_nickname || '房主');

  const cacheRoomLocally = useCallback((r: CoupleRoom) => {
    const clean = sanitizeRoomRow(r);
    if (typeof window === 'undefined' || !clean?.code) return;
    try {
      localStorage.setItem(`${STORAGE_KEY_ROOM_CACHE}_${clean.code}`, JSON.stringify(clean));
    } catch (_) {}
  }, []);

  const resetChannelRuntime = useCallback(() => {
    if (channelRef.current) {
      const stale = channelRef.current;
      channelRef.current = null;
      try {
        stale.untrack();
      } catch (_) {}
      supabase.removeChannel(stale);
    }
    channelSubscribedRef.current = false;
    channelPairCodeRef.current = null;
    recentEventsRef.current.clear();
    pendingBroadcastsRef.current = [];
    prevPartnerOnlineRef.current = false;
    hadChannelSubscribedRef.current = false;
    hadChannelDisconnectRef.current = false;
    retryAttemptsRef.current = 0;
    if (retryReconnectTimerRef.current) {
      clearTimeout(retryReconnectTimerRef.current);
      retryReconnectTimerRef.current = null;
    }
    if (partnerSyncTimerRef.current) {
      clearTimeout(partnerSyncTimerRef.current);
      partnerSyncTimerRef.current = null;
    }
    setPartnerOnline(false);
  }, []);

  const emitLocalEvent = useCallback((eventName: string, payload?: any) => {
    const handlers = listenersRef.current.get(eventName);
    if (handlers && handlers.size > 0) {
      handlers.forEach((cb) => {
        try {
          cb(payload);
        } catch (err) {
          console.error(`Local event handler [${eventName}] error:`, err);
        }
      });
    }
  }, []);

  const applyServerClock = useCallback((serverNow?: string | null) => {
    if (!serverNow) return;
    const ts = Date.parse(serverNow);
    if (Number.isFinite(ts)) {
      setServerClockOffsetMs(ts - Date.now());
    }
  }, []);

  const applyRoomSessionState = useCallback(
    (res: SessionRpcResult) => {
      applyServerClock(res.server_now);
      if (res.profile) {
        setAccount(res.profile);
        accountRef.current = res.profile;
        if (res.profile.nickname) {
          setNickname(res.profile.nickname);
          nicknameRef.current = res.profile.nickname;
          try {
            localStorage.setItem(STORAGE_KEY_NICKNAME, res.profile.nickname);
          } catch (_) {}
        }
      }

      const nextRoom = sanitizeRoomRow(res.room);
      const nextCode = nextRoom?.code ?? null;
      const nextRole: PlayerRole = res.role === 'guest' ? 'guest' : 'host';

      const switchingRoom =
        nextCode !== pairCodeRef.current ||
        (nextCode !== null && channelPairCodeRef.current !== null && channelPairCodeRef.current !== nextCode);

      if (switchingRoom) {
        clearGeminiModelCaches();
        resetChannelRuntime();
      }

      pairCodeRef.current = nextCode;
      roomRef.current = nextRoom;
      setPairCode(nextCode);
      setRoom(nextRoom);
      setRole(nextRole);
      roleRef.current = nextRole;

      if (nextRoom && nextCode) {
        cacheRoomLocally(nextRoom);
        try {
          localStorage.setItem(STORAGE_KEY_CODE, nextCode);
          localStorage.setItem(STORAGE_KEY_ROLE, nextRole);
        } catch (_) {}
        const resolvedNick =
          res.profile?.nickname ||
          (nextRole === 'host' ? nextRoom.host_nickname : nextRoom.guest_nickname) ||
          nicknameRef.current ||
          '玩家';
        setNickname(resolvedNick);
        nicknameRef.current = resolvedNick;
        try {
          localStorage.setItem(STORAGE_KEY_NICKNAME, resolvedNick);
        } catch (_) {}

        void pullRemoteRoomAIConfig(nextCode);
      } else {
        try {
          localStorage.removeItem(STORAGE_KEY_CODE);
          localStorage.removeItem(STORAGE_KEY_ROLE);
        } catch (_) {}
      }

      if (res.active_match_code && !nextRoom?.guest_account_id) {
        setActiveMatchCode(res.active_match_code);
      } else if (res.match_code && res.expires_at && !nextRoom?.guest_account_id) {
        setActiveMatchCode({ code: res.match_code, expires_at: res.expires_at });
      } else {
        setActiveMatchCode(null);
      }
    },
    [applyServerClock, cacheRoomLocally, resetChannelRuntime]
  );

  const refreshSessionRoom = useCallback(async () => {
    if (!isSupabaseConfigured) {
      if (typeof window === 'undefined') return;
      try {
        const rawAcc = localStorage.getItem(STORAGE_KEY_MOCK_ACCOUNT);
        const rawRoom = localStorage.getItem(STORAGE_KEY_MOCK_ROOM);
        const rawMatch = localStorage.getItem(STORAGE_KEY_MOCK_MATCH);
        const parsedAcc = rawAcc ? (JSON.parse(rawAcc) as UserProfile) : null;
        const parsedRoom = rawRoom ? (JSON.parse(rawRoom) as CoupleRoom) : null;
        const parsedMatch = rawMatch ? (JSON.parse(rawMatch) as ActiveMatchCode) : null;
        setAccount(parsedAcc);
        if (parsedAcc?.nickname) {
          setNickname(parsedAcc.nickname);
          nicknameRef.current = parsedAcc.nickname;
        }
        setRoom(parsedRoom);
        setPairCode(parsedRoom?.code ?? null);
        pairCodeRef.current = parsedRoom?.code ?? null;
        if (parsedRoom && parsedAcc && parsedRoom.guest_account_id === parsedAcc.id) {
          setRole('guest');
          roleRef.current = 'guest';
        } else {
          setRole('host');
          roleRef.current = 'host';
        }
        setActiveMatchCode(
          parsedMatch && Date.parse(parsedMatch.expires_at) > Date.now() ? parsedMatch : null
        );
      } catch (_) {}
      return;
    }

    const seq = ++sessionFetchSeqRef.current;
    try {
      const { data, error } = await supabase.rpc('get_my_room_session');
      if (seq !== sessionFetchSeqRef.current) return;
      if (error) {
        const msg = (error.message || '').trim();
        const lower = msg.toLowerCase();
        console.warn('同步账号会话与房间状态失败:', msg);
        if (lower.includes('v_active_code') || lower.includes('not assigned yet')) {
          setSessionError(
            '数据库会话函数尚未升级（请先在 Supabase SQL Editor 执行 supabase/migration_v10_fix_session_rejoin_and_remove_legacy.sql）'
          );
        } else if (error.code === 'PGRST202' || lower.includes('schema cache')) {
          setSessionError(
            '数据库会话函数未同步（请先在 Supabase SQL Editor 执行 supabase/migration_v10_fix_session_rejoin_and_remove_legacy.sql）'
          );
        } else {
          setSessionError(`同步账号与房间状态失败：${msg || '请稍后重试'}`);
        }
        return;
      }
      const res = data as SessionRpcResult | null;
      if (res?.ok) {
        setSessionError(null);
        applyRoomSessionState(res);
      } else {
        setSessionError(res?.error || '同步账号与房间状态失败，请重试');
      }
    } catch (err: any) {
      if (seq !== sessionFetchSeqRef.current) return;
      console.warn('拉取会话房间异常:', err);
      setSessionError(err?.message ? `拉取会话异常：${err.message}` : '网络异常，暂无法同步房间状态');
    }
  }, [applyRoomSessionState]);

  // 1. 初始化 Supabase Auth 会话并监听账号切换（避免在 onAuthStateChange 内直接 await RPC 防死锁）
  useEffect(() => {
    if (!isSupabaseConfigured) {
      refreshSessionRoom().finally(() => {
        setAuthInitialized(true);
        setIsLoading(false);
        setConnectionStatus('unconfigured');
      });
      return;
    }

    let cancelled = false;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (cancelled) return;
        syncRealtimeAuth(data?.session?.access_token);
        const user = data?.session?.user ?? null;
        const uid = user?.id ?? null;
        const fallback = extractProfileFromAuthUser(user);
        if (fallback) {
          setAccount((prev) => (prev?.id === uid && prev.username ? prev : fallback));
          if (!accountRef.current || accountRef.current.id !== uid || !accountRef.current.username) {
            accountRef.current = fallback;
          }
          if (fallback.nickname && (!nicknameRef.current || nicknameRef.current === '玩家')) {
            setNickname(fallback.nickname);
            nicknameRef.current = fallback.nickname;
          }
        }
        sessionUserIdRef.current = uid;
        setSessionUserId(uid);
        setAuthInitialized(true);
        if (!uid) {
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (cancelled) return;
        sessionUserIdRef.current = null;
        setSessionUserId(null);
        setAuthInitialized(true);
        setIsLoading(false);
      });

    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      syncRealtimeAuth(session?.access_token);
      const nextUser = session?.user ?? null;
      const nextUid = nextUser?.id ?? null;
      if (event === 'SIGNED_OUT') {
        sessionUserIdRef.current = null;
        setSessionUserId(null);
        return;
      }
      const fallback = extractProfileFromAuthUser(nextUser);
      if (fallback && (!accountRef.current || accountRef.current.id !== nextUid || !accountRef.current.username)) {
        setAccount(fallback);
        accountRef.current = fallback;
        if (fallback.nickname && (!nicknameRef.current || nicknameRef.current === '玩家')) {
          setNickname(fallback.nickname);
          nicknameRef.current = fallback.nickname;
        }
      }
      // 忽略相同账号的 TOKEN_REFRESHED，避免无谓重拉状态导致界面闪烁
      if (nextUid !== sessionUserIdRef.current) {
        sessionUserIdRef.current = nextUid;
        setSessionUserId(nextUid);
      }
    });

    return () => {
      cancelled = true;
      authSub.subscription.unsubscribe();
    };
  }, [refreshSessionRoom]);

  // 1.1 登录账号变化时，自动恢复/清空绑定的房间与资料
  useEffect(() => {
    if (!isSupabaseConfigured || !authInitialized) return;

    if (!sessionUserId) {
      sessionFetchSeqRef.current += 1;
      resetChannelRuntime();
      pairCodeRef.current = null;
      setAccount(null);
      accountRef.current = null;
      setPairCode(null);
      setRoom(null);
      setActiveMatchCode(null);
      setSessionError(null);
      setIsLoading(false);
      setConnectionStatus('connecting');
      return;
    }

    let active = true;
    setIsLoading(true);
    refreshSessionRoom().finally(() => {
      if (active) setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [authInitialized, sessionUserId, refreshSessionRoom, resetChannelRuntime]);

  const signUpWithAccount = async (rawUsername: string, password: string, rawNickname: string) => {
    const cleanUsername = normalizeUsername(rawUsername);
    const cleanNick = rawNickname.trim() || cleanUsername;

    if (!USERNAME_REGEX.test(cleanUsername)) {
      throw new Error('账号需为 3~24 位英文字母、数字或下划线');
    }
    if (password.length < 6) {
      throw new Error('密码长度请至少为 6 位');
    }

    if (!isSupabaseConfigured) {
      const nowIso = new Date().toISOString();
      const mockProfile: UserProfile = {
        id: `mock-user-${cleanUsername}`,
        username: cleanUsername,
        nickname: cleanNick,
        created_at: nowIso,
        updated_at: nowIso,
      };
      localStorage.setItem(STORAGE_KEY_MOCK_ACCOUNT, JSON.stringify(mockProfile));
      localStorage.removeItem(STORAGE_KEY_MOCK_ROOM);
      localStorage.removeItem(STORAGE_KEY_MOCK_MATCH);
      setAccount(mockProfile);
      setSessionUserId(mockProfile.id);
      setNickname(cleanNick);
      nicknameRef.current = cleanNick;
      setRoom(null);
      setPairCode(null);
      pairCodeRef.current = null;
      setActiveMatchCode(null);
      return;
    }

    const { data, error } = await supabase.auth.signUp({
      email: usernameToAuthEmail(cleanUsername),
      password,
      options: {
        data: {
          username: cleanUsername,
          nickname: cleanNick,
        },
      },
    });

    if (error) {
      throw new Error(mapAuthError(error.message));
    }

    // Supabase 开启 Confirm email 时，重复注册会返回 identities=[] 的伪用户
    if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw new Error('该账号已被注册，请直接登录');
    }

    if (!data?.session) {
      throw new Error('账号已创建，但后台尚未关闭邮箱确认（Confirm email），请联系管理员关闭后登录');
    }

    syncRealtimeAuth(data.session.access_token);
    const fallback = extractProfileFromAuthUser(data.session.user);
    if (fallback) {
      setAccount(fallback);
      accountRef.current = fallback;
      if (fallback.nickname) {
        setNickname(fallback.nickname);
        nicknameRef.current = fallback.nickname;
      }
    }
    setSessionError(null);
    setIsLoading(true);
    sessionUserIdRef.current = data.session.user.id;
    setSessionUserId(data.session.user.id);
    try {
      await refreshSessionRoom();
    } finally {
      setIsLoading(false);
    }
  };

  const signInWithAccount = async (rawUsername: string, password: string) => {
    const cleanUsername = normalizeUsername(rawUsername);
    if (!USERNAME_REGEX.test(cleanUsername)) {
      throw new Error('请输入正确的账号（3~24 位字母、数字或下划线）');
    }
    if (!password) {
      throw new Error('请输入密码');
    }

    if (!isSupabaseConfigured) {
      const nowIso = new Date().toISOString();
      const rawExisting = localStorage.getItem(STORAGE_KEY_MOCK_ACCOUNT);
      const parsed = rawExisting ? (JSON.parse(rawExisting) as UserProfile) : null;
      const mockProfile: UserProfile =
        parsed && parsed.username === cleanUsername
          ? parsed
          : {
              id: `mock-user-${cleanUsername}`,
              username: cleanUsername,
              nickname: cleanUsername,
              created_at: nowIso,
              updated_at: nowIso,
            };
      localStorage.setItem(STORAGE_KEY_MOCK_ACCOUNT, JSON.stringify(mockProfile));
      setAccount(mockProfile);
      setSessionUserId(mockProfile.id);
      setNickname(mockProfile.nickname);
      nicknameRef.current = mockProfile.nickname;
      await refreshSessionRoom();
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email: usernameToAuthEmail(cleanUsername),
      password,
    });

    if (error) {
      throw new Error(mapAuthError(error.message));
    }
    if (!data?.session) {
      throw new Error('登录未返回有效会话，请重试');
    }

    syncRealtimeAuth(data.session.access_token);
    const fallback = extractProfileFromAuthUser(data.session.user);
    if (fallback) {
      setAccount(fallback);
      accountRef.current = fallback;
      if (fallback.nickname) {
        setNickname(fallback.nickname);
        nicknameRef.current = fallback.nickname;
      }
    }
    setSessionError(null);
    setIsLoading(true);
    sessionUserIdRef.current = data.session.user.id;
    setSessionUserId(data.session.user.id);
    try {
      await refreshSessionRoom();
    } finally {
      setIsLoading(false);
    }
  };

  const signOutAccount = useCallback(async () => {
    sessionFetchSeqRef.current += 1;
    resetChannelRuntime();

    if (isSupabaseConfigured) {
      try {
        await supabase.auth.signOut();
      } catch (err) {
        console.warn('退出登录异常:', err);
      }
    }

    clearLocalDuoCaches();
    sessionUserIdRef.current = null;
    pairCodeRef.current = null;
    accountRef.current = null;
    roomRef.current = null;
    setSessionUserId(null);
    setAccount(null);
    setPairCode(null);
    setRoom(null);
    setActiveMatchCode(null);
    setRole('host');
    setNickname('玩家');
    setSessionError(null);
    setConnectionStatus(isSupabaseConfigured ? 'connecting' : 'unconfigured');
  }, [resetChannelRuntime]);

  const leaveRoom = useCallback(async () => {
    sessionFetchSeqRef.current += 1;
    const prevCode = pairCodeRef.current;
    const prevRole = roleRef.current;
    const prevChannel = channelRef.current;
    const prevSubscribed = channelSubscribedRef.current;

    if (!isSupabaseConfigured) {
      resetChannelRuntime();
      clearRoomLocalCaches(prevCode ? [prevCode] : []);
      pairCodeRef.current = null;
      roomRef.current = null;
      roleRef.current = 'host';
      setPairCode(null);
      setRoom(null);
      setActiveMatchCode(null);
      setRole('host');
      return;
    }

    // 退房前主动删除本人上传的共享 AI 配置（作为前端双保险，数据库触发器亦会兜底）
    const currentAccountId = accountRef.current?.id;
    if (prevCode && currentAccountId) {
      try {
        const { error: aiDelErr } = await supabase
          .from('room_ai_configs')
          .delete()
          .eq('pair_code', prevCode)
          .eq('owner_account_id', currentAccountId);
        if (
          aiDelErr &&
          aiDelErr.code !== '42P01' &&
          aiDelErr.code !== 'PGRST205'
        ) {
          console.warn('退房前清理本人共享 AI 配置异常:', aiDelErr.message);
        }
      } catch (_) {}
    }

    const { data, error } = await supabase.rpc('leave_current_room');
    if (error) {
      const msg = (error.message || '').toLowerCase();
      if (error.code === 'PGRST202' || msg.includes('leave_current_room') || msg.includes('schema cache')) {
        throw new Error('数据库尚未升级退出房间功能，请先在 Supabase SQL Editor 执行 supabase/migration_v10_fix_session_rejoin_and_remove_legacy.sql');
      }
      throw new Error('退出房间失败: ' + error.message);
    }

    const res = data as SessionRpcResult | null;
    if (!res?.ok) {
      throw new Error(res?.error || '退出房间失败，请重试');
    }

    const leftCodes = Array.isArray(res.left_room_codes) && res.left_room_codes.length > 0
      ? res.left_room_codes
      : (prevCode ? [prevCode] : []);

    if (prevChannel && prevCode) {
      const leavePayload = {
        role: res.left_role || prevRole,
        roomCode: prevCode,
        at: Date.now(),
      };
      try {
        if (typeof prevChannel.httpSend === 'function') {
          await Promise.race([
            prevChannel.httpSend('ROOM:PARTNER_LEFT', leavePayload),
            new Promise((resolve) => setTimeout(resolve, 400)),
          ]);
        } else if (prevSubscribed) {
          await Promise.race([
            prevChannel.send({ type: 'broadcast', event: 'ROOM:PARTNER_LEFT', payload: leavePayload }),
            new Promise((resolve) => setTimeout(resolve, 250)),
          ]);
        }
      } catch (_) {}
    }

    resetChannelRuntime();
    clearRoomLocalCaches(leftCodes);
    applyServerClock(res.server_now);
    if (res.profile) {
      setAccount(res.profile);
      accountRef.current = res.profile;
      if (res.profile.nickname) {
        setNickname(res.profile.nickname);
        nicknameRef.current = res.profile.nickname;
        try {
          localStorage.setItem(STORAGE_KEY_NICKNAME, res.profile.nickname);
        } catch (_) {}
      }
    }
    pairCodeRef.current = null;
    roomRef.current = null;
    roleRef.current = 'host';
    setPairCode(null);
    setRoom(null);
    setActiveMatchCode(null);
    setRole('host');
    setSessionError(null);
    setConnectionStatus('connecting');
  }, [applyServerClock, resetChannelRuntime]);

  const unbind = useCallback(() => {
    void leaveRoom();
  }, [leaveRoom]);

  const generateMatchCode = async (): Promise<ActiveMatchCode> => {
    if (!isSupabaseConfigured) {
      const code = pairCodeRef.current || generateMockDigits(4);
      const matchCode = generateMockDigits(6);
      const expiresAt = new Date(Date.now() + 2 * 60 * 1000).toISOString();
      const nowIso = new Date().toISOString();
      const mockRoom: CoupleRoom = roomRef.current || {
        id: `mock-room-${code}`,
        code,
        status: 'waiting',
        host_user_id: `pair_${code}_host`,
        host_nickname: nicknameRef.current || 'Player 1',
        host_account_id: accountRef.current?.id || 'mock-host',
        guest_user_id: null,
        guest_nickname: null,
        guest_account_id: null,
        host_last_active: nowIso,
        guest_last_active: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      const matchObj: ActiveMatchCode = { code: matchCode, expires_at: expiresAt };
      localStorage.setItem(STORAGE_KEY_MOCK_ROOM, JSON.stringify(mockRoom));
      localStorage.setItem(STORAGE_KEY_MOCK_MATCH, JSON.stringify(matchObj));
      setRoom(mockRoom);
      setPairCode(code);
      pairCodeRef.current = code;
      setRole('host');
      setActiveMatchCode(matchObj);
      setServerClockOffsetMs(0);
      return matchObj;
    }

    const { data, error } = await supabase.rpc('create_room_match_code');
    if (error) {
      throw new Error('生成匹配码失败: ' + error.message);
    }
    const res = data as SessionRpcResult | null;
    if (!res?.ok || !res.match_code || !res.expires_at) {
      throw new Error(res?.error || '生成匹配码失败，请重试');
    }

    applyRoomSessionState(res);
    return { code: res.match_code, expires_at: res.expires_at };
  };

  const joinByMatchCode = async (rawCode: string): Promise<string> => {
    const clean = rawCode.replace(/\D/g, '');
    if (!/^\d{6}$/.test(clean)) {
      throw new Error('请输入 6 位数字临时匹配码');
    }

    if (!isSupabaseConfigured) {
      const code = generateMockDigits(4);
      const nowIso = new Date().toISOString();
      const mockRoom: CoupleRoom = {
        id: `mock-room-${code}`,
        code,
        status: 'paired',
        host_user_id: `pair_${code}_host`,
        host_nickname: 'TA',
        host_account_id: 'mock-host',
        guest_user_id: `pair_${code}_guest`,
        guest_nickname: nicknameRef.current || '我',
        guest_account_id: accountRef.current?.id || 'mock-guest',
        host_last_active: nowIso,
        guest_last_active: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      };
      localStorage.setItem(STORAGE_KEY_MOCK_ROOM, JSON.stringify(mockRoom));
      localStorage.removeItem(STORAGE_KEY_MOCK_MATCH);
      setRoom(mockRoom);
      setPairCode(code);
      pairCodeRef.current = code;
      setRole('guest');
      setActiveMatchCode(null);
      return code;
    }

    const { data, error } = await supabase.rpc('join_room_by_match_code', {
      p_match_code: clean,
    });
    if (error) {
      throw new Error('匹配连接失败: ' + error.message);
    }
    const res = data as SessionRpcResult | null;
    if (!res?.ok || !res.room?.code) {
      throw new Error(res?.error || '匹配码无效或已过期');
    }

    setSessionError(null);
    applyRoomSessionState(res);

    const joinedRoom = sanitizeRoomRow(res.room);
    if (joinedRoom) {
      sendBroadcast('ROOM:PARTNER_JOINED', {
        room: joinedRoom,
        restored: Boolean(res.restored_room),
      });
      // 若重新匹配切回了双方曾进入过的原房间，同步向对方此前监听的临时房间频道发一次通知
      if (res.replaced_room_code && res.replaced_room_code !== joinedRoom.code) {
        const tempCh = supabase.channel(`duo_room_${res.replaced_room_code}`, {
          config: { broadcast: { self: false, ack: false } },
        });
        const notifyPayload = {
          room: joinedRoom,
          restored: true,
          targetRoomCode: joinedRoom.code,
        };
        try {
          if (typeof tempCh.httpSend === 'function') {
            void Promise.race([
              tempCh.httpSend('ROOM:PARTNER_JOINED', notifyPayload),
              new Promise((resolve) => setTimeout(resolve, 600)),
            ]).finally(() => {
              supabase.removeChannel(tempCh);
            });
          } else {
            supabase.removeChannel(tempCh);
          }
        } catch (_) {
          supabase.removeChannel(tempCh);
        }
      }
    }
    return res.room.code;
  };

  const onBroadcast = useCallback((event: string, handler: BroadcastHandler) => {
    let set = listenersRef.current.get(event);
    if (!set) {
      set = new Set();
      listenersRef.current.set(event, set);
    }
    set.add(handler);
    if (STATE_SYNC_EVENTS.has(event)) {
      const cached = recentEventsRef.current.get(event);
      if (cached) {
        if (Date.now() - cached.ts <= RECENT_EVENT_TTL_MS) {
          try {
            handler(cached.payload);
          } catch (err) {
            console.error(`Replay cached broadcast [${event}] error:`, err);
          }
        } else {
          recentEventsRef.current.delete(event);
        }
      }
    }
    return () => {
      const currentSet = listenersRef.current.get(event);
      if (currentSet) {
        currentSet.delete(handler);
        if (currentSet.size === 0) listenersRef.current.delete(event);
      }
    };
  }, []);

  const dispatchOnChannel = useCallback((ch: RealtimeChannel, event: string, payload: any) => {
    const isEphemeral = EPHEMERAL_EVENTS.has(event);
    const sendPromise = ch.send({ type: 'broadcast', event, payload });
    if (!isEphemeral && sendPromise && typeof sendPromise.then === 'function') {
      sendPromise
        .then((status) => {
          if (status !== 'ok' && typeof ch.httpSend === 'function') {
            ch.httpSend(event, payload ?? {}).catch((err) => {
              console.warn(`Broadcast [${event}] httpSend fallback failed:`, err);
            });
          }
        })
        .catch(() => {
          if (typeof ch.httpSend === 'function') {
            ch.httpSend(event, payload ?? {}).catch((err) => {
              console.warn(`Broadcast [${event}] httpSend fallback failed:`, err);
            });
          }
        });
    }
  }, []);

  const enqueuePendingBroadcast = useCallback((event: string, payload: any) => {
    if (EPHEMERAL_EVENTS.has(event)) return;
    const now = Date.now();
    const filtered = pendingBroadcastsRef.current.filter(
      (item) => now - item.queuedAt <= PENDING_BROADCAST_TTL_MS
    );
    filtered.push({ event, payload, queuedAt: now });
    if (filtered.length > MAX_PENDING_BROADCASTS) {
      filtered.splice(0, filtered.length - MAX_PENDING_BROADCASTS);
    }
    pendingBroadcastsRef.current = filtered;
  }, []);

  const flushPendingBroadcasts = useCallback(
    (ch: RealtimeChannel) => {
      if (pendingBroadcastsRef.current.length === 0) return;
      const now = Date.now();
      const items = pendingBroadcastsRef.current.filter(
        (item) => now - item.queuedAt <= PENDING_BROADCAST_TTL_MS
      );
      pendingBroadcastsRef.current = [];
      items.forEach((item) => dispatchOnChannel(ch, item.event, item.payload));
    },
    [dispatchOnChannel]
  );

  const sendBroadcast = useCallback(
    (event: string, payload: any = {}) => {
      if (!isSupabaseConfigured) return;
      const ch = channelRef.current;
      if (
        !ch ||
        !channelSubscribedRef.current ||
        (pairCodeRef.current && channelPairCodeRef.current !== pairCodeRef.current)
      ) {
        enqueuePendingBroadcast(event, payload);
        return;
      }
      dispatchOnChannel(ch, event, payload);
    },
    [dispatchOnChannel, enqueuePendingBroadcast]
  );

  const reconnectNow = useCallback(() => {
    if (!isSupabaseConfigured || !pairCodeRef.current) return;
    retryAttemptsRef.current = 0;
    isDormantRef.current = false;
    if (retryReconnectTimerRef.current) {
      clearTimeout(retryReconnectTimerRef.current);
      retryReconnectTimerRef.current = null;
    }
    setConnectionStatus('reconnecting');
    setChannelEpoch((prev) => prev + 1);
    setReconnectTick((prev) => prev + 1);
    refreshSessionRoom();
  }, [refreshSessionRoom]);

  // 2. 全局唯一房间频道：广播总线 + Presence 在线感知 + postgres_changes 状态兜底
  useEffect(() => {
    if (!isSupabaseConfigured) {
      setConnectionStatus('unconfigured');
      return;
    }
    if (!sessionUserId || !pairCode || !userId) return;

    isDormantRef.current = false;
    channelSubscribedRef.current = false;
    setConnectionStatus(hadChannelSubscribedRef.current ? 'reconnecting' : 'connecting');

    const channel = supabase.channel(`duo_room_${pairCode}`, {
      config: {
        broadcast: { self: false, ack: true },
        presence: { key: userId },
      },
    });
    channelRef.current = channel;
    channelPairCodeRef.current = pairCode;

    channel.on('broadcast', { event: '*' }, (msg: any) => {
      const eventName: string | undefined = msg?.event;
      const payload = msg?.payload;
      if (!eventName) return;

      if (eventName === 'ROOM:PARTNER_JOINED' && payload?.room) {
        if (payload?.restored || (payload?.targetRoomCode && payload.targetRoomCode !== pairCode)) {
          void refreshSessionRoom();
        } else {
          const nextRoom = sanitizeRoomRow(payload.room as CoupleRoom);
          if (nextRoom) {
            setRoom(nextRoom);
            roomRef.current = nextRoom;
            cacheRoomLocally(nextRoom);
            if (nextRoom.guest_account_id) setActiveMatchCode(null);
          }
        }
      } else if (eventName === 'ROOM:NICKNAME_UPDATE' && payload?.nickname) {
        setRoom((prev) => {
          if (!prev) return prev;
          const field = payload.role === 'host' ? 'host_nickname' : 'guest_nickname';
          const next = { ...prev, [field]: payload.nickname };
          cacheRoomLocally(next);
          return next;
        });
      } else if (eventName === 'ROOM:AI_CONFIG_SYNC') {
        // 无密钥信号：忽略任何广播体中的 config 字段，仅重新拉取云端受控表
        void pullRemoteRoomAIConfig(pairCode);
      } else if (eventName === 'ROOM:AI_CONFIG_CLEAR') {
        clearLocalRoomAIConfig(pairCode, true);
      } else if (eventName === 'ROOM:PARTNER_LEFT') {
        void refreshSessionRoom();
      }

      if (STATE_SYNC_EVENTS.has(eventName)) {
        const now = Date.now();
        recentEventsRef.current.set(eventName, { payload, ts: now });
        recentEventsRef.current.forEach((v, k) => {
          if (now - v.ts > RECENT_EVENT_TTL_MS) recentEventsRef.current.delete(k);
        });
      }

      emitLocalEvent(eventName, payload);
    });

    const roomFilter = `pair_code=eq.${pairCode}`;
    channel
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'couple_rooms', filter: `code=eq.${pairCode}` },
        (change: any) => {
          const nextRow = sanitizeRoomRow(change?.new as CoupleRoom | undefined);
          if (nextRow && nextRow.code === pairCode) {
            setRoom(nextRow);
            roomRef.current = nextRow;
            cacheRoomLocally(nextRow);
            if (nextRow.guest_account_id || nextRow.status === 'closed') setActiveMatchCode(null);
            if (nextRow.status === 'closed') {
              void refreshSessionRoom();
            }
          } else if (change?.eventType === 'DELETE') {
            void refreshSessionRoom();
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'draw_sessions', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:DRAW_CHANGED', { table: 'draw_sessions', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'draw_messages', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:DRAW_CHANGED', { table: 'draw_messages', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'guess_sessions', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:GUESS_CHANGED', { table: 'guess_sessions', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'guess_questions', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:GUESS_CHANGED', { table: 'guess_questions', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'guess_records', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:GUESS_CHANGED', { table: 'guess_records', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'couple_posts', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:MOMENTS_CHANGED', { table: 'couple_posts', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'badge_balances', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:MOMENTS_CHANGED', { table: 'badge_balances', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'badge_logs', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:MOMENTS_CHANGED', { table: 'badge_logs', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'post_reactions', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:MOMENTS_CHANGED', { table: 'post_reactions', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'room_ai_configs', filter: roomFilter },
        (change: any) => {
          if (change?.eventType === 'DELETE') {
            if (change?.old?.pair_code === pairCode) {
              clearLocalRoomAIConfig(pairCode, true);
            }
            return;
          }
          if (change?.new?.pair_code === pairCode) {
            applyRemoteRoomAIConfigRow(pairCode, change.new);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_status', filter: roomFilter },
        (change: any) => {
          emitLocalEvent('DB:MOMENTS_CHANGED', { table: 'user_status', change });
        }
      );

    const evaluatePresence = () => {
      const state = channel.presenceState();
      const presentKeys = Object.keys(state || {});
      const isPartnerHere = presentKeys.some(
        (k) => k === partnerUserId || (k !== userId && k.startsWith(`pair_${pairCode}_`))
      );
      setPartnerOnline(isPartnerHere);
    };

    const scheduleChannelRecovery = () => {
      if (isDormantRef.current || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        return;
      }
      if (retryReconnectTimerRef.current) return;
      const delay = Math.min(RETRY_RECONNECT_DELAY_MS * Math.max(1, retryAttemptsRef.current + 1), 15000);
      retryReconnectTimerRef.current = setTimeout(() => {
        retryReconnectTimerRef.current = null;
        if (!channelSubscribedRef.current && !isDormantRef.current && pairCodeRef.current === pairCode) {
          retryAttemptsRef.current += 1;
          setChannelEpoch((prev) => prev + 1);
        }
      }, delay);
    };

    channel
      .on('presence', { event: 'sync' }, evaluatePresence)
      .on('presence', { event: 'join' }, evaluatePresence)
      .on('presence', { event: 'leave' }, evaluatePresence)
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          const wasDisconnected = hadChannelDisconnectRef.current;
          const isSubsequentSubscribe = hadChannelSubscribedRef.current;
          hadChannelSubscribedRef.current = true;
          hadChannelDisconnectRef.current = false;
          retryAttemptsRef.current = 0;
          if (retryReconnectTimerRef.current) {
            clearTimeout(retryReconnectTimerRef.current);
            retryReconnectTimerRef.current = null;
          }
          channelSubscribedRef.current = true;
          setConnectionStatus('connected');

          flushPendingBroadcasts(channel);

          if (isSubsequentSubscribe && wasDisconnected) {
            setReconnectTick((prev) => prev + 1);
            refreshSessionRoom();
          }

          try {
            await channel.track({
              userId,
              role: roleRef.current,
              nickname: nicknameRef.current,
              onlineAt: Date.now(),
            });
          } catch (e) {
            console.warn('Presence track 异常:', e);
          }
        } else if (status === 'TIMED_OUT' || status === 'CHANNEL_ERROR') {
          channelSubscribedRef.current = false;
          hadChannelDisconnectRef.current = true;
          if (!isDormantRef.current) {
            setConnectionStatus(status === 'CHANNEL_ERROR' ? 'error' : 'reconnecting');
            scheduleChannelRecovery();
          }
        } else if (status === 'CLOSED') {
          channelSubscribedRef.current = false;
          hadChannelDisconnectRef.current = true;
          if (!isDormantRef.current) {
            setConnectionStatus('reconnecting');
          }
        }
      });

    return () => {
      channelSubscribedRef.current = false;
      if (channelRef.current === channel) {
        channelRef.current = null;
        channelPairCodeRef.current = null;
      }
      if (retryReconnectTimerRef.current) {
        clearTimeout(retryReconnectTimerRef.current);
        retryReconnectTimerRef.current = null;
      }
      try {
        channel.untrack();
      } catch (_) {}
      supabase.removeChannel(channel);
    };
  }, [sessionUserId, pairCode, userId, partnerUserId, channelEpoch, cacheRoomLocally, emitLocalEvent, refreshSessionRoom, flushPendingBroadcasts]);

  // 3. 后台挂起超过 30 秒释放 WebSocket；回到前台强制对账会话（防止漏接配对事件）
  useEffect(() => {
    if (!sessionUserId || !isSupabaseConfigured || typeof document === 'undefined') return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        if (bgReleaseTimerRef.current) clearTimeout(bgReleaseTimerRef.current);
        bgReleaseTimerRef.current = setTimeout(() => {
          if (document.visibilityState !== 'hidden') return;
          isDormantRef.current = true;
          channelSubscribedRef.current = false;
          hadChannelDisconnectRef.current = true;
          if (channelRef.current) {
            const stale = channelRef.current;
            channelRef.current = null;
            try {
              stale.untrack();
            } catch (_) {}
            supabase.removeChannel(stale);
          }
          setPartnerOnline(false);
        }, BG_RELEASE_DELAY_MS);
      } else if (document.visibilityState === 'visible') {
        if (bgReleaseTimerRef.current) {
          clearTimeout(bgReleaseTimerRef.current);
          bgReleaseTimerRef.current = null;
        }
        const hiddenDuration = hiddenAtRef.current > 0 ? Date.now() - hiddenAtRef.current : 0;
        hiddenAtRef.current = 0;

        const isWaitingUnpaired = Boolean(roomRef.current && !roomRef.current.guest_account_id);
        if (
          isWaitingUnpaired ||
          isDormantRef.current ||
          !channelRef.current ||
          !channelSubscribedRef.current ||
          hiddenDuration > BG_RELEASE_DELAY_MS
        ) {
          if (pairCodeRef.current) {
            isDormantRef.current = false;
            setConnectionStatus('reconnecting');
            setChannelEpoch((prev) => prev + 1);
            setReconnectTick((prev) => prev + 1);
          }
          refreshSessionRoom();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    const handlePageHide = () => {
      if (channelRef.current) {
        try {
          channelRef.current.untrack();
        } catch (_) {}
      }
    };
    const handleOnline = () => {
      if (!channelSubscribedRef.current && pairCodeRef.current) {
        reconnectNow();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide);
      window.addEventListener('online', handleOnline);
    }

    return () => {
      if (bgReleaseTimerRef.current) clearTimeout(bgReleaseTimerRef.current);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide);
        window.removeEventListener('online', handleOnline);
      }
    };
  }, [sessionUserId, refreshSessionRoom, reconnectNow]);

  useEffect(() => {
    mountedAtRef.current = Date.now();
  }, [pairCode]);

  // 3.1 队友上线确定性对账
  useEffect(() => {
    const wasOnline = prevPartnerOnlineRef.current;
    prevPartnerOnlineRef.current = partnerOnline;

    if (!wasOnline && partnerOnline && pairCode && Date.now() - mountedAtRef.current > 3000) {
      if (partnerSyncTimerRef.current) clearTimeout(partnerSyncTimerRef.current);
      partnerSyncTimerRef.current = setTimeout(() => {
        setReconnectTick((prev) => prev + 1);
        refreshSessionRoom();
      }, 800);
    }

    return () => {
      if (partnerSyncTimerRef.current) {
        clearTimeout(partnerSyncTimerRef.current);
        partnerSyncTimerRef.current = null;
      }
    };
  }, [partnerOnline, pairCode, refreshSessionRoom]);

  const updateNickname = async (newNickname: string) => {
    const clean = newNickname.trim().slice(0, 32) || '玩家';
    setNickname(clean);
    nicknameRef.current = clean;
    try {
      localStorage.setItem(STORAGE_KEY_NICKNAME, clean);
    } catch (_) {}

    setAccount((prev) => (prev ? { ...prev, nickname: clean } : prev));
    setRoom((prev) => {
      if (!prev) return prev;
      const field = isHost ? 'host_nickname' : 'guest_nickname';
      const next = { ...prev, [field]: clean };
      cacheRoomLocally(next);
      return next;
    });

    if (pairCode) {
      sendBroadcast('ROOM:NICKNAME_UPDATE', { role, nickname: clean });
    }

    if (channelRef.current && channelSubscribedRef.current && userIdRef.current) {
      try {
        await channelRef.current.track({
          userId: userIdRef.current,
          role: roleRef.current,
          nickname: clean,
          onlineAt: Date.now(),
        });
      } catch (_) {}
    }

    if (!isSupabaseConfigured) {
      if (accountRef.current) {
        const nextAcc = { ...accountRef.current, nickname: clean };
        localStorage.setItem(STORAGE_KEY_MOCK_ACCOUNT, JSON.stringify(nextAcc));
      }
      if (roomRef.current) {
        const field = isHost ? 'host_nickname' : 'guest_nickname';
        const nextRoom = { ...roomRef.current, [field]: clean };
        localStorage.setItem(STORAGE_KEY_MOCK_ROOM, JSON.stringify(nextRoom));
      }
      return;
    }

    const { data, error } = await supabase.rpc('update_my_nickname', {
      p_nickname: clean,
    });
    if (error || (data && !(data as SessionRpcResult).ok)) {
      console.warn('更新昵称持久化失败:', error?.message || (data as SessionRpcResult)?.error);
    }
  };

  const refreshRoom = async () => {
    await refreshSessionRoom();
  };

  return (
    <PairAuthContext.Provider
      value={{
        account,
        isAuthenticated,
        isPartnerAccountBound,
        activeMatchCode,
        serverClockOffsetMs,
        pairCode,
        userId,
        role,
        nickname,
        room,
        isHost,
        isPaired,
        isLoading,
        sessionError,
        partnerOnline,
        partnerNickname,
        connectionStatus,
        reconnectTick,
        signUpWithAccount,
        signInWithAccount,
        signOutAccount,
        generateMatchCode,
        joinByMatchCode,
        leaveRoom,
        unbind,
        updateNickname,
        refreshRoom,
        refreshSessionRoom,
        reconnectNow,
        sendBroadcast,
        onBroadcast,
      }}
    >
      {children}
    </PairAuthContext.Provider>
  );
}

export function usePairAuth() {
  const context = useContext(PairAuthContext);
  if (!context) {
    throw new Error('usePairAuth 必须在 PairAuthProvider 内部使用');
  }
  return context;
}
