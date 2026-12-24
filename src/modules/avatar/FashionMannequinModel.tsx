import { useEffect, useMemo } from 'react'
import { Color, FrontSide, LinearSRGBColorSpace, Mesh, MeshPhysicalMaterial, NoColorSpace, SRGBColorSpace, Vector2 } from 'three'
import type { Texture } from 'three'
import { useGLTF, useTexture } from '@react-three/drei'
import type { BodyProfile } from '../../types'
import { getMannequinMaterialConfig } from './mannequinMaterials'
import { computeMannequinMorphWeights, MANNEQUIN_GLB_PATHS } from './mannequinMorphs'
import { useMannequinGender } from './mannequinGender'

interface FashionMannequinModelProps {
  profile: BodyProfile
}

// Baked in Blender by scripts/blender/bake_skin.py; shared by the female and male bodies.
const SKIN_TEXTURES = {
  albedo: '/textures/skin/skin_albedo.webp',
  normal: '/textures/skin/skin_normal.webp',
  orm: '/textures/skin/skin_orm.webp',
  eyes: '/textures/skin/eye_albedo.webp',
}

/**
 * Light wraps a little past the shadow line and the extra light is tinted red, the way
 * light scatters under real skin. Set to 0 to turn it off.
 */
const SKIN_WRAP = 0.35

function prepareTexture(texture: Texture, colour: boolean) {
  texture.flipY = false // glTF UV convention
  texture.colorSpace = colour ? SRGBColorSpace : NoColorSpace
  texture.anisotropy = 8
  texture.needsUpdate = true
}

function addSkinScattering(material: MeshPhysicalMaterial) {
  if (SKIN_WRAP <= 0) return
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_physical_pars_fragment>',
      `#include <lights_physical_pars_fragment>
       #define SKIN_WRAP ${SKIN_WRAP.toFixed(3)}`
    )
    shader.fragmentShader = shader.fragmentShader.replace(
      'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );',
      `float skinWrapNL = saturate( ( dot( geometryNormal, directLight.direction ) + SKIN_WRAP ) / ( 1.0 + SKIN_WRAP ) );
       vec3 skinIrradiance = ( dotNL + ( skinWrapNL - dotNL ) * vec3( 1.0, 0.45, 0.35 ) ) * directLight.color;
       reflectedLight.directDiffuse += skinIrradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );`
    )
  }
  material.customProgramCacheKey = () => `fitsync-skin-${SKIN_WRAP}`
}

// The subdivided body and clothing share the five measurement morphs in the GLB.
export default function FashionMannequinModel({ profile }: FashionMannequinModelProps) {
  const gender = useMannequinGender()
  const gltf = useGLTF(MANNEQUIN_GLB_PATHS[gender])
  const maps = useTexture(SKIN_TEXTURES)

  const weights = useMemo(() => computeMannequinMorphWeights(profile, gender), [profile, gender])
  const matConfig = useMemo(
    () => getMannequinMaterialConfig(profile.skin_undertone, profile.skin_tone),
    [profile.skin_undertone, profile.skin_tone]
  )

  // Eyeballs (absent in older GLBs); they follow the same five morphs as the body.
  // In the checked-in GLB the front pole sits ~0.5 mm behind the facial skin, which hides
  // the eyes completely. Lift them a few mm so the eyes read without changing the silhouette.
  const eyesGeometry = useMemo(() => {
    const eyes = gltf.scene.getObjectByName('MannequinEyes') as Mesh | undefined
    return eyes?.isMesh ? eyes.geometry.clone().translate(0, 0, 0.003) : null
  }, [gltf.scene])

  // Extract the MannequinBody mesh geometry from the multi-mesh GLB scene
  const geometry = useMemo(() => {
    let found: Mesh['geometry'] | null = null
    gltf.scene.traverse(obj => {
      if ((obj as Mesh).isMesh && (obj.name === 'MannequinBody' || !found)) {
        if (obj.name === 'MannequinBody') {
          found = (obj as Mesh).geometry
        } else if (!found) {
          found = (obj as Mesh).geometry
        }
      }
    })
    return found
  }, [gltf.scene])

  const material = useMemo(() => {
    prepareTexture(maps.albedo, true)
    prepareTexture(maps.normal, false)
    prepareTexture(maps.orm, false)
    const skin = new MeshPhysicalMaterial({
      color: new Color().setRGB(...matConfig.tint, LinearSRGBColorSpace),
      map: maps.albedo,
      normalMap: maps.normal,
      // Derivative tangents with flipY = false textures need a flipped green channel
      normalScale: new Vector2(0.6, -0.6),
      aoMap: maps.orm,
      aoMapIntensity: 0.5,
      roughnessMap: maps.orm,
      roughness: 1,
      metalness: 0,
      sheen: matConfig.sheen,
      sheenColor: new Color(matConfig.sheenColor),
      sheenRoughness: 0.6,
      side: FrontSide,
    })
    addSkinScattering(skin)
    return skin
  }, [maps, matConfig])

  // Wet, glossy eyes: a clear coat gives the sharp catchlight on the cornea
  const eyeMaterial = useMemo(() => {
    prepareTexture(maps.eyes, true)
    return new MeshPhysicalMaterial({
      map: maps.eyes,
      roughness: 0.4,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
    })
  }, [maps])

  useEffect(() => {
    return () => {
      material.dispose()
    }
  }, [material])

  useEffect(() => () => eyeMaterial.dispose(), [eyeMaterial])
  useEffect(() => () => eyesGeometry?.dispose(), [eyesGeometry])

  const morphInfluences = [
    weights.chest_size,
    weights.waist_size,
    weights.hip_size,
    weights.shoulder_width,
    weights.body_mass,
  ]

  if (!geometry) return null

  return (
    <group
      name='fashion-mannequin-hm08'
      scale={[1, weights.heightScale, 1]}
    >
      <mesh
        geometry={geometry}
        material={material}
        morphTargetInfluences={morphInfluences}
        castShadow
        receiveShadow
      />
      {eyesGeometry && (
        <mesh geometry={eyesGeometry} material={eyeMaterial} morphTargetInfluences={morphInfluences} />
      )}
    </group>
  )
}

useGLTF.preload(MANNEQUIN_GLB_PATHS.female)
useGLTF.preload(MANNEQUIN_GLB_PATHS.male)
useTexture.preload(Object.values(SKIN_TEXTURES))
