/**
 * api.d.ts 生成脚本 — 从 api 函数目录 + 签名生成 CadAPI 类型定义
 *
 *
 * 输入：api 函数目录（声明式数据，callee → 参数/返回形状，字段与真实 api
 *       契约一致，原 SCHEMAS 数据迁移）—— 无 per-函数代码路径（SPECIAL_OPS /
 *       isAsync 名单死亡）。
 * 输出：src/api/api.d.ts（AI/UI 参考书，不参与任何语言机制；2026-12-15 分面后从 src/mesh/ 迁回）
 *
 * 用法：npx tsx scripts/gen-api-dts.ts
 */

import { writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectRoleVocab } from './role-vocab'

const __dirname = dirname(fileURLToPath(import.meta.url))
const outputPath = resolve(__dirname, '..', 'src', 'api', 'api.d.ts')

// ── 函数目录（声明式数据，均匀查表；字段 = 真实 api 契约） ──

interface ApiEntry {
  /** 位置 Shape 输入数（源码可见实参中位于 options 之前的 shape 数） */
  inputs: number
  /** options 参数对象类型文本；'never' 表示无 options 参数 */
  params: string
  /** 返回类型文本（含 async 信息：Promise<...> 即异步） */
  returns: string
  /** 可选备注 */
  note?: string
  /**
   * 已废弃说明（deprecated）。给定后在该签名前输出一段带 `@deprecated` 的 JSDoc
   * 注释块，让 AI / IDE 看到废弃标记；`fai_` 前缀 op 走此字段。
   */
  deprecated?: string
  /**
   * 可选的完整源码可见参数列表覆盖（位置原生 op，如
   * `box(width, depth, height, options?)`——除 options 对象外还有前置位置参数）。
   * 给定后忽略 inputs/params 的拼接。
   */
  args?: string
  /** Additional overload parameter lists (emitted as extra interface signatures). */
  overloads?: string[]
}


