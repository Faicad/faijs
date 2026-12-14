# 量纲向量化与外部输入规范化（L1 / L2 / L3 实施方案）

**状态**：暂缓。2026-12-14 用户裁定：本轮只落地两个显式换算函数，本方案的 L1 / L2 / L3 均不实施；已落地的部分见 §0.1。
**日期**：2026-12-14
**触发**：当日 `E_DIM_DIVIDE_BY_UNIT`（rule D）落地后复盘发现——那条规则是给一个**类型系统表达不了**的洞打的补丁，不是根治。本方案把洞补上，并把「外部输入带单位」这条通道一次做对。

## 0. 一句话

把量纲从「六个互斥的名字（`DimName`）」升级成「指数向量（`UnitSpec`）」，于是 `1/angle`、`length²`、`mm/s` 都能被表达，`bare / dim → 不可知 → 放行` 这条静默通道自然消失；同时在**接口边界**（不是脚本语法）加一层 `{value, unit}` 归一化，让宿主/AI 传进来的数带可信单位。

## 0.1 实际落地的是什么（2026-12-14）

不做向量化、不做边界归一化，只给脚本面两个方向明确的换算函数，并把上面的除法禁令保留原样：

| 函数 | 入参必须是 | 出参 | 静态类型 | 典型场景 |
|---|---|---|---|---|
| `toDegrees(x)` | **弧度** | 度 | `angle`（可直接填角度槽） | `Math.atan2` / `Math.PI` 家族 → 角度槽 |
| `toRadians(x)` | **度** | 弧度 | 弧度数值（角度槽拒绝） | 度数 → `Math.sin` / `Math.cos` / `Math.tan` |

三条实现要点：

1. **方向写进签名**，不做任何数值启发式；函数体就是一次 `toBase` / `fromBase`。
2. **静态层据此给类型**：`toDegrees(...)` 返回 `angle`；`toRadians(...)` 返回内部哨兵 `radian-value`，落进角度槽报 `E_DIM_MISMATCH`，文案只给一条出路——删掉 `toRadians(...)`（它的入参本来就是度；再套 `toDegrees` 方向是反的，会二次折算）。
3. **让 π 与数值启发式让位**：`toDegrees(Math.PI)` 里的 π 本来就是弧度，若再走 `isRadianSource` 包一层 `* RADIAN` 会放大 57.3 倍。`checkDim` 里两处启发式都加了 `hasAngleConversionCall(...)` 前置判断。

于是 `x / RADIAN` 仍然被 `E_DIM_DIVIDE_BY_UNIT` 拒绝（规则 D 不变），用户改用函数；`isRadianByValue` 那套小数位猜测维持现状，不再扩面。

## 1. 问题

### 1.1 触发案例

```js
const r = 98.5524 / RADIAN      // 作者想写「98.55 度」
```

`RADIAN = 180/π ≈ 57.2958` 是一个普通数字，`/` 算出来是 **1.72**，不是 98.55。几何后果：一条 98.55° 的弧被压成 1.72°，`cad.profile` 静默产出退化面，`extrude` 体积 **−2.59 mm³ / 13 面**未报错。

当日已加 rule D（`E_DIM_DIVIDE_BY_UNIT`）拦这一形态：`/`、`/=`、`%`、`%=` 的除数不得带量纲，判据只看除数（`Math.atan2(y,x)/RADIAN` 也能拦），`dim/dim`（`INCH/MM`）与 `0/x` 放行。

### 1.2 根因不是缺规则，是类型表达不了

`inferDim`（`packages/core/src/lang/metadata-extractor.ts`，`DimName | 'bare' | null`）只能返回六个基本量纲之一：

```ts
type DimName = 'length' | 'angle' | 'mass' | 'temperature' | 'time' | 'current'
```

于是两种结果的**语义上存在、但类型上写不出来**：

| 表达式 | 数学结果 | `inferDim` 返回 | 后果 |
|---|---|---|---|
| `bare / angle` | `angle⁻¹` | `null` | R5 放行 |
| `length * length` | `length²` | `null` | R5 放行 |
| `length / time` | `length·time⁻¹` | `null` | R5 放行 |

