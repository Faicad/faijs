/**
 * Phase 8 (G3-3): degenerate geometry detection and removal.
 *
 * Pure functions that detect and remove degenerate geometry from a sketch:
 * - Zero-length lines (start == end)
 * - Duplicate points (same coordinates)
 * - Self-intersecting lines (overlapping collinear segments)
 *
 * This module is deliberately separate from `verify.ts` (which compares solve
 * results to stored coordinates). The two have different responsibilities.
 */

import type { SketchInput, SketchConstraint } from './canonical.js'

// ── types ──

/** Type of degeneracy detected. */
export type DegenerateType = 'zeroLengthLine' | 'duplicatePoint' | 'selfIntersect'

/** A detected degenerate geometry issue. */
export interface DegenerateIssue {
  /** index of the problematic geometry */
  geomIndex: number
  /** type of degeneracy */
  type: DegenerateType
  /** human-readable description */
  description: string
  /** for selfIntersect: the index of the other geometry it intersects */
  otherIndex?: number
}

/** Result of degenerate detection. */
export interface DegenerateDetectionResult {
  /** all detected issues */
  issues: DegenerateIssue[]
  /** indices of geometries that should be removed */
  removeIndices: number[]
}

// ── tolerance ──

const TOL = 1e-9

// ── public API ──

/**
 * Detect degenerate geometries in a sketch.
 *
 * Checks for:
 * - Zero-length lines (start ≈ end within tolerance)
 * - Duplicate points (same coordinates as another point)
 * - Self-intersecting line pairs (overlapping collinear segments)
 *
 * @param input - the sketch input to check.
 * @returns detection result with issues and indices to remove.
 */
export function detectDegenerateGeoms(input: SketchInput): DegenerateDetectionResult {
  const geoms = input.geoms
  const issues: DegenerateIssue[] = []
  const removeIndices = new Set<number>()

  // Check for zero-length lines.
  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i]!
    if (g.kind === 'line') {
      const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1)
      if (len < TOL) {
        issues.push({
          geomIndex: i,
          type: 'zeroLengthLine',
          description: `Line ${i} has zero length (${len.toFixed(2e-9)})`,
        })
        removeIndices.add(i)
      }
    }
  }

  // Check for duplicate points.
  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i]!
    if (g.kind !== 'point') continue
    if (removeIndices.has(i)) continue
    for (let j = i + 1; j < geoms.length; j++) {
      const g2 = geoms[j]!
      if (g2.kind !== 'point') continue
      if (removeIndices.has(j)) continue
      const d = Math.hypot(g.x - g2.x, g.y - g2.y)
      if (d < TOL) {
        issues.push({
          geomIndex: j,
          type: 'duplicatePoint',
          description: `Point ${j} duplicates point ${i}`,
        })
        removeIndices.add(j)
      }
    }
  }

  // Check for self-intersecting line pairs (proper overlap, not just crossing).
  for (let i = 0; i < geoms.length; i++) {
    const a = geoms[i]!
    if (a.kind !== 'line') continue
    if (removeIndices.has(i)) continue
    for (let j = i + 1; j < geoms.length; j++) {
      const b = geoms[j]!
      if (b.kind !== 'line') continue
      if (removeIndices.has(j)) continue
      if (linesOverlap(a, b)) {
        issues.push({
          geomIndex: i,
          type: 'selfIntersect',
          description: `Line ${i} overlaps line ${j}`,
          otherIndex: j,
        })
        // Don't auto-remove overlapping lines — the caller decides which to keep.
      }
    }
  }

  return { issues, removeIndices: [...removeIndices] }
}

/**
 * Remove degenerate geometries from a sketch.
 *
 * Removes geometries flagged by {@link detectDegenerateGeoms} and remaps
 * constraint indices accordingly.
 *
 * @param input - the sketch input to clean (not mutated).
 * @returns the cleaned sketch input and the removed indices.
 */
export function removeDegenerateGeoms(input: SketchInput): {
  input: SketchInput
  removed: number[]
  issues: DegenerateIssue[]
} {
  const detection = detectDegenerateGeoms(input)
  if (detection.removeIndices.length === 0) {
    return { input, removed: [], issues: detection.issues }
  }

  const removed = new Set(detection.removeIndices)
  const newGeoms = input.geoms.filter((_, i) => !removed.has(i))

  // Build remap.
  const remap = new Map<number, number>()
  let nextIdx = 0
  for (let i = 0; i < input.geoms.length; i++) {
    if (!removed.has(i)) remap.set(i, nextIdx++)
  }

  // Remap constraints, dropping those referencing removed geometry.
  const newConstraints: SketchConstraint[] = []
  for (const c of input.constraints ?? []) {
    const remapped = { ...c } as Record<string, unknown>
    let valid = true
    for (const [k, v] of Object.entries(remapped)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && 'index' in v) {
        const oldIdx = (v as { index: number }).index
        const newIdx = remap.get(oldIdx)
        if (newIdx === undefined) { valid = false; break }
        remapped[k] = { ...(v as object), index: newIdx }
      }
    }
    if (valid) newConstraints.push(remapped as unknown as SketchConstraint)
  }

  return {
    input: { geoms: newGeoms, constraints: newConstraints, groups: input.groups },
    removed: detection.removeIndices,
    issues: detection.issues,
  }
}

// ── helpers ──

/** Check if two line segments overlap (are collinear and share a segment). */
function linesOverlap(a: { x1: number; y1: number; x2: number; y2: number }, b: { x1: number; y1: number; x2: number; y2: number }): boolean {
  // Check collinearity via cross product.
  const cross = (a.x2 - a.x1) * (b.y2 - b.y1) - (a.y2 - a.y1) * (b.x2 - b.x1)
  if (Math.abs(cross) > TOL) return false // not collinear

  // Project both segments onto the direction of line a.
  const dx = a.x2 - a.x1
  const dy = a.y2 - a.y1
  const len2 = dx * dx + dy * dy
  if (len2 < TOL) return false // a is degenerate

  const tA1 = 0 // a starts at 0
  const tA2 = 1 // a ends at 1
  const tB1 = ((b.x1 - a.x1) * dx + (b.y1 - a.y1) * dy) / len2
  const tB2 = ((b.x2 - a.x1) * dx + (b.y2 - a.y1) * dy) / len2

  const tBMin = Math.min(tB1, tB2)
  const tBMax = Math.max(tB1, tB2)

  // Check overlap: [tBMin, tBMax] intersects [tA1, tA2] with positive length.
  const overlapMin = Math.max(tA1, tBMin)
  const overlapMax = Math.min(tA2, tBMax)
  return overlapMax - overlapMin > TOL
}
