import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  BackSide,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Shape,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { PEDESTAL_FLOOR_Y } from './MannequinPedestal'
import { createOliveLeafGeometry, random, scatterCrown } from './oliveTree'
import { TILE_METRES, WALL_H, wallRepeat, wallShade } from './roomTextures'
import { useRoomTextures, useTiled } from './useRoomTextures'

/**
 * Boutique fitting room around the mannequin, following the team's concept photo:
 * warm plaster wall with an arched alcove, olive tree in a stone pot, a fluted walnut
 * sideboard with framed art and a vase, a light oak floor and a cream woven rug.
 * Surfaces use the tileable textures from scripts/blender/bake_room.py; the furniture and
 * tree cast real shadows from the key light. The wall is a full circle so every orbit angle
 * still shows a room; the decor sits behind the mannequin where the front camera sees it.
 * Purely decorative: Avatar3D hides it while capturing the front view for CatVTON.
 */
const R = 3.4
const Y0 = PEDESTAL_FLOOR_Y

/** Position + rotation for something standing at `inset` metres in front of the wall at angle `deg` (0 = straight behind). */
function onWall(deg: number, inset: number): { position: [number, number, number]; rotation: [number, number, number] } {
  const a = (deg * Math.PI) / 180
  const r = R - inset
  return { position: [Math.sin(a) * r, Y0, -Math.cos(a) * r], rotation: [0, -a, 0] }
}

// ---------- Arched alcove ----------
function ArchAlcove() {
  const shape = useMemo(() => {
    const w = 1.05
    const straight = 1.85
    const s = new Shape()
    s.moveTo(-w / 2, 0)
    s.lineTo(w / 2, 0)
    s.lineTo(w / 2, straight)
    s.absarc(0, straight, w / 2, 0, Math.PI, false)
    s.lineTo(-w / 2, 0)
    return s
  }, [])
  const maps = useRoomTextures()
  // Shape UVs are in metres
  const albedo = useTiled(maps.plasterAlbedo, 1 / TILE_METRES.plaster, 1 / TILE_METRES.plaster)
  const normal = useTiled(maps.plasterNormal, 1 / TILE_METRES.plaster, 1 / TILE_METRES.plaster)
  const { position, rotation } = onWall(33, 0.02)
  return (
    <group position={position} rotation={rotation}>
      <mesh receiveShadow>
        <shapeGeometry args={[shape, 48]} />
        <meshStandardMaterial color='#e6ddd0' map={albedo} normalMap={normal} normalScale={[0.2, 0.2]} roughness={0.97} />
      </mesh>
    </group>
  )
}

// ---------- Fluted walnut sideboard with art and vase ----------
function useArtTexture() {
  const tex = useMemo(() => {
    const c = document.createElement('canvas')
    c.width = 300
    c.height = 400
    const g = c.getContext('2d')
    if (!g) return null
    g.fillStyle = '#efe4d3'
    g.fillRect(0, 0, 300, 400)
    g.fillStyle = '#c98d5f'
    g.beginPath()
    g.ellipse(120, 300, 110, 150, 0, Math.PI, 0)
    g.fill()
    g.fillRect(10, 300, 220, 90)
    g.fillStyle = '#d6a23c'
    g.beginPath()
    g.arc(210, 120, 38, 0, Math.PI * 2)
    g.fill()
    g.strokeStyle = '#1f2a22'
    g.fillStyle = '#1f2a22'
    g.lineWidth = 5
    g.beginPath()
    g.moveTo(150, 360)
    g.quadraticCurveTo(155, 250, 150, 170)
    g.stroke()
    for (let i = 0; i < 5; i++) {
      const y = 330 - i * 34
      for (const dir of [-1, 1]) {
        g.beginPath()
        g.ellipse(150 + dir * 34, y - 8, 34, 12, dir * -0.6, 0, Math.PI * 2)
        g.fill()
      }
    }
    const t = new CanvasTexture(c)
    t.colorSpace = SRGBColorSpace
    return t
  }, [])
  useEffect(() => () => tex?.dispose(), [tex])
  return tex
}

