# faijs 草图语法改进（面向 AI 写码）— 设计文档

**状态：已实施（2026-12-05，S1–S6 全部落地，每包一个提交；S5-1 的孔面积算术已在 §7 按实测改正）**

## 0. 用户要求（原话）

> faijs的草图这块还要重新梳理。从方便ai写代码的角度，可以从cadquery吸收哪些语法和设计？

> 好的，根据你的意见，写一份新的faijs语法改进文档，主要目的是方便ai写代码。

本文只写方案，不含代码改动。落地时的接口契约以 `docs/sketch-contract.md` 为准（该文档在同一 PR 内更新，plans 不作为引用目标）。

## 1. 目标与非目标

目标：让模型在只读手册、看不到源码的前提下**一次写对**一块草图，并把「写错」从运行期失败前移到 `faijs check`。

目标：让错误消息自带修法——模型读一条错误就能改对，不需要人去解释 `E_SKETCHC_NO_CONTOUR` 是什么意思。

非目标：不改 canonical 模型（`canonical.ts` 的几何/约束联合类型）、不改 planegcs 求解链路、不新增第二条几何路径、不引入 CadQuery 的 `Workplane` 与 `Sketch` 双入口。

非目标：不把 CadQuery 的隐式选择器链（`.faces('>Z').edges()`）搬进来——字符串选择器对模型是黑箱，faijs 现有显式选择器更可预测。

## 2. 现状事实（全部为本轮实测）

字段名不成体系：`cad.box({ width, depth, height })` 用全名，草图 `rect` 用 `{ w, d }`，`circle` 用 `{ r, cx, cy }`。写 `sk.rect({ width: 60, height: 40 })` 得到 `E_SKETCHC_SHAPE_BAD_PARAM: rect.w must be a positive number, got undefined`——错误只说「缺 w」，不说「你写的是 width」。

`check` 对链式草图的参数完全静默：同一段错脚本 `faijs check` 输出 `✓ OK`、`statements: 3`、`callees: beginSketch, rect, build`、`plan: rect×1`。也就是说 check 绿灯、运行红灯，模型没有任何中间信号。

元数据其实已经带得到成员调用的参数：`extractMetadata` 对该脚本产出 `{"id":"s2","callee":"rect","receiver":"sk","positional":[{"w":60,"d":40}],"args":{"w":60,"d":40}}`。所以 check 期校验草图参数不需要新的 AST 能力，缺的只是校验这一步。

画笔图元没有连接约束：`expandOne` 里 `line` / `polyline` / `arc` / `bspline` 一律 `constraints: []`（`shapes.ts:674-718`），只有罐头形状自带约束（`rect` 展开是 4 条 coincident + 2 horizontal + 2 vertical，实测）。手写四条线只补 `horizontal` 与 `length` 时，求解结果 `status=underconstrained, dof=14`，四角各自漂移，构面死在 `E_SKETCHC_NO_CONTOUR: solved sketch produced no closed loop`（实测，运行时）。

`close` 有顺序硬约束：必须**紧邻**它要收口的画笔链，否则 `E_SKETCHC_CLOSE_NO_CHAIN`（`shapes.ts:1110-1154`）；链与 close 之间插一个 `circle`，链就断了。`close` 在首尾不重合（> `CLOSE_TOL`）时会补一条直线（`shapes.ts:1170-1175`）。

约束靠字符串 tag 引用：`{ kind: 'length', of: { tag: 'g0.0' }, value: 80 }`。`rect` 的派生顺序固定为 `g0.0..g0.3`，模型必须自己维护下标与命名。

builder 方法只收对象：签名是 `[K in SketchBuilderKind]: (params?: Record<string, unknown>) => SketchBuilder`（`builder.ts:55`），`sk.rect(60, 40)` 这种位置参数写法不可用，而它正是模型从 CadQuery / FreeCAD 带来的最强先验。

一条语句只能登记一个调用：`sk.rect(...).circle(...).build()` 能执行，但元数据只报第一个调用，`check` 与时间线都看不见后面的图元（`docs/sketch-contract.md` §6）。

裸数字产生逐条噪声：`infos` 里会出现三条 `[parser] bare number without a unit is read in mm (length slot); write the unit explicitly`。数值本身是对的，噪声却会被模型当成错误。

