/**
 * @vitest-environment node
 *
 * 箭头作值（方案 2026-12-15-script-facility-extension §5.1）——**只收纯数据箭头**。
 *
 * 这条能力的价值不在"支持 JS 语法"，而在把生成器逐点展开的 `.map(x => …)` 还回来：
 * `secs.map(p => [p.x, p.y])` 这类"字段提取/重排"是数据驱动脚本的日常动作。
 *
 * 边界（本文件同时钉住两侧；见 plans/2026-12-25-arrow-args-relaxation-plan.md）：
 * - 收：表达式体、标识符或简单解构形参、体内仅允许白名单同步纯调用
 *   （`Math.<pure>`、`DEGREE`/`RADIAN`/`toRadians`/`parseInt` 等，且全局名未被遮蔽）；
 * - 拒：block body、默认值/rest/计算键/方法/getter/setter 形参、async、
 *   原生方法调用 / 任意用户函数调用 / `Math.random` / 嵌套数组 HOF（vm 会把命名空间调用
 *   发射成 `await`，非 async 箭头里就是语法错）。
 *
 * 拒的两类错误码不同，各有权威归属（docs/language-design.md §2.1 / §5）：
 * - 纯数据箭头自身违约（block body / 非法形参 / async / 可选链 / 展开 / 非白名单调用 /
 *   被遮蔽的全局 callee）→ `E_VALUE`（metadata-extractor 的 pure data arrow 门禁）；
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
import { extractMetadata } from '../../src/lang/metadata-extractor'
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

  it('非法形参 / async / 非白名单调用等纯数据违约 → E_VALUE（文案指路）', async () => {
    const cases = [
      'const f = rows.map(async p => p.x)',
      // 白名单的其余边界：可选链、展开、默认值形参、剩余形参、解构默认值、方法调用、非白名单调用
      'const f = rows.map(p => p?.x)',
      'const f = rows.map(p => ({ ...p }))',
      'const f = rows.map((p = 1) => p.x)',
      'const f = rows.map((...p) => p.length)',
      'const f = rows.map(({ x = 0 }) => x)',
      'const f = rows.map(p => p.x.toFixed(1))',
      'const f = rows.map(p => Math.random())',
      // 受控块体边界：var、赋值、循环、await、非白名单调用
      'const f = rows.map(p => { var q = p.x; return q })',
      'const f = rows.map(p => { let q = 1; q = 2; return q })',
      'const f = rows.map(p => { return Math.random() })',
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
        expect(err?.code, stmt).toBe('E_VALUE')
        expect(err?.message ?? '', stmt).toMatch(/pure data arrow/)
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

  it('白名单纯调用：op 实参内嵌 rows.map + 顶层 rows.map，两后端几何一致', async () => {
    const code = [
      'const R = 20',
      'const angles = [0, DEGREE(60), DEGREE(120)]',
      'const face = cad.profile({ contours: [{ segments: angles.map((a, i) => ({',
      '  kind: "line",',
      '  x1: Math.cos(a) * R, y1: Math.sin(a) * R,',
      '  x2: Math.cos(angles[(i + 1) % 3]) * R, y2: Math.sin(angles[(i + 1) % 3]) * R,',
      '})) }] })',
      'const part = cad.extrude(face, 5 * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      // 三角形顶点 (20,0), (10,10√3), (-10,10√3)：width = 30, depth = 10√3
      expect(bboxSize(out)[0]).toBeCloseTo(30, 6)
      expect(bboxSize(out)[1]).toBeCloseTo(10 * Math.sqrt(3), 6)
      expect(bboxSize(out)[2]).toBeCloseTo(5, 6)
    }
  }, 180_000)

  it('白名单纯调用全集：Math.* / 嵌套纯调用 / 角度单位 / parseFloat / parseInt / isNaN / isFinite', async () => {
    const code = [
      'const vals = [1, -2]',
      'const w = (',
      '  vals.map(x => Math.abs(x))[0] +',                 // 1
      '  vals.map(x => Math.sqrt(x * x))[1] +',           // 2
      '  vals.map(x => Math.cos(Math.sin(x)))[0] +',      // ~0.666
      '  [30].map(a => toRadians(a))[0] * 10 +',          // ~5.236
      '  [60].map(a => RADIAN(a))[0] * 10 +',             // 600（RADIAN 恒等弧度）
      '  ["2.5"].map(s => parseFloat(s))[0] +',           // 2.5
      '  ["7"].map(s => parseInt(s, 10))[0] +',           // 7
      '  [1].map(x => isNaN(x) ? 0 : 1)[0] +',            // 1
      '  [1].map(x => isFinite(x) ? 1 : 0)[0]',           // 1
      ')',
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: w, y2: 0 },',
      '  { kind: "line", x1: w, y1: 0, x2: w, y2: 1 },',
      '  { kind: "line", x1: w, y1: 1, x2: 0, y2: 1 },',
      '  { kind: "line", x1: 0, y1: 1, x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    const expected =
      1 + 2 + Math.cos(Math.sin(1)) + (30 * Math.PI / 180) * 10 + 60 * 10 + 2.5 + 7 + 1 + 1
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      expect(bboxSize(out)[0]).toBeCloseTo(expected, 6)
    }
  }, 180_000)

  it('白名单纯调用边界：非白名单调用 / 全局遮蔽 / 嵌套 HOF → E_VALUE；命名空间回调 → E_CONTROL_FLOW', async () => {
    const valueCases = [
      'const rows = [{ x: 1 }]\nconst f = p => p.x\nconst w = cad.box(rows.map(p => f(p))[0], 1, 1)',
      'const rows = [{ x: 1 }]\nconst w = cad.box(rows.map(p => p.tags.map(t => Math.cos(t)))[0], 1, 1)',
      'const rows = [{ x: 1 }]\nconst w = cad.box(rows.map(Math => Math.cos(1))[0], 1, 1)',
      'const rows = [{ x: 1 }]\nconst w = cad.box(rows.map(parseInt => parseInt("1"))[0], 1, 1)',
      'const Math = { cos: x => x * 2 }\nconst rows = [{ x: 1 }]\nconst w = cad.box(rows.map(p => Math.cos(p.x))[0], 1, 1)',
      'const rows = [{ x: 1 }]\nconst w = cad.box(rows.map(p => Math.random())[0], 1, 1)',
    ]
    const controlCases = [
      'const rows = [{ x: 1 }]\nconst w = cad.box(rows.map(p => cad.box(1, 1, 1))[0], 1, 1)',
      'const rows = [{ x: 1 }]\nconst w = cad.box(rows.map(p => fai.circle(p.x))[0], 1, 1)',
    ]
    for (const code of [...valueCases, ...controlCases]) {
      const isControl = controlCases.includes(code)
      for (const backend of ['vm', 'interpreter'] as const) {
        const rt = createRuntime(ports(), undefined, { execBackend: backend })
        let err: (Error & { code?: string }) | undefined
        try {
          await rt.execute(code)
        } catch (e) {
          err = e as Error & { code?: string }
        }
        expect(err?.code, code).toBe(isControl ? 'E_CONTROL_FLOW' : 'E_VALUE')
        if (!isControl) expect(err?.message ?? '', code).toMatch(/pure data arrow/)
      }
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

describe('箭头作值 — 简单解构形参（2026-12-25 阶段 2）', () => {
  it('解构形参 + 白名单纯调用，在 op 实参里两后端几何一致', async () => {
    const code = [
      'const pts = [{ x: 0, y: 0 }, { x: 7, y: 0 }, { x: 7, y: 10 }, { x: 0, y: 10 }]',
      'const face = cad.profile({ contours: [{ segments: pts.map(({ x, y }, i) => ({',
      '  kind: "line",',
      '  x1: Math.cos(DEGREE(0)) * x, y1: y,',
      '  x2: pts[(i + 1) % 4].x, y2: pts[(i + 1) % 4].y,',
      '})) }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      const size = bboxSize(out)
      expect(size[0]).toBeCloseTo(7, 5)
      expect(size[1]).toBeCloseTo(10, 5)
      expect(size[2]).toBeCloseTo(1, 5)
    }
  }, 180_000)

  it('解构形态全集在顶层 rows.map + 结果进几何断言', async () => {
    const valid = [
      'const rows = [{ x: 2, y: 3, p: { x: 4 } }, { x: 10, y: 20, p: { x: 30 } }]',
      'const pairs = [[1, 9], [3, 4]]',
      'const w = (',
      '  rows.map(({ x, y }) => x + y)[0] +',                      // 5
      '  rows.map(({ x: u, y: v }) => u * v)[0] +',                // 6
      '  pairs.map(([a, b]) => b - a)[0] +',                       // 8
      '  rows.map(({ p: { x } }) => x)[0] +',                      // 4
      '  [{ "x": 7 }].map(({ "x": a }) => a)[0]',                  // 7
      ')',
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: w, y2: 0 },',
      '  { kind: "line", x1: w, y1: 0, x2: w, y2: 1 },',
      '  { kind: "line", x1: w, y1: 1, x2: 0, y2: 1 },',
      '  { kind: "line", x1: 0, y1: 1, x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    for (const out of await both(valid)) {
      expect(out.failedAt).toBeUndefined()
      expect(bboxSize(out)[0]).toBeCloseTo(30, 6)
    }
  }, 180_000)

  it('解构名遮蔽顶层同名变量：不误提升 __ctx.x，顶层 x 保持不变', async () => {
    const code = [
      'const x = 999',
      'const rows = [{ x: 7, y: 0 }, { x: 7, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }]',
      'const face = cad.profile({ contours: [{ segments: rows.map(({ x }, i) => ({',
      '  kind: "line", x1: x, y1: rows[i].y,',
      '  x2: rows[(i + 1) % 4].x, y2: rows[(i + 1) % 4].y,',
      '})) }] })',
      'const part = cad.extrude(face, (x - 992) * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      const size = bboxSize(out)
      expect(size[0]).toBeCloseTo(7, 5)
      expect(size[1]).toBeCloseTo(10, 5)
      expect(size[2]).toBeCloseTo(7, 5)
    }
  }, 180_000)

  it('解构名与外部捕获变量并存（collectExprIdentifiers 只收自由变量）', async () => {
    const code = [
      'const R = 12',
      'const rows = [{ x: 3 }, { x: 3 }, { x: 3 }, { x: 3 }]',
      'const w = rows.map(({ x }) => x + R)[0]',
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
      expect(bboxSize(out)[0]).toBeCloseTo(15, 6)
    }
  }, 180_000)

  it('非法解构形参 → E_VALUE（pure data arrow）；顶层 function 解构形参 → E_STATEMENT', async () => {
    const valueCases = [
      'const rows = [{ x: 1 }]\nconst f = rows.map(({ x = 0 }) => x)',
      'const rows = [{ x: 1 }]\nconst f = rows.map((...xs) => xs.length)',
      'const k = "x"\nconst rows = [{ x: 1 }]\nconst f = rows.map(({ [k]: v }) => v)',
      'const rows = [{ x: 1 }]\nconst f = rows.map(({ x, ...rest }) => x)',
    ]
    for (const code of valueCases) {
      for (const backend of ['vm', 'interpreter'] as const) {
        const rt = createRuntime(ports(), undefined, { execBackend: backend })
        let err: (Error & { code?: string }) | undefined
        try {
          await rt.execute(code)
        } catch (e) {
          err = e as Error & { code?: string }
        }
        expect(err?.code, code).toBe('E_VALUE')
        expect(err?.message ?? '', code).toMatch(/pure data arrow/)
      }
    }
    const fnCode = 'function f({ x }) { return x }'
    for (const backend of ['vm', 'interpreter'] as const) {
      const rt = createRuntime(ports(), undefined, { execBackend: backend })
      let err: (Error & { code?: string }) | undefined
      try {
        await rt.execute(fnCode)
      } catch (e) {
        err = e as Error & { code?: string }
      }
      expect(err?.code).toBe('E_STATEMENT')
      expect(err?.message ?? '').toMatch(/function params must be plain identifiers/)
    }
  }, 180_000)

  it('顺带修复既有分叉：顶层数组字面量 .map 解构回调双后端一致', async () => {
    const code = [
      'const v = [{ x: 1, y: 2 }, { x: 3, y: 4 }].map(({ x, y }, i) => x + y + i)[0]',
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
      expect(bboxSize(out)[0]).toBeCloseTo(3, 6)
    }
  }, 180_000)

  it('JS 解构边界 parity：缺键 / 短数组给 undefined；null/undefined 源两端运行期均失败', async () => {
    const code = [
      'const a = [{}].map(({ x }) => x === undefined ? 1 : 0)[0]',
      'const b = [[1]].map(([p, q]) => q === undefined ? 2 : 0)[0]',
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: a + b, y2: 0 },',
      '  { kind: "line", x1: a + b, y1: 0, x2: a + b, y2: 1 },',
      '  { kind: "line", x1: a + b, y1: 1, x2: 0, y2: 1 },',
      '  { kind: "line", x1: 0, y1: 1, x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      expect(bboxSize(out)[0]).toBeCloseTo(3, 6)
    }

    for (const bad of [
      'const v = [undefined].map(([a]) => a)[0]',
      'const v = [null].map(({ x }) => x)[0]',
    ]) {
      for (const out of await both(bad)) {
        expect(out.failedAt).toBeDefined()
      }
    }
  }, 180_000)
})

describe('箭头作值 — 受控块体双后端 parity（2026-12-25 阶段 3）', () => {
  /** 用一段矩形轮廓承载数值 w，断言两后端几何一致。 */
  async function rectWidth(wExpr: string, extraLines: string[] = [], expected: number): Promise<void> {
    const code = [
      ...extraLines,
      ...wExpr.split('\n'),
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: w, y2: 0 },',
      '  { kind: "line", x1: w, y1: 0, x2: w, y2: 1 },',
      '  { kind: "line", x1: w, y1: 1, x2: 0, y2: 1 },',
      '  { kind: "line", x1: 0, y1: 1, x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    for (const out of await both(code)) {
      expect(out.failedAt, code).toBeUndefined()
      expect(bboxSize(out)[0], code).toBeCloseTo(expected, 5)
    }
  }

  it('① 局部遮蔽顶层同名变量，顶层值未被污染', async () => {
    // vs = [3, 5, 7]，顶层 a = 10 → w = 25（若 a 被污染成 6 则为 21）
    await rectWidth(
      'const w = vs[0] + vs[1] + vs[2] + a',
      [
        'const a = 10',
        'const rows = [1, 2, 3]',
        'const vs = rows.map(i => { const a = i * 2; return a + 1 })',
      ],
      25,
    )
  }, 180_000)

  it('② 分支、提前 return 与 else if', async () => {
    // [1, 12, 6, 8] → 27
    await rectWidth(
      'const w = vs[0] + vs[1] + vs[2] + vs[3]',
      [
        'const rows = [1, 2, 3, 4]',
        'const vs = rows.map(i => {',
        '  if (i > 2) { return i * 2 }',
        '  else if (i === 2) { return i + 10 }',
        '  return i',
        '})',
      ],
      27,
    )
  }, 180_000)

  it('③ 阶段 1 + 阶段 3 组合：块内 const + Math.cos / DEGREE 捕获外部 R', async () => {
    const expected = 20 + 20 * Math.cos(Math.PI / 6) + 20 * Math.cos(Math.PI / 3)
    await rectWidth(
      'const w = vs[0] + vs[1] + vs[2]',
      [
        'const R = 20',
        'const rows = [0, 1, 2]',
        'const vs = rows.map(i => { const q = Math.cos(i * DEGREE(30)) * R; return q })',
      ],
      expected,
    )
  }, 180_000)

  it('⑥ 块体箭头直接写在 op 实参里（profile.contours.segments.map）', async () => {
    await rectWidth(
      'const w = vs[0] + vs[1] + vs[2] + vs[3]',
      [
        'const pts = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }, { x: 0, y: 4 }]',
        'const vs = pts.map(({ x, y }) => { const q = x + y; return q })',
      ],
      14,
    )
    const nested = [
      'const pts = [{ x: 0, y: 0 }, { x: 7, y: 0 }, { x: 7, y: 10 }, { x: 0, y: 10 }]',
      'const face = cad.profile({ contours: [{ segments: pts.map(({ x, y }, i) => {',
      '  const q = Math.cos(DEGREE(0)) * x',
      '  return { kind: "line", x1: q, y1: y, x2: pts[(i + 1) % 4].x, y2: pts[(i + 1) % 4].y }',
      '}) }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    for (const out of await both(nested)) {
      expect(out.failedAt, nested).toBeUndefined()
      const size = bboxSize(out)
      expect(size[0]).toBeCloseTo(7, 5)
      expect(size[1]).toBeCloseTo(10, 5)
    }
  }, 180_000)

  it('⑦ 块内局部声明不泄漏到外层同名变量', async () => {
    // vs = [5, 0]，顶层 t = 9 → w = 14
    await rectWidth(
      'const w = vs[0] + vs[1] + t',
      [
        'const t = 9',
        'const rows = [1, 0]',
        'const vs = rows.map(i => { if (i > 0) { const t = 5; return t } return 0 })',
      ],
      14,
    )
  }, 180_000)

  it('⑧ return; 提前返回 undefined 与块尾自然结束 → 两后端一致', async () => {
    await rectWidth(
      'const w = (vs[0] === 1 ? 1 : 0) + (vs[1] === undefined ? 2 : 0) + (vs[2] === 3 ? 4 : 0) + (vs2[0] === undefined ? 8 : 0)',
      [
        'const rows = [1, 2, 3]',
        'const vs = rows.map(i => { if (i === 2) { return; } return i })',
        'const vs2 = rows.map(i => { if (i === 2) {} })',
      ],
      15,
    )
  }, 180_000)

  it('④ 块体箭头捕获外部 R，argSources 依赖含 R 不含块内局部名 q', () => {
    const code = [
      'const R = 20',
      'const rows = [1, 2]',
      'const part = cad.box(rows.map(i => { const q = Math.cos(i * DEGREE(30)) * R; return q })[0], 1, 1)',
    ].join('\n')
    const meta = extractMetadata(code)
    const src = meta.argSources.find((a) => a.text.includes('const q'))
    expect(src).toBeDefined()
    // 顶层 const 参数落在 params；单位常量 DEGREE 落在 refs（既有约定）
    expect(src?.params).toContain('R')
    expect(src?.params).toContain('rows')
    expect(src?.refs).toContain('DEGREE')
    expect([...(src?.params ?? []), ...(src?.refs ?? [])]).not.toContain('q')
    expect([...(src?.params ?? []), ...(src?.refs ?? [])]).not.toContain('i')
  })

  it('⑨ setUnits({ length: "inch" }) 下块体内裸数字不被 unitWraps 二次换算', async () => {
    // Gate 3 钉死：检查器对块体箭头体不生成 unitWraps（q = 5 保持裸 5，而非 5 * INCH）；
    // 结果 w = 13 按脚本长度单位 inch 解释，毫米包围盒宽 = 13 * 25.4。
    const code = [
      'cad.setUnits({ length: "inch" })',
      'const rows = [1, 2]',
      'const vs = rows.map(i => { const q = 5; return q + i })',
      'const w = vs[0] + vs[1]',
      'const face = cad.profile({ contours: [{ segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: w, y2: 0 },',
      '  { kind: "line", x1: w, y1: 0, x2: w, y2: 1 },',
      '  { kind: "line", x1: w, y1: 1, x2: 0, y2: 1 },',
      '  { kind: "line", x1: 0, y1: 1, x2: 0, y2: 0 },',
      '] }] })',
      'const part = cad.extrude(face, 1 * MM)',
    ].join('\n')
    expect(extractMetadata(code).unitWraps).toEqual([])
    for (const out of await both(code)) {
      expect(out.failedAt).toBeUndefined()
      expect(bboxSize(out)[0]).toBeCloseTo(13 * 25.4, 4)
    }
  }, 180_000)

  it('⑤ 受控块体禁用项：for/try/cad.* → E_CONTROL_FLOW；var/赋值/random → E_VALUE', async () => {
    const controlCases = [
      'const rows = [1]\nconst f = rows.map(i => { for (let k = 0; k < 2; k++) {} return i })',
      'const rows = [1]\nconst f = rows.map(i => { try { return i } catch (e) { return 0 } })',
      'const rows = [1]\nconst f = rows.map(i => { const q = cad.box(1, 1, 1); return i })',
    ]
    const valueCases = [
      'const rows = [1]\nconst f = rows.map(i => { var q = i; return q })',
      'const rows = [1]\nconst f = rows.map(i => { let q = 1; q = 2; return q })',
      'const rows = [1]\nconst f = rows.map(i => { return Math.random() })',
    ]
    for (const [cases, expected] of [[controlCases, 'E_CONTROL_FLOW'], [valueCases, 'E_VALUE']] as const) {
      for (const code of cases) {
        for (const backend of ['vm', 'interpreter'] as const) {
          const rt = createRuntime(ports(), undefined, { execBackend: backend })
          let err: (Error & { code?: string }) | undefined
          try {
            await rt.execute(code)
          } catch (e) {
            err = e as Error & { code?: string }
          }
          expect(err?.code, `${backend}: ${code}`).toBe(expected)
          if (expected === 'E_VALUE') expect(err?.message ?? '', code).toMatch(/pure data arrow/)
        }
      }
    }
  }, 180_000)
})