而 `null` 在 `checkDim` 里是「不可知 → 放行」（该文件 R5，`if (actualDim === null) return`）。所以 rule D 只能靠**语法形态**（除数是不是带量纲）猜意图，天然不完备：

```js
const k = RADIAN          // 变量化 → rule D 抓不到（inferDim 仍得 null）
const r = 98.55 / k
const f = (u) => 10 / u   // 形参化 → 抓不到
```

### 1.3 与本次讨论相关的现状事实（都可核对）

- `units.ts` 已有 `UnitSpec = Partial<Record<BaseDimension, number>>`，以及 `LENGTH` / `AREA` / `VOLUME` / `ANGLE` / `MASS` / `TIME` 等常量——**向量结构已经存在，只是推断层没用到**。
- `units.ts` 已有 `ValueWithUnits` 类（`value` 恒基准单位 + `spec`），`mm` / `inch` / `degree` / `radian` 都是它的实例，`isLength` / `isAngle` 已存在。**TS 库面已经是 Onshape 形态**。
- 脚本面常量是**纯数字**：`MM = 1`、`DEGREE = 1`、`RADIAN = 180/Math.PI`；它们的量纲靠 `SCRIPT_UNIT_NAMES` / `SCRIPT_UNIT_TO_NAME` / `UNIT_DIM` 在静态层识别，不靠运行期对象。
- `dimEnv: Map<string, DimName | 'bare'>` 只记**可判定**的量纲（源注释明确：`null` 不写，因为「不可知」和「无量纲」是两回事）。
- 角度槽已有两条启发式：π 表达式（`isRadianSource` → 登记源码改写区间包 `* RADIAN`）与裸小数特征（`isRadianByValue` → 折弧度 + `E_RADIAN_INFERRED`）。
- `revolve.angle` 已改为**度**（基单位），并声明 `paramDims: { face: 'plain', angle: 'angle' }`、越界报 `E_ANGLE_OUT_OF_RANGE`。
- `lang/host-arg.ts` 已有宿主参数屏蔽层，标记键是 `$ref` / `$param` / `$call` / `$expr`，并对字面量对象里的 `kind` 保留字有确定性裁决。**这是 L1 该挂的位置**。

## 2. 参考实现与取舍

### 2.1 Onshape：量纲跟着值走

`ValueWithUnits = { value, unit: UnitSpec }`，`unit` 是 `{ "meter": 1 }` 这类指数向量。运算符定义（`onshape-std-library-mirror/units.fs`）：

```
operator*(ValueWithUnits, ValueWithUnits) → unitProduct：指数相加，全抵消则返回纯 number
operator/(lhs, rhs) = lhs * reciprocal(rhs)   // reciprocal 把每个指数取负
operator+(ValueWithUnits, ValueWithUnits) precondition lhs.unit == rhs.unit
```

关键结论：`98.55 / radian` 在 Onshape 里**合法**，得到 `{value:98.55, unit:{radian:-1}}`——一个角度倒数。错误不在运算符处报，而在**消费端**报：

| 闸门 | 形态 | 拦什么 |
|---|---|---|
| 谓词 | `isAngle(val) { val.unit == ANGLE_UNITS }` | 单位向量精确相等 |
| 形参 + precondition | `opExtrude(... { depth: length })` | 单位不符即类型失败 |
| 特征定义校验 | `isAngle(definition.angle, ANGLE_360_FULL_DEFAULT_BOUNDS)` | 输入阶段就拦 |

没有「未知就放行」这一档，这是它安全性的真正来源。

### 2.2 Onshape 的字符串单位

`STRING_TO_UNIT_MAP` 是一张「别名 → `ValueWithUnits` 常量」表（`"Meter"/"meter"/"m"`、`"Inch"/"inch"/"in"`、`"Degree"/"degree"/"deg"`、`"kg"`、`"g"` …）。它有四个用途：

1. `stringToUnit(s)` 精确查表，未命中 `throw "Unexpected unit: …"`；
2. `buildRegexUnits()` 把键拼成 `((?:Meter|meter|m|…)\b)` 得 `REGEX_UNITS`，用于从字符串切「数 + 单位」；
3. `@parseJson(s, { stringToUnitMap: STRING_TO_UNIT_MAP })`——宿主 JSON 解析钩子，`"3 inch"` 直接变 `ValueWithUnits`；
4. `lookupTableEvaluate("1 + 1/2 in")`——表格/CSV 表达式，支持整数、小数、分数、可选 `*` 或空格。

