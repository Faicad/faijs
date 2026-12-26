# faijs 草图契约

[English](sketch-contract.md) | 中文

> 定位：本文档记录草图子系统的契约 —— 两条脚本面入口、它们交换的 canonical 几何、轮廓抽取规则，以及各入口面的角度单位约定。
>
> 相关文档：
> - `docs/api-contract.md` —— 引擎与运行时契约、脚本面单位常量、量纲校验通道、`paramDims` 声明纪律
> - `docs/ops-api-inventory.md` —— 写 `.faijs` 用的 API 手册（逐 op 参数，生成文件）

---

## 1. 两条脚本面入口

| 入口 | 输入 | 处理 | 产物 |
|---|---|---|---|
| `cad.createSketch` | `shapes`（语义图元）**或** `geoms`（canonical 几何），外加 `constraints` | 约束非空时 planegcs 求解；为空时按作者坐标直接用（§1.1）→ `extractContours` → 放置 | 平面；`as:'wire'` 时为外环 wire |
| `cad.profile` / `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` | `contours` —— 段环（`ProfileLoop[]`）或已绘制轮廓（`Blueprint` / `Blueprint[]`） | 不求解；坐标原样使用 | 目标平面 / 面 / 曲面上的平面；`as:'wire'` 时为外环 wire |

`cad.sketch` 是 `cad.createSketch` 的**兼容别名**（同一个可调用体，不是第二份实现）：存量脚本零修改，但新代码写 `cad.createSketch`——它是 `SKETCH_OP_NAME`，也是 skill 文档生成器唯一认的名字。

`cad.createSketch`、`cad.profile` 与 `cad.sketchOnPlane` 仅 BREP 可用（`cad` 面没有 mesh 路径）；`cad.createSketch` 不带引擎门；`cad.sketchOnFace` 是引擎中立；`cad.sketchOnSurface` 声明 `kernel: 'occt'`。

两条入口在一个地方汇合：求解完成的 `cad.createSketch` 把轮廓交给同一个放置核心（`buildSketchOnPlaneWith`），而放置入口直接调用它。

### 1.1 求解是静态触发的

**判定只看用户写的约束**（`constraints` 数组本身），不看展开后的合并集：

| 状态 | 条件 | 行为 |
|---|---|---|
| `as-authored` | 用户约束为空（`shapes` 的隐式约束不算） | 按作者坐标直接构面；**不装载 planegcs**（不需要 wasm 资产），`dof = -1` |
| `solve` | 至少一条用户约束 | 隐式约束 + 用户约束合并后进 planegcs 求解 |

- 判定点在 op 入口一处（`solveModeOf`），分叉点只有 `sketchFaces` 一处；求解器经工厂惰性装载，零约束草图永远不会碰求解器。
- `as-authored` 不进诊断通道（`setSketchDiagnosticSink` 只收 `underconstrained` / `redundant`）；`dof = -1` 的含义是「这次没求解」，不是「后端没报」。
- `external`（外部固定段）只在 `solve` 态参与。`as-authored` 态给了 `external` 会被忽略，并恰好发一条 `sketch:external-unused` 警告（经 `setSketchWarningSink`，不改变产物）。


---

## 2. 角度单位

### 2.1 规则

**角度基准是弧度（rad）。** 每个角度参数都声明为 `dim: 'angle'`，脚本直接写弧度，按度写请用 `DEGREE(x)`（推荐，嵌套安全）。旧的乘法写法 `x * DEGREE` / `x * RADIAN` 仅作为 `@deprecated` 兼容写法保留，新代码不得使用；`RADIAN(x)` 原样返回 x。裸数字**不阻断执行**：默认弧度下按弧度读、静默无警告也不包裹（折叠后为 `0` 的值本就无歧义）；只有脚本声明 `cad.setUnits({ angle: 'degree' })` 时裸值才包装为 `DEGREE(<源>)`，且仅含 `Math.PI` 的裸表达式按默认角度（度）读时出 `E_DIM_BARE_NUMBER` 警告（PI 几乎总是弧度）。

