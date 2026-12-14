# Plan 007: Bentuk dress ikut jenis

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Setiap dress dalam Studio 3D dipaparkan dengan bentuk ikut jenisnya. Ini meliputi mini, qipao (pendek dan panjang), halter, one-shoulder, kain lehenga, dan dupatta.

**Architecture:**
- Mesh baru dibina dalam `scripts/buildMannequinGlb.mjs` daripada rangka helper yang sama dengan `GarmentDressMidi` dan `GarmentDressMaxi`. Yang berbeza ialah:
  - set muka (faces)
  - parameter `transformSkirtVertex`
  - `clipPlanes`
  - kolar (`scripts/garments/collar.mjs`)
- Hanya dupatta yang disimulasi dalam Blender, sama macam pallu sari. Ia dibaca semula melalui `clothGarment`.
- App memilih mesh mengikut tag `type:` dan nama item, dalam `src/modules/avatar/garmentShape.ts`.

**Tech Stack:** Node (build script dan `node:test`), three/r3f, Blender 5.3 (`D:\Blender\blender.exe`).

**Spec:** `docs/superpowers/specs/2026-12-14-dress-shapes-design.md`

## Global Constraints
- Mesh sedia ada mesti kekal sama tepat, untuk kedua-dua GLB (perempuan dan lelaki).
  - Semak dengan `node scripts/checkMannequinGlb.mjs <lama> <baru>` (mesti keluar `OK`).
  - Semak juga hash `UNTOUCHED` dalam `tests/avatar/garmentEdges.test.ts`.
- Mesh baru ditambah **selepas** mesh sedia ada dalam GLB. App mencari mesh mengikut nama.
- Setiap mesh baru ada kelima-lima morph badan: `chest_size`, `waist_size`, `hip_size`, `shoulder_width`, `body_mass`.
- Bentuk dress baru dibina untuk perempuan dan lelaki. `GarmentDupatta` hanya untuk perempuan.
- Saiz GLB perempuan bertambah tidak lebih kira-kira 3 MB daripada 17.60 MB.
- Fail baru guna LF. Kekalkan CRLF di mana ia sudah ada.
- Tiada commit atau push kecuali pengguna minta. Langkah "commit" dalam plan ini ditukar kepada "jalankan test dan rekod".
- Sebelum Task 2, simpan backup kedua-dua GLB ke `.cache/pre-007/`.

## Review Focus
1. **Kaki tembus kain qipao yang sempit.** Mannequin berdiri dengan kaki sedikit terbuka. Kain qipao mesti masih membungkus kaki dari depan, sisi dan belakang, termasuk pada `hip_size` dan `body_mass` maksimum. Semak dalam browser (Task 6).
2. **Badan nampak melalui belahan qipao.** Yang nampak cuma kaki di bahagian belahan, bukan lubang ke dalam kain atau tepi yang bergerigi. Test belahan ada dalam Task 3, dan semakan visual dalam Task 6.
3. **Dress berbaju tanpa tag `type:`,** iaitu item wardrobe pengguna dengan nama "Red Cheongsam" atau "Black Halter Dress". Item ini mesti dapat bentuk yang betul. Test ada dalam Task 1.
4. **Model lelaki memakai dress dengan dupatta.** Tiada mesh `GarmentDupatta` dalam model lelaki, jadi app mesti melangkau dupatta tanpa ralat atau objek kosong. Semak dalam Task 6.
5. **Cache GLB lama dalam browser** yang belum ada mesh baru. `availableShape` mesti jatuh balik kepada bentuk lama: qipao kepada maxi atau midi, mini kepada midi, dan seterusnya. Test ada dalam Task 1.

---

### Task 1: Peraturan pemilihan bentuk dalam app

**Files:**
- Modify: `src/modules/avatar/garmentShape.ts`
- Test: `tests/avatar/garmentShape.test.ts`

**Interfaces:**
- Produces, iaitu nama mesh yang dibina oleh Task 2–5:
  - `GarmentDressMini`
  - `GarmentQipao` dan `GarmentQipaoMini`
  - `GarmentDressHalter` (maxi) dan `GarmentDressHalterMidi`
  - `GarmentDressOneShoulder`
  - `GarmentLehengaSkirt`
  - `GarmentDupatta`
- `twoPieceShape(item: Pick<ClothingItem, 'category' | 'tags' | 'name'>)`. Ia kini juga membaca `name`.

