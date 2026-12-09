/**
 * Phase 7 (G3-1, D7): sketch editing pure functions.
 *
 * FreeCAD's sketch editing operations, implemented as library-face pure
 * functions on `SketchInput`. Each function takes a `SketchInput` and editing
 * parameters, and returns a new `SketchInput` — they are NOT `cad.*` ops.
 *
 * Design rules (plan §4.8):
 * - Every function is a pure function: same input → same output.
 * - Constraints are handled: deleted geometry's constraints are removed;
 *   split/replaced geometry's constraints are migrated.
 * - Geometric computations requiring the kernel are stubbed with `// KERNEL:`
 *   comments — they will be wired to OCCT in a later sub-phase.
 */

import type { SketchConstraint, SketchGeom, SketchInput } from './canonical.js'

// ── helpers ──

/** 2D point. */
export type Pt2 = { x: number; y: number }

/** Geometry index remap: old index → new index. */
type IndexRemap = Map<number, number>

/**
 * Build an index remap for a set of removed geometry indices.
 * @param count - original geometry count.
 * @param removed - set of indices to remove.
 * @returns map from old index to new index.
 */
function buildRemap(count: number, removed: Set<number>): IndexRemap {
  const map = new Map<number, number>()
  let next = 0
  for (let i = 0; i < count; i++) {
    if (!removed.has(i)) map.set(i, next++)
  }
  return map
}

/**
 * Remap constraint refs from old indices to new indices.
 * Constraints referencing removed geometry are dropped.
 * @param constraints - the constraints to remap.
 * @param remap - old → new index map.
 * @returns remapped constraints.
 */
function remapConstraints(constraints: SketchConstraint[], remap: IndexRemap): SketchConstraint[] {
  const out: SketchConstraint[] = []
  for (const c of constraints) {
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
    if (valid) out.push(remapped as unknown as SketchConstraint)
  }
  return out
}

/** Line-line intersection in 2D. Returns the intersection point or undefined. */
function lineLineIntersect(p1: Pt2, p2: Pt2, p3: Pt2, p4: Pt2): Pt2 | undefined {
  const denom = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x)
  if (Math.abs(denom) < 1e-12) return undefined
  const t = ((p1.x - p3.x) * (p3.y - p4.y) - (p1.y - p3.y) * (p3.x - p4.x)) / denom
  return { x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) }
}

/** Offset a geometry element by (dx, dy). */
function offsetGeom(g: SketchGeom, dx: number, dy: number): SketchGeom {
  switch (g.kind) {
    case 'line': return { ...g, x1: g.x1 + dx, y1: g.y1 + dy, x2: g.x2 + dx, y2: g.y2 + dy }
    case 'circle': return { ...g, cx: g.cx + dx, cy: g.cy + dy }
    case 'arc': return { ...g, cx: g.cx + dx, cy: g.cy + dy }
    case 'point': return { ...g, x: g.x + dx, y: g.y + dy }
    case 'ellipse': return { ...g, cx: g.cx + dx, cy: g.cy + dy }
    case 'bspline': return { ...g, poles: g.poles.map((p) => ({ x: p.x + dx, y: p.y + dy })) }
  }
}

/** Scale a geometry element around a center point. */
function scaleGeom(g: SketchGeom, s: number, cx: number, cy: number): SketchGeom {
  const sc = (x: number, y: number): [number, number] => [cx + (x - cx) * s, cy + (y - cy) * s]
  switch (g.kind) {
    case 'line': { const [nx1, ny1] = sc(g.x1, g.y1); const [nx2, ny2] = sc(g.x2, g.y2); return { ...g, x1: nx1, y1: ny1, x2: nx2, y2: ny2 } }
    case 'circle': { const [ncx, ncy] = sc(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy, r: g.r * s } }
    case 'arc': { const [ncx, ncy] = sc(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy, r: g.r * s } }
    case 'point': { const [nx, ny] = sc(g.x, g.y); return { ...g, x: nx, y: ny } }
    case 'ellipse': { const [ncx, ncy] = sc(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy, rx: g.rx * s, ry: g.ry * s } }
    case 'bspline': return { ...g, poles: g.poles.map((p) => { const [nx, ny] = sc(p.x, p.y); return { x: nx, y: ny } }) }
  }
}

