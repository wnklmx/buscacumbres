/**
 * Aim-view geometry and rendering logic.
 *
 * The original aim view scaled every direction independently: horizontal by a
 * fixed field of view and vertical by a window that was recomputed from the
 * peaks currently visible (and re-quantised every 20° of pan). That made the
 * silhouette morph while dragging and stretch its slopes by an arbitrary
 * factor, so it could not be compared with the real mountains in front of you.
 *
 * Here the projection is explicit and stable:
 *
 *  - `pins`    linear angles, vertical fit fixed per viewpoint, horizon pinned;
 *  - `natural` rectilinear "lens" with equal angular scale on both axes;
 *  - `spotter` linear angles with a centre reticle and a single focus summit.
 */
import { normalize180, normalize360, type PeakView } from './geo';
import type { HorizonProfile } from './worker/terrain.worker';

export type AimStyle = 'pins' | 'natural' | 'spotter';

export const AIM_STYLES: Array<{ id: AimStyle; label: string; hint: string }> = [
  {
    id: 'pins',
    label: 'Pins',
    hint: 'Readable silhouette, labels pinned to summits with leader lines'
  },
  {
    id: 'natural',
    label: 'Natural',
    hint: 'True-angle lens, layered ridges, sparse labels for prominent peaks'
  },
  {
    id: 'spotter',
    label: 'Spotter',
    hint: 'Clean contour with a centre aim line and one focused summit'
  }
];

export const isAimStyle = (value: unknown): value is AimStyle =>
  value === 'pins' || value === 'natural' || value === 'spotter';

export const AIM_FOV: Record<AimStyle, number> = {
  pins: 90,
  natural: 0, // computed by naturalFocal
  spotter: 80
};

export const AIM_HORIZON_FRACTION: Record<AimStyle, number> = {
  pins: 0.68,
  natural: 0.66,
  spotter: 0.63
};

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** Linear interpolation of a horizon angle series at an arbitrary bearing. */
export function horizonAngleAt(angles: Float32Array, step: number, bearing: number): number | null {
  const count = angles.length;
  if (!count) return null;
  const t = normalize360(bearing) / step;
  const i = Math.floor(t) % count;
  const j = (i + 1) % count;
  const f = t - Math.floor(t);
  const a = angles[i];
  const b = angles[j];
  if (a < -89 || b < -89) return a < -89 ? (b < -89 ? null : b) : a;
  return a + (b - a) * f;
}

/** The same interpolation for the distance of the ridge that made the horizon. */
export function horizonDistanceAt(distances: Float32Array, step: number, bearing: number): number | null {
  const count = distances.length;
  if (!count) return null;
  const t = normalize360(bearing) / step;
  const i = Math.floor(t) % count;
  const j = (i + 1) % count;
  const f = t - Math.floor(t);
  const a = distances[i];
  const b = distances[j];
  if (a <= 0 || b <= 0) return a > 0 ? a : b > 0 ? b : null;
  return a + (b - a) * f;
}

/**
 * Focal length for the Natural style, in pixels. A fixed 70° vertical field of
 * view is the starting point (like a phone main camera held upright), but the
 * horizontal field is never allowed to open beyond 100°, which would smear
 * anything at the edges of a wide window.
 */
export function naturalFocal(w: number, plotTop: number, plotBottom: number): number {
  const plotH = Math.max(1, plotBottom - plotTop);
  const fromVertical = plotH / (2 * Math.tan(35 * DEG));
  const fromHorizontal = w / 2 / Math.tan(50 * DEG);
  return Math.max(fromVertical, fromHorizontal);
}

/**
 * Top elevation angle that the vertically fitted styles (pins, spotter) must
 * fit. It is evaluated over the whole circle and all peaks around the eye, not
 * just the current view, so dragging never changes the vertical scale.
 */
export function sceneTopAngle(horizon: HorizonProfile | null, peaks: PeakView[]): number {
  let top = 0;
  if (horizon) {
    for (let i = 0; i < horizon.angles.length; i++) {
      const angle = horizon.angles[i];
      if (angle > top) top = angle;
    }
  }
  for (const peak of peaks) {
    if (peak.angle > top) top = peak.angle;
  }
  return Math.max(3.5, Math.min(40, top + 0.35));
}

export interface ProjectionInput {
  w: number;
  h: number;
  plotTop: number;
  plotBottom: number;
  xMode: 'linear' | 'perspective';
  yMode: 'linear' | 'perspective';
  fov: number;
  horizonY: number;
  focal?: number;
  /** Pixels per degree, required when yMode is linear. */
  vScale?: number;
}

export interface AimProjection {
  w: number;
  h: number;
  plotTop: number;
  plotBottom: number;
  fov: number;
  horizonY: number;
  xMode: 'linear' | 'perspective';
  yMode: 'linear' | 'perspective';
  focal: number;
  vScale: number;
  halfFov: number;
  centerPxPerDegree: number;
  topAngle: number;
  bottomAngle: number;
  xFor(relBearing: number): number;
  yFor(elevation: number): number;
  relFor(x: number): number;
  angleFor(y: number): number;
}

