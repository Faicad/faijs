import { describe, expect, it, beforeEach } from 'vitest'
import {
  namedRole,
  adjacentRole,
  xsectRole,
  filletFaceRole,
  filletRimRole,
  incidentRole,
  normalizeRole,
  exportTopoKey,
  importTopoKey,
  mapRoleOrigin,
  roleIndexKey,
} from '../../src/topology/journal/role'
import {
  renameOriginInExportedRefs,
  renameOriginInSource,
  normalizeExportedOriginName,
  assertRuntimeOriginShape,
} from '../../src/topology/journal/origin'
import type { Role, TopoKey } from '../../src/topology/journal/types'
import { failTopo } from '../../src/topology/journal/types'
import {
  fakeOriginShape,
  makeOrigins,
  resetExportNameBindings,
  resolverOf,
  encodeRoleForTest,
  decodeRoleForTest,
} from './_support/shape-origin'

function expectTopoError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (err) {
    expect((err as { code?: string }).code).toBe(code)
    return
  }
  throw new Error(`expected ${code}`)
}

beforeEach(() => resetExportNameBindings())

describe('structured Role normalization and encoding', () => {
  it('normalizes idempotently and ignores object literal key order', () => {
    const a: Role = { type: 'named', name: 'top' }
    expect(normalizeRole(a)).toEqual(a)
    expect(normalizeRole(normalizeRole(a))).toEqual(normalizeRole(a))

    const r1 = { type: 'adjacent', faces: [namedRole('front'), namedRole('bottom')] } as Role
    const r2 = { faces: [{ name: 'front', type: 'named' }, { name: 'bottom', type: 'named' }], type: 'adjacent' } as Role
    expect(roleIndexKey(r1)).toBe(roleIndexKey(r2))
    expect(encodeRoleForTest(r1)).toBe(encodeRoleForTest(r2))
    const norm = normalizeRole(r1, 'edge') as unknown as { faces: Array<{ name: string }> }
    expect(norm.faces.map((f) => f.name)).toEqual(['bottom', 'front'])
  })

  it('sorts/deduplicates xsect, incident and adjacent children', () => {
    const { a, b } = makeOrigins('a', 'b')
    const fTop: TopoKey = { kind: 'face', origin: a, role: namedRole('top') }
    const fFront: TopoKey = { kind: 'face', origin: b, role: namedRole('front') }
    const x1 = xsectRole(fTop, fFront)
    expect(roleIndexKey(x1)).toBe(roleIndexKey(xsectRole(fFront, fTop)))
    expect(roleIndexKey(x1)).toBe(roleIndexKey(xsectRole(fTop, fFront)))
    expectTopoError(() => xsectRole(fTop, fTop), 'E_TOPO_ROLE_INVALID')

    const e1: TopoKey = { kind: 'edge', origin: a, role: namedRole('e1') }
    const e2: TopoKey = { kind: 'edge', origin: a, role: namedRole('e2') }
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
      () => normalizeRole(filletFaceRole({ kind: 'edge', origin: fakeOriginShape(), role: namedRole('top') }) as Role, 'edge'),
      'E_TOPO_ROLE_INVALID',
    )
  })

  it('enforces MAX_ROLE_DEPTH=64', () => {
    let role: unknown = namedRole('leaf')
    for (let i = 0; i < 70; i++) role = { type: 'instance', base: role, index: i % 3 }
    expectTopoError(() => normalizeRole(role as Role), 'E_TOPO_ROLE_INVALID')
  })

  it('encodes/deep nested fillet-rim linearly and round-trips', () => {
    const origins = makeOrigins('pad')
    let role: Role = namedRole('edge')
    for (let i = 0; i < 20; i++) {
      const parent: TopoKey = { kind: 'edge', origin: origins.pad!, role }
      role = filletRimRole(parent, i % 2 === 0 ? 'a' : 'b')
    }
    const encoded = encodeRoleForTest(role, origins)
    // Linear growth: even with nested TopoKey objects, no exponential JSON-escaping.
    expect(encoded.length).toBeLessThan(12000)
    expect(decodeRoleForTest(encoded, origins)).toEqual(role)
  })

  it('encodes fillet-face and fillet-rim roles without kind prefix duplicates', () => {
    const parent: TopoKey = { kind: 'edge', origin: fakeOriginShape(), role: adjacentRole([namedRole('top'), namedRole('front')]) }
    const face = filletFaceRole(parent)
    expect(face.type).toBe('fillet-face')
    expect(JSON.stringify(face)).not.toContain('"type":"edge"')
    const rim = filletRimRole(parent, 'rim')
    expect(rim.type).toBe('fillet-rim')
  })
})

