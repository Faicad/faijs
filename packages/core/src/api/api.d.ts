/**
 * cad-core API 类型定义 — AI 建模时的提示词素材
 *
 * ⚠️ 此文件由 scripts/gen-api-dts.ts 从 api 函数目录生成，禁止手改。
 * 修改 api 函数签名/目录后运行：npx tsx scripts/gen-api-dts.ts
 */

import type { Shape } from '../shape/types'
import type { AnglePair } from '../units'
import type { SectionSet } from './sections/contract'
import type { SectionCompareReport } from './sections/compare'

/**
 * The `cad` object's runtime API surface: every callable available to a
 * `.faijs` model on the faijs platform surface, grouped by category (creation,
 * transform, boolean, extrude, chamfer, structure, geometry queries,
 * assets). Editor ops (fai_* / group / assembly / copy / load / text / svgExtrude)
 * ship inside core as well but are not listed in this generated platform-api view.
 */
export interface CadAPI {
  // ── 创建 ──
  box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape  // also accepts box({ from, to }) bounds form
  box(params: { from: [number, number, number]; to: [number, number, number]; segments?: number }): Shape
  sphere(radius: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape
  cylinder(radius: number, height: number, options?: { pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }): Shape  // also accepts cylinder(radius, { from, to }) axis endpoints form
  cylinder(radius: number, options: { from: [number, number, number]; to: [number, number, number]; segments?: number }): Shape
  cone(radiusBottom: number, radiusTop: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape
  wedge(params: AnglePair<'angle', { width: number; height: number; length: number }>): Shape
  screw(params: { system: string; specIdx: number; thread: string; pitchCustom?: number; length: number; head: string; nRad?: number }): Promise<Shape>
  sdf(params: { code: string; box?: any; resolution?: number; params?: any }): Promise<Shape>
  import_brep(params: { asset: string }): Promise<Shape>  // usage: cad.import_brep({asset}) — platform BREP asset import (non-solid wire/face/shell allowed, C6)
  import_step(params: { path: string }): Promise<Shape>  // usage: cad.import_step({path}) — platform STEP file import via host resolveFile (OCCT reader; non-solid allowed, C6)

  // ── 变换 ──
  /**
   * @deprecated **`../3d_editor` 消费面**：该 op 为编辑器应用提供（编辑器交互模型：画布显示 / 拖拽 / 时间线语句 / 结构分组），不属 faijs 平台面，但**不是废弃项**——它服务真实负载。**变更其 API 形态必须同步更新 `../3d_editor`**。faijs 平台面不提供等价 op（需要时须按平台需求另行设计，不得直接搬用本 op）。
   */
  translate(shape: Shape, params: { offset: [number, number, number] }): Shape
  /**
   * @deprecated **`../3d_editor` 消费面**：该 op 为编辑器应用提供（编辑器交互模型：画布显示 / 拖拽 / 时间线语句 / 结构分组），不属 faijs 平台面，但**不是废弃项**——它服务真实负载。**变更其 API 形态必须同步更新 `../3d_editor`**。faijs 平台面不提供等价 op（需要时须按平台需求另行设计，不得直接搬用本 op）。
   */
  rotate_euler(shape: Shape, params: { angles: [number, number, number]; pivot?: [number, number, number] }): Shape
  /**
   * @deprecated **`../3d_editor` 消费面**：该 op 为编辑器应用提供（编辑器交互模型：画布显示 / 拖拽 / 时间线语句 / 结构分组），不属 faijs 平台面，但**不是废弃项**——它服务真实负载。**变更其 API 形态必须同步更新 `../3d_editor`**。faijs 平台面不提供等价 op（需要时须按平台需求另行设计，不得直接搬用本 op）。
   */
  scale(shape: Shape, factor: number, options?: { center?: [number, number, number] }): Shape
  /**
   * @deprecated **`../3d_editor` 消费面**：该 op 为编辑器应用提供（编辑器交互模型：画布显示 / 拖拽 / 时间线语句 / 结构分组），不属 faijs 平台面，但**不是废弃项**——它服务真实负载。**变更其 API 形态必须同步更新 `../3d_editor`**。faijs 平台面不提供等价 op（需要时须按平台需求另行设计，不得直接搬用本 op）。
   */
  scale3d(shape: Shape, factor: [number, number, number], options?: { center?: [number, number, number] }): Shape
  place(shape: Shape, params: { position?: [number, number, number]; rotation?: [number, number, number, number] }): Shape  // rigid placement: rotate (quaternion, about local origin) then translate; = FreeCAD Placement T∘R

  // ── 阵列 ──
  pattern(shape: Shape, rule: { mode?: string; kind?: string; type?: string; dir?: [number, number, number]; count?: number; spacing?: number; axis?: [number, number, number]; step?: number; center?: [number, number, number]; x?: any; y?: any; sites?: [number, number, number][] }, options?: { as?: "fuse" | "shapes" }): Promise<Shape | Shape[]>  // options.as: "fuse" (default, fused Shape with replica[k] roles) | "shapes" (independent Shape[] copies, source kept; combine with cad.boolean([base], tools, "subtract") for one grouped cut)

  // ── 布尔 ──
  union(shape: Shape, shape1: Shape, params: { glue?: 0 | 1 | 2; fuzzyValue?: number; simplifyAngularTolerance?: number; clearance?: number; diagnose?: boolean; unify?: boolean }): Promise<Shape>  // variadic: union(a, b, ...rest, options?); options.unify merges coplanar faces
  subtract(shape: Shape, shape1: Shape, params: { glue?: 0 | 1 | 2; fuzzyValue?: number; simplifyAngularTolerance?: number; clearance?: number; diagnose?: boolean; unify?: boolean }): Promise<Shape>  // variadic: subtract(a, b, ...rest, options?)
  intersect(shape: Shape, shape1: Shape, params: { glue?: 0 | 1 | 2; fuzzyValue?: number; simplifyAngularTolerance?: number; clearance?: number; diagnose?: boolean; unify?: boolean }): Promise<Shape>

  // ── 拉伸 ──
  extrude(shape: Shape, params: { length?: number; normal?: [number, number, number]; mode?: string; upTo?: any; baseFeature?: Shape; offset?: number; upToOffset?: number; both?: boolean; through?: boolean }): Promise<Shape>

  // ── 滚花 ──
  knurl(shape: Shape, params: { knurlTextureHeight?: number; knurlScaleU?: number; knurlScaleV?: number; knurlInvertDisplacement?: boolean; knurlRefineLength?: number; knurlMappingMode?: number; faceCenter?: any; faceNormal?: any }): Promise<Shape>

  // ── 倒角 ──
  chamfer(shape: Shape, params: { edges: any[]; type?: string; width?: number; width1?: number; width2?: number; angle?: number }): Promise<Shape>

  // ── 结构（不消费成员） ──
  compound(params: { members?: Shape[]; name?: string }): Shape  // platform geometric compound (OCCT TopoDS_Compound handle); merges member meshes / makeCompound — NOT the editor group

  // ── 几何查询 ──
  faceNormal(shape: Shape, params?: never): [number, number, number]  // usage: cad.faceNormal(of, anchor?, faceOrdinal?)
  bboxCenter(shape: Shape, params?: never): [number, number, number]
  bboxMin(shape: Shape, params?: never): [number, number, number]
  bboxMax(shape: Shape, params?: never): [number, number, number]

  // ── 截面测量 ──
  sections(shape: Shape, opts: { plane?: { axis: 'x' | 'y' | 'z' } | { point: [number, number, number]; normal: [number, number, number] }; levels: number | number[] | { from: number; to: number; step?: number; count?: number }; digits?: number; minArea?: number; tol?: number }): SectionSet  // usage: cad.sections(shape, { plane: { axis: "z" }, levels: { from: 0, to: 4, step: 0.05 } }) — BREP 源；STL/3MF 用 cad_mesh.sections（同名同参同产物）
  profileFromRings(set: SectionSet, opts?: { levels?: number | number[] | { from: number; to: number; step?: number; count?: number }; resample?: number; align?: 'centroid' | 'first' | 'none'; ccw?: boolean }): Shape[]  // usage: cad.profileFromRings(sec, { resample: 20 }) — 环 → 可喂 cad.loft / cad.extrude 的轮廓面
  sectionsToJson(set: SectionSet, opts?: { fields?: 'areas' | 'rings' | 'all'; levels?: number | number[] | { from: number; to: number; step?: number; count?: number }; digits?: number; pretty?: boolean }): string  // usage: cad.sectionsToJson(sec, { fields: 'areas' }) — 字符串产物，由宿主运行器落盘（faijs-step: fai_run.mjs --save json=out.json）
  compareSections(a: SectionSet, b: SectionSet, opts?: { areaAbs?: number; areaRel?: number; centroid?: number; hausdorff?: number; levelTol?: number }): SectionCompareReport  // usage: cad.compareSections(cad.sections(src, opts), cad.sections(reb, opts)) — verdict / volumeIntegralDiff / worstLevel

  // ── 资产 ──
  asset(params?: never): Promise<string>  // usage: cad.asset(key) inside args (nested call)

  // ── 查询方法（mesh/query） ──
  boundingBox(shape: Shape): { min: [number, number, number]; max: [number, number, number] }
  bboxCenter(shape: Shape): [number, number, number]
  volume(shape: Shape): number
  faceAt(shape: Shape, anchor: { point: [number, number, number]; normal?: [number, number, number] }): {
    center: [number, number, number]
    normal: [number, number, number]
    area: number
  } | null
}

/**
 * Topology identity role vocabulary per op (plan §4.2, Phase 2.10).
 *
 * Generated from each op's `naming` provenance declaration (`DUAL_OP_META`).
 * `vocab` lists the serialized `RoleName` forms the op assigns to faces it
 * **creates**; inherited faces keep their originating op's role. Changing a
 * vocabulary is a breaking change to `.faijs` scripts (versioned contract).
 */
export interface CadRoleVocab {
  op: string
  kind: 'kernel' | 'construct' | 'identity' | 'replicate' | 'subdivide' | 'unmodeled'
  reason?: string
  vocab: readonly string[]
  note?: string
}

/**
 * Per-op face-role vocabulary, in op order (read-only contract; see `CadRoleVocab`).
 *
 * Generated from `collectRoleVocab()` — mirrors each op's `DUAL_OP_META.naming`
 * declaration. Consumers (AI/UI) use it to interpret `RoleName` faces.
 */
export const CAD_ROLE_VOCAB: readonly CadRoleVocab[] = [
  { op: 'alignTo', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:alignTo:<i>'] },
  { op: 'applyMatrix', kind: 'identity' as CadRoleVocab['kind'], vocab: [], note: "1:1，第 i 面 → 第 i 面（零声明）" },
  { op: 'approximateCurve', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D approximated curve has no face role vocabulary", vocab: [] },
  { op: 'approximatePoints', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D approximated curve has no face role vocabulary", vocab: [] },
  { op: 'autoHeal', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:autoHeal:<i>'] },
  { op: 'boolean', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "booleanOp returns flat face-hash lists, not an input-face to result-face map", vocab: [] },
  { op: 'boss', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:boss:<i>'] },
  { op: 'box', kind: 'construct' as CadRoleVocab['kind'], vocab: ['top', 'bottom', 'front', 'back', 'left', 'right'] },
  { op: 'chamfer', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:chamfer:<i>'] },
  { op: 'childShapes', kind: 'identity' as CadRoleVocab['kind'], vocab: [], note: "1:1，第 i 面 → 第 i 面（零声明）" },
  { op: 'circleArc', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D arc has no face role vocabulary", vocab: [] },
  { op: 'circularPattern', kind: 'replicate' as CadRoleVocab['kind'], vocab: [], note: "replica[k]/<原 role> 由框架生成（k=0..-1）" },
  { op: 'clone', kind: 'identity' as CadRoleVocab['kind'], vocab: [], note: "1:1，第 i 面 → 第 i 面（零声明）" },
  { op: 'commonCells', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "intersectionCells returns a bare shape with no face evolution data", vocab: [] },
  { op: 'complexExtrude', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:complexExtrude:<i>'] },
  { op: 'cone', kind: 'construct' as CadRoleVocab['kind'], vocab: ['top', 'bottom', 'lateral'] },
  { op: 'convexHull', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "construct vocabulary pending Phase 3", vocab: [] },
  { op: 'copy', kind: 'identity' as CadRoleVocab['kind'], vocab: [], note: "1:1，第 i 面 → 第 i 面（零声明）" },
  { op: 'createSketch', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'curveDegreeElevate', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D refined curve has no face role vocabulary", vocab: [] },
  { op: 'curveKnotInsert', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D refined curve has no face role vocabulary", vocab: [] },
  { op: 'curveKnotRemove', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D refined curve has no face role vocabulary", vocab: [] },
  { op: 'cut', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:cut:<i>'] },
  { op: 'cylinder', kind: 'construct' as CadRoleVocab['kind'], vocab: ['top', 'bottom', 'lateral'] },
  { op: 'defeature', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:defeature:<i>'] },
  { op: 'draft', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:draft:<i>'] },
  { op: 'draftPrism', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "tapered prism face vocabulary not defined", vocab: [] },
  { op: 'drill', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:drill:<i>'] },
  { op: 'dxfExtrude', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'edge', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D edge has no face role vocabulary", vocab: [] },
  { op: 'edgeOn', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "edge mapped onto a host surface has no source-derived face role vocabulary", vocab: [] },
  { op: 'ellipseArc', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D ellipse arc has no face role vocabulary", vocab: [] },
  { op: 'ellipseEdge', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D ellipse has no face role vocabulary", vocab: [] },
  { op: 'ellipsoid', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "construct vocabulary pending Phase 3", vocab: [] },
  { op: 'extrude', kind: 'construct' as CadRoleVocab['kind'], vocab: ['top', 'bottom', 'wall:0'] },
  { op: 'faceFromWire', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "no source-derived face role vocabulary", vocab: [] },
  { op: 'faceOn', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "face built from planar boundary UVs has no source-derived face role vocabulary", vocab: [] },
  { op: 'faceOnSurface', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "face built on a host surface has no source-derived face role vocabulary", vocab: [] },
  { op: 'fai_drill', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:fai_drill:<i>'] },
  { op: 'fai_drill_tapper', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:fai_drill_tapper:<i>'] },
  { op: 'fai_extrude', kind: 'construct' as CadRoleVocab['kind'], vocab: ['top', 'bottom'] },
  { op: 'fai_split', kind: 'subdivide' as CadRoleVocab['kind'], vocab: [], note: "每输入面 → 若干片：splinter(<原 role>)#j 由框架生成" },
  { op: 'fillet', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:fillet:<i>'] },
  { op: 'filletVariable', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:filletVariable:<i>'] },
  { op: 'fixSelfIntersection', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:fixSelfIntersection:<i>'] },
  { op: 'fixShape', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:fixShape:<i>'] },
  { op: 'fromMesh', kind: 'construct' as CadRoleVocab['kind'], vocab: ['imported:0'] },
  { op: 'fuse', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:fuse:<i>'] },
  { op: 'gridPattern', kind: 'replicate' as CadRoleVocab['kind'], vocab: [], note: "replica[k]/<原 role> 由框架生成（k=0..-1）" },
  { op: 'halfSpace', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "unbounded half-space has no source-derived face role vocabulary", vocab: [] },
  { op: 'heal', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:heal:<i>'] },
  { op: 'healSolid', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:healSolid:<i>'] },
  { op: 'helix', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "construct vocabulary pending Phase 3", vocab: [] },
  { op: 'import_brep', kind: 'construct' as CadRoleVocab['kind'], vocab: ['imported:0'] },
  { op: 'import_step', kind: 'construct' as CadRoleVocab['kind'], vocab: ['imported:0'] },
  { op: 'interpolateCurve', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D interpolated curve has no face role vocabulary", vocab: [] },
  { op: 'interpolateSurface', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "bspline-surface face vocabulary not defined", vocab: [] },
  { op: 'interpolateWithTangents', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D interpolated curve has no face role vocabulary", vocab: [] },
  { op: 'intersect', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:intersect:<i>'] },
  { op: 'liftCurve2d', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D wire lifted from 2D points has no face role vocabulary", vocab: [] },
  { op: 'linearPattern', kind: 'replicate' as CadRoleVocab['kind'], vocab: [], note: "replica[k]/<原 role> 由框架生成（k=0..-1）" },
  { op: 'locate', kind: 'identity' as CadRoleVocab['kind'], vocab: [], note: "1:1，第 i 面 → 第 i 面（零声明）" },
  { op: 'loft', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "lofted-body face vocabulary not defined", vocab: [] },
  { op: 'loftAdvanced', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "lofted-body face vocabulary not defined", vocab: [] },
  { op: 'makeBaseBox', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "construct vocabulary pending Phase 3", vocab: [] },
  { op: 'makeSolid', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "solid promoted from an arbitrary shell has no face role vocabulary", vocab: [] },
  { op: 'mirror', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:mirror:<i>'] },
  { op: 'mirrorJoin', kind: 'replicate' as CadRoleVocab['kind'], vocab: [], note: "replica[k]/<原 role> 由框架生成（k=0..1）" },
  { op: 'nonPlanarFace', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "face from arbitrary non-planar wire has no face role vocabulary", vocab: [] },
  { op: 'nurbsCurve', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D nurbs curve has no face role vocabulary", vocab: [] },
  { op: 'nurbsSurface', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "nurbs-surface face vocabulary not defined", vocab: [] },
  { op: 'offset', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:offset:<i>'] },
  { op: 'offset2d', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D offset contour has no face role vocabulary", vocab: [] },
  { op: 'outerWire', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "extracted sub-wire has no face role vocabulary", vocab: [] },
  { op: 'pattern', kind: 'replicate' as CadRoleVocab['kind'], vocab: [], note: "replica[k]/<原 role> 由框架生成（k=0..-1）" },
  { op: 'place', kind: 'identity' as CadRoleVocab['kind'], vocab: [], note: "1:1，第 i 面 → 第 i 面（零声明）" },
  { op: 'pocket', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:pocket:<i>'] },
  { op: 'profile', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'punchHole', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'rectangularPattern', kind: 'replicate' as CadRoleVocab['kind'], vocab: [], note: "replica[k]/<原 role> 由框架生成（k=0..-1）" },
  { op: 'removeHolesFromFace', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:removeHolesFromFace:<i>'] },
  { op: 'reverseShape', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:reverseShape:<i>'] },
  { op: 'reverseSurfaceU', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "U-reversed face proxy keeps input topology; no new face role vocabulary", vocab: [] },
  { op: 'revolve', kind: 'construct' as CadRoleVocab['kind'], vocab: ['top', 'bottom', 'wall:0'] },
  { op: 'roof', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:roof:<i>'] },
  { op: 'rotate', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:rotate:<i>'] },
  { op: 'rotate_euler', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:rotate_euler:<i>'] },
  { op: 'scale', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:scale:<i>'] },
  { op: 'scale3d', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:scale3d:<i>'] },
  { op: 'screw', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'sectionByPlane', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "section output (curves or a planar face) has no face role vocabulary", vocab: [] },
  { op: 'sew', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:sew:<i>'] },
  { op: 'sewAndSolidify', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:sewAndSolidify:<i>'] },
  { op: 'shell', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:shell:<i>'] },
  { op: 'simplify', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:simplify:<i>'] },
  { op: 'sketch', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'sketchOnFace', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'sketchOnPlane', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'sketchOnSurface', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'solidFromFaces', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:solidFromFaces:<i>'] },
  { op: 'sphere', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "sphere face vocabulary pending Phase 3", vocab: [] },
  { op: 'split', kind: 'subdivide' as CadRoleVocab['kind'], vocab: [], note: "每输入面 → 若干片：splinter(<原 role>)#j 由框架生成" },
  { op: 'splitByPlane', kind: 'subdivide' as CadRoleVocab['kind'], vocab: [], note: "每输入面 → 若干片：splinter(<原 role>)#j 由框架生成" },
  { op: 'subtract', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:subtract:<i>'] },
  { op: 'surface', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "bspline-surface face vocabulary not defined", vocab: [] },
  { op: 'svgExtrude', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'sweep', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "swept-body face vocabulary not defined", vocab: [] },
  { op: 'sweepRaw', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "swept-body face vocabulary not defined", vocab: [] },
  { op: 'tangentArc', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "1D arc has no face role vocabulary", vocab: [] },
  { op: 'text', kind: 'construct' as CadRoleVocab['kind'], vocab: [] },
  { op: 'thicken', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "thickened-body face vocabulary not defined", vocab: [] },
  { op: 'thread', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:thread:<i>'] },
  { op: 'torus', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "construct vocabulary pending Phase 3", vocab: [] },
  { op: 'translate', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:translate:<i>'] },
  { op: 'twistExtrude', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:twistExtrude:<i>'] },
  { op: 'unifySameDomain', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:unifySameDomain:<i>'] },
  { op: 'union', kind: 'kernel' as CadRoleVocab['kind'], vocab: ['gen:union:<i>'] },
  { op: 'wedge', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "wedge face vocabulary pending Phase 3", vocab: [] },
  { op: 'wire', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "construct vocabulary pending Phase 3", vocab: [] },
  { op: 'wireFromEdges', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "construct vocabulary pending Phase 3", vocab: [] },
  { op: 'wireOn', kind: 'unmodeled' as CadRoleVocab['kind'], reason: "wire mapped onto a host surface has no source-derived face role vocabulary", vocab: [] },
]