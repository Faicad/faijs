# faijs 接口契约（当前设计意图）

[English](api-contract.md) | 中文

> 定位：本文档记录 faijs **当前**的接口契约——分层与包结构、引擎／库职责边界、命名规则、语句模型、语法、终端判定、执行、几何引擎槽位、宿主注入与消费面。
>
> **本文档是长期有效的接口契约：不写开发计划、不记录缺陷，也不引用 `docs/plans/` 下的任何文档。**
>
> 关联文档：
> - `docs/language-design.md` —— `.faijs` 语言与增量执行契约
> - `docs/ops-api-inventory.md` —— 写 `.faijs` 代码的 API 手册（AI／用户侧，生成文件）

---

## 1. 架构分层与包结构

faijs 是 **npm workspaces monorepo**。根包 `@faicad/faijs-monorepo` 是私有聚合器；公开包名 `@faicad/faijs` 就是 `packages/core`（引擎、L3 API 面、`cad` 命名空间全部 op）。原独立包（`faijs-sketch`、`faijs-extra`、`faijs-draw`）已于 2026-10-13 合并进 core。

| 包 | 包名 | 职责 |
|---|---|---|
| `packages/core` | `@faicad/faijs` | **引擎 + L3 API 面**：解析／校验／调度／记账／资源，含 `cad` 命名空间全部 op（装配与布尔）于 `core/src/api/` |
| `packages/cam` | `@faicad/cam` | CAM 声明式库移植（surfacing／roughing／G-code／simulator） |
| `packages/faijs-gears` | `@faicad/faijs-gears` | 齿轮工厂（CadQuery 移植） |
| `packages/faijs-fasteners` | `@faicad/faijs-fasteners` | 紧固件工厂 |
| `packages/faijs-viewer` | `@faicad/faijs-viewer` | Viewer 辅助 |
| `packages/sheetmetal` | `@faicad/sheetmetal` | 钣金操作 |
| `packages/cq-compat-compare` | `@faicad/cq-compat-compare` | CadQuery 兼容性比对 |
| `packages/fixtures` | `@faicad/faijs-fixtures` | 私有，纯数据 |
| `packages/tests` | `@faicad/faijs-tests` | 私有，集成测试 |
| `packages/demo` | `@faicad/faijs-demo` | 私有，vite 演示 |

依赖方向单向无环：`faijs-gears / faijs-fasteners / sheetmetal / cam / faijs-viewer / cq-compat-compare → core`、`tests → fixtures`、`demo → core`。**core 无内部依赖。**

```
┌──────────────────────────────────────────────────────────────┐
│ L0  text layer  packages/core/src/lang/                      │
│   parser (acorn + syntax gate)   codegen (debug re-print)    │
│   compile (to zero-import ESM)   allocate-id (partN)         │
│   keep (retention directives)   internal statement model     │
├──────────────────────────────────────────────────────────────┤
│ L0+ anchor  packages/core/src/runtime-state.ts (no imports)  │
│   Backends / keep sink / Shape identity tables / contract ver│
├──────────────────────────────────────────────────────────────┤
│ L1  geometry library  packages/core/src/api/ (L3 API 面)      │
│   primitives transform drill extrude knurl                   │
│   chamfer fillet boolean split compound copy geom reconcile  │
├──────────────────────────────────────────────────────────────┤
│ L1' engine core  packages/core/src/{mesh,brep,topology}/     │
│   brep/engine registry | topology | 2D geometry | measures  │
├──────────────────────────────────────────────────────────────┤
│ L2  orchestration  packages/core/src/cad-runtime/            │
│   CadRuntime (execute/append/update/check — text in, result out)│
│   ModuleExecutor (module load + incremental + persistent ctx)│
│   direct-executor (op engine check)   terminal-dag          │
│   module-resolver (on-demand library resolution)             │
├──────────────────────────────────────────────────────────────┤
│ L3  Host  node-host (fs/CLI)   browser-host (worker/fetch)   │
└──────────────────────────────────────────────────────────────┘
```

### 1.1 入口导出面

包 `@faicad/faijs`（= `packages/core`）有大量 subpath export（`package.json` 的 `exports` 字段）。宿主常用的主入口：

| 入口 | 内容 | 说明 |
|---|---|---|
| `@faicad/faijs` | 全量 API（L0–L3，含 Node host）；内置 `cad` 库 op 由 `createRuntime` 装配注入 | 宿主统一入口；**包名不可改** |
| `/browser` | 浏览器安全面（不含 node-host） | 宿主（3d_editor）首选 |
| `/sdk` | **第三方库开发面**，零 heavy 依赖 | 库作者唯一应依赖的入口 |
| `/api` | L3 库函数命名空间（平台 op） | `cad` 由 `createRuntime` 装配注入 |
| `/csg` | CSG／Manifold 数据交换 | 浏览器安全 |
| `/sdf` | SDF 运行模板与类型 | 浏览器安全 |
| `/node` | Node 专用：`createNodePorts`／CLI／FsAssetResolver | 不得进浏览器构建 |
| `/module-resolver` | 第三方库版本解析 | 见 §10.4 |
| `/sketch` | 草图子系统（planegcs 求解器、形状、约束） | 由原 `@faicad/faijs-sketch` 合并 |
| `/extra` | 编辑器 op 与创建器（`fai_drill`、`text`、`svgExtrude`…） | 由原 `@faicad/faijs-extra` 合并 |

包另有细粒度子路径（`@faicad/faijs/runtime-state`、`/shape`、`/identity`、`/lang/*`、`/brep/*`、`/mesh/*`、`/topology/*`、`/occt-kernel/*`、`/smlib-kernel/*`、`/primitives/*`、`/geometry2d`、`/units`、`/env-agnostic`、`/export`、`/script-globals`、`/weapp` 等），供库作者按需导入。

**规则**：浏览器构建里静态 import node-host 会 404——Node 专用代码一律从 `/node` 导入。主入口的运行时导出面由 `scripts/api-surface-snapshot.mjs` 与 `scripts/api-surface-snapshot.json` 快照比对守卫。

### 1.2 职责边界（引擎／库切分）

- **引擎 = 解析 + 校验 + 调度 + 记账 + 资源；库 = 一切几何。**
- **判别一个函数归谁，问的是"它是几何算法吗"，不是"现在谁在 import 它"。** 引擎当前调用了某个几何函数，那是待清理的病灶，不是把它迁进引擎的理由。
- **引擎不按函数名特判（K5「引擎零函数知识」的准确含义）**：parser／compile／runtime 不得按函数名分支、不得区分函数类别；函数信息统一以 `defineOp` 元数据（均匀数据）承载，引擎里只有"库函数"这一均匀概念，函数信息只能是数据（`LibNamespace`）。
- faijs 的职责只有一个：执行脚本，生成 3D 模型（`ExecutionResult`）。宿主的职责只有两个：生成正确的脚本、调用 faijs 执行。
- 🔴 **所有几何变更必须走脚本语句**；宿主只消费 `ExecutionResult`，不得重复推导终端判定、不得自行实现 DAG 叶子过滤。

---

## 2. 铁律（写进契约，任何实现都不得违反）

- **R-1 引擎不内置几何。** 几何运算全部由库实现；引擎只做调度、记账与资源供给。
- **R-2 库函数签名 = 源码里写的样子。** 禁止隐式注入：`cad.box(10, 20, 30)` 编译后就是 `cad.box(10, 20, 30)`，参数一个不多一个不少；禁止编译期追加末参，禁止用 `rest.pop()` 取上下文。
- **R-3 用户原文不直接执行。** 先 acorn 解析（语法闸门）→ 引擎编译为零 import 模块 → JS VM 动态 import 执行。安全边界 = 语法闸门 + 产物由引擎生成，**不 eval 用户文本**。
- **R-4 命名与终端语义由引擎统一。** `partN` 分配、DAG 叶子判定、消费合法性校验全部封装在引擎内，宿主不重复实现。
- **R-5 坐标空间**：毫米（mm）、+Z 向上、角度一律弧度（脚本面默认弧度，按度写请用 `DEGREE(x)`；逐 API 差异见 `docs/sketch-contract.md` §2）。所有 `cad.*` 输入／输出均为世界空间 `Shape`。
- **R-6 BREP 链是逐 part 的。** 一个 part 是否仍为 BREP，由 `solidCache` 中是否有它的句柄唯一决定；不存在全局标志，兄弟 part 互不污染。
- **R-7 静态分派，禁止运行时回退。** BREP 路径执行抛异常 = bug，直接报错暴露，绝不 try-catch 后改走 mesh；引擎不能服务该 op 时按静态规则拒绝或明确报错，**绝不伪造 API**。
- **R-8 keep 是 faijs 与 UI 的唯一耦合点。** faijs 不定义 feature／UI 表单／图标／编辑面板——它们属于上层应用（3d_editor）。
- **R-9 op 与特征（feature）的术语约定。** 用户原话（逐字）："关于op的定义，在faijs里就是返回几何实体的操作。而在上层应用如3d_editor中，op默认指任何操作，或者说任何函数调用，而特征则对应到通用CAD术语，可以通过1个到多个op/函数调用实现。"——因此：**faijs 层**，op = 返回几何实体（`Shape`／`CompoundShape`）的操作；**宿主层（3d_editor）**，op = 任何操作／任何函数调用，特征（feature）= 通用 CAD 术语，由 1 到多个 op／函数调用实现。引擎不按函数名特判（K5，§1.2）只认识"返回几何实体的库函数调用"这一均匀概念；特征的语义与 UI 表单／图标／编辑面板一样属于上层应用（见 R-8）。

---

## 3. 命名契约（StmtId 与 PartName）

每条语句带两个**正交标识**：

| 键 | 含义 | 分配规则 | 用途 |
|---|---|---|---|
| **StmtId（`sN`）** | 一条语句的身份，顺序稳定 | 解析期按语句顺序 `s1, s2, …`（参数语句占前段） | Timeline 节点键、增量调度 plan 缓存键、diff 键 |
| **PartName（`partN`）** | 变量名，一条语句可有 0~多个 | `derivePartName`（见 §3.1） | `ExecutionResult.outputs/compounds` 键、执行 ctx 变量键、终端 id |

**不变量**：

- 语句 id 永远是 StmtId（`sN`），**不是变量名**；变量名只存在于语句声明的输出里。
- 声明的输出始终显式存在：单输出 = `[name]`；split = `[front, back]`；void op = `[]`。
- `TerminalShape.id` 就是 PartName，不是 StmtId。

### 3.1 `derivePartName` 命名规则

**唯一规则：一律分配新名，按输出个数递增 `partN`。** 输入名复用规则（translate／drill 等保名重赋值）与 `_vM` 版本号语义均已取消。

| 情形 | 变量名 | 示例 |
|---|---|---|
| 无赋值语句（add_constraint／do_assemble） | 无（R0） | `assem1.add_constraint({ … })` |
| 有赋值（含单入单出） | 新名，每个输出一个 `partN` | `let part3 = cad.drill(part0, { diameter: 5 })` |
| split（1→2） | 连续两个新名 | `const { front: part1, back: part2 } = cad.split(part0, { cutMode: 'plane' })` |
| 多入多出且数量相等（Shape[] 批处理） | 禁用（R4），抛错 | — |

模型号 N 从代码文本词法扫描已用的 `partN` 取最大值 +1（不 parse，允许生成中的代码）。

**`partN` 只约束 UI 生成的代码。** AI 或手写代码可用任意**合法 JS 标识符**（`const shaft = cad.cylinder({ … })`）；引擎对两者一视同仁。

> ⚠️ **命名铁律（硬性）。** `partN` 只由**唯一一个**组件产出——`lang/allocate-id.ts` 的 `derivePartName`，即 UI 自己的代码生成器。它是 **UI 层细节，随时可能改变、绝对不能被其它任何代码依赖**：
> - 引擎、FCStd→faijs 翻译器（`packages/faijs-freecad`）、任何其它代码生成器、以及测试都**不得假定、生成或正则匹配** `partN` 变量名（不得用 `/\^part\d+\$/` 去匹配、不得把源名字覆盖成计数器）。
> - 代码生成器必须使用**调用方/源提供的名字**（如 FCStd 对象自带的 `obj.name`，收敛为合法标识符），不是 `partN`。翻译器的变量名就是 FCStd 源名字；聚合根别名用 `assembly`，不是 `part_out`。
> - 引擎对每一个合法标识符一视同仁——除 `derivePartName` 内部外，不存在任何规范的 `partN` 形态。

---

## 4. 语句与脚本模型

一个 `.faijs` 脚本是一串语句，一行一个操作（扁平格式，§5）。引擎把文本解析为内部表示；**该表示是实现细节——不属于本接口契约，可随时变更**。契约面对的语句模型就是代码本身：变量名（`PartName`）、被调函数、位置实参列表（每个实参位都接受全部表达式形态——字面量、变量引用、成员访问、嵌套查询、运行时表达式）、末尾选项对象、声明的输出（§3、§5）。

`Shape`（`packages/core/src/mesh/types.ts`）是核心几何类型：`{ positions: Float32Array; indices: Uint32Array }`（三角网格，世界空间）。`CompoundShape` 是 `{ kind: 'compound', children: Shape[] }`。

### 4.1 终端

```ts
import type { PartName } from '@faicad/faijs'

export interface TerminalShape {
  id: PartName                // identified by variable name, not statement id
  kind?: 'shape' | 'compound' | 'value'
  hidden?: boolean            // kept but not rendered; undefined means visible
}
```

`ExecutionResult.terminals` 携带这些；代码里的显式 `return [...]` 覆盖 DAG 推导的终端集合。

---

## 5. 语法契约（`.faijs` 合法 JS 子集）

`.faijs` 必须是 **JavaScript 的合法子集**——任意 JS 解析器（acorn）都能无错解析。加载流程：acorn 解析（语法闸门）→ 引擎把解析结果编译为模块 → JS VM 动态 import 执行；**不 eval 用户文本**（R-3）。

**全位置禁止（2026-12-11 控制流收窄）**：`if`／`else` 之外的全部控制流——`for`／`for-in`／`for-of`／`while`／`do-while`／`switch`／`try`／`catch`／`finally`／`throw`／`labeled`／`break`／`continue`——在**每个 AST 位置**（顶层、函数体、comprehension/箭头体）一律拒绝，与 security policy 档位无关；另有动态 `import()`、`eval`／`new Function`／`new`、`export`。越界一律报诊断码 `E_CONTROL_FLOW` / `E_SYNTAX` / `E_VALUE` / `E_REFERENCE` / `E_IMPORT` / `E_ARG`，由 `check()` 透传。

**参数值里的纯数据箭头（2026-12-25）**：作为 op 实参值（或已声明数组上的顶层 `.map` 回调）出现的箭头记为 `expr-ref`，满足以下条件时双后端均可求值：`!async`、表达式体或受控块体（仅 `const`/`let`、`if`/`else`、`return`、纯表达式语句）、标识符或简单解构形参（禁默认值、rest、计算键、方法/getter/setter）、体内仅白名单同步纯调用（`Math.<pure>` 除 `random`，以及 `DEGREE`/`RADIAN`/`toRadians`/`parseInt`/`parseFloat`/`isNaN`/`isFinite`，且全局根名未被形参或顶层声明遮蔽）。违约在 `check()`/提取期报 `E_VALUE`（含 `pure data arrow` 提示）。HOF 回调内调用已注册命名空间（`cad.*`、第三方库）属隐式控制流，全 AST 扫描先于箭头白名单触发，统一报 `E_CONTROL_FLOW`。原生方法调用、用户函数调用、嵌套数组 HOF、`await`、`Math.random` 仍被拒。

**允许**：顶层 `import`（第三方库，非控制流）、顶层函数定义、`if`／`else` 块（顶层与函数体均可）、数组生成走 comprehension（`map`／`filter`／`flatMap` 纯数据箭头；回调内调用 `cad.*` 等已注册命名空间 op 属隐式控制流，`check()` 与执行期统一报 `E_CONTROL_FLOW`，几何数组须平铺语句后收进数组字面量；机器可读能力矩阵见 `packages/core/src/lang/syntax-capabilities.ts`）、**本机函数调用**（callee 是脚本自身函数集的裸标识符，四种形式：赋值／重赋值／解构／副作用）、**位置实参为完整表达式**（字面量 `cad.box(10, 20, 30)`、成员访问 `cad.hem(p0.solid, …)`、多个对象实参原样保留——不覆盖不合并）、**运行时表达式**（参数值里的 `ExprIR`，由 JS 引擎求值而非折叠）、可静态折叠的表达式（二元／模板字符串／三元）、任意 callee 解构、成员方法链（`asm1.add_constraint({ … })`）。

**函数体不透明**：体内仅允许 `if`／`else`（2026-12-11 收窄——循环／switch／try／跳转语句全位置拒绝，函数体不可能死循环）；`eval`／`new`／动态 `import()`／`import`／`export`／`class`／`with` 依旧禁止，且体内不得调用另一个本机函数（v1）。本机调用按「位置 + 按名」ABI 绑定：位置实参映射前 `M` 个形参，末尾对象的键按名映射剩余形参（未知键或占用冲突 → `E_ARG`），未绑定形参为 `undefined`。编辑函数体经 `bodyHash` 内容键使所有调用者失效（§7.5）。

平铺格式（UI 录制，一行一个操作）：

```js
import * as mech from 'my-cad-lib'
const size = 20
function makeGear(count, pitch) {              // body: if/else + flat statements (no loops)
  let hub = cad.box(pitch, pitch, pitch)
  if (count > 8) return cad.union(hub, cad.box(pitch, pitch, pitch))
  return hub
}
let part0 = cad.box(size, size, size)
let part3 = cad.drill(part0, { diameter: 5 })
const { front: part1, back: part2 } = cad.split(part0, { cutMode: 'plane' })
let part4 = cad.group({ members: [part0, part1] })
let part5 = mech.makeHeadstock({ length: 120 })
let part6 = makeGear({ count: 8, pitch: 5 })
```

**语言子集边界（静态预检口径）**：
- 支持的声明形态：单声明与带初始化的多声明符 `const/let a = expr, b = expr;`（不支持无初始化声明，无初始化会报 `E_STATEMENT`）；支持对象简写与解构（受既有规则限制）。
- 明确不支持：`for`、`while`、`do`、`try/catch/finally`、`class`、`new`、`eval`、`with`；替代方式是数据驱动算子，如 `fai.locations`、`fai.repeated`、`cad.pattern`、`cad.sections`。
- `faijs check`（以及 `fai_run.mjs --check`）能查：语法、安全门禁、未声明引用、量纲/角度规则、未知 op/命名空间（按已注册 libs）；不能查：几何可执行性、布尔/内核运行时失败、数值奇异——这些仍需实际运行。

**keep 指令独立成句**（`part0.keep()` / `part0.keepHidden()`）——绝不嵌套在参数对象里，见 §6。代码文本是唯一事实源；从它编译出的内部表示是实现细节，从内部表示重打文本只用于调试（见 §13.3 PS）。一个操作对应一行代码是扁平格式（UI 录制）的约定。

---

## 6. 终端判定契约（keep 驱动）

**核心语义**：一个变量是否进终端 = 它「是否被消费」。被消费 → 不进终端。

保留声明只有**两条通道**，且都不是参数位：

| 通道 | 写法 | 谁写 | 作用域 |
|---|---|---|---|
| **脚本语句** | 独占一行写 `part0.keep()` / `part0.keepHidden()` / `part0.hide()` | 脚本作者 | **全局**——`keep` / `keepHidden` 的语义是「该变量永不被消费」，`hide` 是「藏起来但不冻结」，都与行序无关；且覆盖库内默认 |
| **函数体** | 库实现内部调用 `keep(...)` / `keepHidden(...)` | 库作者 | **当前执行语句**——声明登记在正在执行的那个 op 所在的语句行上 |

脚本级三个动词、两个独立位（`kept` × `hidden`）：

| 语句 | `kept` | `hidden` | 语义 |
|---|---|---|---|
| `a.keep()` | `true` | `false` | 永不被消费，保持可见 |
| `a.keepHidden()` | `true` | `true` | 永不被消费，不上画布（`--include-hidden` 仍可导出） |
| `a.hide()` | `false` | `true` | **只**改可见性——消费语义照旧（`hide` 不是 `keepHidden`） |

```js
let part3 = cad.drill(part0, { diameter: 8 })
part0.keep()          // part0 survives, visible; written on its own line, after the consumer
```

