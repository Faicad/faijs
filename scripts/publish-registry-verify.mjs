#!/usr/bin/env node
/**
 * publish-registry-verify.mjs — D8 / P3-4 发布后晋级门禁（非 warn-only）。
 *
 * 流程：
 *  1. 轮询 registry packument，确认目标版本已可从 registry 获取，且 staging dist-tag（默认 `next`）
 *     指向该版本（指数退避重试：起始 5s、翻倍、封顶 30s，默认 18 次约 13 分钟窗口，覆盖 npm CDN 传播延迟）。
 *  2. 在 `os.tmpdir()` 下新建隔离 consumer 目录，从 registry **真实安装** `@faicad/faijs@<version>`
 *     与 `@faicad/faijs-all@<version>`（`--ignore-scripts`），运行与 L4 pack-smoke 完全相同的
 *     消费契约脚本（`CONSUMER_SMOKE_MJS`）——BREP box / STEP 往返 / 默认字体 text / 伞包导出 / CLI。
 *  3. 只有两步全部通过且未传 `--no-promote` 时，才执行 `npm dist-tag add <pkg>@<version> latest`
 *     把两个包一起晋级到 `latest`；随后轮询 packument 确认 `dist-tags.latest === version`。
 *     任一环节失败 → 立即非零退出，绝不静默晋级、绝不 warn-only 放行。
 *
 * 用法：
 *   node scripts/publish-registry-verify.mjs --version=0.53.0 [--no-promote] [--registry=...]
 *   node scripts/publish-registry-verify.mjs --self-test
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CONSUMER_SMOKE_MJS, resolveNpmCli } from './pack-smoke.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const PUBLISH_PACKAGES = ['@faicad/faijs', '@faicad/faijs-all']

export function assertPublishSafetyArgs({ skipCI, dryRun }) {
  if (skipCI && !dryRun) {
    throw new Error('E_PUBLISH_SKIP_CI_FORBIDDEN: -SkipCI is forbidden for non-dry-run publish (plan D8)')
  }
  return true
}

export function decidePromotion({ stagingOk, smokeOk, promoteError }) {
  if (!stagingOk || !smokeOk) return { promote: false, reason: 'registry install or consumer smoke failed; latest must NOT be promoted' }
  if (promoteError) return { promote: false, reason: `dist-tag promotion failed: ${promoteError}` }
  return { promote: true, reason: 'registry smoke passed; promote latest' }
}

async function fetchJson(url, timeoutMs = 30_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } })
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function normRegistry(url) {
  return url.endsWith('/') ? url : url + '/'
}

async function pollUntil(label, attempts, delayMs, fn, { maxDelayMs = 30_000 } = {}) {
  let lastErr = ''
  // Exponential backoff: npm CDN propagation can take minutes; a flat short window
  // fails spuriously right after publish (seen on 0.53.2: 18×5s all 404 before CDN caught up).
  for (let i = 1; i <= attempts; i++) {
    try {
      const v = await fn()
      if (v) return v
      lastErr = 'returned falsy / version not visible yet'
    } catch (e) {
      lastErr = e?.message || String(e)
    }
    process.stdout.write(`[publish-verify] waiting for ${label} (attempt ${i}/${attempts}): ${lastErr}\n`)
    if (i < attempts) {
      await new Promise((r) => setTimeout(r, Math.min(delayMs * 2 ** (i - 1), maxDelayMs)))
    }
  }
  throw new Error(`[publish-verify] FAILED after ${attempts} attempts: ${label} — ${lastErr}`)
}

function runNpm(args, cwd, timeoutMs = 600_000) {
  const npmCli = resolveNpmCli()
  const r = spawnSync(process.execPath, [npmCli, ...args], {
    cwd,
    encoding: 'utf8',
    shell: false,
    timeout: timeoutMs,
  })
  if (r.error || r.status !== 0) {
    throw new Error(`npm ${args.join(' ')} failed (exit=${r.status ?? r.error?.message}):\n${(r.stdout || '').slice(-2000)}\n${(r.stderr || '').slice(-2000)}`)
  }
  return r
}

async function defaultInstallAndSmoke(reg, version, keepTmp) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faijs-registry-verify-'))
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'faijs-registry-verify-consumer',
      version: '1.0.0',
      private: true,
      type: 'module',
    }, null, 2))
    process.stdout.write(`[publish-verify] npm install exact published versions ${version} from ${reg} into ${tmp}\n`)
    runNpm([
      'install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error',
      '--registry', reg,
      ...PUBLISH_PACKAGES.map((p) => `${p}@${version}`),
    ], tmp)
    fs.writeFileSync(path.join(tmp, 'smoke.mjs'), CONSUMER_SMOKE_MJS, 'utf8')
    const r = spawnSync(process.execPath, ['smoke.mjs'], { cwd: tmp, encoding: 'utf8', shell: false, timeout: 240_000 })
    if (r.error || r.status !== 0) {
      throw new Error(`registry consumer smoke failed (exit=${r.status ?? r.error?.message}) — latest NOT promoted:\n${r.stdout || ''}\n${r.stderr || ''}`)
    }
    process.stdout.write(`[publish-verify] registry consumer smoke OK: ${(r.stdout || '').trim().split(/\r?\n/).pop()}\n`)
  } finally {
    if (!keepTmp) fs.rmSync(tmp, { recursive: true, force: true })
  }
}

export async function verifyAndPromote({
  version,
  registry = 'https://registry.npmjs.org/',
  stagingTag = 'next',
  promoteTag = 'latest',
  noPromote = false,
  attempts = 18,
  delayMs = 5000,
  keepTmp = false,
}, deps = {}) {
  if (!version) throw new Error('version is required')
  // 可注入依赖仅供离线测试（验证「冒烟失败绝不晋级」「部分晋级失败给恢复 runbook」）；CLI 永远走默认真实实现。
  const npmRun = deps.runNpm || runNpm
  const fetchPackument = deps.fetchJson || fetchJson
  const installSmoke = deps.installSmoke || defaultInstallAndSmoke
  const reg = normRegistry(registry)

  const encPkg = (pkg) => encodeURIComponent(pkg)
  // 1. staging tag + version packument reachable on registry
  for (const pkg of PUBLISH_PACKAGES) {
    await pollUntil(`${pkg}@${version} packument on registry`, attempts, delayMs, async () => {
      const meta = await fetchPackument(`${reg}${encPkg(pkg)}/${version}`)
      return meta && meta.name === pkg && meta.version === version ? meta : null
    })
  }
  // Staging tag pointer check (core carries dist-tags.next used by `npm install pkg@next`; exact-version install above is tag-independent)
  await pollUntil(`dist-tags.${stagingTag} on core packument`, attempts, delayMs, async () => {
    const pack = await fetchPackument(`${reg}${encPkg(PUBLISH_PACKAGES[0])}`)
    return pack?.['dist-tags']?.[stagingTag] === version ? true : false
  }).catch((e) => {
    throw new Error(`staging tag ${stagingTag} does not point to ${version} on registry — refusing to verify/promote: ${e.message}`, { cause: e })
  })

  // 2. isolated consumer install from registry + shared L4 smoke
  await installSmoke(reg, version, keepTmp)

  if (noPromote) {
    process.stdout.write('[publish-verify] --no-promote set: verification succeeded, latest left unchanged\n')
    return { promoted: false, version }
  }

  // 3. promote latest on BOTH packages (only after both verified above), then confirm packuments.
  // `npm dist-tag add` is idempotent: on transient failure after a partial promotion, simply re-run
  // this same command for the same version to finish converging both tags (recovery runbook P3-4).
  for (const pkg of PUBLISH_PACKAGES) {
    let lastPromoteErr = null
    for (let a = 1; a <= 3; a++) {
      try {
        npmRun(['dist-tag', 'add', `${pkg}@${version}`, promoteTag, '--registry', reg], ROOT)
        lastPromoteErr = null
        break
      } catch (e) {
        lastPromoteErr = e
      }
    }
    if (lastPromoteErr) {
      throw new Error(
        `dist-tag promotion failed for ${pkg} after 3 attempts (umbrella/core latest pair may be partially converged).\n` +
          `RECOVERY RUNBOOK: once npm registry is reachable again, run\n` +
          `  node scripts/publish-registry-verify.mjs --version=${version} --staging-tag=${stagingTag} --promote-tag=${promoteTag}\n` +
          `to re-verify the immutable registry tarballs and idempotently finish dist-tag convergence.\nCause: ${lastPromoteErr.message}`,
      )
    }
  }
  for (const pkg of PUBLISH_PACKAGES) {
    await pollUntil(`dist-tags.${promoteTag} === ${version} on ${pkg}`, attempts, delayMs, async () => {
      const pack = await fetchPackument(`${reg}${encPkg(pkg)}`)
      return pack?.['dist-tags']?.[promoteTag] === version ? true : false
    })
  }
  process.stdout.write(`[publish-verify] OK: both packages promoted and confirmed at dist-tags.${promoteTag} = ${version}\n`)
  return { promoted: true, version }
}

function selfTest() {
  let threw = false
  try { assertPublishSafetyArgs({ skipCI: true, dryRun: false }) } catch (e) { threw = String(e.message).includes('E_PUBLISH_SKIP_CI_FORBIDDEN') }
  if (!threw) throw new Error('skipCI on non-dry-run was NOT rejected')
  if (!assertPublishSafetyArgs({ skipCI: true, dryRun: true })) throw new Error('skipCI on dry-run should be allowed')
  if (decidePromotion({ stagingOk: true, smokeOk: false }).promote !== false) throw new Error('smoke failure must block promotion')
  if (decidePromotion({ stagingOk: false, smokeOk: true }).promote !== false) throw new Error('staging failure must block promotion')
  if (decidePromotion({ stagingOk: true, smokeOk: true }).promote !== true) throw new Error('clean verification should promote')
  process.stdout.write('publish-registry-verify self-test OK\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) {
    try { selfTest() } catch (e) { process.stderr.write(String(e.stack || e) + '\n'); process.exit(1) }
  } else {
    const val = (k, d) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d
    const rootVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).config?.faijsVersion
    verifyAndPromote({
      version: val('version', rootVersion),
      registry: val('registry', 'https://registry.npmjs.org/'),
      stagingTag: val('staging-tag', 'next'),
      promoteTag: val('promote-tag', 'latest'),
      noPromote: argv.includes('--no-promote'),
      attempts: Number(val('attempts', '18')),
      delayMs: Number(val('delay-ms', '5000')),
    }).catch((e) => {
      process.stderr.write(`${e.stack || e}\n`)
      process.exit(1)
    })
  }
}
