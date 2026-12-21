/** @vitest-environment node */
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'
import {
  STEP_LIMITS,
  STEP_TOOL_CATALOG,
  validateStepStructure,
  computeStepDeviation,
  createStepSession,
  runStepTool,
  runStepToolsBatch,
  verifyCandidate,
  checkStaticGate,
  sha256Hex,
  type StepOverview,
} from '../../src/step-tools'

beforeAll(async () => {
  await registerOcctBrepEngine()
})

async function exportBasicStep(script: string, varName = 'part'): Promise<Uint8Array> {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(script)
  expect(res.failedAt, JSON.stringify(res.failedAt)).toBeUndefined()
  const shape = res.outputs.get(asPartName(varName)) ?? [...res.outputs.values()][0]
  expect(shape).toBeTruthy()
  const solid = brepOf(shape as never)
  const kernel = getBackends().kernel.brep as { exportStep: (h: unknown) => string }
  return new TextEncoder().encode(kernel.exportStep(solid))
}

async function runPartCode(code: string) {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(code)
  if (res.failedAt) return { ok: false, error: JSON.stringify(res.failedAt) }
  const shape = res.outputs.get(asPartName('part')) ?? [...res.outputs.values()][0]
  if (!shape) return { ok: false, error: 'no output part' }
  return { ok: true, shape: shape as never }
}

const SAMPLE_OVERVIEW: StepOverview = {
  schemaVersion: 'step-overview@1',
  units: 'mm',
  source: { filename: 'a.step', bytes: 100, sha256: '0'.repeat(64), sourceUnits: 'mm', solidCount: 1 },
  solids: [{
    index: 0,
    bbox: [0, 0, 0, 10, 10, 10],
    volume: 1000,
    area: 600,
    com: [5, 5, 5],
    isValid: true,
    faceCount: 6,
    edgeCount: 12,
    vertexCount: 8,
    faceIdRange: [0, 6],
    edgeIdRange: [0, 12],
  }],
  totals: { bbox: [0, 0, 0, 10, 10, 10], volume: 1000, area: 600 },
  faceTypes: [{ type: 'PLANE', count: 6, area: 600 }],
  vocabulary: { planeNormals: [[0, 0, 1]], cylinderAxes: [], radii: [], coneHalfAnglesDeg: [] },
  candidateAxes: [{ id: 'axis-0', origin: [5, 5, 5], direction: [0, 0, 1], score: 1, source: 'plane_normal_vote' }],
  capabilities: {
    bandAxes: ['axis-0'],
    sectionPresets: ['xy-mid', 'yz-mid', 'zx-mid'],
    groups: ['patterns', 'surface_groups'],
    views: ['front', 'top', 'right', 'iso'],
  },
  warnings: [],
}

function validStructure() {
  return {
    schemaVersion: 'step-structure@1',
    units: 'mm',
    deliveryMode: 'single',
    solids: [{
      index: 0,
      structure: 'prismatic',
      route: 'prism-bands',
      forming: { kind: 'extrude', summary: 'box', params: [{ name: 'w', value: 10, unit: 'mm', source: 'measured' }] },
      features: [{
        id: 'base',
        op: 'base',
        type: 'box',
        params: [{ name: 'w', value: 10, unit: 'mm', source: 'measured' }],
        evidence: { faceIds: [0, 1], edgeIds: [0, 1] },
        dependsOn: [],
      }],
      symmetry: { kind: 'none' },
      uncertainties: [],
    }],
  }
}

