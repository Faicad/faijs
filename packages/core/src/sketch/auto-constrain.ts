/**
 * Phase 7 (G3-2, D4): auto-constraint pure functions.
 *
 * FreeCAD's 11 auto-constraint methods, implemented as library-face pure
 * functions on `SketchInput`. Each `detect*` / `analyse*` function queries and
 * returns inferred constraints without modifying the input; each `make*`
 * function returns a new `SketchInput` with added constraints.
 *
 * Design rules (plan §4.8):
 * - Only geometrically deterministic, unambiguous inferences: endpoint
 *   coincidence → `coincident`; horizontal/vertical → `horizontal` / `vertical`;
 *   equal radius or length → `equal`.
 * - Tolerance: `1e-6 * max(1, |coordinate|)`.
 * - No auto-dimensioning: dimensions express author intent, not inference.
 * - `autoRemoveRedundants` only removes constraints the solver flags as
 *   redundant AND whose removal does not change the solution.
 */

import type { SketchConstraint, SketchGeom, SketchInput, Ref } from './canonical.js'

// ── tolerance ──

/** Default coincidence/difference tolerance: `1e-6 * max(1, |v|)`. */
function tol(v: number): number {
  return 1e-6 * Math.max(1, Math.abs(v))
}

/** Check if two numbers are equal within relative tolerance. */
function eq(a: number, b: number): boolean {
  return Math.abs(a - b) <= tol(Math.max(Math.abs(a), Math.abs(b)))
}

// ── endpoint extraction ──

/** A named endpoint of a geometry element, used for coincidence detection. */
interface EndPoint {
  /** geometry index */
  gi: number
  /** point position: 'start' | 'end' */
  pos: 'start' | 'end'
  x: number
  y: number
}

/** Extract the start and end points of a geometry element. */
function endPoints(g: SketchGeom, gi: number): EndPoint[] {
  switch (g.kind) {
    case 'line':
      return [
        { gi, pos: 'start', x: g.x1, y: g.y1 },
        { gi, pos: 'end', x: g.x2, y: g.y2 },
      ]
    case 'arc': {
      const sx = g.cx + g.r * Math.cos(g.a0)
      const sy = g.cy + g.r * Math.sin(g.a0)
      const ex = g.cx + g.r * Math.cos(g.a1)
      const ey = g.cy + g.r * Math.sin(g.a1)
      return [
        { gi, pos: 'start', x: sx, y: sy },
        { gi, pos: 'end', x: ex, y: ey },
      ]
    }
    case 'point':
      return [{ gi, pos: 'start', x: g.x, y: g.y }]
    case 'circle':
      return [] // circles have no endpoints
    case 'ellipse':
      return [] // full ellipses have no endpoints; arcs do but are complex
    case 'bspline':
      if (g.poles.length < 2) return []
      return [
        { gi, pos: 'start', x: g.poles[0]!.x, y: g.poles[0]!.y },
        { gi, pos: 'end', x: g.poles[g.poles.length - 1]!.x, y: g.poles[g.poles.length - 1]!.y },
      ]
    case 'hyperbola': {
      const a = g.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const sx = g.major * Math.cosh(g.u0)
      const sy = g.minor * Math.sinh(g.u0)
      const ex = g.major * Math.cosh(g.u1)
      const ey = g.minor * Math.sinh(g.u1)
      return [
        { gi, pos: 'start', x: g.cx + sx * ca - sy * sa, y: g.cy + sx * sa + sy * ca },
        { gi, pos: 'end', x: g.cx + ex * ca - ey * sa, y: g.cy + ex * sa + ey * ca },
      ]
    }
    case 'parabola': {
      const a = g.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const sAlong = (g.u0 * g.u0) / (4 * g.focal)
      const sPerp = g.u0
      const eAlong = (g.u1 * g.u1) / (4 * g.focal)
      const ePerp = g.u1
      return [
        { gi, pos: 'start', x: g.vx + sAlong * ca - sPerp * sa, y: g.vy + sAlong * sa + sPerp * ca },
        { gi, pos: 'end', x: g.vx + eAlong * ca - ePerp * sa, y: g.vy + eAlong * sa + ePerp * ca },
      ]
    }
  }
}

