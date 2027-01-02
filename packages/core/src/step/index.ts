/**
 * `@faicad/faijs/step` — STEP text parsing and buffer-level geometry comparison.
 *
 * Two layers live here:
 * - P (pure data): P21 text parsing and geometry extraction — no kernel, usable
 *   in any JS realm.
 * - K (kernel-dependent, environment-agnostic): `compareStepBuffers` needs an
 *   initialized OCCT kernel but takes bytes only, so browser workers and Node
 *   share one implementation. Node path handling stays in `@faicad/faijs/node`.
 */

export type {
  CompareOptions,
  MetricResult,
  StepCompareResult,
  StepSource,
  TopologyStats,
  SolidPairDetail,
  FirstSolidDifference,
  ResidualStepSide,
  ResidualStepsReport,
  TopologyShapeMatchResult,
  TopologyStructureFingerprint,
} from './step-compare'
export { compareStepBuffers, E_OCCT_NOT_INITIALIZED } from './step-compare'
export { formatCompareReport } from './step-compare-report'

// L2 验收证据层：截面线框 diff（raw 内核，buffer 级）
export { diffStepSections, DEFAULT_SECTION_WIREFRAME_OPTIONS, sectionElementDistance } from './section-wireframe-diff'
export type {
  SectionPlaneSpec,
  SectionWireframeDiffOptions,
  SectionElement,
  SectionPair,
  SectionParamDifference,
  SectionUnpaired,
  PlaneSectionDiff,
  StepSectionDiffResult,
} from './section-wireframe-diff'
export { formatSectionWireframeReport } from './section-wireframe-report'

// L3 差异定位层：拓扑未配对元素清单（raw 内核，buffer 级）
export { locateStepTopologyDiff, DEFAULT_TOPOLOGY_LOCATE_TOLERANCE } from './topology-diff'
export type {
  TopologyLocateOptions,
  UnpairedEdgeCategory,
  UnpairedVertexCategory,
  UnpairedEdge,
  UnpairedVertex,
  StepTopologyDiffResult,
} from './topology-diff'
export { formatTopologyDiffReport } from './topology-diff-report'

// P 层：纯文本解析（无内核、无平台依赖）
export { parseStepText, parseStepBuffer, describeStepForAi, readStepUnits } from './parse-step-text'
export type {
  ParseStepTextOptions, DescribeStepOptions, StepTextModel, StepTextDescription, StepUnitRef,
} from './parse-step-text'
export { extractStepGeometry } from './extract-step-geometry'
export type { StepGeometryIndex, StepCurveInfo, StepFaceInfo } from './extract-step-geometry'
export {
  STEP_AXES,
  stepModelOf,
  stepRefsOf,
  stepNumbersOf,
  buildStepGeomIndex,
  stepBasisInPlane,
  stepFacePlane,
  stepFaceSign,
  stepSurfaceInfo,
  stepEdgePoly,
  stepChainLoop,
  stepPolyArea2,
  stepCapFaces,
  stepCylinderRadii,
  summarizeStepGeometry,
} from './step-geom'
export type {
  StepVec3,
  StepVec2,
  StepGeometryInput,
  StepAxis,
  StepAxisPlacementRefs,
  StepGeomCurveEntry,
  StepGeomSurfaceEntry,
  StepGeomFaceEntry,
  StepGeomIndex,
  StepFacePlane,
  StepSurfaceReport,
  StepCapFace,
  StepGeomSummary,
} from './step-geom'
export { analyzeStepGeometry, formatAnalyzeGeometryReport } from './analyze-geometry'
export { applyStepWorldTransforms, computeStepWorldTransforms } from './step-world-transform'
export type { StepWorldMatrix, StepWorldTransformSet } from './step-world-transform'
export type {
  AnalyzeStepGeometryOptions,
  StepGeomEdgeCurveReport,
  StepGeomLoopReport,
  StepGeomFaceReport,
  StepGeomCylinderReport,
  StepGeomCircleEntry,
  StepGeomReport,
} from './analyze-geometry'
export { extractStepTrimmedCurves } from './trimmed-curves'
export type {
  TrimmedCurveLine,
  TrimmedCurveArc,
  TrimmedCurveEntry,
  TrimmedCurvesResult,
} from './trimmed-curves'
export { StepParseError, decodeStepString } from './p21-parser'
export type { StepValue, StepEntity, StepDiagnostic, StepHeader, P21ParseOptions, P21ParseResult } from './p21-parser'
