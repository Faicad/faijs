/**
 * api/subshape — cad.edgeN / cad.faceN / cad.vertexN 脚本面子形状入口单测
 *
 * 序号语义：1 起始，与 FreeCAD 的 `EdgeN` / `FaceN` / `VertexN` 同序号
 * （`getSubShapes(handle, kind)[n - 1]`）。
 *
 * 真值来源（FreeCAD 1.1 oracle，对 packages/fixtures/data/brp/boss-solid.brp 跑
 * `Part.read(...)` 枚举 `shape.Edges[i]` 的曲线类型 / 首末端点 / 长度）：内嵌在
 * 下方 FREECAD_BOSS_EDGES 常量里，直接逐序号对拍。
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { edgeN, faceN, vertexN } from '../../src/api/subshape'
import { solid, fromBrep, brepOf } from '../../src/shape'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { loadBrep } from '../../src/brep/brep-ops'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import SYMBOL_TABLE from '../../src/lang/symbol-table.generated'

/** FreeCAD 1.1 `Part.read(boss-solid.brp).Edges` 真值（顺序 = FreeCAD EdgeN−1）。 */
const FREECAD_BOSS_EDGES: ReadonlyArray<{ type: string; first: [number, number, number]; last: [number, number, number]; len: number }> = [
  { type: 'Line', first: [5694.288319, 10417.725083, 39439.596], last: [3694.288319, 10417.725083, 39439.596], len: 2000.0 },
  { type: 'Line', first: [5694.288319, 10278.025083, 39439.596], last: [3694.288319, 10278.025083, 39439.596], len: 2000.0 },
  { type: 'Line', first: [5694.288319, 10417.725083, 39439.596], last: [5694.288319, 10278.025083, 39439.596], len: 139.7 },
  { type: 'Line', first: [3694.288319, 10417.725083, 39439.596], last: [3694.288319, 10278.025083, 39439.596], len: 139.7 },
  { type: 'Line', first: [5694.288319, 10278.025083, 39490.396], last: [3694.288319, 10278.025083, 39490.396], len: 2000.0 },
  { type: 'Line', first: [5694.288319, 10278.025083, 39439.596], last: [5694.288319, 10278.025083, 39490.396], len: 50.8 },
  { type: 'Line', first: [3694.288319, 10278.025083, 39439.596], last: [3694.288319, 10278.025083, 39490.396], len: 50.8 },
  { type: 'Line', first: [5694.288319, 10417.725083, 39490.396], last: [3694.288319, 10417.725083, 39490.396], len: 2000.0 },
  { type: 'Line', first: [5694.288319, 10278.025083, 39490.396], last: [5694.288319, 10417.725083, 39490.396], len: 139.7 },
  { type: 'Line', first: [3694.288319, 10278.025083, 39490.396], last: [3694.288319, 10417.725083, 39490.396], len: 139.7 },
  { type: 'Line', first: [5694.288319, 10417.725083, 39490.396], last: [5694.288319, 10417.725083, 39439.596], len: 50.8 },
  { type: 'Line', first: [3694.288319, 10417.725083, 39490.396], last: [3694.288319, 10417.725083, 39439.596], len: 50.8 },
]
const FREECAD_BOSS_COUNTS = { faces: 6, edges: 12, vertices: 8 }

let kernel: BrepEngineApi

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

async function runCode(code: string, part?: string): Promise<{ shape?: Shape; failedAt?: { code?: string; message?: string } }> {
  const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
  const result = await rt.execute(code)
  if (result.failedAt) return { failedAt: result.failedAt as { code?: string; message?: string } }
  if (part === undefined) return {}
  const shape = result.outputs.get(asPartName(part)) as unknown as Shape | undefined
  if (!shape) throw new Error(`no output ${part}`)
  return { shape }
}

beforeAll(async () => {
  await initOcctWasm()
  kernel = getOcctKernel() as unknown as BrepEngineApi
}, 180000)

function fixtureSolid(name: string): Shape {
  const bytes = readFileSync(fileURLToPath(new URL(`../../../fixtures/data/brp/${name}`, import.meta.url)))
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const { solid: handle, shape: mesh } = loadBrep(kernel, buf, { allowNonSolid: true })
  return fromBrep(mesh, { solid: handle }) as unknown as Shape
}

