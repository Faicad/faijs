/**
 * Node file adapter for the section wireframe diff (L2 evidence layer).
 *
 * The algorithm lives in `../step/section-wireframe-diff.ts` (buffer level, no
 * `node:*`); this module only resolves paths and slices exact byte ranges.
 */

import { readFileSync } from 'node:fs'
import { diffStepSections } from '../step/section-wireframe-diff'
import type {
  SectionPlaneSpec,
  SectionWireframeDiffOptions,
  StepSectionDiffResult,
} from '../step/section-wireframe-diff'
import { formatSectionWireframeReport } from '../step/section-wireframe-report'

export type {
  SectionPlaneSpec,
  SectionWireframeDiffOptions,
  StepSectionDiffResult,
} from '../step/section-wireframe-diff'

/** Read a file into an exact `ArrayBuffer`（池化 Buffer 必须切到精确字节范围）。 */
function readExact(file: string): ArrayBuffer {
  const buf = readFileSync(file)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

/**
 * Diff the section wireframes of two STEP files on the given planes.
 *
 * @param fileA - Reference STEP path.
 * @param fileB - Candidate STEP path.
 * @param planes - Section planes in the shared world frame (`{point, normal}`).
 * @param options - Tolerances (same meaning as `diffStepSections`).
 * @returns Per-plane diff result; `labelA/labelB` are the file paths.
 */
export async function diffStepSectionFiles(
  fileA: string,
  fileB: string,
  planes: SectionPlaneSpec[],
  options: SectionWireframeDiffOptions = {},
): Promise<StepSectionDiffResult> {
  return diffStepSections(
    { data: readExact(fileA), label: fileA },
    { data: readExact(fileB), label: fileB },
    planes,
    options,
  )
}

/**
 * Write the human-readable report to stdout (CLI adapter).
 *
 * @param result - The per-plane diff result returned by `diffStepSectionFiles`.
 */
export function printSectionWireframeReport(result: StepSectionDiffResult): void {
  process.stdout.write(formatSectionWireframeReport(result))
}
