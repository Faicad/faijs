/**
 * api primitives — 基本体创建库函数（box/sphere/cylinder/cone/wedge）
 *
 *
 * 实现在唯一 BREP 链上运行，产物经 fromBrep() 构造器创建。
 */

import type { Shape } from '../shape/types'
import { clampNRad, BREP_TESS, BREP_LAZY_TESS } from '../shape/types'
import { primitiveToBrepSolid } from '../primitives/brep-primitives'
import { resolveTessellationFor } from '../brep/effective-deflection'
import {
  getCurrentStmt, getTessellation, getTessellationTiming,
  type TessellationDensity,
} from '../runtime-state'
import { getBrepApi } from '../brep/handle-bridge'
import { fromBrep } from '../shape'
import { assignRoles } from '../topology/naming/roles'
import type { BrepLazyTessDescriptor } from '../brep/deferred-tess'
import type { Provenance } from '../topology/naming/lineage'
import { asPartName } from '../identity'
import { defineOp } from '../sdk'
import { resolveAnglePair } from '../units'
import { assertPositiveNumber, assertNonNegativeNumber } from './assert'
import { FaijsError, faijsError } from './faijs-error'
import { rejectAlignParams, resolvePnt } from '../anchor'
import { normalizeAxisOption } from './internal/option-normalize'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'

// ── per-op 参数自校验（Phase 2.2；api 层被直接 import 时的防御层） ──

/**
 * 落位参数自校验：`pnt` 的形态、以及「`pnt` 与历史名同给且不同值」在 api 层就报错
 * （run 之前的第一道防线）。同时拒绝已删除的 `align` / `centered`。
 *
 * 平移量本身由 brep/mesh 两条路径各自按 `shift = pnt` 施加（`src/anchor.ts`）。
 *
 * @param op - op 名（错误前缀）。
 * @param params - 原始 op 参数。
 * @param legacyKey - 该图元历史名的键名（仅运行时兜底，不进文档）。
 */
function assertPntParams(op: string, params: Record<string, unknown>, legacyKey: string): void {
  rejectAlignParams(op, params)
  resolvePnt({ op, pnt: params.pnt, legacy: params[legacyKey], legacyName: legacyKey })
}

/**
 * Validate box parameters (brepjs contract, §4.1 A 决策): `width`, `depth` and
 * `height` must be positive numbers. The legacy `{ size }` object form is
 * removed — any call still passing `size` throws an explicit `E_ARGS_FORM`
 * error pointing at the new signature (error hint ≠ compatibility).
 * @param params - the raw box operation parameters.
 */
export function assertBoxParams(params: Record<string, unknown>): void {
  if (params.size !== undefined) {
    // 带 code 抛（`FaijsError`）：裸 `Error` 到脚本面只剩 `E_OP_FAILED`，调用方与 CI
    // 都读不到到底是哪种参数形态错（2026-12-14 实测：`toOpFailure` 只认 `.code`）。
    throw faijsError(
      'E_ARGS_FORM',
      '[faijs/args] box: the `box({ size })` object form is removed. ' +
      'box now uses `box(width, depth, height, { pnt?, segments? })`.',
      {
        hint: '标准写法：cad.box(10 * MM, 20 * MM, 30 * MM, { pnt: [0 * MM, 0 * MM, 0 * MM] })。' +
          '选项对象只作**尾参**，不替代前三个尺寸。',
        docsRef: '#box',
      },
    )
  }
  assertPositiveNumber(params.width, 'box.width')
  assertPositiveNumber(params.depth, 'box.depth')
  assertPositiveNumber(params.height, 'box.height')
  assertPntParams('box', params, 'at')
}

/**
 * Validate sphere parameters: `radius` must be a positive number.
 * 锚点：`center`（`at` 同义）是锚点落点，`align` 可把包围盒某一侧贴到该点。
 * @param params - the raw sphere operation parameters.
 */
export function assertSphereParams(params: Record<string, unknown>): void {
  assertPositiveNumber(params.radius, 'sphere.radius')
  assertPntParams('sphere', params, 'center')
}

/**
 * Validate cylinder parameters (brepjs contract, §4.3 A 决策): `radius` and
 * `height` must be positive. The legacy `{ center }` object key is removed — any
 * call still passing `center` throws an explicit `E_ARGS_FORM` error pointing at
 * the new signature (error hint ≠ compatibility, 裁决 3).
 * @param params - the raw cylinder operation parameters.
 */
