/**
 * section-wireframe-diff — L2 验收证据层：截面线框逐元素 diff（buffer 级，环境无关）。
 *
 * @platform occt
 *
 * 为什么存在：官方五维比较（`step-compare.ts`）回答"两件是否在容差内互为同一实体"，
 * 但在体积差 0.00005% 量级时它可能全绿而局部多出料——本次 clamp 的颚部碎块正是这样
 * 漏过 L1 的。本模块把两件放在**同一世界系**切指定平面集，把截面线框解析成几何元素
 * （直线 / 圆弧 / 其他），按解析特征配对，输出"A 多余 / B 多余 / 参数微差"三档清单。
 *
 * 取用面：只走 raw OCCT 内核（`initOcctWasm()`，与 `step-compare.ts` 同一入口）。
 * 原因：L1 `BrepEngineApi` 不暴露 `curveData`——拿不到直线方向、圆弧圆心/半径/起止角，
 * 无法做解析级归一配对；强行走 L1 只能退化成采样折线近似，丢失"圆弧扫角"这一维。
 *
 * 平面无交集是**显式状态**，不得静默成功：要么整平面标注 no-intersection，要么切片
 * 异常标注 error——调用方（测试/脚本）必须能区分"切开了且相等"与"根本没切开"。
 */

import { initOcctWasm } from '../occt-kernel/occtKernel'
import type { OcctKernel, ShapeHandle, Vec3, CurveData } from '../occt-kernel/occtKernel'
import { sectionPlaneEdges } from './section-curves'
import type { StepSource } from './step-compare'

/** 截切平面规格（世界系）。 */
export interface SectionPlaneSpec {
  /** 平面上一点（mm）。 */
  point: Vec3
  /** 平面法向（内部单位化；不需要调用方预处理）。 */
  normal: Vec3
}

/** 可选容差。默认值与本次实测口径一致，均可配——不得改默认值来迁就判定。 */
export interface SectionWireframeDiffOptions {
  /** 判定"同一条线"的几何容差（mm）。默认 1e-5。 */
  linearTolerance?: number
  /** 判定"同一条线但参数表达微差"的容差（mm）。默认 0.05。 */
  paramTolerance?: number
}

/** 采样点数：跨类型配对（如直线 vs B 样条近似）时的折线 Hausdorff 精度。 */
const SAMPLE_COUNT = 9

/** 默认容差（模块级常量，报告与测试都引用，避免"魔法数字散落"）。 */
export const DEFAULT_SECTION_WIREFRAME_OPTIONS: Required<SectionWireframeDiffOptions> = {
  linearTolerance: 1e-5,
  paramTolerance: 0.05,
}

/**
 * 截面元素描述子。
 *
 * `a`/`b` 保持边的参数序端点；配对距离对反向鲁棒（见 `endpointsDistance`），
 * 不依赖端点排序——排序会被 1e-7 量级的坐标抖动翻转。`samples` 为参数序采样，
 * 给跨类型配对做折线 Hausdorff 用。解析类元素额外带圆心/半径/扫角等特征。
 */
export interface SectionElement {
  kind: 'line' | 'circle' | 'other'
  /** OCCT 原始曲线类型（`CurveKind`），用于 same-kind 判定与报告展示。 */
  curveKind: string
  a: Vec3
  b: Vec3
  /** 弧长（mm）。 */
  length: number
  /** 参数序采样点（含两端点），跨类型配对的回退距离用。 */
  samples: Vec3[]
  /** kind==='circle'：圆心（mm）。 */
  center?: Vec3
  /** kind==='circle'：单位轴向。 */
  axis?: Vec3
  /** kind==='circle'：半径（mm）。 */
  radius?: number
  /** kind==='circle'：参数中点处的 3D 点（mm），捕捉扫角域差异。 */
  mid?: Vec3
  /** kind==='circle'：扫角（度）。 */
  sweepDeg?: number
  /** kind==='circle'：扫角（弧度，与 `sweepDeg` 等价）。 */
  sweepRad?: number
}