## 3. 设计原则

单一真相：所有新语法都是糖，一律降级到 `cad.sketch` 的同一条 op 与同一个 `expandShapes`；不允许出现第二套归一逻辑。

输入宽容、模型严格：AI 生成的脚本属于外部输入，别名与位置参数在入口归一一次；`canonical.ts` 的联合类型不动，内部仍然严格。

错误可自纠：每个新错误码给出「期望 / 实际 / 怎么改」三段，且尽量能被 `check` 提前报出。

示例即 API：每个 kind 至少一条可运行的 `@example`。手册由 `scripts/gen-skill-docs.ts` 从 JSDoc 生成，示例是唯一能自动进入线上提示词的部分。

## 4. 设计项

### A1 位置参数与字段别名（收益最大、语义零风险）

允许位置参数，按每个 kind 一张固定顺序表解释：

```js
sk.rect(60, 40)                              // = rect({ w: 60, d: 40 })
sk.circle(5)                                 // = circle({ r: 5 })
sk.circle(5, { at: [10, 10] })               // 圆心
sk.slot(20, 5)                               // = slot({ w: 20, d: 5 })
sk.roundedRect(60, 40, 4)                    // w, d, r
```

对象形态继续可用，并接受同义字段（只归一、不改 canonical）：

| kind | 主字段 | 接受的别名 |
|---|---|---|
| `rect` / `roundedRect` / `slot` | `w` / `d` | `width`、`x`、`xLen` → `w`；`depth`、`height`、`y`、`yLen` → `d` |
| `circle` | `r` | `radius` |
| `ellipse` | `rx` / `ry` | `radiusX` / `radiusY`、`a` / `b` |
| `polygon` | `n` / `r` | `sides` / `radius` |
| `trapezoid` | `w` / `h` / `a1` / `a2` | `width` / `height` / `baseAngle` |
| `arc` | `cx` / `cy` / `r` / `a0` / `a1` | `radius`、`startAngle` / `endAngle` |

同一字段的主名与别名同时出现且数值不等 → `E_SKETCHC_ALIAS_CONFLICT`（点名字段与两个值），不猜哪个对。

位置参数缺位时（`sk.rect(60)`）按该 kind 的必填顺序报 `E_SKETCHC_SHAPE_BAD_PARAM: rect.d is required (got 1 positional argument)`。

落点：`sketch/shapes.ts` 新增 `normalizeShape(input) → SketchShape`，在 `expandShapes` 第一行对每个条目调用一次；`sketch/builder.ts` 的图元方法改收 `(...args: unknown[])`，首参是普通对象则原样传、否则按顺序表装成对象。位置参数顺序表只写在 `shapes.ts` 一处，builder 从那里读取，避免两处枚举。

### A1b 入口的位置参数（`cad.beginSketch('XY')`）

入口的「唯一可辨参数」是平面，因此允许直接写平面名，与 CadQuery 的 `Workplane('XY')` 同形：

```js
let sk = cad.beginSketch('XY')          // = beginSketch({ plane: 'XY' })
let sk2 = cad.beginSketch()             // 平面缺省 'XY'（今日行为）
let sk3 = cad.beginSketch('XY', { as: 'wire' })
let sk4 = cad.beginSketch({ origin: [0, 0, 90], normal: [0, 1, 0] })   // 显式框架的简写
```

实参形态判定（`api/sketch-builder.ts` 一处，判定顺序固定、命中即停）：

| 实参 | 解释 |
|---|---|
| 缺省 | 选项空对象（平面缺省 `'XY'`） |
| 字符串 | 命名平面 → `{ plane: 'XY' | 'XZ' | 'YZ' }` |
| 对象含 `plane` 或 `as` 键 | 选项对象（今日形态） |
| 对象含 `origin` 且含 `normal` | 平面框架 → `{ plane: { origin, normal, xAxis? } }` |
| 其他 | `E_SKETCH_BUILDER_BAD_ARGS`，消息列出上面四种可接受形态 |

同时命中「选项」与「框架」两种形态（`{ plane:'XY', origin:[…] }`）→ 同样报 `E_SKETCH_BUILDER_BAD_ARGS` 并点出冲突的两个键，不做静默取一。

