/**
 * generated/script-face-manifest.ts — 生成文件，禁手改。
 * 由 packages/core/scripts/gen-l3-surface.ts 依据 api/surface/arg-spec.ts 生成。
 * cad 脚本面新增 op 清单（P23 B1 双源一致：cad 面 ≡ check() 符号表）。
 */

/** 一条 cad 脚本面新增 op。 */
export interface ScriptFaceOp {
  /** faijs 面导出名（= brepjs 符号名）。 */
  name: string
  /** 所属分片模块（生成文件名）。 */
  module: string
  /** Phase 5（D11）：内核范围声明（`common` / `occt` / `smlib`；未写时由 cad kernel map 回填）。 */
  kernel?: 'common' | 'occt' | 'smlib'
  /** P26 (unit-system D8)：参数量纲声明（参数名 → DimName）。 */
  paramDims?: Record<string, string>
  /** P26 (unit-system D8)：返回值量纲。 */
  retDim?: string
}

/** Cad script-face op manifest (B1: single source for cad namespace, check() symbol table). */
export const SCRIPT_FACE_OPS: readonly ScriptFaceOp[] = [
  { name: 'torus', module: 'topology' },
  { name: 'inspectMassProps', module: 'measurement', kernel: "occt" },
  { name: 'area', module: 'measurement' },
  { name: 'length', module: 'measurement' },
  { name: 'volume', module: 'measurement' },
  { name: 'centerOfMass', module: 'measurement' },
  { name: 'bounds3D', module: 'measurement' },
  { name: 'faceCount', module: 'measurement' },
  { name: 'edgeCount', module: 'measurement' },
  { name: 'vertexCount', module: 'measurement' },
  { name: 'isSolid', module: 'measurement' },
  { name: 'shapeType', module: 'measurement' },
  { name: 'viewCamera', module: 'view' },
  { name: 'projectView', module: 'view' },
  { name: 'projectViewCurves', module: 'view' },
  { name: 'projectSheet', module: 'view' },
  { name: 'complexExtrude', module: 'operations', kernel: "occt" },
  { name: 'twistExtrude', module: 'operations', kernel: "occt", paramDims: {"angleRad":"angle"} },
  { name: 'linearPattern', module: 'operations', kernel: "common" },
  { name: 'circularPattern', module: 'operations', kernel: "common", paramDims: {"angleStep":"angle"} },
  { name: 'gridPattern', module: 'operations', kernel: "common" },
  { name: 'roof', module: 'operations', kernel: "occt" },
  { name: 'drill', module: 'operations' },
  { name: 'pocket', module: 'operations' },
  { name: 'boss', module: 'operations' },
  { name: 'mirrorJoin', module: 'operations' },
  { name: 'rectangularPattern', module: 'operations', kernel: "common" },
  { name: 'thread', module: 'operations', kernel: "occt" },
  { name: 'convexHull', module: 'operations' },
  { name: 'makeBaseBox', module: 'sketching' },
  { name: 'ellipsoid', module: 'topology' },
  { name: 'rotate', module: 'topology', paramDims: {"angle":"angle"} },
  { name: 'mirror', module: 'topology' },
  { name: 'clone', module: 'topology' },
  { name: 'applyMatrix', module: 'topology' },
  { name: 'locate', module: 'topology', kernel: "occt" },
  { name: 'childShapes', module: 'topology', kernel: "occt" },
  { name: 'split', module: 'topology', kernel: "occt" },
  { name: 'offset', module: 'topology', kernel: "occt" },
  { name: 'heal', module: 'topology', kernel: "occt" },
  { name: 'simplify', module: 'topology', kernel: "occt" },
  { name: 'isValid', module: 'topology' },
  { name: 'isSameShape', module: 'topology' },
  { name: 'autoHeal', module: 'topology', kernel: "occt" },
  { name: 'fixShape', module: 'topology' },
  { name: 'healSolid', module: 'topology' },
  { name: 'fixSelfIntersection', module: 'topology', kernel: "occt" },
]