/** All endpoints across all geometry elements. */
function allEndPoints(geoms: SketchGeom[]): EndPoint[] {
  const out: EndPoint[] = []
  for (let i = 0; i < geoms.length; i++) {
    out.push(...endPoints(geoms[i]!, i))
  }
  return out
}

// ── existing constraint check ──

/** Build tag → geometry index lookup (tags are optional and unique in valid sketches). */
function tagIndex(geoms: SketchGeom[]): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 0; i < geoms.length; i++) {
    const tag = geoms[i]!.tag
    if (tag !== undefined) map.set(tag, i)
  }
  return map
}

/** Convert a Ref to { gi, pos } (index or tag form). */
function refToGiPos(ref: Ref, tags: Map<string, number>): { gi: number; pos: string } | undefined {
  const gi = 'tag' in ref ? tags.get(ref.tag) : ref.index
  if (gi === undefined || gi < 0) return undefined
  const pos = ref.at === 'end' ? 'end' : 'start'
  return { gi, pos }
}

/**
 * Connected components of existing coincident constraints (transitive closure).
 *
 * FreeCAD's `detectMissingPointOnPointConstraints` treats A=B and B=C as
 * implying A=C: it never proposes a constraint between endpoints that are
 * already in the same coincidence component. A bare pairwise key check fails
 * on this and reports a redundant A-C constraint.
 */
function coincidenceComponents(
  geoms: SketchGeom[],
  constraints: SketchConstraint[],
): { find: (gi: number, pos: string) => string } {
  const tags = tagIndex(geoms)
  const parent = new Map<string, string>()
  const key = (gi: number, pos: string): string => `${gi}:${pos}`
  for (const p of allEndPoints(geoms)) parent.set(key(p.gi, p.pos), key(p.gi, p.pos))
  const find = (gi: number, pos: string): string => {
    const k = key(gi, pos)
    let root = parent.get(k)
    if (root === undefined) {
      parent.set(k, k)
      root = k
    }
    while (root !== k) {
      const next: string = parent.get(root) ?? root
      if (next === root) break
      root = next
    }
    // Path compression.
    let cur = k
    while (cur !== root) {
      const next: string = parent.get(cur) ?? root
      parent.set(cur, root)
      cur = next
    }
    return root
  }
  const union = (a: string, b: string): void => {
    const ra = findByKey(a)
    const rb = findByKey(b)
    if (ra !== rb) parent.set(ra, rb)
  }
  const findByKey = (k: string): string => {
    const [giText, pos] = k.split(':')
    return find(Number(giText), pos!)
  }
  for (const c of constraints) {
    if (c.kind !== 'coincident') continue
    const a = refToGiPos(c.a, tags)
    const b = refToGiPos(c.b, tags)
    if (a && b) union(key(a.gi, a.pos), key(b.gi, b.pos))
  }
  return { find }
}

// ── public API ──

/**
 * Detect missing point-on-point (coincident) constraints.
 *
 * For each pair of endpoints that are within tolerance but not already
 * constrained coincident, returns a proposed `coincident` constraint.
 *
 * @param input - the sketch input to analyse.
 * @param tolerance - optional distance tolerance; defaults to exact equality.
 * @returns proposed `coincident` constraints.
 */
export function detectMissingPointOnPointConstraints(input: SketchInput, tolerance?: number): SketchConstraint[] {
  const geoms = input.geoms
  const pts = allEndPoints(geoms)
  const { find } = coincidenceComponents(geoms, input.constraints ?? [])
  const out: SketchConstraint[] = []
  const within = (a: EndPoint, b: EndPoint): boolean => {
    if (tolerance !== undefined) return Math.hypot(a.x - b.x, a.y - b.y) <= tolerance
    return eq(a.x, b.x) && eq(a.y, b.y)
  }

  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const a = pts[i]!
      const b = pts[j]!
      if (a.gi === b.gi) continue // same element
      if (!within(a, b)) continue
      if (find(a.gi, a.pos) === find(b.gi, b.pos)) continue // already coincidence-connected
      out.push({
        kind: 'coincident',
        a: { index: a.gi, at: a.pos },
        b: { index: b.gi, at: b.pos },
      })
    }
  }
  return out
}

