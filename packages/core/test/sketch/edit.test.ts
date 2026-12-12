/**
 * Phase 7 (G3-1, D7): sketch editing pure function tests.
 *
 * Verifies that editing functions correctly transform geometry without
 * mutating the original input, handle constraint migration, and maintain
 * index consistency.
 */
import { describe, it, expect } from 'vitest'
import {
  splitSketch, joinSketch, intersectSketch, deleteGeoms,
  cloneGeoms, rotateGeoms, mirrorGeoms, transformSketch, mergeSketch,
  trimSketch, extendSketch, offsetSketch, rectangularArraySketch,
  carbonCopy, symmetrySketch, filletSketch, chamferSketch,
} from '../../src/sketch/edit.js'
import type { SketchInput, SketchGeom } from '../../src/sketch/canonical.js'

function line(x1: number, y1: number, x2: number, y2: number): SketchGeom {
  return { kind: 'line', x1, y1, x2, y2 }
}
function circle(cx: number, cy: number, r: number): SketchGeom {
  return { kind: 'circle', cx, cy, r }
}
function point(x: number, y: number): SketchGeom {
  return { kind: 'point', x, y }
}

describe('splitSketch', () => {
  it('splits a line at a point into two lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = splitSketch(input, { edge: 0, point: { x: 5, y: 0 } })
    expect(result.input.geoms).toHaveLength(2)
    expect(result.input.geoms[0]).toMatchObject({ kind: 'line', x1: 0, y1: 0, x2: 5, y2: 0 })
    expect(result.input.geoms[1]).toMatchObject({ kind: 'line', x1: 5, y1: 0, x2: 10, y2: 0 })
    expect(result.addedGeoms).toEqual([1])
    // Should add a coincident constraint.
    expect(result.addedConstraints).toHaveLength(1)
    expect(result.addedConstraints[0]!.kind).toBe('coincident')
  })

  it('does not mutate the original input', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    splitSketch(input, { edge: 0, point: { x: 5, y: 0 } })
    expect(input.geoms).toHaveLength(1)
  })
})

describe('joinSketch', () => {
  it('joins two lines sharing a common endpoint', () => {
    const input: SketchInput = { geoms: [line(0, 0, 5, 0), line(5, 0, 10, 0)] }
    const result = joinSketch(input, { a: 0, b: 1 })
    expect(result.input.geoms).toHaveLength(1)
    expect(result.input.geoms[0]).toMatchObject({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 })
    expect(result.removedGeoms).toEqual([1])
  })

  it('returns input unchanged when no common endpoint', () => {
    const input: SketchInput = { geoms: [line(0, 0, 5, 0), line(20, 0, 30, 0)] }
    const result = joinSketch(input, { a: 0, b: 1 })
    expect(result.input.geoms).toHaveLength(2)
  })
})

describe('intersectSketch', () => {
  it('finds intersection of two crossing lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 10), line(0, 10, 10, 0)] }
    const pt = intersectSketch(input, { a: 0, b: 1 })
    expect(pt).toBeDefined()
    expect(pt!.x).toBeCloseTo(5, 10)
    expect(pt!.y).toBeCloseTo(5, 10)
  })

  it('returns undefined for parallel lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(0, 5, 10, 5)] }
    const pt = intersectSketch(input, { a: 0, b: 1 })
    expect(pt).toBeUndefined()
  })
})

describe('deleteGeoms', () => {
  it('removes geometry and reindexes constraints', () => {
    const input: SketchInput = {
      geoms: [line(0, 0, 10, 0), circle(20, 0, 5), point(30, 0)],
      constraints: [{ kind: 'horizontal', of: { index: 0 } }, { kind: 'radius', of: { index: 1 }, value: 5 }],
    }
    const result = deleteGeoms(input, { targets: [0] })
    expect(result.input.geoms).toHaveLength(2)
    // Constraint on index 0 should be dropped, constraint on index 1 remapped to 0.
    expect(result.input.constraints).toHaveLength(1)
    expect(result.input.constraints![0]).toMatchObject({ kind: 'radius', of: { index: 0 } })
  })
})

describe('cloneGeoms', () => {
  it('clones geometry with offset', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = cloneGeoms(input, { targets: [0], dx: 5, dy: 10 })
    expect(result.input.geoms).toHaveLength(2)
    expect(result.input.geoms[1]).toMatchObject({ kind: 'line', x1: 5, y1: 10, x2: 15, y2: 10 })
  })
})