裸数字的语义在 `evaluateExpression` 的三重重载里写死：

```featureScript
evaluateExpression(number, number)         → { status: VALID,   value: n }
evaluateExpression(number, ValueWithUnits) → { status: NO_UNIT, value: n * expectedUnit.value }
evaluateExpression(ValueWithUnits, ValueWithUnits) → 单位必须精确相等，否则 ERROR
```

即：**裸数字按「该槽声明的期望单位」读，并标记 `NO_UNIT`**。默认单位是**槽位级、编译期可知**的，不是文档级、运行期才知道的。

### 2.3 3d_editor：两级单位 + 文本重投影

- `unit-store` 两个槽：`units`（当前文档单位，随文档落盘、进 undo）与 `defaultUnits`（新建文档继承，落 localStorage，不进 undo）。注释里写明「本 store 不持有任何换算表，换算一律经 faijs 的 `toBase`/`fromBase`/`unitScale`」。
- 切单位不改解释规则，而是**重打印脚本字面量**：`10 * MM` → `0.3937… * INCH`，值恒基准、几何不变。`reproject-to-units` 带**往返守卫**：÷scale×scale 不精确的基准值（实测 1..200mm 里有 24 个）保留原件，因此 mm→inch→mm 逐字节幂等。

### 2.4 取什么、不取什么

| 参考点 | 取 / 不取 | 理由 |
|---|---|---|
| `{value, unit: UnitSpec}` 表示 | **取**（只用在边界与 TS 库面） | 已有 `ValueWithUnits`，同构 |
| `UnitSpec` 指数向量 | **取**（用在静态推断层） | 这是 L2 的全部 |
| 量纲作为**运行期**值 | **不取** | JS 无运算符重载，`{value,unit}` 成运行期类型后 `a+b`、`Math.max` 全要改写法；内核只要 double；静态层已能给出同等诊断且报错更早 |
| 运算符处不报错、消费端报 | **部分取** | 我们保留「不禁止 `/`」，但把错误提前到**编译期**的槽位比较 |
| `STRING_TO_UNIT_MAP` 别名表 | **取**（仅宿主侧解析） | `in`/`ft`/`deg`/`rad` 是真实用户输入 |
| 字符串进脚本语法（`"90 deg"`） | **不取** | 字符串不是数，静态层立刻失明 |
| 裸数字 = 槽位期望单位 | **取**（语义与今天一致） | faijs 槽位基单位固定，`expectedUnit` 恒为基单位 |
| 裸数字 = 文档单位 | **不取** | 会让同一份 `.fai.js` 在不同文档里几何不同，破坏自包含与对拍 |
| 文档单位 / 默认单位 | **不取进 faijs**，留在宿主 | 3d_editor 已跑通文本重投影 |
| `tolerantEquals` | **取**（新增小工具） | `1*INCH` 与 `25.4*MM` 的断言需要 |

## 3. 三层职责边界

```
                  ┌───────────── 外部世界 ─────────────┐
  UI 字符串 "90 deg" │  宿主 feature-tree JSON  │  AI tool call
                  └──────┬──────────┬──────────┬───────┘
                         │          │          │
        ═════════════ L1：normalizeDimInput（唯一入口，只在这里认 {value,unit}）═════════════
                         │   产出：基准单位纯数字 + 该槽 DimDecl 校验结果
                         ▼
  .fai.js 源码 ──► parse ──► ② inferDimSpec（向量） ──► ③ checkDimSpec（槽位比较）
                         │                                     │
        ═════════════ L2：量纲向量化（编译期，无运行期对象）══════════════════════════════
                         ▼
                    op 体：纯 number（基准单位）
                         │
                         ▼
                    OCCT / brepkit
```

