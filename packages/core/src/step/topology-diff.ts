/**
 * topology-diff — L3 差异定位层：把 strict 拓扑计数差还原成"哪些边/顶点没配上对"。
 *
 * @platform occt
 *
 * 为什么存在：`--strict-topology` 只报 face/edge/vertex 计数（例如 clamp 一对件
 * 82 vs 80 条边），回答不了"多出来的 2 条边在哪、是不是可接受的切点残留"。本模块
 * 在同一世界系内按几何容差把两件的边与顶点配对，输出未配对清单并给出类别
 * （共线 / 相切 / 共面切点 / 孤立），让差异可人工裁决。
 *
 * 边界（与计划 E4 一致）：只处理**同坐标系**两件。姿态不一致时先走 canonical-pose
 * （E2）或明确要求 bitwise——本模块不做任何对齐，位置数字就是原样坐标。
 */

import { initOcctWasm } from '../occt-kernel/occtKernel'
import type { OcctKernel, ShapeHandle, Vec3 } from '../occt-kernel/occtKernel'
import type { StepSource } from './step-compare'

/** 配对容差（mm）。缺省与 L1 默认线性容差一致（1e-4）。 */
export interface TopologyLocateOptions {
  tolerance?: number
}

/** L3 缺省配对容差（mm），与 L1 `linearTolerance` 缺省保持一致。 */
export const DEFAULT_TOPOLOGY_LOCATE_TOLERANCE = 1e-4

/**
 * 剖分残留的相对容差：同一曲线被 union 缝切成一大一小时，小段整体落在大段上
 * （clamp 鼻锥过渡区实测 ~3.5e-3 mm，约为半段长度的 3e-4）。绝对容差认不出这种
 * 情况，所以额外允许"端点相接 + 重叠度 ≤ 该系数 × 较短边长"也算同一几何。
 */
export const SUBDIVISION_RELATIVE_TOLERANCE = 1e-3

/**
 * 曲线采样点数（端点包含在内）。
 *
 * 折线近似的弦差按 1/n² 收敛：clamp 鼻锥过渡区的半段边在 9 点下偏差 1.7e-1 mm、
 * 33 点 1.3e-2 mm、65 点 5.8e-3 mm、129 点 3.9e-3 mm（真值 ~3.5e-3 mm）。配对
 * 容差带是剖分相对容差 × 较短边长（12.1 mm × 1e-3 ≈ 1.2e-2 mm），49 点刚好
 * 落到带内（~5.7e-3 mm）；再密只是平方级变慢。
 */
const EDGE_SAMPLE_COUNT = 49

interface EdgeFingerprint {
  index: number
  mid: Vec3
  dir: Vec3
  length: number
  a: Vec3
  b: Vec3
  /** 参数均匀采样的折线点（含两端点），用于曲线感知的距离计算。 */
  samples: Vec3[]
}

/** 未配对边的类别。 */
export type UnpairedEdgeCategory =
  /** 与对侧某条边在容差内几何重叠：直线共线，或同一曲线被切成多段（剖分残留）。 */
  | 'collinear'
  /** 不与对侧边重叠，但最近距离 ≤ 10×容差（端点相接 / 过渡区相邻）。 */
  | 'tangent'
  /** 找不到任何邻近对侧边。 */
  | 'isolated'

/** 未配对顶点的类别。 */
export type UnpairedVertexCategory =
  /** 落在对侧某条边的容差范围内（"共面切点"型残留）。 */
  | 'coplanar-tangent-point'
  /** 孤立点。 */
  | 'isolated'

/** 一条未配对的边：指纹 + 类别 + 最近对侧距离。 */
export interface UnpairedEdge {
  edge: EdgeFingerprint
  category: UnpairedEdgeCategory
  /** 最近对侧元素的距离（mm），孤立为 null。 */
  nearestDistance: number | null
}

/** 一个未配对的顶点：位置 + 类别 + 最近对侧距离。 */
export interface UnpairedVertex {
  position: Vec3
  category: UnpairedVertexCategory
  nearestDistance: number | null
}

/** L3 定位结果：配对计数 + 四个未配对清单 + 是否完全对齐。 */
export interface StepTopologyDiffResult {
  labelA: string
  labelB: string
  tolerance: number
  edgesMatched: number
  verticesMatched: number
  edgesOnlyInA: UnpairedEdge[]
  edgesOnlyInB: UnpairedEdge[]
  verticesOnlyInA: UnpairedVertex[]
  verticesOnlyInB: UnpairedVertex[]
  /** 未配对总数为 0（容差内两件拓扑完全对齐）。 */
  aligned: boolean
}

