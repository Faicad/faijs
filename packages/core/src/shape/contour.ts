/**
 * shape/contour — 2D 轮廓数据契约（外环 + 孔环）。
 *
 * 这组类型被两侧共用：BREP 侧（`primitives/svg/svg-path` 的 `svgPathToContours`）
 * 与网格侧（`@faicad/faijs-mesh` 的轮廓抽取）。它是纯数据形状，不含任何内核依赖，
 * 因此归 core，网格侧只转出——否则 core 的 SVG 解析会反向依赖网格引擎。
 */

/** 2D 点（Y-up，单位与运行时一致）。 */
export interface P2 {
  x: number
  y: number
}

/** 一条 2D 轮廓：外环 + 孔环。 */
export interface Contour {
  outer: P2[]
  holes: P2[][]
}