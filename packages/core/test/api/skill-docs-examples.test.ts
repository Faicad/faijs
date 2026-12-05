/**
 * S6-4（A6，2026-12-05）：草图示例真的进了线上手册。
 *
 * `@example` 是**唯一**会到达模型写法的部分（手册由 `scripts/gen-skill-docs.ts` 从
 * `sketch/op.ts` 的 JSDoc 生成）。所以这里直接跑生成器、切出 `## Sketch` 一节，
 * 钉住：13 个图元种类各一条示例、三条全链金样例都在这一节里。
 *
 * Run: npx vitest run test/api/skill-docs-examples.test.ts --maxWorkers=1
 */
import { describe, it, expect } from 'vitest'
import { generateApiReference } from '../../../../scripts/gen-skill-docs'

/** 取出 `## Sketch` 一节（到下一个二级标题为止）。 */
function sketchSection(doc: string): string {
  const start = doc.indexOf('## Sketch')
  expect(start, 'generated doc has no `## Sketch` section').toBeGreaterThanOrEqual(0)
  const rest = doc.slice(start + '## Sketch'.length)
  const end = rest.search(/\n## /)
  return end < 0 ? rest : rest.slice(0, end)
}

describe('S6-4 草图示例进手册', () => {
  const section = sketchSection(generateApiReference('occt'))

  it('13 个图元种类各一条示例（在 Sketch 一节内）', () => {
    const kinds = [
      'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
      'line', 'polyline', 'arc', 'bspline', 'point', 'close',
    ]
    for (const kind of kinds) {
      expect(section, `missing example for ${kind}`).toContain(`// ${kind} —`)
    }
  })

  it('示例教的是链式写法（位置参数 / hole / extrude），不是对象字面量堆叠', () => {
    expect(section).toContain("cad.beginSketch('XY')")
    expect(section).toContain('sk.rect(60, 40)')
    expect(section).toContain('{ hole: true }')
    expect(section).toContain('sk.extrude(10)')
  })

  it('三条全链金样例都在：板件带孔 / 长圆槽按位置表 / 草图当扫掠脊柱', () => {
    expect(section).toContain('金样例①')
    expect(section).toContain('金样例②')
    expect(section).toContain('金样例③')
    // ③ 必须把 as:'wire' 与 sweep 的接线写出来（这是最容易写错的一条链）。
    expect(section).toContain("as: 'wire'")
    expect(section).toContain('cad.sweep(section, path)')
  })
})
