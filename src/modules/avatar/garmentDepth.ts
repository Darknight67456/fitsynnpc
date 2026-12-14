/**
 * Depth bias for a garment layer (more negative = drawn in front where surfaces coincide).
 *
 * Only the constant part of polygon offset is used. The slope-scaled part grows where a
 * surface is seen edge-on, so trousers at the hip sides were pulled centimetres forward,
 * through the shirt worn over them.
 */
export function garmentDepthOffset(layer: number): {
  polygonOffsetFactor: number
  polygonOffsetUnits: number
} {
  return { polygonOffsetFactor: 0, polygonOffsetUnits: layer }
}
