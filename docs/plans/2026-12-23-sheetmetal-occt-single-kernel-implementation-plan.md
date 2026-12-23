# 钣金库 OCCT 单内核重构实施计划

> 状态：实施中（P0、P1、P2 已完成；P3–P5 未开始）——进度明细与剩余工作见 §13
> 日期：2026-12-23（§13 进度更新于 2026-12-23，P2 完成）
> 基线：`@faicad/sheetmetal 0.52.1`（root `config.faijsVersion = 0.52.1`），`src/` 31 个源文件、`test/` 27 个测试文件；S-01～S-09 已落地（`2026-12-21-sheetmetal-library-development-plan.md`）
> 决策依据：`2026-12-21-sheetmetal-occt-unfold-rebuild-plan.md`（本项目钣金库与 FreeCAD_SheetMetal 的对比与重构建议）
> 配套规范：`docs/library-dev-guide.zh.md`（§2.11 平台声明）、`AGENTS.md`（版本流程、测试步骤）

## 0. 用户原话（逐字，最重要，方案以此为纲）

### 第 1 轮（2026-12-23，本方案指令）

> 请针对前面的钣金文档，请写一份新的实施计划方案文档。启用 OCCT 单内核重构，这是已经确定的结论。其他技术相关的问题，请自行分析，并给出最好的解决方案。

### 第 2 轮（2026-12-23，同一条指令再次发送）

> 请针对前面的钣金文档，请写一份新的实施计划方案文档。启用 OCCT 单内核重构，这是已经确定的结论。其他技术相关的问题，请自行分析，并给出最好的解决方案。

### 第 3 轮（2026-12-23，前序追问）

> 那么这份文档现在可以交给别人无歧义的实施了吗

### 第 4 轮（2026-12-23，文档更新指令）

> 请找的前几天写的一份关于本项目钣金库与freecad的钣金库的对比与重构的建议，你能找到这份文档吗？这份文档需要更新，因为后来本项目已经实现了变宽法兰等功能。

> 请继续完成未完成的任务。

### 第 5 轮（2026-12-21，需求源头）

> 本项目有一个很初级的钣金库，缺少很多功能，比如变宽法兰，曲面板料等。还有外来件展开、Hem 几何等。你可以参考../FreeCAD_SheetMetal目录下的代码仓库。我们能否借鉴这个仓库的算法和代码实现。这个FreeCAD_SheetMetal 的设计优势在于**紧贴 OCCT**：很多地方直接使用解析圆柱面、相切面判定、`revolve`、`extrude`、布尔和偏移，自己少造数学轮子，所以几何底子扎实。我们的钣金库也可以绑定occt，不支持smlib/brepkit等几何内核。
> 所以你需要做一个判断，是继续增强本项目的sheetmetal库，添加新的功能，还是全新写一个钣金库。是只支持occt，还是尽量兼容smlib。brepkit不再需要支持。
> 请在全面调研本项目和freecad的钣金库代码后，写一份钣金库的开发方案出来。明确后续的架构策略和开发计划。

后文全部从以上原话推导：**「启用 OCCT 单内核重构」是已确定结论，本方案不再讨论是否绑定 OCCT**；所有前序未拍板的技术问题由本方案 §1 逐项裁决并给出依据；§3～§7 给出可无歧义实施的接口与行为契约，§8～§9 给出阶段门与验收命令。

## 1. 已确定结论与本期裁决（无待拍板项）

| # | 议题 | 裁决 | 依据 |
|---|---|---|---|
| 1 | 内核策略 | **OCCT 单内核**。`packages/sheetmetal/package.json` 的 `faijs.lib.platform` 改为 `["occt"]`，`peerDependencies` 增加 `"occt-wasm": "^5.24.1"`；不兼容 smlib；不恢复 brepkit（仅保留 deprecated 类型面，不新增分支） | 用户已确定；`library-dev-guide` §2.11「platform 含 occt ⟹ 必须声明 occt-wasm peer」；范例 `packages/faijs-gears/package.json` |
| 2 | 内核取用面 | 业务代码只经 `src/kernel/occt.ts` 导出的双句柄 `{ l1, occt }`：`l1 = getBrepApi()`（L1 中立面），`occt = getOcctKernel()`（平台面）。库内禁止 `import 'occt-wasm'`、禁止调 `initOcctWasm`/`setOcctWasmInitFn`、禁止读 `getBackends()`；内核调用全部收敛在 `src/kernel/` | `library-dev-guide.zh.md` §2.11「库代码里禁止做的事」；范例 `packages/faijs-gears/src/kernel/gears.ts` |
| 3 | 重构方式 | **原地增强**：保留包名、公开导出、`types.ts` 外壳与 2D 制造链；新增 `kernel/analyze/unfold/author` 四层，旧模块按阶段替换，不整体重写、不删除旧测试 | 2026-12-21 对比结论 D1 已由 S-01～S-09 验证；27 个测试是回归 oracle |
| 4 | 展开真源 | 作者态 `unfold(part)` 与外来件 `unfoldForeignSolid(solid, opts?)` **共用 `src/unfold/unfoldSolid.ts` 的 V2 引擎**（面图展开），两者保持**同步**签名不变。旧 `layoutTree` 路径保留为内部对照 `unfoldLegacy`，不作为公开路径、不导出；P1 结束后作者态 `unfold` 不再调用旧路径 | 2026-12-21 对比结论 D4；消除「作者态与实体态两套算法」；L1/`getOcctKernel()` 原语均为同步调用 |
| 5 | 数据模型 | 只**新增可选字段**与新增导出类型，既有必填字段、既有导出签名、既有错误码、既有默认值全部不变。`BaseFlatSpec` 保持 `{length,width}`；新增判别联合 `BaseSpec = BaseFlatSpec \| ProfileBaseSpec \| CylindricalBaseSpec` | 现有 27 个测试与下游 CLI 依赖现有形状 |
| 6 | 版本 | 目标版本 **0.53.0**（全部改动为向后兼容新增，走 minor）。升版只能执行 `npm run set-version -- 0.53.0`，随后 `node scripts/check-lockstep.mjs`；禁止手改版本号与 `@faicad/*` range | `AGENTS.md`「版本号升级流程」 |
| 7 | 非可展面 | 默认返回 `validationError('NON_DEVELOPABLE', ...)`；仅当 `UnfoldOptions.allowApproximate === true` 才三角近似展开，并追加 `DEVELOPMENT_APPROXIMATE` 警告 | 避免把近似结果静默混入精确下料；警告码已存在 |
| 8 | Hem 型别 | 保持现有 4 型（`closed`/`open`/`teardrop`/`rolled`）公开类型不变，**不新增 `flat` 型**；移除 `CLOSED_HEM_HAIR` 与 ≤120° 子弧拆分，改为真实回转截面。`closed` 缺省内半径由「≈0」改为 `thickness/2`（0 半径回转产生退化尖点，0.5t 是平折的物理最小可行值） | 四型已覆盖 Flat 语义；新增型别只增加 API 分叉 |
| 9 | 实体→特征树 | 纳入本期（P4），新导出 `reconstructPart(solid, opts?)`；**不复用 `fromSolid` 名称**（现有 `fromSolid(solid, {kFactor}) → ForeignSolidHandle` 已是外来件展开入口） | 避免同名异义；现有导出不可改 |
| 10 | 许可 | clean-room：只借鉴算法思想、数学公式、OCCT API 用法；不复制 FreeCAD_SheetMetal 的源码、注释、函数名、文件结构；每个新增文件头注明参考来源与「独立实现」 | FreeCAD_SheetMetal 为 LGPL-2.1，本包 Apache-2.0 |
| 11 | 精度门槛 | 可展面面积相对误差 `< 1e-6`；边长度相对误差 `< 1e-6`；折弯带展开长与 BA 差 `< 1e-6`；round-trip 体积/表面积相对误差 `< 1e-5` | 2026-12-21 对比方案 §5.4 验收口径，作为硬门槛 |
| 12 | 近似与未支持面 | 外来件展开遇到非平面/圆柱/圆锥/可展直纹面：默认跳过并记 `UNSUPPORTED_FACE`（沿用现有行为），若该面是根面连通分量的必经节点则返回 `Result` 错误 `UNSUPPORTED_FACE`（保持输入不变） | 区分“可忽略的边角面”与“结构性不支持” |

本方案**没有待拍板项**；上述 12 条即实施口径。

## 2. 目标架构

### 2.1 分层

```
┌───────────────────────────────────────────────────────────────┐
│ L4 制造输出层（保留+升级）                                      │
│   dxfFns（line/arc/spline 分层）· nestFns · reportFns · validateFns │
├───────────────────────────────────────────────────────────────┤
│ L3 特征作者层（author/，原地迁移）                              │
│   base(rect/profile/cylindrical) · flange(直边/变宽/曲边) · contour│
│   · loft · hem(四型真实截面) · jog · relief · cutout · form · tab │
├───────────────────────────────────────────────────────────────┤
│ L2 展开引擎 V2（unfold/，新增）                                 │
│   unfoldSolid: 面图→生成树→逐面变换→2D 布局                      │
│   develop: plane / cylinder / cone / ruled                      │
│   outline: 外轮廓/孔/折弯线/切口（保留曲线边）                    │
├───────────────────────────────────────────────────────────────┤
│ L1 分析与内核层（analyze/ + kernel/，新增）                      │
│   analyze: faceGraph · thickness · bends · flatPanels · featureTree │
│   kernel: occt · surface · edge2d · tangent · topology · build  │
├───────────────────────────────────────────────────────────────┤
│ L0 数据模型与补偿（保留+扩展）                                   │
│   types.ts · allowanceFns · bendTableFns · materials            │
└───────────────────────────────────────────────────────────────┘
        公共入口：index.ts / api.ts / facade.ts（签名保持，只增不改）
```

### 2.2 目录结构（新增与迁移）

```
packages/sheetmetal/src/
  kernel/
    occt.ts        唯一内核入口：getSheetMetalKernel() → { l1, occt }；平台面方法白名单
    surface.ts     SurfaceProps 解析面属性、uvDomain、evalPoint/Normal
    edge2d.ts      EdgeCurve 解析、参数域、端点/切向/长度、平面参数反求
    tangent.ts     相切/配对解析判据 + 容差常量
    topology.ts    面/边枚举、共享边、面哈希身份、history 面映射
    build.ts       makeFace/extrude/revolve/sweep/loftShell/thicken/heal 薄封装
  analyze/
    faceGraph.ts   相切面图 + 根面连通分量
    thickness.ts   厚度估计（同心圆柱众数 + 平行平面距离）
    bends.ts       折弯带识别（同心圆柱对 + 折弯边 + 轴向范围 + 中心线）
    flatPanels.ts  平面面板配对（反平行 + 间距 == 厚度）
    featureTree.ts 实体 → 参数化特征树（P4）
  unfold/
    unfoldSolid.ts 主流程（唯一展开路径）
    transforms.ts  4×4 矩阵与 unbend 变换
    develop.ts     plane / cylinder / cone / ruled 的 2D 映射
    outline.ts     外轮廓/孔/折弯线/切口提取与分类
    sketch.ts      2D 段（line/arc/bspline）、去重、共线合并、小边清理
  author/
    base.ts        三型基板
    flange.ts      直边/变宽/曲边法兰（OCCT 构造）
    hem.ts         四型真实截面回转
    ...            其余特征渐进迁移（见 §8）
```

