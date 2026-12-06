# 草图求解改为静态触发的算子（约束为空即按原样使用）

> **faijs 的设计宗旨（用户原话，本文所有取舍的判据）**：
>
> 「方便调用方在不看 api 文档的情况下写代码。尽量兼容各种写法，只要不产生歧义。我希望 faijs 是用来表达建模的，不是用来执行某条机器指令的。」
>
> 由此推得三条：宁可多接受一种等价写法，也不为“规矩整齐”拒绝它；报错只留给**真歧义**与**真错误**（传了一个用不上的参数不算错误，最多给警告）；不要求调用方记住内部概念——op 还是 builder、谁调谁、求解器在哪一步被装载，都是实现细节。

> 2026-12-06｜状态：设计已定，待实施
> 相关：`docs/sketch-contract.zh.md`（草图契约，落地时同 PR 更新）、`packages/core/src/sketch/op.ts`、`packages/core/src/sketch/faces.ts`、`packages/core/src/sketch/solve.ts`
> 对标：CadQuery `Sketch`（约束是显式 `solve()`，`rect()` / `circle()` / `assemble()` 全程不碰求解器）
> 命名：该 op 的正式名是 **`cad.createSketch`**，`cad.sketch` 为弃用别名（见 §12.1）；正文为对照现有代码沿用旧名，指的都是同一个 op。

---

## §0 用户原话

> 为何 cadquery 有两套草图相关的 api，是否是因为其中一个不需要约束求解？faijs 是否可以采用类似的设计？

> 好的，把上面的想法写出一份设计文档，放在 ../faijs 项目。就是：把求解改成静态触发的算子，不做运行时回退。

> 你的理解完全错误。请在文档开头写明，faijs 的设计宗旨是，方便调用方在不看 api 文档的情况下写代码。尽量兼容各种写法，只要不产生歧义。我希望 faijs 是用来表达建模的，不是用来执行某条机器指令的。

> 2026-12-06 追加轮次（角度单位改造，逐字）：
>
> > faijs其他地方都是默认角度，为何revolve里默认弧度？
>
> > 这样，我有一个想法，首先faijs默认角度，这是全局默认设置。但是也支持传递弧度。
> > 用户可以有两个选择：
> > 1. 主动声明量纲为弧度
> > 2. 系统自动识别，我记得之前有个需求是如果参数是带PI的常量表达式，自动判断为弧度。
> > 请先确认这个功能存在。我现在要扩充这个功能。
> > 如果传递的数值，在e-6位的精度下，小数点后3位之后不为零，且绝对值小于2*PI，则判定为弧度。因为人类用角度，最多到小数点后一位，两位几乎没见过，3位判定为弧度几乎不会有问题。
> > 你认为是否可行？
>
> > 1.571， 按照我的新规，必然是弧度啊。它的小数点后第三位不为0呀。
>
> > 这么写更清楚，小数点后第三位开始，只有有不为0的，就是弧度。在e-6精度下。只要3456任意1位不为0，就是弧度
>
> > Math.PI / 180， 这是你臆想出来的案例，真实世界有这么写的吗，什么场景，代表什么含义？
> > 而且判断位弧度，毫无问题。这么小的数值，必然是弧度。
>
> > 虽有带有agnle这个维度的参数，在调用时做一次判断，是否可行？性能成本大吗？
>
> > 那就不改运行时。现在的带PI自动判断弧度，是实现在哪里的？
>
> > 先把这份改造方案也写进去。同时，你需要看revolve的其他调用方是否默认弧度。我记得可能有些第三方默认是弧度，如果更改了revolve方法的默认值，要把它的所有调用方搞清楚。同时你去查查，是否还有其他地方默认弧度，比如草图约束之类的地方。
>
> > 可折叠裸数字按数值判据 也应该警告。
> >
> > 此外，你最初分析写的A/B/C三类问题，也更新到文档。

第二条原话是对第一条初稿的直接纠偏：初稿把“同一能力的多种写法”当成成本，按“减少 API 表面”去否定对称性——那是机器指令的判据，不是建模表达的判据。本文档按纠偏后的宗旨重写取舍。

追加轮次的取舍：用户裁定角度基准是**度**，弧度必须显式声明或由系统按规则识别；`cad.revolve` 的弧度默认值是 brepjs 遗留、不是有意设计（§13.3）。本章方案不改运行时，只在静态发射链上扩充现有 PI 识别（§13.5）。

本文只写方案，不含代码改动。落地时的接口契约以 `docs/sketch-contract.md` 为准。

---

## §1 目标与非目标

**目标**

1. 让「有没有约束」成为**执行前就能确定**的静态事实：没有约束的草图**不实例化 planegcs**，几何按作者给的坐标直接用。
2. 保持产物逐字一致：同一个草图，走不解算路径与走求解路径必须给出相同的轮廓与相同的面（由测试对拍证明，不由运行时双跑保证）。
3. 消灭「零约束草图也必须先有 wasm」的失败面：小程序/鸿蒙等没有 planegcs 资产的环境也能出草图；有约束时才需要求解器，报错也只在这种情况下出现。

**非目标**

- 不引入 CadQuery 的保留式 `Sketch` 对象（可编辑模型在宿主侧，`sketch-store` 已经是那个角色）。
- 本文不改脚本面语法（位置参数、图元引用、链式终端这些属于独立改动，判断口径见 §12）；`cad.sketch` / `cad.beginSketch` 的参数与产物形态在本文范围内保持不变。
- 不改 planegcs 版本、不改 `canonical.ts` 的几何/约束联合类型、不删求解器。
- 不做「求解失败就退回不求解」这类运行时回退（项目红线：BREP/mesh、拓扑来源、求解与否都必须是静态判定）。
- 不在库里再实现一套约束求值器来「验证隐式约束是否满足」——那等于复制 planegcs 的职责。

---

## §2 现状事实（本轮源码核对）

| 事实 | 证据 |
|:--|:--|
| `cad.sketch` 在参数校验后**第一件事**就是解析求解器，哪怕约束为空 | `packages/core/src/sketch/op.ts:301` `const solver = await resolveSolver()` |
| 构面入口**无条件**求解 | `packages/core/src/sketch/faces.ts:147` `const outcome = await solveSketch(geoms, constraints, opts)` |
| 契约里其实已经写了「无约束等价于 cad.profile」 | `op.ts:136` JSDoc：“a constraint-free sketch is equivalent to `cad.profile` usage” |
| 契约里已经有两条脚本面入口：一条求解、一条不求解 | `docs/sketch-contract.zh.md` §1（`cad.sketch` / `cad.profile`+`cad.sketchOn*`） |
| `SolveStatus` 只有 solved / underconstrained / redundant / conflicting / failed | `packages/core/src/sketch/canonical.ts:116-126` |
| 宿主把求解状态原样透传给徽标，`dof` 是唯一自由度来源 | `packages/app/src/engine/sketch/solve-status.ts` |
| 编辑期诊断走独立指令 `solveSketch`，同样要求求解器 | `packages/platform/src/execution/sketch-host.ts:7`、`protocol.ts` 的 `solveSketch` |
| 各端注入点：web worker / weapp worker / iOS / Android；鸿蒙 `rawfile` 只有 occt 与 smlib 两份 wasm | `platform/src/web/faijs-worker-bootstrap.ts:141`、`weapp/src/worker/planegcs.ts`、`ios/.../ShellRuntime.swift:339-361`、`android/.../ScriptRuntime.kt:475-486` |

CadQuery 侧的对照（源码核对）：`Sketch.solve()` 只收集 `LINE` / `CIRCLE` 的 DOF 喂 `SketchConstraintSolver` 并写回 **edges**；`rect()` / `circle()` / `polygon()` / `importDXF()` 直接 `Face.makePlane` 之类造面，`assemble()` 走 `Face.makeFromWires`，**都不经过求解器**。约束是显式 `constrain()` + 显式 `solve()`，且官方仍标注 experimental。

结论：CadQuery 的分野不是「两套 API」，而是**几何构造层永远不依赖求解器，约束是可选层**。faijs 目前把这两层焊死在了同一条入口上。

---

## §3 设计原则

**第 0 条：宽容优先。** 一条规则该不该存在，判据不是「它是否严格」，而是「不读文档的调用方能不能猜对」。同一个意图有多种写法就都接受，只要解析结果唯一；不为整齐而拒绝，也不为省事而引入第二种含义。

