'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { CoupleRoom, PlayerRole } from '@/lib/types';
import { supabase, isSupabaseConfigured } from '@/lib/supabase/client';
import { pullRemoteRoomAIConfig, AIConfig } from '@/lib/ai/guessAI';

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

interface PairAuthContextType {
  pairCode: string | null;
  userId: string;
  role: PlayerRole;
  nickname: string;
  pin: string;
  room: CoupleRoom | null;
  isHost: boolean;
  isPaired: boolean;
  isLoading: boolean;
  partnerOnline: boolean;
  partnerNickname: string;
  connectionStatus: RealtimeConnectionStatus;
  reconnectTick: number;
  createRoom: (nickname: string, pin?: string) => Promise<string>;
  joinRoom: (code: string, role: PlayerRole, nickname: string, pin?: string) => Promise<boolean>;
  unbind: () => void;
  updateNickname: (newNickname: string) => Promise<void>;
  refreshRoom: () => Promise<void>;
  reconnectNow: () => void;
  sendBroadcast: (event: string, payload?: any) => void;
  onBroadcast: (event: string, handler: BroadcastHandler) => () => void;
}

const PairAuthContext = createContext<PairAuthContextType | null>(null);

const STORAGE_KEY_CODE = 'duo_pair_code';
const STORAGE_KEY_ROLE = 'duo_role';
const STORAGE_KEY_PIN = 'duo_pin';
const STORAGE_KEY_NICKNAME = 'duo_nickname';
const STORAGE_KEY_ROOM_CACHE = 'duo_room_cache';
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
  'ROOM:AI_CONFIG_SYNC',
]);

const EPHEMERAL_EVENTS = new Set(['DRAW:STROKE']);

const PREDICTABLE_CODES = new Set([
  '5200', '5201', '1314', '0520', '2024', '2025', '2026', '2027',
  '6688', '8866', '1688', '1000', '2000', '3000', '5000', '6000',
  '8000', '9000', '0100', '1008', '2580',
]);

function isPredictable4Digit(code: string): boolean {
  if (PREDICTABLE_CODES.has(code)) return true;
  if (/^(\d)\1{3}$/.test(code)) return true;
  if (/^(\d)\1{2}/.test(code) || /(\d)\1{2}$/.test(code)) return true;
  if (/^(\d)\1(\d)\2$/.test(code) || /^(\d)(\d)\1\2$/.test(code)) return true;
  const d = code.split('').map(Number);
  const diff1 = d[1] - d[0];
  if ((diff1 === 1 || diff1 === -1) && d[2] - d[1] === diff1 && d[3] - d[2] === diff1) {
    return true;
  }
  return false;
}

export function generateSafe4DigitCode(): string {
  for (let i = 0; i < 40; i++) {
    const candidate = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
    if (!isPredictable4Digit(candidate)) return candidate;
  }
  return Math.floor(1000 + Math.random() * 9000).toString();
}

