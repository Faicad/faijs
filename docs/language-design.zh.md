# .faijs 语言设计

[English](language-design.md) | 中文

> 定位：本文档是 `.faijs` 的**语言契约**与**增量执行契约** —— 可以写什么、文本如何被执行、生成侧如何命名、终端如何推导、引擎如何只重算变化的部分。
>
> 相邻：[`docs/api-contract.zh.md`](api-contract.zh.md) 是接口契约（身份、语句模型、终端判定、执行、几何分派）；[`docs/ops-api-inventory.zh.md`](ops-api-inventory.zh.md) 是写 `.faijs` 代码用的生成式 API 手册。

---

## 1. 需求基线

### 1.1 需求原话

> - **R1** 需要能同时支持brep/mesh/sdf（甚至点云逆向）等各种建模方式。
> - **R2** 需要支持多个 BREP 引擎——默认 `occt`，可选 `smlib`，引擎独占 API 隔离在引擎命名空间中——mesh 使用 manifold。
> - **R3** 需要能同时支持UI建模与AI建模。这是最重要的特性。UI建模也就是用户点击UI的时候生成脚本代码。AI建模是让大模型直接根据文本等描述生成建模源代码。要支持交互式运行，也就是UI和AI代码要能够交替生成，互相兼容。
> - **R4** faijs引擎负责代码的解析与校验，提前杜绝错误和安全风险。但是执行完全交给js虚拟机。
> - **R5** 几何运算交给几何内核处理，faijs引擎不内置，由环境宿主提供注入。
> - **R6** faijs不处理UI状态，只处理几何。这是它和freecad宏之类的语言的最大区别。
> - **R7** faijs可以UI录制，按行增量执行。这是它和cadquery、openscad之类3D建模语言最大的不同。
> - **R8** faijs是通用语言，并不是一个什么op相关的语言。op就是函数。
> - **R9** 必需再次强调，faijs必需是正常的语言，必需正常的设计。所有不符合这个要求的设计，都要给我去掉，目前的代码如何实现的不重要。唯一的例外，faijs必需是UI能够自动生成代码，比如AI/UI生成的代码能够和谐共存。
> - **R10** 规定faijs里不准出现控制流语句，也就是不能有if/for/while之类的语句。如此，canvas里如何决定显示哪些几何模型、timeline如何显示等需求不会被AI生成的代码破坏。
> - **R11** 约定 **UI 生成的代码统一采用 `partN`（N 为整数序号）， AI生成的代码不需要遵守此规定。faijs变量名只要是合法的 JS 标识符即可，变量命名规则仅针对 UI 生成的代码，手写或AI生成的代码可以用任意合法的变量名。**
> - **R12** canvas里如何决定显示哪些几何模型：目前是通过mesh dag的最终活跃性来自动推导的。是否沿用这个？最终还是采用这个方案，同时添加了keep语法，用户和库函数都可以设置keep/keepHidden来明确要求保留某个shape。
> - **R13** 同一份源码，在符合要求的环境下, 切换（几何内核、 js vm实现）下重执行，产出的几何在一定的精度界内相等。
>
> **现行规则（权威定义见 §2.1 与 [`docs/api-contract.zh.md`](api-contract.zh.md) §5）**：R10 落地为——仅 `if`／`else` 保留（顶层与函数体均可），`for`／`for-in`／`for-of`／`while`／`do-while`／`switch`／`try`／`throw`／`labeled`／`break`／`continue` 在任意 AST 位置（顶层、函数体、箭头块体）一律拒绝，报 `E_CONTROL_FLOW`，与 security policy 档位无关。

**当前命名空间与拓扑边界**（权威细节见 [`docs/api-contract.zh.md`](api-contract.zh.md) §7–§8 与 §11）：`cad` 命名空间只支持 BREP，不支持 mesh——`cad` 内不存在 BREP/mesh 切换；mesh 建模在独立的 `cad_mesh` 命名空间。拓扑只在 BREP 面存在：mesh 完全不支持拓扑，只有 BREP 形状携带拓扑。


### 1.2 由原话推出的硬约束

1. **合法 JS 子集** —— acorn 解析任意 `.faijs` 文件均无错。
2. **先解析后编译** —— parser 对文本做语法分析与校验，绝不执行用户原文；`eval` / `new Function` / 动态 `import()` 在 parser 层即被拒绝。执行路径分环境：web 端先对文本做提升，然后交给 JS VM 执行；小程序端解释执行。faijs 引擎自身没有 `ScriptIR`。
3. **只保留 `if`／`else`** —— 唯一的语言级语法禁令（§2.1）：其余控制流构造在任意 AST 位置一律拒绝；它保证 canvas 显示集合与"timeline 一行一节点"可推导。
4. **引擎零函数知识** —— parser / compile / codegen / runtime 中没有任何按函数名分支的代码；函数信息只有机器生成的符号表，且只承载"键是否存在"。
5. **UI 与 AI 收敛到同一份源码文本** —— 引擎从不区分来源；图标、颜色、显示名都是宿主的职责。
6. **增量执行是强制项** —— 按行录制、按行增量重算（§6.3）。
7. **代码是唯一事实** —— 文本是唯一事实源；`StatementSummary`（`analyzeCode`）只是文本的平铺投影，供宿主展示与编排。`formatCodeLine` 是宿主编辑器的纯数据 → 文本打印工具。一个操作一行是扁平格式（UI 录制）的约定，不是投影关系的推论。
8. **命名是生成侧的职责** —— UI / AI / CLI 生成代码时调用 `derivePartName`；parser 既不命名也不改名。

