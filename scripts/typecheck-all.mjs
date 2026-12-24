#!/usr/bin/env node
/**
 * typecheck-all — 全仓统一类型门禁（单一入口，本地 pre-push 与 CI 共用）。
 *
 * 覆盖：
 *   1. 根 `tsconfig.json`（全部包 src 共享 paths 检查）
 *   2. 根 `tsconfig.scripts.json`（`scripts 目录下所有 ts 文件` + 根 `vitest.config.ts`）
 *   3. 全部声明了 `typecheck` 脚本的 workspace 包（各包 `tsconfig.json` 均含 `src` + `test`）
 *   4. 若存在 `tsconfig.type-tests.json` 则执行 `.test-d.ts` 类型契约测试（无需 tsc emit）
 *
 * 包级 typecheck 用有界并发（默认 4，可用 `--concurrency=N` 调整）执行；所有任务跑完后
 * 一次性汇总全部失败项并返回非零退出码（不遇第一个失败短路漏报）。
 * 用法：node scripts/typecheck-all.mjs [--concurrency=4] [--skip-root] [--self-test]
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TSC_BIN = path.join(ROOT, 'node_modules/typescript/bin/tsc')

function runCommand(label, command, args, cwd = ROOT) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      shell: false,
      windowsHide: true,
    })
    let out = ''
    child.stdout?.on('data', (d) => { out += d.toString() })
    child.stderr?.on('data', (d) => { out += d.toString() })
    child.on('close', (code) => {
      resolve({ label, code: code ?? 1, ms: Date.now() - t0, output: out })
    })
    child.on('error', (err) => {
      resolve({ label, code: 1, ms: Date.now() - t0, output: String(err) })
    })
  })
}

/**
 * 解析 `npm-cli.js` 的入口路径。
 *
 * 为什么按平台找：CI 的 `node` 来自 actions/setup-node 的 hostedtoolcache
 * （`<prefix>/bin/node`），Bundled npm 在 `<prefix>/lib/node_modules/npm/bin/npm-cli.js`，
 * 而 Windows 的 node 安装把 npm 放在 `<node 目录>/node_modules/npm/bin/npm-cli.js`。
 * 早先只在 `dirname(process.execPath)` 下拼 `node_modules/...`，在 Linux 上必然
 * MODULE_NOT_FOUND（CI 实测 10/13 个 workspace typecheck job 直接挂在这一行）。
 *
 * 优先级：`npm_execpath`（npm 生命周期脚本注入，最权威）→ 平台标准布局 → 退出码可诊断的占位。
 */
function resolveNpmCli() {
  if (process.env.npm_execpath) return process.env.npm_execpath
  const binDir = path.dirname(process.execPath)
  const candidates = process.platform === 'win32'
    ? [path.join(binDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [
        path.join(binDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        path.join(binDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ]
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0]
}

/** 解析 args（供自测纯逻辑校验使用）。 */
export function parseConcurrency(argv, fallback = 4) {
  for (const a of argv) {
    if (a.startsWith('--concurrency=')) {
      const n = Number(a.slice('--concurrency='.length))
      if (!Number.isInteger(n) || n < 1) throw new Error(`invalid --concurrency: ${a}`)
      return Math.min(n, 16)
    }
  }
  return fallback
}

async function pool(items, limit, worker) {
  const results = new Array(items.length)
  let idx = 0
  async function runOne() {
    while (idx < items.length) {
      const i = idx++
      results[i] = await worker(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runOne))
  return results
}

function selfTest() {
  try { parseConcurrency(['--concurrency=0']) } catch { return process.stdout.write('typecheck-all: self-test OK\n') }
  throw new Error('expected invalid concurrency to throw')
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) { selfTest(); return }
  const concurrency = parseConcurrency(argv)
  const skipRoot = argv.includes('--skip-root')
  const jobs = []
  if (!skipRoot) {
    jobs.push(['root tsconfig.json', process.execPath, [TSC_BIN, '--noEmit', '-p', 'tsconfig.json']])
    jobs.push(['scripts tsconfig.scripts.json', process.execPath, [TSC_BIN, '--noEmit', '-p', 'tsconfig.scripts.json']])
  }
  const rootPj = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const npmCli = resolveNpmCli()
  for (const ws of rootPj.workspaces || []) {
    const pjPath = path.join(ROOT, ws, 'package.json')
    if (!fs.existsSync(pjPath)) continue
    const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'))
    if (pj.scripts?.typecheck) {
      jobs.push([`workspace ${pj.name}`, process.execPath, [npmCli, 'run', 'typecheck', '-w', pj.name]])
    }
  }
  const tsTypeTests = path.join(ROOT, 'tsconfig.type-tests.json')
  if (fs.existsSync(tsTypeTests)) {
    jobs.push(['type-tests tsconfig.type-tests.json', process.execPath, [TSC_BIN, '--noEmit', '-p', 'tsconfig.type-tests.json']])
  }

  const results = await pool(jobs, concurrency, ([label, cmd, args]) => runCommand(label, cmd, args))
  let failed = 0
  for (const r of results) {
    if (r.code !== 0) {
      failed++
      process.stderr.write(`\n=== FAILED ${r.label} (exit=${r.code}, ${(r.ms / 1000).toFixed(1)}s) ===\n`)
      process.stderr.write(r.output + '\n')
    } else {
      process.stdout.write(`OK ${r.label} (${(r.ms / 1000).toFixed(1)}s)\n`)
    }
  }
  if (failed > 0) {
    process.stderr.write(`\ntypecheck-all: ${failed}/${results.length} typecheck job(s) FAILED\n`)
    process.exit(1)
  }
  process.stdout.write(`typecheck-all: all ${results.length} typecheck jobs passed (src + test + scripts)\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