`DEGREE` 和 `RADIAN` 在运行时是**可调用函数对象**：`DEGREE(59)` 得到 59° 的弧度值；`DEGREE(x).valueOf()` 仅服务于已废弃的乘法兼容写法。嵌套运算（如 `DEGREE(30) + DEGREE(15)`、`Math.tan(DEGREE(59))`）不会出错。

**旧的角度猜测机制已删除**：`isRadianByValue` / `looksLikePiMultiple` / `E_RADIAN_INFERRED` / `E_RADIAN_WRAP` / `angleSlotToRadians` / `radianWraps` / `setUnitStrictness` 均已移除。不再按小数位判断“像不像弧度”——`1.5708` 就是 1.5708 弧度，`90` 就是 90 弧度（`revolve` 会因超过 2π 报 `E_ANGLE_OUT_OF_RANGE`，而不是静默当成 90°）。

`cad.revolve` / `sk.revolve` / `cad.rotate` / `cad.wedge` / `createSketch` 的角度字段全部直接收弧度；`setUnits({ angle: 'degree' })` 合法保留为显式迁移桥，会把脚本面的裸数字角度包装为调用形式 `DEGREE(<源>)`。

| 写法 | 解释 | 警告 |
|---|---|---|
| `DEGREE(x)` | 显式按度声明，换算为弧度（推荐） | 无 |
| `x * DEGREE` / `x * RADIAN` | 旧乘法写法（`@deprecated`，仍可运行） | 无 |
| `RADIAN(x)` / 含 `Math.PI` 的算式 | 显式按弧度（`RADIAN(x)` 原样返回 x） | 无 |
| 裸数字（`1.5708`、`90`、变量、函数返回值） | **按弧度读**，不做小数位猜测 | 默认弧度下无警告；`cad.setUnits({ angle: 'degree' })` 下仅含 `Math.PI` 的表达式出 `E_DIM_BARE_NUMBER` |

单位常量的数值：`DEGREE = π/180`、`RADIAN = 1`。`toDegrees(x)` 返回度数值（进角度槽报 `E_DIM_MISMATCH`），`toRadians(x)` 返回弧度数值（可进角度槽）。

### 2.2 全部角度槽位

| API | 角度字段 | 声明 | 换算 |
|---|---|---|---|
| `cad.createSketch` `shapes[]` | `angle`（rect / roundedRect / ellipse / polygon / slot / trapezoid）、`a1` `a2`（trapezoid）、`a0` `a1`（arc） | `angle` | 直接按弧度 |
| `cad.createSketch` `geoms[]` | `a0` `a1`（arc）；`angle` `a0` `a1`（ellipse） | `angle` | 直接按弧度 |
| `cad.createSketch` `constraints[]` | kind 为 `angle` / `arcAngle` 的 `value` | `angle` | 直接按弧度 |
| `cad.circleArc` / `cad.ellipseArc` | `startAngle`、`endAngle` | `angle` | 直接按弧度 |
| `cad.wedge` | `angleDeg` / `angleRad`（对象字段互斥双输入） | `angle` | 直接按弧度 |
| `cad.profile` / `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` / `cad.punchHole` | `contours[].segments[]` → `startAngle`、`endAngle` | `angle` | 直接按弧度 |
| `cad.boolean` | `options.simplifyAngularTolerance` | `angle` | 直接按弧度（内核吃弧度） |

不再有“入参按度、内部转弧度/去度”的换算层：所有脚本角度槽都是弧度原生；需要按度书写时在脚本里用 `DEGREE(x)`。显式带 `Deg` 命名的对象输入保持度语义并可提供互斥的 `*Rad` 字段；记录型输出对象可同时携带度与弧度等价字段。

### 2.3 换算发生在哪里

没有“入口统一换算”了：脚本面角度、op 参数、`geometry2d/`、`sketch/op.ts`、Blueprint 与各 kernel 全部使用弧度。需要按度书写的脚本在运行期由 `DEGREE(x)` 内部完成一次乘法换算。

