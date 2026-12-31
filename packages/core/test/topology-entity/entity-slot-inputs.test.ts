/**
 * 建模 op 拓扑实体槽位公共解析器 `resolveEntityInput` 与接入 op 的规格测试（方案 §2.5、§5-8）。
 *
 * 覆盖：
 * - 分派顺序（targetShape BREP 优先 → 'all' → 非空字符串 → Selection → EntityRef → 非法输入）；
 * - 各非法输入错误码：非 BREP → E_TOPO_MESH_UNSUPPORTED、number/null/普通对象/独立几何子 Shape/
 *   旧 TopoKey/FaceTopoRef → E_SELECTION_BAD_INPUT、kind 不符 → E_ENTITY_KIND_MISMATCH、
 *   空白串或槽位不支持 'all' → E_SELECTOR_BAD_INPUT、空集/纯接缝边 → E_SELECTION_EMPTY；
 * - 跨 Shape 解析：allowCrossShapeEvolution:false 直接 E_ENTITY_FOREIGN_SHAPE；
 *   允许演化时走 resolveEntity（无 lineage 抛 E_ENTITY_FOREIGN_SHAPE，有 lineage 正确映射 ordinal）；
 * - 槽位接入：shell.openFaces:[] 全封闭薄壁、fillet/chamfer EntityRef/Selection/'all'、
 *   sketchOnFace/punchHole/faceFrame 的 targetShape=params.on、upTo 的 targetShape=baseFeature ?? 宿主
 *   与非拓扑分支、fai_drill.face 法向解析。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { solid } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { EntityRef } from '../../src/topology/entity/types'
import { recordLineage } from '../../src/topology/evolution/lineage'
import type { KindEvolutionMap } from '../../src/topology/evolution/types'
import { faces as cadFaces, edges as cadEdges } from '../../src/api/selection-shape'
import { face as cadFace } from '../../src/api/entity'
import { resolveEntityInput, type EntitySlotSpec } from '../../src/api/internal/resolve-entity-inputs'
import { faceFrame } from '../../src/api/plane-frame'
import { normalizeUpToTarget, resolveUpToPlane } from '../../src/api/up-to'
import { faceNormalFrom } from '../../src/extra/ops/fai_drill'
import { edgeN, faceN } from '../../src/api/subshape'
import {
  selectFace,
  selectEdgeEntity,
  selectVertex,
  selectEntities,
  sharedEntityEdges,
  resolveEntity,
} from '../../src/api/index'
import { nthCluster, EmptyNthError } from '../../src/api/cadquery-selectors'
import type { EntityGeom } from '../../src/api/cadquery-selectors'

function out(r: Awaited<ReturnType<typeof executeScript>>, name: string): Shape {
  const v = r.outputs?.get(name)
  if (v !== undefined) return v as Shape
  throw new Error(`output ${name} not found`)
}

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown, `expected ${code} to be thrown`).toBeDefined()
  expect(
    (thrown as { code?: string }).code,
    `expected ${code}, actual message=${String((thrown as Error)?.message)}`,
  ).toBe(code)
}

let box: Shape
let otherBox: Shape
let cyl: Shape
let mesh: Shape

beforeAll(async () => {
  const r = await executeScript(
    [
      'let box = cad.box(MM(10), MM(10), MM(10))',
      'let otherBox = cad.translate(cad.box(MM(10), MM(10), MM(10)), [20, 0, 0])',
      'let cyl = cad.cylinder(MM(4), MM(10))',
    ].join('\n'),
    { includeOutputs: true },
  )
  expect(r.failedAt).toBeUndefined()
  box = out(r, 'box')
  otherBox = out(r, 'otherBox')
  cyl = out(r, 'cyl')
  mesh = solid({ positions: new Float32Array(9), indices: new Uint32Array(3) } as never)
})

function edgeSpec(overrides: Partial<EntitySlotSpec> = {}): EntitySlotSpec {
  return { name: 'test.edges', kind: 'edge', targetShape: box, ...overrides }
}

describe('EntityInput 槽位解析：分派顺序与错误码（§2.5 / §5-8）', () => {
  it('targetShape 非 BREP 优先于输入类型检查（E_TOPO_MESH_UNSUPPORTED）', () => {
    for (const badInput of [42, null, undefined, '%BROKEN(', { kind: 'face' }]) {
      expectCode(
        () => resolveEntityInput(badInput, edgeSpec({ targetShape: mesh, name: 'm.edges' })),
        'E_TOPO_MESH_UNSUPPORTED',
      )
    }
  })

  it("输入 'all' 仅在 allowAll 槽位合法，否则抛 E_SELECTOR_BAD_INPUT", () => {
    const all = resolveEntityInput('all', edgeSpec({ allowAll: true, rejectSeamOrDegenerate: true }))
    expect(all.length).toBe(12)
    expect(all.every((r) => r.shape === box && r.kind === 'edge')).toBe(true)
    expectCode(() => resolveEntityInput('all', edgeSpec({ allowAll: false })), 'E_SELECTOR_BAD_INPUT')
    expectCode(
      () => resolveEntityInput(['|Z', 'all'], edgeSpec({ name: 'shell.openFaces' })),
      'E_SELECTOR_BAD_INPUT',
    )
  })

  it("空白/空字符串在 op 槽位抛 E_SELECTOR_BAD_INPUT，而普通多选 cadEdges(shape, '') 仍返回全集", () => {
    expect(cadEdges(box, '').count).toBe(12)
    for (const s of ['', '   ', '\t\n']) {
      expectCode(() => resolveEntityInput(s, edgeSpec()), 'E_SELECTOR_BAD_INPUT')
    }
  })

  it('Selection 分支：kind 不符抛 E_ENTITY_KIND_MISMATCH；空 Selection 汇入空集判定', () => {
    const faceSel = cadFaces(box, 'top')
    expectCode(() => resolveEntityInput(faceSel, edgeSpec()), 'E_ENTITY_KIND_MISMATCH')
    const edgeSel = cadEdges(box, '|Z')
    const resolved = resolveEntityInput(edgeSel, edgeSpec())
    expect(resolved.map((r) => r.ordinal)).toEqual(edgeSel.items({ kernel: 'occt' }).map((r) => r.ordinal))
    const emptySel = cadEdges(box, '>X and <X')
    expect(emptySel.count).toBe(0)
    expectCode(() => resolveEntityInput(emptySel, edgeSpec()), 'E_SELECTION_EMPTY')
    expect(resolveEntityInput(emptySel, edgeSpec({ allowEmpty: true }))).toEqual([])
  })

  it('EntityRef 分支：kind 不符抛 E_ENTITY_KIND_MISMATCH；递归数组合并后按 ordinal 去重升序', () => {
    const faceRef = cadFace(box, 'top')
    expectCode(() => resolveEntityInput(faceRef, edgeSpec()), 'E_ENTITY_KIND_MISMATCH')
    const e2 = cadEdges(box).nth(2, { kernel: 'occt' })
    const e0 = cadEdges(box).nth(0, { kernel: 'occt' })
    const res = resolveEntityInput([[e2, e0], e2, [e0]], edgeSpec())
    expect(res.map((r) => r.ordinal)).toEqual([e0.ordinal, e2.ordinal])
    expect(res.every((r) => Object.isFrozen(r) && r.shape === box)).toBe(true)
  })

  it('非法类型统一 E_SELECTION_BAD_INPUT：number/null/boolean/function/普通对象/独立几何子 Shape/旧 TopoRef', () => {
    const legacyFaceRef = { kind: 'face', hint: { surfaceType: 'plane' } }
    const legacyTopoKey = { role: 'top', view: 'top' }
    const badInputs: unknown[] = [
      undefined, null, 1, 0, -3, true, false, () => 1,
      { foo: 1 }, legacyFaceRef, legacyTopoKey,
      edgeN(box, 1), faceN(box, 1),
      { positions: new Float32Array(9), indices: new Uint32Array(3) },
    ]
    for (const bad of badInputs) {
      expectCode(() => resolveEntityInput(bad, edgeSpec()), 'E_SELECTION_BAD_INPUT')
    }
  })

  it('空集收敛 E_SELECTION_EMPTY 且 message 含槽位名（[] 与 0 命中选择器）', () => {
    for (const emptyInput of [[], ['>X and <X'], [['>Y and <Y']]]) {
      let msg = ''
      try {
        resolveEntityInput(emptyInput, edgeSpec({ name: 'mySlot.edges' }))
      } catch (e) {
        expect((e as { code?: string }).code).toBe('E_SELECTION_EMPTY')
        msg = (e as Error).message
      }
      expect(msg).toContain('mySlot.edges')
    }
  })

  it('接缝/退化剔除：圆柱 |Z 接缝边在普通多选可见，但 fillet 口径槽位剔除后报 E_SELECTION_EMPTY', () => {
    const seamSel = cadEdges(cyl, '|Z')
    expect(seamSel.count).toBeGreaterThanOrEqual(1)
    expectCode(
      () =>
        resolveEntityInput('|Z', {
          name: 'fillet.edges',
          kind: 'edge',
          targetShape: cyl,
          allowAll: true,
          rejectSeamOrDegenerate: true,
        }),
      'E_SELECTION_EMPTY',
    )
    // fillet('all') 在圆柱上成功且不含接缝边
    const r = executeScript(
      `let c = cad.cylinder(MM(4), MM(10))\nlet f = cad.fillet(c, { edges: 'all', radius: MM(1) })`,
      { includeOutputs: true },
    )
    return r.then((res) => {
      expect(res.failedAt).toBeUndefined()
      expect(out(res, 'f')).toBeDefined()
    })
  })

  it('跨 Shape 演化开关：false 时异快照直接 E_ENTITY_FOREIGN_SHAPE；允许时无 lineage 同样 FOREIGN，有 lineage 按映射解析', async () => {
    const srcRef = cadEdges(box).nth(1, { kernel: 'occt' })
    expectCode(
      () =>
        resolveEntityInput(srcRef, {
          name: 's.edges',
          kind: 'edge',
          targetShape: otherBox,
          allowCrossShapeEvolution: false,
        }),
      'E_ENTITY_FOREIGN_SHAPE',
    )
    // 未记录 lineage 的异快照
    expectCode(() => resolveEntityInput(srcRef, edgeSpec({ targetShape: otherBox })), 'E_ENTITY_FOREIGN_SHAPE')

    // 用独立的后代 Shape 记录 lineage，避免污染共享 fixture：box --op--> derived（edge ordinal 1 -> 3）
    const lr = await executeScript('let derived = cad.translate(cad.box(MM(10), MM(10), MM(10)), [40, 0, 0])', {
      includeOutputs: true,
    })
    const r = out(lr, 'derived')
    const map = new Map<number, readonly number[]>([[srcRef.ordinal, [3]]])
    const km: KindEvolutionMap = { status: 'available', byInput: map }
    recordLineage(r, {
      op: 'mockOp',
      incoming: [
        {
          from: box,
          to: r,
          op: 'mockOp',
          inputIndex: 0,
          kindMaps: {
            face: { status: 'unavailable' },
            edge: km,
            vertex: { status: 'unavailable' },
          },
        },
      ],
      generated: { face: null, edge: null, vertex: null },
    })
    const resolved = resolveEntityInput(srcRef, edgeSpec({ targetShape: r }))
    expect(resolved.map((x) => [x.shape, x.ordinal])).toEqual([[r, 3]])
    // allowCrossShapeEvolution:false 即使有 lineage 也拒绝
    expectCode(
      () =>
        resolveEntityInput(srcRef, {
          name: 's.edges',
          kind: 'edge',
          targetShape: r,
          allowCrossShapeEvolution: false,
        }),
      'E_ENTITY_FOREIGN_SHAPE',
    )
  })
})

describe('建模 op 拓扑槽位集成（§5-8）', () => {
  it('shell.openFaces: [] 生成全封闭薄壁（不抛 E_SELECTION_EMPTY）', async () => {
    const r = await executeScript(
      `let b = cad.box(MM(10), MM(10), MM(10))\nlet s = cad.shell(b, { openFaces: [], thickness: MM(1) })`,
      { includeOutputs: true, measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    expect(out(r, 's')).toBeDefined()
  })

  it('fillet / chamfer 接受 EntityRef 与 Selection；number 与独立 Edge Shape 抛 E_SELECTION_BAD_INPUT', async () => {
    const ok = await executeScript(
      [
        'let b = cad.box(MM(10), MM(10), MM(10))',
        'let f1 = cad.fillet(b, { edges: cad.edges(b).nth(0, { kernel: "occt" }), radius: MM(1) })',
        'let f2 = cad.chamfer(b, { edges: cad.edges(b, "|Z"), type: "equal", width: MM(1) })',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(ok.failedAt).toBeUndefined()
    const bad1 = await executeScript(
      `let b = cad.box(MM(10), MM(10), MM(10))\nlet f = cad.fillet(b, { edges: 1, radius: MM(1) })`,
      {},
    )
    expect(bad1.failedAt?.code).toBe('E_SELECTION_BAD_INPUT')
    const bad2 = await executeScript(
      `let b = cad.box(MM(10), MM(10), MM(10))\nlet f = cad.chamfer(b, { edges: occt.edgeN(b, 1), width: MM(1) })`,
      {},
    )
    expect(bad2.failedAt?.code).toBe('E_SELECTION_BAD_INPUT')
  })

  it('sketchOnFace.face / punchHole.face / faceFrame.face 的 targetShape 为 params.on', async () => {
    // faceRef 属于 box，而 on 为 otherBox → 槽位在 otherBox 上解析该 ref 抛 E_ENTITY_FOREIGN_SHAPE
    const boxFaceRef = cadFace(box, 'top')
    const r1 = await executeScript(
      [
        'let b = cad.box(MM(10), MM(10), MM(10))',
        'let o = cad.translate(cad.box(MM(10), MM(10), MM(10)), [20, 0, 0])',
        'let bad = cad.punchHole({ contours: [{ segments: [{kind:"line",x1:-1,y1:-1,x2:1,y2:-1},{kind:"line",x1:1,y1:-1,x2:1,y2:1},{kind:"line",x1:1,y1:1,x2:-1,y2:1},{kind:"line",x1:-1,y1:1,x2:-1,y2:-1}] }], on: o, face: cad.face(b, "top"), height: MM(2) })',
      ].join('\n'),
      {},
    )
    expect(r1.failedAt?.code).toBe('E_ENTITY_FOREIGN_SHAPE')

    expectCode(() => faceFrame({ on: otherBox, face: boxFaceRef }), 'E_ENTITY_FOREIGN_SHAPE')
    expectCode(() => faceFrame({ on: box, face: 1 as never }), 'E_SELECTION_BAD_INPUT')

    // 合法 EntityRef + 字符串均可解析
    const ff = faceFrame({ on: box, face: boxFaceRef })
    expect(ff.origin).toBeDefined()
  })

  it('upTo 面引用分支 targetShape = baseFeature ?? 宿主，{plane} 与数值长度分支保持正常', async () => {
    const topRef = cadFace(box, 'top')
    const target = normalizeUpToTarget(topRef)
    expect(target.kind).toBe('face')
    const selTarget = normalizeUpToTarget(cadFaces(box, 'top'))
    expect(selTarget.kind).toBe('face')
    const wrapped = normalizeUpToTarget({ kind: 'face', ref: topRef })
    expect(wrapped.kind).toBe('face')
    expectCode(() => normalizeUpToTarget({ kind: 'face', ref: { shape: box, kind: 'edge', ordinal: 0 } as EntityRef }), 'E_UP_TO_BAD_TARGET')

    const k = getBrepApi()
    const plane = resolveUpToPlane(target, { kernel: k, base: box, origin: [0, 0, 0], direction: [0, 0, 1] })
    expect(Math.abs(plane.point[2] - 10)).toBeLessThan(1e-6)
    // base 与 ref.shape 不同 → targetShape 取 base → FOREIGN
    expectCode(
      () => resolveUpToPlane(target, { kernel: k, base: otherBox, origin: [0, 0, 0], direction: [0, 0, 1] }),
      'E_ENTITY_FOREIGN_SHAPE',
    )
    // 无 base 时用 ref.shape 自身为宿主
    const selfPlane = resolveUpToPlane(target, { kernel: k, origin: [0, 0, 0], direction: [0, 0, 1] })
    expect(Math.abs(selfPlane.point[2] - 10)).toBeLessThan(1e-6)

    // {plane} 分支正常解析
    const planeTarget = normalizeUpToTarget({ plane: { point: [0, 0, 4], normal: [0, 0, 1] } })
    const planeResolved = resolveUpToPlane(planeTarget, { kernel: k, origin: [0, 0, 0], direction: [0, 0, 1] })
    expect(Math.abs(planeResolved.point[2] - 4)).toBeLessThan(1e-6)
  })

  it('fai_drill.face 用 EntityRef / 唯一 Selection 解析面外法向，多命中抛 E_SELECTION_NOT_UNIQUE', () => {
    const nTop = faceNormalFrom(box, { face: cadFace(box, 'top') })
    expect(nTop[0]).toBeCloseTo(0, 6)
    expect(nTop[1]).toBeCloseTo(0, 6)
    expect(nTop[2]).toBeCloseTo(1, 6)
    expectCode(() => faceNormalFrom(box, { face: '|Z' }), 'E_SELECTION_NOT_UNIQUE')
  })
})

describe('公开 barrel 别名与 CadQuery 子路径导出（api-coverage L1）', () => {
  it('api/index 的实体查询别名与 resolveEntity 别名真实可用', () => {
    const top = selectFace(box, 'top')
    expect(top.kind).toBe('face')
    expect(selectEdgeEntity(box, '|X and >Z and >Y').kind).toBe('edge')
    expectCode(() => selectVertex(box, '>Z'), 'E_SELECTION_NOT_UNIQUE')
    expect(selectEntities(box, { kind: 'vertex', selector: '' }).count).toBe(8)

    const front = selectFace(box, 'front')
    const shared = sharedEntityEdges(top, front)
    expect(shared.count).toBe(1)
    expect(shared.unique().kind).toBe('edge')

    const same = resolveEntity(top, box, 'face')
    expect(same.shape).toBe(box)
    expect(same.ordinal).toBe(top.ordinal)
  })

  it('cadquery-selectors 的 nthCluster 聚簇索引与 EmptyNthError 异常类型', () => {
    const geomAt = (z: number): EntityGeom =>
      ({ kind: 'vertex', center: () => ({ x: 0, y: 0, z }) }) as EntityGeom
    const g0 = geomAt(0)
    const g10a = geomAt(10)
    const g10b = geomAt(10)
    const axis = { x: 0, y: 0, z: 1 }
    // GOTCHA: nthCluster 的 max=true 保持升序聚簇（最小簇在 index 0），max=false 才反转为降序。
    expect(nthCluster([g0, g10a, g10b], axis, true, 0)).toEqual([g0])
    expect(nthCluster([g0, g10a, g10b], axis, true, 1)).toEqual([g10a, g10b])
    expect(nthCluster([g0, g10a, g10b], axis, false, 0)).toEqual([g10a, g10b])
    expect(() => nthCluster([], axis, true, 0)).toThrow(EmptyNthError)
  })
})
