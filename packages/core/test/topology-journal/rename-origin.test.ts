import { describe, expect, it } from 'vitest'
import {
  renameOriginInExportedRefs,
  renameOriginInRefs,
  renameOriginInSource,
} from '../../src/topology/journal/origin'
import { exportTopoKey, filletRimRole, namedRole } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'

describe('renameOrigin helpers (Wave 4)', () => {
  it('renames nested role origins in runtime refs and rejects invalid names', () => {
    const parent: TopoKey = { kind: 'edge', origin: 'var:pad', role: namedRole('e1') }
    const rimRole = filletRimRole(parent, 'rim')
    const face: TopoKey = { kind: 'face', origin: 'var:pad', role: namedRole('top') }
    const edge: TopoKey = { kind: 'edge', origin: 'var:pad', role: rimRole }
    const renamed = renameOriginInRefs([face, edge], 'pad', 'base')
    expect(renamed[0]).toEqual({ kind: 'face', origin: 'var:base', role: namedRole('top') })
    expect(renamed[1]!.origin).toBe('var:base')
    expect(JSON.stringify(renamed[1]!.role)).toContain('"origin":"var:base"')
    expect(JSON.stringify(renamed[1]!.role)).not.toContain('var:pad')
    expect(() => renameOriginInRefs([face], '1bad', 'x')).toThrowError(/invalid old variable name/)
    expect(() => renameOriginInRefs([face], 'pad', '1bad')).toThrowError(/invalid new variable name/)
  })

  it('round-trips exported refs through renameOriginInExportedRefs', () => {
    const parent: TopoKey = { kind: 'edge', origin: 'var:pad', role: namedRole('e1') }
    const edge: TopoKey = { kind: 'edge', origin: 'var:pad', role: filletRimRole(parent, 'rim') }
    const exported = [exportTopoKey(edge)]
    const renamed = renameOriginInExportedRefs(exported, 'pad', 'base')
    expect(renamed[0]!.origin).toBe('var:base')
    expect(typeof renamed[0]!.role).toBe('string')
    expect(renamed[0]!.role).toContain('var:base')
    expect(renamed[0]!.role).not.toContain('var:pad')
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

  it('renameOriginInRefs / renameOriginInExportedRefs never touch similar originKeys', () => {
    const face: TopoKey = { kind: 'face', origin: 'var:pad', role: namedRole('top') }
    const other: TopoKey = { kind: 'face', origin: 'ns:pad', role: namedRole('top') }
    const padding: TopoKey = { kind: 'face', origin: 'var:padding', role: namedRole('top') }
    const renamed = renameOriginInRefs([face, other, padding], 'pad', 'base')
    expect(renamed.map((k) => k.origin)).toEqual(['var:base', 'ns:pad', 'var:padding'])
    const exported = renameOriginInExportedRefs([exportTopoKey(other), exportTopoKey(padding)], 'pad', 'base')
    expect(exported.map((k) => k.origin)).toEqual(['ns:pad', 'var:padding'])
  })
})