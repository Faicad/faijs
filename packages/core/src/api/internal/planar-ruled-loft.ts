/**
 * internal/planar-ruled-loft — 两平行平面多边形截面的纯平面直纹放样。
 *
 * 背景：OCCT `BRepOffsetAPI_ThruSections(ruled=true)` 在等顶点数多边形之间仍会生成
 * B-spline 侧面（实测 2 方框 → 4 个 bspline 面），对 STEP 逆向重建的“多边形直纹体”
 * 既多出 B-spline 面，又让后续按面型识别/简化变复杂。本模块只处理“恰好两个截面、
 * 全直线边、两平面平行、顶点数一致且逐边四边形共面”的窄路径，直接构造平面侧片 +
 * 带孔端盖，缝合成实体。
 *
 * 不适用（含曲线/样条、非平行平面、截面数 ≠ 2）时返回 `applied: false`，由既有
 * `cad.loft` 走内核原路径；两截面都是多边形但拓扑不匹配/四边形不共面时抛
 * `E_LOFT_PLANAR_RULED_UNSUPPORTED`（不静默退回 B 样条）。
 */

import type { OcctBrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle, BrepVec3 } from '../../brep/engine/types'
import type { Shape } from '../../shape/types'
import { fromBrep } from '../../shape'
import { solidToShape } from '../../brep/brep-ops'
import { reportRuntimeNoticeOnce } from '../../runtime-state'
import { recordConstructRoles } from '../construct-roles'
import { toProfileRingsView } from './profile-wire'
import { FaijsError, faijsError } from '../faijs-error'

interface P3 { x: number; y: number; z: number }
interface Ring { points: P3[]; normal: P3; centroid: P3 }
interface SectionPolygon { rings: Ring[]; outer: Ring }

type ExtractResult =
  | { kind: 'not-applicable' }
  | { kind: 'polygon'; section: SectionPolygon }

const CHAIN_TOL = 1e-6
const PARALLEL_DOT_MIN = 1 - 1e-6
const PLANE_TOL = 1e-4

function sub(a: P3, b: P3): P3 { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z } }
function dot(a: P3, b: P3): number { return a.x * b.x + a.y * b.y + a.z * b.z }
function cross(a: P3, b: P3): P3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}
function len(a: P3): number { return Math.hypot(a.x, a.y, a.z) }
function scale(a: P3, s: number): P3 { return { x: a.x * s, y: a.y * s, z: a.z * s } }
function dist(a: P3, b: P3): number { return len(sub(a, b)) }

function newellNormal(points: P3[]): P3 {
  let nx = 0, ny = 0, nz = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!
    const b = points[(i + 1) % points.length]!
    nx += (a.y - b.y) * (a.z + b.z)
    ny += (a.z - b.z) * (a.x + b.x)
    nz += (a.x - b.x) * (a.y + b.y)
  }
  return { x: nx, y: ny, z: nz }
}

function centroidOf(points: P3[]): P3 {
  let x = 0, y = 0, z = 0
  for (const p of points) { x += p.x; y += p.y; z += p.z }
  const n = Math.max(points.length, 1)
  return { x: x / n, y: y / n, z: z / n }
}

/** 把一条 wire 拆成有序直线点列（首点不重复）；含非直线 → not-applicable，开链 → null。 */
function wireToPolygonLoop(kernel: OcctBrepEngineApi, wire: BrepHandle): P3[] | 'not-applicable' | null {
  const edges = kernel.getSubShapes(wire, 'edge')
  if (edges.length < 3) {
    for (const e of edges) { try { kernel.release(e) } catch { /* ignore */ } }
    return 'not-applicable'
  }
  const segs: Array<{ a: P3; b: P3 }> = []
  try {
    for (const e of edges) {
      const kind = String(kernel.curveType(e)).toLowerCase()
      if (kind !== 'line') return 'not-applicable'
      const { first, last } = kernel.curveParameters(e)
      const a = kernel.curvePointAtParam(e, first)
      const b = kernel.curvePointAtParam(e, last)
      segs.push({ a: { x: a.x, y: a.y, z: a.z }, b: { x: b.x, y: b.y, z: b.z } })
    }
  } finally {
    for (const e of edges) { try { kernel.release(e) } catch { /* ignore */ } }
  }

  const used = segs.map(() => false)
  const start = segs[0]!
  used[0] = true
  const points: P3[] = [start.a]
  let cursor = start.b
  let guard = 0
  while (dist(cursor, points[0]!) > CHAIN_TOL) {
    if (++guard > segs.length + 1) return null
    points.push(cursor)
    const next = segs.findIndex((s, i) => !used[i] && (dist(s.a, cursor) <= CHAIN_TOL || dist(s.b, cursor) <= CHAIN_TOL))
    if (next < 0) return null
    const s = segs[next]!
    used[next] = true
    cursor = dist(s.b, cursor) <= CHAIN_TOL ? s.a : s.b
  }
  // 去掉连续重复点（零长度边）
  const dedup: P3[] = []
  for (const p of points) {
    if (dedup.length === 0 || dist(p, dedup[dedup.length - 1]!) > CHAIN_TOL) dedup.push(p)
  }
  while (dedup.length > 1 && dist(dedup[0]!, dedup[dedup.length - 1]!) <= CHAIN_TOL) dedup.pop()
  return dedup.length >= 3 ? dedup : null
}

