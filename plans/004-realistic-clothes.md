# 004 — Realistic clothes in 3D Mannequin Studio — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

- **Written against:** commit `1d779a4` + the uncommitted work of plans 002 and 003, repo `D:\Workshop2\FitSync_Merged`
- **Area:** `src/modules/avatar/GarmentMesh.tsx`, `garmentMaterials.ts`, new `src/modules/avatar/fabric.ts`,
  `garmentSurface.ts`, `useGarmentMaterial.ts`, `scripts/buildMannequinGlb.mjs` (joint export), new
  `scripts/blender/bake_fabric.py`, new `public/textures/fabric/`, `public/models/*.glb` (rebuilt), `tests/avatar/`
- **Status:** DONE (not committed)

**Goal:** Make the 3D clothes look like real fabric (weave, sheen, soft folds, finished hems) to match the realistic mannequin and room, without changing their shapes, colours, patterns or fit.

**Architecture:** The 19 garment shapes in the mannequin GLB stay. Each garment gets a `MeshPhysicalMaterial` with a tileable weave normal map chosen by its fabric (painted in Blender), fabric sheen, and a small shader addition that adds a tileable fold texture near the knees, elbows and waist and a turned-hem ridge near every open edge. Joint positions are written into the GLB by the build script; hem distance is computed once per garment shape in the app.

**Tech Stack:** React 19, @react-three/fiber 9, drei 10, three 0.186 (`onBeforeCompile`), Blender 5.3.1 (`D:/Blender/blender.exe -b --factory-startup -P …`), Node build script, `node --test` with `tests/register.mjs`.

**Spec:** the "Design" section below (agreed with the user in chat on 2026-12-12).

## Design (agreed 2026-12-12)

| Part | Decision |
|---|---|
| Fabric | Small tileable textures painted in Blender for each fabric kind; each item uses the one for its fabric. |
| Folds | Soft wrinkle detail at elbows, waist, knees and hems, painted into textures, **no new garment shapes**. |
| Sheen | Cotton and wool a soft sheen, silk a glossier one (physical material, like the skin). |
| Seams and hems | A finished, slightly darker turned edge at hems, cuffs, necklines and waistbands. |
| Specks | Find and fix the dark specks near the T-shirt hem. |
| Unchanged | Every catalog colour and pattern, the five size morphs, fit preference, the try-on capture. |

**Findings that shape the build (checked 2026-12-12):**
- All 19 garment meshes have UVs. Tops, bottoms, dresses and outerwear use front/back planar UVs where
  **1 UV unit = 0.62 m** (`u = 0.5 ± x / 0.62`, `v = (maxY − y) / 0.62`); skirts use a cylinder (`v` per 0.65 m).
  Front and back overlap in UV space, so per-garment baked maps are impossible; tileable maps are fine.
- Garments are single-layer shells drawn `DoubleSide` with `polygonOffset` (`GarmentMaterial` in `GarmentMesh.tsx`),
  inside a group scaled `[1, heightScale, 1]`, with the same five morphs as the body.
- `resolveGarmentMaterial` (`garmentMaterials.ts`) gives colour, roughness, metalness and an optional
  procedural pattern `CanvasTexture` (repeat 4 × 3). It stays the source of colour and pattern.
- The game-engine rig weights name the joints `upperarm_{l,r}`/`lowerarm_{l,r}` (elbows) and
  `thigh_{l,r}`/`calf_{l,r}` (knees) — the same weights `bake_skin.py` uses.

## Global Constraints

- Fabric textures live in `public/textures/fabric/`, WEBP, each ≤ 150 KB, all together ≤ 1 MB, seamless.
- Garment shapes, morph names and order are unchanged: `node scripts/checkMannequinGlb.mjs <old> <new>` must print OK for both genders.
- Colours and patterns come from `resolveGarmentMaterial` exactly as today; the fabric look only adds surface detail.
- The mannequin's lighting and the room (plans 002/003) are not touched.
- Performance with an outfit on (top + bottom), measured like plan 003 (forced render + `gl.finish`, median of 40): draw calls unchanged; render time ≤ before × 1.25.
- Nothing is committed unless the user asks. LF line endings.

