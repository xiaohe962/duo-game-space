import { useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '@/lib/supabase/client';
import type { CouplePost } from '@/lib/types';

export const MAX_IMAGES = 6;
const SIGNED_SECONDS = 900;

// Old posts used public links or inline JPEGs. Only re-sign objects in this room.
export function parseImages(imageUrl: string | null | undefined): string[] {
  if (!imageUrl || typeof imageUrl !== 'string') return [];
  if (imageUrl.startsWith('[')) {
    try {
      const list: unknown = JSON.parse(imageUrl);
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
  }
  return imageUrl.split('||').filter(Boolean);
}

function mediaPath(value: string, room: string): string | null {
  const raw = value.split('/storage/v1/object/public/chat-media/').pop()?.split(/[?#]/)[0];
  if (!raw?.startsWith(room + '/') || raw.includes('..') || !/^[a-zA-Z0-9_./-]+$/.test(raw)) return null;
  return raw;
}

export function useMomentMedia(posts: CouplePost[], room: string | null) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState(false);
  const expires = useRef(new Map<string, number>());
  const paths = useMemo(() => {
    const distinct = new Set<string>();
    if (room) for (const post of posts) {
      if (post.pair_code !== room) continue;
      for (const img of parseImages(post.image_url)) {
        const path = mediaPath(img, room);
        if (path) distinct.add(path);
      }
    }
    return Array.from(distinct);
  }, [posts, room]);
  useEffect(() => {
    setUrls({});
    setError(false);
    expires.current.clear();
  }, [room]);
  useEffect(() => {
    if (!room || !isSupabaseConfigured || !paths.length) return;
    let active = true;
    let signing = false;
    const refresh = async () => {
      if (signing || document.visibilityState === 'hidden') return;
      const missing = paths.filter((p) => (expires.current.get(p) || 0) < Date.now() + 90000);
      if (!missing.length) return;
      signing = true;
      let failed = false;
      try {
        for (let i = 0; i < missing.length; i += 100) {
          const slice = missing.slice(i, i + 100);
          const { data, error } = await supabase.storage.from('chat-media').createSignedUrls(slice, SIGNED_SECONDS);
          if (!active) return;
          if (error || !data) throw new Error('无法获取照片');
          const signed: Record<string, string> = {};
          for (const item of data) {
            if (!item.path || !item.signedUrl) { failed = true; continue; }
            signed[item.path] = item.signedUrl;
            expires.current.set(item.path, Date.now() + SIGNED_SECONDS * 1000);
          }
          setUrls((old) => ({ ...old, ...signed }));
        }
        if (active) setError(failed);
      } catch {
        if (active) setError(true);
      } finally {
        signing = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [paths, room]);

  return {
    error,
    resolveImages: (value?: string | null) => parseImages(value).flatMap((img) => {
      if (/^data:image\/(jpeg|png|webp|gif);base64,/i.test(img)) return [img];
      const path = room && mediaPath(img, room);
      return path && urls[path] ? [urls[path]] : [];
    }),
  };
}

export async function withMediaTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('图片上传超时，附件已保留，请重试')), 20000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

