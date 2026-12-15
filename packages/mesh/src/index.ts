/**
 * `@faicad/faijs-mesh` — faijs 的网格面（脚本面命名空间 `cad_mesh`）。
 *
 * 方案 2026-12-15-api-split-brep-mesh §6.6：
 * - 本包**单向依赖** `@faicad/faijs`（`Shape` / `MeshShape` 契约、typed 错误、units、
 *   display、`weldIndexedMesh` 都在 core），core **不得** import 本包任何模块。
 * - 两包之间只有两条边：`cad.fromMesh`（住 core，产出 `Shape`）与
 *   `cad_mesh.fromBrep`（住本包的 `mesh-ns`，产出 `MeshShape`）。
 * - 装配：宿主把 `createMeshNamespace()` 塞进 `HostPorts.meshNamespace`（见
 *   `./browser`、`./node`），`createRuntime` 才会注册保留绑定 `cad_mesh`。
 *
 * 本入口只做聚合（no new signatures）。三角产线按模块组织的实现层在 `./mesh/*`，
 * CSG 在 `./boolean/*`，SDF 在 `./sdf`。
 */

// ── 网格面命名空间（18 个 op + 元数据）──
export { createMeshNamespace, MESH_OP_NAMES } from './mesh-ns'
export type { MeshNamespace } from './mesh-ns'

// ── L1 网格内核（types + knurl + query + import/export + transform）──
export * from './mesh'

// ── L1 CSG / boolean ──
export * from './boolean'

// ── L1 SDF ──
export * from './sdf'

// ── 网格侧编辑器 op（fai_drill / fai_extrude / fai_split 的网格实现）──
export {
  split as meshSplit, splitWithParams, dovetailSplit, dowelSplit, tenonSplit,
} from './extra/mesh/fai_split'
export { drill } from './extra/mesh/fai_drill'
export { extrude as meshExtrude } from './extra/mesh/fai_extrude'
export { text as meshText, svgExtrude as meshSvgExtrude } from './extra/mesh/primitives'

// ── 网格侧 svg / text 几何（预览辅助，不提交几何）──
export {
  svgToExtrudedGeometry, parseSvgShapes, extrudeShapes,
  type SvgExtrudeOptions,
} from './extra/extras/svg-extrude'
export {
  createTextGeometry, getOpentypeFont, opentypePathToGeometry,
} from './extra/extras/text-geometry'
export { createMixedTextGeometry } from './extra/extras/text-cjk'

// ── 网格图元（three 形状的纯数据等价物）──
export {
  mergeBufferGeometries, makePrimitiveGeo, DEFAULT_SIZE, applyPrimitiveOffset,
} from './primitives/mesh-primitives'
export { makeScrew } from './mesh/primitives/screw'