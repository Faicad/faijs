# STEP 逆向建模暴露的 faijs 问题与改善计划

> 2026-12-16｜状态：已实施（2.1–2.6 已完成并回归；2.7 搁置）
> 相关：
> `../faijs-step/bench/faijs/01_066c381c7c`
> 至
> `05_28017b195b`
> 、
> `packages/core/src/api/profile.ts`
> 、
> `packages/core/src/geometry2d/adapt.ts`
> 、
> `packages/core/src/api/brep-operations/topologyFns.ts`
> 、
> `packages/core/src/api/boolean.ts`
> 、
> `packages/core/src/api/boolean-op/index.ts`
> 、
> `packages/core/src/api/feature-repair.ts`
> 、
> `packages/core/src/lang/metadata-extractor.ts`
> 、
> `packages/core/src/cad-runtime/runtime.ts`

## §0 用户原话

> 好的。那么这次逆向建模过程中，有踩什么坑吗？faijs 有什么需要改进的地方吗？
> 好的，根据你发现的这些问题，写一份 faijs 改善计划文档。把你碰到的具体问题，具体场景，建议的解决方案都写出来。

## §1 背景与范围

`../faijs-step/bench/` 的 01–05 五个 STEP 文件已完成 faijs 参数化重建，五份 `compare_report.json` 均为 `EQUIVALENT`。在阅读 3D B-Rep、编写 `.fai.js`、执行检查与导出、比较重建 STEP 的过程中，暴露出若干 “不报错但结果错”“结果对但难写难查”“能力已有但不可见” 的问题。本方案只处理逆向建模和脚本创作侧的问题，不改变内核、不改变 2026-12-04 已确定的 “裸数字一律警告、不报错” 口径，也不以本方案替代 STEP 语义识别流程本身。

问题分为三类：P0 为静默产生错误几何或错误诊断掩盖真实问题；P1 为高频、显著增加脚本编写成本或结果质量成本；P2 为文档、报错提示和创作体验改进。验收场景统一复用 `../faijs-step/bench/faijs/` 的 01–05 产物，新增单测落在 `packages/core/test/` 对应测试文件。

## §2 问题与改善方案

### 2.1 P0：开放轮廓被静默接受并继续构面 / 挤出

**现象**：`cad.profile({ contours: [{ segments: [...] }] })` 的线段链缺少最后一条回到起点的边时，`profile`、`extrude` 均不报错，后续仍能产出实体，但出现缺面、体积偏小等错误；本轮编写 04 框形轮廓时即漏写回边，挤出后面数与体积均与 STEP 原体不符，补上闭合边后才恢复。

**具体场景**：轮廓由 `N` 条边描述多边形，`segments` 只写了 `N-1` 条，首尾点不重合。`api/profile.ts` 的 `assertProfileParams` 只校验 `segments` 非空，`geometry2d/adapt.ts` 把各段转成曲线后由 `blueprintToWire` 直接 `makeWire(edges)`，没有校验相邻端点重合和末点回到起点。实测开放三边 U 形轮廓经 `cad.profile` 构面再 `cad.extrude` 得到体积 `388.888… mm³`、5 面、质心偏移的非法实体，全程无错误。

**上次修复为何没有覆盖**：`a97a9afc`（2026-12-15，`fix(brep): reject open pocket/boss profiles at the door`）只在 `packages/core/src/api/brep-operations/compoundFns.ts` 的 `profileToFace` 中增加了 `kernel.curveIsClosed(wire)` 前门校验。该函数只被 `cad.pocket` / `cad.boss` 调用，保护的是「已有 wire 传给 pocket/boss」这条路径；`cad.profile` 走的是 `api/profile.ts#buildProfileShape` 直接 `kernel.makeFace`，不经过 `profileToFace`，因此同一类输入在另一个入口仍然静默成功。当前全仓只有 `compoundFns.ts`、`wire-from-edges.ts`、`brep-topology.ts#wireLoop` 三处调用 `curveIsClosed`。

**同类入口现状盘点**：



