/**
 * faijs ESLint plugin — project-specific quality rules.
 *
 * `no-bare-error-in-public-op`: rejects bare `throw new Error(...)` in
 * `packages/core/src/api/**` and `packages/core/src/brep/**` beyond the
 * per-file allowance in `./scripts/no-bare-error-allowlist.json`.
 *
 * The allowance is monotonically decreasing: each converted call site removes
 * one entry from the allowlist, so a regression cannot hide in an existing file.
 * Structured alternatives: `faijsError(...)` / `new FaijsError(...)` in `api/`,
 * `OpError(...)` in statement boundaries, or `BrepError` constructors in `brep/`.
 *
 * @module
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ALLOWLIST_FILE = path.join(ROOT, 'scripts', 'no-bare-error-allowlist.json')

let cachedAllowlist = null
export function loadBareErrorAllowlist() {
  if (cachedAllowlist === null) {
    cachedAllowlist = JSON.parse(fs.readFileSync(ALLOWLIST_FILE, 'utf8'))
  }
  return cachedAllowlist
}

/** True when an ESTree node is a bare `new Error(...)` expression. */
export function isBareNewError(node) {
  return (
    node?.type === 'NewExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'Error'
  )
}

/** POSIX relative path from repo root, used as the allowlist key. */
export function relPosix(filename) {
  return path.relative(ROOT, filename).split(path.sep).join('/')
}

export const noBareErrorInPublicOp = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow bare `throw new Error` in public op implementations (use faijsError/OpError)',
    },
    schema: [],
    messages: {
      bareError:
        'Bare `throw new Error` in public op (allowance exhausted for this file). ' +
        'Use faijsError(code, detail, { op, hint }) or OpError(op, code, message, { hint }).',
    },
  },
  create(context) {
    const allowed = loadBareErrorAllowlist()[relPosix(context.filename)] ?? 0
    let seen = 0
    return {
      ThrowStatement(node) {
        if (!isBareNewError(node.argument)) return
        seen++
        if (seen > allowed) {
          context.report({ node, messageId: 'bareError' })
        }
      },
    }
  },
}

export default {
  rules: {
    'no-bare-error-in-public-op': noBareErrorInPublicOp,
  },
}
