# 角度量纲裸数字默认弧度（angle ± bare 放行 + 仅裸 PI 被当成非弧度默认角度时警告）开发方案

> 日期：2026-12-26
> 核对基线：`67ebe18f`（faijs 0.53.5）
> 状态：已落地（实现与测试结果见 §7）

## 1. 用户原始要求（原话）

以下为用户在 2026-12-26 评审中给出的原话，是本次设计与实现的最高依据（按时间顺序）：

> 不对。语料不应该改。faijs就是默认弧度。却强制这里加RADIAN，明显是错误的。我说的是，当PI用于角度计算的时候，它默认是弧度。你明显理解错误。在非角度的量纲里，PI不做任何特殊处理。甚至不应该是PI

> 甚至不应该是PI，任何裸数字都应该默认弧度，不应该报错。

> 按这个规则处理。只是如果裸数字PI被当成了角度，要给警告。就是你说的cad.setUnits({ angle: 'degree' })。

> 按照这个设计，现在../faijs写一份开发计划方案，然后完成开发和测试。

> 关于警告，你理解错误。只有裸数字PI在被当成默认角度的时候，才警告。因为PI的绝大部分场合都应该是弧度。很可能是用户误用了。其他任何场合，只要是弧度，都不应该有警告。

## 2. 背景

faijs 0.53.5（提交 `c253f9d2`，2026-12-24 "fix(lang): catch expression-level dimension mixing in both check and run"）在常开 pass `checkOperatorDimSemantics` 中加了规则 B：`+` / `-` 两侧不得一侧是 bare、另一侧是带量纲的具体量纲，否则报 `E_DIM_MISMATCH`（文案 `"+" mixes a bare number with a angle: "lA + Math.PI"`）。

规则 B 对 length / mass / time 等量纲是对的：这些量纲的基准单位（mm / g / s）本身带物理量纲，bare 数字要当 mm 必须依赖「按基本单位读」的约定，属于猜测，报错合理。

但对 angle 不成立：faijs 的角度基准是弧度，`1 rad = 1` 是无量纲单位，角度量与裸实数处在同一数值空间；faijs 的既定口径就是「角度默认弧度，不做数值猜测，按度写必须显式 `DEGREE(x)`」。因此 `angle ± 裸数字` 的裸数侧按默认弧度读是确定语义，不应报错，更不应要求语料改写为 `RADIAN(Math.PI)`。

实际暴露点：`../faijs-step` 的 203 个 `.fai.js` 语料在 0.53.5 下有且仅有 `library/faijs/006/006.fai.js` 触发该规则（L39 `const lA = Math.atan2(lN1Z, lN1Y)` 为 angle，L44/46/70/72 写 `lA + Math.PI` / `rA + Math.PI`）。语料不改；由 faijs 修正规则。

## 3. 语义设计

### 3.1 总原则

1. 角度量纲默认弧度：在角度计算（`angle ± bare`）与角度槽位中，bare 表达式一律按默认角度单位读，**不报错**。
2. **不按 `Math.PI` 或任何标识符做特判**：`lA + Math.PI`、`lA + 10`、`const P = Math.PI; lA + P` 在取值规则上一视同仁；规则只看「另一侧的量纲是不是 `angle`」。
3. 非角度量纲里 `Math.PI` 不做任何特殊处理：`Math.PI` 仍是普通 bare 常量，`length + 裸数` / `length + Math.PI` 照旧报 `E_DIM_MISMATCH`。`Math.PI * r`、`2 * Math.PI * r`、`180 / Math.PI` 等标量/几何用法不受影响。
4. **警告范围（2026-12-26 用户最终口径）**：读成弧度就都不警告——默认弧度（或显式 `angle: 'radian'`）下，角度槽位与 `angle ± bare` 中的裸数字（含 `Math.PI` 表达式）全部**静默**；**唯一**的警告场景是：脚本用 `cad.setUnits({ angle: 'degree' })` 声明了非弧度默认角度单位，某个裸 `Math.PI` 表达式落在角度上下文（角度槽位或 `angle ± bare`）里——它被当成默认角度（度）读并包 `* DEGREE`，此时给出非阻断的聚合警告 `E_DIM_BARE_NUMBER`，提示 PI 几乎总是弧度、很可能是误用（文案附 `RADIAN(Math.PI)` 写法提示）。

### 3.2 算子规则（`+` / `-`）

