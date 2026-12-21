/**
 * gen-faijs-skeleton — CLI wrapper around `generateFaijsSkeleton`.
 *
 * Usage:
 *   npx tsx scripts/gen-faijs-skeleton.ts <overview.json | -> [out.fai.js]
 *
 * Reads STEP overview / pack / `{ solids: [...] }` JSON (or stdin with `-`) and writes
 * a runnable faijs script skeleton to `out.fai.js` (or stdout when omitted).
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { generateFaijsSkeleton } from '../packages/core/src/step-tools/skeleton'

function main(): void {
  const args = process.argv.slice(2)
  const inputPath = args[0]
  if (!inputPath) {
    console.error('usage: npx tsx scripts/gen-faijs-skeleton.ts <input.json | -> [out.fai.js]')
    process.exit(2)
  }
  const raw = inputPath === '-' ? readFileSync(0, 'utf8') : readFileSync(inputPath, 'utf8')
  const data = JSON.parse(raw) as unknown
  // StepAnalysisPack 也带 overview 字段：允许直接喂 pack。
  const input =
    data !== null && typeof data === 'object' && 'overview' in data && !('solids' in data)
      ? (data as { overview: unknown }).overview
      : data
  const code = generateFaijsSkeleton(input as Parameters<typeof generateFaijsSkeleton>[0], {
    title: inputPath === '-' ? 'faijs script skeleton (stdin)' : `faijs script skeleton (${inputPath})`,
  })
  const outPath = args[1]
  if (outPath) writeFileSync(outPath, code, 'utf8')
  else process.stdout.write(code)
}

main()