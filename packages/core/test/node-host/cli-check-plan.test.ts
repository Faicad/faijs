/**
 * @vitest-environment node
 *
 * P3-5（CLI 面）：`check` 在既有输出后追加一行 `plan: rect×1, circle×4`，
 * 且**不改**既有行（`✓ … ok`、`callees:`）。动态数量打 `×?`。
 *
 * Run: npx vitest run test/node-host/cli-check-plan.test.ts --maxWorkers=1
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cliMain } from '../../src/node-host/cli'

const TMP_DIR = mkdtempSync(join(tmpdir(), 'faijs-cli-check-plan-'))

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
    // cliMain 收的是**完整** argv（内部 `slice(2)`）；直接传 ['check', file] 会被当成缺子命令。
    const code = await cliMain(['node', 'faijs-cli', 'check', file])
    return { code, stdout, stderr }
  } finally {
    outSpy.mockRestore()
    errSpy.mockRestore()
  }
}

describe('P3-5 cli check 的 plan 行', () => {
  it('对象式 sketch：输出 `plan: rect×1, circle×4`，既有行不变', async () => {
    const file = join(TMP_DIR, 'plan-ok.fai.js')
    writeFileSync(
      file,
      [
        'let sk = cad.createSketch({',
        '  shapes: [',
        "    { kind: 'rect', w: 60, d: 40 },",
        "    { kind: 'circle', r: 3, pattern: { mode: 'grid', x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } } },",
        '  ],',
        '})',
        'sk.keep()',
      ].join('\n'),
    )
    const { code, stdout } = await runCheck(file)
    expect(code).toBe(0)
    expect(stdout).toContain('callees: createSketch')
    expect(stdout).toContain('plan: rect×1, circle×4')
  })

  it('动态数量：`plan: circle×?`', async () => {
    const file = join(TMP_DIR, 'plan-dynamic.fai.js')
    writeFileSync(
      file,
      [
        'let n = 4',
        'let sk = cad.createSketch({',
        "  shapes: [{ kind: 'circle', r: 3, pattern: { mode: 'linear', count: n, spacing: 20 } }],",
        '})',
        'sk.keep()',
      ].join('\n'),
    )
    const { code, stdout } = await runCheck(file)
    expect(code).toBe(0)
    expect(stdout).toContain('plan: circle×?')
  })
})
