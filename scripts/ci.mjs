#!/usr/bin/env node
// ci.mjs — 统一 CI 执行器（唯一入口，消费 quality-manifest.mjs 这一份 SSOT）。
//
// 设计原则（方案 Phase 0A / D2）：
//   1. 静态门禁阶段先全量收集失败项（不首错即停），lint/typecheck/doc-sync 串行（8GB
//      内存机器防 OOM），其余轻守卫与 self-test 并行池执行；全部结果汇总后统一判红。
//   2. 测试阶段每个包在独立外部硬看门狗（run-tests-with-watchdog.mjs）下执行，防同步
//      wasm 死锁冻结 vitest 计时器；测试输出先做 ANSI SGR 剥离再做 `stderr |` 零容忍扫描
//      （修复旧 ci.ps1 曾踩过的彩色转义漏判）。
//   3. 所有子进程 shell:false（npm 走 node_modules/npm/bin/npm-cli.js，tsx 走 node_modules/tsx），
//      避免 Windows .cmd shim / 引号转义 / DEP0190 警告。
//   4. 结束输出机器可读报告 out/quality-metrics.json（各步退出码、耗时、失败清单、stderr 违规）。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  ROOT,
  STATIC_GUARDS,
  TEST_PACKAGES,
  SPECIAL_TEST_SUITES,
  DOC_SYNC_SCRIPT,
} from './quality-manifest.mjs'

export const PROFILES = {
  static: { static: true },
  tests: { build: true, tests: true, prSubset: true },
  'pack-smoke': { build: true, packSmoke: true },
  'pr-fast': { static: true, build: true, tests: true, prSubset: true, packSmoke: true, diffCoverage: true },
  'merge-queue': { static: true, build: true, tests: true, prSubset: false, packSmoke: true, e2e: true, diffCoverage: true, mutationProof: true },
  nightly: { static: true, build: true, tests: true, prSubset: false, packSmoke: true, e2e: true, nightlySuites: true, perfBudget: true },
  publish: { static: true, build: true, tests: true, prSubset: false, packSmoke: true, e2e: true, publishChecks: true },
}

const LOCAL_NPM_CLI = path.join(ROOT, 'node_modules/npm/bin/npm-cli.js')
const NODE_SIBLING_NPM_CLI = path.resolve(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
const TSX_CLI = path.join(ROOT, 'node_modules/tsx/dist/cli.mjs')
const VITEST_CLI = path.join(ROOT, 'node_modules/vitest/vitest.mjs')
const WATCHDOG = path.join(ROOT, 'scripts/run-tests-with-watchdog.mjs')

export function resolveNpmCliPath() {
  for (const cand of [process.env.npm_execpath, NODE_SIBLING_NPM_CLI, LOCAL_NPM_CLI]) {
    if (cand && cand.endsWith('npm-cli.js') && fs.existsSync(cand)) return cand
  }
  return null
}

export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
}

export function findStderrBlocks(output) {
  const lines = stripAnsi(output).split(/\r?\n/)
  const blocks = []
  let cur = null
  for (const line of lines) {
    if (/^\s*stderr \|/.test(line)) {
      cur = [line]
      blocks.push(cur)
    } else if (cur && /^\s+\S/.test(line) && !/^\s*\w+\s+\d+ms/.test(line)) {
      cur.push(line)
    } else {
      cur = null
    }
  }
  return blocks.map((b) => b.join('\n'))
}

export function resolveCommand(cmd, args) {
  if (cmd === 'node') return { file: process.execPath, args }
  if (cmd === 'tsx') return { file: process.execPath, args: [TSX_CLI, ...args] }
  if (cmd === 'vitest') return { file: process.execPath, args: [VITEST_CLI, ...args] }
  if (cmd === 'npm') {
    const npmCli = resolveNpmCliPath()
    if (npmCli) return { file: process.execPath, args: [npmCli, ...args] }
    return { file: process.platform === 'win32' ? 'npm.cmd' : 'npm', args }
  }
  return { file: cmd, args }
}

function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* ignore */ }
  } else {
    try { process.kill(-pid, 'SIGKILL') } catch {
      try { process.kill(pid, 'SIGKILL') } catch { /* ignore */ }
    }
  }
}

