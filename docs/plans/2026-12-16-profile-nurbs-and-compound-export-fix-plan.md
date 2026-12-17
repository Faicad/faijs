# `cad.profile` 样条被采样 & compound 导出缺口——分析与修复方案

- **日期**：2026-12-16
- **类型**：问题分析 + 修复方案（本文只做分析，**尚未改代码**）
- **基线**：`faijs` 提交 `824d6c2e`（2026-12-16 18:10:57 +0800），工作区干净
- **触发**：`model3/discs_recon` 逆向过程中暴露的两个 faijs 行为
- **涉及文件（core）**：`api/profile.ts`、`api/sketch-on-plane.ts`、`geometry2d/bridge/lift-on-plane.ts`、`geometry2d/adapt.ts`、`api/export-stl.ts`、`api/export-step.ts`、`api/export-3mf.ts`、`api/internal/export-members.ts`、`brep/export/export-model.ts`、`brep/export/stl.ts`、`brep/export/transform12.ts`、`api/compound-geom.ts`、`extra/ops/compound.ts`、`shape.ts`、`node-host/cli.ts`

---

## §1 结论摘要

两个问题**都属实**，但细节与先前口头/笔记里的描述有几处出入，先列结论：

1. **`cad.profile` 的 spline 确实被采样成 32 段折线**（源码 + 实测双证）。同一份多段三次 B 样条闭合轮廓：`cad.profile` 产出的 face 有 **32 条 `line` 边**，`cad.sketchOnPlane` 产出 **1 条 `bspline` 边**。原因不是内核不支持，而是 `profile.ts` 自己保留了一份手写的 `blueprintToWire`，把 `bspline`/`ellipse`/trimmed 非圆曲线一律采样成 `makeLineEdge`；而 `sketchOnPlane` 走的是 `geometry2d/bridge/lift-on-plane.ts` 的**精确曲线通道**（`kernel.makeBSplineEdge` 等），这条通道早已存在、成熟且被草图/逆向链验证过。**修法：删掉 profile 的私有采样折线实现，统一走共享的精确抬升通道**（推荐直接把 `buildProfileShape` 收敛到 `buildShapeFromBlueprints`）。

2. **compound 确实分两种**（源码 + 实测确证），但"为了性能优化、不必真做布尔"这句只对应其中**第一种**：
   - **几何复合体** `cad.compound({members})` → OCCT `TopoDS_Compound` 句柄 + 合并三角载荷的普通 Shape。`makeCompound` 只把成员句柄装进一个容器，**不 fuse**——这就是"避免真布尔"的那种，可变换、可导出、可进后续 op。
   - **结构复合体** `cad.group` / `cad.assembly` → faijs 自己的 `{kind:'compound', children}` 结构壳，**没有几何、没有 mesh、没有 BREP 句柄**，装的是层级 / 装配 behavior（`memberNames` / `memberColors` / 约束 / 求解）。它是编辑器与装配层级的概念，不是布尔的性能替代品。
   - 导出面现状（实测）：**几何 compound 的 STL/STEP/3MF 全部正常且导出全部成员**；**结构 compound 只有 STL 抛 `E_EXPORT_STL_NO_MESH`**（STEP、3MF 可用）。`discs_recon/doc/APPROACH.md` 里"`cad.exportStl(compound)` 只导首件"在现行源码与实测里**复现不出来**（详见 §3.3），属于失真记录，需要更正。

3. **"单个模型导出很快、4 个卡死"**：真正可确证的是**体量差**——单盘 ASCII STL 约 145 MB / 453,406 面；四盘合计 1,813,886 面。现行 `asciiStl` 用 `string[]` 每面 push 7 行、最后 `join`，四盘一次导出即 **约 1,270 万条字符串 push + 约 580 MB 单字符串**，宿主写盘还要再编码一份约 580 MB 的 UTF-8 缓冲。这是"卡死"最合理的机制解释（**推断**，无该次卡死的计时日志；逐盘导出的 `discs_export4` 实跑是成功的）；同体量 **二进制 STL 仅约 90.7 MB** 且不走字符串。修 STL compound 支持时一并把 ASCII 构建改成**分块拼接**，并建议大模型默认走二进制。

4. 顺带发现两个**相邻缺陷**（同一根因，建议同批或紧随修复）：
   - `cad.exportStep` 对**嵌套** compound 只取顶层 `children`，内层子复合体整棵被**静默丢弃**（实测：`outer = group([inner, a])` 的 `exportStepInfo(outer).members === ["a"]`）；`export3mf` 用 `exportTreeOf` 递归所以没这个问题。
   - 宿主 CLI 的 `writeOutput` 仍对结构 compound 一律报错拒绝（`cli.ts:1428-1433`），只有 step 走 `writeAssemblyStep`；即 CLI 文件输出 `group → .stl/.3mf` 仍不可用。

---

## §2 问题一：`cad.profile` 的 spline 被采样成折线

### 2.1 现状链路（源码事实）

**profile 侧（会采样）**：

- `api/profile.ts:354` `toContourBlueprints(rawContours)`：段环数据 → `profileSegToCurve`（`geometry2d/adapt.ts:440`）→ `Blueprint`。
- `geometry2d/adapt.ts:509-533` 的 `spline` 分支：
  - `adapt.ts:517-526`：**唯一特例**——单段三次钳制样条（`degree===3`、4 极点、非周期、非有理、`knots=[0,1]`、`mults=[4,4]`、无 trim）会 `makeBezier2d(poles)`，之后 profile 的 `case 'bezier'` 走 `makeBezierEdge`，这是真曲线。
  - 其余全部 `makeBSpline2d(...)`（`curve2d.ts:552`，kind `'bspline'`），带 trim 时套 `trimCurve`。
