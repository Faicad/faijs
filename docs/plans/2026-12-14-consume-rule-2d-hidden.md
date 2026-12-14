# 2026-12-14 消费语义分层（非体积产物不消费 + 隐式隐藏）方案

> **路径基准**：本文所有路径以 `faijs` 仓库根为 `./`。
>
> **状态**：方案（未实施）。本文只做设计，不在本文内落码。实施按 §7 的 P0–P4（含 P2.5）工作包推进，逐包提交；文档改动与对应代码同一提交。**§6 的五条决策已定**（用户授权"按 no-surprise 原则自行判断"），不需要再等拍板。
>
> **一句话结论**：用户提的"2D→solid 消费 2D、solid→2D 不消费 solid"里，**后半句是对的且在做 bug 修复，前半句要反过来**——非体积产物永远不被消费，改成"被实体 op 用过之后隐式隐藏"。判据用 `Shape.kind`，而 `kind` 本身要按 OCCT 拓扑枚举扩容（`curve` / `shape2d` 退役，面不再伪装成 solid）；**不引入 op 级 `product` 声明**（该设计已作废，见 §4.2）。

---

## §1 用户原话

第一轮（规则提案）：

> 能否给faijs增加一条规则，从wire/face变成solid的操作，消费wire/fase；从solid得到wire/face的操作，不消费solid。这个规则是否合理，是否可实施？

第二轮（追问 + 反提案）：

> 解释：Shape 的 JSON kind 只有三种：'solid' / 'curve' / 'compound'
> 为何只有这三种？
> 还有，能否默认这样处理，“2D→solid”默认隐藏但是不消费2D。这样2D拉伸后，2D不显示。但是还可以被继续使用。没被拉伸前，则显示这个2D。这个是否合理？

第三轮（新增声明原语）：

> 那么给变量增加一个a.hide()调用，可以主动隐藏。
> 而且需要支持链式调用cad.extrude(f, 10).keep()应该支持

第四轮（撤回链式）：

> 算了，不需要支持链式

第五轮（追问 `kind` 的来源，否掉了本方案 v1）：

> Shape.kind到底是如何得到的？为何增加一个声明机制：product
>
> 你说的这些都是为现在的代码辩护啊。为什么不能是kind直接给出来。应该是kind啊，比如shape2d为什么不支持？没有理由啊。你去参考brepjs之类的项目，它们如何处理的？

第六轮（要求对齐同类项目，否掉了 v2）：

> 那么这个kind能否参考同类项目，扩充完善？你去看C:\my\brepjs这个项目
>
> faijs 的特殊性只在 "什么时候问内核"：Shape 是通过 JSON 传递的数据、不带句柄，运行期再问要跨引擎且 mesh 链没有句柄。所以在构造点问一次，把答案写进 JSON，这正是 brepjs 那个 cache 想省掉的开销，faijs 干脆一次完成。？？
> 应该参考brepjs呀

背景（同一轮对话里的宗旨，本方案的取舍标准）：

> 我希望扩充这个文档，不需要很详细，但是要让ai看到相关介绍，不需要看具体api文档就可以写代码。也就是默认的、常识性的东西不需要介绍。而且faijs也要朝着这个方向进化，只要是默认按常识写出来的代码，就是应该可以正确运行，不应该报错，不要有surprise。

---

## §2 三个问题的结论

| 问题 | 结论 |
|:--|:--|
| 「2D→solid 消费 2D；solid→2D 不消费 solid」是否合理、可实施 | 合理，但**只有后半句照做**。前半句现状已成立却是错的，要改成"不消费 + 隐式隐藏"。判据是 `Shape` 的拓扑 `kind`（§5.2 的单一入口 `getShapeKind`），**不需要任何 op 级声明** |
| 为什么 `Shape.kind` 只有 solid/curve/compound、`shape2d` 为什么不支持 | 三档是历史包袱不是设计：`'shape2d'` 早在类型联合里，但没有一个生产者；面被 `solid()` 伪装成实体，只为迁就 `extrude` 一处 `isCurveShape` 预检。方案改为对齐 OCCT 的拓扑枚举，`curve` / `shape2d` 退役（见 §4.2、§5.2） |
| 「2D 拉伸后默认隐藏、不消费、仍可复用」是否合理 | 合理，且比"消费"更对。已采纳为方案主体（见 §4.3、§5） |
| 新增 `a.hide()` 主动隐藏 | 合理，采纳。但它**不豁免消费**，与 `keepHidden()` 不是同一件事（见 §5.4） |
| 支持链式 `cad.extrude(f, 10).keep()` | **不做**（第四轮撤回）。保持现状：声明只能写在变量上、独立成句，链式继续报 `E_STATEMENT` |

---

## §3 现状事实（实测，命令与输出照录）

### F1 实体 op 消费 2D：已成立，但只是"半消费"

`warn` 档（`consumeRule` 缺省值，`packages/core/src/cad-runtime/runtime.ts:1012`）下，消费**只报不释放**（`direct-executor.ts:1259`：`if (rule.mode !== 'error') return`）。实测同一草图连续拉伸两次：

```js
const f = cad.beginSketch('XY').rect(60, 40).build()
const plate = cad.extrude(f, 10)
const plate2 = cad.extrude(f, 6)
```

```
✓ Exported "plate" ... V=24000.00/W=ok
✓ Exported "plate2" ... V=14400.00/W=ok
ℹ "f" was already consumed at line 2 (produced at line 1), so it is released there and must not be referenced again (line 3); declare "f.keep()" if you need it later
ℹ Skipped 1 2D terminal(s): f
```

两件事同时出现：几何跑通了（warn 档不释放，`plate2` 是对的），但用户体验是"你违规了，加 `keep()`"。**这是明确该消灭的 surprise**：一个草图做上下两个拉伸是常规建模。

### F2 2D 产物 op 消费实体：真 bug，会让实体从结果里消失

```js
const p = cad.box(40, 40, 10)
const sec = cad.sectionByPlane(p, { point: [0, 0, 5], normal: [0, 0, 1], as: 'faces' })
```

```
✗ All 1 live terminal(s) are 2D (no solid) — nothing to export as a 3D part (skipped: sec)
parts: sec 40×40×0/4v/1f/4e/V=0.00/W=no
```

`p` 不是终端了——只做了一次"求截面"，整个实体就从结果里蒸发，整次运行直接失败。同理 `sketchOnFace` 消费支撑体（下面是探针节选，`base` / `loop` 在同一脚本更早的行里分别由 `box` 与 `profile` 产出；ℹ 里的行号取自完整脚本，不是本片段的行号）：

```js
const s = cad.sketchOnFace({ contours: [loop], on: base, face: '>Z' })
const boss = cad.extrude(s, 6)
const part = cad.union(base, boss)
```

