/**
 * cad-runtime/csg-port-types — CSG 端口的参数契约（结构类型，无实现）。
 *
 * 这些类型曾经住在 `boolean/geo-convert.ts`（网格引擎侧）。分面之后 CSG 端口仍由
 * core 的 `HostPorts` 声明、由 `@faicad/faijs-mesh` 实现，类型若留在网格包就会让
 * core 反向依赖网格引擎——所以契约类型归 core，实现侧（`boolean/geo-convert`）只转出。
 *
 * 结构性身份比路径重要：`CsgBackend` 的入参与实现必须结构相等，别处再写一份同名接口
 * 就会在 `implements` 处静默错位。
 */

/** 燕尾槽的加工参数（深度 / 宽度各带公差，以及槽壁张角）。 */
export interface DovetailGrooveParams {
  depth: number
  depthTolerance: number
  width: number
  widthTolerance: number
  /** 槽壁张角：`flapsAngleDeg`（度）/ `flapsAngleRad`（弧度）双输入互斥，旧裸名已删除。 */
  flapsAngleDeg?: number
  flapsAngleRad?: number
}

/** 圆榫分割参数（直径、高度各带公差）。 */
export interface DowelSplitParams {
  diameter: number
  diameterTolerance: number
  height: number
  heightTolerance: number
}

/** 直榫分割参数（边长、高度各带公差）。 */
export interface StraightTenonSplitParams {
  sideLength: number
  sideLengthTolerance: number
  height: number
  heightTolerance: number
}