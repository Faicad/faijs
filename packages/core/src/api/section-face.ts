/**
 * section-face — 平面截面 → **平面面**（`sectionByPlane({ as: 'faces' })` 的实现）
 *
 * 为什么单独一个文件：这一档不是「换一个内核调用」，而是一段**拓扑装配**——把一段段
 * 彼此无序的截面边，穿成环、分内外、挖孔，才能让 `cad.area` 给出正确的截面面积。
 * 装配逻辑与 op 的参数解析分开，测试也能直接喂采样点做共面判定。
 *
 * 引擎差异（实测）：occt 的 `sectionByPlane` **逐条**给 edge（box 中分 = 4 条，带圆孔
 * = 5 条，无 wire），必须自己穿环；smlib 直接给一张平面 face，已经是面就不重复缝。
 *
 * 穿环为什么不能偷懒：把全部边一次性 `makeWire` 也能过（OCCT 端点自动连），但
 * `makeFace(那个 wire)` 把内环当成第二块外区累加 —— 实测 10×10 带 φ4 通孔得
 * **112.57**（= 100 + 4π）而不是 87.43（= 100 − 4π）。孔必须显式走
 * `addHolesInFace`。
 */

import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { faijsError } from './faijs-error'

/** 共面判定容差（mm）：交线采样点到平面的有符号距离上限。 */
export const SECTION_PLANE_COPLANAR_TOL = 1e-6

/** 穿环时端点匹配容差（mm）：同一次内核求交得到的端点逐位一致，1e-6 足够宽。 */
const CHAIN_TOL = 1e-6

/** 三维点（与 BrepVec3 同序，数组便于算面积）。 */
type P3 = [number, number, number]

/**
 * 共面判定：交线采样点必须落在给定平面内（`|(p − p0)·n̂| ≤ SECTION_PLANE_COPLANAR_TOL`）。
 *
 * 缝面前先过这一关——`makeFace` 对「不在同一平面的边」不报错，它会造出一张扭曲的
 * 曲面，面积数字看着合理、实际是错的。宁可显式拒绝。
 *
 * @param points 交错 XYZ 采样点（`wireframe().points` 同形态）。
 * @param planePoint 平面上一点。
 * @param normal 平面法向（不必单位化）。
 * @returns 无返回；不共面即抛 `E_SECTION_NOT_PLANAR`。
 */
export function assertSectionPointsOnPlane(
  points: ArrayLike<number>,
  planePoint: BrepVec3,
  normal: BrepVec3,
): void {
  const len = Math.hypot(normal.x, normal.y, normal.z)
  if (!Number.isFinite(len) || len === 0) {
    throw faijsError('E_SECTION_BY_PLANE_BAD_VEC', 'normal must be a non-zero [x,y,z]', { hint: '剖切平面参数 point/normal 必须是三个有限数字，且 normal 非零。' })
  }
  const nx = normal.x / len
  const ny = normal.y / len
  const nz = normal.z / len
  let worst = 0
  for (let i = 0; i + 2 < points.length; i += 3) {
    const dx = (points[i] ?? 0) - planePoint.x
    const dy = (points[i + 1] ?? 0) - planePoint.y
    const dz = (points[i + 2] ?? 0) - planePoint.z
    const d = Math.abs(dx * nx + dy * ny + dz * nz)
    if (d > worst) worst = d
  }
  if (worst > SECTION_PLANE_COPLANAR_TOL) {
    throw faijsError(
      'E_SECTION_NOT_PLANAR',
      `section curves are not coplanar with the requested plane: worst signed distance ` +
        `${worst.toExponential(2)} mm > tolerance ${SECTION_PLANE_COPLANAR_TOL.toExponential(0)} mm`,
      {
        hint: '截面曲线离开了给定平面，缝成的面会扭曲。检查 point/normal 是否与真实剖切面一致；' +
          "要非平面剖面（锥面/球面）请改用薄板布尔：cad.cut(solid, slab)。",
        docsRef: '#sectionbyplane',
      },
    )
  }
}

/** 一条截面边：句柄 + 采样折线 + 两端点。 */
export interface SectionEdge {
  handle: BrepHandle
  /** 沿边顺序的交错 XYZ 采样点。 */
  points: number[]
  start: P3
  end: P3
}

/** 环上一条边的原始走向信息（精确解析段用；`edges` 里的句柄可能已被 `reverseShape` 包装）。 */
export interface LoopEdgeRun {
  /** 原始交线边句柄（未经 `reverseShape`）。 */
  handle: BrepHandle
  /** 沿环走向是否与 `sampleEdge` 的折线走向（start→end）相反。 */
  reversed: boolean
  /** 沿环走向进入该边时的起点（原始坐标）。 */
  start: P3
}