const safeTan = (degrees: number): number => {
  const value = Math.tan(degrees * DEG);
  if (!Number.isFinite(value)) return Math.sign(value || 1) * 1e6;
  return Math.max(-1e6, Math.min(1e6, value));
};

export function createProjection(input: ProjectionInput): AimProjection {
  const focal = input.focal ?? input.w / 2 / Math.tan((input.fov * DEG) / 2);
  const vScale = input.vScale ?? 1;

  const xFor =
    input.xMode === 'linear'
      ? (rel: number) => input.w / 2 + (rel / input.fov) * input.w
      : (rel: number) => input.w / 2 + focal * safeTan(rel);

  const relFor =
    input.xMode === 'linear'
      ? (x: number) => ((x - input.w / 2) / input.w) * input.fov
      : (x: number) => Math.atan((x - input.w / 2) / focal) * RAD;

  const yFor =
    input.yMode === 'linear'
      ? (angle: number) => input.horizonY - angle * vScale
      : (angle: number) => input.horizonY - focal * safeTan(angle);

  const angleFor =
    input.yMode === 'linear'
      ? (y: number) => (input.horizonY - y) / vScale
      : (y: number) => Math.atan((input.horizonY - y) / focal) * RAD;

  const halfFov = input.xMode === 'linear' ? input.fov / 2 : Math.atan(input.w / 2 / focal) * RAD;
  const centerPxPerDegree = input.xMode === 'linear' ? input.w / input.fov : focal * DEG;

  return {
    w: input.w,
    h: input.h,
    plotTop: input.plotTop,
    plotBottom: input.plotBottom,
    fov: input.fov,
    horizonY: input.horizonY,
    xMode: input.xMode,
    yMode: input.yMode,
    focal,
    vScale,
    halfFov,
    centerPxPerDegree,
    topAngle: angleFor(input.plotTop),
    bottomAngle: angleFor(input.plotBottom),
    xFor,
    yFor,
    relFor,
    angleFor
  };
}

/** How far a summit visually rises above the terrain around it, in degrees. */
export function visualProminence(peak: PeakView, horizon: HorizonProfile | null): number {
  if (!horizon) return Math.max(0, Math.min(5, peak.angle));
  const step = horizon.step || 360 / horizon.angles.length;
  const samples: number[] = [];
  for (let offset = -1.5; offset <= 1.5001; offset += 0.25) {
    const angle = horizonAngleAt(horizon.angles, step, peak.bearing + offset);
    if (angle != null) samples.push(angle);
  }
  if (!samples.length) return Math.max(0, Math.min(5, peak.angle));
  samples.sort((a, b) => a - b);
  const base = samples[Math.floor(samples.length * 0.2)];
  return Math.max(0, peak.angle - base);
}

export interface RidgePeak {
  peak: PeakView;
  rel: number;
}

export interface RidgeTrace {
  points: Array<[number, number]>;
  distances: number[];
  line: string;
  area: string;
}

export interface TraceRidgeOptions {
  projection: AimProjection;
  horizon: HorizonProfile;
  viewBearing: number;
  /** Only peaks that should contribute to the silhouette (not hidden ones). */
  peaks: RidgePeak[];
  bandIndex: number;
  /** Only fold in peaks closer than this distance (metres). */
  cut: number;
  bottomY: number;
  columns?: number;
  /** Angular width (degrees of bearing) of the synthetic summit taper. */
  foldHalfWidth?: number;
  /** Degrees the summit taper drops per degree of bearing. */
  foldSlope?: number;
}

/**
 * Sample one ridge across the current view in screen columns. Gaps are filled
 * with the nearest known value so the silhouette stays a closed shape, and
 * peaks in the band are folded in so a DEM cell never leaves a summit below
 * its own marker.
 */
