/**
 * generated/script-face.ts — 生成文件，禁手改。
 * 由 packages/core/scripts/gen-l3-surface.ts 依据 api/surface/arg-spec.ts 的
 * `scriptFace: true` 条目生成（P23 §4.2 ②：cad 脚本面 = faijs 特有 dual op + 本清单）。
 * 单一来源（B1）：api-namespace / gen-symbol-table 从这里取，
 * 不允许手写第二份清单。
 */

import { torus, ellipsoid, rotate, mirror, clone, applyMatrix, locate, childShapes, split, offset, heal, simplify, isValid, isSameShape, autoHeal, fixShape, healSolid, fixSelfIntersection } from './topology'
export { torus, ellipsoid, rotate, mirror, clone, applyMatrix, locate, childShapes, split, offset, heal, simplify, isValid, isSameShape, autoHeal, fixShape, healSolid, fixSelfIntersection } from './topology'
import { inspectMassProps, area, length, volume, centerOfMass, bounds3D, faceCount, edgeCount, vertexCount, isSolid, shapeType } from './measurement'
export { inspectMassProps, area, length, volume, centerOfMass, bounds3D, faceCount, edgeCount, vertexCount, isSolid, shapeType } from './measurement'
import { viewCamera, projectView, projectViewCurves, projectSheet } from './view'
export { viewCamera, projectView, projectViewCurves, projectSheet } from './view'
import { complexExtrude, twistExtrude, linearPattern, circularPattern, gridPattern, roof, drill, pocket, boss, mirrorJoin, rectangularPattern, thread, convexHull } from './operations'
export { complexExtrude, twistExtrude, linearPattern, circularPattern, gridPattern, roof, drill, pocket, boss, mirrorJoin, rectangularPattern, thread, convexHull } from './operations'
import { makeBaseBox } from './sketching'
export { makeBaseBox } from './sketching'

/** cad 脚本面新增 op 的命名空间对象（api-namespace 展开进 cad）。 */
export const scriptFaceOps = {
  torus,
  inspectMassProps,
  area,
  length,
  volume,
  centerOfMass,
  bounds3D,
  faceCount,
  edgeCount,
  vertexCount,
  isSolid,
  shapeType,
  viewCamera,
  projectView,
  projectViewCurves,
  projectSheet,
  complexExtrude,
  twistExtrude,
  linearPattern,
  circularPattern,
  gridPattern,
  roof,
  drill,
  pocket,
  boss,
  mirrorJoin,
  rectangularPattern,
  thread,
  convexHull,
  makeBaseBox,
  ellipsoid,
  rotate,
  mirror,
  clone,
  applyMatrix,
  locate,
  childShapes,
  split,
  offset,
  heal,
  simplify,
  isValid,
  isSameShape,
  autoHeal,
  fixShape,
  healSolid,
  fixSelfIntersection,
} as const
