/**
 * @vitest-environment node
 *
 * P2-5 cross-format golden corpus.
 *
 * Pins the round-trip invariants shared by STEP / BREP / 3MF / STL and the two
 * declared `cad` <-> `cad_mesh` bridges:
 * - multi-solid corpora (1, 2, 17, 100 disjoint bodies): solid count, total
 *   volume, sorted per-body volumes, center of mass and bbox are preserved
 *   (guards against take-first truncation and body loss);
 * - colors: ISO DRAUGHTING_PRE_DEFINED_COLOUR + COLOUR_RGB both round-trip,
 *   and 3MF writes equivalent basematerials;
 * - placement: an assembly transform is applied exactly once across
 *   export -> import -> re-export -> re-import;
 * - units: mm / inch STEP round-trip length and volume at 25.4^n;
 * - zero-thickness profiles measure volume 0 and are filtered from visible
 *   terminals (declared hide / implicit hidden);
 * - PMI metadata survives 3MF export.
 *
 * Run: npx vitest run test/golden/cross-format-roundtrip.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import { createNodePorts } from '../../src/node'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf, solid } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { exportStep } from '../../src/api/export-step'
import { exportBrep } from '../../src/api/export-brep'
import { export3mf } from '../../src/api/export-3mf'
import { exportStl } from '../../src/api/export-stl'
import { importBrepImpl } from '../../src/api/import-brep'
import { appendPmiItem } from '../../src/api/pmi/methods'
import { threadHole } from '../../src/api/pmi/types'
import { readDeclaredUnit } from '../../src/brep/export/export-model'
import { exportStepFromSolids } from '../../src/brep/export/step'
import { importAssemblyFromStep, releaseAssemblyTree } from '../../src/occt-kernel/occtKernel'
import { readZipEntries } from '../../src/io/zip'
import { volume } from '../../src/api/measurement'
import { asPartName } from '../../src/identity'
import type { OcctKernel } from 'occt-wasm'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

const CORPUS_SIZES = [1, 2, 17, 100] as const

interface CorpusBody {
  index: number
  volume: number
  min: [number, number, number]
  max: [number, number, number]
}

/** Deterministic disjoint boxes with unique volumes and non-overlapping bboxes. */
function corpusBodies(n: number): CorpusBody[] {
  const out: CorpusBody[] = []
  for (let i = 0; i < n; i++) {
    const w = i + 1
    const h = i + 2
    const d = i + 3
    const x = i * 300
    out.push({ index: i, volume: w * h * d, min: [x, 0, 0], max: [x + w, h, d] })
  }
  return out
}

function corpusScript(n: number): string {
  const bodies = corpusBodies(n)
  const lines = bodies.map((b) => {
    const w = b.index + 1
    const h = b.index + 2
    const d = b.index + 3
    return `let b${b.index} = cad.box(${w}, ${h}, ${d}, { pnt: [${b.min[0]}, 0, 0] })`
  })
  lines.push(`let corpus = cad.compound({ members: [${bodies.map((b) => `b${b.index}`).join(', ')}] })`)
  return lines.join('\n') + '\n'
}

function corpusAssemblyScript(n: number): string {
  const bodies = corpusBodies(n)
  const lines = bodies.map((b) => {
    const w = b.index + 1
    const h = b.index + 2
    const d = b.index + 3
    return `let b${b.index} = cad.box(${w}, ${h}, ${d}, { pnt: [${b.min[0]}, 0, 0] })`
  })
  lines.push(`let corpus = cad.assembly({ name: 'corpus', members: [${bodies.map((b) => `b${b.index}`).join(', ')}], memberNames: [${bodies.map((b) => `'b${b.index}'`).join(', ')}] })`)
  return lines.join('\n') + '\n'
}

const runtime = createRuntime(createNodePorts())

async function shapeOf(script: string, name: string): Promise<Shape> {
  const r = await runtime.execute(script)
  if (r.failedAt) throw new Error(`execution failed at ${r.failedAt.callee}: ${r.failedAt.message}`)
  const shape = r.outputs?.get(asPartName(name)) as Shape | undefined
  if (!shape) throw new Error(`missing output ${name}`)
  return shape
}

interface ShapeMetrics {
  solidCount: number
  volumes: number[]
  totalVolume: number
  centerOfMass: { x: number; y: number; z: number }
  bbox: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }
}

