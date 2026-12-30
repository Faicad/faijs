/**
 * env-agnostic.ts — environment-agnostic shared surface (weapp plan §9.1)
 *
 * One home for the exports that every host entry (index / browser / weapp)
 * must share: identity + runtime-state + lang/* text-layer tools. Umbrella
 * entries re-export this module instead of hand-listing the same symbols three
 * times — hand lists are how drift (and entry leaks) happened before.
 *
 * Constraint: NOTHING in this module's dependency graph may be
 * platform-specific. No node:*, no DOM, no three (the weapp main thread holds
 * its own three copy — a second copy via this entry is a hard failure), no
 * brepkit, no wasm loaders. Guarded by entry-boundary.test.ts.
 */

// ── identity：品牌类型 + 信任点（f0，零依赖）──
export type {
  FileId, InnerId, ScopedId, StmtId, PartName, GroupName,
  RefId, ReferenceId, SelectorKey, OccurrenceId, ShapeId,
  FaceId, EdgeId, NodeId, StatementId, FaceSelector,
} from './identity'
export {
  asFileId, asInnerId, asScopedId, asStmtId, asPartName, asGroupName,
  asRefId, asReferenceId, asSelectorKey, asOccurrenceId, asShapeId,
  asFaceId, asEdgeId, asNodeId,
  toScopedId, splitScopedId, isScopedId, toInnerId,
} from './identity'

// ── runtime-state：运行时状态锚点（零依赖层；引擎与库共享）──
export {
  configureBackends, getBackends, setCurrentStmt, getCurrentStmt,
  keep, keepHidden, getRuntimeState, nameOf, setName, setKeepSink,
  configureTessellation, getTessellation,
  setPendingAssemblyTransforms, takePendingAssemblyTransforms, assertContractVersion,
  setPendingDetectedUnit, takePendingDetectedUnits,
  CONTRACT_VERSION,
} from './runtime-state'
export type {
  Backends, FaijsRuntimeState, ShapeSlot, KeepSink,
  AssemblyTransform, LibFn, LibNamespace, ExecutionAnchor, DetectedUnits,
  TessellationDensity,
} from './runtime-state'

// ── units：脚本角度/长度构造器（env-agnostic 零依赖叶子）──────────────────────
// 2026-12-18: 角度默认弧度，提供 DEGREE(x) / RADIAN(x) 调用语法。
// 2026-12-30: 长度提供 MM(x) / INCH(x) 等调用语法（旧 x * MM 兼容保留）。
export { DEGREE, RADIAN, SCRIPT_ANGLE_UNITS, SCRIPT_LENGTH_UNITS } from './units'
export type { ScriptAngleUnit, ScriptLengthUnit } from './units'

// ── L0 lang/ 文本面（IR 是引擎内部实现细节，不导出；公开面只有代码文本工具与结果类型）──
export type {
  Vec3, JsonValue,
  TerminalShape, ParamDef,
} from './lang/types'
// 拓扑身份 provenance 类型（op 级命名 / 拓扑身份系统公开面）。
export type { Provenance, NewFaceRule } from './topology/naming/part-lineage'
export {
  derivePartName, getMaxModelNum,
} from './lang/allocate-id'
export type { DerivePartNameInput, DerivePartNameResult } from './lang/allocate-id'
// ── 代码文本工具已迁至宿主层（2026-10-17）──────────────────────────────────
// `fmtNum` / `formatCodeLine` / `fmtUnitNum` / `formatUnitLiteral` /
// `analyzeCode` / `codeToArgs` / `parseUnitLiteral` / `validateExpression` /
// `editArgSource` 原本在这里 re-export。它们全是**编辑器**能力（生成语句文本、
// 把文本读回参数、精确改写一个参数槽），唯一消费方是 3d_editor 的特征树与参数
// 面板；迁到 `@faicad/scene-kernel/feature-tree` 后本包不再导出，避免两份实现
// 各自演化（迁移期用 42 条对拍测试证明过逐字等价，A4 起由共享层的 golden 断言
// 接手）。
//
// `StatementSummary` **留在这里**：它是语句摘要的类型契约，faijs 运行时
// （`cad-runtime/live-shapes.ts`）以 `import type` 消费，搬走会形成 faijs → 宿主
// 的反向依赖。宿主侧从 `@faicad/scene-kernel/feature-tree` 取同名类型转发。
export type { StatementSummary } from './lang/statement-summary'
// MetadataExtractor — 无 IR 元数据提取器（UI 通道语义源；UiMetadata 全量）
export { extractMetadata } from './lang/metadata-extractor'
export type {
  UiMetadata, ArgSource, ParamEntry, ImportEntry, FunctionEntry, BlockEntry, KeepDeclaration,
  ExtractMetadataOptions, OpDimMap, OpDimDecl,
} from './lang/metadata-extractor'
// ExpandChains — 链式语句按需展开服务（UI 特征树显式调用；执行/登记管线不自动改写，
// 产物纪律见模块头：一个函数调用独立一行，仅 parser 知道，非语言准则）
export { expandChains, findStatementChains } from './lang/expand-chains'
export type { ExpandChainsResult, ExpandChainsOptions } from './lang/expand-chains'
// SecurityScanner — 静态安全门禁（纵深防御第一层）
export { scanSource, scanAst, assertSecure } from './lang/security-scanner'
export type {
  SecurityPolicy, SecurityRuleId, SecurityViolation,
  SecurityScanOptions, SecurityScanResult,
} from './lang/security-scanner'
// 参数表达式编辑（P0-C/P0-D）的校验层与槽改写函数同样已迁至宿主层（见上）。
// ── 表达式判定的共享零件（2026-10-17）───────────────────────────────────────
// 宿主的 feature-tree 层（3d_editor 的 @faicad/scene-kernel/feature-tree）在
// 「参数表达式编辑」里必须用**与执行侧同一份**结构白名单与引用收集：这几条判定
// 回答的是「这段脚本能不能跑」，不是「怎么显示」。复制一份到宿主会让
// 「能编辑」和「能执行」各自演化（历史事故：白名单漏了 Math，整个脚本进不去）。
// 因此把零件本身公开，而不是把实现搬走。
export { isSafeGlobalIdent, S4_SAFE_GLOBALS } from './lang/security-scanner'
export { isExprWhitelist, collectExprIdentifiers } from './lang/metadata-extractor'
export type { SymbolTable } from './lang/metadata-extractor'
export { ParseError } from './lang/parse-error'
export type { ParseErrorCode } from './lang/parse-error'
// HostArg — 宿主友好位置参数类型（IR 屏蔽层）
export type {
  HostArg, HostRef, HostVarRef, HostParamRef, HostCallRef, HostExprRef, HostRefKind,
} from './lang/host-arg'
export {
  isHostVarRef, isHostParamRef, isHostCallRef, isHostExprRef, isHostRef,
  hostArgToDisplay, hostArgToLiteral, HOST_REF_KINDS,
} from './lang/host-arg'

