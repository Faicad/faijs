/**
 * P0 · 重构验收套件
 *
 * P0 锁回归基线
 *
 * 本套件不是功能测试，是「重构护栏」：在移植 brepjs（L0–L2）与重构 L3 API 面的
 * 全过程（P1–P11）中，以下契约一旦被破坏，本套件最先红：
 *
 * 1. 宿主可见面（U5）——@faicad/faijs 只暴露「代码文本级」API：
 *    analyzeCode / codeToArgs / formatCodeLine 可用；引擎内部符号不外泄
 *    （对应 3d_editor contract-entry.test.ts 的 FORBIDDEN_SYMBOLS）。
 * 2. ExecutionResult 十一字段（U3 / §2.7）：单次 BREP 执行后 outputs / brepChain /
 *    terminals / infos / failedAt / brepSolids / topology / naming / changed /
 *    activeValues / compounds 逐一断言，防「字段被静默删减」。naming 字段（v3 曾
 *    漏列）是本套件的重点——宿主机拾取 Reference 后 O(1) 反查命名行依赖它。
 * 3. 宿主路径驱动：CadRuntime.execute(code)（文本 → 引擎内部 extract+execute），
 *    与 3d_editor 的消费路径一致。
 *
 * Run: npx vitest run test/faijs/refactor-acceptance/refactor-acceptance.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import type { ExecutionResult } from '@faicad/faijs/cad-runtime/runtime'
import type { PartNaming } from '@faicad/faijs/topology/naming/types'
import { asPartName } from '@faicad/faijs/identity'
import { createEditorRuntime } from '../_support/editor-runtime'

const P0 = asPartName('part0')
const P1 = asPartName('part1')
const P2 = asPartName('part2')

const CODE_BREP = [
  'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
  'let part1 = cad.box(30, 10, 10, { pnt: [-15, -5, -5] })',
  'let part2 = cad.box(10, 5, 5, { pnt: [-5, -2.5, -2.5] })',
].join('\n')

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

/**
 * §2.7 / §9 · 宿主 API 契约面（U5）：宿主只见「一行文本」+ 平铺摘要，
 * 引擎内部符号不得出现在根门面（V5 · 零引擎内部依赖红线）。
 */
describe('上层契约：宿主可读代码文本 API', () => {
  it('根门面导出文本级 API：extractMetadata（编辑器类函数已迁出，不再导出）', async () => {
    const facade = await import('@faicad/faijs')
    expect(typeof facade.extractMetadata).toBe('function')
    // 2026-10-17（A4）：analyzeCode / codeToArgs / formatCodeLine / validateExpression /
    // editArgSource 是**编辑器**能力，迁至 `@faicad/scene-kernel/feature-tree`。
    // 本包不再导出它们 —— 这条反向断言防止「顺手再 re-export 一份」把两份实现带回来。
    expect('analyzeCode' in facade).toBe(false)
    expect('codeToArgs' in facade).toBe(false)
    expect('formatCodeLine' in facade).toBe(false)
    expect('validateExpression' in facade).toBe(false)
    expect('editArgSource' in facade).toBe(false)
  })

  it('根门面导出 HostArg 辅助函数：isHostVarRef / isHostParamRef / isHostCallRef / isHostExprRef / isHostRef / hostArgToDisplay / hostArgToLiteral / HOST_REF_KINDS', async () => {
    const facade = await import('@faicad/faijs')
    expect(typeof facade.isHostVarRef).toBe('function')
    expect(typeof facade.isHostParamRef).toBe('function')
    expect(typeof facade.isHostCallRef).toBe('function')
    expect(typeof facade.isHostExprRef).toBe('function')
    expect(typeof facade.isHostRef).toBe('function')
    expect(typeof facade.hostArgToDisplay).toBe('function')
    expect(typeof facade.hostArgToLiteral).toBe('function')
    expect(Array.isArray(facade.HOST_REF_KINDS)).toBe(true)
  })

  it('零引擎内部依赖红线：parseScript 不在宿主门面', async () => {
    const facade = await import('@faicad/faijs')
    expect('parseScript' in facade).toBe(false)
  })

  it('U1 链路：extractMetadata 能解析回 cad.box 的参数（UI 面板回填前提）', async () => {
    // 编辑器回填链路现在由宿主层承担；本包要保证的是「文本 → 结构化 args」这一步
    // 仍然只经公开面（extractMetadata），宿主不需要接触任何引擎内部符号。
    const facade = await import('@faicad/faijs')
    const meta = facade.extractMetadata('let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })')
    expect(meta.lines).toHaveLength(1)
    expect(meta.lines[0].positional.slice(0, 3)).toEqual([20, 20, 20])
    expect(meta.lines[0].args).toEqual({ pnt: [-10, -10, -10] })
  })

  it('D1-⓪ 桥接：编辑器 op 已从核心门面迁到扩展库，engrave 仍是平台 op', async () => {
    const root = await import('@faicad/faijs')
    const browser = await import('@faicad/faijs/browser')
    const extra = await import('@faicad/faijs/extra')
    const extraBrowser = await import('@faicad/faijs/extra/browser')
    // 编辑器专属 op 迁出 core（键名不变，宿主合并后 `.faijs` 零改动）。
    expect('fai_drill' in root).toBe(false)
    expect('fai_drill' in browser).toBe(false)
    expect(typeof extra.fai_drill).toBe('function')
    expect(typeof extraBrowser.fai_drill).toBe('function')
    // engrave 已退役删除（2026-10-28），收敛到 cad.text / cad.svgExtrude / cad.dxfExtrude + cad.subtract。
    expect('engrave' in root).toBe(false)
    expect('engrave' in browser).toBe(false)
  })
})

