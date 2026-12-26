import { describe, expect, it } from 'vitest'
import {
  namedRole,
  adjacentRole,
  xsectRole,
  filletFaceRole,
  filletRimRole,
  incidentRole,
  normalizeRole,
  encodeRole,
  decodeRole,
  exportTopoKey,
  importTopoKey,
  mapRoleOrigin,
  roleIndexKey,
} from '../../src/topology/journal/role'
import {
  renameOriginInRefs,
  renameOriginInExportedRefs,
  renameOriginInSource,
  assertValidOriginKey,
} from '../../src/topology/journal/origin'
import type { Role, TopoKey } from '../../src/topology/journal/types'
import { failTopo } from '../../src/topology/journal/types'

function expectTopoError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (err) {
    expect((err as { code?: string }).code).toBe(code)
    return
  }
  throw new Error(`expected ${code}`)
}

describe('structured Role normalization and encoding', () => {
  it('normalizes idempotently and ignores object literal key order', () => {
    const a: Role = { type: 'named', name: 'top' }
    expect(normalizeRole(a)).toEqual(a)
    expect(normalizeRole(normalizeRole(a))).toEqual(normalizeRole(a))

    const r1 = { type: 'adjacent', faces: [namedRole('front'), namedRole('bottom')] } as Role
    const r2 = { faces: [{ name: 'front', type: 'named' }, { name: 'bottom', type: 'named' }], type: 'adjacent' } as Role
    expect(roleIndexKey(r1)).toBe(roleIndexKey(r2))
    expect(encodeRole(r1)).toBe(encodeRole(r2))
    const norm = normalizeRole(r1, 'edge') as unknown as { faces: Array<{ name: string }> }
    expect(norm.faces.map((f) => f.name)).toEqual(['bottom', 'front'])
  })

  it('sorts/deduplicates xsect, incident and adjacent children', () => {
    const fTop: TopoKey = { kind: 'face', origin: 'var:a', role: namedRole('top') }
    const fFront: TopoKey = { kind: 'face', origin: 'var:b', role: namedRole('front') }
    const x1 = xsectRole(fTop, fFront)
    expect(roleIndexKey(x1)).toBe(roleIndexKey(xsectRole(fFront, fTop)))
    expect(roleIndexKey(x1)).toBe(roleIndexKey(xsectRole(fTop, fFront)))
    expectTopoError(() => xsectRole(fTop, fTop), 'E_TOPO_ROLE_INVALID')

    const e1: TopoKey = { kind: 'edge', origin: 'var:a', role: namedRole('e1') }
    const e2: TopoKey = { kind: 'edge', origin: 'var:a', role: namedRole('e2') }
    expect(roleIndexKey(incidentRole([e2, e1, e1]))).toBe(roleIndexKey(incidentRole([e1, e2])))
    expect(roleIndexKey(adjacentRole([namedRole('top'), namedRole('top'), namedRole('front')]))).toBe(
      roleIndexKey(adjacentRole([namedRole('top'), namedRole('front')])),
    )
  })

  it('rejects invalid role structures with E_TOPO_ROLE_INVALID', () => {
    expectTopoError(() => normalizeRole({ type: 'indexed', base: 'wall', index: -1 } as Role), 'E_TOPO_ROLE_INVALID')
    expectTopoError(() => normalizeRole({ type: 'indexed', base: 'wall', index: 1.5 } as Role), 'E_TOPO_ROLE_INVALID')
    expectTopoError(() => normalizeRole('top' as unknown as Role), 'E_TOPO_ROLE_INVALID')
    expectTopoError(() => normalizeRole({ type: 'nope' } as unknown as Role), 'E_TOPO_ROLE_INVALID')
    expect(
      () => normalizeRole(filletFaceRole({ kind: 'edge', origin: 'var:a', role: namedRole('top') }) as Role, 'edge'),
      'E_TOPO_ROLE_INVALID',
    )
  })

  it('enforces MAX_ROLE_DEPTH=64', () => {
    let role: unknown = namedRole('leaf')
    for (let i = 0; i < 70; i++) role = { type: 'instance', base: role, index: i % 3 }
    expectTopoError(() => normalizeRole(role as Role), 'E_TOPO_ROLE_INVALID')
  })

  it('encodes/deep nested fillet-rim linearly and round-trips', () => {
    let role: Role = namedRole('edge')
    for (let i = 0; i < 20; i++) {
      const parent: TopoKey = { kind: 'edge', origin: 'var:pad', role }
      role = filletRimRole(parent, i % 2 === 0 ? 'a' : 'b')
    }
    const encoded = encodeRole(role)
    // Linear growth: even with nested TopoKey objects, no exponential JSON-escaping.
    expect(encoded.length).toBeLessThan(12000)
    expect(decodeRole(encoded)).toEqual(role)
  })

  it('encodes fillet-face and fillet-rim roles without kind prefix duplicates', () => {
    const parent: TopoKey = { kind: 'edge', origin: 'var:pad', role: adjacentRole([namedRole('top'), namedRole('front')]) }
    const face = filletFaceRole(parent)
    expect(face.type).toBe('fillet-face')
    expect(JSON.stringify(face)).not.toContain('"type":"edge"')
    const rim = filletRimRole(parent, 'rim')
    expect(rim.type).toBe('fillet-rim')
  })
})

