/**
 * mesh 查询 API
 *
 * 提取来源：transform-store 的 compute*BoundingBox
 * 这些函数不产生几何，供 GeomRef 求值与面板显示使用。
 */

import type { Shape, Vec3, BoundingBox } from '@faicad/faijs/shape/types'

// faceAt 的唯一实现在 shape/tri-query（只读 Shape 自带三角载荷，不依赖 mesh 引擎）。
export { faceAt } from '@faicad/faijs/shape/tri-query'

/**
 * Compute the axis-aligned bounding box of a shape.
 *
 * @param shape - the shape to measure.
 * @returns the min/max bounding box.
 */
export function boundingBox(shape: Shape): BoundingBox {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < shape.positions.length; i += 3) {
    const x = shape.positions[i]
    const y = shape.positions[i + 1]
    const z = shape.positions[i + 2]
    if (x < min[0]) min[0] = x
    if (y < min[1]) min[1] = y
    if (z < min[2]) min[2] = z
    if (x > max[0]) max[0] = x
    if (y > max[1]) max[1] = y
    if (z > max[2]) max[2] = z
  }
  return { min, max }
}

/**
 * Compute the center of a shape's bounding box.
 *
 * @param shape - the shape to measure.
 * @returns the bounding-box center as a Vec3.
 */
export function bboxCenter(shape: Shape): Vec3 {
  const bb = boundingBox(shape)
  return [
    (bb.min[0] + bb.max[0]) / 2,
    (bb.min[1] + bb.max[1]) / 2,
    (bb.min[2] + bb.max[2]) / 2,
  ]
}

/**
 * Compute the enclosed volume of a closed triangle mesh using the divergence
 * theorem.
 *
 * @param shape - the shape to measure.
 * @returns the volume in mm³.
 */
export function volume(shape: Shape): number {
  let vol = 0
  const indices = shape.indices
  const positions = shape.positions
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3
    const b = indices[i + 1] * 3
    const c = indices[i + 2] * 3
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2]
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2]
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2]
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }
  return Math.abs(vol)
}
