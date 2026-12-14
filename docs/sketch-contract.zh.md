# faijs 草图契约

[English](sketch-contract.md) | 中文

> 定位：本文档记录草图子系统的契约 —— 两条脚本面入口、它们交换的 canonical 几何、轮廓抽取规则，以及各入口面的角度单位约定。
>
> 相关文档：
> - `docs/api-contract.md` —— 引擎与运行时契约、脚本面单位常量、量纲校验通道、`paramDims` 声明纪律
> - `docs/ops-api-inventory.md` —— 写 `.fai.js` 用的 API 手册（逐 op 参数，生成文件）

---

## 1. 两条脚本面入口

| 入口 | 输入 | 处理 | 产物 |
|---|---|---|---|
| `cad.createSketch` | `shapes`（语义图元）**或** `geoms`（canonical 几何），外加 `constraints` | 约束非空时 planegcs 求解；为空时按作者坐标直接用（§1.1）→ `extractContours` → 放置 | 平面；`as:'wire'` 时为外环 wire |
| `cad.profile` / `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` | `contours` —— 段环（`ProfileLoop[]`）或已绘制轮廓（`Blueprint` / `Blueprint[]`） | 不求解；坐标原样使用 | 目标平面 / 面 / 曲面上的平面；`as:'wire'` 时为外环 wire |

`cad.sketch` 是 `cad.createSketch` 的**兼容别名**（同一个可调用体，不是第二份实现）：存量脚本零修改，但新代码写 `cad.createSketch`——它是 `SKETCH_OP_NAME`，也是 skill 文档生成器唯一认的名字。

`cad.createSketch` 仅 BREP 可用 —— mesh 路径报 `E_MESH_UNSUPPORTED`。`cad.profile` 与 `cad.sketchOnPlane` 仅 BREP 可用且不带引擎门；`cad.sketchOnFace` 是引擎中立（在 brepkit 网格链上也能跑）；`cad.sketchOnSurface` 声明 `engines: ['occt']`。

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

**角度基准是度。** 每个角度参数都声明为 `dim: 'angle'`，推荐写带单位的量 —— `90 * DEGREE` 或 `1.5708 * RADIAN`。裸数字**不阻断执行**，按度读，并出一条 `E_DIM_BARE_NUMBER` 警告（度与弧度差 57.3 倍，读错一次就是静默错）。折叠后为 `0` 的值是例外：它在度与弧度下是同一个数，不必带单位。（长度槽位同理：裸数字按基本单位 mm 读 + 警告。）

弧度有三条入口，**优先级不可颠倒**：

| 顺序 | 判据 | 处理 | 警告 |
|---|---|---|---|
| 1 | 显式 `* RADIAN` / `* DEGREE` | 尊重声明，不再猜 | 无 |
| 2 | 源码含 `Math.PI` 且无显式单位（`Math.PI / 2`、`45 * Math.PI / 180`） | 静态包 `* RADIAN` | 无（结构证据无歧义） |
| 3 | **静态可折叠的裸数字**，小数位特征像弧度（`1.5708`、`0.785398`） | 静态包 `* RADIAN` | **`E_RADIAN_INFERRED`** |
| 4 | 变量 / 函数返回值 / 不可折叠表达式 | 按度读 | `E_DIM_BARE_NUMBER`（文案给出 `* RADIAN` 出路） |

第 3 条的判据：`0 < |x| < 2π` 且第 3 位小数起有非零数字。所以 `1.571` / `1.5708` / `1.570796` / `0.785398` / `-1.5708` 判弧度；`1.5` / `2` / `1.57` 判度；`|x| ≥ 2π`（如 `4π ≈ 12.566`）**不判弧度** —— 多圈旋转必须显式写 PI 表达式或 `* RADIAN`。命中也要警告：这是启发式猜测，不是声明；写 `* RADIAN` 才是声明。

**静态可达边界**：只有静态可折叠的实参进第 3 条。`let a = 1.5708` 后传 `a` 按度读（警告文案点明 `a * RADIAN`）——静态判据拿不到运行时的值，猜它会把启发式变成隐蔽行为。

**`cad.revolve` 的 `angle` 是弧度（brepjs 兼容口径），不参与上面这套判据**：那个槽位没有声明 `dim: 'angle'`，写 `6.283185…` 或 `2 * Math.PI` 都原样按弧度读。要让弧度在任何角度槽位都明确，写 `* RADIAN`。

单位常量就是普通数字，角度基准单位是度 —— `DEGREE = 1`、`RADIAN = 180/π` —— 所以两种写法表示同一个角，写哪个都行。

**内部用什么单位不属于契约。** sketch 库、`geometry2d/` 与各内核一律用弧度；每个 op 在自己的入口换算一次，下游见不到度。调用方只写"量"，所以将来改内部单位对调用方是不可见的。

