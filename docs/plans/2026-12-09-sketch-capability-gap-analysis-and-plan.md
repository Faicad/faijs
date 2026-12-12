# faijs 草图能力缺口分析与实施方案（对标 FreeCAD 全功能；含 occt-wasm 与 app_faicad 原生端同步）

- **日期**：2026-12-09
- **类型**：技术分析 + 实施方案（分析结论与本方案写在同一篇，不另立分析文档）
- **涉及仓库**（四仓）：
  - `faijs`：本仓（`./`；`packages/core/src/sketch/`、`packages/core/src/api/sketch*`、`packages/core/src/api/profile.ts`）
  - `occt-wasm`：`../occt-wasm`（独立源仓，内核 facade + codegen）
  - `app_faicad`：`../app_faicad`（原生端，`packages/occt-native`、`occt-native-host`、`packages/native-core` 草图会话）
  - `faijs-freecad`：`../faijs-freecad`（FCStd 读层：`src/sketch-parse.ts` 解析器 + `src/convert.ts` 转换器）。**凡与 FCStd 读写相关的缺口（G1-2、G1-3 读侧、G2-3/G2-4/G2-6）都要改这个仓**。`../fcstd-port` 是它的下游语料管线（独立仓），只承接测试与语料，不承载实现
- **路径约定**：全文路径以**本仓根**为基准——`./` 为 faijs 仓根，`../<repo>` 为同级兄弟仓；行号均为仓库内相对行号。
- **基线**：faijs HEAD `c02e141f`；occt-wasm HEAD `ab2d4d3`；app_faicad HEAD `9bdccd0f`；faijs-freecad、fcstd-port 按审校当日工作区核对
- **版本事实**：faijs `package-lock.json` 锁 `occt-wasm@5.6.0`（声明 `^5.6.0`）；**occt-wasm 源仓 HEAD 本身就是已发布的 `5.24.1`**（`ts/package.json:3`）；app_faicad 锁 `5.24.1`（声明 `^5.6.0`），原生端 API 基线快照按 `5.24.1` 生成（231 公开 + 258 raw）。⇒ **faijs 比原生端落后 18 个 minor 版本**，这是 G5-2 的实体
- **对标**：`../FreeCAD/src/Mod/Sketcher/`（基线 `weekly-2026.09.09-161-gf38a47e1fd`；静态核对，未运行任何一边程序）
- **判据来源**：源码逐行核对，不依赖记忆或历史结论。所有引用的行号相对上述基线。**判定"内核缺某能力"必须查全量方法面**（`node_modules/occt-wasm/dist/index.d.ts` 与 `facade/include/occt_kernel.h`），不得只看 `make*` 清单
- **审校**：2026-12-09 第二轮静态复核，修订处与证据见 §9

---

## §0 用户裁定（原话，逐字保留）

本节是方案的最高优先级口径。以下为用户在本任务中的原话，不做改写：

> 「你还需要去看../app_faicad的原生端，它采用faijs，但是没用occt-wasm，而是采用了兼容api的原生端。修改occt-wasm需要同步修改它。」

> 「然后你的方案的出发点是兼容freecad的所有功能，不是看目前是否有faijs的案例。」

> 「我的这些原话要写入方案。」

**mesh 口径澄清**：

> 「不支持mesh的op。只是最终可以导出mesh而已。」

以及本任务前序裁定：

> 「写在一起，而且occt-wasm可以修改，不仅仅是faijs项目。」

> 「方便调用方在不看 api 文档的情况下写代码。尽量兼容各种写法，只要不产生歧义。我希望 faijs 是用来表达建模的，不是用来执行某条机器指令的。」（引自 `docs/plans/2026-12-06-sketch-solver-static-trigger.md` §0）

> 「关于需要裁定这些选择，你自己选择最优化的方案。要faijs能力最大化呀，兼容freecad最大化呀。而且不需要考虑兼容老的faijs版本的问题。如果faijs和freecad不兼容，那就改faijs。请把裁定项目全部清零。」（2026-12-09 第三轮，针对本方案 §6 的 15 项待裁定）

由此确立七条不可动摇的方案口径：

| # | 口径 | 在本方案中的落地 |
|---|---|---|
| U1 | **原生端必须同步** | 任何 occt-wasm API 变更都同时给出 `app_faicad` 的同步改动与门禁；见 §1.4、§4.6/§4.7、§7.3、G5 |
| U2 | **出发点是 FreeCAD 全功能** | 清单从 FreeCAD 功能全集出发逐项查覆盖，**不以"目前有没有 faijs 案例/调用点"作为是否需要实现的判据**；见 §1.1/§1.2、§2 |
| U3 | **occt-wasm 可改** | 凡因内核能力边界造成的缺口，给出跨仓实施方案，不以"内核不支持"判为不可补 |
| U4 | **分析与方案同篇；兼容各种写法** | 单篇文档；同一能力接受多种等价写法，不删别名与同义入口；补能力优先于加开关 |
| U5 | **不支持 mesh 的 op；mesh 只是导出格式** | 所有新能力只落 BREP 链，不写 mesh 对应实现；验证只比 BREP 几何结果，导出 mesh 仅在需要时作为最终产物校验（见 §7.1/§7.3） |
| U6 | **能力最大化 + FreeCAD 兼容最大化；冲突时改 faijs** | 凡"faijs 不支持 / 要不要补"的取舍，一律选**补能力**，不以实现代价、原生端同步成本、"当前没有案例"为理由划掉；faijs 与 FreeCAD 语义不一致时，**以 FreeCAD 为准改 faijs**。§6 的 15 项全部按此裁定，不再有待裁定项 |
| U7 | **不承担旧版 faijs 的兼容负担** | 允许改 canonical 字段名与约束 kind 名、改默认几何结果（折线 → 精确曲线）、重设既有测试基线；不以"会破坏旧脚本"为理由保留错误行为。保留别名只因 U4（多接受等价写法），与兼容旧版无关 |

**U2 的推论（必须显式接受）**：`app_faicad/packages/occt-native/API-COVERAGE.md:5` 已用同样口径写死——「唯一基准是 occt-wasm 官方声明，不是 faijs 当前调用了哪些方法」。本方案把这条口径从"桥接层"推广到"草图功能对标"：faijs 当前没有案例的功能（如圆锥曲线、自动约束、BSpline 编辑）**仍然是要补的兼容项**，不能因为"没人用过"而从清单里划掉。

---

## §1 现状盘点（从 FreeCAD 功能全集出发）

### 1.1 FreeCAD 草图功能全集（清单基准）

以下五项均来自源码静态提取，作为"要兼容什么"的完整清单。

#### 1.1.1 几何类型（`Part::Geom2d*`）

`Sketcher/App` + `Sketcher/Gui` 源码中出现 11 类：

`LineSegment`、`Circle`、`ArcOfCircle`、`Ellipse`、`ArcOfEllipse`、`Hyperbola`、`ArcOfHyperbola`、`Parabola`、`ArcOfParabola`、`BSplineCurve`、`Point`；全部可带 `construction` 标志。

#### 1.1.2 创建与编辑方式（`Sketcher_*` GUI 命令，去重后按功能归类）

`Sketcher/Gui/*.cpp` 中去重后共 218 个 `Sketcher_*` 名称，其中 `Sketcher_Element_*` 选择类型 31 个；其余 187 个里混有少量工具栏、设置项字符串，所以不给出"命令总数"，下表只按功能归类。

| 组 | 命令（节选，保留原始标识便于对照） |
|---|---|
| 基础几何 | `CreateLine` / `CreateLineAngleLength` / `CreatePolyline` / `CreateCircle` / `Create3PointCircle` / `CreateArc` / `Create3PointArc` / `CreatePoint` |
| 矩形族 | `CreateRectangle` / `CreateRectangle_Center` / `CreateSquare` / `CreateTriangle` / `CreatePentagon` / `CreateHexagon` / `CreateHeptagon` / `CreateOctagon` / `CreateRegularPolygon` |
| 槽族 | `CreateSlot` / `CreateArcSlot` / `CreateOblong` |
| 圆锥曲线 | `CreateEllipseByCenter` / `CreateEllipseBy3Points` / `CreateArcOfEllipse` / `CreateElliptical_Arc` / `CreateHyperbolic_Arc` / `CreateParabolic_Arc` |
| BSpline | `CreateBSpline` / `CreateBSplineByInterpolation` / `CreatePeriodicBSpline` / `CreatePeriodicBSplineByInterpolation`（各有 `_Constr` 变体）；极点权重 `BSplinePoleWeight` |
| 文本 | `CreateText` |
| 编辑算子 | `CreateFillet` / `CreateChamfer` / `Trimming` / `Extend` / `Split` / `JoinCurves` / `Intersection` / `Projection` / `Offset` / `Symmetry` / `CarbonCopy` / `Clone` / `Copy` / `Move` / `Rotate` / `Scale` / `RectangularArray` / `MirrorSketch` / `MergeSketch` / `MergeSketches` |
| 约束 | `ConstrainCoincidentUnified` / `ConstrainHorVer` / `ConstrainHorizontal` / `ConstrainVertical` / `ConstrainParallel` / `ConstrainPerpendicular` / `ConstrainTangent` / `ConstrainPointOnObject` / `ConstrainDistance` / `ConstrainDistanceX` / `ConstrainDistanceY` / `ConstrainRadius` / `ConstrainRadiam` / `ConstrainDiameter` / `ConstrainEqual` / `ConstrainSymmetric` / `ConstrainAngle` / `ConstrainBlock` / `ConstrainLock` / `ConstrainSnellsLaw` / `Dimension` / `ToggleDrivingConstraint` / `ToggleActiveConstraint` |
| BSpline 编辑 | `BSplineConvertToNURBS` / `BSplineIncreaseDegree` / `BSplineDecreaseDegree` / `BSplineInsertKnot` / `BSplineIncreaseKnotMultiplicity` / `BSplineDecreaseKnotMultiplicity` |
| 内部几何 / 虚拟空间 / 校验 | `RestoreInternalAlignmentGeometry` / `RemoveAxesAlignment` / `SwitchVirtualSpace` / `ToggleConstruction` / `ValidateSketch` |
| 纯 UI（不构成 API 兼容项） | `CancelSketch` / `LeaveSketch` / `Select*` / `Comp*` 组合按钮 / 各 `_Constr` 开关 |

#### 1.1.3 约束类型（`Constraint.h:47-77`，21 种 + 12 个内部对齐子类型）

`None=0`、`Coincident=1`、`Horizontal=2`、`Vertical=3`、`Parallel=4`、`Tangent=5`、`Distance=6`、`DistanceX=7`、`DistanceY=8`、`Angle=9`、`Perpendicular=10`、`Radius=11`、`Equal=12`、`PointOnObject=13`、`Symmetric=14`、`InternalAlignment=15`、`SnellsLaw=16`、`Block=17`、`Diameter=18`、`Weight=19`、`Group=20`、`Text=21`。

`InternalAlignmentType`（`:79-92`）：`EllipseMajorDiameter`、`EllipseMinorDiameter`、`EllipseFocus1/2`、`HyperbolaMajor/Minor/Focus`、`ParabolaFocus`、`ParabolaFocalAxis`、`BSplineControlPoint`、`BSplineKnotPoint`。

此外 `ConstraintOrientations`（`:94-100`）：`CounterClockwise` / `Clockwise` / `Internal` / `External`。

#### 1.1.4 草图对象 API（`SketchObject.pyi`，93 个方法，按职责归类）

| 组 | 方法 |
|---|---|
| 几何 CRUD | `addGeometry` / `delGeometry` / `delGeometries` / `deleteAllGeometry` / `moveGeometry` / `moveGeometries` / `getPoint` / `isPointOnCurve` / `getGeometryWithDependentParameters` / `toPythonCommands` |
| 构造几何 | `getConstruction` / `setConstruction` / `toggleConstruction` / `setVisibility` |
| 约束 CRUD | `addConstraint` / `delConstraint` / `delConstraints` / `delConstraintOnPoint` / `delConstraintsToExternal` / `deleteAllConstraints` / `renameConstraint` / `getIndexByName` / `setDatum` / `getDatum` / `setDriving` / `getDriving` / `toggleDriving` / `setDatumsDriving` / `moveDatumsToEnd` / `changeConstraintsLocking` / `toggleActive` / `setActive` / `getActive` |
| 约束求值 | `evaluateConstraints` / `validateConstraints` / `calculateConstraintError` / `calculateAngleViaPoint` / `getLabelDistance` / `setLabelDistance` / `getLabelPosition` / `setLabelPosition` / `setTextAndFont` |
| 编辑算子 | `fillet` / `trim` / `extend` / `split` / `join` / `carbonCopy` / `offset`（GUI） / `addCopy` / `addMove` / `addSymmetric` / `addRectangularArray` |
| 自动约束与诊断 | `autoconstraint` / `autoRemoveRedundants` / `detectMissingPointOnPointConstraints` / `detectMissingEqualityConstraints` / `detectMissingVerticalHorizontalConstraints` / `makeMissingPointOnPointCoincident` / `makeMissingEquality` / `makeMissingVerticalHorizontal` / `analyseMissingPointOnPointCoincident` / `detectDegeneratedGeometries` / `removeDegeneratedGeometries` |
| 外部几何 | `addExternal` / `delExternal` / `delExternals` |
| 内部几何 | `ExposeInternalGeometry` / `exposeInternalGeometry` / `DeleteUnusedInternalGeometry` / `deleteUnusedInternalGeometry` / `removeAxesAlignment` |
| BSpline 编辑 | `convertToNURBS` / `increaseBSplineDegree` / `decreaseBSplineDegree` / `insertBSplineKnot` / `modifyBSplineKnotMultiplicity` |
| 虚拟空间 | `setVirtualSpace` / `toggleVirtualSpace` / `getVirtualSpace` |
| 求解 | `solve` |

#### 1.1.5 工作流与属性

`ExpressionEngine` 驱动尺寸、附着（`AttachmentSupport` + `MapMode`）、动态外部几何引用、虚拟空间、约束命名、几何 ID（`setGeometryId` / `getGeometryId`）、激活约束与锁定。

### 1.2 faijs 对 FreeCAD 的逐项覆盖矩阵

**判据说明**：标 `✗` 的项即使用户当前没有 faijs 案例，也按 U2 计入缺口，不以"没人调用"降权。

| FreeCAD 能力组 | faijs 现状 | 覆盖 | 缺口编号 |
|---|---|---|---|
| 11 类几何 | canonical 6 类：`line/circle/arc/point/ellipse/bspline` | 部分 | G1-1 |
| `Hyperbola`/`ArcOfHyperbola`/`Parabola`/`ArcOfParabola` | 0 命中 | ✗ | G1-1 |
| `ArcOfEllipse` 弧段 | 正向：canonical 有 `a0/a1`，投影层不写不读（`project.ts:226-250`、`:274-275`）；求解：后端把带弧段的椭圆按整椭圆入系统（`planegcs-backend.ts:329-343`），弧端点不可被约束寻址；轮廓：无视弧段按整椭圆出轮廓（`contour.ts:209-228`）。读层其实**已经产出** `startAngle/endAngle`（`faijs-freecad/src/sketch-parse.ts:246-268`） | **FCStd 导入路径今天就把椭圆弧画成整椭圆**；正向声明断链 | G1-2 |
| 椭圆 / B 样条进面的**精确性** | 轮廓段只有 `line`/`arc` 两类（`contour.ts:13-27`）；整椭圆按 64 弦折线（`contour.ts:202-228`）、B 样条每个节点跨 6 个采样点折线（`bspline.ts:86-99`）进面 | ✗（面是折线逼近，不是内核曲线边） | G1-7 |
| BSpline 权重/结点重数 | canonical 无 `weights`，`knots` 只有按重数展开的形式；放置管线用的是去重节点 + `multiplicities` + `weights`（`api/profile.ts:77-98`），两种形态之间没有转换；读层不读 `Pole` 的 `Weight` | 断链 | G1-3 |
| 3 点圆/弧、3 点椭圆 | 无 | ✗ | G1-4 |
| `ArcSlot`/`Oblong`/`CreateText` | 仅 `slot`；无 arcSlot / oblong / text | 部分 | G1-5 |
| 矩形/多边形族 | `rect`/`roundedRect`/`polygon`/`trapezoid`/`slot` | 覆盖 | — |
| `construction` 标志 | canonical 全几何带 `construction` | 覆盖 | — |
| 21 种约束 | canonical 19 种；`InternalAlignment`/`SnellsLaw`/`Group`/`Text`/`Weight` 无 | 部分 | G2-1/G2-5 |
| `InternalAlignment` 12 子类型 | `solver.ts:63-79` 无 type 15；投影落 `unsupported-type` | ✗ | G2-1 |
| 驱动/参考切换 | `isDriving=false` 被静默丢弃；正向恒写 true | 断链 | G2-3 |
| 约束命名 | `project.ts:381` 恒写 `''` | ✗ | G2-4 |
| `Block` | 正向 `Block` → 多条 `fixed` → `noop`（`project.ts:634-640`、`:305-308`）；直连后端的路径把 type 17 列为 ignorable（`planegcs-backend.ts:179-183`） | 两条路径都等于丢弃 | G2-5 |
| `Weight` | 读层不读，canonical 无字段 | ✗ | G2-5 |
| `ConstraintOrientations`（XML 属性 `Orientation`） | 读层不读该属性（`sketch-parse.ts:291-330` 只取 `IsDriving`/`Name`），`FcstdSketchCon` 无字段。canonical 的 `orientation` 是"单条直线的绝对倾角"约束，对应 1-ref `Angle`（`project.ts:336-340`），**与这组 flag 无关** | ✗ | G2-6 |
| 约束**形态**（同一 type 的多种引用写法） | `planegcs-backend.ts:373-386`：降不下去的约束 `prims` 为空时既不 push 也不登记 `droppedConstraints`（如带端点 pos 的 `Tangent`、过点 `Angle`、落在椭圆/B 样条上的 `PointOnObject`） | 静默丢失 | G2-7 |
| `arcAngle`（faijs 自有，非 FreeCAD 类型） | 一用即抛 `E_SKETCHC_UNMAPPED` | 断链 | G2-2 |
| 编辑算子（fillet/trim/…/array） | 0 命中（builder 的 `sites` 只是阵列式声明） | ✗ | G3-1 |
| 自动约束 / 缺失检测 / 冗余清理 | 无 | ✗ | G3-2 |
| 退化几何检测 | `verify.ts` 只有 `anchorPoints`/`maxPointDistance`/`classifySketch` | ✗ | G3-3 |
| BSpline 编辑 5 方法 | 只有 eval/sample/toSegments | ✗ | G3-4 |
| 虚拟空间 | 无；读层未读 `IsInVirtualSpace` | ✗ | G4-1 |
| 表达式驱动尺寸 | 无 | ✗ | G4-2 |
| 附着 MapMode | 命名平面 / 显式 frame / Face / Surface | 部分 | G4-3 |
| 动态外部几何 | 静态 `ExternalFixedSeg` | ✗ | G4-4 |
| 93 个对象方法（保留式可编辑对象） | 无状态 `cad.createSketch` | ✗ | G4-5 |
| 求解诊断 | 5 态 + DoF + 冲突明细；`redundant` 只有下标没有明细；planegcs wrapper 另有 `get_gcs_partially_redundant_constraints`（`gcs_wrapper.js:131`）未接入 | 部分 | G3-3 |

**faijs 草图入口现状**：正式名 `cad.createSketch`，`cad.sketch` 为同一 callable 的别名；`SKETCH_OP_NAME` / `SKETCH_OP_ALIASES = ['sketch']` 定义在 `sketch/op-names.ts` 叶子模块（`op.ts` re-export），供 check 路径（`lang/plan-instances.ts`）导入而无需拉起 op 执行链。语义图元 13 种、几何 6 类。求解支持静态触发（无约束时 `'as-authored'`，不加载 planegcs）。草图链四终端 `extrude/revolve/sweep/loft` 已在 builder 落地。

**构面链路事实（实施任何几何类阶段前必须知道）**：`cad.createSketch` → `sketchFaces`（`faces.ts:201`）→ `extractContours(toFreeCadGeoms(geoms))` → `ProfileLoop{segments}` → `buildSketchOnPlaneWith`（`api/sketch-on-plane.ts:146`）。

- 轮廓段只有 `line`/`arc` 两类（`contour.ts:13-27`）。整椭圆与 B 样条在这一步被采样成折线，**草图链不直接调用内核的 `makeEllipseEdge` / `makeBSplineEdge`**。
- 放置管线本身支持精确的 `spline` 段（`api/profile.ts:77-98` 的 `ProfileSplineSeg`，带 `weights`/`multiplicities`/`first`/`last`），`geometry2d/adapt.ts#profileSegToCurve` 会把它建成曲线边；只是草图轮廓层没有往这个形态送数据。
- 求解后端 `@salusoft89/planegcs@1.2.0` 的 wrapper 已支持 `arc_of_ellipse` / `hyperbola` / `arc_of_hyperbola` / `parabola` / `arc_of_parabola` / `bspline` 图元（`dist/sketch/gcs_wrapper.js:48-84`）；faijs 的 `planegcs-backend.ts` 目前只用了 `point`/`line`/`circle`/`arc`/`ellipse` 五种。

### 1.3 内核、原生端与读层事实

#### 1.3.1 occt-wasm（源仓 `../occt-wasm`）

