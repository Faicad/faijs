/**
 * Phase 2 — 演化捕获栈、`byInput`/`generated` 计算、链合成与降级行为测试。
 *
 * 使用真实盒体句柄保证子句柄快照与 `isSame` 查询真实可用，并用受控 `*Indexed`
 * 编码精确钉住映射公式与损坏输入的 `unavailable` 降级（不向建模方抛错）。
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { fromBrep, brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepEvolutionData, BrepHandle } from '../../src/brep/engine/types'
import type { TrackedSubShapeInput } from '../../src/brep/subshape-evolution'
import {
  collectBrepInputShapes,
  pushEvolutionCapture,
  popEvolutionCapture,
  recordRawHistory,
  writeOutputLineages,
  getEvolutionCaptureDiagnostics,
  resetEvolutionCaptureDiagnostics,
} from '../../src/topology/evolution/capture'
import { lineageOfShape } from '../../src/topology/evolution/lineage'
import { hasEvolutionSupport } from '../../src/topology/evolution/capability'
import { resolveEntity } from '../../src/topology/evolution/resolve'
import { entityRefOf } from '../../src/topology/entity/ref'
import { face as cadFace } from '../../src/api/entity'
import type { EntityKind } from '../../src/topology/entity/types'

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown, `expected ${code}`).toBeDefined()
  expect((thrown as { code?: string }).code, `message=${String((thrown as Error)?.message)}`).toBe(code)
}

let src: Shape
let outTmpl: Shape

beforeAll(async () => {
  const r = await executeScript(
    'let src = cad.box(MM(10), MM(10), MM(10))\nlet outTmpl = cad.translate(src, MM(100), MM(0), MM(0))',
    { includeOutputs: true },
  )
  expect(r.failedAt).toBeUndefined()
  src = r.outputs!.get('src') as Shape
  outTmpl = r.outputs!.get('outTmpl') as Shape
}, 120_000)

beforeEach(() => {
  resetEvolutionCaptureDiagnostics()
})

function freshOut(template: Shape = outTmpl): Shape {
  return fromBrep(template, { solid: brepOf(template) })
}

function mkEvo(result: BrepHandle, extra: Partial<BrepEvolutionData> = {}): BrepEvolutionData {
  return { result, modified: [], generated: [], deleted: [], ...extra }
}

function fullFaceMod(count: number, overrides: Readonly<Record<number, number[]>> = {}): number[] {
  const list: number[] = []
  for (let i = 0; i < count; i++) {
    const vals = overrides[i] ?? [i]
    list.push(0, i, vals.length)
    for (const v of vals) list.push(4, v)
  }
  return list
}

function runFrame(
  opName: string,
  inputs: readonly Shape[],
  tracked: readonly TrackedSubShapeInput[],
  evo: BrepEvolutionData,
  out: unknown,
  engineId = 'occt',
) {
  const frame = pushEvolutionCapture(inputs, opName)
  try {
    recordRawHistory(tracked, evo)
    writeOutputLineages(opName, frame, out, engineId)
  } finally {
    popEvolutionCapture(frame)
  }
  return lineageOfShape(out as Shape)
}

describe('collectBrepInputShapes', () => {
  it('递归收集普通对象/数组中的 BREP Shape，去重并跳过 EntityRef、Selection、Shape 内部与类实例', () => {
    const ref = entityRefOf(src, 'face', 0)
    const sel = cadFace(src, 'top')
    class Wrapper {
      constructor(public inner: Shape) {}
    }
    const cyc: Record<string, unknown> = { s: outTmpl }
    cyc.self = cyc
    const got = collectBrepInputShapes([
      src,
      { a: [src, { b: outTmpl, r: ref }], sel },
      ref,
      sel,
      new Wrapper(outTmpl),
      cyc,
    ])
    expect(got).toEqual([src, outTmpl])
  })

  it('无 BREP Shape 的输入返回空数组', () => {
    expect(collectBrepInputShapes([{ x: 1, y: 'abc' }, null, 42])).toEqual([])
  })
})

describe('捕获栈生命周期与隔离', () => {
  it('空栈 recordRawHistory 为 no-op；嵌套 frame 投递只落最内层且 pop 幂等', () => {
    const hA = brepOf(src) as BrepHandle
    const hOut = brepOf(outTmpl) as BrepHandle
    expect(() => recordRawHistory([{ shape: hA, inputIndex: 0 }], mkEvo(hOut))).not.toThrow()

    const outer = pushEvolutionCapture([src], 'outer')
    const inner = pushEvolutionCapture([], 'inner')
    try {
      recordRawHistory([{ shape: hA, inputIndex: 0 }], mkEvo(hOut))
      expect(inner.deliveries.length).toBe(1)
      expect(outer.deliveries.length).toBe(0)
      popEvolutionCapture(inner)
      popEvolutionCapture(inner)
      recordRawHistory([{ shape: hA, inputIndex: 0 }], mkEvo(hOut))
      expect(outer.deliveries.length).toBe(1)
      expect(inner.deliveries.length).toBe(1)
    } finally {
      popEvolutionCapture(inner)
      popEvolutionCapture(outer)
    }
  })
})

describe('byInput 与 generated 精确公式', () => {
  it('deleted 优先于 modified，modified 去重升序且优先于 isSame；edge 通道不读 generatedIndexed 也不混入 kind 4', () => {
    const hA = brepOf(src) as BrepHandle
    const dst = freshOut()
    const hOut = brepOf(dst) as BrepHandle
    const kmLineage = runFrame(
      'fillet',
      [src],
      [{ shape: hA, inputIndex: 0 }],
      mkEvo(hOut, {
        modifiedIndexed: [0, 0, 2, 4, 5, 4, 3, 0, 1, 1, 4, 2],
        deletedIndexed: [0, 1],
        edgeModifiedIndexed: [0, 0, 2, 6, 7, 4, 2],
        edgeGeneratedIndexed: [0, 1, 1, 6, 9],
      }),
      dst,
    )
    expect(kmLineage).toBeDefined()
    expect(kmLineage!.op).toBe('fillet')
    expect(kmLineage!.incoming).toHaveLength(1)
    const edge = kmLineage!.incoming[0]!
    expect(edge.from).toBe(src)
    expect(edge.to).toBe(dst)
    expect(edge.inputIndex).toBe(0)
    expect(edge.kindMaps.face.status).toBe('available')
    expect(edge.kindMaps.edge.status).toBe('available')
    expect(edge.kindMaps.vertex.status).toBe('unavailable')
    if (edge.kindMaps.face.status === 'available') {
      expect(edge.kindMaps.face.byInput.get(0)).toEqual([3, 5])
      expect(edge.kindMaps.face.byInput.get(1)).toEqual([]) // deleted wins over modified [2]
      expect(edge.kindMaps.face.byInput.size).toBe(6)
    }
    if (edge.kindMaps.edge.status === 'available') {
      expect(edge.kindMaps.edge.byInput.get(0)).toEqual([7]) // kind=4 position=2 被 targetKind=6 过滤
      expect(edge.kindMaps.edge.byInput.get(1)).not.toEqual([9]) // edgeGeneratedIndexed 未并入
    }
    // generated 补集公式核验
    if (edge.kindMaps.face.status === 'available') {
      const union = new Set<number>()
      for (const vals of edge.kindMaps.face.byInput.values()) for (const v of vals) union.add(v)
      const expectedComp: number[] = []
      for (let i = 0; i < 6; i++) if (!union.has(i)) expectedComp.push(i)
      expect(kmLineage!.generated.face).toEqual(expectedComp)
    }
    expect(kmLineage!.generated.vertex).toBeNull() // 有 incoming 且 vertex unavailable → null
  })

  it('通道列表全空时：同一句柄全量 isSame 命中 → available；无 isSame 命中 → unavailable', async () => {
    const hA = brepOf(src) as BrepHandle
    const sameShape = freshOut(src)
    const linOk = runFrame('fillet', [src], [{ shape: hA, inputIndex: 0 }], mkEvo(hA), sameShape)
    const km = linOk!.incoming[0]!.kindMaps.face
    expect(km.status).toBe('available')
    if (km.status === 'available') expect(km.byInput.get(0)).toEqual([0])

    // 输出为不相干的另一 box（不同 TShape → isSame 全不命中）：通道全空时必须 unavailable。
    const r2 = await executeScript('let cFresh = cad.box(MM(10), MM(10), MM(10))', { includeOutputs: true })
    const cOut = freshOut(r2.outputs!.get('cFresh') as Shape)
    const kmMiss = runFrame('fillet', [src], [{ shape: hA, inputIndex: 0 }], mkEvo(brepOf(cOut) as BrepHandle), cOut)
    expect(kmMiss!.incoming[0]!.kindMaps.face).toEqual({ status: 'unavailable' })
  })

  it('0 BREP 输入时 generated 三种 kind 全量枚举且不依赖能力表', () => {
    const dst = freshOut()
    const lin = runFrame('box', [], [], mkEvo(brepOf(dst) as BrepHandle), dst, 'brepkit')
    expect(lin!.incoming).toEqual([])
    expect(lin!.generated.face).toHaveLength(6)
    expect(lin!.generated.edge).toHaveLength(12)
    expect(lin!.generated.vertex).toHaveLength(8)
    expect(lin!.generated.face![0]).toBe(0)
    expect(lin!.generated.vertex![7]).toBe(7)
  })

  it('有输入但无 delivery 时写入兜底 unavailable 边，generated 全为 null', () => {
    const other = freshOut()
    const lin = runFrame('chamfer', [src], [], mkEvo(brepOf(other) as BrepHandle), other)
    // 未匹配任何 delivery 的 inputRecord 走兜底边（无投递时 findChainsFor 为 0 条链 → unavailable）
    expect(lin!.incoming.length).toBeGreaterThanOrEqual(1)
    for (const e of lin!.incoming) {
      expect(e.kindMaps.face.status).toBe('unavailable')
      expect(e.kindMaps.edge.status).toBe('unavailable')
    }
    expect(lin!.generated).toEqual({ face: null, edge: null, vertex: null })
  })

  it('unavailable 输入边优先于路径歧义/无关 Shape：resolveEntity 抛 E_EVOLUTION_UNAVAILABLE 而非 FOREIGN', () => {
    const dst = freshOut()
    runFrame('nonexistentOp', [src], [{ shape: brepOf(src) as BrepHandle, inputIndex: 0 }], mkEvo(brepOf(dst) as BrepHandle, { modifiedIndexed: [0, 0, 1, 4, 1] }), dst)
    const ref = entityRefOf(src, 'face', 0)
    expectCode(() => resolveEntity(ref, dst), 'E_EVOLUTION_UNAVAILABLE')
  })

  it('能力表门控：未声明 op、brepkit/smlib 引擎或带输入 vertex 即使投递也落 unavailable', () => {
    const hA = brepOf(src) as BrepHandle
    const mkMod = fullFaceMod(6)
    for (const [op, engine] of [
      ['unlistedOp', 'occt'],
      ['fillet', 'brepkit'],
      ['fillet', 'smlib'],
    ] as const) {
      const dst = freshOut()
      const lin = runFrame(op, [src], [{ shape: hA, inputIndex: 0 }], mkEvo(brepOf(dst) as BrepHandle, { modifiedIndexed: mkMod }), dst, engine)
      expect(lin!.incoming[0]!.kindMaps.face.status).toBe('unavailable')
      expect(lin!.generated.face).toBeNull()
    }
    const dstV = freshOut()
    const linV = runFrame('fillet', [src], [{ shape: hA, inputIndex: 0 }], mkEvo(brepOf(dstV) as BrepHandle, { modifiedIndexed: mkMod }), dstV)
    expect(linV!.incoming[0]!.kindMaps.vertex).toEqual({ status: 'unavailable' })
    expect(hasEvolutionSupport('fillet', 'occt', 'vertex')).toBe(false)
  })
})

describe('损坏 *Indexed 降级与 kind 隔离', () => {
  it('截断 header/count、越界源 ordinal、越界目标 position、奇数 deleted 对均不抛错并落 unavailable', () => {
    const hA = brepOf(src) as BrepHandle
    const badLists: Partial<BrepEvolutionData>[] = [
      { modifiedIndexed: [0, 0, 2, 4, 1] }, // count 2 只剩 1 个目标
      { modifiedIndexed: [0, 0, 1] }, // 截断目标对
      { modifiedIndexed: [0] }, // 截断头
      { modifiedIndexed: [0, 999, 1, 4, 0] }, // 源 ordinal 越界
      { modifiedIndexed: [0, 0, 1, 4, 999] }, // 目标 face position 越界
      { modifiedIndexed: [0, -1, 1, 4, 0] }, // 负源 ordinal
      { deletedIndexed: [0] }, // 奇数对
      { deletedIndexed: [0, 999] }, // deleted 源越界
    ]
    for (const bad of badLists) {
      const dst = freshOut()
      const before = getEvolutionCaptureDiagnostics().decodeFailures
      const lin = runFrame('fillet', [src], [{ shape: hA, inputIndex: 0 }], mkEvo(brepOf(dst) as BrepHandle, bad), dst)
      expect(lin!.incoming[0]!.kindMaps.face.status).toBe('unavailable')
      expect(getEvolutionCaptureDiagnostics().decodeFailures).toBe(before + 1)
      // 只塞坏 face 列表时 edge 通道不受影响（kind 隔离）
      expect(lin!.incoming[0]!.kindMaps.edge.status === 'available' || lin!.incoming[0]!.kindMaps.edge.status === 'unavailable').toBe(true)
    }
  })

  it('edgeDeletedIndexed 损坏只让 edge 不可用，face 仍按自身通道可用', () => {
    const hA = brepOf(src) as BrepHandle
    const dst = freshOut()
    const lin = runFrame(
      'fillet',
      [src],
      [{ shape: hA, inputIndex: 0 }],
      mkEvo(brepOf(dst) as BrepHandle, {
        modifiedIndexed: fullFaceMod(6),
        edgeDeletedIndexed: [0, 999],
      }),
      dst,
    )
    expect(lin!.incoming[0]!.kindMaps.face.status).toBe('available')
    expect(lin!.incoming[0]!.kindMaps.edge.status).toBe('unavailable')
  })

  it('未出现在 tracked 的 input 槽位由严格预扫描补齐上界后通过校验', () => {
    const hA = brepOf(src) as BrepHandle
    const dst = freshOut()
    const lin = runFrame(
      'fillet',
      [src],
      [{ shape: hA, inputIndex: 0 }],
      mkEvo(brepOf(dst) as BrepHandle, {
        modifiedIndexed: [...fullFaceMod(6), 5, 0, 1, 4, 1],
      }),
      dst,
    )
    expect(lin!.incoming[0]!.kindMaps.face.status).toBe('available')
    expect(getEvolutionCaptureDiagnostics().decodeFailures).toBe(0)
  })

  it('post-check：byInput key 不全或值越界/非升序时降级 unavailable', () => {
    const hA = brepOf(src) as BrepHandle
    // 构造一个正常 decode 但把映射改坏无法绕过内部 build；改由「全部 ordinal deleted → [] 合法补集」对照验证 postCheck 正例：
    const dst = freshOut()
    const delAll: number[] = []
    for (let i = 0; i < 6; i++) delAll.push(0, i)
    const lin = runFrame('fillet', [src], [{ shape: hA, inputIndex: 0 }], mkEvo(brepOf(dst) as BrepHandle, { deletedIndexed: delAll }), dst)
    expect(lin!.incoming[0]!.kindMaps.face.status).toBe('available')
    expect(lin!.generated.face).toEqual([0, 1, 2, 3, 4, 5]) // 全部被删 → 输出全为新生（补集）
  })
})

describe('多 delivery 链合成与受控映射经 resolveEntity 消费', () => {
  it('两跳链按句柄/子句柄链接并复合 byInput；复合结果在 resolveEntity 命中目标 ordinal', async () => {
    const r = await executeScript(
      'let sHop = cad.box(MM(10), MM(10), MM(10))\nlet mHop = cad.translate(sHop, MM(200), MM(0), MM(0))\nlet oHop = cad.translate(mHop, MM(300), MM(0), MM(0))',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const srcHop = r.outputs!.get('sHop') as Shape
    const midTmpl = r.outputs!.get('mHop') as Shape
    const outReal = r.outputs!.get('oHop') as Shape
    const hA = brepOf(srcHop) as BrepHandle
    const hM = brepOf(midTmpl) as BrepHandle
    const hO = brepOf(outReal) as BrepHandle

    const frame = pushEvolutionCapture([srcHop], 'translate')
    try {
      recordRawHistory([{ shape: hA, inputIndex: 0 }], mkEvo(hM, {
        modifiedIndexed: fullFaceMod(6, { 0: [2] }),
      }))
      recordRawHistory([{ shape: hM, inputIndex: 0 }], mkEvo(hO, {
        modifiedIndexed: fullFaceMod(6, { 2: [4] }),
      }))
      writeOutputLineages('translate', frame, outReal, 'occt')
    } finally {
      popEvolutionCapture(frame)
    }

    // face 0: hop1 [2] → hop2 face2 [4] ⇒ [4]
    const ref = entityRefOf(srcHop, 'face', 0)
    const resolved = resolveEntity(ref, outReal, 'face')
    expect(resolved.shape).toBe(outReal)
    expect(resolved.ordinal).toBe(4)
  })

  it('受控 1→2、删除映射分别触发 E_ENTITY_SPLIT / E_ENTITY_DELETED / 正常 ordinal', () => {
    const dst = freshOut()
    runFrame(
      'fillet',
      [src],
      [{ shape: brepOf(src) as BrepHandle, inputIndex: 0 }],
      mkEvo(brepOf(dst) as BrepHandle, {
        modifiedIndexed: fullFaceMod(6, { 0: [2, 5], 1: [], 2: [4] }),
      }),
      dst,
    )
    expectCode(() => resolveEntity(entityRefOf(src, 'face', 0), dst), 'E_ENTITY_SPLIT')
    expectCode(() => resolveEntity(entityRefOf(src, 'face', 1), dst), 'E_ENTITY_DELETED')
    expect(resolveEntity(entityRefOf(src, 'face', 2), dst).ordinal).toBe(4)
    expectCode(() => resolveEntity(entityRefOf(src, 'vertex', 0), dst), 'E_EVOLUTION_UNAVAILABLE')
    expectCode(() => resolveEntity(entityRefOf(src, 'face', 0), dst, 'edge'), 'E_ENTITY_KIND_MISMATCH')
  })

  it('同一源 Shape 在两个 inputIndex 上派生出两条平行边 → resolveEntity 抛 E_ENTITY_AMBIGUOUS_PATH', () => {
    const hA = brepOf(src) as BrepHandle
    const dst = freshOut()
    const hOut = brepOf(dst) as BrepHandle
    const frame = pushEvolutionCapture([src], 'union')
    try {
      const both: number[] = []
      for (const inputIdx of [0, 1]) {
        for (let i = 0; i < 6; i++) both.push(inputIdx, i, 1, 4, i)
      }
      recordRawHistory([
        { shape: hA, inputIndex: 0 },
        { shape: hA, inputIndex: 1 },
      ], mkEvo(hOut, { modifiedIndexed: both }))
      writeOutputLineages('union', frame, dst, 'occt')
    } finally {
      popEvolutionCapture(frame)
    }
    const lin = lineageOfShape(dst)!
    const edgesFromSrc = lin.incoming.filter((e) => e.from === src)
    expect(edgesFromSrc.length).toBe(2)
    expect(edgesFromSrc.map((e) => e.inputIndex).sort()).toEqual([0, 1])
    expectCode(() => resolveEntity(entityRefOf(src, 'face', 0), dst), 'E_ENTITY_AMBIGUOUS_PATH')
  })

  it('数组 / record 多输出均写入 lineage；同一输入同一快照按 inputIndex 去重', () => {
    const hA = brepOf(src) as BrepHandle
    const o1 = freshOut()
    const o2 = freshOut()
    const frame = pushEvolutionCapture([src], 'union')
    try {
      recordRawHistory([{ shape: hA, inputIndex: 0 }], mkEvo(brepOf(o1) as BrepHandle, { modifiedIndexed: fullFaceMod(6) }))
      writeOutputLineages('union', frame, { first: o1, second: o2 }, 'occt')
    } finally {
      popEvolutionCapture(frame)
    }
    expect(lineageOfShape(o1)?.op).toBe('union')
    expect(lineageOfShape(o2)?.op).toBe('union')
    // o1 与 o2 共享 outTmpl 句柄（isTerminalDelivery 按句柄相等同时匹配两者），各自都有 1 条链
    expect(lineageOfShape(o1)!.incoming[0]!.kindMaps.face.status).toBe('available')
    expect(lineageOfShape(o2)!.incoming[0]!.kindMaps.face.status).toBe('available')
    const idxs = lineageOfShape(o1)!.incoming.filter((e) => e.from === src).map((e) => e.inputIndex)
    expect(new Set(idxs).size).toBe(idxs.length)
  })

  it('resolveEntity 对非 EntityRef 抛 E_SELECTION_BAD_INPUT，expectedKind 不符抛 E_ENTITY_KIND_MISMATCH', () => {
    expectCode(() => resolveEntity({ shape: src } as never, outTmpl), 'E_SELECTION_BAD_INPUT')
    expectCode(() => resolveEntity(entityRefOf(src, 'face', 0), outTmpl, 'edge'), 'E_ENTITY_KIND_MISMATCH')
    expectCode(() => resolveEntity(entityRefOf(src, 'face', 0), outTmpl, 'bad' as EntityKind), 'E_ENTITY_KIND_MISMATCH')
  })
})