### 2.2 全部角度槽位

| API | 角度字段 | 声明 | 换算 |
|---|---|---|---|
| `cad.createSketch` `shapes[]` | `angle`（rect / roundedRect / ellipse / polygon / slot / trapezoid）、`a1` `a2`（trapezoid）、`a0` `a1`（arc） | `angle` | `anglesToRadians` → `angleSlotToRadians` |
| `cad.createSketch` `geoms[]` | `a0` `a1`（arc）；`angle` `a0` `a1`（ellipse） | `angle` | `anglesToRadians` → `angleSlotToRadians` |
| `cad.createSketch` `constraints[]` | kind 为 `angle` / `arcAngle` 的 `value` | `angle` | `anglesToRadians` → `angleSlotToRadians` |
| `cad.circleArc` / `cad.ellipseArc` | `startAngle`、`endAngle` | `angle` | `angleSlotToRadians` |
| `cad.rotate_euler` | `angles` | `angle` | — |
| `cad.wedge` | `angle` | `angle` | — |
| `cad.profile` / `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` / `cad.punchHole` | `contours[].segments[]` → `startAngle`、`endAngle` | `angle` | `contourAnglesToRadians` → `angleSlotToRadians` |
| `cad.boolean` | `options.simplifyAngularTolerance` | `angle` | `angleSlotToRadians` |

已经没有"裸弧度"那一行了。原先未声明的两个槽位 —— 轮廓弧角与 `simplifyAngularTolerance` —— 现在都声明 `angle` 并在边界换算，往那里传裸数字是**报错**，而不是静默产出错误几何。

### 2.3 换算发生在哪里

每个 op 在入口换算一次，且经统一入口 `angleSlotToRadians(value, onGuess?)`（`packages/core/src/units.ts`）——全引擎所有角度槽位边界共用同一个函数。裸数字命中 `isRadianByValue` 启发式时按弧度处理（并经 `reportRuntimeNotice` 报运行时通知），其余按度经 `fromBase(value, 'radian', 'angle')` 换算。

- `cad.createSketch` → `anglesToRadians`（`packages/core/src/sketch/op.ts`），对 `shapes` / `geoms` / `constraints` 一趟扫过。每个角度字段将其槽位 key 传给 `angleSlotToRadians` 以精确定位通知。
- 四个放置入口 → `contourAnglesToRadians`（`packages/core/src/api/profile.ts`），对 `contours[].segments[]` 一趟扫过。通知在循环内按槽位+值去重。
- `cad.boolean` `options.simplifyAngularTolerance` → `angleSlotToRadians` 在布尔 op 入口换算。
- `cad.circleArc` / `cad.ellipseArc` `startAngle` / `endAngle` → `angleSlotToRadians` 在 curve-sketch op 入口换算。

因此 `profileSegToCurve`（`packages/core/src/geometry2d/adapt.ts`）及其下游只见到弧度 —— 这也正是换算必须留在 **op 入口**的原因：内核产出的轮廓（`extractContours`，弧度）会经非脚本调用方到达同一批 helper，把换算放进 helper 会把它们换算两次。

### 2.4 检查在哪一步跑

`check()`（dry-run）会跑量纲 pass 并拒绝裸数字。**`execute()` 路径目前不跑** —— 见 `docs/api-contract.md` §15.3。

---

## 3. 角度字段登记表

一个度值只有在字段被登记后才会进入弧度内部。`SHAPE_ANGLE_KEYS`、`GEOM_ANGLE_KEYS`、`ANGLE_VALUE_CONSTRAINTS`（`packages/core/src/sketch/op.ts`）是 `anglesToRadians` 遍历的登记表，按 shape / geom / constraint 的 kind 索引。

| 语义图元 kind（`shapes[]`） | 角度字段 |
|---|---|
| `rect`、`roundedRect`、`ellipse`、`polygon`、`slot` | `angle` |
| `trapezoid` | `angle`、`a1`、`a2` |
| `arc` | `a0`、`a1` |

| canonical geom kind（`geoms[]`） | 角度字段 |
|---|---|
| `arc` | `a0`、`a1` |
| `ellipse` | `angle`、`a0`、`a1` |

| 约束 kind（`constraints[]`） | 角度字段 |
|---|---|
| `angle`、`arcAngle` | `value` |

**某个 kind 新增了角度字段，必须同时登记。** 未登记的字段会被 `anglesToRadians` 跳过，度值就当弧度被消费 —— 不报错，几何悄悄变错。没有任何检查把登记表与图元声明对齐，所以「给图元加一个角度字段」等于「同时改这里」。

`shapes[]` 的实例字段（`pattern.step`、`overrides[].angle`）也在同一趟换算（`anglesToRadians` → `convertInstanceAngles`）。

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

