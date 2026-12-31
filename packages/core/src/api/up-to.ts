/**
 * api up-to — shared termination-plane machinery for BREP feature ops.
 *
 * `cad.extrude({ upTo })` resolves a target into a single cut plane and trims a
 * long prism against the half-space that keeps the start side. Drilling / pocket
 * / punch-hole needs the same primitive: build an over-long tool, trim it against
 * the same plane, then subtract. Keeping the resolution + trim in one place makes
 * the four target kinds behave identically across those ops.
 *
 * Layering: this is an internal api/ helper (not a public op). It relies on the
 * BREP kernel only; the mesh chain rejects up-to at each op boundary.
 *
 * GOTCHAs preserved from the original extrude implementation:
 * - The long trial length is derived from the plane-to-profile projection, NOT
 *   the profile's own bbox diagonal (a small profile may never reach a far face).
 * - The retained half-space is the side containing the extrusion origin; the
 *   target face normal may point either way relative to the travel direction.
 * - An explicit plane target auto-orients the travel direction toward the plane;
 *   a plane behind the profile produced a wrong-volume solid without this.
 * - farSideBox is an oriented box (local basis u,v,n), not an axis-aligned one.
 */

import { Vec3 as Vec3C, Mat4 } from '../math3d'
import { matrixToArray } from '../brep/brep-ops'
import { getSolidBoundingBox } from '../brep/brep-utils'
import { brepOf } from '../shape'
import type { Shape, Vec3 } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { captureFaceHint } from '../topology/naming'
import { faijsError } from './faijs-error'
import type { EntityRef } from '../topology/entity/types'
import { isEntityRef } from '../topology/entity/ref'
import { topoError } from '../topology/entity/errors'
import { isSelection, type Selection } from './selection'
import { resolveEntityInput } from './internal/resolve-entity-inputs'

function assertPlanarUpToTarget(hint: { surfaceType?: string; center?: readonly number[]; normal?: readonly number[] }, target: UpToTarget): void {
  // Non-planar targets need BRepFeat_MakeDPrism (kernel K-01). Trimming against
  // the tangent plane at the face centre would silently approximate the solid;
  // design principle A-tier: reject with actionable alternatives instead.
  if (hint.surfaceType !== 'plane') {
    const kind = hint.surfaceType ?? 'unknown'
    const selectorExample = target.kind === 'selector' ? target.selector : '>Z'
    throw faijsError(
      'E_UP_TO_NONPLANAR_TARGET',
      `upTo target face is ${kind}, not planar; upTo currently supports planar targets only (surface-to-face needs kernel DPrism K-01)`,
      {
        hint:
          `改用 length / through / 显式平面：` +
          `cad.extrude(profile, { length: 10 }) 或 cad.extrude(profile, { through: true }) 或 ` +
          `cad.extrude(profile, { upTo: { plane: { point: [0, 0, 5], normal: [0, 0, 1] } } })；` +
          `若目标是平面，可写选择器字符串（如 "${selectorExample}"）或 cad.face(base, "top")。`,
        details: { surfaceType: hint.surfaceType ?? null },
      },
    )
  }
}

/** A resolved infinite cut plane: a point on it plus its (normalized) normal. */
export interface CutPlane {
  point: Vec3
  normal: Vec3
}

/** What the caller knows when resolving / trimming an up-to target. */
export interface UpToContext {
  kernel: BrepEngineApi
  /** Support body for `extent` and `selector` targets. */
  base?: Shape
  /** Travel start (profile center for extrude, hole center for drill). */
  origin: Vec3
  /** Normalized travel direction. */
  direction: Vec3
  /** Cut plane shift along its own normal, mm. */
  offset?: number
  /**
   * Travelling profile shape (the face/compound being extruded or the drill /
   * pocket tool section). `extent:'next'` casts ONE ray along `direction`
   * from the profile's surface centre of mass (CadQuery `facesIntersectedByLine`
   * / FreeCAD `Part::findAllFacesCutBy` 口径), so only faces that line actually
   * crosses can terminate the feature. Optional — without it the seed falls
   * back to `origin` and the resolution is the plain centre-projection rule.
   */
  profile?: BrepHandle
}

/**
 * Termination target in canonical form.
 * - `distance` is the legacy numeric form; callers handle it as a plain length.
 * - `face` / `selector` / `extent` / `plane` resolve to a cut plane here.
 */
