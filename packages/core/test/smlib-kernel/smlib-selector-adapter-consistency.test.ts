/**
 * smlib-selector-adapter-consistency — SMLib 适配器对选择器语义的跨核一致性契约
 *
 * 钉死四类已由跨核探针定位并修复的适配器差异（GOTCHA 留档）：
 * 1. 合成顶点句柄缓存：修复前每次 getSubShapes(v) 都分配新句柄，选择器二次枚举
 *    映射 owner ordinal 时 hash/isSame 失配，非空顶点选择器在 SMLib 抛 E_ENTITY_STALE。
 * 2. containsPoint：OCCT 对非 Solid（face/edge/synthetic）返回 false，修复前 SMLib 对
 *    非 Solid 抛 'only solid handles are classifiable'，导致 face owner 方向选择器报错。
 * 3. getSubShapes 自包含与空集矩阵：face→solid/shell、edge→edge/vertex、vertex→vertex
 *    与非实体 solid/shell 在 OCCT 是确定的数组，SMLib 修复前对非 Solid 抛 unsupported。
 * 4. 曲面分类：0.1.2 门面按 SmCone::IsCylinder() 识别半角 0 圆柱侧面，修复前圆柱侧面
 *    与 fillet 圆柱角面被误报为 cone（%CONE 混入圆柱、%CYLINDER 漏掉圆柱）。
 *
 * Run: npx vitest run test/smlib-kernel/smlib-selector-adapter-consistency.test.ts
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import type { SmlibPrimitives } from '../../src/smlib-kernel/smlibKernel'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { evaluateSelectorOrdinals } from '../../src/topology/selection'
import { faceN, edgeN } from '../../src/api/subshape'
import { fromBrep, fromBrepCurve } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { getActiveBrepEngineId, getActiveBrepEngine } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine } from '../../src/brep/engine/adapters/smlib'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { configureBackends, CONTRACT_VERSION } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'

const EMPTY_MESH: Shape = { positions: new Float32Array(0), indices: new Uint32Array(0) }

async function activateEngine(eng: 'occt' | 'smlib'): Promise<void> {
  __resetEngineRegistriesForTests()
  if (eng === 'occt') await registerOcctBrepEngine()
  else await registerSmlibBrepEngine()
  expect(getActiveBrepEngineId()).toBe(eng)
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: eng },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as never)
}

function bboxCenter(bb: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }): number[] {
  return [(bb.xmin + bb.xmax) / 2, (bb.ymin + bb.ymax) / 2, (bb.zmin + bb.zmax) / 2]
}

function expectPointsClose(actual: number[][], expected: number[][], tol = 1e-3): void {
  expect(actual.length).toBe(expected.length)
  const used = new Set<number>()
  for (const p of actual) {
    const idx = expected.findIndex((q, i) => !used.has(i) && Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) < tol)
    expect(idx, `expected ${JSON.stringify(p)} to match a remaining point`).toBeGreaterThanOrEqual(0)
    used.add(idx)
  }
}

describe('SMLib getSubShapes / containsPoint 自包含与空集矩阵', () => {
  let p: SmlibPrimitives
  beforeAll(async () => {
    await initOcctWasm()
    await activateEngine('smlib')
    p = (await getActiveBrepEngine()).primitives as unknown as SmlibPrimitives
  }, 120000)

  afterEach(async () => {
    await activateEngine('smlib')
  })

  it('face/edge/vertex 非实体与自包含查询与 OCCT 矩阵一致', () => {
    const box = p.makeBox(10, 20, 30)
    const boxShape = fromBrep(EMPTY_MESH, { solid: box })
    const fHandle = p.getSubShapes(box, 'face')[0]!
    const fShape = fromBrep(EMPTY_MESH, { solid: fHandle })
    const eHandle = p.getSubShapes(box, 'edge')[0]!
    const eShape = fromBrepCurve(EMPTY_MESH, { solid: eHandle })

    // face → solid / shell 为 []
    expect(p.getSubShapes(fHandle, 'solid')).toEqual([])
    expect(p.getSubShapes(fHandle, 'shell')).toEqual([])
    expect(p.getSubShapes(fHandle, 'face')).toEqual([fHandle])
    // edge → edge 自包含、edge → face / solid / shell 为 []
    expect(p.getSubShapes(eHandle, 'edge')).toEqual([eHandle])
    expect(p.getSubShapes(eHandle, 'face')).toEqual([])
    expect(p.getSubShapes(eHandle, 'solid')).toEqual([])
    expect(p.getSubShapes(eHandle, 'shell')).toEqual([])
    // edge → vertex 为两端点
    expect(p.getSubShapes(eHandle, 'vertex').length).toBe(2)

    const vHandle = p.getSubShapes(box, 'vertex')[0]!
    // vertex → vertex 自包含，其余类型为 []
    expect(p.getSubShapes(vHandle, 'vertex')).toEqual([vHandle])
    expect(p.getSubShapes(vHandle, 'edge')).toEqual([])
    expect(p.getSubShapes(vHandle, 'face')).toEqual([])
    expect(p.getSubShapes(vHandle, 'solid')).toEqual([])
    expect(p.getSubShapes(vHandle, 'shell')).toEqual([])
    expect(fromBrepCurve(EMPTY_MESH, { solid: vHandle }).positions).toBeDefined()
    void boxShape
    void fShape
    void eShape
  })

  it('containsPoint 对非 Solid 与合成句柄返回 false 而不抛错', () => {
    const box = p.makeBox(10, 20, 30)
    const center = { x: 5, y: 10, z: 15 }
    expect(p.containsPoint(box, center, 1e-9)).toBe(true)
    const fHandle = p.getSubShapes(box, 'face')[0]!
    const eHandle = p.getSubShapes(box, 'edge')[0]!
    expect(p.containsPoint(fHandle, center, 1e-9)).toBe(false)
    expect(p.containsPoint(eHandle, center, 1e-9)).toBe(false)
    const vHandle = p.getSubShapes(box, 'vertex')[0]!
    expect(p.containsPoint(vHandle, center, 1e-9)).toBe(false)
  })

  it('getSubShapes 跨多次枚举返回稳定顶点句柄', () => {
    const box = p.makeBox(10, 20, 30)
    const v1 = p.getSubShapes(box, 'vertex')
    const v2 = p.getSubShapes(box, 'vertex')
    expect(v1).toEqual(v2)
    expect(v1.length).toBe(8)
  })
})

describe('SMLib 选择器跨核一致性（非空顶点、face owner、圆柱分类）', () => {
  beforeAll(async () => {
    await initOcctWasm()
  }, 120000)

  it('box 顶点 >Z / <Z / top 非空且与 OCCT 选中的顶点坐标集合一致', async () => {
    for (const sel of ['>Z', '<Z', 'top']) {
      const runOn = async (eng: 'occt' | 'smlib') => {
        await activateEngine(eng)
        const p = (await getActiveBrepEngine()).primitives
        const b = p.makeBox(10, 20, 30)
        const shape = fromBrep(EMPTY_MESH, { solid: b })
        const k = getBrepApi()
        const { ordinals } = evaluateSelectorOrdinals(shape, 'vertex', sel)
        const verts = k.getSubShapes(b, 'vertex')
        return ordinals.map((o) => {
          const v = k.vertexPosition(verts[o]!)
          return [v.x, v.y, v.z]
        })
      }
      const occtPts = await runOn('occt')
      const smPts = await runOn('smlib')
      expect(smPts.length).toBe(4)
      expectPointsClose(smPts, occtPts)
    }
  })

  it('face Shape 作为 owner 的方向/命名视图选择器在 SMLib 不抛 containsPoint 错误且与 OCCT 一致', async () => {
    const evalSelfFace = async (eng: 'occt' | 'smlib', sel: string) => {
      await activateEngine(eng)
      const p = (await getActiveBrepEngine()).primitives
      const box = p.makeBox(10, 20, 30)
      // 遍历 box 全部 6 个面各自作为 owner，避免依赖不同内核的 face 序号顺序
      const k = getBrepApi()
      return p.getSubShapes(box, 'face').map((fh) => {
        const fs = fromBrep(EMPTY_MESH, { solid: fh })
        const { ordinals } = evaluateSelectorOrdinals(fs, 'face', sel)
        return {
          selCount: ordinals.length,
          faceCenter: bboxCenter(k.getBoundingBox(fh, false)),
          selectedCenter: ordinals.length > 0 ? bboxCenter(k.getBoundingBox(fh, false)) : null,
        }
      })
    }
    for (const sel of ['>Z', '>Z[0]', 'top', '+Z', '|Z', ''] ) {
      const o = await evalSelfFace('occt', sel)
      const s = await evalSelfFace('smlib', sel)
      // 每个面作为自包含 owner，选中与否只取决于该面自身，故按面中心匹配后 selCount 必须一致
      for (const sRow of s) {
        const match = o.find((r) => Math.hypot(r.faceCenter[0]! - sRow.faceCenter[0]!, r.faceCenter[1]! - sRow.faceCenter[1]!, r.faceCenter[2]! - sRow.faceCenter[2]!) < 1e-3)
        expect(match, `selector=${sel} face=${sRow.faceCenter}`).toBeDefined()
        expect(sRow.selCount, `selector=${sel}`).toBe(match!.selCount)
      }
    }
  })

  it('cylinder / cone / fillet 圆柱面的 %CYLINDER 与 %CONE 两核分类一致（GOTCHA: SmCone 半角 0）', async () => {
    const fixtures: [string, (p: never) => BrepHandle][] = [
      ['cylinder', (p) => (p as { makeCylinder(r: number, h: number): BrepHandle }).makeCylinder(5, 10)],
      ['cone', (p) => (p as { makeCone(a: number, b: number, h: number): BrepHandle }).makeCone(6, 2, 10)],
      ['filletBox', (p) => {
        const prim = p as { makeBox(a: number, b: number, c: number): BrepHandle; getSubShapes(h: BrepHandle, t: string): BrepHandle[]; fillet(h: BrepHandle, e: BrepHandle[], r: number): BrepHandle }
        const b = prim.makeBox(10, 20, 30)
        return prim.fillet(b, prim.getSubShapes(b, 'edge'), 1.5)
      }],
    ]
    for (const [name, build] of fixtures) {
      for (const sel of ['%CYLINDER', '%CONE', '%PLANE']) {
        const get = async (eng: 'occt' | 'smlib') => {
          await activateEngine(eng)
          const p = (await getActiveBrepEngine()).primitives
          const h = build(p as never)
          const shape = fromBrep(EMPTY_MESH, { solid: h })
          const { ordinals } = evaluateSelectorOrdinals(shape, 'face', sel)
          const faces = getBrepApi().getSubShapes(h, 'face')
          return ordinals.map((o) => ({
            center: bboxCenter(getBrepApi().getBoundingBox(faces[o]!, false)),
            areaApprox: 1,
          })).map((x) => x.center)
        }
        const o = await get('occt')
        const s = await get('smlib')
        expect(s.length, `${name} ${sel} count`).toBe(o.length)
        if (name === 'cylinder' && sel === '%CYLINDER') expect(s.length).toBe(1)
        if (name === 'cone' && sel === '%CONE') expect(s.length).toBe(1)
        if (name === 'filletBox' && sel === '%CONE') expect(s.length).toBe(0)
        expectPointsClose(s, o)
      }
    }
  })

  it('edgeN / faceN 在 SMLib 拿到的独立子 Shape 句柄合法', async () => {
    await activateEngine('smlib')
    const p = (await getActiveBrepEngine()).primitives
    const b = fromBrep(EMPTY_MESH, { solid: p.makeBox(10, 20, 30) })
    const f = faceN(b, 1)
    const e = edgeN(b, 1)
    expect(f).toBeTruthy()
    expect(e).toBeTruthy()
  })
})
