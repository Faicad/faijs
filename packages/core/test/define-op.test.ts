/**
 * define-op — single-implementation declaration decorator tests.
 *
 * 2026-12-15 (P1, docs/plans/2026-12-15-api-split-brep-mesh.md): the mesh slot is
 * gone, so the dispatch matrix tests (mode × impl-set × chain state) are
 * obsolete. What remains is the contract of the one implementation:
 *
 * - ② construction-time validation (`brep` required, must be a function)
 * - engine identity gate (D11) — the check that used to live in dispatchPath now
 *   runs inside the wrapper, before the implementation
 * - product wrapping (fromHandle / fromBrep / data passthrough)
 * - multi-product outputs (scheme C, split shape)
 * - ③ assertLibConforms strict assembly validation
 */

import { describe, it, expect, vi } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../src/runtime-state'
import { defineOp, assertLibConforms, dualOpMetaOf, DUAL_OP_META } from '../src/define-op'
import { box } from '../src/api/primitives'
import { fromBrep, isShape, hasBrep, brepOf } from '../src/shape'
import { OpError } from '../src/api/internal/result-unwrap'
import type { Shape } from '../src/shape/types'
import type { BrepHandle } from '../src/brep/engine/types'
import type { Provenance } from '../src/topology/naming/part-lineage'

const TEST_NAMING = { kind: 'unmodeled', reason: 'test' } as Provenance

// ── helpers ──

function cubeMesh(size: number): Shape {
  const s = size / 2
  const positions = new Float32Array([
    -s, -s, -s, s, -s, -s, s, s, -s, -s, s, -s,
    -s, -s, s, s, -s, s, s, s, s, -s, s, s,
  ])
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ])
  return { positions, indices }
}

