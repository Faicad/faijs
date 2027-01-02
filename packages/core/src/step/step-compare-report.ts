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
  if (result.engineVersion) lines.push(`Engine: @faicad/faijs ${result.engineVersion}`)
  if (result.compareOptions) {
    const o = result.compareOptions
    lines.push(
      `Options: linearTolerance=${o.linearTolerance} volumeRelativeTolerance=${o.volumeRelativeTolerance} ` +
      `booleanVolumeTolerance=${o.booleanVolumeTolerance} booleanSliverFactor=${o.booleanSliverFactor} ` +
      `strictTopology=${o.strictTopology} booleanMode=${o.booleanMode} pairingStrategy=${o.pairingStrategy} poseMode=${o.poseMode}` +
      `${o.bboxPrecision !== undefined ? ` bboxPrecision=${o.bboxPrecision}` : ''}` +
      `${o.topologyShapeMatch !== undefined ? ` topologyShapeMatch=${o.topologyShapeMatch}` : ''}`,
    )
  }
  lines.push(`Overall: ${result.equivalent ? '✓ EQUIVALENT' : '✗ DIFFERENT'}\n`)
  for (const detail of result.details) lines.push(`  ${detail}`)
  lines.push('')
  if (result.solidDetails && result.solidDetails.length > 0) {
    lines.push('  Solid members:')
    for (const d of result.solidDetails) {
      const bboxText = d.bbox.a && d.bbox.b
        ? `bboxMaxDiff=${Math.max(
            Math.abs(d.bbox.a.xmin - d.bbox.b.xmin), Math.abs(d.bbox.a.xmax - d.bbox.b.xmax),
            Math.abs(d.bbox.a.ymin - d.bbox.b.ymin), Math.abs(d.bbox.a.ymax - d.bbox.b.ymax),
            Math.abs(d.bbox.a.zmin - d.bbox.b.zmin), Math.abs(d.bbox.a.zmax - d.bbox.b.zmax),
          ).toExponential(3)}`
        : ''
      lines.push(
        `    A[${d.aIndex}]/B[${d.bIndex ?? '-'}] status=${d.status} matched=${d.matched} ` +
        `volume=${d.volumeA}/${d.volumeB ?? '-'} centerDistance=${d.centerDistance === null ? '-' : d.centerDistance.toExponential(3)} ` +
        `faces=${d.faceCount.a ?? '-'}/${d.faceCount.b ?? '-'} residualA=${d.residualA ?? '-'} residualB=${d.residualB ?? '-'}` +
        `${bboxText ? ` ${bboxText}` : ''}` +
        `${d.pairingStrategy ? ` pairing=${d.pairingStrategy}` : ''}` +
        `${d.pairingCost !== undefined ? ` cost=${d.pairingCost.toExponential(3)}` : ''}` +
        `${d.differences.length > 0 ? ` differences=${d.differences.join(',')}` : ''}`,
      )
    }
    lines.push('')
  }
  if (result.topologyShape) {
    const ts = result.topologyShape
    lines.push(`  Topology shape match (mode=${ts.mode}, algo=${ts.algorithm}): ${ts.match ? 'MATCH' : 'MISMATCH'}`)
    if (!ts.match) {
      if (ts.firstMismatch !== undefined) lines.push(`    firstMismatch: ${ts.firstMismatch}`)
      for (const diff of ts.differences) lines.push(`    - ${diff}`)
    }
    lines.push('')
  }
  if (result.firstDifference) {
    lines.push(`  First difference: ${result.firstDifference.message}`)
    lines.push('')
  }
  if (result.residualSteps) {
    const fmtBox = (b: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number } | null): string =>
      b ? `[${b.xmin.toFixed(3)}, ${b.ymin.toFixed(3)}, ${b.zmin.toFixed(3)}, ${b.xmax.toFixed(3)}, ${b.ymax.toFixed(3)}, ${b.zmax.toFixed(3)}]` : '-'
    const fmtCenter = (c: { x: number; y: number; z: number } | null): string =>
      c ? `(${c.x.toFixed(3)}, ${c.y.toFixed(3)}, ${c.z.toFixed(3)})` : '-'
    for (const [label, side] of [['A-minus-B', result.residualSteps.aMinusB], ['B-minus-A', result.residualSteps.bMinusA]] as const) {
      lines.push(
        `  Residual ${label}: status=${side.status} volume=${side.volume.toExponential(3)} solids=${side.solids} ` +
        `nonEmpty=${side.nonEmpty} bbox=${fmtBox(side.bbox)} firstCenter=${fmtCenter(side.centerOfMass)}` +
        `${side.file ? ` file=${side.file}` : ''}${side.reason ? ` reason=${side.reason}` : ''}`,
      )
    }
    lines.push('')
  }
  if (!result.equivalent) {
    if (!result.bbox.match) lines.push('  ✗ Bounding box mismatch')
    if (!result.volume.match) lines.push('  ✗ Volume mismatch')
    if (!result.centerOfMass.match) lines.push('  ✗ Center of mass mismatch')
    if (!result.topology.match) lines.push('  ✗ Topology mismatch')
    if (!result.booleanDiff.match) lines.push('  ✗ Boolean difference non-empty')
    if (result.topologyShape && result.topologyShape.mode === 'gate' && !result.topologyShape.match) {
      lines.push('  ✗ Topology shape mismatch')
    }
    if (result.booleanDiff.status === 'unavailable') {
      lines.push('  ! Boolean difference unavailable (gate skipped, decided by bbox/volume/com/topology)')
    }
  }
  if (result.auditChannels && result.auditChannels.length > 0) {
    lines.push(`  ! Audit channels: ${result.auditChannels.join(', ')} (evidence absent, gate skipped — not a pass)`)
  }
  return `${lines.join('\n')}\n`
}
