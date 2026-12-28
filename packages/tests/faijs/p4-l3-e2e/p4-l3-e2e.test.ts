/**
 * P4 · L3 端到端
 *
 * 首个端到端验证点：「defineOp 扩展 schema 字段（D2）」+「只接 3 个 op
 * （box/cylinder/union）打通 `.faijs` → 执行 → terminals → 宿主」。
 *
 * 三层验证：
 * 1) 宿主链路（宿主同款消费路径）：CadRuntime.execute(code) 文本执行 3 个 op，
 *    断言 ExecutionResult 关键字段（terminals/naming/brepSolids/topology 等，防静默降级）
 *    与 terminals 推导。union 的输入按既有 R5 语义保留为 hidden 终端。
 * 2) C5 默认消费：无 keep/无声明的 operator 消费其 shape 输入 → 上游被吞、只剩末位终端。
 * 3) D2 元数据面：schema 随 defineOp 挂载，供工具链（codegen/UI 面板）取用；
 *    现网 api 的 box/cylinder 已带 schema。
 *
 * Run: npx vitest run faijs/p4-l3-e2e/p4-l3-e2e.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { createRuntime as coreCreateRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { ExecutionResult } from '@faicad/faijs/cad-runtime/runtime'
import { DUAL_OP_META, CONTRACT_VERSION, defineOp } from '@faicad/faijs/sdk'
import type { LibNamespace } from '@faicad/faijs/runtime-state'
import { box as apiBox, cylinder as apiCylinder, union as apiUnion } from '@faicad/faijs/api'
import { asPartName } from '@faicad/faijs/identity'
import type { Shape } from '@faicad/faijs/shape/types'
import type { Provenance } from '../../../core/src/topology/naming/part-lineage'
import { createEditorRuntime } from '../_support/editor-runtime'

/**
 * GOTCHA (2026-09-24): `DualOpOptions.naming` is required by the op-metadata
 * contract; a library op that omits it fails to typecheck.
 */
const NAMING = { kind: 'construct', newFaces: { via: 'explicit', vocab: [] } } as Provenance

/** 最小 cube mesh（测试专用轻量实现，不启动内核）。 */
function cubeMesh(size: number): Shape {
  const s = size / 2
  return {
    positions: new Float32Array([
      -s, -s, -s, s, -s, -s, s, s, -s, -s, s, -s,
      -s, -s, s, s, -s, s, s, s, s, -s, s, s,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]),
  }
}

beforeAll(async () => {
  // BREP 宿主链路需要真实 occt 内核（D10 经根门面注入）。
  await registerOcctBrepEngine()
}, 120000)

const P0 = asPartName('part0')
const P1 = asPartName('part1')

describe('P4· 宿主链路 end-to-end（.faijs → execute → terminals → ExecutionResult）', () => {
  it('box + cylinder + union 执行成功：terminals/naming/brepSolids/topology 齐全', async () => {
    const rt = createEditorRuntime(createNodePorts())
    const code = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'let part1 = cad.cylinder(6, 30, { pnt: [0, 0, -15] })',
      'let part2 = cad.union(part0, part1)',
      // 布尔消费输入（2026-10-22）：本用例刻意用独立 keepHidden 声明把两个输入
      // 保留为 hidden 终端，从而继续覆盖"多终端 + hidden"的宿主编排链路。
      'part0.keepHidden()',
      'part1.keepHidden()',
    ].join('\n')
    const result: ExecutionResult = await rt.execute(code)
    try {
      expect(result.failedAt).toBeUndefined()

      // outputs：三个变量都在
      expect(result.outputs.has(P0)).toBe(true)
      expect(result.outputs.has(P1)).toBe(true)
      expect(result.outputs.has(asPartName('part2'))).toBe(true)

      // terminals：union 消费输入 → 两个输入靠独立 keepHidden 声明存活为 hidden 终端
      const terms = result.terminals.map((t) => String(t.id)).sort()
      expect(terms).toEqual(['part0', 'part1', 'part2'])
      const byId = new Map(result.terminals.map((t) => [String(t.id), t]))
      expect(byId.get('part0')!.hidden).toBe(true)
      expect(byId.get('part1')!.hidden).toBe(true)
      expect(byId.get('part2')!.hidden).toBeUndefined()

      // naming：行为反查命名的宿主依赖 → 至少含三行
      const naming = result.naming
      expect(naming).toBeDefined()
      expect(naming!.size).toBeGreaterThanOrEqual(3)
      expect(naming!.has(P0)).toBe(true)
      expect(naming!.has(P1)).toBe(true)

      // brepSolids / topology：BREP 模式产物就绪
      expect(result.brepSolids!.get(asPartName('part2'))?.solid).toBeDefined()
      expect(result.topology!.get(asPartName('part2'))).toBeDefined()

      // ExecutionResult 关键字段逐一在场（防静默删减）
      for (const key of [
        'outputs',
        'brepChain',
        'terminals',
        'infos',
        'naming',
        'changed',
        'activeValues',
        'compounds',
      ]) {
        expect(key in result, `missing ExecutionResult field ${key}`).toBe(true)
      }
    } finally {
      rt.dispose()
    }
  })
})

