/**
 * api-namespace — the complete cad namespace (platform + sketch + extra).
 *
 * Assembles the full `cad` namespace: platform ops + sketch op + editor ops.
 * This namespace is registered by `createRuntime` as the `cad` default library;
 * `cad` is a reserved binding name — hosts cannot override it.
 *
 * 2026-10-13 merge: sketch and faijs-extra were absorbed into core. Their ops
 * are now listed explicitly in the return literal below (not merged by the
 * host). The `cad` binding is reserved (see runtime.ts reserved-binding guard).
 *
 * K5 (引擎零函数知识) compliance: parser/compile/runtime does not branch on
 * function names — all op metadata is carried by defineOp (uniform data).
 * Builtin cad data going through registerLib with the same path as third-party
 * libs does not violate K5.
 *
 * IMPORTANT: gen-symbol-table.ts only discovers ShorthandPropertyAssignment
 * and PropertyAssignment in this literal — it does NOT discover SpreadAssignment.
 * Never use `...spread` for ops that must appear in the symbol table.
 */

import { box, sphere, cylinder, cone, wedge } from './primitives'
import { translate, scale } from './transform'
// cad.extrude 是平台手写 op（承载 upTo；长度形态委托 generated/operations 的投影），
// 见 api/extrude.ts 的分层说明——up-to 不落在 fai_extrude（后者已随扩展库迁出）。
import { extrude } from './extrude'
import { screw } from './screw'
import { profile } from './profile'
import { sketchOnPlane } from './sketch-on-plane'
import { sketchOnFace } from './sketch-on-face'
import { sketchOnSurface } from './sketch-on-surface'
import { punchHole } from './punch-hole'
import { wire } from './wire'
import { wireFromEdges } from './wire-from-edges'
// 2026-11-14（I1）：产物体检。返回纯数据报告（非 Shape），故是普通函数形态。
// 判据与布尔操作数校验共用 internal/mesh-closure。
import { validateSolid } from './validate-solid'
import { evolution } from './evolution'
import { setUnits } from './set-units'
import { segLine, slotSegments } from './profile-segments'
import { faceFrame, planeFrame } from './plane-frame'
// 2026-12-15：截面数据契约（方案 docs/plans/2026-12-15-section-set-api.md）。
// 四个都是普通函数形态——`SECTIONS` 返回纯数据、`profileFromRings` 返回 Shape[]、
// `compareSections` 返回报告、`sectionsToJson` 返回字符串，`defineOp` 的 brep 包装
// 会把返回值一律收养为单个 Shape，装不下这些形态。
import { sections } from './sections/sections'
import { profileFromRings } from './sections/profile-from-rings'
import { sectionsToJson } from './sections/sections-to-json'
import { compareSections } from './sections/compare'
import { bandProfiles, formatBandProfilesSummary, sliceBandProfiles } from './band-profiles'
import { faceFromWire } from './face-from-wire'
import { helix } from './helix'
import { interpolateSurface } from './surface'
import { nurbsSurface, segmentBSplineSurface } from './nurbs-surface'
import { offset2d } from './offset2d'
import { solidFromFaces } from './solid-from-faces'
import { halfSpace } from './half-space'
import { exportStl } from './export-stl'
import { exportBrep } from './export-brep'
// 2026-10-08（方案 §2.6 / DEC-3）：脚本面 step / 3mf 出口。两者都是薄壳：宿主门
// （引擎通道无门禁——库面按当前引擎分派，见 export-step.ts）之后把入参转成 ExportEntry[]，
// 序列化一律交库面 exportModelSync（单一真源），故与库面逐字节同源。只进脚本面
// （本字面量 + check() 符号表），**不平铺 api/index.ts**（§2.7 / DEC-6）。
import { exportStep, exportStepInfo } from './export-step'
import { export3mf } from './export-3mf'
// S4（occt-wasm op 接入）：类型判定谓词族（平台 op kernel: 'occt'，普通函数形态）。
// 直调 occt 原生 isEdge/isFace/isShell/isVertex/isWire/isCompound/isCompSolid/isEqual
// （不在 L1 契约，方案 §3.4.6 校正注）；布尔返回，走 export-brep 同口径。
import {
  isEdge, isFace, isShell, isVertex, isWire, isCompound, isCompSolid, isEqual,
} from './shape-type'
// S4（occt-wasm op 接入）：视图与导出族（平台 op kernel: 'occt'，普通函数形态）。
// 直调 occt 原生 toSVG/toMultiviewSVG/toPNG/toMultiviewPNG（不在 L1 契约，方案 §3.4.7 校正注）；
// 字符串/Uint8Array 返回，走 export-brep / shape-type 同口径。
import { toSVG, toMultiviewSVG, toPNG, toMultiviewPNG } from './view-export'
// S4（occt-wasm op 接入）：曲线与草图构造族（平台 op kernel: 'occt'，方案 §3.4.1）。
// 直调 occt 原生 makeEdge/makeCircleArc/makeEllipseEdge/makeEllipseArc/makeTangentArc/
// approximatePoints/interpolatePointsWithTangents/curveDegreeElevate/curveKnotInsert/
// curveKnotRemove/curveIsPeriodic（不在 L1 契约）；curveIsPeriodic 布尔返回，普通函数。
import {
  circleArc, ellipseEdge, ellipseArc, tangentArc,
  approximateCurve, interpolateCurve,
  nurbsCurve, segmentCurve,
  curveDegreeElevate, curveKnotInsert, curveKnotRemove, curveIsPeriodic,
} from './curve-sketch'
// S4（occt-wasm op 接入）：曲面与面构造族（平台 op kernel: 'occt'，方案 §3.4.2）。
// 直调 occt 原生 makeFaceOnSurface/makeNonPlanarFace/makeSolid/reverseSurfaceU/outerWire
// （不在 L1 契约；bsplineSurface 已由 S3 的 interpolateSurface op 覆盖）。
import { faceOnSurface, nonPlanarFace, makeSolid, reverseSurfaceU, outerWire, fillSurface } from './surface-face'
import { edgeOn, wireOn, faceOn } from './wire-on'
// S4（occt-wasm op 接入）：实体与偏置族剩余（平台 op kernel: 'occt'，方案 §3.4.4）。
// 直调 occt 原生 draftPrism（不在 L1 契约；offsetWire2D/buildSolidFromFaces/
// halfSpace 已由 S3 落地）。2026-11-16：`pipe` 已删除（其定义域是 sweep 的 single
// 策略）、`sweepAlong` 并入 `sweep`。
import { draftPrism } from './solid-offset'
// S4（occt-wasm op 接入）：测量与查询族（平台 op kernel: 'occt'，方案 §3.4.6）。
// 13 个原生方法不在 L1 契约：containsPoint/distanceBetween/getInertia/
// getLinearCenterOfMass/projectPointOnEdge/projectPointOnFace/classifyPointOnFace/
// uvFromPoint/vertexPosition/subShapeCount/iterShapes 返回非 Shape，
// 走 export-brep / shape-type 同口径的普通函数；liftCurve2d / commonCells
// 返回 Shape，走 defineOp。
import {
  containsPoint, distanceBetween, inertia, linearCenterOfMass,
  volumeCenterOfMass,
  shapeInfo, faceDetails, edgeDetails, pcurves,
  nativeToBspline,
  projectPointOnEdge, projectPointOnFace, classifyPointOnFace,
  uvFromPoint, vertexPosition, subShapeCount, iterShapes,
  liftCurve2d, commonCells,
} from './measure-query'
import { subShapeExtents, subShapeVertices } from './subshape-extents'
import { topologyGraph } from './topology-graph'
import { sectionProfile } from './section-profile'
import { approximateEdge, approximateFace } from './analytic-fit'
// S4（occt-wasm op 接入）：通用布尔族（平台 op kernel: 'occt'，方案 §3.4.5）——
// 原生 booleanOp：带 glue/fuzzy/simplify 选项的通用形态，不在 L1 契约。
import { boolean as booleanWithOptions } from './boolean-op'
// S4（occt-wasm op 接入）：包围盒对齐族（平台 op kernel: 'occt'，方案 §3.4.9）——
// 原生 alignX/alignY/alignZ 三轴并为一个脚本符号 alignTo。
import { alignTo } from './align'
import { union, subtract, intersect, cut, fuse, setBooleanOperandValidation } from './boolean'
import { split } from './split'
import { sweep } from './sweep'
import { sweepRaw } from './sweep-advanced'
import { loft } from './loft'
import { loftAdvanced } from './loft-advanced'
import { linearPattern } from './pattern'
// 统一规则入口（方案 2026-12-15-script-facility-extension §4.6）：与草图 `pattern` /
// `fai.repeated` 同一套规则对象，内部只翻译参数后交给既有 pattern op。
import { pattern as patternRule } from './pattern-object'
import { circularPattern, gridPattern, rectangularPattern, mirrorJoin, mirror, clone } from './replicate'
import { chamfer } from './chamfer'
import { fillet } from './fillet'
import { shell } from './shell'
// Shape 几何方法面的求值边（链式建模默认化方案 §4）：modeling-methods 自注册
// 进 shape 侧的注册槽（modeling-attach）。cad 命名空间构建先于任何 op 执行，
// 保证 solid() 首次产出前 attacher 已注册。见 api/modeling-attach.ts 文件头。
import './modeling-methods'
import { draft } from './draft'
import { thicken } from './thicken'
import { defeature, reverseShape, unifySameDomain, sew, sewAndSolidify, removeHolesFromFace } from './feature-repair'
import { filletVariable } from './fillet-variable'
import { splitByPlane } from './split-by-plane'
import { sectionByPlane } from './section-by-plane'
import { faceNormal, bboxCenter, bboxMin, bboxMax } from './geom'
import { jointTrajectory, inverseKinematics, mechanismDOF } from './assembly'
import { asset } from './asset'
import { import_brep } from './import-brep'
import { import_step } from './import-step'
import { fromMesh } from './from-mesh'
import { compound as geometricCompound } from './compound-geom'
import { place } from './place'
import { scriptFaceOps } from './generated/script-face'
import { revolve } from './revolve'
import { CONTRACT_VERSION } from '../runtime-state'
import { dualOpMetaOf } from '../define-op'
import { registerOpPublicName, traceQuery } from '../op-trace'
import type { LibNamespace } from '../runtime-state'
// Merged sketch + extra ops (2026-10-13): sketch and faijs-extra were absorbed
// into core. These ops are now part of the cad namespace directly, not
// assembled by the host. Do NOT use spread — list each op explicitly so
// gen-symbol-table can discover them (it ignores SpreadAssignment).
import { createSketch, sketch } from '../sketch/op'
// 链式草图 builder 的入口（P2）：`let sk = cad.beginSketch({plane:'XY'})` → 图元 → `.build()`
import { beginSketch } from './sketch-builder'
import { fai_drill } from '../extra/ops/fai_drill'
import { fai_drill_tapper } from '../extra/ops/fai_drill_tapper'
import { fai_extrude } from '../extra/ops/fai_extrude'
import { fai_split } from '../extra/ops/fai_split'
import { group, assembly } from '../extra/ops/compound'
import { copy } from '../extra/ops/copy'
import { load } from '../extra/ops/load'
import { text } from '../extra/ops/text'
import { svgExtrude } from '../extra/ops/svg-extrude'
import { dxfExtrude } from '../extra/ops/dxf-extrude'
// PMI 查询函数（普通函数，非 op；方案 2026-10-31-faijs-pmi-design.md §3.3）
import {
  pmiItems, pmiOn, pmiDatums, pmiThreads, pmiGeneralNotes,
  pmiGeneralSurfaceTextures, pmiLocalSurfaceTextures,
} from './pmi/query'
// PMI 显示文本（螺纹孔：底孔 + 螺纹一体呈现；方案 2026-10-31-pmi-thread §3.2）
import { formatThreadHole } from './pmi/text'
// PMI 显示文本（通用注释：编号条目块或单条无编号要求；同方案 §7）
import { formatGeneralNote } from './pmi/general-note'
// 语义选择器求值诊断（普通查询函数，非 op）
import { explainSelector } from './explain-selector'
import { faces, edges, vertices, explainSelection } from './selection-shape'
import { selectionGeometry } from './selection-geometry'
import { face as selectFaceEntity, edgeEntityOrCurve, vertex as selectVertexEntity, select as selectEntities, sharedEdge, sharedEdges, created } from './entity'
import { checkProfile } from './profile-check'
import { checkSymmetry } from './symmetry-check'
import { booleanDiagnose } from './boolean-diagnose'
import { stepPlacements } from './step-placements'

