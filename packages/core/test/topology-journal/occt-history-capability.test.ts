/**
 * R1.1 — OCCT native `*Indexed` history go/no-go capability matrix.
 *
 * Every assertion below records a **measured kernel fact**, not a fabricated
 * role. The matrix drives R3 operator mappings and `hasRoleSupport`:
 *
 * | channel | OCCT fact (2026-12-27, occt-wasm 5.28.0) | go/no-go |
 * |---|---|---|
 * | face modified/generated/deleted `*Indexed` | populated (kind=4) | GO |
 * | edge modified/generated/deleted `*Indexed` | populated (kind=6) | GO |
 * | `edgeGeneratedIndexed` → face target (kind=4) | populated for fillet/chamfer | GO: exact parent-edge → generated-face causal link |
 * | vertex `*Indexed` target (kind=7) | only in boolean `generatedIndexed`/`edgeGeneratedIndexed` (new vertices); no vertex modified/deleted/unchanged channel | NO_GO for full durable vertex identity |
 * | multi-input `(inputIndex, ordinal)` buckets | 0=A, 1=B, disjoint | GO |
 * | `extrudeWithHistory` / `sweepWithHistory` / `loftWithHistory` | `edgeGeneratedIndexed` maps profile edge ordinal → generated wall face ordinal; `firstShapeIndexed`/`lastShapeIndexed` give caps | GO (R0's "no kernel face history" premise was false; R3 must use these channels, never output-array indices) |
 * | pattern definition-slot mapping | `linearPattern` returns per-slot solids; every slot face hash survives fuse 6/6 | GO: exact `(slot k, inOrdinal i)` → result position via hash, no centroid/label guessing |
 * | `subShapeHashes` ↔ `getSubShapes` | equal length, unique hashes | GO |
 *
 * GOTCHA: `edgeGeneratedIndexed` and `edgeDeletedIndexed` can both mention the
 * same input edge (fillet edge 0 is replaced by generated face 2). An unchanged
 * matcher must treat "mentioned in any channel" as authoritative and never
 * re-infer survival from hash equality alone.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import type { OcctKernel, ShapeHandle } from 'occt-wasm'
import { initOcctWasm, getKernel } from '../../src/occt-kernel/occtKernel'
import { BREP_HASH_BOUND, type BrepEvolutionData } from '../../src/brep/engine/types'

/** Native occt-wasm EvolutionData (ShapeHandle brand) — the platform boundary type. */
type Evolution = Omit<BrepEvolutionData, 'result'> & { readonly result: ShapeHandle }
type SubKind = 'vertex' | 'edge' | 'face'

let k: OcctKernel

beforeAll(async () => {
  await initOcctWasm()
  k = getKernel()
}, 120_000)

/** `getSubShapes(shape, kind)` 0-based ordinal → hash. */
function hashesOf(shape: ShapeHandle, kind: SubKind): number[] {
  return Array.from(k.subShapeHashes(shape, kind, BREP_HASH_BOUND))
}

/** Decode `[input, ordinal, count, (kind, position)...] × N`. */
function parseIndexed(list: readonly number[] | undefined): Array<{ input: number; ordinal: number; targets: Array<{ kind: number; position: number }> }> {
  const out: Array<{ input: number; ordinal: number; targets: Array<{ kind: number; position: number }> }> = []
  if (!list) return out
  let i = 0
  while (i + 3 <= list.length) {
    const input = list[i]!
    const ordinal = list[i + 1]!
    const count = list[i + 2]!
    const targets: Array<{ kind: number; position: number }> = []
    let j = i + 3
    for (let c = 0; c < count && j + 1 < list.length; c++) {
      targets.push({ kind: list[j]!, position: list[j + 1]! })
      j += 2
    }
    out.push({ input, ordinal, targets })
    i = j
  }
  return out
}

/** Decode `[input, ordinal]` pairs. */
function parsePairs(list: readonly number[] | undefined): Array<[number, number]> {
  const out: Array<[number, number]> = []
  if (!list) return out
  for (let i = 0; i + 1 < list.length; i += 2) out.push([list[i]!, list[i + 1]!])
  return out
}

