/**
 * member-call-receiver — 非裸名 receiver 的成员调用执行面测试（2026-11-30）。
 *
 * emitCall 此前只接受 Identifier receiver（`a.concat(b)`）；调用 / 数组字面量
 * receiver（`Array.from(x).concat(y)`、`[a, b].concat(c)`）在 vm 变换层被拒
 * （E_STATEMENT "expected <ns>.<op>(...) or local function call"），而 check()
 * （extractMetadata）放行——形成 check 过、execute 拒的接受面分叉（下游转译器
 * 被迫在发射层把多段拼接 hoist 成裸名 receiver 规避）。InterpBackend 的
 * evalCall 本就按任意 receiver 递归求值（eval-expr.ts），vm 变换管线是唯一
 * 拒绝点。本文件钉住放宽后的语义：vm/interp 双后端一致 + check/execute
 * 接受面一致。
 */
import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import { DirectExecutor, type Namespaces } from '../../src/cad-runtime/direct-executor'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

/** 覆盖全部放宽形态：let-RHS 调用 receiver / 数组字面量 receiver / 裸语句。 */
const MODEL = [
  'let xs = [1, 2]',
  'let ys = Array.from(xs).concat([3])',
  'let zs = [1].concat(ys)',
  'Array.from(xs).concat([9])',
].join('\n')

function makeNamespaces(): Namespaces {
  return {
    cad: createApiNamespaceWithEditorOps(),
    mock: { echo: (v: unknown) => v },
  }
}

describe('member call on non-Identifier receiver (emitCall relaxation)', () => {
  it('vm: let-RHS call receiver / array-literal receiver / bare statement all execute', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute(MODEL)
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.ys).toEqual([1, 2, 3])
    expect(ex.ctx.zs).toEqual([1, 1, 2, 3])
    // 裸语句执行（结果丢弃），不写回任何变量
    expect(out.executedLines).toEqual([1, 2, 3, 4])
  })

  it('interpreter: same model, same values (backend parity)', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces(), execBackend: 'interpreter' })
    const out = await ex.execute(MODEL)
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.ys).toEqual([1, 2, 3])
    expect(ex.ctx.zs).toEqual([1, 1, 2, 3])
  })

  it('vm: call receiver in op-argument position', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      'let xs = [1, 2]',
      'let got = mock.echo(Array.from(xs).concat([4]))',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.got).toEqual([1, 2, 4])
  })

  it('interpreter: call receiver in op-argument position', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces(), execBackend: 'interpreter' })
    const out = await ex.execute([
      'let xs = [1, 2]',
      'let got = mock.echo(Array.from(xs).concat([4]))',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.got).toEqual([1, 2, 4])
  })

  it('re-assignment with call receiver: xs = Array.from(xs).concat([...])', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      'let xs = [1, 2]',
      'xs = Array.from(xs).concat([3])',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.xs).toEqual([1, 2, 3])
  })

  it('check() agrees with execute on these forms (acceptance unification)', () => {
    const rt = new CadRuntime(defaultPorts(), 'mesh', { cad: createApiNamespaceWithEditorOps() })
    const check = rt.check(MODEL)
    expect(check.ok).toBe(true)
    expect(check.errors).toEqual([])
  })
})