export function assertCylinderParams(params: Record<string, unknown>): void {
  if (params.center !== undefined || params.size !== undefined) {
    throw new FaijsError("E_CYLINDER_ARGS_FORM",
      '[faijs/args] cylinder: E_ARGS_FORM: the legacy object form is removed. ' +
      'cylinder now uses `cylinder(radius, height, { pnt?, segments? })`.',
    )
  }
  assertPositiveNumber(params.radius, 'cylinder.radius')
  assertPositiveNumber(params.height, 'cylinder.height')
  assertPntParams('cylinder', params, 'at')
}

/**
 * Validate cone parameters (brepjs contract, §4.1 P 决策): `radiusBottom` and
 * `height` must be positive, `radiusTop` must be non-negative. The legacy
 * `{ center }` object key is removed — any call still passing `center` throws an
 * explicit `E_ARGS_FORM` error pointing at the new signature (error hint ≠
 * compatibility, 裁决 3).
 * @param params - the raw cone operation parameters.
 */
export function assertConeParams(params: Record<string, unknown>): void {
  if (params.center !== undefined || params.size !== undefined) {
    throw new FaijsError("E_CONE_ARGS_FORM",
      '[faijs/args] cone: E_ARGS_FORM: the legacy object form is removed. ' +
      'cone now uses `cone(bottomRadius, topRadius, height, { pnt?, segments? })`.',
    )
  }
  assertPositiveNumber(params.radiusBottom, 'cone.radiusBottom')
  assertNonNegativeNumber(params.radiusTop, 'cone.radiusTop')
  assertPositiveNumber(params.height, 'cone.height')
  assertPntParams('cone', params, 'at')
}

/**
 * Validate wedge parameters: `width`, `height`, `angle`, and `length` must be
 * positive numbers.
 * @param params - the raw wedge operation parameters.
 */
export function assertWedgeParams(params: Record<string, unknown>): void {
  assertPositiveNumber(params.width, 'wedge.width')
  assertPositiveNumber(params.height, 'wedge.height')
  assertPositiveNumber(resolveAnglePair(params, 'angle', { required: true, label: 'wedge' }), 'wedge.angleRad')
  assertPositiveNumber(params.length, 'wedge.length')
}

/** BREP 路径：OCCT 精确构造 + 三角化 + fromBrep 登记（基本体无面演化；链根建 roleTable）。 */
function primitiveBrep(op: string, params: Record<string, unknown>): Shape {  const kernel = getBrepApi()
  let effectiveParams = params
  if (op === 'cylinder' || op === 'cone') {
    // Runtime axis aliases: dir (standard), direction, axis, direct.
    const dir = normalizeAxisOption(params, `cad.${op}(radius, height, { pnt: [0, 0, 0], dir: [0, 0, 1] })`)
    if (dir !== undefined) effectiveParams = { ...params, dir }
  }
  const type = op === 'box' ? 'cube' : op
  const result = primitiveToBrepSolid(kernel, type as 'cube' | 'sphere' | 'cylinder' | 'cone' | 'wedge', effectiveParams as never)
  // §3.2：链根建表——语义命名器按 op 类型给面命名（semantic 'top'/'lateral' 等，
  // Phase 1.7 已删 'box:' 前缀与位置兜底）。
  // Phase 1.6：origin 用链根语句的 StmtId（当前语句 id，§2.2/§4.1）——变量名会被
  // 改名/复用，StmtId 全局唯一，保证多个同类型 primitive 不撞 origin。
  const origin = String(getCurrentStmt()?.id ?? op)
  const roles = assignRoles(kernel, result.solid, op)
  // Explicit segments/nRad wins ($fn override); otherwise derive from the global
  // tessellation knob (proposal 2026-10-07) — default still 2π/64 ≈ 64 segments.
  const rawSegments = (params.nRad ?? params.segments) as number | undefined
  const global = getTessellation()
  // LOD（方案 2026-10-28）：段数由旋钮给（缺省 2π/16 → 16 段），linear 的来源模式
  // 单独由 `linearMode` 决定。**显式 segments 时整个全局档让位**（linear 回落绝对
  // 缺省 0.1mm）——脚本钉了段数的零件不能被 LOD 悄悄变粗（§7.3 不变量 3）。
  // 只有「用户没钉段数」的零件才走 bbox-relative。
  const fallback: Required<TessellationDensity> = rawSegments !== undefined
    ? { ...global, linearMode: 'absolute' }
    : global
  const segments = clampNRad(rawSegments ?? (2 * Math.PI) / global.angularDeflection)
  // P4 面级：brep 链基本体挂 faceRanges（编辑器默认 brep 链——setFaceColor 必须可用）。
  // faceRanges 直接取 meshShape 的 faceGroups（内核枚举序、索引单位 /3 → 三角形单位），
  // **不重排 indices**：显示 mesh 的三角形顺序与拓扑面表行序因此同源同序（I2/I3）。
  // 面身份跨内核是 FaceTopoRef{origin, role}；数字面号只是"本次执行、本内核的面表行号"，
  // 既不承诺方向也不承诺跨内核（方案 2026-10-20 §1 规则三 / I5）。
  const { shape, faceRanges } = brepPrimitiveMesh(kernel, result.solid, op, segments, fallback)
  if (faceRanges) shape.faceRanges = faceRanges
  return fromBrep(
    shape,
    { solid: result.solid, roleTable: new Map([[asPartName(origin), roles]]) },
  )
}

