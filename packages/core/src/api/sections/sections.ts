/**
 * api sections — `cad.sections`：BREP 源的逐层截面扫描（返回 `SectionSet`）
 *
 * 与 `cad_mesh.sections` 同名、同参、同产物；差别只在输入类型与 `pts` 的来源
 * （这里是精确交线按 `tol` 离散，那里是三角-平面交点）。契约见 `./contract.ts`。
 *
 * ## 为什么是普通函数而不是 defineOp
 *
 * 返回**纯数据**（非 Shape）。`defineOp` 的 brep 包装会把返回值一律收养为 Shape，
 * 装不下 `SectionSet`。数据型 op 走普通函数是既定口径（先例：`validateSolid`、
 * `measureVolume`；形态二分见 `api/measure-query/index.ts` 文件头）。
 *
 * ## 与 `sectionByPlane` 的分工
 *
 * `sectionByPlane` 是**产物型** op：吐 `Shape`，求不到交线必须报错（原则 9）。
 * 本 op 是**扫描型**：一片层扫过去，空层是合法观测值（"levels 超出包围盒不应该报错"）。
 * 两者不复用同一个 op，因为产物类型与空结果语义都不同。
 */

import type { Shape } from '../../shape/types'
import type { BrepHandle, BrepVec3 } from '../../brep/engine/types'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import { buildSectionFace, chainLoopsDetailed, collectSectionEdges, sampleEdge } from '../section-face'
import type { Point2, Vec3 } from './plane-geometry'
import { project2D } from './plane-geometry'
import type {
  SectionDegenerateDiagnostics,
  SectionLevel,
  SectionRing,
  SectionSet,
  SectionsOptions,
  RawSectionLoop,
} from './contract'
import {
  DEFAULT_AUTO_OFFSET_EPSILON,
  DEFAULT_DIGITS,
  DEFAULT_SECTION_TOL,
  emptyLevel,
  expandLevels,
  netAreaOf,
  normalizeRings,
  resolveSectionPlane,
} from './contract'
import { loopSegments } from './segments'
import { faijsError } from '../faijs-error'

/**
 * 大坐标阈值（mm）：与 `sectionByPlane` 的 A1 归一化同源。
 *
 * 包围盒中心距原点超过该值时，先把实体平移到局部帧再求交、再把交线平移回来，
 * 消除 OCCT 在大坐标下的浮点精度退化（同一份常量口径见 `step/section-curves.ts`）。
 */
const COORD_NORMALIZATION_THRESHOLD = 1000

/**
 * 求 BREP 实体与一族平行平面的截面（逐层扫描，产物是纯数据）。
 *
 * 每层：内核求交 → 穿环 → 归一到 `(u, v)` 2D → 分类外环/孔 → 面积。
 * `area` 优先取内核精确值（缝面后 `getSurfaceArea`）；缝面失败时退回折线多边形面积
 * 并置 `areaExact: false`，**不中断整批扫描**。
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name sections
 * @note 与 `cad_mesh.sections` 同名、同参、同产物：BREP 源走本 op，STL/3MF 网格源走
 *       `cad_mesh.sections`。`levels` 超出包围盒不报错，给空层（`area: 0, rings: []`，`status: 'empty'`）——
 *       "扫一片过去"里没有交点本身就是观测值。每层新增 `status`: `compared`（正常）/ `empty`（平面与包围盒不相交）/
 *       `degenerate`（平面在包围盒内但交线退化：空交线/相切/开链/零面积，带 `diagnostics` 端点与候选偏移）/
 *       `error`（单层异常不中断扫描）。`autoOffset: true | ε` 时退化层沿法向 ±ε 重试，命中后 `at` 保留请求层位、
 *       `sampledOffset` 写回实际偏移。`pts` 是 `(u, v)` 平面坐标（`u × v = n`），
 *       量长度请用平面内两点距离，不是 3D 距离；`area` 优先取内核精确值，缝面失败才退回
 *       折线面积并标 `areaExact: false`。孔环 `parent` 指向前面的外环下标。
 * @param shape - 目标实体（必须有 BREP 句柄；mesh-only 形状报 `E_SECTIONS_BAD_INPUT`）。type:Shape required:true
 * @param opts.plane - 平面：`{ axis: 'z' }`（缺省）或 `{ point, normal }`，二选一。type:object required:false
 * @param opts.levels - 层规格：数 n（等分包围盒）| 显式数组 | `{ from, to, step }` | `{ from, to, count }`。type:object required:true
 * @param opts.digits - `pts` 的小数位（缺省 4）；`area` 不受影响。type:number required:false
 * @param opts.minArea - 丢弃面积绝对值小于该值的碎屑环（缺省 0）。type:number required:false
 * @param opts.tol - 交线离散弦高容差 mm（缺省 1e-3）。type:number required:false
 * @param opts.autoOffset - 退化层自动沿法向 ±ε 微偏移重试：`true` 用缺省 1e-3 mm，或给正数 ε。type:number required:false
 * @returns SectionSet 纯数据：`{ v, unit, plane, tol, levels[] }`。
 * @example
 * const sec = cad.sections(part, { plane: { axis: 'z' }, levels: { from: 0, to: 4, step: 0.05 } })
 * const json = cad.sectionsToJson(sec, { fields: 'areas' })
 */
