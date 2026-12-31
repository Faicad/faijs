/**
 * selector-kernel-compat-matrix — 选择器静态 kernel 门禁与跨核一致性全量回归矩阵
 *
 * 钉住以下契约（静态 AST 门禁，不做任何运行时几何探测）：
 * - 6 个 common `%TYPE`（PLANE/CYLINDER/CONE/SPHERE/TORUS/LINE）与方向/命名视图/组合/
 *   链式/face owner 选择器在两核归一化几何集合一致。
 * - 10 个 occt-only `%TYPE` 未声明 `{ kernel: 'occt' }` 时两核均报 E_SELECTOR_KERNEL_REQUIRED；
 *   声明后 OCCT 可用、SMLib 报 E_BREP_UNSUPPORTED；common 选择器显式声明后同样限定 OCCT。
 * - `[k]` 只用合法 `>A[k]` / `<A[k]` / `>>A[k]` / `<<A[k]`，簇内投影键差 <= NTH_TOLERANCE，
 *   几何集合两核一致；torus 面质心 SMLib 当前精度包线约 2.81e-4 mm 单独标定。
 * - Selection.nth / first / items 强制 `{ kernel: 'occt' }` 且先于范围/空集检查；
 *   unique / count / explain 与内部 selectionRefsOf 消费链在 SMLib 无门禁误伤。
 * - occt.faceN / occt.edgeN / occt.vertexN 唯一脚本入口与预检状态；cad.faceN 等 E_UNKNOWN_MEMBER。
 *
 * Run: npx vitest run packages/core/test/topology/selection/selector-kernel-compat-matrix.test.ts
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { createRuntime } from '../../../src/cad-runtime/runtime'
import { analyzeEngineCompatibility } from '../../../src/cad-runtime/engine-check'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import { getActiveBrepEngineId, getActiveBrepEngine } from '../../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine } from '../../../src/brep/engine/adapters/smlib'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import type { BrepHandle } from '../../../src/brep/engine/types'
import { fromBrep, solid, brepOf, type SolidShape } from '../../../src/shape'
import type { Shape } from '../../../src/shape/types'
import { configureBackends, CONTRACT_VERSION } from '../../../src/runtime-state'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { evaluateSelectorOrdinals, requireBrepOwner } from '../../../src/topology/selection'
import {
  SELECTOR_KERNEL_OVERRIDES,
  assertSelectorKernelAllowed,
  assertSelectorKernelOptions,
  assertSelectorAstKernelAllowed,
  assertPositionalKernelOptions,
  parseSelectorForKernelCheck,
  requiredKernelForAst,
  type SelectorKernelOptions,
} from '../../../src/topology/selection/selector-kernel'
import { parseSelector, TYPE_NAMES } from '../../../src/api/cadquery-selectors/grammar'
import { NTH_TOLERANCE } from '../../../src/api/cadquery-selectors/predicates'
import { edgeGeom, faceGeom, vertexGeom } from '../../../src/api/cadquery-selectors'
import { evaluateHandlesTrace, type AtomTrace, type ExprTrace } from '../../../src/api/cadquery-selectors/resolve'
import {
  Selection,
  selectionFromOwner,
  selectFromSelection,
  explainOwnerSelection,
  selectionRefsOf,
} from '../../../src/api/selection'
import { faces as selFaces, edges as selEdges, vertices as selVertices, explainSelection } from '../../../src/api/selection-shape'
import { face as entityFace, edge as entityEdge, vertex as entityVertex, select as entitySelect, edgeEntityOrCurve, sharedEdge, sharedEdges } from '../../../src/api/entity'
import { explainSelector } from '../../../src/api/explain-selector'
import { createOcctNamespace, OCCT_NAMESPACE_METHOD_NAMES } from '../../../src/api/engine-namespaces'
import { createApiNamespace } from '../../../src/api/api-namespace'
import { cadKernelOf, CAD_KERNEL_MAP } from '../../../src/api/cad-kernel-map'
import { edgeN, faceN, vertexN } from '../../../src/api/subshape'
import {
  edgeN as apiEdgeN,
  faceN as apiFaceN,
  vertexN as apiVertexN,
  selectFace,
  selectEdgeEntity,
  selectVertex,
  selectEntities,
} from '../../../src/api/index'
import { resolveEntityInput } from '../../../src/api/internal/resolve-entity-inputs'
import SYMBOL_TABLE from '../../../src/lang/symbol-table.generated'
import type { EntityKind, SelectorSpec } from '../../../src/topology/entity/types'
import type { TopoErrorCode } from '../../../src/topology/entity/errors'

const ENGINES = ['occt', 'smlib'] as const
type EngineId = (typeof ENGINES)[number]

const EMPTY_MESH: Shape = { positions: new Float32Array(0), indices: new Uint32Array(0) }

const COMMON_TYPES = ['PLANE', 'CYLINDER', 'CONE', 'SPHERE', 'TORUS', 'LINE'] as const
const OCCT_ONLY_TYPES = Object.keys(SELECTOR_KERNEL_OVERRIDES).map((k) => k.slice('type:'.length))

async function activateEngine(eng: EngineId): Promise<void> {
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

function defaultPorts(): HostPorts {
  return { events: { emit: () => undefined } } as HostPorts
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (e) {
    return (e as { code?: TopoErrorCode }).code
  }
  return undefined
}

function expectCode(fn: () => unknown, code: string): void {
  expect(codeOf(fn), `expected error code ${code}`).toBe(code)
}

function boxShape(kernel = getBrepApi()): Shape {
  return fromBrep(EMPTY_MESH, { solid: kernel.makeBox(20, 30, 40) })
}

function pointOfHandle(h: BrepHandle, kind: EntityKind): number[] {
  if (kind === 'vertex') {
    const v = getBrepApi().vertexPosition(h)
    return [v.x, v.y, v.z]
  }
  // 面/边用精确 bbox 中心：不依赖积分质心（torus COM 包线）也不依赖整圆参数中点（接缝参数角差异）
  const bb = getBrepApi().getBoundingBox(h, false)
  return [(bb.xmin + bb.xmax) / 2, (bb.ymin + bb.ymax) / 2, (bb.zmin + bb.zmax) / 2]
}

function pointsOfHandles(handles: readonly BrepHandle[], kind: EntityKind): number[][] {
  return handles.map((h) => pointOfHandle(h, kind))
}

function expectSamePoints(actual: number[][], expected: number[][], tol = 1e-3): void {
  expect(actual.length, `point count mismatch: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`).toBe(expected.length)
  const used = new Set<number>()
  for (const p of actual) {
    const idx = expected.findIndex((q, i) => !used.has(i) && Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) < tol)
    expect(idx, `expected point ${JSON.stringify(p)} to match a remaining expected point`).toBeGreaterThanOrEqual(0)
    used.add(idx)
  }
}

function centerOfGeom(kind: EntityKind, h: BrepHandle): { x: number; y: number; z: number } {
  return kind === 'face' ? faceGeom(h).center() : kind === 'edge' ? edgeGeom(h).center() : vertexGeom(h).center()
}

function findNthAtom(trace: ExprTrace | null): AtomTrace | undefined {
  if (!trace) return undefined
  if (trace.op === 'atom') return trace.atom.startsWith('>') || trace.atom.startsWith('<') ? trace : undefined
  for (const t of trace.terms) {
    const found = findNthAtom(t)
    if (found) return found
  }
  return undefined
}

async function runScriptOn(eng: EngineId, lines: readonly string[]): Promise<{ code?: string; outputs: Map<string, unknown> }> {
  await activateEngine(eng)
  const rt = createRuntime(defaultPorts())
  const result = await rt.execute(lines.join('\n'))
  expect(getActiveBrepEngineId(), 'rt.execute must not switch the active BREP engine').toBe(eng)
  return {
    code: result.failedAt?.code,
    outputs: result.outputs as unknown as Map<string, unknown>,
  }
}

beforeAll(async () => {
  await initOcctWasm()
  await activateEngine('occt')
}, 180_000)

afterEach(async () => {
  await activateEngine('occt')
})

// ────────────────────────────────────────────────────────────────────────────
// 1. 静态覆盖守卫与 selector-kernel.ts 内部函数
// ────────────────────────────────────────────────────────────────────────────

describe('静态覆盖守卫与 selector-kernel 模块函数', () => {
  it('TYPE_NAMES 16 项恰好划分为 6 common + 10 occt-only，SELECTOR_KERNEL_OVERRIDES 键无拼错', () => {
    expect(TYPE_NAMES.size).toBe(16)
    expect(COMMON_TYPES).toHaveLength(6)
    expect(OCCT_ONLY_TYPES).toHaveLength(10)
    for (const key of Object.keys(SELECTOR_KERNEL_OVERRIDES)) {
      expect(key.startsWith('type:')).toBe(true)
      const name = key.slice('type:'.length)
      expect(TYPE_NAMES.has(name)).toBe(true)
      expect(SELECTOR_KERNEL_OVERRIDES[key as keyof typeof SELECTOR_KERNEL_OVERRIDES]).toEqual({ kernel: 'occt' })
    }
    const union = new Set<string>([...COMMON_TYPES, ...OCCT_ONLY_TYPES])
    expect(union.size).toBe(16)
    for (const t of TYPE_NAMES) {
      expect(union.has(t)).toBe(true)
      const ast = parseSelector(`%${t}`)
      expect(requiredKernelForAst(ast)).toBe(OCCT_ONLY_TYPES.includes(t) ? 'occt' : undefined)
      expect(requiredKernelForAst(parseSelector(`%${t.toLowerCase()}`))).toBe(OCCT_ONLY_TYPES.includes(t) ? 'occt' : undefined)
    }
    // compound AST 递归覆盖 not / and / or / exc
    for (const expr of ['not %BEZIER', '%PLANE or %BEZIER', '%PLANE and not %BEZIER', '%PLANE exc %CIRCLE', '(%CIRCLE and >Z) exc not %LINE']) {
      expect(requiredKernelForAst(parseSelector(expr)), expr).toBe('occt')
    }
    expect(requiredKernelForAst(parseSelector('%PLANE or >Z and not %CYLINDER'))).toBeUndefined()
  })

  it('assertSelectorKernelOptions / assertSelectorKernelAllowed / assertSelectorAstKernelAllowed / assertPositionalKernelOptions 直接契约', async () => {
    expect(assertSelectorKernelOptions(undefined)).toEqual({})
    expect(assertSelectorKernelOptions({})).toEqual({})
    expect(assertSelectorKernelOptions({ kernel: 'occt' })).toEqual({ kernel: 'occt' })
    for (const bad of [null, [], 'occt', 42, { kernel: 'smlib' }, { kernel: 1 }, { kernel: 'OCCT' }]) {
      expectCode(() => assertSelectorKernelOptions(bad), 'E_SELECTOR_BAD_INPUT')
      expectCode(() => assertPositionalKernelOptions(bad), 'E_SELECTOR_BAD_INPUT')
    }
    expectCode(() => assertPositionalKernelOptions(undefined), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => assertPositionalKernelOptions({}), 'E_SELECTOR_KERNEL_REQUIRED')

    await activateEngine('smlib')
    // 空白选择器只做 options 校验，不触发引擎白名单拒绝
    expect(() => assertSelectorKernelAllowed('   ', { kernel: 'occt' })).not.toThrow()
    expectCode(() => assertSelectorKernelAllowed('   ', { kernel: 'smlib' }), 'E_SELECTOR_BAD_INPUT')
    expectCode(() => assertSelectorKernelAllowed('%PLANE', { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => assertSelectorKernelAllowed('%BEZIER', {}), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => assertSelectorKernelAllowed('%BEZIER', { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expect(() => assertSelectorKernelAllowed('%PLANE', undefined)).not.toThrow()
    expect(() => assertSelectorKernelAllowed('%bezier', undefined)).toThrow()

    await activateEngine('occt')
    expect(() => assertSelectorKernelAllowed('%bezier', { kernel: 'occt' })).not.toThrow()
    expectCode(() => assertSelectorKernelAllowed('%BEZIER', undefined), 'E_SELECTOR_KERNEL_REQUIRED')
    const ast = parseSelector('%PLANE and %BEZIER')
    expectCode(() => assertSelectorAstKernelAllowed(ast, {}), 'E_SELECTOR_KERNEL_REQUIRED')
    expect(() => assertSelectorAstKernelAllowed(ast, { kernel: 'occt' })).not.toThrow()
    expect(parseSelectorForKernelCheck('%PLANE').op).toBe('atom')
    expectCode(() => parseSelectorForKernelCheck('+Z[0]'), 'E_SELECTOR_BAD_INPUT')
    expectCode(() => assertSelectorKernelAllowed('+Z[0]', undefined), 'E_SELECTOR_BAD_INPUT')
  })
})

// ────────────────────────────────────────────────────────────────────────────
// 2. common 选择器两核一致矩阵
// ────────────────────────────────────────────────────────────────────────────

describe('common 选择器与位置无关接口跨核一致', () => {
  it('6 个 common %TYPE 在对应夹具上两核非空且几何集合一致', async () => {
    const observed: Record<string, number[][]> = {}
    const cases: Array<{ type: string; make: (eng: EngineId) => Shape; kind: EntityKind; minCount: number }> = [
      { type: 'PLANE', make: () => boxShape(), kind: 'face', minCount: 6 },
      { type: 'CYLINDER', make: () => fromBrep(EMPTY_MESH, { solid: getBrepApi().makeCylinder(5, 10) }), kind: 'face', minCount: 1 },
      { type: 'CONE', make: () => fromBrep(EMPTY_MESH, { solid: getBrepApi().makeCone(6, 2, 12) }), kind: 'face', minCount: 1 },
      { type: 'SPHERE', make: () => fromBrep(EMPTY_MESH, { solid: getBrepApi().makeSphere(8) }), kind: 'face', minCount: 1 },
      { type: 'TORUS', make: () => fromBrep(EMPTY_MESH, { solid: getBrepApi().makeTorus(20, 5) }), kind: 'face', minCount: 1 },
      { type: 'LINE', make: () => boxShape(), kind: 'edge', minCount: 12 },
    ]
    for (const c of cases) {
      for (const eng of ENGINES) {
        await activateEngine(eng)
        const shape = c.make(eng)
        const res = evaluateSelectorOrdinals(shape, c.kind, `%${c.type}`)
        expect(res.ordinals.length, `${eng} %${c.type}`).toBeGreaterThanOrEqual(c.minCount)
        const all = getBrepApi().getSubShapes(requireBrepOwner(shape, 'test'), c.kind)
        observed[`${c.type}:${eng}`] = pointsOfHandles(res.ordinals.map((o) => all[o]!), c.kind)
        // 同时覆盖 evaluateHandlesTrace 第 5 参（显式 AST）与字符串路径结果一致
        const viaAst = evaluateHandlesTrace(requireBrepOwner(shape, 'test'), c.kind, all, `%${c.type}`, parseSelector(`%${c.type}`))
        expect(viaAst.handles.length).toBe(res.ordinals.length)
      }
      expectSamePoints(observed[`${c.type}:occt`]!, observed[`${c.type}:smlib`]!)
    }
  })

  it('cylinder 与 fillet 圆柱侧面在 SMLib 为 %CYLINDER 而非 %CONE', async () => {
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const k = getBrepApi()
      const cyl = fromBrep(EMPTY_MESH, { solid: k.makeCylinder(5, 10) })
      expect(evaluateSelectorOrdinals(cyl, 'face', '%CYLINDER').ordinals).toHaveLength(1)
      expect(evaluateSelectorOrdinals(cyl, 'face', '%CONE').ordinals).toHaveLength(0)
      const b = k.makeBox(20, 30, 20)
      const vert = k.getSubShapes(b, 'edge').filter((h) => {
        const p0 = k.curvePointAtParam(h, k.curveParameters(h).first)
        const p1 = k.curvePointAtParam(h, k.curveParameters(h).last)
        return Math.abs(p1.z - p0.z) > 15
      })
      const fb = fromBrep(EMPTY_MESH, { solid: k.fillet(b, vert, 2) })
      expect(evaluateSelectorOrdinals(fb, 'face', '%CYLINDER').ordinals.length).toBe(4)
      expect(evaluateSelectorOrdinals(fb, 'face', '%CONE').ordinals).toHaveLength(0)
    }
  })

  it('方向 / 命名视图 / 组合 / 链式 / face owner / explainSelector / sharedEdges 两核一致', async () => {
    const faceSelectors: Array<{ sel: string; expectNonEmpty?: boolean; exactCount?: number }> = [
      { sel: '>Z', exactCount: 1 },
      { sel: '<Z', exactCount: 1 },
      { sel: 'top', exactCount: 1 },
      { sel: 'bottom', exactCount: 1 },
      { sel: '|Z', exactCount: 2 },
      { sel: '>Z and %PLANE', exactCount: 1 },
      { sel: 'not %PLANE' },
      { sel: '>X or >Y', exactCount: 2 },
      { sel: '%PLANE exc >Z' },
      { sel: '', exactCount: 6 },
    ]
    const results: Record<string, { count: number; pts: number[][] }> = {}
    const faceOwnerRows: Record<string, Array<{ center: number[]; pts: number[][] }>> = {}
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const k = getBrepApi()
      const box = boxShape(k)
      const owner = requireBrepOwner(box, 'test')
      const allFaces = k.getSubShapes(owner, 'face')
      for (const f of faceSelectors) {
        const res = evaluateSelectorOrdinals(box, 'face', f.sel)
        if (f.exactCount !== undefined) expect(res.ordinals.length, `${eng} "${f.sel}"`).toBe(f.exactCount)
        if (f.expectNonEmpty !== false && f.sel !== 'not %PLANE') expect(res.ordinals.length, `${eng} "${f.sel}"`).toBeGreaterThan(0)
        results[`${eng}:${f.sel}`] = { count: res.ordinals.length, pts: pointsOfHandles(res.ordinals.map((o) => allFaces[o]!), 'face') }
      }

      // 链式 Selection.faces / edges / vertices 第 2 参 options 与几何一致性
      const topSel = selFaces(box, '>Z')
      const chainEdges = selEdges(topSel, '|X')
      expect(chainEdges.count).toBe(2)
      if (eng === 'occt') {
        expect(topSel.edges('|X', { kernel: 'occt' }).count).toBe(2)
      } else {
        expectCode(() => topSel.edges('|X', { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
      }

      // face owner 选择器：按几何 bbox 中心匹配对应的面（不能按枚举序号 [0]，两核枚举序不同），
      // 对每个面作为非 solid owner 做子边方向选择与自身选择
      const faceCenters = allFaces.map((fh) => {
        const bb = k.getBoundingBox(fh, false)
        return [(bb.xmin + bb.xmax) / 2, (bb.ymin + bb.ymax) / 2, (bb.zmin + bb.zmax) / 2]
      })
      faceOwnerRows[eng] = allFaces.map((faceHandle, i) => {
        const faceOwner = fromBrep(EMPTY_MESH, { solid: faceHandle })
        const faceEdges = evaluateSelectorOrdinals(faceOwner, 'edge', '>X')
        const selfFaces = selFaces(faceOwner, '%PLANE')
        expect(selfFaces.count).toBe(1)
        return { center: faceCenters[i]!, pts: pointsOfHandles(faceEdges.step.handles, 'edge') }
      })

      // explainSelector 与 explainSelection 在无位置门禁下工作
      const exp = explainSelector(box, 'face', '>Z', undefined, { summarize: true })
      expect(exp.selected!.length).toBe(1)
      expect(explainSelection(topSel, { summarize: true }).selected!.length).toBe(1)
      expect(topSel.explain({ summarize: true }).selected!.length).toBe(1)

      // Selection 上的公共成员快照：位置读取方法恰为 nth / first / items，且无迭代器
      const protoNames = Object.getOwnPropertyNames(Selection.prototype)
      for (const m of ['nth', 'first', 'items', 'unique', 'count', 'explain', 'faces', 'edges', 'vertices']) {
        expect(protoNames).toContain(m)
      }
      expect((Selection.prototype as unknown as Record<symbol, unknown>)[Symbol.iterator]).toBeUndefined()
    }
    for (const f of faceSelectors) {
      expectSamePoints(results[`occt:${f.sel}`]!.pts, results[`smlib:${f.sel}`]!.pts)
    }
    expect(faceOwnerRows.occt).toHaveLength(6)
    for (const row of faceOwnerRows.smlib) {
      const match = faceOwnerRows.occt.find((o) => Math.hypot(o.center[0] - row.center[0], o.center[1] - row.center[1], o.center[2] - row.center[2]) < 1e-3)
      expect(match).toBeDefined()
      expectSamePoints(row.pts, match!.pts)
    }

    // chainEdges 几何跨核对比
    const chainPts: Record<string, number[][]> = {}
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const box = boxShape()
      chainPts[eng] = pointsOfHandles(requireChainHandles(selEdges(selFaces(box, '>Z'), '|X')), 'edge')
    }
    expectSamePoints(chainPts.occt!, chainPts.smlib!)

    // vertices 上用方向选择器（vertex 非 direction candidate）两核均为 0 命中
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const box = boxShape()
      expect(selVertices(box, '>Z[0]').count).toBe(0)
      expect(selVertices(box, '>Z').count).toBe(4)
      // 顶点非空方向无关选择器（全选与 |Z 垂直/平行于顶点的投影）两核一致
      expect(selVertices(box, '').count).toBe(8)
    }

    // 顶点 >Z 极值选择（minmax 不走 direction candidate 预过滤）两核一致
    const vPts: Record<string, number[][]> = {}
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const box = boxShape()
      const r = evaluateSelectorOrdinals(box, 'vertex', '>Z')
      expect(r.ordinals.length).toBe(4)
      vPts[eng] = pointsOfHandles(r.step.handles, 'vertex')
    }
    expectSamePoints(vPts.occt!, vPts.smlib!)
  })
})

function requireChainHandles(sel: Selection): BrepHandle[] {
  const all = getBrepApi().getSubShapes(requireBrepOwner(sel.shape, 'chain'), sel.kind)
  return selectionRefsOf(sel).map((r) => all[r.ordinal]!)
}

// ────────────────────────────────────────────────────────────────────────────
// 3. `[k]` 合法语法矩阵与数值包线标定
// ────────────────────────────────────────────────────────────────────────────

describe('[k] 簇选择合法语法矩阵与数值包线', () => {
  it('语法负向：+A[k] / -A[k] / |A[k] / #A[k] 在 parseSelector 抛 SyntaxError，在入口报 E_SELECTOR_BAD_INPUT', async () => {
    for (const s of ['+Z[0]', '-Z[0]', '|Z[0]', '#Z[0]']) {
      expect(() => parseSelector(s)).toThrow(SyntaxError)
      for (const eng of ENGINES) {
        await activateEngine(eng)
        const box = boxShape()
        expectCode(() => selFaces(box, s), 'E_SELECTOR_BAD_INPUT')
        const r = await runScriptOn(eng, ['let b = cad.box(20, 30, 40)', `let f = cad.faces(b, '${s}')`])
        expect(r.code).toBe('E_SELECTOR_BAD_INPUT')
      }
    }
  })

  it('box / cylinder / cone / sphere / torus / filletBox 的合法 [k] 组合两核几何集合一致且簇内键差 <= NTH_TOLERANCE', async () => {
    const selectors = ['>Z[0]', '>Z[-1]', '<Z[0]', '>>Z[0]', '<<Z[0]']
    const kinds: EntityKind[] = ['face', 'edge', 'vertex']

    for (const eng of ENGINES) {
      await activateEngine(eng)
      const k = getBrepApi()
      const b = k.makeBox(20, 30, 40)
      // filletBox：4 条 |Z 竖边倒圆角（两核均产生 6 平面 + 4 圆柱面 = 10 面），先核对候选面划分一致
      const vertEdges = k.getSubShapes(b, 'edge').filter((h) => {
        const p0 = k.curvePointAtParam(h, k.curveParameters(h).first)
        const p1 = k.curvePointAtParam(h, k.curveParameters(h).last)
        return Math.abs(p1.z - p0.z) > 30
      })
      expect(vertEdges.length).toBe(4)
      const filleted = k.fillet(b, vertEdges, 2)
      const filletFaces = k.getSubShapes(filleted, 'face')
      expect(filletFaces.length, `${eng} fillet fixture face partition`).toBe(10)

      // 钉住球面候选边拓扑差异事实：OCCT 含 2 条退化极点边共 3 条，SMLib 仅 1 条接缝边
      expect(k.getSubShapes(fixturesSphereHandle(k), 'edge')).toHaveLength(eng === 'occt' ? 3 : 1)
      const fixtures: Record<string, Shape> = {
        box: fromBrep(EMPTY_MESH, { solid: b }),
        cylinder: fromBrep(EMPTY_MESH, { solid: k.makeCylinder(5, 12) }),
        cone: fromBrep(EMPTY_MESH, { solid: k.makeCone(6, 3, 12) }),
        sphere: fromBrep(EMPTY_MESH, { solid: k.makeSphere(8) }),
        torus: fromBrep(EMPTY_MESH, { solid: k.makeTorus(20, 5) }),
        filletBox: fromBrep(EMPTY_MESH, { solid: filleted }),
      }
      for (const [fname, shape] of Object.entries(fixtures)) {
        for (const kind of kinds) {
          for (const sel of selectors) {
            const r = evaluateSelectorOrdinals(shape, kind, sel)
            // 非空选择断言簇内投影键极差 <= NTH_TOLERANCE
            if (r.step.handles.length > 0) {
              const desc = parseSelector(sel)
              if (desc.op !== 'atom' || (desc.desc.kind !== 'minmaxNth' && desc.desc.kind !== 'centerNth')) {
                throw new Error(`expected nth atom for ${sel}`)
              }
              const axis = desc.desc.vec
              const alen = Math.hypot(axis.x, axis.y, axis.z) || 1
              const keys = r.step.handles.map((h) => {
                const c = centerOfGeom(kind, h)
                return (c.x * axis.x + c.y * axis.y + c.z * axis.z) / alen
              })
              const spread = Math.max(...keys) - Math.min(...keys)
              expect(spread, `${eng} ${fname} ${kind} ${sel} cluster spread`).toBeLessThanOrEqual(NTH_TOLERANCE + 1e-9)
            }
            // 记录几何点集供跨核比对
            nthResults[`${eng}|${fname}|${kind}|${sel}`] = pointsOfHandles(r.step.handles, kind)
          }
        }
      }
      // box 面方向簇极值非空钉住
      expect(evaluateSelectorOrdinals(fixtures['box']!, 'face', '>Z[0]').ordinals.length).toBe(1)
      expect(evaluateSelectorOrdinals(fixtures['box']!, 'face', '>Z[-1]').ordinals.length).toBe(1)
      expect(evaluateSelectorOrdinals(fixtures['box']!, 'face', '<Z[0]').ordinals.length).toBe(1)
      expect(evaluateSelectorOrdinals(fixtures['box']!, 'face', '>>Z[0]').ordinals.length).toBe(1)
      expect(evaluateSelectorOrdinals(fixtures['box']!, 'face', '<<Z[0]').ordinals.length).toBe(1)
    }

    const fixtureNames = ['box', 'cylinder', 'cone', 'sphere', 'torus', 'filletBox']
    for (const fname of fixtureNames) {
      for (const kind of kinds) {
        for (const sel of selectors) {
          const a = nthResults[`occt|${fname}|${kind}|${sel}`]!
          const b = nthResults[`smlib|${fname}|${kind}|${sel}`]!
          if (fname === 'sphere' && kind === 'edge' && (sel === '>>Z[0]' || sel === '<<Z[0]')) {
            // 输入拓扑候选集两核已知不同：OCCT sphere 枚举 2 条零长极点退化边 + 1 条经线接缝边，
            // SMLib 只枚举 1 条接缝边；>>Z[0] / <<Z[0]（无方向预过滤）在 OCCT 命中极点退化边而 SMLib 无此候选。
            // 此处显式钉住该候选差异下的各自极值结果，不对输入拓扑不同的组合做「集合恒等」假断言。
            expectSamePoints(a, sel === '>>Z[0]' ? [[0, 0, -8]] : [[0, 0, 8]], 1e-3)
            expect(b.length).toBe(1)
            continue
          }
          expect(a.length, `${fname}|${kind}|${sel} count occt=${a.length} smlib=${b.length}`).toBe(b.length)
          try {
            expectSamePoints(a, b)
          } catch (err) {
            throw new Error(`[k] mismatch on ${fname}|${kind}|${sel}: ${(err as Error).message}`, { cause: err })
          }
          if (fname === 'box' && kind === 'face') expect(a.length).toBeGreaterThan(0)
          if (fname === 'torus' && kind === 'face' && (sel === '>>Z[0]' || sel === '<<Z[0]')) expect(a.length).toBe(1)
        }
      }
    }
  })

  it('torus 面质心数值包线标定：OCCT < 1e-9，SMLib 当前约 2.81e-4 mm 且上界 3e-3 mm（包线随精度改善收紧）', async () => {
    let occtKey = 0
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const k = getBrepApi()
      const t = k.makeTorus(20, 5)
      const tShape = fromBrep(EMPTY_MESH, { solid: t })
      const faces = k.getSubShapes(t, 'face')
      expect(faces).toHaveLength(1)
      const com = k.surfaceCenterOfMass(faces[0]!)
      const dist = Math.hypot(com.x, com.y, com.z)
      if (eng === 'occt') {
        expect(dist).toBeLessThan(1e-9)
      } else {
        // 当前 smlib-wasm@0.1.2 实测 COM ≈ (-2.324e-4, 9.867e-5, 1.228e-4)，模长约 2.81e-4 mm，
        // 由 SmApiFaceComputeCentroid 精度钳制（[1e-4, 1e-1]）导致，远大于 NTH_TOLERANCE = 1e-4。
        // 数值包线随内核精度改善而收紧，不作无限期放任：钉住当前实测邻域与 3e-3 mm 跨核使用上界。
        expect(dist).toBeGreaterThan(1e-4)
        expect(dist).toBeLessThan(3e-3)
        expect(Math.abs(dist - 2.81e-4)).toBeLessThan(0.5e-4)
      }
      // trace 报告的簇 key 差与质心包线量级一致（3e-3 mm 跨核使用边界内）
      const { step } = evaluateSelectorOrdinals(tShape, 'face', '>>Z[0]')
      const atom = findNthAtom(step.trace)
      expect(atom?.detail).toBeDefined()
      const clusterKey = atom!.detail!.clusters[atom!.detail!.ascendingIndex]!.key
      if (eng === 'occt') occtKey = clusterKey
      else {
        expect(Math.abs(clusterKey - occtKey)).toBeGreaterThan(1e-5)
        expect(Math.abs(clusterKey - occtKey)).toBeLessThan(5e-4)
      }
    }
  })
})
const nthResults: Record<string, number[][]> = {}

function fixturesSphereHandle(k: ReturnType<typeof getBrepApi>): BrepHandle {
  return k.makeSphere(8)
}

// ────────────────────────────────────────────────────────────────────────────
// 4. occt-only 10 个类型原子门禁矩阵（TS 直调 + createRuntime 脚本双覆盖）
// ────────────────────────────────────────────────────────────────────────────

describe('occt-only 类型原子静态门禁', () => {
  it('全部 10 个 occt-only %TYPE（含小写与复合 AST）未声明时两核所有入口均报 E_SELECTOR_KERNEL_REQUIRED', async () => {
    const selectors = [...OCCT_ONLY_TYPES.map((t) => `%${t}`), '%bezier', 'not %BEZIER', '%PLANE or %BEZIER', '%PLANE and not %BEZIER', '%CIRCLE and >Z', '%LINE exc %ELLIPSE']

    for (const eng of ENGINES) {
      await activateEngine(eng)
      const box = boxShape()
      const cyl = fromBrep(EMPTY_MESH, { solid: getBrepApi().makeCylinder(5, 10) })
      const parent = selFaces(box, '>Z')

      for (const sel of selectors) {
        const optsVariants: Array<SelectorKernelOptions | undefined> = [undefined, {}]
        for (const opts of optsVariants) {
          expectCode(() => evaluateSelectorOrdinals(box, 'face', sel, undefined, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => selFaces(box, sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => selEdges(box, sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => selVertices(box, sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => (box as SolidShape).faces(sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => parent.faces(sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => parent.edges(sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => parent.vertices(sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => entityFace(box, sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => entityEdge(box, sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => entityVertex(box, sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => entitySelect(box, { kind: 'face', selector: sel }, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => edgeEntityOrCurve(box, sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => explainSelector(box, 'face', sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => selectionFromOwner(box, 'face', sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => selectFromSelection(parent, 'face', sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => explainOwnerSelection(box, 'face', sel, opts), 'E_SELECTOR_KERNEL_REQUIRED')
          expectCode(() => resolveEntityInput(sel, { name: 'fillet.edges', kind: 'edge', targetShape: box }), 'E_SELECTOR_KERNEL_REQUIRED')
          void cyl
        }

        // op 槽位字符串（TS resolveEntityInput，直接调 evaluateSelectorOrdinals 不携带 options）
        expectCode(
          () => resolveEntityInput(sel, { name: 'fillet.edges', kind: 'edge', targetShape: box }),
          'E_SELECTOR_KERNEL_REQUIRED',
        )
        void cyl
      }

      // 脚本入口（createRuntime）统一放在 TS 循环之后，避免 runScriptOn 重置注册表后旧句柄失效
      for (const sel of selectors) {
        const escaped = JSON.stringify(sel)
        const scriptBodies = [
          `let f = cad.faces(b, ${escaped})`,
          `let f = cad.faces(c, ${escaped})`,
          `let f = cad.edges(b, ${escaped})`,
          `let f = cad.vertices(b, ${escaped})`,
          `let f = cad.face(b, ${escaped})`,
          `let f = cad.edge(b, ${escaped})`,
          `let f = cad.vertex(b, ${escaped})`,
          `let f = cad.select(b, { kind: 'face', selector: ${escaped} })`,
          `let f = cad.explainSelector(b, 'face', ${escaped})`,
          `let f = b.faces(${escaped})`,
          `let s = cad.faces(b, '>Z')\nlet f = s.faces(${escaped})`,
        ]
        for (const body of scriptBodies) {
          const r = await runScriptOn(eng, ['let b = cad.box(20, 30, 40)', 'let c = cad.cylinder(5, 10)', ...body.split('\n')])
          expect(r.code, `${eng} script: ${body}`).toBe('E_SELECTOR_KERNEL_REQUIRED')
        }
        const slotSel = sel.startsWith('%') && !sel.includes(' ') && sel !== '%CIRCLE' && sel !== '%ELLIPSE' ? sel : '%BEZIER'
        const rFillet = await runScriptOn(eng, [
          'let b = cad.box(20, 30, 40)',
          `let f = cad.fillet(b, { edges: ${JSON.stringify(slotSel)}, radius: 1 })`,
        ])
        expect(rFillet.code, `${eng} fillet slot for ${slotSel}`).toBe('E_SELECTOR_KERNEL_REQUIRED')
        const rShell = await runScriptOn(eng, [
          'let b = cad.box(20, 30, 40)',
          'let f = cad.shell(b, { openFaces: "%BEZIER", thickness: 1 })',
        ])
        expect(rShell.code, `${eng} shell openFaces %BEZIER`).toBe('E_SELECTOR_KERNEL_REQUIRED')
      }
    }
  }, 300_000)

  it('SelectorSpec 在 evaluateSelectorOrdinals 中无 options 键可用（持久化 spec 不泄 kernel 字段）', async () => {
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const box = boxShape()
      const spec: SelectorSpec = { kind: 'edge', selector: '%BEZIER' }
      expectCode(() => evaluateSelectorOrdinals(box, spec.kind, spec.selector), 'E_SELECTOR_KERNEL_REQUIRED')
      const okSpec: SelectorSpec = { kind: 'face', selector: '%PLANE' }
      const res = evaluateSelectorOrdinals(box, okSpec.kind, okSpec.selector)
      expect(res.ordinals.length).toBe(6)
    }
  })

  it('声明 { kernel: "occt" } 后：OCCT 成功（含 %BEZIER / %CIRCLE / %ELLIPSE 非空正例），SMLib 报 E_BREP_UNSUPPORTED', async () => {
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const k = getBrepApi()
      const box = boxShape(k)
      const cyl = fromBrep(EMPTY_MESH, { solid: k.makeCylinder(5, 10) })
      const opts = { kernel: 'occt' } as const

      for (const t of OCCT_ONLY_TYPES) {
        const sel = `%${t}`
        if (eng === 'occt') {
          const shape = t === 'CIRCLE' || t === 'ELLIPSE' ? cyl : box
          const kind: EntityKind = t === 'CIRCLE' || t === 'ELLIPSE' || t === 'HYPERBOLA' || t === 'PARABOLA' ? 'edge' : t === 'BEZIER' || t === 'BSPLINE' ? 'edge' : 'face'
          // 成功返回 Selection（无命中返回 count 0 也合法，关键是门禁放行且走内核求值不报错）
          const s = selFaces(shape, sel, opts)
          expect(typeof s.count).toBe('number')
          expect(() => selEdges(box, sel, opts)).not.toThrow()
          expect(() => selVertices(box, sel, opts)).not.toThrow()
          expect(() => entitySelect(box, { kind: 'face', selector: sel }, opts)).not.toThrow()
          expect(() => explainSelector(box, 'face', sel, opts)).not.toThrow()
          void kind
        } else {
          expectCode(() => selFaces(box, sel, opts), 'E_BREP_UNSUPPORTED')
          expectCode(() => selEdges(cyl, sel, opts), 'E_BREP_UNSUPPORTED')
          expectCode(() => entitySelect(box, { kind: 'face', selector: sel }, opts), 'E_BREP_UNSUPPORTED')
          expectCode(() => explainSelector(box, 'face', sel, opts), 'E_BREP_UNSUPPORTED')
          expectCode(() => evaluateSelectorOrdinals(box, 'face', sel, undefined, opts), 'E_BREP_UNSUPPORTED')
        }
      }

      // common 选择器显式声明 { kernel: 'occt' } 在 OCCT 可用、SMLib 同样报 E_BREP_UNSUPPORTED
      if (eng === 'occt') {
        expect(selFaces(box, '%PLANE', opts).count).toBe(6)
        expect(selFaces(box, '', opts).count).toBe(6)
      } else {
        expectCode(() => selFaces(box, '%PLANE', opts), 'E_BREP_UNSUPPORTED')
        // 空白选择器只做 options 合法性校验，不触发引擎白名单
        expect(selFaces(box, '', opts).count).toBe(6)
      }

      // 脚本声明后 OCCT 可用、SMLib E_BREP_UNSUPPORTED
      const okScript = await runScriptOn(eng, [
        'let b = cad.box(20, 30, 40)',
        'let f = cad.faces(b, "%BEZIER", { kernel: "occt" })',
      ])
      if (eng === 'occt') expect(okScript.code).toBeUndefined()
      else expect(okScript.code).toBe('E_BREP_UNSUPPORTED')

      const commonDeclared = await runScriptOn(eng, [
        'let b = cad.box(20, 30, 40)',
        'let f = cad.faces(b, "%PLANE", { kernel: "occt" })',
      ])
      if (eng === 'occt') expect(commonDeclared.code).toBeUndefined()
      else expect(commonDeclared.code).toBe('E_BREP_UNSUPPORTED')
    }

    // OCCT 非空正例：makeBezierEdge 的 %BEZIER 边 >= 1；cylinder %CIRCLE >= 1；makeEllipseEdge 的 %ELLIPSE >= 1
    await activateEngine('occt')
    const k = getBrepApi()
    const bezierHandle = k.makeBezierEdge([
      { x: 0, y: 0, z: 0 },
      { x: 5, y: 8, z: 2 },
      { x: 10, y: -4, z: 6 },
      { x: 15, y: 0, z: 10 },
    ])
    const bezierShape = fromBrep(EMPTY_MESH, { solid: bezierHandle })
    const bezierEdges = evaluateSelectorOrdinals(bezierShape, 'edge', '%BEZIER', undefined, { kernel: 'occt' })
    expect(bezierEdges.ordinals.length).toBeGreaterThanOrEqual(1)

    const cyl = fromBrep(EMPTY_MESH, { solid: k.makeCylinder(5, 10) })
    expect(evaluateSelectorOrdinals(cyl, 'edge', '%CIRCLE', undefined, { kernel: 'occt' }).ordinals.length).toBeGreaterThanOrEqual(1)

    const ellipseHandle = k.makeEllipseEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 8, 4)
    const ellipseShape = fromBrep(EMPTY_MESH, { solid: ellipseHandle })
    expect(evaluateSelectorOrdinals(ellipseShape, 'edge', '%ELLIPSE', undefined, { kernel: 'occt' }).ordinals.length).toBeGreaterThanOrEqual(1)
  }, 180_000)

  it('op 槽位传已声明得到的 common Selection 不触发 kernel 门禁（含 Selection 为 occt-only 声明产物的槽位解析）', async () => {
    await activateEngine('occt')
    const box = boxShape()
    const sel = cadEdgesUniqueOrAll(box)
    expect(sel.count).toBeGreaterThan(0)
    const refs = resolveEntityInput(sel, { name: 'fillet.edges', kind: 'edge', targetShape: box })
    expect(refs.length).toBe(sel.count)

    // OCCT 上先声明得到 %BEZIER Selection（box 上为空集）再传槽位：不抛 E_SELECTOR_KERNEL_REQUIRED / E_BREP_UNSUPPORTED
    const emptyBezier = selEdges(box, '%BEZIER', { kernel: 'occt' })
    expect(emptyBezier.count).toBe(0)
    expectCode(
      () => resolveEntityInput(emptyBezier, { name: 'fillet.edges', kind: 'edge', targetShape: box }),
      'E_SELECTION_EMPTY',
    )
  })
})

function cadEdgesUniqueOrAll(box: Shape): Selection {
  return selEdges(box, '|Z')
}

// ────────────────────────────────────────────────────────────────────────────
// 5. Selection 位置访问门禁与无门禁成员
// ────────────────────────────────────────────────────────────────────────────

describe('Selection 位置访问门禁与内部无门禁消费路径', () => {
  it('nth / first / items 未声明两核 E_SELECTOR_KERNEL_REQUIRED，非法声明 E_SELECTOR_BAD_INPUT，声明后 SMLib E_BREP_UNSUPPORTED', async () => {
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const box = boxShape()
      const sel = selFaces(box, '>Z')
      for (const opts of [undefined, {}] as Array<SelectorKernelOptions | undefined>) {
        expectCode(() => sel.nth(0, opts), 'E_SELECTOR_KERNEL_REQUIRED')
        expectCode(() => sel.first(opts), 'E_SELECTOR_KERNEL_REQUIRED')
        expectCode(() => sel.items(opts), 'E_SELECTOR_KERNEL_REQUIRED')
      }
      const badOpts = [
        { kernel: 'smlib' },
        { kernel: 1 },
        'occt',
        null,
        [],
        123,
      ] as unknown as SelectorKernelOptions[]
      for (const bad of badOpts) {
        expectCode(() => sel.nth(0, bad), 'E_SELECTOR_BAD_INPUT')
        expectCode(() => sel.first(bad), 'E_SELECTOR_BAD_INPUT')
        expectCode(() => sel.items(bad), 'E_SELECTOR_BAD_INPUT')
      }

      if (eng === 'smlib') {
        expectCode(() => sel.nth(0, { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
        expectCode(() => sel.first({ kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
        expectCode(() => sel.items({ kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
      } else {
        const first = sel.first({ kernel: 'occt' })
        const nth0 = sel.nth(0, { kernel: 'occt' })
        const items = sel.items({ kernel: 'occt' })
        expect(first).toEqual(nth0)
        expect(items).toHaveLength(1)
        expect(items[0]).toEqual(nth0)
        expect(Object.isFrozen(nth0)).toBe(true)
      }

      // 无门禁成员：count / unique / explain 两核可用
      expect(sel.count).toBe(1)
      const u = sel.unique()
      expect(u.kind).toBe('face')
      expect(sel.explain({ summarize: true }).selected).toHaveLength(1)
      expect(explainSelection(sel, { summarize: true }).selected).toHaveLength(1)
    }

    // 脚本内位置访问
    const s1 = await runScriptOn('occt', ['let b = cad.box(20, 30, 40)', 'let x = cad.faces(b, ">Z").nth(0)'])
    expect(s1.code).toBe('E_SELECTOR_KERNEL_REQUIRED')
    const s2 = await runScriptOn('smlib', ['let b = cad.box(20, 30, 40)', 'let x = cad.faces(b, ">Z").nth(0, { kernel: "occt" })'])
    expect(s2.code).toBe('E_BREP_UNSUPPORTED')
    const s3 = await runScriptOn('occt', ['let b = cad.box(20, 30, 40)', 'let x = cad.faces(b, ">Z").nth(0, { kernel: "occt" })'])
    expect(s3.code).toBeUndefined()
  })

  it('门禁先于范围/空集检查；OCCT 声明正确后才报 E_SELECTION_OUT_OF_RANGE / E_SELECTION_EMPTY', async () => {
    await activateEngine('occt')
    const box = boxShape()
    const empty = selFaces(box, '>X and <X')
    expect(empty.count).toBe(0)

    expectCode(() => empty.nth(0, { kernel: 'smlib' } as unknown as SelectorKernelOptions), 'E_SELECTOR_BAD_INPUT')
    expectCode(() => empty.nth(0), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => empty.first(), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => empty.nth(99, { kernel: 'occt' }), 'E_SELECTION_OUT_OF_RANGE')
    expectCode(() => empty.first({ kernel: 'occt' }), 'E_SELECTION_EMPTY')
    expectCode(() => selFaces(box, '>Z').nth(99, { kernel: 'occt' }), 'E_SELECTION_OUT_OF_RANGE')

    await activateEngine('smlib')
    expectCode(() => empty.nth(0, { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => empty.first({ kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => empty.items({ kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => empty.nth(0, { kernel: 'bad' } as unknown as SelectorKernelOptions), 'E_SELECTOR_BAD_INPUT')
  })

  it('selectionRefsOf 与内部消费链（op 槽位 / sharedEdges / PMI 目标 / unique）在 SMLib 无 E_SELECTOR_KERNEL_REQUIRED 误伤', async () => {
    await activateEngine('smlib')
    const box = boxShape()
    const top = selFaces(box, '>Z')
    const bottom = selFaces(box, '<Z')
    const refs = selectionRefsOf(top)
    expect(refs).toHaveLength(1)
    expect(refs[0]!.ordinal).toBe(top.unique().ordinal)
    expect(Object.isFrozen(refs)).toBe(false) // 数组本身为普通数组，元素 EntityRef 冻结
    expect(Object.isFrozen(refs[0])).toBe(true)

    // op 槽位 Selection 分支（resolve-entity-inputs 内部改走 selectionRefsOf）
    const resolved = resolveEntityInput(top, { name: 'shell.openFaces', kind: 'face', targetShape: box })
    expect(resolved).toHaveLength(1)

    // sharedEdges（expandFaceArg 内部改走 selectionRefsOf）与 sharedEdge
    const plusX = selFaces(box, '>X')
    const sh = sharedEdges(top, plusX)
    expect(sh.count).toBe(1)
    const se = sharedEdge(top.unique(), plusX.unique())
    expect(se.ordinal).toBe(sh.unique().ordinal)

    // 链式 Selection.faces / edges / vertices 内部走无门禁 ordinal 映射
    expect(top.edges('').count).toBe(4)
    expect(top.vertices('').count).toBe(4)
    expect(selEdges(bottom, '').count).toBe(4)
  })
})

// ────────────────────────────────────────────────────────────────────────────
// 6. 错误优先级与 options 参数校验矩阵
// ────────────────────────────────────────────────────────────────────────────

describe('错误判定优先级与 options 校验', () => {
  it('mesh Shape 最先 E_TOPO_MESH_UNSUPPORTED；非法 kind E_SELECTOR_BAD_KIND；非字符串/语法/options 非法 E_SELECTOR_BAD_INPUT', async () => {
    const meshShape = solid({ positions: new Float32Array(9), indices: new Uint32Array(3) } as never) as unknown as Shape
    for (const eng of ENGINES) {
      await activateEngine(eng)
      // 1. mesh Shape 优先于一切选择器/kernel/options 错误
      expectCode(() => evaluateSelectorOrdinals(meshShape, 'badkind' as EntityKind, '%BEZIER', undefined, { kernel: 'smlib' } as unknown as SelectorKernelOptions), 'E_TOPO_MESH_UNSUPPORTED')
      expectCode(() => selFaces(meshShape, '%BEZIER', { kernel: 'smlib' } as unknown as SelectorKernelOptions), 'E_TOPO_MESH_UNSUPPORTED')
      expectCode(() => (meshShape as SolidShape).faces('%BEZIER', { kernel: 'smlib' } as unknown as SelectorKernelOptions), 'E_TOPO_MESH_UNSUPPORTED')

      // 2. kind 优先于 selector 语法/kernel
      const box = boxShape()
      expectCode(() => evaluateSelectorOrdinals(box, 'badkind' as EntityKind, '%BEZIER', undefined, { kernel: 'occt' }), 'E_SELECTOR_BAD_KIND')

      // 3. selector 类型与语法与 options
      expectCode(() => selFaces(box, 123 as unknown as string, { kernel: 'occt' }), 'E_SELECTOR_BAD_INPUT')
      expectCode(() => evaluateSelectorOrdinals(box, 'face', null as unknown as string), 'E_SELECTOR_BAD_INPUT')
      expectCode(() => selFaces(box, '+Z[0]', { kernel: 'occt' }), 'E_SELECTOR_BAD_INPUT')
      expectCode(() => selFaces(box, 'not (', { kernel: 'occt' }), 'E_SELECTOR_BAD_INPUT')
      expectCode(() => selFaces(box, '%PLANE', { kernel: 'smlib' } as unknown as SelectorKernelOptions), 'E_SELECTOR_BAD_INPUT')
      expectCode(() => entitySelect(box, { kind: 'face', selector: '%PLANE' }, { kernel: 1 } as unknown as SelectorKernelOptions), 'E_SELECTOR_BAD_INPUT')
      expectCode(() => explainSelector(box, 'face', '%PLANE', null as unknown as SelectorKernelOptions), 'E_SELECTOR_BAD_INPUT')

      // selection-shape 非字符串 selector 先于 options kernel 声明
      expectCode(() => selFaces(box, 123 as unknown as string, { kernel: 'smlib' } as unknown as SelectorKernelOptions), 'E_SELECTOR_BAD_INPUT')

      // edgeEntityOrCurve 曲线构造分支拒绝 options
      expectCode(() => edgeEntityOrCurve([0, 0, 0], [10, 0, 0], { kernel: 'occt' }), 'E_SELECTOR_BAD_INPUT')
      if (eng === 'occt') {
        const e = edgeEntityOrCurve(box, '|Z and >X and >Y', { kernel: 'occt' })
        expect((e as { ordinal: number }).ordinal).toBeTypeOf('number')
      }

      // SMLib 上未声明 occt-only 先报 E_SELECTOR_KERNEL_REQUIRED 而非 E_BREP_UNSUPPORTED
      if (eng === 'smlib') {
        expectCode(() => selFaces(box, '%BEZIER'), 'E_SELECTOR_KERNEL_REQUIRED')
      }
    }
  })
})

// ────────────────────────────────────────────────────────────────────────────
// 7. occt.faceN / edgeN / vertexN 与 cad.faceN 移除契约
// ────────────────────────────────────────────────────────────────────────────

describe('occt.faceN / edgeN / vertexN 命名空间归属与预检', () => {
  it('存在性：cad 命名空间 / 符号表 / CAD_KERNEL_MAP 不含三者，occt 命名空间含三者，TS 具名导出保留', () => {
    const cadNs = createApiNamespace() as Record<string, unknown>
    const occtNs = createOcctNamespace() as Record<string, unknown>
    expect(OCCT_NAMESPACE_METHOD_NAMES).toHaveLength(146)
    for (const name of ['edgeN', 'faceN', 'vertexN']) {
      expect(SYMBOL_TABLE).not.toHaveProperty(name)
      expect(cadNs).not.toHaveProperty(name)
      expect(cadKernelOf(name)).toBeUndefined()
      expect((CAD_KERNEL_MAP as Record<string, unknown>)[name]).toBeUndefined()
      expect(typeof occtNs[name]).toBe('function')
      expect(OCCT_NAMESPACE_METHOD_NAMES).toContain(name)
    }
    expect(apiEdgeN).toBe(edgeN)
    expect(apiFaceN).toBe(faceN)
    expect(apiVertexN).toBe(vertexN)
  })

  it('脚本 cad.faceN / cad.edgeN / cad.vertexN 在两核报 E_UNKNOWN_MEMBER；rt.check 与 analyzeEngineCompatibility 判非 ok', async () => {
    for (const eng of ENGINES) {
      for (const name of ['edgeN', 'faceN', 'vertexN']) {
        const r = await runScriptOn(eng, ['let b = cad.box(20, 30, 40)', `let x = cad.${name}(b, 1)`])
        expect(r.code).toBe('E_UNKNOWN_MEMBER')
      }
    }
    for (const name of ['edgeN', 'faceN', 'vertexN']) {
      expect(analyzeEngineCompatibility([{ callee: name, namespace: 'cad' }], 'occt').statements[0]!.status).toBe('unknown')
      expect(analyzeEngineCompatibility([{ callee: name, namespace: 'occt' }], 'occt').statements[0]!.status).toBe('ok')
      const smlibReport = analyzeEngineCompatibility([{ callee: name, namespace: 'occt' }], 'smlib')
      expect(smlibReport.statements[0]!.status).toBe('unsupported')
      expect(smlibReport.verdict).toBe('blocked')
    }

    await activateEngine('occt')
    const rt = createRuntime(defaultPorts())
    const chkOcct = rt.check('let b = cad.box(10, 20, 30)\nlet f = occt.faceN(b, 1)\n', { engine: 'occt' })
    const stOcct = chkOcct.engine?.statements.find((s) => s.callee === 'faceN')
    expect(stOcct?.status).toBe('ok')

    const chkSmlib = rt.check('let b = cad.box(10, 20, 30)\nlet f = occt.faceN(b, 1)\n', { engine: 'smlib' })
    const stSmlib = chkSmlib.engine?.statements.find((s) => s.callee === 'faceN')
    expect(stSmlib?.status).toBe('unsupported')
    expect(chkSmlib.engine?.verdict).toBe('blocked')

    const chkCad = rt.check('let b = cad.box(10, 20, 30)\nlet f = cad.faceN(b, 1)\n', { engine: 'occt' })
    const stCad = chkCad.engine?.statements.find((s) => s.callee === 'faceN')
    expect(stCad && stCad.status).not.toBe('ok')
    expect(stCad?.status).toBe('unknown')
  })

  it('occt.faceN / edgeN / vertexN：OCCT 返回子 Shape 与 TS 同句柄，参数/越界/纯 mesh 错误码固定；SMLib 一律 E_ENGINE_MISMATCH（含 n=0）', async () => {
    for (const eng of ENGINES) {
      await activateEngine(eng)
      const k = getBrepApi()
      const box = boxShape(k)
      const occtNs = createOcctNamespace() as Record<string, (s: Shape, n: number) => Shape>

      if (eng === 'smlib') {
        for (const [name, tsFn] of [['edgeN', edgeN], ['faceN', faceN], ['vertexN', vertexN]] as const) {
          expectCode(() => occtNs[name]!(box, 1), 'E_ENGINE_MISMATCH')
          expectCode(() => occtNs[name]!(box, 0), 'E_ENGINE_MISMATCH')
          expect(typeof tsFn).toBe('function')
        }
        const r = await runScriptOn(eng, ['let b = cad.box(20, 30, 40)', 'let f = occt.faceN(b, 1)'])
        expect(r.code).toBe('E_ENGINE_MISMATCH')
        const r0 = await runScriptOn(eng, ['let b = cad.box(20, 30, 40)', 'let f = occt.faceN(b, 0)'])
        expect(r0.code).toBe('E_ENGINE_MISMATCH')
        continue
      }

      const out = await runScriptOn('occt', ['let b = cad.box(10, 20, 30)', 'let e = occt.edgeN(b, 1)', 'let f = occt.faceN(b, 1)', 'let v = occt.vertexN(b, 1)'])
      expect(out.code).toBeUndefined()
      for (const name of ['e', 'f', 'v']) {
        expect(brepOf(out.outputs.get(name) as Shape)).toBeDefined()
      }

      for (const name of ['edgeN', 'faceN', 'vertexN'] as const) {
        const viaNs = occtNs[name]!(box, 1)
        const viaTs = name === 'edgeN' ? edgeN(box, 1) : name === 'faceN' ? faceN(box, 1) : vertexN(box, 1)
        expect(k.isSame(brepOf(viaNs) as BrepHandle, brepOf(viaTs) as BrepHandle)).toBe(true)
        expectCode(() => occtNs[name]!(box, 0), 'E_SUBSHAPE_BAD_ORDINAL')
        expectCode(() => occtNs[name]!(box, 1.5), 'E_SUBSHAPE_BAD_ORDINAL')
        expectCode(() => occtNs[name]!(box, 999), 'E_SUBSHAPE_OUT_OF_RANGE')
      }
      const meshOnly = solid({ positions: new Float32Array(9), indices: new Uint32Array(3) } as never) as unknown as Shape
      expectCode(() => occtNs['faceN']!(meshOnly, 1), 'E_SUBSHAPE_NO_BREP')
      const badScript = await runScriptOn('occt', ['let b = cad.box(10, 20, 30)', 'let e = occt.edgeN(b, 0)'])
      expect(badScript.code).toBe('E_SUBSHAPE_BAD_ORDINAL')
    }
  })
})

// ────────────────────────────────────────────────────────────────────────────
// 8. ./api 具名别名导出（selectFace 等）的 options 参数直接调用覆盖
// ────────────────────────────────────────────────────────────────────────────

describe('./api 导出的 selectFace / selectEdgeEntity / selectVertex / selectEntities options 参数', () => {
  it('common 与 occt-only 选择器带 options 调用在两核按声明规则工作', async () => {
    await activateEngine('occt')
    const box = boxShape()
    expect(selectFace(box, '>Z', { kernel: 'occt' }).kind).toBe('face')
    expect(selectEdgeEntity(box, '|Z and >X and >Y', { kernel: 'occt' }).kind).toBe('edge')
    expect(selectVertex(box, '<X and <Y and <Z', { kernel: 'occt' }).kind).toBe('vertex')
    expect(selectEntities(box, { kind: 'face', selector: '%PLANE' }, { kernel: 'occt' }).count).toBe(6)
    expectCode(() => selectFace(box, '%CIRCLE', { kernel: 'occt' }), 'E_SELECTION_EMPTY')
    expect(selectEdgeEntity(circleFixture(), '%CIRCLE and >Z', { kernel: 'occt' }).kind).toBe('edge')
    expectCode(() => selectEdgeEntity(circleFixture(), '%CIRCLE', { kernel: 'occt' }), 'E_SELECTION_NOT_UNIQUE')
    await activateEngine('smlib')
    const smBox = boxShape()
    expectCode(() => selectFace(smBox, '>Z', { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => selectEdgeEntity(smBox, '|Z', { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => selectVertex(smBox, '<X', { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => selectEntities(smBox, { kind: 'face', selector: '%BEZIER' }, { kernel: 'occt' }), 'E_BREP_UNSUPPORTED')
    expectCode(() => selectFace(smBox, '%CIRCLE'), 'E_SELECTOR_KERNEL_REQUIRED')
    expectCode(() => selectEntities(smBox, { kind: 'edge', selector: '%CIRCLE' }), 'E_SELECTOR_KERNEL_REQUIRED')
  })
})

function circleFixture(): Shape {
  return fromBrep(EMPTY_MESH, { solid: getBrepApi().makeCylinder(5, 10) })
}
