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
 * 三个后端面都要一致：静态提取（E_VALUE）、vm 发射（形参不许被提升成 `__ctx.p`）、
 * interp（自然求值）。
 *
 * Run: npx vitest run test/cad-runtime/arrow-args.test.ts
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'

function ports(): HostPorts {
  return { events: { emit: () => undefined } } as HostPorts
}

let vm: CadRuntime
let interp: CadRuntime

beforeAll(async () => {
  await initOcctWasm()
  await getActiveBrepEngine()
}, 120_000)

/** 每段脚本两个后端各跑一遍（每个后端一个干净 runtime，避免测试间串 ctx）。 */
async function both(code: string): Promise<Array<{ failedAt?: { message: string; code?: string }; infos: string[] }>> {
  const out: Array<{ failedAt?: { message: string; code?: string }; infos: string[] }> = []
  for (const backend of ['vm', 'interpreter'] as const) {
    const rt = createRuntime(ports(), undefined, { execBackend: backend })
    out.push(await rt.execute(code))
  }
  return out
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

  it('block body / 解构形参 / 体内调用 / async → E_VALUE（文案指路）', async () => {
    const cases = [
      'const f = rows.map(p => { return p.x })',
      'const f = rows.map(({ x }) => x)',
      'const f = rows.map(p => fai.circle(p.x))',
      'const f = rows.map(async p => p.x)',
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
    }
  }, 180_000)
})