### 2.4 检查在哪一步跑

`check()` 与 `execute()` 都会跑量纲 pass：默认弧度下角度槽裸数字（含 `Math.PI` 表达式）按弧度读且静默，`cad.setUnits({ angle: 'degree' })` 下裸 `Math.PI` 表达式按默认角度（度）读并报 `E_DIM_BARE_NUMBER` 警告，`toDegrees(...)` 进角度槽报 `E_DIM_MISMATCH`。

---

## 3. 角度字段

原先的 `SHAPE_ANGLE_KEYS` / `GEOM_ANGLE_KEYS` / `ANGLE_VALUE_CONSTRAINTS` 登记表与 `anglesToRadians` 已删除；所有角度字段直接按弧度消费。`shapes[]` 的实例字段（`pattern.step`、`overrides[].angle`）同样是弧度。

---

## 3.1 实例：`pattern` / `sites` / `overrides`

一个形状条目可以表达**多个实例**（设计文档与取舍见 `docs/plans/2026-12-04-sketch-pattern-sites.md`）：

| 字段 | 语义 |
|:--|:--|
| `pattern` | 规则阵列：`linear`（`dir`/`count`/`spacing`）、`grid`（`x`/`y` 各 `count`/`spacing`，x 为内层）、`polar`（`center`/`count`/`step`，缺省整圈均布、实例跟着转，`rotate:false` 关） |
| `sites` | 任意位置表：`[x, y][]`，绝对坐标，按表序 |
| `overrides` | 逐实例例外（列表）：`{ index, skip?, angle? }`；`index` 只在本条目内有效，`angle` 是**追加**旋转 |

模式标签写成 `mode`、`kind` 或 `type` 都行 —— 三者是同一个槽的别名（`sketch/pattern-spec.ts` 是唯一一张表，运行时、静态检查、`check` 期实例计数三处共读）。两个别名给同一个值放行；给两个不同的值报 `E_ARGS_CONFLICT`。模式名不认识报 `E_SKETCH_PATTERN_MODE`，键不属于该模式报 `E_ARGS_UNKNOWN_KEY` 并列出该模式的合法键。这两类错误在 `check` 期就报，不用等到执行。

三条硬规则：`pattern` 与 `sites` **互斥**；只挂在 8 个区域图元上（画笔图元与 `close` 不接受，链的实例序没有唯一解）；`skip` 后的实例序号**不回收**（跳过一个实例不许让后面的实例改名）。

**实例身份 = 该实例第一条派生 geom 的 tag**（`m3.0`、`oil.4`）—— 不另造分隔符。展开结果里的 `ExpandedShapes.sites` 是下游认身份/位置的唯一入口；单实例条目**不进表**（坐标从 `cx/cy` 直接读）。

---

## 4. canonical 椭圆

canonical 椭圆要求 `major ≥ minor`。`toFreeCadGeoms`（`packages/core/src/sketch/project.ts`）对输入做归一化：`rx < ry` 时交换半径并把长轴方向转 `+π/2`，于是 `major = max(rx, ry)`、`minor = min(rx, ry)`、`rot = angle + π/2`（否则 `rot = angle`）。焦距 `c = √(major² − minor²)`，两个焦点落在 `(cx ∓ c·cos rot, cy ∓ c·sin rot)` —— focus 1 在**负向**那一端。

**长轴没有方向，所以 `angleXU` 只在模 π 意义下有意义 —— 而求解边界两侧正好差这个 π：**

| 侧 | `angleXU` |
|---|---|
| 推入侧 —— `toFreeCadGeoms` 写入 | `rot` |
| 回读侧 —— planegcs 后端由解出的焦点反算 `atan2(f1 − centre)` | `rot ± π` |

两者是同一个椭圆。`rx=10, ry=20, angle=30°`（脚本面是度）归一化为 `major=20, minor=10, rot=120°`，回读得 `angleXU = −60°`；`135°` 与 `−45°` 同理是同一根轴。

