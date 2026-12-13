# 元数据提取预扫描的误导性 ParseError：根因、设计与实施方案

> 写作日期：2026-12-13
> 基线：`main` @ `cce83e8e`（D 组 E1–E6 提交后，工作区干净）
> 对象：`packages/core/src/lang/metadata-extractor.ts` 的两段解析路径与错误报告
> 状态：**设计已定，尚未实施**。本文只定义方案与验收标准，动手前需确认。

## 0. 结论速览

| 项 | 内容 |
|---|---|
| 现象 | 扁平脚本只要头部含 `import` 且存在**任意**语法错误，报错一律变成 `'import' and 'export' may only appear at the top level (2:0)`，与真实根因无关；此外所有扁平形态的 `E_SYNTAX` 行号都比原文多 1（未减封装偏移） |
| 根因 | 顶部 import 预扫描（:1673）失败被静默吞掉（:1677）→ 放弃 import hoist（:1702/:1718）→ `import` 被包进箭头函数体 → acorn 在函数体内见到 import 记号即抛该文案；`E_SYNTAX` 抛出点（:1736）直接用 acorn 原始 loc，未减 `lineOffset` |
| 触发面 | 不仅是重复 `let`：顶层 `return`、`with`、八进制字面量、未闭合括号、重复参数名、重复标签、`delete` 裸标识符……凡是让"原文不是合法 ES module"的错误，在有头部 import 时全部伪装成同一条 import/export 报错（实测矩阵见 §1） |
| 方案 | ① 预扫描补 `allowReturnOutsideFunction: true`，让顶层 `return` 类脚本恢复预扫描成功（顺带修好「头部 import + 顶层 return」这个今天必然报错的组合）；② 预扫描失败时留存错误对象，主解析若报出 import/export 误导文案则改抛预扫描错误（原文坐标、真实文案）；③ `E_SYNTAX` 行号统一减 `lineOffset` |
| 不动 | 合法脚本全部走预扫描成功路径，行为零变化；容器形态（含 `export default`）不封装，零变化；`E_IMPORT` 连续性校验规则不变；check / execute / append / 模块 import 四入口语义不变 |
| 风险 | 低。核心改动约 25 行 + 测试；唯一需要论证的边界是「预扫描错误优先」不能误伤合法的顶层 `return` 脚本（§5.4 给出论证） |

## 1. 现象与复现矩阵

以下全部为 2026-12-13 在 `cce83e8e` 工作区用 `extractMetadata`（dist）实测，非推断。

对照三例（`import * as cad from '@faicad/faijs'` 开头）：

| 输入 | 结果 |
|---|---|
| 无 import + 重复 `let part1` | `SyntaxError: Identifier 'part1' has already been declared (4:4)`——文案准确，但原文重复在第 3 行，行号仍 +1 |
| **有 import** + 重复 `let part1` | `SyntaxError: 'import' and 'export' may only appear at the top level (2:0)`——完全误导 |
| 有 import + 合法 | OK，import 正确提到容器外 |

把「重复声明」换成其他语法错误，有 import 时结果不变（全部 `(2:0)` 同一条文案）：

| 触发器（原文第 1 行均为 import） | 无 import 时的主解析文案（准确） | 有 import 时（误导） |
|---|---|---|
| 顶层 `return p` | （主解析成功，脚本可用） | `'import' and 'export' may only appear… (2:0)` |
| `with ({}) {}` | `'with' in strict mode (2:0)` | 同上 |
| `let n = 0123` | `Invalid number (2:8)` | 同上 |
| `let n = (1 + 2` | `Unexpected token (3:0)` | 同上 |
| `a: a: 1`（重复标签） | — | 同上 |
| `function f(x, x) {}` | `Argument name clash (2:14)` | 同上 |
| `delete q` | — | 同上 |

容器形态（含 `export default`）不受影响：不封装，报错文案与行号都准确。

另有一条同源缺陷值得同时记录：**「头部 import + 顶层 `return`」今天是必然报错的**。顶层 `return` 是语言支持的终端声明机制（`parseReturnStatement`，:1495；:1945 在封装体语句循环里），但它的存在本身就让预扫描失败（模块里 `return` 非法），于是只要脚本带 import 就掉进上面的误导分支。也就是说这不是纯诊断问题，而是一个真实的功能缺口。

## 2. 根因

`extractMetadata` 对原文做两次 acorn 解析：

