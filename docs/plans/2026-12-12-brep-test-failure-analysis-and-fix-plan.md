# BREP 测试失败分析与修复计划（occt-wasm 5.24.1 升级欠账 + brepkit 退役）

- 状态：方案（未实施）
- 日期：2026-12-12
- 关联提交：`75d658c`（typecheck + OSV 修复，已推送）；失败源头提交 `ca6fede`（12-09，occt-wasm 5.6.0→5.24.1）

## 0. 用户原话（本任务起点）

> 分析github上的ci为何失败，并修复

> 本项目新特性将不支持brepkit，请仔细判断这些测试的价值

> 那么你去把这些测试分析清楚

> 修复了吗？没修复请先写一份分析和修复计划文档。

## 1. 背景与现状

- 2026-12-10 起GitHub main 分支 CI 两个 workflow 失败：
  - **CI workflow**：typecheck 失败（`internal-alignment.test.ts` 类型错误）→ 已在 `75d658c` 修复；
  - **OSV Scan workflow**：lockfile 含 29 个漏洞 → 已在 `75d658c` 修复（本地 osv-scanner 2.7.1 复扫 0 findings，12-12 的运行已绿）。
- `75d658c` 推送后 CI 进入测试阶段，暴露 **10 个 BREP 测试失败**（6 个文件，本地 Windows 复跑同样失败，非 Linux 环境特有）。
- 失败批次与 brepkit2-wasm 版本无关（lockfile 中内核依赖自 `75d658c` 前后均未变化），而是 **`ca6fede`（12-09）将 occt-wasm 5.6.0 升级到 5.24.1 的未清偿成本**（该提交只更新了 `multi-engine-results.json` parity 基线，其余受影响测试未 triage；且该窗口内 CI 未运行，typecheck 红又把测试阶段挡在后面）。

## 2. 根因分析（已逐例验证）

### 2.1 组 A：brepkit 决策性失败（4 例）—— `test/brep/ellipse-extrude-regression.test.ts`

- **现象**：4 例全部在 `createSketch` 报 `makeEllipseEdge: brepkit has no analytic ellipse (engine retired)`。
- **根因链**（git 历史逐环确认）：
  1. `1b695bd`（11-16）建立 L1 椭圆契约面时，brepkit 适配器（`brepkitKernel.ts:1147-1166`）加入**显式 fail 桩**，注释明说该引擎已定死退役；
  2. `c7cacbf`（12-09，sketch Phase 3 / G1-7）把 `geometry2d/bridge/lift-on-plane.ts` 的椭圆轮廓改走 `kernel.makeEllipseEdge`——此前 brepkit 走其它构造路径，故 11-22 CI 全绿；
  3. 本地 `@faicad/brepkit2-wasm@2.131.0` 自 10-13 未变——**与内核版本无关**，是 faijs 侧决策性失败。
- **价值判断**：回归意图（`project.ts` 椭圆归一化，真实 weapp bug 2026-10-20）有价值且引擎无关；brepkit 硬绑（`brepEngineId: 'brepkit'`）已无意义。

### 2.2 组 B：颜色往返（3 例）—— `test/brep/export/step-export.test.ts` ×2 + `test/api/export-stl-brep.test.ts` ×1

- **现象**：期望 0.8 实得 0.6038；期望 0.5 实得 0.2140。
- **根因**（数值即证据）：`0.6038 = srgbToLinear(0.8)`、`0.2140 = srgbToLinear(0.5)`，精确命中。
  - `step.ts:87-89` 写入前做 sRGB→linear 预转换，其前提是"XCAF writer 导出时做 linear→sRGB 换回"；
  - occt-wasm 5.24.1 的 XCAF 读写两侧**都不再做 linear↔sRGB 自动转换**：文件里 COLOUR_RGB 直接是 linear 值，读回（`occtKernel.ts:369` `walkLabel` 透传 `info.color`）也是 linear 原值；
  - faijs 读侧从来没有 linear→sRGB 转换（全仓无 `linearToSrgb`），在 5.6.0 上靠内核自动转换"巧合地正确"。
- **性质**：内核行为变化 → 需 faijs 适配。这是用户可见回归（appearance 是 README 公开能力面），**不可降级**。

