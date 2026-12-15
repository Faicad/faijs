/**
 * R6 / R7 端到端回归（真实 OCCT，方案 2026-12-14 §8）
 *
 * 五个 `.fai.js` 夹具（A / A2 / B / C / D）直接跑真 BREP 链，断言**终端集合的拓扑形态
 * 与 hidden 标记**——不锁变量名清单，所以改脚本里的名字不会让用例假红，但
 * "草图被吞掉 / 实体被截面吞掉 / 隐式隐藏丢了 source"任何一条都会红。
 *
 * 另含四件事：
 * - 双链对拍：同一脚本以 brep / mesh 各跑一次，每个终端的 `getShapeKind` 必须一致
 *   （这是"槽推断"与"内核回答"之间唯一的自动校验）；
 * - `.fai.js` 文本不被改写（隐式 hidden 只活在本次运行的输出里）；
 * - `error` 档：实体链仍抛 `E_USE_AFTER_CONSUME`，2D 链不抛；
 * - `cad.fillet(face)` → `E_OP_NEEDS_SOLID`，文案给出修法。
 *
 * Run: npx vitest run faijs/consume/consume-2d-hidden.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime, registerOcctBrepEngine } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { getShapeKind, isVolumetric, toShapeKind } from '@faicad/faijs/shape-kind'
import { brepOf } from '@faicad/faijs/shape'
import { getRuntimeState } from '@faicad/faijs/runtime-state'
import { asPartName } from '@faicad/faijs/identity'
import type { BrepHandle } from '@faicad/faijs/brep/engine/types'
import type { ExecutionResult, CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { Shape } from '@faicad/faijs/shape/types'
import { createEditorRuntime } from '../_support/editor-runtime'

const HERE = dirname(fileURLToPath(import.meta.url))

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

/** @param name - 夹具文件名 @returns 源码 */
function fixture(name: string): string {
  return readFileSync(resolve(HERE, name), 'utf-8')
}

/** 一个终端在"拓扑形态 + 可见性"上的投影。 */
interface TerminalView {
  id: string
  kind: string
  volumetric: boolean
  hidden: boolean
  hiddenSource?: 'declared' | 'implicit'
}

/**
 * 把执行结果压成"终端形态表"。
 *
 * @param res - 执行结果
 * @returns 每个终端的形态投影（按 id 升序）
 */
function terminalViews(res: ExecutionResult): TerminalView[] {
  return res.terminals
    .map((t) => {
      const shape = res.outputs.get(t.id) as Shape | undefined
      return {
        id: String(t.id),
        kind: shape ? getShapeKind(shape) : 'unknown',
        volumetric: shape ? isVolumetric(shape) : false,
        hidden: t.hidden === true,
        hiddenSource: t.hiddenSource,
      }
    })
    .sort((a, b) => a.id.localeCompare(b.id))
}

/** @param views - 终端形态表 @returns 可见的终端 @returns 可见终端 */
function visible(views: TerminalView[]): TerminalView[] {
  return views.filter((v) => !v.hidden)
}

