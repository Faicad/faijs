/**
 * @vitest-environment node
 *
 * 2.1 — open-profile closure gate across every face-building entry point.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { face } from '../../src/api/brep-topology'
import type { Shape } from '../../src/shape/types'

const OPEN_LOOP = `{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
] }`

const CLOSED_LOOP = `{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }`

describe('2.1 open contour guard', () => {
  it('profile face mode rejects an open contour with E_PROFILE_OPEN and close:true hint', async () => {
    const r = await executeScript(`let p = cad.profile({ contours: [${OPEN_LOOP}] })`, {})
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
    expect(r.failedAt?.message).toContain('contour 1 is open')
    expect(r.failedAt?.message).toContain('close: true')
  }, 60_000)

  it('profile close:true adds a closing edge, reports info, and yields the expected volume', async () => {
    const r = await executeScript(
      `let f = cad.profile({ contours: [${OPEN_LOOP}], close: true, closeMaxGap: 10 })
       let p = cad.extrude(f, 5)`,
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((x) => x.name === 'p')?.values.volume).toBeCloseTo(500, 3)
    expect(r.diagnosticEntries?.some((e) => e.code === 'I_PROFILE_AUTO_CLOSED')).toBe(true)
  }, 60_000)

  it('profile as:wire still allows an open chain', async () => {
    const r = await executeScript(`let w = cad.profile({ contours: [${OPEN_LOOP}], as: 'wire' })`, {})
    expect(r.failedAt).toBeUndefined()
  }, 60_000)

  it('sketchOnPlane face mode rejects open, as:wire allows open', async () => {
    const faceRun = await executeScript(
      `let f = cad.sketchOnPlane({ contours: [${OPEN_LOOP}], plane: 'XY' })`,
      {},
    )
    expect(faceRun.failedAt?.code).toBe('E_PROFILE_OPEN')
    const wireRun = await executeScript(
      `let f = cad.sketchOnPlane({ contours: [${OPEN_LOOP}], plane: 'XY', as: 'wire' })`,
      {},
    )
    expect(wireRun.failedAt).toBeUndefined()
  }, 90_000)

  it('sketchOnFace face mode rejects open', async () => {
    const r = await executeScript(
      `let b = cad.box(30, 30, 10)
       let f = cad.sketchOnFace({ on: b, face: '>Z', contours: [${OPEN_LOOP}] })`,
      {},
    )
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
  }, 90_000)

  it('sketchOnSurface face mode rejects open', async () => {
    const r = await executeScript(
      `let b = cad.box(30, 30, 10)
       let f = cad.sketchOnSurface({ on: b, face: '>Z', contours: [${OPEN_LOOP}] })`,
      {},
    )
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
  }, 120_000)

  it('punchHole rejects open contour', async () => {
    const r = await executeScript(
      `let b = cad.box(30, 30, 10)
       let h = cad.punchHole({ on: b, face: '>Z', contours: [${OPEN_LOOP}], height: 3 })`,
      {},
    )
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
  }, 120_000)

  it('faceFromWire / nonPlanarFace / faceOnSurface reject an open wire', async () => {
    const fw = await executeScript(
      `let w = cad.profile({ contours: [${OPEN_LOOP}], as: 'wire' })
       let f = cad.faceFromWire(w)`,
      {},
    )
    expect(fw.failedAt?.code).toBe('E_PROFILE_OPEN')

    const np = await executeScript(
      `let w = cad.profile({ contours: [${OPEN_LOOP}], as: 'wire' })
       let f = cad.nonPlanarFace(w)`,
      {},
    )
    expect(np.failedAt?.code).toBe('E_PROFILE_OPEN')

    const fo = await executeScript(
      `let host = cad.profile({ contours: [${CLOSED_LOOP}] })
       let w = cad.profile({ contours: [${OPEN_LOOP}], as: 'wire' })
       let f = cad.faceOnSurface(host, w)`,
      {},
    )
    expect(fo.failedAt?.code).toBe('E_PROFILE_OPEN')
  }, 120_000)

  it('library brep-topology.face returns E_PROFILE_OPEN for an open wire', async () => {
    const wireRun = await executeScript(
      `let w = cad.profile({ contours: [${OPEN_LOOP}], as: 'wire' })`,
      { includeOutputs: true },
    )
    const w = wireRun.outputs?.get('w') as Shape
    const res = face(w)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error.code).toBe('E_PROFILE_OPEN')
      expect(res.error.message).toContain('not closed')
    }
  }, 60_000)
})