describe('C5 默认消费（无 keep、无声明）', () => {
  function lib(ops: Record<string, unknown>): LibNamespace {
    return { ...ops, contractVersion: CONTRACT_VERSION } as unknown as LibNamespace
  }

  it('无任何保留声明 → 上游被消费，只剩末位终端', async () => {
    // 2026-12-15 分面后 defineOp 只收 brep 槽（mesh 槽已废除）。
    const absorb = defineOp({ naming: NAMING, brep: (..._s: unknown[]) => cubeMesh(1) })
    const box = defineOp({ naming: NAMING, brep: (..._p: unknown[]) => cubeMesh(20) })
    // 2026-10-13 装配单点化后 `cad` 是唯一保留绑定名，宿主不得注册或覆盖；
    // 自定义库须用非保留名（此处 `demo`）。脚本内以 `demo.box` / `demo.absorb` 引用。
    const rt = coreCreateRuntime(createNodePorts(), { demo: lib({ box, absorb }) })
    const result: ExecutionResult = await rt.execute('let part0 = demo.box(20, 20, 20, { pnt: [-10, -10, -10] })\nlet part1 = demo.absorb(part0)')
    try {
      const terms = result.terminals.map((t) => String(t.id))
      expect(terms).toEqual(['part1'])
    } finally {
      rt.dispose()
    }
  })
})

describe('P4·D2 元数据装配（codegen / UI 面板取用面）', () => {
  it('api box/cylinder 携带 schema；union 无 capabilities 声明（中立 op）', () => {
    const metaOf = (fn: unknown): NonNullable<{ [DUAL_OP_META]?: { schema?: unknown } }[typeof DUAL_OP_META]> => {
      const meta = (fn as { [DUAL_OP_META]?: { schema?: unknown } })[DUAL_OP_META]
      expect(meta).toBeDefined()
      return meta!
    }
    const boxMeta = metaOf(apiBox)
    // FreeCAD Part 口径：落位只有 pnt（box 为最小角点），三角化只认 segments
    expect(boxMeta.schema).toEqual({
      width: 'number',
      depth: 'number',
      height: 'number',
      pnt: 'vec3?',
      from: 'vec3?',
      to: 'vec3?',
      segments: 'number?',
      originKey: 'string?',
    })

    const cylMeta = metaOf(apiCylinder)
    expect(cylMeta.schema).toHaveProperty('radius')

    const unionMeta = (apiUnion as { [DUAL_OP_META]?: Record<string, unknown> })[DUAL_OP_META]
    // 2026-10-08：`capabilities` 声明轴已整体删除。union 是中立 op——既无能力声明，
// 也不做平台收窄（kernel 未声明或 common 即中立；`kernel` 是唯一收窄轴）。
    expect(unionMeta).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(unionMeta, 'capabilities')).toBe(false)
    expect(unionMeta?.kernel === undefined || unionMeta?.kernel === 'common').toBe(true)
  })
})
