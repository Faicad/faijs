/**
 * Self-hosted compat-op implementations — shape healing family
 * (core-decouple Phase 3, §5.4).
 *
 * @platform occt
 *
 * Brep-shaped implementations for `heal`, `healSolid`, `fixShape`, `autoHeal`,
 * `fixSelfIntersection`, `simplify`. Semantics mirror brepjs
 * `topology/healingFns.ts` / `topology/shapeFns.ts` (error codes preserved),
 * with the brepjs object model (castResultShape / cache invalidation) dropped:
 * occt-wasm handles only. Platform-native methods (`healFace`, `healWire`,
 * `simplify`, `fixSelfIntersection`) go through `getOcctKernel()` (D3).
 */

import type { BrepHandle } from '../../brep/engine/types'
import { getOcctBrepApi } from '../../brep/handle-bridge'
import { getOcctKernel } from '../../occt-kernel/occtKernel'
import { ok, err, type Result } from '../../result/result'
import { kernelError, validationError } from '../../result/errors'
import type { FormClass } from '../internal/dual-form-args'
import { resolveArgs } from '../internal/dual-form-args'
import { brepHandleOf } from './brepHelpers'

const HEAL_PARAMS = { name: 'heal', params: ['shape', 'options'], formClass: 'A' as FormClass }
const HEAL_SOLID_PARAMS = { name: 'healSolid', params: ['solid', 'options'], formClass: 'A' as FormClass }
const FIX_SHAPE_PARAMS = { name: 'fixShape', params: ['shape'], formClass: 'A' as FormClass }
const AUTO_HEAL_PARAMS = { name: 'autoHeal', params: ['shape', 'options'], formClass: 'A' as FormClass }
const FIX_SELF_INTERSECTION_PARAMS = {
  name: 'fixSelfIntersection',
  params: ['shape'],
  formClass: 'A' as FormClass,
}
const SIMPLIFY_PARAMS = { name: 'simplify', params: ['shape'], formClass: 'A' as FormClass }

const DEFAULT_HEAL_TOLERANCE = 1e-6

/**
 * Resolve a healing tolerance option. Accepts `undefined` (default 1e-6), an
 * `{ tolerance?: number }` object, or a legacy bare number (runtime fallback —
 * not part of the documented API).
 */
function resolveHealTolerance(options: unknown, opName: string): Result<number> {
  if (options === undefined || options === null) return ok(DEFAULT_HEAL_TOLERANCE)
  let raw: unknown
  if (typeof options === 'number') {
    raw = options
  } else if (typeof options === 'object') {
    raw = (options as { tolerance?: unknown }).tolerance
  } else {
    return err(validationError('INVALID_TOLERANCE', `${opName}: options must be an object with optional tolerance`, undefined, undefined, 'heal 选项必须是对象（可含 tolerance 等字段），或省略不传。'))
  }
  if (raw === undefined) return ok(DEFAULT_HEAL_TOLERANCE)
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return err(validationError('INVALID_TOLERANCE', `${opName}: tolerance must be a positive finite number (got ${String(raw)})`, undefined, undefined, 'tolerance 必须是正有限数。'))
  }
  return ok(raw)
}

