import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AIM_FOV,
  AIM_HORIZON_FRACTION,
  AIM_STYLES,
  bearingTicks,
  createProjection,
  elevationLines,
  labelWidth,
  naturalFocal,
  sceneTopAngle,
  traceRidge,
  visualProminence,
  type AimProjection,
  type AimStyle
} from '../aim';
import { cardinal, formatDistance, formatElevation, normalize180, normalize360, type PeakView } from '../geo';
import type { HorizonProfile } from '../worker/terrain.worker';

interface ReferenceOverlay {
  /** Horizon row as a fraction of the image height (0 top, 1 bottom). */
  horizonFraction: number;
  /** Horizontal field of view of the reference photo, in degrees. */
  fov: number;
}

export interface PanoramaProps {
  peaks: PeakView[];
  viewBearing: number;
  onViewBearing: (bearing: number) => void;
  follow: boolean;
  onFollowChange: (follow: boolean) => void;
  heading: number | null;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  radiusKm: number;
  altitudeKnown: boolean;
  /** Eye altitude in metres, shown with the viewpoint summary. */
  eyeAlt: number;
  horizon: HorizonProfile | null;
  hidden: Set<number>;
  /** Horizontal field of view in degrees. 90 for the plain panorama, the
   * camera's own lens width when the video is behind the overlay. */
  fov?: number;
  /** No sky or ground fill: the ridge is drawn over the live camera. */
  camera?: boolean;
  /** Draw the peaks the terrain hides, as hollow rings. */
  showHidden?: boolean;
  onToggleHidden?: () => void;
  /** Present when the caller can switch to the camera overlay. */
  onCamera?: () => void;
  /** Present when the caller can move the viewpoint to a peak's summit. */
  onStandOn?: (peak: PeakView) => void;
  /** Which aim visualization to show. */
  aimStyle: AimStyle;
  onAimStyleChange: (style: AimStyle) => void;
  /** Draw a photogrammetry-style overlay for a reference photo (dev tool). */
  reference?: ReferenceOverlay;
}

interface PlacedLabel {
  peak: PeakView;
  selected: boolean;
  cx: number;
  baseline: number;
  width: number;
  box: { x0: number; x1: number; y0: number; y1: number };
  markerX: number;
  markerY: number;
  leaderEnd: [number, number];
}

interface SkylineData {
  cameraLayers: Array<{ line: string }>;
  naturalLayers: Array<{ area: string; line: string; fill: string; stroke: string }>;
  referenceLine: string | null;
  referenceArea: string | null;
  mass: string | null;
  haze: Array<{ d: string; color: string }>;
  ridge: string | null;
}

const EMPTY_SKYLINE: SkylineData = {
  cameraLayers: [],
  naturalLayers: [],
  referenceLine: null,
  referenceArea: null,
  mass: null,
  haze: [],
  ridge: null
};

const DEG = Math.PI / 180;

