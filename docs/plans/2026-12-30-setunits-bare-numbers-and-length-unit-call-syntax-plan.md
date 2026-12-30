# cad.setUnits 裸数字合法化与长度单位调用语法实施计划

> 2026-12-30｜状态：方案（未实施，本文件不改代码）
> 范围：`@faicad/faijs` core 单位系统、静态量纲判定、脚本运行时全局、执行器、API 提示/JSDoc、文档、测试与迁移脚本。

---

## §1 原始需求（用户原话）

> 我希望两个修改：
> 1. 设置了cad.setUnits以后，对应的裸数字不应该警告。比如设置了长度的单位，则长度裸数字合法
> 2. 我希望改变长度的量纲语法，从 num * MM这种的，更改为 MM(num)。之前角度已经这么处理了。
> 请分析并写一份实施计划方案

---

## §2 现状分析与问题定义

### 2.1 需求 1：`cad.setUnits` 已声明维度的裸数字

已核实的现状（`packages/core/src/lang/metadata-extractor.ts`、`packages/core/src/lang/script-units.ts`）：

| 路径 | 现状 | 是否满足需求 |
|:--|:--|:--|
| 槽位里的裸数字（`cad.box(10, 20, 30)`） | `checkDim` 查到 `scriptUnits.length` 已声明后直接 `pushUnitWrap` 并 `return`，不进入 `bareNumberSites`；非基本单位会包上换算 | 已满足（`units-default-api.test.ts` 已有断言） |
| 槽位里的未知量纲表达式（`Math.*`、变量、函数返回） | `actualDim === null` 且该维度已声明时 `pushUnitWrap`，不告警 | 已满足 |
| 已声明长度的裸数字参与 `+` / `-`（如 `const a = MM(10); const b = a + 5`） | `checkOperatorDimSemantics` 规则 B 只对 `angle` 放行裸侧，长度仍报 `E_DIM_MISMATCH`（`"+" mixes a bare number with a length`） | **不满足**：即使 `cad.setUnits({ length: 'mm' })`，裸数字仍被当错误拒绝 |
| 已声明角度的 `Math.PI` 表达式 | 2026-12-26 口径：`setUnits({ angle: 'degree' })` 下含 `Math.PI` 的裸表达式会包 `DEGREE(...)` 并推一条聚合 `E_DIM_BARE_NUMBER` 警告 | **必须保留**：PI 明显是弧度，用户声明了角度默认单位时必须提醒（见 §4.1.1-4）；长度单位没有这个特例 |
| 未声明维度的裸数字 | 保持聚合为一条 `E_DIM_BARE_NUMBER` 警告，不阻断 | 保持现状 |

结论：需求 1 不是只改 `checkDim` 的槽位分支，而是把“维度已在 `cad.setUnits` 声明 ⇒ 该维度的裸数字合法且静默”补齐到**所有静态判定路径**（槽位、未知量纲表达式、算子 `+/-` 混合），并统一源码改写使用的单位拼写。

### 2.2 需求 2：长度量纲语法改为 `MM(x)` 等调用形式

角度已经完成的先例（`docs/plans/2026-12-18-angle-runtime-unit-call-plan.md`、`units.ts`）：

- `DEGREE` / `RADIAN` 在脚本运行时是可调用函数对象：`DEGREE(30)` 返回 `30 * π/180`，`valueOf()` 仍返回缩放因子，以兼容旧写法 `30 * DEGREE`（已标 `@deprecated` 仅兼容）。
- 静态层 `metadata-extractor.ts` 通过 `angleUnitCtorOf` 把 `DEGREE(x)` / `RADIAN(x)` 识别为 `angle` 量纲；`arrow-pure-calls.ts` 把 `DEGREE` / `RADIAN` 加入箭头纯调用白名单；`unit-wrap.ts` 对默认单位改写使用调用形式 `DEGREE(src)`。
- 但长度单位目前仍是纯数字常量（`SCRIPT_UNIT_CONSTANTS` 中 `MM: 1`、`INCH: 25.4` 等），脚本只能写 `10 * MM` / `2 * INCH`；静态层只认 `num * UNIT` 乘积，`MM(10)` 会被当成未知函数或 `E_REFERENCE`；`setUnits` 长度改写仍生成 `(src) * INCH`；错误提示、JSDoc、文档、codemod 全部写 `20 * MM`。

