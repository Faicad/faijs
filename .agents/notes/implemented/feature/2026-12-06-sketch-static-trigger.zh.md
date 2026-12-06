# Agent Note: 草图求解改为静态触发，草图链补齐四个终端

Status: implemented

[English](2026-12-06-sketch-static-trigger.md) | 中文

## 问题

每次 `cad.createSketch` 都会装载 planegcs —— 包括大多数根本没有用户约束的草图。于是求解器成了「画一个矩形」的硬前置，每个进程要付一次 wasm 加载，而且「求解器有没有归一化我的坐标」这个问题无法回答，因为不存在一条刻意**不**求解的路径。同一次评审还牵出三件事：链式 builder 只有一个终端（`.extrude()`），`.revolve()` / `.sweep()` / `.loft()` 只能拆成独立语句写；op 名 `sketch` 没有动词，和 `beginSketch` 并排看像个类型；写在角度槽里的弧度（`1.5708`）被按度读，只有一条泛泛的裸数字警告。

## 决定

1. **触发判据是用户约束，判一次、分叉一处。** 用户没写约束时 `solveModeOf(userConstraints)` 返回 `'as-authored'`（`shapes` 的隐式约束不算），否则 `'solve'`。分叉只在 `sketchFaces` 一处：`as-authored` 按作者坐标构面、从不装载求解器、报 `dof = -1`（含义是「没求解」），该状态不进诊断通道。`solveSketch` 在约束为空时短路返回 `{status:'as-authored', dof:-1}`。
2. **求解器注入是工厂 + 显式回写。** `sketchFaces` 收 `solverFactory`，解析出的 solver 必须写回转发给 `solveSketch` 的选项——不回写的话工厂白装载一次，求解仍然抛 `E_SKETCHC_NO_WASM`。
3. **`as-authored` 态下的 `external`：接受、忽略、并声明出来。** 判据是 `mode === 'as-authored' && external?.length > 0`，**刻意不用** `constraints.length === 0`：op 传进来的是隐式 + 用户合并集，`rect` 的合并集永远非空。声明走新增的并列通道 `setSketchWarningSink` + `SketchWarning{code:'sketch:external-unused'}`；`setSketchDiagnosticSink` 签名零改动，宿主不受影响。
4. **四个终端、一张表。** `extrude` / `revolve` / `sweep` / `loft` 各自注入同名 op 的同一可调用体（`createSketchBuilder(build, options, terminals)`）；builder 内部没有任何几何。`sk.revolve` 收**度**并换算，缺省轴是草图局部 X 轴过草图原点。wire 草图：面类终端报 `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`；`sweep` 接受闭合无孔 wire；带孔的 wire 草图报新增的 `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED`，而不是静默扫成实心管。
5. **改名只留一个别名。** `SKETCH_OP_NAME` 改为 `createSketch`；`cad.sketch` 在装配点登记为同一个函数对象，名字进 `SKETCH_OP_ALIASES`。`defineOp` 新增 `deprecated?: string` 供将来 op 级弃用。三个文档生成/校验器（`gen-skill-docs`、`gen-ops-api-inventory`、`verify-script-face-jsdoc`）按名字过滤别名；新增门禁断言 CLI `--emit` 的 stdout 含 `` ### `createSketch( `` 且既无旧标题也无 `cad.sketch`（两个内核各跑一遍）。门禁读 stdout 是因为生成器就写 stdout —— 本仓没有可扫的产物文件。
6. **角度数值启发式，只做静态。** 声明了 `dim: 'angle'` 的槽位上，静态可折叠的裸数字若第 3 位小数起有非零数字（`0 < |x| < 2π`）就判弧度：与 `Math.PI` 表达式一样静态包 `* RADIAN`，并同时报 `E_RADIAN_INFERRED`。优先级是显式单位 > `Math.PI` > 启发式 > 按度读。变量与其余不可折叠实参仍按度读，其 `E_DIM_BARE_NUMBER` 文案现在点明 `* RADIAN` 出路。`cad.revolve` 的 `angle` 保持弧度槽、不声明 `dim`，`6.283185…` 仍是 brepjs 语义。

## 备选方案

- **按合并后的约束集判触发。** 否决：`shapes` 展开必然带隐式约束，朴素 `rect` 还是会求解 —— 正是这次要消掉的情形。
- **把警告并入 `setSketchDiagnosticSink`。** 否决：宿主把 `status` 收窄到 `underconstrained` / `redundant`，union 会无谓地破坏宿主已有的 switch，而并列通道没有这个代价。
- **用 mesh checksum 对拍两条求解路径。** 否决：本仓没有 checksum 设施，且跨两条浮点路径比字节会把 1e-15 噪声变成失败。等价性 helper 拓扑精确比对（面数、三角数）、几何用 `|a-b| <= 1e-9*max(1,|a|,|b|)` —— 纯相对容差在 `bbox.z = 0` 处退化。
- **用 `defineOp` 元数据标记别名弃用。** 否决：别名与本体共享函数对象、共享元数据，只有**名字**能区分。
- **允许 `sk.revolve` 从闭合 wire 出体，或把 `revolve` 的 angle 声明成度槽。** 否决：`cad.revolve` 要 face；把它的 angle 声明成 `dim:'angle'` 会把既有的 `≥2π` 弧度字面量按度读，静默改掉用户已有的几何。

## 后果

- 零约束草图在没有求解器资产的主机上也能跑；`dof = -1` 现在有明确含义。
- `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` 与 `E_RADIAN_INFERRED` 是新错误码，按码分支的宿主需要知道它们。
- 命名：新代码写 `cad.createSketch`；`cad.sketch` 继续可用、不报弃用错误，生成的 API 参考里不会出现旧名。
- 验证：草图套件 318 例、lang 套件 449 例、新增的等价性/终端/别名/启发式测试、`doc-sync`、core typecheck、lint 与弃用名门禁全绿。
