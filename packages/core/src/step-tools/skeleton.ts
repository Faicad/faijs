/**
 * step-tools/skeleton — 受约束的批量 faijs 脚本骨架生成器。
 *
 * 输入 STEP 取证数据（`StepOverview`、`{ solids: [...] }` 或 solid 数组），输出一份
 * 可直接运行的 `.fai.js` 脚本骨架：
 * - `PARAMS` 参数常量（测量体积/包围盒/质心/面数，供建模后核对）；
 * - `solidIndex` 成员索引表；
 * - 每个 solid 一个独立成员函数占位；重复构件自动归并成唯一原型函数 + 实例调用
 *   （按显式 `prototype` 字段或 体积+排序包围盒尺寸+面边数 自动聚类）；
 * - `cad.compound({ members })` 骨架并产出顶层 `const part`；
 * - 硬件约束写进注释：角度一律弧度（`DEGREE(x)` / `* RADIAN` 表达度数输入）、
 *   禁用 for/while/console.log、禁止 import/exportStep 等静态门禁词。
 *
 * 输出保证 `checkStaticGate(code).ok === true` 且能被 faijs runtime 直接执行。
 */

import type { BBox6, StepOverview, StepSolidOverview, Vec3 } from './types'

/** 生成器输入的单个 solid 取证行。 */
export interface SkeletonSolidSpec {
  /** 0 起索引；缺省按数组下标。 */
  index?: number
  /** 成员名（注释/solidIndex 键里使用；不参与几何）。 */
  name?: string
  /** 体积 mm³。 */
  volume?: number
  /** 表面积 mm²。 */
  area?: number
  /** 包围盒 `[xmin, ymin, zmin, xmax, ymax, zmax]`（mm）。 */
  bbox?: BBox6
  /** 质心 `[x, y, z]`（mm）。 */
  com?: Vec3
  /** 别名（兼容 `centerOfMass`）。 */
  centerOfMass?: Vec3
  /** 面数。 */
  faceCount?: number
  /** 边数。 */
  edgeCount?: number
  /** 顶点数。 */
  vertexCount?: number
  /** 显式原型分组标签；同标签的 solid 共用唯一原型函数。 */
  prototype?: string
  /** 可选建模参数常量（原样写入 PARAMS；数值应为 mm / 弧度）。 */
  params?: Record<string, number>
}

/** 生成器输入对象。 */
export interface FaijsSkeletonInput {
  /** 来源信息（写入文件头注释）。 */
  source?: { filename?: string; sha256?: string }
  /** solid 取证表。 */
  solids: SkeletonSolidSpec[]
  /** 可选原型参数表：键为原型名（对应 solid.prototype），值写入原型 PARAMS。 */
  prototypes?: Record<string, Record<string, number>>
}

/** 生成器可选配置。 */
export interface FaijsSkeletonOptions {
  /** 输出文件名/标题（仅文件头注释）。 */
  title?: string
  /** 是否附加稳定性/验收核对注释（缺省 true）。 */
  annotate?: boolean
}

/** 生成器接受的全部输入形态。 */
export type FaijsSkeletonInputLike = FaijsSkeletonInput | StepOverview | SkeletonSolidSpec[]

interface NormalizedSolid extends SkeletonSolidSpec {
  index: number
}

interface PrototypeGroup {
  key: string
  /** 原型函数名（合法 JS 标识符）。 */
  fnName: string
  /** PARAMS 键名。 */
  paramsKey: string
  /** 组内实例（按输入顺序）。 */
  members: NormalizedSolid[]
  /** 是否重复件（成员数 > 1）。 */
  repeated: boolean
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return '0'
  const r = round3(v)
  return Number.isInteger(r) ? String(r) : r.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

function fmtVec(v: readonly number[]): string {
  return `[${v.map((n) => fmtNum(n)).join(', ')}]`
}

function sanitizeIdent(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_$]/g, '_').replace(/^[0-9]/, '_$&')
  const forbidden = new Set([
    'import_step', 'importStep', 'exportStep', 'exportStl', 'import_stl',
    'readFile', 'writeFile', 'fetch', 'eval', 'Function', 'require', 'process', 'globalThis',
    'for', 'while', 'console', 'log',
  ])
  let out = cleaned.length > 0 ? cleaned : fallback
  if (forbidden.has(out)) out = `_${out}`
  return out
}

