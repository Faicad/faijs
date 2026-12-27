/**
 * api loft — 放样（基础）：多截面按序蒙皮生成体。**两内核都支持**。
 *
 * 为什么不是 occt-only（方案 2026-10-10-sweep-loft-dual-engine-plan §3 总览 / §5）：
 * 基础放样（等顶点数的有序截面蒙皮）两个内核都能做 —— occt 走原生 `loft`
 * （`BRepOffsetAPI_ThruSections`），brepkit 走 `loft` / `loftSmooth` /
 * `loftWithOptions`；差异（brepkit 只吃 face）由适配器消化，op 层只看到中立名
 * `BrepEngineApi#loft`。
 *
 * ⚠️ brepkit 的后端对**顶点数不一致**的截面（如圆 → 方）会把所有截面重采样到
 * 最大顶点数再蒙皮（operations/loft.rs），2026-10-14 起直接放行，不再执行前报
 * `E_LOFT_SECTION_MISMATCH`。`startPoint`（起点退化）与
 * `tolerance` 只有 occt 有 → 归 `cad.loftAdvanced`。
 */

import type { Shape } from '../shape/types'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import { getBackends, getCurrentStmt } from '../runtime-state'
import { getBrepApi, getOcctBrepApi } from '../brep/handle-bridge'
import { BREP_HASH_BOUND, type BrepEvolutionData, type BrepHandle } from '../brep/engine/types'
import { hasNativeHistory } from '../brep/engine/native-history'
import { resolveOpOrigin } from '../topology/journal/origin-context'
import { attachJournal, buildOrdinalBirthJournal } from './internal/topo-tracking'
import { decodeSubShapeEvolution, type TrackedSubShapeInput } from '../brep/subshape-evolution'
import { formatRoleName, generated } from '../topology/naming/role-name'
import { brepOf, fromBrep, hasBrep } from '../shape'
import { assertArray } from './assert'
import { recordConstructRoles } from './construct-roles'
import { occtLoftWithHistory, occtMakeVertex } from './brep-operations/sweepFns'
import { solidToShape } from '../brep/brep-ops'
import { toProfileWireView } from './internal/profile-wire'
import { analyzeLoftInput, formatLoftSectionFailure } from './internal/loft-diagnostics'
import { tryPlanarRuledLoft } from './internal/planar-ruled-loft'
import { FaijsError, faijsError } from './faijs-error'

/** 放样配置（基础 = 两内核交集）。 */
export interface LoftOptions {
  /** 直线插值（ruled）。默认 true。 */
  ruled?: boolean
  /** 输出形态：'solid'（默认，闭合成实体）或 'surface'（仅蒙皮壳体，走 kernel.loftShell）。 */
  as?: 'solid' | 'surface'
  /** 终点（退化到点的蒙皮）。 */
  endPoint?: readonly [number, number, number] | { x: number; y: number; z: number }
  /**
   * 首尾相接的闭合放样（无端盖）。至少 3 个截面；首截面会再追加到末尾，
   * 先放样为壳，再缝合、固化成实体。**occt / smlib 支持**（smlib 适配器提供
   * `loftShell` + 单壳直通 `sew`；brepkit 无 `loftShell`，显式失败）。
   */
  closed?: boolean
  /** 输出 I_LOFT_INPUT 截面诊断（截面数/顶点/边/绕向/是否线性排列）。 */
  diagnose?: boolean
  /** 显式出生拓扑 originKey（直接 API 调用用；脚本面缺省取变量绑定名）。 */
  originKey?: string
}

/** PointInput → BrepVec3（旧 toVec3 同口径）。 */
function toVec3(p: NonNullable<LoftOptions['endPoint']>): { x: number; y: number; z: number } {
  if (Array.isArray(p) && p.length >= 3) return { x: p[0]!, y: p[1]!, z: p[2]! }
  const o = p as { x: number; y: number; z: number }
  return { x: o.x, y: o.y, z: o.z }
}