function sub(vec: Vec3, o: Vec3): Vec3 {
  return { x: vec.x - o.x, y: vec.y - o.y, z: vec.z - o.z }
}
function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}
function norm(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z)
}
function normalize(v: Vec3): Vec3 {
  const len = norm(v)
  if (len === 0 || !Number.isFinite(len)) return { x: 0, y: 0, z: 1 }
  return { x: v.x / len, y: v.y / len, z: v.z / len }
}
function pointSegmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a)
  const len2 = dot(ab, ab)
  let t = 0
  if (len2 > 0) {
    t = Math.min(1, Math.max(0, dot(sub(p, a), ab) / len2))
  }
  return vecDist(p, { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t })
}

/** 点到折线的最小距离。 */
function pointPolylineDistance(p: Vec3, samples: Vec3[]): number {
  let best = Infinity
  for (let i = 0; i + 1 < samples.length; i++) {
    best = Math.min(best, pointSegmentDistance(p, samples[i], samples[i + 1]))
  }
  return best
}

/** 有向 Hausdorff：samples 各点到 other 折线的最大距离。 */
function directedPolylineDistance(samples: Vec3[], other: Vec3[]): number {
  let worst = 0
  for (const p of samples) {
    worst = Math.max(worst, pointPolylineDistance(p, other))
  }
  return worst
}

function vecDist(p: Vec3, q: Vec3): number {
  return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
}

/**
 * 两条边的重叠度（mm）：两个方向 Hausdorff 的较小值。
 *
 * 用 min 而非 max：同一曲线被 union 缝切成一大一小时（clamp 的鼻锥过渡区就是这样），
 * 短段的每一点都落在长段上，但长段后半程离短段很远——max 会把这种"剖分残留"
 * 判成完全不同的两条边，min 才能识别出它们是同一曲线的两截。
 */
function edgeOverlapDistance(x: EdgeFingerprint, y: EdgeFingerprint): number {
  return Math.min(
    directedPolylineDistance(x.samples, y.samples),
    directedPolylineDistance(y.samples, x.samples),
  )
}

/** 两条边最近接触距离（mm）：端点互到对侧折线的最小值。 */
function edgeEdgeDistance(x: EdgeFingerprint, y: EdgeFingerprint): number {
  return Math.min(
    ...x.samples.flatMap((p) => [pointPolylineDistance(p, y.samples)]),
    ...y.samples.flatMap((p) => [pointPolylineDistance(p, x.samples)]),
  )
}

/**
 * 配对度量就是几何重叠度，**不能**加"弦向夹角 × 长度"惩罚：同一曲线被 union 缝
 * 切成一大一小时（clamp 鼻锥过渡区就是这样），半段的弦向和整段差得很多
 * （实测 ~0.55 rad），一加角度项就会把剖分残留判成两条完全不同的边，
 * 正好丢掉本模块要找的差异。
 */

/**
 * 互最近配对：i 的最优是 j 且 j 的最优也是 i 才成对。
 *
 * 不用全局贪心：夹具一类的对称/密集元素在 1e-5 量级抖动下会让贪心"抢亲"，
 * 把本应互配的对应元素挤成未配对（实测 clamp：贪心报 4+6 条边未配对，
 * 互最近收敛到真实的表达差）。距离超容差的配对在调用处退回未配对清单。
 */
function pairMutual<T, U>(
  a: T[],
  b: U[],
  distance: (ia: number, ib: number) => number,
  accept?: (ia: number, ib: number) => boolean,
): { pairs: { ia: number; ib: number; distance: number }[]; freeA: Set<number>; freeB: Set<number> } {
  const bestB = a.map((_, ia) => {
    let j = -1
    let d = Infinity
    for (let ib = 0; ib < b.length; ib++) {
      if (accept && !accept(ia, ib)) continue
      const cand = distance(ia, ib)
      if (cand < d) {
        d = cand
        j = ib
      }
    }
    return { j, d }
  })
  const bestA = b.map((_, ib) => {
    let i = -1
    let d = Infinity
    for (let ia = 0; ia < a.length; ia++) {
      if (accept && !accept(ia, ib)) continue
      const cand = distance(ia, ib)
      if (cand < d) {
        d = cand
        i = ia
      }
    }
    return { i, d }
  })
  const pairs: { ia: number; ib: number; distance: number }[] = []
  const usedA = new Set<number>()
  const usedB = new Set<number>()
  for (let ia = 0; ia < a.length; ia++) {
    const { j, d } = bestB[ia]
    if (j >= 0 && bestA[j].i === ia && !usedA.has(ia) && !usedB.has(j)) {
      usedA.add(ia)
      usedB.add(j)
      pairs.push({ ia, ib: j, distance: d })
    }
  }
  return {
    pairs,
    freeA: new Set(a.map((_, i) => i).filter((i) => !usedA.has(i))),
    freeB: new Set(b.map((_, i) => i).filter((i) => !usedB.has(i))),
  }
}

