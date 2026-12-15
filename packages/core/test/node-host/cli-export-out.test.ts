/**
 * @vitest-environment node
 *
 * P6：`--out` 单件语义 / `--part` / `--all-parts`（消除静默改名）。
 *
 * 旧行为：多终端时把每件写成 `<out>_<i>_<name>.<ext>`，屏幕上**一句话不说**，
 * 于是 `faijs run p.fai.js --out p.stl` 之后去读 `p.stl` 的人拿到「文件不存在」。
 * 本文件钉住行为矩阵（docs/plans/2026-12-05-remaining-improvements-design.md §P6.2）：
 *
 * | 条件 | 写到哪 | 必须打印 |
 * |:--|:--|:--|
 * | `out` 以 `/` 或 `\` 结尾 | `<dir>/<name>.<ext>`（重名 `-2`） | `Exported N part(s) to <dir>` |
 * | 1 个可导出终端 | `out`（不变） | — |
 * | >1 且 `--part p` | 只写 `p` → `out` | `Exported "p" -> out` |
 * | >1 且 `--all-parts` | 旧命名逐件 | 逐件 `Exported` |
 * | >1 默认 | 只写**最后一个** → `out` | `Ignored N terminal(s): …` |
 *
 * Run: npx vitest run test/node-host/cli-export-out.test.ts --maxWorkers=1
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cliRun } from '../../src/node-host/cli'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'

// CLI 测试：cad 命名空间由 createRuntime 内置，无需额外注入
const CAD_LIBS = undefined

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

const TMP_DIR = join(tmpdir(), 'faijs-cli-export-out')

/** 三个互不消费的实体终端，包围盒各不相同（20³ / 12²×10 / 8²×10）。 */
const THREE_TERMINALS = [
  'let base = cad.box({ align: "min", width: 20, depth: 20, height: 10 })',
  'let ring = cad.box({ align: "min", width: 12, depth: 12, height: 10 })',
  'let part = cad.box({ align: "min", width: 8, depth: 8, height: 10 })',
].join('\n')

/** 读二进制 STL 的顶点包围盒（用来判「a.stl 里到底装的是哪一件」）。 */
function stlBoundingBox(path: string): [number, number, number] {
  const buf = readFileSync(path)
  const count = buf.readUInt32LE(80)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < count; i++) {
    const base = 84 + i * 50 + 12 // 跳过法向
    for (let v = 0; v < 3; v++) {
      for (let a = 0; a < 3; a++) {
        const value = buf.readFloatLE(base + v * 12 + a * 4)
        if (value < min[a]!) min[a] = value
        if (value > max[a]!) max[a] = value
      }
    }
  }
  return [max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!]
}

beforeAll(() => {
  if (!existsSync(TMP_DIR)) mkdirSync(TMP_DIR, { recursive: true })
})

afterAll(() => {
  if (existsSync(TMP_DIR)) rmSync(TMP_DIR, { recursive: true, force: true })
})

describe('cliRun 多终端导出（P6）', () => {
  it('P6-1 默认只写最后一个终端，并打印写了谁/忽略了谁', async () => {
    const file = join(TMP_DIR, 'p6-1.fai.js')
    writeFileSync(file, THREE_TERMINALS)
    const out = join(TMP_DIR, 'p6-1.stl')

    const result = await cliRun(file, out, { mode: 'brep', libs: CAD_LIBS })

    expect(result.ok, result.error ?? '').toBe(true)
    expect(existsSync(out)).toBe(true) // 就是 out，不叫 out_2_part.stl
    expect(existsSync(`${out}_0_base.stl`)).toBe(false)
    expect(existsSync(`${out}_2_part.stl`)).toBe(false)
    const lines = (result.exportLines ?? []).join('\n')
    expect(lines).toContain(`Exported "part" -> ${out}`)
    expect(lines).toContain('Ignored 2 terminal(s): base, ring')
    expect(lines).toContain('--all-parts')
    // 落盘内容确实是最后一件（8×8×10）
    expect(stlBoundingBox(out)).toEqual([8, 8, 10])
  }, 60000)

  it('P6-2 --part 指定件：写它，不打印忽略项', async () => {
    const file = join(TMP_DIR, 'p6-2.fai.js')
    writeFileSync(file, THREE_TERMINALS)
    const out = join(TMP_DIR, 'p6-2.stl')

    const result = await cliRun(file, out, { mode: 'brep', libs: CAD_LIBS, part: 'ring' })

    expect(result.ok, result.error ?? '').toBe(true)
    expect(existsSync(out)).toBe(true)
    const lines = (result.exportLines ?? []).join('\n')
    expect(lines).toContain(`Exported "ring" -> ${out}`)
    expect(lines).not.toContain('Ignored')
    expect(stlBoundingBox(out)).toEqual([12, 12, 10])
  }, 60000)

  it('P6-3 --all-parts：旧命名逐件写，逐条打印', async () => {
    const file = join(TMP_DIR, 'p6-3.fai.js')
    writeFileSync(file, THREE_TERMINALS)
    const out = join(TMP_DIR, 'p6-3.stl')

    const result = await cliRun(file, out, { mode: 'brep', libs: CAD_LIBS, allParts: true })

    expect(result.ok, result.error ?? '').toBe(true)
    for (const [i, name] of ['base', 'ring', 'part'].entries()) {
      expect(existsSync(`${out}_${i}_${name}.stl`)).toBe(true)
    }
    const lines = result.exportLines ?? []
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain('Exported "ring"')
  }, 60000)

  it('P6-4 目录形式（out/）：每个终端一个文件，重名加 -2', async () => {
    const file = join(TMP_DIR, 'p6-4.fai.js')
    writeFileSync(file, THREE_TERMINALS)
    const dir = join(TMP_DIR, 'p6-4-out') + '/'
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

    const result = await cliRun(file, dir, { mode: 'brep', libs: CAD_LIBS })

    expect(result.ok, result.error ?? '').toBe(true)
    for (const [name, size] of [['base', 20], ['ring', 12], ['part', 8]] as const) {
      const path = join(dir, `${name}.stl`)
      expect(existsSync(path), path).toBe(true)
      expect(stlBoundingBox(path)).toEqual([size, size, 10])
    }
    expect((result.exportLines ?? [])[0]).toContain('Exported 3 part(s) to')
  }, 60000)

  it('P6-5 单终端 + --out a.stl：路径不变（回归）', async () => {
    const file = join(TMP_DIR, 'p6-5.fai.js')
    writeFileSync(file, 'let only = cad.box({ align: "min", width: 10, depth: 10, height: 10 })')
    const out = join(TMP_DIR, 'p6-5.stl')

    const result = await cliRun(file, out, { mode: 'brep', libs: CAD_LIBS })

    expect(result.ok, result.error ?? '').toBe(true)
    expect(existsSync(out)).toBe(true)
    expect(result.exportLines ?? []).toHaveLength(0)
  }, 60000)

  it('P6-6 --part 不存在：E_PART_NOT_FOUND + 可用清单，不落盘', async () => {
    const file = join(TMP_DIR, 'p6-6.fai.js')
    writeFileSync(file, THREE_TERMINALS)
    const out = join(TMP_DIR, 'p6-6.stl')

    const result = await cliRun(file, out, { mode: 'brep', libs: CAD_LIBS, part: 'nope' })

    expect(result.ok).toBe(false)
    expect(result.error ?? '').toContain('E_PART_NOT_FOUND')
    expect(result.error ?? '').toContain('available: base, ring, part')
    expect(existsSync(out)).toBe(false)
  }, 60000)
})