/**
 * 三角化基本体，把同一份三角化结果挂到 shape 的内部 {@link BREP_TESS} 槽，
 * 并按 `faceGroups` 直接透传 faceRanges（**不做任何重排**）。
 *
 * faceGroups 三元组 = [triStart, triCount, faceHash]，前两元是索引单位
 * （brep-ops.ts 注释）→ 三角形单位 = 索引/3。faceRanges 与拓扑面表
 * （`faceRuns.faceRow`）同源同序，因此：
 * - 显示 mesh 的三角形区间 ↔ 拓扑面表行区间一致（I2/I3）；
 * - 跨内核身份是 FaceTopoRef{origin, role}，数字面号只是本执行/本内核的行号。
 *
 * 挂 BREP_TESS 后，runtime 用**这一份**三角化结果构建拓扑，不再二次 meshShape
 * （否则显式 `segments` 会让两次三角化不同源 → 面行区间与显示 mesh 错位）。
 */
function brepPrimitiveMesh(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  op: string,
  segments: number,
  fallback: Required<TessellationDensity>,
): { shape: Shape; faceRanges?: Shape['faceRanges'] } {
  const angularDeflection = (2 * Math.PI) / Math.max(3, segments)
  // LOD（方案 2026-10-28）：与 solidToShape 同一密度解析路径。段数由调用方钉好
  // （来自脚本或全局旋钮），这里只解析 **linear 的来源**。
  const density = resolveTessellationFor(kernel, solid, fallback)
  // 延迟三角化（'defer'，方案 2026-10-21-weapp-tessellation-defer-plan §2）：基本体
  // 与 solidToShape 同一时机语义——产出不三角化，挂 BREP_LAZY_TESS 描述符（物化参数
  // 与 eager 分支一致），由 runtime 在收尾时对终端物化；物化时按 primitiveOp 补挂
  // faceRanges（面白名单与下方 eager 分支一致）。
  if (getTessellationTiming() === 'defer') {
    const shape: Shape = { positions: new Float32Array(0), indices: new Uint32Array(0) }
    ;(shape as unknown as Record<symbol, unknown>)[BREP_LAZY_TESS] = {
      kernel,
      solid,
      linearDeflection: density.linearDeflection,
      angularDeflection,
      ...(op === 'box' || op === 'cylinder' || op === 'cone' ? { primitiveOp: op } : {}),
    } satisfies BrepLazyTessDescriptor
    return { shape }
  }
  const mesh = kernel.meshShape(solid, {
    linearDeflection: density.linearDeflection,
    angularDeflection,
  })
  // 显示 mesh 与挂载给拓扑的三角化结果共用同一份 positions/indices（零额外拷贝）——
  // 规则 1 的字面落实：拓扑只能由用户看到的这份 mesh 生成。
  const positions = new Float32Array(mesh.positions)
  const indices = new Uint32Array(mesh.indices)
  const shape: Shape = { positions, indices, normals: new Float32Array(mesh.normals) }
  ;(shape as unknown as Record<symbol, unknown>)[BREP_TESS] = {
    positions,
    indices,
    normals: new Float32Array(mesh.normals),
    vertexCount: mesh.vertexCount,
    triangleCount: mesh.triangleCount,
    ...(mesh.faceGroups ? { faceGroups: new Int32Array(mesh.faceGroups) } : {}),
    ...(mesh.faceCount !== undefined ? { faceCount: mesh.faceCount } : {}),
  }
  const fg = mesh.faceGroups
  if (!fg) return { shape }
  // 面结构完整（面数 ≥ 2）的参数化基本体挂 faceRanges；box/cylinder/cone 是当前
  // setFaceColor 的可用面集（sphere/wedge 面结构尚未建模，保持不挂）。
  if (op !== 'box' && op !== 'cylinder' && op !== 'cone') return { shape }
  const faceRanges: NonNullable<Shape['faceRanges']> = []
  for (let f = 0; f * 3 + 2 < fg.length; f++) {
    faceRanges.push({ start: fg[f * 3] / 3, count: fg[f * 3 + 1] / 3 })
  }
  return { shape, faceRanges }
}

