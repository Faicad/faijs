/**
 * Node file adapter for STEP comparison.
 *
 * The algorithm lives in `../step/step-compare.ts` (buffer level, no `node:*`);
 * this module only resolves paths, slices exact byte ranges and writes the
 * report. Nothing else may re-implement the algorithm.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareStepBuffers } from '../step/step-compare'
import type { CompareOptions, StepCompareResult } from '../step/step-compare'
import { formatCompareReport } from '../step/step-compare-report'

/**
 * Read a file into an exact `ArrayBuffer`.
 *
 * `readFileSync` returns pooled Buffers for small files: `buf.buffer` is the
 * whole 8 KB pool (garbage beyond `byteLength`), which makes `importStep` fail
 * on every STEP smaller than ~4 KB. Slice to the exact byte range.
 *
 * @param file - Path to read.
 * @returns An ArrayBuffer holding exactly the file bytes.
 */
function readExact(file: string): ArrayBuffer {
  const buf = readFileSync(file)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

/**
 * Compare two STEP files for geometric equivalence.
 *
 * @param fileA - Path to the reference STEP file.
 * @param fileB - Path to the candidate STEP file.
 * @param options - Comparison tolerances (same meaning as `compareStepBuffers`).
 * @returns Detailed comparison result; `labelA/labelB` are the file paths.
 */
export async function compareStepFiles(
  fileA: string,
  fileB: string,
  options: CompareOptions = {},
): Promise<StepCompareResult> {
  const result = await compareStepBuffers(
    { data: readExact(fileA), label: fileA },
    { data: readExact(fileB), label: fileB },
    options,
  )
  const residualDir = options.residualStepDir
  if (residualDir && result.residualSteps) {
    mkdirSync(residualDir, { recursive: true })
    const sides: Array<['aMinusB' | 'bMinusA', string]> = [
      ['aMinusB', 'A-minus-B.step'],
      ['bMinusA', 'B-minus-A.step'],
    ]
    for (const [key, filename] of sides) {
      const side = result.residualSteps[key]
      if (side.status === 'measured' && side.step !== undefined && side.step.length > 0) {
        const outPath = join(residualDir, filename)
        writeFileSync(outPath, side.step, 'utf8')
        side.file = outPath
      }
    }
  }
  return result
}

/**
 * Write the human-readable comparison report to stdout (CLI adapter).
 *
 * @param result - Result returned by `compareStepFiles`.
 */
export function printCompareReport(result: StepCompareResult): void {
  process.stdout.write(formatCompareReport(result))
}
