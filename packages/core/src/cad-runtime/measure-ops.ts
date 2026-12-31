/**
 * FA-9: measurement op registry and per-statement measured-variable recording.
 */

import type { StatementSummary } from '../lang/statement-summary'
import type { ArgSource } from '../lang/metadata-extractor'
import { recordMeasuredNames } from '../runtime-state'

/** Measurement/query ops whose inputs are considered "measured before consumption". */
export const MEASURE_OP_NAMES: ReadonlySet<string> = new Set([
  'volume',
  'area',
  'length',
  'volumeCenterOfMass',
  'linearCenterOfMass',
  'shapeInfo',
  'faceDetails',
  'edgeDetails',
  'pcurves',
  'bboxMin',
  'bboxMax',
  'bboxCenter',
  'faceNormal',
  'inertia',
  'distanceBetween',
  'containsPoint',
])

/**
 * Record measured variable names for one executed metadata line.
 *
 * Shared by both execution backends via the statement hook. If the line's callee
 * (last dotted segment) is a measurement op, all referenced variable names from
 * the statement summary refs and matching argSources slots are recorded.
 *
 * @param metaLine - executed statement summary.
 * @param argSources - all argument-slot sources for the script (optional).
 */
export function recordMeasuredLine(
  metaLine: Pick<StatementSummary, 'callee' | 'refs'> & { id?: string },
  argSources?: readonly ArgSource[],
): void {
  const callee = typeof metaLine.callee === 'string' ? metaLine.callee : ''
  const last = callee.split('.').pop() ?? callee
  if (!MEASURE_OP_NAMES.has(last)) return
  const names = new Set<string>(metaLine.refs ?? [])
  if (argSources && metaLine.id !== undefined) {
    for (const src of argSources) {
      if (src.stmtId !== metaLine.id) continue
      for (const r of src.refs ?? []) names.add(r)
    }
  }
  recordMeasuredNames(names)
}