- [ ] **Step 1: Tulis test yang gagal** dalam `tests/avatar/garmentShape.test.ts`. Guna helper `item()` yang sedia ada.
  ```ts
  test('dress shapes follow the dress type and name', () => {
    const cases: [string, string[], string][] = [
      ['Sage Jacquard Mini Qipao', ['type:qipao'], 'GarmentQipaoMini'],
      ['Red Jacquard Long Qipao', ['type:qipao'], 'GarmentQipao'],
      ['Pale Blue Brocade Qipao Dress', ['type:qipao'], 'GarmentQipao'],
      ['Red Cheongsam', [], 'GarmentQipao'],
      ['Pink Sweetheart Long-Sleeve Mini Dress', ['type:mini_dress'], 'GarmentDressMini'],
      ['Black Halter Maxi Dress', ['type:maxi_dress'], 'GarmentDressHalter'],
      ['Navy Leaf-Print Halter Dress', ['type:midi_dress'], 'GarmentDressHalterMidi'],
      ['Burgundy One-Shoulder Gown', ['type:maxi_dress'], 'GarmentDressOneShoulder'],
      ['Navy Gingham Swing Dress', ['type:midi_dress'], 'GarmentDressMidi'],
      ['Sage Satin Wrap Gown', ['type:maxi_dress'], 'GarmentDressMaxi'],
    ]
    for (const [name, tags, shape] of cases) assert.equal(garmentShapeFor(item(name, 'dress', tags)), shape, name)
  })

  test('a lehenga has a full skirt, and a dupatta only when the name has one', () => {
    const lehenga = twoPieceShape({ ...item('Lavender Lehenga Choli with Dupatta', 'dress', ['type:lehenga']) })!
    assert.equal(lehenga.lower, 'GarmentLehengaSkirt')
    assert.deepEqual(lehenga.extra, ['GarmentDupatta'])
    assert.deepEqual(twoPieceShape(item('Navy Embroidered Lehenga Choli', 'dress', ['type:lehenga']))!.extra, [])
    assert.deepEqual(twoPieceShape(item('Navy Embroidered Sharara Suit with Dupatta', 'dress', ['type:salwar_kameez']))!.extra, ['GarmentDupatta'])
    assert.deepEqual(twoPieceShape(item('Pink Floral Baju Kurung', 'dress', ['type:baju_kurung']))!.extra, [])
  })

  test('new dress shapes fall back to existing meshes on an old model', () => {
    const old = new Set(['GarmentDressMidi', 'GarmentDressMaxi'])
    assert.equal(availableShape('GarmentQipao', old), 'GarmentDressMaxi')
    assert.equal(availableShape('GarmentQipaoMini', old), 'GarmentDressMidi')
    assert.equal(availableShape('GarmentDressMini', old), 'GarmentDressMidi')
    assert.equal(availableShape('GarmentDressHalter', old), 'GarmentDressMaxi')
    assert.equal(availableShape('GarmentDressHalterMidi', old), 'GarmentDressMidi')
    assert.equal(availableShape('GarmentDressOneShoulder', old), 'GarmentDressMaxi')
    assert.equal(availableShape('GarmentLehengaSkirt', old), 'GarmentDressMaxi')
  })
  ```
- [ ] **Step 2: Jalankan test dan pastikan ia gagal.**
  - Run: `node --import ./tests/register.mjs --test tests/avatar/garmentShape.test.ts`
  - Expected: 3 test baru FAIL.
- [ ] **Step 3: Kemas kini `garmentShape.ts`.**
  - **Cabang `dress`.** Semak mengikut susunan ini:
    1. Qipao (tag `type:qipao`, atau nama ada `qipao` atau `cheongsam`): `GarmentQipaoMini` jika nama ada `mini`, selain itu `GarmentQipao`.
    2. Nama ada `halter`: guna peraturan maxi yang sedia ada untuk memilih `GarmentDressHalter` atau `GarmentDressHalterMidi`.
    3. Nama ada `one-shoulder` atau `one shoulder`: `GarmentDressOneShoulder`.
    4. Tag `type:mini_dress`, atau nama ada perkataan `mini`: `GarmentDressMini`.
    5. Selain itu, peraturan maxi atau midi yang sedia ada.
  - **`TWO_PIECE['type:lehenga'].lower`** ditukar kepada `'GarmentLehengaSkirt'`.
  - **`twoPieceShape`** menambah `'GarmentDupatta'` pada `extra` bila tag ialah `type:lehenga`, `type:salwar_kameez` atau `type:kurta_set`, dan nama ada `dupatta`.
  - **`GARMENT_SHAPE_FALLBACK`** ditambah ikut test di atas.
