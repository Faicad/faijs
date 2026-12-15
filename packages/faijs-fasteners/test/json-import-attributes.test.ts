/**
 * json-import-attributes — 防回归：`.json` 导入必须带 `with { type: 'json' }`。
 *
 * 事故（2026-12-15）：本包 dist 里 35 处 `import … from './data/*.json'` 没有 import
 * attribute，Node 24 在**模块链接期**就抛 `ERR_IMPORT_ATTRIBUTE_MISSING` —— 也就是
 * 「从 npm 装下来 `import '@faicad/faijs-fasteners'` 直接崩」。仓库内的测试全走
 * vitest（esbuild 打包解析，对缺属性宽容），所以一直没暴露；它是被装配型 CLI
 * 在真实 Node 里 import 时炸出来的。
 *
 * 这条测试盯两层：
 * 1. `src/**` 的源码（不依赖 build，永远能跑）；
 * 2. `dist/**` 的产物（存在时才查：CI 是 build 之后才跑测试，能覆盖「编译把属性
 *    丢掉」这种退化；单独跑本包测试而没 build 时跳过，不算假绿——源码层仍然查过）。
 *
 * 同时断言扫描**真的找到了**导入，避免正则失效导致「零命中=零违规」的假通过。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')

/** 递归收集指定后缀的文件（跳过 node_modules）。 */
function collect(dir: string, exts: string[], out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      collect(full, exts, out)
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(full)
    }
  }
  return out
}

/** 从某处 `from '<rel>.json'` 里取出所有缺 attribute 的违规行。 */
function findBareJsonImports(files: string[]): { hits: number; bad: string[] } {
  let hits = 0
  const bad: string[] = []
  for (const file of files) {
    const lines = readFileSync(file, 'utf-8').split(/\r?\n/)
    lines.forEach((line, i) => {
      const m = /from\s+'(\.{1,2}\/[^']+\.json)'/.exec(line)
      if (!m) return
      hits++
      if (!/with\s*\{\s*type:\s*'json'\s*\}/.test(line)) {
        bad.push(`${relative(pkgRoot, file)}:${i + 1}: ${line.trim()}`)
      }
    })
  }
  return { hits, bad }
}

describe('JSON imports carry the import attribute', () => {
  it('every `./data/*.json` import in src is `with { type: "json" }`', () => {
    const { hits, bad } = findBareJsonImports(collect(join(pkgRoot, 'src'), ['.ts']))
    // 溯源守卫：本包确实有 30+ 处 JSON 导入；命中数塌了说明正则失效，不是「没问题」。
    expect(hits).toBeGreaterThanOrEqual(30)
    expect(bad, `bare .json imports (Node would throw ERR_IMPORT_ATTRIBUTE_MISSING):\n  ${bad.join('\n  ')}`).toEqual([])
  })

  it('the built dist keeps the attribute (skipped when dist is absent)', () => {
    const dist = join(pkgRoot, 'dist')
    if (!existsSync(dist)) return
    const { hits, bad } = findBareJsonImports(collect(dist, ['.js']))
    expect(hits).toBeGreaterThan(0)
    expect(bad, `bare .json imports in dist:\n  ${bad.join('\n  ')}`).toEqual([])
  })
})