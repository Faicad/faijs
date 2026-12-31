/**
 * api band-profiles — `cad.bandProfiles`：沿主轴分段等截面的精确轮廓提取
 *
 * Python `section_profiles.py` 的 faijs（web 可运行）版本。不再做 shapely 2D 布尔、
 * 折线简化、圆弧拟合、顶点吸附或碎弦回收：直接在内核里对每个 band 的中截面
 * `sectionByPlane`，交线的 `curveData` 给出精确 line / circle 参数，穿环、分内外环
 * 复用 `section-face.ts` 的拓扑装配，面积用解析 Green 积分。
 *
 * 无回退纪律：引擎没有 `curveData` 或 `surfaceData` 时直接报错（给出明确错误码），
 * 绝不悄悄退回折线拟合。
 */

import type { Shape } from '../../shape/types'
import type { BrepCurveSnapshot, BrepHandle, BrepVec3, BrepSurfaceSnapshot, BrepSubShapeType } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import { buildSectionFace, collectSectionEdges, sampleEdge, type SectionEdge, type Loop } from '../section-face'
import { faijsError } from '../faijs-error'
import { toRadians } from '../../units'
import type { Point2, Vec3 } from '../sections/plane-geometry'
import { pointInPolygon2D, signedArea2D } from '../sections/plane-geometry'
import type { SectionSegment } from '../sections/contract'
import { loopSegments, type LoopCurveInfo } from '../sections/segments'
import type {
  BandArcSegment,
  BandAxis,
  BandCheck,
  BandLineSegment,
  BandOtherSegment,
  BandProfileIsland,
  BandProfileSet,
  BandProfilesOptions,
  BandSeg,
} from './types'

const TAU = 2 * Math.PI

/** 大坐标归一化阈值（mm）：与 `cad.sections` 的 A1 策略同源。 */
const COORD_NORMALIZATION_THRESHOLD = 1000

/** 长直线采样折线对环/Hole 判定无需高精度；沿用 section-face 缺省弦高。 */
const SECTION_SAMPLE_TOL = 0.05

/** 与 Python `stepgeom.AXES` 相同的轴索引：`[axisIndex, uIndex, vIndex]`。 */
const BAND_AXES: Record<BandAxis, { ai: number; iu: number; iv: number }> = {
  x: { ai: 0, iu: 1, iv: 2 },
  y: { ai: 1, iu: 0, iv: 2 },
  z: { ai: 2, iu: 0, iv: 1 },
}

/** 2D 基向量（与 BAND_AXES 的 iu/iv 对应）。 */
const BAND_BASIS: Record<BandAxis, { u: Vec3; v: Vec3 }> = {
  x: { u: [0, 1, 0], v: [0, 0, 1] },
  y: { u: [1, 0, 0], v: [0, 0, 1] },
  z: { u: [1, 0, 0], v: [0, 1, 0] },
}

/** 轴的 3D 单位向量。 */
const AXIS_VEC: Record<BandAxis, BrepVec3> = {
  x: { x: 1, y: 0, z: 0 },
  y: { x: 0, y: 1, z: 0 },
  z: { x: 0, y: 0, z: 1 },
}

const DEFAULT_AREA_TOL = 1e-4
const DEFAULT_CHECK_LEVELS: readonly number[] = [0.25, 0.5, 0.75]

type LevelCurves = {
  curves: BrepHandle[]
  worldPt: BrepVec3
  nrm: BrepVec3
  release: () => void
}

function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4
}

function round12(v: number): number {
  return Math.round(v * 1e12) / 1e12
}

/** Python 风格取模（结果非负）。 */
function mod(x: number, m: number): number {
  return ((x % m) + m) % m
}

function checkOrigin(raw: unknown): Vec3 {
  if (raw === undefined) return [0, 0, 0]
  if (!Array.isArray(raw) || raw.length !== 3 || raw.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
    throw faijsError('E_BAND_PROFILES_BAD_INPUT', 'bandProfiles: origin must be [x, y, z] finite numbers', {
      hint: '例：origin: [57.5, 160, 647.5]（local = world + origin，与 Python --origin 同口径）。',
    })
  }
  return [raw[0] as number, raw[1] as number, raw[2] as number]
}

function checkCheckLevels(raw: unknown): number[] {
  if (raw === undefined) return [...DEFAULT_CHECK_LEVELS]
  if (!Array.isArray(raw) || raw.length === 0) {
    throw faijsError('E_BAND_PROFILES_BAD_INPUT', 'bandProfiles: checkLevels must be a non-empty array of numbers in [0, 1]', { hint: 'bandProfiles 的 checkLevels 必须是 [0,1] 内的非空有限数字数组。' })
  }
  const out: number[] = []
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
      throw faijsError('E_BAND_PROFILES_BAD_INPUT', `bandProfiles: checkLevels[${i}] must be a finite number in [0, 1]`, { hint: 'bandProfiles 的 checkLevels 必须是 [0,1] 内的非空有限数字数组。' })
    }
    out.push(v)
  }
  return out
}

function bandAxisOf(raw: unknown): BandAxis {
  if (raw !== 'x' && raw !== 'y' && raw !== 'z') {
    throw faijsError('E_BAND_PROFILES_BAD_INPUT', `bandProfiles: opts.axis must be 'x' | 'y' | 'z' (got ${JSON.stringify(raw)})`, {
      hint: '轴必须先用 stepgeom/step_metrics 的面法向确认，不能盲用历史默认 y。',
    })
  }
  return raw
}

/** 切换内核引擎（occt / brepkit）后本函数仍从 `getBrepApi()` 取当前引擎。 */
function requireKernelCapabilities(kernel: BrepEngineApi): void {
  if (typeof kernel.curveData !== 'function') {
    throw faijsError(
      'E_BAND_PROFILES_NO_CURVE_DATA',
      'bandProfiles requires a kernel with exact curveData(edge) (the active engine has none)',
      { hint: "换用 occt 引擎（cad 默认引擎）；bandProfiles 不退回折线拟合（无回退原则）。" },
    )
  }
  if (typeof kernel.surfaceData !== 'function') {
    throw faijsError(
      'E_BAND_PROFILES_NO_SURFACE_DATA',
      'bandProfiles requires a kernel with exact surfaceData(face) (the active engine has none)',
      { hint: '换用 occt 引擎（cad 默认引擎）；bandProfiles 不从三角网格猜曲面参数。' },
    )
  }
}