describe('origin rules and renaming', () => {
  it('validates originKey format', () => {
    expect(() => assertValidOriginKey('pad:base')).not.toThrow()
    expect(() => assertValidOriginKey('my-key:v1.2_a')).not.toThrow()
    expectTopoError(() => assertValidOriginKey('pad'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => assertValidOriginKey('var:pad'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => assertValidOriginKey('stmt:s1'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => assertValidOriginKey('1bad:x'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => assertValidOriginKey(`bad:${'x'.repeat(200)}`), 'E_TOPO_ORIGIN_INVALID')
  })

  it('imports legacy statement refs as E_TOPO_ORIGIN_LEGACY', () => {
    expectTopoError(
      () => importTopoKey({ kind: 'face', origin: 's12', role: JSON.stringify({ type: 'named', name: 'top' }) }),
      'E_TOPO_ORIGIN_LEGACY',
    )
  })

  it('maps nested origins only for matching target and does not mutate input', () => {
    const parent: TopoKey = { kind: 'edge', origin: 'var:pad', role: namedRole('e1') }
    const role = filletFaceRole(parent)
    const mapped = mapRoleOrigin(role, (o) => (o === 'var:pad' ? 'var:base' : o))
    expect(JSON.stringify(mapped)).toContain('var:base')
    expect(JSON.stringify(role)).toContain('var:pad')
  })

  it('renames runtime refs and exported refs recursively', () => {
    const edgeKey: TopoKey = {
      kind: 'edge',
      origin: 'var:pad',
      role: adjacentRole([namedRole('top'), namedRole('front')]),
    }
    const faceKey: TopoKey = {
      kind: 'face',
      origin: 'var:pad',
      role: filletFaceRole(edgeKey),
    }
    const refs = [faceKey, { kind: 'face', origin: 'pad:custom', role: namedRole('top') } as TopoKey]
    const out = renameOriginInRefs(refs, 'pad', 'base')
    expect(out[0]!.origin).toBe('var:base')
    expect(JSON.stringify(out[0]!.role)).toContain('var:base')
    expect(out[1]!.origin).toBe('pad:custom')
    expect(refs[0]!.origin).toBe('var:pad')

    const exported = [exportTopoKey(faceKey)]
    const renamed = renameOriginInExportedRefs(exported, 'pad', 'base')
    expect(renamed[0]!.origin).toBe('var:base')
    expect(JSON.stringify(renamed[0])).not.toContain('var:pad')
    expect(exported[0]!.origin).toBe('var:pad')
  })

  it('renames source identifiers with scope awareness without touching properties/strings', () => {
    const src = `
const pad = cad.box(1, 1, 1)
const key = cad.topo('face', pad, { type: 'named', name: 'top' })
const label = 'pad'
const obj = { pad: 1 }
const val = obj.pad
function f(pad) { return pad }
const usePad = f(2)
`
    const out = renameOriginInSource(src, 'pad', 'base')
    expect(out).toContain('const base = cad.box(1, 1, 1)')
    expect(out).toContain("cad.topo('face', base,")
    expect(out).toContain("const label = 'pad'")
    expect(out).toContain('const obj = { pad: 1 }')
    expect(out).toContain('const val = obj.pad')
    expect(out).toContain('function f(pad) { return pad }')
  })
})

describe('noTracking errors', () => {
  it('failTopo carries code', () => {
    expectTopoError(() => failTopo('E_TOPO_NO_ROLE_TABLE', 'not tracked (no-tracking)'), 'E_TOPO_NO_ROLE_TABLE')
  })
})