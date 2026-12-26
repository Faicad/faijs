/**
 * PBR 外观 e2e（设计文档 2026-10-05 v2 §3.2 / §4.2 / §6.1）
 *
 * 锁定：
 * - A1：成员调用语句形态 `box1.setColor('#e53935')`（复用 `asm1.solve()` 的
 *   receiver 路径）端到端生效，module 与 direct 双执行器产出同一外观。
 * - A2：链式 `setColor([...]).setMaterial({...})` 合并；#rrggbbaa / 数组第 4
 *   分量的 alpha 归一为 opacity（权威字段）。
 * - A3：几何 op 产物默认继承第一个携带外观的几何输入（translate 单产物）。
 * - A4：产物自带外观优先于继承（先 setColor 后对产物 setColor 不被覆盖）。
 * - A5：return 旧三字段（color/metalness/roughness）死特性不再注入外观。
 * - A6：getAppearance() 作为语句执行不抛错。
 * - A7：多输入 op（union）取第一个携带外观的输入（inputs.find 语义）。
 *
 * 限制：多输出（outputs: [...]）record 分支的继承目前只存在于 brep-only op
 * （splitByPlane/split），需 OCCT wasm——2026-12-15 分面后 cad 只有 BREP 链（原「mesh 模式」分支已废除）；
 * wrapByKeys 路径与单产物共用 inheritInputAppearance（define-op.ts），
 * 单产物行为已由 A3/A4 锁定。
 */

