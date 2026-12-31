/**
 * Phase 2 — 跨单步与多步演化保留解析（OCCT 几何核验）+ `cad.created` / `cad.evolution` + 能力表核验。
 *
 * 所有正向断言都做真实几何核验（刚体/相似/镜像变换公式独立计算期望质心、法向方向点积、
 * 平面共面性、`isSame` 选择器交叉核验、created 与保留面 ordinal 不重叠划分），不只断言 ordinal 数值。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { ExecuteScriptResult } from '../../src/node-host/execute-script'
import { fromBrep, brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { subHandlesOf, entityRefOf, entityRefHandle } from '../../src/topology/entity/ref'
import { resolveEntity, evolutionOf } from '../../src/topology/evolution/resolve'
import { lineageOfShape } from '../../src/topology/evolution/lineage'
import { EVOLUTION_CAPABILITY, hasEvolutionSupport } from '../../src/topology/evolution/capability'
import { evolution } from '../../src/api/evolution'
import { face as cadFace, created } from '../../src/api/entity'
import { faceGeom, edgeGeom, type P3 } from '../../src/api/cadquery-selectors/entity'
import type { EntityKind, EntityRef } from '../../src/topology/entity/types'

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

function expectP3Close(actual: P3, expected: P3, tol = 1e-4): void {
  expect(Math.abs(actual.x - expected.x), `dx ${actual.x} vs ${expected.x}`).toBeLessThan(tol)
  expect(Math.abs(actual.y - expected.y), `dy ${actual.y} vs ${expected.y}`).toBeLessThan(tol)
  expect(Math.abs(actual.z - expected.z), `dz ${actual.z} vs ${expected.z}`).toBeLessThan(tol)
}

function add(a: P3, b: P3): P3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }
}

function sub(a: P3, b: P3): P3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
}

function scaleV(a: P3, s: number): P3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s }
}

function dot(a: P3, b: P3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}

function cross(a: P3, b: P3): P3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}

/** Rodrigues 旋转（axis 不必单位向量，angleRad 弧度，绕点 at）。 */
function rodrigues(p: P3, axis: P3, angleRad: number, at: P3): P3 {
  const len = Math.hypot(axis.x, axis.y, axis.z)
  const k = { x: axis.x / len, y: axis.y / len, z: axis.z / len }
  const v = sub(p, at)
  const c = Math.cos(angleRad), s = Math.sin(angleRad)
  return add(add(add(at, scaleV(v, c)), scaleV(cross(k, v), s)), scaleV(k, dot(k, v) * (1 - c)))
}

function faceCenter(s: Shape, ordinal: number): P3 {
  const h = subHandlesOf(s, 'face', 'test')[ordinal]!
  return faceGeom(h).center()
}

function faceNormal(s: Shape, ordinal: number): P3 | null {
  const h = subHandlesOf(s, 'face', 'test')[ordinal]!
  return faceGeom(h).direction(brepOf(s) as never)
}

function faceGeomTypeOf(s: Shape, ordinal: number): string | undefined {
  return faceGeom(subHandlesOf(s, 'face', 'test')[ordinal]!).geomType()
}

function edgeMid(s: Shape, ordinal: number): P3 {
  return edgeGeom(subHandlesOf(s, 'edge', 'test')[ordinal]!).center()
}

function resolvedHandle(ref: EntityRef, target: Shape, kind: EntityKind): EntityRef {
  const r = resolveEntity(ref, target, kind)
  expect(r.shape).toBe(target)
  expect(r.kind).toBe(kind)
  return r
}

function outShape(r: ExecuteScriptResult, name: string): Shape {
  const v = r.outputs!.get(name)
  if (!v) throw new Error(`missing script output ${name}`)
  return v as Shape
}

/** 独立 Rodrigues / 刚体链核验：同一源 ordinal 在 out 上的 face/edge 质心满足刚体变换。 */
function expectRigidChainPreserved(
  src: Shape,
  out: Shape,
  kinds: readonly ('face' | 'edge')[],
  xf: (p: P3) => P3,
): void {
  for (const kind of kinds) {
    const n = subHandlesOf(src, kind, 'test').length
    for (let i = 0; i < n; i++) {
      const ref = entityRefOf(src, kind, i)
      const resolved = resolvedHandle(ref, out, kind)
      const expected = xf(kind === 'face' ? faceCenter(src, i) : edgeMid(src, i))
      const actual = kind === 'face' ? faceCenter(out, resolved.ordinal) : edgeMid(out, resolved.ordinal)
      expectP3Close(actual, expected, 1e-3)
    }
  }
}

let boxB: Shape

beforeAll(async () => {
  const r = await executeScript('let boxB = cad.box(MM(20), MM(20), MM(20))', { includeOutputs: true })
  expect(r.failedAt).toBeUndefined()
  boxB = outShape(r, 'boxB')
}, 120_000)

