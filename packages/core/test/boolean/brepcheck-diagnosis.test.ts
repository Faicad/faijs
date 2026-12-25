/**
 * WP1.1: BRepCheck 子原因诊断探针固化（真实 OCCT 内核，M2 几何链）
 *
 * `occt-wasm` 5.6.0 只暴露 `isValid(shape): boolean` 与 `fixShape(shape)`，没有
 * `BRepCheck_Analyzer` 的逐条子码出口。因此「isValid=false 究竟是 pcurve/3D 曲线
 * 公差假阳性，还是开放边/非流形/壳方向问题」必须通过可重复的内核诊断来定性：
 * 逐阶段对比 isValid、体积、边-面邻接计数（open_edges/non_manifold_edges）、
 * `isWatertightBrep`、BREP 容差，以及 `fixShape` 前后不变量。
 *
 * 两值并钉（方案基线 cdd666c0 → 当前）：
 * - M2 名册：基线 `V=1460.00/W=no`（无 BV 字段）→ 现在 `V=1460.00/W=ok/BV=ok`；
 * - 直接 OCCT `fuseAll` + `cut` 各阶段：闭合拓扑、无开放/非流形边、体积精确，
 *   `fixShape` 只做参数化规范化（返回新句柄但体积与拓扑计数逐位不变）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { inspectTopologyCounts } from '../../src/api/internal/shape-health'
import { isWatertightBrep } from '../../src/measurement/brep-watertight'
import { inspectTolerances } from '../../src/measurement/tolerance-report'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { measureTerminals, formatMeasurementRoster } from '../../src/measurement/measure-roster'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)
afterAll(() => { __resetEngineRegistriesForTests() })

const M2_SCRIPT = `
  const a = cad.box(10 * MM, 10 * MM, 10 * MM)
  const b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [5 * MM, 0, 0] })
  const u = cad.union(a, b)
  const d = cad.subtract(u, cad.box(2 * MM, 2 * MM, 20 * MM, { pnt: [2 * MM, 4 * MM, -5 * MM] }))
`

type OcctKernel = Awaited<ReturnType<typeof createOcctPrimitives>>

function diagnose(kernel: OcctKernel, handle: ReturnType<OcctKernel['fuseAll']>) {
  return {
    valid: kernel.isValid(handle),
    volume: kernel.getVolume(handle),
    topo: inspectTopologyCounts(kernel, handle),
    watertight: isWatertightBrep(kernel, handle),
    tol: inspectTolerances(kernel, handle),
  }
}

describe('WP1.1: M2 BRepCheck 子原因诊断（闭合拓扑 / 公差类，而非自由边或壳方向）', () => {
  it('OCCT fuseAll + cut 各阶段闭合、无开放/非流形边，fixShape 只做参数化规范化', async () => {
    const k = await createOcctPrimitives()
    const p = (x: number, y: number, z: number) => ({ x, y, z })
    const a = k.makeBoxFromCorners(p(0, 0, 0), p(10, 10, 10))
    const b = k.makeBoxFromCorners(p(5, 0, 0), p(15, 10, 10))
    const hole = k.makeBoxFromCorners(p(2, 4, -5), p(4, 6, 15))

    const union = k.fuseAll([a, b])
    const u = diagnose(k, union)
    expect(u.valid).toBe(true)
    expect(u.volume).toBeCloseTo(1500, 6)
    expect(u.topo.open_edges).toBe(0)
    expect(u.topo.non_manifold_edges).toBe(0)
    expect(u.watertight).toBe(true)
    expect(u.tol.max_edge).toBeLessThanOrEqual(1e-7)

    const cut = k.cut(union, hole)
    const d = diagnose(k, cut)
    expect(d.valid).toBe(true)
    expect(d.volume).toBeCloseTo(1460, 6)
    expect(d.topo.open_edges).toBe(0)
    expect(d.topo.non_manifold_edges).toBe(0)
    expect(d.topo.shell_count).toBe(1)
    expect(d.watertight).toBe(true)
    expect(d.tol.max_edge).toBeLessThanOrEqual(1.5e-7)

    const fixed = (k as unknown as { fixShape: (h: typeof cut) => typeof cut }).fixShape(cut)
    const f = diagnose(k, fixed)
    expect(fixed).not.toBe(cut)
    expect(f.valid).toBe(true)
    expect(f.watertight).toBe(true)
    expect(f.topo).toEqual(d.topo)
    expect(Math.abs(f.volume - d.volume) / Math.max(1, Math.abs(d.volume))).toBeLessThan(1e-9)
  }, 120000)

  it('M2 脚本名册 W=ok/BV=ok，主路径不再出现基线 W=no', async () => {
    const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
    const r = await new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(`${M2_SCRIPT}
      d.keep()
    `)
    expect(r.failedAt).toBeUndefined()
    const roster = measureTerminals({
      terminals: r.terminals ?? [],
      outputs: r.outputs as ReadonlyMap<string, { positions?: Float32Array }>,
      brepSolids: r.brepSolids,
      hiddenNames: new Set(['a', 'b', 'u']),
    })
    expect(formatMeasurementRoster(roster)).toContain('V=1460.00/W=ok/BV=ok')
    const k = await createOcctPrimitives()
    for (const entry of r.brepSolids?.values() ?? []) {
      expect(k.isValid(entry.solid)).toBe(true)
      expect(isWatertightBrep(k, entry.solid)).toBe(true)
    }
  }, 120000)
})
