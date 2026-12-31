/**
 * EntityRef 工具、sharedEdge/sharedEdges 关系、`cad.edge` 兼容分派与 I2 快照不可变测试。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { ExecuteScriptResult } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { brepOf, ensureSlot, isShape } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { BrepHandle } from '../../src/brep/engine/types'
import {
  entityRefOf,
  isEntityRef,
  sameEntityRef,
  subHandlesOf,
} from '../../src/topology/entity/ref'
import { entityRefHandle } from '../../src/topology/entity/ref'
import { Selection } from '../../src/api/selection'
import { face as cadFace, sharedEdge, sharedEdges, select as cadSelect } from '../../src/api/entity'
import { createApiNamespace } from '../../src/api/api-namespace'
import { createPreviewExec } from '../../src/cad-runtime/preview-exec'
import { DirectExecutor } from '../../src/cad-runtime/direct-executor'
import { setPendingAssemblyTransforms, type AssemblyTransform } from '../../src/runtime-state'

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown, `expected error ${code} to be thrown`).toBeDefined()
  expect((thrown as { code?: string }).code, `message=${String((thrown as Error)?.message)}`).toBe(code)
}

function out(r: ExecuteScriptResult, name: string): Shape {
  const v = r.outputs?.get(name)
  if (v !== undefined) return v as Shape
  throw new Error(`output ${name} not found`)
}

let base: Shape

beforeAll(async () => {
  const r = await executeScript('let base = cad.box(MM(10), MM(20), MM(30))\nlet other = cad.box(MM(5), MM(5), MM(5))', { includeOutputs: true })
  expect(r.failedAt).toBeUndefined()
  base = out(r, 'base')
}, 120_000)

describe('EntityRef 数据模型', () => {
  it('entityRefOf / isEntityRef / sameEntityRef 按快照+kind+0基 ordinal 比较', () => {
    const a = entityRefOf(base, 'face', 0)
    const b = entityRefOf(base, 'face', 0)
    expect(a).not.toBe(b)
    expect(sameEntityRef(a, b)).toBe(true)
    expect(isEntityRef(a)).toBe(true)
    expect(a.shape).toBe(base)
    const c = entityRefOf(base, 'face', 1)
    expect(sameEntityRef(a, c)).toBe(false)
    expect(isEntityRef({ shape: {}, kind: 'face', ordinal: 0 })).toBe(false)
    expect(isEntityRef({ shape: base, kind: 'bad', ordinal: 0 })).toBe(false)
    expect(isEntityRef({ shape: base, kind: 'face', ordinal: 1.5 })).toBe(false)
    expect(isEntityRef(null)).toBe(false)
    expect(isEntityRef({ shape: base, kind: 'face', ordinal: -1 })).toBe(false)
    expect(getBrepApi().isSame(entityRefHandle(a), subHandlesOf(base, 'face', 't')[0]!)).toBe(true)
  })
})

describe('sharedEdge / sharedEdges', () => {
  it('front 与 right 的公共棱边为 x=10,y=0 沿 Z 的边', () => {
    const front = cadFace(base, 'front')
    const right = cadFace(base, 'right')
    const e = sharedEdge(front, right)
    expect(e.shape).toBe(base)
    expect(e.kind).toBe('edge')
    const k = getBrepApi()
    const cp = k.curveParameters(entityRefHandle(e))
    const p = k.curvePointAtParam(entityRefHandle(e), (cp.first + cp.last) / 2)
    expect(p.x).toBeCloseTo(10, 5)
    expect(p.y).toBeCloseTo(0, 5)
    expect(p.z).toBeCloseTo(15, 4)
  })

  it('sharedEdge 各错误分支：同面/无公共边 E_SELECTION_EMPTY、跨快照 FOREIGN、非 face kind 与非 EntityRef', () => {
    const front = cadFace(base, 'front')
    const top = cadFace(base, 'top')
    expectCode(() => sharedEdge(front, front), 'E_SELECTION_EMPTY')
    expectCode(() => sharedEdge(top, cadFace(base, 'bottom')), 'E_SELECTION_EMPTY')
    expectCode(() => sharedEdge(front, cadFace(otherShape, 'right')), 'E_ENTITY_FOREIGN_SHAPE')
    expectCode(() => sharedEdge(cadFace(base, 'front'), { ...front, kind: 'edge' } as never), 'E_ENTITY_KIND_MISMATCH')
    expectCode(() => sharedEdge({} as never, front), 'E_SELECTION_BAD_INPUT')
    expectCode(() => sharedEdge({ ...front, ordinal: 999 }, front), 'E_ENTITY_STALE')
  })

  let otherShape: Shape
  beforeAll(async () => {
    const r = await executeScript('let other = cad.box(MM(10), MM(20), MM(30))', { includeOutputs: true })
    otherShape = out(r, 'other')
  }, 120_000)

  it('sharedEdges 支持 EntityRef/Selection 混用，排除 a===b，可空并集返回空 Selection，空 Selection 参数报 EMPTY', () => {
    // top 与 bottom 两组面之间无公共边 → 空 Selection 不抛错
    const topBottom = sharedEdges(cadFace(base, 'top'), cadFace(base, 'bottom'))
    expect(topBottom).toBeInstanceOf(Selection)
    expect(topBottom.shape).toBe(base)
    expect(topBottom.kind).toBe('edge')
    expect(topBottom.count).toBe(0)

    // top 面 Selection 与侧面集合：公共边为 top 的 4 条周边
    const sideFaces = cadSelect(base, { kind: 'face', selector: '#Z' })
    const topShared = sharedEdges(cadFace(base, 'top'), sideFaces)
    expect(topShared.count).toBe(4)
    expect(topShared.items({ kernel: 'occt' }).every((r) => r.shape === base)).toBe(true)
    // 并集顺序升序
    const ords = topShared.items({ kernel: 'occt' }).map((r) => r.ordinal)
    expect(ords).toEqual([...ords].sort((a, b) => a - b))

    expectCode(() => sharedEdges(new Selection(base, 'face', [], []), sideFaces), 'E_SELECTION_EMPTY')
    expectCode(() => sharedEdges(cadSelect(base, { kind: 'edge', selector: '' }), cadFace(base, 'top')), 'E_ENTITY_KIND_MISMATCH')
    expectCode(() => sharedEdges(cadFace(base, 'top'), cadFace(otherShape, 'front')), 'E_ENTITY_FOREIGN_SHAPE')
  })
})

describe('cad 命名空间接线：face/edge/select/sharedEdge 与曲线 edge 兼容', () => {
  it('命名空间上 cad.face/cad.select/cad.sharedEdge 可用，cad.edge 同时支持实体查询与两顶点构造', async () => {
    const ns = createApiNamespace() as unknown as Record<string, (...args: unknown[]) => unknown>
    const f = ns.face!(base, 'top') as { kind: string }
    expect(f.kind).toBe('face')
    const shared = ns.sharedEdge!(ns.face!(base, 'front'), ns.face!(base, 'right')) as { kind: string }
    expect(shared.kind).toBe('edge')

    const r = await executeScript([
      'let b = cad.box(10, 10, 10)',
      'let t = cad.face(b, "top")',
      'let eSel = cad.edge(b, ">X and >Y")',
      'let lineE = cad.edge([0,0,0], [10,0,0])',
    ].join('\n'), { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const lineE = out(r, 'lineE')
    expect(isShape(lineE)).toBe(true)
  })
})

describe('I2 快照不可变', () => {
  it('后续 translate/rotate 产生新 Shape，旧 Shape 的 BREP 句柄与子形状 ordinal 保持不变', async () => {
    const r = await executeScript([
      'let b = cad.box(10, 20, 30)',
      'let t1 = cad.translate(b, [50, 0, 0])',
      'let r1 = cad.rotate(b, DEGREE(45), { axis: [0, 0, 1] })',
    ].join('\n'), { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const b = out(r, 'b')
    const t1 = out(r, 't1')
    const ref = cadFace(b, 'top')
    const handleBefore = brepOf(b)
    const facesBefore = subHandlesOf(b, 'face', 't').map((h) => h)
    expect(t1).not.toBe(b)
    expect(brepOf(b)).toBe(handleBefore)
    const facesAfter = subHandlesOf(b, 'face', 't')
    const k = getBrepApi()
    expect(facesAfter).toHaveLength(facesBefore.length)
    expect(facesAfter.every((h, i) => k.isSame(h, facesBefore[i]!))).toBe(true)
    expect(ref.shape).toBe(b)
  })

  it('preview-exec setSolid 不覆盖已有 Shape 的 BREP 槽位句柄', () => {
    const exec = createPreviewExec()
    const fakeOld = brepOf(base) as BrepHandle
    exec.setSolid(base, fakeOld)
    const second = 999999 as BrepHandle
    exec.setSolid(base, second)
    expect(exec.getSolid(base)).toBe(fakeOld)
  })

  it('direct-executor 装配成员变换产新 Shape 替换 children/ctx 引用，不改写旧 member 的 slot.solid', () => {
    const childBrep = brepOf(base) as BrepHandle
    const comp = { kind: 'compound', children: [base] } as unknown as Shape
    ensureSlot(comp).behavior = { kind: 'assembly', memberNames: ['base'] }
    const t: AssemblyTransform = {
      index: 0,
      quaternion: [0, 0, 0, 1],
      pivot: [0, 0, 0],
      translation: [100, 0, 0],
      rotationMatrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    }
    const exec = Object.create(DirectExecutor.prototype) as {
      ctx: Record<string, unknown>
      changedSet: Set<string>
      kinematicsOut: Map<string, unknown>
      applyPendingAssemblyTransforms(): void
    }
    exec.ctx = { partA: base }
    exec.changedSet = new Set()
    exec.kinematicsOut = new Map()
    setPendingAssemblyTransforms(comp, [t])
    exec.applyPendingAssemblyTransforms()

    const nextMember = (comp as unknown as { children: Shape[] }).children[0]!
    expect(nextMember).not.toBe(base)
    expect(isShape(nextMember)).toBe(true)
    // 旧 Shape 的 BREP 槽位完全未变
    expect(brepOf(base)).toBe(childBrep)
    expect(exec.ctx.partA).toBe(nextMember)
    expect(subHandlesOf(nextMember, 'face', 't').length).toBe(6)
  })
})