对调用方的两条结论：

1. **不要把 `angleXU` 与输入的 `angle` 做数值比较** —— 按模 π 比较。
2. `fromFreeCadGeoms` 回映为 `rx = majorRadius`、`ry = minorRadius`、`angle = angleXU`，所以往返一圈拿回的 `angle` 是回读值，不是传进去的那个值。

---

## 5. 轮廓抽取

### 5.1 `cad.createSketch` —— 闭合环，或 `as:'wire'` 下的一条开放链

`shapeFromGeoms` 先尝试 `extractArrangementContours`（存在内部交叉分割时返回离散后的环，见 §5.4），无分割时回退 `extractContours`。`extractContours`（`packages/core/src/sketch/contour.ts`）把求解后的几何串成环，**环集合里只保留闭合链与自带闭合的圆；开放链被丢弃**（`as:'wire'` 下另由 `chainOpenSegments` 保留，见下）。两个端点在 `JOIN_TOL = 1e-7` 内视为相接，构造几何在最前面就被排除。一个环都没闭合时：

- `as:'face'`（缺省）下报 `E_SKETCHC_NO_CONTOUR`，文案指向 `as:'wire'`——那才是保住开放链的写法。
- `as:'wire'` 下退到 `chainOpenSegments`（`OPEN_CHAIN_TOL = 1e-6`）：按**作者书写顺序**把段串起来，允许单段反向去接前一段，不排序、不补线、不替你闭合；自带闭合的图元跳过。串不下去时报 `E_SKETCHC_DISJOINT` 并给出断点两端坐标，于是一个缺口就显示成一个缺口，而不是「没有轮廓」。

开放链永远不会自己闭合：想围成环，就把收口那段写出来。产物是脊柱或路径、不是面时，用 `as:'wire'`。

### 5.2 放置入口 —— 轮廓原样使用

放置入口既不求解也不重新串链：`toContourBlueprints` 把每个 `ProfileLoop`（或已绘制的 `Blueprint`）转成一个轮廓，`organiseBlueprints` 给它们分类（嵌套 = 孔，不相交 = 独立岛），且不检查链是否闭合。`as:'face'` 下开放链不成面。`as:'wire'` 下：

- `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` 取**第一条**——单条链（开放或闭合）原样返回，于是开放链得到开放 wire（扫掠脊柱路径）；多条不相交链时只返回第一条，因此多段开放路径要先接成一条链。
- `cad.profile` 取**面积最大**那个岛的外环，并丢弃孔环。

现在两条入口在 `as:'wire'` 下都接受开放链，但路径不同：`cad.createSketch` 从求解后的几何**推导**出链（§5.1，保持书写顺序），`cad.sketchOnPlane` 则把你给的轮廓原样放过，从不追问它是否闭合。

### 5.3 画笔链自带隐式重合

`expandShapes` 给**端点本来就已经重合**（≤ 1e-9）的相邻画笔段各补一条 `coincident`：包括链首尾相接时的收口那一对，以及单条 `polyline` 的内部关节。只在坐标已经相等时才补，因此不改几何、不改作者意图——故意留的缺口仍然是缺口。作者自己也写了同一对时，求解器判 `redundant`（几何照出），不是冲突。

没有这一步时，手写轮廓完全没有关节约束（`line`/`polyline`/`arc`/`bspline` 展开都是 `constraints: []`），任何弱于「完整标注」的约束集都会让四角漂移，轮廓抽取最后死在 `E_SKETCHC_NO_CONTOUR`。

### 5.4 曲线精度契约（椭圆与 B 样条）