---

## 2. 语法契约：合法的 JS 子集

### 2.1 允许与禁止

| 允许 | 说明 |
|---|---|
| 顶层 `import` | 模块声明而非控制流：必须是顶部连续的一块；命名空间须已在运行时注册 |
| 顶层函数定义 | 记为 `FunctionDefIR`；不是语句，不进 DAG；函数体可以含 `if`／`else` 与平铺语句（§2.3） |
| **`if`／`else` 块** | 顶层与函数体均可：顶层记为只读块节点（`kind='condition'`），整块作为一个执行单元；函数体内是普通语句。其余控制流构造全 AST 位置拒绝（下表） |
| **本机函数调用** | `myFn(input, { … })` —— callee 是脚本自身函数集的裸标识符；四种形式（§2.3），由 ABI 契约约束（§6.2） |
| **运行时表达式（`ExprIR`）** | 引用语句变量的条件 / 逻辑 / 二元表达式保持为表达式，由 JS 引擎在运行时求值，不再折叠（§2.4） |
| 可静态折叠的表达式 | 参数与字面量上的二元 / 模板 / 三元 / 展开折叠为字面量，并把语句标记为 `hasComputedArgs`（§2.4） |
| 任意被调函数、任意解构键 | parser 不知道也不需要校验命名空间的函数名；本机函数仅按名参与 ABI 绑定 |
| 成员方法调用 | `asm1.add_constraint({ … })`；receiver 仅在赋值产出几何值时被消费——裸调用（R2）/ 返回纯数据（R3）不消费 |
| `return { shape: … }` / `return [ … ]` | 显式终端集，覆盖 DAG 的推导结果 |
| `await` | 可选且被剥离；codegen 从不输出它 |

| 禁止 | 诊断 |
|---|---|
| **`if`／`else` 之外的全部控制流** | `for` / `for-in` / `for-of` / `while` / `do-while` / `switch` / `try` / `catch` / `finally` / `throw` / `labeled` / `break` / `continue` —— 顶层、函数体、箭头块体一律 `E_CONTROL_FLOW`，与 security policy 档位无关；数组生成走 comprehension（`map` / `filter` / `flatMap`，回调为纯数据箭头：表达式体或受控块体（仅 `const`/`let`、`if`/`else`、`return`、纯表达式语句）、标识符或简单解构形参、体内仅白名单同步纯调用（`Math.<pure>`、`DEGREE`/`RADIAN`/`toRadians`/`parseInt` 等，且全局根名未被遮蔽）；回调内调用 `cad.*` 等已注册命名空间 op 属 `E_CONTROL_FLOW`，调用用户函数/原生方法/`Math.random` 等非白名单调用属 `E_VALUE`，静态与执行同码；能力矩阵见 `packages/core/src/lang/syntax-capabilities.ts`） |
| 动态 `import()` | `E_IMPORT` —— 控制流构造 |
| `eval` / `new Function` / `new` | `E_SYNTAX` —— 安全红线（函数体内同样拒绝） |
| `export` | `E_SYNTAX` —— 声明输出是引擎的事 |
| 函数体内的 import、非连续的顶层 import | `E_IMPORT` |
| **函数体内**调用本机函数 | `E_STATEMENT` —— 本机函数只能从顶层调用（v1） |
| 顶层未知的本机函数名 | `E_REFERENCE` —— parser 知道脚本的函数集 |
| 重复的函数名 | `E_STATEMENT` —— 函数名必须唯一 |

### 2.2 文件容器

- **扁平格式**（UI 录制推荐）：一段纯语句序列；文本里没有 `export default` 时，parser 会在交给 acorn 之前把它包进合法容器，并按原始文本报错误行号。
- **`export default async (cad) => { … }`** 同样合法，直接解析；**`// apiVersion: N`** 是可选头部，默认 `1`。

### 2.3 语句形式

