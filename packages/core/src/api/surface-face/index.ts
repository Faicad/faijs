/**
 * api surface-face — 曲面与面构造族（S4，平台 op kernel: 'occt'）
 *
 * @platform occt — 本目录 import occt-kernel：各 op 直调 occt 原生面/曲面构造与查询
 * 方法（`makeFaceOnSurface` / `makeNonPlanarFace` / `makeSolid` / `reverseSurfaceU` /
 * `outerWire`，occt-wasm 原生有）。这些原生方法**不在** L1 契约 `BrepEngineApi` 里
 * （L1 只有 `makeFace`（仅平面）与 `getSubShapes` 等子集，见 brep/engine/primitives.ts）
 * ⇒ 全族平台 op：defineOp 声明 `kernel: 'occt'`（D11）。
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
import { getOcctKernel } from '../../occt-kernel/occtKernel'
import type {
  FillSurfaceBoundary as KernelFillSurfaceBoundary,
  FillSurfaceOptions as KernelFillSurfaceOptions,
} from 'occt-wasm'
import { assertClosedBrepWire } from '../internal/contour-closure'
import { FaijsError, faijsError } from '../faijs-error'
import { reportRuntimeNotice } from '../../runtime-state'
import { fixWireOnFaceBrep } from '../brep-operations/healingFns'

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

/** Direction choice for `faceOnSurface` result orientation relative to the host face. */
export type FaceOnSurfaceOrientation = 'forward' | 'reversed' | 'auto'
/** How boundary wires are attached to the host surface: keep native 3D edges + ShapeFix (`native`), or re-project onto host UV (`project`). */
export type FaceOnSurfacePcurveMode = 'native' | 'project'

/** Options for `faceOnSurface(hostFace, wireOrSpec, options?)`. */
export interface FaceOnSurfaceOptions {
  /** Extra closed 3D wires on the host surface treated as inner holes (added via `addHolesInFace`). */
  holes?: Shape[]
  /** Result orientation: `'forward'` = as built on host, `'reversed'` = flipped, `'auto'` = verify via interior-point normal (default). */
  orientation?: FaceOnSurfaceOrientation
  /** Fitting tolerance (length, mm) passed to wire-on-surface repair; default `1e-6`. */
  tol?: number
  /** P-curve attachment mode: `'native'` (default) keeps input edges + `fixWireOnFace`; `'project'` re-projects edges via host UV. */
  pcurveMode?: FaceOnSurfacePcurveMode
  /**
   * When `true`, re-project the input 3D wire edges onto the host UV domain with
   * adaptive interval refinement (does not rely on input native p-curves).
   * Default `false`. Mutually exclusive with an explicit `pcurveMode: 'native'`.
   */
  adaptivePcurve?: boolean
}

function safeAreaOf(api: ReturnType<typeof getBrepApi>, h: BrepHandle): number {
  try {
    const a = api.getSurfaceArea(h)
    return Number.isFinite(a) ? a : 0
  } catch { return 0 }
}

