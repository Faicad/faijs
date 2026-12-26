# 角度量纲裸数字默认弧度（angle ± bare 放行 + 裸数字角度警告）开发方案

> 日期：2026-12-26
> 核对基线：`67ebe18f`（faijs 0.53.5）
> 状态：已落地（实现与测试结果见 §7）

## 1. 用户原始要求（原话）

以下为用户在 2026-12-26 评审中给出的原话，是本次设计与实现的最高依据：

> 不对。语料不应该改。faijs就是默认弧度。却强制这里加RADIAN，明显是错误的。我说的是，当PI用于角度计算的时候，它默认是弧度。你明显理解错误。在非角度的量纲里，PI不做任何特殊处理。甚至不应该是PI

> 甚至不应该是PI，任何裸数字都应该默认弧度，不应该报错。

> 按这个规则处理。只是如果裸数字PI被当成了角度，要给警告。就是你说的cad.setUnits({ angle: 'degree' })。

> 按照这个设计，现在../faijs写一份开发计划方案，然后完成开发和测试。

## 2. 背景

faijs 0.53.5（提交 `c253f9d2`，2026-12-24 "fix(lang): catch expression-level dimension mixing in both check and run"）在常开 pass `checkOperatorDimSemantics` 中加了规则 B：`+` / `-` 两侧不得一侧是 bare、另一侧是带量纲的具体量纲，否则报 `E_DIM_MISMATCH`（文案 `"+" mixes a bare number with a angle: "lA + Math.PI"`）。

规则 B 对 length / mass / time 等量纲是对的：这些量纲的基准单位（mm / g / s）本身带物理量纲，bare 数字要当 mm 必须依赖「按基本单位读」的约定，属于猜测，报错合理。

但对 angle 不成立：faijs 的角度基准是弧度，`1 rad = 1` 是无量纲单位，角度量与裸实数处在同一数值空间；faijs 的既定口径就是「角度默认弧度，不做数值猜测，按度写必须显式 `DEGREE(x)`」。因此 `angle ± 裸数字` 的裸数侧按默认弧度读是确定语义，不应报错，更不应要求语料改写为 `RADIAN(Math.PI)`。

实际暴露点：`../faijs-step` 的 203 个 `.fai.js` 语料在 0.53.5 下有且仅有 `library/faijs/006/006.fai.js` 触发该规则（L39 `const lA = Math.atan2(lN1Z, lN1Y)` 为 angle，L44/46/70/72 写 `lA + Math.PI` / `rA + Math.PI`）。语料不改；由 faijs 修正规则。

## 3. 语义设计

### 3.1 总原则

1. 角度量纲默认弧度：在角度计算（`angle ± bare`）与角度槽位中，bare 表达式一律按默认角度单位读，**不报错**。
2. **不按 `Math.PI` 或任何标识符做特判**：`lA + Math.PI`、`lA + 10`、`const P = Math.PI; lA + P` 一视同仁；规则只看「另一侧的量纲是不是 `angle`」。
3. 非角度量纲里 `Math.PI` 不做任何特殊处理：`Math.PI` 仍是普通 bare 常量，`length + 裸数` / `length + Math.PI` 照旧报 `E_DIM_MISMATCH`。`Math.PI * r`、`2 * Math.PI * r`、`180 / Math.PI` 等标量/几何用法不受影响。
4. 裸数字（含 `Math.PI` 表达式）被当成角度读时，给出**非阻断**的聚合警告 `E_DIM_BARE_NUMBER`（既有机制），提示默认按弧度读。

### 3.2 算子规则（`+` / `-`）

| 左 | 右 | 结果 |
|---|---|---|
| `angle` | `bare` | 放行，结果 `angle`；bare 侧按默认角度单位读并登记警告（见 §3.3） |
| `bare` | `angle` | 同上（对称） |
| `angle` | `angle` | 不变（放行） |
| `angle` | `length` 等其它具体量纲 | 不变：报 `E_DIM_MISMATCH`（规则 B2） |
| `length` 等具体量纲 | `bare` / 含 `Math.PI` 的 bare | 不变：报 `E_DIM_MISMATCH`（规则 B） |
| `bare` | `bare` | 不变（放行） |
| 任一侧不可判（`null`） | — | 不变（R5 放行） |

