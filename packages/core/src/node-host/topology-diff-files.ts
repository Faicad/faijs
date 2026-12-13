/**
 * Node file adapter for the L3 topology diff.
 *
 * The algorithm lives in `../step/topology-diff.ts` (buffer level, no `node:*`);
 * this module only resolves paths and slices exact byte ranges.
 */

import { readFileSync } from 'node:fs'
import { locateStepTopologyDiff } from '../step/topology-diff'
import type { StepTopologyDiffResult, TopologyLocateOptions } from '../step/topology-diff'
import { formatTopologyDiffReport } from '../step/topology-diff-report'

export type { StepTopologyDiffResult, TopologyLocateOptions } from '../step/topology-diff'

/** Read a file into an exact `ArrayBuffer`（池化 Buffer 必须切到精确字节范围）。 */
function readExact(file: string): ArrayBuffer {
  const buf = readFileSync(file)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

/**
 * Locate unpaired edges/vertices between two STEP files.
 *
 * @param fileA - Reference STEP path.
 * @param fileB - Candidate STEP path.
 * @param options - Pairing tolerance (defaults to the L1 linear tolerance).
 * @returns Unpaired edge/vertex lists with positions and categories.
 */
export async function locateStepTopologyDiffFiles(
  fileA: string,
  fileB: string,
  options: TopologyLocateOptions = {},
): Promise<StepTopologyDiffResult> {
  return locateStepTopologyDiff(
    { data: readExact(fileA), label: fileA },
    { data: readExact(fileB), label: fileB },
    options,
  )
}

/**
 * Write the human-readable report to stdout (CLI adapter).
 *
 * @param result - The locate result returned by `locateStepTopologyDiffFiles`.
 */
export function printTopologyDiffReport(result: StepTopologyDiffResult): void {
  process.stdout.write(formatTopologyDiffReport(result))
}
