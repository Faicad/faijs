import { describe, expect, it, beforeEach } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { normalizeTopoKey, adjacentRole, namedRole } from '../../src/topology/journal/role'
import { assertRuntimeOriginShape, normalizeExportedOriginName } from '../../src/topology/journal/origin-validation'
import { listLiveEntries } from '../../src/topology/journal/overlay-journal'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import type { Shape } from '../../src/shape/types'
import type { TopoKey } from '../../src/topology/journal/types'
import { resetExportNameBindings } from './_support/shape-origin'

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

describe('origin-structure: runtime TopoKey.origin is always a Shape object', () => {
  it('normalizeTopoKey rejects every string, wrapped and non-Shape origin', () => {
    const role = namedRole('top')
    for (const origin of ['part0', 'var:part0', 'hole:left', 'fcstd:Pad001', { type: 'variable', name: 'part0' }, {}, [], null, 42]) {
      expect(codeOf(() => normalizeTopoKey({ kind: 'face', origin, role }))).toBe('E_TOPO_ORIGIN_INVALID')
    }
    expect(codeOf(() => normalizeTopoKey({ kind: 'face', origin: 's12', role }))).toBe('E_TOPO_ORIGIN_LEGACY')
    expect(codeOf(() => assertRuntimeOriginShape('var:part0'))).toBe('E_TOPO_ORIGIN_INVALID')
    expect(codeOf(() => assertRuntimeOriginShape('s12'))).toBe('E_TOPO_ORIGIN_LEGACY')
    expect(codeOf(() => normalizeExportedOriginName('var:part0'))).toBe('E_TOPO_ORIGIN_INVALID')
    expect(codeOf(() => normalizeExportedOriginName('s12'))).toBe('E_TOPO_ORIGIN_LEGACY')
  })

  it('cad.topo only accepts a Shape object, never an origin string or wrapper', async () => {
    for (const origin of ['pad', 'var:pad', 'hole:left', 'fcstd:Pad001', 's12']) {
      const r = await executeScript(
        `const k = cad.topo('edge', '${origin}', { type: 'named', name: 'front' })`,
        { includeOutputs: true },
      )
      expect(r.failedAt?.message).toContain(origin === 's12' ? 'E_TOPO_ORIGIN_LEGACY' : 'E_TOPO_ORIGIN_INVALID')
    }
    const ok = await executeScript(
      `const base = cad.box(10, 10, 10)\nconst k = cad.topo('edge', base, { type: 'adjacent', faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }] })`,
      { includeOutputs: true },
    )
    expect(ok.failedAt).toBeUndefined()
    const k = ok.activeValues!.get('k') as TopoKey
    expect(k.origin).toBe(ok.outputs!.get('base'))
  }, 120_000)

  it('op entrypoints reject string origins, exported string roles and explicit originKey', async () => {
    const badOrigin = await executeScript(`
const base = cad.box(20, 20, 20)
const fake = { kind: 'edge', origin: 'var:base', role: { type: 'adjacent', faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }] } }
const out = cad.fillet(base, { radius: 1, edges: [fake] })
`, { includeOutputs: true })
    expect(badOrigin.failedAt?.message).toContain('E_FILLET_BAD_EDGE_REF')

    const badRole = await executeScript(`
const base = cad.box(20, 20, 20)
const fake = { kind: 'edge', origin: 'base', role: '{"type":"adjacent","faces":[]}' }
const out = cad.fillet(base, { radius: 1, edges: [fake] })
`, { includeOutputs: true })
    expect(badRole.failedAt?.message).toMatch(/E_FILLET_BAD_EDGE_REF|E_TOPO_ROLE_INVALID/)

    let badExplicit: unknown
    try {
      await executeScript(`const base = cad.box(20, 20, 20, { originKey: 'stock:v1' })`, { includeOutputs: true })
    } catch (err) {
      badExplicit = err
    }
    expect(badExplicit).toBeDefined()
    expect(String(badExplicit)).toContain('originKey')
    const { box } = await import('../../src/api/primitives')
    expect(() => box({ width: 10, depth: 10, height: 10, originKey: 'stock:v1' } as never)).toThrowError(
      expect.objectContaining({ code: 'E_TOPO_ORIGIN_INVALID' }),
    )
  }, 120_000)

  it('a derived Shape preserves birth-layer Shape origin for inherited and newly born edges', async () => {
    const r = await executeScript(`
const part0 = cad.box(30, 40, 50)
const e = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }] })
    const part1 = cad.fillet(part0, { edges: [e], radius: 2 })
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const part0 = r.outputs!.get('part0') as Shape
    const part1 = r.outputs!.get('part1') as Shape
    const journal = journalOfShape(part1)!
    expect(journal.noTracking).toBeUndefined()
    const rim = listLiveEntries(journal, 'edge').find((entry) => entry.entity.role.type === 'fillet-rim')
    expect(rim).toBeDefined()
    expect(rim!.origin).toBe(part1)
    const parent = (rim!.entity.role as Extract<TopoKey['role'], { type: 'fillet-rim' }>).parent
    expect(parent.origin).toBe(part0)
    expect(parent.role).toEqual(adjacentRole([namedRole('front'), namedRole('left')]))
  }, 120_000)

  it('alias bindings share Shape identity but cannot be imported under the alias name', async () => {
    const alias = await executeScript(`
const part0 = cad.box(10, 10, 10)
let base = part0
const k = cad.topo('face', base, { type: 'named', name: 'top' })
const exported = cad.exportTopoKey(k)
`, { includeOutputs: true })
    expect(alias.failedAt).toBeUndefined()
    const part0 = alias.outputs!.get('part0') as Shape
    expect(alias.activeValues!.get('base')).toBe(part0)
    expect((alias.activeValues!.get('k') as TopoKey).origin).toBe(part0)
    expect((alias.activeValues!.get('exported') as { origin: string }).origin).toBe('part0')

    const rebindAlias = await executeScript(`
const part0 = cad.box(10, 10, 10)
let base = part0
const exported = cad.exportTopoKey(cad.topo('face', base, { type: 'named', name: 'top' }))
const imported = cad.importTopoKey({ kind: 'face', origin: 'base', role: exported.role })
`, { includeOutputs: true })
    expect(rebindAlias.failedAt?.message).toContain('E_TOPO_ORIGIN_UNRESOLVED')
  }, 120_000)

  it('rebinding a variable name to an unrelated Shape is rejected', async () => {
    let err: unknown
    try {
      await executeScript(`
let part0 = cad.box(10, 10, 10)
part0 = cad.sphere(5)
`, { includeOutputs: true })
    } catch (e) {
      err = e
    }
    expect(err).toBeDefined()
    expect((err as { code?: string }).code).toBe('E_ORIGIN_STATIC_REBIND')
    expect(String(err)).toContain('rebinds its topology origin')
  }, 120_000)
})
