/**
 * P2-3 装配 EntityRef 扰动 + 名册/导出契约一致性。
 *
 * 装配脚本同时包含：两个成员（a、b）与别名 alias=b、隐藏成员 hid（keepHidden）、
 * 逐成员颜色 memberColors、先采集的 faceBySelector 面引用（topA / botB）再求解 mate。
 * 求解会刚体平移 b/alias；测试验证：
 * 1. 位移只作用于装配成员实例，隐藏件不动；b 与 alias 是同一实例的同一 bbox；
 * 2. 求解后 alias/b 的 faceBySelector、a 的 top 都落在贴合面（z=10 / z=15）且法向正确；
 * 3. EntityRef={part, face:{topoRef}} 经 resolveFaceGeometryOfRef 解析到变换后的正确实例与面；
 * 4. 隐藏终端不导出、别名零件名册不丢、游离 2D profile 不混入实体导出集合。
 */

import { describe, it, expect } from 'vitest'
import { executeScript } from '../../../src/node-host/execute-script'
import { asPartName } from '../../../src/identity'
import { faceBySelector } from '../../../src/api/face-by-selector'
import { resolveFaceGeometryOfRef } from '../../../src/api/assembly/entities'
import type { EntityRef } from '../../../src/api/assembly/types'
import { shapeBoundingBox } from '../../../src/brep/shape-bbox'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { brepOf } from '../../../src/shape'
import type { Shape } from '../../../src/shape/types'
import { selectExportableTerminals, isExportableSolid } from '../../../src/node-host/cli'
import { formatMeasurementRoster, measureTerminals } from '../../../src/measurement/measure-roster'

function expectVecClose(actual: readonly number[] | undefined, expected: readonly number[], digits = 4): void {
  expect(actual, 'missing vector').toBeDefined()
  for (let i = 0; i < expected.length; i++) expect(actual![i]).toBeCloseTo(expected[i]!, digits)
}

const ASSEMBLY_SCRIPT = `
  let a = cad.box(20, 20, 10)
  let b = cad.box(10, 10, 5, { pnt: [100, 0, 0] })
  let alias = b
  let hid = cad.box(5, 5, 5, { pnt: [200, 0, 0] })
  hid.keepHidden()
  let topA = cad.faceBySelector(a, '>Z')
  let botB = cad.faceBySelector(alias, '<Z')
  let asm = cad.assembly({
    name: 'demo',
    members: [a, alias],
    memberColors: { a: [255, 0, 0], alias: [0, 255, 0] },
    constraints: [
      { type: 'fixed', part: 'a' },
      { type: 'mate', a: { part: 'a', face: { topoRef: topA } }, b: { part: 'alias', face: { topoRef: botB } } },
    ],
  })
  asm.solve()
`

const SQUARE = `{ contours: [{ segments: [
  {kind:'line',x1:0,y1:0,x2:10,y2:0},
  {kind:'line',x1:10,y1:0,x2:10,y2:10},
  {kind:'line',x1:10,y1:10,x2:0,y2:10},
  {kind:'line',x1:0,y1:10,x2:0,y2:0}
]}] }`