export type UpToTarget =
  | { kind: 'distance'; value: number }
  | { kind: 'face'; ref: EntityRef }
  | { kind: 'selector'; selector: string }
  | { kind: 'extent'; which: 'first' | 'last' | 'next' }
  | { kind: 'plane'; point: Vec3; normal: Vec3 }

/**
 * Normalize the legacy `ExtrudeUpTo` public shape and the canonical UpToTarget
 * shape into one form. Accepts:
 * - `'last'` / `'first'` → `extent`
 * - any other string → CadQuery face `selector`
 * - `{ plane: { point, normal } }` → `plane`
 * - face `EntityRef` (or single face `Selection`) → `face`
 * - already-canonical `{ kind, ... }` → passed through
 *
 * @param input - the up-to argument as supplied by a caller.
 * @returns the canonical target.
 * @throws Error on an unrecognized shape (no silent fallback).
 */
export function normalizeUpToTarget(input: unknown): UpToTarget {
  if (typeof input === 'string') {
    if (input === 'last' || input === 'first' || input === 'next') {
      return { kind: 'extent', which: input }
    }
    return { kind: 'selector', selector: input }
  }
  if (!input || typeof input !== 'object') {
    throw faijsError('E_UP_TO_BAD_TARGET', 'upTo expects a number-like extent, face ref, plane, or selector string', { hint: 'upTo 只接受数值长度、面引用（EntityRef / Selection / SelectorSpec）、平面对象或选择器字符串；检查目标类型与拼写。' })
  }
  if (isEntityRef(input)) {
    if (input.kind !== 'face') throw faijsError('E_UP_TO_BAD_TARGET', `upTo face EntityRef must have kind 'face' (got ${input.kind})`, { hint: 'upTo 面引用必须是 face 类型的 EntityRef（如 cad.face(base, "top")）。' })
    return { kind: 'face', ref: input }
  }
  if (isSelection(input)) {
    if (input.kind !== 'face') throw faijsError('E_UP_TO_BAD_TARGET', `upTo Selection must be of kind 'face' (got ${input.kind})`, { hint: 'upTo 面选择必须是 face 类型的 Selection（如 cad.faces(base, "top")）。' })
    return { kind: 'face', ref: input.unique() }
  }
  const o = input as Record<string, unknown>
  if ('plane' in o && o.plane && typeof o.plane === 'object') {
    const p = o.plane as { point: Vec3; normal: Vec3 }
    return { kind: 'plane', point: p.point, normal: p.normal }
  }
  // Canonical face wrapper { kind:'face', ref } carrying a face EntityRef (or face Selection).
  if (o.kind === 'face' && o.ref !== undefined && !('shape' in o && 'ordinal' in o)) {
    if (isEntityRef(o.ref) && o.ref.kind === 'face') return { kind: 'face', ref: o.ref }
    if (isSelection(o.ref) && o.ref.kind === 'face') return { kind: 'face', ref: (o.ref as Selection).unique() }
    throw faijsError('E_UP_TO_BAD_TARGET', 'upTo { kind: "face", ref } ref must be a face EntityRef', { hint: 'upTo { kind: "face", ref } 的 ref 必须传 face EntityRef（如 cad.face(base, "top")）。' })
  }
  if (
    o.kind === 'extent' || o.kind === 'selector' || o.kind === 'plane' ||
    o.kind === 'distance'
  ) {
    return input as UpToTarget
  }
  throw faijsError('E_UP_TO_BAD_TARGET', 'unrecognized upTo target object', { hint: 'upTo 只接受面 EntityRef、平面对象、extent 字符串或选择器字符串；检查目标类型与拼写。' })
}

/** bbox diagonal length — the safety margin base for long tools. */
function bboxDiag(bbox: { min: Vec3; max: Vec3 }): number {
  return Math.hypot(bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1], bbox.max[2] - bbox.min[2])
}

/**
 * Oriented half-space box: local z in [-R, 0] along `faceNormal`, rotated into
 * world space so its n=0 end face lies exactly on the target plane. An axis
 * aligned box produced a stepped cut on sloped planes (measured volume 7076 vs
 * 4860 true) — the oriented basis is required for an exact planar trim.
 */