- `api/profile.ts:619-696` `buildProfileShape()`：构面/构 wire 全部调私有函数 `blueprintToWire`（`profile.ts:705-760`）。该方法按 `c.kind2d` 手写 switch：
  - `line` → `makeLineEdge`（713-719）；`bezier` → `makeBezierEdge`（721-723）；
  - `circle` → 拆两段 `makeArcEdge` 半圆（724-729）；
  - `trimmed`：basis 是 `circle` → `makeArcEdge`（730-734）；**其余一律采 32 段 `makeLineEdge`**（736-742）；
  - `ellipse` / `bspline` → **`const n = 32` 参数域等分采 33 点，拼 32 条 `makeLineEdge`**（745-756）；
  - **没有 `hyperbola` / `parabola` 分支**：这两种 `kind2d` 落进 switch 后什么都不产出，静默缺边（潜在 bug）。

**sketchOnPlane 侧（精确曲线，早已存在）**：

- `api/sketch-on-plane.ts:154-162` `buildSketchOnPlaneWith()` → `toContourBlueprints` → `buildShapeFromBlueprints(kernel, plane, blueprints, as)`（`sketch-on-plane.ts:97-144`）。
- `buildShapeFromBlueprints` 组装 wire 一律 `assembleWire(kernel, plane, bp)`（112/115/127/134 行）→ `geometry2d/bridge/lift-on-plane.ts:248-251` → `curvesAsEdgesOnPlane` → `liftCurve2dToPlane`（`lift-on-plane.ts:61-181`）：
  - `line`（64-75，零长度线跳过）；`bezier`（76-77 `makeBezierEdge`）；
  - `bspline`（78-79）→ `buildBSplineEdge`（184-191）→ `kernel.makeBSplineEdge(poles, weights, knots, multiplicities, degree, isPeriodic)`；
  - `circle`（80-85）→ 单条闭合 `makeCircleEdge`（法向随绕向取反）；
  - `ellipse`（86-103）→ 真解析 `makeEllipseEdge` + 绕 `(center, normal)` 旋转 `xDirAngle`；
  - `hyperbola` / `parabola`（104-137）→ 真解析边；
  - `trimmed`（138-177）：圆→`makeArcEdge`；椭圆/双曲线/抛物线→解析弧；**样条→先整条建边再 `trimEdge`（`curveSplit` 切出子段，206-214）**。
- 内核契约 `brep/engine/primitives.ts:291-308`：`makeBSplineEdge` 注释原文即"Exact NURBS edge from raw control data … a rational / multi-span curve survives a round trip **instead of being tessellated**"；occt 适配器 `occt-kernel/occt-primitives.ts:485-486` 直连 `k.makeBSplineEdge(...)`（brepkit / smlib 也各有实现）。

### 2.2 实测对照（探针，非推断）

用 dist 现跑（同一份闭合轮廓：7 极点、degree=3、`knots=[0,0.3,0.6,0.85,1]`、`mults=[4,1,1,1,4]`、首尾极点重合），分别建 face 后对 BREP 句柄 `getSubShapes(face,'edge')` + `curveType(edge)` 计数：

| 入口 | 边数 | `curveType` 分布 |
|---|---|---|
| `cad.profile({ contours:[loop] })` | 32 | `{ line: 32 }` |
| `cad.sketchOnPlane({ contours:[loop], plane:'XY' })` | 1 | `{ bspline: 1 }` |

结论确定：**profile 的 spline 是"32 段折线冒充曲线"**，不是内核限制，是 api 层自己没走精确通道。

### 2.3 文案与实现的偏差

- `api/profile.ts:160-186` `ProfileSplineSeg` JSDoc：「存在的意义：源几何真是一条参数曲线时（Draft 文字轮廓的 Bézier、投影出的 B 样条），本段让它以曲线身份进到 wire，而不是先被采样成折线。」——**实现与之不符**（只有单段三次钳制样条通过 Bézier 特例兑现）。
- `geometry2d/adapt.ts:512-516` 注释把"避免采样"完全归给 Bézier 特例，等于承认其余路径会被采样。
- `api/profile.ts:745-756` 采样逻辑本身没有任何"降级/近似"告警，调用方无从得知。

### 2.4 修复方案

**核心判断**：profile 缺的不是新能力，而是**没有复用已经存在的共享精确抬升层**。`buildShapeFromBlueprints`（`sketch-on-plane.ts:97-144`）在文件头就被描述为 "the shared placement core for every 2D profile source (`cad.profile` / a drawn contour / sketch)"，但 `buildProfileShape` 实际复制了一份构面骨架 + 私有的采样 `blueprintToWire`，两份实现漂移。

#### 方案 B（推荐）：profile 收敛到 `buildShapeFromBlueprints`

1. 扩展 `buildShapeFromBlueprints` 的可选参数，让 profile 的闭合校验策略可传入（默认值保持 sketchOnPlane 现状）：

   ```ts
   export interface BuildShapeOptions {
     /** 透传 ensureClosedBlueprints：profile 由 params.close 控制；sketchOnPlane 恒 false */
     close?: boolean
     /** 报错文案里的 op 名：'profile' | 'sketchOnPlane' */
     op?: string
   }
   export function buildShapeFromBlueprints(
     kernel: BrepEngineApi, plane: Plane, blueprints: Blueprint[],
     as: 'face' | 'wire' = 'face', opts?: BuildShapeOptions,
   ): Shape
   ```

   内部 `ensureClosedBlueprints(blueprints, { op: opts?.op ?? 'sketchOnPlane', close: opts?.close ?? false })`（现 `sketch-on-plane.ts:120` 写死 `op:'sketchOnPlane', close:false`）。其余构面/构 wire 逻辑已与 `buildProfileShape` 同构（单岛 `fromBrepFace` + `planeNormal`、多岛 `fromBrep(compound)`、`as:'wire'` 单链/多链 compound 均一致）。

