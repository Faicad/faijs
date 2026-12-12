# occt-wasm 5.24.1 BREP 回归 triage（sweep K6b + shell on chamfer/fillet）

Status: implemented

[English](2026-12-12-occt-5241-brep-regression-triage.md) | 中文

## 决策

两个 occt-wasm 5.24.1 内核回归经 triage 后在测试中归档。两者均无法在 faijs 侧修复——都是内核行为变化，需要上游解决。

## K6b：sweep rightCorner 不落位时产出非实体

**现象**：`sweepRaw` + `transitionMode: 'rightCorner'`（不带 `withContact`/`withCorrection`）产出非实体（开壳/退化形状）。`getVolume` 抛 `Bnd_Box is void`。

**5.6.0 行为**：产出合法实体，体积比 0.9569（poly4）/ 0.9425（poly16）。

**探针实测**：执行"成功"（无报错）但输出 W=no（非流形）、仅 6 面、无体积值。

**处理**：K6b 测试改为归档式断言（bare 路径期望错误，与 K6c 同风格）。placed 路径（`withContact + withCorrection`）仍正常，体积比值照常验证。

**附带修复**：`sweep-kernel-behavior.test.ts` 的 `measure()` 函数加了 try-catch 包裹几何查询，使非实体产出返回 `{ error }` 而非崩溃测试运行器。

## Shell on chamfer+fillet 叠加几何

**现象**：`shell(fillet(chamfer(box)))` 在任何 box 尺寸（20³/30³/50³）和任何 chamfer/fillet 参数下都报 "the solid is too thin for this depth"。

**5.6.0 行为**：20³ box + chamfer 1mm + fillet 2mm + shell 1mm 正常工作。

**探针实测**：无论 box 尺寸、chamfer 宽度、fillet 半径、shell 厚度如何调整，5.24.1 的 BRepOffset 都拒绝在 chamfer+fillet 叠加几何上做 shell。

**处理**：测试改为 `fillet(chamfer(fillet(box)))` —— 三层内联，每层在不同轴向边集上用选择器（|Z, |X, |Y）。保住了 F8 验证意图（命名/内联写法拓扑等价 + 选择器读 role 表），不触发 5.24.1 的 shell 回归。

## 开放问题

两者都是 occt-wasm 5.24.1 的内核回归，faijs 侧无法修复：
1. BRepOffsetAPI_MakePipeShell rightCorner 过渡在不落位截面下产出非实体
2. BRepOffset 拒绝在 chamfer+fillet 叠加几何上做 shell（无论参数）

应向 occt-wasm 上游提交 bug report。
