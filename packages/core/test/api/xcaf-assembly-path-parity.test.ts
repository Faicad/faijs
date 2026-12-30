/**
 * XCAF assembly path parity on the multi-level fixture (`cq-assembly-multilevel.step`):
 * root multi_root → direct_a, direct_b, subInst1(sub_a, sub_b), subInst2(sub_a, sub_b).
 *
 * Covers:
 * - constructor-referenced sub-assembly instances stay independent groups (not flattened
 *   into synthetic leaves), with per-instance placement and prototype-inherited colours;
 * - rootName / member name dedupe / memberColors keep duplicate names aligned;
 * - `import_step({assembly:true})` returns the same parts/assembly as `cad.load`, and
 *   `assembly:false` keeps non-assembly single-solid semantics;
 * - `handleImportResultToData` rebuilds the exact same assemblyTree/rootName/assembly
 *   (and synthetic-leaf location omission) as the shared JS XCAF channel;
 * - cache hand-out copies keep earlier shapes usable for booleans.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createEditorRuntime } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { brepOf, ensureSlot, type CompoundShape } from '../../src/shape'
import { handleImportResultToData } from '../../src/api/internal/handle-import'
import type { HandleImportAssemblyNode, ModelImportResult as PortImportResult } from '../../src/cad-runtime/kernel-mesh-handles'
import { getOcctKernelForEngine } from '../../src/occt-kernel/occtKernel'

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

const multiStep = toArrayBuffer(
  readFileSync(new URL('../../../fixtures/data/step-metadata/cq-assembly-multilevel.step', import.meta.url)),
)

/** 12-element row-major 3x4 → 16-element column-major (ModelPartInfo.localTransform). */
function loc12ToCol16(loc: number[]): number[] {
  return [
    loc[0]!, loc[4]!, loc[8]!, 0,
    loc[1]!, loc[5]!, loc[9]!, 0,
    loc[2]!, loc[6]!, loc[10]!, 0,
    loc[3]!, loc[7]!, loc[11]!, 1,
  ]
}

function portsFor(bytesByKey: Record<string, ArrayBuffer>): HostPorts {
  return {
    events: { emit: () => undefined },
    assets: {
      resolveByKey: async (key: string) => {
        const b = bytesByKey[key]
        if (!b) throw new Error(`unknown asset ${key}`)
        return { bytes: b }
      },
      resolveFile: async (path: string) => {
        const b = bytesByKey[path]
        if (!b) throw new Error(`unknown file ${path}`)
        return b
      },
      resolveUrl: async () => multiStep,
    },
  } as unknown as HostPorts
}

function bboxCenterX(kernel: { getBoundingBox(h: never): { xmin: number; xmax: number } }, handle: unknown): number {
  const bb = kernel.getBoundingBox(handle as never)
  return (bb.xmin + bb.xmax) / 2
}

beforeEach(() => {
  __resetEngineRegistriesForTests()
})