function validateBBox(bbox: unknown): BBox6 | undefined {
  if (!Array.isArray(bbox) || bbox.length !== 6) return undefined
  if (bbox.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return undefined
  return bbox as BBox6
}

function validateVec3(v: unknown): Vec3 | undefined {
  if (!Array.isArray(v) || v.length !== 3) return undefined
  if (v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return undefined
  return v as Vec3
}

function normalizeInput(input: FaijsSkeletonInputLike): {
  solids: NormalizedSolid[]
  source?: { filename?: string; sha256?: string }
  prototypeParams: Record<string, Record<string, number>>
} {
  if (Array.isArray(input)) {
    return {
      solids: input.map((s, i) => normalizeSolid(s, i)),
      prototypeParams: {},
    }
  }
  if (input !== null && typeof input === 'object' && 'schemaVersion' in input && input.schemaVersion === 'step-overview@1') {
    const overview = input as StepOverview
    return {
      solids: overview.solids.map((s: StepSolidOverview, i) => normalizeSolid({
        ...(s as unknown as SkeletonSolidSpec),
        index: s.index ?? i,
      }, i)),
      source: overview.source ? { filename: overview.source.filename, sha256: overview.source.sha256 } : undefined,
      prototypeParams: {},
    }
  }
  const obj = input as FaijsSkeletonInput
  if (!obj || !Array.isArray(obj.solids)) {
    throw new Error('E_SKELETON_BAD_INPUT: skeleton generator expects a StepOverview, { solids: [...] } or a solid array')
  }
  return {
    solids: obj.solids.map((s, i) => normalizeSolid(s, i)),
    source: obj.source,
    prototypeParams: obj.prototypes ?? {},
  }
}

function normalizeSolid(s: SkeletonSolidSpec, fallbackIndex: number): NormalizedSolid {
  if (s === null || typeof s !== 'object') {
    throw new Error(`E_SKELETON_BAD_INPUT: solid[${fallbackIndex}] must be an object`)
  }
  const bbox = validateBBox(s.bbox)
  const com = validateVec3(s.com) ?? validateVec3(s.centerOfMass)
  const out: NormalizedSolid = {
    index: typeof s.index === 'number' && Number.isInteger(s.index) ? s.index : fallbackIndex,
  }
  if (s.name !== undefined) out.name = String(s.name)
  if (typeof s.volume === 'number' && Number.isFinite(s.volume)) out.volume = s.volume
  if (typeof s.area === 'number' && Number.isFinite(s.area)) out.area = s.area
  if (bbox) out.bbox = bbox
  if (com) out.com = com
  if (typeof s.faceCount === 'number') out.faceCount = s.faceCount
  if (typeof s.edgeCount === 'number') out.edgeCount = s.edgeCount
  if (typeof s.vertexCount === 'number') out.vertexCount = s.vertexCount
  if (typeof s.prototype === 'string' && s.prototype.length > 0) out.prototype = s.prototype
  if (s.params && typeof s.params === 'object') {
    const params: Record<string, number> = {}
    for (const [k, v] of Object.entries(s.params)) {
      if (typeof v === 'number' && Number.isFinite(v)) params[k] = v
    }
    if (Object.keys(params).length > 0) out.params = params
  }
  return out
}

function dimsOf(s: NormalizedSolid): [number, number, number] | null {
  if (!s.bbox) return null
  const [xmin, ymin, zmin, xmax, ymax, zmax] = s.bbox
  return [
    Math.abs(xmax - xmin),
    Math.abs(ymax - ymin),
    Math.abs(zmax - zmin),
  ]
}

function autoSignature(s: NormalizedSolid): string {
  const dims = dimsOf(s)
  const sortedDims = dims ? [...dims].sort((a, b) => a - b).map(round3).join(',') : ''
  return [
    s.volume !== undefined ? fmtNum(s.volume) : '',
    sortedDims,
    s.faceCount ?? '',
    s.edgeCount ?? '',
  ].join('|')
}

function groupSolids(solids: NormalizedSolid[]): PrototypeGroup[] {
  // 统计自动签名出现次数：只有 >=2 的才归并为重复原型；显式 prototype 标签总是归并。
  const autoCount = new Map<string, number>()
  for (const s of solids) {
    if (s.prototype !== undefined) continue
    const sig = autoSignature(s)
    autoCount.set(sig, (autoCount.get(sig) ?? 0) + 1)
  }
  const repeatedByKey = new Map<string, PrototypeGroup>()
  const result: PrototypeGroup[] = []
  const usedFnNames = new Set<string>()
  const uniqueFnName = (base: string): string => {
    let name = base
    let n = 1
    while (usedFnNames.has(name)) name = `${base}_${n++}`
    usedFnNames.add(name)
    return name
  }
  let protoSeq = 0
  let solidSeq = 0
  for (const s of solids) {
    const isRepeated = s.prototype !== undefined || (autoCount.get(autoSignature(s)) ?? 0) >= 2
    if (isRepeated) {
      const key = s.prototype !== undefined ? `named:${s.prototype}` : `auto:${autoSignature(s)}`
      const existing = repeatedByKey.get(key)
      if (existing) {
        existing.members.push(s)
        continue
      }
      const label = s.prototype !== undefined ? sanitizeIdent(s.prototype, `prototype${protoSeq}`) : `prototype${protoSeq}`
      const group: PrototypeGroup = {
        key,
        fnName: uniqueFnName(`make_${label}`),
        paramsKey: `proto${protoSeq}`,
        members: [s],
        repeated: true,
      }
      protoSeq++
      repeatedByKey.set(key, group)
      result.push(group)
    } else {
      const label = s.name !== undefined ? sanitizeIdent(s.name, `solid${solidSeq}`) : `solid${solidSeq}`
      const group: PrototypeGroup = {
        key: `solo:${s.index}`,
        fnName: uniqueFnName(`make_${label}`),
        paramsKey: `solid${solidSeq}`,
        members: [s],
        repeated: false,
      }
      solidSeq++
      result.push(group)
    }
  }
  return result
}

function offsetOf(s: NormalizedSolid): Vec3 {
  if (s.com) return s.com
  if (s.bbox) {
    return [
      (s.bbox[0] + s.bbox[3]) / 2,
      (s.bbox[1] + s.bbox[4]) / 2,
      (s.bbox[2] + s.bbox[5]) / 2,
    ]
  }
  return [0, 0, 0]
}

function commentLine(s: NormalizedSolid): string {
  const parts: string[] = []
  if (s.name) parts.push(`name=${JSON.stringify(s.name)}`)
  if (s.volume !== undefined) parts.push(`volume=${fmtNum(s.volume)} mm^3`)
  if (s.bbox) parts.push(`bbox=${fmtVec(s.bbox)} mm`)
  if (s.com) parts.push(`com=${fmtVec(s.com)} mm`)
  if (s.faceCount !== undefined) parts.push(`faces=${s.faceCount}`)
  if (s.edgeCount !== undefined) parts.push(`edges=${s.edgeCount}`)
  if (s.vertexCount !== undefined) parts.push(`vertices=${s.vertexCount}`)
  if (s.area !== undefined) parts.push(`area=${fmtNum(s.area)} mm^2`)
  return parts.join(', ')
}

function paramObjectLines(s: NormalizedSolid, indent: string): string[] {
  const dims = dimsOf(s) ?? [1, 1, 1]
  const values: Array<[string, string]> = [
    ['w', fmtNum(dims[0] > 0 ? dims[0] : 1)],
    ['d', fmtNum(dims[1] > 0 ? dims[1] : 1)],
    ['h', fmtNum(dims[2] > 0 ? dims[2] : 1)],
  ]
  if (s.volume !== undefined) values.push(['volume', fmtNum(s.volume)])
  if (s.area !== undefined) values.push(['area', fmtNum(s.area)])
  if (s.faceCount !== undefined) values.push(['faceCount', String(s.faceCount)])
  if (s.params) {
    for (const [k, v] of Object.entries(s.params)) {
      const ident = sanitizeIdent(k, 'param')
      if (values.some(([name]) => name === ident)) continue
      values.push([ident, fmtNum(v)])
    }
  }
  const lines: string[] = []
  // 每行两个键值，保持紧凑
  for (let i = 0; i < values.length; i += 2) {
    const chunk = values.slice(i, i + 2).map(([k, v]) => `${k}: ${v}`).join(', ')
    lines.push(`${indent}${chunk},`)
  }
  return lines
}

function buildSkeleton(input: FaijsSkeletonInputLike, options?: FaijsSkeletonOptions): string {
  const { solids, source, prototypeParams } = normalizeInput(input)
  if (solids.length === 0) {
    throw new Error('E_SKELETON_NO_SOLIDS: skeleton generator requires at least one solid')
  }
  const groups = groupSolids(solids)
  const annotate = options?.annotate !== false
  const lines: string[] = []

  lines.push('/**')
  lines.push(` * ${options?.title ?? 'faijs script skeleton'} — generated from STEP evidence`)
  if (source?.filename) lines.push(` * source: ${source.filename}`)
  if (source?.sha256) lines.push(` * sha256: ${source.sha256}`)
  lines.push(` * solids: ${solids.length} (prototype functions: ${groups.length})`)
  lines.push(' * constraints: angles are radians (use DEGREE(x) or x * RADIAN for degree inputs);')
  lines.push(' *              no for/while loops; no console.log; no import/export IO in model code.')
  lines.push(' * TODO: replace each placeholder cad.box(...) with the real parametric construction,')
  lines.push(' *       then verify volume/bbox/faceCount against PARAMS below.')
  lines.push(' */')
  lines.push('')

  // PARAMS：每个成员/原型一份测量常量
  lines.push('const PARAMS = {')
  for (const group of groups) {
    const first = group.members[0]!
    lines.push(`  ${group.paramsKey}: {`)
    lines.push(`    // ${group.repeated ? `prototype ${group.key}` : 'solid'}: ${commentLine(first)}`)
    if (group.repeated && group.members.length > 1) {
      lines.push(`    // instances: ${group.members.map((m) => `solid[${m.index}]${m.name ? `(${m.name})` : ''}`).join(', ')}`)
    }
    const extra = group.repeated && first.prototype !== undefined ? prototypeParams[first.prototype] : undefined
    for (const line of paramObjectLines(first, '    ')) lines.push(line)
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        if (Number.isFinite(v)) lines.push(`    ${sanitizeIdent(k, 'param')}: ${fmtNum(v)},`)
      }
    }
    lines.push('  },')
  }
  lines.push('}')
  lines.push('')

  // solidIndex 清单
  lines.push('const solidIndex = {')
  for (const s of solids) {
    const comment = s.name ? ` // name: ${JSON.stringify(s.name)}` : ''
    lines.push(`  solid${s.index}: ${s.index},${comment}`)
  }
  lines.push('}')
  lines.push('')

  // 原型/成员函数占位（纯 JS 语法；参数对象来自 PARAMS）
  for (const group of groups) {
    if (group.repeated) {
      lines.push(`// unique prototype for ${group.members.length} instance(s): ${group.members.map((m) => `solid[${m.index}]`).join(', ')}`)
      lines.push(`function ${group.fnName}(p) {`)
      lines.push(`  // TODO: build the shared prototype geometry (dimensions in mm, angles in radians).`)
      lines.push(`  return cad.box(p.w, p.d, p.h)`)
      lines.push('}')
      lines.push('')
    } else {
      const s = group.members[0]!
      lines.push(`function ${group.fnName}(p) {`)
      lines.push(`  // TODO solid[${s.index}]: ${commentLine(s)}`)
      lines.push(`  return cad.box(p.w, p.d, p.h)`)
      lines.push('}')
      lines.push('')
    }
  }

  // 成员装配
  lines.push('const members = [')
  for (const group of groups) {
    if (group.repeated) {
      const ref = offsetOf(group.members[0]!)
      for (const s of group.members) {
        const own = offsetOf(s)
        const dx = round3(own[0] - ref[0])
        const dy = round3(own[1] - ref[1])
        const dz = round3(own[2] - ref[2])
        const call = `${group.fnName}(PARAMS.${group.paramsKey})`
        const expr = dx !== 0 || dy !== 0 || dz !== 0
          ? `cad.translate(${call}, [${fmtNum(dx)}, ${fmtNum(dy)}, ${fmtNum(dz)}])`
          : call
        lines.push(`  ${expr}, // solid[${s.index}]${s.name ? ` ${JSON.stringify(s.name)}` : ''}`)
      }
    } else {
      const s = group.members[0]!
      lines.push(`  ${group.fnName}(PARAMS.${group.paramsKey}), // solid[${s.index}]${s.name ? ` ${JSON.stringify(s.name)}` : ''}`)
    }
  }
  lines.push(']')
  lines.push('')
  if (groups.every((g) => g.members.length === 1) && groups.length === 1) {
    lines.push('const part = members[0]')
  } else {
    lines.push('const part = cad.compound({ members })')
  }
  if (annotate) {
    lines.push('')
    lines.push('// Verification checklist (see PARAMS for measured targets):')
    lines.push('// - part compound member count === solids.length')
    lines.push(`// - solid count check: ${solids.length}; compare volume/bbox/faceCount per solid`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * 从 STEP 取证数据生成受约束的 faijs 批量脚本骨架。
 *
 * @param input - `StepOverview`、`{ solids: [...] }` 或 solid 数组。
 * @param options - `{ title?, annotate? }`。
 * @returns 可直接运行的 `.fai.js` 脚本文本（顶层定义 `const part`）。
 */
export function generateFaijsSkeleton(
  input: FaijsSkeletonInputLike,
  options?: FaijsSkeletonOptions,
): string {
  return buildSkeleton(input, options)
}