```
script   = import* function* (comment | param | stmt)*
param    = const <name> = <literal | foldable expression>
stmt     = (const|let) <id> = [await] <ns>.<fn>(<expr>*, { <k>:<v>, … }?)
         | const { <k1>: <id1>, … } = [await] <ns>.<fn>(<expr>*, {…}?)
         | <id> = [await] <ns>.<fn>(<expr>*, {…}?)
         | <id>.<method>({ <k>:<v>, … }?)
         | (const|let) <id> = [await] (<ns>.<fn>(<expr>*, {…}?) | <id>).<method>(<expr>*, {…}?)*   // chained modeling — the default idiom
         | (const|let) <id> = [await] <localFn>(<expr>*, { <k>:<v>, … }?)
         | <id> = [await] <localFn>(<expr>*, {…}?)          // re-assignment
         | const { <k1>: <id1>, … } = [await] <localFn>(<expr>*, {…}?)
         | [await] <localFn>(<expr>*, {…}?)                  // side-effect call
         | return { shape: <id>, name?, color?, … }
         | return [ { shape: <id>, … }, … ]
         | if (<expr>) { <stmt>* } [else { <stmt>* }]          // top-level if = read-only block node (kind=condition)
function = function <name>(<param>, …) { <body> }             // body: if/else + flat statements
```

- `<ns>` 是 `cad` 或 `mech` 这类导入的命名空间。位置实参是完整表达式（§2.4）：字面量（`cad.box(10, 20, 30)`）、已声明变量、成员访问（`cad.hem(p0.solid, …)`）、嵌套命名空间调用、运行时表达式均可。末尾的纯对象是选项槽 —— 只承载 op 选项，保留声明永远不在这里（§5.1）。多个对象实参按位置传递时**全部保留 —— 不覆盖、不合并**。
- 裸重赋值就是对已声明变量的普通 JS 赋值；"修改这个模型"在代码里就长这样。
- **本机函数调用**的 callee 是脚本自身函数集的裸标识符（`<localFn>`）。位置实参绑定前 `M` 个形参，末尾选项对象的键按名绑定剩余形参 —— 完整 ABI 契约见 §6.2。函数体内不得调用另一个本机函数（v1）。
- **链式语句**是默认建模惯用法：`let f = cad.box(20, 20, 20).fillet({ edges: '|Z', radius: 2 })`、草图链 `let f = cad.beginSketch('XY').rect(60, 40).extrude(10)`、赋值成员调用 `let part1 = part0.hole({ … })` 在两个后端上都原样执行。可链的方法面就是 faijs 提供的那些 —— Shape 方法面（`fillet` / `chamfer` / `cut` / `join` / `intersect` / `hole` / `pocket` / `shell`）、草图 builder、外观/meta/PMI 方法；未知方法运行期报错，与 JS 一致。语句位链**不发任何警告**；其元数据零登记，需要逐步特征节点的 UI 宿主调用 `expandChains(code)`（env-agnostic 面）得到「一调用一行」形态，其语句正常登记。
- **函数体**可含 `if`／`else` 与平铺语句（循环族 / `switch` / 异常族 / 跳转族在任意 AST 位置被拒）、局部 `let` / `const` / `var`、条件表达式、嵌套函数，以及任意 `return` 值（Shape / CompoundShape / 数组 / 对象 / 标量）。安全红线依旧适用：函数体内的 `eval` / `new` / 动态 `import()` / `import` / `export` / `class` / `with` 同样被拒。

### 2.4 表达式

| 形式 | 结果 |
|---|---|
| 字面量（数字 / 字符串 / 布尔 / null） | `JsonValue` |
| 参数名，或简写 `{ size }` | `ParamRefIR { $param }` —— 执行时才解析，永不折叠 |
| 已声明的变量名 | `VarRefIR { $ref }` |
| 成员访问链（`p0.solid`） | **`ExprIR { $expr }`** —— 运行时求值；链上走到的标识符计入 refs |
| 数组 / 对象（递归） | `JsonValue[]` / `Record<string, ArgIR>` |
| 嵌套的 `<ns>.<fn>(…)` 调用 | `CallRefIR { $call }` —— 只读查询，不消费任何东西 |
| 参数与字面量上的二元 / 模板 / 三元 / 展开 | 折叠为字面量；语句被标记 `hasComputedArgs: true` |
| **引用语句变量的表达式**（`n > 10 ? 20 : 10`、`[w, h, r * 2 + 1]`） | **`ExprIR { $expr }`** —— 原文保留，经箭头包装由 JS 引擎运行时求值；语句被标记 `hasComputedArgs: true` |

`ExprIR` 是白名单表达式文法 —— `Literal` / `Identifier` / `Unary` / `Binary` / `Logical` / `Conditional` / `Array` / `MemberExpression`（仅对象链）/ `CallExpression`，经箭头包装运行时求值；它的值不限于 JSON：标识符可以引用 Shape 变量，求值结果原样传给 op（`cad.hem(p0.solid, …)` 正是经此到达钣金 API）。纯参数 / 字面量表达式仍然折叠 —— 运行时形态只在折叠失败（引用了语句变量）时接管。显式红线保留：表达式内的 `new`、`await`、命名空间根调用与非白名单调用在 parse 期被拒（`E_VALUE`），不是静默接受。箭头函数**可以**以 `expr-ref` 形态出现在参数值中，但须满足纯数据箭头规则（表达式体或受控块体、`!async`、标识符或简单解构形参、仅白名单同步纯调用且全局根名未被遮蔽）；违约报 `E_VALUE`，HOF 回调内调用已注册命名空间优先报 `E_CONTROL_FLOW`。

