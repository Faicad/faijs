/**
 * execute-op-dims — 执行期量纲判据（2026-10-25 阶段 3；2026-12-04 改口径）
 *
 * 阶段 3 把 `opDims` 接到 `runtime.ts` 的三处 extractMetadata（execute / append / update），
 * 让执行路径与 `check()` 用同一套槽位判据。本文件钉住：
 *
 * 1. 三条路径（execute / append / update）都跑槽位判据——**证据从「报错」换成「警告」**：
 *    2026-12-04 起裸数字（缺单位）一律只警告、不阻断，警告进执行结果的 `infos`；
 * 2. 真正不可自洽的判据仍是错误：`10 * MM` 当角度用 → `E_DIM_MISMATCH`；
 * 3. 0 例外与显式单位照旧放行；
 * 4. `opDims` 有缓存（每条指令都要它，构建要遍历整个 libs 表），且注册新库后失效。
 *
 * 历史：`runtime.ts` 曾有 2026-10-21 的 NOTE 说接上 opDims 会让全仓 703 测试失败
 * （语料普遍写裸数字）。2026-10-25 先把 length/mass/time 的裸数字收为合法，
 * 2026-12-04 又把角度槽的裸数字从错误降为警告 —— 两次都是「不阻断」方向的收窄。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { CadRuntime, ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts, EventSink } from '../../src/cad-runtime/ports'
import { ParseError } from '../../src/lang/parse-error'
import { defineOp } from '../../src/define-op'

class TestEventSink implements EventSink {
  readonly events: Array<{ event: string; detail: Record<string, unknown> }> = []
  emit(event: string, detail: Record<string, unknown>): void {
    this.events.push({ event, detail: { ...detail } })
  }
}

function runtime(): CadRuntime {
  return createRuntime({ events: new TestEventSink() } as HostPorts)
}

function wrap(body: string): string {
  return `export default async (cad) => {\n${body.replace(/^/gm, '  ')}\n}`
}

/** 跑 execute，返回错误码（成功则 'OK'）、行号与 infos（量纲警告在此）。 */
async function execCode(rt: CadRuntime, code: string): Promise<{ code: string; line?: number; infos: string[] }> {
  try {
    const r: ExecutionResult = await rt.execute(code)
    return { code: 'OK', infos: r.infos }
  } catch (err) {
    if (!(err instanceof ParseError)) throw err
    return { code: String(err.code), line: err.line, infos: [] }
  }
}

const BOX = 'const p0 = cad.box(20 * MM, 20 * MM, 20 * MM)'

// ── 1. execute：角度槽位裸数字 → 警告（不阻断） ──

describe('execute 也跑槽位判据（警告面）', () => {
  it('angles: [45, 0, 0] → 执行成功，infos 无角度警告（裸数字按弧度读静默）', async () => {
    const r = await execCode(runtime(), wrap(`${BOX}\nconst p1 = cad.rotate(p0, 45, { axis: [1,0,0] })\nreturn { shape: p1 }`))
    expect(r.code).toBe('OK')
    expect(r.infos).toEqual([])
  })

  it('const tilt = 45 → angles: [tilt, 0, 0] → 同样静默（读成弧度就不告警）', async () => {
    const r = await execCode(runtime(), wrap(`${BOX}\nconst tilt = 45\nconst p1 = cad.rotate(p0, tilt, { axis: [1,0,0] })\nreturn { shape: p1 }`))
    expect(r.code).toBe('OK')
    expect(r.infos).toEqual([])
  })

  it('const a = 10 * MM 当角度用 → E_DIM_MISMATCH（长度当角度仍是错误）', async () => {
    const r = await execCode(runtime(), wrap(`${BOX}\nconst a = 10 * MM\nconst p1 = cad.rotate(p0, a, { axis: [0,0,1] })\nreturn { shape: p1 }`))
    expect(r.code).toBe('E_DIM_MISMATCH')
  })

  it('draft 的 angleRad 裸数字 → 执行成功且无警告（对象形态槽位按弧度读）', async () => {
    const r = await execCode(runtime(), wrap(`const p0 = cad.box(20, 20, 10)\nconst p1 = cad.draft(p0, { faces: ">X", angleRad: 0.05 })\nreturn { shape: p1 }`))
    expect(r.code).toBe('OK')
    // box 尺寸是裸 length（仍有 length 告警）；angleRad 裸数字按弧度读，不产生角度告警
    expect(r.infos.filter((i) => i.includes('(angle'))).toEqual([])
  })

  it('cad.setUnits({ angle: "degree" }) + Math.PI 角度 → 执行成功，infos 报「Math.PI 被当成默认角度（度）读」警告', async () => {
    const r = await execCode(
      runtime(),
      `cad.setUnits({ angle: 'degree' })\n${BOX}\nconst p1 = cad.rotate(p0, Math.PI / 2, { axis: [0,0,1] })\nreturn { shape: p1 }`,
    )
    expect(r.code).toBe('OK')
    const info = r.infos.find((i) => i.includes('(angle slot) is read in degree'))
    expect(info).toBeDefined()
    expect(info).toContain('"Math.PI / 2"')
    // 非 π 的裸数字不告警
    const r2 = await execCode(
      runtime(),
      `cad.setUnits({ angle: 'degree' })\n${BOX}\nconst p1 = cad.rotate(p0, 30, { axis: [0,0,1] })\nreturn { shape: p1 }`,
    )
    expect(r2.code).toBe('OK')
    expect(r2.infos).toEqual([])
  })
})

// ── 2. 裸数字政策：length 一律警告；角度按弧度读静默；0 例外、显式单位静默 ──