/**
 * 创建长方体。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name box
 * @returns Shape 长方体几何，可作为后续 op 的输入。
 * @param params.width - X 方向边长（mm）。type:number required:true
 * @param params.depth - Y 方向边长（mm）。type:number required:true
 * @param params.height - Z 方向边长（mm）。type:number required:true
 * @param options.pnt - 尾参选项对象 `{ pnt?: [number, number, number]; segments?: number }` 中的最小角点位置（mm），缺省 [0,0,0]：裸调包围盒为 0..width / 0..depth / 0..height。外层必须写 `{ pnt: [x, y, z] }`（不是 `pnt[...]`）。type:[x,y,z] 可选
 * @param options.segments - 细分度（影响三角化）。type:number 默认 64（= brepjs standard 等效）
 * @example
 * const part0 = cad.box(10 * MM, 20 * MM, 30 * MM)
 * const part1 = cad.box(30 * MM, 20 * MM, 10 * MM, { pnt: [15 * MM, 10 * MM, 0], segments: 64 })
 *
 * 标准签名：`box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape`。
 * 落位：`pnt` 是**最小角点**，与 FreeCAD `Part.makeBox` 一致；brep 与 mesh 两条链路的顶点坐标逐点相同。
 * 裸数字只警告并按基本单位（mm）读；建议长度写 `* MM` 单位字面量。
 * 要居中或把底面贴到某个高度，用 cad.alignTo（一条表达式，不必手算 pnt）：
 *   cad.alignTo(cad.box(10 * MM, 20 * MM, 30 * MM), { x: ['center', 0], y: ['center', 0], z: ['min', 0] })
 */
export const box = defineOp({
  name: 'box',
  brep: (params: Record<string, unknown>) => {
    assertBoxParams(params)
    return primitiveBrep('box', params)
  },
  // schema feeds codegen/UI parameter panels.
  schema: {
    width: 'number',
    depth: 'number',
    height: 'number',
    pnt: 'vec3?',
    segments: 'number?',
  },
  // Closed option set for static E_ARGS_UNKNOWN_KEY (schema is the declared API).
  argKeys: ['width', 'depth', 'height', 'pnt', 'segments'],
  // D11 位置→对象（§4.1/§6.2）：三个标量装箱成 { width, depth, height }，尾参
  // options 经 dual-form-args 的尾参合并（§6.2）并入。
  slotMap: {
    keys: ['width', 'depth', 'height'],
    trailingVec3Key: 'pnt',
    usage: 'box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape',
  },
  paramDims: { width: 'length', depth: 'length', height: 'length', pnt: 'length', segments: 'plain' },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'semantic', name: 'top' }, { kind: 'semantic', name: 'bottom' }, { kind: 'semantic', name: 'front' }, { kind: 'semantic', name: 'back' }, { kind: 'semantic', name: 'left' }, { kind: 'semantic', name: 'right' }] } } as Provenance,
})

