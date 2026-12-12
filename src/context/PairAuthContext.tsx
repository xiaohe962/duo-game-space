'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { CoupleRoom, PlayerRole } from '@/lib/types';
import { supabase, isSupabaseConfigured } from '@/lib/supabase/client';
import { pullRemoteRoomAIConfig, AIConfig } from '@/lib/ai/guessAI';

type BroadcastHandler = (payload: any) => void;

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
  reconnectTick: number;
  createRoom: (nickname: string, pin?: string) => Promise<string>;
  joinRoom: (code: string, role: PlayerRole, nickname: string, pin?: string) => Promise<boolean>;
  unbind: () => void;
  updateNickname: (newNickname: string) => Promise<void>;
  refreshRoom: () => Promise<void>;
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
const STATE_SYNC_EVENTS = new Set([
  'DRAW:GAME_STATE',
  'GUESS:STATE_UPDATE',
  'ROOM:NICKNAME_UPDATE',
  'ROOM:AI_CONFIG_SYNC',
]);

const PREDICTABLE_CODES = new Set([
  '5200', '5201', '1314', '0520', '2024', '2025', '2026', '2027',
  '6688', '8866', '1688', '1000', '2000', '3000', '5000', '6000',
  '8000', '9000', '0100', '1008', '2580',
]);

function isPredictable4Digit(code: string): boolean {
  if (PREDICTABLE_CODES.has(code)) return true;
  // 四连号 (0000, 1111...9999)
  if (/^(\d)\1{3}$/.test(code)) return true;
  // 三连号开头或结尾 (1112, 0009...)
  if (/^(\d)\1{2}/.test(code) || /(\d)\1{2}$/.test(code)) return true;
  // 对称规律号 (AABB / ABAB)
  if (/^(\d)\1(\d)\2$/.test(code) || /^(\d)(\d)\1\2$/.test(code)) return true;
  // 连续递增或递减顺子 (0123, 1234, 9876...)
  const d = code.split('').map(Number);
  const diff1 = d[1] - d[0];
  if ((diff1 === 1 || diff1 === -1) && d[2] - d[1] === diff1 && d[3] - d[2] === diff1) {
    return true;
  }
  return false;
}