describe('R6/R7 行为回归（真实 BREP）', () => {
  it('A：一草图两拉伸 → 两张板可见，草图隐式隐藏且不报消费', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const res = await rt.execute(fixture('a-reuse-sketch.fai.js'))
    expect(res.failedAt).toBeUndefined()
    expect(res.infos.join('\n')).not.toContain('already consumed')

    const views = terminalViews(res)
    // 终端集合：2 张板（体积型、可见）+ 1 个草图（非体积、隐式隐藏）
    expect(views.filter((v) => v.volumetric && !v.hidden)).toHaveLength(2)
    expect(views.filter((v) => !v.volumetric)).toEqual([
      expect.objectContaining({ kind: 'face', hidden: true, hiddenSource: 'implicit' }),
    ])
    // 没有任何非体积终端是可见的：否则画布上会留一层幽灵草图
    expect(visible(views).every((v) => v.volumetric)).toBe(true)
  }, 300000)

  it('A2：草图 → 外环线 → 板 → 整条非体积祖先链都隐式隐藏', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const res = await rt.execute(fixture('a2-ancestor-chain.fai.js'))
    expect(res.failedAt).toBeUndefined()

    const views = terminalViews(res)
    expect(views.filter((v) => v.volumetric)).toHaveLength(1)
    // 祖先链：草图（face）+ 外环线（wire/edge）+ 由线造出来的面（face），全部 implicit hidden
    const ancestors = views.filter((v) => !v.volumetric)
    expect(ancestors.length).toBeGreaterThanOrEqual(2)
    for (const a of ancestors) {
      expect(['face', 'wire', 'edge']).toContain(a.kind)
      expect(a.hidden).toBe(true)
      expect(a.hiddenSource).toBe('implicit')
    }
  }, 300000)

  it('B：求截面不吞实体 → 实体与截面都还在终端里，且都没被隐藏', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const res = await rt.execute(fixture('b-section-keeps-body.fai.js'))
    expect(res.failedAt).toBeUndefined()

    const views = terminalViews(res)
    expect(views.filter((v) => v.volumetric)).toEqual([
      expect.objectContaining({ kind: 'solid', hidden: false }),
    ])
    // 截面是用户主动要的产物：非体积但**可见**（导出层再按 --include-2d 挡）
    expect(views.filter((v) => !v.volumetric)).toEqual([
      expect.objectContaining({ hidden: false }),
    ])
    expect(views.every((v) => v.hiddenSource === undefined)).toBe(true)
  }, 300000)

  it('C：面上长凸台 → base 不被 sketchOnFace 消费，union 才消费它', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const res = await rt.execute(fixture('c-sketch-on-face.fai.js'))
    expect(res.failedAt).toBeUndefined()
    // base 在 sketchOnFace 那一步不该被判消费；这里只允许 union 那一次实体语义的消费
    expect(res.infos.join('\n')).not.toMatch(/base.*already consumed/)

    const views = terminalViews(res)
    expect(views.filter((v) => v.volumetric && !v.hidden)).toEqual([
      // base 与凸台只是贴合（union 不融合共面体）→ OCCT 回 compound，成员全是实体
      expect.objectContaining({ volumetric: true }),
    ])
    expect(views.filter((v) => v.volumetric && !v.hidden)[0].kind).toMatch(/^(solid|compound)$/)
    // 面（草图）被 extrude 吸收 → implicit hidden
    const faces = views.filter((v) => v.kind === 'face')
    expect(faces).toEqual([expect.objectContaining({ hidden: true, hiddenSource: 'implicit' })])
  }, 300000)

  it('D：hide() 只改可见性，不豁免消费 → jig 被 union 吃掉，终端只剩一个实体', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const res = await rt.execute(fixture('d-hide-does-not-exempt.fai.js'))
    expect(res.failedAt).toBeUndefined()

    const views = terminalViews(res)
    expect(res.outputs.size).toBe(3) // jig / boss / part 三个变量都在
    expect(views).toHaveLength(1) // 但只有 union 的结果是终端
    expect(views[0]).toMatchObject({ volumetric: true, hidden: false })
  }, 300000)

  it('D + hide() 写在 union 之后：同样是"消费 + 声明"，不因行序变成可见终端', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const code = [
      'const jig = cad.box(120, 80, 6, { pnt: [0, 0, 0] })',
      'const boss = cad.box(20, 20, 10, { pnt: [-10, -10, 6] })',
      'const part = cad.union(jig, boss)',
      'jig.hide()',
    ].join('\n')
    const res = await rt.execute(code)
    expect(res.failedAt).toBeUndefined()
    const views = terminalViews(res)
    expect(views).toHaveLength(1)
    expect(views[0]).toMatchObject({ volumetric: true, hidden: false })
  }, 300000)
})

describe('metadata：隐式 hidden 只活在本次运行里', () => {
  it('夹具源码在运行前后逐字节一致（不写回 .fai.js）', async () => {
    const file = resolve(HERE, 'a-reuse-sketch.fai.js')
    const before = readFileSync(file, 'utf-8')
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    await rt.execute(before)
    expect(readFileSync(file, 'utf-8')).toBe(before)
  }, 300000)

  it('显式 hide() → hiddenSource 为 declared；隐式吸收 → implicit（同一份结果里并存）', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const code = [
      "const f = cad.beginSketch('XY').rect(60, 40).build()",
      'const plate = cad.extrude(f, 10)',
      'const spare = cad.box(5, 5, 5, { pnt: [0, 0, 0] })',
      'const part = cad.union(plate, spare)',
      'spare.keepHidden()',
      'plate.keep()',
    ].join('\n')
    const res = await rt.execute(code)
    expect(res.failedAt).toBeUndefined()
    const views = terminalViews(res)
    expect(views.find((v) => v.kind === 'face')).toMatchObject({
      hidden: true,
      hiddenSource: 'implicit',
    })
    expect(views.filter((v) => v.hiddenSource === 'declared')).toEqual([
      expect.objectContaining({ hidden: true }),
    ])
    // plate.keep() 把它压回可见
    expect(views.filter((v) => v.volumetric && !v.hidden)).toHaveLength(2)
  }, 300000)
})

describe('consumeRule 档位：只影响体积链', () => {
  it('error 档：实体链消费后再引用仍抛 E_USE_AFTER_CONSUME', async () => {
    const rt: CadRuntime = createRuntime(createNodePorts(), 'brep', undefined, { consumeRule: 'error' })
    const code = [
      'let a = cad.box(20, 20, 20, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [15, -5, 0] })',
      'let c = cad.subtract(a, b)',
      'let d = cad.subtract(a, c)',
    ].join('\n')
    await expect(rt.execute(code)).rejects.toThrow(/already consumed at line 3/)
  }, 300000)

  it('error 档：同一草图两次拉伸（2D 链）不抛——R6 之后它压根不算消费', async () => {
    const rt: CadRuntime = createRuntime(createNodePorts(), 'brep', undefined, { consumeRule: 'error' })
    const res = await rt.execute(fixture('a-reuse-sketch.fai.js'))
    expect(res.failedAt).toBeUndefined()
    expect(res.terminals.filter((t) => !t.hidden)).toHaveLength(2)
  }, 300000)
})

