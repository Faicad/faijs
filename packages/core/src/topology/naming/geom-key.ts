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
 * 面取「类型族 + 归一化方向 + 锚点 + 解析面签名」，边取「类型 + 长度 + 三点位」。
 *
 * ── 键路径禁积分（D1，2026-12-07 轻量化）────────────────────────────────────
 * 面键的采集（`observeFaceGeom`）**只做便宜求值**（surfaceType / uvBounds /
 * surfaceNormal / pointOnSurface，µs 级），**禁止** `surfaceCenterOfMass` /
 * `getSurfaceArea` 这类曲面积分（BRepGProp 高斯求积，~170 µs/面——记账路径
 * 曾占重布尔 profile 的 71.4%）。语义 hint（质心/面积，TopoRef 的兜底打分用）
 * 走 `geom-hint.ts captureFaceHint`，与本模块分家。
 *
 * ── 键格式 v2（D2）───────────────────────────────────────────────────────────
 * `face|<family>|<dir>|<anchor>|<surfId>`：
 * - `anchor` = UV 参数域中点的曲面点（`pointOnSurface`）。不是质心——锚点随
 *   修剪而动，但解析面签名不随修剪而动（见下），两者分工。
 * - `surfId` = **trim 不变**的解析面签名：plane → `pl(<offset>)`（offset =
 *   anchor·n̂，平面到原点的有向距离）；cylinder → `cy(<axisDir>,<radius>)`
 *   （radius = anchor 到轴线的距离，轴上点由 `captureCylinderFaceAxis` 给出，
 *   精确在轴上）；其余曲面 / 解析失败 → `?`。修剪（倒角/削边/切短）不改变
 *   解析面本身，故同一张面被削小后 `surfId` 不变——改型幸存匹配
 *   （`face-evolution.ts nearestReshapedInput`）据此精确认领，无需面积判据。
 *   axis-origin **不进键**：UV 中点漂移会使轴上点漂移，origin 非 trim 不变量。
 * - 面积令牌删除（v1 是 `face|family|dir|center|area`）：面积来自曲面积分，
 *   键路径禁用；质心令牌换成锚点。
 *
 * ── 量化口径 ─────────────────────────────────────────────────────────────────
 * 锚点/点位 3 位小数（1 µm），尺度（半径、长度）3 位有效数字。量化是**初筛**：
 * 跨内核的浮点漂移在 1e-9 级，远小于桶宽；万一两个键落在桶边界两侧，由查找侧
 * 的容差匹配兜底。**禁止**把量化当成判等的唯一手段，也**禁止**为了「让两个键
 * 相等」去调粗桶宽（那会把不同的面并成一个）。
 *
 * ── 退化与重名 ───────────────────────────────────────────────────────────────
 * - 锚点/中点取不到（求值失败、非有限值）的面**不可命名**（返回 undefined）：
 *   不编身份。边长低于阈值（1e-9）的边同理。
 * - 两个观测给出同一个键（对称件两侧同几何、薄壁两面）→ `assign*GeomKeys` 按
 *   锚点字典序追加 `#0` / `#1`。**不许静默取第一个**。
 *
 * 判据的最终真源是 `docs/plans/2026-12-07-naming-accounting-lightweight.md`（D1/D2）。
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import type { AxisHint, EdgeHint } from './types'
import { captureCylinderFaceAxis, captureEdgeHint } from './geom-hint'

/**
 * 面观测（GeomKey 的输入）——**键路径专用**的轻量形态（D1）。
 *
 * 与 `FaceHint`（语义 hint，含质心/面积）分家：本结构只携带键计算所需的便宜
 * 量——`anchor` 是 UV 参数域中点的曲面点，**不是**质心（质心要曲面积分）。
 */
export interface FaceGeomObs {
  readonly kind: 'face'
  /** 内核面类型原词（`plane` / `cylinder` / …；取不到时缺省，键族记 `other`）。 */
  readonly surfaceType?: string
  /** UV 中点处的外法向（未归一——归一在键计算里做）。 */
  readonly normal?: [number, number, number]
  /** UV 参数域中点的曲面点（键的锚点段）。 */
  readonly anchor?: [number, number, number]
  /** 圆柱面的轴 hint（cylinder 的 surfId 需要；其余面类型缺省）。 */
  readonly axis?: AxisHint
}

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
 * ——同一个几何在两边名字不同。族只分「平面 / 曲面 / 其它」，区分力由方向、锚点、
 * 解析面签名承担。（同名不同义的反例见 `smlib-edge-face-adjacency.test.ts` C1。）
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
 * 面几何指纹（v2）。
 *
 * 形态：`face|<family>|<dir>|<anchor>|<surfId>`。缺项记 `?`——缺项越多的键区分力
 * 越弱，调用方（选择器）可能因此拿到多个候选，这是允许的（显式多解），比编一个
 * 假身份好。锚点取不到 → 整键 undefined（不编身份）。
 *
 * @param obs - the face observation (surface type / normal / anchor / cylinder axis).
 * @returns the geom key, or undefined for a missing anchor.
 */
