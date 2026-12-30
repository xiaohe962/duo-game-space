import { supabase } from './supabase/client';
import type { GuessQuestion, GuessRecord, GuessSession, DrawMessage, DrawSession } from './types';

export type GuessState = {session: GuessSession; questions: GuessQuestion[]; records: GuessRecord[]};
export type DrawState = {session: DrawSession; messages: DrawMessage[]; now: number; board?: unknown; seq?: number};
export type GameAction = 'load' | 'select' | 'take' | 'next' | 'restart' | 'ask' | 'answer' |
  'recall' | 'hint' | 'guess' | 'surrender' | 'message' | 'timeout';

export async function playGame<T extends 'guess' | 'draw'>(
  game: T, room: string, id: string | null, action: GameAction, args: object = {}
): Promise<T extends 'guess' ? GuessState : DrawState> {
  const { data, error } = await supabase.rpc('duo_' + game, {
    p_room: room, p_id: id, p_action: action, p_args: args,
  });
  if (error) throw new Error(error.code === 'PGRST202'
    ? '游戏数据库尚未升级，请先执行 v18 迁移。' : error.message);
  if (!data?.session?.id || data.session.pair_code !== room) throw new Error('无法取得本局信息，请刷新');
  return data;
}

export function olderRound(incoming: GuessSession | DrawSession, current: GuessSession | DrawSession | null) {
  if (!current || current.pair_code !== incoming.pair_code) return false;
  if (incoming.id === current.id) return (incoming.revision ?? 0) < (current.revision ?? 0);
  // Postgres timestamps have microsecond precision. Preserve it on rapid restarts.
  return incoming.created_at < current.created_at;
}