## Review Focus

1. **Patterned items** (striped, floral, checkered, polka dot): the weave and folds must sit on top of the pattern without hiding it. (Check in Task 6 with one item of each pattern.)
2. **Extreme measurements** (all morphs at their limits, fit "loose" and "slim"): fold and hem detail must stay on the garment and not swim; joints move a little with the morphs. (Check in Task 6.)
3. **Unknown or empty fabric** (`fabric` null, or a value like "rayon"): falls back to a sensible weave. Pinned by `fabricKind` tests in Task 2.
4. **Skirts** (cylindrical UVs, own scale): the weave must not look stretched. Pinned by `weaveRepeat` tests in Task 2.
5. **Try-on capture:** clothes in the captured image look like the on-screen ones; no shader errors when the capture renders at a higher pixel ratio. (Check in Task 6.)

---

### Task 1: Find and fix the dark specks near the T-shirt hem

**Files:**
- Modify: whichever the diagnosis points to (expected `GarmentMesh.tsx` and/or `Avatar3D.tsx` shadow settings)

**Interfaces:** none.

- [ ] **Step 1: Reproduce.** Dev server ("fitsync-merged"), `/visualizer`, female, outfit = a short-sleeve top + trousers (the user's current outfit works), Side view. Zoom on the hem; note where the specks are. With the same outfit, Front view, record the speed baseline (draw calls and median render time, measured as in plan 003) in the ledger.
- [ ] **Step 2: Diagnose (superpowers:systematic-debugging), one switch at a time, re-rendering after each:**
  - body `visible = false` → specks gone means the **body pokes through** the shirt;
  - garment `receiveShadow = false` → specks gone means **shadow acne** on the garment;
  - garment material `polygonOffset = false` → change means a **depth-offset** problem.
  Write the cause into the ledger.
- [ ] **Step 3: Fix the cause, not the symptom.** Body poking through → raise that garment's offset from the body (the fit-ease morph bonus `fitMassBonus` in `GarmentMesh.tsx` or the build script's garment inflation for that mesh; pick the smallest change that removes it at all five morphs' extremes). Shadow acne → raise the key light's `shadow-normalBias` until gone, keeping the hand-on-thigh shadow from plan 003 no softer. Depth offset → adjust `offsetFactor` for that garment.
- [ ] **Step 4: Check.** Specks gone in Side, Front and Back views for female and male, and with all morphs at +1.45 and at −0.85 (set `morphTargetInfluences` from the console). `npx tsc -b`, `npx eslint src tests`, `npm test` clean.

### Task 2: Fabric kinds and fabric textures

**Files:**
- Create: `src/modules/avatar/fabric.ts`
- Create: `scripts/blender/bake_fabric.py`
- Create: `public/textures/fabric/*.webp` (output)
- Test: `tests/avatar/fabric.test.ts`

**Interfaces:**
- Produces (in `fabric.ts`, no React/drei imports so node tests can load it):
  ```ts
  export type FabricKind = 'jersey' | 'twill' | 'denim' | 'knit' | 'linen' | 'silk' | 'leather'
  export const FABRIC_TEXTURES: Record<FabricKind, string> & { folds: string }   // '/textures/fabric/<kind>_normal.webp', folds: '/textures/fabric/folds_normal.webp'
  export const FABRIC_TILE_METRES: Record<FabricKind, number> = { jersey: 0.03, twill: 0.025, denim: 0.02, knit: 0.06, linen: 0.03, silk: 0.02, leather: 0.08 }
  export const FOLDS_TILE_METRES = 0.25
  export const GARMENT_UV_METRES = 0.62          // planar garments
  export const SKIRT_UV_METRES = 0.65            // cylindrical skirts (v only; u spans the circumference)
  export function fabricKind(fabric: string | null | undefined, category: string): FabricKind
  export function weaveRepeat(kind: FabricKind, meshName: string): [number, number]
  export interface FabricLook { normalScale: number; roughness: number; sheen: number; sheenRoughness: number; clearcoat: number }
  export function fabricLook(kind: FabricKind): FabricLook
  ```

- [ ] **Step 1: Write the failing tests** `tests/avatar/fabric.test.ts`:
  - `fabric names map to weaves` — `fabricKind('denim','bottom') === 'denim'`, `fabricKind('Wool','outerwear') === 'knit'`, `fabricKind('knit','top') === 'knit'`, `fabricKind('satin','dress') === 'silk'`, `fabricKind('chiffon','top') === 'silk'`, `fabricKind('linen','top') === 'linen'`, `fabricKind('leather','outerwear') === 'leather'`.
  - `cotton depends on the garment` — `fabricKind('cotton','top') === 'jersey'`, `fabricKind('cotton','bottom') === 'twill'`, `fabricKind('cotton','outerwear') === 'twill'`, `fabricKind('cotton','dress') === 'jersey'`.
  - `unknown or missing fabric falls back` — `fabricKind(null,'top') === 'jersey'`, `fabricKind('rayon','bottom') === 'twill'`, `fabricKind('','dress') === 'jersey'`.
  - `shoes and belts default to leather` — `fabricKind(null,'shoes') === 'leather'`, `fabricKind(null,'accessory') === 'leather'`, but `fabricKind('canvas','shoes') === 'twill'`.
  - `weave repeat matches the garment's UV scale` — `weaveRepeat('jersey','GarmentTopTshirt')` equals `[0.62/0.03, 0.62/0.03]` (±1e-9); for `'GarmentSkirtMidi'` the v repeat is `0.65/0.03` and the u repeat is `0.85/0.03` (a skirt's u spans about 0.85 m of circumference).
  - `silk is glossier than cotton` — `fabricLook('silk').roughness < fabricLook('jersey').roughness` and `fabricLook('silk').sheen > fabricLook('jersey').sheen`; `fabricLook('leather').sheen === 0` and `fabricLook('leather').clearcoat > 0`.
  - `every fabric texture exists and is small` — each path in `FABRIC_TEXTURES` exists under `public/`, each ≤ 150 000 bytes, total ≤ 1 000 000.

- [ ] **Step 2: Run to see them fail.** `npm test` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement `fabric.ts`.** Values for `fabricLook` (roughness / sheen / sheenRoughness / normalScale / clearcoat):
  jersey 0.8 / 0.35 / 0.6 / 0.5 / 0 · twill 0.75 / 0.25 / 0.6 / 0.6 / 0 · denim 0.85 / 0.2 / 0.7 / 0.8 / 0 ·
  knit 0.9 / 0.5 / 0.7 / 0.9 / 0 · linen 0.82 / 0.2 / 0.6 / 0.6 / 0 · silk 0.38 / 0.8 / 0.3 / 0.15 / 0 ·
  leather 0.45 / 0 / 0.5 / 0.4 / 0.3. Fabric matching is case-insensitive and by substring, like `getFabricSurfaceProps`.

- [ ] **Step 4: Write `scripts/blender/bake_fabric.py`** (same structure as `bake_room.py`: numpy FFT-periodic noise, normals from height, `--out public/textures/fabric`). 512² each unless noted:
  - jersey: knit loops — rows of small V shapes (8 per tile across, 10 down).
  - twill: 2/1 diagonal ribs (one rib every 8 px, 45°).
  - denim: 3/1 steeper diagonal twill plus faint slub noise.
  - knit: chunky rib — vertical cables 4 per tile with V stitches.
  - linen: plain weave with irregular slubs (thicker random threads).
  - silk: very fine plain weave, low amplitude.
  - leather: pebble grain (Voronoi-like cells from periodic noise thresholds).
  - folds 1024²: soft compression folds — horizontal wavy ridges (wavelength 3–5 cm at the 0.25 m tile), varying amplitude, some ridges merging, no hard lines.
- [ ] **Step 5: Paint.** Run: `D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_fabric.py -- --out public/textures/fabric` — Expected: 8 "wrote …" lines. Check a 2×2 tiled contact sheet: no seams.
- [ ] **Step 6: Run the tests.** `npm test` — Expected: PASS.

### Task 3: Joint positions in the GLB

**Files:**
- Modify: `scripts/buildMannequinGlb.mjs`
- Modify: `public/models/fashion-mannequin.glb`, `public/models/fashion-mannequin-male.glb` (rebuilt)
- Test: `tests/avatar/garmentJoints.test.ts`

**Interfaces:**
- Produces: the GLB's scene `extras.joints` (three.js puts it in `gltf.scene.userData.joints`):
  `{ elbowL, elbowR, kneeL, kneeR: [x, y, z]; waistY: number }` in the GLB's metres, arms posed as exported.

- [ ] **Step 1: Write the failing test** `tests/avatar/garmentJoints.test.ts` (reads the GLB JSON chunk with `fs`, like `checkMannequinGlb.mjs`), for both GLBs:
  - `the GLB carries joint positions` — `scenes[0].extras.joints` has the five keys.
  - `knees are at knee height` — `kneeL[1]` and `kneeR[1]` in 0.40–0.56; `kneeL[0] > 0 > kneeR[0]` or the reverse, consistently with `elbowL`.
  - `elbows are beside the waist` — `|elbow[0]|` in 0.22–0.45, `elbow[1]` in 0.95–1.20.
  - `waist is at waist height` — `waistY` in 0.95–1.12.
- [ ] **Step 2: Run to see it fail.** `npm test` — Expected: FAIL (no `extras`).
- [ ] **Step 3: Compute and export the joints** in `buildMannequinGlb.mjs`: a joint is the centroid of body vertices (index < 13380) whose game-engine weights for both bones are ≥ 0.25 (`upperarm_l`+`lowerarm_l`, …, `thigh_l`+`calf_l`, …), taken from the final, posed body positions after `finishSurface`. Before relying on it, check that original body vertices keep their indices through `subdivideBody` (compare a few positions before/after; < 1 cm); if they don't, record the original indices' new positions during subdivision. `waistY` = the y of the body's narrowest horizontal slice between 0.9 and 1.15 m. Write them into the scene's `extras` in `exportMultiMeshGlb`.
- [ ] **Step 4: Rebuild both GLBs** (`node scripts/buildMannequinGlb.mjs`, `MANNEQUIN_GENDER=male node scripts/buildMannequinGlb.mjs`) and run `node scripts/checkMannequinGlb.mjs public/models/<g>.pre-002.glb public/models/<g>.glb` — Expected: OK for both.
- [ ] **Step 5: Run the tests.** `npm test` — Expected: PASS. Also load the female GLB in Blender, add small spheres at the five joints, render front and side: spheres sit on the elbows, knees and waist.

### Task 4: Hem distance per garment shape

**Files:**
- Create: `src/modules/avatar/garmentSurface.ts`
- Test: `tests/avatar/garmentSurface.test.ts`

**Interfaces:**
- Produces: `boundaryDistance(positions: ArrayLike<number>, index: ArrayLike<number>, maxDist: number): Float32Array` — per vertex, the straight-line distance (metres) to the nearest vertex on an open edge (an edge used by exactly one triangle), capped at `maxDist`. Vertices at the same position count as one (garments are split at UV seams), so seams are not hems.

- [ ] **Step 1: Write the failing tests:**
  - `open edges are at distance 0` — a 3 × 3 grid of quads (16 vertices, 1 cm spacing): the 12 outer vertices give 0, the 4 inner give 0.01 (±1e-6).
  - `distance is capped` — same grid with `maxDist = 0.005`: inner vertices give 0.005.
  - `a closed shape has no hems` — a cube (8 shared vertices, 12 triangles): every vertex gives `maxDist`.
  - `UV seams are not hems` — the cube with one face's 4 vertices duplicated at the same positions (24 vertices): every vertex still gives `maxDist`.
- [ ] **Step 2: Run to see them fail.** `npm test` — Expected: FAIL.
- [ ] **Step 3: Implement** (weld by position with a 1e-5 m grid key, count edges, collect open-edge vertices, brute-force nearest distance — garments have ≤ 2 600 vertices).
- [ ] **Step 4: Run the tests.** `npm test` — Expected: PASS.

### Task 5: Fabric material on every garment

**Files:**
- Create: `src/modules/avatar/useGarmentMaterial.ts`
- Modify: `src/modules/avatar/GarmentMesh.tsx` (`GarmentMaterial` and its callers)

**Interfaces:**
- Consumes: `fabricKind`, `weaveRepeat`, `fabricLook`, `FABRIC_TEXTURES`, `FOLDS_TILE_METRES`, `GARMENT_UV_METRES` (Task 2); `gltf.scene.userData.joints` (Task 3); `boundaryDistance` (Task 4); `resolveGarmentMaterial` (existing).
- Produces: `useGarmentMaterial(item: ClothingItem, meshName: string | null, geometry: BufferGeometry | null, options: { polygonOffset: boolean; offsetFactor: number }): MeshPhysicalMaterial`. When `geometry` is given it adds a `hemDist` attribute (once per geometry, from `boundaryDistance(…, 0.03)`).

- [ ] **Step 1: Build the material.** `MeshPhysicalMaterial` with `color` and `map` from `resolveGarmentMaterial`; `normalMap` = the item's weave (drei `useTexture`, `RepeatWrapping`, anisotropy 8, a clone per repeat as in `useRoomTextures.useTiled`), `normalScale` from `fabricLook` (negate y if the bake's green channel convention requires it — check on a lit garment that ridges look raised), `roughness`, `sheen`, `sheenRoughness`, `sheenColor` = the item colour lightened 25 % in HSL, `clearcoat`; `side`, `polygonOffset*` as today. `metalness` stays from `resolveGarmentMaterial`.
- [ ] **Step 2: Add folds and hems in `onBeforeCompile`.**
  - Vertex: pass the morphed local position (`transformed` after `#include <morphtarget_vertex>`) and `hemDist` as varyings.
  - Fragment, after three's normal-map sample (`mapN.xy *= normalScale;` in `normal_fragment_maps`): sample the folds texture at `vNormalMapUv * (GARMENT_UV_METRES / FOLDS_TILE_METRES)` and add its xy times `foldMask`, where `foldMask` = max of: a soft sphere (radius 0.08 m) around each elbow and knee, a band ±0.05 m around `waistY`, and `1 − smoothstep(0.0, 0.03, hemDist)`; scaled by 0.9 for knit, 0.4 for silk and leather, 0.7 otherwise.
  - Turned hem: where `hemDist` < 0.012 m add a ridge (tangent-space x/y tilt from the slope of `smoothstep` across 0.010–0.012 m) and darken `diffuseColor.rgb` by 8 % within 0.004 m of the edge.
  - Joints are uniforms set from `userData.joints`; when absent (older GLB) `foldMask` uses the hem term only.
- [ ] **Step 3: Use it.** `GarmentMaterial` becomes a thin wrapper that renders `<primitive object={useGarmentMaterial(…)} attach='material' />`; `Hm08ProxyGarmentMesh` passes its `meshName` and `geometry`; procedural (non-GLB) garments pass `null` geometry and get weave + sheen only. Keep everything inside the existing Suspense; a missing fabric texture must not blank the page (wrap the textures in the same way as `OptionalScenery`, or fall back to the old `meshStandardMaterial`).
- [ ] **Step 4: Check.** `npx tsc -b`, `npx eslint src tests`, `npm test` clean. In the app, female and male, Front/Side/Back with the user's outfit: weave visible up close, soft folds at the waist and knees, a finished hem at the T-shirt bottom, sleeves and neckline; colours the same as before.

### Task 6: Verify everything and record the outcome

**Files:**
- Modify: `plans/004-realistic-clothes.md` (Outcome), `plans/README.md`

- [ ] **Step 1: Full checks.** `npx tsc -b`, `npx eslint src tests`, `npm test`.
- [ ] **Step 2: Fabrics and patterns.** Dress the mannequin with at least one item each of denim, knit/wool, silk/satin, linen, leather and cotton, and one each of striped, floral, checkered and polka-dot: weave reads correctly and patterns are still clear.
- [ ] **Step 3: Extremes.** All morphs at +1.45, then at −0.85; fit "loose" and "slim": folds and hems stay on the clothes.
- [ ] **Step 4: Try-on capture** with an outfit: the captured image shows the new fabric look; no console errors.
- [ ] **Step 5: Speed** against Global Constraints (before = Task 1 Step 1 numbers with the same outfit).
- [ ] **Step 6: Record** the Outcome below and set the status here and in `plans/README.md`.

## Outcome (2026-12-13)

All six tasks done; `npx tsc -b`, `npx eslint src tests` clean, `npm test` 95/95.

**Speed** (desktop, male, cardigan + trousers, default view; one forced render with `gl.finish`, median of 40):

| | Draw calls | Triangles | Render time |
|---|---|---|---|
| Before | 111 | 583,404 | 3.0 ms |
| After | 111 | 583,404 | 2.8–2.9 ms |

Fabric textures: 8 WEBP files, 659 KB in total, largest 129 KB (leather).

**Deviations from the steps above:**
- **Specks at the hem (Task 1):** the cause was the slope-scaled `polygonOffsetFactor`, which pulled the trousers,
  seen edge-on, through the shirt. Every garment now uses `garmentDepthOffset(layer)` (factor 0, units = layer).
  Trousers-through-shirt pixels: 0 in 6 views × 3 body sizes × both mannequins. The T-shirt still sits 1–8 mm
  outside the cardigan at the shoulders (a garment shape issue, left as is).
- **Folds never showed (Task 5):** `onBeforeCompile` sees `#include` lines unexpanded, so editing inside the
  normal-map chunk matched nothing. The shader edits now live in `garmentShader.ts` (node-testable) and inline
  `ShaderChunk.normal_fragment_maps`; `tests/avatar/garmentShader.test.ts` fails on the old code.
- **Tuned in the app:** fold reach 6–12 cm from a joint centre, fold strength 1.6 (knit 2.0, silk and leather 0.9),
  hem ridge 0.9 mm softened over 2 mm. The planned values (8 cm, 0.7/0.9/0.4, a hard 1.5 mm ridge) left folds
  invisible and made the hem a dotted bright line.
- **Sheen colour** comes from the item colour: demo items carry their colour in a texture, so the material colour
  is white and a white sheen washed dark trousers out. Colours now within 3 % of the plain material.
- **New `itemFabricKind`:** demo catalog items have no fabric, so the item name picks the weave when none is
  stated (Knit sweater → knit, …Jeans → denim, Leather jacket → leather).
- `fabricKind` also knows jean, cashmere, suede, chino, twill. Jersey and knit stitches fade at row ends,
  linen slubs and leather pebbles are smaller (contact sheet looked scratched and contour-like at first).
- Joints come from the master vertices posed with a shared `armPose()` (build script), not through re-indexing.
- The fabric material falls back to the old plain material through `OptionalScenery`'s new `fallback` prop.

**Review Focus checks:** stripe and check textures stay sharp under weave and folds; leather, denim, knit and
jersey picked correctly in the app; body sizes +1.45 (front, side) and −0.85 clean; with a fabric texture
missing both garments fall back to the plain material with a warning; "Use this pose for Try-On" gives a bare mannequin
on a plain background and the clothes come back afterwards.

**Not fixed (was already so):** the hand casts a dark spot on the outer thigh (also seen on trousers and in the
try-on photo). Demo items named Striped or Plaid render plain, because `demoGarment.ts` sets
`pattern: 'unknown'` and the pattern exists only in the photo.

Rebuild the textures: `D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_fabric.py -- --out public/textures/fabric`
Rebuild the models (joints): `node scripts/buildMannequinGlb.mjs` (female), then the same with
`MANNEQUIN_GENDER=male` (male).