| 层 | 位置 | 处理什么 | 不处理什么 |
|---|---|---|---|
| **L1** | `lang/host-arg.ts` + 新 `lang/dim-input.ts` | 外部传入的带单位值、字符串单位、别名 | 脚本内部的算术 |
| **L2** | `lang/metadata-extractor.ts` + `units.ts` | `inferDimSpec`、槽位向量比较、rule D/P 退休 | 运行期才知道的值 |
| **L3** | `lang/metadata-extractor.ts`（`checkDim`） | 「不可知」在量纲槽上的处置 | 复合量纲（L2 已解决） |

## 4. L1：外部输入规范化（方案 A）

### 4.1 形态与命名

```ts
/** 脚本/接口面接受的带单位数输入。 */
interface DimInput {
  value: number          // 数值，按 unit 解释
  unit: UnitName         // 'mm' | 'inch' | 'degree' | 'radian' | …
  raw?: string           // 可选：UI 原始输入，仅用于回显，绝不参与运算
}
```

`DimInput` 是**载荷**；在宿主参数/工具调用里它被 `$dim` 标记包一层（`{ $dim: DimInput }`），以便与 `$ref` / `$param` / `$call` / `$expr` 同层判别。脚本面不出现这两者中的任何一个（见 4.5）。

三条命名裁定：

- **`unit` 而不是 `dim`**。`DEGREE` 是单位名，量纲是 `angle`。写成 `{dim:'DEGREE'}` 会让两个概念混在一个字段里，早晚有人写 `{dim:'length', unit:'degree'}`。
- **`value` 是 `number` 不是 `string`**。它一进管道就要参与 double 运算，字符串卖的「精确十进制」在第一个 `*` 就丢。要保原文另给 `raw`。
- **不提供 `{dim, unit}` 冗余版**。量纲可由 `unit` 派生（`UNIT_DIM` 表），冗余字段只会产生「两者冲突时听谁的」这种问题。

### 4.2 四个入口

```js
// ① .fai.js（人 / AI 写代码）—— 表达式形态，dict 不进脚本
const p = cad.revolve(profile, { angle: 90 * DEGREE })
const q = cad.revolve(profile, { angle: 360 })            // 裸数字 = 槽位基单位
```

```json
// ② 宿主 feature-tree / undo 数据
{ "callee": "revolve", "args": { "angle": { "$dim": { "value": 1.5, "unit": "radian" } } } }
// ③ AI / tool call
{ "op": "revolve", "params": { "angle": { "$dim": { "value": 90, "unit": "degree" } } } }
```

```
④ UI 输入框："90 deg" / "1.5 rad" / "2 in" → 宿主解析成 ②
```

`$dim` 前缀沿用 `host-arg.ts` 既有约定（`$ref`/`$param`/`$call`/`$expr`），这样「带单位的值」与「引用」在同一层可判别，且不会与几何参数对象里的普通字段冲突。

### 4.3 归一化函数

```ts
// lang/dim-input.ts
export function normalizeDimInput(
  raw: unknown,
  decl: DimDecl,          // 槽位声明：'length' | 'angle' | … | 'plain'
  where: string,          // 报错定位，如 'revolve.angle'
): number                // 返回基准单位纯数字
```

处理顺序（写死，不猜）：

| 输入 | 行为 | 失败码 |
|---|---|---|
| `number` | `decl === 'plain'` → 原样；量纲槽 → 原样（按基单位读，与脚本面裸数字同口径） | — |
| `{ $dim: { value, unit } }` | `unit` 必须属于 `decl`（`UNIT_DIM[unit] === decl`），`value` 必须有限 → `value * UNIT_SCALE[unit]` | `E_UNIT_UNKNOWN`（未知单位名，列全集）/ `E_DIM_MISMATCH`（单位属于别的量纲） |
| `string` | 走别名表解析（见 4.4），然后同上一行 | 同上 |
| `{ dim, unit }` 且自相矛盾 | 报错，不选边 | `E_ARGS_FORM` |
| `plain` 槽收到带单位的 dict | 报错 | `E_DIM_MISMATCH`（expected plain） |
| 其它（布尔、数组、对象、`null`） | 报错 | `E_ARGS_FORM` |

`value` 非有限（`NaN`/`Infinity`）→ `E_ARGS_FORM`，不进入几何。

### 4.4 别名表