依赖方向：`kernel/` ← `analyze/` ← `unfold/`；`kernel/` ← `author/`；`unfold/` 不依赖 `author/`；`analyze/` 不依赖 `unfold/`、`author/`。L3 旧文件（`authorFns.ts` 等）在迁移完成前可调用新层，新层不得反向 import 旧文件（`author/base.ts` 例外，可 import `allowanceFns`/`angles`）。

### 2.3 平台声明与门禁

`packages/sheetmetal/package.json`：

```json
"faijs": {
  "autoLift": true,
  "lib": { "role": "library", "conformsTo": "faijs", "platform": ["occt"] }
},
"peerDependencies": {
  "@faicad/faijs": "^0.52.0",
  "occt-wasm": "^5.24.1"
}
```

- `platform` 非空后，装配期按库级 platform 解析内核；sheetmetal 的导出是普通 async 函数（非 `defineOp`），不需要逐函数 `kernel` 注解；若后续新增 `defineOp` op，必须显式写 `kernel: 'occt'`。
- 既有测试 `test/setup.ts` 已走 `initOcctWasm` + `registerOcctBrepEngine`（宿主职责），不需改动。
- 装配期校验与 `check-ghost-deps.mjs` 必须通过。

## 3. 内核层契约（`src/kernel/`）

### 3.1 `occt.ts`

```ts
export interface SheetMetalKernel {
  l1: OcctBrepEngineApi;          // getBrepApi()
  occt: SheetMetalOcct;           // getOcctKernel() 的白名单薄封装
}
export function getSheetMetalKernel(): SheetMetalKernel;
```

`SheetMetalOcct` 只允许下列方法（每个都是 `getOcctKernel()` 同名方法的直透，不改语义、不加第二套方言；`ShapeHandle` 在包内以既有 `Solid`/`Face`/`Edge` 别名表示）：

| 组 | 方法 |
|---|---|
| 面查询 | `surfaceType`, `surfaceData`, `getFaceCylinderData`, `uvBounds`, `uvFromPoint`, `pointOnSurface`, `surfaceNormal`, `classifyPointOnFace`, `projectPointOnFace`, `surfaceCurvature`, `getSurfaceArea`, `getSurfaceCenterOfMass`, `outerWire` |
| 边查询 | `curveType`, `curveParameters`, `curvePointAtParam`, `curveTangent`, `curveLength`, `curveData`, `getNurbsCurveData`, `curveSplit`, `projectPointOnEdge` |
| 拓扑 | `getSubShapes`, `subShapeCount`, `subShapeHashes`, `sharedEdges`, `adjacentFaces`, `edgeToFaceMap`, `downcast`, `shapeOrientation`, `isSame`, `hashCode` |
| 构造 | `makeVertex`, `makeLineEdge`, `makeArcEdge`, `makeCircleArc`, `makeEllipseArc`, `makeBSplineEdge`, `makeWire`, `makeFace`, `makeFaceOnSurface`, `makeNonPlanarFace`, `addHolesInFace`, `makeCylinder`, `makeCone`, `makeBox`, `extrude`, `revolve`, `loft`, `sweepPipeShell`, `sweepAdvanced`, `thicken`, `shell`, `offsetFaces`, `sew`, `sewAndSolidify`, `makeSolid` |
| 布尔与修复 | `fuse`, `cut`, `common`, `split`, `fuseAll`, `cutAll`, `unifySameDomain`, `simplify`, `fixShape`, `healSolid`, `removeDegenerateEdges`, `fixFaceOrientations` |
| 变换与量测 | `transform`, `translate`, `rotate`, `mirror`, `copy`, `distanceBetween`, `getBoundingBox`, `getVolume`, `getSurfaceArea`, `getLength`, `getCenterOfMass`, `containsPoint` |
| 带演化 | `cutWithHistory`, `fuseWithHistory`, `loftWithHistory`, `revolveWithHistory`, `transformWithHistory`（仅 `analyze/featureTree` 与 `build` 的 face 映射使用） |

库内其它文件禁止 import `@faicad/faijs/occt-kernel/occtKernel` 或 `@faicad/faijs/sdk` 的 `getOcctKernel`；`src/kernel/occt.ts` 是唯一导入点。`getSheetMetalKernel()` 不缓存内核实例（`getOcctKernel()` 本身是宿主单例），每次调用返回新包装对象。

### 3.2 `surface.ts`

```ts
export type SurfaceClass = 'plane' | 'cylinder' | 'cone' | 'torus' | 'bspline' | 'other';

export type SurfaceProps =
  | { kind: 'plane'; origin: Vec3; normal: Vec3 }
  | { kind: 'cylinder'; axisPoint: Vec3; axisDir: Vec3; radius: number; direct: boolean; uMin: number; uMax: number; vMin: number; vMax: number }
  | { kind: 'cone'; apex: Vec3; axisDir: Vec3; halfAngleRad: number; refRadius: number; uMin: number; uMax: number; vMin: number; vMax: number }
  | { kind: 'torus'; center: Vec3; axisDir: Vec3; majorRadius: number; minorRadius: number; uMin: number; uMax: number; vMin: number; vMax: number }
  | { kind: 'bspline'; uMin: number; uMax: number; vMin: number; vMax: number }
  | { kind: 'other'; rawType: string; uMin: number; uMax: number; vMin: number; vMax: number };

export function describeSurface(face: Face): SurfaceProps;
```

- `classifySurface(face)` 用 `surfaceType` 归一为 `SurfaceClass`（大小写不敏感，未知归 `'other'`）；`uvDomain` 用 `uvBounds`；平面法向取 `surfaceNormal(face, midU, midV)`；圆柱用 `getFaceCylinderData` + `surfaceData`/`surfaceNormal` 反推轴点与轴向（轴向 = 两相邻 v 采样点的连线方向，轴点 = 采样点沿径向回推 radius）；圆锥/圆环用 `surfaceData` 字段。
- 字段可得性由 P0 探针（§8 P0）逐项确认；若 `surfaceData` 不返回平面/圆锥/圆环的 `origin/normal/apex/halfAngle/轴` 字段，**必须在 core 增补**（见 §3.7），不得在 sheetmetal 用多点拟合代替解析查询（仅当 core 增补被否决时才允许退回采样，且要用 P0 测试记录）。
- 容差常量集中在 `kernel/tangent.ts` 导出：`GEOM_TOL = 1e-7`（mm）、`THICKNESS_TOL = 1e-6`（mm）、`TANGENT_ANGLE_TOL = 1e-6`（rad）、`MERGE_TOL = 1e-6`（mm）。

### 3.3 `edge2d.ts`

```ts
export type EdgeCurveKind = 'line' | 'circle' | 'ellipse' | 'bspline' | 'other';
export function edgeCurve(edge: Edge): {
  kind: EdgeCurveKind;
  first: number;
  last: number;
  length: number;
  start: Vec3;
  end: Vec3;
  mid: Vec3;
};
export function edgeTangentAt(edge: Edge, t: number): Vec3;
export function edgePointAt(edge: Edge, t: number): Vec3;
```

- 端点/中点由 `curveParameters` + `curvePointAtParam` 取（`t=first/mid/last`），长度用 `curveLength`。
- **2D 参数反求**（occt-wasm 5.24.1 无 `CurveOnSurface`/PCurve）：平面面用局部正交基 `(e1, e2)` 直接投影；圆柱面按局部轴系（`axisPoint/axisDir/axisX`）用 `u = atan2(横, 纵)`（按 `direct` 修正符号并归一化到 `[uMin,uMax]`）、`v = dot(p − axisPoint, axisDir)`；圆锥同理用半径比；BSpline 面沿边取 5 个采样点，用 `uvFromPoint(face, p)` 求 UV 后用三次/原阶重拟合或直接以 UV 折线（密度 16 段）进入 2D，并在 `diagnostics` 中记 `UV_POLYLINS`。
- 2D 段类型在 `unfold/sketch.ts` 定义（§5.3），`edge2d.ts` 不依赖 `unfold/`。

### 3.4 `tangent.ts`

```ts
export function facesTangent(a: SurfaceProps, b: SurfaceProps, probe?: { points: Vec3[]; normalsA: Vec3[]; normalsB: Vec3[] }): boolean;
export function facesOppose(a: SurfaceProps, b: SurfaceProps): { opposed: boolean; distance: number };
```

解析判据（按顺序，命中即返回）：

| 面类型对 | 判据 |
|---|---|
| plane–plane | 法向 `|dot| ≥ 1 − 1e-12` 且两面同向（`dot > 0`）且共面（b.origin 到 a 平面距离 ≤ `GEOM_TOL`）→ 相切；反向平行且间距 `> GEOM_TOL` → `facesOppose` 的配对候选（间距须等于厚度 ± `THICKNESS_TOL` 才算平板对） |
| plane–cylinder | 圆柱轴平行于平面（`|dot(axisDir, normal)| ≤ 1e-9`）且轴到平面距离与 `radius` 差 ≤ `GEOM_TOL` → 相切 |
| cylinder–cylinder | 轴线平行 `|dot| ≥ 1 − 1e-12`、轴线距离 ≤ `GEOM_TOL`、半径差 ≤ `GEOM_TOL` 且 `direct` 相同 → 相切延续；半径差 == `thickness` ± `THICKNESS_TOL` 且 `direct` 相反 → 折弯带内外皮配对 |
| cone–plane | 平面法向与圆锥轴夹角满足 `asin(|dot|) == 半顶角` ± `TANGENT_ANGLE_TOL`，且顶点到平面距离 = 0（顶点在平面内）或由该平面沿母线相切 |
| cone–cylinder | 同轴（轴距 ≤ `GEOM_TOL`，方向 `|dot| ≥ 1 − 1e-12`）且母线共线判据（`halfAngle` 与半径/轴向位置关系）满足 |
| torus / bspline / other | 退化到采样：共享边上取 `t = 0.25, 0.5, 0.75` 三点比较两面法向夹角 ≤ `TANGENT_ANGLE_TOL` 且点距 ≤ `GEOM_TOL`；否则不连边并记 `UNSUPPORTED_FACE` |

### 3.5 `topology.ts`

```ts
export function facesOf(solid: Solid): Face[];
export function edgesOf(face: Face): Edge[];
export function sharedEdgeList(a: Face, b: Face, solid: Solid): Edge[];
export function faceIndexMap(solid: Solid): Map<Face, number>;
export function faceSignature(face: Face, solid: Solid): { index: number; hash: number; area: number };
```