export function traceRidge(options: TraceRidgeOptions): RidgeTrace | null {
  const { projection, horizon, viewBearing, peaks, bandIndex, cut, bottomY } = options;
  const { w, h } = projection;
  const columns = options.columns ?? Math.max(100, Math.ceil(w / 2));
  const series = horizon.bands && horizon.bands.length ? horizon.bands : [horizon.angles];
  const angles = series[Math.min(bandIndex, series.length - 1)];
  const step = horizon.step || 360 / angles.length;

  const values: Array<number | null> = new Array(columns + 1);
  const distances: number[] = new Array(columns + 1).fill(0);

  for (let i = 0; i <= columns; i++) {
    const x = (i / columns) * w;
    const bearing = viewBearing + projection.relFor(x);
    values[i] = horizonAngleAt(angles, step, bearing);
    distances[i] = horizonDistanceAt(horizon.distances, step, bearing) ?? 0;
  }

  const foldHalfWidth = options.foldHalfWidth ?? 0.9;
  const foldSlope = options.foldSlope ?? 1.15;

  for (const { peak, rel } of peaks) {
    if (peak.distance > cut) continue;
    const px = projection.xFor(rel);
    const center = Math.round((px / w) * columns);
    // The DEM tile grid smooths narrow summits down (the Matterhorn loses well
    // over 100 m in Terrarium), so a peak's surveyed height is folded in as a
    // sharp taper around its own bearing instead of a flat-topped plateau.
    const pxPerDegree =
      projection.xMode === 'linear'
        ? w / projection.fov
        : (projection.focal * DEG) / Math.max(0.25, Math.cos(rel * DEG) ** 2);
    const columnsPerDegree = pxPerDegree * (columns / w);
    const half = Math.max(1, Math.ceil(foldHalfWidth * columnsPerDegree));
    const from = Math.max(0, center - half);
    const to = Math.min(columns, center + half);
    for (let i = from; i <= to; i++) {
      const x = (i / columns) * w;
      const dAngle = Math.abs(projection.relFor(x) - rel);
      if (dAngle > foldHalfWidth) continue;
      const target = peak.angle - foldSlope * dAngle;
      const current = values[i];
      if (current == null || target > current) {
        values[i] = target;
        distances[i] = peak.distance;
      }
    }
  }

  const firstValue = values.find((value) => value != null);
  if (firstValue == null) return null;

  let carry = firstValue;
  let carryDistance = 0;
  const points: Array<[number, number]> = [];
  const pointDistances: number[] = [];
  const minY = -h;
  const maxY = h * 2;

  for (let i = 0; i <= columns; i++) {
    const value = values[i];
    if (value != null) {
      carry = value;
      carryDistance = distances[i] || carryDistance;
    }
    const y = Math.max(minY, Math.min(maxY, projection.yFor(carry)));
    points.push([(i / columns) * w, y]);
    pointDistances.push(carryDistance);
  }

  // A layer entirely below the bottom edge adds nothing but artefacts.
  let topmost = Infinity;
  for (const [, y] of points) if (y < topmost) topmost = y;
  if (topmost >= bottomY + 1) return null;

  const line = `M ${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L ')}`;
  const area = `${line} L ${w.toFixed(1)} ${bottomY.toFixed(1)} L 0 ${bottomY.toFixed(1)} Z`;
  return { points, distances: pointDistances, line, area };
}

export interface BearingTick {
  x: number;
  bearing: number;
  cardinal: boolean;
}

/** Bearing ticks at a spacing that stays readable at the current scale. */
export function bearingTicks(projection: AimProjection, viewBearing: number): BearingTick[] {
  const pxPerDegree =
    projection.xMode === 'linear' ? projection.w / projection.fov : projection.focal * DEG;
  let step = 45;
  for (const candidate of [10, 15, 30, 45]) {
    if (candidate * pxPerDegree >= 36) {
      step = candidate;
      break;
    }
  }
  const half = projection.halfFov;
  const start = Math.ceil((viewBearing - half) / step) * step;
  const end = viewBearing + half;
  const ticks: BearingTick[] = [];
  for (let bearing = start; bearing <= end + 1e-6; bearing += step) {
    const rel = normalize180(bearing - viewBearing);
    if (Math.abs(rel) > half + 0.05) continue;
    ticks.push({
      x: projection.xFor(rel),
      bearing: normalize360(bearing),
      cardinal: Math.round(normalize360(bearing)) % 90 === 0
    });
  }
  return ticks;
}

export interface ElevationLine {
  angle: number;
  y: number;
}

/** Horizontal elevation lines at a readable spacing. */
export function elevationLines(projection: AimProjection, minSpacingPx = 30): ElevationLine[] {
  const pxPerDegree =
    projection.yMode === 'linear' ? projection.vScale : projection.focal * DEG;
  let step = 45;
  for (const candidate of [1, 2, 5, 10, 15, 20, 30, 45]) {
    if (candidate * pxPerDegree >= minSpacingPx) {
      step = candidate;
      break;
    }
  }
  const lines: ElevationLine[] = [];
  const start = Math.ceil(projection.bottomAngle / step) * step;
  for (let angle = start; angle <= projection.topAngle + 1e-6; angle += step) {
    if (Math.abs(angle) < 1e-6) continue;
    const y = projection.yFor(angle);
    if (y < projection.plotTop + 2 || y > projection.plotBottom - 2) continue;
    lines.push({ angle, y });
  }
  return lines;
}

/** Estimated rendered width (px) of a "Name  4,478 m" label. */
export function labelWidth(peak: PeakView): number {
  const ele = `${Math.round(peak.ele).toLocaleString('en-US')} m`;
  return Math.min(240, Math.max(46, peak.name.length * 6.4 + ele.length * 5.4 + 24));
}