/** 一对配上的元素及其偏差。 */
export interface SectionPair {
  elementA: SectionElement
  elementB: SectionElement
  /** 距离度量（mm）；两元素种类不同时为折线 Hausdorff 距离。 */
  distance: number
}

/** 参数微差：配对成功但偏差超出线性容差（与 `SectionPair` 同形，语义分档）。 */
export type SectionParamDifference = SectionPair

/** 未配对元素及其侧别。 */
export interface SectionUnpaired {
  side: 'A' | 'B'
  element: SectionElement
}

/** 单个平面的 diff 结果。 */
export interface PlaneSectionDiff {
  plane: SectionPlaneSpec
  /**
   * - `compared`：两侧都有截面元素，已完成配对；
   * - `no-intersection`：至少一侧与该平面无交集（显式标注，不是"相等"）；
   * - `error`：切片过程抛错，原因见 `error`。
   */
  status: 'compared' | 'no-intersection' | 'error'
  /** status==='error' 时的错误信息。 */
  error?: string
  /** 配对且偏差 ≤ linearTolerance 的元素对数。 */
  matched: number
  /** 配对但 linearTolerance < 偏差 ≤ paramTolerance 的元素对。 */
  paramDiffs: SectionParamDifference[]
  /** A 侧未配对元素（"B 缺了这些"）。 */
  onlyInA: SectionElement[]
  /** B 侧未配对元素（"A 缺了这些"）。 */
  onlyInB: SectionElement[]
}

/** 整体结果。 */
export interface StepSectionDiffResult {
  labelA: string
  labelB: string
  planes: PlaneSectionDiff[]
  /**
   * 无任何"多余/缺失"元素（只统计 onlyInA / onlyInB）时为 true。
   *
   * `paramDiffs`（表达层微差，例如参考件与重建件之间 3.8e-5 mm 的残余刚体偏移）
   * **不否决**等价：它回答的是"差异长什么样"，是否可接受由调用方按容差裁决；
   * 需要严判时看 `maxParamDeviation`。
   */
  equivalent: boolean
  /** 全部参数微差中的最大偏差（mm）；无微差为 0。 */
  maxParamDeviation: number
}

/** 工具函数：分量最大绝对差。 */
function vecMaxAbsDiff(p: Vec3, q: Vec3): number {
  return Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y), Math.abs(p.z - q.z))
}

function vecDist(p: Vec3, q: Vec3): number {
  return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
}

/**
 * 端点配对距离（对反向鲁棒）。
 *
 * 不预先排序端点：坐标在 1e-7 量级抖动时字典序可能把 A、B 两侧排成相反顺序
 * （本次 clamp 实测踩到：同一条竖边的两端点 x 相同、差 1e-7，导致误判"缺失"）。
 * 改为对两种对应关系取较小者——直线的方向本身不携带验收信息。
 */
function endpointsDistance(a1: Vec3, a2: Vec3, b1: Vec3, b2: Vec3): number {
  const direct = Math.max(vecMaxAbsDiff(a1, b1), vecMaxAbsDiff(a2, b2))
  const crossed = Math.max(vecMaxAbsDiff(a1, b2), vecMaxAbsDiff(a2, b1))
  return Math.min(direct, crossed)
}
function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z)
  if (len === 0 || !Number.isFinite(len)) return { x: 0, y: 0, z: 1 }
  return { x: v.x / len, y: v.y / len, z: v.z / len }
}

/** 点到线段距离。 */
function pointSegmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const abz = b.z - a.z
  const len2 = abx * abx + aby * aby + abz * abz
  let t = 0
  if (len2 > 0) {
    t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2
    t = Math.min(1, Math.max(0, t))
  }
  return vecDist(p, { x: a.x + abx * t, y: a.y + aby * t, z: a.z + abz * t })
}

/** 折线到折线的单向最大最近距离（采样点足够密时是 Hausdorff 距离的稳健近似）。 */
function polylineDistance(from: Vec3[], to: Vec3[]): number {
  let worst = 0
  for (const p of from) {
    let best = Infinity
    for (let i = 0; i + 1 < to.length; i++) {
      best = Math.min(best, pointSegmentDistance(p, to[i], to[i + 1]))
    }
    if (best === Infinity) best = vecDist(p, to[0])
    worst = Math.max(worst, best)
  }
  return worst
}