```
ℹ "base" was already consumed at line 8 (produced at line 7), so it is released there and must not be referenced again (line 10); declare "base.keep()" if you need it later
```

"在实体面上长凸台"是 CAD 第一课，却要求用户先给支撑体写 `keep()`。

### F3 两处判定自相矛盾

同一个脚本（F1 的代码），执行器判定 `f` 已被消费（打出上面那条 ℹ），终端推导却仍把 `f` 当 2D 终端（`Skipped 1 2D terminal(s): f`）。判定函数是同一个 `lineConsumes`（`live-shapes.ts:91`），两处调用点（`direct-executor.ts:1240`、`live-shapes.ts:263`）传入的候选集/keep 视图不同，或走了 `computeLiveShapes` 的 `explicitTerminals` 短路（`live-shapes.ts:195`）。**具体成因待 P0 定位**，结论先摆着：同一份静态信息不该有两个答案。

### F4 现在的 `kind` 答不了"是不是面"

`Shape` 的 `kind` 是**构造器写死的常量**，不是从内核查出来的：`solid(mesh)`（`shape.ts:72`）、`curve(mesh)`（`:87`）、compound 字面量（`:359`）。面走的就是 `solid()`——`fromMeshFace`（`:172`）直接调 `solid(mesh)`，注释（`:164`）写明"沿用 `'solid'` 而不是 `'shape2d'`，好让 `extrude` 的 `isCurveShape` 预检在两条链上一致"。类型联合里的 `'shape2d'`（`:28`）**没有任何生产者**，是预留值。所以今天问 `kind` 只能得到"有没有三角载荷 / 有没有成员结构"，**面也报 `'solid'`**。

拓扑信息本身是有的，只是拿不到便宜：`cad.shapeType` 是 async + 要内核句柄（`packages/core/src/api/measurement/index.ts:197`）；`isFace`/`isShell`/`isWire` 这些谓词虽同步（`api/shape-type/index.ts:92`），但标注了"平台 op：仅 occt 引擎，非 occt 执行前报 `E_BREP_UNSUPPORTED`"，mesh 链同样没有句柄；CLI 判 2D 用的是 `isExportableSolid(brepSolids.get(id).solid, kernel)`（`node-host/cli.ts:749`）。

结论不是"判据只能放 op 声明"，也不是"每个构造点各自记账"，而是照 brepjs 的做法**只开一个入口**：`getShapeKind(shape)` → 有句柄就问内核、没有就按槽推断、两者都无才读字段快照，结果进 `WeakMap`（§5.2）。字段 `kind` 只是过线快照，不是权威。**没有任何 op 需要声明自己产出什么。**

### F5 隐藏通道已经存在，只差"谁来设"

`TerminalShape.hidden?: boolean`（`lang/types.ts:71`）已经在用：`computeLiveShapes` 组装终端时按 keep 声明写 hidden（`live-shapes.ts:198–212`、`297–300`），CLI 的 `selectExportableTerminals`（`cli.ts:586`）默认跳过 hidden、`--include-hidden` 放行。也就是说"2D 拉伸后不显示但仍在"**不需要新机制**，只需要在终端推导里补一条隐式 hidden 规则。

---

## §4 关键判断

### 4.1 为什么"2D 永不被消费"比"消费 2D"更对

1. **复用是常规，不是例外**：一草图多实体（上下拉伸、pad + pocket、`sweep` 脊柱、阵列基轮廓）。消费被迫用 `keep()` 救场，等于把正确写法标成特例。
2. **消费的收益对 2D 是空的**：2D 本来就进不了导出（`cli.ts:743–767` 的 `skipped2d`），"少显示一个"这件事 hidden 已经能做；释放句柄在 `warn` 档根本不发生（F1），而 2D 句柄本身很小。
3. **消费会让合法建模变成错误**：`error` 档下"草图被两次拉伸"会抛 `E_USE_AFTER_CONSUME`，把正确代码判违规——正是用户说的 surprise。

反向再看用户的后半句：`solid → wire/face` 不消费实体，这一条**必须做**，它就是 F2 的修复。

### 4.2 `kind` 该怎么定义：对齐 OCCT 的拓扑枚举（前两版都撤回）

本方案在这个问题上改过三次，记录以便后来者别绕回头路：

| 版本 | 主张 | 为什么不行 |
|:--|:--|:--|
| v1 | `kind` 只能三档，判据放 op 级 `product` 声明 | 为现状辩护（详见下） |
| v2 | 让 `'shape2d'` 真产出，仍用 `kind` 两档分 2D/3D | `shape2d` 不是拓扑类型，是"非体积"的聚合，塞进拓扑枚举会把"语义占位符"的病留下去 |
| **v3（本方案）** | `kind` = **OCCT 拓扑枚举**，`curve` / `shape2d` 全部退役；2D/3D、渲染通道由 `kind` **派生** | 与 OCCT / brepjs / replicad 同一套词汇，且不留死值 |

v1 的真实理由（源码）：`ShapeKind` 类型联合里早就有 `'shape2d'`（`shape.ts:28`），但全仓库**没有任何生产者**。真正造面的两处都走 `solid()`：BREP 侧 `fromBrep(solidToShape(kernel, face), {solid: face})`，网格侧 `fromMeshFace`（`shape.ts:172`，实现就是 `const s = solid(mesh)`）。`fromMeshFace` 的注释（`:164`）写明动机：`kind` 沿用 `'solid'` 是为了让 `extrude` 的 `isCurveShape` 预检在两条链上一致。**为了让一处预检通过，整条链丢掉了 2D/3D 区分。**

v2 的问题（我上一版）：把 `'shape2d'` 变成真产出只是补一个洞，`kind` 里仍然混着两种不同粒度——`'solid'` / `'compound'` 是拓扑，`'curve'` / `'shape2d'` 是"渲染通道 + 体积性"的聚合。**`curve` 根本不是拓扑类型**（它同时覆盖 `wire` 和 `edge`），这才是"面只能伪装成 solid"之外的另一处结构性问题。

参考项目（`C:\my\brepjs` 实测）：

| 位置 | 内容 |
|:--|:--|
| `src/core/shapeTypes.ts:87` | `type ShapeKind = 'vertex' \| 'edge' \| 'wire' \| 'face' \| 'shell' \| 'solid' \| 'compsolid' \| 'compound'`——与 `TopAbs_ShapeEnum` 一一对应 |
| `src/core/typeDiscriminants.ts:69` | `getShapeKind(shape)` = `getOrQueryType(getKernel(), shape.wrapped)`，即**问内核**，不是构造时记账 |
| `src/core/shapeTypeCache.ts` | 用 `WeakMap` 缓存 `kernel.shapeType()` 结果，理由是"消除重复的 WASM 边界穿越"；形状不可变，缓存不会失效 |
| `src/core/shapeTypes.ts:100–133` | 每种拓扑一个 brand：`Vertex`/`Edge`/`Wire`/`Face`/`Compound` 带 phantom 维度参数 `D extends '2D'\|'3D'`；`Shell`/`Solid`/`CompSolid` 恒 `'3D'` |
| `src/core/dimensionTypes.ts:31` | 但 phantom 维度**没有运行时生产者**：注释直言"Currently no production code path creates 2D-marked shapes" |