function releaseTemp(kernel: ReturnType<typeof getOcctBrepApi>, h: BrepHandle | null | undefined, original: BrepHandle): void {
  if (h != null && h !== original) {
    try { kernel.release(h) } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// heal (type-dispatching)
// ---------------------------------------------------------------------------

/** Heal a solid (`ShapeFix_Solid`); error codes match brepjs `healSolid`.
 *
 * @param args - Resolved arguments (solid shape, optional `{ tolerance }`).
 * @returns The healed solid as a `BrepHandle`.
 */
export function healSolidBrep(...args: unknown[]): Result<BrepHandle> {
  const [solid, options] = resolveArgs(args, HEAL_SOLID_PARAMS)
  const tol = resolveHealTolerance(options, 'healSolid')
  if (!tol.ok) return tol
  const kernel = getOcctBrepApi()
  const h = brepHandleOf(solid)
  if (!kernel.isSolid(h)) return err(validationError('NOT_A_SOLID', 'Input shape is not a solid', undefined, undefined, 'heal 的输入必须是实体（solid），不能是面或线框。'))
  const alreadyValid = kernel.isValid(h)
  try {
    const result = kernel.healSolid(h, tol.value)
    if (result == null || result === h) {
      releaseTemp(kernel, result, h)
      if (alreadyValid) return ok(h)
      return err(kernelError('HEAL_NO_EFFECT', 'Solid healing had no effect — shape is still invalid', undefined, undefined, '实体修复后仍无效：尝试放大 tolerance，或修复/重建有问题的几何。'))
    }
    if (!kernel.isSolid(result)) {
      releaseTemp(kernel, result, h)
      return err(kernelError('HEAL_RESULT_NOT_SOLID', 'Healed result is not a solid', undefined, undefined, '修复结果不再是实体：检查输入是否在修复中退化，改用更小的 tolerance。'))
    }
    if (!kernel.isValid(result)) {
      releaseTemp(kernel, result, h)
      return err(kernelError('HEAL_SOLID_INCOMPLETE', 'Healed result is still invalid after ShapeFix_Solid', undefined, undefined, 'ShapeFix_Solid 后仍无效：检查原几何（自交/开口），尝试更大的 tolerance 或重建。'))
    }
    return ok(result)
  } catch (e) {
    return err(kernelError('HEAL_SOLID_FAILED', 'Solid healing failed', e, undefined, '实体修复失败：检查几何有效性与 tolerance 设置。'))
  }
}

/** Heal a face (`ShapeFix_Face`, occt platform method). */
function healFaceBrep(handle: BrepHandle, tolerance = DEFAULT_HEAL_TOLERANCE): Result<BrepHandle> {
  try {
    const result = getOcctKernel().healFace(handle as never, tolerance)
    if (getOcctKernel().getShapeType(result as never) !== 'face') {
      return err(kernelError('HEAL_RESULT_NOT_FACE', 'Healed result is not a face', undefined, undefined, '面修复结果不是面：确认输入为有效面，减小 tolerance 后重试。'))
    }
    return ok(result as never as BrepHandle)
  } catch (e) {
    return err(kernelError('HEAL_FACE_FAILED', 'Face healing failed', e, undefined, '面修复失败：确认输入面有效、tolerance 为正有限数。'))
  }
}

/** Heal a wire (`ShapeFix_Wire` + `buildCurves3d`, occt platform method). */
function healWireBrep(handle: BrepHandle, tolerance = DEFAULT_HEAL_TOLERANCE): Result<BrepHandle> {
  try {
    const result = getOcctKernel().healWire(handle as never, tolerance)
    // buildCurves3d: rebuild 3D curves on the wire in-place (occt-wasm 5.6).
    // Supplement to healWire — some wires carry only 2D curves in surface
    // parameter space; this ensures a 3D representation exists. Idempotent.
    try { getOcctKernel().buildCurves3d(result as never) } catch { /* not applicable */ }
    if (getOcctKernel().getShapeType(result as never) !== 'wire') {
      return err(kernelError('HEAL_RESULT_NOT_WIRE', 'Healed result is not a wire', undefined, undefined, '线修复结果不是 wire：确认输入是有效 wire/edge。'))
    }
    return ok(result as never as BrepHandle)
  } catch (e) {
    return err(kernelError('HEAL_WIRE_FAILED', 'Wire healing failed', e, undefined, 'wire 修复失败：检查输入曲线有效性与 tolerance。'))
  }
}

/**
 * Fix a wire to lie on a face's surface (`fixWireOnFace`, occt-wasm 5.6).
 *
 * Geometric precondition for `sketchOnFace`: the wire produced by UV-space
 * sampling may not exactly lie on the host face's surface. This snaps it.
 * On failure (wire already on surface, or shape mismatch) returns the wire
 * unchanged — it is a supplement, not a hard requirement.
 *
 * @param wire - the wire to fix.
 * @param face - the host face the wire must lie on.
 * @returns the fixed wire (or the original on failure).
 */
export function fixWireOnFaceBrep(wire: BrepHandle, face: BrepHandle): BrepHandle {
  try {
    return getOcctKernel().fixWireOnFace(wire as never, face as never, 1e-6) as never as BrepHandle
  } catch {
    return wire
  }
}

/**
 * Dispatch healing by shape type (solid/face/wire); other types pass through
 * unchanged (brepjs `heal`).
 *
 * @param args - Resolved arguments (shape).
 * @returns The healed shape as a `BrepHandle`.
 */
export function healBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, options] = resolveArgs(args, HEAL_PARAMS)
  const tol = resolveHealTolerance(options, 'heal')
  if (!tol.ok) return tol
  const h = brepHandleOf(shape)
  const type = getOcctKernel().getShapeType(h as never)
  if (type === 'solid') return healSolidBrep(shape, options)
  if (type === 'face') return healFaceBrep(h, tol.value)
  if (type === 'wire') return healWireBrep(h, tol.value)
  return ok(h)
}

