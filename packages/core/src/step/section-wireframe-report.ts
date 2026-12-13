/**
 * Human-readable report for a section wireframe diff.
 *
 * Pure string building: no `console`, no `process`, no platform imports — the
 * same wording reaches the CLI and any AI tool that formats the result.
 */

import type { SectionElement, StepSectionDiffResult } from './section-wireframe-diff'

function fmtVec(v: { x: number; y: number; z: number }): string {
  return `${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)}`
}

/** One element on a single line（种类 + 决定性特征）。 */
function describe(e: SectionElement): string {
  if (e.kind === 'line') {
    return `line (${fmtVec(e.a)}) -> (${fmtVec(e.b)}) len=${e.length.toFixed(4)}`
  }
  if (e.kind === 'circle') {
    return `circle center=(${fmtVec(e.center!)}) r=${e.radius!.toFixed(4)} sweep=${e.sweepDeg!.toFixed(3)}deg`
  }
  return `${e.curveKind} (${fmtVec(e.a)}) -> (${fmtVec(e.b)}) len=${e.length.toFixed(4)}`
}

/**
 * Render a section diff result as the canonical multi-line report.
 *
 * @param result - Result returned by `diffStepSections` / `diffStepSectionFiles`.
 * @returns The report text（含首尾空行，与 L1 报告同排版惯例）。
 */
export function formatSectionWireframeReport(result: StepSectionDiffResult): string {
  const lines: string[] = []
  lines.push(`\n=== Section Wireframe Diff: ${result.labelA} vs ${result.labelB} ===`)
  lines.push(`Overall: ${result.equivalent ? '✓ EQUIVALENT' : '✗ DIFFERENT'}`)
  if (result.maxParamDeviation > 0) {
    lines.push(`Max parameter deviation: ${result.maxParamDeviation.toExponential(3)}mm`)
  }
  lines.push('')
  result.planes.forEach((p, index) => {
    lines.push(`  Plane #${index + 1} point=(${fmtVec(p.plane.point)}) normal=(${fmtVec(p.plane.normal)})`)
    if (p.status === 'no-intersection') {
      lines.push('    ! NO INTERSECTION on at least one side (explicitly reported, not "equal")')
      return
    }
    if (p.status === 'error') {
      lines.push(`    ✗ ERROR: ${p.error ?? 'unknown'}`)
      return
    }
    lines.push(
      `    matched=${p.matched} paramDiffs=${p.paramDiffs.length} onlyInA=${p.onlyInA.length} onlyInB=${p.onlyInB.length}`,
    )
    for (const e of p.onlyInA) lines.push(`    [only A] ${describe(e)}`)
    for (const e of p.onlyInB) lines.push(`    [only B] ${describe(e)}`)
    for (const d of p.paramDiffs) {
      lines.push(`    [param] maxDev=${d.distance.toExponential(3)}mm`)
      lines.push(`      A: ${describe(d.elementA)}`)
      lines.push(`      B: ${describe(d.elementB)}`)
    }
  })
  return `${lines.join('\n')}\n`
}
