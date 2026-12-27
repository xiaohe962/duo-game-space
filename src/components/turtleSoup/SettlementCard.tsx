'use client';

import React from 'react';
import { Check, CheckCircle2, Eye, RotateCcw, Send, Sparkles, Trophy } from 'lucide-react';
import { formatElapsedTime } from '@/lib/turtleSoup/storage';
import {
  MODE_META,
  SOUP_TYPE_META,
  type TurtleSoupMessage,
  type TurtleSoupSession,
} from '@/lib/turtleSoup/types';

interface SettlementCardProps {
  session: TurtleSoupSession;
  messages: TurtleSoupMessage[];
  publishing: boolean;
  onPublishToMoments: () => Promise<void>;
  onPlayAgain: () => void;
}

export function SettlementCard({
  session,
  messages,
  publishing,
  onPublishToMoments,
  onPlayAgain,
}: SettlementCardProps) {
  const isSolved = session.status === 'solved';
  const questionCount = messages.filter((m) => m.msg_type === 'question').length;
  const elapsed = formatElapsedTime(session.started_at, session.ended_at);
  const soupMeta = SOUP_TYPE_META[session.soup_type];
  const modeMeta = MODE_META[session.mode];
  const alreadyPublished = Boolean(session.moment_post_id);

  return (
    <section
      className="bg-white rounded-2xl border border-[#BDC6E3] shadow-sm p-4 space-y-3.5"
      data-testid="turtle-settlement-card"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`w-9 h-9 rounded-xl flex items-center justify-center ${
              isSolved ? 'bg-emerald-100 text-emerald-700' : 'bg-[#EEF3FD] text-[#545E79]'
            }`}
          >
            {isSolved ? <Trophy className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
          </span>
          <div>
            <h3 className="text-base font-extrabold text-[#2C3345]">
              {isSolved ? '成功还原汤底！' : '汤底已揭晓'}
            </h3>
            <p className="text-[11px] text-[#64708F]">
              {soupMeta.label} · {modeMeta.shortLabel} · 《{session.puzzle_snapshot.title}》
            </p>
          </div>
        </div>
      </div>

      {/* 统计条 */}
      <div className="grid grid-cols-4 gap-2 text-center">
        <div className="p-2 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE]">
          <div className="text-sm font-extrabold text-[#2C3345] font-mono">
            {session.matched_point_ids.length}/{session.puzzle_snapshot.key_points.length}
          </div>
          <div className="text-[10px] text-[#64708F]">命中真相</div>
        </div>
        <div className="p-2 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE]">
          <div className="text-sm font-extrabold text-[#2C3345] font-mono">{questionCount}</div>
          <div className="text-[10px] text-[#64708F]">总提问</div>
        </div>
        <div className="p-2 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE]">
          <div className="text-sm font-extrabold text-[#2C3345] font-mono">{session.hint_count}/3</div>
          <div className="text-[10px] text-[#64708F]">已用提示</div>
        </div>
        <div className="p-2 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE]">
          <div className="text-xs font-extrabold text-[#2C3345] font-mono leading-5">{elapsed}</div>
          <div className="text-[10px] text-[#64708F]">本局用时</div>
        </div>
      </div>

      {/* 完整汤底 */}
      <div className="p-3 rounded-xl bg-[#EEF3FD]/70 border border-[#CAD4EE] space-y-1.5">
        <div className="text-[11px] font-bold text-[#545E79]">完整汤底</div>
        <p className="text-xs sm:text-sm text-[#2C3345] leading-relaxed">
          {session.puzzle_snapshot.bottom}
        </p>
      </div>

      {/* 核心真相点列表 */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-bold text-[#545E79]">核心真相点</div>
        <div className="space-y-1">
          {session.puzzle_snapshot.key_points.map((kp) => {
            const hit = session.matched_point_ids.includes(kp.id);
            return (
              <div
                key={kp.id}
                className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-start gap-2 ${
                  hit
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-[#F5F8FE] border-[#CAD4EE] text-[#545E79]'
                }`}
              >
                <span className="mt-0.5 shrink-0">
                  {hit ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Check className="w-3.5 h-3.5 text-[#9BA8C8]" />
                  )}
                </span>
                <span className="leading-snug">{kp.text}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* AI 复盘 */}
      {session.ai_recap && (
        <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
          <Sparkles className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-bold text-[11px] text-amber-800">AI 复盘</div>
            <p className="leading-relaxed">{session.ai_recap}</p>
          </div>
        </div>
      )}

      {/* 底部操作 */}
      <div className="flex flex-col sm:flex-row gap-2 pt-1">
        <button
          type="button"
          disabled={alreadyPublished || publishing}
          onClick={onPublishToMoments}
          data-testid="publish-moments-btn"
          className={`flex-1 py-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
            alreadyPublished
              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              : 'bg-[#EEF3FD] hover:bg-[#D8E2FD] text-[#2C3345] border border-[#BDC6E3]'
          }`}
        >
          {alreadyPublished ? (
            <>
              <Check className="w-4 h-4" />
              已发布纯结果动态
            </>
          ) : (
            <>
              <Send className="w-3.5 h-3.5" />
              {publishing ? '发布中...' : '发布结果到动态空间（无剧透）'}
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onPlayAgain}
          data-testid="turtle-play-again-btn"
          className="flex-1 py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          再来一局
        </button>
      </div>
    </section>
  );
}