describe('rotateGeoms', () => {
  it('rotates a line 90 degrees around origin', () => {
    const input: SketchInput = { geoms: [line(1, 0, 2, 0)] }
    const result = rotateGeoms(input, { targets: [0], center: { x: 0, y: 0 }, angle: Math.PI / 2 })
    const g = result.input.geoms[0]!
    expect(g.kind).toBe('line')
    if (g.kind === 'line') {
      expect(g.x1).toBeCloseTo(0, 10)
      expect(g.y1).toBeCloseTo(1, 10)
      expect(g.x2).toBeCloseTo(0, 10)
      expect(g.y2).toBeCloseTo(2, 10)
    }
  })
})

describe('mirrorGeoms', () => {
  it('mirrors a point about the Y axis', () => {
    const input: SketchInput = { geoms: [point(5, 3)] }
    const result = mirrorGeoms(input, { targets: [0], axis: { p1: { x: 0, y: 0 }, p2: { x: 0, y: 10 } } })
    expect(result.input.geoms).toHaveLength(2)
    const g = result.input.geoms[1]!
    expect(g.kind).toBe('point')
    if (g.kind === 'point') {
      expect(g.x).toBeCloseTo(-5, 10)
      expect(g.y).toBeCloseTo(3, 10)
    }
  })
})

describe('transformSketch', () => {
  it('moves geometry', () => {
    const input: SketchInput = { geoms: [point(0, 0)] }
    const result = transformSketch(input, { targets: [0], op: 'move', dx: 5, dy: 10 })
    expect(result.input.geoms[0]).toMatchObject({ kind: 'point', x: 5, y: 10 })
  })

  it('clones geometry', () => {
    const input: SketchInput = { geoms: [point(0, 0)] }
    const result = transformSketch(input, { targets: [0], op: 'clone', dx: 5, dy: 0 })
    expect(result.input.geoms).toHaveLength(2)
  })

  it('scales geometry', () => {
    const input: SketchInput = { geoms: [circle(10, 0, 5)] }
    const result = transformSketch(input, { targets: [0], op: 'scale', scale: 2, center: { x: 0, y: 0 } })
    const g = result.input.geoms[0]!
    expect(g.kind).toBe('circle')
    if (g.kind === 'circle') {
      expect(g.cx).toBeCloseTo(20, 10)
      expect(g.r).toBeCloseTo(10, 10)
    }
  })
})

describe('mergeSketch', () => {
  it('merges two sketches with constraint index remapping', () => {
    const a: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const b: SketchInput = { geoms: [line(20, 0, 30, 0)], constraints: [{ kind: 'horizontal', of: { index: 0 } }] }
    const result = mergeSketch(a, b)
    expect(result.input.geoms).toHaveLength(2)
    expect(result.input.constraints).toHaveLength(1)
    // The constraint's ref should be remapped from index 0 to index 1.
    expect(result.input.constraints![0]).toMatchObject({ kind: 'horizontal', of: { index: 1 } })
  })
})

describe('trimSketch', () => {
  it('trims line keeping start side', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = trimSketch(input, { edge: 0, limit: { x: 5, y: 0 }, keepEnd: 'start' })
    expect(result.input.geoms[0]).toMatchObject({ kind: 'line', x1: 0, y1: 0, x2: 5, y2: 0 })
  })

  it('trims line keeping end side', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = trimSketch(input, { edge: 0, limit: { x: 5, y: 0 }, keepEnd: 'end' })
    expect(result.input.geoms[0]).toMatchObject({ kind: 'line', x1: 5, y1: 0, x2: 10, y2: 0 })
  })
})

describe('extendSketch', () => {
  it('extends line from end', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = extendSketch(input, { edge: 0, length: 5 })
    expect(result.input.geoms[0]).toMatchObject({ kind: 'line', x1: 0, y1: 0, x2: 15, y2: 0 })
  })

  it('extends line from start', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = extendSketch(input, { edge: 0, length: 5, fromEnd: false })
    expect(result.input.geoms[0]).toMatchObject({ kind: 'line', x1: -5, y1: 0, x2: 10, y2: 0 })
  })
})

describe('offsetSketch', () => {
  it('offsets a line', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = offsetSketch(input, { edges: [0], distance: 5 })
    expect(result.input.geoms).toHaveLength(2)
    // Offset perpendicular (left-hand normal: (0, 1) for horizontal line).
    expect(result.input.geoms[1]).toMatchObject({ kind: 'line', x1: 0, y1: 5, x2: 10, y2: 5 })
  })

  it('offsets a circle', () => {
    const input: SketchInput = { geoms: [circle(0, 0, 5)] }
    const result = offsetSketch(input, { edges: [0], distance: 3 })
    expect(result.input.geoms[1]).toMatchObject({ kind: 'circle', cx: 0, cy: 0, r: 8 })
  })

  it('offsets an arc (radius increases by distance)', () => {
    const arcGeom: SketchGeom = { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI }
    const input: SketchInput = { geoms: [arcGeom] }
    const result = offsetSketch(input, { edges: [0], distance: 3 })
    expect(result.input.geoms).toHaveLength(2)
    expect(result.input.geoms[1]).toMatchObject({ kind: 'arc', cx: 0, cy: 0, r: 8, a0: 0, a1: Math.PI })
  })
})

