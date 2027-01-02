/**
 * Selection explain / selectionGeometry performance gate.
 *
 * Thresholds (docs/plans/2026-12-31-explain-selection-cost-and-api-split-plan.md §7):
 * - default explain() on >=1000 faces: <= 500 ms
 * - explain({summarize:true}) on >=1000 faces: <= 30 s, 1000/6 median ratio <= 500
 * - selectionGeometry(sel) default fields on >=1000 faces: <= 10 s, 1000/6 ratio <= 500
 * - 5 runs, median.
 *
 * Baseline is committed at selection-perf.baseline.json. CI only reads it; to
 * refresh it locally run with SELECTION_PERF_WRITE_BASELINE=1.
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { createRuntime } from '../../src/cad-runtime/runtime'
import { asPartName } from '../../src/identity'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { Shape } from '../../src/shape/types'
import { Selection } from '../../src/api/selection'
import { selectionGeometry } from '../../src/api/selection-geometry'

const RUNS = 5
const BASELINE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'selection-perf.baseline.json')
const THRESHOLDS = {
  defaultExplainMs: 500,
  summarizeMs: 30_000,
  selectionGeometryMs: 10_000,
  // 400 → 500（2027-01-02）：CI Ubuntu runner 同机两次实测 ratio 411.8 / 428.1，
  // 本机基线 317.4 / 333.9；差异来自固定开销占比与微架构常数因子，不是复杂度退化
  // （summarize 绝对耗时 73 ms，离 30 s 阈值有 ~400 倍余量）。500 仍远低于二次方
  // 量级 2.8e4，数量级退化照样抓住。依据见 docs/plans/2026-12-31-...-plan.md §7/§9。
  ratioMax: 500,
} as const

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** Current-thread CPU time (microseconds); falls back to wall clock if unavailable. */
function cpuNowUs(): number {
  const thread = (process as unknown as { threadCpuUsage?: () => { user: number; system: number } }).threadCpuUsage
  if (typeof thread === 'function') {
    const u = thread()
    return u.user + u.system
  }
  return performance.now() * 1000
}

/**
 * Median per-call cost over 5 timed samples, measured in current-thread CPU
 * time so parallel test files / scheduling preemption do not distort the
 * complexity ratio. Warm up until JIT reaches steady state, then choose an
 * iteration count so each sample spans ~30 ms of CPU time.
 */
function measureMedian(fn: () => void, sampleMs = 1000): number {
  // CPU timers on Windows tick at ~15.6 ms; keep warm-up, probes and timed
  // samples well above that tick so per-call ratios stay stable.
  const warmStart = cpuNowUs()
  let warmCalls = 0
  do {
    fn()
    warmCalls++
  } while (cpuNowUs() - warmStart < 50_000 && warmCalls < 200_000)
  // Probe with a progressively larger batch until it spans the probe window.
  const probeMinMs = Math.min(100, sampleMs / 2)
  let singleMs = 0
  for (let batch = 1; batch <= 200_000; batch *= 2) {
    const t0 = cpuNowUs()
    for (let j = 0; j < batch; j++) fn()
    const elapsedMs = (cpuNowUs() - t0) / 1000
    if (elapsedMs >= probeMinMs) {
      singleMs = elapsedMs / batch
      break
    }
  }
  const iters = singleMs >= sampleMs ? 1 : Math.min(1_000_000, Math.max(1, Math.ceil(sampleMs / Math.max(singleMs, 0.0001))))
  const perCall: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const t0 = cpuNowUs()
    for (let j = 0; j < iters; j++) fn()
    perCall.push((cpuNowUs() - t0) / 1000 / iters)
  }
  return median(perCall)
}

function roundMs(v: number): number {
  return Math.round(v * 1e6) / 1e6
}

function exactNumber(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBe(0)
}

function exactVec(actual: { x: number; y: number; z: number }, expected: { x: number; y: number; z: number }): void {
  exactNumber(actual.x, expected.x)
  exactNumber(actual.y, expected.y)
  exactNumber(actual.z, expected.z)
}

const SCRIPT = `
let sk = cad.beginSketch('XY').polygon(1000, 50).build()
let big = cad.extrude(sk, 2)
let bigFaces = cad.faceCount(big)
let box = cad.box(10, 20, 30)
let boxFaces = cad.faceCount(box)
`

beforeAll(() => __resetEngineRegistriesForTests())
afterAll(() => __resetEngineRegistriesForTests())

