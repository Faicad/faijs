/**
 * shape/rigid-transform — 三角载荷上的刚体变换（绕 pivot 旋转 + 平移）。
 *
 * 归属：**纯数据**。只读 `shape.positions` / `shape.indices`，不碰 BREP 句柄、不碰
 * manifold、不碰 wasm。BREP 侧的整件变换走 `brep/brep-ops.applyTransformBrep`（改句柄），
 * mesh 侧（`cad_mesh.translate|rotate`、装配回放对网格成员的烘焙）共用本实现。
 *
 * 数学：p' = R·(p − pivot) + pivot + translation，与 `applyTransformBrep` 完全等价。
 */

import type { Shape } from './types'

/** Matrix × vector (3x3 * 3). */
function mat3MulVec(m: number[], v: [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ]
}

/**
 * Apply an assembly transform to a mesh shape: rotate the vertices about the
 * pivot, then translate. The rotation is applied via the precomputed 3x3
 * rotation matrix; the quaternion is carried along for source fidelity.
 *
 * ⚠️ 它**只改三角载荷**：传入带 BREP 句柄的 Shape 会让句柄与顶点失配，因此 cad 面
 * 不暴露它；cad 侧整件变换请用 `applyTransformBrep` 或 `cad.place` 族 op。
 * @param shape - the mesh shape to transform.
 * @param quaternion - source rotation as an (x, y, z, w) quaternion (informational).
 * @param pivot - rotation pivot point in mm.
 * @param translation - translation applied after rotation, in mm.
 * @param rotationMatrix - 3x3 rotation matrix as 9 row-major entries.
 * @returns a new shape sharing the same indices with transformed positions.
 */
export function applyTransform(
  shape: Shape,
  quaternion: [number, number, number, number],
  pivot: [number, number, number],
  translation: [number, number, number],
  rotationMatrix: number[],
): Shape {
  void quaternion
  const positions = shape.positions
  const newPositions = new Float32Array(positions.length)

  for (let i = 0; i < positions.length; i += 3) {
    const px = positions[i] - pivot[0]
    const py = positions[i + 1] - pivot[1]
    const pz = positions[i + 2] - pivot[2]

    const rotated = mat3MulVec(rotationMatrix, [px, py, pz])

    newPositions[i] = rotated[0] + pivot[0] + translation[0]
    newPositions[i + 1] = rotated[1] + pivot[1] + translation[1]
    newPositions[i + 2] = rotated[2] + pivot[2] + translation[2]
  }

  return {
    positions: newPositions,
    indices: shape.indices,
  }
}