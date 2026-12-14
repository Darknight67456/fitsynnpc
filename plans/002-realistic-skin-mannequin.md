# 002 — Realistic-skin mannequin in 3D Mannequin Studio

- **Written against:** commit `1d779a4` (branch `merged`, repo `D:\Workshop2\FitSync_Merged`)
- **Area:** `scripts/buildMannequinGlb.mjs`, new `scripts/blender/`, `public/models/`, `public/textures/skin/`,
  `src/modules/avatar/`, `src/modules/profile/`, `src/types.ts`, `supabase/migrations/`
- **Tools:** Blender 5.3.1 at `D:\Blender\blender.exe` (run headless with `-b -P`), Node, the app's dev server
- **Status:** DONE except applying the Supabase migration (see "Outcome" at the end)

## Decisions already made (with the user, 2026-12-12)

| Question | Answer |
|---|---|
| Where should it look better? | In the web app (live GLB with the 5 size morphs and all garments still working) |
| What look? | Realistic human skin (not a white fibreglass store mannequin) |
| Which models? | Female and male |
| Head | Soft face: subtle nose and lips; no brows or hair. Eyes: first closed, later changed to open eyes with eyeballs (see Outcome) |
| Skin colour | New skin tone setting (light / medium / tan / deep), combined with the existing undertone |

## What is there today (checked in Blender, 2026-12-12)

| # | Finding | Evidence |
|---|---|---|
| 1 | `MannequinBody` is 45,878 verts / 91,752 tris with shape keys `chest_size, waist_size, hip_size, shoulder_width, body_mass`. The 19 garment meshes carry the same 5 keys. | glTF import of `public/models/fashion-mannequin.glb` |
| 2 | **The body has no usable UVs**: every UV is `(0, 1)`. No texture can be mapped onto it. `subdivideBody()` drops UVs; the head UVs from `buildPristineMannequinHead` are a cylinder projection. | UV min = max = `(0,1)` over all 275,256 loops |
| 3 | The material is a flat `MeshStandardMaterial` (ivory, roughness 0.47) with no maps. | `FashionMannequinModel.tsx`, `mannequinMaterials.ts` |
| 4 | The face is flattened on purpose (nose/mouth/eye "decr" targets at 0.65–0.95) and then the whole head is replaced by a sculpted egg head. | `buildMannequinGlb.mjs:1625-1658` |
| 5 | Visible surface defects in a studio render: a dented patch on the left outer thigh, lumpy neck/head weld, uneven breast surface, claw-like fingers. | Blender EEVEE render of the current GLB |
| 6 | The GLB is regenerated from scratch by `buildMannequinGlb.mjs`, so hand edits in Blender would be lost on the next build. | script header |

## Approach

Keep `buildMannequinGlb.mjs` as the source of geometry, morphs and garments. Add one **Blender
post-process script** that runs after it, so the result is reproducible from the command line:

```
node scripts/buildMannequinGlb.mjs                       → public/models/fashion-mannequin.glb (raw)
D:\Blender\blender.exe -b -P scripts/blender/refine_mannequin.py -- female
                                                          → same file, refined body + UVs
```

Skin textures are baked once in Blender and saved as **separate shared files** in
`public/textures/skin/` (not embedded), so female and male share them and the browser caches them.
This works because both bodies come from the same MakeHuman HM08 mesh, so they can share one UV layout.

Only `MannequinBody` is changed. Garment meshes, mesh names, morph names and morph order stay exactly
as they are (`GarmentMesh.tsx` and `mannequinMorphs.ts` depend on them).

## Steps (in order — each has its own check)

Run commands from `D:\Workshop2\FitSync_Merged`. Frontend checks: `npx tsc -b`, `npx eslint src`,
`npm test` — expected: no new errors. Keep the current GLBs as `*.pre-002.glb` until step 9 passes.

### Step 1 — Soft face instead of the egg head (build script)

In `buildMannequinGlb.mjs`, behind `MANNEQUIN_FACE=soft` (default `soft`, `faceless` keeps today's output):
- lower the face-flattening weights (start: nose 0.35, mouth 0.35, eye push 0.25, eye scale 0.3);
- skip `buildPristineMannequinHead` and keep the MakeHuman head (it has ears and proper UVs);
- close the eye openings: fill each eye hole and pull the patch to a gently closed-lid shape.

**Check:** build both genders; import in Blender; render front, ¾ and side of the head. The face must read as
calm and human, with no holes, spikes or sharp creases. If closing the eyes looks bad after two tries, fall
back to `faceless` + a sculpted soft nose/lip relief in step 3, and note it here.

### Step 2 — Keep the MakeHuman UVs through subdivision (build script)

Carry the `vt` UVs of `base.obj` through `subdivideBody()`: average UVs of the edge and face points
together with positions, and keep seams split (weld by position *and* UV, not position only).

**Check:** in Blender, the body's UV map has the MakeHuman layout (the body unwrapped in one atlas, values
across 0–1, not all at `(0,1)`). A checker texture shows no stretching on the torso, face or hands.
Fallback if this is hard in JS: in step 3, transfer UVs from `base.obj` with a Data Transfer modifier
(nearest face, interpolated), then fix the seams by hand.

