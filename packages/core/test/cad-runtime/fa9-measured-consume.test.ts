/**
 * FA-9: `I_CONSUMED_AFTER_MEASURE` info when a measured variable is consumed.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecBackendChoice } from '../../src/cad-runtime/exec-backend'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { executeScript } from '../../src/node-host/execute-script'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

const MEASURED_THEN_CONSUMED = [
  'let part = cad.box(20, 20, 20, { pnt: [0, 0, 0] })',
  'let v = cad.volume(part)',
  'let other = cad.box(5, 5, 5, { pnt: [0, 0, 0] })',
  'let out = cad.union(part, other)',
].join('\n')

const NOT_MEASURED = [
  'let part = cad.box(20, 20, 20, { pnt: [0, 0, 0] })',
  'let other = cad.box(5, 5, 5, { pnt: [0, 0, 0] })',
  'let out = cad.union(part, other)',
].join('\n')

function makeRuntime(execBackend?: ExecBackendChoice, consumeRule: 'warn' | 'error' | 'off' = 'warn'): CadRuntime {
  return new CadRuntime(
    { events: { emit() {} } },
    { cad: createApiNamespaceWithEditorOps() },
    { consumeRule, ...(execBackend ? { execBackend } : {}) },
  )
}

describe('FA-9: measured-before-consume info', () => {
  for (const backend of ['vm', 'interpreter'] as const) {
    it(`${backend}: measured then consumed emits one I_CONSUMED_AFTER_MEASURE info`, async () => {
      const r = await makeRuntime(backend).execute(MEASURED_THEN_CONSUMED)
      expect(r.failedAt).toBeUndefined()
      const info = (r.infoEntries ?? []).filter((e) => e.code === 'I_CONSUMED_AFTER_MEASURE')
      expect(info).toHaveLength(1)
      expect(info[0]!.severity).toBe('info')
      expect(info[0]!.op).toBe('union')
      expect(info[0]!.lineNo).toBe(4)
      expect(info[0]!.message).toBe(
        'variable "part" was measured before being consumed by "union" at line 4; ' +
          'its measurement remains in the execution snapshot (use keep/keepHidden to retain the geometry)',
      )
    }, 180000)

    it(`${backend}: unmeasured variable consumed directly has no such info`, async () => {
      const r = await makeRuntime(backend).execute(NOT_MEASURED)
      expect(r.failedAt).toBeUndefined()
      expect((r.infoEntries ?? []).some((e) => e.code === 'I_CONSUMED_AFTER_MEASURE')).toBe(false)
    }, 180000)
  }

  it('warn is emitted before info on the same statement', async () => {
    const code = [
      'let u = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let w = cad.box(5, 5, 5, { pnt: [0, 0, 0] })',
      'let x = cad.union(u, w)',
      'let m = cad.volume(u)',
      'let y = cad.union(x, u)',
    ].join('\n')
    const r = await makeRuntime('vm').execute(code)
    expect(r.failedAt).toBeUndefined()
    const entries = r.infoEntries ?? []
    const warnIdx = entries.findIndex((e) => e.code === 'W_USE_AFTER_CONSUME')
    const infoIdx = entries.findIndex((e) => e.code === 'I_CONSUMED_AFTER_MEASURE' && e.lineNo === 5)
    expect(warnIdx).toBeGreaterThanOrEqual(0)
    expect(infoIdx).toBeGreaterThanOrEqual(0)
    expect(warnIdx).toBeLessThan(infoIdx)
  }, 180000)

  it('executeScript measure:true registers generated shapes for the info', async () => {
    const r = await executeScript(
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })\n' +
        'let b = cad.box(5, 5, 5, { pnt: [0, 0, 0] })\n' +
        'let c = cad.union(a, b)\n',
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    const info = (r.diagnosticEntries ?? []).filter((e) => e.code === 'I_CONSUMED_AFTER_MEASURE')
    expect(info.map((e) => e.message).some((m) => m.includes('variable "a"'))).toBe(true)
  }, 120000)

  it('measuredNames are cleared between two executes', async () => {
    const rt = makeRuntime('vm')
    const first = await rt.execute(MEASURED_THEN_CONSUMED)
    expect((first.infoEntries ?? []).some((e) => e.code === 'I_CONSUMED_AFTER_MEASURE')).toBe(true)
    // Same variable names, but no cad.volume call this time.
    const second = await rt.execute(NOT_MEASURED)
    expect((second.infoEntries ?? []).some((e) => e.code === 'I_CONSUMED_AFTER_MEASURE')).toBe(false)
  }, 300000)
})