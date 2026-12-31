/**
 * 当前态选择器规格测试（方案 §5 验收 1/2/3）：
 * - faijs Z-up 命名方向词（top=+Z、front=-Y 等），与上游 CadQuery 的 +Y top 明确区分；
 * - namedView 平面+外法向预过滤（与 >Z 在倾斜截面上的差异）与边/顶点极值簇语义；
 * - 优先级、整数 [k] 拒绝非整数、空候选 atom 返回空集、''/纯空白多选全集；
 * - Selection 链式映射回 owner 0 基 ordinal，items/first/nth/unique 契约与错误码顺序。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { ExecuteScriptResult } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { brepOf, solid } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { BrepHandle } from '../../src/brep/engine/types'
import { entityRefOf, sameEntityRef, subHandlesOf } from '../../src/topology/entity/ref'
import type { EntityKind, EntityRef } from '../../src/topology/entity/types'
import { evaluateSelectorOrdinals } from '../../src/topology/selection'
import { evaluateHandlesTrace } from '../../src/api/cadquery-selectors/resolve'
import { orientedFaceNormal } from '../../src/api/cadquery-selectors/entity'
import { Selection } from '../../src/api/selection'
import { faces as cadFaces, edges as cadEdges } from '../../src/api/selection-shape'
import { face as cadFace, edge as cadEdge, vertex as cadVertex, select as cadSelect } from '../../src/api/entity'
import { explainSelector } from '../../src/api/explain-selector'

function out(r: ExecuteScriptResult, name: string): Shape {
  const v = r.outputs?.get(name)
  if (v !== undefined) return v as Shape
  throw new Error(`output ${name} not found in ExecuteScriptResult`)
}

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown, `expected error ${code} to be thrown`).toBeDefined()
  expect((thrown as { code?: string }).code, `expected code ${code}, message=${String((thrown as Error)?.message)}`).toBe(code)
}

function handleOfRef(r: { shape: Shape; kind: EntityKind; ordinal: number }): BrepHandle {
  return subHandlesOf(r.shape, r.kind, 'test')[r.ordinal]!
}

function normalOfFaceRef(ref: EntityRef): { x: number; y: number; z: number } {
  const k = getBrepApi()
  return orientedFaceNormal(k, handleOfRef(ref), brepOf(ref.shape) as BrepHandle)
}

function centerOfHandle(h: BrepHandle, kind: EntityKind): { x: number; y: number; z: number } {
  const k = getBrepApi()
  if (kind === 'face') return k.surfaceCenterOfMass(h)
  if (kind === 'edge') {
    const cp = k.curveParameters(h)
    return k.curvePointAtParam(h, (cp.first + cp.last) / 2)
  }
  return k.vertexPosition(h)
}

let box: Shape
let cyl: Shape
let fused: Shape
let boxRot90: Shape

beforeAll(async () => {
  const r = await executeScript(
    [
      'let box = cad.box(MM(10), MM(20), MM(30))',
      'let cyl = cad.cylinder(MM(5), MM(10))',
      'let base = cad.box(MM(30), MM(20), MM(4))',
      'let blk = cad.rotate(cad.box(MM(4), MM(4), MM(10)), DEGREE(30), { axis: [0, 1, 0] })',
      'let blkMoved = cad.translate(blk, [6, 8, 0])',
      'let fused = cad.union(base, blkMoved)',
      'let boxRot90 = cad.rotate(box, DEGREE(90), { axis: [1, 0, 0] })',
    ].join('\n'),
    { includeOutputs: true },
  )
  expect(r.failedAt).toBeUndefined()
  box = out(r, 'box')
  cyl = out(r, 'cyl')
  fused = out(r, 'fused')
  boxRot90 = out(r, 'boxRot90')
}, 120_000)

describe('Z-up 当前态命名方向词', () => {
  it('box 六个方向词分别命中正确面与外法向', () => {
    const cases: Array<[string, { x: number; y: number; z: number }, string]> = [
      ['top', { x: 0, y: 0, z: 1 }, 'z'],
      ['bottom', { x: 0, y: 0, z: -1 }, 'z'],
      ['right', { x: 1, y: 0, z: 0 }, 'x'],
      ['left', { x: -1, y: 0, z: 0 }, 'x'],
      ['back', { x: 0, y: 1, z: 0 }, 'y'],
      ['front', { x: 0, y: -1, z: 0 }, 'y'],
    ]
    for (const [word, n, axisKey] of cases) {
      const ref = cadFace(box, word)
      expect(ref.kind).toBe('face')
      const normal = normalOfFaceRef(ref)
      expect(normal.x).toBeCloseTo(n.x, 6)
      expect(normal.y).toBeCloseTo(n.y, 6)
      expect(normal.z).toBeCloseTo(n.z, 6)
      const c = centerOfHandle(handleOfRef(ref), 'face')
      expect(c[axisKey as 'x' | 'y' | 'z']).toBeCloseTo(n[axisKey as 'x' | 'y' | 'z'] === 1 ? (axisKey === 'x' ? 10 : axisKey === 'y' ? 20 : 30) : 0, 4)
    }
  })

  it('旋转 90° 后 top 跟随当前几何 +Z，而不是原构造顶面', () => {
    const origTopCenter = centerOfHandle(handleOfRef(cadFace(box, 'top')), 'face')
    expect(origTopCenter.z).toBeCloseTo(30, 5)
    const rotatedTop = cadFace(boxRot90, 'top')
    const n = normalOfFaceRef(rotatedTop)
    expect(n.x).toBeCloseTo(0, 5)
    expect(n.y).toBeCloseTo(0, 5)
    expect(n.z).toBeCloseTo(1, 5)
    // 绕 X 转 +90°：y∈[0,20] 映射到 z'∈[0,20]，新顶面是原 back(y=20) 面，中心 z=20。
    expect(centerOfHandle(handleOfRef(rotatedTop), 'face').z).toBeCloseTo(20, 4)
  })

  it('top 要求平面+外法向对齐 +Z；与 >Z 在倾斜面更高时产生不同结果', () => {
    const topSel = cadFaces(fused, 'top')
    expect(topSel.count).toBe(1)
    const topRef = topSel.first({ kernel: 'occt' })
    const n = normalOfFaceRef(topRef)
    expect(n.x).toBeCloseTo(0, 5)
    expect(n.z).toBeCloseTo(1, 5)
    expect(centerOfHandle(handleOfRef(topRef), 'face').z).toBeCloseTo(4, 3)

    const gtSel = cadFaces(fused, '>Z')
    expect(gtSel.count).toBe(1)
    expect(gtSel.first({ kernel: 'occt' }).ordinal).not.toBe(topSel.first({ kernel: 'occt' }).ordinal)
    expect(centerOfHandle(subHandlesOf(fused, 'face', 't')[gtSel.first({ kernel: 'occt' }).ordinal]!, 'face').z).toBeGreaterThan(6)
  })

  it('边与顶点的 top/bottom/front 等价于对应轴最大簇（不做平面法向预过滤）', () => {
    expect(cadEdges(box, 'top').count).toBe(4)
    expect(cadEdges(box, 'bottom').count).toBe(4)
    // front (-Y) 极值簇：位于 y=0 的 4 条边（含 2 条沿 X、2 条沿 Z，非仅平行 Y 的边）
    expect(cadEdges(box, 'front').count).toBe(4)
    expect(cadEdges(box, 'front').items({ kernel: 'occt' }).every((r) => Math.abs(centerOfHandle(handleOfRef(r), 'edge').y) < 1e-5)).toBe(true)
    expect(cadSelect(box, { kind: 'vertex', selector: 'top' }).count).toBe(4)
    expect(cadSelect(box, { kind: 'vertex', selector: 'left' }).count).toBe(4)
    expect(cadEdges(box, 'top').items({ kernel: 'occt' }).every((r) => Math.abs(centerOfHandle(handleOfRef(r), 'edge').z - 30) < 1e-5)).toBe(true)
  })

  it('集合表达式组合与优先级：top and %PLANE / not top / top or bottom / and < or < exc < not', () => {
    expect(cadFaces(box, 'top and %PLANE').count).toBe(1)
    expect(cadFaces(box, 'not top').count).toBe(5)
    expect(cadFaces(box, 'top or bottom').count).toBe(2)
    expect(cadFaces(box, 'top or bottom exc bottom').count).toBe(1)
    expect(cadFaces(box, 'not top and %PLANE').count).toBe(5)
    // not 优先级高于 exc 高于 or 高于 and
    expect(evaluateSelectorOrdinals(box, 'face', 'not top or bottom and %PLANE').ordinals.length).toBeGreaterThan(0)
  })

  it('命名方向词大小写不敏感，AtomTrace.atom 记录小写原词', () => {
    expect(cadFace(box, 'TOP').ordinal).toBe(cadFace(box, 'top').ordinal)
    const expl = explainSelector(box, 'face', 'top')
    expect(expl.selectedCount).toBe(1)
    expect(expl.trace).toMatchObject({ op: 'atom', atom: 'top', kind: 'namedView' })
  })
})

describe('选择器语法、整数 [k]、空候选与空白规则', () => {
  it('非整数 [k] 与畸形索引抛 E_SELECTOR_BAD_INPUT；非空输入越界 [10] 抛 E_SELECTOR_BAD_INPUT', () => {
    for (const bad of ['>Z[1.5]', '>>Z[-0.25]', '>Z[]', '>Z[10]', '>Z[1.2.3]']) {
      expectCode(() => cadFaces(box, bad), 'E_SELECTOR_BAD_INPUT')
    }
    expect(cadFaces(box, '>Z[0]').count).toBe(1)
    expect(cadFaces(box, '>Z[-1]').count).toBe(1)
  })

  it('空候选上的 atom 返回空集而不抛 EmptyNthError，组合表达式正常求值', () => {
    const brep = brepOf(box) as BrepHandle
    expect(evaluateHandlesTrace(brep, 'face', [], '>Z').handles).toEqual([])
    expect(evaluateHandlesTrace(brep, 'face', [], '>Z[0]').handles).toEqual([])
    expect(evaluateHandlesTrace(brep, 'face', [], 'not >Z').handles).toEqual([])
    expect(cadFaces(box, '%CYLINDER').count).toBe(0)
    expect(cadFaces(box, '%CYLINDER and >Z').count).toBe(0)
    expect(cadFaces(box, '>Z and %CYLINDER').count).toBe(0)
  })

  it("'' 与纯空白在多选入口返回全部候选；selector 非字符串、kind 非法分别报对应码", () => {
    expect(cadFaces(box, '').count).toBe(6)
    expect(cadFaces(box, '   ').count).toBe(6)
    expect(cadEdges(box, '').count).toBe(12)
    expect(cadSelect(box, { kind: 'vertex', selector: '' }).count).toBe(8)
    expect(cadSelect(box, { kind: 'face', selector: '   ' }).count).toBe(6)
    expectCode(() => cadFaces(box, 123 as unknown as string), 'E_SELECTOR_BAD_INPUT')
    expectCode(() => cadFaces(box, null as unknown as string), 'E_SELECTOR_BAD_INPUT')
    expectCode(() => cadFaces(box, '%FOO'), 'E_SELECTOR_BAD_INPUT')
    expectCode(() => cadFaces(box, 'top and'), 'E_SELECTOR_BAD_INPUT')
    expectCode(() => cadSelect(box, { kind: 'surface' as unknown as EntityKind, selector: 'top' }), 'E_SELECTOR_BAD_KIND')
    expectCode(() => cadSelect(box, null as never), 'E_SELECTION_BAD_INPUT')
    expectCode(() => cadSelect(box, { kind: 'face' } as never), 'E_SELECTOR_BAD_INPUT')
  })

  it('错误码判定顺序：BREP → kind → selector', () => {
    const mesh = { positions: new Float32Array(9), indices: new Uint32Array(3) } as unknown as Shape
    expectCode(() => cadFaces(mesh, '%BROKEN('), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => cadSelect(box, { kind: 'bad' as unknown as EntityKind, selector: '[' }), 'E_SELECTOR_BAD_KIND')
    expectCode(() => cadFace(box, '['), 'E_SELECTOR_BAD_INPUT')
  })

  it('cad.explainSelector 0 匹配返回 selectedCount: 0 而不抛错', () => {
    const expl = explainSelector(box, 'face', '%CYLINDER')
    expect(expl.selectedCount).toBe(0)
    expect(expl.summarized).toBe(false)
    expect(expl.selected).toBeUndefined()
    expect(explainSelector(box, 'face', '%CYLINDER', undefined, { summarize: true }).selected).toEqual([])
  })
})

describe('单值 API、Selection 契约与链式 ordinal 映射', () => {
  it('cad.face/edge/vertex 单值语义：0 → E_SELECTION_EMPTY，>1 → E_SELECTION_NOT_UNIQUE', () => {
    expect(sameEntityRef(cadFace(box, 'top'), cadFace(box, '>Z'))).toBe(true)
    expectCode(() => cadFace(box, '%CYLINDER'), 'E_SELECTION_EMPTY')
    expectCode(() => cadFace(box), 'E_SELECTION_NOT_UNIQUE')
    expectCode(() => cadEdge(box, '|X'), 'E_SELECTION_NOT_UNIQUE')
    expect(cadEdge(box, '>X and >Y').kind).toBe('edge')
    expect(cadVertex(box, '>Z and >X and >Y').ordinal).toBeGreaterThanOrEqual(0)
    expectCode(() => cadVertex(box, 'top'), 'E_SELECTION_NOT_UNIQUE')
  })

  it('Selection items/first/nth/unique 边界与排序去重（位置访问须声明 { kernel: \'occt\' }）', () => {
    const occtOpt = { kernel: 'occt' } as const
    const sel = new Selection(box, 'edge', [5, 2, 5, 9], [])
    expect(sel.count).toBe(3)
    expect(sel.shape).toBe(box)
    expect(sel.items(occtOpt).map((r) => r.ordinal)).toEqual([2, 5, 9])
    expect(sel.items(occtOpt).every((r) => r.shape === box)).toBe(true)
    expect(sel.first(occtOpt).ordinal).toBe(2)
    expect(sel.nth(1, occtOpt).ordinal).toBe(5)
    expectCode(() => sel.items(), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => sel.first(), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => sel.nth(0), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => sel.nth(1.5, occtOpt), 'E_SELECTION_OUT_OF_RANGE')
    expectCode(() => sel.nth(-1, occtOpt), 'E_SELECTION_OUT_OF_RANGE')
    expectCode(() => sel.nth(3, occtOpt), 'E_SELECTION_OUT_OF_RANGE')
    expectCode(() => sel.unique(), 'E_SELECTION_NOT_UNIQUE')
    expect(cadFaces(box, 'top').unique()).toEqual(cadFace(box, 'top'))
    const empty = cadFaces(box, '%CYLINDER')
    expect(empty.count).toBe(0)
    expectCode(() => empty.first(), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => empty.first(occtOpt), 'E_SELECTION_EMPTY')
    expectCode(() => empty.unique(), 'E_SELECTION_EMPTY')
  })

  it('链式 shape.faces(sel).edges(sel) 与函数式等价且 ordinal 属于原 owner Shape', () => {
    const occtOpt = { kernel: 'occt' } as const
    const viaMethod = (box as unknown as { faces(s?: string): Selection }).faces('top').edges('|X')
    const viaCad = cadFaces(box, 'top').edges('|X')
    expect(viaMethod.count).toBe(2)
    expect(viaMethod.items(occtOpt).map((r) => r.ordinal)).toEqual(viaCad.items(occtOpt).map((r) => r.ordinal))
    for (const r of viaMethod.items(occtOpt)) {
      expect(r.shape).toBe(box)
      // ordinal 必须能在 owner Shape 的边枚举中找到对应句柄
      expect(handleOfRef(r)).toBeDefined()
    }
    const allOwnerEdges = subHandlesOf(box, 'edge', 't')
    const faceEdges = getBrepApi().getSubShapes(handleOfRef(cadFace(box, 'top')), 'edge')
    const expectedOrdinals = faceEdges.map((fh) => allOwnerEdges.findIndex((eh) => getBrepApi().isSame(eh, fh))).filter((i) => i >= 0)
    expect(cadFaces(box, 'top').edges('').items(occtOpt).map((r) => r.ordinal)).toEqual(expectedOrdinals.sort((a, b) => a - b))
  })

  it('普通多选不剔除圆柱接缝边；非 BREP 的所有入口抛 E_TOPO_MESH_UNSUPPORTED', () => {
    const cylEdges = cadEdges(cyl, '|Z')
    expect(cylEdges.count).toBeGreaterThanOrEqual(1)
    expect(entityRefOf(box, 'face', 0)).toBeDefined()
    expectCode(() => entityRefOf(box, 'face', 99), 'E_ENTITY_STALE')
    expectCode(() => entityRefOf(box, 'face', -1), 'E_ENTITY_STALE')
    expectCode(() => entityRefOf(box, 'bad' as unknown as EntityKind, 0), 'E_SELECTOR_BAD_KIND')
    const mesh = solid({ positions: new Float32Array(9), indices: new Uint32Array(3) } as never)
    expectCode(() => entityRefOf(mesh, 'face', 0), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => cadFaces(mesh), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => cadEdge(mesh, '>Z'), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => (mesh as unknown as { faces(s?: string): Selection }).faces('top'), 'E_TOPO_MESH_UNSUPPORTED')
  })
})
