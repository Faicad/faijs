/**
 * P23 cad 脚本面同源重建 — 执行卡验证套件
 *
 * cad 面形状句柄契约
 *
 * 覆盖（P23 执行卡「验证」三项）：
 *  ① 双源一致：`check()` 符号表 ≡ `cad` 命名空间键集（core 侧静态断言在
 *     src/lang/op-set-consistency.test.ts；这里在**根门面 runtime 的 libs.cad**
 *     上再断言一次）。2026-10-08（§2.7 / DEC-6、DEC-7）：原「cad 面 ⊆ 根门面导出面」
 *     的第三源已删除——库面公开什么只看库的作者是否需要；脚本面专属名字不得残留
 *     在入口面的反向守卫已随 2026-10-13 合并删除（原 `packages/faijs-extra/test/core-surface.test.ts` 已不存在）。
 *  ② D11 双形态（§6.3 box 样本）：`cad.box(10, 20, 30)`（位置形态）与
 *     `cad.box({ width: 10, depth: 20, height: 30 })`（对象形态）归一到同一实现，产物几何一致；
 *     primitives / transforms 抽样同规则。
 *  ③ 生成脚本面 op 在 `.faijs` 中可执行：compatOp 包装的 brep-only op
 *     （`cad.torus` / `cad.fuse` / `cad.cut` / `cad.offset` / `cad.clone`）端到端
 *     跑通（2026-12-15 分面后 cad 只有 BREP 一条链，无 mesh 模式可切）。
 *
 *  ⚠️ 语言边界历史记录（true-JS-subset 方案 2026-09-04 已放开）：P23 当时
 *  `.faijs` 解析器的调用实参白名单只有 Identifier（变量引用 → inputs）与
 *  ObjectExpression（args 对象），`const p1 = cad.torus(8, 2)` 曾报
 *  ParseError: unexpected argument type: Literal。true-JS-subset 方案落地后
 *  位置实参槽（StatementSummary.positional）接受任意合法 JS 表达式，该限制已取消。
 *  D11 的落点是 **cad 面函数本身**（§4.2「归一化位置：TS 面导出函数内部」）。
 *  所以本套件按两层验证：
 *    a) cad 面函数直接调两种形态 → 几何一致（②）；
 *    b) `.faijs` 对象形态执行结果 == 位置形态直调结果（② 的跨层等价）。
 *  位置形态已进 `.faijs`（positional 槽 + 增量 key 覆盖）；宿主编辑面板适配
 *  在 3d_editor 侧跟进。
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime, registerOcctBrepEngine, createApiNamespace } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { asPartName } from '@faicad/faijs/identity'
import { isShape, hasBrep } from '@faicad/faijs/shape'
import { SYMBOL_TABLE } from '../../../core/src/lang/symbol-table'
import { CONTRACT_VERSION } from '@faicad/faijs/runtime-state'
import { SCRIPT_FACE_OPS } from '@faicad/faijs/api/generated/script-face-manifest'
import { scriptFaceOps } from '@faicad/faijs/api/generated/script-face'
import * as facade from '@faicad/faijs'
import type { Shape } from '@faicad/faijs/shape/types'
import type { CadRuntime } from '@faicad/faijs/cad-runtime/runtime'

let rt: CadRuntime

beforeAll(async () => {
  await registerOcctBrepEngine()
  // 一个活着的 brep 模式 runtime：既给直调的 cad 面函数提供内核上下文，
  // 又充当 `.faijs` 执行环境（内核绑定是进程级单例，runtime 只注入库面）。
  rt = createRuntime(createNodePorts())
  const warm = await rt.execute('const g = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })')
  expect(warm.failedAt).toBeUndefined()
}, 120000)

afterAll(() => {
  rt?.dispose()
})

/** 归一 bbox 为可比较的整数六元组（消除浮点噪声）。 */
function bbox(s: Shape): number[] {
  return [...facade.bboxMin(s), ...facade.bboxMax(s)].map((v) => Math.round(v * 1e3))
}

/** cad 面函数直调（runtime 注入的同一批对象，createApiNamespace() 返回同键集）。 */
function cadFn(name: string): (...a: unknown[]) => Promise<Shape> {
  const fn = (createApiNamespace() as unknown as Record<string, unknown>)[name]
  expect(fn, `cad.${name}`).toBeDefined()
  return fn as (...a: unknown[]) => Promise<Shape>
}

