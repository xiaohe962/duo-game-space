'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { usePairAuth } from '@/context/PairAuthContext';
import {
  CouplePost,
  BadgeBalance,
  BadgeLog,
  PostReaction,
  UserStatus,
  AssetType,
  BadgeType,
  PostType,
} from '@/lib/types';
import { supabase, isSupabaseConfigured, normalizeSupabasePublicUrl, createUuid, isValidUuid } from '@/lib/supabase/client';
import { soundEffects } from '@/lib/audio/sound';
import confetti from 'canvas-confetti';
import {
  Send,
  Image as ImageIcon,
  Trash2,
  Award,
  MessageSquareReply,
  X,
  Palette,
  Sparkles,
  Smile,
  SmilePlus,
  ChevronDown,
} from 'lucide-react';
import BadgeLedgerModal, {
  ACTIVE_ASSET_TYPES,
  ASSET_CONFIG,
  LedgerTab,
  formatAssetCount,
  isSameUserInRoom,
} from '@/components/moments/BadgeLedgerModal';
import DoodleModal from '@/components/moments/DoodleModal';
import ReactionCapsules, { PRESET_EMOJIS } from '@/components/moments/ReactionCapsules';
import QuickStatusBar from '@/components/moments/QuickStatusBar';
import { SyncReportDetailModal } from '@/components/syncMatch/SyncReportCard';
import type { SyncReportSnapshot } from '@/lib/syncMatch/types';
import { FoldStoryDetailModal } from '@/components/foldStory/OrigamiRevealView';
import { fetchFoldStoryState } from '@/lib/foldStory/storage';
import { FOLD_MODE_META, FOLD_THEME_META, type FoldStoryLine, type FoldStorySession } from '@/lib/foldStory/types';

// 解析支持单图、多图 JSON 数组或分隔符格式
function parseImages(imageUrl: string | null | undefined): string[] {
  if (!imageUrl) return [];
  if (imageUrl.startsWith('[')) {
    try {
      const arr = JSON.parse(imageUrl);
      if (Array.isArray(arr)) return arr;
    } catch (_) {}
  }
  if (imageUrl.includes('||')) {
    return imageUrl.split('||').filter(Boolean);
  }
  return [imageUrl];
}

// 友好时间格式
function formatChatTime(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');

  if (isToday) {
    return `${hours}:${minutes}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${hours}:${minutes}`;
}

// 浏览器端纯原生轻量图片压缩（将超大手机照片/截屏等压缩为 ~30KB 高清图，100% 免疫 Supabase/Realtime 尺寸截断）
function compressImage(source: File | string, maxWidth = 960, quality = 0.75): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > maxWidth || height > maxWidth) {
          if (width > height) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          } else {
            width = Math.round((width * maxWidth) / height);
            height = maxWidth;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL('image/jpeg', quality);
          resolve(compressed);
          return;
        }
      } catch (err) {
        console.warn('Canvas compression error:', err);
      }
      resolve(typeof source === 'string' ? source : '');
    };
    img.onerror = () => {
      resolve(typeof source === 'string' ? source : '');
    };

    if (typeof source === 'string') {
      img.src = source;
    } else {
      const reader = new FileReader();
      reader.onload = (e) => {
        img.src = e.target?.result as string;
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(source);
    }
  });
}

// 快速高效同步将 DataURL 转为 Blob，无需走 fetch 网络层，无 CSP 阻断风险
function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length < 2) return null;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const binary = atob(parts[1]);
    const array = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      array[i] = binary.charCodeAt(i);
    }
    return new Blob([array], { type: mime });
  } catch (err) {
    console.warn('dataUrlToBlob error:', err);
    return null;
  }
}

// 安全持久化最近 30 条动态至 localStorage，过滤 >4KB Base64 与临时 blob: 链接，防主线程卡顿与配额溢出
function persistPostsCache(pairCode: string, list: CouplePost[]): void {
  if (typeof window === 'undefined' || !pairCode) return;
  try {
    const latest30 = list.slice(-30).map((p) => {
      if (!p.image_url) return p;
      const imgs = parseImages(p.image_url);
      if (imgs.length === 0) return p;
      const sanitized = imgs.filter(
        (u) => !u.startsWith('blob:') && !(u.startsWith('data:image/') && u.length > 4096)
      );
      if (sanitized.length === imgs.length) return p;
      return {
        ...p,
        image_url:
          sanitized.length === 0
            ? null
            : sanitized.length === 1
            ? sanitized[0]
            : JSON.stringify(sanitized),
      };
    });
    localStorage.setItem(`duo_moments_posts_${pairCode}`, JSON.stringify(latest30));
  } catch (_) {}
}

const MOOD_OPTIONS = [
  { emoji: '', label: '无心情' },
  { emoji: '📌', label: '置顶' },
  { emoji: '🎮', label: '开黑' },
  { emoji: '☕', label: '咖啡' },
  { emoji: '💡', label: '灵感' },
  { emoji: '🚀', label: '冲呀' },
  { emoji: '✨', label: '开心' },
  { emoji: '🌙', label: '晚安' },
  { emoji: '🥰', label: '贴贴' },
  { emoji: '🥺', label: '委屈' },
];

