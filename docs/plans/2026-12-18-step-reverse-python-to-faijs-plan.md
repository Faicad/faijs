# STEP 逆向取证 Python 脚本迁移到 faijs 方案（web 可运行）

> 日期：2026-12-18
> 范围：把 faijs-step 的 `stepgeom.py`、`analyze_geom.py`、`section_profiles.py` 三个本地 Python 取证脚本的能力迁入 faijs 核心，使 STEP 逆向取证链路在浏览器（OCCT wasm）里也能完整跑起来。
> 状态：**已完成**（2026-12-18 用户拍板后开始实施；P0、P1、P2、P3 全部完成并提交）。

### 用户拍板记录（2026-12-18）

- D1：同意——band 截面由内核精确截面取代 shapely 布尔 + 拟合；Python 三脚本保留为独立参考 oracle（不冻结：需要能力增强或功能变更时仍可先改 Python，测试通过后同步移植到 faijs）。
- D2：同意——`bandProfiles` 输出保持 `profiles.json` 字段同构（drop-in 替换）。
- D3：**全部角度用度**。任何弧度值必须 `值 * RADIAN`（`RADIAN = 180 / π`）转成度再输出；不存在"弧度口径"的输出字段。`bandProfiles.arc` 的 `a1/a2` 字段名保留但数值为度，`angleUnit: 'deg'`。
- D4：app_faicad web 工具面（`step_geometry` / `step_bands`）暂不处理。

---

## 1. 变更总览（调用方视角）

一句话结论：**三块能力都能进 faijs，但不逐行翻译。文本解析类整体移植为 P 层纯 TS；band 截面类不移植 shapely 布尔和折线拟合，改由内核「精确截面 + 解析曲线参数」直出；Python 三脚本保留为独立对照参考（oracle），不删、不冻结——需要能力增强或功能变更时仍可先改 Python、测试通过后移植到 faijs。**

### 1.1 迁移分类表

| Python 现有能力 | 结论 | faijs 承载位置 | 调用方看到的变化 |
|---|---|---|---|
| P21 实体扫描（`parse_entities` 等基础层） | 不移植，已有更强实现 | `core/src/step/p21-parser.ts`（复用） | 无（内部同源，无行为差异） |
| 拓扑/标架索引：AXIS2_PLACEMENT_3D 基、EDGE_CURVE/ORIENTED_EDGE 方向、FACE_BOUND 环分组、面 orientation、曲面参数 | 扩展 | 扩 `extractStepGeometry`（只增字段，向后兼容） | 结果多出 placements / edges / faces.bounds / faces.orientation / surfaces |
| stepgeom 面平面、cap_faces、cylinder_radii、summary | 移植（纯 TS，零内核） | 新 `core/src/step/step-geom.ts` | 新函数 `summarizeStepGeometry`、`capFaces`、`cylinderRadii`、`facePlane` |
| analyze_geom 逐面/环/边精确参数 + 文本报告 | 移植（纯 TS，零内核） | 新 `core/src/step/analyze-geometry.ts` | 新函数 `analyzeStepGeometry`、`formatAnalyzeGeometryReport`；JSON 与 `geom.json` 同构 |
| stepgeom 的 2D `TRIMMED_CURVE` 解析 | 移植（纯 TS，零内核） | 新 `core/src/step/trimmed-curves.ts` | 新函数 `extractStepTrimmedCurves` |
| section_profiles：cap/band 识别、bands 列表、`band_checks`、`islands`（外环+孔）、`radii`、`warnings`、profiles.json 契约 | 移植（改内核驱动） | 新 op `cad.bandProfiles(shape, opts)`（K 层） | 浏览器/Node 同一调用拿 band 精确轮廓，输出与 profiles.json 字段同构 |
| section_profiles：shapely 2D 布尔（cap 多边形 union/difference） | **不移植** | 被内核 band 中截面 `sectionByPlane` 取代 | — |
| section_profiles：折线→基元拟合（`dp_simplify` / `circle_from_3` / `ring_segments` / `merge_circle_runs` / `snap_ring` / `consolidate_runs`） | **不移植** | 内核 `curveData` 直出精确 line/circle（不采样、不拟合） | — |
| `cad.sections` 每环只有离散 `pts` | 契约升级（增字段） | `SectionRing.segments` | `cad.sections` 每环多 `segments`（精确基元）；`pts` 原样保留 |
| 内核 `faceDetails` 解析参数恒 `undefined` | 补既有缺口 | L1 增 `curveData` / `surfaceData` + 引擎适配 | `cad.faceDetails` 补全 radius/axis/location/params；新增 `cad.edgeDetails` |
| Python 三个 CLI 脚本 | 保留为参考 oracle | faijs-step 新 `scripts/step_geom.mjs`、`analyze_geom.mjs`、`band_profiles.mjs`（Node 薄包装 core）；三个 `.py` 保留为独立参考 oracle，可继续演进（先改 Python 并测试通过，再移植到 faijs） | 命令行参数与 JSON 字段不变，可直接替换 |

### 1.2 对"为什么还有 Python 脚本"三条原因的逐条回应

1. **"cad.sections 只输出折线，拿不到精确圆弧参数"**
   - 实测内核（occt-wasm）早已暴露 `curveData(edge)`（line 的 point/direction；circle 的 center/axis/xDirection/radius 及参数域）与 `surfaceData(face)`（plane 的 location/normal；cylinder 的 radius+axis；cone 的 semiAngle；torus 的 major/minor；sphere 的 radius；bspline 等），`core/src/step/section-wireframe-diff.ts` 已在直接调 `kernel.curveData`。
   - 缺口只有两处：L1 `BrepEngineApi` 没把这两个方法转出来；`cad.sections` 契约的环只按 `pts` 采样输出。补上这两处，`cad.sections` 与 `cad.bandProfiles` 就直接给「圆心/半径/起止角」，不需要任何拟合。
   - 面法向/平面偏移（`d`）这类参数：内核 `surfaceData(face)` 和文本解析两个来源都能给，正好互验。

2. **"按 band 提取独立轮廓需要 shapely 布尔"**
   - 2D 布尔的必要性来自"当时只在文本里拿得到端盖多边形、只能自己扫掠叠层"。在 faijs 里不必在 2D 做布尔：把参考 STEP 导入内核（浏览器同样有 OCCT wasm），在每个 band 的中截面直接 `sectionByPlane`，交线天然是侧曲面与平面的精确交边（平面侧壁→直线，轴平行圆柱→圆弧），穿环 + 判外环/孔就是 islands/holes。零拟合、零采样误差、零 shapely，且可在浏览器 worker 中运行。
   - `section_profiles.py` 中约 500 行的拟合/吸附/合并/去重是「只有折线」时代的补丁，不再需要成为 faijs 的结构。

