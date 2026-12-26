/**
 * `cad.sketchOnFace`: place 2D contours onto a **planar** face of an existing
 * solid (E3 placement), engine-neutral.
 *
 * 2026-10-09 split: `sketchOnFace` now owns the *planar* case only and carries
 * **no `engines` declaration** — it is a common op, available on the OCCT BREP
 * engine and the brepkit BREP engine. The
 * curved / UV-conform capability (map into the face's `(u,v)` domain + snap to
 * the surface via `fixWireOnFace`, which needs OCCT) moved to
 * `cad.sketchOnSurface` (`engines: ['occt']`).
 *
 * For a planar face the contour is laid on the face's own plane frame via
 * `assembleWireOnFace` (identity `original` scale mode, or `bounds`/`native`
 * where the engine exposes a finite UV domain) and wrapped as a face with
 * `makeFace` — exact, no surface snapping needed. Non-planar faces are refused
 * up front with a pointer to `cad.sketchOnSurface`.
 *
 * A planar face is required; curved faces are rejected up front with a pointer
 * to `cad.sketchOnSurface`. Mesh-side placement lives in `@faicad/faijs-mesh`.
 * @module
 */
import type { Shape } from '../shape/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'
import { getOcctBrepApi } from '../brep/handle-bridge'
import { solidToShape } from '../brep/brep-ops'
import { fromBrep, fromBrepCurve, fromBrepFace, brepOf } from '../shape'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import { TopoRefError, resolveTopoRef, type FaceTopoRef } from '../topology/naming'
import { buildEdgeResolutionContext } from './topo-resolve'
import { resolveSelectorToFaceRefs } from './selectors-to-refs'
import { Blueprint } from '../geometry2d/blueprint'
import { CompoundBlueprint } from '../geometry2d/compound-blueprint'
import { organiseBlueprints } from '../geometry2d/organise'
import { assembleWireOnFace, type FaceScaleMode } from '../geometry2d/bridge/on-surface'
import type { } from '../geometry2d/bridge/lift-on-plane'
import { profileSegToCurve, type ProfileSegLike } from '../geometry2d/adapt'
import { ensureClosedBlueprints } from './internal/contour-closure'
import { assertProfileParams, type ProfileLoop } from './profile'
import { contoursDimSpec } from '../sketch/dim-spec.js'
import { BrepUnsupportedError, getCurrentStmt, getBackends } from '../runtime-state'
import { FaijsError } from './faijs-error'

/** A face selector on a target solid: a 1-based ordinal (FreeCAD `FaceN` /
 * current kernel snapshot only), a `cad.faceRef` result, or a CadQuery face selector
 * string (e.g. `">Z"` — precision chain, resolved on `on`). */
export type FaceSelector = number | FaceTopoRef | string

/** Contour loops + the target face for `cad.sketchOnFace`. */
export interface SketchOnFaceParams {
  /** Ordered 2D closed contours (same shape as `cad.profile` / `cad.sketchOnPlane`). */
  contours: ProfileLoop[]
  /** The target solid on which the host face lives. */
  on: Shape
  /** The host face: a FaceTopoRef (UI-picked literal), a CadQuery face selector string (e.g. ">Z", resolved on `on`), or a 1-based face ordinal (current kernel snapshot only). */
  face: FaceSelector
  /** How 2D coords map onto the face UV space: `'original'` (identity) | `'bounds'`/`'native'` (affine-fit). */
  scaleMode?: FaceScaleMode
  /** Result shape: `'face'` (default) builds a face on the contour; `'wire'` returns the outer-loop wire only. */
  as?: 'face' | 'wire'
}

/**
 * Resolve a face on `on` to its live BREP handle (1-based ordinal, `cad.faceRef`,
 * or CadQuery face selector string resolved on `on`).
 * @param kernel - the BREP engine surface.
 * @param on - the target solid shape.
 * @param selector - the face ordinal, `cad.faceRef` result, or selector string.
 * @returns the live face handle.
 */