新增 `UNIT_ALIASES: Record<string, UnitName>`，键来自 Onshape 的同名表（这是长期验证过的别名集合）：`m/meter`、`cm/centimeter`、`mm/millimeter`、`in/inch`、`ft/foot`、`yd/yard`、`rad/radian`、`deg/degree`、`g/gram`、`kg/kilogram`。

规则：**大小写不敏感、去首尾空白**；不做前缀模糊（`"mi"` 不猜 `mm` 还是 `inch`），未命中列出全集。

### 4.5 显式不做

- 不在 `.fai.js` 里支持 dict 或字符串单位（静态层会失明，见 §2.4）。
- 不让文档单位影响裸数字的解释（§2.4）。
- 不做「`value` 用字符串参与运算」。
- 不在 op 体内各自接受 dict：归一化只发生一次，op 只见 `number`。

### 4.6 改动文件与测试

| 文件 | 改动 |
|---|---|
| `packages/core/src/lang/dim-input.ts` | **新增**：`DimInput`、`UNIT_ALIASES`、`parseUnitString`、`normalizeDimInput` |
| `packages/core/src/units.ts` | 新增 `tolerantEquals(a, b, tol?)`（`ValueWithUnits` 与基准值两个重载） |
| `packages/core/src/lang/host-arg.ts` | 识别 `$dim`，`HostArg` 联合加一支 |
| `docs/api-contract.md` / `.zh.md` | 新增「带单位的输入」小节（`$dim` 形态、别名表、错误码） |

测试 `test/lang/dim-input.test.ts`（约 12 例）：四种入口同值、`in`/`deg` 别名、大小写空白、单位与槽位不符报 `E_DIM_MISMATCH`、未知单位报 `E_UNIT_UNKNOWN` 且列全集、`plain` 槽收带单位值报错、`NaN`/`Infinity` 报 `E_ARGS_FORM`、`{dim,unit}` 自相矛盾报 `E_ARGS_FORM`、`raw` 不参与运算、`tolerantEquals` 的 `1*INCH == 25.4*MM`。

## 5. L2：量纲向量化

### 5.1 类型替换

```ts
// 之前
type DimEnv = Map<string, DimName | 'bare'>
function inferDim(node, env?): DimName | 'bare' | null

// 之后
type DimSpecValue = UnitSpec | 'bare' | null     // 'bare' = 已知无量纲 {}；null = 不可知
type DimEnv = Map<string, UnitSpec | 'bare'>
function inferDimSpec(node, env?): DimSpecValue
```

`DimDecl` **保持不变**（槽位声明仍写 `'length'` / `'angle'` / `'plain'`），比较时用 `specOfDim(decl)` 转成向量；`'plain'` 对应空 spec `{}`。

### 5.2 运算符规则表（新规则，取代特例）

| 运算 | 今天 | 向量化后 |
|---|---|---|
| `a * b` | bare×dim→dim；dim×dim→**null** | 指数**相加**；`number × dim` 仍为 dim；全抵消→`'bare'` |
| `a / b` | 同 dim→bare；dim/bare→dim；bare/dim→**null** | 指数**相减**；`bare / angle → {angle:-1}` |
| `a ** n` | rule P：n 必须无量纲；结果→null | `spec × n`（n 必须是无量纲、可折叠常数）；负指数合法 |
| `a + b` / `a - b` | 相等→其一；不等→`'mismatch'`；含 null→null | 向量**逐分量相等**，否则 `'mismatch'`；`bare + dim` 仍交 rule B 处理 |
| `a % b` | rule D 覆盖 | 与 `/` 同：右操作数须无量纲，结果取左侧 spec |
| 比较运算 | `'bare'` | `'bare'`（不变） |
| 其它（`&&`/`??`/`?:`） | null | `?:` 取两侧并集（同则返回，异则 null）；其余 null |

### 5.3 槽位比较与错误文案

```ts
const expected = specOfDim(decl)      // 'plain' → {}
const actual   = inferDimSpec(node, ctx.dimEnv)
// bare 仍走既有 E_DIM_BARE_NUMBER 警告分支（不变）
// 向量不等 → E_DIM_MISMATCH
```

文案改成能自带向量的形式，同时保留人类可读部分：

