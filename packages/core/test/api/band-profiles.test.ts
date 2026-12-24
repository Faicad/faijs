/**
 * @vitest-environment node
 *
 * P2 验收：`cad.bandProfiles`（Python `section_profiles.py` 的 faijs 内核版本）、
 * 摘要/分页助手。验证：
 * 1. `box_boss.step`（150×120×40 底板 + R30×50 凸台，axis z）bands/radii/
 *    islands（面积、精确段、起点归一、外环 CCW / 孔环 CW）/band_checks。
 * 2. origin 局部偏移（local = world + origin）与 2D 坐标基 plane.u/v 口径。
 * 3. 面积守恒：精确段 Green 积分 = 解析面积（18000 / π·30²）。
 * 4. 参数校验错误码与无回退错误码。
 * 5. `formatBandProfilesSummary` / `sliceBandProfiles` 输出与分页边界。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerBrepkitBrepEngine } from '../../src/brep/engine/adapters/brepkit'
import { disposeBrepkit } from '../../src/brepkit-kernel/brepkitKernel'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import {
  configureBackends,
  CONTRACT_VERSION,
} from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { fromBrep } from '../../src/shape'
import { solidToShape } from '../../src/brep/brep-ops'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { bandProfiles, formatBandProfilesSummary, sliceBandProfiles } from '../../src/api/band-profiles'
import type { BandArcSegment, BandProfileSet, BandSeg } from '../../src/api/band-profiles'
import { toRadians } from '../../src/units'

const FIXTURE = resolve(__dirname, '../../../fixtures/data/step-reverse/box_boss.step')

function configureWith(primitives: unknown, id: string): void {
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: id },
    kernel: { brep: primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: {} as never,
  } as never)
}

function wrap(handle: BrepHandle): Shape {
  const kernel = getBrepApi()
  return fromBrep(solidToShape(kernel, handle), { solid: handle }) as Shape
}

/** 与 `bandProfiles` 内部 Green 公式独立复算（用于面积守恒断言）。 */
function greenArea(segs: BandSeg[]): number {
  let s = 0
  for (const seg of segs) {
    if (seg.kind !== 'arc') {
      s += 0.5 * (seg.x1 * seg.y2 - seg.x2 * seg.y1)
    } else {
      const a1 = toRadians(seg.a1)
      const a2 = toRadians(seg.a2)
      const t1 = a2
      s += 0.5 * (seg.r * seg.r * (t1 - a1) + seg.cx * seg.r * (Math.sin(t1) - Math.sin(a1)) + seg.cy * seg.r * (Math.cos(a1) - Math.cos(t1)))
    }
  }
  return s
}

function segEnd(seg: BandSeg): [number, number] {
  if (seg.kind === 'arc') return [seg.cx + seg.r * Math.cos(toRadians(seg.a2)), seg.cy + seg.r * Math.sin(toRadians(seg.a2))]
  return [seg.x2, seg.y2]
}

function segStart(seg: BandSeg): [number, number] {
  if (seg.kind === 'arc') return [seg.cx + seg.r * Math.cos(toRadians(seg.a1)), seg.cy + seg.r * Math.sin(toRadians(seg.a1))]
  return [seg.x1, seg.y1]
}

