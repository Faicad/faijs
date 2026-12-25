/**
 * direct-executor — 无 IR 执行器测试（P2）
 *
 * 覆盖：
 * - execute/append/update 基本语义（共享 ctx、行号增量、清 ctx 全量）；
 * - 文本变换产物正确性（ctx 提升 / await / 解构 / 顶层函数）；
 * 注意：几何 op 依赖全局 backends（mesh 模式），用「先跑一次 reference
 * runtime 认领全局 backends」的方式提供环境（与 execute-code.test 同构）。
 */

import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import { DirectExecutor } from '../../src/cad-runtime/direct-executor'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeContentKey } from '../../src/cad-runtime/content-key'
import { isMeshShape } from '../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { createExecutionContext } from '../../src/runtime-state'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

const CODE = [
  'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
  'let part1 = cad.sphere({ radius: 10 })',
  'let part2 = cad.union(part0, part1)',
].join('\n')

/** 收集 mesh 输出内容 key（Map 名序排序；几何一致性判定）。 */
function fingerprint(ctx: Record<string, unknown>): string[] {
  const keys: string[] = []
  for (const [name, v] of Object.entries(ctx)) {
    if (isMeshShape(v)) keys.push(`${name}:${computeContentKey(v.positions, v.indices)}`)
  }
  keys.sort()
  return keys
}

describe('DirectExecutor: execute（共享 ctx / 基本产出）', () => {
  it('accepts an explicit executionContext option', () => {
    const ex = new DirectExecutor({ namespaces: { cad: {} as never }, executionContext: createExecutionContext() })
    expect(ex).toBeInstanceOf(DirectExecutor)
  })
  // 全局 backends 认领：用一个 mesh runtime 提供环境（与 execute-code 同构）
  const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
  const cadNs = createApiNamespaceWithEditorOps()

  it('execute 三行 op：ctx 含全部 shape 且几何内容合法', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    // 先让全局 backends 归属一个存活 runtime（mesh 模式），几何 op 才能 dispatch
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const out = await ex.execute(CODE)
    expect(out.failedAt).toBeUndefined()
    expect(out.ctxKeys).toContain('part0')
    expect(out.ctxKeys).toContain('part2')
    expect(out.executedLines).toEqual([1, 2, 3])
    const fp = fingerprint(ex.ctx)
    expect(fp).toHaveLength(3)
    expect(isMeshShape(ex.ctx.part2)).toBe(true)
  })

  it('execute 结果与 CadRuntime.execute 几何一致（A-17 抽样）', async () => {
    const baseline = await rt.execute(CODE)
    const baselineKeys: string[] = []
    for (const [name, shape] of baseline.outputs) {
      if (isMeshShape(shape)) baselineKeys.push(`${name}:${computeContentKey(shape.positions, shape.indices)}`)
    }
    baselineKeys.sort()

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute(CODE)
    expect(out.failedAt).toBeUndefined()
    const directKeys = fingerprint(ex.ctx)
    expect(directKeys).toEqual(baselineKeys)
  })

  it('append：只执行新行（旧 op 不重跑），共享 ctx 可见旧变量', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const first = await ex.execute(CODE.split('\n').slice(0, 2).join('\n'))
    expect(first.executedLines).toEqual([1, 2])

    const second = await ex.append(CODE.split('\n').slice(2).join('\n'))
    expect(second.executedLines).toEqual([3])
    expect(ex.listCtxKeys()).toContain('part0')
    expect(isMeshShape(ex.ctx.part2)).toBe(true)
    expect(fingerprint(ex.ctx)).toHaveLength(3)
  })

  it('update：清 ctx 全量重跑（R3）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    await ex.execute('let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })')
    const out = await ex.update('let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })', 'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })')
    expect(out.failedAt).toBeUndefined()
    const fp = fingerprint(ex.ctx)
    expect(fp).toHaveLength(1)
    // 仅保留新输出（ctx 已清）
    expect(ex.listCtxKeys()).toEqual(['part0'])
  })
})