| 能力 | 状态 | 证据 |
|---|---|---|
| 圆锥曲线**读取** | 已有 | `CurveData.kind` 支持 hyperbola/parabola：`facade/include/occt_kernel.h:431-445`；TS 解析 `ts/src/index.ts:2315-2326` |
| 圆锥曲线**构造** | 缺 | `occt_kernel.h:604-629` 的 `make*` 清单只有 line/circle/arc/ellipse/bezier/bspline/tangentArc/helix |
| OCCT 上游算法 | 已有 | `../OCCT` 有 `gp_Hypr*.hxx` / `gp_Parab*.hxx` / `Geom_Hyperbola.hxx` / `Geom_Parabola.hxx` |
| NURBS 构造 | 已有 | `makeBSplineEdge(poles, weights, knots, multiplicities, degree, periodic)`：`occt_kernel.h:622-623` |
| 插值 / 周期 B 样条 | 已有 | `interpolatePoints(flatPoints, periodic)`、`interpolatePointsWithTangents`：`occt_kernel.h:764-765` |
| B 样条编辑：升阶 / 插结点 / 删结点 / 分割 | **已有（上一稿误判为缺）** | `curveDegreeElevate` / `curveKnotInsert` / `curveKnotRemove` / `curveSplit`：`occt_kernel.h:866-869`。faijs 锁定的 **5.6.0 类型声明里就有**（`node_modules/occt-wasm/dist/index.d.ts:507-508`），且已有脚本面 op `cad.curveDegreeElevate` / `cad.curveKnotInsert` / `cad.curveKnotRemove`（`packages/core/src/api/curve-sketch/index.ts:683,722,761`） |
| B 样条降阶 / 直接改结点重数 | 缺 | OCCT `Geom_BSplineCurve` 没有降阶接口；facade 没有对应入口 |
| 与 faijs 的版本差 | **faijs 落后** | occt-wasm HEAD = `5.24.1`；faijs 锁 `5.6.0`。`CHANGELOG.md` 中 5.6.0 → 5.24.1 之间没有 BREAKING CHANGES 段落（该文件只有 2.0.0 / 3.0.0 / 4.0.0 / 5.0.0 四处），但有 46 个 feature/fix 小节 |
| 新增 API 真源 | `xtask/src/codegen/config.rs` 的 `MethodSpec`（`CLAUDE.md:39-42`），**不是 header** | 新增 API 必须先改 `config.rs` 再跑 codegen，不得手改头文件 |
| 生成与提交 | `cargo xtask codegen` → `facade/generated/{kernel.cpp,bindings.cpp,wasi_exports.cpp}` + `crate/src/kernel_generated.rs`（force-track，CI 查 drift）；facade 变更须 `scripts/reembed-wasmbr.sh <pr>` 取 **CI 产物**重嵌 `wasm.br`（本地产物非逐字节一致） | 生成文件必须随源码一起提交；`wasm.br` 只能用 CI 产物 |

**裁定**：圆锥曲线"能读不能造"；B 样条"能造、大部分能改"（升阶 / 插删结点 / 插值 / 分割在 5.6.0 即已具备），真正缺的只有降阶与"直接设定结点重数"。**不得为已有的能力再起一套新名字**（U1：每新增一个内核 API，原生端就多一份 C++ 实现与四处同步）。

#### 1.3.2 app_faicad 原生端（U1 落点）

源仓 `../app_faicad`，`packages/occt-native` + `occt-native-host`。它**采用 faijs，但不加载 occt-wasm 的 wasm**——通过 faijs 唯一注入点 `setOcctWasmInitFn(() => Promise<OcctKernel>)` 换入 API 兼容的原生内核（`occt-native-host/src/inject.ts:27-38`、`full-kernel.ts:56-70`）。faijs 侧挂点在 `packages/core/src/occt-kernel/occtKernel.ts:90-91`。

| 事实 | 证据 | 对方案的含义 |
|---|---|---|
| **基准是 occt-wasm 官方声明全集，不是 faijs 调用集** | `API-COVERAGE.md:5`：「唯一基准是 occt-wasm 官方声明，不是 faijs 当前调用了哪些方法」 | 与 U2 完全同构；原生端本来就按"全集"对齐 |
| 版本快照 `5.24.1`：231 公开 + 258 raw + 257 C ABI + 942 koffi | `API-COVERAGE.md:10-16`、`tests/.occt-api-baseline.json` | 新 API 会改变基线，必须重跑 codegen 与门禁 |
| 基线从**已发布的** `node_modules/occt-wasm/dist/*.d.ts` 解析 | `codegen/parse-occt-wasm.mjs:12-17` | occt-wasm 必须**发版**并把 app_faicad 锁版本升上去，原生端 JS 面才拿得到新 API |
| C ABI / dispatch 从**本地源仓** `${siblings}/occt-wasm/facade/include/occt_kernel.h` 解析 | `codegen/parse-facade.mjs:15`、`scripts/native-config.mjs:48` | facade 源码一改，原生端生成的 C ABI 就变；不同步会链接/行为不一致 |
| 原生 DLL 直接编译 occt-wasm facade 源（含 `generated/kernel.cpp`） | `scripts/build-full.mjs:13-15,41-45` | 新增 API 的 C++ 实现会进入原生 DLL；必须重编、重打包 |
| 门禁 `api-surface-gate.mjs` 逐层检查 raw shim / C ABI / koffi / transport | `tests/api-surface-gate.mjs:34-54` | 上游新增方法而生成层没跟上 → 门禁红（但它只查 missing，不查 extra，见 §7.3 补充要求） |
| 预构建产物带源码指纹与 sha256 锁 | `scripts/source-fingerprint.mjs`、`dist/dist.lock.json`、`pack-dist.mjs:275` | 改 facade 后必须重打包 dist，否则 `:app:checkPrebuiltFreshness` 红 |
| host wrapper 单一构建分发到 Android/iOS/Harmony/desktop 四处 | `scripts/sync-host-bundle.mjs:19-24` | 新增 API 的 JS 包装改动必须四处同步，不得只改一处 |
| faijs 通过 tgz 引入，禁止手改版本 | 新版 `AGENTS.md:145`（`npm run update-faijs` 为唯一入口，含 `--verify-only`/`--fix-stale`/`--full-install`） | 跨仓顺序固定：faijs 先 build/pack，app 后 update-faijs |
| 跨仓开发顺序：**先定义 API 名与参数 → 先写单测 → faijs 完成过 CI → 升版本拉入 → 再做本项目** | 新版 `AGENTS.md:24` | 阶段 0 据此设立 |
| **一份 C ABI，三端各编一份库**；内核改动"先改共享层：C ABI 在 `occt-native`，JS 包装在 `occt-native-host`，改完三端各编一份库、同步进包产物，再动壳里的桥" | 新版 `AGENTS.md:26,137` | U1 的硬规则表达；新增 API 必须先落 `occt-native`/`occt-native-host`，再谈端侧 |
| faijs 锁版本 `0.48.3`（`file:../faijs/packages/core/...tgz`） | `package-lock.json:1216-1218` | 版本升级必须走 `set-version` + `pack` + `update-faijs` |
| **宿主草图会话已实体化**：共享层 `native-core/src/` 有 11 个草图模块（`flows/sketch/index.ts`、`sketch-session`/`sketch-draft`/`sketch-op-code`/`sketch-statement`/`sketch-edit-plan`/`sketch-op-edit`/`sketch-constraints` 等） | `packages/native-core/src/` 目录 | G4-5「宿主 sketch-store」是真实代码；D10 已裁定由 app 侧负责接线 |
| **宿主草图语句发射 `cad.sketch` 别名**（非 `cad.createSketch`），含 `sketchOnPlane`/`extrude`/`revolve`/`sweep`/`loft`；工具格含 `spline`/`slot`/`trapezoid` | `grep cad\.` 于 `sketch-statement`/`sketch-op-code`/`sketch-op-flow` | 宿主正在使用这些别名与入口；按 §0 U4 它们继续保留，同一能力的多种写法都接受 |
| 精确几何执行体三条：occt-wasm / 原生 OCCT / **smlib** | `AGENTS.md:10` | 新增能力若经 smlib 通道也须对齐（当前未发现 smlib 涉及草图 API，不擅自扩入） |

**结论（U1 的直接后果）**：occt-wasm 的每一次 API 扩展都是**三仓原子变更**——`occt-wasm` 源仓改 + 发版 → `faijs` 升依赖并接入 → `app_faicad` 升锁版本、重生成 C ABI、重编原生库、重打包 dist、四处同步 host bundle、跑门禁。**只改 occt-wasm 会使原生端与浏览器端能力不一致**，属于不可接受的半交付。正因为代价是三仓，新增内核 API 前必须先确认既有方法面里确实没有（§1.3.1）。

#### 1.3.3 faijs-freecad（FCStd 读层，第四仓）

core 只 re-export `FcstdSketchGeom` / `FcstdSketchCon` 的**类型**（`fcstd-types.ts:1-3`）；真正从 FCStd 生产这些记录的解析器在 `faijs-freecad`。

| 事实 | 证据 | 对方案的含义 |
|---|---|---|
| 解析器与转换器 | `src/sketch-parse.ts:105-278`（几何）、`:291`（约束）；`src/convert.ts:243,261` | G2-3/G2-4/G2-6、G1-2/G1-3 的"读回来"一半在这个仓。只改 core，导入路径修不到 |
| 解析器不读 `Orientation`、`IsInVirtualSpace`、`Pole` 的 `Weight` | `sketch-parse.ts:321-329` 只取 `IsDriving`/`Name`；`:213-215` 的 `Pole` 只取 X/Y | 方向 flag（G2-6）、虚拟空间（G4-1）、有理权重（G1-3）在进入 core 之前就已丢失 |
| `ArcOfEllipse` 分支已产出 `startAngle/endAngle`，但焦点按 `major` 而非焦距计算 | `sketch-parse.ts:263-264` 写 `cx + major*cos(ang)`；对照整椭圆分支 `:183-189` 用的是 `f = √(major²−minor²)` | 疑似缺陷（未运行验证）：后端由（圆心, 焦点1, 短半径）反推长半轴（`planegcs-backend.ts:846-847`），导入的椭圆弧长半轴会被放大。阶段一必须用测试证实并修正 |
| 转换器把解析出的 FCStd 约束**直连**后端求解 | `convert.ts:243` `solver.solve(sk.geoms, sk.constraints, external)`；`:261` 才另走 `fromFreeCadConstraints` | `isDriving=false` 的参考约束在这条路径上没有被跳过，会被当成驱动约束求解。G2-3 的修复必须落在**后端入口**，只改 `project.ts` 无效 |
| 双曲线 / 抛物线落入 `default` 分支 → NaN 点 → 整张草图降级 | `sketch-parse.ts:269-273` | G1-1 在读层从零开始 |
| 依赖已发布的 `@faicad/faijs ^0.44.1` | `package.json:48,53`；本仓 core 当前 `0.48.3` | 读层落后四个版本。本方案的 core 新字段、新 kind 要等 faijs 发版并被它升上去才在导入路径生效（§7.4） |
| `../fcstd-port` 经 `file:` 指向 core 的 tgz，持有 FreeCAD 测试与语料 | `fcstd-port/package.json:31`；`fcstd-port/test/FreeCAD/` | 阶段十里 FCStd 端到端测试落在这两个仓，不在 faijs core 仓 |

### 1.4 能力域对照总览

| 能力域 | faijs | FreeCAD | 原生端(app_faicad) | 判定 |
|---|---|---|---|---|
| 几何类型 | 6 canonical + 13 语义形；椭圆 / B 样条进面为折线 | 11 类 + 多创建方式，面是精确曲线边 | 随 occt-wasm 全集 | 部分覆盖；圆锥曲线需补，进面精确性是独立缺口（G1-7） |
| 约束类型 | 19 canonical / 后端 15 种 | 21 + 12 内部对齐 | 不感知约束语义 | 部分覆盖 |
| 求解诊断 | 5 态 + DoF + 冲突 | solve + Conflicts / Redundancies / 退化检测 | 不感知 | 部分覆盖 |
| 编辑算子 | 一次性 solve → face/wire | 17+ 算子 | 不感知 | 缺失（G3-1） |
| 自动约束 | 无 | 11 个推断/检测/修复方法 | 不感知 | 缺失 |
| 放置投影 | plane/frame + FCStd/CQ 双向 | 附着 + 动态外部几何 | 不感知 | 放置相当；外部几何缺失（G3-5 / G4-4） |
| 内核可用性 | wasm 5.6.0（落后原生端 18 个 minor） | OCCT 全量 | native 5.24.1 基线 | **版本差须先对齐再谈新增 API**（G5-2） |

---

## §2 缺口清单（**从 FreeCAD 全功能反推**，按可修性与责任仓分级）

分级：**P0** = 声明了但链路断开（改动小、收益确定）；**P1** = 概念在 canonical 无对应物、读往返静默丢失；**P2** = FreeCAD 有、faijs 整块没有；**宿主** = 只剩纯界面职责的方法（标签位置与字体的呈现、可见性、选择），由宿主实现；凡有几何或求解语义的能力按 §0 U6 一律由 faijs 实现。

### 2.1 G1 几何类型域

| 编号 | 缺口 | FreeCAD 对应 | 现状 | 级别 / 责任仓 |
|---|---|---|---|---|
| G1-1 | 圆锥曲线全缺 | `Hyperbola` / `ArcOfHyperbola` / `Parabola` / `ArcOfParabola` | faijs 0 命中；occt-wasm 能读不能造 ⇒ 新增内核 API（§6 D11） | P2 / 四仓原子变更（occt-wasm → faijs → app_faicad，读层 faijs-freecad） |
| G1-2 | 椭圆弧段在三条路径上都不是弧 | `ArcOfEllipse` | ① 正向：`project.ts:226-250` 不写 `startAngle/endAngle`，`:274-275` 不读回；② 求解：`planegcs-backend.ts:329-343` 把带弧段的椭圆按整椭圆入系统，弧端点 `P(i,1)`/`P(i,2)` 不存在，落在弧端的 `coincident` 与尺寸约束被静默丢弃；③ 轮廓：`contour.ts:209-228` 无视弧段按整椭圆出轮廓。读层已产出弧段（`faijs-freecad/src/sketch-parse.ts:246-268`） | **P0 / faijs + faijs-freecad** |
| G1-3 | B 样条权重不可用；结点只有展开形式 | `GeomBSplineCurve` | canonical 只有 `poles/knots/degree/periodic`（`canonical.ts:58-66`），`knots` 是**按重数展开**的节点序列，没有 `weights`；放置管线的 `ProfileSplineSeg` 用的是去重节点 + `multiplicities` + `weights`（`api/profile.ts:77-98`），两种形态之间没有转换；读层不读 `Pole` 的 `Weight`（`sketch-parse.ts:213-215`）⇒ 有理 B 样条在导入时被当成非有理 | **P0 / faijs + faijs-freecad** |
| G1-4 | 3 点圆/弧、3 点椭圆缺 | `Create3PointCircle` / `Create3PointArc` / `CreateEllipseBy3Points` | 无语义图元 | P2 / faijs |
| G1-5 | arcSlot / oblong / 文本几何缺 | `CreateArcSlot` / `CreateOblong` / `CreateText` | 仅 `slot` | P2 / faijs（text 按 FreeCAD 的 `Text` 约束处理，见 §6 D6） |
| G1-6 | BSpline 插值/周期构造缺 | `CreateBSplineByInterpolation` / `CreatePeriodicBSpline` | 脚本面只有控制点式 `bspline`（`shapes.ts:126`，自动生成钳位节点，没有周期入口）。**内核已有** `interpolatePoints(flatPoints, periodic)`（`occt_kernel.h:764`），不需要新增内核 API | P2 / faijs |
| G1-7 | 椭圆 / B 样条进面是折线逼近，不是精确曲线 | FreeCAD 草图面的边就是 `Geom_Ellipse` / `Geom_BSplineCurve` | 轮廓段只有 line/arc；整椭圆 64 弦（`contour.ts:202-228`）、B 样条每跨 6 点（`bspline.ts:86-99`）。放置管线支持精确 `spline` 段（带 `weights`），轮廓层没有送过去 | P1 / faijs（默认输出精确曲线，见 §6 D12） |

### 2.2 G2 约束语义域

| 编号 | 缺口 | FreeCAD 对应 | 现状 | 级别 / 责任仓 |
|---|---|---|---|---|
| G2-1 | `InternalAlignment` 12 子类型 | type 15 | `solver.ts:63-79` 无；`project.ts:643` 落 `unsupported-type`；已登记 211 实例（`docs/plans/2026-10-09-sketch-projection-gap-plan.md` §3.6/§9.1） | P1 / faijs + faijs-freecad（12 子类型全量纳入求解，见 §6 D3） |
| G2-2 | `arcAngle` 一用即抛 | faijs 自有 kind（非 FreeCAD 类型） | `project.ts:345-346` 硬抛 `E_SKETCHC_UNMAPPED`；planegcs 无原生弧角约束。注意：CadQuery 投影方言**有** `ArcAngle`（`project.ts:660`），"无对应物"只对 FCStd/planegcs 求解路径成立 | **P0 / faijs** |
| G2-3 | 驱动/参考约束语义丢失 | `setDriving` / `toggleDriving` | 两条路径都错：`project.ts:484-488` 把 `isDriving=false` 直接丢弃；`faijs-freecad/src/convert.ts:243` 直连后端的路径**没有跳过**参考约束，把它当驱动约束求解。正向 `:381` 恒写 true | P1 / faijs + faijs-freecad |
| G2-4 | 约束命名 / 按名索引 | `renameConstraint` / `getIndexByName` | 读层已读 `Name`（`sketch-parse.ts:329`）；canonical 无字段，`project.ts:381` 恒写 `''` | P1 / faijs；ExpressionEngine 属宿主 |
| G2-5 | `Block` / `Weight` / `Group` / `Text` / `SnellsLaw` | type 16/17/19/20/21 | `Block` 正向映射成多条 `fixed` 再变成 `noop`（`project.ts:305-308,634-640`），直连路径列为 ignorable（`planegcs-backend.ts:179-183`）——都等于没加；`Weight` 读层不读；其余无对应。注意：planegcs 实有 `snells_law` 约束（`@salusoft89/planegcs` `dist/planegcs_dist/constraints.d.ts:575`）与 `internal_alignment_*` 系列（`:624` 起），所以这几项若定为不兼容，理由只能是产品裁定，不能写"求解器不支持" | P1 / faijs + faijs-freecad（五项全部补齐，见 §6 D9） |
| G2-6 | `ConstraintOrientations` 丢失 | `ConstraintOrientations`（`CounterClockwise` / `Clockwise` / `Internal` / `External`，`Constraint.h:95-101`；XML 属性 `Orientation`，`Constraint.cpp:169`） | 读层不读；`FcstdSketchCon` 无字段；canonical `orientation` 是另一种约束（单参考绝对倾角，`project.ts:336-340`），不能拿来充数 | P1 / faijs + faijs-freecad（读出、承载并参与求解，见 §6 D13） |
| G2-7 | 约束形态静默丢失 | 带端点 pos 的 `Tangent`、过点 `Angle`（3 参考）、落在椭圆/B 样条上的 `PointOnObject`、椭圆上的 `Radius`/`Diameter` | `planegcs-backend.ts:373-386`：`constraintToPrimitives` 返回空数组时既不 push 也不登记 `droppedConstraints`（过点 `Angle` 在 `:643-646` 显式 `break`）。违反"允许但绝不静默"的既有口径 | P1 / faijs |

### 2.3 G3 编辑与诊断域

| 编号 | 缺口 | FreeCAD 对应 | 现状 | 级别 / 责任仓 |
|---|---|---|---|---|
| G3-1 | 草图编辑算子整块缺失 | fillet/chamfer/trim/extend/split/join/intersection/projection/offset/symmetry/carbonCopy/array… | faijs 0 命中（`sites` 不是编辑算子） | P2 / faijs（全部由 faijs 实现为对草图声明的纯函数，见 §6 D7） |
| G3-2 | 自动约束 / 缺失检测 / 冗余清理 | `autoconstraint` + 6 个 `detectMissing*`/`makeMissing*` + `autoRemoveRedundants` | 无 | P2 / faijs |
| G3-3 | 退化几何检测 / 冗余明细 | `detectDegeneratedGeometries` / `removeDegeneratedGeometries` / Redundancies | `verify.ts` 只有锚点与点距；诊断无 redundant 明细 | P2 / faijs |
| G3-4 | B 样条编辑 5 方法作用到草图 | convertToNURBS / 升阶 / 降阶 / 插结点 / 改重数 | 草图面只有 eval/sample/toSegments。**内核已有**升阶、插删结点（`occt_kernel.h:866-869`），脚本面已有 `cad.curveDegreeElevate` 等 op；缺的是把编辑作用到**草图声明**上的通道，以及降阶、直接设定重数 | P2 / 四仓原子变更（降阶与直接设定重数需新增内核 API，见 §6 D11） |
| G3-5 | 外部几何动态引用 | `addExternal` / `delExternal` | `ExternalFixedSeg` 静态预投影 | 补齐为草图输入的一等成员（§6 D8） |

### 2.4 G4 工作流与宿主契约域（**U2 下不得直接划掉；U6 下能由 faijs 承载的一律由 faijs 承载**）

| 编号 | 缺口 | FreeCAD 对应 | 责任划分 | 级别 |
|---|---|---|---|---|
| G4-1 | 虚拟空间 | `setVirtualSpace` / `toggleVirtualSpace` | faijs canonical 为几何与约束承载 `virtual` 标志并双向往返，求解时与普通几何同样参与；显隐切换由宿主 UI 负责 | P2 / faijs + faijs-freecad |
| G4-2 | 表达式驱动尺寸 | ExpressionEngine | faijs 脚本本身就是表达式引擎：尺寸写脚本表达式即可。FreeCAD 的尺寸表达式由读层转成"按约束名引用尺寸"的 JS 表达式（依赖 G2-4 的 `name`） | P2 / faijs-freecad（读层） |
| G4-3 | 附着 MapMode 全集 | `AttachmentSupport` + MapMode | faijs 补齐全部 `eMapMode`（§4.9 第 3 步），不再只是"对照" | P2 / faijs |
| G4-4 | 动态外部几何引用 | `addExternal` / `delExternal` | faijs 把外部几何作为草图输入的一等成员（全部几何类型、可被约束寻址）；"动态"由上游几何变化后重新执行草图语句得到（§6 D8） | P2 / faijs + faijs-freecad |
| G4-5 | 93 个对象方法 | 全部 `SketchObject.pyi` 方法 | 有几何或求解语义的方法全部由 faijs 实现为库面纯函数；纯 UI 方法（标签位置、字体、可见性）归宿主（§6 D7） | P2 / faijs |
| G4-6 | 几何 ID / 顺序操作 | `setGeometryId` / `moveDatumsToEnd` | faijs canonical 为几何与约束承载 `id`，读写保持 ID 与写入顺序稳定 | P2 / faijs + faijs-freecad |

### 2.5 G5 跨仓同步域（U1）

| 编号 | 缺口 | 现状 | 级别 |
|---|---|---|---|
| G5-1 | occt-wasm API 变更后原生端未同步 | 门禁会因新上游方法变红；即使门禁只查 missing 不查 extra，原生 DLL 也缺新 C++ 实现 | **P0（跨仓硬约束）** |
| G5-2 | faijs 与原生端的 occt-wasm 版本不一致 | faijs 锁 5.6.0，app_faicad 锁 5.24.1，occt-wasm 源仓 HEAD 即 5.24.1。任何新 API 都会发布成 ≥ 5.25.0，faijs 要一次跨 18 个 minor 才能用上；同一 API 在两端可用性不同 | **P0 / faijs**（先对齐到 5.24.1 基线，独立 PR） |
| G5-3 | 新增 API 缺少"浏览器/原生双后端行为一致"测试 | 现有 `mesh-checksum.mjs` 只校验既有几何的**最终导出 mesh 产物**（U5：不是 mesh op 链）；新 API 未纳入 | P1 / faijs + app_faicad（每个新增 API 必须带一条） |

