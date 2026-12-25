import { faijsError } from '../faijs-error'
/**
 * sections/plane-geometry — 平面 2D 几何原语（截面契约与装配共用的唯一一份）
 *
 * 为什么单独一层：`SectionSet` 的"外环/孔归属、朝向、起点、面积"这几条规则必须
 * 在两个实现（`cad_mesh.sections` 的三角求交、`cad.sections` 的内核交线）里逐位一致，
 * 否则同一件几何在网格面和 BREP 面会给出不同的 A(z)。规则只写在这里一次。
 *
 * 约定（与 `src/api/section-face.ts` 完全同口径，改这里必须同步跑它的回归）：
 * - 平面基：`|n.x| < 0.9 ? X : Y` 作参考轴，`u = normalize(ref × n)`，`v = n × u`；
 * - 有向面积：鞋带公式（外环正、孔环负，符号由环走向决定）；
 * - 包含判定：射线法，用候选环自身的**首个顶点**做被判定点（不用质心——凹多边形
 *   的质心可能落在环外）。
 */

/** 三维向量（扁平三元组，与脚本面 Vec3 同形）。 */
export type Vec3 = [number, number, number]

/** 平面 2D 点。 */
export type Point2 = [number, number]

/** 平面内正交基（单位向量，`v = normal × u`）。 */
export interface PlaneBasis {
  u: Vec3
  v: Vec3
}

function norm3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/**
 * 由法向构造平面基。**规则是契约的一部分**：换规则会让同一输入的 2D 点全部变化、
 * 两次运行不可比。`normal` 不必单位化。
 *
 * 取法：`u` 是参考主轴在平面内的投影（不是 `pick × n`），`v = normal × u`。
 * 与 `api/section-face.ts` / `mesh/boolean/cross-section.ts` 的**内部**基刻意不同：
 * 那两个用 `pick × n`，会把 z 截面转成 `(−y, x)`；契约面选投影形式，让最常见的
 * `axis: 'z'` 截面读数就是 `(x, y)`——AI 直接对着 `pts` 说话时无需做心算旋转。
 * 两者对面积与环归属的影响为零（分类与朝向都在各自基内自洽）。
 * @param normal - 平面法向。
 * @returns 平面内 u/v 单位向量（右手系，`v = normal × u`）。
 */
export function planeBasisOf(normal: Vec3): PlaneBasis {
  const len = norm3(normal)
  if (!Number.isFinite(len) || len === 0) throw faijsError('E_SECTIONS_BAD_VEC', 'normal must be a non-zero [x,y,z]', { hint: '截面/平面法向必须是非零 [x, y, z] 有限向量。' })
  const n: Vec3 = [normal[0] / len, normal[1] / len, normal[2] / len]
  const ref: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const d = ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2]
  const raw: Vec3 = [ref[0] - n[0] * d, ref[1] - n[1] * d, ref[2] - n[2] * d]
  const rl = norm3(raw) || 1
  const u: Vec3 = [raw[0] / rl, raw[1] / rl, raw[2] / rl]
  return { u, v: cross3(n, u) }
}

/**
 * 三维点投影到平面基上的 2D 坐标。
 * @param p - 三维点。
 * @param basis - 平面基。
 * @param origin - 投影原点（平面上一点；缺省原点）。
 * @returns `(p−origin)·u` 与 `(p−origin)·v`。
 */
export function project2D(p: Vec3, basis: PlaneBasis, origin: Vec3 = [0, 0, 0]): Point2 {
  const dx = p[0] - origin[0]
  const dy = p[1] - origin[1]
  const dz = p[2] - origin[2]
  return [dx * basis.u[0] + dy * basis.u[1] + dz * basis.u[2], dx * basis.v[0] + dy * basis.v[1] + dz * basis.v[2]]
}

/**
 * 多边形有向面积（鞋带公式）。
 * @param pts - 闭合环的点列（首点不重复）。
 * @returns 有向面积（CCW 为正）。
 */
export function signedArea2D(pts: Point2[]): number {
  let s = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % pts.length]!
    s += a[0] * b[1] - b[0] * a[1]
  }
  return s / 2
}

/**
 * 点是否在多边形内（射线法，边界算内）。
 * @param p - 待判定点。
 * @param loop - 多边形点列（首点不重复）。
 * @returns 在内为 true。
 */
export function pointInPolygon2D(p: Point2, loop: Point2[]): boolean {
  let inside = false
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!
    const b = loop[j]!
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1] || 1e-12) + a[0]) {
      inside = !inside
    }
  }
  return inside
}

/**
 * 多边形面积加权质心。
 * @param pts - 闭合环点列。
 * @returns 2D 质心（退化环退回顶点平均值）。
 */
export function polygonCentroid2D(pts: Point2[]): Point2 {
  const a = signedArea2D(pts)
  if (Math.abs(a) < 1e-15 || pts.length < 3) {
    let sx = 0
    let sy = 0
    for (const p of pts) {
      sx += p[0]
      sy += p[1]
    }
    const n = Math.max(1, pts.length)
    return [sx / n, sy / n]
  }
  let cx = 0
  let cy = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!
    const q = pts[(i + 1) % pts.length]!
    const cr = p[0] * q[1] - q[0] * p[1]
    cx += (p[0] + q[0]) * cr
    cy += (p[1] + q[1]) * cr
  }
  return [cx / (6 * a), cy / (6 * a)]
}

/**
 * 环反转（不改变起点语义，只改走向）。
 * @param pts - 环点列。
 * @returns 反向后的新数组。
 */
export function reverseLoop(pts: Point2[]): Point2[] {
  return [...pts].reverse()
}

/**
 * 把环旋转到以**字典序最小**顶点起始（先比 u 再比 v）。
 *
 * 目的仅是让同一输入的两次运行逐字节一致，不承担跨源对齐（BREP 侧圆弧离散后的顶点集
 * 与网格侧的交点集天生不同）。走向不变。
 * @param pts - 环点列。
 * @returns 旋转后的新数组。
 */
export function rotateToCanonicalStart(pts: Point2[]): Point2[] {
  if (pts.length === 0) return []
  let best = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i]!
    const b = pts[best]!
    if (a[0] < b[0] - 1e-12 || (Math.abs(a[0] - b[0]) <= 1e-12 && a[1] < b[1] - 1e-12)) best = i
  }
  if (best === 0) return [...pts]
  return [...pts.slice(best), ...pts.slice(0, best)]
}

/**
 * 坐标量化。
 * @param v - 原值。
 * @param digits - 小数位数（`<= 0` 时原样返回）。
 * @returns 量化后的值。
 */
export function quantize(v: number, digits: number): number {
  if (!Number.isFinite(digits) || digits < 0) return v
  const f = 10 ** digits
  const q = Math.round(v * f) / f
  // 消除 -0
  return q === 0 ? 0 : q
}