/**
 * L3 API 面（api/）— faijs 库函数命名空间
 *
 * 导出全部官方库函数、Shape 构造器与 schema 表。
 * 库函数签名 = .faijs 源码里的调用形态（无隐式参数）；
 * 后端资源经 getBackends() 获取，保留声明经 keep() 表达。
 * 实现来源按 D11：mesh 侧复用 mesh/ 层，brep 侧复用既有 brep/ 层；
 * 缺失 brep 能力时经 D10 桥接调移植树 L2（见各 op 实现）。
 */

export { box, sphere, cylinder, cone, wedge } from './primitives'
// transform 家族（translate/scale）；旋转走 generated/topology 的 rotate，刚体放置走 place。
export { translate, scale } from './transform'
export { union, subtract, intersect, cut, fuse } from './boolean'
// ↑ fuse 是 union 的别名（brepjs 兼容名），2026-10-22 起不再来自 generated/script-face
//   （arg-spec 里 fuse 已转 skip，避免二元裸 kernel.fuse 与 variadic union 双实现漂移）。
export { chamfer } from './chamfer'
export { fillet } from './fillet'
export { shell, type ShellParams, type ShellJoinType } from './shell'
export { draft, type DraftParams } from './draft'
export { thicken } from './thicken'
export { defeature, reverseShape, unifySameDomain, sew, sewAndSolidify, removeHolesFromFace, type SewParams } from './feature-repair'
export { filletVariable } from './fillet-variable'
export { splitByPlane, type SplitByPlaneParams } from './split-by-plane'
export { sectionByPlane, type SectionByPlaneParams } from './section-by-plane'
export { screw } from './screw'
export { profile, buildProfileShape, assertProfileParams } from './profile'
export {
  curve2dToProfileSegs,
  curvesToProfileLoop,
  blueprintToProfileLoop,
  contourLoopToProfileLoop,
} from './contour-bridge'
export type { ProfileLineSeg, ProfileSeg, ProfileLoop, ProfileParams } from './profile'
export { sketchOnPlane, buildSketchOnPlaneWith } from './sketch-on-plane'
export { sketchOnFace, buildSketchOnFaceWith } from './sketch-on-face'
export { sketchOnSurface, buildSketchOnSurfaceWith } from './sketch-on-surface'
export { punchHole, buildPunchHole, punchSolidOf } from './punch-hole'
export type { SketchOnPlaneParams, PlaneSpec } from './sketch-on-plane'
export { wire } from './wire'
export { helix } from './helix'
export { split } from './split'
export { sweep, type SweepOptions } from './sweep'
export { sweepRaw, type SweepRawOptions, type SweepOrientation, type SweepGuideContact, type SweepLawKind } from './sweep-advanced'
export { loft, type LoftOptions } from './loft'
export { loftAdvanced, type LoftAdvancedOptions } from './loft-advanced'
// S3（occt-wasm op 接入）：点阵插值曲面 + 极点/节点精确 NURBS 曲面（平台 op kernel:'occt'）。
export { interpolateSurface, type SurfaceOptions, type InterpolateSurfaceOptions } from './surface'
export { nurbsSurface, segmentBSplineSurface, type NurbsSurfaceOptions } from './nurbs-surface'
// S3（occt-wasm op 接入）：2D 轮廓偏置 → 1D 轮廓（平台 op kernel: 'occt'）。
export { offset2d, type Offset2DOptions, type Offset2DJoinType } from './offset2d'
// S3（occt-wasm op 接入）：面集一次成型为实体（平台 op kernel: 'occt'）。
export { solidFromFaces, type SolidFromFacesParams } from './solid-from-faces'
// S3（occt-wasm op 接入）：无限半空间实体（平台 op kernel: 'occt'，作无界布尔工具）。
export { halfSpace, type HalfSpaceParams } from './half-space'
// S3（occt-wasm op 接入）：导出族——STL（中立，纯数据序列化）/ BREP 文本（平台 op kernel: 'occt'）。
export { exportStl, type ExportStlOptions } from './export-stl'
export { exportBrep } from './export-brep'
// S4（occt-wasm op 接入）：类型判定谓词族（平台 op kernel: 'occt'，布尔返回）。
// 仅平铺不与 ../shape 既有 TS 守卫同名者；`isCompound` 与 ../shape#isCompound 同名，
// 只在 cad 脚本面（api-namespace）暴露，避免本桶重复导出。
export { isEdge, isFace, isShell, isVertex, isWire, isCompSolid, isEqual } from './shape-type'
// S4 视图与导出族（平台 op kernel: 'occt'，字符串/Uint8Array 返回）：平铺到 TS 桶。
export { toSVG, toMultiviewSVG, toPNG, toMultiviewPNG } from './view-export'
// S4（occt-wasm op 接入）：曲线与草图构造族（平台 op kernel:'occt'，方案 §3.4.1）。
export {
  edge, circleArc, ellipseEdge, ellipseArc, tangentArc,
  approximateCurve, interpolateCurve,
  nurbsCurve, segmentCurve,
  curveDegreeElevate, curveKnotInsert, curveKnotRemove, curveIsPeriodic,
  type InterpolateCurveOptions, type NurbsCurveOptions,
} from './curve-sketch'
// S4（occt-wasm op 接入）：曲面与面构造族（平台 op kernel: 'occt'，方案 §3.4.2）。
export { faceOnSurface, nonPlanarFace, makeSolid, reverseSurfaceU, outerWire, fillSurface } from './surface-face'
export type { FaceOnSurfaceOptions, FaceOnSurfaceOrientation, FaceOnSurfacePcurveMode, FillSurfaceBoundaryInput, FillSurfaceBoundarySpec, FillSurfaceContinuity, FillSurfaceOptions } from './surface-face'
export { edgeOn, wireOn, faceOn } from './wire-on'
export type { EdgeOnOptions, EdgeOnPrecision, UvPoint } from './wire-on'
// S4（occt-wasm op 接入）：实体与偏置族剩余（平台 op kernel: 'occt'，方案 §3.4.4）。
// 2026-11-16：`pipe` 删除、`sweepAlong` 并入 `sweep`、`sweepAdvanced` 改名 `sweepRaw`。
export { draftPrism } from './solid-offset'
export { checkProfile, type CheckProfileResult, type CheckProfileOptions } from './profile-check'
export { checkSymmetry, type CheckSymmetryResult, type CheckSymmetryOptions } from './symmetry-check'
// S4（occt-wasm op 接入）：测量与查询族（平台 op kernel: 'occt'，方案 §3.4.6）。
export {
  containsPoint, distanceBetween, inertia, linearCenterOfMass,
  volumeCenterOfMass,
  shapeInfo, faceDetails, edgeDetails, pcurves,
  projectPointOnEdge, projectPointOnFace, classifyPointOnFace,
  uvFromPoint, vertexPosition, subShapeCount, iterShapes,
  liftCurve2d, commonCells,
  type SubShapeType, type ShapeInfoResult, type SurfaceTypeCounts, type FaceDetail,
  type FaceParams, type EdgeDetail, type EdgeCurveParams,
  type FaceDetailOptions, type EdgeDetailOptions, type SurfaceSamples, type EdgeSamples,
  type FaceUvDomain, type FacePcurves, type EdgePcurve, type PcurveData, type PcurveOptions,
  nativeToBspline,
  type TrimNurbsInput, type TrimNurbsResult, type RationalArcSpan, type Bspline2DResult,
} from './measure-query'
export {
  sectionProfile,
  type SectionProfilePlaneInput, type SectionProfileOptions, type SectionProfileIsland,
  type SectionProfileOpenChain, type SectionProfileResult,
} from './section-profile'
export {
  topologyGraph, topologyGraphFromHandle,
  type TopologyGraph, type TopologyGraphOptions, type TopologyEdgeUse, type TopologyWireRecord,
  type TopologyFaceRecord, type TopologyEdgeRecord, type TopologyVertexRecord,
  type TopologySolidRecord, type TopologyShellRecord, type TopologyAdjacencyRecord,
  type TopologyFacePcurves, type TopologyFacePcurvesItem,
} from './topology-graph'
export {
  subShapeExtents, subShapeVertices,
  type SubShapeKind, type SubShapeExtentsOptions, type SubShapeExtentItem, type SubShapeExtentsResult,
} from './subshape-extents'
export {
  approximateEdge, approximateFace,
  type AnalyticFitOptions, type EdgeAnalyticFit, type FaceAnalyticFit,
} from './analytic-fit'
// S4（occt-wasm op 接入）：通用布尔族（方案 §3.4.5）。`boolean` 是 cad 面的名字
// （`api-namespace.ts` 的键）；它此前在库里被整批平铺只是因为「导出面 ⊇ cad 面」
// 门禁——该门禁已删（§2.7 / DEC-7），且库作者侧全仓无人 `import { boolean }`
// （DEC-6），故库面只留自解释别名 `booleanOp`（指向同一 op）。
export {
  boolean as booleanOp,
  type BooleanKind, type BooleanKindInput, type BooleanOptions,
} from './boolean-op'
// S4（occt-wasm op 接入）：包围盒对齐族（方案 §3.4.9）。
export { alignTo, type AlignAxis, type AlignAnchor, type AlignAxisSpec, type AlignPlan } from './align'
// 应用变换（mesh 顶点烘焙）属于 mesh 面，不再出现在 cad 库面：它只改 `positions`
// 而不动 BREP 句柄，挂在 cad 面上会让「句柄 vs 三角载荷」失配。cad 侧请用
// `cad.place` / `translate` / `rotate` 等 op；mesh 侧由 `cad_mesh.translate|rotate` 承担。
// P2-f3：装配子层全量导出（solvePreview/entityFromGeometry 等经此到门面）。
// A/B 组 op（fai_* / group / assembly / copy / load / text / svgExtrude）现已
// 并入 core（core/src/extra）；装配**求解器**（solve/validate/joints/solvers）
// 仍是平台能力，留在此处。
export * from './assembly'
// ── H11：平台几何 op（方案 §4，替代 FCStd 迁移对编辑器 op 的借用）──
export { import_brep } from './import-brep'
export { import_step } from './import-step'
export { fromMesh } from './from-mesh'
export type { FromMeshOptions } from './from-mesh'
export { compound } from './compound-geom'
export { place } from './place'
export { faceNormal, bboxCenter, bboxMin, bboxMax } from './geom'
export { edgeN, faceN, vertexN } from './subshape'
export { asset } from './asset'
export { solid, isShape, isCompound } from '../shape'
export { compound as structCompound } from '../shape'
export type { ShapeSlot, SolidShape, CompoundShape, CurveShape, StdShape, ShapeKind } from '../shape'
export type { Shape } from '../shape/types'
// PBR 外观规格（设计文档 2026-10-05 v2 §4.1）：类型供宿主/第三方消费；
// 归一化/合并纯函数供编辑器映射（faijsAppearanceToHost）与导出复用。
export type { PbrAppearance, PbrColor, PbrAlphaMode, MaterialSpec, ShapeAppearanceMethods } from './appearance'
export { mergeAppearance, normalizeColor } from './appearance'
// Shape 几何方法面（链式建模默认化方案 §4，2026-12-06）：类型供宿主/第三方
// 消费；挂载由 solid() 内部统一调用（attachModelingMethods 不上库面）。
export type { ShapeModelingMethods } from './modeling-methods'
// 零件/文件级说明性元数据（设计文档 2026-10-05-meta）：类型供宿主/第三方消费；
// 合并纯函数供编辑器映射与导出复用。
export type { ShapeMeta, FileMeta, ShapeMetaMethods } from './meta'
export { mergeMeta } from './meta'
// PMI (Product Manufacturing Information)：类型供宿主/第三方消费（方案 2026-10-31-faijs-pmi-design.md）。
export type {
  PmiDimensionType, PmiDimension, PmiGdtType, PmiMaterialCondition,
  PmiProjectedToleranceZone, PmiCompositeSegment, PmiGdt, PmiDatumType,
  PmiDatumTargetParams, PmiDatum,
  PmiSurfaceProfile, PmiSurfaceTextureParameter, PmiSurfaceTextureLay,
  PmiGeneralSurfaceTexture, PmiLocalSurfaceTexture,
  PmiFeatureType, PmiFeatureDesignation,
  PmiLocalNote, PmiGeneralNoteLine, PmiGeneralNote,
  PmiItem, PmiItemKind, PmiSetMeta, PmiSet, PmiEntry,
  PmiThreadSpec, PmiPilotHole, PmiHoleAxis, PmiThreadHole,
} from './pmi/types'
export {
  dimension, gdt, datum,
  generalSurfaceTexture, localSurfaceTexture, featureDesignation,
  localNote, generalNote, threadHole,
} from './pmi/types'
export { attachPmiMethods, appendPmiItem, type ShapePmiMethods } from './pmi/methods'
export { pmiOf, addPmiItem, collectPmiOf, ownPmiOf, clearPmiOfPart, registerPmiParents, resetPmiRegistry } from './pmi/registry'
export {
  pmiItems, pmiOn, pmiDatums, pmiThreads, pmiGeneralNotes,
  pmiGeneralSurfaceTextures, pmiLocalSurfaceTextures,
} from './pmi/query'
export { formatThreadHole, formatThreadSpec } from './pmi/text'
export { formatGeneralNote, generalNoteLines } from './pmi/general-note'
export { normalizePmiKind, migratePmiItem, migratePmiSet } from './pmi/kind-alias'
export { explainSelector, type SelectorExplanation, type SelectedEntitySummary } from './explain-selector'
export {
  Selection,
  isSelection,
  selectionHandles,
  selectionFromOwner,
  selectFromSelection,
  explainSelectionObject,
  explainOwnerSelection,
  type ExplainField,
  type ExplainOptions,
  type SelectionStepExplanation,
} from './selection'
export { faces, edges, vertices, explainSelection } from './selection-shape'
export {
  selectionGeometry,
  type SelectionGeometryField,
  type SelectionGeometryItem,
  type SelectionGeometryOptions,
} from './selection-geometry'
export {
  face as selectFace,
  edge as selectEdgeEntity,
  vertex as selectVertex,
  select as selectEntities,
  sharedEdge,
  sharedEdges as sharedEntityEdges,
  created,
} from './entity'
export { entityRefOf, isEntityRef, sameEntityRef } from '../topology/entity/ref'
export { resolveEntity } from '../topology/entity'
export type { EntityRef, EntityLocatorDTO, SelectorSpec } from '../topology/entity/types'
export { faceFrame, planeFrame } from './plane-frame'
// P2：band 精确截面轮廓（section_profiles.py 的 faijs 版本）。
export { bandProfiles, formatBandProfilesSummary, sliceBandProfiles } from './band-profiles'
export type {
  BandAxis, BandLineSegment, BandArcSegment, BandOtherSegment, BandSeg,
  BandProfileIsland, BandCheck, BandProfileSet, BandProfilesOptions,
  BandProfilesSummaryOptions, BandProfilesSliceOptions, BandProfilesSlice,
} from './band-profiles'
// C2 (建模实测问题整改): structured op-level error with code/hint/docsRef.
export { FaijsError, faijsError } from './faijs-error'

