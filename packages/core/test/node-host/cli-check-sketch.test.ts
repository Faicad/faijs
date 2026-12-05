/**
 * @vitest-environment node
 *
 * S6（A6，2026-12-05）：`check` 期的草图校验 + `sketch:` 摘要行。
 *
 * 三条硬要求：
 * - 字段名写错时 check 就红，消息给修法（`did you mean "height"`），而不是等执行期报
 *   「缺字段」——那条消息从不点出作者写了什么；
 * - 正确的脚本多打一行 `sketch: rect 60×40, circle r5 (hole)`（在既有 `plan:` 之后）；
 * - 校验过程**不碰求解器**（不加载 planegcs、不构面），因此 check 在没有 wasm 的宿主也能跑。
 *
 * Run: npx vitest run test/node-host/cli-check-sketch.test.ts --maxWorkers=1
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cliMain } from '../../src/node-host/cli'

const TMP_DIR = mkdtempSync(join(tmpdir(), 'faijs-cli-check-sketch-'))

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true })
})

/** 跑 `cliMain(['check', file])` 并抓 stdout/stderr。 */
async function runCheck(file: string): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = ''
  let stderr = ''
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    stdout += String(chunk)
    return true
  }) as typeof process.stdout.write)
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    stderr += String(chunk)
    return true
  }) as typeof process.stderr.write)
  try {
    const code = await cliMain(['node', 'faijs-cli', 'check', file])
    return { code, stdout, stderr }
  } finally {
    outSpy.mockRestore()
    errSpy.mockRestore()
  }
}

/** 写一个临时脚本并返回路径。 */
function scriptFile(name: string, lines: string[]): string {
  const file = join(TMP_DIR, name)
  writeFileSync(file, lines.join('\n'))
  return file
}

describe('S6 check 期草图校验', () => {
  it('S6-1 字段名写错 → 退出码非 0，消息点出未知字段并给修法', async () => {
    const file = scriptFile('bad-field.fai.js', [
      'let sk = cad.beginSketch("XY")',
      'sk.rect({ w: 60, hegith: 40 })',
      'let f = sk.build()',
    ])
    const { code, stderr } = await runCheck(file)
    expect(code).not.toBe(0)
    expect(stderr).toContain('E_SKETCHC_SHAPE_UNKNOWN_FIELD')
    expect(stderr).toContain('did you mean "height"')
    expect(stderr).toContain('[sketch]')
  })

  it('S6-1b 位置参数缺位 / 未知方法名同样在 check 期红', async () => {
    const missing = scriptFile('missing-arg.fai.js', [
      'let sk = cad.beginSketch("XY")',
      'sk.rect(60)',
    ])
    const missingResult = await runCheck(missing)
    expect(missingResult.code).not.toBe(0)
    expect(missingResult.stderr).toContain('E_SKETCHC_SHAPE_BAD_PARAM')

    const unknown = scriptFile('unknown-method.fai.js', [
      'let sk = cad.beginSketch("XY")',
      'sk.rectt(60, 40)',
    ])
    const unknownResult = await runCheck(unknown)
    expect(unknownResult.code).not.toBe(0)
    expect(unknownResult.stderr).toContain('E_SKETCH_BUILDER_UNKNOWN')
  })

  it('S6-2 正确脚本 → 退出码 0，输出含 sketch: 与 plan: 两行', async () => {
    const file = scriptFile('ok.fai.js', [
      'let sk = cad.beginSketch("XY")',
      'sk.rect(60, 40)',
      'sk.circle(5, { hole: true })',
      'let f = sk.build()',
      'f.keep()',
    ])
    const { code, stdout, stderr } = await runCheck(file)
    expect(stderr).toBe('')
    expect(code).toBe(0)
    expect(stdout).toContain('sketch: rect 60×40, circle r5 (hole)')
    expect(stdout).toContain('plan: rect×1, circle×1')
  })

  it('动态参数（变量）不猜数字：摘要打 `?`，且不误报错', async () => {
    const file = scriptFile('dynamic.fai.js', [
      'let w = 60',
      'let sk = cad.beginSketch("XY")',
      'sk.rect(w, 40)',
      'let f = sk.build()',
      'f.keep()',
    ])
    const { code, stdout } = await runCheck(file)
    expect(code).toBe(0)
    expect(stdout).toContain('sketch: rect ?')
  })

  it('只有定位是引用时不丢已知尺寸：句柄引用写成 at，摘要仍报 r5，plan 数 1', async () => {
    const file = scriptFile('handle-ref.fai.js', [
      'let sk = cad.beginSketch("XY")',
      'let r = sk.rect(60, 40)',
      'sk.circle(5, { at: r.corner(2), hole: true })',
      'sk.extrude(10)',
    ])
    const { code, stdout, stderr } = await runCheck(file)
    expect(code).toBe(0)
    expect(stderr).not.toContain('W_PATTERN_COUNT_DYNAMIC')
    expect(stdout).toContain('sketch: rect 60×40, circle r5 (hole)')
    expect(stdout).toContain('plan: rect×1, circle×1')
  })

  it('缺的那个字段恰好是变量时不算错，摘要只把那一位降级成 `?`', async () => {
    const file = scriptFile('dynamic-field.fai.js', [
      'let depth = 40',
      'let sk = cad.beginSketch("XY")',
      'sk.rect({ w: 60, d: depth })',
      'let f = sk.build()',
      'f.keep()',
    ])
    const { code, stdout } = await runCheck(file)
    expect(code).toBe(0)
    expect(stdout).toContain('sketch: rect 60×?')
  })

  it('S6-3 校验不碰求解器：check-sketch 与 shapes 都不 import solver / 构面模块', () => {
    for (const rel of ['src/lang/check-sketch.ts', 'src/lang/static-args.ts', 'src/sketch/shapes.ts']) {
      const text = readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf-8')
      const imports = text.split('\n').filter((l) => /^\s*import\b/.test(l)).join('\n')
      expect(imports, rel).not.toMatch(/solver-loader|planegcs|faces\.js|sketch\/op/)
    }
  })
})