const API_ENTRIES: Record<string, ApiEntry> = {
  // ── 创建类 ──
  box: {
    inputs: 0,
    args:
      'width: number, depth: number, height: number, options?: ' +
      '{ pnt?: [number, number, number]; segments?: number }',
    overloads: [
      'params: { from: [number, number, number]; to: [number, number, number]; segments?: number }',
    ],
    params: 'never',
    returns: 'Shape',
    note: 'also accepts box({ from, to }) bounds form',
  },
  sphere: {
    inputs: 0,
    args:
      'radius: number, options?: ' +
      '{ pnt?: [number, number, number]; segments?: number }',
    params: 'never',
    returns: 'Shape',
  },
  cylinder: {
    inputs: 0,
    args:
      'radius: number, height: number, options?: ' +
      '{ pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }',
    overloads: [
      'radius: number, options: { from: [number, number, number]; to: [number, number, number]; segments?: number }',
    ],
    params: 'never',
    returns: 'Shape',
    note: 'also accepts cylinder(radius, { from, to }) axis endpoints form',
  },
  cone: {
    inputs: 0,
    args:
      'radiusBottom: number, radiusTop: number, height: number, options?: ' +
      '{ pnt?: [number, number, number]; segments?: number }',
    params: 'never',
    returns: 'Shape',
  },
  wedge: {
    inputs: 0,
    params: "AnglePair<'angle', { width: number; height: number; length: number }>",
    returns: 'Shape',
  },
  screw: {
    inputs: 0,
    params: '{ system: string; specIdx: number; thread: string; pitchCustom?: number; length: number; head: string; nRad?: number }',
    returns: 'Promise<Shape>',
  },
  sdf: {
    inputs: 0,
    params: '{ code: string; box?: any; resolution?: number; params?: any }',
    returns: 'Promise<Shape>',
  },
  import_brep: {
    inputs: 0,
    params: '{ asset: string }',
    returns: 'Promise<Shape>',
    note: 'usage: cad.import_brep({asset}) — platform BREP asset import (non-solid wire/face/shell allowed, C6)',
  },
  import_step: {
    inputs: 0,
    params: '{ path: string }',
    returns: 'Promise<Shape>',
    note: 'usage: cad.import_step({path}) — platform STEP file import via host resolveFile (OCCT reader; non-solid allowed, C6)',
  },

  // ── 变换类（正式：translate / rotate / scale / place / applyMatrix；DEPRECATED: rotate_euler / scale3d） ──
  translate: {
    inputs: 1,
    args: 'shape: Shape, offset: [number, number, number]',
    overloads: ['shape: Shape, params: { offset: [number, number, number] }'],
    params: 'never',
    returns: 'Shape',
    note: 'pure translation; positional (dx, dy, dz) also accepted; ROTATION/SCALE are separate ops',
  },
  rotate: {
    inputs: 1,
    args: 'shape: Shape, angle: number, options?: { at?: [number, number, number]; axis?: [number, number, number] }',
    params: 'never',
    returns: 'Shape',
    note: 'pure rotation: angle in radians about axis (default +Z) through at (default origin)',
  },
  rotate_euler: {
    inputs: 1,
    params: '{ angles: [number, number, number]; pivot?: [number, number, number] }',
    returns: 'Shape',
    deprecated: '已废弃（编辑器兼容 op，待删除）：请改用 cad.rotate 分轴组合，或 cad.place（四元数 + 位置）与 cad.applyMatrix。',
  },
  scale: {
    inputs: 1,
    args: 'shape: Shape, factor: number | [number, number, number], options?: { center?: [number, number, number] }',
    overloads: ['shape: Shape, params: { factor: number | [number, number, number]; center?: [number, number, number] }'],
    params: 'never',
    returns: 'Shape',
    note: 'pure scaling: scalar = uniform, [x,y,z] = per-axis; [s,s,s] normalizes to uniform; positive factors only; center default origin',
  },
  scale3d: {
    inputs: 1,
    args: 'shape: Shape, factor: [number, number, number], options?: { center?: [number, number, number] }',
    params: 'never',
    returns: 'Shape',
    deprecated: '已废弃（兼容别名，待删除）：请改用 cad.scale(shape, [x, y, z], { center })。',
  },
  place: {
    inputs: 1,
    params: '{ position?: [number, number, number]; rotation?: [number, number, number, number] }',
    returns: 'Shape',
    note: 'rigid placement only: rotate (quaternion [x,y,z,w], about local origin) then translate; = FreeCAD Placement T∘R; no scale (use applyMatrix for full affine)',
  },
  applyMatrix: {
    inputs: 1,
    args: 'shape: Shape, matrix: number[][] | number[]',
    params: 'never',
    returns: 'Shape',
    note: 'full affine fallback: translate + rotate + scale + shear (4×4 or 3×4 row-major, or flat 16/12 row-major)',
  },

  // ── 阵列（规则对象） ──
  pattern: {
    inputs: 1,
    args: 'shape: Shape, rule: { mode?: string; kind?: string; type?: string; dir?: [number, number, number]; count?: number; spacing?: number; axis?: [number, number, number]; step?: number; center?: [number, number, number]; x?: any; y?: any; sites?: [number, number, number][] }, options?: { as?: "fuse" | "shapes" }',
    params: 'never',
    returns: 'Promise<Shape | Shape[]>',
    note: 'options.as: "fuse" (default, fused Shape with replica[k] roles) | "shapes" (independent Shape[] copies, source kept; combine with cad.boolean([base], tools, "subtract") for one grouped cut)',
  },

  // ── 布尔类 ──
  union: {
    inputs: 2,
    params: '{ glue?: 0 | 1 | 2; fuzzyValue?: number; simplifyAngularTolerance?: number; clearance?: number; diagnose?: boolean; unify?: boolean }',
    returns: 'Promise<Shape>',
    note: 'variadic: union(a, b, ...rest, options?); options.unify merges coplanar faces',
  },
  subtract: {
    inputs: 2,
    params: '{ glue?: 0 | 1 | 2; fuzzyValue?: number; simplifyAngularTolerance?: number; clearance?: number; diagnose?: boolean; unify?: boolean }',
    returns: 'Promise<Shape>',
    note: 'variadic: subtract(a, b, ...rest, options?)',
  },
  intersect: {
    inputs: 2,
    params: '{ glue?: 0 | 1 | 2; fuzzyValue?: number; simplifyAngularTolerance?: number; clearance?: number; diagnose?: boolean; unify?: boolean }',
    returns: 'Promise<Shape>',
  },

  // ── 特征类 ──
  extrude: {
    inputs: 1,
    params: '{ length?: number; normal?: [number, number, number]; mode?: string; upTo?: any; baseFeature?: Shape; offset?: number; upToOffset?: number; both?: boolean; through?: boolean }',
    returns: 'Promise<Shape>',
  },
  knurl: {
    inputs: 1,
    params: '{ knurlTextureHeight?: number; knurlScaleU?: number; knurlScaleV?: number; knurlInvertDisplacement?: boolean; knurlRefineLength?: number; knurlMappingMode?: number; faceCenter?: any; faceNormal?: any }',
    returns: 'Promise<Shape>',
  },
  chamfer: {
    inputs: 1,
    params: '{ edges: any[]; type?: string; width?: number; width1?: number; width2?: number; angle?: number }',
    returns: 'Promise<Shape>',
  },

  // ── 结构类 ──
  compound: {
    inputs: 0,
    params: '{ members?: Shape[]; name?: string }',
    returns: 'Shape',
    note: 'platform geometric compound (OCCT TopoDS_Compound handle); merges member meshes / makeCompound — NOT the editor group',
  },

  // ── 几何查询 ──
  faceNormal: {
    inputs: 1,
    params: 'never',
    returns: '[number, number, number]',
    note: 'usage: cad.faceNormal(of, anchor?, faceOrdinal?)',
  },
  bboxCenter: {
    inputs: 1,
    params: 'never',
    returns: '[number, number, number]',
  },
  bboxMin: {
    inputs: 1,
    params: 'never',
    returns: '[number, number, number]',
  },
  bboxMax: {
    inputs: 1,
    params: 'never',
    returns: '[number, number, number]',
  },

  // ── 截面测量（SectionSet；逆向建模主路径，2026-12-15） ──
  sections: {
    inputs: 1,
    params: 'never',
    returns: 'SectionSet',
    args:
      "shape: Shape, opts: { plane?: { axis: 'x' | 'y' | 'z' } | { point: [number, number, number]; normal: [number, number, number] }; levels: number | number[] | { from: number; to: number; step?: number; count?: number }; digits?: number; minArea?: number; tol?: number }",
    note:
      'usage: cad.sections(shape, { plane: { axis: "z" }, levels: { from: 0, to: 4, step: 0.05 } }) — BREP 源；STL/3MF 用 cad_mesh.sections（同名同参同产物）',
  },
  profileFromRings: {
    inputs: 0,
    params: 'never',
    returns: 'Shape[]',
    args:
      "set: SectionSet, opts?: { levels?: number | number[] | { from: number; to: number; step?: number; count?: number }; resample?: number; align?: 'centroid' | 'first' | 'none'; ccw?: boolean }",
    note: 'usage: cad.profileFromRings(sec, { resample: 20 }) — 环 → 可喂 cad.loft / cad.extrude 的轮廓面',
  },
  sectionsToJson: {
    inputs: 0,
    params: 'never',
    returns: 'string',
    args:
      "set: SectionSet, opts?: { fields?: 'areas' | 'rings' | 'all'; levels?: number | number[] | { from: number; to: number; step?: number; count?: number }; digits?: number; pretty?: boolean }",
    note: "usage: cad.sectionsToJson(sec, { fields: 'areas' }) — 字符串产物，由宿主运行器落盘（faijs-step: fai_run.mjs --save json=out.json）",
  },
  compareSections: {
    inputs: 0,
    params: 'never',
    returns: 'SectionCompareReport',
    args:
      'a: SectionSet, b: SectionSet, opts?: { areaAbs?: number; areaRel?: number; centroid?: number; hausdorff?: number; levelTol?: number }',
    note: 'usage: cad.compareSections(cad.sections(src, opts), cad.sections(reb, opts)) — verdict / volumeIntegralDiff / worstLevel',
  },

  // ── 资产 ──
  asset: {
    inputs: 0,
    params: 'never',
    returns: 'Promise<string>',
    note: 'usage: cad.asset(key) inside args (nested call)',
  },
}

