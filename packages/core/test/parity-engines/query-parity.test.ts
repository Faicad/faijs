/**
 * @vitest-environment node
 *
 * P2-2 L3 双引擎对拍：cad 命名空间 query / measurement 的 47 个 common 成员（OCCT ↔ smlib，标量级）。
 *
 * 为什么单开一份：`common-ops.test.ts` 的矩阵比的是**实体几何指标**（volume / area / centroid /
 * bbox / 拓扑计数）；这 47 个成员返回标量、坐标、包围盒、报告或纯数据（不进 `brepSolids`），
 * 走 `runScriptOnEngine(engine, script, null)` 读脚本里 `v` 的叶子值（`values.v`）逐项比对。
 *
 * 三类结论，逐项显式声明（不允许用放宽容差掩盖）：
 * 1. **对拍一致**：两边都在容差内（数字 `abs/rel 1e-9`；结构对象按字段逐级比）。
 * 2. **表示差异**：同一几何事实，列表顺序 / 序号枚举序 / 附带字段不同 → 归一化后比多重集或结构，
 *    同时把「哪一边多什么、哪个值不同」钉成固定断言（如 faceDetails 的 `params`、ordinal 型
 *    faceNormal / edgeRef / faceRef）。
 * 3. **引擎能力差异**：smlib 显式拒绝（`E_BREP_UNSUPPORTED ... requires kernel occt`）或在
 *    smlib 适配器缺口处失败（见各行 reason）→ 断言 occt 正例值 + smlib 的明确失败码/消息，
 *    防止「静默返回错值」或行为漂移。
 */

import { describe, expect, it } from 'vitest'
import { runScriptOnEngine, type EngineRunResult } from '../support/engine-parity'
import { QUERY_COVERED_OPS } from './query-covered-ops'
import { exportTopoKey } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'

type ScalarRun = EngineRunResult<false>
interface Pair {
  o: ScalarRun
  s: ScalarRun
}

interface QueryCase {
  id: string
  /** 本用例触达的 common cad op（用于 `common-ops.test.ts` 的覆盖台账）。 */
  ops: readonly string[]
  script: string
  /** 断言 occt ↔ smlib 运行结果（`v` 为脚本里 `let v = ...` 的叶子值）。 */
  check: (p: Pair) => void | Promise<void>
}

const BOX = 'let a = cad.box(20, 10, 10)'
const box = (expr: string): string => `${BOX}\nlet v = ${expr}`

function okValue(r: ScalarRun, engine: string): unknown {
  expect(
    r.ok,
    `${engine} 执行失败：${r.ok ? '' : `${r.callee}: ${r.code ?? ''} ${r.message}`}`,
  ).toBe(true)
  return r.ok ? r.values.v : undefined
}

function valuesOf(r: ScalarRun, engine: string): Record<string, unknown> {
  expect(
    r.ok,
    `${engine} 执行失败：${r.ok ? '' : `${r.callee}: ${r.code ?? ''} ${r.message}`}`,
  ).toBe(true)
  return r.ok ? r.values : {}
}

function bothValues(p: Pair): { o: unknown; s: unknown } {
  return { o: okValue(p.o, 'occt'), s: okValue(p.s, 'smlib') }
}

/** 断言单个数值在容差内。 */
function expectNumber(value: unknown, expected: number, abs = 1e-6): void {
  expect(typeof value, `应为 number（实际 ${JSON.stringify(value)}）`).toBe('number')
  const v = value as number
  expect(Math.abs(v - expected), `${v} 期望≈${expected}（abs ${abs}）`).toBeLessThanOrEqual(Math.max(abs, 1e-9 * Math.abs(expected)))
}

function failOf(r: ScalarRun): { callee: string; code?: string; message: string } {
  expect(r.ok, '预期该引擎显式失败，但执行成功').toBe(false)
  return r.ok ? { callee: '', message: '' } : r
}

// ── 通用比较工具 ────────────────────────────────────────────────────────────

interface DeepOpts {
  abs: number
  rel: number
  ignoreKeys: ReadonlySet<string>
}

function collectDiffs(a: unknown, b: unknown, path: string, out: string[], opt: DeepOpts): void {
  if (a === b) return
  if (typeof a === 'number' && typeof b === 'number') {
    const tol = Math.max(opt.abs, opt.rel * Math.max(Math.abs(a), Math.abs(b)))
    if (!(Math.abs(a - b) <= tol)) out.push(`${path}: occt=${a} smlib=${b}`)
    return
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    out.push(`${path}: occt=${JSON.stringify(a)} smlib=${JSON.stringify(b)}`)
    return
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      out.push(`${path}: 容器类型不一致（occt=${Array.isArray(a) ? 'array' : typeof a} smlib=${Array.isArray(b) ? 'array' : typeof b}）`)
      return
    }
    if (a.length !== b.length) {
      out.push(`${path}: 长度 occt=${a.length} smlib=${b.length}`)
      return
    }
    for (let i = 0; i < a.length; i++) collectDiffs(a[i], b[i], `${path}[${i}]`, out, opt)
    return
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)])
  for (const k of keys) {
    if (opt.ignoreKeys.has(k)) continue
    if (!(k in ao)) { out.push(`${path}.${k}: 仅 smlib 有该字段（${JSON.stringify(bo[k])}）`); continue }
    if (!(k in bo)) { out.push(`${path}.${k}: 仅 occt 有该字段（${JSON.stringify(ao[k])}）`); continue }
    collectDiffs(ao[k], bo[k], `${path}.${k}`, out, opt)
  }
}