第一段是顶部 import 预扫描（:1673）：`acornParse(code, { ecmaVersion:'latest', sourceType:'module', locations:true, ranges:true })`，遍历 `body` 收集头部 `ImportDeclaration`，并做两条校验（import 必须从文件顶部连续成块，否则 `E_IMPORT`，:1682-1690）。这次解析套着静默 `catch {}`（:1677-1679），注释声称是为了容忍「原始文本非合法 module（如含 return）」。

第二段是主解析（:1727）：先按 :1699 `code.includes('export default') ? 0 : 1` 决定是否封装。非容器且预扫描拿到了 `importBlock` 时走 hoist 分支（:1702-1716），把 import 留在箭头函数之外；否则走兜底分支（:1718），把**包括 import 在内**的整段原文包进 `export default async (ns) => { … }`。

问题链条：任何语法错误 → 预扫描抛错被吞 → `importBlock=null` → 走兜底分支 → import 落在函数体内 → acorn 的 `parseStatement` 在 `!topLevel && !allowImportExportEverywhere` 时抛 `'import' and 'export' may only appear at the top level` → :1736 包装成 `ParseError(..., 'E_SYNTAX')`。**真实错误从未进入第二次解析的视野**，用户看到的是"import 被关进函数体"的次生现象。

行号问题是独立的一处：:1735-1736 取 `syntaxErr.loc.line` 原值直接抛出，而扁平封装会在原文之上加 1~2 行（`lineOffset` 变量正是为此存在的，其他路径都在用），所以所有扁平 `E_SYNTAX` 的行号系统性 +1。

一个关键的结构性事实：**预扫描成功 ⟺ 原文是合法 ES module**。因此失败路径只服务两类输入：(a) 顶层 `return` 这类 faijs 语法糖（封装后合法，属"应容忍"）；(b) 真正的语法错误（应如实报错）。当前实现把这两类混为一谈，是缺陷的总根源。

## 3. 设计目标与硬约束

目标：合法脚本零行为变化；错误诊断保真（真实文案 + 原文行号）；改动最小、可单测；不引入第二套 import 定位实现。

硬约束（来自既有架构与仓库惯例）：四入口（check / execute / append / 模块 import）共享这一咽喉点（:1739-1741 注释自述），任何改动不得改变合法输入的分类结果；`E_IMPORT` 的语义（import 必须顶部连续成块）不变；容器形态完全不封装、零变化；不重写解析器（两段解析骨架保留）。

## 4. 方案选型

候选一：**预扫描换用宽松词法头扫**（acorn `tokenizer`/`tokTypes` 公开导出），预扫描失败时仍强行找出 import 块并 hoist。否决：等于维护第二套 import 边界算术，与成功路径的偏移公式必须逐字对齐，任何漂移都会产生新的错位类 bug；而且它对"真语法错误"只是把 misleading 换成另一种不精确。

候选二：**预扫描失败即抛预扫描错误**。否决：会误杀顶层 `return` 类合法脚本——那正是 `catch` 被加入的原因，属于开倒车。

候选三（采用）：**分类处置**。预扫描补 `allowReturnOutsideFunction`，让"应容忍"类不再失败；剩余失败都是真语法错误，此时保留错误对象，在主解析失败后择优上报（§5）。它不需要新解析设施，只把已有的两个错误对象按优先级组合，且每类输入各得其所。

## 5. 实施方案

### 5.1 改动一：预扫描允许顶层 return

:1673 的选项对象增加 `allowReturnOutsideFunction: true`（acorn 官方选项，默认 false）。效果实测：`import … + let p = … + return p` 预扫描由抛 `'return' outside of function (3:0)` 变为解析成功，`importBlock` 正常取得，走 hoist 分支，「头部 import + 顶层 return」由必然报错变为正常工作。无 import 的 return 脚本行为不变（`seen` 为空，仍走兜底封装，主解析一样成功）。这一步同时是让 :1677 注释里的设计意图第一次真正成立。

### 5.2 改动二：预扫描错误留存 + 主解析择优上报

`catch` 里把错误存进 `prescanError`（含 `message` 与 `loc`，预扫描已开 `locations:true`）。主解析 catch 中：

```
const misleading = /'import' and 'export' may only appear at the top level/.test(String(syntaxErr.message))
if (prescanError && misleading) throw prescanAsE_SYNTAX(prescanError)
throw mainAsE_SYNTAX(syntaxErr, lineOffset)
```

`prescanAsE_SYNTAX` 直接沿用预扫描错误的 `message` 与 `loc.line`——那是原文坐标系里的第一个真实错误，天然不需要偏移换算。`mainAsE_SYNTAX` 即现状逻辑外加行号修正（§5.3）。

