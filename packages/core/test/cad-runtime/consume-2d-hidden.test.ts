/**
 * consume-2d-hidden — R6（非体积产物永不消费）+ R7（非体积祖先链隐式隐藏）
 *
 * 方案：docs/plans/2026-12-14-consume-rule-2d-hidden.md §5.1。
 *
 * 本文件只用 `extractMetadata` + `computeLiveShapes` 做**算法级**验证（不装内核）：
 * `volumetricOf` 由手工 map 提供，正好把"拓扑档位"这一层从几何执行里摘出来。
 * 端到端（真 OCCT）见 `consume-2d-hidden-e2e.test.ts`。
 *
 * Run: npx vitest run test/cad-runtime/consume-2d-hidden.test.ts
 */

import { describe, it, expect } from 'vitest'
import { extractMetadata } from '../../src/lang/metadata-extractor'
import {
  computeLiveShapes,
  lineConsumes,
  keepViewFromMetadata,
  lineReads,
} from '../../src/cad-runtime/live-shapes'
import { asPartName, asStmtId, type PartName } from '../../src/identity'
import type { TerminalShape } from '../../src/lang/types'
import type { StatementSummary } from '../../src/lang/statement-summary'

/** 一份"变量 → 是否承载体积"的手工事实表（测试里就是几何语义的替身）。 */
type VolMap = Record<string, boolean>

/**
 * 跑一遍存活判定。
 *
 * @param code - .fai.js 源码
 * @param vol - 体积事实表（缺省视为不可判定，按体积型保守处理）
 * @returns 终端集合
 */
function terminalsOf(code: string, vol: VolMap): TerminalShape[] {
  const meta = extractMetadata(code)
  const names = new Set<PartName>()
  for (const l of meta.lines) for (const o of l.outputs) names.add(o)
  for (const n of Object.keys(vol)) names.add(asPartName(n))
  return computeLiveShapes({
    lines: meta.lines,
    blocks: meta.blocks,
    keep: keepViewFromMetadata(meta),
    shapeVarNames: names,
    volumetricOf: (n) => vol[n],
  })
}

/** @param ts - 终端集合 @returns `{ 名: 条目 }` 便于查 hidden/hiddenSource。 */
function byId(ts: TerminalShape[]): Record<string, TerminalShape> {
  const out: Record<string, TerminalShape> = {}
  for (const t of ts) out[String(t.id)] = t
  return out
}

// ── 五段脚本（与方案 §8 的 A / A2 / B / C / D 一一对应） ──

/** A：一张草图两张板。 */
const TWO_EXTRUDES = [
  "const f = cad.beginSketch('XY').rect(60, 40).build()",
  'const plate = cad.extrude(f, 10)',
  'const plate2 = cad.extrude(f, 6)',
].join('\n')

/** A2：草图 → 外环线 → 板（祖先链一起藏；keep 可截断）。文案与方案 §8 A2 同形。 */
const ANCESTOR_CHAIN = [
  "const f = cad.beginSketch('XY').rect(60, 40).build()",
  'const w = cad.outerWire(f)',
  'const plate = cad.extrude(w, 10)',
].join('\n')

/** B：截面不吞实体。 */
const SECTION = [
  'const body = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })',
  'const sec = cad.sectionByPlane(body, { point: [0, 0, 0], normal: [0, 0, 1] })',
].join('\n')

/** D：hide() 只改可见性。 */
const HIDE_THEN_USE = [
  'const base = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })',
  "const face = cad.sketchOnFace({ contours: [], on: base, face: '>Z' })",
  'base.hide()',
  'const part = cad.union(base, face)',
].join('\n')

