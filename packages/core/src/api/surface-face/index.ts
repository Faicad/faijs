/**
 * api surface-face — 曲面与面构造族（S4，平台 op engines:['occt']）
 *
 * @platform occt — 本目录 import occt-kernel：各 op 直调 occt 原生面/曲面构造与查询
 * 方法（`makeFaceOnSurface` / `makeNonPlanarFace` / `makeSolid` / `reverseSurfaceU` /
 * `outerWire`，occt-wasm 原生有）。这些原生方法**不在** L1 契约 `BrepEngineApi` 里
 * （L1 只有 `makeFace`（仅平面）与 `getSubShapes` 等子集，见 brep/engine/primitives.ts）
 * ⇒ 全族平台 op：defineOp 声明 `engines: ['occt']`（D11）。
 *
 * 方案落点：docs/plans/2026-10-07-occt-wasm-op-enablement-plan.md §3.4.2。
 * 与既有 op 的边界（§4.5 去重表）：
 * - `makeSolid` vs `sewAndSolidify` / `compound`：前者输入是**已闭合的壳**，直接升为
 *   实体；后两者分别走「面 → 缝合 → 固化」链 / 聚合；
 * - `nonPlanarFace` vs L1 `makeFace`：后者只处理平面 wire，前者接受非平面 wire；
 * - `outerWire`（取面外环）vs `offset2d`（偏置）：纯查询 vs 几何构造。
 *
 * 产物形态：面/实体经 `fromBrep` 收养；wire（outerWire 产物）经 `fromBrepCurve`
 * 登记，运行期 kind 由句柄解析为 `'wire'` / `'edge'`（同 offset2d 口径）。
 */

import type { Shape, Vec3 } from '../../shape/types'
import type { BrepHandle } from '../../brep/engine/types'
import { solidToShape } from '../../brep/brep-ops'
import { getBrepApi } from '../../brep/handle-bridge'
import { brepOf, fromBrepCurve, fromBrepFace, isShape } from '../../shape'
import { defineOp } from '../../sdk'
import type { Provenance } from '../../topology/naming/lineage'
import { getOcctKernel } from '../../occt-kernel/occtKernel'
import type {
  FillSurfaceBoundary as KernelFillSurfaceBoundary,
  FillSurfaceOptions as KernelFillSurfaceOptions,
} from 'occt-wasm'
import { assertClosedBrepWire } from '../internal/contour-closure'
import { FaijsError, faijsError } from '../faijs-error'

/** 输入 Shape → 内核句柄（无 BREP 槽报错）。判空用 undefined 比较：句柄可为 0。 */
function handleOf(shape: Shape, op: string, which: string): BrepHandle {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) {
    throw new FaijsError(`E_${op.toUpperCase()}_NO_BREP`, `E_${op.toUpperCase()}_NO_BREP: ${op} requires a BREP handle for ${which} (mesh-only shape has none)`, { hint: '该曲面 op 需要 BREP 句柄（which）：传 cad 建模生成的几何形状。' })
  }
  return h
}

// ─────────────────────────────────────────────────────────────────────────────
// faceOnSurface — 在已有面上建面（宿主面 + 曲面上的闭合 wire）
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 makeFaceOnSurface。 */
function faceOnSurfaceBrep(hostFace: Shape, wire: Shape): Shape {
  if (!hostFace || !wire) {
    throw faijsError('E_FACEONSURFACE_MISSING_ARG', 'faceOnSurface requires a host face and a boundary wire', { hint: 'faceOnSurface 同时需要宿主面和边界 wire：请补齐两个实参。' })
  }
  const fh = handleOf(hostFace, 'faceOnSurface', 'host face')
  const wh = handleOf(wire, 'faceOnSurface', 'boundary wire')
  assertClosedBrepWire(getBrepApi(), wh, 'faceOnSurface', 'boundary wire')
  const handle = getOcctKernel().makeFaceOnSurface(fh as never, wh as never) as unknown as BrepHandle
  return fromBrepFace(solidToShape(getBrepApi(), handle), { solid: handle })
}

