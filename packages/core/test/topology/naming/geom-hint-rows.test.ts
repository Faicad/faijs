/**
 * @vitest-environment node
 *
 * geom-hint-rows — pure-data row → hint converters used by mesh/primitive
 * naming slots and the selector manifest path (`faceRowToHint` / `edgeRowToHint`).
 */
import { describe, it, expect } from 'vitest'
import { edgeRowToHint, faceRowToHint } from '../../../src/topology/naming/geom-hint'

describe('faceRowToHint', () => {
  it('maps surfaceType / normal / center / area onto a face hint', () => {
    const hint = faceRowToHint({
      surfaceType: 'plane',
      normal: [0, 0, 1],
      center: [1, 2, 3],
      area: 400,
    })
    expect(hint).toEqual({
      kind: 'face',
      surfaceType: 'plane',
      normal: [0, 0, 1],
      center: [1, 2, 3],
      area: 400,
    })
  })

  it('drops malformed normal/center and non-finite area, and copies a valid axis', () => {
    const hint = faceRowToHint({
      surfaceType: 'cylinder',
      normal: [0, 0],
      center: [1, 2, 3],
      area: Number.NaN,
      axis: { origin: [0, 0, 0], direction: [0, 0, -1] },
    })
    expect(hint).toEqual({
      kind: 'face',
      surfaceType: 'cylinder',
      center: [1, 2, 3],
      axis: { origin: [0, 0, 0], direction: [0, 0, -1] },
    })
    expect('normal' in hint).toBe(false)
    expect('area' in hint).toBe(false)
  })

  it('omits fields that are not supplied', () => {
    expect(faceRowToHint({})).toEqual({ kind: 'face' })
    expect(faceRowToHint({ axis: { origin: [0, 0, 0], direction: null } })).toEqual({ kind: 'face' })
  })
})

describe('edgeRowToHint', () => {
  it('maps length and center→midpoint with an optional axis', () => {
    const hint = edgeRowToHint({
      length: 12,
      center: [4, 5, 6],
      axis: { origin: [0, 0, 0], direction: [1, 0, 0] },
    })
    expect(hint).toEqual({
      kind: 'edge',
      length: 12,
      midpoint: [4, 5, 6],
      axis: { origin: [0, 0, 0], direction: [1, 0, 0] },
    })
  })

  it('omits non-finite length, malformed center and incomplete axis', () => {
    const hint = edgeRowToHint({ length: Number.POSITIVE_INFINITY, center: [1, 2], axis: { origin: [0, 0, 0] } })
    expect(hint).toEqual({ kind: 'edge' })
  })

  it('handles an empty row', () => {
    expect(edgeRowToHint({})).toEqual({ kind: 'edge' })
  })
})