interface AxisInfo {
  radii: number[]
  bands: Array<[number, number]>
}

/**
 * 从内核面参数读 `radii`（轴向平行圆柱半径词表）与 `bands`（主轴法向平面高度分段）。
 * 与 Python `StepModel.cylinder_radii()` / `cap_faces()` 同口径（level 取平面 location
 * 在局部主轴上的坐标并 round 到 4 位）。
 */
function readAxisInfo(kernel: BrepEngineApi, solid: BrepHandle, axis: BandAxis, origin: Vec3): AxisInfo {
  const { ai } = BAND_AXES[axis]
  const radii = new Set<number>()
  const levels = new Set<number>()
  // 宿主（如 step2faijs 原生 pack）已缓存了同一实体的面无采样摘要时，直接读取，
  // 避免逐面 surfaceData/release 的跨桥往返；摘要字段与内核 surfaceData 同源。
  const summaryHook = (globalThis as any).__FAIJS_BAND_FACE_SUMMARY__
  const cachedFaces = typeof summaryHook === 'function' ? summaryHook(solid) : undefined
  if (Array.isArray(cachedFaces)) {
    for (const f of cachedFaces) {
      const p = f?.params
      if (!p || typeof p !== 'object') continue
      if (p.kind === 'cylinder') {
        const ax = p.axis
        if (!Array.isArray(ax)) continue
        const dir = ax[ai]
        if (typeof dir === 'number' && Math.abs(Math.abs(dir) - 1) < 1e-6 && typeof p.radius === 'number') {
          radii.add(round4(p.radius))
        }
      } else if (p.kind === 'plane') {
        const n = p.normal
        const loc = p.location
        if (!Array.isArray(n) || !Array.isArray(loc)) continue
        const dir = n[ai]
        if (typeof dir !== 'number' || Math.abs(dir) < 0.999999) continue
        const coord = loc[ai]
        if (typeof coord !== 'number') continue
        levels.add(round4(coord + origin[ai]!))
      }
    }
    const sortedLevels = [...levels].sort((a, b) => a - b)
    const bands: Array<[number, number]> = []
    for (let i = 0; i + 1 < sortedLevels.length; i++) bands.push([sortedLevels[i]!, sortedLevels[i + 1]!])
    return { radii: [...radii].sort((a, b) => a - b), bands }
  }
  const faces = kernel.getSubShapes(solid, 'face' as BrepSubShapeType)
  try {
    for (const f of faces) {
      let snap: BrepSurfaceSnapshot | undefined
      try {
        snap = kernel.surfaceData!(f)
      } catch {
        snap = undefined
      }
      if (snap === undefined) continue
      if (snap.kind === 'cylinder') {
        const ax = snap.axis
        const dir = ai === 0 ? ax.x : ai === 1 ? ax.y : ax.z
        if (Math.abs(Math.abs(dir) - 1) < 1e-6) radii.add(round4(snap.radius))
      } else if (snap.kind === 'plane') {
        const n = snap.normal
        const dir = ai === 0 ? n.x : ai === 1 ? n.y : n.z
        if (Math.abs(dir) < 0.999999) continue
        const loc = snap.location
        const coord = ai === 0 ? loc.x : ai === 1 ? loc.y : loc.z
        levels.add(round4(coord + origin[ai]!))
      }
    }
  } finally {
    for (const f of faces) {
      try { kernel.release(f) } catch { /* best-effort */ }
    }
  }
  const sortedLevels = [...levels].sort((a, b) => a - b)
  const bands: Array<[number, number]> = []
  for (let i = 0; i + 1 < sortedLevels.length; i++) bands.push([sortedLevels[i]!, sortedLevels[i + 1]!])
  return { radii: [...radii].sort((a, b) => a - b), bands }
}

/**
 * 取某一局部高度处的截面交线（含 A1 大坐标归一化）。
 *
 * 平面代表点取「包围盒中心在目标平面上的投影」，避免 OCCT 在平面点远离几何时静默
 * 返回空集（与 `api/sections/sections.ts` 的对症取法一致）。
 */
function curvesAtLevel(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  axis: BandAxis,
  origin: Vec3,
  localLevel: number,
  center: Vec3,
  normalize: boolean,
): LevelCurves {
  const { ai } = BAND_AXES[axis]
  const nrm = AXIS_VEC[axis]
  const centerCoord = center[ai]!
  const targetWorld = localLevel - origin[ai]!
  const shift = centerCoord - targetWorld
  const worldPt: BrepVec3 = {
    x: center[0] - shift * nrm.x,
    y: center[1] - shift * nrm.y,
    z: center[2] - shift * nrm.z,
  }
  let target = solid
  let pt: BrepVec3 = worldPt
  if (normalize) {
    target = kernel.translate(solid, -center[0], -center[1], -center[2])
    pt = { x: worldPt.x - center[0], y: worldPt.y - center[1], z: worldPt.z - center[2] }
  }
  let raw: BrepHandle[]
  try {
    raw = kernel.sectionByPlane(target, pt, nrm) ?? []
  } catch (e) {
    if (normalize) {
      try { kernel.release(target) } catch { /* best-effort */ }
    }
    throw e
  }
  const curves = normalize ? raw.map((c) => kernel.translate(c, center[0], center[1], center[2])) : raw
  return {
    curves,
    worldPt,
    nrm,
    release: () => {
      if (normalize) {
        try { kernel.release(target) } catch { /* best-effort */ }
      }
    },
  }
}

function trimClosingDuplicate(pts: Array<[number, number, number]>): Array<[number, number, number]> {
  const out = [...pts]
  while (out.length > 1) {
    const a = out[0]!
    const b = out[out.length - 1]!
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1e-9) break
    out.pop()
  }
  return out
}