- [ ] **Step 4: Jalankan test dan pastikan ia lulus.**
  - Run: arahan yang sama, kemudian `npx tsc -b`.
  - Expected: semua PASS, dan tsc keluar dengan 0.
- [ ] **Step 5: Rekod.** Jalankan `npm test`. Semua mesti lulus.

### Task 2: Mini dress dan kain lehenga (build)

**Files:**
- Modify: `scripts/buildMannequinGlb.mjs`
- Test: `tests/avatar/garmentEdges.test.ts`

**Interfaces:**
- Produces: mesh `GarmentDressMini` dan `GarmentLehengaSkirt` dalam kedua-dua GLB.

- [ ] **Step 1: Tulis test yang gagal.** Test baru `'plan 007 dress meshes are in both mannequins with every body morph'` membaca kedua-dua GLB dengan `readGlbMeshes`. Untuk setiap nama dalam senarai `DRESS_007`, test memastikan:
  - mesh itu ada;
  - kunci morph sama dengan `MORPH_NAMES`;
  - setiap morph sama panjang dengan `positions`.

  Dua test geometri dalam GLB perempuan:
  - `GarmentDressMini`: y minimum ialah 0.615 ± 0.01.
  - `GarmentLehengaSkirt`:
    - y minimum < 0.14;
    - jejari mendatar terbesar (dari paksi x = 0, z = 0.03) di bawah y 0.2 sekurang-kurangnya 1.25 × jejari yang sama bagi `GarmentDressMaxi`;
    - y maksimum ≤ 1.0, iaitu kain sahaja tanpa badan baju.

  Mula-mula `DRESS_007` hanya ada mesh untuk task ini. Task 3–4 akan menambahnya.
- [ ] **Step 2: Jalankan test dan pastikan ia gagal.**
  - Run: `node --import ./tests/register.mjs --test tests/avatar/garmentEdges.test.ts`
  - Expected: FAIL `GarmentDressMini missing`.
- [ ] **Step 3: Bina kedua-dua mesh.**
  - **`GarmentDressMini`**: muka badan baju sama dengan `GarmentDressMidi`, ditambah cincin kain ≤ 9. Panggil `transformSkirtVertex(..., 9, 0.20, 0.615)`. Klip lengan sama macam midi.
  - **`GarmentLehengaSkirt`**: semua muka `groups['helper-skirt']`. Panggil `transformSkirtVertex(..., 19, 0.55, 0.125)`, dengan `normalOffset: 0.010`.
  - Tambah kedua-dua mesh ke `allMeshes` **selepas** mesh plan 005.
  - Jika ada langkah susunan lapisan (radial layering) atau rim tepi yang memproses `GarmentDressMidi` dan `GarmentDressMaxi`, masukkan mesh baru ke kumpulan yang sama.
- [ ] **Step 4: Bina semula dan semak.**
  - Run:
    ```
    node scripts/buildMannequinGlb.mjs
    MANNEQUIN_GENDER=male node scripts/buildMannequinGlb.mjs
    ```
  - Kemudian jalankan test di atas dan `checkMannequinGlb` terhadap `.cache/pre-007/` untuk kedua-dua GLB.
  - Expected: PASS dan `OK`.
- [ ] **Step 5: Rekod.** `npm test` mesti lulus semua.

### Task 3: Qipao pendek dan panjang (build)

**Files:**
- Modify: `scripts/buildMannequinGlb.mjs`
- Modify: `scripts/garments/collar.mjs`, hanya jika `addNeckBand` perlu pilihan baru
- Test: `tests/avatar/garmentEdges.test.ts`

**Interfaces:**
- Consumes: `addNeckBand(mesh, neck, { height, clearance })` dan `neckProfile` dari `scripts/garments/collar.mjs`.
- Produces: mesh `GarmentQipao` dan `GarmentQipaoMini`.