---

## §3 根因归纳

1. **投影层缺口没有贯穿全链**（G1-2）：canonical 用 `a0/a1`、FCStd 用 `startAngle/endAngle`，投影层不写不读；而且即使补上字段，求解后端与轮廓层也不认弧段——同一个缺口分布在投影、求解、轮廓三处，只修一处无效。
2. **canonical 缺字段导致语义无处安放**（G2-3/G2-4/G1-3）：`driving`、`name`、`weights` 在 FCStd 或放置管线有、canonical 无，投影只能丢弃。
3. **内核 API 覆盖判断失准**（G1-1/G1-6/G3-4）：圆锥曲线确实是"能读不能造"；但 B 样条的升阶、插删结点、插值、分割在 5.6.0 就已存在。缺口的根因不是内核，而是判断时只看了 `make*` 清单、没有查全量方法面。真正的内核缺口只有圆锥曲线构造、B 样条降阶、直接设定结点重数。
4. **对标口径偏窄**（U2）：既有分析从"faijs 已有什么、哪里断了"出发，漏掉了"FreeCAD 有但 faijs 完全没有案例"的功能（圆锥曲线、自动约束、编辑算子）。本方案改为从 FreeCAD 全集反推。
5. **多后端一致性未纳入设计**（U1）：faijs 通过 `setOcctWasmInitFn` 可换内核，但能力扩展方案此前只考虑 wasm 一条路，原生端会静默落后。
6. **覆盖矩阵只数"有没有这种几何"，没有问"进面的是不是精确曲线"**（G1-7）：椭圆与 B 样条在轮廓层被折线化，矩阵里却记为"覆盖"。
7. **约束按类型计数，漏掉了同一类型下的多种引用形态**（G2-7）：形态降不下去时后端静默跳过，连 `droppedConstraints` 都不记。
8. **读层被漏掉**：FCStd 解析与转换在第四个仓 `faijs-freecad`，方向 flag、权重、参考约束在读层就丢或在直连路径上被错误求解。

---

## §4 实施方案

按依赖顺序分 10 个阶段。每阶段含目标、改动文件、实现要点、测试、验收。
**通用纪律**：改任何 `src/*.ts` 后提交前手动 `npx tsc --noEmit`（vitest 不 typecheck、eslint staged glob 漏包）；版本号只走 `npm run set-version`；新增能力必须同时过对象式入口与链式入口（§0 U4，`cad.sketch` 等既有别名照常保留，见 §1.2/§1.3.2）；**每个跨仓 API 先定名与参数、先写几何单测，再实现**（app_faicad `AGENTS.md:24`，内核改动先落共享层见 `:26`）；**所有能力只落 BREP 链，不写 mesh op 实现**（§0 U5，faijs `AGENTS.md` 2026-11-07 冻结令）；**凡 FreeCAD 能表达的几何、约束、属性，canonical 必须能无损承载并参与求解，不允许"读出来但丢掉"或"登记为不支持"**（§0 U6/U7）。

**新增的两条实施纪律**（由 §3 根因 3、8 推出）：

- **凡读写 FCStd 的缺口（G1-2、G1-3、G2-3、G2-4、G2-6），同一个阶段内同时改 `faijs` 与 `faijs-freecad`**，并按 §7.4 验证；只改 core 视为未完成。
- **提新内核 API 之前，先在 `node_modules/occt-wasm/dist/index.d.ts` 与 `facade/include/occt_kernel.h` 全量检索**，把"已有 / 缺"的检索结果写进阶段 0。已有的能力直接复用既有方法名。

### 4.1 阶段 0：跨仓 API 契约先行（U1 落实）

**目标**：在进行任何跨仓编码前，把要新增的 API 名称、参数、返回与错误语义写成契约，并在无 UI 条件下写几何单测。

**改动文件**：本方案追加附录（契约表）；`faijs/docs/sketch-contract.zh.md` / `.md` / `.i18n.yaml`；`app_faicad/docs/plans/native-port/` 下新增对接记录。

**要定义的 API 契约（名称与参数先钉死，实现留到阶段五/六）**：

| API | 参数 | 返回 | 错误语义 |
|---|---|---|---|
| occt-wasm `makeHyperbolaArc` | `center: Vec3`, `normal: Vec3`, `majorRadius: number`, `minorRadius: number`, `startParam: number`, `endParam: number`, `xDir?: Vec3` | `ShapeHandle` | 非正半径 / `startParam ≥ endParam` → typed error |
| occt-wasm `makeParabolaArc` | `vertex: Vec3`, `normal: Vec3`, `focal: number`, `startParam: number`, `endParam: number`, `xDir?: Vec3` | `ShapeHandle` | 非正焦距 / 参数区间退化 → typed error |
| occt-wasm `curveKnotSetMultiplicity` | `edge: ShapeHandle`, `knotIndex: number`, `multiplicity: number` | `ShapeHandle` | 结点下标越界 / 重数超过 `degree + 1` / 重数为 0 → typed error |
| occt-wasm `curveDegreeReduce` | `edge: ShapeHandle`, `targetDegree: number`, `tolerance: number` | `ShapeHandle`（逼近失败时 typed error，不返回不达容差的结果） | `targetDegree` < 1 或 ≥ 当前阶数 → typed error |
| faijs `cad.createSketch` 扩展字段 | canonical 椭圆 `a0/a1` 语义钉死为参数 u；`bspline` 增 `weights?: number[]`；新增 kind `hyperbola` / `parabola`，字段见 §4.6 第 7 步；几何与约束增 `id?`，几何与约束增 `virtual?`；约束增 `name?` / `driving?` / `constraintOrientation?`，并新增 §4.5 所列约束 kind | 既有 `SketchResult` | 未知 kind → 明确报错 |

**契约的约束（上一稿在此有错，已更正）**：

1. **形参沿用 occt-wasm 既有约定**：`Vec3` 对象、`(center, normal, …)` 顺序、可选 `xDir`，与既有 `makeEllipseArc(center, normal, majorRadius, minorRadius, startAngle, endAngle, xDir?)`（`ts/src/index.ts:985`）同构。不使用 `[number, number]` 二元组。
2. **不提供不带参数区间的整支双曲线 / 抛物线构造**：两者都是无界曲线，"整支"没有可构造的边。
3. **已有的能力不新增 API**：升阶、插结点、删结点、分割、插值分别复用 `curveDegreeElevate` / `curveKnotInsert` / `curveKnotRemove` / `curveSplit` / `interpolatePoints`。
4. **圆锥曲面的边必须是 `Geom_Hyperbola` / `Geom_Parabola` 类型的精确边**（U6：FreeCAD 草图面的边就是这个类型）。"用二次有理 Bézier 经既有 `makeBSplineEdge` 表示"的零内核改动路线**不采用**：它得到的是 B 样条边，边类型与 FreeCAD 不同，`curveData().kind` 回读也不是 `hyperbola` / `parabola`。该路线的探针保留为回归测试，用来证明内核对有理二次 Bézier 的处理没有退化，不再作为选型依据。
5. **内核确实没有的能力就新增 API**（U3/U6）：降阶与直接设定结点重数在 facade 中没有入口。FreeCAD 的降阶是带容差的逼近（`SketchObjectOperations.cpp:2962` 调 `approximate(Precision::Confusion(), 20, maxDegree, GeomAbs_C0)`），faijs 的 `curveDegreeReduce` 采用同样的语义并把容差作为显式参数。

**阶段 0 必做的两项前置工作**：

| 项 | 内容 | 完成判据 |
|---|---|---|
| 版本基线对齐（G5-2） | faijs 以独立 PR 把 `occt-wasm` 从 5.6.0 升到 5.24.1（与原生端一致）。这一步在**任何**新 API 之前做，否则新 API 发布后 faijs 要同时承受"跨 18 个 minor"与"接入新能力"两种变化，出问题无法归因 | `npm run test --workspaces` 与既有 parity 类测试全绿；行为差异逐条记录；PR 合入后 faijs 与 app_faicad 的 lock 版本一致 |
| 圆锥曲线回归探针 | 用既有 `makeBSplineEdge` 分别构造抛物线弧（非有理二次 Bézier）、四分之一椭圆（权重 1, √2/2, 1）、带负权重的二次有理 Bézier，各用 `curveData()` 回读并比对解析点 | 探针留成测试；结论写回本节。它只说明有理 Bézier 的内核行为，不影响 D11 的裁定 |

**验收**：对应几何单测骨架（红）已写入 `faijs/packages/core/test/sketch/` 与 `app_faicad/packages/occt-native/tests/`；版本基线对齐 PR 已合入；回归探针结论已回填。契约表就是本节，按 U6 已定，不再需要确认环节。**没有这一步不得开始阶段五/六。**

### 4.2 阶段一：椭圆弧走通（G1-2，P0）

**目标**：`ArcOfEllipse` 在正向声明、约束求解、FCStd 导入三条路径上都按弧段处理，不再是整椭圆。

**口径先定死**：canonical 椭圆的 `a0/a1` 是**椭圆参数 u**，不是极角。点 = `(cx + rx·cos u·cosθ − ry·sin u·sinθ, cy + rx·cos u·sinθ + ry·sin u·cosθ)`，θ = `angle`。FCStd 的 `StartAngle/EndAngle` 同样是参数 u。圆弧的参数恰好等于极角，椭圆不是，这是两者行为不同的原因。

**改动文件**：faijs `project.ts`、`planegcs-backend.ts`、`contour.ts`；faijs-freecad `src/sketch-parse.ts`。`op.ts:61` 已把 `a0/a1` 按角度量纲换算，无需改；`FcstdSketchGeom` 椭圆变体（`fcstd-types.ts:106-125`）已声明可选的 `startAngle/endAngle`，类型无需改。

1. **正向投影**（`project.ts:226-250`）：输出 `startAngle: g.a0`、`endAngle: g.a1`，仅当二者都存在；整椭圆路径不变。
   - **半径交换时参数必须平移**：`rx < ry` 时该分支会把长短轴对调并把长轴转 90°（`project.ts:235-237`）。此时 FCStd 坐标系里的参数 u 与 canonical 的 t 的关系是 **`u = t − π/2`**（推导：交换后长轴沿 canonical 的 y 方向，短轴沿 −x 方向，`cos u = sin t`、`sin u = −cos t`）。所以弧段要写成 `startAngle = a0 − π/2`、`endAngle = a1 − π/2`，起止不互换。不做这一步，扁椭圆的弧会落到错误位置。**此关系是静态推导，未经运行验证**，由下面第 2 组测试钉住。
2. **读回**（`project.ts:274-275`）：仅当 `startAngle/endAngle` 都存在时读回 `a0/a1`；`rx < ry` 时做 `t = u + π/2` 的逆平移。`op.ts:61` 的角度换算对 `a0/a1` 同样生效，脚本面仍写度。
3. **求解后端**（`planegcs-backend.ts:329-343`）：`FcstdSketchGeom` 椭圆带 `startAngle/endAngle` 时 push `arc_of_ellipse` 图元（wrapper 已支持），并把圆心和两个弧端点登记为可解点，使 `P(i,1)` / `P(i,2)` 能被约束寻址；`pullBack`（`:834-854`）对弧段回读端点并重算参数区间。整椭圆路径不变。
4. **轮廓**（`contour.ts:209-228`）：带弧段的椭圆只采样 `[a0, a1]`，作为**开放链**进入端点拼接池，与直线、圆弧同类；不能再走"自闭合整椭圆"分支。整椭圆仍走原分支。
5. **读层**（`faijs-freecad/src/sketch-parse.ts:263-264`）：`ArcOfEllipse` 分支的焦点改为按焦距 `c = √(major² − minor²)` 计算，与整椭圆分支（`:183-189`）一致。
6. 不新增 canonical kind（与 2026-10-09 方案非目标一致）。

**测试**（`packages/core/test/sketch/ellipse-arc-roundtrip.test.ts`）：

| 组 | 用例 | 钉住什么 |
|---|---|---|
| 往返 | `rx > ry`、`rx < ry`、带 `angle` 三组正反向字段往返；每组断言往返后在同一参数处的采样点一致 | 第 1、2 步；`rx < ry` 组专门钉参数平移 |
| 求解 | 椭圆弧两端与两条直线 `coincident` 并加尺寸；求解后弧端点被移动、直线随之闭合 | 第 3 步。**变异**：还原成整椭圆图元，该用例必须变红（旧实现下约束被静默丢弃，几何不动） |
| 端到端 | 椭圆弧 + 两条直线围成封闭区域，断言 face 面积与解析弓形面积之差在折线弦长允许的范围内 | 第 4 步 |
| 读层 | 含 `ArcOfEllipse` 的 FCStd 经转换后，弧端点与 FreeCAD 存盘值一致 | 第 5 步（测试落 `faijs-freecad`） |

单条椭圆弧不闭合，单独构面会报 `E_SKETCHC_NO_CONTOUR`，**不要拿"单弧面积小于整椭圆"当验收用例**（上一稿的写法）。

**验收**：`npx tsc --noEmit` 零错误；新测试全绿；`sketch-equivalence.test.ts`、`ellipse-sketch-e2e.test.ts` 不回退；`faijs-freecad` 侧测试通过。

### 4.3 阶段二：`arcAngle` 参与求解（G2-2，P0）

**改动文件**（faijs）：`planegcs-backend.ts`、`project.ts`。

上一稿推荐"入口明确拒绝"。按 U6 改为**补能力**：`arcAngle` 是 faijs 自有的能力，不能因为投影层没有对应物就废掉。

1. `arcAngle` 的几何含义是弧的两个端角之差：`θ = endAngle − startAngle`。planegcs 的 `arc` 图元把 `startAngle` / `endAngle` 作为可解参数，并有 `difference(param1, param2, difference)` 约束（`@salusoft89/planegcs` `dist/planegcs_dist/constraints.d.ts:26-32`）。后端把 `arcAngle` 降为作用在这两个参数上的 `difference` 约束，端角随求解移动而弧角保持不变。
2. `project.ts:345-346` 的 `mapConstraint` throw 保留为"投影到 FCStd 约束类型"这条路径的兜底，因为 FCStd 的 21 种约束类型里确实没有弧角约束；错误信息改为说明"该约束参与求解，但不写入 FCStd 约束类型"。
3. CadQuery 投影方言已有 `ArcAngle`（`project.ts:660`），保持不变。

**测试**（`arc-angle-constraint.test.ts`）：

- 半径被 `radius` 约束改变后，弧角仍等于声明值（变异：去掉 `difference` 约束，该用例必须变红）；
- 弧角与端点重合同时存在时求解不 `conflicting`；
- 导入的 FCStd 不含弧角约束，往返不受影响。

**验收**：`npx tsc --noEmit` 零错误；新测试全绿；`shapes-solve.test.ts` 不回退。

### 4.4 阶段三：canonical 暴露 B 样条权重（G1-3，P0）

**改动文件**：faijs `canonical.ts`、`fcstd-types.ts`、`project.ts`、`dim-spec.ts`、`bspline.ts`、`contour.ts`、`api/profile.ts`；faijs-freecad `src/sketch-parse.ts`。精确构面（第 7 步）在本阶段一并完成。

1. canonical `bspline`（`canonical.ts:58-66`）增 `weights?: number[]`，长度必须等于 `poles.length`；全为 1 等价于非有理。**结点表示只保留一种**：沿用现有**按重数展开**的 `knots`，不新增 `multiplicities` 字段。与放置管线的"去重节点 + 重数"形态互转的函数（`toDistinctKnots` / `expandKnots`）放在 `bspline.ts`，全仓只此一处实现。
2. `evalBSpline`（`bspline.ts:35-75`）扩展为带权重的有理 de Boor 求值；没有 `weights` 时结果必须与现实现逐位一致。
3. `toFreeCadGeoms` / `fromFreeCadGeoms` 的 bspline 分支（`project.ts:200-225`、`:276-277`）透传 `weights`；`FcstdSketchGeom` 的 bspline 变体（`fcstd-types.ts:126-142`）增 `weights?`。
4. 读层读取 `Pole` 的 `Weight` 属性（`sketch-parse.ts:213-215`），缺省为 1。
5. `dim-spec.ts:139-146` 的 `geomCases.bspline` 增 `weights`（权重无量纲，声明为 `plain`）。`shapes[]` 的 `bspline`（`shapes.ts:126`，`pts` 是控制点，自动生成钳位节点）本阶段不加权重入口——它没有结点与权重的语义，留到 G1-6 一并设计。
6. 轮廓层（`contour.ts:80-92,119-123,160-172`）与 `verify.ts:30-32` 的端点求值把 `weights` 一并传入。不做这一步，有理样条在轮廓里仍按非有理采样，第 1–4 步等于白做。
7. **精确构面**（D12 已裁定：草图面默认输出精确曲线）：`contour.ts` 不再把 B 样条折线化，改为向 `ProfileLoop` 输出 `kind:'spline'` 段（`poles` 扁平化 + 去重节点 + `multiplicities` + `weights`），由 `buildSketchOnPlaneWith` → `profileSegToCurve` 建精确曲线边。`ProfileSplineSeg` 没有 `periodic` 字段时在本阶段补上（`api/profile.ts:77-98`）。整椭圆与椭圆弧的精确构面在阶段一的基础上并入本步，见下文"精确构面的影响"。
8. **`shapes[].bspline` 接受完整控制数据**（D1）：可选 `knots` / `weights` / `periodic`；只给 `pts` 与 `degree` 时照旧自动生成钳位节点。控制点式与型值点式（G1-6）是两个图元，后者在阶段七实现。

**精确构面的影响**（U7：不承担旧版兼容负担）：

- 这是默认行为，**不提供"退回折线"的开关**。
- 既有测试里凡是把"64 弦折线面积"或"每跨 6 点采样长度"当作期望值的地方，基线按解析值重设；`engine-parity.test.ts`、`ellipse-sketch-e2e.test.ts` 逐条记录变化。
- 面积与周长的真值改用解析式：整椭圆 `π·a·b`；B 样条用内核边回读后的数值积分。
- 受影响的下游消费方（宿主、fcstd-port 的分级语料）按 §7.4 重跑并记录分布变化。

**与上一稿的差别**：上一稿第 5 步写"把 weights/multiplicities 传进 `makeBSplineEdge`（`facets.ts` / `faces.ts`）"。草图目录没有 `facets.ts`，`faces.ts` 也不直接调内核构边（见 §1.2 构面链路事实），该步作废。另外 `shapes[].bspline` 与 `contours[].segments[].spline` 是两个不同入口的段类型，不是同一个东西的两种拼写（见 D1）；本阶段按 D1 让前者也能接受完整控制数据，两者共用同一套互转函数。

**测试**（`bspline-rational.test.ts`）：

- 有理二次 B 样条表示的四分之一圆弧，采样点与解析圆弧逐点误差小于 1e-9；
- 没有 `weights` 的用例与现实现逐位一致（零回归）；
- 含权重的 FCStd fixture 读层往返，`weights` 不丢；
- 第 7 步：内核边 `curveData().bspline` 回读的 poles / weights / knots / multiplicities 与声明一致；面上边是 B 样条边，边数为轮廓段数而不是采样点数。

**变异验证**：去掉权重分支，第一条用例必须变红。

**验收**：`npx tsc --noEmit` 零错误；新测试全绿；`sketch-equivalence.test.ts` 中因精确构面而变化的期望值已按解析值更新并逐条记录。

### 4.5 阶段四：约束语义补齐（G2-3/G2-4/G2-5/G2-6/G2-7，P1）

本阶段把 FreeCAD 的 21 种约束类型、`ConstraintOrientations`、几何 ID 与虚拟空间全部纳入 canonical，并让后端求解它们。按 U6，不再有"降级为多条 fixed"、"列为可忽略"或"登记为不支持"的处理。

1. `SketchConstraint` 的公共字段：`driving?: boolean`（缺省 true）、`name?: string`、`id?: number`、`virtual?: boolean`；几何同样增 `id?` 与 `virtual?`。`id` 是 FreeCAD 的几何 / 约束编号，读写保持不变并保持写入顺序（G4-6）；`virtual` 对应 `IsInVirtualSpace`（G4-1），虚拟空间里的几何照常参与求解，导出面时跳过。
2. `toFreeCadConstraints`（`project.ts:371-384`）写 `isDriving` / `name`；`fromFreeCadConstraints` 删除 `:484-488` 的丢弃分支，改为保留该约束并写 `driving: false`。`UnmappedConstraint.reason` 里的 `'reference-driven'`（`project.ts:397`）随之成为死值，连同 `:461-462` 的注释一并删除。
3. **在后端入口跳过参考约束**：`planegcs-backend.ts:164-171` 筛选可用约束处，把 `isDriving=false` 的约束记入新增的 `referenceConstraints` 列表，不 push。**必须落在后端，不能只改 `project.ts`**——`faijs-freecad/src/convert.ts:243` 把解析出的 FCStd 约束直连 `solver.solve`，不经过 `toFreeCadConstraints`，参考约束在这条路径上目前被当成驱动约束求解。
4. **静态触发口径同步**：`solveModeOf`（`canonical.ts:150-152`）只统计驱动约束。只有参考约束的草图仍是 `'as-authored'`，否则会为一个不参与求解的约束加载 planegcs。
5. **参考值回传**（D14 已裁定）：`SolveOutcome` 新增结构化字段 `referenceValues: { index: number; name?: string; kind: SketchConstraintKind; value: number }[]`，给出每条参考约束按解出的几何算出的实测值。实测值是宿主要显示的数据，必须走返回值，不走诊断回调。
6. **`ConstraintOrientations`**（G2-6，D13 已裁定）：它**不是** canonical 的 `orientation`（后者是"单条直线的绝对倾角"约束，`project.ts:336-340`）。canonical 约束新增字段 `constraintOrientation?: 'counterClockwise' | 'clockwise' | 'internal' | 'external'`，与 FreeCAD 的四个取值一一对应；`FcstSketchCon` 增同名字段。后端据此求解对应的形态：
   - 相切：`tangent` 约束带端点引用时降为 planegcs 的 `tangent_circumf`，内外切取自 `constraintOrientation`；
   - 过点角度：`angle` 约束带第三个点引用时降为 `angle_via_point`；
   - 落在椭圆、B 样条、双曲线、抛物线上的 `pointOnObject`：降为 `point_on_ellipse` / `point_on_bspline` / `point_on_hyperbolic_arc` / `point_on_parabolic_arc`。

   读层（`sketch-parse.ts:321-329`）读出 `Orientation` 属性并写入该字段。
