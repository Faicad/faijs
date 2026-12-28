/**
 * fillet per-edge breakdown — brepkit 内核（weapp worker）缺陷清单固化。
 *
 * 用户主线 bug：weapp 真机「草图画矩形→拉伸→选边→圆角→预览→整个模型消失」。
 * 根因（协议层 weapp bundle 诊断 + OCCT 对照）：
 *   1. weapp worker = brepkit 内核。brepkit fillet 对 26×34×10 长方体 12 条边逐条圆角：
 *      - 2 条边 → E_FILLET_RADIUS_TOO_LARGE（execute 失败）；
 *      - 3 条边 → brepkit FilletBuilder 输出退化几何，必须
 *        E_FILLET_DEGENERATE_MESH 如实报错（不再静默输出不可见 mesh）。
 *   2. 用户点边 → 圆角 execute 成功 → part0 移除、part1 mesh 退化 → 画布空白
 *      =「整个模型消失」；execute 成功所以 UI 无报错。
 *   3. OCCT（web 默认）同场景 12 边全部健康（见 fillet-per-edge-occt.test.ts）。
 *
 * R4/R5 硬切适配：brepkit 的 XZ 草图+定向 extrude 无权威历史通道 → 显式
 * `noTracking` journal，`cad.edgeRef` 拒绝无持久身份的边。改为用 CadQuery 几何
 * 选择器 `cad.edges(part0, expr)` 逐条挑出 12 条边（Selection 携带活句柄，
 * 不依赖 TopoKey），保持原几何与内核缺陷场景不变；缺陷清单按本文件的选择序标定。
 *
 * 本文件只注册 brepkit（R8：默认引擎 = 第一个注册者，故与 OCCT 测试分文件隔离）。
 * 断言把缺陷清单钉死：清单以外必须全部健康；内核修复后翻转断言。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { createNodePorts } from '@faicad/faijs/node'
import { registerBrepkitBrepEngine } from '@faicad/faijs'
import { asPartName } from '@faicad/faijs/identity'
import type { CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import { createEditorRuntime } from '../_support/editor-runtime'

const SKETCH_EXTRUDE = `
  const sk0 = cad.createSketch({ shapes:[{kind:'rect', cx:0, cy:0, w:26, d:34}], constraints:[], plane:'XZ' })
  const part0 = cad.extrude(sk0, { length:10, normal:[0,-1,0] })
`

/**
 * 对轴对齐长方体 12 条边逐条生成唯一几何选择器：
 * 每条边恰有一个「中间坐标」轴 A（与边平行），另两轴 B/C 固定在极值。
 * `>X` / `<X` 按中心投影选极大/极小簇，`not (>A or <A)` 选中簇。
 */
function edgeSelectors(): string[] {
  const axes = ['X', 'Y', 'Z'] as const
  const signs: Array<'<' | '>'> = ['<', '>']
  const out: string[] = []
  for (let mid = 0; mid < 3; mid++) {
    const [b, c] = axes.filter((_, i) => i !== mid)
    for (const sb of signs) {
      for (const sc of signs) {
        out.push(`${sb}${b} and ${sc}${c} and not (>${axes[mid]} or <${axes[mid]})`)
      }
    }
  }
  return out
}

describe('fillet per-edge breakdown（brepkit 内核 = weapp worker）', () => {
  let runtime: CadRuntime

  beforeAll(async () => {
    await registerBrepkitBrepEngine()
  }, 120000)

  beforeEach(() => {
    runtime = createEditorRuntime(createNodePorts())
  })
  afterEach(() => runtime.dispose())

  it('T-K1: 12 条边逐条圆角——失败/退化边必须如实报错（物体不消失）', async () => {
    const failures: number[] = []
    const degenerateErrors: number[] = []
    const selectors = edgeSelectors()
    expect(selectors).toHaveLength(12)
    for (let ei = 0; ei < selectors.length; ei++) {
      const code = `${SKETCH_EXTRUDE}
        const e = cad.edges(part0, ${JSON.stringify(selectors[ei])})
        const part1 = cad.fillet(part0, { edges: [e], radius: 2 })`
      const res = await runtime.execute(code, { topology: 'auto' })
      if (res.failedAt) {
        const msg = res.failedAt.message
        if (msg.includes('E_FILLET_DEGENERATE_MESH')) {
          // 2026-10-16 契约翻转：退化几何必须如实报错（fillet.ts
          // assertNonDegenerateFilletMesh），绝不静默放行 —— 否则渲染不可见
          // =「物体消失」且 UI 无提示。报错时 execute 失败、场景保持操作前状态。
          degenerateErrors.push(ei)
        } else {
          expect(msg, `edge#${ei} 失败码应为 RTooLarge`).toMatch(/E_FILLET_RADIUS_TOO_LARGE/)
          failures.push(ei)
        }
        continue
      }
      // 未报错 → 结果必须健康（内核修复后的契约）：outputs mesh bbox 三维非退化。
      const out = res.outputs?.get(asPartName('part1'))
      expect(out, `edge#${ei} 未报错但 outputs 无 part1`).toBeTruthy()
      if (!('positions' in out!)) throw new Error(`edge#${ei} 输出不是 mesh Shape`)
      const pos = out.positions
      let minX = Infinity, minY = Infinity, minZ = Infinity
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2]
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (y < minY) minY = y; if (y > maxY) maxY = y
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
      }
      const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ
      const degenerate = !(sx > 1e-6 && sy > 1e-6 && sz > 1e-6)
      expect(degenerate, `edge#${ei} 未报错但 mesh 退化（bbox 压扁）`).toBe(false)
    }
    // R4/R5 几何选择器序标定（brepkit-wasm 4.1.49）：
    //   失败边：[2, 4]（E_FILLET_RADIUS_TOO_LARGE）；
    //   退化边：[0, 1, 7]（如实报 E_FILLET_DEGENERATE_MESH，而非静默输出不可见 mesh）。
    expect(failures.sort((a, b) => a - b)).toEqual([2, 4])
    expect(degenerateErrors.sort((a, b) => a - b)).toEqual([0, 1, 7])
  }, 300000)
})
