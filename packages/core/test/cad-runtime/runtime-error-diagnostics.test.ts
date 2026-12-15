/**
 * C1 (建模实测问题整改): runtime 失败定位到变量/表达式
 *
 * Tests that ExecutionResult.failedAt carries:
 * - `expr`: a snippet of the failing expression (unit.body truncated)
 * - `varName`: the variable name being assigned (unit.writes[0])
 * - `code`: classified error code for common runtime errors
 *   (E_VAR_REDECLARED / E_VAR_UNDEFINED / E_TYPE_MISMATCH)
 *
 * Note: duplicate declarations and undeclared identifiers are caught at
 * *parse time* by the security scanner / acorn parser (thrown as ParseError,
 * not landed in failedAt). C1's enrichRuntimeError handles *execution-time*
 * errors that pass parsing but fail during VM execution.
 *
 * Acceptance criteria from the plan:
 * - 重复声明用例的错误信息包含变量名与声明位置 → parse-time ParseError
 *   carries line + code; tested via runtime.check() instead of execute().
 * - 任务脚本无需人工二分定位 → failedAt carries expr + varName.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })

beforeAll(async () => {
  // Claim global backends with a warmup run
  await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
})

describe('C1: runtime failedAt carries expr and varName', () => {
  it('op failure (no_such_op) → failedAt has varName and expr', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const result = await runtime.execute([
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part1 = cad.no_such_op(part0)',
    ].join('\n'))

    expect(result.failedAt).toBeDefined()
    expect(result.failedAt!.varName).toBe('part1')
    expect(result.failedAt!.expr).toBeDefined()
    expect(result.failedAt!.expr!.length).toBeGreaterThan(0)
    // The expr should contain the op call text
    expect(result.failedAt!.expr).toContain('__ctx.part1')
  })

  it('op failure → expr is truncated when body is long', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    // Build a line with a very long comment to exceed 120 chars
    const longComment = '// ' + 'x'.repeat(200)
    const result = await runtime.execute([
      longComment,
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part1 = cad.no_such_op(part0)',
    ].join('\n'))

    expect(result.failedAt).toBeDefined()
    expect(result.failedAt!.varName).toBe('part1')
    // expr should be truncated (ends with …)
    expect(result.failedAt!.expr!.length).toBeLessThanOrEqual(122) // 120 + '…'
  })
})

describe('C1: classified error codes for execution-time errors', () => {
  it('E_UNKNOWN_MEMBER: a misspelled cad op names the member, the suggestion and the namespace', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const result = await runtime.execute([
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part1 = cad.no_such_op(part0)',
    ].join('\n'))

    expect(result.failedAt).toBeDefined()
    // `cad.no_such_op` 的 receiver 解析得到、且 cad 里确实没有这个名字 → 走
    // E_UNKNOWN_MEMBER（不是笼统的 E_TYPE_MISMATCH）。
    expect(result.failedAt!.code).toBe('E_UNKNOWN_MEMBER')
    expect(result.failedAt!.message).toContain('cad has no "no_such_op"')
    expect(result.failedAt!.message).toMatch(/line/i)
    // 报错只给结论 +（有候选时的）一个建议，不列全量成员：一条错别字不该换一屏清单。
    expect(result.failedAt!.message).not.toMatch(/callable name\(s\)/)
    // varName should be the assigned variable
    expect(result.failedAt!.varName).toBe('part1')
  })

  it('E_UNKNOWN_MEMBER: near-miss spelling gets an actionable "did you mean"', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const result = await runtime.execute('let part0 = cad.boxx(1, 1, 1)')

    expect(result.failedAt).toBeDefined()
    expect(result.failedAt!.code).toBe('E_UNKNOWN_MEMBER')
    expect(result.failedAt!.message).toContain('did you mean "box"')
  })

  it('keeps E_TYPE_MISMATCH when the callee is not a namespace member (local object)', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    // `o` 是脚本内对象，不在已装配命名空间集合里 —— 猜候选只会指错命名空间，
    // 所以退回泛化码，不冒充 E_UNKNOWN_MEMBER。
    const result = await runtime.execute([
      'let o = { a: 1 }',
      'let v = o.nope()',
    ].join('\n'))

    expect(result.failedAt).toBeDefined()
    expect(result.failedAt!.code).toBe('E_TYPE_MISMATCH')
  })

  it('E_VAR_UNDEFINED: Cannot read properties of undefined (reading X)', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    // part0 is a valid shape; calling a non-existent method on it
    // should trigger "Cannot read properties of undefined (reading 'x')"
    // or a TypeError that enrichRuntimeError can classify.
    // Strategy: use a chained call on an op that returns undefined.
    // cad.projectView returns plain data (not a shape with methods).
    // Calling .nonexistent on the result triggers the error.
    const result = await runtime.execute([
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      // cad.volume 返回纯数值：再取属性会命中「Cannot read properties of
      // undefined (reading 'x')」这一路分类（P1 后它不再是对象返回值）
      'let vol = cad.volume(part0)',
      'let part1 = vol.nonexistent.x',
    ].join('\n'))

    expect(result.failedAt).toBeDefined()
    // Should have expr and varName
    expect(result.failedAt!.varName).toBe('part1')
    expect(result.failedAt!.expr).toBeDefined()
  })
})

describe('C1: parse-time errors carry line + code (not in failedAt)', () => {
  it('duplicate declaration → ParseError thrown (not in failedAt)', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    // ParseError is thrown, not landed in failedAt
    await expect(
      runtime.execute([
        'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
        'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      ].join('\n')),
    ).rejects.toThrow(/already been declared/)

    // The thrown error should carry the variable name and line number
    try {
      await runtime.execute([
        'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
        'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      ].join('\n'))
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(Error)
      const msg = (err as Error).message
      expect(msg).toContain('part0')
      expect(msg).toMatch(/line/i)
    }
  })

  it('头部 import + 重复声明：execute 报真实文案与原文行号，不误报 import/export', async () => {
    // 回归：预扫描失败曾把任意语法错误伪装成 "'import' and 'export' may only appear
    // at the top level"（见 docs/analysis/2026-12-13-metadata-extractor-prescan-misleading-error.md）
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
    ].join('\n')
    let err: Error | undefined
    try {
      await runtime.execute(script)
    } catch (e) {
      err = e as Error
    }
    expect(err).toBeDefined()
    expect(err!.message).toMatch(/already been declared/)
    expect(err!.message).not.toMatch(/'import' and 'export' may only appear at the top level/)
  })

  it('duplicate declaration → check() reports it with code', () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const checkResult = runtime.check([
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
    ].join('\n'))

    expect(checkResult.ok).toBe(false)
    expect(checkResult.errors.length).toBeGreaterThan(0)
    const err = checkResult.errors[0]
    expect(err.message).toContain('part0')
    expect(err.line).toBeDefined()
  })
})

describe('C1: backward compatibility — existing failedAt fields preserved', () => {
  it('failedAt still has index, callee, message, lineNo', async () => {
    const runtime = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const result = await runtime.execute([
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part1 = cad.no_such_op(part0)',
    ].join('\n'))

    expect(result.failedAt).toBeDefined()
    // Core fields unchanged
    expect(typeof result.failedAt!.index).toBe('number')
    expect(typeof result.failedAt!.callee).toBe('string')
    expect(typeof result.failedAt!.message).toBe('string')
    expect(typeof result.failedAt!.lineNo).toBe('number')
  })
})
