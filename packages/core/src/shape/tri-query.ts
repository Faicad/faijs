/**
 * shape/tri-query — 只读 Shape 自带三角载荷的查询（派生物上的反查）。
 *
 * 方案 §6.1 的第三条不变量：三角化是**派生物**，可以随 Shape 携带。因此「在三角
 * 载荷上找最近面」属于对派生物的查询，不是对 mesh 引擎的依赖——本文件不 import
 * `mesh/**`、`sdf/**`、`manifold`，只吃 `shape.positions` / `shape.indices`。
 *
 * 它服务的场景是 `cad.faceNormal(of, anchor)` 的兜底路径：调用方只给了一个拾取点
 * （没有 faceOrdinal 拓扑引用），只能按「面心最近 + 法向相近」挑一个三角面。
 */

import { Vec3 as Vec3C } from '../math3d'
import type { Shape, Vec3, FaceDescriptor } from './types'

/**
 * Find the face nearest to an anchor (a pick point plus an optional reference
 * normal). Used for GeomRef faceNormal evaluation: faces whose
 * normal is closer to the target normal are weighted more favorably.
 *
 * @param shape - the shape whose tessellation payload is searched.
 * @param anchor - the target point with an optional reference normal.
 * @returns the closest face descriptor, or null when the mesh has no faces.
 */
export function faceAt(shape: Shape, anchor: { point: Vec3; normal?: Vec3 }): FaceDescriptor | null {
  const targetPoint = new Vec3C(anchor.point[0], anchor.point[1], anchor.point[2])
  const targetNormal = anchor.normal ? new Vec3C(anchor.normal[0], anchor.normal[1], anchor.normal[2]) : null

  let bestDist = Infinity
  let bestFace: FaceDescriptor | null = null

  const indices = shape.indices
  const positions = shape.positions

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3
    const b = indices[i + 1] * 3
    const c = indices[i + 2] * 3

    const va = new Vec3C(positions[a], positions[a + 1], positions[a + 2])
    const vb = new Vec3C(positions[b], positions[b + 1], positions[b + 2])
    const vc = new Vec3C(positions[c], positions[c + 1], positions[c + 2])

    // 面中心
    const center = new Vec3C().addVectors(va, vb).add(vc).divideScalar(3)
    const dist = center.distanceTo(targetPoint)

    // 面法向
    const normal = new Vec3C()
      .subVectors(vb, va)
      .cross(new Vec3C().subVectors(vc, va))
      .normalize()

    // 如果有目标法向，加权距离（法向不匹配的面惩罚更大）
    let weightedDist = dist
    if (targetNormal) {
      const dot = Math.abs(normal.dot(targetNormal))
      weightedDist = dist / (dot + 0.01) // 法向越匹配，权重越小
    }

    if (weightedDist < bestDist) {
      bestDist = weightedDist
      const area = new Vec3C()
        .subVectors(vb, va)
        .cross(new Vec3C().subVectors(vc, va))
        .length() / 2
      bestFace = {
        center: [center.x, center.y, center.z],
        normal: [normal.x, normal.y, normal.z],
        area,
      }
    }
  }

  return bestFace
}