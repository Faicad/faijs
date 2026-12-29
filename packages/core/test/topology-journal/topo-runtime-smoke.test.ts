import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, findByRole } from '../../src/topology/journal/overlay-journal'
import { namedRole, adjacentRole } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'

async function run(source: string, includeOutputs = true) {
  const r = await executeScript(source, { includeOutputs })
  if (r.failedAt) {
    const at = r.failedAt
    throw new Error(`script failed at ${at.lineNo}: ${at.message}`)
  }
  return r
}

describe('topology journal runtime integration', () => {
  it('tracks box birth roles and translates preserve the Shape object origin', async () => {
    const r = await run(`
const base = cad.box(10, 20, 30)
const moved = cad.translate(base, [5, 0, 0])
const topKey = cad.topo('face', moved, { type: 'named', name: 'top' })
`)
    const base = r.outputs!.get('base') as Shape
    const moved = r.outputs!.get('moved') as Shape
    const journal = journalOfShape(moved)
    expect(journal).toBeDefined()
    expect(journal!.noTracking).toBeUndefined()
    const top = r.activeValues!.get('topKey') as TopoKey
    expect(top.kind).toBe('face')
    expect(top.origin).toBe(base)
    expect(top.role).toEqual(namedRole('top'))
    const liveFaces = listLiveEntries(journal!, 'face')
    expect(liveFaces.length).toBe(6)
    expect(findByRole(journal!, 'edge', adjacentRole([namedRole('top'), namedRole('front')])).length).toBe(1)
  }, 120_000)

  it('supports cad.topo with Shape variable origin and rejects every string origin', async () => {
    const ok = await run(`
const b = cad.box(1, 1, 1)
const k = cad.topo('face', b, { type: 'named', name: 'bottom' })
`)
    expect((ok.activeValues!.get('k') as TopoKey).origin).toBe(ok.outputs!.get('b'))

    for (const [origin, code] of [
      ['pad', 'E_TOPO_ORIGIN_INVALID'],
      ['var:b', 'E_TOPO_ORIGIN_INVALID'],
      ['fcstd:Pad001', 'E_TOPO_ORIGIN_INVALID'],
      ['s12', 'E_TOPO_ORIGIN_LEGACY'],
    ] as const) {
      const bad = await executeScript(`const k = cad.topo('edge', '${origin}', { type: 'named', name: 'x' })`, { includeOutputs: true })
      expect(bad.failedAt?.message).toContain(code)
    }
    const badRole = await executeScript(
      `const b = cad.box(1, 1, 1)\nconst k = cad.topo('face', b, '{"type":"named","name":"top"}')`,
      { includeOutputs: true },
    )
    expect(badRole.failedAt?.message).toContain('E_TOPO_ROLE_INVALID')
  }, 120_000)

  it('fillets a durable TopoKey edge and creates a fillet-face role with Shape origin', async () => {
    const r = await run(`
const base = cad.box(10, 10, 10)
const edge = cad.topo('edge', base, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'top' }, { type: 'named', name: 'front' }],
})
const rounded = cad.fillet(base, { radius: 1, edges: [edge] })
const filletFace = cad.topo('face', rounded, { type: 'fillet-face', parent: edge })
`)
    const rounded = r.outputs!.get('rounded') as Shape
    const journal = journalOfShape(rounded)!
    expect(journal.noTracking).toBeUndefined()
    const face = r.activeValues!.get('filletFace') as TopoKey
    expect(face.origin).toBe(rounded)
    expect(face.role.type).toBe('fillet-face')
  }, 120_000)

  it('rejects explicit originKey and round-trips cad.exportTopoKey / cad.importTopoKey', async () => {
    let badErr: unknown
    try {
      await executeScript(`const explicit = cad.box(2, 2, 2, { originKey: 'stock:v1' })`, { includeOutputs: true })
    } catch (err) {
      badErr = err
    }
    expect(badErr).toBeDefined()
    expect(String(badErr)).toContain('originKey')

    const r = await run(`
const base = cad.box(2, 2, 2)
const k = cad.topo('face', base, { type: 'named', name: 'top' })
const exported = cad.exportTopoKey(k)
const reimported = cad.importTopoKey(exported)
`)
    const base = r.outputs!.get('base') as Shape
    const exported = r.activeValues!.get('exported') as { kind: string; origin: string; role: string }
    const reimported = r.activeValues!.get('reimported') as TopoKey
    expect(exported.origin).toBe('base')
    expect(reimported.origin).toBe(base)
    expect(reimported).toEqual(r.activeValues!.get('k'))
  }, 120_000)

  it('propagates journals through boolean union with xsect/ambiguity semantics', async () => {
    const r = await run(`
const a = cad.box(10, 10, 10)
const b = cad.translate(cad.box(10, 10, 10), [5, 0, 0])
const u = cad.union(a, b)
`)
    const u = r.outputs!.get('u') as Shape
    const journal = journalOfShape(u)!
    expect(journal).toBeDefined()
    expect(journal.noTracking).toBeUndefined()
    expect(listLiveEntries(journal, 'face').length).toBeGreaterThan(0)
  }, 120_000)

  it('R3.3 attaches exact definition-slot journals to linearPattern results', async () => {
    const r = await run(`
const b = cad.box(5, 5, 5)
const p = cad.linearPattern(b, [10, 0, 0], 3, 20)
`)
    expect(r.failedAt).toBeUndefined()
    const p = r.outputs!.get('p') as Shape
    const journal = journalOfShape(p)!
    expect(journal.noTracking).toBeUndefined()
    expect(journal.lastOp?.op).toBe('linearPattern')
    expect(listLiveEntries(journal, 'face').length).toBeGreaterThan(0)
    const r2 = await executeScript(`
const b = cad.box(5, 5, 5)
const p = cad.linearPattern(b, [10, 0, 0], 3, 20)
const k = cad.topo('face', p, {
  type: 'instance',
  base: { type: 'named', name: 'top' },
  index: 0,
})
`)
    expect(r2.failedAt?.message).toBeUndefined()
  }, 120_000)
})