只开**一个**位置参数（平面）。`as` 继续走选项对象：`beginSketch('XY', 'wire')` 报 `E_SKETCH_BUILDER_BAD_ARGS`，不猜第二个字符串是什么。

`cad.sketch` 不开位置参数：它的主体是 `shapes`（与 `geoms` 二选一），平面只是并列字段，没有「唯一可辨的第一参数」。同一原则若要推广到 `cad.sketchOnPlane`，规则与此处一致——它不在本次范围。

### A2 画笔画廊：游标式连续作画（`moveTo` / `lineTo` / `arcTo` / `close`）

```js
sk.moveTo(0, 0)
sk.lineTo(60, 0)          // 上一段终点即本段起点
sk.lineTo(60, 40)
sk.lineTo(0, 40)
sk.close()                // 自动从光标连回链首
```

语义：游标是 builder 的内部状态；`lineTo(x, y)` 生成 `{ kind:'line', from: cursor, to:[x,y] }`，`arcTo(r, x, y, ccw?)` 生成相应 `arc`；两者在生成的同时往 `constraints` 追加一条 `coincident`，把上一段终点与本段起点钉住。`close()` 等价现有 `close` 形状，但先把游标连回链首（`shapes.ts` 的 `close` 本来就会补缺口线，这里只是保证坐标一致）。

不新增 op、不新增 canonical 类型：游标只改 `shapes[]` 与 `constraints[]` 的产出方式。

错误：未 `moveTo` 就 `lineTo` → `E_SKETCH_BUILDER_NO_CURSOR`；`close()` 前没有任何画笔段 → 复用 `E_SKETCHC_CLOSE_NO_CHAIN`；`moveTo` 之后紧跟罐头形状（`rect`/`circle`）不打断游标，但 `close()` 仍只收口**紧邻**的画笔链（与今日一致，不放松）。

落点：`sketch/builder.ts`（游标与四个方法）、`sketch/shapes.ts`（若需要 `arc` 的 from/to 形态，复用 `arc` 的 `cx/cy/r/a0/a1` 换算，不新增字段）。

### A3 画笔链的隐式连接约束（语义修复，先于 A2）

规则：`expandShapes` 收尾扫一遍画笔图元（`line` / `polyline` 的各段 / `arc` / `bspline`），对**端点坐标相等**（≤ 1e-9）的相邻两段补一条 `coincident`。

只补坐标已经重合的对，所以不改任何几何、不改变作者意图；作者已经手写 `coincident` 时，求解器判 `redundant` 而不是冲突（`status='redundant'`，几何照出，诊断照发）。

效果：手写 `polyline` 或四条 `line` 组成的轮廓，求解后不再散架；现状那条 `dof=14 → E_SKETCHC_NO_CONTOUR` 的路径直接消失。

落点：`sketch/shapes.ts#expandShapes` 末尾（一处），`expandOne` 不动。

### A4 句柄引用：用返回对象代替 tag 字符串

```js
let outer = sk.rect(60, 40)                       // 返回形状引用（tag 已在内部登记）
let hole  = sk.circle(3, { at: outer.corner(0) }) // 角点定位
sk.constraint({ kind: 'length', of: outer.edge(0), value: 80 * MM })
sk.circle(3, { sites: [outer.corner(0), outer.corner(2)] })
```

形状引用是**可序列化**的普通对象（`{ of: { shape: 'g0', handle: 'corner', index: 0 } }` 形态），因此 `check` 与元数据都能看见它；`expandShapes` 在 tag 分配完成后解析成具体坐标。

`corner` / `edge` / `center` / `radius` / `start` / `end` / `mid` / `vertex` 全部复用现有 `shapeHandles`（`shapes.ts:1297`，现在只服务于交互拖拽），不新写一套几何推理。访问器按 kind 过滤后取序号：`corner(0..3)`、`edge(0..3)`、`center()`，与 `shapeHandles` 的扁平下标不同义；`rect` 的角序是 `bottom-left → bottom-right → top-right → top-left`（`rectCorners`，`shapes.ts:259-276`），这条顺序要写进 JSDoc 示例，否则模型会按屏幕坐标猜。

约束引用也接受句柄：`of: outer.edge(0)` 归一成 `{ tag: 'g0.0' }`。字符串 tag 继续可用（存量脚本与交互写回都依赖它）。