折叠后的语句在 IR 里只留下字面量，因此宿主的编辑面必须把它降级为只读：把值写回去会抹掉原始表达式。`hasComputedArgs` 同样为 `ExprIR` 参数给宿主降级提示。

### 2.5 位置实参

位置实参是一等公民：每个实参位都接受上表全部表达式形态，且可任意混排 —— `cad.box(10, 20, 30)`（字面量）、`cad.union(part0, part1)`（变量引用）、`cad.hem(p0.solid, { kFactor: 0.44 })`（成员访问 + 选项）、`cad.box(w * 2, h, d)`（可折叠表达式）。末位纯对象是选项槽（IR 上表现为 `args` 投影）；非末位的对象实参原样保留。

**被调方没有声明的键是错误，不是无事发生。** 静默忽略未知键，正是「一个错字变成一个能跑错的模型」的来源：`{ kind: 'polar' }` 被读成「根本没有阵列」，于是只出一个实例而不是六个，而且没有任何抱怨。所以已声明的参数对象是**闭集**：未声明的键报 `E_ARGS_UNKNOWN_KEY` 并列出合法键，且 `check` 期就报，错字不必等到执行才暴露。局部函数调用一直是这个规矩（`E_ARG`，§6.2），现在 op 参数也一并覆盖。

**同一个概念有多种拼法，就在一处归一。** 有些参数字汇在真实世界里确实分裂（同一个意思，这篇教程写 `mode`，下一篇写 `kind`），语言吸收这个差异，而不是让每个作者去猜：别名只在一张表里声明，运行时、静态检查、`check` 期计数三处共读。`pattern` 的模式标签（`mode` / `kind` / `type`）就是范例 —— 同一个值写两遍放行，两个不同的值报 `E_ARGS_CONFLICT`，取值不认识依旧报错并给出合法集合。这是**语言层**的宽容，不是某个 op 的特例：第二个需要别名的 op 扩展同一张表，而不是另造一套机制。

### 2.6 标识符

本项目产出的标识符（codegen 的变量名与参数名、固定词汇 `cad`、函数名、参数名）不得是 JavaScript（含严格模式与模块保留字）、Python 3、C11 或 Java 的保留字。AI 与手写代码可以用任意合法的 JS 标识符。

### 2.7 内置全局

有一组裸标识符**不需要任何 `import`** —— 它们在脚本作用域之外解析，直接书写即为预期用法（`cad.box(Math.max(w, 20), 1, 1)`、`cad.box(10 * INCH, 1, 1)`）。名单固定，其中两组在求值方式上不同：

| 分组 | 名字 | 求值语义 |
|---|---|---|
| 单位常量 | `MM` `CM` `METER` `MICRON` `INCH` `FOOT` `YARD` `DEGREE` `RADIAN` `GRAM` `KILOGRAM` `SECOND` | 静态折叠为其基准单位数值（`10 * INCH` → `254`）；折叠值绝不回写源码。它们是保留名：脚本既不能声明也不能赋值（`SEC_RESERVED_ASSIGN`）。 |
| JS 语言全局 | `Math` `Number` `String` `Boolean` `Array` `Object` `JSON` `Date` `Map` `Set` `Promise` `Symbol` `RegExp` `Error` `Infinity` `NaN` `undefined` `parseInt` `parseFloat` `isNaN` `isFinite` `console` | 原文保留，由运行时从 `globalThis` 解析；两个执行后端（VM 与解释器）一致。脚本里同名声明会遮蔽该全局。 |

权威名单在 `lang/security-scanner.ts`（`S4_SAFE_GLOBALS`，`isSafeGlobalIdent()` 是唯一判定入口），并经 `@faicad/faijs/script-globals` 子路径在运行时对外暴露 —— 编辑器据此提供补全与实时校验，无需读 faijs 源码。不在该名单且脚本未声明的名字会被拒：静态门禁报 `SEC_FREE_IDENT`，提取期报 `E_REFERENCE`。

---

## 3. 语句模型 ↔ `StatementSummary` 映射

`StatementSummary` 的字段级契约属于 [`docs/api-contract.zh.md`](api-contract.zh.md)；本节负责文本 ↔ 摘要的映射。

### 3.1 映射规则

