'use client';

import React, { useState, useEffect } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  FastForward,
  Lock,
  Sparkles,
} from 'lucide-react';
import {
  formatAnswerLabel,
  SYNC_CATEGORY_META,
  SYNC_TYPE_META,
  type PlayerSlot,
  type SyncAnswerPayload,
  type SyncBinaryPayload,
  type SyncFourChoicePayload,
  type SyncRoundState,
  type SyncSliderPayload,
  type SyncWordPayload,
} from '@/lib/syncMatch/types';

interface SyncRoundCardProps {
  round: SyncRoundState;
  mySlot: PlayerSlot;
  myNickname: string;
  partnerNickname: string;
  busy: boolean;
  countdownNum: number | null;
  hasMoreUnanswered: boolean;
  onLockAnswer: (payload: SyncAnswerPayload) => Promise<void>;
  onVoteWordMatch: () => Promise<void>;
  onNextReady: () => Promise<void>;
  onForceNext: () => Promise<void>;
}

export function SyncRoundCard({
  round,
  mySlot,
  myNickname,
  partnerNickname,
  busy,
  countdownNum,
  hasMoreUnanswered,
  onLockAnswer,
  onVoteWordMatch,
  onNextReady,
  onForceNext,
}: SyncRoundCardProps) {
  const [selectedIdx, setSelectedIdx] = useState<string>('');
  const [sliderVal, setSliderVal] = useState<number>(50);
  const [wordText, setWordText] = useState<string>('');

  useEffect(() => {
    setSelectedIdx('');
    setSliderVal(50);
    setWordText('');
  }, [round.id]);

  const catMeta = SYNC_CATEGORY_META[round.category];
  const typeMeta = SYNC_TYPE_META[round.prompt_type];
  const isLocked = Boolean(round.my_locked_at || round.my_answer);
  const isRevealed = Boolean(round.revealed_at);
  const myVotedMatch = round.manual_match_votes.includes(mySlot);
  const myNextReady = round.next_ready_slots.includes(mySlot);
  const questionText = (round.prompt_payload as any)?.question || '';

  const handleConfirmLock = () => {
    if (busy || isLocked) return;
    if (round.prompt_type === 'binary' || round.prompt_type === 'four_choice') {
      if (selectedIdx === '') return;
      onLockAnswer({ value: selectedIdx });
    } else if (round.prompt_type === 'slider') {
      onLockAnswer({ value: Math.round(sliderVal) });
    } else {
      const clean = wordText.trim();
      if (!clean) return;
      onLockAnswer({ value: clean });
    }
  };

  // 仪式感 3-2-1 翻牌倒计时视图
  if (isRevealed && countdownNum !== null && countdownNum > 0) {
    return (
      <div
        className="bg-white rounded-2xl border border-[#545E79] shadow-lg p-8 text-center space-y-3"
        data-testid="sync-countdown-overlay"
      >
        <div className="text-xs font-bold text-[#64708F]">双方已锁定，即将同步翻牌…</div>
        <div className="w-20 h-20 mx-auto rounded-full bg-[#545E79] text-white text-4xl font-extrabold font-mono flex items-center justify-center shadow-md animate-pulse">
          {countdownNum}
        </div>
        <p className="text-xs text-[#9BA8C8]">{questionText}</p>
      </div>
    );
  }

  return (
    <section
      className="bg-white rounded-2xl border border-[#BDC6E3] shadow-sm overflow-hidden transition-all"
      data-testid="sync-round-card"
      data-round-index={round.round_index}
      data-revealed={isRevealed ? 'true' : 'false'}
    >
      {/* 题目头部 */}
      <div className="px-4 pt-4 pb-3 border-b border-[#EEF3FD] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="px-2 py-0.5 rounded-md bg-[#2C3345] text-white text-[10px] font-bold font-mono">
              #{round.round_index + 1}
            </span>
            <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${catMeta.bg} ${catMeta.text} ${catMeta.border}`}>
              {catMeta.label}
            </span>
            <span className="px-2 py-0.5 rounded-md bg-[#F5F8FE] border border-[#CAD4EE] text-[10px] font-semibold text-[#545E79]">
              {typeMeta.label}
            </span>
            {round.prompt_source === 'ai' && (
              <span className="px-1.5 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-[10px] font-semibold text-indigo-700 inline-flex items-center gap-0.5">
                <Sparkles className="w-2.5 h-2.5" />
                AI
              </span>
            )}
          </div>

          {!isRevealed && round.partner_locked && !isLocked && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-800">
              <Lock className="w-2.5 h-2.5" />
              对方已锁定，等你翻牌
            </span>
          )}
        </div>

        <h2 className="text-base sm:text-lg font-extrabold text-[#2C3345] leading-snug">
          {questionText}
        </h2>
      </div>

      {/* 主体：作答态 / 锁定等待态 / 揭晓对比态 */}
      <div className="p-4 space-y-4">
        {!isLocked && (
          <>
            {(round.prompt_type === 'binary' || round.prompt_type === 'four_choice') && (
              <div
                className={
                  round.prompt_type === 'binary'
                    ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
                    : 'grid grid-cols-1 gap-2'
                }
              >
                {(round.prompt_payload as SyncBinaryPayload | SyncFourChoicePayload).options.map((opt, idx) => {
                  const active = selectedIdx === String(idx);
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setSelectedIdx(String(idx))}
                      data-sync-option={idx}
                      className={`p-3.5 rounded-xl border text-left text-sm font-semibold transition-all active:scale-[0.98] flex items-center gap-2.5 ${
                        active
                          ? 'bg-[#545E79] text-white border-[#545E79] shadow-xs'
                          : 'bg-[#F5F8FE] hover:bg-[#EEF3FD] text-[#2C3345] border-[#CAD4EE]'
                      }`}
                    >
                      <span
                        className={`w-6 h-6 rounded-full text-xs font-bold font-mono flex items-center justify-center shrink-0 ${
                          active ? 'bg-white/20 text-white' : 'bg-white border border-[#CAD4EE] text-[#545E79]'
                        }`}
                      >
                        {String.fromCharCode(65 + idx)}
                      </span>
                      <span className="leading-snug">{opt}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {round.prompt_type === 'slider' && (() => {
              const p = round.prompt_payload as SyncSliderPayload;
              return (
                <div className="space-y-3 py-2">
                  <div className="text-center">
                    <span className="inline-block px-3.5 py-1 rounded-full bg-[#EEF3FD] border border-[#BDC6E3] text-xl font-extrabold font-mono text-[#2C3345]">
                      {sliderVal}
                    </span>
                  </div>
                  {/* 加大触控热区的滑条，方便手机大拇指拖动 */}
                  <div className="py-3 px-1">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={sliderVal}
                      onChange={(e) => setSliderVal(Number(e.target.value))}
                      data-testid="sync-slider-input"
                      className="w-full h-3 bg-[#CAD4EE] rounded-full appearance-none cursor-pointer accent-[#545E79]"
                      style={{ touchAction: 'pan-x' }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 text-xs font-medium text-[#64708F]">
                    <span>0 · {p.min_label}</span>
                    <span className="text-right">{p.max_label} · 100</span>
                  </div>
                </div>
              );
            })()}

            {round.prompt_type === 'word' && (() => {
              const p = round.prompt_payload as SyncWordPayload;
              return (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={wordText}
                    maxLength={24}
                    onChange={(e) => setWordText(e.target.value)}
                    placeholder={p.placeholder || '输入一个短词'}
                    data-testid="sync-word-input"
                    className="w-full px-4 py-3 rounded-xl border border-[#BDC6E3] bg-[#F5F8FE] text-base text-[#2C3345] font-semibold text-center focus:outline-none focus:ring-2 focus:ring-[#545E79]"
                  />
                  <p className="text-[11px] text-[#9BA8C8] text-center">
                    填写一个短词，揭晓时自动忽略标点空格与大小写对比
                  </p>
                </div>
              );
            })()}

            <button
              type="button"
              disabled={
                busy ||
                ((round.prompt_type === 'binary' || round.prompt_type === 'four_choice') && selectedIdx === '') ||
                (round.prompt_type === 'word' && !wordText.trim())
              }
              onClick={handleConfirmLock}
              data-testid="sync-lock-btn"
              className="w-full py-3 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors"
            >
              <Lock className="w-4 h-4" />
              <span>锁定我的答案</span>
            </button>
          </>
        )}

        {/* 已锁定，等待对方（异步允许先答下一题） */}
        {isLocked && !isRevealed && (
          <div className="space-y-3 text-center py-2" data-testid="sync-waiting-box">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#EEF3FD] border border-[#BDC6E3] text-xs font-semibold text-[#3D465C]">
              <Clock className="w-3.5 h-3.5 text-[#545E79]" />
              <span>已锁定我的选择，等待 {partnerNickname} 翻牌…</span>
            </div>

            <div className="p-3 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] text-xs text-[#545E79]">
              我的答案：
              <strong className="text-[#2C3345] ml-1">
                {formatAnswerLabel(round.prompt_type, round.prompt_payload, round.my_answer)}
              </strong>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={onForceNext}
              data-testid="sync-async-next-btn"
              className="w-full py-2.5 rounded-xl bg-white hover:bg-[#EEF3FD] border border-[#BDC6E3] text-[#545E79] text-xs font-bold inline-flex items-center justify-center gap-1.5"
            >
              <FastForward className="w-3.5 h-3.5" />
              <span>先答下一题（异步连抽）</span>
            </button>
          </div>
        )}

        {/* 已揭晓对比态 */}
        {isRevealed && (
          <div className="space-y-3.5 animate-fade-in" data-testid="sync-revealed-box">
            {/* 命中状态横幅 */}
            <div
              className={`px-3 py-2 rounded-xl border flex items-center justify-between text-xs font-bold ${
                round.is_matched
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-[#EEF3FD] border-[#CAD4EE] text-[#545E79]'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                {round.is_matched ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Sparkles className="w-4 h-4 text-[#545E79]" />
                )}
                <span>{round.is_matched ? '默契同频！' : '想法各具特色～'}</span>
              </span>
              <span className="font-mono">得分 {round.match_score ?? 0}</span>
            </div>

            {/* 滑条题专属 0-100 双气泡差值连线 */}
            {round.prompt_type === 'slider' ? (() => {
              const p = round.prompt_payload as SyncSliderPayload;
              const myV = Math.max(0, Math.min(100, Number(round.my_answer?.value ?? 50)));
              const ptV = Math.max(0, Math.min(100, Number(round.partner_answer?.value ?? 50)));
              const diff = Math.abs(Math.round(myV - ptV));
              const left = Math.min(myV, ptV);
              const width = Math.abs(myV - ptV);
              return (
                <div className="p-3.5 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] space-y-4">
                  <div className="text-center text-xs font-bold text-[#3D465C]">
                    相差 <span className="font-mono text-sm text-[#2C3345]">{diff}</span> 分
                    {diff <= 15 && <span className="ml-1.5 text-emerald-700">（≤15 算默契命中）</span>}
                  </div>
                  <div className="relative h-14 px-2">
                    {/* 主轴线 */}
                    <div className="absolute left-2 right-2 top-8 h-2 rounded-full bg-[#CAD4EE]/70" />
                    {/* 差值连线 */}
                    <div
                      className={`absolute top-8 h-2 rounded-full ${round.is_matched ? 'bg-emerald-500' : 'bg-[#545E79]'}`}
                      style={{
                        left: `calc(${left}% * 0.96 + 2%)`,
                        width: `max(4px, calc(${width}% * 0.96))`,
                      }}
                    />
                    {/* 我的气泡 */}
                    <div
                      className="absolute -translate-x-1/2 flex flex-col items-center"
                      style={{ left: `calc(${myV}% * 0.96 + 2%)`, top: '0px' }}
                    >
                      <span className="px-1.5 py-0.5 rounded bg-[#545E79] text-white text-[10px] font-bold whitespace-nowrap">
                        我 {Math.round(myV)}
                      </span>
                      <span className="w-3.5 h-3.5 rounded-full bg-[#545E79] border-2 border-white shadow mt-1" />
                    </div>
                    {/* 对方气泡 */}
                    <div
                      className="absolute -translate-x-1/2 flex flex-col items-center"
                      style={{ left: `calc(${ptV}% * 0.96 + 2%)`, top: '30px' }}
                    >
                      <span className="w-3.5 h-3.5 rounded-full bg-amber-500 border-2 border-white shadow mb-1" />
                      <span className="px-1.5 py-0.5 rounded bg-amber-500 text-white text-[10px] font-bold whitespace-nowrap">
                        {partnerNickname} {Math.round(ptV)}
                      </span>
                    </div>
                  </div>
                  <div className="flex justify-between text-[10px] text-[#64708F] pt-1">
                    <span>0 · {p.min_label}</span>
                    <span>{p.max_label} · 100</span>
                  </div>
                </div>
              );
            })() : (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-3 rounded-xl bg-[#EEF3FD] border border-[#BDC6E3] space-y-1 text-center">
                  <div className="text-[10px] font-semibold text-[#64708F] truncate">{myNickname}（我）</div>
                  <div className="text-sm font-extrabold text-[#2C3345] break-words">
                    {formatAnswerLabel(round.prompt_type, round.prompt_payload, round.my_answer)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-1 text-center">
                  <div className="text-[10px] font-semibold text-amber-700 truncate">{partnerNickname}</div>
                  <div className="text-sm font-extrabold text-amber-950 break-words">
                    {formatAnswerLabel(round.prompt_type, round.prompt_payload, round.partner_answer)}
                  </div>
                </div>
              </div>
            )}

            {/* word 题型字面不一致时，双方可点「算我们默契！」改判 */}
            {round.prompt_type === 'word' && !round.is_matched && (
              <button
                type="button"
                disabled={myVotedMatch}
                onClick={onVoteWordMatch}
                data-testid="sync-word-vote-btn"
                className={`w-full py-2 rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  myVotedMatch
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-amber-50 hover:bg-amber-100 border-amber-200 text-amber-800'
                }`}
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {myVotedMatch
                    ? `已投「算我们默契」（${round.manual_match_votes.length}/2，等对方同意）`
                    : `算我们默契！（${round.manual_match_votes.length}/2）`}
                </span>
              </button>
            )}

            {/* 推进按钮 */}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={hasMoreUnanswered ? onForceNext : onNextReady}
                data-testid="sync-next-ready-btn"
                className={`flex-[2] py-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  myNextReady
                    ? 'bg-[#EEF3FD] text-[#545E79] border border-[#BDC6E3]'
                    : 'bg-[#545E79] hover:bg-[#3D465C] text-white'
                }`}
              >
                <ArrowRight className="w-3.5 h-3.5" />
                <span>
                  {hasMoreUnanswered
                    ? '继续补答下一题'
                    : myNextReady
                    ? `等待对方下一题 (${round.next_ready_slots.length}/2)`
                    : `下一题 (${round.next_ready_slots.length}/2)`}
                </span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={onForceNext}
                data-testid="sync-force-next-btn"
                className="flex-1 py-2.5 rounded-xl bg-white hover:bg-[#F5F8FE] border border-[#BDC6E3] text-[#545E79] text-xs font-semibold"
              >
                直接下一题
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