describe('occt: cad.bandProfiles on box_boss.step', () => {
  let part: Shape

  beforeAll(async () => {
    await initOcctWasm()
    const primitives = await createOcctPrimitives()
    configureWith(primitives, 'occt')
    const kernel = getBrepApi()
    const handle = kernel.importStep(readFileSync(FIXTURE, 'utf8'))
    part = wrap(handle)
  }, 120000)

  afterAll(() => {
    delete (globalThis as { __faijsBrepBackend?: unknown }).__faijsBrepBackend
  })

  it('derives radii, bands and exact island profiles (axis z)', () => {
    const bp = bandProfiles(part, { axis: 'z' })
    expect(bp.v).toBe(1)
    expect(bp.unit).toBe('mm')
    expect(bp.angleUnit).toBe('deg')
    expect(bp.axis).toBe('z')
    expect(bp.origin).toEqual([0, 0, 0])
    expect(bp.plane).toEqual({ u: [1, 0, 0], v: [0, 1, 0] })
    expect(bp.radii).toEqual([30])
    expect(bp.bands).toEqual([[0, 40], [40, 90]])
    expect(bp.warnings).toEqual([])

    // band 0：150×120 矩形
    const b0 = bp.islands['0']!
    expect(b0).toHaveLength(1)
    expect(b0[0]!.area).toBeCloseTo(18000, 6)
    expect(b0[0]!.areaExact).toBe(true)
    expect(b0[0]!.holes).toEqual([])
    expect(b0[0]!.outer).toHaveLength(4)
    expect(b0[0]!.outer.every((s) => s.kind === 'line')).toBe(true)
    expect(greenArea(b0[0]!.outer)).toBeCloseTo(18000, 6)
    // 起点归一：(u,v) 字典序最小段起点 (0,0)
    expect(segStart(b0[0]!.outer[0]!)).toEqual([0, 0])
    // 环闭合
    for (let i = 0; i < b0[0]!.outer.length; i++) {
      const a = segEnd(b0[0]!.outer[i]!)
      const b = segStart(b0[0]!.outer[(i + 1) % 4]!)
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-6)
    }

    // band 1：R30 圆（凸台），单圆弧整圆，角度为度
    const b1 = bp.islands['1']!
    expect(b1).toHaveLength(1)
    expect(b1[0]!.area).toBeCloseTo(Math.PI * 900, 6)
    expect(b1[0]!.holes).toEqual([])
    expect(b1[0]!.outer).toHaveLength(1)
    const arc = b1[0]!.outer[0] as BandArcSegment
    expect(arc.kind).toBe('arc')
    expect(arc.r).toBeCloseTo(30, 9)
    expect(arc.cx).toBeCloseTo(75, 9)
    expect(arc.cy).toBeCloseTo(60, 9)
    expect(arc.ccw).toBe(true)
    expect(Math.abs(arc.a2 - arc.a1)).toBeCloseTo(360, 9)
    expect(greenArea(b1[0]!.outer)).toBeCloseTo(Math.PI * 900, 6)

    // band_checks：两段均为恒定截面
    expect(bp.band_checks).toHaveLength(2)
    for (const ck of bp.band_checks) {
      expect(ck.method).toBe('kernel')
      expect(ck.constantCrossSection).toBe(true)
      expect(ck.areaExact).toEqual([true, true, true])
      expect(ck.reasons).toEqual([])
      expect(ck.maxRel).toBeLessThan(1e-6)
    }
    expect(bp.band_checks[0]!.areas[0]).toBeCloseTo(18000, 6)
    expect(bp.band_checks[1]!.areas[0]).toBeCloseTo(Math.PI * 900, 6)
  })

  it('honors origin offset and custom checkLevels', () => {
    const bp = bandProfiles(part, { axis: 'z', origin: [10, 20, 30], checkLevels: [0.5] })
    expect(bp.origin).toEqual([10, 20, 30])
    expect(bp.bands).toEqual([[30, 70], [70, 120]])
    // 2D 坐标 local = world + origin → 矩形平移 (10, 20)
    const b0 = bp.islands['0']!
    expect(b0[0]!.area).toBeCloseTo(18000, 6)
    expect(segStart(b0[0]!.outer[0]!)).toEqual([10, 20])
    expect(bp.band_checks).toHaveLength(2)
    expect(bp.band_checks[0]!.levels).toEqual([50])
    expect(bp.band_checks[0]!.constantCrossSection).toBe(true)
  })

  it('uses the Python AXES basis for axis y (u=+X, v=+Z)', () => {
    const bp = bandProfiles(part, { axis: 'y' })
    expect(bp.plane).toEqual({ u: [1, 0, 0], v: [0, 0, 1] })
    expect(bp.bands).toEqual([[0, 120]])
    expect(bp.radii).toEqual([])
    // 截面为底板 150×40 与穿过凸台轴的矩形 60×50 并集（两矩形在 z=40 相接）
    const isl = bp.islands['0']!
    expect(isl).toHaveLength(1)
    expect(isl[0]!.area).toBeCloseTo(150 * 40 + 60 * 50, 6)
    expect(isl[0]!.outer).toHaveLength(8)
  })

  it('rejects bad input with structured error codes', () => {
    expect(() => bandProfiles(part, { axis: 'w' as never })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => bandProfiles(part, undefined as never)).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => bandProfiles(part, { axis: 'z', origin: [1, 2] as never })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => bandProfiles(part, { axis: 'z', checkLevels: [] })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => bandProfiles(part, { axis: 'z', checkLevels: [0.5, 2] })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => bandProfiles({ positions: new Float32Array(0), indices: new Uint32Array(0) }, { axis: 'z' })).toThrow(
      /E_BAND_PROFILES_BAD_INPUT/,
    )
  })

  it('formats a concise summary and supports band/island pagination', () => {
    const bp = bandProfiles(part, { axis: 'z' })
    const txt = formatBandProfilesSummary(bp)
    expect(txt).toContain('axis=z')
    expect(txt).toContain('radii: 30')
    expect(txt).toContain('band 0 [0, 40]')
    expect(txt).toContain('check=true')
    expect(txt).toContain('island 0')

    const withSegs = formatBandProfilesSummary(bp, { maxSegments: 2, includeChecks: false, maxIslandsPerBand: 1 })
    expect(withSegs).toContain('arc(c=75')
    expect(withSegs).not.toContain('check=')

    const one = sliceBandProfiles(bp, { band: 1 })
    expect(one.bands).toEqual([[40, 90]])
    expect(Object.keys(one.islands)).toEqual(['1'])
    expect(one.band_checks).toHaveLength(1)
    expect(one.page).toEqual({ band: 1, island: null, offset: 0, limit: 20, total: 1, returned: 1, nextOffset: null })

    const island0 = sliceBandProfiles(bp, { band: 0, island: 0 })
    expect(island0.islands['0']).toHaveLength(1)
    expect(island0.page.island).toBe(0)

    const paged = sliceBandProfiles(bp, { offset: 1, limit: 1 })
    expect(paged.page.total).toBe(2)
    expect(paged.page.returned).toBe(1)
    expect(paged.page.nextOffset).toBeNull()
    expect(Object.keys(paged.islands)).toEqual(['1'])

    expect(() => sliceBandProfiles(bp, { band: 9 })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => sliceBandProfiles(bp, { island: 0 })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => sliceBandProfiles(bp, { offset: -1 })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
    expect(() => sliceBandProfiles(bp, { limit: 0 })).toThrow(/E_BAND_PROFILES_BAD_INPUT/)
  })

  it('flags a non-prismatic band as constantCrossSection=false (cone)', () => {
    const kernel = getBrepApi()
    const cone = wrap(kernel.makeCone(20, 10, 30))
    const bp = bandProfiles(cone, { axis: 'z', areaTol: 1e-4 })
    expect(bp.bands).toEqual([[0, 30]])
    const ck = bp.band_checks[0]!
    expect(ck.method).toBe('kernel')
    expect(ck.areaExact).toEqual([true, true, true])
    // 截面半径沿高度 20→10 线性收缩，面积不恒定
    expect(ck.constantCrossSection).toBe(false)
    expect(ck.reasons).toEqual([])
    expect(ck.maxRel).toBeGreaterThan(0.1)
    expect(bp.warnings.some((w) => w.includes('constantCrossSection=false'))).toBe(true)
  })

  it('reports E_BAND_PROFILES_NO_CURVE_DATA when the engine lacks curveData', () => {
    configureWith({}, 'stub')
    try {
      expect(() => bandProfiles(part, { axis: 'z' })).toThrow(/E_BAND_PROFILES_NO_CURVE_DATA/)
    } finally {
      // 恢复真实 occt 后端（同一 beforeAll 中其余用例已跑完，这里只做清理兜底）
      configureWith(getBrepApi(), 'stub')
    }
  })
})