| 入口                                                                                                                       | 当前状态         | 说明                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `cad.pocket` / `cad.boss`                                                                                                | 已拦住          | `a97a9afc` 的 `profileToFace` 用 `E_PROFILE_OPEN` 拒绝开口 wire                                                         |
| `cad.wireFromEdges({closed:true})`                                                                                       | 已拦住          | 显式选项才校验，默认 `closed:false` 允许开链（扫掠脊柱合法）                                                                            |
| `cad.sketch` / `cad.createSketch`（face 模式）                                                                               | 已拦住          | 草图提取只收闭合环，未闭合抛 `E_SKETCHC_NO_CONTOUR`；`as:'wire'` 允许开链                                                            |
| `cad.sectionByPlane(..., {as:'faces'})`                                                                                  | 已拦住          | `chainLoops` 显式报 `E_SECTION_FACE_FAILED: section edge chain is open`                                              |
| `cad.profile({as:'face'})`                                                                                               | 漏网（本次 04）    | `api/profile.ts` 直接 `makeFace`，无闭合校验                                                                              |
| `cad.sketchOnPlane({as:'face'})`                                                                                         | 漏网（实测复现）     | `api/sketch-on-plane.ts#buildShapeFromBlueprints` 直接 `makeFace`，同一开放 U 形得到 `388.888… mm³`                         |
| `cad.sketchOnFace({as:'face'})`                                                                                          | 漏网（实测复现）     | `api/sketch-on-face.ts#buildPlanarFaceOnHost` 直接 `makeFace`，同一输入挤出体积错误                                            |
| `cad.sketchOnSurface({as:'face'})`                                                                                       | 漏网（实测复现）     | `api/sketch-on-surface.ts#buildOnFace` 直接 `makeFace`，同一输入挤出 `38.888… mm³`                                         |
| `cad.punchHole`                                                                                                          | 漏网（实测复现）     | `api/punch-hole.ts#buildPolygon3d` 采样后由 `mouthEdges` 用取模下标隐式收口，缺失回边会变成首尾直连弦；实测箱体得到 `3725 mm³`/46 面而非预期 `3500 mm³` |
| `cad.faceFromWire`                                                                                                       | 漏网（实测复现）     | `api/face-from-wire.ts` 直接 `makeFace`，注释写「内核会报错」但实测开放 wire 被接受并产出非法面                                              |
| `cad.faceOnSurface`                                                                                                      | 漏网           | `api/surface-face/index.ts` 文档要求闭合 wire，代码未调 `curveIsClosed`                                                      |
| `cad.nonPlanarFace`                                                                                                      | 漏网           | 同文件文档要求闭合 wire，代码未调 `curveIsClosed`                                                                               |
| 库面 `brep-topology.face()`                                                                                                | 漏网           | `api/brep-topology.ts` 直接 `makeFace`，只在 `wireLoop` 里校验                                                            |
| `cad.profile({as:'wire'})` / `sketchOnPlane({as:'wire'})` / `sketchOnFace({as:'wire'})` / `sketchOnSurface({as:'wire'})` | 有意放行         | 1D 脊柱 / 路径允许开链；仅在转 face / 实体时必须收紧                                                                                 |
| `cad.sweep` 开口截面 wire                                                                                                    | 有意放行（契约测试锁定） | `packages/core/test/api/sweep-loft.test.ts` 明确钉住开口截面被隐式闭合的行为，不能顺手改成报错                                             |
| `cad.profileFromRings`                                                                                                   | 安全           | `toSegments` 用 `(i+1) % n` 生成闭合段；内部直调 `buildProfileShape`                                                         |

**建议方案**：



* 抽一个统一的闭合性守卫（如 `assertClosedProfileWire(kernel, wire, { op, contourIndex })`）并让所有「轮廓转面」入口共用：`profile`（face 分支）、`sketchOnPlane`（face 分支）、`sketchOnFace`（face 分支）、`sketchOnSurface`（face 分支）、`punchHole`、`faceFromWire`、`faceOnSurface`、`nonPlanarFace`、库面 `brep-topology.face()`；`as:'wire'` 与 `sweep` 的既有开链行为不动。

* 对段环 / Blueprint 输入，在 `buildProfileShape`、`buildShapeFromBlueprints`、`buildPlanarFaceOnHost`、`buildOnFace`、`placeContoursOnFace`、`punchHole` 入口先按 2D 曲线端点校验闭合性：圆弧端点从 `cx/cy/radius/startAngle/endAngle/ccw` 解析（不信任可选的 `x1/y1/x2/y2`），相邻段终点与下段起点、末段终点与首段起点在容差内必须相等。

* 对已有 wire 输入（`faceFromWire` / `faceOnSurface` / `nonPlanarFace` / `pocket` / `boss`），统一在 `makeFace` 前调用 `kernel.curveIsClosed`；错误码沿用 `E_PROFILE_OPEN`，消息包含入口名、轮廓下标、断点坐标和建议修法。

* `cad.profile` 新增 `close?: boolean`：默认 `false`（严格报错）；`true` 时仅在断点之间补一条直线边，并在结果 `infos` 中记录 `I_PROFILE_AUTO_CLOSED` 与补边坐标。不要把自动补边设为默认，避免掩盖顶点计算错误。

* 对已有 FCBL / 仓库样例先跑全量检查，若存在依赖开放链的历史脚本，逐条迁到显式 `close: true` 或补齐回边，再启用严格默认；同时修正 `sketch-on-plane.ts`、`face-from-wire.ts` 里「内核会报错 /organiseBlueprints 会处理开放链」的过时注释。

**验收**：新增测试覆盖开放三边 U 形在 `profile`、`sketchOnPlane`、`sketchOnFace`、`sketchOnSurface`、`punchHole`、`faceFromWire`、`faceOnSurface`、`nonPlanarFace` 均报 `E_PROFILE_OPEN`（或按入口约定的一致错误码）；圆弧 - 直线混合轮廓漏边同样拒绝；`close: true` 自动补边后体积等于手动补边版本；闭合轮廓和孔环行为不变；`pocket`/`boss`、草图 face 模式、`sweep` 开口截面既有测试保持通过；01–05 产物重新运行均无新增错误。