/** 有号扫程（度），沿 `ccw` 方向为正；整圆为 ±360。 */
function bandArcSweepDeg(seg: BandArcSegment): number {
  if (seg.ccw) {
    let sw = mod(seg.a2 - seg.a1, 360)
    if (sw < 1e-9) sw += 360
    return sw
  }
  let sw = mod(seg.a1 - seg.a2, 360)
  if (sw < 1e-9) sw += 360
  return -sw
}

const MERGE_TOL = 1e-6

/**
 * 合并同一环中相邻且几何上连续的同类基元（共线 line、共圆同向 arc，含首尾相接）。
 * 这是精确规范化（不是拟合/碎弦回收）：内核可能在圆柱面缝合线处把同一圆弧拆成两段，
 * 合并后与 profiles.json 的"同圆弧段合并"口径一致；不改变任何几何。
 */
function mergeBandSegs(segs: BandSeg[]): BandSeg[] {
  const tryMergePair = (a: BandSeg, b: BandSeg): BandSeg | null => {
    const aEnd = segEnd(a)
    const bStart = segStart(b)
    if (Math.hypot(aEnd[0] - bStart[0], aEnd[1] - bStart[1]) > MERGE_TOL) return null
    if (a.kind === 'line' && b.kind === 'line') {
      const dax = a.x2 - a.x1, day = a.y2 - a.y1
      const dbx = b.x2 - b.x1, dby = b.y2 - b.y1
      const la = Math.hypot(dax, day), lb = Math.hypot(dbx, dby)
      if (la < 1e-12 || lb < 1e-12) return null
      const cross = Math.abs(dax * dby - day * dbx)
      const dot = dax * dbx + day * dby
      if (cross > 1e-9 * la * lb || dot <= 0) return null
      return { kind: 'line', x1: a.x1, y1: a.y1, x2: b.x2, y2: b.y2 }
    }
    if (a.kind === 'arc' && b.kind === 'arc') {
      if (a.ccw !== b.ccw) return null
      if (Math.hypot(a.cx - b.cx, a.cy - b.cy) > MERGE_TOL || Math.abs(a.r - b.r) > MERGE_TOL) return null
      const n = Math.round((a.a2 - b.a1) / 360)
      const alignedB = b.a1 + 360 * n
      if (Math.abs(alignedB - a.a2) > 1e-4) return null
      const total = bandArcSweepDeg(a) + bandArcSweepDeg(b)
      if (Math.abs(total) > 360 + 1e-4) return null
      const a2 = Math.abs(total) > 360 - MERGE_TOL ? a.a1 + Math.sign(total) * 360 : b.a2 + 360 * n
      return { kind: 'arc', cx: a.cx, cy: a.cy, r: a.r, a1: a.a1, a2, ccw: a.ccw, a1Rad: toRadians(a.a1), a2Rad: toRadians(a2) }
    }
    return null
  }
  let out = [...segs]
  let changed = true
  let guard = 0
  while (changed && out.length > 1 && guard++ < 10000) {
    changed = false
    for (let i = 0; i + 1 < out.length; i++) {
      const m = tryMergePair(out[i]!, out[i + 1]!)
      if (m) {
        out.splice(i, 2, m)
        changed = true
        break
      }
    }
    if (changed) continue
    const wrap = tryMergePair(out[out.length - 1]!, out[0]!)
    if (wrap) {
      out = [wrap, ...out.slice(1, out.length - 1)]
      changed = true
    }
  }
  return out
}

/** `SectionSegment`（sections 契约，度）→ `BandSeg`（profiles.json 同构，度）。 */
function toBandSeg(seg: SectionSegment): BandSeg {
  if (seg.kind === 'line') {
    return { kind: 'line', x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2 }
  }
  if (seg.kind === 'arc') {
    return { kind: 'arc', cx: seg.cx, cy: seg.cy, r: seg.r, a1: seg.startDeg, a2: seg.endDeg, ccw: seg.ccw, a1Rad: seg.startRad, a2Rad: seg.endRad }
  }
  return { kind: 'other', curve: seg.curve, x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2 }
}

/** 精确基元环的 Green 有号面积（弧按扫程展开；角度字段为度，内部转弧度）。 */
function ringGreenArea(segs: BandSeg[]): number {
  let s = 0
  for (const t of segs) {
    if (t.kind === 'line' || t.kind === 'other') {
      s += 0.5 * (t.x1 * t.y2 - t.x2 * t.y1)
      continue
    }
    const cx = t.cx
    const cy = t.cy
    const r = t.r
    const a1 = toRadians(t.a1)
    const a2 = toRadians(t.a2)
    let t1: number
    if (t.ccw) {
      let sweep = mod(a2 - a1, TAU)
      if (sweep < 1e-9) sweep += TAU
      t1 = a1 + sweep
    } else {
      let sweep = mod(a1 - a2, TAU)
      if (sweep < 1e-9) sweep += TAU
      t1 = a1 - sweep
    }
    s += 0.5 * (r * r * (t1 - a1) + cx * r * (Math.sin(t1) - Math.sin(a1)) + cy * r * (Math.cos(a1) - Math.cos(t1)))
  }
  return s
}

function flipBandSeg(seg: BandSeg): BandSeg {
  if (seg.kind === 'line') {
    const out: BandLineSegment = { kind: 'line', x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1 }
    return out
  }
  if (seg.kind === 'arc') {
    const out: BandArcSegment = { kind: 'arc', cx: seg.cx, cy: seg.cy, r: seg.r, a1: seg.a2, a2: seg.a1, ccw: !seg.ccw, a1Rad: seg.a2Rad, a2Rad: seg.a1Rad }
    return out
  }
  const out: BandOtherSegment = { kind: 'other', curve: seg.curve, x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1 }
  return out
}

function reverseBandSegs(segs: BandSeg[]): BandSeg[] {
  const out: BandSeg[] = []
  for (let i = segs.length - 1; i >= 0; i--) out.push(flipBandSeg(segs[i]!))
  return out
}

