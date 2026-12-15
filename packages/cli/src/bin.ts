#!/usr/bin/env node
/**
 * `faijs` 命令的入口（`bin` 指向本文件）。
 *
 * 只做一件事：把 `process.argv` 交给 {@link runFaijsCli}，用返回码退出。
 * 装配在 `index.ts`，这里不放任何业务逻辑。
 */

import { runFaijsCli } from './index.js'

runFaijsCli(process.argv).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`faijs: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  },
)