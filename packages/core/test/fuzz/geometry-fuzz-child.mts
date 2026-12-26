/**
 * P2-6 geometry parameter fuzz worker (spawned as a child process by
 * geometry-fuzz.test.ts so a wasm trap / hard crash cannot kill vitest).
 *
 * Generates op inputs across scales 1e-2..1e4, arbitrary angles and positions,
 * executes them against real OCCT, and verifies:
 *  - no process crash / wasm trap (uncaught error exits non-zero)
 *  - every output vertex coordinate / bbox is finite (no NaN/Infinity)
 *  - volume is finite and positive (no negative/absurd pseudo-volume)
 *  - mesh payload indices stay in bounds
 *
 * Env: FAIJS_FUZZ_RUNS (default 500, nightly 5000), FAIJS_FUZZ_SEED.
 */
import * as fc from 'fast-check'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createRuntime } from '../../src/cad-runtime/runtime'
import { createNodePorts } from '../../src/node'
import type { Shape } from '../../src/shape/types'

const RUNS = Math.max(1, Number(process.env.FAIJS_FUZZ_RUNS ?? 500))
const SEED = Number(process.env.FAIJS_FUZZ_SEED ?? 20261226)

interface FuzzSpec {
  kind: 'box' | 'cylinder'
  w: number
  h: number
  d: number
  x: number
  y: number
  z: number
  dx: number
  dy: number
  dz: number
  angle: number
  axis: [number, number, number]
}

// Weighted log-scale across 1e-2..1e4: extreme 1e3..1e4 dimensions are sampled
// (~5%) so 500 PR cases stay within the budget while still covering the range.
const positiveDim = fc.oneof(
  { weight: 48, arbitrary: fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true }).map((e) => 10 ** e) },
  { weight: 3, arbitrary: fc.double({ min: 2, max: 3, noNaN: true, noDefaultInfinity: true }).map((e) => 10 ** e) },
  { weight: 1, arbitrary: fc.double({ min: 3, max: 4, noNaN: true, noDefaultInfinity: true }).map((e) => 10 ** e) },
)
const position = fc.double({ min: -10_000, max: 10_000, noNaN: true, noDefaultInfinity: true })
const angle = fc.double({ min: -2 * Math.PI, max: 2 * Math.PI, noNaN: true, noDefaultInfinity: true })
const axis = fc.constantFrom<[number, number, number]>([1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, -1, 1])
const specArb: fc.Arbitrary<FuzzSpec> = fc.record({
  kind: fc.constantFrom<'box' | 'cylinder'>('box', 'cylinder'),
  w: positiveDim,
  h: positiveDim,
  d: positiveDim,
  x: position,
  y: position,
  z: position,
  dx: position,
  dy: position,
  dz: position,
  angle,
  axis,
})

/** @param s - one fuzz input @returns generated .faijs source */
function scriptOf(s: FuzzSpec): string {
  const base = s.kind === 'box'
    ? `cad.box(${s.w}, ${s.h}, ${s.d}, { pnt: [${s.x}, ${s.y}, ${s.z}] })`
    : `cad.cylinder(${s.w}, ${s.h}, { pnt: [${s.x}, ${s.y}, ${s.z}] })`
  return [
    `let part = ${base}`,
    `let moved = cad.translate(part, { offset: [${s.dx}, ${s.dy}, ${s.dz}] })`,
    `let out = cad.rotate(moved, ${s.angle}, { axis: [${s.axis.join(', ')}] })`,
    'let v = cad.volume(out)',
  ].join('\n')
}

/** @param v - candidate numeric value @returns true when finite */
function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

await registerOcctBrepEngine()
const runtime = createRuntime(createNodePorts())
let checked = 0
const started = performance.now()

try {
  await fc.assert(
    fc.asyncProperty(specArb, async (spec) => {
      const r = await runtime.execute(scriptOf(spec))
      if (r.failedAt) {
        throw new Error(`execution failed at ${r.failedAt.callee}: ${r.failedAt.message}`)
      }
      const rawVol = r.activeValues?.get('v' as never)
      const vol = typeof rawVol === 'number' ? rawVol : Number(rawVol)
      if (!finite(vol) || vol <= 0) throw new Error(`invalid volume: ${String(rawVol)}`)
      const shape = r.outputs?.get('out' as never) as Shape | undefined
      if (!shape) throw new Error('missing output shape')
      const positions = shape.positions
      const indices = shape.indices
      if (!positions || !indices || positions.length === 0 || indices.length === 0) {
        throw new Error('missing mesh payload')
      }
      let min = [Infinity, Infinity, Infinity]
      let max = [-Infinity, -Infinity, -Infinity]
      for (let i = 0; i < positions.length; i++) {
        const v = positions[i]!
        if (!finite(v)) throw new Error(`non-finite vertex at ${i}: ${String(v)}`)
        const axis = i % 3
        if (v < min[axis]!) min[axis] = v
        if (v > max[axis]!) max[axis] = v
      }
      for (let i = 0; i < 3; i++) {
        if (!finite(min[i]) || !finite(max[i])) throw new Error(`non-finite bbox: ${JSON.stringify({ min, max })}`)
        if (min[i]! > max[i]! + 1e-6) throw new Error(`inverted bbox: ${JSON.stringify({ min, max })}`)
      }
      const vertexCount = positions.length / 3
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i]!
        if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
          throw new Error(`mesh index out of bounds at ${i}: ${idx} (vertices=${vertexCount})`)
        }
      }
      checked += 1
    }),
    { numRuns: RUNS, seed: SEED, endOnFailure: true },
  )
  console.log(JSON.stringify({ ok: true, cases: checked, runs: RUNS, seed: SEED, elapsedMs: Math.round(performance.now() - started) }))
} catch (e) {
  console.log(JSON.stringify({
    ok: false,
    cases: checked,
    runs: RUNS,
    seed: SEED,
    error: e instanceof Error ? e.message : String(e),
    elapsedMs: Math.round(performance.now() - started),
  }))
  process.exitCode = 1
}