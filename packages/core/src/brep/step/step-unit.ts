/**
 * brep/step/step-unit — 从 STEP 文本里读声明的长度单位。
 *
 * 归属：**STEP 是 BREP 侧的格式**（mesh 只读 STL/3MF），所以这段纯文本解析放在
 * BREP 侧，cad 的 `load` op 与 STEP 导出回读共用一份（原先寄生在 `mesh/io.ts`，
 * 让 cad 侧凭空依赖 mesh 模块）。
 *
 * 元数据，**永不用于缩放几何**：OCCT 读入时已归一化，再乘一次就是双重换算。
 */

import type { UnitName } from '../../units'

/** SI prefixes that may precede .METRE. in a STEP SI_UNIT, → faijs UnitName. */
export const SI_PREFIX_TO_UNIT: Record<string, UnitName> = {
  '.MILLI.': 'mm',
  '.CENTI.': 'cm',
  '$': 'm',
}

/** CONVERSION_BASED_UNIT names (uppercased) found in real-world STEP files. */
export const CONVERSION_NAME_TO_UNIT: Record<string, UnitName> = {
  'METRE': 'm',
  'METER': 'm',
  'MILLIMETRE': 'mm',
  'MILLIMETER': 'mm',
  'CENTIMETRE': 'cm',
  'CENTIMETER': 'cm',
  'MICROMETRE': 'micron',
  'MICROMETER': 'micron',
  'INCH': 'inch',
  'FOOT': 'foot',
}

/**
 * Bounded scan window for `detectStepUnit`. Unit entities sit at the front of
 * the DATA section (right after the product/context blocks); 256 KiB covers
 * every real-world header+context preamble observed so far. Recomputable
 * constant — raise if a fixture ever misses.
 */
export const STEP_UNIT_SCAN_PREFIX = 256 * 1024

/**
 * Parse the declared length unit from STEP text (unit-system §10.4).
 *
 * Unit entities live in the DATA section (not HEADER — ISO 10303-21 reserves
 * HEADER for FILE_DESCRIPTION/FILE_NAME/FILE_SCHEMA), near its start. We scan
 * a bounded prefix; the justification is "unit entities sit at the front of
 * the DATA section", not "top of file".
 *
 * Recognized forms, both attached to a LENGTH_UNIT():
 * - `SI_UNIT(<prefix>, .METRE.)` — prefix `.MILLI.`/`.CENTI.`/`.MICRO.` or `$`.
 * - `CONVERSION_BASED_UNIT('<NAME>', #n)` — inch/foot/etc.
 *
 * Metadata only — NEVER used to scale geometry (OCCT already normalizes on
 * read; re-scaling = double conversion).
 *
 * @param stepText - the full STEP file text to scan (only a bounded prefix is read).
 * @returns the faijs UnitName, or null when no length-unit declaration is found
 *   (STEP permits omitting it; caller falls back to the base unit).
 */
export function detectStepUnit(stepText: string): UnitName | null {
  const head = stepText.slice(0, STEP_UNIT_SCAN_PREFIX)

  // 1) CONVERSION_BASED_UNIT('<NAME>', #n) — non-SI units (inch/foot/…).
  const conv = head.match(/CONVERSION_BASED_UNIT\s*\(\s*'([^']+)'/i)
  if (conv) {
    const mapped = CONVERSION_NAME_TO_UNIT[conv[1].toUpperCase()]
    if (mapped) return mapped
  }

  // 2) SI_UNIT(<prefix>, .METRE.) — the .METRE. guard excludes angle entities
  //    (they carry .RADIAN./.STERADIAN., never .METRE.).
  const si = head.match(/SI_UNIT\s*\(\s*([^)]*?)\s*,\s*\.METRE\.\s*\)/i)
  if (si) {
    const prefix = si[1].trim().toUpperCase()
    if (prefix === '.MICRO.') return 'micron'
    const mapped = SI_PREFIX_TO_UNIT[prefix]
    if (mapped) return mapped
  }

  return null
}