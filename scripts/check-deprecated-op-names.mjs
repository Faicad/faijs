#!/usr/bin/env node
/**
 * Guard: the generated API reference must not teach the deprecated op name.
 *
 * 对象是 **`--emit` 的 stdout**，不是仓库里的文件：`gen-skill-docs.ts` 不落盘，
 * 它把 API 参考写到 stdout，由 ai-gateway 的 `sync:faijs` 落成
 * `prompts/partials/all_<kernel>_<version>.md`。所以这里直接跑 CLI、读子进程 stdout
 * ——扫仓库文件是空跑（faijs 里没有那个产物）。
 *
 * 判据（两项，缺一不可）：
 * 1. 不得出现旧名标题行/正文引用：`^### \`sketch\(` 与 `cad\.sketch\b`；
 * 2. **必须**出现新名：`^### \`createSketch\(`，否则「改名把 op 从参考里弄丢了」
 *    会被 1 当成通过（漏报比误报更贵）。
 *
 * 不扫 `docs/**`：`docs/sketch-contract.*` 是这条 op 的契约文档，必须能写 op 名，
 * 且裸 token `sketch` 是 `sketchOnPlane` / `beginSketch` / `sketchFaces` / `E_SKETCH_*`
 * 的子串，子串门禁必然误报。
 *
 * 用法：node scripts/check-deprecated-op-names.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tsxCli = resolve(root, 'node_modules/tsx/dist/cli.mjs')
const generator = resolve(root, 'scripts/gen-skill-docs.ts')

if (!existsSync(tsxCli)) {
  console.error('check-deprecated-op-names: tsx not found — run `npm install` first')
  process.exit(1)
}

const HEADING_OLD = /^### `sketch\(/m
const HEADING_NEW = /^### `createSketch\(/m
const CALL_OLD = /cad\.sketch\b/

let failed = false

for (const kernel of ['occt', 'brepkit']) {
  const run = spawnSync(process.execPath, [tsxCli, generator, '--emit', kernel], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (run.status !== 0) {
    console.error(`check-deprecated-op-names: --emit ${kernel} failed (exit ${run.status})`)
    console.error((run.stderr || '').trim().split('\n').slice(-5).join('\n'))
    failed = true
    continue
  }
  const out = run.stdout ?? ''
  const problems = []
  if (HEADING_OLD.test(out)) problems.push('old heading `### `sketch(...)``')
  if (CALL_OLD.test(out)) problems.push('old call form `cad.sketch`')
  if (!HEADING_NEW.test(out)) problems.push('new heading `### `createSketch(...)`` is missing')
  if (problems.length) {
    console.error(`check-deprecated-op-names: --emit ${kernel} → ${problems.join('; ')}`)
    failed = true
  }
}

if (failed) {
  console.error(
    '\nThe generated API reference is the new-user surface. Keep the old name out of it:\n' +
      '  - the op must be documented under `createSketch` (SKETCH_OP_NAME in sketch/op.ts);\n' +
      '  - legacy aliases must stay in SKETCH_OP_ALIASES so gen-skill-docs skips them.',
  )
  process.exit(1)
}

console.log('check-deprecated-op-names: ok (createSketch present, legacy `sketch` absent, occt + brepkit)')