2. `api/profile.ts` `buildProfileShape()`（619-696）保留：参数解析、`resolvePlane`、`diagnose` 的法向 notice；之后改为：

   ```ts
   const blueprints = toContourBlueprints(params.contours)
   return buildShapeFromBlueprints(kernel, plane, blueprints, as, {
     close: params.close === true,
     op: 'profile',
   })
   ```

   注意 `api/profile.ts` 与 `api/sketch-on-plane.ts` 目前是 profile → sketch-on-plane 的单向依赖（`sketch-on-plane.ts:27` 从 `./profile` import 工具函数）。若让 profile import `buildShapeFromBlueprints` 会成环；**需把 `buildShapeFromBlueprints`（及其 `resolvePlane` 或所需类型）下沉到中立模块**，例如 `api/internal/build-shape-from-blueprints.ts`（或 `api/internal/contour-shape.ts`），两边各自 import；`profile.ts` 保持只被依赖。这是本方案唯一的文件结构改动。

3. **删除** `api/profile.ts:705-760` 的 `blueprintToWire`（全仓仅 profile.ts 内 5 处引用，已 grep 确认），profile 不再有任何"按 kind 采样成线"的代码。

4. `geometry2d/adapt.ts:517-526` 的 Bézier 特判**保留**（行为不变、风险最小：单段三次钳制样条仍走 `makeBezierEdge`），只更新 512-516 注释：去掉对 `blueprintToWire` 的引用，改为"Bézier 走 `makeBezierEdge`；其余 B 样条走 `makeBSplineEdge`（精确 NURBS），由精确抬升层消费"。是否删除特判（让 Bézier 也走 `makeBSplineEdge`）留作后续独立实验，不与本修复捆绑。

5. 更新 `ProfileSplineSeg` JSDoc：修复后语义成立，可补一句"数据须符合 OCCT 节点/重数约定（`Σmults = poles + degree + 1`）"。`api.d.ts` / 文档同步由 `npm run doc-sync`（或仓内对应脚本）生成。

#### 方案 A（备选，改动更小）：只替换 `blueprintToWire` 函数体

`blueprintToWire(kernel, bp, plane)` 直接 `return assembleWire(kernel, plane, bp)`，保留 `buildProfileShape` 其余代码。一行级改动、立即消除采样；缺点：`buildProfileShape` 与 `buildShapeFromBlueprints` 两份构面骨架继续并存、继续漂移（例如 `open-profile-guard` 只加固了其中一个入口的可能性）。**若求稳可先落 A 作为第一步，再跟 B 去重**；但建议一次做到 B。

### 2.5 行为变化清单与风险（修复后必然发生，需要知情并更新测试钉子）

| 输入形态 | 修复前（profile） | 修复后（走精确抬升） | 影响 |
|---|---|---|---|
| 整圆（`circle`） | 两段 `makeArcEdge` 半圆 → 拉伸/布尔时每个孔是 **2 个圆柱面** | 单条闭合 `makeCircleEdge` → 每孔 **1 个圆柱面** | **拓扑数量变化**；`test/cad-runtime/fai-namespace.test.ts:95-99` 断言 `cylinderCount === 70*2`、`:114` 断言 `=== 2*2` 都是基于旧行为的钉子，需重测（预期 70 与 2）并改注释。`lift-on-plane.ts:48-55` 已说明单闭合圆边是 sketchOnPlane 的既定形态，brepkit 旧两半圆缺陷也早已修复 |
| 整椭圆 / 椭圆弧（`ellipse`、trimmed ellipse） | 32 段折线 | occt 解析 `makeEllipseEdge`/`makeEllipseArc`；smlib 有理二次 NURBS | 边数骤减、面积/体积更精确；STEP 出现 `ELLIPSE` 实体；任何"椭圆拉伸后面数/三角数"的隐含期望可能变化 |
| 非圆 trimmed（trimmed bspline/bezier） | 32 段折线 | 整条真曲线 + 内核 `curveSplit` 裁剪 | 同上；`curveSplit` 已处理单端裁剪边界（`trimEdge`, lift-on-plane:206-214） |
| 多段/高次/有理/周期 B 样条 | 32 段折线 | `kernel.makeBSplineEdge(poles, weights?, knots, mults, degree, periodic)` | 真 NURBS 边；周期曲线行为依赖上游编码（见 §2.6 注意） |
| `hyperbola` / `parabola` | **静默无该边**（switch 无分支） | occt 解析边；brepkit/smlib 的 `makeHyperbolaArc`/`makeParabolaArc` 未实现会 `BrepUnsupportedError` | 从"静默缺几何"变为"精确或明确报错"，是改善；需在测试里钉住 occt 路径 |
| 零长度 `line` | `makeLineEdge(p,p)` 交给内核，可能被拒 | `lift-on-plane.ts:65-69` 跳过该段 | 更宽容；不预期有测试依赖旧报错 |
| `as:'wire'` 单链 / 多链、多岛、孔、`close`、`plane` | — | 与 sketchOnPlane 完全同构 | `ensureClosedBlueprints` 的 `op/close` 必须透传，否则错误码/自动闭合提示会从 profile 口径变成 sketchOnPlane 口径（方案 B 的参数正是为此） |

**引擎注意**：`brepkitKernel.ts:1062-1104` 的 `makeBSplineEdge` 实现里 `void periodic`（1095 行，周期标志被忽略），周期样条在 brepkit 上与 occt 不等价；occt 为主链（discs_recon 与大多数测试走 occt）。方案测试以 occt 为准，brepkit/smlib 至少跑通非周期 bspline/椭圆冒烟。

