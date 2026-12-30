import { supabase } from '@/lib/supabase/client';
import { getAIConfig } from './config';

type Action = 'start' | 'question' | 'guess' | 'hint';

// The judge needs the solution. Keep it out of the guessing browser.
export async function turtleAI<T>(
  pairCode: string, action: Action, params: object, signal?: AbortSignal
): Promise<T> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new Error('请先重新登录');
  const { provider, apiKey, model, baseUrl } = getAIConfig(pairCode);
  if (!apiKey || provider === 'none') throw new Error('请先设置 AI 密钥');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 64000);
  try {
    const response = await fetch('/turtle-ai', {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.session.access_token },
      body: JSON.stringify({ roomCode: pairCode, action, params, config: { provider, apiKey, model, baseUrl } }),
      signal: controller.signal,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.error) {
      throw new Error(result?.error || '海龟汤裁判未就绪，请检查 Worker 配置');
    }
    return result as T;
  } catch (err) {
    if (controller.signal.aborted && !signal?.aborted) throw new Error('裁判响应超时，请刷新查看结果');
    throw err;
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timer);
  }
}
