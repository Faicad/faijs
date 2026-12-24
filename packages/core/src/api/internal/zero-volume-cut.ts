/**
 * 正则化布尔 cut 的零体积判定（faijs 层组合内核原语）。
 *
 * 语义：`int(base) ∩ int(tool) = ∅`（tool 与 base 分离，或只沿面/边/点接触）时，
 * 正则化布尔定义 `base \ tool = base`，直接跳过内核 cut，返回 base 原样（原拓扑、
 * 原名）。判定只组合内核已有 OCCT 原语：
 * 1. `getBoundingBox` 轴分离（≤ OCCT `Precision::Confusion()` = 1e-7）⇒ 必为零体积；
 * 2. 否则 `intersect(base, tool)` + `getVolume` 计算精确公共体积，相对 base 体积
 *    判零（阈值 1e-12·max(1, |baseVol|)）。
 *
 * 为什么不在内核封装层做：occt-wasm 只封装 OCCT 原语，判定/阈值/no-op 决策属于
 * faijs 语义层（见 docs/plans/2026-12-24-boolean-regularization-and-split-completeness-plan.md）。
 */

import type { BrepHandle, BrepBoundingBox } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'

/** OCCT `Precision::Confusion()`（mm）。 */
const CONFUSION = 1e-7
/** 视为无界（半空间/无限 tool）的包围盒坐标界。 */
const UNBOUNDED = 1e15
/** 公共体积相对 base 体积的零阈值。 */
const VOLUME_REL_TOL = 1e-12

function isBoundedBox(box: BrepBoundingBox): boolean {
  const vals = [box.xmin, box.ymin, box.zmin, box.xmax, box.ymax, box.zmax]
  return vals.every((v) => Number.isFinite(v) && Math.abs(v) < UNBOUNDED)
}

/**
 * tool 是否是正则化 cut 的合法刀具（实体/多实体粘连，或含实体的 compound）。
 *
 * 线框/面/壳/边/顶点不是合法布尔刀具：保持既有行为（内核报错），
 * 不得把「非 solid 刀具」当作零体积 no-op 静默吞掉。
 *
 * @param kernel - 当前 BREP 引擎
 * @param tool - 待判定的布尔刀具句柄
 * @returns 刀具为实体/多实体粘连或含实体的 compound 时返回 `true`
 */
export function isZeroVolumeCutTool(kernel: BrepEngineApi, tool: BrepHandle): boolean {
  let type: string
  try {
    type = String(kernel.shapeType(tool))
  } catch {
    return false
  }
  if (type === 'solid' || type === 'compsolid') return true
  if (type === 'compound') {
    try {
      return kernel.getSubShapes(tool, 'solid').length > 0
    } catch {
      return false
    }
  }
  return false
}

/**
 * tool 对 base 的 cut 是否为零体积相交（正则化语义下 no-op）。
 *
 * @param kernel - 当前 BREP 引擎（需提供 getBoundingBox / intersect / getVolume / release）。
 * @param base - 被减体句柄。
 * @param tool - 刀具句柄。
 * @returns true 当且仅当 tool 与 base 的实体内点集无交集（含仅边界接触）。
 */
export function isZeroVolumeCut(kernel: BrepEngineApi, base: BrepHandle, tool: BrepHandle): boolean {
  try {
    const baseBox = kernel.getBoundingBox(base)
    const toolBox = kernel.getBoundingBox(tool)
    if (!isBoundedBox(baseBox) || !isBoundedBox(toolBox)) return false
    const overlapX = Math.min(baseBox.xmax, toolBox.xmax) - Math.max(baseBox.xmin, toolBox.xmin)
    const overlapY = Math.min(baseBox.ymax, toolBox.ymax) - Math.max(baseBox.ymin, toolBox.ymin)
    const overlapZ = Math.min(baseBox.zmax, toolBox.zmax) - Math.max(baseBox.zmin, toolBox.zmin)
    if (overlapX <= CONFUSION || overlapY <= CONFUSION || overlapZ <= CONFUSION) return true

    // 探测在副本上做：部分内核（brepkit）的布尔会破坏/消耗操作数，绝不能拿调用方的
    // base/tool 直接探测（否则随后的真实 cut 会拿到被破坏的几何）。
    const baseProbe = kernel.copy(base)
    const toolProbe = kernel.copy(tool)
    let common: BrepHandle | undefined
    try {
      common = kernel.intersect(baseProbe, toolProbe)
      const commonVolume = Math.abs(kernel.getVolume(common))
      const baseVolume = Math.abs(kernel.getVolume(baseProbe))
      return commonVolume <= VOLUME_REL_TOL * Math.max(1, baseVolume)
    } finally {
      for (const h of [common, toolProbe, baseProbe]) {
        if (h === undefined) continue
        try {
          kernel.release(h)
        } catch {
          /* 已释放 */
        }
      }
    }
  } catch {
    // 原语不支持或本次求交失败：不拦截，交回内核正常 cut 流程。
    return false
  }
}