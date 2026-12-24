#!/usr/bin/env node
// scripts/check-mutation-proof.mjs — P3-2 PR 变异证明模板机器检查。
//
// 规则：提交标题/PR 正文显式标注 `[P0]` / `[P1]`（或 `P0/P1 bug|fix|defect|regression`）
// 时，必须提供可复核的变异证明（默认 `out/mutation-proof.json`，模板见
// `scripts/mutation-proof.template.json`），且证明的全部必填字段齐全、
// `detected === true`、引用的测试文件真实存在、命令可复跑。
//
// 普通功能/文档提交不触发此门禁，避免误伤。核心守卫自测恒跑（STATIC_GUARDS）。
//
// 用法：
//   node scripts/check-mutation-proof.mjs --self-test
//   node scripts/check-mutation-proof.mjs --enforce
//   node scripts/check-mutation-proof.mjs --message-file=<path> --proof=<json>

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const GIT = process.env.FAIJS_GIT_BIN || 'git'
export const PROOF_FIELDS = ['target', 'mutation', 'baseline', 'detected', 'test', 'command']
export const DEFAULT_PROOF_FILE = 'out/mutation-proof.json'
export const TEMPLATE_FILE = 'scripts/mutation-proof.template.json'

/** 识别显式 P0/P1 bug 修复标记；不把 `P1-3` 之类的任务编号误判为 bug 标记。 */
export function classifyBugFix(text) {
  const src = String(text || '')
  if (/\[P0\]|\(P0\)|\bP0\s+(?:bug|fix|defect|regression)\b/i.test(src)) return 'P0'
  if (/\[P1\]|\(P1\)|\bP1\s+(?:bug|fix|defect|regression)\b/i.test(src)) return 'P1'
  return null
}

/** 校验证明对象；返回问题清单（空数组表示通过）。 */
export function validateProof(proof, root = ROOT) {
  const problems = []
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    return ['E_MUTATION_PROOF_INVALID: proof must be a JSON object']
  }
  for (const field of PROOF_FIELDS) {
    if (proof[field] === undefined || proof[field] === null || proof[field] === '') {
      problems.push(`E_MUTATION_PROOF_INCOMPLETE: missing required field '${field}'`)
    }
  }
  if (proof.detected !== true) {
    problems.push('E_MUTATION_PROOF_NOT_DETECTED: mutation must be detected (detected === true)')
  }
  for (const field of ['target', 'mutation', 'baseline', 'test', 'command']) {
    if (typeof proof[field] === 'string' && proof[field].trim().length < 6) {
      problems.push(`E_MUTATION_PROOF_TOO_SHORT: field '${field}' must carry concrete detail (>=6 chars)`)
    }
  }
  if (typeof proof.test === 'string') {
    const rel = proof.test.replace(/\\/g, '/').replace(/^\.\//, '')
    const resolved = path.resolve(root, rel)
    if (path.isAbsolute(rel) || !resolved.startsWith(path.resolve(root) + path.sep) || !fs.existsSync(resolved)) {
      problems.push(`E_MUTATION_PROOF_BAD_TEST: '${proof.test}' is not an existing in-repo test file`)
    }
  }
  if (typeof proof.command === 'string' && typeof proof.test === 'string') {
    const base = path.basename(proof.test)
    if (!proof.command.includes(base) && !/\b(?:vitest|npm run test)\b/.test(proof.command)) {
      problems.push(`E_MUTATION_PROOF_BAD_COMMAND: command must reproduce test '${base}'`)
    }
  }
  return problems
}

/** P0/P1 修复门禁主判定（纯函数）。 */
export function checkMutationProof({ text, proof, proofPath = DEFAULT_PROOF_FILE, root = ROOT }) {
  const severity = classifyBugFix(text)
  if (!severity) return { severity: null, required: false, status: 'not-required', problems: [] }
  if (proof === undefined || proof === null) {
    return {
      severity,
      required: true,
      status: 'failed',
      problems: [
        `E_MUTATION_PROOF_MISSING: ${severity} bug-fix requires a mutation proof at ${proofPath} ` +
        `(copy ${TEMPLATE_FILE} and fill all fields)`,
      ],
    }
  }
  const problems = validateProof(proof, root)
  return { severity, required: true, status: problems.length ? 'failed' : 'ok', problems }
}

