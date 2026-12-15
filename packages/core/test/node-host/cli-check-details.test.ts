/**
 * @vitest-environment node
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { cliCheck } from '../../src/node-host/cli'

describe('cliCheck structured diagnostic details', () => {
  it('passes code and details through and keeps them JSON-serializable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'faijs-cli-check-'))
    try {
      const file = join(dir, 'bad.fai.js')
      writeFileSync(file, 'let s = cad.box(10 * MM + 5 * DEGREE, 10 * MM, 10 * MM)\n')
      const r = cliCheck(file)
      expect(r.ok).toBe(false)
      const err = r.errors.find((e) => e.code === 'E_DIM_MISMATCH')
      expect(err).toBeDefined()
      expect(err!.details).toEqual({
        conflict: { leftDim: 'length', rightDim: 'angle', leftExpr: '10 * MM', rightExpr: '5 * DEGREE', operator: '+' },
      })
      const parsed = JSON.parse(JSON.stringify(r)) as typeof r
      expect(parsed.errors.find((e) => e.code === 'E_DIM_MISMATCH')?.details).toBeDefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})