- **角度单位**：契约里的角度参数都是弧度；脚本面声明度数时用函数形式 `DEGREE(x)`，不要再写 `* DEGREE`。
- **无交叉精确边**：椭圆与 B 样条不进入离散路径（`extractArrangementContours` 返回 `undefined`），3D 边保留解析类型 `ellipse` / `bspline`；完整椭圆面积等于 `π·rx·ry`。带旋转的椭圆弧在抬升时会绕平面法向按 `angleXU` 旋转。
- **反向遍历**：`reverseProfileSeg` 必须表达同一条曲线的反向遍历，而不是补弧——椭圆区间保持升序 `startAngle <= endAngle` 并用 `reversed` 标记方向；B 样条真正镜像 `poles`、`weights`、`knots`、`multiplicities` 与 `first/last`。正向与反向输入构建的面面积一致，椭圆小弓形面积等于 `½·rx·ry·((u1−u0)−sin(u1−u0))`。
- **交叉分割（近期契约）**：存在内部分割时当前走多边形 arrangement 离散化：椭圆/圆锥曲线按 64 弦展开，B 样条每跨采样 6 点，输出边类型退化为 `line`。此时只保证区域拓扑正确，且总面积等于对应 64 边形离散面积；需要精确曲线边时使用未交叉的精确轮廓或解析曲线 API。解析裁剪型 arrangement 为中期专项。

---

## 6. 链式 builder（`cad.beginSketch`）—— 同一条 op 路径、同一份几何

`cad.beginSketch({ plane?, as? })` 返回一个 **builder 对象**：每调一个图元方法就往里追加一条 `shapes[]` 条目（顺序 = 轮廓顺序），`.build()` 再把攒好的 `{shapes,constraints,plane,as}` 交给 `cad.createSketch` 的同一条 op 路径。因此链式与对象式**逐字等价**（同一 `expandShapes` → 同一 planegcs 求解 → 同一 `sketchFaces`）；builder 内部没有任何几何逻辑。