| 文本（扁平格式） | IR |
|---|---|
| `const size = 20` | 参数语句：`params += { name:'size', default:20 }`；引用形式是 `ParamRefIR { $param:'size' }`，编译为 `ctx.size = 20` |
| `let part0 = cad.box(size, size, size)` | `{ id:'s2', callee:'box', positional:[{$param:'size'},{$param:'size'},{$param:'size'}], outputs:['part0'] }` —— 参数引用保留在 `positional` |
| `let part1 = cad.drill(part0, { diameter:5 })` | `{ callee:'drill', positional:[{$ref:'part0'},{diameter:5}], args:{diameter:5}, outputs:['part1'] }` —— 尾随对象既是末位位置实参，也是 `args` 投影 |
| 嵌在参数里的 `cad.faceCenter(part0)` | `args.at = CallRefIR { $call:{ callee:'faceCenter', … } }` —— 语义由库解释；引擎并不知道 `faceCenter` |
| `const { front: part1, back: part2 } = cad.split(part0)` | `{ callee:'split', positional:[{$ref:'part0'}], outputs:['part1','part2'], outputKeys:['front','back'] }` |
| `let part2 = cad.union(part0, part1)` | `{ callee:'union', positional:[{$ref:'part0'},{$ref:'part1'}], outputs:['part2'] }` —— `union` / `subtract` / `intersect` 是三个独立的函数 |
| `let p1 = cad.box(10, 20, 30)` | `{ callee:'box', positional:[10,20,30], outputs:['p1'] }` —— 字面量留在 `positional` |
| `let h = cad.hem(p0.solid, { kFactor:0.44 })` | `{ callee:'hem', positional:[{$expr:…}, {kFactor:0.44}], outputs:['h'] }` —— 成员访问成为 `ExprIR` |
| `let g = cad.group({ members: [part0, part1] })` | `{ callee:'group', positional:[{members:[{$ref:'part0'},{$ref:'part1'}]}], args:{ members:[{$ref:'part0'},{$ref:'part1'}] }, outputs:['g'] }` —— 成员来自通用的 `VarRefIR` 扫描 |
| `asm1.add_constraint({ type:'face_mate' })` | `{ callee:'add_constraint', receiver:'asm1', positional:[{type:'face_mate'}], args:{type:'face_mate'}, outputs:[] }` |
| `let part3 = mech.makeHeadstock({ length:120 })` | `{ namespace:'mech', callee:'makeHeadstock', outputs:['part3'] }` —— 命名空间取自 import 说明符 |
| `let f = cad.box(10, 20, 30).fillet(1)` | **整条没有映射行** —— 语句位链零登记且不发任何警告；需要逐步节点的 UI 宿主先展开（`expandChains`，env-agnostic 面）再逐条映射展开产物 |
| `return [{ shape: part0 }, { shape: part2 }]` | `terminalShapes = [{ id:'part0' }, { id:'part2' }]` |

### 3.2 摘要是文本的投影

方向只有一个：文本 → `analyzeCode` → `StatementSummary`（单向投影，供宿主展示与编排，见 §6.1）；`formatCodeLine` 是宿主编辑器把纯数据（`HostArg` 面）重打回文本的工具（`buildCode` / 行重排共用），不是文本的来源。打印规则是机械的：已声明的名字裸重赋值（`part0 = …`），未声明的则声明（`let part0 = …`），解构渲染为 `const { front: a, back: b } = ns.callee(…)`，数字最多六位小数且不保留尾随零。

---

## 4. 生成侧的命名

### 4.1 `derivePartName` —— 一律新名

| 规则 | 条件 | 结果 |
|---|---|---|
| R0 | `outputCount === 0` | 没有名字（成员调用或空调用） |
| 唯一规则 | 其余所有情况 | 每个输出分到一个新的 `partN` |
| R4 | `inputCount > 1 && outputCount > 1 && inputCount === outputCount` | 拒绝：`Shape[]` 批量操作不是语言特性 |

入参只带语法事实 —— `inputCount`、`outputCount` 和代码文本，由词法扫描（`/\bpart(\d+)\b/g`）取下一个空闲序号；不解析、不查函数元数据。命名与被调函数是否保留入参无关：两种情况下都分配新名，保留由 `keep` 表达（§5）。

### 4.2 parser 不命名

parser 只做语法分析：把词法名字抄进 `positional`（`VarRefIR`）/ `outputs` / `receiver` / `$ref`，并检查被引用的变量已声明。它既不分配也不改写名字，因此 UI 生成的 `partN` 与 AI 写的 `asm1` 都会原样保留。

---

## 5. `keep` 与终端判定

### 5.1 声明保留

保留声明说的是"这个变量永不被消费"，让它留在 canvas 上。它**永远独立成句** —— 脚本作者写 `<var>.keep()` / `<var>.keepHidden()` / `<var>.hide()` —— 或在库函数体里声明一次；脚本级语句覆盖库内默认。

```js
let part0 = cad.box(20, 20, 20)
let part1 = cad.copy(part0)     // copy's body keeps part0
let part2 = cad.drill(part0, { diameter: 8 })   // drill consumes part0 …
part0.keep()                    // … unless the script says otherwise (own line, after the consumer)
part1.keepHidden()              // kept, but not rendered on canvas
part2.hide()                    // consumed as usual, and not rendered on canvas
```

```js
export function group(params) {
  keep(...params.members)
  return compound(params.members)
}
```