/**
 * Assemble api functions into the cad namespace.
 *
 * P23（§4.2 ②，B1）：cad 面 = faijs 特有 dual op（下方字面量）+
 * 生成脚本面 op（`scriptFaceOps`——`api/generated/script-face.ts` 按 arg-spec
 * 的 `scriptFace: true` 条目生成，`defineOp({ brep: __own_* })` 直连的
 * brep-only 语句级 op）。`check()` 符号表（`gen-symbol-table.ts`）取自同一份清单。
 * 2026-10-08（§2.7 / DEC-6、DEC-7）：本命名空间**不再**要求被 `api/index.ts`
 * 平铺——库面只保留有库作者消费者的名字，其余脚本 op 只走 `cad.*` 与子路径。
 *
 * @returns the assembled LibNamespace ready for runtime injection.
 */
/**
 * Assemble the canonical cad API namespace (generated docs list only the formal API).
 * @returns The canonical cad API namespace.
 */
export function createApiNamespace(): LibNamespace {
  // D-4 strict assembly check: the cad namespace now exports dual-op functions
  // (defineOp), so registerLib requires a matching contractVersion. Cast is
  // needed because LibNamespace is an index-signature type.
  const ns = {
    contractVersion: CONTRACT_VERSION,
    box, sphere, cylinder, cone, wedge,
    screw, profile, sketchOnPlane, sketchOnFace, sketchOnSurface, punchHole, wire, wireFromEdges, faceFromWire, helix,
    validateSolid,
    checkShape: validateSolid, // 兼容别名：静态声明，同名冲突编译期报错；不进入生成文档
    evolution,
    created,
    setUnits,
    // Pure-data profile segment builders (no kernel handles; safe in helpers / .map).
    segLine, slotSegments,
    // 截面数据契约（2026-12-15）：sections 与 cad_mesh.sections 同名同参同产物。
    sections, profileFromRings, sectionsToJson, compareSections,
    // P2：band 精确截面轮廓（section_profiles.py 的 web/Node 同源实现）。
    bandProfiles, sliceBandProfiles, formatBandProfilesSummary,
    // D1 选项 C：四个 transform op 全留核心（translate 小程序端在用，同族不拆散）。
    translate, scale,
    chamfer, fillet,
    // Phase 5：按面/边选的特征族 + 修复薄包装（shell/draft 中立；thicken 平台 occt）。
    shell, draft, thicken, filletVariable, splitByPlane, sectionByPlane,
    defeature, reverseShape, unifySameDomain, sew, sewAndSolidify, removeHolesFromFace,
    union, subtract, intersect,
    extrude, revolve,
    // Phase 4：手写扫掠 / 放样。**sweep 是唯一公开扫掠入口**（三引擎，按引擎能力
    // 分级：occt 与 smlib 均为全策略（见 api/sweep.ts 能力表）。内核控制面
    // （transition/auxSpine/support/law/…）留在 sweepRaw 逃生口（occt only）；
    // loftAdvanced 同理（startPoint/tolerance）。
    // arg-spec 里 sweep 保留 brep-op（引擎记录）/ loft 为 skip，两者均不投脚本面，
    // 所以这里不是 override 而是唯一实现（同 extrude / revolve 口径）。
    sweep, sweepRaw, loft, loftAdvanced,
    // S3（occt-wasm op 接入）：点阵 → 插值 B 样条面 / 极点+节点精确 NURBS 面；kernel:'occt'。
    interpolateSurface, nurbsSurface, segmentBSplineSurface,
    // S3（occt-wasm op 接入）：2D 轮廓偏置（平台 op kernel: 'occt'，原生 offsetWire2D）。
    offset2d,
    // S3（occt-wasm op 接入）：面集一次成型为实体（平台 op kernel: 'occt'，原生 buildSolidFromFaces）。
    solidFromFaces,
    // S3（occt-wasm op 接入）：无限半空间实体（平台 op kernel: 'occt'，原生 halfSpace；
    // 无界布尔工具的来源，产物 mesh 为空——单独渲染无意义，只作 cut/common/split 的工具位）。
    halfSpace,
    // S3（occt-wasm op 接入）：导出族。exportStl 中立（只序列化 Shape 自带三角载荷，
    // 无内核调用）；exportBrep 平台（原生 toBREP，L1 只有 fromBREP 导入侧）。
    exportStl,
    exportBrep,
    // 方案 §2.6：step（occt 必需——装配层级走 XCAF）/ 3mf（引擎中立，纯 XML + ZIP）。
    exportStep,
    exportStepInfo,
    export3mf,
    // S4（occt-wasm op 接入）：类型判定谓词族（平台 op kernel: 'occt'，布尔返回）。
    isEdge, isFace, isShell, isVertex, isWire, isCompound, isCompSolid, isEqual,
    // S4（occt-wasm op 接入）：视图与导出族（平台 op kernel: 'occt'，字符串/Uint8Array 返回）。
    toSVG, toMultiviewSVG, toPNG, toMultiviewPNG,
    // S4（occt-wasm op 接入）：曲线与草图构造族（平台 op kernel:'occt'，方案 §3.4.1）。
    circleArc, ellipseEdge, ellipseArc, tangentArc,
    approximateCurve, interpolateCurve,
    nurbsCurve, segmentCurve,
    curveDegreeElevate, curveKnotInsert, curveKnotRemove, curveIsPeriodic,
    // S4（occt-wasm op 接入）：曲面与面构造族（平台 op kernel: 'occt'，方案 §3.4.2）。
    faceOnSurface, nonPlanarFace, makeSolid, reverseSurfaceU, outerWire, fillSurface,
    edgeOn, wireOn, faceOn,
    // S4（occt-wasm op 接入）：实体与偏置族剩余（平台 op kernel: 'occt'，方案 §3.4.4）。
    draftPrism,
    // S4（occt-wasm op 接入）：测量与查询族（平台 op kernel: 'occt'，方案 §3.4.6）。
    containsPoint, isInside: containsPoint, distanceBetween, inertia, linearCenterOfMass,
    volumeCenterOfMass,
    shapeInfo, faceDetails, edgeDetails, pcurves,
    nativeToBspline,
    subShapeExtents, subShapeVertices,
    topologyGraph,
    sectionProfile,
    approximateEdge, approximateFace,
    projectPointOnEdge, projectPointOnFace, classifyPointOnFace,
    uvFromPoint, vertexPosition, subShapeCount, iterShapes,
    liftCurve2d, commonCells,
    // S4（occt-wasm op 接入）：通用布尔族 booleanOp（方案 §3.4.5）+ 包围盒对齐族
    // alignX/Y/Z → alignTo（方案 §3.4.9），平台 op kernel: 'occt'。
    boolean: booleanWithOptions,
    alignTo,
    faceNormal, bboxCenter, bboxMin, bboxMax,
    jointTrajectory, inverseKinematics, mechanismDOF,
    asset,
    // 平台几何 op（H11，方案 §4）：FCStd 迁移自此不再借用编辑器 op
    // （group/translate）；这几个与 ../3d_editor 无关系。
    import_brep,
    import_step,
    importStep: import_step,
    // 网格 → 实体（方案 2026-12-15-api-split-brep-mesh §6.2）：产出 Shape，故住 cad。
    fromMesh,
    compound: geometricCompound,
    place,
    // Merged sketch + extra ops (2026-10-13): these 10 ops were previously
    // assembled by the host via merge*Namespace + register*Symbols.
    // They are now part of the built-in cad namespace directly.
    createSketch,
    sketch, // legacy alias — same callable body (see SKETCH_OP_ALIASES)
    beginSketch,
    fai_drill,
    fai_drill_tapper,
    fai_extrude,
    fai_split,
    group,
    assembly,
    copy,
    load,
    text,
    svgExtrude,
    dxfExtrude,
    ...scriptFaceOps,
    // 兼容别名（brepjs 名字）：与手写实现同一函数对象，不是第二份实现。
    //   cut  = subtract（曾以手写 override 覆盖生成的 compatOp；2026-10-22 改为别名）
    //   fuse = union   （曾是 generated/topology.ts 的二元裸 kernel.fuse；arg-spec 已转 skip）
    // spread 在 scriptFaceOps 之后，确保这两个名字指向手写实现。
    cut,
    fuse,
    // Phase 3: override generated split / linearPattern (compatOp, no roleTable
    // propagation) with handwritten versions that build replica[k] / splinter(#j)
    // role tables (L3 / L4 抗重放词汇). Spread after scriptFaceOps so they win.
    split,
    linearPattern,
    // 覆盖生成版：4 个多副本 pattern 提拔手写（keep + replica[*] 角色表）；
    // 2 个单副本（mirror/clone）加 keep 薄 override。transformCopy 不再是脚本面
    // op（arg-spec skip：ComposedTransform 在 .faijs 不可构造），仅保留 TS 库导出。
    // Spread after scriptFaceOps so they win.
    circularPattern,
    gridPattern,
    rectangularPattern,
    // 统一规则入口（普通 async 函数）：规则对象与草图 pattern 同名同义，内部委托上面
    // 三个 op（融合/keep/roleTable 都不复制）。
    pattern: patternRule,
    mirrorJoin,
    mirror,
    clone,
    // 脚本级执行链偏好（2026-10-22）：普通库函数，非 defineOp——无几何输入/产物，
    // 语句值 undefined。gen-symbol-table 按本清单收录（lang/symbol-table 注释）。
    // OpenSCAD 语义开关（2026-10-28）：普通库函数，非 defineOp——无几何输入/产物，
    // 语句值 undefined。默认关闭；仅 OpenSCAD 翻译产物在文件头开启。
    setBooleanOperandValidation,
    // PMI 查询函数（普通函数，非 op；不进 defineOp/arg-schema）。
    pmiItems,
    pmiOn,
    pmiDatums,
    pmiThreads,
    pmiGeneralNotes,
    pmiGeneralSurfaceTextures,
    pmiLocalSurfaceTextures,
    // PMI 显示文本（普通函数，非 op）：螺纹孔底孔 + 螺纹一体呈现。
    formatThreadHole,
    // PMI 显示文本（普通函数，非 op）：通用注释（整张图 / 整个零件适用）。
    formatGeneralNote,
    // CadQuery 选择器求值诊断（普通查询函数，非 op）：同源求值并返回过滤/聚类明细。
    explainSelector,
    // 通用链式选择（普通查询函数，非 op）：shape.faces(sel).edges(sel) 的函数式等价入口。
    faces,
    edges,
    vertices,
    explainSelection,
    selectionGeometry,
    // 当前态实体引用与拓扑关系（普通查询函数，非 op）；edge 键替代原曲线 edge 槽位并由分派器兼容曲线调用。
    face: selectFaceEntity,
    edge: edgeEntityOrCurve,
    vertex: selectVertexEntity,
    select: selectEntities,
    sharedEdge,
    sharedEdges,
    // WP-06/08 只读诊断查询。
    checkProfile,
    checkSymmetry,
    booleanDiagnose,
    stepPlacements,
    // 纯数据草图坐标系（普通函数，非 op）。
    faceFrame,
    planeFrame,
  } as unknown as LibNamespace
  // M1 op trace: register each op's public namespace name (first name wins, so
  // canonical names like `subtract`/`union` precede aliases `cut`/`fuse`).
  for (const [name, value] of Object.entries(ns)) {
    if (typeof value === 'function' && dualOpMetaOf(value) !== undefined) registerOpPublicName(value, name)
  }
  // D4 read-only trace: plain query functions (not defineOp) emit a `query`
  // event with their evaluated arguments and return value. Wrapped once at
  // namespace assembly; return value/identity semantics are preserved.
  const QUERY_TRACE_NAMES = new Set([
    'bboxMin', 'bboxMax', 'bboxCenter', 'bounds3D',
    'volume', 'area', 'length', 'centerOfMass',
    'volumeCenterOfMass', 'linearCenterOfMass',
    'faceNormal', 'faceCount', 'edgeCount', 'vertexCount',
    'isSolid', 'shapeType', 'sections',
    'faceDetails', 'edgeDetails', 'shapeInfo', 'pcurves',
    'subShapeExtents', 'subShapeVertices', 'topologyGraph', 'sectionProfile',
    'booleanDiagnose', 'stepPlacements',
    'approximateEdge', 'approximateFace',
  ])
  for (const name of QUERY_TRACE_NAMES) {
    const fn = (ns as unknown as Record<string, unknown>)[name]
    if (typeof fn !== 'function' || dualOpMetaOf(fn) !== undefined) continue
    const original = fn as (...args: unknown[]) => unknown
    ;(ns as unknown as Record<string, unknown>)[name] = function tracedQuery(this: unknown, ...args: unknown[]): unknown {
      let result: unknown
      try {
        result = original.apply(this, args)
      } catch (err) {
        traceQuery(name, args, undefined, err)
        throw err
      }
      traceQuery(name, args, result)
      return result
    }
  }
  return ns
}