### 2.2 P0：角度表达式缺少弧度量纲传播，`Math.atan2` 直接传给 `rotate` 静默错 57.3 倍

**现象**：把 `Math.atan2(dy, dz)` 的返回值直接作为 `cad.rotate` 的角度参数时，脚本不告警、不报错，旋转角度按 “度” 解释，实际只转了弧度数值对应的极小角度。05 的斜孔初次重建时斜孔轴变成 `[0, 0.0076, 0.99997]`，体积差 `21.01 mm³`，改为 `* 180 / Math.PI` 后比较恢复 `EQUIVALENT`。

**具体场景**：05 斜孔轴线方向为 `(0, 0.422537706406, 0.906345346248)`，倾角约 `24.9949°`。脚本初版写成 `cad.rotate(hole, -Math.atan2(0.422537706406, 0.906345346248), { axis: [1, 0, 0], at: ... })`。`metadata-extractor.ts` 已能把字面量裸数字和 `toRadians(...)` 识别为量纲问题（后者已有 `RADIAN_VALUE` 拦截），但 `inferDim` 的 `CallExpression` 分支只认 `toDegrees`/`toRadians`，没有把返回弧度的 `Math.atan2` 等 Math 函数归入 `RADIAN_VALUE`；`topologyFns.ts` 的 `rotateBrep` 直接执行 `Number(angle) * Math.PI / 180`，因此静默把弧度当度。这条不是已有守卫回退，而是静态量纲推导的覆盖缺口，与轮廓闭合是两个独立入口。

**建议方案**：



* 在 `metadata-extractor.ts` 的表达式量纲推导中增加内置 Math 函数返回量纲表：`Math.atan2`、`Math.atan`、`Math.asin`、`Math.acos` 返回 `RADIAN_VALUE`；`Math.sin/cos/tan` 的入参按角度槽处理（要求度或显式 `* RADIAN`，不得裸传弧度表达式）；对乘除 `Math.PI` 和常数 `180` 的简单链式表达式按量纲代数推导为裸数或弧度，能识别 `Math.atan2(...) * 180 / Math.PI` 为已换算的度数值。

* 将 `RADIAN_VALUE` 直接传入角度槽的行为统一为 `E_DIM_MISMATCH`，报错文案给出两种改法：`Math.atan2(...) * RADIAN` 或 `Math.atan2(...) * 180 / Math.PI`，与现有 `toRadians(...)` 诊断一致。

* 在 `rotate`、`profile` 圆弧角等角度槽入口保留运行时兜底：变量值静态不可知时维持现状不猜测；如检测到弧度绝对值小于 `2π` 且非显式量纲的值，只能产生一次性提示 `I_ANGLE_MAYBE_RADIANS`，不阻断执行，避免破坏既有脚本。

* 补充独立的重建配方文档：STEP 斜孔 / 斜面角度从几何方向向量计算时，统一使用 `* RADIAN` 或先换算为度并带 `* DEGREE`。

**验收**：新增静态检查单测，`cad.rotate(s, Math.atan2(1, 2), ...)` 报 `E_DIM_MISMATCH` 且文案含 `RADIAN`；`Math.atan2(1, 2) * RADIAN` 与 `Math.atan2(1, 2) * 180 / Math.PI * DEGREE` 通过检查；`cad.rotate(s, 30 * DEGREE, ...)` 与既有常量行为不变；05 脚本重跑比较仍为 `EQUIVALENT`。

### 2.3 P1：圆弧构造接口只支持 “圆心 + 起止角 + ccw”，STEP 圆弧转写容易把短弧写成优弧

**现象**：STEP B-Rep 圆弧的参数系（圆心、轴、参考方向、参数区间）与 faijs 2D profile 局部坐标系的 0° 方向和旋向可能不一致，直接抄 STEP 的起止参数进 `cad.profile` 容易把 90° 短弧写成 270° 优弧，或把整段轮廓方向写反；03 的内圆角初版就写成了错误角度范围，最终写成 `startAngle:180°, endAngle:90°, ccw:false` 才得到正确的 90° 顺时针短弧。

**为什么容易错**：当前 `profile` 只接受 `{ kind:'arc', cx, cy, radius, startAngle, endAngle, ccw }` 这一种写法，角度以度计、`ccw:true` 表示角度递增，扫角按 `while` 归一到 `(0, 360°]`。以 03 的圆心 `(1.5, -1.5)`、半径 `0.5` 为例：写 `startAngle:180°, endAngle:90°, ccw:false` 时扫角为 `|180-90| = 90°` 短弧；若 `ccw:true`，同样两个角度会被归一到 `270°`，变成优弧。STEP 的 `circle` 用自身的 `axis` 和参考方向定义参数递增方向，而 faijs 的 `XZ` 局部坐标系是 `xDir=+X、yDir=+Z`（对应法向 `-Y`）；当 STEP 圆轴为 `+Y` 或参考方向不是局部 +X 时，角度需要旋转或取反，不能直接照抄。另外 `ProfileArcSeg` 类型里声明了 `x1/y1/x2/y2`，但 `adapt.ts` 明确忽略它们、始终由圆心和角度重算端点，容易给人 “可以直接给端点” 的错觉。

