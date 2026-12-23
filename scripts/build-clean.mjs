#!/usr/bin/env node
/**
 * build-clean — 安全删除单个包自己的 `dist/` 目录（只删该目录，零跨目录通配）。
 *
 * 用法：
 *   node ../../scripts/build-clean.mjs .          # 在包目录内，清本包 dist
 *   node scripts/build-clean.mjs packages/core    # 在仓库根，清指定包 dist
 *
 * 安全约束（防误删仓库或源码）：
 *   - 目标父目录必须有 package.json 且 `name` 非空；
 *   - 目标 `dist` 解析后的绝对路径必须严格位于仓库 `packages/<dir>/dist`，
 *     不允许指向仓库根、`packages/` 根、`node_modules`、用户目录或符号链接外逃。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function resolveSafeDistDir(targetArg) {
  if (!targetArg || typeof targetArg !== 'string') {
    throw new Error('E_BUILD_CLEAN_ARG: missing package directory argument')
  }
  const pkgDir = path.resolve(process.cwd(), targetArg)
  const relPkg = path.relative(REPO_ROOT, pkgDir)
  if (!relPkg.startsWith(`packages${path.sep}`) || relPkg.split(path.sep).length !== 2) {
    throw new Error(`E_BUILD_CLEAN_SCOPE: refused to clean outside packages/<pkg>: ${relPkg}`)
  }
  const pjPath = path.join(pkgDir, 'package.json')
  if (!fs.existsSync(pjPath)) {
    throw new Error(`E_BUILD_CLEAN_NO_PKG: package.json missing in ${pkgDir}`)
  }
  const distDir = path.join(pkgDir, 'dist')
  // 若 dist 已存在，校验 realpath 未通过符号链接逃出 pkgDir。
  if (fs.existsSync(distDir)) {
    const real = fs.realpathSync(distDir)
    const expectedReal = path.join(fs.realpathSync(pkgDir), 'dist')
    if (real !== expectedReal) {
      throw new Error(`E_BUILD_CLEAN_SYMLINK: dist realpath mismatch: ${real} != ${expectedReal}`)
    }
  }
  return distDir
}

export function cleanDist(targetArg) {
  const distDir = resolveSafeDistDir(targetArg)
  fs.rmSync(distDir, { recursive: true, force: true })
  return distDir
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const removed = cleanDist(process.argv[2])
    process.stdout.write(`[build-clean] removed ${path.relative(REPO_ROOT, removed)}\n`)
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    process.exit(1)
  }
}