describe('rectangularArraySketch', () => {
  it('creates a linear array along X axis', () => {
    const input: SketchInput = { geoms: [point(0, 0)] }
    const result = rectangularArraySketch(input, {
      targets: [0], axis: { x: 1, y: 0 }, count: 3, spacing: 10,
    })
    expect(result.input.geoms).toHaveLength(3)
    expect(result.input.geoms[0]).toMatchObject({ kind: 'point', x: 0, y: 0 })
    expect(result.input.geoms[1]).toMatchObject({ kind: 'point', x: 10, y: 0 })
    expect(result.input.geoms[2]).toMatchObject({ kind: 'point', x: 20, y: 0 })
  })

  it('accepts `constrain` and leaves constraints untouched (declarative flag, no synthesis yet)', () => {
    const g = { kind: 'horizontal', of: { index: 0 } } as const
    const input: SketchInput = { geoms: [point(0, 0)], constraints: [g as never] }
    const result = rectangularArraySketch(input, {
      targets: [0], axis: { x: 0, y: 1 }, count: 2, spacing: 5, constrain: true,
    })
    expect(result.input.geoms).toHaveLength(2)
    expect(result.input.geoms[1]).toMatchObject({ kind: 'point', x: 0, y: 5 })
    // The flag is accepted but does not add constraints today; implementing it
    // must update this assertion deliberately.
    expect(result.input.constraints).toEqual([g])
    expect(result.addedConstraints).toHaveLength(0)
  })
})

describe('carbonCopy', () => {
  it('copies geometry with placement transform', () => {
    const dest: SketchInput = { geoms: [line(0, 0, 100, 0)] }
    const src: SketchInput = { geoms: [point(5, 3), point(7, 9)] }
    const result = carbonCopy(dest, src, { dx: 10, dy: 20 })
    expect(result.input.geoms).toHaveLength(3)
    expect(result.input.geoms[1]).toMatchObject({ kind: 'point', x: 15, y: 23 })
    expect(result.input.geoms[2]).toMatchObject({ kind: 'point', x: 17, y: 29 })
    expect(result.mapping.get(0)).toBe(1)
    expect(result.mapping.get(1)).toBe(2)
  })

  it('applies `angle` then `scale` before the placement offset', () => {
    // line (1,0)→(2,0): rotate +90° → (0,1)→(0,2); scale ×2 about origin →
    // (0,2)→(0,4); then +dx/+dy → (10,22)→(10,24).
    const dest: SketchInput = { geoms: [point(0, 0)] }
    const src: SketchInput = { geoms: [line(1, 0, 2, 0)] }
    const result = carbonCopy(dest, src, { dx: 10, dy: 20, angle: Math.PI / 2, scale: 2 })
    const copied = result.input.geoms[1]!
    expect(copied.kind).toBe('line')
    if (copied.kind === 'line') {
      expect(copied.x1).toBeCloseTo(10, 9)
      expect(copied.y1).toBeCloseTo(22, 9)
      expect(copied.x2).toBeCloseTo(10, 9)
      expect(copied.y2).toBeCloseTo(24, 9)
    }
  })
})

describe('symmetrySketch', () => {
  it('mirrors geometry about a line', () => {
    const input: SketchInput = { geoms: [point(5, 0)] }
    const result = symmetrySketch(input, {
      targets: [0],
      about: { p1: { x: 0, y: 0 }, p2: { x: 0, y: 10 } },
    })
    expect(result.input.geoms).toHaveLength(2)
    expect(result.input.geoms[1]).toMatchObject({ kind: 'point', x: -5, y: 0 })
  })
})

