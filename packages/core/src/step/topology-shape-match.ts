/**
 * WP4: honest topology structure fingerprint used by `compareStepBuffers`
 * (`topologyShapeMatch`).
 *
 * The WL color refinement is a strong necessary-condition filter for topology
 * isomorphism, NOT a mathematical proof of graph isomorphism: non-isomorphic
 * graphs can share the same 1-WL color multiset. A `match === false` verdict
 * does prove the structures differ.
 */

import type { TopologyGraph } from '../api/topology-graph/index'

/** Subset of `TopologyGraph` consumed by the fingerprint (records only). */
export interface TopologyFingerprintGraph {
  counts: TopologyGraph['counts']
  faces: ReadonlyArray<Pick<TopologyGraph['faces'][number], 'surfaceType' | 'wireIndices'>>
  edges: ReadonlyArray<Pick<TopologyGraph['edges'][number], 'edgeIndex' | 'curveKind' | 'faceIndices'>>
  adjacency: ReadonlyArray<Pick<TopologyGraph['adjacency'][number], 'edgeIndex' | 'faceIndices'>>
}

/** Stable structural fingerprint of one side. */
export interface TopologyStructureFingerprint {
  counts: { solids: number; shells: number; faces: number; edges: number; vertices: number; wires: number }
  faceSurfaceHistogram: Record<string, number>
  edgeCurveHistogram: Record<string, number>
  edgeFaceValenceHistogram: Record<string, number>
  faceWireCountHistogram: Record<string, number>
  wlDigest: string
}

/** Fixed priority order of mismatch categories reported by topology shape matching. */
export type TopologyShapeMismatchKey =
  | 'counts'
  | 'faceSurfaceHistogram'
  | 'edgeCurveHistogram'
  | 'edgeFaceValenceHistogram'
  | 'faceWireCountHistogram'
  | 'wlColorMultisets'

/** Result attached to `StepCompareResult.topologyShape` in report/gate modes. */
export interface TopologyShapeMatchResult {
  mode: 'report' | 'gate'
  match: boolean
  algorithm: 'brep-incidence-wl-v1'
  fingerprintA: TopologyStructureFingerprint
  fingerprintB: TopologyStructureFingerprint
  firstMismatch?: TopologyShapeMismatchKey
  differences: string[]
}

const WL_ITERATIONS = 6

/** Cross-graph deterministic FNV-1a hash rendered as an unsigned hex string. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function histogramOf(keys: Iterable<string>): Record<string, number> {
  const map = new Map<string, number>()
  for (const key of keys) map.set(key, (map.get(key) ?? 0) + 1)
  const out: Record<string, number> = {}
  for (const key of [...map.keys()].sort()) out[key] = map.get(key)!
  return out
}

function canonicalMultiset(colors: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const c of colors) counts.set(c, (counts.get(c) ?? 0) + 1)
  const pairs = [...counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return JSON.stringify(pairs)
}

function edgeFaceIndicesOf(graph: TopologyFingerprintGraph, edge: TopologyFingerprintGraph['edges'][number]): readonly number[] {
  const adj = graph.adjacency.find((a) => a.edgeIndex === edge.edgeIndex)
  return adj?.faceIndices ?? edge.faceIndices
}

/** Per-round WL color multiset JSON and overall digest for synthetic-graph tests. */
export interface TopologyWlTrace {
  /** Canonical JSON of each of the 6 refinement rounds' color multisets. */
  rounds: string[]
  digest: string
}

/**
 * Run deterministic 1-WL refinement on the face/edge incidence bipartite graph.
 * Initial labels: faces `F:<surfaceType>|w<wireCount>`, edges `E:<curveKind>`.
 *
 * @param graph topology records of one side.
 * @returns per-round canonical color multisets and the aggregate digest.
 */
export function topologyWlTrace(graph: TopologyFingerprintGraph): TopologyWlTrace {
  const nF = graph.faces.length
  const nE = graph.edges.length
  const n = nF + nE
  const neighbors: number[][] = Array.from({ length: n }, () => [])
  for (let e = 0; e < nE; e++) {
    const edge = graph.edges[e]!
    const edgeNode = nF + e
    for (const f of new Set(edgeFaceIndicesOf(graph, edge))) {
      if (f < 0 || f >= nF) continue
      neighbors[edgeNode]!.push(f)
      neighbors[f]!.push(edgeNode)
    }
  }
  for (const list of neighbors) list.sort((a, b) => a - b)
  let colors: string[] = new Array(n)
  for (let f = 0; f < nF; f++) {
    const rec = graph.faces[f]!
    colors[f] = `F:${rec.surfaceType}|w${rec.wireIndices.length}`
  }
  for (let e = 0; e < nE; e++) colors[nF + e] = `E:${graph.edges[e]!.curveKind}`
  const rounds: string[] = []
  for (let iter = 0; iter < WL_ITERATIONS; iter++) {
    const next: string[] = new Array(n)
    for (let i = 0; i < n; i++) {
      const neighborColors = neighbors[i]!.map((j) => colors[j]!).sort()
      next[i] = fnv1a(`${colors[i]}|${neighborColors.join(',')}`)
    }
    colors = next
    rounds.push(canonicalMultiset(colors))
  }
  return { rounds, digest: fnv1a(JSON.stringify(rounds)) }
}

