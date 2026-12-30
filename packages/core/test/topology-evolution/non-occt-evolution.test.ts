/**
 * Phase 2 — 非 OCCT（brepkit）引擎上的演化能力门控与降级行为测试。
 *
 * 断言口径：
 * - 同快照 EntityRef 解析不依赖演化能力表，正常返回；
 * - 跨 Shape 派生即使内核投递了 `*WithHistory` 数据，只要 `EVOLUTION_CAPABILITY` 对
 *   `(op, 'brepkit', kind)` 标 false（或裸路径无投递），kindMaps 一律 `unavailable`，
 *   且 `incoming` 边存在（不误报 `E_ENTITY_FOREIGN_SHAPE`），跨 Shape 解析抛 `E_EVOLUTION_UNAVAILABLE`；
 * - 0 输入构造 op 的 `generated` 全量枚举不依赖引擎能力表，`cad.created` 在 0 输入产物上可用，
 *   在 `generated[kind] === null` 的有输入 brepkit 产物上抛 `E_EVOLUTION_UNAVAILABLE`。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { CadRuntime } from '../../src/cad-runtime/runtime'
import { createNodePorts } from '../../src/node-host'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerBrepkitBrepEngine } from '../../src/brep/engine/adapters/brepkit'
import { disposeBrepkit } from '../../src/brepkit-kernel/brepkitKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { asPartName } from '../../src/identity'
import type { Shape } from '../../src/shape/types'
import { subHandlesOf, entityRefOf } from '../../src/topology/entity/ref'
import { resolveEntity, evolutionOf } from '../../src/topology/evolution/resolve'
import { lineageOfShape } from '../../src/topology/evolution/lineage'
import { hasEvolutionSupport } from '../../src/topology/evolution/capability'
import { created } from '../../src/api/entity'

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown, `expected ${code}`).toBeDefined()
  expect((thrown as { code?: string }).code, `message=${String((thrown as Error)?.message)}`).toBe(code)
}

function makeRuntime(): CadRuntime {
  return createRuntime(createNodePorts())
}

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerBrepkitBrepEngine()
}, 180_000)

afterAll(async () => {
  disposeBrepkit()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
})

function brepOut(outputs: ReadonlyMap<unknown, unknown>, name: string): Shape {
  const v = outputs.get(asPartName(name))
  if (!v) throw new Error(`missing output ${name}`)
  return v as Shape
}

describe('brepkit 引擎上的演化行为', () => {
  it('同快照 EntityRef 直接解析通过；0 输入 box 的 generated 与 cad.created 全量可用', async () => {
    const rt = makeRuntime()
    const res = await rt.execute('let b = cad.box(20, 20, 20)')
    expect(res.failedAt).toBeUndefined()
    const b = brepOut(res.outputs, 'b')
    const faceCount = subHandlesOf(b, 'face', 'test').length
    const edgeCount = subHandlesOf(b, 'edge', 'test').length
    const vertCount = subHandlesOf(b, 'vertex', 'test').length
    const ref = entityRefOf(b, 'face', 0)
    expect(resolveEntity(ref, b)).toEqual(ref)
    expect(resolveEntity(ref, b).shape).toBe(b)
    // 同快照槽位消费也不抛 FOREIGN / UNAVAILABLE
    const filleted = await rt.execute(
      `let b = cad.box(20, 20, 20)\nlet f = cad.fillet(b, { edges: '|Z', radius: 2 })`,
    )
    expect(filleted.failedAt?.message ?? 'ok').toBe('ok')

    const lin = lineageOfShape(b)
    if (lin !== undefined) {
      expect(lin.incoming).toEqual([])
      expect(lin.generated.face).toHaveLength(faceCount)
      expect(lin.generated.edge).toHaveLength(edgeCount)
      expect(lin.generated.vertex).toHaveLength(vertCount)
      expect(created(b, 'face').count).toBe(faceCount)
      expect(created(b, 'vertex').count).toBe(vertCount)
    }
  })

  it('translate 跨 Shape（brepkit 裸路径无原生历史）：incoming 边存在但 kindMaps unavailable，解析抛 E_EVOLUTION_UNAVAILABLE', async () => {
    const rt = makeRuntime()
    const res = await rt.execute(
      'let b = cad.box(20, 20, 20)\nlet t = cad.translate(b, [30, 0, 0])',
    )
    expect(res.failedAt?.message ?? 'ok').toBe('ok')
    const b = brepOut(res.outputs, 'b'), t = brepOut(res.outputs, 't')
    const lin = lineageOfShape(t)
    expect(lin).toBeDefined()
    const evo = evolutionOf(t)
    const edgesFromB = evo.incoming.filter((e) => e.from === b)
    expect(edgesFromB.length).toBeGreaterThanOrEqual(1)
    for (const e of edgesFromB) {
      expect(e.kindMaps.face.status).toBe('unavailable')
      expect(e.kindMaps.edge.status).toBe('unavailable')
      expect(e.kindMaps.vertex.status).toBe('unavailable')
    }
    expect(evolutionOf(t).generated.face).toBeNull()
    // 有边但 unavailable → E_EVOLUTION_UNAVAILABLE（而不是 E_ENTITY_FOREIGN_SHAPE）
    expectCode(() => resolveEntity(entityRefOf(b, 'face', 0), t), 'E_EVOLUTION_UNAVAILABLE')
    expectCode(() => created(t, 'face'), 'E_EVOLUTION_UNAVAILABLE')
    // 无关的第三方 Shape 仍然报 FOREIGN（证明上方没把 FOREIGN 吞掉）
    const otherRes = await rt.execute('let c = cad.box(5, 5, 5)')
    const c = brepOut(otherRes.outputs, 'c')
    expectCode(() => resolveEntity(entityRefOf(b, 'face', 0), c), 'E_ENTITY_FOREIGN_SHAPE')
    // t 自身快照引用解析不受影响
    expect(resolveEntity(entityRefOf(t, 'face', 0), t).ordinal).toBe(0)
  })

  it('brepkit 有历史投递的 op（fillet/subtract/rotate/scale/mirror）也被能力表 gate 成 unavailable', async () => {
    for (const entry of ['fillet', 'subtract', 'rotate', 'scale', 'mirror']) {
      expect(hasEvolutionSupport(entry, 'brepkit', 'face')).toBe(false)
      expect(hasEvolutionSupport(entry, 'brepkit', 'edge')).toBe(false)
    }
    const rt = makeRuntime()
    const res = await rt.execute(
      [
        'let b = cad.box(20, 20, 20)',
        'let f = cad.fillet(b, { edges: "|Z", radius: 2 })',
        'let r = cad.rotate(b, 0.5, { axis: [0, 0, 1] })',
        'let s = cad.scale(b, 2)',
        'let m = cad.mirror(b, { normal: [1, 0, 0], at: [0, 0, 0] })',
        'let tool = cad.box(10, 10, 30, { pnt: [-5, 5, -5] })',
        'let sub = cad.subtract(b, tool)',
      ].join('\n'),
    )
    expect(res.failedAt?.message ?? 'ok').toBe('ok')
    const b = brepOut(res.outputs, 'b')
    for (const name of ['f', 'r', 's', 'm', 'sub']) {
      const out = brepOut(res.outputs, name)
      // 只要 incoming 里存在 b 的边，映射必 unavailable，跨 Shape 必 E_EVOLUTION_UNAVAILABLE
      const incomingFromB = evolutionOf(out).incoming.filter((e) => e.from === b)
      expect(incomingFromB.length, `${name} incoming from b`).toBeGreaterThanOrEqual(1)
      for (const e of incomingFromB) expect(e.kindMaps.face.status).toBe('unavailable')
      expectCode(() => resolveEntity(entityRefOf(b, 'face', 0), out), 'E_EVOLUTION_UNAVAILABLE')
      expectCode(() => created(out, 'face'), 'E_EVOLUTION_UNAVAILABLE')
    }
    // tool 的跨 Shape 引用到 sub：同样 unavailable（sub 对 tool 是工具槽位）
    const tool = brepOut(res.outputs, 'tool')
    const sub = brepOut(res.outputs, 'sub')
    expectCode(() => resolveEntity(entityRefOf(tool, 'face', 0), sub), 'E_EVOLUTION_UNAVAILABLE')
  })
})