// ── P23：脚本面 op 与库面导出面的边界（§2.7 / DEC-5、DEC-6、DEC-7）──
//
// ① 生成脚本面 op（与 api-namespace 的 cad 面同源：api/generated/script-face.ts）。
//    这批 op **不再**整批平铺进本桶：库面公开什么只看库的作者是否需要（DEC-6），
//    脚本 op 是 `.faijs` 的能力，库作者要的图形 / IO 函数走细粒度子路径
//    （docs/api-contract.zh.md:63、:70），「脚本面有」不构成「库面必须有」的理由。
//    因此这里只按名保留**有库作者消费者**的脚本面 op（经 @faicad/faijs/api 被
//    sheetmetal 等导入者）；其余留在 `cad.*` 脚本面与子路径，不经本聚合面。
export { isValid, rotate, applyMatrix } from './generated/script-face'
// P25: compat extrude/revolve (brep-only, face→prism / face→lathe) share one
// definition between the TS surface and the cad scripting surface. The fcstd
// codegen wires Pad/Pocket/Extrusion/Revolution through these (sketch face →
// cad.extrude / cad.revolve).
// extrude 是平台手写 op（承载 upTo；长度形态委托生成投影）——见 api/extrude.ts；
// revolve 仍直接取生成投影。
export { extrude } from './extrude'
export { revolve } from './generated/operations'
//
// ② 2026-09-25 core-decouple：brepjsCompat 命名空间与全部 op 投影随旧
//    子包删除（§5.5 第 3 条，裁决 9）。此处只平铺**无 op 语义**的组合器与纯工具
//    （Result / 向量 / 平面 / 错误 / 常量），它们为 core 内联实现（§5.2），
//    在两个面之间语义一致且无同名冲突。
export {
  ok, err, isOk, isErr, unwrap, unwrapOr,
  vecAdd, vecSub, vecScale, vecDot, vecCross, vecLength, vecNormalize,
  createPlane, createNamedPlane, resolvePlane,
  kernelError, validationError,
  DEG2RAD, RAD2DEG,
} from './geom-types'
export type {
  Result, Ok, Err,
  BrepError,
  Plane, PlaneName, PlaneInput,
  Vec3, PointInput,
} from './geom-types'
// ── 2026-09-25 core-decouple：旧库建造工厂（makeExternalGear /
//    makeInternalGear / makePlanetaryGear / thread）与其句柄类型
//    （Vertex/Edge/…/Shape3D/ValidSolid/Bounds3D/Gear*）随裁决 9 删除；
//    Result 组合器 map/andThen 为 core 内联（§5.2），保留平铺；
//    brepjsCompat 命名空间整体删除（§5.5 第 3 条）。
export { map, andThen } from './geom-types'
// ── 2026-09-25 core-decouple wrapup §2.2：sheetmetal 拓扑查询 / 构造 / 测量
//    出口（faijs 风格，裁决 3 补进公开导出）。isValid 不在此面——cad 脚本面
//    已有同语义出口（见 brep-topology.ts 头部注释）。同步测量（measureVolume
//    / measureArea / measureLength）为 api/generated/measurement.ts 第一方
//    同步版，一并平铺（cad 面的 volume/area/length 为 async 脚本面重命名）。
export * from './brep-topology'
// CadQuery 拓扑选择器子系统（独立物理边界，与 topo-resolve 隔离）：
// 等价搬运自 cq-compat，子路径直达 @faicad/faijs/api/cadquery-selectors。
export * from './cadquery-selectors'
export { measureVolume, measureArea, measureLength, measureVolumeProps, inspectMassProps } from './generated/measurement'
