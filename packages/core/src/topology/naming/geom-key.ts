/**
 * geom-key.ts — 几何指纹（GeomKey）：跨内核的拓扑身份
 *
 * ── 为什么需要它 ─────────────────────────────────────────────────────────────
 * role 表（`RoleTable`）的既有键是**内核 hash**。occt 的 `subShapeHashes` 是
 * 几何/拓扑 hash，同一个面在两个结果里 hash 不变；smlib 的 `subShapeHashes` 是
 * `ordinalHash(owner, index)`——纯序号派生，跨 op 必变，轮末清扫后连
 * `(owner,index)` 都被清掉（`smlibKernel.ts#releaseAllExcept` 的
 * `shapeEpoch++` + `subShapeOrdinal.clear()`）。于是同一张面在 smlib 上
 * 「换个结果就换个名字」，role 表跨 op / 跨轮全 miss。
 *
 * 本模块给面/边算一张**与内核无关**的指纹，作为可跨内核、跨轮复用的身份。
 * 面取「类型 + 归一化方向 + 质心 + 面积」，边取「类型 + 长度 + 三点位」。
 *
 * ── 量化口径 ─────────────────────────────────────────────────────────────────
 * 质心/点位 3 位小数（1 µm），尺度（面积、长度）3 位有效数字。量化是**初筛**：
 * 跨内核的浮点漂移在 1e-9 级，远小于桶宽；万一两个键落在桶边界两侧，由查找侧
 * 的容差匹配兜底。**禁止**把量化当成判等的唯一手段，也**禁止**为了「让两个键
 * 相等」去调粗桶宽（那会把不同的面并成一个）。
 *
 * ── 退化与重名 ───────────────────────────────────────────────────────────────
 * - 面积/长度低于阈值（1e-9）的面/边**不可命名**（返回 undefined）：它们是数值
 *   噪声，不是可引用的几何。
 * - 两个观测给出同一个键（对称件两侧同几何、薄壁两面）→ `assign*GeomKeys` 按
 *   质心字典序追加 `#0` / `#1`。**不许静默取第一个**。
 *
 * 判据的最终真源是 `docs/plans/2026-12-04-selector-geom-identity.md` §3.2。
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import type { EdgeHint, FaceHint } from './types'
import { captureEdgeHint, captureFaceHint } from './geom-hint'

/** 面观测（GeomKey 的输入）。与 `FaceHint` 同源，面积可选（取不到时键里记 `?`）。 */
export type FaceGeomObs = FaceHint

/**
 * 边观测（GeomKey 的输入）：`EdgeHint` 加曲线类型与首尾点。
 *
 * 首尾点按**字典序**归一（较小者为 `start`），所以同一个边的两种枚举方向给出
 * 同一个键——跨内核的曲线方向不保证一致。
 */
export interface EdgeGeomObs extends EdgeHint {
  /** 曲线类型（`line` / `circle` / …；取不到时缺省）。 */
  readonly curveType?: string
  /** 边的一端（字典序较小者）。 */
  readonly start?: [number, number, number]
  /** 边的另一端（字典序较大者）。 */
  readonly end?: [number, number, number]
}

/** 坐标量化位数（1e-3 mm = 1 µm）。 */
const COORD_DIGITS = 3
/** 尺度量化有效数字位数。 */
const SCALE_SIG_DIGITS = 3
/** 面积下限（mm²）：低于此值的面是数值噪声。 */
const MIN_AREA = 1e-9
/** 长度下限（mm）：低于此值的边是数值噪声。 */
const MIN_LENGTH = 1e-9

/**
 * 定点量化：保留 `digits` 位小数，去掉 `-0` 与尾随零。
 *
 * @param v - the raw coordinate.
 * @param digits - decimal places to keep.
 * @returns the quantized token, or undefined for non-finite input.
 */
function quantCoord(v: number, digits: number): string | undefined {
  if (!Number.isFinite(v)) return undefined
  const s = v.toFixed(digits)
  // -0.000 → 0.000（跨内核的符号抖动不许变成两个键）
  const cleaned = Number(s) === 0 ? (0).toFixed(digits) : s
  return cleaned
}

/**
 * 有效数字量化（相对容差）。用于面积/长度这类尺度量。
 *
 * @param v - the raw magnitude.
 * @param sig - significant digits to keep.
 * @returns the quantized token, or undefined for non-finite / non-positive input.
 */
function quantScale(v: number, sig: number): string | undefined {
  if (!Number.isFinite(v) || v <= 0) return undefined
  return Number(v.toPrecision(sig)).toString()
}

/**
 * 方向归一化：单位化后统一到「与 +Z 夹角 ≤ 90°」的那一解（`nz < 0` 整体取反）。
 *
 * 为什么归一：同一张回转面在两个内核里可能给出相反的法向；不归一就会被当成
 * 两个面。代价是「同一位置、方向相反的薄壁两面」会撞键——由 `assign*GeomKeys`
 * 的消歧后缀处理，不许静默挑一个。
 *
 * @param dir - a raw direction vector.
 * @returns the normalized direction, or undefined for a degenerate vector.
 */