// ── edit result ──

/** Result of an editing operation. */
export interface EditResult {
  /** the new sketch input after the edit */
  input: SketchInput
  /** indices of newly added geometry (in the new input) */
  addedGeoms: number[]
  /** indices of removed geometry (in the old input) */
  removedGeoms: number[]
  /** constraints added by the edit */
  addedConstraints: SketchConstraint[]
}

// ── editing functions ──

/**
 * Split a line at a given point into two lines.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { edge: line index, point: split point }.
 * @returns the edit result with two lines replacing the original.
 */
export function splitSketch(input: SketchInput, params: { edge: number; point: Pt2 }): EditResult {
  const g = input.geoms[params.edge]
  if (!g || g.kind !== 'line') return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  const sp = params.point
  const newGeoms = [...input.geoms]
  newGeoms[params.edge] = { kind: 'line', x1: g.x1, y1: g.y1, x2: sp.x, y2: sp.y }
  newGeoms.push({ kind: 'line', x1: sp.x, y1: sp.y, x2: g.x2, y2: g.y2 })
  const newIdx = newGeoms.length - 1
  const added: SketchConstraint[] = [
    { kind: 'coincident', a: { index: params.edge, at: 'end' }, b: { index: newIdx, at: 'start' } },
  ]
  // Migrate end-point constraints from original line to new line.
  const constraints = (input.constraints ?? []).map((c): SketchConstraint => {
    const r = { ...c } as Record<string, unknown>
    for (const [k, v] of Object.entries(r)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && 'index' in v) {
        const ref = v as { index: number; at?: string }
        if (ref.index === params.edge && ref.at === 'end') r[k] = { ...ref, index: newIdx }
      }
    }
    return r as unknown as SketchConstraint
  })
  return {
    input: { geoms: newGeoms, constraints: [...constraints, ...added], groups: input.groups },
    addedGeoms: [newIdx], removedGeoms: [], addedConstraints: added,
  }
}

/**
 * Join two lines that share a common endpoint into a single line.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { a: first line index, b: second line index }.
 * @returns the edit result.
 */
export function joinSketch(input: SketchInput, params: { a: number; b: number }): EditResult {
  const la = input.geoms[params.a]
  const lb = input.geoms[params.b]
  if (!la || la.kind !== 'line' || !lb || lb.kind !== 'line') return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  const tol = 1e-6
  const same = (x1: number, y1: number, x2: number, y2: number) => Math.abs(x1 - x2) < tol && Math.abs(y1 - y2) < tol
  let nx1: number, ny1: number, nx2: number, ny2: number
  if (same(la.x2, la.y2, lb.x1, lb.y1)) { nx1 = la.x1; ny1 = la.y1; nx2 = lb.x2; ny2 = lb.y2 }
  else if (same(la.x1, la.y1, lb.x2, lb.y2)) { nx1 = lb.x1; ny1 = lb.y1; nx2 = la.x2; ny2 = la.y2 }
  else if (same(la.x1, la.y1, lb.x1, lb.y1)) { nx1 = la.x2; ny1 = la.y2; nx2 = lb.x2; ny2 = lb.y2 }
  else if (same(la.x2, la.y2, lb.x2, lb.y2)) { nx1 = la.x1; ny1 = la.y1; nx2 = lb.x1; ny2 = lb.y1 }
  else return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  const keepIdx = Math.min(params.a, params.b)
  const removeIdx = Math.max(params.a, params.b)
  const newGeoms = input.geoms.filter((_, i) => i !== removeIdx)
  newGeoms[keepIdx] = { kind: 'line', x1: nx1, y1: ny1, x2: nx2, y2: ny2 }
  const remap = buildRemap(input.geoms.length, new Set([removeIdx]))
  remap.set(removeIdx, keepIdx)
  const newConstraints = remapConstraints(input.constraints ?? [], remap)
  return { input: { geoms: newGeoms, constraints: newConstraints, groups: input.groups }, addedGeoms: [], removedGeoms: [removeIdx], addedConstraints: [] }
}