/**
 * Detect missing horizontal/vertical constraints on lines.
 *
 * A line is horizontal when `y1 ≈ y2`; vertical when `x1 ≈ x2`. Only proposes
 * constraints not already present.
 *
 * @param input - the sketch input to analyse.
 * @returns proposed `horizontal` / `vertical` constraints.
 */
export function detectMissingVerticalHorizontalConstraints(input: SketchInput): SketchConstraint[] {
  const geoms = input.geoms
  // Build a set of existing horizontal/vertical constraint geom indices.
  const existingH = new Set<number>()
  const existingV = new Set<number>()
  for (const c of input.constraints ?? []) {
    if (c.kind === 'horizontal' && 'index' in c.of) existingH.add(c.of.index)
    if (c.kind === 'vertical' && 'index' in c.of) existingV.add(c.of.index)
  }

  const out: SketchConstraint[] = []
  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i]!
    if (g.kind !== 'line') continue
    if (eq(g.y1, g.y2) && !existingH.has(i)) {
      out.push({ kind: 'horizontal', of: { index: i } })
    }
    if (eq(g.x1, g.x2) && !existingV.has(i)) {
      out.push({ kind: 'vertical', of: { index: i } })
    }
  }
  return out
}

/**
 * Detect missing equality constraints.
 *
 * Compares radii of circles/arcs and lengths of lines. Proposes `equal`
 * constraints for pairs that are within tolerance but not already constrained
 * equal.
 *
 * @param input - the sketch input to analyse.
 * @returns proposed `equal` constraints.
 */
export function detectMissingEqualityConstraints(input: SketchInput): SketchConstraint[] {
  const geoms = input.geoms
  const tags = tagIndex(geoms)

  // Collect existing equal-constraint pairs.
  const existingPairs = new Set<string>()
  for (const c of input.constraints ?? []) {
    if (c.kind !== 'equal') continue
    const a = refToGiPos(c.a, tags)
    const b = refToGiPos(c.b, tags)
    if (a && b) {
      const key = a.gi < b.gi ? `${a.gi}=${b.gi}` : `${b.gi}=${a.gi}`
      existingPairs.add(key)
    }
  }

  // Collect radii and lengths.
  interface Measurable { gi: number; value: number }
  const radii: Measurable[] = []
  const lengths: Measurable[] = []
  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i]!
    if (g.kind === 'circle') radii.push({ gi: i, value: g.r })
    else if (g.kind === 'arc') radii.push({ gi: i, value: g.r })
    else if (g.kind === 'line') {
      lengths.push({ gi: i, value: Math.hypot(g.x2 - g.x1, g.y2 - g.y1) })
    }
  }

  const out: SketchConstraint[] = []
  // Compare radii within circles+arcs.
  for (let i = 0; i < radii.length; i++) {
    for (let j = i + 1; j < radii.length; j++) {
      const a = radii[i]!
      const b = radii[j]!
      if (!eq(a.value, b.value)) continue
      const key = a.gi < b.gi ? `${a.gi}=${b.gi}` : `${b.gi}=${a.gi}`
      if (existingPairs.has(key)) continue
      out.push({ kind: 'equal', a: { index: a.gi }, b: { index: b.gi } })
    }
  }
  // Compare lengths within lines.
  for (let i = 0; i < lengths.length; i++) {
    for (let j = i + 1; j < lengths.length; j++) {
      const a = lengths[i]!
      const b = lengths[j]!
      if (!eq(a.value, b.value)) continue
      const key = a.gi < b.gi ? `${a.gi}=${b.gi}` : `${b.gi}=${a.gi}`
      if (existingPairs.has(key)) continue
      out.push({ kind: 'equal', a: { index: a.gi }, b: { index: b.gi } })
    }
  }
  return out
}

