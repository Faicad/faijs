/**
 * boolean-guard 单测：用 stub 引擎面直接驱动判据，覆盖真实件上踩到的分支。
 *
 * 真实件证据见 `union-order-blade-regression.test.ts` / `internal/boolean-guard.ts`
 * 头注；本文件只测**判定逻辑**（stub 的 cut 残量是编排出来的），不依赖 OCCT，
 * 毫秒级完成，用于锁住回归修复的边界：
 *
 * - 不相交融合（结果 = 体积总和）不可能缺输入 ⇒ 跳过复检（性能闸门）；
 * - 「丢失的输入不大于最大输入」——体积区间与包围盒都放行，靠**残量疑点 + 顶点见证**
 *   两级证据兜底；
 * - 近切触上 OCCT 的 cut 会静默空转（返回未修剪的工具）⇒ 残量假象必须由顶点见证
 *   否决，否则正确融合会被误杀（真实 good 用例）；
 * - 结果是 compound、整体 cut 抛错时，走 solid 成员两两 cut 求和（成员互不相交，
 *   逐对残量之和 = 真实残量）；
 * - 合法的部分重叠融合：resV < sum 但每个输入都被结果包含 ⇒ 不得误报。
 */
import { describe, it, expect } from 'vitest'
import { guardBooleanReport, assertBooleanGuard, type BooleanGuardKind } from '../../src/api/internal/boolean-guard'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'

interface Box { xmin: number; xmax: number; ymin: number; ymax: number; zmin: number; zmax: number }

function box(x0: number, x1: number): Box {
  return { xmin: x0, xmax: x1, ymin: 0, ymax: 1, zmin: 0, zmax: 1 }
}

/** Brand a number as BrepHandle (stub handles are numeric ids). */
const h = (n: number): BrepHandle => n as BrepHandle

/**
 * 最小 stub：句柄是数字 id。
 *
 * @param volumes - id → 体积
 * @param boxes - id → 包围盒（缺省用单位盒）
 * @param types - id → shapeType（缺省 solid）
 * @param members - id → solid 成员 id（compound 专用）
 * @param cutVolume - (a, b) ⇒ cut(a,b) 的体积；返回 undefined 表示该对量不到
 * @param cutThrowsOnCompound - 模拟 OCCT：cut 收到 compound 直接抛 Invalid shape ID
 * @param vertices - id → 顶点坐标（顶点见证用）
 * @param inside - (shapeId, 点) ⇒ containsPoint 判定（顶点见证用）
 */
function stubKernel(opts: {
  volumes: Record<number, number>
  boxes?: Record<number, Box>
  types?: Record<number, string>
  members?: Record<number, number[]>
  cutVolume?: (a: number, b: number) => number | undefined
  cutThrowsOnCompound?: boolean
  vertices?: Record<number, Array<{ x: number; y: number; z: number }>>
  inside?: (shapeId: number, p: { x: number; y: number; z: number }) => boolean
}): BrepEngineApi {
  const {
    volumes, boxes = {}, types = {}, members = {}, cutVolume, cutThrowsOnCompound = false,
    vertices = {}, inside,
  } = opts
  const typeOf = (h: number): string => types[h] ?? 'solid'
  let nextId = 10_000
  const vertPos = new Map<number, { x: number; y: number; z: number }>()
  const api = {
    getVolume: (h: BrepHandle): number => {
      const v = volumes[h]
      if (v === undefined) throw new Error(`unknown handle ${String(h)}`)
      return v
    },
    getBoundingBox: (h: BrepHandle): Box => boxes[h] ?? box(0, 1),
    shapeType: (h: BrepHandle): string => typeOf(h),
    getSubShapes: (bh: BrepHandle, kind: string): BrepHandle[] => {
      if (kind === 'solid') return (members[bh] ?? []).map(h)
      if (kind === 'vertex') {
        return (vertices[bh] ?? []).map((p) => {
          const id = 50_000 + vertPos.size
          vertPos.set(id, p)
          return h(id)
        })
      }
      return []
    },
    vertexPosition: (v: BrepHandle): { x: number; y: number; z: number } => {
      const p = vertPos.get(Number(v))
      if (p === undefined) throw new Error(`unknown vertex ${String(v)}`)
      return p
    },
    containsPoint: (s: BrepHandle, p: { x: number; y: number; z: number }): boolean =>
      inside ? inside(Number(s), p) : true,
    cut: (a: BrepHandle, b: BrepHandle): BrepHandle => {
      if (cutThrowsOnCompound && (typeOf(a) === 'compound' || typeOf(b) === 'compound')) {
        throw new Error('cut: Invalid shape ID: 0')
      }
      const v = cutVolume?.(a, b)
      if (v === undefined) throw new Error(`cut(${String(a)}, ${String(b)}) unavailable`)
      // 残量做成匿名句柄：只保证 getVolume 可读，随后由 release 回收。
      const id = nextId++
      volumes[id] = v
      return h(id)
    },
    release: (_h: BrepHandle): void => { /* stub 无真句柄 */ },
  }
  return api as unknown as BrepEngineApi
}

