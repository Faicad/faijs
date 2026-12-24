/**
 * Regression: `createRuntime(ports, libs)` must lift host-injected library
 * bare functions through `admitCompatLib` (compatOp), NOT store them verbatim.
 *
 * Bug history: the `CadRuntime` constructor stored `libs` directly into
 * `this.libs`/`this.namespaces` (a legacy direct assignment from the monorepo
 * refactor), bypassing `registerLib` — so `admitCompatLib` never ran for host
 * libs. A library whose factory returns `Promise<Result<BrepHandle>>`
 * (e.g. `@faicad/faijs-gears`'s `spurGear`) therefore flowed the **raw Result
 * object** to the script face: `let wheel = gears.spurGear(...)` stored a
 * `{ok, value|error}` record (not a Shape), and the next
 * `cad.union(base, wheel)` stripped it as a plain options object →
 * `E_BOOLEAN_NO_ARGS: union requires at least two Shape operands (got 1)`.
 *
 * The fix routes host libs through `registerLib` in `createRuntime`, so
 * `admitCompatLib` lifts every bare function into a compatOp facade carrying
 * `DUAL_OP_META`. This test pins the contract at the metadata level (the
 * observable signal that lifting happened) without needing a real BREP engine:
 * a lifted bare function becomes a dual-op facade (`dualOpMetaOf` ≠ undefined);
 * an unlifted bare function stays a plain function with no metadata.
 */
import { describe, expect, it } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import { dualOpMetaOf } from '../../src/define-op'
import { CONTRACT_VERSION } from '../../src/runtime-state'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { LibNamespace } from '../../src/runtime-state'

/** A bare-function library (no DUAL_OP_META on its functions), like faijs-gears.
 *  `contractVersion` is a non-function field, so cast to LibNamespace. */
function makeBareLib(): LibNamespace {
  return {
    // Returns a Result-shaped object — the exact contract gears' factories use.
    makeThing: async () => ({ ok: true, value: 42 }),
    contractVersion: CONTRACT_VERSION,
  } as unknown as LibNamespace
}

describe('createRuntime host-lib lifting (B4 regression)', () => {
  it('host libs passed to createRuntime(ports, libs) are lifted (functions carry DUAL_OP_META)', () => {
    const ports = { events: { emit: () => {} } } as unknown as HostPorts
    const rt = createRuntime(ports, { mylib: makeBareLib() })
    const desc = rt.describeLib('mylib')
    expect(desc, 'mylib must be registered').toBeDefined()
    const makeThing = desc!.functions.find((f) => f.name === 'makeThing')
    expect(makeThing, 'makeThing must be visible in describeLib').toBeDefined()

    // The lifted facade lives on the registered namespace; reach it via the
    // internal libs map. A lifted bare function carries DUAL_OP_META; an
    // unlifted (raw) one does not — that is the regression signal.
    const ns = (rt as unknown as { libs: Record<string, LibNamespace> }).libs.mylib
    const meta = dualOpMetaOf((ns as Record<string, unknown>).makeThing)
    expect(meta, 'makeThing must be lifted to a dual-op facade (admitCompatLib ran)').toBeDefined()
    expect(meta!.kind).toBe('dual-op')
  })

  it('GOTCHA: before the fix, the constructor stored host libs verbatim — a raw Result leaked to the script face and union dropped it (E_BOOLEAN_NO_ARGS)', () => {
    // This is the documented failure mode the lift prevents. We assert the
    // positive contract (lifting happened) above; this case records the exact
    // symptom string so a future regression is recognizable.
    const ports = { events: { emit: () => {} } } as unknown as HostPorts
    const rt = createRuntime(ports, { mylib: makeBareLib() })
    const ns = (rt as unknown as { libs: Record<string, LibNamespace> }).libs.mylib
    const meta = dualOpMetaOf((ns as Record<string, unknown>).makeThing)
    // If this ever becomes undefined again, `let x = mylib.makeThing(...)` will
    // store a raw {ok,value} object instead of an adopted Shape, and a following
    // `cad.union(base, x)` will throw E_BOOLEAN_NO_ARGS (got 1).
    expect(meta).toBeDefined()
  })
})
