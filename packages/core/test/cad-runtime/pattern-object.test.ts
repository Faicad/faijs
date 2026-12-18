/**
 * @vitest-environment node
 *
 * `cad.pattern(solid, rule)`：实体级阵列的**统一规则入口**。
 *
 * 这组测试钉三件事：
 * 1. 同一套规则对象（`mode`/`count`/`spacing`）对实体成立，且确实复用了既有 op 的
 *    副本几何（用 bbox 尺寸与副本数校验，不看内部实现）；
 * 2. 单轴 grid 退化成 linear 是**几何等价**的（角色表标签也因此保持 `replica[k]`）；
 * 3. 别名冲突 / 未知模式 / sites 三条错误路径显式报错，不静默降级。
 *
 * Run: npx vitest run test/cad-runtime/pattern-object.test.ts
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { asPartName } from '../../src/identity'
import { executeScript } from '../../src/node-host/execute-script'

function ports(): HostPorts {
  return { events: { emit: () => undefined } } as HostPorts
}

let runtime: CadRuntime

beforeAll(async () => {
  await initOcctWasm()
  await getActiveBrepEngine()
  runtime = createRuntime(ports())
}, 120_000)

function solidOf(result: { brepSolids?: Map<unknown, { solid: unknown }> }, name: string): unknown {
  return result.brepSolids?.get(asPartName(name))?.solid
}

/** 实体的轴对齐包围盒尺寸（用副本外扩量验证阵列方向与间距）。 */
function bboxSize(solid: unknown): [number, number, number] {
  const api = getBrepApi()
  const b = api.getBoundingBox(solid as never, true)
  return [
    Math.round((b.xmax - b.xmin) * 1e6) / 1e6,
    Math.round((b.ymax - b.ymin) * 1e6) / 1e6,
    Math.round((b.zmax - b.zmin) * 1e6) / 1e6,
  ]
}

/** 单件 1mm 立方（写在脚本里，避免 ts 侧常量被当成表达式文本）。 */

describe('cad.pattern — 三种模式复用既有 op', () => {
  it('linear：3 份沿 +x 间隔 5mm，总长 11mm', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "linear", dir: [1, 0, 0], count: 3, spacing: 5 * MM })',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(bboxSize(solidOf(out, 'p'))).toEqual([11, 1, 1])
  }, 120_000)

  it('polar：4 份 90° 绕 z，角点锚定的 1mm 立方平移到 x=10mm → 外接 22mm 环', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const moved = cad.translate(c, [10 * MM, 0, 0])',
      'const p = cad.pattern(moved, { mode: "polar", axis: [0, 0, 1], count: 4 })',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    const [dx, dy] = bboxSize(solidOf(out, 'p'))
    // `cad.box` 以**原点为角点**（实测 bbox = 0..1，不是 ±0.5），所以平移 10mm 后立方
    // 占 [10, 11]；四份各在 ±x / ±y 上，最外点到轴 11mm，直径 22mm。
    expect(dx).toBeCloseTo(22, 3)
    expect(dy).toBeCloseTo(22, 3)
  }, 120_000)

  it('grid：2×3，x 向间隔 4mm、y 向间隔 2mm → 5mm × 5mm', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, {',
      '  mode: "grid",',
      '  x: { dir: [1, 0, 0], count: 2, spacing: 4 * MM },',
      '  y: { dir: [0, 1, 0], count: 3, spacing: 2 * MM },',
      '})',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    const [dx, dy, dz] = bboxSize(solidOf(out, 'p'))
    expect(dx).toBeCloseTo(5, 4)
    expect(dy).toBeCloseTo(5, 4)
    expect(dz).toBeCloseTo(1, 4)
  }, 120_000)

  it('单轴 grid 退化成 linear：几何与直接 linear 一致', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const a = cad.pattern(c, { mode: "grid", x: { count: 4, spacing: 3 * MM }, y: { count: 1, spacing: 1 * MM } })',
      'const b = cad.pattern(c, { mode: "linear", dir: [1, 0, 0], count: 4, spacing: 3 * MM })',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(bboxSize(solidOf(out, 'a'))).toEqual(bboxSize(solidOf(out, 'b')))
  }, 120_000)

  it('kind / type 是 mode 的别名（同一结果）', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const a = cad.pattern(c, { kind: "linear", count: 2, spacing: 2 * MM })',
      'const b = cad.pattern(c, { type: "linear", count: 2, spacing: 2 * MM })',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(bboxSize(solidOf(out, 'a'))).toEqual(bboxSize(solidOf(out, 'b')))
  }, 120_000)
})

