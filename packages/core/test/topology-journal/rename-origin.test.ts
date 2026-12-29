import { describe, expect, it, beforeEach } from 'vitest'
import {
  renameOriginInExportedRefs,
  renameOriginInSource,
} from '../../src/topology/journal/origin'
import { exportTopoKey, filletRimRole, namedRole } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'
import { makeOrigins, resetExportNameBindings } from './_support/shape-origin'

beforeEach(() => resetExportNameBindings())

describe('renameOrigin helpers (Wave 4)', () => {
  it('renames nested role origins in exported refs and rejects invalid names', () => {
    const { pad } = makeOrigins('pad')
    const parent: TopoKey = { kind: 'edge', origin: pad!, role: namedRole('e1') }
    const rimRole = filletRimRole(parent, 'rim')
    const face: TopoKey = { kind: 'face', origin: pad!, role: namedRole('top') }
    const edge: TopoKey = { kind: 'edge', origin: pad!, role: rimRole }
    const exported = [exportTopoKey(face), exportTopoKey(edge)]
    const renamed = renameOriginInExportedRefs(exported, 'pad', 'base')
    expect(renamed[0]).toEqual({ kind: 'face', origin: 'base', role: JSON.stringify(namedRole('top')) })
    expect(renamed[1]!.origin).toBe('base')
    expect(renamed[1]!.role).toContain('"origin":"base"')
    expect(renamed[1]!.role).not.toContain('"origin":"pad"')
    expect(exported[0]!.origin).toBe('pad')
    expect(() => renameOriginInExportedRefs(exported, '1bad', 'x')).toThrowError(/E_TOPO_ORIGIN_INVALID/)
    expect(() => renameOriginInExportedRefs(exported, 'pad', '1bad')).toThrowError(/E_TOPO_ORIGIN_INVALID/)
  })

  it('round-trips exported refs through renameOriginInExportedRefs', () => {
    const { pad } = makeOrigins('pad')
    const parent: TopoKey = { kind: 'edge', origin: pad!, role: namedRole('e1') }
    const edge: TopoKey = { kind: 'edge', origin: pad!, role: filletRimRole(parent, 'rim') }
    const exported = [exportTopoKey(edge)]
    const renamed = renameOriginInExportedRefs(exported, 'pad', 'base')
    expect(renamed[0]!.origin).toBe('base')
    expect(typeof renamed[0]!.role).toBe('string')
    expect(renamed[0]!.role).toContain('"origin":"base"')
    expect(renamed[0]!.role).not.toContain('"origin":"pad"')
  })

  it('renames the binding and its references in .faijs source', () => {
    const source = 'const pad = cad.box(10, 10, 10)\nconst moved = cad.translate(pad, [1, 0, 0])\n'
    const renamed = renameOriginInSource(source, 'pad', 'base')
    expect(renamed).toContain('const base = cad.box(10, 10, 10)')
    expect(renamed).toContain('cad.translate(base, [1, 0, 0])')
    expect(renamed).not.toContain('pad')
    expect(renameOriginInSource(source, 'pad', 'pad')).toBe(source)
  })

  it('renameOriginInSource respects shadowed locals, object keys and string literals', () => {
    const source = [
      'const pad = cad.box(10, 10, 10)',
      'const label = "pad"',
      'const opt = { pad: pad }',
      'function helper(pad) {',
      '  return cad.translate(pad, [1, 0, 0])',
      '}',
      'const moved = cad.translate(pad, [1, 0, 0])',
    ].join('\n')
    const renamed = renameOriginInSource(source, 'pad', 'base')
    expect(renamed).toContain('const base = cad.box(10, 10, 10)')
    expect(renamed).toContain('const label = "pad"')
    expect(renamed).toContain('{ pad: base }')
    expect(renamed).toContain('function helper(pad)')
    expect(renamed).toContain('cad.translate(pad, [1, 0, 0])\n}')
    expect(renamed).toContain('const moved = cad.translate(base, [1, 0, 0])')
  })

  it('renameOriginInExportedRefs never touches similar names or unrelated export names', () => {
    const origins = makeOrigins('pad', 'padding', 'other')
    const exported = [
      exportTopoKey({ kind: 'face', origin: origins.pad!, role: namedRole('top') }),
      exportTopoKey({ kind: 'face', origin: origins.other!, role: namedRole('top') }),
      exportTopoKey({ kind: 'face', origin: origins.padding!, role: namedRole('top') }),
    ]
    const renamed = renameOriginInExportedRefs(exported, 'pad', 'base')
    expect(renamed.map((k) => k.origin)).toEqual(['base', 'other', 'padding'])
  })
})