/** Assembly facts for the tests: which BREP engine is registered, which host. */
function makeBackends(brepEngineId?: string | null): Backends {
  return {
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId },
    kernel: { brep: null, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
}

const wrapped = (n: number): Shape => fromBrep(cubeMesh(5), { solid: n as unknown as BrepHandle })

// ── ② construction-time validation ──

describe('defineOp: construction-time validation (②)', () => {
  it('accepts a brep implementation', () => {
    expect(() => defineOp({ brep: () => 1 as unknown as BrepHandle, naming: TEST_NAMING })).not.toThrow()
  })

  it('rejects a missing implementation and non-function implementations', () => {
    expect(() => defineOp({} as never)).toThrow(/brep implementation is required/)
    expect(() => defineOp({ brep: 42 } as never)).toThrow(/brep implementation is required/)
  })

  it('attaches dual-op metadata to the wrapped function (K5: function info is data)', () => {
    const op = defineOp({ brep: () => 1 as unknown as BrepHandle, naming: TEST_NAMING })
    expect((op as { [DUAL_OP_META]?: { kind: string } })[DUAL_OP_META]?.kind).toBe('dual-op')
  })
})

// ── engine identity gate (D11), moved from dispatchPath into the wrapper ──

describe('defineOp: kernel identity gate (D11)', () => {
  it('kernel occt runs on occt', async () => {
    configureBackends(makeBackends('occt'))
    const impl = vi.fn(() => wrapped(1))
    const op = defineOp({ brep: impl, kernel: 'occt', naming: TEST_NAMING })
    await expect(op()).resolves.toBeTruthy()
    expect(impl).toHaveBeenCalledTimes(1)
  })

  it('kernel occt rejects smlib before the implementation runs', async () => {
    configureBackends(makeBackends('smlib'))
    const impl = vi.fn(() => 1 as unknown as BrepHandle)
    const op = defineOp({ brep: impl, kernel: 'occt', naming: TEST_NAMING })
    await expect(op()).rejects.toThrow(/requires kernel occt/)
    expect(impl).not.toHaveBeenCalled()
  })

  it('kernel occt keeps legacy brepkit compatibility', async () => {
    configureBackends(makeBackends('brepkit'))
    const op = defineOp({ brep: () => wrapped(3), kernel: 'occt', naming: TEST_NAMING })
    await expect(op()).resolves.toBeTruthy()
  })

  it('kernel smlib runs on smlib and rejects occt', async () => {
    configureBackends(makeBackends('smlib'))
    const okOp = defineOp({ brep: () => wrapped(4), kernel: 'smlib', naming: TEST_NAMING })
    await expect(okOp()).resolves.toBeTruthy()
    configureBackends(makeBackends('occt'))
    const impl = vi.fn(() => 1 as unknown as BrepHandle)
    const rejected = defineOp({ brep: impl, kernel: 'smlib', naming: TEST_NAMING })
    await expect(rejected()).rejects.toThrow(/requires kernel smlib/)
    expect(impl).not.toHaveBeenCalled()
  })

  it('kernel common runs on both occt and smlib', async () => {
    for (const engine of ['occt', 'smlib']) {
      configureBackends(makeBackends(engine))
      const op = defineOp({ brep: () => wrapped(5), kernel: 'common', naming: TEST_NAMING })
      await expect(op()).resolves.toBeTruthy()
    }
  })

  it('brep_mock is exempt from the kernel gate', async () => {
    configureBackends(makeBackends('brep_mock'))
    const op = defineOp({ brep: () => wrapped(6), kernel: 'smlib', naming: TEST_NAMING })
    await expect(op()).resolves.toBeTruthy()
  })

  it('no kernel declared means the gate does not participate', async () => {
    configureBackends(makeBackends('brepkit'))
    const op = defineOp({ brep: () => wrapped(3), naming: TEST_NAMING })
    await expect(op()).resolves.toBeTruthy()
  })

  it('rejects the removed engines declaration with a migration hint', () => {
    const impl = () => 1 as unknown as BrepHandle
    expect(() =>
      defineOp({ brep: impl, engines: ['occt'], naming: TEST_NAMING } as never),
    ).toThrow(/'engines' declaration was removed.*kernel/)
  })
})

// ── product wrapping ──

describe('defineOp: product wrapping', () => {
  it('raw brep product (bare handle) → fromHandle: tessellated + BREP slot registered', async () => {
    const fakeKernel = { meshShape: () => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }) }
    configureBackends({ ...makeBackends('occt'), kernel: { brep: fakeKernel } } as unknown as Backends)
    const op = defineOp({ brep: () => 42 as unknown as BrepHandle, naming: TEST_NAMING })
    const result = await op()
    expect(isShape(result)).toBe(true)
    expect(hasBrep(result as Shape)).toBe(true)
    expect(brepOf(result as Shape)).toBe(42)
  })

  it('already-wrapped products pass through unchanged', async () => {
    configureBackends(makeBackends('occt'))
    const already = wrapped(7)
    const op = defineOp({ brep: () => already, naming: TEST_NAMING })
    await expect(op()).resolves.toBe(already)
  })

  it('plain data record (no __occtWasm) passes through untouched, never tessellated as a handle', async () => {
    // 若透传分支失效而误走 fromHandle，throwing kernel 会立即暴露。
    const throwingKernel = {
      meshShape: () => {
        throw new Error('must not tessellate a data record')
      },
    }
    configureBackends({ ...makeBackends('occt'), kernel: { brep: throwingKernel } } as unknown as Backends)
    const record = { partId: 7, bends: [1, 2, 3], name: 'sheet-part' }
    const op = defineOp({ brep: () => record as unknown as Shape, naming: TEST_NAMING })
    const result = await op()
    expect(result).toBe(record) // 原对象透传
    expect(isShape(result as Shape)).toBe(false)
    expect(hasBrep(result as Shape)).toBe(false)
  })

  it('__occtWasm-tagged handle object still tessellates via fromHandle (discriminant leaf)', async () => {
    const fakeKernel = { meshShape: () => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }) }
    configureBackends({ ...makeBackends('occt'), kernel: { brep: fakeKernel } } as unknown as Backends)
    const handleObj = { __occtWasm: true, type: 'solid', id: 42 }
    const op = defineOp({ brep: () => handleObj as unknown as Shape, naming: TEST_NAMING })
    const result = await op()
    expect(isShape(result as Shape)).toBe(true)
    expect(hasBrep(result as Shape)).toBe(true)
    expect(brepOf(result as Shape)).toBe(handleObj)
  })
})

// ── multi-product outputs (scheme C, split shape) ──

describe('defineOp: multi-product outputs (scheme C)', () => {
  it('wraps each named key via fromHandle', async () => {
    const fakeKernel = { meshShape: () => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }) }
    configureBackends({ ...makeBackends('occt'), kernel: { brep: fakeKernel } } as unknown as Backends)
    const op = defineOp({
      brep: () => ({ front: 11 as unknown as BrepHandle, back: 12 as unknown as BrepHandle }),
      outputs: ['front', 'back'],
      naming: TEST_NAMING,
    })

    const res = (await op()) as Record<string, Shape>
    expect(hasBrep(res.front)).toBe(true)
    expect(hasBrep(res.back)).toBe(true)
    expect(brepOf(res.front)).toBe(11)
    expect(brepOf(res.back)).toBe(12)
  })
})

// ── ③ assertLibConforms strict assembly validation ──