**具体场景**：05 在 XZ 平面重建钥匙形槽、03 的圆角过渡、04 的工艺孔圆弧都需要把 B-Rep `circle/ellipse` 边转成 faijs 圆弧段；当前每段都要先核对轴方向和参考方向，再心算起止角并选择 `ccw`。

**建议方案**：

**命名约定**：所有圆弧段统一用 `kind` 判别，采用全小写 camelCase、按 “定义这段圆弧所需的关键输入” 命名、以 `Arc` 结尾（历史 `arc` 除外）；不使用 `arc3p` 类缩写，不在同一个 `kind` 下靠字段有无猜构造方式。字段名沿用 point 的 `x1/y1/x2/y2`、圆弧点 `xm/ym`、切向 `tx/ty`；起终点顺序就是轮廓前进方向；角度字段沿用 faijs 全局 “度” 语义，扫角字段用有符号角度（正为逆时针、负为顺时针）。



| `kind`              | 构造方式                       | 必填字段                                   | 语义与校验                                                                                                                 |
| ------------------- | -------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `threePointArc`     | 起点 + 弧上点 + 终点              | `x1,y1,xm,ym,x2,y2`                    | 三点不重合、不共线；`xm,ym` 为弧上任意一点（STEP 转写取参数区间中点即可）；内部映射 `makeArc2dThreePoints`                                               |
| `centerStartEndArc` | 圆心 + 起点 + 终点 + 方向          | `cx,cy,x1,y1,x2,y2,direction`          | `direction: 'short' \| 'long' \| 'ccw' \| 'cw'`；起点 / 终点到圆心等距；起终点为直径时 `short`/`long` 有歧义须报错，改给 `ccw`/`cw`              |
| `centerAngleArc`    | 圆心 + 半径 + 起始角 + 终止角 + 旋向   | `cx,cy,radius,startAngle,endAngle,ccw` | 旧 `arc` 的正式替代名；扫角归一与整圆规则沿用现有实现                                                                                        |
| `centerSweepArc`    | 圆心 + 半径 + 起始角 + 有符号扫角      | `cx,cy,radius,startAngle,sweepAngle`   | `sweepAngle > 0` 逆时针、`< 0` 顺时针；`0 < \|sweepAngle\| ≤ 360`；对齐 CadQuery `CenterArc` / Fusion `addByCenterStartSweep` 语义 |
| `radiusArc`         | 起点 + 终点 + 半径 + 侧别 + 短 / 长弧 | `x1,y1,x2,y2,radius,side,span`         | `side: 'left' \| 'right'` 以有向弦 `P1→P2` 的左 / 右法向定圆心侧；`span: 'short' \| 'long'` 缺省 `short`；弦长超过 `2*radius` 报错           |
| `sagittaArc`        | 起点 + 终点 + 有符号拱高            | `x1,y1,x2,y2,sagitta`                  | `sagitta` 沿有向弦左法向为正、右为负，`0` 非法；由弦长和拱高反解圆心半径，对齐 CadQuery `sagittaArc` / build123d `SagittaArc`                         |
| `tangentArc`        | 起点 + 起点切向 + 终点             | `x1,y1,tx,ty,x2,y2`                    | `(tx,ty)` 非零且为起点切向；终点不得落在起点切线上（三点共线无法成圆），否则报退化；对齐 CadQuery `tangentArc` / build123d `TangentArc`                      |
| `tangentRadiusArc`  | 起点 + 起点切向 + 半径 + 有符号扫角     | `x1,y1,tx,ty,radius,sweepAngle`        | 对应 build123d `JernArc` 的构造方式，按本约定改名为按输入命名；`sweepAngle` 正负定方向，`radius > 0`                                             |



* 现有 `kind:'arc'` 标注 `@deprecated`，仅作为 `centerAngleArc` 的兼容别名保留，不在 JSDoc、新文档、新示例中出现或推荐；运行时入口立即归一为 `centerAngleArc`，下游几何代码只有一套实现。旧 `arc` 上可选的 `x1/y1/x2/y2` 继续只做一致性校验，若与圆心 / 角度重算端点不符报 `E_PROFILE_ARC_INCONSISTENT`，不再静默忽略；静态检查可按文件汇总一条弃用提示 `W_PROFILE_SEG_DEPRECATED_ARC`，不阻断旧脚本运行。

* 每种 `kind` 只接受自己的字段集合：出现不属于该 `kind` 的字段或缺少必填字段时，报 `E_PROFILE_SEG_FIELD` 并列出该 `kind` 的合法字段；未知 `kind` 报 `E_PROFILE_SEG_UNKNOWN_KIND`。

* 所有圆弧在 `assertProfileParams` 阶段做退化 / 歧义校验（半径非正、三点共线、起终点与圆心不共圆 / 不共径、扫角为零或超过 360°、切向为零或与弦共线、圆弧方向选项矛盾等），避免进入内核后出现退化边或网格化异常。

* 在 STEP 逆向 Skill 文档中写明 XZ 局部坐标系与 STEP `circle` 轴 / 参考方向的换算步骤，并规定优先用 `threePointArc` 转写；原生构造圆角、给定圆心起终点或已知半径 / 拱高 / 切向时分别选用对应 `kind`，不再用旧 `arc` 或角度心算硬凑。