因此需求 2 需要同时改：运行时脚本全局、静态量纲与折叠/白名单、安全门禁、单位改写、执行器、提示/JSDoc/文档，以及下游脚本生成方的输出语法。旧的 `num * MM` 必须保留兼容（否则存量脚本、测试、夹具、外部宿主全部断裂），但不再是文档与生成物的标准写法。

---

## §3 范围与非目标

### 3.1 范围内

1. 长度单位调用构造函数：`MM(x)`、`CM(x)`、`METER(x)`、`MICRON(x)`、`INCH(x)`、`FOOT(x)`、`YARD(x)`。
2. `cad.setUnits` 已声明长度/角度维度后，裸数字在该维度的所有静态路径合法且不产生 `E_DIM_BARE_NUMBER`（角度 PI 特例见 §4.1）。
3. 旧写法 `x * MM` 等继续合法（`valueOf` 兼容，标 `@deprecated`），行为与几何完全不变。
4. 本仓内文档、JSDoc、错误提示、codemod、测试按新标准写法迁移；新增覆盖测试。

### 3.2 非目标

- 不改变基准单位：长度仍 mm、角度仍 radian、质量 g、时间 s。
- 不新增 `cad.setUnits` 可配置字段：仍只有 `length` / `angle`。
- 暂不把 `GRAM` / `KILOGRAM` / `SECOND` 改为调用语法（它们不是本次要求；设计上按同一张表可扩展，后续可单独补）。
- 不修改公开 TS 数值常量 `MM` / `CM` / `METER` / `MICRON` / `INCH` / `FOOT` / `YARD`（`packages/core/src/units.ts` 导出的这些 name 继续保持 `number`，供 TS 库代码使用；脚本运行时全局使用另一层可调用对象，覆盖在 `SCRIPT_UNIT_GLOBALS` 中，与角度现有模式一致）。
- 不修改历史 `docs/plans/` 文档；不修改 `docs/plans/` 下的已归档文件。
- 本仓外下游仓库（`@faicad/scene-kernel/feature-tree` 的 `formatCodeLine`/`fmtUnitNum`/`parseUnitLiteral`、`3d_editor` 宿主、faijs-freecad / step2faijs 转换器等）不在本仓改代码；本方案在 §7 列出需要同步的清单，因旧写法兼容，可后置发布。

---

## §4 目标设计

### 4.1 需求 1 设计：已声明维度的裸数字全部合法

#### 4.1.1 统一规则

对任一维度 `D`（当前 `D ∈ {length, angle}`），若脚本顶部 `cad.setUnits({ [D]: unit })` 已声明：

1. **槽位**：期望 `D` 的实参是裸数字（`bare`）或静态量纲未知（`null`）时：
   - 按声明的默认单位解释；
   - 若声明单位不是基准单位（`mm` / `radian`），通过源改写包成**调用形式** `UNIT(src)`（例如 `INCH(src)`、`DEGREE(src)`）；
   - 不推入 `bareNumberSites`，不产生 `E_DIM_BARE_NUMBER`。
2. **算子 `+` / `-`**：`bare ± dim` 或 `dim ± bare` 中，若该维度已声明默认单位，则裸侧按默认单位读（必要时同样源改写包 `UNIT(src)`），不再报规则 B 的 `E_DIM_MISMATCH`，也不告警。未声明该维度时保持现有规则 B 行为（角度仍按既有口径放行）。
3. **表达式已带显式量纲**（`MM(10)`、`10 * MM`、`DEGREE(30)`、`RADIAN(x)`）：永不再二次包裹、不告警；显式长度入长度槽、显式角度入角度槽均合法；跨维度仍报 `E_DIM_MISMATCH`。
4. **角度 `Math.PI` 特例（必须保留，用户 2026-12-30 明确确认）**：`PI` 明显是弧度；用户用 `setUnits({ angle: 'degree' })` 声明了角度默认单位时，裸 `Math.PI` 表达式落在角度上下文仍必须提醒——按默认角度（度）读并包 `DEGREE(...)`，同时推一条聚合 `E_DIM_BARE_NUMBER` 警告（保留 `RADIAN(Math.PI)` 写法提示）。该特例只属于角度；长度单位没有对应特例，声明长度单位后长度裸数字（包括 `Math.PI` 参与的长度表达式）不告警、按声明单位读。

