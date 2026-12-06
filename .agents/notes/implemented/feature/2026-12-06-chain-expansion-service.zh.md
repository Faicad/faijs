# Agent Note: 链式语句展开服务（expandChains）与 check() 链式 warning

Status: implemented

[English](2026-12-06-chain-expansion-service.md) | 中文

## Problem

AI 生成的 faijs 模型天然使用链式语句（`let box = cad.box(10).fillet(1)`）。两个执行后端与 `check()` 都接受它们，但一条链式语句把 N 个建模步骤坍缩成一条语句：语句级元数据只记录一个条目，中间环节不可见，按语句寻址特征、按（语句，参数路径）回填参数的宿主无法展示或编辑中间步骤。宿主因此需要一种确定性的、语言层面的方式把链展开成逐环节语句——同时不改变语言接受什么、执行什么。

## Decision

链式语句保持完全接受：执行面与 check 接受面零改动，`check()` 只新增一条 warning（`chained statement (line N): metadata invisible; UI hosts should expandChains`）让宿主知道展开可用。展开本身是 `packages/core/src/lang/expand-chains.ts` 新增的纯文本服务，从 env-agnostic 面导出：`expandChains(code, opts?)` 返回 `{ code, expanded, steps }`，另有 `findStatementChains(code)` 返回持有语句位链的 1 起始行号数组。

展开规则：acorn 解析（`sourceType: 'module'`，locations）；语句位链逐环节拆分——中间环节绑定到新 temp `__c<N>`（冲突递增逃逸），最终结果绑回原变量名，这在语义上等价，因为链式求值序下原变量的值就是链尾结果；裸链尾保持丢弃语义；分号保留。同一源码行持有多个语句时按一行一语句拆分；承载注释或空行的间隙保留，纯空白间隙丢弃。展开器的产物纪律是一行一次调用、每行至多一个 `;`——这是展开器的内部纪律，不是语言规则。展开幂等：对自身产物重跑返回 `expanded: false` 且代码逐字节相同。透传边界原样返回输入：语法错误、表达式位链、computed member 调用、多 declarator 声明、函数体内的链。`packages/core/test/lang/expand-chains.test.ts` 钉住变换规则、产物纪律、幂等性、透传边界，以及 vm 与解释器双后端的展开等价性（class mock 使结构相等只比较自有字段）。

## Alternatives considered

- **在 `check()`/execute 内自动展开。** 否决：静默改写作者输入破坏 check/execute 保真契约；展开是宿主侧动作，由宿主显式调用。
- **逐环节元数据登记（亚语句粒度 naming）。** 否决：naming 层深水区改动；展开以零运行时改动的纯文本变换达到同一宿主效果。
- **同名再绑定形态（`box = box.fillet(1)`）。** 否决：顶层再赋值可执行，但给宿主与工具引入重绑定复杂度；temp 加绑回更简单且求值序等价。
- **在语言层强制一行一语句。** 否决：语言不约束语句布局；只有展开器产物遵循该纪律，AI 可见面永远不提它。

## Consequences

- 宿主可在构建特征树前对 AI 生成代码调用 `expandChains`；每个展开环节成为独立语句、持有独立语句身份，按语句寻址与（语句，路径）参数回填由此覆盖中间步骤。
- `check()` 输出为语句位链新增 warnings 条目；此前被接受的代码执行结果不变——本 note 不附带任何接受面或执行面改动。
- `ExpandChainsOptions` 是保留占位（空接口），公开签名对未来的选项保持稳定。
- Shape 几何方法面与链式优先的 AI 可见面文档是后续工作；落地时各自携带自己的 note。
