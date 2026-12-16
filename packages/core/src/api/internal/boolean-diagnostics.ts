/**
 * Boolean operand diagnostics (FA-6).
 *
 * Failure / opt-in diagnostics only: normal boolean success paths do not call
 * this module unless `diagnose: true` was requested.
 */

import type { Shape } from '../../shape/types'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import { getCurrentStmt, nameOf, reportRuntimeNotice } from '../../runtime-state'
import type { BrepHandle } from '../../brep/engine/types'
import { inspectBooleanResult } from './boolean-guard'

/** 3D point tuple [x, y, z] in millimetres. */
export type BboxTuple = [number, number, number]

/** One boolean operand's diagnostic summary. */
export interface BooleanOperandSummary {
  index: number
  name?: string
  shapeType: string
  isSolid: boolean
  volume?: number
  bbox?: { min: BboxTuple; max: BboxTuple }
  faceCount?: number
  surfaceTypeCounts?: Record<string, number>
}

/** Bounding-box contact approximation for one operand pair. */
export interface BooleanBboxContactPair {
  a: number
  b: number
  gapMm: BboxTuple
  overlapMm: BboxTuple
  nearOnAxes: Array<'x' | 'y' | 'z'>
}

/** Structured boolean failure / opt-in success diagnostics. */
export interface BooleanFailureDetails {
  operation: string
  operandCount: number
  operands: BooleanOperandSummary[]
  bboxContactPairs: BooleanBboxContactPair[]
  suggestedRetry?: { fuzzyValue?: number; glueOptions?: Array<'shift' | 'full'> }
  /** 结果面数（仅成功诊断且能读取时）。 */
  resultFaceCount?: number
  /** 输入面数之和（仅成功诊断且能读取时）。 */
  inputFaceCount?: number
  /** 结果面数相对输入明显增加时，建议尝试 `{ unify: true }`。 */
  suggestedUnify?: boolean
  /** 结果内核有效性（成功诊断且可查询时）。 */
  isValid?: boolean | null
  /** 结果 solid 成员数（成功诊断且可查询时）。 */
  solidCount?: number
  /** 逐 solid 体积/包围盒/有效性（成功诊断且可查询时）。 */
  solids?: Array<{ volume: number | null; bbox: { min: BboxTuple; max: BboxTuple } | null; valid: boolean | null }>
}

function safeNumber(fn: () => number): number | undefined {
  try {
    const v = fn()
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined
  } catch {
    return undefined
  }
}

function safeBbox(handle: BrepHandle): { min: BboxTuple; max: BboxTuple } | undefined {
  try {
    const box = getBrepApi().getBoundingBox(handle) as {
      xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number
    }
    const vals = [box.xmin, box.ymin, box.zmin, box.xmax, box.ymax, box.zmax]
    if (!vals.every((v) => typeof v === 'number' && Number.isFinite(v))) return undefined
    return { min: [box.xmin, box.ymin, box.zmin], max: [box.xmax, box.ymax, box.zmax] }
  } catch {
    return undefined
  }
}

function summarizeOperand(shape: Shape, index: number): BooleanOperandSummary {
  const out: BooleanOperandSummary = { index, shapeType: 'unknown', isSolid: false }
  const name = nameOf(shape)
  if (name !== undefined) out.name = name
  let handle: BrepHandle | undefined
  try {
    handle = brepOf(shape) as BrepHandle | undefined
  } catch {
    handle = undefined
  }
  if (handle === undefined) {
    out.shapeType = 'mesh'
    return out
  }
  const kernel = getBrepApi()
  try {
    out.shapeType = String(kernel.shapeType(handle))
  } catch {
    out.shapeType = 'unknown'
  }
  try {
    out.isSolid = Boolean(kernel.isSolid(handle))
  } catch {
    out.isSolid = out.shapeType === 'solid'
  }
  const volume = safeNumber(() => kernel.getVolume(handle!))
  if (volume !== undefined) out.volume = volume
  const bbox = safeBbox(handle)
  if (bbox) out.bbox = bbox
  try {
    out.faceCount = kernel.subShapeCount(handle, 'face')
  } catch {
    try {
      out.faceCount = kernel.getSubShapes(handle, 'face').length
    } catch {
      // optional field
    }
  }
  try {
    const faces = kernel.getSubShapes(handle, 'face')
    const counts: Record<string, number> = {}
    for (const f of faces) {
      try {
        const t = String(kernel.surfaceType(f))
        counts[t] = (counts[t] ?? 0) + 1
      } catch {
        // skip individual face
      }
    }
    if (Object.keys(counts).length > 0) out.surfaceTypeCounts = counts
    for (const f of faces) {
      if (f !== handle) {
        try { kernel.release(f) } catch { /* ignore */ }
      }
    }
  } catch {
    // optional field
  }
  return out
}

