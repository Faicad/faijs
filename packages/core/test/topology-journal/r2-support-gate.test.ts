/**
 * R2.1 — support-table rule matrix and runtime `hasRoleSupport` gate.
 *
 * Bidirectional contract: every declared support must match runtime role
 * emission, and every unsupported combination must yield an explicit
 * noTracking journal (never fabricated roles or tombstoned fake identities).
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { listLiveEntries, propagateJournal, createBirthJournal } from '../../src/topology/journal/overlay-journal'
import { hasRoleSupport, hasRoleSupportForKind } from '../../src/topology/journal/support-table'
import { namedRole, indexedRole, adjacentRole, instanceRole, filletFaceRole } from '../../src/topology/journal/role'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import type { Shape } from '../../src/shape/types'
import { fakeOriginShape, makeOrigins, resetExportNameBindings } from './_support/shape-origin'

beforeEach(() => resetExportNameBindings())

describe('R2.1 support-table rule matrix', () => {
  it('box/cylinder/cone named vocabularies are op-specific (no cylinder apex face, no cone top face)', () => {
    expect(hasRoleSupport('box', 'face', namedRole('top'), 'occt')).toBe(true)
    expect(hasRoleSupport('box', 'face', namedRole('apex'), 'occt')).toBe(false)
    expect(hasRoleSupport('box', 'face', namedRole('surface'), 'occt')).toBe(false)
    expect(hasRoleSupport('cylinder', 'face', namedRole('top'), 'occt')).toBe(true)
    expect(hasRoleSupport('cylinder', 'face', namedRole('lateral'), 'occt')).toBe(true)
    expect(hasRoleSupport('cylinder', 'face', namedRole('apex'), 'occt')).toBe(false)
    expect(hasRoleSupport('cone', 'face', namedRole('bottom'), 'occt')).toBe(true)
    expect(hasRoleSupport('cone', 'face', namedRole('top'), 'occt')).toBe(false)
    expect(hasRoleSupport('cone', 'vertex', namedRole('apex'), 'occt')).toBe(true)
    expect(hasRoleSupport('sphere', 'face', namedRole('surface'), 'occt')).toBe(true)
    expect(hasRoleSupport('sphere', 'edge', adjacentRole([namedRole('top'), namedRole('front')]), 'occt')).toBe(false)
  })

  it('indexed roles require a whitelisted base; bare face/edge/vertex bases never pass', () => {
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      expect(hasRoleSupport('extrude', kind, indexedRole(kind, 0), 'occt')).toBe(false)
      expect(hasRoleSupport('pad', kind, indexedRole(kind, 0), 'occt')).toBe(false)
    }
    expect(hasRoleSupport('extrude', 'face', indexedRole('wall', 0), 'occt')).toBe(true)
    expect(hasRoleSupport('extrude', 'face', indexedRole('rev-face', 0), 'occt')).toBe(false)
    expect(hasRoleSupport('extrude', 'edge', indexedRole('side-edge', 2), 'occt')).toBe(true)
    expect(hasRoleSupport('extrude', 'vertex', indexedRole('corner-bottom', 1), 'occt')).toBe(true)
    expect(hasRoleSupport('revolve', 'face', indexedRole('rev-face', 1), 'occt')).toBe(true)
    expect(hasRoleSupport('revolve', 'edge', indexedRole('prof-bottom', 0), 'occt')).toBe(false)
  })

  it('R3.3: replicate ops support definition-slot instance roles; pattern wrapper/loft/sweep/transform and non-OCCT engines are false', () => {
    const inst = instanceRole(namedRole('top'), 0)
    for (const op of ['linearPattern', 'circularPattern', 'gridPattern', 'rectangularPattern', 'mirrorJoin']) {
      expect(hasRoleSupport(op, 'face', inst, 'occt'), op).toBe(true)
      expect(hasRoleSupportForKind(op, 'face', 'occt'), op).toBe(true)
    }
    for (const op of ['pattern', 'loft', 'sweep', 'splitByPlane', 'applyMatrix', 'generalTransform']) {
      expect(hasRoleSupport(op, 'face', inst, 'occt'), op).toBe(false)
      expect(hasRoleSupportForKind(op, 'face', 'occt'), op).toBe(false)
    }
    for (const engine of ['brepkit', 'smlib'] as const) {
      expect(hasRoleSupport('box', 'face', namedRole('top'), engine)).toBe(false)
      expect(hasRoleSupportForKind('box', 'face', engine)).toBe(false)
    }
  })

  it('boolean / fillet derived roles are declared on occt only', () => {
    const { a, b } = makeOrigins('a', 'b')
    expect(hasRoleSupport('boolean', 'edge', {
      type: 'xsect',
      faces: [
        { kind: 'face', origin: a, role: namedRole('top') },
        { kind: 'face', origin: b, role: namedRole('bottom') },
      ],
    }, 'occt')).toBe(true)
    expect(hasRoleSupport('union', 'edge', {
      type: 'xsect',
      faces: [
        { kind: 'face', origin: a, role: namedRole('top') },
        { kind: 'face', origin: b, role: namedRole('bottom') },
      ],
    }, 'occt')).toBe(true)
    expect(hasRoleSupport('fillet', 'face', filletFaceRole({
      kind: 'edge', origin: a,
      role: adjacentRole([namedRole('top'), namedRole('front')]),
    }), 'occt')).toBe(true)
    expect(hasRoleSupport('fillet', 'face', namedRole('surface'), 'smlib')).toBe(false)
  })
})

describe('R2.1 runtime gate', () => {
  it('createBirthJournal filters roles through hasRoleSupport and consumes no claim when all are filtered', () => {
    const j = createBirthJournal({
      origin: fakeOriginShape('top'),
      faces: [{ role: namedRole('apex'), ordinal: 0 }],
      opKind: 'box',
    })
    expect(j.noTracking).toBe(true)
    expect(j.faceDeltas.size).toBe(0)

    const ok = createBirthJournal({
      origin: fakeOriginShape('top'),
      faces: [{ role: namedRole('top'), ordinal: 0 }, { role: namedRole('surface'), ordinal: 1 }],
      opKind: 'box',
    })
    expect(ok.noTracking).toBeUndefined()
    expect(listLiveEntries(ok, 'face').length).toBe(1)
    expect(listLiveEntries(ok, 'face')[0]!.entity.role).toEqual(namedRole('top'))
  })

  it('propagateJournal with unsupported opKind emits explicit noTracking without parent or lastOp', () => {
    const parent = createBirthJournal({
      origin: fakeOriginShape('top'),
      faces: [{ role: namedRole('top'), ordinal: 0 }],
      opKind: 'box',
    })
    const out = propagateJournal({
      inputs: [parent],
      output: { counts: { face: 1 }, hashes: { face: [111] } },
      identityByOrdinal: true,
      opKind: 'splitByPlane',
      lastOp: { op: 'splitByPlane' },
    })
    expect(out.noTracking).toBe(true)
    expect(out.parent).toBeUndefined()
    expect(out.lastOp).toBeUndefined()
    expect(out.faceDeltas.size).toBe(0)
  })

  it('non-uniform scale output is explicitly noTracking, uniform scale preserves roles', async () => {
    const r = await executeScript(`
const a = cad.box(10, 10, 10)
const b = cad.scale(a, 2)
const c = cad.scale(a, [2, 1, 1])
`, { includeOutputs: true })
    const uniform = journalOfShape(r.outputs!.get('b') as Shape)!
    const nonUniform = journalOfShape(r.outputs!.get('c') as Shape)!
    expect(uniform.noTracking).toBeUndefined()
    expect(listLiveEntries(uniform, 'face').length).toBeGreaterThan(0)
    expect(nonUniform.noTracking).toBe(true)
    expect(nonUniform.lastOp).toBeUndefined()
    expect(listLiveEntries(nonUniform, 'face').length).toBe(0)
  }, 120_000)
})
