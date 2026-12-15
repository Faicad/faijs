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
import { asPartName } from '../../src/identity'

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

  it('sites → E_PATTERN_UNSUPPORTED（显式延后，不静默降级）', async () => {
    const out = await runtime.execute([
      'const c = cad.box(1 * MM, 1 * MM, 1 * MM)',
      'const p = cad.pattern(c, { sites: [[0, 0], [5, 5]] })',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_PATTERN_UNSUPPORTED/)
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
})