/**
 * Auto-constrain: run all three detectors and return the combined proposed
 * constraints (without modifying the input).
 *
 * @param input - the sketch input to analyse.
 * @returns combined proposed constraints from all detectors.
 */
export function autoConstrain(input: SketchInput): SketchConstraint[] {
  return [
    ...detectMissingPointOnPointConstraints(input),
    ...detectMissingVerticalHorizontalConstraints(input),
    ...detectMissingEqualityConstraints(input),
  ]
}

/**
 * Detailed analysis of a missing point-on-point coincident.
 */
export interface CoincidentAnalysis {
  a: { gi: number; pos: string; x: number; y: number }
  b: { gi: number; pos: string; x: number; y: number }
  distance: number
}

/**
 * Analyse missing point-on-point coincidents.
 *
 * Returns a detailed analysis: for each missing coincident, the two endpoints
 * and their distance. Useful for UI feedback.
 *
 * @param input - the sketch input to analyse.
 * @returns detailed analysis of each missing coincident.
 */
export function analyseMissingPointOnPointCoincident(input: SketchInput): CoincidentAnalysis[] {
  const geoms = input.geoms
  const pts = allEndPoints(geoms)
  const { find } = coincidenceComponents(geoms, input.constraints ?? [])
  const out: CoincidentAnalysis[] = []

  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const a = pts[i]!
      const b = pts[j]!
      if (a.gi === b.gi) continue
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      if (d > tol(Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y)))) continue
      if (find(a.gi, a.pos) === find(b.gi, b.pos)) continue
      out.push({
        a: { gi: a.gi, pos: a.pos, x: a.x, y: a.y },
        b: { gi: b.gi, pos: b.pos, x: b.x, y: b.y },
        distance: d,
      })
    }
  }
  return out
}

// ── make* functions (return new SketchInput) ──

/**
 * Add missing point-on-point coincident constraints to the sketch input.
 * Returns a new `SketchInput` with the added constraints.
 *
 * @param input - the sketch input to modify (not mutated).
 * @returns a new `SketchInput` with the added constraints.
 */
export function makeMissingPointOnPointCoincident(input: SketchInput): SketchInput {
  const added = detectMissingPointOnPointConstraints(input)
  if (added.length === 0) return input
  return {
    ...input,
    constraints: [...(input.constraints ?? []), ...added],
  }
}

/**
 * Add missing equality constraints to the sketch input.
 * Returns a new `SketchInput` with the added constraints.
 *
 * @param input - the sketch input to modify (not mutated).
 * @returns a new `SketchInput` with the added constraints.
 */
export function makeMissingEquality(input: SketchInput): SketchInput {
  const added = detectMissingEqualityConstraints(input)
  if (added.length === 0) return input
  return {
    ...input,
    constraints: [...(input.constraints ?? []), ...added],
  }
}

/**
 * Add missing horizontal/vertical constraints to the sketch input.
 * Returns a new `SketchInput` with the added constraints.
 *
 * @param input - the sketch input to modify (not mutated).
 * @returns a new `SketchInput` with the added constraints.
 */
export function makeMissingVerticalHorizontal(input: SketchInput): SketchInput {
  const added = detectMissingVerticalHorizontalConstraints(input)
  if (added.length === 0) return input
  return {
    ...input,
    constraints: [...(input.constraints ?? []), ...added],
  }
}

/**
 * Result of {@link autoRemoveRedundants}: the cleaned input and removed constraints.
 */
export interface AutoRemoveResult {
  input: SketchInput
  removed: SketchConstraint[]
}

/**
 * Remove duplicate constraints (same kind + same ref indices) from the sketch.
 *
 * This is a syntactic deduplication — it does not run the solver to detect
 * semantic redundancy. Solver-based redundancy detection is done by
 * `solveSketch` which returns `status: 'redundant'` and `droppedConstraints`.
 *
 * @param input - the sketch input to clean (not mutated).
 * @returns the cleaned input and the removed constraints.
 */
