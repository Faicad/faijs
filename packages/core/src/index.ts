/**
 * @faicad/faijs — Faicad CAD execution engine
 *
 * Public API umbrella entry. All exports are re-exports (no new signatures).
 * Organized by architecture layer (L0–L3); each layer consumes `export *` from
 * its sub-module index.ts, with explicit disambiguation for same-name types.
 */

// ── 共享面（env-agnostic：identity + runtime-state + lang/*）──
export * from './env-agnostic'

// ── 网格面契约（`cad_mesh` 的实现在 `@faicad/faijs-mesh`，core 只留值类型与协议）──
// 分面后 core 不得 import 任何网格实现（`mesh/**`、`sdf/**`、`manifold`）：三角产线
// 由 `@faicad/faijs-mesh` 装配并经 `HostPorts.meshNamespace` 注入为保留绑定 `cad_mesh`。
export { isMeshShape, assertMeshShape, toMeshShape } from './shape/mesh-shape'
export type { MeshShape, MeshTransform } from './shape/mesh-shape'
export {
  MESH_OP_META, hasMeshOp, meshOp, setMeshOpCtxProvider, getMeshOpCtx,
} from './cad-runtime/mesh-op-bridge'
export type { MeshOpMeta, MeshOpCtx } from './cad-runtime/mesh-op-bridge'
export { weldIndexedMesh } from './shape/weld-indexed'

// ── L1 BREP（ops + chain + utils + export）──
export * from './brep'
export { buildStlBufferFromMesh } from './brep/export/stl'
export { exportStepFromSolid, exportStepFromSolids } from './brep/export/step'
export type { StepExportEntry } from './brep/export/step'
export { exportAssemblyToStep } from './brep/export/xcaf-assembly-export'
export type { XcafAssemblyEntry, XcafAssemblyExportOptions } from './brep/export/xcaf-assembly-export'

// ── L1 Primitives ──
export * from './primitives'

// ── L1 Topology ──
export { TOPOLOGY_FACE_ID_NONE, buildFaceIdsForPart } from './topology/build-face-ids'
export {
  buildSelectorRuntime, buildSelectorRuntimeData, buildSelectorRuntimeMaps,
} from './topology/build-selector-runtime'
export { buildVertexAdjacency } from './topology/build-vertex-adjacency'
export type { SelectorRuntimeData } from './topology/build-selector-runtime'
export type {
  SelectorRuntime, SelectorBundle, SelectorManifest, SelectorBuffers,
  FaceRow, EdgeRow, Reference,
  BufferViewDescriptor, SelectorProxy, VertexAdjacency,
} from './topology/types'
export * from './topology/naming'
export type { EntityKind, EntityRef, EntityLocatorDTO, SelectorSpec } from './topology/entity/types'
export type { TopoErrorCode } from './topology/entity/errors'
export { entityRefOf, isEntityRef, sameEntityRef, resolveEntity } from './topology/entity'
export type { EvolutionEdge, KindEvolutionMap, ShapeLineage, ShapeEvolution } from './topology/evolution/types'
export { lineageOfShape, evolutionOf, EVOLUTION_CAPABILITY, hasEvolutionSupport } from './topology/evolution'

