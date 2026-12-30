/**
 * @vitest-environment node
 *
 * compareStepBuffers（buffer 级 STEP 比较，2026-12-13 迁入 core）验收：
 * 1. 入口一致：/index、/browser、/node 与内部模块取到同一函数；
 * 2. 同一 STEP 自比 → EQUIVALENT，label 默认 `<bufferA>/<bufferB>`；
 * 3. 与 compareStepFiles 在相同选项下逐字段一致（除 label）；
 * 4. 非零 byteOffset 的 Uint8Array 视图与精确切片等价（8 KB pool 回归守卫）；
 * 5. 布尔门（I-6）：体积/bbox 门被容差放开后，布尔差仍能否决等价；
 * 6. canonical-pose 的轴/枢轴/刚性组/逐成员枢轴/平移参数都跑得通。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { compareStepBuffers, E_OCCT_NOT_INITIALIZED } from '../../src/step/step-compare'
import { formatCompareReport } from '../../src/step/step-compare-report'
import { compareStepFiles } from '../../src/node-host/step-compare-files'
import { compareStepBuffers as viaIndexEntry } from '../../src/index'
import { compareStepBuffers as viaBrowserEntry } from '../../src/browser'
import { compareStepBuffers as viaNodeEntry } from '../../src/node'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'

const FIXTURES = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))
const BOX_BOSS = join(FIXTURES, 'box_boss.step')
const CUBE5 = join(FIXTURES, 'cube5.step')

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

/** One box of given dimensions, as STEP bytes. */
function boxBytes(x: number, y: number, z: number): Promise<Uint8Array> {
  return stepBytes(["import * as cad from '@faicad/faijs'", `let part0 = cad.box(${x}, ${y}, ${z}, { pnt: [0, 0, 0] })`].join('\n'), 'part0')
}

/** Strip labels so two results can be compared field by field. */
function withoutLabels<T extends { labelA: string; labelB: string; fileA: string; fileB: string }>(r: T) {
  const { labelA: _a, labelB: _b, fileA: _fa, fileB: _fb, ...rest } = r
  return rest
}

