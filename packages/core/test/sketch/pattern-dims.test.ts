/**
 * pattern / sites / overrides 的量纲登记（2026-12-04）。
 *
 * 这三块是「实例」的数据，不是形状本身的参数，很容易被漏登记而**静默按弧度消费度值**
 * （`anglesToRadians` 只走登记表）。这里锁三件事：
 * 1. `pattern.spacing` / `x.spacing` / `y.spacing` 是长度 → 裸数字给警告；
 * 2. `pattern.step` / `overrides[].angle` 是角度 → 裸数字按弧度读静默，带单位不告警，错量纲报 E_DIM_MISMATCH；
 * 3. `count` / `index` / `dir` 是纯数/方向 → 不因裸数字告警。
 */
import { describe, it, expect } from 'vitest'
import { extractMetadata, type OpDimMap } from '../../src/lang/metadata-extractor'
import { sketchDimSpec } from '../../src/sketch/dim-spec.js'

const opDims: OpDimMap = { 'cad.createSketch': { spec: sketchDimSpec() } }

function warningsOf(body: string): string[] {
  const code = `export default async (cad) => {\n  ${body}\n  return { shape: s }\n}`
  const meta = extractMetadata(code, { opDims })
  return (meta.dimWarnings ?? []).map((w) => w.message)
}

describe('sketch pattern/sites/overrides — 量纲登记', () => {
  it('panel spacing 裸数字 → 长度警告；带 MM 无警告', () => {
    const bare = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 2, pattern: { mode: "linear", count: 3, spacing: 20 } }] })',
    )
    expect(bare.filter((w) => w.includes('"20"'))).toHaveLength(1)
    const unit = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 2 * MM, pattern: { mode: "linear", count: 3, spacing: 20 * MM } }] })',
    )
    expect(unit).toEqual([])
  })

  it('grid 的 x.spacing / y.spacing 都按长度登记', () => {
    const bare = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 2, pattern: { mode: "grid", x: { count: 2, spacing: 40 }, y: { count: 2, spacing: 20 } } }] })',
    )
    expect(bare.filter((w) => w.includes('"40"'))).toHaveLength(1)
    expect(bare.filter((w) => w.includes('"20"'))).toHaveLength(1)
  })

  it('polar step 是角度（裸数字按弧度静默，* DEGREE 不警告，* MM 报 E_DIM_MISMATCH）；count/center 不受影响', () => {
    const bare = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "slot", w: 8, d: 4, cx: 10, pattern: { mode: "polar", center: [0, 0], count: 6, step: 45 } }] })',
    )
    // 2026-12-26：裸数字角度按弧度读，静默无角度警告（只剩 w/d/cx 的长度告警）
    expect(bare.filter((w) => w.includes('(angle'))).toHaveLength(0)
    expect(bare.filter((w) => w.includes('"45"'))).toHaveLength(0)
    const unit = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "slot", w: 8 * MM, d: 4 * MM, cx: 10 * MM, pattern: { mode: "polar", count: 6, step: 45 * DEGREE } }] })',
    )
    expect(unit).toEqual([])
    // step 仍登记为角度：带 length 量纲直接报 E_DIM_MISMATCH
    expect(() =>
      warningsOf(
        'const s = cad.createSketch({ shapes: [{ kind: "slot", w: 8 * MM, d: 4 * MM, cx: 10 * MM, pattern: { mode: "polar", count: 6, step: 45 * MM } }] })',
      ),
    ).toThrow(/expected angle/)
  })

  it('overrides[].angle 是角度；sites 坐标是长度', () => {
    const bare = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 2, sites: [[10, 0], [20, 0]], overrides: [{ index: 1, angle: 30 }] }] })',
    )
    // angle: 30 按弧度读静默；只剩 r/sites 的 length 告警
    expect(bare.filter((w) => w.includes('(angle'))).toHaveLength(0)
    expect(bare.filter((w) => w.includes('"30"'))).toHaveLength(0)
    expect(bare.filter((w) => w.includes('"10"'))).toHaveLength(1)
    const unit = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 2 * MM, sites: [[10 * MM, 0 * MM]], overrides: [{ index: 0, angle: 30 * DEGREE }] }] })',
    )
    expect(unit).toEqual([])
    // overrides[].angle 仍登记为角度：带 length 量纲报 E_DIM_MISMATCH
    expect(() =>
      warningsOf(
        'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 2 * MM, sites: [[10 * MM, 0 * MM]], overrides: [{ index: 0, angle: 30 * MM }] }] })',
      ),
    ).toThrow(/expected angle/)
  })

  it('count / index 是纯数：裸数字不告警', () => {
    const w = warningsOf(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 2 * MM, pattern: { mode: "linear", count: 3, spacing: 20 * MM }, overrides: [{ index: 1, skip: true }] }] })',
    )
    expect(w).toEqual([])
  })
})