/**
 * 在已有曲面上建面：以宿主面（承载曲面）为底，用曲面上的闭合 wire 圈出新面。
 * @group 创建
 * @inputs 2
 * @async false
 * @qual ok
 * @name faceOnSurface
 * @note 平台 op：仅 occt 引擎（原生 makeFaceOnSurface，L1 契约无对应成员）。
 *       非 occt 引擎执行前报错；brep_mock 不拦截。
 * @returns Shape 新建的面。
 * @param hostFace - 宿主面（承载曲面）。type:Shape required:true
 * @param wire - 曲面上的闭合边界 wire。type:Shape required:true
 * @example
 * const f = cad.faceOnSurface(cylFace, boundaryWire)
 */
export const faceOnSurface = defineOp({
  name: 'faceOnSurface',
  brep(hostFace: Shape, wire: Shape) {
    return faceOnSurfaceBrep(hostFace, wire)
  },
  engines: ['occt'],
  naming: {
    kind: 'unmodeled',
    reason: 'face built on a host surface has no source-derived face role vocabulary',
  } as Provenance,

  paramDims: {},
})

// ─────────────────────────────────────────────────────────────────────────────
// nonPlanarFace — 非平面 wire → 面（L1 makeFace 只处理平面）
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 makeNonPlanarFace。 */
function nonPlanarFaceBrep(wire: Shape): Shape {
  if (!wire) {
    throw faijsError('E_NONPLANARFACE_NO_WIRE', 'nonPlanarFace requires a boundary wire', { hint: 'nonPlanarFace 需要一条边界 wire：请传入闭合线框。' })
  }
  const wh = handleOf(wire, 'nonPlanarFace', 'boundary wire')
  assertClosedBrepWire(getBrepApi(), wh, 'nonPlanarFace', 'boundary wire')
  const handle = getOcctKernel().makeNonPlanarFace(wh as never) as unknown as BrepHandle
  return fromBrepFace(solidToShape(getBrepApi(), handle), { solid: handle })
}

/**
 * 由非平面闭合 wire 构造面（L1 `makeFace` 只处理平面 wire；本 op 补非平面缺口）。
 * @group 创建
 * @inputs 1
 * @async false
 * @qual ok
 * @name nonPlanarFace
 * @note 平台 op：仅 occt 引擎（原生 makeNonPlanarFace）。wire 须闭合。
 * @returns Shape 构造出的面。
 * @param wire - 闭合边界 wire（可非平面）。type:Shape required:true
 * @example
 * const f = cad.nonPlanarFace(curvedBoundaryWire)
 */
export const nonPlanarFace = defineOp({
  name: 'nonPlanarFace',
  brep(wire: Shape) {
    return nonPlanarFaceBrep(wire)
  },
  engines: ['occt'],
  naming: {
    kind: 'unmodeled',
    reason: 'face from arbitrary non-planar wire has no face role vocabulary',
  } as Provenance,

  paramDims: {},
})

// ─────────────────────────────────────────────────────────────────────────────
// makeSolid — 闭合壳 → 实体（方案 §4.2 表列 unmodeled 例）
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 makeSolid。 */
function makeSolidBrep(shell: Shape): Shape {
  if (!shell) {
    throw faijsError('E_MAKESOLID_NO_SHELL', 'makeSolid requires a closed shell', { hint: 'makeSolid 需要闭合壳：请传入闭合的 shell 形状。' })
  }
  const sh = handleOf(shell, 'makeSolid', 'closed shell')
  const handle = getOcctKernel().makeSolid(sh as never) as unknown as BrepHandle
  return fromBrepFace(solidToShape(getBrepApi(), handle), { solid: handle })
}

/**
 * 把已闭合的壳升为实体（输入是壳，不做缝合——缝合链见 `sewAndSolidify`）。
 * @group 创建
 * @inputs 1
 * @async false
 * @qual ok
 * @name makeSolid
 * @note 平台 op：仅 occt 引擎（原生 makeSolid）。输入须为闭合 shell。
 * @returns Shape 实体。
 * @param shell - 已闭合的壳。type:Shape required:true
 * @example
 * const s = cad.makeSolid(closedShell)
 */
