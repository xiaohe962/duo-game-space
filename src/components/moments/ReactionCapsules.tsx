'use client';

import React, { useState } from 'react';
import { PostReaction } from '@/lib/types';
import { SmilePlus } from 'lucide-react';

interface ReactionCapsulesProps {
  postId: string;
  reactions: PostReaction[];
  currentUserId: string;
  onToggleReaction: (postId: string, emoji: string) => void;
  alignRight?: boolean;
  compact?: boolean;
  showTrigger?: boolean;
}

export const PRESET_EMOJIS = ['❤️', '🌸', '👏', '🥺', '⚡', '🎉'];

export default function ReactionCapsules({
  postId,
  reactions,
  currentUserId,
  onToggleReaction,
  alignRight = false,
  compact = false,
  showTrigger = true,
}: ReactionCapsulesProps) {
  const [showPicker, setShowPicker] = useState(false);

  // 聚合该动态的所有表情计数及本人是否已点赞（严格过滤当前动态 postId，确保各对话框表情独立）
  const reactionMap = React.useMemo(() => {
    const map: Record<string, { count: number; hasReacted: boolean; names: string[] }> = {};
    reactions.forEach((r) => {
      if (r.post_id !== postId) return;
      if (!map[r.emoji]) {
        map[r.emoji] = { count: 0, hasReacted: false, names: [] };
      }
      map[r.emoji].count += 1;
      map[r.emoji].names.push(r.user_nickname);
      if (r.user_id === currentUserId) {
        map[r.emoji].hasReacted = true;
      }
    });
    return map;
  }, [reactions, currentUserId, postId]);

  const emojiList = Object.entries(reactionMap);

  const handleSelectEmoji = (emoji: string) => {
    onToggleReaction(postId, emoji);
    setShowPicker(false);
  };

  if (!showTrigger && emojiList.length === 0) return null;

  return (
    <div className={`flex items-center flex-wrap relative ${compact ? 'gap-1 pt-0.5' : 'gap-1.5 pt-2'}`}>
      {/* 已有表态胶囊 */}
      {emojiList.map(([emoji, data]) => (
        <button
          key={emoji}
          type="button"
          onClick={() => onToggleReaction(postId, emoji)}
          className={`inline-flex items-center gap-1 rounded-full transition-all border ${
            compact ? 'px-1.5 py-0.5 text-[11px] leading-none' : 'px-2.5 py-1 text-xs'
          } ${
            data.hasReacted
              ? 'bg-blue-50/80 border-blue-400 text-blue-700 font-bold shadow-2xs'
              : 'bg-white/90 border-[#BDC6E3]/80 text-[#545E79] hover:bg-white'
          }`}
          title={data.names.join(', ')}
        >
          <span>{emoji}</span>
          <span className={`font-mono ${compact ? 'text-[10px]' : 'text-[11px]'}`}>{data.count}</span>
        </button>
      ))}

      {/* 展开 Emoji 选择面板按钮 */}
      {showTrigger && <div className="relative">
        <button
          type="button"
          onClick={() => setShowPicker(!showPicker)}
          className="w-7 h-7 rounded-full bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-400 hover:text-slate-700 flex items-center justify-center text-xs transition-colors"
          title="添加表情表态"
        >
          <SmilePlus className="w-3.5 h-3.5" />
        </button>

        {showPicker && (
          <div className={`absolute ${alignRight ? 'right-0' : 'left-0'} bottom-full mb-1.5 z-30 flex items-center gap-1 bg-white border border-slate-200 rounded-full px-2 py-1 shadow-lg animate-fade-in max-w-[calc(100vw-2rem)]`}>
            {PRESET_EMOJIS.map((emoji) => {
              const hasReacted = reactionMap[emoji]?.hasReacted;
              return (
                <button
                  type="button"
                  key={emoji}
                  onClick={() => handleSelectEmoji(emoji)}
                  className={`w-7 h-7 rounded-full flex items-center justify-center text-sm transition-transform hover:scale-125 ${
                    hasReacted ? 'bg-blue-50 ring-1 ring-blue-400' : ''
                  }`}
                >
                  {emoji}
                </button>
              );
            })}
          </div>
        )}
      </div>}
    </div>
  );
}
