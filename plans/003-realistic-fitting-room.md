# 003 — Realistic boutique fitting room in 3D Mannequin Studio — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

- **Written against:** commit `1d779a4` + the uncommitted plan 002 work (realistic skin, eyes), repo `D:\Workshop2\FitSync_Merged`
- **Area:** `src/modules/avatar/FittingRoomStage.tsx`, `MannequinPedestal.tsx`, `Avatar3D.tsx`, new `src/modules/avatar/roomTextures.ts`,
  `src/modules/avatar/oliveTree.ts`, new `scripts/blender/bake_room.py`, new `public/textures/room/`, `tests/avatar/`
- **Status:** DONE (2026-12-12), not committed

**Goal:** Make the room around the mannequin look as real as the new skin, while keeping the boutique room from the team's concept photo and keeping attention on the clothes.

**Architecture:** The room stays a React Three Fiber scene built from code (no new GLB). Small tileable textures are painted once in Blender (numpy, like `bake_eyes.py`) and loaded with drei `useTexture`. Depth comes from real shadows (the key light's shadow area is widened to the whole room), a baked-in darkening at the base and back of the wall, and a fuller olive tree made of real leaf shapes.

**Tech Stack:** React 19, @react-three/fiber 9, drei 10, three 0.186, Blender 5.3.1 (`D:/Blender/blender.exe -b --factory-startup -P …`), `node --test` with `tests/register.mjs`.

**Spec:** the "Design" section below (agreed with the user in chat on 2026-12-12).

## Design (agreed 2026-12-12)

| Part | Decision |
|---|---|
| Room | Keep the boutique room (round plaster wall, arched alcove, olive tree, walnut sideboard with art and vase, rug). Same positions. |
| Surfaces | Plaster texture on the wall and alcove; light-oak boards on the floor (*my call*: oak rather than stone, so the new stone pedestal and stone pot stand out); walnut grain on the sideboard; woven texture on the rug; light stone (travertine) on the pot and pedestal. Painted in Blender. |
| Depth | Floor, rug and wall receive real shadows; sideboard, pot and tree cast them. A soft shadow along the base of the wall. |
| Plant | Fuller olive tree with real leaf shapes. |
| Light | One warm window light from the left. The back of the room a little darker so the mannequin and clothes stand out. The mannequin's own lighting (tuned for the skin in plan 002) stays as it is. |
| Pedestal | A low round light-stone platform replaces today's square glass plinth (`MannequinPedestal.tsx`). |
| Speed | Small textures; the page must still load and turn smoothly. |

## Global Constraints

- All room textures live in `public/textures/room/`, WEBP, each file ≤ 300 KB, all together ≤ 1.5 MB.
- Textures tile seamlessly (paint them with periodic noise: FFT-filtered numpy noise is periodic by construction).
- The mannequin's feet stay at y = 0 (top of the pedestal). The room floor is `PEDESTAL_FLOOR_Y`.
- The mannequin's key light position, intensity and colour, the hemisphere/ambient/fill lights and the `Environment` stay as in plan 002 (only the key light's shadow settings change).
- The whole room and the pedestal stay inside the `display-stage` group, which the try-on capture hides.
- The mannequin must never wait for room textures: everything that calls `useTexture` for the room sits inside the room's own `<Suspense fallback={null}>`.
- Performance budget against the Task 1 baseline: draw calls ≤ baseline + 15; average frame time ≤ baseline × 1.25.
- Nothing is committed unless the user asks. Repo files use LF line endings (Python on Windows writes CRLF: use `newline=''`).

## Review Focus

1. **Try-on capture framing:** the thicker pedestal lowers `PEDESTAL_FLOOR_Y` by ~2 cm, which moves `targetY` and the auto-frame distance; the bare and dressed captures must still show the whole body, cropped as before. (Manual check in Task 6.)
2. **Wall texture seam:** the wall is a cylinder; if the texture repeats a non-whole number of times around it, a seam shows when orbiting. Pinned by `wallRepeat` test in Task 2.
3. **Slow or failed texture load:** the mannequin must appear before the room textures arrive. Pinned by keeping the pedestal's texture use inside a Suspense boundary (Task 5) and checked with network throttling in Task 6.
4. **Backdrop photo:** with `public/fitting-room/backdrop.jpg` present the room is replaced; the new pedestal and contact shadow must still look right on the photo. (Manual check in Task 6.)
5. **Narrow screens and weaker GPUs:** a 4096 shadow map and the extra leaves must not break the phone layout (375 px wide). (Manual check in Task 6; fall back to a 2048 map if the frame budget fails.)