export const makeSolid = defineOp({
  name: 'makeSolid',
  brep(shell: Shape) {
    return makeSolidBrep(shell)
  },
  engines: ['occt'],
  naming: {
    kind: 'unmodeled',
    reason: 'solid promoted from an arbitrary shell has no face role vocabulary',
  } as Provenance,

  paramDims: {},
})

// ─────────────────────────────────────────────────────────────────────────────
// reverseSurfaceU — 反转面的 U 参数方向
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 reverseSurfaceU。 */
function reverseSurfaceUBrep(face: Shape): Shape {
  if (!face) {
    throw faijsError('E_REVERSESURFACEU_NO_FACE', 'reverseSurfaceU requires a face', { hint: 'reverseSurfaceU 需要一个面：请传入面形状。' })
  }
  const fh = handleOf(face, 'reverseSurfaceU', 'face')
  const handle = getOcctKernel().reverseSurfaceU(fh as never) as unknown as BrepHandle
  return fromBrepFace(solidToShape(getBrepApi(), handle), { solid: handle })
}

/**
 * 反转面的 U 参数方向（occt `Geom_Surface::UReverse` 语义）：返回新面代理，
 * 其曲面是原曲面的 U 反转版（拓扑不变，UV 求值随之镜像）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name reverseSurfaceU
 * @note 平台 op：仅 occt 引擎（原生 reverseSurfaceU）。输入面。
 * @returns Shape U 反转后的面。
 * @param face - 输入面。type:Shape required:true
 * @example
 * const flipped = cad.reverseSurfaceU(f)
 */
export const reverseSurfaceU = defineOp({
  name: 'reverseSurfaceU',
  brep(face: Shape) {
    return reverseSurfaceUBrep(face)
  },
  engines: ['occt'],
  naming: {
    kind: 'unmodeled',
    reason: 'U-reversed face proxy keeps input topology; no new face role vocabulary',
  } as Provenance,

  paramDims: {},
})

// ─────────────────────────────────────────────────────────────────────────────
// outerWire — 取面外环（查询；产物 1D wire）
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 outerWire → 1D wire 经 fromBrepCurve 登记。 */
function outerWireBrep(face: Shape): Shape {
  if (!face) {
    throw faijsError('E_OUTERWIRE_NO_FACE', 'outerWire requires a face', { hint: 'outerWire 需要一个面：请传入面形状。' })
  }
  const fh = handleOf(face, 'outerWire', 'face')
  const handle = getOcctKernel().outerWire(fh as never) as unknown as BrepHandle
  return fromBrepCurve(solidToShape(getBrepApi(), handle), { solid: handle })
}

/**
 * 取面的外环（outer wire）：面上边界中最大的闭合 wire，1D 产物。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name outerWire
 * @note 平台 op：仅 occt 引擎（原生 outerWire）。产物是 1D `wire`，**永不被消费**（2D 产物，
 *       R6）；喂进体积型语句后按 R7 隐式隐藏。
 * @returns Shape 面的外环（1D `wire`）。
 * @param face - 输入面。type:Shape required:true
 * @example
 * const ow = cad.outerWire(face0)
 */
export const outerWire = defineOp({
  name: 'outerWire',
  brep(face: Shape) {
    return outerWireBrep(face)
  },
  engines: ['occt'],
  naming: {
    kind: 'unmodeled',
    reason: 'extracted sub-wire has no face role vocabulary',
  } as Provenance,

  paramDims: {},
})

// ─────────────────────────────────────────────────────────────────────────────
// fillSurface — 通用 N 边自由曲面填充（OCCT BRepOffsetAPI_MakeFilling）
// ─────────────────────────────────────────────────────────────────────────────

/** 边与支撑面的连续性要求：G0（仅位置）/ G1（相切）/ G2（曲率）。 */
export type FillSurfaceContinuity = 'G0' | 'G1' | 'G2'

/** 单条边界约束：边 Shape + 可选的支撑面与连续性要求。 */
export interface FillSurfaceBoundarySpec {
  /** 边界边（Edge Shape；若给 Wire Shape 则展开为其组成边）。 */
  edge: Shape
  /** 支撑面（Face Shape）：填充面沿 `edge` 与该面相切/曲率连续。 */
  supportFace?: Shape
  /** 连续性：缺省时有 `supportFace` 为 `'G1'`、无 `supportFace` 为 `'G0'`。 */
  continuity?: FillSurfaceContinuity
}