function metricsOfHandle(handle: BrepHandle): ShapeMetrics {
  const kernel = getBrepApi()
  const solids = kernel.getSubShapes(handle, 'solid')
  const volumes: number[] = []
  for (const s of solids) {
    try {
      volumes.push(Math.abs(kernel.getVolume(s)))
    } finally {
      try { kernel.release(s) } catch { /* ephemeral */ }
    }
  }
  volumes.sort((a, b) => a - b)
  return {
    solidCount: solids.length,
    volumes,
    totalVolume: Math.abs(kernel.getVolume(handle)),
    centerOfMass: kernel.getCenterOfMass(handle),
    bbox: kernel.getBoundingBox(handle),
  }
}

function metricsOfShape(shape: Shape): ShapeMetrics {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) throw new Error('shape has no BREP handle')
  return metricsOfHandle(h)
}

function expectedMetrics(bodies: CorpusBody[]): ShapeMetrics {
  const total = bodies.reduce((sum, b) => sum + b.volume, 0)
  let mx = 0
  let my = 0
  let mz = 0
  let xmin = Infinity
  let ymin = Infinity
  let zmin = Infinity
  let xmax = -Infinity
  let ymax = -Infinity
  let zmax = -Infinity
  for (const b of bodies) {
    const cx = (b.min[0] + b.max[0]) / 2
    const cy = (b.min[1] + b.max[1]) / 2
    const cz = (b.min[2] + b.max[2]) / 2
    mx += b.volume * cx
    my += b.volume * cy
    mz += b.volume * cz
    xmin = Math.min(xmin, b.min[0]); ymin = Math.min(ymin, b.min[1]); zmin = Math.min(zmin, b.min[2])
    xmax = Math.max(xmax, b.max[0]); ymax = Math.max(ymax, b.max[1]); zmax = Math.max(zmax, b.max[2])
  }
  return {
    solidCount: bodies.length,
    volumes: bodies.map((b) => b.volume).sort((a, b) => a - b),
    totalVolume: total,
    centerOfMass: { x: mx / total, y: my / total, z: mz / total },
    bbox: { xmin, ymin, zmin, xmax, ymax, zmax },
  }
}

function expectClose(actual: number, expected: number, what: string, rel = 1e-5, abs = 1e-6): void {
  const tol = Math.max(abs, Math.abs(expected) * rel)
  expect(Math.abs(actual - expected), `${what}: actual=${actual} expected=${expected} tol=${tol}`).toBeLessThanOrEqual(tol)
}

function expectMetricsMatch(actual: ShapeMetrics, expected: ShapeMetrics, label: string): void {
  expect(actual.solidCount, `${label}: solid count`).toBe(expected.solidCount)
  expect(actual.volumes.length, `${label}: per-body volume count`).toBe(expected.volumes.length)
  for (let i = 0; i < expected.volumes.length; i++) {
    expectClose(actual.volumes[i]!, expected.volumes[i]!, `${label}: body[${i}] volume`, 1e-5, 1e-6)
  }
  expectClose(actual.totalVolume, expected.totalVolume, `${label}: total volume`)
  expectClose(actual.centerOfMass.x, expected.centerOfMass.x, `${label}: center.x`)
  expectClose(actual.centerOfMass.y, expected.centerOfMass.y, `${label}: center.y`)
  expectClose(actual.centerOfMass.z, expected.centerOfMass.z, `${label}: center.z`)
  for (const k of ['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax'] as const) {
    expectClose(actual.bbox[k], expected.bbox[k], `${label}: bbox.${k}`, 1e-5, 1e-4)
  }
}

/** Decode the `.model` XML part from an exported 3MF archive. */
function modelXmlOf(bytes: Uint8Array): string {
  const entries = readZipEntries(bytes)
  const key = [...entries.keys()].find((k) => k.endsWith('.model'))
  if (!key) throw new Error('3MF archive has no .model part')
  return new TextDecoder().decode(entries.get(key)!)
}

interface MeshStats {
  objects: number
  meshObjects: number
  items: number
  totalVolume: number
  bbox: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }
}