/**
 * Collect operation / operand / bbox-contact diagnostics for a boolean call.
 * @param operation - calling op name (union/subtract/intersect/boolean).
 * @param inputs - operand shapes in argument order.
 * @param includeSuggestedRetry - include retry hints (failure path only).
 * @returns structured boolean diagnostics.
 */
export function collectBooleanDetails(
  operation: string,
  inputs: Shape[],
  includeSuggestedRetry: boolean,
): BooleanFailureDetails {
  const operands = inputs.map((s, i) => summarizeOperand(s, i))
  const pairs: BooleanBboxContactPair[] = []
  for (let a = 0; a < operands.length; a++) {
    for (let b = a + 1; b < operands.length; b++) {
      const A = operands[a]!.bbox
      const B = operands[b]!.bbox
      if (!A || !B) continue
      const gapMm: BboxTuple = [0, 0, 0]
      const overlapMm: BboxTuple = [0, 0, 0]
      const nearOnAxes: Array<'x' | 'y' | 'z'> = []
      const axes: Array<'x' | 'y' | 'z'> = ['x', 'y', 'z']
      for (let i = 0; i < 3; i++) {
        const gap = Math.max(B.min[i]! - A.max[i]!, A.min[i]! - B.max[i]!, 0)
        const overlap = Math.min(A.max[i]!, B.max[i]!) - Math.max(A.min[i]!, B.min[i]!)
        gapMm[i] = gap
        overlapMm[i] = overlap
        if (gap <= 1e-4) nearOnAxes.push(axes[i]!)
      }
      if (nearOnAxes.length > 0) pairs.push({ a, b, gapMm, overlapMm, nearOnAxes })
    }
  }
  const details: BooleanFailureDetails = {
    operation,
    operandCount: inputs.length,
    operands,
    bboxContactPairs: pairs,
  }
  if (includeSuggestedRetry) {
    details.suggestedRetry = { fuzzyValue: 1e-6 }
    if (inputs.length === 2 && pairs.length > 0) {
      details.suggestedRetry.glueOptions = ['shift', 'full']
    }
  }
  return details
}

function currentLineNo(): number | undefined {
  const id = getCurrentStmt()?.id
  if (typeof id !== 'string') return undefined
  const m = /^s(\d+)$/.exec(id)
  return m ? Number(m[1]) : undefined
}

/**
 * Emit the opt-in success diagnostic notice `I_BOOLEAN_DIAGNOSTICS`.
 * @param operation - calling op name.
 * @param inputs - operand shapes in argument order.
 * @param options - boolean options; only `diagnose: true` emits a notice.
 * @param result - optional result shape; when supplied, face-count growth may suggest `unify: true`.
 */
export function emitBooleanDiagnoseNotice(
  operation: string,
  inputs: Shape[],
  options?: { diagnose?: boolean },
  result?: Shape,
): void {
  if (options?.diagnose !== true) return
  const boolean = collectBooleanDetails(operation, inputs, false)
  let message = `boolean ${operation} ok: operands=${boolean.operandCount}, nearBboxPairs=${boolean.bboxContactPairs.length}`
  const inputFaceCount = boolean.operands.reduce((sum, o) => sum + (o.faceCount ?? 0), 0)
  let resultFaceCount: number | undefined
  if (result !== undefined) {
    try {
      const handle = brepOf(result) as BrepHandle | undefined
      if (handle !== undefined) {
        const kernel = getBrepApi()
        resultFaceCount = kernel.subShapeCount(handle, 'face')
      }
    } catch {
      resultFaceCount = undefined
    }
  }
  if (resultFaceCount !== undefined) {
    boolean.resultFaceCount = resultFaceCount
    boolean.inputFaceCount = inputFaceCount
    if (resultFaceCount > Math.max(inputFaceCount + 8, 12)) {
      boolean.suggestedUnify = true
      message += `; result faces ${resultFaceCount} (inputs ${inputFaceCount}), consider { unify: true }`
    }
  }
  if (result !== undefined) {
    try {
      const rh = brepOf(result) as BrepHandle | undefined
      if (rh !== undefined) {
        const health = inspectBooleanResult(getBrepApi(), rh)
        boolean.isValid = health.valid
        boolean.solidCount = health.solidCount
        boolean.solids = health.solids
        // Validity/solid-count live in details.boolean; keep the human message stable.
      }
    } catch {
      // diagnostics are best-effort
    }
  }
  const lineNo = currentLineNo()
  reportRuntimeNotice(message, {
    code: 'I_BOOLEAN_DIAGNOSTICS',
    severity: 'info',
    op: operation,
    ...(lineNo !== undefined ? { lineNo } : {}),
    details: { boolean },
  })
}