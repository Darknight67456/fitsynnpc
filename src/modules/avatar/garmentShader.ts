import { ShaderChunk } from 'three'

/* Shader code for the garment fabric material (useGarmentMaterial): folds near the joints,
   waist and hems, a turned-hem ridge and a darker edge. */

const VERTEX_HEAD = /* glsl */ `
varying vec3 vGarmentPos;
#ifdef GARMENT_HEM
attribute float hemDist;
varying float vHemDist;
#endif
`

const FRAGMENT_HEAD = /* glsl */ `
uniform sampler2D foldsMap;
uniform vec2 foldsPerWeave;
uniform float foldStrength;
uniform vec3 elbowL;
uniform vec3 elbowR;
uniform vec3 kneeL;
uniform vec3 kneeR;
uniform float waistY;
uniform vec2 jointReach;
uniform vec2 hemRidge;
varying vec3 vGarmentPos;
#ifdef GARMENT_HEM
varying float vHemDist;
#endif

float garmentFoldMask() {
  float m = 0.0;
  #ifdef GARMENT_JOINTS
  float joint = min(min(distance(vGarmentPos, elbowL), distance(vGarmentPos, elbowR)),
                    min(distance(vGarmentPos, kneeL), distance(vGarmentPos, kneeR)));
  m = max(m, 1.0 - smoothstep(jointReach.x, jointReach.y, joint));
  m = max(m, 1.0 - smoothstep(0.02, 0.05, abs(vGarmentPos.y - waistY)));
  #endif
  #ifdef GARMENT_HEM
  m = max(m, 1.0 - smoothstep(0.0, 0.03, vHemDist));
  #endif
  return m;
}
`

// The turned hem: a step up within about 1 cm of the edge (height and softness in hemRidge),
// applied as a bump on the final normal.
const HEM_RIDGE = /* glsl */ `
#ifdef GARMENT_HEM
{
  float hemHeight = hemRidge.x * (1.0 - smoothstep(0.010 - hemRidge.y, 0.012 + hemRidge.y, vHemDist));
  vec3 dpdx = dFdx(-vViewPosition);
  vec3 dpdy = dFdy(-vViewPosition);
  vec3 r1 = cross(dpdy, normal);
  vec3 r2 = cross(normal, dpdx);
  float det = dot(dpdx, r1);
  if (abs(det) > 1e-12) {
    vec3 grad = (dFdx(hemHeight) * r1 + dFdy(hemHeight) * r2) / det;
    normal = normalize(normal - grad);
  }
}
#endif
`

/** Edits a MeshPhysicalMaterial shader in onBeforeCompile; the uniforms are set by the caller. */
export function patchGarmentShader(shader: { vertexShader: string; fragmentShader: string }) {
  shader.vertexShader = VERTEX_HEAD + shader.vertexShader.replace(
    '#include <morphtarget_vertex>',
    `#include <morphtarget_vertex>
    vGarmentPos = transformed;
    #ifdef GARMENT_HEM
    vHemDist = hemDist;
    #endif`
  )
  // Includes are still unexpanded here, so the normal-map chunk is inlined to edit it.
  const normalMaps = ShaderChunk.normal_fragment_maps.replace(
    'mapN.xy *= normalScale;',
    `mapN.xy *= normalScale;
    vec3 foldN = texture2D(foldsMap, vNormalMapUv * foldsPerWeave).xyz * 2.0 - 1.0;
    mapN.xy += foldN.xy * garmentFoldMask() * foldStrength;`
  )
  shader.fragmentShader = FRAGMENT_HEAD + shader.fragmentShader
    .replace('#include <normal_fragment_maps>', `${normalMaps}\n${HEM_RIDGE}`)
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      #ifdef GARMENT_HEM
      diffuseColor.rgb *= 1.0 - 0.08 * (1.0 - smoothstep(0.0, 0.004, vHemDist));
      #endif`
    )
}