| 项 | 规则 |
|---|---|
| 入口实参 | `cad.beginSketch()`（平面缺省 `'XY'`）、`cad.beginSketch('XY')`、`cad.beginSketch({ plane: 'XY', as: 'wire' })`、`cad.beginSketch({ origin: [0,0,90], normal: [0,1,0] })`。位置参数**只有一个**（平面）；`as` 仍走选项对象。同一字面量里既有 `plane`/`as` 又有 `origin`+`normal`、或框架之外再加第二个实参 → `E_SKETCH_BUILDER_BAD_ARGS` |
| 方法 | `rect` / `roundedRect` / `circle` / `ellipse` / `polygon` / `slot` / `trapezoid` / `line` / `polyline` / `arc` / `bspline` / `point` / `close` / `constraint` / `build` —— 方法名**就是** `shapes[].kind`；参数是该 kind 的对象字面量去掉 `kind` |
| 游标画笔 | `moveTo(x, y)`、`lineTo(x, y)`、`arcTo(r, x, y, ccw?)`（点也可写成 `[x, y]`），最后 `close()`。游标是 builder 状态：`lineTo` 生成 `{kind:'line', from: cursor, to}`，`arcTo` 生成的弧圆心落在琴弦的 `ccw` 一侧。未 `moveTo` 就 `lineTo`/`arcTo`，或 `close()` 之后（收口会清空游标）再画 → `E_SKETCH_BUILDER_NO_CURSOR`；半径小于半弦 → `E_SKETCH_BUILDER_BAD_ARGS`。关节约束**不在这里加**——由 §5.3 的隐式重合补 |
| 位置参数 | `sk.rect(60, 40)` = `sk.rect({ w: 60, d: 40 })`。各 kind 的顺序：`rect`/`slot` `w,d`；`roundedRect` `w,d,r`；`circle` `r`；`ellipse` `rx,ry`；`polygon` `n,r`；`trapezoid` `w,h,a1`；`line` `from,to`；`polyline`/`bspline` `pts`；`arc` `cx,cy,r,a0,a1`；`point` `x,y`。尾随的普通对象是选项（`circle(5, { at: [10,10] })`）；位置参数缺位 → `E_SKETCHC_SHAPE_BAD_PARAM: rect.d is required (got 1 positional argument)` |
| 字段别名 | `width`/`x`/`xLen` → `w`、`depth`/`height`/`y`/`yLen` → `d`（rect/roundedRect/slot）；`radius` → `r`（circle/arc）；`radiusX`/`a` → `rx`、`radiusY`/`b` → `ry`；`sides` → `n`；`baseAngle` → `a1`（trapezoid）；`startAngle`/`endAngle` → `a0`/`a1`（arc）；`at: [x, y]` → `cx`/`cy`。别名只在 `normalizeShape` 一处归一；主名与别名数值不等 → `E_SKETCHC_ALIAS_CONFLICT` |
| `mode` | **builder 不改写**：沿用草图缺省 `mode:'a'`（并入轮廓）。`'s'` 是**挖孔**，必须显式写；不在任何外轮廓内的 `'s'` 图元会以 `E_SKETCHC_SUBTRACT_NOT_CONTAINED` 失败 |
| `hole: true` | `mode: 's'` 的可读写法：`normalizeShape` 置 `mode:'s'` 并删掉该标志，孔的身份仍由**轮廓包含关系**判定。`hole: false` 归一到「未声明 `mode`」；`hole` 与不同的 `mode` 同时出现 → `E_SKETCHC_ALIAS_CONFLICT`；`hole` 不是布尔 → `E_SKETCHC_SHAPE_BAD_PARAM` |
| 终端（四个） | `sk.extrude(10)` = 先 `sk.build()` 再 `cad.extrude(face, {length:10})`；`sk.revolve(angleRad)` = `cad.revolve(face, {angle: angleRad, axis: 草图局部 X 轴, at: 草图原点})`（**收弧度**，如 `sk.revolve(Math.PI)` 或 `sk.revolve(2 * Math.PI)`）；`sk.sweep(spine)` = `cad.sweep(section, spine)`；`sk.loft(other)` = `cad.loft([first, second])`（`others` 里的未 build builder 由终端内部 build）。四个终端都走**同名 op 的同一条可调用体**，返回实体 `Shape`（链到此为止）；之后再调图元方法 → `E_SKETCH_BUILDER_BUILT`；参数缺失或形态不对 → `E_SKETCH_BUILDER_BAD_ARGS`。只有注入了对应终端的宿主才有该方法（编辑器宿主可省略） |
| 终端 × `as:'wire'` | 面类终端（`extrude` / `revolve` / `loft`）遇 `as:'wire'` → `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`。`sweep` 接受**闭合且无孔**的 wire（`cad.sweep` 本来就收闭合 wire 作截面）；带孔（`mode:'s'` 或 `hole:true`）→ `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` —— wire 只交外环，孔不参与构面，放过去就是一根静默的实心管。开放链既不能当终端产物，也不能当截面（`E_SKETCHC_NO_CONTOUR`），但可以作为**别的** sweep 的 spine |
| 句柄引用 | 图元方法返回的对象**既是 builder**（链式照旧）**也是**该图元的引用：`let r = sk.rect(60, 40)` → `r.of` 是 `{ shape: 'g0' }`，`r.corner(k)` / `r.edge(k)` / `r.center()` / `r.radius(k)` / `r.start()` / `r.end()` / `r.mid()` / `r.vertex(k)` 返回可序列化的 `{ of: { shape, handle, index? } }`。builder 给每条图元显式分配 `g<N>`（与自动编号同号）；用户自己写了 `tag` 就沿用，编号跳过已占用的。`at` / `sites` 接受引用（展开前解析成**声明值**坐标）；约束的 `of`/`a`/`b` 也接受（`edge(k)` → `{ tag: '<shape>.<k>' }`，`start`/`end`/`mid`/`center` → `{ tag, at }`）。序号是**同种手柄内**的序号，不是 `shapeHandles` 的扁平下标：`rect` 角序为左下 → 右下 → 右上 → 左上（数学坐标，y 向上）。越界 → `E_SKETCHC_HANDLE_BAD_INDEX`；点手柄当约束元素 → `E_SKETCHC_HANDLE_NOT_AN_ELEMENT`；tag 不存在 → `E_SKETCHC_REF_UNKNOWN_SHAPE`；引用后文才出现（或自身也由引用定位）的形状 → `E_SKETCHC_REF_NOT_SETTLED`；两条图元同 tag → `E_SKETCHC_DUPLICATE_TAG`。字符串 tag 处处继续可用 |
| `pattern` / `sites` / `overrides` | 写在图元自己的参数里（不做 `.pattern()` 方法——那会引入「作用于哪一条」的隐式语义） |
| `.build()` | async、幂等（调两次按同一批图元再构一次）；空 builder → `E_SKETCH_BUILDER_EMPTY`；build 之后再添图元 → `E_SKETCH_BUILDER_BUILT` |
| 误用 | builder 直接喂几何 op → `E_SKETCH_BUILDER_UNBUILT: sketch builder has no geometry yet — call sk.build() first`；未知方法名 → `E_SKETCH_BUILDER_UNKNOWN`；开了 builder 到执行结束都没 build → `E_SKETCH_BUILDER_UNBUILT` **警告**（执行仍成功） |
| 语句可见性 | 草图链是默认惯用法——`let f = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true }).extrude(10)` 在两个后端上都原样执行且不发任何警告。语句位链元数据零登记（连第一个调用也不记录）；需要逐步特征节点的宿主先调 `expandChains(code)`（env-agnostic 面），再对展开后的「一调用一行」代码 `check` / `execute`——展开产物的每条语句正常登记。拆分形态（`let sk = cad.beginSketch('XY')`，随后 `sk.rect(60, 40)` 独占一条语句）仍然每语句登记一个节点（`callee=rect`、`receiver=sk`） |
| `check` 边界 | `check` 现在**校验链式 builder 这条路径**（§6.1）：未知字段、位置参数缺位、别名冲突、`close` 链、重复 tag、句柄引用都在执行前报出。它仍然**不求解**（不加载 planegcs / wasm、不构面）、**不求值**：实参来自变量/表达式时整个 builder 标 dynamic 并跳过，不猜数字。对象式 `cad.createSketch({ shapes: [...] })` 仍由执行期同一份 `shapes[]` 校验 |
| `sketch:` 行 | `faijs check` 在 `plan:` 之后多打一行 `  sketch: rect 60×40, circle r5 (hole), slot ?`——每条 builder 调用一条，按语句顺序；实参动态时打 `?` |