describe('cad.pattern — 错误路径', () => {
  it('别名冲突（mode 与 kind 不一致）→ E_PATTERN_MODE', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "linear", kind: "polar", count: 2, spacing: 1 * MM })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_MODE/)
    expect(out.failedAt?.message ?? '').toMatch(/alias conflict/)
  }, 120_000)

  it('未知模式 → E_PATTERN_MODE，且不静默当 linear', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "spiral", count: 2 })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/unsupported pattern mode/)
  }, 120_000)

  it('sites 是三维点表，2D 点按非法点报 E_PATTERN_INVALID_COUNT（不静默降级）', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { sites: [[0, 0], [5, 5]] })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_INVALID_COUNT/)
  }, 120_000)

  it('计数非法仍由被委托的 op 报原有错误码（E_PATTERN_INVALID_COUNT）', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "linear", count: 0, spacing: 1 * MM })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_INVALID_COUNT/)
  }, 120_000)

  it('dir 不是三元组 → E_PATTERN_INVALID_STEP', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "linear", dir: [1, 0], count: 2, spacing: 1 * MM })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_INVALID_STEP/)
  }, 120_000)

  it('sites 空表 → E_PATTERN_INVALID_COUNT', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "sites", sites: [] })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_INVALID_COUNT/)
  }, 120_000)

  it('sites 与 mode 冲突 → E_PATTERN_CONFLICT', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "linear", count: 2, spacing: 1 * MM, sites: [[0, 0, 0]] })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_CONFLICT/)
  }, 120_000)

  it('options.as 非法值 → E_PATTERN_INVALID_AS', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { mode: "linear", count: 2, spacing: 1 * MM }, { as: "list" })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_INVALID_AS/)
  }, 120_000)
})


function toolShapes(out: { activeValues?: ReadonlyMap<string, unknown> }): Shape[] {
  return out.activeValues?.get('tools') as Shape[]
}
function volumeOf(s: Shape): number {
  return getBrepApi().getVolume(brepOf(s) as never)
}
function bboxMinOf(s: Shape): [number, number, number] {
  const b = getBrepApi().getBoundingBox(brepOf(s) as never, true)
  return [b.xmin, b.ymin, b.zmin]
}