`inferDim` 对 `angle ± bare` 本来就返回 `angle`（既有逻辑），不需要改类型推断、不需要新增量纲标记、不需要 `dimEnv` 扩展。

### 3.3 默认角度单位与警告

- **未声明 `cad.setUnits`（默认弧度）**：`angle ± bare` 的 bare 侧按弧度读；无论 bare 侧是数字字面量、变量、还是含 `Math.PI` 的表达式，都向既有聚合警告表 `bareNumberSites` 追加一条 `{ line, dim: 'angle', unit: 'radian', kind: 'operator', src }`，最终汇总为一条 `E_DIM_BARE_NUMBER`（非阻断，可被 `quietWarnings` 静默）。
- **槽位层统一口径**：`checkDim` 对角度槽位里的 bare 值，取消 `containsMathPi`「免警告」特例——`endAngle: Math.PI` 与 `endAngle: 45` 一样进入聚合警告（`kind: 'slot'`）；`0` 例外不变。
- **`cad.setUnits({ angle: 'degree' })` 迁移桥**：与槽位既有行为一致，`angle ± bare` 的 bare 侧按声明单位包成 `* DEGREE`（登记 `unitWraps`，不告警）；槽位里的非 π bare 数字照旧包 `* DEGREE`。
- **π 表达式永远是弧度**：含 `Math.PI` 的 bare 表达式在角度上下文里永远按弧度读，即使脚本声明 `setUnits({ angle: 'degree' })` 也不加 `* DEGREE`；在声明了非弧度默认单位的脚本里它仍登记 `unit: 'radian'` 的聚合警告（提醒与声明默认单位不一致）；在默认弧度脚本里它就是普通裸数字警告（§3.3 第一条），同样不免警告。
- 警告文案：沿用聚合文案结构；siteSummary 按 `(dim, kind, unit)` 分组，槽位文案保持 `(angle slot) is read in radian by default: ...`，算子侧为 `(angle arithmetic) is read in radian by default: ...`，保持既有测试可检索片段（`angle defaults to radian`、`(angle slot)`、`read in radian`）。

### 3.4 不变的边界

- 规则 D（除数不得带量纲、`/=`、`%`、`%=`）不变：`lA / 2` 通过（angle / bare）；`2 / lA`、`1 / RADIAN` 仍报 `E_DIM_DIVIDE_BY_UNIT`（若要放开 `bare / angle` 属于另一议题，不在本方案）。
- 规则 P（`**` 指数无量纲）不变。
- `toDegrees(x)` 哨兵不变：仍被视为「度数值」，进角度槽报 `E_DIM_MISMATCH`。
- 0 例外不变：折叠后为 0 的值在任何槽位/运算位置放行且不告警。
- 语料 `../faijs-step` 只读不改；本次改动后 006 无需修改即可通过 `extractMetadata`。

## 4. 实现设计（packages/core/src/lang/metadata-extractor.ts）

1. `checkOperatorDimSemantics` 的 ctx 增加：`bareNumberSites`、`unitWraps`、`scriptUnits`、`codeOffset`（均为已有结构，由调用处传入）。
2. 规则 B 的两个 `bare` 分支：若另一侧 `concreteDim(...) === 'angle'`，调用 `acceptBareInAngleArithmetic(bareNode)` 后放行（不报错）：
   - `scriptUnits.angle` 已声明时：若 `unitWrapConstant(decl)` 非空（如 `degree` → `DEGREE`）且 bare 侧不含 `Math.PI`，向 `unitWraps` 推入 `[node.start - codeOffset, node.end - codeOffset, unit]`；
   - 其余情况向 `bareNumberSites` 推入 `{ line, dim: 'angle', unit: 'radian', kind: 'operator', src }`（含 `Math.PI` 的表达式同样告警）。
3. `checkDim` 的 `actualDim === 'bare'` 分支（`expectedDim === 'angle'`）：
   - 含 `Math.PI`：不加 `* DEGREE`，推入 `{ dim: 'angle', unit: 'radian', kind: 'slot', src }` 警告后返回（不再静默）；
   - 非 π：维持既有逻辑（声明了默认单位则包 `* UNIT` 且不告警；否则推入 `{ dim: 'angle', unit: 'radian'/'degree'(按默认), kind: 'slot', src }`）。