- 面身份：静态索引用 `getSubShapes('face')` 的下标；演化追踪用 `subShapeHashes`/`hashCode`（与 core `topology/naming` 同口径，不新造）。
- 共享边：`sharedEdges(faceA, faceB)` 直接返回；`edgeToFaceMap` 用于建立「一条边被哪两个面共享」的索引（恰有两个面祖先才算相切边候选）。

### 3.6 `build.ts`

只做薄封装并统一在失败时抛 `kernelError(code, message)`；每个包装保持 OCCT 原语语义：

```ts
export function makeWireFromEdges(edges: Edge[]): Wire;
export function makeFaceFromWire(wire: Wire): Face;
export function extrudeFace(face: Face, dx: number, dy: number, dz: number): Solid;
export function revolveFace(face: Face, axis: { point: Vec3; direction: Vec3 }, angleRad: number): Solid;
export function loftShell(wires: Wire[], ruled: boolean): Solid;   // 经 OcctBrepEngineApi.loftShell
export function thickenFace(face: Face, thickness: number, tolerance: number): Solid;
export function sweepProfile(profile: Face, spine: Wire): Solid;
export function healShape(shape: Solid): Solid;                    // fixShape → unifySameDomain → removeDegenerateEdges
```

### 3.7 core 补口（仅当 P0 探针发现缺口时才做）

若 `surfaceData`/`getFaceCylinderData` 无法给出 §3.2 所需的平面法向、圆柱轴点/轴向、圆锥顶点/半顶角，或无法从面+边取 2D 参数，则在 `packages/core/src/occt-kernel/occt-primitives.ts` 增加以下平台扩展方法，并在 `packages/core/src/brep/engine/primitives.ts` 的 `OcctBrepEngineApi` 声明，同时在 core 补测试：

| 方法 | 返回 | 用途 |
|---|---|---|
| `surfaceProps(face)` | `{ kind, origin?, normal?, axisPoint?, axisDir?, radius?, halfAngleRad?, apex?, uMin, uMax, vMin, vMax }` | 解析面属性一次取全 |
| `curveOnSurface(face, edge)` | `{ kind, points?: Vec2[], params?: number[] }` | 边在面上的 2D 参数曲线（PCurve） |

core 改动的最小验证集：`packages/core/test/occt/surface-props.test.ts`（存在则扩写）覆盖 plane/cylinder/cone/torus 各一例与 `curveOnSurface` 一条圆边；不跑全量回归。

## 4. 分析与折弯识别层（`src/analyze/`）

### 4.1 `faceGraph.ts`

```ts
export interface FaceNode { index: number; face: Face; surface: SurfaceProps; area: number; }
export interface TangentEdge { a: number; b: number; sharedEdges: Edge[]; }
export interface FaceGraph { nodes: FaceNode[]; edges: TangentEdge[]; }
export function buildFaceGraph(solid: Solid): FaceGraph;
export function rootComponent(graph: FaceGraph, rootFace?: number): { nodes: number[]; edges: TangentEdge[] };
export function selectRootFace(graph: FaceGraph, solid: Solid, opts?: UnfoldOptions): number;
```

- 边（相切连接）：对每对共享边恰为 2 个面祖先的面，调 `facesTangent` 判相切；相切则连一条 `TangentEdge`。
- 根面：`opts.rootFace` 给出索引或 `{ at, normal }`（取包含该点的面）；缺省取连通分量中面积最大的 `plane` 面；无平面面或找不到 → `err(validationError('NO_ROOT_FACE', ...))`。
- 单面体（无相切边）返回单节点图。

### 4.2 `thickness.ts`

```ts
export function estimateThickness(solid: Solid, graph: FaceGraph): Result<{ value: number; method: 'cylinders' | 'planes'; }>;
```

1. 优先级 1：所有 `cylinder` 面的同心对不同半径差（`|Δr| > GEOM_TOL` 且同轴同向），取 `Δr` 众数（容差 `1e-5`），样本数 ≥ 1 即采用。
2. 优先级 2：平面面两两反平行配对，取点到平面距离簇的众数。
3. 两者皆无 → `err(validationError('DETECTION_INCOMPLETE', ...))`。
4. 与调用方给出的 `thickness`（若 opts 有）差 > `THICKNESS_TOL` → 记 `DETECTION_INCOMPLETE` 警告并以实测值为准（不改输入实体）。

### 4.3 `bends.ts`

```ts
export interface BendBand {
  innerFace: number; outerFace: number;
  radius: number;            // 内半径
  angleDeg: number; angleRad: number;
  direction: 'up' | 'down';
  axisOrigin: Vec3; axisDir: Vec3;
  axialMin: number; axialMax: number;
  span: number;              // axialMax − axialMin
  centerline: { start: Vec3; mid: Vec3; end: Vec3 };
}
export function detectBends(solid: Solid, graph: FaceGraph, thickness: number): { bands: BendBand[]; diagnostics: SheetMetalWarning[] };
```

折弯带判据（全部满足）：`inner`/`outer` 为同轴圆柱（轴距 ≤ `GEOM_TOL`、`|dot| ≥ 1 − 1e-12`）、`|r_outer − r_inner| == thickness ± THICKNESS_TOL`、`direct` 相反、轴向投影重叠 `> GEOM_TOL`；`angleDeg = |uMax − uMin|`（弧度转度，范围 `(0, 359.9)`）；`direction` 由内圆柱法向相对轴线的位置判定（与现有 `authorPart` 的 up/down 口径一致：材料在外侧为 `up`）；中心线取中径 `r_mid = (r_inner + r_outer)/2` 的三点。非直折弯边（圆/样条曲边上的折弯带）在 P1 记 `NON_STRAIGHT_BEND` 错误（见 §5.4），P2 曲边法兰落地后放开。

### 4.4 `flatPanels.ts`

```ts
export interface FlatPanel { face: number; area: number; boundary: Edge[]; }
export function detectFlatPanels(solid: Solid, graph: FaceGraph, thickness: number): FlatPanel[];
```

判据：平面面两两反平行（`dot ≤ −1 + 1e-12`）、点到平面距离 == `thickness ± THICKNESS_TOL`、至少一侧内部采样点投影落入另一面；每对面取两侧各一块面板，配成「一块板的两个面」，布局时以其中一侧为代表（缺省取面积大的一侧）。

## 5. 解析展开引擎 V2（`src/unfold/`）

### 5.1 入口与选项

```ts
export interface UnfoldOptions {
  rootFace?: number | { at: Vec3; normal?: Vec3 };
  kFactor?: number;
  allowApproximate?: boolean;
  tolerance?: number;        // 默认 1e-6；不得小于 1e-8
}
export interface UnfoldResultV2 extends UnfoldResult {
  loops: Loop2D[];           // 闭合环集合（外轮廓 + 孔）
  outlineLoop: Loop2D;
  holeLoops: Loop2D[];
  bendLineSegs: BendLine2D[];
  diagnostics: UnfoldDiagnostics;
}
export function unfoldSolidV2(solid: Solid, opts?: UnfoldOptions): Result<UnfoldResultV2>;   // 同步
export function unfoldForeignSolid(solid: Solid, opts?: UnfoldOptions): Result<UnfoldResult>; // 同步，签名/返回形态不变

export interface UnfoldDiagnostics {
  rootFace?: number;
  faceCount: number;
  thickness?: { value: number; method: 'cylinders' | 'planes' };
  bendCount: number;
  timings: { totalMs?: number; [phase: string]: number | undefined };
  notes: string[];          // 如 'LEGACY_FEATURE_TREE'、'UV_POLYLINS'
}
```

`unfold(part, opts?)`、`unfoldForeignSolid(solid, opts?)`、facade `unfold()/flatPattern()/dxf()` **保持同步签名不变**：`getBrepApi()`（L1）与 `getOcctKernel()` 的方法本身是同步 JS 调用（不是 Promise），V2 引擎全程同步实现，不引入 Promise，也不允许在 `unfold` 路径调用 `authorFns`/`foldFns` 的异步 op。`opts` 仅追加可选字段（`rootFace?/allowApproximate?/tolerance?`），旧调用 `unfoldForeignSolid(solid)` 与 `unfoldForeignSolid(solid, { kFactor })` 行为不变。作者态 `unfold(part)`：`part.solid` 存在时走 V2；`part.solid === undefined`（纯手工构造、未经 `authorPart` 的 part）回退 `unfoldLegacy` 特征树布局并在 `diagnostics.notes` 记 `LEGACY_FEATURE_TREE`，不报错。

`UnfoldResult` 既有字段 `pattern/report/warnings` 必须全部填充；`UnfoldResultV2` 是它的超集，`unfoldForeignSolid` 返回的 `pattern` 来自 V2（`loops` 附加在 `pattern` 的新可选字段上，见 §7）。

### 5.2 流程（顺序固定）

1. `buildFaceGraph(solid)` → `thickness`（若 opts 有 `thickness` 则校验）→ `detectBends` → `detectFlatPanels`。
2. 建图：节点 = 面板（+ 折弯带的外侧/内侧代表面），边 = 相切共享边 / 折弯带连接；`rootComponent` 取根面所在连通分量。
3. 生成树：BFS 从根面出发，`fuse` 节点成树；非树边记 `SEAM_CUT` 警告。
4. 逐节点变换矩阵自根向叶累乘（§5.3）。
5. 每个节点把它所有的 3D 边（含孔、切口、曲线边）经其矩阵与 2D 参数映射落到根面平面。
6. 折弯带：由 `unbendTransform` 生成折弯矩形带 + 折弯线（中径线）。
7. `outline.ts` 分类：外轮廓（最大面积环）、孔（其余闭环）、切口（开放链）、折弯线；`sketch.ts` 清理（去重、共线合并、`MERGE_TOL` 小边合并）。
8. 面积/边长/BA 自检；生成 `FlatPattern`（`outline` 用 `makeWire` 在 z=0 平面构造，`bendLines` 用 `makeLineEdge`）与 `BendReport`。

### 5.3 变换数学

- 局部坐标系 `LCS`：在参考边中点、边方向 `x`、面法向 `z`、`y = z × x` 建 4×4（行主序 16 元素）。
- `bendAllowance`：`resolveBendAllowance(rule, thickness, angleRad)`（现有 `allowanceFns`/`bendTableFns`；priority: `allowance` > `deduction`（`BA = 2·OSSB·tan(angle/2) − deduction`，按现有口径）> `bendTableRef` > `(innerRadius + kFactor·thickness)·angleRad`）。
- `unbendTransform`：`T = Align⁻¹ · Rz(∓bendAngle) · Tz(±R) · Ty(BA) · Align`；`up` 取 `∓ = −`、`Tz(+R)`，`down` 取 `∓ = +`、`Tz(−R)`（与现有 `authorFns` 的 up/down 约定一致）。
- 圆柱带 2D 映射：`u` 为弯曲角、`v` 为轴向；`(u, v) → (v − vMin, (u − uMin)·BA / bendAngle)`，边上点按同一公式映射（line → line，arc → line/arc，bspline → 控制点线性缩放同阶 bspline）。
- 平面节点：仅刚体对齐到根面平面，保留全部原边（含孔、曲线边）。
- 圆锥面：展开为扇形，半径 = 母线长 `L(φ)`，展开角 `2π·sin α`；不可展（半顶角不满足或非回转面）→ `NON_DEVELOPABLE`。
- 可展直纹面：按母线族参数 `φ` 保长展开为条带；邻母线长度差导致不可展 → `NON_DEVELOPABLE`。