function farSideBox(kernel: BrepEngineApi, faceCenter: Vec3, faceNormal: Vec3, reach: number): BrepHandle {
  const unit = new Vec3C(...faceNormal).normalize()
  const center = new Vec3C(...faceCenter)
  const aux = Math.abs(unit.y) < 0.9 ? new Vec3C(0, 1, 0) : new Vec3C(1, 0, 0)
  const u = new Vec3C().crossVectors(unit, aux).normalize()
  const v = new Vec3C().crossVectors(unit, u).normalize()
  const R = reach
  const box = kernel.makeBoxFromCorners({ x: -R, y: -R, z: -R }, { x: R, y: R, z: 0 })
  const m = new Mat4().makeBasis(u, v, unit).setPosition(center)
  return kernel.transform(box, matrixToArray(m))
}

/**
 * Seed for the `extent:'next'` ray: the profile's **surface centre of mass**,
 * i.e. the area-weighted centroid of its faces.
 *
 * This is the rule shared by the two reference implementations:
 * - CadQuery `facesIntersectedByLine`: `gce_MakeLin(face.Center(), dir)` +
 *   `BRepIntCurveSurface_Inter`;
 * - FreeCAD `Part::findAllFacesCutBy`: the sketch's COG via
 *   `BRepGProp::SurfaceProperties`, then the same intersector.
 *
 * A single line through that point is the whole judge — not a per-face fan.
 * That is exactly what makes a multi-contour profile work: a two-jaw profile
 * whose jaws have comparable area has its COG in the void between them, so the
 * COG line sails past both jaws' local entry features and reaches the real
 * termination face. Measured case `freecad-ba7b2958b8`: per-face / contour
 * seeds hit the near jaw's entry chamfer (t≈3.6) first and trimmed the tool
 * ~119 mm short; the COG line goes through to the far cap (t=248), matching
 * the FreeCAD truth.
 *
 * Returns `undefined` when the profile exposes no faces; the caller then
 * falls back to `ctx.origin`.
 */
function profileSeed(kernel: BrepEngineApi, profile: BrepHandle): Vec3 | undefined {
  const faces = kernel.getSubShapes(profile, 'face')
  if (faces.length === 0) return undefined
  let sumW = 0
  let ax = 0
  let ay = 0
  let az = 0
  for (const face of faces) {
    const c = kernel.surfaceCenterOfMass(face)
    // Area weight = surface COG (FreeCAD computes it on the sketch shape as a
    // whole). Fall back to an unweighted mean if a face area is unavailable.
    let w = 1
    try {
      const a = kernel.getSurfaceArea(face)
      if (Number.isFinite(a) && a > 0) w = a
    } catch {
      w = 1
    }
    ax += c.x * w
    ay += c.y * w
    az += c.z * w
    sumW += w
  }
  if (!(sumW > 0)) return undefined
  return [ax / sumW, ay / sumW, az / sumW]
}

/**
 * Walk one ray through the base and enumerate the faces it crosses, in order
 * of increasing distance.
 *
 * `castRays` reports only the **first** hit per ray, so the walk restarts a
 * hair beyond each crossing — the bounded stand-in for FreeCAD's
 * `BRepIntCurveSurface_Inter`, which enumerates every face an infinite line
 * meets in a single pass. Crossings closer than `advanceEps` (a grazing hit,
 * or the face the seed itself lies on) are stepped over without being
 * recorded.
 */
function walkRayCrossings(
  cast: NonNullable<BrepEngineApi['castRays']>,
  baseSolid: BrepHandle,
  seed: Vec3,
  dir: Vec3C,
  length: number,
  tol: number,
): { distance: number; face: number }[] {
  const out: { distance: number; face: number }[] = []
  const advanceEps = Math.max(tol * 4, length * 1e-9, 1e-9)
  let ox = seed[0]
  let oy = seed[1]
  let oz = seed[2]
  let travelled = 0
  const MAX_CROSSINGS = 256
  while (out.length < MAX_CROSSINGS && travelled < length) {
    const remaining = length - travelled
    const hit = cast(
      baseSolid,
      [{
        origin: { x: ox, y: oy, z: oz },
        direction: { x: dir.x * remaining, y: dir.y * remaining, z: dir.z * remaining },
      }],
      tol,
    )[0]
    if (hit === null) break
    if (hit.distance > advanceEps) out.push({ distance: travelled + hit.distance, face: hit.face })
    const step = hit.distance + advanceEps
    ox += dir.x * step
    oy += dir.y * step
    oz += dir.z * step
    travelled += step
  }
  return out
}

