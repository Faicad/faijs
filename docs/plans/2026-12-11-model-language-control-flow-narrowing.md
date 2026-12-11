# 2026-12-11 模型语言控制流收窄：只保留 if

## 0. 状态与裁决

- 状态：**已裁决，立即实施**（仓库所有者 2026-12-11 会话裁决："除了 if，其他循环、try
  之类的语法全部删除不支持"）。
- 性质：模型语言（`.fai.js`）语法面**收窄**，破坏性变更；与 security policy 无关
  （`'off'` 档同样拒绝）——这是语言面变更，不是安全策略。
- 关联既有决策：
  - R-7（自由 JS 块内死循环卡死宿主，v2 计划用 Worker 终止）：本提案以**删除语法**的方式
    收口，R-7 不再需要 Worker 方案。
  - R8 / T1 / A-6（只读块节点 + 顶层块整块执行）：块种类从"任意控制流"收窄为
    `if` / 裸块；块执行机制保留。
  - §6.3 / D8（整轮执行超时 `executionTimeoutMs`）：deadline 的单元间检查在删除循环后
    覆盖全部可达执行路径。

## 1. 背景与动机

现状三层缺口（2026-12-11 代码实锚）：

1. **check 侧只告警不拒绝**：`for(;;)` / `while(true)` / `do...while(true)` 三形态仅发
   `SEC_LIMIT` warning（security-scanner.ts:563-614），不阻断执行；for-of / for-in 无任何
   界检查；有界大循环（`i < 1e9`）不告警。
2. **执行侧零迭代上限**：`MAX_CLOSURE_DEPTH=200` 只管闭包递归深度；interp 的 ForOf 直接
   `[...iterable]` 展开逐项执行（exec-stmt.ts:134-150），循环体无计数器插桩。
3. **超时侧管不到块内**：deadline 只在单元之间检查（direct-executor.ts:779/796），顶层块
   是一整个 unit——块内原生（vm `new Function` 编译）死循环永不返回，宿主主线程冻结。
   代码注释自认："自由 JS 块内部的单条死循环不在单元间插桩范围内 → 仍会卡死
   （R-7：v2 用 Worker 终止块内执行）"（direct-executor.ts:762-764）。

结论：**循环语法在模型语言里无法被安全执行**——静态检查不封口、运行期无上限、超时
管不到块内。补齐需要三层护栏（常量界静态证明 + 迭代计数插桩 + Worker 终止），实现与
维护成本高于收益；数组生成已有 comprehension（`map`/`filter`/`flatMap`）覆盖，固定迭代
可展开为平铺语句。删除语法本身。

## 2. 决策

模型语言语法面收窄为：

- **保留**：
  - `if` / `else`（顶层 = R8 只读块节点整块执行；函数体内 = 普通语句）。
  - 表达式层控制：三元、`&&` / `||` 短路、comprehension 箭头（`map` / `filter` /
    `flatMap` 等数组方法）。
  - `var` / `let` / `const`、`return`、函数定义与调用、`keep` 语句等既有面。
- **删除（全 AST 位置拒绝：顶层、函数体、箭头块体）**：
  - 循环族：`for` / `for-in` / `for-of` / `while` / `do-while`。
  - 分支族：`switch`。
  - 异常族：`try` / `catch` / `finally` / `throw`。
  - 跳转族：`labeled` / `break` / `continue`。
- 拒绝是**无条件的**：check / execute / append / 模块 import 四入口全部生效，与
  security policy 档位无关。

## 3. 实施设计

### 3.1 唯一咽喉点：extractMetadata 解析后无条件扫描

所有入口都过 `extractMetadata`（runtime.ts:1386 / 1514 / 2904 / 3113、
module-registry.ts:232）。在主解析成功后做一次**全 AST 递归扫描**（覆盖顶层、函数体、
箭头块体），命中禁用节点类型即抛 `ParseError(E_CONTROL_FLOW)`，行号经 `userLineOf`
归一到用户编辑器行号。错误消息按构造分类、可自纠：

- 循环族 → "use array comprehensions (map/filter/flatMap) or unrolled statements"；
- `switch` → "use if/else chains"；
- `try`/`throw` → "errors surface through failedAt; remove try/catch"。

### 3.2 安全扫描器清理

- S5 无界循环 warning 分支删除（security-scanner.ts:563-614 的三处
  `warnings.push`）——语言面已在 3.1 拒绝，告警成为死码且误导（暗示循环可用）。