### 5.4 错误与警告

| code | 类型 | 触发条件 | 行为 |
|---|---|---|---|
| `NO_ROOT_FACE` | 错误 | 无平面面或指定根面不存在 | 返回 `err(validationError)`，输入不变 |
| `NON_DEVELOPABLE` | 错误 | 面为球/自由曲面/不满足可展条件 | 默认报错；`allowApproximate: true` 时三角近似 + `DEVELOPMENT_APPROXIMATE` 警告 |
| `UNSUPPORTED_FACE` | 警告/错误 | 面类型在 `plane/cylinder/cone/bspline` 之外；若在根分量必经节点 → 错误 | 同 §1 #12 |
| `DETECTION_INCOMPLETE` | 警告 | 厚度估计失败/面板未配对/折弯带不成对 | 尽量展开并警告；无法唯一确定根 → 错误 |
| `SEAM_CUT` | 警告 | 闭环折弯面图取生成树后存在非树边 | 在非树边处切开布局 |
| `DEGENERATE_LAYOUT` | 错误 | 展开后外轮廓面积 ≤ `MERGE_TOL²` 或包围盒宽/高为 0 | `err(validationError)` |
| `NON_STRAIGHT_BEND` | 错误 | 折弯带轴向不是直线（曲边折弯）且 P2 曲边能力未启用 | P1 报错；P2 放开 |

既有 warning 码 `DEVELOPMENT_APPROXIMATE` 直接复用（三角近似展开、样条曲边 16 段离散都发此码），不新增同义码。

### 5.5 验收指标（P1 结束时以测试断言固定）

- 面积：`|A_3d_developable − A_flat| / A_3d ≤ 1e-6`。
- 边长：每条 3D 边与 2D 映射后长度相对误差 `≤ 1e-6`。
- BA：折弯带 2D 宽度与 `resolveBendAllowance` 差 `≤ 1e-6`。
- 折弯线：到相邻平面边界的距离等于 BA ± `1e-6`。
- round-trip：`unfold → fold` 后体积/表面积相对误差 `≤ 1e-5`。
- 性能：10 面以内零件展开 ≤ 1000 ms（测试内 `performance.now()` 断言，CI 机器放宽到 3000 ms 或仅记录不失败——以 `it.skipIf(process.env.CI)` 不强制，实现口径取 1000 ms 软指标记录在 `diagnostics.timings`）。

## 6. 特征作者层（`src/author/`）

### 6.1 基板三型

```ts
export interface ProfileBaseSpec { kind: 'profile'; loops: Loop2D[]; } // loops[0] 为外环，其余为孔
export interface CylindricalBaseSpec { kind: 'cylindrical'; radius: number; angleDeg: number; width: number; }
export type BaseSpec = BaseFlatSpec | ProfileBaseSpec | CylindricalBaseSpec;
```

- `AuthorSpec.base: BaseSpec`（旧 `{length,width}` 仍合法）；`SheetMetalPart` 新增可选 `baseSpec?: BaseSpec`。
- 展开：`profile` 直接平面布局（原环与孔保留曲线边）；`cylindrical` 圆柱面展开为矩形 `R·θ × width`（`θ = angleDeg·π/180`），展开方向为弧长。
- 校验：`radius ≤ 0`、`angleDeg <= 0 || angleDeg > 360`、`width ≤ 0` → `INVALID_BASE`；`profile` 无外环或环不闭合 → `INVALID_BASE`。

### 6.2 法兰

- 直边/变宽：公开契约与现有完全一致（`FlangeSpec.length`、`lengthEnd?`、`offset?`、`width?`、`direction?`、`miter?`、`rule`、`angleDeg|angleRad`；错误码 `INVALID_LENGTH_END`、`FLANGE_TAPER_MITER_CONFLICT` 不变）。构造改为 OCCT 解析面：折弯段 = 精确圆柱面（`makeCylinder` 截取或 `revolve` 截面）+ 平板梯形/矩形面 `makeFace` + `extrudeFace`，`fuse` 后 `healShape`；禁止再用 box + cylinder 布尔拼段。
- 曲边法兰（P2 新增）：

```ts
export interface CurvedFlangeSpec {
  id: string;
  parent: string;                    // 父区域 id（'root'/'face-0' 解析为基板），父边必须是圆弧/样条/轮廓边
  curve: 'arc' | 'bspline';          // 父边曲线类型（由边界边推断，若给不符 → INVALID_CURVED_EDGE）
  angleDeg?: number; angleRad?: number;  // 二选一，范围 (0, 180°]
  rule: BendRule;
  direction?: 'up' | 'down';         // 默认 'up'
  length: number;                    // 法兰展开长（沿法向切平面距离）
}
export function addCurvedFlange(part: SheetMetalPart, spec: CurvedFlangeSpec): Promise<Result<SheetMetalPart>>;
```

  - 构造：在父边每点建立沿线切向的局部截面（折弯半径 + `length` 直段），沿父边 `sweepProfile` + `thickenFace`；展开：按等距曲线保长（弧长）映射；`INVALID_CURVED_EDGE`（父边非曲线）、`UNKNOWN_REGION`（父区域不存在）、`INVALID_BEND_ANGLE`（角度非法）。
  - 曲边法兰展开：圆弧边精确保长；样条边按 16 段离散并标注 `DEVELOPMENT_APPROXIMATE` 警告（与 `allowApproximate` 语义一致，不另设码）。

### 6.3 Hem 四型真实截面

- 保持 `HemSpec` 字段不变（`type: 'closed'|'open'|'teardrop'|'rolled'`，`length?`、`radius?`、`gap?`、`offset?`、`width?`、`rule?`）。
- 截面几何（在父边切平面内，沿法向截）：内半径 `r`、板厚 `t`、弯曲角 `β`、直返段 `L`。
  | 型 | 截面定义 | 展开长度 |
  |---|---|---|
  | `closed` | `β = 180°`，无返段（`length` 忽略或必须为 0/缺省）；缺省 `r = t/2` | `BA(180°)` |
  | `open` | `β = 180°`，`gap` 缺省 = `t`，`r = gap/2`；返段 `L = length ?? 0` | `BA(180°) + L` |
  | `teardrop` | `β = 180° + γ`（`γ` 由 `gap`/`radius` 定，缺省 30°），返段 `L` 与卷曲相切 | `BA(180°+γ) + L` |
  | `rolled` | `β = 270°`（整圆卷边），无返段 | `BA(270°)` |
- 几何：截面闭合多边形（外轮廓 + 内轮廓）绕父边 `revolve` 或沿父边 `sweepProfile` 成体，与父区域 `fuse`；**删除 `CLOSED_HEM_HAIR` 常量与 `≤120°` 子弧拆分**，`HemFeature.subBends` 保留字段（长度 1，`hem::<id>::0`）；`HemFeature.developedLength` 按上表公式计算并与 `segments` 一致。
- 校验：`open` 的 `gap <= 0` → `INVALID_HEM_GAP`；`radius <= 0` → `INVALID_BEND_RADIUS`；`closed` 给 `length > 0` → `INVALID_HEM_LENGTH`。

### 6.4 其余特征迁移（按 P3 顺序）

| 特征 | 迁移内容 | 错误码/备注 |
|---|---|---|
| `jog` | 双反向弯改用 `build.ts` 精确圆柱带 + 平面；展开沿用解析 | 现有错误码不变 |
| `cutout` | 保持真圆柱/圆弧刀具，切后 `healShape` | 无 |
| `form`（louver/emboss） | 成形面用真实曲面（`sweepProfile`/`makeNonSurface`）或显式保留 `DEVELOPMENT_APPROXIMATE` 警告；不得静默近似 | `DEVELOPMENT_APPROXIMATE` |
| `relief` | 2D 缺口精确圆弧 + `cut` | 无 |
| `bendCuts` | 新增：折弯带端部避让切口（直边精确，曲边 16 段离散 + `DEVELOPMENT_APPROXIMATE`） | 新增导出 `addBendCuts`（P3） |
| `junction` | 闭合角几何（两法兰交角接缝），新增 `addJunction` | 新增导出（P3） |

### 6.5 `reconstructPart`（P4）

```ts
export interface ReconstructOptions { rootFace?: number; kFactor?: number; }
export interface ReconstructResult { part: SheetMetalPart; featureTree: FeatureTree; diagnostics: SheetMetalWarning[]; }
export function reconstructPart(solid: Solid, opts?: ReconstructOptions): Promise<Result<ReconstructResult>>;
```

- 用 `analyze/` 的 `faceGraph` + `thickness` + `detectBends` + `detectFlatPanels` 识别基板、面板、折弯带、半径/角度/方向；
- 重建 `SheetMetalPart`（`baseSpec` 用 rect 或 profile；法兰按 `author` 层重建，成功则 `unfold` 一致）；
- 失败输出诊断（哪张面/哪条边不支持）并返回 `err(validationError('RECONSTRUCT_FAILED', ...))`；非钣金实体（球、普通拉伸块、厚板比 > 1/50）明确失败。

## 7. 公开 API 与数据模型变更总表

### 7.1 新增导出（全部新增，不改既有）

| 名称 | 形态 | 说明 |
|---|---|---|
| `Loop2D` | 类型 | `Segment2D[]`，闭合环由调用方保证首尾相接 |
| `Segment2D` | 类型 | `{ kind: 'line' } \| { kind: 'arc' } \| { kind: 'bspline' }`（字段见 §5.3） |
| `BaseSpec` / `ProfileBaseSpec` / `CylindricalBaseSpec` | 类型 | 三型基板；`BaseFlatSpec` 不变 |
| `CurvedFlangeSpec` | 类型 | 曲边法兰 |
| `UnfoldOptions` | 类型 | `rootFace?/kFactor?/allowApproximate?/tolerance?` |
| `UnfoldResultV2` / `UnfoldDiagnostics` / `BendLine2D` | 类型 | V2 展开结果 |
| `addCurvedFlange` | 函数 | 曲边法兰（`Promise<Result<SheetMetalPart>>`） |
| `addBendCuts` / `addJunction` | 函数 | P3 新增 |
| `reconstructPart` | 函数 | 实体→特征树（P4） |
| `SheetMetalBuilder.curvedFlange(spec)` / `.profileBase(loops)` / `.cylindricalBase(spec)` | 方法 | 构建器入口（P2） |

### 7.2 既有类型只加可选字段

