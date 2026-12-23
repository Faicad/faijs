/**
 * metamorphic — 7 组通用变形关系（MR）断言器（方案 §4.2.2，纯测试侧）。
 *
 * 与解析 oracle 互补：不依赖已知闭式解，只断言「合法变换前后结果必须满足的不变量」。
 * 所有断言失败抛出带 `[metamorphic/<group>]` 前缀的 Error；测试侧可用
 * `expect(() => ...).toThrow(...)` 做变异检出率验证。
 */

import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle, BrepTessellateOptions } from '../../src/brep/engine/types'
import {
  analyzeClosedMesh,
  assertClose,
  assertVecClose,
  rotateVectorAroundAxis,
  symmetricEigenvalues,
  tolFor,
  v3,
  vadd,
  vdot,
  vscale,
  vsub,
  vunit,
  type Mat3,
  type SurfaceKind,
  type Vec3,
} from './geometry-oracle'

export interface MrOptions {
  /** 特征尺寸 L（mm）；缺省取基准 bbox 对角线。 */
  characteristicSize?: number
  surfaceKind?: SurfaceKind
  /** 三角网格 tessellation 参数；缺省取细网格（弦高 L·1e-4、角偏差 0.05 rad）以保证惯性特征值稳定。 */
  meshOptions?: BrepTessellateOptions
  /** 容差放宽倍率（默认 1；只在有 GOTCHA 根因时显式传入）。 */
  toleranceScale?: number
}

export interface ShapeInvariants {
  volume: number
  area: number
  centroid: Vec3
  /** 单位密度绕质心惯性张量的特征值（升序），由独立散度定理网格积分计算。 */
  inertiaEigenvalues: [number, number, number]
  bboxMin: Vec3
  bboxMax: Vec3
  bboxDiagonal: number
  edgeTotalLength: number
  nSolids: number
  nShells: number
  nFaces: number
  nEdges: number
  surfaceTypeCounts: Record<string, number>
  curveTypeCounts: Record<string, number>
  isValid: boolean
}

function countBy<T>(items: T[], keyOf: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const item of items) {
    const k = keyOf(item)
    out[k] = (out[k] ?? 0) + 1
  }
  return out
}

function assertCountsEqual(actual: Record<string, number>, expected: Record<string, number>, label: string): void {
  const ka = Object.keys(actual).sort()
  const kb = Object.keys(expected).sort()
  if (ka.join(',') !== kb.join(',')) {
    throw new Error(`[metamorphic] ${label}: keys changed (${ka.join(',')} vs ${kb.join(',')})`)
  }
  for (const k of kb) {
    if (actual[k] !== expected[k]) {
      throw new Error(`[metamorphic] ${label}: count of "${k}" changed: ${actual[k]} vs ${expected[k]}`)
    }
  }
}

/** 提取形状测量与拓扑不变量快照。 */
export function captureInvariants(kernel: BrepEngineApi, shape: BrepHandle, meshOptions?: BrepTessellateOptions): ShapeInvariants {
  const bbox = kernel.getBoundingBox(shape, true)
  const L0 = Math.hypot(bbox.xmax - bbox.xmin, bbox.ymax - bbox.ymin, bbox.zmax - bbox.zmin) || 1
  const tess = meshOptions ?? { linearDeflection: L0 * 1e-4, angularDeflection: 0.05 }
  const mesh = kernel.meshShape(shape, tess)
  const ma = analyzeClosedMesh(mesh)

  const faces = kernel.getSubShapes(shape, 'face')
  const edges = kernel.getSubShapes(shape, 'edge')
  const surfaceTypeCounts = countBy(faces, (f) => kernel.surfaceType(f))
  const curveTypeCounts = countBy(edges, (e) => kernel.curveType(e))
  let edgeTotalLength = 0
  for (const e of edges) edgeTotalLength += kernel.curveLength(e)

  return {
    volume: kernel.getVolume(shape),
    area: kernel.getSurfaceArea(shape),
    centroid: kernel.getCenterOfMass(shape),
    inertiaEigenvalues: symmetricEigenvalues(ma.inertiaCentroid.map((v) => (ma.volume < 0 ? -v : v)) as unknown as Mat3),
    bboxMin: v3(bbox.xmin, bbox.ymin, bbox.zmin),
    bboxMax: v3(bbox.xmax, bbox.ymax, bbox.zmax),
    bboxDiagonal: L0,
    edgeTotalLength,
    nSolids: kernel.subShapeCount(shape, 'solid'),
    nShells: kernel.subShapeCount(shape, 'shell'),
    nFaces: faces.length,
    nEdges: edges.length,
    surfaceTypeCounts,
    curveTypeCounts,
    isValid: kernel.isValid(shape),
  }
}