### 2.6 验证与新增测试（修复落地时）

1. **精确性单测**（新文件 `test/api/profile-exact-curves.test.ts`，occt runtime）：直接对 `brepSolids` 的 face 句柄 `getSubShapes('edge')` + `curveType` —— 多段三次样条轮廓 => 1 条 `bspline`（对照现状 32 条 `line`）；整圆 => 1 条 `circle`；椭圆 => `ellipse`；trimmed 样条 => `bspline` 且端点落在基曲线 `[first,last]` 采样点容差内。
2. **profile ≡ sketchOnPlane**：同一 `contours` 同一 `plane`，两者 face 的边数/`curveType` 分布一致；各自 `extrude` 后 `volume` 差 < 相对 1e-9；`cad.exportStep` 文本均含 `B_SPLINE_CURVE_WITH_KNOTS`（或对应的 `B_SPLINE` 实体）与 `CARTESIAN_POINT` 控制点。
3. **有理样条**：带 `weights` 的四分之一圆（`test/sketch/bspline-rational.test.ts` 同款数据）拼闭合轮廓，profile 与 sketchOnPlane 面积一致、点落圆上。
4. **周期样条 / trim 边界**：`periodic:true` 有效 OCCT 编码样本；`first/last` 只裁一端/两端/不裁。**注意**：scipy `splprep(per=True)` 给出的节点编码（npoles 极点 + npoles+degree+1 节点）与 OCCT `makeBSplineEdge` 约定（活动窗口 `t[degree : degree+npoles+1]`，`Σmults = poles+degree+1`）不一致；这是数据编码问题，不是本次要改的 op 逻辑，但测试样本必须用 OCCT 约定，逆向脚本侧按既有结论对齐窗口。
5. **回归**：`test/cad-runtime/fai-namespace.test.ts`（圆柱面数钉子更新）、`test/api/profile-*.test.ts`、`test/api/sketch-on-plane*.test.ts`、`test/geometry2d/*`、`test/brep/ellipse-extrude-regression.test.ts`、`test/sketch/engine-parity.test.ts` 等；再跑一次 `discs_recon` 相关 loft/STEP 产物比对（回归件重跑成本高，先小件）。
6. **BREP 出边验证法**：`getSubShapes` 返回的是句柄，不要再喂给任何 cad.boolean（已知句柄消费陷阱），只读 `curveType`/`curvePointAtParam`。

### 2.7 可选加固（不在最小修复内，建议评估）

- `assertProfileParams` / `validateProfileSegmentShape` 目前对 `spline` 段没有结构校验（`profile.ts:513-568` 只校验 arc 族字段）。可加轻量前置校验：`poles.length % 2 === 0`、`knots.length === multiplicities.length`、`Σmults === poles/2 + degree + 1`、`weights` 长度匹配；不合法抛带字段信息的 `E_PROFILE_SEG_FIELD`，而不是等内核报错。收益：逆向脚本错编码时定位更快。

---

## §3 问题二：compound 的两种类型与导出缺口

### 3.1 两种 compound——源码确证

| 维度 | **几何复合体**（OCCT） | **结构复合体**（faijs 上层） |
|---|---|---|
| 入口 | `cad.compound({ members, name?, dropSubsumed? })`（`api/api-namespace.ts:264` → `api/compound-geom.ts`） | `cad.group(...)`、`cad.assembly({ members, constraints, joints, ... })`（`api-namespace.ts:276-277` → `extra/ops/compound.ts`） |
| 构造 | `api/compound-geom.ts:83-111`：取每成员活句柄 `brepOf(m)`（95 行）→ `kernel.makeCompound(kept)`（108 行，OCCT `TopoDS_Compound`）→ `solidToShape(kernel, compoundHandle)` 三角化（109）→ `fromBrep(mesh, {solid: compoundHandle})`（110） | `extra/ops/compound.ts:242-263`（group）/ `285+`（assembly）→ `shape.ts:283-287` `compound(children)` → `{kind:'compound', children}`；`ensureSlot(c).behavior = {kind:'group'|'assembly', memberNames, constraints, …}` |
| 运行时形态 | **有 `positions/indices`**（整个复合体的三角化，实测两 box 48 顶点/24 三角形）+ **有 BREP 句柄**（`brepSolids` 可见键 `g`）；经 `fromBrep` 因 `kindOfHandle==='compound'` 落 `solid(mesh)`，所以 `shape.kind === 'solid'`（实测） | **没有 `positions/indices`、没有句柄**；`kind === 'compound'` + `children: Shape[]`（实测）；`isCompoundLike`（`shape.ts:316-320`）只认这种 |
| 是否做布尔/fuse | **不做**。`makeCompound` 只是容器，成员仍是彼此独立的 solid；这正是"用组合代替布尔"的省算力方案（`compound-geom.ts:8-9`：可被放置、导出、作为后续 op 输入） | 与几何运算无关。`extra/ops/compound.ts:13`、`shape.ts:274` 明写"compound 自身无独立 mesh——几何由 children 承载，意义是结构（层级）" |
| 存在目的 | 多个实体**不想 fuse** 又要一起变换/导出/当输入（discs_recon 四盘互不相交，union 会丢成员，所以用 `cad.compound` 聚合——`APPROACH.md:41`） | 装配层级、约束求解（`assembly`）、成员名/颜色、画布结构分组（`group`，`compound-geom.ts:6-7` 注明它属 `../3d_editor` 的 op；platform 侧"不要用 group"）；也是多零件导入（load）的返回形态（`shape.ts:322-344` `resolveCompoundMember` 的 partIndex 消费口径） |
| 可执行 op | 可作为 `brepOf` 输入进 STEP/3MF/STL、translate 等；`dropSubsumed` 仅此路径 | `resolveCompoundMember`/`replaceCompoundMember` 供单零件消费 op 选成员；`exportStep`/`export3mf` 按成员遍历；`do_assemble/solve` 由执行器应用位姿 |