3. **"黄金参照与重建件要分开测量"**
   - 迁移后 faijs 仍保有两条互相独立的代码路径：**P 层纯文本解析（完全不碰 OCCT）** 与 **K 层内核（OCCT）测量**。纪律写死：参考件的面/边精确参数与摘要走 P 层（`analyzeStepGeometry` / `summarizeStepGeometry`），重建件走 K 层内核（`cad.sections` / `cad.volume` 等）；`cad.bandProfiles` 虽然由内核给出参考件截面，但验收仍以 P 层面/边参数与 Python 参考 oracle 双重交叉核对，避免系统性偏差互相抵消。
   - Python 三脚本作为回归参考 oracle：其既有输出（`geom.json`、`profiles*.json`、stepgeom summary）固化为夹具，TS 实现逐字段对拍通过；oracle 本身**不冻结**，需要能力增强或功能变更时仍可修改 Python，测试通过后再同步移植到 faijs 并更新对拍夹具。

### 1.3 范围外（本轮不做）

- 渲染/截图类脚本（`render_canvas.py`、`section_raster.py`、`section_wireframe.py`、`render_edges.py` 等）：web 端用视口截图取证，不迁移。
- 把 STEP 文本分析做成 `.fai.js` 脚本内的 `cad.*` op：文本/summary 是宿主查询（AI 工具/库函数），不是建模算子，不做成 `defineOp`。
- 若未来出现「无 OCCT 宿主」（如小程序）必须算 band 截面的需求，再单独评估纯 JS 2D 布尔依赖 + 拟合器移植；本轮无依据不做（见 §8 Q3）。
- app_faicad 的 web AI 工具注册（`step_geometry` / `step_bands`）属另一仓库配套，见 §5 P3，不在本方案代码范围内。

---

## 2. 已完成 / 待完成盘点

### 2.1 已完成（可直接复用的现成基础）

| 现成基础 | 位置 | 说明 |
|---|---|---|
| P21 通用解析器 | `packages/core/src/step/p21-parser.ts` | 实体表、复杂实例、转义、诊断；`StepTextModel` 见 `parse-step-text.ts` |
| P 层几何抽取 | `packages/core/src/step/extract-step-geometry.ts` | `points3D`、`parametricPoints`、`curves`（含 SURFACE_CURVE 解引用、radius）、`faces`（kind + surfaceRef + 扁平 edgeRefs）、`solids`、`radii`、`units`、`diagnostics` |
| 文本摘要（AI 用） | `parse-step-text.ts` → `describeStepForAi` | 实体计数、单位、近似点包围盒、半径表 |
| 文本级比较/差异定位 | `step-compare.ts`、`section-wireframe-diff.ts`、`topology-diff.ts` | 已有 `compareStepBuffers`、`diffStepSections`、`locateStepTopologyDiff` |
| 截面数据契约与切面 | `api/sections/*`（`sections`、`sectionByPlane`、`profileFromRings`、`sectionsToJson`、`compareSections`） | `SectionSet` v1：环、`area`、`parent`、`isHole`、`notes`；`planeBasisOf`/`project2D`/`signedArea2D`/`pointInPolygon2D` |
| 穿环与内外环装配 | `api/section-face.ts`（`sampleEdge`、`chainLoops`、`collectSectionEdges`、`buildSectionFace`） | 环装配与孔分类的唯一事实源（新功能必须复用，禁止再写一份） |
| 内核原始解析参数 | `occt-wasm`（`OcctKernel.surfaceData` / `curveData`），faijs 内已在 `section-wireframe-diff.ts` 调用 | 含 `CurveData`（line/circle/ellipse/bspline + first/last）与 `SurfaceData`（plane/cylinder/cone/sphere/torus/bspline + placement 帧）；`sectionElementDistance` 已在用 `sweepDeg`（度）口径 |
| L1 引擎接口 | `brep/engine/primitives.ts` | 已有 `curveType`、`curveParameters(edge)→{first,last}`、`curvePointAtParam`、`surfaceType`、`surfaceNormal`、`uvBounds`、`getFaceCylinderData`（仅 radius）；**没有** `curveData`/`surfaceData` |
| 既有 `faceDetails` | `api/measure-query/index.ts` | 字段已留 `surfaceType/radius/axis/location/uvBounds/...`，但解析参数落不出来（`undefined`） |
| 跨宿主导出面 | `step/index.ts`、`env-agnostic.ts`、`index.ts`、`browser.ts`、`node.ts` | P 层纯文本函数走共享导出（12-13 设计 §6 既定口径） |
| 回归夹具位置 | `packages/fixtures/data/`（现有 `box_boss.step`、`cube5.step` 等）与 `packages/core/test/step/` | 现有 step 测试同目录组织 |

### 2.2 待完成

- ~~P0~~ ✔ 2026-12-18 完成：新模块 `step/step-geom.ts`、`step/analyze-geometry.ts`、`step/trimmed-curves.ts`（未改 `extractStepGeometry`，旧字段零变化）；夹具与 Python oracle 在 `packages/fixtures/data/step-reverse/`；测试 `packages/core/test/step/step-geom.test.ts`。
- ~~P1~~ ✔ 2026-12-18 完成：L1 `curveData`/`surfaceData` 与 occt/brepkit 适配；`faceDetails` 补齐 + 新 `edgeDetails`；`cad.sections` 增 `segments`（度）、`sectionsToJson` 段档、`profileFromRings exact`、`compareSections segmentsMatch`（§5 P1）。
- P2：`cad.bandProfiles` 及其格式化/摘要；faijs-step 三个 `.mjs` CLI；与 Python oracle 对拍（§5 P2）。
- P3：SKILL/README 切换、Python 标为参考 oracle（不冻结，可继续演进）、浏览器冒烟（§5 P3）；app_faicad web 工具面按 D4 暂不处理。

---

## 3. 对外 API 变更契约

### 3.1 P 层（纯文本解析，零内核；浏览器 / Node / 小程序同一实现）

> 全部返回**纯 JSON 可序列化**数据，可直接跨 worker `postMessage` 或喂 AI 工具；输入统一为 `StepGeometryInput = string | ArrayBuffer | Uint8Array | StepTextModel`。
> 导出位置：`packages/core/src/step/index.ts` 与 `packages/core/src/env-agnostic.ts`（同 `parseStepText` 路径，浏览器 / Node / 小程序同一实现）。