function Lof(kernel: BrepEngineApi, shape: BrepHandle, opts?: MrOptions): number {
  if (opts?.characteristicSize) return opts.characteristicSize
  const b = kernel.getBoundingBox(shape, true)
  return Math.hypot(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin) || 1
}

function fail(group: string, message: string): never {
  throw new Error(`[metamorphic/${group}] ${message}`)
}

function checkVolArea(
  group: string,
  before: ShapeInvariants,
  after: ShapeInvariants,
  L: number,
  surfaceKind: SurfaceKind,
  scale: number,
): void {
  assertClose(after.volume, before.volume, tolFor('volume', L, surfaceKind) * scale, `${group}.volume`)
  assertClose(after.area, before.area, tolFor('area', L, surfaceKind) * scale, `${group}.area`)
}

// ── MR1：刚体不变性 ──────────────────────────────────────────────────────────

export interface RigidTransform {
  /** 绕 axisPoint（默认原点）沿 axisDirection 旋转 angleRad（弧度）。 */
  angleRad?: number
  axisDirection?: Vec3
  axisPoint?: Vec3
  /** 旋转之后施加的平移向量 T。 */
  translation?: Vec3
}

export function assertRigidBodyInvariance(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  transform: RigidTransform,
  opts?: MrOptions,
): void {
  const group = 'MR1-rigid-body'
  const before = captureInvariants(kernel, shape, opts?.meshOptions)
  const axisPoint = transform.axisPoint ?? v3(0, 0, 0)
  const angle = transform.angleRad ?? 0
  const T = transform.translation ?? v3(0, 0, 0)
  const created: BrepHandle[] = []
  try {
    let cur = shape
    if (angle !== 0) {
      const dir = transform.axisDirection ?? v3(0, 0, 1)
      cur = kernel.rotate(cur, { point: axisPoint, direction: dir }, angle)
      created.push(cur)
    }
    if (T.x !== 0 || T.y !== 0 || T.z !== 0) {
      cur = kernel.translate(cur, T.x, T.y, T.z)
      created.push(cur)
    }
    const after = captureInvariants(kernel, cur, opts?.meshOptions)
    const L = opts?.characteristicSize ?? before.bboxDiagonal
    const kind = opts?.surfaceKind ?? 'analytic'
    const s = opts?.toleranceScale ?? 1
    checkVolArea(group, before, after, L, kind, s)
    // 质心精确关系 c' = R(c − p0) + p0 + T
    const cLocal = vsub(before.centroid, axisPoint)
    const cRot = angle !== 0 ? rotateVectorAroundAxis(cLocal, transform.axisDirection ?? v3(0, 0, 1), angle) : cLocal
    const expectedC = vadd(vadd(axisPoint, cRot), T)
    assertVecClose(after.centroid, expectedC, tolFor('centroid', L, kind) * s, `${group}.centroid`)
    for (let i = 0; i < 3; i++) {
      const tol = Math.max(tolFor('inertia', L, 'mesh') * s, after.inertiaEigenvalues[i] * 2e-3)
      assertClose(after.inertiaEigenvalues[i], before.inertiaEigenvalues[i], tol, `${group}.inertiaEigen[${i}]`)
    }
    if (after.nFaces !== before.nFaces || after.nEdges !== before.nEdges) {
      fail(group, `nFaces/nEdges changed: ${before.nFaces}/${before.nEdges} -> ${after.nFaces}/${after.nEdges}`)
    }
    assertCountsEqual(after.surfaceTypeCounts, before.surfaceTypeCounts, `${group}.surfaceTypes`)
    assertCountsEqual(after.curveTypeCounts, before.curveTypeCounts, `${group}.curveTypes`)
    if (before.isValid && !after.isValid) fail(group, 'transformed shape failed kernel.isValid')
  } catch (err) {
    if (err instanceof Error && !err.message.startsWith(`[metamorphic/${group}]`) && !err.message.startsWith('[geometry-oracle]')) {
      throw new Error(`[metamorphic/${group}] ${err.message}`, { cause: err })
    }
    throw err
  } finally {
    for (const h of created) kernel.release(h)
  }
}

// ── MR2：等比缩放幂律 ────────────────────────────────────────────────────────