4. `checkOperatorDimSemantics` 的调用移到 `allBareNumberSites` 聚合警告生成之前（同一 `extractMetadata` 结尾），使算子侧警告并入同一条 `E_DIM_BARE_NUMBER`；`allDimErrors` 的抛出位置不变。
5. 更新 `checkOperatorDimSemantics` 头部注释与规则 B 注释（英文注释），说明 angle 例外与警告口径。
6. 文档：`docs/api-contract.md` / `docs/api-contract.zh.md` §15 相关段落（算子语义、角度槽位裸数字、`Math.PI` 说明）同步更新；`docs/api-contract.i18n.yaml` 用 `npm run verify-translation-pairing --write docs/api-contract.md` 重录。

## 5. 测试计划

1. 新增（`packages/core/test/lang/operator-dim-semantics.test.ts`）`规则 B 角度例外` 组：
   - 正例（ok=true、errors 空）：`lA + Math.PI`、`lA - Math.PI / 2`、`Math.PI - lA`、`lA + 2 * Math.PI`、`Math.PI + lA`、`lA + 1`、`lA - 0.5`、`lA + 10 * 2`、`const halfTurn = Math.PI * 2; lA + halfTurn`；
   - 警告：上述每条都恰有 1 条 `E_DIM_BARE_NUMBER`，文案含裸数片段（如 `"Math.PI"`、`"10"`）与 `read in radian`；显式写法 `lA + DEGREE(15)`、`lA + RADIAN(1)`、`lA + 30 * DEGREE` 无警告；
   - 量纲传播：`(lA + 10) + 5 * MM` 仍报 `E_DIM_MISMATCH`（left angle / right length）；
   - 非角度量纲不受影响：`10 + MM`、`10 * MM - 5`、`r + Math.PI` 仍报「mixes a bare number with a length」；
   - `cad.setUnits({ angle: 'degree' })`：`lA + 10` 通过、无警告、`unitWraps` 包住 `10` 为 `* DEGREE`；`lA + Math.PI` 不加 `* DEGREE` 且仍告警（`read in radian`）；
   - `check()` 与 `execute()` 两路径一致（execute 不抛错）。
2. 更新既有单测：
   - `radian-numeric-heuristic.test.ts`：`Math.PI / 2` 从「无警告」组移入「仅 E_DIM_BARE_NUMBER 警告」；
   - `dimension-warning-and-radian.test.ts`：角度槽 `Math.PI / 2` 改为「errors 空 + 1 条 E_DIM_BARE_NUMBER 警告 + 无 unitWrap」；
   - `execute-op-dims.test.ts`：`append` 的 `Math.PI / 2` 断言数值语义不变（按弧度执行、失败为 null）且 infos 带 `read in radian` 警告；
   - 其它依赖「PI 在角度槽静默」或 `(angle slot)` 文案的测试按实际行为更新（跑受影响文件确认）。
3. 回归验证：
   - 受影响单测文件逐个通过 → `npm run test -w @faicad/faijs`（core 全量）通过；
   - `npm run build -w @faicad/faijs` 重建 dist；用 `@faicad/faijs/browser` 的 `extractMetadata` 扫 `../faijs-step` 203 个 `.fai.js`：`E_DIM_MISMATCH` 0 条（改动前仅 006 一条）；
   - `node scripts/ci.mjs --profile=static`（typecheck / lint / doc-sync / 守卫）通过一次；失败项逐条修复后只复跑失败项；
   - `../faijs-fusion` 侧不修改语料，`006.fai.js` 不改一字即可通过解析。

## 6. 风险与边界

- `lA + 90` 这类「作者本意 90° 写漏 DEGREE」的笔误不再报错，只给出非阻断的 `E_DIM_BARE_NUMBER` 警告（文案提示默认弧度、可用 `DEGREE(x)`）；与「默认弧度、不做猜测」的既定口径一致。
- 含 `Math.PI` 的角度表达式由「静默」变为「聚合警告」，只影响 warning 面，不影响 `check().ok` / `execute()` 结果；依赖旧静默行为的测试同步更新。
- `cad.setUnits({ angle: 'degree' })` 下 `angle ± bare` 的 `* DEGREE` 包裹依赖 `unitWraps` 的 offset 归一口径（与 `checkDim` 的 `pushUnitWrap` 相同：`node.start - codeOffset`），需用测试锁定。

