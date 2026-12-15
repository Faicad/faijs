/**
 * boolean/plane-loops — 网格与平面的交线环（测量口径，鲁棒缝合）
 *
 * 与 `cross-section.ts` 的 `computeSection` 的分工：
 * - `computeSection` 是**预览**口径（`buildExtrudedProfile` 用），缝合按"量化 key → 取第一个
 *   未访问候选"走，在交点恰好落在顶点上（例如立方体中分面、平面正好穿过面的对角线端点）
 *   时会走错分支、留下开放链，环面积随之偏小；
 * - 本文件是**测量**口径（`cad_mesh.sections` 用）：先焊接端点、再去重线段，最后按
 *   "转角最小"选下一段。度 2 顶点上是被迫唯一解，度 4 顶点上取最平滑的延续，不会
 *   因为候选顺序不同而给出不同答案。
 *
 * 为什么单独立一份而不是改 `computeSection`：后者的语义是"给预览攒个封闭轮廓"，改它的
 * 缝合策略会连带改 `buildExtrudedProfile` 的 cap 形状；测量要的是"同一输入永远给同一
 * 组环"。两者目标不同，共用交点收集、各自缝合更清楚（交点数学只有一份）。
 */

import { planeBasisOf } from '@faicad/faijs/api/sections/plane-geometry'

/** 平面点 / 法向（扁平三元组）。 */
export type P3 = [number, number, number]

/** 顶点视为在平面上的容差（mm）。 */
const ON_PLANE_EPS = 1e-9

/** 三角形-平面求交的缺省缝合容差（mm）。 */
const DEFAULT_STITCH_TOL = 1e-4

/** 内部：带焊接编号的线段。 */
interface WeldedSeg {
  a: number
  b: number
  pa: P3
  pb: P3
}

/**
 * 求网格与平面的交线环（闭合、无序、走向不保证）。
 *
 * @param positions - 顶点载荷（mm）。
 * @param indices - 三角索引。
 * @param point - 平面上一点。
 * @param normal - 平面法向（内部分量归一化）。
 * @param stitchTol - 端点焊接容差（mm）；缺省 1e-4，大坐标调用方应放宽。
 * @returns 环点列数组（每环首点不重复，长度 >= 3）。
 */
