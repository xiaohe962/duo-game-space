'use client';

import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { geoArea, geoMercator, geoPath, type GeoPermissibleObjects } from 'd3-geo';
import { zoom as d3Zoom, zoomIdentity, zoomTransform as getZoomTransform, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { select } from 'd3-selection';
import { feature as topoFeature } from 'topojson-client';
import { Globe2, LocateFixed, Loader2 } from 'lucide-react';
import {
  CHINA_PROVINCE_MAP,
  DEFAULT_OVERSEAS_REGIONS,
  FOOD_MAP_COLORS,
  WORLD_CHINA_EXCLUDED_IDS,
} from '@/lib/food/constants';
import {
  buildCountryToRegionMap,
  CHINA_ALL_KEY,
  makeCnRegionKey,
  makeOvRegionKey,
  type FoodMapStats,
} from '@/lib/food/regions';
import type { FoodOverseasRegion } from '@/lib/food/types';

interface ChinaFeature {
  type: 'Feature';
  properties: { adcode: string | number; name?: string; center?: [number, number]; centroid?: [number, number] };
  geometry: any;
}

interface WorldFeature {
  type: 'Feature';
  id?: string | number;
  properties?: { name?: string };
  geometry: any;
}

interface LoadedGeoData {
  chinaProvinces: ChinaFeature[];
  nineDashFeature: ChinaFeature | null;
  worldCountries: WorldFeature[];
}

// Aliyun DataV GeoJSON 使用 RFC 7946 逆时针外环，d3-geo 球面投影要求顺时针外环
// 对球面面积超过半球的 Polygon/MultiPolygon 逐环反转，防止省份反转包裹全球
function rewindRing(ring: any[]): any[] {
  return ring.slice().reverse();
}

function rewindChinaFeature(f: ChinaFeature): ChinaFeature {
  const g = f?.geometry;
  if (!g) return f;
  if (g.type === 'Polygon' && Array.isArray(g.coordinates)) {
    if (geoArea(f as any) > 2 * Math.PI) {
      return {
        ...f,
        geometry: { ...g, coordinates: g.coordinates.map(rewindRing) },
      };
    }
    return f;
  }
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
    const nextPolys = g.coordinates.map((poly: any) => {
      const polyFeature = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: poly } };
      return geoArea(polyFeature as any) > 2 * Math.PI ? poly.map(rewindRing) : poly;
    });
    return { ...f, geometry: { ...g, coordinates: nextPolys } };
  }
  return f;
}

// 模块级缓存，弹层开关或页面往返均无需重复加载静态地图文件
let geoCachePromise: Promise<LoadedGeoData> | null = null;

function loadStaticGeoData(): Promise<LoadedGeoData> {
  if (!geoCachePromise) {
    geoCachePromise = Promise.all([
      fetch('/geo/china_provinces.json').then((r) => {
        if (!r.ok) throw new Error('中国地图数据加载失败');
        return r.json();
      }),
      fetch('/geo/countries-110m.json').then((r) => {
        if (!r.ok) throw new Error('世界地图数据加载失败');
        return r.json();
      }),
    ])
      .then(([chinaJson, worldTopo]) => {
        const allChina: ChinaFeature[] = Array.isArray(chinaJson?.features) ? chinaJson.features : [];
        const rawNineDash =
          allChina.find((f) => String(f?.properties?.adcode) === '100000_JD') || null;
        const nineDashFeature = rawNineDash ? rewindChinaFeature(rawNineDash) : null;
        const chinaProvinces = allChina
          .filter(
            (f) =>
              String(f?.properties?.adcode) !== '100000_JD' &&
              CHINA_PROVINCE_MAP.has(String(f?.properties?.adcode))
          )
          .map(rewindChinaFeature);

        const worldCollection: any = topoFeature(worldTopo, worldTopo.objects.countries);
        const worldCountries: WorldFeature[] = (worldCollection?.features || []).filter((f: any) => {
          const code = f?.id !== undefined && f?.id !== null ? String(f.id).padStart(3, '0') : '';
          if (WORLD_CHINA_EXCLUDED_IDS.has(code)) return false;
          // 过滤南极洲保持世界视角视觉清爽
          if (code === '010') return false;
          return true;
        });

        return { chinaProvinces, nineDashFeature, worldCountries };
      })
      .catch((err) => {
        geoCachePromise = null;
        throw err;
      });
  }
  return geoCachePromise;
}