```
E_DIM_MISMATCH: expected angle ({angle:1}), got 1/angle ({angle:-1}), at "angle"
hint: 角度直接写 `90 * DEGREE`；`1/DEGREE` 是角度倒数，不是角度
```

既有断言都用 `toThrow(/E_DIM_MISMATCH/)`，前缀不变，因此**不需要改存量测试**。

### 5.4 单位常量为什么不用改运行期

`DEGREE` 在脚本面就是数字 `1`，`90 * DEGREE` 在运行期是 `90`——这个不变。量纲由静态层通过 `SCRIPT_UNIT_NAMES` / `SCRIPT_UNIT_TO_NAME` / `UNIT_DIM` 识别（今天已是这条路），L2 只是把「返回 `DimName`」换成「返回 `specOfDim(UNIT_DIM[name])`」。

这是本方案与 Onshape 最本质的差别，也是它能零运行期开销的原因：**量纲是编译期事实，值永远是基准单位纯数字**。

### 5.5 rule D / rule P 退休

L2 上线同一批删除三处特例，并把它们的测试改写成向量化断言（同样输入仍必须报错，只是错误来源从「语法形态」变成「向量不等」）：

| 规则 | 今天拦什么 | 退休后由谁拦 |
|---|---|---|
| rule D（`/`、`%=` 除数带量纲） | `bare / dim`、`unknown / dim` | 槽位向量比较：`{angle:-1} ≠ {angle:1}` |
| rule P（`**` 指数带量纲） | `(10*MM) ** (2*MM)` | `n` 必须无量纲 → 同一条向量判据 |
| `inferDim('*')` 的 `null` 分支 | `mm*mm` 放行 | 指数相加得 `{length:2}` |

**保留不动的**：rule B（`+`/`-` 一侧裸数字一侧带量纲）、0 折叠例外、数组逐元素判、角度 π 改写与 `E_RADIAN_INFERRED`。

### 5.6 兼容性与迁移

- 存量脚本不需要改：`90 * DEGREE`、裸 `90`、`Math.PI/2` 三种写法语义与今天完全一致（前两种本来就对，第三种靠既有改写机制）。
- `dimEnv` 类型变化影响三处读点（`inferDim` 递归、`checkDim`、变量声明填充），全部在同一个文件内，无外部 API 变化。
- 唯一可见变化：**原本静默放行的 `bare/dim`、`dim*dim` 现在会报 `E_DIM_MISMATCH`**，这正是目的。需要按 §9 的顺序先跑一遍真实脚本测量。

### 5.7 改动文件与测试

| 文件 | 改动 |
|---|---|
| `packages/core/src/lang/metadata-extractor.ts` | `inferDim` → `inferDimSpec`；`checkDim` 改向量比较；删除 rule D / rule P 分支；`dimEnv` 类型 |
| `packages/core/src/units.ts` | 新增 `specOfDim` 已存在，补 `specEquals` / `specMul` / `specDiv` / `specPow` / `specToText`（`{angle:1}` 这类打印） |
| `docs/api-contract.md` / `.zh.md` | 量纲章节补「向量」表述与错误文案 |

测试：`test/lang/dim-vector.test.ts`（约 18 例）——`*` 复合、`/` 倒数、`**` 负指数、`+` 向量不等、槽位向量比较的报错文案、`bare` 分支不变、0 例外、数组逐元素；`test/lang/operator-dim-semantics.test.ts` 改写原 rule D/P 用例；`test/api/revolve-angle-units.test.ts` 全绿（回归）。

## 6. L3：收紧 R5（先测量，再定级别）

### 6.1 「不可知」的九个来源

`inferDimSpec` 返回 `null` 的全部成因（按 AST 类型）：

| # | 成因 | 例子 | 归因 |
|---|---|---|---|
| 1 | 变量来自内核计算 | `const v = cad.volume(s); cad.box(v,v,v)` | C 真运行期 |
| 2 | 成员 / 索引访问 | `params.thickness`、`a[0]`、`p.radius` | C |
| 3 | 函数形参 | `function f(a) { cad.box(a,a,a) }` | C |
| 4 | 源头不可知的传播 | `const a = f(); const b = a*2; cad.box(b)` | C（传播） |
| 5 | 复合量纲 | `(20*MM)*(30*MM)` 进 `length` 槽 | B（L2 解决） |
| 6 | 倒数 / 异类相除 | `x / RADIAN` | B（L2 解决） |
| 7 | 加减里一侧不可知 | `a + 10*MM` | B（随 #4） |
| 8 | 条件 / 逻辑 / 模板 | `cond ? a : b`、`` `${n} mm` `` | B（可做，`?:` 取并集） |
| 9 | 非数字字面量 | `angle: "45"`、`angle: true` | A 类型错（应由 `E_ARGS_FORM` 报） |