```ts
// 3.1.1 原始几何索引与查询（对应 stepgeom.py 的 StepModel 查询层）
// 现有 extractStepGeometry 保持不动（旧消费方零影响）；新索引走独立模块：
function buildStepGeomIndex(model: StepTextModel): StepGeomIndex   // points / vertexPoint / dirs / placements / vectors
//   / curves / edges / orientedEdges / loops / bounds / surfaces / faces（ReadonlyMap 索引，内部用）
stepModelOf(input)                                  // 接受 text / bytes / StepTextModel
stepRefsOf(value) / stepNumbersOf(value)
stepBasisInPlane(normal, ref?) -> { n, u, v }
stepFacePlane(index, surfaceRef, origin?) -> StepFacePlane | undefined
stepFaceSign(index, faceId) -> boolean
stepSurfaceInfo(index, surfaceRef, origin?) -> StepSurfaceReport
stepEdgePoly(index, edgeId, opts?: { samples?: number; origin?: Vec3 }) -> Vec3[]
stepChainLoop(index, loopId, opts?: { samples?: number; origin?: Vec3 }) -> Vec3[]
stepPolyArea2(points: Vec2[]) -> number
stepCapFaces(index, { axis: 'x'|'y'|'z'; origin?: Vec3; samples?: number }) -> StepCapFace[]
stepCylinderRadii(index, { axis: 'x'|'y'|'z'; origin?: Vec3 }) -> number[]
STEP_AXES   // { x: {ai:0,iu:1,iv:2}, y: {ai:1,iu:0,iv:2}, z: {ai:2,iu:0,iv:1} }

// 3.1.2 summarizeStepGeometry（对应 stepgeom.py summary）
function summarizeStepGeometry(input: StepGeometryInput): StepGeomSummary
interface StepGeomSummary {
  entities: number; points: number; edges: number; loops: number; faces: number; solids: number
  units: StepUnitRef[]
  bboxTextPoints?: { x: [number, number]; y: [number, number]; z: [number, number] }   // 仅文本点近似
  bboxNote: string
  faceTypes: Record<string, number>       // 'PLANE' | 'CYL' | 原始 STEP 类型名 | '?'（同 Python 词表）
  planeNormals: Array<{ normal: Vec3; count: number }>          // 按出现次数降序，4 位小数分组
  cylinderRadii: Array<{ radius: number; count: number }>       // 按次数降序，5 位小数分组
  cylinderAxes: Array<{ axis: number[]; count: number }>        // 按次数降序，4 位小数分组
  warnings: string[]
}
// 与 stepgeom.py summary 的差异：多 units / warnings 两个字段；entities 只计非 COMPLEX 实例（Python 扫描器口径）。

// 3.1.3 analyzeStepGeometry（对应 analyze_geom.py，JSON 与 geom.json 同构）
function analyzeStepGeometry(input: StepGeometryInput,
  opts?: { faces?: number[]; origin?: Vec3; file?: string }): StepGeomReport
interface StepGeomReport {
  file?: string
  point_count_3d: number
  bbox: { x: [number, number]; y: [number, number]; z: [number, number] }
  faces: Array<{
    id: number
    orient: 'T' | 'F'
    surface: StepSurfaceReport   // { type, surface?, origin?, axis?, radius?, major_radius?, minor_radius?, semi_angle? }；未解析 = { type: '?' }
    loops: Array<{ id: number; edges: StepGeomEdgeCurveReport[] }>
  }>
  cylinders: Array<StepSurfaceReport & { id: number }>
  circles: Array<{ id: number; radius: number | null; center: Vec3 | null; axis: Vec3 | null; uref: Vec3 | null }>
  trimmed_curves: TrimmedCurveEntry[]   // 透传 extractStepTrimmedCurves(...).curves
}
// 边记录（与 Python JSON 字段逐一同名）：
//   公共：edge, curve, type('LINE'|'CIRCLE'|null), v1, v2, p1, p2, oriented('T'|'F')
//   LINE 追加：point, direction（单位向量，9 位小数）
//   CIRCLE 追加：center, axis, u, v, radius, start_angle_deg, end_angle_deg, ccw_sweep_deg（全为度）

function formatAnalyzeGeometryReport(report: StepGeomReport): string   // 与 analyze_geom.py print_report 逐行同口径

// 3.1.4 extractStepTrimmedCurves（对应 stepgeom.py extract_trimmed_curves）
function extractStepTrimmedCurves(input: StepGeometryInput,
  opts?: { origin?: Vec3 }): { curves: TrimmedCurveEntry[]; warnings: string[] }
type TrimmedCurveEntry =
  | { kind: 'line'; start: Vec3; end: Vec3 }
  | { kind: 'arc'; center: Vec3; normal: Vec3; radius: number; start: Vec3; end: Vec3;
      startAngle: number; endAngle: number; ccw: boolean }   // 角度为度
```

口径：
- 字段名与角度单位（度）与 Python `analyze_geom.py --json` 保持一致，保证旧 `geom.json` 消费者（`bench/faijs/29_…/build29.mjs` 等）零改动可读；`--faces` 语义 = `opts.faces`。
- `summarizeStepGeometry` 与 `describeStepForAi` 不合并：前者是逐项几何摘要（回归 oracle 口径），后者是轻量 AI 摘要（已有字节上限与协议）。
- 与 Python oracle 的有意差异（均已在测试中显式处理）：
  1. `SEAM_CURVE` 包装解引用：`analyzeStepGeometry` 与 `extractStepGeometry` 一致，`SEAM_CURVE` 与 `SURFACE_CURVE` 都解到底层 LINE/CIRCLE；Python 只解 `SURFACE_CURVE`（对拍时按 Python 口径投影后再比，另设专项测试证明解引用生效）。
  2. `CONICAL_SURFACE`：按 STEP 语义同时输出 `radius` 与 `semi_angle`；Python `surface_info` 把 radius 误写进 `semi_angle`。
  3. 节点数为 null 时文本格式按 Python `_fmt` 规则输出 `-`；未解析曲线类型名按 Python 输出 `None`。

### 3.2 K 层（内核；浏览器与 Node 同源）

#### 3.2.1 L1 引擎接口新增两个可选读取方法（P1 已实现）