const BASE_W = 800;
const BASE_H = 440;
const WORLD_SWITCH_RATIO = 0.56;
// 墨卡托世界视角裁切到常见可读纬度范围，避免极地大幅拉伸压缩其他大洲
const WORLD_FIT_BOUNDS: GeoPermissibleObjects = {
  type: 'MultiPoint',
  coordinates: [
    [-180, -56],
    [180, 78],
    [0, 0],
  ],
};

interface FoodMapCanvasProps {
  overseasRegions: FoodOverseasRegion[];
  stats: FoodMapStats;
  selectedRegionKey: string | null;
  onSelectRegion: (regionKey: string | null) => void;
}

export function FoodMapCanvas({
  overseasRegions,
  stats,
  selectedRegionKey,
  onSelectRegion,
}: FoodMapCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const panZoomGRef = useRef<SVGGElement | null>(null);
  const zoomBehaviorRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const zoomCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animRafRef = useRef<number | null>(null);
  const skipZoomCommitRef = useRef(false);
  const chinaFitKRef = useRef<number>(2.6);
  const chinaFitTransformRef = useRef<ZoomTransform>(zoomIdentity);
  const worldFitTransformRef = useRef<ZoomTransform>(zoomIdentity);
  const worldTranslateExtentRef = useRef<[[number, number], [number, number]]>([
    [-BASE_W * 0.8, -BASE_H * 0.8],
    [BASE_W * 1.8, BASE_H * 1.8],
  ]);
  const lastCenteredSizeRef = useRef<{ w: number; h: number } | null>(null);
  const viewModeRef = useRef<'china' | 'world'>('china');
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({ w: 390, h: 790 });
  const [sizeReady, setSizeReady] = useState(false);
  const [geo, setGeo] = useState<LoadedGeoData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity);
  const initialCenteredRef = useRef(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 50 && rect.height > 50) {
        setContainerSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
        setSizeReady(true);
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  useEffect(() => {
    let active = true;
    loadStaticGeoData()
      .then((data) => {
        if (active) setGeo(data);
      })
      .catch((err) => {
        if (active) setLoadError(err?.message || '地图数据加载失败');
      });
    return () => {
      active = false;
    };
  }, []);

  const viewW = containerSize.w;
  const viewH = containerSize.h;

  // 统一标准 Web 墨卡托投影（经纬线正交，中国端正无斜切变形，世界与高德/主流地图一致零撕裂）
  // 初始中国与世界视角均聚焦在上半屏可视区（避开默认半屏抽屉 HALF_RATIO = 0.52）
  const {
    projection,
    pathGen,
    chinaFitTransform,
    chinaFitK,
    worldFitTransform,
    chinaCenterProjected,
    worldTranslateExtent,
  } = useMemo(() => {
    const proj = geoMercator().scale(126).translate([BASE_W / 2, BASE_H / 2 + 24]);
    const pg = geoPath(proj);

    // 默认可见上半屏区域（扣除顶部浮动按钮条与下半屏半高抽屉）
    const safeTop = 48;
    const safeBottom = Math.max(safeTop + 120, Math.round(viewH * 0.47));
    const targetCenterX = viewW / 2;
    const targetCenterY = safeTop + (safeBottom - safeTop) / 2;
    const availW = Math.max(120, viewW * 0.92);
    const availH = Math.max(100, safeBottom - safeTop - 12);

    let fitTransform = zoomIdentity;
    let fitK = 2.6;
    let chinaCenter: [number, number] = [BASE_W / 2, BASE_H / 2];

    if (geo && geo.chinaProvinces.length > 0) {
      const chinaFc: GeoPermissibleObjects = {
        type: 'FeatureCollection',
        features: geo.nineDashFeature
          ? [...geo.chinaProvinces, geo.nineDashFeature]
          : geo.chinaProvinces,
      } as any;
      const [[x0, y0], [x1, y1]] = pg.bounds(chinaFc);
      const bw = Math.max(1, x1 - x0);
      const bh = Math.max(1, y1 - y0);
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;

      const provFc: GeoPermissibleObjects = {
        type: 'FeatureCollection',
        features: geo.chinaProvinces,
      } as any;
      const [[px0, py0], [px1, py1]] = pg.bounds(provFc);
      chinaCenter = [(px0 + px1) / 2, (py0 + py1) / 2];

      const targetScale = Math.min(availW / bw, availH / bh);
      fitK = targetScale;
      const tx = targetCenterX - cx * targetScale;
      const ty = targetCenterY - cy * targetScale;
      fitTransform = zoomIdentity.translate(tx, ty).scale(targetScale);
    }

    let wTransform = zoomIdentity;
    let wBounds: [[number, number], [number, number]] = [
      [-BASE_W * 0.8, -BASE_H * 0.8],
      [BASE_W * 1.8, BASE_H * 1.8],
    ];
    if (geo && geo.worldCountries.length > 0) {
      const [[wx0, wy0], [wx1, wy1]] = pg.bounds(WORLD_FIT_BOUNDS);
      const wbw = Math.max(1, wx1 - wx0);
      const wbh = Math.max(1, wy1 - wy0);
      const wcx = (wx0 + wx1) / 2;
      const wcy = (wy0 + wy1) / 2;
      const wScale = Math.min((viewW * 0.96) / wbw, (safeBottom - safeTop - 10) / wbh);
      wTransform = zoomIdentity
        .translate(targetCenterX - wcx * wScale, targetCenterY - wcy * wScale)
        .scale(wScale);
      wBounds = [
        [wx0 - wbw * 0.35, wy0 - wbh * 0.55],
        [wx1 + wbw * 0.35, wy1 + wbh * 0.55],
      ];
    }

    return {
      projection: proj,
      pathGen: pg,
      chinaFitTransform: fitTransform,
      chinaFitK: fitK,
      worldFitTransform: wTransform,
      chinaCenterProjected: chinaCenter,
      worldTranslateExtent: wBounds,
    };
  }, [geo, viewW, viewH]);

  chinaFitKRef.current = chinaFitK;
  chinaFitTransformRef.current = chinaFitTransform;
  worldFitTransformRef.current = worldFitTransform;
  worldTranslateExtentRef.current = worldTranslateExtent;

  // 预计算静态路径字符串，避免拖拽缩放时重复调用 d3 geoPath 计算
  const renderedPaths = useMemo(() => {
    if (!geo) return null;
    const provinces = geo.chinaProvinces.map((f) => {
      const adcode = String(f.properties.adcode);
      const meta = CHINA_PROVINCE_MAP.get(adcode);
      const centerLonLat = meta?.center || f.properties.centroid || f.properties.center;
      const projected = centerLonLat ? projection(centerLonLat) : null;
      const fallback = pathGen.centroid(f as any);
      const labelPos: [number, number] =
        projected && Number.isFinite(projected[0]) && Number.isFinite(projected[1])
          ? projected
          : [fallback[0] || 0, fallback[1] || 0];
      return {
        adcode,
        key: makeCnRegionKey(adcode),
        name: meta?.shortName || String(f.properties.name || adcode),
        d: pathGen(f as any) || '',
        labelPos,
      };
    });

    const nineDashD = geo.nineDashFeature ? pathGen(geo.nineDashFeature as any) || '' : '';

    const countries = geo.worldCountries.map((f, idx) => {
      const code = f.id !== undefined && f.id !== null ? String(f.id).padStart(3, '0') : `unmapped_${idx}`;
      const centroid = pathGen.centroid(f as any);
      return {
        code,
        name: f.properties?.name || code,
        d: pathGen(f as any) || '',
        centroid: [Number.isFinite(centroid[0]) ? centroid[0] : 0, Number.isFinite(centroid[1]) ? centroid[1] : 0] as [number, number],
      };
    });

    return { provinces, nineDashD, countries };
  }, [geo, pathGen, projection]);

  const countryToRegion = useMemo(
    () => buildCountryToRegionMap(overseasRegions),
    [overseasRegions]
  );

  // 计算每个海外大区的徽标锚点（默认大区使用合理视觉中心，自定义大区取成员国质心均值）
  const overseasBadgeAnchors = useMemo(() => {
    const map = new Map<string, [number, number]>();
    if (!renderedPaths) return map;

    for (const region of overseasRegions) {
      const seed = DEFAULT_OVERSEAS_REGIONS.find((s) => s.name === region.name);
      if (seed) {
        const pt = projection(seed.labelCenter);
        if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
          map.set(region.id, pt);
          continue;
        }
      }
      const codeSet = new Set((region.country_codes || []).map((c) => String(c).padStart(3, '0')));
      const pts = renderedPaths.countries
        .filter((c) => codeSet.has(c.code) && (c.centroid[0] !== 0 || c.centroid[1] !== 0))
        .map((c) => c.centroid);
      if (pts.length > 0) {
        const sx = pts.reduce((acc, p) => acc + p[0], 0);
        const sy = pts.reduce((acc, p) => acc + p[1], 0);
        map.set(region.id, [sx / pts.length, sy / pts.length]);
      }
    }
    return map;
  }, [overseasRegions, renderedPaths, projection]);

  const cancelAnimation = useCallback(() => {
    if (animRafRef.current !== null) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
    skipZoomCommitRef.current = false;
  }, []);

  // 初始化 d3-zoom，并在首次加载完成后平滑聚焦中国
  // 缩放/拖拽及视角切换动画期间直接操作 <g> transform，零多余 React 重绘；仅在跨阈值或手势/动画结束时提交状态
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl || !geo) return;

    const zoomBeh = d3Zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.3, 18])
      .translateExtent([
        [-BASE_W * 0.8, -BASE_H * 0.8],
        [BASE_W * 1.8, BASE_H * 1.8],
      ])
      .on('start', (event) => {
        if (event.sourceEvent) {
          cancelAnimation();
        }
      })
      .on('zoom', (event) => {
        const nextT: ZoomTransform = event.transform;
        if (panZoomGRef.current) {
          panZoomGRef.current.setAttribute('transform', nextT.toString());
        }
        const nextMode: 'china' | 'world' =
          nextT.k < chinaFitKRef.current * WORLD_SWITCH_RATIO ? 'world' : 'china';
        if (wrapRef.current) {
          wrapRef.current.dataset.zoomK = nextT.k.toFixed(2);
          wrapRef.current.dataset.viewMode = nextMode;
        }
        if (nextMode !== viewModeRef.current) {
          viewModeRef.current = nextMode;
          setTransform(nextT);
        }
        if (skipZoomCommitRef.current) return;
        if (zoomCommitTimerRef.current) clearTimeout(zoomCommitTimerRef.current);
        zoomCommitTimerRef.current = setTimeout(() => {
          zoomCommitTimerRef.current = null;
          setTransform(nextT);
        }, 110);
      })
      .on('end', (event) => {
        if (skipZoomCommitRef.current) return;
        if (zoomCommitTimerRef.current) {
          clearTimeout(zoomCommitTimerRef.current);
          zoomCommitTimerRef.current = null;
        }
        setTransform(event.transform);
      });

    zoomBehaviorRef.current = zoomBeh;
    const sel = select(svgEl);
    sel.call(zoomBeh);

    if (!initialCenteredRef.current && sizeReady) {
      initialCenteredRef.current = true;
      lastCenteredSizeRef.current = { w: containerSize.w, h: containerSize.h };
      zoomBeh.translateExtent(worldTranslateExtentRef.current);
      sel.call(zoomBeh.transform, chinaFitTransformRef.current);
    }

    return () => {
      cancelAnimation();
      if (zoomCommitTimerRef.current) {
        clearTimeout(zoomCommitTimerRef.current);
        zoomCommitTimerRef.current = null;
      }
      sel.on('.zoom', null);
    };
  }, [geo, sizeReady, cancelAnimation]);

  // 窗口尺寸变化或旋转屏幕时更新拖动边界并按当前视角重新居中，避免桌面端/横竖屏切换后地图偏位
  useEffect(() => {
    const svgEl = svgRef.current;
    const zoomBeh = zoomBehaviorRef.current;
    if (!svgEl || !zoomBeh || !geo) return;
    zoomBeh.translateExtent(worldTranslateExtent);
    if (!sizeReady || !initialCenteredRef.current) return;
    const prev = lastCenteredSizeRef.current;
    if (prev && Math.abs(prev.w - viewW) <= 2 && Math.abs(prev.h - viewH) <= 2) return;
    lastCenteredSizeRef.current = { w: viewW, h: viewH };
    cancelAnimation();
    const target =
      viewModeRef.current === 'world' ? worldFitTransformRef.current : chinaFitTransformRef.current;
    select(svgEl).call(zoomBeh.transform, target);
  }, [geo, sizeReady, viewW, viewH, worldTranslateExtent, cancelAnimation]);

  const animateTransformTo = useCallback(
    (target: ZoomTransform, durationMs = 280) => {
      const svgEl = svgRef.current;
      const zoomBeh = zoomBehaviorRef.current;
      if (!svgEl || !zoomBeh) return;
      cancelAnimation();
      if (zoomCommitTimerRef.current) {
        clearTimeout(zoomCommitTimerRef.current);
        zoomCommitTimerRef.current = null;
      }
      const sel = select(svgEl);
      const start = getZoomTransform(svgEl);
      const t0 = performance.now();
      const tick = (now: number) => {
        const p = Math.min(1, (now - t0) / durationMs);
        const ease = 1 - Math.pow(1 - p, 3);
        const next = zoomIdentity
          .translate(start.x + (target.x - start.x) * ease, start.y + (target.y - start.y) * ease)
          .scale(start.k + (target.k - start.k) * ease);
        if (p < 1) {
          skipZoomCommitRef.current = true;
          sel.call(zoomBeh.transform, next);
          skipZoomCommitRef.current = false;
          animRafRef.current = requestAnimationFrame(tick);
        } else {
          animRafRef.current = null;
          skipZoomCommitRef.current = false;
          sel.call(zoomBeh.transform, target);
        }
      };
      animRafRef.current = requestAnimationFrame(tick);
    },
    [cancelAnimation]
  );

  const handleResetToChina = useCallback(() => {
    animateTransformTo(chinaFitTransform);
  }, [animateTransformTo, chinaFitTransform]);

  const handleZoomToWorld = useCallback(() => {
    animateTransformTo(worldFitTransform);
  }, [animateTransformTo, worldFitTransform]);

  const k = transform.k || 1;
  const viewMode: 'china' | 'world' = k < chinaFitK * WORLD_SWITCH_RATIO ? 'world' : 'china';
  viewModeRef.current = viewMode;

  const handleChinaProvinceClick = (regionKey: string) => {
    if (viewMode === 'world') {
      const next = selectedRegionKey === CHINA_ALL_KEY ? null : CHINA_ALL_KEY;
      onSelectRegion(next);
      return;
    }
    onSelectRegion(selectedRegionKey === regionKey ? null : regionKey);
  };

  const handleOverseasClick = (regionId: string) => {
    const key = makeOvRegionKey(regionId);
    onSelectRegion(selectedRegionKey === key ? null : key);
  };

  const chinaWorldSelected = viewMode === 'world' && selectedRegionKey === CHINA_ALL_KEY;
  const chinaWorldLit = stats.chinaTotalDishCount > 0;
  const strokeUnit = 1 / k;
  const badgeR = Math.min(20, Math.max(10 / k, 1.2));
  const badgeFontSize = badgeR * 1.08;

  return (
    <div
      ref={wrapRef}
      className="relative w-full h-full overflow-hidden bg-[#EEF3FD] select-none"
      data-testid="food-map-canvas"
      data-view-mode={viewMode}
      data-zoom-k={k.toFixed(2)}
      data-selected-region={selectedRegionKey || ''}
    >
      {!geo && !loadError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-[#64708F]">
          <Loader2 className="w-5 h-5 animate-spin text-[#545E79]" />
          <span className="text-xs">加载离线地图...</span>
        </div>
      )}

      {loadError && (
        <div className="absolute inset-0 flex items-center justify-center p-4 text-xs text-rose-600 bg-rose-50/60">
          {loadError}
        </div>
      )}

      <svg
        ref={svgRef}
        viewBox={`0 0 ${viewW} ${viewH}`}
        preserveAspectRatio="xMidYMid meet"
        className="w-full h-full block touch-none cursor-grab active:cursor-grabbing"
        style={{ touchAction: 'none' }}
      >
        <g ref={panZoomGRef} transform={transform.toString()}>
          {/* 世界底图（已剔除与中国/港澳台重叠多边形） */}
          {renderedPaths?.countries.map((country) => {
            const ovRegion = countryToRegion.get(country.code);
            const ovKey = ovRegion ? makeOvRegionKey(ovRegion.id) : null;
            const count = ovKey ? stats.countsByRegion.get(ovKey) || 0 : 0;
            const isLit = count > 0;
            const isSelected = Boolean(ovKey && selectedRegionKey === ovKey);

            let fill = FOOD_MAP_COLORS.landUnassigned;
            if (ovRegion) {
              fill = isSelected
                ? FOOD_MAP_COLORS.selectedFill
                : isLit
                ? FOOD_MAP_COLORS.lit
                : FOOD_MAP_COLORS.landDefault;
            }

            return (
              <path
                key={country.code}
                d={country.d}
                fill={fill}
                stroke={isSelected ? FOOD_MAP_COLORS.selectedStroke : FOOD_MAP_COLORS.landStroke}
                strokeWidth={(isSelected ? 1.8 : 0.6) * strokeUnit}
                strokeLinejoin="round"
                className={ovRegion ? 'cursor-pointer transition-colors duration-150' : ''}
                data-region-key={ovKey || undefined}
                onClick={(e) => {
                  if (!ovRegion) return;
                  e.stopPropagation();
                  handleOverseasClick(ovRegion.id);
                }}
              />
            );
          })}

          {/* 中国分省矢量层（世界视角下视觉合并为中国总高亮区域；中国视角下独立高亮与点选） */}
          {renderedPaths?.provinces.map((prov) => {
            const count = stats.countsByRegion.get(prov.key) || 0;
            const isLit = viewMode === 'world' ? chinaWorldLit : count > 0;
            const isSelected =
              viewMode === 'world' ? chinaWorldSelected : selectedRegionKey === prov.key;

            const fill = isSelected
              ? FOOD_MAP_COLORS.selectedFill
              : isLit
              ? FOOD_MAP_COLORS.lit
              : FOOD_MAP_COLORS.landDefault;

            const stroke =
              viewMode === 'world'
                ? isSelected
                  ? FOOD_MAP_COLORS.selectedStroke
                  : fill
                : isSelected
                ? FOOD_MAP_COLORS.selectedStroke
                : FOOD_MAP_COLORS.landStroke;

            return (
              <path
                key={prov.adcode}
                d={prov.d}
                fill={fill}
                stroke={stroke}
                strokeWidth={(viewMode === 'world' ? (isSelected ? 1.4 : 0.25) : isSelected ? 1.8 : 0.65) * strokeUnit}
                strokeLinejoin="round"
                className="cursor-pointer transition-colors duration-150"
                data-region-key={viewMode === 'world' ? CHINA_ALL_KEY : prov.key}
                data-province-adcode={prov.adcode}
                onClick={(e) => {
                  e.stopPropagation();
                  handleChinaProvinceClick(prov.key);
                }}
              />
            );
          })}

          {/* 九段线（纯装饰线，不可点选、不计入省份） */}
          {renderedPaths?.nineDashD && (
            <path
              d={renderedPaths.nineDashD}
              fill="none"
              stroke={FOOD_MAP_COLORS.nineDashStroke}
              strokeWidth={0.85 * strokeUnit}
              pointerEvents="none"
            />
          )}

          {/* 中国视角：各省独立圆形数字角标 */}
          {viewMode === 'china' &&
            renderedPaths?.provinces.map((prov) => {
              const count = stats.countsByRegion.get(prov.key) || 0;
              if (count <= 0) return null;
              const [cx, cy] = prov.labelPos;
              const isSelected = selectedRegionKey === prov.key;
              return (
                <g
                  key={`badge-${prov.adcode}`}
                  transform={`translate(${cx}, ${cy})`}
                  className="cursor-pointer"
                  data-badge-key={prov.key}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleChinaProvinceClick(prov.key);
                  }}
                >
                  <circle
                    r={badgeR}
                    fill={isSelected ? '#173A32' : FOOD_MAP_COLORS.badgeBg}
                    stroke="#FFFFFF"
                    strokeWidth={1.1 * strokeUnit}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={FOOD_MAP_COLORS.badgeText}
                    fontSize={badgeFontSize}
                    fontWeight={700}
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
                  >
                    {count}
                  </text>
                </g>
              );
            })}

          {/* 世界视角：中国合并汇总单一圆形角标 */}
          {viewMode === 'world' && chinaWorldLit && (
            <g
              transform={`translate(${chinaCenterProjected[0]}, ${chinaCenterProjected[1]})`}
              className="cursor-pointer"
              data-badge-key={CHINA_ALL_KEY}
              onClick={(e) => {
                e.stopPropagation();
                handleChinaProvinceClick(CHINA_ALL_KEY);
              }}
            >
              <circle
                r={badgeR * 1.18}
                fill={chinaWorldSelected ? '#173A32' : FOOD_MAP_COLORS.badgeBg}
                stroke="#FFFFFF"
                strokeWidth={1.2 * strokeUnit}
              />
              <text
                textAnchor="middle"
                dominantBaseline="central"
                fill="#FFFFFF"
                fontSize={badgeFontSize * 1.1}
                fontWeight={700}
                style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
              >
                {stats.chinaTotalDishCount}
              </text>
            </g>
          )}

          {/* 海外大区角标（两种视角下均在有记录时显示） */}
          {overseasRegions.map((region) => {
            const key = makeOvRegionKey(region.id);
            const count = stats.countsByRegion.get(key) || 0;
            if (count <= 0) return null;
            const pos = overseasBadgeAnchors.get(region.id);
            if (!pos) return null;
            const isSelected = selectedRegionKey === key;
            return (
              <g
                key={`ov-badge-${region.id}`}
                transform={`translate(${pos[0]}, ${pos[1]})`}
                className="cursor-pointer"
                data-badge-key={key}
                onClick={(e) => {
                  e.stopPropagation();
                  handleOverseasClick(region.id);
                }}
              >
                <circle
                  r={badgeR}
                  fill={isSelected ? '#173A32' : FOOD_MAP_COLORS.badgeBg}
                  stroke="#FFFFFF"
                  strokeWidth={1.1 * strokeUnit}
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="#FFFFFF"
                  fontSize={badgeFontSize}
                  fontWeight={700}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
                >
                  {count}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      {/* 右上角轻量控制组：视角标签 + 回到中国 + 世界视角快捷切换 */}
      <div className="absolute top-2.5 right-2.5 flex flex-col gap-1.5 z-10">
        <button
          type="button"
          onClick={handleResetToChina}
          className={`flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold shadow-sm border transition-all active:scale-95 ${
            viewMode === 'china'
              ? 'bg-[#296659] text-white border-[#296659]'
              : 'bg-white/95 text-[#273933] border-[#d9e0db] hover:bg-white'
          }`}
          title="回到中国视角"
        >
          <LocateFixed className="w-3.5 h-3.5" />
          <span>回到中国</span>
        </button>
        <button
          type="button"
          onClick={handleZoomToWorld}
          className={`flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold shadow-sm border transition-all active:scale-95 ${
            viewMode === 'world'
              ? 'bg-[#296659] text-white border-[#296659]'
              : 'bg-white/95 text-[#425f56] border-[#d9e0db] hover:bg-white'
          }`}
          title="切换世界视角"
        >
          <Globe2 className="w-3.5 h-3.5" />
          <span>世界视角</span>
        </button>
      </div>

      {/* 左上角轻量图例 */}
      <div className="absolute top-2.5 left-2.5 flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/90 backdrop-blur-xs border border-[#BDC6E3]/80 shadow-xs text-[10px] text-[#545E79] pointer-events-none z-10">
        <span className="inline-flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded-xs bg-[#296659] inline-block" />
          已记录
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded-xs bg-[#DCE3DF] inline-block" />
          未记录
        </span>
        <span className="text-[#9BA8C8] font-mono">
          {viewMode === 'world' ? '世界' : '分省'}
        </span>
      </div>
    </div>
  );
}