/** `cad.fillSurface` 的边界输入：单边/多边/单 Wire，或带支撑面的描述项列表。 */
export type FillSurfaceBoundaryInput = Shape | Array<Shape | FillSurfaceBoundarySpec>

/** `cad.fillSurface` 选项（完整透传 OCCT MakeFilling 求解参数）。 */
export interface FillSurfaceOptions {
  /** 能量最小曲面的阶数（默认 3）。 */
  degree?: number
  /** 每条约束曲线上的采样点数（默认 15）。 */
  pointsOnCurve?: number
  /** 求解迭代次数（默认 2）。 */
  iterations?: number
  /** 2D 容差（默认 1e-5）。 */
  tolerance2d?: number
  /** 3D 容差（默认 1e-4）。 */
  tolerance3d?: number
  /** 切向约束的角容差（弧度，默认 1e-2）。 */
  toleranceAngular?: number
  /** 曲率容差（默认 0.1）。 */
  toleranceCurvature?: number
  /** 逼近 B 样条的最高阶数（默认 8）。 */
  maxDegree?: number
  /** 逼近 B 样条的最多段数（默认 9）。 */
  maxSegments?: number
  /** 让求解器偏向某一参数方向（默认 false）。 */
  anisotropy?: boolean
  /** 曲面内部必须穿过的点约束（控制点，非可省几何）。 */
  points?: Vec3[]
}

const FILL_NUMERIC_OPTIONS = [
  'degree', 'pointsOnCurve', 'iterations',
  'tolerance2d', 'tolerance3d', 'toleranceAngular', 'toleranceCurvature',
  'maxDegree', 'maxSegments',
] as const
const FILL_INTEGER_OPTIONS: ReadonlySet<string> = new Set(['degree', 'pointsOnCurve', 'iterations', 'maxDegree', 'maxSegments'])
const FILL_OPTION_KEYS: ReadonlySet<string> = new Set<string>([
  ...FILL_NUMERIC_OPTIONS, 'anisotropy', 'points',
])

/** 校验并归一化 `options`（未知键/非法类型/非正数均显式报错，不静默丢弃）。 */
function normalizeFillOptions(options: unknown): KernelFillSurfaceOptions {
  if (options === undefined || options === null) return {}
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw faijsError('E_FILLSURFACE_BAD_OPTIONS', 'fillSurface: options must be an object', { hint: 'fillSurface 的 options 必须是对象。' })
  }
  const rec = options as Record<string, unknown>
  for (const k of Object.keys(rec)) {
    if (!FILL_OPTION_KEYS.has(k)) {
      throw faijsError('E_FILLSURFACE_BAD_OPTIONS', `fillSurface: unknown option "${k}"`, { hint: 'fillSurface 选项含未知字段：只保留受支持的字段（tolerance/anisotropy/points/continuity 等）。' })
    }
  }
  const out: KernelFillSurfaceOptions = {}
  for (const key of FILL_NUMERIC_OPTIONS) {
    const v = rec[key]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw faijsError('E_FILLSURFACE_BAD_OPTIONS', `fillSurface: options.${key} must be a positive finite number`, { hint: 'fillSurface 的该数值选项必须是正有限数。' })
    }
    if (FILL_INTEGER_OPTIONS.has(key) && !Number.isInteger(v)) {
      throw faijsError('E_FILLSURFACE_BAD_OPTIONS', `fillSurface: options.${key} must be a positive integer`, { hint: 'fillSurface 的该选项必须是正整数。' })
    }
    out[key] = v
  }
  if (rec.anisotropy !== undefined) {
    if (typeof rec.anisotropy !== 'boolean') {
      throw faijsError('E_FILLSURFACE_BAD_OPTIONS', 'fillSurface: options.anisotropy must be a boolean', { hint: 'fillSurface.anisotropy 必须是布尔值。' })
    }
    out.anisotropy = rec.anisotropy
  }
  if (rec.points !== undefined) {
    if (!Array.isArray(rec.points)) {
      throw faijsError('E_FILLSURFACE_BAD_OPTIONS', 'fillSurface: options.points must be an array of [x, y, z] points', { hint: 'fillSurface.points 必须是 [x,y,z] 点数组。' })
    }
    const pts: { x: number; y: number; z: number }[] = []
    for (const p of rec.points) {
      if (!Array.isArray(p) || p.length !== 3 || p.some((c) => typeof c !== 'number' || !Number.isFinite(c))) {
        throw faijsError('E_FILLSURFACE_BAD_OPTIONS', 'fillSurface: each options.points entry must be a finite [x, y, z] tuple', { hint: 'fillSurface.points 每项必须是有限 [x,y,z] 三元组。' })
      }
      pts.push({ x: p[0] as number, y: p[1] as number, z: p[2] as number })
    }
    out.points = pts
  }
  return out
}

