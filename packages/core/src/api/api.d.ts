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
  translate(shape: Shape, offset: [number, number, number]): Shape  // pure translation; positional (dx, dy, dz) also accepted; ROTATION/SCALE are separate ops
  translate(shape: Shape, params: { offset: [number, number, number] }): Shape
  rotate(shape: Shape, angle: number, options?: { at?: [number, number, number]; axis?: [number, number, number] }): Shape  // pure rotation: angle in radians about axis (default +Z) through at (default origin)
  scale(shape: Shape, factor: number | [number, number, number], options?: { center?: [number, number, number] }): Shape  // pure scaling: scalar = uniform, [x,y,z] = per-axis; [s,s,s] normalizes to uniform; positive factors only; center default origin
  scale(shape: Shape, params: { factor: number | [number, number, number]; center?: [number, number, number] }): Shape
  place(shape: Shape, params: { position?: [number, number, number]; rotation?: [number, number, number, number] }): Shape  // rigid placement only: rotate (quaternion [x,y,z,w], about local origin) then translate; = FreeCAD Placement T∘R; no scale (use applyMatrix for full affine)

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
