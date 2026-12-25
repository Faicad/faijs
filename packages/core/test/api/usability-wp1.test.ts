/**
 * WP1 regression tests: boolean compound tools, inline temporaries lineage,
 * cone two-argument normalization, error classification, watertight roster.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import { measureTerminals, formatMeasurementRoster } from '../../src/measurement/measure-roster'
import { classifyBooleanError } from '../../src/api/boolean'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)
afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
function run(code: string) {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

const TWO_INTERIOR_HOLES = `
  const base = cad.box(40, 10, 10)
  const t1 = cad.cylinder(2, 10, { pnt: [10, 5, 0] })
  const t2 = cad.cylinder(2, 10, { pnt: [30, 5, 0] })
`
const EXPECTED_VOLUME = 4000 - 2 * Math.PI * 4 * 10 // 3748.67

describe('WP1: compound tools normalized to independent tools for subtract', () => {
  it('cad.compound({ members: [t1, t2] }) cuts both holes', async () => {
    const r = await run(`${TWO_INTERIOR_HOLES}
      const tools = cad.compound({ members: [t1, t2] })
      const out = cad.subtract(base, tools)
    `)
    expect(r.failedAt).toBeUndefined()
    const out = r.outputs.get(asPartName('out'))!
    const roster = measureTerminals({
      terminals: r.terminals ?? [],
      outputs: r.outputs as ReadonlyMap<string, { positions?: Float32Array }>,
      brepSolids: r.brepSolids,
      hiddenNames: new Set(['base', 't1', 't2', 'tools']),
    })
    const shapecount = roster.find((m) => m.name === 'out')
    expect(shapecount?.volume).toBeCloseTo(EXPECTED_VOLUME, 0)
    expect(formatMeasurementRoster(roster)).toContain('/W=ok/BV=ok')
    void out
  }, 120000)

  it('positional array shorthand cad.compound([t1, t2]) also cuts both holes', async () => {
    const r = await run(`${TWO_INTERIOR_HOLES}
      const tools = cad.compound([t1, t2])
      const out = cad.subtract(base, tools)
    `)
    expect(r.failedAt).toBeUndefined()
    const roster = measureTerminals({
      terminals: r.terminals ?? [],
      outputs: r.outputs as ReadonlyMap<string, { positions?: Float32Array }>,
      brepSolids: r.brepSolids,
      hiddenNames: new Set(['base', 't1', 't2', 'tools']),
    })
    expect(roster.find((m) => m.name === 'out')?.volume).toBeCloseTo(EXPECTED_VOLUME, 0)
  }, 120000)

  it('inline anonymous temporary cad.subtract(base, cad.compound([t1, t2])) passes lineage N1', async () => {
    const r = await run(`${TWO_INTERIOR_HOLES}
      const out = cad.subtract(base, cad.compound([t1, t2]))
    `)
    expect(r.failedAt).toBeUndefined()
  }, 120000)

  it('two-tool result is watertight (W=ok) even though OCCT returns a compound wrapper', async () => {
    const r = await run(`${TWO_INTERIOR_HOLES}
      const tools = cad.compound([t1, t2])
      const out = cad.subtract(base, tools)
    `)
    expect(r.failedAt).toBeUndefined()
    const roster = measureTerminals({
      terminals: r.terminals ?? [],
      outputs: r.outputs as ReadonlyMap<string, { positions?: Float32Array }>,
      brepSolids: r.brepSolids,
      hiddenNames: new Set(['base', 't1', 't2', 'tools']),
    })
    const m = roster.find((e) => e.name === 'out')
    expect(m?.watertight).toBe(true)
    expect(m?.shapeType).toBe('compound')
  }, 120000)
})

describe('WP1: classifyBooleanError', () => {
  it('bbox/no-geometry errors become E_BOOLEAN_INPUT_FAILED', () => {
    const c = classifyBooleanError('getBoundingBox: shape has no geometry', 'subtract')
    expect(c.code).toBe('E_BOOLEAN_INPUT_FAILED')
    expect(c.hint).toMatch(/empty compounds/i)
  })
  it('tool/cut errors become E_BOOLEAN_TOOL_FAILED', () => {
    const c = classifyBooleanError('BRepAlgoAPI_Cut: tool argument is invalid', 'subtract')
    expect(c.code).toBe('E_BOOLEAN_TOOL_FAILED')
  })
  it('unknown errors become E_BOOLEAN_FAILED', () => {
    const c = classifyBooleanError('operation failed', 'union')
    expect(c.code).toBe('E_BOOLEAN_FAILED')
    expect(c.hint).toMatch(/fuzzyValue/)
  })
})

describe('WP1: cone two-argument normalization', () => {
  it('cone(3, 5) becomes a cylinder r=3 h=5 and reports I_CONE_TWO_ARG', async () => {
    const r = await run(`const c = cad.cone(3, 5)`)
    expect(r.failedAt).toBeUndefined()
    const roster = measureTerminals({
      terminals: r.terminals ?? [],
      outputs: r.outputs as ReadonlyMap<string, { positions?: Float32Array }>,
      brepSolids: r.brepSolids,
    })
    expect(roster[0]?.volume).toBeCloseTo(Math.PI * 9 * 5, 1)
    expect((r.infoEntries ?? []).some((e) => e.code === 'I_CONE_TWO_ARG')).toBe(true)
  }, 120000)

  it('cone(5, 5, 10) with equal positive radii builds the cylinder solid', async () => {
    // GOTCHA (two-value pin): OCCT makeCone rejects "two identic radii";
    // the op normalizes radiusBottom === radiusTop to the cylinder primitive.
    const r = await run(`const c = cad.cone(5 * MM, 5 * MM, 10 * MM)`)
    expect(r.failedAt).toBeUndefined()
    const roster = measureTerminals({
      terminals: r.terminals ?? [],
      outputs: r.outputs as ReadonlyMap<string, { positions?: Float32Array }>,
      brepSolids: r.brepSolids,
    })
    expect(roster[0]?.volume).toBeCloseTo(Math.PI * 25 * 10, 1)
    expect(formatMeasurementRoster(roster)).toContain('/W=ok/BV=ok')
  }, 120000)

  it('cone(0, 0, 10) reports E_PRIMITIVE_DEGENERATE with both radii are zero', async () => {
    // GOTCHA (two-value pin): previously reported
    // `E_ARG_NOT_POSITIVE: cone.radiusBottom must be > 0, got 0` without
    // naming the degenerate two-zero-radii cause.
    const r = await run(`const c = cad.cone(0, 0, 10 * MM)`)
    expect(r.failedAt?.message).toContain('E_PRIMITIVE_DEGENERATE')
    expect(r.failedAt?.message).toContain('both radii are zero')
  }, 120000)
})