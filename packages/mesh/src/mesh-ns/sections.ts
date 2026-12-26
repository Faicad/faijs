/**
 * `cad_mesh.sections` — 网格的逐层截面扫描（返回 `SectionSet`）
 *
 * 与 `cad.sections` 同名、同参、同产物；差别只在输入类型与 `pts` 来源
 * （这里是三角-平面交点，**无离散化**，`tol` 记 0）。契约见
 * `@faicad/faijs/api/sections/contract`。
 *
 * ## 为什么不转 BREP 再调 `cad.sectionByPlane`
 *
 * 1. 契约方向错：`cad.sectionByPlane` 返回 `Shape`（内核句柄），而网格 op 只吃吐纯数据；
 *    要经过它就得 `fromMesh` 进、`fromBrep` 出，等于在「跨界只有两条边」之外开第三条。
 * 2. 代价差一个量级：`fromMesh` 要把每个三角形缝成平面 face 再 sewing，产出面数 = 三角数。
 * 3. 精度不会提高：源本来就是三角面，BREP 截出的也只能是折线，只会再叠一层缝合容差。
 *
 * ## 为什么批量（一次扫一层而不是一次扫一批）
 *
 * 脚本语言没有 for 循环（`metadata-extractor` 明确禁控制流），要求调用方调 N 次
 * `sectionByPlane` 等于逼它去写 Python 生成器。**op 的粒度决定可用性**：一次调用、
 * 一串层、一份数据，是「AI 用 faijs 做逆向」而不是「AI 用 Python 生成 faijs」的分界。
 */

import { meshOp } from '@faicad/faijs/cad-runtime/mesh-op-bridge'
import { assertMeshShape, type MeshShape } from '@faicad/faijs/shape/mesh-shape'
import type { Shape } from '@faicad/faijs/shape/types'
import { UNIT_SCALE, type UnitName } from '@faicad/faijs/units'
import { scaleVec3 } from '../mesh/transform'
import { adaptiveStitchTol } from '../boolean/cross-section'
import { planeLoops } from '../boolean/plane-loops'
import { OpError } from '@faicad/faijs/api/internal/result-unwrap'
import type { Point2, Vec3 } from '@faicad/faijs/api/sections/plane-geometry'
import { project2D } from '@faicad/faijs/api/sections/plane-geometry'
import type { SectionLevel, SectionSet, SectionsOptions } from '@faicad/faijs/api/sections/contract'
import {
  DEFAULT_DIGITS,
  emptyLevel,
  expandLevels,
  makeLevel,
  normalizeRings,
  resolveSectionPlane,
} from '@faicad/faijs/api/sections/contract'

/**
 * 网格逐层截面扫描。
 *
 * 空层（平面与网格不相交，例如 `levels` 超出包围盒）返回
 * `{ at, area: 0, rings: [], ringCount: 0 }`，**不报错**——A(z) 表必须逐层连续。
 *
 * @param mesh - 输入网格（`cad_mesh` 侧产物）。
 * @param options - 平面、层规格、量化位数、面积下限。
 * @returns `SectionSet`（`unit: 'mm'`、`tol: 0`）。
 * @example
 * const sec = cad_mesh.sections(scan, { axis: 'z', levels: { from: 3.49, to: 4.0, step: 0.01 } })
 * const json = cad.sectionsToJson(sec, { fields: 'areas' })
 */
export const sections = meshOp('sections', (mesh: MeshShape, options?: SectionsOptions): SectionSet => {
  const input = assertMeshShape(mesh, 'sections')
  if (!options || options.levels === undefined) {
    throw new OpError(
      'sections',
      'E_SECTIONS_BAD_LEVELS',
      'cad_mesh.sections: E_SECTIONS_BAD_LEVELS — pass { levels }，例如 { plane: { axis: "z" }, levels: { from: 0, to: 4, step: 0.05 } }',
      { hint: '缺少 levels 参数：传 { levels: { from, to, step } } 或 { levels: [..] } 指定剖切高度。' },
    )
  }
  const plane = resolveSectionPlane(options.plane)
  const ats = expandLevels(options.levels)
  const digits = typeof options.digits === 'number' ? options.digits : DEFAULT_DIGITS
  const minArea = typeof options.minArea === 'number' ? options.minArea : 0

  // 单位换算：契约恒 mm。用 scaleVec3 复制一份到 mm，避免把平面/面积两套单位混在一处算。
  const unit = (input.unit ?? 'mm') as UnitName
  const k = UNIT_SCALE[unit] ?? 1
  const geo = k === 1 ? input : (scaleVec3(input as unknown as Shape, k) as unknown as MeshShape)
  const stitchTol = adaptiveStitchTol(geo.positions)

  const basis = { u: plane.u, v: plane.v }
  const n = plane.normal
  const levels: SectionLevel[] = []
  for (const at of ats) {
    const p3: Vec3 = [
      plane.point[0] + n[0] * at,
      plane.point[1] + n[1] * at,
      plane.point[2] + n[2] * at,
    ]
    const loops3d = planeLoops(geo.positions, geo.indices, p3, n, stitchTol)

    if (loops3d.length === 0) {
      levels.push(emptyLevel(at))
      continue
    }
    const loops2d: Point2[][] = loops3d
      .filter((loop) => loop.length >= 3)
      .map((loop) => loop.map((p) => project2D(p as Vec3, basis, plane.point)))

    const rings = normalizeRings(loops2d, { digits, minArea })
    const level = makeLevel(at, rings)
    // 有交线但一个环都没立住 = 相切/退化，显式记一笔（仍是空层，不报错）
    if (rings.length === 0) {
      level.notes = ['tangent']
      level.status = 'degenerate'
    }
    levels.push(level)
  }

  const set: SectionSet = { v: 1, unit: 'mm', plane, tol: 0, levels }
  if (unit !== 'mm') set.sourceUnit = unit
  return set
})