function wireLengthOf(api: ReturnType<typeof getBrepApi>, wire: BrepHandle): number {
  try {
    const l = api.getLength(wire)
    if (Number.isFinite(l) && l > 0) return l
  } catch { /* fall through */ }
  let sum = 0
  try {
    for (const e of api.getSubShapes(wire, 'edge')) {
      try { sum += api.getLength(e) } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return sum
}

function wireFitMetrics(
  api: ReturnType<typeof getBrepApi>,
  hostFace: BrepHandle,
  wire: BrepHandle,
): { avgFitDistance: number; maxFitDistance: number } {
  let sum = 0
  let max = 0
  let count = 0
  for (const e of api.getSubShapes(wire, 'edge')) {
    let pr: { first: number; last: number }
    try { pr = api.curveParameters(e) } catch { continue }
    const n = 16
    for (let i = 0; i <= n; i++) {
      const t = pr.first + ((pr.last - pr.first) * i) / n
      let p: { x: number; y: number; z: number }
      try { p = api.curvePointAtParam(e, t) } catch { continue }
      let q: { x: number; y: number; z: number }
      try { q = api.projectPointOnFace(hostFace, p) } catch { continue }
      const d = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
      sum += d
      if (d > max) max = d
      count++
    }
  }
  return { avgFitDistance: count > 0 ? sum / count : 0, maxFitDistance: max }
}

/** 同宿主同参数化：把 wire 逐边采样重投影到宿主 UV 后重建贴面 wire（`pcurveMode: 'project'`）。 */
function projectWireOnHost(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  hostFace: BrepHandle,
  wire: BrepHandle,
): BrepHandle {
  const built: BrepHandle[] = []
  for (const e of api.getSubShapes(wire, 'edge')) {
    const pr = api.curveParameters(e)
    const pts: Array<{ x: number; y: number; z: number }> = []
    const n = 64
    for (let i = 0; i <= n; i++) {
      const t = pr.first + ((pr.last - pr.first) * i) / n
      const p = api.curvePointAtParam(e, t)
      const uv = raw.uvFromPoint(hostFace as never, p as never)
      pts.push(api.pointOnSurface(hostFace, uv.u, uv.v))
    }
    let handle: BrepHandle
    try {
      handle = raw.interpolatePoints(pts as never, false) as unknown as BrepHandle
    } catch {
      handle = api.makeLineEdge(pts[0]!, pts[pts.length - 1]!) as unknown as BrepHandle
    }
    built.push(handle)
  }
  return api.makeWire(built)
}

const MAX_ADAPTIVE_INTERVALS = 16384

function dist3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function releaseOwned(owned: Set<BrepHandle>, h: BrepHandle): void {
  if (owned.delete(h)) {
    try { getBrepApi().release(h) } catch { /* ignore */ }
  }
}

function hostUPeriod(api: ReturnType<typeof getBrepApi>, hostFace: BrepHandle): number | undefined {
  try {
    const t = String(api.surfaceType(hostFace)).toLowerCase()
    if (t === 'cylinder' || t === 'sphere' || t === 'cone' || t === 'torus') return 2 * Math.PI
  } catch { /* fall through */ }
  return undefined
}

/**
 * 自适应 UV 重投影：逐边把 3D 采样点经宿主 UV 重投影后插值成 3D 曲线（`interpolatePoints`），
 * 按 `projectPointOnEdge` 后验误差二分细分直至每叶误差 <= 0.5*tol（上限 16384 叶）。
 * 最终候选在入 wire 前用避开细分测试点与节点的独立相对位置（0.13/0.37/0.89）复核，
 * 超过 tol 抛内部 `E_FACEONSURFACE_ADAPTIVE_EXCEEDED`（由 prepareWire 统一包装）。
 */
function projectWireOnHostAdaptive(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  hostFace: BrepHandle,
  wire: BrepHandle,
  tol: number,
): BrepHandle {
  const owned = new Set<BrepHandle>()
  try {
    const edges = api.getSubShapes(wire, 'edge')
    for (const e of edges) owned.add(e)
    const periodU = hostUPeriod(api, hostFace)
    const built: BrepHandle[] = []
    for (let ei = 0; ei < edges.length; ei++) {
      const eh = edges[ei]!
      const { first, last } = raw.curveParameters(eh as never)
      const closed = Boolean(raw.curveIsClosed(eh as never))
      let leaves: Array<[number, number]> = []
      const initCount = 64
      for (let k = 0; k < initCount; k++) {
        const a = first + ((last - first) * k) / initCount
        const b = k === initCount - 1 ? last : first + ((last - first) * (k + 1)) / initCount
        leaves.push([a, b])
      }
      let prevU: number | undefined
      const idealAt = (t: number): { x: number; y: number; z: number } => {
        const p = raw.curvePointAtParam(eh as never, t)
        const uv = raw.uvFromPoint(hostFace as never, p as never) as { u: number; v: number }
        let u = uv.u
        if (periodU !== undefined && prevU !== undefined) {
          let du = u - prevU
          while (du > periodU / 2) { u -= periodU; du = u - prevU }
          while (du < -periodU / 2) { u += periodU; du = u - prevU }
        }
        if (periodU !== undefined) prevU = u
        const q = api.pointOnSurface(hostFace, u, uv.v)
        return { x: q.x, y: q.y, z: q.z }
      }
      const errAt = (cand: BrepHandle, t: number): number => {
        try {
          const ideal = idealAt(t)
          const prj = raw.projectPointOnEdge(cand as never, ideal as never) as { point: { x: number; y: number; z: number } }
          const d = dist3(prj.point, ideal)
          return Number.isFinite(d) ? d : Infinity
        } catch {
          return Infinity
        }
      }
      let cand: BrepHandle | undefined
      for (;;) {
        const ts = closed ? leaves.map(([a]) => a) : [...leaves.map(([a]) => a), last]
        const qList = ts.map((t) => idealAt(t))
        const next = raw.interpolatePoints(qList as never) as unknown as BrepHandle
        owned.add(next)
        const marked: number[] = []
        for (let i = 0; i < leaves.length; i++) {
          const [ta, tb] = leaves[i]!
          let errMax = 0
          for (const r of [0.25, 0.5, 0.75]) {
            const d = errAt(next, ta + (tb - ta) * r)
            if (d > errMax) errMax = d
          }
          if (!(errMax <= 0.5 * tol)) marked.push(i)
        }
        const oldCand = cand
        cand = next
        if (oldCand !== undefined) releaseOwned(owned, oldCand)
        if (marked.length === 0) break
        if (leaves.length + marked.length > MAX_ADAPTIVE_INTERVALS) break
        const markedSet = new Set(marked)
        const nextLeaves: Array<[number, number]> = []
        for (let i = 0; i < leaves.length; i++) {
          const [a, b] = leaves[i]!
          if (markedSet.has(i)) {
            const mid = a + (b - a) / 2
            nextLeaves.push([a, mid], [mid, b])
          } else {
            nextLeaves.push([a, b])
          }
        }
        leaves = nextLeaves
      }
      const finalCand = cand!
      let maxDeviation = 0
      for (const r of [0.13, 0.37, 0.89]) {
        const d = errAt(finalCand, first + (last - first) * r)
        if (d > maxDeviation) maxDeviation = d
      }
      if (maxDeviation > tol) {
        throw faijsError(
          'E_FACEONSURFACE_ADAPTIVE_EXCEEDED',
          `E_FACEONSURFACE_ADAPTIVE_EXCEEDED: adaptive projection of edge[${ei}] exceeds tol (maxDeviation=${maxDeviation.toExponential(3)}, tol=${tol.toExponential(3)})`,
          {
            hint: '增大 options.tol 或检查输入 3D wire 是否真实落在宿主面上。',
            details: { edgeIndex: ei, maxDeviation, tol },
          },
        )
      }
      built.push(finalCand)
    }
    const w = api.makeWire(built)
    owned.add(w)
    owned.delete(w)
    return w
  } finally {
    for (const h of [...owned]) releaseOwned(owned, h)
  }
}

function resolveFaceOnSurfaceHost(hostFace: Shape): BrepHandle {
  const api = getBrepApi()
  const h = handleOf(hostFace, 'faceOnSurface', 'host face')
  if (String(api.shapeType(h)).toLowerCase() === 'face') return h
  let faces: BrepHandle[]
  try { faces = api.getSubShapes(h, 'face') } catch { faces = [] }
  if (faces.length === 1) return faces[0]!
  throw faijsError('E_FACEONSURFACE_HOST_NOT_SINGLE_FACE',
    `E_FACEONSURFACE_HOST_NOT_SINGLE_FACE: faceOnSurface requires a face or a shape with exactly one face, got ${faces.length}`,
    { hint: '宿主必须是单张面（当前不是）：先用 occt.faceN 或 cad.faces 选取单张面再调用。' })
}

function normalizeFaceOnSurfaceOptions(options: unknown): {
  holes: Shape[]; orientation: FaceOnSurfaceOrientation; tol: number; pcurveMode: FaceOnSurfacePcurveMode; adaptivePcurve: boolean
} {
  const out = {
    holes: [] as Shape[],
    orientation: 'auto' as FaceOnSurfaceOrientation,
    tol: 1e-6,
    pcurveMode: 'native' as FaceOnSurfacePcurveMode,
    adaptivePcurve: false,
  }
  if (options === undefined || options === null) return out
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', 'faceOnSurface: options must be an object', { hint: 'faceOnSurface 的 options 必须是对象。' })
  }
  const rec = options as Record<string, unknown>
  for (const k of Object.keys(rec)) {
    if (k !== 'holes' && k !== 'orientation' && k !== 'tol' && k !== 'pcurveMode' && k !== 'adaptivePcurve') {
      throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', `faceOnSurface: unknown option "${k}"`, { hint: 'faceOnSurface 只支持 holes / orientation / tol / pcurveMode / adaptivePcurve。' })
    }
  }
  if (rec.holes !== undefined) {
    if (!Array.isArray(rec.holes)) {
      throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', 'faceOnSurface: options.holes must be an array of wire Shapes', { hint: 'holes 传闭合 wire Shape 数组。' })
    }
    out.holes = rec.holes as Shape[]
  }
  if (rec.orientation !== undefined) {
    if (rec.orientation !== 'forward' && rec.orientation !== 'reversed' && rec.orientation !== 'auto') {
      throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', `faceOnSurface: options.orientation must be 'forward' | 'reversed' | 'auto', got ${JSON.stringify(rec.orientation)}`, { hint: "orientation 只能是 'forward'、'reversed' 或 'auto'。" })
    }
    out.orientation = rec.orientation
  }
  if (rec.tol !== undefined) {
    if (typeof rec.tol !== 'number' || !Number.isFinite(rec.tol) || !(rec.tol > 0)) {
      throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', 'faceOnSurface: options.tol must be a positive finite number', { hint: 'tol 必须是正有限数。' })
    }
    out.tol = rec.tol
  }
  if (rec.pcurveMode !== undefined) {
    if (rec.pcurveMode !== 'native' && rec.pcurveMode !== 'project') {
      throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', `faceOnSurface: options.pcurveMode must be 'native' | 'project', got ${JSON.stringify(rec.pcurveMode)}`, { hint: "pcurveMode 只能是 'native' 或 'project'。" })
    }
    out.pcurveMode = rec.pcurveMode
  }
  if (rec.adaptivePcurve !== undefined) {
    if (typeof rec.adaptivePcurve !== 'boolean') {
      throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', `faceOnSurface: options.adaptivePcurve must be a boolean, got ${JSON.stringify(rec.adaptivePcurve)}`, { hint: 'adaptivePcurve 必须是布尔值。' })
    }
    out.adaptivePcurve = rec.adaptivePcurve
  }
  if (rec.adaptivePcurve === true && rec.pcurveMode === 'native') {
    throw faijsError('E_FACEONSURFACE_BAD_OPTIONS', "faceOnSurface: options.adaptivePcurve:true cannot be combined with explicit pcurveMode:'native'", { hint: "adaptivePcurve:true 与 pcurveMode:'native' 互斥：去掉 pcurveMode，或改用 pcurveMode:'project'。" })
  }
  return out
}

function faceOnSurfaceBuildFailed(
  api: ReturnType<typeof getBrepApi>,
  fh: BrepHandle,
  wh: BrepHandle,
  reason: string,
  holesCount: number,
): FaijsError {
  const hostFaceArea = safeAreaOf(api, fh)
  const wireLength = wireLengthOf(api, wh)
  const fit = wireFitMetrics(api, fh, wh)
  return faijsError(
    'E_FACEONSURFACE_BUILD_FAILED',
    `E_FACEONSURFACE_BUILD_FAILED: faceOnSurface could not build a valid trimmed face on host ` +
    `(hostFaceArea=${hostFaceArea.toFixed(4)}, wireLength=${wireLength.toFixed(4)}, ` +
    `avgFitDistance=${fit.avgFitDistance.toExponential(3)}, maxFitDistance=${fit.maxFitDistance.toExponential(3)}, ` +
    `holes=${holesCount}; ${reason})`,
    {
      hint: '检查 wire 各边是否真实落在宿主面上；若只是空间环请先用 wireOn 贴合或确认曲面可成面。',
      details: {
        hostFaceArea,
        wireLength,
        avgFitDistance: fit.avgFitDistance,
        maxFitDistance: fit.maxFitDistance,
        holesCount,
        reason,
      },
    },
  )
}

function faceIsUsable(api: ReturnType<typeof getBrepApi>, h: BrepHandle): boolean {
  try {
    if (String(api.shapeType(h)).toLowerCase() !== 'face') return false
    if (!api.isValid(h)) return false
    const area = api.getSurfaceArea(h)
    return Number.isFinite(area) && area > 0
  } catch { return false }
}

/** BREP 路径：occt 原生 makeFaceOnSurface，支持 holes / orientation / tol / pcurveMode（FAI-3）。 */
function faceOnSurfaceBrep(hostFace: Shape, wire: Shape, options?: FaceOnSurfaceOptions): Shape {
  if (!hostFace || !wire) {
    throw faijsError('E_FACEONSURFACE_MISSING_ARG', 'faceOnSurface requires a host face and a boundary wire', { hint: 'faceOnSurface 同时需要宿主面和边界 wire：请补齐两个实参。' })
  }
  const api = getBrepApi()
  const raw = getOcctKernel()
  const fh = resolveFaceOnSurfaceHost(hostFace)
  const wh = handleOf(wire, 'faceOnSurface', 'boundary wire')
  const opts = normalizeFaceOnSurfaceOptions(options)
  assertClosedBrepWire(api, wh, 'faceOnSurface', 'boundary wire')

  const prepareWire = (w: BrepHandle, which: string): BrepHandle => {
    if (opts.adaptivePcurve === true) {
      try {
        const builtW = projectWireOnHostAdaptive(api, raw, fh, w, opts.tol)
        let fixedW: BrepHandle
        try {
          fixedW = fixWireOnFaceBrep(builtW, fh)
        } catch (err) {
          try { api.release(builtW) } catch { /* ignore */ }
          throw err
        }
        if (fixedW !== builtW) {
          try { api.release(builtW) } catch { /* ignore */ }
        }
        return fixedW
      } catch (err) {
        throw faceOnSurfaceBuildFailed(api, fh, w, adaptiveFailReason(err), opts.holes.length)
      }
    }
    if (opts.pcurveMode === 'project') {
      try {
        return fixWireOnFaceBrep(projectWireOnHost(api, raw, fh, w), fh)
      } catch (err) {
        reportRuntimeNotice(
          `[faijs] W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK: ${which} UV re-projection failed (${errMsg(err)}); falling back to native fixWireOnFace.`,
          { code: 'W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK', severity: 'warn', op: 'faceOnSurface' },
        )
      }
    }
    try {
      return raw.fixWireOnFace(w as never, fh as never, opts.tol) as unknown as BrepHandle
    } catch {
      return fixWireOnFaceBrep(w, fh)
    }
  }

  // wire 必须真实落在宿主面上（否则 ShapeFix 会把悬空环硬投影成一张变形小面，面积异常）。
  const fitTol = opts.adaptivePcurve ? opts.tol : Math.max(opts.tol, 1e-4)
  const outerFit = wireFitMetrics(api, fh, wh)
  if (outerFit.maxFitDistance > fitTol) {
    throw faceOnSurfaceBuildFailed(
      api, fh, wh,
      `outer wire deviates from host surface (maxFitDistance=${outerFit.maxFitDistance.toExponential(3)} > fitTol=${fitTol.toExponential(3)})`,
      opts.holes.length,
    )
  }
  const outerFixed = prepareWire(wh, 'outer wire')
  let faceHandle: BrepHandle
  try {
    faceHandle = raw.makeFaceOnSurface(fh as never, outerFixed as never) as unknown as BrepHandle
  } catch (err) {
    throw faceOnSurfaceBuildFailed(api, fh, wh, `makeFaceOnSurface threw: ${errMsg(err)}`, opts.holes.length)
  }
  if (opts.holes.length === 0 && !faceIsUsable(api, faceHandle)) {
    try {
      const fixed = raw.fixShape(faceHandle as never) as unknown as BrepHandle
      if (faceIsUsable(api, fixed)) faceHandle = fixed
    } catch { /* leave unusable; handled below */ }
  }

  if (opts.holes.length > 0) {
    const holeHandles: BrepHandle[] = []
    for (let i = 0; i < opts.holes.length; i++) {
      const hw = opts.holes[i]
      if (!hw) {
        throw faijsError('E_FACEONSURFACE_MISSING_ARG', `faceOnSurface: holes[${i}] is missing`, { hint: 'holes 数组元素必须是闭合 wire Shape。' })
      }
      const hh = handleOf(hw, 'faceOnSurface', `holes[${i}]`)
      assertClosedBrepWire(api, hh, 'faceOnSurface', `holes[${i}]`)
      const holeFit = wireFitMetrics(api, fh, hh)
      if (holeFit.maxFitDistance > fitTol) {
        throw faceOnSurfaceBuildFailed(
          api, fh, wh,
          `holes[${i}] deviates from host surface (maxFitDistance=${holeFit.maxFitDistance.toExponential(3)} > fitTol=${fitTol.toExponential(3)})`,
          opts.holes.length,
        )
      }
      holeHandles.push(prepareWire(hh, `holes[${i}]`))
    }
    try {
      faceHandle = api.addHolesInFace(faceHandle, holeHandles)
    } catch (err) {
      throw faceOnSurfaceBuildFailed(api, fh, wh, `addHolesInFace threw: ${errMsg(err)}`, opts.holes.length)
    }
    if (!faceIsUsable(api, faceHandle)) {
      try {
        const fixed = raw.fixShape(faceHandle as never) as unknown as BrepHandle
        if (faceIsUsable(api, fixed)) faceHandle = fixed
      } catch { /* handled below */ }
    }
  }
  if (!faceIsUsable(api, faceHandle)) {
    throw faceOnSurfaceBuildFailed(
      api, fh, wh,
      `resulting face is unusable (valid=${safeValid(api, faceHandle)}, area=${safeAreaOf(api, faceHandle).toFixed(6)})`,
      opts.holes.length,
    )
  }

  if (opts.orientation === 'reversed') {
    faceHandle = api.reverseShape(faceHandle)
  } else if (opts.orientation === 'auto') {
    faceHandle = orientFaceAgainstHost(api, raw, fh, faceHandle, 'faceOnSurface')
  }
  return fromBrepFace(solidToShape(api, faceHandle), { solid: faceHandle })
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function adaptiveFailReason(err: unknown): string {
  const details = (err as { details?: { maxDeviation?: number; tol?: number } } | null | undefined)?.details
  if (details && typeof details.maxDeviation === 'number' && typeof details.tol === 'number') {
    return `${errMsg(err)} (maxDeviation=${details.maxDeviation.toExponential(3)}, tol=${details.tol.toExponential(3)})`
  }
  return errMsg(err)
}

function safeValid(api: ReturnType<typeof getBrepApi>, h: BrepHandle): boolean | string {
  try { return api.isValid(h) } catch (e) { return `error:${errMsg(e)}` }
}

/**
 * Auto-orient a new face against its host surface using the face's area centroid
 * projected to host UV (works for holed / U-shaped / crescent domains where the
 * UV bbox midpoint may fall outside the face). Failure is reported as a
 * `W_FACEON_ORIENT_UNVERIFIED` diagnostic — never a silent catch.
 */
function orientFaceAgainstHost(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  host: BrepHandle,
  face: BrepHandle,
  op: string,
): BrepHandle {
  try {
    const c = api.surfaceCenterOfMass(face)
    const uv = raw.uvFromPoint(face as never, c as never)
    const hn = api.surfaceNormal(host, uv.u, uv.v)
    const fn = api.surfaceNormal(face, uv.u, uv.v)
    const dot = hn.x * fn.x + hn.y * fn.y + hn.z * fn.z
    if (!Number.isFinite(dot) || Math.abs(dot) < 1e-12) {
      reportRuntimeNotice(
        `[faijs] W_FACEON_ORIENT_UNVERIFIED: ${op} could not verify face orientation against host (dot=${String(dot)}); keeping as built.`,
        { code: 'W_FACEON_ORIENT_UNVERIFIED', severity: 'warn', op, details: { op, dot } },
      )
      return face
    }
    return dot < 0 ? api.reverseShape(face) : face
  } catch (err) {
    reportRuntimeNotice(
      `[faijs] W_FACEON_ORIENT_UNVERIFIED: ${op} orientation check failed (${errMsg(err)}); keeping as built.`,
      { code: 'W_FACEON_ORIENT_UNVERIFIED', severity: 'warn', op, details: { op, reason: errMsg(err) } },
    )
    return face
  }
}

/**
 * 在已有曲面上建面：以宿主面（承载曲面）为底，用曲面上的闭合 3D wire 圈出新面；
 * 可选 `holes` 多内环、显式 `orientation`、贴合容差 `tol` 与 p-curve 模式 `pcurveMode`。
 *
 * 与 `cad.faceOn` 的区别：`faceOn` 的输入是**平面 Face**，其 XY 坐标被解释为宿主面 UV；
 * 本 op 的输入是**真实落在宿主曲面上的 3D wire**（例如球面/柱面上的空间环）。
 * 与 `cad.nonPlanarFace` 的区别：`nonPlanarFace` 只由空间 wire 求一张自由填充面，
 * 不指定宿主曲面；需要“贴在指定曲面上”的面请用本 op 或 `cad.faceOn`。
 *
 * 反例：想在一张平面上开孔，不需要先做 3D 空间环再调本 op，用 `cad.faceOn` 或平面 profile 更直接；
 * 想让空间曲线贴合曲面成为边界线，先用 `cad.wireOn` / `cad.edgeOn`。
 *
 * @group 创建
 * @inputs 2
 * @async false
 * @qual ok
 * @name faceOnSurface
 * @note 平台 op：仅 occt 引擎（原生 makeFaceOnSurface + addHolesInFace + ShapeFix）。
 *       成面失败/面积异常时抛 `E_FACEONSURFACE_BUILD_FAILED`（带 hostFaceArea / wireLength /
 *       平均贴合距离 details 与 hint）；`orientation:'auto'` 校验失败不再静默，发
 *       `W_FACEON_ORIENT_UNVERIFIED` 诊断；`'forward'`/`'reversed'` 不做自动翻转。
 * @returns Shape 新建的面。
 * @param hostFace - 宿主面（承载曲面）；也接受恰含一张面的实体/壳。type:Shape required:true
 * @param wire - 曲面上的闭合边界外环 3D wire。type:Shape required:true
 * @param options - 多环与方向选项。type:FaceOnSurfaceOptions required:false
 * @param options.holes - 内孔闭合 3D wire 列表（宿主曲面上的环）。type:Shape[] required:false
 * @param options.orientation - 结果方向：'forward' 保持 / 'reversed' 翻转 / 'auto'（默认）按面内点法向校验。type:FaceOnSurfaceOrientation required:false
 * @param options.tol - 贴面修复容差（长度 mm，默认 1e-6）。type:number required:false
 * @param options.pcurveMode - 'native'（默认，原边 + fixWireOnFace）或 'project'（按宿主 UV 重投影重建边）。type:FaceOnSurfacePcurveMode required:false
 * @param options.adaptivePcurve - true 时对输入 3D wire 采用宿主 UV 重投影 + 自适应加密插值（不依赖输入原生 pcurve；与显式 pcurveMode:'native' 互斥）。type:boolean required:false
 * @example
 * const f = cad.faceOnSurface(cylFace, boundaryWire)
 * @example
 * const holed = cad.faceOnSurface(sphereFace, outerWire, { holes: [innerWire], orientation: 'forward' })
 */
export const faceOnSurface = defineOp({
  name: 'faceOnSurface',
  brep(hostFace: Shape, wire: Shape, options?: FaceOnSurfaceOptions) {
    return faceOnSurfaceBrep(hostFace, wire, options)
  },
  kernel: 'occt',
  argNames: ['hostFace', 'wire', 'options'],
  argKeys: ['holes', 'orientation', 'tol', 'pcurveMode', 'adaptivePcurve'],
  paramDims: { tol: 'length' },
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
 *
 * 与 `cad.faceOnSurface` / `cad.faceOn` 的区别：本 op 只给一条空间闭合 wire 求一张
 * 自由填充面，**不指定宿主曲面**；若要让面贴在指定曲面上（例如圆柱面、球面裁剪片），
 * 请用 `cad.faceOnSurface(hostFace, wire, { holes })` 或 `cad.faceOn(host, uvFace)`。
 * 误用反例：`cad.nonPlanarFace(wire)` 期待得到宿主圆柱面上的一张裁剪面 —— 得到的只是
 * 通用填充面，不保证曲率/贴合；应改用 `cad.faceOnSurface(cylFace, wire)`。
 *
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
  kernel: 'occt',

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
  kernel: 'occt',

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
  kernel: 'occt',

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
  kernel: 'occt',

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
  kernel: 'occt',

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