### 2.3 组 C：sweep K6b（1 例）—— `test/api/sweep-kernel-behavior.test.ts`

- **现象**：`getVolume: Bnd_Box is void`（`measure()` 里 `api.getVolume` 抛出）。
- **探针实测**（`.diag-tmp/` 内 CLI 逐位复现）：steps=4 与 steps=16 均执行"成功"，但输出**缺 V= 值、W=no（非流形）、仅 6 面**；对照 shell 探针（V=1844.00/W=ok）。
- **结论**：5.24.1 的 pipe/sweep 在 rightCorner 过渡下**静默产出非实体**（开壳/退化形状），5.6.0 上是体积 ≈ 0.9569×AREA×ARC_LEN 的合法实体。**本轮最严重的内核回归候选**。

### 2.4 组 D：三层内联 shell（1 例）—— `test/api/inline-input-selectors.test.ts`

- **现象**：`shell(fillet(chamfer(box)))` 厚 1mm 报 "the solid is too thin for this depth"。
- **探针实测**：`shell(box)`通过（V=1844）、`shell(chamfer(box))`通过（V=1810）、仅 `shell(fillet(chamfer(box)))` 失败——失败特定于 **chamfer 1mm + fillet 2mm 叠加后的偏置**。5.24.1 的 BRepOffset 对薄区域更严格。
- **价值**：守护 F8（命名/内联写法拓扑等价、选择器读得到 role 表），意图必须保留。

### 2.5 组 E：历史族基线（1 例）—— `test/brep/engine/phase0-kernel-probes.test.ts`

- **现象**：历史族实际 **21 个** vs 基线 12 个。新增 9 个（已在 `occt-wasm/dist/index.d.ts:760-821` 逐一核对）：`extrudeWithHistory`、`revolveWithHistory`、`loftWithHistory`、`pipeWithHistory`、`sweepWithHistory`、`draftWithHistory`、`transformWithHistory`、`unifySameDomainWithHistory`、`chamferDistAngleWithHistory`。
- **判断**：红是**测试自己的设计目标**（文件头注明"正向守卫：内核多出成员 ⇒ 断言变红 ⇒ 分支须重评"）。healing 家族仍为空，分支 B 核心事实不变。
- **机遇**：naming 架构此前认为 sweep/loft/extrude "内核无历史、只能几何归账"（`c02e141` 的前提），现在这些 op 有了权威历史——归账架构可以升级。

## 3. 修复计划

分四个独立可验证的阶段；每阶段完成后单独跑受影响测试（不跑全量 CI 找 bug），全部通过后经用户同意再 commit/push。

### P1 历史族基线更新（最小、无行为风险）

1. `phase0-kernel-probes.test.ts`：`ALL_WITH_HISTORY` 12 → 21（补 9 个新成员），更新注释里对 5.6.0 行号的过时引用；
2. 按文件自己的预案重评"第 1 项分支"：healing 家族仍空 ⇒ 分支 B 维持，只扩充正向名单；
3. 检查姊妹测试 `evolution-bindings.test.ts` 是否需要同步（它断言存在性而非完备性，本地跑确认）；
4. 在 `.agents/notes/` 记录一条 Agent Note：5.24.1 历史族扩容事实 + sweep/loft/extrude 归账可升级的后续方向（本次不实施归账升级）。

**验收**：`npx vitest run test/brep/engine/phase0-kernel-probes.test.ts` 绿。

### P2 颜色往返适配（用户可见能力，优先）

1. 读侧补 linear→sRGB：`occtKernel.ts` `walkLabel` 的 `info.color` 透传处（以及 `stepColorParser` 后备路径的消费点）；
2. **读写约定决策**（本计划的关键取舍）：
   - 方案 X：写入保持 sRGB→linear 预转换（文件 COLOUR_RGB 为 linear），读侧 linear→sRGB 换回 —— 自产文件往返保真；**代价**：外部 CAD 的 STEP（COLOUR_RGB 为 sRGB）读回会被错误增亮，需文件级区分或接受偏差；
   - 方案 Y：写入去掉预转换（文件 COLOUR_RGB 为 sRGB 原值），读侧原样透传 —— 与外部文件兼容最好、与 5.6.0 时代文件内容一致；**代价**：XCAF 内部 label 层仍是 linear，任何走 XCAF 原生 API 读色的路径要同步处理；
   - 倾向方案 Y（与外部生态一致），实施前用 3 个失败测试 + 一个外部 STEP fixture 验证；
