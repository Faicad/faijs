# Agent Note: 面向 AI 写码的草图语法 —— 位置参数、字段别名、游标画笔与句柄引用

Status: implemented

[English](2026-12-05-sketch-ai-syntax.md) | 中文

## Problem

草图入口是按对象字面量设计的（`sk.rect({ w: 60, d: 40 })`），而模型带进 CAD 脚本的先验都是 CadQuery / FreeCAD 形态：`rect(w, h)`、`circle(r)`、`Workplane('XY')`。由此产生的三个后果都经过实测，不是猜测：

1. **字段名猜错时，报错不肯说自己猜了什么。** `sk.rect({ width: 60, height: 40 })` 得到 `E_SKETCHC_SHAPE_BAD_PARAM: rect.w must be a positive number, got undefined`——只说缺 `w`，从不提「你写的是 width」。
2. **同一段脚本过 `faijs check` 是静默的**（`✓ OK`、`statements: 3`、`plan: rect×1`），唯一信号出现在执行期。而元数据其实已经带着成员调用的实参（`positional: [{w: 60, d: 40}]`），AST 侧什么都不缺。
3. **手写轮廓会散架。** `line` / `polyline` / `arc` / `bspline` 展开时 `constraints: []`；四条线加一条 `horizontal` 与一条 `length` 解出 `dof=14`，四角漂移，轮廓抽取死在 `E_SKETCHC_NO_CONTOUR`。

同一条路径上还有两处摩擦：约束按字符串 tag 引用（`{ kind: 'length', of: { tag: 'g0.0' } }`），派生几何的下标要作者自己维护；草图不能自己拉成实体，于是最常见的错法就是在未 build 的 builder 上调 `cad.extrude(sk, …)`（`E_SKETCH_BUILDER_UNBUILT`）。

## Decision

六个语法糖项，全部降级到唯一一条既有 op 路径（`cad.sketch` → `expandShapes` → planegcs → `sketchFaces`）。不新增几何路径、不新增 canonical 类型、不出现第二套归一。

1. **位置参数与字段别名（A1）。** `sk.rect(60, 40)` = `sk.rect({ w: 60, d: 40 })`；各 kind 的顺序只有一张表（`SHAPE_POSITIONAL_FIELDS`）。别名（`width`/`x`/`xLen` → `w`、`depth`/`height`/`y`/`yLen` → `d`、`radius` → `r`、`radiusX`/`a` → `rx`、`sides` → `n`、`baseAngle` → `a1`、`startAngle`/`endAngle` → `a0`/`a1`、`at: [x,y]` → `cx/cy`）只在 `normalizeShape` 一处归一，调用点是 `expandShapes` 入口**以及** `op.brep` 的角度换算之前（别名必须先变成 `a0` 才会被换算成弧度）。主名与别名数值不等 → `E_SKETCHC_ALIAS_CONFLICT`，绝不「取一个」。位置参数缺位 → `E_SKETCHC_SHAPE_BAD_PARAM: rect.d is required (got 1 positional argument)`。
2. **入口的位置参数（A1b）。** `cad.beginSketch('XY')`，与 CadQuery 的 `Workplane('XY')` 同形。入口唯一可辨的参数是平面，因此只允许**一个**位置参数，`as` 继续走选项对象。解释顺序固定、命中即停（缺省 → 字符串 → 含 `plane`/`as` 的对象 → 含 `origin`+`normal` 的对象 → 报错）；同一字面量同时命中两种形态（`{ plane, origin }`）以 `E_SKETCH_BUILDER_BAD_ARGS` 报出并点明两个键。`cad.sketch` 刻意不开位置参数：它的主体是 `shapes`/`geoms`（二选一），`plane` 只是并列字段，没有「第一参数」。
3. **画笔链的隐式重合（A3）。** `expandShapes` 收尾给相邻画笔段补 `coincident`，但只补**坐标已经重合**（≤ 1e-9）的对：包括闭合环收口那一对，以及 `close` 自己补出来的缺口线（它也是一段画笔）。不改几何、不改作者意图；作者自己写了同一对，判 redundant 而不是冲突。
4. **游标画笔（A2）。** `moveTo` / `lineTo` / `arcTo` / `close`：游标是 builder 状态，线段与弧连同「把上一段终点钉住」的 `coincident` 一起产出。未 `moveTo` 就 `lineTo` → `E_SKETCH_BUILDER_NO_CURSOR`；`close()` 仍只收口紧邻的画笔链。
5. **`hole: true` 与终端 `extrude`（A5）。** `hole: true` 是 `mode: 's'` 的可读写法（语义不变：孔仍由轮廓包含关系判定并校验 `E_SKETCHC_SUBTRACT_NOT_CONTAINED`）。`sk.extrude(10)` 内部先 `build()`，再调**同一个** `cad.extrude` op，返回 `Shape`；`as: 'wire'` 的 builder 上调用 → `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`。
6. **句柄引用（A4）。** 图元方法返回可序列化引用（`{ of: { shape: 'g0', handle: 'corner', index: 0 } }`），访问器 `corner`/`edge`/`center`/`radius`/`start`/`end`/`mid`/`vertex` 在 tag 分配完成后解析。访问器按 kind **分别**取序号（与 `shapeHandles` 的扁平下标不同义），几何一律复用 `shapeHandles`；`rect` 的角序是左下 → 右下 → 右上 → 左上。`at`、`sites` 与约束 `of` 都接受引用，字符串 tag 继续可用。
7. **`check` 期草图校验与示例（A6）。** 纯函数 `checkSketchStatements` 用同一份 `normalizeShape` + `expandShapes` 做参数级校验（不求解、不加载 wasm），`faijs check` 增加 `sketch:` 行。未知字段名给出「did you mean」修法——这是 A1 与 A6 的交点。每个 kind 补一条可运行 `@example`，因为示例是唯一会自动进入线上手册的部分。

