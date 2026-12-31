/**
 * @vitest-environment node
 *
 * F7：`cad.extrude` 的 `both:true` 受控支持 `upTo:'next'|'last'`（两侧分别求目标并融合）。
 *
 * Run: npx vitest run test/api/extrude-both-upto.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getBackends } from '../../src/runtime-state'
import { asPartName } from '../../src/identity'
import { brepOf } from '../../src/shape'
import { getSolidBoundingBox } from '../../src/brep/brep-utils'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
}, 120_000)

const exec = (code: string): Promise<ExecutionResult> =>
  new CadRuntime({ events: { emit: () => {} } } as HostPorts, { cad: createApiNamespaceWithEditorOps() }).execute(code)

const kernel = (): BrepEngineApi => getBackends().kernel.brep! as BrepEngineApi

async function runShape(code: string, name: string): Promise<Shape> {
  const r = await exec(code)
  if (r.failedAt) throw new Error(`failed at ${r.failedAt.callee}: ${r.failedAt.message}`)
  const s = r.outputs.get(asPartName(name))
  if (!s) throw new Error(`missing output ${name}`)
  return s as Shape
}

function bboxOf(shape: Shape): { min: [number, number, number]; max: [number, number, number] } {
  const bb = getSolidBoundingBox(kernel(), brepOf(shape) as BrepHandle)
  return { min: bb.min as [number, number, number], max: bb.max as [number, number, number] }
}

const volumeOf = (shape: Shape): number => Math.abs(kernel().getVolume(brepOf(shape) as BrepHandle))

const SQUARE_2X2 = `{"segments":[
  {"kind":"line","x1":0,"y1":0,"x2":2,"y2":0},{"kind":"line","x1":2,"y1":0,"x2":2,"y2":2},
  {"kind":"line","x1":2,"y1":2,"x2":0,"y2":2},{"kind":"line","x1":0,"y1":2,"x2":0,"y2":0}],"closed":true}`

/** 上下夹心基体：两块 x/y∈[-5,5] 的盒子分别位于 z∈[-30,-10] 与 z∈[10,30]，轮廓 [0,2]² 在 z=0。 */
const SANDWICH_BASE = `
  let lower = cad.box(10, 10, 20, { pnt: [-5, -5, -30] })
  let upper = cad.box(10, 10, 20, { pnt: [-5, -5, 10] })
  let base = cad.compound({ members: [lower, upper] })
  let sk = cad.profile({ contours: [${SQUARE_2X2}] })
`