export function faceGeomKey(obs: FaceGeomObs): string | undefined {
  const anchor = quantPoint(obs.anchor)
  if (anchor === undefined) return undefined
  const dir = normalizeDir(obs.normal) ?? normalizeDir(obs.axis?.direction)
  const family = surfaceFamily(obs.surfaceType)
  const dirTok = dir ? quantPoint(dir) : '?'
  const surfTok = surfIdToken(obs, dir) ?? '?'
  return `face|${family}|${dirTok}|${anchor}|${surfTok}`
}

/**
 * 解析面签名（trim 不变，D2）：键的第 5 段。
 *
 * 签名只含**修剪不改变**的解析面参数——面被削小/切短后签名不变，
 * `nearestReshapedInput` 据此把改型幸存面精确认领回原 role。
 * 平面：`pl(<offset>)`，offset = anchor·n̂（有向距离，随方向归一一致）。
 * 圆柱：`cy(<axisDir>,<radius>)`，radius = anchor 到轴线的距离（轴上点
 * `captureCylinderFaceAxis.origin` 精确在轴上，anchor−R·n̂ 即轴点）。
 * 其余曲面 / 解析失败 → undefined（键里记 `?`，不猜）。
 *
 * @param obs - the face observation.
 * @param dir - the normalized direction (key's dir token source), for the plane offset.
 * @returns the trim-invariant surface signature, or undefined when not derivable.
 */
function surfIdToken(obs: FaceGeomObs, dir: [number, number, number] | undefined): string | undefined {
  if (obs.surfaceType === 'plane') {
    if (dir === undefined || obs.anchor === undefined) return undefined
    const offset = obs.anchor[0] * dir[0] + obs.anchor[1] * dir[1] + obs.anchor[2] * dir[2]
    const tok = quantCoord(offset, COORD_DIGITS)
    return tok === undefined ? undefined : `pl(${tok})`
  }
  if (obs.surfaceType === 'cylinder') {
    const axisDir = normalizeDir(obs.axis?.direction)
    if (obs.axis === undefined || axisDir === undefined || obs.anchor === undefined) return undefined
    // anchor 到轴线的距离 = |(anchor−origin) − ((anchor−origin)·d̂)d̂|
    const dx = obs.anchor[0] - obs.axis.origin[0]
    const dy = obs.anchor[1] - obs.axis.origin[1]
    const dz = obs.anchor[2] - obs.axis.origin[2]
    const proj = dx * axisDir[0] + dy * axisDir[1] + dz * axisDir[2]
    const radius = Math.hypot(dx - proj * axisDir[0], dy - proj * axisDir[1], dz - proj * axisDir[2])
    const dirTok = quantPoint(axisDir)
    const radiusTok = quantScale(radius, SCALE_SIG_DIGITS)
    return dirTok === undefined || radiusTok === undefined ? undefined : `cy(${dirTok},${radiusTok})`
  }
  return undefined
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
 * 后缀规则：同一 base 键出现 n > 1 次时，组内按 `anchor` 字典序排序，依次追加
 * `#0` … `#n-1`；只出现一次的键不加后缀（保持键的可读与稳定）。
 *
 * @param obs - all face observations of one solid, in enumeration order.
 * @returns keys aligned with the input order (undefined for degenerate faces).
 */
export function assignFaceGeomKeys(obs: readonly FaceGeomObs[]): (string | undefined)[] {
  return disambiguate(obs.map((o) => faceGeomKey(o)), obs.map((o) => o.anchor))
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
 * 采集一个面的几何观测（BREP 现场，键路径专用，D1）。
 *
 * **只做便宜求值**：surfaceType / uvBounds / surfaceNormal / pointOnSurface 全是
 * L1 采样（µs 级）；`surfaceCenterOfMass` / `getSurfaceArea` 这类曲面积分
 * （~170 µs/面）**禁止**出现在这里——语义 hint 走 `captureFaceHint`。
 * anchor 取 UV 参数域中点的曲面点；圆柱面另采轴 hint（surfId 的
 * `cy(<dir>,<radius>)` 需要；`captureCylinderFaceAxis` 也全是便宜求值）。
 *
 * @param kernel - the active BREP engine.
 * @param face - the face handle to observe.
 * @returns the face observation.
 */
export function observeFaceGeom(kernel: BrepEngineApi, face: BrepHandle): FaceGeomObs {
  const surfaceType = kernel.surfaceType(face)
  const uv = kernel.uvBounds(face)
  const u = (uv.uMin + uv.uMax) / 2
  const v = (uv.vMin + uv.vMax) / 2
  const normal = kernel.surfaceNormal(face, u, v)
  const anchor = kernel.pointOnSurface(face, u, v)
  // 圆柱面采轴 hint（surfId 需要）；其余面类型缺省——平面用 anchor+normal 即可。
  const axis = surfaceType === 'cylinder' ? captureCylinderFaceAxis(kernel, face) : undefined
  return {
    kind: 'face',
    surfaceType,
    normal: [normal.x, normal.y, normal.z],
    anchor: [anchor.x, anchor.y, anchor.z],
    ...(axis ? { axis } : {}),
  }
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
