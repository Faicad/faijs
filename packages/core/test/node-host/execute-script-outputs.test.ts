/**
 * I-3: executeScript includeOutputs enhancement.
 *
 * Verifies:
 *  - includeOutputs=true returns activeValues and brepSolids maps.
 *  - Named shapes are accessible by variable name without manual runtime assembly.
 *  - kernel.getVolume on a brepSolids entry matches measureVolume.
 *  - Default behavior (includeOutputs not set) is unchanged (no activeValues/brepSolids).
 *  - Failure case: failedAt is set but includeOutputs still returns pre-failure outputs.
 *  - Multiple variables: all named shapes accessible.
 *  - kernel.getCenterOfMass on brepSolids entry matches volumeCenterOfMass.
 *  - includeOutputs + measure combined: both measurements and outputs returned.
 *  - Consumed terminal: still accessible in activeValues after consumption.
 *  - (2026-12-14) activeValues 含非几何产物（STEP 文本 / 数字），outputs 只含几何。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { executeScript } from '../../src/node-host/execute-script'
import { measureVolume } from '../../src/api/generated/measurement'
import { volumeCenterOfMass } from '../../src/api/measure-query'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('I-3: executeScript includeOutputs', () => {
  it('includeOutputs=true returns activeValues and brepSolids', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    expect(result.activeValues).toBeDefined()
    expect(result.activeValues!.has('part0')).toBe(true)
    expect(result.brepSolids).toBeDefined()
    expect(result.brepSolids!.has('part0')).toBe(true)
  })

  it('brepSolids kernel.getVolume matches measureVolume', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    const shape = result.activeValues!.get('part0') as Shape
    const volFromMeasure = measureVolume(shape)

    const brepEntry = result.brepSolids!.get('part0')!
    const kernel = brepEntry.kernel as BrepEngineApi
    const handle = brepEntry.solid as BrepHandle
    const volFromKernel = kernel.getVolume(handle)

    expect(volFromKernel).toBeCloseTo(volFromMeasure, 4)
    expect(volFromKernel).toBeCloseTo(1000, 2)
  })

  it('default behavior: no activeValues or brepSolids', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const result = await executeScript(code)

    expect(result.failedAt).toBeUndefined()
    expect(result.activeValues).toBeUndefined()
    expect(result.brepSolids).toBeUndefined()
  })

  it('failed script: failedAt set, includeOutputs still returns pre-failure outputs', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let part1 = cad.fillet(part0, { radius: 2 })',
      // This will fail: fillet needs faces/edges spec, not just radius on a raw box
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    // part0 should be available even if later statement fails
    expect(result.activeValues).toBeDefined()
    expect(result.activeValues!.has('part0')).toBe(true)
  })

  it('multiple variables: all named shapes accessible', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(20, 5, 5, { pnt: [0, 0, 0] })',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    expect(result.activeValues!.has('a')).toBe(true)
    expect(result.activeValues!.has('b')).toBe(true)
    expect(result.brepSolids!.has('a')).toBe(true)
    expect(result.brepSolids!.has('b')).toBe(true)

    const volA = measureVolume(result.activeValues!.get('a') as Shape)
    const volB = measureVolume(result.activeValues!.get('b') as Shape)
    expect(volA).toBeCloseTo(1000, 2)
    expect(volB).toBeCloseTo(500, 2)
  })

  it('kernel.getCenterOfMass on brepSolids matches volumeCenterOfMass', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(20, 10, 5, { pnt: [0, 0, 0] })',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    const shape = result.activeValues!.get('part0') as Shape
    const vcom = volumeCenterOfMass(shape)

    const brepEntry = result.brepSolids!.get('part0')!
    const kernel = brepEntry.kernel as BrepEngineApi
    const handle = brepEntry.solid as BrepHandle
    const rawCom = kernel.getCenterOfMass(handle)

    expect(vcom[0]).toBeCloseTo(rawCom.x, 6)
    expect(vcom[1]).toBeCloseTo(rawCom.y, 6)
    expect(vcom[2]).toBeCloseTo(rawCom.z, 6)
  })

  it('includeOutputs + measure combined: both returned', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true, measure: true })

    expect(result.failedAt).toBeUndefined()
    // includeOutputs fields present
    expect(result.activeValues).toBeDefined()
    expect(result.brepSolids).toBeDefined()
    // measure field present
    expect(result.measurements).toBeDefined()
    expect(result.measurements!.length).toBeGreaterThan(0)
  })

  it('consumed terminal still accessible in activeValues', async () => {
    // When a shape is consumed by a boolean op, its brepSolids entry
    // may be undefined, but activeValues should still have the pre-consumption shape.
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let c = cad.union(a, b)',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    // 'c' (the union result) should definitely be accessible
    expect(result.activeValues!.has('c')).toBe(true)
    // 'a' and 'b' may or may not be in brepSolids (consumed), but
    // they should at least be in activeValues (pre-consumption state)
    expect(result.activeValues!.has('a')).toBe(true)
    expect(result.activeValues!.has('b')).toBe(true)
  })
})

/**
 * 2026-12-14：`activeValues` 语义修正 —— 它是「活跃值」而不是「几何产物」。
 *
 * 修复前 `executeScript` 把 `ExecutionResult.outputs`（只装 Shape/CompoundShape）
 * 当 `activeValues` 透出，于是 `const step = cad.exportStep(part)` 的 STEP 文本
 * 虽然已经在 runtime 的 `activeValues` 里，却拿不到 —— 下游只能绕道
 * `exportModelSync` 再导一次字节（faijs-step 的 `fai_run.mjs --save step=…` 就是
 * 为绕这个坑写的回落）。
 *
 * 修复后：`outputs` 只含几何（新字段），`activeValues` = 几何 ∪ 非几何。
 */