---

### Task 1: Baseline and room textures painted in Blender

**Files:**
- Create: `scripts/blender/bake_room.py`
- Create: `public/textures/room/*.webp` (output)
- Test: `tests/avatar/roomTextures.test.ts`
- Create: `src/modules/avatar/roomTextures.ts` (paths only in this task)

**Interfaces:**
- Produces: `ROOM_TEXTURES` in `roomTextures.ts`:
  ```ts
  export const ROOM_TEXTURES = {
    plasterAlbedo: '/textures/room/plaster_albedo.webp', plasterNormal: '/textures/room/plaster_normal.webp',
    oakAlbedo: '/textures/room/oak_albedo.webp', oakNormal: '/textures/room/oak_normal.webp',
    walnutAlbedo: '/textures/room/walnut_albedo.webp',
    rugAlbedo: '/textures/room/rug_albedo.webp', rugNormal: '/textures/room/rug_normal.webp',
    stoneAlbedo: '/textures/room/stone_albedo.webp', stoneNormal: '/textures/room/stone_normal.webp',
  } as const
  ```
  plus `TILE_METRES = { plaster: 1.2, oak: 1.6, walnut: 0.8, rug: 0.6, stone: 0.5 }` (how many metres one texture tile covers).

- [ ] **Step 1: Record the baseline.** With the dev server (`.claude/launch.json` "fitsync-merged") on `/visualizer`, female, Front view, pane in front: read `gl.info.render.calls` and `gl.info.render.triangles`, and the average frame time over 120 `requestAnimationFrame` frames. Write the three numbers into the "Outcome" section of this file. Take Front, Side and Back screenshots for the before/after comparison.

- [ ] **Step 2: Write the failing test** `tests/avatar/roomTextures.test.ts`:
  - `every room texture exists` — for each value of `ROOM_TEXTURES`, `fs.existsSync('public' + path)` is true.
  - `room textures stay small` — each file ≤ 300 000 bytes; the sum ≤ 1 500 000 bytes.

- [ ] **Step 3: Run it to see it fail.** Run: `npm test` — Expected: the two new tests FAIL (files missing).

- [ ] **Step 4: Write `scripts/blender/bake_room.py`** (args `--out public/textures/room --seed 3`). Same structure as `bake_eyes.py`: numpy paints each map, `bpy.data.images` saves it as WEBP (albedo quality 88, normal quality 92). Normals come from a height map by periodic central differences (`np.roll`), packed as tangent-space RGB. Sizes and looks:
  - plaster 1024²: warm off-white `(0.86, 0.81, 0.74)`, low-frequency blotches ±4 %, fine trowel strokes; normal strength low.
  - oak 1024²: boards 0.16 m wide (10 per tile), staggered ends, light oak `(0.78, 0.64, 0.47)`, grain lines along the board, ±6 % per-board tint, thin dark gaps between boards in albedo and normal.
  - walnut 512²: dark walnut `(0.42, 0.27, 0.16)` with long grain streaks (albedo only).
  - rug 512²: cream `(0.92, 0.89, 0.83)` basket weave; normal from the weave.
  - stone 512²: travertine `(0.86, 0.82, 0.75)` with soft horizontal bands and small dark pits.

- [ ] **Step 5: Paint and look.** Run: `D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_room.py -- --out public/textures/room` — Expected: one "wrote …" line per file. Open each albedo, and a 2×2 tiled copy of it, and check that no seam shows.

- [ ] **Step 6: Run the tests.** Run: `npm test` — Expected: all pass, including the two new ones.

### Task 2: Textured room surfaces, darker back, shadow along the wall base

