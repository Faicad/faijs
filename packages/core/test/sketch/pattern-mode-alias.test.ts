/**
 * @vitest-environment node
 *
 * G4：`pattern` 的标签别名与未知键（方案 2026-12-14-common-sense-gaps §5.4）。
 *
 * 实测问题：`pattern: { kind: 'polar', count: 6 }` 报
 * `E_SKETCH_PATTERN_MODE: unknown pattern mode "undefined"`——用户按自己对
 * "类型/种类/模式"的理解选了一个词，系统却只认 `mode`。三个词在人的脑子里是
 * 同一个意思，无歧义，因此必须接受。
 *
 * 同时补上两处"错得不响"：
 * - 未知键（`cnt: 6` 打错成 `count`）以前被**静默忽略**，阵列退回 1 个实例；
 * - 报错文案只列合法值、不说"那我该怎么写"。
 *
 * 静态（`extractMetadata` 量纲检查）与运行时（`planInstances`）用同一张表
 * （`sketch/pattern-spec.ts`），所以两边报的错完全一致。
 */
import { describe, expect, it } from 'vitest'
import { extractMetadata, type OpDimMap } from '../../src/lang/metadata-extractor'
import { ParseError } from '../../src/lang/parse-error'
import { sketchDimSpec } from '../../src/sketch/dim-spec'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

const opDims: OpDimMap = { 'cad.createSketch': { spec: sketchDimSpec() } }

/**
 * 取一条静态诊断。
 *
 * `extractMetadata` 的量纲校验只有**抛出第一条**这一个出口（内部累积到
 * `ctx.dimErrors`、收尾 `throw allDimErrors[0]`，见 metadata-extractor.ts）；
 * 返回的 `UiMetadata` 上没有 `dimErrors` 字段。所以这里只接抛出。
 */
function staticError(body: string): { code?: string; message: string } | undefined {
  const code = `export default async (cad) => {\n  ${body}\n  return { shape: s }\n}`
  try {
    extractMetadata(code, { opDims })
    return undefined
  } catch (err) {
    if (err instanceof ParseError) return { code: err.code, message: err.message }
    throw err
  }
}

/** 断言没有静态诊断。 */
function expectNoStaticError(body: string): void {
  expect(staticError(body)).toBeUndefined()
}

/** 断言命中指定码，并返回文案。 */
function staticByCode(body: string, expected: string): string {
  const got = staticError(body)
  expect(got?.code, `expected ${expected}, got ${JSON.stringify(got)}`).toBe(expected)
  return got!.message
}

