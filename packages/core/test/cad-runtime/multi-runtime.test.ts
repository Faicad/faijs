/**
 * @vitest-environment node
 *
 * Multi-runtime isolation (P2 regression).
 *
 * Root cause: the global backends singleton (runtime-state) is configured by
 * EVERY runtime at construction — the last created instance wins. Creating a
 * second runtime (e.g. a preview mesh runtime) silently hijacked the first
 * one's subsequent executions: dispatch read the wrong mode, statement keys
 * drifted, re-execution went through the mesh slot and the superseded-release
 * path freed the old BREP handle, after which topology rebuilding hit a
 * dangling handle (`meshShape: Invalid shape ID`).
 *
 * Fix: every execution entry (execute) re-claims the instance's own global
 * configuration before running. Serial multi-runtime hosts (preview ↔ main)
 * are safe again.
 *
 * P1-4 (2026-12-24): cross-instance concurrent execution is now ALLOWED and
 * isolated — each runtime owns its own ExecutionContext (currentStmt,
 * pending* queues, backends, lineage, PMI, tessellation). Same-instance
 * re-entry is still FIFO-serialized (see same-instance-serialization.test.ts).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { asPartName } from '../../src/identity'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { EventSink, HostPorts } from '../../src/cad-runtime/ports'
import { createEditorRuntime } from '../support/editor-ops'

const BOX = 'const p0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })'

class TestEventSink implements EventSink {
  readonly events: Array<{ event: string; detail: Record<string, unknown> }> = []
  emit(event: string, detail: Record<string, unknown>): void {
    this.events.push({ event, detail: { ...detail } })
  }
  clear(): void { this.events.length = 0 }
}

function createNodePorts(): HostPorts {
  return { events: new TestEventSink() }
}

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

const runtimes: CadRuntime[] = []

function makeRuntime(mode: 'auto' | 'mesh' | 'brep'): CadRuntime {
  const rt = createEditorRuntime(createNodePorts(), mode)
  runtimes.push(rt)
  return rt
}

afterAll(() => {
  for (const rt of runtimes) rt.dispose()
})

describe('P2 — creating another runtime must not hijack an existing one', () => {
  it('re-executing rt1 (auto) after creating rt2 (mesh) still succeeds', async () => {
    const rt1 = makeRuntime('auto')
    const first = await rt1.execute(BOX)
    expect(first.failedAt).toBeUndefined()

    // the hijack point: constructing a second runtime overwrote the global
    // backends (mode 'mesh') BEFORE it ever executed anything
    const rt2 = makeRuntime('mesh')
    const second = await rt1.execute(BOX)
    expect(second.failedAt).toBeUndefined()
    expect(second.outputs.get(asPartName('p0'))).toBeDefined()

    void rt2
  }, 120000)

  it('rt1 keeps executing after rt2 ran and was disposed', async () => {
    const rt1 = makeRuntime('auto')
    const rt2 = makeRuntime('mesh')
    // mesh mode supports cad.box (manifold) — must succeed on its own terms
    const meshRes = await rt2.execute(BOX)
    expect(meshRes.failedAt).toBeUndefined()
    rt2.dispose()

    const back = await rt1.execute(BOX)
    expect(back.failedAt).toBeUndefined()
  }, 120000)

})

describe('P1-4 — concurrent multi-runtime execution is isolated, not rejected', () => {
  it('two runtimes executing concurrently both succeed with their own outputs', async () => {
    const rt1 = makeRuntime('mesh')
    const rt2 = makeRuntime('mesh')

    const inFlight = rt1.execute(BOX)
    const concurrent = rt2.execute(BOX)
    const [r1, r2] = await Promise.all([inFlight, concurrent])
    expect(r1.failedAt).toBeUndefined()
    expect(r2.failedAt).toBeUndefined()
    expect(r1.outputs.has(asPartName('p0'))).toBe(true)
    expect(r2.outputs.has(asPartName('p0'))).toBe(true)

    // rt1 still works after the concurrent round.
    expect((await rt1.execute(BOX)).failedAt).toBeUndefined()
  }, 120000)

  it('append/update/execute on a second runtime do not reject while a first is in flight', async () => {
    const rt1 = makeRuntime('mesh')
    const rt2 = makeRuntime('mesh')
    const inFlight = rt1.execute(BOX)
    const pAppend = rt2.append(BOX)
    const pUpdate = rt2.update('', BOX)
    const pExecute = rt2.execute(BOX)

    const [rAppend, rUpdate, rExecute] = await Promise.all([pAppend, pUpdate, pExecute])
    expect(rAppend.failedAt).toBeUndefined()
    expect(rUpdate.failedAt).toBeUndefined()
    expect(rExecute.failedAt).toBeUndefined()
    expect((await inFlight).failedAt).toBeUndefined()

    // Same-instance re-entry still lands on rt1's own call stack through
    // executeDirectText. A serial rt1 update must not self-reject.
    const upd = await rt1.update(BOX, `${BOX}\nconst p1 = cad.box(5, 5, 5, { pnt: [0, 0, 0] })`)
    expect(upd.failedAt).toBeUndefined()
  }, 120000)

  it('a failed execution in one runtime does not poison a concurrent runtime', async () => {
    const rt1 = makeRuntime('mesh')
    const rt2 = makeRuntime('mesh')

    // （2026-12-11 控制流收窄：throw 语句已禁——用运行期失败的未知 op 制造同等
    // "in-flight 执行失败"。）
    const inFlight = rt1.execute('let bad = cad.nonexistent_op_for_lock_test(1)')
    const concurrent = rt2.execute(BOX)
    const failed = await inFlight
    expect(failed.failedAt).toBeDefined()
    expect((await concurrent).failedAt).toBeUndefined()

    // No leak: both runtimes keep executing after the failed attempt unwound.
    expect((await rt1.execute(BOX)).failedAt).toBeUndefined()
    expect((await rt2.execute(BOX)).failedAt).toBeUndefined()
  }, 120000)
})
