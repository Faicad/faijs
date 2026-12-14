/**
 * sketch-begin-positional — 入口的位置参数（A1b，S1-5…S1-9，2026-12-05）。
 *
 * 判据是**产物等价**：`cad.beginSketch('XY')` 与 `cad.beginSketch({ plane:'XY' })`
 * 必须给出同一个面（面积 + 包围盒逐轴相等），因为两者归一后走的是同一条 op。
 * 显式框架同理。错误分支只断言码与关键词，不锁定整句文案。
 *
 * 设计文档：`docs/plans/2026-12-05-sketch-ai-syntax.md` §A1b / §7。
 *
 * Run: npx vitest run test/api/sketch-begin-positional.test.ts --maxWorkers=1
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

/** 取出某终端的包围盒（平铺字段 xmin…zmax）。 */
function bboxOf(result: ExecutionResult, part: string): Record<string, number> {
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `no brep product for ${part}`).toBeTruthy()
  return brep!.kernel.getBoundingBox(brep!.solid) as unknown as Record<string, number>
}

/** 两个包围盒逐轴相等（1e-6）。 */
function expectSameBox(a: Record<string, number>, b: Record<string, number>): void {
  for (const k of ['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax']) {
    expect(a[k], k).toBeCloseTo(b[k]!, 6)
  }
}

describe('S1 入口位置参数（A1b）', () => {
  beforeAll(async () => {
    await registerOcctBrepEngine()
  }, 120_000)

  it('S1-5 beginSketch("XY") 与 beginSketch({ plane: "XY" }) 面积与包围盒逐轴相等', async () => {
    const positional = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(positional.failedAt, positional.failedAt?.message).toBeUndefined()

    const objectForm = await run(
      [
        'let sk = cad.beginSketch({ plane: "XY" })',
        'sk.rect(60, 40)',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(objectForm.failedAt, objectForm.failedAt?.message).toBeUndefined()

    expect(areaOf(positional, 'f')).toBeCloseTo(2400, 2)
    expect(areaOf(positional, 'f')).toBe(areaOf(objectForm, 'f'))
    expectSameBox(bboxOf(positional, 'f'), bboxOf(objectForm, 'f'))
  }, 120_000)

  it('S1-6 显式框架简写 beginSketch({ origin, normal }) = beginSketch({ plane: { origin, normal } })', async () => {
    const shorthand = await run(
      [
        'let sk = cad.beginSketch({ origin: [0, 0, 90], normal: [0, 1, 0] })',
        'sk.rect(60, 40)',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(shorthand.failedAt, shorthand.failedAt?.message).toBeUndefined()

    const wrapped = await run(
      [
        'let sk = cad.beginSketch({ plane: { origin: [0, 0, 90], normal: [0, 1, 0] } })',
        'sk.rect(60, 40)',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(wrapped.failedAt, wrapped.failedAt?.message).toBeUndefined()
    expectSameBox(bboxOf(shorthand, 'f'), bboxOf(wrapped, 'f'))
    // 平面真的被用上了：normal +Y 时面落在 y=0 平面，且矩形中心回到 origin 的 z=90
    // （面内坐标轴如何落到世界 x/z 由框架推导决定，这里只钉「中心 + 面积」这两个不变量）
    const bb = bboxOf(shorthand, 'f')
    expect(bb.ymin).toBeCloseTo(0, 6)
    expect(bb.ymax).toBeCloseTo(0, 6)
    expect((bb.zmin! + bb.zmax!) / 2).toBeCloseTo(90, 6)
    expect((bb.xmin! + bb.xmax!) / 2).toBeCloseTo(0, 6)
    expect((bb.xmax! - bb.xmin!) * (bb.zmax! - bb.zmin!)).toBeCloseTo(2400, 6)
  }, 120_000)

  it('S1-7 beginSketch("XY", { as: "wire" }) 成功；beginSketch("XY", "wire") 报 BAD_ARGS', async () => {
    const wire = await run(
      [
        'let sk = cad.beginSketch("XY", { as: "wire" })',
        'sk.rect(60, 40)',
        'let w = sk.build()',
        'w.keep()',
      ].join('\n'),
    )
    expect(wire.failedAt, wire.failedAt?.message).toBeUndefined()
    // wire 产物不是面：脚本面看到的是曲线（compound of wires 也归 'curve'）
    expect((wire.outputs.get(asPartName('w')) as { kind?: string } | undefined)?.kind).toMatch(/^(wire|edge|curve)$/)

    const bad = await run(
      ['let sk = cad.beginSketch("XY", "wire")', 'sk.rect(60, 40)'].join('\n'),
    )
    expect(bad.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_BAD_ARGS')
    expect(bad.failedAt?.message ?? '').toContain('as')
  }, 120_000)

  it('S1-8 { plane, origin } 同时命中两种形态 → BAD_ARGS，消息点出冲突键', async () => {
    const result = await run(
      ['let sk = cad.beginSketch({ plane: "XY", origin: [0, 0, 0], normal: [0, 0, 1] })'].join('\n'),
    )
    const message = result.failedAt?.message ?? ''
    expect(message).toContain('E_SKETCH_BUILDER_BAD_ARGS')
    expect(message).toContain('plane')
    expect(message).toContain('origin')
  }, 120_000)

  it('S1-9 beginSketch("QQ") → 未知平面，消息列出可用平面名', async () => {
    const result = await run(
      ['let sk = cad.beginSketch("QQ")', 'sk.rect(60, 40)', 'let f = sk.build()'].join('\n'),
    )
    const message = result.failedAt?.message ?? ''
    expect(message).toContain('unknown plane')
    expect(message).toContain('XY')
    expect(message).toContain('XZ')
    expect(message).toContain('YZ')
  }, 120_000)

  it('beginSketch() 缺省平面仍是 XY；beginSketch("XZ") 真的换了平面', async () => {
    const defaulted = await run(
      ['let sk = cad.beginSketch()', 'sk.rect(60, 40)', 'let f = sk.build()', 'f.keep()'].join('\n'),
    )
    expect(defaulted.failedAt, defaulted.failedAt?.message).toBeUndefined()
    expect(bboxOf(defaulted, 'f').zmin).toBeCloseTo(0, 6)

    const xz = await run(
      ['let sk = cad.beginSketch("XZ")', 'sk.rect(60, 40)', 'let f = sk.build()', 'f.keep()'].join('\n'),
    )
    expect(xz.failedAt, xz.failedAt?.message).toBeUndefined()
    // XZ 平面：草图 y 轴 → 世界 z，厚度方向是 -Y
    expect(bboxOf(xz, 'f').ymin).toBeCloseTo(0, 6)
    expect(Math.abs(bboxOf(xz, 'f').zmax - bboxOf(xz, 'f').zmin)).toBeCloseTo(40, 6)
  }, 120_000)
})
