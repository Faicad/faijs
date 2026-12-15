/**
 * T1 / A-6 / A-11：自由 JS 块执行（DirectExecutor + computeLiveShapes）
 *
 * 验收：
 * - A-6 块在 timeline 显示为单个只读节点（用 extractMetadata 断言）；
 *   块内产出的 shape 出现在 terminals（ctx diff → blockOutputs → computeLiveShapes）；
 *   块在 timeline 单只读节点（不展开、不聚合、不分析内部语义）。
 * - A-11 自由语法回归：条件块 / 嵌套块 / 数组推导（map）。
 *
 * 2026-12-11 控制流收窄后 `for`/`while` 在模型语言里一律报 E_CONTROL_FLOW，
 * 原循环用例改写为数组推导 + if/else，语义保持：块产出进 ctx、terminals 含存活者、
 * append 后行号稳定（见 api-contract 的 forbidden/allowed 表）。
 *
 * 推导形态：数组字面量里直接写 op 调用（`[cad.box(...), cad.box(...)]`）。
 * `xs.map(fn)` 目前也走不通——本机函数是 async，map 收集到的是 Promise
 * （`map` 里放箭头函数则在 vm 变换管线里编译失败），属既有执行器缺口，不在本文件冒充可用。
 *
 * 环境：mesh 模式；用一次 warmup execute 认领全局 backends。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import { DirectExecutor } from '@faicad/faijs/cad-runtime/direct-executor'
import { computeLiveShapes, keepViewFromMetadata } from '@faicad/faijs/cad-runtime/live-shapes'
import { extractMetadata } from '@faicad/faijs/lang/metadata-extractor'
import { createApiNamespace } from '@faicad/faijs/api/api-namespace'
import { isMeshShape } from '@faicad/faijs/shape/types'
import { asPartName, type PartName } from '@faicad/faijs/identity'
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../../_support/editor-runtime'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

describe('A-6: 数组推导产出多个 shape — 全部进 ctx，terminals 含存活者', () => {
  const cadNs = createApiNamespaceWithEditorOps()
  const rt = new CadRuntime(defaultPorts(), 'mesh', { cad: cadNs })
  beforeAll(async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  it('数组字面量产出 3 个 hole 全部进 ctx，重赋值的 base 是终端', async () => {
    const code = [
      'const holes = [cad.cylinder(5, 10, { segments: 24, pnt: [0, 0, -5] }), cad.cylinder(6, 10, { segments: 24, pnt: [0, 0, -5] }), cad.cylinder(7, 10, { segments: 24, pnt: [0, 0, -5] })]',
      'let base = cad.box(40, 40, 10, { pnt: [-20, -20, -5] })',
      'base = cad.subtract(base, holes[0])',
      'base = cad.subtract(base, holes[1])',
      'base = cad.subtract(base, holes[2])',
    ].join('\n')

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    expect(isMeshShape(ex.ctx.base)).toBe(true)
    // 数组字面量里的三个 shape 都在 ctx 里（不是块输出，而是普通声明）
    expect(Array.isArray(ex.ctx.holes)).toBe(true)
    expect((ex.ctx.holes as unknown[]).length).toBe(3)

    const meta = extractMetadata(code)
    expect(meta.blocks).toHaveLength(0)
    // 数组声明本身不是 line 单元（与单 shape 声明不同），只读操作行进 lines
    expect(meta.lines.map((l) => l.line)).toEqual([2, 3, 4, 5])

    const shapeVarNames = new Set<PartName>([
      asPartName('base'),
      asPartName('holes'),
    ])
    const terminals = computeLiveShapes({
      lines: meta.lines,
      blocks: meta.blocks,
      keep: keepViewFromMetadata(meta),
      shapeVarNames,
      blockOutputs: out.blockOutputs,
    })
    const ids = terminals.map((t) => String(t.id))
    expect(ids).toContain('base')
  })

  it('if 块内产出独立 shape（不被消费）→ 出现在 terminals', async () => {
    const code = [
      'const makePart = true',
      'if (makePart) {',
      '  const part = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      '}',
    ].join('\n')

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()

    // 块内产出 part → blockOutputs 登记行 = 块起始行
    expect(out.blockOutputs).toBeDefined()
    expect(out.blockOutputs!.has('part')).toBe(true)
    expect(out.blockOutputs!.get('part')).toBe(2)

    // 元数据：条件块是单个只读节点
    const meta = extractMetadata(code)
    expect(meta.blocks).toHaveLength(1)
    expect(meta.blocks[0].kind).toBe('condition')
    expect(meta.blocks[0].astKind).toBe('IfStatement')
    expect(meta.lines.filter((l) => l.line === 2)).toHaveLength(0) // 块内不进 lines

    const shapeVarNames = new Set<PartName>([asPartName('part')])
    const terminals = computeLiveShapes({
      lines: meta.lines,
      blocks: meta.blocks,
      keep: keepViewFromMetadata(meta),
      shapeVarNames,
      blockOutputs: out.blockOutputs,
    })
    const ids = terminals.map((t) => String(t.id))
    expect(ids).toContain('part')
  })
})

describe('A-11: 自由语法回归 — 条件块 / 嵌套块', () => {
  const cadNs = createApiNamespaceWithEditorOps()
  const rt = new CadRuntime(defaultPorts(), 'mesh', { cad: cadNs })
  beforeAll(async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  it('if 块：条件成立时执行块内 shape 产出', async () => {
    const code = [
      'const makeHole = true',
      'let base = cad.box(30, 30, 10, { pnt: [-15, -15, -5] })',
      'if (makeHole) {',
      '  const hole = cad.cylinder(5, 10, { segments: 24, pnt: [0, 0, -5] })',
      '  base = cad.subtract(base, hole)',
      '}',
    ].join('\n')

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    expect(isMeshShape(ex.ctx.base)).toBe(true)

    const meta = extractMetadata(code)
    expect(meta.blocks).toHaveLength(1)
    expect(meta.blocks[0].kind).toBe('condition')
    expect(meta.blocks[0].astKind).toBe('IfStatement')

    // hole 在 blockOutputs 里（块起始行=3）
    expect(out.blockOutputs!.has('hole')).toBe(true)
    expect(out.blockOutputs!.get('hole')).toBe(3)
  })

  it('嵌套块：if 内嵌 if，内层 shape 进 ctx', async () => {
    const code = [
      'let result = cad.box(50, 50, 10, { pnt: [-25, -25, -5] })',
      'if (true) {',
      '  if (true) {',
      '    const extra = cad.box(5, 5, 5, { pnt: [-2.5, -2.5, -2.5] })',
      '    result = cad.union(result, extra)',
      '  }',
      '}',
    ].join('\n')

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    expect(isMeshShape(ex.ctx.result)).toBe(true)

    // extra 产出在 blockOutputs 里（外层块起始行=2）
    expect(out.blockOutputs!.has('extra')).toBe(true)
    expect(out.blockOutputs!.get('extra')).toBe(2)

    // 元数据：外层块作为只读节点存在
    const meta = extractMetadata(code)
    expect(meta.blocks.length).toBeGreaterThanOrEqual(1)
    const ifBlock = meta.blocks.find((b) => b.astKind === 'IfStatement')
    expect(ifBlock).toBeDefined()
  })

  it('数组推导累加：两个 piece 逐个 union 进 acc', async () => {
    const code = [
      'const pieces = [cad.box(5, 5, 5, { pnt: [-2.5, -2.5, -2.5] }), cad.box(5, 5, 5, { pnt: [-2.5, -2.5, -2.5] })]',
      'let acc = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'acc = cad.union(acc, pieces[0])',
      'acc = cad.union(acc, pieces[1])',
    ].join('\n')

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    expect(isMeshShape(ex.ctx.acc)).toBe(true)
    expect((ex.ctx.pieces as unknown[]).length).toBe(2)
    // 推导没有块：整段都是 lines
    expect(extractMetadata(code).blocks).toHaveLength(0)
  })
})

describe('A-6: append 后的块行号稳定（整段重放）', () => {
  const cadNs = createApiNamespaceWithEditorOps()
  const rt = new CadRuntime(defaultPorts(), 'mesh', { cad: cadNs })
  beforeAll(async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  it('append if 块：块起始行号 = append 后全文中的行号', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const first = await ex.execute('let bp = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })')
    expect(first.failedAt).toBeUndefined()

    const blockCode = [
      'const drill = true',
      'if (drill) {',
      '  const hole = cad.cylinder(3, 10, { segments: 24, pnt: [0, 0, -5] })',
      '  bp = cad.subtract(bp, hole)',
      '}',
    ].join('\n')

    const second = await ex.append(blockCode)
    expect(second.failedAt).toBeUndefined()
    // 块起始行在全文中是第 3 行（第 1 行 bp 声明、第 2 行 drill 声明）
    expect(second.blockOutputs!.has('hole')).toBe(true)
    expect(second.blockOutputs!.get('hole')).toBe(3)
  })
})