function extractPolygon(kernel: OcctBrepEngineApi, shape: Shape): ExtractResult {
  const views = toProfileRingsView(shape)
  try {
    const rings: Ring[] = []
    for (const view of views) {
      const loop = wireToPolygonLoop(kernel, view.wrapped)
      if (loop === 'not-applicable') return { kind: 'not-applicable' }
      if (loop === null) {
        throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', '不支持纯平面直纹：截面轮廓线无法闭合', { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
      }
      const nRaw = newellNormal(loop)
      const nLen = len(nRaw)
      if (!(nLen > 1e-12)) {
        throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', '不支持纯平面直纹：截面多边形退化（面积为零）', { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
      }
      const normal = scale(nRaw, 1 / nLen)
      // 共面性：所有点到首点所在平面的距离不超过容差
      const p0 = loop[0]!
      const extent = Math.max(...loop.map((p) => dist(p, p0)))
      const planeTol = Math.max(PLANE_TOL, 1e-7 * extent)
      if (loop.some((p) => Math.abs(dot(normal, sub(p, p0))) > planeTol)) {
        throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', '不支持纯平面直纹：截面多边形不共面', { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
      }
      rings.push({ points: loop.map((p) => ({ x: p.x, y: p.y, z: p.z })), normal, centroid: centroidOf(loop) })
    }
    if (rings.length === 0) return { kind: 'not-applicable' }
    return { kind: 'polygon', section: { rings, outer: rings[0]! } }
  } finally {
    for (const view of views) {
      if (!view.borrowed) { try { kernel.release(view.wrapped) } catch { /* ignore */ } }
    }
  }
}

interface PairPlan { a: P3[]; b: P3[] }

/** 让两环同向，并选使顶点距离平方和最小的循环移位。 */
function alignRingPair(a: P3[], b: P3[], normalB: P3, planeNormal: P3): { a: P3[]; b: P3[] } | null {
  if (a.length !== b.length) return null
  let bb = b
  // b 的绕向须与该截面其余环一致（先把朝向对齐到 planeNormal 方向）
  if (dot(normalB, planeNormal) < 0) bb = [...b].reverse()
  const n = a.length
  let bestShift = 0
  let bestCost = Infinity
  for (let shift = 0; shift < n; shift++) {
    let cost = 0
    for (let i = 0; i < n; i++) {
      const p = a[i]!
      const q = bb[(i + shift) % n]!
      const dx = p.x - q.x, dy = p.y - q.y, dz = p.z - q.z
      cost += dx * dx + dy * dy + dz * dz
    }
    if (cost < bestCost) { bestCost = cost; bestShift = shift }
  }
  const aligned: P3[] = []
  for (let i = 0; i < n; i++) aligned.push(bb[(i + bestShift) % n]!)
  return { a, b: aligned }
}

function checkQuadPlanar(a0: P3, a1: P3, b0: P3, b1: P3, tol: number): boolean {
  const u = sub(a1, a0)
  const v = sub(b0, a0)
  const n = cross(u, v)
  const nl = len(n)
  if (nl <= 1e-12) {
    // a0,a1,b0 共线：三点定不出平面，改用另一组三点
    const n2 = cross(v, sub(b1, a0))
    const nl2 = len(n2)
    if (nl2 <= 1e-12) return true
    return Math.abs(dot(scale(n2, 1 / nl2), u)) <= tol
  }
  return Math.abs(dot(scale(n, 1 / nl), sub(b1, a0))) <= tol
}

function buildClosedWire(kernel: OcctBrepEngineApi, pts: P3[]): BrepHandle {
  const edges: BrepHandle[] = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % pts.length]!
    edges.push(kernel.makeLineEdge(a as BrepVec3, b as BrepVec3))
  }
  return kernel.makeWire(edges)
}

function buildQuadFace(kernel: OcctBrepEngineApi, a0: P3, a1: P3, b1: P3, b0: P3): BrepHandle {
  const p: BrepVec3[] = [a0, a1, b1, b0]
  const edges: BrepHandle[] = []
  for (let i = 0; i < 4; i++) edges.push(kernel.makeLineEdge(p[i]!, p[(i + 1) % 4]!))
  return kernel.makeFace(kernel.makeWire(edges))
}