3. 同步更新 `step.ts` 头注与 `docs/api-contract.md` 颜色小节（若约定变更）。

**验收**：`step-export.test.ts`、`export-stl-brep.test.ts` 全绿；3MF 颜色路径回归确认。

### P3 ellipse 回归测试改绑 OCCT（brepkit 决策收编）

1. `ellipse-extrude-regression.test.ts`：`beforeAll` 改注册/启用 OCCT 引擎（去掉 `brepEngineId: 'brepkit'` 硬绑与 brepkit stdout 噪声过滤），4 个几何断言（含 45°/30° 旋转包络）原样保留；
2. 文件头注补一行：原 brepkit 复现路径随"brepkit 不再支持新特性"退役，回归意图改由 OCCT 主链承载；
3. 不动 `multi-engine-op-parity` 系列测试（brepkit 冻结基线，本轮仍绿）。

**验收**：该文件 4 例全绿；`npx vitest run test/brep/` 相关子集不红。

### P4 内核回归 triage（sweep K6b + 三层内联 shell）

1. **K6b（sweep rightCorner 非实体）**：
   - 先最小化复现（arcPoints 折线 + circle 截面 → `sweepRaw` rightCorner）向 occt-wasm 上游定位（BRepOffsetAPI_MakePipeShell 过渡处理）；
   - faijs 侧短期缓解候选：K6b 场景改走 `sweepAdvanced`（K9 已证闭合/分析路径可用）或调整过渡参数；K 系列测试按 5.24.1 实测行为更新归档结论；
   - 若确认为上游缺陷且短期无解：K6b 断言改为"内核失败形态归档"（与 K6c 同风格），并在 Agent Note 登记。
2. **三层内联 shell（too thin）**：
   - 探针已证明失败特定于 fillet 2mm 叠加；候选：把用例的 fillet 半径降到避开薄区（如 0.5mm）保住 F8 等价性验证；同时登记 5.24.1 BRepOffset 行为变化；
   - 不改 `expectSameTopo` 的等价性判据本身。
3. 两处 triage 结论都补 Agent Note 留档（验证与踩坑留档铁律）。

**验收**：`sweep-kernel-behavior.test.ts`、`inline-input-selectors.test.ts` 全绿。

## 4. 总体验证

- 每阶段：只跑该阶段受影响的测试文件；
- 全部完成后：`packages/core` 单包 `npm run typecheck` + 本轮 6 个失败文件整批复跑（10 例全绿）；
- 用户同意后 commit/push，让 GitHub CI 复验（CI 与 OSV Scan 预期全绿）。

## 5. 风险与开放问题

1. **颜色方案 X/Y 的选择影响外部文件互操作**——实施 P2 前需要用真实外部 STEP（NX/SolidWorks/CadQuery 导出）各验一次读回；
2. **sweep K6b 若为上游缺陷**，faijs 侧只能归档缓解，不能"修复"——需用户接受降档为归档结论的可能；
3. **brepkit 冻结边界**：本计划只把 ellipse 回归测试改绑 OCCT；多版本 brepkit 测试基建（`fetch-test-kernels.mjs` 等）保持原样，待 brepkit 退役方案另立文档；
4. 历史族扩容后 naming 归账升级（sweep/loft/extrude 权威历史）是独立特性，**不在本计划范围**。

## 6. 复现资产

- `.diag-tmp/shell-plain.fai.js` / `shell-chamfer.fai.js` / `shell-fillet-chamfer.fai.js`：组 D 探针（诊断产物，不入库）；
- `.diag-tmp/sweep-k6b.fai.js`（steps=4）/ `sweep-k6b-16.fai.js`（steps=16）：组 C 探针；
- 本地 osv-scanner：`osv-scanner scan source --lockfile=package-lock.json`（与 CI 同版本 2.7.1）。