`extractContours`（`packages/core/src/sketch/contour.ts`）把求解后的几何串成环，**环集合里只保留闭合链与自带闭合的圆；开放链被丢弃**。两个端点在 `JOIN_TOL = 1e-7` 内视为相接，构造几何在最前面就被排除。一个环都没闭合时：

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
| 终端（四个） | `sk.extrude(10)` = 先 `sk.build()` 再 `cad.extrude(face, {length:10})`；`sk.revolve(360)` = `cad.revolve(face, {angle: 2π, axis: 草图局部 X 轴, at: 草图原点})`（**收度**，内部转弧度）；`sk.sweep(spine)` = `cad.sweep(section, spine)`；`sk.loft(other)` = `cad.loft([first, second])`（`others` 里的未 build builder 由终端内部 build）。四个终端都走**同名 op 的同一条可调用体**，返回实体 `Shape`（链到此为止）；之后再调图元方法 → `E_SKETCH_BUILDER_BUILT`；参数缺失或形态不对 → `E_SKETCH_BUILDER_BAD_ARGS`。只有注入了对应终端的宿主才有该方法（编辑器宿主可省略） |
| 终端 × `as:'wire'` | 面类终端（`extrude` / `revolve` / `loft`）遇 `as:'wire'` → `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`。`sweep` 接受**闭合且无孔**的 wire（`cad.sweep` 本来就收闭合 wire 作截面）；带孔（`mode:'s'` 或 `hole:true`）→ `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` —— wire 只交外环，孔不参与构面，放过去就是一根静默的实心管。开放链既不能当终端产物，也不能当截面（`E_SKETCHC_NO_CONTOUR`），但可以作为**别的** sweep 的 spine |
| 句柄引用 | 图元方法返回的对象**既是 builder**（链式照旧）**也是**该图元的引用：`let r = sk.rect(60, 40)` → `r.of` 是 `{ shape: 'g0' }`，`r.corner(k)` / `r.edge(k)` / `r.center()` / `r.radius(k)` / `r.start()` / `r.end()` / `r.mid()` / `r.vertex(k)` 返回可序列化的 `{ of: { shape, handle, index? } }`。builder 给每条图元显式分配 `g<N>`（与自动编号同号）；用户自己写了 `tag` 就沿用，编号跳过已占用的。`at` / `sites` 接受引用（展开前解析成**声明值**坐标）；约束的 `of`/`a`/`b` 也接受（`edge(k)` → `{ tag: '<shape>.<k>' }`，`start`/`end`/`mid`/`center` → `{ tag, at }`）。序号是**同种手柄内**的序号，不是 `shapeHandles` 的扁平下标：`rect` 角序为左下 → 右下 → 右上 → 左上（数学坐标，y 向上）。越界 → `E_SKETCHC_HANDLE_BAD_INDEX`；点手柄当约束元素 → `E_SKETCHC_HANDLE_NOT_AN_ELEMENT`；tag 不存在 → `E_SKETCHC_REF_UNKNOWN_SHAPE`；引用后文才出现（或自身也由引用定位）的形状 → `E_SKETCHC_REF_NOT_SETTLED`；两条图元同 tag → `E_SKETCHC_DUPLICATE_TAG`。字符串 tag 处处继续可用 |
| `pattern` / `sites` / `overrides` | 写在图元自己的参数里（不做 `.pattern()` 方法——那会引入「作用于哪一条」的隐式语义） |
| `.build()` | async、幂等（调两次按同一批图元再构一次）；空 builder → `E_SKETCH_BUILDER_EMPTY`；build 之后再添图元 → `E_SKETCH_BUILDER_BUILT` |
| 误用 | builder 直接喂几何 op → `E_SKETCH_BUILDER_UNBUILT: sketch builder has no geometry yet — call sk.build() first`；未知方法名 → `E_SKETCH_BUILDER_UNKNOWN`；开了 builder 到执行结束都没 build → `E_SKETCH_BUILDER_UNBUILT` **警告**（执行仍成功） |
| 语句可见性 | 草图链是默认惯用法——`let f = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true }).extrude(10)` 在两个后端上都原样执行。语句位链**整条零登记**（连第一个调用也不记录）；`check` 逐行警告 `chained statement (line N): metadata invisible; UI hosts should expandChains`，需要逐步特征节点的宿主先调 `expandChains(code)`（env-agnostic 面），再对展开后的「一调用一行」代码 `check` / `execute`——展开产物的每条语句正常登记。拆分形态（`let sk = cad.beginSketch('XY')`，随后 `sk.rect(60, 40)` 独占一条语句）仍然每语句登记一个节点（`callee=rect`、`receiver=sk`） |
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
