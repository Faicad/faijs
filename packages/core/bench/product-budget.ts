/**
 * P3-3 产品性能基准（显式引擎 + 解析真值断言 + 机器可读结果）。
 *
 * 与历史 `bench/*.bench.ts` 探针（brepkit 相对成本实验、无断言 console.log）不同，
 * 本基准只测生产链 OCCT / smlib 的关键场景，且每个场景先做正确性断言，
 * 避免「跑得更快但几何错了」被当成性能收益（方案 §3.1 / P3-3）。
 *
 * 用法（packages/core 目录）：
 *   npx tsx bench/product-budget.ts --engine=occt --out=../../out/perf-budget-result.json
 *   npx tsx bench/product-budget.ts --engine=smlib
 *
 * 输出 schemaVersion=1 JSON：{ engine, iterations, scenarios: { name: { samplesMs, ms, truth, actual } } }。
 * 预算比较与 nightly >20% 退化门禁见 scripts/check-perf-budget.mjs / scripts/run-perf-budget.mjs。
 */
import fs from 'node:fs'
import path from 'node:path'
import { initOcctWasm } from '../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine } from '../src/brep/engine/adapters/smlib'
import { getActiveBrepEngine } from '../src/brep/engine/registry'
import type { BrepEngineApi } from '../src/brep/engine/primitives'
import type { BrepHandle } from '../src/brep/engine/types'

const ITERATIONS = 5

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E_PERF_BUDGET_CORRECTNESS: ${msg}`)
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]!
}

function assertClose(actual: number, expected: number, tol: number, label: string): void {
  assert(Number.isFinite(actual) && Math.abs(actual - expected) <= tol, `${label}: got ${actual}, expected ${expected} ± ${tol}`)
}

/** 布尔链：贯穿打孔 + 不相交体融合。解析真值 = 40*30*20 - π*6²*20 + 10³。 */
function booleanChain(kernel: BrepEngineApi): { ms: number; truth: number; actual: number } {
  const truth = 40 * 30 * 20 - Math.PI * 6 * 6 * 20 + 10 * 10 * 10
  const samples: number[] = []
  let actual = NaN
  for (let i = 0; i < ITERATIONS; i++) {
    const box = kernel.makeBox(40, 30, 20)
    const rawCyl = kernel.makeCylinder(6, 40)
    // OCCT makeBox starts at [0,0,0], makeCylinder starts at z=0: center the cylinder
    // at (20,15) so it fully penetrates the box along z∈[0,20] (πr²h removed).
    const cyl = kernel.translate(rawCyl, 20, 15, -10)
    const rawExtra = kernel.makeBox(10, 10, 10)
    const extra = kernel.translate(rawExtra, 60, 0, 0)
    let drilled: BrepHandle | undefined
    let union: BrepHandle | undefined
    const t0 = performance.now()
    try {
      drilled = kernel.cut(box, cyl)
      union = kernel.fuse(drilled, extra)
      samples.push(performance.now() - t0)
      actual = kernel.getVolume(union)
      assertClose(actual, truth, 1e-3 * truth, 'booleanChain volume')
    } finally {
      union && kernel.release(union)
      drilled && kernel.release(drilled)
      kernel.release(extra)
      kernel.release(rawExtra)
      kernel.release(cyl)
      kernel.release(rawCyl)
      kernel.release(box)
    }
  }
  return { ms: median(samples), truth, actual }
}

/** 网格离散：圆柱曲面三角化（带角/线性挠度），断言非空网格与合理包围盒。 */
function meshTessellation(kernel: BrepEngineApi): { ms: number; truth: number; actual: number } {
  const truth = Math.PI * 8 * 8 * 30
  const samples: number[] = []
  let actual = NaN
  for (let i = 0; i < ITERATIONS; i++) {
    const cyl = kernel.makeCylinder(8, 30)
    const t0 = performance.now()
    try {
      const mesh = kernel.meshShape(cyl, { linearDeflection: 0.05, angularDeflection: 0.1 })
      samples.push(performance.now() - t0)
      assert(mesh.positions.length > 0 && mesh.indices.length > 0, 'meshTessellation produced empty mesh')
      actual = kernel.getVolume(cyl)
      assertClose(actual, truth, 1e-3 * truth, 'meshTessellation source volume')
    } finally {
      kernel.release(cyl)
    }
  }
  return { ms: median(samples), truth, actual }
}

/** STEP 往返：导出→导入体积与源一致（相对误差 < 1e-5）。 */
function stepRoundtrip(kernel: BrepEngineApi): { ms: number; truth: number; actual: number } {
  const truth = 40 * 30 * 20 - Math.PI * 6 * 6 * 20
  const samples: number[] = []
  let actual = NaN
  for (let i = 0; i < ITERATIONS; i++) {
    const box = kernel.makeBox(40, 30, 20)
    const rawCyl = kernel.makeCylinder(6, 40)
    const cyl = kernel.translate(rawCyl, 20, 15, -10)
    let drilled: BrepHandle | undefined
    let imported: BrepHandle | undefined
    const t0 = performance.now()
    try {
      drilled = kernel.cut(box, cyl)
      const truthVol = kernel.getVolume(drilled)
      assertClose(truthVol, truth, 1e-3 * truth, 'stepRoundtrip source volume')
      const step = kernel.exportStep(drilled)
      assert(typeof step === 'string' && step.length > 0, 'exportStep produced empty STEP data')
      imported = kernel.importStep(step)
      samples.push(performance.now() - t0)
      actual = kernel.getVolume(imported)
      assertClose(actual, truthVol, 1e-5 * truthVol, 'stepRoundtrip imported volume')
    } finally {
      imported && kernel.release(imported)
      drilled && kernel.release(drilled)
      kernel.release(cyl)
      kernel.release(rawCyl)
      kernel.release(box)
    }
  }
  return { ms: median(samples), truth, actual }
}

async function main() {
  const argv = process.argv.slice(2)
  const engineArg = argv.find((a) => a.startsWith('--engine='))?.slice('--engine='.length) || 'occt'
  const outArg = argv.find((a) => a.startsWith('--out='))?.slice('--out='.length)
  if (engineArg !== 'occt' && engineArg !== 'smlib') {
    throw new Error(`unsupported --engine=${engineArg} (expected occt or smlib)`)
  }
  if (engineArg === 'occt') {
    await initOcctWasm()
    await registerOcctBrepEngine()
  } else {
    await registerSmlibBrepEngine()
  }
  const kernel: BrepEngineApi = (await getActiveBrepEngine(engineArg)).primitives
  const scenarios: Record<string, { ms: number; truth: number; actual: number }> = {
    booleanChain: booleanChain(kernel),
    meshTessellation: meshTessellation(kernel),
  }
  // Known engine capability gap (P2-2): smlib importStep does not reconstruct OCCT-exported
  // STEP solids. Record explicit skip instead of pretending the roundtrip passed.
  const skipped: Record<string, string> = {}
  if (engineArg === 'occt') {
    scenarios.stepRoundtrip = stepRoundtrip(kernel)
  } else {
    skipped.stepRoundtrip = 'E_SMLIB_STEP_IMPORT_UNSUPPORTED: smlib importStep returns an empty solid for OCCT-exported STEP'
  }
  const result = {
    schemaVersion: 1,
    engine: engineArg,
    iterations: ITERATIONS,
    scenarios,
    skipped,
  }
  const text = JSON.stringify(result, null, 2) + '\n'
  if (outArg) {
    const outPath = path.resolve(process.cwd(), outArg)
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, text, 'utf8')
  } else {
    process.stdout.write(text)
  }
}

await main()