/** BREP 路径：按序蒙皮各截面（wire 视图 → L1 中立名 → fromBrep 收养）。 */
function loftBrep(sections: Shape[], opts?: LoftOptions): Shape {
  assertArray(sections, 'sections')
  if (sections.length === 0) {
    throw faijsError('E_LOFT_NO_SECTIONS', 'loft requires a non-empty array of section shapes', { hint: 'loft 需要非空的截面形状数组（至少两个截面）。' })
  }
  if (sections.some((s) => !hasBrep(s))) {
    throw faijsError('E_LOFT_NO_BREP', 'loft requires a BREP handle on every section (mesh-only shape has none)', {
      hint: 'pass wire or face sections built by cad.profile / cad.circleArc / face extraction',
    })
  }
  const { ruled = true, endPoint, closed = false, as = 'solid' } = opts ?? {}
  if (as !== 'solid' && as !== 'surface') {
    throw faijsError('E_LOFT_BAD_AS', `loft opts.as must be 'solid' or 'surface', got ${JSON.stringify(as)}`, { hint: 'loft 的 opts.as 只能是 "solid" 或 "surface"。' })
  }
  if (closed && endPoint !== undefined) {
    throw faijsError('E_LOFT_CLOSED_ENDPOINT', 'closed loft cannot take endPoint', { hint: '闭合 loft 不能同时传 endPoint。' })
  }
  if (closed && sections.length < 3) {
    throw faijsError('E_LOFT_CLOSED_SECTIONS', 'closed loft needs at least 3 sections', { hint: '闭合 loft 至少需要 3 个截面；只有两个截面时去掉 closed。' })
  }
  if (as === 'surface' && endPoint !== undefined) {
    throw faijsError('E_LOFT_SURFACE_ENDPOINT', 'loft with as:"surface" cannot take endPoint', { hint: 'loft 设置 as:"surface" 时不能传 endPoint。' })
  }
  const kernel = getOcctBrepApi()
  // 每截面：wire 直用；面取外环（孔环不参与放样）。
  const wireViews = sections.map((s) => toProfileWireView(s))
  // 输入诊断（I_LOFT_INPUT / winding mismatch / linear stack 警告）在快路径之前统一发射，
  // 纯平面直纹路径同样可见（P0-1 契约：diagnose:true 必发 I_LOFT_INPUT）。
  const analysis = analyzeLoftInput(kernel, wireViews, ruled, opts?.diagnose, 'loft')
  // 两平行平面多边形截面 + ruled：直接构造纯平面侧片（避免 OCCT ruled loft 产出 B 样条面）。
  // 不适用时返回 applied:false 交回既有内核路径；拓扑不匹配/四边形不共面会显式报错。
  if (as === 'solid' && ruled && !closed && endPoint === undefined && sections.length === 2) {
    const planar = tryPlanarRuledLoft(kernel, sections, { diagnose: opts?.diagnose })
    if (planar.applied) return planar.shape
  }
  try {
    if (as === 'surface') {
      // Shell-only output: reuse the same loftShell primitive that closed loft
      // already relies on; never call makeSolid/sew.
      const loop = closed
        ? [...wireViews.map((w) => w.wrapped), wireViews[0]!.wrapped]
        : wireViews.map((w) => w.wrapped)
      const shell = kernel.loftShell(loop, ruled)
      return fromBrep(solidToShape(kernel, shell), { solid: shell })
    }
    if (closed) {
      // Repeat the first section, loft as an open shell, sew the seam, then solidify.
      const loop = [...wireViews.map((w) => w.wrapped), wireViews[0]!.wrapped]
      const shell = kernel.loftShell(loop, ruled)
      const sealed = kernel.sew([shell], 1e-6)
      const solid = kernel.makeSolid(sealed)
      const outClosed = fromBrep(solidToShape(kernel, solid), { solid })
      recordConstructRoles(kernel, solid, 'loft')
      return outClosed
    }
    const wireHandles = wireViews.map((w) => w.wrapped)
    // Pure solid open loft: native history tracks section edges → side faces
    // and first/last caps. Face-level coverage stays 'roles' (loft tracks wires,
    // not faces); edge-level data directly supports sides-generated queries.
    const useNativeHistory =
      as === 'solid' &&
      !closed &&
      getBackends().config.brepEngineId === 'occt' &&
      hasNativeHistory('loftWithHistory')
    if (useNativeHistory) {
      let endVertex: BrepHandle | undefined
      let evo: BrepEvolutionData
      try {
        if (endPoint !== undefined) {
          const p = toVec3(endPoint)
          endVertex = occtMakeVertex(p.x, p.y, p.z)
        }
        evo = occtLoftWithHistory(
          wireHandles,
          ruled,
          [],
          endVertex !== undefined ? { end: endVertex } : undefined,
        )
      } finally {
        if (endVertex !== undefined) {
          try { kernel.release(endVertex) } catch { /* already released */ }
        }
      }
      let h = evo.result
      try { if (Number(kernel.getVolume(h)) < 0) h = kernel.reverseShape(h) } catch { /* non-solid fallback */ }
      const tracked: TrackedSubShapeInput[] = []
      const seen = new Set<number>()
      for (const w of wireHandles) {
        let key: number
        try { key = kernel.hashCode(w, BREP_HASH_BOUND) } catch { key = w }
        if (seen.has(key)) continue
        seen.add(key)
        tracked.push({ shape: w, inputIndex: tracked.length })
      }
      const decoded = decodeSubShapeEvolution(kernel, { ...evo, result: h }, tracked)
      const roles = new Map<string, number[]>()
      const faceHashes = kernel.subShapeHashes(h, 'face', BREP_HASH_BOUND)
      for (let i = 0; i < faceHashes.length; i++) {
        roles.set(formatRoleName(generated('loft', i)), [faceHashes[i]!])
      }
      const origin = String(getCurrentStmt()?.id ?? '')
      const out = fromBrep(solidToShape(kernel, h), {
        solid: h,
        roleTable: new Map([[origin, roles]]),
        evolutionSource: { edges: decoded.edges, caps: decoded.caps },
      })
      recordConstructRoles(kernel, h, 'loft')
      return out
    }
    let h = kernel.loft(
      wireHandles,
      ruled,
      endPoint !== undefined ? toVec3(endPoint) : undefined,
    )
    try { if (Number(kernel.getVolume(h)) < 0) h = kernel.reverseShape(h) } catch { /* non-solid fallback */ }
    const out = fromBrep(solidToShape(kernel, h), { solid: h })
    recordConstructRoles(kernel, h, 'loft')
    return out
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    throw new FaijsError("E_LOFT_FAILED", `E_LOFT_FAILED: loft failed${formatLoftSectionFailure(analysis)}: ${raw}`, { hint: 'loft 失败：检查各截面点数/绕向是否一致、是否位于不同平行平面，必要时简化截面。', cause: e })
  } finally {
    // 面→外环产出的 wire 是 arena 新句柄（曲线借用不 release）
    for (const w of wireViews) {
      if (!w.borrowed) {
        try { kernel.release(w.wrapped) } catch { /* 已释放 */ }
      }
    }
  }
}