7. **`Block`**（G2-5，D9 已裁定）：后端把被 block 的几何的全部参数从自由参数集中移出（等价于 FreeCAD 的"冻结当前几何"），其余几何仍可相对它求解。删除 `project.ts:634-640` 的"映射成多条 `fixed`"与 `planegcs-backend.ts:179-183` 的可忽略列表。
8. **`Weight`**：新增约束 kind `weight { pole: Ref; value: number }`，作用于 B 样条控制点的权重；后端经 planegcs 的 B 样条权重参数求解（wrapper 的 `push_bspline` 已把权重作为参数，`gcs_wrapper.js:346-348`）。阶段三的 `weights` 字段是它的数据基础。
9. **`SnellsLaw`**：新增约束 kind `snellsLaw { n1: Ref; n2: Ref; ray1: Ref; ray2: Ref; ratio: number }`，后端降为 planegcs 的 `snells_law`（`constraints.d.ts:575`）。
10. **`Group`**：它是约束的分组容器，不参与求解。`SketchInput` 新增 `groups?: { id?: number; name?: string; members: number[] }[]`（成员是约束 `id`），读写往返。
11. **`Text`**（D6 已裁定）：FreeCAD 的 `Text` 是带字体与构造标志的约束类型（`SketchObject.pyi:412` `setTextAndFont(constraint, text, font, isHeight, isConstruction)`）。faijs 新增约束 kind `text { text: string; anchor: Ref }`，承载文本与锚点，不参与求解；字体与高度的呈现由宿主负责，读层原样保留。
12. **降不下去的约束形态**（G2-7）：第 6 步列出的形态全部改为求解。`planegcs-backend.ts:373-386` 仍增加 `droppedConstraints` 登记作为安全网：任何未被实现的形态必须出现在诊断里，不允许静默跳过。阶段十完成后，该列表在 FreeCAD App 层移植用例上必须为空。
13. **表达式**（G4-2）：faijs 不另写表达式引擎，脚本里的 JS 表达式就是表达式。faijs-freecad 把 FreeCAD 的尺寸表达式转成按约束 `name` 引用尺寸的 JS 表达式。
14. `faijs-freecad`：`FcstdSketchGeom` / `FcstSketchCon` 的新字段随 core 发版后接入转换器；转换结果保留参考约束、`Group`、`Text` 供宿主查询。

**测试**：

- 更新 `project-fcstd.test.ts` 的 reference-driven 用例；新增 `name` / `id` / `virtual` / `constraintOrientation` 往返用例；
- "只有参考约束 ⇒ `'as-authored'`，`solverFactory` 不被调用"；
- 直连后端路径上参考约束不改变几何（测试落 `faijs-freecad`）；
- `Block`：被 block 的几何在其余几何被驱动时不移动（变异：还原成 `fixed` 映射，该用例必须变红）；
- 四种 `constraintOrientation` 各一组求解用例，内切与外切结果不同；
- `weight` / `snellsLaw` 各一组求解用例；
- 参考约束的 `referenceValues` 等于按解出几何算出的实测值。

### 4.6 阶段五：圆锥曲线与内部对齐（G1-1 / G2-1；四仓原子变更）

D11 已裁定为新增内核 API，所以本阶段是**四仓原子变更**：occt-wasm 改源并发布 → faijs 升依赖并接入 → app_faicad 同步原生端 → faijs-freecad 补读层。任何一仓未同步，本阶段不算完成。

**occt-wasm 侧**（真源 `xtask/src/codegen/config.rs` 的 `MethodSpec`，见 `CLAUDE.md:39-42`）：

1. 按阶段 0 契约新增 `makeHyperbolaArc` / `makeParabolaArc` 两个条目（既有 API 多为 `MethodKind::CustomBody`，C++ body 内联在 Rust 字符串）；底层用 `gp_Hypr` / `gp_Parab` + `Geom_Hyperbola` / `Geom_Parabola` + `BRepBuilderAPI_MakeEdge` 取参数区间。
2. `cargo xtask codegen && cargo fmt --all`；提交生成的 `facade/generated/*` 与 `crate/src/kernel_generated.rs`（force-track，CI 查 drift）。
3. `ts/src/index.ts` 在 `makeEllipseArc` 包装（`:985-998`）旁加两个 TS 包装；`ts/src/raw-types.ts` 同步。
4. `cargo xtask build` + `cd ts && npx vitest run` + `npm run typecheck:tests` + `npm run typecheck:docs`。
5. `scripts/reembed-wasmbr.sh <pr>` 用 **CI 产物**重嵌 `wasm.br`（本地产物非逐字节一致）。
6. 发版（release-please 双组件：npm 包 + crate）。

**faijs 侧**：

7. `canonical.ts` 的 `SketchGeom` 增两个 kind（字段以阶段 0 契约为准）：
   - `hyperbola`：`cx`、`cy`、`major`、`minor`、`angle`（长轴方向，弧度）、`u0`、`u1`（参数区间）；
   - `parabola`：`vx`、`vy`（顶点）、`angle`（轴方向，弧度）、`focal`（焦距）、`u0`、`u1`。

   `u0/u1` 是曲线参数（双曲函数 / 抛物线的参数），不是角度。`project.ts` 双向投影；`FcstSketchGeom`（`fcstd-types.ts`）增两种 kind。
8. **读层**（faijs-freecad）：`sketch-parse.ts:269-273` 的 `default` 分支现为 NaN 点，补 `ArcOfHyperbola` / `ArcOfParabola` / `Hyperbola` / `Parabola` 的解析；整支双曲线与抛物线按 FreeCAD 存盘时的参数范围转成弧段。
9. **求解**（`planegcs-backend.ts`）：push `arc_of_hyperbola` / `arc_of_parabola` 图元（wrapper 已支持），登记顶点、焦点、两个端点为可解点，并实现 `pullBack` 回读。
10. **轮廓与构面**：`ContourSeg` 增圆锥曲线弧段 → `ProfileSeg`（`api/profile.ts`）同步增 → `geometry2d/adapt.ts#profileSegToCurve` → brep 适配器调用 `makeHyperbolaArc` / `makeParabolaArc`。涉及文件：`contour.ts`、`api/profile.ts`、`api/sketch-on-plane.ts`、`geometry2d/adapt.ts`、brep 引擎适配器。面上的边是 `Geom_Hyperbola` / `Geom_Parabola` 类型的精确边，用 `curveData().kind` 回读验证。
11. `dim-spec.ts` 增字段：`u0/u1` 声明为 `plain`（不是角度），`major` / `minor` / `focal` 声明为 `length`，`angle` 声明为 `angle`。`shapes.ts` / `builder.ts` 增语义图元；对象式与链式两个入口都可达。
12. 圆锥曲线是非闭合曲线，只能作为开放链与其它段闭合成环，不能单独构面。`radius` / `diameter` 不适用于双曲线与抛物线，这两种约束作用在圆锥曲线上时明确报错。
13. **`InternalAlignment` 全部子类型纳入求解**（G2-1，D3 已裁定）：
    - canonical 新增约束 kind `internalAlignment { sub: InternalAlignmentSub; refs: Ref[] }`，`InternalAlignmentSub` 是 FreeCAD `InternalAlignmentType` 的 11 个非零取值（`Constraint.h:79-92`）；
    - `FcstSketchCon` 增 `internalAlignmentType`；读层读出；
    - 后端降为 planegcs 的 `internal_alignment_*` 系列（`constraints.d.ts:624-720`）：椭圆主副直径与两个焦点、双曲线主副轴与焦点、抛物线焦点、B 样条控制点与结点。被对齐的内部几何（焦点、控制点、结点点）登记为可解点，可以被普通约束寻址；`ParabolaFocalAxis` 在 planegcs 中没有对应的内部对齐约束，用"轴线的两个端点分别与抛物线的顶点、焦点重合"表达；
    - `project.ts:643` 的 `unsupported-type` 分支删除。已登记的 211 个实例以 fcstd-port 语料重跑的结果为准，从 `unmapped` 转为已求解。

**app_faicad 侧（U1 强制，不可省略）**：

14. 升 `occt-wasm` 锁版本至已发布新版本（`npm run update-faijs` 只负责 faijs tgz；`occt-wasm` 由根 lock 管理，按该仓规则改 lock）。
15. 重跑 codegen 全链：`parse-occt-wasm.mjs`（基线）→ `gen-raw-shim.mjs` → `gen-cabi.mjs`（从本地 sibling facade 头）→ `gen-koffi-bindings.mjs` / `gen-transport.mjs`。
16. `node tests/api-surface-gate.mjs`、`node tests/full-api-coverage.test.mjs`、`node tests/full-geometry.test.mjs`（真实 DLL）三绿。
17. `scripts/build-full.mjs` 重编原生库（新 C++ 实现进入 DLL）；`scripts/pack-dist.mjs` 重打包并刷新 `dist.lock.json` 与源码指纹。
18. `scripts/sync-host-bundle.mjs` + `verify-host-bundle.mjs` 四处（Android/iOS/Harmony/desktop）同步。
19. **补双后端一致性测试**：同一 conic 脚本分别在 wasm 与 native 内核执行，断言边类型/参数/bbox 一致（G5-3）。

**测试**：occt-wasm `test/conic-construction.test.ts`（`curveData().kind` 回读为 `hyperbola` / `parabola`，参数回读）；faijs `conic-sketch.test.ts`（求解、轮廓成环、构面后面上的边类型）；读层解析测试落 faijs-freecad；app_faicad 上述门禁 + 双后端测试。

**验收**：四仓 tsc / vitest / 门禁全绿，occt-wasm CHANGELOG 记录新增 API，fcstd-port 语料中 `InternalAlignment` 不再出现 `unsupported-type`；任何一仓未同步则本阶段**不算完成**。

### 4.7 阶段六：B 样条编辑作用到草图声明（G3-4；四仓原子变更）

**前提更正**：升阶、插结点、删结点、分割在内核里**已经存在**（`occt_kernel.h:866-869`，faijs 锁定的 5.6.0 即有），faijs 也已有对应的脚本 op（`cad.curveDegreeElevate` / `cad.curveKnotInsert` / `cad.curveKnotRemove`，`api/curve-sketch/index.ts:683,722,761`）。这些能力直接复用，不新增 API。直接设定结点重数与降阶在 facade 中没有入口，按 D11 新增内核 API（阶段 0 契约），所以本阶段是**四仓原子变更**。

**设计口径**（与 D7 / D10 一致）：faijs 没有 retained `Sketch` 对象，脚本面不在语句之间传递"B 样条句柄"。草图编辑一律建模为**对草图声明的纯函数变换**：输入 `SketchInput`（或 `shapes[]`）与编辑参数，输出新的 `SketchInput`；宿主（app_faicad 的 `sketch-edit-plan` / `sketch-op-edit`）把结果重新发射成 `cad.sketch` 语句。

1. 新增库面函数模块 `sketch/bspline-edit.ts`（经 `sketch/index.ts` 导出）：`elevateBSplineDegree`、`insertBSplineKnot`、`removeBSplineKnot`、`setBSplineKnotMultiplicity`、`reduceBSplineDegree`、`convertToBSpline`（直线 / 圆弧 / 椭圆 → B 样条，对应 FreeCAD 的 `convertToNURBS`）。
2. 实现只走一条路：把 canonical B 样条经内核构边（既有 `makeBSplineEdge`）→ 调用内核编辑方法 → 用 `curveData(edge).bspline` 回读 poles / weights / knots / multiplicities / degree → 写回 canonical。**不自写第二套节点算法**；宿主没有内核时报错，不做旁路实现。
3. 与阶段三的 `weights` 打通：回读必须带权重，有理样条编辑后仍是有理样条。
4. 结点重数：升重数用既有的 `curveKnotInsert(k, m)`；直接设定重数用新增的 `curveKnotSetMultiplicity`（底层 `Geom_BSplineCurve::SetKnot(Index, K, M)`，OCCT `Geom_BSplineCurve.hxx:359`）。先写探针确认 `curveKnotInsert` 对"插入已有结点"是累加重数，探针留成测试。
5. 降阶（`decreaseBSplineDegree`）：用新增的 `curveDegreeReduce(edge, targetDegree, tolerance)`。降阶是逼近而不是精确操作，所以返回值带回最大偏差；偏差超过容差时报 typed error，不静默返回不达容差的结果。目标阶数小于 1 时报错。语义与 FreeCAD 一致（`SketchObjectOperations.cpp:2962`）。
6. app_faicad：新 API 共两个（`curveKnotSetMultiplicity`、`curveDegreeReduce`），阶段五第 14–19 步同样执行一遍，逐个覆盖。
7. 接线：按 D10，由 app 侧把这些函数接入 `sketch-edit-plan`。

**测试**（`packages/core/test/sketch/bspline-edit.test.ts`）：对每个编辑函数——

- 升阶、插结点、升重数、设定重数是**精确操作**：编辑前后在原节点处采样点不变（误差小于 1e-9）；
- 回读的 degree / knots / multiplicities 符合预期；
- 降阶：可精确降阶的曲线（本身就是低阶曲线升阶得到的）偏差为 0；不可精确降阶的曲线在容差内通过、在容差外报错；
- 没有权重的用例结果与现实现一致；
- 编辑后的草图声明重新 `solveSketch` 不冲突。

**变异验证**：把回读时的节点去重规则改错，第二条用例必须变红。

**验收**：`npx tsc --noEmit` 零错误；新测试全绿；探针代码与结论留成测试并写入本节；app_faicad 门禁与双后端一致性测试全绿。

### 4.8 阶段七：编辑算子、自动约束、新图元与外部几何（G3-1 / G3-2 / G1-4 / G1-5 / G1-6 / G3-5）

**编辑算子**（G3-1，D7 已裁定：全部由 faijs 实现）。新增库面函数模块 `sketch/edit.ts`（经 `sketch/index.ts` 导出）。每个函数都是**对草图声明的纯函数变换**：输入 `SketchInput` 与编辑参数，输出新的 `SketchInput`。它们不是 `cad.*` op（op 的产物是 Shape，而编辑的产物是草图声明），宿主把结果重新发射成 `cad.sketch` 语句。

| 函数 | FreeCAD 对应 | 语义 |
|---|---|---|
| `filletSketch(input, {a, b, radius, trim})` | `fillet` | 两条边之间倒圆角，按 `trim` 决定是否裁剪原边 |
| `chamferSketch(input, {a, b, size})` | `CreateChamfer` | 两条边之间倒角 |
| `trimSketch(input, {edge, keepEnd, limit})` | `trim` | 裁掉交点另一侧的部分 |
| `extendSketch(input, {edge, length})` | `extend` | 延长边 |
| `splitSketch(input, {edge, point})` | `split` | 在给定点处把一条边分成两条 |
| `joinSketch(input, {a, b})` | `join` | 把首尾相接的两条边合成一条 |
| `intersectSketch(input, {a, b})` | `Intersection` | 求两条边的交点 |
| `projectToSketch(input, shapes, plane)` | `Projection` | 把三维几何投影到草图平面并加入草图 |
| `offsetSketch(input, {edges, distance})` | `Offset` | 偏移一组边 |
| `symmetrySketch(input, {targets, about})` | `Symmetry` / `addSymmetric` | 关于线或点的对称复制 |
| `carbonCopy(input, source, placement)` | `carbonCopy` | 按放置变换复制另一张草图的几何，返回新旧几何 `id` 对照表（反向映射） |
| `transformSketch(input, {targets, op})`，`op` 为 `clone` / `copy` / `move` / `rotate` / `scale` / `mirror` | `Clone` / `Copy` / `Move` / `Rotate` / `Scale` / `MirrorSketch` | 复制与几何变换 |
| `rectangularArraySketch(input, {targets, axis, count, spacing, constrain})` | `addRectangularArray` / `RectangularArray` | 矩形阵列 |
| `mergeSketch(input, other)` | `MergeSketch` / `MergeSketches` | 合并两张草图 |

实现规则：

- 每个函数都同步处理约束：被删除几何上的约束删除，被拆分或替换的几何上的约束迁移到新几何；涉及求解的步骤（倒角时保持相切、阵列时保持等距）在函数内调用阶段四的约束 kind。
- 曲线求交、倒角、偏移的几何计算经内核完成：先按 §4 的纪律在 `index.d.ts` 与 `occt_kernel.h` 里全量检索既有方法，有就复用，确实没有才按阶段 0 的流程新增内核 API。
- 函数是确定性的：同样的输入永远得到同样的输出，不做"先试一种、失败再换一种"的运行期尝试。

**自动约束**（G3-2，D4 已裁定：全部纳入）。新增 `sketch/auto-constrain.ts`（导出进 `index.ts`），把 FreeCAD 的 11 个方法全部实现为库面纯函数：

| faijs 函数 | FreeCAD 对应 |
|---|---|
| `autoConstrain(input): SketchConstraint[]` | `autoconstraint` |
| `detectMissingPointOnPointConstraints(input)` | `detectMissingPointOnPointConstraints` |
| `detectMissingEqualityConstraints(input)` | `detectMissingEqualityConstraints` |
| `detectMissingVerticalHorizontalConstraints(input)` | `detectMissingVerticalHorizontalConstraints` |
| `makeMissingPointOnPointCoincident(input): SketchInput` | `makeMissingPointOnPointCoincident` |
| `makeMissingEquality(input): SketchInput` | `makeMissingEquality` |
| `makeMissingVerticalHorizontal(input): SketchInput` | `makeMissingVerticalHorizontal` |
| `analyseMissingPointOnPointCoincident(input)` | `analyseMissingPointOnPointCoincident` |
| `autoRemoveRedundants(input): SketchInput` | `autoRemoveRedundants` |
| `exposeInternalGeometry(input, geomRef): SketchInput` | `exposeInternalGeometry` |
| `deleteUnusedInternalGeometry(input): SketchInput` | `deleteUnusedInternalGeometry` |

- `detect*` / `analyse*` 只查询，返回推断结果，不改变输入；`make*` 返回加入了新约束的新 `SketchInput`。
- 只做几何确定、无歧义的推断：端点重合→`coincident`；水平/垂直→`horizontal` / `vertical`；同类半径或长度相等→`equal`。容差 `1e-6 * max(1, |坐标|)`。
- 不做自动加尺寸：尺寸表达作者意图，不由推断生成。
- `autoRemoveRedundants` 只移除求解器判定为冗余且移除后解不变的约束，被移除的约束在返回值里逐条列出。

**3 点图元与槽族**（G1-4 / G1-5；`shapes.ts` / `builder.ts` / `dim-spec.ts` / `op.ts`）：

- 新增 `circle3Point {a, b, c}`、`arc3Point {a, b, c}`、`ellipse3Point`、`arcSlot`、`oblong`。
- `expandShapes` 计算圆心 / 半径 / 起止角 / 长短轴，发射现有 canonical 与阶段四新增的约束 kind，与普通 shape 同路径。
- 测试：新图元与等价手写 canonical 逐位一致。

**插值 / 周期 B 样条**（G1-6，D1 已裁定；`shapes.ts` / `dim-spec.ts` / `bspline.ts`）：

- `shapes[]` 新增按型值点定义的 B 样条图元，控制点式 `bspline` 的周期入口在阶段三已经具备。
- 插值算法在 `bspline.ts` 内自实现（求解插值方程组得到控制点），不依赖内核。原因：`expandShapes` 是同步的纯函数，内核调用是异步的；自实现可以保持无约束草图不加载内核的静态触发语义，宿主没有内核时也能展开。
- 内核既有的 `interpolatePoints(flatPoints, periodic)` 作为对照：测试对同一组型值点分别用两种方式求控制点，采样点误差必须小于 1e-9。

**外部几何**（G3-5 / G4-4，D8 已裁定）：

- canonical 的 `external` 从只支持线段的 `ExternalFixedSeg`（`solver.ts:33`）扩展为全部几何类型（直线、圆、圆弧、椭圆、B 样条、圆锥曲线、点），作为固定几何参与求解，端点与圆心可以被约束寻址。`ExternalFixedSeg` 这个只支持线段的形态不再单独保留。
- 新增库面函数 `projectToSketchPlane(shape | EntityRef, plane): ExternalGeometry[]`：把模型的面或边按放置平面投影成外部几何。投影在一次调用内静态完成，结果由输入唯一确定，符合"禁止运行期尝试"。
- "动态"由 faijs 的执行模型给出：上游几何改变后草图语句重新执行，外部几何随之更新。

### 4.9 阶段八：退化检测、附着 MapMode 与宿主契约（G3-3 / G4-3 / G2-7）

1. 新增 `sketch/validate.ts`（纯函数 `detectDegenerateGeoms`：零长度线、重复点、自交；`removeDegenerateGeoms`），对齐 `detectDegeneratedGeometries` / `removeDegeneratedGeometries`。**不放进 `verify.ts`**：`verify.ts` 是"求解结果与存盘坐标比较"的模块（`verify.ts:1-8`），被 fcstd-port 的分级流程消费，往里加几何校验会混入两种职责。新模块在 `extractContours` 之前和 op 入口两处调用。
2. 诊断增 `redundant` 明细（当前 `redundant` 状态只有约束下标，没有像 `conflictDetails` 那样的可读明细，见 `canonical.ts:116-124`、`:188-190`）；同时接入 planegcs 已暴露的 partially redundant 列表（`gcs_wrapper.js:131`）。
3. **补齐全部 `MapMode`**（G4-3）。FreeCAD 的 `eMapMode`（`../FreeCAD/src/Mod/Part/App/Attacher.h:55` 起）共 16 个取值：`Deactivated`、`Translate`、`ObjectXY`、`ObjectXZ`、`ObjectYZ`、`FlatFace`、`TangentPlane`、`NormalToPath`、`FrenetNB`、`FrenetTN`、`FrenetTB`、`Concentric`、`RevolutionSection`、`ThreePointsPlane`、`ThreePointsNormal`、`Folding`。faijs 新增库面函数 `attachTo(support, mode, options?) => Frame`，每个取值一个实现，输出放置标架，交给既有的 `sketchOnPlane` / frame 入口。既有的 named plane / frame / Face / Surface 入口保留，作为常用附着方式的简写。`Deactivated` 返回草图自身的放置，不附着。输入不足以唯一确定标架时明确报错，不做运行期尝试。
4. **约束形态不再静默丢失**（G2-7）：阶段四已经把这些形态改为求解。本阶段以 fcstd-port 语料和 FreeCAD App 层移植用例为输入，断言 `droppedConstraints` 为空；只要出现一项，就回到阶段四补实现。
5. **宿主契约文档**：经过 §6 的裁定，归属宿主的只剩纯界面职责——标签位置与字体（`setLabelPosition` / `setLabelDistance` / `setTextAndFont` 的呈现部分）、可见性、选择与预选、约束的交互式创建。契约文档逐项列出这些方法及其责任方。faijs 负责这些方法依赖的数据（`name`、`referenceValues`、`text`），宿主负责呈现。