落点：`sketch/shapes.ts`（`ShapeRef` 类型、`at` / `sites` / `Ref` 的解析）、`sketch/builder.ts`（图元方法返回 ref）。

### A5 孔语义改名与终端算子

孔：主推 `hole: true`（等价 `mode:'s'`），`construction: true` 保留。`'s'` 单字母对模型不具可读性；语义**不变**——孔仍由轮廓包含关系判定并校验（`E_SKETCHC_SUBTRACT_NOT_CONTAINED`），不抄 CadQuery 的面级 `cut`。

终端算子：草图直接出实体，消灭「先 build 再 extrude」的顺序错误。

```js
let part = cad.beginSketch({ plane: 'XY' }).rect(60, 40).circle(5, { hole: true }).extrude({ length: 10 })
let plate = sk.extrude(10)                        // 位置参数等价 { length: 10 }
```

`extrude` 作为 builder 的终端方法：内部 `build()` 之后调 `cad.extrude` 的同一条 op（不新建路径），返回 `Shape`（不再是 builder）。终端调用后再调图元方法 → `E_SKETCH_BUILDER_BUILT`（复用现有码，文案补一句「extrude 已经出实体」）。

`as: 'wire'` 的草图不给终端算子（wire 不是实体，`E_SKETCH_BUILDER_WIRE_NO_TERMINAL`）。

落点：`sketch/builder.ts`（新增终端方法，注入 `cad.extrude`）、`api/sketch-builder.ts`（把 extrude 传进 builder）。

### A6 示例与 `faijs check` 的草图校验

示例：13 个 kind 各补一条 `@example`（对象形态与位置参数各一），外加三条全链金样例——板件带孔、长圆槽加阵列、草图当扫掠脊柱。它们经由 `gen-skill-docs.ts` 进入线上手册，是唯一会真正影响模型写法的部分。

`check` 校验：新增纯函数 `checkSketchStatements(lines)`，对 `receiver` 指向 `beginSketch` 返回值（或其链式后继）的成员调用，用**同一份** `normalizeShape` + `expandShapes` 做参数级校验，产出结构化诊断（`E_SKETCHC_SHAPE_BAD_PARAM`、`E_SKETCHC_ALIAS_CONFLICT`、`E_SKETCHC_UNSUPPORTED_MODE`、未知方法名）。

`check` 不许触发求解（不加载 wasm、不构面），只做 schema 与展开级校验；实例计数继续走现有 `planInstances`。

字段名写错时诊断带修法：`rect: unknown field "width" — did you mean "w"? (accepted aliases: w | width | x | xLen)`。这条是 A1 与 A6 的交点，缺一个都不成立。

落点：`lang/` 新增 `check-sketch.ts`，`cad-runtime/runtime.ts#check` 调用；`node-host/cli.ts` 的 `check` 输出追加 `sketch:` 行（形如 `sketch: rect 60×40, circle r5 (hole)`）。

## 5. 兼容与迁移

全部新语法是增量：`cad.sketch({ shapes })`、`cad.beginSketch({...}).rect({ w, d }).build()`、`geoms` 直给三种存量写法逐字保持行为，无 deprecation。

文档口径调整：`geoms` 定位为 advanced 入口（需要精确控点或由交互回写时使用），AI 面向的推荐路径统一为 `shapes` + `beginSketch`；理由写在 `sketch-contract.md`，不写在 plans 之外的地方重复。

别名表与位置参数顺序表是**唯一**归一入口，任何新 kind 都要在同一处登记；`check` 与运行期共用它，避免「check 说行、运行说不行」。

线上提示词（drawing 仓 `server/prompts/model.md`）与手册片段的改动属于需用户审核的范围：本文只列出手册应新增的示例清单，实际文案在实施时单独提交审核。`model.md` 坑 5 现在写的是 `cad.beginSketch({ plane: 'XY' })`，S1 落地后应改成 `cad.beginSketch('XY')`（语法尚不存在时不得先写进提示词）。

## 6. 实施顺序（每包一个提交：代码 + 测试 + 契约文档）