export function sections(shape: Shape, opts: SectionsOptions): SectionSet {
  const solid = brepOf(shape) as BrepHandle | undefined
  if (solid === undefined) {
    throw faijsError(
      'E_SECTIONS_BAD_INPUT',
      'cad.sections requires a BREP shape (mesh-only input has no handle)',
      { hint: 'STL/3MF 请用 cad_mesh.sections(mesh, ...)；cad.sections 只吃 cad 侧产物。' },
    )
  }
  if (!opts || typeof opts !== 'object') {
    throw faijsError('E_SECTIONS_BAD_INPUT', 'cad.sections requires an options object with `levels`', { hint: 'sections 系列函数要求传入 cad.sections(...) 返回的 SectionSet；不要传裸数组或其它对象。' })
  }

  const plane = resolveSectionPlane(opts.plane)
  const ats = expandLevels(opts.levels)
  const digits = typeof opts.digits === 'number' ? opts.digits : DEFAULT_DIGITS
  const tol = typeof opts.tol === 'number' && opts.tol > 0 ? opts.tol : DEFAULT_SECTION_TOL
  const minArea = typeof opts.minArea === 'number' ? opts.minArea : 0
  const basis = { u: plane.u, v: plane.v }
  const kernel = getBrepApi()

  // autoOffset：退化层沿法向做一次 ±ε 微偏移重试（true 用缺省 ε；正数自定义）。
  let offsetEpsilon: number | null = null
  if (opts.autoOffset === true) {
    offsetEpsilon = DEFAULT_AUTO_OFFSET_EPSILON
  } else if (typeof opts.autoOffset === 'number') {
    if (!Number.isFinite(opts.autoOffset) || opts.autoOffset <= 0) {
      throw faijsError(
        'E_SECTIONS_BAD_INPUT',
        `sections: autoOffset must be true or a positive finite number (mm), got ${JSON.stringify(opts.autoOffset)}`,
      { hint: 'sections 系列函数要求传入 cad.sections(...) 返回的 SectionSet；不要传裸数组或其它对象。' })
    }
    offsetEpsilon = opts.autoOffset
  } else if (opts.autoOffset !== undefined && opts.autoOffset !== false) {
    throw faijsError(
      'E_SECTIONS_BAD_INPUT',
      `sections: autoOffset must be boolean or a positive number (mm), got ${JSON.stringify(opts.autoOffset)}`,
    { hint: 'sections 系列函数要求传入 cad.sections(...) 返回的 SectionSet；不要传裸数组或其它对象。' })
  }
  const diagEpsilon = offsetEpsilon ?? DEFAULT_AUTO_OFFSET_EPSILON

  // A1：只在需要时才取包围盒，避免每层重复求（同一实体在批内包围盒不变）。
  const bb = kernel.getBoundingBox(solid)
  const cx = (bb.xmin + bb.xmax) / 2
  const cy = (bb.ymin + bb.ymax) / 2
  const cz = (bb.zmin + bb.zmax) / 2
  const normalize = Math.hypot(cx, cy, cz) > COORD_NORMALIZATION_THRESHOLD

  const sample = (at: number, sampleAt: number): SectionLevel => {
    const nrm: BrepVec3 = { x: plane.normal[0], y: plane.normal[1], z: plane.normal[2] }
    const candidateOffsetPlanes = [
      { at: at - diagEpsilon, offset: -diagEpsilon },
      { at: at + diagEpsilon, offset: diagEpsilon },
    ]
    const diag = (
      reason: SectionDegenerateDiagnostics['reason'],
      openChains: SectionDegenerateDiagnostics['openChains'] = [],
      error?: string,
    ): SectionDegenerateDiagnostics => ({
      openChainCount: openChains.length,
      openChains,
      candidateOffsetPlanes,
      reason,
      ...(error !== undefined ? { error } : {}),
    })

    // 平面代表点取「包围盒中心在该层平面上的投影」，而不是 `plane.point + at·n`。
    // 实测（OCCT）：平面点远离几何时 `sectionByPlane` 会**静默返回空集**——10 mm 盒子
    // 放在 5000 mm 处、平面点距几何 5005 mm 就是 0 条交线，而同一平面改用贴着几何的点
    // 立刻给出 4 条边。投影点永远贴着当前的几何，是该缺陷的对症取法。
    const k = (cx - plane.point[0]) * plane.normal[0] + (cy - plane.point[1]) * plane.normal[1] + (cz - plane.point[2]) * plane.normal[2]
    const shift = k - sampleAt
    const worldPt: BrepVec3 = { x: cx - shift * plane.normal[0], y: cy - shift * plane.normal[1], z: cz - shift * plane.normal[2] }
    let pt: BrepVec3 = worldPt
    let target = solid
    if (normalize) {
      target = kernel.translate(solid, -cx, -cy, -cz)
      pt = { x: -shift * plane.normal[0], y: -shift * plane.normal[1], z: -shift * plane.normal[2] }
    }

    // 注意：`target` 必须在整层算完（含穿环/缝面）之后才能 release —— 归一化副本
    // 派生的交线句柄归属它，提前释放会让后续 `shapeType`/`getSubShapes` 拿到失效句柄。
    try {
      let raw: BrepHandle[]
      try {
        raw = kernel.sectionByPlane(target, pt, nrm)
      } catch (e) {
        const level = emptyLevel(at, ['section-error'])
        level.areaExact = false
        level.status = 'error'
        level.diagnostics = diag('error', [], e instanceof Error ? e.message : String(e))
        return level
      }
      if (!raw || raw.length === 0) {
        // empty 只在“内核无交线且平面与包围盒不相交”时成立；平面在包围盒内却没交线是退化。
        if (!planeIntersectsBbox(bb, plane, sampleAt)) return emptyLevel(at)
        const level = emptyLevel(at, ['empty-section'])
        level.status = 'degenerate'
        level.diagnostics = diag('kernel-empty')
        return level
      }
      const curves = normalize ? raw.map((c) => kernel.translate(c, cx, cy, cz)) : raw

      // ── 环：穿环后投影到 (u, v)，同时从 curveData 读精确段（line/arc/other）。 ──
      let rings: SectionRing[] = []
      let notes: string[] | undefined
      let degenerateDiag: SectionDegenerateDiagnostics | undefined
      try {
        const { edgeHandles } = collectSectionEdges(kernel, curves)
        const edges = edgeHandles.map((e) => sampleEdge(kernel, e, tol))
        const chained = chainLoopsDetailed(kernel, edges)
        if (chained.openChains.length > 0) {
          notes = ['open-chain']
          degenerateDiag = diag('open-chain', chained.openChains.map((c) => ({ start: c.start, end: c.end })))
        } else {
          const loops = chained.loops
          const canSegments = typeof kernel.curveData === 'function'
          const rawLoops: RawSectionLoop[] = loops.map((loop) => {
            const pts3 = trimClosingDuplicate(loop.points)
            const pts2: Point2[] = pts3.map((p) => project2D(p as Vec3, basis, plane.point))
            if (!canSegments) return pts2
            let segs
            try {
              segs = loopSegments(kernel, loop, { point: plane.point, normal: plane.normal, u: plane.u, v: plane.v })
            } catch {
              segs = undefined
            }
            return segs && segs.length > 0 ? { pts: pts2, segments: segs } : pts2
          })
          rings = normalizeRings(rawLoops, { digits, minArea })
          if (rings.length === 0 && loops.length > 0) {
            notes = ['tangent']
            degenerateDiag = diag('tangent')
          } else if (Math.abs(netAreaOf(rings)) <= 1e-12 && rings.length > 0) {
            notes = ['zero-area']
            degenerateDiag = diag('zero-area')
          } else if (!canSegments && rings.length > 0) {
            notes = ['segments-unavailable']
          }
        }
      } catch (e) {
        notes = ['section-error']
        degenerateDiag = diag('error', [], e instanceof Error ? e.message : String(e))
      }

      // ── 面积：优先内核精确值（缝面 → getSurfaceArea）。 ──
      let area = netAreaOf(rings)
      let areaExact = false
      try {
        const face = buildSectionFace(kernel, curves, worldPt, nrm)
        area = kernel.getSurfaceArea(face)
        areaExact = true
      } catch {
        notes = [...(notes ?? []), 'face-stitch-failed']
      }

      const level: SectionLevel = { at, area, areaExact, ringCount: rings.length, rings }
      if (notes && notes.length > 0) level.notes = notes
      if (degenerateDiag !== undefined || notes?.includes('section-error')) {
        level.status = notes?.includes('section-error') ? 'error' : 'degenerate'
        level.diagnostics = degenerateDiag ?? diag('error')
      } else if (Math.abs(area) <= 1e-12 && rings.length === 0) {
        level.status = 'degenerate'
        level.diagnostics = diag('zero-area')
      } else {
        level.status = 'compared'
      }
      return level
    } finally {
      if (normalize) kernel.release(target)
    }
  }

  const levels: SectionLevel[] = []
  for (const at of ats) {
    let level = sample(at, at)
    if (offsetEpsilon !== null) {
      level.sampledOffset = 0
      if (level.status === 'degenerate') {
        for (const offset of [offsetEpsilon, -offsetEpsilon]) {
          const retried = sample(at, at + offset)
          if (retried.status === 'compared') {
            retried.sampledOffset = offset
            level = retried
            break
          }
        }
      }
    }
    levels.push(level)
  }

  return { v: 1, unit: 'mm', plane, tol, levels }
}

