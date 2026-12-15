/**
 * @vitest-environment node
 *
 * `fai.*` 端到端：真 occt-wasm 下走完整脚本链路（表达式 → 构面 → 拉伸）。
 *
 * 这一组测的不是 helper 的返回值，而是**五件在接线时最容易断的事**：
 * 1. `fai` 能被脚本看见（lib 绑定 + 静态面 namespaces 两处都到位）；
 * 2. `const hole = fai.circle(...)` 这类"纯函数赋值语句"在 vm / interp 两个后端都能跑；
 * 3. `fai.repeated(...)` 返回的数组能直接作 `contours` 条目（嵌套数组拍平）；
 * 4. `fai.circle` 拉伸后的孔是**一个圆柱面**（`fai.circleRing` 那种 48 段多边形会在
 *    这里被判红——这是防止近似回潮的那颗钉子）；
 * 5. `fai.data` 读资产并在结果元数据里留下内容哈希（复现性契约的资产半边）。
 *
 * Run: npx vitest run test/cad-runtime/fai-namespace.test.ts
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { asPartName } from '../../src/identity'

/** 只给事件的最小 ports（fs/资产缺省）。 */
function ports(extra: Partial<HostPorts> = {}): HostPorts {
  return { events: { emit: () => undefined }, ...extra } as HostPorts
}

let runtime: CadRuntime

beforeAll(async () => {
  await initOcctWasm()
  await getActiveBrepEngine()
  runtime = createRuntime(ports())
}, 120_000)

/** 取执行结果里某个终端 part 的 BREP 句柄。 */
function solidOf(result: { brepSolids?: Map<unknown, { solid: unknown }> }, name: string): unknown {
  return result.brepSolids?.get(asPartName(name))?.solid
}

/** 圆柱面计数（面类型由内核报，`fai.circle` 必须是圆柱面）。 */
function cylinderCount(solid: unknown): number {
  const api = getBrepApi()
  const faces = api.getSubShapes(solid as never, 'face' as never) as unknown[]
  return faces.filter((f) => /cyl/i.test(String(api.surfaceType(f as never)))).length
}

describe('fai — 命名空间可达性', () => {
  it('脚本能调 fai.pt / fai.polar（纯函数，无几何产物）', async () => {
    const out = await runtime.execute([
      'const p = fai.pt(3, 4)',
      'const q = fai.polar(0, 0, 10, 90)',
      'const d = p[0] + q[1]',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(out.infos.join('\n')).not.toMatch(/E_/)
  })

  it('静态面接受 fai 作为命名空间（check 不报未知命名空间）', () => {
    const script = [
      '// apiVersion: 1',
      'export default async (cad) => {',
      '  const hole = fai.circle(1 * MM)',
      '  return { shape: cad.profile({ contours: [hole] }) }',
      '}',
    ].join('\n')
    const result = runtime.check(script)
    expect(result.ok).toBe(true)
    expect(result.errors).toEqual([])
  })
})

describe('fai.repeated + cad.profile — 键孔板端到端', () => {
  it('70 个精确圆孔：一次构面即 70 个内环，且孔是圆柱面（不是多边形）', async () => {
    const out = await runtime.execute([
      'const plate = { segments: [',
      '  { kind: "line", x1: -20 * MM, y1: -20 * MM, x2: 20 * MM, y2: -20 * MM },',
      '  { kind: "line", x1: 20 * MM, y1: -20 * MM, x2: 20 * MM, y2: 20 * MM },',
      '  { kind: "line", x1: 20 * MM, y1: 20 * MM, x2: -20 * MM, y2: 20 * MM },',
      '  { kind: "line", x1: -20 * MM, y1: 20 * MM, x2: -20 * MM, y2: -20 * MM },',
      '] }',
      'const hole = fai.circle(0.6 * MM)',
      'const holes = fai.repeated(hole, {',
      '  mode: "grid",',
      '  x: { count: 7, spacing: 4 * MM },',
      '  y: { count: 10, spacing: 3.4 * MM },',
      '}, { tag: "hole" })',
      'const face = cad.profile({ contours: [plate, holes] })',
      'const part = cad.extrude(face, 2 * MM)',
    ].join('\n'))

    expect(out.failedAt).toBeUndefined()
    // 实测（2026-12-15）：孔的环由两段半圆边组成（`blueprintToWire` 对整圆拆两段
    // `makeArcEdge`，避开三点退化），所以每个孔在拉伸后是 **2 个圆柱面**（母线处切开）
    // 而不是 1 个。这条数字仍能钉住"孔必须是圆柱面"：如果谁把 `fai.circle` 改成 48 段
    // 多边形，圆柱面数会归零（变成 48 个平面），本断言立刻红。
    expect(cylinderCount(solidOf(out, 'part'))).toBe(70 * 2)
  }, 120_000)

  it('sites 形态：任意位置表直接作孔位（绝对语义）', async () => {
    const out = await runtime.execute([
      'const plate = { segments: [',
      '  { kind: "line", x1: 0, y1: 0, x2: 40 * MM, y2: 0 },',
      '  { kind: "line", x1: 40 * MM, y1: 0, x2: 40 * MM, y2: 40 * MM },',
      '  { kind: "line", x1: 40 * MM, y1: 40 * MM, x2: 0, y2: 40 * MM },',
      '  { kind: "line", x1: 0, y1: 40 * MM, x2: 0, y2: 0 },',
      '] }',
      'const holes = fai.repeated(fai.circle(2 * MM), { sites: [[10 * MM, 10 * MM], [30 * MM, 30 * MM]] })',
      'const part = cad.extrude(cad.profile({ contours: [plate, holes] }), 3 * MM)',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(cylinderCount(solidOf(out, 'part'))).toBe(2 * 2)
  }, 120_000)
})

describe('fai.data — 数据资产与内容哈希', () => {
  it('读 JSON 资产，并把 sha256 登记进执行结果的元数据', async () => {
    const payload = JSON.stringify([{ x: 1, y: 2 }, { x: 3, y: 4 }])
    const bytes = new TextEncoder().encode(payload)
    const rt = createRuntime(
      ports({
        assets: {
          resolveByKey: async (key: string) => {
            if (key !== 'sections') throw new Error(`E_ASSET_MISSING: ${key}`)
            return { bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }
          },
        } as never,
      }),
    )
    const out = await rt.execute([
      'const rows = fai.data("sections")',
      'const total = rows.length',
    ].join('\n'))
    expect(out.failedAt).toBeUndefined()
    expect(out.assetDigests).toBeDefined()
    expect(out.assetDigests?.sections).toMatch(/^sha256:[0-9a-f]{64}$/)
  }, 60_000)

  it('资产缺失 → 执行失败（不静默降级为空表）', async () => {
    const rt = createRuntime(ports())
    const out = await rt.execute(['const rows = fai.data("nope")'].join('\n'))
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/assets not available|cannot be resolved/i)
  }, 60_000)
})