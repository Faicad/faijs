/**
 * @vitest-environment node
 *
 * faijs-cli 测试 (P3-7)
 *
 * 测试内容：
 * 1. cliCheck: 合法 .faijs → ok=true
 * 2. cliCheck: 非法 .faijs → ok=false
 * 3. cliRun: 执行 .faijs → 产出 STL
 * 4. cliRun: 执行 .faijs → 产出 STEP (BREP mode)
 * 5. parseArgs: 命令行参数解析
 *
 * Run: npx vitest run src/node-host/cli.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync, existsSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { cliCheck, cliRun, cliView, cliMain, parseArgs, selectExportableTerminals, isExportableSolid } from '../../src/node-host/cli'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { ensureTestFontLoader } from '../../src/brep/text/fontTestHelper'

// CLI 测试：cad 命名空间已内置 createRuntime，无需额外注入
const CAD_LIBS = undefined

beforeAll(async () => {
  await registerOcctBrepEngine()
  ensureTestFontLoader()
}, 120000)

// P6：CLI fixture 随 test/faijs 移入 packages/tests（模块相对，与 cwd 无关）
const FIXTURES_DIR = fileURLToPath(new URL('../../../tests/faijs', import.meta.url))
// 草稿目录放 OS 临时目录：宿主注入的 safe-delete shim 对「仓库内目录单轮删除 >50 文件」
// 有批量守卫（afterAll 递归清理会抛 SAFE_DELETE_BULK_CONFIRM_REQUIRED 把整个 suite 判失败），
// 而 os.tmpdir() 在豁免名单里（见用户级记忆的 safe-delete shim 条目）。
const TMP_DIR = join(tmpdir(), 'faijs-cli-tests')

// Ensure tmp directory exists
beforeAll(() => {
  if (!existsSync(TMP_DIR)) {
    mkdirSync(TMP_DIR, { recursive: true })
  }
})

// Cleanup after tests
afterAll(() => {
  if (existsSync(TMP_DIR)) {
    rmSync(TMP_DIR, { recursive: true, force: true })
  }
})

// Need to import afterAll
import { afterAll } from 'vitest'

describe('cliCheck: dryRun validation', () => {
  it('valid .faijs file → ok=true', () => {
    const filePath = resolve(FIXTURES_DIR, 'boolean/box-boolean.faijs')
    const result = cliCheck(filePath)
    expect(result.ok).toBe(true)
    expect(result.errors).toHaveLength(0)
    expect(result.script).toBeDefined()
    expect(result.script!.callees).toContain('box')
    expect(result.script!.callees).toContain('sphere')
    expect(result.script!.callees).toContain('subtract')
  })

  it('invalid .faijs (parse error) → ok=false', () => {
    const badCode = `export default async (cad) => {
  const part0 = cad.box({ size: 20
}`
    // Write temp file
    const tmpFile = resolve(TMP_DIR, 'bad-parse.faijs')
    writeFileSync(tmpFile, badCode)
    const result = cliCheck(tmpFile)
    expect(result.ok).toBe(false)
    expect(result.errors[0].stage).toBe('parse')
  })

  it('invalid .faijs (unknown callee) → check ok=true (syntax gate only, runtime exposes)', async () => {
    const badCode = `export default async (cad) => {
  const part0 = cad.bogusFn({ size: 20 })
  return { shape: part0 }
}`
    const tmpFile = resolve(TMP_DIR, 'bad-symbol.faijs')
    writeFileSync(tmpFile, badCode)
    // T5: check() only does syntax gating (acorn parse + statement summary).
    // Unknown callees pass check and surface at runtime.
    const { createRuntime } = await import('../../src/cad-runtime/runtime')
    const ports = { events: { emit: () => {} } } as never
    const runtime = createRuntime(ports, undefined, undefined)
    const result = runtime.check(badCode)
    expect(result.ok).toBe(true)
    runtime.dispose()
  })

  // D11 (2026-09-28): cliCheck adds the static unknown-op guard on top of
  // runtime.check — an op the cad namespace doesn't have must fail `check`
  // instead of passing clean and dying at run time with
  // "__ns.cad.x is not a function" (the fcstd-port A1 class of breakage:
  // host forgot to merge a library namespace).
  it('GOTCHA: cliCheck on unknown op → ok=false, stage symbol (runtime.check alone still passes)', () => {
    const badCode = `export default async (cad) => {
  const part0 = cad.bogusFn({ size: 20 })
  return { shape: part0 }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-unknown-op.faijs')
    writeFileSync(tmpFile, badCode)
    const result = cliCheck(tmpFile)
    expect(result.ok).toBe(false)
    const sym = result.errors.find((e) => e.stage === 'symbol')
    expect(sym).toBeDefined()
    expect(sym!.message).toContain('cad.bogusFn')
  })

  it('cliCheck catches a genuinely unknown op → ok=false', () => {
    // After the 2026-10-13 merge, cad.createSketch is built-in and in the symbol
    // table. Test with a truly non-existent op.
    const code = `export default async (cad) => {
  const s0 = cad.bogusFn({ size: 20 })
  return { shape: s0 }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-unknown-op.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.stage === 'symbol' && e.message.includes('cad.bogusFn'))).toBe(true)
  })

  // After the 2026-10-13 merge, cad.createSketch is built-in — cliCheck recognizes
  // it from the symbol table without any host-side merging.
  it('cliCheck accepts built-in ops like cad.createSketch (no host merge needed)', () => {
    const code = `export default async (cad) => {
  const s0 = cad.createSketch({ geoms: [] })
  return { shape: s0 }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-builtin-sketch.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.errors.filter((e) => e.stage === 'symbol')).toEqual([])
    expect(result.ok).toBe(true)
  })

  // 2026-11-27：Shape 实例方法挂在 Shape 上，不在 createApiNamespace() 的 cad
  // 静态符号表里。当前错误值：cliCheck 报 `unknown op: cad.addGeneralNote ...`；
  // 应有正确值：ok=true（faijs run 本来就能执行这一行）。
  it('cliCheck accepts Shape instance methods such as part.addGeneralNote', () => {
    const code = `export default async (cad) => {
  const part0 = cad.box({ size: 20, pnt: [0, 0, 0] })
  part0.addGeneralNote({ items: [{ text: 'x' }] })
  return { shape: part0 }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-shape-pmi-method.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.errors.filter((e) => e.stage === 'symbol')).toEqual([])
    expect(result.ok).toBe(true)
  })

  // I6 的数组方法诊断是 receiver 调用，不能随实例方法一起放行：
  // `pts.push(...)` 必须继续报 "script does not support array method calls"。
  it('cliCheck still diagnoses array method calls on a receiver', () => {
    const code = `export default async (cad) => {
  let pts = [[0, 0, 0]]
  pts.push([10, 0, 0])
  return { shape: cad.box({ size: 20, pnt: [0, 0, 0] }) }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-receiver-array-method.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.ok).toBe(false)
    const sym = result.errors.find((e) => e.stage === 'symbol')
    expect(sym).toBeDefined()
    expect(sym!.message).toContain('script does not support array method calls')
  })

  it('cliCheck catches unknown op alongside a known one', () => {
    const code = `export default async (cad) => {
  const s0 = cad.createSketch({ geoms: [] })
  const p0 = cad.bogusFn({ size: 20 })
  return { shape: p0 }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-partial-unknown.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.ok).toBe(false)
    const sym = result.errors.find((e) => e.stage === 'symbol')
    expect(sym!.message).toContain('cad.bogusFn')
  })

  // 2026-11-19：钣金等独立库经 `import * as sm from '@faicad/sheetmetal'` 引入，
  // 其 op（sm.authorPart 等）不在 cad 静态符号表里是**正常**的——core 不 import
  // 外层库、也不持有库的符号表，库 op 的存在性由 `faijs run` 真跑兜底。
  // unknown-op 守卫只查默认命名空间（cad）的裸 op；过去把 sm.* 误报成
  // cad.authorPart，导致钣金样例 check 恒失败、drawing 侧不得不用正则容忍。
  it('cliCheck accepts third-party library ops from an imported namespace (no false unknown-op)', () => {
    const code = `import * as sm from '@faicad/sheetmetal'
export default async (cad) => {
  let part = sm.authorPart({ thickness: 3, base: { length: 10, width: 10 }, flanges: [] })
  let warn = sm.validate(part)
  return { shape: sm.solidOf(part) }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-lib-namespace.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.errors.filter((e) => e.stage === 'symbol')).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('cliCheck still catches a misspelled op in the default cad namespace', () => {
    const code = `import * as sm from '@faicad/sheetmetal'
export default async (cad) => {
  let part = sm.authorPart({ thickness: 3, base: { length: 10, width: 10 }, flanges: [] })
  let bad = cad.bogusFn({ size: 20 })
  return { shape: bad }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-lib-plus-bogus.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.stage === 'symbol' && e.message.includes('cad.bogusFn'))).toBe(true)
    // 合法库调用不应被顺带误报
    expect(result.errors.some((e) => e.stage === 'symbol' && e.message.includes('authorPart'))).toBe(false)
  })

  it('cliCheck still rejects a wild namespace with no import (parser security)', () => {
    const code = `export default async (cad) => {
  const p = cad.box({ size: 20, pnt: [0, 0, 0] })
  foo.bar(p)
  return { shape: p }
}`
    const tmpFile = resolve(TMP_DIR, 'cli-wild-ns.faijs')
    writeFileSync(tmpFile, code)
    const result = cliCheck(tmpFile)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.stage === 'security')).toBe(true)
  })
})

describe('cliRun: execute and export', () => {
  it('执行期失败的文案带行号与源码行（不是 statement 序号）', async () => {
    const tmpFile = resolve(TMP_DIR, 'fail-line-no.faijs')
    writeFileSync(
      tmpFile,
      'let a = cad.box(10, 10, 10, { pnt: [-5, -5, 0] })\n' +
        'let b = cad.chamfer(a, { edges: "|Z", distance: 1 })',
    )
    const result = await cliRun(tmpFile, resolve(TMP_DIR, 'fail-line-no.stl'), { libs: CAD_LIBS })

    expect(result.ok).toBe(false)
    // 首行：line N（1 基）+ 1 基 statement 序号 + callee；次行：出错语句原文。
    expect(result.error).toMatch(/^line 2 \(statement 2, callee: chamfer\): /)
    expect(result.error).toContain('cad.chamfer(a, { edges: "|Z", distance: 1 })')
  }, 60000)

  it('box-boolean.faijs → STL 单文件输出（隐藏源默认不导出）', async () => {
    const filePath = resolve(FIXTURES_DIR, 'boolean/box-boolean.faijs')
    const outPath = resolve(TMP_DIR, 'box-boolean.stl')

    const result = await cliRun(filePath, outPath, { libs: CAD_LIBS })

    expect(result.ok).toBe(true)
    expect(result.outputFormat).toBe('stl')
    // keep-syntax §2.5：subtract 函数体 exec.keepHidden(inputs) → part0/part1 保留但 hidden。
    // 隐藏终端在导出层被剔除 ⇒ 只剩可见终端 part2 一个 → 单终端直接写 outPath。
    // 修复前这里会产出 out.stl_0_part0 / _1_part1 / _2_part2 三份（隐藏源泄漏 → solids 1vsN）。
    expect(existsSync(outPath)).toBe(true)
    expect(existsSync(`${TMP_DIR}/box-boolean.stl_0_part0.stl`)).toBe(false)
    expect(existsSync(`${TMP_DIR}/box-boolean.stl_1_part1.stl`)).toBe(false)
    expect(existsSync(`${TMP_DIR}/box-boolean.stl_2_part2.stl`)).toBe(false)

    // Verify STL file is non-empty and has valid header
    const buf = readFileSync(outPath)
    expect(buf.length).toBeGreaterThan(84) // at least header + count
    // STL header: first 80 bytes
    const header = buf.slice(0, 10).toString('utf-8')
    expect(header).toContain('Faicad')
  }, 60000)

  it('box-boolean.faijs → STEP 单文件输出（brep mode，隐藏源不落盘）', async () => {
    const filePath = resolve(FIXTURES_DIR, 'boolean/box-boolean.faijs')
    const outPath = resolve(TMP_DIR, 'box-boolean.step')

    const result = await cliRun(filePath, outPath, { libs: CAD_LIBS })

    expect(result.ok).toBe(true)
    expect(result.outputFormat).toBe('step')
    // 单终端（可见的 part2）→ 直接写 outPath；隐藏的 part0/part1 不再各写一份
    expect(existsSync(outPath)).toBe(true)
    expect(existsSync(`${TMP_DIR}/box-boolean.step_0_part0.step`)).toBe(false)
    expect(existsSync(`${TMP_DIR}/box-boolean.step_1_part1.step`)).toBe(false)

    // Verify STEP file contains STEP content
    const content = readFileSync(outPath, 'utf-8')
    expect(content).toContain('ISO-10303-21')
    expect(content).toContain('ADVANCED_FACE')
  }, 60000)

  it('装配兜底导出（writeAssemblyStep fallback）同样剔除隐藏终端', async () => {
    // 空成员 group → mesh-less 结构 compound 且 memberNames 为空 ⇒ 走 writeAssemblyStep 的
    // 「导出全部 brepSolids」兜底路径——这正是隐藏源最容易被顺手带出去的地方。
    const code = [
      `let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })`,
      `let part1 = cad.sphere({ radius: 8, pnt: [0, 0, 0] })`,
      `let part2 = cad.subtract(part0, part1)`,
      // 布尔消费输入（2026-10-22）→ 用独立 keepHidden 声明造 hidden 终端
      `part0.keepHidden()`,
      `let g = cad.group({ name: 'g', members: [] })`,
    ].join('\n')
    const tmpFile = resolve(TMP_DIR, 'asm-fallback.faijs')
    const visiblePath = resolve(TMP_DIR, 'asm-fallback.step')
    const allPath = resolve(TMP_DIR, 'asm-fallback-hidden.step')
    writeFileSync(tmpFile, code)

    const visible = await cliRun(tmpFile, visiblePath, { libs: CAD_LIBS })
    const all = await cliRun(tmpFile, allPath, { libs: CAD_LIBS, includeHidden: true })
    expect(visible.ok).toBe(true)
    expect(all.ok).toBe(true)

    // ADVANCED_BREP_SHAPE_REPRESENTATION 数量 = 导出实体数（带内腔的 subtract 结果也记 1）。
    const solidCount = (p: string) =>
      (readFileSync(p, 'utf-8').match(/ADVANCED_BREP_SHAPE_REPRESENTATION/g) ?? []).length
    expect(solidCount(visiblePath)).toBe(1) // 兜底只带出可见终端 part2
    expect(solidCount(allPath)).toBe(2) // includeHidden 才恢复 part0（hidden）+ part2
  }, 60000)

  it('includeHidden:true → 显式取回隐藏终端（独立 keepHidden 声明，多终端）', async () => {
    // 2026-10-22 起布尔消费输入（不再自动产生 hidden 源），隐藏终端改由脚本级
    // `part0.keepHidden()` 声明——本用例锁的是 CLI 的 --include-hidden 机制。
    const tmpFile = resolve(TMP_DIR, 'keep-hidden.faijs')
    writeFileSync(tmpFile, [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'let part1 = cad.sphere({ radius: 8, pnt: [0, 0, 0] })',
      'let part2 = cad.subtract(part0, part1)',
      'part0.keepHidden()',
    ].join('\n'))
    const outPath = resolve(TMP_DIR, 'keep-hidden.stl')

    // 2 个终端（part0 为 hidden，part2 可见）。P6 起默认只写最后一个终端，
    // 逐件旧命名要显式 --all-parts —— 这里锁的是 --include-hidden + --all-parts 一起生效。
    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS, includeHidden: true, allParts: true })

    expect(result.ok, result.error ?? '').toBe(true)
    expect(existsSync(`${TMP_DIR}/keep-hidden.stl_0_part0.stl`)).toBe(true)
    expect(existsSync(`${TMP_DIR}/keep-hidden.stl_1_part2.stl`)).toBe(true)
  }, 60000)

  it('include2D 默认关：2D-only 终端（cad.edge）被拦，报错文案提示 --include-2d', async () => {
    // G0-D 契约（902699e）+ 2026-10-12 edge-2d 方案：默认策略不变，仅报错文案追加提示。
    const tmpFile = resolve(TMP_DIR, 'edge-2d-default.faijs')
    writeFileSync(tmpFile, `let e = cad.edge([0,0,0], [10,0,0])`)
    const outPath = resolve(TMP_DIR, 'edge-2d-default.step')

    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS })

    expect(result.ok).toBe(false)
    expect(result.error ?? '').toContain('are 2D (no solid)')
    expect(result.error ?? '').toContain('--include-2d')
    expect(existsSync(outPath)).toBe(false)
  }, 60000)

  it('include2D:true → 2D-only 终端按 STEP 规范写出（GEOMETRIC_CURVE_SET）', async () => {
    const tmpFile = resolve(TMP_DIR, 'edge-2d-on.faijs')
    writeFileSync(tmpFile, `let e = cad.edge([0,0,0], [10,0,0])`)
    const outPath = resolve(TMP_DIR, 'edge-2d-on.step')

    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS, include2D: true })

    expect(result.ok, result.error ?? '').toBe(true)
    expect(existsSync(outPath)).toBe(true)
    const content = readFileSync(outPath, 'utf-8')
    expect(content).toContain('ISO-10303-21')
    // P1 探针冻结结论：边写出为 GEOMETRIC_CURVE_SET，无 solid/face 实体。
    expect(content).toContain('GEOMETRIC_CURVE_SET')
    expect(content).not.toContain('MANIFOLD_SOLID_BREP')
    expect(content).not.toContain('ADVANCED_FACE')
  }, 60000)

  it('include2D:true + STL 输出 → 明确报错（STL 无法表达 2D 几何）', async () => {
    const tmpFile = resolve(TMP_DIR, 'edge-2d-stl.faijs')
    writeFileSync(tmpFile, `let e = cad.edge([0,0,0], [10,0,0])`)
    const outPath = resolve(TMP_DIR, 'edge-2d.stl')

    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS, include2D: true })

    expect(result.ok).toBe(false)
    expect(result.error ?? '').toContain('include2D requires a STEP output')
  }, 60000)

  it('--include-2d 单独出现：取回被实体吸收的隐式隐藏草图（§6 决策 1）', async () => {
    // R7 之后未消费的草图是 **hidden** 的：不加开关时它连"2D 终端"都算不上，
    // 所以 `--include-2d` 必须自己顺手放行 hidden，否则这个开关什么也拿不到。
    const tmpFile = resolve(TMP_DIR, 'consume-r7.sketch.faijs')
    writeFileSync(
      tmpFile,
      [
        "const f = cad.beginSketch('XY').rect(60, 40).build()",
        'const plate = cad.extrude(f, 10)',
      ].join('\n'),
    )
    const withoutFlag = await cliRun(tmpFile, resolve(TMP_DIR, 'consume-r7-off.step'), {
      libs: CAD_LIBS,
    })
    expect(withoutFlag.ok, withoutFlag.error ?? '').toBe(true)
    // 诊断行必须自证"草图去哪了"，默认折叠为一行汇总（不刷 Hidden 全行）；--verbose 才展开
    expect((withoutFlag.infos ?? []).join('\n')).toContain('1 intermediate 2D profile absorbed')
    expect((withoutFlag.infos ?? []).join('\n')).not.toContain('Hidden 1 intermediate 2D terminal(s)')
    const verboseRun = await cliRun(tmpFile, resolve(TMP_DIR, 'consume-r7-verbose.step'), {
      libs: CAD_LIBS,
      verbose: true,
    })
    expect(verboseRun.ok, verboseRun.error ?? '').toBe(true)
    expect((verboseRun.infos ?? []).join('\n')).toContain('Hidden 1 intermediate 2D terminal(s)')

    const withFlag = await cliRun(tmpFile, resolve(TMP_DIR, 'consume-r7-on.step'), {
      libs: CAD_LIBS,
      include2D: true,
    })
    expect(withFlag.ok, withFlag.error ?? '').toBe(true)
    const content = readFileSync(resolve(TMP_DIR, 'consume-r7-on.step'), 'utf-8')
    // 实体 + 草图面同时落进同一个 STEP：既不是只有实体，也不是只有 2D
    expect(content).toContain('MANIFOLD_SOLID_BREP')
    expect(content).toContain('ADVANCED_FACE')
    expect(content).not.toContain('Hidden 1 intermediate 2D terminal(s)')
  }, 120000)

  it('--include-hidden 单独出现：只放行隐藏，不额外带出 2D 终端', async () => {
    // 两个开关语义**不对称**（2026-12-14 裁决）：--include-hidden 是诊断用，
    // 它不改变"2D 落不进零件"这条判据。
    const tmpFile = resolve(TMP_DIR, 'consume-2d-hidden.faijs')
    writeFileSync(
      tmpFile,
      [
        "const f = cad.beginSketch('XY').rect(60, 40).build()",
        'const plate = cad.extrude(f, 10)',
        "const e = cad.edge([0, 0, 0], [10, 0, 0])",
      ].join('\n'),
    )
    const outPath = resolve(TMP_DIR, 'consume-2d-hidden.step')
    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS, includeHidden: true })
    expect(result.ok, result.error ?? '').toBe(true)
    const content = readFileSync(outPath, 'utf-8')
    expect(content).toContain('MANIFOLD_SOLID_BREP')
    // 面/边都没有因为"隐藏被放行"而顺手写进 STEP
    expect(content).not.toContain('GEOMETRIC_CURVE_SET')
    expect((result.infos ?? []).join('\n')).toContain('Skipped 2 2D terminal(s)')
  }, 120000)

  it('text-engrave.faijs → single terminal STL output', async () => {
    // box → part0；translate 保名复用 part0；text(part0) 是 creator → 新名 part1
    // DAG leaf: part0 被 text 消耗 → 非终端；part1 是唯一终端
    // 单终端 → 直接写到 outPath
    const filePath = resolve(FIXTURES_DIR, 'features/text-engrave.faijs')
    const outPath = resolve(TMP_DIR, 'text-engrave.stl')

    const result = await cliRun(filePath, outPath, { libs: CAD_LIBS })

    expect(result.ok).toBe(true)
    expect(existsSync(outPath)).toBe(true)

    const buf = readFileSync(outPath)
    expect(buf.length).toBeGreaterThan(84)
  }, 60000)
})

describe('parseArgs', () => {
  it('parses check command', () => {
    const result = parseArgs(['node', 'cli.ts', 'check', 'model.faijs'])
    expect(result.command).toBe('check')
    expect(result.file).toBe('model.faijs')
  })

  it('parses run command with --out', () => {
    const result = parseArgs(['node', 'cli.ts', 'run', 'model.faijs', '--out', 'output.stl'])
    expect(result.command).toBe('run')
    expect(result.file).toBe('model.faijs')
    expect(result.out).toBe('output.stl')
  })

  it('parses --include-2d flag (run)', () => {
    const off = parseArgs(['node', 'cli.ts', 'run', 'model.faijs', '--out', 'o.step'])
    expect(off.include2D).toBeUndefined()
    const on = parseArgs(['node', 'cli.ts', 'run', 'model.faijs', '--out', 'o.step', '--include-2d'])
    expect(on.include2D).toBe(true)
  })

  it('parses --assets option', () => {
    const result = parseArgs(['node', 'cli.ts', 'run', 'model.faijs', '--out', 'out.stl', '--assets', './assets/'])
    expect(result.assetsDir).toBe('./assets/')
  })

  it('returns null for unknown command', () => {
    const result = parseArgs(['node', 'cli.ts', 'unknown', 'model.faijs'])
    expect(result.command).toBe(null)
  })

  it('parses view command with --view', () => {
    const result = parseArgs(['node', 'cli.ts', 'view', 'model.faijs', '--out', 'out.svg', '--view', 'iso'])
    expect(result.command).toBe('view')
    expect(result.file).toBe('model.faijs')
    expect(result.out).toBe('out.svg')
    expect(result.view).toBe('iso')
  })

  it('parses view command with --sheet and --part', () => {
    const result = parseArgs(['node', 'cli.ts', 'view', 'model.faijs', '--out', 'out.svg', '--sheet', 'front,top,right,iso', '--part', 'part0'])
    expect(result.command).toBe('view')
    expect(result.sheet).toBe('front,top,right,iso')
    expect(result.part).toBe('part0')
  })

  it('parses --include-hidden flag', () => {
    const result = parseArgs(['node', 'cli.ts', 'run', 'model.faijs', '--out', 'out.stl', '--include-hidden'])
    expect(result.includeHidden).toBe(true)
  })

  it('returns null for no args', () => {
    const result = parseArgs(['node', 'cli.ts'])
    expect(result.command).toBe(null)
  })

  it('parses compare command with two STEP files, --strict-topology and --json', () => {
    const result = parseArgs(['node', 'cli.ts', 'compare', 'a.step', 'b.step', '--strict-topology', '--json', 'r.json'])
    expect(result.command).toBe('compare')
    expect(result.file).toBe('a.step')
    expect(result.file2).toBe('b.step')
    expect(result.strictTopology).toBe(true)
    expect(result.jsonOut).toBe('r.json')
  })

  it('compare with only one file leaves file2 undefined', () => {
    const result = parseArgs(['node', 'cli.ts', 'compare', 'a.step'])
    expect(result.command).toBe('compare')
    expect(result.file).toBe('a.step')
    expect(result.file2).toBeUndefined()
  })
})

describe('cliMain: compare 子命令退出码（2026-12-13 迁入 core）', () => {
  const STEP_DIR = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))

  it('同一 STEP 自比 → exit 0，--json 落盘', async () => {
    const f = join(STEP_DIR, 'box_boss.step')
    const jsonPath = join(TMP_DIR, 'compare-ok.json')
    const code = await cliMain(['node', 'cli.ts', 'compare', f, f, '--json', jsonPath])
    expect(code).toBe(0)
    const report = JSON.parse(readFileSync(jsonPath, 'utf8'))
    expect(report.equivalent).toBe(true)
    expect(report.booleanDiff.aMinusB.volume).toBe(0)
  })

  it('不同几何 → exit 1', async () => {
    const code = await cliMain(['node', 'cli.ts', 'compare', join(STEP_DIR, 'box_boss.step'), join(STEP_DIR, 'cube5.step')])
    expect(code).toBe(1)
  })

  it('缺第二参数 → exit 1', async () => {
    const code = await cliMain(['node', 'cli.ts', 'compare', join(STEP_DIR, 'box_boss.step')])
    expect(code).toBe(1)
  })
})

describe('selectExportableTerminals: 导出层隐藏终端判据（单一事实来源）', () => {
  const T = (id: string, hidden?: boolean) => ({ id, ...(hidden ? { hidden: true } : {}) })

  it('默认剔除 hidden 终端，保留其余（顺序不变）', () => {
    const { exportable, hiddenCount } = selectExportableTerminals([
      T('part0', true),
      T('part1', true),
      T('part2'),
    ])
    expect(exportable.map((t) => t.id)).toEqual(['part2'])
    expect(hiddenCount).toBe(2)
  })

  it('includeHidden:true → 全部保留（含 hidden）', () => {
    const all = [T('part0', true), T('part1'), T('part2', true)]
    const { exportable, hiddenCount } = selectExportableTerminals(all, true)
    expect(exportable).toEqual(all)
    expect(hiddenCount).toBe(2)
  })

  it('全部隐藏 → exportable 为空、hiddenCount=总数（上层据此报错而非静默回退）', () => {
    const { exportable, hiddenCount } = selectExportableTerminals([T('a', true), T('b', true)])
    expect(exportable).toEqual([])
    expect(hiddenCount).toBe(2)
  })

  it('无 hidden → 原样返回（零回归）', () => {
    const { exportable, hiddenCount } = selectExportableTerminals([T('a'), T('b')])
    expect(exportable.map((t) => t.id)).toEqual(['a', 'b'])
    expect(hiddenCount).toBe(0)
  })

  it('空集合 → 空、hiddenCount=0', () => {
    const { exportable, hiddenCount } = selectExportableTerminals([])
    expect(exportable).toEqual([])
    expect(hiddenCount).toBe(0)
  })
})

describe('isExportableSolid: 导出层三维实体判据（G0-D，2026-10-06）', () => {
  // 假 kernel：用 shapeType stub 注入，不需要起真实 OCCT（方案 §5-1）。
  // `solids` 决定 getSubShapes(h,'solid') 的返回长度，支持 compound 递归用例。
  type Fake = { type: string; solids?: number; children?: Fake[] }
  const fakeKernel = (graph: Map<object, Fake>) => ({
    shapeType: (h: unknown) => {
      const n = graph.get(h as object)
      if (!n) throw new Error('unknown handle')
      return n.type
    },
    getSubShapes: (h: unknown) => {
      const n = graph.get(h as object)!
      if (n.children) return n.children.map((c) => c as unknown)
      return Array.from({ length: n.solids ?? 0 }, (_, i) => ({ child: `${n.type}#${i}` }))
    },
  })
  const probe = (spec: Fake) => {
    const graph = new Map<object, Fake>()
    const root = {}
    graph.set(root, spec)
    return { handle: root as never, kernel: fakeKernel(graph) as never }
  }

  // ── §5-1 判决矩阵表驱动 ──
  const matrix: Array<[string, boolean]> = [
    ['SOLID', true],
    ['COMPSOLID', true],
    ['FACE', false],
    ['WIRE', false],
    ['EDGE', false],
    ['VERTEX', false],
    ['SHAPE', true], // 枚举兜底 → 保守导出
  ]
  it.each(matrix)('shapeType=%s → 导出=%s', (type, expected) => {
    const { handle, kernel } = probe({ type })
    expect(isExportableSolid(handle, kernel)).toBe(expected)
  })

  // ── §5-2 compound：含 solid → 导出；仅 faces → 跳过；嵌套含 solid → 导出 ──
  it('COMPOUND 含 solid → 导出', () => {
    const { handle, kernel } = probe({ type: 'COMPOUND', solids: 2 })
    expect(isExportableSolid(handle, kernel)).toBe(true)
  })

  it('COMPOUND 仅含 faces（solids=0）→ 跳过', () => {
    const { handle, kernel } = probe({ type: 'COMPOUND', solids: 0 })
    expect(isExportableSolid(handle, kernel)).toBe(false)
  })

  it('嵌套 compound 含 solid → 导出（内核 getSubShapes 递归语义）', () => {
    // 顶层 COMPOUND 自身无直接 solid 子节点，但其 children 是含 solid 的 compound。
    // 内核 `TopExp_Explorer` 语义下 getSubShapes(h,'solid') 一次即可取到全部孙代实体。
    const leaf = { type: 'COMPOUND', solids: 3 }
    const mid = { type: 'COMPOUND', children: [leaf] }
    const graph = new Map<object, Fake>()
    const root = {}
    graph.set(root, { type: 'COMPOUND', children: [mid] })
    graph.set(mid, mid)
    graph.set(leaf, leaf)
    // 真内核递归：根 getSubShapes('solid') 直接返回孙代实体 → 用 leaf.solids 模拟。
    const kernel = {
      shapeType: (h: unknown) => graph.get(h as object)!.type,
      getSubShapes: (h: unknown) => {
        const n = graph.get(h as object)!
        if (n.children) {
          // 递归展开到叶子：模拟 TopExp_Explorer 的一步到位。
          const out: unknown[] = []
          const walk = (x: Fake) => {
            if (x.children) x.children.forEach(walk)
            else for (let i = 0; i < (x.solids ?? 0); i++) out.push({})
          }
          walk(n)
          return out
        }
        return Array.from({ length: n.solids ?? 0 }, (_, i) => ({ child: i }))
      },
    }
    expect(isExportableSolid(root as never, kernel as never)).toBe(true)
  })

  it('SHELL 无子实体 → 跳过（实测游离草图形态，E-1 探针 5/8 命中）', () => {
    const { handle, kernel } = probe({ type: 'SHELL', solids: 0 })
    expect(isExportableSolid(handle, kernel)).toBe(false)
  })

  it('SHELL 含子实体 → 导出（保守，防内核方言差异）', () => {
    const { handle, kernel } = probe({ type: 'SHELL', solids: 1 })
    expect(isExportableSolid(handle, kernel)).toBe(true)
  })

  // ── §5-3 无 BREP 句柄的 mesh 终端 → 导出（零回归钉子） ──
  it('无句柄（纯 mesh 终端）→ 导出', () => {
    expect(isExportableSolid(undefined, undefined)).toBe(true)
    expect(isExportableSolid(undefined, fakeKernel(new Map()) as never)).toBe(true)
  })

  it('探针抛错（异常句柄）→ 保守导出', () => {
    const kernel = {
      shapeType: () => {
        throw new Error('boom')
      },
      getSubShapes: () => [],
    }
    expect(isExportableSolid({} as never, kernel as never)).toBe(true)
  })
})

describe('cliRun: 2D 终端（游离草图）不落盘 —— G0-D', () => {
  // `cad.profile` 只声明 brep 实现、产出面/壳句柄（无 solid），是 core 侧现成的 2D 产物。
  // 与 FCStd 转换器产出的 `cad.createSketch` 游离草图同族：都是「顶层未消费变量 ⇒ 终端，但不含实体」。
  const TRI = `{ contours: [{ segments: [
    { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
    { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
    { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 0 },
  ] }] }`

  it('§5-4 混合脚本（1 个 2D + 1 个实体）→ 只落实体那份，文件名不含 2D 名', async () => {
    const tmpFile = resolve(TMP_DIR, 'g0d-mixed.faijs')
    writeFileSync(
      tmpFile,
      `let Section = cad.profile(${TRI})\nlet Body = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })`,
    )
    const outPath = resolve(TMP_DIR, 'g0d-mixed.step')

    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS })

    expect(result.ok, result.error ?? '').toBe(true)
    // 过滤后只剩 1 个可导出终端（Body）→ 走单终端分支，直接写 outPath（无索引后缀）。
    expect(existsSync(outPath)).toBe(true)
    // 2D 的 Section 不得落盘（无论原名还是任一索引位）。
    for (const suffix of ['Section', '0_Section', '1_Section']) {
      expect(existsSync(`${outPath}_${suffix}.step`)).toBe(false)
    }
    // 报告里明确列出被跳过的 2D 终端（I-5）。
    expect(result.infos?.join(' ')).toMatch(/Skipped 1 2D terminal.*Section/)
  }, 60000)

  it('§5-5 全 2D 脚本 → 明确报错，且不回退到 last output', async () => {
    const tmpFile = resolve(TMP_DIR, 'g0d-all2d.faijs')
    // 两个游离 2D —— 顶层未消费变量都是终端，但都不含实体。
    writeFileSync(
      tmpFile,
      `let SecA = cad.profile(${TRI})\nlet SecB = cad.profile(${TRI})`,
    )
    const outPath = resolve(TMP_DIR, 'g0d-all2d.step')

    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS })

    // 关键回归守卫：修复前这里会从后门用「最后一个 output」（= SecB）写出 STEP，污染 parity。
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/2D/)
    expect(existsSync(outPath)).toBe(false)
    expect(existsSync(`${outPath}_0_SecA.step`)).toBe(false)
    expect(existsSync(`${outPath}_1_SecB.step`)).toBe(false)
  }, 60000)

  it('§5-6 hidden 语义不受干扰（2D 过滤不改变 hidden 行为）', async () => {
    // box-boolean 的 hidden 源（part0/part1）在 2D 过滤前后都应被同一套 hidden 判据剔除。
    const filePath = resolve(FIXTURES_DIR, 'boolean/box-boolean.faijs')
    const outPath = resolve(TMP_DIR, 'g0d-hidden.step')
    const result = await cliRun(filePath, outPath, { libs: CAD_LIBS })
    expect(result.ok).toBe(true)
    expect(existsSync(outPath)).toBe(true)
    expect(existsSync(`${outPath}_0_part0.step`)).toBe(false)
    expect(existsSync(`${outPath}_1_part1.step`)).toBe(false)
  }, 60000)
})

describe('cliView: execute and project view SVG', () => {
  // 20×30×40 centered box：front 视图（xz 平面投影）宽 20、高 40，margin=1 → viewBox "-11 -21 22 42"
  // 单行脚本：part0 是唯一顶层变量 → 唯一终端（顶层未消费变量都是终端）
  const BOX_CODE = `let part0 = cad.box(20, 30, 40, { pnt: [-10, -15, -20] })`

  it('writes single-view SVG (default front) with correct viewBox', async () => {
    const tmpFile = resolve(TMP_DIR, 'view-box.faijs')
    writeFileSync(tmpFile, BOX_CODE)
    const outPath = resolve(TMP_DIR, 'view-box.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS })

    expect(result.ok).toBe(true)
    expect(result.outputFiles).toEqual([outPath])
    const svg = readFileSync(outPath, 'utf-8')
    expect(svg).toContain('<svg')
    expect(svg).toContain('viewBox="-11 -21 22 42"')
    // 可见实线路径存在
    expect(svg).toContain('<path d=')
  }, 60000)

  it('writes iso view with hidden dashed lines', async () => {
    const tmpFile = resolve(TMP_DIR, 'view-iso.faijs')
    writeFileSync(tmpFile, BOX_CODE)
    const outPath = resolve(TMP_DIR, 'view-iso.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS, view: 'iso' })

    expect(result.ok).toBe(true)
    const svg = readFileSync(outPath, 'utf-8')
    expect(svg).toContain('stroke-dasharray')
    expect(svg).toContain('opacity="0.6"')
  }, 60000)

  it('writes a multi-view sheet (front,top,right,iso) with nested svg cells and labels', async () => {
    const tmpFile = resolve(TMP_DIR, 'view-sheet.faijs')
    writeFileSync(tmpFile, BOX_CODE)
    const outPath = resolve(TMP_DIR, 'view-sheet.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS, sheet: ['front', 'top', 'right', 'iso'] })

    expect(result.ok).toBe(true)
    const svg = readFileSync(outPath, 'utf-8')
    expect(svg).toContain('<svg x=')
    for (const label of ['front', 'top', 'right', 'iso']) {
      expect(svg).toContain(`>${label}</text>`)
    }
  }, 60000)

  it('supports --part to project a specific shape variable', async () => {
    const tmpFile = resolve(TMP_DIR, 'view-part.faijs')
    writeFileSync(tmpFile, BOX_CODE)
    const outPath = resolve(TMP_DIR, 'view-part.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS, part: 'part0' })

    expect(result.ok).toBe(true)
    expect(existsSync(outPath)).toBe(true)
  }, 60000)

  it('writes one file per terminal for multi-terminal scripts', async () => {
    const code = [
      `let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })`,
      `let part1 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })`,
      `let result = part1`,
    ].join('\n')
    const tmpFile = resolve(TMP_DIR, 'view-multi.faijs')
    writeFileSync(tmpFile, code)
    const outPath = resolve(TMP_DIR, 'view-multi.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS })

    // 顶层未消费变量都是终端：part0 / part1（被 result 引用但非函数消费）/ result → 3 个文件
    expect(result.ok).toBe(true)
    expect(result.outputFiles).toHaveLength(3)
    for (const f of result.outputFiles!) expect(existsSync(f)).toBe(true)
    // 命名后缀：<out>_<i>_<name>.svg
    expect(result.outputFiles![0]).toContain('view-multi.svg_0_part0.svg')
  }, 60000)

  it('隐藏终端不投影（keep/keepHidden 保留的源几何不落盘）', async () => {
    // subtract 函数体 keepHidden(part0, part1) → 只有 part2 可见。
    // 修复前：part0/part1(hidden)/part2 三个终端各写一份 svg（隐藏源泄漏）；
    // 修复后：只剩可见终端 part2 → 单文件直写 outPath。
    const code = [
      `let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })`,
      `let part1 = cad.sphere({ radius: 8, pnt: [5, 0, 0] })`,
      `let part2 = cad.subtract(part0, part1)`,
    ].join('\n')
    const tmpFile = resolve(TMP_DIR, 'view-hidden.faijs')
    writeFileSync(tmpFile, code)
    const outPath = resolve(TMP_DIR, 'view-hidden.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS })

    expect(result.ok).toBe(true)
    expect(result.outputFiles).toEqual([outPath])
    expect(existsSync(`${TMP_DIR}/view-hidden.svg_0_part0.svg`)).toBe(false)
    expect(existsSync(`${TMP_DIR}/view-hidden.svg_1_part1.svg`)).toBe(false)
  }, 60000)

  it('reports unknown view direction as an error', async () => {
    const tmpFile = resolve(TMP_DIR, 'view-bogus.faijs')
    writeFileSync(tmpFile, BOX_CODE)
    const outPath = resolve(TMP_DIR, 'view-bogus.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS, view: 'bogus' as never })

    expect(result.ok).toBe(false)
    expect(result.error).toBeDefined()
    expect(existsSync(outPath)).toBe(false)
  }, 60000)

  it('reports missing --part target as an error', async () => {
    const tmpFile = resolve(TMP_DIR, 'view-nopart.faijs')
    writeFileSync(tmpFile, BOX_CODE)
    const outPath = resolve(TMP_DIR, 'view-nopart.svg')

    const result = await cliView(tmpFile, outPath, { libs: CAD_LIBS, part: 'nope' })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('nope')
  }, 60000)
})

// [PAUSED] occt-wasm XCAF kernel 开发暂时搁置：下列两层 STEP 导入/导出 round-trip
// 依赖 occt-wasm 的 XCAF 通道（xcafImportSTEP / importAssemblyFromStep），
// 恢复开发前整体 skip。
describe.skip('cliRun: assembly STEP export preserves member names', () => {
  it('cad.assembly with explicit memberNames exports members under those names', async () => {
    const code = [
      `let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })`,
      `let part1 = cad.box(10, 10, 10, { pnt: [15, -5, -5] })`,
      `let asm = cad.assembly({ name: 'A', members: [part0, part1], memberNames: ['left', 'right'] })`,
      `let result = asm`,
    ].join('\n')
    const tmpFile = resolve(TMP_DIR, 'asm-export.faijs')
    writeFileSync(tmpFile, code)
    const outPath = resolve(TMP_DIR, 'asm-export.step')

    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS })
    expect(result.ok).toBe(true)
    expect(result.outputFormat).toBe('step')

    const { initOcctWasm, importAssemblyFromStep, collectLeafParts, releaseAssemblyTree } = await import('@faicad/faijs')
    const kernel = await initOcctWasm()
    const buf = readFileSync(outPath)
    const nodes = await importAssemblyFromStep(buf.buffer as ArrayBuffer)
    try {
      const leaves = collectLeafParts(nodes).filter((n) => n.shapeHandle !== null)
      const names = leaves.map((l) => l.name).sort()
      expect(names).toEqual(['left', 'right'])
    } finally {
      // Release the imported tree (API shape per importAssemblyFromStep contract)
      releaseAssemblyTree(kernel, nodes)
    }
  }, 60000)
})

describe.skip('cliRun: assembly do_assemble with explicit short memberNames', () => {
  // 回归：solve/do_assemble 应用变换后，solidCache 必须以成员"变量名"键同步
  // （shapeToName 反查），不能用 CadQuery 风格短名 memberNames——否则变量名键
  // 仍指向已 release 的悬空句柄，导出阶段 buildBrepTopology → INVALID_SHAPE_ID。
  // 修复前本测试 failedAt；修复后求解位姿应用 + STEP 导出成功且成员名保真。
  it('applies solved transforms and exports without INVALID_SHAPE_ID', async () => {
    const code = [
      `let part0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })`,
      `let part1 = cad.box(10, 10, 10, { pnt: [-5, -5, 15] })`,
      `let asm = cad.assembly({ name: 'A', members: [part0, part1], memberNames: ['left', 'right'], constraints: [{ type: 'mate', a: { part: 'left', face: { surfaceType: 'plane', center: [0, 0, 5], normal: [0, 0, 1] } }, b: { part: 'right', face: { surfaceType: 'plane', center: [0, 0, 15], normal: [0, 0, -1] } } }] })`,
      `asm.do_assemble()`,
      `let result = asm`,
    ].join('\n')
    const tmpFile = resolve(TMP_DIR, 'asm-solve-short-names.faijs')
    writeFileSync(tmpFile, code)
    const outPath = resolve(TMP_DIR, 'asm-solve-short-names.step')

    const result = await cliRun(tmpFile, outPath, { libs: CAD_LIBS })
    expect(result.ok).toBe(true)
    expect(result.outputFormat).toBe('step')

    const { initOcctWasm, importAssemblyFromStep, collectLeafParts, releaseAssemblyTree } = await import('@faicad/faijs')
    const kernel = await initOcctWasm()
    const buf = readFileSync(outPath)
    const nodes = await importAssemblyFromStep(buf.buffer as ArrayBuffer)
    try {
      const leaves = collectLeafParts(nodes).filter((n) => n.shapeHandle !== null)
      const names = leaves.map((l) => l.name).sort()
      expect(names).toEqual(['left', 'right'])
    } finally {
      releaseAssemblyTree(kernel, nodes)
    }
  }, 60000)
})

describe('cliMain check: single line number and stage prefix (WP3.2)', () => {
  const CLI_SCRIPT = fileURLToPath(new URL('../../scripts/faijs-cli.ts', import.meta.url))

  function checkStderr(code: string, name: string): string {
    const file = resolve(TMP_DIR, name)
    writeFileSync(file, code)
    const r = spawnSync(process.execPath, ['--import', 'tsx', CLI_SCRIPT, 'check', file], {
      encoding: 'utf8',
      timeout: 60000,
    })
    expect(r.error).toBeUndefined()
    return r.stderr ?? ''
  }

  it('parse error prints "[parser] line N: ..." once, without "[parse] [parser]" or trailing "(line N)"', () => {
    // GOTCHA (two-value pin): before the fix the CLI printed
    // `  [parse] [parser] line 1: contour 0 segment 0 (arc) missing required field(s) ... (line 1)`
    const code = `const sk = cad.profile({ contours: [{ segments: [
  { kind: 'arc', x1: 40, y1: 0, x2: 0, y2: 0, cx: 20, cy: 0, clockwise: false },
] }] })`
    const stderr = checkStderr(code, 'wp3-2-parse-line.faijs')
    expect(stderr).toContain('[parser] line 1:')
    expect(stderr).toContain('missing required field(s)')
    expect(stderr).not.toContain('[parse] [parser]')
    expect(stderr).not.toMatch(/required: cx, cy, radius, startAngle, endAngle, ccw, optional: x1, y1, x2, y2 \(line 1\)/)
    expect(stderr).toContain("hint: 'clockwise' was replaced by boolean 'ccw'")
  }, 90000)

  it('non-parse stage errors keep their stage tag', () => {
    // Regression guard: the dedup must not strip stage tags from non-ParseError errors.
    const code = `const b = cad.box(10, 10, 10)\nconst c = cad.nonexistentOp(b)`
    const stderr = checkStderr(code, 'wp3-2-symbol-line.faijs')
    expect(stderr).toContain('  [symbol] unknown op: cad.nonexistentOp')
    expect(stderr).not.toContain('[parse] [parser]')
  }, 90000)
})