/** 双向折线距离（对称 Hausdorff 近似）。 */
function sampledDistance(x: SectionElement, y: SectionElement): number {
  return Math.max(polylineDistance(x.samples, y.samples), polylineDistance(y.samples, x.samples))
}

function lineDistance(x: SectionElement, y: SectionElement): number {
  return endpointsDistance(x.a, x.b, y.a, y.b)
}

function circleDistance(x: SectionElement, y: SectionElement): number {
  const cx = x.center!
  const cy = y.center!
  const rx = x.radius!
  const ry = y.radius!
  // 扫角差折算成长度：θ(rad) × r(mm)。两者取大半径，避免小半径低估。
  const sweepRad = Math.abs((x.sweepDeg ?? 0) - (y.sweepDeg ?? 0)) * (Math.PI / 180)
  return Math.max(
    vecMaxAbsDiff(cx, cy),
    Math.abs(rx - ry),
    vecMaxAbsDiff(x.mid!, y.mid!),
    Math.max(rx, ry) * sweepRad,
  )
}

function otherDistance(x: SectionElement, y: SectionElement): number {
  return Math.max(
    endpointsDistance(x.a, x.b, y.a, y.b),
    Math.abs(x.length - y.length),
    sampledDistance(x, y),
  )
}

/**
 * 元素间距离。
 *
 * 同类型走解析特征（直线比端点、圆弧比圆心/半径/扫角/弧中点）；其余情况
 * （含直线 vs B 样条这类"同几何不同表示"）退化为采样折线 Hausdorff，保证
 * 不同建模路径产生的表示差异也能被量出而不是直接判"缺失"。
 *
 * @param x - A 侧截面元素。
 * @param y - B 侧截面元素。
 * @returns 归一化前的原始距离（mm；角度类差异按弧长折算）。
 */
export function sectionElementDistance(x: SectionElement, y: SectionElement): number {
  if (x.kind === 'line' && y.kind === 'line') return lineDistance(x, y)
  if (x.kind === 'circle' && y.kind === 'circle') return circleDistance(x, y)
  if (x.kind === 'other' && y.kind === 'other' && x.curveKind === y.curveKind) return otherDistance(x, y)
  return sampledDistance(x, y)
}

/** 贪心全局最优配对：所有候选对按距离升序，互斥占用。 */
function pairGreedy(
  elemsA: SectionElement[],
  elemsB: SectionElement[],
): { pairs: { ia: number; ib: number; distance: number }[]; freeA: Set<number>; freeB: Set<number> } {
  const candidates: { ia: number; ib: number; distance: number }[] = []
  for (let ia = 0; ia < elemsA.length; ia++) {
    for (let ib = 0; ib < elemsB.length; ib++) {
      candidates.push({ ia, ib, distance: sectionElementDistance(elemsA[ia], elemsB[ib]) })
    }
  }
  candidates.sort((p, q) => p.distance - q.distance)
  const usedA = new Set<number>()
  const usedB = new Set<number>()
  const pairs: { ia: number; ib: number; distance: number }[] = []
  for (const c of candidates) {
    if (usedA.has(c.ia) || usedB.has(c.ib)) continue
    usedA.add(c.ia)
    usedB.add(c.ib)
    pairs.push(c)
  }
  const freeA = new Set<number>(elemsA.map((_, i) => i).filter((i) => !usedA.has(i)))
  const freeB = new Set<number>(elemsB.map((_, i) => i).filter((i) => !usedB.has(i)))
  return { pairs, freeA, freeB }
}

/** 取边的两端点：优先顶点坐标（精确），顶点缺失时退回曲线参数端点。 */
function edgeEndpoints(kernel: OcctKernel, edge: ShapeHandle, data: CurveData): [Vec3, Vec3] {
  const verts = kernel.getSubShapes(edge, 'vertex')
  try {
    if (verts.length >= 2) {
      return [kernel.vertexPosition(verts[0]), kernel.vertexPosition(verts[verts.length - 1])]
    }
    if (verts.length === 1) {
      const p = kernel.vertexPosition(verts[0])
      return [p, p]
    }
  } finally {
    for (const v of verts) kernel.release(v)
  }
  return [
    kernel.curvePointAtParam(edge, data.first),
    kernel.curvePointAtParam(edge, data.last),
  ]
}

