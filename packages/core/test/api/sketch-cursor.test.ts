/**
 * sketch-cursor — 游标画笔（A2，S3-1…S3-3，2026-12-05）。
 *
 * `moveTo` / `lineTo` / `arcTo` / `close` 只是 builder 的内部状态：游标记住「笔在哪」，
 * `lineTo` 生成 `{kind:'line', from: cursor, to}`。关节约束不在这里加——`expandShapes`
 * 的隐式重合（A3）按「端点坐标相等」补同一条，重复添加只会让求解器报冗余。
 *
 * 判据是**与罐头形状等价**：游标画的 60×40 矩形必须与 `rect(60,40)` 面积、面数相等。
 *
 * GOTCHA: builder 攒的是脚本面数据，`arc` 的 `a0`/`a1` 在脚本面是**度**；`arcTo` 若直接
 * 塞 `atan2` 的弧度，op 入口会再按度→弧度换算一次，弧只剩 1/57，轮廓接不上
 * （`E_SKETCHC_NO_CONTOUR`）。下面那条四分之一圆盘的面积断言就是这条的回归闸门。
 *
 * Run: npx vitest run test/api/sketch-cursor.test.ts --maxWorkers=1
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

function areaOf(result: ExecutionResult, part: string): number {
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `no brep product for ${part}`).toBeTruthy()
  return brep!.kernel.getSurfaceArea(brep!.solid)
}

function faceCountOf(result: ExecutionResult, part: string): number {
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `no brep product for ${part}`).toBeTruthy()
  const faces = brep!.kernel.getSubShapes(brep!.solid, 'face' as never)
  return (faces as unknown[]).length
}

describe('S3 游标画笔（A2）', () => {
  beforeAll(async () => {
    await registerOcctBrepEngine()
  }, 120_000)

  it('S3-1 moveTo + 四次 lineTo + close：面积 2400，callees 含 moveTo/lineTo/close', async () => {
    const script = [
      'let sk = cad.beginSketch("XY")',
      'sk.moveTo(-30, -20)',
      'sk.lineTo(30, -20)',
      'sk.lineTo(30, 20)',
      'sk.lineTo(-30, 20)',
      'sk.lineTo(-30, -20)',
      'sk.close()',
      'let f = sk.build()',
      'f.keep()',
    ].join('\n')
    const result = await run(script)
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBeCloseTo(2400, 2)

    const checked = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() }).check(script)
    const callees = checked.script?.callees ?? []
    expect(callees).toContain('moveTo')
    expect(callees).toContain('lineTo')
    expect(callees).toContain('close')
  }, 120_000)

  it('S3-2 lineTo 前没有 moveTo → E_SKETCH_BUILDER_NO_CURSOR', async () => {
    const result = await run(
      ['let sk = cad.beginSketch("XY")', 'sk.lineTo(10, 0)'].join('\n'),
    )
    const message = result.failedAt?.message ?? ''
    expect(message).toContain('E_SKETCH_BUILDER_NO_CURSOR')
    expect(message).toContain('moveTo')
  }, 120_000)

  it('S3-3 游标矩形与 rect(60,40) 面积、面数逐字相等', async () => {
    const cursor = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.moveTo(-30, -20)',
        'sk.lineTo([30, -20])',
        'sk.lineTo(30, 20)',
        'sk.lineTo(-30, 20)',
        'sk.close()',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(cursor.failedAt, cursor.failedAt?.message).toBeUndefined()
    const canned = await run(
      ['let sk = cad.beginSketch("XY")', 'sk.rect(60, 40)', 'let f = sk.build()', 'f.keep()'].join('\n'),
    )
    expect(canned.failedAt, canned.failedAt?.message).toBeUndefined()
    expect(areaOf(cursor, 'f')).toBe(areaOf(canned, 'f'))
    expect(faceCountOf(cursor, 'f')).toBe(faceCountOf(canned, 'f'))
    expect(faceCountOf(cursor, 'f')).toBe(1)
  }, 120_000)

  it('arcTo(r, x, y)：四分之一圆弧落在半径上，圆心由 ccw 选侧', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.moveTo(5, 0)',
        'sk.arcTo(5, 0, 5)',
        'sk.lineTo(0, 0)',
        'sk.close()',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    // 四分之一圆盘（两条半径 + 一段 90° 弧）：面积 = ¼π·25 = 19.6350
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBeCloseTo((Math.PI * 25) / 4, 2)
  }, 120_000)

  it('arcTo 的半径小于半弦 → BAD_ARGS（不猜几何）', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.moveTo(0, 0)',
        'sk.arcTo(1, 10, 0)',
      ].join('\n'),
    )
    const message = result.failedAt?.message ?? ''
    expect(message).toContain('E_SKETCH_BUILDER_BAD_ARGS')
    expect(message).toContain('radius')
  }, 120_000)

  it('close() 之后游标清空：再 lineTo 要重新 moveTo', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.moveTo(0, 0)',
        'sk.lineTo(10, 0)',
        'sk.close()',
        'sk.lineTo(10, 10)',
      ].join('\n'),
    )
    expect(result.failedAt?.message ?? '').toContain('E_SKETCH_BUILDER_NO_CURSOR')
  }, 120_000)
})
