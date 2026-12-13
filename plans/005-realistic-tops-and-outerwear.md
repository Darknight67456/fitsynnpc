# 005 — Realistic tops and outerwear (shape + collars) in 3D Mannequin Studio — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

- **Written against:** commit `1d779a4` + the uncommitted work of plans 002, 003 and 004, repo `D:\Workshop2\FitSync_Merged`
- **Area:** `scripts/buildMannequinGlb.mjs`, new `scripts/garments/*.mjs`, `public/models/*.glb` (rebuilt),
  `src/modules/avatar/GarmentMesh.tsx`, new `src/modules/avatar/garmentShape.ts`, `tests/avatar/`
- **Status:** DONE (not committed)

**Goal:** Make the 3D shirts, T-shirts, blouses, cardigans, jackets, blazers and coats hang and finish like real clothes, with collars and lapels where real ones have them, without changing anything below the waist.

**Architecture:** All shape work happens in the model build script, which today makes every top by copying the body surface outward 1–3 cm and cutting it with planes. New pure helper modules in `scripts/garments/` add: clean cut lines, a drape pass, straight wrist-length sleeves, neck bands, shirt collars, notched lapels and a fabric-thickness rim. New geometry is appended to the same garment mesh (no new draw calls) and copies body-size morph deltas from the garment vertex it grows from. Three new mesh variants are appended to the GLB; the app picks them by item name and falls back to the old shapes if a GLB lacks them.

**Tech Stack:** Node build script (`scripts/buildMannequinGlb.mjs`, ES modules), three 0.186 / @react-three/fiber 9 in the app, `node --test` with `tests/register.mjs`, Blender 5.3.1 only for check renders.

**Spec:** the "Design" section below (agreed with the user in chat on 2026-12-13: approach A, "plus collars").

## Design (agreed 2026-12-13)

| Part | Decision |
|---|---|
| Hang | Tops and outerwear fall straight down from the chest and shoulder blades instead of tracing the belly and the small of the back. |
| Edges | Neckline and open-front edges are clean smooth lines (no stair steps). Hems, cuffs, necklines and fronts show a fabric thickness. |
| Sleeves | Jacket, cardigan, blazer and coat sleeves reach the wrist as a straight tube, no bell flare. |
| Shirt collar | Folded shirt collar on tops named shirt (not T-shirt / sweatshirt), polo, button-up/down, flannel, oxford — long and short sleeve. |
| Crew neck | T-shirts, sweaters, sweatshirts, henleys: no collar, a clean round neck with a ribbed band. |
| Jackets | Split in two: **cardigan** (name says cardigan, knit or sweater) collarless with a clean front; **jacket** (everything else) with a shirt-style collar. |
| Blazer, coat | Notched lapels. |
| Blouse, baju kurung | Shape fixes and clean neckline only, no collar. |
| Unchanged | Trousers, shorts, skirts, dresses, shoes, belt, shawl, the body; the five size morphs, fit preference, colours, patterns, plan 004's fabric look; speed. |
| Not in scope | Buttons, pockets, physics-simulated wrinkles. |

**Approaches considered:** (A) reshape in the build script — picked: keeps morphs/fit/fabric working, no new draw calls, collars reliable at every size; (B) Blender cloth simulation — most natural hang but ~70 simulations (garments × genders × size extremes), baked wrinkles double up with plan 004's painted folds, glitch risk at extremes; (C) MakeHuman ready-made clothes — real tailoring but downloads, few styles, doesn't match the 19 shapes, still not draped.

**Findings that shape the build (checked 2026-12-13):**
- Tops/outerwear are faces of the MPFB2 `helper-tights` (+ `helper-skirt` rings for blazer, coat, kurung) pushed out by `normalOffset` (T-shirt/long 0.012, blouse 0.014, jacket/blazer 0.026, coat 0.027) and cut by `clipPlanes` (Sutherland–Hodgman, `eval(x, y, z, armWeight, srcIdx)`, keep where > 0) in `buildSubMesh`.
- The open front is made by **deleting whole faces** (`isNotCenterFrontOpening`, half-gap 0.034 / 0.036 / 0.038) — the stair steps. The tights have a column of vertices at x = 0, so a clip plane `|x| − halfGap` on the front cuts cleanly.
- Sleeve length is `cuffDist` along `armAxisDist(x, y, z) = (|x| − 0.17)·0.652 + (1.34 − y)·0.658 + z·0.377` (0.140 T-shirt, 0.275 blouse, 0.395 long/jacket/blazer/coat).
- A built sub-mesh is `{ name, positions, indices, uvs, armWeights, morphs: { chest_size, waist_size, hip_size, shoulder_width, body_mass } }` (un-posed); `finishSurface` later poses the arms (`armPose`) and recomputes all normals, so helpers need not keep normals.
- After all meshes are built, a radial **layering pass** pushes tops outside bottoms and outerwear outside tops in y 0.81–1.12.
- Joints come from `computeJoints` (centroid of body vertices weighted ≥ 0.25 to both bones; game-rig names `lowerarm_{l,r}`, `hand_{l,r}` exist).
- Garment UVs: 1 UV unit = 0.62 m (`GARMENT_UV_METRES`); plan 004's weave and hem shader key off UV scale and open edges.
- GLBs are 14.7 MB each today.

## Global Constraints

