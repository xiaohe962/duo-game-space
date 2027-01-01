'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  X,
  Key,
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
  Zap,
  AlertTriangle,
  Laptop,
} from 'lucide-react';
import {
  getRoomAIConfig,
  getPersonalAIConfig,
  saveAIConfig,
  saveRoomSharedAIConfig,
  clearRoomAIConfig,
  clearPersonalAIConfig,
  pullRemoteRoomAIConfig,
  listGeminiModels,
  listOpenAIModels,
  testAIConnection,
  sanitizeApiKey,
  normalizeGeminiModel,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  OPENAI_PRESETS,
  AIProvider,
  AIConfigScope,
  AIConfig,
  AITestResult,
  GeminiModelInfo,
  OpenAIModelInfo,
} from '@/lib/ai/guessAI';
import { usePairAuth } from '@/context/PairAuthContext';

function endpointOrigin(provider: AIProvider, value: string): string {
  const fallback = provider === 'gemini' ? 'https://generativelanguage.googleapis.com' : DEFAULT_OPENAI_BASE_URL;
  try { return new URL(value.trim() || fallback).origin; } catch { return ''; }
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onConfigSaved?: () => void;
}

export default function GlobalSettingsModal({ isOpen, onClose, onConfigSaved }: Props) {
  const router = useRouter();
  const {
    account,
    pairCode,
    nickname,
    partnerNickname,
    sendBroadcast,
    updateNickname,
    leaveRoom,
    signOutAccount,
  } = usePairAuth();

  // 作用域：已配对默认「房间共享」，可选「仅存本机」；未配对强制「仅存本机」
  const [saveScope, setSaveScope] = useState<AIConfigScope>(pairCode ? 'room' : 'personal');
  const [provider, setProvider] = useState<AIProvider>('openai');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(DEFAULT_OPENAI_BASE_URL);
  const [model, setModel] = useState(DEFAULT_OPENAI_MODEL);
  const [updatedBy, setUpdatedBy] = useState<string | undefined>(undefined);
  const [hasRoomConfig, setHasRoomConfig] = useState(false);
  const [hasPersonalConfig, setHasPersonalConfig] = useState(false);

  const [savedSuccess, setSavedSuccess] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);

  const [editNick, setEditNick] = useState(nickname);
  const [nickError, setNickError] = useState<string | null>(null);
  const [nickSaved, setNickSaved] = useState(false);
  const [savingNick, setSavingNick] = useState(false);
  const [leavingRoom, setLeavingRoom] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  const [geminiModels, setGeminiModels] = useState<GeminiModelInfo[]>([]);
  const [openaiModels, setOpenaiModels] = useState<OpenAIModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<AITestResult | null>(null);

  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  const activeScopeRef = useRef<AIConfigScope>(saveScope);
  activeScopeRef.current = saveScope;
  const modelsAbortRef = useRef<AbortController | null>(null);
  const testAbortRef = useRef<AbortController | null>(null);

  const cancelPendingChecks = () => {
    modelsAbortRef.current?.abort();
    testAbortRef.current?.abort();
    modelsAbortRef.current = null;
    testAbortRef.current = null;
    setLoadingModels(false);
    setTestingConn(false);
    setModelsError(null);
    setTestResult(null);
  };

  const changeEndpoint = (nextProvider: AIProvider, value: string) => {
    cancelPendingChecks();
    setGeminiModels([]);
    setOpenaiModels([]);
    setSaveError(null);
    const origin = endpointOrigin(nextProvider, value);
    if (apiKey && (nextProvider !== provider || !origin || origin !== endpointOrigin(provider, baseUrl))) {
      setApiKey('');
      setUpdatedBy(undefined);
      setSaveError('服务地址已改变，请重新填写对应的 API Key。');
    }
    setBaseUrl(value);
  };

  const applyConfigToForm = (cfg: AIConfig | null) => {
    cancelPendingChecks();
    if (cfg && cfg.provider !== 'none' && cfg.apiKey) {
      setProvider(cfg.provider);
      setApiKey(cfg.apiKey);
      setBaseUrl(cfg.baseUrl || (cfg.provider === 'openai' ? DEFAULT_OPENAI_BASE_URL : ''));
      setModel(cfg.model || (cfg.provider === 'openai' ? DEFAULT_OPENAI_MODEL : ''));
      setUpdatedBy(cfg.scope === 'room' ? cfg.updatedBy : undefined);
    } else {
      setProvider('openai');
      setApiKey('');
      setBaseUrl(DEFAULT_OPENAI_BASE_URL);
      setModel(DEFAULT_OPENAI_MODEL);
      setUpdatedBy(undefined);
    }
    setGeminiModels([]);
    setOpenaiModels([]);
    setModelsError(null);
    setTestResult(null);
    setSaveError(null);
    setSavedSuccess(false);
  };

  // 独立 Effect 1：仅同步昵称输入框，绝不触碰未保存的 AI 配置表单
  useEffect(() => {
    if (isOpen) {
      setEditNick(nickname);
      setNickSaved(false);
    }
  }, [isOpen, nickname]);

  // 独立 Effect 2：仅在弹窗打开/房间码变化时初始化 AI 表单并拉取云端配置
  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;
    dirtyRef.current = false;

    const initialScope: AIConfigScope = pairCode ? 'room' : 'personal';
    setSaveScope(initialScope);
    activeScopeRef.current = initialScope;

    const roomCfg = pairCode ? getRoomAIConfig(pairCode) : null;
    const personalCfg = getPersonalAIConfig();
    setHasRoomConfig(Boolean(roomCfg));
    setHasPersonalConfig(Boolean(personalCfg));

    applyConfigToForm(initialScope === 'room' ? roomCfg : personalCfg);
    setLeaveError(null);

    if (pairCode) {
      setLoadingRemote(true);
      pullRemoteRoomAIConfig(pairCode)
        .then((remoteCfg) => {
          if (cancelled) return;
          setHasRoomConfig(Boolean(remoteCfg));
          if (activeScopeRef.current !== 'room' || dirtyRef.current) return;
          if (remoteCfg && remoteCfg.apiKey) {
            applyConfigToForm(remoteCfg);
          } else {
            // 远端确认已删除：清除弹窗内残留的旧 Key
            applyConfigToForm(null);
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingRemote(false);
        });
    } else {
      setLoadingRemote(false);
    }

    return () => {
      cancelled = true;
      modelsAbortRef.current?.abort();
      testAbortRef.current?.abort();
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [isOpen, pairCode]);

  if (!isOpen) return null;

  const handleScopeChange = (nextScope: AIConfigScope) => {
    if (nextScope === saveScope) return;
    if (dirtyRef.current) {
      const ok = window.confirm('切换保存范围会载入该范围已保存的配置，放弃当前未保存的修改吗？');
      if (!ok) return;
    }
    dirtyRef.current = false;
    setSaveScope(nextScope);
    activeScopeRef.current = nextScope;
    const nextCfg =
      nextScope === 'room' && pairCode ? getRoomAIConfig(pairCode) : getPersonalAIConfig();
    applyConfigToForm(nextCfg);
  };

  const handleProviderChange = (p: AIProvider) => {
    if (p === provider) return;
    dirtyRef.current = true;
    changeEndpoint(p, p === 'openai' ? DEFAULT_OPENAI_BASE_URL : '');
    setProvider(p);
    setModel(p === 'openai' ? DEFAULT_OPENAI_MODEL : '');
  };

  const handleApplyPreset = (presetId: (typeof OPENAI_PRESETS)[number]['id']) => {
    const preset = OPENAI_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    dirtyRef.current = true;
    if (preset.id === 'custom') return;
    changeEndpoint('openai', preset.baseUrl);
    setModel(preset.defaultModel);
  };

  const handleFetchModels = async () => {
    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      setModelsError(`请先填入 ${provider === 'gemini' ? 'Gemini' : 'OpenAI / DeepSeek'} API Key`);
      return;
    }
    cancelPendingChecks();
    const controller = new AbortController();
    modelsAbortRef.current = controller;

    setLoadingModels(true);
    setModelsError(null);
    try {
      if (provider === 'gemini') {
        const list = await listGeminiModels({
          apiKey: cleanKey,
          baseUrl: baseUrl.trim() || undefined,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setGeminiModels(list);
        if (list.length === 0) {
          setModelsError('未找到可用的 Gemini 文本生成模型');
          return;
        }
        const curNorm = normalizeGeminiModel(model);
        if (curNorm && !list.some((m) => m.id === curNorm)) {
          setModelsError('当前模型不在返回的列表中，已保留原设置，可手动选择其他模型。');
        }
      } else {
        const list = await listOpenAIModels({
          apiKey: cleanKey,
          baseUrl: baseUrl.trim() || undefined,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setOpenaiModels(list);
        if (list.length === 0) {
          setModelsError('未获取到可用模型列表');
          return;
        }
        if (model.trim() && !list.some((m) => m.id === model.trim())) {
          setModelsError('当前模型不在返回的列表中，已保留原设置，可手动选择其他模型。');
        }
      }
    } catch (err: any) {
      if (controller.signal.aborted) return;
      if (provider === 'gemini') setGeminiModels([]);
      else setOpenaiModels([]);
      setModelsError(err?.message || '获取模型列表失败');
    } finally {
      if (modelsAbortRef.current === controller) {
        modelsAbortRef.current = null;
        setLoadingModels(false);
      }
    }
  };

  const handleTestConnection = async () => {
    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      setTestResult({ ok: false, latencyMs: 0, error: '请先填入有效的 API Key' });
      return;
    }
    testAbortRef.current?.abort();
    const controller = new AbortController();
    testAbortRef.current = controller;
    setTestingConn(true);
    setTestResult(null);
    try {
      const res = await testAIConnection({
        provider,
        apiKey: cleanKey,
        baseUrl: baseUrl.trim() || undefined,
        model:
          provider === 'gemini'
            ? normalizeGeminiModel(model) || undefined
            : model.trim() || undefined,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setTestResult(res);
    } finally {
      if (testAbortRef.current === controller) {
        testAbortRef.current = null;
        setTestingConn(false);
      }
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || leavingRoom) return;
    setSaveError(null);

    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      setSaveError('请输入有效的 API Key');
      return;
    }
    const cleanModel =
      provider === 'gemini'
        ? normalizeGeminiModel(model) || undefined
        : model.trim() || undefined;

    cancelPendingChecks();
    setSaving(true);
    try {
      if (saveScope === 'room' && !pairCode) throw new Error('已断开房间，请重新连接后再保存');
      if (saveScope === 'room' && pairCode) {
        const saved = await saveRoomSharedAIConfig({
          pairCode,
          config: {
            provider,
            apiKey: cleanKey,
            baseUrl: baseUrl.trim() || undefined,
            model: cleanModel,
          },
          authorNickname: nickname || '玩家',
          broadcastFn: sendBroadcast,
        });
        setUpdatedBy(saved.updatedBy);
        setHasRoomConfig(true);
      } else {
        saveAIConfig({
          provider,
          apiKey: cleanKey,
          baseUrl: baseUrl.trim() || undefined,
          model: cleanModel,
        });
        setHasPersonalConfig(true);
      }

      dirtyRef.current = false;
      setSavedSuccess(true);
      onConfigSaved?.();
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        onClose();
      }, 600);
    } catch (err: any) {
      setSavedSuccess(false);
      setSaveError(err?.message || '保存配置失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveNickname = async () => {
    const clean = editNick.trim();
    if (!clean) return;
    setNickError(null);
    setSavingNick(true);
    try {
      await updateNickname(clean);
      setNickSaved(true);
      setTimeout(() => setNickSaved(false), 1800);
    } catch (err) {
      setNickError(err instanceof Error ? err.message : '改昵称失败，请稍后重试');
    } finally {
      setSavingNick(false);
    }
  };

  const handleClear = async () => {
    if (saving || leavingRoom) return;
    if (saveScope === 'room' && !pairCode) {
      setSaveError('已断开房间，请重新连接后再清除');
      return;
    }
    const isRoom = saveScope === 'room' && !!pairCode;
    const confirmText = isRoom
      ? '清除当前房间的共享 API Key？对方也将同步失去共享配置，本机个人配置不受影响。'
      : '清除仅存本机的个人 API Key？房间共享配置不受影响。';
    if (!window.confirm(confirmText)) return;

    cancelPendingChecks();
    setSaving(true);
    setSaveError(null);
    try {
      if (isRoom && pairCode) {
        await clearRoomAIConfig(pairCode, sendBroadcast);
        setHasRoomConfig(false);
      } else {
        clearPersonalAIConfig();
        setHasPersonalConfig(false);
      }
      dirtyRef.current = false;
      applyConfigToForm(null);
      setSavedSuccess(false);
      onConfigSaved?.();
    } catch (err: any) {
      setSaveError(err?.message || '清除失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const activePresetId =
    OPENAI_PRESETS.find((p) => p.id !== 'custom' && endpointOrigin('openai', baseUrl) === endpointOrigin('openai', p.baseUrl))?.id ||
    'custom';

  const currentScopeHasSavedKey =
    saveScope === 'room' && pairCode ? hasRoomConfig : hasPersonalConfig;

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
              <p className="text-[11px] text-[#64708F]">账号与 AI 密钥</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            disabled={saving || leavingRoom}
            className="min-h-9 min-w-9 grid place-items-center rounded-lg hover:bg-slate-200/60 text-[#64708F] hover:text-[#2C3345] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 min-h-0 overflow-y-auto pb-4">
          {/* 账号与昵称 */}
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
                    disabled={leavingRoom || saving}
                    onClick={async () => {
                      if (
                        typeof window !== 'undefined' &&
                        !window.confirm('退出当前房间？将解除绑定，保留登录态与历史。')
                      ) {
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
                  disabled={saving || leavingRoom}
                  onClick={async () => {
                    try {
                      await signOutAccount();
                      onClose();
                    } catch (err) {
                      setLeaveError(err instanceof Error ? err.message : '退出失败，请稍后重试');
                    }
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
                onChange={(e) => { setEditNick(e.target.value); setNickError(null); }}
                maxLength={24}
                placeholder="昵称"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm bg-white text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
              />
              <button
                type="button"
                onClick={handleSaveNickname}
                disabled={leavingRoom || savingNick || !editNick.trim() || editNick.trim() === nickname}
                className="px-3 py-1.5 rounded-lg bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-[11px] font-semibold transition-colors shrink-0"
              >
                {nickSaved ? '已保存' : savingNick ? '保存中' : '改昵称'}
              </button>
            </div>
            {nickError && <p role="alert" className="text-xs text-rose-700">{nickError}</p>}
          </div>

          <form id="global-settings-form" onSubmit={handleSave}>
            <fieldset disabled={saving || leavingRoom} className="min-w-0 p-5 space-y-4">
            {/* 保存范围选择与说明 */}
            {pairCode ? (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleScopeChange('room')}
                    className={`py-2 px-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition-all ${
                      saveScope === 'room'
                        ? 'bg-[#EEF3FD] border-[#545E79] text-[#2C3345] font-bold shadow-2xs'
                        : 'border-[#BDC6E3] text-[#64708F] hover:bg-slate-50'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5 text-[#545E79]" />
                    <span>房间共享</span>
                    {hasRoomConfig && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" title="已配置" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleScopeChange('personal')}
                    className={`py-2 px-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition-all ${
                      saveScope === 'personal'
                        ? 'bg-[#EEF3FD] border-[#545E79] text-[#2C3345] font-bold shadow-2xs'
                        : 'border-[#BDC6E3] text-[#64708F] hover:bg-slate-50'
                    }`}
                  >
                    <Laptop className="w-3.5 h-3.5 text-[#545E79]" />
                    <span>仅存本机</span>
                    {hasPersonalConfig && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" title="已配置" />
                    )}
                  </button>
                </div>

                <div className="bg-[#EEF3FD]/70 border border-[#BDC6E3] rounded-xl p-2.5 text-[11px] space-y-1 text-[#545E79]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      {saveScope === 'room'
                        ? '保存至当前房间云端，双方都能查看并使用完整密钥。'
                        : '仅保存在当前设备浏览器本地，不会同步给对方'}
                    </span>
                    {saveScope === 'room' && loadingRemote && (
                      <Loader2 className="w-3 h-3 animate-spin shrink-0 text-[#545E79]" />
                    )}
                  </div>
                  <p>联机海龟汤会通过本站裁判服务转发密钥和题目，其他 AI 功能由浏览器直接请求模型。</p>
                  {saveScope === 'room' && updatedBy && (
                    <div className="text-emerald-700 flex items-center gap-1 font-medium">
                      <Check className="w-3 h-3 text-emerald-600" />
                      <span>当前由 {updatedBy} 配置（与 {partnerNickname} 共享）</span>
                    </div>
                  )}
                  {saveScope === 'room' && !hasRoomConfig && hasPersonalConfig && (
                    <div className="text-[#64708F]">
                      提示：本机已有个人配置，未上传至房间；如需查看请切到「仅存本机」。
                    </div>
                  )}
                  {saveScope === 'personal' && hasRoomConfig && (
                    <div className="text-amber-700">
                      注意：当前房间已存在共享配置，游戏内会优先使用房间共享配置。
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-[11px] text-slate-600 flex items-start gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#545E79] shrink-0 mt-0.5" />
                <span>当前仅保存在本机；配对后可在设置中共享给对方</span>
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

            {/* OpenAI 快捷预设 */}
            {provider === 'openai' && (
              <div className="flex flex-wrap gap-1.5">
                {OPENAI_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                      activePresetId === preset.id
                        ? 'bg-[#545E79] text-white border-[#545E79]'
                        : 'bg-[#F7FAFE] text-[#545E79] border-[#BDC6E3] hover:bg-[#EEF3FD]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            {/* API Key 输入框 */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-[#2C3345] flex items-center gap-1">
                  <Key className="w-3.5 h-3.5 text-[#545E79]" />
                  API Key
                </label>
                {provider === 'openai' ? (
                  activePresetId === 'deepseek' && <a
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
                placeholder={provider === 'openai' ? 'sk-...' : 'AIza... 或 AQ....'}
                value={apiKey}
                onChange={(e) => {
                  dirtyRef.current = true;
                  cancelPendingChecks();
                  setOpenaiModels([]);
                  setGeminiModels([]);
                  setApiKey(e.target.value);
                  setTestResult(null);
                  setSaveError(null);
                }}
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
                  placeholder={provider === 'openai' ? DEFAULT_OPENAI_BASE_URL : '默认端点'}
                  value={baseUrl}
                  onChange={(e) => {
                    dirtyRef.current = true;
                    changeEndpoint(provider, e.target.value);
                    setTestResult(null);
                  }}
                  className="w-full min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-1 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="text-[11px] font-medium text-[#64708F]">模型（可选）</label>
                  <button
                    type="button"
                    onClick={handleFetchModels}
                    disabled={loadingModels || testingConn}
                    className="text-[11px] text-[#545E79] hover:underline disabled:opacity-50 flex items-center gap-1"
                  >
                    {loadingModels ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    获取可用模型
                  </button>
                </div>
                <input
                  type="text"
                  placeholder={
                    provider === 'openai' ? DEFAULT_OPENAI_MODEL : '留空自动匹配可用模型'
                  }
                  value={model}
                  onChange={(e) => {
                    dirtyRef.current = true;
                    cancelPendingChecks();
                    setModel(e.target.value);
                    setTestResult(null);
                  }}
                  className="w-full min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-base sm:text-sm focus:outline-none focus:ring-1 focus:ring-[#545E79] bg-[#F7FAFE] font-mono text-[#2C3345]"
                />
                {provider === 'gemini' && geminiModels.length > 0 && (
                  <select
                    value={normalizeGeminiModel(model) || ''}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      cancelPendingChecks();
                      setModel(e.target.value);
                      setTestResult(null);
                    }}
                    className="mt-1.5 w-full min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-xs bg-white text-[#2C3345] font-mono focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                  >
                    {normalizeGeminiModel(model) && !geminiModels.some((m) => m.id === normalizeGeminiModel(model)) && (
                      <option value={normalizeGeminiModel(model)}>保留手动填写的模型</option>
                    )}
                    <option value="">自动匹配（推荐）</option>
                    {geminiModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                )}
                {provider === 'openai' && openaiModels.length > 0 && (
                  <select
                    value={openaiModels.some((m) => m.id === model.trim()) ? model.trim() : ''}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      dirtyRef.current = true;
                      cancelPendingChecks();
                      setModel(e.target.value);
                      setTestResult(null);
                    }}
                    className="mt-1.5 w-full min-w-0 px-3 py-1.5 rounded-lg border border-[#BDC6E3] text-xs bg-white text-[#2C3345] font-mono focus:outline-none focus:ring-1 focus:ring-[#545E79]"
                  >
                    <option value="">选择获取到的模型...</option>
                    {openaiModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                )}
                {modelsError && (
                  <p className="mt-1 text-[11px] text-rose-600 break-words">{modelsError}</p>
                )}
                <p className="mt-1.5 text-[10px] text-[#64708F] leading-relaxed">
                  提示：实时互动推荐优先使用非思考快速模型（如 <code className="font-mono">deepseek-chat</code>、<code className="font-mono">gemini-3.1-flash-lite</code> 或 <code className="font-mono">gemini-3.5-flash-lite</code>，Gemini 也可留空自动匹配）。
                </p>
              </div>
            </div>

            {/* 测试连接 */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={loadingModels || testingConn || !sanitizeApiKey(apiKey)}
                  className="px-3 py-1.5 rounded-lg border border-[#BDC6E3] hover:border-[#545E79] bg-[#F7FAFE] hover:bg-[#EEF3FD] disabled:opacity-50 text-[#545E79] text-xs font-medium flex items-center gap-1.5 transition-colors"
                >
                  {testingConn ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Zap className="w-3.5 h-3.5" />
                  )}
                  <span>{testingConn ? '测试中...' : '测试连接'}</span>
                </button>
                {testingConn && (
                  <button
                    type="button"
                    onClick={() => {
                      testAbortRef.current?.abort();
                      setTestingConn(false);
                    }}
                    className="text-[11px] text-[#64708F] hover:text-[#2C3345]"
                  >
                    取消
                  </button>
                )}
              </div>

              {testResult && (
                <div
                  className={`p-2.5 rounded-xl border text-[11px] leading-relaxed break-words ${
                    testResult.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-700'
                  }`}
                >
                  {testResult.ok ? (
                    <div className="space-y-0.5">
                      <div className="font-semibold flex items-center gap-1">
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        <span>连接正常 · {testResult.latencyMs}ms</span>
                      </div>
                      {testResult.resolvedModel && (
                        <div className="font-mono text-[10px] text-emerald-700">
                          实际模型：{testResult.resolvedModel}
                          {testResult.fallbackUsed ? '（原模型不可用/繁忙，已自动降级）' : ''}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{testResult.error || '连接测试失败'}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            </fieldset>
          </form>
        </div>

        {/* 固定底部操作栏（避免在矮视口/移动端被裁切在滚动区外，并确保保存报错立即可见） */}
        <div className="px-5 py-3 border-t border-[#BDC6E3]/60 bg-[#F5F8FE] shrink-0 space-y-2">
          {saveError && (
            <div className="p-2 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-700 flex items-start gap-1.5 break-words">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{saveError}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
          {currentScopeHasSavedKey || apiKey ? (
            <button
              type="button"
              onClick={handleClear}
              disabled={saving || leavingRoom}
              className="px-3 py-2 rounded-xl text-rose-600 hover:bg-rose-50 disabled:opacity-50 text-xs font-medium flex items-center gap-1 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              清除
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving || leavingRoom}
              className="px-4 py-2 rounded-xl border border-[#BDC6E3] bg-white text-[#545E79] hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              form="global-settings-form"
              disabled={saving || leavingRoom}
              className="px-5 py-2 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#9AA5C2] text-white text-xs font-semibold shadow-xs flex items-center gap-1.5 transition-all active:scale-95"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> 保存中...
                </>
              ) : savedSuccess ? (
                <>
                  <Check className="w-3.5 h-3.5" /> 已保存
                </>
              ) : (
                '保存'
              )}
            </button>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}
