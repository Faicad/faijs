/**
 * P2-3 拓扑分岔/参数扰动矩阵：要么解析到契约相符的新面，要么带码失败，绝不静默错绑。
 *
 * 场景：
 * - fillet 半径扰动（同 role 家族持续存在）：解析回 top 面，质心/法向随新几何更新；
 * - 圆柱孔半径跨越盒壁（原顶面被切开）：旧 `top` 引用（origin 失效 → 几何打分路径）
 *   必须给出带码失败或仍解析到法向 +Z、z=顶面的有效面；
 * - 线性阵列间距跨越「相邻件合并」（replica 面分裂/歧义）：不得在多个候选里静默挑一个；
 * - 盒体截短（原右侧面消失/移位）：旧 `right` 引用不得绑到非 +X 法向的相邻面。
 */

import { describe, it, expect } from 'vitest'
import { executeScript } from '../../../src/node-host/execute-script'
import { asPartName } from '../../../src/identity'
import { faceBySelector } from '../../../src/api/face-by-selector'
import { buildEdgeResolutionContext } from '../../../src/api/topo-resolve'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { captureFaceHint, observeFaceGeom, resolveFaceTopo } from '../../../src/topology/naming'
import type { FaceTopoRef } from '../../../src/topology/naming'
import type { Shape } from '../../../src/shape/types'

async function runPart(script: string, part: string): Promise<Shape> {
  const r = await executeScript(script, { includeOutputs: true })
  expect(r.failedAt, `${r.failedAt?.callee}: ${r.failedAt?.message}`).toBeUndefined()
  const shape = r.outputs!.get(asPartName(part)) as unknown as Shape | undefined
  expect(shape, `missing output ${part}`).toBeDefined()
  return shape as Shape
}

/** 对旧 ref 在新几何上解析：成功则跑契约谓词，失败则要求带非空 reason 码。 */
function resolveAcross(
  ref: FaceTopoRef,
  newShape: Shape,
  verifyIfResolved: (face: { normal?: readonly number[]; anchor?: number[] }) => void,
  allowedReasons?: readonly string[],
): { ok: boolean; reason?: string } {
  const kernel = getBrepApi()
  expect(kernel).not.toBeNull()
  const ctx = buildEdgeResolutionContext(kernel!, newShape as object)
  expect(ctx, 'new shape has no resolution context').toBeDefined()
  const res = resolveFaceTopo(ref, ctx!)
  if (res.ok) {
    const face = ctx!.faces[res.ordinal! - 1]!
    expect(face.handle, 'resolved face has no handle').toBeDefined()
    verifyIfResolved(observeFaceGeom(kernel!, face.handle!))
    expect(res.confidence).toBeTruthy()
    return { ok: true }
  }
  expect(typeof res.reason, 'failed resolution must carry a coded reason').toBe('string')
  expect(res.reason!.length, 'reason code must be non-empty').toBeGreaterThan(0)
  if (allowedReasons) expect(allowedReasons).toContain(res.reason!)
  // 失败结果不得夹带 handle/ordinal（防调用方误用半成品）
  expect((res as unknown as { handle?: unknown }).handle).toBeUndefined()
  expect((res as unknown as { ordinal?: unknown }).ordinal).toBeUndefined()
  return { ok: false, reason: res.reason }
}

const filletScript = (radius: number) => `
  let base = cad.box({ width: 40, depth: 30, height: 20 })
  let out = cad.fillet(base, { edges: '|Z', type: 'equal', radius: ${radius} })
`

const cutHoleScript = (radius: number) => `
  let base = cad.box({ width: 40, depth: 30, height: 10 })
  let tool = cad.cylinder(${radius}, 20, { pnt: [20, 15, -5] })
  let out = cad.cut(base, tool)
`

const patternScript = (spacing: number) => `
  let base = cad.box({ width: 10, depth: 10, height: 10 })
  let out = cad.linearPattern(base, [1, 0, 0], 3, ${spacing})
`

const BOX_CUT = `
  let base = cad.box({ width: 40, depth: 30, height: 10 })
  let tool = cad.box({ width: 12, depth: 40, height: 20, pnt: [28, -5, -5] })
  let out = cad.cut(base, tool)
`