describe('F7 extrude both + upTo', () => {
  it('both:true + upTo:\'next\'：向两侧各拉伸到最近穿出面，连通单一 solid', async () => {
    const p = await runShape(
      SANDWICH_BASE + `let part = cad.extrude(sk, { upTo: 'next', both: true, baseFeature: base })\n`,
      'part',
    )
    const api = kernel()
    expect(api.isValid(brepOf(p) as never)).toBe(true)
    // up-to 路径经布尔裁切返回单 solid 的 compound（与既有单向 upTo 一致）
    expect((api.getSubShapes(brepOf(p) as never, 'solid') as unknown[]).length).toBe(1)
    const bb = bboxOf(p)
    expect(bb.min[2]).toBeCloseTo(-10, 3)
    expect(bb.max[2]).toBeCloseTo(10, 3)
    expect(volumeOf(p)).toBeCloseTo(4 * 20, 1)
  }, 60_000)

  it('both:true + upTo:\'last\'：两侧到达各自方向最远端，体积等于分别单向拉伸再 fuse', async () => {
    const [both, single] = await Promise.all([
      runShape(
        SANDWICH_BASE + `let part = cad.extrude(sk, { upTo: 'last', both: true, baseFeature: base })\n`,
        'part',
      ),
      runShape(
        SANDWICH_BASE +
          `let pos = cad.extrude(sk, { upTo: 'last', baseFeature: base })\n` +
          `let sk2 = cad.profile({ contours: [${SQUARE_2X2}] })\n` +
          `let neg = cad.extrude(sk2, { upTo: 'last', baseFeature: base, normal: [0,0,-1] })\n` +
          `let part = cad.union(pos, neg)\n`,
        'part',
      ),
    ])
    const api = kernel()
    expect(api.isValid(brepOf(both) as never)).toBe(true)
    expect((api.getSubShapes(brepOf(both) as never, 'solid') as unknown[]).length).toBe(1)
    const bb = bboxOf(both)
    expect(bb.min[2]).toBeCloseTo(-30, 3)
    expect(bb.max[2]).toBeCloseTo(30, 3)
    expect(volumeOf(both)).toBeCloseTo(4 * 60, 1)
    expect(volumeOf(both)).toBeCloseTo(volumeOf(single), 1)
  }, 60_000)

  it('某一侧无目标面：both + upTo:\'next\' 抛明确错误，不返回半侧结果', async () => {
    const r = await exec(
      `let upper = cad.box(10, 10, 20, { pnt: [-5, -5, 10] })\n` +
      `let sk = cad.profile({ contours: [${SQUARE_2X2}] })\n` +
      `let part = cad.extrude(sk, { upTo: 'next', both: true, baseFeature: upper })\n`,
    )
    expect(r.failedAt).toBeTruthy()
    expect(String(r.failedAt?.code)).toBe('E_UP_TO_NEXT_NOT_FOUND')
  }, 60_000)

  it('both + upTo 缺少 baseFeature → E_UP_TO_NO_BASE', async () => {
    for (const which of ['next', 'last']) {
      const r = await exec(
        `let sk = cad.profile({ contours: [${SQUARE_2X2}] })\n` +
        `let part = cad.extrude(sk, { upTo: '${which}', both: true })\n`,
      )
      expect(r.failedAt?.code, which).toBe('E_UP_TO_NO_BASE')
    }
  }, 60_000)

  it('both + 显式面/选择器/平面目标仍抛 E_EXTRUDE_BAD_OPTIONS', async () => {
    for (const upTo of [`'>Z'`, `{ plane: { point: [0, 0, 10], normal: [0, 0, 1] } }`, `cad.faces(lower).nth(4, { kernel: 'occt' })`]) {
      const r = await exec(
        `let lower = cad.box(10, 10, 20, { pnt: [-5, -5, -30] })\n` +
        `let base = cad.compound({ members: [lower] })\n` +
        `let sk = cad.profile({ contours: [${SQUARE_2X2}] })\n` +
        `let part = cad.extrude(sk, { upTo: ${upTo}, both: true, baseFeature: base })\n`,
      )
      expect(r.failedAt?.code, upTo).toBe('E_EXTRUDE_BAD_OPTIONS')
    }
  }, 60_000)

  it('both + backwardUpTo / backwardLength 仍抛 E_EXTRUDE_BOTH_CONFLICT', async () => {
    const r1 = await exec(
      `let base = cad.box(10, 10, 20, { pnt: [-5, -5, 0] })\n` +
      `let sk = cad.profile({ contours: [${SQUARE_2X2}] })\n` +
      `let part = cad.extrude(sk, { upTo: 'next', backwardUpTo: 'last', both: true, baseFeature: base })\n`,
    )
    expect(r1.failedAt?.code).toBe('E_EXTRUDE_BOTH_CONFLICT')
    const r2 = await exec(
      `let sk = cad.profile({ contours: [${SQUARE_2X2}] })\n` +
      `let part = cad.extrude(sk, { length: 10, backwardLength: 5, both: true })\n`,
    )
    expect(r2.failedAt?.code).toBe('E_EXTRUDE_BOTH_CONFLICT')
  }, 60_000)

  it('回归：both:true + 数值 length 的对称定长行为不变', async () => {
    const p = await runShape(
      `let sk = cad.profile({ contours: [${SQUARE_2X2}] })\n` +
      `let part = cad.extrude(sk, { length: 10, both: true })\n`,
      'part',
    )
    const bb = bboxOf(p)
    expect(bb.min[2]).toBeCloseTo(-5, 3)
    expect(bb.max[2]).toBeCloseTo(5, 3)
    expect(volumeOf(p)).toBeCloseTo(4 * 10, 1)
  }, 60_000)
})