/**
 * 平面是否与包围盒相交（沿法向投影区间判定，含 1e-9 容差）。
 * @param bb - 世界坐标系包围盒。
 * @param plane - 已解析平面。
 * @param at - 层位（沿 normal 自 plane.point）。
 * @returns true 表示平面穿过或贴着包围盒。
 */
function planeIntersectsBbox(
  bb: { xmin: number; xmax: number; ymin: number; ymax: number; zmin: number; zmax: number },
  plane: { point: [number, number, number]; normal: [number, number, number] },
  at: number,
): boolean {
  let min = Infinity
  let max = -Infinity
  for (const x of [bb.xmin, bb.xmax]) {
    for (const y of [bb.ymin, bb.ymax]) {
      for (const z of [bb.zmin, bb.zmax]) {
        const d =
          (x - plane.point[0]) * plane.normal[0] +
          (y - plane.point[1]) * plane.normal[1] +
          (z - plane.point[2]) * plane.normal[2]
        if (d < min) min = d
        if (d > max) max = d
      }
    }
  }
  return at >= min - 1e-9 && at <= max + 1e-9
}

/**
 * 去掉穿环结果末尾与首点重合的那一个点。
 *
 * `chainLoops` 在走回起点时会先 push 终点再判闭合，因此闭合环的末点等于首点；留着会
 * 让下游多出一条零长度线段（`cad.profile` 的 `makeLineEdge` 会直接构造失败）。
 * @param pts - 穿环得到的 3D 点列。
 * @returns 去掉闭合重复点后的点列。
 */
function trimClosingDuplicate(pts: Array<[number, number, number]>): Array<[number, number, number]> {
  const out = [...pts]
  while (out.length > 1) {
    const a = out[0]!
    const b = out[out.length - 1]!
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1e-9) break
    out.pop()
  }
  return out
}