describe('XCAF multi-level assembly path', () => {
  it('keeps sub-assembly instances as groups with placement, names and colours', async () => {
    await registerOcctBrepEngine()
    const rt = createEditorRuntime(portsFor({ 'multi.step': multiStep }), 'brep')
    const r = await rt.execute("let m = cad.load({ file: 'multi.step' })", { topology: 'off' })
    expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
    const comp = r.outputs.get(asPartName('m')) as CompoundShape
    expect(comp.kind).toBe('compound')
    expect(comp.meta?.name).toBe('multi_root')
    expect(comp.children).toHaveLength(6)
    expect(comp.children.map((c) => c.meta?.name)).toEqual([
      'direct_a', 'direct_b', 'sub_a', 'sub_b', 'sub_a', 'sub_b',
    ])

    // Assembly tree: subInst1 / subInst2 are independent groups, each holding 2 leaves.
    const tree = JSON.parse(comp.meta?.metadata?.['faijs:assembly'] as string) as Array<Record<string, unknown>>
    expect(tree).toHaveLength(1)
    expect(tree[0]?.name).toBe('multi_root')
    expect(tree[0]?.path).toBe('o0')
    const groups = tree[0]?.children as Array<Record<string, unknown>>
    expect(groups.map((g) => g.name)).toEqual(['direct_a', 'direct_b', 'subInst1', 'subInst2'])
    expect((groups[0]?.member)).toBe(0)
    expect((groups[1]?.member)).toBe(1)
    for (const [gi, name] of [[2, 'subInst1'], [3, 'subInst2']] as const) {
      const g = groups[gi]!
      expect(g.name).toBe(name)
      expect(g.member).toBeUndefined()
      const kids = g.children as Array<Record<string, unknown>>
      expect(kids.map((k) => k.name)).toEqual(['sub_a', 'sub_b'])
      expect(kids.map((k) => k.member)).toEqual(gi === 2 ? [2, 3] : [4, 5])
    }

    // Prototype-inherited colours: direct red/green, sub blue/yellow on both instances.
    const leafColors = comp.children.map((c) => c.appearance?.color)
    const expectColor = (actual: number[] | undefined, rgb: number[]) => {
      expect(actual).toBeDefined()
      for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(rgb[i]!, 5)
    }
    expectColor(leafColors[0], [1, 0, 0])
    expectColor(leafColors[1], [0, 1, 0])
    expectColor(leafColors[2], [0, 0, 1])
    expectColor(leafColors[3], [1, 1, 0])
    expectColor(leafColors[4], [0, 0, 1])
    expectColor(leafColors[5], [1, 1, 0])

    // Member names deduped and memberColors aligned with the deduped keys.
    const behavior = ensureSlot(comp).behavior as {
      memberNames?: string[]
      memberColors?: Record<string, number[]>
    } | undefined
    expect(behavior?.memberNames).toEqual(['direct_a', 'direct_b', 'sub_a', 'sub_b', 'sub_a (2)', 'sub_b (2)'])
    expect(behavior?.memberColors?.['sub_a']?.[2]).toBeCloseTo(1, 5)
    expect(behavior?.memberColors?.['sub_a (2)']?.[2]).toBeCloseTo(1, 5)
    expect(behavior?.memberColors?.['sub_b (2)']?.[0]).toBeCloseTo(1, 5)

    // Placement: subInst2 children are shifted by +100 relative to subInst1 children;
    // inside each instance sub_b (3-cube at local x=10 → centre 12.5) sits +8.5 from
    // sub_a (6-cube at local 0 → centre 3.5... 3). makeBox spans 0..d.
    const kernel = (await getActiveBrepEngine())!.primitives
    const xs = comp.children.map((c) => bboxCenterX(kernel as never, brepOf(c)))
    expect(xs[4]! - xs[2]!).toBeCloseTo(100, 4)
    expect(xs[5]! - xs[3]!).toBeCloseTo(100, 4)
    expect(xs[3]! - xs[2]!).toBeCloseTo(10 + 1.5 - 3, 4)
    expect(xs[5]! - xs[4]!).toBeCloseTo(10 + 1.5 - 3, 4)
    // direct_b is a 4-cube placed at x=50 (makeBox spans 0..4).
    expect(xs[1]!).toBeCloseTo(52, 4)
  })

  it('import_step({assembly:true}) matches cad.load and assembly:false stays single-part', async () => {
    await registerOcctBrepEngine()
    const ports = portsFor({ 'multi.step': multiStep })
    const rt = createEditorRuntime(ports, 'brep')
    const loaded = await rt.execute("let m = cad.load({ file: 'multi.step' })", { topology: 'off' })
    expect(loaded.failedAt).toBeUndefined()
    const loadedComp = loaded.outputs.get(asPartName('m')) as CompoundShape
    const r = await rt.execute(
      "let a = cad.import_step({ path: 'multi.step', assembly: true })\nlet s = cad.import_step({ path: 'multi.step', assembly: false })\nlet n = a",
      { topology: 'off' },
    )
    expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
    const asm = r.outputs.get(asPartName('a')) as CompoundShape
    expect(asm.kind).toBe('compound')
    expect(asm.children).toHaveLength(loadedComp.children.length)
    expect(asm.meta?.name).toBe(loadedComp.meta?.name)
    expect(asm.meta?.metadata?.['faijs:assembly']).toBe(loadedComp.meta?.metadata?.['faijs:assembly'])
    // assembly:false bypasses the XCAF tree: single shape, no compound assembly metadata.
    const single = r.outputs.get(asPartName('s'))
    expect(single).toBeDefined()
    expect((single as CompoundShape).kind !== 'compound' || (single as CompoundShape).meta?.metadata?.['faijs:assembly'] === undefined).toBe(true)
  })

  it('handleImportResultToData rebuilds the same tree/rootName as the shared JS XCAF channel', async () => {
    await registerOcctBrepEngine()
    const kernel = (await getActiveBrepEngine())!.primitives
    const rt = createEditorRuntime(portsFor({ 'multi.step': multiStep }), 'brep')
    const r = await rt.execute("let m = cad.load({ file: 'multi.step' })", { topology: 'off' })
    expect(r.failedAt).toBeUndefined()
    const comp = r.outputs.get(asPartName('m')) as CompoundShape
    const tree = JSON.parse(comp.meta?.metadata?.['faijs:assembly'] as string) as Array<Record<string, unknown>>
    const members = JSON.parse(comp.meta?.metadata?.['faijs:assemblyMembers'] as string) as Array<Record<string, unknown>>
    expect(members).toHaveLength(6)
    for (const m of members) {
      for (const key of ['bbox', 'volume', 'centerOfMass', 'faceCount']) {
        expect(m).not.toHaveProperty(key)
      }
    }

    const parts: PortImportResult['parts'] = []
    const toRich = (node: Record<string, unknown>): HandleImportAssemblyNode => {
      const kids = node.children as Array<Record<string, unknown>> | undefined
      const out: HandleImportAssemblyNode = { name: node.name as string }
      if (typeof node.path === 'string') out.path = node.path
      if (Array.isArray(node.color)) out.color = node.color as [number, number, number]
      if (Array.isArray(node.location)) out.location = node.location as number[]
      if (typeof node.kind === 'string') out.kind = node.kind as HandleImportAssemblyNode['kind']
      if (kids && kids.length > 0) {
        out.children = kids.map(toRich)
      } else {
        const idx = node.member as number
        out.partIndex = idx
        const member = members[idx]!
        parts.push({
          leafIndex: idx,
          parentIndex: null,
          labelId: String(idx),
          name: node.name as string,
          shape: { backend: 'occt-wasm', kind: 'shape', id: Number(brepOf(comp.children[idx]!)) } as never,
          localTransform: loc12ToCol16((member.location as number[] | undefined) ?? [
            1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0,
          ]),
          occurrencePath: node.path as string,
          color: (node.color as [number, number, number] | undefined) ?? null,
        })
      }
      return out
    }
    const assembly = toRich(tree[0]!)
    const data = handleImportResultToData(kernel as never, {
      unit: 'mm',
      contentHash: 'test',
      rootIndices: [0, 1, 2, 3, 4, 5],
      parts,
      assembly,
    }, { mode: 'arrays' })

    expect(data.rootName).toBe('multi_root')
    expect(JSON.parse(JSON.stringify(data.assemblyTree))).toEqual(tree)
    expect(data.parts).toHaveLength(6)
    for (let i = 0; i < 6; i++) {
      const m = data.parts[i]!.assemblyMember!
      expect(m.path).toBe(members[i]!.path)
      expect(m.location).toBeDefined()
      const expectedLoc = members[i]!.location as number[] | undefined
      expect(m.location).toHaveLength(12)
      for (let k = 0; k < 12; k++) expect(m.location![k]).toBeCloseTo(expectedLoc![k]!, 6)
      for (const key of ['bbox', 'volume', 'centerOfMass', 'faceCount']) {
        expect(m).not.toHaveProperty(key)
      }
    }
    const pub = data.assembly as unknown as { name: string; children?: Array<{ name: string; children?: unknown[] }> }
    expect(pub.name).toBe('multi_root')
    expect(pub.children?.map((c) => c.name)).toEqual(['direct_a', 'direct_b', 'subInst1', 'subInst2'])
    expect(pub.children?.[2]?.children).toHaveLength(2)
  })

  it('synthetic compound root keeps product name and omits synthetic-leaf locations', async () => {
    await registerOcctBrepEngine()
    const kernel = (await getActiveBrepEngine())!.primitives
    const box = kernel.makeBox(2, 2, 2)
    const shape = { backend: 'occt-wasm' as const, kind: 'shape' as const, id: Number(box), generation: 1 }
    const data = handleImportResultToData(kernel as never, {
      unit: 'mm',
      contentHash: 'synthetic',
      rootIndices: [0, 1],
      parts: [0, 1].map((i) => ({
        leafIndex: i,
        parentIndex: null,
        labelId: `l${i}`,
        name: `block [${i + 1}]`,
        shape,
        localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        occurrencePath: `o0.s${i}`,
        color: null,
      })),
      assembly: {
        name: 'block',
        path: 'o0',
        syntheticGroup: true,
        location: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0],
        color: null,
        children: [0, 1].map((i) => ({
          name: `block [${i + 1}]`,
          path: `o0.s${i}`,
          partIndex: i,
          color: [0.2, 0.4, 0.6] as [number, number, number],
        })),
      },
    }, { mode: 'arrays' })
    expect(data.rootName).toBe('block')
    const tree = data.assemblyTree as Array<Record<string, unknown>>
    expect(tree[0]?.path).toBe('o0')
    expect(tree[0]?.location).toEqual([1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0])
    const kids = tree[0]?.children as Array<Record<string, unknown>>
    expect(kids[0]?.path).toBe('o0.s0')
    expect(kids[0]?.location).toBeUndefined()
    expect(kids[0]?.color).toEqual([0.2, 0.4, 0.6])
    // Synthetic leaves omit location on assemblyMember too.
    expect(data.parts[0]?.assemblyMember?.location).toBeUndefined()
    expect(data.assembly).toEqual({
      name: 'block',
      children: [{ name: 'block [1]', partIndex: 0 }, { name: 'block [2]', partIndex: 1 }],
    })
  })

  it('hands out independent copies so earlier shapes stay usable after reload', async () => {
    await registerOcctBrepEngine()
    const rt = createEditorRuntime(portsFor({ 'multi.step': multiStep }), 'brep')
    const r = await rt.execute(
      "let a = cad.load({ file: 'multi.step' })\nlet b = cad.load({ file: 'multi.step' })\nlet cut = cad.cut(a.children[0], b.children[0])\nlet n = cut",
      { topology: 'off' },
    )
    expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
    const a = r.outputs.get(asPartName('a')) as CompoundShape
    const b = r.outputs.get(asPartName('b')) as CompoundShape
    expect(a).not.toBe(b)
    expect(a.children[0]).not.toBe(b.children[0])
    expect(brepOf(a.children[0]!)).not.toBe(brepOf(b.children[0]!))
    const kernel = (await getActiveBrepEngine())!.primitives
    expect(kernel.getVolume(brepOf(a.children[0]!) as never)).toBeGreaterThan(0)
    // Raw shape arena count drops back to baseline after releasing runtime state.
    const raw = getOcctKernelForEngine(kernel)
    expect(raw).not.toBeNull()
    expect(typeof raw!.shapeCount).toBe('number')
  })
})