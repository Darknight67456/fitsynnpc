# Plans

| # | Plan | Area | Depends on | Status |
|---|------|------|------------|--------|
| 001 | [Make Trend Radar numbers trustworthy and cheap to run](001-trend-radar-accuracy.md) | Trend Radar (backend + UI) | — | PARTIAL (steps 1, 2, 3, 6 done in `0b7715d`) |
| 002 | [Realistic-skin mannequin in 3D Mannequin Studio](002-realistic-skin-mannequin.md) | Mannequin GLB (Blender) + avatar UI + profile | — | DONE (migration to apply) |
| 003 | [Realistic boutique fitting room in 3D Mannequin Studio](003-realistic-fitting-room.md) | 3D Studio room + pedestal (Blender textures) | 002 | DONE (not committed) |
| 004 | [Realistic clothes in 3D Mannequin Studio](004-realistic-clothes.md) | Garment materials (Blender fabric textures) + GLB joints | 002, 003 | DONE (not committed) |
| 005 | [Realistic tops and outerwear (shape + collars)](005-realistic-tops-and-outerwear.md) | GLB build script garment shapes + app shape picking | 004 | DONE |

Left in 001: step 4 needs the maintainer's keyword choice (11 of 15 keywords are now "Low"); step 5 needs the Supabase service-role key and applied migrations; step 7 (summary follows data) is still open.
Also consider: with batik far ahead, the radar chart becomes a single spike; a ranked bar list would read better.
