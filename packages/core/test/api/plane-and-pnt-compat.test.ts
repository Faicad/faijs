/**
 * @vitest-environment node
 *
 * 2.6 — 命名平面与 CadQuery Plane.named 对齐（补 ZX/YX/ZY），原语尾随裸数组 `[x,y,z]`
 * 运行时归一为 `pnt`（不进入 JSDoc/类型/手册），非法尾参报 E_INVALID_PNT，展开坐标报
 * E_ARGS_FORM 并列出标准签名；profile 法向提示仅 diagnose:true 输出。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { namedPlane } from '../../src/geometry2d/bridge/plane'
import type { ParseError } from '../../src/lang/parse-error'

const expectVec = (actual: { x: number; y: number; z: number }, exp: [number, number, number]): void => {
  const n = (v: number): number => (v === 0 ? 0 : v)
  expect([n(actual.x), n(actual.y), n(actual.z)]).toEqual(exp)
}

describe('2.6 named planes match CadQuery Plane.named', () => {
  it('six oriented names + direction aliases', () => {
    const table: Array<[string, [number, number, number], [number, number, number], [number, number, number]]> = [
      ['XY', [1, 0, 0], [0, 1, 0], [0, 0, 1]],
      ['YZ', [0, 1, 0], [0, 0, 1], [1, 0, 0]],
      ['ZX', [0, 0, 1], [1, 0, 0], [0, 1, 0]],
      ['XZ', [1, 0, 0], [0, 0, 1], [0, -1, 0]],
      ['YX', [0, 1, 0], [1, 0, 0], [0, 0, -1]],
      ['ZY', [0, 0, 1], [0, 1, 0], [-1, 0, 0]],
      ['front', [1, 0, 0], [0, 1, 0], [0, 0, 1]],
      ['back', [-1, 0, 0], [0, 1, 0], [0, 0, -1]],
      ['left', [0, 0, 1], [0, 1, 0], [-1, 0, 0]],
      ['right', [0, 0, -1], [0, 1, 0], [1, 0, 0]],
      ['top', [1, 0, 0], [0, 0, -1], [0, 1, 0]],
      ['bottom', [1, 0, 0], [0, 0, 1], [0, -1, 0]],
    ]
    for (const [name, x, y, z] of table) {
      const p = namedPlane(name)
      expectVec(p.xDir, x)
      expectVec(p.yDir, y)
      expectVec(p.zDir, z)
    }
  })
})

describe('2.6 primitive trailing [x,y,z] runtime fallback', () => {
  it('box standard object, legacy object and trailing array produce identical geometry', async () => {
    const r = await executeScript(
      `let a = cad.box(10, 20, 30, { pnt: [1, 2, 3] })\n` +
      `let b = cad.box({ width: 10, depth: 20, height: 30, pnt: [1, 2, 3] })\n` +
      `let c = cad.box(10, 20, 30, [1, 2, 3])\n`,
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    const vals = (name: string): unknown => r.measurements?.find((m) => m.name === name)?.values
    expect(vals('c')).toEqual(vals('a'))
    expect(vals('c')).toEqual(vals('b'))
  }, 90_000)

  it('sphere/cylinder/cone trailing [x,y,z] match standard object pnt', async () => {
    const r = await executeScript(
      `let s1 = cad.sphere(5, { pnt: [1, 2, 3] })\n` +
      `let s2 = cad.sphere(5, [1, 2, 3])\n` +
      `let c1 = cad.cylinder(5, 10, { pnt: [1, 2, 3] })\n` +
      `let c2 = cad.cylinder(5, 10, [1, 2, 3])\n` +
      `let k1 = cad.cone(5, 2, 10, { pnt: [1, 2, 3] })\n` +
      `let k2 = cad.cone(5, 2, 10, [1, 2, 3])\n`,
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    const vals = (name: string): unknown => r.measurements?.find((m) => m.name === name)?.values
    expect(vals('s2')).toEqual(vals('s1'))
    expect(vals('c2')).toEqual(vals('c1'))
    expect(vals('k2')).toEqual(vals('k1'))
  }, 120_000)

  it('invalid trailing array length/infinity → E_INVALID_PNT', async () => {
    const r1 = await executeScript(`let b = cad.box(10, 20, 30, [1, 2])`, {})
    expect(r1.failedAt?.code).toBe('E_INVALID_PNT')
    expect(r1.failedAt?.message).toContain('[x, y, z] with three finite numbers')
    const r2 = await executeScript(`let b = cad.box(10, 20, 30, [1, 2, 1 / 0])`, {})
    expect(['E_INVALID_PNT', 'E_ARGS_NOT_FINITE']).toContain(r2.failedAt?.code)
  }, 90_000)

  it('spread coordinates → E_ARGS_FORM with standard signature only', async () => {
    const r = await executeScript(`let b = cad.box(10, 20, 30, 1, 2, 3)`, {})
    expect(r.failedAt?.code).toBe('E_ARGS_FORM')
    expect(r.failedAt?.message).toContain(
      'box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape',
    )
  }, 90_000)

  it('trailing array coordinates still get static unit/bare-number warnings', async () => {
    let withUnits: Awaited<ReturnType<typeof executeScript>> | undefined
    try {
      withUnits = await executeScript(
        `let b = cad.box(10 * MM, 20 * MM, 30 * MM, [1 * MM, 2 * MM, 3 * MM])`,
        {},
      )
    } catch (e) {
      const err = e as ParseError
      throw new Error(`unexpected parse error: ${err.code} ${err.message}`, { cause: e })
    }
    expect(withUnits.failedAt).toBeUndefined()
    expect((withUnits.diagnosticEntries ?? []).some((e) => e.code === 'E_DIM_BARE_NUMBER')).toBe(false)
    const bare = await executeScript(`let b = cad.box(10 * MM, 20 * MM, 30 * MM, [1, 2, 3])`, {})
    const bareWarnings = (bare.diagnosticEntries ?? []).filter((e) => e.code === 'E_DIM_BARE_NUMBER')
    expect(bareWarnings).toHaveLength(1)
    expect(bareWarnings[0]!.message).toContain('3 occurrences')
  }, 90_000)
})

describe('2.6 profile plane normal diagnostic is opt-in', () => {
  const LOOP =
    `const loop = { segments: [\n` +
    `  { kind: 'line', x1: 0, y1: 0, x2: 10 * MM, y2: 0 },\n` +
    `  { kind: 'line', x1: 10 * MM, y1: 0, x2: 10 * MM, y2: 10 * MM },\n` +
    `  { kind: 'line', x1: 10 * MM, y1: 10 * MM, x2: 0, y2: 10 * MM },\n` +
    `  { kind: 'line', x1: 0, y1: 10 * MM, x2: 0, y2: 0 },\n` +
    `] }\n`

  it('default (diagnose absent) has no I_PROFILE_PLANE_NORMAL', async () => {
    const r = await executeScript(LOOP + `let f = cad.profile({ contours: [loop], plane: 'XZ' })`, {})
    expect(r.failedAt).toBeUndefined()
    expect((r.diagnosticEntries ?? []).some((e) => e.code === 'I_PROFILE_PLANE_NORMAL')).toBe(false)
  }, 90_000)

  it('diagnose:true emits face normal and extrude default direction; ZX gives +Y', async () => {
    const r = await executeScript(
      LOOP +
      `let f = cad.profile({ contours: [loop], plane: 'XZ', diagnose: true })\n` +
      `let g = cad.profile({ contours: [loop], plane: 'ZX', diagnose: true })`,
      {},
    )
    expect(r.failedAt).toBeUndefined()
    const notices = (r.diagnosticEntries ?? []).filter((e) => e.code === 'I_PROFILE_PLANE_NORMAL')
    expect(notices).toHaveLength(2)
    expect(notices[0]!.message).toContain('(0, -1, 0)')
    expect(notices[0]!.message).toContain('extrude default direction -Y')
    expect(notices[1]!.message).toContain('(0, 1, 0)')
    expect(notices[1]!.message).toContain('extrude default direction +Y')
  }, 90_000)
})