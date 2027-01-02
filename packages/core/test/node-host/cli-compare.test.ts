/**
 * @vitest-environment node
 *
 * faijs-cli `compare` 子命令冒烟（E2 / E4b / E6）：
 * 1. 同件 → 退出码 0，打印 STEP Comparison 报告；
 * 2. 不同件 → 退出码 1；
 * 3. `--locate-topology`（opt-in）在不一致时追加 L3 未配对元素定位；
 * 4. `--pose-mode canonical-pose` 缺 `--free-axis` 时提前报错退出 1；
 * 5. `--free-axis` 格式错误 → 退出 1 且给出原因。
 *
 * 只测 CLI 外壳：比较语义由 step-compare*.test.ts 覆盖，这里不重复。
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cliMain } from '../../src/node-host/cli'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'

const FIXTURES = fileURLToPath(new URL('../../../fixtures/data/', import.meta.url))
const BOX_BOSS = join(FIXTURES, 'box_boss.step')
const CUBE5 = join(FIXTURES, 'cube5.step')

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

const realOut = process.stdout.write.bind(process.stdout)
const realErr = process.stderr.write.bind(process.stderr)

afterEach(() => {
  process.stdout.write = realOut
  process.stderr.write = realErr
})

interface Captured {
  code: number
  out: string
  err: string
}

/** 捕获 cliMain 期间的 stdout/stderr，避免污染测试输出。 */
async function runCli(argv: string[]): Promise<Captured> {
  const out: string[] = []
  const err: string[] = []
  process.stdout.write = ((chunk: unknown) => {
    out.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: unknown) => {
    err.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    const code = await cliMain(['node', 'faijs-cli', ...argv])
    return { code, out: out.join(''), err: err.join('') }
  } finally {
    process.stdout.write = realOut
    process.stderr.write = realErr
  }
}

describe('faijs-cli compare: 退出码与选项透传', () => {
  it('同件比较 → 退出码 0 + 非空报告', async () => {
    const c = await runCli(['compare', BOX_BOSS, BOX_BOSS])
    expect(c.code).toBe(0)
    expect(c.out).toContain('STEP Comparison')
    expect(c.out.length).toBeGreaterThan(0)
  }, 120000)

  it('不同几何 → 退出码 1', async () => {
    const c = await runCli(['compare', BOX_BOSS, CUBE5])
    expect(c.code).toBe(1)
    expect(c.out).toContain('STEP Comparison')
  }, 120000)

  it('--locate-topology（opt-in）在不一致时追加 L3 定位报告', async () => {
    const c = await runCli(['compare', BOX_BOSS, CUBE5, '--locate-topology'])
    expect(c.code).toBe(1)
    expect(c.out).toContain('Topology Diff')
    // 默认（不加 flag）不应出现 L3 报告——保持默认行为不变
    const plain = await runCli(['compare', BOX_BOSS, CUBE5])
    expect(plain.out).not.toContain('Topology Diff')
  }, 180000)

  it('--pose-mode canonical-pose 缺 --free-axis → 退出码 1 + 明确原因', async () => {
    const c = await runCli(['compare', BOX_BOSS, CUBE5, '--pose-mode', 'canonical-pose'])
    expect(c.code).toBe(1)
    expect(c.err).toContain('requires --free-axis')
  })

  it('--free-axis 格式错误 → 退出码 1 + 原因', async () => {
    const c = await runCli(['compare', BOX_BOSS, CUBE5, '--free-axis', '1,2'])
    expect(c.code).toBe(1)
    expect(c.err).toContain('--free-axis')
  })

  it('--bbox-precision loose echoes bboxPrecision=loose in report options', async () => {
    const c = await runCli(['compare', BOX_BOSS, BOX_BOSS, '--bbox-precision', 'loose'])
    expect(c.code).toBe(0)
    expect(c.out).toContain('bboxPrecision=loose')
  }, 120000)

  it('--bbox-precision invalid value → 退出码 1 + 原因', async () => {
    const c = await runCli(['compare', BOX_BOSS, BOX_BOSS, '--bbox-precision', 'coarse'])
    expect(c.code).toBe(1)
    expect(c.err).toContain('--bbox-precision')
  })

  it('--topology-shape-match report prints topology shape section', async () => {
    const c = await runCli(['compare', BOX_BOSS, BOX_BOSS, '--topology-shape-match', 'report'])
    expect(c.code).toBe(0)
    expect(c.out).toContain('Topology shape match (mode=report, algo=brep-incidence-wl-v1): MATCH')
    expect(c.out).toContain('topologyShapeMatch=report')
  }, 120000)

  it('--topology-shape-match invalid value → 退出码 1 + 原因', async () => {
    const c = await runCli(['compare', BOX_BOSS, BOX_BOSS, '--topology-shape-match', 'strict'])
    expect(c.code).toBe(1)
    expect(c.err).toContain('--topology-shape-match')
  })

  it('--json <path> 写出结果文件', async () => {
    const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'tmp-cli-compare-json')
    const { mkdirSync, readFileSync, existsSync, rmSync } = await import('node:fs')
    mkdirSync(dir, { recursive: true })
    const jsonPath = join(dir, 'result.json')
    try {
      const c = await runCli(['compare', BOX_BOSS, BOX_BOSS, '--json', jsonPath])
      expect(c.code).toBe(0)
      expect(existsSync(jsonPath)).toBe(true)
      expect(readFileSync(jsonPath, 'utf8')).toContain('"equivalent"')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120000)
})