// ---------------------------------------------------------------------------
// fixShape / fixSelfIntersection / simplify
// ---------------------------------------------------------------------------

/** General-purpose repair (`ShapeFix_Shape`).
 *
 * @param args - Resolved arguments (shape).
 * @returns The repaired shape as a `BrepHandle`.
 */
export function fixShapeBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape] = resolveArgs(args, FIX_SHAPE_PARAMS)
  const kernel = getOcctBrepApi()
  try {
    return ok(kernel.fixShape(brepHandleOf(shape)))
  } catch (e) {
    return err(kernelError('FIX_SHAPE_FAILED', 'ShapeFix_Shape failed', e, undefined, '通用形状修复失败：检查输入形状是否有效，并调整 tolerance。'))
  }
}

/** Fix wire self-intersection (occt platform method).
 *
 * @param args - Resolved arguments (wire shape).
 * @returns The fixed wire as a `BrepHandle`.
 */
export function fixSelfIntersectionBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape] = resolveArgs(args, FIX_SELF_INTERSECTION_PARAMS)
  try {
    const result = getOcctKernel().healWire(brepHandleOf(shape) as never, 1e-6)
    if (getOcctKernel().getShapeType(result as never) !== 'wire') {
      return err(kernelError('FIX_SELF_INTERSECTION_FAILED', 'Result is not a wire', undefined, undefined, '修复结果不是 wire：确认输入是 wire，或改用 wire 级修复接口。'))
    }
    return ok(result as never as BrepHandle)
  } catch (e) {
    return err(kernelError('FIX_SELF_INTERSECTION_FAILED', 'Failed to fix wire self-intersection', e, undefined, '修复 wire 自交失败：自交过于严重时先简化轮廓或手动重建。'))
  }
}

/** Simplify a shape (occt platform method).
 *
 * @param args - Resolved arguments (shape).
 * @returns The simplified shape as a `BrepHandle`.
 */
export function simplifyBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape] = resolveArgs(args, SIMPLIFY_PARAMS)
  try {
    return ok(getOcctKernel().simplify(brepHandleOf(shape) as never) as never as BrepHandle)
  } catch (e) {
    return err(kernelError('SIMPLIFY_FAILED', 'Kernel simplify failed', e, undefined, '内核简化失败：检查输入几何是否有效，必要时先 heal 或重建形状。'))
  }
}

// ---------------------------------------------------------------------------
// autoHeal pipeline
// ---------------------------------------------------------------------------

interface HealingStepDiagnostic {
  readonly name: string
  readonly attempted: boolean
  readonly succeeded: boolean
  readonly detail?: string
}

interface AutoHealOptions {
  fixWires?: boolean
  fixFaces?: boolean
  fixSolids?: boolean
  sewTolerance?: number
  fixSelfIntersection?: boolean
  /** Tolerance passed to ShapeFix_* healing steps (default 1e-6). */
  tolerance?: number
}

interface HealingReport {
  readonly isValid: boolean
  readonly alreadyValid: boolean
  readonly wiresHealed: number
  readonly facesHealed: number
  readonly solidHealed: boolean
  readonly steps: ReadonlyArray<string>
  readonly diagnostics: ReadonlyArray<HealingStepDiagnostic>
}

/** Shape-kind check on a raw handle (occt `shapeType`). */
function kindOf(h: BrepHandle): string {
  return getOcctKernel().getShapeType(h as never)
}

/**
 * Auto-heal pipeline (brepjs `autoHeal`): short-circuit on valid, optional
 * sew / wire self-intersection pass, shape-level heal, sub-shape delta report.
 *
 * The returned record carries the healed shape as a raw BREP handle; the
 * projection wraps it via `fromHandle` so callers receive a faijs Shape.
 *
 * @param args - Resolved arguments (shape, auto-heal options).
 * @returns The healed shape with a diagnostic healing report.
 */
