/**
 * faijs-gears through the compat boundary — the guard for "the browser side
 * can consume a real published gear library".
 *
 * `@faicad/faijs-gears` is **fully async** — every factory does
 * `await getGearKernel()` and returns `Promise<Result<BrepHandle, string>>`.
 * That shape is what the compat bridge must be able to adopt, so this file is
 * the acceptance gate for both halves of the switch:
 *
 *   ① the async product is adopted into a faijs Shape on the BREP chain
 *      (not a promise leaking out of the statement);
 *   ② the downstream cad op keeps the BREP chain (no degrade to mesh);
 *   ③ STEP export carries ADVANCED_FACE (exact geometry, not faceting).
 *   (④「mesh 模式 → E_MESH_UNSUPPORTED」已随 2026-12-15 分面删除：cad 只有 BREP 一条链。)
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { asPartName } from '@faicad/faijs/identity'
import { hasBrep, isShape } from '@faicad/faijs/shape'
import { inspectMassProps } from '@faicad/faijs/api'
import { registerOcctBrepEngine } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import type { CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { Shape } from '@faicad/faijs/shape/types'
import * as gears from '@faicad/faijs-gears'
import { yieldWorkerRpc } from '../_support/worker-yield.js'
import { createEditorRuntime } from '../_support/editor-runtime'

/** The script the demo `gear-demo` example runs (kept in sync by assertion). */
export const SCRIPT = [
  "import * as gears from '@faicad/faijs-gears'",
  'let g1 = gears.spurGear({ module: 2, teeth_number: 24, width: 8 })',
  'let g2 = gears.spurGear({ module: 2, teeth_number: 12, width: 8 })',
  'let m1 = cad.translate(g2, { offset: [36, 0, 0] })',
  'let u1 = cad.union(g1, m1)',
].join('\n')

let runtime: CadRuntime
let result: Awaited<ReturnType<CadRuntime['execute']>>

beforeAll(async () => {
  await registerOcctBrepEngine()
  runtime = createEditorRuntime(createNodePorts())
  runtime.registerLib('gears', gears as never, {
    autoLift: true,
    packageName: '@faicad/faijs-gears',
  })
  result = await runtime.execute(SCRIPT)
}, 240000)

function shapeOf(part: string): Shape {
  const v = result.outputs.get(asPartName(part))
  if (!v) throw new Error(`no output shape '${part}'`)
  return v as Shape
}

describe('@faicad/faijs-gears through the compat boundary', () => {
  it('① async factory product is adopted into a BREP Shape (not a promise)', async () => {
    expect(result.failedAt).toBeUndefined()
    const g1 = shapeOf('g1')
    expect(isShape(g1)).toBe(true)
    expect(hasBrep(g1)).toBe(true)
    expect(g1.positions.length).toBeGreaterThan(0)
    await yieldWorkerRpc()
  })

  it('② the downstream cad.union keeps the BREP chain', async () => {
    const u1 = shapeOf('u1')
    expect(hasBrep(u1)).toBe(true)
    await yieldWorkerRpc()
  })

  it('③ STEP export carries ADVANCED_FACE (exact geometry)', async () => {
    const entry = result.brepSolids?.get(asPartName('u1'))
    expect(entry).toBeDefined()
    const step = entry!.kernel.exportStep(entry!.solid)
    expect(step).toContain('ADVANCED_FACE')
    expect(step).not.toContain('POLY_FACE')
    await yieldWorkerRpc()
  })

})

describe('@faicad/faijs-gears same-name write-back', () => {
  it('allows a bare library part to be rebound by same-name derived transform calls', async () => {
    const rt = createEditorRuntime(createNodePorts())
    rt.registerLib('gears', gears as never, {
      autoLift: true,
      packageName: '@faicad/faijs-gears',
    })
    const r = await rt.execute([
      "import * as gears from '@faicad/faijs-gears'",
      'let part = gears.spurGear({ module: 2, teeth_number: 12, width: 8 })',
      'const initial = part',
      'part = cad.rotate(part, DEGREE(30), { axis: [0, 0, 1] })',
      'part = cad.translate(part, { offset: [5, 0, 0] })',
    ].join('\n'))
    expect(r.failedAt).toBeUndefined()
    expect(r.outputs.get(asPartName('part'))).toBeDefined()
    expect(r.outputs.get(asPartName('initial'))).not.toBe(r.outputs.get(asPartName('part')))
    await yieldWorkerRpc()
  }, 240000)
})

describe('@faicad/faijs-gears bare-call write-back equivalence', () => {
  it('treats bare cad.rotate(part, ...) like part = cad.rotate(part, ...) for a library part', async () => {
    const rt = createEditorRuntime(createNodePorts())
    rt.registerLib('gears', gears as never, {
      autoLift: true,
      packageName: '@faicad/faijs-gears',
    })
    const r = await rt.execute([
      "import * as gears from '@faicad/faijs-gears'",
      'let bare = gears.spurGear({ module: 2, teeth_number: 12, width: 8 })',
      'let assigned = gears.spurGear({ module: 2, teeth_number: 12, width: 8 })',
      'const bareInitial = bare',
      'const assignedInitial = assigned',
      'cad.rotate(bare, DEGREE(30), { axis: [0, 0, 1] })',
      'assigned = cad.rotate(assigned, DEGREE(30), { axis: [0, 0, 1] })',
    ].join('\n'))
    expect(r.failedAt).toBeUndefined()
    const barePart = r.outputs.get(asPartName('bare')) as Shape
    const assignedPart = r.outputs.get(asPartName('assigned')) as Shape
    expect(barePart).toBeDefined()
    expect(assignedPart).toBeDefined()
    expect(barePart).not.toBe(r.outputs.get(asPartName('bareInitial')))
    expect(assignedPart).not.toBe(r.outputs.get(asPartName('assignedInitial')))
    const mb = inspectMassProps(barePart)
    const ma = inspectMassProps(assignedPart)
    expect(mb.volume).toBeCloseTo(ma.volume, 6)
    expect(mb.area).toBeCloseTo(ma.area, 6)
    expect(mb.centerOfMass.x).toBeCloseTo(ma.centerOfMass.x, 6)
    expect(mb.centerOfMass.y).toBeCloseTo(ma.centerOfMass.y, 6)
    expect(mb.centerOfMass.z).toBeCloseTo(ma.centerOfMass.z, 6)
    await yieldWorkerRpc()
  }, 240000)
})
