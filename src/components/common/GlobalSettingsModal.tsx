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
  listGeminiModels,
  sanitizeApiKey,
  normalizeGeminiModel,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  AIProvider,
  AIConfig,
  GeminiModelInfo,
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
  const [geminiModels, setGeminiModels] = useState<GeminiModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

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
      setGeminiModels([]);
      setModelsError(null);
      setLoadingModels(false);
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
    setGeminiModels([]);
    setModelsError(null);
    if (p === 'openai') {
      if (!baseUrl || baseUrl.includes('google')) setBaseUrl(DEFAULT_OPENAI_BASE_URL);
      if (!model || model.includes('gemini')) setModel(DEFAULT_OPENAI_MODEL);
    } else if (p === 'gemini') {
      setBaseUrl('');
      setModel('');
    }
  };

  const handleFetchGeminiModels = async () => {
    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      setModelsError('请先填入 Gemini API Key');
      return;
    }
    setLoadingModels(true);
    setModelsError(null);
    try {
      const list = await listGeminiModels({
        apiKey: cleanKey,
        baseUrl: baseUrl.trim() || undefined,
      });
      setGeminiModels(list);
      if (list.length === 0) {
        setModelsError('未找到可用的文本生成模型');
        return;
      }
      const curNorm = normalizeGeminiModel(model);
      if (curNorm && !list.some((m) => m.id === curNorm)) {
        setModel(list[0].id);
      }
    } catch (err: any) {
      setGeminiModels([]);
      setModelsError(err?.message || '获取模型列表失败');
    } finally {
      setLoadingModels(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      alert('请输入有效的 API Key');
      return;
    }
    const cleanModel =
      provider === 'gemini'
        ? normalizeGeminiModel(model) || undefined
        : model.trim() || undefined;

    await saveRoomSharedAIConfig({
      pairCode: pairCode || '',
      config: {
        provider,
        apiKey: cleanKey,
        baseUrl: baseUrl.trim() || undefined,
        model: cleanModel,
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
    if (window.confirm('清除共享 API Key？双方需重新配置。')) {
      await clearRoomAIConfig(pairCode || undefined, sendBroadcast);
      setApiKey('');
      setUpdatedBy(undefined);
      setSavedSuccess(false);
      onConfigSaved?.();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
      <div className="bg-white rounded-2xl max-w-md w-full max-h-[90dvh] flex flex-col shadow-2xl border border-[#BDC6E3] overflow-hidden">
        {/* 标题栏 */}
        <div className="p-4 border-b border-[#BDC6E3]/60 flex items-center justify-between bg-[#F5F8FE]">
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-[#545E79] text-white flex items-center justify-center shadow-xs">
              <Settings className="w-4 h-4 text-[#D8E2FD]" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-[#2C3345]">设置</h3>
              <p className="text-[11px] text-[#64708F]">账号与共享 AI</p>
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
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="px-5 pt-4 pb-3 border-b border-[#BDC6E3]/50 bg-[#F7FAFE] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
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
                      if (typeof window !== 'undefined' && !window.confirm('退出当前房间？将解除绑定，保留登录态与历史。')) {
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
                  退出账号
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
                placeholder="昵称"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm bg-white text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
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
                  <Users className="w-3.5 h-3.5 text-[#545E79]" />
                  <span>房间双端共享</span>
                </div>
                {loadingRemote && <Loader2 className="w-3 h-3 animate-spin text-[#545E79]" />}
              </div>
              <p className="text-[11px] text-[#64708F]">保存后与 {partnerNickname} 共享</p>
              {updatedBy && (
                <div className="pt-1 text-[11px] font-medium text-emerald-700 flex items-center gap-1">
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>由 @{updatedBy} 配置</span>
                </div>
              )}
            </div>
          ) : (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-[11px] text-slate-500">
              配对后自动共享给对方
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
              placeholder={provider === 'openai' ? 'sk-...' : 'AIza...'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="w-full min-w-0 px-3.5 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
              required
            />
          </div>

          {/* 高级选项：Base URL 与 Model */}
          <div className="pt-2 border-t border-[#CAD4EE]/40 space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#64708F] mb-1">
                Base URL（可选）
              </label>
              <input
                type="text"
                placeholder={provider === 'openai' ? 'https://api.deepseek.com' : '默认端点'}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-1 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-[11px] font-medium text-[#64708F]">
                  模型（可选）
                </label>
                {provider === 'gemini' && (
                  <button
                    type="button"
                    onClick={handleFetchGeminiModels}
                    disabled={loadingModels}
                    className="text-[11px] text-[#545E79] hover:underline disabled:opacity-50 flex items-center gap-1"
                  >
                    {loadingModels ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    获取可用模型
                  </button>
                )}
              </div>
              <input
                type="text"
                placeholder={provider === 'openai' ? DEFAULT_OPENAI_MODEL : '留空自动匹配可用模型'}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-1 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
              />
              {provider === 'gemini' && geminiModels.length > 0 && (
                <select
                  value={geminiModels.some((m) => m.id === normalizeGeminiModel(model)) ? normalizeGeminiModel(model) : ''}
                  onChange={(e) => setModel(e.target.value)}
                  className="mt-1.5 w-full min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-xs bg-white text-[#2C3345] font-mono focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                >
                  <option value="">自动匹配（推荐）</option>
                  {geminiModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </select>
              )}
              {provider === 'gemini' && modelsError && (
                <p className="mt-1 text-[11px] text-rose-600 break-words">{modelsError}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-[#64708F] bg-[#EEF3FD]/60 p-2.5 rounded-xl border border-[#BDC6E3]/40">
            <ShieldCheck className="w-4 h-4 text-[#545E79] shrink-0" />
            <span>仅在双端同步</span>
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
                清除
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
                    <Check className="w-3.5 h-3.5" /> 已保存
                  </>
                ) : (
                  '保存'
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
