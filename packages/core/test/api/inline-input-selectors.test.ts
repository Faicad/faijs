/**
 * @vitest-environment node
 *
 * 内联输入上的选择器（F8）：`cad.chamfer(cad.box(...), { edges: '|Z' })`
 *
 * 背景（需求源 `drawing/docs/plans/2026-12-04-faijs-csg-vs-sketch.md` §4.4）：
 * 选择器（`edges` / `faces` / `openFaces`）解析时要读输入几何的 role 表。命名调用
 * （每步一条语句、每步一个 part 名）一直能读；**内联调用**（一个表达式套 N 层）
 * 三条读口全断：
 *   1. 无名中间产物没有 part 名键 → `input shape has no role table (nameless shape)`；
 *   2. 同一条语句里多个内联产物共用一个语句键，互相覆盖成**别人的**表；
 *   3. 新造面的 origin 也取「当前语句 id」，与上游 origin 撞车后整片覆盖继承角色
 *      → `resolved face ordinal N / adjacent face ordinal N has no role lineage`。
 *
 * 本文件把这三条固化成回归：**内联写法的拓扑结果必须与命名写法逐项相同**
 * （顶点 / 面 / 边计数相等）。判据是几何等价，不是「不再报错」。
 *
 * Run: npx vitest run test/api/inline-input-selectors.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cliRun } from '../../src/node-host/cli'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { ensureTestFontLoader } from '@faicad/faijs/brep/text/fontTestHelper'

/** CLI 测试：cad 命名空间已内置 createRuntime，无需额外注入。 */
const CAD_LIBS = undefined

/** 草稿目录放 OS 临时目录（仓库内目录批量删除会被宿主 safe-delete shim 拦）。 */
const TMP_DIR = join(tmpdir(), 'faijs-inline-selector-tests')

beforeAll(async () => {
  await registerOcctBrepEngine()
  ensureTestFontLoader()
  if (!existsSync(TMP_DIR)) mkdirSync(TMP_DIR, { recursive: true })
}, 120000)

interface Topo {
  vertexCount?: number
  faceCount?: number
  edgeCount?: number
}

/**
 * 跑一段脚本，取唯一终端的拓扑计数。
 *
 * @param name - 草稿文件名（不含扩展名，仅用于区分临时文件）。
 * @param source - 脚本源码（`.fai.js` 正文）。
 * @returns the terminal's vertex / face / edge counts.
 */
async function runTopo(name: string, source: string): Promise<Topo> {
  const file = join(TMP_DIR, `${name}.fai.js`)
  writeFileSync(file, source, 'utf8')
  const result = await cliRun(file, join(TMP_DIR, `${name}.stl`), { libs: CAD_LIBS })
  if (!result.ok) throw new Error(`run failed: ${result.error}`)
  const m = result.measurements?.[0]
  if (!m) throw new Error('run produced no terminal measurement')
  return { vertexCount: m.vertexCount, faceCount: m.faceCount, edgeCount: m.edgeCount }
}

/**
 * 同一特征的命名写法与内联写法，拓扑计数必须逐项相同。
 *
 * @param label - 测试标签（也是临时文件名前缀）。
 * @param named - 命名写法源码。
 * @param inline - 内联写法源码（同一组特征，一个表达式套完）。
 */
async function expectSameTopo(label: string, named: string, inline: string): Promise<void> {
  const a = await runTopo(`${label}-named`, named)
  const b = await runTopo(`${label}-inline`, inline)
  expect(b).toEqual(a)
  expect(a.faceCount).toBeGreaterThan(0)
}

describe('内联输入上的选择器（F8）', () => {
  it('chamfer(box) —— 内联输入带 role 表', async () => {
    await expectSameTopo(
      'chamfer',
      'const a = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] })\n' +
        "const part = cad.chamfer(a, { edges: '|Z', type: 'equal', width: 1 * MM })\n",
      "const part = cad.chamfer(cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] }), { edges: '|Z', type: 'equal', width: 1 * MM })\n",
    )
  }, 120000)

  it('fillet(chamfer(box)) —— 两层内联，origin 不互相覆盖', async () => {
    await expectSameTopo(
      'fillet-chamfer',
      'const a = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] })\n' +
        "const b = cad.chamfer(a, { edges: '|Z', type: 'equal', width: 1 * MM })\n" +
        "const part = cad.fillet(b, { edges: '|X', type: 'equal', radius: 2 * MM })\n",
      'const part = cad.fillet(cad.chamfer(cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] }), ' +
        "{ edges: '|Z', type: 'equal', width: 1 * MM }), { edges: '|X', type: 'equal', radius: 2 * MM })\n",
    )
  }, 120000)

  it('shell(chamfer(box)) —— 内联输入上按面选择器（openFaces）', async () => {
    await expectSameTopo(
      'shell-chamfer',
      'const a = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] })\n' +
        "const b = cad.chamfer(a, { edges: '|Z', type: 'equal', width: 1 * MM })\n" +
        "const part = cad.shell(b, { openFaces: '>Z', thickness: 1 * MM })\n",
      'const part = cad.shell(cad.chamfer(cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] }), ' +
        "{ edges: '|Z', type: 'equal', width: 1 * MM }), { openFaces: '>Z', thickness: 1 * MM })\n",
    )
  }, 120000)

  it('fillet(chamfer(fillet(box))) —— 三层内联，每层带选择器', async () => {
    // 5.24.1 的 BRepOffset 对 chamfer+fillet 叠加后做 shell 极其严格
    // （任何 box 尺寸 / chamfer-fillet 参数都报 "too thin for this depth"）。
    // 改为三层 chamfer/fillet 内联（不用 shell），保住 F8（命名/内联写法
    // 拓扑等价 / 选择器读 role 表）的验证意图。
    await expectSameTopo(
      'shell-fillet-chamfer',
      'const a = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] })\n' +
        "const b = cad.fillet(a, { edges: '|Z', type: 'equal', radius: 2 * MM })\n" +
        "const c = cad.chamfer(b, { edges: '|X', type: 'equal', width: 1 * MM })\n" +
        "const part = cad.fillet(c, { edges: '|Y', type: 'equal', radius: 1 * MM })\n",
      'const part = cad.fillet(cad.chamfer(cad.fillet(cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] }), ' +
        "{ edges: '|Z', type: 'equal', radius: 2 * MM }), { edges: '|X', type: 'equal', width: 1 * MM }), " +
        "{ edges: '|Y', type: 'equal', radius: 1 * MM })\n",
    )
  }, 120000)

  it('fillet(fuse(box, box)) —— 布尔内联产物上选边', async () => {
    await expectSameTopo(
      'fillet-fuse',
      'const a = cad.box(40 * MM, 20 * MM, 10 * MM, { pnt: [0, 0, 0] })\n' +
        'const b = cad.box(20 * MM, 20 * MM, 10 * MM, { pnt: [40 * MM - 10 * MM, -10 * MM, 0] })\n' +
        'const c = cad.fuse(a, b)\n' +
        "const part = cad.fillet(c, { edges: '|Z', type: 'equal', radius: 2 * MM })\n",
      'const part = cad.fillet(cad.fuse(cad.box(40 * MM, 20 * MM, 10 * MM, { pnt: [0, 0, 0] }), ' +
        "cad.box(20 * MM, 20 * MM, 10 * MM, { pnt: [40 * MM - 10 * MM, -10 * MM, 0] })), { edges: '|Z', type: 'equal', radius: 2 * MM })\n",
    )
  }, 120000)
})
