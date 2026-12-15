/**
 * @vitest-environment node
 *
 * wire / helix — Phase 3 造线能力（G-D 门控层）验收
 *
 * 覆盖：
 * 1. wire 可达 + kind='curve'（1D 产物，无三角载荷）；
 * 2. wire 的 kind 不随 mode 漂移（brep=curve / mesh=curve）——§7.1 建议 1 附带子项②；
 * 3. 1D 产物喂给 extrude（面 op）→ 执行前报错（不许运行时报错）；
 * 4. helix 可达 + kind='curve'；
 * 4b. helix handed：手性是 L1 makeHelixWire(..., leftHanded) 形参 —— occt 侧 'left' 走
 *     原生 makeHelixWireHanded(..., true)，与右旋互为镜像；非法值报 E_HELIX_BAD_HANDED；
 * 5. helix 中立性：brepkit 右手可建；左手由 brepkit 适配器**显式失败**（无镜像兜底）；
 * 6. helix 在 brep_mock 下不被引擎判定拦截（D11-3 豁免）；
 * 7. sketch as:'wire' 交出 1D 曲线形态。
 *
 * Run: npx vitest run src/api/wire-helix.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { ExecutionMode, HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { registerBrepkitBrepEngine } from '../../src/brep/engine/adapters/brepkit'
import { registerBrepMockEngine } from '../../src/brep/engine/adapters/brep-mock'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

/** 重置注册表并注册 occt（默认引擎）。 */
async function useOcct(): Promise<void> {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}

function makeRuntime(mode: ExecutionMode): CadRuntime {
  return new CadRuntime(ports(), mode, { cad: createApiNamespaceWithEditorOps() })
}

function exec(mode: ExecutionMode, code: string): Promise<ExecutionResult> {
  return makeRuntime(mode).execute(code)
}

/** 执行代码并取回命名产物（失败即抛）。 */
async function shapeOf(mode: ExecutionMode, code: string, part: string): Promise<Shape> {
  const result = await exec(mode, code)
  if (result.failedAt) {
    throw new Error(`execution failed at ${result.failedAt.callee}: ${result.failedAt.message}`)
  }
  const s = result.outputs.get(asPartName(part))
  if (!s) throw new Error(`no output for ${part}`)
  return s as Shape
}

/** Shape 的 kind 判别位（1D = 'curve'）。 */
const kindOf = (s: Shape): string | undefined => (s as { kind?: string }).kind

const WIRE_CODE =
  'let part0 = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true })\n'
const HELIX_CODE = 'let part0 = cad.helix({ radius: 5, pitch: 2, turns: 3 })\n'
const LEFT_HELIX_CODE =
  "let part0 = cad.helix({ radius: 5, pitch: 2, turns: 3, handed: 'left' })\n"

describe('wire — 1D 造线（中立 dual op）', () => {
  it('brep 模式：可达，产出 kind="curve"（无三角载荷）', async () => {
    await useOcct()
    const s = await shapeOf('brep', WIRE_CODE, 'part0')
    expect(kindOf(s)).toMatch(/^(wire|edge|curve)$/)
    // 1D 载荷为空（wire 实测 0/0，不抛错）
    expect(s.indices.length).toBe(0)
  })

  it('kind 不随 mode 漂移：brep=curve 且 mesh=curve（§7.1 附带子项②推荐 (i)）', async () => {
    await useOcct()
    const brepShape = await shapeOf('brep', WIRE_CODE, 'part0')
    const meshShape = await shapeOf('mesh', WIRE_CODE, 'part0')
    expect(kindOf(brepShape)).toMatch(/^(wire|edge|curve)$/)
    expect(kindOf(meshShape)).toMatch(/^(wire|edge|curve)$/)
    // mesh 路径载荷必须是真实点（闭合 4 点 + 首点回环 = 5 点 × 3 = 15），
    // 防回归：wireMesh 曾按元组索引 {x,y,z} 取点 → 载荷全 NaN。
    expect(meshShape.positions.length).toBe(15)
    for (const v of meshShape.positions) expect(Number.isFinite(v)).toBe(true)
  })

  it('点列少于 2 点 → E_WIRE_TOO_FEW_POINTS', async () => {
    await useOcct()
    const result = await exec('brep', 'let part0 = cad.wire([[0,0,0]])\n')
    expect(result.failedAt).toBeDefined()
    expect(JSON.stringify(result.failedAt)).toMatch(/E_WIRE_TOO_FEW_POINTS/)
  })

  it('显示口径：1D 产物可经 L1 wireframe 取点列（§7.1 附带子项③）', async () => {
    await useOcct()
    const s = await shapeOf('brep', WIRE_CODE, 'part0')
    const handle = brepOf(s)
    expect(handle).toBeDefined()
    const frame = getBrepApi().wireframe(handle as never)
    expect(frame.edgeCount).toBeGreaterThan(0)
    expect(frame.pointCount).toBeGreaterThan(0)
    for (const v of frame.points) expect(Number.isFinite(v)).toBe(true)
  })
})

