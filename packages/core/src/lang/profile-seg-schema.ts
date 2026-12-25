/**
 * Profile segment schema — pure-data field rules shared by the runtime
 * (`api/profile.ts`) and the static `check` preflight (`lang/metadata-extractor.ts`).
 *
 * Zero imports on purpose: both layers can use it without dependency cycles.
 */

/** Supported segment kind names. */
export const KNOWN_SEGMENT_KINDS: ReadonlySet<string> = new Set([
  'line', 'arc', 'centerAngleArc', 'centerSweepArc', 'centerStartEndArc',
  'threePointArc', 'radiusArc', 'sagittaArc', 'tangentArc', 'tangentRadiusArc',
  'spline', 'ellipse', 'hyperbola', 'parabola',
])

/** Field rule for one arc-like segment kind. */
export interface ArcFieldRule {
  required: readonly string[]
  optional?: readonly string[]
  enums?: Record<string, readonly string[]>
  booleans?: readonly string[]
}

/** Field rules per arc-like kind (`line`, `spline`, `ellipse` etc. are not listed). */
export const ARC_FIELD_RULES: Record<string, ArcFieldRule> = {
  arc: {
    required: ['cx', 'cy', 'radius', 'startAngle', 'endAngle', 'ccw'],
    optional: ['x1', 'y1', 'x2', 'y2'],
    booleans: ['ccw'],
  },
  centerAngleArc: {
    required: ['cx', 'cy', 'radius', 'startAngle', 'endAngle', 'ccw'],
    booleans: ['ccw'],
  },
  centerSweepArc: { required: ['cx', 'cy', 'radius', 'startAngle', 'sweepAngle'] },
  centerStartEndArc: {
    required: ['cx', 'cy', 'x1', 'y1', 'x2', 'y2', 'direction'],
    optional: ['fit'],
    enums: { direction: ['short', 'long', 'ccw', 'cw'], fit: ['strict', 'endpoints'] },
  },
  threePointArc: { required: ['x1', 'y1', 'xm', 'ym', 'x2', 'y2'] },
  radiusArc: {
    required: ['x1', 'y1', 'x2', 'y2', 'radius', 'side'],
    optional: ['span'],
    enums: { side: ['left', 'right'], span: ['short', 'long'] },
  },
  sagittaArc: { required: ['x1', 'y1', 'x2', 'y2', 'sagitta'] },
  tangentArc: { required: ['x1', 'y1', 'tx', 'ty', 'x2', 'y2'] },
  tangentRadiusArc: { required: ['x1', 'y1', 'tx', 'ty', 'radius', 'sweepAngle'] },
}

/** Structured result of validating one segment's fields. */
export interface ProfileSegIssue {
  code: 'E_PROFILE_SEG_FIELD' | 'E_PROFILE_SEG_UNKNOWN_KIND'
  message: string
  hint?: string
}

/**
 * Validate one profile segment object's `kind` and fields.
 * @param seg - raw segment value.
 * @param loopIndex - zero-based contour index (for messages).
 * @param segIndex - zero-based segment index (for messages).
 * @returns issue when invalid, null when valid.
 */
export function checkProfileSegmentShape(seg: unknown, loopIndex: number, segIndex: number): ProfileSegIssue | null {
  const where = `contour ${loopIndex} segment ${segIndex}`
  if (!seg || typeof seg !== 'object' || Array.isArray(seg)) {
    return { code: 'E_PROFILE_SEG_FIELD', message: `${where} must be an object` }
  }
  const record = seg as Record<string, unknown>
  const kind = record.kind
  if (typeof kind !== 'string' || !KNOWN_SEGMENT_KINDS.has(kind)) {
    const kindText = String(kind)
    const leaked = kindText.startsWith('__ctx.')
      ? ` (internal identifier rewrite leaked into segment kind; report your segments expression)`
      : ''
    return {
      code: 'E_PROFILE_SEG_UNKNOWN_KIND',
      message: `${where} has unknown kind "${kindText}"${leaked}; expected one of ${[...KNOWN_SEGMENT_KINDS].join(', ')}`,
    }
  }
  const rule = ARC_FIELD_RULES[kind]
  if (!rule) return null
  const required = [...rule.required]
  const optional = [...(rule.optional ?? [])]
  const allowed = [...required, ...optional]
  const keys = Object.keys(record).filter((k) => k !== 'kind')
  const missing = required.filter((k) => record[k] === undefined || record[k] === null)
  const unsupported = keys.filter((k) => !allowed.includes(k))

  // Report missing required fields AND unsupported extras in one message so the
  // author fixes both in a single edit instead of hitting them one at a time.
  const hints: string[] = []
  if (missing.length > 0 || unsupported.length > 0) {
    const parts: string[] = []
    if (missing.length > 0) {
      parts.push(
        `missing required field(s) for kind "${kind}": ${missing.join(', ')} ` +
        `(valid optional fields: ${optional.length > 0 ? optional.join(', ') : '(none)'})`,
      )
    }
    if (unsupported.length > 0) {
      parts.push(`unsupported field(s) for kind "${kind}": ${unsupported.join(', ')}`)
    }
    for (const key of unsupported) {
      if (key === 'clockwise' || key === 'cww' || key === 'cw') {
        hints.push(
          `'clockwise' was replaced by boolean 'ccw' with INVERTED polarity (ccw: false corresponds to clockwise: true). ` +
          `Changing kind "arc" to "centerAngleArc" alone is not enough; also provide cx, cy, radius, startAngle, endAngle (in radians).`,
        )
      }
      if (key === 'radius' && kind === 'centerStartEndArc') {
        hints.push('radius is derived from the endpoints and center: drop "radius" and keep cx, cy, x1, y1, x2, y2, direction')
      }
      if (key === 'clockwise' && kind !== 'arc') {
        break
      }
    }
    const extraLine = unsupported.length > 0 || missing.length > 0
      ? `; required: ${required.join(', ')}, optional: ${optional.length > 0 ? optional.join(', ') : '(none)'}`
      : ''
    return {
      code: 'E_PROFILE_SEG_FIELD',
      message: `${where} (${kind}) ${parts.join('; ')}${extraLine}`,
      ...(hints.length > 0 ? { hint: [...new Set(hints)].join(' ') } : {}),
    }
  }

  for (const key of allowed) {
    const value = record[key]
    if (value === undefined) continue
    const enumVals = rule.enums?.[key]
    if (enumVals) {
      if (typeof value !== 'string' || !enumVals.includes(value)) {
        return {
          code: 'E_PROFILE_SEG_FIELD',
          message: `${where} (${kind}) field "${key}" must be one of ${enumVals.join(' | ')}, got ${JSON.stringify(value)}`,
        }
      }
      continue
    }
    if (rule.booleans?.includes(key)) {
      if (typeof value !== 'boolean') {
        return { code: 'E_PROFILE_SEG_FIELD', message: `${where} (${kind}) field "${key}" must be boolean` }
      }
      continue
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { code: 'E_PROFILE_SEG_FIELD', message: `${where} (${kind}) field "${key}" must be a finite number` }
    }
  }
  return null
}