| 类型 | 新增可选字段 | 缺省 |
|---|---|---|
| `SheetMetalPart` | `baseSpec?: BaseSpec` | 由 `baseLength/width/thickness` 推导为 `{length,width}` |
| `FlatPattern` | `loops?: Loop2D[]`、`holeLoops?: Loop2D[]`、`bendLineSegs?: BendLine2D[]` | 缺省时由旧字段生成 |
| `UnfoldResult` | `diagnostics?: UnfoldDiagnostics` | 缺省 `{ timings: {}, notes: [] }` |
| `AuthorSpec` | `base: BaseSpec`（原 `BaseFlatSpec` 仍是其成员，源码兼容） | `{length,width}` |
| `SheetMetalWarning.code` | `'NON_STRAIGHT_BEND'`（新增联合成员，旧码全保留；三角/离散近似复用既有 `DEVELOPMENT_APPROXIMATE`） | — |

### 7.3 不改动清单（回归底线）

- 所有既有导出名与函数签名（`unfold`、`unfoldForeignSolid(solid, opts?)`、`fold`、`authorPart`、`sheetMetal`、`fromSolid`、`fromPart`、`validatePart`、`flatPatternToDXF`、`nest`、`report`、`allowance`、`bendTable` 等）保持可调用、参数位置兼容。
- 既有 `FlangeSpec`/`HemSpec`/`CutoutSpec`/`AuthorSpec`/`SheetMetalPart` 既有字段名与语义不变。
- 既有错误码/警告码全部保留。
- 既有 27 个测试文件不做语义修改（断言只允许因精度提升而收紧，不允许放宽）。
- `api-coverage-baseline.json` 只减不增（新增导出必须带测试）。

### 7.4 版本与发布

- 目标版本 `0.53.0`；全部阶段完成后执行 `npm run set-version -- 0.53.0`，再跑 `node scripts/check-lockstep.mjs`。
- `@faicad/sheetmetal` 的 `peerDependencies` 在升版脚本里由脚本统一改写，不手改 `@faicad/*` range。
- `docs/plans/` 不要求双语；`docs/library-dev-guide.zh.md` 的 platform 表中 sheetmetal 行若仍写 `[]`，在同一批改动中更新为 `['occt']`（属于 standing doc，需与 `.md`/`.zh.md`/`.i18n.yaml` 同步）。

## 8. 分阶段实施计划

### 依赖与顺序

`P0 → P1 → P2 → P3 → P4 → P5`；P2 与 P3 可并行（P3 依赖 P0 的 `build.ts`/`surface.ts`，不依赖 P2）；P4 依赖 P1（面图/折弯识别）与 P3（hem 重建）。

### P0 平台声明与能力探针（约 0.5–1 天）【状态：已完成】

- 改 `package.json`：`platform: ["occt"]`、`occt-wasm` peer `^5.24.1`，跑 `npm run build -w @faicad/sheetmetal` 与 `npm test -w @faicad/sheetmetal` 确认现有 27 文件全绿。
- 新增 `test/probe-occt-capabilities.test.ts`：逐项断言 `getOcctKernel()` 可调用方法（§3.1 白名单）与返回字段（`surfaceType`/`surfaceData`/`uvBounds`/`uvFromPoint`/`getFaceCylinderData`/`curveType`/`curveParameters`/`curveLength`/`sharedEdges`/`adjacentFaces`/`subShapeHashes`/`makeFace`/`makeWire`/`loftShell`/`revolve`/`sweepPipeShell`/`thicken`/`unifySameDomain`/`cutWithHistory`）；缺项输出明确失败。
- 建立 `src/kernel/` 骨架（`occt.ts`/`surface.ts`/`edge2d.ts`/`tangent.ts`/`topology.ts`/`build.ts`）与 `src/kernel/tangent.test.ts`（解析判据单测，不依赖引擎，全部通过）。
- 若探针缺 §3.7 能力 → 实施 core 补口并在 `test/surface-props.test.ts` 验证；此为核心前置门。
- **退出门槛**：`npm run build -w @faicad/sheetmetal`、`npm run typecheck -w @faicad/sheetmetal`、`npm test -w @faicad/sheetmetal` 全绿；`node scripts/check-lockstep.mjs` 通过；`npm run doc-sync` 通过（目标机器允许时）。

### P1 面图分析与解析展开引擎 V2（平面 + 圆柱）（约 3–4 天）【状态：已完成】

- 交付：`src/analyze/{faceGraph,thickness,bends,flatPanels}.ts`；`src/unfold/{unfoldSolid,transforms,develop,outline,sketch}.ts`；`unfoldForeignSolid` 切 V2；作者态 `unfold(part)` 在 `part.solid` 存在时切 V2（`authorPart` 已生成实体；`part.solid === undefined` 的纯手工构造件回退 `unfoldLegacy` 特征树布局，不报错，仅 `diagnostics.notes` 记 `LEGACY_FEATURE_TREE`）；旧 `layoutTree` 降为内部对照（`unfoldLegacy`，不导出）。
- 测试（新增）：`test/unfoldV2.test.ts`、`test/faceGraph.test.ts`、`test/thickness.test.ts`、`test/bends.test.ts`：
  - 覆盖：L 形、U 形、盒体四边、带圆孔/长圆孔/斜边平板、带切口、曲线边（平面上的圆弧边）、多折弯链、闭环 seam、非可展面（球）报错、根面缺省/显式指定、非直折弯边报 `NON_STRAIGHT_BEND`；
  - 断言：面积相对误差 `≤1e-6`、边长 `≤1e-6`、BA 与展开宽差 `≤1e-6`、折弯线位置 `≤1e-6`、round-trip `≤1e-5`；
  - 现有 `test/foreignUnfold.test.ts`、`test/unfold2d.test.ts`、`test/fold.test.ts`、`test/invariants.test.ts` 全部通过。
- **退出门槛**：上述全绿 + `npm test -w @faicad/sheetmetal` 全绿；`test/foreignUnfold.test.ts` 中旧的矩形轮廓断言若因新引擎保留曲线边而更精确，允许只收紧断言（不得删除用例）。

### P2 曲面基板 + 曲边法兰 + 变宽法兰 OCCT 构造 + 圆锥/直纹展开（约 3–4 天）【状态：已完成】

- 交付：`src/author/{base,flange}.ts`；`BaseSpec` 三型；`addCurvedFlange`；圆锥/可展直纹面展开（`develop.ts`）；`SheetMetalBuilder` 新方法；`SheetMetalPart.baseSpec`。
- 测试：`test/baseProfile.test.ts`、`test/cylindricalBase.test.ts`、`test/curvedFlange.test.ts`、`test/developCone.test.ts`；断言：圆柱基板展开 `R·θ == 展开宽`（误差 `≤1e-6`）、变宽法兰上下底 == 实际边长、圆台展开扇形角 == `2π·sin α`、STEP 导出→导入→展开一致、体积/面积对照解析解。
- **退出门槛**：新测试全绿 + 既有 `test/flangeTaper.test.ts`、`test/contourloft.test.ts` 全绿。

### P3 Hem/Jog/Relief/BendCuts/Form 几何升级（约 2–3 天）【状态：已完成】

- 交付：`src/author/hem.ts`（四型真实截面，删 `CLOSED_HEM_HAIR` 与拆弧）；`jog`/`relief`/`form` 迁移；新增 `addJunction`、`addBendCuts`。
- 测试：`test/hemReal.test.ts`（四型截面面积/展开长解析对照、`isValid`、无自交）、`test/junction.test.ts`、`test/bendCuts.test.ts`；既有 `hemjog.test.ts`、`relief.test.ts` 通过（允许只收紧断言）。
- **退出门槛**：新测试全绿；`grep -n "CLOSED_HEM_HAIR" packages/sheetmetal/src` 零命中。

### P4 `reconstructPart` 实体→特征树（约 2–3 天）【状态：已完成】

- 交付：`src/analyze/featureTree.ts`；`reconstructPart` 导出。
- 测试：`test/reconstruct.test.ts`：对 author 生成的 L/U/盒/带 hem/带变宽法兰五类零件识别重建后再次展开，与直接展开误差 `≤1e-5`；非钣金实体（球、普通拉伸块）给出 `RECONSTRUCT_FAILED` 与诊断。
- **退出门槛**：新测试全绿；`unfold` 与 `reconstructPart` 互为 oracle 的用例通过。

### P5 制造输出 / 性能 / 稳定化 / 文档（约 1–2 天）【状态：已完成】

- 交付：`dxfFns` 支持 `ARC`/`SPLINE` 与分层 `OUTLINE`/`HOLES`/`BEND_LINES`/`FORM_CUTS`/`TEXT`；`reportFns` 增加 `innerRadius/angle/BA/developedLength/direction`；`validateFns` 增加最小折弯半径、折弯干涉、切口间距、孔到折弯距离；`nestFns` 接受 `Loop2D` 输入；`src/index.ts`/`api.ts`/`facade.ts` 导出刷新；`docs/library-dev-guide.zh.md` platform 表更新；`api-coverage` baseline 刷新（只减不增）。
- 验收：`npm run build -w @faicad/sheetmetal`、`npm run typecheck -w @faicad/sheetmetal`、`npm test -w @faicad/sheetmetal`、`npx tsx scripts/check-api-test-coverage.ts --package=packages/sheetmetal`、`node scripts/check-lockstep.mjs`、`node scripts/check-ghost-deps.mjs`、`npm run doc-sync` 全绿；`npm run set-version -- 0.53.0` 已完成。
- 按 `AGENTS.md`：新功能先跑自写测试 → 受影响测试 → 全绿后才允许 CI；CI 失败后只重跑失败项。

## 9. 验收矩阵与命令

| 范围 | 命令 | 通过标准 |
|---|---|---|
| 构建 | `npm run build -w @faicad/sheetmetal` | 零错误 |
| 类型检查 | `npm run typecheck -w @faicad/sheetmetal` | 零错误 |
| 单元与集成 | `npm test -w @faicad/sheetmetal` | 27 个既有文件 + 新增文件全绿 |
| P1 专项 | `npx vitest run packages/sheetmetal/test/unfoldV2.test.ts packages/sheetmetal/test/faceGraph.test.ts packages/sheetmetal/test/thickness.test.ts packages/sheetmetal/test/bends.test.ts` | 面积/边长/BA/round-trip 断言全过 |
| P2 专项 | `npx vitest run packages/sheetmetal/test/baseProfile.test.ts packages/sheetmetal/test/cylindricalBase.test.ts packages/sheetmetal/test/curvedFlange.test.ts packages/sheetmetal/test/developCone.test.ts` | 解析解对照全过 |
| P3 专项 | `npx vitest run packages/sheetmetal/test/hemReal.test.ts packages/sheetmetal/test/junction.test.ts packages/sheetmetal/test/bendCuts.test.ts` | 截面/展开长度解析对照全过；`CLOSED_HEM_HAIR` 零命中 |
| P4 专项 | `npx vitest run packages/sheetmetal/test/reconstruct.test.ts` | 五类件往返一致，误差 ≤1e-5 |
| API 覆盖 | `npx tsx scripts/check-api-test-coverage.ts --package=packages/sheetmetal` | 无新缺口（baseline 只减不增） |
| 包族守卫 | `node scripts/check-lockstep.mjs`、`node scripts/check-ghost-deps.mjs` | 零失败 |
| 文档 | `npm run doc-sync` | 零失败（`docs/library-dev-guide.zh.md` 已更新） |

