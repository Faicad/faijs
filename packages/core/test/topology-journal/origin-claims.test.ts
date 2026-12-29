import { describe, expect, it, beforeEach } from 'vitest'
import {
  bindShapeVariableName,
  shapeVariableNameOf,
  shapeByExportName,
  clearShapeExportNames,
} from '../../src/topology/journal/origin'
import { createBirthJournal, listLiveEntries, propagateJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'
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

describe('Shape export-name binding rules (Wave 4 replacement for origin claims)', () => {
  it('first variable binding wins; a second distinct name on one Shape trips the ambiguity invariant', () => {
    const { box } = makeOrigins('box')
    expect(shapeVariableNameOf(box)).toBe('box')
    expect(shapeByExportName('box')).toBe(box)
    expect(codeOf(() => bindShapeVariableName(box, 'box'))).toBeUndefined()
    expect(codeOf(() => bindShapeVariableName(box, 'alias'))).toBeUndefined()
    expect(codeOf(() => shapeVariableNameOf(box))).toBe('E_TOPO_ORIGIN_AMBIGUOUS')
  })

  it('one variable name cannot bind to an unrelated Shape: E_TOPO_ORIGIN_REBIND', () => {
    makeOrigins('box')
    const other = fakeOriginShape('top')
    expect(codeOf(() => bindShapeVariableName(other, 'box'))).toBe('E_TOPO_ORIGIN_REBIND')
    // A clear of the reverse table allows the same name for a fresh Shape in a new script run.
    clearShapeExportNames()
    expect(codeOf(() => bindShapeVariableName(other, 'box'))).toBeUndefined()
  })

  it('journals are keyed by distinct Shape objects, so same-role births from different Shapes never collide', () => {
    const a = fakeOriginShape('top')
    const b = fakeOriginShape('top')
    const ja = createBirthJournal({ origin: a, faces: [{ role: namedRole('top'), ordinal: 0 }] })
    const jb = createBirthJournal({ origin: b, faces: [{ role: namedRole('top'), ordinal: 0 }] })
    expect(ja.noTracking).not.toBe(true)
    expect(jb.noTracking).not.toBe(true)
    expect([...ja.faceDeltas.keys()]).toEqual([a])
    expect([...jb.faceDeltas.keys()]).toEqual([b])
    const outShape = fakeOriginShape('top')
    expect(outShape).not.toBe(a)
    const out = propagateJournal({
      inputs: [ja, jb],
      output: { counts: { face: 1, edge: 0, vertex: 0 } },
      identityByOrdinal: true,
      hashMatching: false,
    })
    expect(out.noTracking).not.toBe(true)
    expect(listLiveEntries(out, 'face').map((e) => e.origin)).toEqual([a, b])
  })
})