| 左 | 右 | 结果 |
|---|---|---|
| `angle` | `bare` | 放行，结果 `angle`；bare 侧按默认角度单位读（默认弧度 → 静默；`angle:'degree'` → 包 `* DEGREE`，仅含 `Math.PI` 的裸表达式告警） |
| `bare` | `angle` | 同上（对称） |
| `angle` | `angle` | 不变（放行） |
| `angle` | `length` 等其它具体量纲 | 不变：报 `E_DIM_MISMATCH`（规则 B2） |
| `length` 等具体量纲 | `bare` / 含 `Math.PI` 的 bare | 不变：报 `E_DIM_MISMATCH`（规则 B） |
| `bare` | `bare` | 不变（放行） |
| 任一侧不可判（`null`） | — | 不变（R5 放行） |

`inferDim` 对 `angle ± bare` 本来就返回 `angle`（既有逻辑），不需要改类型推断、不需要新增量纲标记、不需要 `dimEnv` 扩展。

### 3.3 默认角度单位与警告矩阵

| 脚本声明 | 角度上下文值 | 取值 | `* DEGREE` 包裹 | 警告 |
|---|---|---|---|---|
| 未声明 `cad.setUnits`（默认弧度） | 任何 bare 值（含 `Math.PI` 表达式，槽位/算子） | 弧度 | 否 | **无** |
| `cad.setUnits({ angle: 'radian' })` | 任何 bare 值（含 `Math.PI` 表达式） | 弧度 | 否 | **无** |
| `cad.setUnits({ angle: 'degree' })` | 非 `Math.PI` 的 bare 值 | 度（默认角度单位） | 是 | **无** |
| `cad.setUnits({ angle: 'degree' })` | 含 `Math.PI` 的 bare 表达式 | 度（默认角度单位） | 是 | **一条聚合 `E_DIM_BARE_NUMBER`**（`(angle slot)/(angle arithmetic) is read in degree by default: "…"`，`angle defaults to degree`，附 `RADIAN(Math.PI)` 提示） |
| 任意 | 显式 `RADIAN(...)` / `DEGREE(...)` / `x * DEGREE` / `x * RADIAN` | 按声明 | 否 | 无 |

- 警告沿用既有聚合机制：落入 `bareNumberSites` 的 site（`{ line, dim: 'angle', unit: 'degree', kind: 'slot' | 'operator', src }`）汇总为一条非阻断 `E_DIM_BARE_NUMBER`（可被 `quietWarnings` 静默），`check()` 与 `execute()` 同口径。
- 非角度量纲（length 等）的裸数字规则不变：未声明默认单位时进入聚合 `E_DIM_BARE_NUMBER`（文案 `(length slot) is read in mm by default: ...`），声明后包 `* UNIT` 且静默。

### 3.4 不变的边界

- 规则 D（除数不得带量纲、`/=`、`%`、`%=`）不变：`lA / 2` 通过（angle / bare）；`2 / lA`、`1 / RADIAN` 仍报 `E_DIM_DIVIDE_BY_UNIT`（若要放开 `bare / angle` 属于另一议题，不在本方案）。
- 规则 P（`**` 指数无量纲）不变。
- `toDegrees(x)` 哨兵不变：仍被视为「度数值」，进角度槽报 `E_DIM_MISMATCH`。
- 0 例外不变：折叠后为 0 的值在任何槽位/运算位置放行且不告警。
- 语料 `../faijs-step` 只读不改；本次改动后 006 无需修改即可通过 `extractMetadata`，且无任何警告。

## 4. 实现设计（packages/core/src/lang/metadata-extractor.ts）

1. `checkOperatorDimSemantics` 的 ctx 增加：`bareNumberSites`、`unitWraps`、`scriptUnits`、`codeOffset`（均为已有结构，由调用处传入）；`bareNumberSites` 元素类型扩展为 `{ line, dim, src, kind?: 'slot' | 'operator', unit?: string }`（`ValueParseCtx` 与 `extractMetadata` 内声明同步）。
2. 规则 B 的两个 `bare` 分支：若另一侧 `concreteDim(...) === 'angle'`，调用 `acceptBareInAngleArithmetic(bareNode)` 后放行（不报错）：
   - 默认弧度或显式 `angle: 'radian'`（`unitWrapConstant(decl)` 为 `null`）→ 直接返回（静默、不包裹）；
   - `angle: 'degree'` → 向 `unitWraps` 推入 `[node.start - codeOffset, node.end - codeOffset, 'DEGREE']`；且仅当 bare 侧含 `Math.PI` 时向 `bareNumberSites` 推入 `{ line, dim: 'angle', unit: 'degree', kind: 'operator', src }`。
3. `checkDim` 的 `actualDim === 'bare'` 分支（`expectedDim === 'angle'`）：
   - 默认弧度或显式 `angle: 'radian'` → 直接返回（不包裹、不告警）；
   - `angle: 'degree'` → `pushUnitWrap(node, scriptDimUnit, ctx)` 包 `* DEGREE`；仅当含 `Math.PI` 时推入 `{ line, dim: 'angle', unit: 'degree', kind: 'slot', src }` 警告。
   - 非角度量纲分支保持原逻辑（声明单位包 `* UNIT` 静默；未声明推入聚合警告）。
