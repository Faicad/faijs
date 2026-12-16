/**
 * Loft input diagnostics (P0-1): section vertex/edge counts, winding, linearity.
 *
 * Shared by `cad.loft` and `cad.loftAdvanced` so warnings/errors are identical.
 * All readings are best-effort: failures never block the loft itself.
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import { reportRuntimeNoticeOnce } from '../../runtime-state'
import type { WireView } from './profile-wire'

/** Per-section loft statistics. */
export interface LoftSectionInfo {
  index: number
  vertexCount: number
  edgeCount: number
  closed: boolean
  /** Newell normal of ordered vertices (null when <3 vertices or degenerate). */
  normal: [number, number, number] | null
  centroid: [number, number, number] | null
}

/** Aggregated loft input analysis and warnings. */
export interface LoftAnalysis {
  sections: LoftSectionInfo[]
  windingMismatch: Array<[number, number]>
  vertexDivergent: boolean
  linearStack: boolean
}

interface P3 { x: number; y: number; z: number }

function analyzeSection(kernel: BrepEngineApi, wire: BrepHandle, index: number): LoftSectionInfo {
  let edgeCount = 0
  let vertexCount = 0
  let vertices: P3[] = []
  try { edgeCount = kernel.subShapeCount(wire, 'edge') } catch { /* best-effort */ }
  try {
    const vs = kernel.getSubShapes(wire, 'vertex')
    vertexCount = vs.length
    try {
      vertices = vs.map((v) => {
        const p = kernel.vertexPosition(v)
        return { x: p.x, y: p.y, z: p.z }
      })
    } catch { vertices = [] }
    for (const v of vs) {
      try { kernel.release(v) } catch { /* ignore */ }
    }
  } catch { /* best-effort */ }

  const closed = vertexCount > 0 && edgeCount >= vertexCount
  let normal: [number, number, number] | null = null
  let centroid: [number, number, number] | null = null
  if (vertices.length >= 3) {
    let nx = 0, ny = 0, nz = 0
    let cx = 0, cy = 0, cz = 0
    for (let i = 0; i < vertices.length; i++) {
      const a = vertices[i]!
      const b = vertices[(i + 1) % vertices.length]!
      nx += (a.y - b.y) * (a.z + b.z)
      ny += (a.z - b.z) * (a.x + b.x)
      nz += (a.x - b.x) * (a.y + b.y)
      cx += a.x; cy += a.y; cz += a.z
    }
    const len = Math.hypot(nx, ny, nz)
    if (len > 1e-12) normal = [nx / len, ny / len, nz / len]
    centroid = [cx / vertices.length, cy / vertices.length, cz / vertices.length]
  }
  return { index, vertexCount, edgeCount, closed, normal, centroid }
}

/**
 * Analyze loft section wires; emits warnings and optional I_LOFT_INPUT notice.
 * @param kernel - BREP engine API.
 * @param wireViews - section wire views.
 * @param ruled - whether ruled interpolation was requested.
 * @param diagnose - emit I_LOFT_INPUT when true.
 * @param op - op name for notices.
 * @returns aggregated loft input analysis.
 */
