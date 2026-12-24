/**
 * 布尔减「贴面减除」旧防护：已废弃，仅作为显式 `clearance > 0` 的兼容分支保留。
 *
 * 历史（2026-11-03 方案 L3）：`cad.subtract` / `cad.boolean('cut')` 曾在 `cut` 时
 * **默认**调用本模块，按轴对齐 bbox 面距检测「贴面」，并在 tool 上外扩
 * `COINCIDENT_EPS = 0.01mm` 薄壳，用「越出/侵入」绕过内核零体积相交。
 *
 * 为什么不作为默认（方案 2026-12-24）：正则化布尔下 `int(A) ∩ int(B) = ∅` 时
 * `A \ B = A` 是合法 no-op，不需要外扩；bbox 近似整体包围盒会假阳性/漏判
 * （compound 内部 solid 贴面漏判、旋转/圆柱 tool 切出方形薄坑），且外扩改变了
 * 建模语义。默认路径已改为内核正则化（`occt-wasm` cut no-op）；本模块只在调用方
 * 显式传 `clearance > 0` 时运行（deprecated 兼容分支），新代码请自行给 tool 留余量。
 */

import type { BrepHandle, BrepVec3, BrepBoundingBox } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'

/** 旧默认外扩余量（mm）。已废弃：不再作为任何默认值，仅保留常量供显式 clearance 兼容分支与单测引用。 */
export const COINCIDENT_EPS = 0.01

/**
 * 「tool 位于 base 外」判定容差（mm）：面距 < clearance 只是必要条件，还要求 tool 的
 * 该轴极面不越过 base 面。否则浅侵入（交叠深度 < clearance，如 0.005mm）会被误判成
 * 零体积贴面，外扩薄壳按 tool 包围盒放大刀具体积。
 */
const OUTSIDE_EPS = 1e-9

/** 贴面减除兼容分支选项（`cad.boolean('cut', …)` / `cad.subtract(…, options)` 支持）。 */
export interface CoincidentCutOptions {
  /**
   * 贴面外扩余量（mm）。已废弃。默认 `0`（不启用；零体积相交由正则化布尔 no-op 处理）；
   * 仅显式传 `> 0` 时按旧 bbox 薄壳实现外扩并输出 deprecated 诊断。
   */
  clearance?: number
}

/** 轴→bbox 字段映射。 */
const MIN_KEY: Record<'x' | 'y' | 'z', keyof BrepBoundingBox> = { x: 'xmin', y: 'ymin', z: 'zmin' }
const MAX_KEY: Record<'x' | 'y' | 'z', keyof BrepBoundingBox> = { x: 'xmax', y: 'ymax', z: 'zmax' }
const AXES: readonly ('x' | 'y' | 'z')[] = ['x', 'y', 'z']

/** 一片 ε 厚薄壳（加在 tool 的某个 bbox 面外侧）。 */
export interface CoincidentShell {
  axis: 'x' | 'y' | 'z'
  /** 'min'：加在 tool 该轴 -axis 面外侧；'max'：加在 +axis 面外侧。 */
  side: 'min' | 'max'
  corner1: BrepVec3
  corner2: BrepVec3
}

/**
 * 检测 `(baseBox, toolBox)` 的零体积贴面轴，返回需要在 tool 哪些 bbox 面外侧补薄壳。
 *
 * 判定范围（2026-11-03 实测定论）：只修正**零体积相交**——
 * - tool 底面贴 base 顶面（tool 完全在 base 外 / 该轴无交叠）：
 *   `|tMin - bMax| < ε && tMin >= bMax - OUTSIDE_EPS`
 * - tool 顶面贴 base 底面（同上，另一侧）：
 *   `|tMax - bMin| < ε && tMax <= bMin + OUTSIDE_EPS`
 * 这两种情形布尔减交叠体积为零（或近乎为零），内核无体积可减 ⇒ 残留/静默失败。
 *
 * **不**修正「tool 已侵入 base、某面恰好贴 base 表面」（`|tMax - bMax| < ε` /
 * `|tMin - bMin| < ε`，如槽底=板底的沉槽、全厚贯穿孔）：交叠为正体积，CSG 内核
 * 对共面边界的处理正常（copy1 ⑤ 横带 / ⑦ 孔实证 raycheck 通过），外扩纯属多余。
 *
 * @param baseBox 被减体（base）的 bbox。
 * @param toolBox 刀具体（tool）的 bbox。
 * @param clearance 共面判定阈值（mm）：bbox 面距离 < 该值判为贴面；≤ 0 时不检测。
 * @returns 需要在 tool 上外扩的 ε 薄壳列表（空数组 = 无贴面，不需修正）。
 */
