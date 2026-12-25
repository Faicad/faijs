/**
 * @vitest-environment node
 *
 * F8：sweepRaw Pappus 守卫只对普通等截面正交扫掠启用。
 *
 * - 缩放律、引导线（auxSpine / orientation:'auxiliary'）与支撑面（support）会改变截面
 *   或参考系假设，守卫跳过，不把合法扫掠误杀为体积不符；
 * - 普通等截面扫掠（含 fixed / fixedUp / frenet 在圆弧脊柱上：探针实测均满足 V = A·L）
 *   仍执行守卫；显式 `law: 'none'` 不误关守卫。
 *
 * Run: npx vitest run test/api/sweep-pappus-guard.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { shouldApplyPappusGuard, type SweepRawOptions } from '../../src/api/sweep-advanced'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120_000)
afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
const exec = (code: string): Promise<ExecutionResult> =>
  new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)

async function runAndGet(code: string, name: string): Promise<Shape> {
  const r = await exec(code)
  if (r.failedAt) throw new Error(`failed at ${r.failedAt.callee}: ${r.failedAt.message}`)
  const s = r.outputs.get(asPartName(name))
  if (!s) throw new Error(`missing output ${name}`)
  return s as Shape
}

const ARC_SPINE = 'cad.wireFromEdges([cad.circleArc([0,0,0], [0,0,1], 10, 0, DEGREE(90))])'

describe('shouldApplyPappusGuard：仅普通等截面正交扫掠启用', () => {
  const shape = {} as Shape
  const cases: Array<[string, SweepRawOptions | undefined, boolean]> = [
    ['无选项', undefined, true],
    ['空选项', {}, true],
    ['显式 law:none', { law: 'none' }, true],
    ['law:linear', { law: 'linear' }, false],
    ['law:sCurve', { law: 'sCurve' }, false],
    ['orientation:auxiliary', { orientation: 'auxiliary' }, false],
    ['auxSpine', { auxSpine: shape }, false],
    ['support', { support: shape }, false],
    ['orientation:fixed', { orientation: 'fixed' }, true],
    ['orientation:fixedUp', { orientation: 'fixedUp' }, true],
    ['orientation:frenet', { orientation: 'frenet' }, true],
    ['auxSpine + law:none', { auxSpine: shape, law: 'none' }, false],
    ['support + law:none', { support: shape, law: 'none' }, false],
    ['fixedUp + up', { orientation: 'fixedUp', up: [0, 0, 1] }, true],
  ]
  for (const [label, opts, expected] of cases) {
    it(`${label} → ${expected}`, () => {
      expect(shouldApplyPappusGuard(opts)).toBe(expected)
    })
  }
})

describe('F8 非 Pappus 模式不误杀', () => {
  it('90° 圆弧脊柱 + fixed/fixedUp/frenet：探针确认仍满足 V = A·L，守卫放行且体积一致', async () => {
    const expected = 4 * (Math.PI * 10 / 2)
    for (const orientation of ['fixed', 'fixedUp', 'frenet'] as const) {
      const p = await runAndGet(
        `const sec = cad.profile({ contours: [{ closed: true, segments: [\n` +
        `{ kind: 'line', x1: -1, y1: -1, x2: 1, y2: -1 },\n` +
        `{ kind: 'line', x1: 1, y1: -1, x2: 1, y2: 1 },\n` +
        `{ kind: 'line', x1: 1, y1: 1, x2: -1, y2: 1 },\n` +
        `{ kind: 'line', x1: -1, y1: 1, x2: -1, y2: -1 },\n` +
        `] }] })\n` +
        `const spine = ${ARC_SPINE}\n` +
        `const p = cad.sweepRaw(sec, spine, { orientation: '${orientation}', autoPlace: true })\n`,
        'p',
      )
      const vol = Math.abs(getBrepApi().getVolume(brepOf(p) as never))
      expect(vol, orientation).toBeCloseTo(expected, 3)
    }
  }, 60_000)

  it('auxSpine + guideContact:contact：体积偏离 A·L 2.9%，收紧 volumeTolerance 到 1% 仍放行', async () => {
    const p = await runAndGet(
      `const sec = cad.wireFromEdges([cad.circleArc([0,0,0], [1,0,0], 3, 0, DEGREE(360))])\n` +
      `const spine = cad.wire([[0,0,0],[20,0,0]])\n` +
      `const aux = cad.wire([[0,3,0],[20,2,0]])\n` +
      `const p = cad.sweepRaw(sec, spine, { orientation: 'auxiliary', auxSpine: aux, guideContact: 'contact', volumeTolerance: 0.01 })\n`,
      'p',
    )
    const api = getBrepApi()
    expect(api.shapeType(brepOf(p) as never)).toBe('solid')
    expect(api.isValid(brepOf(p) as never)).toBe(true)
    const vol = Math.abs(api.getVolume(brepOf(p) as never))
    const pappus = Math.PI * 9 * 20
    expect(Math.abs(vol - pappus) / pappus).toBeGreaterThan(0.02)
    expect(vol).toBeCloseTo(549.3097, 2)
  }, 60_000)

  it('orientation:auxiliary + auxSpine 无 contact 也能正常扫掠', async () => {
    const p = await runAndGet(
      `const sec = cad.wireFromEdges([cad.circleArc([0,0,0], [1,0,0], 3, 0, DEGREE(360))])\n` +
      `const spine = cad.wire([[0,0,0],[20,0,0]])\n` +
      `const aux = cad.wire([[0,3,0],[20,1,0]])\n` +
      `const p = cad.sweepRaw(sec, spine, { orientation: 'auxiliary', auxSpine: aux })\n`,
      'p',
    )
    const api = getBrepApi()
    expect(api.shapeType(brepOf(p) as never)).toBe('solid')
    expect(api.isValid(brepOf(p) as never)).toBe(true)
    expect(Math.abs(api.getVolume(brepOf(p) as never))).toBeCloseTo(Math.PI * 9 * 20, 1)
  }, 60_000)

  it('support 支撑面模式：退化平面剖面不再被 Pappus 启发式误杀', async () => {
    const p = await runAndGet(
      `const support = cad.profile({ contours: [{ closed: true, segments: [\n` +
      `{ kind: 'line', x1: -5, y1: -5, x2: 25, y2: -5 },\n` +
      `{ kind: 'line', x1: 25, y1: -5, x2: 25, y2: 5 },\n` +
      `{ kind: 'line', x1: 25, y1: 5, x2: -5, y2: 5 },\n` +
      `{ kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },\n` +
      `] }] })\n` +
      `const spine = cad.wire([[0,0,0],[20,0,0]])\n` +
      `const sec = cad.wireFromEdges([cad.circleArc([0,0,0], [0,0,1], 1, 0, DEGREE(360))])\n` +
      `const p = cad.sweepRaw(sec, spine, { support })\n`,
      'p',
    )
    const api = getBrepApi()
    expect(api.shapeType(brepOf(p) as never)).toBe('solid')
    expect(api.isValid(brepOf(p) as never)).toBe(true)
  }, 60_000)
})

describe('F8 回归：显式 law:none 与普通扫掠仍触发 Pappus 守卫', () => {
  const FOLD_90 = 'cad.wire([[0,0,0],[0,0,10],[10,0,10]])'

  it('普通扫掠（transformed 折叠脊柱）仍报体积/端面判据错误', async () => {
    const r = await exec(
      `const sec = cad.wireFromEdges([cad.circleArc([0,0,0], [0,0,1], 3, 0, DEGREE(360))])\n` +
      `const sp = ${FOLD_90}\n` +
      `const p = cad.sweepRaw(sec, sp, { transitionMode: 'transformed' })\n`,
    )
    expect(r.failedAt).toBeTruthy()
    expect(String(r.failedAt?.code)).toMatch(/^E_SWEEP_(VOLUME_MISMATCH|CAP_NORMAL|BBOX_MISMATCH)$/)
  }, 60_000)

  it('显式 law:none 不误关守卫（同样报错）', async () => {
    const r = await exec(
      `const sec = cad.wireFromEdges([cad.circleArc([0,0,0], [0,0,1], 3, 0, DEGREE(360))])\n` +
      `const sp = ${FOLD_90}\n` +
      `const p = cad.sweepRaw(sec, sp, { transitionMode: 'transformed', law: 'none' })\n`,
    )
    expect(r.failedAt).toBeTruthy()
    expect(String(r.failedAt?.code)).toMatch(/^E_SWEEP_(VOLUME_MISMATCH|CAP_NORMAL|BBOX_MISMATCH)$/)
  }, 60_000)

  it('law:linear + lawLength 继续正常工作且体积按缩放律变化', async () => {
    const p = await runAndGet(
      `const sec = cad.wireFromEdges([cad.circleArc([0,0,0], [0,0,1], 3, 0, DEGREE(360))])\n` +
      `const sp = cad.wire([[0,0,0],[0,0,20]])\n` +
      `const p = cad.sweepRaw(sec, sp, { law: 'linear', lawLength: 20, lawEndFactor: 0.5 })\n`,
      'p',
    )
    const api = getBrepApi()
    expect(api.shapeType(brepOf(p) as never)).toBe('solid')
    expect(api.isValid(brepOf(p) as never)).toBe(true)
    const vol = Math.abs(api.getVolume(brepOf(p) as never))
    const plain = Math.PI * 9 * 20
    expect(vol).toBeGreaterThan(0)
    expect(Math.abs(vol - plain) / plain).toBeGreaterThan(0.05)
  }, 60_000)
})