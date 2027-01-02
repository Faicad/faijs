/**
 * organiseBlueprints — classify a set of closed 2D profiles into
 * Blueprint / CompoundBlueprint / Blueprints.
 *
 * Delegates nested classification to the shared pure-2D `classifyNested`
 * implementation (same core used by DXF/SVG contour grouping). Each Blueprint
 * supplies sampled points for area/bbox ordering plus exact `isInside` probing
 * so curved profiles keep the existing exact containment semantics.
 *
 * @module
 */
import { Blueprint } from './blueprint'
import { CompoundBlueprint } from './compound-blueprint'
import { Blueprints } from './blueprints'
import { curveBounds, evaluateCurve2d } from './curve2d'
import { sampleCurveSequence } from './contours'
import { classifyNested, computeSignedArea, type ClassifiableSubpath } from './nesting'

function blueprintToSubpath(blueprint: Blueprint): ClassifiableSubpath {
  const points = sampleCurveSequence(blueprint.curves).map(([x, y]) => ({ x, y }))
  const bb = blueprint.boundingBox
  const firstCurve = blueprint.curves[0]!
  const bounds = curveBounds(firstCurve)
  const probePoint = evaluateCurve2d(firstCurve, (bounds.first + bounds.last) / 2)
  return {
    points,
    bbox: { minX: bb.xMin, minY: bb.yMin, maxX: bb.xMax, maxY: bb.yMax },
    signedArea: computeSignedArea(points),
    probe: { x: probePoint[0], y: probePoint[1] },
    containsPoint: (pt) => blueprint.isInside([pt.x, pt.y]),
  }
}

/**
 * Groups blueprints so holes nest inside their outer boundaries.
 * The outer boundary of a CompoundBlueprint is blueprints[0]; holes follow.
 * Does not handle profiles that cross each other (same contract as brepjs).
 * @param blueprints - the profiles to classify into outer boundaries and holes.
 * @returns the organised Blueprints, grouping nested holes into CompoundBlueprint profiles.
 */
export function organiseBlueprints(blueprints: Blueprint[]): Blueprints {
  if (blueprints.length === 0) return new Blueprints([])
  const subpaths = blueprints.map(blueprintToSubpath)
  const groups = classifyNested(subpaths)
  // Keep top-level output deterministic in source outer order (classifyNested
  // itself emits groups by descending area).
  const ordered = [...groups].sort((a, b) => a.outerIdx - b.outerIdx)
  return new Blueprints(
    ordered.map((group) => {
      const outer = blueprints[group.outerIdx]!
      if (group.holes.length === 0) return outer
      // Keep holes deterministic in original input order (outer is always first).
      const holes = [...group.holes].sort((a, b) => a - b)
      return new CompoundBlueprint([outer, ...holes.map((i) => blueprints[i]!)])
    }),
  )
}

// re-export container types for convenience
export type { Blueprint, CompoundBlueprint, Blueprints }