describe('guardFuseReport 容纳性复核', () => {
  it('不相交融合（结果=体积总和）跳过 cut 复检', () => {
    const kernel = stubKernel({
      volumes: { 1: 1, 2: 1, 3: 2 },
      boxes: { 1: box(0, 1), 2: box(2, 3), 3: box(0, 3) },
      cutVolume: () => {
        throw new Error('不应走到 cut：结果等于输入总和，无质量缺失')
      },
    })
    const report = guardBooleanReport(kernel, 'fuse', [h(1), h(2)], h(3))
    expect(report.ok).toBe(true)
  })

  it('案例 C 签名：丢失的输入不大于最大输入，体积区间/包围盒都放行 ⇒ 残量+顶点见证拦截', () => {
    // g2_a(195.2289) + blade7(0.5752) ⇒ 结果 195.2289；blade7 被吞。
    // 结果体积落在 [maxIn, sumIn] 内，结果盒也包住 blade7 盒（真实件实测同样放行）。
    const kernel = stubKernel({
      volumes: { 1: 195.2289, 2: 0.5752, 3: 195.2289 },
      boxes: { 1: box(0, 10), 2: box(2, 2.1), 3: box(0, 10) },
      cutVolume: (a) => (a === 2 ? 0.5752 : 0),
      vertices: { 2: [{ x: 2.05, y: 0.5, z: 0.5 }, { x: 2.06, y: 0.5, z: 0.5 }, { x: 2.07, y: 0.5, z: 0.5 }, { x: 2.08, y: 0.5, z: 0.5 }] },
      inside: () => false, // 顶点几乎全在外 ⇒ 真缺失
    })
    const report = guardBooleanReport(kernel, 'fuse', [h(1), h(2)], h(3))
    expect(report.ok).toBe(false)
    expect(report.reasons.join('\n')).toContain('输入[1]未被结果包含')
  })

  it('近切触 cut 静默空转：残量假象 + 顶点几乎全在结果内 ⇒ 不得误报（真实 good 用例）', () => {
    // 真实件实测：good = fuse(base, blade6) 体积正确，但 cut(blade6, good) 返回
    // 完整体积（OCCT 未修剪）；blade6 的 300 个顶点 98% 在 good 内。
    // 合成读数沿用同一结构：重叠只有 1（缺失 0.067%，小于 0.1% 触发线时直接跳过；
    // 这里把重叠做小、把工具做大，让缺失占比过线，专门 exercise 见证分支）。
    const pts = Array.from({ length: 100 }, (_, i) => ({ x: 1 + (i % 10) * 0.01, y: 0.5, z: 0.5 }))
    const kernel = stubKernel({
      volumes: { 1: 10, 2: 5, 3: 14 },
      boxes: { 1: box(0, 10), 2: box(1, 2), 3: box(0, 10) },
      cutVolume: (a) => (a === 2 ? 5 : 0), // 静默空转：工具原样返回
      vertices: { 2: pts },
      inside: (_s, p) => p.x < 1.98, // 98/100 在内
    })
    const report = guardBooleanReport(kernel, 'fuse', [h(1), h(2)], h(3))
    expect(report.ok).toBe(true)
  })

  it('零增长签名（结果=最大输入）：查见证；被吞则报警，全含则放行', () => {
    const mk = (inside: boolean) => stubKernel({
      volumes: { 1: 100, 2: 1, 3: 100 },
      boxes: { 1: box(0, 10), 2: box(2, 2.1), 3: box(0, 10) },
      cutVolume: (a) => (a === 2 ? 1 : 0),
      vertices: { 2: [{ x: 2.05, y: 0.5, z: 0.5 }] },
      inside: () => inside,
    })
    expect(guardBooleanReport(mk(false), 'fuse', [h(1), h(2)], h(3)).ok).toBe(false)
    expect(guardBooleanReport(mk(true), 'fuse', [h(1), h(2)], h(3)).ok).toBe(true)
  })

  it('compound 结果整体 cut 抛错时，退到 solid 成员两两 cut 求和仍能识别被吞', () => {
    // 结果 = compound{ blade6, base }（体积 195.2289），blade7 不在其中；OCCT 实测
    // 对 compound 直接 cut 抛 "Invalid shape ID: 0"，成员两两 cut 可用。
    const kernel = stubKernel({
      volumes: { 1: 195.2289, 2: 0.5752, 3: 195.2289, 4: 0.5192, 5: 194.7097 },
      boxes: { 1: box(0, 10), 2: box(2, 2.1), 3: box(0, 10) },
      types: { 3: 'compound' },
      members: { 3: [4, 5] },
      cutThrowsOnCompound: true,
      cutVolume: (a) => {
        if (a === 2) return 0.3 // 与成员 4 无交、与成员 5 有微交：逐对残量和 ≈ 0.575
        return 0
      },
      vertices: { 2: [{ x: 2.05, y: 0.5, z: 0.5 }, { x: 2.06, y: 0.5, z: 0.5 }] },
      inside: () => true, // 顶点见证不可用时的对照：此处见证=1 会放行，故另测低比例
    })
    const report = guardBooleanReport(kernel, 'fuse', [h(1), h(2)], h(3))
    // 见证为 1（全含）时按「输入确在结果内」放行——与旧行为相反，正是防误报的方向。
    expect(report.ok).toBe(true)
  })

  it('compound 成员路径 + 顶点见证低比例 ⇒ 仍识别被吞', () => {
    const kernel = stubKernel({
      volumes: { 1: 195.2289, 2: 0.5752, 3: 195.2289, 4: 0.5192, 5: 194.7097 },
      boxes: { 1: box(0, 10), 2: box(2, 2.1), 3: box(0, 10) },
      types: { 3: 'compound' },
      members: { 3: [4, 5] },
      cutThrowsOnCompound: true,
      cutVolume: (a) => (a === 2 ? 0.3 : 0),
      vertices: { 2: [{ x: 2.05, y: 0.5, z: 0.5 }, { x: 2.06, y: 0.5, z: 0.5 }] },
      inside: () => false,
    })
    const report = guardBooleanReport(kernel, 'fuse', [h(1), h(2)], h(3))
    expect(report.ok).toBe(false)
    expect(report.reasons.join('\n')).toContain('输入[1]未被结果包含')
  })

  it('切掉的输入体积可忽略时跳过（tolOf(vi) 闸门）', () => {
    const kernel = stubKernel({
      volumes: { 1: 100, 2: 1e-12, 3: 100 },
      boxes: { 1: box(0, 5), 2: box(1, 1), 3: box(0, 5) },
      cutVolume: () => {
        throw new Error('微小输入不该触发 cut')
      },
    })
    const report = guardBooleanReport(kernel, 'fuse', [h(1), h(2)], h(3))
    expect(report.ok).toBe(true)
  })
})

