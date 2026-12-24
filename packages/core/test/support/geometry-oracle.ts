/**
 * geometry-oracle — 独立几何解析真值与网格恒等式工具箱（方案 §4.2.1，纯测试侧）。
 *
 * 纪律：
 * - 本模块只做纯数学计算，**绝不调用被测 `kernel.getVolume` / `getSurfaceArea`** 来充当 oracle。
 * - 散度定理体积只在「闭合且一致定向的三角壳」上计算；开壳、非流形边、同向重复半边、
 *   退化三角形一律抛 `E_OPEN_SHELL_VOLUME`（不输出伪体积）。
 * - 四面体惯性矩在局部参考点 `pRef` 下积分再经平行轴定理移到质心，避免大坐标（非原点基准）
 *   灾难性抵消。
 */

import type { BrepVec3 } from '../../src/brep/engine/types'

export type Vec3 = BrepVec3
/** 对称 3×3 矩阵，行主序 9 个元素 `[m00, m01, m02, m10, m11, m12, m20, m21, m22]`。 */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number]

export interface AnalyticSolidTruth {
  volume: number
  /** 精确表面积；无初等闭式（如椭球）时为 undefined，断言自动跳过面积。 */
  area?: number
  centroid: Vec3
  /** 绕质心、单位密度（ρ = 1）的 3×3 惯性张量（世界轴对齐坐标系下）。 */
  inertiaCentroid: Mat3
}

export interface MeshLike {
  positions: ArrayLike<number>
  indices: ArrayLike<number>
}

export type TolKind = 'length' | 'centroid' | 'area' | 'volume' | 'inertia' | 'angle'
export type SurfaceKind = 'analytic' | 'nurbs' | 'mesh'

// ── 向量与矩阵基础运算 ───────────────────────────────────────────────────────

export const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z })
export const vadd = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
export const vsub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
export const vscale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s })
export const vdot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z
export const vcross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
})
export const vnorm = (a: Vec3): number => Math.sqrt(vdot(a, a))
export const vdist = (a: Vec3, b: Vec3): number => vnorm(vsub(a, b))

export function vunit(a: Vec3): Vec3 {
  const n = vnorm(a)
  if (n === 0) throw new Error('vunit: zero-length vector')
  return vscale(a, 1 / n)
}

/** Rodrigues 旋转公式：向量 v 绕轴（point 不必在轴上，返回绕 point 旋转后的位置向量差或点位置由调用方决定）。 */
export function rotateVectorAroundAxis(v: Vec3, axisDir: Vec3, angleRad: number): Vec3 {
  const k = vunit(axisDir)
  const c = Math.cos(angleRad)
  const s = Math.sin(angleRad)
  return vadd(vadd(vscale(v, c), vscale(vcross(k, v), s)), vscale(k, vdot(k, v) * (1 - c)))
}

/** 对称 3×3 矩阵特征值（解析 Smith 算法），升序排列。 */
export function symmetricEigenvalues(m: Mat3): [number, number, number] {
  const [a00, a01, a02, , a11, a12, , , a22] = m
  const offSq = a01 * a01 + a02 * a02 + a12 * a12
  if (offSq === 0) return [a00, a11, a22].sort((a, b) => a - b) as [number, number, number]
  const q = (a00 + a11 + a22) / 3
  const d00 = a00 - q
  const d11 = a11 - q
  const d22 = a22 - q
  const p2 = d00 * d00 + d11 * d11 + d22 * d22 + 2 * offSq
  const p = Math.sqrt(p2 / 6)
  // B = (A - qI) / p 的行列式
  const b00 = d00 / p
  const b11 = d11 / p
  const b22 = d22 / p
  const b01 = a01 / p
  const b02 = a02 / p
  const b12 = a12 / p
  const detB = b00 * b11 * b22 + 2 * b01 * b02 * b12 - b02 * b02 * b11 - b01 * b01 * b22 - b00 * b12 * b12
  const r = Math.max(-1, Math.min(1, detB / 2))
  const phi = Math.acos(r) / 3
  const e1 = q + 2 * p * Math.cos(phi)
  const e3 = q + 2 * p * Math.cos(phi + (2 * Math.PI) / 3)
  const e2 = 3 * q - e1 - e3
  return [e1, e2, e3].sort((a, b) => a - b) as [number, number, number]
}