结论有三条：

1. **拓扑枚举是运行时真实可得的判别量**，成熟库都这么做（replicad 的 `shapeType()` 也是同一套 8 档）。
2. **维度不要照抄成独立字段**：brepjs 的 `D` 是纯类型层 phantom，运行时拿不到；照抄会得到一个"只有编译器知道"的轴。faijs 需要的"是不是体积"完全可以由拓扑派生（`solid` / `compsolid` / 由体积成员组成的 `compound` = 体积；`face` / `shell` / `wire` / `edge` / `vertex` = 非体积），**一张派生表就够，不必新增字段**。
3. **faijs 照抄"单一入口 + 缓存"，不要"构造点各自记账"**。brepjs 的 kind 只有一个来源：`getShapeKind(shape)` → `getOrQueryType(getKernel(), shape.wrapped)`，外加 `shapeTypeCache` 的 `WeakMap`。faijs 具备同样的条件——内核的 `shapeType(handle): ShapeType` 是**同步**的（`brep/engine/primitives.ts:473`），值域 `compound / compsolid / solid / shell / face / wire / edge`，与 brepjs 的枚举同源。所以 faijs 也只开一个入口（见 §5.2），**不要求任何 op 或构造点自己传 kind**——把单一入口拆成 N 个声明点，就是 N 个可能写错的地方。

改动半径（实测，供评估工期与风险）：全仓库读 `Shape.kind` 的判定只有三处——`isCurveShape`（`shape.ts:450`，4 个调用点：`api/extrude.ts:451` / `:540`、`api/internal/profile-wire.ts:37` / `:62`）、`isCompoundLike`（`shape.ts:391`）、以及 `occt-kernel/topologyExt.ts:1034` 的 `kind === 'solid'`（那是另一套结构，不是 `Shape`）。所以退役 `curve` / `shape2d` 不存在"下游大面积误判"的风险面，只有本仓内的字面量要跟着改（§5.2 迁移成本）。

### 4.3 隐式隐藏 vs 消费：语义分工

| 场景 | 今天 | 本方案 |
|:--|:--|:--|
| 2D 产出后没被用 | 显示（是终端） | 不变，显示 |
| 2D 被实体 op 用过 | 不是终端（消失）+ 违规提示 | **仍是终端 + `hidden: true`**，可继续用，`--include-hidden` 可导出 |
| 实体被实体 op 用过 | 不是终端（`error` 档释放句柄） | **不变** |

实体侧不动是关键：实体被消费带来的是"不重叠显示 + 释放句柄"，收益实打实；2D 侧换成 hidden 只多一个可见性通道，代价为零。

下文的"2D"与"非体积"是同义词——`face` / `wire` / `edge`（含 `shell` / `vertex`，若 P1 核实确有产出）都算，判据统一走 `isVolumetric`（§5.2），不靠"有没有三角载荷"猜。顺带纠正一个常见误解：草图线（`wire`）不是"2D 零件"，它既不进体积统计，也不该被消费。

---

## §5 方案

### 5.1 规则形式化

在 `packages/core/src/cad-runtime/live-shapes.ts` 的 `lineConsumes` 既有 R1/R2/R3/R5 之上加两条：

**R6（产物分层，新增）**——对变量 `v`，只要满足任一条就**不消费**：

- 本语句的产物**不承载体积**——从实体得到面/wire 的操作不动输入；
- `v` 自身**不承载体积**——非体积产物永不被消费。

判据是一个派生函数，不是新字段（`getShapeKind` 见 §5.2；这里只做映射，不再问内核）：

```ts
// shape-kind.ts 新增（与 getShapeKind 同文件：shape.ts 不能反向依赖它，否则成环）
const VOLUMETRIC: ReadonlySet<ShapeKind> = new Set(['solid', 'compsolid'])

export function isVolumetric(s: Shape): boolean {
  const k = getShapeKind(s)
  if (k === 'compound') {
    const kids = s.children          // 空组按"非体积"处理：它不承载体积，也导不出实体
    return kids.length > 0 && kids.every(isVolumetric)
  }
  return VOLUMETRIC.has(k)
}
```

`lineConsumes` 增加一个注入参数 `volumetricOf(name) => boolean | undefined`（与 `shapeVarNames` 同一条参数化路线），由调用方从 ctx 现值或行产物构造：

- `direct-executor.markConsume`（`direct-executor.ts:1220`）在单元执行**之后**运行，ctx 里已有本行产物与输入值；
- `computeLiveShapes`（`live-shapes.ts:191`）本来就从 ctx 构造候选集（`runtime.ts:1918–1941`），值都在；
- 取不到值（第三方库产物、被 `error` 档释放）→ `undefined`，按"体积型"保守处理，与现状语义一致。

两个必须写死的判定细节，否则改出来的规则会自相矛盾：

1. **"本语句的产物不承载体积"要按整行判**：一行有多个产物时（如同时产出实体与截面），只要**任一产物**是体积型，这一行就按体积型产物处理（从严消费），不能因为顺带给了个面就整行免消费。
2. **裸调用无产物**走既有 R2（不消费），与 `volumetricOf` 无关。

其余仍按 R1–R5：`keep()` 胜出、无赋值裸调用不消费、纯数据语句不消费（R3）、其余默认消费。

**R7（隐式隐藏，新增）**——终端推导侧（`computeLiveShapes`，非 `lineConsumes`）：若某条**产物承载体积**的语句读取了非体积变量 `v`，则从 `v` 出发，沿"非体积变量由其他非体积变量派生"的边向上追溯，把整条**非体积祖先链**标 `hidden: true`；追溯遇到显式声明（`keep` / `keepHidden` / `hide`）即停，该变量及其上游按声明处理。例：`f = profile(); w = outerWire(f); extrude(w)` → `w` 与 `f` 一起隐藏（§6 决策 2）。

两条规则的真值表：

| 产物 | 输入 | 处理 |
|:--|:--|:--|
| 体积型（`solid` / `compsolid` / 体积成员组成的 `compound`） | 任意 | 消费（现状不变；`error` 档释放句柄） |
| 非体积（`face` / `shell` / `wire` / `edge` / `vertex`） | 任意 | 不消费（R6） |
| 纯数据（数值、报告、选择器） | 任意 | 不消费（现状 R3） |
| —— | 非体积被体积型 op 读取 | 该非体积变量**及其非体积祖先链**隐式 hidden（R7），显式声明优先 |