function segStart(seg: BandSeg): Point2 {
  if (seg.kind === 'arc') {
    const a = toRadians(seg.a1)
    return [seg.cx + seg.r * Math.cos(a), seg.cy + seg.r * Math.sin(a)]
  }
  return [seg.x1, seg.y1]
}

function segEnd(seg: BandSeg): Point2 {
  if (seg.kind === 'arc') {
    const a = toRadians(seg.a2)
    return [seg.cx + seg.r * Math.cos(a), seg.cy + seg.r * Math.sin(a)]
  }
  return [seg.x2, seg.y2]
}

/** 旋转段循环序到"段起点中字典序最小者"开头。 */
function rotateSegsToCanonicalStart(segs: BandSeg[]): BandSeg[] {
  if (segs.length <= 1) return segs
  let best = 0
  let bp = segStart(segs[0]!)
  for (let i = 1; i < segs.length; i++) {
    const p = segStart(segs[i]!)
    if (p[0] < bp[0] || (p[0] === bp[0] && p[1] < bp[1])) {
      best = i
      bp = p
    }
  }
  return best === 0 ? segs : [...segs.slice(best), ...segs.slice(0, best)]
}

/** 环是否闭合；返回首个断开处索引（-1 表示闭合）。 */
function segsClosed(segs: BandSeg[], tol = 1e-6): { ok: boolean; bad: number } {
  if (segs.length === 0) return { ok: true, bad: -1 }
  for (let k = 0; k < segs.length; k++) {
    const end = segEnd(segs[k]!)
    const start = segStart(segs[(k + 1) % segs.length]!)
    if (Math.hypot(end[0] - start[0], end[1] - start[1]) > tol) return { ok: false, bad: k }
  }
  return { ok: true, bad: -1 }
}

interface RawLoop {
  pts2: Point2[]
  segs: BandSeg[]
  polyArea: number
  exactArea: number
}

/** 原生宿主批量取截面边的 curveData（line/circle），一次跨桥拿回整层曲线参数。 */
function nativeCurveSnapshots(handles: BrepHandle[]): Map<BrepHandle, BrepCurveSnapshot> | undefined {
  if (handles.length === 0) return undefined
  const bridge = (globalThis as any).__nativeOcctBridge
  if (!bridge || typeof bridge.fastCurveDataManyBase64 !== 'function') return undefined
  try {
    const b64 = bridge.fastCurveDataManyBase64(handles.join(','))
    if (typeof b64 !== 'string' || b64.length === 0) return undefined
    const decode = (globalThis as any).__faijsBase64ToBytes
    const bytes: Uint8Array =
      typeof decode === 'function'
        ? decode(b64)
        : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let pos = 0
    const readU8 = () => bytes[pos++]!
    const readU32 = () => {
      const v = dv.getUint32(pos, true)
      pos += 4
      return v
    }
    const readF64 = () => {
      const v = dv.getFloat64(pos, true)
      pos += 8
      return v
    }
    if (readU32() !== 0x56435042) return undefined
    const count = readU32()
    if (count !== handles.length) return undefined
    const dec = new TextDecoder()
    const out = new Map<BrepHandle, BrepCurveSnapshot>()
    for (let i = 0; i < count; i++) {
      const status = readU8()
      if (status !== 1) continue
      const klen = readU32()
      const kind = dec.decode(bytes.subarray(pos, pos + klen))
      pos += klen
      const first = readF64()
      const last = readF64()
      const np = readU32()
      const p = new Array<number>(np)
      for (let k = 0; k < np; k++) p[k] = readF64()
      let snap: BrepCurveSnapshot | undefined
      if (kind === 'line' && np >= 6) {
        snap = {
          kind: 'line',
          point: { x: p[0]!, y: p[1]!, z: p[2]! },
          direction: { x: p[3]!, y: p[4]!, z: p[5]! },
          first,
          last,
        }
      } else if (kind === 'circle' && np >= 10) {
        snap = {
          kind: 'circle',
          center: { x: p[0]!, y: p[1]!, z: p[2]! },
          axis: { x: p[3]!, y: p[4]!, z: p[5]! },
          xDirection: { x: p[6]!, y: p[7]!, z: p[8]! },
          radius: p[9]!,
          first,
          last,
        }
      }
      if (snap !== undefined) out.set(handles[i]!, snap)
    }
    return out
  } catch {
    return undefined
  }
}

/**
 * 采样截面边：line / circle 直接由 `curveData` 解析参数构造折线端点（圆弧按弦高容差
 * 解析采样），并缓存曲线信息供 `loopSegments` 复用；其它曲线回退内核 wireframe。
 */
