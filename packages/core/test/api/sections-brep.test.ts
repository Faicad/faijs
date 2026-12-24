/**
 * @vitest-environment node
 *
 * `cad.sections` / `cad.profileFromRings` / `cad.sectionsToJson` / `cad.compareSections`
 * 验收（方案 `docs/plans/2026-12-15-section-set-api.md` §5.2 / §5.3 / §5.4 / §5.5、§9）。
 *
 * 覆盖：
 * 1. box 逐层截面：面积、环数、`areaExact`；
 * 2. 空层是数据不是错误（`levels` 超出包围盒）；
 * 3. 大坐标（超出 1000 mm 触发 A1 归一化）面积不变；
 * 4. 圆柱：面积 ≈ πr²，环数 = 1；
 * 5. `profileFromRings`：每层一张面、边数 = 点数（box 4 / resample 后 N）；
 * 6. `sectionsToJson`：三档字段、空层保留、可解析；
 * 7. `compareSections`：自比 EQUAL、错层 → missing、面积差 → DIFFERENT + worstLevel。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { configureBackends } from '../../src/runtime-state'
import { brepOf, fromBrep } from '../../src/shape'
import { solidToShape } from '../../src/brep/brep-ops'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { sections } from '../../src/api/sections/sections'
import { profileFromRings } from '../../src/api/sections/profile-from-rings'
import { sectionsToJson } from '../../src/api/sections/sections-to-json'
import { compareSections } from '../../src/api/sections/compare'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  configureBackends({
    contractVersion: 1,
    config: { brepEngineId: 'occt' },
    kernel: { brep: (await getActiveBrepEngine()).primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: {} as never,
  } as never)
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function boxShape(w = 10, d = 10, h = 10): Shape {
  const kernel = getBrepApi()
  const handle = kernel.makeBox(w, d, h)
  return fromBrep(solidToShape(kernel, handle), { solid: handle })
}

describe('cad.sections（BREP 源）', () => {
  it('box 中层面积 = w×d，一个环、四个点、面积取精确值', () => {
    const sec = sections(boxShape(), { plane: { axis: 'z' }, levels: [5] })
    expect(sec.v).toBe(1)
    expect(sec.unit).toBe('mm')
    expect(sec.tol).toBe(1e-3)
    expect(sec.plane.u).toEqual([1, 0, 0])
    expect(sec.plane.v).toEqual([0, 1, 0])
    expect(sec.levels).toHaveLength(1)
    const l = sec.levels[0]!
    expect(l.at).toBe(5)
    expect(l.area).toBeCloseTo(100, 6)
    expect(l.areaExact).toBe(true)
    expect(l.ringCount).toBe(1)
    expect(l.rings[0]!.isHole).toBe(false)
    expect(l.rings[0]!.pts).toHaveLength(4)
    // 2D 读数就是 (x, y)：box 的 XY 范围是 0..10（或 −5..5），跨度恒为 10
    const xs = l.rings[0]!.pts.map((p) => p[0])
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(10, 3)
  })

  it('levels 超出包围盒 → 空层，不抛错；层数严格等于展开数', () => {
    const sec = sections(boxShape(), { plane: { axis: 'z' }, levels: { from: -50, to: 50, count: 5 } })
    expect(sec.levels).toHaveLength(5)
    expect(sec.levels.map((l) => l.at)).toEqual([-50, -25, 0, 25, 50])
    expect(sec.levels[0]!.area).toBe(0)
    expect(sec.levels[0]!.rings).toEqual([])
    expect(sec.levels[0]!.ringCount).toBe(0)
    // 中间层有几何
    expect(sec.levels[2]!.area).toBeCloseTo(100, 6)
    expect(sec.levels[4]!.area).toBe(0)
  })

  it('圆柱：面积 ≈ πr²，环数 = 1', () => {
    const kernel = getBrepApi()
    const h = kernel.makeCylinder(5, 10)
    const cyl = fromBrep(solidToShape(kernel, h), { solid: h })
    const sec = sections(cyl, { plane: { axis: 'z' }, levels: [5] })
    expect(sec.levels[0]!.area).toBeCloseTo(Math.PI * 25, 3)
    expect(sec.levels[0]!.ringCount).toBe(1)
    // 折线离散的环面积 <= 精确面积，差距由 tol 决定（1e-3 弦高）
    expect(sec.levels[0]!.rings[0]!.area).toBeGreaterThan(Math.PI * 25 - 0.05)
  })

  it('大坐标（> 1000 mm）触发归一化后面积不变', () => {
    const kernel = getBrepApi()
    const moved = kernel.translate(kernel.makeBox(10, 10, 10), 5000, 3000, 2000)
    const shape = fromBrep(solidToShape(kernel, moved), { solid: moved })
    const sec = sections(shape, { plane: { axis: 'z' }, levels: [2005] })
    expect(sec.levels[0]!.area).toBeCloseTo(100, 4)
    expect(sec.levels[0]!.areaExact).toBe(true)
  })

  it('输入不是 BREP 形状时报 E_SECTIONS_BAD_INPUT', () => {
    const fake = { positions: new Float32Array(0), indices: new Uint32Array(0) } as unknown as Shape
    expect(() => sections(fake, { levels: [0] })).toThrow(/E_SECTIONS_BAD_INPUT/)
  })

  it('非法平面/层规格带结构化错误码', () => {
    const box = boxShape()
    expect(() => sections(box, { plane: { axis: 'z', normal: [0, 0, 1] } as never, levels: [5] })).toThrow(/E_SECTIONS_BAD_PLANE/)
    expect(() => sections(box, { levels: [] })).toThrow(/E_SECTIONS_BAD_LEVELS/)
    expect(() => sections(box, { levels: [5], autoOffset: 0 })).toThrow(/E_SECTIONS_BAD_INPUT/)
    expect(() => sections(box, { levels: [5], autoOffset: -1 })).toThrow(/E_SECTIONS_BAD_INPUT/)
  })

  it('层状态区分 empty / compared：包围盒外空层不算退化', () => {
    const sec = sections(boxShape(), { plane: { axis: 'z' }, levels: [-5, 5] })
    expect(sec.levels[0]!.status).toBe('empty')
    expect(sec.levels[0]!.diagnostics).toBeUndefined()
    expect(sec.levels[1]!.status).toBe('compared')
  })

  it('切平面退化：open-chain 附未闭合链端点与候选偏移，不冒充空层', () => {
    const kernel = getBrepApi()
    const h = kernel.makeCylinder(5, 10)
    const cyl = fromBrep(solidToShape(kernel, h), { solid: h })
    const sec = sections(cyl, { plane: { point: [5, 0, 0], normal: [1, 0, 0] }, levels: [0] })
    const l = sec.levels[0]!
    expect(l.status).toBe('degenerate')
    expect(l.area).toBe(0)
    expect(l.ringCount).toBe(0)
    expect(l.notes).toContain('open-chain')
    expect(l.diagnostics?.reason).toBe('open-chain')
    expect(l.diagnostics?.openChainCount).toBe(1)
    const chain = l.diagnostics!.openChains[0]!
    expect(chain.start[0]).toBeCloseTo(5, 6)
    expect(chain.end[0]).toBeCloseTo(5, 6)
    expect(l.diagnostics!.candidateOffsetPlanes).toEqual([
      { at: -0.001, offset: -0.001 },
      { at: 0.001, offset: 0.001 },
    ])
  })

  it('autoOffset 对退化层做 ±ε 重试，at 不变、sampledOffset 写回实际偏移', () => {
    const kernel = getBrepApi()
    const h = kernel.makeCylinder(5, 10)
    const cyl = fromBrep(solidToShape(kernel, h), { solid: h })
    const sec = sections(cyl, { plane: { point: [5, 0, 0], normal: [1, 0, 0] }, levels: [0], autoOffset: true })
    const l = sec.levels[0]!
    expect(l.at).toBe(0)
    expect(l.status).toBe('compared')
    expect(l.sampledOffset).toBe(-0.001)
    expect(l.area).toBeGreaterThan(0)
    expect(l.ringCount).toBe(1)
  })

  it('相切层（内核空交线但在包围盒内）归 degenerate；autoOffset 自定义 ε 重试成功', () => {
    const kernel = getBrepApi()
    const h = kernel.makeSphere(5)
    const sph = fromBrep(solidToShape(kernel, h), { solid: h })
    const bb = kernel.getBoundingBox(h)
    const dry = sections(sph, { plane: { axis: 'z' }, levels: [bb.zmax] })
    const dryLevel = dry.levels[0]!
    expect(dryLevel.status).toBe('degenerate')
    expect(dryLevel.diagnostics?.reason).toBe('kernel-empty')
    expect(dryLevel.area).toBe(0)
    const retried = sections(sph, { plane: { axis: 'z' }, levels: [bb.zmax], autoOffset: 0.002 })
    const rl = retried.levels[0]!
    expect(rl.status).toBe('compared')
    expect(rl.sampledOffset).toBe(-0.002)
    expect(rl.area).toBeGreaterThan(0)
  })
})

describe('cad.profileFromRings', () => {
  it('每层产出一张面，边数 = 环点数（box → 4）', () => {
    const sec = sections(boxShape(), { plane: { axis: 'z' }, levels: [2, 5, 8] })
    const profs = profileFromRings(sec)
    expect(profs).toHaveLength(3)
    const kernel = getBrepApi()
    for (const p of profs) {
      const h = brepOf(p) as BrepHandle
      expect(kernel.getSubShapes(h, 'edge')).toHaveLength(4)
      expect(kernel.getSurfaceArea(h)).toBeCloseTo(100, 6)
    }
  })

  it('resample 后边数 = 重采样点数（放样前统一点数）', () => {
    const sec = sections(boxShape(), { plane: { axis: 'z' }, levels: [5] })
    const profs = profileFromRings(sec, { resample: 12 })
    const kernel = getBrepApi()
    expect(kernel.getSubShapes(brepOf(profs[0]!) as BrepHandle, 'edge')).toHaveLength(12)
  })

  it('空层被跳过，不产出假轮廓；levels 子集只取指定层', () => {
    const sec = sections(boxShape(), { plane: { axis: 'z' }, levels: [5, 500] })
    expect(profileFromRings(sec)).toHaveLength(1)
    expect(profileFromRings(sec, { levels: [5] })).toHaveLength(1)
    expect(profileFromRings(sec, { levels: [500] })).toHaveLength(0)
  })

  it('入参不是 SectionSet 时报 E_SECTIONS_BAD_INPUT', () => {
    expect(() => profileFromRings({ levels: [] } as never)).toThrow(/E_SECTIONS_BAD_INPUT/)
  })
})

describe('cad.sectionsToJson', () => {
  const build = (): ReturnType<typeof sections> =>
    sections(boxShape(), { plane: { axis: 'z' }, levels: [5, 500] })

  it('areas 档不带环、rings 档带环、空层保留为 area 0', () => {
    const areas = JSON.parse(sectionsToJson(build(), { fields: 'areas' })) as {
      fields: string
      levels: Array<Record<string, unknown>>
    }
    expect(areas.fields).toBe('areas')
    expect(areas.levels).toHaveLength(2)
    expect(areas.levels[0]!.rings).toBeUndefined()
    expect(areas.levels[1]!.area).toBe(0)
    expect(areas.levels[1]!.ringCount).toBe(0)

    const rings = JSON.parse(sectionsToJson(build(), { fields: 'rings' })) as {
      levels: Array<Record<string, unknown>>
    }
    expect(Array.isArray(rings.levels[0]!.rings)).toBe(true)
    expect((rings.levels[0]!.rings as Array<{ parent: number }>)[0]!.parent).toBe(-1)
  })

  it('缺省 all = 带环；pretty 可读、单行更小', () => {
    const compact = sectionsToJson(build())
    const pretty = sectionsToJson(build(), { pretty: true })
    expect(compact).toContain('"rings"')
    expect(compact.includes('\n')).toBe(false)
    expect(pretty.includes('\n')).toBe(true)
  })

  it('levels 子集只导指定层；digits 可再量化', () => {
    const json = JSON.parse(sectionsToJson(build(), { levels: [5], digits: 0 })) as {
      levels: Array<{ rings: Array<{ pts: Array<[number, number]> }> }>
    }
    expect(json.levels).toHaveLength(1)
    const pts = json.levels[0]!.rings[0]!.pts
    expect(pts.every((p) => Number.isInteger(p[0]) && Number.isInteger(p[1]))).toBe(true)
  })

  it('JSON 透传层 status / sampledOffset / diagnostics', () => {
    const kernel = getBrepApi()
    const h = kernel.makeCylinder(5, 10)
    const cyl = fromBrep(solidToShape(kernel, h), { solid: h })
    const json = JSON.parse(sectionsToJson(
      sections(cyl, { plane: { point: [5, 0, 0], normal: [1, 0, 0] }, levels: [0] }),
      { fields: 'areas' },
    )) as { levels: Array<Record<string, unknown>> }
    expect(json.levels[0]!.status).toBe('degenerate')
    expect(json.levels[0]!.diagnostics).toBeDefined()
    const autoJson = JSON.parse(sectionsToJson(
      sections(cyl, { plane: { point: [5, 0, 0], normal: [1, 0, 0] }, levels: [0], autoOffset: true }),
      { fields: 'areas' },
    )) as { levels: Array<Record<string, unknown>> }
    expect(autoJson.levels[0]!.status).toBe('compared')
    expect(autoJson.levels[0]!.sampledOffset).toBe(-0.001)
  })

  it('非法 fields 报 E_SECTIONS_BAD_INPUT', () => {
    expect(() => sectionsToJson(build(), { fields: 'nope' as never })).toThrow(/E_SECTIONS_BAD_INPUT/)
  })
})

describe('cad.compareSections', () => {
  it('同一件自比 → EQUAL、积分差 0、无缺失层', () => {
    const a = sections(boxShape(), { plane: { axis: 'z' }, levels: { from: 2, to: 8, step: 2 } })
    const report = compareSections(a, a)
    expect(report.verdict).toBe('EQUAL')
    expect(report.volumeIntegralDiff).toBe(0)
    expect(report.missingInA).toEqual([])
    expect(report.missingInB).toEqual([])
    expect(report.levels).toHaveLength(4)
    expect(report.worstLevel).toBe(2)
  })

  it('尺寸不同 → DIFFERENT，worstLevel 指向误差最大层', () => {
    const a = sections(boxShape(10, 10, 10), { plane: { axis: 'z' }, levels: [2, 5, 8] })
    const b = sections(boxShape(12, 10, 10), { plane: { axis: 'z' }, levels: [2, 5, 8] })
    const report = compareSections(a, b)
    expect(report.verdict).toBe('DIFFERENT')
    expect(report.levels[0]!.areaDiff).toBeCloseTo(-20, 6)
    expect(Math.abs(report.volumeIntegralDiff)).toBeGreaterThan(0)
    expect(report.worstLevel).not.toBeNull()
  })

  it('层错位 → 只比共同层，缺失层显式列出（不静默跳过）', () => {
    const a = sections(boxShape(), { plane: { axis: 'z' }, levels: [2, 5, 8] })
    const b = sections(boxShape(), { plane: { axis: 'z' }, levels: [2, 5, 9] })
    const report = compareSections(a, b)
    expect(report.levels).toHaveLength(2)
    expect(report.missingInA).toEqual([9])
    expect(report.missingInB).toEqual([8])
  })

  it('无共同层 → UNDETERMINED', () => {
    const a = sections(boxShape(), { plane: { axis: 'z' }, levels: [2] })
    const b = sections(boxShape(), { plane: { axis: 'z' }, levels: [8] })
    const report = compareSections(a, b)
    expect(report.verdict).toBe('UNDETERMINED')
    expect(report.worstLevel).toBeNull()
  })

  it('入参不是 SectionSet 时报 E_SECTIONS_BAD_INPUT', () => {
    const a = sections(boxShape(), { plane: { axis: 'z' }, levels: [5] })
    expect(() => compareSections(a, { nope: true } as never)).toThrow(/E_SECTIONS_BAD_INPUT/)
  })
})