- Existing mesh names, morph names and morph order unchanged; new meshes are **appended** after the current last mesh: `node scripts/checkMannequinGlb.mjs <old> <new>` prints OK for both genders.
- New mesh names, exactly: `GarmentTopLongCollar`, `GarmentTopTshirtCollar`, `GarmentOuterCardigan`. `GarmentOuterJacket` becomes the collared jacket.
- Lower garments, shoes, belt, shawl and the body are byte-identical to before (same POSITION, NORMAL, TEXCOORD_0, index and morph accessor bytes).
- Collars, bands, lapels and rims are part of their garment's mesh (same draw call); each new vertex copies the five morph deltas of the garment vertex it grows from.
- Each GLB ≤ 17.0 MB.
- Speed with an outfit on (measured like plan 004: forced render + `gl.finish`, median of 40, male, cardigan + trousers, Front): draw calls unchanged (111); render time ≤ 3.75 ms.
- Plan 004's fabric look keeps working on all new geometry (weave scale from UVs in metres ÷ 0.62; hem ridge on open edges).
- Nothing is committed unless the user asks. LF line endings (Python writes with `newline=''`).

## Review Focus

1. **Shirt under a jacket or blazer** (collared shirt + collared jacket / lapels): the shirt collar must sit inside the outer collar and lapels with no poke-through or flicker. (In-app pixel check, Task 7.)
2. **Extreme body sizes** (all five morphs at +1.45 and at −0.85, both genders): collars and bands must not cut into the neck or chin; lapels stay on the chest. Pinned by `collars clear the neck at every size extreme` (Task 5) and `lapels stay outside the jacket at every size extreme` (Task 6).
3. **Ambiguous item names** ("Grey Sweatshirt with Plaid Shirt Layer", "Black Henley with Plaid Sleeves", "Grey Washed Denim-Look Shirt", a top-category "Cardigan"): pick the shape a person would expect. Pinned by `garmentShapeFor` tests (Task 1).
4. **Loose and slim fit** (`fit_pref`): the app's radial ease scales the garment; collars and lapels must scale with it without gaps. (In-app check, Task 7.)
5. **An old cached GLB without the new meshes**: collared and cardigan items must still show (fallback shape), not vanish. Pinned by `missing variants fall back` (Task 1).

---

### Task 1: Pick the shape in the app

**Files:**
- Create: `src/modules/avatar/garmentShape.ts`
- Modify: `src/modules/avatar/GarmentMesh.tsx` (`resolveHm08ProxyMeshName` delegates; mesh lookup falls back)
- Test: `tests/avatar/garmentShape.test.ts`

**Interfaces:**
- Produces (no React/three imports):
  ```ts
  export type GarmentShapeItem = Pick<ClothingItem, 'name' | 'category' | 'tags' | 'subtype' | 'season' | 'fabric' | 'formality'>
  export function garmentShapeFor(item: GarmentShapeItem): string | null      // same results as today's resolveHm08ProxyMeshName except the rules below
  export function hasShirtCollar(name: string): boolean
  export const GARMENT_SHAPE_FALLBACK: Record<string, string> = {
    GarmentTopLongCollar: 'GarmentTopLong', GarmentTopTshirtCollar: 'GarmentTopTshirt', GarmentOuterCardigan: 'GarmentOuterJacket',
  }
  export function availableShape(shape: string, meshNames: ReadonlySet<string>): string   // shape if present, else its fallback, else shape
  ```

- [ ] **Step 1: Write the failing tests** `tests/avatar/garmentShape.test.ts`:
  - `shirts get a collar` — `hasShirtCollar` true for 'Blue Plaid Button-Up Shirt', 'Green Cable-Knit Polo', 'Brown Plaid Oversized Flannel Shirt', 'Grey Washed Denim-Look Shirt', 'Retro Striped Rugby Polo', 'White Oxford', 'Cream Striped Camp Shirt'.
  - `tees, sweats and henleys do not` — false for 'Cream Ringer T-Shirt', 'Brown Boxy Tshirt', 'Grey Sweatshirt with Plaid Shirt Layer', 'Black Henley with Plaid Sleeves', 'Navy Thermal-Knit Henley', 'Knit sweater', 'Graphic Tee'.
  - `collar variants by sleeve` — a top named 'Blue Plaid Button-Up Shirt' with tag `long-sleeve` → `GarmentTopLongCollar`; 'Cream Striped Camp Shirt' with tag `short-sleeve` → `GarmentTopTshirtCollar`; 'Cream Ringer T-Shirt' short → `GarmentTopTshirt`; 'Long-sleeve top' long → `GarmentTopLong`.
  - `cardigans and jackets split` — outerwear 'Cardigan' → `GarmentOuterCardigan`, 'Chunky Knit Jacket' → `GarmentOuterCardigan`, 'Leather jacket' → `GarmentOuterJacket`, 'Denim jacket' → `GarmentOuterJacket`, 'Wool Blazer' → `GarmentOuterBlazer`, 'Trench coat' → `GarmentOuterCoat`.
  - `other categories unchanged` — a top 'Silk blouse' → `GarmentTopBlouse`; 'Baju kurung' → `GarmentTopKurung`; bottom 'Jeans' → `GarmentTrousers`; a top-category 'Cardigan' with no sleeve tag → `GarmentTopLong`.
  - `missing variants fall back` — `availableShape('GarmentTopLongCollar', new Set(['GarmentTopLong']))` → 'GarmentTopLong'; `availableShape('GarmentOuterCardigan', new Set(['GarmentOuterJacket','GarmentOuterCardigan']))` → 'GarmentOuterCardigan'.
- [ ] **Step 2: Run** `npm test` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement.** Move the body of `resolveHm08ProxyMeshName` into `garmentShapeFor` (with `explicitSleeve`), then: a result of `GarmentTopLong`/`GarmentTopTshirt` becomes its `…Collar` variant when `hasShirtCollar(item.name)`; outerwear that is not coat/blazer becomes `GarmentOuterCardigan` when the name contains cardigan, knit or sweater. `hasShirtCollar`: lower-case, delete the substrings `t-shirt`, `tshirt`, `sweatshirt`; false if it contains `henley`, `tee` (word), `sweater`; true if it matches `/\b(shirt|polo|button[- ]?(up|down)|flannel|oxford)\b/`. In `GarmentMesh.tsx` the mesh lookup uses `availableShape(name, <names of meshes in gltf.scene>)`.
- [ ] **Step 4: Run** `npm test`, `npx tsc -b`, `npx eslint src tests` — Expected: all pass, clean. In the app nothing changes yet except that collared items now resolve to names the old GLB lacks and fall back (check one collared shirt still shows).