export default function MomentsPage() {
  const router = useRouter();
  const {
    pairCode,
    userId,
    role,
    nickname,
    partnerNickname,
    isLoading,
    reconnectTick,
    sendBroadcast,
    onBroadcast,
  } = usePairAuth();

  // 数据集合（持久化缓存优先）
  const [posts, setPosts] = useState<CouplePost[]>([]);
  const [balances, setBalances] = useState<BadgeBalance[]>([]);
  const [badgeLogs, setBadgeLogs] = useState<BadgeLog[]>([]);
  const [reactions, setReactions] = useState<PostReaction[]>([]);
  const [partnerStatus, setPartnerStatus] = useState<UserStatus | null>(null);
  const [hasMorePosts, setHasMorePosts] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  // 底部输入表单状态
  const [content, setContent] = useState('');
  const [attachedImages, setAttachedImages] = useState<string[]>([]); // 多图与涂鸦并存
  const [selectedMood, setSelectedMood] = useState<string | null>(null); // 允许空心情
  const [showMoodMenu, setShowMoodMenu] = useState(false);
  const [showQuickStatus, setShowQuickStatus] = useState(false);
  const [emojiPickerPostId, setEmojiPickerPostId] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<CouplePost | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);

  // 弹窗状态
  const [showBadgeLedger, setShowBadgeLedger] = useState(false);
  const [prefilledPostId, setPrefilledPostId] = useState<string | null>(null);
  const [ledgerDefaultTab, setLedgerDefaultTab] = useState<LedgerTab | undefined>(undefined);
  const [ledgerDefaultAsset, setLedgerDefaultAsset] = useState<AssetType | undefined>(undefined);
  const [showDoodleModal, setShowDoodleModal] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [viewingSyncReport, setViewingSyncReport] = useState<SyncReportSnapshot | null>(null);
  const [viewingFoldStory, setViewingFoldStory] = useState<{ session: FoldStorySession; lines: FoldStoryLine[] } | null>(null);
  const [keyboardOffset, setKeyboardOffset] = useState<number>(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const skipAutoScrollRef = useRef<boolean>(false);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const processedBadgeLogIdsRef = useRef<Set<string>>(new Set());
  const badgeLogPairCodeRef = useRef<string | null>(null);

  const partnerUserId = pairCode ? `pair_${pairCode}_${role === 'host' ? 'guest' : 'host'}` : '';

  // 组件卸载时统一释放残留本地 Blob URL，防内存泄漏
  useEffect(() => {
    const urls = blobUrlsRef.current;
    return () => {
      urls.forEach((u) => {
        try {
          URL.revokeObjectURL(u);
        } catch (_) {}
      });
      urls.clear();
    };
  }, []);

  // 视口尺寸与移动端软键盘适配（兼容不支持 interactiveWidget 的 iOS Safari，且避免滚动时误触发回底）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    if (!vv) return;

    let lastHeight = vv.height;
    const handleViewportChange = () => {
      const rawOffset = window.innerHeight - vv.height - vv.offsetTop;
      const nextOffset = window.innerHeight - vv.height > 80 ? Math.max(0, Math.round(rawOffset)) : 0;
      setKeyboardOffset((prev) => (prev === nextOffset ? prev : nextOffset));

      const shrunk = vv.height < lastHeight - 60;
      lastHeight = vv.height;
      if (shrunk && chatScrollRef.current) {
        const el = chatScrollRef.current;
        const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
        if (nearBottom || document.activeElement === textareaRef.current) {
          el.scrollTop = el.scrollHeight;
        }
      }
    };

    vv.addEventListener('resize', handleViewportChange);
    vv.addEventListener('scroll', handleViewportChange);
    return () => {
      vv.removeEventListener('resize', handleViewportChange);
      vv.removeEventListener('scroll', handleViewportChange);
    };
  }, []);

  // 文本框随内容自动增高（上限 112px）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [content]);

  // 0. 本地持久化缓存快速秒开（修复重新进入记录丢失问题）
  useEffect(() => {
    if (!pairCode) return;
    try {
      const savedPosts = localStorage.getItem(`duo_moments_posts_${pairCode}`);
      if (savedPosts) {
        const parsed = JSON.parse(savedPosts);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setPosts(parsed);
          setLoading(false);
        }
      }
      const savedBalances = localStorage.getItem(`duo_moments_balances_${pairCode}`);
      if (savedBalances) {
        setBalances(JSON.parse(savedBalances));
      }
      const savedLogs = localStorage.getItem(`duo_moments_logs_${pairCode}`);
      if (savedLogs) {
        const parsedLogs = JSON.parse(savedLogs) as BadgeLog[];
        if (badgeLogPairCodeRef.current !== pairCode) {
          processedBadgeLogIdsRef.current.clear();
          badgeLogPairCodeRef.current = pairCode;
        }
        parsedLogs.forEach((l) => { if (l?.id) processedBadgeLogIdsRef.current.add(l.id); });
        setBadgeLogs(parsedLogs);
      }
    } catch (e) {
      console.warn('读取本地缓存失败:', e);
    }
  }, [pairCode]);

  useEffect(() => {
    if (!isLoading && !pairCode) router.replace('/');
  }, [isLoading, pairCode, router]);

  // 1. 初始化并发拉取与 Supabase 同步更新（最近 30 条分页 + 按当页 ID 精准拉取表态）
  const fetchAllData = useCallback(async () => {
    if (!pairCode) return;

    if (!isSupabaseConfigured) {
      setPosts((prev) => {
        if (prev.length > 0) return prev;
        const initialMock: CouplePost = {
          id: 'mock-1',
          pair_code: pairCode,
          author_id: partnerUserId || 'partner_user',
          author_nickname: partnerNickname || 'TA',
          content: '支持文字、图片、涂鸦与资产互动。',
          mood: '✨',
          post_type: 'normal',
          created_at: new Date().toISOString(),
        };
        persistPostsCache(pairCode, [initialMock]);
        return [initialMock];
      });
      setLoading(false);
      return;
    }

    try {
      const [postsRes, balanceRes, logsRes, statusRes] = await Promise.all([
        supabase
          .from('couple_posts')
          .select('*')
          .eq('pair_code', pairCode)
          .order('created_at', { ascending: false })
          .limit(30),
        supabase.from('badge_balances').select('*').eq('pair_code', pairCode),
        supabase
          .from('badge_logs')
          .select('*')
          .eq('pair_code', pairCode)
          .order('created_at', { ascending: false })
          .limit(20),
        supabase.from('user_status').select('*').eq('user_id', partnerUserId).maybeSingle(),
      ]);

      if (postsRes.data) {
        const ordered = ([...postsRes.data] as CouplePost[]).reverse();
        setPosts(ordered);
        setHasMorePosts(postsRes.data.length >= 30);
        persistPostsCache(pairCode, ordered);

        const postIds = ordered.map((p) => p.id).filter(isValidUuid);
        if (postIds.length > 0) {
          const { data: reactionData } = await supabase
            .from('post_reactions')
            .select('*')
            .eq('pair_code', pairCode)
            .in('post_id', postIds);
          if (reactionData) {
            setReactions(reactionData as PostReaction[]);
          }
        } else {
          setReactions([]);
        }
      }

      if (balanceRes.data) {
        setBalances(balanceRes.data as BadgeBalance[]);
        try {
          localStorage.setItem(`duo_moments_balances_${pairCode}`, JSON.stringify(balanceRes.data));
        } catch (_) {}
      }

      if (logsRes.data) {
        if (badgeLogPairCodeRef.current !== pairCode) {
          processedBadgeLogIdsRef.current.clear();
          badgeLogPairCodeRef.current = pairCode;
        }
        (logsRes.data as BadgeLog[]).forEach((l) => {
          if (l?.id) processedBadgeLogIdsRef.current.add(l.id);
        });
        setBadgeLogs(logsRes.data as BadgeLog[]);
        try {
          localStorage.setItem(`duo_moments_logs_${pairCode}`, JSON.stringify(logsRes.data));
        } catch (_) {}
      }

      if (statusRes.data) {
        setPartnerStatus(statusRes.data as UserStatus);
      }
    } catch (e) {
      console.error('并发拉取空间数据异常:', e);
    } finally {
      setLoading(false);
    }
  }, [pairCode, partnerUserId, partnerNickname]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData, reconnectTick]);

  // 增量加载更早的历史动态（同时按这批 ID 补查表态）
  const loadOlderPosts = useCallback(async () => {
    if (!pairCode || !isSupabaseConfigured || loadingMore || posts.length === 0) return;
    const oldestTime = posts[0].created_at;
    setLoadingMore(true);
    try {
      const { data } = await supabase
        .from('couple_posts')
        .select('*')
        .eq('pair_code', pairCode)
        .lt('created_at', oldestTime)
        .order('created_at', { ascending: false })
        .limit(30);

      if (data && data.length > 0) {
        const olderOrdered = ([...data] as CouplePost[]).reverse();
        skipAutoScrollRef.current = true;
        setPosts((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const uniqueOlder = olderOrdered.filter((p) => !existingIds.has(p.id));
          return [...uniqueOlder, ...prev];
        });
        setHasMorePosts(data.length >= 30);

        const olderIds = olderOrdered.map((p) => p.id).filter(isValidUuid);
        if (olderIds.length > 0) {
          const { data: olderReactions } = await supabase
            .from('post_reactions')
            .select('*')
            .eq('pair_code', pairCode)
            .in('post_id', olderIds);
          if (olderReactions && olderReactions.length > 0) {
            setReactions((prev) => {
              const seen = new Set(prev.map((r) => r.id));
              const merged = (olderReactions as PostReaction[]).filter((r) => !seen.has(r.id));
              return [...prev, ...merged];
            });
          }
        }
      } else {
        setHasMorePosts(false);
      }
    } catch (err) {
      console.warn('加载更早记录失败:', err);
    } finally {
      setLoadingMore(false);
    }
  }, [pairCode, loadingMore, posts]);

  // 2. 聊天消息自动吸底与引用跳转
  const scrollToBottom = useCallback((smooth = true) => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTo({
        top: chatScrollRef.current.scrollHeight,
        behavior: smooth ? 'smooth' : 'auto',
      });
    }
  }, []);

  const handleJumpToPost = useCallback((targetPostId: string) => {
    const el = document.getElementById(`post-${targetPostId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('ring-2', 'ring-blue-500', 'bg-blue-50/40', 'rounded-2xl', 'transition-all');
      setTimeout(() => {
        el.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/40', 'rounded-2xl');
      }, 1600);
    }
  }, []);

  useEffect(() => {
    if (skipAutoScrollRef.current) {
      skipAutoScrollRef.current = false;
      return;
    }
    scrollToBottom(false);
  }, [posts.length, scrollToBottom]);

  // 3. 通过全局唯一房间通道订阅 MOMENTS:* 广播事件（彻底淘汰独立通道与 postgres_changes）
  useEffect(() => {
    if (badgeLogPairCodeRef.current !== pairCode) {
      processedBadgeLogIdsRef.current.clear();
      badgeLogPairCodeRef.current = pairCode;
    }
    if (!pairCode || !isSupabaseConfigured) return;

    const unsubNewPost = onBroadcast('MOMENTS:NEW_POST', (payload) => {
      if (!payload || !payload.id) return;
      setPosts((prev) => {
        if (prev.some((p) => p.id === payload.id)) return prev;
        const next = [...prev, payload as CouplePost];
        persistPostsCache(pairCode, next);
        return next;
      });
      soundEffects.playPop();
      setTimeout(() => scrollToBottom(true), 60);
    });

    const unsubDeletePost = onBroadcast('MOMENTS:DELETE_POST', (payload) => {
      if (!payload?.postId) return;
      setPosts((prev) => {
        const next = prev.filter((p) => p.id !== payload.postId);
        persistPostsCache(pairCode, next);
        return next;
      });
    });

    const unsubBadgeUpdate = onBroadcast('MOMENTS:BADGE_UPDATE', (payload) => {
      if (!payload) return;
      const { receiverId, badgeType, delta, log } = payload;
      if (log?.id && processedBadgeLogIdsRef.current.has(log.id)) return;
      if (log?.id) processedBadgeLogIdsRef.current.add(log.id);
      setBalances((prev) => {
        const next = [...prev];
        const idx = next.findIndex((b) => b.badge_type === badgeType && isSameUserInRoom(b.user_id, receiverId));
        if (idx >= 0) {
          next[idx] = {
            ...next[idx],
            count: Math.max(0, next[idx].count + delta),
            updated_at: new Date().toISOString(),
          };
        } else {
          next.push({
            pair_code: pairCode,
            user_id: receiverId,
            badge_type: badgeType,
            count: Math.max(0, delta),
            updated_at: new Date().toISOString(),
          });
        }
        try {
          localStorage.setItem(`duo_moments_balances_${pairCode}`, JSON.stringify(next));
        } catch (_) {}
        return next;
      });

      if (log) {
        setBadgeLogs((prev) => {
          if (prev.some((l) => l.id === log.id)) return prev;
          const nextLogs = [log, ...prev];
          try {
            localStorage.setItem(`duo_moments_logs_${pairCode}`, JSON.stringify(nextLogs));
          } catch (_) {}
          return nextLogs;
        });
      }

      if (receiverId === userId) {
        try {
          confetti({ particleCount: 35, spread: 60, origin: { y: 0.5 }, ticks: 120 });
        } catch (_) {}
        try {
          soundEffects.playVictory();
        } catch (_) {}
        try {
          if (typeof navigator !== 'undefined' && navigator.vibrate) {
            navigator.vibrate([30, 40, 30]);
          }
        } catch (_) {}
      }
    });

    const unsubStatusUpdate = onBroadcast('MOMENTS:STATUS_UPDATE', (payload) => {
      if (payload && payload.user_id === partnerUserId) {
        setPartnerStatus(payload);
      }
    });

    const unsubReactionUpdate = onBroadcast('MOMENTS:REACTION_UPDATE', (payload) => {
      if (!payload) return;
      if (payload.action === 'add' && payload.newReaction) {
        setReactions((prev) => {
          if (prev.some((r) => r.id === payload.newReaction.id)) return prev;
          return [...prev, payload.newReaction];
        });
      } else if (payload.action === 'remove') {
        setReactions((prev) =>
          prev.filter(
            (r) =>
              !(
                r.post_id === payload.postId &&
                r.user_id === payload.userId &&
                r.emoji === payload.emoji
              )
          )
        );
      }
    });

    const unsubDb = onBroadcast('DB:MOMENTS_CHANGED', (evt: { table?: string; change?: any }) => {
      if (!evt?.table || !evt?.change) return;
      const { table, change } = evt;
      const row = change?.new;
      const oldRow = change?.old;

      if (table === 'couple_posts') {
        if (change.eventType === 'INSERT' && row?.id) {
          setPosts((prev) => {
            if (prev.some((p) => p.id === row.id)) return prev;
            const next = [...prev, row as CouplePost];
            persistPostsCache(pairCode, next);
            return next;
          });
        } else if (change.eventType === 'DELETE' && oldRow?.id) {
          setPosts((prev) => {
            const next = prev.filter((p) => p.id !== oldRow.id);
            persistPostsCache(pairCode, next);
            return next;
          });
        }
      } else if (table === 'post_reactions') {
        if (change.eventType === 'INSERT' && row?.id) {
          setReactions((prev) => {
            if (prev.some((r) => r.id === row.id || (r.post_id === row.post_id && r.user_id === row.user_id && r.emoji === row.emoji))) return prev;
            return [...prev, row as PostReaction];
          });
        } else if (change.eventType === 'DELETE' && oldRow?.id) {
          setReactions((prev) => prev.filter((r) => r.id !== oldRow.id));
        }
      } else if (table === 'badge_balances' && row?.user_id && row?.badge_type) {
        setBalances((prev) => {
          const next = [...prev];
          const idx = next.findIndex((b) => b.badge_type === row.badge_type && isSameUserInRoom(b.user_id, row.user_id));
          if (idx >= 0) next[idx] = row as BadgeBalance;
          else next.push(row as BadgeBalance);
          try { localStorage.setItem(`duo_moments_balances_${pairCode}`, JSON.stringify(next)); } catch (_) {}
          return next;
        });
      } else if (table === 'badge_logs' && change.eventType === 'INSERT' && row?.id) {
        processedBadgeLogIdsRef.current.add(row.id);
        setBadgeLogs((prev) => {
          if (prev.some((l) => l.id === row.id)) return prev;
          const nextLogs = [row as BadgeLog, ...prev];
          try { localStorage.setItem(`duo_moments_logs_${pairCode}`, JSON.stringify(nextLogs)); } catch (_) {}
          return nextLogs;
        });
      } else if (table === 'user_status' && row?.user_id === partnerUserId) {
        setPartnerStatus(row as UserStatus);
      }
    });

    return () => {
      unsubNewPost();
      unsubDeletePost();
      unsubBadgeUpdate();
      unsubStatusUpdate();
      unsubReactionUpdate();
      unsubDb();
    };
  }, [pairCode, partnerUserId, userId, scrollToBottom, onBroadcast]);

  // 4. 多文件与剪贴板选图处理（前置自动高效压缩，单图仅约 20~35KB）
  const handleFilesSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const compressed = await compressImage(file, 640, 0.65);
        if (compressed) {
          setAttachedImages((prev) => [...prev, compressed]);
        }
      } catch (err) {
        console.warn('Image process error:', err);
      }
    }
    e.target.value = '';
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        e.preventDefault();
        const file = items[i].getAsFile();
        if (file) {
          try {
            const compressed = await compressImage(file, 640, 0.65);
            if (compressed) {
              setAttachedImages((prev) => [...prev, compressed]);
            }
          } catch (err) {
            console.warn('Paste image process error:', err);
          }
        }
      }
    }
  };

  // 5. 发送聊天消息（支持多图 + 手绘涂鸦并发发送，瞬时乐观上屏 + 秒级广播）
  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!content.trim() && attachedImages.length === 0) return;
    if (!pairCode || submitting) return;

    setSubmitting(true);
    const imagesToUpload = [...attachedImages];
    const currentContent = content;
    const currentMood = selectedMood;
    const currentReplyingTo = replyingTo;

    // A. 瞬时清空输入框与缓存状态，让用户感觉 0 延迟
    setContent('');
    setAttachedImages([]);
    setReplyingTo(null);
    setShowMoodMenu(false);
    soundEffects.playPop();

    try {
      const newId = createUuid();

      const parentPostId = currentReplyingTo && isValidUuid(currentReplyingTo.id) ? currentReplyingTo.id : null;
      const finalContent = currentContent.trim() || (imagesToUpload.length > 0 ? '[图片]' : '');

      // 无图消息：立即乐观上屏、落盘、广播并异步入库
      if (imagesToUpload.length === 0) {
        const newPost: CouplePost = {
          id: newId,
          pair_code: pairCode,
          author_id: userId,
          author_nickname: nickname,
          content: finalContent,
          image_url: null,
          mood: currentMood || null,
          parent_id: parentPostId,
          post_type: 'normal',
          created_at: new Date().toISOString(),
        };

        setPosts((prev) => {
          const next = [...prev, newPost];
          persistPostsCache(pairCode, next);
          return next;
        });
        setTimeout(() => scrollToBottom(true), 40);
        sendBroadcast('MOMENTS:NEW_POST', newPost);

        if (isSupabaseConfigured) {
          supabase
            .from('couple_posts')
            .insert({
              id: newId,
              pair_code: pairCode,
              author_id: userId,
              author_nickname: nickname,
              content: newPost.content,
              image_url: null,
              mood: newPost.mood || null,
              parent_id: parentPostId,
              post_type: newPost.post_type,
            })
            .then(({ error }) => {
              if (error) console.warn('文字消息入库异常:', error);
            });
        }
        return;
      }

      // 含图消息：单阶段“本地 Blob URL 零等待乐观上屏 -> 先传后发（单次 INSERT + 单次广播）”
      const tempBlobUrls: string[] = [];
      const blobsToUpload: Array<{ img: string; blob: Blob | null }> = imagesToUpload.map((img) => {
        if (!img.startsWith('data:')) {
          tempBlobUrls.push(img);
          return { img, blob: null };
        }
        const blob = dataUrlToBlob(img);
        if (blob && typeof URL !== 'undefined') {
          const objUrl = URL.createObjectURL(blob);
          blobUrlsRef.current.add(objUrl);
          tempBlobUrls.push(objUrl);
          return { img, blob };
        }
        tempBlobUrls.push(img);
        return { img, blob };
      });

      const optimisticImageUrl =
        tempBlobUrls.length === 1 ? tempBlobUrls[0] : JSON.stringify(tempBlobUrls);

      const optimisticPost: CouplePost = {
        id: newId,
        pair_code: pairCode,
        author_id: userId,
        author_nickname: nickname,
        content: finalContent,
        image_url: optimisticImageUrl,
        mood: currentMood || null,
        parent_id: parentPostId,
        post_type: 'normal',
        created_at: new Date().toISOString(),
      };

      setPosts((prev) => [...prev, optimisticPost]);
      setTimeout(() => scrollToBottom(true), 40);

      (async () => {
        let resolvedList: string[] = imagesToUpload;
        if (isSupabaseConfigured) {
          resolvedList = await Promise.all(
            blobsToUpload.map(async ({ img, blob }) => {
              if (!blob) return img;
              try {
                const fileName = `${pairCode}/${Date.now()}_${Math.random()
                  .toString(36)
                  .substring(7)}.jpg`;
                const uploadPromise = supabase.storage
                  .from('chat-media')
                  .upload(fileName, blob, { contentType: 'image/jpeg', upsert: true });
                const timeoutPromise = new Promise<{ data: null; error: Error }>((resolve) =>
                  setTimeout(() => resolve({ data: null, error: new Error('STORAGE_TIMEOUT') }), 5000)
                );

                const { data: uploadData, error: uploadErr } = await Promise.race([
                  uploadPromise,
                  timeoutPromise,
                ]);
                if (!uploadErr && uploadData) {
                  const { data: pubData } = supabase.storage
                    .from('chat-media')
                    .getPublicUrl(fileName);
                  if (pubData?.publicUrl) {
                    return normalizeSupabasePublicUrl(pubData.publicUrl);
                  }
                }
              } catch (_) {}
              // 超时或 Storage 不可用时降级为压缩 Base64
              return img;
            })
          );
        }

        const finalImageUrl =
          resolvedList.length === 1 ? resolvedList[0] : JSON.stringify(resolvedList);
        const finalPost: CouplePost = {
          ...optimisticPost,
          image_url: finalImageUrl,
        };

        // 本地替换临时 Blob URL 并释放内存 + 落盘
        setPosts((prev) => {
          const next = prev.map((p) => (p.id === newId ? finalPost : p));
          persistPostsCache(pairCode, next);
          return next;
        });

        tempBlobUrls.forEach((u) => {
          if (u.startsWith('blob:')) {
            try {
              URL.revokeObjectURL(u);
              blobUrlsRef.current.delete(u);
            } catch (_) {}
          }
        });

        // 单次广播与单次 INSERT
        sendBroadcast('MOMENTS:NEW_POST', finalPost);
        if (isSupabaseConfigured) {
          await supabase.from('couple_posts').insert({
            id: newId,
            pair_code: pairCode,
            author_id: userId,
            author_nickname: nickname,
            content: finalPost.content,
            image_url: finalImageUrl,
            mood: finalPost.mood || null,
            parent_id: parentPostId,
            post_type: finalPost.post_type,
          });
        }
      })();
    } catch (err) {
      console.error('发送消息异常:', err);
    } finally {
      setSubmitting(false);
    }
  };

  // 6. 快捷状态打卡（0ms 乐观上屏 + 即时广播 + 后台并发持久化）
  const handleSelectQuickStatus = (icon: string, text: string) => {
    if (!pairCode) return;
    const nowIso = new Date().toISOString();
    const newId = createUuid();
    const statusPostContent = `打卡状态：${icon} ${text}`;

    const newPost: CouplePost = {
      id: newId,
      pair_code: pairCode,
      author_id: userId,
      author_nickname: nickname,
      content: statusPostContent,
      mood: icon,
      post_type: 'status',
      created_at: nowIso,
    };

    // A. 立即关闭抽屉、乐观更新列表与反馈，消除网络阻塞
    setShowQuickStatus(false);
    setPosts((prev) => {
      const next = [...prev, newPost];
      persistPostsCache(pairCode, next);
      return next;
    });
    setTimeout(() => scrollToBottom(true), 40);
    soundEffects.playDing();
    try {
      confetti({ particleCount: 24, spread: 50, origin: { y: 0.7 }, ticks: 100 });
    } catch (_) {}

    // B. 立即通过单频道广播状态与新动态
    sendBroadcast('MOMENTS:STATUS_UPDATE', {
      user_id: userId,
      pair_code: pairCode,
      status_icon: icon,
      status_text: text,
      updated_at: nowIso,
    });
    sendBroadcast('MOMENTS:NEW_POST', newPost);

    // C. 后台并发持久化至 Supabase，不阻塞 UI
    if (isSupabaseConfigured) {
      Promise.allSettled([
        supabase.from('user_status').upsert({
          user_id: userId,
          pair_code: pairCode,
          status_icon: icon,
          status_text: text,
          updated_at: nowIso,
        }),
        supabase.from('couple_posts').insert({
          id: newId,
          pair_code: pairCode,
          author_id: userId,
          author_nickname: nickname,
          content: statusPostContent,
          mood: icon,
          post_type: 'status',
        }),
      ]).then((results) => {
        results.forEach((r, idx) => {
          const label = idx === 0 ? '更新状态异常:' : '写入打卡动态异常:';
          if (r.status === 'rejected') {
            console.warn(label, r.reason);
          } else if ((r.value as any)?.error) {
            console.warn(label, (r.value as any).error.message);
          }
        });
      });
    }
  };

  // 7. 徽章增减入账（乐观秒级更新 + 双端广播 + 数据库持久化）
  const handleAddBadge = async (
    receiverId: string,
    receiverNickname: string,
    badgeType: BadgeType,
    delta: number,
    reasonText: string,
    postId?: string
  ) => {
    if (!pairCode) return;

    const newLog: BadgeLog = {
      id: createUuid(),
      pair_code: pairCode,
      sender_id: userId,
      sender_nickname: nickname,
      receiver_id: receiverId,
      receiver_nickname: receiverNickname,
      badge_type: badgeType,
      delta,
      reason: reasonText,
      post_id: isValidUuid(postId) ? postId : undefined,
      created_at: new Date().toISOString(),
    };

    // A. 立即乐观更新当前用户的徽章余额并落盘缓存
    setBalances((prev) => {
      const next = [...prev];
      const idx = next.findIndex((b) => b.badge_type === badgeType && isSameUserInRoom(b.user_id, receiverId));
      if (idx >= 0) {
        next[idx] = {
          ...next[idx],
          count: Math.max(0, next[idx].count + delta),
          updated_at: new Date().toISOString(),
        };
      } else {
        next.push({
          pair_code: pairCode,
          user_id: receiverId,
          badge_type: badgeType,
          count: Math.max(0, delta),
          updated_at: new Date().toISOString(),
        });
      }
      try {
        localStorage.setItem(`duo_moments_balances_${pairCode}`, JSON.stringify(next));
      } catch (_) {}
      return next;
    });

    // B. 立即乐观更新账本流水并落盘缓存
    processedBadgeLogIdsRef.current.add(newLog.id);
    setBadgeLogs((prev) => {
      const nextLogs = [newLog, ...prev];
      try {
        localStorage.setItem(`duo_moments_logs_${pairCode}`, JSON.stringify(nextLogs));
      } catch (_) {}
      return nextLogs;
    });

    // C. 立即通过全局单频道广播给对方（同步对方界面的余额与账本流水）
    sendBroadcast('MOMENTS:BADGE_UPDATE', {
      receiverId,
      badgeType,
      delta,
      log: newLog,
    });

    // D. 异步原子同步到 Supabase 数据库（调用 RPC increment_badge_balance 消除并发覆盖丢失）
    if (isSupabaseConfigured) {
      try {
        const receiverRole = receiverId.includes('host')
          ? 'host'
          : receiverId.includes('guest')
          ? 'guest'
          : receiverId;

        const { error: rpcError } = await supabase.rpc('increment_badge_balance', {
          p_pair_code: pairCode,
          p_role: receiverRole,
          p_badge_type: badgeType,
          p_delta: delta,
        });

        if (rpcError) {
          console.warn('原子更新徽章 RPC 异常（请确认已执行 migration_v6_atomic_perf.sql）:', rpcError.message);
        }

        const { error: logErr } = await supabase.from('badge_logs').insert({
          id: newLog.id,
          pair_code: pairCode,
          sender_id: userId,
          sender_nickname: nickname,
          receiver_id: receiverId,
          receiver_nickname: receiverNickname,
          badge_type: badgeType,
          delta,
          reason: reasonText,
          post_id: isValidUuid(postId) ? postId : null,
        });
        if (logErr) console.warn('写入徽章流水异常:', logErr.message);
      } catch (err) {
        console.error('增加徽章持久化异常:', err);
      }
    }
  };

  // 8. 贴纸表态切换
  const handleToggleReaction = async (postId: string, emoji: string) => {
    if (!pairCode) return;
    const existing = reactions.find(
      (r) => r.post_id === postId && r.user_id === userId && r.emoji === emoji
    );

    if (existing) {
      setReactions((prev) => prev.filter((r) => r.id !== existing.id));
      sendBroadcast('MOMENTS:REACTION_UPDATE', {
        action: 'remove',
        postId,
        emoji,
        userId,
      });
      if (isSupabaseConfigured) {
        if (isValidUuid(existing.id)) {
          await supabase.from('post_reactions').delete().eq('id', existing.id);
        } else {
          await supabase
            .from('post_reactions')
            .delete()
            .match({ pair_code: pairCode, post_id: postId, user_id: userId, emoji });
        }
      }
    } else {
      const newReaction: PostReaction = {
        id: createUuid(),
        pair_code: pairCode,
        post_id: postId,
        user_id: userId,
        user_nickname: nickname,
        emoji,
        created_at: new Date().toISOString(),
      };
      setReactions((prev) => [...prev, newReaction]);
      soundEffects.playDing();
      sendBroadcast('MOMENTS:REACTION_UPDATE', {
        action: 'add',
        postId,
        emoji,
        newReaction,
      });
      if (isSupabaseConfigured && isValidUuid(postId)) {
        const { error } = await supabase.from('post_reactions').insert({
          id: newReaction.id,
          pair_code: pairCode,
          post_id: postId,
          user_id: userId,
          user_nickname: nickname,
          emoji,
        });
        if (error) console.warn('写入贴纸表态异常:', error.message);
      }
    }
  };

  // 9. 删除消息
  const handleDeletePost = async (postId: string) => {
    const nextPosts = posts.filter((p) => p.id !== postId);
    setPosts(nextPosts);
    if (pairCode) persistPostsCache(pairCode, nextPosts);

    sendBroadcast('MOMENTS:DELETE_POST', { postId });

    if (isSupabaseConfigured && isValidUuid(postId)) {
      const { error } = await supabase.from('couple_posts').delete().eq('id', postId);
      if (error) console.warn('删除消息失败:', error.message);
    }
  };

  // 10. 引用回复
  const handleStartReply = (post: CouplePost) => {
    setReplyingTo(post);
    textareaRef.current?.focus();
  };

  if (isLoading || !pairCode) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-slate-300 border-t-blue-600 animate-spin" />
        <p className="text-xs text-slate-500 font-mono">加载中...</p>
      </div>
    );
  }

  // 资产余额统计（复用统一的房间角色匹配工具）
  const getAssetCountForUser = (targetUid: string, assetType: AssetType) => {
    if (!targetUid) return 0;
    const item = balances.find(
      (b) => b && b.badge_type === assetType && isSameUserInRoom(b.user_id, targetUid)
    );
    return item ? item.count : 0;
  };

  const openAssetLedger = (opts?: { assetType?: AssetType; tab?: LedgerTab; postId?: string | null }) => {
    setPrefilledPostId(opts?.postId ?? null);
    setLedgerDefaultAsset(opts?.assetType);
    setLedgerDefaultTab(opts?.tab);
    setShowBadgeLedger(true);
  };

  return (
    <div
      className="fixed inset-x-0 top-[calc(2.75rem+env(safe-area-inset-top))] sm:top-[calc(3rem+env(safe-area-inset-top))] bottom-0 flex flex-col overflow-hidden bg-[#EEF3FD]"
      style={keyboardOffset > 0 ? { bottom: keyboardOffset } : undefined}
    >
      <div className="w-full max-w-3xl mx-auto h-full min-h-0 min-w-0 px-2 sm:px-4 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] flex flex-col overflow-hidden">
      {/* 顶部紧凑看板：三大资产（喵喵币 / 喵喵卡 / 小红花）与对方状态，小屏自动换行防溢出 */}
      <div className="bg-[#2C3345] rounded-xl px-2 sm:px-2.5 py-1.5 text-white border border-[#3D465C] shadow-xs flex items-center justify-between gap-1.5 shrink-0 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-1 shrink-0">
          {ACTIVE_ASSET_TYPES.map((assetType) => {
            const cfg = ASSET_CONFIG[assetType];
            const myCnt = getAssetCountForUser(userId, assetType);
            const taCnt = getAssetCountForUser(partnerUserId, assetType);
            const accentClass =
              assetType === 'meow_coin'
                ? 'text-amber-300'
                : assetType === 'meow_card'
                ? 'text-indigo-200'
                : 'text-rose-300';
            return (
              <button
                key={assetType}
                type="button"
                onClick={() => openAssetLedger({ assetType, tab: 'balances', postId: null })}
                title={`${cfg.name}（我 ${formatAssetCount(myCnt, assetType)} / TA ${formatAssetCount(taCnt, assetType)}）`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#3D465C] hover:bg-[#545E79] border border-[#545E79] text-[11px] transition-all shadow-xs active:scale-95"
              >
                <span>{cfg.emoji}</span>
                <span className={`font-mono font-bold ${accentClass}`}>
                  {formatAssetCount(myCnt, assetType, true)}
                </span>
                <span className="text-slate-400 font-mono text-[10px]">|</span>
                <span className="text-[#D8E2FD] font-mono text-[10px]">
                  TA {formatAssetCount(taCnt, assetType, true)}
                </span>
              </button>
            );
          })}
        </div>

        {/* 对方实时状态 */}
        <div className="text-[11px] font-mono text-slate-300 flex items-center gap-1 bg-[#3D465C] px-2 py-0.5 rounded-lg border border-[#545E79] shrink-0 max-w-[140px] sm:max-w-[200px] min-w-0">
          <span className="text-slate-400 truncate max-w-[84px]">{partnerNickname}:</span>
          {partnerStatus ? (
            <span className="text-[#D8E2FD] font-semibold flex items-center gap-1 min-w-0">
              <span className="shrink-0">{partnerStatus.status_icon}</span>
              <span className="truncate">{partnerStatus.status_text}</span>
            </span>
          ) : (
            <span className="text-slate-400">在线</span>
          )}
        </div>
      </div>

      {/* 中间核心：QQ 式对话布局消息流（左侧对方，右侧自己） */}
      <div
        ref={chatScrollRef}
        onClick={() => {
          if (emojiPickerPostId) setEmojiPickerPostId(null);
        }}
        className="flex-1 min-h-0 min-w-0 w-full overflow-y-auto overscroll-contain px-1 sm:px-2 py-1.5 no-scrollbar"
      >
        {hasMorePosts && posts.length > 0 && (
          <div className="flex justify-center pt-1 pb-2">
            <button
              type="button"
              onClick={loadOlderPosts}
              disabled={loadingMore}
              className="px-3 py-1 rounded-full bg-white/90 hover:bg-white border border-[#BDC6E3] text-[11px] font-medium text-[#545E79] shadow-2xs transition-colors disabled:opacity-50"
            >
              {loadingMore ? '正在加载...' : '加载更早记录'}
            </button>
          </div>
        )}
        {posts.length === 0 ? (
          <div className="py-20 text-center text-slate-400 text-xs font-mono space-y-1">
            <p>暂无动态</p>
          </div>
        ) : (
          posts.map((post, idx) => {
            const isMine = post.author_id === userId;
            const images = parseImages(post.image_url);
            const parentPost = post.parent_id
              ? posts.find((p) => p.id === post.parent_id)
              : null;

            // 时间分割线（相邻消息间隔大于 5 分钟显示）
            let showTimeDivider = false;
            if (idx === 0) {
              showTimeDivider = true;
            } else {
              const prevTime = new Date(posts[idx - 1].created_at).getTime();
              const currTime = new Date(post.created_at).getTime();
              if (currTime - prevTime > 5 * 60 * 1000) {
                showTimeDivider = true;
              }
            }

            const prevPost = idx > 0 ? posts[idx - 1] : null;
            const isSameSenderAsPrev =
              !!prevPost &&
              !showTimeDivider &&
              prevPost.post_type !== 'status' &&
              prevPost.author_id === post.author_id;
            const isStatusPost = post.post_type === 'status';
            const isSyncReportPost =
              post.post_type === 'sync_match_report' ||
              post.meta?.kind === 'sync_match_report';
            const isFoldStoryPost =
              post.post_type === 'fold_story_report' ||
              post.meta?.kind === 'fold_story_report';
            const statusLabel = post.content.startsWith('打卡状态：')
              ? post.content.slice('打卡状态：'.length).trim()
              : post.content;
            const hasText = Boolean(post.content && (post.content !== '[图片]' || images.length === 0));
            const isPickerOpen = emojiPickerPostId === post.id;

            return (
              <div
                key={post.id}
                id={`post-${post.id}`}
                className={`${idx === 0 ? '' : isStatusPost || isSameSenderAsPrev ? 'mt-1' : 'mt-2.5'} transition-all duration-300`}
              >
                {showTimeDivider && (
                  <div className="text-center py-0.5 mb-1">
                    <span className="text-[10px] font-mono text-slate-400 bg-white/70 px-2 py-0.5 rounded-full">
                      {formatChatTime(post.created_at)}
                    </span>
                  </div>
                )}

                {isStatusPost ? (
                  <div className="flex justify-center group">
                    <div className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full bg-white/85 border border-[#BDC6E3]/80 text-[11px] text-[#545E79] shadow-2xs max-w-[92%]">
                      <span className="font-semibold text-[#2C3345] shrink-0">
                        {isMine ? '我' : post.author_nickname}
                      </span>
                      <span className="text-[#64708F] shrink-0">打卡</span>
                      <span className="truncate font-medium text-[#2C3345]">{statusLabel}</span>
                      {isMine && (
                        <button
                          type="button"
                          onClick={() => handleDeletePost(post.id)}
                          className="ml-0.5 text-slate-400 hover:text-rose-500 transition-colors shrink-0 sm:opacity-0 sm:group-hover:opacity-100"
                          title="删除打卡"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ) : isSyncReportPost ? (
                  <div className="flex justify-center">
                    <div
                      className="w-full max-w-sm bg-white border border-[#BDC6E3] rounded-2xl px-3.5 py-2.5 shadow-2xs flex items-center justify-between gap-3"
                      data-testid="moments-sync-report-card"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded-md bg-[#EEF3FD] text-[#3D465C] border border-[#CAD4EE] text-[10px] font-bold">
                            默契同频
                          </span>
                          <span className="text-[10px] text-[#9BA8C8] font-mono">
                            {formatChatTime(post.created_at)}
                          </span>
                        </div>
                        <div className="text-xs font-bold text-[#2C3345] truncate">
                          已玩 {post.meta?.total_answered ?? post.meta?.report_snapshot?.total_answered ?? '-'} 题 · 默契率{' '}
                          <span className="text-emerald-700 font-mono">
                            {post.meta?.match_rate ?? post.meta?.report_snapshot?.match_rate ?? '-'}%
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            if (post.meta?.report_snapshot) {
                              setViewingSyncReport(post.meta.report_snapshot as SyncReportSnapshot);
                              return;
                            }
                            if (isSupabaseConfigured && post.meta?.session_id) {
                              const { data } = await supabase.rpc('get_sync_report_detail', {
                                p_session_id: post.meta.session_id,
                              });
                              if (data?.session?.report_snapshot) {
                                setViewingSyncReport(data.session.report_snapshot as SyncReportSnapshot);
                              }
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-[#545E79] hover:bg-[#3D465C] text-white text-[11px] font-bold transition-colors"
                        >
                          查看详情
                        </button>
                        {isMine && (
                          <button
                            type="button"
                            onClick={() => handleDeletePost(post.id)}
                            className="p-1 text-slate-400 hover:text-rose-500 transition-colors"
                            title="删除战报动态"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ) : isFoldStoryPost ? (
                  <div className="flex justify-center">
                    <div
                      className="w-full max-w-sm bg-white border border-[#BDC6E3] rounded-2xl px-3.5 py-2.5 shadow-2xs flex items-center justify-between gap-3"
                      data-testid="moments-fold-story-card"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded-md bg-[#D8E2FD] text-[#3D465C] border border-[#BDC6E3] text-[10px] font-bold">
                            盲写折纸故事
                          </span>
                          <span className="text-[10px] text-[#9BA8C8] font-mono">
                            {formatChatTime(post.created_at)}
                          </span>
                        </div>
                        <div className="text-xs font-bold text-[#2C3345] truncate">
                          {post.meta?.mode && FOLD_MODE_META[post.meta.mode as 'free_write' | 'classic_slots']?.label || '折纸故事'} ·{' '}
                          {post.meta?.theme && FOLD_THEME_META[post.meta.theme as 'funny' | 'campus' | 'sweet' | 'mystery' | 'scifi']?.label || ''} ·{' '}
                          <span className="font-mono">{post.meta?.line_count ?? '-'} 句</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            const sid = post.meta?.session_id;
                            if (!sid || !pairCode) return;
                            try {
                              const data = await fetchFoldStoryState(
                                pairCode,
                                sid,
                                role === 'host' ? 'host' : 'guest'
                              );
                              if (data?.session && data.lines.length > 0) {
                                setViewingFoldStory({ session: data.session, lines: data.lines });
                              }
                            } catch {}
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-[#545E79] hover:bg-[#3D465C] text-white text-[11px] font-bold transition-colors"
                        >
                          查看详情
                        </button>
                        {isMine && (
                          <button
                            type="button"
                            onClick={() => handleDeletePost(post.id)}
                            className="p-1 text-slate-400 hover:text-rose-500 transition-colors"
                            title="删除折纸故事动态"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className={`flex flex-col ${isMine ? 'items-end' : 'items-start'} max-w-full group`}>
                    {/* 仅在对方连续消息组的第一条显示昵称 */}
                    {!isMine && !isSameSenderAsPrev && (
                      <span className="text-[10px] text-slate-400 font-mono mb-0.5 px-1 leading-tight">
                        {post.author_nickname}
                      </span>
                    )}

                    {/* 气泡与侧边快捷操作同行排列，减少无效垂直占位 */}
                    <div
                      className={`flex items-end gap-1 max-w-full ${
                        isMine ? 'flex-row-reverse' : 'flex-row'
                      }`}
                    >
                      <div
                        className={`relative px-3 py-1.5 rounded-2xl shadow-xs transition-all max-w-[82%] sm:max-w-[76%] ${
                          isMine
                            ? `bg-[#545E79] text-white ${isSameSenderAsPrev ? 'rounded-r-lg' : 'rounded-tr-xs'}`
                            : `bg-white border border-[#BDC6E3] text-[#2C3345] ${isSameSenderAsPrev ? 'rounded-l-lg' : 'rounded-tl-xs'}`
                        }`}
                      >
                        {/* 紧凑单行引用回复摘要 */}
                        {parentPost && (() => {
                          const parentImages = parentPost.image_url ? parseImages(parentPost.image_url) : [];
                          const displayContent = parentPost.content === '[图片]' && parentImages.length > 0
                            ? (parentImages.length > 1 ? `[${parentImages.length}张图片/涂鸦]` : '[图片/手绘涂鸦]')
                            : parentPost.content || '[图片/涂鸦]';

                          return (
                            <div
                              onClick={(e) => {
                                e.stopPropagation();
                                handleJumpToPost(parentPost.id);
                              }}
                              className={`text-[11px] px-2 py-1 rounded-md border-l-2 mb-1 flex items-center justify-between gap-1.5 cursor-pointer transition-all hover:opacity-90 ${
                                isMine
                                  ? 'bg-[#3D465C]/80 border-[#D8E2FD] text-[#D8E2FD] hover:bg-[#3D465C]'
                                  : 'bg-[#EEF3FD] border-[#545E79] text-[#2C3345] hover:bg-[#D8E2FD]/50'
                              }`}
                              title="定位原消息"
                            >
                              <span className="truncate flex-1 min-w-0">
                                <span className="font-bold opacity-85 mr-1">@{parentPost.author_nickname}:</span>
                                {displayContent}
                              </span>
                              {parentImages.length > 0 && (
                                <img
                                  src={parentImages[0]}
                                  alt="引用缩略图"
                                  className="w-5 h-5 rounded object-cover border border-black/10 shrink-0"
                                />
                              )}
                            </div>
                          );
                        })()}

                        {/* 文本内容（心情图标内联在句首，不再单独占一行） */}
                        {hasText ? (
                          <p className="text-[13px] sm:text-sm whitespace-pre-wrap break-words leading-snug">
                            {post.mood && (
                              <span className="mr-1 text-sm leading-none align-baseline" aria-label="心情">
                                {post.mood}
                              </span>
                            )}
                            {post.content}
                          </p>
                        ) : (
                          post.mood && (
                            <span
                              className={`inline-block text-[11px] px-1.5 py-0.5 rounded-full mb-1 ${
                                isMine ? 'bg-[#3D465C] text-[#D8E2FD]' : 'bg-[#EEF3FD] text-[#545E79]'
                              }`}
                            >
                              {post.mood}
                            </span>
                          )
                        )}

                        {/* 图片与涂鸦多图矩阵 */}
                        {images.length > 0 && (
                          <div
                            className={`${hasText ? 'mt-1.5' : ''} gap-1 ${
                              images.length === 1
                                ? 'flex'
                                : images.length === 2
                                ? 'grid grid-cols-2'
                                : 'grid grid-cols-3'
                            }`}
                          >
                            {images.map((imgUrl, imgIdx) => (
                              <div
                                key={imgIdx}
                                onClick={() => setPreviewImage(imgUrl)}
                                className="relative rounded-lg overflow-hidden cursor-zoom-in bg-black/5 hover:opacity-90 transition-opacity border border-black/5"
                              >
                                <img
                                  src={imgUrl}
                                  alt="media"
                                  className={`object-cover ${
                                    images.length === 1
                                      ? 'max-h-48 max-w-full rounded-lg'
                                      : 'w-full h-20 sm:h-24 rounded-lg'
                                  }`}
                                />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 侧边紧凑操作条（表情、引用、发放/删除） */}
                      <div
                        className={`relative flex items-center gap-0.5 shrink-0 pb-0.5 transition-opacity ${
                          isPickerOpen
                            ? 'opacity-100'
                            : 'opacity-55 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'
                        }`}
                      >
                        <div className="relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEmojiPickerPostId((prev) => (prev === post.id ? null : post.id));
                            }}
                            className="p-1 rounded-md text-slate-400 hover:text-[#545E79] hover:bg-white/80 transition-colors"
                            title="添加表情表态"
                          >
                            <SmilePlus className="w-3.5 h-3.5" />
                          </button>

                          {isPickerOpen && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className={`absolute ${isMine ? 'right-0' : 'left-0'} bottom-full mb-1 z-30 flex items-center gap-0.5 bg-white border border-[#BDC6E3] rounded-full px-1.5 py-0.5 shadow-lg animate-fade-in max-w-[calc(100vw-2rem)]`}
                            >
                              {PRESET_EMOJIS.map((emoji) => (
                                <button
                                  type="button"
                                  key={emoji}
                                  onClick={() => {
                                    handleToggleReaction(post.id, emoji);
                                    setEmojiPickerPostId(null);
                                  }}
                                  className="w-6 h-6 rounded-full flex items-center justify-center text-sm hover:bg-[#EEF3FD] hover:scale-110 transition-transform"
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => handleStartReply(post)}
                          className="p-1 rounded-md text-slate-400 hover:text-[#545E79] hover:bg-white/80 transition-colors"
                          title="引用回复"
                        >
                          <MessageSquareReply className="w-3.5 h-3.5" />
                        </button>

                        {!isMine && (
                          <button
                            type="button"
                            onClick={() => openAssetLedger({ tab: 'adjust', postId: post.id })}
                            className="p-1 rounded-md text-slate-400 hover:text-amber-500 hover:bg-white/80 transition-colors"
                            title="发放资产"
                          >
                            <Award className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {isMine && (
                          <button
                            type="button"
                            onClick={() => handleDeletePost(post.id)}
                            className="p-1 rounded-md text-slate-400 hover:text-rose-500 hover:bg-white/80 transition-colors"
                            title="删除消息"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 仅在已有表态时在气泡下渲染紧凑胶囊 */}
                    <div className={`px-1 ${isMine ? 'flex justify-end' : 'flex justify-start'}`}>
                      <ReactionCapsules
                        postId={post.id}
                        reactions={reactions}
                        currentUserId={userId}
                        onToggleReaction={handleToggleReaction}
                        alignRight={isMine}
                        compact
                        showTrigger={false}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 底部固定输入区（锁高 flex 布局底部 shrink-0，彻底隔离列表滚动） */}
      <div className="relative z-20 w-full min-w-0 max-w-full bg-white/95 backdrop-blur-md rounded-2xl border border-[#BDC6E3] shadow-md px-2 py-1.5 space-y-1 shrink-0 mt-1">
        {/* 引用回复提示条（带图片/涂鸦缩略图） */}
        {replyingTo && (() => {
          const replyingImages = replyingTo.image_url ? parseImages(replyingTo.image_url) : [];
          const displayContent = replyingTo.content === '[图片]' && replyingImages.length > 0
            ? (replyingImages.length > 1 ? `[${replyingImages.length}张图片/涂鸦]` : '[图片/手绘涂鸦]')
            : replyingTo.content.slice(0, 30);

          return (
            <div className="flex items-center justify-between bg-[#EEF3FD] border border-[#BDC6E3] rounded-lg px-2.5 py-1 text-xs text-[#2C3345] animate-fade-in">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <MessageSquareReply className="w-3.5 h-3.5 text-[#545E79] shrink-0" />
                <span className="truncate">
                  回复 <strong>@{replyingTo.author_nickname}</strong>: {displayContent}
                </span>
                {replyingImages.length > 0 && (
                  <img
                    src={replyingImages[0]}
                    alt="引用缩略图"
                    className="w-5 h-5 rounded object-cover border border-[#BDC6E3] shrink-0 shadow-2xs"
                  />
                )}
              </div>
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                className="text-[#64708F] hover:text-[#2C3345] ml-2"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })()}

        {/* 多图及涂鸦预览横条 */}
        {attachedImages.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto py-1 no-scrollbar animate-fade-in">
            {attachedImages.map((img, i) => (
              <div key={i} className="relative shrink-0 w-14 h-14 rounded-lg overflow-hidden border border-[#BDC6E3]">
                <img src={img} alt="preview" className="w-full h-full object-cover" />
                <button
                  type="button"
                  onClick={() => setAttachedImages((prev) => prev.filter((_, idx) => idx !== i))}
                  className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-[#545E79] text-white flex items-center justify-center text-[10px]"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}
            <span className="text-[10px] text-[#64708F] font-mono shrink-0">
              {attachedImages.length} 张
            </span>
          </div>
        )}

        {/* 心情选择内联面板（避免浮层被裁切或溢出视口） */}
        {showMoodMenu && (
          <div className="w-full min-w-0 max-w-full pt-1 pb-1.5 border-b border-[#CAD4EE]/40 animate-fade-in">
            <div className="grid grid-cols-5 gap-1.5 w-full min-w-0">
              {MOOD_OPTIONS.map((m) => (
                <button
                  key={m.label}
                  type="button"
                  onClick={() => {
                    setSelectedMood(m.emoji || null);
                    setShowMoodMenu(false);
                  }}
                  className={`p-1.5 rounded-lg text-center text-xs transition-all min-w-0 ${
                    selectedMood === m.emoji || (!selectedMood && !m.emoji)
                      ? 'bg-[#545E79] text-white font-bold'
                      : 'bg-[#F7FAFE] hover:bg-[#EEF3FD] text-[#2C3345] border border-[#CAD4EE]/60'
                  }`}
                >
                  <span className="text-base block leading-tight">{m.emoji || '🚫'}</span>
                  <span className="text-[10px] block mt-0.5 truncate">{m.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 快捷打卡展开抽屉 */}
        {showQuickStatus && (
          <div className="w-full min-w-0 max-w-full pt-1 pb-1.5 border-b border-[#CAD4EE]/40 animate-fade-in">
            <QuickStatusBar onSelectStatus={handleSelectQuickStatus} />
          </div>
        )}

        {/* 工具栏排：多选图片、即兴涂鸦、心情选择（支持空心情）、打卡入口 */}
        <div className="flex items-center justify-between gap-1 text-[#545E79]">
          <div className="flex items-center gap-1">
            {/* 多图上传 */}
            <input
              type="file"
              multiple
              accept="image/*"
              ref={fileInputRef}
              onChange={handleFilesSelect}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="p-1.5 rounded-lg hover:bg-[#EEF3FD] text-[#545E79] flex items-center gap-1 text-xs transition-colors"
              title="上传图片"
            >
              <ImageIcon className="w-4 h-4 text-[#545E79]" />
              <span className="hidden sm:inline text-[11px]">图片</span>
            </button>

            {/* 手绘涂鸦 */}
            <button
              type="button"
              onClick={() => setShowDoodleModal(true)}
              className="p-1.5 rounded-lg hover:bg-[#EEF3FD] text-[#545E79] flex items-center gap-1 text-xs transition-colors"
              title="手绘涂鸦"
            >
              <Palette className="w-4 h-4 text-[#64708F]" />
              <span className="hidden sm:inline text-[11px]">涂鸦</span>
            </button>

            {/* 心情选择 */}
            <button
              type="button"
              onClick={() => {
                setShowMoodMenu((v) => !v);
                setShowQuickStatus(false);
              }}
              className={`p-1.5 rounded-lg hover:bg-[#EEF3FD] flex items-center gap-1 text-xs transition-colors ${
                selectedMood || showMoodMenu ? 'bg-[#EEF3FD] text-[#545E79] font-bold border border-[#BDC6E3]' : 'text-[#545E79]'
              }`}
              title="心情"
            >
              <span>{selectedMood || <Smile className="w-4 h-4 text-amber-500" />}</span>
              <span className="text-[11px]">心情</span>
              <ChevronDown className={`w-3 h-3 text-[#64708F] transition-transform ${showMoodMenu ? 'rotate-180' : ''}`} />
            </button>

            {/* 状态打卡入口切换 */}
            <button
              type="button"
              onClick={() => {
                setShowQuickStatus((v) => !v);
                setShowMoodMenu(false);
              }}
              className={`p-1.5 rounded-lg hover:bg-[#EEF3FD] flex items-center gap-1 text-xs transition-colors ${
                showQuickStatus ? 'bg-[#EEF3FD] text-[#545E79] font-bold border border-[#BDC6E3]' : 'text-[#545E79]'
              }`}
              title="状态打卡"
            >
              <Sparkles className="w-4 h-4 text-[#545E79]" />
              <span className="hidden sm:inline text-[11px]">打卡</span>
            </button>
          </div>

          <span className="text-[10px] text-[#64708F] font-mono hidden sm:inline">
            Enter 发送
          </span>
        </div>

        {/* 输入框与发送按钮 */}
        <form onSubmit={handleSendMessage} className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onFocus={() => {
              setTimeout(() => scrollToBottom(true), 150);
            }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault();
                handleSendMessage();
              }
            }}
            placeholder="发送消息..."
            className="flex-1 min-w-0 max-h-28 min-h-[36px] py-1.5 px-3 rounded-xl border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#545E79] bg-[#F7FAFE] text-[#2C3345] resize-none overflow-y-auto leading-snug"
          />

          <button
            type="submit"
            disabled={submitting || (!content.trim() && attachedImages.length === 0)}
            className="px-4 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-semibold shadow-xs transition-all flex items-center gap-1 font-mono shrink-0 active:scale-95"
          >
            <Send className="w-3.5 h-3.5" />
            <span>发送</span>
          </button>
        </form>
      </div>

      </div>

      {/* 情侣资产账本 Modal */}
      <BadgeLedgerModal
        isOpen={showBadgeLedger}
        onClose={() => {
          setShowBadgeLedger(false);
          setPrefilledPostId(null);
          setLedgerDefaultTab(undefined);
          setLedgerDefaultAsset(undefined);
        }}
        pairCode={pairCode}
        userId={userId}
        nickname={nickname}
        partnerNickname={partnerNickname}
        partnerUserId={partnerUserId}
        balances={balances}
        logs={badgeLogs}
        onAddBadge={handleAddBadge}
        prefilledPostId={prefilledPostId}
        defaultTab={ledgerDefaultTab}
        defaultAssetType={ledgerDefaultAsset}
      />

      {/* 即兴手绘涂鸦 Modal（保存后加入待发送多媒体队列，支持与照片一起发送） */}
      <DoodleModal
        isOpen={showDoodleModal}
        onClose={() => setShowDoodleModal(false)}
        onSaveDoodle={(dataUrl) => {
          setAttachedImages((prev) => [...prev, dataUrl]);
          setShowDoodleModal(false);
        }}
      />

      {/* 默契同频战报详情弹窗 */}
      <SyncReportDetailModal
        isOpen={Boolean(viewingSyncReport)}
        snapshot={viewingSyncReport}
        hostLabel={role === 'host' ? nickname : partnerNickname}
        guestLabel={role === 'host' ? partnerNickname : nickname}
        onClose={() => setViewingSyncReport(null)}
      />

      {/* 盲写折纸故事全文详情弹窗 */}
      <FoldStoryDetailModal
        isOpen={Boolean(viewingFoldStory)}
        session={viewingFoldStory?.session || null}
        lines={viewingFoldStory?.lines || []}
        onClose={() => setViewingFoldStory(null)}
      />

      {/* 大图预览灯箱 */}
      {previewImage && (
        <div
          onClick={() => setPreviewImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in cursor-zoom-out"
        >
          <img
            src={previewImage}
            alt="full preview"
            className="max-w-[95vw] max-h-[90vh] rounded-2xl shadow-2xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