/**
 * Find the intersection point of two lines.
 *
 * @param input - the sketch input.
 * @param params - { a: first line index, b: second line index }.
 * @returns the intersection point, or undefined if lines are parallel.
 */
export function intersectSketch(input: SketchInput, params: { a: number; b: number }): Pt2 | undefined {
  const la = input.geoms[params.a]
  const lb = input.geoms[params.b]
  if (!la || la.kind !== 'line' || !lb || lb.kind !== 'line') return undefined
  return lineLineIntersect(
    { x: la.x1, y: la.y1 }, { x: la.x2, y: la.y2 },
    { x: lb.x1, y: lb.y1 }, { x: lb.x2, y: lb.y2 },
  )
}

/**
 * Delete geometry from the sketch and reindex constraints.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { targets: geometry indices to delete }.
 * @returns the edit result.
 */
export function deleteGeoms(input: SketchInput, params: { targets: number[] }): EditResult {
  const removed = new Set(params.targets)
  const newGeoms = input.geoms.filter((_, i) => !removed.has(i))
  const remap = buildRemap(input.geoms.length, removed)
  const newConstraints = remapConstraints(input.constraints ?? [], remap)
  return { input: { geoms: newGeoms, constraints: newConstraints, groups: input.groups }, addedGeoms: [], removedGeoms: [...removed], addedConstraints: [] }
}

/**
 * Clone geometry elements with an offset.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { targets: indices, dx, dy: offset }.
 * @returns the edit result.
 */
export function cloneGeoms(input: SketchInput, params: { targets: number[]; dx: number; dy: number }): EditResult {
  const added: SketchGeom[] = []
  for (const idx of params.targets) {
    const g = input.geoms[idx]
    if (g) added.push(offsetGeom(g, params.dx, params.dy))
  }
  return { input: { geoms: [...input.geoms, ...added], constraints: input.constraints, groups: input.groups }, addedGeoms: added.map((_, i) => input.geoms.length + i), removedGeoms: [], addedConstraints: [] }
}

/**
 * Rotate geometry elements around a center point.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { targets: indices, center: rotation center, angle: radians }.
 * @returns the edit result.
 */
