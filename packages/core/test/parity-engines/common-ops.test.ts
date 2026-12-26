/**
 * @vitest-environment node
 *
 * P2-2 L2 双引擎对拍：cad 命名空间 common 几何 op（OCCT ↔ smlib）。
 *
 * 判据不是「两边都不报错」，而是同一段脚本在两个干净独立 runtime 上的
 * volume / area / centroid / tight bbox / nSolids / nFaces / nEdges / isValid 全量对拍；
 * 每例参数刻意取非对称值（避免轴对称掩盖方向错误）。
 *
 * 已知内核表示差异必须在用例 allowed 里逐项声明「OCCT 值 / smlib 值 / 原因」，
 * 不允许用放宽容差掩盖；新增未声明差异会直接变红。
 *
 * 覆盖范围（2026-12-25 统一变换 API 后：41 例，涉及 42 个 common cad op）：
 * 基础体 box/cylinder/cone/sphere/torus/wedge/makeBaseBox；布尔 union/subtract/intersect/cut/fuse；
 * 修饰 fillet/shell/drill/pocket/boss；阵列 linearPattern/circularPattern/gridPattern/rectangularPattern/pattern；
 * 变换 translate/rotate/scale/place/applyMatrix/mirror/mirrorJoin/alignTo/clone/compound；
 * 扫描 extrude/revolve/loft/sweep；分割 splitByPlane。所有 op 均以 CAD_KERNEL_MAP 的 `common` 标签为准校验。
 *
 * 硬规则：所有 deprecated API 一律不进入本对拍矩阵（`defineOp.deprecated` 或
 * `DEPRECATED_OP_NAMES` 命中即失败）。当前排除其它已 deprecated 名；
 * `translate` 与统一 `scale` 是正式 API，参与对拍。`copy`/`fai_drill` 等旧名仍由
 * `clone`/`drill` 等正式入口承担。
 */

import { describe, expect, it } from 'vitest'
import { CAD_KERNEL_MAP, cadKernelOf } from '../../src/api/cad-kernel-map'
import { COMMON_EXCLUSIONS, COMMON_EXCLUSION_REASONS, type CommonExclusionCategory } from './common-exclusions'
import { QUERY_COVERED_OPS } from './query-covered-ops'
import { dualOpMetaOf } from '../../src/define-op'
import { isDeprecatedOpName } from '../../src/deprecated-op-names'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import {
  parityTolerance,
  runScriptOnEngine,
  vdistance,
  type AllowedFieldDifference,
  type EngineMetrics,
  type ParityCountField,
} from '../support/engine-parity'
import { NON_ORIGIN_SHIFT } from '../support/geometry-oracle'

interface ParityCase {
  id: string
  /** 该脚本实际触达的 common cad op（用于对 CAD_KERNEL_MAP 做覆盖台账校验）。 */
  ops: readonly string[]
  script: string
  allowed?: readonly AllowedFieldDifference[]
}

const PROFILE_RECT = `let sec = { segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 6 },
  { kind: 'line', x1: 10, y1: 6, x2: 0, y2: 6 },
  { kind: 'line', x1: 0, y1: 6, x2: 0, y2: 0 }
] }
let f = cad.profile({ contours: [sec], plane: 'XY' })
`
const PROFILE_REVOLVE = `let sec = { segments: [
  { kind: 'line', x1: 2, y1: 0, x2: 6, y2: 0 },
  { kind: 'line', x1: 6, y1: 0, x2: 6, y2: 4 },
  { kind: 'line', x1: 6, y1: 4, x2: 2, y2: 4 },
  { kind: 'line', x1: 2, y1: 4, x2: 2, y2: 0 }
] }
let f = cad.profile({ contours: [sec], plane: 'XY' })
`
const SQ_A = `cad.wire([[-4,-3,0],[4,-3,0],[4,3,0],[-4,3,0]], { closed: true })`
const SQ_B = `cad.wire([[-6,-4,8],[6,-4,8],[6,4,8],[-6,4,8]], { closed: true })`