显式声明对上面三条规则的覆盖关系：

| 写法 | 豁免消费 | 可见性 | 说明 |
|:--|:--|:--|:--|
| `a.keep()` | ✅ | 可见 | 用户接管生命周期，引擎不再自作主张（含压过 R7 隐式隐藏） |
| `a.keepHidden()` | ✅ | 隐藏 | 保留但不出现在输出/预览 |
| `a.hide()` | ❌ | 隐藏 | 只改可见性；该被消费的照常被消费 |
| 不写 | ❌ | 可见；被实体 op 用过的 2D 隐式隐藏 | 默认行为 |

2D 被 2D 读取（如 `outerWire(face)`、`offset2d(wire)`）**不隐藏**：两张重叠的 2D 不构成视觉噪音，把面藏起来反而像"面丢了"。触发条件只有一个——**有体积型产物读了它**——这是用户原话的口径；一旦触发，连同它的非体积祖先一起藏（§6 决策 2），避免"拉伸完成了纸上还留着草图"。

### 5.2 `kind` 扩容：OCCT 拓扑枚举 + 两张派生表

`ShapeKind` 改为与 `TopAbs_ShapeEnum` 对齐（`brepjs/src/core/shapeTypes.ts:87` 同款）：

```ts
type ShapeKind = 'vertex' | 'edge' | 'wire' | 'face' | 'shell' | 'solid' | 'compsolid' | 'compound'
```

**8 档全部进类型**（§6 决策 5）：第三方 op、导入的模型、旧存盘都可能送来 `shell` / `compsolid`，类型里缺它等于让类型说谎；但**只给真实可达的档位写行为测试**，其余档位只保留映射与兼容处理，不编造行为。按现有 inventory，真实可达的是：

| kind | 谁产出 | 依据 |
|:--|:--|:--|
| `solid` | 所有实体 op（`box`/`extrude`/`union`/`fillet`…） | `solid()` 家族，现状 |
| `face` | `profile(as:'face')`、`createSketch`、`sketchOnPlane`、`sketchOnFace`、`sketchOnSurface`、`sectionByPlane(as:'faces')`、`faceFromWire`、`faceBySelector`、`surface`、`nonPlanarFace` | inventory 返回行 |
| `wire` | `wire`、`wireFromEdges`、`outerWire`、`helix`、`offset2d`、`liftCurve2d`、`interpolateWithTangents`、`sectionByPlane(as:'curves')`、曲线编辑 op | `fromBrepCurve`（单点构造器） |
| `edge` | `edge`、`circleArc`、`tangentArc`、`ellipseArc`、`ellipseEdge`、`approximatePoints` | 同上 |
| `compound` | `group` / `assembly` / 多链 wire 汇总 | `shape.ts:359` |

待核实（P1 用现有测试扫一遍，核实有哪些真产出）：`vertex`（`makeVertex`？）、`shell`（`sew` / `thicken` 类）、`compsolid`。核实不到的档位**不写行为测试**，只保证映射与兜底存在——这与 `'shape2d'` 的区别是：那一个是"不该存在的语义"，这三个是 OCCT 真有的拓扑，只是在 faijs 里暂时没有生产者。

兼容层（`resolveKind` 的 ③ 直接读字段时生效，避免旧数据炸）：`'curve'` → `'wire'`、`'shape2d'` → `'face'`；其余未知字符串按**体积型**保守处理并 `console.warn` 一次（宁可少隐藏，不可把实体当 2D 免消费）。

取值只开**一个入口**（brepjs `getShapeKind` 同款），按顺序解析并缓存：

```ts
// 新增 packages/core/src/shape-kind.ts（放 shape.ts 会与 brep/ 成环，见下）
const kindCache = new WeakMap<Shape, ShapeKind>()

export function getShapeKind(s: Shape): ShapeKind {
  const hit = kindCache.get(s)
  if (hit) return hit
  const k = resolveKind(s)
  kindCache.set(s, k)
  return k
}

function resolveKind(s: Shape): ShapeKind {
  // ① BREP 链：句柄在手，同步问内核。未装配 BREP 引擎时 getBrepApi() 会 throw，故降级
  const brep = brepOf(s)
  if (brep !== undefined) {
    const api = tryGetBrepApi()            // 内部 try/catch 包 getBrepApi()
    if (api) return toShapeKind(api.shapeType(brep))   // ShapeType 七档 → ShapeKind
  }
  // ② 网格链：靠槽的语义，不靠 op 声明
  if (meshFaceOf(s) !== undefined) return 'face'
  if (meshSolidOf(s) !== undefined) return 'solid'
  // ③ 两槽皆无（纯 JSON / 网格 1D）：读字段快照
  return s.kind
}
```

| 解析层 | 依据 | 谁负责 |
|:--|:--|:--|
| ① BREP 句柄 | `kernel.shapeType(handle)`（**同步**，`brep/engine/primitives.ts:473`），值域 `compound / compsolid / solid / shell / face / wire / edge` | 内核，唯一权威 |
| ② 网格槽 | `meshFace` ⇒ `face`；`meshSolid` ⇒ `solid` | `attachMeshFace` / `attachMeshSolid`（早已在做） |
| ③ 字段快照 | `s.kind`（过线前写入的值） | 构造器（见下） |
| 缓存 | `WeakMap<Shape, ShapeKind>` | 理由同 brepjs `shapeTypeCache`（避免重复问内核）；faijs 形状不可变，缓存不会失效 |

三个必须讲清的实现约束，否则第三方会踩：

1. **`getShapeKind` 不能放在 `shape.ts`**：`resolveKind` 要用 `brepOf` / `getBrepApi`（`brep/handle-bridge.ts:79`），而 `brep/` 已经反向依赖 `shape.ts`，放进去就成环（`npx madge --circular` 会红）。落点是新文件 `packages/core/src/shape-kind.ts`，与 `api/measurement/index.ts:52` 的 `requireMeasurementTarget` 同一手法（那里也是 `brepOf` + `getBrepApi`）。
2. **`ShapeType` 七档里没有 `vertex`**（`brep/engine/types.ts:206`）。所以 BREP 链永远解析不出 `vertex`；若 P1 核实确实有 `vertex` 产出，它只能来自 ③ 字段快照，须在类型注释里写明这条不对称。
3. **字段快照没有"序列化钩子"可挂**：`Shape` 过线走 structured clone，没有任何序列化函数会回调改写字段。所以快照必须在**构造器**写：`solid()` → `'solid'`、`fromMeshFace` 只 attach 槽（字段写 `'face'`）、新增的 `fromBrepFace()` → `'face'`、`fromBrepCurve()` → 由句柄解析出的 `'wire'` / `'edge'`。这是三个出口，不是"每个 op 各写一遍"；且它们与运行期 `resolveKind` 共用同一套映射，不会出现两套规则。

