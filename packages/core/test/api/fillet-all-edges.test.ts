/**
 * @vitest-environment node
 *
 * WP-1 — fillet explicit `edges: 'all'`, selector arrays / `or`, and diagnostics.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { assertFilletParams } from '../../src/api/fillet'

describe('WP-1 fillet all-edges selector', () => {
  it("accepts explicit 'all' and reports omitted/empty as E_SELECTION_EMPTY with 'all' hint", () => {
    expect(() => assertFilletParams({ edges: 'all', radius: 1 })).not.toThrow()
    expect(() => assertFilletParams({ radius: 1 })).toThrow(/E_SELECTION_EMPTY.*'all'/)
    expect(() => assertFilletParams({ edges: [], radius: 1 })).toThrow(/E_SELECTION_EMPTY.*'all'/)
  })

  it("edges:'all' matches the array and or selector combinations", async () => {
    const code = `
      let b1 = cad.box(10, 10, 10)
      let f1 = cad.fillet(b1, { edges: 'all', radius: 1 })
      let b2 = cad.box(10, 10, 10)
      let f2 = cad.fillet(b2, { edges: ['>Z', '<Z', '|Z'], radius: 1 })
      let b3 = cad.box(10, 10, 10)
      let f3 = cad.fillet(b3, { edges: '>Z or <Z or |Z', radius: 1 })
    `
    const r = await executeScript(code, { measure: true })
    expect(r.failedAt).toBeUndefined()
    const vols = ['f1', 'f2', 'f3'].map((n) => r.measurements?.find((m) => m.name === n)?.values.volume)
    expect(vols.every((v) => typeof v === 'number' && v > 0)).toBe(true)
    expect(vols[0]).toBeCloseTo(vols[1]!, 6)
    expect(vols[0]).toBeCloseTo(vols[2]!, 6)
  }, 90_000)

  it('zero-hit selector reports E_SELECTION_EMPTY with edge count and examples', async () => {
    const r = await executeScript(
      `let b = cad.box(10, 10, 10)
       let f = cad.fillet(b, { edges: '>Z and <Z', radius: 1 })`,
      {},
    )
    expect(r.failedAt?.code).toBe('E_SELECTION_EMPTY')
    expect(r.failedAt?.message).toMatch(/0 edge entities/)
    expect(r.failedAt?.message).toMatch(/>Z/)
  }, 60_000)
})