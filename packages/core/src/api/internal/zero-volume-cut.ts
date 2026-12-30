/**
 * 正则化布尔 cut 的零体积判定（faijs 层组合内核原语）。
 *
 * 语义：`int(base) ∩ int(tool) = ∅`（tool 与 base 分离，或只沿面/边/点接触）时，
 * 正则化布尔定义 `base \ tool = base`，直接跳过内核 cut，返回 base 原样（原拓扑、
 * 原名）。判定只组合内核已有 OCCT 原语：
 * 1. `getBoundingBox` 轴分离（≤ OCCT `Precision::Confusion()` = 1e-7）⇒ 必为零体积；
 * 2. 否则 `intersect(base, tool)` + `getVolume` 计算公共体积：正值直接判定非零；
 * 3. 公共体积≈0 时（共面端面可能让 BOPCommon 退化返回空/近零），若引擎支持
 *    `classifyPoint`（occt-wasm 5.29+ `BRepClass3d_SolidClassifier`），再用三态
 *    点分类复核候选点：存在同时落在双方内部的点（或一方内部含另一方边界点）
 *    即为真实内部交叠，不判零体积；否则按零体积处理。
 *
 * 为什么不在内核封装层做：occt-wasm 只封装 OCCT 原语，判定/阈值/no-op 决策属于
 * faijs 语义层（见 docs/plans/2026-12-24-boolean-regularization-and-split-completeness-plan.md）。
 */

import type {
  BrepBoundingBox,
  BrepHandle,
  BrepPointClassification,
  BrepVec3,
} from '../../brep/engine/types'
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

    // 快速正向证据：只要有采样点同时落在双方内部（或一方内部含另一方边界点），
    // 就存在真实内部交叠，无需再做昂贵的 common+volume 探测（后者几乎等于一次
    // 完整布尔，常成为 cut 的翻倍开销）。
    if (typeof kernel.classifyPoint === 'function') {
      let smallEnough = true
      try {
        if (kernel.getSubShapes(base, 'face').length > 64) smallEnough = false
      } catch { /* ignore */ }
      if (smallEnough && hasInteriorOverlapByClassification(kernel, base, tool)) return false
    }

    // 正公共体积是真实交叠的充分证据；但公共体积≈0 不能直接判零体积：
    // OCCT BOPCommon 在共面端面等退化场景可能返回空/近零（如 016
    // Part__Feature009 的刀体完全在基体内、端面与基体端面共面）。
    let commonVolumeIsZero = false
    // 探测在副本上做：部分内核（brepkit）的布尔会破坏/消耗操作数，绝不能拿调用方的
    // base/tool 直接探测（否则随后的真实 cut 会拿到被破坏的几何）。
    const baseProbe = kernel.copy(base)
    const toolProbe = kernel.copy(tool)
    let common: BrepHandle | undefined
    try {
      common = kernel.intersect(baseProbe, toolProbe)
      const commonVolume = Math.abs(kernel.getVolume(common))
      const baseVolume = Math.abs(kernel.getVolume(baseProbe))
      commonVolumeIsZero = commonVolume <= VOLUME_REL_TOL * Math.max(1, baseVolume)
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
    if (!commonVolumeIsZero) return false

    // 公共体积判零时再用三态点分类复核（occt-wasm 5.29+ classifyPoint）：
    // 只要能在两个实体内部同时找到一点（或一方内部含另一方边界上的点），
    // 就存在真实内部交叠，不是零体积 cut。点分类不受共面布尔退化影响。
    if (typeof kernel.classifyPoint === 'function') {
      if (hasInteriorOverlapByClassification(kernel, base, tool)) return false
    }
    return true
  } catch {
    // 原语不支持或本次求交失败：不拦截，交回内核正常 cut 流程。
    return false
  }
}

function isFinitePoint(p: BrepVec3 | undefined): p is BrepVec3 {
  return (
    p !== undefined &&
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    Number.isFinite(p.z) &&
    Math.abs(p.x) < UNBOUNDED &&
    Math.abs(p.y) < UNBOUNDED &&
    Math.abs(p.z) < UNBOUNDED
  )
}

