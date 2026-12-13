import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShaderLib } from 'three'
import { patchGarmentShader } from '../../src/modules/avatar/garmentShader.ts'

function patched() {
  const shader = { vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader }
  patchGarmentShader(shader)
  return shader
}

// three expands #include lines only after onBeforeCompile, so a search for code inside a
// chunk finds nothing and silently does nothing.
test('folds are added to the normal map', () => {
  assert.match(patched().fragmentShader, /mapN\.xy \+= foldN\.xy \* garmentFoldMask\(\) \* foldStrength;/)
})

test('the morphed position and hem distance reach the fragment shader', () => {
  const { vertexShader } = patched()
  assert.match(vertexShader, /vGarmentPos = transformed;/)
  assert.match(vertexShader, /vHemDist = hemDist;/)
})

test('the hem ridge and the darker edge are added', () => {
  const { fragmentShader } = patched()
  assert.match(fragmentShader, /float hemHeight = /)
  assert.match(fragmentShader, /diffuseColor\.rgb \*= 1\.0 - /)
})