describe('cad.edgeN / faceN / vertexN — script surface', () => {
  it('are present in the script symbol table alongside current-state entity selection ops', () => {
    expect(SYMBOL_TABLE).toHaveProperty('edgeN')
    expect(SYMBOL_TABLE).toHaveProperty('faceN')
    expect(SYMBOL_TABLE).toHaveProperty('vertexN')
    expect(SYMBOL_TABLE).toHaveProperty('face')
    expect(SYMBOL_TABLE).toHaveProperty('edge')
    expect(SYMBOL_TABLE).toHaveProperty('vertex')
    expect(SYMBOL_TABLE).toHaveProperty('select')
    expect(SYMBOL_TABLE).toHaveProperty('sharedEdge')
    expect(SYMBOL_TABLE).not.toHaveProperty('edgeRef')
    expect(SYMBOL_TABLE).not.toHaveProperty('faceRef')
  })

  it('edgeN feeds geometry Shape slots (wireFromEdges) while fillet uses EntityRef; vertexN is a vertex kind', async () => {
    const code = `
      let b = cad.box(10, 20, 30)
      let e1 = cad.edgeN(b, 1)
      let w = cad.wireFromEdges([e1])
      let f1 = cad.fillet(b, { edges: [cad.edges(b).nth(0), cad.edges(b).nth(1)], radius: 1 })
      let v = cad.vertexN(b, 1)
    `
    const { failedAt } = await runCode(code)
    expect(failedAt).toBeUndefined()
  }, 180_000)

  it('edgeN(box, n) returns the n-th sub-edge (1-based) as an edge-kind Shape', async () => {
    const { shape: box, failedAt } = await runCode(`let b = cad.box(10, 20, 30)\n`, 'b')
    expect(failedAt).toBeUndefined()
    const k = getBrepApi()
    const boxHandle = brepOf(box!) as BrepHandle
    const all = k.getSubShapes(boxHandle, 'edge') as BrepHandle[]
    for (const n of [1, Math.ceil(all.length / 2), all.length]) {
      const e = edgeN(box!, n)
      expect(k.shapeType(brepOf(e) as BrepHandle)).toBe('edge')
      expect(k.isSame(all[n - 1]!, brepOf(e) as BrepHandle)).toBe(true)
    }
    const f = faceN(box!, 1)
    expect(k.shapeType(brepOf(f) as BrepHandle)).toBe('face')
    const v = vertexN(box!, 1)
    expect(k.shapeType(brepOf(v) as BrepHandle)).toBe('vertex')
  }, 120_000)

  it('ordinal validation: 0 / 1.5 → E_SUBSHAPE_BAD_ORDINAL; 999 → E_SUBSHAPE_OUT_OF_RANGE; mesh-only → E_SUBSHAPE_NO_BREP', async () => {
    const { shape: box } = await runCode(`let b = cad.box(10, 10, 10)\n`, 'b')
    const codeOf = (fn: () => unknown): string | undefined => {
      try {
        fn()
      } catch (e) {
        return (e as { code?: string }).code
      }
      return undefined
    }
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(codeOf(() => edgeN(box!, bad))).toBe('E_SUBSHAPE_BAD_ORDINAL')
      expect(codeOf(() => faceN(box!, bad))).toBe('E_SUBSHAPE_BAD_ORDINAL')
      expect(codeOf(() => vertexN(box!, bad))).toBe('E_SUBSHAPE_BAD_ORDINAL')
    }
    let outOfRange: unknown
    try {
      edgeN(box!, 999)
    } catch (e) {
      outOfRange = e
    }
    expect((outOfRange as { code?: string }).code).toBe('E_SUBSHAPE_OUT_OF_RANGE')
    expect((outOfRange as Error).message).toMatch(/edge ordinal 999 out of range \[1, 12\]/)
    const meshOnly = solid({} as never)
    expect(codeOf(() => edgeN(meshOnly as unknown as Shape, 1))).toBe('E_SUBSHAPE_NO_BREP')
    expect(codeOf(() => faceN(meshOnly as unknown as Shape, 1))).toBe('E_SUBSHAPE_NO_BREP')
    expect(codeOf(() => vertexN(meshOnly as unknown as Shape, 1))).toBe('E_SUBSHAPE_NO_BREP')
  }, 120_000)

  it('script execution surfaces the structured failure code', async () => {
    const { failedAt } = await runCode(`let b = cad.box(10, 10, 10)\nlet e = cad.edgeN(b, 0)\n`)
    expect(failedAt).toBeDefined()
    expect(failedAt?.code).toBe('E_SUBSHAPE_BAD_ORDINAL')
  }, 120_000)
})

describe('cad.edgeN / faceN / vertexN — FreeCAD .brp ordinal parity', () => {
  it('1st / middle / last edges match FreeCAD shape.Edges[i-1] (type, endpoints, length)', () => {
    const shape = fixtureSolid('boss-solid.brp')
    const k = getBrepApi()
    const shapeHandle = brepOf(shape) as BrepHandle
    const total = k.getSubShapes(shapeHandle, 'edge').length
    expect(total).toBe(FREECAD_BOSS_COUNTS.edges)
    for (const n of [1, Math.ceil(total / 2), total]) {
      const truth = FREECAD_BOSS_EDGES[n - 1]!
      const e = edgeN(shape, n)
      const handle = brepOf(e) as BrepHandle
      expect(k.curveType(handle)).toMatch(/^line$/i)
      const params = k.curveParameters(handle)
      const pFirst = k.curvePointAtParam(handle, params.first)
      const pLast = k.curvePointAtParam(handle, params.last)
      const len = k.curveLength(handle)
      expect(len).toBeCloseTo(truth.len, 6)
      const d = (a: { x: number; y: number; z: number }, b: readonly number[]) =>
        Math.hypot(a.x - b[0]!, a.y - b[1]!, a.z - b[2]!)
      const direct = Math.max(d(pFirst, truth.first), d(pLast, truth.last))
      const swapped = Math.max(d(pFirst, truth.last), d(pLast, truth.first))
      expect(Math.min(direct, swapped)).toBeLessThan(1e-5)
    }
    expect(k.getSubShapes(shapeHandle, 'face').length).toBe(FREECAD_BOSS_COUNTS.faces)
    expect(k.getSubShapes(shapeHandle, 'vertex').length).toBe(FREECAD_BOSS_COUNTS.vertices)
    expect(k.shapeType(brepOf(faceN(shape, 1)) as BrepHandle)).toBe('face')
    expect(k.shapeType(brepOf(vertexN(shape, 1)) as BrepHandle)).toBe('vertex')
  }, 180_000)
})