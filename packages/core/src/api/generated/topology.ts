/**
 * generated/topology.ts — 生成文件，勿手改。
 * 由 packages/core/scripts/gen-l3-surface.ts 依据 api/surface/arg-spec.ts 生成（E5/P14 分片）。
 * topology 模块：21 个投影符号；另有 282 个 skip 登记。
 * A6（2026-10-06）口径指认：本文件是 brepjs 投影面的**增量**清单；脚本面全集的
 * 权威来源是 generated/script-face.ts + gen-symbol-table 产物
 * lang/symbol-table.generated.ts（cad 脚本面 95 op）。两个清单回答不同问题，
 * 互不为超集——禁止用本文件的名字反推脚本面能力。
 */
import { defineOp } from '../../define-op'
import { withResultRoles } from '../internal/result-roles'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import type { Shape } from '../../shape/types'
import { applyMatrixPmiRemap, rotatePmiRemap } from '../pmi/affine'
import { torusBrep as __own_torusBrep } from '../brep-operations/primitiveFns'
import { ellipsoidBrep as __own_ellipsoidBrep } from '../brep-operations/primitiveFns'
import { rotateBrep as __own_rotateBrep } from '../brep-operations/topologyFns'
import { mirrorBrep as __own_mirrorBrep } from '../brep-operations/topologyFns'
import { cloneBrep as __own_cloneBrep } from '../brep-operations/topologyFns'
import { applyMatrixBrep as __own_applyMatrixBrep } from '../brep-operations/topologyFns'
import { locateBrep as __own_locateBrep } from '../brep-operations/topologyFns'
import { sectionBrep as __own_sectionBrep } from '../brep-operations/booleanFns'
import { childShapesBrep as __own_childShapesBrep } from '../brep-operations/childFns'
import { splitBrep as __own_splitBrep } from '../brep-operations/booleanFns'
import { shellBrep as __own_shellBrep } from '../brep-operations/topologyFns'
import { offsetBrep as __own_offsetBrep } from '../brep-operations/topologyFns'
import { healBrep as __own_healBrep } from '../brep-operations/healingFns'
import { simplifyBrep as __own_simplifyBrep } from '../brep-operations/healingFns'
import { autoHealBrep as __own_autoHealBrep } from '../brep-operations/healingFns'
import { fixShapeBrep as __own_fixShapeBrep } from '../brep-operations/healingFns'
import { healSolidBrep as __own_healSolidBrep } from '../brep-operations/healingFns'
import { fixSelfIntersectionBrep as __own_fixSelfIntersectionBrep } from '../brep-operations/healingFns'

/**
 * torus — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * (majorRadius: number, minorRadius: number, options?: TorusOptions)
 * 桥接：defineOp({ brep: withResultRoles('torus', __own_torusBrep, 'construct') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const torus = defineOp({
  brep: withResultRoles('torus', __own_torusBrep, 'construct'),
  name: 'torus', naming: {"kind":"construct","newFaces":{"via":"explicit","vocab":[{"kind":"semantic","name":"surface"}]}}, argNames: ["majorRadius","minorRadius","options"], paramDims: {},
})

/**
 * getBounds — 查询（core，生成文件，勿手改；来源 api/surface/arg-spec.ts）。
 * (shape: Shape) -> BrepBoundingBox（core）
 * 桥接：getBrepApi().* 直连 occt 引擎——无来源实现中转。
 *
 * @param shape - 可形状参数（原样透传）
 * @returns { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number } — 纯数据结果（非 Shape）。
 */
export function getBounds(shape: Shape): { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number } {
  const h0 = brepOf(shape as Shape) as BrepHandle
  return getBrepApi().getBoundingBox(h0)
}

