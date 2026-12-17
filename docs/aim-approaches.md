# Aim view approaches: field study

The Aim view is meant to answer one question outdoors: **which of those peaks is which?**
This note records why the old view was hard to match to the real mountains, describes the
three switchable styles that replaced it, explains how they were checked against reference
photographs, and assesses what each style is good for.

## Why the old Aim view was hard to match

The old panorama drew every peak at its true bearing and elevation angle, but the picture as
a whole did not behave like a window onto the mountains:

- **The vertical scale moved with the view.** `vertical` fitted a top and bottom angle to
  the skyline and visible peaks inside a 120°-wide window centred on the view bearing, and
  re-quantised that centre every 20° of pan. Slopes changed steepness and the horizon row
  moved in jumps while dragging, so a summit could not be lined up with a photo or the real
  ridge.
- **The skyline changed shape for unrelated reasons.** Only `visible` peaks (excluding
  hidden ones) took part in the vertical fit, so tapping the hidden count or selecting a
  peak could rescale the whole silhouette.
- **Labels were ranked by angle alone.** Tall peaks dominated the 14 labels, six bearing
  sectors were capped at three labels each, and labels were placed on short lanes with no
  leader line to the summit. On a crowded ridge the text floated away from its peak.
- **The four distance bands were computed but unused in the normal panorama.** They were
  only drawn as outlines over the camera; the normal aim view used one outer silhouette,
  losing the depth cue that separates a dark near ridge from a pale far massif.
- **The camera overlay used the same linear vertical fit.** With a real camera the horizontal
  axis follows the lens (`tan` mapping) while the overlay used a linear bearing axis, so
  peaks near the edge of the frame drifted from the video.
- **Stems pointed at the horizon, not at the label.** A selected or labelled peak got a
  vertical line down to the horizon row, which crossed other ridges and did not say which
  label belonged to which summit.

## Shared geometry changes

The rewrite splits projection into an explicit `AimProjection` (`src/aim.ts`):

- `linear` x: `x = w/2 + (rel / fov) * w`.
- `perspective` x: `x = w/2 + focal * tan(rel)`.
- `linear` y: `y = horizonY - angle * vScale`, where `vScale` is fixed per viewpoint.
- `perspective` y: `y = horizonY - focal * tan(angle)`.

`sceneTopAngle` takes the highest terrain or peak angle over the **whole circle**, not just
the current view, so fixed-scale styles keep the same vertical scale while dragging.
Hidden peaks are never folded into the skyline (even when selected), and are only labelled
when explicitly selected. Peaks that the DEM makes narrower than its ground sample distance
are folded in with a sharp tapered summit (half-width 0.9°, slope 1.15°/deg) instead of a
flat plateau, so a summit never sits below its own marker.

Labels now have pinned lanes above the marker (`14, 29, 44, 59, 74, 91` px) and a few
below (`20, 35, 50` px), each with a leader line to the marker and a pill in reference and
camera modes. The camera overlay uses perspective x, linear y fitted to `sceneTopAngle`, a
0.63 horizon fraction and the camera FOV.

## The three approaches

Switch with the **Pins / Natural / Spotter** control in the Aim header; **Natural** is the
default. The choice is stored in `localStorage` under `buscacumbres.settings.v1` as
`aimStyle`, so it survives a reload while walking. `?aim=pins|natural|spotter` overrides it
from the URL for a quick comparison.

| | Pins | Natural | Spotter |
|---|---|---|---|
| Geometry | linear x, linear y | rectilinear lens (`tan` both axes) | linear x, linear y |
| Horizontal field | 90° | fixed 70° vertical FOV, horizontal capped at 100° (≈61° on a 390 px phone, 100° on a 1280 px desktop) | 80° |
| Horizon row | 68% of the plot | 66% of the plot | 63% of the plot |
| Skyline | one silhouette + distance haze along the ridge | four cumulative distance layers (5, 15, 40, 120 km), far light to near dark | one clean contour |
| Labels | angle-ranked, max 14, 3 per 6 bearing sector, leader lanes | prominence-ranked, `clamp(round(w/82), 6, 12)`, leader lanes | none; centre reticle and one focus card |
| Best for | reading the shape and names; close to 1:1 on a desktop window | matching the real view, especially on a phone; depth and haze | finding which summit is under the crosshair |

### Pins

A deliberately diagrammatic version. The x axis is linear, the vertical scale is fitted to
`sceneTopAngle` and fixed for the viewpoint, and the horizon sits at 68% of the plot. The
terrain is one filled silhouette; its ridge line is split into distance buckets and mixed
from dark blue near to pale blue far. Labels keep the old sector budget (three per sixth of
the view) so the picture stays readable, but gain leader lines and more lanes.

The fit is stable while dragging, but it is not an equal-angle view. Its vertical scale is
`plot height above the horizon / sceneTopAngle`; at a high viewpoint whose surrounding
peaks are modest, `sceneTopAngle` is small and the short vertical span is spread over many
pixels. At Gornergrat (`sceneTopAngle ≈ 11.4°`) a 1280×722 desktop plot gives about
31 px/° vertically against 14.2 px/° horizontally (≈2.2× vertical stretch); a 390×666 phone
plot gives about 27.7 px/° against 4.3 px/° (≈6.4×). At a viewpoint surrounded by tall peaks
the same formula can be close to 1:1 or even compress the terrain.