1. **静态判定**：分支条件只看约束集是否为空（`constraints.length === 0`），不看运行时结果、不做能力探测、不做 try/catch 回退。
2. **单一分叉点**：分叉只发生在 `sketchFaces` 一处，`cad.sketch`、`cad.beginSketch().build()`、宿主诊断、测试全部经过它，不允许各入口各自判断。
3. **同一条几何路径**：不解算路径不是第二套构面实现，而是把 solve 之前/之后的步骤拆开复用（`extractContours` → `buildSketchOnPlaneWith`）。
4. **状态不伪造**：跳过的草图不许报 `solved`，也不许拿 `underconstrained` 冒充；新增独立状态并让宿主显式渲染。
5. **只由显式约束触发**：`shapes` 展开出来的隐式约束（rect 的 4 coincident + 2 H + 2 V 等）**不**触发求解——它们按构造成立；正确性由对拍测试钉住，不靠运行时残差检查。

---

## §4 判定规则

```ts
/** 执行前唯一判定：约束集为空 → 按原样使用；非空 → 求解。 */
export type SolveMode = 'as-authored' | 'solve'

export function solveModeOf(constraints: readonly SketchConstraint[]): SolveMode {
  return constraints.length === 0 ? 'as-authored' : 'solve'
}
```

- 判定输入是**合并之后**的约束集：`expandShapes` 产生的隐式约束必须先从集合里剔除，再判断用户是否真的写了约束（详见 §5 的顺序调整）。
- 只要用户写了约束（哪怕是一条 `horizontal` 作用在本来就水平的线上），**一律求解**——可预测优先于聪明。
- `external` 只被求解器消费：约束为空时它**没有任何作用**。**产物按原样、不报错，但必须发一条警告**（`sketch:external-unused`）——静默忽略会让“忘了写约束”无从发现，报错又要求调用方先读过文档；警告是唯一既不失败、又不掩盖的形态。警告走诊断通道，不影响结果。
- 为什么不按「隐式约束已满足就跳过」判定：那需要一套与 planegcs 等价的约束求值器，属于重复实现，且会引入两套数值口径。

---

## §5 数据流与改动点

### §5.1 新的执行顺序（`op.ts` 的 `brep`）

1. `assertSketchParams`（不变）
2. `normalizeShape` 语法糖归一（不变，必须在角度换算之前）
3. `anglesToRadians`（不变）
4. `expandShapes` → `{ geoms, constraints, subtractRanges }`
5. `resolveConstraintRefs` 解句柄引用 → `userConstraints`
6. **判定**：`userConstraints.length === 0` → `'as-authored'`
7. `'as-authored'`：直接 `shapeFromGeoms(geoms, { as, plane, expectHoles })`，**不调用 `resolveSolver()`**
8. `'solve'`：`resolveSolver()` → `sketchFaces(geoms, [...implicit, ...user], opts)`（现状）

关键变化：把第 6 步挪到第 2 步之前不是必须的，但 `resolveSolver()` **必须**从入口第一行挪到第 8 步——否则零约束草图依旧先炸在求解器上。

### §5.2 `faces.ts` 拆分（同一条几何路径）

```ts
// 由 canonical 几何直接构面：extractContours → buildSketchOnPlaneWith → 孔校验
export function shapeFromGeoms(
  geoms: SketchGeom[],
  as?: 'face' | 'wire',
  plane?: SketchParams['plane'],
  expectHoles?: boolean,
): Shape

// 现有入口保留：先校验 outcome，再走 shapeFromGeoms(outcome.geoms, ...)
export function shapeFromSolved(outcome: SolveOutcome, as?, plane?, expectHoles?): Shape
```

`shapeFromSolved` 内部除收敛校验外**只剩一行**转调 `shapeFromGeoms`，保证「解算」与「不解算」共用同一段轮廓抽取、平面放置、孔包含校验（`E_SKETCHC_NO_CONTOUR` / `E_SKETCHC_SUBTRACT_NOT_CONTAINED` 两条错误对两条路径同时生效）。

### §5.3 `sketchFaces` 分叉

```ts
export async function sketchFaces(geoms, constraints = [], opts?) {
  if (solveModeOf(constraints) === 'as-authored') {
    return shapeFromGeoms(geoms, opts?.as, opts?.plane, opts?.expectHoles ?? false)
  }
  const outcome = await solveSketch(geoms, constraints, opts)
  opts?.onDiagnostic?.(outcome)
  return shapeFromSolved(outcome, opts?.as, opts?.plane, opts?.expectHoles ?? false)
}
```

### §5.4 `solveSketch` 的短路（诊断入口也同一条规则）

`solve.ts` 的 `solveSketch(geoms, constraints, opts)` 在 `constraints.length === 0` 时直接返回：

```ts
{ geoms, converged: true, status: 'as-authored', dof: -1,
  problemConstraints: [], droppedConstraints: [], reason: undefined }
```

不投影到 FCStd、不装载求解器。这样编辑期徽标指令（platform 的 `solveSketch`）与执行期行为是同一个事实，不会出现「执行不解算、徽标却要求求解器」的分裂。

### §5.5 诊断转发条件

`op.ts` 现在写的是 `if (outcome.status !== 'solved') diagnosticSink?.(outcome)`。新状态加入后必须改成白名单：

```ts
const DIAGNOSTIC_STATUSES = new Set(['underconstrained', 'redundant', 'conflicting', 'failed'])
```

`'as-authored'` 不是诊断，不进 sink，否则宿主的「欠约束 / 冲突」提示条会被无约束草图刷屏。

---

### §5.6 草图链的终端算子（现状只有 extrude，必须补齐）

现状：builder 只注入了一个终端 `sk.extrude()`（`sketch/builder.ts:69`、`api/sketch-builder.ts:135`）。`revolve` / `sweep` / `loft` 都是独立 op，草图链上必须先 `await sk.build()` 再手工接，等于逼调用方知道“先构面、再选 op”。

要求：链条直接支持四类终端，**几何效果**与同名 op 一致（同一个可调用体，不另开几何路径）；参数单位与缺省轴按草图语义由终端决定，不照搬同名 op 的参数口径：

| 终端 | 等价写法 | 缺省规则 |
|:--|:--|:--|
| `sk.extrude(10)` / `sk.extrude({length, upTo?, direction?})` | `cad.extrude(await sk.build(), …)` | 沿草图平面法向；已有 |
| `sk.revolve(360)` / `sk.revolve(360, [0,0,1])` / `sk.revolve({angle, axis, at})` | `cad.revolve(await sk.build(), …)` | 终端收**度**、内部转弧度再调 `cad.revolve`（**不是**照搬它的弧度口径，见 §13.1）；`axis` 缺省 = 草图局部 X 轴过草图原点，理由：`revolve.ts:130-138` 要求截面平面含旋转轴，XY 草图绕全局 Z 会退化报 `E_REVOLVE_ZERO_THICKNESS` |
| `sk.sweep(spine, config?)` | `cad.sweep(await sk.build(), spine, config)` | `spine` 可为 `cad.wire`、边选集合、或另一张草图的 `build()` 产物 |
| `sk.loft(others, opts?)` | `cad.loft([await sk.build(), ...others], opts)` | 本草图是**第一截面**，`others` 按给出顺序排在后面；元素可为 builder、面、或其数组 |

`sk.revolve` 的两条补充：

- named plane / 显式 frame：`build()` 只返回 `Shape`、**不带 plane 信息**；终端必须在 `build()` 之前从 builder 持有的 frame 解析局部 X 轴，不许“从 Shape 反推平面”。
- 措辞不得写「与 `cad.revolve` 单位一致」或「参数语义完全一致」——正确说法是「几何效果一致，单位与缺省轴由终端按草图语义转换」。初稿写反的事实错误见 §14-A1。

配套规则：

- 终端互斥：任一终端调用后 builder 关闭，再加图元报 `E_SKETCH_BUILDER_BUILT`。
- `as:'wire'` 的草图调四类终端一律报 `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`（都需要闭合截面；开放的 wire 只能当 `sweep` 的 spine 用）。
- `loft` 的 `others` 里若给的是未 build 的 builder，由终端内部替你 build——不要求调用方记得“先 build 再传”。
- 终端只做「构面 + 调用对应 op」，不复制任何几何逻辑；`others` 的构面同样走 `build()`。

实现面：`createSketchBuilder(build, options, terminals)` 第三个参数从单个 `extrudeFace` 改为终端表 `{ extrude, revolve, sweep, loft }`，`api/sketch-builder.ts` 注入四个 op。测试要求每个终端两条：几何断言（体积/包围盒/面数）+ 与“手工 `build()` 后调同名 op”的逐字对拍（同一 mesh/shape checksum）。

---