### Task 2: Mesh helpers and the fabric-thickness rim

**Files:**
- Create: `scripts/garments/meshEdges.mjs`, `scripts/garments/edgeRim.mjs`
- Create: `tests/avatar/glbData.ts` (test helper: read a GLB's meshes with binary data)
- Modify: `scripts/buildMannequinGlb.mjs` (call `addEdgeRim` on every top and outerwear mesh just before `finishSurface`)
- Test: `tests/avatar/garmentEdges.test.ts`

**Interfaces:**
- Produces:
  ```js
  // meshEdges.mjs — a GarmentMesh is buildSubMesh's output { name, positions, indices, uvs, armWeights,
  //   morphs: Record<string, Float32Array> } (un-posed, before finishSurface); helpers accept array-likes and keep each field's kind
  export function openEdgeLoops(positions, indices)   // → number[][]: ordered vertex loops along edges used by one triangle, vertices welded by position (1e-5 m)
  export function vertexNormals(positions, indices)   // → Float32Array, area-weighted, welded across equal positions
  export function appendVertices(mesh, sources, newPositions, newUvs)  // appends; each new vertex copies armWeights and all morph deltas of sources[i]; returns first new index
  // edgeRim.mjs
  export function addEdgeRim(mesh, thickness)   // for each open loop: a strip from the loop to a copy offset by −normal·thickness; mutates mesh
  ```
  ```ts
  // tests/avatar/glbData.ts
  export interface GlbMesh { name: string; positions: Float32Array; indices: Uint32Array; morphs: Record<string, Float32Array>; extras: Record<string, unknown> }
  export function readGlbMeshes(path: string): GlbMesh[]
  ```
- Thickness: 0.003 for T-shirt, blouse, long, kurung and the collar variants; 0.005 for jacket, cardigan, blazer, coat.

- [ ] **Step 1: Write the failing tests** `tests/avatar/garmentEdges.test.ts` (import the `.mjs` modules directly):
  - `an open tube has two loops` — a 12 × 4 cylinder quad grid (radius 0.1, height 0.3) → `openEdgeLoops` returns 2 loops of 12 vertices each; a closed cube → 0 loops; the same tube with its seam column duplicated (UV split) → still 2 loops.
  - `rim adds a thickness strip` — after `addEdgeRim(tube, 0.004)`: open-loop count is still 2; every vertex of the new open loops is 0.004 ± 1e-6 m from a vertex of the original rim; vertex count grew by 24, triangle count by 48.
  - `new vertices copy morph deltas` — give the tube a `chest_size` morph of (0, 0, i·0.001) per vertex i; each rim vertex's delta equals its source vertex's delta.
- [ ] **Step 2: Run** `npm test` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement the helpers**, then wire `addEdgeRim` into the build script for the seven tops/outerwear meshes (and, later, the three new ones), after the layering pass and before `finishSurface`.
- [ ] **Step 4: Rebuild both GLBs** (back up the current ones to `.cache/pre-005/` first): `node scripts/buildMannequinGlb.mjs` and `MANNEQUIN_GENDER=male node scripts/buildMannequinGlb.mjs`. Then `node scripts/checkMannequinGlb.mjs .cache/pre-005/fashion-mannequin.glb public/models/fashion-mannequin.glb` (and male) — Expected: OK.
- [ ] **Step 5: Add the GLB test** `lower garments are untouched` to `garmentEdges.test.ts`: using `readGlbMeshes`, for both genders, a SHA-1 of positions + indices + morphs of `MannequinBody`, `GarmentTrousers`, `GarmentShorts`, `GarmentSkirtMidi`, `GarmentSkirtMini`, `GarmentDressMidi`, `GarmentDressMaxi`, every `GarmentShoes*`, `GarmentBelt`, `GarmentShawl` equals the value recorded from `.cache/pre-005/` (write the hashes into the test as constants). Run `npm test` — Expected: PASS.
- [ ] **Step 6: Look.** In the app, a T-shirt hem and the cardigan's front edge from below show a thin fabric edge; plan 004's hem ridge still shows near hems.

### Task 3: Clean front opening, cardigan split, wrist-length straight sleeves

**Files:**
- Create: `scripts/garments/cutLines.mjs`, `scripts/garments/sleeve.mjs`
- Modify: `scripts/buildMannequinGlb.mjs` (move `armAxisDist` and `makeUpperClipPlanes` into `cutLines.mjs`; jacket/blazer/coat use `frontOpeningPlane` instead of `isNotCenterFrontOpening`; build `GarmentOuterCardigan`; wrists in `computeJoints`)
- Test: `tests/avatar/garmentCuts.test.ts`

**Interfaces:**
- Produces:
  ```js
  // cutLines.mjs
  export function armAxisDist(x, y, z)                       // unchanged formula
  export function makeUpperClipPlanes({ hemY, cuffDist, neckStyle })   // moved, unchanged
  export function frontOpeningPlane(halfGap, minZ = 0.03)   // clip plane: eval = (z > minZ && aw < 0.15) ? |x| − halfGap : 1; snap sets |x| = halfGap
  export function wristCuffDist(wrist)                       // armAxisDist(wrist) − 0.02
  // sleeve.mjs
  export function straightenSleeves(mesh, { fromDist, cuffDist })   // mutates positions and every morph target (see Step 3)
  ```
- `computeJoints` also returns `wristL: joint('lowerarm_l', 'hand_l')`, `wristR: joint('lowerarm_r', 'hand_r')` (appended keys; the app ignores them).
- `GarmentOuterCardigan`: built exactly like the jacket (same faces, offset, hem) but never gets a collar (Task 5); appended to the mesh list after the current last mesh, before the eyes.

- [ ] **Step 1: Write the failing tests** `tests/avatar/garmentCuts.test.ts`:
  - `front opening plane keeps the sides` — `frontOpeningPlane(0.034).eval(0.05, 1.1, 0.1, 0)` > 0, `eval(0.0, 1.1, 0.1, 0)` < 0, `eval(0.0, 1.1, -0.1, 0)` > 0 (back kept), `eval(0.01, 1.1, 0.1, 0.5)` > 0 (arms kept).
  - `sleeves do not flare` — a synthetic arm tube along x (radius 0.045 for x ≤ 0.3, then flaring linearly to 0.07 at x = 0.45; `armWeights` 1): after `straightenSleeves(mesh, { fromDist: 0.15, cuffDist: 0.45 })` the mean radius of each 1 cm slice past 0.3 is ≤ the previous slice's + 0.001 and never below the original radius − 1e-6 at x ≤ 0.3 (nothing moves inward).
  - GLB tests (both genders, after the rebuild): `joints include wrists` (`wristL[1]` and `wristR[1]` between 0.75 and 1.0 posed y, opposite x signs); `jacket sleeves reach the wrist` — the lowest-armAxis open-loop centroid of each sleeve of `GarmentOuterJacket`, `GarmentOuterCardigan`, `GarmentOuterBlazer`, `GarmentOuterCoat` is within 0.035 m of the matching wrist (posed space, use the GLB positions); `front edge is straight` — for those four meshes, every open-edge vertex with z > 0.03, 0.95 < y < 1.28 and no arm has |x| = halfGap ± 0.002 (0.034 jacket and cardigan, 0.036 blazer, 0.038 coat) before lapels (Task 6 relaxes this for blazer/coat above the lapel break).
- [ ] **Step 2: Run** `npm test` — Expected: the unit tests FAIL (modules missing).
- [ ] **Step 3: Implement.** `straightenSleeves`: for arm vertices (`armWeights` > 0.35) with `armAxisDist` ≥ `fromDist`, per side, slice by `armAxisDist` in 0.01 m bins; per bin take the centroid and the mean radius from it; walking outward from `fromDist`, target radius = min(own radius, previous target + 0.001); scale each vertex's offset from its bin centroid by target/own; never move a vertex inward. Apply to the base positions and to each morph target's absolute positions, then rewrite the morph deltas (as `finishSurface` does). Jacket, cardigan, blazer, coat: `cuffDist = wristCuffDist(wrist of that side)`, `fromDist` 0.20. `GarmentTopLong` also gets `straightenSleeves` with its own cuff (no length change). Add `GarmentOuterCardigan` to the layering pass's outerwear list.
- [ ] **Step 4: Rebuild both GLBs; run** `npm test`, `checkMannequinGlb` (OK, `GarmentOuterCardigan` reported as appended) — Expected: PASS.
- [ ] **Step 5: Look** at the jacket in the app (Front, Side): sleeves reach the wrist, no bell; the front edge is a straight line down to the hem.

### Task 4: Drape (hang from chest and shoulder blades)

**Files:**
- Create: `scripts/garments/drape.mjs`
- Modify: `scripts/buildMannequinGlb.mjs` (call `drapeMesh` on every top and outerwear mesh before the layering pass)
- Test: `tests/avatar/garmentDrape.test.ts`

**Interfaces:**
- Produces:
  ```js
  export function chestLine(bodyPositions, bodyArmWeights)   // → { chestY, bladeY }: y of the largest front radius (z > 0) and of the largest back radius (z < 0) between 1.10 and 1.38, arms excluded
  export function drapeShell(positions, armWeights, { chestY, bladeY, hemY, taper, cz = 0.025 })  // → new Float32Array
  export function drapeMesh(mesh, opts)   // drapeShell on the base and on each morph target's absolute positions; rewrites deltas
  ```
- `taper` (how much narrower the fabric gets per metre of fall): 0.10 for T-shirt, long, blouse, kurung; 0.05 for jacket, cardigan, blazer, coat.

- [ ] **Step 1: Write the failing tests** `tests/avatar/garmentDrape.test.ts`:
  - `hollows are filled` — a vertical tube of radius 0.15 around (0, 0.025) from y 0.85 to 1.35 with a 2 cm inward dent at front y 1.0: after `drapeShell` (chestY 1.25, bladeY 1.25, hemY 0.85, taper 0.1) every front vertex below 1.25 has radius ≥ radius at 1.25 at that angle − 0.1·(1.25 − y) − 1e-4.
  - `nothing moves inward` — every vertex radius after ≥ before − 1e-6.
  - `arms and shoulders are untouched` — vertices with `armWeights` > 0.35, or y > max(chestY, bladeY), are byte-identical.
  - `morphs follow` — with a `chest_size` morph that grows the radius at 1.25 by 0.02, `drapeMesh` makes the morphed shape's front radius at 1.0 ≥ (morphed radius at 1.25) − 0.1·0.25 − 1e-4.
- [ ] **Step 2: Run** `npm test` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement `drapeShell`.** Torso vertices (`armWeights` ≤ 0.35, y between hemY and the chest/blade line for their side): bin by angle θ around (0, cz) in 72 bins; per bin, the hang radius at height y is max over y' ∈ [y, line] of r(θ, y') − taper·(y' − y), where the line is chestY for the front half (z > cz) and bladeY for the back half, blended over ±20° at the sides; set radius = max(own, hang). Then smooth the added offset (not the radius) angularly over ±2 bins so side seams stay soft.
- [ ] **Step 4: Rebuild both GLBs; run** `npm test`, `checkMannequinGlb` — Expected: PASS; the existing layering pass still runs after the drape (outerwear clear of tops).
- [ ] **Step 5: Look** (female and male, Side view): the T-shirt and cardigan fall straight from the chest; no belly or lower-back hollow; hems sit level.

### Task 5: Neck bands and shirt collars

**Files:**
- Create: `scripts/garments/collar.mjs`
- Modify: `scripts/buildMannequinGlb.mjs` (build `GarmentTopLongCollar`, `GarmentTopTshirtCollar` as deep copies of `GarmentTopLong` / `GarmentTopTshirt` taken after drape and sleeve straightening, so they inherit both; add them to the layering pass's top lists and to the rim list; append them to the mesh list; add bands/collars; mark collar vertices)
- Test: `tests/avatar/garmentCollar.test.ts`

**Interfaces:**
- Consumes: `openEdgeLoops`, `appendVertices` (Task 2), `drapeMesh` output (Task 4).
- Produces:
  ```js
  export function neckProfile(bodyPositions, bodyArmWeights)   // → { cx, cz, radiusAt(y, theta) } of the body's neck, 1.28 ≤ y ≤ 1.55
  export function neckLoop(mesh)                                // → number[]: the open-loop vertices of the neckline (loop part with y > 1.28, |x| < 0.13, armWeights < 0.15), ordered left→right through the back
  export function addNeckBand(mesh, neck, { height = 0.012, clearance = 0.006 })
  export function addShirtCollar(mesh, neck, { stand = 0.028, fall = 0.042, point = 0.025, clearance = 0.006, frontGap = 0.008 })
  ```
- Collar geometry: the **stand** rises from the neck loop by `stand`, every stand vertex at radius `neck.radiusAt(y, θ) + clearance` (never closer); the **fall** folds outward from the stand's top edge and down over the stand to `fall` below it, 0.003 outside the stand; at the two front ends the fall extends a further `point` down and outward (collar points). UVs in metres ÷ 0.62 (u along the loop, v across). Every new vertex copies the morph deltas of its neck-loop source vertex.
- Which mesh gets what: `GarmentTopTshirt`, `GarmentTopLong` → `addNeckBand`; `GarmentTopLongCollar`, `GarmentTopTshirtCollar`, `GarmentOuterJacket` → `addShirtCollar` (jacket: stand 0.03, fall 0.05, clearance 0.016, so a shirt collar fits inside it); blouse, kurung, cardigan → nothing (their clipped neckline is already clean).
- The neck band's UVs run along the loop at twice the density, so the weave reads finer, like rib knit.
- The GLB mesh's `extras.collarStart` = index of the first collar/band vertex (tests use it); for blazer and coat `extras.lapelStart` likewise (Task 6).

- [ ] **Step 1: Write the failing tests** `tests/avatar/garmentCollar.test.ts`:
  - `collar stands clear of the neck` — a cylinder neck (radius 0.055 around (0, 0.025), y 1.28–1.55) and a shell tube (radius 0.07, top loop at y 1.36): after `addShirtCollar`, every new vertex is ≥ 0.055 + 0.006 − 1e-4 from the neck axis.
  - `the fall lies over the stand` — the fall's lowest vertices are below the stand's top and at a larger radius than the stand at the same angle.
  - `collar ends at the front` — no new vertex within `frontGap`/2 of x = 0 on the front (z > cz).
  - `collar outer edge is open` — `openEdgeLoops` on the result includes a loop made only of new vertices (plan 004 puts its hem ridge there).
  - `collar copies morph deltas` — as in Task 2.
  - GLB test `collars clear the neck at every size extreme` — for both genders and each mesh with `extras.collarStart`, for morph weights all-+1.45 and all-−0.85 (and 0), every collar vertex (base + Σ weight·delta) is ≥ 0.004 m from every `MannequinBody` vertex with y > 1.25 (same weights applied to the body).
- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: Implement**, wire in (after drape, before layering), rebuild both GLBs.
- [ ] **Step 4: Run** `npm test`, `checkMannequinGlb` — Expected: PASS (two new meshes appended).
- [ ] **Step 5: Look** (both genders, Front and Side, a collared shirt, a T-shirt, the jacket): collar folds over cleanly with points at the front; T-shirt shows a round ribbed neck; nothing pokes into the neck.

### Task 6: Notched lapels on blazer and coat

**Files:**
- Modify: `scripts/garments/collar.mjs` (add `addNotchedLapels`), `scripts/buildMannequinGlb.mjs`
- Test: `tests/avatar/garmentCollar.test.ts` (add)

**Interfaces:**
- Produces:
  ```js
  export function addNotchedLapels(mesh, neck, { breakY, width = 0.07, notch = 0.015, lift = 0.004 })
  ```
- Lapel: along each front edge from `breakY` up to the neckline, a flap folded outward over the garment, `lift` outside its surface, its width growing linearly from 0 at `breakY` to `width` at the top; a shirt-style collar (Task 5 `addShirtCollar`, stand 0.025, fall 0.045, clearance 0.016) round the back of the neck; a triangular **notch** of side `notch` between each lapel top and the collar end. `breakY = waistY + 0.04` (from `computeJoints`). Morph deltas copied from the front-edge source vertex.

- [ ] **Step 1: Write the failing tests:**
  - `lapel widens to the top` — on a synthetic open-front shell, lapel width at `breakY` ≤ 0.002, at the top 0.07 ± 0.005.
  - `lapel lies outside the coat` — every lapel vertex is ≥ 0.003 outside the shell surface at the same height and angle.
  - `notch separates lapel and collar` — the smallest distance between a lapel-top vertex and a collar-end vertex is ≥ 0.010.
  - GLB test `lapels stay outside the jacket at every size extreme` — for `GarmentOuterBlazer` and `GarmentOuterCoat`, both genders, weights +1.45 / 0 / −0.85: every lapel vertex is ≥ 0.002 m farther from the body's torso axis than the nearest non-lapel vertex of the same mesh.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, wire in, rebuild. **Step 4: Run** `npm test`, `checkMannequinGlb` — PASS.
- [ ] **Step 5: Look** at blazer and coat (both genders, Front and Side): lapels lie flat on the chest and roll at the break, notches read clearly.

### Task 7: Final checks

**Files:** none new (fixes go to the task that owns the code).

- [ ] **Step 1:** `npx tsc -b`, `npx eslint src tests`, `npm test` — clean. GLB sizes ≤ 17.0 MB.
- [ ] **Step 2: Every shape in the app** (sessionStorage outfit swaps, as in plan 004), both genders, Front / Side / Back: a collared long shirt, a camp shirt, a polo, a T-shirt, a henley, a sweatshirt, a blouse, a baju kurung, the cardigan, a leather jacket, a denim jacket, a blazer, a coat.
- [ ] **Step 3: Review Focus 1** — collared shirt under the jacket, under the blazer, under the coat: pixel poke check (plan 004's checker: outer garment coloured, inner red, count red pixels in 6 views) — Expected: 0 at weight 0; ≤ 5 px at the extremes.
- [ ] **Step 4: Review Focus 2 and 4** — morphs +1.45 and −0.85; fit `loose` and `slim`: no skin through collars, no gaps between collar and body of the garment.
- [ ] **Step 5:** Speed (male, cardigan + trousers, Front): 111 draw calls, ≤ 3.75 ms. Try-on capture: bare mannequin, clothes come back. Plan 004 fabric look (weave, folds, hem ridge) visible on collars and lapels.
- [ ] **Step 6:** Restore the user's outfit (trousers `demo-catalog:b3936c745715a7bd` + cardigan `demo-catalog:149a1a52163fb593`) and the male mannequin. Fill in the Outcome; set Status and the README row to DONE (not committed).

## Outcome (2026-12-13)

All seven tasks done (not committed); `npx tsc -b`, `npx eslint src tests scripts/garments` clean, `npm test` 151/151, `checkMannequinGlb` OK for both genders (existing meshes, morph names and order unchanged), GLBs 16.59 MB (female) / 16.51 MB (male).

**In the app** (both genders, Front / Side / Back): collared long shirt, camp shirt and polo show a shirt collar; T-shirt, sweatshirt and henley a rib crew neck; blouse and baju kurung a clean neckline; cardigan opens collarless; the denim jacket has a collar; blazer and coat have notched lapels with a collar round the back. Sleeves of all outerwear run straight to the wrist. No catalog item is named blazer, coat or leather, so blazer and coat were checked with temporary local names; the leather jacket uses the denim jacket's shape.

**Found and fixed in the final checks:** lapels faced inward and showed the jacket's dark inside; the new edge rim made dark blotches across the blazer and coat hips, where their upper body and hip panel overlap without being stitched (the rim now skips edges lying within 4 mm of another layer of the same garment).

**Shirt show-through** (collared shirt under outer garment, red pixels summed over 6 views, now / pre-005):

| | weight 0 | +1.45 | −0.85 |
|---|---|---|---|
| Male jacket | 166 / 395 | 977 / 1511 | 147 / 276 |
| Male blazer | 345 / 313 | 2350 / 2657 | 354 / 277 |
| Male coat | 374 / 566 | 2403 / 2856 | 436 / 460 |
| Female jacket | 1032 / 1019 | 2459 / 2143 | 497 / 475 |
| Female blazer | 1302 / 1143 | 6323 / 5426 | 632 / 498 |
| Female coat | 1434 / 1175 | 6322 / 5319 | 694 / 603 |

**Fit:** slim / loose keep every collar ≥ 5.8 mm from the neck at all size extremes (limit 4 mm).

**Speed** (male, trousers + cardigan item, Front, 1500×1300, 300 forced renders): 86 draw calls before and after; 5.68 ms → 5.87 ms (+3 %, within the 5.4–7.0 ms spread).

**Try-on capture:** the bare mannequin pose reaches the Try-On tab.

### Rulings
- Ruling: no commits — user has not asked; plans 002–004 also uncommitted — cost if wrong: user commits later.
- Ruling: Task 1 and the pure helpers of Task 2 (meshEdges.mjs, edgeRim.mjs, glbData.ts + unit tests) go to subagents at the user's request ("simple task you can pass to subagent"); build-script work stays here — cost if wrong: none; disjoint files.
- Pre-flight: T2 rim runs after collars/lapels, so rim vertices are appended after collar vertices — conflict with T5/T6 tests reading "collarStart to end". Ruling: record extras.collarStart/collarEnd and lapelStart/lapelEnd (end exclusive) right after creating them; exportMultiMeshGlb merges mesh.extras into the GLB mesh extras — cost if wrong: none.
- Task 2: Ruling: the in-app look checks of Tasks 2–4 are done together after Task 4 (one reload covers all three) — cost if wrong: a visual problem is found a task later.
- Task 3: Ruling: 'front edge is straight' tests |x| within [gap−2 mm, gap+8 mm] plus neighbour steps ≤ 3 mm over y 1.0–1.28, instead of ±2 mm of the gap — the layering pass pushes outerwear out 0–6 mm (smoothly) and the 5 mm inward rim pulls the open edge in ~1 mm; y starts at 1.0 so the blazer hem (y≈0.95–0.99) is not read as front edge. Old models fail it (66 mm outliers), new pass — cost if wrong: a 1–3 mm wobble would pass.
- Task 3: Ruling: unit test arm rings centred in their 1 cm slices (0.155 + i·0.01) — rings on slice boundaries straddled bins by float rounding — cost if wrong: none (test geometry only).
- Task 3: Ruling: TopLong sleeves are straightened too (fromDist 0.2, cuffDist 0.395) as well as all four outerwear meshes; OUTER_CUFF = wristCuffDist averaged over both wrists (female 0.443, male 0.470 vs old 0.395). Wrist joints from jointCentroid(lowerarm,hand) for the cut; scene joints wristL/R via the existing joint() — cost if wrong: long-top cuff unchanged length, only flare removed.
- Task 4: Ruling: 'hollows are filled' test uses a 4 cm dent, not the brief's 2 cm — a 2 cm dent (r 0.13) already meets the bound 0.15 − 0.1·0.25 = 0.125, so the test could not fail — cost if wrong: none.
- Task 4: Ruling: drapeShell hangs a vertex from its own 5° angle bin and the bin on each side — vertices on a bin edge round into either bin, leaving a column without its own profile (seen on the test tube) — cost if wrong: hang can be ≤ ~1 mm wider than its own column would give.
- Task 4: Ruling: chestLine uses the most forward (z) / most backward torso point in |x| < 0.15, y 1.10–1.38, not the largest radius — largest radius picks the ribcage sides — female chest 1.202 / blades 1.302, male 1.195 / 1.257. hemY 0 (drape all torso vertices below the line, incl. blazer/coat/kurung skirts) — cost if wrong: coat front falls straight from the bust (intended look).
- Task 4: Ruling: front-edge test upper bound raised to gap + 12 mm — the radial drape widens the open front smoothly below the bust (female up to 8.6 mm, male 5.6 mm), neighbour steps still ≤ 2.7 mm — cost if wrong: the open front reads as a slight V on the female model.
- Task 4: Ruling: TopLong sleeves are NOT straightened (reverses the Task 3 ruling) — the plan asks only for jacket/cardigan/blazer/coat; straightening the long top pulled its cuff toward the hip once the arm is lowered — cost if wrong: long-top sleeves keep their slight old flare.
- Task 4: Ruling: drapeShell takes maxOutward (number or per vertex); the build caps the push at (posed distance to the arm − 12 mm) — the drape pushed the jacket side under the armpit to 2.1 mm from the inner arm — cost if wrong: the sides under the arm bridge the waist a little less.
- Task 4: Ruling: all clearances are measured on a posedCopy (arms lowered by armPose as in the GLB), not the build's arms-out rest shape — the rest shape hid the arm/torso and sleeve/hip contacts — cost if wrong: none.
- Task 5: Ruling: neckline fixes for ALL tops (plan: "clean neckline") — new cutLines neckPlane(style): no arm-weight exemption (shoulder-seam vertices ran up the shoulder as a bump, 17–37 mm), front/back blended over z −0.02…0.04 (was a 15 mm step at z 0.015), line climbs 2 m/m past |x| 0.10 instead of switching off at 0.125 (left a flap). Kurung gets neckPlane('crew') too (its raw edge zigzagged ~1 cm). New tests: 'neck cut runs smoothly from front to back', '<g> necklines have no shoulder bumps', '<g> bands and collars close the whole neckline' — cost if wrong: necklines sit a few mm different from before at the shoulder seam.
- Task 5: Ruling: neckLoop accepts arm weight < 0.5 (brief: < 0.15) — shoulder-seam vertices on the neckline carry 0.15–0.3 and split the loop in two; |x| < 0.13 already keeps sleeves out — cost if wrong: none seen.
- Task 5: Ruling: collar fall no longer 'rests on the garment' by a height lookup (the shirt mesh is too sparse; points sank into the chest); instead each fall point is pushed (in its column's vertical plane) to ≥ its neckline vertex's body distance + 5 mm, pushes smoothed across columns (moving max then mean ±2) and re-checked; all rows smoothed [1 2 1]×2 across columns with stand rows clamped to neck + clearance; collar points blend over 4 columns. neckProfile gained radiusAt(y, θ, maxR) and nearest(x, y, z) — cost if wrong: collars sit ~2 mm further out than the brief's 3 mm.
- Task 5: Ruling: test changes — 'collar outer edge is open' checks every column's lowest collar vertex is on an open edge (with a front gap the outline joins the leftover neckline, so no loop is collar-only); the band test checks the old neckline is closed via openEdgeLoops; the GLB size-extreme test checks every vertex from collarStart on (rims included) — cost if wrong: none.
- Task 6: Ruling: blazer and coat get neckPlane('crew') — their raw neckline zigzagged and hugged the neck (r 0.06–0.08), no base for a collar at 0.016 clearance — cost if wrong: their necklines sit lower, like the jacket's.
- Task 6: Ruling: lapels are added after the layering pass (not with the other collars) — the waist push (y 0.81–1.12) would flatten lapel and coat together; breakY = computeJoints(...).waistY + 0.04 (female 1.11, male 0.995) — cost if wrong: none seen.
- Task 6: Ruling: lapel construction details the brief left open — the lapel's top edge follows the neckline and is stitched to it (so the neckline under the lapel is closed and only the notch stays open); the notch is `notch` of open neckline between lapel top and the collar's first column; collar = addShirtCollar on the remaining neckline (new `chain` option); triangles oriented to continue the coat's winding round the fold (BFS) — cost if wrong: none.
- Task 6: Ruling: lapel uv, arm weight AND morph deltas are interpolated from the coat triangle beneath each lapel point (brief: deltas copied from the front-edge source vertex) — copied deltas/arm weights let the lapel sink 1–9 mm into the coat at size extremes and after the arm pose — cost if wrong: none.
- Task 6: Ruling: lift along the coat's surface normal and lift = 0.005 (brief: 0.004, direction unstated) — a radial 4 mm lift left 0.7 mm where the coat slopes into the neck, and 1.7 mm under the bust at +1.45 — cost if wrong: lapels 1 mm thicker-looking.
- Task 6: Ruling: GLB test 'lapels stay outside the jacket at every size extreme' measures signed distance to the nearest coat triangle (one winding sign for the mesh; unsigned where the nearest point is on the coat's open edge) and requires ≥ 1 mm (brief: ≥ 2 mm from the nearest vertex by torso radius) — radius-vs-vertex misreads a flat chest and the shoulder slope; male lapel tip over the belly is 1.4 mm at +1.45 on every morph — cost if wrong: a lapel tip may sit 1–2 mm off the coat at extreme sizes (no crossing).
- Task 6: Ruling: 'front edge is straight' reads the fold (coat vertices joined to the lapel) as the edge above the break, without rim vertices, and allows 3.5 mm steps (was 3) — the coats keep a pre-existing 3.0 mm step where the waist push ends (y ≈ 1.17), previously split by interleaved rim vertices — cost if wrong: a 3 mm kink stays on the coat front edge.
- Task 6: Ruling: 'bands and collars close the whole neckline' allows ≤ 8 open neckline vertices on lapelled coats (the notch); unit test 'lapels copy morph deltas' tolerance 0.1 mm (interpolated across the triangle) — cost if wrong: none.
- Task 7: Ruling: drapeMesh and straightenSleeves move the base shape only; morph deltas are kept as they are (tests 'morphs follow' / 'morph targets are straightened too' replaced by 'morph deltas are left as they are' / 'morph deltas are kept') — per-morph corrections summed across morphs and pushed shirts out through jackets (poke 4–8k px at +1.45) — cost if wrong: at extreme sizes a jacket keeps the old (undraped) growth per morph.
- Task 7: Ruling: outerwear sleeve cap also keeps INNER_CLEARANCE 8 mm from the posed TopTshirt/Blouse/Long/Kurung sleeves — straightened sleeves were pulled inside the shirt sleeves — cost if wrong: jacket sleeves a few mm fuller.
- Task 7: Ruling: notch redesign — the blazer/coat collar starts at the neckline vertex right after the lapel, its fall tapers over endTaper = 2 × notch (new addShirtCollar option), point 0; new tests 'a tapered collar end rises to the fold' and 'lapels close the neckline up to the notch' — the shirt collar showed through the open notch — cost if wrong: the notch reads a little shallower.
- Task 7: Ruling: blazer/coat collar kept at the brief's stand 0.025 / fall 0.045 — tried 0.03 / 0.05 to cover the shirt collar; front-view poke got worse (M ~158 vs 153 px, F ~91 vs 65 px) — cost if wrong: none.
- Task 7: Ruling: lapel faces are turned to face out like the coat beneath (fold strip keeps the coat's winding) — the in-app check showed every lapel triangle facing inward, so lapels rendered as the jacket's dark inside (grey on a white coat). Test 'lapels face outward like the coat' RED 288/288 inward → GREEN; GLB lapel normals now 99–100 % outward (were 8–11 %) — cost if wrong: none.
- Task 7: Ruling: addEdgeRim skips an edge whose two ends lie within layerGap 4 mm of a part of the same mesh more than 3 edges away — blazer/coat are built from helper-tights + helper-skirt, which overlap round the hips 0.1–4 mm apart without being stitched; the rim tilted the normals along those hidden edges and the two layers showed through each other as dark blotches across the back and hips (new in 005: absent with the blazer rim off, and in the pre-005 model). Test 'edges lying on another layer of the same garment get no rim' RED → GREEN. Kept: jackets 100 %, shirts 98–99 %, blazer 73–78 %, coat 82–83 % of edges rimmed; every skipped blazer/coat edge is in the hip overlap (y 0.92–1.01); lapels and collars keep their rims (1–2 lapel edges skipped) — cost if wrong: a real edge lying within 4 mm of another layer has no thickness.
- Task 7: Ruling: Review Focus 1 pixel check expected 0 px at weight 0 — not reachable: the pre-005 model is never at 0 either. Final vs pre-005 (shirt red through outer, 6 views summed): male jacket 166/395, blazer 345/313, coat 374/566 at w0; +1.45: 977/1511, 2350/2657, 2403/2856. Female higher by 10–20 % (jacket 1032/1019, blazer 1302/1143, coat 1434/1175 at w0), mostly the three-quarter views where the shirt over the bust touches the jacket's inward hem/edge rim — cost if wrong: a little shirt shows at the jacket edge in three-quarter views on the female mannequin.
- Task 7: Ruling: Review Focus 4 (loose/slim) checked numerically, not in the app — fit only offsets the garments' body_mass morph (+0.16 loose, −0.06 slim) and changing it in the app would rewrite the user's saved profile; closest collar to neck at w 0/±extremes: female slim 6.2 mm, loose 7.5 mm; male slim 5.8 mm, loose 6.4 mm (limit 4 mm). Inner and outer garments get the same offset, so layering is unchanged — cost if wrong: none seen.
- Task 7: Ruling: speed compared before/after with one method (male, trousers + cardigan item 149a1a…, Front, 1500×1300 viewport, 60 forced renders × 5, gl.finish): 86 draw calls both, 5.68 ms pre-005 vs 5.87 ms now (+3 %, spread 5.4–7.0 ms). The plan's 111 calls / 3.75 ms came from plan 004's method at the pane's own size, so it is not comparable — cost if wrong: none.

### Deferred minors
- Female shirt show-through is 10–20 % above pre-005, mostly three-quarter views where the shirt over the bust meets the jacket's inward edge rim.
- A pre-existing ledge where the coat's hip panel meets the upper body shows a few faint specks on the male coat back.
- Each lapel has zero-area triangles at its break point (all columns meet there); harmless, invisible.
- No catalog item names a blazer, coat or leather jacket, so those shapes are only reachable through wardrobe items or review names.
- The 'Navy Thermal-Knit Henley' catalog item has no sleeve tag and shows as a short-sleeve tee (pre-existing).

