/**
 * @vitest-environment node
 *
 * R6.3: real node:worker_threads RPC round-trip. The worker holds the real
 * OCCT Shape + TopoJournal + SelectorRuntime; the main thread only sends/gets
 * plain cloneable data (`ReferenceId` strings / runtime TopoKey objects).
 */
import { describe, expect, it } from 'vitest'
import { Worker } from 'node:worker_threads'

type ReadyMessage = {
  type: 'ready'
  refId: string
  key: { kind: string; origin: string; role: string }
  selectorFaceRows: number
}

type RpcResponse = { ok: boolean; result?: unknown; code?: string; message?: string }

function isPlainCloneable(value: unknown, seen = new Set<unknown>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.every((v) => isPlainCloneable(v, seen))
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  return Object.values(value as Record<string, unknown>).every((v) => isPlainCloneable(v, seen))
}

describe('R6.3 worker-held Shape/journal/SelectorRuntime view-bridge RPC', () => {
  it('round-trips TopoKey <-> ReferenceId over pure postMessage data', async () => {
    // Node 22 worker threads need an explicit tsx ESM register hook before loading the
    // TS entry; --import tsx alone does not apply its resolve hook to worker imports.
    const workerUrl = new URL('./_support/view-bridge-rpc-worker.ts', import.meta.url).href
    const worker = new Worker(
      `import { register } from 'tsx/esm/api'; register(); await import(${JSON.stringify(workerUrl)})`,
      { eval: true, execArgv: ['--import', 'tsx'] },
    )
    try {
      const ready = await new Promise<ReadyMessage>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('worker ready timeout')), 60_000)
        worker.on('error', (err) => {
          clearTimeout(timer)
          reject(err)
        })
        worker.once('message', (msg: ReadyMessage) => {
          clearTimeout(timer)
          if (msg.type !== 'ready') reject(new Error(`unexpected first message: ${JSON.stringify(msg)}`))
          else resolve(msg)
        })
      })
      expect(ready.selectorFaceRows).toBeGreaterThan(0)
      expect(typeof ready.refId).toBe('string')
      expect(ready.refId).toContain('topology|face|')
      // The returned key is an ExportedTopoKey DTO: bare variable name + encoded Role string.
      expect(typeof ready.key.origin).toBe('string')
      expect(typeof ready.key.role).toBe('string')
      expect(JSON.parse(ready.key.role).type).toBe('named')
      expect(isPlainCloneable(ready)).toBe(true)

      let seq = 0
      const rpc = (request: unknown): Promise<RpcResponse> =>
        new Promise((resolve, reject) => {
          const id = ++seq
          const timer = setTimeout(() => reject(new Error('worker rpc timeout')), 15_000)
          const onMessage = (msg: { type: string; id?: number; response?: RpcResponse }): void => {
            if (msg.type !== 'response' || msg.id !== id) return
            clearTimeout(timer)
            worker.off('message', onMessage)
            resolve(msg.response!)
          }
          worker.on('message', onMessage)
          worker.postMessage({ id, request })
        })

      const toKey = await rpc({
        op: 'referenceIdToTopoKey',
        partKey: 'part0',
        refId: ready.refId,
        occurrenceId: 'o1',
      })
      expect(toKey).toEqual({ ok: true, result: ready.key })
      expect(isPlainCloneable(toKey)).toBe(true)

      const toRef = await rpc({
        op: 'topoKeyToReferenceId',
        partKey: 'part0',
        occurrenceId: 'o1',
        key: ready.key,
      })
      expect(toRef).toEqual({ ok: true, result: ready.refId })

      const missing = await rpc({
        op: 'referenceIdToTopoKey',
        partKey: 'part0',
        refId: 'topology|face|missing',
        occurrenceId: 'o1',
      })
      expect(missing).toEqual({ ok: true, result: null })
    } finally {
      await worker.terminate()
    }
  }, 120_000)
})