- `SecurityScanResult.warnings` 字段保留（API 兼容），注释更新。
- S2_SYNTAX 表**不加**禁用类型：加表会让 strict/balanced 档在 A1（早于 3.1 的扫描）以
  `E_SECURITY` 面拒绝、`off` 档走 3.1 的 `E_CONTROL_FLOW`——同一构造两个错误面，破坏
  "语言面变更与 policy 无关"的语义。语言门禁只有 3.1 一处。

### 3.3 执行器与 interp 裁剪（死码清理）

- `transformTopNode`（direct-executor.ts:1357-1372）：For/ForIn/ForOf/While/DoWhile/
  Switch/Try/Labeled case 删除（3.1 之后不可达）；If/BlockStatement 保留走
  `transformBlock`；default 分支保留（兜底未知节点）。
- `hoistBlockText`（direct-executor.ts:1489-1495）：⓪ for-of/in 头部声明改写删除。
- `collectFnReferences`（direct-executor.ts:1765-1793）：For/ForIn/ForOf/Labeled/
  Break/Continue case 删除（落 default 泛化遍历）。
- interp `exec-stmt.ts`：While/DoWhile/For/ForIn/ForOf/Switch/Try/Throw/Labeled/
  Break/Continue case 改为 `unsupported`；`BreakSignal` / `ContinueSignal` / `execLabeled`
  删除，signals.ts 只留 `ReturnSignal`（+ `isControlSignal` 收窄）。
- `interp-backend.ts` runUnit switch：同步收窄（For/ForIn/ForOf/While/DoWhile/Switch/
  Try/Throw/Labeled case 删除）。
- `blockKind`（metadata-extractor.ts:2029-2044）：'loop' / 'switch' 分支删除；
  `BlockEntry.kind` 联合类型收窄为 `'condition' | 'other'`。
- R-7 注释（direct-executor.ts:762-764）更新为"已收口：循环语法已删除（2026-12-11
  控制流收窄），块内不存在不可返回单元"。

### 3.4 R-7 收口论证

删除循环后，deadline 的单元间检查覆盖全部可达执行：`if` 块是有限直线上跑；函数调用受
递归上限（interp `MAX_CLOSURE_DEPTH`）或原生栈深度（vm 栈溢出自然抛错）约束；不存在
"进入后永不返回"的单元。R-7 的 Worker 终止方案不再需要。

遗留接受面（不在本提案范围）：表达式级资源消耗（巨型 comprehension 链、超大数组字面量）
仍可耗内存/CPU——这是资源限额问题（宿主可用 `executionTimeoutMs` + 内存预算管），
与语句语法无关。

### 3.5 文档

- `docs/api-contract.md` / `api-contract.zh.md`：
  - 顶层禁止清单从 "control flow (if/for/while/do/switch/try)" 改为"除 `if` 外全部
    控制流（for/while/do-while/for-in/for-of/switch/try/throw/labeled/break/continue），
    全 AST 位置拒绝（2026-12-11 收窄）"。
  - "control flow inside a function body (if/for/while/switch/try/throw/break/continue/
    labeled, plus var)" 改为 "only `if` inside a function body (2026-12-11 narrowing);
    loops/switch/try/jump statements are rejected everywhere"。
  - `makeGear` 示例（函数体 for 循环）改为 comprehension 形态。

## 4. 兼容性（破坏性变更）

- 含循环 / `switch` / `try` 的既有模型在 check / execute 即失败（`E_CONTROL_FLOW`，
  消息可自纠）。全仓自体资产审计（2026-12-11）：52 个 `.fai.js` 文件（demo examples、
  fixtures、e2e）**零命中**禁用构造——自家库与示例不受影响。
- 迁移路径：数组生成 → comprehension（既有语法面）；固定迭代 → 展开为平铺语句；
  `switch` → `if/else` 链；`try` → 去除（错误经 `failedAt` 面上）。
- 宿主 timeline：不再出现 `kind='loop'` / `'switch'` 块节点（不可能产生）。
- 表达式层（Array 方法、箭头函数）不受影响。

## 5. 测试与验收

- 新增钉测试（lang 层）：每个禁用构造在**顶层 / 函数体 / 箭头块体**三位置 →
  `E_CONTROL_FLOW`；`if` 三位置照常通过。
- 差分套件更新：exec-backend-differential 删 19-41 号 switch/try/for-in/labeled/
  do-while/continue case；exec-backend-diff 删循环块 case；block-local-fn-await 改用
  `if` 块作载体；direct-executor 函数体 for 测试改写。