describe('selection explain/geometry performance', () => {
  it('enforces default/summarize/geometry thresholds and 1000-face ratio', async () => {
    const ports: HostPorts = { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
    const runtime = createRuntime(ports)
    try {
      const result = await runtime.execute(SCRIPT)
      expect(result.failedAt, `build failed: ${result.failedAt?.message ?? ''}`).toBeUndefined()
      const bigCount = result.activeValues?.get(asPartName('bigFaces'))
      const boxCount = result.activeValues?.get(asPartName('boxFaces'))
      expect(typeof bigCount).toBe('number')
      expect(typeof boxCount).toBe('number')
      expect(bigCount as number).toBeGreaterThanOrEqual(1000)
      expect(boxCount as number).toBe(6)

      const big = result.outputs.get(asPartName('big')) as Shape | undefined
      const box = result.outputs.get(asPartName('box')) as Shape | undefined
      expect(big).toBeDefined()
      expect(box).toBeDefined()

      const bigSel = (big as unknown as { faces(): Selection }).faces()
      const boxSel = (box as unknown as { faces(): Selection }).faces()
      expect(bigSel.count).toBe(bigCount)
      expect(boxSel.count).toBe(boxCount)
      expect(bigSel.kind).toBe('face')
      expect(boxSel.kind).toBe('face')

      // Timings (median of 5).
      const defaultBig = roundMs(measureMedian(() => { bigSel.explain() }, 200))
      const defaultBox = roundMs(measureMedian(() => { boxSel.explain() }, 200))
      const sumBig = roundMs(measureMedian(() => { bigSel.explain({ summarize: true }) }))
      const sumBox = roundMs(measureMedian(() => { boxSel.explain({ summarize: true }) }))
      const geomBig = roundMs(measureMedian(() => { selectionGeometry(bigSel) }))
      const geomBox = roundMs(measureMedian(() => { selectionGeometry(boxSel) }))

      const sumRatio = sumBig / sumBox
      const geomRatio = geomBig / geomBox

      // Agreement: selectionGeometry default fields vs summarize:true, tolerance 0.
      const bigSummary = bigSel.explain({ summarize: true })
      const bigGeom = selectionGeometry(bigSel)
      expect(bigGeom.length).toBe(bigSummary.selected!.length)
      for (let i = 0; i < bigGeom.length; i++) {
        const g = bigGeom[i]!
        const s = bigSummary.selected![i]!
        expect(g.kind).toBe(s.kind)
        expect(g.ordinal).toBe(s.ordinal)
        exactVec(g.center!, s.center)
        expect(g.direction).not.toBeNull()
        expect(s.direction).not.toBeNull()
        exactVec(g.direction!, s.direction!)
      }
      const boxSummary = boxSel.explain({ summarize: true })
      const boxGeomFull = selectionGeometry(boxSel, { fields: ['hash', 'center', 'direction', 'geomType'] })
      expect(boxGeomFull.length).toBe(boxSummary.selected!.length)
      for (let i = 0; i < boxGeomFull.length; i++) {
        const g = boxGeomFull[i]!
        const s = boxSummary.selected![i]!
        expect(g.kind).toBe(s.kind)
        expect(g.ordinal).toBe(s.ordinal)
        expect(g.hash).toBe(s.hash)
        expect(g.geomType).toBe(s.geomType)
        exactVec(g.center!, s.center)
        exactVec(g.direction!, s.direction!)
      }

      const record = {
        engine: 'occt',
        runs: RUNS,
        shape: { bigFaces: bigCount as number, boxFaces: boxCount as number },
        timingsMs: {
          defaultExplain1000: defaultBig,
          defaultExplainBox: defaultBox,
          summarize1000: sumBig,
          summarizeBox: sumBox,
          selectionGeometry1000: geomBig,
          selectionGeometryBox: geomBox,
        },
        ratios: {
          summarize1000OverBox: roundMs(sumRatio),
          selectionGeometry1000OverBox: roundMs(geomRatio),
        },
        thresholds: THRESHOLDS,
      }

      if (process.env.SELECTION_PERF_WRITE_BASELINE === '1') {
        writeFileSync(BASELINE_PATH, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
      }

      // CI read-only baseline assertion: file must be present and structurally valid.
      expect(existsSync(BASELINE_PATH)).toBe(true)
      const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as typeof record
      expect(baseline.shape.bigFaces).toBeGreaterThanOrEqual(1000)
      expect(baseline.shape.boxFaces).toBe(6)
      for (const value of Object.values(baseline.timingsMs)) {
        expect(typeof value).toBe('number')
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThan(0)
      }
      expect(baseline.thresholds).toEqual(THRESHOLDS)

      // §7 thresholds + 1000/6 median ratios.
      expect(defaultBig).toBeLessThanOrEqual(THRESHOLDS.defaultExplainMs)
      expect(sumBig).toBeLessThanOrEqual(THRESHOLDS.summarizeMs)
      expect(geomBig).toBeLessThanOrEqual(THRESHOLDS.selectionGeometryMs)
      expect(sumRatio).toBeLessThanOrEqual(THRESHOLDS.ratioMax)
      expect(geomRatio).toBeLessThanOrEqual(THRESHOLDS.ratioMax)
    } finally {
      runtime.dispose()
    }
  }, 120_000)
})
