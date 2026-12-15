/**
 * @vitest-environment node
 *
 * P2 草图链式 builder 验收（设计文档 `docs/plans/2026-12-05-remaining-improvements-design.md` §P2）：
 * `let sk = cad.beginSketch({plane:'XY'})` → 图元 → `.build()`；
 * 产物必须与 `cad.createSketch({shapes:[...]})` **同一条 op 路径**（同一套展开/求解/构面），
 * 因此判据是**面积**（而不是「有没有报错」）。
 *
 * 期望面积（含孔 = 外框面积 − 各孔面积）：
 * - rect 60×40 + 1×circle r5  → 2400 − 25π  = 2321.4602
 * - rect 60×40 + 2×circle r3  → 2400 − 18π  = 2343.4513
 * - rect 60×40 + grid 2×2 的 circle r3 → 2400 − 36π = 2286.9027
 * - 画笔 polyline 反向绕 20×20 + close → 400（外环，与绕向无关）
 *
 * Run: npx vitest run test/api/sketch-builder.test.ts --maxWorkers=1
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { asPartName } from '../../src/identity'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

async function run(script: string): Promise<ExecutionResult> {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
  return runtime.execute(script)
}

/** 取出某终端的面面积（草图产物是 BREP face）。 */
function areaOf(result: ExecutionResult, part: string): number {
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `no brep product for ${part}`).toBeTruthy()
  return brep!.kernel.getSurfaceArea(brep!.solid)
}

describe('P2 草图链式 builder', () => {
  beforeAll(async () => {
    await registerOcctBrepEngine()
  }, 120_000)

  it('P2-2 链式 rect + circle → 面积 2321.4602（与对象式同源）', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.rect({ w: 60, d: 40 })',
        'sk.circle({ r: 5, cx: 30, cy: 20 })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBeCloseTo(2400 - Math.PI * 25, 2)
  }, 120_000)

  it('P2-3 两条圆孔：与对象式 `cad.createSketch({shapes})` 面积逐字相等', async () => {
    const builder = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.rect({ w: 60, d: 40 })',
        'sk.circle({ r: 3, cx: 20, cy: 20 })',
        'sk.circle({ r: 3, cx: 40, cy: 20 })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(builder.failedAt, builder.failedAt?.message).toBeUndefined()
    const objectForm = await run(
      [
        'let f = cad.createSketch({ shapes: [',
        '  { kind: "rect", w: 60, d: 40 },',
        '  { kind: "circle", r: 3, cx: 20, cy: 20 },',
        '  { kind: "circle", r: 3, cx: 40, cy: 20 },',
        '] })',
        'f.keep()',
      ].join('\n'),
    )
    expect(objectForm.failedAt, objectForm.failedAt?.message).toBeUndefined()
    // 同一条 op 路径 → 面积必须逐字相等（这也把「链式是不是第二套语义」钉死）
    expect(areaOf(builder, 'f')).toBe(areaOf(objectForm, 'f'))
  }, 120_000)

  it('P2-4 带 pattern 的单条 circle（grid 2×2）：与对象式等价，且 P3 数出 circle×4', async () => {
    const pattern = 'pattern: { mode: "grid", x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } }'
    const script = [
      'let sk = cad.beginSketch({ plane: "XY" })',
      'sk.rect({ w: 60, d: 40 })',
      `sk.circle({ r: 3, cx: 22, cy: 12, ${pattern} })`,
      'let f = sk.build()',
      'f.keep()',
    ].join('\n')
    const result = await run(script)
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()

    const objectForm = await run(
      [
        'let f = cad.createSketch({ shapes: [',
        '  { kind: "rect", w: 60, d: 40 },',
        `  { kind: "circle", r: 3, cx: 22, cy: 12, ${pattern} },`,
        '] })',
        'f.keep()',
      ].join('\n'),
    )
    expect(objectForm.failedAt, objectForm.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBe(areaOf(objectForm, 'f'))

    // check 期（P3）也要能在链式写法上数出 4 个实例
    const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
    const checked = runtime.check(script)
    expect(checked.instances).toEqual([
      { shapeId: 's2', kind: 'rect', count: 1 },
      { shapeId: 's3', kind: 'circle', count: 4 },
    ])
  }, 120_000)

  it('P2-5 画笔链：polyline（反向绕）→ close → 面积 400', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.polyline({ pts: [[0, 0], [0, 20], [20, 20], [20, 0]] })',
        'sk.close()',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBeCloseTo(400, 2)
  }, 120_000)

  it('P2-6 重复 build：幂等（两次都成功、面积相等，不重复消费）', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.rect({ w: 60, d: 40 })',
        'let f = sk.build()',
        'let g = sk.build()',
        'f.keep()',
        'g.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBeCloseTo(2400, 2)
    expect(areaOf(result, 'g')).toBeCloseTo(areaOf(result, 'f'), 6)
  }, 120_000)

  it('P2-7 build 后再加图元 → E_SKETCH_BUILDER_BUILT', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.rect({ w: 60, d: 40 })',
        'let f = sk.build()',
        'sk.circle({ r: 3, cx: 10, cy: 10 })',
      ].join('\n'),
    )
    expect(result.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_BUILT')
  }, 120_000)

  it('P2-7b builder 直接进几何 op → E_SKETCH_BUILDER_UNBUILT（几何入参入口统一挡）', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.rect({ w: 60, d: 40 })',
        'let b = cad.extrude(sk, { amount: 10 })',
      ].join('\n'),
    )
    expect(result.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_UNBUILT')
    expect(result.failedAt?.message ?? '').toContain('call sk.build() first')
  }, 120_000)

  it('P2-8 开了 builder 不 build → E_SKETCH_BUILDER_UNBUILT 警告（不阻断）', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.rect({ w: 60, d: 40 })',
        'let b = cad.box({ align: "min", width: 10, depth: 10, height: 10 })',
        'b.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(result.infos.join('\n')).toContain('E_SKETCH_BUILDER_UNBUILT')
    expect(result.infos.join('\n')).toContain('never built')
  }, 120_000)

  it('P2-1 未知方法名 → E_SKETCH_BUILDER_UNKNOWN（不是 undefined is not a function）', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.bogus({ r: 3 })',
      ].join('\n'),
    )
    expect(result.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_UNKNOWN')
    expect(result.failedAt?.message ?? '').toContain('bogus')
  }, 120_000)

  it('空 builder build → E_SKETCH_BUILDER_EMPTY', async () => {
    const result = await run(
      ['let sk = cad.beginSketch({ plane: "XY" })', 'let f = sk.build()'].join('\n'),
    )
    expect(result.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_EMPTY')
  }, 120_000)
})