// ── 生成签名 ──

/** 生成单个函数的签名行（源码可见形态：shape 位置参数 + options + 返回类型）；带 `deprecated` 时在签名前输出 `@deprecated` JSDoc 块。 */
function genEntry(callee: string, entry: ApiEntry): string {
  const lines: string[] = []
  if (entry.deprecated) {
    lines.push('  /**')
    lines.push(`   * @deprecated ${entry.deprecated}`)
    lines.push('   */')
  }
  if (entry.args !== undefined) {
    const sigArgs = `  ${callee}(${entry.args}): ${entry.returns}`
    lines.push(entry.note ? `${sigArgs}  // ${entry.note}` : sigArgs)
    for (const extra of entry.overloads ?? []) {
      lines.push(`  ${callee}(${extra}): ${entry.returns}`)
    }
    return lines.join('\n')
  }
  const shapeParams: string[] = []
  for (let i = 0; i < entry.inputs; i++) {
    shapeParams.push(`shape${i === 0 ? '' : i}: Shape`)
  }
  const paramsPart = entry.params === 'never' ? 'params?: never' : `params: ${entry.params}`
  const sig = `  ${callee}(${[...shapeParams, paramsPart].join(', ')}): ${entry.returns}`
  lines.push(entry.note ? `${sig}  // ${entry.note}` : sig)
  return lines.join('\n')
}