function sampleEdgeFast(
  kernel: BrepEngineApi,
  handle: BrepHandle,
  deflection: number,
  cache: Map<BrepHandle, LoopCurveInfo>,
  preSnap?: BrepCurveSnapshot,
): SectionEdge {
  let snap: BrepCurveSnapshot | undefined = preSnap
  if (snap === undefined) {
    try {
      snap = kernel.curveData?.(handle)
    } catch {
      snap = undefined
    }
  }
  if (
    snap !== undefined &&
    (snap.kind === 'line' || snap.kind === 'circle') &&
    Number.isFinite(snap.first) &&
    Number.isFinite(snap.last)
  ) {
    const range = { first: snap.first, last: snap.last }
    if (snap.kind === 'line') {
      const p = snap.point
      const d = snap.direction
      const pFirst: BrepVec3 = {
        x: p.x + d.x * range.first,
        y: p.y + d.y * range.first,
        z: p.z + d.z * range.first,
      }
      const pLast: BrepVec3 = {
        x: p.x + d.x * range.last,
        y: p.y + d.y * range.last,
        z: p.z + d.z * range.last,
      }
      if (
        Number.isFinite(pFirst.x) && Number.isFinite(pFirst.y) && Number.isFinite(pFirst.z) &&
        Number.isFinite(pLast.x) && Number.isFinite(pLast.y) && Number.isFinite(pLast.z)
      ) {
        cache.set(handle, { snap, range, pFirst, pLast })
        const start: [number, number, number] = [pFirst.x, pFirst.y, pFirst.z]
        const end: [number, number, number] = [pLast.x, pLast.y, pLast.z]
        return { handle, points: [...start, ...end], start, end }
      }
    } else {
      const c = snap.center
      const ax = snap.axis
      const xd = snap.xDirection
      const r = snap.radius
      const al = Math.hypot(ax.x, ax.y, ax.z)
      const xl = Math.hypot(xd.x, xd.y, xd.z)
      const delta = snap.last - snap.first
      if (al > 0 && xl > 0 && Number.isFinite(r) && r > 0 && delta !== 0 && Math.abs(delta) <= TAU + 1e-6) {
        const a: [number, number, number] = [ax.x / al, ax.y / al, ax.z / al]
        let x: [number, number, number] = [xd.x / xl, xd.y / xl, xd.z / xl]
        const axDot = x[0] * a[0] + x[1] * a[1] + x[2] * a[2]
        x = [x[0] - axDot * a[0], x[1] - axDot * a[1], x[2] - axDot * a[2]]
        const xn = Math.hypot(x[0], x[1], x[2])
        if (xn > 1e-12) {
          x = [x[0] / xn, x[1] / xn, x[2] / xn]
          const y: [number, number, number] = [
            a[1] * x[2] - a[2] * x[1],
            a[2] * x[0] - a[0] * x[2],
            a[0] * x[1] - a[1] * x[0],
          ]
          const pointAt = (t: number): [number, number, number] => {
            const ct = Math.cos(t)
            const st = Math.sin(t)
            return [
              c.x + r * (ct * x[0] + st * y[0]),
              c.y + r * (ct * x[1] + st * y[1]),
              c.z + r * (ct * x[2] + st * y[2]),
            ]
          }
          const pFirst = pointAt(snap.first)
          const pLast = pointAt(snap.last)
          if (
            pFirst.every(Number.isFinite) && pLast.every(Number.isFinite)
          ) {
            const start: [number, number, number] = pFirst
            const end: [number, number, number] = pLast
            cache.set(handle, {
              snap,
              range,
              pFirst: { x: pFirst[0], y: pFirst[1], z: pFirst[2] },
              pLast: { x: pLast[0], y: pLast[1], z: pLast[2] },
            })
            const step = r > deflection ? 2 * Math.acos(Math.max(-1, Math.min(1, 1 - deflection / r))) : Math.PI / 2
            const n = Math.max(1, Math.min(1440, Math.ceil(Math.abs(delta) / Math.max(step, 1e-4))))
            const points: number[] = [...start]
            for (let i = 1; i < n; i++) points.push(...pointAt(snap.first + (delta * i) / n))
            points.push(...end)
            return { handle, points, start, end }
          }
        }
      }
    }
  }
  return sampleEdge(kernel, handle, deflection)
}

/** bandProfiles 专用穿环：与 chainLoops 同贪心顺序，但不为反向边调用内核 reverseShape（下游只用 edgeRuns）。 */
function chainLoopsBand(edges: SectionEdge[]): Loop[] {
  const used = edges.map(() => false)
  const loops: Loop[] = []
  let openEnd: [number, number, number] | undefined
  for (let seed = 0; seed < edges.length; seed++) {
    if (used[seed]) continue
    used[seed] = true
    const first = edges[seed]!
    const runs = [{ handle: first.handle, reversed: false, start: first.start }]
    const points: [number, number, number][] = []
    for (let i = 0; i + 2 < first.points.length; i += 3) {
      points.push([first.points[i] ?? 0, first.points[i + 1] ?? 0, first.points[i + 2] ?? 0])
    }
    const loopStart = first.start
    let cursor = first.end
    let guard = 0
    while (Math.hypot(cursor[0] - loopStart[0], cursor[1] - loopStart[1], cursor[2] - loopStart[2]) > 1e-6) {
      if (++guard > edges.length + 1) break
      const next = edges.findIndex(
        (e, i) =>
          !used[i] &&
          (Math.hypot(e.start[0] - cursor[0], e.start[1] - cursor[1], e.start[2] - cursor[2]) <= 1e-6 ||
            Math.hypot(e.end[0] - cursor[0], e.end[1] - cursor[1], e.end[2] - cursor[2]) <= 1e-6),
      )
      if (next < 0) break
      const seg = edges[next]!
      used[next] = true
      const reversed =
        Math.hypot(seg.end[0] - cursor[0], seg.end[1] - cursor[1], seg.end[2] - cursor[2]) <= 1e-6
      runs.push({ handle: seg.handle, reversed, start: reversed ? seg.end : seg.start })
      const seq: [number, number, number][] = []
      for (let i = 0; i + 2 < seg.points.length; i += 3) {
        seq.push([seg.points[i] ?? 0, seg.points[i + 1] ?? 0, seg.points[i + 2] ?? 0])
      }
      if (reversed) seq.reverse()
      points.push(...seq.slice(1))
      cursor = reversed ? seg.start : seg.end
    }
    if (Math.hypot(cursor[0] - loopStart[0], cursor[1] - loopStart[1], cursor[2] - loopStart[2]) > 1e-6) {
      openEnd ??= cursor
      continue
    }
    loops.push({
      edges: runs.map((r) => r.handle),
      points,
      signedArea: 0,
      edgeRuns: runs,
    })
  }
  if (openEnd !== undefined) {
    throw faijsError(
      'E_BAND_PROFILES_OPEN_CHAIN',
      `section edge chain is open: ${edges.length} edge(s) could not be closed into a loop ` +
        `(stuck at [${openEnd.map((v) => v.toFixed(3)).join(', ')}])`,
      { hint: '截面交线不闭合（平面与体相切或半开），请检查轴与模型是否为闭合实体。' },
    )
  }
  return loops
}

/**
 * 抽一层截面的原始环（2D 局部坐标 + 精确段）。无交线返回空数组。
 * @throws E_BAND_PROFILES_OPEN_CHAIN 交线无法穿成闭合环
 */
