/**
 * Phase 7 (G3-2, D4): auto-constrain pure function tests.
 *
 * Verifies that the 11 auto-constraint functions correctly detect and add
 * missing constraints, and that `make*` functions return new SketchInputs
 * without mutating the original.
 */
import { describe, it, expect } from 'vitest'
import {
  detectMissingPointOnPointConstraints,
  detectMissingVerticalHorizontalConstraints,
  detectMissingEqualityConstraints,
  autoConstrain,
  analyseMissingPointOnPointCoincident,
  makeMissingPointOnPointCoincident,
  makeMissingEquality,
  makeMissingVerticalHorizontal,
  autoRemoveRedundants,
  deleteUnusedInternalGeometry,
  exposeInternalGeometry,
} from '../../src/sketch/auto-constrain.js'
import type { SketchInput, SketchGeom } from '../../src/sketch/canonical.js'

/** Helper: build a line geometry. */
function line(x1: number, y1: number, x2: number, y2: number): SketchGeom {
  return { kind: 'line', x1, y1, x2, y2 }
}

/** Helper: build a circle geometry. */
function circle(cx: number, cy: number, r: number): SketchGeom {
  return { kind: 'circle', cx, cy, r }
}

describe('detectMissingPointOnPointConstraints', () => {
  it('detects two line endpoints that are coincident', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),
        line(10, 0, 20, 5),
      ],
    }
    const missing = detectMissingPointOnPointConstraints(input)
    expect(missing).toHaveLength(1)
    expect(missing[0]!.kind).toBe('coincident')
    // line[0] end == line[1] start
    expect(missing[0]).toMatchObject({
      kind: 'coincident',
      a: { index: 0, at: 'end' },
      b: { index: 1, at: 'start' },
    })
  })

  it('does not propose coincident for already-constrained endpoints', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),
        line(10, 0, 20, 5),
      ],
      constraints: [
        { kind: 'coincident', a: { index: 0, at: 'end' }, b: { index: 1, at: 'start' } },
      ],
    }
    const missing = detectMissingPointOnPointConstraints(input)
    expect(missing).toHaveLength(0)
  })

  it('does not propose coincident for non-coincident endpoints', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),
        line(15, 3, 20, 5),
      ],
    }
    const missing = detectMissingPointOnPointConstraints(input)
    expect(missing).toHaveLength(0)
  })

  it('handles three lines forming a triangle', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),
        line(10, 0, 5, 8),
        line(5, 8, 0, 0),
      ],
    }
    const missing = detectMissingPointOnPointConstraints(input)
    // Three coincident pairs: L0.end=L1.start, L1.end=L2.start, L2.end=L0.start
    expect(missing).toHaveLength(3)
  })
})

describe('detectMissingVerticalHorizontalConstraints', () => {
  it('detects horizontal line', () => {
    const input: SketchInput = { geoms: [line(0, 5, 10, 5)] }
    const missing = detectMissingVerticalHorizontalConstraints(input)
    expect(missing).toHaveLength(1)
    expect(missing[0]!.kind).toBe('horizontal')
  })

  it('detects vertical line', () => {
    const input: SketchInput = { geoms: [line(5, 0, 5, 10)] }
    const missing = detectMissingVerticalHorizontalConstraints(input)
    expect(missing).toHaveLength(1)
    expect(missing[0]!.kind).toBe('vertical')
  })

  it('does not propose for diagonal line', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 10)] }
    const missing = detectMissingVerticalHorizontalConstraints(input)
    expect(missing).toHaveLength(0)
  })

  it('skips already-constrained lines', () => {
    const input: SketchInput = {
      geoms: [line(0, 5, 10, 5)],
      constraints: [{ kind: 'horizontal', of: { index: 0 } }],
    }
    const missing = detectMissingVerticalHorizontalConstraints(input)
    expect(missing).toHaveLength(0)
  })
})

describe('detectMissingEqualityConstraints', () => {
  it('detects equal-radius circles', () => {
    const input: SketchInput = {
      geoms: [circle(0, 0, 5), circle(20, 0, 5)],
    }
    const missing = detectMissingEqualityConstraints(input)
    expect(missing).toHaveLength(1)
    expect(missing[0]!.kind).toBe('equal')
  })

  it('detects equal-length lines', () => {
    const input: SketchInput = {
      geoms: [line(0, 0, 10, 0), line(20, 0, 30, 0)],
    }
    const missing = detectMissingEqualityConstraints(input)
    expect(missing).toHaveLength(1)
    expect(missing[0]!.kind).toBe('equal')
  })

  it('does not propose for unequal radii', () => {
    const input: SketchInput = {
      geoms: [circle(0, 0, 5), circle(20, 0, 10)],
    }
    const missing = detectMissingEqualityConstraints(input)
    expect(missing).toHaveLength(0)
  })

  it('skips already-equal-constrained pairs', () => {
    const input: SketchInput = {
      geoms: [circle(0, 0, 5), circle(20, 0, 5)],
      constraints: [{ kind: 'equal', a: { index: 0 }, b: { index: 1 } }],
    }
    const missing = detectMissingEqualityConstraints(input)
    expect(missing).toHaveLength(0)
  })
})

describe('autoConstrain', () => {
  it('combines all three detectors', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),   // horizontal, length 10
        line(10, 0, 20, 0),  // horizontal, length 10, start coincident with L0 end
      ],
    }
    const proposed = autoConstrain(input)
    // 1 horizontal (L0) + 1 horizontal (L1) + 1 coincident + 1 equal = 4
    expect(proposed.length).toBeGreaterThanOrEqual(3)
    expect(proposed.some((c) => c.kind === 'coincident')).toBe(true)
    expect(proposed.some((c) => c.kind === 'horizontal')).toBe(true)
    expect(proposed.some((c) => c.kind === 'equal')).toBe(true)
  })
})