function subMat3(a: Mat3, b: Mat3): Mat3 {
  return a.map((v, i) => v - b[i]) as unknown as Mat3
}

// ── 尺度感知容差 ─────────────────────────────────────────────────────────────

/**
 * 尺度感知绝对容差 `tolFor(kind, characteristicSize, surfaceKind)`。
 *
 * 基准相对容差（按曲面表示分档）：
 * - `analytic`：1e-6（解析曲面 OCCT 精确计算 + 浮点累加余量；1e-7 在 10^4 平移后偏紧）
 * - `nurbs`：  1e-4（NURBS 拟合 / 布尔交线逼近 / 圆角过渡面）
 * - `mesh`：   5e-3（三角网格离散弦高偏差 + Float32 顶点舍入）
 */
export function tolFor(kind: TolKind, characteristicSize: number, surfaceKind: SurfaceKind = 'analytic'): number {
  const L = Math.abs(characteristicSize)
  const rel = surfaceKind === 'analytic' ? 1e-6 : surfaceKind === 'nurbs' ? 1e-4 : 5e-3
  switch (kind) {
    case 'angle':
      return Math.max(1e-9, rel * (surfaceKind === 'mesh' ? 0.2 : 1))
    case 'length':
    case 'centroid':
      return Math.max(1e-9, rel * L)
    case 'area':
      return Math.max(1e-12, rel * L * L)
    case 'volume':
      return Math.max(1e-12, rel * L * L * L)
    case 'inertia':
      return Math.max(1e-12, rel * Math.pow(L, 5))
  }
}

export function assertClose(actual: number, expected: number, tol: number, label: string): void {
  const diff = Math.abs(actual - expected)
  if (!(Number.isFinite(actual) && Number.isFinite(expected)) || diff > tol) {
    throw new Error(
      `[geometry-oracle] ${label}: expected ${expected} (tol=${tol.toExponential(3)}), got ${actual} (diff=${diff.toExponential(3)})`,
    )
  }
}

export function assertVecClose(actual: Vec3, expected: Vec3, tol: number, label: string): void {
  assertClose(actual.x, expected.x, tol, `${label}.x`)
  assertClose(actual.y, expected.y, tol, `${label}.y`)
  assertClose(actual.z, expected.z, tol, `${label}.z`)
}

// ── 非原点测量基准 ───────────────────────────────────────────────────────────

export const NON_ORIGIN_SHIFT: Vec3 = v3(1e4, -2e4, 3e4)
/** 默认双坐标基准：原点附近 + 远离原点平移 `+[1e4, -2e4, 3e4]` mm。 */
export const DUAL_BASES: readonly Vec3[] = Object.freeze([v3(0, 0, 0), NON_ORIGIN_SHIFT])

// ── 解析闭式真值公式 ─────────────────────────────────────────────────────────

/** 长方体（center 为中心点；默认原点）。绕中心单位密度惯性：m/12·(b²+c²)。 */
export function boxTruth(dx: number, dy: number, dz: number, center: Vec3 = v3(0, 0, 0)): AnalyticSolidTruth & { area: number } {
  const m = dx * dy * dz
  const x2 = dx * dx
  const y2 = dy * dy
  const z2 = dz * dz
  return {
    volume: m,
    area: 2 * (dx * dy + dy * dz + dz * dx),
    centroid: center,
    inertiaCentroid: [
      (m / 12) * (y2 + z2), 0, 0,
      0, (m / 12) * (x2 + z2), 0,
      0, 0, (m / 12) * (x2 + y2),
    ],
  }
}

/** 圆柱（base 为底面圆心；沿 +Z 从 base 延伸到 base.z + height）。 */
export function cylinderTruth(radius: number, height: number, base: Vec3 = v3(0, 0, 0)): AnalyticSolidTruth & { area: number } {
  const r2 = radius * radius
  const m = Math.PI * r2 * height
  const ixx = (m / 12) * (3 * r2 + height * height)
  const izz = 0.5 * m * r2
  return {
    volume: m,
    area: 2 * Math.PI * radius * (radius + height),
    centroid: vadd(base, v3(0, 0, height / 2)),
    inertiaCentroid: [ixx, 0, 0, 0, ixx, 0, 0, 0, izz],
  }
}

