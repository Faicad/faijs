/**
 * @vitest-environment node
 * Smoke test: every official `examples/modeling/*.faijs` must pass check and run.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it, expect, beforeAll } from 'vitest'
import { cliCheck, cliRun } from '../../src/node-host/cli'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'

const EXAMPLES_DIR = resolve(__dirname, '../../../../examples/modeling')

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('examples/modeling/*.faijs smoke', () => {
  const files = readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith('.faijs')).sort()

  for (const file of files) {
    it(`${file}: check OK and run produces geometry`, async () => {
      const full = join(EXAMPLES_DIR, file)
      const chk = cliCheck(full)
      expect(chk.ok, chk.errors.map((e) => `${e.line ?? '?'}: ${e.message}`).join('\n')).toBe(true)
      const dir = mkdtempSync(join(tmpdir(), 'faijs-example-'))
      try {
        const out = join(dir, 'out.stl')
        const res = await cliRun(full, out, {})
        expect(res.ok, res.error ?? '').toBe(true)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }, 120_000)
  }
})