```ts
// brep/engine/primitives.ts（BrepEngineApi，可选方法：不支持返回 undefined，调用方降级不瞎猜）
curveData?(edge: BrepHandle): BrepCurveSnapshot | undefined
surfaceData?(face: BrepHandle): BrepSurfaceSnapshot | undefined

// brep/engine/types.ts（角度/参数保持内核原生弧度；BrepVec3 = { x, y, z }）
type BrepCurveSnapshot =
  | { kind: 'line'; point: BrepVec3; direction: BrepVec3; first: number; last: number }
  | { kind: 'circle'; center: BrepVec3; axis: BrepVec3; xDirection: BrepVec3; radius: number; first: number; last: number }
  | { kind: 'ellipse' | 'hyperbola'; center; axis; majorDirection; majorRadius; minorRadius; first; last }
  | { kind: 'parabola'; vertex; axis; xDirection; focal; first; last }
  | { kind: 'bspline'; bspline: BrepNurbsCurveData; first; last }
  | { kind: 'bezier' | 'offset' | 'other'; bspline?: BrepNurbsCurveData; first; last }

type BrepSurfaceSnapshot =
  | { kind: 'plane'; normal: BrepVec3; location: BrepVec3; xDirection?: BrepVec3; isDirect?: boolean }
  | { kind: 'cylinder'; radius; location; axis; xDirection?: BrepVec3; isDirect?: boolean }
  | { kind: 'cone'; refRadius; semiAngle; location; axis; xDirection?: BrepVec3; isDirect?: boolean }
  | { kind: 'sphere'; radius; location; axis?; xDirection?; isDirect? }
  | { kind: 'torus'; majorRadius; minorRadius; location; axis?; xDirection?; isDirect? }
  | { kind: 'bspline'; bspline: BrepNurbsSurfaceData }
  | { kind: 'bezier' | 'revolution' | 'extrusion' | 'offset' | 'other'; bspline?: BrepNurbsSurfaceData }
```

适配（实际实现）：
- occt：直转 `OcctKernel.curveData(asShape(edge))` / `OcctKernel.surfaceData(asShape(face))`（含 location 已应用；`surfaceData` 的 plane.normal **不带**面 orientation，朝外法向须用 `surfaceNormal(face,u,v)` 或按 `shapeOrientation` 翻）。
- brepkit：`getAnalyticSurfaceParams(face)` 能解析的面映射成 `surfaceData`（plane 的 `location = normal·d`；cone 的 `halfAngle` 是相对底平面的角，映射 `semiAngle = π/2 − halfAngle`、`location = apex`、`refRadius = 0`；sphere/torus 无 axis/xDirection 则不填）；非解析面返回 `undefined`。曲线无解析参数 getter：line 用两端点重参数化；circle 用三点外接圆 + 起点切向叉积重建轴向，再以端点/中点回代自检（不吻合即返回 `undefined`，不伪造数值）；ellipse/bspline 等返回 `undefined`。smlib 不实现可选方法（缺省字段）。
- 实测限制：brepkit 的 `sectionByPlane` 对曲面给出的是离散弦边（圆柱截面是 60 余条 line），因此 `cad.sections` 在 brepkit 下如实给出 `line` 段而非伪称圆弧；精确圆弧截面的能力在 occt 引擎。

#### 3.2.2 既有 op 补齐（P1 已实现）

- `cad.faceDetails(shape)`：既有 `radius`（cylinder/sphere）、`axis`（cylinder/cone/sphere/torus）、`location` 从 `surfaceData` 填出；新增 `normal`（`uvBounds` 中心处 `surfaceNormal`，已含面 orientation 的朝外单位法向，`[x,y,z]`）与 `params`（JSON 友好 `FaceParams`：向量一律 `[x,y,z]`，`semiAngle` 仍为内核原生弧度）。无 `surfaceData` 的引擎（smlib）只给 `index/surfaceType/area/normal`。仅增字段，旧字段与顺序不变。
- 新 `cad.edgeDetails(shape)`：逐边返回 `{ index, curveKind, p1, p2, a, b, curve? }`；`p1/p2 = curvePointAtParam(edge, a/b)`（与内核参数方向一致，不因面 orientation 翻转），`a/b` 为参数域，`curve` 为 JSON 友好 `EdgeCurveParams`（向量 `[x,y,z]`，`first/last` 弧度）。已登记进符号表、ops-api-inventory、api-namespace（`cad.edgeDetails`）与 `MEASURE_OP_NAMES`。

#### 3.2.3 `cad.sections` 契约升级（v1 扩展：增 `segments`，P1 已实现）

```ts
interface SectionRing {
  pts: Point2[]            // 原样（离散折线，向后兼容）
  isHole: boolean; parent: number; area: number; centroid: Point2
  segments?: SectionSegment[]   // 新增：与环同向的精确基元（平面 2D，基 = SectionSet.plane.u/v）
}
type SectionSegment =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'arc';  cx: number; cy: number; r: number; startDeg: number; endDeg: number; ccw: boolean }
  | { kind: 'other'; curve: SectionOtherCurveKind; x1: number; y1: number; x2: number; y2: number; spline?: SectionSpline2D }
type SectionOtherCurveKind = 'ellipse' | 'hyperbola' | 'parabola' | 'bspline' | 'bezier' | 'offset' | 'other'
interface SectionSpline2D { degree; poles: Point2[]; weights?: number[]; knots; multiplicities; periodic; rational; first; last }
```

- 角度用**度**（`atan2(...) * RADIAN`；`endDeg = startDeg ± sweepDeg` 不归一到 [0,360)，全圆为 ±360）。
- `segments` 来自交线边句柄的 `curveData`（`chainLoops` 的 `Loop.edgeRuns` 记录每条原始边及环向）；环反转时段循环序与每段方向（含样条控制点/knots 镜像反转）一并翻转，再轮转到"段起点中字典序最小者"开头。**注意**：`pts` 的起点仍按采样点最小，含圆弧时 `pts[0]` 可能是弧中段采样点，两者起点不一定重合（纯折线环完全一致）。
- `other` 类曲线如实标 kind；内核提供 NURBS 时附 `spline`（3D 控制点投影到 2D，仿射投影与 NURBS 求值可交换，结果精确）。
- 引擎无 `curveData` 能力时字段**缺省**（不是空数组），`pts` 照旧可用；该层 `notes` 记 `'segments-unavailable'`。
- `cad.sectionsToJson(sec, { fields })` 增 `'segments'`（只出段与环元数据、不带 `pts`）；`'all'` 两者都带；`'rings'` 不带段。环无段时不输出 `segments` 字段。
- `cad.profileFromRings(set, opts)` 增 `exact?: boolean`（缺省 `false`，行为不变）：`exact:true` 时用 `ring.segments` 生成精确轮廓段（line → line；arc → `centerSweepArc`，整圆拆成两段半圆；带 `spline` 的 other → `spline`），与 `resample > 0` 互斥（报 `E_SECTIONS_BAD_INPUT`）；环缺段或无 NURBS 数据的 other 段报 `E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE`。`buildProfileShape` 内部角度是弧度，故此处度 ÷ RADIAN。
- `cad.compareSections(a, b, opts)`：两侧环都有 `segments` 时给出 `levels[].segmentsMatch`（逐环逐段比 line/arc/other，弧比圆心/半径/起点角（mod 360）/有符号扫角/ccw；容差 `segmentTol` 缺省 1e-6），并计入 `pass`；两侧都无段时字段缺省、行为不变。