describe('① 双源一致（符号表 ≡ cad 命名空间）', () => {
  it('check() 符号表 ≡ cad 命名空间键集（不含 contractVersion）', () => {
    const cad = (rt as unknown as { libs: Record<string, Record<string, unknown>> }).libs.cad
    const cadKeys = Object.keys(cad).filter((k) => k !== 'contractVersion').sort()
    expect(Object.keys(SYMBOL_TABLE).sort()).toEqual(cadKeys)
  })

  it('生成脚本面 op 全部在 cad 命名空间注册且带 dual-op 元数据（brep-only）', () => {
    const ns = createApiNamespace() as unknown as Record<
      string,
      { __faijs__dualOp?: { brep?: unknown; mesh?: unknown } }
    >
    const generated = scriptFaceOps as unknown as Record<string, unknown>
    for (const op of SCRIPT_FACE_OPS) {
      const fn = ns[op.name]
      expect(fn, `cad 命名空间缺脚本面 op "${op.name}"`).toBeDefined()
      // P25：view 三件套为原生库函数（无 dual-op 元数据）；compatOp 必须 brep-only
      const meta = fn!.__faijs__dualOp
      if (meta === undefined) continue
      expect(typeof meta.brep, `脚本面 op "${op.name}" 缺 brep 实现`).toBe('function')
      // 手写覆盖（cut/split/linearPattern/…）可带 mesh 路径，mesh 由手写版自行裁决。
      if (ns[op.name] !== generated[op.name]) continue
      expect(meta.mesh, `生成的 compatOp "${op.name}" 不应有 mesh 路径`).toBeUndefined()
    }
  })

  it('契约版本已升位（P23 v3）', () => {
    expect(CONTRACT_VERSION).toBe(3)
  })
})

describe('② D11 双形态：位置形态与对象形态归一到同一实现', () => {
  it('cad.box(10,20,30, { pnt: [0, 0, 0] }) ≡ cad.box({ width:10, depth:20, height:30, pnt: [0, 0, 0] })（几何一致）', async () => {
    const a = await cadFn('box')(10, 20, 30)
    const b = await cadFn('box')({ width: 10, depth: 20, height: 30 })
    expect(isShape(a)).toBe(true)
    expect(isShape(b)).toBe(true)
    expect(bbox(a)).toEqual(bbox(b))
  })

  it('cad.box(20,20,20, { pnt: [0, 0, 0] })（立方体）≡ cad.box({ width:20, depth:20, height:20, pnt: [0, 0, 0] })', async () => {
    expect(bbox(await cadFn('box')(20, 20, 20))).toEqual(bbox(await cadFn('box')({ width: 20, depth: 20, height: 20 })))
  })

  it('cylinder / cone / wedge 位置形态 ≡ 对象形态', async () => {
    expect(bbox(await cadFn('cylinder')(5, 40))).toEqual(
      bbox(await cadFn('cylinder')({ radius: 5, height: 40 })),
    )
    expect(bbox(await cadFn('cone')(10, 4, 30))).toEqual(
      bbox(await cadFn('cone')({ radiusBottom: 10, radiusTop: 4, height: 30 })),
    )
    expect(bbox(await cadFn('wedge')(30, 20, 45, 10))).toEqual(
      bbox(await cadFn('wedge')({ width: 30, height: 20, angleDeg: 45, length: 10 })),
    )
  })

  it('跨层等价：.faijs 位置形态产物 == 对象形态直调产物', async () => {
    const res = await rt.execute('const g = cad.box(10, 20, 30, { pnt: [0, 0, 0] })')
    expect(res.failedAt).toBeUndefined()
    const scripted = res.outputs.get(asPartName('g')) as Shape
    const direct = await cadFn('box')({ width: 10, depth: 20, height: 30, pnt: [0, 0, 0] })
    expect(bbox(scripted)).toEqual(bbox(direct))
  })

  it('translate / scale 位置形态 ≡ 对象形态（Shape 前置形参透传；P6：等比用 scale）', async () => {
    const warm = await rt.execute('const g = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })')
    const base = warm.outputs.get(asPartName('g')) as Shape
    expect(bbox(await cadFn('translate')(base, 10, 0, 0))).toEqual(
      bbox(await cadFn('translate')(base, { offset: [10, 0, 0] })),
    )
    expect(bbox(await cadFn('scale')(base, 2))).toEqual(
      bbox(await cadFn('scale')(base, { factor: 2 })),
    )
  })

  it('位置参数个数不符 → E_ARGS_FORM', async () => {
    let thrown: unknown
    try {
      await cadFn('box')(1, 2, 3, 4)
    } catch (e) {
      thrown = e
    }
    expect(String(thrown)).toMatch(/E_ARGS_FORM/)
  })
})