- [ ] **Step 1: Tulis test yang gagal.**
  - Tambah kedua-dua nama ke `DRESS_007`.
  - Dalam GLB perempuan, untuk kedua-dua mesh:
    - **Kolar mandarin:** y maksimum ≥ y maksimum `GarmentTopTshirt` + 0.02.
    - **Kain sempit:** jejari terbesar pada y 0.45–0.55 (`GarmentQipao`) atau y 0.65–0.75 (`GarmentQipaoMini`) ≤ 0.8 × jejari yang sama bagi `GarmentDressMaxi`.
    - **Belahan:** pada y 0.30 (`GarmentQipao`) dan y 0.64 (`GarmentQipaoMini`), tiada segi tiga yang memotong satah y itu dalam lingkungan ±6° daripada arah +x dan −x (sudut `atan2(z - 0.03, x)`).
    - **Hujung kain:** y minimum ialah 0.125 ± 0.01 (panjang) atau 0.615 ± 0.01 (pendek).
- [ ] **Step 2: Jalankan test dan pastikan ia gagal.** Expected: FAIL `GarmentQipao missing`.
- [ ] **Step 3: Bina kedua-dua mesh.**
  - **Badan baju:** muka badan baju maxi (lengan cap 0.085).
  - **Kain:** semua cincin (panjang) atau cincin ≤ 9 (pendek).
  - **`transformSkirtVertex`:** guna flare kecil, mula dengan 0.06 (panjang) dan 0.05 (pendek). Laraskan supaya kaki tidak tembus (Review Focus 1). Hujung kain di 0.125 atau 0.615.
  - **Belahan:** tambah `clipPlanes`. Satu potongan berbentuk baji di setiap sisi:
    - lebar ±6° di hujung kain, mengecil ke 0° di puncak belahan;
    - puncak belahan pada y 0.62 untuk qipao panjang, dan 0.70 untuk qipao pendek.
  - **Kolar mandarin:** mula-mula naikkan garis leher bahagian badan baju supaya ia mengikut leher. Klip pada jarak `neckProfile` yang sama dengan `GarmentTopTshirt`. Kemudian panggil `addNeckBand(mesh, neck, { height: 0.035, clearance: 0.008 })`.
- [ ] **Step 4: Bina semula kedua-dua GLB dan semak.** Expected:
  - test PASS;
  - `checkMannequinGlb` keluar `OK` untuk kedua-dua GLB.
- [ ] **Step 5: Rekod.** `npm test`.

### Task 4: Halter dan one-shoulder (build)

**Files:**
- Modify: `scripts/buildMannequinGlb.mjs`
- Test: `tests/avatar/garmentEdges.test.ts`

**Interfaces:**
- Produces: mesh `GarmentDressHalter`, `GarmentDressHalterMidi` dan `GarmentDressOneShoulder`.

- [ ] **Step 1: Tulis test yang gagal.**
  - Tambah ketiga-tiga nama ke `DRESS_007`.
  - **Halter (kedua-dua):**
    - tiada verteks dengan |x| > 0.07 di atas y 1.30 (bahu terbuka);
    - y maksimum ≥ 1.40 (tali sampai ke leher).
  - **One-shoulder:**
    - di atas y 1.30, semua verteks ada x > −0.02 (cuma bahu kiri mannequin, iaitu +x);
    - ada verteks dengan x > 0.12 di atas y 1.30 (bahu kiri tertutup).
  - **Hujung kain:** y minimum ialah 0.125 ± 0.01 (maxi) atau 0.388 ± 0.01 (midi).
- [ ] **Step 2: Jalankan test dan pastikan ia gagal.**
- [ ] **Step 3: Bina mesh.**
  - **`GarmentDressHalter`:** salinan muka dan transform `GarmentDressMaxi`, dengan `clipPlanes` yang hanya menyimpan:
    - semua bahagian di bawah y 1.24;
    - di atas y 1.24, panel depan (z > 0.03) yang mengecil dari |x| 0.10 di y 1.24 ke |x| 0.035 di leher;
    - jalur di belakang leher yang menyambung kedua-dua tali.
  - **`GarmentDressHalterMidi`:** sama, tetapi berasaskan `GarmentDressMidi`.
  - **`GarmentDressOneShoulder`:** berasaskan maxi. Satah serong menyimpan semua bahagian di bawah garis dari ketiak kanan (x −0.15, y 1.20) ke bahu kiri (x 0.16, y 1.40). Lengan cap kiri kekal.