describe('assertLibConforms: strict assembly validation (③)', () => {
  it('a library exporting dual-ops must carry a matching contractVersion', () => {
    const dual = defineOp({ brep: () => 1 as unknown as BrepHandle, naming: TEST_NAMING })
    expect(() => assertLibConforms({ dual })).toThrow(/contractVersion/)
    expect(() => assertLibConforms({ dual, contractVersion: 1 })).toThrow(/contractVersion/)
    expect(() => assertLibConforms({ dual, contractVersion: CONTRACT_VERSION })).not.toThrow()
  })

  it('structural validation: dual-op with no valid implementation throws', () => {
    const badBrep = Object.assign(() => cubeMesh(10), {
      [DUAL_OP_META]: { kind: 'dual-op', brep: 'nope', outputs: undefined },
    })
    expect(() => assertLibConforms({ badBrep, contractVersion: CONTRACT_VERSION })).toThrow(/brep/)
  })

  it('invalid outputs declarations throw', () => {
    const badOutputs = Object.assign(() => cubeMesh(10), {
      [DUAL_OP_META]: { kind: 'dual-op', brep: () => 1, outputs: [1, 2] },
    })
    expect(() => assertLibConforms({ badOutputs, contractVersion: CONTRACT_VERSION })).toThrow(/outputs/)
  })

  it('L3 metadata (D2): schema is carried and type-validated', () => {
    const cleaned = defineOp({ brep: () => 1 as unknown as BrepHandle, schema: { size: 'number | [n,n,n]' }, naming: TEST_NAMING })
    const m1 = (cleaned as { [DUAL_OP_META]?: { schema?: unknown } })[DUAL_OP_META]
    expect(m1?.schema).toEqual({ size: 'number | [n,n,n]' })
    expect(() => assertLibConforms({ cleaned, contractVersion: CONTRACT_VERSION })).not.toThrow()
  })

  it('L3 metadata (D2): invalid schema shape throws at assemble time', () => {
    const badSchema = Object.assign(() => cubeMesh(10), {
      [DUAL_OP_META]: { kind: 'dual-op', brep: () => 1, schema: { size: 42 } },
    })
    expect(() => assertLibConforms({ badSchema, contractVersion: CONTRACT_VERSION })).toThrow(/schema/)
  })

  it('removed engines metadata on a dual-op is rejected with migration hint', () => {
    const legacy = Object.assign(() => cubeMesh(10), {
      [DUAL_OP_META]: { kind: 'dual-op', brep: () => 1, engines: ['occt'] },
    })
    expect(() => assertLibConforms({ legacy, contractVersion: CONTRACT_VERSION })).toThrow(
      /removed 'engines' field.*kernel/,
    )
  })

  it('invalid kernel declarations throw at assemble time', () => {
    const badKernel = Object.assign(() => cubeMesh(10), {
      [DUAL_OP_META]: { kind: 'dual-op', brep: () => 1, kernel: 'brepkit' },
    })
    expect(() => assertLibConforms({ badKernel, contractVersion: CONTRACT_VERSION })).toThrow(/invalid kernel/)
  })

  it('plain libraries (no dual-ops) are untouched, even without contractVersion', () => {
    expect(() => assertLibConforms({ plain: () => 1, data: { a: 1 } })).not.toThrow()
  })
})

// ── OpError rethrow (runImpl) ──

describe('defineOp: OpError rethrow (runImpl)', () => {
  it('impl-thrown OpError propagates unchanged (same instance), not re-wrapped by toOpError', async () => {
    configureBackends(makeBackends('occt'))
    const opError = new OpError('mech.fuse', 'E_BAD_INPUT', '[faijs/op] mech.fuse: E_BAD_INPUT: nope')
    const op = defineOp({ brep: () => { throw opError }, naming: TEST_NAMING })
    await expect(op()).rejects.toBe(opError)
  })

  it('plain impl exceptions are wrapped as OpError (statement-level failure carrier)', async () => {
    configureBackends(makeBackends('occt'))
    const op = defineOp({ brep: () => { throw new Error('boom') }, naming: TEST_NAMING })
    await expect(op()).rejects.toThrow('[faijs/op]')
    await expect(op()).rejects.toBeInstanceOf(OpError)
  })
})

// ── dimension declaration surface (P26/unit-system D8) ──

describe('defineOp: dimension declaration surface (P26/unit-system D8)', () => {
  it('dualOpMetaOf reads paramDims/retDim off a declared op', () => {
    const op = defineOp({
      brep: () => 1 as unknown as BrepHandle,
      naming: TEST_NAMING,
      paramDims: { length: 'length', angle: 'angle' },
      retDim: 'length',
    })
    const meta = dualOpMetaOf(op)
    expect(meta).toBeDefined()
    expect(meta?.paramDims).toEqual({ length: 'length', angle: 'angle' })
    expect(meta?.retDim).toBe('length')
  })

  it('dualOpMetaOf returns undefined for a non-op function / non-function', () => {
    expect(dualOpMetaOf(() => 1)).toBeUndefined()
    expect(dualOpMetaOf(42)).toBeUndefined()
    expect(dualOpMetaOf(undefined)).toBeUndefined()
  })

  it('box op declares length dims (representative handwritten declaration)', () => {
    const meta = dualOpMetaOf(box)
    expect(meta?.paramDims).toEqual({ width: 'length', depth: 'length', height: 'length', pnt: 'length', from: 'length', to: 'length', segments: 'plain' })
  })
})