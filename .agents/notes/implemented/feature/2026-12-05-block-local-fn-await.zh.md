# Agent Note: 顶层块语句内的本机函数调用注入 await（hoistBlockText）

Status: implemented

[English](2026-12-05-block-local-fn-await.md) | 中文

## Problem

`hoistBlockText` 的自由标识符替换把顶层块文本内的本机函数名提升
（`add(` → `__ctx.add(`）却不注入 `await`，于是块内每次对顶层函数的调用
都得到未决 Promise：赋值位把 Promise 泄漏进 ctx（下游算术被污染成
字符串/NaN），裸语句调用静默丢弃，嵌套调用则层层放大。解释器后端原生
await 一切调用（`interp/eval-expr.ts` 的 `evalCall` → `await fn.apply`），
vm 是唯一缺陷后端。`check()` 对顶层块只读记录（metadata-extractor 的
`CONTROL_FLOW_TYPES`），两侧接受面本就敞开——本变更只修 vm 的执行语义，
不动接受面。

## Decision

在 `hoistBlockText` 的声明 LHS 改写（①）与自由引用提升（②）之间新增一个
调用位替换：对**声明在本块之前**的本机函数名——变换时刻的 `this.fnParams`
键（该映射在变换循环里按源码序填充）——减去块内自身声明（既有 acorn 走查
顺带收集的新 `blockDeclared` 集）与命名空间名，把 `add(` 改写为
`await __ctx.add(`。双前缀与双 await 修正沿用命名空间调用（③）的既有处理：
`__ctx.__ctx.` 归一，显式 await 的调用走 `await await __ctx.` →
`await __ctx.`。遮蔽排除保证块内 `const add = ...` 调用的是块内自己的值，
不是顶层函数。

块单元在 `return (async () => { ... })()` 内执行
（`exec-backends/vm-backend.ts`），注入的顶层 await 合法。块文本内的嵌套
函数体获得同样的注入（与 ③ 一致）：嵌套 sync 箭头调用本机函数从此在块
单元编译时响亮失败（SyntaxError → `failedAt`），而不是静默捕获 Promise
——静默形态正是本变更要消灭的缺陷。
`test/cad-runtime/block-local-fn-await.test.ts` 钉住：值语义、vm/解释器
一致性、显式 await 去重、嵌套调用、裸语句调用、F1 保护字符串区间、遮蔽
排除、嵌套箭头响亮失败边界、`check()` 一致。

## Alternatives considered

- **AST 感知注入、跳过嵌套函数体（`collectFnAwaitEdits` 式）。** 本变更
  拒绝：它会让嵌套箭头保留静默 Promise 行为（静默即错），而文本级替换与
  块文本的既有机制（③ 命名空间调用）一致并响亮失败。作用域精确的块变换
  仍是 `hoistBlockText` 整体的 v2 路径，不是关掉本缺陷的前置条件。
- **Promise 容忍的消费方（教赋值/调用方解包）。** 拒绝：调用点 await 是
  其它一切调用位早已确立的契约（`emitCall`、`collectFnAwaitEdits`）；
  下游容忍 Promise 只是把缺陷搬来搬去，不是消除。
- **让 interp 也泄漏 Promise（对称破坏）。** 拒绝：interp 的原生 await
  才是正确基线；是 vm 对齐它，不是反向。

## Consequences

- `for (const x of xs) { total = add(total, x) }`、裸语句调用、显式
  await 调用、实参位嵌套调用，在 vm 后端从此产出值，与解释器一致。
- 块内本机函数调用在两后端都按裸 JS 语义传实参（位置形参）——末尾对象
  按名解包（`emitLocalCallArgs`）只属于顶层语句调用，本 note 不改变。
- 顶层块内嵌套 sync 函数体调用顶层函数，从此在该块单元失败（响亮）而非
  捕获 Promise（静默）。与块内命名空间调用（③）的既有行为一致；check 侧
  对这类块仍只读放行，该异形在 check 宽方向上的接受面分叉与 ns 调用一样
  维持原状。
- 仅为绕开 Promise 泄漏而把块内 helper 调用预提升成顶层临时绑定的下游
  发射器，在用上携带本变更的 faijs 发行版后可删掉该 workaround；在那
  之前其提升形态仍然合法（严格落在既有接受面内）。
