import { describe, expect, it } from 'vitest'
import {
  distance2d, samePoint, polarToCartesian, normalize2d, polarAngle2d,
} from '../../src/geometry2d/point'
import {
  createBBox2d, isEmpty, addPoints, mergeBBox, boundsOf, centerOf,
  widthOf, heightOf, outsidePointOf, isBBoxOut, containsPoint,
} from '../../src/geometry2d/bbox2d'
import { fnv1a32 } from '../../src/lang/fnv-hash'

describe('geometry2d/point pure helpers', () => {
  it('distance2d computes Euclidean distance and handles axes', () => {
    expect(distance2d([0, 0], [3, 4])).toBe(5)
    expect(distance2d([1, 2], [1, 2])).toBe(0)
    expect(distance2d([0, 0], [-3, -4])).toBe(5)
  })

  it('samePoint uses the default tolerance and respects a custom eps', () => {
    expect(samePoint([0, 0], [1e-10, 0])).toBe(true)
    expect(samePoint([0, 0], [1e-8, 0])).toBe(false)
    expect(samePoint([0, 0], [0.005, 0], 0.01)).toBe(true)
    expect(samePoint([0, 0], [0.02, 0], 0.01)).toBe(false)
  })

  it('polarToCartesian maps angle 0 / 90 / 180 degrees', () => {
    const p0 = polarToCartesian(2, 0)
    expect(p0[0]).toBeCloseTo(2, 12)
    expect(p0[1]).toBeCloseTo(0, 12)
    const p90 = polarToCartesian(3, Math.PI / 2)
    expect(p90[0]).toBeCloseTo(0, 12)
    expect(p90[1]).toBeCloseTo(3, 12)
    const p180 = polarToCartesian(4, Math.PI)
    expect(p180[0]).toBeCloseTo(-4, 12)
    expect(p180[1]).toBeCloseTo(0, 12)
  })

  it('normalize2d normalizes non-zero vectors and maps zero/tiny to [1, 0]', () => {
    expect(normalize2d([3, 4])).toEqual([0.6, 0.8])
    expect(normalize2d([0, 5])).toEqual([0, 1])
    expect(normalize2d([0, 0])).toEqual([1, 0])
    expect(normalize2d([1e-13, 0])).toEqual([1, 0])
    expect(normalize2d([-3, -4])).toEqual([-0.6, -0.8])
  })

  it('polarAngle2d returns atan2 angle from a to b', () => {
    expect(polarAngle2d([0, 0], [1, 1])).toBeCloseTo(Math.PI / 4, 12)
    expect(polarAngle2d([1, 1], [2, 2])).toBeCloseTo(Math.PI / 4, 12)
    expect(polarAngle2d([0, 0], [-1, 0])).toBeCloseTo(Math.PI, 12)
    expect(polarAngle2d([0, 0], [0, -1])).toBeCloseTo(-Math.PI / 2, 12)
  })
})