/**
 * 圆台 / 圆锥（r2=0 即圆锥）：底半径 r1 在 base（z=base.z），顶半径 r2 在 base.z+height。
 * 形心距底 z_c = h·(r1² + 2r1r2 + 3r2²) / (4·(r1² + r1r2 + r2²))。
 * 惯性积分用 8 点 Gauss-Legendre 在无量纲高度 u∈[0,1] 上精确积分（被积多项式次数 ≤ 6，
 * 8 点 GL 对次数 ≤ 15 精确，无舍入近似）。
 */
export function coneTruth(r1: number, r2: number, height: number, base: Vec3 = v3(0, 0, 0)): AnalyticSolidTruth & { area: number } {
  const h = height
  const denom = r1 * r1 + r1 * r2 + r2 * r2
  const m = (Math.PI * h / 3) * denom
  const zRel = (h * (r1 * r1 + 2 * r1 * r2 + 3 * r2 * r2)) / (4 * denom)
  const area = Math.PI * (r1 + r2) * Math.hypot(r1 - r2, h) + Math.PI * (r1 * r1 + r2 * r2)
  // 8-point Gauss-Legendre nodes & weights on [0, 1]
  const nodes = [
    0.01985507175123188, 0.1016667612931866, 0.2372337950418355, 0.4082826787521751,
    0.5917173212478249, 0.7627662049581645, 0.8983332387068133, 0.9801449282487681,
  ]
  const weights = [
    0.05061426814518813, 0.1111905172266872, 0.1568533229389436, 0.181341891689181,
    0.181341891689181, 0.1568533229389436, 0.1111905172266872, 0.05061426814518813,
  ]
  // 积分 ∫₀¹ r(u)^4 du 与 ∫₀¹ z² r(u)² du（z 相对 base.z）
  let intR4 = 0
  let intZ2R2 = 0
  for (let i = 0; i < 8; i++) {
    const u = nodes[i]
    const r = r1 + (r2 - r1) * u
    intR4 += weights[i] * r * r * r * r
    intZ2R2 += weights[i] * (h * u) * (h * u) * r * r
  }
  // 对底面/顶面圆盘关于 z=0 的平行轴修正：盘心 z = h·u，I_zz = m r²/2；I_xx(过底面参考点 z=0)
  // 直接用绕质心的连续公式：Izz_c = ∫ (π r⁴/2) dz − m·0（z 轴过质心，Izz 平移不变）
  const izz = (Math.PI / 2) * h * intR4
  // Ixx 关于过底面圆心的水平轴：∫ [ (π r⁴/4) dz + z² π r² dz ]，再移到质心 − m·z_c²
  const ixxAboutBase = (Math.PI / 4) * h * intR4 + Math.PI * h * intZ2R2
  const ixx = ixxAboutBase - m * zRel * zRel
  return {
    volume: m,
    area,
    centroid: vadd(base, v3(0, 0, zRel)),
    inertiaCentroid: [ixx, 0, 0, 0, ixx, 0, 0, 0, izz],
  }
}

/** 球（center 为球心）。 */
export function sphereTruth(radius: number, center: Vec3 = v3(0, 0, 0)): AnalyticSolidTruth & { area: number } {
  const r2 = radius * radius
  const m = (4 / 3) * Math.PI * r2 * radius
  const i = 0.4 * m * r2
  return {
    volume: m,
    area: 4 * Math.PI * r2,
    centroid: center,
    inertiaCentroid: [i, 0, 0, 0, i, 0, 0, 0, i],
  }
}

/** 椭球（半轴 a, b, c）：体积 4/3πabc，主惯性 m/5·(b²+c², a²+c², a²+b²)；面积无初等闭式 → undefined。 */
export function ellipsoidTruth(a: number, b: number, c: number, center: Vec3 = v3(0, 0, 0)): AnalyticSolidTruth {
  const m = (4 / 3) * Math.PI * a * b * c
  const m5 = m / 5
  return {
    volume: m,
    area: undefined,
    centroid: center,
    inertiaCentroid: [
      m5 * (b * b + c * c), 0, 0,
      0, m5 * (a * a + c * c), 0,
      0, 0, m5 * (a * a + b * b),
    ],
  }
}

