/**
 * R2.4 — explicit originKey schema acceptance and rebaseJournalOrigin wiring.
 *
 * Inherited ops (translate/rotate/scale/clone/copy/…, dressup and shell) keep
 * source origins when no originKey is passed, and rebase every origin (keys,
 * nested Role trees, tombstones) to the explicit originKey when it is passed.
 * Unrelated lineages reusing one originKey fail with E_TOPO_ORIGIN_REBIND.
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

function allOrigins(shape: Shape): string[] {
  const j = journalOfShape(shape)
  expect(j).toBeDefined()
  return [...new Set(['face', 'edge', 'vertex'].flatMap((kind) =>
    listLiveEntries(j!, kind as 'face' | 'edge' | 'vertex').map((e) => e.origin),
  ))]
}

function nestedRoleMentionsVar(origin: string, shape: Shape): boolean {
  const j = journalOfShape(shape)!
  return ['face', 'edge', 'vertex'].some((kind) =>
    listLiveEntries(j, kind as 'face' | 'edge' | 'vertex')
      .filter((e) => e.origin === origin)
      .some((e) => JSON.stringify(e.entity.role).includes('var:')),
  )
}

describe('R2.4 explicit originKey rebase', () => {
  it('translate with originKey rebases all origins and nested role trees without var: residue', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const t = cad.translate(b, { offset: [5, 0, 0], originKey: 'placement:two' })
`)
    expect(r.failedAt).toBeUndefined()
    const t = r.outputs!.get('t') as Shape
    expect(allOrigins(t)).toEqual(['placement:two'])
    expect(nestedRoleMentionsVar('placement:two', t)).toBe(false)
    expect(lookupJournal(journalOfShape(t), 'face', 'placement:two', namedRole('top')).status).toBe('found')
  }, 120_000)

  it('translate without originKey inherits source var: origin', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const t = cad.translate(b, { offset: [5, 0, 0] })
`)
    expect(r.failedAt).toBeUndefined()
    expect(allOrigins(r.outputs!.get('t') as Shape)).toEqual(['var:b'])
  }, 120_000)

  it('clone with originKey rebases without wrapping roles in an instance', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const c = cad.clone(b, { originKey: 'clone:one' })
`)
    expect(r.failedAt).toBeUndefined()
    const c = r.outputs!.get('c') as Shape
    expect(allOrigins(c)).toEqual(['clone:one'])
    const top = lookupJournal(journalOfShape(c), 'face', 'clone:one', namedRole('top'))
    expect(top.status).toBe('found')
    if (top.status === 'found') expect(top.entity.role.type).toBe('named')
  }, 120_000)

  it('fillet with originKey rebases inherited and generated roles together', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: 'all', radius: 1, originKey: 'dress:fillet-1' })
`)
    expect(r.failedAt).toBeUndefined()
    const f = r.outputs!.get('f') as Shape
    expect(allOrigins(f)).toEqual(['dress:fillet-1'])
    expect(nestedRoleMentionsVar('dress:fillet-1', f)).toBe(false)
  }, 120_000)

  it('shell with originKey rebases inherited face origins', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const sh = cad.shell(b, { openFaces: ['>Z'], thickness: 1, originKey: 'hollow:one' })
`)
    expect(r.failedAt).toBeUndefined()
    expect(allOrigins(r.outputs!.get('sh') as Shape)).toEqual(['hollow:one'])
  }, 120_000)

  it('reusing one originKey across unrelated lineages throws E_TOPO_ORIGIN_REBIND', async () => {
    const r = await run(`
function makeA() {
  const b = cad.box(10, 10, 10)
  return b
}
function makeB() {
  const b = cad.box(20, 10, 10)
  return b
}
const a = makeA()
const c = makeB()
const t1 = cad.translate(a, { offset: [1, 0, 0], originKey: 'fixed:one' })
const t2 = cad.translate(c, { offset: [1, 0, 0], originKey: 'fixed:one' })
`)
    expect(r.failedAt?.message).toContain('E_TOPO_ORIGIN_REBIND')
  }, 120_000)

  it('originKey without namespace colon is rejected with E_TOPO_ORIGIN_INVALID', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const t = cad.translate(b, { offset: [5, 0, 0], originKey: 'pad' })
`)
    expect(r.failedAt?.message).toContain('E_TOPO_ORIGIN_INVALID')
  }, 120_000)
})