function extractLoopsAtLevel(
  kernel: BrepEngineApi,
  axis: BandAxis,
  origin: Vec3,
  curves: BrepHandle[],
  warn?: (msg: string) => void,
): RawLoop[] {
  if (curves.length === 0) return []
  const { iu, iv } = BAND_AXES[axis]
  const basis = BAND_BASIS[axis]
  const ctxNormal: Vec3 = [
    basis.u[1] * basis.v[2] - basis.u[2] * basis.v[1],
    basis.u[2] * basis.v[0] - basis.u[0] * basis.v[2],
    basis.u[0] * basis.v[1] - basis.u[1] * basis.v[0],
  ]
  const ctx = { point: [-origin[0], -origin[1], -origin[2]] as Vec3, normal: ctxNormal, u: basis.u, v: basis.v }
  const { edgeHandles } = collectSectionEdges(kernel, curves)
  const curveCache = new Map<BrepHandle, LoopCurveInfo>()
  const batchSnaps = nativeCurveSnapshots(edgeHandles)
  const edges = edgeHandles.map((e) => sampleEdgeFast(kernel, e, SECTION_SAMPLE_TOL, curveCache, batchSnaps?.get(e)))
  let loops
  try {
    loops = chainLoopsBand(edges)
  } catch (e) {
    throw faijsError('E_BAND_PROFILES_OPEN_CHAIN', `bandProfiles: section edge chain is open (${(e as Error).message})`, {
      hint: '截面交线不闭合（平面与体相切或半开），请检查轴与模型是否为闭合实体。',
    })
  }
  const out: RawLoop[] = []
  for (const loop of loops) {
    const pts3 = trimClosingDuplicate(loop.points)
    const pts2: Point2[] = pts3.map((p) => [p[iu] + origin[iu]!, p[iv] + origin[iv]!] as Point2)
    if (pts2.length < 3) continue
    const segsRaw = loopSegments(kernel, loop, ctx, curveCache)
    if (!segsRaw || segsRaw.length === 0) {
      warn?.('segment extraction returned no segments for a loop')
      continue
    }
    const segs = mergeBandSegs(segsRaw.map(toBandSeg))
    out.push({ pts2, segs, polyArea: signedArea2D(pts2), exactArea: ringGreenArea(segs) })
  }
  return out
}

/** 仅用折线环计算净面积（内核缝面失败时的诚实降级，与 cad.sections 口径一致）。 */
function polygonalNetArea(loops: RawLoop[]): number {
  if (loops.length === 0) return 0
  const order = loops.map((_, i) => i).sort((a, b) => Math.abs(loops[b]!.polyArea) - Math.abs(loops[a]!.polyArea))
  const outer: number[] = []
  const parent = new Map<number, number>()
  for (const i of order) {
    const probe = loops[i]!.pts2[0]!
    let owner = -1
    let ownerArea = Infinity
    for (const o of outer) {
      if (!pointInPolygon2D(probe, loops[o]!.pts2)) continue
      const a = Math.abs(loops[o]!.polyArea)
      if (a < ownerArea) {
        ownerArea = a
        owner = o
      }
    }
    if (owner < 0) outer.push(i)
    else parent.set(i, owner)
  }
  let net = 0
  for (const i of order) {
    const a = Math.abs(loops[i]!.polyArea)
    net += parent.has(i) ? -a : a
  }
  return net
}

interface SectionMeasurement {
  area: number
  areaExact: boolean
}

/** 一层截面的内核面积（缝平面面 → getSurfaceArea；失败退回折线净面积并标非精确）。 */
function measureSectionArea(
  kernel: BrepEngineApi,
  axis: BandAxis,
  origin: Vec3,
  curves: BrepHandle[],
  worldPt: BrepVec3,
  nrm: BrepVec3,
): SectionMeasurement {
  if (curves.length === 0) return { area: 0, areaExact: true }
  try {
    let preEdges: SectionEdge[] | undefined
    try {
      const { edgeHandles } = collectSectionEdges(kernel, curves)
      const cache = new Map<BrepHandle, LoopCurveInfo>()
      const batch = nativeCurveSnapshots(edgeHandles)
      preEdges = edgeHandles.map((e) => sampleEdgeFast(kernel, e, SECTION_SAMPLE_TOL, cache, batch?.get(e)))
    } catch {
      preEdges = undefined
    }
    const face = buildSectionFace(kernel, curves, worldPt, nrm, preEdges)
    try {
      return { area: kernel.getSurfaceArea(face), areaExact: true }
    } finally {
      try { kernel.release(face) } catch { /* best-effort */ }
    }
  } catch {
    // 缝面失败：用折线净面积（与 cad.sections 的降级口径一致），并显式标不精确。
    let area: number
    try {
      const loops = extractLoopsAtLevel(kernel, axis, origin, curves)
      area = polygonalNetArea(loops)
    } catch {
      area = 0
    }
    return { area, areaExact: false }
  }
}