/** 圆环（R 主半径，r 管半径；环面在 z = center.z 平面，轴沿 +Z）。 */
export function torusTruth(R: number, r: number, center: Vec3 = v3(0, 0, 0)): AnalyticSolidTruth & { area: number } {
  const m = 2 * Math.PI * Math.PI * R * r * r
  const ixx = m * (0.5 * R * R + (5 / 8) * r * r)
  const izz = m * (R * R + 0.75 * r * r)
  return {
    volume: m,
    area: 4 * Math.PI * Math.PI * R * r,
    centroid: center,
    inertiaCentroid: [ixx, 0, 0, 0, ixx, 0, 0, 0, izz],
  }
}

/** 球缺体积：π h² (r − h/3)。 */
export function sphericalCapVolume(sphereRadius: number, capHeight: number): number {
  return Math.PI * capHeight * capHeight * (sphereRadius - capHeight / 3)
}

/** 方棱台体积：h/3·(a1² + a1·a2 + a2²)。 */
export function squareFrustumVolume(a1: number, a2: number, height: number): number {
  return (height / 3) * (a1 * a1 + a1 * a2 + a2 * a2)
}

/** Pappus 回转体积：母面面积 × 形心轨迹周长（全周 2π，部分回转角 angleRad）。 */
export function pappusVolume(profileArea: number, centroidAxisDistance: number, angleRad = 2 * Math.PI): number {
  return profileArea * centroidAxisDistance * angleRad
}

/** Pappus 回转侧面积：母线长度 × 母线形心轨迹周长。 */
export function pappusSurfaceArea(generatrixLength: number, generatrixCentroidAxisDistance: number, angleRad = 2 * Math.PI): number {
  return generatrixLength * generatrixCentroidAxisDistance * angleRad
}

/**
 * 部分角回转空心圆柱环解析真值（P2-1 扩展 oracle）。
 *
 * 几何：XY 平面矩形 x∈[axisX+innerR, axisX+outerR]、y∈[0, height]，
 * 绕过 (axisX, 0, 0) 且平行 +Y 的轴旋转 θ∈(0, 2π]（OCCT `revolveVec` 方向约定：
 * φ 从 +X 转向 -Z，即 x = axisX + r·cosφ、z = -r·sinφ）。
 *
 * 由柱坐标积分（r∈[r,R]、φ∈[0,θ]、y∈[0,h]）：
 * - V = (θ/2)(R²-r²)h
 * - A = θ(R+r)h + θ(R²-r²) + [θ<2π]·2(R-r)h（后两项分别是内外柱面 + 环形端面 + 径向切面）
 * - c = (axisX + K·sinθ/θ, h/2, -K·(1-cosθ)/θ)，K = 2(R³-r³)/(3(R²-r²))
 */
export function partialAnnularRevolveTruth(
  innerR: number,
  outerR: number,
  height: number,
  axisX: number,
  angleRad: number,
): AnalyticSolidTruth & { area: number } {
  const r = innerR
  const R = outerR
  const h = height
  const th = angleRad
  const r2 = R * R - r * r
  const K = (2 * (R * R * R - r * r * r)) / (3 * r2)
  const full = Math.abs(th - 2 * Math.PI) < 1e-12
  return {
    volume: (th / 2) * r2 * h,
    area: th * (R + r) * h + th * r2 + (full ? 0 : 2 * (R - r) * h),
    centroid: v3(axisX + (K * Math.sin(th)) / th, h / 2, -(K * (1 - Math.cos(th))) / th),
    inertiaCentroid: [0, 0, 0, 0, 0, 0, 0, 0, 0],
  }
}

/** 断言解析体积、面积（若提供）、质心与惯性主矩（特征值，旋转不变）。 */
export function assertAnalyticSolid(
  actual: { volume: number; area: number; centroid: Vec3 },
  truth: AnalyticSolidTruth,
  options: { characteristicSize: number; surfaceKind?: SurfaceKind; checkInertiaEigenvalues?: [number, number, number]; label?: string },
): void {
  const { characteristicSize: L, surfaceKind = 'analytic', label = 'solid' } = options
  assertClose(actual.volume, truth.volume, tolFor('volume', L, surfaceKind), `${label}.volume`)
  if (truth.area !== undefined) {
    assertClose(actual.area, truth.area, tolFor('area', L, surfaceKind), `${label}.area`)
  }
  assertVecClose(actual.centroid, truth.centroid, tolFor('centroid', L, surfaceKind), `${label}.centroid`)
  if (options.checkInertiaEigenvalues) {
    const expectedEig = symmetricEigenvalues(truth.inertiaCentroid)
    for (let i = 0; i < 3; i++) {
      assertClose(
        options.checkInertiaEigenvalues[i],
        expectedEig[i],
        tolFor('inertia', L, 'mesh') + Math.max(1e-12, expectedEig[i] * 5e-3),
        `${label}.inertiaEigen[${i}]`,
      )
    }
  }
}