// ── mesh 工具面（环境无关）：折边法线数据版 ──
// weapp 方案 §9.1 第 4 项：GeometryBinding 下沉 scene-kernel 后，共享层需要的是
// 「positions / indices 进、法线 Float32Array 出」的版本，且模块链不得 import three
// （端侧只能有一份 0.162）。算法在 boolean/creased-normals.ts（零依赖移植 three 的
// toCreasedNormals）；three 版 deriveNormals（boolean/deriveNormals.ts）只是本数据版
// 的 BufferGeometry 薄适配，留在 browser/index 面供 web 场景使用。
export { deriveCreasedNormalsData } from './display/creased-normals'
export type { CreasedNormalsInput, CreasedNormalsResult } from './display/creased-normals'

// ── 显示几何（渲染就绪的非索引 positions + 法线）：法线的唯一来源 ──
// BREP / STEP 用 OCCT 节点法线，mesh 源（STL/3MF、网格布尔）用 60° 折痕；
// 宿主与三端壳只搬结果，缺法线报 no-normals，不在下游补算（2026-12-12 定论）。
export { displayGeometryOf } from './display/display-geometry'
export type { DisplayGeometry, DisplaySource } from './display/display-geometry'

// ── primitives 纯类型（零运行时依赖；primitive-emission 共享层消费）──
export type {
  PrimitiveType, PrimitiveParamsRecord, PrimitiveArgsRecord, PrimitiveMeta,
} from './primitives/types'

// ── STEP 文本解析（P 层：纯文本，无内核、无平台依赖）──
// 与 compareStepBuffers（K 层，需 OCCT）分开：本组必须能进小程序包。
export { parseStepText, parseStepBuffer, describeStepForAi, readStepUnits } from './step/parse-step-text'
export type {
  ParseStepTextOptions, DescribeStepOptions, StepTextModel, StepTextDescription, StepUnitRef,
} from './step/parse-step-text'
export { extractStepGeometry } from './step/extract-step-geometry'
export type { StepGeometryIndex, StepCurveInfo, StepFaceInfo } from './step/extract-step-geometry'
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
} from './step/step-geom'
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
} from './step/step-geom'
export { analyzeStepGeometry, formatAnalyzeGeometryReport } from './step/analyze-geometry'
export { applyStepWorldTransforms, computeStepWorldTransforms } from './step/step-world-transform'
export type { StepWorldMatrix, StepWorldTransformSet } from './step/step-world-transform'
// P2：band 精确截面轮廓（Python section_profiles.py 的 web/Node 同源实现）。
export { bandProfiles, formatBandProfilesSummary, sliceBandProfiles } from './api/band-profiles'
export type {
  BandAxis, BandProfileSet, BandProfilesOptions, BandProfilesSlice,
  BandProfilesSliceOptions, BandProfilesSummaryOptions, BandSeg,
} from './api/band-profiles'
export type {
  AnalyzeStepGeometryOptions,
  StepGeomEdgeCurveReport,
  StepGeomLoopReport,
  StepGeomFaceReport,
  StepGeomCylinderReport,
  StepGeomCircleEntry,
  StepGeomReport,
} from './step/analyze-geometry'
export { extractStepTrimmedCurves } from './step/trimmed-curves'
export type {
  TrimmedCurveLine,
  TrimmedCurveArc,
  TrimmedCurveEntry,
  TrimmedCurvesResult,
} from './step/trimmed-curves'
export { StepParseError, decodeStepString } from './step/p21-parser'
export type {
  StepValue, StepEntity, StepDiagnostic, StepHeader, P21ParseOptions, P21ParseResult,
} from './step/p21-parser'

// ── 测量（跨宿主口径，设计 2026-12-13 §6.3）──
// 只有“测量模式 + 结果类型”进共享面：宿主（浏览器/小程序 worker）在执行前
// `setMeasureMode('all')`，执行后读 `ShapeMeasurement`。名册 `measureTerminals`
// 要问内核（BrepEngineApi），只从 index.ts 与 /node 导出，不进这里。
export { setMeasureMode, getMeasureMode } from './runtime-state'
export type { MeasureMode, MeasureSpec, ShapeMeasurement } from './runtime-state'