/**
 * `extent:'next'`: pick the first face the travel direction meets on the base
 * body, judged the way CadQuery / FreeCAD judge it — a curve-surface
 * intersection (`BRepIntCurveSurface_Inter`), not a volume sample or a bare
 * projection.
 *
 * Candidates are the base's cap-like faces (|normal·dir| ≥ 0.5) ahead of the
 * origin along `direction`. When the kernel can cast rays (`castRays`, occt
 * only), ONE ray is fired along `direction` from the profile's surface centre
 * of mass and walked through the base (`walkRayCrossings`), enumerating every
 * face it crosses in distance order; the first crossing that is a candidate
 * cap wins. That is the CadQuery/FreeCAD judgement (`BRepIntCurveSurface_Inter`
 * on the COG line), and it is what makes multi-contour profiles work — the COG
 * of a two-jaw profile sits in the void between the jaws, so the COG line
 * passes both jaws' local entry features and lands on the real termination
 * face. Measured case `freecad-ba7b2958b8`: per-face / contour seeds stopped on
 * the near jaw's entry chamfer (t≈3.6) and trimmed the tool ~119 mm short;
 * the COG line goes through to the far cap (t=248), matching the truth.
 *
 * Crossings within a hair of the start are skipped — the profile may lie on
 * the base surface, making the first "hit" the face it starts on. If casting is
 * unavailable, or no crossing matches a candidate, the plain nearest-candidate
 * rule below is kept as a graceful fallback.
 *
 * @throws Error E_UP_TO_NEXT_NOT_FOUND when no qualifying face is found.
 */
function resolveNextFacePlane(
  kernel: BrepEngineApi,
  baseSolid: BrepHandle,
  ctx: UpToContext,
): { center: Vec3; normal: Vec3 } {
  const dir = new Vec3C(...ctx.direction).normalize()
  const origin = ctx.origin
  const oProj = new Vec3C(...origin).dot(dir)
  const faces = kernel.getSubShapes(baseSolid, 'face')
  const candidates: { face: BrepHandle; center: Vec3; normal: Vec3; t: number; index: number }[] = []
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i]!
    const c = kernel.surfaceCenterOfMass(face)
    const center: Vec3 = [c.x, c.y, c.z]
    const t = new Vec3C(...center).dot(dir) - oProj
    if (t <= 1e-9) continue // behind or at the origin
    const uv = kernel.uvBounds(face)
    const nv = kernel.surfaceNormal(face, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2)
    const nn = new Vec3C(nv.x, nv.y, nv.z).normalize()
    const cos = Math.abs(nn.dot(dir))
    if (cos < 0.5) continue // sideways face, not a termination cap
    candidates.push({ face, center, normal: [nn.x, nn.y, nn.z], t, index: i })
  }
  const cast = kernel.castRays
  if (cast !== undefined && candidates.length > 0) {
    const bb = getSolidBoundingBox(kernel, baseSolid)
    const diag = bboxDiag(bb)
    // One line through the profile's surface COG (the industry rule). Fall back
    // to the travel origin when no profile is supplied.
    const seed = ctx.profile !== undefined ? profileSeed(kernel, ctx.profile) : undefined
    if (seed !== undefined) {
      // Cover every base corner from the seed, plus the diagonal as margin.
      let tFar = 0
      for (const cx of [bb.min[0], bb.max[0]]) {
        for (const cy of [bb.min[1], bb.max[1]]) {
          for (const cz of [bb.min[2], bb.max[2]]) {
            const t = (cx - seed[0]) * dir.x + (cy - seed[1]) * dir.y + (cz - seed[2]) * dir.z
            if (t > tFar) tFar = t
          }
        }
      }
      const L = tFar + diag + 1
      const crossings = walkRayCrossings(cast, baseSolid, seed, dir, L, 1e-7)
      // Skip the crossing at distance≈0 (the face the profile lies on); the
      // first surviving crossing that is a candidate cap wins, in distance
      // order. No match → fall through to the nearest-candidate rule below.
      const entryEps = Math.max(1e-7 * 4, diag * 1e-7, 1e-9)
      for (const cross of crossings) {
        if (cross.distance <= entryEps) continue
        const cand = candidates.find((c) => c.index === cross.face)
        if (cand !== undefined) return { center: cand.center, normal: cand.normal }
      }
    }
  }
  let best: { center: Vec3; normal: Vec3; t: number } | undefined
  for (const cand of candidates) {
    if (best === undefined || cand.t < best.t) best = cand
  }
  if (best === undefined) {
    throw faijsError('E_UP_TO_NEXT_NOT_FOUND', 'no qualifying next face on baseFeature along the travel direction', { hint: 'upTo:"next" 在拉伸方向上没有找到符合条件的下一面：调整方向或改用显式 upTo 目标。' })
  }
  return { center: best.center, normal: best.normal }
}