## 10. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| `surfaceData`/`getFaceCylinderData` 缺平面法向/圆柱轴参数/圆锥半顶角 | P1 面图与折弯识别阻塞 | P0 探针逐字段验证；缺项走 §3.7 core 补口（`surfaceProps`/`curveOnSurface`），不自行用拟合糊过去 |
| 无 PCurve：曲线边在圆柱/圆锥面上的 2D 展开精度 | 带曲线边的折弯带展开偏差 | 圆柱/圆锥用解析 `(u,v)` 公式，平面对边做 5 点抽检；bspline 面 UV 折线标注 `UV_POLYLINS` 并作为已知近似写入 `diagnostics` |
| 闭环折弯（盒体四角）产生生成树外的非树边 | 展开错位或漏面 | BFS 生成树 + 非树边 `SEAM_CUT` 警告；盒体/四角列为 P1 必测 |
| 薄板 revolve/sweep/thicken 自交、布尔共面失败 | 实体无效或几何退化 | 用解析面构造替代 box 拼装；先修整后布尔；`healShape`（`fixShape`→`unifySameDomain`→`removeDegenerateEdges`）；hem `closed` 内半径取 `t/2` |
| 旧 `unfoldForeignSolid` 的矩形轮廓断言与新引擎输出不同 | 既有测试失败 | 保留矩形轮廓兼容输出到 `FlatPattern.outline` 的兜底；新引擎额外产出 `loops`；只在 `loops` 上断言精确曲线，旧断言只收紧不放宽 |
| OCCT wasm 性能开销 / 拓扑遍历 | 大件展开慢 | 面/边查询缓存（按句柄 Map）；解析优先；`diagnostics.timings` 记录；10 面件 <1000 ms 软指标 |
| `platform: ["occt"]` 后 smlib 宿主无法使用本包 | 下游破坏（预期内） | 明确声明；无静默降级；装配期静态拒绝并给原因 |
| 迁移中的新旧路径并存导致行为漂移 | 同一输入两条路径结果不同 | `unfold` 只走 V2；旧路径仅内部对照且不出公开 API；每次迁移以既有 27 个测试为回归门 |
| clean-room 污染 | 许可风险 | 新增文件头记录参考来源与独立实现；PR 自查清单含「无 FreeCAD 源码/注释/函数名/文件结构拷贝」 |

## 11. 非目标（明确不做）

- 不兼容 smlib；不恢复 brepkit 执行链（仅保留 deprecated 类型面）。
- 不移植 FreeCAD 的 GUI/TaskPanel/属性系统/命令框架；不逐行翻译其源码。
- 不做折弯机工艺规划；不重写排样算法（保留 `nestFns`，只升级输入几何）。
- 不做装配/动画/渲染；不做交互式选面/选边模型（仅无头库 API）。
- 不在本期实现折弯面上的孔槽（`holesOnBend`）与 FreeCAD 式任意草图轮廓法兰。
- 不新增 Hem 型别（保持四型）；不扩展 `HemSpec` 字段。

## 12. 交付清单（每阶段结束时仓库状态）

- P0：`package.json` 平台声明；`src/kernel/*`；`test/probe-occt-capabilities.test.ts`；`src/kernel/tangent.test.ts`。
- P1：`src/analyze/{faceGraph,thickness,bends,flatPanels}.ts`；`src/unfold/*`；`unfold`/`unfoldForeignSolid` 切 V2；4 个新测试文件。
- P2：`src/author/{base,flange}.ts`；`BaseSpec` 三型；`addCurvedFlange`；圆锥/直纹展开；4 个新测试文件；`SheetMetalBuilder` 新方法。
- P3：`src/author/hem.ts` 真实四型；`jog`/`relief`/`form` 迁移；`addJunction`/`addBendCuts`；3 个新测试文件；`CLOSED_HEM_HAIR` 删除。
- P4：`src/analyze/featureTree.ts`；`reconstructPart`；`test/reconstruct.test.ts`。
- P5：DXF/report/validate/nest 升级；`docs/library-dev-guide.zh.md` 更新；`api-coverage-baseline.json` 刷新；版本 `0.53.0` 与 `check-lockstep` 通过。

## 13. 实施进度与剩余工作（滚动更新，2026-12-23 19:05）

> 本节以工作区实际代码与实跑结果为准（**均未提交**）。版本号仍为 `0.52.1`，目标 `0.53.0`。

### 13.1 阶段总览

| 阶段 | 状态 | 一句话结论 |
|---|---|---|
| P0 平台声明与能力探针 | 已完成 | `platform: ["occt"]` + `occt-wasm` peer 已设；`src/kernel/*` 六文件落地；探针 4 用例 + 切向 14 用例全绿 |
| P1 面图分析与 V2 引擎 | 已完成 | `src/analyze/*`、`src/unfold/*` 落地；`unfold`/`unfoldForeignSolid` 切 V2；4 个新测试文件 44 用例全绿；受影响既有 7 文件 79 用例全绿 |
| P2 曲面基板 + 曲边法兰 + 圆锥展开 | 已完成 | 4 个正式测试文件 31 用例全绿（baseProfile/cylindricalBase/curvedFlange/developCone）；全包 37 文件 382 用例全绿；`tsc --noEmit` 通过 |
| P3 Hem/Jog/Relief/BendCuts/Form | 已完成 | hem 四型真实截面 + `addBendCuts`/`addJunction` + cutout/relief heal + form 近似警告 + cutouts/seam 迁 V2；全包 40 文件 399 用例全绿；`CLOSED_HEM_HAIR` 零命中 |
| P4 `reconstructPart` | 已完成 | `src/analyze/featureTree.ts` + 导出；`test/reconstruct.test.ts` 9 用例全绿（五类件重建展开 vs 直接展开 ≤1e-5；球/块/厚板报 `RECONSTRUCT_FAILED`） |
| P5 制造输出 / 性能 / 文档 / 升版 | 已完成 | DXF 五层 + ARC/SPLINE/CIRCLE；report 新字段；validate 新增 CUTOUT_SPACING/HOLE_TO_BEND；nest 接受 Loop2D；`test/manufacturing.test.ts` 6 用例；全包 42 文件 414 用例全绿；升版 0.53.0 且守卫/文档全绿 |

### 13.2 已完成明细

#### P0（已完成）

- `packages/sheetmetal/package.json`：`faijs.lib.platform = ["occt"]`；`peerDependencies` 增 `occt-wasm: ^5.24.1`。
- `src/kernel/` 六文件：
  - `occt.ts`（174 行）：唯一内核入口 `getSheetMetalKernel() → { l1, occt }`，平台面白名单直透；`rawHandle/fromBrep/fromBrepCurve` 包装；库内其余文件不 import `occt-wasm`。
  - `surface.ts`（191 行）：`describeSurface`/`classifySurface` → `SurfaceProps`（plane/cylinder/cone/torus/bspline/other）。
  - `edge2d.ts`（113 行）：`edgeCurve`（kind/first/last/length/start/end/mid）。
  - `tangent.ts`（150 行）：容差常量 `GEOM_TOL=1e-7`、`THICKNESS_TOL=1e-6`、`TANGENT_ANGLE_TOL=1e-6`、`MERGE_TOL=1e-6`；`facesTangent`/`facesOppose`。
  - `topology.ts`（90 行）：`facesOf/edgesOf/wiresOf/sharedEdgeList/faceSignature/wrapFace/wrapEdge/wrapWire/wrapSolid`。
  - `build.ts`（119 行）：`makeWireFromEdges/makeFaceFromWire/extrudeFace/revolveFace/loftShell/thickenFace/sweepProfile/healShape/makeBox`，失败抛带 `code` 的 Error。
- 测试：`test/probe-occt-capabilities.test.ts`（4 用例）、`test/tangent.test.ts`（14 用例），本日实跑 18/18 通过。
  - 与 §12 的差异：切向单测落在 `test/tangent.test.ts`，而非 `src/kernel/tangent.test.ts`（`src/` 内不放测试文件）。
- 未做/留待 P5：`npm run build` 与本轮实跑未复验（仅跑 `tsc --noEmit`）；`check-lockstep`/`doc-sync`/`ghost-deps` 待 P5 统一跑。

#### P1（已完成）

- 新增 `src/analyze/`：
  - `faceGraph.ts`（219 行）：相切面图、`rootComponent`（BFS 生成树，边去重）、`selectRootFace`（索引 / `{at, normal}`（法向允许反平行）/ 缺省最大平面；越界、非平面、点不在面 → 抛 `Error{code:'NO_ROOT_FACE'}`）。
  - `thickness.ts`（139 行）：同心圆柱众数优先（method `cylinders` / `planes`），无结果 `DETECTION_INCOMPLETE`；`thicknessMismatch`。
  - `bends.ts`（240 行）：同心圆柱对 → `BendBand`（半径/角度/方向/轴/轴向范围/中径中心线）；未配对圆柱、缺对面面板、整圈等写诊断；180° 折弯会产生两个同轴 90° 带。
  - `flatPanels.ts`（130 行）：反平行平面配对（间距 == 厚度），代表面取 +Z 朝向 / 大面。
  - `scan.ts`（166 行）：面内探针 `pointLiesOnFace`（`projectPointOnFace` 距离 + `classifyPointOnFace` 判定）。
- 新增 `src/unfold/`：
  - `unfoldSolid.ts`（1127 行）：V2 主流程 `unfoldSolidV2`、`unfoldAuthorPart`、内部 `unfoldSolidInternal`、`hasLegacyOnlyFeatures`、`asUnfoldResult`；弯曲带同心圆柱变换、子面板放置、边界段串联/外轮廓与孔分类、折弯线段、bbox 归一化（含圆弧象限极值与样条点）。
  - `transforms.ts`（96 行）、`develop.ts`（143 行）、`outline.ts`（117 行）、`sketch.ts`（377 行）。
- 接入：
  - `foreignUnfoldFns.ts`：`unfoldForeignSolid(solid, opts?)` 走 V2；`api.unfoldSolid` 委托之。
  - `unfoldFns.ts`：作者态 `unfold(part)` 在 `authorV2Eligible(part)` 时走 `unfoldAuthorPart`；否则回退内部 `unfoldLegacy` 并写 `diagnostics.notes = ['LEGACY_FEATURE_TREE']`。`authorV2Eligible` 当前条件：`solid !== undefined`、无 legacy-only 特征（`hems/jogs/localBends/contourFlanges/loftedFlanges/forms/tabs/miters/reliefs`）、`curvedFlanges` 为空、`cutouts` 为空、无 `seam::` 折弯。
  - 旧 `layoutTree` 降为内部 `unfoldLegacy`（未导出）。