/** 把一层原始环装配成岛（外环 CCW 正面积、孔环 CW 负面积、起点字典序最小、岛按面积降序）。 */
function buildIslands(
  loops: RawLoop[],
  bandIndex: number,
  warnings: string[],
): BandProfileIsland[] {
  const items = loops.filter((l) => Math.abs(l.exactArea) > 0 && l.pts2.length >= 3)
  if (items.length === 0) return []
  const order = items.map((_, i) => i).sort((a, b) => Math.abs(items[b]!.exactArea) - Math.abs(items[a]!.exactArea))
  // Nesting parity: depth 0 = outer, depth 1 = hole of that outer, depth 2 = separate
  // island floating inside that hole (even depths are always material outer rings).
  const parentOf = new Map<number, number>()
  for (const i of order) {
    const probe = items[i]!.pts2[0]!
    let owner = -1
    let ownerArea = Infinity
    for (const o of order) {
      if (o === i) continue
      const oa = Math.abs(items[o]!.exactArea)
      const ia = Math.abs(items[i]!.exactArea)
      if (oa <= ia) continue
      if (!pointInPolygon2D(probe, items[o]!.pts2)) continue
      if (oa < ownerArea) {
        ownerArea = oa
        owner = o
      }
    }
    if (owner >= 0) parentOf.set(i, owner)
  }
  const depthOf = (i: number): number => {
    let d = 0
    let cur: number | undefined = parentOf.get(i)
    while (cur !== undefined) {
      d++
      cur = parentOf.get(cur)
    }
    return d
  }
  const outerOf = order.filter((i) => depthOf(i) % 2 === 0)

  const orientRing = (loop: RawLoop, wantPositive: boolean): { segs: BandSeg[]; area: number } => {
    let segs = loop.segs
    let area = loop.exactArea
    if ((area > 0) !== wantPositive) {
      segs = reverseBandSegs(segs)
      area = -area
    }
    return { segs: rotateSegsToCanonicalStart(segs), area }
  }

  const islands: BandProfileIsland[] = []
  for (const o of outerOf) {
    const outer = orientRing(items[o]!, true)
    const closed = segsClosed(outer.segs)
    const islandIndex = islands.length
    if (!closed.ok) {
      warnings.push(`band ${bandIndex} island ${islandIndex} outer not closed at seg ${closed.bad}`)
    }
    const holeLoops = order.filter((i) => parentOf.get(i) === o)
    // holes sorted by |area| descending for a deterministic order
    holeLoops.sort((a, b) => Math.abs(items[b]!.exactArea) - Math.abs(items[a]!.exactArea))
    const holes: BandSeg[][] = []
    let holeArea = 0
    for (const h of holeLoops) {
      const ring = orientRing(items[h]!, false)
      if (Math.abs(ring.area) < 1e-6) continue
      holes.push(ring.segs)
      holeArea += Math.abs(ring.area)
    }
    const area = Math.abs(outer.area) - holeArea
    if (area < 1e-6) continue
    islands.push({ area, areaExact: true, outer: outer.segs, holes })
  }
  islands.sort((a, b) => b.area - a.area)
  return islands
}

function pyNum(v: number | null | undefined): string {
  return v === null || v === undefined ? '-' : String(v)
}

/**
 * 沿主轴分段提取 band 精确截面轮廓（`section_profiles.py` 的 faijs / web 版本）。
 *
 * 内核在每个 band 中截面直接 `sectionByPlane`，交线经 `curveData` 变成精确
 * line / arc / other 段（角度为**度**），穿环与分岛复用 `section-face.ts`；面积用
 * Green 公式解析计算，并对每个 band 在 `checkLevels` 处调用内核 `getSurfaceArea`
 * 做恒定截面自检（`band_checks`）。
 *
 * @group 创建
 * @inputs 1
 * @async false
 * @qual ok
 * @name bandProfiles
 * @note 返回纯数据（非 Shape），所以是普通函数形态。输出与 Python `profiles.json`
 *       字段同构：`{ v, unit, angleUnit, plane, axis, origin, radii, bands, islands,
 *       band_checks, warnings }`。`angleUnit` 恒为 `'deg'`：`arc.a1/a2` 是**度**（不再是
 *       弧度，字段名沿用 profiles.json）；`plane.u/v` 显式给出（axis y 的 v=+Z，与
 *       `cad.sections` 的 v=-Z 不同）。引擎无 `curveData` / `surfaceData` 时直接报
 *       `E_BAND_PROFILES_NO_CURVE_DATA` / `E_BAND_PROFILES_NO_SURFACE_DATA`，不退回
 *       折线拟合（无回退原则）。`bands` 由主轴法向平面（端帽/台阶面）的局部高度得出；
 *       `radii` 为轴向平行圆柱半径词表；`islands` 按面积降序，环起点归一到 `(u,v)`
 *       字典序最小段起点、外环 CCW / 孔环 CW。`band_checks` 每 band 在
 *       `checkLevels`（缺省 [0.25, 0.5, 0.75]）处用内核面积判断 `constantCrossSection`。
 * @returns BandProfileSet 纯数据（及字段说明）。
 * @param shape - 目标实体（必须有 BREP 句柄）。type:Shape required:true
 * @param opts.axis - 棱柱主轴 `'x' | 'y' | 'z'`（必填）。type:string required:true
 * @param opts.origin - 局部原点偏移 `[x,y,z]`（local = world + origin）；缺省 [0,0,0]。type:Vec3 required:false
 * @param opts.areaTol - band 恒定截面相对面积容差；缺省 1e-4。type:number required:false
 * @param opts.checkLevels - band 内检查位比例数组；缺省 [0.25, 0.5, 0.75]。type:number[] required:false
 * @example
 * const bp = cad.bandProfiles(part, { axis: 'y', origin: [57.5, 160, 647.5] })
 * console.log(bp.bands, bp.islands['0'][0].area, bp.band_checks[0].constantCrossSection)
 */
