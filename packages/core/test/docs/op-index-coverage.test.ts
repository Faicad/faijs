/**
 * op 意图索引的覆盖率守卫（方案 2026-12-14 F8，§3.8）。
 *
 * `docs/op-index.zh.md` 存在的理由：`ops-api-inventory.zh.md` 是 190 KB 单文件、按 op
 * 名排序，适合查、不适合找。本轮我就是因为没有「我要做什么 → 用哪个 op」这个入口，
 * 把已经存在的 `sectionByPlane` 又造了一遍（写了两版切片脚本）。
 *
 * 索引本身也有静默风险：**写了一个不存在的 op**，读者照着抄 → 运行时报「函数不存在」，
 * 而文档测试不会红。所以这里解析索引里每个 `op` 列条目，断言都在符号表里。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import symbolTable from '../../src/lang/symbol-table.generated'

const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs')

/** 索引正文里每个 `我要做…` 表格行的第二列 = op 单元格。 */
function opCells(markdown: string): string[] {
  const cells: string[] = []
  let inIntentTable = false
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('|')) {
      const cols = line.split('|').slice(1, -1).map((c) => c.trim())
      if (cols[0] === '我要做…') {
        inIntentTable = true
        continue
      }
      if (!inIntentTable) continue
      // 分隔行 |:--|:--|
      if (/^:?-{2,}/.test(cols[0] ?? '')) continue
      cells.push(cols[1] ?? '')
      continue
    }
    inIntentTable = false
  }
  return cells
}

describe('docs/op-index.zh.md：意图索引里的 op 必须真实存在', () => {
  const markdown = readFileSync(path.join(docsDir, 'op-index.zh.md'), 'utf8')
  const known = new Set(Object.keys(symbolTable))

  it('索引本身有内容（防文件被清空/section 被改名）', () => {
    expect(opCells(markdown).length).toBeGreaterThan(20)
  })

  it('每个引用的 op 都在 symbol-table 里', () => {
    const referenced = new Set<string>()
    for (const cell of opCells(markdown)) {
      // 只认「反引号紧跟 op 名 + 左括号」的调用形态，两种写法都算：
      //   `` `sectionByPlane(...)` ``（裸名）与 `` `cad.sectionByPlane(...)` ``（带命名空间）。
      // 这样既不会把 `` `a.join(b)` `` 里的 receiver 变量 `a` 当 op（`a` 后面是 `.`），
      // 也不会把 `` `center` `` / `` `at` `` 这类选项键当 op（后面没有 `(`）。
      for (const m of cell.matchAll(/`(?:cad\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
        referenced.add(m[1]!)
      }
    }
    const missing = [...referenced].filter((name) => !known.has(name)).sort()
    expect(missing).toEqual([])
  })

  it('索引覆盖了本轮踩过坑的三处能力（切片 / 布尔 / 阵列）', () => {
    for (const op of ['sectionByPlane', 'splitByPlane', 'boolean', 'circularPattern']) {
      // 索引里的写法可以是 `op(...)` 或 `cad.op(...)`，只要求这个能力被提到。
      expect(markdown).toContain(op)
      expect(known.has(op)).toBe(true)
    }
  })
})