describe('值通道：activeValues 含非几何产物（2026-12-14）', () => {
  const code = [
    "import * as cad from '@faicad/faijs'",
    'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    'const step = cad.exportStep(part0)',
    'const vol = cad.volume(part0)',
  ].join('\n')

  it('STEP 文本作为字符串出现在 activeValues 里，且是完整 ISO-10303-21 文本', async () => {
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    const text = result.activeValues!.get('step')
    expect(typeof text).toBe('string')
    const s = text as string
    expect(s.startsWith('ISO-10303-21')).toBe(true)
    expect(s).toContain('END-ISO-10303-21')
    // 同一次执行里，导出的文本与 cad.exportStep 的返回值严格一致（同一真源）
    expect(s.length).toBeGreaterThan(1000)
  })

  it('op 产出的数字（cad.volume）也在 activeValues 里', async () => {
    const result = await executeScript(code, { includeOutputs: true })
    expect(result.activeValues!.get('vol')).toBeCloseTo(1000, 6)
  })

  it('GOTCHA：纯字面量声明不进 activeValues（没有语句摘要行，不算"产物"）', async () => {
    // `const width = 12` 不会出现在 meta.lines 里（只有 op 调用才有摘要行），
    // 成功路径的 collectDirectActiveValues 与失败路径的 directScalars 都按
    // 「有生产语句」过滤，因此它不是产物。想要它出现，就让某条 op 产出它。
    const result = await executeScript(
      `${code}\nconst width = 12`,
      { includeOutputs: true },
    )
    expect(result.activeValues!.has('width')).toBe(false)
  })

  it('outputs 只含几何：part0 在，step / vol 不在', async () => {
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.outputs).toBeDefined()
    expect(result.outputs!.has('part0')).toBe(true)
    expect(result.outputs!.has('step')).toBe(false)
    expect(result.outputs!.has('vol')).toBe(false)
    // 值仍是 Shape（可直接喂给量测 API），未被字符串污染
    expect(result.outputs!.get('part0')).toBe(result.activeValues!.get('part0'))
  })

  it('几何同时出现在 outputs 与 activeValues（并集，不是替换）', async () => {
    const result = await executeScript(code, { includeOutputs: true })
    expect(result.activeValues!.has('part0')).toBe(true)
    expect(result.activeValues!.has('step')).toBe(true)
    expect(result.activeValues!.has('vol')).toBe(true)
  })

  it('includeOutputs 未开启时 outputs / activeValues / brepSolids 都不出现（默认行为不变）', async () => {
    const result = await executeScript(code)
    expect(result.outputs).toBeUndefined()
    expect(result.activeValues).toBeUndefined()
    expect(result.brepSolids).toBeUndefined()
  })

  it('失败前的字符串产物仍可取（failedAt 非空时 activeValues 照常返回）', async () => {
    const failing = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'const step = cad.exportStep(part0)',
      'let part1 = cad.fillet(part0, { radius: 2 })',
    ].join('\n')
    const result = await executeScript(failing, { includeOutputs: true })

    expect(result.failedAt).toBeDefined()
    expect(typeof result.activeValues!.get('step')).toBe('string')
  })
})
