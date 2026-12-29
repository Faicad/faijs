/**
 * R2.4 replacement: explicit originKey no longer exists; derived ops preserve
 * source Shape origins (birth-layer Shape object identity), never rebase by name.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'

async function run(source: string) {
  return executeScript(source, { includeOutputs: true })
}

function allOrigins(shape: Shape): Shape[] {
  const j = journalOfShape(shape)
  expect(j).toBeDefined()
  return [...new Set(['face', 'edge', 'vertex'].flatMap((kind) =>
    listLiveEntries(j!, kind as 'face' | 'edge' | 'vertex').map((e) => e.origin),
  ))]
}

describe('originKey rejection and source Shape origin inheritance', () => {
  it('translate rejects originKey', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const t = cad.translate(b, { offset: [5, 0, 0], originKey: 'placement:two' })
`)
    expect(r.failedAt).toBeDefined()
    expect(r.failedAt?.message).toContain('originKey')
  }, 120_000)

  it('translate without originKey inherits the source Shape object as origin', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const t = cad.translate(b, { offset: [5, 0, 0] })
`)
    expect(r.failedAt).toBeUndefined()
    const b = r.outputs!.get('b') as Shape
    const t = r.outputs!.get('t') as Shape
    expect(allOrigins(t)).toEqual([b])
    expect(lookupJournal(journalOfShape(t), 'face', b, namedRole('top')).status).toBe('found')
  }, 120_000)

  it('clone rejects originKey and inherits source Shape origin', async () => {
    const r1 = await run(`
const b = cad.box(10, 10, 10)
const c = cad.clone(b, { originKey: 'clone:one' })
`)
    expect(r1.failedAt).toBeDefined()
    const r = await run(`
const b = cad.box(10, 10, 10)
const c = cad.clone(b)
`)
    expect(r.failedAt).toBeUndefined()
    expect(allOrigins(r.outputs!.get('c') as Shape)).toEqual([r.outputs!.get('b')])
    expect(lookupJournal(journalOfShape(r.outputs!.get('c') as Shape), 'face', r.outputs!.get('b') as Shape, namedRole('top')).status).toBe('found')
  }, 120_000)

  it('fillet and shell reject originKey', async () => {
    const r1 = await run(`
const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: 'all', radius: 1, originKey: 'dress:fillet-1' })
`)
    expect(r1.failedAt).toBeDefined()
    const r2 = await run(`
const b = cad.box(10, 10, 10)
const sh = cad.shell(b, { openFaces: ['>Z'], thickness: 1, originKey: 'hollow:one' })
`)
    expect(r2.failedAt).toBeDefined()
  }, 120_000)

  it('originKey without namespace colon is rejected with the same originKey ban', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const t = cad.translate(b, { offset: [5, 0, 0], originKey: 'pad' })
`)
    expect(r.failedAt).toBeDefined()
    expect(r.failedAt?.message).toContain('originKey')
  }, 120_000)
})