function Sideboard() {
  const art = useArtTexture()
  const W = 1.3
  const H = 0.6
  const D = 0.42
  const LEG = 0.08
  const flutes = 26
  const { position, rotation } = onWall(24, D / 2 + 0.03)
  const maps = useRoomTextures()
  const walnut = useTiled(maps.walnutAlbedo, W / TILE_METRES.walnut, H / TILE_METRES.walnut)
  const fluteWood = useTiled(maps.walnutAlbedo, 0.06, H / TILE_METRES.walnut)
  const fluteGeometry = useMemo(() => {
    const parts = Array.from({ length: flutes }, (_, i) => {
      const g = new CylinderGeometry(0.02, 0.02, H - 0.08, 10, 1, false, -Math.PI / 2, Math.PI)
      g.translate(-W / 2 + 0.06 + (i * (W - 0.12)) / (flutes - 1), 0, 0)
      return g
    })
    const merged = mergeGeometries(parts)
    for (const g of parts) g.dispose()
    return merged
  }, [])
  useEffect(() => () => fluteGeometry.dispose(), [fluteGeometry])
  return (
    <group position={position} rotation={rotation}>
      {/* Body */}
      <mesh castShadow receiveShadow position={[0, LEG + H / 2, 0]}>
        <boxGeometry args={[W, H, D]} />
        <meshStandardMaterial color='#e2d8cf' map={walnut} roughness={0.55} />
      </mesh>
      {/* Top board */}
      <mesh castShadow position={[0, LEG + H + 0.015, 0]}>
        <boxGeometry args={[W + 0.04, 0.03, D + 0.03]} />
        <meshStandardMaterial color='#cfc2b6' map={walnut} roughness={0.5} />
      </mesh>
      {/* Fluted front: all flutes in one mesh (one draw call) */}
      <mesh geometry={fluteGeometry} position={[0, LEG + H / 2, D / 2]}>
        <meshStandardMaterial map={fluteWood} roughness={0.5} />
      </mesh>
      {/* Legs */}
      {[-1, 1].flatMap(sx =>
        [-1, 1].map(sz => (
          <mesh key={`${sx}${sz}`} position={[sx * (W / 2 - 0.06), LEG / 2, sz * (D / 2 - 0.05)]}>
            <boxGeometry args={[0.05, LEG, 0.05]} />
            <meshStandardMaterial color='#5b3a22' roughness={0.6} />
          </mesh>
        ))
      )}

      {/* Framed art leaning on the wall */}
      <group position={[-0.18, LEG + H + 0.03, -D / 2 + 0.06]} rotation={[-0.08, 0, 0]}>
        <mesh castShadow position={[0, 0.3, 0]}>
          <boxGeometry args={[0.46, 0.6, 0.025]} />
          <meshStandardMaterial color='#c9a77c' roughness={0.6} />
        </mesh>
        <mesh position={[0, 0.3, 0.014]}>
          <planeGeometry args={[0.38, 0.52]} />
          {art ? <meshStandardMaterial map={art} roughness={0.9} /> : <meshStandardMaterial color='#efe4d3' />}
        </mesh>
      </group>

      {/* Amber glass vase with a few green sprigs */}
      <group position={[0.32, LEG + H + 0.03, 0.02]}>
        <mesh castShadow position={[0, 0.1, 0]}>
          <sphereGeometry args={[0.085, 24, 16]} />
          <meshPhysicalMaterial color='#8a4f22' roughness={0.15} transmission={0.4} thickness={0.05} transparent opacity={0.85} />
        </mesh>
        <mesh position={[0, 0.2, 0]}>
          <cylinderGeometry args={[0.025, 0.035, 0.06, 16]} />
          <meshPhysicalMaterial color='#8a4f22' roughness={0.15} transparent opacity={0.85} />
        </mesh>
        {[-0.5, 0, 0.45].map((tilt, i) => (
          <mesh key={i} position={[Math.sin(tilt) * 0.08, 0.32, 0]} rotation={[0, 0, -tilt]}>
            <cylinderGeometry args={[0.004, 0.004, 0.26, 6]} />
            <meshStandardMaterial color='#5f6d48' />
          </mesh>
        ))}
        <Leaves count={40} seed={11} center={[0, 0.4, 0]} spread={[0.14, 0.12, 0.08]} scale={0.6} />
      </group>
    </group>
  )
}