function boxCenter(box: BrepBoundingBox): BrepVec3 {
  return {
    x: (box.xmin + box.xmax) / 2,
    y: (box.ymin + box.ymax) / 2,
    z: (box.zmin + box.zmax) / 2,
  }
}

/**
 * 从实体自身提取稳定候选点（质心、包围盒中心、顶点、边中点、面质心）。
 * 候选点不要求一定在实体内部：调用方对每个点同时做 base/tool 三态分类，
 * 只有落在双方内部（或一方内部 + 另一方边界）时才作为交叠证据。
 */
function samplePoints(kernel: BrepEngineApi, shape: BrepHandle): BrepVec3[] {
  const pts: BrepVec3[] = []
  const push = (p: BrepVec3 | undefined): void => {
    if (isFinitePoint(p)) pts.push(p)
  }
  let n = 0
  const cap = 32
  try { push(kernel.getCenterOfMass(shape)) } catch { /* ignore */ }
  try { push(boxCenter(kernel.getBoundingBox(shape))) } catch { /* ignore */ }
  try {
    const vertices = kernel.getSubShapes(shape, 'vertex')
    for (const vertex of vertices) {
      if (n++ >= cap) break
      push(kernel.vertexPosition(vertex))
    }
  } catch { /* ignore */ }
  try {
    const faces = kernel.getSubShapes(shape, 'face')
    let fc = 0
    for (const face of faces) {
      if (n++ >= cap || fc >= 8) break
      fc++
      try { push(kernel.surfaceCenterOfMass(face)) } catch { /* skip */ }
    }
  } catch { /* ignore */ }
  try {
    const edges = kernel.getSubShapes(shape, 'edge')
    let ec = 0
    for (const edge of edges) {
      if (n++ >= cap || ec >= 6) break
      ec++
      try {
        const range = kernel.curveParameters(edge)
        push(kernel.curvePointAtParam(edge, (range.first + range.last) / 2))
      } catch { /* skip */ }
    }
  } catch { /* ignore */ }
  return pts
}

function hasInteriorOverlapByClassification(
  kernel: BrepEngineApi,
  base: BrepHandle,
  tool: BrepHandle,
): boolean {
  // 先用每形状两个最便宜的代表点（质心 / bbox 中心）做一次快速证明：
  // 实体内部贯通的常见 cut（孔/槽/斜切）通常第一个点即可证明内部交叠，
  // 免去采样边面中心的昂贵桥接（多刀链式 cut 上尤其明显）。
  const quick = (from: BrepHandle, other: BrepHandle): boolean => {
    const pts: BrepVec3[] = []
    try { const p = kernel.getCenterOfMass(from); if (isFinitePoint(p)) pts.push(p) } catch { /* ignore */ }
    try { const p = boxCenter(kernel.getBoundingBox(from)); if (isFinitePoint(p)) pts.push(p) } catch { /* ignore */ }
    for (const p of pts) {
      const a = classifyAt(kernel, from, p)
      if (a === 'unknown' || a === 'out') continue
      const b = classifyAt(kernel, other, p)
      if (statesProveInteriorOverlap(a, b)) return true
    }
    return false
  }
  if (quick(tool, base) || quick(base, tool)) return true
  const check = (from: BrepHandle, other: BrepHandle): boolean => {
    for (const p of samplePoints(kernel, from)) {
      const a = classifyAt(kernel, from, p)
      if (a === 'unknown' || a === 'out') continue
      const b = classifyAt(kernel, other, p)
      if (statesProveInteriorOverlap(a, b)) return true
    }
    return false
  }
  // 先查刀具：刀具通常面数很少，且其表面/顶点落在 base 内部是最常见证据。
  return check(tool, base) || check(base, tool)
}

function classifyAt(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  point: BrepVec3,
): BrepPointClassification {
  try {
    const state = String(kernel.classifyPoint!(shape, point, CONFUSION)).toLowerCase()
    if (state === 'in' || state === 'on' || state === 'out') return state
  } catch {
    /* fall through */
  }
  return 'unknown'
}

function statesProveInteriorOverlap(
  a: BrepPointClassification,
  b: BrepPointClassification,
): boolean {
  return (
    (a === 'in' && (b === 'in' || b === 'on')) ||
    (b === 'in' && (a === 'in' || a === 'on'))
  )
}