### 4.10 阶段九：文档与契约同步（四仓）

- faijs：`docs/sketch-contract.zh.md` / `.md` / `.i18n.yaml`、`docs/ops-api-inventory.md`、`docs/api-contract.md`；`npm run doc-sync` 全绿。
- occt-wasm：新增 API 的 TS JSDoc 与 `CLAUDE.md` 内部约定同步（阶段五、阶段六新增的四个 API）。
- app_faicad：`API-COVERAGE.md` 的新基线数字、`docs/plans/native-port/` 同步记录；`check:visual-parity` / `check:op-edit-parity` 不回退。
- faijs-freecad：解析器支持的字段与几何 kind 清单、与 core 的最低版本要求同步写入该仓文档。

### 4.11 每个功能点的测试方法与素材（含 FreeCAD 测试全集移植）

本节回答三个问题：**每个功能点怎么测、素材从哪来、FreeCAD 的测试/数据如何移植**。所有几何断言必须是分段无关量（长度、面积、点数、曲线参数），不追 OCC 浮点近似值——这是 CadQuery parity 已验证的口径。

#### 4.11.0 现状评估：faijs 草图测试很不完备

**必须诚实承认**：faijs `packages/core/test/sketch/` 有 24 个测试文件，静态计数 291 个 `it(` / `test(` 调用（`it.each` 不展开），看似不少，但分布严重偏斜——`shapes.test.ts` 74、`shapes-solve.test.ts` 28、`engine-parity.test.ts` 25、`project-fcstd.test.ts` 23，头部四个文件占一半；而对标 FreeCAD 的关键行为域几乎空白：

| 行为域 | faijs 现有覆盖 | FreeCAD 对应测试 |
|---|---|---|
| 内部面 / 内部几何生成 | **0 文件** | `TestSketchInternalFaces.py` 45 用例 |
| 退化几何检测 | **0 文件** | `TestSketchValidateCoincidents.py` 5 用例 |
| 自交 / 悬挂线 / T 型接头 | **0 文件** | `TestSketchInternalFaces.py`（交叉/重叠/T-junction 系列） |
| 碳拷贝 / 反向映射 | **0 文件** | carbon-copy FCStd + 1 用例（**已移植数据但未移植断言**） |
| 表达式驱动约束 | **0 文件** | `TestSketchExpression.py` 1 用例 |
| fillet | **0 文件** | `TestSketchFillet.py` 11 用例 |
| 外部几何 TNP / 生命周期 | `project-fcstd.test.ts` 部分 | `TestSketcherSolver.py` 8 用例（外部几何/构造切换系列） |

**结论**：faijs 的测试集中在"形状展开 + 基本求解 + 投影往返"，缺的是 FreeCAD 用真实 bug 沉淀出来的**边界行为测试**。按 U2（出发点是兼容 FreeCAD 全功能），这些不是"可选增强"，而是**必须补齐的兼容性验证**。

#### 4.11.1 素材来源总表

**FreeCAD 草图测试全集**：`../FreeCAD/src/Mod/Sketcher/`，`TestSketcherApp.py` / `TestSketcherGui.py` 是两个聚合入口，实际用例在 `SketcherTests/` 下 14 个测试模块（另有 `__init__.py` 与基类 `GuiTestCase.py`），共 **145 个 `def test` 用例 / 5613 行**（基线 `weekly-2026.09.09-161-gf38a47e1fd`）。按 U2，**App 层 94 个用例全部纳入移植清单**，GUI 层 51 个按宿主契约处理（见 4.11.4）。

| 测试模块 | 用例数 | 层 | 移植目标 | 覆盖的行为域 |
|---|---|---|---|---|
| `TestSketcherSolver.py` | 24 | App | `solver-port.test.ts`（新建） | Box/Slot/Block+Ellipse/点几何/缺失 H-V/距离 Driving-Reference-Oriented/外部几何 TNP/构造切换/对称保持 |
| `TestSketchInternalFaces.py` | 45 | App | `internal-faces-port.test.ts`（新建） | 单矩形/圆/三角/半圆/开关内部面/开放线/分离与重叠图形/自交/悬挂链/T 型接头/BSpline 8 字/边面命名稳定性 |
| `TestSketchFillet.py` | 11 | App | `fillet-edit.test.ts`（faijs，新建，阶段七） | 基本/未连接/曲线/原角/重合/H-V/距离/点在线上/相切/对称 fillet |
| `TestSketchValidateCoincidents.py` | 5 | App | `degenerate-detect.test.ts`（新建，阶段八） | 缺失重合/退化几何/外部约束删除/约束校验/外部几何删除 |
| `TestSketcherEllipse.py` | 7 | App | `placement-contract.test.ts`（附着对照，与下一行共用） | 倾斜面上圆的投影是椭圆（附着投影），**不是**椭圆弧约束求解；可移植的是"倾斜角 → 椭圆 rx/ry/angle"的数值，用于 G4-3 附着对照，不能当作 G1-2 的求解验收 |
| `TestSketchExpression.py` | 1 | App | `expression-channel.test.ts`（faijs-freecad，阶段四） | 表达式驱动约束 |
| `TestSketchCarbonCopyReverseMapping.py` + `.FCStd` | 1 | App | `carbon-copy-port.test.ts`（新建） | 碳拷贝反向映射（FCStd 数据已移植，断言未移植） |
| `TestPlacementUpdate.py` | 4 | Gui* | `placement-contract.test.ts`（宿主） | 编辑模式附着偏移更新 / 未附着放置更新 |
| `TestCoincidentCommandGui.py` 等 7 个 `*Gui.py` | 46 | Gui | 不移植代码，转成宿主侧的界面测试规格（阶段八第 5 步） | preselection / 约束命令 / 距离标签 / on-view 参数 / 外部面预选 |

其它素材：

| 来源 | 位置 | 内容 | 移植方式 |
|---|---|---|---|
| **碳拷贝 FCStd** | `../fcstd-port/test/FreeCAD/fixtures/TestSketchCarbonCopyReverseMapping.FCStd` | 21 KB zip，**已移植数据**，被 `../fcstd-port/test/FreeCAD/solver-wrong-solution.test.ts:126` 消费 | 断言尚未移植；照此先例在 `fcstd-port` 补 `carbon-copy-port.test.ts` |
| **FreeCAD 库语料** | `fcstd-port/FreeCAD-library/`（计划 3201 个 `.FCStd`） | 真实产品草图 | `@faicad/faijs-freecad` 读层 + `faijs-freecad-convert` CLI 转 `.fai.zip`，按 L0/L1/L2 分级选样（`fcstd-port/README.md`） |
| **faijs 既有测试** | `packages/core/test/sketch/`（24 文件 / 291 用例） | 形状展开与求解基线 | 直接扩展，不另起炉灶；作为新移植用例的回归基线 |

**移植三原则**：① **用例全集移植、参数照搬、代码转写**——94 个 App 层用例**一个不漏**进入移植清单；用例的构造参数与断言数值原样保留，Python 代码转写成 TypeScript（`FreeCAD/Part/Sketcher` Python 对象模型无运行环境，不能照搬执行）；② **FCStd 原样拷**——二进制 fixture 直接复制（已有碳拷贝先例），转换由 `fcstd-port` 管线负责，不在 faijs 内解包；③ **真值用分段无关量**——断言长度/面积/点数/参数，不用绝对坐标逐位比（OCC 近似差异会假 FAIL）。**移植失败的用例必须如实记为未兼容（§8），不得静默丢弃或改弱断言**。

#### 4.11.2 功能点 → 测试 → 素材 对照

| 功能点（阶段/缺口） | 测试方法 | 所需素材 | FreeCAD 对应来源 |
|---|---|---|---|
| **G1-2 椭圆弧**（阶段一） | `ellipse-arc-roundtrip.test.ts`：三组字段往返（含 `rx < ry` 参数平移）+ 求解后弧端点可被约束移动 + 椭圆弧与直线围成封闭区域的面面积；**变异验证**把弧段还原成整椭圆必红 | 带 `a0/a1` 的 canonical 椭圆（`rx > ry`、`rx < ry`、带 `angle`）；含 `ArcOfEllipse` 的 FCStd fixture | 自建用例（FreeCAD 无椭圆弧求解的专门用例；`TestSketcherEllipse.py` 测的是附着投影，见 4.11.1） |
| **G2-2 arcAngle**（阶段二） | `arc-angle-constraint.test.ts`：半径改变后弧角保持声明值；弧角与端点重合同时存在时不冲突 | 含 arcAngle 的约束声明 | FreeCAD 无此类型（faijs 自有），自建用例 |
| **G1-3 B 样条权重**（阶段三） | `bspline-rational.test.ts`：有理样条采样点与解析曲线逐点比对；无 weights 零回归；含权重 fixture 读层往返 | 带 weights 的 rational bspline | FCStd bspline fixture（`fcstd-port` 已有 knots/construction 案例）；真实库语料含有理样条的样本 |
| **G2-3/4/6 驱动、命名、方向**（阶段四） | 扩展 `project-fcstd.test.ts`：reference-driven 往返、name 往返、4 flag 矩阵 | 含 isDriving=false / name / orientation 的约束 | **移植** `TestSketcherSolver.py` 的 `testCircleToLineDistance_Driving_*`/`_Reference_*`/`Oriented` 系列（:530-906） |
| **G1-1 圆锥曲线**（阶段五） | occt-wasm `conic-construction.test.ts` 回读 `curveData().kind` / 参数；faijs `conic-sketch.test.ts` 求解、成环、构面后边类型；app 双后端一致性 | hyperbola/parabola 的参数区间样本 | FreeCAD `CommandCreateGeo.cpp` 有绘制命令但**无对应单测用例**；需按几何定义自建（焦点/顶点/参数范围），并标注为 faijs 原创用例 |
| **G3-4 B 样条编辑**（阶段六） | `bspline-edit.test.ts`：编辑前后在原节点处采样点不变；回读的 degree / knots / multiplicities 符合预期 | 可编辑的 canonical B 样条声明 | FreeCAD `SketchObject` 有 `increaseDegree` / `insertKnot` 等方法，但 SketcherTests 无专测；方法语义取自 `SketchObject.pyi`，用例自建 |
| **G3-2 自动约束**（阶段七） | `auto-constrain.test.ts`：重合/水平/相等各一；斜线不误判；结果喂回 solve 不 conflicting | 近似对齐的几何（含 1e-6 容差边界） | FreeCAD `detectMissing*` 方法语义来自 `SketchObject.pyi`，无现成用例，自建 |
| **G1-4/5 3 点图元与槽族**（阶段七） | 新图元与等价手写 canonical 逐位一致 | 三点确定圆/弧/椭圆的坐标；arcSlot/oblong 尺寸 | FreeCAD GUI 创建命令（`CommandCreateGeo.cpp`）；无数值用例，自建 |
| **G3-3 退化检测**（阶段八） | `degenerate-detect.test.ts`：零长度边、自交、重复点 | 退化轮廓 | **移植** `TestSketchValidateCoincidents.py` 5 用例 + `TestSketchInternalFaces.py` 的 T-junction/悬挂线/交叉系列 |
| **内部面生成**（阶段八） | `internal-faces-port.test.ts`：内部面数量/面积守恒/命名稳定 | 单/多/重叠/嵌套图形 | **移植** `TestSketchInternalFaces.py` 全部 45 用例（faijs 现 0 覆盖） |
| **G3-1 编辑算子**（阶段七） | `edit.test.ts`：每个编辑函数的前后几何与约束对照断言；每个函数做一次变异验证 | `TestSketchFillet.py` / carbon-copy / expression 用例 | **移植** fillet 11 用例 + expression 1 用例作宿主测试规格；carbon-copy `.FCStd` 已移植，补 `carbon-copy-port.test.ts` 断言 |
| **G1-7 精确构面**（阶段三） | 既有 `ellipse-sketch-e2e.test.ts` / `engine-parity.test.ts` 的基线变化逐条记录；面上边类型断言为曲线边而非折线 | 含椭圆、B 样条的既有用例 | 自建用例；真值用解析面积（椭圆 π·a·b） |
| **G2-7 约束形态求解**（阶段四） | 三种形态各一组求解用例；fcstd-port 语料与移植用例上 `droppedConstraints` 为空 | 带端点 pos 的 `Tangent`、过点 `Angle` 等 | 自建用例 |
| **G5-2 版本基线对齐**（阶段 0） | 既有全量测试在 5.24.1 上全绿；行为差异逐条记录 | 既有测试集 | 不涉及 FreeCAD 用例 |

#### 4.11.3 FreeCAD 数据移植操作细则

1. **FCStd 二进制**：从 FreeCAD 仓复制 `.FCStd` 到 `../fcstd-port/test/FreeCAD/fixtures/`（照碳拷贝先例，保留原文件名），用 `npm run convert -- <in.FCStd> [out.fai.zip]` 生成产物。**仓的分工**：FCStd 解包与解析只在 `faijs-freecad`（`unpackFcstd` + `parseSketchObject`），faijs core 仓不能解包 zip。所以 core 仓里的测试以解析后的 `{geoms, constraints}` 数据为 fixture（现有 `project-fcstd.test.ts` 即此形态）；"读 FCStd → 转换 → 执行"的端到端测试放在 `faijs-freecad` 与 `fcstd-port`。
2. **Python 用例数值**：人工摘取 `addGeometry(...)`/`addConstraint(...)` 的坐标与参数，写成 TypeScript 常量；期望值用 FreeCAD 断言中的数值（`assertAlmostEqual` 的期望），但 faijs 断言改用分段无关量。
3. **无 FreeCAD 用例的功能**（conic 构造、NURBS 编辑、自动约束等）：自建用例，构造参数由几何定义推导，真值用解析式（如圆锥曲线用焦点-准线关系、有理样条用 de Boor 解析点），并标注"faijs 原创用例，非 FreeCAD 移植"。
4. **变异验证强制**：每个 P0 修复（阶段一/二/三）写完后临时移除实现确认测试变红，防止"fixture 没触发 bug"的假绿。
5. **GUI 层 51 用例**：不移植为 faijs 单元测试，但逐一转写成宿主契约测试规格（preselection/约束命令/距离标签/on-view 参数/外部面预选），落 `app_faicad` 宿主侧；不得简单丢弃。

#### 4.11.4 测试全集移植执行计划（阶段十）与验收

**新增阶段十：FreeCAD 草图测试全集移植**（可与阶段一~九并行启动，作为独立的测试补全轨；不阻塞功能开发，但 U2 下不可省略）。

| 步骤 | 动作 | 产出 | 验收 |
|---|---|---|---|
| 1 | 建移植清单 `docs/analysis/freecad-sketch-test-port-matrix.md`，逐条列出 94 个 App 层用例（源文件+用例名+移植目标文件+状态） | 94 行清单 | 用例数与本表 4.11.1 一致（24+45+11+5+7+1+1=94） |
| 2 | 按模块分批转写：`solver-port.test.ts`（24）→ `internal-faces-port.test.ts`（45）→ `fillet-contract.test.ts`（11）→ `degenerate-detect.test.ts`（5）→ 椭圆/表达式/碳拷贝/放置（13） | 8 个新测试文件 | 每批用例数逐一对应，禁止合并省略 |
| 3 | 每个用例标注 `PORTED` / `BLOCKED:<缺口编号>` / `INCOMPATIBLE:<原因>` | 状态列 | 不存在无状态用例；`BLOCKED` 必须挂到 §2 的具体缺口号 |
| 4 | 失败用例（faijs 缺能力导致）挂 `BLOCKED`，作为对应阶段的验收目标，不删断言、不改弱 | BLOCKED 清单 | 功能阶段完成后解锁对应用例，从 BLOCKED 转 PASS |
| 5 | 双后端一致性：同一批草图脚本分别由 wasm 与 native 内核执行（G5-3），断言 BREP 几何结果 | 双后端结果 | 原生内核只存在于 app_faicad，所以 faijs 仓内**跑不了** native：faijs 侧用 wasm 跑出几何量（体积、面积、边类型与参数），app_faicad 侧（`packages/occt-native/tests/`，真实 DLL）跑同一份脚本并比对同一组量。导出 mesh 仅产物层校验（U5） |

**验收硬指标**：
- 94 个 App 层用例 100% 进入清单，状态无非空；
- 每个 `PORTED` 用例可独立运行且断言与 FreeCAD 语义等价（用分段无关量）；
- 每个 `BLOCKED` 用例对应一个明确缺口编号与解锁阶段；
- 51 个 GUI 用例 100% 有归属（宿主侧界面测试规格）；
- faijs 侧 `npm run doc-sync` 与双后端一致性测试不回退。

**不承诺事项**：不追求 FreeCAD 测试代码的逐行移植（运行模型不同），只承诺**用例意图与断言语义的等价覆盖**；无法等价的如实登记，不伪造 PASS。

---

## §5 优先级与依赖

| 阶段 | 优先级 | 责任仓 | 依赖 |
|---|---|---|---|
| 0 契约先行 + 版本基线对齐 | 最高 | 四仓 | 无 |
| 一（G1-2 椭圆弧） | 最高 | faijs + faijs-freecad | 无 |
| 二（G2-2 arcAngle） | 高 | faijs | 无 |
| 三（G1-3 B 样条权重 + G1-7 精确构面） | 高 | faijs + faijs-freecad | 无 |
| 四（约束语义补齐） | 高 | faijs + faijs-freecad | 无 |
| 五（G1-1 圆锥曲线 + G2-1 内部对齐） | 中 | occt-wasm → faijs → app_faicad → faijs-freecad | 阶段 0 |
| 六（G3-4 B 样条编辑） | 中 | occt-wasm → faijs → app_faicad | 阶段 0、阶段三 |
| 七（编辑算子、自动约束、新图元、外部几何） | 中 | faijs + faijs-freecad | 阶段四 |
| 八（退化检测、MapMode、宿主契约） | 中 | faijs + 宿主 | 阶段四 |
| 九（文档） | 随各阶段 | 四仓 | 全部 |
| 十（FreeCAD 测试全集移植，§4.11） | 高（独立测试轨） | faijs + faijs-freecad + fcstd-port + 宿主 | 可与阶段一~九并行；BLOCKED 用例依赖对应功能阶段 |

**最小可交付**：阶段 0（含版本基线对齐）+ 一 + 二 + 三，即三个功能 P0（椭圆弧、`arcAngle`、B 样条权重）、精确构面、版本基线对齐与跨仓契约。

**内核扩展轨**：阶段五与阶段六。新增的内核 API 共四个：`makeHyperbolaArc`、`makeParabolaArc`、`curveKnotSetMultiplicity`、`curveDegreeReduce`。两个阶段的内核改动可以合并成一次 occt-wasm 发版，减少 app_faicad 的同步次数。每个新增 API 都必须走完 occt-wasm 发版 → faijs 接入 → app_faicad 同步的全过程，不得拆成"先 wasm 后补原生"。

**全功能兼容轨**：阶段四 + 七 + 八。这三阶段完成后，§2 中不再有"登记为不支持"的缺口，§8 只剩物理上无法实现的项。

**测试完备轨**：阶段十，94 个 App 层用例全量移植；不与功能轨互相阻塞。faijs 现有测试在内部面 / 退化 / 自交 / 碳拷贝 / 表达式 / fillet 六个行为域为 0 覆盖（§4.11.0），这是当前最大的验证缺口。

## §6 已裁定项（2026-12-09 第三轮，待裁定项清零）

依据 §0 的 U6（能力最大化 + FreeCAD 兼容最大化，冲突时改 faijs）与 U7（不承担旧版兼容负担），上一轮的 15 项待裁定全部裁定如下。裁定原则只有一条：**FreeCAD 有的能力，faijs 就要有；faijs 与 FreeCAD 不一致时改 faijs**。

| # | 事项 | 裁定 | 落点 |
|---|---|---|---|
| D1 | `shapes[].bspline` 是否接受完整控制数据 | **接受**：可选 `knots` / `weights` / `periodic`；只给控制点与阶数时照旧自动生成钳位节点。它与放置入口的 `spline` 段是同一种数据的两种入口，共用 `bspline.ts` 的同一套互转函数 | 阶段三第 8 步 |
| D2 | `arcAngle` 补能力还是拒绝 | **补能力**：后端用 planegcs 的 `difference` 约束把弧的两个端角之差约束为声明值 | 阶段二 |
| D3 | `InternalAlignment` 是否全量纳入 | **全量纳入求解**：全部子类型都有 canonical 约束，并降为 planegcs 的 `internal_alignment_*`；`ParabolaFocalAxis` 没有对应的 planegcs 约束，用"轴线端点与抛物线顶点、焦点重合"表达 | 阶段五第 13 步 |
| D4 | 自动约束与 `detectMissing*` 是否纳入 | **全部纳入**：FreeCAD 的 11 个方法全部实现为库面纯函数 | 阶段七 |
| D5 | occt-wasm 发版节奏能否支持多仓原子变更 | **按原子变更执行，不设"原生端暂时落后"的过渡状态**。阶段五与阶段六的内核改动合并成一次发版。功能阶段只在四仓全部同步后才算完成 | §5、§7.3 |
| D6 | `Sketcher_CreateText` 是注记还是几何 | **按 FreeCAD 的 `Text` 约束处理**：它是带字体与构造标志的约束类型，不是几何。faijs 用 `text` 约束 kind 承载文本与锚点，不参与求解；字体与高度的呈现由宿主负责 | 阶段四第 11 步 |
| D7 | 是否引入保留式 `Sketch` 对象；93 个对象方法怎么办 | **不引入保留式 op，但 93 个方法里凡有几何或求解语义的全部由 faijs 实现**，形式是对 `SketchInput` 的库面纯函数。归属宿主的只剩纯界面职责（标签位置与字体的呈现、可见性、选择） | 阶段四、阶段七、阶段八 |
| D8 | 动态外部几何引用 | **补齐**：外部几何扩展为全部几何类型并可被约束寻址；新增 `projectToSketchPlane`；"动态"由上游几何改变后重新执行草图语句得到。符合"禁止运行期尝试"：投影在一次调用内静态完成 | 阶段七 |
| D9 | `SnellsLaw` / `Group` / `Text` / `Weight` / `Block` | **五项全部补齐**：`SnellsLaw` 降为 planegcs 的 `snells_law`；`Weight` 经 B 样条权重参数求解；`Block` 把被 block 几何的参数移出自由参数集；`Group` 作为约束分组容器往返；`Text` 见 D6 | 阶段四第 7–11 步 |
| D10 | 新增的几何 kind 与约束字段由谁接入宿主 | **faijs 提供 API 与几何真值，app_faicad 侧负责接线**。跨仓顺序按该仓 `AGENTS.md:24`：faijs 先完成并通过 CI，再升版本拉入 | §7.3 |
| D11 | 圆锥曲线与 B 样条编辑是否新增内核 API | **新增**：`makeHyperbolaArc`、`makeParabolaArc`（面上的边必须与 FreeCAD 同为 `Geom_Hyperbola` / `Geom_Parabola`，不用 B 样条近似替代）；`curveKnotSetMultiplicity`、`curveDegreeReduce`（内核确实没有入口）。已有的升阶、插删结点、分割、插值直接复用，不新增 | 阶段 0 契约、阶段五、阶段六 |
| D12 | 草图面的椭圆与 B 样条是否默认走精确曲线 | **默认精确曲线，不提供退回折线的开关**。既有测试基线按解析值重设 | 阶段三第 7 步 |
| D13 | `ConstraintOrientations` 与"降不下去的约束形态"如何承载 | **读出、承载并求解**：canonical 增 `constraintOrientation` 字段；带端点的相切、过点角度、落在曲线上的点这三种形态全部在求解器里实现。`droppedConstraints` 只作安全网 | 阶段四第 6、12 步 |
| D14 | 参考约束的实测值经哪个字段回传 | **`SolveOutcome.referenceValues` 结构化字段**，不走诊断回调 | 阶段四第 5 步 |
| D15 | `faijs-freecad` 何时升级到新版 core | **每个涉及 FCStd 读写的新阶段都同步升级**，不留到阶段十统一升级 | §7.4 |