describe('R6：非体积产物永不消费', () => {
  it('A：两张 extrude 吃同一张草图 → 草图不被任何语句消费', () => {
    const meta = extractMetadata(TWO_EXTRUDES)
    const vol: VolMap = { f: false, plate: true, plate2: true }
    const keep = keepViewFromMetadata(meta)
    const names = new Set<PartName>(meta.lines.flatMap((l) => l.outputs))
    for (const l of meta.lines) {
      expect(lineConsumes(l, asPartName('f'), keep, names, (n) => vol[n])).toBe(false)
    }
  })

  it('输入非体积 → 永不消费（草图喂给 extrude 不算"用掉"）', () => {
    const line: StatementSummary = {
      id: asStmtId('s2'),
      line: 2,
      callee: 'extrude',
      positional: [{ kind: 'var-ref', name: 'f' } as never],
      args: {},
      outputs: [asPartName('plate')],
      hasAssignment: true,
      hasComputedArgs: false,
    }
    const names = new Set([asPartName('f'), asPartName('plate')])
    const vol: VolMap = { f: false, plate: true }
    expect(lineConsumes(line, asPartName('f'), keepViewFromMetadata({ keep: [] }), names, (n) => vol[n])).toBe(false)
  })

  it('产物非体积 → 该行不消费输入（截面不吞实体）', () => {
    const line: StatementSummary = {
      id: asStmtId('s2'),
      line: 2,
      callee: 'sectionByPlane',
      positional: [{ kind: 'var-ref', name: 'body' } as never],
      args: {},
      outputs: [asPartName('sec')],
      hasAssignment: true,
      hasComputedArgs: false,
    }
    const names = new Set([asPartName('body'), asPartName('sec')])
    const vol: VolMap = { body: true, sec: false }
    expect(lineConsumes(line, asPartName('body'), keepViewFromMetadata({ keep: [] }), names, (n) => vol[n])).toBe(false)
    // 同一行若产物是体积型，仍然消费（receiver/positional 语义不变）
    expect(lineConsumes(line, asPartName('body'), keepViewFromMetadata({ keep: [] }), names, () => true)).toBe(true)
  })

  it('产物体积性判不出来（undefined）→ 保守按体积型消费', () => {
    const line: StatementSummary = {
      id: asStmtId('s2'),
      line: 2,
      callee: 'union',
      positional: [{ kind: 'var-ref', name: 'a' } as never],
      args: {},
      outputs: [asPartName('b')],
      hasAssignment: true,
      hasComputedArgs: false,
    }
    const names = new Set([asPartName('a'), asPartName('b')])
    expect(lineConsumes(line, asPartName('a'), keepViewFromMetadata({ keep: [] }), names, () => undefined)).toBe(true)
  })

  it('hide() 不豁免消费：隐藏的实体被体积型语句用掉仍然是消费', () => {
    const meta = extractMetadata(HIDE_THEN_USE)
    const vol: VolMap = { base: true, face: false, part: true }
    const names = new Set<PartName>(meta.lines.flatMap((l) => l.outputs))
    const keep = keepViewFromMetadata(meta)
    const unionLine = meta.lines.find((l) => l.callee === 'union')!
    expect(lineConsumes(unionLine, asPartName('base'), keep, names, (n) => vol[n])).toBe(true)
  })
})

describe('声明原语：keep / keepHidden / hide（kept × hidden 四组合 + 行序）', () => {
  /** 实体链：a、b 建件，c = union(a, b) 消费 a、b。 */
  const SOLIDS = [
    'const a = cad.box(20, 20, 20, { pnt: [0, 0, 0] })',
    'const b = cad.box(20, 20, 20, { pnt: [10, -10, 0] })',
    'const c = cad.union(a, b)',
  ].join('\n')
  const VOL: VolMap = { a: true, b: true, c: true }

  /** @param extra - 追加在 SOLIDS 之后的声明语句 @returns 终端名 → 条目 */
  function withDecl(extra: string[]): Record<string, TerminalShape> {
    return byId(terminalsOf([SOLIDS, ...extra].join('\n'), VOL))
  }

  it('无声明：实体被 union 消费，只剩 c', () => {
    expect(Object.keys(withDecl([])).sort()).toEqual(['c'])
  })

  it('keep()（kept=true, hidden=false）→ a 存活且可见，写在消费语句之前/之后等效', () => {
    expect(withDecl(['a.keep()']).a).toEqual({ id: 'a' })
    const afterUnion = byId(terminalsOf([SOLIDS, 'a.keep()'].join('\n'), VOL))
    expect(afterUnion.a).toEqual({ id: 'a' })
  })

  it('keepHidden()（kept=true, hidden=true）→ a 存活但隐藏（声明来源 declared）', () => {
    expect(withDecl(['a.keepHidden()']).a).toEqual({
      id: 'a',
      hidden: true,
      hiddenSource: 'declared',
    })
  })

  it('hide()（kept=false, hidden=true）→ 只改可见性，不豁免消费：a 被吃掉，不是终端', () => {
    expect(withDecl(['a.hide()']).a).toBeUndefined()
    // 但声明本身是登记了的：消费判定里"未被 keep 豁免"
    const meta = extractMetadata([SOLIDS, 'a.hide()'].join('\n'))
    expect(meta.keep).toEqual([{ target: 'a', kept: false, hidden: true, verb: 'hide', line: 4 }])
  })

  it('行序：keepHidden() 后 keep() → 后写的赢（可见）', () => {
    expect(withDecl(['a.keepHidden()', 'a.keep()']).a).toEqual({ id: 'a' })
  })

  it('行序：hide() 后 keep() → 可见（方案 §5.4 的显式要求）', () => {
    expect(withDecl(['a.hide()', 'a.keep()']).a).toEqual({ id: 'a' })
  })

  it('行序：keep() 后 hide() → 后写的 hide 撤销了保护，a 回到"被消费"（不是终端）', () => {
    // "最后一条声明胜出"不只作用于 hidden 位，也作用于 kept 位：hide() 的 kept=false
    // 覆盖掉前面 keep() 的 kept=true。要两者都在，请用 keepHidden()。
    expect(withDecl(['a.keep()', 'a.hide()']).a).toBeUndefined()
  })

  it('声明写在 union 之后同样生效（按变量名，与行号无关）', () => {
    const hiddenAfter = withDecl(['a.keepHidden()'])
    expect(hiddenAfter.a).toEqual({ id: 'a', hidden: true, hiddenSource: 'declared' })
    // 再加一条 hide() 仍是"最后一条胜出"：kept 被撤销 → a 又被吃掉
    expect(withDecl(['a.keepHidden()', 'a.hide()']).a).toBeUndefined()
  })
})