function readVertices(kernel: OcctKernel, shape: ShapeHandle): Vec3[] {
  const verts = kernel.getSubShapes(shape, 'vertex')
  try {
    return verts.map((v) => kernel.vertexPosition(v))
  } finally {
    for (const v of verts) kernel.release(v)
  }
}

function readEdges(kernel: OcctKernel, shape: ShapeHandle): EdgeFingerprint[] {
  const edges = kernel.getSubShapes(shape, 'edge')
  try {
    return edges.map((edge, index) => {
      const data = kernel.curveData(edge)
      const first = data.first
      const last = data.last
      const a = kernel.curvePointAtParam(edge, first)
      const b = kernel.curvePointAtParam(edge, last)
      const samples: Vec3[] = []
      for (let i = 0; i < EDGE_SAMPLE_COUNT; i++) {
        const t = first + ((last - first) * i) / (EDGE_SAMPLE_COUNT - 1)
        samples.push(kernel.curvePointAtParam(edge, t))
      }
      const length = kernel.getLength(edge)
      // 中点取参数中点（比两端点平均更贴近曲线实际中心）。
      const mid = kernel.curvePointAtParam(edge, (first + last) / 2)
      return { index, mid, dir: normalize(sub(b, a)), length, a, b, samples }
    })
  } finally {
    for (const e of edges) kernel.release(e)
  }
}

/**
 * 未配对边分类：在预算好的距离矩阵行里挑最近的对侧边并定类别。
 *
 * 距离矩阵在 locate 入口一次性算好（采样折线的重叠度/最近接触），避免每个未配对
 * 元素都重扫全部对侧边——容差极小时未配对元素多达上百，重复扫会平方爆炸。
 */
function categorizeEdge(
  edge: EdgeFingerprint,
  overlapRow: number[],
  nearRow: number[],
  tolerance: number,
  selfLength: number,
  otherLengths: number[],
): UnpairedEdge {
  let best: { ib: number; overlap: number; near: number } | null = null
  for (let ib = 0; ib < overlapRow.length; ib++) {
    const overlap = overlapRow[ib]
    const near = nearRow[ib]
    const same = overlap <= tolerance || (near <= tolerance && overlap <= SUBDIVISION_RELATIVE_TOLERANCE * Math.min(selfLength, otherLengths[ib]))
    const bestSame = best
      ? best.overlap <= tolerance ||
        (best.near <= tolerance && best.overlap <= SUBDIVISION_RELATIVE_TOLERANCE * Math.min(selfLength, otherLengths[best.ib]))
      : false
    const better = !best || (same && !bestSame) || (same === bestSame && overlap < best.overlap)
    if (better) {
      best = { ib, overlap, near }
    }
  }
  if (!best) return { edge, category: 'isolated', nearestDistance: null }
  const sameAsBest =
    best.overlap <= tolerance ||
    (best.near <= tolerance && best.overlap <= SUBDIVISION_RELATIVE_TOLERANCE * Math.min(selfLength, otherLengths[best.ib]))
  if (sameAsBest) {
    // 同一几何：直线共线，或同一曲线被剖分成多段（残留切点）。
    return { edge, category: 'collinear', nearestDistance: best.overlap }
  }
  if (best.near <= tolerance * 10) {
    return { edge, category: 'tangent', nearestDistance: best.near }
  }
  return { edge, category: 'isolated', nearestDistance: best.near }
}

function categorizeVertex(pos: Vec3, otherEdges: EdgeFingerprint[], tolerance: number): UnpairedVertex {
  let best: number | null = null
  for (const edge of otherEdges) {
    best = Math.min(best ?? Infinity, pointPolylineDistance(pos, edge.samples))
  }
  if (best !== null && best <= tolerance) {
    return { position: pos, category: 'coplanar-tangent-point', nearestDistance: best }
  }
  return { position: pos, category: 'isolated', nearestDistance: best }
}

/**
 * 在容差内配对两件的边与顶点，输出未配对清单（buffer 级，环境无关）。
 *
 * @param a - 参考侧 STEP 字节。
 * @param b - 候选侧 STEP 字节。
 * @param options - `tolerance`（缺省 1e-4，与 L1 线性容差一致）。
 * @returns 未配对边/顶点清单与配对计数；`aligned=true` 表示容差内完全对齐。
 */