#### 3.2.4 新 op：`cad.bandProfiles(shape, opts)`（section_profiles.py 的 faijs 版）

```ts
function bandProfiles(shape: Shape, opts: {
  axis: 'x' | 'y' | 'z'          // 必填，不设历史默认 'y'（SKILL 已把它列为坑）
  origin?: Vec3                  // local = world + origin，同 Python --origin；缺省 [0,0,0]
  areaTol?: number               // band 恒定判定相对容差，缺省 1e-4（同 Python）
  checkLevels?: number[]         // band 内检查位，缺省 [0.25, 0.5, 0.75]（同 Python）
}): BandProfileSet
```

`BandProfileSet`（字段与 `profiles.json` 同构，外加坐标基与版本字段）：

```ts
interface BandProfileSet {
  v: 1
  unit: 'mm'
  angleUnit: 'deg'               // arc 的 a1/a2 为度（用户拍板 D3：全部角度用度；字段名与 profiles.json 保持一致）
  plane: { u: Vec3; v: Vec3 }    // 2D 坐标基，显式给出（映射见表，防口径漂移）
  axis: 'x' | 'y' | 'z'
  origin: Vec3
  radii: number[]                // 轴平行圆柱半径词表（去重升序）
  bands: Array<[number, number]> // local 坐标区间，升序
  islands: Record<string, Array<{
    area: number
    areaExact: true
    outer: BandSeg[]
    holes: BandSeg[][]
  }>>
  band_checks: Array<{
    band: number; range: [number, number]; method: 'kernel'
    levels: number[]; areas: number[]
    constantCrossSection: boolean
    maxRel: number; reasons: string[]
  }>
  warnings: string[]
}
type BandSeg =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'arc'; cx: number; cy: number; r: number; a1: number; a2: number; ccw: boolean }
  | { kind: 'other'; curve: 'ellipse' | 'bspline' | 'other'; x1: number; y1: number; x2: number; y2: number }
```

- `segments` 由 band 中截面（`sectionByPlane`）交线的 `curveData` 投影到 `(u, v)` 直接得到；**不经采样、不拟合、不做顶点吸附**。
- 外环/孔分类复用 `section-face.ts` 的穿环与孔装配（同源，不另写一份）；`area` 用解析 Green 积分（弧段解析式）计算，并与内核截面面积校核。
- 引擎无 `curveData` 时按「无回退」原则**报错**（`E_BAND_PROFILES_NO_CURVE_DATA`，hint 指向 occt 引擎），绝不悄悄退回折线拟合。
- 结果规范化（便于对拍）：islands 按面积降序；每个 ring 的 segs 起点归一到 (u,v) 字典序最小顶点（与 `sections` 契约的起手口径一致）；seg 方向沿环一致。
- 同附 `formatBandProfilesSummary(set, opts?)`（简洁文本/表格）与按 band、按 island 的分页切片函数，供 AI 工具输出受字节上限控制（29 号案例 `py.json` 单份 908 KB，绝不能整份回灌模型）。

### 3.3 faijs-step CLI 切换

- 新增 `scripts/step_geom.mjs`、`scripts/analyze_geom.mjs`、`scripts/band_profiles.mjs`：Node 薄包装（读文件 → `parseStepBuffer` / 内核 `importStep` → core 函数 → 落 JSON/文本），命令行参数与输出字段与现有 `.py` 完全兼容（如 `--axis/--origin/--json/--outdir/--faces/--txt`）。
- Python 三个 `.py`：**保留为独立参考 oracle（不冻结、不删）**，用于（a）回归夹具生成（b）独立复核（c）与 TS 实现的双路径交叉核对；需要能力增强或功能变更时仍可先改 Python、测试通过后移植到 JS/faijs。

---

## 4. 关键口径（必须写死，防止实现漂移）

| 项 | 口径 |
|---|---|
| 坐标偏移 | `local = world + origin`（同 Python `StepModel.loc`）；`origin` 缺省 `[0,0,0]` |
| 2D 截面基（bandProfiles） | 沿用 Python `AXES`：`axis x → (u=+Y, v=+Z)`；`axis y → (u=+X, v=+Z)`；`axis z → (u=+X, v=+Y)`。**注意**：`cad.sections` 的 `planeBasisOf` 对 `axis y` 给出 `v = -Z`，与 Python 相反，二者不可混用；`bandProfiles` 结果里显式写 `plane.u/plane.v` |
| 弧角 | **全部用度**（D3）：`bandProfiles.arc.a1/a2` 与 `cad.sections.segments.arc.startDeg/endDeg` 都是度；任何由 `atan2` 等得到的弧度必须经 `x * RADIAN`（`RADIAN = 180 / π`）换算。字段名 `a1/a2` 与 profiles.json 保持一致，`angleUnit: 'deg'` 显式声明单位；`build_from_profiles.mjs` 消费新输出时删除 `* RAD2DEG` 换算 |
| `ccw` | 在 `(u, v)` 2D 坐标系内按 a1→a2 增大方向为 true（不依赖 3D 右手性） |
| band 检查 | `band_checks` 由内核同一实体在 band 内 `checkLevels` 截面面积给出（等价 Python 调 `section_area.mjs`，不再起子进程）|
| 环/孔分类 | 复用 `api/section-face.ts`（`chainLoops` + `classifyLoops`），与 `cad.sections` 同一份事实 |
| 大坐标归一化 | 复用 `sections.ts` 的 A1 策略（包围盒中心 >1000 mm 先平移归一化再求交，结果平移回来） |
| 非 line/circle 交线 | 如实标 `other`（含 kind 名），不强行当圆弧；`exact` 轮廓路径对应输出 bspline 段（`cad.profile` 已支持 bspline，见 15 号案例修正） |
| 无回退 | 缺引擎能力就报错/缺省字段，不静默降级成拟合或近似（"无回退"只约束内部逻辑，输入容错仍按既有宽容口径） |

---

## 5. 执行计划（P0–P3）

### P0 — P 层文本取证能力补齐（纯 TS，无内核、无新依赖）✔ 2026-12-18 已完成

