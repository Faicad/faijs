/**
 * @vitest-environment node
 *
 * drill axis regression: drill must cut a cylinder of radius r along any axis
 * (not only +Z). See docs/plans/2026-12-19-core-bugfix-trace-recording-plan.md D2.
 *
 * GOTCHA (2026-12-19):
 *  1. `composeAffine(a, b)` is `B·A` (a first, then b — column vectors). The old
 *     A·B implementation made `drill` on non-+Z axes translate the cylinder tool
 *     before rotating it, cutting only a small wrong sliver.
 *  2. `rotationZTo([0,0,-1])` divided by crossLen = 0 → NaN matrix; `drill`
 *     with a downward axis silently became a no-op (volume unchanged).
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'
import { executeScript } from '../src/node-host/execute-script'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

const BOX_VOL = 8000

async function drilledVolume(code: string): Promise<number> {
  const r = await executeScript(code, { measure: { spec: ['volume'] } })
  expect(r.failedAt?.message).toBeUndefined()
  const m = r.measurements?.find((x) => x.name === 'd')
  return m?.values?.volume ?? NaN
}

describe('drill axis (D2 regression)', () => {
  it('through-all keeps the full cylinder cut for every axis (including -Z)', async () => {
    const axes: [number, number, number][] = [
      [0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1],
    ]
    for (const ax of axes) {
      const len = Math.hypot(ax[0], ax[1], ax[2])
      const dir = [ax[0] / len, ax[1] / len, ax[2] / len]
      // Axis-aligned length inside the 20-cube centered at origin:
      // 2 * min over non-zero components of 10 / |dir_i|.
      const tHalf = Math.min(
        ...dir.filter((c) => Math.abs(c) > 1e-9).map((c) => 10 / Math.abs(c)),
      )
      const expected = BOX_VOL - Math.PI * 9 * (2 * tHalf)
      const code = [
        'const b = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
        `const d = cad.drill(b, { at: [0, 0, 0], radius: 3, axis: [${dir.join(',')}] })`,
      ].join('\n')
      const vol = await drilledVolume(code)
      expect(vol, `axis ${JSON.stringify(ax)} volume`).toBeCloseTo(expected, 1)
      expect(Math.abs(vol - expected), `axis ${JSON.stringify(ax)}`).toBeLessThan(0.5)
    }
  }, 120000)

  it('depth blind holes cut exactly along the given axis from a face point', async () => {
    const cases: { axis: string; at: string; expected: number }[] = [
      { axis: '[1,0,0]', at: '[-10,0,0]', expected: BOX_VOL - Math.PI * 9 * 10 },
      { axis: '[0,0,-1]', at: '[0,0,10]', expected: BOX_VOL - Math.PI * 9 * 10 },
      { axis: '[0,-1,0]', at: '[0,10,0]', expected: BOX_VOL - Math.PI * 9 * 10 },
      // oblique axis: blind hole fully inside the cube — full cylinder volume is cut
      { axis: '[0.6,0.8,0]', at: '[0,0,0]', expected: BOX_VOL - Math.PI * 9 * 10 },
    ]
    for (const c of cases) {
      const code = [
        'const b = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
        `const d = cad.drill(b, { at: ${c.at}, radius: 3, axis: ${c.axis}, depth: 10 })`,
      ].join('\n')
      const vol = await drilledVolume(code)
      expect(Math.abs(vol - c.expected), `${c.axis} @ ${c.at}`).toBeLessThan(0.5)
    }
  }, 120000)
})