import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { isTopoRef } from '../../src/topology/naming/ref-params'
import { resolveTopoRef } from '../../src/topology/naming/resolver'
import { captureTopoRef } from '../../src/topology/naming/capture-topo-ref'
import { buildPartNaming } from '../../src/topology/naming/build-naming'
import { migrateLegacyRefs } from '../../src/topology/naming/migrate'
import { evolutionOf } from '../../src/topology/evolution-query'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { namedRole, indexedRole, adjacentRole } from '../../src/topology/journal/role'
import { getSlot } from '../../src/shape'
import { fakeOriginShape } from './_support/shape-origin'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r
}

describe('R4 hard-cut runtime topology key contract', () => {
  it('isTopoRef and resolver only accept runtime TopoKey objects with Shape origins', () => {
    const a = fakeOriginShape('top')
    const key = { kind: 'face', origin: a, role: namedRole('top') } as const
    expect(isTopoRef(key)).toBe(true)
    expect(isTopoRef({ kind: 'face', origin: 'var:a', role: namedRole('top') })).toBe(false)
    expect(isTopoRef({ kind: 'face', origin: a, role: 'top', hint: { kind: 'face' } })).toBe(false)
    expect(isTopoRef({ kind: 'face', origin: a, role: 'top' })).toBe(false)
    expect(isTopoRef({ kind: 'edge', origin: a, faces: [], hint: { kind: 'edge' } })).toBe(false)
    let err: unknown
    try { resolveTopoRef({ kind: 'face', origin: 'var:a', role: 'top', hint: { kind: 'face' } } as never, { kernel: null, faces: [] }) } catch (e) { err = e }
    expect((err as { code?: string }).code).toBe('E_TOPO_ROLE_INVALID')
  })

  it('captureTopoRef returns topoKey directly and rejects null rows', () => {
    const key = { kind: 'face', origin: fakeOriginShape('top'), role: namedRole('top') } as const
    expect(captureTopoRef({ topoKey: key, hint: { kind: 'face' } })).toBe(key)
    let err2: unknown
    try { captureTopoRef({ topoKey: null, hint: { kind: 'edge' } }) } catch (e) { err2 = e }
    expect((err2 as { code?: string }).code).toBe('E_TOPO_NOT_FOUND')
  })

  it('buildPartNaming emits only { topoKey, hint } rows with required vertexNaming', async () => {
    const r = await run('const a = cad.box(10, 10, 10)\n')
    const a = r.activeValues!.get('a') as Shape
    const naming = buildPartNaming({ source: 'brep', partName: 'a' as never, faces: [{ surfaceType: 'plane' }], edges: [{}], journal: journalOfShape(a as object) })
    expect(Object.keys(naming.faceNaming[0]!).sort()).toEqual(['hint', 'topoKey'])
    expect(Object.keys(naming.edgeNaming[0]!).sort()).toEqual(['hint', 'topoKey'])
    expect(Array.isArray(naming.vertexNaming)).toBe(true)
    expect('origin' in naming.faceNaming[0]!).toBe(false)
    expect('role' in naming.faceNaming[0]!).toBe(false)
  })

  it('cad.evolution truth comes from journal lastOp.snapshot and ignores tampered slot.evolution', async () => {
    const r = await run(`
const a = cad.box(10, 10, 10)
const b = cad.fillet(a, { radius: 1, edges: ['>Z'] })
const { positive } = cad.splitByPlane(a, { point: [5, 0, 0], normal: [1, 0, 0] })
`)
    const b = r.activeValues!.get('b') as Shape
    const positive = r.activeValues!.get('positive') as Shape
    const evo = evolutionOf(b)
    expect(journalOfShape(b)?.lastOp?.op).toBe('fillet')
    expect(journalOfShape(b)?.lastOp?.snapshot?.op).toBe('fillet')
    expect(evo.op).toBe('fillet')
    expect(evo.coverage).toBe('exact')
    for (const rec of evo.records) {
      for (const ref of [...rec.from, ...rec.to]) {
        expect(typeof ref.role).toBe('object')
        expect('hint' in (ref as object)).toBe(false)
      }
    }
    const slot = getSlot(b as object) as { evolution?: unknown } | undefined
    if (slot) slot.evolution = { op: 'tampered' }
    expect(evolutionOf(b).op).toBe('fillet')
    expect(evolutionOf(positive).op).toBeNull()
    expect(evolutionOf(positive).coverage).toBe('none')
  }, 120_000)

  it('migrateLegacyRefs applies strict role whitelist and strict sN AST rules', () => {
    const src = `const a = cad.box(10, 10, 10)
const x = 123
const b = cad.box(1, 1, 1); const c = cad.box(1, 1, 1)
cad.box(1, 1, 1)
`
    const res = migrateLegacyRefs([
      { kind: 'face', origin: 's1', role: 'top' },
      { kind: 'face', origin: 's1', role: 'wall:3' },
      { kind: 'face', origin: 's1', role: 'wall:03' },
      { kind: 'face', origin: 's1', role: 'face_3' },
      { kind: 'face', origin: 's1', role: 'gen:0' },
      { kind: 'face', origin: 's1', role: 'hole:1' },
      { kind: 'face', origin: 's1', role: 'edge:bottom~front' },
      { kind: 'face', origin: 's2', role: 'top' },
      { kind: 'face', origin: 's3', role: 'top' },
      { kind: 'face', origin: 's4', role: 'top' },
      { kind: 'face', origin: 's5', role: 'top' },
      { kind: 'edge', faces: [{ origin: 'part0', role: 'top' }, { origin: 'part0', role: 'front' }] },
    ], src, { partNameToOrigin: new Map([['a', fakeOriginShape('top')], ['part0', fakeOriginShape('top')]]), roleMap: new Map([['top', namedRole('top')], ['front', namedRole('front')]]) })
    expect(res.migrated).toHaveLength(3)
    expect(res.migrated[0]).toEqual({ kind: 'face', origin: expect.any(Object), role: namedRole('top') })
    expect(res.migrated[1]).toEqual({ kind: 'face', origin: expect.any(Object), role: indexedRole('wall', 3) })
    expect(res.migrated[2]).toEqual({ kind: 'edge', origin: expect.any(Object), role: adjacentRole([namedRole('top'), namedRole('front')]) })
    expect(res.migrated[0]!.origin).toBe(res.migrated[1]!.origin)
    expect(res.migrated[2]!.origin).not.toBe(res.migrated[0]!.origin)
    expect(res.unmigrated).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10])
  })
})
