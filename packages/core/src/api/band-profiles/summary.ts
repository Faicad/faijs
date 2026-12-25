/**
 * band-profiles/summary — 供 AI 工具/CLI 使用的简洁文本与分页切片助手
 *
 * 输出可能很大（每 band 多个岛、每岛多孔、每环多段），工具层往往有字节上限：
 * - `formatBandProfilesSummary(set, opts?)` 输出固定格式的紧凑摘要文本；
 * - `sliceBandProfiles(set, opts?)` 按 band / island 分页切出同构子集（附 `page` 元信息），
 *   便于 AI 逐页读取并控制上下文占用。
 */

import { faijsError } from '../faijs-error'
import type { BandProfileIsland, BandProfileSet, BandSeg } from './types'

/** `formatBandProfilesSummary` 选项。 */
export interface BandProfilesSummaryOptions {
  /** 是否包含 `band_checks` 自检行；缺省 `true`。 */
  includeChecks?: boolean
  /** 每个 band 最多列出的岛数（0 表示不限）；缺省 `10`。 */
  maxIslandsPerBand?: number
  /** 每个环最多展开的段数（0 表示不展开）；缺省 `0`（只给段数）。 */
  maxSegments?: number
}

/** `sliceBandProfiles` 分页选项。 */
export interface BandProfilesSliceOptions {
  /** 只取该 band 下标（缺省：所有 band）。 */
  band?: number
  /** 只取该 band 内指定岛下标（配合 `band` 使用；优先于 offset/limit）。 */
  island?: number
  /** 扁平岛列表的分页起点（缺省 0）。 */
  offset?: number
  /** 扁平岛列表的分页大小（缺省 20）。 */
  limit?: number
}

/** `sliceBandProfiles` 返回的同构子集 + 分页信息。 */
export interface BandProfilesSlice extends BandProfileSet {
  /** 分页元信息。 */
  page: {
    band: number | null
    island: number | null
    offset: number
    limit: number
    total: number
    returned: number
    nextOffset: number | null
  }
}

function fail(msg: string): never {
  throw faijsError('E_BAND_PROFILES_BAD_INPUT', `bandProfiles slice: ${msg}`, { hint: 'bandProfiles 的 checkLevels 必须是 [0,1] 内的非空有限数字数组。' })
}

function segToText(seg: BandSeg): string {
  if (seg.kind === 'line') {
    return `line(${seg.x1.toFixed(4)},${seg.y1.toFixed(4)}->${seg.x2.toFixed(4)},${seg.y2.toFixed(4)})`
  }
  if (seg.kind === 'arc') {
    return `arc(c=${seg.cx.toFixed(4)},${seg.cy.toFixed(4)} r=${seg.r.toFixed(4)} a=${seg.a1.toFixed(4)}->${seg.a2.toFixed(4)} ${seg.ccw ? 'ccw' : 'cw'})`
  }
  return `other:${seg.curve}(${seg.x1.toFixed(4)},${seg.y1.toFixed(4)}->${seg.x2.toFixed(4)},${seg.y2.toFixed(4)})`
}

function fmtVec(v: readonly number[]): string {
  return `(${v.map((x) => String(Number(x.toPrecision(8)))).join(',')})`
}

/**
 * 把 `BandProfileSet` 渲染成简洁摘要文本（适合 AI 工具输出或终端查看）。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name formatBandProfilesSummary
 * @note 仅辅助展示，不改变任何几何数据；字段口径与 `cad.bandProfiles` 一致（角度为度）。
 * @returns 多行纯文本摘要。
 * @param set - `cad.bandProfiles` 的返回值。type:BandProfileSet required:true
 * @param opts - 摘要选项（maxIslandsPerBand 缺省 10、maxSegments 缺省 0 不展开）。type:BandProfilesSummaryOptions required:false
 */
export function formatBandProfilesSummary(set: BandProfileSet, opts: BandProfilesSummaryOptions = {}): string {
  const includeChecks = opts.includeChecks !== false
  const maxIslands = opts.maxIslandsPerBand === undefined ? 10 : opts.maxIslandsPerBand
  const maxSegs = opts.maxSegments === undefined ? 0 : opts.maxSegments
  const lines: string[] = []
  lines.push(`bandProfiles v${set.v} ${set.unit} angleUnit=${set.angleUnit} axis=${set.axis} origin=${fmtVec(set.origin)}`)
  lines.push(`plane: u=${fmtVec(set.plane.u)} v=${fmtVec(set.plane.v)}`)
  lines.push(`radii: ${set.radii.length === 0 ? '(none)' : set.radii.join(', ')}`)
  const checks = new Map(set.band_checks.map((c) => [c.band, c]))
  for (let bi = 0; bi < set.bands.length; bi++) {
    const [y0, y1] = set.bands[bi]!
    const isl = set.islands[String(bi)] ?? []
    const total = isl.reduce((s, i) => s + i.area, 0)
    const ck = checks.get(bi)
    const checkTxt = includeChecks && ck ? ` check=${String(ck.constantCrossSection)} maxRel=${Number(ck.maxRel.toPrecision(4))}` : ''
    lines.push(`band ${bi} [${y0}, ${y1}]: islands=${isl.length} area=${total.toFixed(6)}${checkTxt}`)
    const shown = maxIslands > 0 ? isl.slice(0, maxIslands) : isl
    for (let ii = 0; ii < shown.length; ii++) {
      const island = shown[ii]!
      const holeDetail = island.holes.length > 0
        ? ` holes=${island.holes.length}(${island.holes.map((h) => `${h.length}seg`).join(',')})`
        : ' holes=0'
      lines.push(`  island ${ii}: area=${island.area.toFixed(6)} outer=${island.outer.length}seg${holeDetail}`)
      if (maxSegs > 0) {
        const rings: Array<[string, BandSeg[]]> = [['outer', island.outer], ...island.holes.map((h, hi): [string, BandSeg[]] => [`hole ${hi}`, h])]
        for (const [label, segs] of rings) {
          const part = segs.slice(0, maxSegs).map(segToText).join('; ')
          lines.push(`    ${label}: ${part}${segs.length > maxSegs ? `; ... (+${segs.length - maxSegs})` : ''}`)
        }
      }
    }
    if (maxIslands > 0 && isl.length > maxIslands) {
      lines.push(`  ... (+${isl.length - maxIslands} islands)`)
    }
  }
  if (set.warnings.length > 0) {
    lines.push(`warnings (${set.warnings.length}):`)
    for (const w of set.warnings) lines.push(`  - ${w}`)
  }
  return lines.join('\n')
}

