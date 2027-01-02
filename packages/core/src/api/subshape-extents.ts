/**
 * K-02: directional sub-shape extents and deduplicated vertices.
 *
 * Extents are exact projections along an arbitrary unit direction built from the
 * existing kernel primitives: rotate each sub-shape with `located` and read the
 * axis-aligned bounding box on the rotated shape (`getBoundingBox` with
 * `precise: true, useTriangulation: false`). Vertices use their exact kernel
 * position; degenerate edges use their endpoint vertices instead of curve
 * evaluation (a degenerate edge has no 3D curve).
 *
 * @platform occt — 本文件调用 occt-wasm 原生 located / getBoundingBox / vertexPosition。
 */

import type { ShapeHandle } from 'occt-wasm'
import type { BrepHandle } from '../brep/engine/types'
import type { Shape, Vec3 } from '../shape/types'
import { brepOf } from '../shape'
import { getOcctKernel, toOcctShapeHandle } from '../occt-kernel/occtKernel'
import { assertKernelFor } from './internal/l3-bridge'
import { FaijsError, faijsError } from './faijs-error'

/** Sub-shape kind accepted by `subShapeExtents` (includes `wire`). */
export type SubShapeKind = 'solid' | 'shell' | 'face' | 'wire' | 'edge' | 'vertex'

const ALL_SUB_SHAPE_KINDS: readonly SubShapeKind[] = ['solid', 'shell', 'face', 'wire', 'edge', 'vertex']
const DEFAULT_SUB_SHAPE_KINDS: readonly SubShapeKind[] = ['solid', 'shell', 'face', 'edge', 'vertex']

/** Options for `subShapeExtents`. */
export interface SubShapeExtentsOptions {
  /** Projection direction (normalized internally; must be a finite non-zero length-3 vector). */
  dir: Vec3
  /** Sub-shape kinds to measure. Defaults to all kinds except `wire`, in this order: solid, shell, face, edge, vertex. */
  kinds?: SubShapeKind[]
  /** Optional ordinal whitelist applied to every selected kind; values past the kind count are ignored. */
  ordinals?: number[]
}

/** One sub-shape's extent along the normalized direction (model units, mm). */
export interface SubShapeExtentItem {
  kind: SubShapeKind
  index: number
  /** Minimum `p · dir` in mm. */
  min: number
  /** Maximum `p · dir` in mm. */
  max: number
  /** True when the source bounding box may include the kernel's B-spline/Bezier fixed enlargement. */
  conservative: boolean
  /** `bbox` for located rotated bounding boxes; `vertex` for exact vertex or degenerate-edge endpoint projections. */
  source: 'bbox' | 'vertex'
  /** Rotated bounding-box lower projection when `source === 'bbox'`. */
  bboxMin?: number
  /** Rotated bounding-box upper projection when `source === 'bbox'`. */
  bboxMax?: number
}

/** Result of `subShapeExtents`. */
export interface SubShapeExtentsResult {
  schemaVersion: 1
  units: 'mm'
  /** Normalized direction used for projection. */
  dir: Vec3
  items: SubShapeExtentItem[]
  /** Aggregated interval over all items; `null` when no items were selected. */
  whole: { min: number; max: number; width: number; conservative: boolean } | null
}

/** Internal entry accepted by the shared extents computation. */
export interface SubShapeExtentEntry {
  kind: SubShapeKind
  index: number
  handle: ShapeHandle
}

const EPS = 1e-12

function isFiniteVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
}

/**
 * Validate and normalize a direction vector.
 * @param dir - Candidate direction.
 * @returns Unit direction vector.
 */
export function normalizeExtentsDir(dir: unknown): Vec3 {
  if (!isFiniteVec3(dir)) {
    throw faijsError('E_SUBSHAPE_EXTENTS_BAD_DIR', 'dir must be a finite [x,y,z] vector with length > 0', {
      hint: 'Provide dir as three finite numbers, e.g. [0, 0, 1].',
    })
  }
  const len = Math.hypot(dir[0], dir[1], dir[2])
  if (!(len >= EPS)) {
    throw faijsError('E_SUBSHAPE_EXTENTS_BAD_DIR', `dir must be non-zero, got length ${len}`, {
      hint: 'Provide a non-zero direction vector.',
    })
  }
  return [dir[0] / len, dir[1] / len, dir[2] / len]
}

/**
 * Build the row-major 3x4 rigid rotation matrix whose first row is `d`.
 * @param d - Normalized direction.
 * @returns 12 numbers for `raw.located` (`gp_Trsf` row-major, translation zero).
 */