**没有任何 op 需要声明 kind**：面之所以是面，是因为它带 `meshFace` 槽或 BREP 句柄；1D 之所以是 wire/edge，是因为 `fromBrepCurve` 手里的句柄就是 wire/edge。把单一入口拆成 N 个声明点，就是 N 个可能写错的地方。

`Shape.kind` 字段降级为**过线快照**：构造时写一次，运行期读取一律走 `getShapeKind()`（有句柄/槽时以解析结果为准，覆盖字段值），反序列化后无句柄无槽则只能信它。字段不消失（跨 worker / 存盘必须自带答案），但不再是权威。

两张派生表（`kind` 是唯一真源，其余全部派生，不新增字段）：

| 派生 | 映射 | 用途 |
|:--|:--|:--|
| 体积性 `isVolumetric(s)` | `getShapeKind(s)` ∈ {`solid`,`compsolid`} = 是；`face` / `shell` / `wire` / `edge` / `vertex` = 否；`compound` = 成员全为体积（空组算否） | R6 消费判定、R7 隐式隐藏、CLI 的 2D 过滤 |
| 渲染通道 `displayChannel(s)` | `wire` / `edge` / `vertex` = `wireframe`；其余 = `mesh` | 预览（等价于今天的 `isCurveShape`，但语义正确） |

对应改动（相对现状 v3 稿的差异点）：

| 层 | 现状 | 改为 |
|:--|:--|:--|
| kind 来源 | 构造器写死常量（`solid()` 写 `'solid'`，`curve()` 写 `'curve'`） | 新增 `getShapeKind` 单一入口 + WeakMap 缓存；构造器只写"字段快照" |
| 构造器 | `solid(mesh)` / `curve(mesh)` / compound 字面量 | `solid(mesh)` → `'solid'`；`curve(mesh)` → 由句柄解析后写 `'wire'` / `'edge'`；compound 不变；面不再走 `solid()` |
| 方法面 | `solid()` 挂 modeling verbs（`fillet` 等 8 个） | 只 `solid` 挂；面 / 1D 只挂 appearance / meta / pmi |
| 面出口 | `fromMeshFace` → `solid()`；BREP 侧 `fromBrep(solidToShape(kernel, face))` | `fromMeshFace` 只 attach 槽 + 字段写 `'face'`（运行期 kind 由 ② 推出）；BREP 侧新增 `fromBrepFace(kernel, face)`，字段由 ① 推出 |
| 类型 | `StdShape = SolidShape \| CompoundShape \| CurveShape` | `SolidShape \| FaceShape \| WireShape \| EdgeShape \| CompoundShape`（共用公共形态） |
| 判别 helper | `isCurveShape`（`shape.ts:450`） | `isWireLike`（`wire`/`edge`），4 个调用点改；`isCompoundLike` 不变 |

预期收益：

- `extrude` 的 `isCurveShape` 预检不再需要面伪装成 solid——面解析出来是 `'face'`，本来就不是曲线；`shape.ts:164` 那段动机注释可整段删掉。
- UI / 序列化第一次能拿到"这是草图面 / 这是 1D 线"；过线后不必跨引擎问内核（`cad.shapeType` 是 async + 要句柄 + 仅 occt）。
- 面不再挂实体 verb，`face.fillet()` 这种无效组合从类型面上消失。
- `kind` 里不再有"语义聚合"（`curve` / `shape2d`），新拓扑只需在两张派生表各加一行。

迁移成本（实测统计）：`'curve'` 字面量在 `src` 里 14 处、测试断言 48 处；产出端集中在 `fromBrepCurve` 一个函数，改动面可控。

### 5.3 需要确认"解析结果正确"的 op 清单

不逐个声明 kind，而是逐个**断言解析结果**。必须解析成 `face`：`profile`（`as:'face'`）、`createSketch`（缺省）、`sketchOnPlane`、`sketchOnFace`、`sketchOnSurface`、`sectionByPlane`（`as:'faces'`）、`faceFromWire`、`faceBySelector`、`surface`、`nonPlanarFace`。

必须解析成 `wire` / `edge`：`wire`、`wireFromEdges`、`outerWire`、`helix`、`offset2d`、`liftCurve2d`、`interpolateWithTangents`、`approximatePoints`、`edge`、`ellipseEdge`、`circleArc`、`tangentArc`、`ellipseArc`、`sectionByPlane`（缺省 `as:'curves'`）、`curveDegreeElevate`、`curveKnotInsert`、`curveKnotRemove`。

这些断言是 P1 的出口测试：BREP 链天然由内核回答，网格链由槽推断，两条链的结果**应当一致**——对同一个 `.fai.js` 在 `--mode brep` 与 `--mode mesh` 下各跑一遍并比对 kind（§8），就能一次性发现所有推断错误，而不必靠人眼逐个核对清单。

### 5.4 新原语 `a.hide()`：主动隐藏，但不豁免消费

动机：`keepHidden()` 一次绑定了两件事（保留 + 隐藏），想"只是不想看见它"就得顺带放弃消费语义。二者拆开后语义才正交。

语义：`a.hide()` 只登记隐藏，不进入 keep 判定；`lineConsumes` 仍可消费 `a`（2D 因 R6 本来就不消费，故 2D 上的 `hide()` 等价于"钉住隐藏"）。

- 声明结构：`KeepDeclaration` 拆成两个正交位——`kept: boolean`（是否豁免消费）与 `hidden: boolean`（可见性）。三种语句映射为 `keep() = {kept:true,hidden:false}`、`keepHidden() = {kept:true,hidden:true}`、`hide() = {kept:false,hidden:true}`。`isDeclaredKept`（`live-shapes.ts:74`）只看 `kept`；`hiddenOf` 合成（`live-shapes.ts:198–212`）只看 `hidden`。
- 覆盖顺序：沿用"按行序后者胜出"（`KeepDeclaration.line` 已存在）。`a.hide()` 之后再写 `a.keep()` 回到可见；反过来则变为隐藏。显式声明一律压过 R7 的隐式隐藏。
- 对"本来就不是终端"的变量（被实体 op 消费掉的实体）是无害 no-op，不报警。
- 不新增 `show()` / `unhide()`：`keep()` 已经表达"可见"，而被消费掉的实体根本没有可见性可言，`show()` 没有独立语义空间。确实需要"可见但仍可被消费"时再议。
- 参数对象里的 `hide: true` 同样由 `rejectInlineKeep`（`metadata-extractor.ts:1657`）拦成 `E_STATEMENT`，文案指向独立语句。

### 5.5 落点清单