**实际交付**
1. `packages/core/src/step/step-geom.ts`：`buildStepGeomIndex` 与查询层（`stepFacePlane` / `stepFaceSign` / `stepSurfaceInfo` / `stepEdgePoly` / `stepChainLoop` / `stepPolyArea2` / `stepCapFaces` / `stepCylinderRadii` / `stepBasisInPlane` / `stepModelOf` / `stepRefsOf` / `stepNumbersOf` / `STEP_AXES`）+ `summarizeStepGeometry`。
2. `packages/core/src/step/analyze-geometry.ts`：`analyzeStepGeometry`、`formatAnalyzeGeometryReport`（LINE/CIRCLE/其他曲线、曲面参数、cylinders/circles 词表、`faces` 过滤、`origin`、`file`）。
3. `packages/core/src/step/trimmed-curves.ts`：`extractStepTrimmedCurves`（LINE/CIRCLE、点/参数 `PARAMETER_VALUE` trim、`origin`、warnings）。
4. 导出：`step/index.ts` 与 `env-agnostic.ts`（`extractStepGeometry` 未改，旧字段零变化，无快照改动）。
5. 夹具与 oracle：`packages/fixtures/data/step-reverse/`——`box_boss.step`、`cube5.step`、`Dir_A.step`（SURFACE_CURVE + B_SPLINE_CURVE）、`Pneu_rebuilt.step`（TOROIDAL_SURFACE + SEAM_CURVE 包裹的 CIRCLE），各自 `.stepgeom.json` / `.geom.json` 由 Python `stepgeom.py` / `analyze_geom.py` 生成并入库（`box_boss` / `Pneu_rebuilt` 另有 `.geom.txt` 文本报告 oracle）。
6. 测试：`packages/core/test/step/step-geom.test.ts`（含 `step-oracle-helpers.ts`）——原 Python 回归夹具（2D 参数点、`-1.E-01` 实数、TRIMMED_CURVE、unsupported-basis）、原始索引/端帽/半径查询、4 件 golden 对拍（summary + analyze JSON + 文本报告）、face 过滤、`origin` 偏移、SEAM_CURVE 解引用专项。

**验收结果**
- 4 个样件 `analyzeStepGeometry` 与 `analyze_geom.py --json` 逐字段一致（数值容差经 JSON 规范化后 1e-5），`summary` 与 `stepgeom.py --json` 逐项一致，文本报告与 `print_report` 逐行一致（SEAM_CURVE 边按 Python 未解引用口径投影后比对，另设专项测试断言解引用生效）。
- 与 Python oracle 的有意差异见 §3.1 口径（SEAM_CURVE 解引用、CONICAL radius/semi_angle、summary 多 units/warnings、entities 只计非 COMPLEX）。
- `step` 全量测试、ESLint、`verify-export-jsdoc`、分层检查通过。

### P1 — 内核解析参数读面 + `cad.sections` 精确段 + `faceDetails`/`edgeDetails` ✔ 2026-12-18 已完成

**实际交付**
1. L1：`brep/engine/types.ts` 增 `BrepCurveSnapshot` / `BrepSurfaceSnapshot` / `BrepNurbsSurfaceData`；`primitives.ts` 增可选 `curveData?` / `surfaceData?`。`occt-kernel/occt-primitives.ts` 直转 `k.curveData` / `k.surfaceData`；`brepkit-kernel/brepkitKernel.ts` 由 `getAnalyticSurfaceParams` 映射 plane/cylinder/cone/sphere/torus，line/circle 由求值精确重建（带自检），其余返回 `undefined`；smlib 不实现。
2. `api/measure-query/index.ts`：`faceDetails` 补齐 radius/axis/location，新增 `normal` / `params`；新增 `edgeDetails`（连同类型 `FaceParams` / `EdgeDetail` / `EdgeCurveParams` 经 api/index、api-namespace 导出；符号表、ops-api-inventory 中英手册、`MEASURE_OP_NAMES` 已同步）。
3. `api/sections/contract.ts` + `segments.ts` + `sections.ts` + `section-face.ts`：`SectionRing.segments`（`Loop.edgeRuns` → `curveData` → 2D `line/arc/other`，弧角为度；`normalizeRings` 随环翻转/轮转段；无 `curveData` 的层 `notes: ['segments-unavailable']`；`pts` 与既有穿环/排序逻辑不变）。
4. `api/sections/sections-to-json.ts` 增 `'segments'` 档；`api/sections/profile-from-rings.ts` 增 `exact?: boolean`（line / centerSweepArc（整圆拆两半）/ spline，与 `resample` 互斥，缺段报 `E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE`）。
5. `api/sections/compare.ts`：`segmentTol` 选项 + `levels[].segmentsMatch`（两侧都有段时参与 `pass`）。
6. 测试：`packages/core/test/api/sections-exact.test.ts`（19 tests）——occt `faceDetails`/`edgeDetails` 解析值、occt `sections` 的 box/cylinder/带孔板 segments（面积/圆心/半径/扫角/ccw）、sectionsToJson 三档、`profileFromRings exact` 成面面积、`compareSections` 段比对、`normalizeRings` 段翻转/轮转/样条反转；brepkit 下 faceDetails/edgeDetails 一致性与截面段如实输出。

**验收结果**
- box/带圆孔板/圆柱的 `sections().segments` 解析值误差 ≤ 1e-9（测试断言圆心/半径/扫角/面积）；`profileFromRings({exact:true})` 面积与解析值（πr²、200−4π）一致到 1e-6。
- `faceDetails` 旧回归（`shape-introspection.test.ts` 15 tests）与 `sections-brep.test.ts`（19 tests）、`entry-boundary.test.ts`（6 tests）全绿。
- 文档门禁（ops-api-inventory / script-face-jsdoc / export-jsdoc / doc-refs / md-wrap / md-links / type-equiv / translation-pairing / doc-typecheck）、分层检查、ESLint 通过。
- **延后到 P2**：与 `profiles*.json` 的逐层弧参数对拍（需 Python oracle 与具体样件夹具，与 P2 的 bandProfiles 对拍一并做）；P1 以解析真值验证单层精确段。

### P2 — `cad.bandProfiles` 与 CLI 对拍 ✔ 2026-12-18 已完成

**实际交付**