export function resolveFaceHandle(kernel: BrepEngineApi, on: Shape, selector: FaceSelector): BrepHandle {
  const solid = brepOf(on) as BrepHandle | undefined
  if (solid === undefined) {
    throw new TopoRefError('E_TOPO_MESH_UNSUPPORTED', 'face', 'sketchOnFace: target `on` has no BREP solid')
  }
  if (typeof selector === 'number') {
    const faces = kernel.getSubShapes(solid, 'face')
    if (!Number.isInteger(selector) || selector < 1 || selector > faces.length) {
      throw new TopoRefError(
        'E_TOPO_NOT_FOUND',
        'face',
        `sketchOnFace: face ordinal ${selector} out of range [1, ${faces.length}]`,
      )
    }
    return faces[selector - 1] as BrepHandle
  }
  if (typeof selector === 'string') {
    // CadQuery 面选择器字符串（精度链）：在 `on` 上解析为单个宿主面。
    const refs = resolveSelectorToFaceRefs(on, selector)
    if (refs.length === 0) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `sketchOnFace: selector "${selector}" matched no face on target`)
    }
    if (refs.length > 1) {
      throw new TopoRefError(
        'E_TOPO_NOT_FOUND',
        'face',
        `sketchOnFace: selector "${selector}" matched ${refs.length} faces; the host face must be unique`,
      )
    }
    const ctx = buildEdgeResolutionContext(kernel, on as object)
    if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'sketchOnFace: input has no naming context')
    const resolved = resolveTopoRef(refs[0]!, ctx)
    if (resolved.handle === undefined) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'sketchOnFace: selector-resolved face ref resolved to no live handle')
    }
    return resolved.handle as BrepHandle
  }
  if (selector.kind !== 'face') {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'sketchOnFace: selector must be a face ordinal, a selector string, or a face ref')
  }
  const ctx = buildEdgeResolutionContext(kernel, on as object)
  if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'sketchOnFace: input has no naming context')
  const resolved = resolveTopoRef(selector, ctx)
  if (resolved.handle === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'sketchOnFace: face ref resolved to no live handle')
  }
  return resolved.handle as BrepHandle
}

/**
 * Make the placed face inherit the host face's outward orientation: surface
 * normals must point the same way, otherwise the resulting face — and any prism
 * extruded from it — carries a reversed shell whose OCCT volume collapses to ~0.
 * @param kernel - the BREP engine surface.
 * @param host - the host face handle (its normal is the reference).
 * @param face - the face built on the host surface.
 * @returns a handle to the (possibly re-oriented) face.
 */
export function orientLikeHost(kernel: BrepEngineApi, host: BrepHandle, face: BrepHandle): BrepHandle {
  const a = kernel.surfaceNormal(host, 0, 0)
  const b = kernel.surfaceNormal(face, 0, 0)
  const dot = a.x * b.x + a.y * b.y + a.z * b.z
  return dot < 0 ? (kernel as import('../brep/engine/primitives').OcctBrepEngineApi).reverseShape(face) : face
}

/**
 * Build one planar face (outer + optional holes) on the host **planar** face for
 * an organised contour entry. No surface snapping (`fixWireOnFace`) is needed:
 * the wire from `assembleWireOnFace` already lies in the face's plane, so
 * `makeFace` is exact.
 * @param kernel - the BREP engine surface.
 * @param host - the resolved live host face handle.
 * @param mode - the face-scale mode (`original` everywhere; `bounds`/`native` only where the engine exposes a finite UV domain).
 * @param entry - the organised contour entry (outer + optional holes).
 * @returns the built face handle.
 */
function buildPlanarFaceOnHost(
  kernel: BrepEngineApi,
  host: BrepHandle,
  mode: FaceScaleMode,
  entry: Blueprint | CompoundBlueprint,
): BrepHandle {
  const outerBp = entry instanceof CompoundBlueprint ? entry.blueprints[0]! : entry
  const outerWire = assembleWireOnFace(kernel, host, mode, outerBp).wire
  let face = orientLikeHost(kernel, host, kernel.makeFace(outerWire))
  if (entry instanceof CompoundBlueprint) {
    const holes = entry.blueprints.slice(1).map((h) => assembleWireOnFace(kernel, host, mode, h).wire as never)
    if (holes.length > 0) face = kernel.addHolesInFace(face, holes)
  }
  return face
}

/**
 * Build a 3D Shape from closed contours placed on the host **planar** face.
 * @param kernel - the BREP engine surface.
 * @param params - contour loops + target solid + face + scale mode.
 * @returns Shape on the target face (face, or the outer wire when `as:'wire'`).
 * @throws {BrepUnsupportedError} when the host face is not planar (use `cad.sketchOnSurface`).
 */