| 序 | 包 | 内容 | 依赖 |
|---|---|---|---|
| S1 | `feat(sketch)` 别名与位置参数 | A1（含 A1b 入口位置参数） | — |
| S2 | `fix(sketch)` 画笔链隐式 coincident | A3 | — |
| S3 | `feat(sketch)` 游标画笔 | A2 | S1、S2 |
| S4 | `feat(sketch)` hole 别名与终端 extrude | A5 | S1 |
| S5 | `feat(sketch)` 句柄引用 | A4 | S1 |
| S6 | `feat(lang)` check 期草图校验 + 示例 | A6 | S1、S3 |

顺序理由：S1 先把「字段名猜错」这类最高频错误消掉；S2 是语义修复，改完手写轮廓才可靠，S3 的游标才有意义；A5 与 A4 都建立在 A1 的归一入口上；S6 最后，因为它要把 S1/S3 的新语法一并纳入校验。

每个包都要在 PR 内更新 `docs/sketch-contract.md`（§6 表格与新的错误码），并按仓库规矩附一条 Agent Note 记录取舍（例如「为什么孔不改面级布尔」）。

## 7. 测试案例

| # | 脚本 / 检查 | 期望 | 文件 |
|---|---|---|---|
| S1-1 | `sk.rect({ width: 60, height: 40 })` + `build()` | 成功，面积 2400 ±1e-6（今日为 `E_SKETCHC_SHAPE_BAD_PARAM`） | `test/sketch/shape-alias.test.ts` |
| S1-2 | `sk.rect(60, 40)` 位置参数 | 与 S1-1 面积、包围盒逐轴相等 | 同上 |
| S1-3 | `sk.rect({ w: 60, width: 70, d: 40 })` | `E_SKETCHC_ALIAS_CONFLICT`，点名字段与两个值 | 同上 |
| S1-4 | `sk.rect(60)` | `E_SKETCHC_SHAPE_BAD_PARAM: rect.d is required (got 1 positional argument)` | 同上 |
| S1-5 | `cad.beginSketch('XY')` + `rect(60,40)` + `build()` | 与 `beginSketch({plane:'XY'})` 面积、包围盒逐轴相等 | `test/api/sketch-begin-positional.test.ts` |
| S1-6 | `cad.beginSketch({ origin:[0,0,90], normal:[0,1,0] })` | 与 `{ plane:{ origin, normal } }` 逐字等价（同一包围盒） | 同上 |
| S1-7 | `cad.beginSketch('XY', 'wire')` / `cad.beginSketch('XY', { as:'wire' })` | 前者 `E_SKETCH_BUILDER_BAD_ARGS`；后者成功且产物是 wire | 同上 |
| S1-8 | `cad.beginSketch({ plane:'XY', origin:[0,0,0] })` | `E_SKETCH_BUILDER_BAD_ARGS`，消息点出 `plane` 与 `origin` 冲突 | 同上 |
| S1-9 | `cad.beginSketch('QQ')` | 报未知平面并列出 `XY / XZ / YZ`（与今日 `plane` 取值校验同一处） | 同上 |
| S2-1 | 四条 `line` 组成 60×40 矩形，仅加 `horizontal` 与 `length` | 求解后仍闭合，构面面积 2400（今日 `dof=14` + `E_SKETCHC_NO_CONTOUR`） | `test/sketch/pen-chain-coincident.test.ts` |
| S2-2 | 同上并手写 `coincident` | `status='redundant'`，几何与 S2-1 逐字相等，不报冲突 | 同上 |
| S3-1 | `moveTo(0,0)` + 四次 `lineTo` + `close()` | 面积 2400；`callees` 含 `moveTo/lineTo/close` | `test/api/sketch-cursor.test.ts` |
| S3-2 | `lineTo` 前无 `moveTo` | `E_SKETCH_BUILDER_NO_CURSOR` | 同上 |
| S3-3 | 游标矩形与 `rect(60,40)` 的面积、面数逐字相等 | 相等 | 同上 |
| S4-1 | `sk.circle(5, { hole: true })` 套在 `rect(60,40)` 内 | 面积 2321.4602（= 2400 − 25π） | `test/api/sketch-hole-terminal.test.ts` |
| S4-2 | `sk.extrude(10)` 终端 | 返回 Shape，体积 24000；builder 之后再调 `sk.circle` → `E_SKETCH_BUILDER_BUILT` | 同上 |
| S4-3 | `as:'wire'` 的 builder 调 `extrude` | `E_SKETCH_BUILDER_WIRE_NO_TERMINAL` | 同上 |
| S5-1 | `let r = sk.rect(60,40)`；`sk.circle(3, { at: r.center(), hole: true })` | 面积 = 2400 − 9π；角序由 `expandShapes` 的展开坐标直接钉（`corner(0..3)` = 左下(−30,−20) → 右下(30,−20) → 右上(30,20) → 左上(−30,20)）。**注**：`at: r.corner(0)` 的孔是**半在轮廓外**的（角点恰在边界上），实测面积 2400 + 4.5π——`E_SKETCHC_SUBTRACT_NOT_CONTAINED` 只拦「完全在外」，本包不改这条判据 | `test/api/sketch-handle-ref.test.ts` |
| S5-2 | `{ of: r.edge(0) }` 的 `length` 约束 = 80 | 与 `{ tag:'g0.0' }` 求解结果逐字相等（面积 3200） | 同上 |
| S5-3 | `sites: [a1.center(), a2.center()]`（两个 construction 圆定位） | 实例 2 个，面积 2400 − 8π | 同上 |
| S6-1 | 本节 S1-4 的错脚本过 `faijs check` | 退出码非 0，stderr 含 `E_SKETCHC_SHAPE_BAD_PARAM` 与 `did you mean "w"` | `test/node-host/cli-check-sketch.test.ts` |
| S6-2 | 正确脚本过 `check` | 退出码 0，输出含 `sketch:` 行与 `plan:` 行 | 同上 |
| S6-3 | `check` 全程不加载 planegcs | 用未安装求解器的环境跑 `check` 仍成功 | 同上 |
| S6-4 | 13 个 kind 各一条 `@example` | `gen-skill-docs.ts` 产物里每条示例都在对应小节内 | `test/api/skill-docs-examples.test.ts` |

