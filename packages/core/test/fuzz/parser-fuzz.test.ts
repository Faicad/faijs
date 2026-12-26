/**
 * @vitest-environment node
 *
 * P2-6 L0 parser / static-check fuzz.
 *
 * fast-check generates valid-ish JS-subset programs plus near-invalid byte
 * soup. Every case goes through `CadRuntime.check()` and must return a
 * well-shaped CheckResult inside the time budget — never an uncaught internal
 * exception and never an infinite loop. Failures carry the fixed seed so the
 * exact case can be replayed (fast-check also shrinks it automatically).
 *
 * Runs: default 50,000 (CI). Override locally with FAIJS_FUZZ_PARSE_RUNS.
 */
import { describe, it } from 'vitest'
import * as fc from 'fast-check'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'

const RUNS = Math.max(1, Number(process.env.FAIJS_FUZZ_PARSE_RUNS ?? 50_000))
const SEED = Number(process.env.FAIJS_FUZZ_SEED ?? 20261226)
const BUDGET_MS = 2_000

const ports: HostPorts = { events: { emit: () => undefined } }

const ident = fc.constantFrom(
  'part0', 'part1', 'x', 'y', 'z', 'w', 'h', 'd', 'r', 'a', 'cad', 'sketch', 'p0', '_a', '返回',
)
const num = fc.oneof(
  fc.integer({ min: -10_000, max: 10_000 }).map(String),
  fc.float({ min: -1e4, max: 1e4, noNaN: true }).map((v) => String(v)),
)
const strLit = fc.string({ minLength: 0, maxLength: 8 }).map((s) => JSON.stringify(s))
const atom = fc.oneof(ident, num, strLit, fc.constantFrom('true', 'false', 'null', 'undefined'))
const call = fc.tuple(
  fc.constantFrom(
    'cad.box', 'cad.cylinder', 'cad.translate', 'cad.rotate', 'cad.union', 'cad.cut',
    'cad.fillet', 'sketch', 'outerWire', 'cad.import_step', 'cad.exportStl', 'notAnOp',
  ),
  fc.array(fc.oneof(atom, fc.array(atom, { maxLength: 3 }).map((xs) => `[${xs.join(', ')}]`)), { maxLength: 3 }),
).map(([fn, args]) => `${fn}(${args.join(', ')})`)
const expr = fc.oneof(
  { arbitrary: atom, weight: 2 },
  { arbitrary: call, weight: 4 },
  fc.tuple(atom, fc.constantFrom('+', '-', '*', '/', '**', '==', '>', '&&'), atom).map(([a, op, b]) => `${a} ${op} ${b}`),
  fc.tuple(fc.constantFrom('DEGREE', 'MM', 'Math.sin', 'Math.max'), atom).map(([fn, a]) => `${fn}(${a})`),
  fc.array(atom, { minLength: 0, maxLength: 4 }).map((xs) => `[${xs.join(', ')}]`),
  fc.array(fc.tuple(atom, atom), { maxLength: 3 }).map((pairs) => `{ ${pairs.map(([k, v]) => `${k}: ${v}`).join(', ')} }`),
)
const stmt = fc.oneof(
  fc.tuple(ident, expr).map(([k, e]) => `let ${k} = ${e}`),
  fc.tuple(ident, expr).map(([k, e]) => `const ${k} = ${e}`),
  expr.map((e) => `${e}`),
  fc.tuple(ident, expr).map(([k, e]) => `${k} = ${e}`),
  fc.tuple(fc.constantFrom('keep', 'hide', 'keepHidden'), ident).map(([fn, k]) => `${fn}(${k})`),
  fc.tuple(expr, fc.constantFrom('len', 'count')).map(([e, k]) => `for (let i = 0; i < ${e}; i += 1) { keep(${k}) }`),
  fc.constantFrom('// comment', '/* block */', '\n', ''),
)
const program = fc.array(stmt, { minLength: 1, maxLength: 8 }).map((lines) => lines.join('\n'))

const noisySource = fc.array(
  fc.constantFrom('(', ')', '{', '}', '[', ']', ';', '"', "'", '`', 'cad', '.', 'box', '0', '1', '+', '\n', '中', '🚀', '$', '\\', '/', '*'),
  { minLength: 1, maxLength: 100 },
).map((chars) => chars.join(''))
const truncated = fc.tuple(program, fc.integer({ min: 0, max: 100 })).map(([src, pct]) =>
  src.slice(0, Math.floor((src.length * pct) / 100)) + ')'
)
const sourceGen = fc.oneof(
  { arbitrary: program, weight: 4 },
  { arbitrary: noisySource, weight: 2 },
  { arbitrary: truncated, weight: 2 },
)

const runtime = createRuntime(ports)

/** Throws a plain Error so fast-check treats it as a counterexample and shrinks. */
function assertCheckWellFormed(src: string): void {
  const started = performance.now()
  let res: ReturnType<typeof runtime.check>
  try {
    res = runtime.check(src)
  } catch (e) {
    throw new Error(`seed=${SEED} check() threw: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\nsource=${JSON.stringify(src)}`, { cause: e })
  }
  const elapsed = performance.now() - started
  if (!(elapsed <= BUDGET_MS)) {
    throw new Error(`seed=${SEED} check() exceeded ${BUDGET_MS}ms (${elapsed.toFixed(1)}ms)\nsource=${JSON.stringify(src)}`)
  }
  if (typeof res.ok !== 'boolean' || !Array.isArray(res.errors) || !Array.isArray(res.warnings)) {
    throw new Error(`seed=${SEED} malformed CheckResult\nsource=${JSON.stringify(src)}`)
  }
  for (const err of res.errors) {
    if (!err || typeof err.message !== 'string' || typeof err.stage !== 'string') {
      throw new Error(`seed=${SEED} malformed CheckError ${JSON.stringify(err)}\nsource=${JSON.stringify(src)}`)
    }
  }
  for (const w of res.warnings) {
    if (typeof w !== 'string') throw new Error(`seed=${SEED} malformed warning ${String(w)}\nsource=${JSON.stringify(src)}`)
  }
}

describe('P2-6 L0 parser / static-check fuzz', () => {
  it(`fast-check check() ${RUNS} cases: no internal exceptions, structured errors, bounded time`, () => {
    fc.assert(
      fc.property(sourceGen, (src) => assertCheckWellFormed(src)),
      { numRuns: RUNS, seed: SEED, endOnFailure: true },
    )
  }, 300_000)
})