// ── 闭壳拓扑检查与散度定理独立积分 ──────────────────────────────────────────

export interface ClosedMeshAnalysis {
  isClosedOriented: boolean
  boundaryEdges: number
  nonManifoldEdges: number
  inconsistentWindings: number
  degenerateTriangles: number
  vertexCount: number
  edgeCount: number
  triangleCount: number
  eulerCharacteristic: number
  /** (2 − χ)/2，仅对连通闭定向曲面有流形 genus 含义。 */
  genus: number
  /** 有向体积（相对局部参考点计算，平移不变）。 */
  volume: number
  centroid: Vec3
  inertiaCentroid: Mat3
  inertiaEigenvalues: [number, number, number]
}

export interface MeshAnalysisOptions {
  /** 顶点焊接容差（mm）。缺省按坐标尺度自适应（含 Float32 ulp 余量），避免 3e4 处焊不上。 */
  weldTol?: number
  /** 允许非零体积为负（法向整体反相）的壳；默认要求有向体积 > 0。 */
  allowNegativeVolume?: boolean
}

/**
 * 焊接三角网格顶点并做流形性/定向一致性检查 + 扇形四面体散度定理体积、形心、惯性张量。
 * 返回完整分析报告；若壳不闭合或不一致定向，`volume` 等仍计算但不代表物理体积——
 * 需要强保证请用 `divergenceTheoremVolume`（不闭合即抛错）。
 */
