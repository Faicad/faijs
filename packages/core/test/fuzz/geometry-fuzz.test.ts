/**
 * @vitest-environment node
 *
 * P2-6 geometry parameter fuzz (child-process sandbox).
 *
 * The actual fast-check run happens in `geometry-fuzz-child.mts` (plain Node +
 * tsx) with a hard 180s watchdog: a wasm trap or process crash exits the child
 * non-zero and is reported here, while the vitest parent stays alive.
 * PR budget: 500 cases (fixed seed); nightly: FAIJS_FUZZ_NIGHTLY=1 → 5,000.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../../..')
const tsxCli = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const child = path.join(here, 'geometry-fuzz-child.mts')

describe('P2-6 geometry parameter fuzz (sandboxed child)', () => {
  it(`${process.env.FAIJS_FUZZ_RUNS ?? (process.env.FAIJS_FUZZ_NIGHTLY === '1' ? 5000 : 500)} random op parameter sets: no wasm crash, no NaN/Infinity/negative volume`, () => {
    const nightly = process.env.FAIJS_FUZZ_NIGHTLY === '1'
    const runs = Number(process.env.FAIJS_FUZZ_RUNS ?? (nightly ? 5000 : 500))
    const seed = Number(process.env.FAIJS_FUZZ_SEED ?? 20261226)
    // PR 500 cases finish in ~35s; nightly 5,000 needs a proportionally larger
    // watchdog so it is not killed at the PR budget.
    const watchdogMs = runs >= 2000 ? 900_000 : 180_000
    const run = spawnSync(process.execPath, [tsxCli, child], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: watchdogMs,
      windowsHide: true,
      env: { ...process.env, FAIJS_FUZZ_RUNS: String(runs), FAIJS_FUZZ_SEED: String(seed) },
    })
    expect(run.error, `fuzz child spawn error: ${String(run.error)}`).toBeUndefined()
    const line = (run.stdout || '').trim().split(/\r?\n/).filter(Boolean).at(-1) ?? ''
    let parsed: { ok?: boolean; cases?: number; runs?: number; seed?: number; error?: string } = {}
    try { parsed = JSON.parse(line) } catch { /* reported below */ }
    expect(run.status, `fuzz child crashed/non-zero (signal=${String(run.signal)}): ${run.stderr || run.stdout}`).toBe(0)
    expect(parsed.ok, `fuzz failed (seed=${parsed.seed}): ${parsed.error ?? run.stdout}`).toBe(true)
    expect(parsed.runs).toBe(runs)
    expect(parsed.cases).toBe(runs)
  }, 920_000)
})