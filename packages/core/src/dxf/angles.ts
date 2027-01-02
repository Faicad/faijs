/**
 * dxf — angle helpers shared by the document model and the writer/reader.
 *
 * Kept in a leaf module so `document.ts` and `write.ts` do not form a runtime
 * import cycle (the writer only needs `DxfDocument` as a type).
 *
 * @module
 */

/**
 * Normalise an ARC sweep to a positive counter-clockwise angle in (0, 2π].
 * @param startAngle - startAngle
 * @param endAngle - endAngle
 * @returns number
 */
export function normalizeSweep(startAngle: number, endAngle: number): number {
  let sweep = (endAngle - startAngle) % (2 * Math.PI)
  if (sweep <= 0) sweep += 2 * Math.PI
  return sweep
}

/**
 * Normalise a DXF degree angle to radians in [0, 2π).
 * @param deg - deg
 * @returns number
 */
export function degToRad(deg: number): number {
  const rad = (deg * Math.PI) / 180
  const twoPi = 2 * Math.PI
  return ((rad % twoPi) + twoPi) % twoPi
}

/**
 * Convert radians to DXF degrees in [0, 360).
 * @param rad - rad
 * @returns number
 */
export function radToDeg(rad: number): number {
  const deg = (rad * 180) / Math.PI
  return ((deg % 360) + 360) % 360
}