export function generateSafe4DigitCode(): string {
  for (let i = 0; i < 40; i++) {
    const candidate = Math.floor(Math.random() * 10000)
      .toString()
      .padStart(4, '0');
    if (!isPredictable4Digit(candidate)) {
      return candidate;
    }
  }
  // 极罕见兜底返回非四连号随机码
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
  const [reconnectTick, setReconnectTick] = useState<number>(0);

  // 唯一全局 Realtime 频道与事件总线
  const channelRef = useRef<RealtimeChannel | null>(null);
  const channelSubscribedRef = useRef<boolean>(false);
  const listenersRef = useRef<Map<string, Set<BroadcastHandler>>>(new Map());
  const recentEventsRef = useRef<Map<string, { payload: any; ts: number }>>(new Map());
  const bgReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hiddenAtRef = useRef<number>(0);
  const isDormantRef = useRef<boolean>(false);
  const prevPartnerOnlineRef = useRef<boolean>(false);
  const partnerSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedAtRef = useRef<number>(Date.now());
  const [channelEpoch, setChannelEpoch] = useState<number>(0);

  // 跨设备固定账号哈希
  const userId = pairCode ? `pair_${pairCode}_${role}` : '';
  const partnerUserId = pairCode ? `pair_${pairCode}_${role === 'host' ? 'guest' : 'host'}` : '';
  const isHost = role === 'host';
  const isPaired = Boolean(room && room.status === 'paired' && room.guest_user_id);
  const partnerNickname = isHost ? (room?.guest_nickname || '队友') : (room?.host_nickname || '房主');

  const cacheRoomLocally = useCallback((r: CoupleRoom) => {
    if (typeof window === 'undefined' || !r?.code) return;
    try {
      localStorage.setItem(`${STORAGE_KEY_ROOM_CACHE}_${r.code}`, JSON.stringify(r));
    } catch (_) {}
  }, []);

  // 退出绑定清理
  const unbind = useCallback(() => {
    if (pairCode) {
      localStorage.removeItem(`${STORAGE_KEY_ROOM_CACHE}_${pairCode}`);
    }
    localStorage.removeItem(STORAGE_KEY_CODE);
    localStorage.removeItem(STORAGE_KEY_ROLE);
    localStorage.removeItem(STORAGE_KEY_PIN);
    recentEventsRef.current.clear();
    prevPartnerOnlineRef.current = false;
    setPairCode(null);
    setRoom(null);
    setPartnerOnline(false);
  }, [pairCode]);

  // 查询房间详情并静默更新缓存
  const fetchRoom = useCallback(
    async (
      code: string,
      verifyRole?: PlayerRole,
      verifyPin?: string
    ): Promise<CoupleRoom | null> => {
      if (!isSupabaseConfigured) {
        const mockRoom = buildOptimisticRoom(code, verifyRole || 'host', 'Player 1', verifyPin || '0000');
        setRoom(mockRoom);
        return mockRoom;
      }

      try {
        const { data, error } = await supabase
          .from('couple_rooms')
          .select('*')
          .eq('code', code)
          .maybeSingle();

        // 明确查不到房间（无网络错误且返回 null）时回退登录页
        if (!error && !data) {
          localStorage.removeItem(STORAGE_KEY_CODE);
          localStorage.removeItem(`${STORAGE_KEY_ROOM_CACHE}_${code}`);
          setPairCode(null);
          setRoom(null);
          return null;
        }

        if (error || !data) {
          return null;
        }

        const remoteRoom = data as CoupleRoom;

        // 后台核验 PIN 凭据是否仍有效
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

  // 1. SWR 乐观首屏秒开：存在本地房间码立即释放 loading，后台静默核验房间与 AI 共享配置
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
      setIsLoading(false); // 0ms 秒开渲染

      // 后台静默同步房间与房间共享 AI 配置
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

  // 事件总线：注册/注销广播监听器（若 5 秒状态环形缓存命中则立即同步回放一次，消除切换路由瞬间的漏帧）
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
        if (currentSet.size === 0) {
          listenersRef.current.delete(event);
        }
      }
    };
  }, []);

  // 事件总线：通过唯一全局频道发送广播
  const sendBroadcast = useCallback((event: string, payload: any = {}) => {
    const ch = channelRef.current;
    if (!ch || !channelSubscribedRef.current) return;
    ch.send({
      type: 'broadcast',
      event,
      payload,
    });
  }, []);

  // 2. 全局唯一房间频道：多路复用广播总线 + Realtime Presence 在线感知（彻底淘汰 12s 轮询写库与 postgres_changes）
  useEffect(() => {
    if (!pairCode || !userId || !isSupabaseConfigured) return;

    isDormantRef.current = false;
    channelSubscribedRef.current = false;

    const channel = supabase.channel(`duo_room_${pairCode}`, {
      config: {
        broadcast: { self: false },
        presence: { key: userId },
      },
    });
    channelRef.current = channel;

    // 统一广播分发器
    channel.on('broadcast', { event: '*' }, (msg: any) => {
      const eventName: string | undefined = msg?.event;
      const payload = msg?.payload;
      if (!eventName) return;

      // 内置房间级系统事件处理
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

      // 若属于核心状态类事件，存入 5 秒环形缓存以防业务路由切换瞬间丢帧
      if (STATE_SYNC_EVENTS.has(eventName)) {
        const now = Date.now();
        recentEventsRef.current.set(eventName, { payload, ts: now });
        recentEventsRef.current.forEach((v, k) => {
          if (now - v.ts > RECENT_EVENT_TTL_MS) {
            recentEventsRef.current.delete(k);
          }
        });
      }

      // 派发给各业务页面订阅的回调
      const handlers = listenersRef.current.get(eventName);
      if (handlers && handlers.size > 0) {
        handlers.forEach((cb) => {
          try {
            cb(payload);
          } catch (err) {
            console.error(`Broadcast handler [${eventName}] error:`, err);
          }
        });
      }
    });

    // Realtime Presence 在线状态同步（毫秒级响应，零 DB 写入）
    const evaluatePresence = () => {
      const state = channel.presenceState();
      const presentKeys = Object.keys(state || {});
      const isPartnerHere = presentKeys.some((k) => k === partnerUserId || (k !== userId && k.startsWith(`pair_${pairCode}_`)));
      setPartnerOnline(isPartnerHere);
    };

    channel
      .on('presence', { event: 'sync' }, evaluatePresence)
      .on('presence', { event: 'join' }, evaluatePresence)
      .on('presence', { event: 'leave' }, evaluatePresence)
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          channelSubscribedRef.current = true;
          try {
            await channel.track({
              userId,
              role,
              nickname,
              onlineAt: Date.now(),
            });
          } catch (e) {
            console.warn('Presence track 异常:', e);
          }
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
          channelSubscribedRef.current = false;
        }
      });

    return () => {
      channelSubscribedRef.current = false;
      channelRef.current = null;
      try {
        channel.untrack();
      } catch (_) {}
      supabase.removeChannel(channel);
    };
  }, [pairCode, userId, partnerUserId, role, nickname, channelEpoch, cacheRoomLocally]);

  // 3. 后台挂起超过 30 秒自动释放 WebSocket 连接，切回前台自动重连并同步（防御 iOS/微信冻结定时器唤醒反杀）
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

        if (isDormantRef.current || !channelRef.current || hiddenDuration > BG_RELEASE_DELAY_MS) {
          isDormantRef.current = false;
          setChannelEpoch((prev) => prev + 1);
          setReconnectTick((prev) => prev + 1);
          fetchRoom(pairCode);
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    // 移动端 iOS Safari / 微信 WebView 关闭标签页时立即发送 untrack 加速对方感知离线
    const handlePageHide = () => {
      if (channelRef.current) {
        try {
          channelRef.current.untrack();
        } catch (_) {}
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide);
    }

    return () => {
      if (bgReleaseTimerRef.current) clearTimeout(bgReleaseTimerRef.current);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide);
      }
    };
  }, [pairCode, fetchRoom]);

  // 记录当前房间会话挂载时间，用于区分“初次进房”与“中途重连”
  useEffect(() => {
    mountedAtRef.current = Date.now();
  }, [pairCode]);

  // 3.1 队友上线确定性对账：仅在页面稳定运行 >3 秒后的中途重连时延迟 800ms 触发静默同步，避免双端初进房重复查库
  useEffect(() => {
    const wasOnline = prevPartnerOnlineRef.current;
    prevPartnerOnlineRef.current = partnerOnline;

    if (!wasOnline && partnerOnline && pairCode && Date.now() - mountedAtRef.current > 3000) {
      if (partnerSyncTimerRef.current) clearTimeout(partnerSyncTimerRef.current);
      partnerSyncTimerRef.current = setTimeout(() => {
        setReconnectTick((prev) => prev + 1);
      }, 800);
    }

    return () => {
      if (partnerSyncTimerRef.current) {
        clearTimeout(partnerSyncTimerRef.current);
        partnerSyncTimerRef.current = null;
      }
    };
  }, [partnerOnline, pairCode]);

  // 4. 创建新房间（生成安全非规律 4 位房间码，碰撞自动重试，默认随机非规律 PIN）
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
        // 唯一键冲突则重试生成新房间码，其他错误直接抛出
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

  // 5. 输入 4 位码加入或跨设备认领登录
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

    // 静默拉取房间共享 AI 配置
    pullRemoteRoomAIConfig(cleanCode).then((cfg) => {
      if (cfg && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('duo_ai_config_updated', { detail: cfg }));
      }
    });

    // 若之前房主在线等待中，短延迟广播通知房间状态变更
    if (finalRoom.status === 'paired') {
      setTimeout(() => {
        sendBroadcast('ROOM:PARTNER_JOINED', { room: finalRoom });
      }, 600);
    }

    return true;
  };

  // 6. 更新昵称（同时广播通知队友）
  const updateNickname = async (newNickname: string) => {
    const clean = newNickname.trim() || '玩家';
    setNickname(clean);
    localStorage.setItem(STORAGE_KEY_NICKNAME, clean);

    if (pairCode) {
      sendBroadcast('ROOM:NICKNAME_UPDATE', { role, nickname: clean });
    }

    if (isSupabaseConfigured && pairCode && room) {
      const field = isHost ? 'host_nickname' : 'guest_nickname';
      await supabase.from('couple_rooms').update({ [field]: clean }).eq('code', pairCode);
    }
  };

  // 7. 刷新房间数据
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
        reconnectTick,
        createRoom,
        joinRoom,
        unbind,
        updateNickname,
        refreshRoom,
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
