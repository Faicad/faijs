/**
 * block-local-fn-await — top-level block statements calling local functions
 * must await the call (2026-12-05).
 *
 * Before the fix, hoistBlockText's free-identifier substitution hoisted local
 * fn names inside top-level block text (`add(` → `__ctx.add(`) without
 * injecting `await`, so every block-level call to a top-level function
 * resolved to a pending Promise: assignments leaked the Promise into ctx,
 * bare statement calls silently discarded it, and nested calls poisoned
 * arithmetic into strings/NaN. The interpreter backend awaits every call
 * natively (interp/eval-expr.ts evalCall → `await fn.apply`), so vm was the
 * only deficient backend; check() records top-level blocks read-only, so the
 * acceptance face was already open on both sides.
 *
 * The fix adds a call-position substitution to hoistBlockText for local fn
 * names declared before the block (this.fnParams keys at transform time,
 * minus block-declared shadows and namespace names): `add(` →
 * `await __ctx.add(`, plus a double-await fixup for explicitly awaited
 * calls. This file pins: value semantics and vm/interp parity, explicit-await
 * dedup, nested calls, bare statement calls, protected string regions,
 * shadow exclusion, and the nested-arrow loud-failure limit (consistent with
 * the block-level ns-call behavior of substitution ③).
 */
import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import { DirectExecutor, type Namespaces } from '../../src/cad-runtime/direct-executor'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

function makeNamespaces(): Namespaces {
  return { cad: createApiNamespaceWithEditorOps() }
}

/** 主形态：for-of 块体内调用前置声明的本机函数（赋值位）。 */
const ACCUMULATE = [
  'let total = 0',
  'function add(a, b) {',
  '  return a + b',
  '}',
  'for (const x of [1, 2, 3]) {',
  '  total = add(total, x)',
  '}',
].join('\n')

describe('top-level blocks calling local functions (await injection)', () => {
  it('vm: for-of body call awaits the local fn (value, not Promise)', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute(ACCUMULATE)
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.total).toBe(6)
  })

  it('interpreter: same model, same value (backend parity)', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces(), execBackend: 'interpreter' })
    const out = await ex.execute(ACCUMULATE)
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.total).toBe(6)
  })

  it('vm: explicitly awaited call in the block is deduplicated (no double await)', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      'let total = 0',
      'function add(a, b) {',
      '  return a + b',
      '}',
      'for (const x of [1, 2, 3]) {',
      '  total = await add(total, x)',
      '}',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.total).toBe(6)
  })

  it('vm: nested local fn calls in argument position both await', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      'let got = 0',
      'function dbl(v) {',
      '  return v * 2',
      '}',
      'for (const x of [3]) {',
      '  got = dbl(dbl(x))',
      '}',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.got).toBe(12)
  })

  it('interpreter: nested local fn calls, backend parity', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces(), execBackend: 'interpreter' })
    const out = await ex.execute([
      'let got = 0',
      'function dbl(v) {',
      '  return v * 2',
      '}',
      'for (const x of [3]) {',
      '  got = dbl(dbl(x))',
      '}',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.got).toBe(12)
  })

  it('vm: bare statement call in the block executes (side effect via return value)', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      "let log = ''",
      'function mark(v) {',
      "  return v + '!'",
      '}',
      "for (const w of ['a', 'b']) {",
      '  log = log + mark(w)',
      '}',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.log).toBe('a!b!')
  })

  it('vm: string literals mentioning the fn call are not rewritten (F1 protected regions)', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      "let note = ''",
      'let out = 0',
      'function add(a, b) {',
      '  return a + b',
      '}',
      'for (const x of [1]) {',
      "  note = 'add(1, 2)'",
      '  out = add(2, 3)',
      '}',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.note).toBe('add(1, 2)')
    expect(ex.ctx.out).toBe(5)
  })

  it('vm: block-declared shadow is excluded from await injection', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      'let out = 0',
      'function add(a, b) {',
      '  return a + b',
      '}',
      'for (const x of [1]) {',
      '  const add = (a, b) => a * b',
      '  out = add(3, 4)',
      '}',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.out).toBe(12)
  })

  it('vm: nested arrow calling the local fn fails loudly (v1 limit, consistent with ns calls)', async () => {
    const ex = new DirectExecutor({ namespaces: makeNamespaces() })
    const out = await ex.execute([
      'let out = 0',
      'function add(a, b) {',
      '  return a + b',
      '}',
      'for (const x of [1]) {',
      '  out = [1].map((v) => add(v, 2))[0]',
      '}',
    ].join('\n'))
    // 嵌套箭头体内注入 await → SyntaxError → failedAt（宁响勿默：静默 Promise
    // 是本修复消灭的缺陷；与 ③ 命名空间调用在块内的既有行为一致）。
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.lineNo).toBe(5)
  })

  it('check() agrees with execute on the main form (acceptance was already open)', () => {
    const rt = new CadRuntime(defaultPorts(), 'mesh', { cad: createApiNamespaceWithEditorOps() })
    const check = rt.check(ACCUMULATE)
    expect(check.ok).toBe(true)
    expect(check.errors).toEqual([])
  })
})
