import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { createBirthJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r
}

describe('repeated execution of one var: binding (Wave 4)', () => {
  it('the same var: binding point issues a tracked journal once, then no-tracking', () => {
    const origin = 'var:__wave4_shared_binding__'
    const first = createBirthJournal({ origin, faces: [{ role: namedRole('top'), ordinals: [0] }] })
    const second = createBirthJournal({ origin, faces: [{ role: namedRole('top'), ordinals: [0] }] })
    expect(first.noTracking).not.toBe(true)
    expect(lookupJournal(first, 'face', origin, namedRole('top')).status).toBe('found')
    expect(second.noTracking).toBe(true)
  })

  it('function-body bindings without originKey stay anonymous no-tracking on both calls', async () => {
    const r = await run(`
function makeBox() {
  const b = cad.box(10, 10, 10)
  return b
}
const first = makeBox()
const second = makeBox()
`)
    const first = r.outputs!.get('first') as Shape
    const second = r.outputs!.get('second') as Shape
    expect(journalOfShape(first)?.noTracking).toBe(true)
    expect(journalOfShape(second)?.noTracking).toBe(true)
  }, 120_000)

  it('explicit distinct originKeys on repeated calls are both issued', async () => {
    const r = await run(`
function makeBox(tag) {
  return cad.box(10, 10, 10, { originKey: tag })
}
const first = makeBox('ns:item-a')
const second = makeBox('ns:item-b')
`)
    const first = r.outputs!.get('first') as Shape
    const second = r.outputs!.get('second') as Shape
    const j1 = journalOfShape(first)!
    const j2 = journalOfShape(second)!
    expect(j1.noTracking).not.toBe(true)
    expect(j2.noTracking).not.toBe(true)
    expect([...j1.faceDeltas.keys()].every((k) => k.startsWith('ns:item-a'))).toBe(true)
    expect([...j2.faceDeltas.keys()].every((k) => k.startsWith('ns:item-b'))).toBe(true)
    const keyA = { kind: 'face' as const, origin: 'ns:item-a', role: listLiveEntries(j1, 'face')[0]!.entity.role }
    expect(lookupJournal(j1, keyA.kind, keyA.origin, keyA.role).status).toBe('found')
  }, 120_000)
})