### Step 3 — Blender refine script: clean the surface without breaking morphs

New `scripts/blender/refine_mannequin.py` (args: `female|male`):
1. Import the GLB, select `MannequinBody` only.
2. Save every shape key as a delta (`key - basis`) with numpy.
3. Smooth the basis only in masked areas (vertex groups built from position: left/right thigh patch, neck
   weld, breast surface; Laplacian/Corrective-Smooth-style, a few iterations). Also mirror the basis
   left-to-right so both sides match.
4. Rebuild each key as `new basis + saved delta`, so the 5 morphs still move the body the same amount.
5. Export glTF binary with every mesh, the same names and shape keys, normals and UVs; no modifiers
   applied that change the vertex count.

**Check:** a script (`scripts/blender/check_glb.py`) prints, for the old and the new GLB: mesh names,
morph names in order, vertex counts and bounding boxes. Names and order are identical; the body bounding box
changes by < 5 mm. In Blender, set each morph to its min and max: no spikes or tears. Before and after renders
show the thigh dent and neck lumps gone.

### Step 4 — Bake the skin textures (Blender, once)

New `scripts/blender/bake_skin.py`: build a procedural skin material on the HM08 UVs and bake 2048 px maps:
- `skin_albedo.webp`: a **neutral light** skin with subtle redness on cheeks, knees, elbows and knuckles,
  slightly darker lips, nails and areolae (masks painted from the UV regions). The tone is set in the app.
- `skin_normal.webp`: pores and fine wrinkles (knuckles, elbows, neck) from layered noise, plus any
  surface detail from step 3.
- `skin_orm.webp`: R = baked ambient occlusion, G = roughness (oilier T-zone, matte limbs), B = 0.

Write the maps to `public/textures/skin/`. If a ready-made skin is used instead, it must be CC0/CC-BY with
the licence recorded in `public/textures/skin/LICENSE.md`.

**Check:** total < 3 MB for the three files. A Cycles close-up render (face, hand, knee) looks like skin at
the distance of the app's camera, with no visible seams at the UV islands.

### Step 5 — Skin tone setting

- `src/types.ts`: add `skin_tone?: 'light' | 'medium' | 'tan' | 'deep'` to `BodyProfile`.
- `avatarMeasurements.ts` `sanitizeBodyProfile`: default `'medium'`.
- `BodyProfileForm.tsx`: a "Skin tone" select next to "Skin undertone".
- `useBodyProfile.ts`: read and write the field.
- New migration `supabase/migrations/2026121200xxxx_body_profiles_skin_tone.sql` (+ `.rollback.sql`):
  `alter table public.body_profiles add column if not exists skin_tone text not null default 'medium'
  check (skin_tone in ('light','medium','tan','deep'));`. Additive only, applied by the maintainer.
- Until the migration is applied, saving must not fail: if Supabase reports the column is missing, retry the
  upsert without `skin_tone` and keep the choice in memory for the session.

**Check:** `npm test` gets a new test for `sanitizeBodyProfile` (missing, valid and invalid `skin_tone`).
The form saves with and without the column.

### Step 6 — Skin material in the app

- `mannequinMaterials.ts`: `getMannequinMaterialConfig(undertone, tone)` returns a tint colour (4 tones × 3
  undertones table), roughness, `sheen` (0.25, soft peach-fuzz highlight) and `sheenColor`.
- `FashionMannequinModel.tsx`: `MeshPhysicalMaterial` with `map` (albedo, sRGB), `normalMap`
  (`normalScale` 0.6), `aoMap` + `roughnessMap` from `skin_orm`, `color` = the tint. Load textures with
  drei `useTexture`, `flipY = false` (glTF UVs). Use `FrontSide`, since the body is closed.
- Soft light falloff ("fake subsurface"): in `onBeforeCompile`, wrap the diffuse term
  (`max(dot(N,L) + w, 0) / (1 + w)` with `w = 0.35`) and tint the terminator slightly red. Keep it behind
  one constant so it can be switched off.