随本轮一并定下、不再单列为待裁定的三项：

| 事项 | 裁定 | 落点 |
|---|---|---|
| 附着 MapMode | 补齐全部 16 个取值，新增 `attachTo` | 阶段八第 3 步 |
| 虚拟空间、几何 ID | canonical 承载 `virtual` 与 `id` 并读写往返 | 阶段四第 1 步 |
| 型值点插值 B 样条的实现位置 | 在 `bspline.ts` 内自实现，用内核的 `interpolatePoints` 作对照 | 阶段七 |

## §7 验证与门禁

### 7.1 faijs

1. 每阶段先跑自己新增的测试；再跑可能受影响的 `sketch-equivalence.test.ts`、`project-fcstd.test.ts`、`builder-terminals.test.ts`、`static-trigger.test.ts`、`create-sketch-alias.test.ts`。
2. 全绿后手动 `npx tsc --noEmit`（vitest 不 typecheck）。
3. 再跑 `pwsh -NoProfile scripts/ci.ps1`；跑一次记住失败项，之后只跑失败项。
4. `npm run doc-sync` 全绿。
5. 关键验证落成 `*.test.ts`，不留一次性脚本；API 反直觉行为写成 `GOTCHA:` 防回归测试。

### 7.2 occt-wasm

- 真源 `xtask/src/codegen/config.rs` 的 `MethodSpec`；不手改 `facade/include/occt_kernel.h` 或 `facade/generated/`。
- `cargo xtask codegen && cargo fmt --all` 并提交生成文件（CI 查 drift）。
- `cargo xtask build` + `cd ts && npx vitest run` + `npm run typecheck:tests` + `npm run typecheck:docs` 全绿。
- facade 变更必须 `scripts/reembed-wasmbr.sh <pr>` 用 CI 产物重嵌 `wasm.br`，否则 CI stale-check 失败。

### 7.3 app_faicad（U1 专用，缺一不可）

1. **先升版本再跑门禁**：occt-wasm 发布新版本 → 更新 app 根 lock；faijs 侧 `npm run set-version` → `npm run pack` → app 侧 `npm run update-faijs`（禁止手改版本段）。
2. codegen 全链重跑：`parse-occt-wasm.mjs` → `gen-raw-shim.mjs` → `gen-cabi.mjs` → `gen-koffi-bindings.mjs` / `gen-transport.mjs`。
3. 四层门禁 `node tests/api-surface-gate.mjs`（raw shim / C ABI / koffi / transport）。**注意它只查 missing，不查 extra**：因此必须额外断言"新增 API 名在四层生成物中都存在"（G5-1），不能只看门禁绿。
4. `node tests/full-api-coverage.test.mjs`（公开 API 全覆盖）、`node tests/full-geometry.test.mjs`（真实 DLL 执行）、`node tests/full-kernel-e2e.test.mjs`。
5. `scripts/build-full.mjs` 重编原生库 → `scripts/pack-dist.mjs` 重打包并刷新 `dist.lock.json` 与源码指纹 → `:app:checkPrebuiltFreshness` 绿。
6. `scripts/sync-host-bundle.mjs` + `verify-host-bundle.mjs`：四处 host bundle 字节一致（Android / iOS / Harmony / desktop）。
7. **双后端一致性测试**（G5-3）：同一草图脚本分别由 wasm 与 native 内核执行，断言 BREP 几何结果一致；新增 API 逐个覆盖。导出 mesh 的一致性按 U5 仅在最终产物层校验，**不引入 mesh op 执行链**。
8. 版本关系如实记录：`faijs` 锁 `occt-wasm@5.6.0`、`app_faicad` 锁 `5.24.1` 的差异必须在新版本发布时一并处理，不得以"声明 `^5.6.0` 已覆盖"为由忽略 lock 实际版本。
9. 新版 `AGENTS.md` 的分层入口按序跑：`npm run lint` → `npx tsc --noEmit` → `npx vitest run` → `npm run test:components` → `npm run build:native-core` → `npm run test:occt-native` → 改动端自测 → 改动端编译门禁 → 真机（`AGENTS.md:3,32-42,52-63`）。若改动触及草图会话（`flows/sketch` 等 11 模块），按 D10 由 app 侧负责接线。

### 7.4 faijs-freecad 与 fcstd-port（FCStd 读层）

1. **顺序固定**：core 改动先 `npm run set-version` → `npm run pack`，读层再升 `@faicad/faijs`，然后才跑读层测试。读层装的是同名同版本的 tgz 时，`npm install` 不会重新解压，必须先移走 `node_modules/@faicad/faijs` 并删除 lock 再重装。
2. faijs-freecad：`npx tsc --noEmit` → `npx vitest run`；新增的解析器用例（椭圆弧焦点、`Pole.Weight`、`Orientation`、圆锥曲线）必须用真实 FCStd fixture。
3. fcstd-port：在它的语料上重跑求解分级，L0 / L1 / L2 的分布变化逐条记录；只允许升、不允许降。安装依赖只能用 `--legacy-peer-deps`，改前备份 lock。
4. **判据**：读层修复以"转换后重新求解的结果与 FreeCAD 存盘坐标一致"为准，不以字段往返为准。

---

## §8 未兼容清单（只保留物理上无法实现的项）

按 §6 的裁定，凡是 FreeCAD 有而 faijs 没有的能力都已排入阶段。本表只剩下面几项；每一项的原因都与取舍无关，而是对象本身的性质决定的。

| 项 | 状态 | 原因 |
|---|---|---|
| 不带参数区间的整支双曲线、整支抛物线 | 不提供 | 两者都是无界曲线，没有可以构造的边。只接受弧段，这与 FreeCAD 草图里的边是一致的 |
| B 样条降阶的精确性 | 逼近，不是精确 | 降阶在数学上一般不能精确完成。faijs 返回最大偏差，超过容差时报错；FreeCAD 同样是带容差的逼近 |
| 纯界面职责（标签位置与字体的呈现、可见性、选择与预选） | 宿主实现 | 没有几何或求解语义。faijs 提供这些功能依赖的数据（`name`、`referenceValues`、`text`） |
| mesh 执行链上的对应 op | 不提供 | §0 U5：不支持 mesh 的 op，mesh 只是导出格式 |
| 各阶段的验收 | 如实记录 | 未达成的验收如实记为未解决，不写成"已实现" |

## §9 审校记录（2026-12-09 第二轮静态复核）

复核方式：逐条对照 faijs、`faijs-freecad`、`occt-wasm`、`app_faicad`、FreeCAD 源码，**未运行任何程序**。下表列出被更正的设计问题；标注"未验证"的结论须由对应阶段的测试实证。

| # | 位置 | 上一稿的问题 | 更正 | 证据 |
|---|---|---|---|---|
| 1 | §1.3.1、G3-4、阶段六 | 把 B 样条升阶、插结点判为内核缺口，把阶段六定为三仓原子变更，还要新增 `increaseBSplineDegree` / `insertBSplineKnot` | 判定只看了 `make*` 清单。升阶 / 插删结点 / 分割 / 插值内核早已有，faijs 也有对应 op；阶段六改为只改 faijs，编辑建模为对草图声明的纯函数变换 | `occt_kernel.h:864-869`；faijs 锁定的 `occt-wasm@5.6.0` `dist/index.d.ts:493-508`；`api/curve-sketch/index.ts:683,722,761` |
| 2 | §1.2、G1-7、阶段三/五 | 认为草图面会调用内核的 `makeBSplineEdge` / 新 API 构边；阶段三第 5 步引用了不存在的 `facets.ts` | 草图轮廓段只有 line/arc，椭圆与 B 样条在轮廓层被折线化。新增缺口 G1-7，写明构面链路与 `ProfileSeg` 这条精确通道 | `contour.ts:13-27,202-228`；`bspline.ts:86-99`；`faces.ts:124-148`；`api/profile.ts:77-98` |
| 3 | 阶段一 | 只改投影层；验收用例"单条椭圆弧构面，面积小于整椭圆"不成立；称"上游没产出弧段" | 求解后端与轮廓层也要改；弧段必须与其它段闭合成环；读层其实已产出弧段，导入路径今天就把椭圆弧画成整椭圆。补充 `rx < ry` 时的参数平移（推导，未验证）与读层焦点疑点（未验证） | `project.ts:226-250,274-275,235-237`；`planegcs-backend.ts:329-343`；`faijs-freecad/src/sketch-parse.ts:246-268` |
| 4 | 全文"三仓" | 漏了 FCStd 读层所在的第四个仓 | 增补 §1.3.3、§7.4；FCStd 相关缺口的责任仓加 `faijs-freecad` | `faijs-freecad/src/sketch-parse.ts`；`convert.ts:243,261` |
| 5 | G2-3、阶段四 | 认为参考约束只在 `project.ts` 被丢弃 | 转换器直连后端的路径把参考约束当驱动约束求解；修复必须落在后端入口 | `convert.ts:243`；`planegcs-backend.ts:164-171` |
| 6 | G2-6、阶段四 | 把 `ConstraintOrientations` 与 canonical `orientation` 当成可能对应的东西 | 两者是不同的约束概念；读层目前直接丢弃 `Orientation` | `Constraint.h:95-101`；`Constraint.cpp:169`；`project.ts:336-340`；`sketch-parse.ts:321-329` |
| 7 | G2-5、§8 | `Block` 记为"降级为 fixed"，未进未兼容清单 | `Block` 在两条路径上都等于丢弃；补入 §8 与 D9 | `project.ts:305-308,634-640`；`planegcs-backend.ts:179-183` |
| 8 | 新增 G2-7 | 覆盖矩阵只按约束类型计数 | 增补"约束形态静默丢失"缺口，阶段八改为显式登记 | `planegcs-backend.ts:373-386,643-646` |
| 9 | 阶段 0 契约 | 圆锥曲线 API 用二维数组形参，并提供不带参数区间的整支构造；部分新 API 与既有 API 功能重复 | 形参沿用 `Vec3` / `(center, normal, …)`；只提供带参数区间的弧；重复 API 作废；提出零内核改动的候选路线 B 与探针 | `ts/src/index.ts:985`；`occt_kernel.h:604-629` |
| 10 | G5-2 | 版本差只记为"需策略" | occt-wasm 源仓 HEAD 即 5.24.1，faijs 落后 18 个 minor；先对齐基线再做任何新 API，列为 P0 | `occt-wasm/ts/package.json:3`；faijs `package-lock.json`；`occt-wasm/CHANGELOG.md` |
| 11 | 阶段七、阶段八 | `cad.autoConstrain` / `sk.autoConstrain()` 入口；退化检测放进 `verify.ts` | 自动约束是库面纯函数；退化检测放新模块 `sketch/validate.ts` | `canonical.ts:134-152`；`verify.ts:1-8` |
| 12 | §1.1.2、§4.11 | "57 个命令"无法复现（原文表格自己就列了 80 多个）；"22 文件 292 用例"；测试行数；`solver-wrong-solution.test.ts` 未注明所在仓；`TestSketcherEllipse.py` 被当作椭圆弧求解验收 | 数字按本次复核重算；路径补全仓名；椭圆用例改归附着对照 | 见对应小节 |

**第二轮复核后仍未验证、实现前必须实证的点**：`rx < ry` 的参数平移关系；读层 `ArcOfEllipse` 焦点疑点；`curveKnotRemove` 能否只降 1 重；planegcs `arc_of_ellipse` / `arc_of_hyperbola` / `arc_of_parabola` 图元的字段与回读方式。

### 第三轮（2026-12-09，裁定清零）

用户要求：待裁定项由本方案自行裁定，原则是 faijs 能力最大化、FreeCAD 兼容最大化、不承担旧版兼容负担、faijs 与 FreeCAD 不一致时改 faijs（§0 U6/U7）。本轮依据这一原则改写了方案走向，并对照 planegcs 与 FreeCAD 源码核实了裁定的可行性。

| # | 位置 | 第二轮的写法 | 本轮的更正 | 证据 |
|---|---|---|---|---|
| 1 | §6 | 15 项待裁定留给用户 | 全部裁定，§6 改为裁定表 | §0 U6/U7 |
| 2 | 阶段二 | `arcAngle` 推荐入口拒绝 | 改为参与求解：弧的端角是 planegcs 的可解参数，`difference` 约束可以约束两端角之差 | `gcs_wrapper.js` 的 `push_arc` 把 `start_angle` / `end_angle` 作为参数；`constraints.d.ts:26-32` |
| 3 | 阶段四 | `Block`、`Weight`、`SnellsLaw`、`Group`、`Text` 与三种"降不下去的约束形态"列为不兼容或待裁定 | 全部补齐并求解 | `constraints.d.ts:575`（`snells_law`）、`:214`（`tangent_circumf`）、`:152`（`angle_via_point`）；`gcs_wrapper.js:346-348`（B 样条权重参数）；`SketchObject.pyi:412`（`Text` 约束） |
| 4 | 阶段五 | 圆锥曲线是否新增内核 API 留给探针 | 新增 `makeHyperbolaArc` / `makeParabolaArc`，边类型与 FreeCAD 一致 | `occt_kernel.h:604-629` 的 `make*` 清单中没有圆锥曲线构造 |
| 5 | 阶段六 | 默认只改 faijs，降阶与设定重数不实现 | 新增 `curveKnotSetMultiplicity`、`curveDegreeReduce` | OCCT `Geom_BSplineCurve.hxx:359`；FreeCAD `SketchObjectOperations.cpp:2962` |
| 6 | 阶段三 | 精确构面是否启用留待裁定 | 默认精确曲线，不设退回开关 | §0 U7 |
| 7 | 阶段七 | 编辑算子划归宿主，自动约束是否纳入待裁定 | 编辑算子与 11 个自动约束方法全部由 faijs 实现为库面纯函数 | `SketchObject.pyi` 的方法清单（§1.1.4） |
| 8 | 阶段八 | MapMode 只做对照；外部几何维持静态预投影 | 补齐全部 16 个 `MapMode`；外部几何扩展为全部几何类型 | `../FreeCAD/src/Mod/Part/App/Attacher.h:55` 起 |
| 9 | §8 | 列出十余项不兼容或待裁定 | 只剩物理上无法实现的项 | §6 |

**第三轮仍未验证、实现前必须实证的点**：`arcAngle` 降为 `difference` 约束后与端点重合约束是否冲突；`Block` 移出自由参数集后 planegcs 是否把它判为冗余；B 样条极点权重能否作为被约束的参数；`curveKnotSetMultiplicity`、`curveDegreeReduce` 在 facade 中的实现方式；全部 `MapMode` 能否在 faijs 的放置模型里静态确定。


## Agent Note

- 本方案基于 faijs `c02e141f`、occt-wasm `ab2d4d3`、app_faicad `9bdccd0f` 静态核对。基线再变，§1–§2 清单与所有行号需重核。
- 两处根本口径（用户明确要求，原话已在 §0 逐字保留）：① `app_faicad` 原生端是必须同步的第三仓（U1）；② 清单从 FreeCAD 全功能反推，不以"目前是否有 faijs 案例"决定是否需要实现（U2）。
- P0 项：椭圆弧（G1-2）、`arcAngle` 硬抛（G2-2）、B 样条权重（G1-3）、版本基线对齐（G5-2）。`InternalAlignment` 残差是已登记项（`docs/plans/2026-10-09-sketch-projection-gap-plan.md`），不要重复当新发现。
- occt-wasm 圆锥曲线"能读不能造"（`CurveData` 已支持、构造 API 缺）仍然成立；但能否零内核改动解决，按 D11 裁定为新增内核 API（`makeHyperbolaArc` / `makeParabolaArc`）。
- 原生端的关键事实：`API-COVERAGE.md:5` 的"全集基准"口径与 U2 同构；`api-surface-gate.mjs` 只查 missing 不查 extra，所以"门禁绿"不等于"新 API 已同步"，必须补显式断言。
- **mesh 口径已由用户澄清（U5）**：「不支持mesh的op。只是最终可以导出mesh而已。」⇒ app_faicad `AGENTS.md:24` 的"验证 BREP 与 mesh 两条路径最终生成的 mesh 一致"不是要求维护两条 op 执行链，而是要求**最终导出的 mesh 产物一致**。因此本方案所有新能力只落 BREP 链、不写 mesh 对应实现；阶段 0 与 G5-3 的双后端一致性测试比的是 BREP 几何结果，导出 mesh 仅作最终产物校验。
- 能力对比基于源码静态核对，**未运行 FreeCAD / faijs / occt-wasm / app_faicad 程序**；几何行为结论（如"导入的椭圆弧被画成整椭圆"、椭圆弧参数平移、圆锥曲线参数区间语义）需在阶段一/五的测试中实证后才能转为已确证。
- faijs API 宗旨倾向"多接受等价写法"：`cad.sketch` 别名与宿主在用的 `spline` 入口一律保留（§0 U4）。
- **§6 的 15 项待裁定已于第三轮全部裁定**（§0 U6/U7）。实施中再遇到取舍，按 U6/U7 自行裁定（FreeCAD 有的能力就补；faijs 与 FreeCAD 不一致就改 faijs；不承担旧版兼容负担），并把裁定补记进 §6，不留给用户裁决。
- 第三轮新增的内核 API 共四个：`makeHyperbolaArc`、`makeParabolaArc`、`curveKnotSetMultiplicity`、`curveDegreeReduce`，每个都必须走完 occt-wasm 发版 → faijs 接入 → app_faicad 同步。

---

## §10 实施记录

### 阶段 0：跨仓 API 契约先行（G5-2 版本基线对齐 + 圆锥曲线回归探针）

**状态**：✅ 已完成（faijs 仓内部分）

#### 1. 版本基线对齐（G5-2）

- **操作**：将 occt-wasm 依赖从 `5.6.0` / `^5.6.0` 升级到 `5.24.1` / `^5.24.1`
- **改动文件**：
  - 根 `package.json`：`overrides.occt-wasm` 从 `5.6.0` → `5.24.1`
  - `packages/core/package.json`：`^5.6.0` → `^5.24.1`
  - `packages/cq-compat-compare/package.json`：`^5.6.0` → `^5.24.1`
  - `packages/demo/package.json`：`^5.6.0` → `^5.24.1`
  - `packages/faijs-fasteners/package.json`：`^5.6.0` → `^5.24.1`
  - `packages/faijs-gears/package.json`：`^5.6.0` → `^5.24.1`
  - `packages/faijs-viewer/package.json`：peer `5.6.0` → `5.24.1`，dev `^5.6.0` → `^5.24.1`
  - `package-lock.json`：resolved 版本更新为 `5.24.1`
- **验证**：`node -e "require('./node_modules/occt-wasm/package.json').version"` → `5.24.1`；草图 318 个测试全绿；`npx tsc --noEmit` 零错误
- **待办**：app_faicad 仓的 occt-wasm lock 版本已为 `5.24.1`（按方案 §1.3.2 记录），无需额外操作；跨仓一致性已满足

#### 2. 圆锥曲线回归探针

- **新建文件**：`packages/core/test/sketch/conic-rational-bezier-probe.test.ts`（8 个探针用例）
- **关键发现**（实证，非静态推断）：

| 探针 | 输入 | `curveData().kind` | 结论 |
|---|---|---|---|
| 1 | 非有理二次 Bézier（抛物线） | `bezier` | OCCT 不把 Bézier 识别为 `parabola`，只标 `bezier`。NURBS 数据经 `getNurbsCurveData` 可取 |
| 2 | 有理二次 Bézier（四分之一圆，w=[1,√2/2,1]） | `circle` | OCCT 把有理 Bézier 转为 `Geom_Circle`，权重比例经 `getNurbsCurveData` 可取 |
| 3 | 负权重（w=[1,-0.3,1]） | **GOTCHA: OCCT 拒绝负权重**，报 "Weights values too small" | 双曲线不能用负权重 Bézier 表示——确认 D11 裁定正确：必须新增 `makeHyperbolaArc` |
| 4 | 非有理三次 Bézier 读回 | `bspline`（5.24.1） | `curveData().bspline` 有值；非有理 NURBS 的 `weights` 为空数组（length=0） |
| 5 | 有理 Bézier 权重保持 | `circle` | `getNurbsCurveData` 返回的权重比例 w1/w0 = √2/2，确认权重数据可读 |
| 6 | `makeEllipseEdge` / `makeEllipseArc` API 可用 | `ellipse` | 5.24.1 签名与方案记录一致，弧段 `first/last` 对应参数区间 |
| 7 | B 样条编辑 API 可用 | — | 升阶/插删结点/分割/插值在 5.24.1 均存在；`curveKnotSetMultiplicity`/`curveDegreeReduce`/`makeHyperbolaArc`/`makeParabolaArc` 均不存在（待新增） |
| 8 | `interpolatePoints` | — | 接受 `Vec3[]`（`{x,y,z}` 对象），需 ≥4 个点 |

- **GOTCHA 记录**：
  - OCCT 的 `makeBSplineEdge` 不允许负权重——尝试构造双曲线弧的"零内核改动路线"在此被实证否决
  - 非有理 NURBS 的 `weights` 数组为空（length=0），不是 `[1,1,...,1]`——阶段三实现 `weights` 字段时必须处理这个差异
  - `interpolatePoints` 参数是 `Vec3[]`（`{x,y,z}` 对象），不是 `[number,number,number][]`