### 6.1 `check` 期校验

`faijs check` 对每个 `cad.beginSketch` 打开的 builder 跑一遍 `lang/check-sketch.ts`：

- **字段**——未知字段报 `E_SKETCHC_SHAPE_UNKNOWN_FIELD` 并给修法（`did you mean "height"`）；可接受集合来自 `SHAPE_FIELDS` / `SHAPE_ALIASES`，即运行期归一用的同一份声明；
- **实参个数与取值**——与执行期同一套 `shapeFromArgs` + `normalizeShape`，所以 `E_SKETCHC_SHAPE_BAD_PARAM`、`E_SKETCHC_ALIAS_CONFLICT` 在跑之前就红；
- **跨图元**——累积清单交给 `expandShapes` 增量展开（tag、`close` 链、句柄引用），因此报错语句就是刚加的那一条；
- **方法名**——`sk.rectt(...)` → `E_SKETCH_BUILDER_UNKNOWN`。

不求解、不加载 wasm、不构面：`check` 仍是 dryRun，在没有 planegcs 的宿主上也能跑。实参来自变量或表达式时摘要打 `kind ?`、留给执行期——check 从不猜数字。

**动态实参按字段处理，不按整条图元**（`lang/static-args.ts`）：只有定位是引用（`{ at: r.corner(2) }`）时，字面量字段照常校验、摘要照常保留——`circle r5 (hole)` 而不是 `circle ?`，`plan` 也仍计 1 个。只有位置参数本身是引用，或 `sites` / `pattern`（决定个数的字段）是引用，整条才算不可静态理解。必填字段恰好是变量时只降级那一位：`rect({ w: 60, d: depth })` 打 `rect 60×?` 并通过。