/**
 * 创建球体。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name sphere
 * @returns Shape 球体几何，可作为后续 op 的输入。
 * @param params.radius - 半径（mm）。type:number required:true
 * @param options.pnt - 尾参选项对象中的球心位置（mm），缺省 [0,0,0]：裸调包围盒为 ±radius。外层写 `{ pnt: [x, y, z] }`。type:[x,y,z] 可选
 * @param options.segments - 细分度（影响面数）。type:number 默认 64（= brepjs standard 等效）
 * @example
 * const r0 = cad.sphere(10)
 * const r1 = cad.sphere(10, { pnt: [0, 0, 10], segments: 64 })
 */
export const sphere = defineOp({
  name: 'sphere',
  brep: (params: Record<string, unknown>) => {
    assertSphereParams(params)
    return primitiveBrep('sphere', centerParams(params))
  },
  schema: { radius: 'number', segments: 'number?', pnt: 'vec3?' },
  // D11: `sphere(10)` == `sphere({ radius: 10 })`; 尾参 options（{at, segments}）
  // 经 dual-form-args 的尾参合并规则归一（裁决 4，§6.2）。
  slotMap: {
    keys: ['radius'],
    trailingVec3Key: 'pnt',
    usage: 'sphere(radius: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape',
  },
  paramDims: { radius: 'length', pnt: 'length', segments: 'plain' },
  naming: { kind: 'unmodeled', reason: 'sphere face vocabulary pending Phase 3' } as Provenance,
})

/**
 * 位置归一：历史键 `at` 与 `center` 都指向球心，统一收进 `center` 供下游 legacy 读取。
 * 正式名是 `pnt`（`shape/types.ts` 的 `SphereParams.pnt`）。
 */
function centerParams(params: Record<string, unknown>): Record<string, unknown> {
  if (params.pnt !== undefined) return { ...params, center: params.pnt }
  if (params.at !== undefined) return { ...params, center: params.at }
  return params
}

/**
 * 创建圆柱体。
 * 落位：`pnt` 是**底面轴心**（FreeCAD `Part.makeCylinder`），缺省原点 ⇒ 底面在 z=0、沿 +Z 延伸。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name cylinder
 * @returns Shape 圆柱体几何，可作为后续 op 的输入。
 * @param params.radius - 底面半径（mm）。type:number required:true
 * @param params.height - 高度（mm），沿 +Z 轴。type:number required:true
 * @param options.pnt - 尾参选项对象中的底面圆心位置（mm），缺省 [0,0,0]：裸调包围盒为 ±radius, ±radius, 0..height。外层写 `{ pnt: [x, y, z] }`。type:[x,y,z] 可选
 * @param options.dir - 轴向（缺省 [0,0,1]），从底面圆心出发。type:[x,y,z] 可选
 * @param options.segments - 细分度（影响三角化）。type:number 默认 64（= brepjs standard 等效）
 * @example
 * const c0 = cad.cylinder(5, 40)
 * const c1 = cad.cylinder(5, 40, { pnt: [0, 0, 20], segments: 64 })
 *
 * 标准签名：`cylinder(radius: number, height: number, options?: { pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }): Shape`。
 * 落位：`pnt` 是底面轴心，`dir` 是轴向（缺省 +Z）。
 */
export const cylinder = defineOp({
  name: 'cylinder',
  brep: (params: Record<string, unknown>) => {
    assertCylinderParams(params)
    return primitiveBrep('cylinder', params)
  },
  schema: { radius: 'number', height: 'number', pnt: 'vec3?', dir: 'vec3?', segments: 'number?' },
  // D11（§4.1/§6.2）：`cylinder(5, 40)` 两个标量装箱成 { radius, height }；尾参 options
  // 经 dual-form-args 尾参合并并入。
  slotMap: {
    keys: ['radius', 'height'],
    trailingVec3Key: 'pnt',
    usage: 'cylinder(radius: number, height: number, options?: { pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }): Shape',
  },
  paramDims: { radius: 'length', height: 'length', pnt: 'length', dir: 'plain', segments: 'plain' },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'semantic', name: 'top' }, { kind: 'semantic', name: 'bottom' }, { kind: 'semantic', name: 'lateral' }] } } as Provenance,
})