// ---------- Olive tree ----------
let leafGeometry: BufferGeometry | null = null
/** One leaf shape shared by every leaf in the room (tiny, never disposed). */
function getLeafGeometry() {
  leafGeometry ??= createOliveLeafGeometry()
  return leafGeometry
}

const LEAF_COLOURS = ['#4f5d38', '#66744a', '#7c8862']

function Leaves({
  count,
  seed,
  center,
  spread,
  scale = 1,
}: {
  count: number
  seed: number
  center: [number, number, number]
  spread: [number, number, number]
  scale?: number
}) {
  const ref = useRef<InstancedMesh>(null)
  useLayoutEffect(() => {
    const mesh = ref.current
    if (!mesh) return
    const shrink = new Matrix4().makeScale(scale, scale, scale)
    const rnd = random(seed + 1000)
    const color = new Color()
    scatterCrown(seed, count, center, spread).forEach((matrix, i) => {
      mesh.setMatrixAt(i, matrix.multiply(shrink))
      color.set(LEAF_COLOURS[Math.floor(rnd() * LEAF_COLOURS.length)]).offsetHSL(0, 0, (rnd() - 0.5) * 0.05)
      mesh.setColorAt(i, color)
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [count, seed, center, spread, scale])
  return (
    <instancedMesh ref={ref} args={[getLeafGeometry(), undefined, count]} castShadow>
      <meshStandardMaterial roughness={0.7} side={DoubleSide} />
    </instancedMesh>
  )
}

/** A tapered wooden limb from `from` to `to` (tree-local metres). */
function Limb({ from, to, r0, r1 }: { from: [number, number, number]; to: [number, number, number]; r0: number; r1: number }) {
  const { position, quaternion, length } = useMemo(() => {
    const a = new Vector3(...from)
    const b = new Vector3(...to)
    const dir = b.clone().sub(a)
    return {
      position: a.clone().add(b).multiplyScalar(0.5),
      quaternion: new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.clone().normalize()),
      length: dir.length(),
    }
  }, [from, to])
  return (
    <mesh castShadow position={position} quaternion={quaternion}>
      <cylinderGeometry args={[r1, r0, length, 8]} />
      <meshStandardMaterial color='#5c4632' roughness={0.9} />
    </mesh>
  )
}

/** Trunk points: up from the soil with a gentle bend. */
const TRUNK: [number, number, number][] = [
  [0, 0.53, 0],
  [0.03, 1.2, 0.01],
  [-0.02, 1.95, 0],
]
/** Where each crown sits (tree-local metres) and its size. */
const CROWNS: { tip: [number, number, number]; spread: [number, number, number] }[] = [
  { tip: [-0.35, 1.75, 0.05], spread: [0.32, 0.26, 0.22] },
  { tip: [0.3, 1.95, -0.05], spread: [0.32, 0.26, 0.22] },
  { tip: [-0.2, 2.25, 0.1], spread: [0.32, 0.26, 0.22] },
  { tip: [0.18, 2.4, 0.05], spread: [0.3, 0.24, 0.22] },
  { tip: [0.02, 2.6, 0], spread: [0.28, 0.22, 0.2] },
  { tip: [-0.45, 1.45, 0.12], spread: [0.26, 0.2, 0.2] },
  { tip: [0.42, 1.6, -0.1], spread: [0.26, 0.2, 0.2] },
]

/** The trunk point a branch to `tip` starts from: about half a metre lower, on the trunk. */
function branchStart(tip: [number, number, number]): [number, number, number] {
  const y = Math.min(1.9, Math.max(1.05, tip[1] - 0.55))
  const [a, b] = y < TRUNK[1][1] ? [TRUNK[0], TRUNK[1]] : [TRUNK[1], TRUNK[2]]
  const t = (y - a[1]) / (b[1] - a[1])
  return [a[0] + (b[0] - a[0]) * t, y, a[2] + (b[2] - a[2]) * t]
}

function OliveTree() {
  const pot = useMemo(
    () =>
      [
        [0.0, 0],
        [0.24, 0],
        [0.3, 0.08],
        [0.33, 0.3],
        [0.31, 0.52],
        [0.29, 0.56],
        [0.0, 0.56],
      ].map(([x, y]) => new Vector2(x, y)),
    []
  )
  const { position } = onWall(-38, 0.75)
  const maps = useRoomTextures()
  const potAlbedo = useTiled(maps.stoneAlbedo, 4, 1.2)
  const potNormal = useTiled(maps.stoneNormal, 4, 1.2)
  return (
    <group position={position}>
      <mesh castShadow receiveShadow>
        <latheGeometry args={[pot, 40]} />
        <meshStandardMaterial color='#eadccb' map={potAlbedo} normalMap={potNormal} roughness={0.85} />
      </mesh>
      {/* Soil */}
      <mesh position={[0, 0.53, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.29, 32]} />
        <meshStandardMaterial color='#4a3a2c' roughness={1} />
      </mesh>
      <Limb from={TRUNK[0]} to={TRUNK[1]} r0={0.042} r1={0.032} />
      <Limb from={TRUNK[1]} to={TRUNK[2]} r0={0.032} r1={0.02} />
      {CROWNS.map((c, i) => (
        <group key={i}>
          <Limb from={branchStart(c.tip)} to={c.tip} r0={0.016} r1={0.007} />
          <Leaves count={320} seed={100 + i} center={c.tip} spread={c.spread} />
        </group>
      ))}
    </group>
  )
}

/** Round plaster wall seen from inside, darker at its base, its top and straight behind the mannequin. */
function useWallGeometry() {
  const geometry = useMemo(() => {
    const g = new CylinderGeometry(R, R, WALL_H, 128, 24, true)
    const p = g.attributes.position
    const colours = new Float32Array(p.count * 3)
    for (let i = 0; i < p.count; i++) {
      const angle = (Math.atan2(p.getX(i), -p.getZ(i)) * 180) / Math.PI
      const shade = wallShade(angle, p.getY(i) + WALL_H / 2)
      colours.set([shade, shade, shade], i * 3)
    }
    g.setAttribute('color', new Float32BufferAttribute(colours, 3))
    return g
  }, [])
  useEffect(() => () => geometry.dispose(), [geometry])
  return geometry
}

export default function FittingRoomStage() {
  const maps = useRoomTextures()
  const wall = useWallGeometry()
  const wallX = wallRepeat(R, TILE_METRES.plaster)
  const wallY = WALL_H / TILE_METRES.plaster
  const plaster = useTiled(maps.plasterAlbedo, wallX, wallY)
  const plasterNormal = useTiled(maps.plasterNormal, wallX, wallY)
  // The floor disc's UVs span its whole diameter
  const floorTiles = (2 * (R + 0.2)) / TILE_METRES.oak
  const oak = useTiled(maps.oakAlbedo, floorTiles, floorTiles)
  const oakNormal = useTiled(maps.oakNormal, floorTiles, floorTiles)
  const rug = useTiled(maps.rugAlbedo, 2.6 / TILE_METRES.rug, 1.9 / TILE_METRES.rug)
  const rugNormal = useTiled(maps.rugNormal, 2.6 / TILE_METRES.rug, 1.9 / TILE_METRES.rug)
  return (
    <group name='fitting-room'>
      {/* Light oak floor, boards running front to back */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, Y0 - 0.002, 0]} receiveShadow>
        <circleGeometry args={[R + 0.2, 96]} />
        <meshStandardMaterial map={oak} normalMap={oakNormal} roughness={0.6} />
      </mesh>
      {/* Cream woven rug under the mannequin */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, Y0 - 0.0005, 0.35]} receiveShadow>
        <planeGeometry args={[2.6, 1.9]} />
        <meshStandardMaterial map={rug} normalMap={rugNormal} roughness={1} />
      </mesh>

      {/* Warm plaster wall, seen from inside */}
      <mesh position={[0, Y0 + WALL_H / 2, 0]} geometry={wall} receiveShadow>
        <meshStandardMaterial
          vertexColors
          map={plaster}
          normalMap={plasterNormal}
          normalScale={[0.2, 0.2]}
          roughness={0.97}
          side={BackSide}
        />
      </mesh>

      <ArchAlcove />
      <Sideboard />
      <OliveTree />

      {/* Warm window light from the left */}
      <pointLight position={[-2.6, Y0 + 2.3, 1.2]} intensity={5} distance={8} decay={1.6} color='#ffe8c8' />
    </group>
  )
}
