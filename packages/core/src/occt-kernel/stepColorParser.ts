/**
 * STEP 颜色解析器 — 从 STEP 文本中提取每个 solid 的颜色。
 *
 * STEP 文件中的颜色引用链：
 *   STYLED_ITEM → PRESENTATION_STYLE_ASSIGNMENT → SURFACE_STYLE_USAGE
 *   → SURFACE_SIDE_STYLE → SURFACE_STYLE_FILL_AREA → FILL_AREA_STYLE
 *   → FILL_AREA_STYLE_COLOUR → COLOUR_RGB
 *
 * 链尾有两种：`COLOUR_RGB('',r,g,b)`（任意色）和
 * `DRAUGHTING_PRE_DEFINED_COLOUR('red')`（**恰好命中预定义色时**的紧凑写法，
 * 见 STEP_PREDEFINED_COLOURS）。两者都必须认，否则整类颜色静默丢失。
 *
 * STYLED_ITEM 的第三个参数引用被着色的 shape entity（通常是 MANIFOLD_SOLID_BREP）。
 * 我们解析这个引用链，建立 solid entity ID → color 的映射。
 *
 * 当 OCCT XCAF 的 getLabelInfo 返回 hasColor=false 时（颜色存储在 sub-shape 层级
 * 而非 label 层级），此解析器作为后备方案提取颜色。
 *
 * 实体扫描复用 `step/p21-parser`（P21 设计 2026-12-13 §10 P1）：旧实现用
 * `/#(\d+)\s*=\s*([A-Z_]+)\s*\(([^;]*)\)/` 单行正则，字符串里出现 `;` 或括号、
 * 实体跨行、复合实例（`#n = ( A(..) B(..) );`）都会静默漏实体或截断参数。
 */

import { parseP21, type StepValue } from '../step/p21-parser'

/**
 * STEP `draughting_pre_defined_colour` 名字 → RGB。
 *
 * 值与 OCCT 的 `Quantity_Color(Quantity_NOC_<NAME>)` 逐位一致（CadQuery 写出
 * 预定义色后，OCCT 读回的就是这一步的结果），由一次性捕获
 * `packages/faijs-cadquery/tests/ref-harness/predefined-colour-probe.py` 取得
 * （CadQuery 2.8.0 / OCCT 7.9.3，不进 CI）——**不要手调这些数字**：它们只有
 * 与 OCCT 同源才能让「写出 → 读回」逐位相等。
 *
 * 上游只会在这个 RGB 与预定义色**完全相等**时写名字形式；近似色仍写
 * `COLOUR_RGB`（实测：0.5/0.5/0.5、0/0/0.5、(0.123,0.456,0.789) 都走 RGB）。
 */
export const STEP_PREDEFINED_COLOURS: Readonly<Record<string, readonly [number, number, number]>> = {
  black: [0, 0, 0],
  red: [1, 0, 0],
  green: [0, 1, 0],
  blue: [0, 0, 1],
  yellow: [1, 1, 0],
  magenta: [1, 0, 1],
  cyan: [0, 1, 1],
  white: [1, 1, 1],
  orange: [1, 0.376262009, 0],
  pink: [1, 0.527114987, 0.59720099],
  brown: [0.376262009, 0.023153, 0.023153],
  purple: [0.351532996, 0.014444, 0.871366024],
  gold: [1, 0.679542005, 0],
}

/** One typed part of an entity: the simple instance itself, or one item of a complex instance. */
interface TypedPart {
  type: string
  values: readonly StepValue[]
}

/** A solid's color parsed from STEP text. */
export interface SolidColor {
  /** STEP entity ID of the MANIFOLD_SOLID_BREP. */
  solidId: number
  /** RGB color in 0..1 range. */
  color: [number, number, number]
}

/** Entities of one STEP text, plus each entity's typed parts (complex instances expand in place). */
interface StepEntityTable {
  /** `#id` -> ordered typed parts; complex instances carry one part per typed item. */
  parts: Map<number, TypedPart[]>
  /** `#id` -> ids referenced anywhere in the entity, in source order. */
  refs: Map<number, number[]>
  /** `MANIFOLD_SOLID_BREP` ids in file order. */
  solids: number[]
}

/** Collect `#n` references of a parameter tree, preserving source order. */
function collectRefs(values: readonly StepValue[], out: number[] = []): number[] {
  for (const value of values) {
    if (value.kind === 'ref') out.push(value.id)
    else if (value.kind === 'list' || value.kind === 'typed') collectRefs(value.items, out)
  }
  return out
}

/**
 * Scan a STEP text with the shared P21 parser.
 *
 * Syntax errors are irrelevant here: colour is a best-effort fallback, so the
 * parser runs non-strict and malformed entities are simply absent.
 */