// ── L2 编排层 ──
// createRuntime auto-registers the built-in cad namespace (D1, facade-refactor
// 2026-10-08). Use createBareRuntime for a pure engine without cad.
export { CadRuntime, createRuntime, createBareRuntime, computeContentKey, AppendPrefixError } from './cad-runtime/runtime'
export { createPreviewExec } from './cad-runtime/preview-exec'
export type { PreviewExec } from './cad-runtime/preview-exec'
export type { ExecutionResult, ExecuteOptions, CheckResult, CheckError, CadRuntimeOptions, PartTopology, TopologySource } from './cad-runtime/runtime'
export type { OpTraceEvent, OpTraceRef } from './op-trace'
export type { RetessellateEntry, RetessellatePartResult, RetessellateHandlePartResult, RetessellatedHandleLeaf, TopologyStatusValue } from './cad-runtime/runtime'
export { isKernelMeshHandle } from './cad-runtime/kernel-mesh-handles'
export type { RenderMeshDescriptor } from './cad-runtime/kernel-mesh-handles'
export type {
  MeshBackendKind, KernelHandleKind, KernelHandle, MeshBufferKind, MeshBufferRef,
  MeshInfo, AssetSource, ImportSourceRef, ResolvedMeshDeflection, ModelPartInfo,
  ModelImportResult, JobKind, JobStatus, KernelMeshHandlePort,
  DisplayMeshMode, ModelImportFormat, MeshFaceRange, TopologyLayoutStatus, TopologyLayoutInfo,
  KernelMeshTopologyLayoutPort,
} from './cad-runtime/kernel-mesh-handles'
export {
  DisplayCrosswalk, resolveDisplayFaceHit,
  type DisplayFaceHit, type DisplayFaceHitResolution, type DisplayCrosswalkFace, type DisplayCrosswalkRow,
} from './topology/display-crosswalk'
export { setMeasureMode, getMeasureMode, type MeasureMode, type MeasureSpec, type ShapeMeasurement } from './runtime-state'
export { measureTerminals, formatMeasurementRoster } from './measurement/measure-roster'
export type { PartMeasurement, MeasurementSource } from './measurement/measure-roster'
export { COARSE_BBOX_RATIO, COARSE_FLOOR_MM, COARSE_CAP_MM } from './brep/effective-deflection'
export type { ResolvedTessellation } from './brep/effective-deflection'
export type { ExecutionStats, ExecutionPath, ExecutionFallbackReason } from './cad-runtime/execution-stats'
export type { ConsumeRuleMode, ConsumeViolation } from './cad-runtime/consume-rule'
export type {
  HostPorts, CsgBackend, SdfBackend, FontProvider, TextureSampler,
  AssetResolver, EventSink, HostEnv,
  MeshData, PlaneParams, SplitResult as CsgSplitResult,
  DovetailGrooveParams as PortDovetailGrooveParams,
  DowelSplitParams as PortDowelSplitParams,
  StraightTenonSplitParams as PortStraightTenonSplitParams,
  LibLoader, ProjectLoader,
} from './cad-runtime/ports'
// 两级声明契约（2026-10-14 §3.3）：库级定位属性（`faijs.lib`）+ 函数级实现事实
// （`fn.kernel`）。`LibLoader.libMetaFor` / `registerLib({ lib, peers })` 的声明形状。
export { LIB_ROLES, assertLibDecl, resolveFunctionKernel } from './cad-runtime/lib-decl'
export type {
  LibRole, LibDecl, LibMeta, LibKernel,
  LibFunctionView, LibDescription, LibCallableView, LibRejectedView, LibsUnderEngine,
} from './cad-runtime/lib-decl'

// ── OCCT Kernel ──
export {
  initOcctWasm, getOcctKernel, disposeOcctWasm, setOcctWasmInitFn,
  computeEffectiveDeflection, importStepToMesh, importBrepToMesh,
  meshesToStep, releaseShape,
  importAssemblyFromStep, releaseAssemblyTree, collectLeafParts,
} from './occt-kernel/occtKernel'
export type {
  WasmTessellatedMesh, WasmImportResult, AssemblyPartNode,
  MeshDeflectionOptions, ShapeHandle, OcctKernel,
  Mesh, EdgeData, SurfaceKind, CurveKind,
} from './occt-kernel/occtKernel'

// ── OCCT Mesh Reconstruct ──
export { reconstructSolidFromMesh, meshToAsciiStl, cadShapeIsValid, meshToStepBrep } from './occt-kernel/meshReconstruct'

// ── STEP 几何等价比对（buffer 级；文件路径适配只在 @faicad/faijs/node）──
export { compareStepBuffers, E_OCCT_NOT_INITIALIZED } from './step/step-compare'
export { formatCompareReport } from './step/step-compare-report'
export type {
  CompareOptions, MetricResult, StepCompareResult, StepSource, TopologyStats,
  BooleanDiffDiagnostics, BooleanDirectionDiagnostics, BooleanDiffGrade,
} from './step/step-compare'

// ── L2 截面线框 diff（buffer 级；同样环境无关，浏览器 worker 可用）──
export { diffStepSections } from './step/section-wireframe-diff'
export { formatSectionWireframeReport } from './step/section-wireframe-report'
export type {
  SectionPlaneSpec, SectionWireframeDiffOptions, StepSectionDiffResult,
} from './step/section-wireframe-diff'

// ── L3 拓扑差异定位（buffer 级）──
export { locateStepTopologyDiff } from './step/topology-diff'
export { formatTopologyDiffReport } from './step/topology-diff-report'
export type { TopologyLocateOptions, StepTopologyDiffResult } from './step/topology-diff'

// ── OCCT 高层导出（多实体、零 fuse） ──
export { exportStepFromSolidsHighLevel } from './occt-kernel/highLevelApi'

// ── OCCT Topology Extension ──
export { buildSelectorManifest, buildAssemblySelectorManifest, buildTopologyAdjacency } from './occt-kernel/topologyExt'
export type { SelectorManifestInput, PartTopologyInput, AssemblyTopologyResult, TopologyAdjacency } from './occt-kernel/topologyExt'