describe('③ 生成脚本面 op 在 .faijs 中执行', () => {
  // `cad.offset` deadlocks inside the vitest worker (see docs/analysis/2026-09-04-p23-cad-face-offset-vitest-hang.md),
  // but the identical script passes in ~56ms under plain Node + tsx. Run it in an isolated
  // child process with a hard 30s timeout so the vitest worker can never hang on it.
  it('cad.torus / cad.offset / cad.fuse / cad.cut 端到端（brep 模式，子进程隔离）', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const repoRoot = path.resolve(here, '../../../..')
    const tsxCli = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
    const child = path.join(here, 'cad-offset-child.mts')
    const childRun = spawnSync(process.execPath, [tsxCli, child], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 90_000,
      windowsHide: true,
    })
    expect(childRun.error, `cad.offset child spawn error: ${String(childRun.error)}`).toBeUndefined()
    expect(childRun.status, `cad.offset child timed out or exited non-zero (signal=${String(childRun.signal)}): ${childRun.stderr || childRun.stdout}`).toBe(0)
    const line = childRun.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? ''
    const parsed = JSON.parse(line) as { ok: boolean; names?: string[]; error?: string }
    expect(parsed.ok, parsed.error ?? childRun.stdout).toBe(true)
    expect(parsed.names).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'])
  }, 100_000)

  it('createRuntime 默认即 BREP 链：cad.clone / cad.fuse 跑通', async () => {
    const auto = createRuntime(createNodePorts())
    try {
      const res = await auto.execute(
        'const p0 = cad.box(15, 15, 15, { pnt: [-7.5, -7.5, -7.5] })\nconst p1 = cad.clone(p0)\nconst p2 = cad.fuse(p0, p1)',
      )
      expect(res.failedAt).toBeUndefined()
      expect(res.outputs.get(asPartName('p2'))).toBeDefined()
    } finally {
      auto.dispose()
    }
  })

  it('脚本面可用：cad.clone 收 faijs Shape，返回 faijs Shape（§6.3，2026-09-25 core-decouple）', async () => {
    // 脚本面：cad.clone 收 faijs Shape，返回 faijs Shape（brepjsCompat 面已随旧子包删除）
    const res = await rt.execute('const p0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })\nconst p1 = cad.clone(p0)')
    expect(res.failedAt).toBeUndefined()
    expect(res.outputs.get(asPartName('p1'))).toBeDefined()
  })

  it('Phase 1 提拔：cad.thread 在 .faijs 中执行（仅参数构造，occt 平台 op）', async () => {
    const res = await rt.execute('const t = cad.thread({ radius: 6, pitch: 2.5, height: 7.5 })')
    expect(res.failedAt).toBeUndefined()
    const s = res.outputs.get(asPartName('t')) as Shape | undefined
    expect(s, 'thread 产物').toBeDefined()
    expect(isShape(s!)).toBe(true)
    expect(hasBrep(s!)).toBe(true)
  })

  // GOTCHA: fixSelfIntersection 是 wire-only op（底层 repairOps.healWire），入参必须是 wire。
  // 当前脚本面（Phase 1）尚无 wire 构造入口（Phase 3 才补），故无法在 .faijs 内造出合法 wire。
  // 此测试钉住「compat 边界 + 错误传播」：op 已从脚本面可达、经 compatOp 封装、底层 Result err
  // 被正确收敛为 failedAt（callee/code 准确），而非崩溃或未定义行为。
  it('Phase 1 提拔：cad.fixSelfIntersection 在 .faijs 中可达且错误被 compat 边界正确收敛', async () => {
    const res = await rt.execute(
      'const p0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })\nconst p1 = cad.fixSelfIntersection(p0)',
    )
    expect(res, 'execute 必须返回（不崩溃）').toBeDefined()
    expect(res.failedAt, '非 wire 入参必须被 compat 边界收敛为 failedAt').toBeDefined()
    expect(res.failedAt!.callee).toBe('fixSelfIntersection')
    expect(res.failedAt!.code).toBe('E_FIX_SELF_INTERSECTION_FAILED')
    // Phase 3 补 wire 构造后，应增加「合法 wire 入参 → 成功」的正向用例。
  })
})
