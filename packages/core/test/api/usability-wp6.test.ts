/**
 * @vitest-environment node
 * WP6 (plan 2026-12-24) — consume-rule message truthfulness + static check warnings.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, beforeAll } from 'vitest'
import { cliCheck } from '../../src/node-host/cli'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

function checkCode(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'faijs-wp6-check-'))
  try {
    const file = join(dir, 'case.faijs')
    writeFileSync(file, code)
    return cliCheck(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const REUSE = `const a = cad.box(10 * MM, 10 * MM, 10 * MM)
const b = cad.box(4 * MM, 4 * MM, 4 * MM)
const c = cad.subtract(a, b)
const d = cad.subtract(a, c)
`

describe('WP6 7.1: consume-rule messages match the active mode', () => {
  it('warn mode says it continues without release and does not claim release', async () => {
    const rt = new CadRuntime(
      { events: { emit() {} } },
      { cad: createApiNamespaceWithEditorOps() },
      { consumeRule: 'warn' },
    )
    const r = await rt.execute(REUSE)
    expect(r.failedAt).toBeUndefined()
    const warns = (r.infos ?? []).filter((s) => s.includes('consume-rule:warn'))
    expect(warns.length).toBeGreaterThan(0)
    const msg = warns.join('\n')
    expect(msg).toContain('consume-rule:warn')
    expect(msg).toContain('continues without release')
    expect(msg).toContain('was already consumed at line 3')
    expect(msg).not.toContain('must not be referenced again')
    expect(msg).not.toContain('it is released there')
    expect(msg).toContain('a.keep()')
  })

  it('error mode still throws E_USE_AFTER_CONSUME and uses accurate keep() wording', async () => {
    const rt = new CadRuntime(
      { events: { emit() {} } },
      { cad: createApiNamespaceWithEditorOps() },
      { consumeRule: 'error' },
    )
    await expect(rt.execute(REUSE)).rejects.toMatchObject({
      code: 'E_USE_AFTER_CONSUME',
      message: expect.stringContaining(`add a statement 'a.keep()' before line 3`),
    })
  })

  it('check reports static consume warnings with producer/consume/use line numbers without failing', () => {
    const c = checkCode(REUSE)
    expect(c.ok).toBe(true)
    const warn = c.warnings.find((w) => w.includes('[consume-rule:warn]') && w.includes('"a"'))
    expect(warn).toBeDefined()
    expect(warn).toContain('line 1')
    expect(warn).toContain('line 3')
    expect(warn).toContain('line 4')
    expect(warn).toContain('keep()')
  })

  it('check does not warn for legal reuse of a 2D profile across two extrudes', () => {
    const c = checkCode(`
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }] })
const a = cad.extrude(sk, { length: 10 })
const b = cad.extrude(sk, { length: 20 })
`)
    expect(c.ok).toBe(true)
    expect(c.warnings.filter((w) => w.includes('consume-rule:warn'))).toHaveLength(0)
  })
})