```ts ignore-check
export function group(params) {
  keep(...params.members)
  return compound(params.members)
}
```

**参数对象里出现 `keep` / `keepHidden` / `hide` 键一律报错**，不再静默生效——`cad.drill(a, { diameter: 8, keep: ['a'] })` 在提取期即抛 `E_STATEMENT`，报错信息直接指向 `<var>.keep()`。该约束覆盖每个 op 的尾随选项槽**以及** `cad.assembly({ …, keep: [a] })`：装配成员由库内 `keep(...members)` 保留，脚本既不必要也不允许写 `keep` 键。

### 6.1 `consumes()` 判定链（R1 → R2 → R3 → R6 → R5，短路）

| 规则 | 条件 | 结果 |
|---|---|---|
| **R1** | 变量 ∈ 本行的函数体登记，**或**被任意脚本级 `keep` / `keepHidden` 语句点名（`hide` 登记的是 `kept: false`，因此不命中） | **不消费** |
| **R2** | 语句无赋值（`hasAssignment === false`） | **不消费**任何东西——裸调用，只读与自赋值一视同仁（P25 规则 1） |
| **R3** | 语句有赋值且所有输出都是非几何 | **不消费**任何输入 |
| **R6** | 变量本身**非体积**（`face` / `shell` / `wire` / `edge` / `vertex`，或成员不含体积的 `compound`），**或**该行产物全部已知且都非体积 | **不消费**——草图 / 面 / 线框永远不会「用完」 |
| **R5** | 默认 | **消费**（positional 槽内任意位置的变量引用——含 `ExprIR` 成员链——或 args 中的变量引用） |

补充规则：嵌套调用内的引用是只读查询，不消费；成员调用的 `receiver` 与函数式首参同位——赋值产出几何值时被消费（`let part1 = part0.hole({ … })`），裸调用（R2）或返回纯数据（`let m = part0.getMeta()`，R3）不消费；位置字面量与非末位对象实参不消费任何东西（只有变量引用和表达式标识符算消费）。

R3 是**零签名知识**的客观默认：返回非几何的函数不可能把几何吞进结果——第三方测量／查询函数的输入因此不被误吃。R2 排在 R3 之前，因为裸调用没有可检查的 outputs：无赋值写出的测量／截图调用（`cad.projectView(part0, 'front')`）绝不能吃掉它的输入。

**原地写回登记（规则 2）。** 修改类裸调用（`cad.fai_drill(part0, …)`）在运行时守卫下（返回值与目标当前值都是几何）把几何结果写回第一个 shape 位置实参（成员调用写回 receiver）。执行行被登记（`inplaceWrites`，行号 → 目标名），把该变量的**最后写者**移到裸调用行：裸调用*之前*的旧消费不能取消新值的终端资格，*之后*的真实消费仍然有效。

`hidden` 合并两条通道的口径是**脚本语句 > 函数体登记**，同一通道内**后声明胜出**：`computeLiveShapes` 先按语句顺序铺函数体登记，再按源码顺序覆盖脚本级声明。「后声明胜出」对**两个位**都成立：`a.keepHidden()` … `a.keep()` 最终可见，`a.hide()` … `a.keep()` 最终可见，而 `a.keep()` … `a.hide()` 会撤销保护（变量重新被消费）。同名变量写两次，终端的可见性永远由最后一条声明独占。

`hidden` 还有**两个来源**，在终端上由 `hiddenSource` 区分：

| `hiddenSource` | 由谁产生 | 是否写回 `.faijs` |
|---|---|---|
| `'declared'` | `a.keepHidden()` / `a.hide()` | 不适用——语句本来就在文本里 |
| `'implicit'` | **R7**（见 §6.7）：被体积型语句吸收的非体积中间几何 | **永不**——只存在于本次运行的输出里，不改写脚本文本 |

### 6.7 非体积产物（R6）与隐式隐藏（R7）

判据是 `Shape` 的拓扑档位，只有一个入口（`getShapeKind`，`@faicad/faijs/shape-kind`），不是各处「句柄里数得出几个 solid」的探针。

```ts
type ShapeKind = 'vertex' | 'edge' | 'wire' | 'face' | 'shell' | 'solid' | 'compsolid' | 'compound'
```

解析顺序（先命中先用，`WeakMap` 缓存——形状不可变）：① BREP 句柄（`kernel.shapeType`，同步、权威）→ ② 网格槽（`meshFace` ⇒ `face`，`meshSolid` ⇒ `solid`）→ ③ 构造时写入的字段快照。两张派生表：

| 派生 | 规则 | 用在 |
|---|---|---|
| 体积性 `isVolumetric(s)` | `solid` / `compsolid` ⇒ 是；`face` / `shell` / `wire` / `edge` / `vertex` ⇒ 否；`compound` ⇒ 成员全部承载体积（**空组 ⇒ 否**） | R6 消费判定、R7 隐式隐藏、CLI 的 2D 过滤 |
| 渲染通道 `displayChannel(s)` | `wire` / `edge` / `vertex` ⇒ `wireframe`；其余 ⇒ `mesh` | 预览 |

**R6——非体积产物永不被消费。** `cad.extrude(f, 10)` 之后再写 `cad.extrude(f, 6)` 不再报 `already consumed`：草图是可以复用的输入；`sectionByPlane(body, …)` 也不再吞掉 `body`。体积型消费（R5）不变——`cad.union(a, b)` 照样消费两个实体。

**R7——隐式隐藏。** 体积型语句读取某个非体积变量时，该变量（连同它整条非体积派生链，**双向**：祖先与后代）标记为 `hidden: true, hiddenSource: 'implicit'`。它仍然可被后续语句读取——隐藏是显示事实，不是生命周期事实。

```js
const f = cad.beginSketch('XY').rect(60, 40).build()
const w = cad.outerWire(f)          // non-volumetric derived from non-volumetric
const face = cad.faceFromWire(w)
const plate = cad.extrude(face, 10) // absorbs `face` → face, w and f all end up implicitly hidden
```

显式声明会在该变量处**截断**扩散（按声明处理，且不再穿过它继续）：在上面第二行之前写 `f.keep()`，则 `f` 可见、`w` / `face` 仍隐藏。判不出来的值（`volumetricOf → undefined`）一律不动——不靠猜隐藏实体。

### 6.8 导出开关不对称

`--include-2d` 与 `--include-hidden` **不是**同一个开关：

| 开关 | 取回显式隐藏的终端 | 取回 2D 终端 | 说明 |
|---|---|---|---|
| `--include-hidden` | 是 | **否** | 诊断用：不改变「2D 落不进零件」这条判据 |
| `--include-2d` | 是（隐含） | 是 | R7 之后未消费的草图本来就是 hidden，只放行 2D 而不放行 hidden 等于什么都没放行。仅 STEP——STL 无法表达 2D 几何 |

CLI 还会打印草图为何消失（`Hidden N intermediate 2D terminal(s) absorbed by a solid: …`），而不是静默少写一个文件。

### 6.2 终端计算

对每个 shape 变量名（含 compound 变量）取「最后写者 P」；P 之后无任何语句消费它 → 终端。无生产者的变量（宿主手工注入）视为终端。

- 代码里的显式 `return [...]` 优先于 DAG 判定。
- `hidden` 只有显式为 `true` 才带字段，可见归一为 `undefined`（对齐宿主 `setNodeVisible(scopedId, !terminal.hidden)`）。

### 6.3 keep 语句的静态校验

keep 语句在提取期校验，违反项经 `CheckResult.errors` 上报，`stage: 'parse'`：

| 写法 | 结果 |
|---|---|
| `part0.keep()` / `part0.keepHidden()` / `part0.hide()` | 通过——为 `part0` 登记声明 |
| `part0.keep(x)`（任何实参） | `E_STATEMENT`：「keep() takes no arguments」 |
| `cad.keep(part0)` / `ns.keep(part0)`（命名空间 callee） | `E_STATEMENT`：应声明在变量上，不要走命名空间 |
| `part0.keep()` 而 `part0` 未声明 | `E_REFERENCE` —— 默认 `strict` 安全策略下，扫描器会先以 `E_SECURITY` / `SEC_FREE_IDENT` 拒绝未知标识符 |
| 任意参数对象里的 `{ …, keep: […] }` / `{ …, keepHidden: true }` / `{ …, hide: true }` | 提取期 `E_STATEMENT`（见 §6） |
| `cad.extrude(f, 10).keep()`（链式） | `E_STATEMENT`——声明只能写在变量上、独立成句 |

### 6.4 终端与执行产物

`ExecutionResult.outputs` 含**全部** Shape 变量（含中间结果），只是不进 terminals；`brepSolids` 与拓扑**按 terminals** 提取。非几何的 DAG 叶子（测量值、普通对象）进 `activeValues`，不进 `terminals`。

### 6.5 一句话口径（2026-11-14 补）

**几何算子的输入一律消费**——`cad.union(a, b)` 之后 `a`/`b` 都已 `consumed`，对同一变量再写一句算子会报 `was already consumed`。**要留下来就显式写 `<var>.keep()`（可见）或 `<var>.keepHidden()`（隐藏）**，不要靠"我后面还要用它"这种意图去推断（R5 只看引用，不看意图）。

唯一的例外来自形状的维度而不是作者的意图：**非体积输入（草图 / 面 / 线框 / 边）永不被消费**（R6）——两张 `cad.extrude(f, 10)`、`cad.sectionByPlane(body, …)`、`cad.outerWire(f)`、`cad.sketchOnFace({ on: base, … })` 都不会吃掉输入。`hide()` **不**制造这种例外：它只改可见性，实体该怎么消费还怎么消费。

消费规则默认是提示档（`consumeRule: 'warn'`）：消费后引用会输出 `[consume-rule:warn]` 提示，本次执行不释放句柄、继续正常运行；只有 `consumeRule: 'error'` 才抛 `E_USE_AFTER_CONSUME`。`keep()` / `keepHidden()` 只是把变量保持存活/可见，不是几何克隆。`check()` 会跑同样的静态消费预检，以非阻断 `W_USE_AFTER_CONSUME` 警告给出生产行、消费行与引用行号。

### 6.6 终端生命周期与量测时序

当一个 shape 变量被后续几何算子消费后，它的 BREP 句柄**不再保证可访问**——`brepSolids.get(name)` 对已消费变量返回 `undefined`。运行时不对此发出任何警告。要量测中间件，按以下姿势（按优先级排列）：

**a) 在消费之前量测**——在中间件进入消费算子**之前**，对其调用量测 op（非消费）：

```js
import * as cad from '@faicad/faijs'
let part0 = cad.box(10, 10, 10)
let vol = cad.measureVolume(part0)        // measure BEFORE union
let part1 = cad.union(part0, other)       // part0 now consumed
```

**b) 在库函数中用 `keep()` 包装**——在库函数体内保留输入，使其在消费算子后存活：

```js
import { keep } from '@faicad/faijs/sdk'

export const unionKeep = (...ms) => {
  keep(...ms)                    // ms survive this call
  return cad.union(...ms)
}
```

**c) 用 `setName` 并经 `executeScript({ includeOutputs: true })` 量测**——对于 Node.js 宿主，`includeOutputs` 选项返回所有命名 shape 变量（含已消费变量的失败前状态），`brepSolids` 提供 kernel 句柄用于直连量测：

```js
import { executeScript } from '@faicad/faijs/node'

const result = await executeScript(code, { includeOutputs: true })
const shape = result.activeValues.get('part0')
const { kernel, solid } = result.brepSolids.get('part0')
const vol = kernel.getVolume(solid)
```

**诊断信息**：当 `includeOutputs` 开启且被消费的终端此前被量测过时，`diagnostics` 中追加一条 info：`terminal '<name>' consumed by <op>; measure before consuming or wrap with keep()`。

---

## 7. 执行契约（`CadRuntime`）

### 7.1 工厂

```ts ignore-check
createRuntime(ports: HostPorts, libs?: Record<string, LibNamespace>, options?: CadRuntimeOptions): CadRuntime
```

执行面**只有 BREP 一条链**：没有执行模式，也没有第二个实现槽。`cad` 只支持 BREP，不支持 mesh——`cad` 内不存在 BREP/mesh 切换。所有 `cad` op 都跑在唯一的 BREP 链上；op 在当前引擎上跑不了就报错（`BrepUnsupportedError` → `failedAt`），不会自动切换路径。网格建模是独立的另一面——`cad_mesh` 命名空间（`@faicad/faijs-mesh`，§8.1）；`options` 装的是执行后端 / 安全策略等配置，不是模式。拓扑同样只在 BREP 面存在：mesh 完全不支持拓扑（没有 face/edge/vertex 拓扑、没有 `TopoRef`、没有拓扑表或假拓扑）；只有 `cad` 产出的 BREP 形状携带拓扑。

**cad 默认命名空间内置引擎**：`createRuntime`（core 入口）自注册 `cad` 为默认命名空间（`registerLib('cad', createApiNamespace(), { default: true })`）。这与 K5 不冲突——cad 经 `defineOp` 注册为均匀库数据，与第三方库走完全相同的 `registerLib` 路径，引擎并未对其特判。第三方库一律经 `runtime.registerLib(binding, ns)` 注册，库作者无需依赖任何门面包。

### 7.2 `CadRuntime` API

| API | 语义 |
|---|---|
| `execute(code, opts?)` | 全量执行：执行代码文本的每条语句 |
| `append(code, newIds, opts?)` | 增量追加：只执行新增语句（前缀已在持久 ctx） |
| `update(code, opts?)` | 增量更新：`plan` 算出失效集 → `reconcileCtx` → 按拓扑序从该集重算；无失效时零执行 |
| `check(code)` | 干跑校验：parse（语法闸门）→ schema（含 unknown-key）→ 引用预检 → `CheckResult` |
| `registerLib(binding, ns)` | 注册库命名空间（第三方库通道） |
| `setTopology` / `getTopology` / `deleteTopology` / `buildBrepTopology` | 拓扑注入与构建 |
| `dispose()` | 释放全部 BREP 句柄与缓存 |

三个执行入口**都是公开接口，输入是代码文本**（`execute` / `append` / `update`）；引擎在内部解析文本。增量语义按内容寻址（§13.2）。

`CheckResult = { ok, errors: CheckError[], warnings, script? }`，其中 `script` 提供 `{ statements, callees, calls }` 供 AI 自我修正。`callees` 保持每条顶层语句主 callee 列表；`calls` 是按源码顺序出现的完整调用列表，包含嵌套的 `cad.<op>(...)` 调用（如 `alignTo(extrude(profile(...)))` 中的 `profile`、`extrude`）。

### 7.3 `ExecutionResult`（宿主主要消费面）

```ts ignore-check
export interface ExecutionResult {
  outputs: Map<PartName, Shape | CompoundShape>   // all shape variables, intermediates included
  brepChain: BrepChainState                       // BREP chain state (per-part handles)
  terminals: TerminalShape[]                      // DAG leaf terminals
  infos: string[]
  failedAt?: { index: number; callee: string; message: string }
  brepSolids?: Map<PartName, { solid: BrepHandle; kernel: BrepEngineApi }>
  topology?: Map<PartName, PartTopology>
  compounds?: Map<PartName, PartName[]>           // compound variable -> member names
  changed?: PartName[]                            // variables whose value changed this run (full & incremental); undefined when zero-change path produces no re-execution
  activeValues?: Map<PartName, unknown>           // live but non-geometric leaf values
  measurements?: ShapeMeasurement[]              // full measurement snapshots (only when measure mode is on; see §18)
}
```

执行器能分类的失败，`failedAt` 额外带诊断字段：`lineNo`（1 基）、`code`（`E_VAR_REDECLARED` / `E_VAR_UNDEFINED` / `E_UNKNOWN_MEMBER` / `E_TYPE_MISMATCH`）、`expr`（出错语句，截断到 120 字符）、`varName`（该语句写入的变量）。

`E_UNKNOWN_MEMBER` 的语义是「这个命名空间里没有这个名字」：报错给出命名空间名、缺的成员，以及**够近时的一个候选**（`did you mean "fromBrep"?`）。它刻意**不列**该命名空间的成员清单——`cad` 有一百多个名字，一个错别字不该换来一屏清单。它只在 receiver 能解析成**已装配命名空间**（宿主注册的库或内置 `cad`）时抛出；对脚本内对象的调用仍报 `E_TYPE_MISMATCH`——那种情况猜命名空间只会把作者指向错误的地方。

CLI 在失败信息下方打印三行源码上下文：出错行居中，上下各一行邻行，每行前置行号，出错行以 `>` 标记。成员拼错因此长这样：

```text
✗ part.faijs: line 2 (statement 2, callee: fromBrepX): E_UNKNOWN_MEMBER: cad_mesh has no "fromBrepX" (at line 2) — did you mean "fromBrep"?
    1 | let b = cad.box(20, 20, 5, { align: 'min' })
  > 2 | let m = cad_mesh.fromBrepX(b)
    3 | let g = cad.gears…
```

### 7.4 `ExecuteOptions`

```ts ignore-check
export interface ExecuteOptions {
  params?: Record<string, unknown>
  inputGeometryMap?: Map<PartName, Shape>
  sceneCode?: string                               // whole-scene code text for cross-part refs
  partTransform?: { position: Vec3; scale?: Vec3 }
  startIndex?: number
  topology?: 'auto' | 'brep' | 'off'
  executionTimeoutMs?: number                      // whole-run guard (optional, default off) → E_EXEC_LIMIT
  beforeStatement?: (info: { lineNo: number; callee: string }) => void  // pre-statement hook (direct path)
}
```

公开执行入口**恰好三个**——`execute(code)` / `append(code, newIds)` / `update(code)`，全部接收代码文本；**不存在第四个入口，也没有 `ExecuteCodeOptions`**。`sceneCode` 携带跨 part 引用的整场景代码文本。

**执行护栏**（`executionTimeoutMs`，可选、默认关）：覆盖 execute/append/update 全程（含每个本机函数重放）的整轮超时；超时抛 `ExecutionLimitError`（`E_EXEC_LIMIT`），保护 worker/UI 免于长时执行。循环语法已随 2026-12-11 控制流收窄删除，模型代码不再存在「进入后永不返回」的单元；护栏继续兜住超大平铺脚本与巨型表达式求值等资源型长跑。

### 7.5 增量执行语义

- **按内容寻址**：语句身份键 = 带命名空间的被调函数 + 整个 positional 槽的 JSON + 各依赖的内容指纹；参数语句为 `param|JSON(value)`；**本机函数调用为 `local.<callee>#<bodyHash>`**——编辑函数体使所有调用它的语句 key 变化、下游重算，未改动的函数体零重算。keep 语句（`part0.keep()`）**不是语句**：它不产出 `StatementSummary`、不产出输出、不占 key，因此声明或撤销保留只改变哪些变量存活，不重算任何几何。
- **持久 ctx**：脚本变量存于跨执行存活的容器，支持原地重赋值。
- **重放范围**：`plan` 算出失效集，从首个变更点重放；无失效则零执行。**本机函数调用是单一执行单元**——整个函数体作为一个整体重放（函数体内无语句级 diff）；函数体中间变量永不进入顶层 ctx 或终端判定。
- **函数 BREP 域**：本机函数运行期间新产生的 OCCT 句柄被登记；返回时除返回值可达句柄外的全部瞬态句柄被释放（`finally`，异常路径同样）。函数体内的 `cad.*` 调用产生几何但永不进入顶层 `solidCache`；只有返回值的句柄进入。

### 7.6 库契约三面

旧的 `ExecContext` 把内核、身份槽与 DAG 查询塞进一个注入的 `exec` 对象，已废止。现行契约是三个**显式 import** 的面，全部从 `@faicad/faijs/sdk` 导出。

**面 A —— Backends（宿主注入一次，库 import 访问）**

```ts ignore-check
configureBackends(backends: Backends): void   // called once at host startup
getBackends(): Backends                       // throws when unconfigured; no silent default
export interface Backends {
  readonly contractVersion: number
  readonly config: { brepEngineId?; hostEnv?; scriptExportPolicy? }
  readonly kernel: { readonly brep: unknown | null; readonly csg?; readonly sdf? }
  readonly fonts; texture; assets; events
  readonly cad?: LibNamespace
}
export const CONTRACT_VERSION = 3
```

**面 B —— Shape 构造器（库零记账）**

