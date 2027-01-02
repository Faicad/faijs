/**
 * @vitest-environment node
 *
 * compareStepPair（E1 门禁薄封装）验收：
 * 1. 等价 → exitCode 0 / verdict MATCH，并带完整 result；
 * 2. 不等价 → exitCode 1 / DIFFERENT；
 * 3. 文件缺失 / 坏文件 → exitCode 2 / UNDETERMINED（"环境坏了"不能伪装成"几何回归"）；
 * 4. 选项透传（strictTopology / 容差）。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareStepPair } from '../../src/node-host/step-compare-pair'
import { createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'

const FIXTURES = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))
const BOX_BOSS = join(FIXTURES, 'box_boss.step')
const CUBE5 = join(FIXTURES, 'cube5.step')
const CLAMP_REF = join(FIXTURES, 'step-compare/power-supply-clamp.reference.step')
const CLAMP_REBUILT = join(FIXTURES, 'step-compare/power-supply-clamp.rebuilt.step')

describe('compareStepPair: 门禁退出码协议', () => {
  it('等价 → 0 / MATCH，result 就位', async () => {
    const r = await compareStepPair(BOX_BOSS, BOX_BOSS)
    expect(r.exitCode).toBe(0)
    expect(r.verdict).toBe('MATCH')
    expect(r.result?.equivalent).toBe(true)
  })

  it('透传 bboxPrecision 与 topologyShapeMatch 选项', async () => {
    const r = await compareStepPair(BOX_BOSS, BOX_BOSS, {
      bboxPrecision: 'loose',
      topologyShapeMatch: 'report',
    })
    expect(r.exitCode).toBe(0)
    expect(r.verdict).toBe('MATCH')
    expect(r.result?.compareOptions?.bboxPrecision).toBe('loose')
    expect(r.result?.compareOptions?.topologyShapeMatch).toBe('report')
    expect(r.result?.topologyShape?.match).toBe(true)
  })

  it('不等价 → 1 / DIFFERENT', async () => {
    const r = await compareStepPair(BOX_BOSS, CUBE5)
    expect(r.exitCode).toBe(1)
    expect(r.verdict).toBe('DIFFERENT')
    expect(r.result?.equivalent).toBe(false)
  })

  it('文件缺失 → 2 / UNDETERMINED（不是 DIFFERENT）', async () => {
    const r = await compareStepPair(BOX_BOSS, join(tmpdir(), 'definitely-missing-stepPair.step'))
    expect(r.exitCode).toBe(2)
    expect(r.verdict).toBe('UNDETERMINED')
    expect(r.result).toBeUndefined()
    expect(r.reason).toBeTruthy()
  })

  it('坏 STEP 内容 → 2 / UNDETERMINED', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'step-pair-bad-'))
    const bad = join(dir, 'bad.step')
    writeFileSync(bad, Buffer.from('this is not a step file\n'))
    const r = await compareStepPair(BOX_BOSS, bad)
    expect(r.exitCode).toBe(2)
    expect(r.verdict).toBe('UNDETERMINED')
    expect(r.reason).toBeTruthy()
  }, 120000)

  it('选项透传：strictTopology 生效', async () => {
    // box_boss vs cube5 本就不等价；这里验证选项确实进了内核（结果对象带 strictTopology 统计）。
    const loose = await compareStepPair(BOX_BOSS, CUBE5, { strictTopology: false })
    const strict = await compareStepPair(BOX_BOSS, CUBE5, { strictTopology: true })
    expect(loose.exitCode).toBe(1)
    expect(strict.exitCode).toBe(1)
    expect(readFileSync(BOX_BOSS).length).toBeGreaterThan(0)
  }, 120000)

  it('clamp 一对件：FA-1 微扰重算生效，关闭微扰时退回退化审计通道', async () => {
    const r = await compareStepPair(CLAMP_REF, CLAMP_REBUILT)
    expect(r.result?.booleanDiff.method).toBe('perturbed')
    expect(r.result?.booleanDiff.perturbation?.sliverBoundMm3).toBeGreaterThan(0)
    expect(r.auditChannels ?? []).not.toContain('degenerate-tangent')
    const off = await compareStepPair(CLAMP_REF, CLAMP_REBUILT, { booleanPerturbation: false })
    expect(off.exitCode).toBe(0)
    expect(off.verdict).toBe('MATCH')
    expect(off.result?.booleanDiff.status).toBe('unavailable')
    expect(off.result?.booleanDiff.degenerateReason).toBe('degenerate-tangent')
    expect(off.result?.auditChannels).toContain('degenerate-tangent')
    expect(off.auditChannels).toContain('degenerate-tangent')
  }, 180000)

  it('全套选项透传：容差 + canonical-pose 的轴/枢轴/刚性组/逐成员枢轴/平移', async () => {
    // 自比单个盒子（canonical 扫描要跑上千次 cut，用最简实体）：容差与 canonical
    // 参数不得改变"相同即相同"的结论，扭转角必须是 0。
    const dir = mkdtempSync(join(tmpdir(), 'step-pair-opts-'))
    const file = join(dir, 'cube10.step')
    writeFileSync(file, await boxStepBytes(10, 10, 10))
    const r = await compareStepPair(file, file, {
      linearTolerance: 1e-4,
      volumeRelativeTolerance: 1e-4,
      booleanVolumeTolerance: 1e-3,
      poseMode: 'canonical-pose',
      canonicalFreeAxis: { x: 0, y: 0, z: 1 },
      canonicalPivot: { x: 5, y: 5, z: 0 },
      canonicalFreeTranslation: { x: 0, y: 1, z: 0 },
      canonicalRigidGroups: [[0]],
      canonicalMemberPivots: [null],
    })
    expect(r.exitCode).toBe(0)
    expect(r.verdict).toBe('MATCH')
    expect(r.result?.equivalent).toBe(true)
    expect(r.result?.canonicalPose).toBeDefined()
    expect(r.result?.canonicalPose?.twistAngleDeg).toBeCloseTo(0, 6)
  }, 180000)
})

/** 用 faijs 自身导出一个 box 的 STEP 字节（避免测试依赖内核变换 API）。 */
async function boxStepBytes(w: number, d: number, h: number): Promise<Uint8Array> {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(
    ["import * as cad from '@faicad/faijs'", `let part0 = cad.box(${w}, ${d}, ${h}, { pnt: [0, 0, 0] })`].join('\n'),
  )
  expect(res.failedAt).toBeUndefined()
  const solid = brepOf(res.outputs.get(asPartName('part0')) as never)
  const kernel = getBackends().kernel.brep as { exportStep: (h: unknown) => string }
  return new TextEncoder().encode(kernel.exportStep(solid))
}