export function rotationMatrix12ForDir(d: Vec3): number[] {
  const axes: Array<[number, number, number]> = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  let best = axes[0]!
  let bestAbs = Math.abs(axes[0]![0] * d[0] + axes[0]![1] * d[1] + axes[0]![2] * d[2])
  for (let i = 1; i < axes.length; i++) {
    const a = axes[i]!
    const abs = Math.abs(a[0] * d[0] + a[1] * d[1] + a[2] * d[2])
    if (abs < bestAbs) {
      best = a
      bestAbs = abs
    }
  }
  const dot = best[0] * d[0] + best[1] * d[1] + best[2] * d[2]
  const vx = best[0] - dot * d[0]
  const vy = best[1] - dot * d[1]
  const vz = best[2] - dot * d[2]
  const vl = Math.hypot(vx, vy, vz)
  const e2: Vec3 = [vx / vl, vy / vl, vz / vl]
  const e3: Vec3 = [
    d[1] * e2[2] - d[2] * e2[1],
    d[2] * e2[0] - d[0] * e2[2],
    d[0] * e2[1] - d[1] * e2[0],
  ]
  return [
    d[0], d[1], d[2], 0,
    e2[0], e2[1], e2[2], 0,
    e3[0], e3[1], e3[2], 0,
  ]
}

function isBSplineLike(surfaceType: string): boolean {
  const t = surfaceType.toLowerCase()
  return t === 'bspline' || t === 'bezier'
}

function nativeVecToTuple(v: { x: number; y: number; z: number }, context: string): Vec3 {
  const out: Vec3 = [
    v.x === 0 ? 0 : v.x,
    v.y === 0 ? 0 : v.y,
    v.z === 0 ? 0 : v.z,
  ]
  if (!out.every((n) => Number.isFinite(n))) {
    throw faijsError('E_SUBSHAPE_EXTENTS_VERTEX_FAILED', `${context}: kernel returned a non-finite vertex position`, {
      hint: 'The model contains invalid vertex geometry; check the upstream modeling operation.',
    })
  }
  return out
}

function kernelErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function projectPoint(p: Vec3, d: Vec3): number {
  return p[0] * d[0] + p[1] * d[1] + p[2] * d[2]
}

/**
 * Shared extents computation over explicit handles.
 *
 * Handles passed in are borrowed and never released here. Temporary shapes
 * (`located`, per-shape child face queries) are the responsibility of the caller's
 * checkpoint / releaseSince scope when one exists. Callers must validate and
 * normalize `dir` first.
 *
 * @param raw - Active OCCT kernel facade.
 * @param entries - Sub-shape entries with global ordinals.
 * @param dir - Normalized direction vector.
 * @param matrix12 - Precomputed rotation matrix from `rotationMatrix12ForDir`.
 * @param surfaceTypeOf - Optional cached surface type lookup for conservative flags.
 * @returns One extent item per entry, in input order.
 */