describe('step-tools limits / catalog / hash', () => {
  it('runtime TS 镜像与 JSON 单一真源一致', () => {
    const dir = fileURLToPath(new URL('../../src/step-tools/', import.meta.url))
    expect(STEP_LIMITS).toEqual(JSON.parse(readFileSync(`${dir}limits.json`, 'utf8')))
    expect(STEP_TOOL_CATALOG).toEqual(JSON.parse(readFileSync(`${dir}tools.json`, 'utf8')))
  })

  it('limits 常量与方案一致', () => {
    expect(STEP_LIMITS.STEP_MAX_FILE_BYTES).toBe(52428800)
    expect(STEP_LIMITS.STEP_MODEL_MAX_RETRIES).toBe(5)
    expect(STEP_LIMITS.STEP_MODEL_MAX_ATTEMPTS).toBe(6)
    expect(STEP_LIMITS.STEP_PROGRAM_ACCEPT_DEVIATION).toBe(0.001)
    expect(STEP_LIMITS.STEP_MODEL_MAX_PROTOCOL_ERRORS).toBe(3)
  })

  it('tools.json 覆盖 P0 全部工具且每个工具带 JSON Schema', () => {
    const names = STEP_TOOL_CATALOG.tools.map((t) => t.name)
    for (const n of [
      'step_overview', 'step_list_faces', 'step_get_face', 'step_list_edges', 'step_get_edge',
      'step_section', 'step_band_profiles', 'step_find_patterns', 'step_surface_groups',
      'faijs_lookup', 'submit_structure', 'commit',
    ]) {
      expect(names).toContain(n)
    }
    for (const t of STEP_TOOL_CATALOG.tools) expect(t.parameters.type).toBe('object')
  })

  it('sha256 与已知向量一致', () => {
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('faijs_lookup 回归（step-model 真实失败回放）', () => {
  it('草图/回转 op 可查到，签名正确且 revolve 示例能重建目标圆柱', async () => {
    const lookup = runStepTool(
      'faijs_lookup',
      { ops: ['beginSketch', 'polyline', 'revolve', 'extrude'] },
      { pack: {} as never },
    ) as { ops: Record<string, { signature: string; example: string }> }
    const lookup2 = runStepTool(
      'faijs_lookup',
      { ops: ['rect', 'cylinder'] },
      { pack: {} as never },
    ) as { ops: Record<string, { signature: string; example: string }> }
    for (const op of ['beginSketch', 'polyline', 'revolve', 'extrude']) {
      expect(lookup.ops[op], `faijs_lookup 缺少 ${op}`).toBeTruthy()
    }
    for (const op of ['rect', 'cylinder']) {
      expect(lookup2.ops[op], `faijs_lookup 缺少 ${op}`).toBeTruthy()
    }
    expect(lookup.ops.revolve!.signature).toContain('cad.revolve(face, {')
    expect(lookup.ops.extrude!.signature).toContain('cad.extrude(face,')
    expect(lookup.ops.revolve!.example).toContain('const part =')

    const bytes = await exportBasicStep('const part = cad.cylinder(20, 50)')
    const session = createStepSession({ bytes, filename: 'cylinder.step' })
    try {
      const ctx = { pack: session.pack, referenceBytes: bytes, runCode: runPartCode }
      const verified = await verifyCandidate({ code: lookup.ops.revolve!.example }, ctx)
      expect(verified.verification.runOk, JSON.stringify(verified.feedback ?? verified.verification)).toBe(true)
      expect(verified.status).toBe('EQUIVALENT')
    } finally {
      session.dispose()
    }
  })

  it('查询未命中的 op 时返回可用 op 清单而不是空结果', () => {
    const lookup = runStepTool(
      'faijs_lookup',
      { ops: ['sketch', 'no_such_op'] },
      { pack: {} as never },
    ) as { ops: Record<string, unknown>; available?: string[]; missing?: string[] }
    expect(lookup.ops).toEqual({})
    expect(lookup.available).toEqual(expect.arrayContaining(['beginSketch', 'rect', 'polyline', 'revolve', 'extrude']))
    expect(lookup.missing).toEqual(['sketch', 'no_such_op'])
  })
})

describe('validateStepStructure', () => {
  it('合法结构通过并按 index 排序归一化', () => {
    const r = validateStepStructure(validStructure(), SAMPLE_OVERVIEW)
    expect(r.ok).toBe(true)
    if (r.ok) expect(Array.isArray(r.value.solids)).toBe(true)
  })

  it('拒绝未知键、错误单位与越界 evidence', () => {
    const bad = validStructure() as Record<string, unknown>
    ;(bad as { extra?: unknown }).extra = 1
    bad.units = 'cm'
    const r = validateStepStructure(bad, SAMPLE_OVERVIEW)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      const reasons = r.errors.map((e) => `${e.path}:${e.reason}`)
      expect(reasons).toContain('$.extra:unknown_key')
      expect(reasons).toContain('$.units:must_be_mm')
    }
    const badEv = validStructure()
    badEv.solids[0]!.features[0]!.evidence.faceIds = [99]
    const r2 = validateStepStructure(badEv, SAMPLE_OVERVIEW)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.errors.some((e) => e.reason.includes('out_of_solid_0_range'))).toBe(true)
  })

  it('拒绝首 feature 非 base 或 dependsOn 引用后面的 feature', () => {
    const bad = validStructure()
    bad.solids[0]!.features[0]!.op = 'add'
    const r = validateStepStructure(bad, SAMPLE_OVERVIEW)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.some((e) => e.reason === 'first_feature_must_be_base')).toBe(true)
  })
})

describe('computeStepDeviation', () => {
  const base = {
    volume: 1000,
    bbox: [0, 0, 0, 10, 10, 10] as [number, number, number, number, number, number],
    centerOfMass: [5, 5, 5] as [number, number, number],
  }

  it('相同指标为 0，严格按公式计算', () => {
    const same = computeStepDeviation(base, base)
    expect(same.stepDeviation).toBe(0)
    expect(same.components?.global.relVolumeDiff).toBe(0)

    const cand = { volume: 1000.9, bbox: [0.002, 0, 0, 10, 10, 10] as [number, number, number, number, number, number], centerOfMass: [5, 5, 5] as [number, number, number] }
    const r = computeStepDeviation(base, cand)
    expect(r.stepDeviation).not.toBeNull()
    expect(r.stepDeviation!).toBeLessThan(0.001)
    expect(r.components?.global.relVolumeDiff).toBeCloseTo(0.0009, 12)
  })

  it('缺失/非有限/体积<=0/solid 数不等返回 null', () => {
    expect(computeStepDeviation({ ...base, volume: 0 }, base).stepDeviation).toBeNull()
    expect(computeStepDeviation(base, { ...base, volume: NaN }).stepDeviation).toBeNull()
    expect(computeStepDeviation({ ...base, perSolid: [base, base] }, { ...base, perSolid: [base] }).stepDeviation).toBeNull()
  })

  it('多实体逐实体配对并取所有分量最大值', () => {
    const a1 = { volume: 100, bbox: [0, 0, 0, 10, 10, 10] as [number, number, number, number, number, number], centerOfMass: [5, 5, 5] as [number, number, number] }
    const a2 = { volume: 200, bbox: [20, 0, 0, 30, 10, 10] as [number, number, number, number, number, number], centerOfMass: [25, 5, 5] as [number, number, number] }
    const b1 = { ...a1 }
    const b2 = { ...a2, volume: 200.1 }
    const r = computeStepDeviation({ ...base, perSolid: [a1, a2] }, { ...base, perSolid: [b1, b2] })
    expect(r.stepDeviation).not.toBeNull()
    expect(r.components?.solids.length).toBe(2)
    expect(r.stepDeviation!).toBeGreaterThanOrEqual(r.components!.solids[1]!.relVolumeDiff)
  })
})

describe('checkStaticGate', () => {
  it('禁止 import_step/exportStep/fetch/eval/动态 import，忽略注释与字符串', () => {
    expect(checkStaticGate('const part = cad.cylinder(10, 20)').ok).toBe(true)
    expect(checkStaticGate('// import_step\nconst s = "fetch"\nconst part = cad.box(1,1,1)').ok).toBe(true)
    expect(checkStaticGate('const p = cad.import_step({path:"x"})').ok).toBe(false)
    expect(checkStaticGate('const p = eval("1")').ok).toBe(false)
    expect(checkStaticGate('import("x")').ok).toBe(false)
  })
})

describe('ingest + tools + verify（真实 OCCT 内核）', () => {
  it('圆柱 STEP ingest：概览/面/边/截面/band 与 canonical ID', async () => {
    const bytes = await exportBasicStep("const part = cad.cylinder(20, 50)")
    const session = createStepSession({ bytes, filename: 'cylinder.step' })
    try {
      const { pack } = session
      expect(pack.overview.source.solidCount).toBe(1)
      expect(pack.overview.source.filename).toBe('cylinder.step')
      expect(pack.overview.source.sourceUnits).toBe('mm')
      expect(pack.overview.solids[0]!.isValid).toBe(true)
      expect(pack.overview.totals.volume).toBeCloseTo(Math.PI * 400 * 50, 1)
      expect(pack.faces.length).toBeGreaterThanOrEqual(3)
      expect(pack.edges.length).toBeGreaterThanOrEqual(3)
      const ids = pack.faces.map((f) => f.id)
      expect(ids).toEqual(ids.map((_, i) => i))
      expect(pack.overview.solids[0]!.faceIdRange).toEqual([0, pack.faces.length])
      expect(pack.overview.solids[0]!.edgeIdRange).toEqual([0, pack.edges.length])
      expect(pack.faces.some((f) => f.surfaceType.toLowerCase() === 'cylinder')).toBe(true)
      expect(pack.overview.candidateAxes.length).toBeGreaterThan(0)
      expect(pack.overview.candidateAxes[0]!.id).toBe('axis-0')
      expect(pack.overview.capabilities.sectionPresets).toContain('xy-mid')
      expect(pack.sections['xy-mid']?.loops.length).toBeGreaterThan(0)
      expect(pack.overview.capabilities.bandAxes.length).toBeGreaterThan(0)

      const ov = runStepTool('step_overview', {}, { pack, session }) as { overview: StepOverview }
      expect(ov.overview.schemaVersion).toBe('step-overview@1')
      const listed = runStepTool('step_list_faces', { surface_type: 'cylinder' }, { pack, session }) as { total: number; faces: Array<{ id: number }> }
      expect(listed.total).toBe(1)
      const fid = listed.faces[0]!.id
      const detail = runStepTool('step_get_face', { id: fid }, { pack, session }) as { face: { id: number; edgeIds: number[] } }
      expect(detail.face.id).toBe(fid)
      expect(detail.face.edgeIds.length).toBeGreaterThan(0)

      const edges = runStepTool('step_list_edges', {}, { pack, session }) as { total: number; edges: Array<{ id: number }> }
      expect(edges.total).toBe(pack.edges.length)
      const edgeDetail = runStepTool('step_get_edge', { id: 0 }, { pack, session }) as { edge: { id: number } }
      expect(edgeDetail.edge.id).toBe(0)

      const sec = runStepTool('step_section', { preset: 'xy-mid' }, { pack, session }) as { section: { loops: unknown[] } }
      expect(sec.section.loops.length).toBeGreaterThan(0)
      const custom = runStepTool('step_section', { point: [0, 0, 25], normal: [0, 0, 1] }, { pack, session }) as { section: { loops: unknown[] } }
      expect(custom.section.loops.length).toBeGreaterThan(0)

      const batch = runStepToolsBatch([
        { id: '1', name: 'step_overview', arguments: {} },
        { id: '2', name: 'step_get_face', arguments: { id: 99999 } },
      ], { pack, session })
      expect(batch[0]!.ok).toBe(true)
      expect(batch[1]!.ok).toBe(false)
    } finally {
      session.dispose()
    }
  })

  it('同一 STEP 重复 ingest canonical ID 完全一致', async () => {
    const bytes = await exportBasicStep("const part = cad.cylinder(20, 50)")
    const a = createStepSession({ bytes, filename: 'c.step' })
    const b = createStepSession({ bytes, filename: 'c.step' })
    try {
      expect(a.pack.faces.map((f) => [f.id, f.surfaceType, f.localIndex])).toEqual(b.pack.faces.map((f) => [f.id, f.surfaceType, f.localIndex]))
      expect(a.pack.edges.map((e) => [e.id, e.curveKind])).toEqual(b.pack.edges.map((e) => [e.id, e.curveKind]))
      expect(a.pack.overview.source.sha256).toBe(b.pack.overview.source.sha256)
      expect(a.pack.overview.candidateAxes).toEqual(b.pack.overview.candidateAxes)
    } finally {
      a.dispose()
      b.dispose()
    }
  })

  it('verifyCandidate：同尺寸圆柱 EQUIVALENT 且 stepDeviation=0；错尺寸得到偏差；非法代码被静态门拒绝', async () => {
    const bytes = await exportBasicStep("const part = cad.cylinder(20, 50)")
    const session = createStepSession({ bytes, filename: 'cylinder.step' })
    try {
      const ctx = { pack: session.pack, referenceBytes: bytes, runCode: runPartCode }
      const good = await verifyCandidate({ code: 'const part = cad.cylinder(20, 50)' }, ctx)
      expect(good.verification.runOk).toBe(true)
      expect(good.verification.exportOk).toBe(true)
      expect(good.verification.allSolidsValid).toBe(true)
      expect(good.status).toBe('EQUIVALENT')
      expect(good.metrics.stepDeviation).toBeCloseTo(0, 12)

      const badGate = await verifyCandidate({ code: "const part = cad.import_step({ path: 'x.step' })" }, ctx)
      expect(badGate.status).toBe('STATIC_GATE_FAILED')
      expect(badGate.verification.runOk).toBe(false)

      const wrong = await verifyCandidate({ code: 'const part = cad.cylinder(19.9, 50)' }, ctx)
      expect(wrong.verification.runOk).toBe(true)
      expect(wrong.verification.exportOk).toBe(true)
      expect(['DIFFERENT', 'GEOMETRY_EQUIVALENT_UNVERIFIED']).toContain(wrong.status)
      expect(wrong.metrics.stepDeviation).not.toBeNull()
      expect(wrong.metrics.stepDeviation!).toBeGreaterThan(0.001)
    } finally {
      session.dispose()
    }
  })
})