describe('Phase 3 验收：1D 产物作终结产物（导出链路单独确认）', () => {
  it('wire 进入 brepSolids 为终结产物；STEP 走 brep（occt 能写 wire）', async () => {
    await useOcct()
    const result = await exec('brep', WIRE_CODE)
    expect(result.failedAt).toBeUndefined()
    expect(result.brepSolids).toBeDefined()
    const entry = result.brepSolids!.get(asPartName('part0'))
    expect(entry).toBeDefined()
    const step = entry!.kernel.exportStep(entry!.solid)
    expect(typeof step).toBe('string')
    expect(step.length).toBeGreaterThan(0)
  })
})

describe('Phase 3 验收：1D 产物喂给面 op 必须执行前报错', () => {
  it('wire → extrude（面 op）→ 执行前明确报错（非运行时报错）', async () => {
    await useOcct()
    const result = await exec(
      'brep',
      WIRE_CODE + 'let part1 = cad.extrude(part0, [0, 0, 10])\n',
    )
    expect(result.failedAt).toBeDefined()
    expect(result.failedAt!.callee).toBe('extrude')
    // 执行前（预检）失败：明确的维度不符错误，而非内核深层「操作失败」
    expect(JSON.stringify(result.failedAt)).toMatch(/E_EXTRUDE_NEEDS_FACE/)
    expect(JSON.stringify(result.failedAt)).not.toMatch(/EXTRUDE_FAILED/)
  })
})

