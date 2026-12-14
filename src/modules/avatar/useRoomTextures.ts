import { useEffect, useMemo } from 'react'
import { useTexture } from '@react-three/drei'
import { RepeatWrapping, SRGBColorSpace, type Texture } from 'three'
import { ROOM_TEXTURES } from './roomTextures'

export type RoomTextures = Record<keyof typeof ROOM_TEXTURES, Texture>

/** Loads the fitting-room textures (suspends until they arrive) and sets them up for tiling. */
export function useRoomTextures(): RoomTextures {
  const maps = useTexture(ROOM_TEXTURES) as RoomTextures
  useMemo(() => {
    for (const [key, tex] of Object.entries(maps)) {
      tex.wrapS = RepeatWrapping
      tex.wrapT = RepeatWrapping
      tex.anisotropy = 8
      if (key.endsWith('Albedo')) tex.colorSpace = SRGBColorSpace
      tex.needsUpdate = true
    }
  }, [maps])
  return maps
}

/** A copy of `texture` repeated `x` by `y` times; the image itself is shared, not reloaded. */
export function useTiled(texture: Texture, x: number, y: number): Texture {
  const tiled = useMemo(() => {
    const copy = texture.clone()
    copy.repeat.set(x, y)
    copy.needsUpdate = true
    return copy
  }, [texture, x, y])
  useEffect(() => () => tiled.dispose(), [tiled])
  return tiled
}