#### 4.1.2 代码落点

| 文件/函数 | 改动 |
|:--|:--|
| `packages/core/src/lang/metadata-extractor.ts` `checkDim` | 已声明维度路径保持不告警；改写仍走 `pushUnitWrap`；确认数组/对象 `DimSpec` 递归也共享该行为（已有逐元素路径，补测试） |
| 同上 `checkOperatorDimSemantics` | 把仅对 `angle` 生效的 `acceptBareInAngleArithmetic` 泛化为 `acceptBareInDimArithmetic(bareNode, dim)`：查 `ctx.scriptUnits[dim]`，已声明则包默认单位并放行（不再报规则 B），未声明时 `angle` 保持现有放行逻辑、`length` 保持报错；角度 PI 告警按 §4.1.1-4 保留 |
| 同上 裸数字聚合警告 | 确认已声明维度不会进入 `allBareNumberSites`；更新提示文案示例 `20 * MM` → `MM(20)` |
| `packages/core/src/lang/unit-wrap.ts` `applyUnitWraps` | 改写模板由 `DEGREE(src)/RADIAN(src)` 特判扩展为：长度与角度单位统一 `UNIT(src)`（例如 `INCH(45)`、`DEGREE(30)`），质量/时间等非调用单位若未来出现再保留乘法分支 |
| `packages/core/src/lang/script-units.ts` | `UNIT_SCRIPT_CONSTANT` 保持单位名→脚本常量名；注释与文档更新为调用写法；`describeDefaultUnits` 逻辑不变 |

### 4.2 需求 2 设计：长度单位调用语法

#### 4.2.1 对外语法与语义

```js
const a = MM(10)          // 10 mm → 10
const b = INCH(2)         // 2 inch → 50.8 mm
const c = CM(3 + 2)       // 5 cm → 50 mm
const d = MM(10) + INCH(1) // 35.4 mm
const e = 10 * MM         // 兼容旧写法，仍等于 10 mm（@deprecated）
```

- 支持长度调用构造器：`MM`、`CM`、`METER`、`MICRON`、`INCH`、`FOOT`、`YARD`。
- 每个构造器是**可调用且带 `valueOf()` 的冻结函数对象**（与 `ScriptAngleUnit` 同构）：
  - `UNIT(x)` 校验 `x` 为有限 number（否则抛 `E_LENGTH_ARG` 或统一 `E_UNIT_ARG`，实现时二选一并写入错误表与测试），返回 `x * UNIT_SCALE[unitName]`（基准 mm 数值）；
  - `valueOf()` 返回该单位相对 mm 的缩放因子，保证旧写法 `10 * MM`、`x * INCH` 与 `UNIT(x)` 数值一致；
  - 仍可通过 `Math.*`、算术表达式自由参与计算（返回普通 number，无包装对象）。
- 旧写法 `num * MM` 保留为兼容写法（与 `45 * DEGREE` 同级别），**不产生新警告**、几何不变；JSDoc / 文档 / 错误提示 / 生成代码只写标准调用写法。
- 构造器入参静态约束：`UNIT(arg)` 中 `arg` 应是**无量纲**表达式（`bare` 或未知量纲放行）；若静态可判定 `arg` 已带具体量纲（如 `MM(10 * MM)`、`MM(DEGREE(30))`、`MM(MM(5))`），报 `E_DIM_MISMATCH`，提示改为 `MM(10)` 或直接使用已有长度值（避免二次换算）。运行时只校验有限 number（与 `DEGREE(x)` 一致）。

#### 4.2.2 `units.ts` 设计