- 实现中修复的三个问题（已在源码中）：全圆孔 bbox 退化（arc start==end 时补象限极值）、`rootComponent` 边被两端各 push 一次导致边数翻倍、自由曲面面片（torus/bspline/other）仅一侧探针导致配对失败。
- 新增测试（全部通过，合计 44 用例）：
  - `test/unfoldV2.test.ts`（17）：L/U/链式/四边托盘/带孔+长圆孔平板/斜切角平板/box 单面板；作者实体作外来件与作者展开一致；折弯线坐标与 BA 间距；round-trip（`patternToFlatInput`→`fold`）体积误差；`rootFace` 各种选择器与坏根面 `NO_ROOT_FACE`；球 `NO_ROOT_FACE`；圆柱凸台 torus 面严格模式 `NON_DEVELOPABLE` 与 `allowApproximate` 分支；`kFactor:-1` 失败；闭环 `seam::` 作者件走 legacy 并报 `SEAM_CUT`，同实体直接 V2 面积一致。
  - `test/faceGraph.test.ts`（9）、`test/thickness.test.ts`（7）、`test/bends.test.ts`（11）。
- 既有测试回归（本日实跑）：`foreignUnfold`、`invariants`、`unfold2d`、`nest`、`relief`、`fold`、`tangent` 7 文件 79 用例全绿；`tsc --noEmit` 通过。
- 约定的行为口径（已由测试固定，后续阶段不得破坏）：
  - 作者态布局原点：根面板 2D bbox 最小角在原点（法兰可伸入负坐标）；外来件：全部展开环全局 bbox 最小角在原点。
  - 非可展面默认 `NON_DEVELOPABLE`；`allowApproximate: true` 才近似并带 `DEVELOPMENT_APPROXIMATE`。
  - `diagnostics.thickness` 方法为 `cylinders` 或 `planes`；`timings` 含 `totalMs/analyzeMs/outlineMs`。

### 13.3 P2 当前状态（已完成）

#### 已落地

- 类型（`src/types.ts`）：`ProfileBaseSpec`、`CylindricalBaseSpec`、`BaseSpec`；`CurvedFlangeSpec`、`CurvedFlangeFeature`；`AuthorSpec.base: BaseSpec`；`SheetMetalPart.baseSpec?`、`SheetMetalPart.curvedFlanges?`。
- `src/author/base.ts`（274 行）：`buildBase(base, thickness)` 处理三型基板：
  - `flat`（旧 `{length,width}`，`kind` 缺省兼容）：保持 `INVALID_BASE_LENGTH`/`INVALID_BASE_WIDTH`。
  - `profile`：`loops[0]` 外环 + 其余孔，`loopToWire`→`makeFace`→`extrudeFace(0,0,T)`；校验空环/不闭合/退化尺寸/孔面积不小于外环 → `INVALID_BASE`；同时写 `baseLength/width` 为外环 bbox。
  - `cylindrical`：截面绕轴 `revolve` 成弧板；校验 `radius ≤ 0`、`angleDeg ∉ (0,360]`、`width ≤ 0`、`radius ≤ T/2` → `INVALID_BASE`。
- `src/authorFns.ts`：`authorPart` 改调 `buildBase`；`{length,width}` 旧入口完全兼容；圆柱基板暂不允许 `flanges/seams/localBends`（`INVALID_BASE`）；变宽法兰平板仍走 `polygon`→`extrude` 解析拉伸面（非 box 拼装），`flangeTaper` 7 用例通过。
- `src/author/flange.ts`（359 行）：`addCurvedFlange(part, spec)`。父区域须为 `profile` 基板；父边为外环上的 arc 或 bspline 段；在段起点切平面内构造「折弯环带 + 直边段」截面，沿父边 `sweepProfile` 后与实体 `fuse` + `healShape`；记录 `CurvedFlangeFeature{id, parent, segmentIndex, curve, angleDeg, angleRad, direction, rule, length, bendAllowance, developedLength, segment}`。错误码：`UNKNOWN_REGION`、`DUPLICATE_FLANGE`、`INVALID_BEND_ANGLE`、`INVALID_RADIUS`、`INVALID_FLANGE_LENGTH`、`INVALID_CURVED_EDGE`、`NO_SOLID`。
- `src/unfold/curvedUnfold.ts`（294 行）：`unfoldCurvedPart(part)`——带 `curvedFlanges` 的作者件展开：基板轮廓保留原 2D 草图（线/弧/样条，孔保留）；圆弧父边按等距曲线保长（偏移 `dev = BA + length`，凸弧/凹弧取 ±），样条父边重采样 16 段并标 `DEVELOPMENT_APPROXIMATE`；折弯线 = 父边原曲线。`unfoldFns.ts` 对 `curvedFlanges.length > 0` 直接路由到此。
- `src/analyze/shells.ts`（318 行）+ `unfoldSolid.ts` 接入：`detectCylindricalShell`/`detectConicalShell`。
  - 纯圆柱壳：展开为矩形 `R·θ × width`，诊断 note `CYLINDRICAL_SHELL`。
  - 圆台壳：展开为扇形环（扇形角 `2π·sinα`、母线保长），面积解析精确，诊断 note `CONICAL_SHELL`。
- `src/kernel/build.ts`：`sweepProfile` 签名改为 `(profile: Wire, spine: Wire)` 以适配曲边法兰。
- `src/facade.ts`：`sheetMetal(base: BaseSpec, thickness)`；`SheetMetalBuilder.profileBase(loops)`、`.cylindricalBase({radius,angleDeg,width})`；`SheetMetalPartHandle.curvedFlange(spec)` 与 `SheetMetalBuilder.curvedFlange(spec)`。
- `src/api.ts` / `src/index.ts`：导出 `addCurvedFlange` 及 `BaseSpec`/`ProfileBaseSpec`/`CylindricalBaseSpec`/`CurvedFlangeSpec`（`CurvedFlangeFeature` 在 types 导出链中）。
- 探针实测（临时文件 `test/scratch-p2.test.ts`，待删除或转正）：
  - 剖面基板：圆角矩形 60×40 R5 + Ø8 孔（T=1.5）→ author ok，展开面积 `2328.274333882308`（解析 `2328.2743338823084`），`loops` 2（外 8 段、1 孔），size `[60,40]`，`thickness.method = planes`。
  - 圆柱基板：R20、θ=90°、width 30、T=2 → 展开 `31.41592653589794 × 30`（`R·θ`），面积 `942.4777960769381`（解析 `942.4777960769379`），note `CYLINDRICAL_SHELL`。
  - 圆台壳：ri 20/22、h 30、tanα=0.25（T=2）→ 展开面积 `4808.845184992891`（解析一致），轮廓 4 段（arc+line+arc+line），扇形角 `1.5238962756959047 rad`（= `2π·sinα`）。
  - 曲边法兰：40×40 基板 + R20 外凸圆弧边，T=2、r=2、K=0.5、90°、length=10 → `BA=4.71238898038469`，`dev=14.71238898038469`，展开面积 `3492.730953429765`（解析一致），1 条折弯线，`report.bends[0]` 含 `allowance/flatLength`。
  - 受影响既有测试：`flangeTaper`、`contourloft`、`author`、`foreignUnfold`、`unfoldV2` 5 文件 63 用例全绿；`tsc --noEmit` 通过。
- 与 §6.2 的差异记录：
  - 剖面基板+曲边法兰的展开走 `unfoldCurvedPart`（基于 `baseSpec` 草图的解析展开），不走 `unfoldSolidV2` 面图（基板无曲边法兰时仍走 V2，见探针结果）。
  - 变宽法兰未另做 `makeCylinder` 截取，保持 `polygon`+`extrude` 解析面（等价解析构造、布尔更稳），`flangeTaper` 断言不变。

#### P2 收尾（已完成）

1. 正式测试 4 个文件（共 31 用例，全部通过）：
   - `test/baseProfile.test.ts`（7）：圆角矩形+圆孔展开面积解析对照（相对误差 ≤1e-6）、4 段/8 段轮廓、孔环、原点归一化与多孔、`sheetMetal().profileBase()` 入口、6 条 `INVALID_BASE` 错误路径、旧平基兼容。
   - `test/cylindricalBase.test.ts`（5）：`R·θ == 展开宽`（≤1e-9）、展开高 == width、面积 `R·θ·width`、`CYLINDRICAL_SHELL` note、厚度方法 `cylinders`、体积对照；360° 全圆柱展开为 `2πR × width` 并带 `SEAM_CUT` 警告；`cylindricalBase()` 入口；10 条 `INVALID_BASE` 参数；圆柱基板带法兰 `INVALID_BASE`。
   - `test/curvedFlange.test.ts`（14）：凸弧 90°（up/down、面积解析对照、折弯线==父弧段、BA/dev、轮廓闭合、偏移弧半径 `r+dev`、向内方向）；3 组角度/半径/K 变体；`angleRad` 输入；凹弧（内偏移 `r−dev`、`inward` 反向）；`dev ≥ r` 报 `DEGENERATE_LAYOUT`；样条父边 16 段 + `DEVELOPMENT_APPROXIMATE` + `UV_POLYLINS`；facade `curvedFlange()`/`fromPart()` 与 `SheetMetalError.code`；`UNKNOWN_REGION`/`INVALID_CURVED_EDGE`/`INVALID_BEND_ANGLE`/`INVALID_FLANGE_LENGTH`/`INVALID_RADIUS`/`INVALID_FLANGE_ID`/`DUPLICATE_FLANGE`/`NO_SOLID`。
   - `test/developCone.test.ts`（5）：圆台壳扇形环（扇形角 == `2π·sinα`、内外弧半径 == 母线长、面积解析对照、`CONICAL_SHELL`、bbox 公式）；3 组半顶角；圆柱壳 `CYLINDRICAL_SHELL`；圆台与圆柱壳 **STEP 导出→导入→展开**（经 `kernel.l1.exportStep/importStep`）面积相对误差 ≤1e-6。
2. 测试暴露并修复的两个实现缺口（已含在本次提交）：
   - `author/base.ts` 圆柱基板 `angleDeg = 360`：原扇环轮廓两条径向边重合产生退化线框（`isValid` false）；改为直接构造圆环截面（外圆面 + 圆孔）再拉伸，实体有效。
   - `analyze/shells.ts` + `unfold/unfoldSolid.ts` 闭合圆柱壳：原按边界采样空隙算角度跨度会把 2π 低估为 5.498（展开错宽）；改为按圆柱面精确 UV 域（`uMax − uMin ≥ 2π`）识别整圈，`angleSpan = 2π`，展开矩形并记 `SEAM_CUT` 警告（沿一条母线切开）。
3. 删除临时文件 `test/scratch-p2.test.ts`、`test/tmp-probe-p2.test.ts`、`packages/sheetmetal/.tmp-test-out.txt`。
4. 全量回归：`tsc --noEmit` 通过；`npm test -w @faicad/sheetmetal` 37 文件 382 用例全绿（含 `flangeTaper`/`contourloft`）。

### 13.4 P3 完成明细（已完成）

