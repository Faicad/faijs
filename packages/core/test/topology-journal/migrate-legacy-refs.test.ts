import { describe, expect, it } from 'vitest'
import { legacyRoleToRole, migrateLegacyRefs } from '../../src/topology/naming/migrate'
import { indexedRole, namedRole } from '../../src/topology/journal/role'

describe('legacyRoleToRole', () => {
  it('converts unambiguous legacy names and indexed names only', () => {
    expect(legacyRoleToRole('top')).toEqual(namedRole('top'))
    expect(legacyRoleToRole('wall:3')).toEqual(indexedRole('wall', 3))
    expect(legacyRoleToRole('box:top')).toBeUndefined()
    expect(legacyRoleToRole('replica[2]/wall:3')).toBeUndefined()
    expect(legacyRoleToRole('wall:-1')).toBeUndefined()
    expect(legacyRoleToRole('face_3')).toEqual(namedRole('face_3'))
  })
})

describe('migrateLegacyRefs (offline helper)', () => {
  it('leaves sN unmigrated when the source snapshot is missing or edited', () => {
    const refs = [{ kind: 'face', origin: 's2', role: 'top' }]
    expect(migrateLegacyRefs(refs, undefined)).toEqual({ migrated: [], unmigrated: [0] })
    const original = '// header\nconst box = cad.box(10, 10, 10)\n'
    const edited = '// header\n// inserted line\nconst box = cad.box(10, 10, 10)\n'
    // With the original source line 2 is the binding.
    expect(migrateLegacyRefs(refs, original).migrated).toHaveLength(1)
    // With an edited source line 2 is a comment, so it must not guess another line.
    expect(migrateLegacyRefs(refs, edited)).toEqual({ migrated: [], unmigrated: [0] })
  })

  it('does not map an anonymous statement to stmt:', () => {
    const source = 'cad.box(10, 10, 10)\n'
    expect(migrateLegacyRefs([{ kind: 'face', origin: 's1', role: 'top' }], source)).toEqual({
      migrated: [],
      unmigrated: [0],
    })
  })

  it('migrates sN with a precise left-hand binding and unambiguous roles', () => {
    const source = 'const pad = cad.box(10, 10, 10)\nlet wall = cad.box(1, 1, 1)\n'
    const refs = [
      { kind: 'face', origin: 's1', role: 'top' },
      { kind: 'face', origin: 's2', role: 'wall:3' },
      { kind: 'edge', origin: 's2', role: 'top' },
    ]
    const result = migrateLegacyRefs(refs, source)
    expect(result.unmigrated).toEqual([])
    expect(result.migrated).toEqual([
      { kind: 'face', origin: 'var:pad', role: namedRole('top') },
      { kind: 'face', origin: 'var:wall', role: indexedRole('wall', 3) },
      { kind: 'edge', origin: 'var:wall', role: namedRole('top') },
    ])
    expect(typeof result.migrated[0]!.role).toBe('object')
  })

  it('leaves unmatched roles and unmapped PartName / legacy { faces } refs unmigrated', () => {
    const refs = [
      { kind: 'face', origin: 'part0', role: 'box:top' },
      { kind: 'edge', faces: [{ origin: 's1', role: 'top' }, { origin: 's1', role: 'front' }] },
      { kind: 'face', origin: 'part0', role: 'top' },
    ]
    expect(migrateLegacyRefs(refs, undefined)).toEqual({ migrated: [], unmigrated: [0, 1, 2] })
    const mapped = migrateLegacyRefs(refs, undefined, {
      partNameToOrigin: new Map([['part0', 'var:part0']]),
    })
    expect(mapped.unmigrated).toEqual([0, 1])
    expect(mapped.migrated).toEqual([{ kind: 'face', origin: 'var:part0', role: namedRole('top') }])
    const withRoleMap = migrateLegacyRefs(
      [{ kind: 'face', origin: 'part0', role: 'box:top' }],
      undefined,
      {
        partNameToOrigin: new Map([['part0', 'var:part0']]),
        roleMap: new Map([['box:top', namedRole('top')]]),
      },
    )
    expect(withRoleMap.unmigrated).toEqual([])
    expect(withRoleMap.migrated).toEqual([{ kind: 'face', origin: 'var:part0', role: namedRole('top') }])
  })
})