所以你的记忆**方向对、对象错位**："faijs 上层提供 compound 是为了性能、不做真布尔"——那其实是 **`cad.compound`（几何复合体 / TopoDS_Compound）** 的设计；**faijs 上层自己的 `group`/`assembly` 结构壳不是布尔的替代品**，它根本不带几何。两者不是二选一，而是两层：结构壳的 `children` 里可以装几何复合体（当作一个叶子成员）。

**顺带记录一处代码不一致（不阻塞本次）**：`api/compound-geom.ts` 文件头（11-15 行）与函数内注释（90-92 行）宣称"无引擎/非全 BREP 时走 mesh 路径 `mergeMeshes`"（44-55 行），但实际 96-102 行在 `!allBrep` 时先 `throw new BrepUnsupportedError('compound members are not all on the BREP chain')`，因此 113-121 行（含 `mergeMeshes`）**不可达**。要么补上真正的 mesh 回退（`mergeMeshes` 已在手，但注意缺少 transform 烘焙与嵌套结构成员处理），要么删掉死代码与误导注释；建议单独开小项决定，不与本次导出修复混做。

### 3.2 导出三格式现状矩阵（实测 2026-12-16，dist 直接执行）

探针：`a = box(10,10,10)`，`b = translate(box(10,10,10), [30,0,0])`（两实体各 12 三角形）。逐形态入参调用脚本面导出 op：

| 入参 | `cad.exportStl` | `cad.exportStep` / `exportStepInfo` | `cad.export3mf` |
|---|---|---|---|
| 单个 solid | ✅ 正常 | ✅ | ✅ |
| **几何 compound** `g = cad.compound({members:[a,b]})` | ✅ 二进制 **1284 B** = 84 + 50×24 → 两成员三角形全在 | ✅ 文本 30305 字符 | ✅ 1244 B |
| **结构 group** `g = cad.group({members:[a,b]})` | ❌ **抛 `E_EXPORT_STL_NO_MESH: exportStl requires a shape carrying mesh payload`** | ✅ 文本 30277 字符（`exportMembersOf` 平铺 members） | ✅ 1204 B |
| **结构 assembly** `g = cad.assembly({members:[a,b], constraints:[]})` | ❌ 同上 `E_EXPORT_STL_NO_MESH` | ✅（同上路径） | ✅（同上路径） |
| **嵌套 group** `outer = group([group([a,b]), a])` | ❌ 同上 | ⚠️ **不报错但丢子树**：`exportStepInfo(outer).members === ["a"]`（inner 的 a、b 都被跳过；`exportMembersOf` 只遍历顶层 children，`stepEntryOf` 对内层 compound 既无句柄又无 mesh 返回 undefined） | ✅ 1240 B（`exportTreeOf` 递归保留嵌套） |

源码落点：

- `api/export-stl.ts:132-144`：`exportStl(shape: Shape)` 只调 `meshOf(shape)`（43-53）读 `shape.positions/indices`，缺失即 `E_EXPORT_STL_NO_MESH`，空三角 `E_EXPORT_STL_EMPTY`；然后 `asciiStl(...)` 或 `buildStlBufferFromMesh(...)`，**完全没有 compound 分支**，也不 import `export-members.ts`。
- `api/export-step.ts:118-147`：用 `exportMembersOf(shape)`（`api/internal/export-members.ts:74-91`，不递归）。
- `api/export-3mf.ts:119-135`：用 `exportTreeOf(shape)`（`export-members.ts:126-158`，递归，节点携带 `transform`/名/色）。
- 库面 `brep/export/export-model.ts:465-505` 的 STL 分支**其实已经实现了装配展平 + 逐层变换烘焙 + 合并**（`ExportEntry.children` + `transform`；`flatten` 469-488；合并 489-505）——设计文档 `docs/plans/2026-10-08-assembly-hierarchy-and-export-plan.md:9,137-148` 也明确"STL 无层级载体，只能展平烘焙"。**缺口只在脚本面 `cad.exportStl` 与宿主 CLI `writeOutput` 没有接这条已有的库面通道**。
- `node-host/cli.ts:1419-1420` 注释 + `1428-1433` 行为：`writeOutput` 对 `!('positions' in shape)` 一律返回错误 "is a compound (group/assembly) with no exportable mesh; export a member shape instead"；只有 step 在 `1010-1016`/`1036-1039` 先试 `writeAssemblyStep`（`ext !== 'step'` 直接 return null），所以 CLI 的 `group → stl/3mf` 同样不可用。

### 3.3 "单个很快、4 个卡死"与"只导首件"的重新核对

- **"`cad.exportStl(compound)` 只导首件"复现不出来**：
  - 现行几何 compound 的 Shape 自带整个复合体的三角载荷（探针：`g` 有 48 顶点/24 三角形 = 两成员之和，`exportStl(g)` 1284 B 含 24 面，`brepSolids` 键 `['g']`），不存在"只取第一个成员"的分支。
  - 结构 compound 现行行为是**直接抛错**，不是导首件。
  - `git log --all -S "children" -- '*export-stl*'`、`git log --all -G "resolveCompoundMember|children\[0\]" -- '*export-stl*'` 均无命中：export-stl 历史上从未有过取首成员的实现。
  - 推论：`model3/discs_recon/doc/APPROACH.md:43`（及 `:102`、`_tmp_export4.ps1` 头部、`_tmp_gen_discs2.py:196`）的"只导首件"应是当时对一次失败/中断/未完成输出的误判记录。**修复落地时应同步更正项目文档**（改为"当前 `cad.exportStl(compound)` 不支持结构 group/assembly（抛 `E_EXPORT_STL_NO_MESH`）；几何 compound 可整组导出；修复后见 §3.4"）。