1. `packages/core/src/api/band-profiles/`：`types.ts`（`BandProfileSet` / `BandSeg` / `BandProfilesOptions` 等）、`band-profiles.ts`（`bandProfiles`）、`summary.ts`（`formatBandProfilesSummary`、`sliceBandProfiles`）、`index.ts`；已接 `api-namespace.ts`（`cad.bandProfiles` / `cad.sliceBandProfiles` / `cad.formatBandProfilesSummary`）、`api/index.ts`、`env-agnostic.ts`。实现要点：`radii` 取轴向平行 cylinder 的 `surfaceData`，`bands` 取轴向法向 plane 的 `location`；每 band 中截面走 `collectSectionEdges → sampleEdge(0.05) → chainLoops → loopSegments`（按 `plane.u/v` 投影，`ctx.normal = u×v`），`mergeBandSegs` 合并共线 line 与同圆同向 arc（解决 OCCT 圆柱缝线把圆弧拆两段）；分岛按嵌套树**深度奇偶**（even 为外环 CCW，odd 为父外环的孔 CW，孔内 even 另起独立岛）；面积为解析 Green 积分；环起点轮转到段起点字典序最小；`band_checks` 用 `measureSectionArea`（缝面失败回退折线净面积并标 `areaExact:false`→`unverified` / `area-not-exact`）。
2. `packages/core/test/api/band-profiles.test.ts`（9 tests）：box_boss.step（axis z 两 band、R30 整圆弧、面积 18000/900π、Green 守恒、原点平移、`checkLevels`、axis y 基与 8 段矩形并集）、圆锥 band（`constantCrossSection=false` 与警告）、参数/能力错误码、summary/分页；brepkit 子集（圆柱：radii/bands/band_checks 可算，截面如实给离散 line 弦边，面积近似 πr²）。
3. `packages/core/test/browser-host/band-profiles-browser.test.ts`（2 tests）：浏览器入口 `parseStepBuffer(ArrayBuffer)` → `analyzeStepGeometry`；`createBrowserPorts` + 内存 `assets.resolveFile` 驱动脚本 `cad.import_step` → `cad.sections`（`segments` 4 段）→ `cad.bandProfiles`（bands/radii/islands/band_checks），并验证 `formatBandProfilesSummary` / `sliceBandProfiles` 从 browser 入口可用。
4. `faijs-step/scripts/`：`band_profiles.mjs`（Node 薄包装，CLI 参数与 `.py` 兼容；旧拟合参数接受但忽略；auto kernel-check 调 `cad.bandProfiles`；`--strict-prism` 非恒定退出 2）、`compare_band_profiles.mjs`（oracle radians→deg 归一化后逐字段对拍，输出 `{ok,diffs,summary}`）、`step_geom.mjs`、`analyze_geom.mjs`（Node 薄包装，复用 core 的 `summarizeStepGeometry` / `analyzeStepGeometry` / `formatAnalyzeGeometryReport`）、`build_from_profiles.mjs`（删除 `RAD2DEG`，arc 直接吃度，要求 `angleUnit === 'deg'`）。

**验收结果**

- **oracle 对拍全绿**（`Dani_GT` 三件轴 y；`compare_band_profiles.mjs <oracle profiles.json> <新 profiles.json>`，退出码 0）：
  - Box_wires（origin 57.5,160,647.5）：`ok=true bands=4 islands=16/16 segments=200/200 diffs=0`
  - Grid_box（origin 45.1937785989173,140,628.309357147566）：`ok=true bands=2 islands=5/5 segments=311/311 diffs=0`
  - Cover_box_wire（origin 57.5,160,647.5）：`ok=true bands=2 islands=7/7 segments=44/44 diffs=0`
  旧 oracle 无 `angleUnit` / `band_checks`（且 Grid_box band1 有 `holes: []` 空孔）；compare 把 oracle 弧角 radians→deg、过滤空孔、按面积+ringKey tie-break，oracle 缺 `band_checks` 时跳过该项。P1 延后的「profiles 逐层弧参数对拍」随本项一并完成（圆心/半径/角度/扫角一致到 1e-6/1e-5 容差）。
- **`--strict-prism` 可复现差异**：Box_wires 退出 0（4 段 `constantCrossSection=true`）；Grid_box 退出 2（band0 true，band1 `unverified` / `area-not-exact`：中截面缝面失败，`cad.sections` 同样 `face-stitch-failed` ringCount 71）；Cover_box_wire 退出 2（band0 `constantCrossSection=false` maxRel 0.2272：level 17.5 area 1043.49 vs 20/22.5 area 806.40，原件端帽只有 15/25/28.6，说明该段本身非棱柱；band1 `unverified` / `area-not-exact`）。
- **端到端重建**：`band_profiles.mjs` 生成 Box_wires 新 profiles（deg）→ `build_from_profiles.mjs --world -57.5,-160,-647.5 --run --export` 成功生成 `rebuilt.step`（16 islands，解析体积合计 62154.100476，bbox/面边数正常）。与原件 `compare_steps.mjs` 结果 `GEOMETRY_EQUIVALENT_UNVERIFIED`（exit 2）：volume diff 0.00312576 mm³ = 5.03e-6%（<0.01% 阈值通过）、bbox maxDiff 7.1e-15、COM maxDiff 3.3e-7 均通过；boolean B−A = 3.125e-3 mm³ > 0.001 阈值故判 divergent。**根因不在本次迁移**：Python 旧 oracle 与新内核 profiles 的解析体积都等于 62154.100476，而原件 OCCT 体积为 62154.09735，残差来自原件自身几何/公差；加 `--allow-unverified-boolean` 退出 0（状态仍为 unverified）。Grid_box / Cover_box_wire 因非棱柱/缝面失败属真实行为，strict-prism 正常拒绝生成。
- **CLI 薄包装与 Python 的差异（有意/语义等价）**：`step_geom.mjs` 与 `stepgeom.py --json` 字段集与数值一致，仅 `plane_normals` 键顺序（Python `Counter.most_common` 降序，且键字符串保留 `-0.0`）与负零格式化不同，数值向量语义相等；`analyze_geom.mjs` 对 `SEAM_CURVE` 包裹的边解引用给出 `type/point/direction`（P0 的有意增强，Python 留 untyped），与 P0 golden 的 `projectSeamCurvesForOracle` 口径一致。
- **测试与门禁**：`band-profiles.test.ts` 9 tests、`band-profiles-browser.test.ts` 2 tests 全绿；`gen-ops-api-inventory`（含 `--check`）、`gen-symbol-table`、`gen-api-dts`、`verify-script-face-jsdoc`、`verify-export-jsdoc`、`verify-doc-refs`、`verify-md-wrap`、`verify-md-links`、`verify-type-equiv`、`verify-translation-pairing`、`doc-typecheck`、`check-lib-layering`、`check-api-test-coverage`、ESLint 全通过。

### P3 — 流程切换与文档（配套）✔ 2026-12-18 已完成