export function assertUniformScalePowerLaw(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  factor: number,
  center?: Vec3,
  opts?: MrOptions,
): void {
  const group = 'MR2-scale-power-law'
  if (!(factor > 0)) fail(group, `scale factor must be > 0, got ${factor}`)
  const origin = center ?? v3(0, 0, 0)
  const before = captureInvariants(kernel, shape, opts?.meshOptions)
  const scaled = kernel.scale(shape, origin, factor)
  try {
    const after = captureInvariants(kernel, scaled, opts?.meshOptions)
    const L = opts?.characteristicSize ?? before.bboxDiagonal
    const kind = opts?.surfaceKind ?? 'analytic'
    const s = opts?.toleranceScale ?? 1
    assertClose(after.volume, before.volume * Math.pow(factor, 3), tolFor('volume', L * factor, kind) * s, `${group}.volume (V∝s³)`)
    assertClose(after.area, before.area * factor * factor, tolFor('area', L * factor, kind) * s, `${group}.area (A∝s²)`)
    assertClose(
      after.edgeTotalLength,
      before.edgeTotalLength * factor,
      tolFor('length', L * factor, kind) * s * Math.max(4, before.nEdges),
      `${group}.edgeTotalLength (L∝s)`,
    )
    const expectedC = vadd(origin, vscale(vsub(before.centroid, origin), factor))
    assertVecClose(after.centroid, expectedC, tolFor('centroid', L * factor, kind) * s, `${group}.centroid`)
    if (after.nFaces !== before.nFaces) fail(group, `nFaces changed ${before.nFaces} -> ${after.nFaces}`)
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('[geometry-oracle]')) {
      throw new Error(`[metamorphic/${group}] ${err.message}`, { cause: err })
    }
    throw err
  } finally {
    kernel.release(scaled)
  }
}

// ── MR3：布尔幂等与交换 ──────────────────────────────────────────────────────

export function assertBooleanIdempotentCommutative(
  kernel: BrepEngineApi,
  a: BrepHandle,
  b: BrepHandle,
  opts?: MrOptions,
): void {
  const group = 'MR3-boolean-idem-comm'
  const kind = opts?.surfaceKind ?? 'analytic'
  const s = opts?.toleranceScale ?? 1
  const snapA = captureInvariants(kernel, a, opts?.meshOptions)
  const La = opts?.characteristicSize ?? snapA.bboxDiagonal
  const created: BrepHandle[] = []
  const track = (h: BrepHandle): BrepHandle => {
    created.push(h)
    return h
  }
  try {
    const uu = track(kernel.fuse(a, a))
    const uuVol = kernel.getVolume(uu)
    assertClose(uuVol, snapA.volume, tolFor('volume', La, kind) * 2 * s, `${group}.A∪A.volume`)
    if (kernel.subShapeCount(uu, 'solid') !== snapA.nSolids) {
      fail(group, `A∪A nSolids ${kernel.subShapeCount(uu, 'solid')} != A nSolids ${snapA.nSolids}`)
    }
    const cc = track(kernel.common(a, a))
    assertClose(kernel.getVolume(cc), snapA.volume, tolFor('volume', La, kind) * 2 * s, `${group}.A∩A.volume`)
    if (kernel.subShapeCount(cc, 'solid') !== snapA.nSolids) {
      fail(group, `A∩A nSolids ${kernel.subShapeCount(cc, 'solid')} != A nSolids ${snapA.nSolids}`)
    }

    const ab = track(kernel.fuse(a, b))
    const ba = track(kernel.fuse(b, a))
    const vAB = kernel.getVolume(ab)
    const vBA = kernel.getVolume(ba)
    const Lab = Lof(kernel, ab, opts)
    const Lba = Lof(kernel, ba, opts)
    assertClose(vAB, vBA, (tolFor('volume', Lab, kind) + tolFor('volume', Lba, kind)) * 2 * s, `${group}.commute A∪B vs B∪A`)
    if (kernel.subShapeCount(ab, 'solid') !== kernel.subShapeCount(ba, 'solid')) {
      fail(group, `A∪B nSolids != B∪A nSolids (${kernel.subShapeCount(ab, 'solid')} vs ${kernel.subShapeCount(ba, 'solid')})`)
    }

    const iab = track(kernel.common(a, b))
    const iba = track(kernel.common(b, a))
    const viab = kernel.getVolume(iab)
    const viba = kernel.getVolume(iba)
    assertClose(
      viab,
      viba,
      (tolFor('volume', Lof(kernel, iab, opts), kind) + tolFor('volume', Lof(kernel, iba, opts), kind)) * 2 * s,
      `${group}.commute A∩B vs B∩A`,
    )
  } finally {
    for (const h of created) kernel.release(h)
  }
}

