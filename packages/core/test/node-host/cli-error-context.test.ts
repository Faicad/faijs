/**
 * cli-error-context — 执行失败时的源码上下文块（三行、出错行居中、带行号）。
 *
 * 需求的原始表述：「出错信息里，源代码打印三行，出错的那行居中，且前面带行号」。
 *
 * 这里走 `cliRun`（而不是直接调私有函数）钉真实输出：作者看到的就是这份文本。
 * 断言的是**结构**（三行、行号顺序、居中标记落在哪一行），不比对整段字面量——
 * 错误文案还会继续演进，但块形状不能变。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliRun } from '../../src/node-host/cli'

let workDir: string

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'faijs-cli-ctx-'))
})

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

/** 写出脚本并跑失败路径，返回 CLI 的错误文案。 */
async function failureText(lines: string[]): Promise<string> {
  const file = join(workDir, `case-${Math.random().toString(36).slice(2)}.fai.js`)
  writeFileSync(file, lines.join('\n'), 'utf-8')
  const result = await cliRun(file, join(workDir, 'out.step'))
  expect(result.ok, `script should fail: ${lines.join(' | ')}`).toBe(false)
  return result.error ?? ''
}

/** 从错误文案里取出 `  > 12 | code` 形态的源码块行。 */
function contextLines(text: string): string[] {
  return text.split('\n').filter((l) => /^ {2}[> ]\s*\d+ \| /.test(l))
}

describe('failure output prints a three-line source context', () => {
  it('prints the line before, the failing line (centred + marked) and the line after', async () => {
    const text = await failureText([
      'let b = cad.box(20, 20, 5, { align: "min" })',
      'let g = cad.boxx(1, 1, 1)',
      'let m = cad.union(b, g)',
    ])
    const ctx = contextLines(text)
    expect(ctx).toHaveLength(3)
    // 行号 1，2，3；出错行居中被 `>` 标记
    expect(ctx[0]).toMatch(/^ {2}[ >] \d+ \| let b = cad\.box\(/)
    expect(ctx[1]).toMatch(/^ {2}> \d+ \| let g = cad\.boxx\(/)
    expect(ctx[2]).toMatch(/^ {2}[ >] \d+ \| let m = cad\.union\(/)
    // 三行带真实行号
    expect(ctx.map((l) => Number(/\d+/.exec(l)![0]))).toEqual([1, 2, 3])
  })

  it('keeps three lines when the failure is on the first line (cannot centre)', async () => {
    const text = await failureText([
      'let g = cad.boxx(1, 1, 1)',
      'let h = cad.box(1, 1, 1, { align: "min" })',
      'let m = cad.union(g, h)',
    ])
    const ctx = contextLines(text)
    expect(ctx).toHaveLength(3)
    expect(ctx[0]).toMatch(/^ {2}> \d+ \| let g = cad\.boxx\(/)
  })

  it('keeps the failing line in the block at the end of the file', async () => {
    const text = await failureText([
      'let b = cad.box(20, 20, 5, { align: "min" })',
      'let c = b',
      'let g = cad.boxx(1, 1, 1)',
    ])
    const ctx = contextLines(text)
    expect(ctx).toHaveLength(3)
    // 末行无法居中：出错行落在第三行，前两行是它的邻行
    expect(ctx[2]).toMatch(/^ {2}> \d+ \| let g = cad\.boxx\(/)
  })

  it('reports a namespace member typo with the member list right above the context block', async () => {
    const text = await failureText(['let g = cad.boxx(1, 1, 1)'])
    expect(text).toContain('E_UNKNOWN_MEMBER: cad has no "boxx"')
    expect(text).toContain('did you mean "box"')
    expect(contextLines(text).length).toBe(1) // 单行文件：只给实际存在的行
  })
})