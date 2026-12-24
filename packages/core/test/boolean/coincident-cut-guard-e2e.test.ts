/**
 * boolean/coincident-cut-guard-e2e — 贴面 cut 的默认语义（正则化布尔）与已废弃
 * `clearance` 兼容分支（方案 2026-12-24）。
 *
 * 默认（不传 clearance）：
 *  - 零体积贴面（tool 与 base 仅边界接触）⇒ 正则化 no-op：结果体积与 base 相同，
 *    不产生 `coincident-cut guard` 提示，不做任何外扩。
 *  - 侵入 + 贴齐（tool 侵入 base 且顶面贴 base 顶面）⇒ 正常切除交叠体积。
 *
 * 已废弃兼容分支（显式 clearance > 0）：
 *  - 仍按旧 bbox 薄壳实现外扩，并输出 deprecated 提示（W_COINCIDENT_CUT_GUARD）。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import { executeScript } from '../../src/node-host/execute-script'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

async function run(body: string) {
  const res = await executeScript(body, { includeOutputs: true })
  const vals = new Map<string, unknown>()
  for (const [k, v] of res.activeValues ?? []) vals.set(k, v)
  return {
    vals,
    failedAt: res.failedAt,
    diagnostics: (res.diagnostics ?? []).map((d) => (typeof d === 'string' ? d : JSON.stringify(d))),
  }
}

function guardHits(diagnostics: string[]): string[] {
  return diagnostics.filter((d) => d.includes('coincident-cut guard'))
}

const BASE = 'const base = cad.box(100, 100, 10, { pnt: [-50, -50, -5] });\nconst v_base = cad.volume(base);\n'

describe('默认：零体积贴面 cut 是正则化 no-op', () => {
  it('cad.subtract：tool 底面贴 base 顶面（z=5）⇒ 体积不变，无 guard 提示', async () => {
    const r = await run(
      BASE +
      'const tool = cad.box(20, 20, 5, { pnt: [-10, -10, 5] });\n' +
      'const out = cad.subtract(base, tool);\n' +
      'const v_out = cad.volume(out);\n',
    )
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    expect(Number(r.vals.get('v_out'))).toBeCloseTo(Number(r.vals.get('v_base')), 6)
    expect(guardHits(r.diagnostics)).toHaveLength(0)
  }, 120000)

  it("cad.boolean('cut')：同样 no-op，无 guard 提示", async () => {
    const r = await run(
      BASE +
      'const tool = cad.box(20, 20, 5, { pnt: [-10, -10, 5] });\n' +
      "const out = cad.boolean([base], [tool], 'cut');\n" +
      'const v_out = cad.volume(out);\n',
    )
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    expect(Number(r.vals.get('v_out'))).toBeCloseTo(Number(r.vals.get('v_base')), 6)
    expect(guardHits(r.diagnostics)).toHaveLength(0)
  }, 120000)

  it('斜置 tool 底面贴 base 顶面 ⇒ no-op，不切出方形薄坑', async () => {
    const r = await run(
      BASE +
      'const tool0 = cad.box(20, 20, 5, { pnt: [-10, -10, 5] });\n' +
      'const tool = cad.rotate(tool0, DEGREE(45), { axis: [0, 0, 1] });\n' +
      "const out = cad.boolean([base], [tool], 'cut');\n" +
      'const v_out = cad.volume(out);\n',
    )
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    expect(Number(r.vals.get('v_out'))).toBeCloseTo(Number(r.vals.get('v_base')), 6)
    expect(guardHits(r.diagnostics)).toHaveLength(0)
  }, 120000)

  it('侵入 + 贴齐（tool 顶面贴 base 顶面）⇒ 正常切除交叠体积', async () => {
    const r = await run(
      BASE +
      'const tool = cad.box(20, 20, 2, { pnt: [-10, -10, 4] });\n' +
      "const out = cad.boolean([base], [tool], 'cut');\n" +
      'const v_out = cad.volume(out);\n',
    )
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    // tool z∈[4,6] ⇒ 与 base（z∈[-5,5]）交叠 z∈[4,5]：切除 20×20×1。
    expect(Number(r.vals.get('v_base')) - Number(r.vals.get('v_out'))).toBeCloseTo(20 * 20 * 1, 6)
    expect(guardHits(r.diagnostics)).toHaveLength(0)
  }, 120000)
})

describe('已废弃兼容分支：显式 clearance > 0', () => {
  it('显式 clearance: 0.05 仍按旧 bbox 薄壳外扩并提示 deprecated', async () => {
    const r = await run(
      BASE +
      'const tool = cad.box(20, 20, 5, { pnt: [-10, -10, 5] });\n' +
      "const out = cad.boolean([base], [tool], 'cut', { clearance: 0.05 });\n" +
      'const v_out = cad.volume(out);\n',
    )
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const removed = Number(r.vals.get('v_base')) - Number(r.vals.get('v_out'))
    expect(removed).toBeCloseTo(20 * 20 * 0.05, 6)
    const hits = guardHits(r.diagnostics)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toContain('deprecated')
  }, 120000)
})