keep 语句**不接受任何实参**，且 receiver 必须是已声明变量：`part0.keep(x)` 是 `E_STATEMENT`，`cad.keep(part0)` 是 `E_STATEMENT`（应声明在变量上，不要走命名空间），链式写法 `cad.extrude(f, 10).keep()` 是 `E_STATEMENT`（要落到变量上、独立成句），未声明的 `part0.keep()` 是 `E_REFERENCE`。同一条拒绝也覆盖旧的参数位形态 —— 任意参数对象里出现 `keep` / `keepHidden` / `hide` 键即在提取期抛 `E_STATEMENT`，`cad.assembly({ …, members: [p], keep: [p] })` 因此不再通过（装配成员由库自己保留）。

三个动词设的是两个独立的位 —— *保留*（永不被消费）与 *隐藏*（不上画布）—— **最后一句声明在两个位上都胜出**：

| 动词 | 保留 | 隐藏 | 含义 |
|---|---|---|---|
| `keep()` | 是 | 否 | 免疫消费，画在 canvas 上 |
| `keepHidden()` | 是 | 是 | 免疫消费，但不上画布 |
| `hide()` | **否** | 是 | 哪都不画，但消费照旧 —— `hide()` 是显示决定，不是保留决定 |

所以 `part0.hide()` 之后再来一句 `part0.keep()` 会让 `part0` 重新可见；而 `part0.keep()` 之后再来 `part0.hide()` 会**撤销保护**，`part0` 回到被读取它的语句消费的状态。

### 5.2 效果

| 脚本 | 终端 |
|---|---|
| `let part0 = cad.box(…)` | `part0` |
| `let part0 = cad.box(…)` 然后 `let part1 = cad.drill(part0, …)` | `part1` —— drill 消费了 `part0` |
| `let part1 = cad.copy(part0)` | `part0`、`part1` —— 函数体保留了源 |
| `const { front: part1, back: part2 } = cad.split(part0)` | `part1`、`part2` |
| `let g = cad.group({ members: [part0, part1] })` | `part0`、`part1`、`g` |
| `let a = cad.assembly({ members: [part0] })` 然后 `a.do_assemble()` | `part0`、`a` —— 裸成员调用不消费任何东西（R2）；赋值形态的成员调用仅在产出几何值时消费其 receiver（`let part1 = part0.hole({ … })`） |
| `let c = cad.bboxCenter(part0)` | `part0`、`c` —— 所有输出都是非几何，因此什么都不消费 |
| `cad.projectView(part0, 'front')` | `part0` —— 无赋值裸调用永不消费，自赋值与只读一视同仁 |
| `cad.fai_drill(part0, …)` | `part0` —— 钻孔结果写回 `part0`（规则 2），`part0` 仍是终端 |
| `let p1 = cad.drill(part0, …)` 之后 `part0.keep()` | `part0`、`p1` —— 语句保护 `part0`，与写在什么位置无关 |
| `part0.keepHidden()` | `part0` 带 `hidden: true` —— 不在 canvas 上，`--include-hidden` 仍可导出 |
| `part0.hide()` | 消费关系不变 —— `hidden: true`，但不带保护（见 §5.1） |
| `let w = cad.outerWire(f)` | `w` **与** `f` —— 线框是非体积，读 `f` 不消费任何东西（R6），两者都带 `hiddenSource: 'implicit'`（R7） |

这张表背后的判定链 —— 先保留，再"无赋值裸调用永不消费"（规则 1），再"变量本身非体积"（R6），最后默认消费 —— 以及叶子终端算法，属于 [`docs/api-contract.zh.md`](api-contract.zh.md)。

### 5.3 隐式隐藏

非体积几何永不被消费（R6），所以喂进拉伸的草图或线框会一直活着 —— 但没人愿意在实体上叠画那根源线。R7 因此把它标记为**隐式隐藏**：体积型语句读取某个非体积变量时，该变量连同它整条非体积派生链（**双向**，祖先与后代）都被打上 `hidden`，并且一旦遇到带显式声明的变量（`keep()` / `keepHidden()` / `hide()`）就停下。显式声明永远优先，隐式隐藏绝不会覆盖它。

隐式隐藏只存在于本次运行的输出元数据里（`hiddenSource: 'implicit'`），**永不**写进 `.faijs` 源码：脚本不会被改写。

---

## 6. 执行与增量执行

### 6.1 流水线

```
.faijs text
  → acorn parse (security gate, zero function knowledge) → execution units
    (per top-level statement: mechanical text transform — ctx hoisting + await)
  → backend dispatch: vm backend (new Function; web / Node)
                    | interpreter backend (AST walk; mini-program / strict CSP)
  → shared persistent ctx, units run in source order
  → collectResult: outputs / terminals / compounds / brepSolids / topology
```

单元文本变换是机械、语义保持的（非 IR 编译），共享 `ctx` 是唯一持久状态。vm backend 是 core 中唯一允许 `new Function` 的位置（SDF 编译是另一处豁免）；受限环境（微信小程序、严格 CSP）走解释器后端，直接在保留的 acorn AST 上执行——无 `new Function`、无 `eval`、无动态 `import()`，两个后端必须保持可观察语义一致。