/** 断言两个结构按字段逐级一致（数字按 abs/rel 容差；数组按顺序）。 */
function expectParity(
  o: unknown,
  s: unknown,
  opts?: { abs?: number; rel?: number; ignoreKeys?: readonly string[] },
): void {
  const out: string[] = []
  collectDiffs(o, s, '$', out, {
    abs: opts?.abs ?? 1e-9,
    rel: opts?.rel ?? 1e-9,
    ignoreKeys: new Set(opts?.ignoreKeys ?? []),
  })
  const dump = (v: unknown): string => {
    try { return JSON.stringify(v)?.slice(0, 1200) ?? String(v) } catch { return String(v) }
  }
  expect(out, `occt ↔ smlib 差异：\n${out.join('\n')}\nocct=${dump(o)}\nsmlib=${dump(s)}`).toEqual([])
}

function expectNumParity(o: unknown, s: unknown, expected?: number, rel = 1e-9, abs = 1e-9): void {
  expect(typeof o, 'occt 结果应为 number').toBe('number')
  expect(typeof s, 'smlib 结果应为 number').toBe('number')
  const a = o as number
  const b = s as number
  expect(Math.abs(a - b), `occt=${a} smlib=${b}`).toBeLessThanOrEqual(Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b))))
  if (expected !== undefined) {
    expect(Math.abs(a - expected), `occt=${a} 期望≈${expected}`).toBeLessThanOrEqual(Math.max(abs, rel * Math.max(Math.abs(expected), 1)))
    expect(Math.abs(b - expected), `smlib=${b} 期望≈${expected}`).toBeLessThanOrEqual(Math.max(abs, rel * Math.max(Math.abs(expected), 1)))
  }
}

function near(a: number, b: number, abs = 1e-6): boolean {
  return Math.abs(a - b) <= abs
}

/** 去掉指定键（递归），用于剥离跨引擎不可比的 hash 等字段。 */
function stripKeys<T>(v: T, keys: ReadonlySet<string>): T {
  if (Array.isArray(v)) return v.map((x) => stripKeys(x, keys)) as unknown as T
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!keys.has(k)) out[k] = stripKeys(x, keys)
    }
    return out as T
  }
  return v
}

// ── 归一化器（列表 / 序号型结果） ──────────────────────────────────────────

const vkey = (v: unknown): string => (Array.isArray(v) ? v.map((n) => Number(n).toFixed(3)).join(',') : JSON.stringify(v))

function normalizeFaceDetails(v: unknown): Array<Record<string, unknown>> {
  const arr = v as Array<Record<string, unknown>>
  return arr
    .map((f) => ({ surfaceType: f.surfaceType, area: f.area, normal: f.normal }))
    .sort((a, b) => `${a.surfaceType}|${(a.area as number).toFixed(3)}|${vkey(a.normal)}`.localeCompare(`${b.surfaceType}|${(b.area as number).toFixed(3)}|${vkey(b.normal)}`))
}

function normalizeEdgeDetails(v: unknown): Array<Record<string, unknown>> {
  const arr = v as Array<Record<string, unknown>>
  return arr
    .map((e) => {
      const p1 = e.p1 as number[]
      const p2 = e.p2 as number[]
      return {
        curveKind: e.curveKind,
        length: (e.b as number) - (e.a as number),
        ends: [vkey(p1), vkey(p2)].sort(),
      }
    })
    .sort((a, b) => `${a.curveKind}|${(a.length as number).toFixed(3)}|${(a.ends as string[]).join(';')}`.localeCompare(`${b.curveKind}|${(b.length as number).toFixed(3)}|${(b.ends as string[]).join(';')}`))
}

function normalizeValidateSolid(v: unknown): Record<string, unknown> {
  const o = v as Record<string, unknown>
  const { tolerances: _t, open_edges: _o, free_edges: _f, topology: _topo, ...rest } = o
  return rest
}

function normalizeExplain(v: unknown): Record<string, unknown> {
  const stripped = stripKeys(v as Record<string, unknown>, new Set(['hash']))
  const selected = stripped.selected as Array<Record<string, unknown>>
  stripped.selected = [...selected].sort((a, b) => `${vkey(a.center)}|${vkey(a.direction)}`.localeCompare(`${vkey(b.center)}|${vkey(b.direction)}`))
  return stripped
}

// ── 用例表（47 个 query / measurement common 成员） ─────────────────────────