| 现有 | 改动 |
|:--|:--|
| `SCRIPT_UNIT_CONSTANTS` / `SCRIPT_UNIT_NAMES` / `SCRIPT_UNIT_TO_NAME` | 保留为全部脚本单位名与单位名映射（`MM` 等仍存在）；`SCRIPT_UNIT_NAMES` 继续用于保留名/安全门禁 |
| 公开 TS 数值常量 `export const MM = 1` 等 | **保持为 number 不变**（TS 库开发者 API 零破坏） |
| 新增 `ScriptLengthUnit` 接口、`SCRIPT_LENGTH_UNITS: Record<'MM'\|'CM'\|'METER'\|'MICRON'\|'INCH'\|'FOOT'\|'YARD', ScriptLengthUnit>` | 用 `UNIT_SCALE` 单一事实源生成；校验有限 number；`valueOf()` 返回 scale；冻结 |
| `SCRIPT_UNIT_GLOBALS` | `{ ...SCRIPT_UNIT_CONSTANTS, ...SCRIPT_ANGLE_UNITS, ...SCRIPT_LENGTH_UNITS }`，长度名称被可调用对象覆盖；类型更新 |
| 可复用帮助函数（供静态层） | 例如 `scriptUnitCtorInfo(name)` / `isScriptUnitCtorName(name)` / `scriptUnitCtorScale(name)`，把“哪些名字可调用、对应单位、量纲、缩放因子”收敛到 `units.ts` 单表，避免 `metadata-extractor`、`arrow-pure-calls`、`security-scanner` 各自维护名单 |
| 公开导出 | 在 `units.ts` 导出 `SCRIPT_LENGTH_UNITS` / `ScriptLengthUnit`，并按现有角度模式同步 `env-agnostic.ts`、`index.ts`、`sdk.ts`；更新 `test-d/public-contracts.test-d.ts` 类型断言与 `strictness-public-entry.test.ts` 入口测试（若维持内部导出，则跳过公开入口改动，但需在计划评审时定稿） |

#### 4.2.3 静态层（`metadata-extractor.ts` 等）

1. **识别调用构造器**：把现有 `angleUnitCtorOf` 扩展为通用的单位构造器识别，例如 `unitCtorOf(node): { name, unitName, dim, scale } | null`；`inferDim` 的 `CallExpression` 分支：
   - `MM(...)` / `INCH(...)` 等 → 返回 `'length'`；
   - `DEGREE(...)` / `RADIAN(...)` → 保持 `'angle'`；
   - 同时校验构造器单参数量纲（见 §4.2.1 静态约束），可在 `checkOperatorDimSemantics` 整棵 AST 遍历中新增规则，保证 `const x = MM(10 * MM)` 等非槽位位置也报错。
2. **变量量纲环境**：`const a = MM(10)` 声明处（约 `metadata-extractor.ts:3122-3131`）当前只对 `angleUnitCtorOf` 等放行 `inferDim` 写 `dimEnv`；改为识别通用单位构造器，使后续 `cad.box(a, ...)`、`angle: a` 等判定生效。
3. **表达式白名单与参数解析**：
   - `arrow-pure-calls.ts` 的 `PURE_SYNC_GLOBAL_FNS` 加入 `MM, CM, METER, MICRON, INCH, FOOT, YARD`，保证 `x => MM(x)` 在箭头纯数据映射、VM 发射、`isExprWhitelistInner` 中不被拒/不被错误加 `await`；
   - `parseValueExpr` 的 `CallExpression` 走 `isExprWhitelistInner` → `expr-ref`，运行时求值（与 `DEGREE(x)` 现有路径一致，不强制静态折叠数值；`tryFoldConstExpr` 如需要折叠 `MM(10)` 常量，仅作为可选优化，不改变 `usedUnit` / `computed` 防回写语义）；
   - `collectExprIdentifiers` 已通过 `SCRIPT_UNIT_NAMES` / `isSafeGlobalIdent` 放行单位名，无需额外分支，但补 `MM(10)` 依赖收集测试。
4. **安全门禁 `security-scanner.ts`**：
   - `S4_SAFE_GLOBALS` / `RESERVED_UNIT_NAMES` 已包含长度单位名，保持；
   - `reservedUnitMessage` 的 usage 文案按“可调用单位名”判断：长度/角度输出 `Write 'MM(x)' directly` / `Write 'DEGREE(x)' directly`，不再提示 `... * MM`；
   - 保留名冲突错误码不变（`SEC_RESERVED_ASSIGN` 等）。
