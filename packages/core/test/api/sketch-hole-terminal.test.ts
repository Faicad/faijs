/**
 * sketch-hole-terminal — `hole: true` 与终端 `sk.extrude()`（A5，S4-1…S4-3，2026-12-05）。
 *
 * `hole: true` 是 `mode:'s'` 的可读写法，孔的身份仍由**轮廓包含关系**判定并校验
 * （`E_SKETCHC_SUBTRACT_NOT_CONTAINED`）——不引入面级布尔。
 * `sk.extrude(10)` 走 `cad.extrude` 的同一条 op，返回实体（不再是 builder）。
 *
 * Run: npx vitest run test/api/sketch-hole-terminal.test.ts --maxWorkers=1
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { asPartName } from '../../src/identity'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

async function run(script: string): Promise<ExecutionResult> {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
  return runtime.execute(script)
}

function brepOfPart(result: ExecutionResult, part: string) {
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `no brep product for ${part}`).toBeTruthy()
  return brep!
}

describe('S4 hole 别名与终端 extrude（A5）', () => {
  beforeAll(async () => {
    await registerOcctBrepEngine()
  }, 120_000)

  it('S4-1 circle(5, { hole: true }) 套在 rect(60,40) 内 → 面积 2400 − 25π', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'sk.circle(5, { hole: true })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(brepOfPart(result, 'f').kernel.getSurfaceArea(brepOfPart(result, 'f').solid))
      .toBeCloseTo(2400 - Math.PI * 25, 2)
  }, 120_000)

  it('hole: true 与 mode: "s" 展开后逐字相同（同一个归一）', async () => {
    const withHole = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'sk.circle(5, { hole: true })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    const withMode = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'sk.circle(5, { mode: "s" })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(withHole.failedAt, withHole.failedAt?.message).toBeUndefined()
    expect(withMode.failedAt, withMode.failedAt?.message).toBeUndefined()
    expect(brepOfPart(withHole, 'f').kernel.getSurfaceArea(brepOfPart(withHole, 'f').solid))
      .toBe(brepOfPart(withMode, 'f').kernel.getSurfaceArea(brepOfPart(withMode, 'f').solid))
  }, 120_000)

  it('hole: true 与 mode: "a" 冲突 → E_SKETCHC_ALIAS_CONFLICT（不静默取一）', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'sk.circle(5, { hole: true, mode: "a" })',
        // 对象形态在 build 进 op 时归一（脚本面允许先攒后算），故错误落在这一行。
        'let f = sk.build()',
      ].join('\n'),
    )
    const message = result.failedAt?.message ?? ''
    expect(message).toContain('E_SKETCHC_ALIAS_CONFLICT')
    expect(message).toContain('hole')
  }, 120_000)

  it('S4-2 sk.extrude(10) 直接出实体（体积 24000），之后再调图元 → E_SKETCH_BUILDER_BUILT', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'let part = sk.extrude(10)',
        'part.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(brepOfPart(result, 'part').kernel.getVolume(brepOfPart(result, 'part').solid))
      .toBeCloseTo(24000, 2)

    const late = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'let part = sk.extrude(10)',
        'sk.circle(3, { hole: true })',
      ].join('\n'),
    )
    expect(late.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_BUILT')
  }, 120_000)

  it('S4-3 as:"wire" 的 builder 调 extrude → E_SKETCH_BUILDER_WIRE_NO_TERMINAL', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY", { as: "wire" })',
        'sk.rect(60, 40)',
        'let part = sk.extrude(10)',
      ].join('\n'),
    )
    expect(result.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_WIRE_NO_TERMINAL')
  }, 120_000)

  it('extrude 接受对象形态：sk.extrude({ length: 10 }) 与位置参数等价', async () => {
    const positional = await run(
      ['let sk = cad.beginSketch("XY")', 'sk.rect(60, 40)', 'let p = sk.extrude(10)', 'p.keep()'].join('\n'),
    )
    const objectForm = await run(
      ['let sk = cad.beginSketch("XY")', 'sk.rect(60, 40)', 'let p = sk.extrude({ length: 10 })', 'p.keep()'].join('\n'),
    )
    expect(positional.failedAt, positional.failedAt?.message).toBeUndefined()
    expect(objectForm.failedAt, objectForm.failedAt?.message).toBeUndefined()
    expect(brepOfPart(objectForm, 'p').kernel.getVolume(brepOfPart(objectForm, 'p').solid))
      .toBeCloseTo(brepOfPart(positional, 'p').kernel.getVolume(brepOfPart(positional, 'p').solid), 6)
  }, 120_000)

  it('带孔草图一次 extrude：体积 = (2400 − 25π)·10', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'sk.circle(5, { hole: true })',
        'let p = sk.extrude(10)',
        'p.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(brepOfPart(result, 'p').kernel.getVolume(brepOfPart(result, 'p').solid))
      .toBeCloseTo((2400 - Math.PI * 25) * 10, 1)
  }, 120_000)
})