**实际交付**

1. `faijs-step/skills/step-reverse-engineering/SKILL.md`：推荐取证命令切到 `step_geom.mjs` / `analyze_geom.mjs` / `band_profiles.mjs`；`stepgeom.py` / `analyze_geom.py` / `section_profiles.py` 标为参考 oracle（不冻结：需要能力增强/功能变更时仍可改 Python，测试通过后同步移植到 faijs）；能力速查补 `sections` 精确 `segments`、`bandProfiles`（`formatBandProfilesSummary` / `sliceBandProfiles`）、`faceDetails` / `edgeDetails`；备注新输出角度为度与 `build_from_profiles.mjs` 只吃 `angleUnit:'deg'`。
2. `faijs-step/scripts/README.md`：端到端流水线与 1_87 批次命令切到 `.mjs`；新增 `step_geom.mjs` / `analyze_geom.mjs` / `band_profiles.mjs` / `compare_band_profiles.mjs` 索引；三份 Python 脚本标为参考 oracle（可继续演进：先改 Python + 测试通过，再移植到 faijs）并写清用途；依赖说明补 core dist 能力与 `deg` 口径。
3. `faijs/docs/op-index.zh.md` 与 `op-index.md`：量测表新增「精确截面段（`sections...segments`）」「band 截面轮廓（`bandProfiles` / 汇总 / 切片）」；子形状表补 `faceDetails` 解析面参数与 `edgeDetails`；`op-index.i18n.yaml` 配对哈希已重录。`ops-api-inventory.*` 已由 `gen-ops-api-inventory` 自动生成（含 `bandProfiles` / `sliceBandProfiles` / `formatBandProfilesSummary` / `edgeDetails` 与 `sections` / `faceDetails` 新字段）。
4. app_faicad web 工具面按 D4 不排期。

**验收结果**

- `faijs-step` 三份 Python 脚本本次未改，输出与迁移前一致；`band_profiles.mjs` / `step_geom.mjs` / `analyze_geom.mjs` 薄包装已与 Python oracle 对拍（见 P2 验收）。
- `faijs` 文档门禁通过：`verify-translation-pairing`、`verify-md-wrap`、`verify-md-links`、`verify-doc-refs`、`gen-ops-api-inventory --check`。
- **演进约定（非冻结）**：`stepgeom.py`、`analyze_geom.py`、`section_profiles.py` 继续作为独立参考 oracle；需要能力增强或功能变更时仍可修改 Python 脚本，先在 Python 侧补测试并跑通，再同步移植到 faijs 的对应 TS 实现与 `.mjs` 包装，并更新对拍夹具。

---

## 6. 不迁移清单与理由

| 不迁移项 | 理由 | 替代 |
|---|---|---|
| `stepgeom.py` 的 `parse_entities`/正则实体扫描 | `p21-parser.ts` 已覆盖且更健壮（复杂实例、转义、诊断） | 复用 |
| `section_profiles.py` 的 shapely 布尔（`_cap_polys`/`region_at` 的 union/difference） | 2D 布尔只解决「只有端盖多边形」的历史限制；内核 band 中截面直接给真截面 | `sectionByPlane`（K 层） |
| `dp_simplify` / `circle_from_3` / `_arc_ok` / `_arc_dir` / `ring_segments` / `merge_circle_runs` / `_inter_pa_pb` / `snap_ring` / `consolidate_runs` / `_densify` | 折线→基元拟合引入采样与吸附误差、调参与耗时；内核 `curveData` 直出精确解析边，误差为零 | 内核 `curveData` + 解析 Green 面积 |
| `render_canvas.py` / `section_raster.py` / `section_wireframe.py` / `render_edges.py` | 渲染类，web 端以视口截图取证 | app_faicad 视口 |
| `profiles_to_faijs.py` 等旧代码生成器 | `build_from_profiles.mjs`（本就是 JS）可继续消费 `BandProfileSet`；web 场景 AI 直接写 `.fai.js` | 保留 `.mjs` |
| 其余脚本（`face_overview.py`、`slice_profile.py`、`profile_pappus.py`、`face_axial.py` 等） | 本轮需求外；不成熟的功能可在后续按同一 P/K 分层模式逐个评估 | 视需求排期 |

---

## 7. 风险与待确认

1. **`profiles.json` 同构 vs 新契约**：`bandProfiles` 采用「字段与 profiles.json 同构 + 额外 `v/unit/angleUnit/plane/axis/origin`」；`bands/islands/radii/band_checks/warnings` 语义与排序口径固定为 §4。若希望彻底弃用 profiles.json 旧字段名（如把 `a1/a2` 改度为 `startDeg/endDeg`），请在 P2 前提出——代价是 `build_from_profiles.mjs` 和 bench 产物要改。
2. ~~**双角度口径**~~（已拍板 D3）：全部输出角度用度——`cad.sections.segments` 与 `bandProfiles.arc` 都是度；弧度一律 `值 * RADIAN` 换算。`build_from_profiles.mjs` 在 P2 同步删除 `* RAD2DEG` 换算（读取 `angleUnit: 'deg'` 的新输出）。
3. **`bandProfiles` 的引擎依赖**：默认要求 occt 引擎（有 `curveData`）；brepkit 若无解析曲线能力会报 `E_BAND_PROFILES_NO_CURVE_DATA`。若需要 brepkit 也跑通，需要给 brepkit-wasm 补圆/直线解析提取（另立小需求）。
4. **`profileFromRings({exact:true})` 与 bspline 段**：依赖 `cad.profile` 的 bspline 段在放样中的数值稳定性（15 号案例已修）；实施时需给「带非解析侧面的件」补一条测试。
5. **数据体量**：单份 `bandProfiles` JSON 可达数百 KB（29 号 `py.json` 908 KB）。P2 的 `formatBandProfilesSummary`/分页切片是 web AI 工具能用的前提，必须与实现一起交付。

---

## 8. 用户拍板结果（2026-12-18，已定，不再待议）

- **D1**：同意「band 截面由内核精确截面取代 shapely 布尔+拟合（不移植拟合器）」，Python 三脚本保留作独立参考 oracle（不冻结，可继续演进）。
- **D2**：`bandProfiles` 输出保持 profiles.json 字段同构（drop-in 替换），`build_from_profiles.mjs` 同步适配。
- **D3**：全部角度用度；任何弧度必须 `值 * RADIAN` 换算；L1 `curveData`/`surfaceData`（+ `faceDetails` 补齐、新 `edgeDetails`）纳入 P1 一起做。
- **D4**：app_faicad web 工具面暂不处理（不排 P3）。