## Alternatives considered

- **照抄 CadQuery 的面级布尔（`mode: 'i'/'r'`、`Sketch.cut`）来做孔。** 拒绝：faijs 已经用轮廓包含关系判定并校验孔；面级布尔会让同一个词有第二条静默规则，正是现有 `E_SKETCHC_UNSUPPORTED_MODE` 挡的那种「悄悄成功」。
- **按距离把画笔段自动接到上一段终点（吸附）。** 拒绝：那是在改作者坐标，故意留的开口会被悄悄合上。只约束坐标已经相等的对。
- **只保留对象字面量，靠改进报错文案。** 拒绝，理由是不足：别名本身就是先验；文案一次只能解释一个错，宽入口能消掉一整类错。
- **给 `cad.sketch` / `cad.sketchOnPlane` 也开位置平面。** 拒绝：两者都没有唯一可辨的第一参数（`shapes` vs `geoms`；`contours` vs `plane`），位置写法等于替签名发明一条它没有的规则。
- **让 `extrude` 继续返回可链的对象，或加 `sk.solid()`。** 拒绝：终端返回 `Shape` 与 `cad.extrude` 一致，「builder 已出实体」才能是一句能解释清的状态。
- **把句柄引用做成字符串 tag（`g0.c0`）。** 拒绝：tag 词汇属于派生几何（`g0.0`），在同一字符串空间里再开一套命名，tag 账本就没法读了。结构化可序列化对象还能被 `check` 看见。

## Testing

- S1：`rect({width,height})` 与 `rect(60,40)` 展开逐字相等；别名冲突与位置缺位报出约定错误码；`beginSketch('XY')` / `beginSketch()` / `beginSketch({origin,normal})` / `beginSketch('XY',{as:'wire'})` 全通，而 `beginSketch('XY','wire')` 与 `{plane,origin}` 报 `E_SKETCH_BUILDER_BAD_ARGS`。
- S2：四条 `line` 只加一条 `horizontal` 与一条 `length` 就能闭合、构出 2400 的面；作者手写同一对 `coincident` 求解为 redundant。
- S3：游标画的矩形与 `rect(60,40)` 面积、面数相等；未 `moveTo` 就 `lineTo` 报 `E_SKETCH_BUILDER_NO_CURSOR`。
- S4：`circle(5, {hole:true})` 套在 `rect(60,40)` 内得 2400 − 25π；`sk.extrude(10)` 返回体积 24000 的实体并锁死 builder；wire builder 拒绝终端。
- S5：`circle(3, {at: rect.corner(0)})` 的孔心在 (−30,−20)；`of: rect.edge(0)` 与 `of: {tag:'g0.0'}` 求解结果相同；`sites: [rect.corner(0), rect.corner(2)]` 得 2 个实例。
- S6：S1-4 的错脚本过 `faijs check` 退出码非 0，含 `E_SKETCHC_SHAPE_BAD_PARAM` 与 `did you mean "w"`；正确脚本输出 `sketch:` 行；`check` 全程不加载 planegcs。

