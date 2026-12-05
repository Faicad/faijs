/**
 * sketch-handle-ref — 句柄引用（A4，S5-1…S5-3，2026-12-05）。
 *
 * `let r = sk.rect(60, 40)` 返回的对象既是 builder（可继续链式）也是这条矩形**可序列化**
 * 的引用：`r.corner(0)` / `r.edge(0)` 是普通对象 `{ of: { shape, handle, index } }`，
 * 因此 `check` 与语句元数据都看得见；解析发生在 `expandShapes`（`at`/`sites` → 坐标）与
 * `op.brep`（约束 `of`/`a`/`b` → tag 引用）。
 *
 * 角序用 `expandShapes` 的**展开坐标**直接钉（不靠面积间接推）：`rect` 的
 * `corner(0..3)` = 左下 → 右下 → 右上 → 左上（数学坐标，y 向上）。
 *
 * Run: npx vitest run test/api/sketch-handle-ref.test.ts --maxWorkers=1
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { asPartName } from '../../src/identity'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { beginSketch } from '../../src/api/sketch-builder'
import { expandShapes, resolveConstraintRefs, type ShapeHandleRef } from '../../src/sketch/shapes'
import type { SketchConstraint } from '../../src/sketch/canonical'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

async function run(script: string): Promise<ExecutionResult> {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
  return runtime.execute(script)
}

function areaOf(result: ExecutionResult, part: string): number {
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `no brep product for ${part}`).toBeTruthy()
  return brep!.kernel.getSurfaceArea(brep!.solid)
}

/** 展开后某个 circle 实例的圆心（按出现顺序）。 */
function circleCentres(shapes: Parameters<typeof expandShapes>[0]) {
  return expandShapes(shapes)
    .geoms.filter((g) => g.kind === 'circle')
    .map((g) => [g.cx, g.cy])
}

describe('S5 句柄引用（A4）：引用对象与角序', () => {
  it('图元方法返回的既是 builder 也是可序列化引用（of.shape 就是 tag）', () => {
    const sk = beginSketch('XY')
    const r = sk.rect(60, 40)
    expect(r.of).toEqual({ shape: 'g0' })
    expect(r.corner(2)).toEqual({ of: { shape: 'g0', handle: 'corner', index: 2 } })
    // 序列化往返：check / 语句元数据看到的就是这个对象。
    expect(JSON.parse(JSON.stringify(r.corner(2)))).toEqual(r.corner(2))
    // 链式照旧：下一个图元是新的 tag，不是同一个引用。
    const c = r.circle(5)
    expect(c.of).toEqual({ shape: 'g1' })
    // 显式 tag 沿用。
    expect(sk.circle(3, { tag: 'hole' }).of).toEqual({ shape: 'hole' })
  })

  it('rect 的 corner(0..3) = 左下 → 右下 → 右上 → 左上', () => {
    const centres = (index: number) =>
      circleCentres([
        { kind: 'rect', w: 60, d: 40, tag: 'g0' },
        { kind: 'circle', r: 1, tag: 'c', at: { of: { shape: 'g0', handle: 'corner', index } } } as never,
      ])
    expect(centres(0)).toEqual([[-30, -20]])
    expect(centres(1)).toEqual([[30, -20]])
    expect(centres(2)).toEqual([[30, 20]])
    expect(centres(3)).toEqual([[-30, 20]])
  })

  it('sites 接受引用：两个 construction 圆心 → 两条实例坐标', () => {
    const expanded = expandShapes([
      { kind: 'circle', r: 1, tag: 'a1', cx: -20, cy: 0, construction: true },
      { kind: 'circle', r: 1, tag: 'a2', cx: 20, cy: 0, construction: true },
      {
        kind: 'circle',
        r: 2,
        tag: 'h',
        mode: 's',
        sites: [
          { of: { shape: 'a1', handle: 'center' } },
          { of: { shape: 'a2', handle: 'center' } },
        ],
      } as never,
    ])
    const holes = expanded.sites.filter((s) => s.tag.startsWith('h'))
    expect(holes.map((s) => [s.x, s.y])).toEqual([[-20, 0], [20, 0]])
  })

  it('约束 of 接受 edge 引用 → 解析成该形状第 k 条边的 tag', () => {
    const shapes = [{ kind: 'rect', w: 60, d: 40, tag: 'g0' } as never]
    const ref = { of: { shape: 'g0', handle: 'edge', index: 2 } } as unknown as ShapeHandleRef
    const [resolved] = resolveConstraintRefs([{ kind: 'length', of: ref, value: 80 } as never], shapes)
    expect((resolved as { of: { tag: string } }).of).toEqual({ tag: 'g0.2' })
    // 字符串 tag 原样通过（存量脚本不受影响）。
    const [untouched] = resolveConstraintRefs([{ kind: 'length', of: { tag: 'g0.2' }, value: 80 } as never], shapes)
    expect((untouched as { of: { tag: string } }).of).toEqual({ tag: 'g0.2' })
  })

  it('错误码：越界手柄 / 点手柄当元素 / 引用不存在的形状 / 引用未落位', () => {
    const rect = [{ kind: 'rect', w: 60, d: 40, tag: 'g0' } as never]

    expect(() =>
      expandShapes([...rect, { kind: 'circle', r: 1, at: { of: { shape: 'g0', handle: 'corner', index: 9 } } } as never]),
    ).toThrow(/E_SKETCHC_HANDLE_BAD_INDEX/)

    expect(() =>
      resolveConstraintRefs(
        [{ kind: 'length', of: { of: { shape: 'g0', handle: 'corner', index: 0 } } as never, value: 80 } as SketchConstraint],
        rect,
      ),
    ).toThrow(/E_SKETCHC_HANDLE_NOT_AN_ELEMENT/)

    expect(() =>
      expandShapes([{ kind: 'circle', r: 1, at: { of: { shape: 'nope', handle: 'center' } } } as never]),
    ).toThrow(/E_SKETCHC_REF_UNKNOWN_SHAPE/)

    // 被引用的形状在后文才声明 → 引用读不到已落位的位置，显式拒绝而不是猜一个。
    expect(() =>
      expandShapes([
        { kind: 'circle', r: 1, at: { of: { shape: 'later', handle: 'center' } } } as never,
        { kind: 'circle', r: 1, tag: 'later' },
      ]),
    ).toThrow(/E_SKETCHC_REF_NOT_SETTLED/)
  })
})

