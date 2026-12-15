/**
 * @vitest-environment node
 *
 * locateStepTopologyDiff（L3 拓扑差异定位，计划 E4）验收：
 * 1. 入口一致：/index、/browser、/node 与内部模块取到同一函数；
 * 2. clamp 一对件（参考 vs 重建）：未配对 = 2 条边 + 2 个顶点，全部带
 *    "同一几何/切点"类别（collinear / coplanar-tangent-point），无 isolated，
 *    位置落在鼻锥-矩形段的切线过渡区且数值可人工复核；
 * 3. 同一 STEP 自比 → aligned=true，未配对清单为空；
 * 4. 平移副本（真实错位）→ 大量未配对，证明不是恒空报告；
 * 5. 容差收紧 → 配对数下降（容差确实在起作用）；
 * 6. 结果可 JSON 序列化、报告非空；非法容差抛错。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import {
  locateStepTopologyDiff,
  DEFAULT_TOPOLOGY_LOCATE_TOLERANCE,
} from '../../src/step/topology-diff'
import { formatTopologyDiffReport } from '../../src/step/topology-diff-report'
import { locateStepTopologyDiff as viaIndexEntry } from '../../src/index'
import { locateStepTopologyDiff as viaBrowserEntry } from '../../src/browser'
import { locateStepTopologyDiffFiles, printTopologyDiffReport } from '../../src/node-host/topology-diff-files'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'

const FIXTURES = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))
const REF = join(FIXTURES, 'step-compare/power-supply-clamp.reference.step')
const REB = join(FIXTURES, 'step-compare/power-supply-clamp.rebuilt.step')

beforeAll(async () => {
  await registerOcctBrepEngine()
})

async function stepBytes(script: string, varName: string): Promise<Uint8Array> {
  const runtime = createRuntime(createNodePorts(), 'brep')
  const res = await runtime.execute(script)
  expect(res.failedAt).toBeUndefined()
  const solid = brepOf(res.outputs.get(asPartName(varName)) as never)
  const kernel = getBackends().kernel.brep as { exportStep: (h: unknown) => string }
  return new TextEncoder().encode(kernel.exportStep(solid))
}

/** 带位移的盒子 STEP 字节（用 faijs 自身导出，避免测试依赖内核变换 API）。 */
function boxAtBytes(dx: number, dy: number, dz: number): Promise<Uint8Array> {
  return stepBytes(
    ["import * as cad from '@faicad/faijs'", 'let part0 = cad.box(10, 10, 10, { align: "min" })', `let part1 = cad.translate(part0, [${dx}, ${dy}, ${dz}])`].join('\n'),
    'part1',
  )
}

