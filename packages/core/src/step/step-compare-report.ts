/**
 * Human-readable report for a STEP comparison result.
 *
 * Pure string building: no `console`, no `process`, no platform imports. The
 * Node/CLI adapter (`../node-host/step-compare-files.ts`) owns writing it out,
 * and AI tools hand the same string to the model — one wording, no per-host
 * copies.
 */

import type { StepCompareResult } from './step-compare'

/**
 * Render a comparison result as the canonical multi-line report.
 *
 * The report starts with a leading newline (it is meant to follow prior CLI
 * output) and ends with a newline.
 *
 * @param result - Result returned by `compareStepBuffers` / `compareStepFiles`.
 * @returns The report text.
 */
export function formatCompareReport(result: StepCompareResult): string {
  const lines: string[] = []
  lines.push(`\n=== STEP Comparison: ${result.labelA} vs ${result.labelB} ===`)
  lines.push(`Overall: ${result.equivalent ? '✓ EQUIVALENT' : '✗ DIFFERENT'}\n`)
  for (const detail of result.details) lines.push(`  ${detail}`)
  lines.push('')
  if (!result.equivalent) {
    if (!result.bbox.match) lines.push('  ✗ Bounding box mismatch')
    if (!result.volume.match) lines.push('  ✗ Volume mismatch')
    if (!result.centerOfMass.match) lines.push('  ✗ Center of mass mismatch')
    if (!result.topology.match) lines.push('  ✗ Topology mismatch')
    if (!result.booleanDiff.match) lines.push('  ✗ Boolean difference non-empty')
    if (result.booleanDiff.status === 'unavailable') {
      lines.push('  ! Boolean difference unavailable (gate skipped, decided by bbox/volume/com/topology)')
    }
  }
  if (result.auditChannels && result.auditChannels.length > 0) {
    lines.push(`  ! Audit channels: ${result.auditChannels.join(', ')} (evidence absent, gate skipped — not a pass)`)
  }
  return `${lines.join('\n')}\n`
}