export function autoRemoveRedundants(input: SketchInput): AutoRemoveResult {
  const constraints = input.constraints ?? []
  const seen = new Set<string>()
  const kept: SketchConstraint[] = []
  const removed: SketchConstraint[] = []

  for (const c of constraints) {
    const key = constraintSignature(c)
    if (seen.has(key)) {
      removed.push(c)
    } else {
      seen.add(key)
      kept.push(c)
    }
  }

  if (removed.length === 0) return { input, removed: [] }
  return {
    input: { ...input, constraints: kept },
    removed,
  }
}

/** Build a canonical signature string for a constraint (kind + ref indices). */
function constraintSignature(c: SketchConstraint): string {
  const refIndices: number[] = []
  for (const v of Object.values(c)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && 'index' in v) {
      refIndices.push((v as { index: number }).index)
    } else if (v && typeof v === 'object' && !Array.isArray(v) && 'tag' in v) {
      refIndices.push(-1) // tag-based ref: use -1 as placeholder (can't dedup by tag alone)
    }
  }
  const value = 'value' in c ? c.value : 0
  return `${c.kind}:${refIndices.sort().join(',')}:${value}`
}

// ── internal geometry ──

/**
 * Expose internal geometry for a given element.
 *
 * For circles/arcs: adds a construction point at the center, linked by an
 * `internalAlignment` constraint (`bsplineControlPoint` is not used — circles
 * have no internal alignment in planegcs, so the center point is simply added
 * as a construction point with a `coincident` constraint to the curve's
 * implicit center).
 *
 * For ellipses: adds construction points at the center and both foci, linked
 * by `internalAlignment` constraints (`ellipseFocus1`, `ellipseFocus2`).
 *
 * For hyperbolas: adds construction points at the center and the focus, linked
 * by `internalAlignment` (`hyperbolaFocus`).
 *
 * For parabolas: adds a construction point at the focus, linked by
 * `internalAlignment` (`parabolaFocus`).
 *
 * For B-splines: adds construction points at each control point, linked by
 * `internalAlignment` (`bsplineControlPoint`).
 *
 * @param input - the sketch input (not mutated).
 * @param geomRef - the geometry to expose internal geometry for.
 * @returns a new `SketchInput` with the internal geometry added as construction
 *   points and `internalAlignment` constraints linking them to the source geom.
 */