function buildOptimisticRoom(code: string, role: PlayerRole, nick: string, pin: string): CoupleRoom {
  if (typeof window !== 'undefined') {
    try {
      const cached = localStorage.getItem(`${STORAGE_KEY_ROOM_CACHE}_${code}`);
      if (cached) {
        const parsed = JSON.parse(cached) as CoupleRoom;
        if (parsed && parsed.code === code) return parsed;
      }
    } catch (_) {}
  }
  const nowIso = new Date().toISOString();
  return {
    id: `optimistic-${code}`,
    code,
    status: 'paired',
    host_user_id: `pair_${code}_host`,
    host_nickname: role === 'host' ? nick : '房主',
    host_pin: role === 'host' ? pin : undefined,
    guest_user_id: `pair_${code}_guest`,
    guest_nickname: role === 'guest' ? nick : '队友',
    guest_pin: role === 'guest' ? pin : undefined,
    host_last_active: nowIso,
    guest_last_active: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export function PairAuthProvider({ children }: { children: React.ReactNode }) {
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [role, setRole] = useState<PlayerRole>('host');
  const [pin, setPin] = useState<string>(() => generateSafe4DigitCode());
  const [nickname, setNickname] = useState<string>('Player 1');
  const [room, setRoom] = useState<CoupleRoom | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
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

  // 易变状态镜像 Ref，避免频道 Effect 因昵称修改等无关变动无谓重建 WebSocket
  const pairCodeRef = useRef<string | null>(pairCode);
  const roleRef = useRef<PlayerRole>(role);
  const nicknameRef = useRef<string>(nickname);
  pairCodeRef.current = pairCode;
  roleRef.current = role;
  nicknameRef.current = nickname;

  const userId = pairCode ? `pair_${pairCode}_${role}` : '';
  const partnerUserId = pairCode ? `pair_${pairCode}_${role === 'host' ? 'guest' : 'host'}` : '';
  const userIdRef = useRef<string>(userId);
  userIdRef.current = userId;
  const isHost = role === 'host';
  const isPaired = Boolean(room && room.status === 'paired' && room.guest_user_id);
  const partnerNickname = isHost ? (room?.guest_nickname || '队友') : (room?.host_nickname || '房主');

  const cacheRoomLocally = useCallback((r: CoupleRoom) => {
    if (typeof window === 'undefined' || !r?.code) return;
    try {
      localStorage.setItem(`${STORAGE_KEY_ROOM_CACHE}_${r.code}`, JSON.stringify(r));
    } catch (_) {}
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

  const unbind = useCallback(() => {
    if (pairCode) {
      localStorage.removeItem(`${STORAGE_KEY_ROOM_CACHE}_${pairCode}`);
    }
    localStorage.removeItem(STORAGE_KEY_CODE);
    localStorage.removeItem(STORAGE_KEY_ROLE);
    localStorage.removeItem(STORAGE_KEY_PIN);
    channelSubscribedRef.current = false;
    channelRef.current = null;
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
    setPairCode(null);
    setRoom(null);
    setPartnerOnline(false);
    setConnectionStatus(isSupabaseConfigured ? 'connecting' : 'unconfigured');
  }, [pairCode]);

  const fetchRoom = useCallback(
    async (code: string, verifyRole?: PlayerRole, verifyPin?: string): Promise<CoupleRoom | null> => {
      if (!isSupabaseConfigured) {
        const mockRoom = buildOptimisticRoom(
          code,
          verifyRole || roleRef.current,
          nicknameRef.current || 'Player 1',
          verifyPin || '0000'
        );
        setRoom(mockRoom);
        return mockRoom;
      }
      try {
        const { data, error } = await supabase
          .from('couple_rooms')
          .select('*')
          .eq('code', code)
          .maybeSingle();
        if (!error && !data) {
          localStorage.removeItem(STORAGE_KEY_CODE);
          localStorage.removeItem(`${STORAGE_KEY_ROOM_CACHE}_${code}`);
          setPairCode(null);
          setRoom(null);
          return null;
        }
        if (error || !data) return null;
        const remoteRoom = data as CoupleRoom;
        if (verifyRole && verifyPin) {
          const expectedPin = verifyRole === 'host' ? remoteRoom.host_pin : remoteRoom.guest_pin;
          if (expectedPin && expectedPin !== verifyPin) {
            localStorage.removeItem(STORAGE_KEY_CODE);
            localStorage.removeItem(STORAGE_KEY_PIN);
            localStorage.removeItem(`${STORAGE_KEY_ROOM_CACHE}_${code}`);
            setPairCode(null);
            setRoom(null);
            return null;
          }
        }
        setRoom(remoteRoom);
        cacheRoomLocally(remoteRoom);
        return remoteRoom;
      } catch (e) {
        console.warn('后台校验房间异常（保留乐观缓存）:', e);
        return null;
      }
    },
    [cacheRoomLocally]
  );

  useEffect(() => {
    const savedCode = localStorage.getItem(STORAGE_KEY_CODE);
    const savedRole = (localStorage.getItem(STORAGE_KEY_ROLE) as PlayerRole) || 'host';
    const savedPin = localStorage.getItem(STORAGE_KEY_PIN) || '0000';
    const savedNickname =
      localStorage.getItem(STORAGE_KEY_NICKNAME) || (savedRole === 'host' ? 'Player 1' : 'Player 2');
    setRole(savedRole);
    setPin(savedPin);
    setNickname(savedNickname);
    if (savedCode && /^\d{4}$/.test(savedCode)) {
      setPairCode(savedCode);
      setRoom(buildOptimisticRoom(savedCode, savedRole, savedNickname, savedPin));
      setIsLoading(false);
      fetchRoom(savedCode, savedRole, savedPin);
      pullRemoteRoomAIConfig(savedCode).then((cfg) => {
        if (cfg && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('duo_ai_config_updated', { detail: cfg }));
        }
      });
    } else {
      setIsLoading(false);
    }
  }, [fetchRoom]);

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
    fetchRoom(pairCodeRef.current);
  }, [fetchRoom]);

  // 2. 全局唯一房间频道：广播总线 + Presence 在线感知 + 轻量 postgres_changes 状态兜底
  useEffect(() => {
    if (!isSupabaseConfigured) {
      setConnectionStatus('unconfigured');
      return;
    }
    if (!pairCode || !userId) return;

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
        const nextRoom = payload.room as CoupleRoom;
        setRoom(nextRoom);
        cacheRoomLocally(nextRoom);
      } else if (eventName === 'ROOM:NICKNAME_UPDATE' && payload?.nickname) {
        setRoom((prev) => {
          if (!prev) return prev;
          const field = payload.role === 'host' ? 'host_nickname' : 'guest_nickname';
          const next = { ...prev, [field]: payload.nickname };
          cacheRoomLocally(next);
          return next;
        });
      } else if (eventName === 'ROOM:AI_CONFIG_SYNC' && payload?.config) {
        const cfg = payload.config as AIConfig;
        if (typeof window !== 'undefined' && cfg?.apiKey) {
          localStorage.setItem(`duo_room_ai_config_${pairCode}`, JSON.stringify(cfg));
          localStorage.setItem('duo_guess_ai_config', JSON.stringify(cfg));
          window.dispatchEvent(new CustomEvent('duo_ai_config_updated', { detail: cfg }));
        }
      } else if (eventName === 'ROOM:AI_CONFIG_CLEAR') {
        if (typeof window !== 'undefined') {
          localStorage.removeItem(`duo_room_ai_config_${pairCode}`);
          localStorage.removeItem('duo_guess_ai_config');
          window.dispatchEvent(new CustomEvent('duo_ai_config_updated', { detail: null }));
        }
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
          const nextRow = change?.new as CoupleRoom | undefined;
          if (nextRow && nextRow.code === pairCode) {
            setRoom(nextRow);
            cacheRoomLocally(nextRow);
          } else if (change?.eventType === 'DELETE') {
            fetchRoom(pairCode);
          }
        }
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
        { event: '*', schema: 'public', table: 'couple_posts', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:MOMENTS_CHANGED', { table: 'couple_posts', change })
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'post_reactions', filter: roomFilter },
        (change: any) => emitLocalEvent('DB:MOMENTS_CHANGED', { table: 'post_reactions', change })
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
        { event: '*', schema: 'public', table: 'user_status', filter: roomFilter },
        (change: any) => {
          const row = (change?.new?.user_id ? change.new : change?.old) as any;
          if (row?.user_id === `room_ai_config_${pairCode}`) {
            pullRemoteRoomAIConfig(pairCode).then((cfg) => {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('duo_ai_config_updated', { detail: cfg }));
              }
            });
            return;
          }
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
            fetchRoom(pairCode);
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
  }, [pairCode, userId, partnerUserId, channelEpoch, cacheRoomLocally, emitLocalEvent, fetchRoom, flushPendingBroadcasts]);

  // 3. 后台挂起超过 30 秒自动释放 WebSocket 连接，切回前台自动重连并同步
  useEffect(() => {
    if (!pairCode || !isSupabaseConfigured || typeof document === 'undefined') return;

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

        if (
          isDormantRef.current ||
          !channelRef.current ||
          !channelSubscribedRef.current ||
          hiddenDuration > BG_RELEASE_DELAY_MS
        ) {
          isDormantRef.current = false;
          setConnectionStatus('reconnecting');
          setChannelEpoch((prev) => prev + 1);
          setReconnectTick((prev) => prev + 1);
          fetchRoom(pairCode);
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
  }, [pairCode, fetchRoom, reconnectNow]);

  useEffect(() => {
    mountedAtRef.current = Date.now();
  }, [pairCode]);

  // 3.1 队友上线确定性对账：仅在页面稳定运行 >3 秒后的中途重连时延迟 800ms 触发静默同步
  useEffect(() => {
    const wasOnline = prevPartnerOnlineRef.current;
    prevPartnerOnlineRef.current = partnerOnline;

    if (!wasOnline && partnerOnline && pairCode && Date.now() - mountedAtRef.current > 3000) {
      if (partnerSyncTimerRef.current) clearTimeout(partnerSyncTimerRef.current);
      partnerSyncTimerRef.current = setTimeout(() => {
        setReconnectTick((prev) => prev + 1);
        fetchRoom(pairCode);
      }, 800);
    }

    return () => {
      if (partnerSyncTimerRef.current) {
        clearTimeout(partnerSyncTimerRef.current);
        partnerSyncTimerRef.current = null;
      }
    };
  }, [partnerOnline, pairCode, fetchRoom]);

  const createRoom = async (hostNick: string, accessPin?: string): Promise<string> => {
    const cleanNick = hostNick.trim() || 'Player 1';
    const cleanPin = accessPin?.trim() || generateSafe4DigitCode();

    let code = generateSafe4DigitCode();
    let createdRoom: CoupleRoom | null = null;

    if (isSupabaseConfigured) {
      for (let attempt = 0; attempt < 3; attempt++) {
        code = generateSafe4DigitCode();
        const fixedHostId = `pair_${code}_host`;
        const { data, error } = await supabase
          .from('couple_rooms')
          .insert({
            code,
            status: 'waiting',
            host_user_id: fixedHostId,
            host_nickname: cleanNick,
            host_pin: cleanPin,
            host_last_active: new Date().toISOString(),
          })
          .select()
          .single();

        if (!error && data) {
          createdRoom = data as CoupleRoom;
          break;
        }
        if (error && error.code !== '23505') {
          throw new Error('创建房间失败: ' + error.message);
        }
      }
      if (!createdRoom) {
        throw new Error('生成可用房间码失败，请重试');
      }
    } else {
      const fixedHostId = `pair_${code}_host`;
      createdRoom = {
        id: 'mock-room-' + code,
        code,
        status: 'waiting',
        host_user_id: fixedHostId,
        host_nickname: cleanNick,
        host_pin: cleanPin,
        guest_user_id: null,
        guest_nickname: null,
        host_last_active: new Date().toISOString(),
        guest_last_active: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    }

    const switchingRoom = pairCodeRef.current !== code || channelPairCodeRef.current !== code;
    pendingBroadcastsRef.current = [];
    if (switchingRoom) {
      recentEventsRef.current.clear();
      channelSubscribedRef.current = false;
      channelRef.current = null;
      channelPairCodeRef.current = null;
      hadChannelSubscribedRef.current = false;
      hadChannelDisconnectRef.current = false;
      retryAttemptsRef.current = 0;
      prevPartnerOnlineRef.current = false;
      if (retryReconnectTimerRef.current) {
        clearTimeout(retryReconnectTimerRef.current);
        retryReconnectTimerRef.current = null;
      }
      if (partnerSyncTimerRef.current) {
        clearTimeout(partnerSyncTimerRef.current);
        partnerSyncTimerRef.current = null;
      }
      setPartnerOnline(false);
    }
    pairCodeRef.current = code;
    setRoom(createdRoom);
    cacheRoomLocally(createdRoom);
    setPairCode(code);
    setRole('host');
    setPin(cleanPin);
    setNickname(cleanNick);
    localStorage.setItem(STORAGE_KEY_CODE, code);
    localStorage.setItem(STORAGE_KEY_ROLE, 'host');
    localStorage.setItem(STORAGE_KEY_PIN, cleanPin);
    localStorage.setItem(STORAGE_KEY_NICKNAME, cleanNick);
    return code;
  };

  const joinRoom = async (
    code: string,
    targetRole: PlayerRole,
    userNick: string,
    accessPin?: string
  ): Promise<boolean> => {
    const cleanCode = code.trim();
    if (!/^\d{4}$/.test(cleanCode)) {
      throw new Error('房间码必须为 4 位数字');
    }

    const cleanNick = userNick.trim() || (targetRole === 'host' ? 'Player 1' : 'Player 2');
    const cleanPin = accessPin?.trim() || generateSafe4DigitCode();
    const targetUserId = `pair_${cleanCode}_${targetRole}`;

    let finalRoom: CoupleRoom;
    if (isSupabaseConfigured) {
      const { data: targetRoom, error: queryError } = await supabase
        .from('couple_rooms')
        .select('*')
        .eq('code', cleanCode)
        .maybeSingle();

      if (queryError || !targetRoom) {
        throw new Error('未找到该 4 位房间码，请确认房主已创建');
      }

      if (targetRole === 'host') {
        if (targetRoom.host_pin && targetRoom.host_pin !== cleanPin) {
          throw new Error('角色 A 的独立登录密钥不正确');
        }
        finalRoom = targetRoom as CoupleRoom;
      } else {
        if (targetRoom.guest_user_id) {
          if (targetRoom.guest_pin && targetRoom.guest_pin !== cleanPin) {
            throw new Error('角色 B 的独立登录密钥不正确');
          }
          finalRoom = targetRoom as CoupleRoom;
        } else {
          const { data: updated, error: updateError } = await supabase
            .from('couple_rooms')
            .update({
              guest_user_id: targetUserId,
              guest_nickname: cleanNick,
              guest_pin: cleanPin,
              status: 'paired',
              guest_last_active: new Date().toISOString(),
            })
            .eq('code', cleanCode)
            .select()
            .single();

          if (updateError) {
            throw new Error('加入房间失败: ' + updateError.message);
          }
          finalRoom = updated as CoupleRoom;
        }
      }
    } else {
      finalRoom = buildOptimisticRoom(cleanCode, targetRole, cleanNick, cleanPin);
    }

    const switchingRoom = pairCodeRef.current !== cleanCode || channelPairCodeRef.current !== cleanCode;
    pendingBroadcastsRef.current = [];
    if (switchingRoom) {
      recentEventsRef.current.clear();
      channelSubscribedRef.current = false;
      channelRef.current = null;
      channelPairCodeRef.current = null;
      hadChannelSubscribedRef.current = false;
      hadChannelDisconnectRef.current = false;
      retryAttemptsRef.current = 0;
      prevPartnerOnlineRef.current = false;
      if (retryReconnectTimerRef.current) {
        clearTimeout(retryReconnectTimerRef.current);
        retryReconnectTimerRef.current = null;
      }
      if (partnerSyncTimerRef.current) {
        clearTimeout(partnerSyncTimerRef.current);
        partnerSyncTimerRef.current = null;
      }
      setPartnerOnline(false);
    }
    pairCodeRef.current = cleanCode;
    setRoom(finalRoom);
    cacheRoomLocally(finalRoom);
    setPairCode(cleanCode);
    setRole(targetRole);
    setPin(cleanPin);
    setNickname(cleanNick);
    localStorage.setItem(STORAGE_KEY_CODE, cleanCode);
    localStorage.setItem(STORAGE_KEY_ROLE, targetRole);
    localStorage.setItem(STORAGE_KEY_PIN, cleanPin);
    localStorage.setItem(STORAGE_KEY_NICKNAME, cleanNick);

    pullRemoteRoomAIConfig(cleanCode).then((cfg) => {
      if (cfg && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('duo_ai_config_updated', { detail: cfg }));
      }
    });

    // 直接进入待发队列，在频道 SUBSCRIBED 后自动 flush，彻底避免固定延迟丢包
    if (finalRoom.status === 'paired' && isSupabaseConfigured) {
      sendBroadcast('ROOM:PARTNER_JOINED', { room: finalRoom });
    }

    return true;
  };

  const updateNickname = async (newNickname: string) => {
    const clean = newNickname.trim() || '玩家';
    setNickname(clean);
    nicknameRef.current = clean;
    localStorage.setItem(STORAGE_KEY_NICKNAME, clean);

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

    if (isSupabaseConfigured && pairCode) {
      const field = (roleRef.current || role) === 'host' ? 'host_nickname' : 'guest_nickname';
      const { error } = await supabase
        .from('couple_rooms')
        .update({ [field]: clean })
        .eq('code', pairCode);
      if (error) console.warn('更新昵称持久化失败:', error.message);
    }
  };

  const refreshRoom = async () => {
    if (pairCode) {
      await fetchRoom(pairCode);
    }
  };

  return (
    <PairAuthContext.Provider
      value={{
        pairCode,
        userId,
        role,
        nickname,
        pin,
        room,
        isHost,
        isPaired,
        isLoading,
        partnerOnline,
        partnerNickname,
        connectionStatus,
        reconnectTick,
        createRoom,
        joinRoom,
        unbind,
        updateNickname,
        refreshRoom,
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