export function runProcess({ cmd, args, cwd = ROOT, timeoutMs = 15 * 60_000, env = {}, tee = true, logStream = null }) {
  return new Promise((resolvePromise) => {
    const { file, args: finalArgs } = resolveCommand(cmd, args)
    const start = Date.now()
    const child = spawn(file, finalArgs, {
      cwd,
      shell: false,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    let output = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child.pid)
      setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 3000)
    }, timeoutMs)

    const onData = (buf, isErr) => {
      const text = buf.toString('utf8')
      output += text
      if (output.length > 20_000_000) output = output.slice(-12_000_000)
      if (tee) (isErr ? process.stderr.write(text) : process.stdout.write(text))
      if (logStream) logStream.write(text)
    }
    child.stdout.on('data', (b) => onData(b, false))
    child.stderr.on('data', (b) => onData(b, true))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolvePromise({ ok: false, exitCode: 1, durationMs: Date.now() - start, timedOut, output: output + '\n' + String(err) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ ok: code === 0 && !timedOut, exitCode: timedOut ? 2 : (code ?? 1), durationMs: Date.now() - start, timedOut, output })
    })
  })
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i], i)
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => worker())
  await Promise.all(workers)
  return results
}

export function buildStaticPlan() {
  const serialHeavy = [
    { id: 'lint', cmd: 'npm', args: ['run', 'lint'], timeoutMs: 15 * 60_000 },
    { id: 'typecheck', cmd: 'node', args: ['scripts/typecheck-all.mjs', `--concurrency=${os.totalmem() < 12e9 ? 2 : 4}`], timeoutMs: 15 * 60_000 },
    ...TEST_PACKAGES.filter((t) => t.apiCoverage).map((t) => ({
      id: `api-coverage:${t.dir}`,
      cmd: 'tsx',
      args: ['scripts/check-api-test-coverage.ts', `--package=${t.dir}`],
      timeoutMs: 15 * 60_000,
    })),
  ]
  const parallelLight = []
  for (const g of STATIC_GUARDS) {
    parallelLight.push({ id: `guard:${g.id}`, cmd: g.cmd, args: g.args, timeoutMs: 12 * 60_000 })
    if (g.selfTest) {
      parallelLight.push({
        id: `guard-selftest:${g.id}`,
        cmd: g.cmd,
        args: [g.args[0], ...g.selfTest],
        timeoutMs: 8 * 60_000,
      })
    }
  }
  return { serialHeavy, parallelLight, docSync: { id: `doc-sync:${DOC_SYNC_SCRIPT}`, cmd: 'npm', args: ['run', DOC_SYNC_SCRIPT], timeoutMs: 20 * 60_000 } }
}

export function buildTestPlan(profile, profileCfg) {
  const tests = []
  for (const t of TEST_PACKAGES) {
    // prSubset 仅对声明了 prFiles 的包裁剪文件列表；其余包全量跑。
    if (profileCfg.prSubset && t.prFiles?.length) {
      tests.push({
        id: `test:${t.dir}`,
        cmd: ['npm', 'run', 'test', '--', ...t.prFiles],
        cwd: path.join(ROOT, 'packages', t.dir),
        budgetMs: t.budgetMs,
      })
    } else {
      tests.push({
        id: `test:${t.dir}`,
        cmd: ['npm', 'run', 'test'],
        cwd: path.join(ROOT, 'packages', t.dir),
        budgetMs: t.budgetMs,
      })
    }
  }
  const specialSuites = []
  for (const s of SPECIAL_TEST_SUITES) {
    const isPackSmoke = s.profile === 'pack-smoke'
    const isNightly = s.profile === 'nightly'
    const isAlways = s.profile === 'always'
    if (isAlways || (isPackSmoke && profileCfg.packSmoke) || (isNightly && profileCfg.nightlySuites)) {
      specialSuites.push({ id: `special:${s.id}`, cwd: path.join(ROOT, s.pkgDir), script: s.script, budgetMs: 900_000 })
    }
  }
  void profile
  return { tests, specialSuites }
}