// ── MR4：包含-排斥原理 ───────────────────────────────────────────────────────

export function assertInclusionExclusion(
  kernel: BrepEngineApi,
  a: BrepHandle,
  b: BrepHandle,
  opts?: MrOptions,
): void {
  const group = 'MR4-inclusion-exclusion'
  const kind = opts?.surfaceKind ?? 'analytic'
  const s = opts?.toleranceScale ?? 1
  const created: BrepHandle[] = []
  const track = (h: BrepHandle): BrepHandle => {
    created.push(h)
    return h
  }
  try {
    const un = track(kernel.fuse(a, b))
    const cm = track(kernel.common(a, b))
    const vu = kernel.getVolume(un)
    const vc = kernel.getVolume(cm)
    const va = kernel.getVolume(a)
    const vb = kernel.getVolume(b)
    const tol =
      (tolFor('volume', Lof(kernel, un, opts), kind) +
        tolFor('volume', Lof(kernel, cm, opts), kind) +
        tolFor('volume', Lof(kernel, a, opts), kind) +
        tolFor('volume', Lof(kernel, b, opts), kind)) * 2 * s
    assertClose(vu + vc, va + vb, tol, `${group}. V(A∪B)+V(A∩B)=V(A)+V(B)`)
  } finally {
    for (const h of created) kernel.release(h)
  }
}

// ── MR5：De Morgan 与补集差 ──────────────────────────────────────────────────

export function assertDeMorganAndComplementCut(
  kernel: BrepEngineApi,
  a: BrepHandle,
  b: BrepHandle,
  c: BrepHandle,
  opts?: MrOptions,
): void {
  const group = 'MR5-de-morgan-cut'
  const kind = opts?.surfaceKind ?? 'analytic'
  const s = opts?.toleranceScale ?? 1
  const created: BrepHandle[] = []
  const track = (h: BrepHandle): BrepHandle => {
    created.push(h)
    return h
  }
  const tolSum = (handles: BrepHandle[]) =>
    handles.reduce((acc, h) => acc + tolFor('volume', Lof(kernel, h, opts), kind), 0) * 2 * s
  try {
    // A \ (B ∪ C) ≡ (A \ B) \ C
    const buc = track(kernel.fuse(b, c))
    const lhs1 = track(kernel.cut(a, buc))
    const amb = track(kernel.cut(a, b))
    const rhs1 = track(kernel.cut(amb, c))
    assertClose(kernel.getVolume(lhs1), kernel.getVolume(rhs1), tolSum([lhs1, rhs1]), `${group}. A\\(B∪C) = (A\\B)\\C`)

    // A \ B ≡ A \ (A ∩ B)
    const abc = track(kernel.common(a, b))
    const rhs2 = track(kernel.cut(a, abc))
    assertClose(kernel.getVolume(amb), kernel.getVolume(rhs2), tolSum([amb, rhs2]), `${group}. A\\B = A\\(A∩B)`)
  } finally {
    for (const h of created) kernel.release(h)
  }
}

// ── MR6：极限连续性（fillet/chamfer/draft 参数 → 0 单调逼近原形体）────────────

export interface LimitContinuityOptions extends MrOptions {
  /** 严格递减的特征参数序列（如 fillet 半径 [0.4, 0.2, 0.08]）。 */
  epsilons: number[]
  /** 体积偏差随参数收敛的阶数，圆角/倒角缺省为 2（截面积去除量 ∝ r²）。 */
  order?: number
}

export function assertLimitContinuity(
  kernel: BrepEngineApi,
  baseShape: BrepHandle,
  makeVariant: (epsilon: number) => BrepHandle,
  options: LimitContinuityOptions,
): void {
  const group = 'MR6-limit-continuity'
  const { epsilons, order = 2 } = options
  if (epsilons.length < 2) fail(group, 'need at least 2 epsilon values')
  for (let i = 1; i < epsilons.length; i++) {
    if (!(epsilons[i] < epsilons[i - 1] && epsilons[i] > 0)) {
      fail(group, `epsilons must be positive and strictly decreasing: got ${epsilons.join(', ')}`)
    }
  }
  const L = options.characteristicSize ?? Lof(kernel, baseShape, options)
  const kind = options.surfaceKind ?? 'nurbs'
  const tolAbs = tolFor('volume', L, kind) * (options.toleranceScale ?? 1) * 10
  const baseVol = kernel.getVolume(baseShape)
  const prev = { d: Number.POSITIVE_INFINITY, eps: Number.NaN }
  // 注意：makeVariant 返回的句柄归调用方所有，此处只测量不 release（防双重释放）。
  for (const eps of epsilons) {
    const v = makeVariant(eps)
    if (!kernel.isValid(v)) fail(group, `variant at epsilon=${eps} failed kernel.isValid`)
    const vol = kernel.getVolume(v)
    const d = Math.abs(vol - baseVol)
    if (d > tolAbs) {
      // d(ε) 应按 ε^order 收缩；给 8 倍安全因子容许 NURBS 拟合的非纯幂次分量
      const bound = 8 * prev.d * Math.pow(eps / prev.eps, order) + tolAbs
      if (!(d <= bound || d < prev.d * 0.5)) {
        fail(group, `volume deviation did not converge as ε^${order}: d(prev ε=${prev.eps})=${prev.d.toExponential(4)}, ` +
          `d(ε=${eps})=${d.toExponential(4)} > bound ${bound.toExponential(4)}`)
      }
    }
    prev.d = d
    prev.eps = eps
  }
}