**验收**：新增单测覆盖上表八种 `kind` 与旧 `arc` 兼容别名，每种至少一个精确面积 / 边长断言；同一段 03 内圆角用 `threePointArc` 与 `centerAngleArc` 的 `180°→90°, ccw:false` 得到相同面；各 `kind` 混入非法字段、缺字段、未知 `kind` 分别报 `E_PROFILE_SEG_FIELD` / `E_PROFILE_SEG_UNKNOWN_KIND`；旧 `arc` 只发一条弃用汇总且几何不变；圆形退化输入（共线三点、零半径、零切向、弦长 > 2r 等）全部在参数校验阶段报错；03/05 现有产物不改结果。后续若补充其他圆弧类型，必须先按同一命名约定定义新的 `kind`，不在已有 `kind` 上加可选字段扩展语义。

### 2.4 P1：布尔结果的共面冗余细分面清理能力已有，但默认关闭且脚本面发现性不足

**现象**：几何等价的布尔重建体，面数仍明显多于原 STEP：05 原体 `f=65,e=198,v=132`，重建 `f=98,e=266,v=166`；04 原体 `f=68`，重建 `f=84`；面数差来自布尔切除 / 相交后留下的共面分割面。本轮脚本初版没有使用清理能力，原因是默认关闭、报错 / 提示中没有出现相关建议、Skill 文档未给出重建工作流写法。

**具体场景**：05 依次布尔切除钥匙槽、竖孔、斜孔、侧面圆柱槽与底部孔后，一个平面被切成多块共面面片；`compare_report.json` 的 bbox、volume、COM、布尔差都已通过，但拓扑面数比原 STEP 多 33 面。现有代码中 `BooleanOptions.unify?: boolean`（`api/boolean-op/index.ts`）和 `boolean.ts` 的 `extractOptions`/`applyUnify` 已支持在 `union/subtract/intersect` 末尾传选项并调用 `unifySameDomain`，`api/feature-repair.ts` 也已导出独立的 `cad.unifySameDomain(shape)`；只是默认 `unify:false`，且 `union/subtract/intersect/boolean` 的 JSDoc 和 STEP 逆向文档都没有写明该用法及其会丢失面演化 /roleTable 的代价。

**建议方案**：



* 不改变默认值：`unify` 继续默认 `false`，保留依赖面演化、roleTable 和命名传播的建模场景。把 `unify` 的适用范围写清楚：STEP 重建、只关心几何等价和导出的场景建议在最后一步或每次布尔后显式开启；需要后续按面选择 / 追命名时保持关闭。

* 补齐脚本面文档与 JSDoc：在 `union/subtract/intersect/cut/fuse` 的参数说明与示例中写出 `cad.subtract(a, b, { unify: true })`，在 `api.d.ts`/ 生成类型中补齐末尾 options 签名，并在 `packages/core` 的 API 文档中给出 “布尔后 `cad.unifySameDomain(shape)`” 的等价写法。

* 在 `cad.boolean([...], [...], kind, { unify: true })` 诊断中输出合并前后面数差（如 `I_BOOLEAN_UNIFIED faces 98 -> 65`）；当结果面数相对输入明显增加时不自动改写结果，只在 `diagnose: true` 或 verbose 模式下提示可尝试 `unify: true`。

* 在 `../faijs-step/skills/step-reverse-engineering/SKILL.md` 的布尔建模章节增加拓扑面数对照与清理步骤；bench 01–05 的脚本在有需要时显式开启后重跑比较，确认几何指标不变且面数下降。

**验收**：新增单测验证 `cad.subtract(box, hole, { unify: true })` 与 `cad.unifySameDomain(cad.subtract(box, hole))` 面数一致且体积不变；默认关闭路径的面演化行为不变；文档示例可执行；05 在开启清理后面数下降且 `compare_report.json` 仍为 `EQUIVALENT`。

### 2.5 P1：`E_DIM_BARE_NUMBER` 与内部 info 混在大量 notice 中，淹没真实诊断

**现象**：05 脚本一次运行产生 `317 notice(s) E_DIM_BARE_NUMBER×300 I_CONSUMED_AFTER_MEASURE×17`。真实问题（斜孔角度错、轮廓缺边）在运行时不是错误，而大量重复的裸数字警告把终端输出填满；300 条裸数字里绝大多数是同一组坐标 / 尺寸在数组中的重复字面量，逐条打印没有新增信息。

**具体场景**：05 的轮廓由多段线、圆弧、孔和阵列布尔组成，脚本里几乎每个坐标、半径、高度都写裸数字；`metadata-extractor.ts` 对每个裸数字字面量 push 一条 warning，执行器把每条 warning 展开为 notice，`I_CONSUMED_AFTER_MEASURE` 等内部状态 info 也进入同一列表。2026-12-04 已确定裸数字一律警告、不报错，因此不能简单改回错误，但当前展示方式不可用于排查。

**建议方案**：



