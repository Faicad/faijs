/**
 * Wave 2 contract gates: faceRef / edgeRef never fall back to legacy roleTable
 * on untracked shapes — they throw E_TOPO_NO_ROLE_TABLE (message mentions
 * no-tracking) instead of fabricating a persistent TopoKey.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { faceRef } from '../../src/api/face-ref'
import { edgeRef } from '../../src/api/edge-ref'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { TopoRefError } from '../../src/topology/naming'

function expectNoTrackingError(fn: () => unknown): void {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught).toBeInstanceOf(TopoRefError)
  const err = caught as TopoRefError
  expect(err.code).toBe('E_TOPO_NO_ROLE_TABLE')
  expect(err.message).toMatch(/no-tracking/)
}

describe('faceRef / edgeRef reject untracked shapes without legacy fallback', () => {
  it('throws E_TOPO_NO_ROLE_TABLE (no-tracking) for noTracking and journal-less shapes', async () => {
    const r = await executeScript(`
const a = cad.box(10, 10, 10)
const anon = cad.translate(cad.box(1, 1, 1), [0, 0, 0])
const { positive } = cad.splitByPlane(a, { point: [5, 0, 0], normal: [1, 0, 0] })
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const anon = r.activeValues!.get('anon') as Shape
    const positive = r.activeValues!.get('positive') as Shape
    expect(journalOfShape(anon)?.noTracking).toBe(true)

    expectNoTrackingError(() => faceRef(anon, 1))
    expectNoTrackingError(() => edgeRef(anon, 1))

    // Shapes from ops that attach no journal (splitByPlane) likewise fail closed.
    if (journalOfShape(positive) === undefined || journalOfShape(positive)!.noTracking === true) {
      expectNoTrackingError(() => faceRef(positive, 1))
      expectNoTrackingError(() => edgeRef(positive, 1))
    }
  }, 120_000)
})