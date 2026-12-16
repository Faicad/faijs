/**
 * @vitest-environment node
 *
 * 2.5 — 诊断分组与聚合格式化：300 条同码 warning 默认折叠为一条摘要 + 最多 3 条示例，
 * --verbose 输出完整条目；info（如 I_CONSUMED_AFTER_MEASURE）默认不出现在普通输出。
 */
import { describe, expect, it } from 'vitest'
import { formatDiagnosticEntries } from '../../src/node-host/diagnostics-format'
import type { RuntimeNoticeEntry } from '../../src/runtime-state'

function bareEntries(count: number): RuntimeNoticeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    code: 'E_DIM_BARE_NUMBER',
    severity: 'warn' as const,
    lineNo: 10 + (i % 5),
    message:
      `[parser] line ${10 + (i % 5)}: bare number without a unit is read in mm ` +
      `(length slot); write the unit explicitly (e.g. \`20 * MM\`, \`45 * DEGREE\`): "${-3.4 - i * 0.1}"`,
  }))
}

function infoEntries(count: number): RuntimeNoticeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    code: 'I_CONSUMED_AFTER_MEASURE',
    severity: 'info' as const,
    lineNo: 80 + i,
    op: 'union',
    message: `variable "v${i}" was measured before being consumed by "union" at line ${80 + i}`,
  }))
}

describe('formatDiagnosticEntries', () => {
  it('300 条同码 warning 默认只输出一条聚合摘要条目 + 3 条示例', () => {
    const entries = bareEntries(300)
    const r = formatDiagnosticEntries(entries)
    expect(r.counts.warnings).toBe(300)
    expect(r.counts.byCode.E_DIM_BARE_NUMBER).toBe(300)
    const codeLines = r.lines.filter((l) => l.includes('E_DIM_BARE_NUMBER'))
    expect(codeLines).toHaveLength(1)
    expect(codeLines[0]).toContain('E_DIM_BARE_NUMBER ×300')
    expect(codeLines[0]).toContain('slots length×300')
    expect(codeLines[0]!.split(' | ')).toHaveLength(3)
  })

  it('相同 (code, message, lineNo) 去重计数，但总数保留 300', () => {
    const one = bareEntries(1)[0]!
    const r = formatDiagnosticEntries(Array.from({ length: 300 }, () => one))
    const line = r.lines.find((l) => l.includes('E_DIM_BARE_NUMBER'))!
    expect(line).toContain('E_DIM_BARE_NUMBER ×300')
    expect(line).toContain('unique 1')
    expect(line.split(' | ')).toHaveLength(1)
  })

  it('verbose 输出完整 300 条 warning 明细', () => {
    const entries = bareEntries(300)
    const r = formatDiagnosticEntries(entries, { verbose: true })
    const detailLines = r.lines.filter((l) => l.trimStart().startsWith('E_DIM_BARE_NUMBER L'))
    expect(detailLines).toHaveLength(300)
    expect(r.lines.some((l) => l.includes('"-3.4"'))).toBe(true)
  })

  it('info 默认折叠且不出现 I_CONSUMED_AFTER_MEASURE；verbose 才列出', () => {
    const entries = [...bareEntries(2), ...infoEntries(3)]
    const normal = formatDiagnosticEntries(entries)
    expect(normal.counts.info).toBe(3)
    expect(normal.lines.join('\n')).not.toContain('I_CONSUMED_AFTER_MEASURE')
    expect(normal.lines.join('\n')).toContain('info: 3 internal notice(s) collapsed')
    const verbose = formatDiagnosticEntries(entries, { verbose: true })
    expect(verbose.lines.join('\n')).toContain('I_CONSUMED_AFTER_MEASURE')
    expect(verbose.lines.filter((l) => l.includes('I_CONSUMED_AFTER_MEASURE'))).toHaveLength(3)
  })

  it('无诊断输出 diagnostics: none', () => {
    const r = formatDiagnosticEntries([])
    expect(r.lines).toEqual(['diagnostics: none'])
    expect(r.counts.total).toBe(0)
  })
})