### Natural

The "lens" approach. A focal length is chosen so the vertical field is 70° (like a phone
main camera held upright) unless that would open the horizontal field past 100°, in which
case the horizontal limit wins. Both axes use the same rectilinear projection, so the
angular scale is equal at the centre and slopes near the edges stretch the way they do in a
wide photo. The outer ridge is drawn from the 120 km band, then progressively nearer bands
(40, 15, 5 km) paint over it; each layer is a slightly different blue, so a distant pale
range stays visible above a dark nearby slope. Labels are chosen by **visual prominence**
above the local horizon, with a small bonus for being near the centre and for high
elevation. On narrow screens this drops to about six labels, which keeps the view uncluttered.

### Spotter

A pointing tool rather than a map. It uses an 80° linear view, a 63% horizon and a single
unfilled contour. A dotted centre reticle and small crosshair mark the aim bearing. The
nearest visible, non-hidden peak to the centre within the view gets a ring and one focus
card showing name, elevation, angle above eye, distance and offset from aim. Tapping the
card selects that peak (and locks the card to the selection); with no selection the card
follows the peak closest to the aim, as a literal "what am I pointing at" readout. There
are no labels in the panorama. On Gornergrat at 262.2° this picks Colle del Breuil 0.4° to
the left of aim; turning to 265.5° puts Matterhorn 0.1° from aim in the card.

## Field study

1. Open the Aim tab at a known viewpoint, for example
   `/?demo=gornergrat&heading=262.2` or `/?demo=chamonix&heading=145`, or use
   `?stand=<lat>,<lon>,<alt>,<name>`.
2. Pick a real summit with your eyes, note its direction, then drag the view until that
   summit is under the centre. Compare its outline against the style:
   - **Natural** should have the same left/right and up/down proportions as the camera
     view. If the real skyline is flatter than the screen, remember that the screen may be
     showing a wider field than your eye or phone lens.
   - **Pins** is easiest to read on a wide screen; on a phone, expect the mountains to look
     steeper than reality.
   - **Spotter** is for naming one summit: centre it, read the card, then tap the card to
     keep that summit selected while moving the view.
3. Switch styles without leaving the view. The selected style is saved in settings; add
   `?aim=...` to a URL when you want to force a style for a test.
4. Use the camera button to compare the same projection over the live camera; match the
   camera FOV control to the phone lens before judging alignment.

## Reference photographs and overlays

To judge the DEM and projection against real photographs, two reference views with known
positions were used. Each photograph was opened with the dev-only overlay
`src/ReferenceView.tsx`: `?ref=<image>&stand=lat,lon,alt,name&heading=...&fov=...&horizon=...`.
The overlay runs the same terrain worker with `exactAltitude: true` (use the supplied
viewpoint height instead of snapping to DEM ground), `showHidden: true`, and a finer
0.15° azimuth step. The ridge is drawn in amber with a dark casing, markers in amber and
labels in dark pills; the normal HUD is hidden so the photo remains visible.

The horizon row, heading and horizontal field of view for each photo were solved by hand
until the overlay ridge and summit markers sat on the photographed skyline. The numbers
below are those fitted values:

| Reference | Viewpoint | Heading | Horizontal FOV | Horizon row | Image |
|---|---|---|---|---|---|
| Gornergrat → Matterhorn | 45.9834, 7.7847, 3089 m | 262.2° | 23.6° | 0.7125 | 1280×960 |
| La Flégère → Mont Blanc | 45.960451, 6.883653, 1873 m | 195.5° | 50.2° | 0.4056 | 1280×853 |

Overlay examples (the amber ridge includes the tapered summit fold described below):

- **Gornergrat — Matterhorn**: ![Gornergrat reference overlay](reference/gornergrat-overlay-natural.png)
  The amber tent follows the Matterhorn pyramid to the summit marker, and the left-hand
  peaks and Zmutgrat/Tête Blanche ridge sit on their photographed skyline. The fold creates
  a small shoulder at Pic Tyndall and around neighbouring sharp teeth; that is the
  synthetic taper meeting the smoothed DEM, not a separate summit.
- **La Flégère — Mont Blanc**: ![La Flégère reference overlay](reference/flegere-overlay-natural.png)
  The main Mont Blanc / Maudit / Aiguille du Midi massif and the Bossons ridge line up
  well. At the far right the amber line rises steeply over the near grassy slope: the
  photograph shows the slope and trees in front of the camera, whereas the DEM treats
  that near ground as high horizon. That is a known limitation of a coarse DEM at a
  viewpoint sitting on a ski slope, not a projection error for the distant peaks.

The reference overlays are `docs/reference/*-overlay-natural.png`; the unmodified source
photos are `docs/reference/gornergrat.jpg` and `docs/reference/flegere.jpg`.

