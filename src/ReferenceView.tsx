import { useEffect, useMemo, useState } from 'react';
import { isAimStyle, type AimStyle } from './aim';
import Panorama from './components/Panorama';
import { loadData, rankPeaks, type Peak } from './data';
import { normalize360 } from './geo';
import { useTerrain } from './hooks/useTerrain';

const params = new URLSearchParams(window.location.search);

interface Stand {
  name: string;
  lat: number;
  lon: number;
  alt: number;
}

function parseStand(raw: string | null): Stand | null {
  if (!raw) return null;
  const [latRaw, lonRaw, altRaw, ...nameParts] = raw.split(',');
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  const alt = Number(altRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    name: nameParts.join(',').trim() || `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
    lat,
    lon,
    alt: Number.isFinite(alt) ? alt : 0
  };
}

function numericParam(key: string, fallback: number): number {
  const raw = params.get(key);
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Dev-only photogrammetry overlay: the live skyline, markers and labels drawn
 * over a reference photograph with a known viewpoint, heading, field of view
 * and horizon row. Open with `?ref=<image-url>&stand=<lat>,<lon>,<alt>,<name>`
 * plus `heading`, `fov` and `horizon` (fraction of image height).
 */
export default function ReferenceView() {
  const refSrc = params.get('ref') ?? '';
  const stand = useMemo(() => parseStand(params.get('stand')), []);
  const heading = normalize360(numericParam('heading', 0));
  const fov = Math.max(8, Math.min(120, numericParam('fov', 50)));
  const horizonFraction = Math.max(0.05, Math.min(0.98, numericParam('horizon', 0.66)));
  const radiusKm = Math.max(10, Math.min(300, numericParam('radius', 120)));
  const styleParam = params.get('style');
  const aimStyle: AimStyle = isAimStyle(styleParam) ? styleParam : 'natural';

  const [peaks, setPeaks] = useState<Peak[]>([]);
  const [imageAspect, setImageAspect] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadData()
      .then((result) => {
        if (!cancelled) setPeaks(result.peaks);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const eye = useMemo(() => (stand ? { lat: stand.lat, lon: stand.lon } : null), [stand]);

  const firstRank = useMemo(
    () => (stand ? rankPeaks(peaks, { lat: stand.lat, lon: stand.lon }, stand.alt, radiusKm) : []),
    [peaks, stand, radiusKm]
  );

  const terrain = useTerrain({
    enabled: Boolean(stand && refSrc),
    eye,
    altitude: stand?.alt ?? null,
    radiusKm,
    peaks: firstRank,
    azimuthStep: Math.max(0.08, Math.min(0.5, numericParam('step', 0.15))),
    exactAltitude: true,
    resetKey: stand ? `ref:${stand.lat},${stand.lon},${stand.alt}` : 'ref'
  });

  const eyeAlt = terrain.eyeAltitude ?? stand?.alt ?? 0;
  const qAlt = Math.round(eyeAlt);
  const ranked = useMemo(
    () => (stand ? rankPeaks(peaks, { lat: stand.lat, lon: stand.lon }, qAlt, radiusKm) : []),
    [peaks, stand, qAlt, radiusKm]
  );

  const reference = useMemo(() => ({ horizonFraction, fov }), [horizonFraction, fov]);

  if (!stand || !refSrc) {
    return (
      <div className="reference-view" data-terrain-status="error">
        <div className="reference-status">Missing ?ref= or ?stand= parameters</div>
      </div>
    );
  }

  const aspect = imageAspect ?? 16 / 9;
  const stageStyle = {
    aspectRatio: `${aspect}`,
    width: `min(100vw, calc(100dvh * ${aspect}))`
  };

  const progress =
    terrain.progress && terrain.progress.total > 0
      ? `terrain ${Math.round((terrain.progress.done / terrain.progress.total) * 100)}%`
      : 'terrain';

  return (
    <div
      className={`reference-view ${terrain.status === 'ready' ? 'ready' : ''}`}
      data-terrain-status={terrain.status}
    >
      <div className="reference-stage" style={stageStyle}>
        <img
          className="reference-img"
          src={refSrc}
          alt=""
          draggable={false}
          onLoad={(event) => {
            const img = event.currentTarget;
            if (img.naturalWidth && img.naturalHeight) {
              setImageAspect(img.naturalWidth / img.naturalHeight);
            }
          }}
        />
        <Panorama
          peaks={ranked}
          viewBearing={heading}
          onViewBearing={() => undefined}
          follow={false}
          onFollowChange={() => undefined}
          heading={null}
          selectedId={null}
          onSelect={() => undefined}
          radiusKm={radiusKm}
          altitudeKnown
          eyeAlt={eyeAlt}
          horizon={terrain.horizon}
          hidden={terrain.hidden}
          showHidden
          aimStyle={aimStyle}
          onAimStyleChange={() => undefined}
          reference={reference}
        />
      </div>
      {terrain.status !== 'ready' ? (
        <div className="reference-status">
          {terrain.status === 'error'
            ? 'terrain failed'
            : terrain.status === 'unsupported'
              ? 'terrain unsupported'
              : progress}
        </div>
      ) : null}
    </div>
  );
}
