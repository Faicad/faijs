/**
 * @vitest-environment node
 *
 * 箭头作值（方案 2026-12-15-script-facility-extension §5.1）——**只收纯数据箭头**。
 *
 * 这条能力的价值不在"支持 JS 语法"，而在把生成器逐点展开的 `.map(x => …)` 还回来：
 * `secs.map(p => [p.x, p.y])` 这类"字段提取/重排"是数据驱动脚本的日常动作。
 *
 * 边界（本文件同时钉住两侧）：
 * - 收：表达式体、纯标识符形参、体内不调命名空间函数；
 * - 拒：block body、解构/默认值形参、async、体内出现调用（vm 会把命名空间调用发射成
 *   `await`，非 async 箭头里就是语法错）。
 *
 * 拒的两类错误码不同，各有权威归属（docs/language-design.md §2.1 / §5）：
 * - 纯数据箭头自身违约（block body / 解构 / async / 可选链 / 展开 / 默认·剩余形参 /
 *   方法调用 / Math 等安全全局）→ `E_VALUE`（metadata-extractor 的 pure data arrow 门禁）；
 * - 回调体内调用已注册命名空间（cad.* / 第三方库）→ `E_CONTROL_FLOW`
 *   （extractMetadata 主解析后的全 AST 无门禁 assertNoBannedControlFlow，先于 E_VALUE 门禁触发）。
 *
 * 三个后端面都要一致：静态提取（E_VALUE / E_CONTROL_FLOW）、vm 发射（形参不许被提升成
 * `__ctx.p`）、interp（自然求值）。
 *
 * Run: npx vitest run test/cad-runtime/arrow-args.test.ts
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { asPartName } from '../../src/identity'

function ports(): HostPorts {
  return { events: { emit: () => undefined } } as HostPorts
}

beforeAll(async () => {
  await initOcctWasm()
  await getActiveBrepEngine()
}, 120_000)

type RunResult = {
  failedAt?: { message: string; code?: string }
  infos: string[]
  brepSolids?: Map<unknown, { solid: unknown }>
}

/** 每段脚本两个后端各跑一遍（每个后端一个干净 runtime，避免测试间串 ctx）。 */
async function both(code: string): Promise<RunResult[]> {
  const out: RunResult[] = []
  for (const backend of ['vm', 'interpreter'] as const) {
    const rt = createRuntime(ports(), undefined, { execBackend: backend })
    out.push((await rt.execute(code)) as RunResult)
  }
  return out
}

/** 终端 part 的轴对齐包围盒尺寸（把「跑通」升级成「算对」）。 */
function bboxSize(out: RunResult, name = 'part'): [number, number, number] {
  const solid = out.brepSolids?.get(asPartName(name))?.solid
  const b = getBrepApi().getBoundingBox(solid as never, true)
  return [b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin]
}

describe('箭头作值 — 静态面', () => {
  it('纯数据箭头在实参里合法', async () => {
    const script = [
      'const rows = [{ x: 1, y: 2 }]',
      'const pts = rows.map(p => [p.x, p.y])',
      'const ks = pts.map(q => q[0])',
    ].join('\n')
    for (const out of await both(script)) {
      expect(out.failedAt).toBeUndefined()
    }
  }, 120_000)

  it('block body / 解构形参 / async 等纯数据违约 → E_VALUE（文案指路）', async () => {
    const cases = [
      'const f = rows.map(p => { return p.x })',
      'const f = rows.map(({ x }) => x)',
      'const f = rows.map(async p => p.x)',
      // 白名单的其余边界：可选链、展开、默认值形参、剩余形参、方法调用、安全全局调用
      'const f = rows.map(p => p?.x)',
      'const f = rows.map(p => ({ ...p }))',
      'const f = rows.map((p = 1) => p.x)',
      'const f = rows.map((...p) => p.length)',
      'const f = rows.map(p => p.x.toFixed(1))',
      'const f = rows.map(p => Math.abs(p.x))',
    ]
    for (const stmt of cases) {
      for (const backend of ['vm', 'interpreter'] as const) {
        const rt = createRuntime(ports(), undefined, { execBackend: backend })
        // 解析期错误是**抛出**的（不是 failedAt），两个后端同一处抛出。
        let err: (Error & { code?: string }) | undefined
        try {
          await rt.execute(['const rows = [{ x: 1 }]', stmt].join('\n'))
        } catch (e) {
          err = e as Error & { code?: string }
        }
        expect(err?.code).toBe('E_VALUE')
        expect(err?.message ?? '').toMatch(/pure data arrow/)
      }
    }
  }, 120_000)

  it('回调体内调用已注册命名空间（含嵌套箭头）→ E_CONTROL_FLOW', async () => {
    const cases = [
      'const f = rows.map(p => fai.circle(p.x))',
      'const f = rows.map(p => q => fai.circle(q))',
    ]
    for (const stmt of cases) {
      for (const backend of ['vm', 'interpreter'] as const) {
        const rt = createRuntime(ports(), undefined, { execBackend: backend })
        // 语言门禁先于 E_VALUE 提取触发：命名空间调用在回调里属禁用隐式控制流。
        let err: (Error & { code?: string }) | undefined
        try {
          await rt.execute(['const rows = [{ x: 1 }]', stmt].join('\n'))
        } catch (e) {
          err = e as Error & { code?: string }
        }
        expect(err?.code).toBe('E_CONTROL_FLOW')
        expect(err?.message ?? '').toMatch(/callback cannot call a registered namespace/)
      }
    }
  }, 120_000)
})