## §6 接口契约变更

### §6.1 `SolveStatus` 新增一项

| 值 | 含义 | `converged` | `dof` |
|:--|:--|:--|:--|
| `'as-authored'` | 约束集为空，几何按作者坐标原样使用，**未经过求解器** | `true` | `-1`（未知，禁止编造） |

原有五项语义不变。`SolveOutcome` 结构不变（不新增字段）。

宿主要求：

- `solve-status.ts` 这类透传映射**不用改代码**，但 UI 文案必须新增一支：`'as-authored'` → 「无约束（未求解）」，不能显示成「欠约束」也不能显示成「完全定义」。
- 解析 DOF（例如「随手画的矩形剩 4 个自由度」）属于新增几何算术（按图元计 DoF、扣约束），**不在本文范围**；在它落地之前，零约束草图的 `dof` 一律 `-1`，徽标不显示数字。

### §6.2 不新增错误码

**初稿曾设计 `E_SKETCHC_EXTERNAL_WITHOUT_CONSTRAINTS`（约束为空却给了 `external` 就报错），按宗旨否决。** 理由：它不是歧义，是“参数当前没有作用”；把它变成失败，等于要求调用方先知道一条内部规则——正是“必须读文档才能写对”的反面。正确行为是接受、忽略、产物与不带 `external` 时逐字相同。

同理，`'as-authored'` 也不是错误状态：零约束草图是一个正常建模结果，不是“没求成”。

### §6.3 警告通道（`external` 空约束用）

现有 `setSketchDiagnosticSink` 只收 `SolveOutcome`，不够表达“参数层面的提醒”。把它扩成 discriminated union，宿主按 `kind` 分流：

```ts
type SketchDiagnostic =
  | { kind: 'solve'; outcome: SolveOutcome }
  | { kind: 'warning'; code: 'sketch:external-unused'; message: string }
```

规则：`warning` 永不改变返回值、永不触发失败；宿主可以 toast/日志，不许当成错误弹窗。`as-authored` 仍不是诊断，不进通道。

### §6.4 不新增脚本面 API

`cad.beginSketch().moveTo().lineTo().close().build()` 天然无约束，自动落进 `'as-authored'`；`sk.constraint(...)` 一旦被调用就变成 `'solve'`。语法、示例、手册都不需要改，只在 `docs/sketch-contract.zh.md` §1 的两入口表里补一列说明。

---

## §7 与 CadQuery 的对应关系

| CadQuery | faijs 现状 | 本文之后 |
|:--|:--|:--|
| `Sketch.rect()` / `circle()` / `assemble()`（不求解） | 无对应：`cad.sketch` 全部求解 | `cad.sketch`（约束为空）/ `cad.beginSketch` 笔链 → `'as-authored'` |
| `Sketch.constrain(...).solve()`（显式求解） | 任何 `constraints` 都自动求解 | 不变，`constraints` 非空即求解 |
| `Workplane.moveTo().lineTo()`（立即式 wire） | `cad.beginSketch` 笔链 + `cad.wire` | 不变 |
| 保留式 `Sketch` 对象（tags / selection / sites） | 宿主 `sketch-store` 承担 | 不变（非目标） |

一句话：本文不是「加第二套 API」，而是把已经存在的第二条路径（`cad.profile`）接回 `cad.sketch` 的入口，让求解器回到它该在的位置——**约束层**。

---

## §8 影响面

| 位置 | 影响 | 动作 |
|:--|:--|:--|
| `packages/core/src/sketch/op.ts` | 求解器解析位置、诊断白名单、`external` 的接受 + 告警、op 改名 | 改 |
| `packages/core/src/sketch/faces.ts` | 拆 `shapeFromGeoms`；`sketchFaces` 分叉 | 改 |
| `packages/core/src/sketch/solve.ts` | 空约束短路，返回 `'as-authored'` | 改 |
| `packages/core/src/sketch/canonical.ts` | `SolveStatus` 联合类型 | 改（+类型文档） |
| `packages/core/src/sketch/builder.ts` | 终端表（extrude/revolve/sweep/loft） | 改 |
| `packages/core/src/api/sketch-builder.ts` | 注入四个终端 | 改 |
| `packages/core/src/sdk.ts` | `defineOp` 支持 `deprecated` / `aliasOf` | 改 |
| `scripts/gen-skill-docs.ts` | 过滤 deprecated 名字 | 改 |
| `docs/sketch-contract.zh.md` / `.md` | §1 两入口表、状态表、终端表 | 改（与代码同一提交） |
| `packages/app`（`solve-status.ts`、徽标文案、codegen 输出名） | 新状态渲染；新脚本名 `createSketch` | app_faicad 侧跟进 |
| weapp / iOS / Android / 鸿蒙 | 无资产环境可跑零约束草图 | 仅验证，不改注入逻辑 |
| `dim-spec` / 手册生成 | 参数面不变（新增终端不改 dim-spec） | — |

---

## §9 测试计划

### §9.1 核心单测（`packages/core/src/sketch/`）

1. **求解器不得被装载**：`setSketchSolverInitFn(() => { throw new Error('E_TEST_SOLVER_MUST_NOT_LOAD') })`，然后 `cad.sketch({ shapes: [{ kind: 'rect', w: 60, d: 40 }] })` 必须成功，且面数 / 面积为期望值。
2. **对照证明门是真的**：同一条注入下，`constraints: [{ kind: 'length', of: { tag: 'g0.0' }, value: 80 }]` 必须抛 `E_TEST_SOLVER_MUST_NOT_LOAD`（证明上面的成功不是「注入没生效」）。
3. **笔链**：`beginSketch('XY').moveTo(0,0).lineTo(40,0).lineTo(40,20).lineTo(0,20).close().build()` 在无求解器环境成功。
4. **`external` 空约束**：必须成功；产物与不带 `external` 时逐字相同，且诊断通道上恰好收到一条 `sketch:external-unused` 警告（不报错、不静默）。
5. **`solveSketch` 短路**：空约束时返回 `status:'as-authored'`、`dof:-1`，且不抛 `E_SKETCHC_NO_WASM`。
6. **诊断白名单**：`as-authored` 不进 `setSketchDiagnosticSink`；`underconstrained` 进。

### §9.2 等价性对拍（本设计的核心证据）

对每个语义图元各跑两条路，逐项比较：

- 路径 A：`shapes` + `constraints: []` → `'as-authored'`
- 路径 B：同一 `shapes` + 人为一条恒真约束（如 `horizontal` 作用在已水平的边上）→ planegcs 求解

比较项：`extractContours` 的段序列（长度按 1e-9 容差）、面数、面积、mesh 校验和。覆盖：`rect` / `roundedRect` / `circle` / `ellipse` / `polygon` / `slot` / `trapezoid` / `polyline` / 笔链（含 `arcTo`）/ `close` 补线 / `hole: true`。

**任何一项不一致都说明求解器在零约束时仍做了归一化**（圆弧方向、退化处理等）。处理方式是：把该归一化前移到 `expandShapes` / `contour`，**不允许**为某一个图元单独保留「仍然求解」。

### §9.3 环境门

- weapp / 鸿蒙：`rawfile` 不含 `planegcs.wasm` 的构建里，零约束草图必须成功，带约束草图必须报 `E_SKETCHC_NO_SOLVER`（错误信息里点明「该宿主未注入求解器」）。
- web / mweb / iOS / Android：两条路径都跑，产物一致。

---

## §10 落地阶段

| 阶段 | 内容 | 出口条件 |
|:--|:--|:--|
| S1 | `solveModeOf` + `shapeFromGeoms` + `sketchFaces` 分叉 + `op.ts` 顺序调整 + `SolveStatus` 扩展 | §9.1 全绿 |
| S2 | 等价性对拍（§9.2）逐图元补齐 | 全绿；发现差异则先前移归一化再继续 |
| S3 | `solveSketch` 短路 + 诊断白名单 + `sketch-contract` 双语文档更新 | 文档与代码同一提交 |
| S4 | 终端表：`revolve` / `sweep` / `loft` 接进 builder（§5.6），逐个与手工 op 对拍 | §5.6 的每个终端两条测试全绿 |
| S5 | 改名 `createSketch` + `deprecated`/`aliasOf` + 生成器过滤 + 弃用门禁 + 退役旧清单（§12.1/§12.2） | `docs/**` 与生成产物中不再出现旧名 |
| S6 | app_faicad 侧徽标文案、`solve-status` 与 codegen 输出名适配 | 编辑期徽标不再把零约束草图显示为求解结果；新语句输出 `createSketch` |