### 6.2 统一 ABI

库函数签名就是源码里写的样子 —— 没有隐式注入，没有尾随的上下文参数。编译发射四种形式：

```
assignment:      ctx.<out> = await ns.<ns>.<callee>(<pos1>, …, <posM>, { …options })
destructuring:   const { <keys> } = await ns.<ns>.<callee>(…); ctx.<out_i> = <key_i>
member call:     await ctx.<receiver>.<callee>({ …args })
no assignment:   await ns.<ns>.<callee>(…)
```

`no assignment` 形态是**双语义**（P25 规则 2）：只读结果放行不写回；几何结果在运行时守卫（两侧都是几何）下写回第一个 shape 位置实参（成员调用写回其 receiver）。裸调用永不消费输入（规则 1），写回行被登记以保证 producer 锚定精确。

每个位置实参按其 IR 形态发射：`$param` 与 `$ref` 编译成 `ctx.<name>`，嵌套的 `$call` 编译成 `await ns.<ns>.<callee>(…)`，`ExprIR` 编译为箭头包装 `((<names>) => <text>)(<args>)`，外罩模块内联的 `__FaiExprEvalError` 标记类（求值失败变成所属语句的 `E_EXPR`，绝不以裸异常穿透到无关代码）。尾随选项对象原样发射 —— 没有可剥离的东西，因为 `keep` / `keepHidden` / `hide` 键在提取期就被拒了。参数声明本身也是语句（`ctx.size = 20`），所以改一个参数会像其它依赖一样级联。

keep 语句**什么都不发射**：`part0.keep()` 编译成 `/* keep directive */`，一个空语句。它是语言层读取的编译期声明，不是 `Shape` 上的方法（`Shape` 是纯数据接口）—— 照常发射会得到 `__ctx.part0.keep is not a function`。

**本机函数 ABI**（§2.3）：脚本定义的 `function <name>(<p1>, …, <pk>)` 在编译期被包装为 `async function <name>(__ctx, __ns, <p1>, …, <pk>)` —— 用户的形参表原样保留在两个注入的引擎参数之后。调用 `myFn(a1..aM, { key1: v1, … })` 按「位置 + 按名」契约绑定：

```
positional inputs  a1..aM  →  p1..pM        (M ≤ k, more → E_ARG)
args object keys   key_i   →  p_{M+1}..p_k  (by name; unknown key / collision → E_ARG)
unbound parameters          →  undefined    (JS semantics, no error)
emission:  await localFns.<name>(ctx, ns, <p1>, …, <pM>, <v_{M+1}>, …, <vk>)
```

包装体为 `cad` 与每个顶层 import 绑定注入 `const <binding> = __ns.<binding>`，然后原样嵌入用户函数体。函数体内不得调用另一个本机函数（v1，D10）；函数的几何保持不透明 —— 其内部的 `cad.*` 调用产生几何与 BREP 句柄，但永不进入顶层 DAG、也不在顶层登记保留（脚本级 keep 语句才是脚本的通道，§5），函数返回时释放瞬态 OCCT 句柄，只保留返回值可达的句柄（函数 BREP 域）。

### 6.3 增量执行（三个入口）

| API | 行为 |
|---|---|
| `execute(code)` | 全量：加载模块，然后执行每条语句 |
| `append(code, newIds)` | 只执行新语句 —— 前缀已在常驻 ctx 里 |
| `update(code)` | `plan()` 算出失效集 → `reconcileCtx` → 按拓扑序从该集重算；无失效时零执行 |

三个入口都接收代码文本（引擎内部解析文本为 IR 再执行）。`plan()` 是内容寻址的，不是 id diff。`statementKey` 由带命名空间的被调函数名、整个 `positional` 槽 JSON、以及每个依赖的 `outputContentKey` 组成；参数语句用 `param|JSON(value)`；本机函数调用用 `local.<callee>#<bodyHash>` —— 编辑函数体使所有调用它的语句 key 变化、下游重算，未改动的函数体零重算。因此保留与可见性零成本：keep 语句压根不是语句（无摘要、无输出、无 key），切换它不重算任何几何。语句失效的条件是某个依赖失效，或自身的 key 变了。

### 6.4 `check()`

`CadRuntime.check(code)` 是无几何副作用的干跑：对文本做一次提取，其 `ParseError` 带阶段标签（`parse` / `symbol` / `reference` / `security` / `dimension`）与行号 —— acorn 闸门与语句形状（`parse`，含全部 keep 语句规则：`part0.keep(x)`、`cad.keep(part0)`、以及参数对象里的任何 `keep` 键，都是 `E_STATEMENT`）；`cad` 调用查符号表、带命名空间的调用查已注册的库（`symbol`）；每个入参与显式终端必须更早定义（`reference`）；安全扫描器；字面量实参的单位／量纲合法性（`dimension`）。值域不在这里检查：每个库函数自行校验入参并带上下文抛错，经 `ExecutionResult.failedAt` 暴露。

### 6.5 错误与健壮性契约