/** Parse the 3MF model XML and compute per-object closed-mesh volumes and global bbox. */
function parse3mfStats(xml: string): MeshStats {
  const objects = [...xml.matchAll(/<object\b[^>]*>([\s\S]*?)<\/object>/g)]
  let meshObjects = 0
  let totalVolume = 0
  let xmin = Infinity, ymin = Infinity, zmin = Infinity
  let xmax = -Infinity, ymax = -Infinity, zmax = -Infinity
  for (const m of objects) {
    const body = m[1]!
    if (!body.includes('<mesh>')) continue
    meshObjects += 1
    const vertices: [number, number, number][] = [...body.matchAll(/<vertex\s+x="([^"]+)"\s+y="([^"]+)"\s+z="([^"]+)"/g)]
      .map((v) => [Number(v[1]), Number(v[2]), Number(v[3])])
    let vol6 = 0
    for (const t of body.matchAll(/<triangle\s+v1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"/g)) {
      const a = vertices[Number(t[1])]!
      const b = vertices[Number(t[2])]!
      const c = vertices[Number(t[3])]!
      vol6 += a[0] * (b[1] * c[2] - b[2] * c[1])
        - a[1] * (b[0] * c[2] - b[2] * c[0])
        + a[2] * (b[0] * c[1] - b[1] * c[0])
    }
    totalVolume += Math.abs(vol6) / 6
    for (const [x, y, z] of vertices) {
      xmin = Math.min(xmin, x); ymin = Math.min(ymin, y); zmin = Math.min(zmin, z)
      xmax = Math.max(xmax, x); ymax = Math.max(ymax, y); zmax = Math.max(zmax, z)
    }
  }
  const items = [...xml.matchAll(/<item\b[^>]*objectid="\d+"/g)].length
  return { objects: objects.length, meshObjects, items, totalVolume, bbox: { xmin, ymin, zmin, xmax, ymax, zmax } }
}

interface StlStats {
  triangles: number
  volume: number
  bbox: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }
}

function parseBinaryStl(bytes: Uint8Array): StlStats {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const triangles = view.getUint32(80, true)
  expect(bytes.byteLength).toBe(84 + triangles * 50)
  let vol6 = 0
  let xmin = Infinity, ymin = Infinity, zmin = Infinity
  let xmax = -Infinity, ymax = -Infinity, zmax = -Infinity
  for (let t = 0; t < triangles; t++) {
    const base = 84 + t * 50 + 12 // skip normal
    const a = [view.getFloat32(base, true), view.getFloat32(base + 4, true), view.getFloat32(base + 8, true)]
    const b = [view.getFloat32(base + 12, true), view.getFloat32(base + 16, true), view.getFloat32(base + 20, true)]
    const c = [view.getFloat32(base + 24, true), view.getFloat32(base + 28, true), view.getFloat32(base + 32, true)]
    vol6 += a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!)
      - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!)
      + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)
    for (const p of [a, b, c]) {
      xmin = Math.min(xmin, p[0]!); ymin = Math.min(ymin, p[1]!); zmin = Math.min(zmin, p[2]!)
      xmax = Math.max(xmax, p[0]!); ymax = Math.max(ymax, p[1]!); zmax = Math.max(zmax, p[2]!)
    }
  }
  return { triangles, volume: Math.abs(vol6) / 6, bbox: { xmin, ymin, zmin, xmax, ymax, zmax } }
}