| 文件 | 改动 |
|:--|:--|
| `packages/core/src/shape-kind.ts`（**新增**） | `getShapeKind` 单一入口 + `WeakMap` 缓存 + `resolveKind`（句柄 → 槽 → 快照）+ `toShapeKind` 映射 + `isVolumetric` / `displayChannel`；不放进 `shape.ts`（会与 `brep/` 成环） |
| `packages/core/src/shape.ts` | `ShapeKind` 改为 OCCT 拓扑枚举；`curve()` 字段由句柄解析写 `wire`/`edge`；`StdShape` 扩并集；`isCurveShape` → `isWireLike`；`fromMeshFace` 不再走 `solid()`（只 attach 槽 + 字段 `'face'`）；面不再挂 modeling verbs |
| `packages/core/src` 的 BREP 出口 | 新增 `fromBrepFace(kernel, face)`（字段 `'face'`）；`fromBrepCurve` 不再硬写 `'curve'`（由句柄解析 wire/edge）；§5.3 列出的面类 op 改用它 |
| `packages/core/src/api`（实体 op 的输入校验处） | 非实体产物调实体 op 时报 `E_OP_NEEDS_SOLID`（含"你传的是 face，先 `extrude` 成实体"的文案），取代今天"读不到句柄"式的间接报错 |
| `packages/core/src/cad-runtime/live-shapes.ts` | `lineConsumes` 第五参 `volumetricOf` + R6；`computeLiveShapes` 加 R7（隐式 hidden，含祖先链追溯） |
| `packages/core/src/cad-runtime/direct-executor.ts` | `markConsume` 从 ctx 现值构造 `volumetricOf`；顺带收敛 F3 的输入差异 |
| `packages/core/src/cad-runtime/runtime.ts` | 两条 `computeLiveTerminals` 路径与 `module-registry.ts:255–277` 传同一份 `volumetricOf` |
| `packages/core/src/node-host/cli.ts` | 2D 过滤改读 `isVolumetric`（不再只靠 `isExportableSolid` 句柄判定）；`--include-2d` 隐含放行 hidden 2D、`--include-hidden` 不含 2D（§6 决策 1） |
| `packages/core/src/lang/keep-statement.ts` | 认 `hide` 属性（`keep` / `keepHidden` / `hide` 三选一）；链式仍由 `matchMisplacedKeepCall` 拦成 `E_STATEMENT`，文案补一句"改成 `<var>.keep()`" |
| `packages/core/src/lang/metadata-extractor.ts` | `KeepDeclaration` 加 `kept` 位（`hide()` → `kept:false`）；`rejectInlineKeep` 覆盖 `hide` 键 |
| `packages/core/src/runtime-state.ts` | `KeepSink`（`:982`）签名从 `hidden: boolean` 扩成 `{kept, hidden}` |

`ConsumeTracker`（`consume-rule.ts`）与 `E_USE_AFTER_CONSUME` 不改：规则真源仍是 `lineConsumes`，R6 让它在非体积产物上自然返回 false。

不再需要：§4.2 v1 的 op 级 `product`（`define-op.ts` / `compat-op.ts` / `arg-spec.ts` / `gen-l3-surface.ts` / `op-product.ts`），以及 v2 的 `shape2d`。

---

## §6 决策（已定，口径：no surprise）

用户把这五条交给我判：**"其他的都要按no surprise原则处理。你自行判断"**。判据统一成一句话——**用户按常识写出来的东西，读回来必须是他预期的样子；同一份模型在不同的出口（CLI / UI / metadata / 二次运行）不许给出不同答案。**

| # | 决策 | 为什么这样最不 surprise |
|:--|:--|:--|
| 1 | `--include-2d` **隐含**放行 hidden 的 2D；`--include-hidden` **不**隐含 `--include-2d` | 用户说"我要 2D"就是全要，再敲第二个开关是第二个 surprise；反方向不含糊：没人要 2D 时不会突然多出面片 |
| 2 | R7 隐藏**整条非体积祖先链**（`f → w` 后被拉伸，`f` 与 `w` 一起隐藏） | 只藏 `w` 会让 `f` 留在原地——拉伸完成后屏幕上仍挂着那张草图面，正是 R7 要消灭的 surprise。见 §5.1 的血统规则 |
| 3 | 隐式 hidden **进** `metadata`，并带 `hiddenSource: 'declared' \| 'implicit'` | 不进就会出现"CLI 藏了、UI 还显示"的分歧视图，这是最难排查的一类 surprise。它是**本次运行输出**的一部分，不写回 `.fai.js`；带来源标记是为了让 UI 能把"用户藏的"和"引擎藏的"画出区别 |
| 4 | 面 / wire / edge **不挂** modeling verbs，且运行时对非实体产物调实体 op 报专门的 `E_OP_NEEDS_SOLID`（而不是"读不到句柄"） | 类型面拒绝是编译期 surprise 的最小化；脚本面（JS 无类型）必须靠错误码与文案说清楚，不能让人猜 |
| 5 | `vertex` / `shell` / `compsolid` **进类型**（8 档与 `TopAbs_ShapeEnum` 对齐），但只给真实可达档位写行为测试；旧值 `'curve'` / `'shape2d'` 与未知值走兼容映射 | 类型是与 OCCT / brepjs 同一套词汇，第三方 op 或导入的模型可能真的送来 `shell`——类型里没有它，等于让类型说谎；而 `'shape2d'` 那种"类型里有、语义上不该存在"的值仍然不进。见 §5.2 的兼容层 |

第 5 条连带的两条硬性要求（否则"进类型"就变成了留死分支）：

- `toShapeKind` 覆盖 `ShapeType` 全部七档 + `'vertex'`（来源只能是快照，见 §5.2 约束 2），并有 `assertNever` 兜底；
- 兼容映射：`'curve'` → `'wire'`（旧 JSON / 旧存盘）、`'shape2d'` → `'face'`；其余未知值按**体积型**保守处理并 `console.warn` 一次（宁可少隐藏，不可把实体当 2D 免消费）。

---

## §7 实施工作包