- 公开 op 的每个预期业务失败都在 `ExecutionResult.failedAt` 中携带稳定的 `E_*` 错误码、op 名称与非空 `hint`；调用方按错误码分支，不断言整句文案。
- `src/api/**` 与 `src/brep/**` 不允许裸 `throw new Error`（`scripts/quality-budgets.json` 强制 `bareThrowNewError = 0`）。
- 解析与几何入口有 fuzz 测试（AST／参数 `fast-check` 套件）以及子进程 wasm trap 金丝雀；大规模面缝合会在前置保护处以 `E_MESH_STITCH_LIMIT` 拒绝，不会挂死。
- 角度约定：`.faijs` 角度默认单位是弧度；度数必须用函数形式 `DEGREE(x)` 声明（废弃的 `* DEGREE` 后缀写法不在文档与生成代码中出现）。

---

## 7. AI 与 UI 的交织

### 7.1 AI 提交全文

1. 模型最擅长产出完整可运行的代码，最不擅长产出可靠的结构化补丁。
2. 增量识别属于引擎 —— 一个确定性算法 —— 而不是模型。
3. "把尺寸翻倍"在全文视角下就是"保留那一行，把 `size` 的值改掉"。

AI 契约：读当前完整的 `.faijs` 文本，返回完整的新文本 —— 除非要求删除，否则保留每一条已有语句；已有行只改值或被调函数名；新语句追加在末尾；绝不重排或重命名已有变量，绝不写 `export default` 或 `return`。`if`／`else` 可以写在顶层或**函数体内**，顶层语句可以调用含 `if` 的本机函数；循环类需求用 comprehension（`map` / `filter` / `flatMap`）或平铺语句表达（齿轮、阵列等），其余控制流构造一律不可用。条件表达式可以出现在任何参数值里。

### 7.2 宿主侧的对齐

引擎的增量是内容寻址的（§6.3）；把一条语句判定为新增、修改还是删除，是宿主的职责 —— 在调用 `append` 或 `update` 之前先对齐身份（`StmtId` / `PartName`）。

| 对比 | 类别 |
|---|---|
| 身份相同，被调函数与参数相同 | UNCHANGED |
| 身份相同，被调函数相同，参数不同 | PARAM 变更 |
| 身份相同，被调函数不同 | STRUCT 变更 |
| 只出现在新脚本里 | ADD → `append` |
| 只出现在旧脚本里 | DELETE → 作废它及其下游的缓存 |

对齐不看行号，所以把 `part0` 改名成 `p0` 会被读成"删掉 part0、新增 p0"，并打断所有下游的 `positional: [{$ref:'part0'}]`。被删语句的输出若仍被引用，就是孤儿：拒绝这次提交。

### 7.3 场景

| 场景 | 全文里的变化 | 引擎动作 |
|---|---|---|
| 把方块尺寸翻倍 | 改已有 box 行的 `size` | 重算该语句并级联 |
| 把零件加高 | 追加一行 `extrude` | `append`：只执行新语句 |
| 把钻孔改成刻字 | 改那一行的被调函数 | 从该语句起重放 |
| 人工给某个面滚花 | UI 追加一行 `knurl` | `append` |
| 切开后再布尔两个零件 | 追加 split、一根柱子和 union | `append`；跨零件引用命中 ctx |

---

## 8. 端到端示例

```js
// 0. UI creates a block
let part0 = cad.box(20, 20, 20)
// 1. UI drills a hole at the top-face center (part0 consumed)
let part1 = part0.hole({ at: cad.faceCenter(part0), radius: 2.5 })
// 2. AI makes it taller
let part2 = cad.extrude(part1, { length: 3 })
// 3. AI doubles the size: set size to 40 on the box line (a PARAM change)
// 4. UI splits (part2 consumed)
const { front: part3, back: part4 } = cad.split(part2, { normal: [0, 0, 1], offset: 0, cutMode: 'plane' })
// 5. AI adds a post and unions (part3, part5 consumed)
let part5 = cad.cylinder({ radius: 5, height: 40 })
let part6 = part3.join(part5)
// 6. UI assembles part4 — members are retained by the assembly's own body, no keep key needed
let asm1 = cad.assembly({ name: 'A', members: [part4], constraints: [] })
asm1.do_assemble()
```

第 6 步之后的终端是 `part4`（被装配体保留）、`part6`、`asm1`；其余都被消费了。第 1、2、4、5、6 步只执行新语句；第 3 步重算 box 行并级联；未触及的前缀留在 ctx 里。

---

## 9. 相邻通道与非目标

- **整模块 TypeScript**（2026-09-23 删除）：faqts/faits 整模块 `.ts` 执行通道已删除。脚本只能是 `.faijs`；库代码是 TS，由 `tsc` 在构建时编译为 JS——运行时不做类型剥离。历史记录见 `docs/api-contract.md` §10.5。
- **非目标**：`if`／`else` 之外的控制流、`Shape[]` 批量操作、以及对已发布 Shape 的原地修改。