describe('P2-5 multi-solid golden corpus — STEP / BREP / 3MF / STL', () => {
  for (const n of CORPUS_SIZES) {
    it(`STEP round-trip keeps ${n} solids, per-body volumes, centroid and bbox`, async () => {
      const bodies = corpusBodies(n)
      const expected = expectedMetrics(bodies)
      const shape = await shapeOf(corpusScript(n), 'corpus')
      const original = metricsOfShape(shape)
      expect(original.solidCount).toBe(n)
      expectMetricsMatch(original, expected, `source(n=${n})`)

      const text = exportStep(shape) as string
      expect(typeof text).toBe('string')
      expect(text.startsWith('ISO-10303-21')).toBe(true)
      const kernel = getBrepApi()
      const imported = kernel.importStep(text) as BrepHandle
      try {
        const back = metricsOfHandle(imported)
        expectMetricsMatch(back, expected, `STEP(n=${n})`)
      } finally {
        try { kernel.release(imported) } catch { /* ephemeral */ }
      }
    }, 120_000)

    it(`BREP round-trip keeps ${n} solids, per-body volumes, centroid and bbox`, async () => {
      const bodies = corpusBodies(n)
      const expected = expectedMetrics(bodies)
      const shape = await shapeOf(corpusScript(n), 'corpus')
      const text = exportBrep(shape) as string
      expect(typeof text).toBe('string')
      expect(text!.length).toBeGreaterThan(0)
      const imported = await importBrepImpl({ text })
      const back = metricsOfShape(imported)
      expectMetricsMatch(back, expected, `BREP(n=${n})`)
    }, 120_000)

    it(`3MF round-trip keeps ${n} objects, total mesh volume and bbox`, async () => {
      const bodies = corpusBodies(n)
      const expected = expectedMetrics(bodies)
      const shape = await shapeOf(corpusAssemblyScript(n), 'corpus')
      const bytes = export3mf(shape) as Uint8Array
      expect(bytes).toBeInstanceOf(Uint8Array)
      const stats = parse3mfStats(modelXmlOf(bytes))
      expect(stats.meshObjects).toBe(n)
      expect(stats.objects).toBeGreaterThanOrEqual(n)
      expect(stats.items).toBeGreaterThanOrEqual(1)
      expectClose(stats.totalVolume, expected.totalVolume, `3MF(n=${n}) total volume`, 1e-3, 1e-2)
      for (const k of ['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax'] as const) {
        expectClose(stats.bbox[k], expected.bbox[k], `3MF(n=${n}) bbox.${k}`, 1e-4, 1e-3)
      }
    }, 120_000)

    it(`STL round-trip keeps ${n} bodies' mesh volume and bbox`, async () => {
      const bodies = corpusBodies(n)
      const expected = expectedMetrics(bodies)
      const shape = await shapeOf(corpusScript(n), 'corpus')
      const bytes = exportStl(shape) as Uint8Array
      expect(bytes).toBeInstanceOf(Uint8Array)
      const stats = parseBinaryStl(bytes)
      expect(stats.triangles).toBeGreaterThan(0)
      expectClose(stats.volume, expected.totalVolume, `STL(n=${n}) mesh volume`, 1e-3, 1e-2)
      for (const k of ['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax'] as const) {
        expectClose(stats.bbox[k], expected.bbox[k], `STL(n=${n}) bbox.${k}`, 1e-4, 1e-3)
      }
      const kernel = getBrepApi()
      const back = kernel.importStl(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
      try {
        const bb = kernel.getBoundingBox(back)
        for (const k of ['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax'] as const) {
          expectClose(bb[k], expected.bbox[k], `STL import(n=${n}) bbox.${k}`, 1e-4, 1e-2)
        }
      } finally {
        try { kernel.release(back) } catch { /* ephemeral */ }
      }
    }, 120_000)
  }
})

describe('P2-5 colors, placement and units', () => {
  it('STEP color dual encoding: predefined red and arbitrary COLOUR_RGB both round-trip', async () => {
    const script = [
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [20, 0, 0] })',
      "let asm = cad.assembly({ name: 'A', members: [a, b], memberNames: ['red', 'custom'], memberColors: { red: [1, 0, 0], custom: [0.2, 0.4, 0.6] } })",
    ].join('\n') + '\n'
    const asm = await shapeOf(script, 'asm')
    const step = exportStep(asm) as string
    expect(step).toMatch(/DRAUGHTING_PRE_DEFINED_COLOUR\s*\(\s*'red'\s*\)/i)
    const rgb = [...step.matchAll(/COLOUR_RGB\s*\(\s*'[^']*',\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\)/g)]
      .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])])
    expect(rgb.some((c) => Math.abs(c[0]! - 0.2) < 1e-4 && Math.abs(c[1]! - 0.4) < 1e-4 && Math.abs(c[2]! - 0.6) < 1e-4)).toBe(true)

    const buffer = new TextEncoder().encode(step).buffer as ArrayBuffer
    const nodes = await importAssemblyFromStep(buffer)
    const kernel = getBrepApi() as unknown as OcctKernel
    try {
      const leaves: { color: [number, number, number] | null }[] = []
      const walk = (list: typeof nodes): void => {
        for (const node of list) {
          if (node.isAssembly) walk(node.children)
          else leaves.push({ color: node.color })
        }
      }
      walk(nodes)
      expect(leaves).toHaveLength(2)
      expect(leaves[0]!.color).not.toBeNull()
      expect(leaves[0]!.color![0]).toBeCloseTo(1, 4)
      expect(leaves[0]!.color![1]).toBeCloseTo(0, 4)
      expect(leaves[0]!.color![2]).toBeCloseTo(0, 4)
      expect(leaves[1]!.color).not.toBeNull()
      expect(leaves[1]!.color![0]).toBeCloseTo(0.2, 4)
      expect(leaves[1]!.color![1]).toBeCloseTo(0.4, 4)
      expect(leaves[1]!.color![2]).toBeCloseTo(0.6, 4)
    } finally {
      releaseAssemblyTree(kernel, nodes)
    }

    // 3MF side keeps both colors as basematerial displaycolor values.
    const xml = modelXmlOf(export3mf(asm) as Uint8Array)
    expect(xml).toContain('displaycolor="#ff0000"')
    expect(xml).toContain('displaycolor="#336699"')
  }, 120_000)

  it('STEP placement is applied exactly once across export -> import -> re-export -> re-import', async () => {
    const kernel = getBrepApi()
    const a = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const b = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const expected = { xmin: 10, xmax: 20, ymin: -10, ymax: 0, zmin: 0, zmax: 10 }
    try {
      const step1 = new TextDecoder().decode(new Uint8Array(exportStepFromSolids(kernel, [
        {
          name: 'root',
          children: [
            { solid: a, name: 'left' },
            { solid: b, name: 'right', transform: { translate: [10, 0, 0], rotate: { angleDeg: 90, axis: [1, 0, 0] } } },
          ],
        },
      ])))
      const nodes1 = await importAssemblyFromStep(new TextEncoder().encode(step1).buffer as ArrayBuffer)
      const leafHandles: { handle: BrepHandle; name: string }[] = []
      const collect = (list: typeof nodes1): void => {
        for (const node of list) {
          if (node.isAssembly) collect(node.children)
          else if (node.shapeHandle !== undefined) leafHandles.push({ handle: node.shapeHandle as unknown as BrepHandle, name: node.name })
        }
      }
      try {
        collect(nodes1)
        expect(leafHandles).toHaveLength(2)
        const bb1 = kernel.getBoundingBox(leafHandles[1]!.handle)
        expectClose(bb1.xmin, expected.xmin, 'placement first xmin', 1e-5, 1e-3)
        expectClose(bb1.xmax, expected.xmax, 'placement first xmax', 1e-5, 1e-3)
        expectClose(bb1.ymin, expected.ymin, 'placement first ymin', 1e-5, 1e-3)
        expectClose(bb1.ymax, expected.ymax, 'placement first ymax', 1e-5, 1e-3)

        // Re-export the already-world-space imported leaves WITHOUT another transform.
        const step2 = new TextDecoder().decode(new Uint8Array(exportStepFromSolids(
          kernel,
          leafHandles.map((l) => ({ solid: l.handle, name: l.name })),
        )))
        const nodes2 = await importAssemblyFromStep(new TextEncoder().encode(step2).buffer as ArrayBuffer)
        try {
          const handles2: BrepHandle[] = []
          const collect2 = (list: typeof nodes2): void => {
            for (const node of list) {
              if (node.isAssembly) collect2(node.children)
              else if (node.shapeHandle !== undefined) handles2.push(node.shapeHandle as unknown as BrepHandle)
            }
          }
          collect2(nodes2)
          expect(handles2).toHaveLength(2)
          const bb2 = kernel.getBoundingBox(handles2[1]!)
          for (const k of ['xmin', 'xmax', 'ymin', 'ymax', 'zmin', 'zmax'] as const) {
            expectClose(bb2[k], bb1[k], `placement re-export ${k}`, 1e-5, 1e-3)
          }
        } finally {
          releaseAssemblyTree(kernel as unknown as OcctKernel, nodes2)
        }
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes1)
      }
    } finally {
      try { kernel.release(a) } catch { /* ephemeral */ }
      try { kernel.release(b) } catch { /* ephemeral */ }
    }
  }, 120_000)

  it('STEP unit round-trip: mm and inch declare their unit and scale length/volume by 25.4', async () => {
    const side = 25.4
    const shape = await shapeOf(`let c = cad.box(${side}, ${side}, ${side}, { pnt: [0, 0, 0] })\n`, 'c')
    const mmText = exportStep(shape, { unit: 'mm' }) as string
    const inchText = exportStep(shape, { unit: 'inch' }) as string
    expect(readDeclaredUnit(new TextEncoder().encode(mmText), 'step')).toBe('mm')
    expect(readDeclaredUnit(new TextEncoder().encode(inchText), 'step')).toBe('inch')

    const kernel = getBrepApi()
    const fromMm = kernel.importStep(mmText) as BrepHandle
    const fromInch = kernel.importStep(inchText) as BrepHandle
    try {
      const mmVol = Math.abs(kernel.getVolume(fromMm))
      const inchVol = Math.abs(kernel.getVolume(fromInch))
      const mmBox = kernel.getBoundingBox(fromMm)
      const inchBox = kernel.getBoundingBox(fromInch)
      // Both files describe the same physical solid; importer normalizes to mm.
      expectClose(mmVol, 25.4 ** 3, 'mm volume', 1e-5, 1e-3)
      expectClose(inchVol, 25.4 ** 3, 'inch volume normalized to mm', 1e-5, 1e-3)
      expectClose(inchVol / mmVol, 1, 'volume ratio', 1e-5, 1e-6)
      expectClose(inchBox.xmax / mmBox.xmax, 1, 'length ratio', 1e-5, 1e-6)

      // Raw STEP length coordinates use the declared unit: inch file writes 1.0 for 25.4 mm.
      const coordMax = (text: string): number => {
        let max = 0
        for (const m of text.matchAll(/CARTESIAN_POINT\s*\([^,]*,\s*\(\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\)/g)) {
          max = Math.max(max, Math.abs(Number(m[1])), Math.abs(Number(m[2])), Math.abs(Number(m[3])))
        }
        return max
      }
      expectClose(coordMax(mmText), 25.4, 'mm STEP coordinate scale', 1e-5, 1e-4)
      expectClose(coordMax(inchText), 1, 'inch STEP coordinate scale', 1e-5, 1e-4)
      // 3MF declares its unit and scales coordinates in lockstep: 25.4 mm -> 1 inch.
      const inchXml = modelXmlOf(export3mf(shape, { unit: 'inch' }) as Uint8Array)
      expect(inchXml).toContain('unit="inch"')
      expect(inchXml).toMatch(/<vertex x="1(?:\.0+)?"/)
    } finally {
      try { kernel.release(fromMm) } catch { /* ephemeral */ }
      try { kernel.release(fromInch) } catch { /* ephemeral */ }
    }
  }, 120_000)
})