function normalizeDir(dir: readonly number[] | undefined): [number, number, number] | undefined {
  if (!dir || dir.length !== 3) return undefined
  const [x, y, z] = dir as [number, number, number]
  const len = Math.hypot(x, y, z)
  if (!Number.isFinite(len) || len < 1e-12) return undefined
  let unit: [number, number, number] = [x / len, y / len, z / len]
  if (unit[2] < 0) unit = [-unit[0], -unit[1], -unit[2]]
  return unit
}

/**
 * 把一个三元组量化成 `x,y,z` 令牌。
 *
 * @param p - the point to quantize.
 * @returns the quantized token, or undefined when any component is non-finite.
 */
function quantPoint(p: readonly number[] | undefined): string | undefined {
  if (!p || p.length !== 3) return undefined
  const xs = quantCoord(p[0]!, COORD_DIGITS)
  const ys = quantCoord(p[1]!, COORD_DIGITS)
  const zs = quantCoord(p[2]!, COORD_DIGITS)
  if (xs === undefined || ys === undefined || zs === undefined) return undefined
  return `${xs},${ys},${zs}`
}

/**
 * 面类型 → 跨内核类型族。
 *
 * 不直接用内核原词：smlib 把圆柱侧面报成 `cone`（等半径锥），occt 报 `cylinder`
 * ——同一个几何在两边名字不同。族只分「平面 / 曲面 / 其它」，区分力由方向、质心、
 * 面积承担。（同名不同义的反例见 `smlib-edge-face-adjacency.test.ts` C1。）
 *
 * @param surfaceType - the kernel's surface-type word (may be missing).
 * @returns the cross-kernel family token.
 */
function surfaceFamily(surfaceType: string | undefined): string {
  if (surfaceType === 'plane') return 'planar'
  if (surfaceType === 'cylinder' || surfaceType === 'cone' || surfaceType === 'sphere' || surfaceType === 'torus') {
    return 'curved'
  }
  return 'other'
}

/**
 * 面几何指纹。
 *
 * 形态：`face|<family>|<dir>|<center>|<area>`。缺项记 `?`——缺项越多的键区分力
 * 越弱，调用方（选择器）可能因此拿到多个候选，这是允许的（显式多解），比编一个
 * 假身份好。
 *
 * @param obs - the face observation (surface type / normal / center / area).
 * @returns the geom key, or undefined for a degenerate face (area ≤ 1e-9) or a
 *   missing center.
 */
export function faceGeomKey(obs: FaceGeomObs): string | undefined {
  const center = quantPoint(obs.center)
  if (center === undefined) return undefined
  if (obs.area !== undefined && !(obs.area > MIN_AREA)) return undefined
  const dir = normalizeDir(obs.normal) ?? normalizeDir(obs.axis?.direction)
  const family = surfaceFamily(obs.surfaceType)
  const dirTok = dir ? quantPoint(dir) : '?'
  const areaTok = obs.area === undefined ? '?' : (quantScale(obs.area, SCALE_SIG_DIGITS) ?? '?')
  return `face|${family}|${dirTok}|${center}|${areaTok}`
}

/**
 * 边几何指纹。
 *
 * 形态：`edge|<curveType>|<length>|<start>|<mid>|<end>`。首尾点已在观测阶段按
 * 字典序归一，所以边的枚举方向不影响键。
 *
 * @param obs - the edge observation (curve type / length / start / midpoint / end).
 * @returns the geom key, or undefined for a degenerate edge (length ≤ 1e-9) or a
 *   missing midpoint.
 */
export function edgeGeomKey(obs: EdgeGeomObs): string | undefined {
  const mid = quantPoint(obs.midpoint)
  if (mid === undefined) return undefined
  if (obs.length !== undefined && !(obs.length > MIN_LENGTH)) return undefined
  const type = obs.curveType ?? 'other'
  const lengthTok = obs.length === undefined ? '?' : (quantScale(obs.length, SCALE_SIG_DIGITS) ?? '?')
  // 首尾按字典序归一：同一个边的两种枚举方向必须给同一个键（两个内核不保证
  // 参数方向一致）。采集侧已归一，这里再归一一次——纯函数自己必须闭合。
  const ends = orderedEnds(obs.start, obs.end)
  const startTok = quantPoint(ends[0]) ?? '?'
  const endTok = quantPoint(ends[1]) ?? '?'
  return `edge|${type}|${lengthTok}|${startTok}|${mid}|${endTok}`
}

/**
 * 首尾点的字典序归一：返回 `[较小者, 较大者]`，缺项原样占位。
 *
 * @param a - one end of the edge (may be missing).
 * @param b - the other end of the edge (may be missing).
 * @returns the two ends in lexicographic order.
 */
function orderedEnds(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): [readonly number[] | undefined, readonly number[] | undefined] {
  if (!a || !b) return [a, b]
  return comparePoint(a, b) <= 0 ? [a, b] : [b, a]
}