```ts ignore-check
solid(mesh): SolidShape                       // every mesh product must be created here
fromBrep(mesh, holder): SolidShape            // BREP product: registers handle + face evolution
compound(children): CompoundShape             // structure (hierarchy), not new geometry
isShape(v) / isCompound(v) / isCompoundLike(v)
hasBrep(shape): boolean / brepOf(shape): unknown | undefined
```

**面 C —— keep 声明（库函数体内调用）**

```ts ignore-check
keep(...shapes): void        // keep and render
keepHidden(...shapes): void  // keep but do not render on canvas
```

这两个属于**库**通道：登记在正在执行的语句上。脚本永远不调用它们——脚本写独立语句 `part0.keep()` / `part0.keepHidden()`（§6），那是语言层识别的编译期声明、执行期的 no-op。库级**没有** `hide()`：隐藏是作者对画布的显示决定，不该由库替调用方做主。库级**没有** `hide()`：隐藏是作者对画布的显示决定，不该由库替调用方做主。

**两条禁令**：库**不得**访问引擎内部可变状态（无 `currentStmt`／`script`／`outputCache`／`brepChain`）；库**不得**查询或修改 DAG（无 `dependentsOf`／`touch`，禁止原地改写已发布的 Shape）。这些能力由引擎侧承担：`changed` 由引擎比对推导，装配变换的下游失效由引擎 `computeDownstream` 完成。

### 7.7 错误体系（Result 原生）

faijs 全面对齐 `Result`／`BrepError` 体系（最早源自 brepjs vendor 树，现为 core 第一方实现），作为三个 API 面的**主**错误机制。

| 面 | Result 处置 | 消费者写法 |
|---|---|---|
| ① TS 兼容面 | `Result<T>` 原样返回 | `const r = fuse(a, b); if (isErr(r)) …` |
| ② cad 脚本面 | 语句边界 unwrap：`err` → `ExecutionResult.failedAt`（带语句上下文） | `let p = cad.union(a, b)` — err → 语句失败 |
| ③ 库边界面 | 库内原样；边界 unwrap | 库内用 `ok`／`err`／`andThen`；边界在语句边界 unwrap |

**关键原语**（第一方实现在 `packages/core/src/result/result.ts` 和 `result/errors.ts`——原 brepjs 模块的同源复制，经 `@faicad/faijs` 和 `@faicad/faijs/api/compat` 导出）：

```ts ignore-check
ok<T>(value: T): Ok<T>
err<T>(error: BrepError): Err<T>
isOk<T>(r: Result<T>): r is Ok<T>
isErr<T>(r: Result<T>): r is Err<T>
map<T, U>(r: Result<T>, f: (v: T) => U): Result<U>
andThen<T, U>(r: Result<T>, f: (v: T) => Result<U>): Result<U>
unwrap<T>(r: Result<T>): T   // throws if Err
```

**`BrepError`** 携带 `kind`／`code`／`message`／`suggestion`／`metadata`；`BrepErrorCode` 常量表枚举全部错误类别。完整表见 `packages/core/src/result/errors.ts`。

**语句边界 unwrap**：库边界包装器（和 `defineOp` 的 Result 感知边界）调用共享的 `unwrapResult(r, opName)` 叶子。当结果为 `err` 时，unwrap 抛出携带 op 名和 `BrepError` code 的执行错误——引擎已有的语句级 catch 将其转为 `ExecutionResult.failedAt`。这意味着**存量 `.faijs` 脚本零修改**：错误面与之前的 throw 行为完全一致。

### 7.8 库接纳（`compat: true`）

以 `runtime.registerLib(binding, ns, { compat: true })` 注册的库命名空间被接纳进语句面：已经 `defineOp` 声明的函数按其 spec 原样透传；裸库函数被提升为 faijs op，`fn.outputs` 是裸函数上唯一被识别的多产物标注（映射到 op 的 `outputs` spec）。提升机制是引擎内部实现（`api/internal/compat-op.ts`）；库作者只需要 `docs/library-dev-guide.md` 里的行为契约。

### 7.9 BREP 引擎可切换性与 `kernel` 标记

BREP 引擎在**装配期**切换（非运行时）：宿主经 `registerBrepEngine` 注册唯一默认引擎（§8.2），此后注册表只读。每个引擎暴露 BREP 执行面；**静态判定，禁止运行时回退**——op 在当前引擎上能否执行，由成员的 `kernel` 标记对当前引擎身份在执行前静态决定，绝不 try-catch 探测。

**所有 `cad` 成员都有显式 `kernel` 标记（`'common' | 'occt' | 'smlib'`），不存在「未声明 = 中立 = 全引擎」。** `kernel:'occt'` / `'smlib'` 的成员只在其所属引擎上可执行；`kernel:'common'` 成员只按共同 L1 面实现。smlib 仅部分支持的成员带布尔 `partial: true` 标记（如 `chamfer`、`loft`）：预检只报 `partial`，不判定具体参数，实际执行不报错即支持、报错即不支持，运行时不做额外门禁。引擎独占原生方法只经静态生成的 `occt` / `smlib` 命名空间暴露，共同能力不进入这两个命名空间。规则见 §7.11。

**内核能做什么由代码写死，不由元数据声明。** 没有能力表、没有 op 侧能力清单、也没有分派层要查的东西：引擎适配器本身就是事实。op 实现体唯一需要问引擎事实的地方是 `brep/engine/native-history.ts`——它的 `hasNativeHistory(kind)` 只回答一个问题「当前引擎原生实现这个 `*WithHistory` 核函数吗」，且只依据引擎身份回答。op 实现体据此静态分轨（例如 `booleanBrep` 在内核提供时走权威面演化轨，否则走 L1 裸调用）。

### 7.10 compat op 内核获取

compat op（原 brepjs 投影的第一方 `brep-operations` 重实现）经共享的 `getBrepApi()` 桥（§8.2）取内核——原**装配期适配器注入**机制（`injectCurrentBrepEngineAsKernel()` / `wrapBrepEngineApi()` / vendored 内核注册表）已随 brepjs vendor 树一并删除（2026-09-25 core-decouple）；历史上的三层包装保留在下方供参考。

`wrapBrepEngineApi()` 的三层包装（2026-09-23 收敛，历史）：

1. **胶水方法在包装层合成**——`createVector3d` / `createPoint3d` / `createDirection3d` / `createAxis1` / `createAxis2` / `createAxis3` 在 vendored 面是纯 JS 数据字面量构造器（零内核调用——属于*调用约定*而非内核能力），因此由 `wrapBrepEngineApi` 为任何引擎合成，而不加进 `BrepEngineApi`（否则每个适配器被迫实现无几何意义的样板）。字段形态逐字复制 vendored occt 适配器；`delete` 必备（vendored `withKernelPnt/Vec/Dir` 在 `finally` 中调用）。`assertGlueMethodsComplete` 保留为防线，防未来手工构造的适配器漏合成。
2. **测量方法映射**——vendored 测量面调用 `kernel.volume / area / length / centerOfMass / linearCenterOfMass / boundingBox`（自有命名）；包装层映射 `volume→getVolume`、`centerOfMass→getCenterOfMass`（vec 对象 → `[x,y,z]` 元组）、`boundingBox→getBoundingBox(_, true)`（`{xmin..zmax}` → `{min:[..], max:[..]}`）；`shapeType` / `isNull` 同名同义透传。vendored `KernelShape`（句柄视图或裸 number）调用前先 unwrap。
3. **显式契约缺口登记**——`UNMAPPED_VENDORED_MEASURE_METHODS = ['area', 'length', 'linearCenterOfMass']`：`BrepEngineApi` 无 `getSurfaceArea` / `getLength` / `getLinearCenterOfMass`，这三个 vendored 查询在任何非 occt 引擎下无源可映射。它们在适配器上保持 `undefined`（绝不补桩、绝不伪造 0）；`measureSurfaceProps` / `measureLinearProps` 在引擎契约扩展前维持 occt-only（独立议题）。

注入跟随当前注册引擎（历史）：`injectCurrentBrepEngineAsKernel()` 的短路判据与 `isKernelInjected()` 一致（`_injected || getActiveKernelId() !== null`），且桥接侧注入缓存与 vendored 内核注册表都有 test-only 重置钩子（`__resetKernelInjectionForTests()` / `__resetKernelRegistryForTests()`）。生产路径永不调用。注册 id（`VENDORED_OCCT_KERNEL_ID = 'occt-wasm'`）是注册表槽位名，非引擎身份标识。以上均已随 vendor 树删除；当今引擎访问出口是 `getBrepApi()` / `getOcctKernel()`（§7.11）。
### 7.11 引擎分层（L1/L2/L3）与 `kernel` 标记

引擎面按三层拆分（narrowing plan §1，D11）：

- **L1——共同契约面 `BrepEngineApi`**：双方适配器都真实现的方法；方言差异由适配器消化。可移植代码（`kernel:'common'` op、第三方库）只能经 `getBrepApi()` 调 L1。
- **L2——平台原生面**：`OcctKernel` / `SmlibKernel` 实例本身，原样类型、零归一。只有平台特定代码触碰它——适配器文件、标注 `@platform` 的文件，或经静态生成的 `occt` / `smlib` 命名空间暴露的引擎独占方法。
- **L3——声明面**：`cad` 全成员显式 `kernel` 标记（`'common' | 'occt' | 'smlib'`，`partial: true` 表示 smlib 部分支持）及引擎命名空间成员表。没有「未声明 = 全引擎」路径。

平台 op 通过 `kernel` 标记自证身份（`'occt'` / `'smlib'`），`kernel:'common'` 成员只能走 L1。规则：

1. **引擎身份最先判定**——引擎不匹配时在调用实现之前抛 `BrepUnsupportedError`（D11-2），没有任何模式会跳过这项检查。
2. **执行前拦截**——未知引擎或非目标引擎上直接失败；`partial` 不参与静态拦截，由实际执行决定。
3. **`brep_mock` 豁免**（D11-3）：mock 是测试替身，故意放行引擎身份判定。
4. **脚本面引擎独占入口**——共同能力留在 `cad`；只有对应引擎独有的原生方法（含登记豁免项）进入静态生成的 `occt` / `smlib` 命名空间。
5. **静态预检**——`runtime.check(code, { engine })` / CLI `--engine` 逐语句输出 `ok / partial / unsupported / unknown`，与运行时门禁同源。

### 7.12 查询平台限定

`createRuntime` 通过 `registerLib('cad', …, { default: true })` 注册内置面（§10.6），因此 `cad` 就是一个已注册的绑定，回答与任何已注册库相同的两个查询：

| 查询 | 回答 |
|---|---|
| `runtime.describeLib('cad')` | 逐 op 的 `kernel` 标记（含 `partial`，来自统一 kernel 映射表） |
| `runtime.libsUnder(engineId)` | 整个已注册面（含内置 `cad`）的「可调用 / 静态拒绝」两分，每条拒绝都带原因 |

两者读的都是执行期引擎校验实际强制的那份 `kernel` 标记，所以查询结果不可能与实际执行不一致。


---

## 8. 几何契约（BREP 单链）

`cad` 面只有一条执行链——BREP（OCCT / smlib）。每个 `cad` op 只声明一个实现，即它的 `brep` 槽（`defineOp({ brep })`，§10.3）；没有第二个槽、没有执行模式、没有运行时回退（R-7）。网格形状不属于 `cad` 面：网格建模只属于独立的 `cad_mesh` 命名空间（`@faicad/faijs-mesh`），其 op 从不经 `defineOp` 声明；两面之间只在 `cad.fromMesh` 与 `cad_mesh.fromBrep` 处交汇。拓扑只在 BREP 面存在：`cad_mesh` 完全不支持拓扑；mesh 形状上的 `faceRanges` 只是显示三角分组，不是拓扑。

### 8.1 实现槽与引擎校验（静态判定，禁止运行时回退）

op 实现经 `defineOp` 声明（§10.3）；返回的 op 带 `brep` 实现与可选的 `kernel` / `partial` 标记（缺省由统一 kernel 映射表补齐）。op 被调用时：

1. **输入门禁**——自动收集几何输入（`args.filter(isShape)`）；`needsSolid` / `paramDims` 门禁最先执行（§10.3）。
2. **引擎身份判定（D11-2）**——只读取 op 的 `kernel` 标记（`'common' | 'occt' | 'smlib'`）：`'common'` 不设门禁；`'occt'` / `'smlib'` 要求当前内核匹配，不匹配时在调用实现之前**抛 `BrepUnsupportedError`**（`brep_mock` 按 D11-3 豁免）；`partial` 不在运行时额外拦截。已删除的 `engines` 字段不再被读取，仍携带该字段的声明会直接报迁移错误并指向 `kernel`。
3. **执行 `brep` 实现**——在唯一的 BREP 链上运行并返回几何产物；`defineOp` 边界解包 `Result`、把产物（`fromBrep`）收进该语句的 BREP 域（§7.7）。

`BrepUnsupportedError` 与 `Result` 错误都被引擎捕获为 `ExecutionResult.failedAt`。不存在降级到 mesh 的路径：BREP 链上抛异常就是缺陷或能力缺口，必须作为失败暴露。

### 8.2 引擎注册表

引擎注册表（`brep/engine/registry.ts`）保留两个槽位，装配后都由 `freezeEngineRegistries()` 冻结为只读：

```ts ignore-check
registerBrepEngine(id: string, provider: BrepEngineProvider): void  // first registrant becomes default
registerMeshEngine(id: string, engine: MeshEngine): void
getActiveBrepEngine(): Promise<BrepEngine>   // async provider, result cached
getActiveMeshEngine(): MeshEngine
freezeEngineRegistries(): void               // freeze after assembly; further registration throws
export interface BrepEngine { readonly id: string; readonly primitives: BrepEngineApi }
export type BrepEngineProvider = () => Promise<BrepEngine>
```

**BREP 槽**服务 `cad` 面；**mesh 槽**服务网格面（`cad_mesh`），`cad` 的 op 执行从不读取它，它也不是执行模式。**注册只发生在宿主启动装配期，注册表运行期只读**；不提供 unregister／setDefault／运行时切换。OCCT 作为默认 BREP 引擎由适配器 `ensureOcctDefaultEngine()` 幂等装配。

**引擎就是它的原语。** 没有可挂的声明：适配器的实现就是该引擎能力的全部陈述，`BrepEngine` 只带 `id` + `primitives`。op 实现体唯一可能要问的引擎事实——「这个引擎原生实现 `XWithHistory` 吗」——在 `brep/engine/native-history.ts`（`hasNativeHistory(kind)`，§7.9），依据引擎 id 回答，故永不可能与注册表不一致。某引擎缺什么，表现为 L1 方法背后没有真实现，而不是名单里少一项。

### 8.3 `BrepChainState`

```ts ignore-check
export interface BrepChainState {
  solidCache: Map<PartName, BrepHandle>       // present = on the BREP chain
  kernel: BrepEngineApi | null                // active BREP engine (nullable for historical reasons)
  partTransform?: { position: Vec3; scale?: Vec3 }
  meshShapeCache?: Map<PartName, WasmMesh>    // tessellation cache (topology mesh = display mesh)
}
```

**生命周期**：solid 所有权在**持久 `solidCache`**（重算顶替释放 / `dispose` 释放）。

### 8.4 Shape 与身份槽

`Shape` 是**必有载荷**（显示三角化 + 每个 `cad` 产物的 BREP 句柄）。身份表（`created` WeakSet / `slots` WeakMap / `shapeToName`）挂在 `globalThis` 上的全局锚点 `runtime-state`——这让"两份 faijs 代码"（宿主 bundle 一份、第三方库打进一份）共享同一份状态，避免 Shape 身份孤岛。

`isShape` 只认构造器产物（WeakSet 登记），是终端判定的唯一依据。`isCompoundLike` 是结构判定（`kind === 'compound' && Array.isArray(children)`），引擎内部的终端／消费判定用它，对第三方返回的未注册 compound 同样生效。

### 8.5 链外产物

`cad` op 用 `fromBrep` 产出带 BREP 句柄的 `Shape`；改用 `solid()` 构造的产物没有 BREP 句柄，属于**链外**。没有降级通道：下游需要实体输入的 `cad` op 会拒绝链外输入（`E_OP_NEEDS_SOLID` / 类型不匹配），而不是切换到网格实现。`part-brep-lost` 事件由**引擎统一发送**：判据是语句有几何输入，但输出不在链上。

### 8.6 BREP 句柄语义

`BrepHandle` 是内核句柄——一个索引引擎自身对象表的数字，从 `0` 起分配。**句柄 `0` 是合法句柄**，所以 `if (!handle)` 从来不是存在性判定：它对引擎返回的第一个句柄为假。

- 判空必须显式——`handle === undefined`；当该值也可能不是句柄时，用 `Number.isInteger(handle)`。
- `NaN` 也不是「不存在」的哨兵；它是坏值，要暴露而不是当作缺席。
- 这条规则覆盖引擎边界上一切 number 域的值——句柄、下标、序号都不是布尔，truthiness 对其中任何一个都不是有效性判据。

### 8.7 基元落位契约（`pnt`，FreeCAD `Part` 口径）

`packages/core/src/anchor.ts` 是唯一裁决点，两条链路（brep / mesh）都只调它，因此同一份参数必然得到**逐点相同**的包围盒。

**只有一个落位参数：`pnt`**——该图元的**构造原点**，含义按图元不同（这也是 FreeCAD `Part.makeBox/makeCylinder/makeSphere` 的 `pnt`）：

| 图元 | `pnt` 指 | 裸调 `pnt = [0,0,0]` 的包围盒 |
|:--|:--|:--|
| `box` / `wedge` | 最小角点 | `0..w` / `0..d` / `0..h` |
| `cylinder` / `cone` | 底面圆心（轴心） | `−r..r` / `−r..r` / `0..h` |
| `sphere` | 球心 | `−r..r` 三轴 |

- 唯一公式（逐轴独立）：`bbox_min = pnt + nativeMinOffset`，`nativeMinOffset` 为 box `0`、cylinder/cone `(−r,−r,0)`、sphere `(−r,−r,−r)`。不再有 `align` / `centered` / 默认对齐表。
- 没有「anchor」概念：想居中或贴面，用 `cad.alignTo(件, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })`，不要手算 `pnt` 偏移。
- `align` / `centered` 已删除：传入抛 `E_ARGS_REMOVED`（提示指向 `alignTo`）。`AlignMode` / `AlignSpec` / `E_ANCHOR_CONFLICT` / `E_INVALID_ALIGN` 一并删除。
- 历史名 `at`（sphere 为 `center`）在类型上保留为 `@deprecated`，运行时静默等价于 `pnt`：两个都给且不同值 → `E_ARGS_DUP`。**文档面（JSDoc / op-index 参数表 / 提示词）不出现历史名**。

平面映射约定见 `docs/op-index.zh.md` §1：`plane:'XZ'` 的剖面局部 `(u,v)` 映射到世界 `(x=u, z=v)`，`v >= 0` 的剖面落在 +Z 半侧；`plane:'XY'` 为 `(x=u, y=v)`。

---

## 9. 宿主契约

### 9.1 `HostPorts`

```ts ignore-check
export interface HostPorts {
  csg?: CsgBackend
  sdf?: SdfBackend
  fonts?: FontProvider
  texture?: TextureSampler
  assets?: AssetResolver
  events: EventSink   // required: emit('part-brep-lost', { partName, callee, reason })
}
```

除 `events` 外全部可选——Node 测试环境可只提供 BREP 引擎，BREP 路径的 op 不依赖 Ports。

### 9.2 宿主消费契约（3d_editor）

- 统一从 `@faicad/faijs/browser` 导入。
- 执行统一走 `CadRuntime.execute` / `append` / `update` / `check`（代码文本进，`ExecutionResult` 出）。
- **宿主不得重复实现 DAG 叶子过滤**（终端语义是引擎产物）；几何变更必须走脚本语句。
- 场景树层级从 `ExecutionResult.compounds` 构建；终端几何提交按 `result.terminals`；`brepSolids`／`topology` 直接消费（STEP 导出、拓扑重建）。
- **STEP 导出**：mesh 零件也可导出，区别只是三角化（faceted）STEP 而非精确 BREP 实体。按零件类型分别处理（精确 vs 三角化），不要整段失败。

---

## 10. API 层与第三方库

### 10.1 函数目录（`cad` 命名空间）