function buildCapFace(kernel: OcctBrepEngineApi, rings: P3[][]): BrepHandle {
  const outerWire = buildClosedWire(kernel, rings[0]!)
  const face = kernel.makeFace(outerWire)
  if (rings.length > 1) {
    const holes = rings.slice(1).map((r) => buildClosedWire(kernel, r))
    return kernel.addHolesInFace(face, holes)
  }
  return face
}

function surfaceTypeStats(kernel: OcctBrepEngineApi, solid: BrepHandle): Record<string, number> {
  const counts: Record<string, number> = {}
  const faces = kernel.getSubShapes(solid, 'face')
  try {
    for (const f of faces) {
      const t = String(kernel.surfaceType(f)).toLowerCase()
      counts[t] = (counts[t] ?? 0) + 1
    }
  } finally {
    for (const f of faces) { try { kernel.release(f) } catch { /* ignore */ } }
  }
  return counts
}

/** 纯平面直纹放样的诊断选项。 */
export interface PlanarRuledLoftOptions {
  /** 输出 I_LOFT_SURFACE_TYPES 诊断。 */
  diagnose?: boolean
}

/** 纯平面直纹尝试结果：未适用时交回既有 loft。 */
export type PlanarRuledLoftResult =
  | { applied: false }
  | { applied: true; shape: Shape }

/**
 * 尝试两平行平面多边形截面的纯平面直纹放样。
 *
 * @param kernel - OCCT 内核 API。
 * @param sections - 输入截面（恰好 2 个时尝试）。
 * @param options - 诊断开关。
 * @returns `{ applied: true, shape }` 或 `{ applied: false }`（交回既有 loft）。
 */
