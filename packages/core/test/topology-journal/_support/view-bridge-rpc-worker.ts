/**
 * Real node:worker_threads endpoint for R6.3 view-bridge RPC tests.
 *
 * The worker owns the Shape + TopoJournal + SelectorRuntime and executes the
 * production CadRuntime view-bridge entry points. The main thread only exchanges
 * plain cloneable data over postMessage.
 */
import { parentPort } from 'node:worker_threads'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import { createApiNamespace } from '../../../src/api/api-namespace'
import { asPartName, type PartName } from '../../../src/identity'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { journalOfShape } from '../../../src/topology/journal/shape-journal'
import { listLiveEntries } from '../../../src/topology/journal/overlay-journal'
import type { TopoKey } from '../../../src/topology/journal/types'
import { exportTopoKey } from '../../../src/topology/journal/role'

if (!parentPort) throw new Error('worker parentPort missing')
const port = parentPort

await initOcctWasm()
await registerOcctBrepEngine()

const runtime = new CadRuntime(
  { events: { emit: () => {} }, hostEnv: 'node' } as never,
  { cad: createApiNamespace() },
)
const executed = await runtime.execute('let part0 = cad.box(10, 20, 30)\n')
if (executed.failedAt) throw new Error(executed.failedAt.message)
const shape = executed.outputs.get(asPartName('part0'))!
const selector = runtime.buildBrepTopology(asPartName('part0'))
if (!selector) throw new Error('worker selector runtime missing')
const journal = journalOfShape(shape as unknown as object)
if (!journal || journal.noTracking) throw new Error('worker journal missing')

const face = listLiveEntries(journal, 'face').find(({ entity }) => entity.state === 'alive' && entity.ordinals.length === 1)
if (!face) throw new Error('no live face entry in worker journal')
const key: TopoKey = { kind: 'face', origin: face.origin, role: face.entity.role }
const exportedKey = exportTopoKey(key)
const listed = runtime.handleViewBridgeRpc({
  op: 'topoKeyToReferenceId',
  partKey: String(asPartName('part0') as PartName),
  occurrenceId: 'o1',
  key: exportedKey,
})
if (!listed.ok || listed.result === null) throw new Error('initial topoKeyToReferenceId failed')
port.postMessage({
  type: 'ready',
  refId: listed.result,
  key: exportedKey,
  selectorFaceRows: selector.faceReferenceByRowIndex.size,
})

port.on('message', (message: { id: number; request: unknown }) => {
  const response = runtime.handleViewBridgeRpc(message.request as never)
  port.postMessage({ type: 'response', id: message.id, response })
})