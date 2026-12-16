/**
 * 诊断分组与聚合格式化（2026-12-16 STEP 逆向改善计划 2.5）。
 *
 * 输入是 `executeScript` 的 `diagnosticEntries` 原始数组；本模块只影响展示，不改写
 * 判定语义、退出码或原始条目。默认按 code 聚合，同码只输出一条摘要 + 最多前 3 条
 * 不同示例；`verbose: true` 时按原始顺序输出完整明细。`info` 默认折叠。
 */

import type { RuntimeNoticeEntry } from '../runtime-state'

/** 诊断格式化选项。 */
export interface DiagnosticFormatOptions {
  /** true 时展开全部原始条目；默认按 code 聚合且折叠 info。 */
  verbose?: boolean
  /** 每个 code 默认最多展示的不同示例数（缺省 3）。 */
  maxExamples?: number
  /** 隐藏展示的 warning code 列表；'all' 隐藏全部 warning 组。不影响原始条目/JSON。 */
  quietWarnings?: string[]
}

/** 诊断格式化结果（摘要行 + 计数）。 */
export interface FormattedDiagnostics {
  /** 可直接逐行打印的文本。 */
  lines: string[]
  /** 总条数与按严重度分组的条数。 */
  counts: {
    total: number
    errors: number
    warnings: number
    info: number
    byCode: Record<string, number>
  }
}

/** 把一条诊断归入 error / warning / info 三组。 */
function groupOf(entry: RuntimeNoticeEntry): 'errors' | 'warnings' | 'info' {
  const severity = (entry as { severity?: string }).severity
  if (severity === 'error') return 'errors'
  if (severity === 'info' || entry.code.startsWith('I_')) return 'info'
  return 'warnings'
}

/** 紧凑单行文本：去掉换行与多余空白。 */
function oneLine(message: string): string {
  return message.replace(/\s+/g, ' ').trim()
}

/** 从 E_DIM_BARE_NUMBER 文案里抽取槽位名（如 `length slot` → `length`）。 */
function bareNumberSlot(message: string): string | undefined {
  const m = /\(([a-z][a-z0-9_]*)\s+slot\)/i.exec(message)
  return m?.[1]
}

/** 汇总某一 code 的槽位分布（仅裸数字这类批量槽位警告有值）。 */
function slotSummary(entries: readonly RuntimeNoticeEntry[]): string | undefined {
  const bySlot = new Map<string, number>()
  for (const e of entries) {
    const slot = e.code === 'E_DIM_BARE_NUMBER' ? bareNumberSlot(e.message) : undefined
    if (!slot) continue
    const key = e.op ? `${e.op}/${slot}` : slot
    bySlot.set(key, (bySlot.get(key) ?? 0) + 1)
  }
  if (bySlot.size === 0) return undefined
  return [...bySlot.entries()].map(([slot, n]) => `${slot}×${n}`).join(', ')
}

/**
 * 将诊断条目格式化为按 error / warning / info 分组的可读文本。
 *
 * @param entries - `diagnosticEntries` 原始条目（不会修改）。
 * @param options - 是否 verbose 及示例上限。
 * @returns 可逐行打印的 `lines` 与计数摘要。
 */
export function formatDiagnosticEntries(
  entries: readonly RuntimeNoticeEntry[],
  options?: DiagnosticFormatOptions,
): FormattedDiagnostics {
  const verbose = options?.verbose === true
  const maxExamples = Math.max(1, options?.maxExamples ?? 3)
  const counts = {
    total: entries.length,
    errors: 0,
    warnings: 0,
    info: 0,
    byCode: {} as Record<string, number>,
  }
  const groups: Record<'errors' | 'warnings' | 'info', RuntimeNoticeEntry[]> = {
    errors: [],
    warnings: [],
    info: [],
  }
  for (const e of entries) {
    const g = groupOf(e)
    groups[g].push(e)
    counts[g] += 1
    counts.byCode[e.code] = (counts.byCode[e.code] ?? 0) + 1
  }
  const lines: string[] = []
  if (entries.length === 0) {
    lines.push('diagnostics: none')
    return { lines, counts }
  }
  lines.push(
    `diagnostics: ${counts.total} notice(s) (errors=${counts.errors} warnings=${counts.warnings} info=${counts.info})`,
  )

  const formatGroup = (
    label: 'errors' | 'warnings',
    list: RuntimeNoticeEntry[],
  ): void => {
    if (list.length === 0) {
      lines.push(`${label}: none`)
      return
    }
    lines.push(`${label}: ${list.length}`)
    const byCode = new Map<string, RuntimeNoticeEntry[]>()
    for (const e of list) {
      const bucket = byCode.get(e.code)
      if (bucket) bucket.push(e)
      else byCode.set(e.code, [e])
    }
    for (const [code, codeEntries] of byCode) {
      if (verbose) {
        lines.push(`  ${code} ×${codeEntries.length}`)
        for (const e of codeEntries) {
          const lineNo = e.lineNo !== undefined ? `L${e.lineNo} ` : ''
          const op = e.op ? `[${e.op}] ` : ''
          lines.push(`    ${e.code} ${lineNo}${op}${oneLine(e.message)}`)
        }
        continue
      }
      // 同码聚合：完全相同的 (code, message, lineNo) 去重计数，但总数保留原始条数。
      const unique = new Map<string, RuntimeNoticeEntry>()
      for (const e of codeEntries) {
        const key = `${e.message}\u0000${e.lineNo ?? ''}`
        if (!unique.has(key)) unique.set(key, e)
      }
      const firstLine = codeEntries
        .map((e) => e.lineNo)
        .filter((n): n is number => typeof n === 'number')
        .sort((a, b) => a - b)[0]
      const slotPart = slotSummary(codeEntries)
      const uniquePart = unique.size < codeEntries.length ? `; unique ${unique.size}` : ''
      const slotPartText = slotPart ? `; slots ${slotPart}` : ''
      const firstPart = firstLine !== undefined ? `; first L${firstLine}` : ''
      const examples = [...unique.values()].slice(0, maxExamples).map((e) => {
        const lineNo = e.lineNo !== undefined ? `L${e.lineNo} ` : ''
        return `${lineNo}${oneLine(e.message)}`
      })
      const examplePart = examples.length > 0 ? `: e.g. ${examples.join(' | ')}` : ''
      lines.push(
        `  ${code} ×${codeEntries.length}${uniquePart}${slotPartText}${firstPart}${examplePart}`,
      )
    }
  }

  formatGroup('errors', groups.errors)
  const quiet = options?.quietWarnings
  const visibleWarnings = !quiet || quiet.length === 0
    ? groups.warnings
    : groups.warnings.filter((e) => !(quiet.includes('all') || quiet.includes(e.code)))
  formatGroup('warnings', visibleWarnings)

  if (groups.info.length === 0) {
    lines.push('info: none')
  } else if (verbose) {
    lines.push(`info: ${groups.info.length}`)
    for (const e of groups.info) {
      const lineNo = e.lineNo !== undefined ? `L${e.lineNo} ` : ''
      const op = e.op ? `[${e.op}] ` : ''
      lines.push(`  ${e.code} ${lineNo}${op}${oneLine(e.message)}`)
    }
  } else {
    // 默认折叠内部 info，且不打印其 code（避免 I_CONSUMED_AFTER_MEASURE 噪音）。
    lines.push(
      `info: ${groups.info.length} internal notice(s) collapsed (use --verbose to list)`,
    )
  }
  return { lines, counts }
}