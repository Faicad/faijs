/**
 * @vitest-environment node
 *
 * --quiet-warnings is display-only for cliCheck: the returned diagnostics must
 * stay identical whether or not the caller passes quietWarnings.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliCheck } from '../../src/node-host/cli'

describe('cliCheck quietWarnings display-only contract', () => {
  it('keeps warnings and warningEntries intact when quietWarnings is passed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'faijs-cli-quiet-'))
    const file = join(dir, 'bare.fai.js')
    try {
      writeFileSync(file, 'let b = cad.box(20, 30, 40)\n')
      const full = cliCheck(file)
      const quiet = cliCheck(file, { quietWarnings: ['E_DIM_BARE_NUMBER'] })
      expect(full.warnings.length).toBe(1)
      expect(quiet.warnings).toEqual(full.warnings)
      expect(quiet.warningEntries).toEqual(full.warningEntries)
      expect(quiet.warningEntries?.[0]?.code).toBe('E_DIM_BARE_NUMBER')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})