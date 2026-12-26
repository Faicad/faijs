/**
 * @vitest-environment node
 *
 * P2-2 partial 分类器评估（chamfer / loft）：
 * 在覆盖语料（≥20 条输入子空间）上，用 `classifyPartialInput`（只读输入特征）预测
 * 双引擎结果类别，再与 OCCT / smlib 真实运行结果逐条对照；准确率必须 ≥95%。
 *
 * 语料同时钉死本轮裁决（2026-12-25 P2-2 遗留缺陷修复后）：
 * - chamfer 全边 equal：OCCT 26 面 / 解析真值体积（partial-ops.test.ts 复核），smlib 18 面几何差异 → known-diff；
 * - chamfer 子集选边：OCCT 成功、smlib E_CHAMFER_NO_PER_EDGE → smlib-reject；
 * - chamfer twoDistances / distanceAngle：OCCT 走 chamferDistAngle 成功，smlib 显式 E_CHAMFER_NO_PER_EDGE → smlib-reject；
 * - loft 闭合截面 ≥3：双引擎体积/面边数一致 → parity；
 * - loft 顶点数不一致：OCCT 拒绝、smlib 显式校验拒绝 → both-reject；
 * - loft 截面反向绕向：双引擎体积一致 → parity；
 * - loft 单截面：OCCT 返回无几何空壳、smlib 拒绝 → empty-shape。
 * - 静默无效果（noop）缺陷已清零：语料中不再允许出现 noop。
 */

import { describe, expect, it } from 'vitest'
import {
  parityTolerance,
  runScriptOnEngine,
  vdistance,
  type EngineMetrics,
} from '../support/engine-parity'
import {
  chamferWidthRegime,
  classifyPartialInput,
  type PartialExpectedOutcome,
  type PartialInputFeatures,
} from '../support/partial-input-classifier'

interface CorpusCase {
  id: string
  features: PartialInputFeatures
  script: string
  /** 若双引擎成功但几何等于「未修改输入」，用于观测 noop（回归守卫：twoDistances 不得再静默无效果）。 */
  unchangedIf?: { volume: number; nFaces: number }
}

const BOX = 'let a = cad.box(20, 10, 10)'
const BOX_LARGE = 'let a = cad.box(40, 30, 20)'
const CHAMFER_ALL = (type: string, params: string, pre = BOX) =>
  `${pre}\nlet es = cad.edges(a)\nlet part = cad.chamfer(a, { edges: es, type: '${type}', ${params} })\npart.keep()`
const CHAMFER_SUBSET = (type: string, params: string, pre = BOX) =>
  `${pre}\nlet part = cad.chamfer(a, { edges: '>Z', type: '${type}', ${params} })\npart.keep()`
const LOFT = (count: number, opts: string[] = [], varyVerts = false, reversed = false, coplanar = false) => {
  const lines: string[] = []
  const base: Array<[number, number, number, number, number]> = [
    [-4, -3, 0, 4, 3],
    [-6, -4, 8, 6, 4],
    [-2, -1, 16, 2, 1],
    [-1, -1, 24, 1, 1],
  ]
  for (let i = 0; i < count; i += 1) {
    const [x0, y0, z0, x1, y1] = base[i % base.length]
    const z = coplanar ? 0 : z0
    if (i === 1 && varyVerts) {
      lines.push(`let s${i} = cad.wire([[${-5},0,${z}],[5,-4,${z}],[5,4,${z}]], { closed: true })`)
    } else if (i === 1 && reversed) {
      lines.push(`let s${i} = cad.wire([[${x0},${y1},${z}],[${x1},${y1},${z}],[${x1},${y0},${z}],[${x0},${y0},${z}]], { closed: true })`)
    } else {
      lines.push(`let s${i} = cad.wire([[${x0},${y0},${z}],[${x1},${y0},${z}],[${x1},${y1},${z}],[${x0},${y1},${z}]], { closed: true })`)
    }
  }
  const wires = Array.from({ length: count }, (_, i) => `s${i}`).join(', ')
  const opt = opts.length > 0 ? `, { ${opts.join(', ')} }` : ''
  return `${lines.join('\n')}\nlet part = cad.loft([${wires}]${opt})\npart.keep()`
}

const UNCHANGED_BOX = { volume: 2000, nFaces: 6 }