版本号走 `npm run set-version -- <新版本>`，不手改；app_faicad 侧按 `update-faijs` 流程升级。

---

## §11 风险与红线

- **风险：求解器在零约束时仍在做归一化。** 这是本设计唯一的真风险，靠 §9.2 对拍暴露；处理原则是「把归一化搬到上游」，而不是给某个图元开例外或加运行时回退。
- **风险：宿主把 `'as-authored'` 当 `solved` 用。** 红线：不许为了少改 UI 就把新状态映射成 `solved`——那会让「零约束」和「完全定义」在界面上变成同一件事。
- **红线：禁止 try/catch 回退。** 不允许「先尝试求解，失败再按原样构面」；求解器缺席在 `'solve'` 路径上必须直接失败并说明原因。
- **红线：`external` 的忽略必须是语义等价的。** 约束为空时允许忽略，但必须发 `sketch:external-unused` 警告；一旦有约束，`external` 必须真的被消费，不允许“参数收下了、实际丢掉了”。
- **红线：不复制约束逻辑。** 不在 core 里写第二套「隐式约束是否成立」的求值器；隐式约束的正确性由构造成立 + 对拍测试保证。

---

## §12 附录：被本条宗旨改写的判断

初稿曾用「只会增加语法表面、不会增加能力」为由，否决把 `cad.sketch` 与 `cad.beginSketch` 的能力对齐。按 §0 的宗旨，这个判据不成立——**「多种等价写法」本身就是目标，不是成本**。逐项改写如下：

| 项 | 初稿判断 | 按宗旨的判断 |
|:--|:--|:--|
| `cad.sketch` 接受位置参数 | 反对（语法表面） | **接受**：只要解析唯一即可；不读文档的调用方先验就是位置参数 |
| `cad.sketch` 接受图元引用表达式 | 反对（tag 已够） | **接受**：与 tag 并存即可，优先级必须唯一（显式引用 > tag），不是二选一 |
| `cad.sketch(...)` 直接链 `.extrude()` | 反对（两句话等价） | **接受**：建模意图是「这块草图拉成体」，一句话表达比两句更贴近意图 |
| builder 支持 `external` | 列为“当前缺口” | **仍是缺口，且优先级提高**：这是唯一一条“不补就必须换入口”的路径 |
| builder 支持 `geoms` | 有意保留的缺口 | **按需补**：等出现存量脚本必须在 builder 里重放的场景再做，理由不再是“不划算”，而是“暂无调用方” |
| `external` + 空约束报错 | 报错 | **接受并忽略**（见 §4、§6.2） |

判断口径统一为一句：**这条改写是否让「不读文档的人」少猜一次？** 是就做，否就不做；不再以“写法数量”作为否决理由。

### §12.1 命名决定（2026-12-06）

- 该 op 的正式名定为 **`cad.createSketch`**；本文正文里出现的 `cad.sketch` 一律指同一个 op。
- **`cad.sketch` 标记为 deprecated，但不删除、不报错、`check` 照样通过**——按宗旨，弃用是文档与提示词层面的事，不是拒绝执行的理由。存量脚本、生成代码里的旧名继续可用。
- `cad.beginSketch` 不变（它是“分步画”的动词入口，与 `createSketch` 的一次成型不冲突）。
- `cad.profile` / `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` 本轮不动；后续若要归一，方向是让 `createSketch` 接受 `contours` 与 `plane` / `on`，旧名作为别名转发。

### §12.2 弃用名必须对“新用户”不存在（检查结果，2026-12-06）

要求：文档输出里不出现 `sketch`，新用户/新模型只应看到 `createSketch`。实测当前**会泄漏，且没有任何机制拦住**：

| 位置 | 现状 | 影响 |
|:--|:--|:--|
| `docs/ops-api-inventory.zh.md` §3.29 | 仍有一条 `` ### 3.29 `sketch` ✅ `` | 人/模型直接看到旧名 |
| `scripts/gen-ops-api-inventory.ts` | 文件头 `@deprecated 2026-10-08`，已从门禁摘除；清单是死产物 | 旧名不会自动消失，也不会被检查发现 |
| `scripts/gen-skill-docs.ts` | 扫描 `packages/core/src/sketch` 的 JSDoc 生成 API 参考（产物由 ai-gateway 组装），全文件**没有 deprecated 过滤**（grep 无命中） | 旧名会进入给模型看的技能文档 |
| `packages/core/src/sketch/op.ts` | `SKETCH_OP_NAME = 'sketch'`，`@example` 全部教旧名 | 生成文档的主名与示例都是旧名 |
| `packages/core/src/sdk.ts` | 没有 `deprecated` / `alias` 字段 | 无法表达“规范名 + 弃用别名” |

落地方案：

1. `defineOp` 增加 `deprecated?: string` 与 `aliasOf?: string`；规范名 `createSketch`，`sketch` 作为同一可调用体的别名注册（脚本继续可执行）。
2. `gen-skill-docs.ts` 只按规范名输出；deprecated 名字不单独成条，别名至多在一句“renamed to `createSketch`”里出现。
3. `op.ts` 的主名、`@example` 全部改成 `createSketch`；旧名只保留在迁移说明里。
4. `docs/ops-api-inventory.*` 随停用的生成器一起退役（或重生成时跳过 deprecated），不手工改。
5. 新增门禁 `check-deprecated-names-not-documented`：断言所有 `deprecated` 名字不出现在 `docs/**` 与生成的 skill 文档产物里，防止回潮。

---

## §13 角度单位：默认度、静态扩充自动识别弧度

> 本章是用户追加轮次（见 §0）的产物。**角度基准是度，这是全局默认设置**；弧度有两条入口：显式声明（`* RADIAN` / 含 `Math.PI` 的表达式），以及本章新增的**数值特征自动识别**。不改运行时。

### §13.1 现状事实（本轮源码核对）

| 事实 | 证据 |
|:--|:--|
| 全局角度基准是度 | `units.ts:12,11` `angle: degree`；`DEGREE = 1`、`RADIAN = 180/π`（`:345-346`） |
| PI 自动识别**已存在**，且完全在静态发射链 | `metadata-extractor.ts:728` `isRadianSource`（含 `Math.PI` 且无 `RADIAN`/`DEGREE`）→ `:761` 登记 `radianWraps` 区间 → `radian-wrap.ts:27` `applyRadianWraps` 包 `(<源>) * RADIAN` → `runtime.ts:1402/1532` 发射前调用 |
| 运行时**没有**任何角度判据逻辑；`RADIAN` 只是参与一次普通乘法 | `radian-wrap.ts:9-13` 明确「为什么在文本层改、不改 AST」；`runtime.ts` 的调用点都是发射前 |
| 裸数字当前按度读 + 警告 | `metadata-extractor.ts` 的 `checkDim`（R2：裸数字进 `dimWarnings`，按槽位基本单位读）；`parse-error.ts` `E_DIM_BARE_NUMBER` 已只作警告码 |
| 显式单位与裸数字在运行时不可区分 | `DEGREE = 1`、`RADIAN = 180/π` 都是纯数字，求值后 `1.5708` 与 `1.5708 * DEGREE` 同为数字 1.5708 —— 这正是**不改运行时**的根本理由 |
| `cad.revolve` 的 `angle` 是弧度、缺省 `2π` | `api/revolve.ts:117-124,164` JSDoc「兼容 brepjs 语义」；`brep-operations/sweepFns.ts:9` `angle(radians, default 2π)` |

### §13.2 数值判据（用户裁定口径）

```ts
/** 静态可折叠的裸数字角度实参：命中即按弧度解释（乘 RADIAN）。 */
function isRadianByValue(n: number): boolean {
  const a = Math.abs(n)
  if (!(a > 0) || a >= 2 * Math.PI) return false     // 0 例外；边界：|x| < 2π
  if (Math.round(a * 1e3) % 10 !== 0) return true     // 第 3 位小数非零（1.571）
  return Math.round(a * 1e6) % 1000 !== 0             // 第 4~6 位任意非零（1.5708）
}
```

> **实施修正（2026-12-06，落地时发现）**：初稿把判据写成「`Math.round(a*1e6) % 1000 !== 0`」并声称
> `1.571` 命中——算术上不成立（`1571000 % 1000 === 0`），而初稿自己的例子表要求 `1.571` 判弧度。
> 落地版按「第 3 位小数起有非零数字」拆成两步：先看第 3 位（覆盖 `1.571`），再看第 4~6 位
> （覆盖 `1.5708` / `1.570796` / `0.785398`）。例子表全部满足，`1.5` / `1.57` / `2` 仍判度。

