/**
 * 多文件模块（§4.5 / A-8 / A-9 / A-10）——CadRuntime direct 模式 + HostPorts.projectLoader
 *
 * - A-8：`import { bp } from './x.fai.js'` + 后续 op 引用通过；缺失导出名 / 缺失模块 /
 *   循环依赖 → failedAt（带环路径 / import 行）。
 * - A-9：引用判定与显示判定一致——A 内被消费的 shape 不在 A.liveShapes → B 引用报错；
 *   A 的存活 shape 全部可被 B 引用。
 * - A-10：跨文件引用不取消被引用 shape 的显示资格（D6——B 引用 A 的 shape 后，A 的
 *   liveShapes 仍含它；B 侧 import 绑定作为直接终端保留）。
 *
 * 环境：mesh 模式 + 内存 projectLoader（moduleKey → 源码文本）；direct 为 guarded 可选。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { ProjectLoader } from '@faicad/faijs/cad-runtime/ports'
import { createApiNamespace } from '@faicad/faijs/api/api-namespace'
import { isMeshShape } from '@faicad/faijs/shape/types'
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import type { ExecutionResult } from '@faicad/faijs/cad-runtime/runtime'
import { createApiNamespaceWithEditorOps } from '../../_support/editor-runtime'

function memLoader(map: Record<string, string>): ProjectLoader {
  return {
    listModules: () => Object.keys(map),
    readSource: async (key) => map[key],
  }
}

function mkRuntime(loader: ProjectLoader): CadRuntime {
  const ports = { events: { emit: () => {} }, projectLoader: loader } as unknown as HostPorts
  return new CadRuntime(ports, 'mesh', { cad: createApiNamespaceWithEditorOps() })
}

const SHAPE = (name: string): string => `let ${name} = cad.box(10, 20, 30, { pnt: [-5, -10, -15] })`
const term = (r: ExecutionResult): string[] => r.terminals.map((t) => String(t.id))

function hasShape(r: ExecutionResult, name: string): boolean {
  for (const [k, v] of r.outputs) {
    if (String(k) === name && isMeshShape(v)) return true
  }
  return false
}

describe('A-8：多文件 import + 引用通过 / 缺失导出 / 缺失模块 / 循环依赖', () => {
  const cadNs = createApiNamespaceWithEditorOps()
  const ports0 = { events: { emit: () => {} } } as unknown as HostPorts
  const warm = new CadRuntime(ports0, 'mesh', { cad: cadNs })

  beforeAll(async () => {
    await warm.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  it('named import：依赖 shape 直接可用，union 结果正确（无 failedAt）', async () => {
    const loader = memLoader({
      'bp.fai.js': SHAPE('bp'),
    })
    const rt = mkRuntime(loader)
    const r = await rt.execute([
      "import { bp } from './bp.fai.js'",
      'let extra = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part = cad.union(bp, extra)',
    ].join('\n'))
    expect(r.failedAt).toBeUndefined()
    expect(hasShape(r, 'part')).toBe(true)
    // union 输出是最后写者 → 终端含 part（bp/extra 被 union keepHidden 保留为隐藏终端）
    expect(term(r)).toContain('part')
    expect(hasShape(r, 'bp')).toBe(true)
  })

  it('缺失导出名 → failedAt（lineNo 指向 import 行，callee = 绑定名）', async () => {
    const loader = memLoader({
      'bp.fai.js': SHAPE('bp'),
    })
    const rt = mkRuntime(loader)
    const code = [
      "import { doesNotExist } from './bp.fai.js'",
      'let part = cad.union(doesNotExist, doesNotExist)',
    ].join('\n')
    const r = await rt.execute(code)
    expect(r.failedAt).toBeDefined()
    expect(r.failedAt?.lineNo).toBe(1)
    expect(r.failedAt?.callee).toBe('doesNotExist')
    expect(r.failedAt?.message).toContain('doesNotExist')
    expect(r.failedAt?.message).toContain('not exported')
  })

  it('缺失模块 → failedAt（NOT_FOUND 提示可用模块）', async () => {
    const loader = memLoader({ 'bp.fai.js': SHAPE('bp') })
    const rt = mkRuntime(loader)
    const r = await rt.execute("import { bp } from './missing.fai.js'\nlet t = bp")
    expect(r.failedAt).toBeDefined()
    expect(r.failedAt?.message).toContain('missing.fai.js')
    expect(r.failedAt?.message).toContain('not found')
  })

  it('循环依赖 → failedAt（message 带环路径）', async () => {
    const loader = memLoader({
      'a.fai.js': "import { b } from './b.fai.js'\n" + SHAPE('a'),
      'b.fai.js': "import { a } from './a.fai.js'\n" + SHAPE('b'),
    })
    const rt = mkRuntime(loader)
    const r = await rt.execute("import { a } from './a.fai.js'\nlet t = a")
    expect(r.failedAt).toBeDefined()
    expect(r.failedAt?.message).toContain('cycle')
  })

  it('命名空间 import：模块常量经 cfg.OUTX 引用可用', async () => {
    const loader = memLoader({
      'cfg.fai.js': 'const OUTX = 24\n' + 'let base = cad.box(OUTX, OUTX, OUTX, { pnt: [-OUTX / 2, -OUTX / 2, -OUTX / 2] })',
    })
    const rt = mkRuntime(loader)
    const r = await rt.execute([
      "import * as cfg from './cfg.fai.js'",
      'let part = cad.box(cfg.OUTX, 1, 1, { pnt: [-cfg.OUTX / 2, -0.5, -0.5] })',
    ].join('\n'))
    expect(r.failedAt).toBeUndefined()
    expect(hasShape(r, 'part')).toBe(true)
  })

  it('函数导出：import 的函数可被主模块调用', async () => {
    const loader = memLoader({
      'fn.fai.js': [
        'function lift(shape) {',
        '  return cad.translate(shape, [0, 0, 5])',
        '}',
      ].join('\n'),
    })
    const rt = mkRuntime(loader)
    const r = await rt.execute([
      "import { lift } from './fn.fai.js'",
      'let base = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let p = lift(base)',
    ].join('\n'))
    expect(r.failedAt).toBeUndefined()
    expect(hasShape(r, 'p')).toBe(true)
  })
})

describe('A-9/A-10：引用判定与显示判定一致；跨文件引用不取消显示资格（D6）', () => {
  const cadNs = createApiNamespaceWithEditorOps()
  const ports0 = { events: { emit: () => {} } } as unknown as HostPorts
  const warm = new CadRuntime(ports0, 'mesh', { cad: cadNs })

  beforeAll(async () => {
    await warm.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  // A 模块：base 被 translate 消费（不进 liveShapes）；moved 是存活导出。
  const A = [
    'let base = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
    'let moved = cad.translate(base, [0, 0, 10])',
  ].join('\n')

  it('A-9：A 的存活 shape 可被 B 引用；A 内被消费的 base 不可引用（failedAt）', async () => {
    const loader = memLoader({ 'a.fai.js': A })
    const rt = mkRuntime(loader)
    // moved ∈ A.liveShapes → 通过
    const ok = await rt.execute("import { moved } from './a.fai.js'\nlet t = moved")
    expect(ok.failedAt).toBeUndefined()
    // base 在 A 内被 translate 消费 → 不在 A.liveShapes → failedAt
    const bad = await rt.execute("import { base } from './a.fai.js'\nlet t = base")
    expect(bad.failedAt).toBeDefined()
    expect(bad.failedAt?.message).toContain('base')
    expect(bad.failedAt?.message).toContain('not exported')
  })

  it('A-10：B 引用 A 的 moved 后，moved 仍是 B 的显示候选（直接终端）', async () => {
    const loader = memLoader({ 'a.fai.js': A })
    const rt = mkRuntime(loader)
    const r = await rt.execute([
      "import { moved } from './a.fai.js'",
      'let extra = cad.box(5, 5, 20, { pnt: [-2.5, -2.5, -10] })',
      'let part = cad.union(moved, extra)',
    ].join('\n'))
    expect(r.failedAt).toBeUndefined()
    // moved 是 import 绑定（无生产者行）→ 直接终端，D6 显示资格不被 B 的引用取消
    expect(term(r)).toContain('moved')
    expect(term(r)).toContain('part')
  })
})

/**
 * A-11：`cad.assembly({ members })` **不**消费成员的导出面 —— 与修饰型 op 相反。
 *
 * 实测（本 describe 两个方向都钉住）：本模块声明的 shape 被 `cad.assembly` 引用后，
 * **仍可**被下游模块 import；import 绑定同理。这与 `translate` 那类修饰型 op 的消费完全不同
 * ——`live-shapes.test.ts` 的 compound 用例早有注释：「compound members 组装不是消费」，而
 * `cad.assembly` 走的正是 compound 路径。
 *
 * 这条结论**修正了 3d_editor 装配/动画方案 §3.2 第 2 点**：原表述「`cad.assembly` 会消费
 * 成员 shape，拆脚本后动画脚本再也拿不到成员几何」是错误类比（把 translate 的消费语义套到
 * assembly 上）。「装配 + 动画必须同脚本」的真实依据是 §3.2 第 1、3 点：
 *   1. `validateJointRefs` 需要成员集与关节集在同一份声明里闭合（`../animation/src/scene/
 *      fai-model-builder.ts` 的构建期硬校验）；
 *   3. `ExecutionResult.assemblies` 只从**主模块 ctx** 收集（依赖模块的装配声明不进主模块
 *      结果），所以装配声明只能写在被执行的那个 entry 里。
 */
