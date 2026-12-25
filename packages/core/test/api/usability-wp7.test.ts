/**
 * @vitest-environment node
 * WP7 (plan 2026-12-24) — CLI summary completeness, notice noise, English notices.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { cliCheck } from '../../src/node-host/cli'
import { executeScript } from '../../src/node-host/execute-script'

function checkCode(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'faijs-wp7-check-'))
  try {
    const file = join(dir, 'case.faijs')
    writeFileSync(file, code)
    return cliCheck(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('WP7 8.1: check callees include nested calls', () => {
  it('alignTo(extrude(profile(...))) lists profile, extrude, alignTo and exportStep', () => {
    const c = checkCode(`
const p = cad.alignTo(cad.extrude(cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }] }), { length: 5 }), { z: ['min', 0] })
cad.exportStep(p, 'a.step')
`)
    expect(c.ok).toBe(true)
    const names = (c.script?.calls ?? []).map((x) => x.callee)
    expect(names).toContain('profile')
    expect(names).toContain('extrude')
    expect(names).toContain('alignTo')
    expect(names).toContain('exportStep')
    // legacy field keeps its statement-level meaning
    expect(c.script?.callees).toEqual(['alignTo', 'exportStep'])
  })
})

describe('WP7 8.2/8.3: noise suppression and English boolean notice', () => {
  it('CLI check reports no chain warning for chained statements', () => {
    const c = checkCode("const a = cad.box(10, 20, 30).fillet({ edges: '|Z', radius: 1 })\n")
    expect(c.ok).toBe(true)
    expect(c.warnings.some((w) => /chained|expandChains/i.test(w))).toBe(false)
    expect((c.warningEntries ?? []).some((e) => e.code === 'W_CHAIN_STATEMENT')).toBe(false)
  })

  it('disjoint union W_BOOLEAN_MULTI_SOLID message is ASCII English without duplicate "boolean boolean/"', async () => {
    const r = await executeScript(`
const a = cad.box(10, 10, 10)
const b = cad.box(10, 10, 10, { pnt: [20, 0, 0] })
const u = cad.union(a, b)
`, {})
    expect(r.failedAt).toBeUndefined()
    const all = `${r.diagnostics.join('\n')}\n${r.diagnosticEntries.map((e) => e.message).join('\n')}`
    expect(all).toContain('boolean/union')
    expect(all).not.toContain('boolean boolean/')
    expect(all).toContain('A single part splitting into multiple solids')
    expect(/[^\x20-\x7E]/.test(all.match(/\[faijs\][^\n]*/)?.[0] ?? '')).toBe(false)
  })

  it('.map and .filter pure-data calls pass check without array-method error', () => {
    const c = checkCode(`
const pts = [1, 2, 3]
const doubled = pts.map((p) => p * 2)
const evens = pts.filter((p) => p % 2 === 0)
const b = cad.box(10, 10, 10)
`)
    expect(c.errors.filter((e) => e.message.includes('array method'))).toHaveLength(0)
  })
})