const FEAT = {
  subsetEqualSafe: { op: 'chamfer', edgeSpan: 'subset', type: 'equal', widthRegime: 'safe' },
  allEqualSafe: { op: 'chamfer', edgeSpan: 'all', type: 'equal', widthRegime: 'safe' },
  allEqualAboveHalf: { op: 'chamfer', edgeSpan: 'all', type: 'equal', widthRegime: 'above-half' },
  allEqualAboveMin: { op: 'chamfer', edgeSpan: 'all', type: 'equal', widthRegime: 'above-min' },
  subsetEqualAboveHalf: { op: 'chamfer', edgeSpan: 'subset', type: 'equal', widthRegime: 'above-half' },
  allDistanceAngle: { op: 'chamfer', edgeSpan: 'all', type: 'distanceAngle', widthRegime: 'safe' },
  subsetDistanceAngle: { op: 'chamfer', edgeSpan: 'subset', type: 'distanceAngle', widthRegime: 'safe' },
  allTwoDistances: { op: 'chamfer', edgeSpan: 'all', type: 'twoDistances', widthRegime: 'safe' },
  subsetTwoDistances: { op: 'chamfer', edgeSpan: 'subset', type: 'twoDistances', widthRegime: 'safe' },
  invalidEdge: { op: 'chamfer', edgeSpan: 'invalid', type: 'equal', widthRegime: 'safe' },
  loftOpen2: { op: 'loft', sectionCount: 2, closed: false, vertexCountsMatch: true, parallelDistinctPlanes: true },
  loftOpen3: { op: 'loft', sectionCount: 3, closed: false, vertexCountsMatch: true, parallelDistinctPlanes: true },
  loftOpen4: { op: 'loft', sectionCount: 4, closed: false, vertexCountsMatch: true, parallelDistinctPlanes: true },
  loftReversed: { op: 'loft', sectionCount: 2, closed: false, vertexCountsMatch: true, parallelDistinctPlanes: true, reversedWinding: true },
  loftMismatch: { op: 'loft', sectionCount: 2, closed: false, vertexCountsMatch: false, parallelDistinctPlanes: true },
  loftCoplanar: { op: 'loft', sectionCount: 2, closed: false, vertexCountsMatch: true, parallelDistinctPlanes: false },
  loftOne: { op: 'loft', sectionCount: 1, closed: false, vertexCountsMatch: true, parallelDistinctPlanes: true },
  loftClosed2: { op: 'loft', sectionCount: 2, closed: true, vertexCountsMatch: true, parallelDistinctPlanes: true },
  loftClosed3: { op: 'loft', sectionCount: 3, closed: true, vertexCountsMatch: true, parallelDistinctPlanes: true },
} satisfies Record<string, PartialInputFeatures>

