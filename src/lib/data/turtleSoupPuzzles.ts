import type { BuiltinTurtleSoupPuzzle, TurtleSoupType } from '@/lib/turtleSoup/types';

// 完整题库在数据库，仅将选题目录打包至浏览器。
export const BUILTIN_TURTLE_SOUP_PUZZLES: BuiltinTurtleSoupPuzzle[] = [
  {"id":"ts_clear_1","title":"雨天的电梯","soup_type":"clear","difficulty":1},
  {"id":"ts_clear_2","title":"没湿的头发","soup_type":"clear","difficulty":1},
  {"id":"ts_clear_3","title":"半夜的敲门声","soup_type":"clear","difficulty":2},
  {"id":"ts_clear_4","title":"双倍小费","soup_type":"clear","difficulty":2},
  {"id":"ts_clear_5","title":"不肯下车的乘客","soup_type":"clear","difficulty":2},
  {"id":"ts_red_1","title":"深夜的合照","soup_type":"red","difficulty":2},
  {"id":"ts_red_2","title":"多余的脚步声","soup_type":"red","difficulty":2},
  {"id":"ts_red_3","title":"双胞胎的体检","soup_type":"red","difficulty":3},
  {"id":"ts_red_4","title":"倒走的挂钟","soup_type":"red","difficulty":2},
  {"id":"ts_red_5","title":"永远响着的闹钟","soup_type":"red","difficulty":3},
  {"id":"ts_black_1","title":"完美雕塑","soup_type":"black","difficulty":2},
  {"id":"ts_black_2","title":"特殊的肉汤","soup_type":"black","difficulty":2},
  {"id":"ts_black_3","title":"安静的地下室","soup_type":"black","difficulty":3},
  {"id":"ts_black_4","title":"遗嘱里的画","soup_type":"black","difficulty":2},
  {"id":"ts_black_5","title":"失灵的门铃","soup_type":"black","difficulty":3},
  {"id":"ts_couple_1","title":"多买的一杯奶茶","soup_type":"couple","difficulty":1},
  {"id":"ts_couple_2","title":"消失的零钱","soup_type":"couple","difficulty":1},
  {"id":"ts_couple_3","title":"每天晚十分钟的闹钟","soup_type":"couple","difficulty":2},
  {"id":"ts_couple_4","title":"总写错的名字","soup_type":"couple","difficulty":2},
  {"id":"ts_couple_5","title":"永远输掉的猜拳","soup_type":"couple","difficulty":1},
];

export function getBuiltinPuzzlesByType(soupType?: TurtleSoupType | 'all'): BuiltinTurtleSoupPuzzle[] {
  if (!soupType || soupType === 'all') return BUILTIN_TURTLE_SOUP_PUZZLES;
  return BUILTIN_TURTLE_SOUP_PUZZLES.filter((p) => p.soup_type === soupType);
}
