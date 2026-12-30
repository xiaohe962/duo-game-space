'use client';

import React, { useState, useMemo } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { WORLD_COUNTRY_NAME_MAP, WORLD_COUNTRY_OPTIONS } from '@/lib/food/constants';
import { countDishesInOverseasRegion } from '@/lib/food/regions';
import type { FoodShop, FoodDishRegion, FoodOverseasRegion } from '@/lib/food/types';
import { BottomSheetModal } from './BottomSheetModal';

interface RegionManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  overseasRegions: FoodOverseasRegion[];
  dishRegions: FoodDishRegion[];
  shops: FoodShop[];
  onSaveRegion: (params: { id?: string; expected?: string; name: string; country_codes: string[] }) => Promise<void>;
  onDeleteRegion: (regionId: string, expected: string, transferToRegionId?: string) => Promise<void>;
}

export function RegionManagerModal({
  isOpen,
  onClose,
  overseasRegions,
  dishRegions,
  shops,
  onSaveRegion,
  onDeleteRegion,
}: RegionManagerModalProps) {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [version, setVersion] = useState<string>();
  const [name, setName] = useState('');
  const [selectedCodes, setSelectedCodes] = useState<string[]>([]);
  const [countrySearch, setCountrySearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 删除安全转移状态
  const [deletingRegion, setDeletingRegion] = useState<FoodOverseasRegion | null>(null);
  const [transferTargetId, setTransferTargetId] = useState('');

  const ownerMap = useMemo(() => {
    const map = new Map<string, FoodOverseasRegion>();
    for (const r of overseasRegions) {
      for (const code of r.country_codes || []) {
        map.set(String(code).padStart(3, '0'), r);
      }
    }
    return map;
  }, [overseasRegions]);

  const migrationConflicts = useMemo(() => {
    const list: Array<{ code: string; countryName: string; fromRegionName: string }> = [];
    for (const code of selectedCodes) {
      const owner = ownerMap.get(code);
      if (owner && owner.id !== editingId) {
        list.push({
          code,
          countryName: WORLD_COUNTRY_NAME_MAP.get(code) || code,
          fromRegionName: owner.name,
        });
      }
    }
    return list;
  }, [selectedCodes, ownerMap, editingId]);

  const filteredCountries = useMemo(() => {
    const kw = countrySearch.trim().toLowerCase();
    if (!kw) return WORLD_COUNTRY_OPTIONS;
    return WORLD_COUNTRY_OPTIONS.filter(
      (c) =>
        c.name.toLowerCase().includes(kw) ||
        c.enName.toLowerCase().includes(kw) ||
        c.code.includes(kw)
    );
  }, [countrySearch]);

  const startCreate = () => {
    setEditingId('new');
    setVersion(undefined);
    setName('');
    setSelectedCodes([]);
    setCountrySearch('');
    setError(null);
  };

  const startEdit = (r: FoodOverseasRegion) => {
    setEditingId(r.id);
    setVersion(r.updated_at);
    setName(r.name);
    setSelectedCodes((r.country_codes || []).map((c) => String(c).padStart(3, '0')));
    setCountrySearch('');
    setError(null);
  };

  const toggleCountry = (code: string) => {
    setSelectedCodes((prev) =>
      prev.includes(code) ? prev.filter((x) => x !== code) : [...prev, code]
    );
  };

  const handleSave = async () => {
    setError(null);
    const cleanName = name.trim();
    if (!cleanName) {
      setError('请填写大区名称');
      return;
    }
    const duplicate = overseasRegions.find(
      (r) => r.id !== editingId && r.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      setError(`已存在同名大区「${duplicate.name}」`);
      return;
    }

    setSaving(true);
    try {
      await onSaveRegion({
        expected: version,
        id: editingId === 'new' || !editingId ? undefined : editingId,
        name: cleanName,
        country_codes: selectedCodes,
      });
      setEditingId(null);
    } catch (err: any) {
      setError(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingRegion) return;
    if (needsTransfer && !transferTargetId) {
      setError('请先选择目标大区，再转移关联并删除');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onDeleteRegion(deletingRegion.id, deletingRegion.updated_at, needsTransfer ? transferTargetId : undefined);
      setDeletingRegion(null);
      setTransferTargetId('');
    } catch (err: any) {
      setError(err?.message || '删除失败');
    } finally {
      setSaving(false);
    }
  };

  const deletingDishCount = deletingRegion
    ? countDishesInOverseasRegion(deletingRegion.id, dishRegions)
    : 0;
  const deletingShopCount = deletingRegion ? shops.filter((s) => s.region_key === 'ov:' + deletingRegion.id).length : 0;
  const needsTransfer = deletingDishCount + deletingShopCount > 0;
  const availableTargets = deletingRegion
    ? overseasRegions.filter((r) => r.id !== deletingRegion.id)
    : [];

  return (
    <BottomSheetModal
      isOpen={isOpen}
      onClose={() => {
        setEditingId(null);
        setDeletingRegion(null);
        setError(null);
        onClose();
      }}
      title={editingId ? (editingId === 'new' ? '新建海外大区' : '编辑海外大区') : '管理海外大区'}
      subtitle={editingId ? '可自定义名称与归属国家（单国家仅属一个大区）' : '默认 7 个大区，可新增或调整国家归属'}
      testId="region-manager-modal"
      headerRight={
        editingId ? (
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              setError(null);
            }}
            className="px-2.5 py-1.5 rounded-full bg-white border border-[#CAD4EE] text-xs font-semibold text-[#545E79] inline-flex items-center gap-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            返回
          </button>
        ) : undefined
      }
      footer={
        editingId ? (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setError(null);
              }}
              className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] text-[#545E79] text-xs font-semibold"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              data-testid="region-save-btn"
              className="flex-[2] py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] disabled:bg-[#CAD4EE] text-white text-xs font-bold"
            >
              {saving ? '保存中...' : migrationConflicts.length > 0 ? '确认迁移并保存' : '保存大区'}
            </button>
          </div>
        ) : deletingRegion ? (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setDeletingRegion(null);
                setTransferTargetId('');
                setError(null);
              }}
              className="flex-1 py-2.5 rounded-xl border border-[#BDC6E3] text-[#545E79] text-xs font-semibold"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || (needsTransfer && !transferTargetId)}
              onClick={handleConfirmDelete}
              className="flex-[2] py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 text-white text-xs font-bold"
            >
              {saving ? '处理中...' : needsTransfer ? '转移关联并删除' : '确认删除'}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={startCreate}
            data-testid="region-create-btn"
            className="w-full py-2.5 rounded-xl bg-[#545E79] hover:bg-[#3D465C] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            新建海外大区
          </button>
        )
      }
    >
      {error && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!editingId && !deletingRegion && (
        <div className="space-y-2">
          {overseasRegions.map((r) => {
            const dishCount = countDishesInOverseasRegion(r.id, dishRegions);
            return (
              <div
                key={r.id}
                className="p-3 rounded-xl bg-[#F5F8FE] border border-[#CAD4EE] flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-bold text-[#2C3345]">{r.name}</span>
                    {r.is_default && (
                      <span className="px-1.5 py-0.5 rounded bg-white border border-[#CAD4EE] text-[10px] text-[#64708F]">
                        预设
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#64708F] mt-0.5">
                    {r.country_codes.length} 个国家 · {dishCount} 道关联菜品
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => startEdit(r)}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-[#BDC6E3] hover:bg-[#EEF3FD] text-xs font-semibold text-[#545E79]"
                  >
                    编辑
                  </button>
                  {!r.is_default && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeletingRegion(r);
                        setTransferTargetId(overseasRegions.find((x) => x.id !== r.id)?.id || '');
                        setError(null);
                      }}
                      className="p-1.5 rounded-lg bg-white border border-rose-200 hover:bg-rose-50 text-rose-500"
                      title="删除大区"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {deletingRegion && (
        <div className="p-4 rounded-2xl bg-rose-50/60 border border-rose-200 space-y-3">
          <div className="flex items-start gap-2 text-rose-800">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h3 className="text-sm font-bold">删除大区「{deletingRegion.name}」</h3>
              {needsTransfer ? (
                <p className="text-xs leading-relaxed">
                  该大区下仍有 <strong>{deletingDishCount}</strong> 道菜品和 <strong>{deletingShopCount}</strong> 家店铺。请选择目标大区，转移全部关联后再删除。
                </p>
              ) : (
                <p className="text-xs leading-relaxed">
                  该大区下暂无关联菜品，删除后其包含的国家将恢复为未归类灰底。
                </p>
              )}
            </div>
          </div>

          {needsTransfer && (
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-rose-900">转移至目标大区</label>
              <select
                value={transferTargetId}
                onChange={(e) => setTransferTargetId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-rose-300 bg-white text-xs text-[#2C3345]"
              >
                <option value="">请选择目标大区</option>
                {availableTargets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {editingId && (
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-[#2C3345] mb-1">大区名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：北欧、南亚"
              data-testid="region-name-input"
              className="w-full px-3.5 py-2 rounded-xl border border-[#BDC6E3] text-base sm:text-sm text-[#2C3345] focus:outline-none focus:ring-2 focus:ring-[#545E79]"
            />
          </div>

          {/* 国家归属迁移提醒 */}
          {migrationConflicts.length > 0 && (
            <div
              className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1"
              data-testid="region-migration-warning"
            >
              <p className="font-bold flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                以下国家将被迁移至此大区：
              </p>
              <ul className="space-y-0.5 pl-4 list-disc text-[11px]">
                {migrationConflicts.slice(0, 6).map((c) => (
                  <li key={c.code}>
                    {c.countryName}：当前属于「{c.fromRegionName}」，保存后将迁移至此大区
                  </li>
                ))}
                {migrationConflicts.length > 6 && (
                  <li>…等共 {migrationConflicts.length} 个国家</li>
                )}
              </ul>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-[#2C3345]">包含国家</label>
              <span className="text-[11px] text-[#64708F]">已勾选 {selectedCodes.length} 个</span>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#9BA8C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={countrySearch}
                onChange={(e) => setCountrySearch(e.target.value)}
                placeholder="搜索国家中文名 / 英文名 / ISO 代码..."
                className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#BDC6E3] bg-[#F5F8FE] text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
              />
            </div>

            <div className="max-h-64 overflow-y-auto rounded-xl border border-[#CAD4EE] divide-y divide-[#EEF3FD] bg-white">
              {filteredCountries.map((c) => {
                const checked = selectedCodes.includes(c.code);
                const owner = ownerMap.get(c.code);
                const isOwnedByOther = Boolean(owner && owner.id !== editingId);
                return (
                  <button
                    key={c.code}
                    type="button"
                    onClick={() => toggleCountry(c.code)}
                    className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition-colors ${
                      checked ? 'bg-[#EEF3FD]' : 'hover:bg-[#F5F8FE]'
                    }`}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                          checked
                            ? 'bg-[#545E79] border-[#545E79] text-white'
                            : 'border-[#BDC6E3] bg-white'
                        }`}
                      >
                        {checked && <Check className="w-3 h-3" />}
                      </span>
                      <span className="text-xs font-medium text-[#2C3345] truncate">{c.name}</span>
                      <span className="text-[10px] text-[#9BA8C8] font-mono">{c.code}</span>
                    </div>
                    {isOwnedByOther && owner && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">
                        属 {owner.name}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </BottomSheetModal>
  );
}
