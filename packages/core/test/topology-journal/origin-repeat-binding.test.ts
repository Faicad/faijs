/**
 * R2.3 — AST root-call origin injection and identity-paired origin frames.
 *
 * Replaces the R0/R1 deviation assertions (function-body bindings always
 * no-tracking) with the original plan's accepted semantics:
 * - statement-level RHS root calls inside user function bodies receive their
 *   own root origin frame (`var:<binding>` at a stable AST binding site);
 * - repeated execution of the same binding site issues the origin once, and
 *   subsequent executions without a distinct explicit originKey are noTracking;
 * - different functions' same-named locals never steal each other's claims;
 * - an argument-position nested call stays anonymous and never consumes the
 *   outer statement's root origin;
 * - `return cad.box(...)` without an inner statement-level LHS falls back to
 *   the caller's root frame (`var:first`).
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { createBirthJournal, listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import { hasRoleSupport } from '../../src/topology/journal/support-table'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r
}

describe('repeated execution of one var: binding (R2.3)', () => {
  it('the same var: binding point issues a tracked journal once, then no-tracking', () => {
    const origin = 'var:__wave4_shared_binding__'
    const first = createBirthJournal({ origin, faces: [{ role: namedRole('top'), ordinals: [0] }] })
    const second = createBirthJournal({ origin, faces: [{ role: namedRole('top'), ordinals: [0] }] })
    expect(first.noTracking).not.toBe(true)
    expect(lookupJournal(first, 'face', origin, namedRole('top')).status).toBe('found')
    expect(second.noTracking).toBe(true)
  })

  it('function-body const b cad.box(...) issues var:b on the first call and noTracking on the second', async () => {
    const r = await run(`
function makeBox() {
  const b = cad.box(10, 10, 10)
  return b
}
const first = makeBox()
const second = makeBox()
const top = cad.topo('face', first, { type: 'named', name: 'top' })
`)
    const first = r.outputs!.get('first') as Shape
    const second = r.outputs!.get('second') as Shape
    const j1 = journalOfShape(first)!
    const j2 = journalOfShape(second)!
    expect(j1.noTracking).toBeUndefined()
    expect(j2.noTracking).toBe(true)
    expect(lookupJournal(j1, 'face', 'var:b', namedRole('top')).status).toBe('found')
    expect(listLiveEntries(j1, 'face').every((e) => e.origin === 'var:b')).toBe(true)
    const kernel = getBrepApi()!
    const handle = resolveTopoKey(r.activeValues!.get('top') as never, {
      shape: first, kernel, journal: j1,
    })
    expect(kernel.surfaceCenterOfMass(handle as never).z).toBeCloseTo(10, 3)
    expect(hasRoleSupport('box', 'face', namedRole('top'), 'occt')).toBe(true)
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

  it('two different functions with local const b both get tracked; unrelated same-origin union rebinds', async () => {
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
`)
    const a = r.outputs!.get('a') as Shape
    const c = r.outputs!.get('c') as Shape
    expect(journalOfShape(a)?.noTracking).toBeUndefined()
    expect(journalOfShape(c)?.noTracking).toBeUndefined()
    expect(lookupJournal(journalOfShape(a), 'face', 'var:b', namedRole('top')).status).toBe('found')
    expect(lookupJournal(journalOfShape(c), 'face', 'var:b', namedRole('top')).status).toBe('found')

    const union = await executeScript(`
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
const u = cad.union(a, c)
`, { includeOutputs: true })
    expect(union.failedAt?.message).toContain('E_TOPO_ORIGIN_REBIND')
  }, 120_000)

  it('anonymous nested cad.box() inside cad.fillet() stays noTracking and never consumes var:s', async () => {
    const r = await run(`
const s = cad.fillet(cad.box(10, 10, 10), { edges: 'all', radius: 1 })
const s2 = cad.box(10, 10, 10)
`)
    const s = r.outputs!.get('s') as Shape
    const s2 = r.outputs!.get('s2') as Shape
    expect(journalOfShape(s)?.noTracking).toBe(true)
    expect(journalOfShape(s2)?.noTracking).toBeUndefined()
    expect(lookupJournal(journalOfShape(s2), 'face', 'var:s2', namedRole('top')).status).toBe('found')
  }, 120_000)

  it('return cad.box(...) with no inner statement-level LHS inherits the caller root frame', async () => {
    const r = await run(`
function makeBox() {
  return cad.box(10, 10, 10)
}
const first = makeBox()
`)
    const first = r.outputs!.get('first') as Shape
    expect(journalOfShape(first)?.noTracking).toBeUndefined()
    expect(lookupJournal(journalOfShape(first), 'face', 'var:first', namedRole('top')).status).toBe('found')
    expect(brepOf(first)).toBeDefined()
  }, 120_000)
})