## 8. 与 CadQuery 的对照：吸收什么、不吸收什么

吸收：位置参数（`rect(60, 40)`）、入口的平面位置参数（`Workplane('XY')` → `cad.beginSketch('XY')`）、游标连续作画（`moveTo/lineTo/close`）、终端算子（`rect().extrude(10)`）、每条 API 都有可运行示例。

吸收但做得更好：CadQuery 用字符串 `tag` + `select()` 做引用，faijs 改成句柄引用（A4），因为字符串名册是模型最容易写错的部分；CadQuery 的报错只有 OCCT 异常，faijs 的 `check` 要能提前指出「字段名写错，应该是 w」。

不吸收：`Workplane` 与 `Sketch` 双入口并存（两套语义已经在 P2 暴露过代价）、隐式选择器链、面级 `i`/`r` 布尔模式（继续显式 `E_SKETCHC_UNSUPPORTED_MODE`）、面级 `cut` 的静默行为。

不吸收：`forConstruction` + `.vertices()` 的选择器式打孔写法——同一目的用 A4 的 `sites: [rect.corner(0), …]` 表达，少一层选择器语义。

## 9. 验收口径

验收不看行数，只看三件事：模型只读手册能否用位置参数 + 游标一次写对一块带孔板；写错字段名时 `check` 是否在**执行前**指出正确字段；手写轮廓在求解后是否还闭合。

三条都能用第 7 节的用例钉住，因此第 7 节即验收清单；实施完成时在每行末尾补实测值，并把偏差写进同一张表，不改写期望。

## 10. 风险

别名表会膨胀：唯一入口是 `normalizeShape`，`check` 从同一函数取诊断，禁止在别处再写第二张表。

隐式 `coincident` 可能让存量脚本从 `solved` 变 `redundant`：只影响诊断状态，不影响几何；已在 S2-2 钉住。

位置参数与对象混用（`sk.rect(60, { d: 40 })`）：首参是数字即走位置表，其余实参按顺序继续填，超出字段数报 `E_SKETCHC_SHAPE_BAD_PARAM`，不静默忽略。

`check` 变严可能让存量脚本变红：只对 `receiver` 能追溯到 `beginSketch` 的调用生效；`geoms` 直给与 `cad.sketch({shapes})` 对象式不在本次校验范围。