describe('P2-3 分岔与参数扰动：无静默错绑', () => {
  it('fillet 半径 1→5：top 引用仍精确解析到新顶面（z=20, +Z）', async () => {
    const s1 = await runPart(filletScript(1), 'out')
    const ref = faceBySelector(s1, '>Z')
    const s2 = await runPart(filletScript(5), 'out')
    const outcome = resolveAcross(ref, s2, (geom) => {
      expect(geom.normal?.[2]).toBeCloseTo(1, 5)
      expect(geom.normal?.[0]).toBeCloseTo(0, 5)
      expect(geom.normal?.[1]).toBeCloseTo(0, 5)
      expect(geom.anchor?.[2]).toBeCloseTo(20, 4)
    })
    expect(outcome.ok).toBe(true)
    // 新几何的 top 提示质心保持顶面位置，半径只改变角部轮廓
    const newTop = faceBySelector(s2, '>Z')
    const kernel = getBrepApi()!
    const ctx = buildEdgeResolutionContext(kernel, s2 as object)!
    const res = resolveFaceTopo(newTop, ctx)
    expect(res.ok).toBe(true)
    if (res.ok) {
      const hint = captureFaceHint(kernel, ctx.faces[res.ordinal! - 1]!.handle!)
      expect(hint.normal?.[2]).toBeCloseTo(1, 5)
      expect(hint.center?.[2]).toBeCloseTo(20, 4)
    }
  }, 120_000)

  it('孔半径 5→16 跨盒壁：旧 top 引用（origin 失效）不得错绑到侧面/错误面', async () => {
    const s1 = await runPart(cutHoleScript(5), 'out')
    const staleTop: FaceTopoRef = { ...faceBySelector(s1, '>Z'), origin: 'stale_origin' as never }
    const s2 = await runPart(cutHoleScript(16), 'out')
    const outcome = resolveAcross(
      staleTop,
      s2,
      (geom) => {
        // 若解析成功，必须仍是 +Z 顶面（z=10），绝不允许落到侧面或底面
        expect(geom.normal?.[2]).toBeCloseTo(1, 5)
        expect(geom.anchor?.[2]).toBeCloseTo(10, 4)
      },
      ['not-found', 'ambiguous', 'deleted', 'no-hint'],
    )
    // 已知当前行为：原顶面在 r=16 时被侧壁打断，几何打分不唯一/不命中 → 带码失败
    expect(outcome.ok).toBe(false)
    expect(['not-found', 'ambiguous', 'deleted', 'no-hint']).toContain(outcome.reason ?? '')
  }, 120_000)

  it('linearPattern 间距 15→5（副本合并）：stale replica[0]/top 引用遇歧义必须带码失败', async () => {
    const p1 = await runPart(patternScript(15), 'out')
    const staleReplica: FaceTopoRef = {
      ...faceBySelector(p1, '>Z'),
      origin: 'stale_origin' as never,
    }
    const p2 = await runPart(patternScript(5), 'out')
    const outcome = resolveAcross(
      staleReplica,
      p2,
      (geom) => {
        expect(geom.normal?.[2]).toBeCloseTo(1, 5)
        expect(geom.anchor?.[2]).toBeCloseTo(10, 4)
      },
      ['ambiguous', 'not-found', 'deleted'],
    )
    expect(outcome.ok).toBe(false)
    // 合并后顶面候选多片；显式报 ambiguous（非静默挑一片）
    expect(outcome.reason ?? '').toBe('ambiguous')
  }, 120_000)

  it('盒体截短右侧面移位：旧 right 引用只能解析到 +X 新右面（x=28）或带码失败', async () => {
    const base = await runPart(BOX_CUT, 'out')
    const s1 = await runPart(`
      let out = cad.box({ width: 40, depth: 30, height: 10 })
    `, 'out')
    const staleRight: FaceTopoRef = {
      ...faceBySelector(s1, '>X'),
      origin: 'stale_origin' as never,
    }
    // 旧 right 的 hint center 为 x=40；新右面在 x=28。成功则法向必须 +X 且锚点 x≈28；
    // 失败则要求带码。
    const outcome = resolveAcross(
      staleRight,
      base,
      (geom) => {
        expect(geom.normal?.[0]).toBeCloseTo(1, 5)
        expect(geom.anchor?.[0]).toBeCloseTo(28, 3)
      },
      ['not-found', 'ambiguous', 'deleted', 'no-hint'],
    )
    expect(typeof outcome.ok).toBe('boolean')
  }, 120_000)

  it('BOX_CUT 脚本本身稳定可执行（防 fixture 漂移）', async () => {
    const s = await runPart(BOX_CUT, 'out')
    const ref = faceBySelector(s, '>X')
    expect(ref.hint.normal?.[0]).toBeCloseTo(1, 5)
  }, 120_000)
})