const rgb = (c: [number, number, number]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

function mixRgb(from: [number, number, number], to: [number, number, number], t: number): string {
  const k = Math.max(0, Math.min(1, t));
  return rgb([
    Math.round(from[0] + (to[0] - from[0]) * k),
    Math.round(from[1] + (to[1] - from[1]) * k),
    Math.round(from[2] + (to[2] - from[2]) * k)
  ]);
}

/** Split the outer ridge into distance buckets so far sections read hazier. */
function buildHaze(
  points: Array<[number, number]>,
  distances: number[],
  maxDistance: number
): Array<{ d: string; color: string }> {
  if (points.length < 2) return [];
  const near: [number, number, number] = [20, 26, 58];
  const far: [number, number, number] = [126, 140, 196];
  const bucketOf = (distance: number) => {
    const t = Math.max(0, Math.min(1, distance / Math.max(1, maxDistance)));
    return Math.min(6, Math.round(t * 6));
  };
  const segments: Array<{ d: string; color: string }> = [];
  const pushRun = (from: number, to: number, bucket: number) => {
    if (to <= from) return;
    const run: string[] = [];
    for (let k = from; k <= to; k++) run.push(`${points[k][0].toFixed(1)} ${points[k][1].toFixed(1)}`);
    segments.push({ d: `M ${run.join(' L ')}`, color: mixRgb(near, far, bucket / 6) });
  };
  let start = 0;
  let bucket = bucketOf(distances[0] ?? 0);
  for (let i = 1; i < points.length; i++) {
    const next = bucketOf(distances[i] ?? 0);
    if (next === bucket) continue;
    pushRun(start, i - 1, bucket);
    start = i;
    bucket = next;
  }
  pushRun(start, points.length - 1, bucket);
  return segments;
}

export default function Panorama({
  peaks,
  viewBearing,
  onViewBearing,
  follow,
  onFollowChange,
  heading,
  selectedId,
  onSelect,
  radiusKm,
  altitudeKnown,
  eyeAlt,
  horizon,
  hidden,
  fov = 90,
  camera = false,
  showHidden = false,
  onToggleHidden,
  onCamera,
  onStandOn,
  aimStyle,
  onAimStyleChange,
  reference
}: PanoramaProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const dragRef = useRef<{ startX: number; startBearing: number } | null>(null);
  const movedRef = useRef(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0].contentRect;
      setSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { w, h } = size;
  const referenceMode = reference != null;
  const plotTop = referenceMode ? 0 : camera ? 58 : 96;
  const plotBottom = referenceMode
    ? h
    : Math.max(plotTop + 60, h - (camera ? 92 : 104));

  const projection = useMemo<AimProjection | null>(() => {
    if (!w || !h) return null;
    const horizonFraction =
      reference?.horizonFraction ?? (camera ? 0.63 : AIM_HORIZON_FRACTION[aimStyle]);
    const horizonY = plotTop + (plotBottom - plotTop) * horizonFraction;

    if (reference) {
      const refFov = Math.max(8, Math.min(120, reference.fov));
      const focal = w / 2 / Math.tan((refFov * DEG) / 2);
      return createProjection({
        w,
        h,
        plotTop,
        plotBottom,
        xMode: 'perspective',
        yMode: 'perspective',
        fov: refFov,
        horizonY,
        focal
      });
    }

    if (camera) {
      const camFov = Math.max(8, Math.min(140, fov));
      const focal = w / 2 / Math.tan((camFov * DEG) / 2);
      const vScale = (horizonY - plotTop) / sceneTopAngle(horizon, peaks);
      return createProjection({
        w,
        h,
        plotTop,
        plotBottom,
        xMode: 'perspective',
        yMode: 'linear',
        fov: camFov,
        horizonY,
        focal,
        vScale
      });
    }

    if (aimStyle === 'natural') {
      const focal = naturalFocal(w, plotTop, plotBottom);
      return createProjection({
        w,
        h,
        plotTop,
        plotBottom,
        xMode: 'perspective',
        yMode: 'perspective',
        fov: 0,
        horizonY,
        focal
      });
    }

    const vScale = (horizonY - plotTop) / sceneTopAngle(horizon, peaks);
    return createProjection({
      w,
      h,
      plotTop,
      plotBottom,
      xMode: 'linear',
      yMode: 'linear',
      fov: AIM_FOV[aimStyle],
      horizonY,
      vScale
    });
  }, [w, h, plotTop, plotBottom, reference, camera, aimStyle, fov, horizon, peaks]);

  const halfFov = projection?.halfFov ?? 45;

  const inView = useMemo(() => {
    return peaks
      .map((peak) => ({ peak, rel: normalize180(peak.bearing - viewBearing) }))
      .filter((entry) => Math.abs(entry.rel) <= halfFov + 1)
      .sort((a, b) => b.peak.angle - a.peak.angle);
  }, [peaks, viewBearing, halfFov]);

  const visible = useMemo(
    () => inView.filter((entry) => !hidden.has(entry.peak.id) || entry.peak.id === selectedId),
    [inView, hidden, selectedId]
  );

  const hiddenInView = inView.length - visible.length;

  const skyline = useMemo<SkylineData | null>(() => {
    if (!horizon || !w || !h || !projection) return null;
    const series = horizon.bands && horizon.bands.length ? horizon.bands : [horizon.angles];
    const cuts = horizon.cuts && horizon.cuts.length ? horizon.cuts : [Infinity];
    const n = series.length;
    // Hidden peaks must not be folded into the skyline, even a selected one:
    // the terrain already knows they sit behind a ridge.
    const ridgePeaks = inView.filter((entry) => !hidden.has(entry.peak.id));
    const traceFor = (bandIndex: number, cut: number) =>
      traceRidge({
        projection,
        horizon,
        viewBearing,
        peaks: ridgePeaks,
        bandIndex,
        cut,
        bottomY: h
      });
    const cutFor = (index: number) =>
      index >= n - 1 ? Infinity : cuts[Math.min(index, cuts.length - 1)] ?? Infinity;

    if (reference) {
      const trace = traceFor(n - 1, Infinity);
      if (!trace) return EMPTY_SKYLINE;
      return { ...EMPTY_SKYLINE, referenceLine: trace.line, referenceArea: trace.area };
    }

    if (camera) {
      const cameraLayers: Array<{ line: string }> = [];
      for (let index = n - 1; index >= 0; index--) {
        const trace = traceFor(index, index === n - 1 ? Infinity : cutFor(index));
        if (trace) cameraLayers.push({ line: trace.line });
      }
      return { ...EMPTY_SKYLINE, cameraLayers };
    }

    if (aimStyle === 'natural') {
      const nearFill: [number, number, number] = [21, 27, 60];
      const farFill: [number, number, number] = [104, 120, 178];
      const nearStroke: [number, number, number] = [74, 88, 142];
      const farStroke: [number, number, number] = [178, 192, 236];
      const naturalLayers: SkylineData['naturalLayers'] = [];
      // Farthest first so nearer ridges paint over the skirts behind them.
      for (let index = n - 1; index >= 0; index--) {
        const trace = traceFor(index, cutFor(index));
        if (!trace) continue;
        const t = n > 1 ? index / (n - 1) : 1;
        naturalLayers.push({
          area: trace.area,
          line: trace.line,
          fill: mixRgb(nearFill, farFill, t),
          stroke: mixRgb(nearStroke, farStroke, t)
        });
      }
      return { ...EMPTY_SKYLINE, naturalLayers };
    }

    const trace = traceFor(n - 1, Infinity);
    if (!trace) return EMPTY_SKYLINE;

    if (aimStyle === 'spotter') {
      return { ...EMPTY_SKYLINE, mass: trace.area, ridge: trace.line };
    }

    const maxDistance = cuts[cuts.length - 1] && Number.isFinite(cuts[cuts.length - 1])
      ? cuts[cuts.length - 1]
      : 120000;
    return {
      ...EMPTY_SKYLINE,
      mass: trace.area,
      haze: buildHaze(trace.points, trace.distances, maxDistance),
      ridge: trace.line
    };
  }, [horizon, w, h, projection, viewBearing, inView, hidden, reference, camera, aimStyle]);

  const selected = selectedId != null ? peaks.find((peak) => peak.id === selectedId) ?? null : null;

  const isSpotter = !referenceMode && !camera && aimStyle === 'spotter';

  const focus = useMemo(() => {
    if (!projection) return null;
    const entries = visible.filter((entry) => Math.abs(entry.rel) <= projection.halfFov);
    if (!entries.length) return null;
    if (selectedId != null) {
      const picked = entries.find((entry) => entry.peak.id === selectedId);
      if (picked) return picked;
    }
    const clear = entries.filter((entry) => !hidden.has(entry.peak.id));
    const pool = clear.length ? clear : entries;
    let best = pool[0];
    for (const entry of pool) {
      if (Math.abs(entry.rel) < Math.abs(best.rel)) best = entry;
    }
    return best;
  }, [projection, visible, selectedId, hidden]);

  const labels = useMemo<PlacedLabel[]>(() => {
    if (!w || !projection) return [];
    if (isSpotter) return [];
    const half = projection.halfFov;
    const entries = visible
      .filter((entry) => Math.abs(entry.rel) <= half)
      // Hidden summits stay unlabelled (unless selected), even when shown as rings.
      .filter((entry) => !hidden.has(entry.peak.id) || entry.peak.id === selectedId)
      .map((entry) => ({
        ...entry,
        prominence: visualProminence(entry.peak, horizon)
      }));
    if (!entries.length) return [];

    const naturalRanking = referenceMode || aimStyle === 'natural';
    const scoreOf = (entry: (typeof entries)[number]) => {
      const centered = 1 - Math.min(1, Math.abs(entry.rel) / Math.max(0.001, half));
      if (naturalRanking) {
        return entry.prominence * 2.4 + Math.max(0, entry.peak.angle) * 0.2 + centered * 0.9;
      }
      return entry.peak.angle + centered * 1.2;
    };

    entries.sort((a, b) => {
      const aSelected = a.peak.id === selectedId;
      const bSelected = b.peak.id === selectedId;
      if (aSelected !== bSelected) return aSelected ? -1 : 1;
      return scoreOf(b) - scoreOf(a);
    });

    const naturalMax = Math.max(6, Math.min(12, Math.round(w / 82)));
    const refMax = Math.max(5, Math.min(10, Math.round(w / 120)));
    const maxLabels = referenceMode ? refMax : naturalRanking ? naturalMax : camera ? 10 : 14;

    const sectorCap = !naturalRanking;
    const sectors = new Map<number, number>();
    const occupied: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    const placed: PlacedLabel[] = [];
    const aboveOffsets = [14, 29, 44, 59, 74, 91];
    const belowOffsets = [20, 35, 50];

    for (const entry of entries) {
      if (placed.length >= maxLabels) break;
      const markerX = projection.xFor(entry.rel);
      const markerY = projection.yFor(entry.peak.angle);
      if (markerX < 1 || markerX > w - 1) continue;
      if (markerY < plotTop - 64 || markerY > plotBottom + 24) continue;

      if (sectorCap) {
        const sector = Math.floor(((entry.rel + half) / (2 * half)) * 6);
        if ((sectors.get(sector) ?? 0) >= 3) continue;
      }

      const width = labelWidth(entry.peak);
      const cx = Math.max(width / 2 + 6, Math.min(w - width / 2 - 6, markerX));
      const candidates: Array<{ baseline: number; above: boolean }> = [];
      for (const offset of aboveOffsets) candidates.push({ baseline: markerY - offset, above: true });
      for (const offset of belowOffsets) candidates.push({ baseline: markerY + offset, above: false });

      let chosen: { baseline: number; above: boolean; box: PlacedLabel['box'] } | null = null;
      for (const candidate of candidates) {
        if (candidate.baseline - 11 < plotTop + 2 || candidate.baseline > plotBottom - 2) continue;
        const box = {
          x0: cx - width / 2 - 5,
          x1: cx + width / 2 + 5,
          y0: candidate.baseline - 11,
          y1: candidate.baseline + 5
        };
        const clash = occupied.some(
          (other) => box.x1 > other.x0 && box.x0 < other.x1 && box.y1 > other.y0 && box.y0 < other.y1
        );
        if (clash) continue;
        chosen = { baseline: candidate.baseline, above: candidate.above, box };
        break;
      }
      if (!chosen) continue;

      occupied.push(chosen.box);
      if (sectorCap) {
        const sector = Math.floor(((entry.rel + half) / (2 * half)) * 6);
        sectors.set(sector, (sectors.get(sector) ?? 0) + 1);
      }
      const endX = Math.max(chosen.box.x0 + 6, Math.min(chosen.box.x1 - 6, markerX));
      const endY = chosen.above ? chosen.box.y1 : chosen.box.y0;
      placed.push({
        peak: entry.peak,
        selected: entry.peak.id === selectedId,
        cx,
        baseline: chosen.baseline,
        width,
        box: chosen.box,
        markerX,
        markerY,
        leaderEnd: [endX, endY]
      });
    }
    return placed;
  }, [visible, w, projection, selectedId, hidden, horizon, referenceMode, aimStyle, isSpotter, camera, plotTop, plotBottom]);

  const labelledIds = useMemo(() => new Set(labels.map((label) => label.peak.id)), [labels]);

  const ticks = useMemo(() => {
    if (!projection || referenceMode || camera) return [];
    return bearingTicks(projection, viewBearing);
  }, [projection, referenceMode, camera, viewBearing]);

  const gridLines = useMemo(() => {
    if (!projection || referenceMode || camera) return [];
    return elevationLines(projection);
  }, [projection, referenceMode, camera]);

  const headingRel = heading != null ? normalize180(heading - viewBearing) : null;
  // When the view is locked to the phone heading the marker would sit under the
  // centre tick, so only show it once the bearing has actually drifted.
  const showHeading =
    !referenceMode && headingRel != null && Math.abs(headingRel) <= halfFov && Math.abs(headingRel) > 0.6;

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (referenceMode) return;
    dragRef.current = { startX: event.clientX, startBearing: viewBearing };
    movedRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (follow) onFollowChange(false);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !w || !projection) return;
    if (Math.abs(event.clientX - drag.startX) > 6) movedRef.current = true;
    // Move the angle under the finger from where it started to where it is now.
    // Linear and rectilinear lenses both stay locked to the terrain while dragging.
    const startRel = projection.relFor(Math.max(0, Math.min(w, drag.startX)));
    const currentRel = projection.relFor(Math.max(0, Math.min(w, event.clientX)));
    onViewBearing(normalize360(drag.startBearing + startRel - currentRel));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  if (!w || !h || !projection) {
    return (
      <div
        className={`panorama ${camera ? 'panorama-camera' : ''} ${referenceMode ? 'panorama-reference' : ''}`}
        ref={containerRef}
      />
    );
  }

  const horizonY = projection.horizonY;
  const labelStyle = referenceMode
    ? { fill: '#fff7e0', stroke: '#05060d', strokeWidth: 3.6, subFill: '#ffd98a', weight: 650 }
    : camera
      ? { fill: '#f8fafc', stroke: '#04070c', strokeWidth: 3.4, subFill: '#cbd5e1', weight: 600 }
      : { fill: '#ecedf9', stroke: '#05050c', strokeWidth: 2.6, subFill: '#9aa0c4', weight: 600 };

  return (
    <div
      className={`panorama ${camera ? 'panorama-camera' : ''} ${referenceMode ? 'panorama-reference' : ''}`}
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <svg width={w} height={h} className="panorama-svg">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#07060e" />
            <stop offset="58%" stopColor="#10132b" />
            <stop offset="100%" stopColor="#26345f" />
          </linearGradient>
          <linearGradient id="rock" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1a1f3e" />
            <stop offset="45%" stopColor="#0e1128" />
            <stop offset="100%" stopColor="#06060f" />
          </linearGradient>
          <linearGradient id="mass" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#232b58" />
            <stop offset="55%" stopColor="#151a3a" />
            <stop offset="100%" stopColor="#06060f" />
          </linearGradient>
        </defs>

        {!camera && !referenceMode ? (
          <>
            <rect x={0} y={0} width={w} height={h} fill="url(#sky)" />
            {skyline && (skyline.mass || skyline.naturalLayers.length) ? null : (
              <rect
                x={0}
                y={Math.max(0, horizonY)}
                width={w}
                height={Math.max(0, h - horizonY)}
                fill="url(#rock)"
              />
            )}
          </>
        ) : null}

        {!camera && !referenceMode ? (
          <>
            {gridLines.map((line) => (
              <g key={`grid-${line.angle}`}>
                <line
                  x1={0}
                  x2={w}
                  y1={line.y}
                  y2={line.y}
                  stroke="#ffffff"
                  strokeOpacity={0.045}
                  strokeDasharray="2 6"
                />
                <text x={7} y={line.y - 4} fontSize={8} fill="#4c5077">
                  {line.angle > 0 ? '+' : ''}
                  {line.angle}°
                </text>
              </g>
            ))}
            <line
              x1={0}
              x2={w}
              y1={horizonY}
              y2={horizonY}
              stroke="#8fa9e8"
              strokeOpacity={0.2}
              strokeDasharray="1 5"
            />
          </>
        ) : null}

        {skyline ? (
          referenceMode ? (
            skyline.referenceLine ? (
              <g>
                {skyline.referenceArea ? (
                  <path d={skyline.referenceArea} fill="#ffc84a" fillOpacity={0.07} />
                ) : null}
                <path
                  d={skyline.referenceLine}
                  fill="none"
                  stroke="#05060d"
                  strokeOpacity={0.55}
                  strokeWidth={4.6}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                <path
                  d={skyline.referenceLine}
                  fill="none"
                  stroke="#ffc84a"
                  strokeWidth={2}
                  strokeOpacity={0.96}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </g>
            ) : null
          ) : camera ? (
            skyline.cameraLayers.map((layer, index) => (
              <path
                key={`ridge-${index}`}
                d={layer.line}
                fill="none"
                stroke="#dbeafe"
                strokeOpacity={index === 0 ? 0.92 : 0.5}
                strokeWidth={index === 0 ? 1.7 : 1.1}
                strokeLinejoin="round"
              />
            ))
          ) : aimStyle === 'natural' ? (
            <g>
              {skyline.naturalLayers.map((layer, index) => (
                <g key={`layer-${index}`}>
                  <path d={layer.area} fill={layer.fill} />
                  <path
                    d={layer.line}
                    fill="none"
                    stroke={layer.stroke}
                    strokeWidth={index === 0 ? 1.5 : 1.1}
                    strokeOpacity={0.9}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              ))}
            </g>
          ) : (
            <g>
              {skyline.mass ? <path d={skyline.mass} fill="url(#mass)" /> : null}
              {aimStyle === 'spotter' ? (
                skyline.ridge ? (
                  <path
                    d={skyline.ridge}
                    fill="none"
                    stroke="#a9b6ea"
                    strokeOpacity={0.82}
                    strokeWidth={1.6}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ) : null
              ) : skyline.haze.length ? (
                skyline.haze.map((segment, index) => (
                  <path
                    key={`haze-${index}`}
                    d={segment.d}
                    fill="none"
                    stroke={segment.color}
                    strokeWidth={1.6}
                    strokeOpacity={0.92}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))
              ) : skyline.ridge ? (
                <path
                  d={skyline.ridge}
                  fill="none"
                  stroke="#7f8fc4"
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                />
              ) : null}
            </g>
          )
        ) : null}

        {isSpotter ? (
          <g pointerEvents="none">
            <line
              x1={w / 2}
              x2={w / 2}
              y1={plotTop - 4}
              y2={plotBottom}
              stroke="#b18cf0"
              strokeOpacity={0.26}
              strokeWidth={1}
              strokeDasharray="3 7"
            />
            <line
              x1={w / 2 - 14}
              x2={w / 2 + 14}
              y1={horizonY}
              y2={horizonY}
              stroke="#b18cf0"
              strokeOpacity={0.6}
              strokeWidth={1.2}
            />
            <line
              x1={w / 2}
              x2={w / 2}
              y1={horizonY - 14}
              y2={horizonY + 14}
              stroke="#b18cf0"
              strokeOpacity={0.6}
              strokeWidth={1.2}
            />
            <circle cx={w / 2} cy={horizonY} r={2.2} fill="#b18cf0" fillOpacity={0.9} />
            <path
              d={`M ${w / 2 - 5} ${plotTop - 4} L ${w / 2 + 5} ${plotTop - 4} L ${w / 2} ${plotTop + 4} Z`}
              fill="#b18cf0"
              fillOpacity={0.85}
            />
          </g>
        ) : null}

        {focus && isSpotter
          ? (() => {
              const fx = projection.xFor(focus.rel);
              const fy = projection.yFor(focus.peak.angle);
              if (fx < 0 || fx > w || fy < plotTop - 20 || fy > plotBottom + 20) return null;
              return (
                <circle
                  cx={fx}
                  cy={fy}
                  r={8.5}
                  fill="none"
                  stroke="#b18cf0"
                  strokeOpacity={0.5}
                  strokeWidth={1.2}
                  pointerEvents="none"
                />
              );
            })()
          : null}

        {inView.slice(0, 260).map(({ peak, rel }) => {
          const x = projection.xFor(rel);
          const y = projection.yFor(peak.angle);
          const isSelected = peak.id === selectedId;
          const isHidden = hidden.has(peak.id);
          if (isHidden && !showHidden && !isSelected) return null;
          if (x < -8 || x > w + 8 || y < plotTop - 80 || y > plotBottom + 30) return null;
          const labelled = labelledIds.has(peak.id);
          const radius = referenceMode
            ? isHidden
              ? 2.4
              : 3.2
            : isSelected
              ? 5.2
              : isHidden
                ? 2.6
                : labelled
                  ? 2.8
                  : 1.7;
          const fill = referenceMode
            ? isHidden
              ? 'none'
              : '#ffc84a'
            : isHidden
              ? 'none'
              : isSelected
                ? '#8fa9e8'
                : '#b18cf0';
          const stroke = referenceMode
            ? '#05060d'
            : isHidden
              ? isSelected
                ? '#8fa9e8'
                : '#62678f'
              : isSelected
                ? '#05050c'
                : 'none';
          return (
            <g
              key={peak.id}
              onClick={(event) => {
                event.stopPropagation();
                if (!referenceMode && !movedRef.current) onSelect(isSelected ? null : peak.id);
              }}
              className="peak-hit"
              role="button"
              tabIndex={-1}
              aria-label={`${peak.name}, ${Math.round(peak.ele)} metres`}
            >
              <circle cx={x} cy={y} r={15} fill="transparent" />
              <circle
                cx={x}
                cy={y}
                r={radius}
                fill={fill}
                fillOpacity={isHidden ? 1 : referenceMode ? 0.96 : isSelected || labelled ? 0.95 : 0.4}
                stroke={stroke}
                strokeWidth={isSelected || referenceMode ? 1.5 : 1}
                strokeDasharray={isHidden && !referenceMode ? '2 2' : undefined}
              />
            </g>
          );
        })}

        {labels.map((label) => {
          const leaderStroke = referenceMode
            ? '#ffc84a'
            : camera
              ? '#dbeafe'
              : label.selected
                ? '#8fa9e8'
                : '#b18cf0';
          const leaderOpacity = referenceMode ? 0.9 : camera ? 0.85 : label.selected ? 0.7 : 0.42;
          return (
            <g key={`leader-${label.peak.id}`} pointerEvents="none">
              {referenceMode || camera ? (
                <line
                  x1={label.markerX}
                  y1={label.markerY}
                  x2={label.leaderEnd[0]}
                  y2={label.leaderEnd[1]}
                  stroke="#05060d"
                  strokeOpacity={0.55}
                  strokeWidth={3}
                  strokeLinecap="round"
                />
              ) : null}
              <line
                x1={label.markerX}
                y1={label.markerY}
                x2={label.leaderEnd[0]}
                y2={label.leaderEnd[1]}
                stroke={leaderStroke}
                strokeOpacity={leaderOpacity}
                strokeWidth={1.1}
                strokeLinecap="round"
              />
              {referenceMode || camera ? (
                <rect
                  x={label.box.x0}
                  y={label.box.y0}
                  width={label.box.x1 - label.box.x0}
                  height={label.box.y1 - label.box.y0}
                  rx={4}
                  fill="#05060d"
                  fillOpacity={referenceMode ? 0.5 : 0.34}
                />
              ) : null}
            </g>
          );
        })}

        {labels.map((label) => (
          <text
            key={`label-${label.peak.id}`}
            x={label.cx}
            y={label.baseline}
            textAnchor="middle"
            fontSize={11}
            fontWeight={labelStyle.weight}
            fill={referenceMode ? labelStyle.fill : label.selected ? '#8fa9e8' : labelStyle.fill}
            stroke={labelStyle.stroke}
            strokeWidth={labelStyle.strokeWidth}
            paintOrder="stroke"
            pointerEvents="none"
          >
            {label.peak.name}
            <tspan
              fontSize={9.5}
              fontWeight={400}
              fill={referenceMode
                ? labelStyle.subFill
                : camera
                  ? labelStyle.subFill
                  : label.selected
                    ? '#b9c8f5'
                    : labelStyle.subFill}
            >
              {'  '}
              {Math.round(label.peak.ele).toLocaleString('en-US')} m
            </tspan>
          </text>
        ))}

        {showHeading && headingRel != null ? (
          (() => {
            const hx = projection.xFor(headingRel);
            return (
              <g pointerEvents="none">
                <line
                  x1={hx}
                  x2={hx}
                  y1={plotTop + 8}
                  y2={plotTop + 26}
                  stroke="#b18cf0"
                  strokeOpacity={0.6}
                  strokeWidth={1.5}
                />
                <path
                  d={`M ${hx - 5} ${plotTop + 2} L ${hx + 5} ${plotTop + 2} L ${hx} ${plotTop + 10} Z`}
                  fill="#b18cf0"
                  fillOpacity={0.9}
                />
              </g>
            );
          })()
        ) : null}

        {!referenceMode && !camera ? (
          <>
            {ticks.map((tick) => (
              <g key={`tick-${tick.bearing}`} pointerEvents="none">
                <line
                  x1={tick.x}
                  x2={tick.x}
                  y1={plotBottom + 12}
                  y2={plotBottom + (tick.cardinal ? 22 : 17)}
                  stroke="#3c3f66"
                  strokeWidth={1}
                />
                {tick.x > 14 && tick.x < w - 14 ? (
                  <text
                    x={tick.x}
                    y={plotBottom + 36}
                    textAnchor="middle"
                    fontSize={10}
                    fill={tick.cardinal ? '#c2c5e4' : '#777ca6'}
                  >
                    {Math.round(tick.bearing)}
                  </text>
                ) : null}
                {tick.cardinal && tick.x > 14 && tick.x < w - 14 ? (
                  <text
                    x={tick.x}
                    y={plotBottom + 54}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={700}
                    fill="#b18cf0"
                  >
                    {cardinal(tick.bearing)}
                  </text>
                ) : null}
              </g>
            ))}
          </>
        ) : null}
      </svg>

      {!referenceMode ? (
        <div className="panorama-top" data-style={aimStyle}>
          <div className="panorama-row">
            <div className="panorama-heading">
              <span className="deg">{Math.round(viewBearing)}°</span>
              <span className="card">{cardinal(viewBearing)}</span>
            </div>
            <div className="panorama-actions">
              <button className={`lock-btn ${follow ? 'on' : ''}`} onClick={() => onFollowChange(!follow)}>
                {follow ? 'Locked' : 'Free'}
              </button>
              {onCamera ? (
                <button className="cam-btn" onClick={onCamera} aria-label="Open the camera">
                  <svg
                    viewBox="0 0 24 24"
                    width="17"
                    height="17"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                  >
                    <path d="M3 8.5A2 2 0 0 1 5 6.5h2l1.3-2h7.4L17 6.5h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                    <circle cx="12" cy="12.8" r="3.4" />
                  </svg>
                </button>
              ) : null}
            </div>
          </div>
          {camera ? null : (
            <div className="aim-styles" role="group" aria-label="Aim style">
              {AIM_STYLES.map((style) => (
                <button
                  key={style.id}
                  className={`aim-style-btn ${aimStyle === style.id ? 'on' : ''}`}
                  aria-pressed={aimStyle === style.id}
                  title={style.hint}
                  onClick={() => onAimStyleChange(style.id)}
                >
                  {style.label}
                </button>
              ))}
            </div>
          )}
          <div className="panorama-meta">
            <span>{visible.length} peaks</span>
            {hiddenInView > 0 ? (
              <>
                <span className="dot">·</span>
                <button className={`hidden-toggle ${showHidden ? 'on' : ''}`} onClick={onToggleHidden}>
                  {hiddenInView.toLocaleString('en-US')} hidden
                </button>
              </>
            ) : null}
            <span className="dot">·</span>
            <span>{Math.round(eyeAlt).toLocaleString('en-US')} m</span>
            <span className="dot">·</span>
            <span>{radiusKm} km</span>
          </div>
        </div>
      ) : null}

      {isSpotter && focus ? (
        (() => {
          const isSelected = selectedId === focus.peak.id;
          const fx = projection.xFor(focus.rel);
          const fy = projection.yFor(focus.peak.angle);
          const onScreen = fx >= 0 && fx <= w && fy >= plotTop - 20 && fy <= plotBottom + 20;
          if (!onScreen) return null;
          return (
            <button
              className="spotter-card"
              onClick={() => onSelect(isSelected ? null : focus.peak.id)}
              aria-label={`Focus: ${focus.peak.name}`}
            >
              <span className="spotter-kicker">{isSelected ? 'Selected summit' : 'Nearest to aim'}</span>
              <span className="spotter-name">{focus.peak.name}</span>
              <span className="spotter-meta">
                {formatElevation(focus.peak.ele)} · {focus.peak.angle >= 0 ? '+' : ''}
                {focus.peak.angle.toFixed(1)}° above eye · {formatDistance(focus.peak.distance)} ·{' '}
                {Math.abs(focus.rel).toFixed(1)}° {focus.rel >= 0 ? 'right' : 'left'} of aim
              </span>
            </button>
          );
        })()
      ) : null}

      {!referenceMode ? (
        <div className="panorama-bottom">
          {selected ? (
            <div className="detail-card">
              <div className="detail-head">
                <span className="detail-name">{selected.name}</span>
                <button className="detail-close" onClick={() => onSelect(null)} aria-label="Close">
                  ×
                </button>
              </div>
              <div className="detail-grid">
                <div>
                  <span className="detail-label">Elevation</span>
                  <span className="detail-value">{formatElevation(selected.ele)}</span>
                </div>
                <div>
                  <span className="detail-label">Distance</span>
                  <span className="detail-value">{formatDistance(selected.distance)}</span>
                </div>
                <div>
                  <span className="detail-label">Bearing</span>
                  <span className="detail-value">
                    {Math.round(selected.bearing)}° {cardinal(selected.bearing)}
                  </span>
                </div>
                <div>
                  <span className="detail-label">Above eye</span>
                  <span className="detail-value">
                    {selected.angle >= 0 ? '+' : ''}
                    {selected.angle.toFixed(1)}°
                  </span>
                </div>
              </div>
              {onStandOn ? (
                <button className="detail-action" onClick={() => onStandOn(selected)}>
                  <svg
                    viewBox="0 0 24 24"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden
                  >
                    <path d="M12 21s6.5-6.2 6.5-10.5a6.5 6.5 0 1 0-13 0C5.5 14.8 12 21 12 21Z" />
                    <circle cx="12" cy="10.5" r="2.2" />
                  </svg>
                  View from here
                </button>
              ) : null}
            </div>
          ) : (
            <div className="hint">
              {peaks.length === 0
                ? 'No peaks in range — widen the radius in settings.'
                : 'Drag to look around · tap a peak for details'}
              {!altitudeKnown ? <span className="hint-warn">Altitude unknown — angles may be off</span> : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