function printSummaryAndMetrics(profile, startedAt, results, stderrViolations, extraMetrics = {}) {
  const durationMs = Date.now() - startedAt
  const failed = results.filter((r) => !r.ok)
  const outDir = path.join(ROOT, 'out')
  fs.mkdirSync(outDir, { recursive: true })
  const metrics = {
    schemaVersion: 1,
    profile,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs,
    node: process.version,
    platform: process.platform,
    ok: failed.length === 0 && stderrViolations.length === 0,
    stepCount: results.length,
    passCount: results.filter((r) => r.ok).length,
    failCount: failed.length,
    failures: failed.map((r) => ({ id: r.id, exitCode: r.exitCode, durationMs: r.durationMs, timedOut: r.timedOut || false })),
    stderrViolations,
    steps: results.map(({ output: _o, ...rest }) => rest),
    ...extraMetrics,
  }
  fs.writeFileSync(path.join(outDir, 'quality-metrics.json'), JSON.stringify(metrics, null, 2) + '\n', 'utf8')
  process.stdout.write('\n============================================\n')
  process.stdout.write(`CI profile=${profile}: ${metrics.passCount}/${metrics.stepCount} steps passed (${(durationMs / 1000).toFixed(1)}s)\n`)
  for (const f of failed) process.stdout.write(`  FAIL  ${f.id} (exit=${f.exitCode}${f.timedOut ? ', TIMEOUT' : ''}, ${(f.durationMs / 1000).toFixed(1)}s)\n`)
  if (stderrViolations.length) process.stdout.write(`  STDERR violations: ${stderrViolations.length} block(s)\n`)
  process.stdout.write(`  metrics: out/quality-metrics.json\n`)
  process.stdout.write('============================================\n')
  return metrics.ok
}