/**
 * Resolve a canonical target into a cut plane (point already shifted by offset).
 * The returned normal is normalized but keeps the target face's orientation;
 * retained-side selection is done against the travel origin, not this sign.
 *
 * @param target - the canonical up-to target (face/selector/plane/extent).
 * @param ctx - resolution context (base shape, offset, travel origin/direction).
 * @returns the resolved cut plane (center point + normal, offset already applied).
 * @throws Error `E_UP_TO_NO_BASE` when extent/selector targets lack a base.
 * @throws Error `E_SELECTION_EMPTY` / `E_SELECTION_NOT_UNIQUE` when selector resolves to 0 or >1 faces.
 */
export function resolveUpToPlane(target: UpToTarget, ctx: UpToContext): CutPlane {
  const offset = ctx.offset ?? 0
  let center: Vec3
  let normal: Vec3
  switch (target.kind) {
    case 'face': {
      // targetShape = baseFeature（ctx.base）?? 主输入/引用自身 Shape（方案 §2.5 upTo 槽位规则）。
      const targetShape = ctx.base ?? target.ref.shape
      const refs = resolveEntityInput(target.ref, {
        name: 'upTo',
        kind: 'face',
        targetShape,
        allowEmpty: false,
      })
      const supportSolid = brepOf(targetShape) as BrepHandle
      const handle = ctx.kernel.getSubShapes(supportSolid, 'face')[refs[0]!.ordinal]
      if (handle === undefined) {
        throw topoError('E_ENTITY_STALE', `upTo: face ordinal ${refs[0]!.ordinal} has no live handle on support solid`)
      }
      const hint = captureFaceHint(ctx.kernel, handle)
      assertPlanarUpToTarget(hint, target)
      if (!hint.center || !hint.normal) {
        throw topoError('E_ENTITY_STALE', 'upTo: resolved face has no center/normal geometry')
      }
      center = [...hint.center] as Vec3
      normal = [...hint.normal] as Vec3
      break
    }
    case 'selector': {
      const base = ctx.base
      if (base === undefined) {
        throw faijsError('E_UP_TO_NO_BASE', 'upTo selector requires a baseFeature shape', { hint: 'upTo 使用选择器或 "first"/"last" 时必须同时传 baseFeature 实体作为参考基体。' })
      }
      const refs = resolveEntityInput(target.selector, {
        name: 'upTo.selector',
        kind: 'face',
        targetShape: base,
        allowEmpty: false,
      })
      if (refs.length !== 1) {
        throw topoError('E_SELECTION_NOT_UNIQUE', `upTo: selector "${target.selector}" matched ${refs.length} faces; upTo takes exactly one face`)
      }
      const supportSolid = brepOf(base) as BrepHandle
      const handle = ctx.kernel.getSubShapes(supportSolid, 'face')[refs[0]!.ordinal]
      if (handle === undefined) {
        throw topoError('E_ENTITY_STALE', `upTo: selector face ordinal ${refs[0]!.ordinal} has no live handle on baseFeature`)
      }
      const hint = captureFaceHint(ctx.kernel, handle)
      assertPlanarUpToTarget(hint, target)
      if (!hint.center || !hint.normal) {
        throw topoError('E_ENTITY_STALE', 'upTo: selector-resolved face has no center/normal snapshot')
      }
      center = [...hint.center] as Vec3
      normal = [...hint.normal] as Vec3
      break
    }
    case 'plane':
      center = [...target.point] as Vec3
      normal = [...target.normal] as Vec3
      break
    case 'extent': {
      const base = ctx.base
      if (base === undefined) {
        throw faijsError('E_UP_TO_NO_BASE', 'upTo "last"/"first" requires a baseFeature shape', { hint: 'upTo 使用选择器或 "first"/"last" 时必须同时传 baseFeature 实体作为参考基体。' })
      }
      const baseSolid = brepOf(base) as BrepHandle | undefined
      if (baseSolid === undefined) {
        throw faijsError('E_UP_TO_NO_BASE', 'upTo extent requires a baseFeature with a BREP solid', { hint: 'upTo 使用选择器或 "first"/"last" 时必须同时传 baseFeature 实体作为参考基体。' })
      }
      if (target.which === 'next') {
        const next = resolveNextFacePlane(ctx.kernel, baseSolid, ctx)
        center = next.center
        normal = next.normal
        break
      }
      const bb = getSolidBoundingBox(ctx.kernel, baseSolid)
      const n = new Vec3C(...ctx.direction).normalize()
      const c: Vec3 = [
        (bb.min[0] + bb.max[0]) / 2,
        (bb.min[1] + bb.max[1]) / 2,
        (bb.min[2] + bb.max[2]) / 2,
      ]
      const sign = target.which === 'last' ? 1 : -1
      const proj =
        (bb.max[0] - bb.min[0]) * Math.abs(n.x) +
        (bb.max[1] - bb.min[1]) * Math.abs(n.y) +
        (bb.max[2] - bb.min[2]) * Math.abs(n.z)
      center = [
        c[0] + ((n.x * proj) / 2) * sign,
        c[1] + ((n.y * proj) / 2) * sign,
        c[2] + ((n.z * proj) / 2) * sign,
      ]
      normal = [n.x, n.y, n.z]
      break
    }
    case 'distance':
      throw faijsError('E_UP_TO_BAD_TARGET', 'resolveUpToPlane cannot resolve a distance target; callers handle it as a plain length', { hint: 'upTo 只接受数值长度、面引用（EntityRef / Selection / SelectorSpec）、平面对象或选择器字符串；检查目标类型与拼写。' })
  }
  const tn = new Vec3C(...normal).normalize()
  return {
    point: [center[0] + tn.x * offset, center[1] + tn.y * offset, center[2] + tn.z * offset],
    normal: [tn.x, tn.y, tn.z],
  }
}