export function planeLoops(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  point: P3,
  normal: P3,
  stitchTol: number = DEFAULT_STITCH_TOL,
): P3[][] {
  const len = Math.hypot(normal[0], normal[1], normal[2])
  if (!(len > 0)) throw new Error('E_SECTIONS_BAD_VEC: plane normal must be non-zero')
  const n: P3 = [normal[0] / len, normal[1] / len, normal[2] / len]
  const offset = n[0] * point[0] + n[1] * point[1] + n[2] * point[2]

  // ── 1. 三角形-平面求交 → 线段（未焊接）──
  const raw: Array<[P3, P3]> = []
  const triCount = Math.floor(indices.length / 3)
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3]!
    const i1 = indices[t * 3 + 1]!
    const i2 = indices[t * 3 + 2]!
    const p0: P3 = [positions[i0 * 3]!, positions[i0 * 3 + 1]!, positions[i0 * 3 + 2]!]
    const p1: P3 = [positions[i1 * 3]!, positions[i1 * 3 + 1]!, positions[i1 * 3 + 2]!]
    const p2: P3 = [positions[i2 * 3]!, positions[i2 * 3 + 1]!, positions[i2 * 3 + 2]!]
    const ps: P3[] = [p0, p1, p2]
    const d: number[] = ps.map((p) => n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - offset)

    const hits: P3[] = []
    for (let e = 0; e < 3; e++) {
      const i = e
      const j = (e + 1) % 3
      const di = d[i]!
      const dj = d[j]!
      const pi = ps[i]!
      const pj = ps[j]!
      const iOn = Math.abs(di) <= ON_PLANE_EPS
      const jOn = Math.abs(dj) <= ON_PLANE_EPS
      if (iOn && jOn) continue // 整条边贴在平面上：不产生交点（另一条边会给出）
      if (iOn) {
        hits.push(pi)
        continue
      }
      if (jOn) {
        hits.push(pj)
        continue
      }
      if (di > 0 !== dj > 0) {
        const tt = di / (di - dj)
        hits.push([pi[0] + (pj[0] - pi[0]) * tt, pi[1] + (pj[1] - pi[1]) * tt, pi[2] + (pj[2] - pi[2]) * tt])
      }
    }
    const uniq = dedupePoints(hits)
    if (uniq.length === 2) raw.push([uniq[0]!, uniq[1]!])
  }

  // ── 2. 端点焊接 + 线段去重 ──
  const { u, v } = planeBasisOf(n)
  const weld = new Map<string, number>()
  const coords: P3[] = []
  const keyOf = (p: P3): string => {
    const uu = p[0] * u[0] + p[1] * u[1] + p[2] * u[2]
    const vv = p[0] * v[0] + p[1] * v[1] + p[2] * v[2]
    return `${Math.round(uu / stitchTol)},${Math.round(vv / stitchTol)}`
  }
  const weldId = (p: P3): number => {
    const k = keyOf(p)
    const hit = weld.get(k)
    if (hit !== undefined) return hit
    const id = coords.length
    coords.push(p)
    weld.set(k, id)
    return id
  }
  const segs: WeldedSeg[] = []
  const seen = new Set<string>()
  for (const [a, b] of raw) {
    const ia = weldId(a)
    const ib = weldId(b)
    if (ia === ib) continue
    const k = ia < ib ? `${ia}:${ib}` : `${ib}:${ia}`
    if (seen.has(k)) continue
    seen.add(k)
    segs.push({ a: ia, b: ib, pa: a, pb: b })
  }
  if (segs.length === 0) return []

  // ── 3. 邻接表 ──
  const adj = new Map<number, number[]>()
  segs.forEach((s, i) => {
    for (const id of [s.a, s.b]) {
      const list = adj.get(id)
      if (list) list.push(i)
      else adj.set(id, [i])
    }
  })

  // ── 4. 按"转角最小"走环 ──
  const used = new Uint8Array(segs.length)
  const loops: P3[][] = []
  for (let start = 0; start < segs.length; start++) {
    if (used[start]) continue
    const first = segs[start]!
    const loop: P3[] = [first.pa]
    used[start] = 1
    let prevId = first.a
    let curId = first.b
    loop.push(first.pb)
    let guard = 0
    while (curId !== first.a && guard++ < segs.length + 2) {
      const candidates = (adj.get(curId) ?? []).filter((i) => !used[i])
      if (candidates.length === 0) break
      const nextSeg = pickSmoothest(segs, candidates, curId, prevId, coords, u, v)
      used[nextSeg] = 1
      const s = segs[nextSeg]!
      const otherId = s.a === curId ? s.b : s.a
      const otherP = s.a === curId ? s.pb : s.pa
      loop.push(otherP)
      prevId = curId
      curId = otherId
    }
    if (loop.length >= 4 && curId === first.a) loop.pop() // 去掉闭合重复点
    if (loop.length >= 3) loops.push(loop)
  }
  return loops
}

/** 三角形内的交点去重（同一点可能由两条边各给一次）。 */
function dedupePoints(pts: P3[]): P3[] {
  const out: P3[] = []
  for (const p of pts) {
    if (!out.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) <= 1e-12)) out.push(p)
  }
  return out
}

/**
 * 在当前顶点上挑"最平滑"的下一段（2D 平面内转角最小）。
 *
 * 度为 2 时被唯一确定；度为 4（非流形顶点、或平面穿过三角分担）时，取与来向夹角最小的
 * 那一段——这样结果不依赖候选数组的偶然顺序。
 */
function pickSmoothest(
  segs: WeldedSeg[],
  candidates: number[],
  curId: number,
  prevId: number,
  coords: P3[],
  u: P3,
  v: P3,
): number {
  const cur = coords[curId]!
  const prev = coords[prevId]!
  const inDir = to2D(cur, prev, u, v) // 指向 cur 的方向
  let best = candidates[0]!
  let bestCos = -Infinity
  for (const i of candidates) {
    const s = segs[i]!
    const otherId = s.a === curId ? s.b : s.a
    const outDir = to2D(coords[otherId]!, cur, u, v)
    const cos = inDir[0] * outDir[0] + inDir[1] * outDir[1] // 已单位化
    if (cos > bestCos) {
      bestCos = cos
      best = i
    }
  }
  return best
}

/** (to − from) 在 (u, v) 平面内的单位方向。 */
function to2D(to: P3, from: P3, u: P3, v: P3): [number, number] {
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  const dz = to[2] - from[2]
  const x = dx * u[0] + dy * u[1] + dz * u[2]
  const y = dx * v[0] + dy * v[1] + dz * v[2]
  const l = Math.hypot(x, y) || 1
  return [x / l, y / l]
}