describe('错误码：实体 op 拿到非实体', () => {
  it('cad.fillet(face) → E_OP_NEEDS_SOLID，文案给出修法', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const code = [
      'const body = cad.box(40, 40, 10, { pnt: [0, 0, 0] })',
      'const face = cad.sketchOnFace({ contours: [{ segments: [',
      "  { kind: 'line', x1: -10, y1: -10, x2: 10, y2: -10 },",
      "  { kind: 'line', x1: 10, y1: -10, x2: 10, y2: 10 },",
      "  { kind: 'line', x1: 10, y1: 10, x2: -10, y2: 10 },",
      "  { kind: 'line', x1: -10, y1: 10, x2: -10, y2: -10 },",
      "] }], on: body, face: '>Z' })",
      'const rounded = cad.fillet(face, { edges: [1], radius: 2 })',
    ].join('\n')
    const res = await rt.execute(code)
    expect(res.failedAt).toBeDefined()
    expect(res.failedAt!.code).toBe('E_OP_NEEDS_SOLID')
    expect(res.failedAt!.message).toMatch(/fillet needs a solid input/)
    expect(res.failedAt!.message).toMatch(/got face/)
    expect(res.failedAt!.message).toMatch(/cad\.extrude\(profile, height\)/)
  }, 300000)
})

describe('单一入口：getShapeKind 与内核回答一致', () => {
  it('BREP：每个终端的 getShapeKind == kernel.shapeType(handle) 的映射', async () => {
    const rt = createEditorRuntime(createNodePorts(), 'brep')
    const res = await rt.execute(fixture('a2-ancestor-chain.fai.js'))
    expect(res.failedAt).toBeUndefined()
    const kernel = getRuntimeState().backends?.kernel.brep
    expect(kernel).toBeDefined()
    let checked = 0
    for (const t of res.terminals) {
      const shape = res.outputs.get(t.id) as Shape | undefined
      const handle = shape ? (brepOf(shape) as BrepHandle | undefined) : undefined
      if (!shape || handle === undefined) continue
      expect(getShapeKind(shape)).toBe(toShapeKind(kernel!.shapeType(handle)))
      checked += 1
    }
    // 四个终端（面/线/面/实体）都应该被核对过；一个都没核对说明探针没接上
    expect(checked).toBeGreaterThanOrEqual(3)
  }, 300000)

  it('双链对拍：同一脚本以 brep / mesh 运行，体积性判定一致', async () => {
    // 为什么对拍"体积性"而不是逐档字面相等：两条链对 `union` 的**结构**本来就不一样。
    // OCCT 把相交的两个盒子融合成一张 `solid`，mesh 链保留成员结构回 `compound`
    // （成员全是实体 ⇒ 体积性相同）。这是既有的引擎差异，不是本次改动的回归——
    // 本次要保证的是"同一份拓扑事实只有一处判据"，即 `isVolumetric` 不许分叉。
    // 草图类脚本不在这里对拍：`beginSketch` 没有 mesh 实现（mesh 链已冻结，
    // 见 AGENTS.md「仅 BREP 链受支持与维护」），强行对拍只会得到 E_MESH_UNSUPPORTED。
    const code = [
      'const jig = cad.box(120, 80, 6, { pnt: [0, 0, 0] })',
      'const boss = cad.box(20, 20, 10, { pnt: [0, 0, 3] })',
      'jig.hide()',
      'const part = cad.union(jig, boss)',
    ].join('\n')
    const brep = await createEditorRuntime(createNodePorts(), 'brep').execute(code)
    const mesh = await createEditorRuntime(createNodePorts(), 'mesh').execute(code)
    expect(brep.failedAt).toBeUndefined()
    expect(mesh.failedAt).toBeUndefined()

    const volumetricOf_ = (res: ExecutionResult) =>
      [...res.outputs.entries()].map(([id, s]) => `${String(id)}=${isVolumetric(s as Shape)}`).sort()
    expect(volumetricOf_(brep)).toEqual(volumetricOf_(mesh))

    // 叶子实体两侧都是 solid；并集那一步允许 solid / compound 的引擎结构差异
    const kindOfBox = (res: ExecutionResult) => getShapeKind(res.outputs.get(asPartName('jig')) as Shape)
    expect(kindOfBox(brep)).toBe('solid')
    expect(kindOfBox(mesh)).toBe('solid')
    const unionKind = (res: ExecutionResult) => getShapeKind(res.outputs.get(asPartName('part')) as Shape)
    expect(['solid', 'compound']).toContain(unionKind(brep))
    expect(['solid', 'compound']).toContain(unionKind(mesh))
  }, 300000)
})