**#9 不是量纲问题**，不该靠 L3 兜：字符串/布尔/几何引用落到数值槽，应该在更早的形态校验里拒掉。这条可以随 L1 顺带补（`E_ARGS_FORM`）。

### 6.2 `E_DIM_UNKNOWN` 与三条逃生口

C 类不能「一律报错」，否则用户只会学会「看到就加 `* 1`」。规则改为：**不可知必须在该槽位被显式交代**，三条逃生口任选其一：

| 逃生口 | 写法 | 机制 |
|---|---|---|
| ① 带单位 | `cad.box(side * MM, ...)` | `unknown * dim` → `dim`，自动已知 |
| ② 显式断言 | `asLength(params.thickness)` / `asAngle(x)` | 新增两个纯标记函数，静态层认它返回 `specOfDim` |
| ③ 声明 | `function f(a: angle)`、`// @param thickness length` | 让 `dimEnv` 有值可读，C 类降为已知 |

错误文案必须给出三条出路：

```
E_DIM_UNKNOWN: `params.thickness` at slot "depth" has no statically known dimension.
  Write `params.thickness * MM`, wrap it as `asLength(params.thickness)`,
  or declare the source (`function f(thickness: length)`).
```

### 6.3 三条豁免（保持既有裁决）

- **`plain` 槽不查**（`segments` / `ccw` / `count` 本无量纲）；
- **折叠为 0 例外**照旧（`angles: [tilt, 0, 0]` 的那个 0）；
- **数组逐元素**判（已有，不要退回「只看首元素」）。

### 6.4 先测量再定级别

`1_87` 那 9 件脚本里，「从 STEP 读出的量再喂回 op」的行几乎全是 C 类。所以 L3 分两步落地：

1. **测量 lint**：在 `checkDim` 加一个可选 hook（环境变量或 `debug` 选项），把「量纲槽 × 不可知」逐条打印 `文件:行号:槽位:表达式`。对 `faijs-step/1_87` 的 9 件 + `packages/fixtures` 全跑一遍，得到真实分布。
2. **定级别**：命中若能靠①②③自然消除（预期大多数），直接上 `error`；若大量命中确实数据驱动、且③无法覆盖，则先 `warn` 观察一轮，同时把①做成最省事的写法（`const t = params.thickness * MM` 之后，`t` 的所有下游用法自动已知）。

### 6.5 改动文件与测试

| 文件 | 改动 |
|---|---|
| `packages/core/src/lang/metadata-extractor.ts` | `checkDim` 的 R5 分支按 `decl` 分级；`asLength`/`asAngle` 识别；`?:` 取并集 |
| `packages/core/src/api/assert.ts`（或新 `lang/type-assert.ts`） | `asLength` / `asAngle` 标记函数 |
| `docs/api-contract.md` / `.zh.md` | 「不可知」章节：三条逃生口 + 豁免清单 |

测试 `test/lang/dim-unknown-policy.test.ts`（约 10 例）：内核返回值进 `length` 槽报 `E_DIM_UNKNOWN`、`* MM` 通过、`asLength()` 通过、`function f(a: angle)` 通过、`plain` 槽不报、0 例外不报、数组逐元素定位、`?:` 两侧同 spec 通过。

## 7. 自检：错误在哪一层被拦