export function bandProfiles(shape: Shape, opts: BandProfilesOptions): BandProfileSet {
  const __t0 = Date.now()
  const __prof: Record<string, number> = { axisInfo: 0, loopsSection: 0, loopsExtract: 0, loopsBuild: 0, loopsMeasure: 0, checksSection: 0, checksMeasure: 0, bands: 0, levels: 0 }
  if (!opts || typeof opts !== 'object') {
    throw faijsError('E_BAND_PROFILES_BAD_INPUT', 'bandProfiles requires an options object with `axis`', { hint: 'bandProfiles 的 checkLevels 必须是 [0,1] 内的非空有限数字数组。' })
  }
  const axis = bandAxisOf(opts.axis)
  const origin = checkOrigin(opts.origin)
  const areaTol = typeof opts.areaTol === 'number' && Number.isFinite(opts.areaTol) && opts.areaTol >= 0
    ? opts.areaTol
    : DEFAULT_AREA_TOL
  const checkLevels = checkCheckLevels(opts.checkLevels)
  const solid = brepOf(shape) as BrepHandle | undefined
  if (solid === undefined) {
    throw faijsError('E_BAND_PROFILES_BAD_INPUT', 'bandProfiles requires a BREP shape (mesh-only input has no handle)', {
      hint: '先把 STEP/STL 导入为 BREP 实体（cad.import_step / cad.import_brep），网格请走 cad_mesh 侧工具。',
    })
  }
  const kernel = getBrepApi()
  requireKernelCapabilities(kernel)

  const { radii, bands } = readAxisInfo(kernel, solid, axis, origin)
  __prof.axisInfo = Date.now() - __t0
  __prof.bands = bands.length
  const plane = BAND_BASIS[axis]

  const bb = kernel.getBoundingBox(solid)
  const center: Vec3 = [(bb.xmin + bb.xmax) / 2, (bb.ymin + bb.ymax) / 2, (bb.zmin + bb.zmax) / 2]
  const normalize = Math.hypot(center[0], center[1], center[2]) > COORD_NORMALIZATION_THRESHOLD

  const report: BandProfileSet = {
    v: 1,
    unit: 'mm',
    angleUnit: 'deg',
    plane: { u: [plane.u[0], plane.u[1], plane.u[2]], v: [plane.v[0], plane.v[1], plane.v[2]] },
    axis,
    origin: [origin[0], origin[1], origin[2]],
    radii,
    bands,
    islands: {},
    band_checks: [],
    warnings: [],
  }

  // ── band 岛：每个 band 中截面 ──
  const midMeasure = new Map<number, SectionMeasurement>()
  for (let bi = 0; bi < bands.length; bi++) {
    const [y0, y1] = bands[bi]!
    const ym = 0.5 * (y0 + y1)
    const __ta = Date.now()
    const extracted = curvesAtLevel(kernel, solid, axis, origin, ym, center, normalize)
    __prof.loopsSection += Date.now() - __ta
    try {
      const __tb = Date.now()
      const loops = extractLoopsAtLevel(kernel, axis, origin, extracted.curves, (msg) => report.warnings.push(`band ${bi}: ${msg}`))
      __prof.loopsExtract += Date.now() - __tb
      const __tc = Date.now()
      const islands = buildIslands(loops, bi, report.warnings)
      __prof.loopsBuild += Date.now() - __tc
      const analytic = islands.reduce((s, isl) => s + isl.area, 0)
      // 解析面积与内核缝面面积校核（仅作告警，不改写解析面积）。
      const __td = Date.now()
      const meas = measureSectionArea(kernel, axis, origin, extracted.curves, extracted.worldPt, extracted.nrm)
      midMeasure.set(round12(ym), meas)
      __prof.loopsMeasure += Date.now() - __td
      if (meas.areaExact && meas.area > 1e-6) {
        const rel = Math.abs(analytic - meas.area) / Math.max(Math.abs(meas.area), 1e-12)
        if (rel > Math.max(areaTol, 1e-6)) {
          report.warnings.push(
            `band ${bi}: analytic area ${analytic.toFixed(6)} differs from kernel area ${meas.area.toFixed(6)} (rel=${rel.toExponential(2)})`,
          )
        }
      }
      report.islands[String(bi)] = islands
    } finally {
      extracted.release()
    }
  }

  // ── band_checks：每个 band 在 checkLevels 处取内核截面面积 ──
  if (bands.length > 0) {
    const levelsByBand = bands.map(([y0, y1]) => checkLevels.map((f) => y0 + f * (y1 - y0)))
    const uniq = [...new Set(levelsByBand.flat().map(round12))].sort((a, b) => a - b)
    const areaByKey = new Map<number, SectionMeasurement>()
    for (const level of uniq) {
      const key = round12(level)
      const cachedMid = midMeasure.get(key)
      if (cachedMid !== undefined) {
        areaByKey.set(key, cachedMid)
        continue
      }
      __prof.levels++
      const __ta = Date.now()
      const extracted = curvesAtLevel(kernel, solid, axis, origin, key, center, normalize)
      __prof.checksSection += Date.now() - __ta
      try {
        const __tb = Date.now()
        areaByKey.set(key, measureSectionArea(kernel, axis, origin, extracted.curves, extracted.worldPt, extracted.nrm))
        __prof.checksMeasure += Date.now() - __tb
      } finally {
        extracted.release()
      }
    }
    for (let bi = 0; bi < bands.length; bi++) {
      const [y0, y1] = bands[bi]!
      const lv = levelsByBand[bi]!
      const items = lv.map((v) => areaByKey.get(round12(v))!)
      const areas = items.map((it) => it.area)
      const exact = items.map((it) => it.areaExact)
      const reasons: string[] = []
      const maxArea = Math.max(...areas)
      const minArea = Math.min(...areas)
      let constant: boolean | 'unverified'
      let maxRel: number
      if (!exact.every(Boolean)) {
        constant = 'unverified'
        reasons.push('area-not-exact')
        maxRel = (maxArea - minArea) / Math.max(maxArea, 1e-12)
      } else if (maxArea <= 1e-9) {
        constant = false
        maxRel = 0
        reasons.push('empty-band')
      } else {
        maxRel = (maxArea - minArea) / Math.max(maxArea, 1e-12)
        constant = maxRel <= areaTol
      }
      const ck: BandCheck = {
        band: bi,
        range: [y0, y1],
        method: 'kernel',
        levels: lv,
        areas,
        areaExact: exact,
        constantCrossSection: constant,
        maxRel,
        reasons,
      }
      report.band_checks.push(ck)
    }
    for (const ck of report.band_checks) {
      if (ck.constantCrossSection !== true) {
        const maxrel = Number.isFinite(ck.maxRel) ? String(Number(ck.maxRel.toPrecision(6))) : '-'
        report.warnings.push(
          `band ${ck.band} [${pyNum(ck.range[0])},${pyNum(ck.range[1])}]: constantCrossSection=${String(ck.constantCrossSection)} maxRel=${maxrel} reasons=${ck.reasons.join(',')}`,
        )
      }
    }
  }

  __prof.total = Date.now() - __t0
  return report
}