- 既有 `if` 块执行测试保留（回归基线）。
- 验收：`npm run typecheck` 绿；`npm run lint` 绿；packages/core 全量 vitest 绿。

## 6. 否决的备选路线

**常量界静态证明 + 迭代计数插桩 + Worker 终止**（保留循环的三层护栏方案）：否决。
理由：三层各自都是非平凡实现（静态求值器、interp/vm 双后端插桩、Worker 生命周期），
且保留循环对既有使用面增益有限（comprehension 已覆盖数组生成、固定迭代可展开）；
死循环风险一旦漏过任何一层即卡死宿主主线程，是最高严重级故障。删除语法的实现面
（一个 AST 扫描 + 死码清理）与风险面（零运行期残留）全面优于护栏方案。

## 7. 实施记录

2026-12-11 实施（本提交）：

- **§3.1 咽喉点**：`lang/metadata-extractor.ts` 新增 `assertNoBannedControlFlow`——主解析
  成功后、分类前做全 AST 递归扫描（顶层／函数体／箭头块体），命中
  `BANNED_CONTROL_FLOW`（11 类）即抛 `ParseError(E_CONTROL_FLOW)`，行号经 `userLineOf`
  归一；错误消息按族自纠（循环族 → comprehension/展开；switch → if/else 链；try/throw
  → failedAt）。无条件：与 security policy 档位无关。`BANNED_CONTROL_FLOW` 表导出
  （executor 复用，无循环依赖）。
- **§3.2 扫描器**：`security-scanner.ts` 删 For/While/DoWhile 三处无界循环
  `warnings.push`（walk 逻辑保留）；S5 结构上限（源长/顶层语句数/节点数/深度硬违规）
  保留；`warnings` 字段保留为 API 兼容恒空。S2_SYNTAX 表未动（单错误面决策）。
- **§3.3 执行器/interp**：`direct-executor.ts` transformTopNode/hoistBlockText/
  collectFnReferences 三处裁剪 + transformTopNode default 分支加
  `BANNED_CONTROL_FLOW` 防御复检（DirectExecutor 直用时 vm/interp 同拒，防御性——
  extractMetadata 之后理论上不可达）；`interp/exec-stmt.ts`/`signals.ts`/
  `exec-backends/interp-backend.ts` 收窄（signals 只留 ReturnSignal）。
- **`blockKind`**：'loop'/'switch' 分支删除；`BlockEntry.kind` 收窄
  `'condition' | 'other'`。
- **determinism-scanner / live-shapes 审计不动**：前者是独立分析器（循环 taint-walk
  case 无害），后者 blockConsumes 是词法匹配与 kind 无关。
- **文档**：`api-contract.md`/`api-contract.zh.md` §5 禁止清单／允许清单／函数体段／
  makeGear 示例（if + 平铺形态）改写；§execution guard 的 `while(true)` 陈述与
  §13.5 兼容性陈述同步更新（循环已删，护栏兜资源型长跑）。
- **测试**：`metadata-extractor.test.ts` 新增「控制流收窄」矩阵（9 构造 ×
  顶层/函数体/箭头体三位置 → E_CONTROL_FLOW；break/continue 因 acorn 在循环外直接
  解析报错单列）；`security-scanner.test.ts` S-26 改断言 `warnings` 恒空；
  `exec-backend-diff`/`exec-backend-differential`（19/20/21/23/32/40/41 号 case 改
  `kind:'reject'`）／`block-local-fn-await`／`direct-executor`／`multi-stmt-per-line`／
  `update-incremental`／`function-execute`／`multi-runtime` 全部模型代码去循环化
  （`if (true)` 载体／数组字面量＋`slice` ABI／不存在的 op 抛错等价载体）。
  smlib 数值断言测试（`smlib-split-by-plane`/`engine-switch-smlib`）原用模型侧
  `throw` 断言体积，改为 TS 侧 `measureVolumeProps` 直接量测 outputs（句柄属各自
  引擎，切换注册前先量测）。
- **验收**：`npm run typecheck` 绿；`npm run lint` 绿；packages/core 全量 vitest
  5820 passed / 18 failed——18 个失败为**预先存在**（HEAD 基线 stash 对比实证：
  export-stl-brep 1、inline-input-selectors 1、sweep-kernel-behavior K6b 1、
  ellipse-extrude-regression 4、phase0-kernel-probes 1、step-export 2、
  occt-gtrsf-tessellation-gotcha 8），与本任务无关，失败集逐文件核对一致。
  `verify-md-wrap` 绿。
