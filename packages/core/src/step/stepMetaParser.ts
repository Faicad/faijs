/**
 * STEP 元数据解析器 — 从 STEP (P21) 文本头部与 PRODUCT 层提取
 * FileMeta（文件级）与 ShapeMeta（零件级描述字/料号）。
 *
 * 实体扫描复用 `./p21-parser`（P21 设计 2026-12-13 §10 P1）。旧实现用正则
 * 逐行找 `PRODUCT(` 并在**第一个 `)`** 处截断，字符串含括号/分号、参数列表
 * 嵌套时都会取错；现在只认解析后的实体。
 *
 * 读取面映射（§3.3）：
 * - HEADER FILE_NAME(name,time_stamp,author,organization,preprocessor,originator)
 *   → title / creationDate / author / organization / application / designer。
 * - HEADER FILE_DESCRIPTION(...) → description（逗号拼接）。
 * - DATA PRODUCT(name,description,frame)（第一个）→ 零件 description。
 *   name 已由 OCCT label 提供（不在本解析器处理）。
 * - PRODUCT → PRODUCT_DEFINITION_FORMATION/WITH_SPECIFIED_SOURCE-关联的料号通道：
 *   PART_NUMBER_PROPERTY/IDENTIFICATION 命名在 §3.3 表里列出的 PART 层通道（P4
 *   标 "IDENTIFICATION 内核支持" 待实测），这里尽量从 PRODUCT_DEFINITION 挂的
 *   UDA（GENERAL_PROPERTY + PROPERTY_DEFINITION）捞自定义属性。
 *
 * 所有扫描都容错：找不到就不给对应字段，绝不让解析器抛（信息性收益）。
 */

import { parseP21, type StepValue } from './p21-parser'

/** Header 级人物贡献字段（FILE_NAME 组内的三四五参数）。 */
export interface StepFileMeta {
  title?: string
  creationDate?: string
  designer?: string
  author?: string
  organization?: string
  application?: string
  description?: string
  /** 自定义 FILE_DESCRIPTION/FILE_NAME 之外的 vendor 属性（metadata 笼）。 */
  metadata?: Record<string, string>
}

/** STEP 伙伴级 P21 解析出的轻量属性。 */
export interface StepPartMeta {
  /** 产品描述（PRODUCT( ..., description, id )）。空串/缺省不设。 */
  description?: string
  /** 自定义属性：`PROPERTY_DEFINITION(...)` + `GENERAL_PROPERTY('name', value, ...)`。 */
  metadata?: Record<string, string>
}

/**
 * 把参数树压成可展示的文本：字符串原样、枚举去掉 `.`、列表按逗号拼接。
 *
 * @param value - 任一 P21 参数值
 * @returns 文本；结构不明（引用等）时返回 undefined
 */
function valueText(value: StepValue | undefined): string | undefined {
  if (!value) return undefined
  if (value.kind === 'string') return value.value
  if (value.kind === 'enum') return value.value
  if (value.kind === 'number') return String(value.value)
  if (value.kind === 'list') {
    const parts = value.items.map(valueText).filter((v): v is string => v !== undefined && v !== '')
    return parts.length > 0 ? parts.join(', ') : undefined
  }
  return undefined
}

/**
 * Header 段（FILE_NAME / FILE_DESCRIPTION）→ `StepFileMeta`。
 *
 * @param text STEP 全文（ISO-10303-21）。
 * @returns 解析出的文件级元数据；无 header 或无法解析时返回空对象。
 */
export function parseStepHeaderMeta(text: string): StepFileMeta {
  const meta: StepFileMeta = {}
  let header
  try {
    header = parseP21(text, { strict: false }).header
  } catch {
    return meta
  }

  const fileName = header.fileName ?? {}
  // preprocessor_version → application（编辑器导入后端把 preprocessor 视为 APP）；
  // originating_system → designer。
  type TextKey = Exclude<keyof StepFileMeta, 'metadata'>
  const mapped: Array<[TextKey, string | undefined]> = [
    ['title', fileName.name],
    ['creationDate', fileName.time_stamp],
    ['author', fileName.author],
    ['organization', fileName.organization],
    ['application', fileName.preprocessor_version],
    ['designer', fileName.originating_system],
  ]
  for (const [key, value] of mapped) {
    if (value) meta[key] = value
  }

  const description = header.description?.filter((v) => v !== '') ?? []
  if (description.length > 0) meta.description = description.join(', ')
  return meta
}

/**
 * 伙伴层 `PRODUCT` 描述 + 根自定义属性（UDA，`GENERAL_PROPERTY`）解析
 * （简化：description 只取第一个 `PRODUCT`）。
 *
 * @param text STEP 全文（ISO-10303-21）。
 * @returns 解析出的部分级元数据（`description`/`metadata`）。
 */
export function parseStepPartMeta(text: string): StepPartMeta {
  const out: StepPartMeta = {}
  let entities
  try {
    entities = parseP21(text, { strict: false }).entities
  } catch {
    return out
  }

  for (const entity of entities.values()) {
    if (entity.type !== 'PRODUCT') continue
    const description = valueText(entity.params[1])
    if (description) out.description = description
    break // 只取第一个
  }

  const props: Record<string, string> = {}
  for (const entity of entities.values()) {
    if (entity.type !== 'GENERAL_PROPERTY') continue
    const name = valueText(entity.params[0])
    const value = valueText(entity.params[1])
    if (name && value !== undefined) props[name] = value
  }
  if (Object.keys(props).length > 0) out.metadata = props
  return out
}