`cad` 是**平台面**：core 自己提供的部分。名字、参数、默认值与必填/可选状态以 `docs/ops-api-inventory.md` 为准（由 op 声明生成的产物，禁止手改）；下表只固定类别与其手写成员。

| 类别 | 手写平台 op |
|---|---|
| 创建类 | `box` `sphere` `cylinder` `cone` `wedge` `screw` `sdf` `sketch`（缺省出面；`as:'wire'` 出 1D 曲线） |
| 1D 曲线 | `wire`（折线/闭合/平滑） `helix`（平台 `kernel: 'occt'`）——运行期 `kind` 解析为 `'wire'` / `'edge'`（§6.7） |
| 变换类 | `translate` `rotate` `scale` `place` `applyMatrix`。分工：`translate` 纯平移；`rotate` 纯旋转；`scale` 纯缩放（标量或 `[x,y,z]`，`[s,s,s]` 归一为等比）；`place` 刚体 `T∘R` 放置、不含缩放；`applyMatrix` 全仿射兜底 |
| 扫掠／放样 | `sweep` `loft`（平台 `kernel: 'occt'`）。`sweep(profile, spine, opts)` 是一次调用入口：先读脊柱事实（边类型、G0 折角、断裂、闭合），据此选 `single` / `miter` / `segments` / `closed`，把截面落到路径上，再对产物做判据（体积恒等式、端面法向、包围盒覆盖）。扫不出正确几何的脊柱在**扫之前**就用 `E_SPINE_*` 拒绝。`sweepRaw` 保留原始内核控制面，只判体积恒等式 |
| 特征类 | `extrude` `revolve` `knurl` `chamfer` `fillet` `filletVariable` `shell` `draft` `thicken`（平台 `kernel: 'occt'`） |
| 布尔 | `union` `subtract` `intersect`，外加纯别名 `fuse`（= `union`）与 `cut`（= `subtract`）——同一函数对象，没有第二套实现 |
| 分割／阵列 | `split`（双输出，解构 `const { front, back } = …`） `splitByPlane`（具名产物 `{ positive, negative }`，解构消费） `sectionByPlane`（截面曲线的 1D compound） `linearPattern` `circularPattern` `gridPattern` `rectangularPattern` `mirrorJoin` `mirror` `clone` |
| 修复 | `defeature` `reverseShape` `unifySameDomain` `sew` `sewAndSolidify` `removeHolesFromFace` |
| 导入／结构 | `import_brep` `import_step` `compound` |
| 查询 | `faceNormal` `bboxCenter` `bboxMin` `bboxMax` `edgeRef` `faceRef` `volume` `centerOfMass` `isValid` `isEmpty` `isEqualShape` `isSameShape` `getShapeKind` |
| 装配求解 | `jointTrajectory` `inverseKinematics` `mechanismDOF` |
| 资产 | `asset` |

> STEP 导出：`exportStep` 走 `occt` 的 XCAF 装配通道（层级、成员名/颜色、`unit` 成对声明）；其他引擎在执行前静态拒绝（`E_BREP_UNSUPPORTED`）。

> SVG 视图投影：`projectViewCurves` / `projectViewSvg` / `projectView` / `projectSheet` 要求当前 BREP 引擎的 L1 面提供 `projectCurves`：`occt`（HLR `projectEdges`，六组映射为 `category` 的 sharp/smooth/outline）与 `smlib`（通过 `@faicad/smlib-wasm` 的 `smw_project_hlr` 调用 SMLib `SmHCR`；仅有 visible/hidden，无 `category`）。投影保留原生曲线类型（`line` / `circle` / `ellipse` / `bezier` / `bspline` / 圆锥曲线 / offset），并带可见/隐藏与可选 category；只有导出 SVG 时才近似——line/circle/ellipse 及 3 次以内多项式 Bezier/B-spline 精确输出（`L` / `A` / `Q` / `C`），SVG 不支持的有理或高次 B-spline、双曲线、抛物线、offset 按 `curveTolerance`（默认 `1e-3`）近似。`projectViewPolylines` 对类型化曲线采样。SMLib 路径使用 `tol3d = max(1e-4, min(0.1, bboxDiagonal * 1e-4))`、`angTolRad = 0.1`，并开启 displaySeams 与 displaySmoothEdges。未提供 `projectCurves` 的引擎报 `E_ENGINE_UNSUPPORTED`。

除手写集合外，`cad` 还承载**生成的第一方 BREP op**（`torus`、`viewCamera`、`projectView`、`shell`、`offset` 等），由 `defineOp({ brep: __own_* })` 直连构造；它们的归属地是 `docs/ops-api-inventory.md`。

> 注：表中"特征类"是 faijs 函数目录的内部类别名（对既有几何做修改的操作），与宿主层"特征（feature）"术语无关——后者是通用 CAD 术语，由 1 到多个 op／函数调用实现（见 §2 R-9）。

**完整参数契约（默认值／必填）以 `docs/ops-api-inventory.md` 为准**（由 api JSDoc 生成的产物，禁止手改）。

### 10.2 消费语义（声明驱动）

消费不由 op 类别硬编码决定，而是**声明驱动**：默认消费（R5），非体积输入永不消费（**R6**，§6.7），保留由库函数体的 `keep()` / `keepHidden()` 声明，或被脚本级 `<var>.keep()` / `<var>.keepHidden()` / `<var>.hide()` 语句覆盖。**不存在参数位形态**——选项对象里的 `{ keep: […] }` 是 `E_STATEMENT`（§6）。

| 库函数 | 声明 | 效果 |
|---|---|---|
| `group` / `assembly` | `keep(...members)` | 成员不被消费，成员与 compound 双双显示。脚本一个字都不用写——`cad.assembly({ …, members })` 里写 `keep` 键会被拒 |
| `copy` / `clone` / `mirror` | `keep(input)` | 源不被消费，源与副本都显示 |
| `linearPattern` / `circularPattern` / `gridPattern` / `rectangularPattern` / `mirrorJoin` | `keepHidden(input)` | 源保留但 canvas 不渲染（阵列是复制，不是合并） |
| 布尔系（`union` / `subtract` / `intersect`，含别名 `fuse` / `cut`） | *（无）* | **消费全部输入**——布尔把操作数合并成一个结果，操作数因此离场。要留一个就在脚本里写 `<var>.keep()` / `<var>.keepHidden()` |

`fuse` 是 `union` 的别名、`cut` 是 `subtract` 的别名——同一函数对象、一套实现、行为毫无差别（§10.1）。

### 10.2.1 布尔默认恢复与阵列刀体差集

布尔 op（`union` / `subtract` / `intersect`、别名及 `cad.boolean`）默认鲁棒：主内核结果抛错或未通过出口体检时，两条布尔路径共用同一固定恢复阶梯——`explode-solids` → `unify-inputs` → `grouped-boolean` → `fuzzy-*`（仅当调用方未传 `fuzzyValue`/`glue` 时自动使用 `fuzzyValue = 1e-6`）。每一级都由同一体检复检，首个通过级被采纳并发 `W_BOOLEAN_AUTO_RECOVERED`（`details.method`），如实说明该结果的拓扑账本追踪已丢失（对其解析持久 `TopoKey` 会抛 `E_TOPO_NO_ROLE_TABLE`）。全部失败仍抛既有错误码，`details.attempts` 记录每一级结果。主路径通过的行为逐位不变，也不发新 notice。为避免高面数 NURBS 装配卡顿，输入总面数超过 128 时跳过 R2–R4（在 `attempts` 记 `skipped`），R1 仍执行。

阵列刀体做差集用 `cad.pattern(tool, rule, { as: 'shapes' })`（独立副本、源保留、不融合）配合 `cad.boolean([base], tools, 'subtract')`（一次成组 OCCT 布尔调用），不要反复调用 `cad.subtract`。`cad.pattern` 同时支持 `{ mode: 'sites', sites: [[x,y,z], …] }` 三维绝对位置表。

### 10.3 库函数统一形态（defineOp）

库函数统一用 `defineOp`（`@faicad/faijs/sdk`）声明实现——`defineOp` 是唯一的 op 声明路径，没有手写分派（见 §8.1）：

```ts
import { defineOp } from '@faicad/faijs/sdk'
import type { Shape } from '@faicad/faijs/sdk'
import type { BrepHandle } from '@faicad/faijs/brep/engine/types'

interface MyParams { size: number }
declare function myOpBrep(input: Shape, params: MyParams): BrepHandle

export const myOp = defineOp({
  brep: (input: Shape, params: MyParams) => myOpBrep(input, params),
  paramDims: { size: 'length' },
})
```

`defineOp` 的约束：

- `brep` 是**唯一**实现槽（`defineOp({ brep })`）。2026-12-15 分面后网格面住在 `@faicad/faijs-mesh`、经 `cad_mesh` 命名空间暴露，`defineOp` 永远够不到它；两面之间只有两个跨界 op（`cad.fromMesh`、`cad_mesh.fromBrep`）。
- 几何输入自动收集（`args.filter(isShape)`）；多产物函数用 `outputs: string[]` 声明（如 `split` 的 `{ front, back }`）。
- `needsSolid: true` 断言「首个几何输入必须承载体积」：`face` / `wire` / `edge` 输入会在**实现体执行之前**被拒，报 `E_OP_NEEDS_SOLID` 并附修法（`cad.fillet(face, …)` → 「先把轮廓变成实体，例如 cad.extrude(profile, height)」）。这是输入维度断言，不是产物分层声明，目前由 `fillet`、`chamfer` 声明；合法接受 2D 输入的 op（`extrude`、`sweep`、`sectionByPlane`、`sketchOnFace`）不得声明它。
- 只有一条执行链（BREP），没有模式切换：op 未点名当前引擎时抛 `BrepUnsupportedError`，落成 `ExecutionResult.failedAt`。网格产物永远进不到 op 的 `brep` 实现。

#### 量纲声明纪律（`paramDims` / `spec`）

每个 `defineOp` / `compatOp` **必须**声明 `paramDims`（或对结构化参数用 `spec`）。这是**必填字段**，由 `scripts/check-op-dims.mjs` AST 守卫强制（CI 硬门禁）。

- **`paramDims`**：`Record<string, DimParamValue>`，其中 `DimParamValue = DimName | 'plain'`。每个 key 是脚本面参数名，值为其量纲（`'length'`、`'angle'`、`'mass'`、`'temperature'`、`'time'`、`'current'`）或 `'plain'`（显式无量纲，如 `segments: 64`、`count: 3`）。
- **`'plain'` 不是豁免通道**——它是同一条声明语句取不同值，每个数字参数都被显式穷举。
- **`spec`**：`paramDims` 的替代方案，用于结构化/嵌套参数（如 `cad.createSketch` 的 `shapes[]`/`constraints[]`），使用 `DimSpec`（递归量纲规范）。
- **无数字参数的 op** 声明 `paramDims: {}`（空对象 = 穷举声明零数字参数）。
- 该声明是量纲知识的**唯一来源**：`CadRuntime.getOpDims()` 运行时汇总，供维度校验 pass（`extractMetadata`）和 codegen 单位构造器序列化（`MM(n)`）消费。不维护第二张表。
- 新 op 未声明 `paramDims`（或 `spec`）→ `check-op-dims.mjs` CI 失败。

**穷尽性（规则 3，2026-10-21）。** 光声明 `paramDims` 不够 —— 它必须覆盖**每一个**数值参数。`check-op-dims.mjs` 解析每个 op 的 JSDoc `@param … type:number` 条目，任一条不在 `paramDims` 里就 CI 失败；`plain` 视为满足（它就是"刻意无量纲"的声明）。理由：未声明的槽位对量纲通道是**不可见的**，裸数字会直接通过，值按内部碰巧使用的单位被消费 —— 量纲系统的保证强度等于它声明得最少的那个槽位。2026-10-21 的清扫查出 67 个这样的槽位，已全部声明。

#### 实现运行前的参数闸门

参数与内核之间有若干闸门，它们的唯一目的就是把"内核会失控"变成语句边界上的一个报错。

1. **槽位类型校验**（`api/internal/dual-form-args.ts`）。双形态 op 把每个位置槽声明为 `string`（不校验）或 `{ name, type }`，`type` 取 `'shape' | 'number' | 'angle' | 'vec3' | 'object'`。位置/对象两种形态归一之后逐槽检查；类型不对报 `E_ARGS_FORM`，文案给出第几个槽、期望什么、实际收到什么，并打印该 op 的 `usage` 行（如 `rotate(shape, 30, { axis: [0, 0, 1] })`），可直接抄。只有显式声明类型的 op 受检 —— 纯 `string` 槽保持旧的宽松行为，因此 `{ value, unit }` 这类对象在未声明为数值的槽里依然合法。
2. **finite 守门**（`api/internal/finite-guard.ts`，由 `defineOp` 在 `runImpl` 之前调用）。扫描实参里的非有限数（`NaN` / `±Infinity`），报 `E_ARGS_NOT_FINITE` 并给出路径（`args[1].offset[0]`）。只下探数组与 plain object，跳过 typed array 与几何载体，带节点预算与防环，所以再大的实参也不会让守门本身变慢。这条不是为了更准：`NaN` 交给 OCCT 会挂死进程，收益是**报错而不是挂死**。

形状参数对象（如 `pattern`）另有两道：`mode` / `kind` / `type` 是同一个槽的别名，取值互相矛盾报 `E_ARGS_CONFLICT`，键不属于该模式报 `E_ARGS_UNKNOWN_KEY` 并列出合法键集合。这两类错误在 `check` 期同样上报。

#### 面向作者的错误文案是三段式

每条发给 `.faijs` 作者的错误都包含：`E_*` 码、发生了什么、怎么改（可直接抄的调用写法或合法取值集合）。把内部量当解释（`"undefined"`、`"edge has 1 adjacent face(s)"`）不算解释。门禁是 `packages/core/test/lang/error-message-shape.test.ts`：用 TypeScript AST 扫 `packages/core/src`，凡是「作者可行动」码族（`E_ARGS_*`、`E_SELECTOR_*`、`E_SKETCH_PATTERN_*`、`E_POCKET_*`、`E_BOSS_*`、`E_OP_NEEDS_SOLID` 等）抛错时不带修法关键词就判红，无白名单。

### 10.4 第三方库通道

- **注册**：`runtime.registerLib(binding, ns)`；脚本中 `import * as mech from 'my-cad-lib'` 后以 `mech.fn(...)` 调用。引擎记录调用的来源命名空间，增量键带包名前缀。
- **校验**：导出 defineOp 声明的库必须带匹配的 `contractVersion`（=`CONTRACT_VERSION`）；`registerLib` 经 `assertLibConforms` 严格校验——不匹配即抛错，不静默降级（D-4）。未用 defineOp 声明的普通函数合法，但不享受 mode 路由／自动包装／装配校验。
- **解析**：`@faicad/faijs/module-resolver` 提供 `resolveImports` 与 semver 判定（`satisfies`），支持按需加载大库分片。

### 10.5 `.ts` 整段执行通道（faqts）——**已删除**

> ⚠️ **已删除（2026-09-23）**：faqts/faits 的 `.ts` 整段执行路径已随「脚本必须纯 JS、库必须 TS」红线移除。脚本只允许 `.faijs`（经 faijs 执行）；库代码为 TS 源、构建期由 tsc 编译为 JS——运行时不做任何类型剥离。本节仅作为历史记录保留。

### 10.6 编辑器 op 域（`@faicad/faijs/extra`）

> 2026-10-13 合并：原 `@faicad/faijs-extra` 包已整体并入 core（`core/src/extra/`）。这些 op 现在是内置 cad 命名空间的一部分（在 `createApiNamespace()` 中装配，由 `createRuntime` 注册）。宿主不再需要注册、合并或安装任何东西——`cad.fai_drill` 等开箱即用。

| 状态 | op | 替代 / 说明 |
|---|---|---|
| 已废弃（待删除；禁止新代码；不参与对拍） | `fai_extrude` | `cad.extrude`（2D 轮廓 → 新实体；已有实体加长/缩短需从轮廓重建） |
| | `fai_drill` | `cad.drill`（支持 `upTo`） |
| | `fai_split` | `cad.split` |
| | `copy` | `cad.clone` |
| | `text` / `svgExtrude` / `dxfExtrude` | `cad.profile` + `cad.extrude` |
| 保留（不废弃；编辑器专属，平台无等价结构/语义） | `fai_drill_tapper` | 明确保留；双串攻丝孔，继续由仓库测试与一致性用例覆盖 |
| | `group` | 画布分组/时间线结构 op；纯几何复合体用 `cad.compound` |
| | `assembly` | 成员 + 约束/关节求解与装配行为 |
| | `load` | 按资产库文件名导入 + 多零件 `ExecutionResult.importModels`；平台几何导入用 `cad.import_step` / `cad.import_brep` |

平台旧名别名 `surface` / `approximatePoints` / `interpolateWithTangents` 同样已废弃（不参与对拍），分别改用 `interpolateSurface` / `approximateCurve` / `interpolateCurve`。所有 deprecated API（`defineOp.deprecated` 或 `DEPRECATED_OP_NAMES` 命中）不得进入双引擎对拍矩阵。

`cad` 绑定名是**保留绑定**：宿主无法注册或覆盖它（`E_CAD_RESERVED`）。第三方库仍可以用任意其他名字注册（`registerLib('<name>', ns)` 或 `createRuntime(ports, mode, { <name>: ns })`）。

`@faicad/faijs/extra` 子路径承载完整编辑器 op 集。`@faicad/faijs/extra/editor-ops` 入口是轻闭包（仅 A 组、不含文字/SVG 几何链），供不得打包重依赖链的宿主（如小程序 worker）使用。`@faicad/faijs/extra/browser` 是浏览器导向入口。

planegcs 草图求解器经 `setSketchSolverInitFn(fn)` 注入（对齐 `setOcctWasmInitFn` / `setSmlibWasmInitFn`）：Node 自动解析 wasm；browser/weapp 宿主注入知道 wasm URL 的 factory。`installSketchSolver` 保留为弃用别名。

**`pocket` / `boss` 在前门就拒绝开口轮廓**（`api/brep-operations/compoundFns.ts`）。`profileToFace` 先问 `curveIsClosed` 再 `makeFace`，所以开口的 wire——以及"近闭合"那一档（`makeFace` 会"成功"但造出非法面）——报 `E_PROFILE_OPEN`。文案给出修法（`cad.wire(points, { closed: true })`），并说明 `as:'wire'` 下的开放链是脊柱/路径、不是截面。这道检查在所有动作之前：以前开口轮廓能一路穿过 `makeFace` → `extrude` → `cut`，最后拿回一个 **−27.7 mm³** 的实体，全程没有任何报错。

**`pocket` / `boss` 会量结果**（`api/brep-operations/compoundFns.ts`）。布尔之后把体积与输入比对，容差 `max(1e-9, |before| * 1e-9)`——随件大小缩放，同时还能抓住"什么都没切"。结果不是合法实体体积（负数或 `NaN`）→ `E_POCKET_INVALID_RESULT` / `E_BOSS_INVALID_RESULT`；材料量朝反方向走（`pocket` 没减少 / `boss` 没增加）→ `E_POCKET_NO_MATERIAL` / `E_BOSS_NO_MATERIAL`，并在返回错误前释放那个布尔结果。通用 `cut` / `union` 刻意不加这道守门：体积不变在那里可能是合法答案。前门与守门管的是不同失败：闭合轮廓但工具整体在体外、共面退化切割、自交轮廓，仍然会走到量体积这一步。

轮廓绕向**不**决定切哪一侧：2026-12-14 实测同一实体上顺时针与逆时针轮廓各跑一次 `pocket`，体积逐位相同，所以 `profileToFace` 不接 `targetNormal`，也不在你背后翻面。哪一侧掉材料只由入口面和 `depth` 决定。

---

## 11. 拓扑契约