export function selfTest() {
  const template = JSON.parse(fs.readFileSync(path.join(ROOT, TEMPLATE_FILE), 'utf8'))
  for (const f of PROOF_FIELDS) {
    if (!(f in template)) throw new Error(`self-test: template missing field '${f}'`)
  }
  const valid = {
    target: 'cad.fuse',
    mutation: 'inflate union volume by 1%',
    baseline: 'E_VOLUME_MISMATCH in geometry-oracle',
    detected: true,
    test: 'packages/core/test/contract/geometry-oracle.test.ts',
    command: 'vitest run packages/core/test/contract/geometry-oracle.test.ts',
  }
  if (classifyBugFix('feat(types): close P1-3 with AnglePairs')) {
    throw new Error('self-test: task id P1-3 must not be classified as P1 bug fix')
  }
  const notRequired = checkMutationProof({ text: 'feat: add syntax capability matrix', proof: undefined })
  if (notRequired.required || notRequired.status !== 'not-required') {
    throw new Error('self-test: ordinary commits must not require mutation proof')
  }
  const missing = checkMutationProof({ text: '[P1] fix: handle leak on abort', proof: undefined })
  if (missing.status !== 'failed' || !missing.problems[0].includes('E_MUTATION_PROOF_MISSING')) {
    throw new Error('self-test: missing proof must fail')
  }
  const incomplete = checkMutationProof({ text: '[P0] fix: wrong boolean result', proof: { target: 'cad.fuse' } })
  if (incomplete.status !== 'failed' || !incomplete.problems.some((p) => p.includes('E_MUTATION_PROOF_INCOMPLETE'))) {
    throw new Error('self-test: incomplete proof must fail')
  }
  const undetected = checkMutationProof({ text: '[P1] fix: wrong boolean result', proof: { ...valid, detected: false } })
  if (undetected.status !== 'failed' || !undetected.problems.some((p) => p.includes('E_MUTATION_PROOF_NOT_DETECTED'))) {
    throw new Error('self-test: undetected mutation must fail')
  }
  const badTest = checkMutationProof({ text: '[P1] fix: wrong boolean result', proof: { ...valid, test: 'test/not-existing.test.ts' } })
  if (badTest.status !== 'failed' || !badTest.problems.some((p) => p.includes('E_MUTATION_PROOF_BAD_TEST'))) {
    throw new Error('self-test: nonexistent test must fail')
  }
  const ok = checkMutationProof({ text: '[P0] fix: wrong boolean result', proof: valid })
  if (ok.status !== 'ok' || ok.severity !== 'P0') throw new Error('self-test: valid proof must pass')
  process.stdout.write('check-mutation-proof: self-test OK\n')
}

function parseArgs(argv) {
  const args = {}
  for (const a of argv) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/)
    if (!m) continue
    const [, key, val] = m
    if (key === 'self-test') args.selfTest = true
    else if (key === 'enforce') args.enforce = true
    else if (key === 'message-file') args.messageFile = val
    else if (key === 'message') args.message = val
    else if (key === 'proof') args.proof = val
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.selfTest) { selfTest(); return }
  const text = args.message
    ?? (args.messageFile ? fs.readFileSync(path.resolve(ROOT, args.messageFile), 'utf8')
      : (process.env.CI_PR_BODY
        ? `${process.env.CI_COMMIT_MESSAGE || ''}\n${process.env.CI_PR_BODY}`
        : (process.env.CI_COMMIT_MESSAGE
          || spawnSync(GIT, ['log', '-1', '--format=%B'], { cwd: ROOT, encoding: 'utf8' }).stdout
          || '')))
  const proofPath = args.proof || process.env.FAIJS_MUTATION_PROOF || DEFAULT_PROOF_FILE
  let proof
  const absProof = path.resolve(ROOT, proofPath)
  if (fs.existsSync(absProof)) {
    try { proof = JSON.parse(fs.readFileSync(absProof, 'utf8')) } catch (err) {
      process.stderr.write(`[mutation-proof] E_MUTATION_PROOF_INVALID: ${String(err)}\n`)
      process.exitCode = 1
      return
    }
  }
  const result = checkMutationProof({ text, proof, proofPath })
  process.stdout.write(`[mutation-proof] status=${result.status} severity=${result.severity ?? 'none'}\n`)
  if (result.problems.length) {
    for (const p of result.problems) process.stderr.write(`[mutation-proof] ${p}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
