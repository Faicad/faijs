/**
 * Solid-only volume measurement shared by the measurement roster and runtime.
 *
 * GOTCHA (2026-12-19, plane volume bug): `kernel.getVolume(handle)` on a
 * non-solid handle (face / wire / shell from `cad.profile`, `cad.sketchOnPlane`,
 * `cad.faceFromWire`, …) returns OCCT's non-zero mesh-integral pseudo volume
 * (e.g. a 10×10 planar profile reported ~333.33 mm³). Volume is a property of
 * solids: enumerate `solid` sub-shapes first, return 0 when there are none, and
 * sum the per-solid volumes (a compound carrying several solids sums correctly).
 *
 * Kernel errors propagate to the caller (`probe()` in the roster turns them into
 * an omitted field; runtime wraps the call in try/catch).
 *
 * @module
 */
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'

/**
 * Volume (mm³) of the solid sub-shapes of `handle`; 0 for non-solid geometry.
 *
 * @param kernel - active BREP engine.
 * @param handle - shape handle to measure (solid / compound / face / wire / …).
 * @returns summed volume of solid sub-shapes, or 0 when the shape has no solid.
 */
export function solidVolumeOf(kernel: BrepEngineApi, handle: BrepHandle): number {
  if (typeof kernel.getSubShapes !== 'function') return Number(kernel.getVolume(handle))
  const solids = kernel.getSubShapes(handle, 'solid')
  if (solids.length === 0) return 0
  let sum = 0
  for (const solid of solids) sum += Number(kernel.getVolume(solid))
  return Number.isFinite(sum) ? sum : 0
}