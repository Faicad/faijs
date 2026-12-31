/**
 * admit-compat-lib.test.ts — library admission tests (2026-09-23).
 *
 * Library authors no longer declare face naming: `fn.naming` / `options.naming` /
 * `namingFor` / `faijs.naming` were removed.
 * Every bare function is admitted with the fixed default unmodeled provenance
 * (faces get no stable identity; face references degrade to geometric matching).
 * Op-level naming (defineOp's DUAL_OP_META.naming) is the only naming channel.
 */

import { describe, expect, it } from 'vitest'
import { admitCompatLib } from '../../src/cad-runtime/admit-compat-lib'
import { DUAL_OP_META, type DualOpMeta } from '../../src/define-op'
import { CONTRACT_VERSION } from '../../src/runtime-state'

/** Minimal conforming library namespace (contractVersion + bare functions). */
function lib(fns: Record<string, (...a: unknown[]) => unknown>): Record<string, unknown> {
  return { contractVersion: CONTRACT_VERSION, ...fns }
}

function metaOf(ns: Record<string, unknown>, name: string): DualOpMeta {
  const fn = ns[name] as { [DUAL_OP_META]?: DualOpMeta }
  const meta = fn?.[DUAL_OP_META]
  expect(meta, `${name} must carry DUAL_OP_META after lift`).toBeDefined()
  return meta!
}

describe('admitCompatLib — 裸函数默认接纳（无命名声明）', () => {
  it('裸函数无任何声明 → 默认接纳，不再产生 naming 元数据', () => {
    const out = admitCompatLib(lib({ foo: () => ({}) }))
    expect(metaOf(out, 'foo').name).toBe('foo')
  })

  it('带 DUAL_OP_META 的原生 dual-op 原样透传', () => {
    // 真 dual-op 形态：meta 必须带实现，用 compatOp 造。
    const native = Object.assign(() => ({}), {
      [DUAL_OP_META]: { kind: 'dual-op', brep: () => ({}) } as unknown as DualOpMeta,
    })
    const out = admitCompatLib(lib({ native }))
    expect(out.native).toBe(native) // 同一引用，未包装
  })

  it('非函数成员（contractVersion）原样透传', () => {
    const src = lib({})
    const out = admitCompatLib(src)
    expect(out.contractVersion).toBe(CONTRACT_VERSION)
  })
})