/**
 * 创建圆锥体。radiusTop 等于 radiusBottom 时即圆柱，0 为尖锥。
 * 落位：`pnt` 是**底面轴心**（FreeCAD `Part.makeCone`），缺省原点 ⇒ 底面在 z=0、沿 +Z 延伸。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name cone
 * @returns Shape 圆锥体几何，可作为后续 op 的输入。
 * @param params.radiusBottom - 底半径（mm）。type:number required:true
 * @param params.radiusTop - 顶半径（mm），0 为尖锥，非负，等于 radiusBottom 得圆柱。type:number required:true
 * @param params.height - 高度（mm），沿 +Z 轴。type:number required:true
 * @param options.pnt - 尾参选项对象中的底面圆心位置（mm），缺省 [0,0,0]：裸调包围盒为 ±radiusBottom, ±radiusBottom, 0..height。外层写 `{ pnt: [x, y, z] }`。type:[x,y,z] 可选
 * @param options.dir - 轴向（缺省 [0,0,1]），从底面圆心出发。type:[x,y,z] 可选
 * @param options.segments - 细分度（影响三角化）。type:number 默认 64（= brepjs standard 等效）
 * @example
 * const c0 = cad.cone(10, 4, 30)
 * const c1 = cad.cone(10, 0, 30, { pnt: [0, 0, 20], segments: 64 })
 *
 * 标准签名：`cone(radiusBottom: number, radiusTop: number, height: number, options?: { pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }): Shape`。
 * 落位：`pnt` 是底面轴心，`dir` 是轴向（缺省 +Z）。
 */
export const cone = defineOp({
  name: 'cone',
  brep: (params: Record<string, unknown>) => {
    assertConeParams(params)
    return primitiveBrep('cone', params)
  },
  schema: {
    radiusBottom: 'number',
    radiusTop: 'number',
    height: 'number',
    pnt: 'vec3?',
    dir: 'vec3?',
    segments: 'number?',
  },
  // D11（§4.1/§6.2）: `cone(10, 4, 30)` 三个标量装箱成 { radiusBottom, radiusTop, height }。
  // 尾参 options（{pnt, segments}）经 dual-form-args 尾参合并并入。
  slotMap: {
    keys: ['radiusBottom', 'radiusTop', 'height'],
    trailingVec3Key: 'pnt',
    usage: 'cone(radiusBottom: number, radiusTop: number, height: number, options?: { pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }): Shape',
  },
  paramDims: { radiusBottom: 'length', radiusTop: 'length', height: 'length', pnt: 'length', dir: 'plain', segments: 'plain' },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'semantic', name: 'top' }, { kind: 'semantic', name: 'bottom' }, { kind: 'semantic', name: 'lateral' }] } } as Provenance,
})

/**
 * 创建楔形体。唯一契约是 width/height/angle/length（width/height/angle 为正数，length 沿切割方向），
 * 旧文档的 size 形态已废弃，传 { size } 会抛错。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name wedge
 * @note 曾与 UI 面板的 `size` 形态并存并写入文档，但断言层确认唯一合法契约是 width/height/angle/length；传 `{ size }` 直接抛错。已按真源收敛。
 * @returns Shape 楔形体几何，可作为后续 op 的输入。
 * @param params.width - 底面宽度（mm）。type:number required:true
 * @param params.height - 高度（mm）。type:number required:true
 * @param params.angleDeg - 楔形角度（度，与 `angleRad` 互斥）。type:number required:true
 * @param params.angleRad - 楔形角度（弧度，与 `angleDeg` 互斥；默认弧度单位，推荐位置参数直接传弧度）。type:number required:true
 * @param params.length - 沿切割方向的长度（mm）。type:number required:true
 * @example
 * const w = cad.wedge({ width: 30, height: 20, angleDeg: 45, length: 10 })
  */
export const wedge = defineOp({
  name: 'wedge',
  brep: (params: Record<string, unknown>) => {
    assertWedgeParams(params)
    return primitiveBrep('wedge', params)
  },
  // D11: `wedge(30, 20, DEGREE(45), 10)` == `wedge({ width: 30, height: 20, angleDeg: 45, length: 10 })`.
  // 位置参数第 3 位是默认弧度口径的角度槽（op 内键名 `angleRad`，显式失败于旧对象字段 `angle`）。
  slotMap: { keys: ['width', 'height', 'angleRad', 'length'] },
  paramDims: { width: 'length', height: 'length', angleRad: 'angle', angleDeg: 'angle', length: 'length' },
  naming: { kind: 'unmodeled', reason: 'wedge face vocabulary pending Phase 3' } as Provenance,
})