4. `checkOperatorDimSemantics` 的调用位于 `allBareNumberSites` 聚合警告生成之前（同一 `extractMetadata` 结尾），使算子侧警告并入同一条 `E_DIM_BARE_NUMBER`；`allDimErrors` 的抛出位置不变。
5. 警告汇总 `siteSummary` 按 `(dim, kind, unit)` 分组：`(angle slot) is read in degree by default: "Math.PI / 2"`、`(angle arithmetic) is read in <unit> by default: "Math.PI"`；`radianHint` 改为 `a bare Math.PI / Math.PI-derived angle is almost always meant in radians — write \`RADIAN(Math.PI)\` if you meant radians`。
6. 更新 `checkOperatorDimSemantics` 头部注释、规则 B 注释、`checkDim` 注释（英文）。
7. 文档：`docs/api-contract.md` / `docs/api-contract.zh.md` §15 相关段落同步更新；`docs/api-contract.i18n.yaml` 用 `npm run verify-translation-pairing -- --write docs/api-contract.md` 重录。

## 5. 测试计划

1. `packages/core/test/lang/operator-dim-semantics.test.ts`：
   - `规则 B 角度例外` 组：`lA ± Math.PI` 系列 / 裸数字 / 裸变量 / 裸表达式在默认弧度下 `ok=true` 且 `warnings` 为空、无 `unitWraps`；显式 `DEGREE`/`RADIAN`/`x * DEGREE` 无警告；显式 `setUnits({ angle: 'radian' })` 同样静默；`(lA + 10) + 5 * MM` 仍 `E_DIM_MISMATCH`；非角度量纲 `10 + MM`、`10 * MM - 5`、`r + Math.PI`、`r + 5` 仍报；
   - `cad.setUnits({ angle: 'degree' })`：`lA + 10` 包 `* DEGREE` 且 0 警告；`lA + Math.PI` 包 `* DEGREE` + 1 条聚合警告（`(angle arithmetic) is read in degree`、`"Math.PI"`、`angle defaults to degree`、`RADIAN(Math.PI)`）；
   - `check()` 与 `execute()` 一致：默认弧度下 `lA + Math.PI` 无 error、无 warning、`infos` 为空。
   - `angle 槽位` 组：默认弧度下 `angles: [45, 0, 0]`、`tilt = 30`、单槽 `angle: 45` 均无警告。
2. `radian-numeric-heuristic.test.ts`：默认弧度下角度槽裸数字（含 `Math.PI / 2`）静默无警告、无 wrap；新增 degree 默认组：`Math.PI / 2` 包 `* DEGREE` 且 1 条 `E_DIM_BARE_NUMBER`，普通裸数字 `1.571` 包 `* DEGREE` 无警告，`RADIAN(Math.PI / 2)` 无包裹无警告。
3. `dimension-warning-and-radian.test.ts`：angle 槽 `45` 无警告；默认弧度下 `Math.PI / 2` 无警告无 wrap；degree 默认下 `Math.PI / 2` 告警 + 包 `* DEGREE`；degree 默认下 `45` 无警告 + 包 `* DEGREE`；length 槽 `Math.PI` 不变。
4. `execute-op-dims.test.ts`：execute / append / update 路径角度裸数字与 `Math.PI` 均静默成功；新增 `cad.setUnits({ angle: 'degree' })` 执行用例：`Math.PI / 2` 的 infos 带 `(angle slot) is read in degree` 警告，`30` 无警告。
5. 同步更新依赖旧「角度裸数字一律警告」口径的既有用例：`units-default-api.test.ts`（聚合计数改为仅 length 裸数字 5 occurrences，不出现 `angle defaults to radian`；新增 degree 下 PI 告警用例）、`var-dim-env.test.ts`（变量进角度槽静默；比较运算 bare 用 degree 默认下的 `* DEGREE` 包裹证明）、`angle-unit-guess.test.ts`、`cad-runtime/check.test.ts`、`sketch/dim-check.test.ts`。
6. 回归验证：
   - 受影响单测文件逐个通过 → `packages/core/test/lang` 全目录通过 → `npm run test -w @faicad/faijs`（core 全量）通过；
   - `npm run build -w @faicad/faijs` 重建 dist；用 `@faicad/faijs/browser` 的 `extractMetadata` 扫 `../faijs-step` 203 个 `.fai.js`：`E_DIM_MISMATCH` 0 条（改动前仅 006 一条），006 无 warning；
   - `node scripts/ci.mjs --profile=static`（typecheck / lint / doc-sync / 守卫）通过一次；失败项逐条修复后只复跑失败项；
   - `../faijs-fusion` 侧不修改语料，`006.fai.js` 不改一字即可通过解析。

