'use client';

import React, { useState, useRef } from 'react';
import { AlertCircle, CheckCircle2, Download, Upload } from 'lucide-react';
import {
  buildFoodBackupPayload,
  triggerDownloadJson,
  validateFoodBackupJson,
  type BackupValidationResult,
} from '@/lib/food/backup';
import type { FoodBackupPayload, FoodDataset } from '@/lib/food/types';
import { fetchFoodDataset } from '@/lib/food/storage';
import { BottomSheetModal } from './BottomSheetModal';
import { ConfirmDialog } from './ConfirmDialog';

interface BackupModalProps {
  isOpen: boolean;
  onClose: () => void;
  roomId: string;
  dataset: FoodDataset;
  onImport: (payload: FoodBackupPayload, mode: 'merge' | 'overwrite', revision?: number) => Promise<{
    importedDishes: number;
    importedShops: number;
    importedRegions: number;
  }>;
}

export function BackupModal({
  isOpen,
  onClose,
  roomId,
  dataset,
  onImport,
}: BackupModalProps) {
  const selectedRevision = useRef<number | undefined>(undefined);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [validation, setValidation] = useState<BackupValidationResult | null>(null);
  const [mode, setMode] = useState<'merge' | 'overwrite'>('merge');
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleExport = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const current = await fetchFoodDataset(roomId);
      const payload = buildFoodBackupPayload(current, roomId);
      triggerDownloadJson(payload);
      setNotice({ type: 'ok', text: `已导出 ${current.dishes.length} 道菜品、${current.shops.length} 家店铺与 ${current.overseasRegions.length} 个海外大区。` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : '导出失败，请刷新重试' });
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setNotice(null);
    if (!file || busy) return;
    setMode('merge');
    setValidation(null);
    selectedRevision.current = dataset.revision;
    setBusy(true);
    try {
      const text = await file.text();
      const res = validateFoodBackupJson(text);
      setValidation(res);
    } catch {
      setValidation({ ok: false, error: '读取文件失败，请重试。' });
    } finally {
      e.target.value = '';
      setBusy(false);
    }
  };

  const executeImport = async () => {
    if (busy || !validation?.ok || !validation.payload) return;
    setBusy(true);
    setNotice(null);
    try {
      const stats = await onImport(validation.payload, mode, selectedRevision.current);
      setNotice({
        type: 'ok',
        text: `导入完成：新增 ${stats.importedRegions} 个大区、${stats.importedDishes} 道菜品、${stats.importedShops} 家店铺。`,
      });
      setValidation(null);
      setConfirmOverwrite(false);
    } catch (err: any) {
      setConfirmOverwrite(false);
      setNotice({ type: 'err', text: err?.message || '导入失败，请检查文件或网络' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportClick = () => {
    if (!validation?.ok) return;
    if (mode === 'overwrite') {
      setConfirmOverwrite(true);
    } else {
      executeImport();
    }
  };

  return (
    <>
      <BottomSheetModal
        isOpen={isOpen}
        onClose={() => {
          if (busy) return;
          setConfirmOverwrite(false);
          setNotice(null);
          setValidation(null);
          onClose();
        }}
        title="备份与导入"
        subtitle="完整导出或恢复当前房间的美食地图数据"
        testId="backup-modal"
      >
        {notice && (
          <div
            className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
              notice.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-700'
            }`}
            data-testid="backup-notice"
          >
            {notice.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {/* 导出区块 */}
        <section className="p-4 rounded-2xl bg-[#F5F8FE] border border-[#CAD4EE] space-y-2.5">
          <div>
            <h3 className="text-sm font-bold text-[#2C3345]">导出 JSON 备份</h3>
            <p className="text-xs text-[#64708F] mt-0.5">
              当前共 {dataset.overseasRegions.length} 个海外大区 · {dataset.dishes.length} 道菜品 · {dataset.shops.length} 家店铺
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleExport}
            data-testid="backup-export-btn"
            className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            一键导出 JSON
          </button>
        </section>

        {/* 导入区块 */}
        <section className="p-4 rounded-2xl bg-white border border-[#CAD4EE] space-y-3">
          <div>
            <h3 className="text-sm font-bold text-[#2C3345]">导入 JSON 备份</h3>
            <p className="text-xs text-[#64708F] mt-0.5">
              自动校验版本号、枚举（仅允许想吃/已吃过/避雷）与外链安全性
            </p>
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            onChange={handleFileChange}
            className="hidden"
            data-testid="backup-file-input"
          />

          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="w-full py-2.5 rounded-xl border border-dashed border-[#545E79] bg-[#EEF3FD]/60 hover:bg-[#EEF3FD] text-[#545E79] text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Upload className="w-4 h-4" />
            选择 JSON 备份文件
          </button>

          {validation && !validation.ok && (
            <div
              className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2"
              data-testid="backup-validation-error"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{validation.error}</span>
            </div>
          )}

          {validation?.ok && validation.summary && (
            <div className="space-y-3 pt-1">
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                校验通过：{validation.summary.regions} 个大区 · {validation.summary.dishes} 道菜品 · {validation.summary.dishRegions} 条地区关联 · {validation.summary.shops} 家店铺
              </div>

              <div className="space-y-1.5">
                <label className="flex items-start gap-2 p-2.5 rounded-xl border border-[#CAD4EE] bg-[#F5F8FE] cursor-pointer">
                  <input
                    type="radio"
                    name="backup-import-mode"
                    checked={mode === 'merge'}
                    onChange={() => setMode('merge')}
                    className="mt-0.5 accent-[#545E79]"
                  />
                  <div className="text-xs">
                    <div className="font-bold text-[#2C3345]">合并导入（推荐）</div>
                    <div className="text-[#64708F] mt-0.5">保留现有数据，按 ID 或「菜名 + 店名」去重增量导入</div>
                  </div>
                </label>

                <label className="flex items-start gap-2 p-2.5 rounded-xl border border-rose-200 bg-rose-50/40 cursor-pointer">
                  <input
                    type="radio"
                    name="backup-import-mode"
                    checked={mode === 'overwrite'}
                    onChange={() => setMode('overwrite')}
                    className="mt-0.5 accent-rose-600"
                  />
                  <div className="text-xs">
                    <div className="font-bold text-rose-800">覆盖导入</div>
                    <div className="text-rose-700/80 mt-0.5">一次性替换本房间的全部美食记录，导入失败保留原记录（需二次确认）</div>
                  </div>
                </label>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={handleImportClick}
                data-testid="backup-confirm-import-btn"
                className={`w-full py-2.5 rounded-xl text-white text-xs font-bold ${
                  mode === 'overwrite'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-[#545E79] hover:bg-[#3D465C]'
                }`}
              >
                {busy ? '导入中...' : mode === 'overwrite' ? '覆盖并导入' : '合并导入'}
              </button>
            </div>
          )}
        </section>
      </BottomSheetModal>

      <ConfirmDialog
        isOpen={confirmOverwrite}
        title="确认覆盖当前美食地图数据？"
        description="将清空当前房间的全部海外大区、菜品与店铺记录，并替换为备份文件内容，此操作不可撤销。"
        confirmText="确认覆盖"
        loading={busy}
        onCancel={() => setConfirmOverwrite(false)}
        onConfirm={executeImport}
      />
    </>
  );
}