describe('locateStepTopologyDiff: L3 差异定位', () => {
  it('index / browser / node 三个入口导出同一函数（Node 文件适配另算）', () => {
    expect(viaIndexEntry).toBe(locateStepTopologyDiff)
    expect(viaBrowserEntry).toBe(locateStepTopologyDiff)
    expect(typeof locateStepTopologyDiffFiles).toBe('function')
    expect(DEFAULT_TOPOLOGY_LOCATE_TOLERANCE).toBeGreaterThan(0)
  })

  it('clamp 一对件：未配对 = 2 条边 + 2 个顶点，类别全部可解释、无 isolated', async () => {
    const r = await locateStepTopologyDiff({ data: readFileSync(REF) }, { data: readFileSync(REB) })
    expect(r.aligned).toBe(false)
    expect(r.edgesOnlyInA).toEqual([])
    expect(r.verticesOnlyInA).toEqual([])
    expect(r.edgesOnlyInB).toHaveLength(2)
    expect(r.verticesOnlyInB).toHaveLength(2)
    // 类别：长 bspline 被剖分 → collinear；多出顶点落在对侧边上 → coplanar-tangent-point
    for (const e of r.edgesOnlyInB) expect(e.category).toBe('collinear')
    for (const v of r.verticesOnlyInB) expect(v.category).toBe('coplanar-tangent-point')
    expect([...r.edgesOnlyInB, ...r.verticesOnlyInB].every((x) => x.nearestDistance !== null)).toBe(true)
  }, 120000)

  it('clamp 未配对元素位置落在鼻锥-矩形段过渡区（数值可人工复核）', async () => {
    const r = await locateStepTopologyDiff({ data: readFileSync(REF) }, { data: readFileSync(REB) })
    // 两条多余边是侧壁上被 union 缝切开的半段弧（中点在 z≈3389.14，长 12.1mm）
    const edgeMids = r.edgesOnlyInB.map((e) => e.edge.mid)
    for (const mid of edgeMids) {
      expect(mid.z).toBeCloseTo(3389.14, 1)
      expect(Math.abs(mid.x)).toBeGreaterThan(3900)
    }
    expect(r.edgesOnlyInB.every((e) => Math.abs(e.edge.length - 12.1017) < 1e-3)).toBe(true)
    // 两个多余顶点在中面 z=3384.2614 上、x=3967.5/4072.5 的剖分点
    const xs = r.verticesOnlyInB.map((v) => v.position.x).sort((a, b) => a - b)
    expect(xs[0]).toBeCloseTo(3967.5, 3)
    expect(xs[1]).toBeCloseTo(4072.5, 3)
    for (const v of r.verticesOnlyInB) {
      expect(v.position.z).toBeCloseTo(3384.2614, 3)
      expect(v.nearestDistance!).toBeLessThan(1e-4)
    }
  }, 120000)

  it('同一 STEP 自比 → aligned=true，未配对清单为空', async () => {
    const r = await locateStepTopologyDiff({ data: readFileSync(REB) }, { data: readFileSync(REB) })
    expect(r.aligned).toBe(true)
    expect(r.edgesOnlyInA).toEqual([])
    expect(r.edgesOnlyInB).toEqual([])
    expect(r.verticesOnlyInA).toEqual([])
    expect(r.verticesOnlyInB).toEqual([])
    expect(r.edgesMatched).toBeGreaterThan(0)
  }, 120000)

  it('平移副本（真实错位）→ 大量未配对，证明报告不是恒空', async () => {
    const base = await boxAtBytes(0, 0, 0)
    const moved = await boxAtBytes(50, 0, 0)
    const r = await locateStepTopologyDiff({ data: base }, { data: moved })
    expect(r.aligned).toBe(false)
    expect(r.edgesOnlyInA.length + r.edgesOnlyInB.length).toBeGreaterThan(0)
    expect(r.verticesOnlyInA.length + r.verticesOnlyInB.length).toBeGreaterThan(0)
  }, 120000)

  it('容差收紧 → 配对数下降（容差参数确实生效；小盒子避免扫全件）', async () => {
    const base = await boxAtBytes(0, 0, 0)
    const nudged = await boxAtBytes(0, 0, 0.001)
    const loose = await locateStepTopologyDiff({ data: base }, { data: nudged }, { tolerance: 1e-2 })
    const tight = await locateStepTopologyDiff({ data: base }, { data: nudged }, { tolerance: 1e-9 })
    expect(loose.aligned).toBe(true)
    expect(loose.edgesMatched).toBeGreaterThan(tight.edgesMatched)
    expect(tight.aligned).toBe(false)
  }, 120000)

  it('结果可 JSON 序列化，报告非空；非法容差抛错', async () => {
    const r = await locateStepTopologyDiff({ data: readFileSync(REB) }, { data: readFileSync(REB) })
    expect(() => JSON.stringify(r)).not.toThrow()
    expect(formatTopologyDiffReport(r).length).toBeGreaterThan(0)
    expect(printTopologyDiffReport).toBeInstanceOf(Function)
    await expect(
      locateStepTopologyDiff({ data: readFileSync(REB) }, { data: readFileSync(REB) }, { tolerance: 0 }),
    ).rejects.toThrow(/tolerance/)
  }, 120000)

  it('Node 文件适配：显式 tolerance 透传到内核（自比按默认容差对齐）', async () => {
    const r = await locateStepTopologyDiffFiles(REB, REB, { tolerance: DEFAULT_TOPOLOGY_LOCATE_TOLERANCE })
    expect(r.aligned).toBe(true)
    expect(r.edgesOnlyInA).toEqual([])
    expect(r.edgesOnlyInB).toEqual([])
    expect(r.edgesMatched).toBeGreaterThan(0)
    // 文件适配与缓冲适配同一条内核路径：同一对文件的结论必须一致。
    const viaBuffers = await locateStepTopologyDiff({ data: readFileSync(REB) }, { data: readFileSync(REB) })
    expect(r.edgesMatched).toBe(viaBuffers.edgesMatched)
    // 非法容差在文件入口同样报错，不静默降级。
    await expect(locateStepTopologyDiffFiles(REB, REB, { tolerance: 0 })).rejects.toThrow(/tolerance/)
  }, 180000)
})