const CORPUS: readonly CorpusCase[] = [
  { id: 'chamfer/subset-equal-w1.5', features: FEAT.subsetEqualSafe, script: CHAMFER_SUBSET('equal', 'width: 1.5') },
  { id: 'chamfer/subset-equal-w2', features: FEAT.subsetEqualSafe, script: CHAMFER_SUBSET('equal', 'width: 2') },
  { id: 'chamfer/subset-equal-w4.9', features: FEAT.subsetEqualSafe, script: CHAMFER_SUBSET('equal', 'width: 4.9') },
  { id: 'chamfer/subset-equal-w12-above-min', features: { ...FEAT.allEqualAboveMin, edgeSpan: 'subset' }, script: CHAMFER_SUBSET('equal', 'width: 12') },
  { id: 'chamfer/subset-distanceAngle', features: FEAT.subsetDistanceAngle, script: CHAMFER_SUBSET('distanceAngle', 'width: 1.5, angle: 0.7853981633974483') },
  { id: 'chamfer/subset-twoDistances', features: FEAT.subsetTwoDistances, script: CHAMFER_SUBSET('twoDistances', 'width1: 1.5, width2: 2'), unchangedIf: UNCHANGED_BOX },
  { id: 'chamfer/all-equal-w1.5', features: FEAT.allEqualSafe, script: CHAMFER_ALL('equal', 'width: 1.5') },
  { id: 'chamfer/all-equal-w2', features: FEAT.allEqualSafe, script: CHAMFER_ALL('equal', 'width: 2') },
  { id: 'chamfer/all-equal-w4.9', features: FEAT.allEqualSafe, script: CHAMFER_ALL('equal', 'width: 4.9') },
  { id: 'chamfer/all-equal-large-box-w2', features: FEAT.allEqualSafe, script: CHAMFER_ALL('equal', 'width: 2', BOX_LARGE) },
  { id: 'chamfer/all-equal-w5.1-above-half', features: FEAT.allEqualAboveHalf, script: CHAMFER_ALL('equal', 'width: 5.1') },
  { id: 'chamfer/all-equal-w12-above-min', features: FEAT.allEqualAboveMin, script: CHAMFER_ALL('equal', 'width: 12') },
  { id: 'chamfer/all-distanceAngle', features: FEAT.allDistanceAngle, script: CHAMFER_ALL('distanceAngle', 'width: 1.5, angle: 0.7853981633974483') },
  { id: 'chamfer/all-twoDistances', features: FEAT.allTwoDistances, script: CHAMFER_ALL('twoDistances', 'width1: 1.5, width2: 2'), unchangedIf: UNCHANGED_BOX },
  { id: 'chamfer/all-twoDistances-small', features: FEAT.allTwoDistances, script: CHAMFER_ALL('twoDistances', 'width1: 0.2, width2: 0.3'), unchangedIf: UNCHANGED_BOX },
  { id: 'chamfer/invalid-edge-selection', features: FEAT.invalidEdge, script: `${BOX}\nlet es = cad.edges(a)\nlet part = cad.chamfer(a, { edges: es[0], type: 'equal', width: 1.5 })\npart.keep()` },
  { id: 'loft/two-open', features: FEAT.loftOpen2, script: LOFT(2) },
  { id: 'loft/three-open', features: FEAT.loftOpen3, script: LOFT(3) },
  { id: 'loft/four-open', features: FEAT.loftOpen4, script: LOFT(4) },
  { id: 'loft/two-open-offset', features: FEAT.loftOpen2, script: `let s0 = cad.wire([[-4,-3,0],[4,-3,0],[4,3,0],[-4,3,0]], { closed: true })\nlet s1 = cad.wire([[-2,-1,8],[6,-1,8],[6,5,8],[-2,5,8]], { closed: true })\nlet part = cad.loft([s0, s1])\npart.keep()` },
  { id: 'loft/two-reversed-winding', features: FEAT.loftReversed, script: LOFT(2, [], false, true) },
  { id: 'loft/two-closed', features: FEAT.loftClosed2, script: LOFT(2, ['closed: true']) },
  { id: 'loft/three-closed', features: FEAT.loftClosed3, script: LOFT(3, ['closed: true']) },
  { id: 'loft/one-section', features: FEAT.loftOne, script: LOFT(1) },
  { id: 'loft/mismatch-vertex-count', features: FEAT.loftMismatch, script: LOFT(2, [], true) },
  { id: 'loft/coplanar-sections', features: FEAT.loftCoplanar, script: LOFT(2, [], false, false, true) },
  { id: 'loft/duplicate-section', features: FEAT.loftCoplanar, script: 'let s0 = cad.wire([[-4,-3,0],[4,-3,0],[4,3,0],[-4,3,0]], { closed: true })\nlet part = cad.loft([s0, s0])\npart.keep()' },
]

type RunOutcome =
  | { kind: 'ok'; metrics: EngineMetrics }
  | { kind: 'error'; code?: string; message: string }
  | { kind: 'empty' }

async function runSafely(engine: 'occt' | 'smlib', script: string): Promise<RunOutcome> {
  try {
    const r = await runScriptOnEngine(engine, script)
    return r.ok
      ? { kind: 'ok', metrics: r.metrics }
      : { kind: 'error', ...(r.code !== undefined ? { code: r.code } : {}), message: r.message }
  } catch {
    // 执行成功但测量抛错（如 OCCT 单截面 loft 返回无几何空壳）。
    return { kind: 'empty' }
  }
}

function metricsParity(o: EngineMetrics, s: EngineMetrics): boolean {
  const tol = parityTolerance(o)
  if (!o.isValid || !s.isValid) return false
  if (o.nSolids !== s.nSolids || o.nFaces !== s.nFaces || o.nEdges !== s.nEdges) return false
  if (Math.abs(s.volume - o.volume) / Math.max(Math.abs(o.volume), 1) > tol.volumeRel) return false
  if (Math.abs(s.area - o.area) / Math.max(Math.abs(o.area), 1) > tol.areaRel) return false
  if (vdistance(s.centroid, o.centroid) > tol.centroidAbs) return false
  for (const axis of ['x', 'y', 'z'] as const) {
    if (Math.abs(s.bboxMin[axis] - o.bboxMin[axis]) > tol.bboxAbs) return false
    if (Math.abs(s.bboxMax[axis] - o.bboxMax[axis]) > tol.bboxAbs) return false
  }
  return true
}

