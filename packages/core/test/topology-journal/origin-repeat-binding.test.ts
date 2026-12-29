/**
 * Root variable bindings (R2.3 replacement): each script execution produces
 * fresh Shape objects keyed by their own object identity; variable names are
 * export-boundary metadata only and never serve as runtime origin identity.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import { hasRoleSupport } from '../../src/topology/journal/support-table'
import { shapeVariableNameOf } from '../../src/topology/journal/origin'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r
}

describe('root Shape variable bindings', () => {
  it('repeated calls of one function produce distinct Shape objects, each with its own live birth journal', async () => {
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
    expect(first).not.toBe(second)
    expect(j1.noTracking).toBeUndefined()
    expect(j2.noTracking).toBeUndefined()
    expect(lookupJournal(j1, 'face', first, namedRole('top')).status).toBe('found')
    expect(lookupJournal(j2, 'face', second, namedRole('top')).status).toBe('found')
    expect(listLiveEntries(j1, 'face').every((e) => e.origin === first)).toBe(true)
    expect(listLiveEntries(j2, 'face').every((e) => e.origin === second)).toBe(true)
    const kernel = getBrepApi()!
    const handle = resolveTopoKey(r.activeValues!.get('top') as never, {
      shape: first, kernel, journal: j1,
    })
    expect(kernel.surfaceCenterOfMass(handle as never).z).toBeCloseTo(10, 3)
    expect(hasRoleSupport('box', 'face', namedRole('top'), 'occt')).toBe(true)
  }, 120_000)

  it('explicit originKey is rejected by static key check and by the op runtime boundary', async () => {
    let staticErr: unknown
    try {
      await executeScript(`
const a = cad.box(10, 10, 10, { originKey: 'ns:item-a' })
`, { includeOutputs: true })
    } catch (err) {
      staticErr = err
    }
    expect(staticErr).toBeDefined()
    expect(String(staticErr)).toContain('originKey')
    const { box } = await import('../../src/api/primitives')
    expect(() => box({ width: 10, depth: 10, height: 10, originKey: 'ns:item-a' } as never)).toThrowError(
      expect.objectContaining({ code: 'E_TOPO_ORIGIN_INVALID' }),
    )
  }, 120_000)

  it('two different functions with local const b both get tracked, and their union propagates both origins', async () => {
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
const u = cad.union(a, c)
`)
    const a = r.outputs!.get('a') as Shape
    const c = r.outputs!.get('c') as Shape
    expect(journalOfShape(a)?.noTracking).toBeUndefined()
    expect(journalOfShape(c)?.noTracking).toBeUndefined()
    expect(lookupJournal(journalOfShape(a), 'face', a, namedRole('top')).status).toBe('found')
    expect(lookupJournal(journalOfShape(c), 'face', c, namedRole('top')).status).toBe('found')
    const u = r.outputs!.get('u') as Shape
    expect(journalOfShape(u)?.noTracking).not.toBe(true)
  }, 120_000)

  it('anonymous nested cad.box() inside cad.fillet() stays noTracking', async () => {
    const r = await run(`
const s = cad.fillet(cad.box(10, 10, 10), { edges: 'all', radius: 1 })
const s2 = cad.box(10, 10, 10)
`)
    const s = r.outputs!.get('s') as Shape
    const s2 = r.outputs!.get('s2') as Shape
    expect(journalOfShape(s)?.noTracking).toBe(true)
    expect(journalOfShape(s2)?.noTracking).toBeUndefined()
    expect(lookupJournal(journalOfShape(s2), 'face', s2, namedRole('top')).status).toBe('found')
  }, 120_000)

  it('return cad.box(...) with no inner statement-level LHS keeps the caller root binding', async () => {
    const r = await run(`
function makeBox() {
  return cad.box(10, 10, 10)
}
const first = makeBox()
`)
    const first = r.outputs!.get('first') as Shape
    expect(journalOfShape(first)?.noTracking).toBeUndefined()
    expect(shapeVariableNameOf(first)).toBe('first')
    expect(lookupJournal(journalOfShape(first), 'face', first, namedRole('top')).status).toBe('found')
    expect(brepOf(first)).toBeDefined()
  }, 120_000)
})