const sectionOf = (p: Pair): { o: Record<string, unknown>; s: Record<string, unknown> } => {
  const { o, s } = bothValues(p)
  return { o: o as Record<string, unknown>, s: s as Record<string, unknown> }
}
const level0 = (set: Record<string, unknown>): Record<string, unknown> => (set.levels as Array<Record<string, unknown>>)[0]!

const EDGE_ON_HOST = [
  'let w = cad.wire([[-10,-10,0],[10,-10,0],[10,10,0],[-10,10,0]], { closed: true })',
  'let host = cad.faceFromWire(w)',
  'let e = cad.edge([0,-5,0],[10,-5,0])',
  'let out = cad.edgeOn(host, e, { samples: 4 })',
  'let v = cad.length(out)',
].join('\n')

const FACE_ON_HOST = [
  'let w = cad.wire([[-10,-10,0],[10,-10,0],[10,10,0],[-10,10,0]], { closed: true })',
  'let host = cad.faceFromWire(w)',
  'let w2 = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })',
  'let inner = cad.faceFromWire(w2)',
  'let out = cad.faceOn(host, inner, { samples: 4 })',
  'let v = cad.area(out)',
].join('\n')

const CASES: readonly QueryCase[] = [
  {
    id: 'area',
    ops: ['area'],
    script: box('cad.area(a)'),
    check: (p) => expectNumParity(bothValues(p).o, bothValues(p).s, 1000),
  },
  {
    id: 'length',
    ops: ['length'],
    script: box('cad.length(a)'),
    check: (p) => expectNumParity(bothValues(p).o, bothValues(p).s, 160),
  },
  {
    id: 'volume',
    ops: ['volume'],
    script: box('cad.volume(a)'),
    check: (p) => expectNumParity(bothValues(p).o, bothValues(p).s, 2000),
  },
  {
    id: 'centerOfMass',
    ops: ['centerOfMass'],
    script: box('cad.centerOfMass(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-9 })
      expectParity(o, { x: 10, y: 5, z: 5 }, { abs: 1e-9 })
    },
  },
  {
    id: 'volumeCenterOfMass',
    ops: ['volumeCenterOfMass'],
    script: box('cad.volumeCenterOfMass(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-9 })
      expectParity(o, [10, 5, 5], { abs: 1e-9 })
    },
  },
  {
    id: 'bounds3D',
    ops: ['bounds3D'],
    script: box('cad.bounds3D(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-9 })
      expectParity(o, { min: [0, 0, 0], max: [20, 10, 10] }, { abs: 1e-9 })
    },
  },
  {
    id: 'bboxCenter',
    ops: ['bboxCenter'],
    script: box('cad.bboxCenter(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-9 })
      expectParity(o, [10, 5, 5], { abs: 1e-9 })
    },
  },
  {
    id: 'bboxMin',
    ops: ['bboxMin'],
    script: box('cad.bboxMin(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-9 })
      expectParity(o, [0, 0, 0], { abs: 1e-9 })
    },
  },
  {
    id: 'bboxMax',
    ops: ['bboxMax'],
    script: box('cad.bboxMax(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-9 })
      expectParity(o, [20, 10, 10], { abs: 1e-9 })
    },
  },
  {
    id: 'faceCount / edgeCount / vertexCount',
    ops: ['faceCount', 'edgeCount', 'vertexCount'],
    script: `${BOX}\nlet nf = cad.faceCount(a)\nlet ne = cad.edgeCount(a)\nlet nv = cad.vertexCount(a)`,
    check: (p) => {
      const o = valuesOf(p.o, 'occt')
      const s = valuesOf(p.s, 'smlib')
      expectParity([o.nf, o.ne, o.nv], [s.nf, s.ne, s.nv])
      expect([o.nf, o.ne, o.nv]).toEqual([6, 12, 8])
    },
  },
  {
    id: 'isSolid / isValid / shapeType / isSameShape',
    ops: ['isSolid', 'isValid', 'shapeType', 'isSameShape'],
    script: `${BOX}\nlet a2 = cad.box(20, 10, 10)\nlet rSolid = cad.isSolid(a)\nlet rValid = cad.isValid(a)\nlet rType = cad.shapeType(a)\nlet rSameSelf = cad.isSameShape(a, a)\nlet rSameOther = cad.isSameShape(a, a2)`,
    check: (p) => {
      const o = valuesOf(p.o, 'occt')
      const s = valuesOf(p.s, 'smlib')
      const keys = ['rSolid', 'rValid', 'rType', 'rSameSelf', 'rSameOther'] as const
      expectParity(keys.map((k) => o[k]), keys.map((k) => s[k]))
      expect(keys.map((k) => o[k])).toEqual([true, true, 'solid', true, false])
    },
  },
  {
    id: 'shapeInfo',
    ops: ['shapeInfo'],
    script: box('cad.shapeInfo(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s)
      expectParity(o, {
        faces: 6, edges: 12, vertices: 8, solids: 1, watertight: true, valid: true,
        roleTableStatus: 'present', lineageStatus: 'present', surfaceTypes: { plane: 6 },
      })
    },
  },
  {
    id: 'inspectMassProps',
    ops: ['inspectMassProps'],
    script: box('cad.inspectMassProps(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-9, rel: 1e-9 })
      expectParity(o, { volume: 2000, area: 1000, centerOfMass: { x: 10, y: 5, z: 5 } }, { abs: 1e-9, rel: 1e-9 })
      // 声明差异：occt / smlib 都可用（manifest 曾标 occt-only，与实际不符）。
      expect(typeof (o as Record<string, unknown>).volume).toBe('number')
      expect(typeof (s as Record<string, unknown>).volume).toBe('number')
    },
  },
  {
    id: 'faceDetails（多重集对齐；occt 多 params/location）',
    ops: ['faceDetails'],
    script: box('cad.faceDetails(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      const oArr = o as Array<Record<string, unknown>>
      const sArr = s as Array<Record<string, unknown>>
      expect(oArr).toHaveLength(6)
      expect(sArr).toHaveLength(6)
      expectParity(normalizeFaceDetails(o), normalizeFaceDetails(s), { abs: 1e-9 })
      // 声明差异：occt 每面带 params + location；面枚举序跨内核不同（据此 index 不同）。
      expect(oArr.every((f) => 'params' in f && 'location' in f), 'occt faceDetails 应带 params/location').toBe(true)
      expect(sArr.every((f) => !('params' in f) && !('location' in f)), 'smlib faceDetails 不带 params/location').toBe(true)
    },
  },
  {
    id: 'edgeDetails（多重集对齐；occt 多 curve；端点序不同）',
    ops: ['edgeDetails'],
    script: box('cad.edgeDetails(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      const oArr = o as Array<Record<string, unknown>>
      const sArr = s as Array<Record<string, unknown>>
      expect(oArr).toHaveLength(12)
      expect(sArr).toHaveLength(12)
      expectParity(normalizeEdgeDetails(o), normalizeEdgeDetails(s), { abs: 1e-6 })
      // 声明差异：occt 边详情多 curve 解析对象；边枚举序 / p1↔p2 走向跨内核不同。
      expect(oArr.every((e) => 'curve' in e), 'occt edgeDetails 应带 curve').toBe(true)
      expect(sArr.every((e) => !('curve' in e)), 'smlib edgeDetails 不带 curve').toBe(true)
    },
  },
  {
    id: 'validateSolid（tolerances / open_edges 为已声明差异）',
    ops: ['validateSolid'],
    script: box('cad.validateSolid(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(normalizeValidateSolid(o), normalizeValidateSolid(s), { abs: 1e-9, rel: 1e-9 })
      // 声明差异 ①：tolerances —— smlib 无顶点/边公差查询（null）；outlier 计数一致为 0。
      expect((o as Record<string, unknown>).tolerances).toEqual({ max_vertex: 1e-7, max_edge: 1e-7, outlier_vertices: 0, outlier_edges: 0 })
      expect((s as Record<string, unknown>).tolerances).toEqual({ max_vertex: null, max_edge: null, outlier_vertices: 0, outlier_edges: 0 })
      // 声明差异 ②：open_edges/free_edges —— smlib 的 face→edge 哈希按「面内序号」计（ordinalHash(face, i)），
      // 同一实体边在不同面上哈希不同 → 12 边各被 2 面枚举成 24 个「只出现 1 次」的键（24 = 12×2）。
      // 真实闭合性以 mesh 口径 watertight=true / boundary_edges=0 为准（两边一致）。
      expect((o as Record<string, unknown>).open_edges).toBe(0)
      expect((s as Record<string, unknown>).open_edges).toBe(24)
      expect((s as Record<string, unknown>).watertight).toBe(true)
    },
  },
  {
    id: 'checkShape（validateSolid 别名）',
    ops: ['checkShape'],
    script: box('cad.checkShape(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(normalizeValidateSolid(o), normalizeValidateSolid(s), { abs: 1e-9, rel: 1e-9 })
      expect((o as Record<string, unknown>).open_edges).toBe(0)
      expect((s as Record<string, unknown>).open_edges).toBe(24)
    },
  },
  {
    id: 'checkProfile（闭合结论一致；nearVertices 配对序随边枚举序）',
    ops: ['checkProfile'],
    script: box('cad.checkProfile(a)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      const oo = o as Record<string, unknown>
      const ss = s as Record<string, unknown>
      expectParity(
        { closed: oo.closed, edgeCount: oo.edgeCount, gap: oo.gap, gapStart: oo.gapStart, gapEnd: oo.gapEnd },
        { closed: ss.closed, edgeCount: ss.edgeCount, gap: ss.gap, gapStart: ss.gapStart, gapEnd: ss.gapEnd },
      )
      expect(oo.closed).toBe(true)
      expect(oo.edgeCount).toBe(12)
      expect(oo.gap).toBe(0)
      // nearVertices：数量与「距离多重集」一致（配对 from/to 的编号随内核边枚举序不同，不做跨引擎逐项比）。
      const od = (oo.nearVertices as Array<Record<string, unknown>>).map((n) => n.distance as number)
      const sd = (ss.nearVertices as Array<Record<string, unknown>>).map((n) => n.distance as number)
      expect(sd).toHaveLength(od.length)
      expect(sd.every((d) => near(d, 0))).toBe(true)
      expect(od.every((d) => near(d, 0))).toBe(true)
    },
  },
  {
    id: 'checkSymmetry（XY 平面不对称残差）',
    ops: ['checkSymmetry'],
    script: `${BOX}\nlet v = cad.checkSymmetry(a, { plane: 'XY' })`,
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s, { abs: 1e-6, rel: 1e-9 })
      const oo = o as Record<string, unknown>
      expect(oo.symmetric).toBe(false)
      expect(near(oo.residualVolume as number, 4000, 1e-6)).toBe(true)
      expect(oo.residualParts).toHaveLength(2)
      expect(oo.message).toBe('shape is NOT symmetric: residual 4.000e+3 mm³ in 2 part(s)')
    },
  },
  {
    id: 'booleanDiagnose（同体自减：occt OK / smlib SLIVER_SUSPECT 为已声明差异）',
    ops: ['booleanDiagnose'],
    script: `${BOX}\nlet b = cad.box(20, 10, 10)\nlet v = cad.booleanDiagnose(a, b)`,
    check: (p) => {
      const { o, s } = bothValues(p)
      const oo = o as Record<string, unknown>
      const ss = s as Record<string, unknown>
      expectNumParity(oo.volumeA, ss.volumeA, 2000)
      expectNumParity(oo.volumeB, ss.volumeB, 2000)
      const oab = oo.aMinusB as Record<string, unknown>
      const sab = ss.aMinusB as Record<string, unknown>
      expect(oab.status).toBe('measured')
      expect(oab.surfaceArea).toBeCloseTo(sab.surfaceArea as number, 6)
      expect(oab.solids).toBe(sab.solids)
      expect(oab.isValid).toBe(true)
      expect(sab.isValid).toBe(true)
      // 声明差异：同体自减（体积应为 0）——
      // occt：残差 0 → grade 'OK'；smlib：布尔结果残差 0.01 mm³（sliver，attempts=8）→ 诊断为 'SLIVER_SUSPECT'。
      expect(oab.volume).toBe(0)
      expect(near(sab.volume as number, 0.01, 1e-6)).toBe(true)
      expect(oo.grade).toBe('OK')
      expect(ss.grade).toBe('SLIVER_SUSPECT')
      expect(oo.withinTolerance).toBe(true)
      expect(ss.withinTolerance).toBe(false)
    },
  },
  {
    id: 'evolution / history（0 输入构造：lineage generated 全量枚举）',
    ops: ['evolution', 'history'],
    script: `${BOX}\nlet v = cad.evolution(a)\nlet h = cad.history(a)`,
    check: (p) => {
      type EvoView = { op: string | null; incoming: unknown[]; generated: { face: unknown; edge: unknown; vertex: unknown } }
      const proj = (e: EvoView): unknown => ({ op: e.op, inc: e.incoming.length, face: e.generated.face, edge: e.generated.edge, vertex: e.generated.vertex })
      const vo = valuesOf(p.o, 'occt').v as EvoView
      const vs = valuesOf(p.s, 'smlib').v as EvoView
      const ho = valuesOf(p.o, 'occt').h as EvoView
      const hs = valuesOf(p.s, 'smlib').h as EvoView
      expectParity(proj(vo), proj(vs))
      expectParity(proj(ho), proj(hs))
      const expected = {
        op: 'box',
        inc: 0,
        face: [0, 1, 2, 3, 4, 5],
        edge: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        vertex: [0, 1, 2, 3, 4, 5, 6, 7],
      }
      expectParity(proj(vo), expected)
      expectParity(proj(ho), expected)
    },
  },
  {
    id: 'planeFrame',
    ops: ['planeFrame'],
    script: "let v = cad.planeFrame({ plane: 'XZ', offset: 5 })",
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s)
      expectParity(o, { origin: [0, -5, 0], normal: [0, -1, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1] }, { abs: 1e-9 })
    },
  },
  {
    id: 'faceFrame',
    ops: ['faceFrame'],
    script: box("cad.faceFrame({ on: a, face: '>Z' })"),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s)
      expect(o).toEqual({ origin: [10, 5, 10], normal: [0, 0, 1], xAxis: [1, 0, 0], yAxis: [0, 1, 0] })
    },
  },
  {
    id: 'faceNormal（锚点定位：两引擎一致）',
    ops: ['faceNormal'],
    script: box('cad.faceNormal(a, [0, 0, 5])'),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(o, s)
      expect(o).toEqual([-1, 0, 0])
    },
  },
  {
    id: 'faceNormal（ordinal 定位：面枚举序差异，已声明）',
    ops: ['faceNormal'],
    script: box('cad.faceNormal(a, undefined, 0)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      // 声明差异：ordinal 0 = 各内核 getSubShapes(solid,'face')[0] —— occt 是 -X 面、smlib 是 -Z 面。
      // 跨引擎定位面请用锚点或选择器（上一条用例）。
      expectParity(o, [-1, 0, 0], { abs: 1e-9 })
      expectParity(s, [0, 0, -1], { abs: 1e-9 })
    },
  },
  {
    id: 'faceBySelector',
    ops: ['faceBySelector'],
    script: box("cad.faceBySelector(a, '>Z')"),
    check: (p) => {
      const { o, s } = bothValues(p)
      // Shape object origins cannot be compared across engine runs; compare on the
      // export boundary (ExportedTopoKey) where origin is the variable name string.
      const eo = exportTopoKey(o as TopoKey)
      const es = exportTopoKey(s as TopoKey)
      expectParity(eo, es)
      expectParity(eo, { kind: 'face', origin: 'a', role: JSON.stringify({ type: 'named', name: 'top' }) })
    },
  },
  {
    id: 'edgeRef（序号 1 起：跨内核枚举序不同，已声明）',
    ops: ['edgeRef'],
    script: box('cad.edgeRef(a, 1)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      const oo = exportTopoKey(o as TopoKey)
      const ss = exportTopoKey(s as TopoKey)
      // 结构契约两边一致：持久 TopoKey（kind/origin/结构化 role），无 faces/hint 几何快照。
      expect(oo.kind).toBe('edge')
      expect(ss.kind).toBe('edge')
      expect(oo.origin).toBe('a')
      expect(ss.origin).toBe('a')
      expect((JSON.parse(oo.role) as { type?: string }).type).toBe('adjacent')
      expect((JSON.parse(ss.role) as { type?: string }).type).toBe('adjacent')
      expect('faces' in (o as object)).toBe(false)
      expect('hint' in (o as object)).toBe(false)
      expect('hint' in (s as object)).toBe(false)
    },
  },
  {
    id: 'faceRef（序号 1 起：跨内核枚举序不同，已声明）',
    ops: ['faceRef'],
    script: box('cad.faceRef(a, 1)'),
    check: (p) => {
      const { o, s } = bothValues(p)
      const oo = exportTopoKey(o as TopoKey)
      const ss = exportTopoKey(s as TopoKey)
      expect(oo.kind).toBe('face')
      expect(ss.kind).toBe('face')
      expect(oo.origin).toBe('a')
      expect(ss.origin).toBe('a')
      // 声明差异：序号 1 的面跨内核不同（occt: left / -X 面；smlib: bottom / -Z 面）。
      expect(JSON.parse(oo.role)).toEqual({ type: 'named', name: 'left' })
      expect(JSON.parse(ss.role)).toEqual({ type: 'named', name: 'bottom' })
      expect('hint' in (o as object)).toBe(false)
      expect('hint' in (s as object)).toBe(false)
    },
  },
  {
    id: 'edges / faces / vertices（Selection 计数与种类）',
    ops: ['edges', 'faces', 'vertices'],
    script: `${BOX}\nlet es = cad.edges(a)\nlet fs = cad.faces(a)\nlet vs = cad.vertices(a)`,
    check: (p) => {
      const o = valuesOf(p.o, 'occt')
      const s = valuesOf(p.s, 'smlib')
      const summary = (v: Record<string, unknown>): unknown[] => {
        const pick = (sel: unknown): unknown[] => {
          const selObj = sel as { kind: string; count: number }
          return [selObj.kind, selObj.count]
        }
        return [...pick(v.es), ...pick(v.fs), ...pick(v.vs)]
      }
      expectParity(summary(o), summary(s))
      expect(summary(o)).toEqual(['edge', 12, 'face', 6, 'vertex', 8])
    },
  },
  {
    id: 'explainSelection（结构一致；剥离 hash、selected 按中心排序）',
    ops: ['explainSelection'],
    script: `${BOX}\nlet es = cad.edges(a, '>Z')\nlet v = cad.explainSelection(es)`,
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(normalizeExplain(o), normalizeExplain(s), { abs: 1e-9, rel: 1e-9 })
      const oo = o as Record<string, unknown>
      expect(oo.kind).toBe('edge')
      expect(oo.selector).toBe('>Z')
      expect(oo.candidateCount).toBe(12)
      expect(oo.selectedCount).toBe(4)
    },
  },
  {
    id: 'explainSelector（结构一致；剥离 hash、cluster key 浮点容差）',
    ops: ['explainSelector'],
    script: box("cad.explainSelector(a, 'face', '>Z')"),
    check: (p) => {
      const { o, s } = bothValues(p)
      expectParity(normalizeExplain(o), normalizeExplain(s), { abs: 1e-9, rel: 1e-9 })
      const oo = o as Record<string, unknown>
      expect(oo.kind).toBe('face')
      expect(oo.selectedCount).toBe(1)
      expect((oo.selected as Array<Record<string, unknown>>)[0]!.geomType).toBe('PLANE')
    },
  },
  {
    id: 'sections（occt compared area=200；smlib 1D 取边缺口 → level status=error，已声明）',
    ops: ['sections'],
    script: `${BOX}\nlet v = cad.sections(a, { plane: { axis: 'z' }, levels: 3 })`,
    check: (p) => {
      const { o, s } = sectionOf(p)
      // 公共骨架一致：版本 / 单位 / 平面基底 / 容差 / 层位。
      expectParity(
        { v: o.v, unit: o.unit, plane: o.plane, tol: o.tol, at: (o.levels as unknown[]).length },
        { v: s.v, unit: s.unit, plane: s.plane, tol: s.tol, at: (s.levels as unknown[]).length },
      )
      const ol = level0(o)
      const sl = level0(s)
      expect(ol.at).toBe(3)
      expect(sl.at).toBe(3)
      expect(ol.status).toBe('compared')
      expect(near(ol.area as number, 200, 1e-6)).toBe(true)
      expect(ol.ringCount).toBe(1)
      expect(ol.areaExact).toBe(true)
      // 声明差异（smlib 适配器缺口）：交线取边调 `getSubShapes(edge)` 未实现 → 该层 error、无环。
      expect(sl.status).toBe('error')
      expect(sl.ringCount).toBe(0)
      expect((sl.diagnostics as Record<string, unknown>).reason).toBe('error')
      expect(String((sl.diagnostics as Record<string, unknown>).error)).toContain('getSubShapes(edge)')
    },
  },
  {
    id: 'sectionsToJson（JSON 契约一致；smlib 层值随 sections 缺口，已声明）',
    ops: ['sectionsToJson'],
    script: `${BOX}\nlet sec = cad.sections(a, { plane: { axis: 'z' }, levels: 3 })\nlet v = cad.sectionsToJson(sec, { fields: 'areas' })`,
    check: (p) => {
      const { o, s } = bothValues(p)
      expect(typeof o).toBe('string')
      expect(typeof s).toBe('string')
      const oj = JSON.parse(o as string) as Record<string, unknown>
      const sj = JSON.parse(s as string) as Record<string, unknown>
      expectParity(
        { v: oj.v, unit: oj.unit, fields: oj.fields, plane: oj.plane, tol: oj.tol, n: (oj.levels as unknown[]).length },
        { v: sj.v, unit: sj.unit, fields: sj.fields, plane: sj.plane, tol: sj.tol, n: (sj.levels as unknown[]).length },
      )
      expect(oj.fields).toBe('areas')
      const ol = level0(oj)
      const sl = level0(sj)
      expect(ol.at).toBe(sl.at)
      expect(ol.status).toBe('compared')
      expect(near(ol.area as number, 200, 1e-6)).toBe(true)
      expect(sl.status).toBe('error')
      expect(sl.area).toBe(0)
    },
  },
  {
    id: 'compareSections（自对比 verdict 一致；smlib 层面积受 sections 缺口影响，已声明）',
    ops: ['compareSections'],
    script: `${BOX}\nlet sec = cad.sections(a, { plane: { axis: 'z' }, levels: 3 })\nlet v = cad.compareSections(sec, sec)`,
    check: (p) => {
      const { o, s } = bothValues(p)
      const oo = o as Record<string, unknown>
      const ss = s as Record<string, unknown>
      expectParity(
        { verdict: oo.verdict, missingInA: oo.missingInA, missingInB: oo.missingInB, volumeIntegralDiff: oo.volumeIntegralDiff, worstLevel: oo.worstLevel },
        { verdict: ss.verdict, missingInA: ss.missingInA, missingInB: ss.missingInB, volumeIntegralDiff: ss.volumeIntegralDiff, worstLevel: ss.worstLevel },
      )
      expect(oo.verdict).toBe('EQUAL')
      const ol = level0(oo)
      const sl = level0(ss)
      expect(ol.pass).toBe(true)
      expect(sl.pass).toBe(true)
      expect(near(ol.areaA as number, 200, 1e-6)).toBe(true)
      expect(sl.areaA).toBe(0)
    },
  },
  {
    id: 'sectionByPlane（occt 交线总长 60；smlib 1D 曲线终端建拓扑缺口，已声明）',
    ops: ['sectionByPlane'],
    script: `${BOX}\nlet s = cad.sectionByPlane(a, { point: [0, 0, 0], normal: [0, 0, 1] })\nlet v = cad.length(s)`,
    check: (p) => {
      expectNumParity(okValue(p.o, 'occt'), 60)
      // 声明差异：smlib 的 sectionByPlane 返回 1D compound（curve 句柄），运行期建拓扑 / 取边时
      // 调 `getSubShapes(edge|face)`（smlib 适配器未覆盖 curve 句柄）→ 语句失败。
      const f = failOf(p.s)
      expect(f.message).toContain('getSubShapes(')
      expect(f.message).toContain('not implemented in P1')
    },
  },
  {
    id: 'isInside（occt containsPoint；smlib 引擎门禁，已声明）',
    ops: ['isInside'],
    script: box('cad.isInside(a, [0, 0, 0])'),
    check: async (p) => {
      expect(okValue(p.o, 'occt')).toBe(true)
      const f = failOf(p.s)
      expect(f.code, `smlib 失败码：${f.code} ${f.message}`).toBe('E_BREP_UNSUPPORTED')
      expect(f.message).toContain("op 'containsPoint' requires kernel occt")
      // 外侧点：occt false（同脚本口径，仅 occt 可执行）。
      const o2 = await runScriptOnEngine('occt', box('cad.isInside(a, [50, 0, 0])'), null)
      expect(okValue(o2, 'occt')).toBe(false)
    },
  },
  {
    id: 'childShapes（occt 顶层子件；smlib 引擎门禁，已声明）',
    ops: ['childShapes'],
    script: box('cad.childShapes(a)'),
    check: (p) => {
      const o = okValue(p.o, 'occt')
      expect(Array.isArray(o), 'occt childShapes 应返回数组').toBe(true)
      expect(o as unknown[]).toHaveLength(1)
      const f = failOf(p.s)
      expect(f.code, `smlib 失败码：${f.code} ${f.message}`).toBe('E_BREP_UNSUPPORTED')
      expect(f.message).toContain("op 'childShapes' requires kernel occt")
    },
  },
  {
    id: 'edgeOn（occt 正例；smlib 在宿主构造前即被 faceFromWire 缺口挡住，已声明）',
    ops: ['edgeOn'],
    script: EDGE_ON_HOST,
    check: (p) => {
      expectNumber(okValue(p.o, 'occt'), 10, 1e-6)
      // 声明差异：smlib 侧 faceFromWire（makeFace）在 smlib 上返回非面句柄 →
      // `smw_surface_type failed: not a live face id`，未走到 edgeOn 即失败（edgeOn 本身亦为 occt 门禁 op）。
      const f = failOf(p.s)
      expect(f.callee).toBe('faceFromWire')
      expect(f.message).toContain('smw_surface_type')
    },
  },
  {
    id: 'edgeOn（引擎门禁本身：smlib 显式拒绝，已声明）',
    ops: ['edgeOn'],
    script: `${BOX}\nlet e = cad.edge([1, 5, 10], [6, 5, 10])\nlet v = cad.edgeOn(a, e)`,
    check: (p) => {
      // occt 侧先校验宿主单面（box 有 6 面）；smlib 侧在引擎门禁即被拒（先于宿主校验）。
      const fo = failOf(p.o)
      expect(fo.code).toBe('E_EDGEON_HOST_NOT_SINGLE_FACE')
      const fs = failOf(p.s)
      expect(fs.code).toBe('E_BREP_UNSUPPORTED')
      expect(fs.message).toContain("op 'edgeOn' requires kernel occt")
    },
  },
  {
    id: 'faceOn（occt 正例；smlib 在宿主构造前即被 faceFromWire 缺口挡住，已声明）',
    ops: ['faceOn'],
    script: FACE_ON_HOST,
    check: (p) => {
      expectNumber(okValue(p.o, 'occt'), 16, 1e-6)
      const f = failOf(p.s)
      expect(f.callee).toBe('faceFromWire')
      expect(f.message).toContain('smw_surface_type')
    },
  },
  {
    id: 'faceOn（引擎门禁本身：smlib 显式拒绝，已声明）',
    ops: ['faceOn'],
    script: `${BOX}\nlet v = cad.faceOn(a, a)`,
    check: (p) => {
      // occt 侧先校验宿主单面（box 有 6 面）；smlib 侧在引擎门禁即被拒（先于宿主/面参数校验）。
      const fo = failOf(p.o)
      expect(fo.code).toBe('E_FACEON_HOST_NOT_SINGLE_FACE')
      const fs = failOf(p.s)
      expect(fs.code).toBe('E_BREP_UNSUPPORTED')
      expect(fs.message).toContain("op 'faceOn' requires kernel occt")
    },
  },
]

/** 本文件用例表触达的 op 集合。 */
const CASE_OPS: readonly string[] = [...new Set(CASES.flatMap((c) => c.ops))].sort()

describe('P2-2 双引擎 query / measurement 标量对拍（OCCT ↔ smlib，46 个 common 成员）', () => {
  it('用例覆盖 46 个成员（与 query-covered-ops 台账完全一致）', () => {
    expect(QUERY_COVERED_OPS).toHaveLength(46)
    expect(CASE_OPS, '用例表触达的 op 与台账不一致（新增/删改用例时同步 query-covered-ops.ts）').toEqual([...QUERY_COVERED_OPS])
  })

  for (const c of CASES) {
    it(c.id, async () => {
      const o = await runScriptOnEngine('occt', c.script, null)
      const s = await runScriptOnEngine('smlib', c.script, null)
      await c.check({ o, s })
    })
  }
})