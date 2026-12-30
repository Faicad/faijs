/**
 * Phase 2 任务 5 / 验收 §5.7 — 数据流重算、statement cache 与同名写回下的 EntityRef 语义。
 *
 * 覆盖：
 * - 参数修改后上游 Shape 重新生成新对象，选择语句随之重新求值，EntityRef 绑定新 Shape 快照，
 *   绝不把旧 Shape 的 EntityRef 复用给新 Shape；旧分支引用跨派生解析报 FOREIGN；
 * - 上游未变触发缓存复用时，同一 Shape 对象身份一致、EntityRef 同快照直接路径命中；
 * - 同名写回 `part0 = cad.fillet(part0, ...)`：写回前保存的 EntityRef 在新 `part0` 上经演化命中
 *   （几何核验 + 选择器句柄 isSame 交叉核验 + 槽位解析器 allowCrossShapeEvolution 开关）。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import { createNodePorts } from '../../src/node-host'
import { asPartName } from '../../src/identity'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { resolveEntity } from '../../src/topology/evolution/resolve'
import { entityRefHandle } from '../../src/topology/entity/ref'
import { face as cadFace } from '../../src/api/entity'
import { resolveEntityInput } from '../../src/api/internal/resolve-entity-inputs'
import { faceGeom, orientedFaceNormal } from '../../src/api/cadquery-selectors/entity'
import type { EntityRef } from '../../src/topology/entity/types'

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

function shapeOut(r: ExecutionResult, name: string): Shape {
  const v = r.outputs.get(asPartName(name))
  if (!v) throw new Error(`missing shape output ${name}`)
  return v as Shape
}

function refOut(r: ExecutionResult, name: string): EntityRef {
  const v = r.activeValues!.get(asPartName(name))
  if (!v || typeof v !== 'object' || !('ordinal' in v)) throw new Error(`missing EntityRef activeValue ${name}`)
  return v as EntityRef
}

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120_000)

describe('参数修改后选择语句随输入 Shape 重算', () => {
  it('width 20 → 40：part0 与 topRef 都重新求值，ref.shape 为新 Shape，几何质心同步更新，旧引用不误用于新派生链', async () => {
    const rt = createRuntime(createNodePorts())
    const code1 = [
      'let w = 20',
      'let part0 = cad.box(MM(w), MM(20), MM(20))',
      "let topRef = cad.face(part0, 'top')",
      'let part1 = cad.fillet(part0, { edges: "|Z", radius: 2 })',
    ].join('\n')
    const r1 = await rt.execute(code1)
    expect(r1.failedAt?.message ?? 'ok').toBe('ok')
    const part0_1 = shapeOut(r1, 'part0')
    const part1_1 = shapeOut(r1, 'part1')
    const topRef1 = refOut(r1, 'topRef')
    expect(topRef1.shape).toBe(part0_1)
    const c1 = faceGeom(entityRefHandle(topRef1)).center()
    expect(c1.x).toBeCloseTo(10, 3)

    const code2 = code1.replace('let w = 20', 'let w = 40')
    const r2 = await rt.update(code1, code2)
    expect(r2.failedAt?.message ?? 'ok').toBe('ok')
    const part0_2 = shapeOut(r2, 'part0')
    const part1_2 = shapeOut(r2, 'part1')
    const topRef2 = refOut(r2, 'topRef')

    expect(part0_2).not.toBe(part0_1)
    expect(topRef2.shape).toBe(part0_2) // 绑定新 Shape，绝不复用旧 ref
    expect(topRef2.shape).not.toBe(topRef1.shape)
    const c2 = faceGeom(entityRefHandle(topRef2)).center()
    expect(c2.x).toBeCloseTo(20, 3)
    expect(part1_2).not.toBe(part1_1)

    // 新 ref 在新下游 part1 上沿演化命中（top 面法向 +Z）
    const resolved2 = resolveEntity(topRef2, part1_2, 'face')
    const on = orientedFaceNormal(getBrepApi(), entityRefHandle(resolved2), brepOf(part1_2) as BrepHandle)
    expect(on.z).toBeCloseTo(1, 4)

    // rt.update 替换代码分支后运行时释放被取代的旧语句句柄：旧引用仍绑定原快照对象，
    // 解析时在第 4 步句柄存活检查抛 E_ENTITY_STALE（先于路径查找），绝不把悬空句柄映射到新 Shape。
    expect(topRef1.shape).toBe(part0_1)
    expectCode(() => resolveEntity(topRef1, part1_2), 'E_ENTITY_STALE')
    expectCode(() => resolveEntity(topRef1, part1_1), 'E_ENTITY_STALE')
  }, 120_000)

  it('上游不变只改下游 fillet 半径 / 零变更 update：缓存复用同一 Shape 对象时 ref.shape 一致且直接路径命中', async () => {
    const rt = createRuntime(createNodePorts())
    const codeA = [
      'let part0 = cad.box(MM(20), MM(20), MM(20))',
      "let topRef = cad.face(part0, 'top')",
      'let part1 = cad.fillet(part0, { edges: "|Z", radius: 2 })',
    ].join('\n')
    const rA = await rt.execute(codeA)
    expect(rA.failedAt?.message ?? 'ok').toBe('ok')
    const part0_A = shapeOut(rA, 'part0')
    const topRefA = refOut(rA, 'topRef')
    expect(topRefA.shape).toBe(part0_A)

    const codeB = codeA.replace('radius: 2', 'radius: 3')
    const rB = await rt.update(codeA, codeB)
    expect(rB.failedAt?.message ?? 'ok').toBe('ok')
    const part0_B = shapeOut(rB, 'part0')
    const topRefB = refOut(rB, 'topRef')
    // 上游 box 语句未变 → 缓存复用同一 part0 Shape 对象；选择语句绑定该 Shape
    expect(part0_B).toBe(part0_A)
    expect(topRefB.shape).toBe(part0_B)
    expect(resolveEntity(topRefB, part0_B).ordinal).toBe(topRefB.ordinal)
    // 新下游 fillet(r=3) 上通过演化解析 top 面
    const onB = resolveEntity(topRefB, shapeOut(rB, 'part1'), 'face')
    expect(onB.shape).toBe(shapeOut(rB, 'part1'))

    // 零变更 update
    const rC = await rt.update(codeB, codeB)
    expect(shapeOut(rC, 'part0')).toBe(part0_B)
    expect(refOut(rC, 'topRef').shape).toBe(part0_B)
  }, 120_000)
})

describe('同名写回与槽位开关', () => {
  it('part0 = cad.fillet(part0, ...)：写回前 savedTop 在新 part0 上经演化命中并跨后续 translate 两跳命中', async () => {
    const rt = createRuntime(createNodePorts())
    const code = [
      'let part0 = cad.box(MM(20), MM(20), MM(20))',
      "let savedTop = cad.face(part0, 'top')",
      'part0 = cad.fillet(part0, { edges: "|Z", radius: 2 })',
      'let moved = cad.translate(part0, MM(10), MM(0), MM(0))',
    ].join('\n')
    const r = await rt.execute(code)
    expect(r.failedAt?.message ?? 'ok').toBe('ok')
    const newPart0 = shapeOut(r, 'part0')
    const moved = shapeOut(r, 'moved')
    const savedTop = refOut(r, 'savedTop')
    expect(savedTop.shape).not.toBe(newPart0) // 写回前快照

    const res = resolveEntity(savedTop, newPart0, 'face')
    expect(res.shape).toBe(newPart0)
    expect(getBrepApi().isSame(entityRefHandle(res), entityRefHandle(cadFace(newPart0, 'top')))).toBe(true)
    expect(faceGeom(entityRefHandle(res)).center().z).toBeCloseTo(20, 4)

    // 跨 fillet → translate 两跳：savedTop 的 z=20 顶面平移 x+10 后仍在 z=20 且与 moved 的 top 面 isSame
    const resMoved = resolveEntity(savedTop, moved, 'face')
    expect(getBrepApi().isSame(entityRefHandle(resMoved), entityRefHandle(cadFace(moved, 'top')))).toBe(true)
    expect(faceGeom(entityRefHandle(resMoved)).center().x).toBeCloseTo(20, 3)

    // 槽位解析器：allowCrossShapeEvolution:true 把写回前 ref 映射到新 part0 ordinal；false 时抛 FOREIGN
    const okRefs = resolveEntityInput(savedTop, {
      name: 'shell.openFaces',
      kind: 'face',
      targetShape: newPart0,
      allowCrossShapeEvolution: true,
    })
    expect(okRefs).toHaveLength(1)
    expect(okRefs[0]!.shape).toBe(newPart0)
    expect(okRefs[0]!.ordinal).toBe(res.ordinal)
    expectCode(
      () => resolveEntityInput(savedTop, { name: 'shell.openFaces', kind: 'face', targetShape: newPart0, allowCrossShapeEvolution: false }),
      'E_ENTITY_FOREIGN_SHAPE',
    )
  }, 120_000)
})