export function analyzeLoftInput(
  kernel: BrepEngineApi,
  wireViews: readonly WireView[],
  ruled: boolean,
  diagnose: boolean | undefined,
  op: string,
): LoftAnalysis {
  const sections: LoftSectionInfo[] = []
  for (let i = 0; i < wireViews.length; i++) {
    try {
      sections.push(analyzeSection(kernel, wireViews[i]!.wrapped, i))
    } catch {
      sections.push({ index: i, vertexCount: 0, edgeCount: 0, closed: false, normal: null, centroid: null })
    }
  }

  const counts = sections.map((s) => s.vertexCount).filter((n) => n > 0)
  const vertexDivergent = counts.length > 1 && new Set(counts).size > 1

  const windingMismatch: Array<[number, number]> = []
  for (let i = 0; i + 1 < sections.length; i++) {
    const a = sections[i]!.normal
    const b = sections[i + 1]!.normal
    if (!a || !b) continue
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    if (dot < -0.5) windingMismatch.push([i, i + 1])
  }

  let linearStack = false
  const cents = sections.map((s) => s.centroid).filter((c): c is [number, number, number] => c !== null)
  if (cents.length >= 2) {
    const p0 = cents[0]!
    const p1 = cents[cents.length - 1]!
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2]
    const dl = Math.hypot(dx, dy, dz)
    if (dl < 1e-9) {
      linearStack = true
    } else {
      let maxDev = 0
      for (const c of cents) {
        const vx = c[0] - p0[0], vy = c[1] - p0[1], vz = c[2] - p0[2]
        const proj = (vx * dx + vy * dy + vz * dz) / dl
        const d = Math.hypot(vx - dx * (proj / dl), vy - dy * (proj / dl), vz - dz * (proj / dl))
        if (d > maxDev) maxDev = d
      }
      linearStack = maxDev <= Math.max(1e-3, 1e-4 * dl)
    }
  }

  if (vertexDivergent) {
    reportRuntimeNoticeOnce(
      `loft:vertex-divergence:${op}`,
      `[faijs] ${op} sections have different vertex counts: ` +
        sections.map((s) => `section[${s.index}] vertices=${s.vertexCount}`).join(', ') +
        `. Loft may resample or fail; matching section topology is recommended.`,
      { code: 'W_LOFT_SECTION_VERTEX_DIVERGENCE', op, details: { sections: sections.map((s) => ({ index: s.index, vertexCount: s.vertexCount })) } },
    )
  }
  if (windingMismatch.length > 0) {
    reportRuntimeNoticeOnce(
      `loft:winding-mismatch:${op}`,
      `[faijs] ${op} adjacent sections have opposite winding: ` +
        windingMismatch.map(([a, b]) => `section[${a}] vs section[${b}]`).join(', ') +
        `. Flip one section's winding order to avoid a twisted loft.`,
      { code: 'W_LOFT_SECTION_WINDING_MISMATCH', op, details: { pairs: windingMismatch } },
    )
  }
  if (!ruled && linearStack) {
    reportRuntimeNoticeOnce(
      `loft:smooth-on-linear:${op}`,
      `[faijs] ${op} uses smooth interpolation ({ ruled: false }) on sections whose centroids are collinear ` +
        `(linear stack); write { ruled: true } if a straight ruled skin was intended.`,
      { code: 'W_LOFT_SMOOTH_ON_LINEAR_STACK', op, details: { linearStack } },
    )
  }
  if (diagnose === true) {
    reportRuntimeNoticeOnce(
      `loft:input:${op}`,
      `[faijs] ${op} input: ${sections.length} section(s); ` +
        sections.map((s) => `section[${s.index}] vertices=${s.vertexCount} edges=${s.edgeCount} closed=${s.closed}`).join('; ') +
        `; windingConsistent=${windingMismatch.length === 0}; linearStack=${linearStack}; ruled=${ruled}`,
      {
        code: 'I_LOFT_INPUT',
        severity: 'info',
        op,
        details: {
          sectionCount: sections.length,
          sections: sections.map((s) => ({
            index: s.index,
            vertexCount: s.vertexCount,
            edgeCount: s.edgeCount,
            closed: s.closed,
            normal: s.normal,
          })),
          windingConsistent: windingMismatch.length === 0,
          linearStack,
          ruled,
        },
      },
    )
  }
  return { sections, windingMismatch, vertexDivergent, linearStack }
}

/**
 * Failure message suffix: section[i] index, vertex count, closed flag.
 * @param analysis - loft input analysis, if available.
 * @returns formatted suffix (empty when analysis is absent).
 */
export function formatLoftSectionFailure(analysis: LoftAnalysis | undefined): string {
  if (!analysis) return ''
  const parts = analysis.sections.map(
    (s) => `section[${s.index}]{vertices=${s.vertexCount},closed=${s.closed}}`,
  )
  return parts.length > 0 ? ` (${parts.join(', ')})` : ''
}