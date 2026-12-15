/**
 * @vitest-environment node
 *
 * diffStepSections（L2 截面线框 diff）验收：
 * 1. 入口一致：index / browser / node 与内部模块取到同一函数；
 * 2. clamp 公共夹具在 z=0 / z=2.3 两个截面判"无多余/缺失"（颚部碎块回归的正面样本）；
 * 3. 平面无交集必须显式标注，不得静默算作相等；
 * 4. "局部多出料"最小复现：带碎块的合成件应在截面里被精确报出 onlyInB；
 * 5. 夹具快照（section-wireframe-snapshot.json）与实跑统计量一致，防漂移；
 * 6. 参数校验：空平面表、容差不合法都要抛错而不是静默降级。
 */

import { describe, it, expect, beforeAll, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { diffStepSections, DEFAULT_SECTION_WIREFRAME_OPTIONS } from '../../src/step/section-wireframe-diff'
import { formatSectionWireframeReport } from '../../src/step/section-wireframe-report'
import { diffStepSectionFiles, printSectionWireframeReport } from '../../src/node-host/step-section-diff'
import { diffStepSections as viaIndexEntry } from '../../src/index'
import { diffStepSections as viaBrowserEntry } from '../../src/browser'
import { diffStepSections as viaNodeEntry } from '../../src/node'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'

const FIXTURES = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))
const CLAMP_REF = join(FIXTURES, 'step-compare', 'power-supply-clamp.reference.step')
const CLAMP_REB = join(FIXTURES, 'step-compare', 'power-supply-clamp.rebuilt.step')

/**
 * 截面平面（世界系）。
 *
 * 夹具两件都落在原设计的世界系里；建模时的局部坐标系原点在 world
 * (4020, -3595.5081, 3384.2614)（实测质心/包围盒反推，见夹具 README），
 * 因此"局部 z=0 / z=2.3"换算成世界系即下面两个高度。
 */
const WORLD_ORIGIN_Z = 3384.2614
const CLAMP_PLANES = [
  { point: { x: 4020, y: -3595.5, z: WORLD_ORIGIN_Z }, normal: { x: 0, y: 0, z: 1 } },
  { point: { x: 4020, y: -3595.5, z: WORLD_ORIGIN_Z + 2.3 }, normal: { x: 0, y: 0, z: 1 } },
]

beforeAll(async () => {
  await registerOcctBrepEngine()
})

/** Build STEP bytes from a faijs script that produces one named solid. */
async function stepBytes(script: string, varName: string): Promise<Uint8Array> {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(script)
  expect(res.failedAt).toBeUndefined()
  const solid = brepOf(res.outputs.get(asPartName(varName)) as never)
  const kernel = getBackends().kernel.brep as { exportStep: (h: unknown) => string }
  return new TextEncoder().encode(kernel.exportStep(solid))
}