/** 借用 Shape 的 BREP 句柄（缺失报 E_FILLSURFACE_NO_BREP）。 */
function fillHandleOf(shape: Shape, which: string): BrepHandle {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) {
    throw faijsError('E_FILLSURFACE_NO_BREP', `fillSurface: ${which} has no BREP handle (mesh-only shape)`, { hint: 'fillSurface 的边界形状没有 BREP 句柄：传 BREP 边/线框，不要传纯网格。' })
  }
  return h
}

/** 把边界 Shape（Edge 或 Wire）展开成有序/去重的边句柄列表（只借句柄，不释放）。 */
function boundaryEdgesOf(shape: Shape, which: string): BrepHandle[] {
  const handler = fillHandleOf(shape, which)
  const kernel = getBrepApi()
  const type = String(kernel.shapeType(handler)).toLowerCase()
  if (type === 'edge') return [handler]
  if (type !== 'wire') {
    throw faijsError('E_FILLSURFACE_BAD_BOUNDARY', `fillSurface: ${which} must be an edge or wire Shape (got ${type})`, { hint: 'fillSurface 的边界必须是 Edge 或 Wire 形状。' })
  }
  const raw = kernel.getSubShapes(handler, 'edge') as BrepHandle[]
  const edges: BrepHandle[] = []
  for (const e of raw) {
    if (!edges.some((prev) => kernel.isSame(prev, e))) edges.push(e)
  }
  if (edges.length === 0) {
    throw faijsError('E_FILLSURFACE_BAD_BOUNDARY', `fillSurface: ${which} wire has no edges`, { hint: 'fillSurface 的 wire 不含边：确认 wire 由有效边构成。' })
  }
  return edges
}

const CONTINUITIES: ReadonlySet<string> = new Set(['G0', 'G1', 'G2'])

