/**
 * exports-subpaths.test-d.ts — 由 packages/core/package.json exports 生成的类型导入冒烟。
 *
 * 覆盖全部 101 个非通配 exports 子路径 + ./api/* 展开的全部具体模块（与 api-surface-snapshot 同口径），
 * 合计 336 个具体子路径：327 个标准模块 + 9 个纯全局声明脚本文件（经副作用 import 加载全局类型）。
 * （由 scripts/gen-type-tests.mjs 生成，do not edit by hand）
 */
import * as s0 from "@faicad/faijs"
import * as s1 from "@faicad/faijs/anchor"
import * as s2 from "@faicad/faijs/api"
import * as s3 from "@faicad/faijs/api/align"
import * as s4 from "@faicad/faijs/api/align/index"
import * as s5 from "@faicad/faijs/api/analytic-fit"
import * as s6 from "@faicad/faijs/api/api-namespace"
import * as s7 from "@faicad/faijs/api/appearance"
import * as s8 from "@faicad/faijs/api/assembly/entities"
import * as s9 from "@faicad/faijs/api/assembly/golden-mate"
import * as s10 from "@faicad/faijs/api/assembly/index"
import * as s11 from "@faicad/faijs/api/assembly/joints"
import * as s12 from "@faicad/faijs/api/assembly/lower"
import * as s13 from "@faicad/faijs/api/assembly/normalize"
import * as s14 from "@faicad/faijs/api/assembly/pose"
import * as s15 from "@faicad/faijs/api/assembly/preview"
import * as s16 from "@faicad/faijs/api/assembly/solve"
import * as s17 from "@faicad/faijs/api/assembly/solve-tree"
import * as s18 from "@faicad/faijs/api/assembly/solvers/assembly-tree"
import * as s19 from "@faicad/faijs/api/assembly/solvers/chain-solver"
import * as s20 from "@faicad/faijs/api/assembly/solvers/global-solver"
import * as s21 from "@faicad/faijs/api/assembly/solvers/joints-kinematics"
import * as s22 from "@faicad/faijs/api/assembly/solvers/linalg"
import * as s23 from "@faicad/faijs/api/assembly/solvers/pose-from-delta"
import * as s24 from "@faicad/faijs/api/assembly/solvers/quat"
import * as s25 from "@faicad/faijs/api/assembly/solvers/types"
import * as s26 from "@faicad/faijs/api/assembly/types"
import * as s27 from "@faicad/faijs/api/assembly/validate"
import * as s28 from "@faicad/faijs/api/assert"
import * as s29 from "@faicad/faijs/api/asset"
import * as s30 from "@faicad/faijs/api/band-profiles/band-profiles"
import * as s31 from "@faicad/faijs/api/band-profiles/index"
import * as s32 from "@faicad/faijs/api/band-profiles/summary"
import * as s33 from "@faicad/faijs/api/band-profiles/types"
import * as s34 from "@faicad/faijs/api/boolean"
import * as s35 from "@faicad/faijs/api/boolean-diagnose"
import * as s36 from "@faicad/faijs/api/boolean-op/index"
import * as s37 from "@faicad/faijs/api/brep-operations/booleanFns"
import * as s38 from "@faicad/faijs/api/brep-operations/brepHelpers"
import * as s39 from "@faicad/faijs/api/brep-operations/childFns"
import * as s40 from "@faicad/faijs/api/brep-operations/compoundFns"
import * as s41 from "@faicad/faijs/api/brep-operations/healingFns"
import * as s42 from "@faicad/faijs/api/brep-operations/hullFns"
import * as s43 from "@faicad/faijs/api/brep-operations/joinery-brep"
import * as s44 from "@faicad/faijs/api/brep-operations/patternFns"
import * as s45 from "@faicad/faijs/api/brep-operations/primitiveFns"
import * as s46 from "@faicad/faijs/api/brep-operations/roofFns"
import * as s47 from "@faicad/faijs/api/brep-operations/straightSkeleton"
import * as s48 from "@faicad/faijs/api/brep-operations/sweepFns"
import * as s49 from "@faicad/faijs/api/brep-operations/threadFns"
import * as s50 from "@faicad/faijs/api/brep-operations/topologyFns"
import * as s51 from "@faicad/faijs/api/brep-topology"
import * as s52 from "@faicad/faijs/api/cad-kernel-map"
import * as s53 from "@faicad/faijs/api/cadquery-selectors"
import * as s54 from "@faicad/faijs/api/cadquery-selectors/borrow-bridge"
import * as s55 from "@faicad/faijs/api/cadquery-selectors/edge"
import * as s56 from "@faicad/faijs/api/cadquery-selectors/entity"
import * as s57 from "@faicad/faijs/api/cadquery-selectors/face"
import * as s58 from "@faicad/faijs/api/cadquery-selectors/grammar"
import * as s59 from "@faicad/faijs/api/cadquery-selectors/index"
import * as s60 from "@faicad/faijs/api/cadquery-selectors/predicates"
import * as s61 from "@faicad/faijs/api/cadquery-selectors/resolve"
import * as s62 from "@faicad/faijs/api/cadquery-selectors/types"
import * as s63 from "@faicad/faijs/api/chamfer"
import * as s64 from "@faicad/faijs/api/chamfer-math"
import * as s65 from "@faicad/faijs/api/compound-geom"
import * as s66 from "@faicad/faijs/api/contour-bridge"
import * as s67 from "@faicad/faijs/api/curve-sketch/index"
import * as s68 from "@faicad/faijs/api/draft"
import * as s69 from "@faicad/faijs/api/engine-namespaces"
import * as s70 from "@faicad/faijs/api/engine-namespaces.generated"
import * as s71 from "@faicad/faijs/api/entity"
import * as s72 from "@faicad/faijs/api/evolution"
import * as s73 from "@faicad/faijs/api/explain-selector"
import * as s74 from "@faicad/faijs/api/export-3mf"
import * as s75 from "@faicad/faijs/api/export-brep"
import * as s76 from "@faicad/faijs/api/export-step"
import * as s77 from "@faicad/faijs/api/export-stl"
import * as s78 from "@faicad/faijs/api/extrude"
import * as s79 from "@faicad/faijs/api/face-from-wire"
import * as s80 from "@faicad/faijs/api/fai"
import * as s81 from "@faicad/faijs/api/faijs-error"
import * as s82 from "@faicad/faijs/api/feature-repair"
import * as s83 from "@faicad/faijs/api/fillet"
import * as s84 from "@faicad/faijs/api/fillet-variable"
import * as s85 from "@faicad/faijs/api/from-mesh"
import * as s86 from "@faicad/faijs/api/generated/measurement"
import * as s87 from "@faicad/faijs/api/generated/operations"
import * as s88 from "@faicad/faijs/api/generated/script-face"
import * as s89 from "@faicad/faijs/api/generated/script-face-manifest"
import * as s90 from "@faicad/faijs/api/generated/sketching"
import * as s91 from "@faicad/faijs/api/generated/topology"
import * as s92 from "@faicad/faijs/api/generated/view"
import * as s93 from "@faicad/faijs/api/geom"
import * as s94 from "@faicad/faijs/api/geom-types/constants"
import * as s95 from "@faicad/faijs/api/geom-types/index"
import * as s96 from "@faicad/faijs/api/geom-types/planeOps"
import * as s97 from "@faicad/faijs/api/geom-types/planeTypes"
import * as s98 from "@faicad/faijs/api/geom-types/types"
import * as s99 from "@faicad/faijs/api/geom-types/vecOps"
import * as s100 from "@faicad/faijs/api/half-space"
import * as s101 from "@faicad/faijs/api/helix"
import * as s102 from "@faicad/faijs/api/import-brep"
import * as s103 from "@faicad/faijs/api/import-step"
import * as s104 from "@faicad/faijs/api/index"
import * as s105 from "@faicad/faijs/api/internal/authored-closure"
import * as s106 from "@faicad/faijs/api/internal/authored-leaf"
import * as s107 from "@faicad/faijs/api/internal/boolean-closure"
import * as s108 from "@faicad/faijs/api/internal/boolean-diagnostics"
import * as s109 from "@faicad/faijs/api/internal/boolean-guard"
import * as s110 from "@faicad/faijs/api/internal/boolean-recover"
import * as s111 from "@faicad/faijs/api/internal/coincident-cut"
import * as s112 from "@faicad/faijs/api/internal/compat-op"
import * as s113 from "@faicad/faijs/api/internal/contour-closure"
import * as s114 from "@faicad/faijs/api/internal/dual-form-args"
import * as s115 from "@faicad/faijs/api/internal/export-members"
import * as s116 from "@faicad/faijs/api/internal/finite-guard"
import * as s117 from "@faicad/faijs/api/internal/handle-import"
import * as s118 from "@faicad/faijs/api/internal/l3-bridge"
import * as s119 from "@faicad/faijs/api/internal/loft-diagnostics"
import * as s120 from "@faicad/faijs/api/internal/mesh-closure"
import * as s121 from "@faicad/faijs/api/internal/op-effect"
import * as s122 from "@faicad/faijs/api/internal/option-normalize"
import * as s123 from "@faicad/faijs/api/internal/planar-ruled-loft"
import * as s124 from "@faicad/faijs/api/internal/plane-normal-hint"
import * as s125 from "@faicad/faijs/api/internal/profile-wire"
import * as s126 from "@faicad/faijs/api/internal/resolve-entity-inputs"
import * as s127 from "@faicad/faijs/api/internal/result-unwrap"
import * as s128 from "@faicad/faijs/api/internal/section-placement"
import * as s129 from "@faicad/faijs/api/internal/selector-attach"
import * as s130 from "@faicad/faijs/api/internal/shape-health"
import * as s131 from "@faicad/faijs/api/internal/sketch-plane-spec"
import * as s132 from "@faicad/faijs/api/internal/spine-analysis"
import * as s133 from "@faicad/faijs/api/internal/step-model-import"
import * as s134 from "@faicad/faijs/api/internal/svg-asset-resolver"
import * as s135 from "@faicad/faijs/api/internal/sweep-guard"
import * as s136 from "@faicad/faijs/api/internal/sweep-strategy"
import * as s137 from "@faicad/faijs/api/internal/zero-volume-cut"
import * as s138 from "@faicad/faijs/api/loft"
import * as s139 from "@faicad/faijs/api/loft-advanced"
import * as s140 from "@faicad/faijs/api/measure-query/bspline-domain"
import * as s141 from "@faicad/faijs/api/measure-query/index"
import * as s142 from "@faicad/faijs/api/measure-query/native-pcurves"
import * as s143 from "@faicad/faijs/api/measure-query/native-to-bspline"
import * as s144 from "@faicad/faijs/api/measurement/index"
import * as s145 from "@faicad/faijs/api/meta"
import * as s146 from "@faicad/faijs/api/modeling-attach"
import * as s147 from "@faicad/faijs/api/modeling-methods"
import * as s148 from "@faicad/faijs/api/nurbs-surface"
import * as s149 from "@faicad/faijs/api/nurbs/unperiodize"
import * as s150 from "@faicad/faijs/api/offset2d"
import * as s151 from "@faicad/faijs/api/pattern"
import * as s152 from "@faicad/faijs/api/pattern-object"
import * as s153 from "@faicad/faijs/api/pattern-spec"
import * as s154 from "@faicad/faijs/api/place"
import * as s155 from "@faicad/faijs/api/plane-frame"
import * as s156 from "@faicad/faijs/api/pmi/affine"
import * as s157 from "@faicad/faijs/api/pmi/general-note"
import * as s158 from "@faicad/faijs/api/pmi/index"
import * as s159 from "@faicad/faijs/api/pmi/kind-alias"
import * as s160 from "@faicad/faijs/api/pmi/methods"
import * as s161 from "@faicad/faijs/api/pmi/query"
import * as s162 from "@faicad/faijs/api/pmi/registry"
import * as s163 from "@faicad/faijs/api/pmi/text"
import * as s164 from "@faicad/faijs/api/pmi/types"
import * as s165 from "@faicad/faijs/api/primitives"
import * as s166 from "@faicad/faijs/api/profile"
import * as s167 from "@faicad/faijs/api/profile-check"
import * as s168 from "@faicad/faijs/api/profile-segments"
import * as s169 from "@faicad/faijs/api/punch-hole"
import * as s170 from "@faicad/faijs/api/replicate"
import * as s171 from "@faicad/faijs/api/result"
import * as s172 from "@faicad/faijs/api/revolve"
import * as s173 from "@faicad/faijs/api/screw"
import * as s174 from "@faicad/faijs/api/section-by-plane"
import * as s175 from "@faicad/faijs/api/section-face"
import * as s176 from "@faicad/faijs/api/section-profile"
import * as s177 from "@faicad/faijs/api/sections/compare"
import * as s178 from "@faicad/faijs/api/sections/contract"
import * as s179 from "@faicad/faijs/api/sections/plane-geometry"
import * as s180 from "@faicad/faijs/api/sections/profile-from-rings"
import * as s181 from "@faicad/faijs/api/sections/sections"
import * as s182 from "@faicad/faijs/api/sections/sections-to-json"
import * as s183 from "@faicad/faijs/api/sections/segments"
import * as s184 from "@faicad/faijs/api/selection"
import * as s185 from "@faicad/faijs/api/selection-geometry"
import * as s186 from "@faicad/faijs/api/selection-shape"
import * as s187 from "@faicad/faijs/api/set-units"
import * as s188 from "@faicad/faijs/api/shape-type/index"
import * as s189 from "@faicad/faijs/api/shell"
import * as s190 from "@faicad/faijs/api/sketch-builder"
import * as s191 from "@faicad/faijs/api/sketch-on-face"
import * as s192 from "@faicad/faijs/api/sketch-on-plane"
import * as s193 from "@faicad/faijs/api/sketch-on-surface"
import * as s194 from "@faicad/faijs/api/solid-from-faces"
import * as s195 from "@faicad/faijs/api/solid-offset/index"
import * as s196 from "@faicad/faijs/api/split"
import * as s197 from "@faicad/faijs/api/split-by-plane"
import * as s198 from "@faicad/faijs/api/step-placements"
import * as s199 from "@faicad/faijs/api/subshape"
import * as s200 from "@faicad/faijs/api/subshape-extents"
import * as s201 from "@faicad/faijs/api/surface"
import * as s202 from "@faicad/faijs/api/surface-face/index"
import * as s203 from "@faicad/faijs/api/surface/arg-spec"
import * as s204 from "@faicad/faijs/api/sweep"
import * as s205 from "@faicad/faijs/api/sweep-advanced"
import * as s206 from "@faicad/faijs/api/symmetry-check"
import * as s207 from "@faicad/faijs/api/thicken"
import * as s208 from "@faicad/faijs/api/topology-graph/index"
import * as s209 from "@faicad/faijs/api/transform"
import * as s210 from "@faicad/faijs/api/up-to"
import * as s211 from "@faicad/faijs/api/validate-solid"
import * as s212 from "@faicad/faijs/api/vector-extrude"
import * as s213 from "@faicad/faijs/api/view"
import * as s214 from "@faicad/faijs/api/view-export/index"
import * as s215 from "@faicad/faijs/api/view/cameraFns"
import * as s216 from "@faicad/faijs/api/view/index"
import * as s217 from "@faicad/faijs/api/view/outline/hlr"
import * as s218 from "@faicad/faijs/api/view/outline/index"
import * as s219 from "@faicad/faijs/api/view/outline/sample"
import * as s220 from "@faicad/faijs/api/view/outline/types"
import * as s221 from "@faicad/faijs/api/view/outline/views"
import * as s222 from "@faicad/faijs/api/view/pmi-layer"
import * as s223 from "@faicad/faijs/api/view/projectionPlanes"
import * as s224 from "@faicad/faijs/api/view/view-camera"
import * as s225 from "@faicad/faijs/api/view/view-parts"
import * as s226 from "@faicad/faijs/api/view/view-projection"
import * as s227 from "@faicad/faijs/api/view/view-sheet"
import * as s228 from "@faicad/faijs/api/wire"
import * as s229 from "@faicad/faijs/api/wire-from-edges"
import * as s230 from "@faicad/faijs/api/wire-on"
import * as s231 from "@faicad/faijs/api/xml-dom"
import * as s232 from "@faicad/faijs/brep/brep-chain"
import * as s233 from "@faicad/faijs/brep/brep-ops"
import * as s234 from "@faicad/faijs/brep/brep-utils"
import * as s235 from "@faicad/faijs/brep/dxf/dxf-import"
import * as s236 from "@faicad/faijs/brep/engine/adapters/occt"
import * as s237 from "@faicad/faijs/brep/engine/adapters/smlib"
import * as s238 from "@faicad/faijs/brep/engine/primitives"
import * as s239 from "@faicad/faijs/brep/engine/registry"
import * as s240 from "@faicad/faijs/brep/engine/types"
import * as s241 from "@faicad/faijs/brep/export/export-model"
import * as s242 from "@faicad/faijs/brep/export/step"
import * as s243 from "@faicad/faijs/brep/export/stl"
import * as s244 from "@faicad/faijs/brep/export/threemf-pmi"
import * as s245 from "@faicad/faijs/brep/face-evolution"
import * as s246 from "@faicad/faijs/brep/handle-bridge"
import * as s247 from "@faicad/faijs/brep/primitives-brep"
import * as s248 from "@faicad/faijs/brep/step/step-unit"
import * as s249 from "@faicad/faijs/brep/svg/svg-to-solid"
import * as s250 from "@faicad/faijs/brep/text/fontRegistry"
import * as s251 from "@faicad/faijs/brep/text/text-to-solid"
import * as s252 from "@faicad/faijs/browser"
import * as s253 from "@faicad/faijs/cad-runtime/browser-lib-loader"
import * as s254 from "@faicad/faijs/cad-runtime/content-key"
import * as s255 from "@faicad/faijs/cad-runtime/csg-port-types"
import * as s256 from "@faicad/faijs/cad-runtime/direct-executor"
import * as s257 from "@faicad/faijs/cad-runtime/live-shapes"
import * as s258 from "@faicad/faijs/cad-runtime/mesh-op-bridge"
import * as s259 from "@faicad/faijs/cad-runtime/ports"
import * as s260 from "@faicad/faijs/cad-runtime/preview-exec"
import * as s261 from "@faicad/faijs/cad-runtime/runtime"
import * as s262 from "@faicad/faijs/deprecated-op-names"
import * as s263 from "@faicad/faijs/display/creased-normals"
import * as s264 from "@faicad/faijs/display/deriveNormals"
import * as s265 from "@faicad/faijs/dxf"
import * as s266 from "@faicad/faijs/env-agnostic"
import * as s267 from "@faicad/faijs/export"
import * as s268 from "@faicad/faijs/extra"
import * as s269 from "@faicad/faijs/extra/browser"
import * as s270 from "@faicad/faijs/extra/editor-ops"
import * as s271 from "@faicad/faijs/extra/split-math"
import * as s272 from "@faicad/faijs/geometry2d"
import * as s273 from "@faicad/faijs/geometry2d/bridge/lift-on-plane"
import * as s274 from "@faicad/faijs/geometry2d/bridge/plane"
import * as s275 from "@faicad/faijs/identity"
import * as s276 from "@faicad/faijs/io"
import * as s277 from "@faicad/faijs/io/bytes-node"
import * as s278 from "@faicad/faijs/io/fai-zip"
import * as s279 from "@faicad/faijs/io/zip"
import * as s280 from "@faicad/faijs/math3d"
import * as s281 from "@faicad/faijs/module-resolver"
import * as s282 from "@faicad/faijs/node"
import * as s283 from "@faicad/faijs/occt-kernel/highLevelApi"
import * as s284 from "@faicad/faijs/occt-kernel/meshReconstruct"
import * as s285 from "@faicad/faijs/occt-kernel/occt-primitives"
import * as s286 from "@faicad/faijs/occt-kernel/occtKernel"
import * as s287 from "@faicad/faijs/occt-kernel/topologyExt"
import * as s288 from "@faicad/faijs/op-alias"
import * as s289 from "@faicad/faijs/primitives/brep-primitives"
import * as s290 from "@faicad/faijs/primitives/parse-svg-size"
import * as s291 from "@faicad/faijs/primitives/screw/screw-db"
import * as s292 from "@faicad/faijs/primitives/svg/svg-path"
import * as s293 from "@faicad/faijs/primitives/text/cjk-font"
import * as s294 from "@faicad/faijs/primitives/types"
import * as s295 from "@faicad/faijs/runtime-state"
import * as s296 from "@faicad/faijs/script-globals"
import * as s297 from "@faicad/faijs/sdk"
import * as s298 from "@faicad/faijs/shape"
import * as s299 from "@faicad/faijs/shape-kind"
import * as s300 from "@faicad/faijs/shape/contour"
import * as s301 from "@faicad/faijs/shape/import-model"
import * as s302 from "@faicad/faijs/shape/mesh-shape"
import * as s303 from "@faicad/faijs/shape/rigid-transform"
import * as s304 from "@faicad/faijs/shape/tri-query"
import * as s305 from "@faicad/faijs/shape/types"
import * as s306 from "@faicad/faijs/shape/weld"
import * as s307 from "@faicad/faijs/shape/weld-indexed"
import * as s308 from "@faicad/faijs/sketch"
import * as s309 from "@faicad/faijs/sketch/node"
import * as s310 from "@faicad/faijs/sketch/shapes"
import * as s311 from "@faicad/faijs/smlib-kernel/smlibKernel"
import * as s312 from "@faicad/faijs/smlib-kernel/smlibWasm"
import * as s313 from "@faicad/faijs/step"
import * as s314 from "@faicad/faijs/step-tools"
import * as s315 from "@faicad/faijs/symbol-table"
import * as s316 from "@faicad/faijs/third-party/earcut"
import * as s317 from "@faicad/faijs/topology/build-face-ids"
import * as s318 from "@faicad/faijs/topology/build-selector-runtime"
import * as s319 from "@faicad/faijs/topology/build-vertex-adjacency"
import * as s320 from "@faicad/faijs/topology/entity"
import * as s321 from "@faicad/faijs/topology/evolution"
import * as s322 from "@faicad/faijs/topology/naming"
import * as s323 from "@faicad/faijs/topology/naming/types"
import * as s324 from "@faicad/faijs/topology/types"
import * as s325 from "@faicad/faijs/units"
import * as s326 from "@faicad/faijs/weapp"