describe('brepkit: cad.bandProfiles 子集行为', () => {
  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    configureWith((await getActiveBrepEngine()).primitives, 'brepkit')
  }, 120000)

  afterAll(() => {
    disposeBrepkit()
    delete (globalThis as { __faijsBrepBackend?: unknown }).__faijsBrepBackend
  })

  it('cylinder: radii/bands/band_checks 可算，截面段如实输出为离散 line 闭环', () => {
    const kernel = getBrepApi()
    const cyl = wrap(kernel.makeCylinder(5, 10))
    const bp = bandProfiles(cyl, { axis: 'z' })
    expect(bp.angleUnit).toBe('deg')
    expect(bp.radii).toEqual([5])
    expect(bp.bands).toEqual([[0, 10]])
    const isl = bp.islands['0']![0]!
    expect(isl.outer.length).toBeGreaterThan(8)
    for (const s of isl.outer) expect(s.kind).toBe('line')
    // brepkit sectionByPlane 对圆柱给出离散弦边：面积近似 πr²，不伪称圆弧
    expect(Math.abs(isl.area - Math.PI * 25)).toBeLessThan(0.3)
    const ck = bp.band_checks[0]!
    expect(ck.method).toBe('kernel')
    expect(ck.areas.every((a) => Math.abs(a - Math.PI * 25) < 0.3)).toBe(true)
  })
})

describe('bandProfiles type surface', () => {
  it('BandProfileSet is JSON-serializable', () => {
    const sample: BandProfileSet = {
      v: 1,
      unit: 'mm',
      angleUnit: 'deg',
      plane: { u: [1, 0, 0], v: [0, 1, 0] },
      axis: 'z',
      origin: [0, 0, 0],
      radii: [],
      bands: [],
      islands: {},
      band_checks: [],
      warnings: [],
    }
    expect(JSON.parse(JSON.stringify(sample))).toEqual(sample)
    expect(segStart({ kind: 'line', x1: 1, y1: 2, x2: 3, y2: 4 })).toEqual([1, 2])
    expect(segEnd({ kind: 'line', x1: 1, y1: 2, x2: 3, y2: 4 })).toEqual([3, 4])
  })
})