/** 按参数均匀采样（含两端点）。 */
function sampleEdge(kernel: OcctKernel, edge: ShapeHandle, data: CurveData): Vec3[] {
  const pts: Vec3[] = []
  const span = data.last - data.first
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    pts.push(kernel.curvePointAtParam(edge, data.first + (span * i) / (SAMPLE_COUNT - 1)))
  }
  return pts
}

/** 边 → 元素描述子。 */
function buildElement(kernel: OcctKernel, edge: ShapeHandle): SectionElement {
  const data = kernel.curveData(edge)
  const [rawA, rawB] = edgeEndpoints(kernel, edge, data)
  const samples = sampleEdge(kernel, edge, data)
  const base = {
    curveKind: data.kind,
    length: kernel.getLength(edge),
    samples,
  }
  if (data.kind === 'line') {
    return { ...base, kind: 'line', a: rawA, b: rawB }
  }
  if (data.kind === 'circle') {
    const mid = kernel.curvePointAtParam(edge, (data.first + data.last) / 2)
    return {
      ...base,
      kind: 'circle',
      a: rawA,
      b: rawB,
      center: data.center,
      axis: normalize(data.axis),
      radius: data.radius,
      mid,
      sweepDeg: Math.abs(data.last - data.first) * (180 / Math.PI),
      sweepRad: Math.abs(data.last - data.first),
    }
  }
  return { ...base, kind: 'other', a: rawA, b: rawB }
}

/** 释放一条边的全部句柄（描述子本身已是纯数据，不持有句柄）。 */
function releaseEdges(kernel: OcctKernel, edges: ShapeHandle[]): void {
  for (const e of edges) kernel.release(e)
}

/** 校验平面参数（不静默接受 NaN / 零法向）。 */
function validatePlane(plane: SectionPlaneSpec, index: number): void {
  const { point, normal } = plane
  const ok = (v: Vec3 | undefined): v is Vec3 =>
    !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
  if (!ok(point)) throw new Error(`planes[${index}].point must be a finite {x,y,z}`)
  if (!ok(normal)) throw new Error(`planes[${index}].normal must be a finite {x,y,z}`)
}

/**
 * 对两件 STEP 做截面线框 diff（buffer 级，环境无关）。
 *
 * @param a - 参考侧 STEP 字节（标签用于报告）。
 * @param b - 候选侧 STEP 字节。
 * @param planes - 截切平面列表（世界系 `{point, normal}`）；至少一个。
 * @param options - 容差（`linearTolerance` / `paramTolerance`）。
 * @returns 逐平面 diff 结果；`equivalent` 仅在全部平面 compared 且零差异时为 true。
 * @throws 平面列表为空、平面参数非法，或 OCCT 内核不可用（`E_OCCT_NOT_INITIALIZED`）。
 */
export async function diffStepSections(
  a: StepSource,
  b: StepSource,
  planes: SectionPlaneSpec[],
  options: SectionWireframeDiffOptions = {},
): Promise<StepSectionDiffResult> {
  if (!Array.isArray(planes) || planes.length === 0) {
    throw new Error('diffStepSections: planes must be a non-empty array of {point, normal}')
  }
  planes.forEach(validatePlane)
  const opts = { ...DEFAULT_SECTION_WIREFRAME_OPTIONS, ...options }
  if (!(opts.linearTolerance > 0) || !(opts.paramTolerance > 0) || opts.paramTolerance < opts.linearTolerance) {
    throw new Error(
      `diffStepSections: require 0 < linearTolerance <= paramTolerance, got ${opts.linearTolerance} / ${opts.paramTolerance}`,
    )
  }

  const kernel = await initKernel()
  const shapeA = kernel.importStep(toExactArrayBuffer(a.data))
  const shapeB = kernel.importStep(toExactArrayBuffer(b.data))
  const result: StepSectionDiffResult = {
    labelA: a.label ?? '<bufferA>',
    labelB: b.label ?? '<bufferB>',
    planes: [],
    equivalent: true,
    maxParamDeviation: 0,
  }
  try {
    for (const plane of planes) {
      result.planes.push(diffOnePlane(kernel, shapeA, shapeB, plane, opts))
    }
  } finally {
    kernel.release(shapeA)
    kernel.release(shapeB)
  }
  result.equivalent = result.planes.every(
    (p) => p.status === 'compared' && p.onlyInA.length === 0 && p.onlyInB.length === 0,
  )
  result.maxParamDeviation = result.planes.reduce(
    (worst, p) => Math.max(worst, ...p.paramDiffs.map((d) => d.distance)),
    0,
  )
  return result
}