const CASES: readonly ParityCase[] = [
  {
    id: 'box 非对称 + 远离原点平移',
    ops: ['box', 'place'],
    script: `let a = cad.box(10, 20, 30, { pnt: [${NON_ORIGIN_SHIFT.x}, ${NON_ORIGIN_SHIFT.y}, ${NON_ORIGIN_SHIFT.z}] })\nlet part = cad.place(a, { position: [1,2,3] })\npart.keep()`,
  },
  {
    id: 'cylinder',
    ops: ['cylinder'],
    script: 'let part = cad.cylinder({ radius: 4, height: 9, pnt: [0,0,0] })\npart.keep()',
  },
  {
    id: 'cone 非对称半径',
    ops: ['cone'],
    script: 'let part = cad.cone(5, 2, 10, { pnt: [1,2,3] })\npart.keep()',
  },
  {
    id: 'sphere',
    ops: ['sphere'],
    script: 'let part = cad.sphere({ radius: 3 })\npart.keep()',
    allowed: [
      {
        field: 'nEdges',
        occt: 3,
        smlib: 1,
        reason: '球面接缝/极点退化边表示差异：OCCT 球面带接缝与极点退化边(3 条)，smlib 解析球 1 条；体积/面积/质心一致',
      },
    ],
  },
  {
    id: 'torus',
    ops: ['torus'],
    script: 'let part = cad.torus(20, 5)\npart.keep()',
  },
  {
    id: 'wedge',
    ops: ['wedge'],
    script: 'let part = cad.wedge({ width: 20, height: 10, angleDeg: 30, length: 15 })\npart.keep()',
  },
  {
    id: 'union 重叠体',
    ops: ['union'],
    script: [
      'let a = cad.box(20, 10, 10)',
      'let b = cad.box(8, 30, 10, { pnt: [6, -5, 0] })',
      'let part = cad.union(a, b)',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nFaces',
        occt: 22,
        smlib: 14,
        reason: 'union 后共面分割片：OCCT 未 unify 保留分割面(22)，smlib 自动合并共面片(14)；体积/面积/质心/bbox 一致',
      },
      {
        field: 'nEdges',
        occt: 44,
        smlib: 36,
        reason: '随 union 面分割数差异产生的边计数差（44 vs 36），几何度量一致',
      },
    ],
  },
  {
    id: 'subtract U 形缺口',
    ops: ['subtract'],
    script: [
      'let a = cad.box(20, 10, 10)',
      'let b = cad.box(8, 30, 10, { pnt: [6, -5, 0] })',
      'let part = cad.subtract(a, b)',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nSolids',
        occt: 2,
        smlib: 1,
        reason: '该切法把盒子分成 2 个不相连体：OCCT 返回含 2 solid 的 COMPOUND，smlib 以单个 solid 容器承载；体积/面积/质心/bbox 一致',
      },
    ],
  },
  {
    id: 'intersect 重叠体',
    ops: ['intersect'],
    script: [
      'let a = cad.box(20, 10, 10)',
      'let b = cad.box(8, 30, 10, { pnt: [6, -5, 0] })',
      'let part = cad.intersect(a, b)',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'fillet 顶面四条边',
    ops: ['fillet'],
    script: [
      'let a = cad.box(20, 10, 10)',
      "let part = cad.fillet(a, { radius: 1, edges: '>Z' })",
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'shell 顶面开口',
    ops: ['shell'],
    script: [
      'let a = cad.box(20, 10, 10)',
      "let part = cad.shell(a, { thickness: 1, openFaces: '>Z' })",
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'linearPattern 3×12',
    ops: ['linearPattern'],
    script: [
      'let a = cad.box(4, 6, 8)',
      'let part = cad.linearPattern(a, [1,0,0], 3, 12)',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nSolids',
        occt: 3,
        smlib: 1,
        reason: '线性阵列 3 个互不相交副本：OCCT 返回 3-solid COMPOUND，smlib fuseAll 返回单个 solid 容器；体积 = 3×192、面/边计数一致',
      },
    ],
  },
  {
    id: 'circularPattern 4×90°',
    ops: ['circularPattern'],
    script: [
      'let a = cad.box(4, 6, 8, { pnt: [10,0,0] })',
      'let part = cad.circularPattern(a, [0,0,1], 4, DEGREE(90))',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nSolids',
        occt: 4,
        smlib: 1,
        reason: '环形阵列 4 个互不相交副本：OCCT 返回 4-solid COMPOUND，smlib fuseAll 返回单个 solid 容器；体积/质心/面边计数一致',
      },
    ],
  },
  {
    id: 'gridPattern 2×2',
    ops: ['gridPattern'],
    script: [
      'let a = cad.box(4, 6, 8)',
      'let part = cad.gridPattern(a, [1,0,0], [0,1,0], 2, 2, 12, 10)',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'mirror 非原点平面',
    ops: ['mirror'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [2,3,4] })',
      'let part = cad.mirror(a, { normal: [1,0,0] })',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'mirrorJoin 对称合并',
    ops: ['mirrorJoin'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [6,3,4] })',
      'let part = cad.mirrorJoin(a, { normal: [1,0,0] })',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nSolids',
        occt: 2,
        smlib: 1,
        reason: '镜像后两块不相交：OCCT 2-solid COMPOUND，smlib 单 solid 容器；体积/面积/质心/bbox 一致',
      },
    ],
  },
  {
    id: 'translate 纯平移',
    ops: ['box', 'translate'],
    script: `let a = cad.box(10, 20, 30, { pnt: [${NON_ORIGIN_SHIFT.x}, ${NON_ORIGIN_SHIFT.y}, ${NON_ORIGIN_SHIFT.z}] })\nlet part = cad.translate(a, [1,2,3])\npart.keep()`,
  },
  {
    id: 'scale 等比 + center',
    ops: ['box', 'scale'],
    script: 'let a = cad.box(8, 12, 10, { pnt: [1,2,3] })\nlet part = cad.scale(a, 2, { center: [1,0,0] })\npart.keep()',
  },
  {
    id: 'scale 三轴向量',
    ops: ['box', 'scale'],
    script: 'let a = cad.box(8, 12, 10, { pnt: [1,2,3] })\nlet part = cad.scale(a, [2, 1.5, 0.5])\npart.keep()',
  },
  {
    id: 'rotate 非直角',
    ops: ['rotate'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [1,2,3] })',
      'let part = cad.rotate(a, 0.6, { axis: [0,0,1] })',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'applyMatrix 非原点中心等比缩放',
    ops: ['applyMatrix', 'box'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [1,2,3] })',
      'let part = cad.applyMatrix(a, [[2,0,0,-1],[0,2,0,0],[0,0,2,0],[0,0,0,1]])',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'applyMatrix 各向异性三轴缩放',
    ops: ['applyMatrix', 'box'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [1,2,3] })',
      'let part = cad.applyMatrix(a, [[2,0,0,0],[0,1.5,0,0],[0,0,0.5,0],[0,0,0,1]])',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'drill 非 +Z 轴横孔',
    ops: ['drill'],
    script: [
      'let a = cad.box(20, 15, 10)',
      'let part = cad.drill(a, { at: [6, 8, 0], radius: 2, axis: [1,0,0], depth: 10 })',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'pocket 矩形袋',
    ops: ['pocket', 'box', 'wire'],
    script: [
      'let b = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })',
      'let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })',
      'let part = cad.pocket(b, { profile: w, depth: 3 })',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'extrude 矩形轮廓',
    ops: ['extrude', 'profile'],
    script: `${PROFILE_RECT}let part = cad.extrude(f, 6)\npart.keep()`,
  },
  {
    id: 'revolve 半圈',
    ops: ['revolve', 'profile'],
    script: `${PROFILE_REVOLVE}let part = cad.revolve(f, { axis: [1,0,0], at: [0,0,0], angle: Math.PI })\npart.keep()`,
  },
  {
    id: 'loft 两截面',
    ops: ['loft'],
    script: `let s0 = ${SQ_A}\nlet s1 = ${SQ_B}\nlet part = cad.loft([s0, s1])\npart.keep()`,
  },
  {
    id: 'sweep 直线路径',
    ops: ['sweep', 'createSketch', 'wireFromEdges', 'edge'],
    script: [
      "let s = cad.createSketch({ shapes:[{kind:'rect', cx:0, cy:0, w:4, d:4}], constraints:[], plane:'XY' })",
      'let sp = cad.wireFromEdges([cad.edge([0,0,0],[0,0,12])])',
      'let part = cad.sweep(s, sp)',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'splitByPlane 非中心平面',
    ops: ['splitByPlane'],
    script: [
      'let a = cad.box(20, 10, 10, { pnt: [0,0,0] })',
      'let r = cad.splitByPlane(a, { origin: [8,0,0], direction: [1,0,0] })',
      'let part = r.positive',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'alignTo 三轴 min 归零',
    ops: ['alignTo', 'box'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [1,2,3] })',
      "let part = cad.alignTo(a, { x: ['min', 0], y: ['min', 0], z: ['min', 0] })",
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'applyMatrix 绕 Z 90° 齐次矩阵',
    ops: ['applyMatrix', 'box'],
    script: [
      'let a = cad.box(10, 10, 10)',
      'let part = cad.applyMatrix(a, [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'boss 顶面矩形凸台',
    ops: ['boss', 'box', 'wire'],
    script: [
      'let b = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })',
      'let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })',
      'let part = cad.boss(b, { profile: w, height: 3 })',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'clone 深拷贝',
    ops: ['clone', 'box'],
    script: [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.clone(a)',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'cut 同义切除',
    ops: ['cut', 'box'],
    script: [
      'let a = cad.box(20, 10, 10)',
      'let b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })',
      'let part = cad.cut(a, b)',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'fuse 相邻盒融合',
    ops: ['fuse', 'box'],
    script: [
      'let a = cad.box(20, 10, 10)',
      'let b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })',
      'let part = cad.fuse(a, b)',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nFaces',
        occt: 10,
        smlib: 6,
        reason: 'fuse 相邻盒共面分割片：OCCT 保留两侧接缝面(10)，smlib 合并共面为 20×10×10 整盒(6)；体积/面积/质心/bbox 一致',
      },
      {
        field: 'nEdges',
        occt: 20,
        smlib: 12,
        reason: '随共面合并产生的边计数差(20 vs 12)，几何度量一致',
      },
    ],
  },
  {
    id: 'makeBaseBox 基础盒',
    ops: ['makeBaseBox'],
    script: 'let part = cad.makeBaseBox(20, 10, 5)\npart.keep()',
  },
  {
    id: 'pattern 统一入口线性 3×12',
    ops: ['pattern', 'box'],
    script: [
      'let a = cad.box(4, 6, 8)',
      'let part = cad.pattern(a, { mode: "linear", dir: [1,0,0], count: 3, spacing: 12 })',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nSolids',
        occt: 3,
        smlib: 1,
        reason: 'pattern 线性 3 个互不相交副本：OCCT 返回 3-solid COMPOUND，smlib 返回单个 solid 容器；体积/面积/面边计数一致',
      },
    ],
  },
  {
    id: 'rectangularPattern 2×2',
    ops: ['rectangularPattern', 'box'],
    script: [
      'let a = cad.box(4, 6, 8)',
      'let part = cad.rectangularPattern(a, { xDir: [1,0,0], xCount: 2, xSpacing: 12, yDir: [0,1,0], yCount: 2, ySpacing: 10 })',
      'part.keep()',
    ].join('\n'),
    allowed: [
      {
        field: 'nSolids',
        occt: 4,
        smlib: 1,
        reason: 'rectangularPattern 2×2 互不相交副本：OCCT 返回 4-solid COMPOUND，smlib 返回单个 solid 容器；体积/面积/质心/面边计数一致',
      },
    ],
  },
  {
    id: 'place 四元数绕 Y 旋转 + 平移',
    ops: ['place', 'box'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [1,2,3] })',
      'let part = cad.place(a, { rotation: [0, Math.sin(0.3), 0, Math.cos(0.3)], position: [1,2,3] })',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'place 单位四元数平移',
    ops: ['place', 'box'],
    script: [
      'let a = cad.box(8, 12, 10, { pnt: [-4,-6,-5] })',
      'let part = cad.place(a, { rotation: [0,0,0,1], position: [1,2,3] })',
      'part.keep()',
    ].join('\n'),
  },
  {
    id: 'compound 两分离体组合',
    ops: ['compound', 'box'],
    script: [
      'let a = cad.box(10, 10, 10)',
      'let b = cad.box(10, 10, 10, { pnt: [20,0,0] })',
      'let part = cad.compound([a, b])',
      'part.keep()',
    ].join('\n'),
  },
  ]

function allowedFor(c: ParityCase, field: ParityCountField): AllowedFieldDifference | undefined {
  return c.allowed?.find((d) => d.field === field)
}

function assertCount(field: ParityCountField, occt: EngineMetrics, smlib: EngineMetrics, allowed?: AllowedFieldDifference): void {
  if (allowed) {
    expect(occt[field], `${allowed.field} occt 固定差异值`).toBe(allowed.occt)
    expect(smlib[field], `${allowed.field} smlib 固定差异值`).toBe(allowed.smlib)
    return
  }
  expect(smlib[field], `${field}（未声明差异；如属真实表示差异请在 allowed 写明原因）`).toBe(occt[field])
}

const COVERED_OPS = [...new Set(CASES.flatMap((c) => c.ops))].sort()
const cadNamespace = createApiNamespaceWithEditorOps() as Record<string, unknown>

describe('P2-2 常见几何 op 覆盖台账（以 CAD_KERNEL_MAP 为单一事实源）', () => {
  it('所有被对拍脚本触达的 op 均标记为 common（partial 另见 partial-ops.test.ts）', () => {
    for (const op of [...COVERED_OPS, ...QUERY_COVERED_OPS]) {
      const entry = cadKernelOf(op)
      expect(entry, `cad.${op} 不在 CAD_KERNEL_MAP`).toBeDefined()
      expect(entry!.kernel, `cad.${op} 应为 common 才能进入双引擎对拍`).toBe('common')
    }
    expect(COVERED_OPS.length).toBeGreaterThanOrEqual(40)
    expect(QUERY_COVERED_OPS.length).toBe(47)
    // 两份对拍覆盖集互不相交（实体几何对拍 vs query/measurement 标量对拍）。
    expect(QUERY_COVERED_OPS.filter((op) => (COVERED_OPS as readonly string[]).includes(op))).toEqual([])
  })

  it('deprecated API 一律不进入双引擎对拍', () => {
    const deprecatedCovered = COVERED_OPS.filter((op) => {
      if (isDeprecatedOpName(op)) return true
      const fn = cadNamespace[op]
      return typeof fn === 'function' && dualOpMetaOf(fn)?.deprecated !== undefined
    })
    expect(deprecatedCovered, '以下 deprecated op 不应出现在 common 对拍矩阵中').toEqual([])
  })

  it('common 成员全集 = 实体几何对拍覆盖 ∪ 显式分类排除（不重、不漏、无过期项）', () => {
    const commonMembers = Object.entries(CAD_KERNEL_MAP)
      .filter(([, entry]) => entry.kernel === 'common')
      .map(([name]) => name)
      .sort()
    const geometryCovered = new Set<string>(COVERED_OPS)
    const queryCovered = new Set<string>(QUERY_COVERED_OPS)
    const excluded = new Set<string>()
    for (const [category, names] of Object.entries(COMMON_EXCLUSIONS) as Array<[CommonExclusionCategory, readonly string[]]>) {
      expect(COMMON_EXCLUSION_REASONS[category], `类别 ${category} 缺少口径说明`).toBeTruthy()
      expect(names.length, `类别 ${category} 不应为空（空类别应删除）`).toBeGreaterThan(0)
      for (const name of names) {
        expect(commonMembers, `排除项 cad.${name} 不在 common 成员中（过期分类）`).toContain(name)
        expect(excluded.has(name), `cad.${name} 被重复分类`).toBe(false)
        expect(geometryCovered.has(name), `cad.${name} 同时出现在几何对拍与排除台账`).toBe(false)
        expect(queryCovered.has(name), `cad.${name} 同时出现在标量对拍与排除台账`).toBe(false)
        excluded.add(name)
      }
    }
    const partition = [...geometryCovered, ...queryCovered, ...excluded].sort()
    expect(partition).toEqual(commonMembers)
    // 实体几何对拍 42 个 + query/measurement 标量对拍 47 个；其余逐名分类（不再有 query/measurement 排除类）。
    expect(geometryCovered.size).toBe(42)
    expect(queryCovered.size).toBe(47)
    expect(excluded.size).toBe(commonMembers.length - geometryCovered.size - queryCovered.size)
  })

  it('全部 common 成员已对拍或显式分类（无遗漏）', () => {
    const commonMembers = Object.entries(CAD_KERNEL_MAP)
      .filter(([, entry]) => entry.kernel === 'common')
      .map(([name]) => name)
    const covered = new Set<string>([...COVERED_OPS, ...QUERY_COVERED_OPS])
    const excluded = new Set(Object.values(COMMON_EXCLUSIONS).flat())
    const unclassified = commonMembers.filter((n) => !covered.has(n) && !excluded.has(n))
    expect(unclassified, '以下 common 成员尚未对拍也未分类').toEqual([])
  })
})

describe('P2-2 双引擎 common op 对拍矩阵（OCCT ↔ smlib）', () => {
  for (const c of CASES) {
    it(c.id, async () => {
      const occt = await runScriptOnEngine('occt', c.script)
      expect(occt.ok, `occt 执行失败：${occt.ok ? '' : `${occt.callee}: ${occt.message}`}`).toBe(true)
      if (!occt.ok) return
      const smlib = await runScriptOnEngine('smlib', c.script)
      expect(smlib.ok, `smlib 执行失败：${smlib.ok ? '' : `${smlib.callee}: ${smlib.code ?? ''} ${smlib.message}`}`).toBe(true)
      if (!smlib.ok) return

      const o = occt.metrics
      const s = smlib.metrics
      const tol = parityTolerance(o)

      expect(o.isValid, 'occt isValid').toBe(true)
      expect(s.isValid, 'smlib isValid').toBe(true)

      const volumeRel = Math.abs(s.volume - o.volume) / Math.max(Math.abs(o.volume), 1)
      expect(volumeRel, `体积 occt=${o.volume} smlib=${s.volume}`).toBeLessThanOrEqual(tol.volumeRel)

      const areaRel = Math.abs(s.area - o.area) / Math.max(Math.abs(o.area), 1)
      expect(areaRel, `面积 occt=${o.area} smlib=${s.area}`).toBeLessThanOrEqual(tol.areaRel)

      const centroidErr = vdistance(s.centroid, o.centroid)
      expect(
        centroidErr,
        `质心 occt=(${o.centroid.x},${o.centroid.y},${o.centroid.z}) smlib=(${s.centroid.x},${s.centroid.y},${s.centroid.z})`,
      ).toBeLessThanOrEqual(tol.centroidAbs)

      for (const axis of ['x', 'y', 'z'] as const) {
        expect(Math.abs(s.bboxMin[axis] - o.bboxMin[axis]), `bboxMin.${axis}`).toBeLessThanOrEqual(tol.bboxAbs)
        expect(Math.abs(s.bboxMax[axis] - o.bboxMax[axis]), `bboxMax.${axis}`).toBeLessThanOrEqual(tol.bboxAbs)
        expect(Math.abs(s.dims[axis] - o.dims[axis]), `dims.${axis}`).toBeLessThanOrEqual(tol.bboxAbs)
      }

      for (const field of ['nSolids', 'nFaces', 'nEdges'] as const) {
        assertCount(field, o, s, allowedFor(c, field))
      }
    })
  }
})