export function tryPlanarRuledLoft(
  kernel: OcctBrepEngineApi,
  sections: Shape[],
  options?: PlanarRuledLoftOptions,
): PlanarRuledLoftResult {
  if (sections.length !== 2) return { applied: false }
  // 能力守卫：快路径依赖 sew/sewAndSolidify（occt 专属）。其余内核（smlib/brepkit）
  // 交回既有 loft 路径，不得在此抛 E_LOFT_PLANAR_RULED_UNSUPPORTED。
  if (typeof kernel.sewAndSolidify !== 'function' || typeof kernel.sew !== 'function') {
    return { applied: false }
  }
  const ea = extractPolygon(kernel, sections[0]!)
  const eb = extractPolygon(kernel, sections[1]!)
  if (ea.kind !== 'polygon' || eb.kind !== 'polygon') return { applied: false }
  const sa = ea.section
  const sb = eb.section

  const nA = sa.outer.normal
  const dotN = dot(nA, sb.outer.normal)
  if (Math.abs(dotN) < PARALLEL_DOT_MIN) {
    // 非平行平面：不属“平面直纹”范畴，走既有 loft 路径。
    return { applied: false }
  }
  // 平面方向对齐到 A 的法向，后续所有环统一用该基准。
  const planeNormal = nA
  const sectionB = { ...sb }

  const pA = sa.outer.points[0]!
  const pB = sb.outer.points[0]!
  const planeDistance = Math.abs(dot(planeNormal, sub(pB, pA)))
  const extent = Math.max(...sa.outer.points.map((p) => dist(p, pA)), ...sb.outer.points.map((p) => dist(p, pA)), 1)
  const quadTol = Math.max(PLANE_TOL, 1e-7 * extent)
  if (planeDistance <= quadTol) {
    throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', '不支持纯平面直纹：两截面共面（不是两平行平面）', { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
  }
  if (sa.rings.length !== sectionB.rings.length) {
    throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', `不支持纯平面直纹：两截面轮廓数不一致（${sa.rings.length} vs ${sectionB.rings.length}）`, { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
  }

  // 外环直接配对；孔环按质心最近配对（必须一一对应）。
  const pairs: Array<{ ra: Ring; rb: Ring }> = [{ ra: sa.rings[0]!, rb: sectionB.rings[0]! }]
  const holesA = sa.rings.slice(1)
  const holesB = sectionB.rings.slice(1)
  if (holesA.length > 0) {
    if (holesA.length !== holesB.length) {
      throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', `不支持纯平面直纹：两截面孔环数不一致（${holesA.length} vs ${holesB.length}）`, { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
    }
    const used = new Set<number>()
    for (const ra of holesA) {
      let best = -1
      let bestD = Infinity
      for (let j = 0; j < holesB.length; j++) {
        if (used.has(j)) continue
        const d = dist(ra.centroid, holesB[j]!.centroid)
        if (d < bestD) { bestD = d; best = j }
      }
      if (best < 0) throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', '不支持纯平面直纹：孔环无法配对', { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
      used.add(best)
      pairs.push({ ra, rb: holesB[best]! })
    }
  }

  const plans: PairPlan[] = []
  for (const { ra, rb } of pairs) {
    if (ra.points.length !== rb.points.length) {
      throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', `不支持纯平面直纹：对应轮廓顶点数不一致（${ra.points.length} vs ${rb.points.length}）`, { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
    }
    const aligned = alignRingPair(ra.points, rb.points, rb.normal, planeNormal)
    if (!aligned) {
      throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', '不支持纯平面直纹：轮廓顶点数不一致', { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
    }
    plans.push(aligned)
  }

  // 逐边检查四边形共面（不共面就不是纯平面直纹，拒绝静默 B 样条）。
  for (const plan of plans) {
    const n = plan.a.length
    for (let i = 0; i < n; i++) {
      const a0 = plan.a[i]!
      const a1 = plan.a[(i + 1) % n]!
      const b0 = plan.b[i]!
      const b1 = plan.b[(i + 1) % n]!
      if (!checkQuadPlanar(a0, a1, b0, b1, quadTol)) {
        throw faijsError('E_LOFT_PLANAR_RULED_UNSUPPORTED', '不支持纯平面直纹：对应边连线不共面（会产生直纹曲面而非平面）', { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。' })
      }
    }
  }

  // 构面：侧片 + 两端盖。
  const faces: BrepHandle[] = []
  for (const plan of plans) {
    const n = plan.a.length
    for (let i = 0; i < n; i++) {
      const a0 = plan.a[i]!
      const a1 = plan.a[(i + 1) % n]!
      const b0 = plan.b[i]!
      const b1 = plan.b[(i + 1) % n]!
      faces.push(buildQuadFace(kernel, a0, a1, b1, b0))
    }
  }
  faces.push(buildCapFace(kernel, plans.map((p) => p.a)))
  faces.push(buildCapFace(kernel, plans.map((p) => p.b)))

  let solid: BrepHandle
  try {
    solid = kernel.sewAndSolidify(faces, 1e-5)
  } catch (e) {
    try {
      solid = kernel.fixShape(kernel.makeSolid(kernel.sew(faces, 1e-5)))
    } catch (e2) {
      throw new FaijsError("E_LOFT_PLANAR_RULED_UNSUPPORTED",
        `E_LOFT_PLANAR_RULED_UNSUPPORTED: 不支持纯平面直纹：平面侧片缝合失败（${e instanceof Error ? e.message : String(e)}; ${e2 instanceof Error ? e2.message : String(e2)}）`,
        { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。', cause: e2 },
      )
    }
  }
  try {
    if (!kernel.isValid(solid)) {
      const fixed = kernel.fixShape(solid)
      if (kernel.isValid(fixed)) solid = fixed
    }
    const vol = kernel.getVolume(solid)
    if (!(Math.abs(vol) > 1e-9)) {
      throw new FaijsError("E_LOFT_PLANAR_RULED_INVALID_VOLUME", `invalid volume ${vol}`, { hint: '直纹放样体积无效：检查各截面是否闭合、朝向一致且不自交。' })
    }
    if (vol < 0) solid = kernel.reverseShape(solid)
  } catch (e) {
    throw new FaijsError("E_LOFT_PLANAR_RULED_UNSUPPORTED",
      `E_LOFT_PLANAR_RULED_UNSUPPORTED: 不支持纯平面直纹：缝合体无效（${e instanceof Error ? e.message : String(e)}）`,
      { hint: '纯平面直纹 loft 要求两截面是闭合轮廓、顶点数一致且位于不同平行平面；不满足时改用普通 loft 或修正截面。', cause: e },
    )
  }

  const stats = surfaceTypeStats(kernel, solid)
  const out = fromBrep(solidToShape(kernel, solid), { solid })
  recordConstructRoles(kernel, solid, 'loft')
  out.meta = {
    ...(out.meta ?? {}),
    metadata: {
      ...(out.meta?.metadata ?? {}),
      'faijs:loftSurfaceTypes': JSON.stringify(stats),
    },
  }
  if (options?.diagnose === true || stats.bspline !== undefined) {
    reportRuntimeNoticeOnce(
      'loft:planar-ruled-surface-types',
      `[faijs] loft planar ruled surface types: ${JSON.stringify(stats)}`,
      { code: 'I_LOFT_SURFACE_TYPES', severity: 'info', op: 'loft', details: { surfaceTypes: stats } },
    )
  }
  return { applied: true, shape: out }
}