export function analyzeClosedMesh(mesh: MeshLike, options: MeshAnalysisOptions = {}): ClosedMeshAnalysis {
  const pos = mesh.positions
  const idx = mesh.indices
  const triCountRaw = Math.floor(idx.length / 3)
  if (triCountRaw === 0) throw new Error('[geometry-oracle] mesh has 0 triangles')
  const triCount = triCountRaw

  // 参考点取顶点均值（降低大坐标抵消）
  let refX = 0
  let refY = 0
  let refZ = 0
  const nRaw = Math.floor(pos.length / 3)
  for (let i = 0; i < nRaw; i++) {
    refX += pos[i * 3]
    refY += pos[i * 3 + 1]
    refZ += pos[i * 3 + 2]
  }
  refX /= nRaw
  refY /= nRaw
  refZ /= nRaw

  let maxAbsLocal = 1
  for (let i = 0; i < nRaw; i++) {
    maxAbsLocal = Math.max(
      maxAbsLocal,
      Math.abs(pos[i * 3] - refX),
      Math.abs(pos[i * 3 + 1] - refY),
      Math.abs(pos[i * 3 + 2] - refZ),
    )
  }
  // Float32 在 maxAbsCoord 处的 ulp ≈ maxAbsCoord * 1.2e-7；焊接容差覆盖约 2 ulp 的跨面舍入差，
  // 同时远小于几何特征尺寸（在 3e4 处 ≈ 0.006 mm）。
  let maxAbsCoord = maxAbsLocal
  for (let i = 0; i < nRaw; i++) {
    maxAbsCoord = Math.max(maxAbsCoord, Math.abs(pos[i * 3]), Math.abs(pos[i * 3 + 1]), Math.abs(pos[i * 3 + 2]))
  }
  const weldTol = options.weldTol ?? Math.max(maxAbsLocal * 1e-7, maxAbsCoord * 2e-7, 1e-7)

  // 顶点焊接（局部坐标相对 pRef 量化）
  const buckets = new Map<string, number>()
  const canonPos: number[] = [] // 局部坐标（相对 ref）× count
  const canonCount: number[] = []
  const rawToCanon = new Int32Array(nRaw)
  for (let i = 0; i < nRaw; i++) {
    const lx = pos[i * 3] - refX
    const ly = pos[i * 3 + 1] - refY
    const lz = pos[i * 3 + 2] - refZ
    const key = `${Math.round(lx / weldTol)},${Math.round(ly / weldTol)},${Math.round(lz / weldTol)}`
    let cid = buckets.get(key)
    if (cid === undefined) {
      cid = canonCount.length
      buckets.set(key, cid)
      canonPos.push(lx, ly, lz)
      canonCount.push(1)
    } else {
      const c = canonCount[cid]
      canonPos[cid * 3] = (canonPos[cid * 3] * c + lx) / (c + 1)
      canonPos[cid * 3 + 1] = (canonPos[cid * 3 + 1] * c + ly) / (c + 1)
      canonPos[cid * 3 + 2] = (canonPos[cid * 3 + 2] * c + lz) / (c + 1)
      canonCount[cid] = c + 1
    }
    rawToCanon[i] = cid
  }

  const halfEdges = new Map<number, number>()
  const undirected = new Map<number, { forward: number; backward: number; total: number }>()
  let degenerateTriangles = 0
  const usedVerts = new Set<number>()

  const pairKey = (u: number, v: number) => u * canonCount.length + v

  for (let t = 0; t < triCount; t++) {
    const a = rawToCanon[idx[t * 3]]
    const b = rawToCanon[idx[t * 3 + 1]]
    const c = rawToCanon[idx[t * 3 + 2]]
    // 只排除「拓扑退化」三角形（两顶点焊成同一点）；近共线细长三角形**必须保留半边计入**，
    // 否则丢弃 sliver 面会在闭合壳上人为撕出洞（制造假 boundary edges）。
    if (a === b || b === c || a === c) {
      degenerateTriangles++
      continue
    }
    usedVerts.add(a)
    usedVerts.add(b)
    usedVerts.add(c)

    const edges: [number, number][] = [[a, b], [b, c], [c, a]]
    for (const [u, v] of edges) {
      const hk = pairKey(u, v)
      halfEdges.set(hk, (halfEdges.get(hk) ?? 0) + 1)
      const lo = Math.min(u, v)
      const hi = Math.max(u, v)
      const uk = pairKey(lo, hi)
      const rec = undirected.get(uk) ?? { forward: 0, backward: 0, total: 0 }
      rec.total++
      if (u === lo) rec.forward++
      else rec.backward++
      undirected.set(uk, rec)
    }
  }

  let boundaryEdges = 0
  let nonManifoldEdges = 0
  let inconsistentWindings = 0
  for (const rec of undirected.values()) {
    if (rec.total === 1) boundaryEdges++
    else if (rec.total !== 2) nonManifoldEdges++
    else if (rec.forward !== 1 || rec.backward !== 1) inconsistentWindings++
  }
  // 重复的同向半边（rec.total > 2 已归 nonManifoldEdges）已覆盖；另校验 halfEdges 计数对称由上面保证。
  const isClosedOriented = boundaryEdges === 0 && nonManifoldEdges === 0 && inconsistentWindings === 0 && degenerateTriangles === 0

  // 扇形四面体 (0, p_a, p_b, p_c) 积分（局部坐标）
  let vol6 = 0
  let mx = 0
  let my = 0
  let mz = 0
  // ∫ x x^T dV = (V/20)(Σ r_a r_a^T + S S^T)，r_0 = 0，S = p_a + p_b + p_c
  let m00 = 0, m01 = 0, m02 = 0, m11 = 0, m12 = 0, m22 = 0
  for (let t = 0; t < triCount; t++) {
    const a = rawToCanon[idx[t * 3]]
    const b = rawToCanon[idx[t * 3 + 1]]
    const c = rawToCanon[idx[t * 3 + 2]]
    if (a === b || b === c || a === c) continue
    const ax = canonPos[a * 3], ay = canonPos[a * 3 + 1], az = canonPos[a * 3 + 2]
    const bx = canonPos[b * 3], by = canonPos[b * 3 + 1], bz = canonPos[b * 3 + 2]
    const cx = canonPos[c * 3], cy = canonPos[c * 3 + 1], cz = canonPos[c * 3 + 2]
    const crossBxCx = by * cz - bz * cy
    const crossByCz = bz * cx - bx * cz
    const crossBzCx = bx * cy - by * cx
    const det = ax * crossBxCx + ay * crossByCz + az * crossBzCx
    const v = det / 6
    vol6 += det
    mx += (v / 4) * (ax + bx + cx)
    my += (v / 4) * (ay + by + cy)
    mz += (v / 4) * (az + bz + cz)
    const sxx = ax * ax + bx * bx + cx * cx
    const syy = ay * ay + by * by + cy * cy
    const szz = az * az + bz * bz + cz * cz
    const sxy = ax * ay + bx * by + cx * cy
    const sxz = ax * az + bx * bz + cx * cz
    const syz = ay * az + by * bz + cy * cz
    const sx = ax + bx + cx
    const sy = ay + by + cy
    const sz = az + bz + cz
    const f = v / 20
    m00 += f * (sxx + sx * sx)
    m11 += f * (syy + sy * sy)
    m22 += f * (szz + sz * sz)
    m01 += f * (sxy + sx * sy)
    m02 += f * (sxz + sx * sz)
    m12 += f * (syz + sy * sz)
  }
  const volume = vol6 / 6
  const centroidLocal: Vec3 = volume !== 0 ? v3(mx / volume, my / volume, mz / volume) : v3(0, 0, 0)
  // 绕局部参考点 ref 的惯性张量：I_origin = tr(M)·I − M
  const mOrigin: Mat3 = [
    m11 + m22, -m01, -m02,
    -m01, m00 + m22, -m12,
    -m02, -m12, m00 + m11,
  ]
  // 平行轴从局部参考点移到质心：I_c = I_o − V·(|c|²I − cc^T)
  const cx = centroidLocal.x, cy = centroidLocal.y, cz = centroidLocal.z
  const c2 = cx * cx + cy * cy + cz * cz
  const parallel: Mat3 = [
    volume * (c2 - cx * cx), -volume * cx * cy, -volume * cx * cz,
    -volume * cx * cy, volume * (c2 - cy * cy), -volume * cy * cz,
    -volume * cx * cz, -volume * cy * cz, volume * (c2 - cz * cz),
  ]
  const inertiaCentroid = subMat3(mOrigin, parallel)
  const centroidWorld = vadd(v3(refX, refY, refZ), centroidLocal)
  const eulerCharacteristic = usedVerts.size - undirected.size + (triCount - degenerateTriangles)
  const inertiaEigenvalues = symmetricEigenvalues(inertiaCentroid)

  return {
    isClosedOriented,
    boundaryEdges,
    nonManifoldEdges,
    inconsistentWindings,
    degenerateTriangles,
    vertexCount: usedVerts.size,
    edgeCount: undirected.size,
    triangleCount: triCount - degenerateTriangles,
    eulerCharacteristic,
    genus: (2 - eulerCharacteristic) / 2,
    volume,
    centroid: centroidWorld,
    inertiaCentroid,
    inertiaEigenvalues,
  }
}