describe('geometry2d/bbox2d pure helpers', () => {
  it('createBBox2d starts empty and isEmpty detects degenerate/non-finite boxes', () => {
    const bb = createBBox2d()
    expect(bb).toEqual({ xMin: Infinity, yMin: Infinity, xMax: -Infinity, yMax: -Infinity })
    expect(isEmpty(bb)).toBe(true)
    expect(isEmpty({ xMin: 0, yMin: 0, xMax: 1, yMax: 1 })).toBe(false)
    expect(isEmpty({ xMin: NaN, yMin: 0, xMax: 1, yMax: 1 })).toBe(true)
    expect(isEmpty({ xMin: 0, yMin: Infinity, xMax: 1, yMax: 1 })).toBe(true)
    expect(isEmpty({ xMin: 0, yMin: 0, xMax: -1, yMax: 1 })).toBe(true)
    expect(isEmpty({ xMin: 0, yMin: 0, xMax: 1, yMax: -1 })).toBe(true)
  })

  it('addPoints expands the box over every point', () => {
    const bb = createBBox2d()
    addPoints(bb, [[3, 4], [-2, 9], [7, -1]])
    expect(bb).toEqual({ xMin: -2, yMin: -1, xMax: 7, yMax: 9 })
    addPoints(bb, [[0, 0]])
    expect(bb).toEqual({ xMin: -2, yMin: -1, xMax: 7, yMax: 9 })
  })

  it('mergeBBox folds every boundary condition and keeps larger extents', () => {
    const bb = { xMin: 0, yMin: 0, xMax: 10, yMax: 10 }
    mergeBBox(bb, { xMin: 1, yMin: 1, xMax: 9, yMax: 9 })
    expect(bb).toEqual({ xMin: 0, yMin: 0, xMax: 10, yMax: 10 })
    mergeBBox(bb, { xMin: -1, yMin: -2, xMax: 11, yMax: 12 })
    expect(bb).toEqual({ xMin: -1, yMin: -2, xMax: 11, yMax: 12 })
    mergeBBox(bb, { xMin: 5, yMin: 5, xMax: 12, yMax: 13 })
    expect(bb).toEqual({ xMin: -1, yMin: -2, xMax: 12, yMax: 13 })
    mergeBBox(bb, { xMin: 0, yMin: -3, xMax: 12, yMax: 13 })
    expect(bb).toEqual({ xMin: -1, yMin: -3, xMax: 12, yMax: 13 })
  })

  it('boundsOf / centerOf / widthOf / heightOf expose extents', () => {
    const bb = { xMin: 10, yMin: 2, xMax: 20, yMax: 8 }
    expect(boundsOf(bb)).toEqual([[10, 2], [20, 8]])
    expect(centerOf(bb)).toEqual([15, 5])
    expect(widthOf(bb)).toBe(10)
    expect(heightOf(bb)).toBe(6)
    const inverted = { xMin: 20, yMin: 8, xMax: 10, yMax: 2 }
    expect(widthOf(inverted)).toBe(10)
    expect(heightOf(inverted)).toBe(6)
  })

  it('outsidePointOf uses padding percent and defaults to 1', () => {
    const bb = { xMin: 0, yMin: 0, xMax: 100, yMax: 50 }
    const def = outsidePointOf(bb)
    expect(def[0]).toBeCloseTo(101, 12)
    expect(def[1]).toBeCloseTo(50.45, 12)
    const ten = outsidePointOf(bb, 10)
    expect(ten[0]).toBeCloseTo(110, 12)
    expect(ten[1]).toBeCloseTo(54.5, 12)
  })

  it('isBBoxOut detects each disjoint side, touching boxes and empty boxes', () => {
    const bb = { xMin: 0, yMin: 0, xMax: 10, yMax: 10 }
    expect(isBBoxOut(bb, { xMin: 11, yMin: 0, xMax: 12, yMax: 10 })).toBe(true)
    expect(isBBoxOut(bb, { xMin: -2, yMin: 0, xMax: -1, yMax: 10 })).toBe(true)
    expect(isBBoxOut(bb, { xMin: 0, yMin: 11, xMax: 10, yMax: 12 })).toBe(true)
    expect(isBBoxOut(bb, { xMin: 0, yMin: -2, xMax: 10, yMax: -1 })).toBe(true)
    expect(isBBoxOut(bb, { xMin: 10, yMin: 0, xMax: 12, yMax: 10 })).toBe(false)
    expect(isBBoxOut(bb, { xMin: 5, yMin: 5, xMax: 12, yMax: 12 })).toBe(false)
    expect(isBBoxOut(bb, { xMin: 3, yMin: 3, xMax: 4, yMax: 4 })).toBe(false)
    expect(isBBoxOut(bb, createBBox2d())).toBe(true)
    expect(isBBoxOut(createBBox2d(), bb)).toBe(true)
  })

  it('containsPoint includes boundaries and rejects outside points', () => {
    const bb = { xMin: 0, yMin: 0, xMax: 10, yMax: 20 }
    expect(containsPoint(bb, [0, 0])).toBe(true)
    expect(containsPoint(bb, [10, 20])).toBe(true)
    expect(containsPoint(bb, [5, 10])).toBe(true)
    expect(containsPoint(bb, [-0.1, 10])).toBe(false)
    expect(containsPoint(bb, [10.1, 10])).toBe(false)
    expect(containsPoint(bb, [5, -0.1])).toBe(false)
    expect(containsPoint(bb, [5, 20.1])).toBe(false)
  })
})

describe('lang/fnv-hash', () => {
  it('fnv1a32 matches known FNV-1a 32-bit vectors and zero-pads to 8 hex chars', () => {
    expect(fnv1a32('')).toBe('811c9dc5')
    expect(fnv1a32('a')).toBe('e40c292c')
    expect(fnv1a32('foobar')).toBe('0ee3c7f0')
    expect(fnv1a32('hello')).toBe('a82fb4a1')
    expect(fnv1a32('返回')).toBe('55cbfaf0')
    expect(fnv1a32('返回')).toMatch(/^[0-9a-f]{8}$/)
    expect(fnv1a32('返回')).not.toBe(fnv1a32('返回1'))
  })
})