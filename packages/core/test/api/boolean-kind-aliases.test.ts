/**
 * `cad.boolean` 的算子拼写：动词为推荐写法，OCCT 原词为兼容写法。
 *
 * 背景：`kind` 原本只认 `'fuse' | 'cut' | 'common'` —— 三个词直接透传 OCCT
 * （`BRepAlgoAPI_Fuse/Cut/Common`），词性不齐（动/动/名），调用方要背另一个词汇表。
 * 现改为：推荐 `'unite' | 'subtract' | 'intersect'`，`'fuse' | 'cut' | 'common'`
 * 作为兼容写法继续接受，`'union'` 也接受（脚本面 op 就叫 `union`）。
 *
 * 本测试断言四件事：
 * ① 同义拼写结果**逐位一致**（不是"差不多"，差 1e-9 都不行 —— 拼写不该改变几何）；
 * ② 大小写与首尾空白容错（`' Intersect '` 收）；
 * ③ 非法拼写报 `E_BOOLEAN_BAD_KIND`，message 列全部拼写、hint 说清推荐写法；
 * ④ 别名不影响语义提醒：推荐拼写写多刀 `intersect` 仍报「并集成组」那条 notice。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { normalizeBooleanKind } from '../../src/api/boolean-op'

const CYL_THROUGH = Math.PI * 1 * 1 * 10 // 31.41592653589793
const BOX = 1000

/** 跑一段取体积的脚本，返回 `v`（失败则抛带 failedAt 的错，便于定位）。 */
async function volumeOf(call: string): Promise<number> {
  const r = await executeScript(`
    let a = cad.box(10, 10, 10, { at: [0, 0, 0], align: 'center' })
    let b = cad.cylinder(1, 20, { at: [0, 0, -10] })
    let res = ${call}
    let v = cad.volume(res)
  `, { mode: 'brep', includeOutputs: true })
  if (r.failedAt !== undefined) throw new Error(`script failed: ${JSON.stringify(r.failedAt)}`)
  return Number(r.activeValues?.get('v'))
}

describe('boolean kind：推荐动词拼写与 OCCT 原词结果一致', () => {
  it("'intersect' ≡ 'common' ≡ 解析值 31.4159…", async () => {
    const verb = await volumeOf(`cad.boolean([a], [b], 'intersect')`)
    const occt = await volumeOf(`cad.boolean([a], [b], 'common')`)
    expect(verb).toBeCloseTo(CYL_THROUGH, 9)
    expect(verb).toBe(occt)
  }, 180_000)

  it("'subtract' ≡ 'cut' ≡ 1000 − 31.4159…", async () => {
    const verb = await volumeOf(`cad.boolean([a], [b], 'subtract')`)
    const occt = await volumeOf(`cad.boolean([a], [b], 'cut')`)
    expect(verb).toBeCloseTo(BOX - CYL_THROUGH, 9)
    expect(verb).toBe(occt)
  }, 180_000)

  it("'unite' ≡ 'fuse' ≡ 'union'（三个同义拼写都给 1031.4159…）", async () => {
    const unite = await volumeOf(`cad.boolean([a], [b], 'unite')`)
    const fuse = await volumeOf(`cad.boolean([a], [b], 'fuse')`)
    const union = await volumeOf(`cad.boolean([a], [b], 'union')`)
    expect(unite).toBeCloseTo(BOX + CYL_THROUGH, 9)
    expect(unite).toBe(fuse)
    expect(unite).toBe(union)
  }, 240_000)

  it("大小写与首尾空白容错：' Intersect ' 等同 'intersect'", async () => {
    const padded = await volumeOf(`cad.boolean([a], [b], '  Intersect  ')`)
    expect(padded).toBeCloseTo(CYL_THROUGH, 9)
  }, 180_000)
})

describe('boolean kind：非法拼写与提醒', () => {
  it('非法拼写报 E_BOOLEAN_BAD_KIND，message 列全部拼写，hint 给推荐写法', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { align: 'min' })
      let b = cad.box(2, 2, 2, { align: 'min' })
      let res = cad.boolean([a], [b], 'inter')
    `, { mode: 'brep', includeOutputs: true })
    expect(r.failedAt).toBeDefined()
    expect(r.failedAt?.code).toBe('E_BOOLEAN_BAD_KIND')
    const msg = String(r.failedAt?.message)
    for (const spelling of ['unite', 'union', 'fuse', 'subtract', 'cut', 'intersect', 'common']) {
      expect(msg).toContain(`'${spelling}'`)
    }
    expect(msg).toContain('E_BOOLEAN_BAD_KIND')
  }, 120_000)

  it('推荐拼写写多刀 intersect，仍报「并集成组」notice（别名不影响语义提醒）', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { at: [0, 0, 0], align: 'center' })
      let b = cad.cylinder(1, 20, { at: [-2, 0, -10] })
      let c = cad.cylinder(1, 20, { at: [2, 0, -10] })
      let hit = cad.boolean([a], [b, c], 'intersect')
      let v = cad.volume(hit)
    `, { mode: 'brep', includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('v'))).toBeCloseTo(2 * CYL_THROUGH, 9)
    expect(r.diagnostics.filter((d) => d.includes('并集成组'))).toHaveLength(1)
    // 结构化通道也要带上码（F7 契约：notice 与 entry 等长同序）
    expect(r.diagnosticEntries?.some((e) => e.code === 'W_BOOLEAN_TOOLS_GROUPED')).toBe(true)
  }, 180_000)

  it('normalizeBooleanKind 是唯一真源：TS 侧同样接受别名、拒绝模糊匹配', () => {
    expect(normalizeBooleanKind('UNITE')).toBe('fuse')
    expect(normalizeBooleanKind(' Subtract ')).toBe('cut')
    expect(normalizeBooleanKind('intersect')).toBe('common')
    expect(normalizeBooleanKind('fuse')).toBe('fuse')
    // 不做前缀/模糊匹配：拼错就报错，不猜意图
    expect(() => normalizeBooleanKind('uni')).toThrow(/E_BOOLEAN_BAD_KIND/)
    expect(() => normalizeBooleanKind('inter')).toThrow(/E_BOOLEAN_BAD_KIND/)
    expect(() => normalizeBooleanKind(undefined)).toThrow(/E_BOOLEAN_BAD_KIND/)
    expect(() => normalizeBooleanKind(1)).toThrow(/E_BOOLEAN_BAD_KIND/)
  })
})