export function openShellError(reason: string): Error {
  const err = new Error(`[geometry-oracle] E_OPEN_SHELL_VOLUME: ${reason}`)
  ;(err as Error & { code?: string }).code = 'E_OPEN_SHELL_VOLUME'
  return err
}

/**
 * 散度定理独立体积：仅对闭合、一致定向（法向朝外，有向体积 > 0）的三角壳返回体积。
 * 开壳 / 非流形 / 绕向不一致 / 退化面直接抛 `E_OPEN_SHELL_VOLUME`，绝不输出伪体积。
 */
export function divergenceTheoremVolume(mesh: MeshLike, options: MeshAnalysisOptions = {}): number {
  const analysis = analyzeClosedMesh(mesh, options)
  if (!analysis.isClosedOriented) {
    throw openShellError(
      `not a closed oriented manifold mesh (boundary=${analysis.boundaryEdges}, nonManifold=${analysis.nonManifoldEdges}, ` +
        `badWinding=${analysis.inconsistentWindings}, degenerate=${analysis.degenerateTriangles})`,
    )
  }
  if (!options.allowNegativeVolume && !(analysis.volume > 0)) {
    throw openShellError(`closed mesh has non-positive oriented volume ${analysis.volume} (inverted winding or self-intersection?)`)
  }
  return analysis.volume
}

/** 闭壳欧拉示性数 V − E + F（非闭壳抛错）。 */
export function eulerCharacteristic(mesh: MeshLike, options: MeshAnalysisOptions = {}): number {
  const analysis = analyzeClosedMesh(mesh, options)
  if (!analysis.isClosedOriented) throw openShellError('cannot compute closed-surface Euler characteristic on open/non-manifold mesh')
  return analysis.eulerCharacteristic
}