describe('DirectExecutor: 顶层函数 / 解构 / 参数', () => {
  it('顶层函数定义提升到 ctx 并可被后续行调用', async () => {
    const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const cadNs = createApiNamespaceWithEditorOps()
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const code = [
      'function doubleIt(x) { return cad.scale(x, 2) }',
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part1 = doubleIt(part0)',
    ].join('\n')
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    expect(typeof ex.ctx.doubleIt).toBe('function')
    expect(isMeshShape(ex.ctx.part1)).toBe(true)
  })

  it('解构 op 行：多输出写入 ctx', async () => {
    const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const cadNs = createApiNamespaceWithEditorOps()
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const code = [
      'let part0 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] })',
      'const { front: part1, back: part2 } = cad.fai_split(part0)',
    ].join('\n')
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    expect(isMeshShape(ex.ctx.part1)).toBe(true)
    expect(isMeshShape(ex.ctx.part2)).toBe(true)
  })

  it('参数预置（opts.params）注入 ctx', async () => {
    const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const cadNs = createApiNamespaceWithEditorOps()
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute('let part0 = cad.box(size, size, size, { pnt: [-size / 2, -size / 2, -size / 2] })', {
      params: { size: 20 },
    })
    expect(out.failedAt).toBeUndefined()
    expect(ex.ctx.size).toBe(20)
    expect(isMeshShape(ex.ctx.part0)).toBe(true)
  })

  it('单行失败 → failedAt 携带行号（不中断后续 API 使用）', async () => {
    const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    const cadNs = createApiNamespaceWithEditorOps()
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const code = [
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part1 = cad.no_such_op(part0)',
    ].join('\n')
    const out = await ex.execute(code)
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.lineNo).toBe(2)
    expect(out.failedAt?.index).toBe(1)
    expect(out.failedAt?.callee).toBe('no_such_op')
  })
})

describe('DirectExecutor: 本机函数 ABI（§3.4/§3.6 位置 + 按名）', () => {
  // 全局 backends 认领：用一个 mesh runtime 提供环境（与 execute-code 同构）
  const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
  const cadNs = createApiNamespaceWithEditorOps()

  beforeEach(async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  })

  it('对象实参按形参名解包：makeArray({ n: 3 }) 的 n 是 3 而非对象（ABI 回归）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const code = [
      'function makeArray(n) { return [10, 20, 30].slice(0, n) }',
      'const result = makeArray({ n: 3 })',
    ].join('\n')
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    // 修复前：n 收到整个 { n: 3 } 对象 → slice(0, NaN→0) → result = [] → 断言失败
    expect(ex.ctx.result).toEqual([10, 20, 30])
  })

  it('位置实参占前 M 位，尾部对象键映射剩余形参', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const code = [
      'function add(a, b) { return a + b }',
      'const result = add(1, { b: 2 })',
    ].join('\n')
    const out = await ex.execute(code)
    expect(out.failedAt).toBeUndefined()
    // 修复前：b 收到 { b: 2 } 对象 → 1 + "[object Object]" → 断言失败
    expect(ex.ctx.result).toBe(3)
  })

  it('repro 全链：命名参数驱动数组构造后 union 不报 input is not BREP', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const code = [
      'async function makeArray(n) {',
      '  let parts = [cad.box(10, 10, 10, { pnt: [0, 0, 0] }), cad.box(10, 10, 10, { pnt: [0, 0, 0] })].slice(0, n)',
      '  return cad.union(parts[0], parts[1])',
      '}',
      'let n = 4',
      'let part0 = makeArray({ n })',
    ].join('\n')
    const out = await ex.execute(code)
    // 修复前：n 收到对象 → slice(0, NaN→0) → parts 空 → union(undefined, undefined) → boolean input is not BREP
    expect(out.failedAt).toBeUndefined()
    expect(isMeshShape(ex.ctx.part0)).toBe(true)
  })

  it('命名空间调用的对象实参保持对象原样（ABI 不作用于命名空间）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    // 尾随 { centered: true } 必须原样到达 cad.box（若被 ABI 误解包会丢 centered 语义）
    const out = await ex.execute('let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })')
    expect(out.failedAt).toBeUndefined()
    expect(isMeshShape(ex.ctx.part0)).toBe(true)
  })
})