**Files:**
- Modify: `src/modules/avatar/roomTextures.ts`
- Modify: `src/modules/avatar/FittingRoomStage.tsx`
- Test: `tests/avatar/roomTextures.test.ts`

**Interfaces:**
- Consumes: `ROOM_TEXTURES`, `TILE_METRES` (Task 1).
- Produces (in `roomTextures.ts`):
  - `wallRepeat(radius: number, tileMetres: number): number` — a whole number of tiles around the wall circumference (round to nearest, at least 1).
  - `wallShade(angleDeg: number, heightM: number): number` — brightness multiplier for the wall's vertex colour; `angleDeg` 0 = straight behind the mannequin, ±180 = behind the camera.
  - `useRoomTextures()` — hook returning the loaded textures, each with `RepeatWrapping`, anisotropy 8, `SRGBColorSpace` on albedo maps only, `flipY` left at drei's default.

- [ ] **Step 1: Write the failing tests** (same test file):
  - `wall texture repeats a whole number of times` — `Number.isInteger(wallRepeat(3.4, 1.2))` and `wallRepeat(3.4, 1.2) === 18`; `wallRepeat(0.1, 5) === 1`.
  - `wall is darker at its base` — `wallShade(90, 0) <= 0.8` and `wallShade(90, 0.5) === 1`.
  - `wall is darker straight behind the mannequin` — `wallShade(0, 1.5) === 0.86` and `wallShade(90, 1.5) === 1` and `wallShade(180, 1.5) === 1`.
  - `wall top is a little darker` — `wallShade(90, 3.2) === 0.92`.

- [ ] **Step 2: Run them to see them fail.** Run: `npm test` — Expected: FAIL, `wallRepeat` / `wallShade` not exported.

- [ ] **Step 3: Implement `wallRepeat` and `wallShade`.** `wallShade` = base × back × top, each a smoothstep: base rises from 0.78 at 0 m to 1 at 0.4 m; back falls to 0.86 within ±35° of angle 0 (1 beyond ±70°); top falls to 0.92 over the last 0.6 m below `WALL_H` = 3.2.

- [ ] **Step 4: Run the tests.** Run: `npm test` — Expected: PASS.

- [ ] **Step 5: Use the textures in `FittingRoomStage.tsx`.**
  - Wall: `cylinderGeometry` gets 24 height segments; add a `color` attribute from `wallShade` per vertex (angle = `atan2(x, -z)` in degrees, height = `y - Y0`) (`vertexColors` on the material); plaster albedo + normal (normalScale 0.4), repeat `(wallRepeat(R, TILE_METRES.plaster), WALL_H / TILE_METRES.plaster)`.
  - Alcove: plaster maps, colour multiplier `#e6ddd0` so it reads a shade darker than the wall.
  - Floor: oak albedo + normal, repeat `(2R / 1.6, 2R / 1.6)`, roughness 0.6.
  - Rug: rug albedo + normal, roughness 1.
  - Sideboard body, top and flutes: walnut albedo (flutes keep their lighter tint as `color`); legs stay plain.
  - Pot: stone albedo + normal.
  - Replace the two point lights with one warm window light on the left: `pointLight` at `[-2.6, Y0 + 2.3, 1.2]`, colour `#ffe8c8`, intensity 5, distance 8, decay 1.6. Nothing else in the room adds light.

- [ ] **Step 6: Check.** Run: `npx tsc -b` and `npx eslint src tests` — Expected: no output. In the app, orbit all the way round: no seam on the wall, floor boards run front-to-back, wall darker at its base and behind the mannequin.

### Task 3: Real shadows in the room

**Files:**
- Modify: `src/modules/avatar/FittingRoomStage.tsx`
- Modify: `src/modules/avatar/Avatar3D.tsx` (key light shadow settings only)

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing new.

- [ ] **Step 1: Cast and receive.** Floor, rug, wall, alcove: `receiveShadow`. Sideboard parts, art frame, vase, pot, trunk, branches and leaf instances: `castShadow` (pot and sideboard also `receiveShadow`).