- **"4 个卡死"的体量机制（源码 + 算术确证；卡死本身为推断）**：
  - `asciiStl`（`api/export-stl.ts:84-107`）实现：`const out: string[] = ['solid '+name]`，每个三角形 push `facet normal`、`outer loop`、3 个 `vertex`、`endloop`、`endfacet` 共 **7 行**（内层 `for (const v of [ia,ib,ic])` 还每面创建一个临时数组），最后 `out.join('\n')` 得到整份文本。
  - 磁盘实测各盘 ASCII STL 面数：`C_00` 453,406、`C_10` 453,508、`C_01` 453,544、`C_11` 453,428 → 合计 **1,813,886 面**；单文件约 145 MB（145,834,073 / 145,132,846 / 145,010,205 / 144,236,728 字节），四份合计约 580 MB。
  - 因而一次导出四盘（如 `cad.exportStl(all,{ascii:true})`，几何 compound 的 mesh 含全部四盘）：`7×1,813,886+2 = 12,697,204` 行 → 约 **1,270 万条字符串驻留在数组里再 join 成约 580 MB 的单字符串**；宿主 `writeFileSync(path, str)` 还需再分配约 580 MB 的 UTF-8 编码缓冲。单盘只是 317 万行 / 145 MB，量级上"单个能忍、四个像卡死"。
  - **对照：二进制 STL** 大小 = `84 + 50×1,813,886 = 90,694,384 B ≈ 86.5 MiB`，无字符串数组、无 join；`buildStlBufferFromMesh` 直接写 DataView。四盘用二进制比 ASCII 小约 6.4 倍。**建议：大模型 / 多 NURBS 面模型一律用默认二进制 STL；ASCII 仅在需要文本比对/导入器只吃 ASCII 时使用。**
  - 必须如实说明：没有抓到"4 个一起导出"当时的耗时/内存日志；逐盘导出的 `discs_export4` 实跑是成功的（`failedAt` undefined，四文件均写出，尽管同进程内 4 个 ~145 MB 字符串也同时存活过）。所以"卡死"归因于 ASCII 构建的内存/GC 尖峰是**机制自洽的推断**；修复把机制的两个放大器都处理掉（见 §3.4 的 ASCII 分块构建）。

### 3.4 修复方案

#### P0-1 `cad.exportStl` 支持结构 compound（对齐设计文档"STL 展平烘焙"）

**目标语义**：`cad.exportStl(group | assembly)` 把成员树递归展平为一份三角形集合（成员顺序保持），每个叶子的世界变换 = 祖先链 `transform` 复合 ∘ 自身 `transform`，烘焙进顶点坐标；二进制输出单个 STL 文件；ASCII 输出单个 `solid <name>` 块。STL 格式无名字/颜色/层级载体，成员名、`memberColors`、`materialGroups` 不写出（与格式一致，不做伪支持）。

**实现落点**：

1. **抽共享展平工具**（单一真源，避免脚本面与库面漂移）。把 `export-model.ts:465-505` STL 分支里的 flatten/合并抽成导出函数，例如：

   ```ts
   // brep/export/export-model.ts（或新内部件 brep/export/flatten.ts）
   export interface FlatMesh { positions: Float32Array; indices: Uint32Array }
   /** ExportEntry 树 → 世界空间烘焙后的 mesh 列表（叶序保持；不改入参）。 */
   export function flattenExportMeshEntries(entries: ExportEntry[]): FlatMesh[]
   export function mergeFlatMeshes(parts: FlatMesh[]): FlatMesh
   ```

   `exportModelSync('stl')` 改为调用它们（单位缩放保持在库面分支内：先世界烘焙再 `scalePositions`，与现顺序一致）。`composeMatrix12`/`bakeMatrix12ToPositions`/`transformToMatrix12` 均已在 `brep/export/stl.ts`、`brep/export/transform12.ts` 导出且**纯数据**。

2. **`api/export-stl.ts`**：
   - 签名放宽为 `shape: Shape | CompoundShape`，JSDoc 补"可为 `cad.group`/`cad.assembly` 结构 compound，按展平烘焙导出"；`api.d.ts` 同步。
   - 新增成员树 → `ExportEntry` 的映射：复用 `exportTreeOf(shape)`（`api/internal/export-members.ts`，仅依赖 `shape.ts`/`runtime-state`/pmi，无内核），每个节点取**自身** mesh：`positions`/`indices` 均存在才给 `mesh`；**不做内核兜底三角化**（保持 `exportStl` 中立 op 契约：不触内核、不二次三角化；`export3mf.ts:71-91` 的 `solidToShape` 兜底不能照抄）。
   - **非 compound 入参保持现有代码路径原样**（`meshOf` → `asciiStl`/`buildStlBufferFromMesh`），保证既有字节级相等测试零风险。
   - compound 分支：`exportTreeOf` → 映射 → `flattenExportMeshEntries` → 若 `parts.length===0` 抛 `E_EXPORT_STL_EMPTY`；`mergeFlatMeshes` → 得到单一 `{positions, indices}`；二进制 `buildStlBufferFromMesh(pos, idx, name)`；ASCII `asciiStl(pos, idx, name)`（此时世界变换已烘焙，不再传 `transform`，避免重复烘焙）。
   - **错误语义**（不静默）：
     - 结构 compound 的某个**叶**既无 `positions/indices`：抛 `E_EXPORT_STL_NO_MESH`，消息带上成员路径（如 `member[1].children[0]`），便于定位；
     - 叶有 mesh 但 0 三角形（如 `halfSpace` 无界体）：跳过该叶；**全体**（含空 compound `children:[]`）无可导出三角形时抛 `E_EXPORT_STL_EMPTY`——对齐 `export3mf.ts:19-22,126-128` 的"成员级跳过、全体为空显式报错"口径；
     - 单件 Shape（非 compound）行为不变：空三角仍直接 `E_EXPORT_STL_EMPTY`。
   - 混合形态自然覆盖：group 内可含几何 compound（它 `kind==='solid'` 且带合并 mesh，被当作一个叶子整体参与烘焙）；group 内可含嵌套 group；`assembly` 求解后的 `transform` 一并烘焙。**结构 compound 不能放进 `cad.compound({members})`**（`compound-geom.ts:95-102` 判非全 BREP 抛 `E_BREP_UNSUPPORTED`），这是另一方向的限制，本次不改。
   - 宿主门 `hostGate('exportStl',['node'])` 仍在函数第一行（早于任何载荷读取），现有 getter 陷阱测试继续成立（陷阱对象即使外层包成 group，门也应先拦截——补一条测试）。