describe('compareStepBuffers: buffer 级入口', () => {
  it('index / browser / node 三个入口导出同一函数', () => {
    expect(viaIndexEntry).toBe(compareStepBuffers)
    expect(viaBrowserEntry).toBe(compareStepBuffers)
    expect(viaNodeEntry).toBe(compareStepBuffers)
    expect(typeof E_OCCT_NOT_INITIALIZED).toBe('string')
  })

  it('同一 STEP 自比 → equivalent，label 默认 <bufferA>/<bufferB>', async () => {
    const data = readFileSync(BOX_BOSS)
    const r = await compareStepBuffers({ data }, { data })
    expect(r.equivalent).toBe(true)
    expect(r.labelA).toBe('<bufferA>')
    expect(r.labelB).toBe('<bufferB>')
    expect(r.fileA).toBe(r.labelA)
    expect(r.fileB).toBe(r.labelB)
    expect(r.booleanDiff.aMinusB.volume).toBe(0)
    expect(r.booleanDiff.bMinusA.volume).toBe(0)
  })

  it('single-solid common fast path reports both directed residuals', async () => {
    const data = readFileSync(BOX_BOSS)
    const r = await compareStepBuffers({ data }, { data })
    expect(r.equivalent).toBe(true)
    expect(r.details.some((d) => d.includes('single common'))).toBe(true)
    expect(r.booleanDiff.diagnostics?.grade).toBe('OK')
  })

  it('显式 label 回显到 labelA/labelB 与报告标题', async () => {
    const data = readFileSync(BOX_BOSS)
    const r = await compareStepBuffers({ data, label: 'left' }, { data, label: 'right' })
    const report = formatCompareReport(r)
    expect(r.fileA).toBe('left')
    expect(report).toContain('=== STEP Comparison: left vs right ===')
    expect(report.endsWith('\n')).toBe(true)
  })

  it('onProgress 在阶段开始前上报，阶段标签不包含清理用的 booleanBA', async () => {
    const data = readFileSync(BOX_BOSS)
    const phases: string[] = []
    await compareStepBuffers({ data }, { data }, { onProgress: (p) => phases.push(p), booleanPerturbation: false })
    expect(phases.slice(0, 4)).toEqual(['importA', 'importB', 'metrics', 'booleanAB'])
    expect(phases).not.toContain('booleanBA')
  })

  it('与 compareStepFiles 在相同选项下逐字段一致（除 label）', async () => {
    const fromBuffers = await compareStepBuffers(
      { data: readFileSync(BOX_BOSS), label: BOX_BOSS },
      { data: readFileSync(CUBE5), label: CUBE5 },
      { strictTopology: false, linearTolerance: 1e-3, volumeRelativeTolerance: 1e-4 },
    )
    const fromFiles = await compareStepFiles(BOX_BOSS, CUBE5, {
      strictTopology: false,
      linearTolerance: 1e-3,
      volumeRelativeTolerance: 1e-4,
      booleanVolumeTolerance: 1e-3,
    })
    expect(withoutLabels(fromBuffers)).toEqual(withoutLabels(fromFiles))
  })

  it('非零 byteOffset 的 Uint8Array 视图与精确切片等价', async () => {
    const raw = readFileSync(BOX_BOSS)
    // 13 bytes of leading garbage: the view is NOT at offset 0 and its
    // `buffer` is larger than `byteLength` — exactly the Node Buffer pool shape.
    const pooled = Buffer.concat([Buffer.alloc(13, 0x20), raw, Buffer.alloc(7, 0x20)])
    const view = new Uint8Array(pooled.buffer, pooled.byteOffset + 13, raw.length)
    const r = await compareStepBuffers({ data: view, label: 'view' }, { data: raw, label: 'raw' })
    expect(r.equivalent).toBe(true)
  })

  it('布尔门生效：放开 bbox/体积/拓扑后，布尔差仍能否决等价（I-6）', async () => {
    // 同体积（1000 mm³）不同尺寸：体积/COM 门被容差放开，拓扑只比 solid 数，
    // 唯一还能否决等价的就是布尔差 —— I-6 之前 boolMatch 恒为 true，此例会误判等价。
    const a = { data: await boxBytes(10, 10, 10), label: 'a' }
    const b = { data: await boxBytes(12.5, 8, 10), label: 'b' }
    const loose = { linearTolerance: 100, strictTopology: false }
    const gated = await compareStepBuffers(a, b, loose)
    expect(gated.booleanDiff.match).toBe(false)
    expect(gated.equivalent).toBe(false)

    const opened = await compareStepBuffers(a, b, { ...loose, booleanVolumeTolerance: 1e5 })
    expect(opened.booleanDiff.match).toBe(true)
    expect(opened.equivalent).toBe(true)
  })

  it('canonical-pose 扭转通道：轴/枢轴/刚性组/逐成员枢轴可跑通', async () => {
    // 单实体六面体：canonical 扫描约 1800 次 cut，实体越简单越快。
    const data = await boxBytes(10, 10, 10)
    const r = await compareStepBuffers({ data }, { data }, {
      poseMode: 'canonical-pose',
      canonicalFreeAxis: { x: 0, y: 0, z: 1 },
      canonicalPivot: { x: 5, y: 5, z: 0 },
      canonicalRigidGroups: [[0]],
      canonicalMemberPivots: [null],
    })
    expect(r.equivalent).toBe(true)
    expect(r.canonicalPose).toBeDefined()
  }, 120000)

  it('canonical-pose 平移通道：canonicalFreeTranslation 可跑通', async () => {
    const data = await boxBytes(10, 10, 10)
    const r = await compareStepBuffers({ data }, { data }, {
      poseMode: 'canonical-pose',
      canonicalFreeTranslation: { x: 0, y: 1, z: 0 },
    })
    expect(r.equivalent).toBe(true)
    expect(r.canonicalPose?.twistAngleDeg).toBe(0)
  })

  it('compareStepFiles：容差与 canonical-pose 全套选项可跑通', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'step-compare-files-'))
    const file = join(dir, 'cube.step')
    writeFileSync(file, await boxBytes(10, 10, 10))
    const r = await compareStepFiles(file, file, {
      linearTolerance: 1e-4,
      volumeRelativeTolerance: 1e-4,
      booleanVolumeTolerance: 1e-3,
      strictTopology: true,
      poseMode: 'canonical-pose',
      canonicalFreeAxis: { x: 0, y: 0, z: 1 },
      canonicalPivot: { x: 5, y: 5, z: 0 },
      canonicalFreeTranslation: { x: 0, y: 1, z: 0 },
      canonicalRigidGroups: [[0]],
      canonicalMemberPivots: [null],
    })
    expect(r.equivalent).toBe(true)
    expect(r.labelA).toBe(file)
  }, 300000)

  describe('FA-1 boolean perturbation fallback', () => {
    const FIX = fileURLToPath(new URL('../../../fixtures/data/step-compare/', import.meta.url))
    const CLAMP_A = join(FIX, 'power-supply-clamp.reference.step')
    const CLAMP_B = join(FIX, 'power-supply-clamp.rebuilt.step')

    it('degenerate fixture: perturbed attempt evidence, sliver bound, audit channel removed', async () => {
      const r = await compareStepBuffers(
        { data: readFileSync(CLAMP_A), label: 'a' },
        { data: readFileSync(CLAMP_B), label: 'b' },
      )
      expect(r.booleanDiff.method).toBe('perturbed')
      expect(r.booleanDiff.status).toBeUndefined()
      expect(r.booleanDiff.degenerateReason).toBeUndefined()
      expect(r.booleanDiff.perturbation?.sliverBoundMm3).toBeGreaterThan(0)
      expect(r.booleanDiff.perturbation?.attempts.length).toBeGreaterThanOrEqual(6)
      expect(r.auditChannels ?? []).not.toContain('degenerate-tangent')
    }, 120000)

    it('booleanPerturbation:false keeps unavailable with degenerate-tangent', async () => {
      const r = await compareStepBuffers(
        { data: readFileSync(CLAMP_A) },
        { data: readFileSync(CLAMP_B) },
        { booleanPerturbation: false },
      )
      expect(r.booleanDiff.status).toBe('unavailable')
      expect(r.booleanDiff.degenerateReason).toBe('degenerate-tangent')
      expect(r.auditChannels).toContain('degenerate-tangent')
    }, 120000)

    it('maxEpsilonMm below kernel precision performs no attempt', async () => {
      const r = await compareStepBuffers(
        { data: readFileSync(CLAMP_A) },
        { data: readFileSync(CLAMP_B) },
        { booleanPerturbation: { maxEpsilonMm: 1e-9 } },
      )
      expect(r.booleanDiff.status).toBe('unavailable')
      expect(r.booleanDiff.degenerateReason).toBe('epsilon-below-kernel-precision')
      expect(r.booleanDiff.perturbation?.attempts).toEqual([])
    }, 120000)

    it('0.01 mm shifted pair is not equivalent (match:false)', async () => {
      const r = await compareStepBuffers(
        { data: readFileSync(join(FIX, 'fa1-shift-0.01-a.step')) },
        { data: readFileSync(join(FIX, 'fa1-shift-0.01-b.step')) },
      )
      expect(r.equivalent).toBe(false)
      expect(r.booleanDiff.match).toBe(false)
    }, 60000)

    it('non-degenerate fixtures keep output free of method/perturbation fields', async () => {
      const a = readFileSync(join(FIX, 'fa1-tangent-plate-order-a.step'))
      const b = readFileSync(join(FIX, 'fa1-tangent-plate-order-b.step'))
      const r = await compareStepBuffers({ data: a }, { data: b })
      expect(r.equivalent).toBe(true)
      expect(r.booleanDiff).not.toHaveProperty('method')
      expect(r.booleanDiff).not.toHaveProperty('perturbation')
      expect(r.booleanDiff).not.toHaveProperty('degenerateReason')
      const whole = readFileSync(join(FIX, 'fa1-split-whole.step'))
      const split = readFileSync(join(FIX, 'fa1-split-touching.step'))
      const r2 = await compareStepBuffers({ data: whole }, { data: split })
      expect(r2.booleanDiff).not.toHaveProperty('method')
      expect(r2.booleanDiff).not.toHaveProperty('perturbation')
    }, 120000)
  })
})
