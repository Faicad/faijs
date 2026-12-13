/**
 * Human-readable report for a topology diff result.
 *
 * Pure string building（与 L1/L2 报告同一排版惯例）。
 */

import type { StepTopologyDiffResult } from './topology-diff'

function fmt(v: { x: number; y: number; z: number }): string {
  return `${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)}`
}

function describeEdge(e: StepTopologyDiffResult['edgesOnlyInA'][number]['edge']): string {
  return `mid=(${fmt(e.mid)}) len=${e.length.toFixed(4)}`
}

/**
 * Render a topology diff result.
 *
 * @param result - Result returned by `locateStepTopologyDiff`.
 * @returns The report text（含首尾空行）。
 */
export function formatTopologyDiffReport(result: StepTopologyDiffResult): string {
  const lines: string[] = []
  lines.push(`\n=== Topology Diff: ${result.labelA} vs ${result.labelB} ===`)
  lines.push(
    `tolerance=${result.tolerance.toExponential(1)}mm edgesMatched=${result.edgesMatched} verticesMatched=${result.verticesMatched}`,
  )
  lines.push(`Overall: ${result.aligned ? '✓ ALIGNED' : '✗ UNPAIRED ELEMENTS PRESENT'}\n`)

  const pushEdges = (title: string, list: StepTopologyDiffResult['edgesOnlyInA']) => {
    if (list.length === 0) return
    lines.push(`  ${title} (${list.length})`)
    for (const u of list) {
      const near = u.nearestDistance === null ? '' : ` nearest=${u.nearestDistance.toExponential(3)}mm`
      lines.push(`    [${u.category}] ${describeEdge(u.edge)}${near}`)
    }
  }
  const pushVerts = (title: string, list: StepTopologyDiffResult['verticesOnlyInA']) => {
    if (list.length === 0) return
    lines.push(`  ${title} (${list.length})`)
    for (const u of list) {
      const near = u.nearestDistance === null ? '' : ` nearest=${u.nearestDistance.toExponential(3)}mm`
      lines.push(`    [${u.category}] pos=(${fmt(u.position)})${near}`)
    }
  }

  pushEdges('edges only in A', result.edgesOnlyInA)
  pushEdges('edges only in B', result.edgesOnlyInB)
  pushVerts('vertices only in A', result.verticesOnlyInA)
  pushVerts('vertices only in B', result.verticesOnlyInB)
  return `${lines.join('\n')}\n`
}
