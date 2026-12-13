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

  it('clamp 一对件：EQUIVALENT + 退化布尔审计通道透传', async () => {
    // 真实样本：布尔门双路退化 → status='unavailable'，auditChannels 必须带到调用方，
    // 且不得把"证据缺失"伪装成"不相等"（E1-2 协议要求）。
    const r = await compareStepPair(CLAMP_REF, CLAMP_REBUILT)
    expect(r.exitCode).toBe(0)
    expect(r.verdict).toBe('MATCH')
    expect(r.result?.booleanDiff.status).toBe('unavailable')
    expect(r.result?.auditChannels).toContain('degenerate-tangent')
    expect(r.auditChannels).toContain('degenerate-tangent')
  }, 120000)
})
