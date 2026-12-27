'use client';

import React, { useState, useMemo } from 'react';
import { Check, Search } from 'lucide-react';
import { findRegionOptions } from '@/lib/food/regions';
import type { FoodOverseasRegion } from '@/lib/food/types';

interface RegionMultiPickerProps {
  overseasRegions: FoodOverseasRegion[];
  selectedKeys: string[];
  onChange: (nextKeys: string[]) => void;
}

export function RegionMultiPicker({
  overseasRegions,
  selectedKeys,
  onChange,
}: RegionMultiPickerProps) {
  const [tab, setTab] = useState<'china' | 'overseas'>('china');
  const [keyword, setKeyword] = useState('');

  const options = useMemo(() => findRegionOptions(overseasRegions), [overseasRegions]);
  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);

  const list = useMemo(() => {
    const src = tab === 'china' ? options.china : options.overseas;
    const kw = keyword.trim().toLowerCase();
    if (!kw) return src;
    return src.filter(
      (item) => item.label.toLowerCase().includes(kw) || item.fullName.toLowerCase().includes(kw)
    );
  }, [options, tab, keyword]);

  const toggle = (key: string) => {
    const next = new Set(selectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(Array.from(next));
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="inline-flex rounded-lg bg-[#EEF3FD] p-0.5 border border-[#CAD4EE]/80 shrink-0">
          <button
            type="button"
            onClick={() => setTab('china')}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
              tab === 'china' ? 'bg-white text-[#2C3345] shadow-2xs' : 'text-[#64708F]'
            }`}
          >
            国内省份
          </button>
          <button
            type="button"
            onClick={() => setTab('overseas')}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
              tab === 'overseas' ? 'bg-white text-[#2C3345] shadow-2xs' : 'text-[#64708F]'
            }`}
          >
            海外大区
          </button>
        </div>

        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-[#9BA8C8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={tab === 'china' ? '筛省份...' : '筛大区...'}
            className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-[#BDC6E3] bg-[#F5F8FE] text-xs text-[#2C3345] focus:outline-none focus:ring-1 focus:ring-[#545E79]"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto p-2 rounded-xl border border-[#CAD4EE] bg-[#F5F8FE]/70">
        {list.length === 0 ? (
          <span className="text-xs text-[#9BA8C8] py-2 px-1">无匹配地区</span>
        ) : (
          list.map((item) => {
            const active = selectedSet.has(item.key);
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => toggle(item.key)}
                data-pick-region={item.key}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition-all active:scale-95 ${
                  active
                    ? 'bg-[#545E79] text-white border-[#545E79] shadow-2xs'
                    : 'bg-white text-[#3D465C] border-[#CAD4EE] hover:border-[#545E79]'
                }`}
              >
                {active && <Check className="w-3 h-3" />}
                <span>{item.label}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