/** 边界输入 → 内核 `FillSurfaceBoundary[]`（边展开 + 支撑面/连续性校验）。 */
function buildKernelBoundaries(boundary: FillSurfaceBoundaryInput | undefined): KernelFillSurfaceBoundary[] {
  if (boundary === undefined || boundary === null) {
    throw faijsError('E_FILLSURFACE_EMPTY_BOUNDARY', 'fillSurface requires at least one boundary edge or wire', { hint: 'fillSurface 至少需要一条边界边或 wire。' })
  }
  const items: unknown[] = Array.isArray(boundary) ? boundary : [boundary]
  if (items.length === 0) {
    throw faijsError('E_FILLSURFACE_EMPTY_BOUNDARY', 'fillSurface requires at least one boundary edge or wire', { hint: 'fillSurface 至少需要一条边界边或 wire。' })
  }
  const out: KernelFillSurfaceBoundary[] = []
  items.forEach((item, i) => {
    if (isShape(item)) {
      for (const edge of boundaryEdgesOf(item, `boundary[${i}]`)) {
        out.push(edge as never)
      }
      return
    }
    if (typeof item !== 'object' || item === null) {
      throw faijsError('E_FILLSURFACE_BAD_BOUNDARY', `fillSurface: boundary[${i}] must be a Shape or { edge, supportFace?, continuity? }`, { hint: 'fillSurface.boundary 每项必须是 Shape 或 { edge, supportFace?, continuity? } 对象。' })
    }
    const spec = item as Record<string, unknown>
    for (const k of Object.keys(spec)) {
      if (k !== 'edge' && k !== 'supportFace' && k !== 'continuity') {
        throw faijsError('E_FILLSURFACE_BAD_BOUNDARY', `fillSurface: boundary[${i}] has unknown key "${k}"`, { hint: 'fillSurface.boundary 条目含未知字段：只保留 edge/supportFace/continuity。' })
      }
    }
    if (!isShape(spec.edge)) {
      throw faijsError('E_FILLSURFACE_BAD_BOUNDARY', `fillSurface: boundary[${i}].edge must be an edge or wire Shape`, { hint: 'boundary[i].edge 必须是 Edge 或 Wire 形状。' })
    }
    const continuity = spec.continuity
    if (continuity !== undefined && (typeof continuity !== 'string' || !CONTINUITIES.has(continuity))) {
      throw faijsError('E_FILLSURFACE_BAD_CONTINUITY', `fillSurface: boundary[${i}].continuity must be 'G0', 'G1' or 'G2'`, { hint: "boundary[i].continuity 只能是 'G0'、'G1' 或 'G2'。" })
    }
    let support: BrepHandle | undefined
    if (spec.supportFace !== undefined) {
      if (!isShape(spec.supportFace)) {
        throw faijsError('E_FILLSURFACE_BAD_SUPPORT', `fillSurface: boundary[${i}].supportFace must be a face Shape`, { hint: 'boundary[i].supportFace 必须是 Face 形状。' })
      }
      const sh = fillHandleOf(spec.supportFace, `boundary[${i}].supportFace`)
      const st = String(getBrepApi().shapeType(sh)).toLowerCase()
      if (st !== 'face') {
        throw faijsError('E_FILLSURFACE_BAD_SUPPORT', `fillSurface: boundary[${i}].supportFace must be a face Shape (got ${st})`, { hint: 'boundary[i].supportFace 必须是 Face 形状。' })
      }
      support = sh
    }
    const edges = boundaryEdgesOf(spec.edge as Shape, `boundary[${i}].edge`)
    if (support === undefined) {
      if (continuity === 'G1' || continuity === 'G2') {
        throw faijsError(
          'E_FILLSURFACE_SUPPORT_REQUIRED',
          `fillSurface: boundary[${i}].continuity='${continuity}' requires supportFace`,
        { hint: '指定了 G1/G2 连续性但缺少 supportFace：同时提供支撑面。' })
      }
      for (const edge of edges) out.push(edge as never)
      return
    }
    if (continuity === 'G0') {
      throw faijsError(
        'E_FILLSURFACE_BAD_CONTINUITY',
        `fillSurface: boundary[${i}] has supportFace, so continuity must be 'G1' or 'G2' (got 'G0')`,
      { hint: "提供了 supportFace 时 continuity 必须是 'G1' 或 'G2'，不能是 'G0'。" })
    }
    const level: 'G1' | 'G2' = continuity === 'G2' ? 'G2' : 'G1'
    for (const edge of edges) {
      out.push({
        edge: edge as never,
        support: support as never,
        continuity: level,
      })
    }
  })
  return out
}

/** BREP 路径：边界/选项归一 → occt 原生 fillSurface → Face 收养。 */
function fillSurfaceBrep(boundary: FillSurfaceBoundaryInput, options?: FillSurfaceOptions): Shape {
  const boundaries = buildKernelBoundaries(boundary)
  const kernelOptions = normalizeFillOptions(options)
  const raw = getOcctKernel().fillSurface(boundaries, kernelOptions) as never
  const kernel = getBrepApi()
  let type: string
  try {
    type = String(kernel.shapeType(raw)).toLowerCase()
  } catch {
    type = ''
  }
  if (raw === undefined || type !== 'face') {
    if (raw !== undefined) {
      try { kernel.release(raw) } catch { /* ignore */ }
    }
    throw faijsError('E_FILLSURFACE_FAILED', `fillSurface: kernel did not produce a face (got ${type || '<none>'})`, { hint: '内核没有生成曲面：检查边界是否闭合/共面或连续性要求是否过高，放宽后重试。' })
  }
  return fromBrepFace(solidToShape(kernel, raw), { solid: raw })
}

