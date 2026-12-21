import type { StepDeviationComponents, StepDeviationResult, StepDeviationSolidComponent, StepMetricsSummary, Vec3 } from './types'

function isFiniteVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x))
}

function isFiniteBBox(b: unknown): b is [number, number, number, number, number, number] {
  return Array.isArray(b) && b.length === 6 && b.every((x) => typeof x === 'number' && Number.isFinite(x))
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function bboxMaxDiff(a: StepMetricsSummary['bbox'], b: StepMetricsSummary['bbox']): number {
  let m = 0
  for (let i = 0; i < 3; i++) {
    m = Math.max(m, Math.abs(b[i]! - a[i]!))
    m = Math.max(m, Math.abs(b[i + 3]! - a[i + 3]!))
  }
  return m
}

function bboxDiag(b: StepMetricsSummary['bbox']): number {
  return Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2])
}

function pairSolids(a: StepMetricsSummary[], b: StepMetricsSummary[]): Array<[number, number]> | null {
  if (a.length !== b.length) return null
  if (a.length === 1) return [[0, 0]]
  const candidates: Array<{ ai: number; bi: number; score: number }> = []
  for (let ai = 0; ai < a.length; ai++) {
    for (let bi = 0; bi < b.length; bi++) {
      const sa = a[ai]!
      const sb = b[bi]!
      if (!isFiniteBBox(sa.bbox) || !isFiniteBBox(sb.bbox) || !isFiniteVec3(sa.centerOfMass) || !isFiniteVec3(sb.centerOfMass)) {
        return null
      }
      const score = dist3(sa.centerOfMass, sb.centerOfMass) + bboxMaxDiff(sa.bbox, sb.bbox)
      candidates.push({ ai, bi, score })
    }
  }
  candidates.sort((x, y) => x.score - y.score || x.ai - y.ai || x.bi - y.bi)
  const usedA = new Set<number>()
  const usedB = new Set<number>()
  const pairs: Array<[number, number]> = []
  for (const c of candidates) {
    if (usedA.has(c.ai) || usedB.has(c.bi)) continue
    usedA.add(c.ai)
    usedB.add(c.bi)
    pairs.push([c.ai, c.bi])
    if (pairs.length === a.length) break
  }
  if (pairs.length !== a.length) return null
  pairs.sort((p, q) => p[0] - q[0])
  return pairs
}

function solidComponent(a: StepMetricsSummary, b: StepMetricsSummary, aIndex: number, bIndex: number): StepDeviationSolidComponent | null {
  if (!isFiniteBBox(a.bbox) || !isFiniteBBox(b.bbox)) return null
  if (!isFiniteVec3(a.centerOfMass) || !isFiniteVec3(b.centerOfMass)) return null
  if (typeof a.volume !== 'number' || !Number.isFinite(a.volume) || a.volume <= 0) return null
  if (typeof b.volume !== 'number' || !Number.isFinite(b.volume)) return null
  const diag = bboxDiag(a.bbox)
  if (!Number.isFinite(diag) || diag <= 0) return null
  const relVolumeDiff = Math.abs(b.volume - a.volume) / a.volume
  const bmax = bboxMaxDiff(a.bbox, b.bbox)
  const comDist = dist3(b.centerOfMass, a.centerOfMass)
  const out: StepDeviationSolidComponent = {
    aIndex,
    bIndex,
    relVolumeDiff,
    bboxMaxDiff: bmax,
    bboxDiag: diag,
    bboxRatio: bmax / diag,
    comDist,
    comRatio: comDist / diag,
  }
  if (![out.relVolumeDiff, out.bboxMaxDiff, out.bboxDiag, out.bboxRatio, out.comDist, out.comRatio].every(Number.isFinite)) {
    return null
  }
  return out
}

/**
 * stepDeviation 唯一实现（§13.4）。
 * @param a parameter.
 * @param b parameter.
 * @returns return value (StepDeviationResult).
 */
export function computeStepDeviation(a: StepMetricsSummary, b: StepMetricsSummary): StepDeviationResult {
  const globalComp = solidComponent(a, b, 0, 0)
  if (!globalComp) return { stepDeviation: null, components: null, reason: 'invalid_required_metric' }

  const aSolids = a.perSolid?.length ? a.perSolid : [a]
  const bSolids = b.perSolid?.length ? b.perSolid : [b]
  if (aSolids.length !== bSolids.length) {
    return { stepDeviation: null, components: null, reason: 'solid_count_mismatch' }
  }
  const pairs = pairSolids(aSolids, bSolids)
  if (!pairs) return { stepDeviation: null, components: null, reason: 'pairing_failed' }

  const solids: StepDeviationSolidComponent[] = []
  for (const [ai, bi] of pairs) {
    const comp = solidComponent(aSolids[ai]!, bSolids[bi]!, ai, bi)
    if (!comp) return { stepDeviation: null, components: null, reason: 'invalid_solid_metric' }
    solids.push(comp)
  }

  let value = Math.max(globalComp.relVolumeDiff, globalComp.bboxRatio, globalComp.comRatio)
  for (const s of solids) {
    value = Math.max(value, s.relVolumeDiff, s.bboxRatio, s.comRatio)
  }
  if (!Number.isFinite(value)) return { stepDeviation: null, components: null, reason: 'non_finite' }

  const components: StepDeviationComponents = {
    global: {
      relVolumeDiff: globalComp.relVolumeDiff,
      bboxMaxDiff: globalComp.bboxMaxDiff,
      bboxDiag: globalComp.bboxDiag,
      bboxRatio: globalComp.bboxRatio,
      comDist: globalComp.comDist,
      comRatio: globalComp.comRatio,
    },
    solids,
  }
  return { stepDeviation: value, components }
}