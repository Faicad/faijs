/**
 * query-covered-ops — `query-parity.test.ts` 标量级双引擎对拍覆盖的 query / measurement
 * common 成员台账（单一事实源）。
 *
 * 两个使用方互为守卫：
 * - `query-parity.test.ts` 断言其用例表触达的 op 集合与此表完全相等（不重、不漏）；
 * - `common-ops.test.ts` 用 `COVERED_OPS ∪ QUERY_COVERED_OPS ∪ COMMON_EXCLUSIONS`
 *   对 `CAD_KERNEL_MAP` 的全部 common 成员做划分校验。
 */

export const QUERY_COVERED_OPS: readonly string[] = [
  'area', 'bboxCenter', 'bboxMax', 'bboxMin', 'booleanDiagnose', 'bounds3D',
  'centerOfMass', 'checkProfile', 'checkShape', 'checkSymmetry', 'childShapes',
  'compareSections', 'edgeCount', 'edgeDetails', 'edgeOn', 'edgeRef', 'edges',
  'evolution', 'explainSelection', 'explainSelector', 'faceBySelector', 'faceCount',
  'faceDetails', 'faceFrame', 'faceNormal', 'faceOn', 'faceRef', 'faces',
  'history', 'inspectMassProps', 'isInside', 'isSameShape', 'isSolid', 'isValid',
  'length', 'lineage', 'planeFrame', 'sectionByPlane', 'sections', 'sectionsToJson',
  'shapeInfo', 'shapeType', 'validateSolid', 'vertexCount', 'vertices', 'volume',
  'volumeCenterOfMass',
].sort()