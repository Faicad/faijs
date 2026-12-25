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
 * - Geometric computations that can be done with 2D analytic geometry (line
 *   fillet, line-arc/circle fillet, chamfer, arc offset) are implemented
 *   directly. Operations that require the kernel (ellipse/bspline offset)
 *   are stubbed with `// KERNEL:` comments.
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
    case 'hyperbola': return { ...g, cx: g.cx + dx, cy: g.cy + dy }
    case 'parabola': return { ...g, vx: g.vx + dx, vy: g.vy + dy }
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
    case 'hyperbola': { const [ncx, ncy] = sc(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy, major: g.major * s, minor: g.minor * s } }
    case 'parabola': { const [nvx, nvy] = sc(g.vx, g.vy); return { ...g, vx: nvx, vy: nvy, focal: g.focal * s } }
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
      case 'hyperbola': { const [ncx, ncy] = rot(g.cx, g.cy); return { ...g, cx: ncx, cy: ncy } }
      case 'parabola': { const [nvx, nvy] = rot(g.vx, g.vy); return { ...g, vx: nvx, vy: nvy } }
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

/** Normalise angle to (-π, π]. */
function wrapAngle(a: number): number {
  while (a <= -Math.PI) a += 2 * Math.PI
  while (a > Math.PI) a -= 2 * Math.PI
  return a
}

/** Angular distance from `ang` to an arc's sweep (0 when inside the sweep). */
function angleDistanceToArc(ang: number, arc: { a0: number; a1: number; ccw?: boolean }): number {
  const sweepRaw = arc.ccw === false
    ? wrapAngle(arc.a1 - arc.a0) > 0 ? wrapAngle(arc.a1 - arc.a0) - 2 * Math.PI : wrapAngle(arc.a1 - arc.a0)
    : wrapAngle(arc.a1 - arc.a0) < 0 ? wrapAngle(arc.a1 - arc.a0) + 2 * Math.PI : wrapAngle(arc.a1 - arc.a0)
  // Accept either orientation if ccw is omitted.
  const rel = wrapAngle(ang - arc.a0)
  const absSweep = Math.abs(sweepRaw) || 2 * Math.PI
  const dir = arc.ccw === false || sweepRaw < 0 ? -1 : 1
  const t = dir > 0 ? (rel < 0 ? rel + 2 * Math.PI : rel) : (rel > 0 ? rel - 2 * Math.PI : rel)
  if (Math.abs(t) <= absSweep) return 0
  return Math.min(Math.abs(t), Math.abs(Math.abs(t) - 2 * Math.PI)) * 1
}

/**
 * Analytic line-arc / line-circle fillet. Returns the fillet arc plus the
 * trimmed line (and trimmed arc when applicable). The fillet centre lies on
 * an offset line at distance r from the line and on a circle concentric with
 * the curve of radius R+r (external tangency) or |R-r| (internal tangency).
 */