| 包 | 内容 | 出口 |
|:--|:--|:--|
| P0 | 定位 F3 的成因并消除：让 `computeLiveShapes` 与 `ConsumeTracker` 共用同一组输入（lines / shapeVarNames / keep 视图 / `volumetricOf`）。若确认是 `explicitTerminals` 短路造成，就去掉这条短路；若不是，先写清两处的差异输入再统一 | 一致性测试：同一脚本下两者的"被消费变量集合"相等 |
| P1 | `kind` 扩容（§5.2）：新增 `shape-kind.ts`（`getShapeKind` 单一入口 + 缓存 + `resolveKind` + `toShapeKind`）、构造器与类型、两张派生表、BREP 出口、`isCurveShape` 迁移 | 单测：面解析为 `face`、1D 解析为 `wire` 或 `edge`、实体为 `solid`；面不带 modeling verbs；`extrude(face)` 预检通过；`vertex`/`shell`/`compsolid` 是否产出已核实；**同一 fixture 在 brep / mesh 两条链解析出的 kind 一致**；**过线（structured clone / 存盘再读）后字段快照仍为 `face`**；`npx madge --circular packages/*/src` 绿 |
| P2 | R6 进 `lineConsumes`，三处调用点同传 `volumetricOf` | F1 不再出违规提示；F2 里 `p` / `base` 仍是合法终端 |
| P2.5 | 声明原语（§5.4）：`KeepDeclaration.kept`、`a.hide()` | `a.hide()` 生效且不豁免消费；`keep()` 仍压回可见；`a.keep(x)`、`cad.keep(a)`、链式 keep 仍报 `E_STATEMENT` |
| P3 | R7 进 `computeLiveShapes`（含祖先链追溯）；CLI 按 §6 决策 1 落地 `--include-2d` 与 hidden 的组合；metadata 写 `hiddenSource` | 被体积型 op 读过的非体积变量及其祖先链 → `hidden: true`；`--include-2d` 能取回；脚本照旧可复用 |
| P4 | 回归 fixture + 文档（同一提交）+ 探针清理 | §8 全绿，`npm run doc-sync` 对改动文档全绿 |

### 7.1 交给第三方执行须知

- **决策已定，不用再等**：§6 五条已按 no-surprise 拍板（用户授权"自行判断"），P1/P3 可以直接按表实施；实施中若发现某条与代码现实冲突，先停下来在本文改决策并说明，**不要私自换口径**。
- **可并行度**：P1（kind 扩容）与 P2（R6）互不阻塞——R6 只依赖 `isVolumetric` 这一层接口，用一个临时实现（`kind === 'solid'`）也能先跑通，等 P1 落地再换成 `getShapeKind`。P0 必须最先做，否则 F3 会让"消费集合一致"的验收无法判定。
- **只许加、不许顺手重构**：mesh 执行链已冻结，本方案只让它"如实标注 kind"，不得借机改 mesh 几何或补 mesh 缺陷（AGENTS.md 的 BREP-only 红线）。
- **提交纪律**：每个工作包单独提交（P2.5 可与 P2 合并），**文档改动必须和对应代码同一提交**，提交后立刻 `git pull --rebase gitcode main` + push；commit message 用英文 conventional commits。
- **门禁**：改动文档跑 `npx tsx scripts/verify-md-wrap.ts`、`verify-md-links.ts`、`verify-doc-refs.ts`；涉及双语配对时 `verify-translation-pairing.ts --write` 重记 hash；代码侧 `npm run lint`、`npm run typecheck`、`npm run test -w @faicad/faijs`。
- **已知与本方案无关的既有失败**（不要当成本次回归）：`docs/api-contract.md` 与 `.zh.md` 的硬换行告警、`packages/fixtures/data/step-compare/README.md` 缺双语配对。

---

## §8 验收

脚本层（CLI 探针，期望输出照录）：

```js
// A. 一草图两拉伸：不报警、两个实体都导出、草图隐藏
const f = cad.beginSketch('XY').rect(60, 40).build()
const plate = cad.extrude(f, 10)
const plate2 = cad.extrude(f, 6)
```

→ 导出 `plate`、`plate2`；无 `already consumed` 提示；`f` 出现在 hidden 终端里（`--include-hidden` 或 `--include-2d` 都可导出）。

```js
// A2. 祖先链一起藏，显式声明可以截断
const f = cad.beginSketch('XY').rect(60, 40).build()
const w = cad.outerWire(f)          // 非体积由非体积派生：f 是 w 的祖先
const plate = cad.extrude(w, 10)
```

→ `w` 与 `f` **都** hidden（§6 决策 2）；若第二行之前写 `f.keep()`，则 `f` 可见、只有 `w` hidden。

```js
// B. 求截面不再吞实体
const p = cad.box(40, 40, 10)
const sec = cad.sectionByPlane(p, { point: [0, 0, 5], normal: [0, 0, 1], as: 'faces' })
```

→ 导出 `p`（3D 成功），不再出现 `All 1 live terminal(s) are 2D`。

```js
// C. 面上长凸台不需要 keep()
const s = cad.sketchOnFace({ contours: [loop], on: base, face: '>Z' })
const part = cad.union(base, cad.extrude(s, 6))
```

→ 无 `base` 消费提示；`union` 照常消费 `base`（实体语义不变）。

```js
// D. 主动隐藏：只改可见性，不豁免消费
const jig = cad.box(120, 80, 6)
jig.hide()                       // 不导出、不预览，但仍是普通实体
const part = cad.union(jig, boss) // jig 照常被消费（无违规提示，因为它本来就不是终端）
```

→ 导出结果不含 `jig`；去掉 `hide()` 则含。`jig` 写在 `union` 之后同样生效。

测试层：

- `live-shapes` 单测：R6 四种组合（体积产物 × 体积输入、非体积产物 × 体积输入、体积 × 非体积、非体积 × 非体积）；`volumetricOf` 返回 `undefined` 时按体积型处理。
- `kind` 单测（P1 出口）：面解析为 `face`；1D 解析为 `wire` 或 `edge`（按真实拓扑，不再统一 `curve`）；实体解析为 `solid`；`compound` 的体积性由成员推导（含空组 = 非体积）；面不带 modeling verbs；`extrude(face)` 预检通过；缓存命中后不再触发第二次 `kernel.shapeType`（spy 计数）；`toShapeKind` 覆盖 `ShapeType` 全部七档；过线后字段快照不变。
- 双链对拍：同一 `.fai.js` 分别以 `--mode brep` / `--mode mesh` 运行，断言每个终端的 `getShapeKind` 一致——这是"槽推断"与"内核回答"之间唯一的自动校验。
- 一致性单测（P0 出口）。
- 声明原语单测：`kept`/`hidden` 四个组合 × 行序覆盖（`hide()` 后 `keep()` 可见）；`hide()` 不豁免消费（实体该消费仍消费）。
- 行为回归：`.fai.js` fixture 放 `packages/tests/faijs/consume/`（A/A2/B/C/D 五例），断言终端集合与 hidden 标记，不靠名字清单。
- CLI 组合语义：`--include-2d` 单独出现时能取回 hidden 的 2D（§6 决策 1）；`--include-hidden` 单独出现时**不**多出 2D。
- metadata：隐式隐藏的终端带 `hiddenSource: 'implicit'`，显式 `hide()` 带 `'declared'`，且 `.fai.js` 文本不被改写。
- `error` 档：实体链仍抛 `E_USE_AFTER_CONSUME`，2D 链不抛。
- 错误码：`cad.fillet(face)`（脚本面）报 `E_OP_NEEDS_SOLID` 且文案含修法（§6 决策 4）。

---

## §9 落地时要同步改的文档（与代码同一提交）

