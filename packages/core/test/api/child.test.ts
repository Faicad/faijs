/**
 * `cad.child(shape, index)` —— compound 顶层子件按序号选取（0 起）。
 *
 * 动机：FCStd `CompoundTools.CompoundFilter.items` 用 FreeCAD `Shape.childShapes()`
 * 的序号选件（实测 0 起）。转换器要静态复现 `FeatureSlice → CompoundFilter`，
 * 需要这条 op。口径与 `getSubShapes` 顺序一致（同质复合体）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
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

describe('cad.child — compound child selection (0-based)', () => {
  it('index 0 / 1 pick the two solids in declaration order', async () => {
    const { r, byName } = await run(`${COMPOUND}
      let c0 = cad.child(comp, 0)
      let c1 = cad.child(comp, 1)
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
      let c0 = cad.child(a, 0)
    `)
    expect(r.failedAt).toBeUndefined()
    // FreeCAD `Solid.childShapes()` 返回那条 shell（6 面），不是 solid 本身
    expect(byName.get('c0')?.faceCount).toBe(6)
    const bad = await run(`
      let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
      let c1 = cad.child(a, 1)
    `)
    expect(bad.r.failedAt).toBeDefined()
  })
  it('out-of-range index fails at the statement (no silent last-child fallback)', async () => {
    const { r } = await run(`${COMPOUND}
      let bad = cad.child(comp, 2)
    `)
    expect(r.failedAt).toBeDefined()
  })

  it('negative / non-integer index is rejected', async () => {
    for (const idx of ['-1', '1.5']) {
      const { r } = await run(`${COMPOUND}
        let bad = cad.child(comp, ${idx})
      `)
      expect(r.failedAt).toBeDefined()
    }
  })
})