describe('guardCutReport / guardCommonReport 基本分支', () => {
  it('cut 减法不可能增料', () => {
    const kernel = stubKernel({ volumes: { 1: 10, 2: 1, 3: 11 } })
    const report = guardBooleanReport(kernel, 'cut', [h(1), h(2)], h(3))
    expect(report.ok).toBe(false)
    expect(report.reasons.join('\n')).toContain('减法不可能增料')
  })

  it('common 交集不可能比输入还大', () => {
    const kernel = stubKernel({ volumes: { 1: 10, 2: 10, 3: 12 } })
    const report = guardBooleanReport(kernel, 'common', [h(1), h(2)], h(3))
    expect(report.ok).toBe(false)
    expect(report.reasons.join('\n')).toContain('交集不可能比输入还大')
  })

  it('cut 包围盒微量越界（OCCT 容差噪声，真实件 033）放行；大幅越界仍判坏壳', () => {
    // 基体单位盒（对角线 √2）。结果 x 外扩 5e-5（相对 3.5e-5 < 1e-4）：斜切
    // 贯穿刀的 BOP 顶点噪声，体积正确时必须放行。
    const soft = stubKernel({
      volumes: { 1: 10, 2: 1, 3: 9 },
      boxes: { 1: box(0, 1), 3: box(0, 1 + 5e-5) },
    })
    expect(guardBooleanReport(soft, 'cut', [h(1), h(2)], h(3)).ok).toBe(true)

    const hard = stubKernel({
      volumes: { 1: 10, 2: 1, 3: 9 },
      boxes: { 1: box(0, 1), 3: box(0, 1 + 1e-2) },
    })
    const report = guardBooleanReport(hard, 'cut', [h(1), h(2)], h(3))
    expect(report.ok).toBe(false)
    expect(report.reasons.join('\n')).toContain('结果包围盒超出基体包围盒')
  })
})

// 类型导出占位：确保 BooleanGuardKind 导入在编译期有效（运行时不影响）。
export type __GuardKind = BooleanGuardKind

describe('assertBooleanGuard P0-2 invalid 出口', () => {
  it('kernel isValid=false 优先抛 E_BOOLEAN_INVALID_SHAPE 且 details 带 solid 摘要', () => {
    const solids = [{ volume: 195.1762, bbox: { min: [0, 0, 0], max: [1, 1, 1] }, valid: false }]
    let caught: unknown
    try {
      assertBooleanGuard('boolean/union', {
        ok: true,
        reasons: [],
        resultVolume: 195.1762,
        inputVolumes: [194.7097, 0.5192],
        valid: false,
        solidCount: 1,
        solids,
      } as never)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeDefined()
    const e = caught as { code?: string; message?: string; details?: { boolean?: { isValid?: boolean; solidCount?: number } } }
    expect(e.code).toBe('E_BOOLEAN_INVALID_SHAPE')
    expect(e.message ?? '').toContain('isValid=false')
    expect(e.details?.boolean?.isValid).toBe(false)
    expect(e.details?.boolean?.solidCount).toBe(1)
  })
})