// ── BREP 引擎注册（宿主装配；引擎可切换——occt 只是默认实现） ──
export { registerOcctBrepEngine, OCCT_BREP_ENGINE_ID } from './brep/engine/adapters/occt'
export { registerBrepMockEngine, BREP_MOCK_ENGINE_ID, createBrepMockApi } from './brep/engine/adapters/brep-mock'
// brepkit 端侧 BREP 引擎（微信小程序等无 OCCT 环境）：由宿主注入 wasm init 并抢先注册，
// 使 ensureBrepChain 不回退 OCCT。setBrepkitWasmInitFn 注入自定义初始化（如 WXWebAssembly 实例化）。
export { registerBrepkitBrepEngine, BREPKIT_BREP_ENGINE_ID, ensureBrepkitDefaultEngine } from './brep/engine/adapters/brepkit'
export { setBrepkitWasmInitFn, initBrepkitWasm, isBrepkitInitialized } from './brepkit-kernel/brepkitWasm'
export type { BrepKitKernel } from './brepkit-kernel/brepkitWasm'
// brepkit 平台面（D3）：平台特定代码访问 brepkit 独有能力的唯一出口——与 occt 侧
// `getOcctKernel()` 对称。库代码 import 它即声明「这段代码只跑在 brepkit 引擎下」。
export { getBrepKitKernel } from './brepkit-kernel/brepkitKernel'
export {
  registerBrepEngine, getBrepEngine, getActiveBrepEngine, hasBrepEngine, getActiveBrepEngineId,
  registerMeshEngine, getMeshEngine, getActiveMeshEngine, getActiveMeshEngineId, freezeEngineRegistries,
  isMeshEngineRegistered,
} from './brep/engine/registry'
export type { BrepEngine, BrepEngineProvider, MeshEngine } from './brep/engine/registry'
export type { BrepEngineApi, OcctBrepEngineApi } from './brep/engine/primitives'
export type {
  BrepHandle, BrepMeshResult, BrepBoundingBox, BrepVec3, BrepEvolutionKind,
  BrepEvolutionData, BrepXcafDocument,
} from './brep/engine/types'

// ── BREP Topology ──
export { buildSolidTopologyRuntime } from './brep/brep-topology'
export type { SolidTopologyResult } from './brep/brep-topology'

// ── Font Registry (for browser host injection) ──
export { setFontLoader, getFontLoader, loadFont, ensureDefaultFont, ensureFont, getFont, clearFonts } from './brep/text/fontRegistry'
export type { FontLoader } from './brep/text/fontRegistry'

// ── L3 Browser Host ──
export { createBrowserPorts } from './browser-host'
export type { CreateBrowserPortsOptions } from './browser-host'
export { createBrowserLibLoader, DEFAULT_CDN_BASE } from './cad-runtime/browser-lib-loader'
export type {
  BrowserLibLoader, BrowserLibMeta, CreateBrowserLibLoaderOptions,
} from './cad-runtime/browser-lib-loader'
export { BrowserEventSink } from './browser-host/browser-event-sink'
export { BrowserFontProvider } from './browser-host/browser-font-provider'
export type { BrowserFontProviderOptions } from './browser-host/browser-font-provider'
export { FetchAssetResolver } from './browser-host/fetch-asset-resolver'
export type { FetchAssetResolverOptions } from './browser-host/fetch-asset-resolver'

// ── L3 API 面（api/ 层）──
export * from './api'
export { createApiNamespace } from './api/api-namespace'

// ── Units ──
export {
  MM, CM, M, MICRON, INCH, FOOT, YARD,
  DEGREE, RADIAN,
  SCRIPT_UNIT_NAMES,
  // 显式角度换算（脚本面全局）：角度基准是弧度，`DEGREE(x)` 返回弧度，
  // `toDegrees(x)` 产物仅用于显示/输出。
  toDegrees, toRadians, SCRIPT_ANGLE_CONVERSIONS, SCRIPT_ANGLE_UNITS,
  SCRIPT_LENGTH_UNITS,
  SCRIPT_UNIT_CTORS, scriptUnitCtorOf,
} from './units'
export type {
  DimName, DimDecl, DimSpec, BaseDimension, UnitName, ScriptAngleUnit,
  ScriptLengthUnit, ScriptLengthUnitName, ScriptUnitCtorDescriptor,
  AnglePair, AnglePairs, AnglePairStyle,
} from './units'

// ── 重名消歧：Vec3 双源（lang/types vs mesh/types），显式指定 lang 版 ──
export type { Vec3 } from './lang/types'
