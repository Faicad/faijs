/**
 * @vitest-environment node
 *
 * AI 直觉兼容层（WP-1/3/4/6/7/8/11）验收：
 * - 选项别名与多输入形态（向量对象/数组、布尔多输入、平面 origin/direction）；
 * - cylinder/cone dir 定向；
 * - split 无效果告警；validateSolid 拓扑计数；exportStep mesh 回落告警；
 * - evolution 公共 API；upTo 非平面目标护栏；
 * - sections 弧段派生字段（x1/y1/x2/y2/xm/ym/sweepDeg）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import type { ExecutionMode } from '../support/modes'
import { sections } from '../../src/api/sections/sections'

const SQUARE_SKETCH =
  'cad.profile({ contours: [{ segments: [ ' +
  '{ kind: "line", x1: -10, y1: -10, x2: 10, y2: -10 }, ' +
  '{ kind: "line", x1: 10, y1: -10, x2: 10, y2: 10 }, ' +
  '{ kind: "line", x1: 10, y1: 10, x2: -10, y2: 10 }, ' +
  '{ kind: "line", x1: -10, y1: 10, x2: -10, y2: -10 } ] }] })'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

async function useOcct(): Promise<void> {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}

function makeRuntime(_mode: ExecutionMode): CadRuntime {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() })
}

function exec(mode: ExecutionMode, code: string): Promise<ExecutionResult> {
  return makeRuntime(mode).execute(code)
}

async function shapeOf(mode: ExecutionMode, code: string, part: string): Promise<Shape> {
  const result = await exec(mode, code)
  if (result.failedAt) {
    throw new Error(`execution failed at ${result.failedAt.callee}: ${result.failedAt.message}`)
  }
  const s = result.outputs.get(asPartName(part))
  if (!s) throw new Error(`no output for ${part}`)
  return s as Shape
}

function bboxOf(s: Shape) {
  return getBrepApi().getBoundingBox(brepOf(s) as never)
}

function volOf(s: Shape): number {
  return getBrepApi().getVolume(brepOf(s) as never)
}

describe('AI 直觉兼容层（WP-1/3/4/6/7/8/11）', () => {
  it('cylinder dir:[1,0,0] 沿 X 定向，bbox/体积正确（WP-8）', async () => {
    await useOcct()
    const s = await shapeOf(
      'brep',
      `const a = cad.cylinder(5, 10, { pnt: [0, 0, 0], dir: [1, 0, 0] })\nlet part1 = a\n`,
      'part1',
    )
    const b = bboxOf(s)
    expect(b.xmin).toBeCloseTo(0, 5)
    expect(b.xmax).toBeCloseTo(10, 5)
    expect(b.ymin).toBeCloseTo(-5, 5)
    expect(b.ymax).toBeCloseTo(5, 5)
    expect(volOf(s)).toBeCloseTo(Math.PI * 25 * 10, 1)
  })

  it('cylinder 方向别名 direction 与 dir 等价（WP-8/11）', async () => {
    await useOcct()
    const a = await shapeOf('brep', `let part1 = cad.cylinder(3, 8, { pnt: [1, 2, 3], dir: [0, 1, 0] })\n`, 'part1')
    const b = await shapeOf('brep', `let part1 = cad.cylinder(3, 8, { pnt: [1, 2, 3], direction: [0, 1, 0] })\n`, 'part1')
    expect(volOf(b)).toBeCloseTo(volOf(a), 6)
    const bb = bboxOf(b)
    expect(bb.ymin).toBeCloseTo(2, 5)
    expect(bb.ymax).toBeCloseTo(10, 5)
  })

  it('布尔多输入形态：数组 / 单元素 / {base,tools} 等价（WP-11）', async () => {
    await useOcct()
    const code = (expr: string) =>
      `const a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })\n` +
      `const b = cad.box(5, 5, 5, { pnt: [5, 5, 5] })\n` +
      `const c = cad.box(2, 2, 2, { pnt: [5, 5, 5] })\n` +
      `let part1 = ${expr}\n`
    const s1 = await shapeOf('brep', code(`cad.subtract(a, [b, c])`), 'part1')
    const s2 = await shapeOf('brep', code(`cad.subtract(a, b, c)`), 'part1')
    const s3 = await shapeOf('brep', code(`cad.subtract({ base: a, tools: [b, c] })`), 'part1')
    expect(volOf(s1)).toBeCloseTo(1000 - 125, 3)
    expect(volOf(s2)).toBeCloseTo(volOf(s1), 6)
    expect(volOf(s3)).toBeCloseTo(volOf(s1), 6)
  })

  it('选项别名冲突抛 E_OPTION_CONFLICT 并提示标准写法（WP-11）', async () => {
    await useOcct()
    const bad = await exec(
      'brep',
      `let part1 = cad.cylinder(3, 8, { dir: [0, 0, 1], direction: [1, 0, 0] })\n`,
    )
    expect(bad.failedAt).toBeDefined()
    expect(bad.failedAt!.message).toMatch(/E_OPTION_CONFLICT/)
  })

  it('splitByPlane 接受 origin/direction 别名（WP-7）', async () => {
    await useOcct()
    const s = await shapeOf(
      'brep',
      `const a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
const { positive, negative } = cad.splitByPlane(a, { origin: [5, 0, 0], direction: [1, 0, 0] })
let part1 = positive
`,
      'part1',
    )
    expect(s).toBeDefined()
  })

  it('upTo 非平面目标抛 E_UP_TO_NONPLANAR_TARGET 并给出改写（WP-3）', async () => {
    await useOcct()
    const bad = await exec(
      'brep',
      `const base = cad.cylinder(20, 10, { pnt: [0, 0, 0] })
const f0 = ${SQUARE_SKETCH}
let part1 = cad.extrude(f0, { upTo: cad.face(base, '%CYLINDER'), baseFeature: base })
`,
    )
    expect(bad.failedAt).toBeDefined()
    expect(bad.failedAt!.message).toMatch(/E_UP_TO_NONPLANAR_TARGET/)
    expect((bad.failedAt as unknown as { hint?: string }).hint ?? JSON.stringify(bad.failedAt)).toMatch(/length|through|plane/)
  })

  it('evolution 公共 API 返回 lineage 诊断（Phase 2 ShapeEvolution）', async () => {
    await useOcct()
    const s = await shapeOf(
      'brep',
      `const a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
const b = cad.box(4, 4, 4, { pnt: [2, 2, 2] })
let part1 = cad.subtract(a, b)
`,
      'part1',
    )
    const cad = createApiNamespaceWithEditorOps() as unknown as { evolution(shape: Shape): Record<string, unknown> }
    const evo = cad.evolution(s)
    expect(evo).toBeDefined()
    expect(evo.shape).toBe(s)
    expect(evo.op).toBe('subtract')
    expect(Array.isArray(evo.incoming)).toBe(true)
    expect(evo.generated).toBeDefined()
  })
  it('validateSolid 报告拓扑计数（WP-6）', async () => {
    await useOcct()
    const s = await shapeOf('brep', `let part1 = cad.box(10, 10, 10)\n`, 'part1')
    const cad = createApiNamespaceWithEditorOps()
    const rep = (cad as unknown as { validateSolid(s: Shape): Record<string, unknown> }).validateSolid(s)
    expect(rep.face_count).toBe(6)
    expect(rep.vertex_count).toBe(8)
    expect(rep.open_edges).toBe(0)
    expect(rep.non_manifold_edges).toBe(0)
  })

  it('split 无效果（空工具）发 W_SPLIT_NO_EFFECT 告警（WP-7）', async () => {
    await useOcct()
    const r = await exec(
      'brep',
      `const a = cad.box(10, 10, 10)
let part1 = cad.split(a, { tools: [] })
`,
    )
    expect(r.failedAt).toBeUndefined()
    const entries = (r as unknown as { infoEntries?: Array<{ code: string }> }).infoEntries ?? []
    expect(entries.some((e) => e.code === 'W_SPLIT_NO_EFFECT')).toBe(true)
  })

  it('sections 弧段带端点/中点/sweepDeg 派生字段（WP-9）', async () => {
    await useOcct()
    const s = await shapeOf('brep', `let part1 = cad.cylinder(10, 20, { pnt: [0, 0, 0] })\n`, 'part1')
    const sec = sections(s, { plane: { axis: 'z' }, levels: [10] })
    const seg = sec.levels[0]!.rings[0]!.segments?.find((x) => x.kind === 'arc')
    expect(seg).toBeDefined()
    if (seg && seg.kind === 'arc') {
      expect(typeof seg.sweepDeg).toBe('number')
      expect(seg.sweepDeg).toBeCloseTo(360, 6)
      expect(typeof seg.xm).toBe('number')
      expect(Math.abs(seg.xm)).toBeLessThanOrEqual(Math.abs(seg.cx) + seg.r + 0.001)
    }
  })
})