export function detectCoincidentShells(
  baseBox: BrepBoundingBox,
  toolBox: BrepBoundingBox,
  clearance: number,
): CoincidentShell[] {
  const shells: CoincidentShell[] = []
  for (const axis of AXES) {
    const bMin = baseBox[MIN_KEY[axis]]
    const bMax = baseBox[MAX_KEY[axis]]
    const tMin = toolBox[MIN_KEY[axis]]
    const tMax = toolBox[MAX_KEY[axis]]
    const others = AXES.filter((a) => a !== axis)
    const oA0 = others[0]!
    const oA1 = others[1]!

    // tool 底面（-axis 面）贴 base 顶面（+axis 面）⇒ tool 在该轴位于 base 外，零体积。
    // 「位于 base 外」必须显式校验：只按面距判定会把**浅侵入**（tool 越过该面、
    // 交叠深度 < clearance，如 0.005mm）误判成零体积贴面，外扩薄壳按 tool 包围盒
    // 放大刀具体积（055 Body003.Pocket016：多切 0.60762mm³，实测回归
    // test/boolean/coincident-cut-shallow-penetration.test.ts）。
    if (Math.abs(tMin - bMax) < clearance && tMin >= bMax - OUTSIDE_EPS) {
      const corner1: BrepVec3 = { x: 0, y: 0, z: 0 }
      const corner2: BrepVec3 = { x: 0, y: 0, z: 0 }
      corner1[axis] = tMin - clearance
      corner1[oA0] = toolBox[MIN_KEY[oA0]]
      corner1[oA1] = toolBox[MIN_KEY[oA1]]
      corner2[axis] = tMin
      corner2[oA0] = toolBox[MAX_KEY[oA0]]
      corner2[oA1] = toolBox[MAX_KEY[oA1]]
      shells.push({ axis, side: 'min', corner1, corner2 })
    }
    // tool 顶面（+axis 面）贴 base 底面（-axis 面）⇒ 同上，另一侧；同样要求 tool
    // 极面不越过 base 面（tMax <= bMin + OUTSIDE_EPS），浅侵入不得触发。
    if (Math.abs(tMax - bMin) < clearance && tMax <= bMin + OUTSIDE_EPS) {
      const corner1: BrepVec3 = { x: 0, y: 0, z: 0 }
      const corner2: BrepVec3 = { x: 0, y: 0, z: 0 }
      corner1[axis] = tMax
      corner1[oA0] = toolBox[MIN_KEY[oA0]]
      corner1[oA1] = toolBox[MIN_KEY[oA1]]
      corner2[axis] = tMax + clearance
      corner2[oA0] = toolBox[MAX_KEY[oA0]]
      corner2[oA1] = toolBox[MAX_KEY[oA1]]
      shells.push({ axis, side: 'max', corner1, corner2 })
    }
  }
  return shells
}

/**
 * 贴面减除防护：检测 `(base, tool)` 共面并返回修正后的 tool（fuse 上 ε 薄壳）。
 *
 * @param kernel 当前 BREP 引擎（getBoundingBox / makeBoxFromCorners / fuse / release）。
 * @param base 被减体句柄（只读，不释放）。
 * @param tool 刀具体句柄（调用方输入，生命周期归链；修正产物为 fuse 结果，无 roleTable）。
 * @param clearance 共面判定阈值（mm）；≤ 0 时显式关闭（返回 undefined，零行为变化）。
 * @returns 修正后的 tool 句柄（调用方负责在布尔完成后 `release`）；未检测到共面
 *          （或 clearance ≤ 0）返回 `undefined`（原样使用 tool，零行为变化）。
 */
export function coincidentCutProtect(
  kernel: BrepEngineApi,
  base: BrepHandle,
  tool: BrepHandle,
  clearance: number,
): BrepHandle | undefined {
  if (clearance <= 0) return undefined
  const baseBox = kernel.getBoundingBox(base)
  const toolBox = kernel.getBoundingBox(tool)
  const shells = detectCoincidentShells(baseBox, toolBox, clearance)
  if (shells.length === 0) return undefined

  let acc: BrepHandle = tool
  const owned: BrepHandle[] = []
  for (const s of shells) {
    const shell = kernel.makeBoxFromCorners(s.corner1, s.corner2)
    owned.push(shell)
    const prev = acc
    const fused = kernel.fuse(prev, shell)
    if (prev !== tool) owned.push(prev) // tool 是调用方输入，生命周期归链，不释放
    acc = fused
  }
  for (const h of owned) {
    try { kernel.release(h) } catch { /* 已释放 */ }
  }
  return acc
}
