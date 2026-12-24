/**
 * @vitest-environment node
 *
 * S5 — 改名 `sketch` → `createSketch`（2026-12-06 §15.6）。
 *
 * 三条必须同时成立，缺一条改名就是半成品：
 * 1. 规范名是 `createSketch`（`SKETCH_OP_NAME`，skill 文档生成器直接读它）；
 * 2. 旧名 `sketch` 与本体是**同一个函数对象**（别名，不是第二份实现）；
 * 3. 脚本面两个名字都能用（符号表收录），旧语句零修改。
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { Shape } from '../../src/shape/types'
import { asPartName } from '../../src/identity'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { SKETCH_OP_ALIASES, SKETCH_OP_NAME, createSketch, sketch } from '../../src/sketch/op'
import { shapeFromGeoms } from '../../src/sketch/faces'
import { expandShapes } from '../../src/sketch/shapes'
import { getFunctionSymbol } from '../../src/lang/symbol-table'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

async function exec(code: string): Promise<ExecutionResult> {
  return new CadRuntime({ events: { emit: () => {} } } as HostPorts, {
    cad: createApiNamespaceWithEditorOps(),
  }).execute(code)
}

describe('规范名与别名', () => {
  it('SKETCH_OP_NAME 是 createSketch，别名清单只有旧名 sketch', () => {
    expect(SKETCH_OP_NAME).toBe('createSketch')
    expect([...SKETCH_OP_ALIASES]).toEqual(['sketch'])
  })

  it('sketch 与 createSketch 是同一个函数对象（别名，不是第二份实现）', () => {
    expect(sketch).toBe(createSketch)
  })

  it('cad 面上两个键都指向同一可调用体', () => {
    const ns = createApiNamespaceWithEditorOps() as unknown as Record<string, unknown>
    expect(typeof ns.createSketch).toBe('function')
    expect(ns.sketch).toBe(ns.createSketch)
  })

  it('符号表收录两个名字（脚本面旧语句零修改）', () => {
    expect(getFunctionSymbol('createSketch')).toBeDefined()
    expect(getFunctionSymbol('sketch')).toBeDefined()
  })
})

/** 面在 XY 上的 x 跨度（rect w=10 → 10）。 */
function spanX(s: unknown): number {
  const positions = (s as { positions?: ArrayLike<number> }).positions
  if (!positions) throw new Error('expected a tessellated face, got a non-shape value')
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!
    if (x < lo) lo = x
    if (x > hi) hi = x
  }
  return hi - lo
}

describe('脚本面两条路径都出几何', () => {
  it("cad.createSketch({ shapes }) 出 10×10 的面", async () => {
    const r = await exec("const p = cad.createSketch({ plane: 'XY', shapes: [{ kind: 'rect', w: 10, d: 10 }] })")
    expect(r.failedAt).toBeUndefined()
    expect(spanX(r.outputs.get(asPartName('p'))!)).toBeCloseTo(10, 4)
  })

  it("旧名 cad.sketch({ shapes }) 仍然可用（别名不产生第二条路径）", async () => {
    const r = await exec("const p = cad.sketch({ plane: 'XY', shapes: [{ kind: 'rect', w: 10, d: 10 }] })")
    expect(r.failedAt).toBeUndefined()
    expect(spanX(r.outputs.get(asPartName('p'))!)).toBeCloseTo(10, 4)
  })
})

describe('库面直调：geoms / constraints / as / plane 四个入参', () => {
  const GEOMS = expandShapes([{ kind: 'rect', w: 20, d: 10 }]).geoms

  it("geoms + constraints + as:'face' + plane:'XZ' —— 解算、构面、放到 XZ", async () => {
    const face = (await createSketch({
      geoms: GEOMS,
      constraints: [{ kind: 'horizontal', of: { tag: GEOMS[0]!.tag } }],
      as: 'face',
      plane: 'XZ',
    })) as Shape
    expect(face.positions.length).toBeGreaterThan(0)
    // XZ 平面：法向 +Y ⇒ 所有顶点 y 相同（放在 y=0）
    const ys = new Set<number>()
    for (let i = 1; i < face.positions.length; i += 3) ys.add(Math.round(face.positions[i]! * 1e6) / 1e6)
    expect([...ys]).toEqual([0])
  })

  it("as:'wire' 走同一条 op —— 产物是 curve（外环），不是面", async () => {
    const wireShape = (await createSketch({ geoms: GEOMS, as: 'wire', plane: 'XY' })) as Shape
    expect((wireShape as unknown as { kind?: string }).kind).toMatch(/^(wire|edge|curve)$/)
  })

  it('shapeFromGeoms 与 op 的 as-authored 分支给出同一个面（同一构面核心）', async () => {
    const viaOp = (await createSketch({ geoms: GEOMS, plane: 'XY' })) as Shape
    const viaHelper = shapeFromGeoms(GEOMS, 'face', 'XY')
    expect(viaHelper.positions.length).toBe(viaOp.positions.length)
    expect(spanX(viaHelper)).toBeCloseTo(spanX(viaOp), 6)
  })
})
