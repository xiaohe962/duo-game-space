'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  X,
  Key,
  Sparkles,
  Check,
  ExternalLink,
  ShieldCheck,
  Trash2,
  Users,
  Settings,
  RefreshCw,
  Loader2,
  User,
  LogOut,
  Unlink,
} from 'lucide-react';
import {
  getAIConfig,
  saveRoomSharedAIConfig,
  clearRoomAIConfig,
  pullRemoteRoomAIConfig,
  AIProvider,
  AIConfig,
} from '@/lib/ai/guessAI';
import { usePairAuth } from '@/context/PairAuthContext';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onConfigSaved?: () => void;
}

export default function GlobalSettingsModal({ isOpen, onClose, onConfigSaved }: Props) {
  const router = useRouter();
  const { account, pairCode, nickname, partnerNickname, sendBroadcast, updateNickname, leaveRoom, signOutAccount } = usePairAuth();

  const [provider, setProvider] = useState<AIProvider>('openai');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [updatedBy, setUpdatedBy] = useState<string | undefined>(undefined);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [editNick, setEditNick] = useState(nickname);
  const [nickSaved, setNickSaved] = useState(false);
  const [savingNick, setSavingNick] = useState(false);
  const [leavingRoom, setLeavingRoom] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      // 1. 先读取本地当前有效配置
      const cfg = getAIConfig(pairCode || undefined);
      if (cfg.provider !== 'none') {
        setProvider(cfg.provider);
        setApiKey(cfg.apiKey || '');
        setBaseUrl(cfg.baseUrl || '');
        setModel(cfg.model || '');
        setUpdatedBy(cfg.updatedBy);
      } else {
        setProvider('openai');
        setApiKey('');
        setBaseUrl('https://api.deepseek.com');
        setModel('deepseek-chat');
        setUpdatedBy(undefined);
      }
      setSavedSuccess(false);
      setEditNick(nickname);
      setNickSaved(false);

      // 2. 若已配对，主动从云端拉取一次最新共享配置
      if (pairCode) {
        setLoadingRemote(true);
        pullRemoteRoomAIConfig(pairCode)
          .then((remoteCfg) => {
            if (remoteCfg && remoteCfg.apiKey) {
              setProvider(remoteCfg.provider);
              setApiKey(remoteCfg.apiKey);
              setBaseUrl(remoteCfg.baseUrl || '');
              setModel(remoteCfg.model || '');
              setUpdatedBy(remoteCfg.updatedBy);
            }
          })
          .finally(() => {
            setLoadingRemote(false);
          });
      }
    }
  }, [isOpen, pairCode, nickname]);

  if (!isOpen) return null;

  const handleProviderChange = (p: AIProvider) => {
    setProvider(p);
    if (p === 'openai') {
      if (!baseUrl || baseUrl.includes('google')) setBaseUrl('https://api.deepseek.com');
      if (!model || model.includes('gemini')) setModel('deepseek-chat');
    } else if (p === 'gemini') {
      setBaseUrl('');
      setModel('gemini-2.5-flash');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim()) {
      alert('请输入有效的 API Key');
      return;
    }

    await saveRoomSharedAIConfig({
      pairCode: pairCode || '',
      config: {
        provider,
        apiKey: apiKey.trim(),
        baseUrl: baseUrl.trim() || undefined,
        model: model.trim() || undefined,
      },
      authorNickname: nickname || '玩家',
      broadcastFn: sendBroadcast,
    });

    setSavedSuccess(true);
    onConfigSaved?.();
    setTimeout(() => {
      onClose();
    }, 600);
  };

  const handleSaveNickname = async () => {
    const clean = editNick.trim();
    if (!clean) return;
    setSavingNick(true);
    try {
      await updateNickname(clean);
      setNickSaved(true);
      setTimeout(() => setNickSaved(false), 1800);
    } finally {
      setSavingNick(false);
    }
  };

  const handleClear = async () => {
    if (window.confirm('确定要清除本房间共享的 API Key 吗？清除后双方均需重新配置。')) {
      await clearRoomAIConfig(pairCode || undefined, sendBroadcast);
      setApiKey('');
      setUpdatedBy(undefined);
      setSavedSuccess(false);
      onConfigSaved?.();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
      <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-[#BDC6E3] overflow-hidden">
        {/* 标题栏 */}
        <div className="p-4 border-b border-[#BDC6E3]/60 flex items-center justify-between bg-[#F5F8FE]">
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-[#545E79] text-white flex items-center justify-center shadow-xs">
              <Settings className="w-4 h-4 text-[#D8E2FD]" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-[#2C3345]">全局设置与房间共享 AI</h3>
              <p className="text-[11px] text-[#64708F]">
                {account ? `账号: @${account.username} · 跨设备自动同步` : (pairCode ? '双端实时共享设置' : '配置大模型 API Key 算力')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-slate-200/60 text-[#64708F] hover:text-[#2C3345] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 内容表单 */}
        <div className="max-h-[78vh] overflow-y-auto">
          <div className="px-5 pt-4 pb-3 border-b border-[#BDC6E3]/50 bg-[#F7FAFE] space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-[#2C3345]">
                <User className="w-3.5 h-3.5 text-[#545E79]" />
                <span>当前账号</span>
                {account?.username && (
                  <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[#EEF3FD] text-[#545E79] border border-[#BDC6E3]/70">
                    @{account.username}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                {pairCode && (
                  <button
                    type="button"
                    disabled={leavingRoom}
                    onClick={async () => {
                      if (typeof window !== 'undefined' && !window.confirm('确认退出当前房间？退出后将解除房间绑定（保留历史记录），并可重新生成或输入匹配码加入新房间。')) {
                        return;
                      }
                      setLeavingRoom(true);
                      setLeaveError(null);
                      try {
                        await leaveRoom();
                        onClose();
                        router.replace('/');
                      } catch (err: any) {
                        setLeaveError(err?.message || '退出房间失败，请重试');
                      } finally {
                        setLeavingRoom(false);
                      }
                    }}
                    className="text-[11px] text-amber-700 hover:text-amber-800 disabled:text-slate-400 font-medium flex items-center gap-1"
                  >
                    <Unlink className="w-3 h-3" />
                    {leavingRoom ? '退出中...' : '退出房间'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    onClose();
                    await signOutAccount();
                  }}
                  className="text-[11px] text-rose-600 hover:text-rose-700 font-medium flex items-center gap-1"
                >
                  <LogOut className="w-3 h-3" />
                  退出本机
                </button>
              </div>
            </div>
            {leaveError && (
              <div className="text-[11px] text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                {leaveError}
              </div>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={editNick}
                onChange={(e) => setEditNick(e.target.value)}
                maxLength={24}
                placeholder="修改显示昵称"
                className="flex-1 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-xs bg-white text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
              />
              <button
                type="button"
                onClick={handleSaveNickname}
                disabled={savingNick || !editNick.trim() || editNick.trim() === nickname}
                className="px-3 py-1.5 rounded-lg bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-[11px] font-semibold transition-colors shrink-0"
              >
                {nickSaved ? '已保存' : savingNick ? '保存中' : '改昵称'}
              </button>
            </div>
          </div>
          <form onSubmit={handleSave} className="p-5 space-y-4">
          {/* 房间双端共享状态横幅 */}
          {pairCode ? (
            <div className="bg-[#EEF3FD] border border-[#BDC6E3] rounded-xl p-3 text-xs space-y-1">
              <div className="flex items-center justify-between font-bold text-[#2C3345]">
                <div className="flex items-center gap-1.5 text-[#545E79]">
                  <Users className="w-4 h-4 text-[#545E79]" />
                  <span>房间双端共享机制已生效</span>
                </div>
                {loadingRemote && <Loader2 className="w-3 h-3 animate-spin text-[#545E79]" />}
              </div>
              <p className="text-[11px] text-[#64708F] leading-relaxed">
                只要你或 {partnerNickname} 其中一人输入并保存，房间内的两位玩家即可直接调用 AI 使用全部智能功能（如你画我猜 AI 题库、二十问猜词查证等）。
              </p>
              {updatedBy && (
                <div className="pt-1 text-[11px] font-medium text-emerald-700 flex items-center gap-1">
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>当前密钥由 @{updatedBy} 配置共享</span>
                </div>
              )}
            </div>
          ) : (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-[11px] text-slate-500">
              提示：进入双人配对房间后，所配置的 API Key 将自动同步给队友共享使用。
            </div>
          )}

          {/* 服务商选择 */}
          <div>
            <label className="block text-xs font-semibold text-[#2C3345] mb-1.5">
              大模型服务商
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleProviderChange('openai')}
                className={`py-2 px-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition-all ${
                  provider === 'openai'
                    ? 'bg-[#EEF3FD] border-[#545E79] text-[#545E79] font-bold shadow-2xs'
                    : 'border-[#BDC6E3] text-[#64708F] hover:bg-slate-50'
                }`}
              >
                <span>DeepSeek / OpenAI</span>
              </button>
              <button
                type="button"
                onClick={() => handleProviderChange('gemini')}
                className={`py-2 px-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition-all ${
                  provider === 'gemini'
                    ? 'bg-[#EEF3FD] border-[#545E79] text-[#545E79] font-bold shadow-2xs'
                    : 'border-[#BDC6E3] text-[#64708F] hover:bg-slate-50'
                }`}
              >
                <span>Google Gemini</span>
              </button>
            </div>
          </div>

          {/* API Key 输入框 */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-[#2C3345] flex items-center gap-1">
                <Key className="w-3.5 h-3.5 text-[#545E79]" />
                API Key
              </label>
              {provider === 'openai' ? (
                <a
                  href="https://platform.deepseek.com/api_keys"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-[#545E79] hover:underline flex items-center gap-0.5"
                >
                  获取 DeepSeek Key <ExternalLink className="w-2.5 h-2.5" />
                </a>
              ) : (
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-[#545E79] hover:underline flex items-center gap-0.5"
                >
                  获取 Gemini Key <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </div>
            <input
              type="password"
              placeholder={provider === 'openai' ? 'sk-xxxxxxxxxxxxxxxx' : 'AIzaSyxxxxxxxxxxxx'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl border border-[#BDC6E3] text-xs focus:outline-none focus:ring-2 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
              required
            />
          </div>

          {/* 高级选项：Base URL 与 Model */}
          <div className="pt-2 border-t border-[#CAD4EE]/40 space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#64708F] mb-1">
                API Base URL (可选)
              </label>
              <input
                type="text"
                placeholder={provider === 'openai' ? 'https://api.deepseek.com' : '默认官方端点'}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-xs focus:outline-none focus:ring-1 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#64708F] mb-1">
                模型名称 (可选)
              </label>
              <input
                type="text"
                placeholder={provider === 'openai' ? 'deepseek-chat' : 'gemini-2.5-flash'}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-xs focus:outline-none focus:ring-1 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-[#64708F] bg-[#EEF3FD]/60 p-2.5 rounded-xl border border-[#BDC6E3]/40">
            <ShieldCheck className="w-4 h-4 text-[#545E79] shrink-0" />
            <span>采用安全客户端直连，仅在房间内双方设备间同步共享，零第三方存储。</span>
          </div>

          {/* 操作按钮 */}
          <div className="pt-2 flex items-center justify-between gap-2">
            {apiKey ? (
              <button
                type="button"
                onClick={handleClear}
                className="px-3 py-2 rounded-xl text-rose-600 hover:bg-rose-50 text-xs font-medium flex items-center gap-1 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                清除共享
              </button>
            ) : <div />}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-[#BDC6E3] text-[#545E79] hover:bg-slate-50 text-xs font-semibold transition-colors"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-semibold shadow-xs flex items-center gap-1.5 transition-all active:scale-95"
              >
                {savedSuccess ? (
                  <>
                    <Check className="w-3.5 h-3.5" /> 已同步保存
                  </>
                ) : (
                  '保存并同步房间'
                )}
              </button>
            </div>
          </div>
          </form>
        </div>
      </div>
    </div>
  );
}