describe('A-11：cad.assembly 不消费成员导出面（与修饰型 op 的消费相反）', () => {
  const MAIN = [
    'let partA = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
    'let partB = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
  ].join('\n')
  const ASSEMBLY = [
    "import { partA, partB } from './main.fai.js'",
    "let asm = cad.assembly({ name: 'A', members: [partA, partB], memberNames: ['partA', 'partB'] })",
  ].join('\n')

  it('装配模块执行正常并产出装配声明', async () => {
    const rt = mkRuntime(memLoader({ 'main.fai.js': MAIN, 'assembly.fai.js': ASSEMBLY }))
    const r = await rt.execute(ASSEMBLY, { entryKey: 'assembly.fai.js' })
    expect(r.failedAt).toBeUndefined()
    expect(r.assemblies).toHaveLength(1)
    expect(r.assemblies?.[0]?.memberNames).toEqual(['partA', 'partB'])
  })

  it('本模块声明的 shape 被 cad.assembly 引用后仍可被下游 import（不是消费）', async () => {
    const SELF = [
      'let a = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let b = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      "let asm = cad.assembly({ name: 'S', members: [a, b], memberNames: ['a', 'b'] })",
    ].join('\n')
    const rt = mkRuntime(memLoader({ 'self.fai.js': SELF }))
    const r = await rt.execute("import { a } from './self.fai.js'\nlet t = a")
    expect(r.failedAt).toBeUndefined()
  })

  it('import 绑定被 cad.assembly 引用后同样仍可被下游 import', async () => {
    const rt = mkRuntime(memLoader({ 'main.fai.js': MAIN, 'assembly.fai.js': ASSEMBLY }))
    const r = await rt.execute("import { partA } from './assembly.fai.js'\nlet t = partA")
    expect(r.failedAt).toBeUndefined()
  })

  it('对照：修饰型 op（translate）的消费确实取消导出面（证明消费规则本身有效，只是不适用于 assembly）', async () => {
    const MODIFIED = [
      'let a = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let moved = cad.translate(a, [0, 0, 5])',
    ].join('\n')
    const rt = mkRuntime(memLoader({ 'mod.fai.js': MODIFIED }))
    const bad = await rt.execute("import { a } from './mod.fai.js'\nlet t = a")
    expect(bad.failedAt).toBeDefined()
    expect(bad.failedAt?.message).toContain('a')
    expect(bad.failedAt?.message).toContain('not exported')
  })
})