- [ ] **Step 2: Widen the key light's shadow area** in `Avatar3D.tsx`: `shadow-camera-left={-3.6}`, `right={3.6}`, `top={3.4}`, `bottom={-1.2}`, `shadow-mapSize={[4096, 4096]}`. Position, intensity, bias and normalBias stay.

- [ ] **Step 3: Check.** In the app: the sideboard, pot and tree drop soft shadows on the floor and wall; the mannequin's shadow reaches the floor beyond the pedestal; the hand shadow on the thigh is no harsher than in the Task 1 screenshots. Measure draw calls and frame time as in Task 1 Step 1. If the frame time breaks the budget, set `shadow-mapSize` back to 2048 and re-measure.

### Task 4: Fuller olive tree with real leaves

**Files:**
- Create: `src/modules/avatar/oliveTree.ts`
- Modify: `src/modules/avatar/FittingRoomStage.tsx` (`Leaves`, `OliveTree`, the vase sprigs)
- Test: `tests/avatar/oliveTree.test.ts`

**Interfaces:**
- Produces (in `oliveTree.ts`):
  - `createOliveLeafGeometry(): BufferGeometry` — one leaf lying along +z: 5 cm long, 1.2 cm at its widest, pointed at both ends, a slight fold along the midrib (edges 1.5 mm below it); has `position`, `normal`, `uv`.
  - `scatterCrown(seed: number, count: number, center: [number, number, number], radii: [number, number, number]): Matrix4[]` — deterministic leaf placements (same seed → same matrices), each leaf inside the ellipsoid `center ± radii`, scale 0.8–1.3, leaves tilted outward and downward from the crown centre.

- [ ] **Step 1: Write the failing tests** `tests/avatar/oliveTree.test.ts`:
  - `a leaf is 5 cm long and 1.2 cm wide` — bounding box size z ≈ 0.05 (±0.002), x ≈ 0.012 (±0.001), y ≤ 0.003.
  - `a leaf has normals and uvs` — attributes `normal` and `uv` exist, same count as `position`.
  - `crown placement is repeatable` — two calls with seed 7 give equal matrix arrays; seed 8 gives a different one.
  - `every leaf stays inside its crown` — for 500 leaves, each matrix position `p` has `Σ((p−c)/r)² ≤ 1`.

