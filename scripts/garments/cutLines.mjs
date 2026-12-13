/*
 * Cut lines for tops and outerwear: clip planes for buildSubMesh (Sutherland–Hodgman, keep where eval > 0).
 * A plane is { eval(x, y, z, armWeight, srcIdx), snap?(x, y, z, armWeight), snapEps? } in un-posed metres.
 */

/** Distance along the (un-posed) arm from the shoulder, used for sleeve lengths. */
export function armAxisDist(x, y, z) {
  return (Math.abs(x) - 0.17) * 0.652 + (1.34 - y) * 0.658 + z * 0.377
}

/** Hem, sleeve cuff and crew/scoop neckline planes of a top. */
export function makeUpperClipPlanes({ hemY, cuffDist, neckStyle = 'crew' }) {
  return [
    // 1. Exact horizontal torso hem plane (y >= hemY for torso region)
    {
      eval: (x, y, z, aw) => (aw > 0.35 ? 1.0 : y - hemY),
      snap: (x, y, z, aw) => (aw > 0.35 ? [x, y, z] : [x, hemY, z]),
      snapEps: 0.003,
    },
    // 2. Exact perpendicular sleeve cuff plane along arm axis
    {
      eval: (x, y, z, aw) => (aw < 0.18 ? 1.0 : cuffDist - armAxisDist(x, y, z)),
      snapEps: 0.003,
    },
    // 3. Smooth scoop / crew neckline contour plane
    neckPlane(neckStyle),
  ]
}

const smoothstep = (a, b, t) => {
  const s = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return s * s * (3 - 2 * s)
}

/**
 * The neckline cut (keep below it): a crew or scoop curve in front, a level line at the back, blended over
 * z −0.02 … 0.04 so the line has no step at the side, and climbing steeply past |x| 0.10. Applies to every
 * vertex above y 1.28, arm-weighted or not: shoulder-seam vertices carry some arm weight and, left uncut, ran up
 * the shoulder slope as a bump on each side of the neckline.
 */
export function neckPlane(neckStyle = 'crew') {
  const front = x =>
    neckStyle === 'scoop'
      ? 1.334 + 0.062 * Math.min(1.25, Math.pow(x / 0.098, 2))
      : 1.352 + 0.044 * Math.min(1.25, Math.pow(x / 0.092, 2))
  const back = neckStyle === 'scoop' ? 1.386 : 1.392
  return {
    eval: (x, y, z) => {
      if (y < 1.28) return 1.0
      // Past |x| 0.10 the line climbs steeply (2 m per m), so it meets the shoulder slope once, cleanly,
      // instead of switching off and leaving a flap of shoulder fabric standing up.
      const climb = 2 * Math.max(0, Math.abs(x) - 0.1)
      return back + (front(x) - back) * smoothstep(-0.02, 0.04, z) + climb - y
    },
    snapEps: 0.0025,
  }
}

/**
 * The open front of a jacket, cardigan, blazer or coat: cuts away |x| < halfGap on the front of the torso.
 * Behind z = minZ the value rises steeply instead of jumping, so no edge is split far from the cut line.
 */
export function frontOpeningPlane(halfGap, minZ = 0.03) {
  return {
    eval: (x, y, z, aw) => (aw >= 0.15 ? 1.0 : Math.abs(x) - halfGap + Math.max(0, minZ - z) * 10),
    snap: (x, y, z, aw) => (aw >= 0.15 || z <= minZ ? [x, y, z] : [Math.sign(x || 1) * halfGap, y, z]),
    snapEps: 0.002,
  }
}

/** Sleeve cut 2 cm above the wrist, from the un-posed wrist position. */
export function wristCuffDist(wrist) {
  return armAxisDist(wrist[0], wrist[1], wrist[2]) - 0.02
}