function readEntityTable(stepText: string): StepEntityTable {
  const model = parseP21(stepText, { strict: false })
  const table: StepEntityTable = { parts: new Map(), refs: new Map(), solids: [] }
  for (const entity of model.entities.values()) {
    const parts: TypedPart[] =
      entity.type === 'COMPLEX'
        ? entity.params.flatMap((p) => (p.kind === 'typed' ? [{ type: p.name, values: p.items }] : []))
        : [{ type: entity.type, values: entity.params }]
    table.parts.set(entity.id, parts)
    table.refs.set(
      entity.id,
      parts.flatMap((part) => collectRefs(part.values)),
    )
    if (parts.some((part) => part.type === 'MANIFOLD_SOLID_BREP')) table.solids.push(entity.id)
  }
  return table
}

/** Colour carried directly by one typed part, or null. */
function colourOfPart(part: TypedPart): [number, number, number] | null {
  if (part.type === 'COLOUR_RGB') {
    const nums: number[] = []
    for (const value of part.values) {
      if (value.kind === 'number' && Number.isFinite(value.value)) nums.push(value.value)
      if (nums.length === 3) break
    }
    return nums.length === 3 ? [nums[0], nums[1], nums[2]] : null
  }
  if (part.type === 'DRAUGHTING_PRE_DEFINED_COLOUR') {
    const name = part.values
      .map((value) => (value.kind === 'string' || value.kind === 'enum' ? value.value : ''))
      .find((value) => value !== '')
    // Unknown name: return null rather than inventing a colour.
    const rgb = name ? STEP_PREDEFINED_COLOURS[name.toLowerCase()] : undefined
    return rgb ? [rgb[0], rgb[1], rgb[2]] : null
  }
  return null
}

/**
 * Resolve the color reference chain starting from a STYLED_ITEM.
 *
 * @param entityId - entity to look at
 * @param table - scanned entity table
 * @param path - ids on the CURRENT path; a repeat means a cycle, not a colour
 * @returns rgb, or null when the chain is broken / carries no colour
 */
function resolveColorChain(
  entityId: number,
  table: StepEntityTable,
  path: Set<number> = new Set(),
): [number, number, number] | null {
  if (path.has(entityId)) return null // cycle guard: only repeats on the current path
  path.add(entityId)
  try {
    const parts = table.parts.get(entityId)
    if (!parts) return null

    for (const part of parts) {
      const colour = colourOfPart(part)
      if (colour) return colour
    }

    // For all intermediate types, follow # references.
    for (const ref of table.refs.get(entityId) ?? []) {
      const color = resolveColorChain(ref, table, path)
      if (color) return color
    }
    return null
  } finally {
    path.delete(entityId)
  }
}

/**
 * Parse STEP text and extract colors for each solid.
 *
 * @param stepText Raw STEP file content
 * @returns Map<solidEntityId, [r, g, b]> where r,g,b are in 0..1 range
 */
export function parseStepColors(stepText: string): Map<number, [number, number, number]> {
  const table = readEntityTable(stepText)
  const colorMap = new Map<number, [number, number, number]>()

  for (const [id, parts] of table.parts) {
    if (!parts.some((part) => part.type === 'STYLED_ITEM')) continue
    // STYLED_ITEM('', (#styleRef), #shapeRef)
    // The last # reference is the shape being styled.
    const refs = table.refs.get(id) ?? []
    if (refs.length < 2) continue

    const shapeRef = refs[refs.length - 1]
    const styleRef = refs[0]
    if (!table.parts.has(shapeRef)) continue

    const color = resolveColorChain(styleRef, table)
    if (color) colorMap.set(shapeRef, color)
  }

  return colorMap
}

/**
 * Parse STEP text and return the ordered list of solid entity IDs.
 *
 * This order should match OCCT's getSubShapes(compound, 'solid') order,
 * because both iterate the compound's sub-shapes in the same order
 * they appear in the STEP file.
 *
 * @param stepText - raw STEP file content
 * @returns the ordered MANIFOLD_SOLID_BREP entity IDs
 */
export function parseStepSolidOrder(stepText: string): number[] {
  return readEntityTable(stepText).solids
}

/**
 * Get colors for each solid in order.
 *
 * @param stepText Raw STEP file content
 * @returns Array of colors [r,g,b] in 0..1, or null for solids without color.
 *          Length matches the number of MANIFOLD_SOLID_BREP entities.
 */
export function getSolidColorsOrdered(stepText: string): ([number, number, number] | null)[] {
  // One scan for both the colour map and the solid order: the text can be tens of MB.
  const table = readEntityTable(stepText)
  const colorMap = new Map<number, [number, number, number]>()
  for (const [id, parts] of table.parts) {
    if (!parts.some((part) => part.type === 'STYLED_ITEM')) continue
    const refs = table.refs.get(id) ?? []
    if (refs.length < 2) continue
    const color = resolveColorChain(refs[0], table)
    if (color) colorMap.set(refs[refs.length - 1], color)
  }
  return table.solids.map((id) => colorMap.get(id) ?? null)
}