function filletLineCurve(
  line: Extract<SketchGeom, { kind: 'line' }>,
  curve: Extract<SketchGeom, { kind: 'arc' | 'circle' }>,
  r: number,
): { arc: Extract<SketchGeom, { kind: 'arc' }>; line: Extract<SketchGeom, { kind: 'line' }>; curve: SketchGeom; lineAtStart: boolean; curveAtStart: boolean; tangentPoint: Pt2; curvePoint: Pt2 } | undefined {
  const dx = line.x2 - line.x1
  const dy = line.y2 - line.y1
  const len = Math.hypot(dx, dy)
  if (len < 1e-12) return undefined
  const ux = dx / len
  const uy = dy / len
  const nx = -uy
  const ny = ux
  const C = { x: curve.cx, y: curve.cy }
  const R = curve.r
  const D = R + r
  if (R < 1e-9 || Math.abs(R - r) < 1e-9) return undefined

  let best: { score: number; O: Pt2; T: Pt2; Q: Pt2; tLine: number; distC: number } | undefined
  for (const tangency of [D, Math.abs(R - r)]) {
    const sign = tangency === D ? 1 : -1
    for (const side of [1, -1]) {
      // |p1 + t*u + side*r*n - C|^2 = tangency^2
      const px = line.x1 + side * r * nx - C.x
      const py = line.y1 + side * r * ny - C.y
      const b = 2 * (px * ux + py * uy)
      const c = px * px + py * py - tangency * tangency
      const disc = b * b - 4 * c
      if (disc < -1e-9) continue
      const sq = Math.sqrt(Math.max(0, disc))
      for (const t of [(-b - sq) / 2, (-b + sq) / 2]) {
        const O = { x: line.x1 + side * r * nx + t * ux, y: line.y1 + side * r * ny + t * uy }
        const vx = O.x - C.x
        const vy = O.y - C.y
        const vlen = Math.hypot(vx, vy)
        if (vlen < 1e-9) continue
        const Q = { x: C.x + (vx / vlen) * R, y: C.y + (vy / vlen) * R }
        const T = { x: line.x1 + t * ux, y: line.y1 + t * uy }
        // Score: how far the tangent points fall outside the actual segments.
        const outsideLine = t < 0 ? -t : t > len ? t - len : 0
        let outsideCurve = 0
        if (curve.kind === 'arc') {
          const qa = Math.atan2(Q.y - C.y, Q.x - C.x)
          outsideCurve = angleDistanceToArc(qa, curve)
        }
        // Prefer the internal-tangency branch only when it stays close.
        const score = outsideLine + outsideCurve * Math.abs(R - r) + Math.abs(tangency - D) * 0.01
        if (!best || score < best.score) best = { score, O, T, Q, tLine: t, distC: sign }
      }
    }
  }
  if (!best) return undefined
  const { O, T, Q, tLine } = best
  const aT = Math.atan2(T.y - O.y, T.x - O.x)
  const aQ = Math.atan2(Q.y - O.y, Q.x - O.x)
  const diff = wrapAngle(aQ - aT)
  const ccw = diff > 0
  const arc: Extract<SketchGeom, { kind: 'arc' }> = { kind: 'arc', cx: O.x, cy: O.y, r, a0: aT, a1: aQ, ccw }
  const newLine: Extract<SketchGeom, { kind: 'line' }> = { ...line }
  const lineAtStart = tLine < len / 2
  if (lineAtStart) { newLine.x1 = T.x; newLine.y1 = T.y }
  else { newLine.x2 = T.x; newLine.y2 = T.y }

  let newCurve: SketchGeom = curve
  let curveAtStart = false
  if (curve.kind === 'arc') {
    const qa = Math.atan2(Q.y - C.y, Q.x - C.x)
    const dStart = Math.abs(wrapAngle(qa - curve.a0))
    const dEnd = Math.abs(wrapAngle(qa - curve.a1))
    curveAtStart = dStart <= dEnd
    newCurve = curveAtStart ? { ...curve, a0: qa } : { ...curve, a1: qa }
  }
  return { arc, line: newLine, curve: newCurve, lineAtStart, curveAtStart, tangentPoint: T, curvePoint: Q }
}

/**
 * Fillet (round) the corner between two lines or a line and a circle/arc.
 *
 * Computes the tangent arc that rounds the corner where the geoms meet
 * (or would meet if extended). The arc is tangent to both curves, with the
 * given radius. When `trim` is true (default), the original curves are
 * shortened to end at the tangent points.
 *
 * This is pure 2D analytic geometry — no kernel needed.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { a, b: geometry indices, radius, trim }.
 * @returns the edit result: added arc + coincident constraints; curves trimmed.
 */