describe('cad.pattern — as:"shapes" 与 sites（阵列刀体一次差集）', () => {
  for (const [label, rule] of [
    ['linear', '{ mode: "linear", dir: [1, 0, 0], count: 3, spacing: 5 }'],
    ['sites', '{ mode: "sites", sites: [[0, 0, 0], [5, 0, 0], [10, 0, 0]] }'],
  ] as const) {
    it(`${label} 返回 3 个独立副本，源保留，并可与一次成组差集组合`, async () => {
      const shapeOut = await executeScript([
        'let c = cad.box(1, 1, 1)',
        `let tools = cad.pattern(c, ${rule}, { as: "shapes" })`,
        'let vc = cad.volume(c)',
      ].join('\n'), { includeOutputs: true })
      expect(shapeOut.failedAt).toBeUndefined()
      expect(Number(shapeOut.activeValues?.get('vc'))).toBeCloseTo(1, 6)
      const tools = toolShapes(shapeOut)
      expect(tools).toHaveLength(3)
      for (const v of tools.map((t) => volumeOf(t))) expect(v).toBeCloseTo(1, 6)
      expect(bboxMinOf(tools[0]!)[0]).toBeCloseTo(0, 6)
      expect(bboxMinOf(tools[1]!)[0]).toBeCloseTo(5, 6)
      expect(bboxMinOf(tools[2]!)[0]).toBeCloseTo(10, 6)

      const cutOut = await executeScript([
        'let c = cad.box(1, 1, 1)',
        `let tools = cad.pattern(c, ${rule}, { as: "shapes" })`,
        'let plate = cad.box(20, 5, 5)',
        'let out = cad.boolean([plate], tools, "subtract")',
        'let vout = cad.volume(out)',
      ].join('\n'), { includeOutputs: true })
      expect(cutOut.failedAt).toBeUndefined()
      expect(Number(cutOut.activeValues?.get('vout'))).toBeCloseTo(500 - 3, 5)
    }, 120_000)
  }

  it('polar 4 份 90° 绕 z：每个副本独立、总体积与 fuse 模式一致', async () => {
    const shapeOut = await executeScript([
      'let c = cad.box(1, 1, 1)',
      'let moved = cad.translate(c, [10, 0, 0])',
      'let tools = cad.pattern(moved, { mode: "polar", axis: [0, 0, 1], count: 4 }, { as: "shapes" })',
      'let vf = cad.volume(cad.pattern(moved, { mode: "polar", axis: [0, 0, 1], count: 4 }))',
    ].join('\n'), { includeOutputs: true })
    expect(shapeOut.failedAt).toBeUndefined()
    const tools = toolShapes(shapeOut)
    expect(tools).toHaveLength(4)
    for (const v of tools.map(volumeOf)) expect(v).toBeCloseTo(1, 6)
    expect(Number(shapeOut.activeValues?.get('vf'))).toBeCloseTo(4, 6)
  }, 120_000)

  it('grid 2×3：返回 6 个副本，位置正确', async () => {
    const out = await executeScript([
      'let c = cad.box(1, 1, 1)',
      'let tools = cad.pattern(c, {',
      '  mode: "grid",',
      '  x: { dir: [1, 0, 0], count: 2, spacing: 4 },',
      '  y: { dir: [0, 1, 0], count: 3, spacing: 2 },',
      '}, { as: "shapes" })',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt).toBeUndefined()
    const tools = toolShapes(out)
    expect(tools).toHaveLength(6)
    const last = bboxMinOf(tools[5]!)
    expect(last[0]).toBeCloseTo(4, 6)
    expect(last[1]).toBeCloseTo(4, 6)
  }, 120_000)

  it('sites 与 as:"fuse" 组合：融合成单个 compound，体积为各份之和', async () => {
    const out = await executeScript([
      'let c = cad.box(1, 1, 1)',
      'let p = cad.pattern(c, { mode: "sites", sites: [[0, 0, 0], [5, 0, 0]] })',
      'let v = cad.volume(p)',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt).toBeUndefined()
    expect(Number(out.activeValues?.get('v'))).toBeCloseTo(2, 6)
  }, 120_000)

  it('8 孔极坐标阵列刀体 + cad.boolean 一次成组差集：体积=解析值、无使用后消费告警、源可复用两批', async () => {
    const out = await executeScript([
      'let plate = cad.box(20, 20, 5, { pnt: [-10, -10, 0] })',
      'let tool = cad.box(1, 1, 5, { pnt: [3, -0.5, 0] })',
      'let holes = cad.pattern(tool, { mode: "polar", axis: [0, 0, 1], count: 8 }, { as: "shapes" })',
      'let holes2 = cad.pattern(tool, { mode: "polar", axis: [0, 0, 1], count: 8 }, { as: "shapes" })',
      'let out = cad.boolean([plate], holes, "subtract")',
      'let v = cad.volume(out)',
      'let v2 = cad.volume(tool)',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt).toBeUndefined()
    expect(Number(out.activeValues?.get('v'))).toBeCloseTo(2000 - 40, 5)
    expect(Number(out.activeValues?.get('v2'))).toBeCloseTo(5, 6)
    expect(out.diagnosticEntries.some((e) => e.code === 'W_USE_AFTER_CONSUME')).toBe(false)
  }, 120_000)
})