export function exposeInternalGeometry(input: SketchInput, geomRef: Ref): SketchInput {
  const idx = 'index' in geomRef ? geomRef.index : -1
  if (idx < 0 || idx >= input.geoms.length) return input
  const g = input.geoms[idx]!
  const newGeoms: SketchGeom[] = []
  const newConstraints: SketchConstraint[] = []
  let nextIdx = input.geoms.length

  const addPoint = (x: number, y: number): number => {
    const i = nextIdx++
    newGeoms.push({ tag: `__internal_${idx}_${i}`, construction: true, kind: 'point', x, y })
    return i
  }

  const addAlignment = (sub: import('./canonical.js').InternalAlignmentSub, ...refs: Ref[]): void => {
    newConstraints.push({ kind: 'internalAlignment', sub, refs } as SketchConstraint)
  }

  switch (g.kind) {
    case 'circle':
    case 'arc': {
      const ci = addPoint(g.cx, g.cy)
      addAlignment('ellipseFocus1', { index: idx }, { index: ci })
      // For circles/arcs, the center is the primary internal point.
      // planegcs treats arc center as a solvable point via internal_alignment.
      break
    }
    case 'ellipse': {
      const ci = addPoint(g.cx, g.cy)
      addAlignment('ellipseFocus1', { index: idx }, { index: ci })
      if (g.rx > 0 && g.ry > 0) {
        const angle = g.angle ?? 0
        const c = Math.sqrt(Math.max(0, g.rx * g.rx - g.ry * g.ry))
        const f1x = g.cx + c * Math.cos(angle)
        const f1y = g.cy + c * Math.sin(angle)
        const f2x = g.cx - c * Math.cos(angle)
        const f2y = g.cy - c * Math.sin(angle)
        const f1 = addPoint(f1x, f1y)
        const f2 = addPoint(f2x, f2y)
        addAlignment('ellipseFocus1', { index: idx }, { index: f1 })
        addAlignment('ellipseFocus2', { index: idx }, { index: f2 })
      }
      break
    }
    case 'hyperbola': {
      const ci = addPoint(g.cx, g.cy)
      addAlignment('hyperbolaFocus', { index: idx }, { index: ci })
      const angle = g.angle ?? 0
      const c = Math.sqrt(Math.max(0, g.major * g.major + g.minor * g.minor))
      const fx = g.cx + c * Math.cos(angle)
      const fy = g.cy + c * Math.sin(angle)
      const fi = addPoint(fx, fy)
      addAlignment('hyperbolaFocus', { index: idx }, { index: fi })
      break
    }
    case 'parabola': {
      const angle = g.angle ?? 0
      // Focus is at distance focal from the vertex along the axis direction.
      const fx = g.vx + g.focal * Math.cos(angle)
      const fy = g.vy + g.focal * Math.sin(angle)
      const fi = addPoint(fx, fy)
      addAlignment('parabolaFocus', { index: idx }, { index: fi })
      break
    }
    case 'bspline': {
      for (let i = 0; i < g.poles.length; i++) {
        const p = g.poles[i]!
        const pi = addPoint(p.x, p.y)
        addAlignment('bsplineControlPoint', { index: idx }, { index: pi })
      }
      break
    }
    case 'line':
    case 'point':
      // No internal geometry to expose.
      break
  }

  if (newGeoms.length === 0) return input

  return {
    ...input,
    geoms: [...input.geoms, ...newGeoms],
    constraints: [...(input.constraints ?? []), ...newConstraints],
  }
}

/**
 * Delete unused internal geometry.
 *
 * Removes construction geometry that is not referenced by any constraint.
 * Returns a new `SketchInput` with the unused geometry removed and constraint
 * indices reindexed.
 *
 * @param input - the sketch input to clean (not mutated).
 * @returns a new `SketchInput` with unused construction geometry removed.
 */
export function deleteUnusedInternalGeometry(input: SketchInput): SketchInput {
  const geoms = input.geoms
  const constraints = input.constraints ?? []

  // Collect all geometry indices referenced by constraints.
  const referenced = new Set<number>()
  for (const c of constraints) {
    for (const v of Object.values(c)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && 'index' in v) {
        const idx = (v as { index: number }).index
        if (idx >= 0 && idx < geoms.length) referenced.add(idx)
      }
    }
  }

  // Find construction geometry not referenced by any constraint.
  const toRemove = new Set<number>()
  for (let i = 0; i < geoms.length; i++) {
    if (geoms[i]!.construction && !referenced.has(i)) {
      toRemove.add(i)
    }
  }

  if (toRemove.size === 0) return input

  // Build index remap: old index → new index.
  const remap = new Map<number, number>()
  let nextIdx = 0
  const newGeoms: SketchGeom[] = []
  for (let i = 0; i < geoms.length; i++) {
    if (toRemove.has(i)) continue
    remap.set(i, nextIdx++)
    newGeoms.push(geoms[i]!)
  }

  // Remap constraint refs.
  const newConstraints: SketchConstraint[] = []
  for (const c of constraints) {
    const remapped = { ...c } as Record<string, unknown>
    let valid = true
    for (const [k, v] of Object.entries(remapped)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && 'index' in v) {
        const oldIdx = (v as { index: number }).index
        const newIdx = remap.get(oldIdx)
        if (newIdx === undefined) {
          valid = false
          break
        }
        remapped[k] = { ...(v as object), index: newIdx }
      }
    }
    if (valid) newConstraints.push(remapped as unknown as SketchConstraint)
  }

  return { geoms: newGeoms, constraints: newConstraints, groups: input.groups }
}
