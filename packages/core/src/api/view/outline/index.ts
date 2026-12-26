/**
 * outline/index — `viewPolylines`：单视图可见轮廓折线（宿主侧 TS API，方案 §2.3）。
 *
 * 一次调用回答：「这个模型从某个观察方向看，投影出来有哪些折线、在投影平面什么位置」。
 * 消费方（工程图侧的轮廓×墨迹比对）自己负责对齐、度量与判定；这里不读图纸、不做视图分割、
 * 不判嵌套（方案 §0.2）。
 *
 * 不进 `cad.*` 命名空间：`Edge` 句柄穿不过 op 边界（方案 §1.5-3），它只能在宿主 TS 里跑。
 */

import type { Shape } from '../../../shape/types'
import { ok, err, type Result } from '../../../result/result'
import { validationError } from '../../../result/errors'
import { withSharpOutlineEdges } from './hlr'
import { sampleEdgePolyline, DEFAULT_STEP_MM } from './sample'
import { DEFAULT_PROJECTION_SYSTEM, faijsViewOf, isOrthoView } from './views'
import type { BBox2, OrthoView, Point2d, ViewPolylines, ViewPolylinesOptions } from './types'

/** 采样点包围盒；无点时 `null`。 */
function bboxOf(polylines: Point2d[][]): BBox2 | null {
  let uMin = Infinity
  let vMin = Infinity
  let uMax = -Infinity
  let vMax = -Infinity
  for (const line of polylines) {
    for (const [u, v] of line) {
      if (u < uMin) uMin = u
      if (v < vMin) vMin = v
      if (u > uMax) uMax = u
      if (v > vMax) vMax = v
    }
  }
  if (!Number.isFinite(uMin)) return null
  return [uMin, vMin, uMax, vMax]
}

/**
 * 单视图可见轮廓折线。
 *
 * @param shape - 待投影的 faijs Shape（必须带 BREP 槽，否则 `E_BREP_ONLY_INPUT`）。
 * @param view - 观察方向语义名（`top` = 俯视）；内部换成 faijs 视图名再取相机。
 * @param opts - 投影体系（缺省第一角）与采样步长（缺省 0.1 mm）。
 * @returns 结果或结构化错误（`E_BREP_ONLY_INPUT` / `E_ENGINE_UNSUPPORTED` / `E_VIEW_UNKNOWN` / `E_STEP_INVALID`）。
 */
export function viewPolylines(
  shape: Shape,
  view: OrthoView,
  opts: ViewPolylinesOptions = {},
): Result<ViewPolylines> {
  if (!isOrthoView(view)) {
    return err(validationError('E_VIEW_UNKNOWN', `[faijs/view-outline] E_VIEW_UNKNOWN: '${String(view)}' is not one of front|back|top|bottom|left|right`, undefined, undefined, '视图名必须是 front|back|top|bottom|left|right 之一。'))
  }
  const step = opts.step ?? DEFAULT_STEP_MM
  if (!Number.isFinite(step) || step <= 0) {
    return err(validationError('E_STEP_INVALID', `[faijs/view-outline] E_STEP_INVALID: step must be a finite number > 0 (got ${String(step)})`, undefined, undefined, 'step 必须是大于 0 的有限数。'))
  }
  const system = opts.system ?? DEFAULT_PROJECTION_SYSTEM

  const frameResult = withSharpOutlineEdges(shape, view, (frame) => {
    const polylines: Point2d[][] = []
    let sharp = 0
    let outline = 0
    for (const [group, edges] of [
      ['sharp', frame.edges.sharp],
      ['outline', frame.edges.outline],
    ] as const) {
      for (const edge of edges) {
        const line = sampleEdgePolyline(frame.api, edge, step)
        if (line === null) continue
        polylines.push(line)
        if (group === 'sharp') sharp += 1
        else outline += 1
      }
    }
    const value: ViewPolylines = {
      system,
      view,
      faijsView: faijsViewOf(view),
      polylines,
      counts: { sharp, outline },
      stepMm: step,
      uAxis: frame.uAxis,
      vAxis: frame.vAxis,
      bboxMm: bboxOf(polylines),
    }
    return value
  })
  if (!frameResult.ok) return frameResult
  return ok(frameResult.value)
}

export { OBSERVER_VIEW, DEFAULT_PROJECTION_SYSTEM, viewAtSlot, isOrthoView, faijsViewOf } from './views'
export { DEFAULT_STEP_MM } from './sample'
export type { Point2d, ProjectionSystem, OrthoView, ViewSlot, BBox2, ViewPolylines, ViewPolylinesOptions } from './types'
