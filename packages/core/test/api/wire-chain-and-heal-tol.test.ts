/**
 * @vitest-environment node
 *
 * F5 — wireFromEdges chaining & heal tolerance:
 * - `wireFromEdges({ order: 'chain' })` orders scrambled/reversed edges by
 *   endpoint connectivity (flipping orientation where needed) and produces a
 *   closed wire that downstream fillSurface can consume;
 * - small gap (0.5 * tolerance): `{ order: 'chain', bridge: true, closed: true }`
 *   bridges with a straight edge, while `bridge: false` reports disconnect;
 * - multi-loop and ambiguous-branch inputs are rejected with dedicated codes;
 * - invalid `order` rejects with E_WIRE_FROM_EDGES_BAD_ORDER;
 * - `heal` / `healSolid` / `autoHeal` accept `{ tolerance }` (default 1e-6) and
 *   reject non-positive/non-finite tolerance.
 *
 * Run: npx vitest run test/api/wire-chain-and-heal-tol.test.ts --maxWorkers=1
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { wireFromEdges } from '../../src/api/wire-from-edges'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120_000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

async function exec(code: string): Promise<ExecutionResult> {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

function shapeOf(result: ExecutionResult, part: string): Shape {
  expect(result.failedAt).toBeUndefined()
  const s = result.outputs.get(asPartName(part))
  if (!s) throw new Error(`no output for ${part}`)
  return s as Shape
}

function failedText(result: ExecutionResult): string {
  expect(result.failedAt).toBeDefined()
  return JSON.stringify(result.failedAt)
}

const lengthOf = (s: Shape): number => getBrepApi().getLength(brepOf(s) as never)

/** Square 10×10 loop, edges supplied scrambled with three edges reversed. */
const SCRAMBLED_LOOP =
  `const e1 = cad.edge([0,0,0],[10,0,0])\n` +
  `const e2 = cad.edge([10,10,0],[10,0,0])\n` +
  `const e3 = cad.edge([0,10,0],[10,10,0])\n` +
  `const e4 = cad.edge([0,0,0],[0,10,0])\n`

/** Square 10×10 loop with the closing vertex pulled up by 5e-6 (0.5 * 1e-5 tolerance). */
const SMALL_GAP_LOOP =
  `const e1 = cad.edge([0,0,0],[10,0,0])\n` +
  `const e2 = cad.edge([10,0,0],[10,10,0])\n` +
  `const e3 = cad.edge([10,10,0],[0,10,0])\n` +
  `const e4 = cad.edge([0,10,0],[0,0.000005,0])\n` +
  `const tol = 1e-5\n`

describe('F5 — wireFromEdges order: chain', () => {
  it('scrambled + reversed closed loop succeeds and downstream fillSurface consumes it', async () => {
    const r = await exec(
      SCRAMBLED_LOOP +
        `const w = cad.wireFromEdges([e3, e1, e4, e2], { order: 'chain', closed: true })\n` +
        `const f = cad.fillSurface(w)\n`,
    )
    const w = shapeOf(r, 'w')
    expect(getBrepApi().curveIsClosed(brepOf(w) as never)).toBe(true)
    expect(lengthOf(w)).toBeCloseTo(40, 3)
    // fillSurface produced a face from the chained wire
    const f = shapeOf(r, 'f')
    expect(String(getBrepApi().shapeType(brepOf(f) as never)).toLowerCase()).toBe('face')
  }, 120_000)

  it('order: input remains default and still rejects an un-ordered scrambled list', async () => {
    const r = await exec(
      SCRAMBLED_LOOP + `const w = cad.wireFromEdges([e3, e1, e4, e2], { closed: true })\n`,
    )
    expect(r.failedAt).toBeDefined()
  }, 120_000)

  it('invalid order rejects with E_WIRE_FROM_EDGES_BAD_ORDER', async () => {
    const r = await exec(
      SCRAMBLED_LOOP + `const w = cad.wireFromEdges([e1, e2, e3, e4], { order: 'nearest' })\n`,
    )
    expect(failedText(r)).toMatch(/E_WIRE_FROM_EDGES_BAD_ORDER/)
  }, 120_000)

  it('small gap + bridge:true closes the loop with a bridge edge', async () => {
    const r = await exec(
      SMALL_GAP_LOOP +
        `const w = cad.wireFromEdges([e1, e2, e3, e4], { order: 'chain', bridge: true, closed: true, tolerance: tol })\n`,
    )
    const w = shapeOf(r, 'w')
    expect(getBrepApi().curveIsClosed(brepOf(w) as never)).toBe(true)
    // 40 + bridge length 5e-6
    expect(lengthOf(w)).toBeCloseTo(40 + 5e-6, 3)
  }, 120_000)

  it('same small gap + bridge:false rejects with E_WIRE_FROM_EDGES_DISCONNECTED', async () => {
    const r = await exec(
      SMALL_GAP_LOOP +
        `const w = cad.wireFromEdges([e1, e2, e3, e4], { order: 'chain', bridge: false, closed: true, tolerance: tol })\n`,
    )
    expect(failedText(r)).toMatch(/E_WIRE_FROM_EDGES_DISCONNECTED/)
  }, 120_000)

  it('two disjoint loops reject with E_WIRE_FROM_EDGES_DISCONNECTED', async () => {
    const twoLoops =
      SCRAMBLED_LOOP +
      `const f1 = cad.edge([100,0,0],[110,0,0])\n` +
      `const f2 = cad.edge([110,0,0],[110,10,0])\n` +
      `const f3 = cad.edge([110,10,0],[100,10,0])\n` +
      `const f4 = cad.edge([100,10,0],[100,0,0])\n`
    const r = await exec(
      twoLoops + `const w = cad.wireFromEdges([e1, e2, e3, e4, f1, f2, f3, f4], { order: 'chain' })\n`,
    )
    expect(failedText(r)).toMatch(/E_WIRE_FROM_EDGES_DISCONNECTED/)
  }, 120_000)

  it('fork/branch ambiguity rejects with E_WIRE_FROM_EDGES_AMBIGUOUS_CHAIN', async () => {
    const r = await exec(
      `const e0 = cad.edge([0,0,0],[10,0,0])\n` +
        `const e1 = cad.edge([10,0,0],[10,10,0])\n` +
        `const e2 = cad.edge([10,0,0],[20,5,0])\n` +
        `const w = cad.wireFromEdges([e0, e1, e2], { order: 'chain' })\n`,
    )
    expect(failedText(r)).toMatch(/E_WIRE_FROM_EDGES_AMBIGUOUS_CHAIN/)
  }, 120_000)

  it('TS direct: single edge with order chain still builds a wire', async () => {
    const r = await exec(`let e = cad.edge([0,0,0],[5,0,0])\n`)
    const e = shapeOf(r, 'e')
    const w = await wireFromEdges([e], { order: 'chain' })
    expect(lengthOf(w as Shape)).toBeCloseTo(5, 6)
  }, 120_000)
})