describe('裸数字政策（角度默认弧度静默 / 0 例外）', () => {
  it('cad.box(20, 20, 20) → 正常执行（length 裸数字 = mm），并带 1 条聚合警告', async () => {
    const rt = runtime()
    const r = await execCode(rt, wrap('const p0 = cad.box(20, 20, 20)\nreturn { shape: p0 }'))
    expect(r.code).toBe('OK')
    expect(rt.getCachedOutput('p0' as never)).toBeDefined()
    expect(r.infos.filter((i) => i.includes('read in mm')).length).toBe(1)
    expect(r.infos.find((i) => i.includes('read in mm'))).toContain('3 occurrences')
  })

  it('angles: [0, 0, 0] → 正常执行且无警告（所有度量里的 0 都放行）', async () => {
    const r = await execCode(runtime(), wrap(`${BOX}\nconst p1 = cad.rotate(p0, 0, { axis: [0,0,1] })\nreturn { shape: p1 }`))
    expect(r.code).toBe('OK')
    expect(r.infos).toEqual([])
  })

  it('angles: [45 * DEGREE, 0, 0] → 正常执行且无警告', async () => {
    const r = await execCode(runtime(), wrap(`${BOX}\nconst p1 = cad.rotate(p0, DEGREE(45), { axis: [1,0,0] })\nreturn { shape: p1 }`))
    expect(r.code).toBe('OK')
    expect(r.infos).toEqual([])
  })

  it('angles: [0, 0, 45] → 正常执行且无警告（45 按弧度读）', async () => {
    const rt = runtime()
    const result = await rt.execute(wrap(`${BOX}
const p1 = cad.rotate(p0, 45, { axis: [0,0,1] })
return { shape: p1 }`))
    expect(result.failedAt ?? null).toBeNull()
    expect(result.infos).toEqual([])
  })

  it('角度经带单位的变量中转 → 正常执行且无警告', async () => {
    const r = await execCode(runtime(), wrap(`${BOX}\nconst tilt = 30 * DEGREE\nconst p1 = cad.rotate(p0, tilt, { axis: [1,0,0] })\nreturn { shape: p1 }`))
    expect(r.code).toBe('OK')
    expect(r.infos).toEqual([])
  })
})

// ── 3. append 路径 ──

describe('append 路径同样受门禁', () => {
  it('append 一条含角度裸数字的语句 → 执行成功，无角度警告（按弧度读）', async () => {
    const rt = runtime()
    await rt.execute(`let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })`)
    const r = await rt.append('let part1 = cad.rotate(part0, 45, { axis: [1,0,0] })')
    expect(r.failedAt ?? null).toBeNull()
    expect(r.infos.filter((i) => i.includes('(angle')).length).toBe(0)
  })

  it('append 的 Math.PI 角度按弧度发射（不是 1.57°），且无警告', async () => {
    const rt = runtime()
    await rt.execute(`let part0 = cad.box(20 * MM, 10 * MM, 5 * MM)`)
    const r = await rt.append('let part1 = cad.rotate(part0, Math.PI / 2, { axis: [0,0,1] })')
    expect(r.failedAt ?? null).toBeNull()
    expect(r.infos).toEqual([])
  })

  it('append 带单位的角度 → 正常执行', async () => {
    const rt = runtime()
    await rt.execute(`let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })`)
    const result = await rt.append('let part1 = cad.rotate(part0, DEGREE(45), { axis: [1,0,0] })')
    expect(result.failedAt ?? null).toBeNull()
    expect(result.terminals.some((t) => String(t.id) === 'part1')).toBe(true)
  })
})

// ── 4. update（增量重放）路径 ──

describe('update 路径同样受门禁', () => {
  const BASE = [
    'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
    'let part1 = cad.rotate(part0, DEGREE(30), { axis: [1,0,0] })',
  ].join('\n')

  it('把角度改成裸数字 → 执行成功且无角度警告（按弧度读）', async () => {
    const rt = runtime()
    const a = await rt.execute(BASE)
    expect(a.failedAt ?? null).toBeNull()
    const changed = BASE.replace('DEGREE(30)', '30')
    const r = await rt.update(BASE, changed)
    expect(r.failedAt ?? null).toBeNull()
    expect(r.infos.filter((i) => i.includes('(angle')).length).toBe(0)
  })

  it('把角度改成另一个带单位的值 → 正常增量执行且无警告', async () => {
    const rt = runtime()
    await rt.execute(BASE)
    const changed = BASE.replace('DEGREE(30)', 'DEGREE(60)')
    const result = await rt.update(BASE, changed)
    expect(result.failedAt ?? null).toBeNull()
    // BASE 里的 box 尺寸本身是裸数字（允许的写法），这里只关心角度槽不再报缺单位
    expect(result.infos.filter((i) => i.includes('(angle')).length).toBe(0)
  })
})

// ── 5. opDims 缓存 ──

describe('opDims 缓存与失效', () => {
  it('同一 runtime 两次取到同一个对象（不重复遍历 libs）', () => {
    const rt = runtime()
    expect(rt.getOpDims()).toBe(rt.getOpDims())
  })

  it('注册新库后失效：新 op 的量纲声明立即可见', async () => {
    const rt = runtime()
    const before = rt.getOpDims()
    expect(Object.keys(before).some((k) => k.startsWith('extra.'))).toBe(false)

    // 只要元数据（paramDims 挂在 dual-op 的 DUAL_OP_META 上），不执行几何
    const turn = defineOp({
      brep: () => null as never,
      naming: { kind: 'unmodeled', reason: 'test' },
      paramDims: { angles: 'angle' },
      name: 'turn',
    })
    rt.registerLib('extra', { turn } as never)
    const after = rt.getOpDims()
    expect(after).not.toBe(before)
    expect(after['extra.turn']?.paramDims).toEqual({ angles: 'angle' })
  })
})