/**
 * ellipsoid — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * ellipsoid(rx: number, ry: number, rz: number, options?: EllipsoidOptions): Shape
 * 桥接：defineOp({ brep: withResultRoles('ellipsoid', __own_ellipsoidBrep, 'construct') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const ellipsoid = defineOp({
  brep: withResultRoles('ellipsoid', __own_ellipsoidBrep, 'construct'),
  name: 'ellipsoid', naming: {"kind":"construct","newFaces":{"via":"explicit","vocab":[{"kind":"semantic","name":"surface"}]}}, argNames: ["rx","ry","rz","options"], paramDims: {},
})

/**
 * rotate — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * rotate(shape: Shape, angle: number, options?: { at?, axis? }): Shape
 * 桥接：defineOp({ brep: withResultRoles('rotate', __own_rotateBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const rotate = defineOp({
  brep: withResultRoles('rotate', __own_rotateBrep, 'reconcile'),
  name: 'rotate', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, argNames: ["shape","angle","options"], paramDims: {"angle":"angle"}, pmiRemap: rotatePmiRemap,
})

/**
 * mirror — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * mirror(shape: Shape, options?: MirrorOptions): Shape
 * 桥接：defineOp({ brep: withResultRoles('mirror', __own_mirrorBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const mirror = defineOp({
  brep: withResultRoles('mirror', __own_mirrorBrep, 'reconcile'),
  name: 'mirror', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, argNames: ["shape","options"], paramDims: {},
})

/**
 * clone — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * clone(shape: Shape): Shape
 * 桥接：defineOp({ brep: withResultRoles('clone', __own_cloneBrep, 'identity') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const clone = defineOp({
  brep: withResultRoles('clone', __own_cloneBrep, 'identity'),
  name: 'clone', naming: {"kind":"identity"}, argNames: ["shape"], paramDims: {},
})

/**
 * applyMatrix — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * applyMatrix(shape: Shape, matrix: unknown): Shape
 * 桥接：defineOp({ brep: withResultRoles('applyMatrix', __own_applyMatrixBrep, 'identity') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const applyMatrix = defineOp({
  brep: withResultRoles('applyMatrix', __own_applyMatrixBrep, 'identity'),
  name: 'applyMatrix', naming: {"kind":"identity"}, argNames: ["shape","matrix"], paramDims: {}, pmiRemap: applyMatrixPmiRemap,
})

/**
 * locate — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * locate(shape: Shape, placement: unknown): Shape
 * 桥接：defineOp({ brep: withResultRoles('locate', __own_locateBrep, 'identity') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const locate = defineOp({
  brep: withResultRoles('locate', __own_locateBrep, 'identity'),
  name: 'locate', naming: {"kind":"identity"}, engines: ["occt"], argNames: ["shape","placement"], paramDims: {},
})

/**
 * section — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * section(shape: Shape, plane: PlaneInput): Shape
 * 桥接：defineOp({ brep: withResultRoles('section', __own_sectionBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const section = defineOp({
  brep: withResultRoles('section', __own_sectionBrep, 'reconcile'),
  name: 'section', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, argNames: ["shape","plane"], paramDims: {},
})

/**
 * childShapes — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * childShapes(shape: Shape, cumOri?: boolean, cumLoc?: boolean): Shape[]
 * 桥接：defineOp({ brep: withResultRoles('childShapes', __own_childShapesBrep, 'identity') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const childShapes = defineOp({
  brep: withResultRoles('childShapes', __own_childShapesBrep, 'identity'),
  name: 'childShapes', naming: {"kind":"identity"}, engines: ["occt"], argNames: ["shape","cumOri","cumLoc"], paramDims: {},
})

/**
 * split — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * split(shape: Shape, tools: Shape[]): Shape
 * 桥接：defineOp({ brep: __own_splitBrep })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const split = defineOp({
  brep: __own_splitBrep,
  name: 'split', naming: {"kind":"subdivide"}, engines: ["occt"], argNames: ["shape","tools"], paramDims: {},
})

/**
 * shell — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * shell(shape: Shape, faces?: Shape[], thickness: number): Shape
 * 桥接：defineOp({ brep: withResultRoles('shell', __own_shellBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const shell = defineOp({
  brep: withResultRoles('shell', __own_shellBrep, 'reconcile'),
  name: 'shell', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, engines: ["occt"], argNames: ["shape","faces","thickness"], paramDims: {},
})

/**
 * offset — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * offset(shape: Shape, distance: number | { distance: number, tolerance?: number, joinType?: "arc" | "intersection" }, options?: { tolerance?: number, joinType?: "arc" | "intersection" }): Shape
 * 桥接：defineOp({ brep: withResultRoles('offset', __own_offsetBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const offset = defineOp({
  brep: withResultRoles('offset', __own_offsetBrep, 'reconcile'),
  name: 'offset', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, engines: ["occt"], argNames: ["shape","distance","options"], paramDims: {},
})

/**
 * heal — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * heal(shape: Shape, options?: { tolerance?: number }): Shape
 * 桥接：defineOp({ brep: withResultRoles('heal', __own_healBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const heal = defineOp({
  brep: withResultRoles('heal', __own_healBrep, 'reconcile'),
  name: 'heal', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, engines: ["occt"], argNames: ["shape","options"], paramDims: {},
})

/**
 * simplify — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * simplify(shape: Shape): Shape
 * 桥接：defineOp({ brep: withResultRoles('simplify', __own_simplifyBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const simplify = defineOp({
  brep: withResultRoles('simplify', __own_simplifyBrep, 'reconcile'),
  name: 'simplify', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, engines: ["occt"], argNames: ["shape"], paramDims: {},
})

/**
 * isValid — 查询（core，生成文件，勿手改；来源 api/surface/arg-spec.ts）。
 * isValid(shape: Shape): boolean（core）
 * 桥接：getBrepApi().* 直连 occt 引擎——无来源实现中转。
 *
 * @param shape - 可形状参数（原样透传）
 * @returns boolean — 纯数据结果（非 Shape）。
 */