#### P0-2 `asciiStl` 分块构建（消灭 1,270 万条字符串数组）

保持输出**逐字节不变**（现有 `export-stl-brep.test.ts` 的 ASCII/binary 同序、字节断言可作金标准），只改内存形态：

```ts
function asciiStl(positions, indices, name, transform?): string {
  const pos = transform ? bakeMatrix12ToPositions(positions, transform) : positions
  const chunks: string[] = []
  let buf: string[] = [`solid ${name}`]
  const FLUSH_LINES = 8192                       // 约 1170 个三角形一组
  const emit = (s: string) => { buf.push(s); if (buf.length >= FLUSH_LINES) { chunks.push(buf.join('\n')); buf = [] } }
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i]!, ib = indices[i+1]!, ic = indices[i+2]!
    const [nx, ny, nz] = facetNormal(pos, ia, ib, ic)
    emit(`  facet normal ${nx} ${ny} ${nz}`); emit('    outer loop')
    emit(`      vertex ${pos[ia*3]} ${pos[ia*3+1]} ${pos[ia*3+2]}`)
    emit(`      vertex ${pos[ib*3]} ${pos[ib*3+1]} ${pos[ib*3+2]}`)
    emit(`      vertex ${pos[ic*3]} ${pos[ic*3+1]} ${pos[ic*3+2]}`)
    emit('    endloop'); emit('  endfacet')
  }
  emit(`endsolid ${name}`)
  chunks.push(buf.join('\n'))
  return chunks.join('\n')
}
```

要点：数组驻留从 O(三角形数×7) 降到 O(FLUSH_LINES)；临时 `[ia,ib,ic]` 数组消除；字符串仍为 ~580 MB 单输出（op 返回类型是 `string`，这是契约，不在本次改成流式/分片返回——那要动脚本面返回类型与宿主写入协议，属于更大的设计）。可附带做一次小基准记录单盘 ASCII 构建耗时/峰值 RSS 作为说明，不设时间型 CI 门禁（防抖动）。

> 备注：`writeFileSync(path, str)` 的 UTF-8 编码副本 (≈580 MB) 在宿主侧（如 `model3/discs_recon/scripts/fai_run.mjs#saveNamedOutput`），不属于 core 能改的范围；文档里注明"大件用二进制 STL"，需要 ASCII 且超大时由宿主考虑流式写（后续宿主议题）。

#### P1-1 `cad.exportStep` 嵌套 compound 静默丢子树

- 现状见 §3.2 实测。修法：`exportStepInternal`（`export-step.ts:118-147`）改用 `exportTreeOf(shape)` 递归展开叶子（或让 `exportMembersOf` 内部递归并保留 name/color 继承规则：内层 behavior 的 `memberNames[i]`/`memberColors` 优先，其次 `nameOf(child)`）。保持现有平铺多 PRODUCT 输出形态（不改变 `exportModelSync` 的 STEP 树通道语义，避免牵动 XCAF 装配写出），只保证**成员不漏**。
- 测试：上面嵌套探针场景 → `members` 应包含 3 个叶（inner 的 a、b 与顶层 a）或按命名规则去重后的完整叶表；颜色/名取各自 level 的 behavior。

#### P1-2 宿主 CLI `writeOutput` 支持结构 compound

- `cli.ts:1422-1456` 的 `writeOutput` 在 `!('positions' in shape)` 时不再一律报错：对结构 compound 构造 `ExportEntry` 树（复用 `exportTreeOf`；叶给 `mesh`——STL/3MF 语义；step 仍优先 `writeAssemblyStep`/solid 句柄），交 `exportModelSync(entries, fmt)`。STL 走同一套展平烘焙即可直接可用；3MF 同理。错误保留"成员全不可导出"时的明确失败。与 P0 同一套 `flattenExportMeshEntries`，不另写展平逻辑。

#### P2 文档/杂项

- 更正 `model3/discs_recon/doc/APPROACH.md:43,102` 的"只导首件"表述与 `_tmp_export4.ps1`/`_tmp_gen_discs2.py` 注释（或至少在复现步骤里注明现行正确行为）。
- `api/compound-geom.ts` 死代码/注释不一致（§3.1 末）单独开项。
- `doc-sync`：`api/export-stl.ts`、`api/profile.ts` 的 JSDoc/签名变更后跑仓内文档同步与 `api.d.ts` 更新（以 `git status` 确认生成物）。