- [ ] **Step 4: Bina semula kedua-dua GLB dan semak.** Expected: PASS dan `OK`.
- [ ] **Step 5: Rekod.** `npm test`.

### Task 5: Dupatta (Blender, perempuan sahaja)

**Files:**
- Modify: `scripts/blender/drape_cloth.py` (piece baru `dupatta`)
- Create: `scripts/garments/assets/dupatta.obj`
- Modify: `scripts/buildMannequinGlb.mjs` (`DRAPED_CLOTH`)
- Modify: `src/modules/avatar/fabric.ts` (`DRAPED_CLOTH`)
- Test: `tests/avatar/garmentEdges.test.ts`, `tests/avatar/fabric.test.ts`

**Interfaces:**
- Consumes: `clothGarment` dan `simulate` (helper pallu) dalam `drape_cloth.py`.
- Produces: mesh `GarmentDupatta` dalam GLB perempuan sahaja.

- [ ] **Step 1: Tulis test yang gagal.**
  - Tambah `'GarmentDupatta'` ke senarai `draped` dalam test `cloth draped in Blender is in the female mannequin only...`.
  - Tambah juga ke senarai mesh dalam test weave `fabric.test.ts`.
- [ ] **Step 2: Jalankan test dan pastikan ia gagal.** Expected: FAIL `GarmentDupatta missing` dan FAIL weave.
- [ ] **Step 3: Tambah piece `dupatta`.**
  - Bentuk kain: jalur 0.50 × 2.0 m.
  - **Laluan:** bahagian tengah melintang di depan dada dalam bentuk V (titik terendah y 1.18, z ≈ badan + 1 cm). Kedua-dua hujung melepasi bahu (y 1.40, x ±0.14) dan jatuh di belakang hingga y 0.75.
  - **Pin:** di atas kedua-dua bahu.
  - **Collider:** badan, `GarmentTopKurung` dan `GarmentTopBlouse` (outer thickness 0.006).
  - **Simulasi:** guna tetapan pallu.
  - Tambah `'dupatta'` pada `choices` dan `build`, dan kemas kini docstring.
  - Jalankan:
    ```
    D:/Blender/blender.exe -b --factory-startup -P scripts/blender/drape_cloth.py -- --piece dupatta --out scripts/garments/assets
    ```
  - Tambah `['GarmentDupatta', 'dupatta.obj']` pada `DRAPED_CLOTH` dalam build script, dan `'GarmentDupatta'` pada `DRAPED_CLOTH` dalam `fabric.ts`.
- [ ] **Step 4: Bina semula GLB perempuan dan jalankan test.** Expected: PASS, dan `checkMannequinGlb` keluar `OK`.
- [ ] **Step 5: Rekod.** `npm test`.

### Task 6: Semakan penuh dan gambar

- [ ] **Step 1: Jalankan semua semakan.**
  - Run:
    ```
    npm test
    npx tsc -b
    npx eslint src tests scripts/garments scripts/body
    ```
  - Kemudian `node scripts/checkMannequinGlb.mjs .cache/pre-007/<glb> public/models/<glb>` untuk kedua-dua GLB.
  - Semak saiz GLB perempuan: ≤ 20.6 MB.
  - Expected: semua lulus, dan `OK` dua kali.
- [ ] **Step 2: Semak dalam browser** (http://localhost:5173/visualizer, tab `seed`). Tetapkan outfit melalui sessionStorage `fitsync.fittingRoom.outfit`. Bagi setiap item di bawah, lihat dari depan dan sisi pada mannequin perempuan:
  - `Sage Jacquard Mini Qipao`
  - `Red Jacquard Long Qipao` (juga dari belakang dan pada `hip_size`/`body_mass` maksimum: Review Focus 1–2)
  - `Pink Sweetheart Long-Sleeve Mini Dress`
  - `Black Halter Maxi Dress`
  - `Navy Leaf-Print Halter Dress`
  - `Burgundy One-Shoulder Gown`
  - `Lavender Lehenga Choli with Dupatta`
  - `Navy Embroidered Sharara Suit with Dupatta`

  Kemudian tukar ke Male dengan lehenga berdupatta: tiada dupatta, dan tiada ralat dalam console (Review Focus 4).
- [ ] **Step 3: Hantar gambar** ke phone pengguna dengan SendUserFile, bersama ringkasan dalam bahasa Melayu.