### 5.3 改动三：E_SYNTAX 行号减 lineOffset

:1736 改为 `Math.max(1, (syntaxErr.loc?.line ?? 1) - lineOffset)`。安全性论证：`lineOffset` 只来自封装头，而封装头覆盖的区间（prefix + importText）已被预扫描验证为合法 module，不可能包含语法错误；容器形态 `lineOffset=0` 不受影响；hoist 形态的错误只可能出现在 rest 区，其偏移恰为 `lineOffset`。故整体相减成立。副作用：个别既有测试若断言了旧的偏移行号，按「行号=原文行」口径更新即可（属修正，不是回归）。

### 5.4 边界论证：为什么不误伤顶层 return

改动一之后，顶层 `return` 脚本预扫描成功，`prescanError=null`，永远不进择优分支。只有"预扫描仍失败（真语法错误）且主解析报出 import/export 误导文案"才改抛预扫描错误。若预扫描失败而主解析报的是别的错（例如无 import 时的各种原生文案），保持主解析错误、仅享受行号修正。两条路径互斥条件清晰，无第三态。

### 5.5 可选增强（不在本期必做）

扁平代码里的命名 `export`（如 `export const partName = 'p'`）是既有设计明确判死的语法（`docs/analysis/2026-08-28-canvas-display-set-alternatives.md` §3.4 有实测表），但当前同样落到误导文案。可加一条前置检查：非容器且首个有效记号是 `export` 时，抛出明确的 `E_SYNTAX`（文案指向 §3.4）。这属于体验优化，不影响本方案成立。

## 6. 测试方案

新增用例放在 `packages/core/test/lang/metadata-extractor.test.ts`（已有「语法自由回归」小节风格可续），参数化覆盖 §1 矩阵：

| 用例 | 断言 |
|---|---|
| 有 import + 重复 let（原文第 4 行） | 抛 `E_SYNTAX`，message 含 `already been declared`，line = 4 |
| 有 import + `with` | message 为预扫描真实文案，line = 原文行 |
| 有 import + 八进制 / 未闭合 / 重复参数名 / `delete` | 同上，逐类断言 message 关键词与行号 |
| 有 import + 顶层 `return`（合法） | **不再抛错**，`terminalShapes` 正确识别（回归今天的功能缺口） |
| 无 import + 重复 let | 仍走主解析路径，文案/行号与今天一致（防误伤） |
| 容器 + 任意语法错误 | 文案/行号与今天一致（防误伤） |
| 合法脚本 + import（既有用例） | 全绿 |

同时在 `runtime-error-diagnostics.test.ts` 补一条端到端断言（execute 路径下同样拿到准确文案），并在 `canonical-pose-twist.test.ts:32-37` 的留档注释上更新为「已修复，见 <本文档>」，避免注释与实现脱节。

## 7. 影响面与风险

影响面限于错误路径：合法脚本（含顶层 return、含 import）逐字节同结果；容器零变化；`E_IMPORT` 不变。唯一的行为变化是三处：扁平语法错误的文案变准确、行号变准确、import+return 由报错变可用。风险点是既有测试对旧行号的断言（§5.3）与 `allowReturnOutsideFunction` 是否放宽了某些安全边界——后者只作用于预扫描这一次"只读发现"解析，主解析仍按严格 module 执行，禁用构造扫描（`assertNoBannedControlFlow`）与 security/determinism 扫描都在主解析之后，不受影响。

## 8. 实施步骤

第一步：在 `metadata-extractor.ts` 落地 §5 三处改动，`npm run build -w @faicad/faijs` 后跑 `node scripts/check-dist-sync.mjs`。第二步：补 §6 测试，`npx vitest run --root packages/core test/lang/metadata-extractor.test.ts test/cad-runtime/runtime-error-diagnostics.test.ts`。第三步：跑 lang 与 cad-runtime 相关全量，处理个别旧行号断言。第四步：`npx tsx scripts/verify-export-jsdoc.ts`（若新增导出符号需补 JSDoc）+ lefthook pre-commit + CLI 冒烟。第五步：提交（不含计划外文件），并更新 `canonical-pose-twist.test.ts` 的留档注释。

## 9. 遗留与范围外

命名 `export` 在扁平代码中的处置（§5.5）本期只做记录不做强制；其余导出/容器形态的历史问题不在本次范围。本方案不涉及 STEP 验收工具链（L1–L3）任何行为，两者在 D 组计划中独立推进。