## Risks

- 别名是按 kind 登记的：日后新增 kind 若没登记进 `SHAPE_ALIASES` / `SHAPE_POSITIONAL_FIELDS`，语法糖会静默缺失。两张表是唯一声明，`check` 的修法文案也从这里读，所以漏登记表现为「提示变差」而不是「几何变错」。
- `rect` 的 `x`/`y` 别名表示**尺寸**而不是中心（与 width/depth 一族一致）；要写中心必须用 `at`，两者同时给出不同值会报 `E_SKETCHC_ALIAS_CONFLICT`，不会静默取一。

## Consequences

六项都落在同一条 op 路径上（`cad.sketch` → `expandShapes` → planegcs → `sketchFaces`），上面的验收案例即测试。实际改变与代价：

- **tag 由 builder 分配，不再由自动编号器分配。** 句柄引用要在展开之前拿到 tag，所以 `cad.beginSketch` 给每条图元显式打 `g<N>`；编号与自动编号器在同一顺序下产出的完全一致，因此存量脚本与 `g0.0` 形态的派生 tag 不变。用户自己写 `tag` 优先，计数器跳过已占用的名字。两条图元同 tag 现在显式报 `E_SKETCHC_DUPLICATE_TAG`——此前这种歧义无人检查。
- **图元方法的返回值是引用视图，不再是裸 builder。** 它代理 builder，所以 `sk.rect(60,40).circle(5)` 照旧链式，而 `let r = sk.rect(60,40)` 保住 `r.corner(0)`。代价是每条图元一个 Proxy（按 tag 缓存），以及一条要记住的规则：视图**是 builder**，`cad.extrude(view, …)` 仍报 `E_SKETCH_BUILDER_UNBUILT`，不会被当成几何。
- **`check` 多了一个 `sketch` 阶段，能在过去静默的地方红。** 字段名、实参个数、别名冲突、`close` 链、重复 tag、引用都纳入校验且不碰求解器；可接受字段表（`SHAPE_FIELDS`）只服务诊断，运行期对未知键继续保持宽容（宿主会往这些对象上挂展示元数据）。实参来自变量的 builder 刻意跳过（摘要打 `kind ?`）——check 仍然不猜；引用是**按字段**摘的，所以 `{ at: r.corner(2) }` 里的 `r` 照样校验、`plan` 照样数 1 个，只有位置参数本身或 `sites` / `pattern` 是引用时整条才不可静态理解。
- **`plan` 能数位置参数调用。** `sk.rect(60, 40)` 过去折成 `rect×?`（`positional[0]` 是数字），现在走 `shapeFromArgs`，与执行期同一张顺序表。
- **角点定位的孔有一半在轮廓外。** `sk.circle(3, { at: r.corner(0), hole: true })` 实测是 `面积 + 4.5π` 而不是 `面积 − 9π`：`E_SKETCHC_SUBTRACT_NOT_CONTAINED` 只拦「完全在外」，部分越界仍不检查。设计文档原本的 S5-1 算术假设了完全包含，已在测试里改正；收紧包含判据会拒掉现在能跑的脚本，留作单独决定。
- **线上手册开始教 builder。** 13 条按 kind 的示例 + 3 条全链金样例写在 `cad.sketch` 的 JSDoc 上——那是文档里唯一会自动进模型提示词的部分；`skill-docs-examples` 会盯着它们是否还在生成产物的 `## Sketch` 一节里。