describe('G4 运行时：mode / kind / type 三个别名同义', () => {
  const sketch = (pattern: string) => [
    'let sk = cad.createSketch({',
    '  shapes: [',
    `    { kind: 'circle', r: 2, pattern: ${pattern} },`,
    '  ],',
    '})',
    'sk.keep()',
  ].join('\n')

  const check = (code: string) => {
    const runtime = new CadRuntime({ events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts, { cad: createApiNamespaceWithEditorOps() }, )
    return runtime.check(code)
  }

  it('mode: "grid" 的既有写法计数不变（2×2 = 4）', () => {
    const r = check(sketch("{ mode: 'grid', x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } }"))
    expect(r.ok).toBe(true)
    expect(r.instances).toEqual([{ shapeId: 's1', kind: 'circle', count: 4 }])
  })

  it('kind: "grid" 与 mode: "grid" 计数一致（别名归一）', () => {
    const viaMode = check(sketch("{ mode: 'grid', x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } }"))
    const viaKind = check(sketch("{ kind: 'grid', x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } }"))
    expect(viaKind.ok).toBe(true)
    expect(viaKind.instances).toEqual(viaMode.instances)
  })

  it('type: "polar" 计数 == count（大小写不敏感）', () => {
    expect(check(sketch("{ type: 'polar', count: 6 }")).instances).toEqual([
      { shapeId: 's1', kind: 'circle', count: 6 },
    ])
    expect(check(sketch("{ mode: 'Polar', count: 6 }")).instances).toEqual([
      { shapeId: 's1', kind: 'circle', count: 6 },
    ])
  })
})

describe('G4 静态：别名、冲突、未知键、未知模式', () => {
  const shape = (pattern: string) =>
    `const s = cad.createSketch({ shapes: [{ kind: 'circle', r: 2, pattern: ${pattern} }] })`

  it('kind: "polar" 不再报"unknown pattern mode"（且 step 仍按角度检查）', () => {
    expectNoStaticError(shape("{ kind: 'polar', count: 6 }"))
    // 别名走通后，step 的量纲检查仍然生效：裸数字按弧度读静默；带 length 量纲报 E_DIM_MISMATCH
    const meta = extractMetadata(
      `export default async (cad) => {\n  ${shape("{ type: 'polar', count: 6, step: 45 }")}\n}`,
      { opDims },
    )
    expect((meta.dimWarnings ?? []).filter((w) => w.message.includes('(angle'))).toEqual([])
    expect(staticError(shape("{ type: 'polar', count: 6, step: 45 * MM }"))?.code).toBe('E_DIM_MISMATCH')
  })

  it('两个别名给出不同值 → E_ARGS_CONFLICT（不猜哪个优先）', () => {
    const msg = staticByCode(shape("{ mode: 'linear', kind: 'polar', count: 6 }"), 'E_ARGS_CONFLICT')
    expect(msg).toMatch(/same slot/)
  })

  it('两个别名给出相同值 → 放行（重复声明，不算冲突）', () => {
    expectNoStaticError(shape("{ mode: 'polar', kind: 'polar', count: 6 }"))
  })

  it('未知键 → E_ARGS_UNKNOWN_KEY，文案列出该模式的合法键', () => {
    const msg = staticByCode(shape("{ kind: 'polar', count: 6, cnt: 3 }"), 'E_ARGS_UNKNOWN_KEY')
    expect(msg).toContain('cnt')
    expect(msg).toMatch(/center, count, step, rotate/)
  })

  it('未知模式 → E_SKETCH_PATTERN_MODE，文案列出合法集合 + 写法示例', () => {
    const msg = staticByCode(shape("{ kind: 'circular', count: 6 }"), 'E_SKETCH_PATTERN_MODE')
    expect(msg).toContain('linear | grid | polar')
    expect(msg).toMatch(/pattern: \{ mode: "polar"/)
  })

  it('标签是变量 → 不猜（静态放行，交给运行时）', () => {
    expectNoStaticError(`const m = 'polar'\n  ${shape('{ mode: m, count: 6 }')}`)
  })
})

describe('G4 运行时：未知键不再静默', () => {
  it('planInstances 直接拒绝未知键（不经脚本）', async () => {
    const { expandShapes } = await import('../../src/sketch/shapes')
    expect(() => expandShapes([{ kind: 'circle', r: 2, pattern: { mode: 'polar', count: 6, cnt: 3 } }] as never))
      .toThrow(/E_ARGS_UNKNOWN_KEY/)
  })

  it('冲突别名在运行时也报 E_ARGS_CONFLICT', async () => {
    const { expandShapes } = await import('../../src/sketch/shapes')
    expect(() => expandShapes([{ kind: 'circle', r: 2, pattern: { mode: 'linear', kind: 'polar', count: 6 } }] as never)).toThrow(/E_ARGS_CONFLICT/)
  })

  it('缺标签 → E_SKETCH_PATTERN_MODE 且文案给出写法', async () => {
    const { expandShapes } = await import('../../src/sketch/shapes')
    expect(() => expandShapes([{ kind: 'circle', r: 2, pattern: { count: 6 } }] as never))
      .toThrow(/E_SKETCH_PATTERN_MODE/)
  })
})
