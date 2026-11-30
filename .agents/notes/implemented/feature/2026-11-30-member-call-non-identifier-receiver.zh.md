# Agent Note: 接受非裸名 receiver 的成员调用（emitCall 放宽 + check 对齐）

Status: implemented

[English](2026-11-30-member-call-non-identifier-receiver.md) | 中文

## Problem

receiver 不是裸标识符的成员调用——`Array.from(x).concat(y)`、`[a, b].concat(c)`、
`getCache().clear()`——在值位置能过 `check()`（extractMetadata），却被 vm 变换
管线的 `emitCall` 拒绝（`E_STATEMENT: expected <ns>.<op>(...) or local function
call`）。interpreter 后端的 `evalCall` 本就按任意 receiver 求值，vm 变换是唯一
拒绝点。结果是 check/execute 接受面分叉：脚本可以通过 dry-run 校验、却在执行时
挂掉。下游转译器（faijs-sand3d）被迫在发射层规避——把多段列表拼接 hoist 成
裸名 receiver 语句（`let __parts = a.concat(b)`），纯粹为了满足这条变换限制。

## Decision

三处对齐改动，让 check 与两个执行后端接受同一张面：

1. `emitCall`（direct-executor）新增分支：`MemberExpression` callee、property 为
   非计算 `Identifier`、object 非 `Identifier` 时，receiver 表达式经
   `transformArg` 递归发射（内部解析嵌套 ns 调用与 ctx 引用），再对求值结果调用
   方法：`await (<receiver>).<method>(<args>)`。这把 vm 变换拉平到 interpreter
   的既有语义。
2. `classifyExpression`（metadata-extractor）接受非裸名 receiver 的成员裸调用
   语句为 side-effect 语句（方法可能改写 receiver 内部状态，与已声明 receiver 的
   `part0.addNote(...)` 同类）。不产生 `StatementSummary`（receiver 非符号；与
   keep 声明同例）。receiver 与实参经 `collectExprIdentifiers` 引用预检（未知
   标识符仍抛 `E_REFERENCE`）。
3. `transformVariable` 的解构路径保留 `<ns>.<op>`/本机函数 gate：
   `const { a } = Array.from(x).concat(...)` 两侧都仍拒绝（"destructuring is
   only allowed for `<ns>.<op>(...)` or local function calls"），防止放宽后的
   `emitCall` 为一个没有产线会发射的奇异形态打开 execute 宽/check 严的洞。

写回不受影响：`writebackTarget` 对非裸名 receiver 返回 `undefined`（无候选），
interpreter 经共享的 `unit.writes` 镜像同一判定，双后端可观察行为保持一致。
`test/cad-runtime/member-call-receiver.test.ts` 钉住 let-RHS、op 实参、重赋值与
裸语句位置的 vm/interpreter 一致性，以及 `check()` 的一致；解构 gate 由既有测试
钉住。

## Alternatives considered

- **保留限制，让下游转译器永远 hoist。** 拒绝：hoist 只为满足这条变换而存在，
  它复杂化每一个想拼接列表段的发射器，而 interpreter 从来不需要它。该限制没有
  安全或血缘目的——安全扫描器已审查 receiver 表达式，被丢弃或显式赋值的结果
  不涉及血缘。
- **只放宽 executor，check 继续拒绝。** 拒绝：这会把分叉倒过来（execute 宽/
  check 严），对不经 `check` 直接 `execute` 的宿主（module-registry 直接执行被
  import 的模块）在相反方向重新引入陷阱。
- **在 `check()` 里跑完整 executor 变换来统一 check/execute。** 本次拒绝：那是
  整个接受面错配类（多声明符 `let`、`var` 等）的更广修法，但改变每个宿主的
  `check()` 延迟与错误面；它值得独立提案，而不是搭在一次定向放宽的车上。

## Consequences

- `let ys = Array.from(xs).concat([3])`、`let zs = [1].concat(ys)`、op 实参与
  重赋值位置，以及带调用/数组字面量 receiver 的裸 side-effect 语句，现在在两个
  后端都执行、且以同一接受面通过 `check()`。
- 计算成员调用（`x[k](...)`）与 `new`/函数表达式 callee 仍拒绝，不变。
- faijs-sand3d 在用上携带本改动的 faijs 版本后，可以删掉发射层的
  `hoistFlatConcat` 规避；在此之前它发射的裸名 receiver 形态仍然合法（严格落在
  既已接受的面内）。
- 更广的 check/execute 统一（check 内跑变换）仍为独立工作项；本 note 只消除
  接受面错配中的 receiver 形态一类。