function observe(c: CorpusCase, o: RunOutcome, s: RunOutcome): PartialExpectedOutcome {
  if (o.kind === 'empty' && s.kind === 'error') return 'empty-shape'
  if (o.kind === 'ok' && s.kind === 'ok') {
    if (c.unchangedIf !== undefined) {
      const sameVolume =
        Math.abs(o.metrics.volume - c.unchangedIf.volume) < 1e-6 &&
        Math.abs(s.metrics.volume - c.unchangedIf.volume) < 1e-6
      const sameFaces = o.metrics.nFaces === c.unchangedIf.nFaces && s.metrics.nFaces === c.unchangedIf.nFaces
      if (sameVolume && sameFaces) return 'noop'
    }
    return metricsParity(o.metrics, s.metrics) ? 'parity' : 'known-diff'
  }
  if (o.kind === 'ok' && s.kind === 'error') return 'smlib-reject'
  if (o.kind === 'error' && s.kind === 'ok') return 'occt-reject'
  if (o.kind === 'error' && s.kind === 'error') return 'both-reject'
  return 'parity'
}

describe('P2-2 partial 输入子空间分类器（覆盖语料准确率 ≥95%）', () => {
  it('语料 ≥20 条，分类器预测与双引擎真实结果逐条对照准确率 ≥95%', async () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(20)
    const ids = new Set(CORPUS.map((c) => c.id))
    expect(ids.size).toBe(CORPUS.length)

    const mismatches: string[] = []
    const confusion: Record<string, number> = {}
    for (const c of CORPUS) {
      const predicted = classifyPartialInput(c.features)
      const occt = await runSafely('occt', c.script)
      const smlib = await runSafely('smlib', c.script)
      const actual = observe(c, occt, smlib)
      confusion[actual] = (confusion[actual] ?? 0) + 1
      if (predicted !== actual) {
        mismatches.push(
          `${c.id}: predicted=${predicted} actual=${actual} ` +
          `occt=${occt.kind}${occt.kind === 'error' ? `(${occt.code ?? occt.message.slice(0, 60)})` : occt.kind === 'ok' ? `(vol=${occt.metrics.volume.toFixed(3)},faces=${occt.metrics.nFaces})` : ''} ` +
          `smlib=${smlib.kind}${smlib.kind === 'error' ? `(${smlib.code ?? smlib.message.slice(0, 60)})` : smlib.kind === 'ok' ? `(vol=${smlib.metrics.volume.toFixed(3)},faces=${smlib.metrics.nFaces})` : ''}`,
        )
      }
    }
    const total = CORPUS.length
    const correct = total - mismatches.length
    const accuracy = correct / total
    expect(
      accuracy,
      `分类器准确率 ${(accuracy * 100).toFixed(1)}% (${correct}/${total})，分布=${JSON.stringify(confusion)}，失配：\n${mismatches.join('\n')}`,
    ).toBeGreaterThanOrEqual(0.95)
    // 语料必须覆盖全部结果类别（不只挑容易的 parity）。
    for (const kind of ['parity', 'known-diff', 'smlib-reject', 'occt-reject', 'both-reject', 'empty-shape']) {
      expect(confusion[kind] ?? 0, `语料缺少结果类别 ${kind}`).toBeGreaterThan(0)
    }
    // 静默无效果（noop）是已清零缺陷：语料里不允许再出现。
    expect(confusion.noop ?? 0, '仍存在双引擎静默无效果（noop）的输入').toBe(0)
  }, 600_000)

  it('chamferWidthRegime 边界：≤半边长 safe / 半边长~最小边 above-half / >最小边 above-min', () => {
    expect(chamferWidthRegime(5, 10)).toBe('safe')
    expect(chamferWidthRegime(5.0001, 10)).toBe('above-half')
    expect(chamferWidthRegime(10, 10)).toBe('above-half')
    expect(chamferWidthRegime(10.0001, 10)).toBe('above-min')
    expect(chamferWidthRegime(12, 10)).toBe('above-min')
  })
})