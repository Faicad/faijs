#!/usr/bin/env node
/**
 * copy-package-assets — 按 quality-manifest.mjs 的 ASSETS 清单拷贝构建资产并做 SHA-256 校验。
 *
 * 背景：core 的默认字体真源在 `src/assets/fonts/*.ttf`，tsc 不拷贝非 TS 文件。
 * 历史上本机 `dist` 里的字体是数月前的残留，干净 checkout 打包后缺字体。
 * 本脚本在 `tsc` 之后执行：缺源文件或 SHA-256 不一致立即退出非零。
 *
 * 用法：
 *   node scripts/copy-package-assets.mjs [pkgDir]   # 不传 pkgDir 则处理清单全部包
 *   node scripts/copy-package-assets.mjs --self-test
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ROOT, ASSETS } from './quality-manifest.mjs'

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export function collectFiles(dir, extensions) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...collectFiles(p, extensions))
    else if (extensions.some((ext) => e.name.endsWith(ext))) out.push(p)
  }
  return out.sort()
}

export function copyAssetsFor(spec, repoRoot = ROOT) {
  const srcRoot = path.resolve(repoRoot, spec.pkgDir, spec.srcDir)
  const dstRoot = path.resolve(repoRoot, spec.pkgDir, spec.dstDir)
  if (!fs.existsSync(srcRoot)) {
    throw new Error(`E_ASSET_SOURCE_MISSING: source asset dir not found: ${path.relative(repoRoot, srcRoot)}`)
  }
  const files = collectFiles(srcRoot, spec.extensions)
  if (files.length === 0) {
    throw new Error(`E_ASSET_SOURCE_EMPTY: no asset files in ${path.relative(repoRoot, srcRoot)}`)
  }
  for (const required of spec.requiredFiles || []) {
    if (!fs.existsSync(path.join(srcRoot, required))) {
      throw new Error(`E_ASSET_REQUIRED_MISSING: missing required asset ${required} in ${srcRoot}`)
    }
  }
  const copied = []
  for (const src of files) {
    const rel = path.relative(srcRoot, src)
    const dst = path.join(dstRoot, rel)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    const sHash = sha256(src)
    const dHash = sha256(dst)
    if (sHash !== dHash) {
      throw new Error(`E_ASSET_HASH_MISMATCH: SHA-256 mismatch after copying ${rel}`)
    }
    copied.push(rel.replace(/\\/g, '/'))
  }
  for (const required of spec.requiredFiles || []) {
    const dst = path.join(dstRoot, required)
    if (!fs.existsSync(dst)) throw new Error(`E_ASSET_DST_MISSING: ${required} not in dist`)
  }
  return copied
}

export function verifyAssetsFor(spec, repoRoot = ROOT) {
  const srcRoot = path.resolve(repoRoot, spec.pkgDir, spec.srcDir)
  const dstRoot = path.resolve(repoRoot, spec.pkgDir, spec.dstDir)
  const errors = []
  for (const required of spec.requiredFiles || []) {
    if (!fs.existsSync(path.join(dstRoot, required))) errors.push(`missing ${spec.dstDir}/${required}`)
  }
  for (const src of collectFiles(srcRoot, spec.extensions)) {
    const rel = path.relative(srcRoot, src)
    const dst = path.join(dstRoot, rel)
    if (!fs.existsSync(dst)) errors.push(`missing ${path.join(spec.dstDir, rel)}`)
    else if (sha256(src) !== sha256(dst)) errors.push(`hash mismatch ${path.join(spec.dstDir, rel)}`)
  }
  return errors
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'faijs-assets-selftest-'))
  try {
    const spec = {
      pkgDir: 'packages/core',
      srcDir: 'src/assets/fonts',
      dstDir: 'dist/assets/fonts',
      extensions: ['.ttf'],
      requiredFiles: ['A.ttf'],
    }
    const srcDir = path.join(tmp, spec.pkgDir, spec.srcDir)
    fs.mkdirSync(srcDir, { recursive: true })
    fs.writeFileSync(path.join(srcDir, 'A.ttf'), Buffer.from('font-bytes'))
    copyAssetsFor(spec, tmp)
    if (verifyAssetsFor(spec, tmp).length !== 0) throw new Error('expected clean verify after copy')
    fs.writeFileSync(path.join(tmp, spec.pkgDir, spec.dstDir, 'A.ttf'), Buffer.from('corrupt'))
    if (!verifyAssetsFor(spec, tmp).some((e) => e.includes('hash mismatch'))) {
      throw new Error('expected hash mismatch to be detected')
    }
    fs.rmSync(path.join(srcDir, 'A.ttf'))
    let failed = false
    try { copyAssetsFor(spec, tmp) } catch (e) { failed = /E_ASSET_REQUIRED_MISSING/.test(String(e.message)) }
    if (!failed) throw new Error('expected E_ASSET_REQUIRED_MISSING on missing required asset')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  process.stdout.write('[copy-package-assets] self-test OK\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--self-test')) selfTest()
    else {
      const verify = process.argv.includes('--verify')
      const filter = process.argv.slice(2).find((a) => !a.startsWith('--'))
      for (const spec of ASSETS) {
        if (filter && !spec.pkgDir.endsWith(filter) && spec.pkgDir !== filter) continue
        if (verify) {
          const problems = verifyAssetsFor(spec)
          if (problems.length > 0) throw new Error(`E_ASSET_VERIFY_FAILED: ${spec.pkgDir}: ${problems.join('; ')}`)
          process.stdout.write(`[copy-package-assets] ${spec.pkgDir}: assets verified OK\n`)
        } else {
          const copied = copyAssetsFor(spec)
          process.stdout.write(`[copy-package-assets] ${spec.pkgDir}: copied ${copied.length} asset(s) (${copied.join(', ')})\n`)
        }
      }
    }
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    process.exit(1)
  }
}