import "@faicad/faijs/api/generated/2d"
import "@faicad/faijs/api/generated/core"
import "@faicad/faijs/api/generated/gear"
import "@faicad/faijs/api/generated/io"
import "@faicad/faijs/api/generated/kernel"
import "@faicad/faijs/api/generated/ns"
import "@faicad/faijs/api/generated/projection"
import "@faicad/faijs/api/generated/query"
import "@faicad/faijs/api/generated/text"

export type SubpathModuleTypes = [
  typeof s0,
  typeof s1,
  typeof s2,
  typeof s3,
  typeof s4,
  typeof s5,
  typeof s6,
  typeof s7,
  typeof s8,
  typeof s9,
  typeof s10,
  typeof s11,
  typeof s12,
  typeof s13,
  typeof s14,
  typeof s15,
  typeof s16,
  typeof s17,
  typeof s18,
  typeof s19,
  typeof s20,
  typeof s21,
  typeof s22,
  typeof s23,
  typeof s24,
  typeof s25,
  typeof s26,
  typeof s27,
  typeof s28,
  typeof s29,
  typeof s30,
  typeof s31,
  typeof s32,
  typeof s33,
  typeof s34,
  typeof s35,
  typeof s36,
  typeof s37,
  typeof s38,
  typeof s39,
  typeof s40,
  typeof s41,
  typeof s42,
  typeof s43,
  typeof s44,
  typeof s45,
  typeof s46,
  typeof s47,
  typeof s48,
  typeof s49,
  typeof s50,
  typeof s51,
  typeof s52,
  typeof s53,
  typeof s54,
  typeof s55,
  typeof s56,
  typeof s57,
  typeof s58,
  typeof s59,
  typeof s60,
  typeof s61,
  typeof s62,
  typeof s63,
  typeof s64,
  typeof s65,
  typeof s66,
  typeof s67,
  typeof s68,
  typeof s69,
  typeof s70,
  typeof s71,
  typeof s72,
  typeof s73,
  typeof s74,
  typeof s75,
  typeof s76,
  typeof s77,
  typeof s78,
  typeof s79,
  typeof s80,
  typeof s81,
  typeof s82,
  typeof s83,
  typeof s84,
  typeof s85,
  typeof s86,
  typeof s87,
  typeof s88,
  typeof s89,
  typeof s90,
  typeof s91,
  typeof s92,
  typeof s93,
  typeof s94,
  typeof s95,
  typeof s96,
  typeof s97,
  typeof s98,
  typeof s99,
  typeof s100,
  typeof s101,
  typeof s102,
  typeof s103,
  typeof s104,
  typeof s105,
  typeof s106,
  typeof s107,
  typeof s108,
  typeof s109,
  typeof s110,
  typeof s111,
  typeof s112,
  typeof s113,
  typeof s114,
  typeof s115,
  typeof s116,
  typeof s117,
  typeof s118,
  typeof s119,
  typeof s120,
  typeof s121,
  typeof s122,
  typeof s123,
  typeof s124,
  typeof s125,
  typeof s126,
  typeof s127,
  typeof s128,
  typeof s129,
  typeof s130,
  typeof s131,
  typeof s132,
  typeof s133,
  typeof s134,
  typeof s135,
  typeof s136,
  typeof s137,
  typeof s138,
  typeof s139,
  typeof s140,
  typeof s141,
  typeof s142,
  typeof s143,
  typeof s144,
  typeof s145,
  typeof s146,
  typeof s147,
  typeof s148,
  typeof s149,
  typeof s150,
  typeof s151,
  typeof s152,
  typeof s153,
  typeof s154,
  typeof s155,
  typeof s156,
  typeof s157,
  typeof s158,
  typeof s159,
  typeof s160,
  typeof s161,
  typeof s162,
  typeof s163,
  typeof s164,
  typeof s165,
  typeof s166,
  typeof s167,
  typeof s168,
  typeof s169,
  typeof s170,
  typeof s171,
  typeof s172,
  typeof s173,
  typeof s174,
  typeof s175,
  typeof s176,
  typeof s177,
  typeof s178,
  typeof s179,
  typeof s180,
  typeof s181,
  typeof s182,
  typeof s183,
  typeof s184,
  typeof s185,
  typeof s186,
  typeof s187,
  typeof s188,
  typeof s189,
  typeof s190,
  typeof s191,
  typeof s192,
  typeof s193,
  typeof s194,
  typeof s195,
  typeof s196,
  typeof s197,
  typeof s198,
  typeof s199,
  typeof s200,
  typeof s201,
  typeof s202,
  typeof s203,
  typeof s204,
  typeof s205,
  typeof s206,
  typeof s207,
  typeof s208,
  typeof s209,
  typeof s210,
  typeof s211,
  typeof s212,
  typeof s213,
  typeof s214,
  typeof s215,
  typeof s216,
  typeof s217,
  typeof s218,
  typeof s219,
  typeof s220,
  typeof s221,
  typeof s222,
  typeof s223,
  typeof s224,
  typeof s225,
  typeof s226,
  typeof s227,
  typeof s228,
  typeof s229,
  typeof s230,
  typeof s231,
  typeof s232,
  typeof s233,
  typeof s234,
  typeof s235,
  typeof s236,
  typeof s237,
  typeof s238,
  typeof s239,
  typeof s240,
  typeof s241,
  typeof s242,
  typeof s243,
  typeof s244,
  typeof s245,
  typeof s246,
  typeof s247,
  typeof s248,
  typeof s249,
  typeof s250,
  typeof s251,
  typeof s252,
  typeof s253,
  typeof s254,
  typeof s255,
  typeof s256,
  typeof s257,
  typeof s258,
  typeof s259,
  typeof s260,
  typeof s261,
  typeof s262,
  typeof s263,
  typeof s264,
  typeof s265,
  typeof s266,
  typeof s267,
  typeof s268,
  typeof s269,
  typeof s270,
  typeof s271,
  typeof s272,
  typeof s273,
  typeof s274,
  typeof s275,
  typeof s276,
  typeof s277,
  typeof s278,
  typeof s279,
  typeof s280,
  typeof s281,
  typeof s282,
  typeof s283,
  typeof s284,
  typeof s285,
  typeof s286,
  typeof s287,
  typeof s288,
  typeof s289,
  typeof s290,
  typeof s291,
  typeof s292,
  typeof s293,
  typeof s294,
  typeof s295,
  typeof s296,
  typeof s297,
  typeof s298,
  typeof s299,
  typeof s300,
  typeof s301,
  typeof s302,
  typeof s303,
  typeof s304,
  typeof s305,
  typeof s306,
  typeof s307,
  typeof s308,
  typeof s309,
  typeof s310,
  typeof s311,
  typeof s312,
  typeof s313,
  typeof s314,
  typeof s315,
  typeof s316,
  typeof s317,
  typeof s318,
  typeof s319,
  typeof s320,
  typeof s321,
  typeof s322,
  typeof s323,
  typeof s324,
  typeof s325,
  typeof s326
]