| 输入 | 今天 | L1 | L2 | L3 |
|---|---|---|---|---|
| `98.5524 / RADIAN` | rule D 拦（形态） | 管不到 | **拦住**（`{angle:-1}` ≠ `{angle:1}`） | — |
| `const k = RADIAN; x / k` | **漏** | 管不到 | **拦住** | — |
| `(20*MM)*(30*MM)` 进 `length` 槽 | **漏** | 管不到 | **拦住**（`{length:2}`） | — |
| `{value:45, unit:'inch'}` 进角度槽 | — | **拦住** | 拦住 | — |
| `"45 deg"` 进角度槽（UI 入口） | — | **拦住/转换** | — | — |
| `cad.volume(s)` 进 `length` 槽 | **漏** | 管不到 | 仍不可知 | **拦住**（`E_DIM_UNKNOWN`） |
| `angle: "45"` | 漏（落 R5） | 拦（`E_ARGS_FORM`） | — | — |

## 8. 落地顺序与提交计划

| 批次 | 内容 | 依赖 | 预计改动 |
|---|---|---|---|
| **L1** | `dim-input.ts` + `$dim` + 别名表 + `tolerantEquals` + 契约文档 | 无 | ~250 行 + 12 例 |
| **L2** | `inferDimSpec` + 向量运算 + 槽位比较 + rule D/P 退休 | 无（与 L1 并行） | ~300 行 + 18 例（含改写） |
| **L3-a** | 测量 lint（只打印，不改语义） | L2 | ~40 行 |
| **L3-b** | `E_DIM_UNKNOWN` + 三条逃生口 + `?:` 并集 | L3-a 的测量结果 | ~120 行 + 10 例 |

每批一个可 push 的提交，文档与该批代码同一提交（含 `docs/api-contract` 的双语对与 `docs/ops-api-inventory` 重新生成）。

## 9. 显式不做

- 不把 `ValueWithUnits` 做成运行期类型（§2.4）。
- 不让文档单位影响裸数字解释；文档单位留给宿主做文本重投影。
- 不在脚本语法里支持字符串单位或 dict。
- 不改 `paramDims` 的声明形态（仍写 `'length'` / `'angle'` / `'plain'`）。
- 不引入 `retDim`（op 返回值量纲表）——那是 C 类里最大的一块，需要逐 op 标注，单独立项。
- 不动 `E_DIM_BARE_NUMBER` 的警告级别与判据（R2 已拍板）。
- 不动角度 π 改写与 `E_RADIAN_INFERRED` 的启发式。

## 10. 验收线

1. §7 那张表里所有「今天漏」的行，在对应层变成**带码的报错**，且测试逐个钉住。
2. rule D / rule P 删除后，它们原有的**每一条**用例仍必须被拦截（改写成向量化断言，不得删测试）。
3. 存量脚本零改动全绿：`faijs-step/1_87` 的 9 件 EQUIVALENT 复跑不变（这批脚本的 `angle` 都写 `* DEGREE` 或裸度数）。
4. `E_DIM_MISMATCH` 的文案必须同时给出「期望向量 / 实际向量 / 正确写法」三样。
5. `docs/api-contract` 双语对、`ops-api-inventory --check`、`verify-md-wrap`、`verify-export-jsdoc` 全过。
6. L3-b 上线前的测量报告入库（哪些行命中、各自用哪条逃生口消掉）。

## 11. 取数方式（可复现）

| 数字 | 来源 |
|---|---|
| `98.5524 / RADIAN → 1.72`、`−2.59 mm³ / 13 面` | `e263fbe6` 提交说明里的实测记录 |
| `inferDim` 返回 `null` 的各分支 | `packages/core/src/lang/metadata-extractor.ts` 的 `inferDim` 与 `checkDim`（R5 分支） |
| `DimName` 六项、`UnitSpec` 结构与 `AREA/VOLUME` 常量 | `packages/core/src/units.ts` |
| Onshape 运算符与 `STRING_TO_UNIT_MAP`、`evaluateExpression` | `onshape-std-library-mirror/units.fs`；字符串切分见 `lookupTablePath.fs` |
| 两级单位设置与往返守卫（24/200 不精确） | `3d_editor/packages/app/src/stores/core/unit-store.ts`、`apply-unit-switch.ts`、`weapp/src/core/reproject-to-units.ts` |
| `revolve.angle` 度制与 `E_ANGLE_OUT_OF_RANGE` | `packages/core/src/api/revolve.ts`、`test/api/revolve-angle-units.test.ts` |
| 复跑：`npx vitest run test/lang test/api`（在 `packages/core` 下） | 本仓 |