5. **错误提示与诊断文案**：
   - 裸数字聚合警告的示例 `20 * MM` → `MM(20)`；
   - 规则 D 文案中 `a * MM`、`INCH / MM` 示例改为 `MM(a)`、`INCH(1) / MM(1)`（或保留量纲比值写法但注明标准写法）；
   - `primitives.ts`、`modeling-methods.ts`、`pattern-object.ts`、`compound.ts` 等 JSDoc/`hint` 示例中的 `30 * MM` 全部改为 `MM(30)`；`api.d.ts` 生成物随后重跑 `npx tsx packages/core/scripts/gen-api-dts.ts`（若注释入生成物）。

#### 4.2.4 运行时与执行后端

- `cad-runtime/runtime.ts` 的 `globalThis` 注册循环已遍历 `SCRIPT_UNIT_GLOBALS`，新增 `SCRIPT_LENGTH_UNITS` 后两个后端（VM `new Function` 与 interpreter `env.ts`）自动拿到同一可调用对象；确认 `typeof`/`valueOf`/函数调用行为在两个后端一致。
- `cad-runtime/direct-executor.ts`：`isSafeGlobalIdent` 已覆盖长度单位名，检查调用发射分支不会给 `MM(10)` 加 `await`（`PURE_SYNC_GLOBAL_FUNCTIONS` 白名单同源），补两后端执行测试。
- `cad-runtime/interp/env.ts`：`S4_SAFE_GLOBALS` 查 `globalThis` 的路径无需改；补 `MM(10)` 求值测试。
- 源码改写后的文本由 `applyUnitWraps` 交给执行器重新 parse；`INCH(45)` 需在执行器白名单中作为合法表达式并被运行（与 `DEGREE(30)` 现状一致）。

#### 4.2.5 单位改写与脚本默认单位

- `unit-wrap.ts`：单位改写统一输出调用形式；对 `setUnits({ length: 'inch' })` 下裸数字 `45` 生成 `INCH(45)`，`setUnits({ angle: 'degree' })` 生成 `DEGREE(45)`。
- `script-units.ts` 注释与 `set-units.ts` JSDoc 更新示例：显式维度值写 `MM(2)`、`DEGREE(30)`，不再写 `2 * MM`。
- 现有兼容路径 `applyUnitWraps` 对 `RADIAN` 的旧输出（`RADIAN(src)`）保留；确保 `RADIAN` 仍是可调用对象。

#### 4.2.6 序列化 / 下游影响（本仓外，列为交付清单）

- `@faicad/scene-kernel/feature-tree`（原 `lang/codegen.ts` 已迁出本仓）：
  - `fmtUnitNum` / `formatUnitLiteral` 的输出从 `n * MM` 改为 `MM(n)`（按维度与显示单位决定单位构造器）；
  - `parseUnitLiteral` / `codeToArgs` 需能识别 `MM(...)` 调用形式并回读为参数/表达式；
  - 旧 `n * MM` 仍需可解析（兼容存量脚本）。
- 宿主 `3d_editor` / 录制器 / 特征树生成的 `.faijs` 文本切换为调用写法；`scripts/codemod-unit-literals.ts` 在本仓改为发射 `MM(expr)`；新增迁移脚本（可选）把仓库内 `.faijs` 夹具/测试中的 `expr * MM` 机械转为 `MM(expr)`，并保留 `--check`。
- faijs-freecad / step2faijs 等外部脚本生成方后续按同一标准输出；因旧写法兼容，可在本仓发版后按各自节奏迁移。
- `packages/tests/conformance/cases/ops/setUnits.faijs`、`packages/core/test/**`、`packages/tests/**` 中既有 `* MM` 断言：先保证兼容路径通过，再按迁移阶段逐步转成调用写法（涉及字符串比较的测试同步更新）。

---

## §5 实施步骤

### 步骤 1：core 单位对象与静态识别（需求 2 基础）