function checkIndex(name: string, raw: number | undefined, size: number): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw >= size) {
    fail(`${name} out of range (got ${JSON.stringify(raw)}, size ${size})`)
  }
  return raw
}

/**
 * 按 band / island 对 `BandProfileSet` 分页切片（输出与 `BandProfileSet` 同构，附 `page` 元信息）。
 *
 * 缺省对"所选 band 的全部岛按 (band, island 下标) 扁平展开"做 offset/limit 分页；
 * 给 `band` 时只保留该 band 的区间/岛/自检记录；再给 `island` 时只保留该岛。
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name sliceBandProfiles
 * @note 仅裁剪输出，不重新计算；`page.nextOffset === null` 表示已到末尾。
 * @returns 同构子集与分页信息。
 * @param set - 原始 `cad.bandProfiles` 返回。type:BandProfileSet required:true
 * @param opts - 分页/筛选选项（offset 缺省 0，limit 缺省 20）。type:BandProfilesSliceOptions required:false
 */
export function sliceBandProfiles(set: BandProfileSet, opts: BandProfilesSliceOptions = {}): BandProfilesSlice {
  const offsetRaw = opts.offset === undefined ? 0 : opts.offset
  const limitRaw = opts.limit === undefined ? 20 : opts.limit
  if (typeof offsetRaw !== 'number' || !Number.isInteger(offsetRaw) || offsetRaw < 0) fail('offset must be a non-negative integer')
  if (typeof limitRaw !== 'number' || !Number.isInteger(limitRaw) || limitRaw <= 0) fail('limit must be a positive integer')
  const bandIdx = checkIndex('band', opts.band, set.bands.length)
  const selectedBands = bandIdx === undefined ? set.bands.map((_, i) => i) : [bandIdx]

  if (opts.island !== undefined && bandIdx === undefined) fail('island requires band')

  type Entry = { bi: number; ii: number; isl: BandProfileIsland }
  let entries: Entry[]
  if (bandIdx !== undefined && opts.island !== undefined) {
    const islArr = set.islands[String(bandIdx)] ?? []
    const ii = checkIndex('island', opts.island, islArr.length)!
    entries = [{ bi: bandIdx, ii, isl: islArr[ii]! }]
  } else {
    entries = selectedBands.flatMap((bi) =>
      (set.islands[String(bi)] ?? []).map((isl, ii) => ({ bi, ii, isl })),
    )
  }
  const total = entries.length
  const effectiveOffset = bandIdx !== undefined && opts.island !== undefined ? 0 : offsetRaw
  const effectiveLimit = bandIdx !== undefined && opts.island !== undefined ? 1 : limitRaw
  const sliced = entries.slice(effectiveOffset, effectiveOffset + effectiveLimit)
  const islands: Record<string, BandProfileIsland[]> = {}
  for (const bi of selectedBands) {
    const key = String(bi)
    const part = sliced.filter((e) => e.bi === bi).map((e) => e.isl)
    if (part.length > 0 || (set.islands[key]?.length ?? 0) === 0) islands[key] = part
  }
  const bands = selectedBands.map((bi) => set.bands[bi]!)
  const band_checks = set.band_checks.filter((c) => selectedBands.includes(c.band))
  const next = effectiveOffset + sliced.length
  return {
    v: set.v,
    unit: set.unit,
    angleUnit: set.angleUnit,
    plane: { u: [set.plane.u[0], set.plane.u[1], set.plane.u[2]], v: [set.plane.v[0], set.plane.v[1], set.plane.v[2]] },
    axis: set.axis,
    origin: [set.origin[0], set.origin[1], set.origin[2]],
    radii: [...set.radii],
    bands,
    islands,
    band_checks,
    warnings: [...set.warnings],
    page: {
      band: bandIdx ?? null,
      island: opts.island ?? null,
      offset: effectiveOffset,
      limit: effectiveLimit,
      total,
      returned: sliced.length,
      nextOffset: next < total ? next : null,
    },
  }
}