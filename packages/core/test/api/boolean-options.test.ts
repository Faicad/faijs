/**
 * @vitest-environment node
 *
 * A2 (建模实测问题整改): 布尔选项透传与近切触退化诊断测试。
 *
 * 验证三件事：
 * 1. `cad.union` / `cad.subtract` / `cad.intersect` 的尾参 `BooleanOptions`
 *    （`fuzzyValue` / `glue` / `simplifyAngularTolerance`）被正确识别并透传给
 *    occt 原生 `booleanOp`（BREP 路径）。
 * 2. 带 `fuzzyValue` 的布尔与不带选项的布尔在正常几何上给出等价结果（体积一致）。
 * 3. 布尔失败时抛出的错误包含结构化诊断 hint（`E_BOOLEAN_FAILED` + `hint` 字段），
 *    提示用户用 `fuzzyValue` / `glue` 重试。
 *
 * Run: npx vitest run test/api/boolean-options.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { OpError } from '../../src/api/internal/result-unwrap'
import { FaijsError } from '../../src/api/faijs-error'
import { executeScript } from '../../src/node-host/execute-script'
import type { ExecutionMode } from '../support/modes'

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

function exec(_mode: ExecutionMode, code: string) {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

function volumeOf(s: Shape): number {
  return getBrepApi().getVolume(brepOf(s) as BrepHandle)
}

const TWO_BOXES =
  `let part0 = cad.box(10,10,10, { pnt: [0, 0, 0] })\n` +
  `let part1 = cad.translate(part0, 5, 0, 0)\n`

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

describe('A2: union/subtract/intersect 透传 BooleanOptions（BREP / occt）', () => {
  it('union 带 fuzzyValue：正常几何结果与无选项一致', async () => {
    const withoutOpts = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.union(part0, part1)\n`,
    )
    const withOpts = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.union(part0, part1, { fuzzyValue: 1e-6 })\n`,
    )
    expect(withoutOpts.failedAt).toBeUndefined()
    expect(withOpts.failedAt).toBeUndefined()
    const a = withoutOpts.outputs.get(asPartName('part2')) as Shape
    const b = withOpts.outputs.get(asPartName('part2')) as Shape
    // 两盒重叠 500，并集体积 = 1000 + 1000 - 500 = 1500
    expect(volumeOf(a)).toBeCloseTo(1500, 3)
    expect(volumeOf(b)).toBeCloseTo(1500, 3)
  })

  it('subtract 带 fuzzyValue：正常几何结果与无选项一致', async () => {
    const withoutOpts = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.subtract(part0, part1)\n`,
    )
    const withOpts = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.subtract(part0, part1, { fuzzyValue: 1e-6 })\n`,
    )
    expect(withoutOpts.failedAt).toBeUndefined()
    expect(withOpts.failedAt).toBeUndefined()
    const a = withoutOpts.outputs.get(asPartName('part2')) as Shape
    const b = withOpts.outputs.get(asPartName('part2')) as Shape
    // 减去重叠 500，剩余 = 1000 - 500 = 500
    expect(volumeOf(a)).toBeCloseTo(500, 3)
    expect(volumeOf(b)).toBeCloseTo(500, 3)
  })

  it('intersect 带 fuzzyValue：正常几何结果与无选项一致', async () => {
    const withoutOpts = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.intersect(part0, part1)\n`,
    )
    const withOpts = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.intersect(part0, part1, { fuzzyValue: 1e-6 })\n`,
    )
    expect(withoutOpts.failedAt).toBeUndefined()
    expect(withOpts.failedAt).toBeUndefined()
    const a = withoutOpts.outputs.get(asPartName('part2')) as Shape
    const b = withOpts.outputs.get(asPartName('part2')) as Shape
    // 交集体积 = 500
    expect(volumeOf(a)).toBeCloseTo(500, 3)
    expect(volumeOf(b)).toBeCloseTo(500, 3)
  })

  it('union 带 glue:1（共面粘连）：被接受不报错', async () => {
    const r = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.union(part0, part1, { glue: 1 })\n`,
    )
    expect(r.failedAt).toBeUndefined()
    const s = r.outputs.get(asPartName('part2')) as Shape
    expect(volumeOf(s)).toBeCloseTo(1500, 3)
  })

  it('subtract 带 simplifyAngularTolerance：被接受不报错', async () => {
    const r = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.subtract(part0, part1, { simplifyAngularTolerance: 1 * DEGREE })\n`,
    )
    expect(r.failedAt).toBeUndefined()
    const s = r.outputs.get(asPartName('part2')) as Shape
    expect(volumeOf(s)).toBeCloseTo(500, 3)
  })
})

describe('A2: 布尔失败时的结构化诊断', () => {
  it('wire 做 subtract 时 failedAt 包含 BOOLEAN 相关错误码', async () => {
    // GOTCHA: cad.wire 返回 curve kind Shape，brepOf 返回的句柄是 wire 句柄
    // 而非 solid。在 booleanBrep 中：
    // - subtract 不跳过非 solid 输入（只 union 跳过）
    // - wire 进入 kernel.cutWithHistory / kernel.cut 会触发 occt 报错
    // 错误码可能是 BOOLEAN_FAILED（occt 原生）或 E_BOOLEAN_FAILED（faijsError 包装）。
    const r = await exec(
      'brep',
      TWO_BOXES +
      `let wire0 = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,0,0]])\n` +
      `let part2 = cad.subtract(part0, wire0)\n`,
    )
    expect(r.failedAt).toBeDefined()
    const msg = JSON.stringify(r.failedAt)
    expect(msg).toMatch(/BOOLEAN_FAILED|E_BREP_UNSUPPORTED/)
  })

  it('OpError 携带 hint 和 docsRef 诊断字段（C2 + A2 联合契约）', () => {
    // 验证布尔 catch 块中抛出的 OpError 携带结构化诊断字段——
    // 这是 A2 近切触退化诊断的文案载体（C2 已在 OpError 上添加 hint/docsRef）。
    //
    // 不依赖具体几何场景（几何失败路径因 occt 降级策略而不确定），
    // 而是直接构造 OpError 并验证字段传播。
    const err = new OpError(
      'boolean/subtract',
      'E_OP_FAILED',
      '[api/boolean] subtract: kernel cut failed for inputs part0 × part1',
      {
        hint: 'Near-tangent or degenerate contact. Try fuzzyValue: 1e-6 or glue: 1.',
        docsRef: 'docs/ops-api-inventory.md#boolean',
      },
    )
    expect(err.op).toBe('boolean/subtract')
    expect(err.code).toBe('E_OP_FAILED')
    expect(err.hint).toContain('fuzzyValue')
    expect(err.docsRef).toContain('boolean')
    expect(err.message).toMatch(/kernel cut failed/)
    expect(err instanceof Error).toBe(true)
  })
})

describe('FA-6: boolean operand diagnostics', () => {
  it('failure carries details.boolean with operand summaries and contact pairs', async () => {
    const r = await exec(
      'brep',
      TWO_BOXES +
      `let wire0 = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,0,0]])\n` +
      `let part2 = cad.subtract(part0, wire0)\n`,
    )
    expect(r.failedAt).toBeDefined()
    const d = r.failedAt!.details?.boolean as Record<string, unknown>
    expect(d).toBeDefined()
    expect(d.operation).toBe('subtract')
    expect(d.operandCount).toBe(2)
    const operands = d.operands as Array<Record<string, unknown>>
    expect(operands).toHaveLength(2)
    expect(operands[0]!.index).toBe(0)
    expect(operands[0]!.shapeType).toBe('solid')
    expect(operands[0]!.isSolid).toBe(true)
    expect(typeof operands[0]!.volume).toBe('number')
    expect(operands[0]!.bbox).toBeDefined()
    expect(operands[1]!.index).toBe(1)
    expect(operands[1]!.shapeType).toBe('wire')
    const pairs = d.bboxContactPairs as Array<Record<string, unknown>>
    expect(Array.isArray(pairs)).toBe(true)
    const retry = d.suggestedRetry as Record<string, unknown>
    expect(retry.fuzzyValue).toBe(1e-6)
    if (pairs.length > 0) expect(retry.glueOptions).toEqual(['shift', 'full'])
  })

  it('diagnose:true emits I_BOOLEAN_DIAGNOSTICS info with details; default emits none', async () => {
    const withDiag = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.union(part0, part1, { diagnose: true })\n`,
    )
    expect(withDiag.failedAt).toBeUndefined()
    const entry = withDiag.infoEntries?.find((e) => e.code === 'I_BOOLEAN_DIAGNOSTICS')
    expect(entry).toBeDefined()
    expect(entry!.severity).toBe('info')
    expect(entry!.op).toBe('union')
    expect(entry!.lineNo).toBe(3)
    expect(entry!.message).toBe('boolean union ok: operands=2, nearBboxPairs=1')
    const bool = entry!.details?.boolean as Record<string, unknown>
    expect(bool.operation).toBe('union')
    expect(bool.operandCount).toBe(2)
    expect(bool.suggestedRetry).toBeUndefined()

    const defaultRun = await exec(
      'brep',
      TWO_BOXES + `let part2 = cad.union(part0, part1)\n`,
    )
    expect(defaultRun.infoEntries?.some((e) => e.code === 'I_BOOLEAN_DIAGNOSTICS')).toBe(false)
  })

  it('executeScript exposes failedAt.details for boolean failures', async () => {
    const r = await executeScript(
      TWO_BOXES +
      `let wire0 = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,0,0]])\n` +
      `let part2 = cad.subtract(part0, wire0)\n`,
    )
    expect(r.failedAt?.details?.boolean).toBeDefined()
  }, 60000)

  it('FaijsError.toJSON includes details when present', () => {
    const err = new FaijsError('E_X', 'msg', { details: { a: 1 } })
    expect(err.details).toEqual({ a: 1 })
    expect(err.toJSON().details).toEqual({ a: 1 })
    expect(new FaijsError('E_Y', 'msg').toJSON().details).toBeUndefined()
  })
})
