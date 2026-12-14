/**
 * Tileable textures for the fitting room (painted by scripts/blender/bake_room.py) and the
 * pure helpers that place them. The React hook that loads them is in useRoomTextures.ts.
 */
export const ROOM_TEXTURES = {
  plasterAlbedo: '/textures/room/plaster_albedo.webp',
  plasterNormal: '/textures/room/plaster_normal.webp',
  oakAlbedo: '/textures/room/oak_albedo.webp',
  oakNormal: '/textures/room/oak_normal.webp',
  walnutAlbedo: '/textures/room/walnut_albedo.webp',
  rugAlbedo: '/textures/room/rug_albedo.webp',
  rugNormal: '/textures/room/rug_normal.webp',
  stoneAlbedo: '/textures/room/stone_albedo.webp',
  stoneNormal: '/textures/room/stone_normal.webp',
} as const

/** How many metres one texture tile covers. */
export const TILE_METRES = { plaster: 1.2, oak: 1.6, walnut: 0.8, rug: 0.6, stone: 0.5 } as const

/** Height of the room's wall, in metres. */
export const WALL_H = 3.2

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** A whole number of texture tiles around a round wall, so the texture has no seam. */
export function wallRepeat(radius: number, tileMetres: number): number {
  return Math.max(1, Math.round((2 * Math.PI * radius) / tileMetres))
}

/**
 * Brightness multiplier for the wall at `angleDeg` (0 = straight behind the mannequin,
 * ±180 = behind the camera) and `heightM` above the floor: a soft shadow along the base,
 * the back of the room a little darker so the mannequin stands out, and a darker top.
 */
export function wallShade(angleDeg: number, heightM: number): number {
  const angle = Math.abs((((angleDeg + 180) % 360) + 360) % 360 - 180)
  const base = 0.78 + 0.22 * smoothstep(0, 0.4, heightM)
  const back = 0.86 + 0.14 * smoothstep(35, 70, angle)
  const top = 0.92 + 0.08 * smoothstep(WALL_H, WALL_H - 0.6, heightM)
  return base * back * top
}