- `1.571`（第 3 位非零）、`1.5708`（第 4 位）、`1.570796`（第 4/5/6 位）→ **弧度**。
- `1.5`、`2`、`1.57`、整数与至多 2 位小数 → 度（默认）。
- `0` → 度／弧度同值，沿用既有 0 例外，不进判据。
- `|x| ≥ 2π` 的弧度（如 `4π ≈ 12.566`）**不识别为弧度**——这是 `|x|<2π` 的必然结果，多圈旋转必须用 PI 表达式或 `* RADIAN` 显式写。文档与警告文案要写明。
- **命中必须警告（用户追加裁定）**：数值特征是启发式猜测，登记 `radianWraps` 的同时往 `ctx.dimWarnings` 推一条 `E_RADIAN_INFERRED`（进既有 `infos/warnings`，不阻断、不改产物）；含 `Math.PI` 的结构证据无歧义，维持现状不警告。文案见 §13.5。

### §13.3 `cad.revolve` 调用方全清单（是否默认弧度）

用户关切：改 `revolve` 默认值要先搞清楚所有调用方。核对结论——**脚本面只有一处默认弧度，且它不被任何第三方库直接调用**；各层口径如下：

| 层 | 入口 | 单位 | 调用方 / 证据 |
|:--|:--|:--|:--|
| 脚本面 op | `cad.revolve(face, {angle})` | **弧度**（缺省 2π） | 只在 core 测试脚本与 JSDoc 示例：`angle: 6.283185307179586` 等（`test/api/revolve-probe.test.ts`、`sweep-revolve-guard.test.ts`、`sketch-to-3d-e2e.test.ts`、`sketch-arc-ccw-gotcha.test.ts`、`edge-ref.test.ts`、`test/brep/engine/*`、`scripts/probe-a3-*.ts`、`api/revolve.ts:154`）。无 `.fai.js` fixture 调用 |
| 库面 compat 实现 | `revolveBrep`（`brep-operations/sweepFns.ts`） | **弧度**（缺省 2π） | 被 `cad.revolve` / generated `operations.ts` 包装；无独立外部调用 |
| L1 中立内核面 | `revolveVec(shape, center, direction, angleDeg)` | **度** | `dual-engine/api.ts` 明确「`rotate` 弧度、`revolveVec`/`draft`/`chamferDistAngle` **度**」；`occt-adapter.ts` 与 `brepkitKernel.ts` 同口径（内部对 OCCT `revolveVec` 再 `*π/180`） |
| raw 内核 | `kernel.revolve(shape, {point,direction}, angleRad)` | 弧度 | 仅 core/fasteners 的 probe 脚本与测试桩（`probe-revolve-*.ts`、`kernel-nut-probe.ts`、`engine-compat/harness.ts`） |
| 领域库 | `faijs-fasteners` `revolveProfile(profile, axis, angleRad)` | 弧度（本包内部口径） | 显式 `(angleRad * 180)/Math.PI` 后调 L1 `revolveVec`；调用方传 `2*Math.PI`/`TWO_PI`（`nut.ts`、`screw.ts`、`bearing.ts`、`washer.ts`、`holes.ts`） |
| 领域库 | `faijs-gears` `revolveProfile` / `features.ts` | 弧度（本包内部口径） | 同样显式转度调 L1 `revolveVec(..., 360)`（`bevel_gear.ts`、`features.ts`） |
| 兼容层 | `@faicad/faijs-cadquery` `Workplane.revolve(angleDegrees=360)` | **度**（CadQuery 语义） | `cq-compat-compare/node_modules/.../workplane.js:2683,2712`：`angleDegrees` → `(rad*180)/π` → `revolveVec` |

**结论：** 第三方默认弧度的是 **fasteners / gears 的自有 `revolveProfile(angleRad)`** 和**raw 内核 `revolve`**，它们都不经过 `cad.revolve`，本次改造零影响；`cad.revolve` 的弧度默认值若要改，只需改 `api/revolve.ts` + `sweepFns.ts` 两处，并同步上面那批 core 测试脚本里的 `6.283185…` 字面量。**本章不提议改它**——数值识别规则落地后，`cad.revolve(f, {angle: 1.5708})` 会被静态包成 `* RADIAN`，原样兼容；见 §13.5 的优先级链。

### §13.4 其他默认弧度的地方（全仓排查）

| 位置 | 单位 | 是否脚本面默认 | 处理 |
|:--|:--|:--|:--|
| `cad.revolve` / `revolveBrep` | 弧度 | **是**（唯一一处脚本面默认弧度） | 不改默认值，靠静态识别兼容（§13.5） |
| 草图 canonical 几何与约束（`canonical.ts:9-14`） | 弧度 | 否——脚本面经 `anglesToRadians` 换算一次（`op.ts:62-75,309-313`） | 不动。约束 `angle`/`arcAngle` 的 `value` 脚本面是度，进 canonical 是弧度 |
| `cad.rotate_euler`、`cad.wedge`、`cad.circleArc`/`ellipseArc`、`cad.profile` 弧角、`cad.boolean` 的 `simplifyAngularTolerance` | 度 | 否 | 全部 `dim: 'angle'`，已声明，见 `docs/sketch-contract.zh.md` §2.2 |
| 装配求解 `solve-tree.ts` `node.rotate.angle`、`api/assembly/solvers/*` | 弧度 | 否（内部数学量，`* DEG2RAD`） | 不动 |
| L1 内核 `rotate` | 弧度 | 否 | 不动（库面） |
| `angularDeflection` 三角化参数 | 弧度 | 否 | 不动（`unit-system-design.md` 明确不并入脚本面量纲体系） |
| `fasteners` / `gears` 内部角参数（压力角、螺旋角、扭转角等） | 弧度 | 否（第三方库自有口径） | 不动；它们自己显式 `*180/π` 转度调 L1 |

**结论：脚本面默认弧度只有 `cad.revolve` 一处**；草图约束与其余角度槽位都是「脚本面度、内部弧度、入口换算一次」，没有默认弧度问题。

### §13.5 改造方案：静态发射链扩充（不改运行时）

沿用 §13.1 的 PI 识别三步链，**只扩充第 1 步的判据**，登记与改写两步不动：

```
checkDim 里（expectedDim === 'angle'）：
  1. 显式单位（* DEGREE / * RADIAN）        → 原样，不登记
  2. isRadianSource（源码含 Math.PI）       → 登记 radianWraps（现状）
  3. 【新增】可折叠裸数字 ∧ isRadianByValue → 登记 radianWraps（同一区间机制）+ 推 E_RADIAN_INFERRED 警告
  4. 其余（含变量/不可折叠表达式）          → 默认度 + 既有警告
```

**优先级链（必须按此顺序，不可颠倒）**

1. 显式 `* DEGREE` / `* RADIAN` 优先——显式声明必须尊重，`1.5708 * DEGREE` 不能被数值规则覆盖；
2. 含 `Math.PI` 的常量表达式判弧度——`Math.PI / 180` 本身就是弧度值（0.01745…），判弧度**正确**，`x * Math.PI / 180` 是度转弧度的标准展开，同样判弧度；
3. 数值特征兜底——只作用于静态可折叠的裸数字；
4. 其余按度读 + 警告。

**数值判据的警告（用户追加裁定：命中也要警告）**

- 码：`E_RADIAN_INFERRED`（`ParseErrorCode` 新增成员），进 `ctx.dimWarnings`，经 `runtime.ts` 现有透传到 `infos` / `warnings`；**不新开通道、不阻断执行、不改产物**。
- 时机：在 `checkDim` 数值判据命中、登记 `radianWraps` 的**同一分支**推送，随后 `return`——同一次实参只出一条警告，不再走 `E_DIM_BARE_NUMBER`。
- 文案要点：点明「已按弧度解释」+「若本意是度请写 `* DEGREE`」+「要显式弧度请写 `* RADIAN`」，例如：`1.5708 in an angle slot is interpreted as radians by numeric heuristic; write 1.5708 * RADIAN to make it explicit, or 1.5708 * DEGREE if you meant degrees.`（实际实现用实参源码片段替换 `1.5708`）。
- 范围：只有数值判据命中才警告；`Math.PI` 表达式（结构证据）与显式 `* RADIAN` / `* DEGREE` 不警告；未命中的裸数字仍按既有 `E_DIM_BARE_NUMBER` 走「按度读」警告。
- 等价性：带警告的命中产物仍与显式 `* RADIAN` 逐字一致（§13.6 第 3 条），警告只影响提示，不影响几何。

