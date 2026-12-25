/**
 * @vitest-environment node
 *
 * WP-0 — profile wire join tolerance, endpoint snapping, and arc endpoint fit.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

const CX = 24.38001178996
const CY = 239.9
const ARC_END = [23.380011789959, 239.9] as const
const LINE_END = [25.375, 240.0] as const

const GAP_LOOP = `{ segments: [
  { kind: 'line', x1: ${ARC_END[0]}, y1: ${ARC_END[1]}, x2: ${LINE_END[0]}, y2: ${LINE_END[1]} },
  { kind: 'centerAngleArc', cx: ${CX}, cy: ${CY}, radius: 1, startAngle: Math.asin(0.1), endAngle: Math.PI, ccw: true },
] }`

const twoArcLoop = (eps: number) => `{ segments: [
  { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 1, startAngle: 0, endAngle: Math.PI / 2, ccw: true },
  { kind: 'centerAngleArc', cx: ${eps}, cy: 0, radius: 1, startAngle: Math.PI / 2, endAngle: Math.PI, ccw: true },
  { kind: 'line', x1: ${-1 + eps}, y1: 0, x2: 1, y2: 0 },
] }`

describe('WP-0 profile wire join guards', () => {
  it('rejects the 041 A[1] 7.729e-7 mm join gap with E_PROFILE_OPEN diagnostics', async () => {
    const r = await executeScript(`let f = cad.profile({ contours: [${GAP_LOOP}] })`, {})
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
    expect(r.failedAt?.message).toContain('contour 1 is open')
    expect(r.failedAt?.message).toContain('segment 1')
    expect(r.failedAt?.message).toContain('gap=')
    expect(r.failedAt?.message).toContain('close: true')
    expect(r.failedAt?.message).toMatch(/7\.(72|73)/)
  }, 60_000)

  it('snapTolerance moves the line endpoint to the exact arc endpoint and builds a valid solid', async () => {
    const r = await executeScript(
      `let f = cad.profile({ contours: [${GAP_LOOP}], snapTolerance: 1e-6 })
       let p = cad.extrude(f, 1)`,
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnosticEntries?.some((e) => e.code === 'I_PROFILE_JOIN_SNAPPED')).toBe(true)
    expect(r.measurements?.find((m) => m.name === 'p')?.values.volume ?? 0).toBeGreaterThan(0)
  }, 60_000)

  it('does not snap when snapTolerance is omitted or too small', async () => {
    for (const opts of ['', ', snapTolerance: 1e-7']) {
      const r = await executeScript(`let f = cad.profile({ contours: [${GAP_LOOP}]${opts} })`, {})
      expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
    }
  }, 60_000)

  it('snaps two parameter arcs with a radial gap within snapTolerance (arc-arc fallback)', async () => {
    const r = await executeScript(`let f = cad.profile({ contours: [${twoArcLoop(5e-7)}], snapTolerance: 1e-6 })
      let p = cad.extrude(f, 1)`, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnosticEntries?.some((e) => e.code === 'I_PROFILE_JOIN_SNAPPED')).toBe(true)
    expect(r.measurements?.find((m) => m.name === 'p')?.values.volume ?? 0).toBeGreaterThan(0)
  }, 60_000)

  it('still reports E_PROFILE_OPEN with arc repair template when arcs miss beyond snapTolerance', async () => {
    const r = await executeScript(`let f = cad.profile({ contours: [${twoArcLoop(5e-7)}] })`, {})
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
    expect(r.failedAt?.message).toMatch(/threePointArc|centerStartEndArc/)
    expect(r.failedAt?.details?.repair).toBeDefined()
  }, 60_000)

  it('centerStartEndArc fit:endpoints accepts 041 A[1] endpoints and emits an adjustment notice', async () => {
    const code = `let f = cad.profile({ contours: [{ segments: [
      { kind: 'centerStartEndArc', cx: ${CX}, cy: ${CY}, x1: ${LINE_END[0]}, y1: ${LINE_END[1]}, x2: ${ARC_END[0]}, y2: ${ARC_END[1]}, direction: 'ccw', fit: 'endpoints' },
      { kind: 'line', x1: ${ARC_END[0]}, y1: ${ARC_END[1]}, x2: ${LINE_END[0]}, y2: ${LINE_END[1]} },
    ] }] })`
    const r = await executeScript(code, {})
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnosticEntries?.some((e) => e.code === 'I_PROFILE_ARC_ENDPOINT_ADJUSTED')).toBe(true)
  }, 60_000)

  it('centerStartEndArc strict still rejects mismatched radii and fit:endpoints rejects large distortion', async () => {
    const strict = await executeScript(`let f = cad.profile({ contours: [{ segments: [
      { kind: 'centerStartEndArc', cx: ${CX}, cy: ${CY}, x1: ${LINE_END[0]}, y1: ${LINE_END[1]}, x2: ${ARC_END[0]}, y2: ${ARC_END[1]}, direction: 'ccw' },
      { kind: 'line', x1: ${ARC_END[0]}, y1: ${ARC_END[1]}, x2: ${LINE_END[0]}, y2: ${LINE_END[1]} },
    ] }] })`, {})
    expect(strict.failedAt?.code).toBe('E_PROFILE_ARC_INCONSISTENT')

    const far = await executeScript(`let f = cad.profile({ contours: [{ segments: [
      { kind: 'centerStartEndArc', cx: 30, cy: 240, x1: 25, y1: 240, x2: 23, y2: 240, direction: 'ccw', fit: 'endpoints' },
      { kind: 'line', x1: 23, y1: 240, x2: 25, y2: 240 },
    ] }] })`, {})
    expect(far.failedAt?.code).toBe('E_PROFILE_ARC_INCONSISTENT')
  }, 60_000)

  it('rejects out-of-range snapTolerance', async () => {
    const r = await executeScript(`let f = cad.profile({ contours: [${GAP_LOOP}], snapTolerance: 1e-3 })`, {})
    expect(r.failedAt?.code).toBe('E_VALUE')
  }, 60_000)
})