| 文档 | 改动 |
|:--|:--|
| `docs/api-contract.md` + `.zh.md` | 消费规则节补 R6/R7，写清"非体积产物永不被消费""隐式 hidden 可被 `keep()` 压回可见"；`Shape.kind` 的拓扑枚举语义 + 两张派生表（体积性 / 渲染通道） |
| `docs/language-design.md` + `.zh.md` | `keep()` / `keepHidden()` / `hide()` / 隐式 hidden 四者优先级；隐式 hidden 覆盖整条非体积祖先链、遇声明即停；声明必须写在变量上、独立成句 |
| `docs/api-contract.md` 的 metadata 节（同上 `.zh.md`） | `hidden` 的两种来源 `hiddenSource: 'declared' \| 'implicit'`；隐式 hidden 只出现在本次运行输出里，不写回 `.fai.js`；`--include-2d` 隐含放行 hidden 2D |
| `docs/ops-api-inventory.zh.md` | `extrude`、`sectionByPlane`、`sketchOnFace`、`sketchOnPlane`、`profile` 条目补产物 `kind`（`face` / `wire` / `edge`）与消费说明 |
| `docs/op-index.zh.md` + `docs/op-index.md` | §2 草图（"拉伸后草图默认隐藏，仍可复用"）、§6 量测（"求截面不动实体"）、§11 tripwire 复核（本条修好后不得留在 tripwire 表里） |
| `packages/core/src/lang/types.ts` | `TerminalShape.hidden` 注释补隐式来源 |
| `packages/core/src/shape.ts` | `ShapeKind` 各档 JSDoc 对齐 OCCT 术语；`shape-kind.ts` 里 `getShapeKind` / `isVolumetric` / `displayChannel` 写明派生规则与三级解析顺序 |

---

## §10 风险

| 风险 | 影响 | 缓解 |
|:--|:--|:--|
| 漏改某个面类 op → 它仍以 `'solid'` 身份消费输入 | 回归 F2 类 bug，且静默 | P1 出口断言每个面类 op 的 `kind === 'face'`；§8 的 B/C 两例行为 fixture 覆盖 |
| 误把实体写成非体积 kind | 实体被当成 2D → 不消费 + 被自动隐藏，装配出错 | 只改面 / 1D 出口（§5.3 清单）；`extrude`/`union` 等实体 op 产物断言 `kind === 'solid'` |
| 隐式 hidden 让用户"找不到草图" | 观感问题 | UI 保留眼睛开关并按键区分 `hiddenSource`；`--include-hidden` / `--include-2d` 取回；文档一句话；`v.keep()` 压回可见 |
| 血统隐藏藏得比预期多（祖先链较长） | 用户以为某张面还在 | 只沿非体积派生边追溯、遇显式声明即停；`keep()` 是逐变量的硬出口；§8 A 的变体 fixture 断言"链上全藏、`keep()` 后只藏下游" |
| metadata 多出 `hiddenSource` 字段 | 下游解析器不认识新字段 | 字段可选、缺省视为 `'declared'`；`.fai.js` 不受影响；`docs/api-contract.md` 与 `lang/types.ts` 同提交更新 |
| 与 `keep()` 语义叠加变复杂 | 认知负担 | 只用一句优先级描述：显式声明 > 隐式默认；`hide()` 与 `keep()` 正交（可见性 / 消费），不是第四个同类开关 |
| `kept` 位与既有 `hidden` 语义混用 | `isDeclaredKept` 误判 → 该消费的不消费 | 单测覆盖三语句 × 两维度；`KeepDeclaration` 两字段独立断言 |
| `kind` 扩容破坏下游对 `'curve'` / `'solid'` 的隐含假设 | 第三方库或旧脚本判别失误（`src` 14 处字面量、测试 48 处断言） | 已核查 `Shape` 侧无 `kind === 'solid'` 消费者（§4.2 改动半径）；`isWireLike` 提供兼容入口；按 minor 记入 CHANGELOG |
| `getShapeKind` 若落在 `shape.ts` 会与 `brep/` 成环 | 编译期循环依赖，构建失败 | 落点固定为 `shape-kind.ts`（§5.2 约束 1）；P1 出口跑 `madge --circular` |
| 快照与解析结果不一致（构造器写错档位） | 过线后（worker / 存盘）kind 错，2D 被当实体消费 | 运行期一律以 `getShapeKind` 为准并覆盖字段；P1 出口断言过线后快照不变 |
| mesh 链的 kind 靠槽推断、无内核校验 | 推断规则写错就一路错到底 | 规则只有两条（`meshFace`→`face`、`meshSolid`→`solid`），且 §8 双链对拍逐终端比对 |

回滚：`kind` 扩容与 R6/R7 相互独立——把构造器改回 `'solid'` / `'curve'` 即退回现状，消费规则不受影响；`KeepDeclaration.kept` 缺省 true，`hide()` 不写即无行为变化。

---

## §11 明确不做

- 不照抄 brepjs 的 phantom 维度参数 `D extends '2D' | '3D'`：它是纯类型层构造（`dimensionTypes.ts:31` 明说运行时没有生产者），faijs 要的是运行期可判的 `kind`，再加一个"只有编译器知道"的轴没有收益。体积性由 `kind` 派生。
- 不把 `vertex` / `shell` / `compsolid` 挡在类型外（它们在类型里，§6 决策 5），也**不给没有生产者的档位编造行为测试**——只留映射与兜底。这与 `'shape2d'` 的区别见 §5.2。
- 不在每个 op / 构造出口手写 `kind`：只留 `getShapeKind` 一个入口（brepjs 同款），否则单一真相会被拆成 N 个声明点。
- 不改实体侧消费语义（含 `error` 档释放）。
- 不动 mesh 链的几何能力（已冻结）：只是让网格链的面 / 线**如实标注**自己的 kind。
- 不引入"消费即深拷贝"或引用计数。
- 不加 `show()` / `unhide()`（§5.4）：`keep()` 已表达"可见"，被消费的实体没有可见性可言。
- 不加"只隐藏不保留"的 `cad.*` 命名空间形态：声明一律是变量上的独立语句（`cad.keep(a)` 继续报错）。
- 不支持链式 `.keep()` / `.keepHidden()` / `.hide()`（第四轮撤回）：声明是语句级、只认变量 receiver，`cad.subtract(a, b).keep()` 继续报 `E_STATEMENT`。
- 不引入 op 级 `product` 声明（§4.2 v1 作废）。

---

## 附录 附带发现（超出本方案范围，未诊断）

`sketchOnFace({ on: base, face: '>Z' })` + `extrude` + `union(base, boss)` 的产物体积异常：`base` 单独量是 40×40×10 / V=16000，并集后 `part` 报 10×10×6 / V=60（`17v/6f`）。加与不加 `base.keep()` 结果相同，故与消费语义无关，另行登记 triage。