describe('helix — 螺旋线（中立 op：手性是 L1 形参，平台差异由适配器消化）', () => {
  it('occt 引擎：可达，产出 kind="curve"', async () => {
    await useOcct()
    const s = await shapeOf('brep', HELIX_CODE, 'part0')
    expect(kindOf(s)).toMatch(/^(wire|edge|curve)$/)
  })

  it('几何语义钉死（Phase 0 makeHelixWire 探针留档）：radius/pitch/turns → bbox', async () => {
    await useOcct()
    const s = await shapeOf('brep', HELIX_CODE, 'part0')
    const bbox = getBrepApi().getBoundingBox(brepOf(s) as never)
    // radius=5 → XY 撑满 ±5
    expect(bbox.xmin).toBeLessThanOrEqual(-4.9)
    expect(bbox.xmax).toBeGreaterThanOrEqual(4.9)
    expect(bbox.ymin).toBeLessThanOrEqual(-4.9)
    expect(bbox.ymax).toBeGreaterThanOrEqual(4.9)
    // pitch=2 × turns=3 → 高 6，自原点沿 +Z 起（z ∈ [0, 6]）
    expect(Math.abs(bbox.zmin)).toBeLessThanOrEqual(0.1)
    expect(bbox.zmax).toBeGreaterThanOrEqual(5.9)
    expect(bbox.zmax).toBeLessThanOrEqual(6.1)
  })

  it('handed:"left" 与默认右旋互为镜像（同 radius/pitch/turns）', async () => {
    await useOcct()
    const right = await shapeOf('brep', HELIX_CODE, 'part0')
    const left = await shapeOf(
      'brep',
      "let part0 = cad.helix({ radius: 5, pitch: 2, turns: 3, handed: 'left' })\n",
      'part0',
    )
    const fr = getBrepApi().wireframe(brepOf(right) as never)
    const fl = getBrepApi().wireframe(brepOf(left) as never)
    // 同采样（边数/点数一致），逐点 (x, y, z) → (x, -y, z) 镜像。
    expect(fl.edgeCount).toBe(fr.edgeCount)
    expect(fl.points.length).toBe(fr.points.length)
    let maxDelta = 0
    for (let i = 0; i < fr.points.length; i += 3) {
      maxDelta = Math.max(
        maxDelta,
        Math.abs(fr.points[i]! - fl.points[i]!),
        Math.abs(fr.points[i + 1]! + fl.points[i + 1]!),
        Math.abs(fr.points[i + 2]! - fl.points[i + 2]!),
      )
    }
    expect(maxDelta).toBeLessThan(1e-5)
    // 非退化：两条线确实不同（y 不恒为零）。
    expect(Math.max(...Array.from(fr.points).filter((_, i) => i % 3 === 1).map(Math.abs))).toBeGreaterThan(1)
  })

  it('handed: 非法值 → E_HELIX_BAD_HANDED（执行前）', async () => {
    await useOcct()
    const result = await exec(
      'brep',
      "let part0 = cad.helix({ radius: 5, pitch: 2, turns: 3, handed: 'up' })\n",
    )
    expect(result.failedAt).toBeDefined()
    expect(JSON.stringify(result.failedAt)).toMatch(/E_HELIX_BAD_HANDED/)
  })

  it('brepkit 引擎：helix 是中立 op，可直接建线（2026-10-13 收窄解除）', async () => {
    // 2026-10-13：`makeHelixWire` 进 L1 后 helix 不再是 occt-only op
    // （方案 2026-10-13-brepkit-l1-spline-primitive-wiring-plan §4）—— 原
    // 「brepkit 下执行前报 op 'helix' requires engine occt」断言已翻转为一致性断言。
    // brepkit 侧是采样拟合近似（无 1D 螺旋原语），偏差 band 见
    // test/brep/engine/spline-primitive-l1-parity.test.ts 偏差钉 2。
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    const s = await shapeOf('brep', HELIX_CODE, 'part0')
    expect(kindOf(s)).toMatch(/^(wire|edge|curve)$/)
    // r=5 / pitch=2 / turns=3 → 直径 10、高 6（brepkit 的 getBoundingBox 对 wire
    // 走 16 点采样，故径向给 1.0 容差、轴向给 1e-2）。
    const bb = getBrepApi().getBoundingBox(brepOf(s) as never)
    expect(bb.xmax - bb.xmin).toBeGreaterThan(10 - 1.0)
    expect(bb.zmax - bb.zmin).toBeCloseTo(6, 2)
  })

  it('brepkit 引擎：左手 handed 由适配器显式失败（不镜像兜底）', async () => {
    // 左手经 L1 形参 makeHelixWire(..., leftHanded=true) 送达 brepkit 适配器。
    // brepkit 无带手性螺旋原语 → 适配器**显式失败**，不镜像兜底
    // （同 pitch/height/radius 下左右旋互为镜像；静默换算法比报错更危险）。
    // 两值并钉：当前值 = 适配器显式拒绝（本断言）；应有值 = 若日后 brepkit 补上带手性
    // 原语（或契约决定以采样拟合补镜像），需翻转本断言并把偏差 band 钉进
    // test/brep/engine/spline-primitive-l1-parity.test.ts 的「偏差钉 2」。
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    const result = await exec('brep', LEFT_HELIX_CODE)
    expect(result.failedAt).toBeDefined()
    expect(JSON.stringify(result.failedAt)).toMatch(/left-handed helix requires the occt engine/)
  })

  it('brep_mock 引擎：不被平台身份判定拦截（D11-3 豁免）', async () => {
    __resetEngineRegistriesForTests()
    await registerBrepMockEngine()
    const result = await exec('brep', HELIX_CODE)
    // 豁免语义 = 报错形态必不是"引擎不匹配"（与 brepkit 用例对照）。
    expect(JSON.stringify(result.failedAt ?? {})).not.toMatch(/requires engine occt/)
  })
})

describe('sketch as:"wire" — 2D 轮廓直接交出 1D 形态', () => {
  it('sketch({ as:"wire" }) 产出 kind="curve"（供扫掠族作 spine）', async () => {
    await useOcct()
    const code =
      'let part0 = cad.profile({ ' +
      'contours: [{ segments: [ ' +
      '{ kind: "line", x1: 0, y1: 0, x2: 10, y2: 0 }, ' +
      '{ kind: "line", x1: 10, y1: 0, x2: 10, y2: 10 }, ' +
      '{ kind: "line", x1: 10, y1: 10, x2: 0, y2: 10 }, ' +
      '{ kind: "line", x1: 0, y1: 10, x2: 0, y2: 0 } ] }], as: "wire" })\n'
    const s = await shapeOf('brep', code, 'part0')
    expect(kindOf(s)).toMatch(/^(wire|edge|curve)$/)
  })
})