async function main() {
  const argv = process.argv.slice(2)
  const flags = argv.filter((a) => a.startsWith('--'))
  const positional = argv.filter((a) => !a.startsWith('--'))
  let profileName = positional[0] || 'merge-queue'
  for (const a of flags) if (a.startsWith('--profile=')) profileName = a.slice('--profile='.length)

  const profileCfg = PROFILES[profileName]
  if (!profileCfg) {
    console.error(`ci.mjs: unknown profile "${profileName}" (valid: ${Object.keys(PROFILES).join(', ')})`)
    process.exit(2)
  }

  let logStream = null
  const logFlag = flags.find((f) => f.startsWith('--log-file='))
  if (logFlag) {
    const p = path.resolve(ROOT, logFlag.slice('--log-file='.length))
    logStream = fs.createWriteStream(p, { encoding: 'utf8' })
  }

  const startedAt = Date.now()
  const results = []
  const stderrViolations = []
  process.stdout.write(`[ci.mjs] profile=${profileName} node=${process.version} cpus=${os.cpus().length} ramGB=${(os.totalmem() / 1e9).toFixed(1)}\n`)

  const record = (id, r) => {
    results.push({ id, ...r })
    process.stdout.write(`\n[ci.mjs] ${r.ok ? 'OK  ' : 'FAIL'} ${id} (${(r.durationMs / 1000).toFixed(1)}s, exit=${r.exitCode})\n`)
  }

  if (profileCfg.static) {
    process.stdout.write('\n==> [static] kernel-version preflight\n')
    record('preflight:kernel-version', await runProcess({ cmd: 'node', args: ['scripts/check-kernel-version.mjs'], logStream }))

    const plan = buildStaticPlan()
    process.stdout.write('\n==> [static] heavy serial/2-pool checks (lint, typecheck, api-coverage)\n')
    const heavyResults = await mapPool(plan.serialHeavy, 1, async (item) => {
      process.stdout.write(`\n[ci.mjs] running ${item.id}\n`)
      const r = await runProcess({ cmd: item.cmd, args: item.args, timeoutMs: item.timeoutMs, logStream })
      record(item.id, r)
      return r
    })
    void heavyResults

    process.stdout.write('\n==> [static] parallel guards + guard self-tests (collect all failures)\n')
    const lightItems = [...plan.parallelLight]
    await mapPool(lightItems, os.totalmem() < 12e9 ? 2 : 4, async (item) => {
      const r = await runProcess({ cmd: item.cmd, args: item.args, timeoutMs: item.timeoutMs, logStream })
      record(item.id, r)
      return r
    })

    process.stdout.write('\n==> [static] doc-sync\n')
    record(plan.docSync.id, await runProcess({ cmd: plan.docSync.cmd, args: plan.docSync.args, timeoutMs: plan.docSync.timeoutMs, logStream }))
  }

  if (profileCfg.build) {
    process.stdout.write('\n==> [build] clean topological build\n')
    const b = await runProcess({ cmd: 'npm', args: ['run', 'build'], timeoutMs: 25 * 60_000, logStream })
    record('build', b)
    // Run post-build checks unconditionally — collect all failures, never skip on前置失败
    record('post-build:dist-clean', await runProcess({ cmd: 'node', args: ['scripts/check-dist-clean.mjs', '--require-built'], logStream }))
    record('post-build:dist-sync', await runProcess({ cmd: 'node', args: ['scripts/check-dist-sync.mjs'], logStream }))
    record('post-build:kernel-version', await runProcess({ cmd: 'node', args: ['scripts/check-kernel-version.mjs'], logStream }))
  }

  if (profileCfg.tests || profileCfg.packSmoke) {
    process.stdout.write('\n==> [tests] fetch test brepkit kernels (idempotent)\n')
    record('test-kernels', await runProcess({ cmd: 'node', args: ['scripts/fetch-test-kernels.mjs'], timeoutMs: 10 * 60_000, logStream }))

    if (profileCfg.tests) {
      const { tests } = buildTestPlan(profileName, profileCfg)
      for (const t of tests) {
        process.stdout.write(`\n[ci.mjs] running ${t.id} budget=${t.budgetMs}ms\n`)
        // watchdog 在 Windows 用 shell:true 生成子进程，故传无空格的 `npm` 作 cmd[0]，
        // 不传 process.execPath（C:\Program Files\... 含空格会被 cmd.exe 拆断）。
        const r = await runProcess({
          cmd: 'node',
          args: [WATCHDOG, '--budget-ms', String(t.budgetMs), '--cwd', path.relative(ROOT, t.cwd), '--', ...t.cmd],
          timeoutMs: t.budgetMs + 120_000,
          logStream,
        })
        const stderrBlocks = findStderrBlocks(r.output)
        if (stderrBlocks.length > 0) {
          stderrViolations.push(...stderrBlocks.slice(0, 5).map((b) => `[${t.id}] ${b.slice(0, 500)}`))
          process.stdout.write(`\n[ci.mjs] STDERR ZERO-TOLERANCE VIOLATION in ${t.id} (${stderrBlocks.length} blocks)\n`)
        }
        record(t.id, r.ok && stderrBlocks.length === 0 ? r : { ...r, ok: false })
      }
    }

    if (profileCfg.packSmoke) {
      // L4 tarball 结构与双包隔离安装冒烟（在 install-smoke 之前先跑快速结构闸）
      record('pack-smoke:L4', await runProcess({ cmd: 'node', args: ['scripts/pack-smoke.mjs'], timeoutMs: 20 * 60_000, logStream }))
      const { specialSuites } = buildTestPlan(profileName, profileCfg)
      for (const s of specialSuites.filter((s) => s.id.startsWith('special:') && SPECIAL_TEST_SUITES.find((m) => `special:${m.id}` === s.id)?.profile === 'pack-smoke')) {
        process.stdout.write(`\n[ci.mjs] running ${s.id}\n`)
        record(s.id, await runProcess({
          cmd: 'node',
          args: [WATCHDOG, '--budget-ms', String(s.budgetMs), '--cwd', path.relative(ROOT, s.cwd), '--', 'npm', 'run', s.script.replace(/^npm run /, '')],
          timeoutMs: s.budgetMs + 120_000,
          logStream,
        }))
      }
    }
  }

  if (profileCfg.diffCoverage) {
    process.stdout.write('\n==> [coverage] core v8 coverage collection + diff-cover gate\n')
    const covBudget = 20 * 60_000
    const cov = await runProcess({
      cmd: 'node',
      args: [WATCHDOG, '--budget-ms', String(covBudget), '--cwd', 'packages/core', '--', 'npm', 'run', 'test:coverage'],
      timeoutMs: covBudget + 120_000,
      logStream,
    })
    record('coverage:collect', cov)
    // P3-1 full coverage monotonic baseline (must never drop below scripts/coverage-baseline.json)
    record('coverage:baseline', await runProcess({
      cmd: 'node',
      args: ['scripts/check-coverage-baseline.mjs'],
      logStream,
    }))
    // Run diff-cover unconditionally — even if coverage collection failed, the report is still useful
    const base = process.env.CI_DIFF_BASE || 'origin/main'
    record('coverage:diff-cover', await runProcess({
      cmd: 'node',
      args: ['scripts/diff-coverage.mjs', `--base=${base}`],
      logStream,
    }))
  }

  if (profileCfg.mutationProof) {
    process.stdout.write('\n==> [static] P0/P1 mutation proof gate\n')
    record('mutation-proof:enforce', await runProcess({
      cmd: 'node',
      args: ['scripts/check-mutation-proof.mjs', '--enforce'],
      logStream,
    }))
  }

  if (profileCfg.nightlySuites) {
    const { specialSuites } = buildTestPlan(profileName, profileCfg)
    for (const s of specialSuites.filter((s) => SPECIAL_TEST_SUITES.find((m) => `special:${m.id}` === s.id)?.profile === 'nightly')) {
      record(s.id, await runProcess({ cmd: 'npm', args: ['run', s.script.replace(/^npm run /, '')], cwd: s.cwd, timeoutMs: s.budgetMs, logStream }))
    }
    // P3-2 L0 pure-module mutation score floor (>=70%) + monotonic baseline.
    process.stdout.write('\n==> [nightly] L0 mutation testing (Stryker)\n')
    record('mutation:l0', await runProcess({
      cmd: 'node',
      args: ['scripts/run-mutation-baseline.mjs'],
      timeoutMs: 15 * 60_000,
      logStream,
    }))
  }

  if (profileCfg.perfBudget) {
    process.stdout.write('\n==> [nightly] product performance budget (OCCT + smlib)\n')
    for (const engine of ['occt', 'smlib']) {
      record(`perf-budget:${engine}`, await runProcess({
        cmd: 'node',
        args: ['scripts/run-perf-budget.mjs', `--engine=${engine}`],
        timeoutMs: 15 * 60_000,
        logStream,
      }))
    }
  }

  if (profileCfg.e2e) {
    process.stdout.write('\n==> [e2e] demo e2e (dev server + preview)\n')
    const pDir = path.join(ROOT, 'packages/demo')
    record('e2e:playwright-install', await runProcess({ cmd: 'node', args: [path.join(ROOT, 'node_modules/playwright/cli.js'), 'install', 'chromium'], cwd: pDir, timeoutMs: 10 * 60_000, logStream }))
    record('e2e:dev', await runProcess({ cmd: 'npm', args: ['run', 'test:e2e', '-w', '@faicad/faijs-demo'], timeoutMs: 20 * 60_000, logStream }))
    record('e2e:preview', await runProcess({ cmd: 'npm', args: ['run', 'test:e2e:preview', '-w', '@faicad/faijs-demo'], timeoutMs: 20 * 60_000, logStream }))
  }

  if (profileCfg.publishChecks) {
    record('publish:lockstep', await runProcess({ cmd: 'node', args: ['scripts/check-lockstep.mjs'], logStream }))
    record('publish:no-three', await runProcess({ cmd: 'node', args: ['scripts/check-no-three-published.mjs'], logStream }))
    record('publish:dist-clean', await runProcess({ cmd: 'node', args: ['scripts/check-dist-clean.mjs', '--require-built'], logStream }))
    record('publish:downstream-smoke', await runProcess({ cmd: 'node', args: ['scripts/test-downstream-smoke.mjs'], timeoutMs: 15 * 60_000, logStream }))
  }

  if (logStream) await new Promise((res) => logStream.end(res))
  const ok = printSummaryAndMetrics(profileName, startedAt, results, stderrViolations)
  process.exit(ok ? 0 : 1)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1) })
}
