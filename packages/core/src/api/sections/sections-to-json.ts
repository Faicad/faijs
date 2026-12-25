/**
 * api sections-to-json — `cad.sectionsToJson`：`SectionSet` → 可落盘字符串
 *
 * ## 为什么是 op 而不是让宿主自动 stringify
 *
 * "导多少"是**决策**，不是机械动作：`areas` 档只出面积表（几十 KB，AI 一眼看 A(z)
 * 趋势），`rings` 档带完整点列（数百 KB，用于建模输入/几何复核）。让宿主猜等于把
 * 决策推给一个看不见的地方。
 *
 * ## 为什么不需要新的文件 IO 通道
 *
 * 导出家族（`exportStl` / `exportStep` / `export3mf`）的既定形态是"op 返回字节或文本、
 * 宿主落盘"，`executeScript` 的 `activeValues` 已转发非几何值，所以：
 *
 * ```
 * const json = cad.sectionsToJson(sec, { fields: 'areas' })
 * // node fai_run.mjs scan.faijs --save json=out/sections.json
 * ```
 *
 * 宿主、CLI、`executeScript` 零改动。也**不受** `scriptExportPolicy: 'noop'` 门禁约束：
 * 那个门禁管"产文件、读载荷"，本 op 只做字符串化，不碰文件系统，纯渲染宿主照常工作。
 *
 * ## 为什么不做回读（`sectionsFromJson`）
 *
 * 下一轮脚本要同一批层，重跑 `sections` 即可（O(n) 纯算术，远低于 100 MB STL 的加载
 * 成本）。开第二个数据入口会立刻产生"哪个是权威"的问题——一个事实一个家。
 */

import type { LevelsSpec, SectionLevel, SectionSet } from './contract'
import { expandLevels } from './contract'
import { quantize } from './plane-geometry'
import { faijsError } from '../faijs-error'

/** 导出档位：只出面积表 / 出完整环 / 只出精确段 / 环与段全出。 */
export type SectionsJsonFields = 'areas' | 'rings' | 'segments' | 'all'

/** `cad.sectionsToJson` 参数。 */
export interface SectionsToJsonOptions {
  /** 档位；缺省 `'all'`（环的 `pts` 与精确 `segments` 全带）。 */
  fields?: SectionsJsonFields
  /** 只导部分层（与 `sections` 的 `levels` 同写法）。 */
  levels?: LevelsSpec
  /** 再量化一次 `pts` / `centroid` 的小数位（缺省沿用 `set` 里的值）。 */
  digits?: number
  /** 缩进输出（缺省单行，体积最小）。 */
  pretty?: boolean
}

/**
 * 把 `SectionSet` 序列化成 JSON 字符串。
 *
 * @param set - `cad.sections` / `cad_mesh.sections` 的产物。
 * @param opts - 档位、层子集、再量化位数、缩进。
 * @returns JSON 字符串（宿主的 `--save 名字=路径` 可直接落盘）。
 * @group 查询
 * @inputs 0
 * @async false
 * @qual ok
 * @name sectionsToJson
 * @note 这是 `SectionSet` 的**唯一导出通道**：产物是字符串，宿主的运行器直接落盘
 *       （如 faijs-step 的 `fai_run.mjs scan.faijs --save json=out/sections.json`；本仓
 *       `faijs` CLI 没有 `--save`），不需要新增文件 IO op，也不受
 *       `scriptExportPolicy: 'noop'` 门禁。`fields: 'areas'` 只出 A(z) 表（几十 KB），
 *       要拿去和 Python 的测量结果比对就用这档；`fields: 'segments'` 只出每环精确段
 *       （line/arc/other，不带 `pts`，弧角为度）；`fields: 'all'` 两者都带。环没有精确段时
 *       不输出 `segments` 字段。
 * @example
 * const areas = cad.sectionsToJson(sec, { fields: 'areas' })
 * const full = cad.sectionsToJson(sec)
 */
export function sectionsToJson(set: SectionSet, opts?: SectionsToJsonOptions): string {
  if (!set || typeof set !== 'object' || !Array.isArray(set.levels) || !set.plane) {
    throw faijsError('E_SECTIONS_BAD_INPUT', 'cad.sectionsToJson expects a SectionSet', { hint: 'sections 系列函数要求传入 cad.sections(...) 返回的 SectionSet；不要传裸数组或其它对象。' })
  }
  const options = opts ?? {}
  const fields: SectionsJsonFields = options.fields ?? 'all'
  if (fields !== 'areas' && fields !== 'rings' && fields !== 'segments' && fields !== 'all') {
    throw faijsError(
      'E_SECTIONS_BAD_INPUT',
      `sectionsToJson: fields must be 'areas' | 'rings' | 'segments' | 'all', got ${JSON.stringify(fields)}`,
      { hint: "fields:'areas' 只出 A(z) 表（几十 KB）；'rings' 出点列；'segments' 出精确段；缺省 'all' 全带。" },
    )
  }
  const want = options.levels === undefined ? undefined : expandLevels(options.levels)
  const digits = typeof options.digits === 'number' ? options.digits : undefined

  const levels = set.levels
    .filter((l) => want === undefined || want.some((at) => Math.abs(at - l.at) <= 1e-9))
    .map((l) => projectLevel(l, fields, digits))

  const payload = {
    v: set.v,
    unit: set.unit,
    ...(set.sourceUnit ? { sourceUnit: set.sourceUnit } : {}),
    fields,
    plane: set.plane,
    tol: set.tol,
    levels,
  }
  return options.pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload)
}

function projectLevel(
  level: SectionLevel,
  mode: 'areas' | 'rings' | 'segments' | 'all',
  digits?: number,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    at: level.at,
    area: level.area,
    areaExact: level.areaExact ?? true,
    ringCount: level.ringCount,
  }
  if (level.status !== undefined) base.status = level.status
  if (level.sampledOffset !== undefined) base.sampledOffset = level.sampledOffset
  if (level.diagnostics !== undefined) base.diagnostics = level.diagnostics
  if (level.notes && level.notes.length > 0) base.notes = level.notes
  if (mode === 'areas') return base
  const wantPts = mode === 'rings' || mode === 'all'
  const wantSegments = mode === 'segments' || mode === 'all'
  base.rings = level.rings.map((r) => {
    const out: Record<string, unknown> = {}
    if (wantPts) {
      out.pts = digits === undefined ? r.pts : r.pts.map((p) => [quantize(p[0], digits), quantize(p[1], digits)])
    }
    out.isHole = r.isHole
    out.parent = r.parent
    out.area = r.area
    out.centroid = digits === undefined ? r.centroid : [quantize(r.centroid[0], digits), quantize(r.centroid[1], digits)]
    if (wantSegments && r.segments !== undefined && r.segments.length > 0) out.segments = r.segments
    return out
  })
  return base
}