export async function locateStepTopologyDiff(
  a: StepSource,
  b: StepSource,
  options: TopologyLocateOptions = {},
): Promise<StepTopologyDiffResult> {
  const tolerance = options.tolerance ?? DEFAULT_TOPOLOGY_LOCATE_TOLERANCE
  if (!(tolerance > 0)) throw new Error(`locateStepTopologyDiff: tolerance must be > 0, got ${tolerance}`)
  const kernel = await initKernel()
  const shapeA = kernel.importStep(toExactArrayBuffer(a.data))
  const shapeB = kernel.importStep(toExactArrayBuffer(b.data))
  try {
    const edgesA = readEdges(kernel, shapeA)
    const edgesB = readEdges(kernel, shapeB)
    const vertsA = readVertices(kernel, shapeA)
    const vertsB = readVertices(kernel, shapeB)

    // 距离矩阵一次算好：配对与分类共用，避免未配对多时反复重扫（容差极小时是平方级）。
    const overlapAB = edgesA.map((ea) => edgesB.map((eb) => edgeOverlapDistance(ea, eb)))
    const nearAB = edgesA.map((ea) => edgesB.map((eb) => edgeEdgeDistance(ea, eb)))

    // 边配对只接受"同一几何"（绝对容差或剖分相对容差）的候选，其余直接进未配对清单。
    const lenA = edgesA.map((e) => e.length)
    const lenB = edgesB.map((e) => e.length)
    const acceptable = (ia: number, ib: number): boolean =>
      overlapAB[ia][ib] <= tolerance ||
      (nearAB[ia][ib] <= tolerance &&
        overlapAB[ia][ib] <= SUBDIVISION_RELATIVE_TOLERANCE * Math.min(lenA[ia], lenB[ib]))
    const edgePairs = pairMutual(
      edgesA,
      edgesB,
      (ia, ib) => overlapAB[ia][ib],
      acceptable,
    )
    const vertPairs = pairMutual(vertsA, vertsB, (ia, ib) => vecDist(vertsA[ia], vertsB[ib]))

    // 顶点无"剖分"语义：距离超容差的配对退回未配对清单，交类别标注裁决。
    const edgesMatched = edgePairs.pairs.length
    let verticesMatched = 0
    for (const p of vertPairs.pairs) {
      if (p.distance <= tolerance) verticesMatched++
      else {
        vertPairs.freeA.add(p.ia)
        vertPairs.freeB.add(p.ib)
      }
    }

    const edgesOnlyInA = [...edgePairs.freeA]
      .sort((x, y) => x - y)
      .map((i) => categorizeEdge(edgesA[i], overlapAB[i], nearAB[i], tolerance, lenA[i], lenB))
    const edgesOnlyInB = [...edgePairs.freeB]
      .sort((x, y) => x - y)
      .map((i) => categorizeEdge(edgesB[i], overlapAB.map((row) => row[i]), nearAB.map((row) => row[i]), tolerance, lenB[i], lenA))

    const verticesOnlyInA = [...vertPairs.freeA]
      .sort((x, y) => x - y)
      .map((i) => categorizeVertex(vertsA[i], edgesB, tolerance))
    const verticesOnlyInB = [...vertPairs.freeB]
      .sort((x, y) => x - y)
      .map((i) => categorizeVertex(vertsB[i], edgesA, tolerance))

    return {
      labelA: a.label ?? '<bufferA>',
      labelB: b.label ?? '<bufferB>',
      tolerance,
      edgesMatched,
      verticesMatched,
      edgesOnlyInA,
      edgesOnlyInB,
      verticesOnlyInA,
      verticesOnlyInB,
      aligned:
        edgesOnlyInA.length === 0 &&
        edgesOnlyInB.length === 0 &&
        verticesOnlyInA.length === 0 &&
        verticesOnlyInB.length === 0,
    }
  } finally {
    kernel.release(shapeA)
    kernel.release(shapeB)
  }
}

async function initKernel(): Promise<OcctKernel> {
  try {
    return await initOcctWasm()
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err)
    const wrapped = new Error(
      `E_OCCT_NOT_INITIALIZED: topology diff needs an initialized OCCT kernel. Cause: ${cause}`,
    ) as Error & { code: string }
    wrapped.code = 'E_OCCT_NOT_INITIALIZED'
    throw wrapped
  }
}

function toExactArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof Uint8Array) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  }
  return data
}
