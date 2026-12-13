import fs from 'node:fs'

/**
 * Compares the mesh layout of two mannequin GLBs (the app depends on mesh names,
 * morph names and morph order) and prints vertex counts and the body's bounds.
 *
 *   node scripts/checkMannequinGlb.mjs <old.glb> <new.glb>
 *
 * Exits with code 1 when existing names or morphs differ (appended meshes are allowed).
 */
function readGlb(file) {
  const buf = fs.readFileSync(file)
  const jsonLength = buf.readUInt32LE(12)
  const json = JSON.parse(buf.subarray(20, 20 + jsonLength).toString('utf8'))
  return json.meshes.map(mesh => {
    const prim = mesh.primitives[0]
    const position = json.accessors[prim.attributes.POSITION]
    return {
      name: mesh.name,
      morphs: mesh.extras?.targetNames ?? [],
      targets: prim.targets?.length ?? 0,
      verts: position.count,
      hasUv: prim.attributes.TEXCOORD_0 !== undefined,
      min: position.min,
      max: position.max,
    }
  })
}

const [oldFile, newFile] = process.argv.slice(2)
if (!oldFile || !newFile) {
  console.error('usage: node scripts/checkMannequinGlb.mjs <old.glb> <new.glb>')
  process.exit(2)
}

const before = readGlb(oldFile)
const after = readGlb(newFile)
const problems = []

// Existing meshes must keep their names and order; new meshes may only be appended.
const kept = after.slice(0, before.length).map(m => m.name).join()
if (kept !== before.map(m => m.name).join()) {
  problems.push(`mesh names differ:\n  old ${before.map(m => m.name)}\n  new ${after.map(m => m.name)}`)
}
for (const mesh of after.slice(before.length)) console.log(`added: ${mesh.name}`)
for (const mesh of after) {
  const old = before.find(m => m.name === mesh.name)
  if (!old) continue
  if (old.morphs.join() !== mesh.morphs.join() || old.targets !== mesh.targets) {
    problems.push(`${mesh.name}: morphs ${old.morphs} -> ${mesh.morphs}`)
  }
  const note = old.verts === mesh.verts ? '' : `  (was ${old.verts})`
  console.log(`${mesh.name.padEnd(22)} ${String(mesh.verts).padStart(6)} verts  uv:${mesh.hasUv ? 'yes' : 'no '}${note}`)
}

const body = name => name.find(m => m.name === 'MannequinBody')
const fmt = v => v.map(n => n.toFixed(3)).join(', ')
console.log(`\nMannequinBody bounds old: [${fmt(body(before).min)}] .. [${fmt(body(before).max)}]`)
console.log(`MannequinBody bounds new: [${fmt(body(after).min)}] .. [${fmt(body(after).max)}]`)
console.log(`File size: ${(fs.statSync(oldFile).size / 1e6).toFixed(2)} MB -> ${(fs.statSync(newFile).size / 1e6).toFixed(2)} MB`)

if (problems.length) {
  console.error(`\nFAIL\n${problems.join('\n')}`)
  process.exit(1)
}
console.log('\nOK: existing meshes, morph names and morph order unchanged')