/**
 * Build an over-long extrusion of `source` along `ctx.direction` and trim it
 * against the resolved cut plane, keeping the side that contains the origin.
 * This is the workhorse used by `extrude` (source = profile face). Trimming an
 * already-built tool (drill / pocket) uses the same retained-side rules.
 *
 * @param kernel - the active BREP kernel.
 * @param source - the profile solid to extrude.
 * @param target - canonical termination target.
 * @param ctx - resolution context (origin / direction / base / offset).
 * @returns the trimmed solid handle.
 * @throws Error E_UP_TO_PARALLEL / E_UP_TO_NO_INTERSECTION on degenerate cases.
 */
export function clipByUpToPlane(
  kernel: BrepEngineApi,
  source: BrepHandle,
  target: UpToTarget,
  ctx: UpToContext,
): BrepHandle {
  const bbox = getSolidBoundingBox(kernel, source)
  const dir = new Vec3C(...ctx.direction).normalize()
  const origin = ctx.origin
  // The profile itself is handed to the resolver: `extent:'next'` seeds its
  // ray cast on the profile's face centres (see resolveNextFacePlane).
  const plane = resolveUpToPlane(target, { ...ctx, profile: source })

  // Explicit plane targets auto-orient toward the plane: a plane behind the
  // profile in local coordinates must reverse the travel direction.
  if (target.kind === 'plane') {
    const tn = new Vec3C(...plane.normal).normalize()
    const dAuto =
      (origin[0] - plane.point[0]) * tn.x +
      (origin[1] - plane.point[1]) * tn.y +
      (origin[2] - plane.point[2]) * tn.z
    const denom = dir.dot(tn)
    if (Math.abs(denom) > 1e-12) {
      const tAuto = -dAuto / denom
      if (tAuto < 0) dir.multiplyScalar(-1)
    }
  }

  const tn = new Vec3C(...plane.normal).normalize()
  const planeD = new Vec3C(...plane.point).dot(tn)
  const dirD = dir.dot(tn)
  if (Math.abs(dirD) < 1e-9) {
    throw faijsError('E_UP_TO_PARALLEL', 'extrusion direction is parallel to the target face plane', { hint: '拉伸/冲孔方向与目标面平行，无法相交；调整方向使其穿过目标面。' })
  }
  const corners: Vec3[] = [
    [bbox.min[0], bbox.min[1], bbox.min[2]],
    [bbox.max[0], bbox.min[1], bbox.min[2]],
    [bbox.min[0], bbox.max[1], bbox.min[2]],
    [bbox.max[0], bbox.max[1], bbox.min[2]],
    [bbox.min[0], bbox.min[1], bbox.max[2]],
    [bbox.max[0], bbox.min[1], bbox.max[2]],
    [bbox.min[0], bbox.max[1], bbox.max[2]],
    [bbox.max[0], bbox.max[1], bbox.max[2]],
  ]
  const tMax = corners
    .map((p) => (planeD - new Vec3C(...p).dot(tn)) / dirD)
    .reduce((a, b) => Math.max(a, b), 0)
  const offset = Math.abs(ctx.offset ?? 0)
  const L = tMax + offset + bboxDiag(bbox) * 0.1 + 1
  const longSolid = kernel.extrude(source, dir.x * L, dir.y * L, dir.z * L)

  return trimToPlane(kernel, longSolid, plane, origin, dir.toArray() as Vec3, bboxDiag(bbox) + offset + 1)
}

