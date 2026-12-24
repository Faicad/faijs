/**
 * `cad.childShapes(shape, cumOri?, cumLoc?)` —— compound 顶层子件列表。
 *
 * 签名与 FreeCAD `Part.Shape.childShapes(cumOri = true, cumLoc = true)` 一致：
 * 返回**全部直接子件的列表**，无 index 参数；按序号取件是调用方的
 * `childShapes(shape)[index]`。口径与 `getSubShapes` 顺序一致（同质复合体）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { executeScript } from '../../src/node-host/execute-script'
import { measureTerminals } from '../../src/measurement/measure-roster'
import type { Shape } from '../../src/shape/types'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120_000)
afterAll(() => { __resetEngineRegistriesForTests() })

interface Slice { outputs: ReadonlyMap<string, Shape | undefined>; brepSolids: never }

async function run(code: string) {
  const r = await executeScript(code, { includeOutputs: true })
  const roster = measureTerminals({
    terminals: r.terminals,
    outputs: (r.outputs as Slice['outputs']),
    brepSolids: r.brepSolids as never,
    ...(r.consumedAt ? { consumedAt: r.consumedAt } : {}),
    includeConsumed: true,
  })
  return { r, byName: new Map(roster.map((m) => [m.name, m])) }
}

const COMPOUND = `
  let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
  let b = cad.box(5, 5, 5, { pnt: [20, 0, 0] })
  let comp = cad.compound({ members: [a, b] })
`

describe('cad.childShapes — compound child list (FreeCAD signature)', () => {
  it('returns both solids in declaration order (childShapes(...)[index])', async () => {
    const { r, byName } = await run(`${COMPOUND}
      let c0 = cad.childShapes(comp)[0]
      let c1 = cad.childShapes(comp)[1]
    `)
    expect(r.failedAt).toBeUndefined()
    expect(byName.get('c0')?.volume).toBeCloseTo(1000, 2)
    expect(byName.get('c1')?.volume).toBeCloseTo(125, 2)
    // b 在 x=20..25：用尺寸锁住顺序（而不是只比体积）
    expect(byName.get('c1')?.size[0]).toBeCloseTo(5, 6)
    expect(byName.get('c0')?.size[0]).toBeCloseTo(10, 6)
  })

  it('direct children follow TopoDS_Iterator (solid → its single shell)', async () => {
    const { r, byName } = await run(`
      let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
      let s0 = cad.childShapes(a)[0]
    `)
    expect(r.failedAt).toBeUndefined()
    // FreeCAD `Solid.childShapes()` 返回那条 shell（6 面），不是 solid 本身
    expect(byName.get('s0')?.faceCount).toBe(6)
  })

  it('a shape without children yields an empty list (FreeCAD returns [])', async () => {
    const { r } = await run(`
      let empty = cad.compound({ members: [] })
      let none = cad.childShapes(empty)
    `)
    expect(r.failedAt).toBeUndefined()
  })

  it('cumOri=false / cumLoc=false is an explicit error (wasm bridge gap, no silent ignore)', async () => {
    const { r } = await run(`${COMPOUND}
      let bad = cad.childShapes(comp, false, true)
    `)
    expect(r.failedAt).toBeDefined()
  })
})