## 7. 实施记录

- 代码改动（`packages/core/src/lang/metadata-extractor.ts`）：
  - 聚合 site 类型扩展为 `{ line, dim, src, kind?: 'slot' | 'operator', unit?: string }`（`ValueParseCtx.bareNumberSites` 与 `extractMetadata` 内的 `allBareNumberSites` 同步）。
  - `checkOperatorDimSemantics` 的 `+` / `-` 规则 B：一侧为 `bare`、另一侧 `concreteDim(...) === 'angle'` 时不再报 `E_DIM_MISMATCH`，改走 `acceptBareInAngleArithmetic(bareNode)`：
    - `cad.setUnits({ angle: 'degree' })` 且裸侧不含 `Math.PI` → 推入 `unitWraps` 包 `* DEGREE`，不告警；
    - 显式 `angle: 'radian'` → 静默；
    - 其余（默认弧度、degree 模式下的 π 表达式、无坐标上下文）→ 推 operator 警告 site（`unit: 'radian'`），聚合为一条非阻断 `E_DIM_BARE_NUMBER`。
  - 槽位 `checkDim` 的 `bare` 分支：角度槽里含 `Math.PI` 的表达式不再静默，推 `kind: 'slot', unit: 'radian'` 警告且不包默认单位。
  - 警告汇总 `siteSummary` 按 `(dim, kind, unit)` 分组：operator 文案 `(angle arithmetic) is read in <unit> by default: "<src>"`，slot 文案 `(angle slot) is read in <unit> by default: "<src>"`；原 `read in degree` / `(angle slot)` / `length defaults to mm` / `angle defaults to radian` 等可检索片段保留。
  - 非角度量纲不变：`10 + MM`、`r + Math.PI`、`r + 5` 仍报 `E_DIM_MISMATCH`；`angle ± length` 仍报；规则 D（`2 / lA`、`1 / RADIAN`）仍报。
- 测试：
  - `packages/core/test/lang/operator-dim-semantics.test.ts` 新增 8 条角度例外用例（`Math.PI` / `Math.PI / 2` / `2 * Math.PI` / 裸字面量 / 裸变量 / 裸表达式 / `DEGREE`/`RADIAN` 不告警 / 非角度量纲仍报 / `setUnits angle:'degree'` 包裹与 π 不包裹 / check 与 execute 结果一致）。
  - `radian-numeric-heuristic.test.ts`、`dimension-warning-and-radian.test.ts`、`execute-op-dims.test.ts`：`Math.PI` 角度表达式改为断言 0 error + 1 条 `E_DIM_BARE_NUMBER` 警告（slot 文案）。
  - 受影响测试（6 文件 145 tests）通过；`packages/core/test/lang` 34 files / 628 tests 通过；core 全量 `npm run test -w @faicad/faijs` 642 files / 6825 passed / 1 skipped 通过。
- 文档与提交：
  - `docs/api-contract.zh.md` / `docs/api-contract.md` §15.3、§15.4 改写为最终语义（angle 例外、裸数字 PI 告警、(angle arithmetic) 文案、`setUnits degree` 桥、π 永不包 DEGREE、非角度量纲不特判）；`npm run verify-translation-pairing -- --write docs/api-contract.md` 重录 `docs/api-contract.i18n.yaml`，配对检查 22 对全一致。
  - `npm run build -w @faicad/faijs` 重建 dist 成功；用 dist `extractMetadata` 扫 `../faijs-step` 203 个 `.fai.js`：`E_DIM_MISMATCH` 0 文件（改动前 006 一条），既有 `E_STATEMENT` 8 文件不变；006 只剩 1 条 warning `E_DIM_BARE_NUMBER`（line 44，`lA + Math.PI` 角度算术按弧度读），无 error；语料未改一字。
  - `node scripts/ci.mjs --profile=static` 46/46 steps passed。
  - 提交：见 `git log` 本次 commit（英文 conventional commit，与代码同批提交；未包含工作区既有的 conformance 台账改动）。