/**
 * Build the public fingerprint (counts + histograms + WL digest).
 *
 * @param graph topology records of one side.
 * @returns deterministic structural fingerprint of that side.
 */
export function computeTopologyStructureFingerprint(graph: TopologyFingerprintGraph): TopologyStructureFingerprint {
  const c = graph.counts
  return {
    counts: { solids: c.solids, shells: c.shells, faces: c.faces, edges: c.edges, vertices: c.vertices, wires: c.wires },
    faceSurfaceHistogram: histogramOf(graph.faces.map((f) => f.surfaceType)),
    edgeCurveHistogram: histogramOf(graph.edges.map((e) => e.curveKind)),
    edgeFaceValenceHistogram: histogramOf(graph.edges.map((e) => String(edgeFaceIndicesOf(graph, e).length))),
    faceWireCountHistogram: histogramOf(graph.faces.map((f) => String(f.wireIndices.length))),
    wlDigest: topologyWlTrace(graph).digest,
  }
}

function histogramDiff(a: Record<string, number>, b: Record<string, number>): string | null {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
  const parts: string[] = []
  for (const key of keys) {
    const av = a[key] ?? 0
    const bv = b[key] ?? 0
    if (av !== bv) parts.push(`${key}: A=${av} B=${bv}`)
  }
  return parts.length === 0 ? null : parts.join(', ')
}

/**
 * Compare two topology graphs and report the first mismatch in fixed priority
 * order plus readable summaries of every mismatching item.
 *
 * @param a topology records of side A.
 * @param b topology records of side B.
 * @param mode report/gate mode recorded on the result.
 * @returns match verdict, both fingerprints and mismatch details.
 */
export function compareTopologyShapeGraphs(
  a: TopologyFingerprintGraph,
  b: TopologyFingerprintGraph,
  mode: 'report' | 'gate',
): TopologyShapeMatchResult {
  const fingerprintA = computeTopologyStructureFingerprint(a)
  const fingerprintB = computeTopologyStructureFingerprint(b)
  const traceA = topologyWlTrace(a)
  const traceB = topologyWlTrace(b)
  const differences: string[] = []
  let firstMismatch: TopologyShapeMismatchKey | undefined
  const fail = (key: TopologyShapeMismatchKey, text: string): void => {
    if (firstMismatch === undefined) firstMismatch = key
    differences.push(text)
  }
  if (JSON.stringify(fingerprintA.counts) !== JSON.stringify(fingerprintB.counts)) {
    fail('counts', `counts: A=${JSON.stringify(fingerprintA.counts)} B=${JSON.stringify(fingerprintB.counts)}`)
  }
  const surfaceDiff = histogramDiff(fingerprintA.faceSurfaceHistogram, fingerprintB.faceSurfaceHistogram)
  if (surfaceDiff !== null) fail('faceSurfaceHistogram', `faceSurfaceHistogram: ${surfaceDiff}`)
  const curveDiff = histogramDiff(fingerprintA.edgeCurveHistogram, fingerprintB.edgeCurveHistogram)
  if (curveDiff !== null) fail('edgeCurveHistogram', `edgeCurveHistogram: ${curveDiff}`)
  const valenceDiff = histogramDiff(fingerprintA.edgeFaceValenceHistogram, fingerprintB.edgeFaceValenceHistogram)
  if (valenceDiff !== null) fail('edgeFaceValenceHistogram', `edgeFaceValenceHistogram: ${valenceDiff}`)
  const wireCountDiff = histogramDiff(fingerprintA.faceWireCountHistogram, fingerprintB.faceWireCountHistogram)
  if (wireCountDiff !== null) fail('faceWireCountHistogram', `faceWireCountHistogram: ${wireCountDiff}`)
  let wlDiff: string | null = null
  for (let i = 0; i < WL_ITERATIONS; i++) {
    if (traceA.rounds[i] !== traceB.rounds[i]) { wlDiff = `round ${i + 1} color multiset differs`; break }
  }
  if (wlDiff === null && (fingerprintA.wlDigest !== fingerprintB.wlDigest || traceA.digest !== traceB.digest)) {
    wlDiff = `wlDigest differs: A=${fingerprintA.wlDigest} B=${fingerprintB.wlDigest}`
  }
  if (wlDiff !== null) fail('wlColorMultisets', `wlColorMultisets: ${wlDiff}`)
  return {
    mode,
    match: differences.length === 0,
    algorithm: 'brep-incidence-wl-v1',
    fingerprintA,
    fingerprintB,
    ...(firstMismatch !== undefined ? { firstMismatch } : {}),
    differences,
  }
}
