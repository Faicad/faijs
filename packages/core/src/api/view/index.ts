/**
 * view — faijs 视图投影能力（路径 A：工程线稿 SVG；路径 B 见 3d_editor 宿主）
 *
 * 三个 op 全部返回**纯数据**（字符串 / 相机对象），不产出 Shape：
 *   - viewCamera(view)  → 视图规格解析为相机纯数据；
 *   - projectView(shape, view, opts?) → 单视图投影 SVG 字符串；
 *   - projectSheet(shape, views, opts?) → 多视图（三视图 + 等轴测）组合 SVG。
 *
 * 均为只读查询：不消费、不修改 shape（配合 §3.7 规则 1：无赋值裸调用默认不消费）。
 */

export { viewCamera, resolveCamera, type ViewSpec, type StandardView, type IsoView, type AxisPlaneView, type DirectionView } from './view-camera'
export {
  projectView,
  projectViewSvg,
  projectViewCurves,
  projectViewPolylines,
  DEFAULT_VIEW_MARGIN,
  type ProjectViewOptions,
  type ProjectViewCurvesOptions,
  type ProjectionSvg,
  type ProjectionPolylines,
  type ProjectViewPolylinesOptions,
} from './view-projection'
export type {
  ProjectedViewCurves,
  ProjectedCurve2D,
  ProjectedCurve2DBase,
  ProjectedCurveKind,
  ProjectedLine2D,
  ProjectedCircle2D,
  ProjectedEllipse2D,
  ProjectedBezier2D,
  ProjectedBSpline2D,
  ProjectedHyperbola2D,
  ProjectedParabola2D,
  ProjectedOffset2D,
  ProjectionFrame,
  Visibility,
  CurveCategory,
} from '../../brep/projection/types'
export { DEFAULT_SVG_CURVE_TOLERANCE, curveToSvgPath, isExactSvgCurve } from '../../brep/projection/svg'
export {
  projectPartsPolylines,
  type ShapeLike,
  type ProjectionPartView,
  type ProjectPartsPolylinesOptions,
} from './view-parts'
export { projectSheet, type SheetView, type ProjectSheetOptions } from './view-sheet'
export {
  viewPolylines,
  OBSERVER_VIEW,
  DEFAULT_PROJECTION_SYSTEM,
  DEFAULT_STEP_MM,
  viewAtSlot,
  isOrthoView,
  faijsViewOf,
  type Point2d,
  type ProjectionSystem,
  type OrthoView,
  type ViewSlot,
  type BBox2,
  type ViewPolylines,
  type ViewPolylinesOptions,
} from './outline'
export {
  assignPmiToViews,
  buildPmiLayer,
  buildGlobalPmiBlock,
  generalNoteTexts,
  type PmiLayerOptions,
  type PmiLayerResult,
  type PmiExtent2,
  type PmiGlobalBlockOptions,
  type PmiGlobalBlockResult,
} from './pmi-layer'
