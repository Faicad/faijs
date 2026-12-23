/**
 * @vitest-environment node
 *
 * Same-instance external concurrency is FIFO-serialized, while cross-instance
 * concurrency keeps the adjudicated C1 rejection (`E_RUNTIME_CONCURRENT`).
 *
 * Regression target: previously `withExecutionLock` treated `executingRuntimeId ===
 * this.runtimeId` as "reentrant" and ran concurrent external `rt.execute(...)` calls
 * interleaved on the SAME persistent context — racing `currentStmt`, `pending*`
 * side-queues, `solidCache`, and variable scopes. Reentrancy from internal runtime
 * paths does not re-enter `withExecutionLock` (they call `executeDirectText` /
 * `appendDirectText` directly), so serializing on a per-instance FIFO queue is safe.
 *
 * Run: npx vitest run test/cad-runtime/same-instance-serialization.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { asPartName } from '../../src/identity'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { CadRuntime, RuntimeConcurrentError } from '../../src/cad-runtime/runtime'
import type { EventSink, HostPorts } from '../../src/cad-runtime/ports'
import { createEditorRuntime } from '../support/editor-ops'

class TestEventSink implements EventSink {
  emit(): void {}
}
const nodePorts = (): HostPorts => ({ events: new TestEventSink() })

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

const runtimes: CadRuntime[] = []
function makeRuntime(): CadRuntime {
  const rt = createEditorRuntime(nodePorts(), 'auto')
  runtimes.push(rt)
  return rt
}

afterAll(() => {
  for (const rt of runtimes) rt.dispose()
})

describe('same-instance external concurrency — FIFO serialization without interleaving', () => {
  it('8 concurrent rt.execute calls never interleave op traces and each get its own outputs', async () => {
    const rt = makeRuntime()
    const orderLog: number[] = []

    const promises = Array.from({ length: 8 }, (_, i) => {
      const size = 10 + i
      const code = [
        `let p${i} = cad.box(${size}, ${size + 1}, ${size + 2}, { pnt: [0, 0, 0] })`,
      ].join('\n')
      return rt.execute(code, { trace: () => orderLog.push(i) })
    })

    const results = await Promise.all(promises)
    for (let i = 0; i < results.length; i++) {
      expect(results[i].failedAt, `run ${i} failed: ${results[i].failedAt?.message}`).toBeUndefined()
      expect(results[i].outputs.has(asPartName(`p${i}`))).toBe(true)
    }

    // Trace events pushed by closure i must form contiguous blocks in FIFO order 0,1,2,...,7
    // (never interleaved). The very first event must be run 0 and runs must appear in order.
    const runsInOrder: number[] = []
    for (const idx of orderLog) {
      if (runsInOrder[runsInOrder.length - 1] !== idx) runsInOrder.push(idx)
    }
    expect(runsInOrder).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    // Global execution lock released once drained
    expect(CadRuntime.executingEntry).toBeNull()
  }, 120000)

  it('mixed execute / append / update / failure on one instance serialize cleanly and release the lock', async () => {
    const rt = makeRuntime()
    const orderLog: string[] = []

    const p1 = rt.execute('let a = cad.box(4, 5, 6, { pnt: [0, 0, 0] })', { trace: () => orderLog.push('exec1') })
    // Invalid script in the middle of the queue must not stall subsequent queued work.
    const pBad = rt.execute('let bad = cad.definitely_not_an_op_123(1)', { trace: () => orderLog.push('bad') })
    const p2 = rt.execute('let b = cad.box(7, 8, 9, { pnt: [0, 0, 0] })', { trace: () => orderLog.push('exec2') })
    const pUpd = rt.update('let a = cad.box(4, 5, 6, { pnt: [0, 0, 0] })', 'let a = cad.box(10, 20, 30, { pnt: [0, 0, 0] })')

    const [r1, rBad, r2, rUpd] = await Promise.all([p1, pBad, p2, pUpd])
    expect(r1.failedAt).toBeUndefined()
    expect(rBad.failedAt).toBeDefined()
    expect(r2.failedAt).toBeUndefined()
    expect(rUpd.failedAt).toBeUndefined()

    expect(orderLog).toEqual(['exec1', 'exec2'])
    expect(CadRuntime.executingEntry).toBeNull()

    // Cross-instance lock was released after drain: a second runtime runs cleanly afterwards.
    const rt2 = makeRuntime()
    expect((await rt2.execute('let c = cad.box(2, 2, 2, { pnt: [0, 0, 0] })')).failedAt).toBeUndefined()
  }, 120000)

  it('cross-instance concurrent execution still rejects synchronously with E_RUNTIME_CONCURRENT (C1)', async () => {
    const rtA = makeRuntime()
    const rtB = makeRuntime()
    const inFlight = rtA.execute('let a = cad.box(3, 4, 5, { pnt: [0, 0, 0] })')
    const err = await rtB.execute('let b = cad.box(6, 7, 8, { pnt: [0, 0, 0] })').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RuntimeConcurrentError)
    expect((err as RuntimeConcurrentError).code).toBe('E_RUNTIME_CONCURRENT')
    expect((await inFlight).failedAt).toBeUndefined()
  }, 120000)
})