- `ExecuteOptions.topology`：`'auto'`（默认）为**在 BREP 链上的终端**自动构建 BREP 真拓扑；`'brep'` 为所有在链上的输出构建（含非终端）；`'off'` 不自动构建。
- **BREP 真拓扑**由引擎在收尾时构建，复用身份槽的三角化缓存，保证拓扑 mesh = 显示 mesh，随 `ExecutionResult.topology` 携带。
- **拓扑只在 BREP 面存在。** 只有 `cad` 产出的 BREP 形状携带拓扑（faces/edges/vertices、`TopoKey`、`TopoJournal`、选择器、拓扑表）。`cad_mesh` 完全不支持拓扑：mesh 形状没有拓扑表行、绝不携带 `role`/`origin`，并且拒绝拓扑引用/选择器（`E_TOPO_MESH_UNSUPPORTED` / `E_SHAPE_TYPE_NO_BREP`）。旧 `'primitive'`/`'mesh'` 拓扑来源值（包括经 `runtime.setTopology` 注入的 mesh 拓扑）是旧单 `cad` 双链时代遗留、已废弃，不是受支持的 mesh 拓扑面。mesh 形状上的 `faceRanges` 只是显示三角分组，不是拓扑。
- 宿主重建 SelectorRuntime 用 `buildSelectorRuntimeMaps`（从 BREP `topology` 的 `SelectorRuntimeData` 构建）。

### 11.1 TopoRef 命名层（跨历史身份）

- **两层职责**：快照内地址层（`FaceId`/`EdgeId` 序号、`SelectorManifest`/`SelectorRuntime`）服务拾取/渲染，保持不变；跨历史身份层是持久运行时 `TopoKey`（`{ kind: 'face' | 'edge' | 'vertex', origin: FeatureOrigin, role: Role }`，`TopoRef` 是别名），由 Shape 自带的不可变 `TopoJournal` 账本承载。`FeatureOrigin` 是脚本 Shape 变量求值得到的 **Shape 对象本身**：公开查询结果（`cad.topo` / `topoKeyForOrdinal` / naming 行）的顶层 `origin` 锚定为查询所在的**当前 Shape**；journal 内部桶与嵌套 `Role` 内 origin 记录实体来源 Shape（同名派生写回重锚后同步为当前 Shape），内部桶只是存储细节。运行时禁止字符串 origin、包装对象与显式 `originKey`；身份比较用对象身份，不用变量名。
- **`TopoKey` 的 JSON 形态只存在于导出/导入边界**：`ExportedTopoKey { kind, origin: string, role: string }`，其中 `origin` 为合法 JS 变量名、`role` 为 `encodeRole` 的 JSON 字符串。离开执行体用 `exportTopoKey(runtime)` / `cad.exportTopoKey(ref)` 转成 DTO，进入执行体用 `importTopoKey(exported, resolveShape)` / `cad.importTopoKey(exported)` 解析回 Shape 对象 origin；运行时 API 和 `.faijs` 算子只接受 Shape origin 与结构化 `Role` 对象树（`cad.topo('edge', part0, role)`），字符串 role 或字符串 origin 一律抛 `E_TOPO_ROLE_INVALID` / `E_TOPO_ORIGIN_INVALID`。解析方向单向——key → journal 查询 → 当前序号/活 BREP 句柄；绝不反向把序号当稳定身份存进脚本。
- **`ExecutionResult.naming: Map<PartName, {source, faceNaming, edgeNaming, vertexNaming}>`** 与 `topology` 并列携带命名行（数组下标 ↔ 0 基 ordinal）；每行是 `{ topoKey: TopoKey | null, hint }`。宿主把拾取到的 Reference 序号反查到命名行，经 `captureTopoRef(row)` 造 `TopoKey`（`topoKey` 为 `null` 时抛 `E_TOPO_NOT_FOUND`）；不存在 hint/面列表兜底。
- **`TopoJournal` 是唯一的执行期拓扑载体**，直接挂在 Shape 上且绝不序列化；运行时不再持有并行的演化或角色缓存。账本层是不可变叠加层，深链会自动压缩；根的 `lastOp` 持有演化快照（`cad.evolution`），绝不从祖先继承。
- **只做精确解析**：`resolveTopoKey` 与 `resolveTopoRef` 严格通过 journal 查询解析。失败抛 `TopoRefError`，错误码包括 `E_TOPO_NO_ROLE_TABLE`（no-tracking 形状）、`E_TOPO_NOT_FOUND`（缺失或越界）、`E_TOPO_DELETED`（墓碑删除）、`E_TOPO_AMBIGUOUS`（split/多 ordinal）、`E_TOPO_ORIGIN_INVALID` / `E_TOPO_ORIGIN_LEGACY` / `E_TOPO_ORIGIN_UNBOUND` / `E_TOPO_ORIGIN_AMBIGUOUS` / `E_TOPO_ORIGIN_UNRESOLVED` / `E_TOPO_ORIGIN_REBIND`、`E_TOPO_ROLE_INVALID`；不存在几何打分兜底。
- **接缝边永不是候选**（`api/selectors-to-refs.ts`）：邻面不足两张的边是单张面的参数空间接缝，不是两张面之间的真边。选择器展开时跳过它；若某个选择器只匹配到这类边，报 `E_SELECTOR_EMPTY`，文案点明 `seam`、解释"只有一张邻面 → 曲面接缝边"，并给下一步（收窄选择器，或用 `edgeRef(序号)` 直接点名）。`E_TOPO_NOT_FOUND` 从此只表示"根本没有这一行拓扑"，两种错误不再混在一起。
- **来源能力分级**：只有 BREP 形状参与拓扑命名与 role 传播；结构化 role 沿 BREP journal 演化传播。当前契约不存在 primitive 假拓扑或 mesh 链拓扑来源；未追踪形状挂显式 `noTracking` journal（无 `lastOp`、无 parent、无墓碑），对其解析抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`）。
- **mesh 没有拓扑身份。** `cad_mesh` 形状只是网格数据：引用 mesh 形状的面/边会抛 `E_TOPO_MESH_UNSUPPORTED`；mesh 几何绝不产生 `role`/`origin`/`TopoKey`。三角网格文件（STL/3MF）经 `cad_mesh.load` 加载且不携带拓扑；`cad.load` 只接受 BREP 可承载源（STEP/BREP 等）。
- **身份坐标 = `(kind, origin, role)`**：`origin` 是运行时 Shape 对象引用（顶层为查询锚定的当前 Shape；内部桶记录实体来源 Shape，同名写回重锚后与当前 Shape 一致），编译期/运行期均无字符串形态；`role` 是八种结构化 `Role` 变体之一（`named`、`indexed`、`instance`、`adjacent`、`xsect`、`incident`、`fillet-face`、`fillet-rim`），仅在外部边界经 `encodeRole` 序列化为规范 JSON 串。`display` / `PartName` 与导出变量名仅用于 UI 和导入导出，不参与身份、不参与解析。

### 11.2 面身份与面编号（单一真源）

一个面在跨内核 / 跨执行之间的身份**有且仅有**运行时 `TopoKey`（`kind: 'face'`，结构化 `origin` 与 `Role`；外部 JSON 形态为 `ExportedTopoKey`）；`hint` 只是显示元数据，绝不参与身份或解析。一个**面编号**不是身份。

- **I0 — 唯一身份。** 唯一可移植的面单元是持久 `TopoKey`（经 `exportTopoKey` / `importTopoKey` 在 `ExportedTopoKey` 间转换）。面编号**仅**在当前内核的当前执行内有效：它绝不准写进 `.faijs` / sceneCode、绝不持久化、绝不构成跨内核 API 契约的一部分。
- **I1 — 唯一网格。** 一个 BREP part 在每次执行中**只**三角化一次。拓扑由**那一次**三角化构建（显示网格在一个内部符号槽 `BREP_TESS` 中承载它），而不是来自第二次 `meshShape` 调用——不接受「参数相同」之类的等价论证（显式 `segments` 推得的 deflection 每次调用都不同）。
- **I2 — 唯一编号。** `faceIds` 下标 / `faceRanges` 下标 / `faceRuns.faceRow` / 拓扑面表行 / naming 数组下标是**同一个数字**；不得存在第二套编号系统。
- **I3 — 自洽。** 对每一面行 `r`，其 `(triangleStart, triangleCount)` 覆盖的三角形，面积 / 质心 / 法向等于该行自身记录的 `area` / `center` / `normal`（在容差内）。
- **I4 — 完整且不重叠。** 各面行三角形区间两两不重叠，其并集等于显示网格的三角形（无三角化的行被显式排除）。
- **I5 — 编号不表达方向或身份。** 方向 / 位置语义**只**由 `role`（语义命名器）或选择器（`">Z"` / `"|Z"`）表达。面编号既不承诺方向也不承诺跨内核相等——内核枚举顺序不可移植，因此任何 faijs 代码都不得把逻辑建立在「编号对得上」之上。
- **I6 — 破坏即抛错。** 任何被违反的不变量都抛 `E_TOPO_FACE_MESH_MISMATCH`；禁止静默钳制 / 降级（面向宿主的 `buildFaceIdsForPart` 是守门者）。
- **I7 — 宿主只消费。** faijs 保证 I1–I6；宿主（web / weapp）只做「查 → 用」，不维护第二套映射。一旦不一致，宿主必须快速失败，而非重算。
- **第三方生成顺序不是契约。**  vendored/移植几何生成器的三角形顺序，只是某条链自身 `faceRanges` 的实现细节；任何实现都不得把第三方库的三角形顺序当作 API 契约来引用。
- **非 BREP 形状没有拓扑。** 把 `TopoKey`（`FaceTopoRef` / `EdgeTopoRef` / `VertexTopoRef`）交给 mesh 形状会显式失败（`E_TOPO_MESH_UNSUPPORTED` / `E_SHAPE_TYPE_NO_BREP`）；不存在按几何兜底解析，也没有可解析的 mesh 拓扑表行。

---

## 12. 装配 / 分组契约

- `group` / `assembly` 的产物是 **compound Shape**（属于 shape、进 terminals、在 UI 显示）；自身无独立 mesh，几何由成员承载。
- `ExecutionResult.compounds: Map<PartName, PartName[]>` 由引擎收尾时从 compound 的 children 反查 ctx 变量名生成；宿主据此建场景树层级，不对成员做二次活跃性判定。
- **约束面**：`assembly({ constraints })` 接受遗留 `face_mate` 形态（归一化为 `mate`）以及 `mate` / `align` / `coincident` / `concentric` / `distance` / `angle` / `parallel` / `perpendicular` / `fixed`——全部 JSON 可序列化（C1）、`a` = 参考 / `b` = 依赖（C4）、变换永不存进约束（C6）。实体在执行时经 `TopoKey` journal 通道解析（`api/assembly/entities.ts`）；圆柱 / 圆边轴实体需要从活 BREP 面/边采得的轴，或来自 `FaceHint.axis` / `EdgeHint.axis` 快照的轴（缺轴 → `E_TOPO_NOT_FOUND`，绝不静默）。`mate`（中心对齐、法向反向）与 `coincident`（仅共面）语义不同，永不互相映射。
- **求解器**：`solveConstraints`（`api/assembly/solvers/chain-solver.ts`——原 brepjs `solverAdapter` 的同源移植）是求解内核（拓扑轮次、链式组合、DOF / `converged` / `unsupported` 诊断——vendor 树删除前已与原实现逐项 parity 对拍）。输出为**每成员终态位姿**（每个被定位成员一条 `AssemblyTransform`；恒等位姿不输出）。不收敛抛错并携带 `unsupported` 明细；成员名为空在求解前抛错。
- **全局求解器**（`solver: 'global'`）：替代的纯 TS 内核（`api/assembly/solvers/global-solver.ts`，Levenberg-Marquardt + 中心差分 Jacobian），复刻 CadQuery `solver.py` 的成本语义（9 种成本形式、四元数模长参数化、`Plane = Axis(π)+Point(0)`、`Axis = Axis(0)+Point(0)`、包围盒对角线尺度）。经 `cad.assembly({ solver: 'global' })` 选择。
- **求解 ≠ 传播**（职责分离）：约束求解在**库**（`solveAssembly` → `setPendingAssemblyTransforms` 登记结果）；变换的**应用与下游失效在引擎**（`takePendingAssemblyTransforms` → 成员 mesh 与 BREP solid 同步变换 → `computeDownstream` 重算下游 → 变量名进 `ExecutionResult.changed`；direct 执行器应用待定变换时无需 DAG 重算）。
- **成员方法链**：`assem1.add_constraint({ … })` / `assem1.do_assemble()` / `assem1.solve()` 是 void op（`outputs: []`），不消费 receiver 变量；`solve()` 与 `do_assemble()` 完全同义。
- **group 语义**：原子组、零约束；成员不准单独被修改（修改 group 即整体修改其全部成员）。
- **运动副**（`assembly({ joints, drive })`）：joint 是 JSON 可序列化的记录 `{ type, parent, child, … }`（C1）。P3 交付单 DOF 的 `revolute` / `prismatic` 类型（`axis: { origin, direction }`、`min` / `max` / `value` 以度为单位、可选 `offset: { position, rotation }`，其中 `rotation` 为 faijs `[x,y,z,w]` 四元数）；多 DOF 的 `cylindrical` / `planar` / `spherical` 声明在装配构造期被 `buildJoint` 以明确错误拒绝——绝不静默降级。`parent` / `child` 必须是成员名、一个 child 只能被一个 joint 驱动、每个 `drive` 键必须命名 joint 的 child；每条违规都带着上下文抛错。
- **运动学求解 ≠ 约束求解**（合并语义）：`solveAssemblyAndKinematics` 先跑约束求解、再跑 `solveKinematics`；同名成员的 joint 位姿**覆盖**约束解（每条覆盖记录一条警告，D-P3-1）。运动学结果不参与 `converged` / `dof` 统计。
- **消费通道**：带 joints 的 assembly 执行 `asm.solve()`（R0、无返回值）后，引擎把每成员位姿写入 `ExecutionResult.kinematics: Map<PartName, { position, rotation }>`（`rotation` 为 faijs `[x,y,z,w]`），**两个执行器都写**（module 与 direct，J12 锁定）。**没有** `asm.kinematics()` 方法。`cad.*` 查询面暴露无副作用纯函数（无 receiver）：`cad.jointTrajectory`、`cad.inverseKinematics`、`cad.mechanismDOF`（P3 方案 §3.2）。

### 12.1 多部件文件导入（`cad.load`）

`cad.load({ file })` 是唯一的导入入口（编辑器专属 op，内置 cad 命名空间的一部分）。多部件文件返回 **`CompoundShape`**（`children` 顺序 = 文件声明顺序）；单部件文件原样返回普通 `Shape`（零回归）。导入的结构侧经 `ExecutionResult.importModels: Map<PartName, ImportModel>` 传递：

- `ImportModel.parts: ImportPart[]` — 身份表（`index` = `compound.children` 下标、`name`、`color`、Bambu 3MF 的 `objectId`/`partId`/`plateId`/`extruder`、仅展示几何（如草图）的 `exportable` — 默认 `true`）。
- `ImportModel.assembly?: ImportAssemblyNode` — STEP XCAF 层级（`partIndex` 叶子，DFS 顺序与 `parts` 对齐）。
- `ImportModel.bambuViews?` — Bambu 3MF 的板材 / assemble·import 变换 / buildItems / 耗材颜色（宿主不再自行解析 3MF 压缩包）。
- 多部件 `compound.children` 是**匿名几何**（无变量名），因此**不**进入 `ExecutionResult.compounds`（该字段承载具名成员变量）；部件身份在 `importModels`，几何在 `outputs.get(terminal).children`。

实施状态：P0–P5 已实施（faijs 0.30.5）。

---

## 13. 不变式与版本化

### 13.1 身份契约（增量执行前提）

- 既有语句的 id（StmtId）**不得重命名、不得重排**；只能就地改 `args` 值（参数变更）或改 `callee`（结构变更）。
- AI 提交 = **全量覆盖式文本**，引擎按 id 对齐做 diff（UNCHANGED / PARAM / STRUCT / ADD / DELETE），从首个变更点起重放。
- 参数声明本身是语句，"改参数 → 参数语句 key 变化 → 级联下游 stale"。

### 13.2 增量保真

`computeContentKey`（positions/indices → 内容指纹）是几何等价的度量手段；语句身份键（callee + positional 槽 + 各依赖的内容指纹）决定增量重算范围，`plan` 据此判定。见 §7.5。

### 13.3 「结果一致」的边界（防回潮）

契约只保证：**代码 → 模型是一个函数**，且保存/加载往返稳定：3d_editor 导出代码保存为 `.faijs` 文件、再导入该文件，得到的模型必须一致——这是文本级往返（文本是唯一事实源）。**不保证也不要求**：代码路径与鼠标路径的内部实现／属性分配算法一致、实例 id 值相同、undo 栈结构相同。

PS：从 IR 重打文本只用于调试，不属于任何契约。

### 13.4 生成文件红线

- `docs/ops-api-inventory.md` 由 `scripts/gen-ops-api-inventory.ts` 从 api JSDoc 生成，**禁止手改**（CI `--check` 守卫）。
- `packages/core/src/api/api.d.ts` 由 `packages/core/scripts/gen-api-dts.ts` 从 api 函数目录生成，**禁止手改**（守卫测试 `packages/core/src/api-dts-sync.test.ts`）。

### 13.5 兼容性

- 除 `if`／`else` 外的控制流全位置禁止（2026-12-11 收窄，语言约束），保证终端判定等静态规则不被 AI 代码破坏，函数体也不可能死循环（§5）。
- 本机函数调用（裸标识符 callee）与运行时表达式（参数里的 `ExprIR`）是新的顶层能力；不含函数的既有脚本解析不变（零回归），参数/字面量表达式依旧按原样折叠。
- 本机函数调用与其它语句一样是 DAG 节点：`positional` / `args` / `outputs` 参与 `consumes()` 与终端判定，只有函数体不透明。
- 函数体是嵌入编译产物的用户源码——对「用户文本不进 VM」（R-3）的已记录例外，边界是 acorn 闸门 + 白名单（见 `docs/language-design.md`）。
- 旧版带版本后缀的命名不再产生、也不再解析（版本号语义与 `grp_` 前缀均已取消；旧名兼容解析已删除，决策 2，见 `lang/allocate-id.ts`）。
- `export default async (cad) => {}` 容器与扁平格式均可解析；扁平代码自动封装为合法容器。

---

## 14. HostArg 契约（宿主侧位置实参的 IR 屏蔽）

### 14.1 HostArg 类型

宿主（3d_editor 等）通过 `HostArg` 与位置实参交互，不接触 IR 类型（`ParamRefIR`/`VarRefIR`/`CallRefIR`/`ExprIR`）。

```ts ignore-check
// packages/core/src/lang/host-arg.ts
interface HostVarRef   { kind: 'var-ref';   name: string }
interface HostParamRef { kind: 'param-ref'; name: string }
interface HostCallRef  { kind: 'call-ref';  callee: string; args: HostArg[]; namespace?: string }
interface HostExprRef  { kind: 'expr-ref';  text: string; refs: string[]; params: string[] }
type HostRef = HostVarRef | HostParamRef | HostCallRef | HostExprRef
type HostArg = JsonValue | HostRef
```

`HostRef` 在结构上是 `JsonValue` 的子类型——判别依赖**运行时守卫**（`isHostRef` 等），而非类型系统。这是有意为之。

### 14.2 保留字规则

字面量参数对象不得使用 `HOST_REF_KINDS` 中的 `kind` 值（`'var-ref'`、`'param-ref'`、`'call-ref'`、`'expr-ref'`）。一个普通对象的 `kind` 字段若匹配这些值之一且结构匹配对应变体，则在 Host→IR 方向上被确定性地判定为引用形态。

IR→Host 方向只识别 `$` 前缀的标记键（`$ref`、`$param`、`$call`、`$expr`），不识别 `kind`——因此从 `.faijs` 源码解析产出的字面量对象不会被误分类。

### 14.3 API 变更（0.9.0，破坏性）

- `codeToArgs` 返回 `{ positional: HostArg[]; args: Record<string, HostArg> }`（经 `argIRToHost` 剥离 IR）
- `formatCodeLine` 输入的 `positional` 和 `args` 使用 `HostArg`（入口处经 `hostArgToIR` 转换）
- `StatementSummary`：`positional` 现为 `HostArg[]`；**新增** `args: Record<string, HostArg>`；**移除** `inputs`（用 `isHostVarRef` 过滤 `positional` 代替）和 `positionalKinds`（用运行时守卫代替）
- 导出辅助函数：`isHostVarRef`、`isHostParamRef`、`isHostCallRef`、`isHostExprRef`、`isHostRef`、`hostArgToDisplay`、`hostArgToLiteral`、`HOST_REF_KINDS`
- **不导出**：`argIRToHost`、`hostArgToIR`（IR 红线）

---

## 15. 脚本面单位系统

### 15.1 单位常量

`CadRuntime` 构造函数把 `SCRIPT_UNIT_CONSTANTS`（`packages/core/src/units.ts`）注册到 `globalThis`，且是幂等的——已存在的绑定不会被覆盖。它们是**普通数字**：`MM(10)` 就是一次普通 JS 乘法，求值得到 `10`。

| 常量 | 值 | 量纲 |
|---|---|---|
| `MM` | 1 | 长度 |
| `CM` | 10 | 长度 |
| `METER` | 1000 | 长度 |
| `MICRON` | 0.001 | 长度 |
| `INCH` | 25.4 | 长度 |
| `FOOT` | 304.8 | 长度 |
| `YARD` | 914.4 | 长度 |
| `DEGREE` | π / 180（可调用：`DEGREE(x)` = x·π/180） | 角度 |
| `RADIAN` | 1（可调用：`RADIAN(x)` = x） | 角度 |
| `GRAM` | 1 | 质量 |
| `KILOGRAM` | 1000 | 质量 |
| `SECOND` | 1 | 时间 |

基本单位是长度的 **mm** 与角度的 **弧度（rad）**。常量名全大写，因此不会与用户变量名冲突。`DEGREE`、`RADIAN` 在脚本运行时同时是函数对象：请用 `DEGREE(59)`、`RADIAN(1.5)` 显式声明角度，嵌套运算（如 `DEGREE(30) + DEGREE(15)`、`cad.rotate(shape, DEGREE(59))`）不会出错；旧的乘法写法 `59 * DEGREE`、`1.5 * RADIAN` 仅作为 `@deprecated` 兼容写法保留，新代码不得使用。

### 15.2 字面量带单位

带量纲的参数可以写成带单位字面量——`{ size: MM(20) }`。`length`、`mass`、`time` 槽位上的裸数字按该量纲的基本单位读（mm / g / s），即 `{ size: 20 }` 就是 20 mm；`angle` 槽位同理，裸数字按 **弧度** 读并报 `E_DIM_BARE_NUMBER` 警告（§15.3）。`extractMetadata` 里的量纲校验通道对每个实参表达式推定量纲，量纲不符报 `E_DIM_MISMATCH`；静态折叠后是 `0` 的值在任何槽位都放行；推不出量纲的表达式不检查。

推断会跟着已声明的变量走：`const a = MM(10)` 之后，`a` 在余下脚本里都是 `length`，把它传给角度槽位即 `E_DIM_MISMATCH`；`const tilt = 30` 之后再写 `angles: [tilt, 0, 0]` 就是裸数字（`E_DIM_BARE_NUMBER`）。仍然不检查的是本来就没有静态量纲的东西：函数调用的返回值、本机函数的形参、以及 `MM * MM` 这类复合乘积。

发射 `.faijs` 文本的宿主可以依赖"裸数字 = 基本单位"，但一旦要表达非基本单位的量（`INCH(1)`、`DEGREE(90)`）就必须写出单位。常量只在运行期是普通数字——量纲校验通道、以及每一个期待脚本自己写明量纲的读取方，只在单位被写出来时才看得见它。

### 15.3 角度

脚本面、op 角度槽与内核边界统一用**弧度**（R-5）。每个角度槽位声明 `dim: 'angle'`；按度写请用 `DEGREE(x)`，弧度可直接写 `RADIAN(x)` 或 `Math.PI` 家族表达式。旧乘法写法 `x * DEGREE` / `x * RADIAN` 仅作为 `@deprecated` 兼容写法保留。裸数字**不阻断执行**：按默认角度单位读——默认弧度（或 `cad.setUnits({ angle: 'radian' })`）下角度裸数字（含 `Math.PI` 表达式）读成弧度，**静默无警告、不包裹单位**（折叠后是 `0` 的值本就无歧义）；只有脚本用 `cad.setUnits({ angle: 'degree' })` 声明了非弧度默认角度单位时，裸值才包 `* DEGREE`，且仅含 `Math.PI` 的裸表达式（按度读）报 `E_DIM_BARE_NUMBER` 警告——PI 几乎总是弧度，很可能是误用，提示改写 `RADIAN(Math.PI)`。旧的裸数字数值启发式（`isRadianByValue` / `E_RADIAN_INFERRED` / `radianWraps`）已删除。

以 profile 弧角为例，推荐写成 `startAngle: DEGREE(0)`、`endAngle: DEGREE(180)`，或弧度 `startAngle: 0`、`endAngle: Math.PI`。默认弧度下裸数字（含 `Math.PI` 表达式）按弧度读、静默无警告；仅 `cad.setUnits({ angle: 'degree' })` 下裸 `Math.PI` 表达式被当成默认角度（度）读时告警，提示 PI 通常是弧度。

弧度与度的换算用两个函数，方向写死在签名里，不做任何猜测：`toDegrees(x)` 把弧度换成度（返回**度数值**，不是角度槽可用的 angle；直接塞进角度槽报 `E_DIM_MISMATCH`，请删掉它或改用 `DEGREE(<度数>)`），`toRadians(x)` 把度换成弧度（返回弧度数值，可直接落角度槽）。`Math.atan2` / `Math.asin` / `Math.acos` / `Math.atan` 的结果与 `DEGREE(x)` / `RADIAN(x)` / `toRadians(x)` 一样视为 angle。`Math.sin` / `Math.cos` / `Math.tan` 是原生弧度 API，直接传弧度即可；传 `DEGREE(59)` 自然得到 sin(59°)。

`cad.revolve(face, { angle })` 的 `angle` 也是弧度、缺省 `2π`，范围 `|angle| <= 2π`。`revolve` 起始相位约定见 `docs/op-index.zh.md` §1：θ 自 +Y 轴向 +Z 量（与 STEP `AXIS2_PLACEMENT_3D` 的 `atan2(z,y)` 同口径），起始母线位于 θ=90°，带扇区缺口/辐板对齐时的角度补偿为 `-90°`（即 `-Math.PI / 2`）。

对象角度字段使用显式互斥双输入：`angleDeg`（度）与 `angleRad`（弧度）；同时填写报 `E_ANGLE_UNIT_CONFLICT`，必填项都未填报 `E_ANGLE_MISSING`，旧裸名字段（如 `angle`）报 `E_ANGLE_LEGACY_FIELD`。明确以 `*Deg` 命名的输入字段保持度（唯一命名例外）。输出对象可同时给出度字段与等价 `*Rad` 字段。脚本面、API 与内核 L1 边界统一用弧度。各 API 细节见 `docs/sketch-contract.zh.md` §2。

内部单位与脚本、API、内核 L1 边界一致：一律弧度。记录型输出对象可同时给出度字段与等价 `*Rad` 字段（如 `sections` 弧段的 `startDeg/startRad`、`bandProfiles` 的 `a1/a1Rad`），不改变输入口径。逐 API 的细节见 `docs/sketch-contract.md` §2。

### 15.4 两条判据，以及各自在哪一步跑

**算子语义**在整棵程序 AST 上无条件生效：`**` 的指数必须无量纲，`+` / `-` 两侧不得一侧是裸数字、另一侧带量纲（**angle 量纲例外**：faijs 角度默认弧度，弧度是无量纲单位（1 rad = 1），`angle ± 任何裸表达式` 的裸侧一律按默认角度单位读、不报错——不按 `Math.PI` 或任何标识符特判，`lA + Math.PI` 与 `lA + 10` 同规则；默认弧度下读成弧度就静默无警告；若脚本用 `cad.setUnits({ angle: 'degree' })` 声明了非弧度默认角度单位，裸侧与槽位一致包成 `* DEGREE`（无取值特判），且只有裸 `Math.PI` 表达式被当成默认角度（度）读时才报 `E_DIM_BARE_NUMBER` 聚合警告，算子侧文案为 `(angle arithmetic) is read in degree by default`），`/`（含 `/=`、`%`、`%=`）的除数不得带量纲。前两者报 `E_DIM_MISMATCH`，第三条报 `E_DIM_DIVIDE_BY_UNIT`；`check()` 与 `execute()` 两条路径一致。非角度量纲里 `Math.PI` 不做任何特殊处理：`length + Math.PI` 与 `length + 5` 同样报 `E_DIM_MISMATCH`。

除法这条（2026-12-18 更新）针对的是「换算方向写反」：脚本面值已经是基准单位（mm / radian），`x / RADIAN` 不再做换算（`RADIAN = 1`）。`Math.atan2(y, x) / RADIAN` 两侧同为 angle，是合法比值；`1 / RADIAN`（裸数字除 angle）仍报 `E_DIM_DIVIDE_BY_UNIT`。`dim / dim` 是合法比值（`INCH / MM` = 25.4、`DEGREE(60) / RADIAN(1)` = π/3），不报；折叠后是 `0` 的值照旧放行（`0 / RADIAN`）。

**槽位声明**（`paramDims` / `spec`）需要 op 的量纲声明，由运行时以 `opDims`（`buildOpDims()` 的结果按 runtime 缓存，注册新库时失效）传入。**每一条解析脚本文本的路径都传**——`check()`、`execute()`、`append()`、`update()`——因此声明槽位上的裸数字在 dry-run 校验与真实执行下被同样**警告**。

当脚本通过 `cad.setUnits` 声明默认单位后，槽位里的表达式的量纲推断为 `bare` **或** 未知（`null`）时都会包上该默认单位（例如 `setUnits({ length: 'inch' })` 下的 `Math.sqrt(4)` 按 2 英寸读取）；已声明维度与裸数字做 `±` 时，裸侧同样按默认单位读取并包单位构造器（如 `INCH(5)`），合法且不告警。已经带具体量纲的值（`MM(10)`、`INCH(2)`，含已废弃的兼容写法 `10 * MM`）不会被二次包裹；在 `angle: 'degree'` 下含 `Math.PI` 的表达式同样按默认角度（度）包 `DEGREE(...)`（取值上不做 PI 特判），并进入 `E_DIM_BARE_NUMBER` 聚合警告（site 记录读作 `degree`），显式 `RADIAN(Math.PI)` 则既不包裹也不告警。长度没有 `Math.PI` 特例：声明长度默认单位后，长度裸数字（含 `Math.PI` 参与的表达式）静默合法。规则 D 只拒绝确证为裸数除以带量纲除数；左侧量纲未知时放行，正常的 `length / length` 比值合法通过。`inferDim` 把 `Math.PI` / `Math.E` 视为裸数、`Math.sin/cos/tan` 结果视为裸数、`Math.abs/min/max/floor/ceil/round` 在参数量纲一致时保持该量纲，`Math.sqrt` 对裸数返回裸数、对带量纲参数保持未知。

保留名：重声明 `MM` 会被拒绝，消息说明它是内建毫米单位常量（应直接写 `MM(x)`）。`top`、`self`、`parent`、`frames` 等浏览器全局名在用局部 `const`/`let` 声明时允许使用；自由引用仍被拦截。

### 15.5 旧角度严格模式已删除

`setUnitStrictness` / `getUnitStrictness` / `UnitStrictness` 与旧的数值启发式（`isRadianByValue`、`looksLikePiMultiple`、`angleSlotToDegrees/ToRadians`、`radianWraps`）一并删除。角度输入不再猜测：默认弧度，按度写用 `DEGREE(x)`；`setUnits({ angle: 'degree' })` 仍保留为迁移桥：脚本面的裸数字角度参数会包装为 `DEGREE(...)`。`x * DEGREE` / `x * RADIAN` 继续可运行，但仅为 `@deprecated` 兼容写法（推荐 `DEGREE(x)` / `RADIAN(x)`），不阻断执行。

## 16. `@faicad/cam` — CAM 声明库契约（2026-11-02）

`@faicad/cam` 是 BREP.io CAM 算法内核的 faijs 移植（surfacing / roughing / G-code / 仿真器），以**声明库**形态接入脚本通道：脚本调 `cam.*` 声明机床/毛坯/操作，执行时经 `camBuild` 采集，刀路经宿主 `camGenerate` 指令在 worker 内生成（BREP 句柄不出 worker，结果纯 JSON 回主线程）。

### 16.1 声明面（脚本可写）

脚本使用**二级命名空间调用**（`cam.xxx(...)`），与 `cad.*` 同层；每调用产生一条声明并进入采集器：

```js ignore-check
cam.machine({ name: 'Test Mill', workBounds: {x:[-60,60], y:[-60,60], z:[0,50]}, maxSpindleRPM: 24000, safeParkZ: 15 })
cam.stock({ type: 'box', size: [30,30,20], center: [0,0,10] })
let rough = cam.roughing({ target: 'part0', stepDown: 2, stepover: 1, safeHeight: 15, feedRate: 1000, plungeRate: 300, spindleRPM: 12000 })
let finish = cam.surfacing({ target: 'part0', faces: 'all', stepover: 1, rasterDirection: 'Both', safeHeight: 5 })
```

- `cam.machine / cam.stock / cam.roughing / cam.surfacing` 均返回声明对象并登记；**脚本内 `cam.machine(...)`/`cam.stock(...)` 可作表达式语句，操作声明必须赋变量**。
- **限制**：fai-script parser 只支持二级命名空间调用——`cam.op.roughing(...)` 三级链解析期报错（"bare expression statements not allowed" / "expected `<ns>.<op>(...)` or local function call"）。TS/JS 宿主侧保留 `cam.op = { roughing, surfacing }` 别名，模块导出结构不变。
- 声明缺省字段**不落默认值**（stepover 等保持 undefined），算法层兜底。
- 一期约束：surfacing 仅球刀（`normalizeCamOperationDecl` 对非 ball 硬抛错）；roughing 支持 flat/ball。push-cutter / waterline / weave 家族不在本期。

### 16.2 采集与生成

- 执行期声明经模块级 `_current` 收集器采集（`resetCamBuild()` / `takeCamBuild(): PendingCamBuild`，`take` 恒返回 `{machine, stock, operations}` 并清空；无声明时 machine/stock 为 null、operations 为 []）。
- 生成入口（宿主 worker 调）：`generateToolpathForDeclaration(op: CamOperationDecl, target: {shape}, machine: CamMachineProfile) → CamToolpathProgram` + `generateGcodeForCamToolpathProgram(program) → string`。输入就是三角形数组（`trianglesFromMesh`），不依赖 occt/manifold 内核；几何来源静态判定（拓扑规则 1），失败即报错不回退。
- 超密栅格（`(lineSteps+1)*(maxSampleSteps+1) > 4_000_000`）在算法内拒绝：转为空 program + warnings（文案含 "too dense"），不向外抛异常。
- 确定性：索引构建/排序/链接按 id/坐标排序打破平局，同输入同输出。

### 16.3 宿主通道

`camBuild`（执行结果字段，Tier A 视图态）与 `camGenerate`（worker 指令，Tier B 派生数据）的协议形状见 3d_editor `packages/platform/src/contract.ts` / `protocol.ts` / `instruction-core.ts`；宿主侧实现与详细设计由 3d_editor 自行维护，本契约仅规定上述协议形状。

## 17. 到面终止契约

`upTo` 是面／基准面驱动的终止条件共用参数。`cad.extrude`、`cad.drill`、`cad.pocket`、`cad.punchHole`、`cad.fai_drill` 五个 op 都接受它，共用同一套目标语法与错误码。`upTo` 回答「停在哪」，与起点面参数相互独立（`cad.fai_drill.face` 回答「从哪起」）。各 op 的参数表见生成文档 `docs/ops-api-inventory.md`。

### 17.1 目标语法

- 持久拓扑引用：`cad.faceRef(shape, faceOrdinal)`（1 起面序号）或 `cad.topo(kind, shape, role)` 返回的运行时 `TopoKey`（Shape origin + 结构化 role）；外部 `ExportedTopoKey` 必须经 `importTopoKey(exported, resolveShape)` 解析后才可传入。解析在 `baseFeature` 上查 journal 并现场采样几何，因此当目标面属于另一个实体时必须提供 `baseFeature`。
- `'last'` / `'first'`——沿加工方向支持体的远端／近端；`'next'`——起点前方最近的合格面（仅 extrude）。
- CadQuery 面选择器字符串（如 `'>Z'`），在 `baseFeature` 上解析，必须恰好命中一个面。
- `{ plane: { point, normal } }`——显式无限基准面。

`baseFeature` 为 extent／选择器目标提供支持体；`offset` 沿截断面法向平移。`upTo` 与各 op 的定长参数（`length` / `depth` / `height`）互斥；`extrude.backwardUpTo` 与 `backwardLength`、`mode: 'backward'` 互斥。`extrude.combine: 'cut'` 把拉伸体当刀具，必须同时给 `baseFeature` 与 `upTo` 或 `backwardUpTo`。

### 17.2 几何与执行链边界

所有目标最终解析为一个截断面，刀具在布尔运算前按半空间盒截断，不会隐式交换保留侧。`next` 是近似语义：BREP 内核无线-面求交，因此按面中心在加工方向上的投影并配合法向夹角筛选最近面，不保证与曲面精确相交。

仅 BREP——mesh 执行链已冻结（2026-11-07）。在纯 mesh 体上调用 `upTo` 显式报错，不产生半截几何。目标与加工方向平行、目标不可达、选择器命中多面、extent 目标缺支持体，分别抛 `E_UP_TO_PARALLEL`、`E_UP_TO_NO_INTERSECTION`、面选择器错误、`E_UP_TO_NO_BASE`。

## 18. 测量快照（全量测量模式）

### 18.1 动机

执行结果通常只携带终端形状（存活的 DAG 叶子）；被消费的形状已不可见。当中间形状被下游操作消费（如 `a = box(); b = a.cut(c)`——`a` 被消费）后，无法再查看它的体积、包围盒或面数。测量快照通过在**每条语句产生 shape 的瞬间**采集几何测量值来解决这个问题——此时消费还未释放句柄。

### 18.2 类型

```ts ignore-check
export type MeasureSpec = 'volume' | 'centerOfMass' | 'bbox' | 'area' | 'counts' | 'all'