- [ ] **Step 2: Run them to see them fail.** Run: `npm test` — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `oliveTree.ts`** (three's `BufferGeometry`, `Matrix4`, `Quaternion`; reuse the LCG `random` from `FittingRoomStage.tsx` by moving it here and exporting it).

- [ ] **Step 4: Run the tests.** Run: `npm test` — Expected: PASS.

- [ ] **Step 5: Use it in the room.** `Leaves` renders one `instancedMesh` per crown with `createOliveLeafGeometry()` (created once with `useMemo`, shared) and `meshStandardMaterial` `side={DoubleSide}`, roughness 0.7; colours vary between `#5f6e46`, `#76845c` and `#8f9a78`. The tree gets 7 crowns of 320 leaves (today 5 × 230): the 5 existing branch tips plus 2 lower side crowns at `[-0.45, 1.45, 0.12]` and `[0.42, 1.6, -0.1]`, each with its own branch. Trunk: 2 slightly bent segments instead of one straight cylinder. Vase sprigs use the same leaf, 40 leaves, scale 0.6.

- [ ] **Step 6: Check.** `npx tsc -b`, `npx eslint src tests`; in the app the tree reads as a full olive from Front, Side and Back, and draw calls stay within budget.

### Task 5: Round light-stone pedestal

**Files:**
- Modify: `src/modules/avatar/MannequinPedestal.tsx`
- Modify: `src/modules/avatar/Avatar3D.tsx` (wrap `<MannequinPedestal />` in its own `<Suspense fallback={null}>`)

**Interfaces:**
- Consumes: `useRoomTextures()` (Task 2), stone maps.
- Produces: `PEDESTAL_FLOOR_Y` keeps its name and meaning; its value becomes `-PEDESTAL_H - 0.002` with `PEDESTAL_H = 0.04`.

- [ ] **Step 1: Build the platform.** A disc of radius 0.42 m, height `PEDESTAL_H`, centred at z = 0.02, top at y = 0, with a 6 mm rounded edge (`latheGeometry` profile), 96 segments; stone albedo + normal (repeat 2×2), roughness 0.55, `castShadow` and `receiveShadow`. Remove the glass plate and its edge strip. Update the file's doc comment.

- [ ] **Step 2: Keep the mannequin independent of the stone texture:** in `Avatar3D.tsx` put `<MannequinPedestal />` in its own `<Suspense fallback={null}>`.

- [ ] **Step 3: Check.** `npx tsc -b`, `npx eslint src tests`, `npm test`. In the app: feet stand on the stone with no gap or overlap (zoom in from the side); with heels, loafers, sneakers and shoes selected, no sole sinks into the stone; the contact shadow sits on the floor around the platform.

### Task 6: Verify everything and record the outcome

**Files:**
- Modify: `plans/003-realistic-fitting-room.md` (Outcome), `plans/README.md` (status)

- [ ] **Step 1: Full checks.** Run: `npx tsc -b`, `npx eslint src tests`, `npm test` — Expected: no errors, all tests pass.
- [ ] **Step 2: Looks.** Female and male, Front, Side, Back, and a slow full orbit: compare with the Task 1 screenshots. The mannequin's skin must look the same as before; the room behind reads darker than the mannequin.
- [ ] **Step 3: Speed.** Draw calls and frame time against the budget in Global Constraints.
- [ ] **Step 4: Review Focus checks.**
  1. Try-on: run "Use this pose for Try-On" bare and with an outfit; the captured image shows the whole body with no room or pedestal in it.
  2. Missing textures: temporarily rename `public/textures/room` and reload; the mannequin still appears (the room may not). Rename the folder back.
  3. Put any JPEG at `public/fitting-room/backdrop.jpg`, reload, check the pedestal and contact shadow on it, then remove the file.
  4. Resize the pane to the mobile preset (375 × 812), reload, orbit once; then reset with the desktop preset.
- [ ] **Step 5: Record.** Fill in "Outcome" below (baseline and final numbers, any deviations), set the status in this file and in `plans/README.md`.

## Outcome (2026-12-12)

All six tasks done; `npx tsc -b`, `npx eslint src tests` clean, `npm test` 69/69.

**Speed** (desktop, female, Front view; one forced render with `gl.finish`, median of 40 — the canvas renders
on demand, so frame time is not a usable measure):

| | Draw calls | Render time |
|---|---|---|
| Before (flat room, glass plinth, 2048 shadow map) | 120 | 3.5 ms |
| After (textured room, real shadows, 4096 map, 7 × 320 leaves) | 102 | 2.6 ms |
| After, phone layout (375 × 812) | 42 | 0.6 ms |

**Deviations from the steps above:**
- The texture hook is in its own file, `useRoomTextures.ts` (with `useTiled` for per-surface repeats), so
  `roomTextures.ts` stays importable by the node tests.
- Wall and alcove `normalScale` 0.2 and plaster blotches halved: at 0.4 the wall read grey and dirty.
- Shadow area top 4.8 / bottom −1.6 (not 3.4 / −1.2): the planned box cut off the back wall top and the tree.
- The 26 sideboard flutes are one merged mesh, and legs, print, vase neck, sprigs and soil cast no shadow: the
  first try was 194 calls / 4.5 ms, over budget.
- Leaves lean only partly outward and fill the crown from 30 % of its radius (the planned outward tilt looked
  like a starburst); greens darkened to `#4f5d38 / #66744a / #7c8862`.
- **New:** `OptionalScenery.tsx` wraps the room and the pedestal in an error boundary plus Suspense. Without it,
  a missing room texture blanked the whole page (found by Review Focus check 2).
- The shoe check was done on the GLB data (every shoe and body has lowest y ≥ 0; the platform top is still
  y = 0) rather than dressing each pair in the app.

**Review Focus checks:** try-on capture view hides room and pedestal and frames the whole body; with the
room textures removed the mannequin still shows on a plain background; with a backdrop photo the stone
pedestal and contact shadow sit on the photo; the phone layout renders and orbits.

Rebuild the textures: `D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_room.py -- --out public/textures/room`
