/**
 * P1-5 运行时循环依赖清零的契约防回归测试。
 *
 * 静态守卫 `scripts/check-runtime-cycles.mjs` 以 `scripts/runtime-cycles-baseline.json`
 * 锁定 packages/core/src 运行时 value-import SCC = 0。本测试钉死拆环所依赖的
 * 三个「叶模块 ↔ 上层模块」身份/重导出等价性，防止后续重构把环悄悄加回来或让
 * 注册槽/WeakSet 出现双份实例：
 *   1. `sketch/builder-registry.ts` 的 `sketchBuilders` 与 `builder.ts#isSketchBuilder` 同源；
 *   2. `api/internal/selector-attach.ts` 的注册槽已由 `api/selection.ts` 在模块求值时初始化，
 *      调用不抛 E_SELECTOR_NOT_INITIALIZED，非 BREP 输入抛 E_TOPO_MESH_UNSUPPORTED；
 *   3. `api/internal/sketch-plane-spec.ts#resolvePlane` 与
 *      `api/sketch-on-plane.ts#resolvePlane` 是同一函数。
 */
import { describe, it, expect } from 'vitest'
import { sketchBuilders, isSketchBuilder as isBuilderInRegistry } from '../../src/sketch/builder-registry'
import { isSketchBuilder } from '../../src/sketch/builder'
import { applySelectionFromOwner } from '../../src/api/internal/selector-attach'
import { selectionFromOwner } from '../../src/api/selection'
import { resolvePlane as leafResolvePlane, planeSpecName as leafPlaneSpecName } from '../../src/api/internal/sketch-plane-spec'
import { resolvePlane, planeSpecName } from '../../src/api/sketch-on-plane'

describe('P1-5 runtime cycle break: shared leaf identity contracts', () => {
  it('sketch builder predicate and WeakSet are shared with the leaf registry', () => {
    const obj = {}
    expect(isBuilderInRegistry(obj)).toBe(false)
    expect(isSketchBuilder(obj)).toBe(false)
    sketchBuilders.add(obj)
    expect(isSketchBuilder(obj)).toBe(true)
    expect(isBuilderInRegistry(obj)).toBe(true)
    sketchBuilders.delete(obj)
    expect(isSketchBuilder(obj)).toBe(false)
  })

  it('selector registration slot is initialized and shares the mesh-unsupported error code', () => {
    // api/selection.ts registers at module evaluation; an uninitialized slot would throw E_SELECTOR_NOT_INITIALIZED.
    expect(typeof selectionFromOwner).toBe('function')
    expect(typeof applySelectionFromOwner).toBe('function')
    try {
      applySelectionFromOwner({} as never, 'face', '')
      throw new Error('expected non-Shape to fail')
    } catch (err) {
      expect(String(err)).not.toMatch(/E_SELECTOR_NOT_INITIALIZED/)
      expect((err as { code?: string }).code).toBe('E_TOPO_MESH_UNSUPPORTED')
    }
  })

  it('plane spec helpers are re-exported from the leaf module without drift', () => {
    expect(resolvePlane).toBe(leafResolvePlane)
    expect(planeSpecName).toBe(leafPlaneSpecName)
    expect(planeSpecName({ plane: 'XZ' })).toBe('XZ')
    expect(planeSpecName('YZ')).toBe('YZ')
    expect(resolvePlane('XY').zDir).toEqual({ x: 0, y: 0, z: 1 })
  })
})