**为什么只做静态、不做运行时**（用户 2026-12-06 裁定「不改运行时」）

- 运行时 `DEGREE`/`RADIAN` 都是纯数字，无法区分显式声明与裸数字（§13.1），数值规则若放到调用点会覆盖显式 `* DEGREE`；
- 静态判据能拿到源码形态（有无 `Math.PI`、有无单位常量），这是运行时没有的信息；
- 性能不构成理由：判据是几次浮点运算，但真正的成本在「统一入口要递归遍历 `paramDims`/`slotMap`/`spec`」——无需付这个代价。

**静态可达范围（须写进契约的边界）**

- 覆盖：字面量、可折叠常量表达式（现有静态折叠通道）。
- 不覆盖：变量、函数调用、外部输入（`let a = 1.5708; cad.revolve(f, {angle: a})` 按度读 + 警告）。
- 警告文案必须点明「若本意是弧度请写 `* RADIAN`」，让不可达场景有明确出路。

### §13.6 测试计划（静态判据，落在 `packages/core/test/lang/`）

1. `isRadianByValue` 表驱动：`1.571` / `1.5708` / `1.570796` / `0.785398` / `-1.5708` → 弧度；`1.5` / `2` / `1.57` / `0` / `6.5`（>2π） → 度。
2. 优先级：`1.5708 * DEGREE` 产物与不带规则时逐字一致；`1.5708 * RADIAN` 不被二次换算；`Math.PI / 180` 判弧度；`x * Math.PI / 180` 判弧度。
3. 发射链：**角度槽**传裸 `1.5708`，`radianWraps` 恰好登记一段，发射文本含 `(1.5708) * RADIAN`，产物与显式 `1.5708 * RADIAN` 逐字一致；同时 `dimWarnings` **恰好一条 `E_RADIAN_INFERRED`**，且没有 `E_DIM_BARE_NUMBER`。
   - **实施修正（2026-12-06）**：初稿这条写的是 `cad.revolve`，但 `cad.revolve` 的 `angle` **没有**声明 `dim: 'angle'`（它是 brepjs 兼容的弧度槽，§13.3 已裁定不改默认值）。给它补 `dim: 'angle'` 会让 `6.283185…` 这类既有弧度字面量按度读（≥2π 不进数值判据），把存量脚本的几何改坏；不补则判据根本不跑。因此本条改用**真实声明了角度槽**的 `cad.wedge` 第 3 参来验证机制，`cad.revolve` 保持弧度口径不变，`sketch-contract` §2.1 已写明这条边界。
4. 变量边界：`let a = 1.5708` 后传 `a`，不登记、按度，且警告文案含 `* RADIAN`。
5. 警告边界：`Math.PI / 2`、`1.5708 * RADIAN`、`1.5708 * DEGREE` 均不产生 `E_RADIAN_INFERRED`；`1.57`（第 3 位为 0）按度读且只出 `E_DIM_BARE_NUMBER`。
6. 回归：现有 PI 识别测试（`Math.PI/2` 等）全绿；脚本面角度槽位原有测试全绿。

### §13.7 影响面

| 位置 | 动作 |
|:--|:--|
| `packages/core/src/lang/metadata-extractor.ts` | `checkDim` 增加第 3 步判据（复用现有静态折叠通道），命中时登记 `radianWraps` + 推 `E_RADIAN_INFERRED` |
| `packages/core/src/lang/parse-error.ts` | `ParseErrorCode` 新增 `E_RADIAN_INFERRED`（仅警告码） |
| `packages/core/test/lang/` | 新增上表 6 组测试 |
| `docs/sketch-contract.zh.md` §2 / `.md` §2 | 角度规则补「数值特征兜底」、静态可达边界与 `E_RADIAN_INFERRED` 警告文案 |
| `docs/api-contract.zh.md` R-5 指向的例外清单 | 登记 `cad.revolve` 的弧度默认值与 `|x|<2π` 限制 |
| 运行时 / `radian-wrap.ts` / `runtime.ts` | **不动**（`dimWarnings` 现有通道已透传到 `infos` / `warnings`） |
| `cad.revolve` 默认值 / 第三方库 / 草图约束 | **不动**（§13.3/§13.4 核对结论）；也**不给它补 `dim: 'angle'`** —— 补了会让 ≥2π 的既有弧度字面量按度读（§13.6 第 3 条的修正说明） |

---

## §14 初稿设计评审问题清单（2026-12-06 逐条源码核对）

> 这是初稿与源码交叉核对的结果，按 **A 必须修 / B 应补 / C 可商榷** 归档。**A1 已就地修正**（§5.6、§13）；其余标记为「待决」，附建议但不擅自改 §3/§4/§5 的设计口径，落地前需用户裁定。

### A. 必须修

**A1（已修）§5.6 `sk.revolve` 角度单位与缺省轴写反。** 初稿写「角度单位与 `cad.revolve` 一致（度）」并称「语义与同名 op 完全一致」，但 `api/revolve.ts:117-124,164` 明确 `angle` 是**弧度**、缺省 `2π`（brepjs 遗留，§13.1）；照初稿实现 `sk.revolve(360)` 会转 360 rad ≈ 20626°。初稿也没给「草图局部 X 轴」的理由，更没说 named plane / 显式 frame 下怎么解析——`build()` 返回的 `Shape` 不带 plane 信息。已改为：终端收度、内部转弧度再调 `cad.revolve`；理由补上 `revolve.ts:130-138` 的硬约束（截面平面必须含旋转轴，XY 草图绕全局 Z 会退化报 `E_REVOLVE_ZERO_THICKNESS`）；局部轴必须在 `build()` 前从 builder 的 frame 解析（§5.6）。

**A2（待决）「单一分叉点」被初稿自己打破。** §3 原则 2 说分叉只发生在 `sketchFaces` 一处，但 §5.1 第 6 步在 `op.ts` 判 `userConstraints.length === 0` 后，`'as-authored'` 直接 `shapeFromGeoms`，**根本不经过 `sketchFaces`**；§5.3 又判一次。§4 说判定输入是「合并后剔除隐式约束的约束集」，§5.1 用的却是 `userConstraints`，两处输入不同。后果：调用方若直接给 `sketchFaces` 传含隐式约束的集合，会被判成 `'solve'`，重新引入「零约束也要 wasm」的失败面——正是本文要消灭的东西。建议：定死一个判定点 + 一个判定输入——判定与分叉统一收进 `sketchFaces`，`op.ts` 只负责把 `resolveSolver()` 延迟到 `'solve'` 分支；或反过来让 `sketchFaces` 接收显式 `mode` 而不再自判。§3 与 §4 文字同步。

**A3（待决）§12.2 弃用名门禁会把自己和契约文档判红。** 门禁要求「所有 deprecated 名字不出现在 `docs/**`」，但 §12.1 明说正文沿用旧名，本文通篇 `cad.sketch`；`docs/sketch-contract.zh.md` 里也有十几处迁移引用。门禁一上线文档先红，或为了过门禁硬改契约文档的历史引用。建议：扫描范围限定为生成产物与 `ops-api-inventory`，排除 `docs/plans/**` 与迁移章节；或建显式白名单。

### B. 应补的遗漏

**B1（待决）诊断通道 union 与现有回调签名冲突。** §6.3 把 sink 扩成 `SketchDiagnostic` union，但现有 `(outcome: SolveOutcome) => void` 回调（`op.ts:94`、`faces.ts:69` 及各端宿主）类型不匹配；§8 却写各端「仅验证，不改注入逻辑」，冲突。§5 数据流也漏了「as-authored + external 非空」警告的**发出点**，`onDiagnostic` 签名没更新。建议：`onDiagnostic` / `setSketchDiagnosticSink` 同步收 union；在 `op.ts` 的 `'as-authored'` 分支加发出点；§8 宿主行改为「改回调签名 + 验证」。

**B2（待决）对拍容差口径不完整。** §9.2 只给段序列 1e-9 容差，面积与 mesh 校验和没给容差，而 §1 要求「逐字一致」。planegcs 的 1e-15 级扰动足以改变 checksum，会被误判成「求解器做了归一化」，进而触发 §9.2 那个代价很大的上游改造。建议：区分**拓扑精确一致**（段数、面数、孔数逐字）与**几何容差一致**（坐标/面积按 1e-9，mesh checksum 改为容差比较或分层比较），写进 §1 与 §9.2。

