/**
 * @vitest-environment node
 *
 * WP4: compareStepBuffers bboxPrecision + topologyShapeMatch (report/gate)
 * and the WL topology-structure fingerprint oracle.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { compound } from '../../src/shape'
import { asPartName } from '../../src/identity'
import { exportStep } from '../../src/api/export-step'
import { compareStepBuffers } from '../../src/step/step-compare'
import { formatCompareReport } from '../../src/step/step-compare-report'
import { getOcctKernel } from '../../src/occt-kernel/occtKernel'
import {
  compareTopologyShapeGraphs,
  topologyWlTrace,
  type TopologyFingerprintGraph,
} from '../../src/step/topology-shape-match'
import type { Shape } from '../../src/shape/types'

const FIXTURES = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))
const BOX_BOSS = join(FIXTURES, 'box_boss.step')

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt', hostEnv: 'node' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

async function runOutputShape(script: string, part = 'part0'): Promise<Shape> {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(script)
  expect(res.failedAt).toBeUndefined()
  const out = res.outputs.get(asPartName(part))
  if (!out) throw new Error(`missing output ${part}`)
  return out as Shape
}

function stepBytesOf(shape: Parameters<typeof exportStep>[0]): Uint8Array {
  const text = exportStep(shape)
  expect(typeof text).toBe('string')
  return new TextEncoder().encode(text)
}

function rectSegments(x0: number, y0: number, x1: number, y1: number) {
  return [
    { kind: 'line', x1: x0, y1: y0, x2: x1, y2: y0 },
    { kind: 'line', x1: x1, y1: y0, x2: x1, y2: y1 },
    { kind: 'line', x1: x1, y1: y1, x2: x0, y2: y1 },
    { kind: 'line', x1: x0, y1: y1, x2: x0, y2: y0 },
  ]
}

function profileScript(x0: number, y0: number, x1: number, y1: number): string {
  const profile = { contours: [{ segments: rectSegments(x0, y0, x1, y1), closed: true }] }
  return `import * as cad from '@faicad/faijs'\nlet part0 = cad.profile(${JSON.stringify(profile)})\n`
}

async function wholeAndSplitFaceBytes(): Promise<{ whole: Uint8Array; split: Uint8Array }> {
  const whole = await runOutputShape(profileScript(0, 0, 10, 10))
  const left = await runOutputShape(profileScript(0, 0, 5, 10))
  const right = await runOutputShape(profileScript(5, 0, 10, 10))
  return {
    whole: stepBytesOf(whole),
    split: stepBytesOf(compound([left, right])),
  }
}

async function bsplineFaceBytes(): Promise<Uint8Array> {
  const script =
    "import * as cad from '@faicad/faijs'\n" +
    'let w = cad.wire([[0, 0, 0], [10, 0, 0], [10, 10, 5], [0, 10, 0]], { closed: true })\n' +
    'let part0 = cad.fillSurface(w)\n'
  const face = await runOutputShape(script)
  return stepBytesOf(face)
}

const BBOX_KEYS = ['xmin', 'ymin', 'zmin'] as const
const BBOX_MAX_KEYS = ['xmax', 'ymax', 'zmax'] as const

describe('WP4: compareStepBuffers bboxPrecision / topologyShapeMatch', () => {
  it('bboxPrecision default and explicit precise match baseline; loose echoes and contains precise', async () => {
    const data = readFileSync(BOX_BOSS)
    const base = await compareStepBuffers({ data }, { data })
    expect(base.compareOptions).not.toHaveProperty('bboxPrecision')
    const precise = await compareStepBuffers({ data }, { data }, { bboxPrecision: 'precise' })
    expect(precise.compareOptions).not.toHaveProperty('bboxPrecision')
    expect(precise.bbox).toEqual(base.bbox)
    expect(precise).not.toHaveProperty('topologyShape')
    expect(precise.compareOptions).not.toHaveProperty('topologyShapeMatch')

    const loose = await compareStepBuffers({ data }, { data }, { bboxPrecision: 'loose' })
    expect(loose.compareOptions?.bboxPrecision).toBe('loose')
    for (const k of BBOX_KEYS) expect(loose.bbox.a[k]).toBeLessThanOrEqual(precise.bbox.a[k] + 1e-9)
    for (const k of BBOX_MAX_KEYS) expect(loose.bbox.a[k]).toBeGreaterThanOrEqual(precise.bbox.a[k] - 1e-9)
  })

  it('loose bbox on an unmeshed high-degree B-spline face succeeds and contains the precise bbox', async () => {
    const data = await bsplineFaceBytes()
    const precise = await compareStepBuffers({ data }, { data })
    const loose = await compareStepBuffers({ data }, { data }, { bboxPrecision: 'loose' })
    expect(loose.compareOptions?.bboxPrecision).toBe('loose')
    for (const k of BBOX_KEYS) expect(loose.bbox.a[k]).toBeLessThanOrEqual(precise.bbox.a[k] + 1e-9)
    for (const k of BBOX_MAX_KEYS) expect(loose.bbox.a[k]).toBeGreaterThanOrEqual(precise.bbox.a[k] - 1e-9)
  }, 120000)

  it('invalid option enums throw before kernel work and leave kernel.shapeCount unchanged', async () => {
    const data = readFileSync(BOX_BOSS)
    const kernel = getOcctKernel()
    const before = kernel.shapeCount
    await expect(
      compareStepBuffers({ data }, { data }, { bboxPrecision: 'coarse' as never }),
    ).rejects.toMatchObject({ code: 'E_COMPARE_BAD_BBOX_PRECISION' })
    await expect(
      compareStepBuffers({ data }, { data }, { topologyShapeMatch: 'strict' as never }),
    ).rejects.toMatchObject({ code: 'E_COMPARE_BAD_TOPOLOGY_SHAPE_MATCH' })
    expect(kernel.shapeCount).toBe(before)
  })

  it('same STEP copy matches in report/gate modes; default off omits topologyShape', async () => {
    const data = readFileSync(BOX_BOSS)
    const base = await compareStepBuffers({ data }, { data })
    expect(base).not.toHaveProperty('topologyShape')
    expect(base.compareOptions).not.toHaveProperty('topologyShapeMatch')
    for (const mode of ['report', 'gate'] as const) {
      const r = await compareStepBuffers({ data }, { data }, { topologyShapeMatch: mode })
      expect(r.topologyShape?.mode).toBe(mode)
      expect(r.topologyShape?.match).toBe(true)
      expect(r.topologyShape?.algorithm).toBe('brep-incidence-wl-v1')
      expect(r.topologyShape?.firstMismatch).toBeUndefined()
      expect(r.topologyShape?.differences).toEqual([])
      expect(r.compareOptions?.topologyShapeMatch).toBe(mode)
      expect(r.equivalent).toBe(true)
      if (mode === 'gate') expect(r.summary).toContain('topologyShape=match')
      else expect(r.summary).not.toContain('topologyShape=')
    }
  }, 120000)

  it('split planar face vs whole planar face: report keeps verdict, gate adds topologyShape failure', async () => {
    const { whole, split } = await wholeAndSplitFaceBytes()
    const off = await compareStepBuffers({ data: whole }, { data: split })
    expect(off).not.toHaveProperty('topologyShape')
    const report = await compareStepBuffers({ data: whole }, { data: split }, { topologyShapeMatch: 'report' })
    expect(report.topologyShape?.match).toBe(false)
    expect(report.topologyShape?.mode).toBe('report')
    expect(report.topologyShape?.firstMismatch).toBe('counts')
    expect(report.topologyShape?.differences.length).toBeGreaterThan(0)
    expect(report.equivalent).toBe(off.equivalent)
    expect(report.failedChecks ?? []).toEqual(off.failedChecks ?? [])
    expect(report.failedChecks ?? []).not.toContain('topologyShape')
    const reportText = formatCompareReport(report)
    expect(reportText).toContain('Topology shape match (mode=report, algo=brep-incidence-wl-v1): MISMATCH')
    expect(reportText).toContain('firstMismatch: counts')
    expect(reportText).toContain('topologyShapeMatch=report')

    const gate = await compareStepBuffers({ data: whole }, { data: split }, { topologyShapeMatch: 'gate' })
    expect(gate.equivalent).toBe(false)
    expect(gate.failedChecks).toContain('topologyShape')
    expect(gate.summary).toContain('topologyShape=mismatch')
    const gateText = formatCompareReport(gate)
    expect(gateText).toContain('Topology shape match (mode=gate, algo=brep-incidence-wl-v1): MISMATCH')
    expect(gateText).toContain('✗ Topology shape mismatch')
  }, 180000)

  it('WL fingerprint distinguishes same-histogram synthetic graphs with different adjacency', () => {
    const faces = Array.from({ length: 4 }, () => ({ surfaceType: 'plane', wireIndices: [0] }))
    const counts = { solids: 0, shells: 0, faces: 4, wires: 4, edges: 3, vertices: 0 }
    const makeGraph = (edgeFaces: number[][]): TopologyFingerprintGraph => ({
      counts,
      faces,
      edges: edgeFaces.map((_, i) => ({ edgeIndex: i, curveKind: 'line', faceIndices: edgeFaces[i]! })),
      adjacency: edgeFaces.map((_, i) => ({ edgeIndex: i, faceIndices: edgeFaces[i]! })),
    })
    const path = makeGraph([[0, 1], [1, 2], [2, 3]])
    const star = makeGraph([[0, 1], [0, 2], [0, 3]])
    const r = compareTopologyShapeGraphs(path, star, 'report')
    expect(r.match).toBe(false)
    expect(r.firstMismatch).toBe('wlColorMultisets')
    expect(r.differences).toHaveLength(1)
    expect(r.fingerprintA.counts).toEqual(counts)
    expect(r.fingerprintA.faceSurfaceHistogram).toEqual({ plane: 4 })
    expect(r.fingerprintA.edgeCurveHistogram).toEqual({ line: 3 })
    expect(r.fingerprintA.edgeFaceValenceHistogram).toEqual({ '2': 3 })
    expect(r.fingerprintA.faceWireCountHistogram).toEqual({ '1': 4 })
    expect(r.fingerprintA.wlDigest).not.toBe(r.fingerprintB.wlDigest)

    const pathTrace = topologyWlTrace(path)
    const starTrace = topologyWlTrace(star)
    // Oracle values recorded from the deterministic FNV-1a WL trace.
    expect(pathTrace.rounds).toEqual([
      '[["911dd905",2],["d6c5c9f4",2],["fbcd7fdc",3]]',
      '[["2f599c5b",2],["31e4a61c",2],["c6301ce8",2],["dd67b364",1]]',
      '[["2b4d0367",2],["34a7d1e2",2],["640089f3",1],["e7eb92c9",2]]',
      '[["d52cd451",2],["d76f4460",2],["f95d97c1",1],["fe39b768",2]]',
      '[["03182193",1],["51fcc530",2],["a12a13ee",2],["b06bd0dd",2]]',
      '[["468e700a",1],["5f03ee41",2],["88df4c7f",2],["f0926ca6",2]]',
    ])
    expect(starTrace.rounds).toEqual([
      '[["03b8080a",1],["d6c5c9f4",3],["fbcd7fdc",3]]',
      '[["c3f33426",3],["c6301ce8",3],["fc40f4aa",1]]',
      '[["0f554e50",3],["8a7703cd",3],["ab482c4c",1]]',
      '[["52f4b4da",3],["bf6fa26d",3],["f647d76d",1]]',
      '[["764b9476",1],["962e06de",3],["b92484f6",3]]',
      '[["76a29bc7",1],["a1f314e8",3],["d412af01",3]]',
    ])
    expect(pathTrace.digest).toBe('4b56476c')
    expect(starTrace.digest).toBe('633e9141')
  })
})