/**
 * 给一组面观测分配几何键，并对同键观测追加消歧后缀。
 *
 * 后缀规则：同一 base 键出现 n > 1 次时，组内按 `center` 字典序排序，依次追加
 * `#0` … `#n-1`；只出现一次的键不加后缀（保持键的可读与稳定）。
 *
 * @param obs - all face observations of one solid, in enumeration order.
 * @returns keys aligned with the input order (undefined for degenerate faces).
 */
export function assignFaceGeomKeys(obs: readonly FaceGeomObs[]): (string | undefined)[] {
  return disambiguate(obs.map((o) => faceGeomKey(o)), obs.map((o) => o.center))
}

/**
 * 给一组边观测分配几何键，并对同键观测追加消歧后缀（规则同 `assignFaceGeomKeys`）。
 *
 * @param obs - all edge observations of one solid, in enumeration order.
 * @returns keys aligned with the input order (undefined for degenerate edges).
 */
export function assignEdgeGeomKeys(obs: readonly EdgeGeomObs[]): (string | undefined)[] {
  return disambiguate(obs.map((o) => edgeGeomKey(o)), obs.map((o) => o.midpoint))
}

/**
 * 同键消歧：按排序点字典序给同键项追加 `#k`。
 *
 * @param keys - base keys (may contain undefined).
 * @param sortPts - one sort key per item (point, may be undefined).
 * @returns keys with disambiguation suffixes, aligned with the input order.
 */
function disambiguate(
  keys: readonly (string | undefined)[],
  sortPts: readonly (readonly number[] | undefined)[],
): (string | undefined)[] {
  const groups = new Map<string, number[]>()
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    if (k === undefined) continue
    const g = groups.get(k)
    if (g) g.push(i)
    else groups.set(k, [i])
  }
  const out: (string | undefined)[] = [...keys]
  for (const [base, idxs] of groups) {
    if (idxs.length < 2) continue
    const ordered = [...idxs].sort((a, b) => comparePoint(sortPts[a], sortPts[b]))
    ordered.forEach((idx, rank) => {
      out[idx] = `${base}#${rank}`
    })
  }
  return out
}

/**
 * 点字典序比较（缺项视为原点，保证排序全序且稳定）。
 *
 * @param a - first point.
 * @param b - second point.
 * @returns negative / zero / positive per lexicographic order.
 */
function comparePoint(a: readonly number[] | undefined, b: readonly number[] | undefined): number {
  for (let i = 0; i < 3; i++) {
    const av = a?.[i] ?? 0
    const bv = b?.[i] ?? 0
    if (av !== bv) return av - bv
  }
  return 0
}

/**
 * 采集一个面的几何观测（BREP 现场）。
 *
 * 面积走 L1 `getSurfaceArea`（三个内核都有）；取不到时留 undefined，键里记 `?`。
 *
 * @param kernel - the active BREP engine.
 * @param face - the face handle to observe.
 * @returns the face observation.
 */
export function observeFaceGeom(kernel: BrepEngineApi, face: BrepHandle): FaceGeomObs {
  const hint = captureFaceHint(kernel, face)
  let area: number | undefined
  try {
    const a = kernel.getSurfaceArea(face)
    if (Number.isFinite(a) && a > 0) area = a
  } catch {
    // 面积拿不到不是错误：键里记 `?`，仍可按类型 + 方向 + 质心区分
  }
  return area === undefined ? hint : { ...hint, area }
}

/**
 * 采集一条边的几何观测（BREP 现场）。
 *
 * 首尾点按字典序归一（较小者作 `start`），使键与曲线方向无关——两个内核枚举
 * 同一条边的参数方向不保证一致。
 *
 * @param kernel - the active BREP engine.
 * @param edge - the edge handle to observe.
 * @returns the edge observation.
 */
export function observeEdgeGeom(kernel: BrepEngineApi, edge: BrepHandle): EdgeGeomObs {
  const hint = captureEdgeHint(kernel, edge)
  let curveType: string | undefined
  try {
    const t = kernel.curveType(edge)
    if (typeof t === 'string' && t.length > 0) curveType = t
  } catch {
    // 曲线类型读取失败 → 键里记 other，不猜
  }
  let start: [number, number, number] | undefined
  let end: [number, number, number] | undefined
  try {
    const { first, last } = kernel.curveParameters(edge)
    if (Number.isFinite(first) && Number.isFinite(last)) {
      const pa = kernel.curvePointAtParam(edge, first)
      const pb = kernel.curvePointAtParam(edge, last)
      if ([pa.x, pa.y, pa.z, pb.x, pb.y, pb.z].every((v) => Number.isFinite(v))) {
        const a: [number, number, number] = [pa.x, pa.y, pa.z]
        const b: [number, number, number] = [pb.x, pb.y, pb.z]
        if (comparePoint(a, b) <= 0) {
          start = a
          end = b
        } else {
          start = b
          end = a
        }
      }
    }
  } catch {
    // 退化边读不到参数 → 只留 length/midpoint/axis
  }
  return {
    ...hint,
    ...(curveType !== undefined ? { curveType } : {}),
    ...(start !== undefined ? { start } : {}),
    ...(end !== undefined ? { end } : {}),
  }
}