export type MeasureMode = 'off' | 'named' | 'all'

export interface ShapeMeasurement {
  name: string                                    // script variable name (PartName)
  producerLine?: number                           // line number of the producing statement
  engine: 'occt' | 'manifold' | 'none'            // geometry engine source
  values: Partial<{
    volume: number
    centerOfMass: [number, number, number]
    bbox: { min: [number, number, number]; max: [number, number, number] }
    area: number
    faces: number
    edges: number
    vertices: number
  }>
  consumedAt?: number                             // line number where consumed; undefined = still a terminal
}
```

### 18.3 API

```ts ignore-check
// runtime-state.ts (exported from @faicad/faijs)
setMeasureMode(mode: MeasureMode, specs?: MeasureSpec[]): void
getMeasureMode(): MeasureMode

// node-host/execute-script.ts
executeScript(code, { measure: true })                           // all shapes, all specs
executeScript(code, { measure: { spec: ['volume', 'bbox'] } })   // subset
executeScript(code, { measure: { includeConsumed: false } })     // live terminals only
```

- `'off'`（默认）：不测量；`ExecutionResult.measurements` 为 `undefined`。零开销。
- `'all'`：每条成功语句后快照所有产生的 shape。`afterStatement` 钩子调用 `measureShape`（best-effort：BREP 内核查询 volume/COM/area/counts；mesh 层算 bbox；失败降级为缺项，永不抛异常）。收尾时从 `ConsumeTracker.getConsumedLine(name)` 回填 `consumedAt`。
- `'named'`：预留给未来的逐变量 opt-in（当前对脚本面等价于 `'off'`）。

`executeScript({ measure: { includeConsumed: false } })` 过滤结果只保留仍是终端的 shape（`consumedAt === undefined`），提供「仅存活」视图。

### 18.4 约束

- 测量采集是 **best-effort**：读取内核值失败则该字段为 `undefined`；永不产生 `failedAt`。
- 快照在语句完成时进行——shape 的 mesh 与 BREP 句柄此刻均存活。无生命周期变更（不额外保留句柄，不改变现有消费/释放规则）。
- 多次 `executeScript` 调用之间不泄漏测量数据：测量模式开启时每次执行开始清空 buffer，`executeScript` 每次运行后调用 `setMeasureMode('off')`。

## 19. 内省与导出增强（I-2/I-7/I-8）

### 19.1 `cad.volumeCenterOfMass(shape)` — 体积加权质心

```ts ignore-check
cad.volumeCenterOfMass(shape: Shape): [number, number, number]
```

返回体积加权质心 `[x, y, z]`（数组惯例，与 `linearCenterOfMass`、包围盒 API 一致）。走 L1 契约 `getCenterOfMass`——所有 BREP 引擎可用（非 occt 专属）。**请勿与 `linearCenterOfMass` 混淆**（线框/边质心，仅 occt，实体上结果不正确）。

TS/库面 `measureVolumeProps(shape)` 返回 `{ volume, centerOfMass: {x,y,z} }`（对象形态）——亦从 `@faicad/faijs/api` 导出。

### 19.2 `cad.shapeInfo(shape)` — 形状统计

```ts ignore-check
cad.shapeInfo(shape: Shape): {
  faces: number, edges: number, vertices: number, solids: number,
  watertight: boolean,
  surfaceTypes: { plane?: number, cylinder?: number, cone?: number,
                  sphere?: number, torus?: number, bspline?: number, other?: number }
}
```

只读内省：计数面/边/顶点/实体并枚举曲面类型分布。走 L1 契约 `getSubShapes` + `surfaceType`——所有引擎可用。只读：不改形状，调用后 volume 不变。

### 19.3 `cad.faceDetails(shape)` — 逐面明细

```ts ignore-check
cad.faceDetails(shape: Shape): Array<{
  index: number, surfaceType: string, radius?: number,
  axis?: Vec3, location?: Vec3, area: number
}>
```

返回每个面的明细（曲面类型、面积）。`radius`/`axis`/`location` 在引擎缺少参数化曲面访问时为 `undefined`（降级而非抛错）。走 L1 契约——所有引擎可用。

### 19.4 `cad.exportStep(shape, { schema })` — STEP schema 控制

```ts ignore-check
cad.exportStep(shape: Shape | CompoundShape, options?: {
  unit?: UnitName,
  schema?: 'AP214' | 'AP242',  // default: AP214 (AUTOMOTIVE_DESIGN)
  stepFastPath?: boolean       // default: false
  allowNonSolid?: boolean      // default: false
}): string
```

`schema` 选项控制 STEP `FILE_SCHEMA` 头。缺省 `AP214`（OCCT 原生输出）。指定 `schema: 'AP242'` 时，`FILE_SCHEMA` 实体升级为 `AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF`。PMI 驱动的自动升级（有 semantic PMI 时）优先于此显式选项。

`stepFastPath` 用于显式开启直写内核 STEP 快路径（缺省 `false`，走 XCAF 通道）。仅当一次导出恰好是一个匿名、无色、无位姿变换、无 PMI/子节点/文件头元数据的毫米制精确实体时生效，否则自动回退 XCAF。快路径输出几何等价，但不保证与 XCAF 通道逐字节一致（OCCT 默认 PRODUCT 名称带调用计数）。库面 `ExportOptions`（`exportModel` / `exportModelSync`）提供同名选项。

`allowNonSolid` 放开空壳守卫（缺省 `false`）。不开启时，不含任何 solid/shell/face 的输入抛 `E_EXPORT_STEP_NO_SOLID`（例如空布尔结果）。`allowNonSolid: true` 时，非实体几何（仅含 wire/edge/vertex，如经 `import_brep` 导入的冻结 Draft 线）经 OCCT 几何曲线集通道（`GEOMETRIC_CURVE_SET`）写出而非被拒绝；不含任何可导出拓扑的输入仍抛 `E_EXPORT_STEP_NO_SOLID`（details 追加 `wireCount`/`edgeCount`/`vertexCount`），空装配仍抛 `E_EXPORT_STEP_EMPTY`。`allowNonSolid: true` 会禁用直写内核的 `stepFastPath`（wire/edge 句柄必须走 XCAF 写出通道），并按写出顺序归一化 `NEXT_ASSEMBLY_USAGE_OCCURRENCE` 序号，使重复导出保持确定（`exportStep` 与 `exportStepInfo` 文本逐字节一致）。该选项同时存在于脚本面 `ExportStepOptions` 与库面 `ExportOptions`（`exportModel` / `exportModelSync`）。回读该 STEP 得到可寻址的开放曲线——这是几何回环而非拓扑回环（顶点按每边端点回读、读回的是边而不是 wire）；非实体仍不能进布尔运算（按 C6 非实体一等公民规则在使用点报错）。

**`exportStepInfo(shape, options?)`（FA-7）**：与 `exportStep` 共用一次导出实现，返回 `{ text, bytes, members, requestedSchema?, requestedUnit, detectedSchema, warnings }`。分工：`exportStep` 只要 STEP 文本；`exportStepInfo` 额外给出 UTF-8 字节数、装配成员名列表（`member.name ?? '<unnamed>'`）、`detectedSchema`（`AP242`/`AP214`/`unknown`）与请求的 schema/unit，供审计与落盘前检查。host gate skip 返回 `undefined`。

**CLI 测量开关（FA-8）**：`faijs run <file> --measure` / `--measure-all` / `--measure-spec <csv>`。`--measure` 与 `--measure-all` 互斥；`--measure-spec` 必须与二者之一同用，允许 `volume,centerOfMass,bbox,area,counts,all`（`all` 不能与其它项组合）。运行时只计算并填充请求的测量项；`--measure-all` 保留被消费变量的测量快照，默认 `--measure` 的已消费变量不进快照。
## 20. 扩展接口与诊断

### 20.1 `cad.draft` 中性平面

`cad.draft(shape, { faces, angleRad, pull, neutral? })` 中 `neutral` 为 `{ point: [x, y, z], normal?: [x, y, z] }`，表示过 `point`、法向为 `normal` 的平面；`normal` 省略时取归一化后的 `pull`；`neutral` 省略时等价于过原点的 XY 平面。`angleRad` 可为单个弧度值，也可为与 `faces` 等长的弧度数组。所有面在一次内核调用中一起拔模。

### 20.2 定向基元

`cad.cylinder(radius, height, { pnt?, dir?, segments? })` 与 `cad.cone(bottomRadius, topRadius, height, { pnt?, dir?, segments? })` 支持 `dir?: [x, y, z]`，缺省 `[0, 0, 1]`；实体按 +Z 构造后旋转到 `dir` 方向并以 `pnt` 为底面轴心落位。

### 20.3 `cad.evolution(shape)`

返回最近一次特征操作的演化快照 `ShapeEvolution`：`op`、`coverage`（`'exact' | 'none'`）、`records[]`，以及分组视图 `generated`、`modified`、`deleted`、`unchanged` 与 `unattributed`。记录从 Shape 的 `TopoJournal` 身份层推导：输入活面按 `(origin, role)` `TopoKey` 与输出活面匹配；`from` / `to` 是运行时 `TopoKey` 数组，`inputIndex` 是 op 顶层几何输入下标，`inputOrdinal` / `outputOrdinals` 是 0 基面序号，`inputOrdinals` 在无持久 key 时携带独立的 0 基输入序号。快照由 journal 身份层构建时 `coverage` 为 `'exact'`；形状无追踪 journal 或根 `lastOp` 无快照时为 `'none'`。快照为纯 JSON 数据，不含会话 hash；`ExecutionResult.evolution` 按输出名提供同一快照。

可选边级数据也从 journal 边身份层推导：`edges` 分组给出 `generated`、`modified`、`deleted`、`unchanged` 条目，形态为 `{ input: { inputIndex, kind, inputOrdinal, hash?, ref? }, relation, targets: [{ kind, outputOrdinal, hash?, ref? }] }`（序号均 0 基）；`caps` 在存在时携带 `{ first, last }` 0 基结果面位置；`spineFaces` 列出由 `(spineEdgePos, profileEdgePos)` 联合生成的扫掠面 `{ spineEdgePos, profileEdgePos, facePositions }`。空的边组与端盖组直接省略，不输出空数组。

`cad.evolution` 只投影根 journal 的 `lastOp`：最近一次 op 未写 `lastOp`（或产出 `noTracking` journal）时返回 `op: null`、`coverage: 'none'` 与空 `records`，绝不回退到上一次 op 的快照。直接（非脚本）调用仅当 op 创建了可追踪 journal（例如基本体 / `extrude` 绑定到顶层变量）时才暴露演化；`cad.boolean` 与 `union` / `subtract` / `intersect` 走同一套 journal 传播。

`cad.evolutionImages(snapshot, { inputIndex?, kind, ordinals })` 把输入面/边序号映射到结果拓扑引用：面查询只返回 `modified` 与 `unchanged` 记录的 `to` 面引用；边查询只返回 `edges.modified` 与 `edges.unchanged` 的目标引用。`generated` 与 `deleted` 被排除，`inputIndex` 缺省为 `0`。

### 20.4 体检与导入导出诊断

`cad.validateSolid(shape)` 追加 `face_count`、`edge_count`、`vertex_count`、`shell_count`、`open_edges`、`free_edges`、`non_manifold_edges` 与 `topology`。`cad.import_step({ path, diagnose: true })` 在 `open_edges > 0` 时发 `W_STEP_OPEN_EDGES`，`non_manifold_edges > 0` 时发 `W_STEP_NONMANIFOLD_EDGES`，并把拓扑摘要写入 `shape.meta.metadata['faijs:stepHealth']`。`cad.import_step({ path, assembly: true })` 走 XCAF 装配导入，成员名、颜色、位姿与嵌套层级保存在 compound 的 `meta.metadata['faijs:assembly']` 与 `['faijs:assemblyMembers']`。`ShapeMeta.subshape` 保存子形状级名称/颜色，合并时按 role 键合并，空对象清除该键。`exportStep` 与 `exportStepInfo` 在成员退回 mesh 重建时发 `W_STEP_EXPORT_FROM_MESH`，`exportStepInfo.warnings` 返回告警文本。

### 20.5 护栏、告警与截面派生字段

`cad.extrude({ upTo })` 的目标为曲线面（圆柱/圆锥/球/环面/B 样条等非平面）时抛 `E_UP_TO_NONPLANAR_TARGET`，提示改用 `length`、`through` 或显式平面 `upTo: { plane: { point, normal } }`。`cad.split` 空工具返回原形状并发 `W_SPLIT_NO_EFFECT`；切分结果无新面且与输入面集合完全一致时同发该告警（`reason: 'no-new-faces'`）。`cad.splitByPlane` 的标准参数为 `{ point, normal }`。`cad.sections` 弧段字段为 `cx, cy, r, startDeg, endDeg, ccw, x1, y1, x2, y2, xm, ym, sweepDeg`。`compareStepBuffers` 的 `booleanDiff.diagnostics` 给出逐方向 `status / volume / capRatio / surfaceArea / residualOverArea / solids / isValid / attempts` 与 `grade`（`OK | DIVERGENT | SLIVER_SUSPECT | DEGENERATE_SUSPECT | UNAVAILABLE | TIMEOUT`）。

### 20.6 新增查询、轮廓段型与复合体口径

- `cad.booleanDiagnose(shapeA, shapeB, options?)` 共享 `step-compare` 的双向布尔诊断，返回 `volumeA`、`volumeB`、`aMinusB`、`bMinusA`、`sourceTolerance`、`withinTolerance` 与可选 `perturbation`；输入形状不被消费。
- `cad.stepPlacements(shape)` 只读返回 `import_step` 写入的 `faijs:assemblyMembers` 元数据中的放置字段（`name / path / location`），`location` 为 3×4 行主序 12 元数组，缺失时返回 `[]`。成员体积、质心、包围盒与面数不写入装配元数据——导入完成后对选定的子 Shape 显式调用 `cad.volume` / `cad.centerOfMass` / `cad.bounds3D` / `cad.faceCount` 查询。
- `import_step` 产出的 Shape、`faceDetails`、`edgeDetails` 的坐标均为世界坐标；`location` 已在导入时烘焙进内核句柄，切勿再次乘 `stepPlacements` 的 `location`。规范名是 `cad.import_step` 与 `cad.exportStep`（历史命名不对称）。
- `cad.profile` 的 `contours` 段型支持 `line / arc / circle / ellipse / hyperbola / parabola / spline`，可用 `threePointArc`、`centerAngleArc`、`centerStartEndArc({ fit: 'endpoints' })` 指定圆弧；`spline` 的 `first` / `last` 表示裁剪参数。`cad.loft` 支持 `as: 'solid' | 'surface'`。
- `compareStepBuffers` 默认 `pairingStrategy: 'fingerprint'`（可选 `'com' | 'index'`），报告含 `engineVersion` 与 `compareOptions`，`booleanDiff.diagnostics` 增加 `residualBbox` / `suspectCause` 与源容差摘要；`suspectCause` 仅为诊断解释，不改 `equivalent` 判定。`bboxPrecision: 'precise' | 'loose'`（默认 `'precise'`；`'loose'` 使用 OCCT 快速保守框 `BRepBndLib::Add`）让比较内全部 bbox 测量统一走同一精度口径；非法值在任何内核计算前抛 `E_COMPARE_BAD_BBOX_PRECISION`。`topologyShapeMatch: 'off' | 'report' | 'gate'`（默认 `'off'`）在 `report`/`gate` 档计算 `result.topologyShape`（`TopologyShapeMatchResult`，`algorithm: 'brep-incidence-wl-v1'`）；`report` 不改变 `equivalent`/`failedChecks`，`gate` 在 `match === false` 时把 `'topologyShape'` 加入 `failedChecks`（不受布尔 bbox bypass 影响）；非法值抛 `E_COMPARE_BAD_TOPOLOGY_SHAPE_MATCH`。`match === true` 只是拓扑同构的强必要条件筛选器（面-边关联图上的 1-WL 颜色多重集），不是同构的数学证明；`match === false` 则明确证明结构不同。CLI `compare` 提供 `--bbox-precision <precise|loose>` 与 `--topology-shape-match <off|report|gate>`。
- `cad.compound({ members, dedupe? })` 默认按逐成员出现次数统计；`dedupe: false` 时同一顶层句柄字面重复会 materialize 独立 TShape（`faceDetails` 随之看到重复面），`dedupe: true` 按 `kernel.isSame` 去重并保持唯一 TShape 口径。`cad.fillet` 支持 `edges: 'all'`。
- 纯文本几何提取 `analyzeStepGeometry(input, { world: true })` 与 `applyStepWorldTransforms(input, report)` 按 STEP `ITEM_DEFINED_TRANSFORMATION` / 装配关系把逐面报告变换到世界坐标；`faijs-step/scripts/analyze_geom.mjs --world` 复用该核心实现。

### 20.7 曲面 UV 映射 op（`edgeOn`、`wireOn`、`faceOn`）

`cad.edgeOn(hostFace, edges, opts?)`、`cad.wireOn(hostFace, wires, opts?)` 与 `cad.faceOn(host, faces, opts?)` 把输入曲线/线框/面映射到宿主曲面：直接读取输入曲线点的 `(x, y)` 作为曲面 `(u, v)`（不做空间投影，忽略 `z`）。宿主必须解析为唯一面；未指定单面的多面实体报宿主面数量错误，不静默取第一面。Shape 输入改为在宿主 UV 参数域经 `interpolateUVCurveOnSurface` 原生插值建 p-curve 边（不再回退旧 3D 采样插值）。这些 op 仅支持 OCCT（`kernel: 'occt'`），周期/闭合判定使用 `raw.curveIsClosed`（周期 U 曲面跨 seam 做 unwrap），折叠/退化边抛 `E_EDGE_ON_DEGENERATE`（含内核 `isDegenerate` 判定的退化边），单输入返回单个 Face/Edge/Wire Shape，多输入返回 Compound。`wireOn` 经 ShapeFix 将 wire 固定到宿主面；`faceOn` 递归展开 Face 或由 Face 组成的 compound（支持嵌套，只取直接子项）为面，把内环作为孔加入并按面 UV 中心处的宿主法向定向；非 Face 或混入实体/壳的 compound 抛 `E_FACEON_INPUT_NOT_FACE`。

`opts` 支持 `{ tol?, samples?, strictTolerance?, periodic?, adaptive?, maxSamples? }`（并导出 `UvPoint = readonly [number, number]`）。`tol`（默认 `1e-6`）为 3D 后验偏差阈值；`samples`（正整数，默认 `20`）为参数区间数（`adaptive` 时为初始根区间数）；`strictTolerance: true` 超差抛 `E_WIREON_TOLERANCE_EXCEEDED`，否则发 `W_WIREON_TOLERANCE_EXCEEDED` 并携带结构化精度明细。`periodic`/`adaptive` 必须为布尔值（否则 `E_WIREON_BAD_PERIODIC` / `E_WIREON_BAD_ADAPTIVE`）；`maxSamples`（正整数，默认 `Math.max(4096, samples * 256)`）为 adaptive 叶子区间上限，`adaptive: true` 时须 `>= 3`（否则 `E_WIREON_BAD_SAMPLES`）。后验精度含 7 个字段，其中 `unmeasuredCount` 统计 `projectPointOnEdge` 抛错未能测量的采样点数（不再当成零误差），`unmeasuredCount > 0` 一律使 `toleranceExceeded: true`（消息追加 `N sample point(s) failed projection`）。`edgeOn` 另接受 UV 点列 `[[u, v], ...]`（至少 2 个有限点，相邻点距离须 `>= 1e-7`；`periodic: true` 时至少 3 点且首尾不重复，按周期闭合插值；结构非法抛 `E_EDGEON_BAD_UV_POINTS`，传 `adaptive: true` 抛 `E_WIREON_BAD_ADAPTIVE`）。公开 op 的非有限数先由 define-op 的 `findNonFinite` 门禁拒绝（`E_ARGS_NOT_FINITE`）。`adaptive: true`（仅 Shape 输入）对内部测试点（`0.25/0.5/0.75`）误差超过 `0.5 * tol` 的叶子二分，触及 `maxSamples` 上限时采用本轮候选停止；最终结果一律经全量后验复核（`effectiveSamples` 等于最终候选的区间数；`2 <= effectiveSamples <= maxSamples`，闭合周期边 `3 <= effectiveSamples <= maxSamples`）。叶子网格嵌套规则确定，但全局三次插值叠加 UV 去重使 `effectiveSamples` 不保证随 `tol` 档位单调。

`cad.faceOnSurface(..., { adaptivePcurve: true })` 对输入 3D wire 边采用宿主 UV 重投影 + 自适应区间细化（初始 64 叶、上限 16384，不依赖输入原生 p-curve），不再走 native p-curve 修复。`faceOnSurface` 选项校验拒绝未知键、非布尔 `adaptivePcurve`，以及显式 `pcurveMode: 'native'` 与 `adaptivePcurve: true` 组合（`E_FACEONSURFACE_BAD_OPTIONS`）。`adaptivePcurve: true` 时 `fitTol` 守卫直接使用 `tol`（无 `1e-4` 下限），投影失败或独立复核（相对位置 `0.13/0.37/0.89`，刻意避开细分网格）偏差超过 `tol` 时统一包装为 `E_FACEONSURFACE_BUILD_FAILED`（reason 含 `maxDeviation`/`tol`），不回退 native 修复也不发 `W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK`。`adaptivePcurve: false` 时既有默认行为（含 `Math.max(tol, 1e-4)` 与 `pcurveMode: 'project'` 回退告警）保持不变。

### 20.8 API 可用性契约

- `cad.box({ from, to, segments? })` 由两个对角点构造轴对齐盒体；与 `(width, depth, height, options)` 混用报 `E_ARGS_FORM`，`from[i] > to[i]` 报 `E_BOX_INVERTED_BOUNDS`。`cad.cylinder(radius, { from, to, segments? })` 由轴线两端点推出 `dir` 与 `height`；两端点重合报 `E_CYLINDER_ZERO_AXIS`，与 `(radius, height, options)` 混用报 `E_ARGS_FORM`。位置参数形态保持不变；`pnt` 仍是最小角点（box）或底面圆心（cylinder）。
- 基元的 `segments` 只是预览/显示网格的角向细分度，不影响 STEP 导出或 BREP 精确几何。STL 网格密度由 CLI `run` 的 `--linear-deflection <mm>`、`--angular-deflection <rad>`（传入运行时 `tessellation`）或宿主的全局 `configureTessellation` 控制。
- `cad.extrude` 接受 `upToOffset` 作为 `offset` 的语义化别名。两者只在提供 `upTo` / `backwardUpTo` 时偏移截断面；都未提供时发 `W_EXTRUDE_ORPHAN_OFFSET`（不移动草图起始面——请改用 `profile.planeOffset`、`both: true` 或 `alignTo`）。未知且非 undefined 的选项键抛 `E_EXTRUDE_UNKNOWN_OPTION`，并附编辑距离提示（如 `amount` → `length`）。
- `cad.profile` 对静态可解析的轮廓在 `check` 阶段校验段字段，分缺失必填项与不支持字段两段报告。`close: true` 只在缺口不超过 `closeMaxGap`（mm，默认 `0.001`）时补直线闭合；缺口更大抛 `E_PROFILE_OPEN`。`snapTolerance` 同时支持两侧均为参数弧的接头吸附（残余 <= `1e-7 mm`）。相邻段方向写反会在开口诊断中直接指出；任何自交或重叠的闭合轮廓抛 `E_PROFILE_SELF_INTERSECT`，带段索引与交点坐标。
- 轮廓 `segments` 数组可用纯表达式 `.map(...)` 或顶层纯数据函数生成；块体箭头与箭头内 `cad.*` 调用会被拒绝。`cad.segLine(...)` 与 `cad.slotSegments(x1, y1, x2, y2, r)` 返回普通、不参与消费的段数据（后者为逆时针闭合的四段腰形轮廓：两条切线 + 两个 `threePointArc` 端半圆）。弧段选型速查：已知圆心+半径+起止角 → `centerAngleArc`；圆心+有符号扫角 → `centerSweepArc`；两端点+圆心+方向 → `centerStartEndArc` 配 `ccw`/`direction`；两端点+半径+侧别 → `radiusArc`；三点 → `threePointArc`。
- `measurementRoster` 保持 `W=` 字段位置不变，但含义回归闭合水密（每条非退化边恰被两个面引用），并在其后追加 `/BV=ok|no` 表示 `BRepCheck` 完整有效性；`W=ok` 且 `BV=no` 时附带一行可读说明。布尔工具 compound 会拆包为独立实体工具（含非实体成员时给出清晰工具错误），内联嵌套 op 获得确定性匿名血缘名，`cone(r, r, h)` 归一为圆柱，`cone(0, 0, h)` 抛 `E_PRIMITIVE_DEGENERATE`。
- CLI `check` 的 `callees` 输出取自完整调用列表（含嵌套 `profile`/`extrude`），并对「`extrude` 后紧跟居中 `alignTo`」给出非阻断 `hints`（建议 `both: true`）。CLI `run` 默认把隐式隐藏 2D 提示折叠为一行 `info:`，`--verbose` 才展开；`W_BOOLEAN_MULTI_SOLID` 消息为纯英文 ASCII 且不重复 `boolean` op 标签。

### 20.9 内核句柄显示模式（`displayMeshMode: 'handle'`）

- `createRuntime(ports, libs, { displayMeshMode })` 与 `new CadRuntime(..., { displayMeshMode })` 接受 `'arrays'`（默认，沿用 JS typed array）或 `'handle'`。`'handle'` 要求 `HostPorts.kernelHandles` 带有显示 `meshTransport`（`'native-buffer' | 'wasm-memory-view' | 'chunk'`），且其 `supportsBrepEngine(kernel)` 对当前 BREP 引擎为真；否则构造时（以及引擎解析后的执行前复查）抛 `E_HANDLE_DISPLAY_UNAVAILABLE`。该模式只挂在 runtime 的执行上下文上，绝不使用全局 setter。
- handle 模式的 BREP op 不做 JS 三角化：`solidToShape`、基本体构建、`fromHandle` 与 define-op 包装都返回形状壳，数组为长度 0 的 `HANDLE_EMPTY_POSITIONS` / `HANDLE_EMPTY_INDICES`，并携带内部 `BREP_HANDLE_TESS` 描述符 `{ solid, linearDeflection, angularDeflection, primitiveOp? }`。`execute` / `append` / `update` 在执行锁内通过私有不加锁路径只物化可见终端（含 compound 可见叶子）：`port.shapeHandleOf(solid)`（真实 generation，绝不伪造 `0`）→ `port.meshShapeHandle` → `shape.mesh` + `MeshInfo.contentKey`；`faceRanges` 来自 `port.meshFaceRanges`。物化失败原子回滚：本次新建的句柄全部释放，旧形状保持原状。
- 隐藏终端与非终端中间产物通过 `await runtime.ensureDisplayMesh(partName)` 按需物化。同步 getter（`getCachedOutput`、`getLiveOutput`）读取未物化的 handle 壳会抛 `E_DISPLAY_MESH_NOT_RESOLVED`；`statementCache` 条目暴露 `displayResolved`，只有物化后才使用真实 `contentKey`（未物化条目使用 `direct:unresolved:` 临时键，不参与内容级复用）。
- handle 模式下旧入口是显式模式错误：`retessellate()` 抛 `E_DISPLAY_MESH_MODE`，`meshHandle()` 抛 `E_DISPLAY_MESH_MODE`；请改用 `retessellateHandles()`（先建新 mesh 句柄，再释放旧拓扑，再释放旧 mesh）或 `ensureDisplayMesh()`。
- 三类互不混同的拓扑：① `PartTopology`（由 JS mesh 数组构建的旧拓扑表）在 handle 模式下无论 `topology: 'auto' | 'brep'` 都不构建，`ExecutionResult.topologyStatus[part]` 如实报告 `'not-built' | 'display-layout-only' | 'ready' | 'unsupported'`（只有宿主显式 `setTopology` 后才是 `'ready'`）；② 原生显示拓扑布局（`ensureDisplayTopology`、`getDisplayTopologyHandle`）是绑定 `(mesh.id, mesh.generation)` 的缓冲而非持久身份——按 source `'faijs:display-topology'`、精度 `max(bboxDiagonal * 0.001, 0.01)` 构建，过期结果立即释放并抛 `E_DISPLAY_TOPOLOGY_STALE`；换 mesh 时先释放旧布局再释放旧 mesh，并递增 `topologyRevision`；③ crosswalk（`DisplayCrosswalk`、`runtime.getDisplayCrosswalk(shape)`、`resolveDisplayFaceHit(shape, hit)`）只对当前 mesh 代把显示面组映射回 BREP 面（`faceIndex1`、`faceHash`、`brepHandle`）。
- `KernelMeshHandlePort` 还声明了 `supportedModelFormats`（`'step' | 'stp' | 'brep'`）。handle 模式的 `cad.load`、`cad.import_step` 与 `cad.import_brep` 共用同一端口通道（`assets.resolveModelSource` → `importModel`），其余格式以 `E_IMPORT_FORMAT_UNSUPPORTED` 拒绝（`import_brep` 只接受 asset 来源；`.stpz` 由宿主解压后以 `format: 'step'` 传入），产物同样使用描述符壳。

## 21. 拓扑账本与结构化角色

`Shape` 快照可挂载内部 `TopoJournal` 账本。运行时拓扑键是结构化对象 `{ kind: 'face' | 'edge' | 'vertex', origin: FeatureOrigin, role: Role }`，`TopoRef` 是 `TopoKey` 的别名；`FeatureOrigin = Shape`，即脚本 Shape 变量求值得到的 Shape 对象本身，公开查询顶层 `origin` 锚定为当前查询 Shape（内部桶与嵌套 origin 规则见 §11.1），运行时不出现字符串 origin、包装对象或显式 `originKey`。`Role` 仅限 `named`、`indexed`、`instance`、`adjacent`、`xsect`、`incident`、`fillet-face`、`fillet-rim` 八种；`roleIndexKey`、`normalizeRole` 与具名构造器位于 `@faicad/faijs/topology/journal`。运行时接口（`cad.topo`、`resolveTopoKey`、`fillet.edges`）只接受 Shape origin 与结构化 `Role` 对象，字符串 origin 抛 `E_TOPO_ORIGIN_INVALID`（`sN` 抛 `E_TOPO_ORIGIN_LEGACY`），字符串 role 抛 `E_TOPO_ROLE_INVALID`。外部 JSON 使用扁平结构 `ExportedTopoKey`（`{ kind, origin: string, role: string }`），唯一边界转换为 `exportTopoKey(runtime)` 与 `importTopoKey(exported, resolveShape)`；脚本侧对应 `cad.exportTopoKey(ref)` 与 `cad.importTopoKey(exported)`。

脚本与导出边界的标准写法：

```js
let part0 = cad.box(MM(30), MM(40), MM(50))
let e = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
let part1 = cad.fillet(part0, { edges: [e], radius: MM(2) })
let exported = cad.exportTopoKey(e)
// exported = { kind: 'edge', origin: 'part0', role: '{"type":"adjacent","faces":[...]}' }
let restored = cad.importTopoKey(exported) // restored.origin === part0
```

- 运行时 `origin` 只能是 Shape 对象；`cad.topo('edge', part0, role)` 直接传 Shape 变量。导出边界 `ExportedTopoKey.origin` 为合法 JS 变量名；`var:`、`stmt:`、`fcstd:`、任意 key、空串与非标识符抛 `E_TOPO_ORIGIN_INVALID`，裸 `sN` 抛 `E_TOPO_ORIGIN_LEGACY`。参数出现 `originKey` 一律抛 `E_TOPO_ORIGIN_INVALID`。
- 匿名或未接入追踪的形状为 `no-tracking`，对其解析抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`）；导出未注册变量名的 Shape 抛 `E_TOPO_ORIGIN_UNBOUND`，导入无法解析到同名规范 Shape 时抛 `E_TOPO_ORIGIN_UNRESOLVED`，同一 Shape 注册多个导出名抛 `E_TOPO_ORIGIN_AMBIGUOUS`，同名变量绑定到不同 Shape 抛 `E_TOPO_ORIGIN_REBIND`。合法例外是同名派生写回：写回目标为该变量自身（首位置实参或成员 receiver）的派生几何 op（含裸调用写回），且新 journal 必须派生自旧 journal。派生判定只按 journal 的 birth ancestry，不区分 tracked / `noTracking`：`noTracking` 形状（例如裸库件工厂产出的库件）可以作为派生链起点，派生出的 `noTracking` 结果（例如非等比缩放）也可以同名写回覆盖旧 Shape；`define-op` finalize 会给 `noTracking` 输出记录输入 ancestry，保证后续同名写回仍可判定为派生。提交时校验后旧 Shape 释放导出名、新 journal 按旧 Shape→新 Shape 重锚（外层桶与嵌套 `Role` origin）并绑定新 Shape，同一时刻一个名字只对一个 Shape，无历史别名或名字链。
- `TopoErrorCode` 包含 `E_TOPO_UNKNOWN_KIND`、`E_TOPO_ORIGIN_LEGACY`、`E_TOPO_ORIGIN_REBIND`、`E_TOPO_ORIGIN_INVALID`、`E_TOPO_ORIGIN_UNBOUND`、`E_TOPO_ORIGIN_AMBIGUOUS`、`E_TOPO_ORIGIN_UNRESOLVED`、`E_TOPO_ROLE_INVALID`；静态诊断包含 `E_TOPO_ORIGIN_REBIND`（同名重赋值 RHS 为 op 调用但写回目标——非命名空间 receiver 成员调用的对象变量，或首位置实参——不是该变量；非 op 调用 RHS 仍先报 `E_STATEMENT`）与 `E_ORIGIN_MULTI_BIND`（S2：同一词法作用域内出现第二个同名持久形状绑定点，诊断带两处位置；`lang/origin-rules.ts` 零 topology 依赖且在解析期重复声明与同名重绑检查之后运行，故 `E_CONTROL_FLOW` / `E_STATEMENT` / `E_REFERENCE` / `E_VAR_REDECLARED` 优先码不变；跨函数同名局部不静态误杀，由运行期 `E_TOPO_ORIGIN_REBIND` 防线兜底）。
- `hasRoleSupport(opKind, kind, role, engineId)` 是运行期门禁：`createBirthJournal` 与 `propagateJournal` 只写入能力表认可的 role（`smlib` 默认 false、仅 OCCT 权威通道）；不支持或通道不可用的路径给每个返回 Shape 挂显式 `noTracking` journal。继承型 op（translate/rotate/scale/clone/copy/mirror/fillet/chamfer/shell 等）沿用源谱系的 Shape 对象 origin，不提供显式 key 重定位。
- `renameOriginInSource` 基于 AST 作用域重命名变量绑定；`renameOriginInExportedRefs` 仅改写导出边界 `ExportedTopoKey` 引用列表（含嵌套 Role 中的 origin 字符串）。运行时拓扑引用持有 Shape 对象身份，变量改名不需要改写运行时引用。
- `cad.faceRef(shape, faceOrdinal)` 与 `cad.edgeRef(shape, edgeOrdinal)`（1 起序号）返回运行时 `TopoKey`（`role` 为结构化 `Role`，非字符串），不携带 `hint` 或 `faces`。非 BREP 形状抛 `E_TOPO_MESH_UNSUPPORTED`；无追踪 journal 抛 `E_TOPO_NO_ROLE_TABLE`（不再回退旧名称表或 `{ faces, hint }`，message 含 `no-tracking`）；越界或无归属序号抛 `E_TOPO_NOT_FOUND`；序号属于 `split` 条目（该条目 `ordinals` 多值，即“一个 key 对应多个 ordinal”）抛 `E_TOPO_AMBIGUOUS`。`resolveTopoRef` 与 `resolveTopoKey` 都只接受运行时 `TopoKey`（不接受 `ExportedTopoKey`、字符串 origin 或字符串 `role`——调用方须先经 `importTopoKey(exported, resolveShape)` 跨 JSON 边界）。消费方在 `upTo`（`extrude`、`drill`/`pocket`/`punchHole`/`fai_drill`）、`shell.openFaces`、`draft.faces` 与 `fai_drill.face` 接受持久 `TopoKey` 时，于执行期在 `baseFeature`（`fai_drill.face` 在宿主体）上查 journal 并现场采样几何。
- `fillet`/`chamfer` 的边槽接受运行时 `TopoKey`（Shape origin + 结构化 role）、选择器字符串、`Selection`、Edge `Shape` 与 `'all'`；外部导出 `ExportedTopoKey` 必须先经 `importTopoKey(exported, resolveShape)` 转换。旧 `{ kind: 'edge', faces: [...] }`、字符串 origin、字符串 role 条目一律以 `E_FILLET_BAD_EDGE_REF` / `E_CHAMFER_BAD_EDGE_REF` / `E_TOPO_ROLE_INVALID` 拒绝。`kind` 非 `'edge'` 的 `TopoKey` 抛同一 op 参数校验错误，不抛 `E_TOPO_UNKNOWN_KIND`（后者保留给非法 `kind` 字面量）。
- `ROLE_KIND_MATRIX` 固定 8×3 兼容矩阵：`named`/`indexed`/`instance` 对三种 kind 全允许；`adjacent` 仅限边（恰 2 个不同面）与顶点（至少 3 个不同面）；`xsect`/`fillet-rim` 仅限边；`fillet-face` 仅限面；`incident` 仅限顶点（至少 2 条不同边）。禁止组合抛 `E_TOPO_ROLE_INVALID`。
- `TopoJournal.lastOp` 类型收敛为 `JournalLastOp`（`{ readonly op: string; readonly snapshot?: ShapeEvolution }`），仅由根账本持有。命名行（`PartNaming.faceNaming` / `edgeNaming` / `vertexNaming`）携带 `topoKey: TopoKey | null` 与对应 hint（`FaceHint` / `EdgeHint` / `VertexHint`）；`PartNaming.vertexNaming` 始终存在（可能为空）；`captureTopoRef(row)` 返回 `row.topoKey`，为 `null` 时抛 `E_TOPO_NOT_FOUND`。
- OCCT 上的 journal 覆盖（R0/R1）：基本体 `box`、`cylinder`、`cone`、`sphere`、`wedge`、`torus`、`ellipsoid` 与 `extrude`/`pad`、`revolve` 产出出生 journal；变换、布尔（含 `cad.boolean`，与 `union`/`subtract`/`intersect` 同一套 journal 传播）、`fillet`/`chamfer`、`shell`（开口、全封闭、向外三条路径）与 `fai_drill`（simple/tapped 孔）传播 journal。`loft`、`sweep`、`linearPattern`、`circularPattern`、`gridPattern`、`rectangularPattern`、`mirrorJoin`、布尔 `unify: true` 以及导入/重建路径（`import_step`、`import_brep`、`cad.load`、`fromMesh`）统一挂显式空 `noTracking` journal（无 `lastOp`、无 parent、无墓碑），不再伪造序号或实例角色，对其调用 `faceRef`/`edgeRef`/`resolveTopoKey` 抛 `E_TOPO_NO_ROLE_TABLE`。`propagateJournal` 遇到历史/hash 通道不可用、截断或长度不一致时，也把整次输出降级为同样的显式空 `noTracking` journal。`holeType: 'screw'` 以及尚未接通历史映射的算子（`drill`、`pocket`、`punchHole`、`offset`、`splitByPlane`、`draft`、`boss` 等）保持未追踪，对其解析抛 `E_TOPO_NO_ROLE_TABLE`。
- `@faicad/faijs/topology/naming` 中的 `migrateLegacyRefs(refs, sourceAtCapture, options?)` 是显式离线迁移工具，`resolveTopoKey` / `resolveTopoRef` / `resolveTopoArgs` 的运行期解析链绝不调用它。只转换词表明确无歧义的旧 role 字符串（`'top'` → `namedRole('top')`，`'wall:3'` → `indexedRole('wall', 3)`）；`sN` origin 仅在 `sourceAtCapture` 可解析且第 `N` 行确为单值左值绑定语句（`let/const/var x = ...` 或 `x = <op>`）时定位出变量名，再由导入边界经 `resolveShape` 映射到当前 Shape 对象；无法解析的旧 `sN`、key 与匿名语句一律进入 `unmigrated`（原输入下标），运行时绝不产生字符串 origin。缺失/被编辑过的源码、无法匹配的 role、旧 `{ faces }` 条目与未映射的 PartName origin 同样进入 `unmigrated`；需要上下文才能确定的映射通过显式 `partNameToOrigin`（`Map<string, Shape>`）/ `roleMap` 选项提供。`isTopoRef` / `originOf` / `resolveTopoArgs` 只认运行时持久 `TopoKey` 对象（`kind` 为 `face`/`edge`/`vertex`、Shape 对象 `origin`、结构化 `role` 对象）；无 `origin` 的旧 `{ faces }` / `{ between }` 对象、字符串 origin 与字符串 role 都不算拓扑键。
- 视图桥为内部模块（`topology/journal/view-bridge.ts`）：`topoKeyToReferenceId` 与 `referenceIdToTopoKey` 校验发放时的 Shape 快照令牌与 `occurrenceId`（记录持有 Shape 的 WeakRef 并有界 LRU），重算后的新 Shape 使用旧 `ReferenceId` 返回 `undefined`。桥绝不自造 `ReferenceId` 字符串：显示 ID 必须经 `registerShapeDisplayRows` 或 `registerSelectorRuntimeDisplayRows` 从 faijs `SelectorRuntime` 显示行映射（`faceReferenceByRowIndex` / `edgeReferenceByRowIndex` / `vertexReferenceByRowIndex`，以 0 基序号索引）绑定；未绑定 key 返回 `undefined`。生产拾取入口挂在 `CadRuntime` 上：`resolvePickedReference(partName, refId, occurrenceId?)` 把拾取到的显示 `ReferenceId` 映射回运行时 `TopoKey`；`resolvePickToReference(partName, occurrenceId, key)` 把运行时 `TopoKey` 映射回显示 `ReferenceId`；`resolvePickedFaceHit(partName, hit, occurrenceId?)` 经 `DisplayCrosswalk` 把渲染器面组命中映射到 BREP 面序号并用同一 journal 序号校验；过期、split、未追踪或未映射输入一律返回 `undefined`。运行时按 Shape 快照惰性缓存准备好的 `SelectorRuntime`，注册其显示行并按需 seed 桥记录。`handleViewBridgeRpc(request)` 是跨 worker 的纯数据端点，接受 `{ op: 'referenceIdToTopoKey', partKey, refId, occurrenceId? }` 或 `{ op: 'topoKeyToReferenceId', partKey, occurrenceId, key: ExportedTopoKey }`（绝不传 Shape/journal/句柄对象），返回 `{ ok: true, result }`（`ExportedTopoKey` / `ReferenceId` / `null`）或 `{ ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message }`；接收端经 `importTopoKey(dto, resolveShape)` 解析回运行时 `TopoKey`。`cad.evolution` 继续作为公开演化入口，`cad.history` 仅保留为运行时别名。