describe('P2-3 装配 EntityRef 在 placement/颜色/隐藏/别名后的解析', () => {
  it('mate 求解平移 b/alias 后，实体引用仍解析到正确实例与面', async () => {
    const r = await executeScript(ASSEMBLY_SCRIPT, { includeOutputs: true })
    expect(r.failedAt, `${r.failedAt?.callee}: ${r.failedAt?.message}`).toBeUndefined()
    const outputs = r.outputs as ReadonlyMap<string, Shape>
    const a = outputs.get('a')
    const b = outputs.get('b')
    const alias = outputs.get('alias')
    const hid = outputs.get('hid')
    expect(a && b && alias && hid, 'missing outputs').toBeTruthy()

    // 1. placement 仅作用于成员实例；b/alias 同实例同 bbox；hid 不动
    expectVecClose(shapeBoundingBox(a!).min, [0, 0, 0])
    expectVecClose(shapeBoundingBox(a!).max, [20, 20, 10])
    expectVecClose(shapeBoundingBox(alias!).min, [5, 5, 10])
    expectVecClose(shapeBoundingBox(alias!).max, [15, 15, 15])
    expectVecClose(shapeBoundingBox(b!).min, [5, 5, 10])
    expectVecClose(shapeBoundingBox(b!).max, [15, 15, 15])
    expectVecClose(shapeBoundingBox(hid!).min, [200, 0, 0])
    expectVecClose(shapeBoundingBox(hid!).max, [205, 5, 5])

    // 2. 求解后选择器解析到贴合面
    const aTop = faceBySelector(a!, '>Z')
    const bBottom = faceBySelector(alias!, '<Z')
    const bTop = faceBySelector(b!, '>Z')
    expectVecClose(aTop.hint.center, [10, 10, 10])
    expectVecClose(aTop.hint.normal, [0, 0, 1])
    expectVecClose(bBottom.hint.center, [10, 10, 10])
    expectVecClose(bBottom.hint.normal, [0, 0, -1])
    expectVecClose(bTop.hint.center, [10, 10, 15])
    expectVecClose(bTop.hint.normal, [0, 0, 1])

    // 3. EntityRef={part, face:{topoRef}} 解析（实例级：alias 与 b 指向同一解算实例）
    const kernel = getBrepApi()
    expect(kernel).not.toBeNull()
    const env = {
      kernel,
      memberOf: (part: string) => outputs.get(part),
    }
    const aliasBottomRef: EntityRef = {
      part: asPartName('alias'),
      face: { topoRef: bBottom },
    }
    const bTopRef: EntityRef = {
      part: asPartName('b'),
      face: { topoRef: bTop },
    }
    const aliasGeom = resolveFaceGeometryOfRef(aliasBottomRef, env)
    expectVecClose(aliasGeom.center, [10, 10, 10])
    expectVecClose(aliasGeom.normal, [0, 0, -1])
    expect(aliasGeom.surfaceType).toBe('plane')
    const bGeom = resolveFaceGeometryOfRef(bTopRef, env)
    expectVecClose(bGeom.center, [10, 10, 15])
    expectVecClose(bGeom.normal, [0, 0, 1])

    // 4. 隐藏终端不出现在可导出终端集合
    const { exportable, hiddenCount } = selectExportableTerminals(
      r.terminals as readonly { id?: string; hidden?: boolean }[],
    )
    expect(hiddenCount).toBeGreaterThanOrEqual(1)
    const exportNames = exportable.map((t) => String(t.id ?? ''))
    expect(exportNames).not.toContain('hid')
    expect(r.terminals.some((t) => (t as { id?: string }).id === 'hid')).toBe(true)
  }, 120_000)

  it('名册与导出终端契约一致：隐藏不导出、alias 在册、2D profile 不进实体导出', async () => {
    const r = await executeScript(
      `let solid = cad.box(10, 10, 10)
       let alias = solid
       let hid = cad.box(3, 3, 3)
       hid.keepHidden()
       const sq = cad.profile(${SQUARE})`,
      { includeOutputs: true },
    )
    expect(r.failedAt, `${r.failedAt?.callee}: ${r.failedAt?.message}`).toBeUndefined()
    const outputs = r.outputs as ReadonlyMap<string, Shape>
    const kernel = getBrepApi()
    expect(kernel).not.toBeNull()

    const roster = measureTerminals({
      terminals: r.terminals,
      outputs: outputs as never,
      brepSolids: r.brepSolids as never,
      ...(r.consumedAt ? { consumedAt: r.consumedAt } : {}),
    })
    const rosterNames = roster.map((m) => String(m.name))
    expect(rosterNames, `roster line: ${formatMeasurementRoster(roster)}`).toEqual(
      expect.arrayContaining(['solid', 'alias']),
    )
    expect(rosterNames).not.toContain('hid')

    const { exportable, hiddenCount } = selectExportableTerminals(
      r.terminals as readonly { id?: string; hidden?: boolean }[],
    )
    expect(hiddenCount).toBeGreaterThanOrEqual(1)
    const visibleNames = exportable.map((t) => String(t.id ?? ''))
    expect(visibleNames).not.toContain('hid')
    // 名册里的可见 3D 名字必须都在「隐藏过滤后」的导出候选里（契约一致）
    for (const name of ['solid', 'alias']) expect(visibleNames).toContain(name)

    // 再经实体可导出判据：2D 游离 profile 被拦下，固体零件（含 alias）保留
    const solidExportable = exportable.filter((t) => {
      const name = String((t as { id?: string }).id ?? '')
      const shape = outputs.get(name)
      return isExportableSolid(shape ? (brepOf(shape) as never) : undefined, kernel as never)
    })
    const solidNames = solidExportable.map((t) => String((t as { id?: string }).id ?? ''))
    expect(solidNames).toEqual(expect.arrayContaining(['solid', 'alias']))
    expect(solidNames).not.toContain('sq')
    expect(solidNames).not.toContain('hid')
    // 名册的 3D 可见集与导出实体集一致
    expect(new Set(solidNames)).toEqual(
      new Set(rosterNames.filter((n) => n !== 'sq')),
    )
  }, 120_000)
})