describe('R7：非体积祖先链隐式隐藏', () => {
  it('A：草图是 hidden 终端（implicit），两张板都可见', () => {
    const t = byId(terminalsOf(TWO_EXTRUDES, { f: false, plate: true, plate2: true }))
    expect(Object.keys(t).sort()).toEqual(['f', 'plate', 'plate2'])
    expect(t.f).toEqual({ id: 'f', hidden: true, hiddenSource: 'implicit' })
    expect(t.plate?.hidden).toBeUndefined()
    expect(t.plate2?.hidden).toBeUndefined()
  })

  it('A2：祖先链整条隐藏（草图 + 外环线），板可见', () => {
    const t = byId(terminalsOf(ANCESTOR_CHAIN, { f: false, w: false, plate: true }))
    expect(t.f?.hiddenSource).toBe('implicit')
    expect(t.w?.hiddenSource).toBe('implicit')
    expect(t.plate?.hidden).toBeUndefined()
  })

  it('A2 + keep：显式声明截断扩散，只有 w 隐式隐藏', () => {
    // 方案 §8 A2 原文：「若第二行之前写 f.keep()，则 f 可见、只有 w hidden」
    const code = ANCESTOR_CHAIN.replace(
      'const w = cad.outerWire(f)',
      'f.keep()\nconst w = cad.outerWire(f)',
    )
    const t = byId(terminalsOf(code, { f: false, w: false, plate: true }))
    expect(t.f?.hidden).toBeUndefined()
    expect(t.f?.hiddenSource).toBeUndefined()
    expect(t.w?.hiddenSource).toBe('implicit')
  })

  it('A2 + w.hide()：声明优先于隐式（hiddenSource 为 declared），上游 f 不受牵连', () => {
    const code = `${ANCESTOR_CHAIN}\nw.hide()`
    const t = byId(terminalsOf(code, { f: false, w: false, plate: true }))
    expect(t.w).toEqual({ id: 'w', hidden: true, hiddenSource: 'declared' })
    // 扩散在声明处即停：不再穿过 w 去牵连 f
    expect(t.f?.hidden).toBeUndefined()
  })

  it('B：截面自己可见（没被体积型语句吸收），实体不被消费因此仍是终端', () => {
    const t = byId(terminalsOf(SECTION, { body: true, sec: false }))
    expect(Object.keys(t).sort()).toEqual(['body', 'sec'])
    expect(t.body?.hidden).toBeUndefined()
    // 线段是用户要的产物（可见）；导出层再按体积性挡（--include-2d 才写 STEP）
    expect(t.sec?.hidden).toBeUndefined()
  })

  it('不传 volumetricOf → R6/R7 全部不生效（旧行为）', () => {
    const meta = extractMetadata(TWO_EXTRUDES)
    const names = new Set<PartName>()
    for (const l of meta.lines) for (const o of l.outputs) names.add(o)
    const ts = computeLiveShapes({
      lines: meta.lines,
      blocks: meta.blocks,
      keep: keepViewFromMetadata(meta),
      shapeVarNames: names,
    })
    // 旧口径：extrude(f) 消费 f → 只剩两张板；没有任何 implicit hidden
    expect(ts.map((x) => String(x.id)).sort()).toEqual(['plate', 'plate2'])
    expect(ts.every((x) => x.hiddenSource === undefined)).toBe(true)
  })

  it('判不出来（undefined）的变量不动——不把实体误隐藏', () => {
    const t = byId(terminalsOf(TWO_EXTRUDES, { plate: true, plate2: true }))
    expect(t.f?.hidden).toBeUndefined()
  })

  it('lineReads 的口径与 lineConsumes 同源（receiver / positional / args）', () => {
    const line: StatementSummary = {
      id: asStmtId('s1'),
      line: 1,
      callee: 'holes',
      receiver: asPartName('part'),
      positional: [
        { kind: 'var-ref', name: 'a' } as never,
        { kind: 'call-ref', callee: 'outerWire', args: [{ kind: 'var-ref', name: 'nested' }] } as never,
      ],
      args: { opts: { kind: 'var-ref', name: 'opts' } as never },
      outputs: [asPartName('out')],
      hasAssignment: true,
      hasComputedArgs: false,
    }
    expect([...lineReads(line)].sort()).toEqual(['a', 'opts', 'part'])
  })
})