**B3（待决）改名影响面漏两处。** §8 没列 `api/sketch-builder.ts:14,126`（import 并调用 `sketch`）与 `cad` 装配点，别名注册位置没写。顺带 `sketch/op.ts` 文件头还写「see ./namespace」，而 `sketch/namespace.ts` 实际不存在，注释已过时。建议补进 §8 表格与 §12.1 实现说明。

### C. 可商榷

**C1（待决）`as:'wire'` 一刀切禁止过严。** §5.6 说 `as:'wire'` 调四类终端一律报 `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`（理由是「都需要闭合截面」），但闭合 wire 本身就能当 sweep 截面，与 §0「宽容优先」有张力。建议按闭合/开放细分：闭合 wire 允许 `sweep`（若 op 接受 wire 亦允许 `revolve`），开放 wire 只能当 spine；至少不要一刀切。

---

## §15 定案：六条待决项的处置（2026-12-06）

> §14 的六条「待决」在本章全部定案，可直接实施。§1–§14 一字不改；落地时若措辞冲突，以本章为准。
>
> 六条全部保留，无一条被否决。其中 A2、B1、C1 的原文前提有误，按 §15.2 / §15.4 / §15.7 的修正口径实施；A3 的严重性被低估，门禁范围按 §15.3 重写。

### §15.1 定案一览

| 项 | 定案 | 与 §14 原文的差异 |
|:--|:--|:--|
| A2 单一分叉点 | 采纳。判定用纯函数在 `op.ts` 算一次，分叉只在 `sketchFaces` 发生；新增 `mode` + `solverFactory` | 「§4 与 §5.1 输入不同」「会被判成 solve 重引入 wasm」两条**作废**（§15.2） |
| A3 弃用名门禁 | 采纳。门禁只认 `--emit` stdout 里的 API 标题行与 `cad.sketch\b`，不扫 `docs/**` | 范围与匹配形态重写（§15.3） |
| B1 诊断通道 | 采纳入参问题，**否决 union**；新增并列的 `setSketchWarningSink`，现有 sink 签名不动 | 修法与 §6.3 相反（§15.4） |
| B2 对拍容差 | 采纳。两层口径 + 混合式 abs/rel 容差；helper 在 S1 先落地 | 「mesh checksum」在本仓不存在，口径重写（§15.5） |
| B3 改名影响面 | 采纳。定案 7 处；§14 未列 4 处，另 1 处证据作废 | 「arg-spec 的 `@name`」一条**作废**（§15.6） |
| C1 wire 终端 | 采纳。只放开 `sweep`（闭合且无孔）；新增 `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` | 「revolve 也放开」**作废**（§15.7） |

### §15.2 A2 定案：判定一处、分叉一处、选项一处

**事实更正（两条，影响实现顺序）**

1. 「§4 与 §5.1 判定输入不同」不成立。`expandShapes` 的隐式约束从未进入 `p.constraints`（`op.ts:314-319` 是两条独立来源），`userConstraints` 本身就是「合并后剔除隐式」的结果，两处是同一个集合。
2. 「给 `sketchFaces` 传含隐式约束的集合会被判成 `'solve'`」对 op.ts 不成立——`'as-authored'` 旁路根本不进 `sketchFaces`。该风险只对「库层调用方自己 `expandShapes` 后转手 `sketchFaces`」成立（`sketchFaces` 是公开面，`sketch/index.ts:43`）。

**接口定稿**（`faces.ts`）

```ts
export interface SketchFacesOptions extends SolveSketchOptions {
  as?: 'face' | 'wire'
  plane?: SketchParams['plane']
  expectHoles?: boolean
  /** 判定结果（op 面传入）；缺省时按 constraints 自判（库层直调用）。 */
  mode?: SolveMode
  /** 惰性求解器：只有 'solve' 分支才 await，'as-authored' 永不装载 wasm。 */
  solverFactory?: () => Promise<SketchSolver>
  /** 求解诊断（现状回调，签名不变）。 */
  onDiagnostic?: (outcome: SolveOutcome) => void
  /** 参数级警告（§15.4 新增）。 */
  onWarning?: (w: SketchWarning) => void
}

export async function sketchFaces(
  geoms: SketchGeom[],
  constraints: SketchConstraint[] = [],
  opts?: SketchFacesOptions,
): Promise<Shape> {
  const mode = opts?.mode ?? solveModeOf(constraints)   // 规则唯一、输入唯一
  if (mode === 'as-authored') {
    // 判据用 mode，不用 constraints：op 传下来的是「隐式 + 用户」合并集，
    // rect 这类形状恒非空，用 constraints.length 判会静默漏掉该发警告的场景。
    if ((opts?.external?.length ?? 0) > 0) {
      opts?.onWarning?.({ code: 'sketch:external-unused', message: '…' })
    }
    return shapeFromGeoms(geoms, opts?.as, opts?.plane, opts?.expectHoles ?? false)
  }
  const solver = opts?.solver ?? (await opts?.solverFactory?.())
  // GOTCHA：必须把 solver 写回 opts。solve.ts:25-30 的 resolveSolver 只读 opts.solver，
  // 否则查到 wasmPath / wasmBytes 后直接抛 E_SKETCHC_NO_WASM —— 工厂白装载一次、求解照样失败。
  const outcome = await solveSketch(geoms, constraints, {
    solver,
    external: opts?.external,
    wasmPath: opts?.wasmPath,
    wasmBytes: opts?.wasmBytes,
  })
  opts?.onDiagnostic?.(outcome)
  return shapeFromSolved(outcome, opts?.as, opts?.plane, opts?.expectHoles ?? false)
}
```

**类型归位**：`SolveMode`、`solveModeOf`、`SketchWarning` 三个声明放在 `sketch/canonical.ts`（`op.ts` 与 `faces.ts` 本来就都从那里取类型），不放 `op.ts`——否则 `faces.ts` 反向 import `op.ts`，与现有的 `op.ts → faces.ts` 构成循环依赖。

**`op.ts` 定稿**：只保留一次 `sketchFaces` 调用，不再自行构面，也不再重复转发 `as/plane/expectHoles`。

```ts
const mode = solveModeOf(userConstraints)
return sketchFaces(geoms, [...(expansion?.constraints ?? []), ...userConstraints], {
  mode,
  solverFactory: resolveSolver,          // 仅 'solve' 分支 await
  as: p.as,
  plane: p.plane,
  external: p.external,
  expectHoles: (expansion?.subtractRanges.length ?? 0) > 0,
  onDiagnostic: (outcome) => { if (outcome.status !== 'solved') diagnosticSink?.(outcome) },
  onWarning: (w) => warningSink?.(w),
})
```

**§3 原则 2 的替换文本**（实施 PR 直接引用）：

> 2. **单一分叉点**：几何/求解两条路的选择只在 `sketchFaces` 一处发生；判定规则唯一（`solveModeOf`）、判定输入唯一（`userConstraints`，即合并后剔除隐式约束的集合）。`op.ts` 只把判定结果（`mode`）与该结果的惰性依赖（`solverFactory`）传下去，不自行构面、不自行转发选项。

同时 §5.1 第 7 步删除（旁路并入 `sketchFaces`），第 8 步改为上述单次调用。

### §15.3 A3 定案：门禁对象是 `--emit` 的 stdout

**事实更正**：`scripts/gen-skill-docs.ts` 不落盘——它把 API 参考写到 stdout（`:23`、`:1282-1293`），仓库里没有产物文件。落点是 ai-gateway 的 `prompts/partials/all_<kernel>_<version>.md`（`:1238` 明文写了这个对应关系），当前实际文件为 `all_occt_0.45.22.md`，其中第 2310 行就是 `` ### `sketch(...)` ``。因此「扫 gen-skill-docs 的产物」若按文件写，在 faijs 仓内是空跑。

**门禁定案**

| 项 | 定案 |
|:--|:--|
| 输入 | `npx tsx scripts/gen-skill-docs.ts --emit occt` 与 `--emit brepkit` 的 **stdout**，不读任何文件 |
| 匹配 | 标题行 `` ^### `sketch\( `` 与正文 `cad\.sketch\b` |
| 禁止 | 裸 token `sketch`：它是 `sketchOnPlane` / `beginSketch` / `sketchFaces` / `E_SKETCH_*` 的子串，子串门禁必然误报 |
| 不扫 | `docs/**`。排除 `docs/plans/` 后仍有 70 个文档、201 处 `sketch`、40 处 `cad.sketch`；且 `docs/sketch-contract.*` 作为该 op 的契约文档，**必须**能写 op 名 |
| 第二道 | ai-gateway 的 `sync:faijs` 落盘后对 partial 复用同一断言（跨仓，不在 faijs CI 里跑） |

