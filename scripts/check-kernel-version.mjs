#!/usr/bin/env node
/**
 * check-kernel-version — CI / 本地测试开跑前的 2 秒内核版本 preflight。
 *
 * 断言：
 *   1. 实际安装的 `node_modules/occt-wasm/package.json` 存在（直接 fs 读路径，
 *      不走 `require('occt-wasm/package.json')` —— 该包 exports 不开放 package.json）。
 *   2. 实装版本 == 根 package-lock.json 中 `packages['node_modules/occt-wasm'].version`。
 *   3. 实装版本满足 `packages/core/package.json` 的 `peerDependencies['occt-wasm']` range。
 *
 * 任一不符：10 秒内非零退出并提示 `npm ci`（错误内核版本会让几何测试出现 4 个假红）。
 * 用法：node scripts/check-kernel-version.mjs [--self-test]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 支持 `^x.y.z`、`~x.y.z`、精确版本与空格分隔的 `||` / 区间并集子集（覆盖本仓实际声明）。 */
export function satisfiesSemver(version, range) {
  if (!range || range === '*' || range === 'latest') return true
  return range.split('||').some((altRaw) => {
    const alt = altRaw.trim()
    if (!alt || alt === '*') return true
    return alt.split(/\s+/).every((clause) => matchClause(version, clause))
  })
}

function matchClause(version, clause) {
  const m = clause.match(/^(\^|~|>=|<=|>|<|=)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|\d+\.\d+|\d+)$/)
  if (!m) return false
  const [, op = '=', raw] = m
  const v = parseVer(version)
  const r = parseVer(raw)
  if (!v || !r) return false
  if (op === '^') {
    if (cmp(v, r) < 0) return false
    const upper = r[0] > 0 ? [r[0] + 1, 0, 0] : r[1] > 0 ? [0, r[1] + 1, 0] : [0, 0, r[2] + 1]
    return cmp(v, upper) < 0
  }
  if (op === '~') {
    return cmp(v, r) >= 0 && cmp(v, [r[0], r[1] + 1, 0]) < 0
  }
  if (op === '>=') return cmp(v, r) >= 0
  if (op === '<=') return cmp(v, r) <= 0
  if (op === '>') return cmp(v, r) > 0
  if (op === '<') return cmp(v, r) < 0
  return cmp(v, r) === 0
}

function parseVer(s) {
  const parts = String(s).split('-')[0].split('.').map(Number)
  if (parts.some((n) => !Number.isInteger(n))) return null
  while (parts.length < 3) parts.push(0)
  return parts.slice(0, 3)
}

function cmp(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

export function checkKernelVersion(root = ROOT) {
  const errors = []
  const instPkgPath = path.join(root, 'node_modules', 'occt-wasm', 'package.json')
  const lockPath = path.join(root, 'package-lock.json')
  const corePkgPath = path.join(root, 'packages', 'core', 'package.json')
  if (!fs.existsSync(instPkgPath)) {
    return ['E_KERNEL_PREFLIGHT_MISSING: node_modules/occt-wasm is not installed — run `npm ci` first']
  }
  const installed = JSON.parse(fs.readFileSync(instPkgPath, 'utf8')).version
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  const lockVer = lock.packages?.['node_modules/occt-wasm']?.version
  const peerRange = JSON.parse(fs.readFileSync(corePkgPath, 'utf8')).peerDependencies?.['occt-wasm']
  if (installed !== lockVer) {
    errors.push(
      `E_KERNEL_PREFLIGHT_LOCK_MISMATCH: installed occt-wasm=${installed} != lockfile=${lockVer} — run \`npm ci\``,
    )
  }
  if (!satisfiesSemver(installed, peerRange)) {
    errors.push(
      `E_KERNEL_PREFLIGHT_PEER_MISMATCH: occt-wasm=${installed} does not satisfy core peer ${peerRange} — run \`npm ci\``,
    )
  }
  return errors
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    const ok =
      satisfiesSemver('5.29.0', '^5.29.0') &&
      satisfiesSemver('5.29.1', '^5.29.0') &&
      !satisfiesSemver('6.0.0', '^5.29.0') &&
      !satisfiesSemver('5.28.0', '^5.29.0')
    if (!ok) { process.stderr.write('self-test failed\n'); process.exit(1) }
    process.stdout.write('check-kernel-version: self-test OK\n')
  } else {
    const errs = checkKernelVersion()
    if (errs.length) {
      for (const e of errs) process.stderr.write(e + '\n')
      process.exit(1)
    }
    process.stdout.write('check-kernel-version: OK (installed == lockfile == satisfies core peer)\n')
  }
}