describe('箭头作值 — 两个后端一致', () => {
  it('字段提取 / 重排能跑通，且形参不被提升成 __ctx.p', async () => {
    const code = [
      'const rows = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }]',
      'const segs = rows.map((p, i) => ({',
      '  kind: "line",',
      '  x1: p.x, y1: p.y,',
      '  x2: rows[(i + 1) % 4].x, y2: rows[(i + 1) % 4].y,',
      '}))',
      'const face = cad.profile({ contours: [{ segments: segs }] })',
      'const part = cad.extrude(face, 5 * MM)',
    ].join('\n')

    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      expect(out.infos.join('\n')).not.toMatch(/E_VALUE|__ctx/)
    }
  }, 180_000)

  it('同名遮蔽：脚本里有同名变量 p，箭头形参 p 仍是形参', async () => {
    const code = [
      'const p = 999',
      'const rows = [{ x: 3, y: 4 }]',
      'const dists = rows.map(p => [p.x, p.y])',
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: dists[0][0], y2: 0 },',
      '  { kind: "line", x1: dists[0][0], y1: 0, x2: dists[0][0], y2: dists[0][1] },',
      '  { kind: "line", x1: dists[0][0], y1: dists[0][1], x2: 0, y2: dists[0][1] },',
      '  { kind: "line", x1: 0, y1: dists[0][1], x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')

    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      // 只看「没报错」是不够的：若形参被误提升成 __ctx.p，宽度会变成 999 仍能拉伸成功。
      expect(bboxSize(out)[0]).toBeCloseTo(3, 6)
    }
  }, 180_000)

  it('箭头直接写在 op 实参里（contours 内的 segments.map）→ 两个后端几何一致', async () => {
    const code = [
      'const rows = [{ x: 0, y: 0 }, { x: 20 * MM, y: 0 }, { x: 20 * MM, y: 20 * MM }, { x: 0, y: 20 * MM }]',
      'const face = cad.profile({ contours: [{ segments: rows.map((p, i) => ({',
      '  kind: "line", x1: p.x, y1: p.y,',
      '  x2: rows[(i + 1) % 4].x, y2: rows[(i + 1) % 4].y,',
      '})) }] })',
      'const part = cad.extrude(face, 5 * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      expect(bboxSize(out)[0]).toBeCloseTo(20, 6)
      expect(bboxSize(out)[1]).toBeCloseTo(20, 6)
      expect(bboxSize(out)[2]).toBeCloseTo(5, 6)
    }
  }, 180_000)

  it('捕获脚本外部常量 + filter/some/find/reduce + 简写对象/模板/条件', async () => {
    const code = [
      'const k = 2',
      'const ns = [1, 2, 3, 4]',
      'const evens = ns.filter(n => n % 2 === 0)',
      'const hasBig = ns.some(n => n > 3)',
      'const total = ns.reduce((a, b) => a + b, 0)',
      'const first = ns.find(n => n === 3)',
      'const rows = [{ x: 3, name: "a" }]',
      'const o = rows.map(p => ({ p, tag: `${p.name}-${p.x > 1 ? "big" : "small"}` }))[0]',
      '// 期望宽度 = k*evens.length + (hasBig?10:0) + total + first + o.p.x = 4+10+10+3+3 = 30',
      'const w = k * evens.length + (hasBig ? 10 : 0) + total + first + o.p.x',
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: w, y2: 0 },',
      '  { kind: "line", x1: w, y1: 0, x2: w, y2: 1 },',
      '  { kind: "line", x1: w, y1: 1, x2: 0, y2: 1 },',
      '  { kind: "line", x1: 0, y1: 1, x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      expect(bboxSize(out)[0]).toBeCloseTo(30, 6)
    }
  }, 180_000)

  it('嵌套箭头值经变量在 map 回调里调用（interp 的 CallExpression 分支回归）', async () => {
    const code = [
      'const rows = [{ x: 2 }]',
      'const fn = rows.map(p => ((q) => p.x + q))[0]',
      'const v = [10].map(q => fn(q))[0]',
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: v, y2: 0 },',
      '  { kind: "line", x1: v, y1: 0, x2: v, y2: 1 },',
      '  { kind: "line", x1: v, y1: 1, x2: 0, y2: 1 },',
      '  { kind: "line", x1: 0, y1: 1, x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      expect(bboxSize(out)[0]).toBeCloseTo(12, 6)
    }
  }, 180_000)
})