describe('DirectExecutor A-17: fixture 对拍（扁平行式 op 行）', () => {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const fixturesRoot = join(here, '..', '..', '..', 'tests', 'faijs')
  const files: string[] = []
  const collect = (dir: string): void => {
    for (const ent of readdirSync(dir)) {
      const p = join(dir, ent)
      if (statSync(p).isDirectory()) collect(p)
      else if (ent.endsWith('.faijs')) files.push(p)
    }
  }
  collect(fixturesRoot)

  let rt: CadRuntime
  const cadNs = createApiNamespaceWithEditorOps()
  beforeAll(async () => {
    rt = new CadRuntime(defaultPorts(), { cad: cadNs })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  })

  it.each(files.map((f) => [f]))('parity outputs: %s', async (file: string) => {
    const code = readFileSync(file, 'utf8')
    // 需要字体/资产/注册库的 fixture（text/engrave/load/第三方库）在裸 mesh 环境下
    // 两边都会失败——不在无环境 corpus 内（对拍在宿主注入对应 ports 后验收）。
    let baseline: Awaited<ReturnType<CadRuntime['execute']>>
    try {
      baseline = await rt.execute(code)
    } catch {
      return
    }
    if (baseline.failedAt) return

    const baselineKeys: string[] = []
    for (const [name, shape] of baseline.outputs) {
      if (isMeshShape(shape)) baselineKeys.push(`${name}:${computeContentKey(shape.positions, shape.indices)}`)
    }
    baselineKeys.sort()

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    let out: Awaited<ReturnType<DirectExecutor['execute']>>
    try {
      out = await ex.execute(code)
    } catch {
      // baseline 成功而 DirectExecutor 抛错 = 真实分歧
      throw new Error(`DirectExecutor threw but baseline succeeded: ${file}`)
    }
    if (out.failedAt) {
      // baseline 成功而 DirectExecutor 失败 = 真实分歧
      throw new Error(
        `DirectExecutor failed but baseline succeeded: ${file} :: ${out.failedAt.callee}: ${out.failedAt.message}`,
      )
    }
    const directKeys = fingerprint(ex.ctx)
    // 空脚本 / 纯参数脚本两边都无输出 → 跳过
    if (baselineKeys.length === 0 && directKeys.length === 0) return
    expect(directKeys).toEqual(baselineKeys)
  })
})

describe('DirectExecutor: E4 执行选项（beforeStatement / executionTimeoutMs）', () => {
  // 全局 backends 认领：用一个 mesh runtime 提供环境（与 execute-code 同构）
  const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
  const cadNs = createApiNamespaceWithEditorOps()

  beforeEach(async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  })

  it('beforeStatement：execute 每个已执行单元触发一次（第一参数 s+行号，第二参数行号）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const calls: Array<[string, number]> = []
    const out = await ex.execute(CODE, { beforeStatement: (id, line) => calls.push([id, line]) })
    expect(out.failedAt).toBeUndefined()
    expect(calls).toEqual([
      ['s1', 1],
      ['s2', 2],
      ['s3', 3],
    ])
  })

  it('beforeStatement：append 只对新单元触发（旧单元不进钩子）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await ex.execute(CODE)
    const calls: string[] = []
    const out = await ex.append('let part3 = cad.translate(part2, [1, 0, 0])', {
      beforeStatement: (id) => calls.push(id),
    })
    expect(out.failedAt).toBeUndefined()
    expect(calls).toEqual(['s4'])
  })

  it('executionTimeoutMs：超时抛 ExecutionLimitError（code = E_EXEC_LIMIT）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    // 若干廉价单元确保远超 1ms 总耗时；deadline 在单元循环内逐单元检查 → 必然触发
    const code = Array.from({ length: 600 }, (_, i) => `let v${i} = ${i}`).join('\n')
    await expect(ex.execute(code, { executionTimeoutMs: 1 })).rejects.toMatchObject({
      name: 'ExecutionLimitError',
      code: 'E_EXEC_LIMIT',
    })
  })

  it('executionTimeoutMs 未超时：正常完成，failedAt 无', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute(CODE, { executionTimeoutMs: 60_000 })
    expect(out.failedAt).toBeUndefined()
    expect(out.executedLines).toEqual([1, 2, 3])
  })
})