* 保持 `E_DIM_BARE_NUMBER` 的 warning 语义与退出码行为不变，在最终展示层按代码聚合：同一次运行输出 `E_DIM_BARE_NUMBER ×300（首次出现 line X，示例：...）`，默认只展开前 3 条不同字面量及对应行号，`--verbose` 或 JSON 报告保留完整明细。

* 将诊断分成 `error` / `warning` / `info` 三组输出，`I_CONSUMED_AFTER_MEASURE` 这类内部信息归入 `info` 且默认折叠；组末给出各代码计数，避免信息条数淹没首个错误。

* 同一文件内完全相同的 `(code, message, line?)` 去重计数；对数组 / 轮廓中批量重复的裸数字可按 `op + 槽位` 二级汇总，同时在完整 JSON 中保留原始条目以便工具消费。

* 为 STEP 逆向脚本提供可选的显式单位模板（坐标、半径写 `* MM`，角度写 `* DEGREE`），但不强制改写既有脚本；验收时检查 05 的 warning 汇总从 317 行压缩为可读摘要且完整明细不丢失。

**验收**：新增诊断格式化单测：300 条同码 warning 只输出一条聚合摘要加示例；`--verbose` 输出完整 300 条；`I_CONSUMED_AFTER_MEASURE` 默认不出现在普通输出；原有检查退出码和 `E_DIM_BARE_NUMBER` 计数接口不变。

### 2.6 P2：平面方向与参数形状的默认值 / 报错不够贴合 STEP 重建习惯

**现象**：`cad.profile(...,{plane:'XZ'})` 得到的面法向是 `-Y`，后续 `cad.extrude(face, 5)` 默认沿 `-Y` 挤出；STEP 逆向脚本按数学坐标正方向书写时，初次常得到反向实体或需要临时改符号。`cad.box`/`cylinder` 的位置选项必须是 `{ pnt: [x,y,z] }`，传成 `pnt` 数组或展开坐标时缺少足够显眼的纠正提示，导致多次试错。

**为什么 XZ 的法向是 -Y**：`geometry2d/bridge/plane.ts` 的 `NAMED_PLANES.XZ` 固定 `xDir=+X`、`zDir=normal=-Y`，由右手系 `yDir = normal × xDir` 推出 `yDir=+Z`，即 2D 轮廓的 `(x, y)` 映射为 3D 的 `(X, Z)`，2D 的 y 向上是世界 +Z。反过来若强制法向 `+Y` 且保持右手系，在 `xDir=+X` 下 `yDir` 只能等于 `-Z`，2D 的 y 就朝下；若同时保持 `yDir=+Z` 则坐标系变成左手系。因此 `-Y` 不是符号写错，而是 “2D y 向上对应世界 +Z + 右手系” 的必然结果。数学上 XZ 平面（`y=0`）本身有无相反两个法向，平面名并不包含朝向；faijs 的命名平面与 CadQuery `Plane.named` 表一致（`XY`: x=+X,y=+Y,n=+Z；`YZ`: x=+Y,y=+Z,n=+X；`ZX`: x=+Z,y=+X,n=+Y；`XZ`: x=+X,y=+Z,n=-Y；`YX`: x=+Y,y=+X,n=-Z；`ZY`: x=+Z,y=+Y,n=-X；`front/back/left/right/top/bottom` 别名也一致）。CadQuery 通过成对的有向平面名提供正反朝向：`plane:'XZ'` 法向 `-Y`，`plane:'ZX'` 法向 `+Y`，代价是局部坐标轴顺序随之交换。其他 CAD 软件通常把草图平面当作有向坐标架处理：UI 上提供平面 Flip / Reverse normal / 选择正反面，特征（Pad/Extrude）提供 Reverse direction、Both sides、Symmetric，STEP/OCCT 则用 `AXIS2_PLACEMENT_3D` 或 `gp_Ax3` 显式存原点和局部 X/Z 轴，所以朝向由所选面或有向平面决定，而不是由 “XZ” 三个字母决定。

**具体场景**：05 主基体与两侧抬高肩臂在 XZ 轮廓挤出时，脚本需要反复确认 `plane:'XZ'` 的默认法向与 `y` 区间方向；底部凸耳和侧面圆柱槽则需要在 `box`/`cylinder` 的 `{ pnt: [...] }` 中定位。现有 `profile.ts` 注释已说明 XZ 法向 `-Y`，`primitives.ts` 已注明 `{ pnt: [...] }`，但这些约定在写脚本时不可见，错误发生时也缺少 “负方向可用 `mode:'backward'`” 或 “位置应传对象” 的直接提示。

**建议方案**：