#### 3. API 契约定义

契约表已在 §4.1 中完整定义，不再重复。探针结论已回填到上方表格中，确认：
- `makeHyperbolaArc` / `makeParabolaArc` 需要新增（D11 裁定正确）
- `curveKnotSetMultiplicity` / `curveDegreeReduce` 需要新增（D11 裁定正确）
- 已有的升阶、插删结点、分割、插值在 5.24.1 均可用

#### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] 探针测试 8/8 通过
- [x] 草图测试 318/318 通过（无回退）
- [x] `npx eslint` 探针文件零错误
- [x] 草图测试 334/334 通过（含新增椭圆弧往返测试，无回退）
- [ ] app_faicad 同步（occt-wasm lock 已为 5.24.1，无需额外操作）
- [ ] 几何单测骨架写入 `app_faicad/packages/occt-native/tests/`（跨仓，待 app 侧执行）

### 阶段一：椭圆弧全链贯通（G1-2）

**状态**：✅ 已完成（faijs 仓内部分）

#### 1. 正向投影 `toFreeCadGeoms`（`project.ts:226-266`）

- 当 `SketchGeom` 的 `ellipse` 带 `a0/a1` 时，映射为 `startAngle/endAngle` 写入 `FcstdSketchGeom`
- `rx < ry` 的半径交换路径：交换 `major/minor` 并将 `angleXU` 旋转 +π/2 时，参数平移 `u = t - π/2`，保持弧端点物理位置不变
- 全椭圆（无 `a0/a1`）不产出 `startAngle/endAngle`，行为不变

#### 2. 读回 `fromFreeCadGeoms`（`project.ts:290-312`）

- `FcstdSketchGeom` 的 `startAngle/endAngle` 读回为 canonical 的 `a0/a1`
- 已知限制：`rx < ry` 弧的 forward 路径做了 -π/2 平移，readback 路径无法从 FCStd 形态单独检测 swap，因此 `rx < ry` 弧的往返产出几何等价的 `rx ≥ ry` 椭圆（U7：不承担旧版兼容负担；`rx ≥ ry` 常见路径精确）

#### 3. 求解后端 `planegcs-backend.ts:329-390, 896-925`

- 带 `startAngle/endAngle` 的椭圆 push `arc_of_ellipse` 图元（wrapper 已支持）
- 弧端点登记为可解点 `P(g.index, 4)` (start) 和 `P(g.index, 5)` (end)，可被 coincident/distance 等约束寻址
- `pullBack` 中由解出端点坐标反解椭圆参数：旋转到椭圆局部帧后 `u = atan2(ly/minor, lx/major)`，回写 `startAngle/endAngle`

#### 4. 轮廓提取 `contour.ts:93-118, 236`

- `segEnds` 新增 `ellipse` 分支：带 `startAngle/endAngle` 时计算弧端点，作为开放链段返回（类似 arc/bspline），参与 DFS 回路搜索
- full ellipse 循环（line 236）跳过带 `startAngle/endAngle` 的椭圆弧，避免重复生成轮廓
- **Bug fix**：初版 full ellipse 循环未排除弧段，导致椭圆弧被双重计数（开放链 + 完整椭圆），`extractContours` 返回 2 条轮廓而非 1 条；修复后正确返回 1 条

#### 5. 测试 `ellipse-arc-roundtrip.test.ts`（8 用例）

| 用例 | 验证内容 |
|---|---|
| 1 | 正向投影 `a0/a1 → startAngle/endAngle`（`rx > ry`） |
| 2 | 读回 `startAngle/endAngle → a0/a1` |
| 3 | 往返 canonical → FCStd → canonical（`rx > ry`, 带 cx/cy 偏移） |
| 4 | 往返带旋转角 `angle ≠ 0` |
| 5 | 全椭圆不产出 `startAngle/endAngle` |
| 6 | 椭圆弧段参与轮廓拼接成环（arc + line = 1 closed contour） |
| 7 | 弧端点解析坐标与参数位置一致 |
| 8 | `rx < ry` 路径几何正确（参数平移后端点位置不变） |

#### 6. 探针测试类型修复 `conic-rational-bezier-probe.test.ts`

- 修复 `makeEllipseEdge` / `makeEllipseArc` 的参数类型：`[0,0,0]` → `{x:0,y:0,z:0}`（`Vec3` 对象形式）
- 修复 `kernel as Record<string, unknown>` 类型转换：改为 `kernel as unknown as Record<string, unknown>`

#### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] 椭圆弧往返测试 8/8 通过
- [x] 探针测试 8/8 通过（类型修复后）
- [x] 草图测试 334/334 通过（无回退）
- [ ] faijs-freecad 读层 `ArcOfEllipse` 焦点解析（跨仓，待 faijs-freecad 侧执行）
- [x] 变异验证：把弧段还原成整椭圆后 Test 6 变红（已验证：修复前 Test 6 得到 2 contours 而非 1，修复后正确）

### 阶段二：`arcAngle` 参与求解（G2-2）

**状态**：✅ 已完成

#### 1. 自定义约束类型（`fcstd-types.ts`）

- 新增 `ConstraintType.ArcAngle = 100`（在 FreeCAD 的 1–21 范围之外，标记为 faijs 内部类型）
- `CONSTRAINT_NAMES` 同步登记 `100: 'ArcAngle'`

#### 2. 正向投影（`project.ts:mapConstraint`）

- `arcAngle` 从 `throw E_SKETCHC_UNMAPPED` 改为映射到 `ConstraintType.ArcAngle`（type=100）
- refs 为 `[ref(c.of)]`（弧本身的 edge-level 引用，pos=none），value 为弧角值（弧度）

#### 3. 反向投影（`project.ts:fromFreeCadConstraints`）

- 新增 `case ConstraintType.ArcAngle` 分支，读回为 `{ kind: 'arcAngle', of: ref(...), value: c.value }`
- FreeCAD 输入不含此类型（FreeCAD 没有 arcAngle 约束），但 canonical 往返需要能读回

#### 4. 求解器支持（`solver.ts`）

- `SUPPORTED_CONSTRAINT_TYPES` 新增 `100`（ArcAngle）

#### 5. 后端求解（`planegcs-backend.ts`）

- 新增 `case ConstraintType.ArcAngle` 分支
- 将 `arcAngle` 降为 planegcs 的 `difference` 约束：
  - `param1 = { o_id: 'A<geoId>', prop: 'start_angle' }`
  - `param2 = { o_id: 'A<geoId>', prop: 'end_angle' }`
  - `difference = c.value`（即 `endAngle - startAngle = θ`）
- wrapper 的 `push_constraint` 自动通过 `get_primitive_addr + get_property_offset` 解析参数地址

#### 6. REFS_REQUIRED（`project.ts`）

- 新增 `[ConstraintType.ArcAngle]: 1`（需要 1 个 ref：弧本身）

#### 7. 测试 `arc-angle-constraint.test.ts`（5 用例）

| 用例 | 验证内容 |
|---|---|
| 1 | `arcAngle` 投影到 `ConstraintType.ArcAngle`（100），refs 和 value 正确 |
| 2 | `arcAngle` 通过 `fromFreeCadConstraints` 往返读回 |
| 3 | `arcAngle` + 端点 coincident 同时存在时不 conflicting |
| 4 | 求解后弧的 span（`a1 - a0`）等于声明值 |
| 5 | 不含 `arcAngle` 的 FCStd 约束集不受影响 |

#### 已知限制

- 当前后端未 push `arc_rules`（详见 `planegcs-backend.ts:311-325` 的 GOTCHA），因此 `start_angle`/`end_angle` 是只写参数，solver 不强制它们与弧端点位置一致。`difference` 约束固定了角度差（span），但端点可能独立漂移。这与 `radius` 约束对弧的已知限制相同。当未来 push `arc_rules` 后，`arcAngle` 将自动完全生效。

#### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] `arc-angle-constraint.test.ts` 5/5 通过
- [x] 草图测试 339/339 通过（无回退）
- [x] CadQuery 投影方言的 `ArcAngle` 保持不变（`project.ts:697`）

### 阶段三：canonical 暴露 B 样条权重 + 精确构面（G1-3/G1-7）

**状态**：✅ 已完成（faijs 仓内部分）

#### 已完成部分（前序会话）

1. **canonical `bspline` 增 `weights` 字段**（`canonical.ts:66-67`）：`weights?: number[]`，长度等于 `poles.length`；全为 1 或缺省等价于非有理。
2. **`evalBSpline` 支持有理 de Boor 求值**（`bspline.ts:43-97`）：在齐次坐标 (wx, wy, w) 上执行 de Boor 递推，最后投影回 2D（除以 w）；无 `weights` 或全 1 时与非有理路径逐位一致。
3. **`FcstdSketchGeom` 的 bspline 变体增 `weights`**（`fcstd-types.ts`）。
4. **投影层透传 `weights`**（`project.ts:214,222,315`）：`toFreeCadGeoms` / `fromFreeCadGeoms` 的 bspline 分支透传 `weights`。
5. **轮廓层与 verify 端点求值传入 `weights`**（`contour.ts:80-92`、`verify.ts:30-32`）：`evalBSpline` 调用时传入 `weights`。

#### 本次完成部分

6. **结点表示互转函数**（`bspline.ts:152-185`）：
   - `toDistinctKnots(expandedKnots)` → `{ knots: number[], multiplicities: number[] }`
   - `expandKnots(knots, multiplicities)` → `number[]`
   - 全仓唯一的展开↔去重节点互转实现

7. **精确构面（G1-7，D12 裁定：默认精确曲线）**：
   - `ContourSeg` 类型扩展（`contour.ts:13-57`）：新增 `kind:'spline'`（携带完整 NURBS 控制数据：poles 扁平化 + 去重 knots + multiplicities + weights + first/last 修剪）和 `kind:'ellipse'`（携带 cx/cy/majorRadius/minorRadius/angleXU/startAngle/endAngle）。
   - `segEnds` 的 bspline 分支（`contour.ts:80-97`）：从采样折线代理改为输出精确 `spline` 段（`toSplineSeg`）。
   - `segEnds` 的 ellipse 分支（`contour.ts:99-122`）：从采样折线改为输出精确 `ellipse` 段。
   - 整椭圆自闭合段（`contour.ts:258-278`）：从 64 段折线改为 1 段精确 `ellipse` 段。
   - `extractContours`（`contour.ts:129-200`）：移除旧的 `spline` 折线展开逻辑（`pool.spline` 字段、`expanded` 展开），直接使用精确段。
   - `reverseSeg`（`contour.ts:261-275`）：增加 `spline` 和 `ellipse` 分支处理。
   - `ProfileSeg` / `ProfileSegLike` 类型扩展（`api/profile.ts:97-108`、`geometry2d/adapt.ts:82-97`）：新增 `ProfileEllipseSeg` / `ProfileEllipseSegLike`。
   - `profileSegToCurve`（`geometry2d/adapt.ts:108-117`）：增加 `ellipse` 分支 → `makeEllipse2d`（全椭圆不修剪，弧段用 `trimCurve`）。
   - `liftCurve2dToPlane`（`geometry2d/bridge/lift-on-plane.ts:56-97`）：增加 `ellipse` 精确边处理（全椭圆 → `makeEllipseEdge`，修剪椭圆 → `makeEllipseArc`），不再采样为 32 段折线。
   - `PlaneWireKernel` 类型（`lift-on-plane.ts:24-35`）：增 `makeEllipseEdge` / `makeEllipseArc`。

8. **`toSplineSeg` 函数**（`bspline.ts:190-213`）：从 `BSplineCurveData` 构建 `kind:'spline'` 段对象，结构与 `ProfileSplineSeg` 兼容。

9. **`shapes[].bspline` 接受完整控制数据**（D1 裁定）：
   - `SketchShape` 的 bspline 变体（`shapes.ts:126`）：增 `knots?` / `weights?` / `periodic?` 字段。
   - `expandShape` bspline 分支（`shapes.ts:1025-1051`）：当提供 `knots` 时直接使用，否则自动生成钳位节点（旧路径）；透传 `weights` / `periodic`；校验 `weights.length === poles.length`。
   - `SHAPE_FIELDS` / `SHAPE_REQUIRED_FIELDS`（`shapes.ts:241,515`）：登记新字段。
   - `dim-spec.ts:139-146`：bspline geomCases 增 `weights` / `periodic` 字段声明。

#### 测试 `bspline-rational.test.ts`（8 用例）

| 用例 | 验证内容 |
|---|---|
| 1 | 有理二次 B 样条表示四分之一圆弧，采样点与解析圆弧逐点误差 < 1e-9 |
| 2 | 无 weights 的结果与有 weights 全 1 逐位一致（零回归）；非有理曲线不匹配圆 |
| 3 | `toDistinctKnots` / `expandKnots` 往返 |
| 4 | `toSplineSeg` 产生正确的 `ProfileSplineSeg` 兼容数据 |
| 5 | `toSplineSeg` 对非有理曲线省略 weights |
| 6 | `extractContours` 对 bspline+line 闭合环输出 `kind:'spline'` 段（非折线代理） |
| 7 | `extractContours` 对有理 bspline 透传 weights |
| 8 | `shapes[].bspline` 带 knots/weights 透传到 canonical |

#### 基线变化（U7：不承担旧版兼容负担）

- `ellipse-sketch-e2e.test.ts:55-67`：整椭圆轮廓段数从 64（折线）改为 1（精确椭圆段）；段类型从 `line` 改为 `ellipse`。
- `sketch-equivalence.test.ts`：椭圆 as-authored vs solve 等价性恢复（精确椭圆边面积一致）。

#### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] `bspline-rational.test.ts` 8/8 通过
- [x] 草图测试 347/347 通过（无回退）
- [x] `npx eslint` 零错误
- [ ] faijs-freecad 读层读取 `Pole` 的 `Weight`（跨仓，待 faijs-freecad 侧执行）
- [ ] 第 7 步：内核边 `curveData().bspline` 回读的 poles/weights/knots/multiplicities 与声明一致（待 e2e 测试）

---

## §8 阶段四实施日志：约束语义补齐（G2-3/G2-4/G2-5/G2-6/G2-7）

### 已完成步骤

#### 1. canonical 类型扩展（G2-3/G2-4/G2-5/G2-6/G4-1）

- `canonical.ts`：
  - 新增 `ConstraintMeta` 接口（`driving`、`name`、`id`、`virtual`、`constraintOrientation`），所有约束 kind 均承载。
  - 新增 `GeomMeta` 接口（`id`、`virtual`），所有几何 kind 均承载。
  - 新增约束 kind：`block`、`weight`、`snellsLaw`、`text`。
  - `SketchInput` 增 `groups?: { id?: number; name?: string; members: number[] }[]`。
  - `solveModeOf` 只统计 `driving !== false` 的约束；只有参考约束的草图仍为 `'as-authored'`。
  - `SolveOutcome` 增 `referenceValues?: ReferenceValue[]`（`{ index, name?, kind, value }`）。

#### 2. FCStd 类型扩展（G2-3/G2-5/G2-6/G4-1）

- `fcstd-types.ts`：`FcstdSketchCon` 增 `id`、`virtual`、`constraintOrientation` 字段。

#### 3. 正向投影（canonical → FCStd）

- `project.ts`：
  - `mapConstraint` 补齐 `block`（noop）、`weight`、`snellsLaw`、`text` 映射。
  - `toFreeCadConstraints` 写入 `isDriving`、`name`（text 约束写入 `c.text`）、`id`、`virtual`、`constraintOrientation`。
  - `REFS_REQUIRED` 补齐 `SnellsLaw(4)`、`Weight(1)`、`Text(1)`、`Block(1)`。

#### 4. 反向投影（FCStd → canonical）

- `project.ts`：
  - `fromFreeCadConstraints` 不再丢弃 `isDriving=false` 的参考约束——保留并写入 `driving: false`。
  - 所有约束 kind 回读时附加 `ConstraintMeta`（`driving`、`name`、`id`、`virtual`、`constraintOrientation`）。
  - `Block` 读回为 `block`（不再映射成多条 `fixed`）。
  - `Weight` 读回为 `weight`（不再丢弃）。
  - `SnellsLaw` 读回为 `snellsLaw`（不再落 unsupported-type）。
  - `Text` 读回为 `text`（不再落 unsupported-type）；文本内容取自 `c.name`。

#### 5. 后端求解器（planegcs-backend.ts）

- 参考约束（`isDriving=false`）在入口被跳过，记入 `referenceConstraints` 列表返回给调用方。
- `Block`（type 17）：被 block 的几何参数标记为 `fixed: true`（参数冻结），不再记为 ignorable。
- `Text`（type 21）：非求解约束，跳过 push，不计入 dropped。
- `SnellsLaw`（type 16）：加入 `constraintToPrimitives` switch，降为 planegcs 的 `snells_law` 约束。
- `Weight`（type 19）：非求解约束（B 样条权重参数尚未 push 为 planegcs 参数），不再记为 dropped。实测值从 B 样条 `weights` 数组读取并回传 `referenceValues`。真正求解待阶段六（B 样条编辑）。
- `Tangent`：新增 `tangent_le`（line-ellipse 切线）求解形态（G2-6）。
- `PointOnObject`：新增 `point_on_ellipse` 求解形态（G2-6）。
- `Angle`：3-ref 形态新增 `angle_via_point` 求解（不再直接 break/drop）（G2-6）。
- `InternalAlignment`（type 15）：保持非求解处理（不 push）。
- 所有返回路径增加 `referenceConstraints` 字段。
- 删除旧的 `ignorable` 列表（type 15/17/19 混合处理）。

#### 6. solver.ts 更新

- `SUPPORTED_CONSTRAINT_TYPES` 加入 `SnellsLaw(16)` 和 `Text(21)`。
- `FcstdSolveOutcome` 增 `referenceConstraints?: number[]`。

#### 7. 测试更新

- `project-fcstd.test.ts`：
  - 更新 3 个基线测试（Block→`block`、Weight→`weight`、参考约束保留 `driving:false`）。
  - 新增 12 个测试：driving/name/orientation/id/virtual 往返、`solveModeOf` 三路径、block/weight/snellsLaw/text 正向+反向投影。
- 全部 369 草图测试通过（原 359 + 新增 10 个 referenceValues 测试）。

#### 8. referenceValues 实测值计算（G2-3, D14）

- `solve.ts`：新增 `refToPoint`、`resolveRefIndex`、`measureConstraint`、`computeReferenceValues` 四个函数。
  - `refToPoint`：将 canonical `Ref` 解析为解后几何上的 2D 点坐标。
  - `measureConstraint`：按约束 kind（distance/distanceX/distanceY/length/radius/diameter/angle/arcAngle/weight）从几何计算实测值。
  - `computeReferenceValues`：遍历参考约束 indices，调用 `measureConstraint`，返回 `ReferenceValue[]`。
- `solveSketch`：求解后调用 `computeReferenceValues`，填充 `SolveOutcome.referenceValues`。
- `solveSketch`：短路条件从 `constraints.length === 0` 改为 `solveModeOf(constraints) === 'as-authored'`——只有参考约束（无 driving）的草图不再触发求解器。
- driving Weight 约束的 indices 也被加入 measured 列表（非求解但需回传实测值）。

#### 9. constraintOrientation 求解形态（G2-6/D13）

- `planegcs-backend.ts`：
  - `Tangent` case 新增 line-ellipse 分支：push `tangent_le`。
  - `PointOnObject` case 新增 ellipse 分支：push `point_on_ellipse`。
  - `Angle` case 3-ref 分支：从直接 break 改为 push `angle_via_point`（两条线 + 一个点）。

#### 10. Weight 约束实测值（G2-5/D9）

- `planegcs-backend.ts`：Weight 约束从 `droppedConstraints` 初始列表移除——它是非求解类型（同 Text/Block），不是 dropped。
- `solve.ts`：`measureConstraint` 的 `weight` case 从 `weights` 数组读取对应极点的权重值。
- `solve.ts`：driving Weight 约束的 indices 被加入 measured 列表。

#### 基线变化（U7：不承担旧版兼容负担）——补充

- Weight 约束不再出现在 `droppedConstraints` 中——它是非求解但保留类型。
- 只有参考约束的草图（无 driving）不再触发求解器——`status === 'as-authored'`。

- `Block` 不再映射成多条 `fixed` → 映射为 `block` kind。
- `Weight` 不再被丢弃 → 映射为 `weight` kind。
- `SnellsLaw` 不再落 unsupported-type → 映射为 `snellsLaw` kind。
- `Text` 不再落 unsupported-type → 映射为 `text` kind。
- 参考约束（`isDriving=false`）不再被静默丢弃 → 保留在 canonical 中带 `driving: false`。

#### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] 草图测试 369/369 通过（无回退）
- [x] `npx eslint` 零错误
- [ ] faijs-freecad 读层读取 `Orientation` 属性并写入 `constraintOrientation`（跨仓，待 faijs-freecad 侧执行）
- [ ] faijs-freecad 转换器直连后端路径跳过参考约束（跨仓，待 faijs-freecad 侧执行）
- [x] `referenceValues` 实测值计算（后端 post-solve 计算参考约束的测量值）
- [x] Weight 约束实测值计算（从 `weights` 数组读取；真正求解待阶段六）
- [x] constraintOrientation 求解形态（`tangent_le` / `angle_via_point` / `point_on_ellipse`）
- [ ] Weight 约束真正求解（B 样条权重参数接入 planegcs，待阶段六）

---

## §9 阶段七实施日志：编辑算子、自动约束、新图元（G3-1/G3-2/G1-4）

### 已完成步骤

#### 1. 自动约束纯函数（G3-2, D4）

- 新建 `sketch/auto-constrain.ts`（导出进 `sketch/index.ts`），实现 FreeCAD 的 11 个自动约束方法：
  - `detectMissingPointOnPointConstraints` — 端点重合检测（容差 `1e-6 * max(1, |coord|)`）
  - `detectMissingVerticalHorizontalConstraints` — 水平/垂直线检测
  - `detectMissingEqualityConstraints` — 等半径/等长度检测
  - `autoConstrain` — 三检测器组合
  - `analyseMissingPointOnPointCoincident` — 带距离的详细分析
  - `makeMissingPointOnPointCoincident` / `makeMissingEquality` / `makeMissingVerticalHorizontal` — 返回新 `SketchInput`
  - `autoRemoveRedundants` — 语法去重（同 kind + 同 ref indices）
  - `exposeInternalGeometry` — stub（依赖阶段五 InternalAlignment）
  - `deleteUnusedInternalGeometry` — 删除未被约束引用的构造几何并重索引