export function computeExtentsForHandles(
  raw: ReturnType<typeof getOcctKernel>,
  entries: SubShapeExtentEntry[],
  dir: Vec3,
  matrix12: number[],
  surfaceTypeOf?: (faceHandle: ShapeHandle) => string,
): SubShapeExtentItem[] {
  const surfaceType = surfaceTypeOf ?? ((h: ShapeHandle) => String(raw.surfaceType(h)))
  const items: SubShapeExtentItem[] = []

  for (const entry of entries) {
    const { kind, index, handle } = entry

    if (kind === 'vertex') {
      let vp: { x: number; y: number; z: number }
      try {
        vp = raw.vertexPosition(handle)
      } catch (err) {
        throw faijsError('E_SUBSHAPE_EXTENTS_VERTEX_FAILED', `vertex ${index}: ${kernelErrorMessage(err)}`, {
          hint: 'The kernel could not read the vertex position.',
        })
      }
      const p = nativeVecToTuple(vp, `vertex ${index}`)
      const proj = projectPoint(p, dir)
      items.push({ kind, index, min: proj, max: proj, conservative: false, source: 'vertex' })
      continue
    }

    if (kind === 'edge') {
      let deg: boolean
      try {
        deg = raw.isDegenerate(handle)
      } catch (err) {
        throw faijsError('E_SUBSHAPE_EXTENTS_BBOX_FAILED', `edge ${index}: ${kernelErrorMessage(err)}`, {
          hint: 'The kernel could not inspect the edge.',
          details: { kind, index, kernelMessage: kernelErrorMessage(err) },
        })
      }
      if (deg) {
        const verts = raw.getSubShapes(handle, 'vertex')
        if (verts.length === 0) {
          throw faijsError('E_SUBSHAPE_EXTENTS_BBOX_FAILED', `degenerate edge ${index} has no vertices`, {
            hint: 'A degenerate edge must have at least one endpoint vertex.',
            details: { kind, index, kernelMessage: 'degenerate edge has no vertices' },
          })
        }
        let min = Infinity
        let max = -Infinity
        for (const vh of verts) {
          const p = nativeVecToTuple(raw.vertexPosition(vh), `edge ${index} vertex`)
          const proj = projectPoint(p, dir)
          if (proj < min) min = proj
          if (proj > max) max = proj
        }
        items.push({ kind, index, min, max, conservative: false, source: 'vertex' })
        continue
      }
    }

    let conservative = false
    try {
      if (kind === 'face') {
        conservative = isBSplineLike(surfaceType(handle))
      } else if (kind === 'wire' || kind === 'shell' || kind === 'solid') {
        const faces = raw.getSubShapes(handle, 'face')
        for (const fh of faces) {
          if (isBSplineLike(surfaceType(fh))) {
            conservative = true
            break
          }
        }
      }
    } catch (err) {
      throw faijsError('E_SUBSHAPE_EXTENTS_BBOX_FAILED', `${kind} ${index}: ${kernelErrorMessage(err)}`, {
        hint: 'The kernel could not inspect sub-shape surface types.',
        details: { kind, index, kernelMessage: kernelErrorMessage(err) },
      })
    }

    let rot: ShapeHandle | null = null
    try {
      rot = raw.located(handle, matrix12)
      const box = raw.getBoundingBox(rot, { precise: true, useTriangulation: false })
      const min = box.xmin
      const max = box.xmax
      if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) {
        throw faijsError('E_SUBSHAPE_EXTENTS_BBOX_FAILED', `${kind} ${index}: invalid rotated bounding box x-range [${min}, ${max}]`, {
          hint: 'The kernel returned an invalid bounding box; check the input geometry and direction.',
          details: { kind, index, kernelMessage: `invalid rotated bounding box x-range [${min}, ${max}]` },
        })
      }
      items.push({
        kind,
        index,
        min,
        max,
        conservative,
        source: 'bbox',
        bboxMin: min,
        bboxMax: max,
      })
    } catch (err) {
      if (err instanceof FaijsError) throw err
      const msg = kernelErrorMessage(err)
      throw faijsError('E_SUBSHAPE_EXTENTS_BBOX_FAILED', `${kind} ${index}: ${msg}`, {
        hint: 'The kernel could not compute an exact bounding box for this sub-shape.',
        details: { kind, index, kernelMessage: msg },
      })
    } finally {
      if (rot !== null) {
        try { raw.release(rot) } catch { /* best-effort */ }
      }
    }
  }

  return items
}

function summarizeWhole(items: SubShapeExtentItem[]): SubShapeExtentsResult['whole'] {
  if (items.length === 0) return null
  let min = Infinity
  let max = -Infinity
  let conservative = false
  for (const item of items) {
    if (item.min < min) min = item.min
    if (item.max > max) max = item.max
    if (item.conservative) conservative = true
  }
  return { min, max, width: max - min, conservative }
}

/**
 * Projected extents of sub-shapes along an arbitrary direction.
 *
 * @group 测量
 * @inputs 2
 * @async false
 * @qual ok
 * @name subShapeExtents
 * @note Platform op: OCCT only. Directions are normalized; results are in mm.
 *       Uses rotated exact bounding boxes, except vertices and degenerate edges
 *       which use exact vertex positions.
 * @returns object `{ schemaVersion, units, dir, items, whole }`.
 * @param shape - Shape whose sub-shapes are measured. type:Shape required:true
 * @param options - `{ dir, kinds?, ordinals? }`. type:object required:true
 * @example
 * const r = cad.subShapeExtents(part0, { dir: [0, 0, 1], kinds: ['face', 'edge'] })
 * console.log(r.whole?.width)
 */