/**
 * P0 · ExecutionResult 字段契约（§2.7，防静默降级）。
 * BREP 三个 box（互不消费，terminals=3），hash 断言命名行。
 */
describe('P0：ExecutionResult 十一字段（含 naming）', () => {
  it('单次 BREP 执行产出全部契约字段且失败位为空', async () => {
    const rt = createEditorRuntime(createNodePorts())
    const result: ExecutionResult = await rt.execute(CODE_BREP)
    try {
      expect(result.failedAt).toBeUndefined()

      // 1) outputs：每个形状变量都在
      expect(result.outputs.has(P0)).toBe(true)
      expect(result.outputs.has(P1)).toBe(true)
      expect(result.outputs.has(P2)).toBe(true)

      // 2) brepChain：链状态存在且三 part 都在链上（BREP 模式）
      expect(result.brepChain.solidCache.has(P2)).toBe(true)

      // 3) terminals：三个 no-consumer leaf → 全部 terminal
      const termIds = new Set(result.terminals.map((t) => String(t.id)))
      expect(termIds.has('part0')).toBe(true)
      expect(termIds.has('part1')).toBe(true)
      expect(termIds.has('part2')).toBe(true)
      for (const term of result.terminals) {
        expect(result.outputs.get(term.id as never)).toBeDefined()
      }

      // 4) infos：数组
      expect(Array.isArray(result.infos)).toBe(true)

      // 5) brepSolids：BREP 模式必须给出产物句柄（宿主场景树消费）
      expect(result.brepSolids).toBeDefined()
      expect(typeof result.brepSolids!.get(P2)?.solid).toBe('number')
      expect(result.brepSolids!.get(P2)?.kernel).toBeDefined()

      // 6) topology：逐 part 运行时数据（宿主 SelectorRuntime 重建）
      expect(result.topology).toBeDefined()
      const topo2 = result.topology!.get(P2)
      expect(topo2).toBeDefined()
      expect(topo2!.partName).toBe(P2)
      expect(topo2!.data).toBeDefined()

      // 7) naming ★ v3 曾漏列的字段：盒体 BREP 面必须完整（角色+来源）
      expect(result.naming).toBeDefined()
      const naming0 = result.naming?.get(P0) as PartNaming | undefined
      expect(naming0).toBeDefined()
      expect(Array.isArray(naming0?.faceNaming)).toBe(true)
      expect(naming0!.faceNaming.length).toBeGreaterThanOrEqual(6)
      // Runtime TopoKey.origin is the Shape object itself (not a string key).
      expect(naming0!.faceNaming.every((f) => f.topoKey !== null && typeof f.topoKey.origin === 'object')).toBe(true)

      // 8) changed：非当前脚本 → 空或 undefined（契约位存在）
      expect(result.changed === undefined || Array.isArray(result.changed)).toBe(true)

      // 9) compounds：未用 group/assembly → undefined 或 Map（契约位存在）
      expect(result.compounds === undefined || result.compounds instanceof Map).toBe(true)

      // 10) activeValues：非几何叶子 → undefined 或 Map（契约位存在）
      expect(result.activeValues === undefined || result.activeValues instanceof Map).toBe(true)
    } finally {
      rt.dispose()
    }
  })

  it('U2 增量：append 只重算新增语句，前缀不进循环', async () => {
    const rt = createEditorRuntime(createNodePorts())
    try {
      const first = await rt.execute('let p = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })')
      expect(first.brepChain.solidCache.has(asPartName('p'))).toBe(true)

      const beforeCalls: string[] = []
      const second = await rt.append(
        'let q = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })\nlet q2 = cad.box(9, 9, 9, { pnt: [-4.5, -4.5, -4.5] })',
        { beforeStatement: (id) => beforeCalls.push(id) },
      )
      // 新增两语句，只执行自己（前缀 p 不重进循环）
      expect(beforeCalls.length).toBe(2)
      expect(second.brepChain.solidCache.has(asPartName('p'))).toBe(true)
      expect(second.outputs.has(asPartName('q'))).toBe(true)
      expect(second.outputs.has(asPartName('q2'))).toBe(true)
    } finally {
      rt.dispose()
    }
  })

  it('失败语义：执行错误进入 failedAt（T5 direct-only：所有语句级错误进 failedAt，不抛出）', async () => {
    const rt = createEditorRuntime(createNodePorts())
    try {
      // T5 direct-only: all execution errors (including parameter validation)
      // land in failedAt — no re-throw. The runtime does not silently swallow
      // errors; it returns them in the result's failedAt field.
      const result = await rt.execute('let bad = cad.box("oops", "oops", "oops", { pnt: [-"oops" / 2, -"oops" / 2, -"oops" / 2] })')
      expect(result.failedAt).toBeDefined()
      // BREP 模式缺能力 → failedAt（runtime.test.ts:1188 已有精确锚点，此处不重复）
    } finally {
      rt.dispose()
    }
  })
})