describe('DirectExecutor: transformArg 保留嵌套算术括号（回归 2026-09-08）', () => {
  const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
  const cadNs = createApiNamespaceWithEditorOps()

  it('op 实参 `-((((15-8)/2)+(10/2))+0.555)` 求值为 -9.055（而非 JS 优先级重解释的 -13.445）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const out = await ex.execute([
      'let a = cad.box(2, 2, 2, { pnt: [-1, -1, -1] })',
      'let b = cad.translate(a, { offset: [-((((15 - 8) / 2) + (10 / 2)) + 0.555), 0, 0] })',
      'let result = b',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    const mesh = ex.ctx.b as { positions: Float32Array }
    let minX = Infinity
    for (let i = 0; i < mesh.positions.length; i += 3) {
      if (mesh.positions[i] < minX) minX = mesh.positions[i]
    }
    // box half-width 1, center x=-9.055 → xmin=-10.055; with parens dropped
    // the center is -13.445 → xmin=-14.445
    expect(Math.abs(minX + 10.055)).toBeLessThan(1e-6)
  })
})

describe('DirectExecutor: P25 裸调用原地写回（§3.7 规则 2）', () => {
  const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
  const cadNs = createApiNamespaceWithEditorOps()

  it('修改类裸调用 fai_drill(part0) 无赋值 → 结果落在 part0（几何变化 + inplaceWrites 登记）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const before = new DirectExecutor({ namespaces: { cad: cadNs } })
    await before.execute('let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })')
    const out = await ex.execute([
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'cad.fai_drill(part0, { diameter: 4, depth: 0, position: [0, 0, 0] })',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(out.inplaceWrites?.get(2)).toBe('part0')
    // 只有 part0 一个 shape；钻孔后几何与原始 box 不同
    const fp = fingerprint(ex.ctx)
    expect(fp).toHaveLength(1)
    expect(fp[0]).not.toContain(fingerprint(before.ctx)[0].split(':')[1])
  })

  it('裸调用写回几何 = 显式赋值几何（双语义一致）', async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const bare = new DirectExecutor({ namespaces: { cad: cadNs } })
    await bare.execute([
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'cad.fai_drill(part0, { diameter: 4, depth: 0, position: [0, 0, 0] })',
    ].join('\n'))
    const assigned = new DirectExecutor({ namespaces: { cad: cadNs } })
    await assigned.execute([
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'part0 = cad.fai_drill(part0, { diameter: 4, depth: 0, position: [0, 0, 0] })',
    ].join('\n'))
    expect(fingerprint(bare.ctx)).toEqual(fingerprint(assigned.ctx))
  })

  it('只读裸调用（bboxCenter 返回纯数据）不写回：登记候选但值不变（运行时守卫）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const before = new DirectExecutor({ namespaces: { cad: cadNs } })
    await before.execute('let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })')
    const out = await ex.execute([
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'cad.bboxCenter(part0)',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    // 静态候选登记了 part0（首参），但 bboxCenter 返回 Vec3 非几何 → 运行时守卫不写回
    expect(out.inplaceWrites?.get(2)).toBe('part0')
    // part0 仍是原始 box（值未被替换）
    expect(fingerprint(ex.ctx)).toEqual(fingerprint(before.ctx))
  })

  it('裸调用写回参与后续语句（新值被消费）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const out = await ex.execute([
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'cad.fai_drill(part0, { diameter: 4, depth: 0, position: [0, 0, 0] })',
      'let part1 = cad.scale(part0, 2)',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(fingerprint(ex.ctx)).toHaveLength(2)
    expect(out.changed).toContain('part0')
  })

  it('本机函数裸调用返回 shape → 写回首参', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const out = await ex.execute([
      'function scale2(x) { return cad.scale(x, 2) }',
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'scale2(part0)',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(out.inplaceWrites?.get(3)).toBe('part0')
    const mesh = ex.ctx.part0 as { positions: Float32Array }
    let maxAbs = 0
    for (let i = 0; i < mesh.positions.length; i += 3) {
      maxAbs = Math.max(
        maxAbs,
        Math.abs(mesh.positions[i]),
        Math.abs(mesh.positions[i + 1]),
        Math.abs(mesh.positions[i + 2]),
      )
    }
    // scale 2：box 半宽 5 → 10（centered）
    expect(Math.abs(maxAbs - 10)).toBeLessThan(1e-4)
  })

  it('多 shape 参数裸调用写回第一个（subtract(part0, part1) → part0）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const out = await ex.execute([
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'let part1 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'cad.subtract(part0, part1)',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(out.inplaceWrites?.get(3)).toBe('part0')
    // part0 被减除（非原始 box），part1 保留
    expect(fingerprint(ex.ctx)).toHaveLength(2)
  })

  it('receiver 非几何对象（本机对象方法）不写回：值不变（运行时守卫兜底）', async () => {
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const out = await ex.execute([
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let meta = { label: "x", touch() { return "touched" } }',
      'meta.touch()',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    // touch 返回字符串（非几何）→ 运行时守卫不写回 meta（值保持不变）
    expect((ex.ctx.meta as { label: string }).label).toBe('x')
    expect(fingerprint(ex.ctx)).toHaveLength(1)
  })
})

describe('DirectExecutor: F1 字符串/模板/注释保护（标识符提升不改写非代码片段）', () => {
  const cadNs = createApiNamespaceWithEditorOps()

  /**
   * 白盒取发射文本（TS `private` 在运行时抹除；与 script-globals.test.ts 同法）。
   * F1 的缺陷只在**发射文本**里可见（运行时表现是静默挂错父级），故以文本断言为主。
   */
  function emitted(code: string): string {
    const de = new DirectExecutor({ namespaces: { cad: cadNs } })
    const internals = de as unknown as {
      parseAndTransform(code: string): Array<{ body: string }>
    }
    return internals.parseAndTransform(code).map((u) => u.body).join('\n')
  }

  it('块内与顶层标识符同名的字符串字面量保持原样（animation 钉子 p2-child-ref:83-105 的上游根因）', () => {
    // 修复前：`label = 'carrier'` 在块内被发射成 `__ctx.label = '__ctx.carrier'`
    const body = emitted([
      'let carrier = 1',
      "let label = 'empty'",
      'if (true) {',
      "  label = 'carrier'",
      '}',
    ].join('\n'))
    expect(body).toContain("__ctx.label = 'carrier'")
    expect(body).not.toContain("'__ctx.carrier'")
  })

  it('模板字面量：文本部分受保护，${…} 表达式仍照常提升', () => {
    const body = emitted([
      'let carrier = 1',
      "let label = 'empty'",
      'if (true) {',
      '  label = `carrier-${carrier}`',
      '}',
    ].join('\n'))
    expect(body).toContain('`carrier-')
    expect(body).not.toContain('__ctx.carrier-')
    expect(body).toContain('${__ctx.carrier}')
  })

  it('注释内的标识符不改写', () => {
    const body = emitted([
      'let carrier = 1',
      "let label = 'empty'",
      'if (true) {',
      '  // carrier stays a comment',
      "  label = 'ok'",
      '}',
    ].join('\n'))
    expect(body).toContain('// carrier stays a comment')
  })

  it('字符串里的命名空间成员形态不被改写（cad.box 文本原样保留）', () => {
    const body = emitted([
      "let label = 'empty'",
      'if (true) {',
      "  label = 'cad.box'",
      '}',
    ].join('\n'))
    expect(body).toContain("__ctx.label = 'cad.box'")
    expect(body).not.toContain("'__ns.cad.box'")
  })

  it('代码位置的真实引用仍照常提升（保护不误伤）', () => {
    const body = emitted([
      'let carrier = 1',
      'let n = 0',
      'if (true) {',
      '  n = n + 1',
      '}',
    ].join('\n'))
    expect(body).toContain('__ctx.n = __ctx.n + 1')
  })

  it('端到端：块内给同名变量赋字符串，ctx 拿到原样值（vm + interp 双后端一致）', async () => {
    for (const backend of ['vm', 'interpreter'] as const) {
      const ex = new DirectExecutor({ namespaces: { cad: cadNs }, execBackend: backend })
      const out = await ex.execute([
        'let carrier = 1',
        "let label = 'empty'",
        'if (true) {',
        "  label = 'carrier'",
        '}',
      ].join('\n'))
      expect(out.failedAt, backend).toBeUndefined()
      expect(ex.ctx.label, backend).toBe('carrier')
      expect(ex.ctx.carrier, backend).toBe(1)
    }
  }, 180_000)
})

/**
 * 逐单元耗时（`unitTimings`）的契约。
 *
 * 为什么钉住它：这是"哪一行慢"的唯一可信来源——外部前缀相减已被证伪
 * （contentKey 随行号变化 → 每个样本都是冷执行）。契约一旦破了（漏记一行、
 * 记上一轮的行、失败单元不记），性能排查就会静默指错行，而不是报错。
 */
describe('DirectExecutor: 逐单元耗时（unitTimings）', () => {
  const rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
  const cadNs = createApiNamespaceWithEditorOps()

  it('三行 op：每行一条，行号与 callee 对应，ms 非负且累计不超过墙钟', async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const wall0 = Date.now()
    const out = await ex.execute(CODE)
    const wall = Date.now() - wall0

    expect(out.failedAt).toBeUndefined()
    expect(out.unitTimings).toBeDefined()
    const timings = out.unitTimings!
    expect(timings.map((t) => t.line)).toEqual([1, 2, 3])
    expect(timings.map((t) => t.callee)).toEqual(['box', 'sphere', 'union'])
    for (const t of timings) {
      expect(t.ms, `line ${t.line}`).toBeGreaterThanOrEqual(0)
      expect(t.ms).toBeLessThanOrEqual(wall)
    }
    // getter 与 outcome 同源（runtime 从 getter 取，id 不一致就是两套账）
    expect(ex.getUnitTimings()).toEqual(timings)
  })

  it('第二轮只重放后缀：unitTimings 不得残留上一轮的行号', async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    await ex.execute(CODE)
    // 追加一行（append 只执行新单元）
    const out2 = await ex.append('let part3 = cad.translate(part2, [5, 0, 0])')
    expect(out2.failedAt).toBeUndefined()
    const timings = ex.getUnitTimings()
    expect(timings.map((t) => t.line)).toEqual([4])
    expect(timings.map((t) => t.callee)).toEqual(['translate'])
  })

  it('失败单元也记一条（便于判断"卡在哪一行失败"）', async () => {
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const out = await ex.execute([
      'let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let part1 = cad.no_such_op(part0)',
    ].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.lineNo).toBe(2)
    const timings = out.unitTimings ?? []
    expect(timings.map((t) => t.line)).toEqual([1, 2])
    expect(timings[1]!.callee).toBe('no_such_op')
  })
})