**Check:** all 12 tone/undertone combinations render without banding; deep tones are not grey and light
tones are not pink. Garments still sit on the body for all garments at morph extremes (no new skin poke-through).

### Step 7 — Lighting tuned for skin

In `Avatar3D.tsx`: raise `Environment resolution` to 256, lower `ambientLight` (skin looks plastic in flat
fill), enable shadows on the key light (`castShadow`, 2048 map, small `bias`) so the body shadows itself, and
confirm the canvas uses ACES Filmic tone mapping (the r3f default).

**Check:** front, side and back views in the browser show a clear key light / soft fill and a natural
shadow under the chin and arms.

### Step 8 — Male model

Run steps 1–4 for `MANNEQUIN_GENDER=male` (the step-4 textures are shared, so no new bake unless the male
UV regions differ). Check `GENDER_BASELINE.male` in `mannequinMorphs.ts` still matches the male body after step 3.

**Check:** same checks as steps 1 and 3 on `fashion-mannequin-male.glb`; Female / Male toggle in the app
switches cleanly.

### Step 9 — Verify in the app and clean up

- `npm run dev`, open 3D Mannequin Studio: Front / Side / Back / Rotate, Female / Male, each garment type,
  "Edit measurements" with extreme values, "Use this pose for Try-On".
- Performance: GLB size within +15 % of today (≈ 12.7 MB / 13.0 MB); 60 fps on the laptop; first load
  time noted before and after.
- Try-On: the captured pose image now shows skin instead of ivory. Run one try-on and check the AI result
  is not worse (if it is, add a "studio ivory" option that uses the old material for the capture only).
- Delete the `*.pre-002.glb` files, copy the new GLBs to `dist` only through `npm run build`, update
  `plans/README.md`.

## Out of scope

- Re-posing the body or fixing finger shapes beyond smoothing (would need a rig and poses).
- Eyes, eyebrows, lashes, hair.
- Changing garment meshes or the garment fit logic.

## Risks

| Risk | Mitigation |
|---|---|
| Closing the MakeHuman eye holes looks odd | Fallback in step 1 (faceless + soft relief) |
| Blender's glTF export splits vertices on UV seams and changes the vertex count | Harmless to the app (garments are separate meshes); `check_glb.py` confirms names and morphs only |
| Realistic skin on a pose image changes the AI try-on output | Step 9 check, "studio ivory" capture option as fallback |
| Migration not yet applied in Supabase | Step 5 retry-without-column path |

## Outcome (2026-12-12)

What was built differs from the steps above in these places:

- **Step 1:** the MakeHuman head turned out to be closed (no eye holes), so nothing is filled. The eyes are
  closed by rotating the upper and lower lids around each eyeball (`closeEyelids`, like the MakeHuman blink
  bones). `MANNEQUIN_FACE=faceless` still builds the old egg head.
- **Step 2:** done in JS as planned: UVs are interpolated per source triangle and vertices split at seams.
- **Step 3:** no Blender smoothing pass. The "thigh dent" and "shoulder speckles" were EEVEE shadow noise; a
  Cycles render of the body is clean. `scripts/checkMannequinGlb.mjs old.glb new.glb` is the layout check.
- **Step 4:** region masks come from MakeHuman targets and rig weights painted on `base.obj` (same UV
  layout), not hand-painted. Gaps between UV islands are filled (pull-push) so mipmaps show no seams.
- **Step 7:** the key light moved higher and more frontal: from the side it cast a hand-shaped shadow on the
  thighs.
- **Eyes (added after the plan, at the user's request):** the face now has open eyes by default
  (`MANNEQUIN_FACE=eyes`; `closed` keeps the shut lids, `faceless` the egg head). A new mesh `MannequinEyes`
  is appended after the garments: one smooth eyeball per eye, placed and sized like the MakeHuman helper eye,
  with a slight corneal bulge and a front planar UV. `scripts/blender/bake_eyes.py` paints the iris, pupil and
  sclera into `public/textures/skin/eye_albedo.webp`; the app draws it with a glossy clear-coat material and the
  same five morphs. The skin bake keeps the eyeballs in the scene so the sockets get the right occlusion.

Rebuild everything:

```
node scripts/buildMannequinGlb.mjs
MANNEQUIN_GENDER=male node scripts/buildMannequinGlb.mjs
D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_eyes.py -- --out public/textures/skin
D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_skin.py -- --glb public/models/fashion-mannequin.glb --out public/textures/skin
```

Still open: apply `supabase/migrations/20261212000100_body_profiles_skin_tone.sql` (until then the skin tone
is not saved, everything else is). The try-on capture was not compared against the old ivory capture.