describe('S5 句柄引用（A4）：端到端', () => {
  beforeAll(async () => {
    await registerOcctBrepEngine()
  }, 120_000)

  it('S5-1 孔用 center() 定位（轮廓内）→ 面积 2400 − 9π', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'let r = sk.rect(60, 40)',
        'sk.circle(3, { at: r.center(), hole: true })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBeCloseTo(2400 - Math.PI * 9, 2)
  }, 120_000)

  it('S5-2 of: r.edge(0) 的 length 约束 = 80，与手写 { tag: "g0.0" } 结果逐字相等', async () => {
    const viaHandle = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'let r = sk.rect(60, 40)',
        'sk.constraint({ kind: "length", of: r.edge(0), value: 80 })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    const viaTag = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'sk.constraint({ kind: "length", of: { tag: "g0.0" }, value: 80 })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(viaHandle.failedAt, viaHandle.failedAt?.message).toBeUndefined()
    expect(viaTag.failedAt, viaTag.failedAt?.message).toBeUndefined()
    // 底边拉到 80、高仍 40（矩形形状约束把对角关系保持住）。
    expect(areaOf(viaHandle, 'f')).toBeCloseTo(80 * 40, 2)
    expect(areaOf(viaHandle, 'f')).toBe(areaOf(viaTag, 'f'))
  }, 120_000)

  it('S5-3 sites 用引用取位置 → 两个孔，面积 2400 − 8π', async () => {
    const result = await run(
      [
        'let sk = cad.beginSketch("XY")',
        'sk.rect(60, 40)',
        'let a1 = sk.circle(1, { at: [-20, 0], construction: true })',
        'let a2 = sk.circle(1, { at: [20, 0], construction: true })',
        'sk.circle(2, { sites: [a1.center(), a2.center()], hole: true, tag: "h" })',
        'let f = sk.build()',
        'f.keep()',
      ].join('\n'),
    )
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(areaOf(result, 'f')).toBeCloseTo(2400 - 2 * Math.PI * 4, 1)
  }, 120_000)
})