/**
 * Trim an already-built long solid (prism or drill tool) against a cut plane,
 * keeping the side that contains the travel origin. This is the shared tail of
 * both `clipByUpToPlane` (extrude) and the drill / pocket tool path.
 *
 * @param kernel - BREP kernel.
 * @param solid - the long solid/tool to trim (consumed and released here).
 * @param plane - the resolved cut plane.
 * @param origin - travel start; the retained side contains this point.
 * @param dir - normalized travel direction (fallback side when origin lies on the plane).
 * @param reachPad - extra half-space reach beyond plane-to-origin distance.
 * @returns the trimmed solid handle.
 * @throws Error E_UP_TO_NO_INTERSECTION when nothing survives the cut.
 */
export function trimToPlane(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  plane: CutPlane,
  origin: Vec3,
  dir: Vec3,
  reachPad: number,
): BrepHandle {
  const tn = new Vec3C(...plane.normal).normalize()
  const d = new Vec3C(...origin).sub(new Vec3C(...plane.point)).dot(tn)
  const dirC = new Vec3C(...dir).normalize()
  // Retained-side normal: the side containing origin (d same sign as tn → +;
  // opposite → -); d≈0 degenerates to the travel direction.
  const keepSide = Math.abs(d) < 1e-9 ? dirC.clone() : tn.clone().multiplyScalar(Math.sign(d))
  const reach = new Vec3C(...plane.point).distanceTo(new Vec3C(...origin)) + reachPad
  // farSideBox covers the opposite of the passed normal, so pass -keepSide.
  const halfspace = farSideBox(kernel, plane.point, [-keepSide.x, -keepSide.y, -keepSide.z], reach)
  const clipped = kernel.common(solid, halfspace)
  kernel.release(solid)
  kernel.release(halfspace)
  // An empty Boolean result may be a null handle or a handle with no geometry
  // on some kernels. Check its volume before asking for a bounding box: the
  // bbox helper logs a kernel error to stderr, which CI treats as a failure.
  let volume = 0
  if (clipped) {
    try {
      volume = kernel.getVolume(clipped)
    } catch {
      volume = 0
    }
  }
  if (!(volume > 1e-9)) {
    if (clipped) kernel.release(clipped)
    throw faijsError('E_UP_TO_NO_INTERSECTION', 'tool does not reach the target face', { hint: 'upTo 的拉伸方向没有穿到目标面/目标位置：确认目标位于拉伸路径上，或增大长度/调整方向。' })
  }
  const clippedBBox = getSolidBoundingBox(kernel, clipped)
  if (!Number.isFinite(bboxDiag(clippedBBox)) || bboxDiag(clippedBBox) < 1e-9) {
    kernel.release(clipped)
    throw faijsError('E_UP_TO_NO_INTERSECTION', 'tool does not reach the target face', { hint: 'upTo 的拉伸方向没有穿到目标面/目标位置：确认目标位于拉伸路径上，或增大长度/调整方向。' })
  }
  return clipped
}
