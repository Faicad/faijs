/**
 * Shared `PlaneSpec` resolution & `I_SKETCH_FRAME` diagnostic for 2D profile placement.
 *
 * Extracted from `api/sketch-on-plane.ts` (P1-5 runtime cycle break): `profile.ts` and
 * `plane-frame.ts` both need plane-spec resolution while `sketch-on-plane.ts` needs
 * contour helpers from `profile.ts`. Keeping these pure plane-frame helpers in a leaf
 * module breaks the `profile ↔ sketch-on-plane` runtime value-import SCC without
 * changing any public export or runtime behaviour.
 * @module
 */
import { namedPlane, makePlane, toVec3, type Plane, type Vec3Input } from '../../geometry2d/bridge/plane'
import { reportRuntimeNotice } from '../../runtime-state'
import { faijsError } from '../faijs-error'

/** A plane given by a named plane and/or an explicit frame (coords accept both array and `{x,y,z}`). */
export interface PlaneSpec {
  /** Named plane alias (`name` kept for backward compatibility; `plane` is the unified P0-4 spelling). */
  name?: string
  /** Named plane (`'XY'` / `'YZ'` / `'ZX'` / `'XZ'` / `'YX'` / `'ZY'` / `'front'` …；与 CadQuery Plane.named 一致，如 ZX 法向 +Y、XZ 法向 -Y). */
  plane?: string
  /** World-coordinate origin (default [0,0,0]; array `[x,y,z]` or `{x,y,z}`); offset is applied after origin along the plane normal. */
  origin?: Vec3Input
  /** Offset along the plane's positive normal (mm); effective origin = (origin ?? [0,0,0]) + offset * normal. */
  offset?: number
  /** Explicit normal (used with an explicit frame; array or `{x,y,z}`). */
  normal?: Vec3Input
  /** Explicit in-plane X axis (auto-derived when omitted; array or `{x,y,z}`). */
  xAxis?: Vec3Input
}

/**
 * Return the named-plane component of a PlaneSpec/string, if any (used by diagnostics).
 * @param spec - plane spec or named plane string.
 * @returns named plane string, or undefined.
 */
export function planeSpecName(spec: PlaneSpec | string | undefined): string | undefined {
  if (typeof spec === 'string') return spec
  if (!spec) return undefined
  return spec.plane ?? spec.name
}

/**
 * Resolve a `PlaneSpec` (or a bare named-plane string) to a plane frame.
 *
 * 2026-12-13：裸字符串形态（`plane: 'XZ'`）过去被静默当成 XY——`planeSpec.origin`
 * 在字符串上是 undefined，`.name`/`.normal` 同样取不到，直接落到最后的 XY 兜底。
 * 现在字符串按 NAMED_PLANES 解析；未知名由 `namedPlane` 抛清晰错误，不再静默。
 *
 * @param planeSpec - the user-facing plane spec (named-plane string, or named plane and/or explicit frame).
 * @param fallbackOrigin - the origin used when `planeSpec.origin` is absent (default [0,0,0]).
 * @returns the resolved plane frame.
 */
export function resolvePlane(planeSpec: PlaneSpec | string, fallbackOrigin: Vec3Input = [0, 0, 0]): Plane {
  if (typeof planeSpec === 'string') return namedPlane(planeSpec, toVec3(fallbackOrigin))
  const name = planeSpec.plane ?? planeSpec.name
  if (planeSpec.plane !== undefined && planeSpec.name !== undefined && planeSpec.plane !== planeSpec.name) {
    throw faijsError('E_PLANE_SPEC_CONFLICT', `plane spec gives both plane:"${planeSpec.plane}" and name:"${planeSpec.name}" — keep only one`, { hint: '平面规格不要同时给 name 与 plane/normal：要么用命名平面，要么用显式 origin/normal。' })
  }
  if (name !== undefined && planeSpec.normal !== undefined) {
    throw faijsError('E_PLANE_SPEC_CONFLICT', `plane spec mixes named plane "${name}" with explicit normal — use either { plane, origin?, offset? } or { origin, normal, xAxis? }`, { hint: '平面规格不要同时给 name 与 plane/normal：要么用命名平面，要么用显式 origin/normal。' })
  }
  const offset = planeSpec.offset ?? 0
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    throw faijsError('E_PLANE_SPEC_BAD_OFFSET', `plane offset must be a finite number (mm), got ${String(planeSpec.offset)}`, { hint: '平面的 offset 必须为有限数值（mm）：请传入有效数字偏移。' })
  }
  const baseOrigin = planeSpec.origin ?? fallbackOrigin
  let resolved: Plane
  if (name !== undefined) {
    resolved = namedPlane(name, baseOrigin)
  } else if (planeSpec.normal !== undefined) {
    resolved = makePlane(baseOrigin, planeSpec.normal, planeSpec.xAxis)
  } else {
    resolved = namedPlane('XY', baseOrigin)
  }
  if (offset === 0) return resolved
  const o = resolved.origin
  const n = resolved.zDir
  return {
    ...resolved,
    origin: { x: o.x + offset * n.x, y: o.y + offset * n.y, z: o.z + offset * n.z },
  }
}

/**
 * Emit the unified `I_SKETCH_FRAME` diagnostic when `diagnose:true` is requested on
 * profile / beginSketch / createSketch / sketchOnPlane.
 * @param plane - resolved plane frame.
 * @param planeName - optional named plane label.
 * @param op - op name for the notice.
 * @param diagnose - emit only when true.
 * @returns nothing.
 */
export function reportSketchFrame(
  plane: Plane,
  planeName: string | undefined,
  op: string,
  diagnose: boolean | undefined,
): void {
  if (diagnose !== true) return
  const v = (p: { x: number; y: number; z: number }): [number, number, number] => [p.x, p.y, p.z]
  const origin = v(plane.origin)
  const normal = v(plane.zDir)
  const xAxis = v(plane.xDir)
  const yAxis = v(plane.yDir)
  const axisName = (vec: readonly number[]): string => {
    if (Math.abs(vec[0]!) > 1e-9) return vec[0]! > 0 ? '+X' : '-X'
    if (Math.abs(vec[1]!) > 1e-9) return vec[1]! > 0 ? '+Y' : '-Y'
    if (Math.abs(vec[2]!) > 1e-9) return vec[2]! > 0 ? '+Z' : '-Z'
    return `(${vec.join(', ')})`
  }
  const parts = [
    planeName !== undefined ? `plane=${planeName}` : null,
    `origin=(${origin.join(', ')})`,
    `normal=(${normal.join(', ')})`,
    `xAxis=(${xAxis.join(', ')})`,
    `yAxis=(${yAxis.join(', ')})`,
    'world = origin + x*xAxis + y*yAxis',
    `extrude default direction ${axisName(normal)}`,
  ].filter((s): s is string => s !== null)
  reportRuntimeNotice(`[faijs] ${op} sketch frame: ${parts.join('; ')}`, {
    code: 'I_SKETCH_FRAME',
    severity: 'info',
    op,
    details: { plane: planeName, origin, normal, xAxis, yAxis, extrudeDefaultDirection: normal, mapping: 'world = origin + x*xAxis + y*yAxis' },
  })
}
