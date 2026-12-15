/**
 * G3 双闸（方案 2026-12-14-common-sense-gaps §5.3）。
 *
 * 实测问题：`cad.rotate(p, { axis: [0, 0, 1], angle: 30 })` —— 形态判别只看首参是
 * Shape 就判"位置形态"，于是对象进了 `angle` 槽，`Number(obj)` = `NaN`，`NaN` 进
 * OCCT 后进程挂死（45 s 无输出、无报错）。错传参数与机器坏了在用户看来无法区分。
 *
 * 两道闸：
 * - 闸一 `validateSlotTypes`：槽位声明了类型，错型在**实现之前**报 `E_ARGS_FORM`，
 *   文案给出可直接抄的正确写法；
 * - 闸二 `findNonFinite`：`defineOp` 统一入口扫实参，`NaN` / `Infinity` 报
 *   `E_ARGS_NOT_FINITE`——收益是"报错"而不是"更准"（内核会挂死）。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { findNonFinite } from '../../src/api/internal/finite-guard'
import { defineOp } from '../../src/define-op'
import type { Shape } from '../../src/shape/types'

const BOX = `let p = cad.box(10, 20, 30, { align: 'min' })`

describe('闸一：槽位类型校验（E_ARGS_FORM + 正确写法）', () => {
  it('rotate(p, { axis, angle })：对象进角度槽 → 立即 E_ARGS_FORM 并给出正确写法', async () => {
    const r = await executeScript(`${BOX}
      let q = cad.rotate(p, { axis: [0, 0, 1], angle: 30 })
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_FORM')
    // 文案三段：码 + 发生了什么（哪个槽）+ 怎么改（可直接抄的调用）
    expect(r.failedAt?.message).toContain('E_ARGS_FORM')
    expect(r.failedAt?.message).toContain('(angle)')
    expect(r.failedAt?.message).toContain('rotate(shape, 30, { axis')
  }, 30_000)

  it('rotate(p, { axis, angle }) 在 30 秒内返回（不再挂死）', async () => {
    const started = Date.now()
    const r = await executeScript(`${BOX}
      let q = cad.rotate(p, { axis: [0, 0, 1], angle: 30 })
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_FORM')
    expect(Date.now() - started).toBeLessThan(30_000)
  }, 30_000)

  it('shape 槽收错型 → E_ARGS_FORM 说明要 Shape', async () => {
    const r = await executeScript(`let q = cad.rotate(30, 30)`, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_FORM')
    expect(r.failedAt?.message).toMatch(/\(shape\) expects a Shape/)
  }, 30_000)

  it('options 槽收错型（数字）→ E_ARGS_FORM 说明要 options 对象', async () => {
    const r = await executeScript(`${BOX}
      let q = cad.rotate(p, 30, 5)
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_FORM')
    expect(r.failedAt?.message).toMatch(/\(options\) expects an options object/)
  }, 30_000)

  it('对象形态（{ shape, angle, options }）仍然合法——闸一只校验类型，不禁止双形态', async () => {
    const r = await executeScript(`${BOX}
      let q = cad.rotate({ shape: p, angle: 30, options: { axis: [0, 0, 1] } })
    `, { mode: 'brep' })
    expect(r.failedAt).toBeUndefined()
  }, 60_000)

  it('G3b 回归：rotate(p, 30, { axis }) 与改造前一致（体积不变、Z 方向尺寸换位）', async () => {
    const r = await executeScript(`${BOX}
      let q = cad.rotate(p, 90, { axis: [0, 0, 1] })
    `, { mode: 'brep', measure: true })
    expect(r.failedAt).toBeUndefined()
    // 绕 Z 转 90°：10x20 底面的长宽互换，30 的高不变 → 体积仍是 6000。
    const vol = r.measurements?.find((x) => x.name === 'q')?.values.volume
    expect(vol).toBeCloseTo(6000, 6)
  }, 60_000)
})

describe('闸二：finite 守门（E_ARGS_NOT_FINITE）', () => {
  it('box 尺寸算出 NaN → E_ARGS_NOT_FINITE（在进内核之前）', async () => {
    const r = await executeScript(`let p = cad.box(0 / 0, 10, 10, { align: 'min' })`, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_NOT_FINITE')
    expect(r.failedAt?.message).toContain('args[0]')
    expect(r.failedAt?.message).toMatch(/hang/)
  }, 30_000)

  it('角度是 NaN → E_ARGS_NOT_FINITE，不落进 Transform', async () => {
    const r = await executeScript(`${BOX}
      let q = cad.rotate(p, 0 / 0)
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_NOT_FINITE')
    expect(r.failedAt?.message).toContain('args[1]')
  }, 30_000)

  it('Infinity 在 vec3 分量里同样被拒，路径指到分量', async () => {
    const r = await executeScript(`${BOX}
      let q = cad.translate(p, [1 / 0, 0, 0])
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_NOT_FINITE')
    // translate 的 vec3 槽经 slotMap 装箱成 `{ offset: [...] }`，路径指到具体分量
    expect(r.failedAt?.message).toContain('args[1].offset[0]')
  }, 30_000)

  it('findNonFinite：有限实参返回 undefined', () => {
    expect(findNonFinite([1, 'a', null, undefined, [1, 2, 3], { radius: 2 }])).toBeUndefined()
  })

  it('findNonFinite：给出命中路径（options 里的 vec3 分量）', () => {
    expect(findNonFinite([1, { axis: [0, 0, Number.NaN] }])).toBe('args[1].axis[2]')
    expect(findNonFinite([[Infinity]])).toBe('args[0][0]')
  })

  it('findNonFinite：几何载体整块跳过（Shape / 裸 MeshData 的内部浮点不管）', () => {
    const meshData = { positions: new Float32Array([Number.NaN, 0, 0]), indices: new Uint32Array([0]) }
    expect(findNonFinite([meshData])).toBeUndefined()
    // 几何标记字段（mesh / hasBrep / wrapped）同样跳过
    expect(findNonFinite([{ mesh: {}, hasBrep: true, junk: Number.NaN }])).toBeUndefined()
    expect(findNonFinite([{ wrapped: { id: 1 }, junk: Number.NaN }])).toBeUndefined()
  })

  it('findNonFinite：环引用不死循环', () => {
    const a: Record<string, unknown> = { n: 1 }
    a.self = a
    expect(findNonFinite([a])).toBeUndefined()
  })

  it('守门在实现之前生效（实现未被调用 = 没进内核）', async () => {
    let calls = 0
    const probe = defineOp<[Shape]>({
      name: 'probeFinite',
      naming: { kind: 'identity' },
      brep: async (s: Shape) => {
        calls += 1
        return s
      },
    })
    const fake = { positions: new Float32Array(0), indices: new Uint32Array(0) } as unknown as Shape
    // 参数是良构几何，但另一个实参带 NaN —— defineOp 是泛型包装，用 any 走参数位。
    await expect(
      (probe as unknown as (...a: unknown[]) => Promise<unknown>)(fake, { depth: Number.NaN }),
    ).rejects.toThrow(/E_ARGS_NOT_FINITE/)
    expect(calls).toBe(0)
  })
})