/** 一个穿好的环：按连贯顺序的边句柄（已按需反向）+ 折线点。 */
export interface Loop {
  edges: BrepHandle[]
  points: P3[]
  /** 在平面基底上投影的**有向**面积（外环/内环符号由环走向决定，绝对值用于比较大小）。 */
  signedArea: number
  /** 与折线同向、同循环序的原始边走向（`chainLoops` 填充；手造 Loop 可省略）。 */
  edgeRuns?: LoopEdgeRun[]
}

function xyzAt(points: ArrayLike<number>, i: number): P3 {
  return [points[i] ?? 0, points[i + 1] ?? 0, points[i + 2] ?? 0]
}

function distance(a: P3, b: P3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/**
 * 采样一条边的折线与两端点（deflection 只影响折线密度，端点恒为真实端点）。
 * @param kernel - 内核 API（`getOcctBrepApi()`）。
 * @param handle - 交线句柄（edge）。
 * @param deflection - 弦高容差 mm（缺省 0.05，与 `as:'faces'` 的既有口径一致）。
 * @returns 折线 + 两端点 + 原句柄。
 */
export function sampleEdge(kernel: BrepEngineApi, handle: BrepHandle, deflection = 0.05): SectionEdge {
  const wf = kernel.wireframe(handle, deflection)
  const n = Math.max(0, Math.floor(wf.pointCount / 3))
  const points: number[] = []
  for (let i = 0; i < n * 3; i++) points.push(wf.points[i] ?? 0)
  if (n === 0) {
    throw faijsError(
      'E_SECTION_FACE_FAILED',
      'a section curve has no sampled points — the kernel returned an empty edge',
      { hint: "先用 as:'curves' 检查交线；空边通常意味着平面与体相切。", docsRef: '#sectionbyplane' },
    )
  }
  return {
    handle,
    points,
    start: xyzAt(points, 0),
    end: xyzAt(points, (n - 1) * 3),
  }
}

/**
 * 穿环：把无序边按端点连续性串成闭合环；串不成环显式报错（不返回假面）。
 *
 * 闭合环的折线末尾会带一个与首点重合的点（走回起点后才判闭合），下游要 2D 点列时
 * 自行去重。
 * @param kernel - 内核 API（`getOcctBrepApi()`）。
 * @param edges - `collectSectionEdges` 采出的边（无序）。
 * @returns 闭合环（含边句柄与折线）。
 */
export function chainLoops(kernel: BrepEngineApi, edges: SectionEdge[]): Loop[] {
  const { loops, openChains } = chainLoopsDetailed(kernel, edges)
  if (openChains.length > 0) {
    const firstOpen = openChains[0]!
    throw faijsError(
      'E_SECTION_FACE_FAILED',
      `section edge chain is open: ${edges.length} edge(s) could not be closed into a loop ` +
        `(stuck at [${firstOpen.end.map((v) => v.toFixed(3)).join(', ')}])`,
      {
        hint: "交线不闭合（平面与体相切或半开截面）缝不成面。先用 as:'curves' 看交线，" +
          '或改用薄板布尔 cad.cut(solid, slab) 求面积。',
        docsRef: '#sectionbyplane',
      },
    )
  }
  return loops
}

/** 一条未闭合链的端点（世界坐标）。 */
export interface OpenChainInfo {
  /** 链起点 [x, y, z]。 */
  start: [number, number, number]
  /** 走到尽头时的终点 [x, y, z]。 */
  end: [number, number, number]
  /** Ordered edge runs at original handles. */
  edgeRuns?: LoopEdgeRun[]
}

/** `chainLoopsDetailed` 的结果：闭合环 + 未闭合链诊断。 */
export interface ChainLoopsResult {
  loops: Loop[]
  openChains: OpenChainInfo[]
}

/**
 * 与 {@link chainLoops} 同一套穿环贪心算法，但不因开链抛错，而是把所有闭合环和
 * 未闭合链端点一并返回（`cad.sections` 退化诊断用）。
 *
 * @param kernel - 引擎 API。
 * @param edges - `sampleEdge` 后的交线边。
 * @returns 闭合环数组与未闭合链条目。
 */
export function chainLoopsDetailed(kernel: BrepEngineApi, edges: SectionEdge[]): ChainLoopsResult {
  const used = edges.map(() => false)
  const loops: Loop[] = []
  const openChains: OpenChainInfo[] = []
  for (let seed = 0; seed < edges.length; seed++) {
    if (used[seed]) continue
    used[seed] = true
    const first = edges[seed]!
    const chainEdges: BrepHandle[] = [first.handle]
    const runs: LoopEdgeRun[] = [{ handle: first.handle, reversed: false, start: first.start }]
    const points: P3[] = polyOf(first.points)
    const loopStart = first.start
    let cursor = first.end

    let guard = 0
    while (distance(cursor, loopStart) > CHAIN_TOL) {
      if (++guard > edges.length + 1) break
      const next = edges.findIndex(
        (e, i) => !used[i] && (distance(e.start, cursor) <= CHAIN_TOL || distance(e.end, cursor) <= CHAIN_TOL),
      )
      if (next < 0) break
      const seg = edges[next]!
      used[next] = true
      const reversed = distance(seg.end, cursor) <= CHAIN_TOL
      chainEdges.push(reversed ? (kernel as import('../brep/engine/primitives').OcctBrepEngineApi).reverseShape(seg.handle) : seg.handle)
      runs.push({ handle: seg.handle, reversed, start: reversed ? seg.end : seg.start })
      const seq = reversed ? polyOf(seg.points).reverse() : polyOf(seg.points)
      // 跳过与前一段重复的接点
      points.push(...seq.slice(1))
      cursor = reversed ? seg.start : seg.end
    }
    // 回到起点（或贪心走到 guard 上限但 cursor 已贴回起点）才算闭合。
    const closed = distance(cursor, loopStart) <= CHAIN_TOL
    if (!closed) {
      openChains.push({ start: first.start, end: cursor, edgeRuns: runs })
      continue
    }
    loops.push({ edges: chainEdges, points, signedArea: 0, edgeRuns: runs })
  }
  return { loops, openChains }
}

function polyOf(points: number[]): P3[] {
  const out: P3[] = []
  for (let i = 0; i + 2 < points.length; i += 3) out.push(xyzAt(points, i))
  return out
}

/** 平面内正交基底：法向 n̂ → 两个与它正交的单位轴。 */
function planeBasis(normal: BrepVec3): { u: P3; v: P3 } {
  const len = Math.hypot(normal.x, normal.y, normal.z) || 1
  const n: P3 = [normal.x / len, normal.y / len, normal.z / len]
  // 选一个与 n 不平行的主轴做叉积，避免退化
  const pick: P3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const u: P3 = [
    pick[1] * n[2] - pick[2] * n[1],
    pick[2] * n[0] - pick[0] * n[2],
    pick[0] * n[1] - pick[1] * n[0],
  ]
  const ul = Math.hypot(u[0], u[1], u[2]) || 1
  const un: P3 = [u[0] / ul, u[1] / ul, u[2] / ul]
  return {
    u: un,
    v: [n[1] * un[2] - n[2] * un[1], n[2] * un[0] - n[0] * un[2], n[0] * un[1] - n[1] * un[0]],
  }
}

/** 环在平面上的有向面积（鞋带公式；点已是折线顺序）。 */
function projectArea(loop: Loop, basis: { u: P3; v: P3 }): number {
  let s = 0
  for (let i = 0; i < loop.points.length; i++) {
    const a = loop.points[i]!
    const b = loop.points[(i + 1) % loop.points.length]!
    const ax = a[0] * basis.u[0] + a[1] * basis.u[1] + a[2] * basis.u[2]
    const ay = a[0] * basis.v[0] + a[1] * basis.v[1] + a[2] * basis.v[2]
    const bx = b[0] * basis.u[0] + b[1] * basis.u[1] + b[2] * basis.u[2]
    const by = b[0] * basis.v[0] + b[1] * basis.v[1] + b[2] * basis.v[2]
    s += ax * by - bx * ay
  }
  return s / 2
}

/** 点是否在环内（平面投影后的射线法；环有几百个点时足够）。 */
function pointInLoop(point: P3, loop: Loop, basis: { u: P3; v: P3 }): boolean {
  const px = point[0] * basis.u[0] + point[1] * basis.u[1] + point[2] * basis.u[2]
  const py = point[0] * basis.v[0] + point[1] * basis.v[1] + point[2] * basis.v[2]
  let inside = false
  const pts = loop.points
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!
    const b = pts[j]!
    const ax = a[0] * basis.u[0] + a[1] * basis.u[1] + a[2] * basis.u[2]
    const ay = a[0] * basis.v[0] + a[1] * basis.v[1] + a[2] * basis.v[2]
    const bx = b[0] * basis.u[0] + b[1] * basis.u[1] + b[2] * basis.u[2]
    const by = b[0] * basis.v[0] + b[1] * basis.v[1] + b[2] * basis.v[2]
    if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay || 1e-12) + ax) {
      inside = !inside
    }
  }
  return inside
}