export function isValid(shape: Shape): boolean {
  const h0 = brepOf(shape as Shape) as BrepHandle
  return getBrepApi().isValid(h0)
}

/**
 * isSameShape — 查询（core，生成文件，勿手改；来源 api/surface/arg-spec.ts）。
 * isSameShape(a: Shape, b: Shape): boolean（core）
 * 桥接：getBrepApi().* 直连 occt 引擎——无来源实现中转。
 *
 * @param a - 可形状参数（第一个被比较形状）
 * @param b - 可形状参数（第二个被比较形状）
 * @returns boolean — 纯数据结果（非 Shape）。
 */
export function isSameShape(a: Shape, b: Shape): boolean {
  const h0 = brepOf(a as Shape) as BrepHandle
  const h1 = brepOf(b as Shape) as BrepHandle
  return getBrepApi().isSame(h0, h1)
}

/**
 * autoHeal — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * autoHeal(shape: Shape, options?: AutoHealOptions): { shape: Shape, report }
 * 桥接：defineOp({ brep: withResultRoles('autoHeal', __own_autoHealBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const autoHeal = defineOp({
  brep: withResultRoles('autoHeal', __own_autoHealBrep, 'reconcile'),
  name: 'autoHeal', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, engines: ["occt"], outputs: ["shape"], argNames: ["shape","options"], paramDims: {},
})

/**
 * fixShape — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * fixShape(shape: Shape): Shape
 * 桥接：defineOp({ brep: withResultRoles('fixShape', __own_fixShapeBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const fixShape = defineOp({
  brep: withResultRoles('fixShape', __own_fixShapeBrep, 'reconcile'),
  name: 'fixShape', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, argNames: ["shape"], paramDims: {},
})

/**
 * healSolid — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * healSolid(solid: Shape, options?: { tolerance?: number }): Shape
 * 桥接：defineOp({ brep: withResultRoles('healSolid', __own_healSolidBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const healSolid = defineOp({
  brep: withResultRoles('healSolid', __own_healSolidBrep, 'reconcile'),
  name: 'healSolid', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, argNames: ["solid","options"], paramDims: {},
})

/**
 * fixSelfIntersection — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * fixSelfIntersection(shape: Shape): Shape
 * 桥接：defineOp({ brep: withResultRoles('fixSelfIntersection', __own_fixSelfIntersectionBrep, 'reconcile') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const fixSelfIntersection = defineOp({
  brep: withResultRoles('fixSelfIntersection', __own_fixSelfIntersectionBrep, 'reconcile'),
  name: 'fixSelfIntersection', naming: {"kind":"kernel","newFaces":{"via":"byAdjacency"}}, engines: ["occt"], argNames: ["shape"], paramDims: {},
})
