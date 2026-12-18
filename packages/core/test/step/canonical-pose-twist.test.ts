/**
 * @vitest-environment node
 *
 * canonical-pose 扭转通道验收（E2）：同一零件绕 Z 扭转 30°后——
 *   - bitwise（默认）→ 不等价；
 *   - canonical-pose + 自由轴 Z → 等价，且报告 twistAngleDeg ≈ 30°。
 *
 * 同时验证 CLI 参数名与内核字段一致（poseMode / canonicalFreeAxis / canonicalPivot）。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { compareStepBuffers } from '../../src/step/step-compare'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

async function stepBytes(script: string, varName: string): Promise<Uint8Array> {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(script)
  expect(res.failedAt).toBeUndefined()
  const solid = brepOf(res.outputs.get(asPartName(varName)) as never)
  const kernel = getBackends().kernel.brep as { exportStep: (h: unknown) => string }
  return new TextEncoder().encode(kernel.exportStep(solid))
}

/**
 * 原点处 box 平移到 (20,0,0)，可选再绕 Z 轴（过原点）扭转。
 *
 * 注意：每步用**新变量名**（part0→part1→part2）。同名 `let` 重复声明是真实的脚本
 * 语法错误（仍抛 E_SYNTAX），只是此前会被预扫描路径误报成 "'import' and 'export'
 * may only appear at the top level"；该误导已 2026-12-13 修复为真实文案 + 原文行号
 * （见 docs/analysis/2026-12-13-metadata-extractor-prescan-misleading-error.md）。
 */
function clampAtBytes(angleDeg: number): Promise<Uint8Array> {
  const lines = [
    "import * as cad from '@faicad/faijs'",
    'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    'let part1 = cad.translate(part0, [20, 0, 0])',
  ]
  let outName = 'part1'
  if (angleDeg !== 0) {
    lines.push(`let part2 = cad.rotate_euler(part1, { angles: [0, 0, DEGREE(${angleDeg})], pivot: [0, 0, 0] })`)
    outName = 'part2'
  }
  return stepBytes(lines.join('\n'), outName)
}

describe('canonical-pose：绕 Z 扭转副本', () => {
  it('bitwise 认作不同；canonical-pose 对齐后等价且扭转角 ≈ 30°', async () => {
    const a = await clampAtBytes(0)
    const b = await clampAtBytes(30)

    const bitwise = await compareStepBuffers({ data: a }, { data: b })
    expect(bitwise.equivalent).toBe(false)
    expect(bitwise.canonicalPose).toBeUndefined()

    // 扭转轴过原点，而 box 中心在 (20,0,0)：pivot 必须显式给在世界系扭转轴上，
    // 否则缺省 pivot=B 的 COM，扫描只绕自身质心转、质心偏移永远补不回来。
    const aligned = await compareStepBuffers({ data: a }, { data: b }, {
      poseMode: 'canonical-pose',
      canonicalFreeAxis: { x: 0, y: 0, z: 1 },
      canonicalPivot: { x: 0, y: 0, z: 0 },
    })
    expect(aligned.equivalent).toBe(true)
    expect(aligned.canonicalPose).toBeDefined()
    // 报告的是有符号扫描角（此处 -30° 记为 330°）：按圆周距离比较。
    const twist = aligned.canonicalPose!.twistAngleDeg
    const circular = Math.min(Math.abs(twist), 360 - Math.abs(twist))
    expect(circular).toBeCloseTo(30, 3)
  }, 300000)

  it('canonical-pose 平移副本：自由平移轴同样放行', async () => {
    const a = await clampAtBytes(0)
    // 用内核把整件沿 Y 平移 5mm 生成副本（faijs 脚本里再平移一次即可）
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let part1 = cad.translate(part0, [20, 5, 0])',
    ].join('\n')
    const b = await stepBytes(script, 'part1')
    const r = await compareStepBuffers({ data: a }, { data: b }, {
      poseMode: 'canonical-pose',
      canonicalFreeTranslation: { x: 0, y: 1, z: 0 },
    })
    expect(r.equivalent).toBe(true)
  }, 300000)
})