/**
 * 放样：按给定顺序在截面之间蒙皮生成体。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name loft
 * @note 基础 op：**occt 与 brepkit 两内核都支持**（occt `BRepOffsetAPI_ThruSections`；
 *       brepkit `loft` / `loftSmooth` / `loftWithOptions`）。截面可为 wire 或面
 *       （面取其外环），至少 2 个；`endPoint` 可做终点退化到点的蒙皮。选项集 =
 *       两内核交集 = `{ ruled, endPoint }` —— `startPoint` 与 `tolerance` 只有 occt
 *       有，用 `cad.loftAdvanced`。默认 `ruled: true` 下，两个平行平面多边形截面走
 *       纯平面直纹构造（侧面全为 `plane`，结果 `meta.metadata['faijs:loftSurfaceTypes']`
 *       记录面型统计），拓扑不匹配/对应边不共面会报
 *       `E_LOFT_PLANAR_RULED_UNSUPPORTED`（不支持纯平面直纹），不静默产出 B 样条面；
 *       含曲线/样条或非平行截面仍走既有内核路径。brepkit 链对顶点数不一致的截面（如圆 → 方）
 *       由内核重采样兜底，直接可达。
 * @returns Shape 放样体；`as: 'surface'` 时为只含蒙皮壳的 surface/shell（非实体）。
 * @param sections - 有序截面集合（wire 或面；面取其外环）。type:Shape[] required:true
 * @param opts - 放样配置（ruled / endPoint / as，`as:'surface'` 复用 `loftShell`，`closed:true` 输出闭合壳体）。type:LoftOptions required:false
 * @example
 * const bottom = cad.profile({ contours: [{ segments: [
 *   { kind: 'line', x1: -5, y1: -5, x2: 5, y2: -5 },
 *   { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 },
 *   { kind: 'line', x1: 5, y1: 5, x2: -5, y2: 5 },
 *   { kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },
 * ] }] })
 * const top = cad.translate(cad.profile({ contours: [{ segments: [
 *   { kind: 'line', x1: -3, y1: -3, x2: 3, y2: -3 },
 *   { kind: 'line', x1: 3, y1: -3, x2: 3, y2: 3 },
 *   { kind: 'line', x1: 3, y1: 3, x2: -3, y2: 3 },
 *   { kind: 'line', x1: -3, y1: 3, x2: -3, y2: -3 },
 * ] }] }), [0, 0, 20])
 * const body = cad.loft([bottom, top])
 */
export const loft = defineOp({
  name: 'loft',
  partial: true,
  brep(sections: Shape[], opts?: LoftOptions) {
    const out = loftBrep(sections, opts)
    const origin = resolveOpOrigin(undefined, opts?.originKey)
    if (origin !== undefined) {
      const solid = brepOf(out) as BrepHandle | undefined
      if (solid !== undefined) {
        try { attachJournal(out, buildOrdinalBirthJournal(getBrepApi(), solid, origin, 'loft')) } catch { /* optional */ }
      }
    }
    return out
  },
  naming: { kind: 'unmodeled', reason: 'lofted-body face vocabulary not defined' } as Provenance,

  paramDims: {},
})
