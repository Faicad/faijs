/**
 * @vitest-environment node
 *
 * geom-key — 几何指纹（GeomKey）的单元与双内核实测。
 *
 * 背景（`docs/plans/2026-12-04-selector-geom-identity.md` §3.2）：role 表以
 * 内核 hash 为身份，而 smlib 的 hash 是 `ordinalHash(owner,index)`——跨 op 必变、
 * 轮末清空。GeomKey 换成「与内核无关的几何量」作身份。
 *
 * 本文件钉住三件事：
 *   A. 纯函数口径（量化稳定性、方向归一、退化过滤、同键消歧、边方向无关）；
 *   B. occt：box 的 6 面 / 12 边各自键唯一（键不是退化成同一个）；
 *   C. occt 与 smlib 对同一个 box 给出**同一组键**（跨内核可迁移的前提）。
 *
 * Run: npx vitest run packages/core/test/topology/naming/geom-key.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  __resetEngineRegistriesForTests,
  getBrepEngine,
} from '../../../src/brep/engine/registry'
import { registerOcctBrepEngine, OCCT_BREP_ENGINE_ID } from '../../../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine, SMLIB_BREP_ENGINE_ID } from '../../../src/brep/engine/adapters/smlib'
import type { BrepEngineApi } from '../../../src/brep/engine/primitives'
import {
  assignEdgeGeomKeys,
  assignFaceGeomKeys,
  edgeGeomKey,
  faceGeomKey,
  observeEdgeGeom,
  observeFaceGeom,
} from '../../../src/topology/naming/geom-key'

/** One solid's face/edge key sets under one kernel. */
interface KeySets {
  faces: string[]
  edges: string[]
}

/** Build a 40×30×20 box on the given kernel and return its face/edge keys. */
async function boxKeys(engineId: string): Promise<KeySets> {
  const engine = await getBrepEngine(engineId)
  const k: BrepEngineApi = engine.primitives
  const box = k.makeBox(40, 30, 20)
  const faceKeys = assignFaceGeomKeys(k.getSubShapes(box, 'face').map((f) => observeFaceGeom(k, f)))
  const edgeKeys = assignEdgeGeomKeys(k.getSubShapes(box, 'edge').map((e) => observeEdgeGeom(k, e)))
  return {
    faces: faceKeys.filter((s): s is string => s !== undefined).sort(),
    edges: edgeKeys.filter((s): s is string => s !== undefined).sort(),
  }
}

describe('GeomKey: pure rules', () => {
  it('A1 量化吸收 1e-9 级抖动（同一个面两次采集给同一个键）', () => {
    const a = faceGeomKey({ kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [10, 10, 10], area: 600 })
    const b = faceGeomKey({
      kind: 'face',
      surfaceType: 'plane',
      normal: [0, 0, 1.000000001],
      center: [10.000000001, 9.999999999, 10],
      area: 600.000001,
    })
    expect(a).toBeDefined()
    expect(b).toBe(a)
  })

  it('A2 方向归一：反法向给同一个键（跨内核朝向不保证一致）', () => {
    const up = faceGeomKey({ kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [0, 0, 5], area: 25 })
    const down = faceGeomKey({ kind: 'face', surfaceType: 'plane', normal: [0, 0, -1], center: [0, 0, 5], area: 25 })
    expect(down).toBe(up)
  })

  it('A3 退化面不可命名（area ≤ 1e-9 → undefined）', () => {
    expect(faceGeomKey({ kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [0, 0, 0], area: 0 })).toBeUndefined()
    expect(faceGeomKey({ kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [0, 0, 0], area: 1e-10 })).toBeUndefined()
  })

  it('A4 缺质心不可命名', () => {
    expect(faceGeomKey({ kind: 'face', surfaceType: 'plane', normal: [0, 0, 1] })).toBeUndefined()
  })

  it('A5 名字不同、几何相同：cylinder 与 cone 同族（smlib 把柱面叫 cone）', () => {
    const cyl = faceGeomKey({ kind: 'face', surfaceType: 'cylinder', axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, center: [0, 0, 10], area: 100 })
    const cone = faceGeomKey({ kind: 'face', surfaceType: 'cone', axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, center: [0, 0, 10], area: 100 })
    expect(cyl).toBeDefined()
    expect(cone).toBe(cyl)
  })

  it('A6 同键消歧：同质心、反法向的两个面（薄壁两面）得到 #0 / #1，不静默取一个', () => {
    const obs = [
      { kind: 'face' as const, surfaceType: 'plane', normal: [0, 0, 1] as [number, number, number], center: [0, 0, 5] as [number, number, number], area: 25 },
      { kind: 'face' as const, surfaceType: 'plane', normal: [0, 0, -1] as [number, number, number], center: [0, 0, 5] as [number, number, number], area: 25 },
    ]
    const keys = assignFaceGeomKeys(obs)
    expect(keys[0]).toMatch(/#0$/)
    expect(keys[1]).toMatch(/#1$/)
    // 同一个 base 键：去掉 `#k` 后两串相同
    expect(keys[0]!.slice(0, -2)).toBe(keys[1]!.slice(0, -2))
  })

  it('A7 唯键不加后缀（消歧只对重名生效）', () => {
    const keys = assignFaceGeomKeys([
      { kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [0, 0, 1], area: 4 },
      { kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [0, 0, 2], area: 4 },
    ])
    expect(keys[0]).not.toMatch(/#/)
    expect(keys[1]).not.toMatch(/#/)
  })

  it('A8 边键与枚举方向无关（首尾互换给同一个键）', () => {
    const a = edgeGeomKey({ kind: 'edge', curveType: 'line', length: 40, midpoint: [20, 0, 0], start: [0, 0, 0], end: [40, 0, 0] })
    const b = edgeGeomKey({ kind: 'edge', curveType: 'line', length: 40, midpoint: [20, 0, 0], start: [40, 0, 0], end: [0, 0, 0] })
    expect(a).toBeDefined()
    expect(b).toBe(a)
  })

  it('A9 退化边不可命名（length ≤ 1e-9 → undefined）', () => {
    expect(edgeGeomKey({ kind: 'edge', curveType: 'line', length: 0, midpoint: [0, 0, 0] })).toBeUndefined()
  })
})

describe('GeomKey: 双内核实测（同一个 box，同一组键）', () => {
  let occt: KeySets
  let smlib: KeySets

  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    occt = await boxKeys(OCCT_BREP_ENGINE_ID)
    __resetEngineRegistriesForTests()
    await registerSmlibBrepEngine()
    smlib = await boxKeys(SMLIB_BREP_ENGINE_ID)
  }, 180_000)

  afterAll(() => {
    __resetEngineRegistriesForTests()
  })

  it('B1 occt: box 6 面 / 12 边，键两两不同', () => {
    expect(occt.faces.length).toBe(6)
    expect(new Set(occt.faces).size).toBe(6)
    expect(occt.edges.length).toBe(12)
    expect(new Set(occt.edges).size).toBe(12)
  })

  it('B2 smlib: box 6 面 / 12 边，键两两不同', () => {
    expect(smlib.faces.length).toBe(6)
    expect(new Set(smlib.faces).size).toBe(6)
    expect(smlib.edges.length).toBe(12)
    expect(new Set(smlib.edges).size).toBe(12)
  })

  it('C1 两内核的面键集相同', () => {
    expect(new Set(smlib.faces)).toEqual(new Set(occt.faces))
  })

  it('C2 两内核的边键集相同', () => {
    expect(new Set(smlib.edges)).toEqual(new Set(occt.edges))
  })
})
