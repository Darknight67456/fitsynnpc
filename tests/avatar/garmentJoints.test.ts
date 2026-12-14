import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

type Vec3 = [number, number, number]
interface Joints { elbowL: Vec3; elbowR: Vec3; kneeL: Vec3; kneeR: Vec3; waistY: number }

function readJoints(path: string): Joints | undefined {
  const glb = readFileSync(path)
  const jsonLength = glb.readUInt32LE(12)
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'))
  return json.scenes?.[0]?.extras?.joints
}

for (const gender of ['female', 'male']) {
  const path = gender === 'female' ? 'public/models/fashion-mannequin.glb' : 'public/models/fashion-mannequin-male.glb'

  test(`the ${gender} GLB carries joint positions`, () => {
    const j = readJoints(path)
    assert.ok(j, 'scenes[0].extras.joints missing')
    for (const key of ['elbowL', 'elbowR', 'kneeL', 'kneeR', 'waistY']) assert.ok(key in j, `${key} missing`)
  })

  test(`${gender} knees are at knee height`, () => {
    const j = readJoints(path)!
    for (const k of [j.kneeL, j.kneeR]) assert.ok(k[1] >= 0.4 && k[1] <= 0.56, `knee y ${k[1]}`)
    // Left and right knees sit on opposite sides, matching the elbows.
    assert.ok(Math.sign(j.kneeL[0]) === -Math.sign(j.kneeR[0]) && j.kneeL[0] !== 0)
    assert.equal(Math.sign(j.kneeL[0]), Math.sign(j.elbowL[0]))
  })

  test(`${gender} elbows are beside the waist`, () => {
    const j = readJoints(path)!
    for (const e of [j.elbowL, j.elbowR]) {
      assert.ok(Math.abs(e[0]) >= 0.22 && Math.abs(e[0]) <= 0.45, `elbow x ${e[0]}`)
      assert.ok(e[1] >= 0.95 && e[1] <= 1.2, `elbow y ${e[1]}`)
    }
  })

  test(`${gender} waist is at waist height`, () => {
    const j = readJoints(path)!
    assert.ok(j.waistY >= 0.95 && j.waistY <= 1.12, `waist y ${j.waistY}`)
  })
}