/** One self/intra-contour overlap issue for pure line loops. */
export interface LineLoopIssue {
  segA: number
  segB: number
  point?: [number, number]
  overlap: boolean
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

/**
 * Static self-intersection check for an all-line closed loop (pure numbers).
 * Handles non-adjacent crossings, adjacent collinear overlap (duplicate edge),
 * and non-adjacent collinear overlap.
 * @param segs - segment list with numeric endpoints.
 * @returns first issue found, or null when the loop is simple.
 */
export function checkLineLoopSelfIntersection(
  segs: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>,
): LineLoopIssue | null {
  const n = segs.length
  const eps = 1e-9
  const near = (ax: number, ay: number, bx: number, by: number): boolean => Math.hypot(ax - bx, ay - by) <= 1e-7
  for (let i = 0; i < n; i++) {
    const a = segs[i]!
    for (let j = i + 1; j < n; j++) {
      const b = segs[j]!
      const adjacent = j === i + 1 || (i === 0 && j === n - 1)
      const rx = a.x2 - a.x1
      const ry = a.y2 - a.y1
      const sx = b.x2 - b.x1
      const sy = b.y2 - b.y1
      const denom = rx * sy - ry * sx
      const lenR = Math.hypot(rx, ry)
      const lenS = Math.hypot(sx, sy)
      if (lenR <= eps || lenS <= eps) continue
      if (Math.abs(denom) <= eps * lenR * lenS) {
        // Parallel: check collinearity and 1D overlap.
        const cross = orient(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1)
        if (Math.abs(cross) > 1e-7 * Math.max(1, lenR)) continue
        const ux = rx / lenR
        const uy = ry / lenR
        const t0 = 0
        const t1 = lenR
        const u0 = (b.x1 - a.x1) * ux + (b.y1 - a.y1) * uy
        const u1 = (b.x2 - a.x1) * ux + (b.y2 - a.y1) * uy
        const lo = Math.max(t0, Math.min(u0, u1))
        const hi = Math.min(t1, Math.max(u0, u1))
        if (hi - lo > 1e-7) {
          // Adjacent segments sharing only their common joint are fine.
          if (adjacent) {
            const shared = j === i + 1
              ? [b.x1, b.y1]
              : [b.x1, b.y1]
            const p: [number, number] = [a.x1 + ux * lo, a.y1 + uy * lo]
            void shared
            return { segA: i, segB: j, point: p, overlap: true }
          }
          const p: [number, number] = [a.x1 + ux * lo, a.y1 + uy * lo]
          return { segA: i, segB: j, point: p, overlap: true }
        }
        continue
      }
      const t = ((b.x1 - a.x1) * sy - (b.y1 - a.y1) * sx) / denom
      const u = ((b.x1 - a.x1) * ry - (b.y1 - a.y1) * rx) / denom
      if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue
      const px = a.x1 + t * rx
      const py = a.y1 + t * ry
      // Ignore the shared joint of adjacent segments.
      if (adjacent) {
        if (near(px, py, a.x2, a.y2) && near(px, py, b.x1, b.y1)) continue
      }
      // Ignore an intersection that only touches endpoints of both curves
      // (non-adjacent curves meeting at an existing vertex is still a pinch).
      if (near(px, py, a.x1, a.y1) || near(px, py, a.x2, a.y2)) {
        if (adjacent) continue
      }
      return { segA: i, segB: j, point: [px, py], overlap: false }
    }
  }
  return null
}