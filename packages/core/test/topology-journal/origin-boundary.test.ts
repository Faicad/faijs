import { describe, expect, it, beforeEach } from 'vitest'
import { decodeRole, encodeRole, exportTopoKey, importTopoKey, filletRimRole, namedRole } from '../../src/topology/journal/role'
import { getRuntimeState, shapeIdentityId } from '../../src/runtime-state'
import { setJournalOfShape } from '../../src/topology/journal/shape-journal'
import { createNoTrackingJournal } from '../../src/topology/journal/overlay-journal'
import type { TopoKey } from '../../src/topology/journal/types'
import { fakeOriginShape, makeOrigins, resetExportNameBindings } from './_support/shape-origin'

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err) return String((err as { code: unknown }).code)
    throw err
  }
}

beforeEach(() => resetExportNameBindings())

describe('origin-boundary: strings only exist in ExportedTopoKey', () => {
  it('round-trips a runtime TopoKey through ExportedTopoKey JSON with object identity', () => {
    const { part0 } = makeOrigins('part0')
    const key: TopoKey = { kind: 'face', origin: part0!, role: namedRole('top') }
    const exported = exportTopoKey(key)
    expect(exported).toEqual({
      kind: 'face',
      origin: 'part0',
      role: JSON.stringify(namedRole('top')),
    })
    expect(JSON.parse(JSON.stringify(exported))).toEqual(exported)

    const resolver = (name: string) => (name === 'part0' ? part0 : undefined)
    const imported = importTopoKey(exported, resolver)
    expect(imported.origin).toBe(part0)
    expect(imported).toEqual(key)
  })

  it('converts nested fillet-rim parent origins on both sides of the boundary', () => {
    const { pad } = makeOrigins('pad')
    const parent: TopoKey = { kind: 'edge', origin: pad!, role: namedRole('e1') }
    const rim: TopoKey = { kind: 'edge', origin: pad!, role: filletRimRole(parent, 'a') }
    const exported = exportTopoKey(rim)
    expect(exported.origin).toBe('pad')
    expect(JSON.parse(exported.role)).toMatchObject({
      type: 'fillet-rim',
      parent: { origin: 'pad', role: { type: 'named', name: 'e1' } },
    })
    const imported = importTopoKey(exported, (name) => (name === 'pad' ? pad : undefined))
    expect(imported.origin).toBe(pad)
    expect((imported.role as Extract<TopoKey['role'], { type: 'fillet-rim' }>).parent.origin).toBe(pad)
  })

  it('throws E_TOPO_ORIGIN_UNBOUND when a Shape has no registered export name', () => {
    const anonymous = fakeOriginShape('top')
    const key: TopoKey = { kind: 'face', origin: anonymous, role: namedRole('top') }
    expect(codeOf(() => exportTopoKey(key))).toBe('E_TOPO_ORIGIN_UNBOUND')
  })

  it('throws E_TOPO_ORIGIN_AMBIGUOUS when a Shape breaks the single-name invariant', () => {
    const { part0 } = makeOrigins('part0')
    const slot = getRuntimeState().slots.get(part0!)!
    slot.exportNames = new Set(['part0', 'alias'])
    expect(codeOf(() => exportTopoKey({ kind: 'face', origin: part0!, role: namedRole('top') }))).toBe('E_TOPO_ORIGIN_AMBIGUOUS')
  })

  it('rejects runtime TopoKeys, illegal names and unresolved resolvers at import', () => {
    const { part0 } = makeOrigins('part0')
    const runtimeKey: TopoKey = { kind: 'face', origin: part0!, role: namedRole('top') }
    const exported = exportTopoKey(runtimeKey)
    const resolver = (name: string) => (name === 'part0' ? part0 : undefined)

    expect(codeOf(() => importTopoKey(runtimeKey as never, resolver))).toBe('E_TOPO_ORIGIN_INVALID')
    expect(codeOf(() => importTopoKey({ ...exported, role: runtimeKey.role } as never, resolver))).toBe('E_TOPO_ROLE_INVALID')
    for (const badName of ['', 'var:part0', 'hole:left', 'fcstd:Pad001', '1bad', 'a b']) {
      expect(codeOf(() => importTopoKey({ ...exported, origin: badName }, resolver))).toBe('E_TOPO_ORIGIN_INVALID')
    }
    expect(codeOf(() => importTopoKey({ ...exported, origin: 's12' }, resolver))).toBe('E_TOPO_ORIGIN_LEGACY')

    const noResolver = (_name: string) => undefined
    expect(codeOf(() => importTopoKey(exported, noResolver))).toBe('E_TOPO_ORIGIN_UNRESOLVED')
    expect(codeOf(() => importTopoKey({ ...exported, origin: 'alias' }, resolver))).toBe('E_TOPO_ORIGIN_UNRESOLVED')
    expect(codeOf(() => importTopoKey(exported, () => ({ not: 'a Shape' }) as never))).toBe('E_TOPO_ORIGIN_UNRESOLVED')

    const untracked = fakeOriginShape('top')
    setJournalOfShape(untracked, createNoTrackingJournal())
    expect(codeOf(() => importTopoKey(exported, () => untracked))).toBe('E_TOPO_ORIGIN_UNRESOLVED')
  })

  it('encodes/decodes nested roles with explicit converters and stable Shape identity ids', () => {
    const { part0 } = makeOrigins('part0')
    const role = filletRimRole({ kind: 'edge', origin: part0!, role: namedRole('e1') }, 'a')
    const encoded = encodeRole(role, () => 'part0')
    expect(JSON.parse(encoded)).toMatchObject({ type: 'fillet-rim', parent: { origin: 'part0' } })
    expect(decodeRole(encoded, () => part0)).toEqual(role)
    expect(shapeIdentityId(part0!)).toBe(shapeIdentityId(part0!))
    expect(shapeIdentityId(part0!)).not.toBe(shapeIdentityId(fakeOriginShape('other')))
  })
})