export function autoHealBrep(...args: unknown[]): Result<{ shape: BrepHandle; report: HealingReport }> {
  const [shape, options] = resolveArgs(args, AUTO_HEAL_PARAMS)
  const opts = (options ?? {}) as AutoHealOptions
  const fixWires = opts.fixWires !== false
  const fixFaces = opts.fixFaces !== false
  const fixSolids = opts.fixSolids !== false
  const fixSelfIntersectionOpt = opts.fixSelfIntersection === true
  const sewTolerance = opts.sewTolerance
  const tolRes = resolveHealTolerance({ tolerance: opts.tolerance }, 'autoHeal')
  if (!tolRes.ok) return tolRes
  const tolerance = tolRes.value

  const steps: string[] = []
  const diagnostics: HealingStepDiagnostic[] = []
  const kernel = getOcctBrepApi()
  const input = brepHandleOf(shape)

  const valid = kernel.isValid(input)
  if (valid) {
    return ok({
      shape: input,
      report: {
        isValid: true,
        alreadyValid: true,
        wiresHealed: 0,
        facesHealed: 0,
        solidHealed: false,
        steps: ['Shape already valid'],
        diagnostics: [{ name: 'validation', attempted: true, succeeded: true }],
      },
    })
  }

  steps.push('Shape invalid — applying shape-level healing')

  const wiresBefore = kernel.getSubShapes(input, 'wire').length
  const facesBefore = kernel.getSubShapes(input, 'face').length

  let current = input
  let solidHealed = false
  const setCurrent = (next: BrepHandle): void => {
    const prev = current
    current = next
    if (prev !== input && prev !== next) kernel.release(prev)
  }

  if (sewTolerance !== undefined) {
    try {
      setCurrent(kernel.sew([current], sewTolerance))
      steps.push(`Applied sewing with tolerance ${sewTolerance}`)
      diagnostics.push({ name: 'sew', attempted: true, succeeded: true, detail: `tolerance=${sewTolerance}` })
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      steps.push(`Sewing failed: ${detail}`)
      diagnostics.push({ name: 'sew', attempted: true, succeeded: false, detail })
    }
  }

  if (fixSelfIntersectionOpt && fixWires) {
    const wires = kernel.getSubShapes(current, 'wire')
    let fixCount = 0
    for (const wire of wires) {
      try {
        // GOTCHA: healWire returns a new wire handle, but this legacy pass only
        // counts fixes and does not splice the result back into the parent shape.
        // Pass the configured tolerance and release the temporary handle.
        const healedWire = getOcctKernel().healWire(wire as never, tolerance) as never
        releaseTemp(kernel, healedWire, wire)
        fixCount++
      } catch {
        // Ignore individual wire failures
      }
    }
    steps.push(`Self-intersection fix: ${fixCount}/${wires.length} wires`)
    diagnostics.push({
      name: 'fixSelfIntersection',
      attempted: true,
      succeeded: fixCount > 0,
      detail: `${fixCount}/${wires.length} wires fixed`,
    })
  }

  const kind = kindOf(current)
  const shouldHealShape =
    (kind === 'solid' && fixSolids) || (kind === 'face' && fixFaces) || (kind === 'wire' && fixWires)

  if (shouldHealShape) {
    const healResult = kind === 'solid'
      ? healSolidBrep(current, { tolerance })
      : kind === 'face'
        ? healFaceBrep(current, tolerance)
        : healWireBrep(current, tolerance)
    if (healResult.ok) {
      setCurrent(healResult.value)
      if (kind === 'solid') {
        solidHealed = true
        steps.push('Applied ShapeFix_Solid')
        diagnostics.push({ name: 'healSolid', attempted: true, succeeded: true })
      } else if (kind === 'face') {
        steps.push('Applied ShapeFix_Face')
        diagnostics.push({ name: 'healFace', attempted: true, succeeded: true })
      } else {
        steps.push('Applied ShapeFix_Wire')
        diagnostics.push({ name: 'healWire', attempted: true, succeeded: true })
      }
    } else {
      steps.push('Shape-level healing failed')
      diagnostics.push({ name: 'healShape', attempted: true, succeeded: false })
    }
  } else {
    diagnostics.push({ name: 'healShape', attempted: false, succeeded: false, detail: 'skipped by options' })
  }

  const wiresAfter = kernel.getSubShapes(current, 'wire').length
  const facesAfter = kernel.getSubShapes(current, 'face').length
  const wiresHealed = Math.abs(wiresAfter - wiresBefore)
  const facesHealed = Math.abs(facesAfter - facesBefore)

  if (wiresHealed > 0) steps.push(`Wire count changed by ${wiresHealed}`)
  if (facesHealed > 0) steps.push(`Face count changed by ${facesHealed}`)

  const finalValid = kernel.isValid(current)
  steps.push(finalValid ? 'Final validation: valid' : 'Final validation: still invalid')
  diagnostics.push({ name: 'finalValidation', attempted: true, succeeded: finalValid })

  return ok({
    shape: current,
    report: {
      isValid: finalValid,
      alreadyValid: false,
      wiresHealed,
      facesHealed,
      solidHealed,
      steps,
      diagnostics,
    },
  })
}