// ── MR7a：镜像对合与镜像不变量 ───────────────────────────────────────────────

export function assertMirrorInvolution(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  plane: { point: Vec3; normal: Vec3 },
  opts?: MrOptions,
): void {
  const group = 'MR7-mirror-involution'
  const before = captureInvariants(kernel, shape, opts?.meshOptions)
  const n = vunit(plane.normal)
  const m1 = kernel.mirror(shape, plane.point, n)
  let m2: BrepHandle | undefined
  try {
    m2 = kernel.mirror(m1, plane.point, n)
    const s1 = captureInvariants(kernel, m1, opts?.meshOptions)
    const s2 = captureInvariants(kernel, m2, opts?.meshOptions)
    const L = opts?.characteristicSize ?? before.bboxDiagonal
    const kind = opts?.surfaceKind ?? 'analytic'
    const scale = opts?.toleranceScale ?? 1
    checkVolArea(group, before, s1, L, kind, scale)
    // 一次镜像后质心位置：c1 = c − 2·((c−p)·n)n
    const signedDist = vdot(vsub(before.centroid, plane.point), n)
    const expectedC1 = vsub(before.centroid, vscale(n, 2 * signedDist))
    assertVecClose(s1.centroid, expectedC1, tolFor('centroid', L, kind) * scale, `${group}.mirrorOnce.centroid`)
    // 两次镜像还原原形体
    checkVolArea(`${group}.twice`, before, s2, L, kind, scale)
    assertVecClose(s2.centroid, before.centroid, tolFor('centroid', L, kind) * scale, `${group}.twice.centroid`)
    assertVecClose(s2.bboxMin, before.bboxMin, tolFor('length', L, kind) * scale, `${group}.twice.bboxMin`)
    assertVecClose(s2.bboxMax, before.bboxMax, tolFor('length', L, kind) * scale, `${group}.twice.bboxMax`)
  } finally {
    kernel.release(m1)
    if (m2 !== undefined) kernel.release(m2)
  }
}

// ── MR7b：对称与周期旋转不变性 ───────────────────────────────────────────────

export function assertRotationPeriodicity(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  axis: { point: Vec3; direction: Vec3 },
  periodAngleRad: number,
  steps = 1,
  opts?: MrOptions,
): void {
  const group = 'MR7-periodic-rotation'
  const angle = periodAngleRad * steps
  const before = captureInvariants(kernel, shape, opts?.meshOptions)
  const rotated = kernel.rotate(shape, axis, angle)
  try {
    const after = captureInvariants(kernel, rotated, opts?.meshOptions)
    const L = opts?.characteristicSize ?? before.bboxDiagonal
    const kind = opts?.surfaceKind ?? 'analytic'
    const s = opts?.toleranceScale ?? 1
    checkVolArea(group, before, after, L, kind, s)
    const cRel = rotateVectorAroundAxis(vsub(before.centroid, axis.point), axis.direction, angle)
    assertVecClose(after.centroid, vadd(axis.point, cRel), tolFor('centroid', L, kind) * s, `${group}.centroid`)
    // 整圈周期（k·2π）下形状与自身重合，包围盒也必须一致
    const fullTurns = angle / (2 * Math.PI)
    if (Math.abs(fullTurns - Math.round(fullTurns)) < 1e-9) {
      assertVecClose(after.bboxMin, before.bboxMin, tolFor('length', L, kind) * 5 * s, `${group}.fullTurn.bboxMin`)
      assertVecClose(after.bboxMax, before.bboxMax, tolFor('length', L, kind) * 5 * s, `${group}.fullTurn.bboxMax`)
    }
  } finally {
    kernel.release(rotated)
  }
}