* 不改现状默认 `NAMED_PLANES` 的既有朝向，避免破坏已有脚本；命名与朝向完全对齐 CadQuery `Plane.named`：补上反向平面 `ZX`（x=+Z,y=+X,normal=+Y）、`YX`（x=+Y,y=+X,normal=-Z）、`ZY`（x=+Z,y=+Y,normal=-X），现有 `XY/YZ/XZ` 与 `front/back/left/right/top/bottom` 保持不变并核对与 CadQuery 表一致。`plane:'ZX'` 即表示法向 `+Y`，局部坐标对应世界 `(Z, X)`；若必须让局部 `(x,y)` 对应世界 `(X,Z)` 且法向 `+Y`，不存在右手系解，此时保持 `plane:'XZ'` 并反向挤出。在 `profile`/`sketchOnPlane` 文档与 STEP 逆向 Skill 中写明 “命名平面及方向表与 CadQuery 一致”，列出完整基表和 `ZX = +Y` 的用法；挤出反向明确写出 `mode:'backward'`（faijs 现行）或负挤出距离（CadQuery 惯例）两种写法，默认挤出方向仍沿平面法向。

* 在 `profile` 创建结果时记录并在检查 / 运行诊断中可选输出面法向（如 `I_PROFILE_PLANE_NORMAL: face normal (0,-1,0), extrude default direction -Y`），或在文档 / Skill 的 XZ 平面示例中固定写出 “XZ 默认向 -Y，挤出负向实体可用 `mode:'backward'` 或显式反向平面”。

* 为 `cad.box`/`cylinder`/`cone` 等原语原点参数支持两种写法并保持前者为推荐正式写法：`cad.box(w, d, h, { pnt: [x, y, z] })` 与位置尾参直接写 `cad.box(w, d, h, [x, y, z])`，其中尾随裸数组归一为 `pnt`，不新增 `pnt` 后展开坐标、`pnt: x, y, z` 等第三种语法；`box({ width, depth, height, pnt })` 目前虽能被通用 dual-form 路径执行，但未在生成类型和 JSDoc 中声明，不作为正式新增契约。当前 `box` 已支持前两种调用形态，但 `cad.box(10, 20, 30, [1, 2, 3])` 会在 `positionalToObject` 报 `E_ARGS_FORM: expected width, depth, height (3 positional slot(s)); got 4 value(s)`；非法尾参（长度不是 3、含非有限数）在装箱后由 `resolvePnt` 统一报 `E_INVALID_PNT`，数字展开 `cad.box(w, d, h, x, y, z)` 仍保持参数个数错误并只列唯一标准签名 `box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape` 提示。调研结论是可做且可推广：`schema` 描述的是归一后对象参数的类型，`pnt: 'vec3?'` 本身没有写错（`pnt` 是可选的三元数组），不能把它改成混合字符串来暗示位置写法；位置形态由 `slotMap` 单独声明，调用签名由生成类型和 JSDoc 表达。因此新增写法应在 `SlotMap` 增加显式声明 `trailingVec3Key?: string`，当 `positionalToObject` 消费完 `keys` 个位置槽后恰好剩余一个长度为 3 的数组时，搬进对应选项键（`box`、`sphere`、`cylinder`、`cone` 声明为 `trailingVec3Key: 'pnt'`）；按 JSDoc 只写唯一标准写法的原则，JSDoc、生成类型和 API 手册只保留唯一标准签名 `box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape`，示例写 `cad.box(w, d, h, { pnt: [x, y, z] })`；尾随裸数组 `[x, y, z]` 只作为运行时兼容兜底，不写入 JSDoc 示例、参数说明、类型重载或 API 手册，文档只把标准写法里的 `pnt` 位于尾参选项对象这一点写清楚。不改为全局自动识别，因为带多个 vec3 选项或带数组型非位置参数的 op 会产生歧义，只有选项对象中恰好一个明确 vec3 键的原语才适合开启。同步改动面：`api/internal/dual-form-args.ts`、`lang/metadata-extractor.ts#checkOpCallDims`（否则尾随 `[x,y,z]` 不参与单位与裸数字检查）、`define-op.ts` 的 `slotMap` 校验与 `runtime.ts` 透传、`scripts/gen-l3-surface.ts`、`api.d.ts`/对象签名与文档示例；不改变已有对象写法、不影响 `translate(shape, [..])` 等已是位置 vec3 槽的 op。同时修正本次发现的 JSDoc / 类型不一致：`assertBoxParams` 的 `E_ARGS_FORM` hint 仍写历史键 `{ at: [0, 0, 0] }`，与 `anchor.ts` 规定的“JSDoc/schema/提示词只写 `pnt`”冲突；`primitives.ts` 中 `box` JSDoc 仍写“裸数字会被拒”，与 2026-12-04 的裸数字仅警告口径冲突；`@param params.pnt - ... type:[x,y,z]` 未明确外层是 `{ pnt: [x,y,z] }`；`api.d.ts` 中 `sphere`/`cylinder`/`cone` 仅声明对象参数形态，与同文件 JSDoc 示例和运行时支持的位置形态不一致，需随类型生成重新核对。

* 在 STEP 逆向 Skill 中增加 “平面与轴方向核对清单”：先读 STEP 的 plane axis /circle axis /surface normal，再决定 faijs 的 `plane`、`xAxis`、`axis` 与挤出方向；禁止仅凭二维图形外观猜 3D 方向。