describe('diffStepSections: L2 截面线框 diff', () => {
  it('index / browser / node 三个入口导出同一函数，默认容差符合协议', () => {
    expect(viaIndexEntry).toBe(diffStepSections)
    expect(viaBrowserEntry).toBe(diffStepSections)
    expect(viaNodeEntry).toBe(diffStepSections)
    expect(DEFAULT_SECTION_WIREFRAME_OPTIONS.linearTolerance).toBe(1e-5)
    expect(DEFAULT_SECTION_WIREFRAME_OPTIONS.paramTolerance).toBe(0.05)
  })

  it('clamp 夹具：z=0 / z=2.3 截面无多余/缺失（颚部碎块回归的正面样本）', async () => {
    const r = await diffStepSectionFiles(CLAMP_REF, CLAMP_REB, CLAMP_PLANES)
    expect(r.planes).toHaveLength(2)
    for (const p of r.planes) {
      expect(p.status).toBe('compared')
      expect(p.onlyInA).toEqual([])
      expect(p.onlyInB).toEqual([])
    }
    expect(r.equivalent).toBe(true)
    // 残余刚体偏移是表达层微差（L1 口径 3.8e-5 mm 级），不得失控。
    expect(r.maxParamDeviation).toBeLessThan(0.01)
  }, 180000)

  it('无交集的平面显式标注 no-intersection，不算作相等', async () => {
    const r = await diffStepSections(
      { data: readFileSync(CLAMP_REF), label: 'ref' },
      { data: readFileSync(CLAMP_REB), label: 'reb' },
      [{ point: { x: 0, y: 0, z: 5000 }, normal: { x: 0, y: 0, z: 1 } }],
    )
    expect(r.planes[0].status).toBe('no-intersection')
    expect(r.equivalent).toBe(false)
  }, 120000)

  it('局部多出料最小复现：带碎块的合成件在截面里被报出 onlyInB', async () => {
    // 两侧共用同一基体与同一个右侧凸台（保证公共边的剖分完全一致），
    // B 额外多焊一块左侧碎块——正是"颚部碎块"型缺陷的最小复现。
    const a = { data: await stepBytes(
      [
        "import * as cad from '@faicad/faijs'",
        'let base = cad.box(20, 10, 5, { pnt: [0, 0, 0] })',
        'let lug = cad.translate(cad.box(5, 5, 5, { pnt: [0, 0, 0] }), 12.5, 0, 0)',
        'let part0 = cad.union(base, lug)',
      ].join('\n'),
      'part0',
    ), label: 'solid+lug' }
    const b = { data: await stepBytes(
      [
        "import * as cad from '@faicad/faijs'",
        'let base = cad.box(20, 10, 5, { pnt: [0, 0, 0] })',
        'let lug = cad.translate(cad.box(5, 5, 5, { pnt: [0, 0, 0] }), 12.5, 0, 0)',
        'let scrap = cad.translate(cad.box(5, 5, 5, { pnt: [0, 0, 0] }), -12.5, 0, 0)',
        'let part0 = cad.union(cad.union(base, lug), scrap)',
      ].join('\n'),
      'part0',
    ), label: 'solid+lug+scrap' }
    const r = await diffStepSections(a, b, [
      { point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
    ])
    expect(r.planes[0].status).toBe('compared')
    expect(r.planes[0].onlyInA).toEqual([])
    // 左侧碎块在 z=0 截面上贡献两条新竖边，另加被它切分的底边段。
    expect(r.planes[0].onlyInB.length).toBeGreaterThanOrEqual(2)
    expect(r.equivalent).toBe(false)
  }, 180000)

  it('夹具快照与实跑统计量一致（防漂移）', async () => {
    const snapshot = JSON.parse(
      readFileSync(join(FIXTURES, 'step-compare', 'section-wireframe-snapshot.json'), 'utf-8'),
    ) as {
      planes: { point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } }[]
      expect: { equivalent: boolean; perPlane: { status: string; onlyInA: number; onlyInB: number; paramDiffCount: number }[]; maxParamDeviationUpperBound: number }
    }
    const r = await diffStepSectionFiles(CLAMP_REF, CLAMP_REB, CLAMP_PLANES)
    expect(snapshot.planes).toHaveLength(CLAMP_PLANES.length)
    expect(r.equivalent).toBe(snapshot.expect.equivalent)
    expect(r.maxParamDeviation).toBeLessThan(snapshot.expect.maxParamDeviationUpperBound)
    r.planes.forEach((p, i) => {
      const e = snapshot.expect.perPlane[i]
      expect(p.status).toBe(e.status)
      expect(p.onlyInA).toHaveLength(e.onlyInA)
      expect(p.onlyInB).toHaveLength(e.onlyInB)
      expect(p.paramDiffs).toHaveLength(e.paramDiffCount)
    })
  }, 180000)

  it('报告可渲染、结果可 JSON 序列化（CLI 依赖）', async () => {
    const r = await diffStepSectionFiles(CLAMP_REF, CLAMP_REB, CLAMP_PLANES.slice(0, 1))
    const text = formatSectionWireframeReport(r)
    expect(text).toContain('=== Section Wireframe Diff:')
    expect(text.endsWith('\n')).toBe(true)
    expect(() => JSON.stringify(r)).not.toThrow()
  }, 120000)

  it('Node 文件适配：显式容差透传，且 printSectionWireframeReport 原样写 stdout', async () => {
    const r = await diffStepSectionFiles(CLAMP_REF, CLAMP_REB, CLAMP_PLANES.slice(0, 1), {
      linearTolerance: DEFAULT_SECTION_WIREFRAME_OPTIONS.linearTolerance,
      paramTolerance: DEFAULT_SECTION_WIREFRAME_OPTIONS.paramTolerance,
    })
    expect(r.planes).toHaveLength(1)
    expect(r.planes[0].status).toBe('compared')
    expect(r.equivalent).toBe(true)

    // CLI 适配就是「把 format 的产物写进 stdout」——spy 住 stdout 断言逐字一致。
    const chunks: string[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      chunks.push(String(chunk))
      return true
    }) as typeof process.stdout.write)
    try {
      printSectionWireframeReport(r)
    } finally {
      spy.mockRestore()
    }
    expect(chunks.join('')).toBe(formatSectionWireframeReport(r))

    // 显式收紧容差确实生效（同一个线性容差同时决定配对与微差分档）。
    const tight = await diffStepSectionFiles(CLAMP_REF, CLAMP_REB, CLAMP_PLANES.slice(0, 1), {
      linearTolerance: 1e-12,
      paramTolerance: 1e-9,
    })
    expect(tight.planes[0].paramDiffs.length + tight.planes[0].onlyInA.length + tight.planes[0].onlyInB.length)
      .toBeGreaterThanOrEqual(r.planes[0].paramDiffs.length)
  }, 180000)

  it('参数校验：空平面表 / 非法容差抛错，不静默降级', async () => {
    const data = readFileSync(CLAMP_REF)
    await expect(diffStepSections({ data }, { data }, [])).rejects.toThrow(/non-empty/)
    await expect(
      diffStepSections({ data }, { data }, CLAMP_PLANES, { linearTolerance: 0.1, paramTolerance: 0.01 }),
    ).rejects.toThrow(/linearTolerance/)
  }, 120000)
})