1. `units.ts`：新增 `ScriptLengthUnit`、`SCRIPT_LENGTH_UNITS`、单位构造器查询辅助表；`SCRIPT_UNIT_GLOBALS` 合并覆盖；保留公开数值常量不变。
2. `metadata-extractor.ts`：
   - 扩展单位构造器识别，`inferDim` 返回 `length`；
   - 常量声明处 `dimEnv` 记录 `const a = MM(10)`；
   - 新增 `UNIT(dimensionedArg)` 静态拒绝规则；
   - 更新警告/错误文案中的单位示例。
3. `arrow-pure-calls.ts`、`security-scanner.ts`、`direct-executor.ts`（如需）加入长度单位可调用白名单与文案。
4. `unit-wrap.ts`：默认单位改写统一输出 `UNIT(src)`。
5. `runtime.ts` 确认 `SCRIPT_UNIT_GLOBALS` 注册与两个执行后端调用路径。

### 步骤 2：完成需求 1 的运算符路径

1. `metadata-extractor.ts#checkOperatorDimSemantics`：泛化已声明默认单位的裸侧放行 + `pushUnitWrap`，保留未声明长度规则 B 报错行为；角度 PI 特例按 §4.1.1-4 保持。
2. 确认 `checkDim` 槽位/数组/结构化 `DimSpec` 对已声明维度均静默并正确包裹。
3. 更新 `set-units.ts` / `script-units.ts` JSDoc 契约说明。

### 步骤 3：测试与文档

1. 新增/更新测试（见 §6）。
2. 更新仓内 JSDoc、hints、`api.d.ts` 生成物（`npx tsx packages/core/scripts/gen-api-dts.ts`）。
3. 更新文档双语文档（`docs/api-contract.md` / `.zh.md`、`docs/op-index.md` / `.zh.md`、`docs/ops-api-inventory.md` / `.zh.md`、必要的 `docs/language-design` 与 `README` 示例），保持 `.i18n.yaml` 配对并跑 `npm run doc-sync`。
4. 更新 `scripts/codemod-unit-literals.ts` 发射新语法；视评审决定是否新增 `scripts/codemod-unit-call-syntax.ts` 并分批迁移测试/夹具。

### 步骤 4：验证与提交

1. 先跑新增定向测试，再跑受影响测试（`packages/core/test/lang/*`、`test/units.test.ts`、`test/angle-unit-guess.test.ts`、`test/strictness-public-entry.test.ts`、`test-d/public-contracts.test-d.ts`、相关 API 测试）。
2. 跑 `npm run typecheck`、`npm run lint`、`npm run doc-sync` 与必要静态门禁；**不通过跑全量 CI 来找 bug**；按项目流程最终提交（英文 conventional commit），不单独提交本计划文档。

---

## §6 测试方案（可重复测试）

### 6.1 需求 1：`cad.setUnits`

- `packages/core/test/lang/units-default-api.test.ts`
  - `cad.setUnits({ length: 'mm' })` + `cad.box(10, 20, 30)`：`errors=[]`、`warnings=[]`（保留并扩展）。
  - `cad.setUnits({ length: 'inch' })` + `const a = MM(10); const b = a + 5`：不报 `E_DIM_MISMATCH`、无警告，执行后几何尺寸分别 `10 mm` 与 `a+5 inch` 等价结果；检查 `unitWraps` 生成 `INCH(5)`。
  - 未声明 `length` 时 `const b = a + 5` 仍报 `E_DIM_MISMATCH`（防回退）。
  - 数组/对象 `DimSpec` 槽位下已声明长度裸数字无警告。
  - 角度 `setUnits({ angle: 'degree' })`：非 PI 裸数字静默；PI 表达式保留警告并包 `DEGREE`（现有 `dimension-warning-and-radian.test.ts`、`units-default-api.test.ts` 断言保留）；长度声明下含 `Math.PI` 的长度表达式无警告（长度没有 PI 特例）。
- `packages/core/test/lang/dimension-warning-and-radian.test.ts`、`var-dim-env.test.ts`、`operator-dim-semantics.test.ts`、`execute-op-dims.test.ts`：补已声明长度算子混合、未知量纲表达式包裹、执行/check 双路径断言。

### 6.2 需求 2：长度调用语法