// ── 查询方法（mesh/query，非 api；设计文档 §4.10 保留硬编码） ──

const QUERY_METHODS = [
  `  boundingBox(shape: Shape): { min: [number, number, number]; max: [number, number, number] }`,
  `  bboxCenter(shape: Shape): [number, number, number]`,
  `  volume(shape: Shape): number`,
  `  faceAt(shape: Shape, anchor: { point: [number, number, number]; normal?: [number, number, number] }): {\n    center: [number, number, number]\n    normal: [number, number, number]\n    area: number\n  } | null`,
]

// ── 生成完整文件 ──

const ORDER = [
  'box', 'sphere', 'cylinder', 'cone', 'wedge',
  'screw', 'sdf', 'import_brep', 'import_step',
  'translate', 'rotate_euler', 'scale', 'scale3d', 'place',
  'pattern',
  'union', 'subtract', 'intersect',
  'extrude', 'chamfer', 'knurl',
  'compound',
  'faceNormal', 'bboxCenter', 'bboxMin', 'bboxMax',
  'sections', 'profileFromRings', 'sectionsToJson', 'compareSections',
  'asset',
]

function generate(): string {
  const lines: string[] = []

  lines.push(`/**`)
  lines.push(` * cad-core API 类型定义 — AI 建模时的提示词素材`)
  lines.push(` *`)
  lines.push(` * ⚠️ 此文件由 scripts/gen-api-dts.ts 从 api 函数目录生成，禁止手改。`)
  lines.push(` * 修改 api 函数签名/目录后运行：npx tsx scripts/gen-api-dts.ts`)
  lines.push(` */`)
  lines.push(``)
  lines.push(`import type { Shape } from '../shape/types'`)
  lines.push(`import type { AnglePair } from '../units'`)
  lines.push(`import type { SectionSet } from './sections/contract'`)
  lines.push(`import type { SectionCompareReport } from './sections/compare'`)
  lines.push(``)
  lines.push(`/**`)
  lines.push(` * The \`cad\` object's runtime API surface: every callable available to a`)
  lines.push(` * \`.faijs\` model on the faijs platform surface, grouped by category (creation,`)
  lines.push(` * transform, boolean, extrude, chamfer, structure, geometry queries,`)
  lines.push(` * assets). Editor ops (fai_* / group / assembly / copy / load / text / svgExtrude)
 * ship inside core as well but are not listed in this generated platform-api view.`)
  lines.push(` */`)
  lines.push(`export interface CadAPI {`)

  const sections: Array<[string, string[]]> = [
    ['创建', ['box', 'sphere', 'cylinder', 'cone', 'wedge', 'screw', 'sdf', 'import_brep', 'import_step']],
    ['变换', ['translate', 'rotate_euler', 'scale', 'scale3d', 'place']],
    ['阵列', ['pattern']],
    ['布尔', ['union', 'subtract', 'intersect']],
    ['拉伸', ['extrude']],
    ['滚花', ['knurl']],
    ['倒角', ['chamfer']],
    ['结构（不消费成员）', ['compound']],
    ['几何查询', ['faceNormal', 'bboxCenter', 'bboxMin', 'bboxMax']],
    ['截面测量', ['sections', 'profileFromRings', 'sectionsToJson', 'compareSections']],
    ['资产', ['asset']],
    ['查询方法（mesh/query）', []],
  ]

  let first = true
  for (const [title, callees] of sections) {
    if (!first) lines.push(``)
    first = false
    lines.push(`  // ── ${title} ──`)
    for (const c of callees) {
      lines.push(genEntry(c, API_ENTRIES[c]))
    }
    if (title === '查询方法（mesh/query）') {
      lines.push(...QUERY_METHODS)
    }
  }

  lines.push(`}`)
  lines.push(``)

  // ── role 词汇表（2.10）：从 DUAL_OP_META.naming 收集，供 AI/用户引用 face role ──
  lines.push(`/**`)
  lines.push(` * Topology identity role vocabulary per op (plan §4.2, Phase 2.10).`)
  lines.push(` *`)
  lines.push(` * Generated from each op's \`naming\` provenance declaration (\`DUAL_OP_META\`).`)
  lines.push(` * \`vocab\` lists the serialized \`RoleName\` forms the op assigns to faces it`)
  lines.push(` * **creates**; inherited faces keep their originating op's role. Changing a`)
  lines.push(` * vocabulary is a breaking change to \`.faijs\` scripts (versioned contract).`)
  lines.push(` */`)
  lines.push(`export interface CadRoleVocab {`)
  lines.push(`  op: string`)
  lines.push(`  kind: 'kernel' | 'construct' | 'identity' | 'replicate' | 'subdivide' | 'unmodeled'`)
  lines.push(`  reason?: string`)
  lines.push(`  vocab: readonly string[]`)
  lines.push(`  note?: string`)
  lines.push(`}`)
  lines.push(``)
  lines.push(`/**`)
  lines.push(` * Per-op face-role vocabulary, in op order (read-only contract; see \`CadRoleVocab\`).`)
  lines.push(` *`)
  lines.push(` * Generated from \`collectRoleVocab()\` — mirrors each op's \`DUAL_OP_META.naming\``)
  lines.push(` * declaration. Consumers (AI/UI) use it to interpret \`RoleName\` faces.`)
  lines.push(` */`)
  lines.push(`export const CAD_ROLE_VOCAB: readonly CadRoleVocab[] = [`)
  for (const e of collectRoleVocab()) {
    const parts = [
      `op: '${e.op}'`,
      `kind: '${e.kind}' as CadRoleVocab['kind']`,
      e.reason !== undefined ? `reason: ${JSON.stringify(e.reason)}` : '',
      `vocab: [${e.vocab.map((v) => `'${v}'`).join(', ')}]`,
      e.note !== undefined ? `note: ${JSON.stringify(e.note)}` : '',
    ].filter(Boolean)
    lines.push(`  { ${parts.join(', ')} },`)
  }
  lines.push(`]`)
  const missing = ORDER.filter((c) => !API_ENTRIES[c])
  if (missing.length > 0) {
    throw new Error(`[gen-api-dts] API_ENTRIES missing: ${missing.join(', ')}`)
  }

  return lines.join('\n')
}

// ── 主入口 ──

export { generate, outputPath }

// 仅直接执行时写文件（被 api-dts-sync.test.ts import 时不触发副作用）
const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const content = generate()
  writeFileSync(outputPath, content, 'utf-8')
  console.log(`[gen-api-dts] Generated ${outputPath}`)
  console.log(`[gen-api-dts] ${content.split('\n').length} lines`)
}