export function subShapeExtents(shape: Shape, options: SubShapeExtentsOptions): SubShapeExtentsResult {
  assertKernelFor('subShapeExtents', 'occt')
  const root = brepOf(shape) as BrepHandle | undefined
  if (root === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'subShapeExtents requires a BREP handle (mesh-only shape has none)', {
      hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape。',
    })
  }
  if (options === null || typeof options !== 'object') {
    throw faijsError('E_SUBSHAPE_EXTENTS_BAD_DIR', 'options must be an object with a dir field', {
      hint: 'Pass { dir: [x, y, z], ... }.',
    })
  }
  const dir = normalizeExtentsDir(options.dir)

  let kinds: SubShapeKind[] = [...DEFAULT_SUB_SHAPE_KINDS]
  if (options.kinds !== undefined) {
    if (!Array.isArray(options.kinds)) {
      throw faijsError('E_SUBSHAPE_EXTENTS_BAD_KIND', 'kinds must be an array of sub-shape kind names', {
        hint: `Valid kinds: ${ALL_SUB_SHAPE_KINDS.join(', ')}.`,
      })
    }
    const seen = new Set<SubShapeKind>()
    kinds = []
    for (const rawKind of options.kinds) {
      if (typeof rawKind !== 'string' || !ALL_SUB_SHAPE_KINDS.includes(rawKind as SubShapeKind)) {
        throw faijsError('E_SUBSHAPE_EXTENTS_BAD_KIND', `unknown sub-shape kind ${JSON.stringify(rawKind)}`, {
          hint: `Valid kinds: ${ALL_SUB_SHAPE_KINDS.join(', ')}.`,
        })
      }
      const k = rawKind as SubShapeKind
      if (!seen.has(k)) {
        seen.add(k)
        kinds.push(k)
      }
    }
  }

  let ordinalFilter: Set<number> | null = null
  if (options.ordinals !== undefined) {
    if (!Array.isArray(options.ordinals)) {
      throw faijsError('E_SUBSHAPE_EXTENTS_BAD_ORDINAL', 'ordinals must be an array of non-negative integers', {
        hint: 'Pass integers >= 0.',
      })
    }
    ordinalFilter = new Set<number>()
    for (const ord of options.ordinals) {
      if (typeof ord !== 'number' || !Number.isInteger(ord) || ord < 0) {
        throw faijsError('E_SUBSHAPE_EXTENTS_BAD_ORDINAL', `ordinal must be a non-negative integer, got ${JSON.stringify(ord)}`, {
          hint: 'Pass integers >= 0.',
        })
      }
      ordinalFilter.add(ord)
    }
  }

  const raw = getOcctKernel()
  const mark = raw.checkpoint()
  try {
    const rootH = toOcctShapeHandle(root)
    const entries: SubShapeExtentEntry[] = []
    for (const kind of kinds) {
      let handles: ShapeHandle[]
      try {
        handles = raw.getSubShapes(rootH, kind)
      } catch (err) {
        throw faijsError('E_SUBSHAPE_EXTENTS_BBOX_FAILED', `${kind}: ${kernelErrorMessage(err)}`, {
          hint: 'The kernel could not enumerate sub-shapes of this kind.',
          details: { kind, kernelMessage: kernelErrorMessage(err) },
        })
      }
      for (let i = 0; i < handles.length; i++) {
        if (ordinalFilter !== null && !ordinalFilter.has(i)) continue
        entries.push({ kind, index: i, handle: handles[i]! })
      }
    }
    const matrix12 = rotationMatrix12ForDir(dir)
    const items = computeExtentsForHandles(raw, entries, dir, matrix12)
    return {
      schemaVersion: 1,
      units: 'mm',
      dir,
      items,
      whole: summarizeWhole(items),
    }
  } finally {
    raw.releaseSince(mark)
  }
}

/**
 * Deduplicated vertex positions of a shape, in `getSubShapes(shape, 'vertex')` order.
 *
 * Deduplication uses exact coordinate values (`-0` normalized to `0`), without a
 * distance tolerance. This is a geometry point list and is independent from the
 * `cad.vertices` selector.
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name subShapeVertices
 * @note Platform op: OCCT only.
 * @returns Vec3[] First-occurrence deduplicated vertex coordinates `[x, y, z]`.
 * @param shape - Shape whose vertices are collected. type:Shape required:true
 * @example
 * const points = cad.subShapeVertices(part0)
 */
export function subShapeVertices(shape: Shape): Vec3[] {
  assertKernelFor('subShapeVertices', 'occt')
  const root = brepOf(shape) as BrepHandle | undefined
  if (root === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'subShapeVertices requires a BREP handle (mesh-only shape has none)', {
      hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape。',
    })
  }
  const raw = getOcctKernel()
  const mark = raw.checkpoint()
  try {
    const vertices = raw.getSubShapes(toOcctShapeHandle(root), 'vertex')
    const out: Vec3[] = []
    const seen = new Set<string>()
    for (let i = 0; i < vertices.length; i++) {
      let vp: { x: number; y: number; z: number }
      try {
        vp = raw.vertexPosition(vertices[i]!)
      } catch (err) {
        throw faijsError('E_SUBSHAPE_EXTENTS_VERTEX_FAILED', `vertex ${i}: ${kernelErrorMessage(err)}`, {
          hint: 'The kernel could not read a vertex position.',
        })
      }
      const pt = nativeVecToTuple(vp, `vertex ${i}`)
      const key = `${pt[0]},${pt[1]},${pt[2]}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(pt)
    }
    return out
  } finally {
    raw.releaseSince(mark)
  }
}