1. `src/author/hem.ts`：四型真实截面（`closed` β=180° 缺省 r=t/2、`length>0 → INVALID_HEM_LENGTH`；`open` β=180°、gap 缺省 t、r=gap/2、`gap<=0 → INVALID_HEM_GAP`；`teardrop` β=180°+γ 缺省 γ=30°（给 gap 时 cosγ = gap/r − 1）；`rolled` β=270°；`radius<=0 → INVALID_BEND_RADIUS`）；截面由 OCCT 解析圆弧/直线边构造面再拉伸，`fuse` + `healShape`；`subBends` 长度 1（`hem::<id>::0`）；已删除 `CLOSED_HEM_HAIR` 常量与 ≤120° 拆弧（`grep -n "CLOSED_HEM_HAIR" packages/sheetmetal/src` 零命中）。`src/hemFns.ts` 改为 re-export。
2. `test/hemReal.test.ts`（四型截面面积/展开长解析对照、`isValid`、单实体、错误码）；`test/hemjog.test.ts` 按新 closed 契约更新（15 用例全过）。
3. `cutout`/`relief` 切后 `healShape`（`cutoutFns.ts`、`reliefFns.ts`）；`form` 在 legacy 展开路径对每个 form 显式发 `DEVELOPMENT_APPROXIMATE` 警告（不静默近似）。
4. 新增 `addBendCuts`（`src/author/bendCuts.ts`）：直折弯带端部避让切口，解析弯轴框架 + box 刀具切割 + `healShape`；记录 `ranges/removedArea`，展开在弯带端部扣减对应矩形与面积；错误码 `NO_SOLID/UNKNOWN_FLANGE/INVALID_BENDCUTS_WIDTH/INVALID_BENDCUTS_ID/DUPLICATE_BENDCUTS/BENDCUTS_SEVERED_SOLID`；曲边折弯明确返回 `CURVED_BEND_UNSUPPORTED`（16 段离散留待后续）。
5. 新增 `addJunction`（`src/author/junction.ts`）：两相邻垂直 base 法兰 90° 同向时的闭合角方块（与 base 角/两法兰端搭接并 `fuse` + `healShape`），记录 `post/flatRect/flatArea`，展开加入开发图矩形与面积；错误码 `NO_SOLID/UNKNOWN_FLANGE/PARALLEL_FLANGES/INVALID_JUNCTION/INVALID_JUNCTION_ID/DUPLICATE_JUNCTION/JUNCTION_UNSUPPORTED/JUNCTION_INVALID_SOLID`。
6. 导出：`api.ts`、`index.ts`、`facade.ts`（builder/handle 的 `bendCuts()`/`junction()`）及 `types.ts` 新类型；测试 `test/bendCuts.test.ts`（5）、`test/junction.test.ts`（4）。
7. 展开分流：`authorV2Eligible` 中移出 `cutouts` 与 `seam::` 闭环（二者现走 V2 面图展开）；`unfoldAuthorPart` 对实体中无几何弯带（对接 seam）的 seam hint 补发 `SEAM_CUT`（`featureId = seam::…`）；`cutout.test.ts`/`unfoldV2.test.ts`/`multibend.test.ts` 断言按更精确的 V2 输出收紧（精确圆孔面积 πr²、解析圆弧环、重叠切口合并为一个孔环、authored 盒体不再走 `LEGACY_FEATURE_TREE`）。
8. 仍未迁出 legacy-only 的类别（如实记录）：`hem`（V2 对 180° 回卷直线段检测会漏弯带，试迁后闭合 hem 展开只剩 base）、`jog`/`relief`/`form`/`contour`/`lofted`/`tab`/`miter`/`localBend`，以及本阶段新增的 `bendCuts`/`junctions`（当前由 legacy 特征树计入展开）。`jog` 现有 `buildArcBend` 已经是 OCCT 圆柱面 ∩ 楔形体的精确解析圆柱面，不再使用 box 拼装弯带，保守保留。
9. 回归：`tsc --noEmit` 通过；`npm test -w @faicad/sheetmetal` 40 文件 399 用例全绿。

### 13.5 P4 完成明细（已完成）

- `src/analyze/featureTree.ts`：`reconstructPart(solid, opts?)` → `Result<{ part, featureTree, diagnostics }>`。
  - 流程：`buildFaceGraph` → `estimateThickness` → `detectFlatPanels`（无面板失败）→ 厚板比检查（thickness / 最大 bbox 边长 > 1/50 失败）→ `detectBends`（弯带 → `BendFeature` + 重建 `FlangeFeature` 规则 `innerRadius=band.radius, kFactor=opts.kFactor ?? 0.44`）→ 组装 `SheetMetalPart`（保留原实体 + bend hints）→ `featureTree(part)`。
  - 诊断：`detectBends` 的 diagnostics 透传；无弯带时追加 `DETECTION_INCOMPLETE`；失败统一 `RECONSTRUCT_FAILED` 并在 message 说明原因（面类型 / 厚板比）。
- 导出：`types.ts`（`ReconstructOptions`/`ReconstructResult`）、`api.ts`、`index.ts`（JSDoc 齐全）。
- 测试 `test/reconstruct.test.ts`（9）：L/U/盒/带 open hem/变宽法兰五类件重建 → `thickness`/`bends`/`featureTree` 校验，重建后展开面积与直接展开相对误差 ≤1e-5 且折弯线数量一致；`kFactor` 选项生效；球、普通拉伸块（100×60×10）、厚板（100×60×3，比 0.03 > 1/50）均报 `RECONSTRUCT_FAILED`。
- 备注：重建件展开走 V2 面图引擎（弯带 hints 来自实体检测），因此对 hem 等原有 legacy-only 特征件的实体同样成立。

### 13.6 P5 完成明细（已完成）

- `dxfFns.ts`：分层改为 `OUTLINE`(7) / `HOLES`(3) / `BEND_LINES`(1) / `FORM_CUTS`(4) / `TEXT`(2)；折弯方向由 `TEXT` 层 MTEXT（U/D）标注，不再拆 `BEND_UP`/`BEND_DOWN` 层。有 `loops` 时按曲线类型输出 `LINE`/`ARC`/`CIRCLE`/`SPLINE`（纯线段仍为闭合 `LWPOLYLINE`），`holeLoops` 同规则；同步更新受影响旧层名测试。
- `reportFns.ts` + report 生成点（`unfoldFns.ts`、`unfold/curvedUnfold.ts`、`unfold/unfoldSolid.ts`）：`BendReport.bends[]` 增加 `innerRadius/BA/developedLength`（`angle`/`direction` 已有）。
- `validateFns.ts`：新增 `CUTOUT_SPACING`（同一/跨区域两切口环最小距离 < 1×T）与 `HOLE_TO_BEND`（切口环到展开弯线距离 < 2×T），均为 advisory 警告；最小折弯半径（`MIN_RADIUS`）与折弯干涉（`COLLISION`）沿用既有实现。`test/i35.test.ts` 的 validate 断言放宽为仅允许 `MIN_RADIUS`/`HOLE_TO_BEND`/`CUTOUT_SPACING`。
- `nestFns.ts`：`nest`/`nestToDXF` 接受 `(FlatPattern | Loop2D)[]`，裸 `Loop2D` 经 `loopToWire` + 线段采样折算为 `FlatPattern`。
- 文档：`docs/library-dev-guide.md` / `.zh.md` 的 platform 表 sheetmetal 行改为 `['occt']`，`.i18n.yaml` 已重新记录。
- `api-coverage-baseline.json`：L1 27→27、L2 1→1（baseline 仅减少 4 项）。
- 测试：新增 `test/manufacturing.test.ts` 6 用例（report 新字段、CUTOUT_SPACING、HOLE_TO_BEND、nest Loop2D + nestToDXF、合成 pattern 的 ARC/SPLINE/CIRCLE 五层、圆孔展开 DXF 的 HOLES + CIRCLE）。
- 版本：`npm run set-version -- 0.53.0`；`check-lockstep` / `check-ghost-deps` / `doc-sync` / `build` / `typecheck` / 全量测试（42 文件 414 用例）全绿。
- 备注：`addCurvedFlange` JSDoc 补 `@example`，`nest` 的 `@param` 名与新签名对齐（doc-sync 门禁项）。
- 测试补充（FreeCAD_SheetMetal `SMTests/` 语义移植）：`src/author/waveCuts.ts` 落地 `BendCutsSpec.mode: 'wave'`（参数默认 `maxCut=6T, bridge=T, edgeOffset=T, gap=0.6T, depth=T`；`planWaveCuts` 校验与布槽、`waveSlotBoundary`/`waveSlotWire` 生成圆角槽轮廓，展开时作为 `FlatPattern.holes` 落在弯线上并扣面积、DXF 输出到 `HOLES`；短弯不切且不导出整条弯线）；新增 `test/bendCutsWave.test.ts`（10 例：波浪轮廓/间距/刚体放置/默认值/短弯/非法参数/展开 DXF 回归 + 直切边界回归）与 `test/freecadReference.test.ts`（3 例：K-factor 查表对照、圆柱面点映射解析与不变量）；全包 44 文件 427 用例全绿。

### 13.7 已知问题 / 技术债（待后续阶段处理）

1. `fillet(cyl)` 产生 torus 面时，严格模式下根面选取不同可能报 `DEGENERATE_LAYOUT` 而非 `NON_DEVELOPABLE`（P1 测试按两种合法分支写）；后续需统一为「根连通分量含不可展面 → `NON_DEVELOPABLE`」的优先判定。
2. `unfoldFns.ts` 注释写「cutouts/seam 待 P2/P3」——实际按 §8 归 P3；实现时一并更正。
3. 曲边法兰当前不支持 `fold` round-trip（`foldFns` 的 `FoldRegion` 只描述直边/变宽），若 P3/P4 需要由展开反推实体需扩展。
4. 工作区遗留文件：`test/scratch-p2.test.ts`、`packages/sheetmetal/.tmp-test-out.txt`（测试临时产物，收尾删除）。
5. 尚未执行：`npm run build -w @faicad/sheetmetal`、`check-lockstep`、`check-ghost-deps`、`doc-sync`、API 覆盖统计、版本升 `0.53.0`（均留 P5；若 P2 收尾时先跑一次可提前暴露导出问题）。
6. P2 的 STEP 往返依赖 `exportStep` 的导入路径（`@faicad/faijs/api/export-step` 子路径已确认；主桶 `@faicad/faijs/api` 是否导出未确认）。

### 13.8 下一步执行顺序

1. ~~写 P2 四个正式测试文件并删除 `scratch-p2.test.ts`~~（已完成）
2. ~~跑 P2 退出门槛~~（已完成：37 文件 382 用例全绿，`tsc --noEmit` 通过）
3. ~~进入 P3（hem 四型真实截面 → jog/relief/form/contour/lofted/tab/miter/localBend → `addBendCuts`/`addJunction` → cutouts/seam 迁 V2）~~（已完成：40 文件 399 用例全绿；`CLOSED_HEM_HAIR` 零命中）
4. ~~P4 `reconstructPart`~~（已完成：9 用例全绿）
5. ~~P5 制造输出/文档/升版与全量验收~~（已完成：42 文件 414 用例全绿；0.53.0 已升版，lockstep/ghost-deps/doc-sync 全绿）
6. 后续：§13.7 技术债按需处理。