describe('F5 — heal / healSolid / autoHeal tolerance', () => {
  it('heal accepts options.tolerance on solid', async () => {
    const r = await exec(
      `let b = cad.box(10,10,10)\n` +
        `let h = cad.heal(b, { tolerance: 1e-4 })\n`,
    )
    const h = shapeOf(r, 'h')
    expect(getBrepApi().getVolume(brepOf(h) as never)).toBeCloseTo(1000, 3)
  }, 120_000)

  it('healSolid accepts options.tolerance', async () => {
    const r = await exec(
      `let b = cad.box(10,10,10)\n` +
        `let h = cad.healSolid(b, { tolerance: 1e-4 })\n`,
    )
    const h = shapeOf(r, 'h')
    expect(getBrepApi().getVolume(brepOf(h) as never)).toBeCloseTo(1000, 3)
  }, 120_000)

  it('heal on a wire forwards options.tolerance', async () => {
    const r = await exec(
      `let e = cad.edge([0,0,0],[10,0,0])\n` +
        `let w = cad.wireFromEdges([e])\n` +
        `let h = cad.heal(w, { tolerance: 1e-4 })\n`,
    )
    const h = shapeOf(r, 'h')
    expect(lengthOf(h)).toBeCloseTo(10, 6)
  }, 120_120)

  it('heal rejects non-positive / NaN tolerance', async () => {
    const neg = await exec(`let b = cad.box(10,10,10)\nlet h = cad.heal(b, { tolerance: -1 })\n`)
    expect(failedText(neg)).toMatch(/INVALID_TOLERANCE/)
    const zero = await exec(`let b = cad.box(10,10,10)\nlet h = cad.healSolid(b, { tolerance: 0 })\n`)
    expect(failedText(zero)).toMatch(/INVALID_TOLERANCE/)
    const nan = await exec(`let b = cad.box(10,10,10)\nlet h = cad.heal(b, { tolerance: NaN })\n`)
    expect(failedText(nan)).toMatch(/INVALID_TOLERANCE|E_ARGS_NOT_FINITE/)
  }, 120_000)

  it('autoHeal accepts options.tolerance and rejects invalid tolerance', async () => {
    const ok = await exec(
      `let b = cad.box(10,10,10)\n` +
        `let h = cad.autoHeal(b, { tolerance: 1e-4, fixSelfIntersection: true })\n`,
    )
    expect(ok.failedAt).toBeUndefined()
    const bad = await exec(
      `let b = cad.box(10,10,10)\n` +
        `let h = cad.autoHeal(b, { tolerance: -1 })\n`,
    )
    expect(failedText(bad)).toMatch(/INVALID_TOLERANCE/)
  }, 120_000)
})