- `packages/core/test/units.test.ts`：
  - `SCRIPT_LENGTH_UNITS.INCH(2) === 50.8`、`MM(10) === 10`、`CM(3+2) === 50`、`METER(1) === 1000`；`valueOf()` 与旧 `10 * MM` 数值等价；`MM(NaN)`、`MM('10')` 抛有限数错误。
- 新建/扩展 `packages/core/test/lang/unit-ctor-syntax.test.ts`：
  - 静态：`MM(10)` 无 `E_DIM_BARE_NUMBER`、无 `E_DIM_MISMATCH`；`MM(10) + MM(5)` 合法；`cad.box(MM(10), INCH(1), 20)` 只有 `20` 产生长度裸数字警告；`MM(10 * MM)` / `MM(DEGREE(30))` 报 `E_DIM_MISMATCH`；`const a = MM(10); cad.rotate(cad.box(a,a,a), a)` 报角度槽长度不匹配。
  - 运行时（`execBackend: 'vm'` 与 `'interp'` 各跑一遍）：`cad.box(MM(10), INCH(1), CM(2))` 与旧写法 `10 * MM, 1 * INCH, 2 * CM` 的 bbox/volume 一致；`const L = MM(10); cad.box(L, L, L)` 正确；`x => MM(x)` 箭头表达式可通过静态校验并执行。
  - 兼容：存量 `10 * MM` 无警告、几何不变（已有大量测试回归）。
  - 安全/保留名：`let MM = 3` 报保留名错误，文案提示 `MM(x)`；`MM(10)` 计入 `refs`/安全放行。
  - 默认单位改写：`cad.setUnits({ length: 'inch' })` + `cad.box(1, 2, 3)` 的 `unitWraps` 文本为 `INCH(1)` 等且执行几何为 `25.4/50.8/76.2`；`angle: 'degree'` 仍为 `DEGREE(...)`。
- 类型/入口测试：`packages/core/test-d/public-contracts.test-d.ts`（若导出 `SCRIPT_LENGTH_UNITS`）、`strictness-public-entry.test.ts`、`api-coverage` 对应导出测试；`packages/core/test/lang/script-globals.test.ts` 验证 `S4_SAFE_GLOBALS ⊇ SCRIPT_UNIT_NAMES` 不变。

### 6.3 文档与迁移

- `npm run doc-sync`；构建后跑相关 core 测试与 typecheck；若迁移测试文本则确保旧写法兼容用例仍保留至少一组。

---

## §7 风险、兼容性与边界

1. **旧脚本兼容**：保留 `num * UNIT` 经 `valueOf()` 的路径，所有现有脚本、测试、夹具不被迫改写；但 `typeof MM` 在脚本运行时从 `number` 变为 `function`（与 `DEGREE` 相同）。需检查脚本里是否存在 `typeof MM === 'number'`、把 `MM` 直接作非算术值/枚举传给 API 的用法（静态扫描测试/夹具）；若存在，提示改用 `MM(1)` 或 `1`。
2. **静态折叠/常量回写**：`MM(10)` 走 `expr-ref` 时 `computed` 标记必须置位，避免宿主把折叠/求值结果回写为裸数字丢失单位语义；与 `DEGREE(x)` 路径一致处理。
3. **二次换算**：静态拒绝 `UNIT(已有量纲)`，但变量经函数返回、`Math.*` 等不可知量纲仍可能被误用 `MM(x)`；文档明确 `UNIT(x)` 表示“以该单位书写的数值 x”，与 `DEGREE(x)` 语义一致。
4. **角度 PI 特例**：必须保留 2026-12-26 既有口径——`setUnits({ angle: 'degree' })` 下裸 `Math.PI` 表达式仍告警（按度读并包 `DEGREE`），不得因“已声明维度静默”而删除；长度维度无此特例，声明长度默认单位后长度裸数字一律静默合法。
5. **跨仓序列化**：`formatCodeLine`/`fmtUnitNum`/`parseUnitLiteral` 已不在本仓；本仓发版后下游需同步升级输出格式，旧格式解析兼容必须保留。计划评审通过后，按仓内代码先完成，再列出下游对接清单。
6. **测试卫生**：不新增 `.skip`；不改写历史计划文档；不手改版本号；提交信息用英文 conventional commits。