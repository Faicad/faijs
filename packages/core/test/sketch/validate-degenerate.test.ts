/**
 * Phase 8 (G3-3): degenerate geometry detection tests.
 */
import { describe, it, expect } from 'vitest'
import { detectDegenerateGeoms, removeDegenerateGeoms } from '../../src/sketch/validate-degenerate.js'
import type { SketchInput, SketchGeom } from '../../src/sketch/canonical.js'

function line(x1: number, y1: number, x2: number, y2: number): SketchGeom {
  return { kind: 'line', x1, y1, x2, y2 }
}
function point(x: number, y: number): SketchGeom {
  return { kind: 'point', x, y }
}
function circle(cx: number, cy: number, r: number): SketchGeom {
  return { kind: 'circle', cx, cy, r }
}

describe('detectDegenerateGeoms', () => {
  it('detects zero-length lines', () => {
    const input: SketchInput = { geoms: [line(5, 5, 5, 5)] }
    const result = detectDegenerateGeoms(input)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]!.type).toBe('zeroLengthLine')
    expect(result.removeIndices).toContain(0)
  })

  it('does not flag valid lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = detectDegenerateGeoms(input)
    expect(result.issues).toHaveLength(0)
    expect(result.removeIndices).toHaveLength(0)
  })

  it('detects duplicate points', () => {
    const input: SketchInput = { geoms: [point(5, 3), point(5, 3)] }
    const result = detectDegenerateGeoms(input)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]!.type).toBe('duplicatePoint')
    expect(result.removeIndices).toContain(1)
  })

  it('does not flag distinct points', () => {
    const input: SketchInput = { geoms: [point(5, 3), point(7, 9)] }
    const result = detectDegenerateGeoms(input)
    expect(result.issues).toHaveLength(0)
  })

  it('detects overlapping collinear lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0), line(5, 0, 15, 0)] }
    const result = detectDegenerateGeoms(input)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]!.type).toBe('selfIntersect')
  })

  it('does not flag crossing non-collinear lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 10), line(0, 10, 10, 0)] }
    const result = detectDegenerateGeoms(input)
    expect(result.issues).toHaveLength(0)
  })

  it('does not flag collinear non-overlapping lines', () => {
    const input: SketchInput = { geoms: [line(0, 0, 5, 0), line(10, 0, 15, 0)] }
    const result = detectDegenerateGeoms(input)
    expect(result.issues).toHaveLength(0)
  })
})

describe('removeDegenerateGeoms', () => {
  it('removes zero-length lines and reindexes constraints', () => {
    const input: SketchInput = {
      geoms: [line(0, 0, 10, 0), line(5, 5, 5, 5), circle(20, 0, 5)],
      constraints: [{ kind: 'radius', of: { index: 2 }, value: 5 }],
    }
    const result = removeDegenerateGeoms(input)
    expect(result.input.geoms).toHaveLength(2)
    expect(result.removed).toContain(1)
    // Constraint should be remapped from index 2 to index 1.
    expect(result.input.constraints![0]).toMatchObject({ kind: 'radius', of: { index: 1 } })
  })

  it('returns input unchanged when no degenerates', () => {
    const input: SketchInput = { geoms: [line(0, 0, 10, 0)] }
    const result = removeDegenerateGeoms(input)
    expect(result.input.geoms).toHaveLength(1)
    expect(result.removed).toHaveLength(0)
  })
})