/**
 * 把交线句柄拆成可穿的边句柄。
 *
 * 引擎差异（实测）：occt 逐条给 edge；smlib 直接给一张平面 face，此时从面里取子边。
 * `cad.sections` 与 `buildSectionFace` 共用本函数，避免"面/边/wire 三分支"写两遍。
 * @param kernel 引擎 API。
 * @param curves 交线句柄（edge / wire / face / compound 混合皆可）。
 * @returns `direct` 是引擎直接给出的面（smlib），`edgeHandles` 是拆出的边。
 */
export function collectSectionEdges(
  kernel: BrepEngineApi,
  curves: BrepHandle[],
): { direct: BrepHandle[]; edgeHandles: BrepHandle[] } {
  const direct: BrepHandle[] = []
  const edgeHandles: BrepHandle[] = []
  for (const c of curves) {
    const type = String(kernel.shapeType(c)).toLowerCase()
    if (type === 'face') {
      direct.push(c)
      edgeHandles.push(...kernel.getSubShapes(c, 'edge'))
    } else if (type === 'edge') {
      edgeHandles.push(c)
    } else {
      edgeHandles.push(...kernel.getSubShapes(c, 'edge'))
    }
  }
  return { direct, edgeHandles }
}

/**
 * 截面 → 平面面（外环 + 孔）。
 *
 * 外环 = 投影面积绝对值最大的环；其余环若落在某个外环内部即作该外环的孔（支持一层
 * 孔，即常规通孔/凸台截面；「孔中岛」不做）。截面若有多个互不相连的区域，返回
 * 一个 compound（`cad.area` 对 compound 按子面求和）。
 *
 * @param kernel 引擎 API。
 * @param curves `sectionByPlane` 的原始产物（edge / wire / face 混合皆可）。
 * @param planePoint 平面上一点（共面判定用）。
 * @param normal 平面法向（共面判定 + 投影基底）。
 * @param preEdges 可选的预采样截面边，复用以避免重复采样。
 * @returns face 句柄（多区域时为 compound）。
 */
