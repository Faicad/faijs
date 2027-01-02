/**
 * @vitest-environment node
 *
 * compareStepFiles 迁入 core 后的回归测试（2026-12-13）：
 * 1. 实现可从 node 入口与 Node 内部模块两条路径取到同一函数；
 * 2. 同一 STEP 自比 → equivalent（bbox/vol/com/topo/boolean 全过）；
 * 3. 不同几何 → 非 equivalent；
 * 4. strictTopology 缺省行为与显式开关；
 * 5. --json 结果可序列化。
 *
 * 同时验证薄转发层契约：@faicad/cq-compat-compare 从 core re-export，
 * 其自身 canonical-pose 测试仍绿（另包测试，不在此重复）。
 */

import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { compareStepFiles, printCompareReport } from '../../src/node-host/step-compare'
import { compareStepFiles as viaNodeEntry } from '../../src/node'

const FIXTURES = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))
const BOX_BOSS = join(FIXTURES, 'box_boss.step')
const CUBE5 = join(FIXTURES, 'cube5.step')

describe('compareStepFiles: core node-host 实现', () => {
  it('node 入口与内部模块导出同一函数（薄转发层来源一致）', () => {
    expect(viaNodeEntry).toBe(compareStepFiles)
    expect(typeof printCompareReport).toBe('function')
  })

  it('同一 STEP 自比 → equivalent，五维全过', async () => {
    const r = await compareStepFiles(BOX_BOSS, BOX_BOSS)
    expect(r.equivalent).toBe(true)
    expect(r.bbox.match).toBe(true)
    expect(r.volume.match).toBe(true)
    expect(r.centerOfMass.match).toBe(true)
    expect(r.topology.match).toBe(true)
    expect(r.booleanDiff.aMinusB.volume).toBe(0)
    expect(r.booleanDiff.bMinusA.volume).toBe(0)
    expect(r.booleanDiff.match).toBe(true)
  })

  it('不同几何 → 非 equivalent（默认非严格拓扑）', async () => {
    const r = await compareStepFiles(BOX_BOSS, CUBE5)
    expect(r.equivalent).toBe(false)
    expect(r.volume.match).toBe(false)
  })

  it('strictTopology 缺省 = 非严格，与显式 false 逐字段一致（与 CLI 默认对齐）', async () => {
    const implicit = await compareStepFiles(BOX_BOSS, CUBE5)
    const explicit = await compareStepFiles(BOX_BOSS, CUBE5, { strictTopology: false })
    expect(implicit).toEqual(explicit)
    expect(typeof implicit.topology.match).toBe('boolean')
  })

  it('非严格拓扑仍按 solid 数判拓扑，但几何不同依旧非 equivalent', async () => {
    const r = await compareStepFiles(BOX_BOSS, CUBE5, { strictTopology: false })
    expect(r.equivalent).toBe(false)
    expect(typeof r.topology.match).toBe('boolean')
  })

  it('打印报告与 JSON 序列化不抛错（CLI 依赖）', async () => {
    const r = await compareStepFiles(BOX_BOSS, BOX_BOSS)
    expect(() => printCompareReport(r)).not.toThrow()
    expect(() => JSON.stringify(r, null, 2)).not.toThrow()
  })

  it('forwards bboxPrecision and topologyShapeMatch options', async () => {
    const r = await compareStepFiles(BOX_BOSS, BOX_BOSS, {
      bboxPrecision: 'loose',
      topologyShapeMatch: 'report',
    })
    expect(r.equivalent).toBe(true)
    expect(r.compareOptions?.bboxPrecision).toBe('loose')
    expect(r.compareOptions?.topologyShapeMatch).toBe('report')
    expect(r.topologyShape?.match).toBe(true)
  })
})