/** Decode segmented `[inHash, count, outHash...] × N` into a hash→hash[] map. */
function parseSegmented(list: readonly number[]): Map<number, number[]> {
  const map = new Map<number, number[]>()
  let i = 0
  while (i + 1 < list.length) {
    const key = list[i]!
    const count = list[i + 1]!
    map.set(key, list.slice(i + 2, i + 2 + Math.max(0, count)))
    i += 2 + Math.max(0, count)
  }
  return map
}

/** All target kind numbers present in every `*Indexed` list of one evolution. */
function allTargetKinds(evo: Evolution): Set<number> {
  const kinds = new Set<number>()
  for (const field of ['modifiedIndexed', 'generatedIndexed', 'edgeModifiedIndexed', 'edgeGeneratedIndexed'] as const) {
    for (const entry of parseIndexed(evo[field])) {
      for (const t of entry.targets) kinds.add(t.kind)
    }
  }
  return kinds
}

/** Compare sorted numeric arrays as sets (order-independent equality). */
function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  const x = [...a].sort((p, q) => p - q)
  const y = [...b].sort((p, q) => p - q)
  return x.length === y.length && x.every((v, i) => v === y[i])
}

function box(): ShapeHandle {
  return k.makeBox(10, 10, 10)
}

describe('R1.1 OCCT 原生历史核对表（go/no-go 实证）', () => {
  it('subShapeHashes 与 getSubShapes 在 face/edge/vertex 上逐下标一一对应且无重复', () => {
    const s = box()
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      const handles = k.getSubShapes(s, kind)
      const hs = hashesOf(s, kind)
      expect(hs.length, kind).toBe(handles.length)
      expect(new Set(hs).size, kind).toBe(hs.length)
    }
    k.release(s)
  })

  it('filletWithHistory: edgeGeneratedIndexed 给出生成面 ← 唯一父边的因果证据，且与 hash 分段映射同序', () => {
    const s = box()
    const edges = k.getSubShapes(s, 'edge')
    const inFaceHashes = hashesOf(s, 'face')
    const inEdgeHashes = hashesOf(s, 'edge')
    const evo = k.filletWithHistory(s, [edges[0]!], 1, inFaceHashes, BREP_HASH_BOUND)

    // 实测：输入边 0 被替换为输出面 2（kind=4），另有 4 条输入边改型、8 条输入边删除。
    expect(parseIndexed(evo.edgeGeneratedIndexed)).toEqual([
      { input: 0, ordinal: 0, targets: [{ kind: 4, position: 2 }] },
    ])
    expect(parseIndexed(evo.modifiedIndexed).length).toBeGreaterThan(0)
    expect(parseIndexed(evo.edgeModifiedIndexed).length).toBeGreaterThan(0)
    expect(parsePairs(evo.edgeDeletedIndexed).length).toBeGreaterThan(0)

    // 同序性铁证：*Indexed 的 (input, ordinal)→target position 换成 hash 后，
    // 与 hash 分段 `modified` / `edgeModified` / `edgeGenerated` 逐键一致。
    const idxFaceMod = new Map<number, number[]>()
    for (const e of parseIndexed(evo.modifiedIndexed)) {
      const h = inFaceHashes[e.ordinal]
      if (h === undefined) continue
      idxFaceMod.set(h, e.targets.filter((t) => t.kind === 4).map((t) => hashesOf(evo.result, 'face')[t.position]!))
    }
    const hashFaceMod = parseSegmented(evo.modified)
    expect([...idxFaceMod.keys()].sort((a, b) => a - b)).toEqual([...hashFaceMod.keys()].sort((a, b) => a - b))
    for (const [h, outs] of hashFaceMod) expect(sameNumbers(idxFaceMod.get(h)!, outs)).toBe(true)

    const idxEdgeMod = new Map<number, number[]>()
    for (const e of parseIndexed(evo.edgeModifiedIndexed)) {
      const h = inEdgeHashes[e.ordinal]
      if (h === undefined) continue
      idxEdgeMod.set(h, e.targets.filter((t) => t.kind === 6).map((t) => hashesOf(evo.result, 'edge')[t.position]!))
    }
    const hashEdgeMod = parseSegmented(evo.edgeModified)
    expect([...idxEdgeMod.keys()].sort((a, b) => a - b)).toEqual([...hashEdgeMod.keys()].sort((a, b) => a - b))
    for (const [h, outs] of hashEdgeMod) expect(sameNumbers(idxEdgeMod.get(h)!, outs)).toBe(true)

    const idxEdgeGen = new Map<number, number[]>()
    for (const e of parseIndexed(evo.edgeGeneratedIndexed)) {
      const h = inEdgeHashes[e.ordinal]
      if (h === undefined) continue
      idxEdgeGen.set(h, e.targets.map((t) => hashesOf(evo.result, t.kind === 4 ? 'face' : 'edge')[t.position]!))
    }
    const hashEdgeGen = parseSegmented(evo.edgeGenerated)
    expect([...idxEdgeGen.keys()].sort((a, b) => a - b)).toEqual([...hashEdgeGen.keys()].sort((a, b) => a - b))
    for (const [h, outs] of hashEdgeGen) expect(sameNumbers(idxEdgeGen.get(h)!, outs)).toBe(true)

    // 实测：生成面 2 确为过渡圆柱面，可据此确认因果通道指向真实过渡面。
    expect(k.surfaceType(k.getSubShapes(evo.result, 'face')[2]!)).toMatch(/cylind/i)
    expect(allTargetKinds(evo).has(7)).toBe(false)
    k.release(evo.result)
    k.release(s)
  })

  it('chamferWithHistory 与 fillet 同构：edgeGeneratedIndexed 指向生成面 2（kind=4）', () => {
    const s = box()
    const edges = k.getSubShapes(s, 'edge')
    const evo = k.chamferWithHistory(s, [edges[0]!], 1, hashesOf(s, 'face'), BREP_HASH_BOUND)
    expect(parseIndexed(evo.edgeGeneratedIndexed)).toEqual([
      { input: 0, ordinal: 0, targets: [{ kind: 4, position: 2 }] },
    ])
    expect(parseIndexed(evo.modifiedIndexed).length).toBe(4)
    expect(parseIndexed(evo.edgeModifiedIndexed).length).toBe(4)
    expect(allTargetKinds(evo).has(7)).toBe(false)
    k.release(evo.result)
    k.release(s)
  })

  it('shellWithHistory(open): modifiedIndexed/generatedIndexed/edgeGeneratedIndexed 均填充，kind 仅 4/6', () => {
    const s = box()
    const faces = k.getSubShapes(s, 'face')
    const evo = k.shellWithHistory(s, [faces[0]!], 0.5, 1e-3, hashesOf(s, 'face'), BREP_HASH_BOUND)
    expect(parseIndexed(evo.modifiedIndexed)).toEqual([
      { input: 0, ordinal: 0, targets: [{ kind: 4, position: 5 }] },
    ])
    expect(parseIndexed(evo.generatedIndexed).length).toBeGreaterThan(0)
    expect(parseIndexed(evo.edgeGeneratedIndexed).every((e) => e.targets.every((t) => t.kind === 6))).toBe(true)
    expect(allTargetKinds(evo)).toEqual(new Set([4, 6]))
    k.release(evo.result)
    k.release(s)
  })

  it('translate/rotate/mirror/scale(uniform): face 与 edge 均 1:1 全覆盖，无 vertex 目标', () => {
    const s = box()
    const inFaces = hashesOf(s, 'face')
    const inEdges = hashesOf(s, 'edge')
    const evos: Evolution[] = [
      k.translateWithHistory(s, 5, 0, 0, inFaces, BREP_HASH_BOUND),
      k.rotateWithHistory(s, { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }, Math.PI / 6, inFaces, BREP_HASH_BOUND),
      k.mirrorWithHistory(s, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, inFaces, BREP_HASH_BOUND),
      k.scaleWithHistory(s, { x: 0, y: 0, z: 0 }, 2, inFaces, BREP_HASH_BOUND),
    ]
    for (const evo of evos) {
      const fm = parseIndexed(evo.modifiedIndexed)
      const em = parseIndexed(evo.edgeModifiedIndexed)
      expect(fm.length).toBe(inFaces.length)
      expect(em.length).toBe(inEdges.length)
      expect(fm.map((e) => [e.input, e.ordinal])).toEqual(inFaces.map((_, i) => [0, i]))
      expect(em.map((e) => [e.input, e.ordinal])).toEqual(inEdges.map((_, i) => [0, i]))
      expect(fm.every((e) => e.targets.length === 1 && e.targets[0]!.kind === 4 && e.targets[0]!.position === e.ordinal)).toBe(true)
      expect(em.every((e) => e.targets.length === 1 && e.targets[0]!.kind === 6 && e.targets[0]!.position === e.ordinal)).toBe(true)
      expect(allTargetKinds(evo)).toEqual(new Set([4, 6]))
      k.release(evo.result)
    }
    k.release(s)
  })

  it('fuse/cut/intersect: 双输入 (inputIndex, ordinal) 分桶不串桶，位置与输出同序', () => {
    const a = box()
    const cyl = k.makeCylinder(2, 20)
    const b = k.translate(cyl, 5, 5, -5)
    const unionHashes = [...new Set([...hashesOf(a, 'face'), ...hashesOf(b, 'face')])]
    const evos: Evolution[] = [
      k.fuseWithHistory(a, b, unionHashes, BREP_HASH_BOUND),
      k.cutWithHistory(a, b, unionHashes, BREP_HASH_BOUND),
      k.intersectWithHistory(a, b, unionHashes, BREP_HASH_BOUND),
    ]
    const faceCountA = k.getSubShapes(a, 'face').length
    const faceCountB = k.getSubShapes(b, 'face').length
    const edgeCountA = k.getSubShapes(a, 'edge').length
    const edgeCountB = k.getSubShapes(b, 'edge').length
    for (const evo of evos) {
      const outFaces = k.getSubShapes(evo.result, 'face').length
      const outEdges = k.getSubShapes(evo.result, 'edge').length
      for (const e of parseIndexed(evo.modifiedIndexed)) {
        expect(e.input).toBeGreaterThanOrEqual(0)
        expect(e.input).toBeLessThan(2)
        expect(e.ordinal).toBeLessThan(e.input === 0 ? faceCountA : faceCountB)
        for (const t of e.targets) {
          expect(t.kind).toBe(4)
          expect(t.position).toBeLessThan(outFaces)
        }
      }
      for (const e of parseIndexed(evo.edgeModifiedIndexed)) {
        expect(e.input).toBeGreaterThanOrEqual(0)
        expect(e.input).toBeLessThan(2)
        expect(e.ordinal).toBeLessThan(e.input === 0 ? edgeCountA : edgeCountB)
        for (const t of e.targets) {
          expect(t.kind).toBe(6)
          expect(t.position).toBeLessThan(outEdges)
        }
      }
      for (const [input, ordinal] of parsePairs(evo.deletedIndexed)) {
        expect(input).toBeGreaterThanOrEqual(0)
        expect(input).toBeLessThan(2)
        expect(ordinal).toBeLessThan(input === 0 ? faceCountA : faceCountB)
      }
      // 实测：布尔 `generatedIndexed`/`edgeGeneratedIndexed` 还带 kind=7（新造顶点输出位置），
      // 但**没有** vertex 的 modified/deleted 通道 ⇒ 仅凭内核历史不能给全部顶点发持久角色。
      const kinds = allTargetKinds(evo)
      expect(kinds.has(4)).toBe(true)
      expect(kinds.has(6)).toBe(true)
      expect(kinds.has(7)).toBe(true)
      k.release(evo.result)
    }
    const cut = evos[1]!
    const cutMod = parseIndexed(cut.modifiedIndexed)
    expect(cutMod).toContainEqual({ input: 0, ordinal: 4, targets: [{ kind: 4, position: 4 }] })
    expect(cutMod).toContainEqual({ input: 1, ordinal: 0, targets: [{ kind: 4, position: 6 }] })
    expect(parsePairs(cut.deletedIndexed)).toEqual([[1, 1], [1, 2]])
    k.release(b)
    k.release(cyl)
    k.release(a)
  })

  it('extrudeWithHistory: 带内孔不对称轮廓的 10 条轮廓边 → 10 个壁面有精确 ordinal 通道 + 两个盖面', () => {
    const outer = polyWire([[0, 0, 0], [10, 0, 0], [10, 8, 0], [6, 8, 0], [6, 10, 0], [0, 10, 0], [0, 0, 0]])
    const hole = polyWire([[2, 2, 0], [4, 2, 0], [4, 4, 0], [2, 4, 0], [2, 2, 0]])
    const profile = k.addHolesInFace(k.makeFace(outer), [hole])
    const profileEdges = k.getSubShapes(profile, 'edge').length
    expect(profileEdges).toBe(10)

    const evo = k.extrudeWithHistory(profile, 0, 0, 5, hashesOf(profile, 'face'), BREP_HASH_BOUND)
    const walls = parseIndexed(evo.edgeGeneratedIndexed)
    expect(walls.length).toBe(profileEdges)
    expect(walls.map((e) => [e.input, e.ordinal, e.targets[0]!.kind, e.targets[0]!.position]))
      .toEqual(Array.from({ length: profileEdges }, (_, i) => [0, i, 4, i]))
    expect(evo.firstShapeIndexed).toEqual([10])
    expect(evo.lastShapeIndexed).toEqual([11])
    expect(k.getSubShapes(evo.result, 'face').length).toBe(12)
    // 实测：带内孔轮廓时 `generatedIndexed` 还携带 kind=2（wire）目标，
    // 解码器必须按 face(4) 严格过滤，否则会混入非面目标。
    expect(allTargetKinds(evo)).toEqual(new Set([2, 4]))
    k.release(evo.result)
    k.release(profile)
  })

  it('sweepWithHistory / loftWithHistory: 轮廓边 → 结果面精确通道存在（非输出数组下标猜测）', () => {
    const profile = polyWire([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [0, 0, 0]])
    const spine = polyWire([[0, 0, 0], [0, 0, 20]])
    const sweep = k.sweepWithHistory(profile, spine, [], BREP_HASH_BOUND)
    expect(parseIndexed(sweep.edgeGeneratedIndexed).map((e) => [e.input, e.ordinal, e.targets[0]!.kind, e.targets[0]!.position]))
      .toEqual([[0, 0, 4, 0], [0, 1, 4, 1], [0, 2, 4, 2], [0, 3, 4, 3]])
    expect(sweep.firstShapeIndexed).toEqual([4])
    expect(sweep.lastShapeIndexed).toEqual([5])

    const w1 = polyWire([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [0, 0, 0]])
    const w2 = polyWire([[0, 0, 10], [4, 0, 10], [4, 4, 10], [0, 4, 10], [0, 0, 10]])
    const loft = k.loftWithHistory([w1, w2], true, true, [], BREP_HASH_BOUND)
    const sections = parseIndexed(loft.edgeGeneratedIndexed)
    expect(sections.length).toBe(8)
    expect(sections.slice(0, 4).map((e) => [e.input, e.ordinal, e.targets[0]!.position])).toEqual([[0, 0, 0], [0, 1, 1], [0, 2, 2], [0, 3, 3]])
    expect(sections.slice(4).map((e) => [e.input, e.ordinal, e.targets[0]!.position])).toEqual([[1, 0, 0], [1, 1, 1], [1, 2, 2], [1, 3, 3]])
    expect(loft.firstShapeIndexed).toEqual([4])
    expect(loft.lastShapeIndexed).toEqual([5])
    k.release(sweep.result)
    k.release(loft.result)
  })

  it('pattern 定义槽位原型：raw[k] 各面 hash 在 fuse 结果中 100% 存活，可零几何猜测定位输出 ordinal', () => {
    const box = k.makeBox(4, 4, 4)
    const raw = k.linearPattern(box, { x: 1, y: 0, z: 0 }, 10, 3)
    const slots = k.getSubShapes(raw, 'solid')
    expect(slots.length).toBe(3)
    const inFaces = hashesOf(box, 'face')
    // 定义槽位 0 是原位置，hash 与输入逐下标一致（基准）。
    expect(hashesOf(slots[0]!, 'face')).toEqual(inFaces)
    const fused = k.fuse(k.fuse(slots[0]!, slots[1]!), slots[2]!)
    const outFaces = hashesOf(fused, 'face')
    expect(outFaces.length).toBe(18)
    slots.forEach((slot) => {
      const slotFaces = hashesOf(slot, 'face')
      expect(slotFaces.length).toBe(inFaces.length)
      for (const h of slotFaces) {
        const pos = outFaces.indexOf(h)
        expect(pos, `slot face hash ${h} must survive fuse`).toBeGreaterThanOrEqual(0)
      }
    })
    k.release(fused)
    k.release(raw)
    k.release(box)
  })
})

/** 由点列构造闭合 wire（点与点之间建直线边）。 */
function polyWire(points: readonly (readonly [number, number, number])[]): ShapeHandle {
  const edges: ShapeHandle[] = []
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!
    const b = points[i + 1]!
    edges.push(k.makeLineEdge({ x: a[0], y: a[1], z: a[2] }, { x: b[0], y: b[1], z: b[2] }))
  }
  return k.makeWire(edges)
}