/**
 * 通用 N 边自由曲面填充（OCCT `BRepOffsetAPI_MakeFilling`）：由边界边/闭合 wire
 * 约束（可选相切/曲率支撑面）填充出一张自由曲面并返回 Face。
 *
 * 与 `cad.nonPlanarFace` 的区别：`nonPlanarFace` 只接受单条闭合 wire 做 C0 填充；
 * 本 op 接受任意边界边集合、每边独立的支撑面与 G1/G2 连续性、以及内部点约束与求解参数。
 * CQ `cap` / `makeNSidedSurface` 的参数组织由 CQ 适配层转换到本 op。
 *
 * @group 创建
 * @inputs 1
 * @async false
 * @qual ok
 * @name fillSurface
 * @note 平台 op：仅 occt 引擎（原生 fillSurface，L1 契约无对应成员）。边界不连通或
 *       求解失败由内核如实抛错。
 *       边界输入形态：Edge/Wire Shape、它们的数组，或 `{ edge, supportFace?, continuity? }`
 *       描述项数组。continuity 缺省时有 supportFace 为 `'G1'`、无 supportFace 为 `'G0'`；
 *       `'G1'`/`'G2'` 必须给 supportFace（否则报 E_FILLSURFACE_SUPPORT_REQUIRED）；
 *       有 supportFace 时只接受 `'G1'`/`'G2'`（内核不支持带支撑的 G0，报 E_FILLSURFACE_BAD_CONTINUITY）。
 * @returns Shape 填充出的自由曲面（Face）。
 * @param boundary - 边界约束：Edge/Wire Shape、数组，或 `{ edge, supportFace?, continuity? }` 列表。type:FillSurfaceBoundaryInput required:true
 * @param options - 求解参数（缺省走 OCCT 默认值）。type:FillSurfaceOptions required:false
 * @param options.degree - 能量最小曲面的阶数（默认 3）。type:number required:false
 * @param options.pointsOnCurve - 每条约束曲线上的采样点数（默认 15）。type:number required:false
 * @param options.iterations - 求解迭代次数（默认 2）。type:number required:false
 * @param options.tolerance2d - 2D 容差（默认 1e-5）。type:number required:false
 * @param options.tolerance3d - 3D 容差（默认 1e-4）。type:number required:false
 * @param options.toleranceAngular - 切向约束角容差（弧度，默认 1e-2）。type:number required:false
 * @param options.toleranceCurvature - 曲率容差（默认 0.1）。type:number required:false
 * @param options.maxDegree - 逼近 B 样条最高阶数（默认 8）。type:number required:false
 * @param options.maxSegments - 逼近 B 样条最多段数（默认 9）。type:number required:false
 * @param options.anisotropy - 是否让求解器偏向某一参数方向（默认 false）。type:boolean required:false
 * @param options.points - 曲面内部必须穿过的点（`[x, y, z]` 元组列表）。type:Vec3[] required:false
 * @example
 * const f = cad.fillSurface([e1, e2, e3, e4], { degree: 3 })
 * @example
 * const f2 = cad.fillSurface([{ edge: e1, supportFace: faceA }, e2, e3, e4])
 */
export const fillSurface = defineOp({
  name: 'fillSurface',
  brep(boundary: FillSurfaceBoundaryInput, options?: FillSurfaceOptions) {
    return fillSurfaceBrep(boundary, options)
  },
  engines: ['occt'],
  naming: {
    kind: 'unmodeled',
    reason: 'filled freeform surface has no source-derived face role vocabulary',
  } as Provenance,

  paramDims: {
    degree: 'plain',
    pointsOnCurve: 'plain',
    iterations: 'plain',
    tolerance2d: 'plain',
    tolerance3d: 'length',
    toleranceAngular: 'angle',
    toleranceCurvature: 'plain',
    maxDegree: 'plain',
    maxSegments: 'plain',
  },
})