export function filletSketch(input: SketchInput, params: { a: number; b: number; radius: number; trim?: boolean }): EditResult {
  const ga = input.geoms[params.a]
  const gb = input.geoms[params.b]
  if (!ga || !gb) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }

  const r = params.radius
  if (r <= 0) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  const trim = params.trim !== false

  // Line–arc / line–circle fillet (analytic).
  if ((ga.kind === 'line' && (gb.kind === 'arc' || gb.kind === 'circle')) ||
      (gb.kind === 'line' && (ga.kind === 'arc' || ga.kind === 'circle'))) {
    const lineIdx = ga.kind === 'line' ? params.a : params.b
    const curveIdx = ga.kind === 'line' ? params.b : params.a
    const line = input.geoms[lineIdx]
    const curve = input.geoms[curveIdx]
    if (line.kind !== 'line' || (curve.kind !== 'arc' && curve.kind !== 'circle')) {
      return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
    }
    const f = filletLineCurve(line, curve, r)
    if (!f) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
    const newGeoms = [...input.geoms]
    if (trim) {
      newGeoms[lineIdx] = f.line
      newGeoms[curveIdx] = f.curve
    }
    newGeoms.push(f.arc)
    const arcIdx = newGeoms.length - 1
    const lineAt = f.lineAtStart ? 'start' : 'end'
    const added: SketchConstraint[] = [
      { kind: 'coincident', a: { index: lineIdx, at: lineAt }, b: { index: arcIdx, at: 'start' } },
    ]
    if (curve.kind === 'arc') {
      added.push({ kind: 'coincident', a: { index: curveIdx, at: f.curveAtStart ? 'start' : 'end' }, b: { index: arcIdx, at: 'end' } })
    } else {
      added.push({ kind: 'tangent', a: { index: arcIdx }, b: { index: curveIdx } })
    }
    return {
      input: { geoms: newGeoms, constraints: [...(input.constraints ?? []), ...added], groups: input.groups },
      addedGeoms: [arcIdx],
      removedGeoms: [],
      addedConstraints: added,
    }
  }

  if (ga.kind !== 'line' || gb.kind !== 'line') {
    return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  }

  // Direction vectors of each line (unit).
  const dax = ga.x2 - ga.x1, day = ga.y2 - ga.y1
  const dbx = gb.x2 - gb.x1, dby = gb.y2 - gb.y1
  const laLen = Math.hypot(dax, day)
  const lbLen = Math.hypot(dbx, dby)
  if (laLen < 1e-12 || lbLen < 1e-12) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }

  // Find the intersection point of the two infinite lines.
  const ip = lineLineIntersect(
    { x: ga.x1, y: ga.y1 }, { x: ga.x2, y: ga.y2 },
    { x: gb.x1, y: gb.y1 }, { x: gb.x2, y: gb.y2 },
  )
  if (!ip) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] } // parallel

  // Half-angle between the two direction vectors (from intersection point
  // towards the line endpoints that are closest to ip).
  // We need the directions from ip towards each line's segment.
  // Use the FARTHER endpoint — the near endpoint may coincide with ip.
  const distA1 = Math.hypot(ga.x1 - ip.x, ga.y1 - ip.y)
  const distA2 = Math.hypot(ga.x2 - ip.x, ga.y2 - ip.y)
  // Direction from ip along line A towards the segment (using the far endpoint).
  const aFarIs1 = distA1 > distA2
  const vax = aFarIs1 ? (ga.x1 - ip.x) / (distA1 || 1) : (ga.x2 - ip.x) / (distA2 || 1)
  const vay = aFarIs1 ? (ga.y1 - ip.y) / (distA1 || 1) : (ga.y2 - ip.y) / (distA2 || 1)

  const distB1 = Math.hypot(gb.x1 - ip.x, gb.y1 - ip.y)
  const distB2 = Math.hypot(gb.x2 - ip.x, gb.y2 - ip.y)
  const bFarIs1 = distB1 > distB2
  const vbx = bFarIs1 ? (gb.x1 - ip.x) / (distB1 || 1) : (gb.x2 - ip.x) / (distB2 || 1)
  const vby = bFarIs1 ? (gb.y1 - ip.y) / (distB1 || 1) : (gb.y2 - ip.y) / (distB2 || 1)

  // Which endpoint is closer to ip (for trimming later).
  const aNearIs1 = !aFarIs1
  const bNearIs1 = !bFarIs1

  // Angle between the two directions from ip.
  const dot = vax * vbx + vay * vby
  const angle = Math.acos(Math.max(-1, Math.min(1, dot)))
  if (angle < 1e-9 || Math.abs(Math.PI - angle) < 1e-9) {
    return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] } // degenerate
  }

  const halfAngle = angle / 2
  // Distance from intersection to tangent point along each line.
  const tanDist = r / Math.tan(halfAngle)
  // Distance from intersection to arc center along bisector.
  const centerDist = r / Math.sin(halfAngle)

  // Bisector direction (normalized sum of the two direction vectors from ip).
  let bx = vax + vbx
  let by = vay + vby
  const bLen = Math.hypot(bx, by)
  if (bLen < 1e-12) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  bx /= bLen
  by /= bLen

  // The arc center is on the bisector. The sign of centerDist depends on
  // which side the fillet arc is on — we want the arc on the same side as
  // the two line segments (between them). The bisector already points there.
  const cx = ip.x + bx * centerDist
  const cy = ip.y + by * centerDist

  // Tangent points: along each line from ip towards the segment.
  const tax = ip.x + vax * tanDist
  const tay = ip.y + vay * tanDist
  const tbx = ip.x + vbx * tanDist
  const tby = ip.y + vby * tanDist

  // Arc angles: from center to tangent points.
  const a0 = Math.atan2(tay - cy, tax - cx)
  const a1 = Math.atan2(tby - cy, tbx - cx)

  // Determine CCW: the cross product of (center→ta) × (center→tb) tells us.
  const crossArc = (tax - cx) * (tby - cy) - (tay - cy) * (tbx - cx)
  const ccw = crossArc > 0

  // Build the new geometry.
  const newGeoms = [...input.geoms]

  // Tangent point refs for constraints (reassigned in trim block).
  let aEndRef: { at: 'end' | 'start' } = { at: aNearIs1 ? 'start' : 'end' }
  let bEndRef: { at: 'end' | 'start' } = { at: bNearIs1 ? 'start' : 'end' }

  if (trim) {
    // Trim line A: the endpoint closer to ip moves to tangent point ta.
    if (aNearIs1) {
      newGeoms[params.a] = { ...ga, x1: tax, y1: tay }
      aEndRef = { at: 'start' }
    } else {
      newGeoms[params.a] = { ...ga, x2: tax, y2: tay }
      aEndRef = { at: 'end' }
    }
    // Trim line B similarly.
    if (bNearIs1) {
      newGeoms[params.b] = { ...gb, x1: tbx, y1: tby }
      bEndRef = { at: 'start' }
    } else {
      newGeoms[params.b] = { ...gb, x2: tbx, y2: tby }
      bEndRef = { at: 'end' }
    }
  }

  // Add the fillet arc.
  const arcGeom: SketchGeom = { kind: 'arc', cx, cy, r, a0, a1, ccw }
  newGeoms.push(arcGeom)
  const arcIdx = newGeoms.length - 1

  // Coincident constraints: arc start/end with the trimmed line endpoints.
  const added: SketchConstraint[] = [
    // Arc start point coincides with line A's trimmed endpoint.
    { kind: 'coincident', a: { index: params.a, at: aEndRef.at }, b: { index: arcIdx, at: 'start' } },
    // Arc end point coincides with line B's trimmed endpoint.
    { kind: 'coincident', a: { index: params.b, at: bEndRef.at }, b: { index: arcIdx, at: 'end' } },
  ]

  return {
    input: { geoms: newGeoms, constraints: [...(input.constraints ?? []), ...added], groups: input.groups },
    addedGeoms: [arcIdx],
    removedGeoms: [],
    addedConstraints: added,
  }
}