/** 内核未初始化时给出可操作的错误码（与 step-compare 同惯例）。 */
async function initKernel(): Promise<OcctKernel> {
  try {
    return await initOcctWasm()
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err)
    const wrapped = new Error(
      `E_OCCT_NOT_INITIALIZED: section wireframe diff needs an initialized OCCT kernel (a browser host must call setOcctWasmInitFn). Cause: ${cause}`,
    ) as Error & { code: string }
    wrapped.code = 'E_OCCT_NOT_INITIALIZED'
    throw wrapped
  }
}

/** `Uint8Array` 视图只取精确字节范围（池化 Buffer 的尾部垃圾会让 importStep 失败）。 */
function toExactArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof Uint8Array) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  }
  return data
}

/** 单平面 diff。 */
function diffOnePlane(
  kernel: OcctKernel,
  shapeA: ShapeHandle,
  shapeB: ShapeHandle,
  plane: SectionPlaneSpec,
  opts: Required<SectionWireframeDiffOptions>,
): PlaneSectionDiff {
  const normal = normalize(plane.normal)
  const normalizedPlane = { point: { ...plane.point }, normal }
  let edgesA: ShapeHandle[] = []
  let edgesB: ShapeHandle[] = []
  try {
    edgesA = sectionPlaneEdges(kernel, shapeA, plane.point, normal).edges
    edgesB = sectionPlaneEdges(kernel, shapeB, plane.point, normal).edges
  } catch (err) {
    releaseEdges(kernel, edgesA)
    releaseEdges(kernel, edgesB)
    return {
      plane: normalizedPlane,
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      matched: 0,
      paramDiffs: [],
      onlyInA: [],
      onlyInB: [],
    }
  }
  if (edgesA.length === 0 || edgesB.length === 0) {
    releaseEdges(kernel, edgesA)
    releaseEdges(kernel, edgesB)
    return {
      plane: normalizedPlane,
      status: 'no-intersection',
      matched: 0,
      paramDiffs: [],
      onlyInA: [],
      onlyInB: [],
    }
  }

  let elemsA: SectionElement[] = []
  let elemsB: SectionElement[] = []
  try {
    elemsA = edgesA.map((e) => buildElement(kernel, e))
    elemsB = edgesB.map((e) => buildElement(kernel, e))
  } finally {
    releaseEdges(kernel, edgesA)
    releaseEdges(kernel, edgesB)
  }

  const { pairs, freeA, freeB } = pairGreedy(elemsA, elemsB)
  const paramDiffs: SectionParamDifference[] = []
  let matched = 0
  for (const p of pairs) {
    const elementA = elemsA[p.ia]
    const elementB = elemsB[p.ib]
    if (p.distance <= opts.linearTolerance) {
      matched++
    } else if (p.distance <= opts.paramTolerance) {
      paramDiffs.push({ elementA, elementB, distance: p.distance })
    } else {
      // 距离过大的"配对"没有意义：退回未配对清单，交给人工裁决。
      freeA.add(p.ia)
      freeB.add(p.ib)
    }
  }
  return {
    plane: normalizedPlane,
    status: 'compared',
    matched,
    paramDiffs,
    onlyInA: [...freeA].sort((x, y) => x - y).map((i) => elemsA[i]),
    onlyInB: [...freeB].sort((x, y) => x - y).map((i) => elemsB[i]),
  }
}
