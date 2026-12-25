/**
 * @vitest-environment node
 *
 * F15 recipe lock: holed loft via outer loft − inner loft, and cutThruAll via
 * `cad.extrude(profile, { both: true, upTo: 'last' })` + `cad.cut`.
 *
 * `cad.loft` on a Face section intentionally lofts its outer wire only; a
 * through-hole is composed with a second loft and boolean cut. This file pins
 * that the existing script-level API expresses both CQ recipes with exact
 * volumes, so no dedicated `cutThruAll` / `loftWithHoles` op is needed.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getBackends } from '../../src/runtime-state'
import { asPartName } from '../../src/identity'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
}, 120_000)

const exec = (code: string): Promise<ExecutionResult> =>
  new CadRuntime({ events: { emit: () => {} } } as HostPorts, { cad: createApiNamespaceWithEditorOps() }).execute(code)
const kernel = (): BrepEngineApi => getBackends().kernel.brep! as BrepEngineApi
const volumeOf = (s: Shape): number => Math.abs(kernel().getVolume(brepOf(s) as BrepHandle))

async function runShape(code: string, name: string): Promise<Shape> {
  const r = await exec(code)
  if (r.failedAt) throw new Error(`failed at ${r.failedAt.callee}: ${r.failedAt.message}`)
  const s = r.outputs.get(asPartName(name))
  if (!s) throw new Error(`missing output ${name}`)
  return s as Shape
}

describe('F15 loft-with-hole and cutThruAll composition recipes', () => {
  it('holed loft = loft(outer sections) − loft(inner sections) yields exact annular volume', async () => {
    const part = await runShape(
      `let fo0 = cad.beginSketch({ origin: [0, 0, 0], normal: [0, 0, 1] }).rect(10, 10).build()\n` +
      `let fo1 = cad.beginSketch({ origin: [0, 0, 10], normal: [0, 0, 1] }).rect(10, 10).build()\n` +
      `let outer = cad.loft([fo0, fo1])\n` +
      `let ci0 = cad.beginSketch({ origin: [0, 0, 0], normal: [0, 0, 1] }).circle(2).build()\n` +
      `let ci1 = cad.beginSketch({ origin: [0, 0, 10], normal: [0, 0, 1] }).circle(2).build()\n` +
      `let inner = cad.loft([ci0, ci1])\n` +
      `let part = cad.cut(outer, inner)\n`,
      'part',
    )
    expect(volumeOf(part)).toBeCloseTo((100 - Math.PI * 4) * 10, 4)
  }, 60_000)

  it('cutThruAll = both-sided upTo-last extrude + cut removes a through pocket', async () => {
    const part = await runShape(
      `let base = cad.box(20, 20, 10)\n` +
      `let sk = cad.profile({ contours: [{ segments: [\n` +
      `  {"kind":"line","x1":8,"y1":8,"x2":12,"y2":8},{"kind":"line","x1":12,"y1":8,"x2":12,"y2":12},\n` +
      `  {"kind":"line","x1":12,"y1":12,"x2":8,"y2":12},{"kind":"line","x1":8,"y1":12,"x2":8,"y2":8}], "closed": true }] })\n` +
      `let tool = cad.extrude(sk, { upTo: 'last', both: true, baseFeature: base })\n` +
      `let part = cad.cut(base, tool)\n`,
      'part',
    )
    expect(volumeOf(part)).toBeCloseTo(20 * 20 * 10 - 4 * 4 * 10, 4)
  }, 60_000)
})