export function rotateGeoms(input: SketchInput, params: { targets: number[]; center: Pt2; angle: number }): EditResult {
  const cos = Math.cos(params.angle)
  const sin = Math.sin(params.angle)
  const rot = (x: number, y: number): [number, number] => {
    const dx = x - params.center.x
    const dy = y - params.center.y
    return [params.center.x + dx * cos - dy * sin, params.center.y + dx * sin + dy * cos]
  }
  const newGeoms = input.geoms.map((g, i) => {
    if (!params.targets.includes(i)) return g
    switch (g.kind) {
      case 'line': { const [nx1, ny1] = rot(g.x1, g.y1); const [nx2, ny2] = rot(g.x2, g.y2); return { ...g, x1: nx1, y1: ny1, x2: nx2, y2: ny2 } }
      case 'circle': { const [ncx, ncy] = rot(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy } }
      case 'arc': { const [ncx, ncy] = rot(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy } }
      case 'point': { const [nx, ny] = rot(g.x, g.y); return { ...g, x: nx, y: ny } }
      case 'ellipse': { const [ncx, ncy] = rot(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy } }
      case 'bspline': return { ...g, poles: g.poles.map((p) => { const [nx, ny] = rot(p.x, p.y); return { x: nx, y: ny } }) }
    }
  })
  return { input: { geoms: newGeoms, constraints: input.constraints, groups: input.groups }, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
}

/**
 * Mirror geometry elements about a line, adding mirrored copies.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { targets: indices, axis: { p1, p2 } }.
 * @returns the edit result with mirrored copies added.
 */
export function mirrorGeoms(input: SketchInput, params: { targets: number[]; axis: { p1: Pt2; p2: Pt2 } }): EditResult {
  const added: SketchGeom[] = []
  for (const idx of params.targets) {
    const g = input.geoms[idx]
    if (!g) continue
    const mirror = (x: number, y: number): [number, number] => {
      const dx = params.axis.p2.x - params.axis.p1.x
      const dy = params.axis.p2.y - params.axis.p1.y
      const len2 = dx * dx + dy * dy
      if (len2 < 1e-12) return [x, y]
      const t = ((x - params.axis.p1.x) * dx + (y - params.axis.p1.y) * dy) / len2
      return [2 * (params.axis.p1.x + t * dx) - x, 2 * (params.axis.p1.y + t * dy) - y]
    }
    switch (g.kind) {
      case 'line': { const [nx1, ny1] = mirror(g.x1, g.y1); const [nx2, ny2] = mirror(g.x2, g.y2); added.push({ ...g, x1: nx1, y1: ny1, x2: nx2, y2: ny2 }); break }
      case 'circle': { const [ncx, ncy] = mirror(g.cx, g.cy); added.push({ ...g, cx: ncx, cy: ncy }); break }
      case 'arc': { const [ncx, ncy] = mirror(g.cx, g.cy); added.push({ ...g, cx: ncx, cy: ncy, a0: -g.a1, a1: -g.a0 }); break }
      case 'point': { const [nx, ny] = mirror(g.x, g.y); added.push({ ...g, x: nx, y: ny }); break }
      case 'ellipse': { const [ncx, ncy] = mirror(g.cx, g.cy); added.push({ ...g, cx: ncx, cy: ncy, angle: -(g.angle ?? 0) }); break }
      case 'bspline': added.push({ ...g, poles: g.poles.map((p) => { const [nx, ny] = mirror(p.x, p.y); return { x: nx, y: ny } }) }); break
    }
  }
  return { input: { geoms: [...input.geoms, ...added], constraints: input.constraints, groups: input.groups }, addedGeoms: added.map((_, i) => input.geoms.length + i), removedGeoms: [], addedConstraints: [] }
}

/**
 * Transform geometry elements (move, clone, scale).
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { targets, op: 'move'|'clone'|'scale', dx, dy, scale, center }.
 * @returns the edit result.
 */
export function transformSketch(input: SketchInput, params: {
  targets: number[]
  op: 'move' | 'clone' | 'scale'
  dx?: number; dy?: number; scale?: number; center?: Pt2
}): EditResult {
  if (params.op === 'move') {
    const newGeoms = input.geoms.map((g, i) => params.targets.includes(i) ? offsetGeom(g, params.dx ?? 0, params.dy ?? 0) : g)
    return { input: { geoms: newGeoms, constraints: input.constraints, groups: input.groups }, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  }
  if (params.op === 'clone') return cloneGeoms(input, { targets: params.targets, dx: params.dx ?? 0, dy: params.dy ?? 0 })
  // scale
  const c = params.center ?? { x: 0, y: 0 }
  const s = params.scale ?? 1
  const newGeoms = input.geoms.map((g, i) => params.targets.includes(i) ? scaleGeom(g, s, c.x, c.y) : g)
  return { input: { geoms: newGeoms, constraints: input.constraints, groups: input.groups }, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
}

/**
 * Merge two sketches into one.
 *
 * @param input - the primary sketch input.
 * @param other - the sketch to merge in.
 * @returns the edit result.
 */
export function mergeSketch(input: SketchInput, other: SketchInput): EditResult {
  const offset = input.geoms.length
  const newGeoms = [...input.geoms, ...other.geoms]
  const remapped: SketchConstraint[] = (other.constraints ?? []).map((c) => {
    const r = { ...c } as Record<string, unknown>
    for (const [k, v] of Object.entries(r)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && 'index' in v) {
        r[k] = { ...(v as object), index: (v as { index: number }).index + offset }
      }
    }
    return r as unknown as SketchConstraint
  })
  return { input: { geoms: newGeoms, constraints: [...(input.constraints ?? []), ...remapped], groups: input.groups }, addedGeoms: other.geoms.map((_, i) => offset + i), removedGeoms: [], addedConstraints: remapped }
}

/**
 * Fillet (round) the corner between two lines.
 *
 * KERNEL: Full fillet computation requires finding the tangent arc center
 * and tangent points on both lines. Stub for now.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { a, b: line indices, radius, trim }.
 * @returns the edit result.
 */
export function filletSketch(input: SketchInput, params: { a: number; b: number; radius: number; trim?: boolean }): EditResult {
  // KERNEL: Stub — full implementation will use OCCT tangent arc computation.
  void params
  return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
}

/**
 * Chamfer the corner between two lines.
 *
 * KERNEL: Same dependency as fillet. Stub for now.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { a, b: line indices, size: chamfer distance }.
 * @returns the edit result.
 */
export function chamferSketch(input: SketchInput, params: { a: number; b: number; size: number }): EditResult {
  // KERNEL: Stub.
  void params
  return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
}

/**
 * Trim a line at an intersection point.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { edge: line index, limit: trim point, keepEnd: which side to keep }.
 * @returns the edit result.
 */
export function trimSketch(input: SketchInput, params: { edge: number; limit: Pt2; keepEnd: 'start' | 'end' }): EditResult {
  const g = input.geoms[params.edge]
  if (!g || g.kind !== 'line') return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  const newGeoms = [...input.geoms]
  newGeoms[params.edge] = params.keepEnd === 'start'
    ? { ...g, x2: params.limit.x, y2: params.limit.y }
    : { ...g, x1: params.limit.x, y1: params.limit.y }
  return { input: { geoms: newGeoms, constraints: input.constraints, groups: input.groups }, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
}

/**
 * Extend a line by a given length.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { edge: line index, length, fromEnd }.
 * @returns the edit result.
 */
export function extendSketch(input: SketchInput, params: { edge: number; length: number; fromEnd?: boolean }): EditResult {
  const g = input.geoms[params.edge]
  if (!g || g.kind !== 'line') return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  const dx = g.x2 - g.x1, dy = g.y2 - g.y1
  const len = Math.hypot(dx, dy)
  if (len < 1e-12) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  const ux = dx / len, uy = dy / len
  const newGeoms = [...input.geoms]
  if (params.fromEnd !== false) {
    newGeoms[params.edge] = { ...g, x2: g.x2 + ux * params.length, y2: g.y2 + uy * params.length }
  } else {
    newGeoms[params.edge] = { ...g, x1: g.x1 - ux * params.length, y1: g.y1 - uy * params.length }
  }
  return { input: { geoms: newGeoms, constraints: input.constraints, groups: input.groups }, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
}

/**
 * Offset a set of edges by a distance.
 *
 * KERNEL: Offset of arbitrary curves requires kernel support. Lines and
 * circles are handled directly.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { edges: indices, distance }.
 * @returns the edit result.
 */
export function offsetSketch(input: SketchInput, params: { edges: number[]; distance: number }): EditResult {
  const added: SketchGeom[] = []
  for (const idx of params.edges) {
    const g = input.geoms[idx]
    if (!g) continue
    if (g.kind === 'line') {
      const dx = g.x2 - g.x1, dy = g.y2 - g.y1
      const len = Math.hypot(dx, dy)
      if (len < 1e-12) continue
      const nx = -dy / len * params.distance, ny = dx / len * params.distance
      added.push({ kind: 'line', x1: g.x1 + nx, y1: g.y1 + ny, x2: g.x2 + nx, y2: g.y2 + ny })
    } else if (g.kind === 'circle') {
      added.push({ ...g, r: g.r + params.distance })
    }
    // KERNEL: arc/ellipse/bspline offset requires kernel support.
  }
  return { input: { geoms: [...input.geoms, ...added], constraints: input.constraints, groups: input.groups }, addedGeoms: added.map((_, i) => input.geoms.length + i), removedGeoms: [], addedConstraints: [] }
}

/**
 * Create a rectangular array of geometry elements.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { targets, axis, count, spacing, constrain }.
 * @returns the edit result.
 */
export function rectangularArraySketch(input: SketchInput, params: {
  targets: number[]; axis: Pt2; count: number; spacing: number; constrain?: boolean
}): EditResult {
  const added: SketchGeom[] = []
  const baseLen = input.geoms.length
  for (let n = 1; n < params.count; n++) {
    const dx = params.axis.x * params.spacing * n
    const dy = params.axis.y * params.spacing * n
    for (const idx of params.targets) {
      const g = input.geoms[idx]
      if (g) added.push(offsetGeom(g, dx, dy))
    }
  }
  return { input: { geoms: [...input.geoms, ...added], constraints: input.constraints, groups: input.groups }, addedGeoms: added.map((_, i) => baseLen + i), removedGeoms: [], addedConstraints: [] }
}

/**
 * Carbon copy: copy geometry from another sketch with a placement transform.
 *
 * @param input - the source sketch input.
 * @param source - the sketch to copy from.
 * @param placement - { dx, dy, angle, scale } transform.
 * @returns the edit result with an index mapping.
 */
export function carbonCopy(input: SketchInput, source: SketchInput, placement: { dx: number; dy: number; angle?: number; scale?: number }): EditResult & { mapping: Map<number, number> } {
  const offset = input.geoms.length
  const angle = placement.angle ?? 0
  const scale = placement.scale ?? 1
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const mapping = new Map<number, number>()
  const added = source.geoms.map((g, i) => {
    const rot = (x: number, y: number): [number, number] => [x * cos - y * sin, x * sin + y * cos]
    const transformed = scaleGeom(
      (() => {
        switch (g.kind) {
          case 'line': { const [nx1, ny1] = rot(g.x1, g.y1); const [nx2, ny2] = rot(g.x2, g.y2); return { ...g, x1: nx1, y1: ny1, x2: nx2, y2: ny2 } as SketchGeom }
          case 'circle': return { ...g, cx: rot(g.cx, g.cy)[0], cy: rot(g.cx, g.cy)[1] } as SketchGeom
          case 'arc': return { ...g, cx: rot(g.cx, g.cy)[0], cy: rot(g.cx, g.cy)[1] } as SketchGeom
          case 'point': { const [nx, ny] = rot(g.x, g.y); return { ...g, x: nx, y: ny } as SketchGeom }
          case 'ellipse': return { ...g, cx: rot(g.cx, g.cy)[0], cy: rot(g.cx, g.cy)[1] } as SketchGeom
          case 'bspline': return { ...g, poles: g.poles.map((p) => { const [nx, ny] = rot(p.x, p.y); return { x: nx, y: ny } }) } as SketchGeom
        }
      })(),
      scale, 0, 0,
    )
    const result = offsetGeom(transformed, placement.dx, placement.dy)
    mapping.set(i, offset + i)
    return result
  })
  return { input: { geoms: [...input.geoms, ...added], constraints: input.constraints, groups: input.groups }, addedGeoms: added.map((_, i) => offset + i), removedGeoms: [], addedConstraints: [], mapping }
}

/**
 * Symmetry (mirror) copy of geometry elements about a line.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { targets, about: { p1, p2 } }.
 * @returns the edit result with mirrored copies added.
 */
export function symmetrySketch(input: SketchInput, params: { targets: number[]; about: { p1: Pt2; p2: Pt2 } }): EditResult {
  return mirrorGeoms(input, { targets: params.targets, axis: params.about })
}