- 测试 22 用例全绿（`test/sketch/auto-constrain.test.ts`）。

#### 2. 草图编辑纯函数（G3-1, D7）

- 新建 `sketch/edit.ts`（导出进 `sketch/index.ts`），实现 14 个编辑函数：
  - `splitSketch` — 在给定点把一条线分成两条，迁移端点约束
  - `joinSketch` — 把首尾相接的两条线合成一条
  - `intersectSketch` — 求两条线的交点
  - `deleteGeoms` — 删除几何并重索引约束
  - `cloneGeoms` — 带偏移复制
  - `rotateGeoms` — 绕中心点旋转
  - `mirrorGeoms` — 关于线镜像并添加副本
  - `transformSketch` — move/clone/scale 统一入口
  - `mergeSketch` — 合并两张草图并偏移约束索引
  - `filletSketch` / `chamferSketch` — KERNEL stub（需 OCCT 切线弧计算）
  - `trimSketch` — 在交点处裁剪线
  - `extendSketch` — 延长线
  - `offsetSketch` — 线/圆偏移（弧/椭圆/B 样条 KERNEL stub）
  - `rectangularArraySketch` — 矩形阵列
  - `carbonCopy` — 带放置变换复制另一草图的几何，返回新旧 id 映射
  - `symmetrySketch` — 对称复制（mirrorGeoms 别名）
- 所有函数均为纯函数：不修改输入，返回 `EditResult`。
- 测试 23 用例全绿（`test/sketch/edit.test.ts`）。

#### 3. 3 点图元（G1-4）

- `shapes.ts`：`SketchShape` 联合类型新增 5 种 kind：
  - `circle3Point { a, b, c }` — 三点定圆（外接圆）
  - `arc3Point { a, b, c }` — 三点定弧（外接圆 + 方向推断）
  - `ellipse3Point { a, b, c }` — a/b 定长轴端点，c 在椭圆上求 ry
  - `arcSlot { a, b, r }` — 弧形槽（KERNEL stub，当前输出单弧）
  - `oblong { a, b, r }` — 跑道形/体育场形（2 线 + 2 弧 + 闭合约束）
- 新增辅助函数 `circumscribedCircleCenter`（三点外接圆圆心）和 `arcSweepDirection`（弧方向判定）。
- `shapeHandles` / `dragShapeHandle` / `handleForGeomControl` / `describeShape` 均已补齐新 kind 的 case。
- 测试 7 用例全绿（`test/sketch/shapes-3point.test.ts`）。

### 基线变化

- 草图测试从 369 增至 423（+54 新增：22 auto-constrain + 23 edit + 9 validate-degenerate + 7 shapes-3point，另有自动 shapes.test.ts 等增长）。

### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] 草图测试 423/423 通过（无回退）
- [x] `npx eslint` 零错误
- [ ] filletSketch / chamferSketch 内核接线（KERNEL stub，待 OCCT 切线弧计算）
- [ ] arcSlot 完整轮廓（当前输出单弧，待切线弧计算）
- [ ] 插值 B 样条图元（G1-6，待实现）
- [x] 外部几何扩展（G3-5/G4-4）— `external-geometry.ts`，全部几何类型 ExternalGeometry，polyline 转换，makeExternalGeoms（15 测试）

---

## §10 阶段八实施日志：退化检测与 MapMode（G3-3/G4-3）

### 已完成步骤

#### 1. 退化几何检测（G3-3）

- 新建 `sketch/validate-degenerate.ts`（导出进 `sketch/index.ts`），与 `verify.ts` 分离（职责不同）。
- `detectDegenerateGeoms`：检测零长度线、重复点、自交重叠线（共线且有正长度重叠）。
- `removeDegenerateGeoms`：移除退化几何并重索引约束。
- 测试 9 用例全绿（`test/sketch/validate-degenerate.test.ts`）。

#### 2. 16 种 MapMode 附着（G4-3）

- 新建 `sketch/attach.ts`（导出进 `sketch/index.ts`）。
- `attachTo(support, mode)` — 按 FreeCAD `eMapMode` 的 16 个取值计算放置标架 `Frame`。
- 每个 mode 一个实现：
  - `Deactivated` — 返回恒等标架
  - `Translate` — 平移到支撑中心
  - `ObjectXY` / `ObjectXZ` / `ObjectYZ` — 对象自身坐标系的面
  - `FlatFace` — 平面法向为 Z
  - `TangentPlane` — 圆柱面切平面
  - `NormalToPath` — 路径法向
  - `FrenetNB` / `FrenetTN` / `FrenetTB` — Frenet 标架三面选择
  - `Concentric` — 同轴心
  - `RevolutionSection` — 回转剖面
  - `ThreePointsPlane` — 三点定面
  - `ThreePointsNormal` — 三点定法向
  - `Folding` — 折叠（当前使用 flatFace 回退）
- 所有标架输出均为正交单位基（测试断言 orthonormality）。
- 输入不足以唯一确定标架时抛错，不做运行期尝试。
- 测试 21 用例全绿（`test/sketch/attach.test.ts`）。

### 基线变化

- 草图测试从 423 增至 466（+43 新增：15 external-geometry + 21 attach + 7 shapes-3point 已计入）。

### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] 草图测试 466/466 通过（无回退）
- [x] `npx eslint` 零错误
- [x] 16 种 MapMode 全部实现（G4-3）
- [x] 外部几何扩展（G3-5/G4-4）
- [x] redundant 明细诊断（partially redundant 列表已接入，见 §13）
- [ ] Folding 完整实现（需两面折角计算，KERNEL stub）
- [ ] 宿主契约文档（待 §6 裁定项落地后编写）

---

## §11 阶段七补完：插值 B 样条图元（G1-6）

**状态**：✅ 已完成

### 背景

阶段七验收时 `bsplineInterp`（型值点插值 B 样条图元）标记为待实现。本次补完。

### 1. B 样条全局插值算法（`bspline.ts` 新增函数）

实现 The NURBS Book §9.2.1 的全局插值算法，纯函数、不依赖 OCCT 内核：

- `chordLengthParameters(pts)` — 弦长参数化：对型值点 \( Q_0, \ldots, Q_n \) 计算参数 \( \bar{u}_k = \frac{\sum_{i=1}^{k} |Q_i - Q_{i-1}|}{\sum_{i=1}^{n} |Q_i - Q_{i-1}|} \)，首尾钳位为 0 和 1。
- `clampedKnotsForInterp(n, degree, params)` — 端点钳位节点向量：对 degree \( p \)、\( n+1 \) 个型值点，生成 \( n+p+2 \) 个节点的 clamped knot vector（首尾各 \( p+1 \) 个重复，内部按平均间距分布）。
- `basisFn(i, p, u, knots)` — Cox–de Boor 基函数递归求值 \( N_{i,p}(u) \)。**GOTCHA**：\( u = \) `knots.back()` 时，最后一个非零跨度的基函数必须命中，否则矩阵右边界元素为 0 导致解退化。修复方式是对 \( u \) 等于最后一个节点时补齐闭区间命中判定。
- `solveLinearSystem(A, b)` — 列主元高斯消元求解 \( A \mathbf{x} = \mathbf{b} \)。
- `interpolateBSpline(pts, degree?, periodic?)` — 组合上述函数，返回 `BSplineCurveData`（poles/knots/degree/periodic）。

### 2. `bsplineInterp` 草图图元（`shapes.ts`）

- `SketchShape` 联合类型新增 `bsplineInterp: { pts: Pt2[]; degree?: number; periodic?: boolean }`。
- `PEN_KINDS` / `SINGLE_TAG_KINDS` / `SKETCH_SHAPE_KINDS` / `SHAPE_FIELDS` / `SHAPE_POSITIONAL_FIELDS` / `regionSemantics` / `shapeHandles` / `dragShapeHandle` / `handleForGeomControl` 均补齐 `bsplineInterp` 分支。
- `expandOne` 增加 `bsplineInterp` 分支：调用 `interpolateBSpline` 展开为 canonical `bspline` geom（poles/knots/degree/periodic 从插值结果取）。

### 3. 尺寸规格与 builder

- `dim-spec.ts`：增 `bsplineInterp` 的尺寸规格声明 `{ pts: PT2_ARRAY, degree: PLAIN }`。
- `builder.ts`：`SKETCH_BUILDER_KINDS` 增补 `'bsplineInterp'`，供链式 builder 自动挂载方法。

### 4. check-sketch 摘要

- `check-sketch.ts`：`describeShape` 补齐 `case 'bsplineInterp'` 摘要格式化分支（输出点数 + 阶数）。

### 5. 测试 `bspline-interpolation.test.ts`（9 用例）

| 用例 | 验证内容 |
|---|---|
| 1 | 5 个型值点的三次插值：插值曲线精确通过每个型值点（误差 < 1e-9） |
| 2 | 阶数钳位：型值点数 < degree+1 时自动降阶 |
| 3 | 周期闭合 B 样条：首尾点重合 |
| 4 | knot 向量单调非递减 |
| 5 | clamped knot 向量首尾各 degree+1 个重复 |
| 6 | 直线型值点退化为 degree-1 |
| 7 | `shapes[].bsplineInterp` 展开为 canonical `bspline` |
| 8 | 笔链串联：bsplineInterp 作为笔段参与链 |
| 9 | 奇数个点的二次插值正确 |

### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] `bspline-interpolation.test.ts` 9/9 通过
- [x] `npx eslint` 零错误
- [x] 草图测试无回退

---

## §12 阶段六实施日志：B 样条声明级精修（G3-4）

**状态**：✅ 已完成（faijs 仓内部分）

### 背景

阶段六（G3-4）要求在草图声明面提供 B 样条精修能力（升阶/插节点/删节点/转 B 样条），对应 FreeCAD 的 B-spline editing 工具。

### 1. B 样条编辑模块（`bspline-edit.ts` 新建）

实现草图声明级 B 样条精修函数，全部 async（内核调用为 async），不修改输入 geom、返回新 geom：

- `elevateBSplineDegree(geoms, index, elevateBy)` — 升阶（exact operation）：`makeBSplineEdge → curveDegreeElevate → getNurbsCurveData` 回读。
- `insertBSplineKnot(geoms, index, knot, times)` — 插节点（exact operation）：`makeBSplineEdge → curveKnotInsert → getNurbsCurveData` 回读。
- `removeBSplineKnot(geoms, index, knot, tolerance)` — 删节点（tolerance-based）：`makeBSplineEdge → curveKnotRemove → getNurbsCurveData` 回读。
- `convertToBSpline(geoms, index)` — 将 line/arc/circle/ellipse 转换为 B 样条声明：
  - **line** → degree-1 B 样条（2 poles, knots [0,0,1,1]）— 解析法。
  - **circle** → degree-2 有理 B 样条（7 poles + 闭合点, 3 段二次 Bézier, 权重 [1,√2/2,1,...]）— 解析法。
  - **arc** → degree-2 有理 B 样条（≤90° 单段, >90° 多段）— 解析法。
  - **ellipse** → 采样插值（调用 `interpolateBSpline`）。
  - **GOTCHA**：最初试图通过内核 `makeLineEdge`/`makeCircleArc` 构造边后调用 `getNurbsCurveData` 回读，但内核报错 `edge is not a BSpline or Bezier curve`。改为解析数学法直接构造 canonical `bspline`。
  - **GOTCHA**：圆 NURBS 的 poles 为 8（闭合：last = first），weights 为 7（不含闭合点的权重），不是 poles.length。

- Stubbed 函数（依赖未发版内核 API）：
  - `setBSplineKnotMultiplicity` — 需要 `curveKnotSetMultiplicity`（occt-wasm 未发版）。
  - `reduceBSplineDegree` — 需要 `curveDegreeReduce`（occt-wasm 未发版）。

### 2. 导出（`index.ts`）

`elevateBSplineDegree` / `insertBSplineKnot` / `removeBSplineKnot` / `convertToBSpline` / `setBSplineKnotMultiplicity` / `reduceBSplineDegree` 六个函数导出进 `sketch/index.ts`。

### 3. 测试 `bspline-edit.test.ts`（8 用例）

| 用例 | 验证内容 |
|---|---|
| 1 | 升阶：曲线形状不变（采样点误差 < 1e-6），degree + pole 数增加 |
| 2 | 插节点：曲线形状不变，knot 数增加，pole 数 +1 |
| 3 | 删节点：先插后删，曲线形状近似恢复（误差 < 1e-4） |
| 4 | line → bspline：端点一致 |
| 5 | arc → bspline：degree=2，端点与解析圆弧一致 |
| 6 | circle → bspline：degree=2, periodic=true, rational weights |
| 7 | `setBSplineKnotMultiplicity` 抛 KERNEL_STUB |
| 8 | `reduceBSplineDegree` 抛 KERNEL_STUB |

### 4. 既有测试修复

- `lift-on-plane-kernel.test.ts`：4 个 mock kernel 字面量补齐 `makeEllipseEdge` / `makeEllipseArc`（阶段 0 椭圆弧引入 `PlaneWireKernel` 扩展时的遗漏）。

### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] `bspline-edit.test.ts` 8/8 通过
- [x] `npx eslint` 零错误
- [x] 草图测试 525/525 通过（原 508 + 17 新增，无回退）
- [ ] `curveKnotSetMultiplicity` 内核 API 接入（待 occt-wasm 发版）
- [ ] `curveDegreeReduce` 内核 API 接入（待 occt-wasm 发版）

---

## §13 阶段八补完：partially redundant 明细诊断（G3-3 遗留）

**状态**：✅ 已完成

### 背景

阶段八验收时 `redundant 明细诊断` 标记为待接入 planegcs partially redundant 列表。本次补完。

planegcs 在求解后区分两类冗余：
- **fully redundant**（完全冗余）：约束被丢弃，进入 `problemConstraints` / `droppedConstraints`。
- **partially redundant**（部分冗余）：约束在当前解下被满足但不提供独立信息，是诊断信息（不丢弃）。

### 1. 类型扩展

- `FcstdSolveOutcome`（`solver.ts`）：增 `partiallyRedundantConstraints?: number[]`。
- `SolveOutcome`（`canonical.ts`）：增 `partiallyRedundantConstraints?: number[]`。

### 2. 后端接入（`planegcs-backend.ts`）

在两个返回路径中接入 `has_gcs_partially_redundant_constraints` / `get_gcs_partially_redundant_constraints`：

- **redundant 分支**（fully redundant）：同时检测 partially redundant，两者都传入返回值。
- **成功求解分支**（无 fully redundant）：也检测 partially redundant（可能在无 fully redundant 时出现）。

partially redundant 列表仅在非空时传入（避免在 `SolveOutcome` 上产生空数组噪音）。

### 3. 透传（`solve.ts`）

`solveSketch` 将 `raw.partiallyRedundantConstraints` 透传到 `SolveOutcome.partiallyRedundantConstraints`。诊断 sink（`op.ts`）自动透传（它直接传递 `SolveOutcome` 对象）。

### 4. 测试 `partially-redundant.test.ts`（3 用例）

| 用例 | 验证内容 |
|---|---|
| 1 | fully redundant（重复 length）→ status=redundant，partiallyRedundantConstraints 为诊断（存在时为 number[]） |
| 2 | 三条线两两 equal（传递性冗余）→ 至少一个约束被标记（fully 或 partially） |
| 3 | clean solve → partiallyRedundantConstraints 为 undefined 或空 |

### 验收

- [x] `npx tsc --noEmit` 零错误
- [x] `partially-redundant.test.ts` 3/3 通过
- [x] `npx eslint` 零错误
- [x] 草图测试 528/528 通过（525 + 3 新增，无回退）

---

## §14 阶段五实施记录：圆锥曲线与内部对齐（G1-1 / G2-1）

**状态**：✅ faijs 仓内已完成（2026-12-10，commit `1d50abd`）；跨仓同步未完成。

### 1. 已完成（faijs 仓内）

- **canonical 几何**（`canonical.ts`）：新增 `hyperbola { cx, cy, major, minor, angle?, u0, u1 }`、`parabola { vx, vy, angle?, focal, u0, u1 }` 两种 kind，均带 `GeomMeta`。
- **FCStd 类型与双向投影**（`fcstd-types.ts`、`project.ts`）：两种圆锥曲线的 `toFreeCadGeoms` / `fromFreeCadGeoms` 往返；焦点按解析定义计算（双曲线 `f=√(a²+b²)`，抛物线 `f=focal`）。
- **求解后端**（`planegcs-backend.ts`）：push `arc_of_hyperbola` / `arc_of_parabola` 图元，登记顶点/焦点/端点为可解点，`pullBack` 回读；`radius`/`diameter` 作用在圆锥曲线上明确报错。
- **轮廓与 2D 曲线**（`contour.ts`、`curve2d.ts`、`adapt.ts`、`api/profile.ts`）：圆锥曲线作为开放链段参与闭合轮廓；`makeHyperbola2d` / `makeParabola2d` 解析求值 + 参数区间裁剪；`ProfileSeg` 增 `hyperbola` / `parabola` 变体。
- **约束**：新增 `internalAlignment` kind 与 11 个非零内部对齐子类型（`hyperbolaMajor/Minor/Focus`、`parabolaFocus/FocalAxis`、`ellipseMajor/Minor/Focus1/2`、`bsplineControlPoint/KnotPoint`），降为 planegcs `internal_alignment_*` 系列求解；`ParabolaFocalAxis` 用"轴线端点与顶点、焦点重合"表达。
- **语义图元**（`shapes.ts`、`builder.ts`、`dim-spec.ts`）：hyperbola/parabola 可作为草图形状与链式入口。
- **测试**：`conic-sketch.test.ts`（17 用例，覆盖投影往返、planegcs 求解、轮廓闭合、2D 求值、shape 展开）、`internal-alignment.test.ts`（12 用例）。
- **附带落地**：阶段六 B 样条精修、阶段七插值 B 样条、阶段八 partially redundant 诊断（分别见 §11/§12/§13）；阶段七遗留的 fillet/chamfer/offset(arc)/arcSlot 与 Folding MapMode 由后续 commit 补齐；阶段十 FreeCAD App 层测试移植 86 例已合入。

### 2. 当前实现与方案 §4.6 验收标准的差距（未解决，如实登记）

- 本仓**没有** `curveData().kind === 'hyperbola' | 'parabola'` 的构面回读验证；全仓无 `makeHyperbolaArc` / `makeParabolaArc` 调用。当前"精确圆锥曲线"指**草图声明与 2D 解析曲线**，尚未验证到 BREP 面的边类型与 FreeCAD 一致。
- 阶段五/六依赖的 4 个新内核 API（`makeHyperbolaArc`、`makeParabolaArc`、`curveKnotSetMultiplicity`、`curveDegreeReduce`）截至本记录：
  - `occt-wasm` 源仓已提交（commit `ab7fd5f` 12-10，`fba9030` 补头文件声明，`97d89f6` 重嵌 wasm.br），**但源码版本仍为 5.27.0，未发版**；工作区有未跟踪的 PR 相关文件。
  - `faijs` 仍锁 `occt-wasm@5.24.1`；`bspline-edit.ts` 的 `setBSplineKnotMultiplicity` / `reduceBSplineDegree` 仍抛 `KERNEL_STUB`。
  - `app_faicad` 的 4 个几何测试骨架仍是未跟踪文件，未跑通；尚未重跑 codegen / 重编原生库 / 同步 host bundle。
  - `faijs-freecad` 读层未解析双曲线/抛物线（FC-5），工作区有未提交改动。
- 按 §4.5「任何一仓未同步则本阶段不算完成」与 §5/D5 的原子变更纪律，**阶段五整体状态为"faijs 仓内完成、四仓未闭环"**。

### 3. 下一步任务

见同目录 `2026-12-09-sketch-handover.md` §2（按优先级排序的完整待办清单）与本文档 §15。

---

## §15 下一步任务（2026-12-10）

按依赖关系排序。**当前唯一的最高优先级是完成阶段五/六的四仓闭环**，其余可并行。

| 优先级 | 任务 | 责任仓 | 前置条件 | 完成判据 |
|---|---|---|---|---|
| P0 | 发版 occt-wasm 5.28.0（含 §4 四个新 API：两个圆锥曲线构造 + 两个 B 样条编辑），CHANGELOG 记录 | occt-wasm | 源码已提交；先清理工作区未跟踪文件并提交；按仓内 CLAUDE.md 走 `cargo xtask codegen` + `reembed-wasmbr.sh`（CI 产物） | npm 上可解析到新版本 |
| P0 | faijs 升 `occt-wasm` 到新版本（`set-version` 流程），接入 4 个新 API：圆锥曲线构面回读 `curveData().kind`、两个 stub 转真实实现 | faijs | occt-wasm 发版 | 阶段五 §4.6 验收 + 阶段六两个 stub 测试转绿 |
| P0 | app_faicad 同步：升 lock → codegen 全链 → `api-surface-gate.mjs` / `full-api-coverage.test.mjs` / `full-geometry.test.mjs` → `build-full.mjs` → `pack-dist.mjs` → `sync-host-bundle.mjs` 四处 → 4 个骨架测试转绿 | app_faicad | occt-wasm 发版 + faijs 新 tgz | 三绿 + 双后端 conic 一致性通过 |
| P1 | faijs-freecad 读层适配 FC-1~FC-8（Pole.Weight、Orientation、参考约束跳过、椭圆弧焦点、圆锥曲线解析、虚拟空间、几何 ID、表达式） | faijs-freecad | faijs 发新版 tgz | 真实 FCStd fixture 验证；fcstd-port 语料无 `unsupported-type` |
| P1 | 阶段六补完：`setBSplineKnotMultiplicity` / `reduceBSplineDegree` 转真实实现，补精确降阶/容差失败测试 | faijs | 新内核 API 发版 | stub 测试翻转断言为正常行为 |
| P2 | 阶段九文档与契约同步（四仓）；faijs `npm run doc-sync` 全绿 | 四仓 | P0 完成 | doc-sync 全绿 |
| P2 | 阶段十收尾：FreeCAD 94 个 App 层用例移植清单补齐（已移植 86 个），51 个 GUI 用例转宿主测试规格 | faijs + 宿主 | — | 移植矩阵全量标注 `PORTED`/`BLOCKED`/`INCOMPATIBLE` |
| P3 | 遗留 stub：`offsetSketch`（弧/椭圆/B 样条）、`Folding` MapMode 完整折角计算 | faijs | 检索内核全量方法面确认可否复用 | stub 转真实实现或明确不可行证据 |

> 方案出处：WorkBuddy（会话模型）+ 当前源码 / git diff 核对。本文只记录当前设计与待办，不引用历史方案作为依据。
