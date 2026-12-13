import { useMemo } from 'react'
import { Vector2 } from 'three'
import { TILE_METRES } from './roomTextures'
import { useRoomTextures, useTiled } from './useRoomTextures'

/**
 * Low round travertine platform the mannequin stands on. Its top sits at y = 0 so the
 * mannequin's feet stay where they were; the room floor sits just below its base.
 * It loads the stone texture, so Avatar3D keeps it in its own Suspense boundary.
 */
const RADIUS = 0.42
const EDGE = 0.006
const Z = 0.02

/** Thickness of the platform, in metres. */
export const PEDESTAL_H = 0.04

/** Height of the room floor, just under the platform. */
export const PEDESTAL_FLOOR_Y = -PEDESTAL_H - 0.002

export default function MannequinPedestal() {
  const maps = useRoomTextures()
  // The top's UVs span its diameter; the side's run around it once
  const topTiles = (2 * RADIUS) / TILE_METRES.stone
  const topAlbedo = useTiled(maps.stoneAlbedo, topTiles, topTiles)
  const topNormal = useTiled(maps.stoneNormal, topTiles, topTiles)
  const sideAlbedo = useTiled(maps.stoneAlbedo, (2 * Math.PI * RADIUS) / TILE_METRES.stone, 0.1)
  const sideNormal = useTiled(maps.stoneNormal, (2 * Math.PI * RADIUS) / TILE_METRES.stone, 0.1)

  // Side profile from the base up, rounding over into the top
  const profile = useMemo(() => {
    const points = [new Vector2(RADIUS - EDGE, -PEDESTAL_H), new Vector2(RADIUS, -PEDESTAL_H + EDGE)]
    for (let i = 0; i <= 6; i++) {
      const a = (i / 6) * (Math.PI / 2)
      points.push(new Vector2(RADIUS - EDGE + Math.cos(a) * EDGE, -EDGE + Math.sin(a) * EDGE))
    }
    return points
  }, [])

  return (
    <group name='mannequin-pedestal' position={[0, 0, Z]}>
      <mesh castShadow receiveShadow>
        <latheGeometry args={[profile, 96]} />
        <meshStandardMaterial map={sideAlbedo} normalMap={sideNormal} roughness={0.55} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[RADIUS - EDGE, 96]} />
        <meshStandardMaterial map={topAlbedo} normalMap={topNormal} roughness={0.55} />
      </mesh>
    </group>
  )
}
