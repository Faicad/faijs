/**
 * @vitest-environment node
 *
 * S1 — 草图求解改为**静态触发**（2026-12-06 设计 §4/§5/§9.1）。
 *
 * 判据只有一条：`constraints.length === 0`（用户约束）→ 按作者坐标直接用，
 * **不装载 planegcs**；非空 → 求解。测试用「注入一个必炸的 solver factory」
 * 来证明「没装载」，并用同一注入下的失败证明「注入确实生效」。
 */
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import type { Shape } from '../../src/shape/types'
import { sketch } from '../../src/sketch/op'
import { beginSketch } from '../../src/api/sketch-builder'
import { solveSketch } from '../../src/sketch/solve'
import { solveModeOf } from '../../src/sketch/canonical'
import { _resetSketchSolver, setSketchSolverInitFn } from '../../src/sketch/solver-loader'
import { setSketchDiagnosticSink, setSketchWarningSink } from '../../src/sketch/op'
import type { SketchConstraint, SketchGeom } from '../../src/sketch/canonical'

const SOLVER_MUST_LOAD = 'E_TEST_SOLVER_MUST_LOAD'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode: 'brep' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

beforeEach(() => {
  _resetSketchSolver()
})

afterEach(() => {
  _resetSketchSolver()
  setSketchDiagnosticSink(null)
  setSketchWarningSink(null)
})

/** 装一个「一被调用就爆炸」的求解器工厂。 */
function poisonSolver(): void {
  setSketchSolverInitFn(() => {
    throw new Error(SOLVER_MUST_LOAD)
  })
}

const LINE_GEOMS: SketchGeom[] = [
  { tag: 'b', kind: 'line', x1: 0, y1: 0, x2: 80, y2: 0 },
  { tag: 'r', kind: 'line', x1: 80, y1: 0, x2: 80, y2: 50 },
  { tag: 't', kind: 'line', x1: 80, y1: 50, x2: 0, y2: 50 },
  { tag: 'l', kind: 'line', x1: 0, y1: 50, x2: 0, y2: 0 },
]

function positionsOf(s: Shape): number[] {
  return Array.from(s.positions as ArrayLike<number>)
}

describe('静态触发：零用户约束不装载求解器', () => {
  it('shapes-only rect 在「求解器必炸」的注入下成功，面积为 60×40', async () => {
    poisonSolver()
    const face = (await sketch({
      plane: 'XY',
      shapes: [{ kind: 'rect', w: 60, d: 40 }],
    })) as Shape
    expect(face.positions.length).toBeGreaterThan(0)
    // 按作者坐标直接构面：宽高不经过求解器的任何归一化
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (let i = 0; i < face.positions.length; i += 3) {
      const x = face.positions[i]!, y = face.positions[i + 1]!
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    expect(maxX - minX).toBeCloseTo(60, 9)
    expect(maxY - minY).toBeCloseTo(40, 9)
  })

  it('同一条注入下，带一条约束必须真的去装载求解器（证明上面的成功不是注入没生效）', async () => {
    poisonSolver()
    await expect(
      sketch({
        plane: 'XY',
        geoms: LINE_GEOMS,
        constraints: [{ kind: 'horizontal', of: { tag: 'b' } }] as SketchConstraint[],
      }),
    ).rejects.toThrow(SOLVER_MUST_LOAD)
  })

  it('笔链在无求解器环境成功（beginSketch 走同一条 op）', async () => {
    poisonSolver()
    const face = (await beginSketch('XY')
      .moveTo(0, 0).lineTo(40, 0).lineTo(40, 20).lineTo(0, 20).close()
      .build()) as Shape
    expect(face.positions.length).toBeGreaterThan(0)
  })

  it('solveModeOf：只有用户约束会触发求解', () => {
    expect(solveModeOf([])).toBe('as-authored')
    expect(solveModeOf([{ kind: 'horizontal', of: { tag: 'b' } } as SketchConstraint])).toBe('solve')
  })
})

describe('external 在零约束草图里的处置', () => {
  it('接受、忽略、产物逐字不变，且恰好一条 sketch:external-unused 警告', async () => {
    const warnings: string[] = []
    setSketchWarningSink((w) => warnings.push(w.code))

    const plain = (await sketch({ plane: 'XY', shapes: [{ kind: 'rect', w: 60, d: 40 }] })) as Shape
    const withExternal = (await sketch({
      plane: 'XY',
      shapes: [{ kind: 'rect', w: 60, d: 40 }],
      external: [{ geoId: -3, polyline: [[0, 0], [10, 0]] }],
    })) as Shape

    expect(positionsOf(withExternal)).toEqual(positionsOf(plain))
    expect(warnings).toEqual(['sketch:external-unused'])
  })

  it('有用户约束时 external 不被当成「未使用」（不产生该警告）', async () => {
    const warnings: string[] = []
    setSketchWarningSink((w) => warnings.push(w.code))
    await sketch({
      plane: 'XY',
      geoms: LINE_GEOMS,
      constraints: [{ kind: 'horizontal', of: { tag: 'b' } }] as SketchConstraint[],
      external: [{ geoId: -3, polyline: [[0, 0], [10, 0]] }],
    })
    expect(warnings).toEqual([])
  })
})

describe('solveSketch 短路与诊断白名单', () => {
  it('空约束短路：status=as-authored、dof=-1，且不需要任何 solver 选项', async () => {
    const out = await solveSketch(LINE_GEOMS, [])
    expect(out.status).toBe('as-authored')
    expect(out.converged).toBe(true)
    expect(out.dof).toBe(-1)
  })

  it('as-authored 不进诊断 sink；underconstrained 进', async () => {
    const seen: string[] = []
    setSketchDiagnosticSink((o) => seen.push(o.status))

    await sketch({ plane: 'XY', shapes: [{ kind: 'rect', w: 60, d: 40 }] })
    expect(seen).toEqual([])

    await sketch({
      plane: 'XY',
      geoms: LINE_GEOMS,
      constraints: [{ kind: 'horizontal', of: { tag: 'b' } }] as SketchConstraint[],
    })
    expect(seen).toEqual(['underconstrained'])
  })
})