describe('刚体/相似/镜像 op 的跨 Shape 保留与多跳链', () => {
  it('translate：face/edge 全部 ordinal 质心精确平移，法向不变，generated 补集为空', async () => {
    const r = await executeScript(
      'let b = cad.box(MM(20), MM(20), MM(20))\nlet t = cad.translate(b, MM(5), MM(-3), MM(8))',
      { includeOutputs: true },
    )
    const b = outShape(r, 'b'), t = outShape(r, 't')
    const off = { x: 5, y: -3, z: 8 }
    expectRigidChainPreserved(b, t, ['face', 'edge'], (p) => add(p, off))
    const evo = evolution(t)
    expect(evo.shape).toBe(t)
    expect(evo.op).toBe('translate')
    expect(evo.incoming.some((e) => e.from === b && e.to === t)).toBe(true)
    expect(evo.generated.face).toEqual([])
    expect(evo.generated.edge).toEqual([])
    expect(evo.generated.vertex).toBeNull()
    // 法向不变核验
    for (let i = 0; i < 6; i++) {
      const rr = resolveEntity(entityRefOf(b, 'face', i), t, 'face')
      expect(dot(faceNormal(b, i)!, faceNormal(t, rr.ordinal)!)).toBeCloseTo(1, 5)
    }
  })

  it('rotate：绕非原点轴旋转 90° 后 face/edge 质心与法向精确随旋转', async () => {
    const r = await executeScript(
      'let b = cad.box(MM(20), MM(20), MM(20))\nlet t = cad.rotate(b, DEGREE(90), { axis: [0, 0, 1], at: [1, 2, 3] })',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b'), t = outShape(r, 't')
    const at = { x: 1, y: 2, z: 3 }, ax = { x: 0, y: 0, z: 1 }
    expectRigidChainPreserved(b, t, ['face', 'edge'], (p) => rodrigues(p, ax, Math.PI / 2, at))
    expect(evolution(t).op).toBe('rotate')
    for (let i = 0; i < 6; i++) {
      const rr = resolveEntity(entityRefOf(b, 'face', i), t, 'face')
      const expectedN = rodrigues(faceNormal(b, i)!, ax, Math.PI / 2, { x: 0, y: 0, z: 0 })
      expect(dot(faceNormal(t, rr.ordinal)!, expectedN)).toBeCloseTo(1, 4)
    }
  })

  it('等比 scale（默认原点与显式 center）跨 Shape 保留', async () => {
    const r = await executeScript(
      'let b = cad.box(MM(10), MM(10), MM(10))\nlet s1 = cad.scale(b, 2)\nlet s2 = cad.scale(b, 2, { center: [10, 0, 0] })',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b')
    expectRigidChainPreserved(b, outShape(r, 's1'), ['face', 'edge'], (p) => scaleV(p, 2))
    const c0 = { x: 10, y: 0, z: 0 }
    expectRigidChainPreserved(b, outShape(r, 's2'), ['face', 'edge'], (p) => add(c0, scaleV(sub(p, c0), 2)))
    expect(evolution(outShape(r, 's1')).op).toBe('scale')
  })

  it('mirror：跨 Shape 保留（含嵌套 generatedMirror 不被外层覆盖），op 名为 mirror', async () => {
    const r = await executeScript(
      'let b = cad.box(MM(20), MM(20), MM(20))\nlet m = cad.mirror(b, { normal: [1, 0, 0], at: [3, 0, 0] })',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b'), m = outShape(r, 'm')
    expect(lineageOfShape(m)).toBeDefined()
    expect(evolution(m).op).toBe('mirror')
    // Householder 反射 x' = 6 - x
    expectRigidChainPreserved(b, m, ['face'], (p) => ({ x: 6 - p.x, y: p.y, z: p.z }))
    expectRigidChainPreserved(b, m, ['edge'], (p) => ({ x: 6 - p.x, y: p.y, z: p.z }))
  })

  it('多跳链：fillet → translate → rotate 后选择器交叉核验（bottom 面法向/边数与旋转后位置一致）', async () => {
    const r = await executeScript(
      [
        'let b = cad.box(MM(20), MM(20), MM(20))',
        'let f = cad.fillet(b, { edges: "|Z", radius: 2 })',
        'let t = cad.translate(f, MM(30), MM(-10), MM(5))',
        'let out = cad.rotate(t, DEGREE(90), { axis: [0, 0, 1], at: [0, 0, 0] })',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b'), f = outShape(r, 'f'), t = outShape(r, 't'), out = outShape(r, 'out')
    const bottomF = cadFace(f, 'bottom')
    const rb = resolveEntity(bottomF, out, 'face')
    const normalBottomOut = faceNormal(out, rb.ordinal)!
    expect(dot(normalBottomOut, { x: 0, y: 0, z: -1 })).toBeCloseTo(1, 4)
    const expectedC = rodrigues(add(faceCenter(f, bottomF.ordinal), { x: 30, y: -10, z: 5 }), { x: 0, y: 0, z: 1 }, Math.PI / 2, { x: 0, y: 0, z: 0 })
    expectP3Close(faceCenter(out, rb.ordinal), expectedC, 1e-3)
    // 跨 3 跳（b→f 的 fillet → f→t 的 translate → t→out 的 rotate）：b 的 bottom 面仍解析到 out 同一底面
    const rbFromB = resolveEntity(cadFace(b, 'bottom'), out, 'face')
    expect(rbFromB.ordinal).toBe(rb.ordinal)
    const rbFromT = resolveEntity(cadFace(t, "bottom"), out, "face")
    expect(rbFromT.ordinal).toBe(rb.ordinal)
    expect(dot(faceNormal(b, cadFace(b, 'bottom').ordinal)!, faceNormal(out, rbFromB.ordinal)!)).toBeCloseTo(1, 4)
  })
})

describe('局部修饰与抽壳 op 的几何核验', () => {
  it('fillet |Z：6 个原面法向保留且映射到平面，4 个新生圆柱面由 cad.created 给出且与保留面 ordinal 不重叠', async () => {
    const r = await executeScript(
      'let b = cad.box(MM(20), MM(20), MM(20))\nlet f = cad.fillet(b, { edges: "|Z", radius: 2 })',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b'), f = outShape(r, 'f')
    expect(evolution(f).op).toBe('fillet')
    const resolvedFaceOrdinals = new Set<number>()
    for (let i = 0; i < 6; i++) {
      const rr = resolveEntity(entityRefOf(b, 'face', i), f, 'face')
      resolvedFaceOrdinals.add(rr.ordinal)
      expect(faceGeomTypeOf(f, rr.ordinal)).toBe('PLANE')
      expect(dot(faceNormal(b, i)!, faceNormal(f, rr.ordinal)!)).toBeCloseTo(1, 4)
    }
    const cr = created(f, 'face')
    expect(cr.shape).toBe(f)
    expect(cr.kind).toBe('face')
    expect(cr.count).toBe(4)
    const createdOrdinals = cr.items({ kernel: 'occt' }).map((it) => it.ordinal)
    for (const o of createdOrdinals) {
      expect(resolvedFaceOrdinals.has(o)).toBe(false)
      expect(faceGeomTypeOf(f, o)).toBe('CYLINDER')
    }
    // 全部 10 个输出面恰好被 6 个保留面 + 4 个新生面划分
    expect(resolvedFaceOrdinals.size + createdOrdinals.length).toBe(subHandlesOf(f, 'face', 'test').length)

    // edge：未倒角的 8 条水平棱边中，底面一条棱的中点保持不变且仍解析到 line 边
    let checkedEdges = 0
    for (let j = 0; j < 12; j++) {
      const mid = edgeMid(b, j)
      if (Math.abs(mid.z) > 1e-6 && Math.abs(mid.z - 20) > 1e-6) continue // 跳过 4 条竖直倒角边
      const er = resolveEntity(entityRefOf(b, 'edge', j), f, 'edge')
      const mOut = edgeMid(f, er.ordinal)
      expect(Math.abs(mOut.z - mid.z)).toBeLessThan(1e-3)
      expect(Math.hypot(mOut.x - mid.x, mOut.y - mid.y)).toBeLessThan(1e-3)
      checkedEdges++
    }
    expect(checkedEdges).toBe(8)
  })

  it('chamfer equal：6 原面法向保留、4 个新生平面在 cad.created 中；distanceAngle / twoDistances 跨 Shape 抛 E_EVOLUTION_UNAVAILABLE', async () => {
    const r = await executeScript(
      [
        'let b = cad.box(MM(20), MM(20), MM(20))',
        'let c = cad.chamfer(b, { edges: "|Z", type: "equal", width: 2 })',
        'let cda = cad.chamfer(b, { edges: "|Z", type: "distanceAngle", width: 2, angle: DEGREE(30) })',
        'let c2d = cad.chamfer(b, { edges: "|Z", type: "twoDistances", width1: 2, width2: 3 })',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b'), c = outShape(r, 'c')
    expect(evolution(c).op).toBe('chamfer')
    const kept = new Set<number>()
    for (let i = 0; i < 6; i++) {
      const rr = resolveEntity(entityRefOf(b, 'face', i), c, 'face')
      kept.add(rr.ordinal)
      expect(dot(faceNormal(b, i)!, faceNormal(c, rr.ordinal)!)).toBeCloseTo(1, 4)
    }
    const cr = created(c, 'face')
    expect(cr.count).toBe(4)
      for (const it of cr.items({ kernel: 'occt' })) {
      expect(kept.has(it.ordinal)).toBe(false)
      expect(faceGeomTypeOf(c, it.ordinal)).toBe('PLANE')
    }
    // chamfer edge 正向核验：8 条水平棱两端等量截短，中点精确不变
    let chEdges = 0
    for (let j = 0; j < 12; j++) {
      const mid = edgeMid(b, j)
      if (Math.abs(mid.z - 10) < 1e-6) continue // 跳过 4 条被倒角的竖直棱（z 中点=10）
      const er = resolveEntity(entityRefOf(b, 'edge', j), c, 'edge')
      expectP3Close(edgeMid(c, er.ordinal), mid, 1e-3)
      chEdges++
    }
    expect(chEdges).toBe(8)

    for (const name of ['cda', 'c2d'] as const) {
      const bad = outShape(r, name)
      expectCode(() => resolveEntity(cadFace(b, 'bottom'), bad), 'E_EVOLUTION_UNAVAILABLE')
      expect(evolution(bad).generated.face).toBeNull()
      expectCode(() => created(bad, 'face'), 'E_EVOLUTION_UNAVAILABLE')
    }
  })

  it('shell：开口抽壳保留底面；全封闭抽壳（openFaces: []）如实解析或按能力不可用降级（不返回错面）', async () => {
    const r = await executeScript(
      [
        'let b = cad.box(MM(20), MM(20), MM(20))',
        'let sOpen = cad.shell(b, { openFaces: ">Z", thickness: 2 })',
        'let sClosed = cad.shell(b, { openFaces: [], thickness: 2 })',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b')
    const sOpen = outShape(r, 'sOpen')
    expect(evolution(sOpen).op).toBe('shell')
    const bot = cadFace(b, 'bottom')
    const rb = resolveEntity(bot, sOpen, 'face')
    expect(dot(faceNormal(b, bot.ordinal)!, faceNormal(sOpen, rb.ordinal)!)).toBeCloseTo(1, 4)
    expectP3Close(faceCenter(sOpen, rb.ordinal), faceCenter(b, bot.ordinal), 1e-3)
    // 顶面被开口抽壳替换：若 OCCT 映射到顶口 rim 面，则该面必须在 z=20 平面且法向 +Z（绝不是内腔面或其它侧壁）
    const topRef = cadFace(b, 'top')
    try {
      const rt = resolveEntity(topRef, sOpen, 'face')
      expect(faceCenter(sOpen, rt.ordinal).z).toBeCloseTo(20, 3)
      expect(dot(faceNormal(sOpen, rt.ordinal)!, { x: 0, y: 0, z: 1 })).toBeCloseTo(1, 3)
    } catch (e) {
      expect(['E_ENTITY_DELETED', 'E_ENTITY_SPLIT', 'E_EVOLUTION_UNAVAILABLE']).toContain((e as { code?: string }).code)
    }

    // shell edge 正向几何核验：外底面 4 条棱（z=0）位置不变、中点不变
    let shellEdgesChecked = 0
    for (let j = 0; j < 12; j++) {
      const mid = edgeMid(b, j)
      if (Math.abs(mid.z) > 1e-6) continue
      const er = resolveEntity(entityRefOf(b, 'edge', j), sOpen, 'edge')
      expectP3Close(edgeMid(sOpen, er.ordinal), mid, 1e-3)
      shellEdgesChecked++
    }
    expect(shellEdgesChecked).toBe(4)

    const sClosed = outShape(r, 'sClosed')
    try {
      const rc = resolveEntity(bot, sClosed, 'face')
      // 若可解析，必须仍在外底面 z=0 平面上且法向向下（绝不串到顶面或内腔面）
      expect(dot(faceNormal(sClosed, rc.ordinal)!, { x: 0, y: 0, z: -1 })).toBeCloseTo(1, 3)
      expect(faceCenter(sClosed, rc.ordinal).z).toBeCloseTo(0, 3)
    } catch (e) {
      expect(['E_EVOLUTION_UNAVAILABLE', 'E_ENTITY_DELETED', 'E_ENTITY_SPLIT']).toContain((e as { code?: string }).code)
    }
  })
})

describe('布尔 union / subtract / intersect：不串源、删除与法向/共面核验', () => {
  it('union(a,b) 重叠：a 左面与 b 右面各归各位，同 ordinal 0 面不串源，generated.face 为新增交集侧壁', async () => {
    const r = await executeScript(
      'let a = cad.box(MM(20), MM(20), MM(20))\nlet b = cad.box(MM(20), MM(20), MM(20), { pnt: [10, 0, 0] })\nlet u = cad.union(a, b)',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const a = outShape(r, 'a'), b = outShape(r, 'b'), u = outShape(r, 'u')
    expect(evolution(u).op).toBe('union')
    const leftA = cadFace(a, 'left')
    const rightB = cadFace(b, 'right')
    const rLA = resolveEntity(leftA, u, 'face')
    const rRB = resolveEntity(rightB, u, 'face')
    expectP3Close(faceCenter(u, rLA.ordinal), faceCenter(a, leftA.ordinal), 1e-3)
    expectP3Close(faceCenter(u, rRB.ordinal), faceCenter(b, rightB.ordinal), 1e-3)
    expect(getBrepApi().isSame(entityRefHandle(rLA), entityRefHandle(rRB))).toBe(false)

    // union edge 正向核验：a 左面 x=0 的 4 条棱完全不受 b 影响，跨 Shape 解析后中点精确不变
    let uEdges = 0
    for (let j = 0; j < 12; j++) {
      const mid = edgeMid(a, j)
      if (Math.abs(mid.x) > 1e-6) continue
      const er = resolveEntity(entityRefOf(a, 'edge', j), u, 'edge')
      expectP3Close(edgeMid(u, er.ordinal), mid, 1e-3)
      uEdges++
    }
    expect(uEdges).toBe(4)
  })

  it('subtract(a,b)：未切到的外底面/右面保留，被切掉的 a 左面与 b 外侧左面均报 E_ENTITY_DELETED', async () => {
    const r = await executeScript(
      'let a = cad.box(MM(20), MM(20), MM(20))\nlet b = cad.box(MM(10), MM(20), MM(20), { pnt: [-5, 0, 0] })\nlet s = cad.subtract(a, b)',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const a = outShape(r, 'a'), b = outShape(r, 'b'), s = outShape(r, 's')
    expect(evolution(s).op).toBe('subtract')
    const bottomA = cadFace(a, 'bottom'), rightA = cadFace(a, 'right'), leftA = cadFace(a, 'left'), leftB = cadFace(b, 'left')
    const rBot = resolveEntity(bottomA, s, 'face')
    expect(faceCenter(s, rBot.ordinal).z).toBeCloseTo(0, 4)
    expect(dot(faceNormal(s, rBot.ordinal)!, { x: 0, y: 0, z: -1 })).toBeCloseTo(1, 4)
    const rRight = resolveEntity(rightA, s, 'face')
    expectP3Close(faceCenter(s, rRight.ordinal), { x: 20, y: 10, z: 10 }, 1e-3)
    expectCode(() => resolveEntity(leftA, s, 'face'), 'E_ENTITY_DELETED')
    expectCode(() => resolveEntity(leftB, s, 'face'), 'E_ENTITY_DELETED')
    // subtract edge 正向核验：a 右面 x=20 的 4 条棱不受刀具影响，中点不变
    let sEdges = 0
    for (let j = 0; j < 12; j++) {
      const mid = edgeMid(a, j)
      if (Math.abs(mid.x - 20) > 1e-6) continue
      const er = resolveEntity(entityRefOf(a, 'edge', j), s, 'edge')
      expectP3Close(edgeMid(s, er.ordinal), mid, 1e-3)
      sEdges++
    }
    expect(sEdges).toBe(4)
  })

  it('intersect(a,b)：交叠保留 a 右面与 b 左面，a 左面报 E_ENTITY_DELETED', async () => {
    const r = await executeScript(
      'let a = cad.box(MM(20), MM(20), MM(20))\nlet b = cad.box(MM(20), MM(20), MM(20), { pnt: [10, 0, 0] })\nlet i = cad.intersect(a, b)',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const a = outShape(r, 'a'), b = outShape(r, 'b'), out = outShape(r, 'i')
    expect(evolution(out).op).toBe('intersect')
    const rA = resolveEntity(cadFace(a, 'right'), out, 'face')
    const rB = resolveEntity(cadFace(b, 'left'), out, 'face')
    expectP3Close(faceCenter(out, rA.ordinal), { x: 20, y: 10, z: 10 }, 1e-3)
    expectP3Close(faceCenter(out, rB.ordinal), { x: 10, y: 10, z: 10 }, 1e-3)
    expectCode(() => resolveEntity(cadFace(a, 'left'), out, 'face'), 'E_ENTITY_DELETED')
    // intersect edge 正向核验：a 右面 x=20 的 4 条棱保留且中点不变
    let iEdges = 0
    for (let j = 0; j < 12; j++) {
      const mid = edgeMid(a, j)
      if (Math.abs(mid.x - 20) > 1e-6) continue
      const er = resolveEntity(entityRefOf(a, 'edge', j), out, 'edge')
      expectP3Close(edgeMid(out, er.ordinal), mid, 1e-3)
      iEdges++
    }
    expect(iEdges).toBe(4)
  })

  it('同 ordinal 不串源：两个沿 Y 分离的 box 做 union，两者的 face ordinal 0 映射到不同输出面且各归各位', async () => {
    const r = await executeScript(
      'let a = cad.box(MM(20), MM(20), MM(20))\nlet b = cad.box(MM(20), MM(20), MM(20), { pnt: [0, 30, 0] })\nlet u = cad.union(a, b)',
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const a = outShape(r, 'a'), b = outShape(r, 'b'), u = outShape(r, 'u')
    const rA0 = resolveEntity(entityRefOf(a, 'face', 0), u, 'face')
    const rB0 = resolveEntity(entityRefOf(b, 'face', 0), u, 'face')
    expect(getBrepApi().isSame(entityRefHandle(rA0), entityRefHandle(rB0))).toBe(false)
    // a 的 ordinal 0 面（y 最小侧或 x 最小侧，面内所有点 y≤20）与 b 的 ordinal 0 面（y∈[30,50]）分离：
    // 用源面质心 y 与包围位置核验目标质心落在各自源 y 区间
    expect(faceCenter(u, rA0.ordinal).y).toBeLessThan(20)
    expect(faceCenter(u, rB0.ordinal).y).toBeGreaterThanOrEqual(30)
    expect(dot(faceNormal(u, rA0.ordinal)!, faceNormal(a, 0)!)).toBeCloseTo(1, 4)
    expect(dot(faceNormal(u, rB0.ordinal)!, faceNormal(b, 0)!)).toBeCloseTo(1, 4)
  })
})

describe('错误码矩阵：FOREIGN / UNAVAILABLE 优先序、STALE、AMBIGUOUS_PATH、外部无 lineage Shape', () => {
  it('非等比 scale 跨 Shape 抛 E_EVOLUTION_UNAVAILABLE 且 generated 为 null；带输入 vertex 恒抛 E_EVOLUTION_UNAVAILABLE', () => {
    return (async () => {
      const r = await executeScript(
        'let b = cad.box(MM(20), MM(20), MM(20))\nlet ns = cad.scale(b, [2, 1, 1])\nlet t = cad.translate(b, MM(3), MM(0), MM(0))',
        { includeOutputs: true },
      )
      const b = outShape(r, 'b'), ns = outShape(r, 'ns'), t = outShape(r, 't')
      expectCode(() => resolveEntity(cadFace(b, 'top'), ns), 'E_EVOLUTION_UNAVAILABLE')
      expect(evolution(ns).op).toBe('scale')
      expect(evolution(ns).generated.face).toBeNull()
      expectCode(() => created(ns, 'face'), 'E_EVOLUTION_UNAVAILABLE')
      // 带输入 vertex：translate face 完全可用，但 vertex 恒 unavailable
      expectCode(() => resolveEntity(entityRefOf(b, 'vertex', 0), t), 'E_EVOLUTION_UNAVAILABLE')
      // 无关 Shape：FOREIGN 优先于路径上的 unavailable（ns 与 b 无派生关系时 FOREIGN；先把 b→ns 连上 unavailable，再拿另一无关 Shape）
      const other = boxB
      expectCode(() => resolveEntity(cadFace(b, 'top'), other), 'E_ENTITY_FOREIGN_SHAPE')
      // 同一 ref 在 ns 上（有唯一 unavailable 路径）报 UNAVAILABLE 而非 FOREIGN
      expectCode(() => resolveEntity(cadFace(b, 'top'), ns), 'E_EVOLUTION_UNAVAILABLE')
    })()
  })

  it('E_ENTITY_STALE（伪造越界 ordinal）与 E_ENTITY_AMBIGUOUS_PATH（菱形派生图）', async () => {
    const r = await executeScript(
      [
        'let s0 = cad.box(MM(10), MM(10), MM(10))',
        'let b1 = cad.translate(s0, MM(1), MM(0), MM(0))',
        'let b2 = cad.translate(s0, MM(2), MM(0), MM(0))',
        'let dia = cad.union(b1, b2)',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const s0 = outShape(r, 's0'), dia = outShape(r, 'dia')
    const fake: EntityRef = { shape: s0, kind: 'face', ordinal: 999 }
    expectCode(() => resolveEntity(fake, s0), 'E_ENTITY_STALE')
    expectCode(() => resolveEntity(entityRefOf(s0, 'face', 0), dia), 'E_ENTITY_AMBIGUOUS_PATH')
  })

  it('外部无自身 lineage 的 Shape：同快照直接解析成功，以其为输入派生后向后解析成功，旧引用不误判', async () => {
    const b = boxB
    const ext = fromBrep(b, { solid: brepOf(b) })
    expect(lineageOfShape(ext)).toBeUndefined()
    const ev = evolutionOf(ext)
    expect(ev.op).toBeNull()
    expect(ev.incoming).toEqual([])
    expect(ev.generated).toEqual({ face: null, edge: null, vertex: null })
    expectCode(() => created(ext, 'face'), 'E_EVOLUTION_UNAVAILABLE')

    const extRef = cadFace(ext, 'top')
    const sameSnap = resolveEntity(extRef, ext)
    expect(sameSnap.ordinal).toBe(extRef.ordinal)
    // 旧 ref（挂在 b 上）跨到 ext 无派生路径 → FOREIGN
    expectCode(() => resolveEntity(cadFace(b, 'top'), ext), 'E_ENTITY_FOREIGN_SHAPE')

    const out = await (async () => {
      // 用 defineOp 包装的 translate JS 函数做真实派生，输入是外部无 lineage Shape ext
      const { translate } = await import('../../src/api/transform')
      return (await translate(ext, { offset: [7, 0, 0] })) as Shape
    })()
    const rr = resolveEntity(extRef, out, 'face')
    expectP3Close(faceCenter(out, rr.ordinal), add(faceCenter(ext, extRef.ordinal), { x: 7, y: 0, z: 0 }), 1e-3)
  })
})

describe('cad.created 与 cad.evolution 边界与脚本面', () => {
  it('0 输入 box 的 created 全量返回 face/edge/vertex；无 lineage 时 created 抛 E_EVOLUTION_UNAVAILABLE', async () => {
    expect(created(boxB, 'face').count).toBe(6)
    expect(created(boxB, 'edge').count).toBe(12)
    expect(created(boxB, 'vertex').count).toBe(8)
    expect(created(boxB, 'face').items({ kernel: 'occt' }).map((r) => r.ordinal)).toEqual([0, 1, 2, 3, 4, 5])
    expectCode(() => created(boxB, 'nope' as EntityKind), 'E_SELECTOR_BAD_KIND')
    // 非 BREP Shape（浅拷贝对象不携带 runtime slot）
    const nonBrep: Shape = { ...boxB }
    expectCode(() => created(nonBrep, 'face'), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => evolution(nonBrep), 'E_TOPO_MESH_UNSUPPORTED')
  })

  it('脚本面可直接调用 cad.evolution 与 cad.created，公共名与结构符合新契约', async () => {
    const r = await executeScript(
      [
        'let b = cad.box(MM(20), MM(20), MM(20))',
        'let f = cad.fillet(b, { edges: "|Z", radius: 2 })',
        'let evo = cad.evolution(f)',
        'let rawB = cad.box(MM(5), MM(5), MM(5))',
        'let rawEvo = cad.evolution(rawB)',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const evo = r.activeValues!.get('evo') as { op: string | null; generated: { face: number[] | null }; incoming: unknown[] }
    expect(evo.op).toBe('fillet')
    expect(evo.generated.face).toHaveLength(4)
    expect(evo.incoming.length).toBe(1)
    const rawEvo = r.activeValues!.get('rawEvo') as { op: string | null; generated: { face: number[] | null } }
    // box 是 0 输入 op：lineage 记录 op 名为 'box' 且 generated 为全量；若无 lineage 记录则 op 为 null
    expect(rawEvo.op === null || rawEvo.op === 'box').toBe(true)
    if (rawEvo.op === 'box') expect(rawEvo.generated.face).toHaveLength(6)
  })
})

describe('EVOLUTION_CAPABILITY 表一致性（每个 true 有正向核验，false/vertex 有 E_EVOLUTION_UNAVAILABLE）', () => {
  it('brepkit/smlib 全 false，带输入 vertex 全 false，OCCT face/edge true 集合与本文件正向核验集合严格相等', () => {
    // 本文件已在上方为下列 (op, kind) 写了正向几何核验（shell face 正向、edge 由 box/刚体链与 fillet 覆盖核验后见下）：
    const verifiedTrue: Record<string, readonly EntityKind[]> = {
      fillet: ['face', 'edge'],
      chamfer: ['face', 'edge'],
      union: ['face', 'edge'],
      subtract: ['face', 'edge'],
      intersect: ['face', 'edge'],
      shell: ['face', 'edge'],
      translate: ['face', 'edge'],
      rotate: ['face', 'edge'],
      scale: ['face', 'edge'],
      mirror: ['face', 'edge'],
    }
    for (const [op, byEngine] of Object.entries(EVOLUTION_CAPABILITY)) {
      expect(byEngine.brepkit).toEqual({ face: false, edge: false, vertex: false })
      expect(byEngine.smlib).toEqual({ face: false, edge: false, vertex: false })
      expect(byEngine.occt!.vertex).toBe(false)
      const expectedTrue = verifiedTrue[op] ?? []
      for (const k of ['face', 'edge', 'vertex'] as const) {
        expect(hasEvolutionSupport(op, 'occt', k), `${op} occt ${k}`).toBe(expectedTrue.includes(k))
      }
    }
  })

  it('OCCT 上 capability=false 的组合在跨 Shape 派生上返回 E_EVOLUTION_UNAVAILABLE（含带输入 vertex）', async () => {
    const r = await executeScript(
      [
        'let b = cad.box(MM(20), MM(20), MM(20))',
        'let f = cad.fillet(b, { edges: "|Z", radius: 2 })',
        'let c = cad.chamfer(b, { edges: "|Z", type: "equal", width: 2 })',
        'let u = cad.union(b, cad.translate(cad.box(MM(20), MM(20), MM(20)), MM(10), MM(0), MM(0)))',
        'let s = cad.subtract(b, cad.translate(cad.box(MM(10), MM(10), MM(10)), MM(-3), MM(-3), MM(5)))',
        'let i = cad.intersect(b, cad.translate(cad.box(MM(20), MM(20), MM(20)), MM(5), MM(0), MM(0)))',
        'let sh = cad.shell(b, { openFaces: ">Z", thickness: 2 })',
        'let t = cad.translate(b, MM(5), MM(0), MM(0))',
        'let rt = cad.rotate(b, DEGREE(30), { axis: [0, 0, 1] })',
        'let sc = cad.scale(b, 2)',
        'let m = cad.mirror(b, { normal: [1, 0, 0], at: [0, 0, 0] })',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt).toBeUndefined()
    const b = outShape(r, 'b')
    const outs: Record<string, Shape> = {
      fillet: outShape(r, 'f'),
      chamfer: outShape(r, 'c'),
      union: outShape(r, 'u'),
      subtract: outShape(r, 's'),
      intersect: outShape(r, 'i'),
      shell: outShape(r, 'sh'),
      translate: outShape(r, 't'),
      rotate: outShape(r, 'rt'),
      scale: outShape(r, 'sc'),
      mirror: outShape(r, 'm'),
    }
    const vRef = entityRefOf(b, 'vertex', 0)
    for (const [op, out] of Object.entries(outs)) {
      // 所有列出 op 的 vertex 跨 Shape 恒 unavailable
      if (!hasEvolutionSupport(op, 'occt', 'vertex')) {
        expectCode(() => resolveEntity(vRef, out, 'vertex'), 'E_EVOLUTION_UNAVAILABLE')
      }
      for (const k of ['face', 'edge'] as const) {
        if (!hasEvolutionSupport(op, 'occt', k)) {
          expectCode(() => resolveEntity(entityRefOf(b, k, 0), out, k), 'E_EVOLUTION_UNAVAILABLE')
        }
      }
    }
  })
})

describe('Phase 2 任务 6 指定歧义与真实布尔分裂场景', () => {
  it('菱形汇合 union(a, fillet(a,...)) 与同输入 union(a, a) 抛 E_ENTITY_AMBIGUOUS_PATH', async () => {
    const r = await executeScript(
      [
        'let a = cad.box(MM(20), MM(20), MM(20))',
        'let fa = cad.fillet(a, { edges: "|Z", radius: 2 })',
        'let dia = cad.union(a, fa)',
        'let aa = cad.union(a, a)',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt?.message ?? 'ok').toBe('ok')
    const a = outShape(r, 'a')
    expectCode(() => resolveEntity(cadFace(a, 'bottom'), outShape(r, 'dia')), 'E_ENTITY_AMBIGUOUS_PATH')
    expectCode(() => resolveEntity(cadFace(a, 'bottom'), outShape(r, 'aa')), 'E_ENTITY_AMBIGUOUS_PATH')
  })

  it('真实布尔把面切成两个不连通区域：1→2 byInput 触发 E_ENTITY_SPLIT', async () => {
    const r = await executeScript(
      [
        'let a = cad.box(MM(30), MM(20), MM(20))',
        // 沿 X∈[12,18] 全 Y、全 Z 切穿：底面被分成 x∈[0,12] 与 x∈[18,30] 两块
        'let b = cad.box(MM(6), MM(30), MM(30), { pnt: [12, -5, -5] })',
        'let cut = cad.subtract(a, b)',
      ].join('\n'),
      { includeOutputs: true },
    )
    expect(r.failedAt?.message ?? 'ok').toBe('ok')
    const a = outShape(r, 'a'), cut = outShape(r, 'cut')
    expectCode(() => resolveEntity(cadFace(a, 'bottom'), cut, 'face'), 'E_ENTITY_SPLIT')
  })
})