门禁定位：它只回答「生成器有没有把旧名漏给新用户」，不是文档净化工具；真正起作用的机制是 `gen-skill-docs.ts` 的 deprecated 过滤。

### §15.4 B1 定案：并列的 warning 通道，现有 sink 不动

**事实**：`app_faicad/packages/platform/src/execution/sketch-host.ts:12,24` 是 `setSketchDiagnosticSink((outcome) => …)`，`sketch-events.ts:53-56` 的 `toSketchDiagnosticPayload` 只认 `underconstrained` / `redundant`。§8 的「各端仅验证，不改注入逻辑」在 union 方案下必然不成立。

**定案：否决 union，走纯增量。**

```ts
/** 参数层面的提醒：不改变返回值、永不触发失败。 */
export interface SketchWarning {
  code: 'sketch:external-unused'
  message: string
}

/** 与 setSketchDiagnosticSink 并列的独立通道；null 清除。 */
export function setSketchWarningSink(sink: ((w: SketchWarning) => void) | null): void
```

- `setSketchDiagnosticSink` 签名零改动，`sketch-host.ts` 本轮零改动；宿主要接 warning 时再加一条 `emitEvent`，可独立排期。**§8 的宿主行因此保持「仅验证，不改注入逻辑」**——B1 要求改这一行的前提是 union，而 union 已否决。
- **发出点唯一**：`sketchFaces` 的 `'as-authored'` 分支（§15.2 代码）。判据是 `mode === 'as-authored' && (external?.length ?? 0) > 0`——**不得**用 `constraints.length === 0`：op 传进来的是「隐式 + 用户」合并集，`rect` 草图零用户约束时合并集仍非空，最该警告的「shapes + external + 无用户约束」恰好漏报。`mode` 是「用户有没有写约束」的唯一事实。
- `'as-authored'` 仍不进 `setSketchDiagnosticSink`（§5.5 白名单不变）。
- §6.3 的 union 标记为已否决，理由记在 §15.9。

### §15.5 B2 定案：拓扑精确 + 几何混合容差

**事实**：本仓没有 checksum 基础设施（全仓 grep 零命中），现有草图测试一律 `toBeCloseTo`（`contour-arc-orientation.test.ts:45`）。§5.6 / §9.2 的「同一 mesh/shape checksum」是新造设施，且**本设计不引入**。

**容差公式**（几何量统一用这一条，不用纯相对值）：

```ts
const eq = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
```

理由：草图落在 XY 面时包围盒 `z = 0`，纯相对容差在 0 附近退化（任何非零差值都比 `1e-9 × 0` 大）；`max(1, …)` 让量级 < 1 的量退化为绝对 1e-9，量级大的量仍是相对 1e-9。

| 比较项 | 口径 |
|:--|:--|
| 段数、段类型序、`ccw` 标志、面数、孔数 | 精确相等（拓扑层，逐字） |
| 端点、圆心、半径、圆心角 | `abs ≤ 1e-9 × max(1, abs(a), abs(b))` |
| 面积、体积、包围盒各分量 | 同上 |
| mesh | 不比字节：三角面数精确相等 + 面积/体积按上式 |

**唯一比较入口**：`packages/core/test/sketch/_support/equivalence.ts` 的 `assertSketchEquivalent(a, b)`，S1 落地、S2 逐图元复用。这是 §9.2 退出条件的可信前提——容差口径唯一，「发现差异 = 求解器做了归一化」才成立；否则 1e-15 的数值噪声会触发代价很大的上游改造。

**§1 目标第 2 条替换文本**：

> 2. 保持产物等价：同一个草图，走不解算路径与走求解路径必须给出**拓扑逐字一致**的轮廓与面（段数、段类型序、`ccw`、面数、孔数），**几何量在 1e-9 内一致**（由测试对拍证明，不由运行时双跑保证）。

### §15.6 B3 定案：七处影响面

**事实更正**：`api/surface/arg-spec.ts` 里 grep 不到 sketch 的 `@name`（该文件只有 `Sketch` 状态类的 skip 登记，`:2852`）。规范化名的真实来源是 `sketch/op.ts:22` 的 `SKETCH_OP_NAME`（`scripts/gen-skill-docs.ts:39,61` 直接 import 它）与 `api-namespace.ts` 的键名，arg-spec 那一条作废。

| 位置 | 作用 | §14 是否点出 | 动作 |
|:--|:--|:--|:--|
| `sketch/op.ts:22` `SKETCH_OP_NAME` | op 规范名常量，`defineOp` 与 skill 文档生成器都读它 | **否** | 改为 `'createSketch'` |
| `sketch/op.ts:210` JSDoc `@name` | 参数面表格的名字 | **否** | 改新名 |
| `api/api-namespace.ts:251` | `cad` 面装配点；别名落点（照 `:266-270` 的 `cut`/`fuse` 先例：同一函数对象第二个名字） | 是（未列行号与写法） | 加 `createSketch`，`sketch` 指向同一可调用体 |
| `api/sketch-builder.ts:14,126` | `beginSketch` 的 build 通道 import 并调用 `sketch` | 是 | 改调 `createSketch`（别名在，不改也能跑） |
| `sketch/index.ts:82` | `@faicad/faijs/sketch` 的公共 re-export 清单 | **否** | 同步导出新名 |
| `lang/symbol-table.generated.ts:119` | 脚本面符号表（`"sketch": {}`，生成物） | **否** | 重跑 `gen-symbol-table` |
| `sketch/op.ts:5` | 文件头注释指向不存在的 `./namespace` | 是 | 顺手修 |

`defineOp` 只加 `deprecated?: string`（供生成器过滤），**不加** `aliasOf`——别名照上面 `cut`/`fuse` 的先例在装配点一处登记即可，避免出现「别名字段」与「装配点」两个真相。

### §15.7 C1 定案：wire × 四终端

**事实更正**：`cad.revolve` 要 face（`api/revolve.ts:162-169` 走 `brepOf` + `revolveVec`），`cad.extrude` 也要 face（`api/extrude.ts:244` 的 `E_EXTRUDE_BAD_PARAMS: extrude expects (face, …)`）；只有 `cad.sweep` 明确接受闭合 wire（`api/sweep.ts:870-873`）。故「闭合 wire 也允许 revolve」作废。

| wire 草图形态 | extrude | revolve | sweep | loft |
|:--|:--|:--|:--|:--|
| 闭合、无孔 | `E_SKETCH_BUILDER_WIRE_NO_TERMINAL` | 同左 | **允许** | 同左 |
| 闭合、含 `mode:'s'` | 同左 | 同左 | `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` | 同左 |
| 开放 | 同左 | 同左 | 同左（只可作为别的 sweep 的 `spine`，不是终端） | 同左 |

第二行的新错误是必须加的一条：`as:'wire'` 只交外环、孔不参与构面（`faces.ts:129`）。若允许 `sk.sweep()` 从带孔的 wire 草图直接出体，带孔草图会**静默变成实心管**；这不是文档能兜住的错误，必须静态拒绝，并在消息里指向修法（去掉 `as:'wire'` 用 face 扫）。

### §15.8 对 §10 的阶段增量

| 阶段 | 增补内容 |
|:--|:--|
| S1 | `solveModeOf` + `SketchFacesOptions.mode/solverFactory` 定稿；`assertSketchEquivalent` 与容差公式落地（B2 前置） |
| S2 | 按 §15.5 两层口径对拍；容差未定前不得把数值噪声判成「求解器做了归一化」 |
| S3 | `setSketchWarningSink` + `SketchWarning` 落地，发出点收进 `sketchFaces` 的 `'as-authored'` 分支（A2 + B1 同批） |
| S4 | 终端表按 §15.7 矩阵实现，含 `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` |
| S5 | 影响面按 §15.6 七行补全；门禁按 §15.3 对 `--emit` stdout 上线 |

### §15.9 明确不做

- 不引入 mesh checksum 做跨路径对拍（本仓无此设施，且它会与「拓扑精确」重复）。
- 不把 `setSketchDiagnosticSink` 改成 union（会为一个 warning 码引发所有宿主跨仓类型迁移，且混淆两类事实）。
- 不对 `docs/**` 做弃用名全量门禁（`sketch` 是十几个合法标识符的子串，必然误报）。
- 不让任何入口各写一套判定：`op.ts` 与 `sketchFaces` 共用同一个 `solveModeOf` 与同一输入（`userConstraints`），禁止出现第三处「用户有没有写约束」的推断。
- 不保留 `op.ts` 的 `'as-authored'` 构面旁路（选项重复转发是可预见的维护债）。