/**
 * Chamfer the corner between two lines.
 *
 * Creates a beveled edge connecting two points, one on each line, at the
 * given chamfer distance from the corner (intersection point). When the
 * lines do not physically intersect, their extensions are used to find the
 * corner.
 *
 * For line-line chamfer this is pure 2D analytic geometry — no kernel needed.
 *
 * @param input - the sketch input to edit (not mutated).
 * @param params - { a, b: line indices, size: chamfer distance from corner }.
 * @returns the edit result: added chamfer line + coincident constraints.
 */
export function chamferSketch(input: SketchInput, params: { a: number; b: number; size: number }): EditResult {
  const ga = input.geoms[params.a]
  const gb = input.geoms[params.b]
  if (!ga || !gb) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }
  if (ga.kind !== 'line' || gb.kind !== 'line') return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }

  const size = params.size
  if (size <= 0) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] }

  // Find intersection of the two infinite lines.
  const ip = lineLineIntersect(
    { x: ga.x1, y: ga.y1 }, { x: ga.x2, y: ga.y2 },
    { x: gb.x1, y: gb.y1 }, { x: gb.x2, y: gb.y2 },
  )
  if (!ip) return { input, addedGeoms: [], removedGeoms: [], addedConstraints: [] } // parallel

  // Direction from ip towards each line's segment.
  // Use the FARTHER endpoint — the near endpoint may coincide with ip.
  const distA1 = Math.hypot(ga.x1 - ip.x, ga.y1 - ip.y)
  const distA2 = Math.hypot(ga.x2 - ip.x, ga.y2 - ip.y)
  const distB1 = Math.hypot(gb.x1 - ip.x, gb.y1 - ip.y)
  const distB2 = Math.hypot(gb.x2 - ip.x, gb.y2 - ip.y)

  // Far endpoint for direction, near endpoint for trimming.
  const aFarIs1 = distA1 > distA2
  const bFarIs1 = distB1 > distB2
  const aNearIs1 = !aFarIs1
  const bNearIs1 = !bFarIs1

  const aDirX = aFarIs1 ? (ga.x1 - ip.x) / (distA1 || 1) : (ga.x2 - ip.x) / (distA2 || 1)
  const aDirY = aFarIs1 ? (ga.y1 - ip.y) / (distA1 || 1) : (ga.y2 - ip.y) / (distA2 || 1)
  const bDirX = bFarIs1 ? (gb.x1 - ip.x) / (distB1 || 1) : (gb.x2 - ip.x) / (distB2 || 1)
  const bDirY = bFarIs1 ? (gb.y1 - ip.y) / (distB1 || 1) : (gb.y2 - ip.y) / (distB2 || 1)

  // Chamfer points: distance `size` from the corner along each line.
  const cax = ip.x + aDirX * size
  const cay = ip.y + aDirY * size
  const cbx = ip.x + bDirX * size
  const cby = ip.y + bDirY * size

  // Trim the lines to the chamfer points.
  const newGeoms = [...input.geoms]
  const aEndRef: 'start' | 'end' = aNearIs1 ? 'start' : 'end'
  const bEndRef: 'start' | 'end' = bNearIs1 ? 'start' : 'end'

  if (aNearIs1) {
    newGeoms[params.a] = { ...ga, x1: cax, y1: cay }
  } else {
    newGeoms[params.a] = { ...ga, x2: cax, y2: cay }
  }
  if (bNearIs1) {
    newGeoms[params.b] = { ...gb, x1: cbx, y1: cby }
  } else {
    newGeoms[params.b] = { ...gb, x2: cbx, y2: cby }
  }

  // Add the chamfer line.
  const chamferLine: SketchGeom = { kind: 'line', x1: cax, y1: cay, x2: cbx, y2: cby }
  newGeoms.push(chamferLine)
  const chamferIdx = newGeoms.length - 1

  const added: SketchConstraint[] = [
    { kind: 'coincident', a: { index: params.a, at: aEndRef }, b: { index: chamferIdx, at: 'start' } },
    { kind: 'coincident', a: { index: params.b, at: bEndRef }, b: { index: chamferIdx, at: 'end' } },
  ]

  return {
    input: { geoms: newGeoms, constraints: [...(input.constraints ?? []), ...added], groups: input.groups },
    addedGeoms: [chamferIdx],
    removedGeoms: [],
    addedConstraints: added,
  }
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
    } else if (g.kind === 'arc') {
      // Arc offset: radius changes, center stays the same.
      // The angles are preserved — only the radius shifts.
      added.push({ ...g, r: g.r + params.distance })
    }
    // KERNEL: ellipse/bspline offset requires kernel support (non-uniform
    // offset of a conic or NURBS is not a simple radius shift).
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
          case 'hyperbola': return { ...g, cx: rot(g.cx, g.cy)[0], cy: rot(g.cx, g.cy)[1] } as SketchGeom
          case 'parabola': return { ...g, vx: rot(g.vx, g.vy)[0], vy: rot(g.vx, g.vy)[1] } as SketchGeom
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