describe('filletSketch', () => {
  it('creates a fillet arc between two perpendicular lines', () => {
    // L-shape: horizontal line (0,0)→(10,0), vertical line (10,0)→(10,10)
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(10, 0, 10, 10)] }
    const result = filletSketch(input, { a: 0, b: 1, radius: 2 })
    // Should add 1 arc.
    expect(result.addedGeoms).toHaveLength(1)
    const arcIdx = result.addedGeoms[0]!
    const g = result.input.geoms[arcIdx]
    expect(g.kind).toBe('arc')
    if (g.kind === 'arc') {
      expect(g.r).toBeCloseTo(2, 6)
      // Arc center should be at (8, 2) — 2 units from each line.
      expect(g.cx).toBeCloseTo(8, 6)
      expect(g.cy).toBeCloseTo(2, 6)
    }
    // Should add 2 coincident constraints.
    expect(result.addedConstraints).toHaveLength(2)
    expect(result.addedConstraints.every(c => c.kind === 'coincident')).toBe(true)
  })

  it('trims the original lines to tangent points', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(10, 0, 10, 10)] }
    const result = filletSketch(input, { a: 0, b: 1, radius: 2 })
    // Line A (index 0) should be trimmed: its end (at 10,0) moves to (8,0).
    const la = result.input.geoms[0]!
    if (la.kind === 'line') {
      expect(la.x2).toBeCloseTo(8, 6)
      expect(la.y2).toBeCloseTo(0, 6)
    }
    // Line B (index 1) should be trimmed: its start (at 10,0) moves to (10,2).
    const lb = result.input.geoms[1]!
    if (lb.kind === 'line') {
      expect(lb.x1).toBeCloseTo(10, 6)
      expect(lb.y1).toBeCloseTo(2, 6)
    }
  })

  it('`trim: false` keeps both lines intact and still adds the arc', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(10, 0, 10, 10)] }
    const result = filletSketch(input, { a: 0, b: 1, radius: 2, trim: false })
    expect(result.addedGeoms).toHaveLength(1)
    expect(result.input.geoms[0]).toMatchObject({ kind: 'line', x2: 10, y2: 0 })
    expect(result.input.geoms[1]).toMatchObject({ kind: 'line', x1: 10, y1: 0 })
    const arc = result.input.geoms[result.addedGeoms[0]!]!
    expect(arc.kind).toBe('arc')
    // Constraints still pin the arc ends onto the untrimmed line endpoints —
    // with trim:false those endpoints are not tangent points, so verify the
    // arc geometry only (centre 8,2, r 2) and that nothing was silently moved.
    if (arc.kind === 'arc') {
      expect(arc.cx).toBeCloseTo(8, 6)
      expect(arc.cy).toBeCloseTo(2, 6)
    }
  })

  it('returns unchanged for parallel lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(0, 5, 10, 5)] }
    const result = filletSketch(input, { a: 0, b: 1, radius: 2 })
    expect(result.addedGeoms).toHaveLength(0)
    expect(result.input.geoms).toHaveLength(2)
  })

  it('returns unchanged for non-line geometry', () => {
    const input: SketchInput = { geoms: [circle(0, 0, 5), line(0, 0, 10, 0)] }
    const result = filletSketch(input, { a: 0, b: 1, radius: 2 })
    expect(result.addedGeoms).toHaveLength(0)
  })

  it('does not mutate the original input', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(10, 0, 10, 10)] }
    filletSketch(input, { a: 0, b: 1, radius: 2 })
    expect(input.geoms).toHaveLength(2)
    expect(input.geoms[0]).toMatchObject({ kind: 'line', x2: 10, y2: 0 })
  })
})

describe('chamferSketch', () => {
  it('creates a chamfer line between two perpendicular lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(10, 0, 10, 10)] }
    const result = chamferSketch(input, { a: 0, b: 1, size: 3 })
    // Should add 1 chamfer line.
    expect(result.addedGeoms).toHaveLength(1)
    const chamferIdx = result.addedGeoms[0]!
    const g = result.input.geoms[chamferIdx]
    expect(g.kind).toBe('line')
    // Should add 2 coincident constraints.
    expect(result.addedConstraints).toHaveLength(2)
  })

  it('trims lines to chamfer points', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(10, 0, 10, 10)] }
    const result = chamferSketch(input, { a: 0, b: 1, size: 3 })
    // Line A end moves from (10,0) to (7,0) — 3 units from corner (10,0).
    const la = result.input.geoms[0]!
    if (la.kind === 'line') {
      expect(la.x2).toBeCloseTo(7, 6)
      expect(la.y2).toBeCloseTo(0, 6)
    }
    // Line B start moves from (10,0) to (10,3) — 3 units from corner.
    const lb = result.input.geoms[1]!
    if (lb.kind === 'line') {
      expect(lb.x1).toBeCloseTo(10, 6)
      expect(lb.y1).toBeCloseTo(3, 6)
    }
  })

  it('returns unchanged for parallel lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(0, 5, 10, 5)] }
    const result = chamferSketch(input, { a: 0, b: 1, size: 3 })
    expect(result.addedGeoms).toHaveLength(0)
  })
})
