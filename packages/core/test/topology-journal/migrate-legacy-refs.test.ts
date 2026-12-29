import { describe, expect, it } from 'vitest'
import * as migrateModule from '../../src/topology/naming/migrate'
import { migrateLegacyRefs } from '../../src/topology/naming/migrate'
import { indexedRole, namedRole } from '../../src/topology/journal/role'
import { fakeOriginShape, makeOrigins, originMapOf } from './_support/shape-origin'

describe('migrateLegacyRefs offline helper (R4.5)', () => {
  it('does not expose legacyRoleToRole or migrateTopoRef/migrateRole as public exports', () => {
    expect('legacyRoleToRole' in migrateModule).toBe(false)
    expect('migrateTopoRef' in migrateModule).toBe(false)
    expect('migrateRole' in migrateModule).toBe(false)
  })

  it('leaves sN unmigrated when source is missing or the physical line is not a single geometry binding', () => {
    const refs = [{ kind: 'face', origin: 's2', role: 'top' }]
    expect(migrateLegacyRefs(refs, undefined)).toEqual({ migrated: [], unmigrated: [0] })
    const original = '// header\nconst box = cad.box(10, 10, 10)\n'
    const names = makeOrigins('box')
    expect(migrateLegacyRefs(refs, original, { partNameToOrigin: originMapOf(names) }).migrated).toHaveLength(1)
    expect(migrateLegacyRefs([{ kind: 'face', origin: 's2', role: 'top' }], 'const x = 123\n')).toEqual({ migrated: [], unmigrated: [0] })
    expect(migrateLegacyRefs([{ kind: 'face', origin: 's1', role: 'top' }], 'const a = cad.box(1,1,1); const b = cad.box(1,1,1)\n')).toEqual({ migrated: [], unmigrated: [0] })
    expect(migrateLegacyRefs([{ kind: 'face', origin: 's1', role: 'top' }], 'cad.box(10, 10, 10)\n')).toEqual({ migrated: [], unmigrated: [0] })
  })

  it('migrates precise geometry bindings with only strictly whitelisted roles to live Shape origins', () => {
    const source = 'const pad = cad.box(10, 10, 10)\nlet wall = cad.box(1, 1, 1)\n'
    const names = makeOrigins('pad', 'wall')
    const result = migrateLegacyRefs([
      { kind: 'face', origin: 's1', role: 'top' },
      { kind: 'face', origin: 's2', role: 'wall:3' },
      { kind: 'face', origin: 's2', role: 'face_3' },
      { kind: 'face', origin: 's2', role: 'gen:0' },
      { kind: 'face', origin: 's2', role: 'hole:1' },
      { kind: 'face', origin: 's2', role: 'edge:bottom~front' },
    ], source, { partNameToOrigin: originMapOf(names) })
    expect(result.unmigrated).toEqual([2, 3, 4, 5])
    expect(result.migrated).toEqual([
      { kind: 'face', origin: names.pad, role: namedRole('top') },
      { kind: 'face', origin: names.wall, role: indexedRole('wall', 3) },
    ])
    expect(typeof result.migrated[0]!.role).toBe('object')
  })

  it('leaves PartName and { faces } refs unmigrated unless explicit maps resolve them to Shape objects', () => {
    const part0 = fakeOriginShape('top')
    const refs = [
      { kind: 'face', origin: 'part0', role: 'box:top' },
      { kind: 'edge', faces: [{ origin: 'part0', role: 'top' }, { origin: 'part0', role: 'front' }] },
      { kind: 'face', origin: 'part0', role: 'top' },
    ]
    expect(migrateLegacyRefs(refs, undefined)).toEqual({ migrated: [], unmigrated: [0, 1, 2] })
    const mapped = migrateLegacyRefs(refs, undefined, { partNameToOrigin: new Map([['part0', part0]]) })
    expect(mapped.unmigrated).toEqual([0, 1])
    expect(mapped.migrated).toEqual([{ kind: 'face', origin: part0, role: namedRole('top') }])
    const withRoleMap = migrateLegacyRefs(
      [{ kind: 'face', origin: 'part0', role: 'box:top' }],
      undefined,
      { partNameToOrigin: new Map([['part0', part0]]), roleMap: new Map([['box:top', namedRole('top')]]) },
    )
    expect(withRoleMap.unmigrated).toEqual([])
    expect(withRoleMap.migrated).toEqual([{ kind: 'face', origin: part0, role: namedRole('top') }])
  })
})