import { describe, it, expect, afterEach } from 'vitest'
import { createNodePorts } from '@faicad/faijs/node'
import { CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import { createApiNamespaceWithEditorOps } from '../_support/editor-runtime'
import { asPartName } from '@faicad/faijs/identity'
import type { ExecutionResult } from '@faicad/faijs/cad-runtime/runtime'
import type { Shape, PbrAppearance } from '@faicad/faijs/api'

/** 成员调用语句形态：setColor 后 return 该 shape。 */
const SET_COLOR = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setColor('#e53935')
return { shape: box1 }
`

/** 链式：数组颜色（带 alpha）+ setMaterial。
 * 注：脚本面（.faijs）一次一条 setX 语句（解析器只识别单层 receiver 调用，
 * 链式 `a.setX(...).setY(...)` 是 CallExpression receiver，见 v2 §3.3.1 注记）；
 * TS 库面方法返回 this 仍可链式（core 单测 appearance.test.ts 覆盖）。 */
const CHAINED = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setColor([1, 0, 0, 0.5])
box1.setMaterial({ metalness: 0.8, roughness: 0.2 })
return { shape: box1 }
`

/** 继承：box1 设色后经 translate 派生 box2。 */
const INHERIT = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setColor('#e53935')
let box2 = cad.translate(box1, { offset: [10, 0, 0] })
return { shape: box2 }
`

/** 产物自带外观优先：box2 先继承 box1 再自行 setColor。 */
const PRODUCT_OVERRIDES = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setColor('#e53935')
let box2 = cad.translate(box1, { offset: [10, 0, 0] })
box2.setColor('#2196f3')
return { shape: box2 }
`

/** 死特性回归：return 三字段不再注入外观（shape 未 setColor → 无外观）。 */
const LEGACY_RETURN = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
return { shape: box1, color: '#ff0000', metalness: 1, roughness: 0 }
`

/** getAppearance() 语句形态（不 return 该值，只验证执行不抛错）。 */
const GET_APPEARANCE = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setColor('#00ff00')
let a1 = box1.getAppearance()
return { shape: box1 }
`

/** 多输入：union 取第一个携带外观的几何输入（box1 在前）。 */
const UNION_FIRST = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setColor('#e53935')
let box2 = cad.box(5, 5, 5, { pnt: [0, 0, 0] })
box2.setColor('#2196f3')
let u = cad.union(box1, box2)
return { shape: u }
`

/** 面级：box1.setFaceColor([3], ...) 成员调用 → materialGroups（面 3 = −Y，tri 6..7）。 */
const FACE_COLOR = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setFaceColor([3], '#e53935')
return { shape: box1 }
`

/** 面级材质：多个面一次设置 + 面级与整体外观互不影响。 */
const FACE_MATERIAL = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setFaceColor([0], '#ff0000')
box1.setFaceMaterial([1, 2], { metalness: 0.8, roughness: 0.2 })
return { shape: box1 }
`

/** 面级越界：face index 6 超出 box 的 0..5 → E_FACE_INDEX，执行失败。 */
const FACE_OUT_OF_RANGE = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
box1.setFaceColor([6], '#ff0000')
return { shape: box1 }
`

/** 面级不可用：union 布尔产物无面结构 → E_FACE_UNAVAILABLE，执行失败。 */
const FACE_UNAVAILABLE = `let box1 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
let box2 = cad.box(5, 5, 5, { pnt: [0, 0, 0] })
let u = cad.union(box1, box2)
u.setFaceColor([0], '#ff0000')
return { shape: u }
`

/** compound 根外观：经 cad.group 构造 compound 后根上 setAppearance 传播到所有成员。 */
const GROUP_SET_APPEARANCE = `let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
let b = cad.box(5, 5, 5, { pnt: [20, 0, 0] })
let g = cad.group({ members: [a, b] })
g.setAppearance({ color: [0.9058823529411765, 0.2980392156862745, 0.23529411764705882], opacity: 0.5, roughness: 0.4, metalness: 0.8 })
return { shape: g, a, b }
`

const cadNs = createApiNamespaceWithEditorOps()

function moduleRuntime(): CadRuntime {
  return new CadRuntime(createNodePorts(), { cad: cadNs })
}

function directRuntime(): CadRuntime {
  return new CadRuntime(createNodePorts(), { cad: cadNs })
}

const runtimes: CadRuntime[] = []

function track(rt: CadRuntime): CadRuntime {
  runtimes.push(rt)
  return rt
}

afterEach(() => {
  for (const rt of runtimes.splice(0)) rt.dispose()
})

function outputOf(result: ExecutionResult, name: string): Shape {
  expect(result.failedAt).toBeUndefined()
  const s = result.outputs.get(asPartName(name))
  expect(s, `output "${name}" missing`).toBeDefined()
  return s as Shape
}

function expectAppearance(s: Shape): PbrAppearance {
  expect(s.appearance, 'shape.appearance missing').toBeDefined()
  return s.appearance!
}

describe('A: PBR 外观（.faijs 端到端）', () => {
  it('A1：box1.setColor(...) 成员调用语句形态（module 与 direct 一致）', async () => {
    const m = track(moduleRuntime())
    const d = track(directRuntime())
    const mr = await m.execute(SET_COLOR)
    const dr = await d.execute(SET_COLOR)
    const expected = { color: [0xe5 / 255, 0x39 / 255, 0x35 / 255] }
    expect(expectAppearance(outputOf(mr, 'box1'))).toEqual(expected)
    expect(expectAppearance(outputOf(dr, 'box1'))).toEqual(expected)
  })

  it('A2：setColor(数组带 alpha) + setMaterial 分条语句；alpha 归一为 opacity', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(CHAINED)
    expect(expectAppearance(outputOf(r, 'box1'))).toEqual({
      color: [1, 0, 0],
      opacity: 0.5,
      metalness: 0.8,
      roughness: 0.2,
    })
  })

  it('A3：几何 op 产物继承输入外观（translate 派生产物）', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(INHERIT)
    expect(expectAppearance(outputOf(r, 'box2'))).toEqual({ color: [0xe5 / 255, 0x39 / 255, 0x35 / 255] })
  })

  it('A4：产物自带外观优先于继承（不被覆盖）', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(PRODUCT_OVERRIDES)
    expect(expectAppearance(outputOf(r, 'box2'))).toEqual({ color: [0x21 / 255, 0x96 / 255, 0xf3 / 255] })
  })

  it('A5：return 旧三字段（color/metalness/roughness）不再注入外观（死特性回归）', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(LEGACY_RETURN)
    const s = outputOf(r, 'box1')
    expect(s.appearance).toBeUndefined()
  })

  it('A6：getAppearance() 作为语句执行不抛错', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(GET_APPEARANCE)
    const s = outputOf(r, 'box1')
    expect(s.appearance).toEqual({ color: [0, 1, 0] })
  })

  it('A7：多输入 op 取第一个携带外观的几何输入（union）', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(UNION_FIRST)
    expect(expectAppearance(outputOf(r, 'u'))).toEqual({ color: [0xe5 / 255, 0x39 / 255, 0x35 / 255] })
  })

  it('A8：box1.setFaceColor([3], ...) 成员调用 → materialGroups（面 3 = −Y, tri 6..7）', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(FACE_COLOR)
    const s = outputOf(r, 'box1')
    expect(s.materialGroups).toEqual([
      { start: 6, count: 2, appearance: { color: [0xe5 / 255, 0x39 / 255, 0x35 / 255] } },
    ])
    // 面级不影响整体外观
    expect(s.appearance).toBeUndefined()
  })

  it('A9：面级 + 整体外观并存；面级多个面各自分组、按 start 排序', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(FACE_MATERIAL)
    const s = outputOf(r, 'box1')
    expect(s.materialGroups).toEqual([
      { start: 0, count: 2, appearance: { color: [1, 0, 0] } },
      { start: 2, count: 4, appearance: { metalness: 0.8, roughness: 0.2 } },
    ])
    expect(s.appearance).toBeUndefined()
  })

  it('A10：面序号越界 → 执行失败（E_FACE_INDEX）', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(FACE_OUT_OF_RANGE)
    expect(r.failedAt).toBeDefined()
    expect(JSON.stringify(r.failedAt)).toMatch(/E_FACE_INDEX/)
  })

  it('A11：无面结构（union 布尔产物）setFaceColor → 执行失败（E_FACE_UNAVAILABLE）', async () => {
    const m = track(moduleRuntime())
    const r = await m.execute(FACE_UNAVAILABLE)
    expect(r.failedAt).toBeDefined()
    expect(JSON.stringify(r.failedAt)).toMatch(/E_FACE_UNAVAILABLE/)
  })

  it('A12：compound 根 setAppearance 传播到全部成员，并记录 method trace', async () => {
    const m = track(moduleRuntime())
    const events: unknown[] = []
    const r = await m.execute(GROUP_SET_APPEARANCE, { trace: (ev) => events.push(ev) })
    const g = outputOf(r, 'g')
    const a = outputOf(r, 'a')
    const b = outputOf(r, 'b')
    const expected: PbrAppearance = {
      color: [0xe7 / 255, 0x4c / 255, 0x3c / 255],
      opacity: 0.5,
      roughness: 0.4,
      metalness: 0.8,
    }
    expect(expectAppearance(g)).toEqual(expected)
    expect(expectAppearance(a)).toEqual(expected)
    expect(expectAppearance(b)).toEqual(expected)
    const methodEvents = events.filter((e) => {
      const rec = e as Record<string, unknown>
      return rec.kind === 'method' && rec.op === 'setAppearance'
    })
    expect(methodEvents.length).toBeGreaterThan(0)
  })
})
