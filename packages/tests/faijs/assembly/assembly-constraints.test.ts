/**
 * 装配约束 BREP e2e（新拓扑体系：EntityRef + SelectorSpec）
 *
 * 使用真实 OCCT（beforeAll registerOcctBrepEngine）：
 * - P0①：圆柱侧壁面的当前态 EntityRef 解析几何含 axis（origin 轴点 / direction 轴向）；
 * - P0②：圆柱顶/底面圆边的 EntityRef 解析为 axis（圆心 / 平面法向 ±Z）；
 * - P1：concentric / mate 以 cad.face + SelectorSpec 或 EntityRef 表达面引用，
 *   在 .faijs 全链路（求解 → 引擎应用 → mesh 烘焙）正确。
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { registerOcctBrepEngine, entityRefOf } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { asPartName } from '@faicad/faijs/identity'
import {
  resolveEntityFaceGeometry,
  resolveSolverEntity,
  type EntityResolutionEnv,
} from '@faicad/faijs/api/assembly/entities'
import type { CadRuntime, ExecutionResult } from '@faicad/faijs/cad-runtime/runtime'
import type { BrepEngineApi } from '@faicad/faijs/brep/engine/primitives'
import type { BrepHandle } from '@faicad/faijs/brep/engine/types'
import type { Shape } from '@faicad/faijs/shape/types'
import { createEditorRuntime } from '../_support/editor-runtime'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

function envFor(kernel: BrepEngineApi, members: Record<string, Shape>): EntityResolutionEnv {
  return { kernel, memberOf: (part) => members[part] }
}

describe('P0 验收：当前态 EntityRef 几何抽取（真内核）', () => {
  let runtime: CadRuntime
  beforeEach(() => {
    runtime = createEditorRuntime(createNodePorts())
  })
  afterEach(() => {
    runtime.dispose()
  })

  it('P0①：圆柱侧壁面 EntityRef 解析含 axis（origin 轴点 / direction 轴向）', async () => {
    const code = `const part0 = cad.cylinder(10, 20, { pnt: [0, 0, 0] })`
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeUndefined()
    const kernel = result.brepChain.kernel as BrepEngineApi
    const shape = result.outputs.get(asPartName('part0')) as Shape
    expect(shape).toBeDefined()
    const solid = result.brepChain.solidCache.get(asPartName('part0')) as BrepHandle
    const faces = kernel.getSubShapes(solid, 'face')
    const sideIdx = faces.findIndex((f) => String(kernel.surfaceType(f)).toLowerCase() === 'cylinder')
    expect(sideIdx).toBeGreaterThanOrEqual(0)
    const ref = entityRefOf(shape, 'face', sideIdx)
    const geom = resolveEntityFaceGeometry(ref, envFor(kernel, { part0: shape }), asPartName('part0'))
    expect(geom.surfaceType).toBe('cylinder')
    expect(geom.axis).toBeDefined()
    expect(geom.axis!.direction[0]).toBeCloseTo(0, 9)
    expect(geom.axis!.direction[1]).toBeCloseTo(0, 9)
    expect(Math.abs(geom.axis!.direction[2])).toBeCloseTo(1, 9)
    const rPerp = Math.hypot(geom.axis!.origin[0], geom.axis!.origin[1])
    expect(rPerp).toBeLessThan(1e-6)
  })

  it('P0②：顶/底面圆边 EntityRef 解析为 axis（圆心 / ±Z）', async () => {
    const code = `const part0 = cad.cylinder(10, 20, { pnt: [0, 0, 0] })`
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeUndefined()
    const kernel = result.brepChain.kernel as BrepEngineApi
    const shape = result.outputs.get(asPartName('part0')) as Shape
    const solid = result.brepChain.solidCache.get(asPartName('part0')) as BrepHandle
    const edgeHandles = kernel.getSubShapes(solid, 'edge')
    const circles = edgeHandles
      .map((h, i) => ({ h, i }))
      .filter(({ h }) => kernel.curveType(h) === 'circle')
    expect(circles.length).toBeGreaterThanOrEqual(2)
    const env = envFor(kernel, { part0: shape })
    const axes = circles.map(({ i }) => {
      const entity = resolveSolverEntity({ part: asPartName('part0'), edge: entityRefOf(shape, 'edge', i) }, env)
      expect(entity.type).toBe('axis')
      return entity as { type: 'axis'; origin: [number, number, number]; direction: [number, number, number] }
    })
    const top = axes.find((a) => Math.abs(a.origin[2] - 20) < 1e-6)
    expect(top).toBeDefined()
    expect(top!.origin[0]).toBeCloseTo(0, 6)
    expect(top!.origin[1]).toBeCloseTo(0, 6)
    expect(Math.abs(top!.direction[2])).toBeCloseTo(1, 9)
    const bottom = axes.find((a) => Math.abs(a.origin[2]) < 1e-6)
    expect(bottom).toBeDefined()
  })
})

describe('P1 新约束类型 e2e（真内核全链路）', () => {
  let runtime: CadRuntime
  beforeEach(() => {
    runtime = createEditorRuntime(createNodePorts())
  })
  afterEach(() => {
    runtime.dispose()
  })

  function bboxOf(result: ExecutionResult, name: string): { min: [number, number, number]; max: [number, number, number] } {
    const p = result.outputs.get(asPartName(name)) as { positions?: ArrayLike<number> } | undefined
    expect(p).toBeDefined()
    const ps = p!.positions as ArrayLike<number>
    const min: [number, number, number] = [Infinity, Infinity, Infinity]
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < ps.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        const v = ps[i + c]
        if (v < min[c]) min[c] = v
        if (v > max[c]) max[c] = v
      }
    }
    return { min, max }
  }

  it('concentric：轴外圆柱面对圆柱面同轴（EntityRef 面引用）', async () => {
    const code = `
      const part0 = cad.cylinder(10, 20, { pnt: [0, 0, 0] })
      const part1 = cad.cylinder(4, 10, { pnt: [30, 0, 0] })
      const f0 = cad.face(part0, 'not top and not bottom')
      const f1 = cad.face(part1, 'not top and not bottom')
      let asm0 = cad.assembly({ name: 'A', members: [part0, part1], constraints: [
        { type: 'fixed', part: 'part0' },
        { type: 'concentric',
          a: { part: 'part0', face: f0 },
          b: { part: 'part1', face: f1 } },
      ] })
      asm0.do_assemble()
    `
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeUndefined()
    const b1 = bboxOf(result, 'part1')
    expect(b1.min[0]).toBeLessThan(0.1)
    expect(b1.max[0]).toBeGreaterThan(-0.1)
    expect(Math.abs((b1.min[0] + b1.max[0]) / 2)).toBeLessThan(0.1)
    expect(Math.abs((b1.min[1] + b1.max[1]) / 2)).toBeLessThan(0.1)
    expect(b1.min[2]).toBeCloseTo(0, 3)
    expect(b1.max[2]).toBeCloseTo(10, 3)
  })

  it('mate（SelectorSpec 面引用）：底面贴顶面', async () => {
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.box(20, 20, 20, { pnt: [30, -10, -10] })
      let asm0 = cad.assembly({ name: 'B', members: [part0, part1], constraints: [
        { type: 'fixed', part: 'part0' },
        { type: 'mate',
          a: { part: 'part0', face: { selector: { kind: 'face', selector: 'top' } } },
          b: { part: 'part1', face: { selector: { kind: 'face', selector: 'bottom' } } } },
      ] })
      asm0.do_assemble()
    `
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeUndefined()
    const b0 = bboxOf(result, 'part0')
    const b1 = bboxOf(result, 'part1')
    expect(b0.max[2]).toBeCloseTo(10, 6)
    expect(b1.min[2]).toBeCloseTo(10, 6)
    expect(b1.max[2]).toBeCloseTo(30, 6)
    expect(b1.min[0]).toBeCloseTo(-10, 6)
    expect(b1.max[0]).toBeCloseTo(10, 6)
  })

  it('mate 悬空实体：snapshot 圆柱面缺 axis → 显式报错（不静默）', async () => {
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.box(20, 20, 20, { pnt: [30, -10, -10] })
      let asm0 = cad.assembly({ name: 'C', members: [part0, part1], constraints: [
        { type: 'concentric',
          a: { part: 'part0', face: { surfaceType: 'cylinder', center: [0, 0, 0], normal: [0, 0, 1] } },
          b: { part: 'part1', face: { surfaceType: 'cylinder', center: [40, 0, 0], normal: [0, 0, 1] } } },
      ] })
      asm0.do_assemble()
    `
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeDefined()
    expect(result.failedAt?.code).toBe('E_TOPO_MESH_UNSUPPORTED')
  })
})
