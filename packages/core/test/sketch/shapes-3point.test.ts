/**
 * Phase 7 (G1-4): 3-point geometry shape tests.
 *
 * Verifies that circle3Point, arc3Point, ellipse3Point, arcSlot, and oblong
 * shapes expand to correct canonical geometry.
 */
import { describe, it, expect } from 'vitest'
import { expandShapes } from '../../src/sketch/shapes.js'

describe('circle3Point', () => {
  it('expands to a circle through three points', () => {
    const result = expandShapes([
      { kind: 'circle3Point', a: [0, 0], b: [10, 0], c: [5, 5] },
    ])
    expect(result.geoms).toHaveLength(1)
    const g = result.geoms[0]!
    expect(g.kind).toBe('circle')
    if (g.kind === 'circle') {
      // The circumcircle of (0,0), (10,0), (5,5) has center (5, 0) and radius 5.
      expect(g.cx).toBeCloseTo(5, 6)
      expect(g.cy).toBeCloseTo(0, 6)
      expect(g.r).toBeCloseTo(5, 6)
    }
  })

  it('throws on collinear points', () => {
    expect(() => expandShapes([
      { kind: 'circle3Point', a: [0, 0], b: [5, 0], c: [10, 0] },
    ])).toThrow()
  })
})

describe('arc3Point', () => {
  it('expands to an arc through three points', () => {
    const result = expandShapes([
      { kind: 'arc3Point', a: [0, 0], b: [5, 5], c: [10, 0] },
    ])
    expect(result.geoms).toHaveLength(1)
    const g = result.geoms[0]!
    expect(g.kind).toBe('arc')
    if (g.kind === 'arc') {
      // Circumcircle of (0,0), (5,5), (10,0) has center (5, 0), radius 5.
      expect(g.cx).toBeCloseTo(5, 6)
      expect(g.cy).toBeCloseTo(0, 6)
      expect(g.r).toBeCloseTo(5, 6)
    }
  })
})

describe('ellipse3Point', () => {
  it('expands to an ellipse with major axis a-b and point c', () => {
    const result = expandShapes([
      { kind: 'ellipse3Point', a: [-5, 0], b: [5, 0], c: [0, 3] },
    ])
    expect(result.geoms).toHaveLength(1)
    const g = result.geoms[0]!
    expect(g.kind).toBe('ellipse')
    if (g.kind === 'ellipse') {
      expect(g.cx).toBeCloseTo(0, 6)
      expect(g.cy).toBeCloseTo(0, 6)
      expect(g.rx).toBeCloseTo(5, 6)
      expect(g.ry).toBeCloseTo(3, 6)
    }
  })
})

describe('arcSlot', () => {
  it('expands to an arc with given radius', () => {
    const result = expandShapes([
      { kind: 'arcSlot', a: [0, 0], b: [10, 0], r: 10 },
    ])
    expect(result.geoms).toHaveLength(1)
    const g = result.geoms[0]!
    expect(g.kind).toBe('arc')
    if (g.kind === 'arc') {
      expect(g.r).toBeCloseTo(10, 6)
    }
  })

  it('throws when radius is too small', () => {
    expect(() => expandShapes([
      { kind: 'arcSlot', a: [0, 0], b: [10, 0], r: 1 },
    ])).toThrow()
  })
})

describe('oblong', () => {
  it('expands to a closed stadium shape (2 lines + 2 arcs)', () => {
    const result = expandShapes([
      { kind: 'oblong', a: [0, 0], b: [10, 0], r: 2 },
    ])
    expect(result.geoms).toHaveLength(4)
    expect(result.geoms.filter((g) => g.kind === 'line')).toHaveLength(2)
    expect(result.geoms.filter((g) => g.kind === 'arc')).toHaveLength(2)
    // Should have coincident constraints to close the loop.
    expect(result.constraints.some((c) => c.kind === 'coincident')).toBe(true)
  })
})