To reproduce them with `npm run dev`, open:

```text
/?ref=/docs/reference/gornergrat.jpg&stand=45.9834,7.7847,3089,Gornergrat&heading=262.2&fov=23.6&horizon=0.7125
/?ref=/docs/reference/flegere.jpg&stand=45.960451,6.883653,1873,La%20Flegere&heading=195.5&fov=50.2&horizon=0.4056
```

`step` (default 0.15°), `radius` (km) and `style` (`pins|natural|spotter`) are optional.
The overlay is a development view; in a production build serve the image at a URL the site
can reach, or use the dev server.

### DEM changes made for the study

- `traceRidge` now emits SVG paths beginning with `M`; the old reference and camera paths
  were missing the leading command and were invalid.
- Peak folding uses a sharp tapered summit (`foldHalfWidth = 0.9°`, `foldSlope = 1.15°/deg`)
  instead of a ±1° flat plateau. Terrarium tiles smooth narrow summits: the Matterhorn reads
  only about 4328–4355 m in z12/z11 tiles, roughly 130–150 m low, which moved the raw horizon
  peak about 0.7° east and 0.8° low. The taper restores the summit height without building
  a flat-topped block.
- The DEM bands now keep z12 out to 16 km (band 2500–16000 m, 40 m steps) and use z11 from
  16 to 30 km; at 10 km a z11 pixel is ~53 m and a 110 m ray step can miss a narrow summit
  like the Matterhorn completely.
- The terrain worker computes ground elevation and eye altitude after the first (nearest)
  band loads, so the first profile already has the right ground height for non-reference
  viewpoints, and supports `exactAltitude` for reference overlays.
- The natural distance cuts were tuned to 5, 15, 40 and 120 km. A 3 km cut produced a
  spurious near-band spike at Gornergrat; 6/18/50 km let the near dark layer swallow the
  mid-distance layering. 5/15/40 km keeps a clean silhouette and distinct layers.

## Self-assessment

- **Natural is the best default for matching the real view** (and is the default style). It
  is the only style whose angular scale is equal on both axes at the centre on any screen
  shape, so a summit's height above the horizon and its spacing from its neighbours can be
  compared directly with a photo. The layered bands give the depth cue the old single silhouette lacked, and
  prominence-ranked labels keep the few names that matter. Its cost is a narrower view on
  portrait screens (about 61°), so you see fewer peaks at once than in Pins, and a wide
  rectilinear frame stretches shapes near the edges the way a wide-angle photo does.
- **Pins is the best labelled diagram.** Sector caps and leader lines make it easy to scan
  many names, and the haze along the ridge hints at distance. Its vertical stretch varies
  with the viewpoint's `sceneTopAngle` and screen shape (≈2.2× at Gornergrat on desktop,
  ≈6.4× on a portrait phone), so it is for reading names and relative order, not slope
  angles. A future refinement could cap the vertical stretch or narrow the horizontal
  field on narrow screens.
- **Spotter is best for identifying a single summit.** The clean contour, centre reticle
  and focus card remove label clutter and make "what is under the crosshair?" a one-glance
  answer; selecting the card keeps the focus while panning. It deliberately gives up
  surrounding context and inherits the same viewpoint-dependent vertical stretch as Pins,
  so the contour is a targeting aid rather than a slope reference. At Gornergrat it also
  illustrates the literal nearest-to-aim rule: at 262.2° the nearest peak is a small
  foreground summit (Colle del Breuil) rather than the Matterhorn, while at 265.5° the
  Matterhorn becomes the focus.
- **Reference overlay caveats.** The two overlays validate the projection and the main
  massifs, but they also show the limits: near-ground vegetation and ski slopes are not in
  the DEM, and narrow summits depend on the synthetic taper because Terrarium smoothing
  underreads them. The overlay viewer is a development tool (`?ref=`), not part of the
  normal field UI.

## Photo credits and licences

- `docs/reference/gornergrat.jpg` — “View of The Matterhorn from Gornergrat Railway.jpg” by
  **Alarris2**, 2022-03-14, via Wikimedia Commons, licensed **CC BY 4.0**
  (https://creativecommons.org/licenses/by/4.0/). Source:
  https://commons.wikimedia.org/wiki/File:View_of_The_Matterhorn_from_Gornergrat_Railway.jpg
  The overlay derivative `gornergrat-overlay-natural.png` is provided under the same
  CC BY 4.0 licence with credit to the photographer.
- `docs/reference/flegere.jpg` — “Chamonix valley from la Flégère,2010 07.JPG” by
  **Ximonic (Simo Räsänen)**, 2010-07-31, via Wikimedia Commons, licensed **CC BY-SA 3.0**
  (https://creativecommons.org/licenses/by-sa/3.0/). Source:
  https://commons.wikimedia.org/wiki/File:Chamonix_valley_from_la_Fl%C3%A9g%C3%A8re,2010_07.JPG
  The overlay derivative `flegere-overlay-natural.png` is provided under the same
  CC BY-SA 3.0 licence with credit to the photographer.
