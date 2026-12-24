/**
 * 缺陷复现：`cad.compound` 成员共享 TShape 时，内核子形枚举去重、体积不去重。
 *
 * 背景（faijs-freecad 029.FCStd / ramps-1.4 parity）：
 * FreeCAD 侧 `App::DocumentObjectGroup` 的真值是「逐成员求和」——同一几何在组里出现
 * 两次就算两次。faijs 侧把组成员塞进一个 `cad.compound`，而布尔运算（union/cut）会
 * **复用输入的 TShape**，于是「零件 + 它的融合体」同组时，两个成员在 OCCT 里是同一批
 * TShape。occt-wasm 的 `getSubShapes` / `subShapeCount` 按 TShape 去重，`getVolume`
 * 却按出现次数求和 —— 同一形状两套口径：
 *
 *   dup = cad.compound({ members: [a, a] })
 *     cad.validateSolid(dup).volume_mm3 = 2000        （出现次数：a + a）
 *     cad.validateSolid(dup).face_count   = 6          （去重：只有 a 的 6 个面）
 *     执行名册 volume                     = 1000       （逐唯一 solid 求和）
 *
 * 后果：候选 STEP / 名册静默少算几何（029 少 1950.22 mm³ ≈ Fusion001 完整体积），
 * parity 判 MISMATCH；且同一个形状的两种公开读出口互相矛盾。
 *
 * 本文件第一条断言是**自洽性不变量**（无论最终选「出现次数」还是「唯一」口径，
 * 同一形状的两种读法必须一致）；第二条是当前行为的记痕（tripwire，修复后需更新）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { executeScript } from '../../src/node-host/execute-script'
import { measureTerminals } from '../../src/measurement/measure-roster'
import { validateSolid } from '../../src/api/validate-solid'
import { shapeInfo, faceDetails } from '../../src/api/measure-query/index'
import { asPartName } from '../../src/identity'
import type { Shape } from '../../src/shape/types'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import { getRuntimeState } from '../../src/runtime-state'
import type { BrepHandle } from '../../src/brep/engine/types'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120_000)
afterAll(() => { __resetEngineRegistriesForTests() })

const CODE = `
  let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
  let b = cad.box(5, 5, 5, { pnt: [20, 0, 0] })
  let dup = cad.compound({ members: [a, a] })
  let u = cad.union(a, b)
  let withU = cad.compound({ members: [a, b, u] })
`

interface Slice { outputs: ReadonlyMap<string, Shape | undefined>; brepSolids: never }

async function run(code: string) {
  const r = await executeScript(code, { includeOutputs: true })
  expect(r.failedAt).toBeUndefined()
  const slice: Slice = { outputs: r.outputs as Slice['outputs'], brepSolids: r.brepSolids as never }
  const roster = measureTerminals({
    terminals: r.terminals,
    outputs: slice.outputs,
    brepSolids: slice.brepSolids,
    ...(r.consumedAt ? { consumedAt: r.consumedAt } : {}),
    includeConsumed: true,
  })
  const byName = new Map(roster.map((m) => [m.name, m]))
  const shapeOf = (n: string) => r.outputs!.get(asPartName(n)) as Shape
  return { r, byName, shapeOf }
}

// 口径已统一为「逐成员出现次数」：两条自洽性不变量现在正式通过。
describe('compound：共享 TShape 的口径自洽性', () => {
  it('同一 compound 的体积：validateSolid 与测量名册必须一致', async () => {
    const { byName, shapeOf } = await run(CODE)
    for (const name of ['dup', 'withU']) {
      const viaValidate = validateSolid(shapeOf(name)).volume_mm3
      const viaRoster = byName.get(name)?.volume ?? Number.NaN
      // 现状：dup = 2000 vs 1000、withU = 2250 vs 1125 —— 不一致即缺陷
      expect(viaRoster).toBeCloseTo(viaValidate, 6)
    }
  }, 120_000)

  it('拓扑计数与体积同口径（出现次数 or 唯一，二者必须同侧）', async () => {
    const { byName, shapeOf } = await run(CODE)
    // dup 的成员是同一个 box 两份：若按出现次数，face_count=12 且 volume=2000；
    // 若按唯一 TShape，face_count=6 且 volume=1000。现状是 face=6 / volume=2000 的混搭。
    const rep = validateSolid(shapeOf('dup'))
    const rosterVol = byName.get('dup')?.volume ?? Number.NaN
    const volumeSaysCopies = Math.abs(rep.volume_mm3 - 2 * 1000) < 1e-6
    const facesSayCopies = rep.face_count === 12
    expect(volumeSaysCopies === facesSayCopies).toBe(true)
    expect(volumeSaysCopies ? rosterVol : 2 * rosterVol).toBeCloseTo(rep.volume_mm3, 6)
  }, 120_000)
})

describe('compound：逐成员出现次数口径（修复后的正式断言）', () => {
  it('cad.compound({members:[a,a]}) —— face_count=12 / solid_count=2 / 体积=2000，名册与 shapeInfo 一致', async () => {
    const { byName, shapeOf } = await run(CODE)
    const shape = shapeOf('dup')
    const rep = validateSolid(shape)
    const roster = byName.get('dup')
    expect(rep.face_count).toBe(12)
    expect(rep.solid_count).toBe(2)
    expect(rep.volume_mm3).toBeCloseTo(2000, 6)
    expect(roster?.volume).toBeCloseTo(2000, 6)
    expect(roster?.faceCount).toBe(12)
    const info = shapeInfo(shape)
    expect(info.faces).toBe(12)
    expect(info.solids).toBe(2)
    // Default dedupe:false materializes literal repeated handles into independent TShapes,
    // so even the OCCT unique-TShape view sees 12 faces; dedupe:true restores 6.
    expect(faceDetails(shape)).toHaveLength(12)
  }, 120_000)

  it('cad.compound({members:[a,b,union(a,b)]}) —— 2250 / 24 / 3，名册与 shapeInfo 一致', async () => {
    const { byName, shapeOf } = await run(CODE)
    const shape = shapeOf('withU')
    const rep = validateSolid(shape)
    const roster = byName.get('withU')
    expect(rep.volume_mm3).toBeCloseTo(2250, 6)
    expect(rep.face_count).toBe(24)
    expect(rep.solid_count).toBe(3)
    expect(roster?.volume).toBeCloseTo(2250, 6)
    expect(roster?.faceCount).toBe(24)
    const info = shapeInfo(shape)
    expect(info.faces).toBe(24)
    expect(info.solids).toBe(3)
  }, 120_000)

  it('dedupe:true keeps unique-TShape semantics across all outputs', async () => {
    const { byName, shapeOf } = await run(`
      let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
      let dup = cad.compound({ members: [a, a], dedupe: true })
    `)
    const shape = shapeOf('dup')
    const rep = validateSolid(shape)
    expect(rep.volume_mm3).toBeCloseTo(1000, 6)
    expect(rep.face_count).toBe(6)
    expect(rep.solid_count).toBe(1)
    expect(byName.get('dup')?.volume).toBeCloseTo(1000, 6)
    expect(byName.get('dup')?.faceCount).toBe(6)
    expect(shapeInfo(shape).faces).toBe(6)
  }, 120_000)

  it('对照：成员互不共享 TShape 时两套口径一致（不受影响）', async () => {
    const { byName, shapeOf } = await run(`
      let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
      let b = cad.box(5, 5, 5, { pnt: [20, 0, 0] })
      let c = cad.compound({ members: [a, b] })
    `)
    const rep = validateSolid(shapeOf('c'))
    expect(rep.volume_mm3).toBeCloseTo(1125, 6)
    expect(byName.get('c')?.volume).toBeCloseTo(1125, 6)
    expect(rep.face_count).toBe(12)
    expect(rep.solid_count).toBe(2)
  }, 120_000)

  it('materialize trigger: only literal repeated top-level handles copy; shared sub-shape [a,b,union] does not', async () => {
    const { shapeOf } = await run(`
      let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
      let b = cad.box(5, 5, 5, { pnt: [20, 0, 0] })
      let u = cad.union(a, b)
      let dup = cad.compound({ members: [a, a] })
      let withU = cad.compound({ members: [a, b, u] })
    `)
    // Materialized duplicate keeps occurrence lineage back to source member.
    const dupSlot = getRuntimeState().slots.get(shapeOf('dup') as object)?.compoundMetrics
    expect(dupSlot?.materialized).toBe(true)
    expect(dupSlot?.occurrenceSource).toEqual([{ memberIndex: 1, sourceMemberIndex: 0, sourceName: 'a' }])
    // Shared underlying sub-shapes are not reproduced: no copy overhead for 029-style assemblies.
    const withUSlot = getRuntimeState().slots.get(shapeOf('withU') as object)?.compoundMetrics
    expect(withUSlot?.materialized).toBeUndefined()
    expect(withUSlot?.occurrenceSource).toBeUndefined()
  }, 120_000)

  it('export STEP then re-import preserves occurrence statistics for [a,a]', async () => {
    const { shapeOf } = await run(`
      let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
      let dup = cad.compound({ members: [a, a] })
    `)
    const kernel = getBrepApi()
    const handle = brepOf(shapeOf('dup')) as BrepHandle
    const raw = kernel.exportStep(handle)
    const text = typeof raw === 'string' ? raw : new TextDecoder().decode(new Uint8Array(raw as ArrayBuffer))
    const reimported = kernel.importStep(text) as BrepHandle
    try {
      expect(kernel.getVolume(reimported)).toBeCloseTo(2000, 4)
      const faces = kernel.getSubShapes(reimported, 'face')
      expect(faces.length).toBe(12)
      for (const f of faces) { try { kernel.release(f) } catch { /* ignore */ } }
      const solids = kernel.getSubShapes(reimported, 'solid')
      expect(solids.length).toBe(2)
      for (const s of solids) { try { kernel.release(s) } catch { /* ignore */ } }
    } finally {
      try { kernel.release(reimported) } catch { /* ignore */ }
    }
  }, 120_000)
})
