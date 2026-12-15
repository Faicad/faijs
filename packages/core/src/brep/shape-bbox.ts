/**
 * brep/shape-bbox — Shape 的轴对齐包围盒查询。
 *
 * **内核优先**：只要有 BREP 句柄就问内核（`kernel.getBoundingBox`，带三角化的二级
 * 兜底），包围盒是精确几何量，不是三角化派生量——三角化密度会随显示设置变化，
 * 拿三角汤统计包围盒会把「显示精度」混进「几何事实」。
 *
 * 无句柄时（`cad_mesh` 产物等纯网格数据）才退化为三角缓冲直接统计：那类对象本来
 * 只有三角数据，这就是它的真实边界。
 *
 * 本文件属于 BREP 侧，只允许依赖内核与 shape 契约，不得 import `mesh/**`。
 */

import type { Shape, Vec3 } from '../shape/types'
import type { BrepHandle } from './engine/types'
import { brepOf } from '../shape'
import { getBrepApi } from './handle-bridge'
import { getSolidBoundingBox } from './brep-utils'
import { isMeshShape } from '../shape/mesh-shape'

/**
 * 查询 Shape 的轴对齐包围盒。
 * @param shape - 目标几何（BREP 实体/复合体，或无句柄的网格数据）。
 * @returns 最小角点与最大角点（模型局部坐标，单位 mm）。
 */
export function shapeBoundingBox(shape: Shape): { min: Vec3; max: Vec3 } {
  const handle = brepOf(shape)
  if (handle !== undefined) {
    return getSolidBoundingBox(getBrepApi(), handle as BrepHandle)
  }

  const acc = { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3 }
  let seen = false
  const collect = (value: unknown): void => {
    if (isMeshShape(value)) {
      for (const child of value.children ?? []) collect(child)
      const positions = value.positions
      for (let i = 0; i < positions.length; i += 3) {
        seen = true
        for (let k = 0; k < 3; k++) {
          const v = positions[i + k]
          if (v < acc.min[k]) acc.min[k] = v
          if (v > acc.max[k]) acc.max[k] = v
        }
      }
    }
  }
  collect(shape)

  if (!seen) {
    throw new TypeError(
      `shapeBoundingBox: E_NO_GEOMETRY — the shape carries neither a BREP handle nor mesh positions`,
    )
  }
  return acc
}

/**
 * 查询 Shape 的包围盒中心点。
 * @param shape - 目标几何。
 * @returns 包围盒中心 `[x,y,z]`（模型局部坐标，单位 mm）。
 */
export function shapeBoundingBoxCenter(shape: Shape): Vec3 {
  const { min, max } = shapeBoundingBox(shape)
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
}

/**
 * 查询 Shape 的包围盒尺寸（各轴跨度）。
 * @param shape - 目标几何。
 * @returns 尺寸 `[dx,dy,dz]`（单位 mm）。
 */
export function shapeBoundingBoxSize(shape: Shape): Vec3 {
  const { min, max } = shapeBoundingBox(shape)
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
}