**验收**：`plane:'ZX'` 解析为 `xDir=+Z、yDir=+X、normal=+Y`，其余六个有向名及 `front/back/left/right/top/bottom` 与 CadQuery `Plane.named` 表逐项一致；`cad.box(10, 20, 30, { pnt: [1, 2, 3] })`、`cad.box({ width: 10, depth: 20, height: 30, pnt: [1, 2, 3] })` 与 `cad.box(10, 20, 30, [1, 2, 3])` 三种运行时调用得到相同 bbox、体积、面数与拓扑；尾随数组的坐标参与量纲检查；`cad.box(10, 20, 30, [1, 2])` 报 `E_INVALID_PNT` 并说明需要 3 个有限数字；`cad.box(10, 20, 30, 1, 2, 3)` 报参数形态错误并列出标准签名；若推广到 `sphere`/`cylinder`/`cone`，各自用同一组单测验证；JSDoc、生成类型和 API 手册只出现唯一标准签名 `box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape` 及 `{ pnt: [...] }` 示例，不出现尾随裸数组、历史别名或 deprecated 写法；文档明确写明命名与方向约定与 CadQuery 一致且含 `ZX = +Y` 示例；文档示例与 05 方向一致；新增 `profile` 法向提示不进入默认错误输出。

### 2.7 P2：STEP 逆向公共流程与产物验收清单缺少统一入口（搁置）

**状态**：搁置开发，本轮不实施，也不纳入 §3 的交付批次；原因是不涉及 faijs 核心几何与正确性，属于流程资料整理，等后续批次需要时再单独启动。

**现象**：01–05 的逆向需要先读取 STEP 的 3D B-Rep 语义（面类型、轴、法向、loops、圆弧起止方向），再决定建模顺序；实际过程里需要临时写 Python 脚本导出面 / 边信息、手工对照 `compare_report.json`，不同批次脚本口径依赖记忆。此前已有 `../faijs-step/skills/step-reverse-engineering/SKILL.md` 与 `scripts/{stepgeom.py, analyze_geom.py, compare_steps.mjs, fai_run.mjs}`，但本轮的圆弧方向、斜孔角度、开放轮廓和布尔清理教训尚未回写为统一检查项。

**具体场景**：05 先要识别钥匙形槽与竖孔 / 斜孔相交后的复杂边界、侧面圆柱槽轴向、底部凸耳圆弧；03 需要区分内外圆角方向；04 需要识别框形筋的闭合轮廓与布尔后共面分割面。当前没有一条从头到尾可重复执行的 checklist，也没有在比较报告里固定输出 “面数来源是否已解释” 的字段。

**建议方案**：



* 在 `../faijs-step/skills/step-reverse-engineering/SKILL.md` 增加 “STEP 语义识别 → 轮廓 / 特征划分 → faijs 建模 → 几何与拓扑比较 → 差异归因” 标准流程，明确车削 / 折弯 / 钣金 / 铣削等类型的第一步识别方法，禁止从 2D 轮廓外观直接猜 3D 特征。

* 在 `../faijs-step/scripts/` 补充或整理一个只读的 `inspect_step_faces.py`（或合并进现有 `stepgeom.py`）输出面类型、法向、圆 / 圆柱轴与参数、边 loop 顺序；并在 `compare_steps.mjs` 输出中固定包含 `A/B` 的 `faces/edges/vertices`、bbox、volume、COM、布尔差和 `status`，便于脚本化判定。

* 将本方案中 2.1–2.5 的验证案例写入 Skill 的 “常见错误” 表：开放轮廓、弧度量纲、圆弧方向、布尔面数膨胀、裸数字噪音。

**验收**：新批次能按 Skill 顺序独立完成，不依赖口头记忆；01–05 用整理后的脚本重跑比较结果与现有报告一致；Skill 中引用的命令全部可复制执行。

## §3 实施顺序与回归范围



1. 第一批落地 2.1 和 2.2，优先消除静默错几何；补充 `profile` 闭合、角度量纲单测，并重跑 01–05。

2. 第二批落地 2.3 和 2.5，降低圆弧重建和诊断阅读成本；用 03/05 的真实轮廓做回归，确认既有 `.fai.js` 兼容。

3. 第三批落地 2.4 和 2.6，完善已有 `unifySameDomain`/`unify` 的文档、类型声明、提示与 Skill 示例，不改变默认行为。

4. 2.7 为搁置开发项，不纳入本轮实施批次，待后续需要时单独启动。

每一批完成后先跑 `packages/core` 相关单测与 `../faijs-step` 的 bench 01–05 全量重建比较；只有五份 `compare_report.json` 保持 `EQUIVALENT` 且新增测试全部通过才视为该批可交付。文档与 Skill 修改随对应功能点一并提交，不单独提交；不改变 faijs 内核语义，不引入新的默认行为破坏既有脚本。

## §4 非目标



* 不修改 STEP 导入 / 导出内核、不新增几何内核，也不改变 `BooleanOptions.unify` 默认关闭策略。

* 不把 `E_DIM_BARE_NUMBER` 改回报错；只做诊断聚合、分级与展示优化。

* 不要求重写已经验收的 01–05 逆向脚本，除非为验证新能力主动开启选项重跑并保持结果等价。

* 不把 2D 图纸识别流程复制到 STEP 逆向；二者输入语义不同，本文只覆盖 3D B-Rep 逆向暴露的问题。