export function buildSectionFace(
  kernel: BrepEngineApi,
  curves: BrepHandle[],
  planePoint: BrepVec3,
  normal: BrepVec3,
  preEdges?: SectionEdge[],
): BrepHandle {
  const { direct, edgeHandles } = collectSectionEdges(kernel, curves)
  // 引擎已经给面（smlib）→ 直接用，不重复缝。
  if (direct.length > 0) return direct.length === 1 ? direct[0]! : kernel.makeCompound(direct)

  const edges = preEdges ?? edgeHandles.map((e) => sampleEdge(kernel, e))
  for (const e of edges) assertSectionPointsOnPlane(e.points, planePoint, normal)

  const basis = planeBasis(normal)
  const loops = chainLoops(kernel, edges)
  for (const loop of loops) loop.signedArea = projectArea(loop, basis)

  const order = [...loops].sort((a, b) => Math.abs(b.signedArea) - Math.abs(a.signedArea))
  const outer: Loop[] = []
  const holesOf = new Map<Loop, Loop[]>()
  for (const loop of order) {
    // 找**最小**的已认定外环把它包住 —— 孔属于最内层的容器。
    let owner: Loop | undefined
    for (const candidate of outer) {
      if (!pointInLoop(loop.points[0]!, candidate, basis)) continue
      if (owner === undefined || Math.abs(candidate.signedArea) < Math.abs(owner.signedArea)) owner = candidate
    }
    if (owner === undefined) {
      outer.push(loop)
      holesOf.set(loop, [])
    } else {
      holesOf.get(owner)!.push(loop)
    }
  }

  const faces = outer.map((o) => {
    const wire = makeWireOrFail(kernel, o)
    const holes = holesOf.get(o) ?? []
    if (holes.length === 0) return makeFaceOrFail(kernel, wire)
    return makeFaceOrFail(kernel, wire, holes.map((h) => makeWireOrFail(kernel, h)))
  })
  return faces.length === 1 ? faces[0]! : kernel.makeCompound(faces)
}

function makeWireOrFail(kernel: BrepEngineApi, loop: Loop): BrepHandle {
  try {
    return kernel.makeWire(loop.edges)
  } catch (e) {
    throw faijsError(
      'E_SECTION_FACE_FAILED',
      `cannot stitch a section loop (${loop.edges.length} edge(s)) into a wire: ${(e as Error).message}`,
      { hint: "先用 as:'curves' 看交线是否闭合；非闭合截面请改用薄板布尔 cad.cut(solid, slab)。", docsRef: '#sectionbyplane' },
    )
  }
}

function makeFaceOrFail(
  kernel: BrepEngineApi,
  wire: BrepHandle,
  holes?: BrepHandle[],
): BrepHandle {
  try {
    const face = kernel.makeFace(wire)
    return holes && holes.length > 0 ? kernel.addHolesInFace(face, holes) : face
  } catch (e) {
    throw faijsError(
      'E_SECTION_FACE_FAILED',
      `cannot build a planar face from the section wire: ${(e as Error).message}`,
      { hint: "先用 as:'curves' 检查交线；非平面剖面请改用薄板布尔 cad.cut(solid, slab)。", docsRef: '#sectionbyplane' },
    )
  }
}