describe('origin rules and renaming', () => {
  it('validates export-boundary variable names and runtime Shape origins', () => {
    expect(() => normalizeExportedOriginName('pad')).not.toThrow()
    expect(() => normalizeExportedOriginName('my_key.v1'.replace('.', '_'))).not.toThrow()
    expectTopoError(() => normalizeExportedOriginName('var:pad'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => normalizeExportedOriginName('stmt:s1'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => normalizeExportedOriginName('fcstd:Pad001'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => normalizeExportedOriginName('1bad'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => normalizeExportedOriginName('bad\u0001key'), 'E_TOPO_ORIGIN_INVALID')
    expectTopoError(() => normalizeExportedOriginName('s12'), 'E_TOPO_ORIGIN_LEGACY')

    expect(() => assertRuntimeOriginShape(fakeOriginShape())).not.toThrow()
    for (const bad of ['pad', 'var:pad', 'stmt:s1', 'fcstd:Pad001', { type: 'variable', name: 'pad' }, {}, [], null]) {
      expectTopoError(() => assertRuntimeOriginShape(bad), 'E_TOPO_ORIGIN_INVALID')
    }
    expectTopoError(() => assertRuntimeOriginShape('s12'), 'E_TOPO_ORIGIN_LEGACY')
  })

  it('imports legacy statement refs as E_TOPO_ORIGIN_LEGACY', () => {
    expectTopoError(
      () => importTopoKey({ kind: 'face', origin: 's12', role: JSON.stringify({ type: 'named', name: 'top' }) }, () => undefined),
      'E_TOPO_ORIGIN_LEGACY',
    )
  })

  it('maps nested origins only for matching Shape object and does not mutate input', () => {
    const origins = makeOrigins('pad', 'base')
    const parent: TopoKey = { kind: 'edge', origin: origins.pad!, role: namedRole('e1') }
    const role = filletFaceRole(parent)
    const mapped = mapRoleOrigin(role, (o) => (o === origins.pad ? origins.base! : o))
    expect(roleIndexKey(mapped)).toBe(roleIndexKey(filletFaceRole({ ...parent, origin: origins.base! })))
    expect(roleIndexKey(role)).toBe(roleIndexKey(filletFaceRole(parent)))
  })

  it('export/import round-trips runtime refs (including nested Role) and renames only exported refs', () => {
    const origins = makeOrigins('pad', 'other')
    const edgeKey: TopoKey = {
      kind: 'edge',
      origin: origins.pad!,
      role: adjacentRole([namedRole('top'), namedRole('front')]),
    }
    const faceKey: TopoKey = {
      kind: 'face',
      origin: origins.pad!,
      role: filletFaceRole(edgeKey),
    }
    const exported = exportTopoKey(faceKey)
    expect(exported.origin).toBe('pad')
    expect(exported.role).toContain('"origin":"pad"')
    const imported = importTopoKey(exported, resolverOf(origins))
    expect(imported.origin).toBe(origins.pad)
    expect(roleIndexKey(imported.role)).toBe(roleIndexKey(faceKey.role))

    const renamed = renameOriginInExportedRefs([exported], 'pad', 'base')
    expect(renamed[0]!.origin).toBe('base')
    expect(renamed[0]!.role).toContain('"origin":"base"')
    expect(renamed[0]!.role).not.toContain('"origin":"pad"')
    expect(exported.origin).toBe('pad')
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