export function buildSketchOnFaceWith(kernel: BrepEngineApi, params: SketchOnFaceParams): Shape {
  const host = resolveFaceHandle(kernel, params.on, params.face)
  const mode = params.scaleMode ?? 'original'

  // Planar-only gate: the curved / UV-conform capability moved to `cad.sketchOnSurface`.
  const surface = kernel.surfaceType(host)
  if (surface !== 'plane') {
    throw new BrepUnsupportedError(
      `E_BREP_UNSUPPORTED: cad.sketchOnFace only supports planar faces (got surfaceType '${surface}'). ` +
      'Use cad.sketchOnSurface for curved/UV-conform placement.',
      getCurrentStmt(),
      'sketchOnFace 只支持平面：曲面或非平面请改用 cad.sketchOnSurface。',
    )
  }
  // brepkit planar faces expose an infinite (±1e6) UV domain, so only the
  // identity 'original' scale mode is meaningful there; OCCT planar faces keep
  // full scaleMode support.
  const engineId = getBackends().config.brepEngineId
  if (engineId === 'brepkit' && mode !== 'original') {
    throw new BrepUnsupportedError(
      `E_BREP_UNSUPPORTED: cad.sketchOnFace on a brepkit planar face only supports scaleMode 'original' ` +
      "(brepkit planar faces have no finite UV domain) — use the default 'original'.",
      getCurrentStmt(),
      "brepkit 的平面面没有有限 UV 域，sketchOnFace 只支持 scaleMode 'original'：去掉自定义 scaleMode，或切换到 OCCT 引擎。",
    )
  }

  let blueprints = params.contours.map(
    (loop) => new Blueprint(loop.segments.map((s) => profileSegToCurve(s as ProfileSegLike))),
  )
  if (params.as !== 'wire') {
    blueprints = ensureClosedBlueprints(blueprints, { op: 'sketchOnFace', close: false })
  }
  const organised = organiseBlueprints(blueprints)

  // 【缺省方向改造】宿主面法向随产物登记：与 orientLikeHost 的对齐口径一致
  // （BREP 侧构建时已强制面向宿主外侧），使后续 extrude 的缺省方向**确定**
  // 等于宿主外法向，不再依赖轮廓绕向或内核 UV 中点回读的符号。
  const hostN = kernel.surfaceNormal(host, 0, 0)
  const planeNormal: [number, number, number] = [hostN.x, hostN.y, hostN.z]

  if (params.as === 'wire') {
    const outer =
      organised.blueprints[0] instanceof CompoundBlueprint
        ? organised.blueprints[0].blueprints[0]!
        : (organised.blueprints[0] as Blueprint)
    const { wire } = assembleWireOnFace(kernel, host, mode, outer)
    return fromBrepCurve(solidToShape(kernel, wire), { solid: wire })
  }

  const faces = organised.blueprints.map((entry) => buildPlanarFaceOnHost(kernel, host, mode, entry))
  if (faces.length === 0) throw new FaijsError("E_SKETCH_ON_FACE_NO_CONTOURS", 'sketchOnFace: no contours to place', { hint: 'sketchOnFace 没有可放置的轮廓：先绘画闭合轮廓再调用。' })
  if (faces.length === 1) {
    const f = faces[0]!
    return fromBrepFace(solidToShape(kernel, f), { solid: f, planeNormal })
  }
  const compound = kernel.makeCompound(faces)
  return fromBrep(solidToShape(kernel, compound), { solid: compound, planeNormal })
}

/**
 * `cad.sketchOnFace`: place 2D contours on a **planar** face of a solid and
 * construct a Shape. Engine-neutral (no `engines` declaration): works on the
 * OCCT BREP engine and the brepkit BREP engine.
 *
 * **产物与消费**：缺省产物是 `face`，`as:'wire'` 是 `wire`；`on` 实体是只读宿主，**不被消费**
 * （面是 2D 产物，R6）。产物同样永不被消费，喂进体积型语句后按 R7 隐式隐藏
 * （`hiddenSource: 'implicit'`）。
 *
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name sketchOnFace
 * @returns Shape on the target face (face, or a wire curve when `as:'wire'`).
 * @param params.contours - ordered 2D closed contours (same shape as `cad.profile`).type:any[] required:true
 * @param params.on - the target solid on which the face lives.type:Shape required:true
 * @param params.face - the host face: FaceTopoRef（UI 拾取产物字面量）| 面选择器字符串（如 ">Z"，在 on 上解析，多面命中抛错）| 1 起序号（仅当前内核快照，禁止用于生成脚本）。type:any required:true
 * @param params.scaleMode - UV mapping: 'original' (identity) | 'bounds'/'native' (affine-fit; OCCT planar only).type:string required:false
 * @param params.as - `'face'` (default) or `'wire'` (outer loop only).type:string required:false
 * @example
 * // loop = 一个闭合 2D 轮廓：{ segments: [{ kind: 'line', x1, y1, x2, y2 }, ...] }
 * const face = cad.sketchOnFace({ contours: [loop], on: cad.box(20, 20, 10), face: '>Z' })
 */
export const sketchOnFace = defineOp({
  brep(params: Record<string, unknown>) {
    assertProfileParams(params)
    return buildSketchOnFaceWith(getOcctBrepApi(), params as unknown as SketchOnFaceParams)
  },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [] } } as Provenance,

  spec: contoursDimSpec(),
})