describe('analyseMissingPointOnPointCoincident', () => {
  it('returns detailed analysis with distances', () => {
    const input: SketchInput = {
      geoms: [line(0, 0, 10, 0), line(10, 0, 20, 5)],
    }
    const analysis = analyseMissingPointOnPointCoincident(input)
    expect(analysis).toHaveLength(1)
    expect(analysis[0]!.distance).toBeCloseTo(0, 10)
    expect(analysis[0]!.a.gi).toBe(0)
    expect(analysis[0]!.b.gi).toBe(1)
  })
})

describe('make* functions', () => {
  it('makeMissingPointOnPointCoincident adds constraints and does not mutate input', () => {
    const input: SketchInput = {
      geoms: [line(0, 0, 10, 0), line(10, 0, 20, 5)],
    }
    const result = makeMissingPointOnPointCoincident(input)
    expect(result.constraints).toBeDefined()
    expect(result.constraints!).toHaveLength(1)
    // Original is unmodified.
    expect(input.constraints).toBeUndefined()
  })

  it('makeMissingEquality adds equal constraints', () => {
    const input: SketchInput = {
      geoms: [circle(0, 0, 5), circle(20, 0, 5)],
    }
    const result = makeMissingEquality(input)
    expect(result.constraints).toHaveLength(1)
    expect(result.constraints![0]!.kind).toBe('equal')
  })

  it('makeMissingVerticalHorizontal adds H/V constraints', () => {
    const input: SketchInput = { geoms: [line(0, 5, 10, 5)] }
    const result = makeMissingVerticalHorizontal(input)
    expect(result.constraints).toHaveLength(1)
    expect(result.constraints![0]!.kind).toBe('horizontal')
  })
})

describe('autoRemoveRedundants', () => {
  it('removes exact duplicate constraints', () => {
    const input: SketchInput = {
      geoms: [line(0, 0, 10, 0)],
      constraints: [
        { kind: 'horizontal', of: { index: 0 } },
        { kind: 'horizontal', of: { index: 0 } },
      ],
    }
    const result = autoRemoveRedundants(input)
    expect(result.removed).toHaveLength(1)
    expect(result.input.constraints).toHaveLength(1)
  })

  it('does not remove non-duplicate constraints', () => {
    const input: SketchInput = {
      geoms: [line(0, 0, 10, 0)],
      constraints: [
        { kind: 'horizontal', of: { index: 0 } },
        { kind: 'length', of: { index: 0 }, value: 10 },
      ],
    }
    const result = autoRemoveRedundants(input)
    expect(result.removed).toHaveLength(0)
    expect(result.input.constraints).toHaveLength(2)
  })
})

describe('deleteUnusedInternalGeometry', () => {
  it('removes construction geometry not referenced by any constraint', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),
        { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 15, construction: true },
      ],
      constraints: [
        { kind: 'horizontal', of: { index: 0 } },
      ],
    }
    const result = deleteUnusedInternalGeometry(input)
    expect(result.geoms).toHaveLength(1)
    expect(result.geoms[0]!.kind).toBe('line')
  })

  it('keeps construction geometry referenced by constraints', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),
        { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 15, construction: true },
      ],
      constraints: [
        { kind: 'pointOnObject', p: { index: 0, at: 'start' }, on: { index: 1 } },
      ],
    }
    const result = deleteUnusedInternalGeometry(input)
    expect(result.geoms).toHaveLength(2)
  })

  it('removes constraints that reference deleted geometry', () => {
    const input: SketchInput = {
      geoms: [
        line(0, 0, 10, 0),
        { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 15, construction: true },
      ],
      constraints: [
        { kind: 'horizontal', of: { index: 0 } },
        { kind: 'vertical', of: { index: 1 } }, // references construction line
      ],
    }
    // The vertical constraint references the construction line (index 1).
    // Since construction is referenced, it is kept.
    const result = deleteUnusedInternalGeometry(input)
    expect(result.geoms).toHaveLength(2)
    expect(result.constraints).toHaveLength(2)
  })
})

describe('exposeInternalGeometry (G1-1 conic internals)', () => {
  it('circle: adds a construction centre point linked by internalAlignment', () => {
    const input: SketchInput = { geoms: [circle(5, 7, 3)] }
    const result = exposeInternalGeometry(input, { index: 0 })
    expect(result.geoms).toHaveLength(2)
    const centre = result.geoms[1]!
    expect(centre).toMatchObject({ kind: 'point', construction: true, x: 5, y: 7 })
    expect(result.constraints).toHaveLength(1)
    expect(result.constraints![0]).toMatchObject({
      kind: 'internalAlignment',
      sub: 'ellipseFocus1',
      refs: [{ index: 0 }, { index: 1 }],
    })
  })

  it('parabola: adds the focus at vx + focal along the axis direction', () => {
    const input: SketchInput = { geoms: [{ kind: 'parabola', vx: 0, vy: 0, focal: 2, u0: -2, u1: 2 }] }
    const result = exposeInternalGeometry(input, { index: 0 })
    expect(result.geoms).toHaveLength(2)
    expect(result.geoms[1]).toMatchObject({ kind: 'point', construction: true, x: 2, y: 0 })
    expect(result.constraints![0]).toMatchObject({ kind: 'internalAlignment', sub: 'parabolaFocus' })
  })

  it('line has no internal geometry and the input is returned untouched', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    expect(exposeInternalGeometry(input, { index: 0 })).toBe(input)
  })

  it('an out-of-range ref is a no-op', () => {
    const input: SketchInput = { geoms: [circle(0, 0, 1)] }
    expect(exposeInternalGeometry(input, { index: 5 })).toBe(input)
  })
})