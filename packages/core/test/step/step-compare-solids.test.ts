/**
 * WP-5: multi-solid per-member report, residual STEP export, assembly import/export roundtrip.
 *
 * @vitest-environment node
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { mkdtempSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { box } from '../../src/api/primitives'
import { compound, ensureSlot, type CompoundShape } from '../../src/shape'
import { exportStep } from '../../src/api/export-step'
import { compareStepBuffers } from '../../src/step/step-compare'
import { formatCompareReport } from '../../src/step/step-compare-report'
import { compareStepFiles } from '../../src/node-host/step-compare-files'
import { importStepImpl } from '../../src/api/import-step'
import {
  volume as measureVolume,
  centerOfMass as measureCenterOfMass,
  faceCount as measureFaceCount,
  bounds3D as measureBounds3D,
} from '../../src/api/measurement'
import { stepPlacements } from '../../src/api/step-placements'
import type { Shape } from '../../src/shape/types'

let stepTextA = ''
let stepTextB = ''
let stepTextSingle = ''
let currentAssemblyText = ''

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  const configure = (resolveFile?: (path: string) => Promise<ArrayBuffer>) => {
    configureBackends({
      contractVersion: CONTRACT_VERSION,
      config: { brepEngineId: 'occt', hostEnv: 'node' },
      kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
      fonts: undefined,
      texture: undefined,
      assets: resolveFile ? { resolveFile } : undefined,
      events: { emit: () => undefined },
    } as unknown as Backends)
  }
  configure()
  const b0 = await box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })
  const b1 = await box({ width: 10, depth: 10, height: 10, pnt: [20, 0, 0] })
  const b2 = await box({ width: 5, depth: 10, height: 10, pnt: [20, 0, 0] })
  const cA = compound([b0, b1])
  ensureSlot(cA).behavior = {
    memberNames: ['left', 'right'],
    memberColors: { left: [1, 0, 0], right: [0, 0, 1] },
  }
  cA.meta = { name: 'asmA' }
  stepTextA = exportStep(cA)!
  const cB = compound([b0, b2])
  ensureSlot(cB).behavior = {
    memberNames: ['left', 'right'],
    memberColors: { left: [1, 0, 0], right: [0, 0, 1] },
  }
  cB.meta = { name: 'asmB' }
  stepTextB = exportStep(cB)!
  stepTextSingle = exportStep(b0)!
  currentAssemblyText = stepTextA
  configure(async (path: string) => {
    if (path === 'asm.step') return bytes(currentAssemblyText).buffer as ArrayBuffer
    if (path === 'single.step') return bytes(stepTextSingle).buffer as ArrayBuffer
    throw new Error(`unexpected path ${path}`)
  })
}, 120000)

describe('WP-5 multi-solid compare report', () => {
  it('same multi-solid STEP: per-member details matched with COM/bbox/faceCount/residual fields', async () => {
    const r = await compareStepBuffers({ data: bytes(stepTextA) }, { data: bytes(stepTextA) })
    expect(r.equivalent).toBe(true)
    expect(r.solidDetails).toBeDefined()
    expect(r.solidDetails).toHaveLength(2)
    for (const d of r.solidDetails!) {
      expect(d.matched).toBe(true)
      expect(d.status).toBe('matched')
      expect(d.centerOfMass.a).toBeTruthy()
      expect(d.centerOfMass.b).toBeTruthy()
      expect(d.bbox.a).toBeTruthy()
      expect(d.bbox.b).toBeTruthy()
      expect(d.faceCount.a).toBe(6)
      expect(d.faceCount.b).toBe(6)
      expect(d.residualA).toBe(0)
      expect(d.residualB).toBe(0)
      expect(d.residualStatus).toBe('measured')
      expect(d.differences).toEqual([])
    }
    expect(r.firstDifference).toBeUndefined()
  })

  it('different second member: locates member 1 and reports residual bbox/volume/center', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'faijs-wp5-res-'))
    const fileA = join(tmp, 'a.step')
    const fileB = join(tmp, 'b.step')
    writeFileSync(fileA, stepTextA)
    writeFileSync(fileB, stepTextB)
    const outDir = join(tmp, 'residuals')
    const r = await compareStepFiles(fileA, fileB, { residualStepDir: outDir })
    expect(r.equivalent).toBe(false)
    expect(r.solidDetails).toBeDefined()
    const bad = r.solidDetails!.filter((d) => !d.matched)
    expect(bad.length).toBeGreaterThanOrEqual(1)
    expect(bad.some((d) => d.aIndex === 1 || d.bIndex === 1)).toBe(true)
    const first = bad[0]!
    expect(first.differences.length).toBeGreaterThan(0)
    expect(first.residualStatus).toBe('measured')
    expect(first.residualA).toBeGreaterThan(0)
    expect(r.firstDifference).toBeDefined()
    expect([0, 1]).toContain(r.firstDifference!.aIndex)
    expect(r.firstDifference!.kind).not.toBe('matched')
    expect(r.residualSteps).toBeDefined()
    const ab = r.residualSteps!.aMinusB
    expect(ab.status).toBe('measured')
    expect(ab.nonEmpty).toBe(true)
    expect(ab.volume).toBeGreaterThan(0)
    expect(ab.bbox).toBeTruthy()
    expect(ab.centerOfMass).toBeTruthy()
    expect(ab.solids).toBeGreaterThanOrEqual(1)
    expect(ab.step).toContain('ISO-10303-21')
    expect(ab.file).toBe(join(outDir, 'A-minus-B.step'))
    expect(existsSync(join(outDir, 'A-minus-B.step'))).toBe(true)
    if (r.residualSteps!.bMinusA.nonEmpty) {
      expect(existsSync(join(outDir, 'B-minus-A.step'))).toBe(true)
    }
    const report = formatCompareReport(r)
    expect(report).toContain('Solid members:')
    expect(report).toContain('First difference:')
    expect(report).toContain('Residual A-minus-B:')
    expect(report).toContain('bbox=')
    expect(report).toContain('firstCenter=')
  })

  it('missing member in B is listed as missing-in-b with residualA = member volume', async () => {
    const r = await compareStepBuffers(
      { data: bytes(stepTextA) },
      { data: bytes(stepTextSingle) },
      { booleanMode: 'whole' },
    )
    expect(r.solidDetails).toBeDefined()
    const missing = r.solidDetails!.find((d) => d.aIndex === 1 && d.bIndex === null)
    expect(missing).toBeDefined()
    expect(missing!.status).toBe('missing-in-b')
    expect(missing!.matched).toBe(false)
    expect(missing!.residualA).toBeCloseTo(1000, 3)
    expect(missing!.residualStatus).toBe('not-applicable')
    expect(r.firstDifference).toBeDefined()
    expect(r.firstDifference!.kind).toBe('missing-in-b')
  })

  it('residualStep: true returns STEP text without writing files', async () => {
    const r = await compareStepBuffers(
      { data: bytes(stepTextA) },
      { data: bytes(stepTextB) },
      { residualStep: true },
    )
    expect(r.residualSteps).toBeDefined()
    expect(r.residualSteps!.aMinusB.step).toContain('ISO-10303-21')
    expect(r.residualSteps!.aMinusB.file).toBeUndefined()
  })
})

describe('WP-5 assembly import metadata and export roundtrip', () => {
  it('import_step assembly exposes structural member metadata only and children', async () => {
    const shape = await importStepImpl({ path: 'asm.step', assembly: true })
    expect((shape as CompoundShape).kind).toBe('compound')
    const comp = shape as CompoundShape
    expect(comp.children).toHaveLength(2)
    const membersRaw = comp.meta?.metadata?.['faijs:assemblyMembers']
    expect(typeof membersRaw).toBe('string')
    const members = JSON.parse(membersRaw as string) as Array<Record<string, unknown> & {
      name: string
      color?: [number, number, number] | null
    }>
    expect(members.map((m) => m.name)).toEqual(['left', 'right'])
    expect(members[0]!.color).toBeTruthy()
    expect(members[0]!.color![0]).toBeGreaterThan(0.9)
    expect(members[1]!.color).toBeTruthy()
    expect(members[1]!.color![2]).toBeGreaterThan(0.9)
    for (const m of members) {
      for (const key of ['bbox', 'volume', 'centerOfMass', 'faceCount']) {
        expect(m).not.toHaveProperty(key)
      }
    }
    expect(comp.children[0]!.meta?.name).toBe('left')
    expect(comp.children[1]!.meta?.name).toBe('right')
    expect(comp.meta?.name).toBe('imported')
    // Measurements are explicit queries on the imported children, never precomputed into metadata.
    for (const child of comp.children) {
      expect(await measureVolume(child)).toBeCloseTo(1000, 2)
      expect(await measureFaceCount(child)).toBe(6)
      const com = await measureCenterOfMass(child)
      expect(com).toBeTruthy()
      expect(Number.isFinite(com.x)).toBe(true)
      const bounds = await measureBounds3D(child)
      expect(bounds.max[0] - bounds.min[0]).toBeCloseTo(10, 2)
      expect(bounds.max[1] - bounds.min[1]).toBeCloseTo(10, 2)
    }
    // stepPlacements only returns placement fields.
    const placements = stepPlacements(comp as unknown as Shape)
    expect(placements).toHaveLength(2)
    for (const p of placements) {
      for (const key of ['bbox', 'volume', 'centerOfMass', 'faceCount']) {
        expect(p).not.toHaveProperty(key)
      }
    }
  })

  it('exportStep keeps member count, names, colors and geometry (roundtrip equivalent)', async () => {
    const shape = await importStepImpl({ path: 'asm.step', assembly: true }) as CompoundShape
    const exported = exportStep(shape)!
    expect(exported).toContain('left')
    expect(exported).toContain('right')
    expect(exported).toContain('ISO-10303-21')
    const r = await compareStepBuffers(
      { data: bytes(stepTextA) },
      { data: bytes(exported) },
    )
    expect(r.equivalent, formatCompareReport(r)).toBe(true)
    expect(r.solidDetails).toHaveLength(2)
    // Re-import the exported assembly: names and member count survive the roundtrip.
    currentAssemblyText = exported
    const again = await importStepImpl({ path: 'asm.step', assembly: true }) as CompoundShape
    expect(again.children).toHaveLength(2)
    expect(again.children.map((c) => c.meta?.name)).toEqual(['left', 'right'])
    const members = JSON.parse(again.meta?.metadata?.['faijs:assemblyMembers'] as string) as Array<Record<string, unknown> & { name: string; color?: [number, number, number] | null }>
    expect(members.map((m) => m.name)).toEqual(['left', 'right'])
    expect(members[0]!.color).toBeTruthy()
    expect(members[0]!.color![0]).toBeGreaterThan(0.9)
    expect(members[1]!.color).toBeTruthy()
    expect(members[1]!.color![2]).toBeGreaterThan(0.9)
    for (const m of members) {
      for (const key of ['bbox', 'volume', 'centerOfMass', 'faceCount']) {
        expect(m).not.toHaveProperty(key)
      }
    }
    currentAssemblyText = stepTextA
  })
})