### 3.5 测试清单（P0）

新增 `test/api/export-stl-compound.test.ts`（或扩展 `test/api/export-stl-brep.test.ts`）：

1. `group([a,b])` 二进制 STL：`bytes.length === 84 + 50×(tri(a)+tri(b))`；读出顶点 bbox 覆盖两件；三角形集合等于 `exportModelSync([{mesh:a},{mesh:b}],'stl')` 的世界烘焙结果。
2. `assembly`（含约束/位姿或带 `transform` 的成员）：非单位 transform 成员坐标确有位移；父+子两级 transform 用 `composeMatrix12` 复合正确（构造嵌套 group 两个不同 translate）。
3. 嵌套 group：叶总数 = 递归和，顺序 = 先序遍历；空子组不贡献三角形。
4. 几何 compound 回归：`cad.compound({members:[a,b]})` 结果与修复前一致（全成员）。
5. 混合：group 内成员既有普通 solid 又有几何 compound。
6. ASCII：单 `solid <name>` 块、面序与二进制一致、`endsolid` 结尾；对小型 mesh 与重建前的字符串输出做逐字节金标准（可先在单测内内联期望文本）。
7. 错误：空 group → `E_EXPORT_STL_EMPTY`；叶无 mesh → `E_EXPORT_STL_NO_MESH` 含成员路径；group 只含 `halfSpace` → `E_EXPORT_STL_EMPTY`。
8. 宿主门：browser/weapp/未声明宿主传 trap 载荷的 group，报 `E_HOST_UNSUPPORTED` 且未读载荷（门在载荷之前）。
9. 性能冒烟（非 CI 门禁）：4 盘同尺寸合成网格（或单盘真实 `C_00` 面数）测 ASCII 构建前后耗时/峰值，只记录数字到方案/PR 描述。

---

## §4 建议实施顺序与待拍板点

**顺序**（每步独立提交，便于二分与回滚；本次都还没动代码）：

1. `profile` 收敛到精确抬升（§2.4 方案 B）+ 测试与钉子更新（`fai-namespace` 圆柱面数）。
2. `exportStl` 结构 compound 展平烘焙 + `asciiStl` 分块（§3.4 P0-1/P0-2，抽共享 flatten）+ 测试。
3. `exportStep` 嵌套遗漏（P1-1）、CLI `writeOutput`（P1-2）视评审意见合并或分次。
4. 文档更正与 doc-sync。

**待你拍板的决策点**：

| # | 问题 | 建议 |
|---|---|---|
| D1 | profile 用方案 B（下沉共享 `buildShapeFromBlueprints`，删私有 `blueprintToWire`）还是先落 A（只换函数体）？ | B（一步到位、根除双实现漂移）；若想最小 diff 可 A→B 两步 |
| D2 | 接受"整圆由两段半圆弧变单条闭合圆边"带来的拓扑数量变化（每孔圆柱面 2→1，需改 `fai-namespace.test.ts` 钉子）？ | 接受，与 `sketchOnPlane` 统一；这是更正确的拓扑 |
| D3 | compound 的 ASCII STL 是单个合并 `solid` 块，还是每成员一个 `solid` 块串接？ | 单块（与二进制/设计文档"展平"一致；多块是拼接文件的做法，留给调用方） |
| D4 | compound 中 0 三角形叶子（halfSpace）是跳过还是报错？ | 跳过该叶、全体为空才 `E_EXPORT_STL_EMPTY`（对齐 3MF 口径） |
| D5 | 是否把 P1（exportStep 嵌套 / CLI writeOutput）并入本批？ | P0 先行；P1 紧随独立提交，避免一次改动面过大 |
| D6 | `ProfileSplineSeg` 是否加前置结构校验（Σmults 等）？ | 建议做，但可作独立小项，不阻塞主修复 |

---

## §5 证据附录（本次只读核查记录）

- 源码：以上各行号均对应基线 `824d6c2e`（`git status --short` 为空）。
- 探针 1（样条边类型）：同一份多段三次 B 样条闭合轮廓分别喂 `cad.profile` 与 `cad.sketchOnPlane`，读 face 句柄 `getSubShapes('edge')` + `curveType`：`profile → edges=32 {line:32}`，`sketchOnPlane → edges=1 {bspline:1}`，两者 `failedAt` 均无。
- 探针 2（compound 导出矩阵，dist 直接执行）：
  - `geom-compound-stl`：`g` = `solid(verts=48, tris=24)`；`exportStl(g)` = 1284 B；`exportStep(g)` = 30305 字符；`export3mf(g)` = 1244 B；`brepSolids` 键 `["g"]`。
  - `group-stl`：`failedAt.callee="exportStl"`，`E_EXPORT_STL_NO_MESH`；`g` = `compound(children=2)`。
  - `group-step-3mf`：`exportStep(g)` = 30277 字符；`brepSolids` 键 `["a","b"]`。
  - `group-3mf`：`export3mf(g)` = 1204 B。
  - `assembly-stl`：同 `E_EXPORT_STL_NO_MESH`。
  - `nested-group-stepInfo2`：`outer = group([group([a,b]), a])` → `exportStepInfo(outer).members = ["a"]`，`bytes=15347`；`export3mf(outer)` = 1240 B。
- 磁盘实测（`model3/discs_recon/out/nurbs/`）：四个 ASCII STL 的 `facet normal` 行数分别 453,406 / 453,508 / 453,544 / 453,428；文件大小 145,834,073 / 145,132,846 / 145,010,205 / 144,236,728 字节。`rebuilt.stl` 405,841,897 字节、`rebuilt.step` 122,784,573 字节（历史产物，仅作体量参照）。
- 探针脚本为本次一次性产物，已清理，不留在仓库。