## 6. 风险与边界

- 默认弧度下 `lA + 90` 这类「作者本意 90° 写漏 DEGREE」的笔误不再有任何提示（用户口径：只要是弧度都不应有警告）；按度写仍需显式 `DEGREE(x)` 或 `cad.setUnits({ angle: 'degree' })`。
- `cad.setUnits({ angle: 'degree' })` 下含 `Math.PI` 的裸表达式由 0.53.5 的「静默按弧度、不包 DEGREE」改为「按声明的默认角度（度）读并包 `* DEGREE` + 非阻断警告」——这是「PI 不做取值特判，只在被当成默认角度时警告」的直接推论；依赖 `Math.PI` 一直按弧度读的 degree 脚本需显式写 `RADIAN(Math.PI)`。
- 含 `Math.PI` 的判定是语法层的 `containsMathPi`（表达式子树里出现 `Math.PI`）。先赋给变量再使用（`const p = Math.PI; ... p`）在 degree 默认下按普通裸变量包 `* DEGREE`、不告警，属已知启发式边界。
- `cad.setUnits({ angle: 'degree' })` 下 `angle ± bare` 的 `* DEGREE` 包裹依赖 `unitWraps` 的 offset 归一口径（与 `checkDim` 的 `pushUnitWrap` 相同：`node.start - codeOffset`），已用测试锁定。

## 7. 实施记录

- 第一版实现（已推送 `813cf37c`）按「默认弧度下裸数字/裸 PI 也进入聚合告警」落地；用户随后纠正警告口径（§1 最后一条原话），本版按最终口径重做：
  - 默认弧度 / 显式 `angle: 'radian'`：`angle ± bare`（`acceptBareInAngleArithmetic`）与角度槽 `checkDim` 的 bare 分支直接静默返回，不包裹、不进入 `bareNumberSites`。
  - `cad.setUnits({ angle: 'degree' })`：槽位与算子裸侧统一包 `* DEGREE`（含 `Math.PI` 表达式，无取值特判）；仅当裸表达式含 `Math.PI` 时推入 `{ dim: 'angle', unit: 'degree', kind: 'slot' | 'operator', src }` 聚合警告（`E_DIM_BARE_NUMBER`，非阻断）。
  - `radianHint` 文案改为提示 `RADIAN(Math.PI)`；非角度量纲裸数字逻辑与警告保持不变。
- 测试更新与结果：
  - 更新：`operator-dim-semantics.test.ts`、`radian-numeric-heuristic.test.ts`、`dimension-warning-and-radian.test.ts`、`execute-op-dims.test.ts`、`units-default-api.test.ts`、`var-dim-env.test.ts`、`angle-unit-guess.test.ts`、`cad-runtime/check.test.ts`、`sketch/dim-check.test.ts`、`sketch/pattern-dims.test.ts`、`sketch/pattern-mode-alias.test.ts`；
  - 受影响文件（4 个语言测试 + `test/lang` 全目录）37 files 全部通过；
  - core 全量首轮 648/650 文件通过，3 条失败均为旧「角度裸数字告警」断言（`sketch/pattern-dims.test.ts` 2 条、`sketch/pattern-mode-alias.test.ts` 1 条），按新口径改写（裸角度静默；改用 `* MM` 报 `E_DIM_MISMATCH` 证明槽位仍登记为 angle）后 2 文件 17 tests 通过，无其它回归（全量合计 6949 passed / 1 skipped）；
  - `npm run build -w @faicad/faijs` 重建 dist；`../faijs-step` 扫描（当前 228 个 `.fai.js`）：`E_DIM_MISMATCH` 0 文件，既有 `E_STATEMENT` 8 文件不变，`library/faijs/006/006.fai.js` 无 error 且 0 warning；语料未改一字；
  - `node scripts/ci.mjs --profile=static`：48/49 steps passed；唯一失败项 `guard:api-surface` 的 5 条 diff 全是 `OcctKernel` 签名，来自新基线升级 occt-wasm 5.29.0 后的类型漂移，与本次改动（仅 `lang/metadata-extractor.ts` 与文档/测试）无关；doc-sync、typecheck、lint 等其余 48 步全过。
- 文档与提交：
  - `docs/api-contract.zh.md` / `docs/api-contract.md`、`docs/sketch-contract.zh.md` / `docs/sketch-contract.md`、`docs/library-dev-guide.zh.md` / `docs/library-dev-guide.md` 改写为最终警告口径，并用 `npm run verify-translation-pairing -- --write` 重录对应 `.i18n.yaml`（22 对全一致）；
  - 提交为英文 conventional commit（与代码同批），未包含工作区既有的 conformance 台账改动。