describe('P2-5 PMI / hidden / free profile filtering', () => {
  it('3MF PMI metadata survives export; STEP export does not throw with PMI attached', async () => {
    const shape = await shapeOf('let b = cad.box(10, 10, 10, { pnt: [0, 0, 0] })\n', 'b')
    appendPmiItem(shape, threadHole({
      thread: { standard: 'metric', nominalDiameter: 6, pitch: 1, toleranceClass: '6H', depth: 14, specLabel: 'M6' },
      pilot: { diameter: 5, depth: 16 },
      axis: { origin: [0, 0, 10], direction: [0, 0, -1] },
      process: 'tapped',
    }))
    const xml = modelXmlOf(export3mf(shape) as Uint8Array)
    expect(xml).toContain('faijs:pmi')
    expect(xml).toContain('threadHole')
    expect(() => exportStep(shape)).not.toThrow()
  }, 120_000)

  it('zero-thickness profile is filtered from visible terminals and reports volume 0', async () => {
    const script = [
      'const p = cad.profile({',
      "  plane: 'XY',",
      '  contours: [ { segments: [',
      "    { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },",
      "    { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },",
      "    { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },",
      "    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },",
      '  ] } ],',
      '})',
      'const plate = cad.extrude(p, 2)',
      'const spare = cad.box(5, 5, 5, { pnt: [100, 0, 0] })',
      'spare.keepHidden()',
    ].join('\n')
    const r = await runtime.execute(script)
    expect(r.failedAt).toBeUndefined()
    const profile = r.outputs?.get(asPartName('p')) as Shape | undefined
    expect(profile).toBeDefined()
    expect(await volume(profile!)).toBe(0)
    // Free / hidden non-volume terminals are not visible output candidates.
    const visible = r.terminals.filter((t) => !t.hidden)
    expect(visible).toHaveLength(1)
    expect(visible[0]!.id).toBe(asPartName('plate'))
    const hidden = r.terminals.filter((t) => t.hidden)
    expect(hidden.some((t) => t.id === asPartName('p') && t.hiddenSource === 'implicit')).toBe(true)
    expect(hidden.some((t) => t.id === asPartName('spare') && t.hiddenSource === 'declared')).toBe(true)
  }, 120_000)
})

describe('P2-5 cad <-> cad_mesh bridge contract', () => {
  it('cad.fromMesh is the only mesh->BREP bridge and keeps a valid solid handle', async () => {
    const p = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10]
    const i = [
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,
      3, 0, 4, 3, 4, 7,
    ]
    const mesh = solid({ positions: Float32Array.from(p), indices: Uint32Array.from(i) })
    const { fromMesh } = await import('../../src/api/from-mesh')
    const shape = await fromMesh(mesh, { unit: 'mm', tol: 1e-5 })
    expect(brepOf(shape)).toBeDefined()
    const vol = await volume(shape)
    expect(vol).toBeGreaterThan(999)
    expect(vol).toBeLessThan(1001)
  }, 120_000)
})