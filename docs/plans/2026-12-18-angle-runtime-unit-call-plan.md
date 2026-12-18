# 默认弧度迁移与角度单位调用语法：设计与实施计划

> 2026-12-18｜状态：待实施（方案文档，本文件不改代码）
> 口径变更：原计划保留“默认度 + 运行时 Angle 值”；本版按已确认的**默认弧度**口径重写。faijs 脚本、JS `Math.*`、OCCT 内核统一使用弧度，角度单位问题从“跨边界换算”收敛为“入口处标注单位”。
> 范围：`@faicad/faijs` core 单位系统、`metadata-extractor` 静态判定、`cad-runtime` 全局注册、L3 API 角度参数、BREP 内核适配层，以及仓库内脚本/测试/文档的迁移。
> 相关代码：`packages/core/src/units.ts`、`packages/core/src/lang/{metadata-extractor,radian-wrap,script-units,security-scanner,static-args}.ts`、`packages/core/src/cad-runtime/{runtime,interp/eval-expr,interp/env}.ts`、`packages/core/src/api/` 下各角度槽 op、`packages/core/src/occt-kernel/occt-primitives.ts`。

---

## §1 需求与结论

### 1.1 用户需求

1. 新增调用语法 `DEGREE(59)`、`RADIAN(x)`，替代容易写错的 `59 * DEGREE`；旧写法 `59 * DEGREE` 暂时兼容保留。
2. 角度/弧度的换算放到运行时由 `DEGREE`/`RADIAN` 展开，parser 不参与单位数值换算。
3. **把 faijs 的默认角度单位也改成弧度**，与 JS `Math.*`、OCCT 统一，消除“角度槽按度、Math 按弧度、内核再转回弧度”的多重语义。
4. 对仓库内既有代码做一次迁移，尽量机械化、可验证、可回退。

### 1.2 方案结论

1. **角度基准单位改为弧度**：`UNIT_SCALE.angle` 以 radian 为基；脚本默认角度单位、所有 `angle` 参数槽、op 内部计算、B-Rep/OCCT 边界统一为弧度。`Math.tan(5.9)` 与 `cad.revolve(..., { angle: 5.9 })` 都是 5.9 rad。
2. **`DEGREE(x)` 返回 `x * π/180` 的弧度数值；`RADIAN(x)` 返回 `x` 的弧度数值**。两者是运行时函数，parser 只做语法放行与量纲标注（结果类型为 angle），不折叠数值、不做单位转换、不做弧度猜测、不生成 `radianWraps` 源码改写。
3. **不再需要运行时 `Angle` 包装对象**：弧度是角度运算的自然单位，`DEGREE(30) + DEGREE(15)`、`DEGREE(30) * 2`、`Math.tan(DEGREE(59))` 在普通数值语义下天然正确，嵌套运算不再有“标签丢失后按度解释”的 57.3× 风险。原计划中的 `Angle`、`valueOf`、`E_ANGLE_ARITH` 均取消。
4. **`DEGREE`/`RADIAN` 作为可调用数值常量兼容旧写法**：
   - 新基准下 `DEGREE` 的数值为 `π/180`，`RADIAN` 的数值为 `1`（均为弧度基准）。
   - `90 * DEGREE` 从旧语义“90 度”变成“90 × π/180 弧度”，物理角度不变；`x * RADIAN` 同样保持物理角度不变。
   - `Math.tan(59 * DEGREE)` 旧坑自动消失（现在是正确的 tan(59°)）。
   - `DEGREE(59)` 与 `59 * DEGREE` 两种写法同时可用；推荐调用形式。
5. **旧裸数字角度（如 `angle: 90`）是本次唯一的语义破坏点**：迁移后按弧度解释为 90 rad。仓库内通过批量迁移脚本改为 `DEGREE(90)`；无法立即改写的旧脚本可在文件头加 `cad.setUnits({ angle: 'degree' })` 恢复按度解释。外部调用方需大版本说明。
6. **删除猜弧度/双向换算机制**：`isRadianByValue`、`looksLikePiMultiple`、`isRadianSource`、`radianWraps`、`angleSlotToRadians`/`angleSlotToDegrees` 全部删除；`Math.atan2`/`asin`/`acos` 返回弧度可直接进角度槽；`toRadians(...)` 结果可直接进角度槽，`toDegrees(...)` 结果不再算 angle 量纲（仅用于显示/输出）。

---

## §2 对外形态（调用方视角）

### 2.1 新语法与数值语义

```js
const a = DEGREE(59)              // 运行时 59 * Math.PI / 180，单位弧度
const b = RADIAN(Math.PI / 2)     // 运行时 Math.PI / 2，单位弧度
const c = DEGREE(45 + 30)         // 运行时 75 * Math.PI / 180

Math.tan(DEGREE(59))              // tan(59°) → 正确
Math.tan(59 * DEGREE)             // 同为 tan(59°) → 兼容写法也正确
Math.tan(5.9)                     // 5.9 rad（JS 原生语义）

DEGREE(30) + DEGREE(15)           // π/6 + π/12 = π/4 rad，直接可用
cad.rotate(part, DEGREE(90))      // 角度槽取弧度数值
cad.rotate(part, Math.PI / 2)     // 同样是 90°，裸弧度直接可用
cad.rotate(part, Math.atan2(1, 2))// atan2 结果是弧度，直接可用
cad.rotate(part, toRadians(90))   // toRadians 结果可直接用
cad.rotate(part, toDegrees(Math.PI / 2)) // 不推荐：90 是度数值，进角度槽会被当作 90 rad
```

- `DEGREE(x)`/`RADIAN(x)` 只接受有限数值；非 number 或 `NaN`/`Infinity` 抛 `E_ANGLE_ARG`。
- 返回值是普通 JS number（弧度）；没有 `.rad`/`.deg` 属性。需要格式化显示时用 `toDegrees(angleRad)`。
- `Math.sin/cos/tan` 等继续按 JS 标准接收弧度，新语法与它们直接对齐。

### 2.2 默认弧度后的统一规则

| 场景 | 单位与行为 |
|:--|:--|
| faijs 角度参数槽（裸数字） | **弧度**，如 `angle: 5.9` = 5.9 rad |
| `cad.revolve` 默认角度/范围检查 | 默认 2π，允许范围 `|angle| <= 2π + ε` |
| JS `Math.tan/sin/cos/atan2` | 弧度（JS 标准语义） |
| `DEGREE(x)` | 返回 `x * π/180` 弧度 |
| `RADIAN(x)` | 返回 `x` 弧度 |
| `59 * DEGREE` / `x * RADIAN` | 旧兼容：常量随基准切换，物理角度不变 |
| `Math.PI / 2` 直接写进角度槽 | 弧度 π/2，正确；不再需要源码包装 |
| `cad.setUnits({ angle: 'degree' })` | 角度槽裸数字按度解释，静态层包成 `* DEGREE` |
| 返回对象中的 `startDeg`/`endDeg` 等含 `Deg` 字段 | 保持度制输出，不随本次改变；字段名即单位说明 |
| `toRadians(x)` | 输入度值 → 输出弧度值；输出可直接进角度槽 |
| `toDegrees(x)` | 输入弧度值 → 输出度值；输出不可直接进角度槽（静态拒绝/提示） |

### 2.3 兼容性承诺与破坏性说明

**继续兼容：**

- 所有显式使用 `* DEGREE`、`* RADIAN` 的脚本源码不变、物理几何不变（常量数值随基准切换）。
- 角度槽里的 `Math.PI` 表达式源码不变、结果不变（不再被 `radianWraps` 改写）。
- `cad.setUnits({ angle: 'degree' })` 的脚本保持按度解释裸数字；`cad.setUnits({ angle: 'radian' })` 保持按弧度解释。
- `toDegrees(...)`/`toRadians(...)` 函数本身保留，前者只用于显示/宿主输出，后者结果可用于角度槽。

**明确破坏（一次性迁移）：**

- 没有 `setUnits({ angle: 'degree' })` 且角度槽写裸数字的脚本：`angle: 90` 从 90° 变为 90 rad（多数会被范围检查拦下或明显变形，不会静默变成错误角度）。需改为 `DEGREE(90)` 或加 `cad.setUnits({ angle: 'degree' })`。
- 脚本中把 `toDegrees(...)` 结果直接填入角度槽的写法：语义变为“度数值按弧度用”，需删掉 `toDegrees` 或改回弧度来源。
- 宿主/TS 直接调用 op 函数并传度数的调用方：参数语义统一改为弧度，需随大版本迁移。
- 旧 `.fai.js` 里依赖 `angleSlotToDegrees` 数值小数点启发式猜弧度的裸数/隐式行为：取消，统一按弧度（或在 `setUnits degree` 下统一按度）。

---

## §3 现状盘点（已核实）

| 现状 | 位置/事实 | 对方案的影响 |
|:--|:--|:--|
| 脚本角度基准是**度** | `units.ts`：`UNIT_SCALE.angle` 以 degree 为基（`radian: 180/Math.PI`）；`DEGREE = 1`，`RADIAN = 180/Math.PI`；`BASE_UNITS.angle = 'degree'` | 需切换基准、常量值、`ValueWithUnits` 的 angle 基单位；两处都改才能保证 `* DEGREE` 兼容语义正确 |
| 脚本单位是**纯数字** | `units.ts#SCRIPT_UNIT_CONSTANTS`；`runtime.ts` 挂到 `globalThis`；`SCRIPT_ANGLE_CONVERSIONS` 注册 `toDegrees`/`toRadians` | `DEGREE`/`RADIAN` 升级为可调用函数对象并带 `valueOf()` 兼容旧乘法；执行后端已支持调用全局函数 |
| 静态折叠单位标识符 | `metadata-extractor.ts#tryFoldConstExpr`：`Identifier` 命中 `SCRIPT_UNIT_NAMES` 折叠成 `UNIT_SCALE[unitName]` 并置 `usedUnit`；`parseGlobalIdentArg` 折叠单位常量；`parseValueExpr` 的 `CallExpression` 白名单分支返回 `expr-ref` | 基准切换后标识符折叠自动得到新值（`DEGREE=π/180`）；`DEGREE(59)` 调用保持 `expr-ref`，不能被折叠成数字 |
| 静态量纲与弧度启发式 | `inferDim` 只识别 `toDegrees`/`toRadians`/`Math.atan2` 等；`checkDim` 对裸数字告警、按小数位猜弧度（`isRadianByValue`）、把 `Math.PI` 源登记 `radianWraps`；`applyRadianWraps` 在执行前改源码 | 默认弧度后这些机制全部失效/冗余：删除猜测与改写；`Math.PI`、`Math.atan2`、`toRadians` 结果直接视为弧度可入角度槽；`toDegrees` 翻转为不可入槽哨兵 |
| 变量量纲环境只收部分表达式 | `metadata-extractor.ts` 变量声明处：非 `CallExpression`（或 `mathRadianFn`/`toRadians`）才 `inferDim` 写入 `dimEnv` | 需把 `DEGREE(...)`/`RADIAN(...)` 调用加入 angle 量纲记录，保证 `const a = DEGREE(59); cad.rotate(p, a)` 可被追踪 |
| 角度转换分散且混用度/弧度 | `api/transform.ts` 中 `(angles * Math.PI) / 180`；`api/revolve.ts` 用 `angleSlotToDegrees` 后传 `kernel.revolveVec(..., angleDeg)`，`occt-primitives.ts#revolveVec` 再 `rad(angleDeg)`；`draft`/`chamferDistAngle`/`solid-offset` 等仍带 `angleDeg` 命名；`angleSlotToRadians` 被 `boolean.ts`、`profile.ts`、`sketch/op.ts` 等调用 | 统一改为弧度直通：API 不再按度换算、内核不再二次转换，删除 `angleSlotTo*` 和分散 `* Math.PI / 180` |
| 角度槽 op 清单（`paramDims` angle） | `api/chamfer.ts`（`angle`）、`api/draft.ts`（`angleDeg`）、`api/primitives.ts`（`angle`）、`api/punch-hole.ts`（`draftAngle`）、`api/replicate.ts`（`angleStep`）、`api/revolve.ts`（`angle`）、`api/transform.ts`（`angles`）、`api/curve-sketch/index.ts`（`startAngle`/`endAngle`）、`api/generated/topology.ts`（`rotate.angle`）、`api/solid-offset/index.ts`（`angleDeg`）、`api/surface/arg-spec.ts`（`angle`）；另有 `api/profile.ts` 弧段角度、`sketch/op.ts`、`api/boolean.ts` `simplifyAngularTolerance` | 全部按弧度语义接入；标量、数组、对象内嵌角度分别处理；逐个建几何对照测试 |
| 脚本单元配置映射 | `lang/script-units.ts`：基准为度时 `UNIT_SCRIPT_CONSTANT` 为 `degree: null`、`radian: 'RADIAN'`；`DEFAULT_SCRIPT_UNIT.angle = 'degree'` | 基准切换后翻转为 `radian: null`、`degree: 'DEGREE'`，默认改为 `'radian'`；`cad.setUnits({angle:'degree'})` 继续可用 |
| 输出中包含度字段 | `cad.sections` 等返回 `startDeg`/`endDeg` 等带 `Deg` 后缀字段；`docs/ops-api-inventory` 有大量度制描述 | 输入统一弧度，但带 `Deg` 命名的输出字段保持度制并明确说明，不在本次静默翻转 |
| 执行后端与 JS 语义 | `interp/eval-expr.ts`：`Identifier` 从 `S4_SAFE_GLOBALS` 取 `globalThis`，`CallExpression` 支持调用原生函数，`BinaryExpression` 按 JS 数值运算；VM 后端同源 | `DEGREE`/`RADIAN` 注册为全局函数对象后，两后端调用与 `valueOf` 乘法行为一致；纯 number 不需要对象序列化 |
| 现有测试 | `test/units.test.ts`、`test/angle-unit-guess.test.ts`、`test/api/revolve-angle-units.test.ts`、`test/lang/{angle-conversion,dimension-check,dimension-warning-and-radian,math-angle-dim,units-default-api,operator-dim-semantics}.test.ts` 等 | 不少测试固化的是旧“默认度/猜弧度”语义，需要按新口径改写；先保留几何结果基线，再切换单位断言 |

### 3.1 迁移规模粗估（基于当前工作区扫描）

| 项目 | 数量 | 说明 |
|:--|:--|:--|
| faijs 仓库 `.fai.js` | 80 个 | 含 62 处 `* DEGREE`、0 处 `RADIAN` |
| faijs-step 仓库 `.fai.js` | 78 个 | 含 581 处 `* DEGREE`、1 处 `RADIAN`（40 个逆向案例主体多为显式单位，预期基本不改源码） |
| 含裸数字角度字段的 `.fai.js` | 35 / 158 个（双仓库合计） | 需要 codemod 或 `setUnits({angle:'degree'})` 过渡 |
| 含裸数字角度字段的 TS 测试文件 | 57 / 701 个 | 其中 44 个测试文件涉及 `rotate`/`revolve`；需逐批迁移断言与宿主调用 |
| `toDegrees` / `toRadians` 引用 | faijs 仓库约 26 / 32 处（含测试、文档） | 需核对用途，区分显示与入槽 |
| API 源码中 `degrees`/`angleDeg` 文案 | 约 202 处 | 更新 JSDoc、参数说明、默认值描述与生成物 |

---

## §4 目标设计

### 4.1 单位系统（`units.ts`）

- `UNIT_SCALE.angle` 改为以弧度为基：
  - `radian: 1`
  - `degree: Math.PI / 180`
  - 其他角度单位按 radians-per-unit 相应改写（若有）。
- `BASE_UNITS.angle = 'radian'`；`DEFAULT_SCRIPT_UNIT.angle = 'radian'`。
- `ValueWithUnits` 的 `angle` 基准值改存弧度：`units.radian(v)` 存 `v`，`units.degree(v)` 存 `v * Math.PI / 180`；`toRadians`/`toDegrees` 对外接口语义不变（前者度→弧，后者弧→度）。同步检查任何依赖 `BASE_UNITS.angle` 的序列化/编解码逻辑。
- 统一度数↔弧度公式为唯一常量 `DEG_TO_RAD = Math.PI / 180`，避免 `fromBase` 除法与 `* Math.PI/180` 两套写法产生末位 ulp 差异；兼容回归以几何容差为准。
- 脚本全局常量与函数：
  - `DEGREE`：可调用对象，`DEGREE(x)` 返回 `x * DEG_TO_RAD`；`valueOf()` 返回 `DEG_TO_RAD`（使 `90 * DEGREE` 在表达式中等于 `90 * π/180`）。
  - `RADIAN`：可调用对象，`RADIAN(x)` 返回 `x`；`valueOf()` 返回 `1`（旧 `x * RADIAN` 保持原物理角度）。
  - 保留 `toDegrees`/`toRadians` 为普通函数；`toRadians(90) === π/2`，`toDegrees(Math.PI/2) === 90`。
  - 入参校验：`DEGREE`/`RADIAN` 仅接受有限 `number`（`typeof === 'number'` 且 `Number.isFinite`），失败抛 `E_ANGLE_ARG`；不接受数组/对象/字符串。

### 4.2 静态层（parser / metadata-extractor）

**不做（从旧实现删除）：

- `isRadianByValue`、`looksLikePiMultiple` 的小数位/π 倍数猜弧度；
- `isRadianSource` 对 `Math.PI` 表达式的识别与 `radianWraps` 源码改写；
- `applyRadianWraps` 及其执行前的文本拼接；
- 按 `setUnits` 以外的任何“度→弧度”数值推断或转换（`setUnits({angle:'degree'})` 的显式包裹保留，映射改为 `* DEGREE`）。

**保留/新增：**

1. **语法放行**：`DEGREE(...)`、`RADIAN(...)` 作为白名单调用表达式解析为 `expr-ref`（沿用 `isExprWhitelist` 的 `CallExpression` 分支）；`DEGREE`/`RADIAN` 保留名不可被脚本重定义；`collectExprIdentifiers` 视其为安全全局，不计入外部依赖。
2. **量纲标注**：
   - `inferDim`：`CallExpression` 且 callee 为 `DEGREE`/`RADIAN` → `'angle'`；
   - 变量声明处将 `const a = DEGREE(59)` / `RADIAN(x)` 的量纲写入 `dimEnv`；
   - `Math.atan2/asin/acos/atan` 返回值视为弧度角度（`angle` 量纲或 angle-compatible）；`toRadians(...)` 结果同样可入角度槽；
   - `toDegrees(...)` 结果翻转为 `DEGREE_VALUE` 哨兵（非 angle），进入角度槽时静态拒绝/提示：`toDegrees` 只用于显示，不要填回角度参数。
3. **角度槽检查（`checkDim`）**：
   - 期望 angle 的实参为普通数值（字面量、变量、`Math.PI` 表达式）时按**弧度**接受，不再发“裸数字按度”的告警与包装；没有默认单位转换时无需改写；
   - 位置若已声明 `cad.setUnits({ angle: 'degree' })`，按脚本单位配置给未显式标注的数值/表达式包上 `* DEGREE`（新常量已是 π/180，结果正确）；显式 `DEGREE(...)`/`RADIAN(...)` 不再二次包裹；
   - 数组/对象中的嵌套角度字段递归走同一规则（现有数组逐元素路径保留，补对象/弧段字段测试）；
   - 对 `toDegrees(...)` 直接入角度槽报错/提示（错误码沿用 `E_DIM_MISMATCH` 或新 `E_DEGREE_VALUE`，文案给出“去掉 toDegrees 或改回弧度来源”）。
4. **不再允许的行为**：
   - `DEGREE(30) + DEGREE(15)` 允许（结果为弧度数值）；不设 `E_ANGLE_ARITH`；
   - 任何“把裸数字按度数转换后返回角度值”的隐式行为取消（除非脚本显式 `setUnits({angle:'degree'})`）。
5. **实参/持久化**：
   - `parseGlobalIdentArg` 对 `DEGREE`/`RADIAN` 的调用形式不得当作单位标识符折叠；`tryFoldConstExpr` 对 `CallExpression` 不扩展折叠；
   - 参数编辑/Plan/预览/写回链路保留源码文本 `DEGREE(59)`，`computed`/`usedUnit` 标记按现有机制处理；`parseLiteralValue` 等静态求值路径对调用表达式退化为 `expr-ref`；
   - 静态 `check()` 不执行 `DEGREE/RADIAN` 求值，只判类型。

### 4.3 API 与内核边界

- **所有角度槽语义统一为弧度**：`paramDims` 中 angle 槽仍保留量纲标注，但不再做度→弧归一化；op 入口拿到 number 直接作为弧度使用。
  - 清单：`api/chamfer.ts`、`api/draft.ts`、`api/primitives.ts`、`api/punch-hole.ts`、`api/replicate.ts`、`api/revolve.ts`、`api/transform.ts`、`api/curve-sketch/index.ts`、`api/generated/topology.ts`、`api/solid-offset/index.ts`、`api/surface/arg-spec.ts`、`api/profile.ts` 弧段、`sketch/op.ts`、`api/boolean.ts` 的 `simplifyAngularTolerance`。
- 删除 API 内所有 `angleSlotToRadians` / `angleSlotToDegrees` 调用与手写 `* Math.PI / 180` / `/ 180 * Math.PI`：
  - `api/transform.ts`：直接使用传入的弧度角度；
  - `api/revolve.ts`：角度默认值改为 `2 * Math.PI`，范围判断按 `2π + eps`；kernel 调用改传弧度；
  - `api/profile.ts`、`sketch/op.ts`、`api/boolean.ts`：弧参数/角度约束按弧度处理，内部不再转换；
  - 其他 op 按清单逐个核对。
- **内核适配统一**：
  - `occt-kernel/occt-primitives.ts` 的 `revolveVec`、`draft`、`chamferDistAngle` 等签名统一为弧度（`angleRad`），删除 `rad(angleDeg)` 或仅在第三方接口确实要求度的地方保留一层显式转换并注明；
  - `api/*` 与底层 brep 接口中的 `angleDeg` 命名统一改 `angleRad`，避免遗留度语义；
  - `geometry2d` 内部 `DEG2RAD/RAD2DEG` 仅限该模块内部使用，不再向 op 层暴露度参数。
- **输出契约**：返回对象中已带 `Deg` 后缀的字段（如 `cad.sections` 的 `startDeg`/`endDeg`）维持度值输出与命名，不做静默切换；如需弧度，另外设计 `startRad`/`endRad` 或统一迁移项，本次只写清说明与测试。

### 4.4 `cad.setUnits` 与脚本默认单位

- `lang/script-units.ts`：
  - `DEFAULT_SCRIPT_UNIT.angle = 'radian'`；
  - `UNIT_SCRIPT_CONSTANT`：`radian: null`（基准，无包裹）、`degree: 'DEGREE'`；
  - `cad.setUnits({ angle: 'degree' })`：后续所有裸数字/无单位表达式写入角度槽时包 `* DEGREE`（常量 π/180），旧脚本行为保持；
  - `cad.setUnits({ angle: 'radian' })`：等价默认，不包裹；显式 `DEGREE(x)`/`RADIAN(x)` 不受脚本默认影响（自身已决定单位）。
- 兼容提示：旧脚本迁移期间可在文件头加 `// angle unit: degree` 类似的说明（如已有工作区规范则沿用），但代码层唯一机制是 `cad.setUnits({ angle: 'degree' })`；不新增按文件扩展名/魔数猜测的机制。
- 长度单位、质量等其他量纲保持不变；只切换 angle 基准与默认。

### 4.5 迁移与兼容策略

- **显式单位脚本零改动**：`* DEGREE`、`* RADIAN`、`Math.PI` 表达式、`Math.atan2` 等保持正确；不要求改动。
- **裸数字脚本**：
  1. 首选自动迁移：用 op 元数据 `paramDims`（angle 槽）与已知角度字段（`profile` 弧段、`sketch` 约束、`curve-sketch` 起止角等）对 `.fai.js` 和测试脚本做 AST 改写，把裸数字/表达式包成 `DEGREE(...)`（字面量最安全）；注意优先级与已有括号，`DEGREE(90)` 替换 `90`。
  2. 复杂/动态脚本或暂不想改源码的：在脚本开头加 `cad.setUnits({ angle: 'degree' })`，即时恢复按度解释；后续再逐步迁移到显式 `DEGREE(...)`。
  3. TS 宿主/测试直接调用 op 的：统一按弧度改参数；可提供一个测试辅助 `deg(90)`（返回 `90 * Math.PI / 180`）降低手改成本，但生产代码推荐使用 `DEGREE(90)`（脚本）或直接弧度。
- **旧 `toDegrees` 入槽**：从代码中移除 `toDegrees(...)` 或改为弧度来源；`toDegrees` 输出仅用于显示/日志/返回对象。
- **版本与外部**：对外发布标注破坏性变更（大版本或迁移指南）；`cad.setUnits({ angle: 'degree' })` 作为脚本迁移桥；外部 TS 调用方指南写清“所有 angle 参数改为弧度”。

---

## §5 分阶段实施

### P0 基线锁定与迁移工具准备

**目标**：先固定几何基线，准备可重复执行的扫描/改写工具。

- 盘点全部角度入口（§3 清单 + grep 审计），确认 list 无遗漏；记录 `paramDims` angle 槽与嵌套角度字段路径。
- 保留现有几何回归基线（核心单测中的几何 snapshots/asserions，以及 `faijs-step` 40 个 `.fai.js` 的 `compare_steps.mjs` 结果），不受单位字段断言变更影响。
- 在 `scripts/` 编写一次性迁移/审计脚本（建议能力）：
  - 扫描 `.fai.js` 与测试源码中角度槽的裸数字/表达式；
  - 按规则包成 `DEGREE(...)`，输出 diff 供人工抽查；
  - 报告遗留的 `toDegrees` 入槽、裸数字残留。
- 固定唯一换算常量 `DEG_TO_RAD = Math.PI / 180` 与 `RAD_TO_DEG = 180 / Math.PI`，确认现有 `fromBase` 公式差异仅为末位 ulp。

**出口**：盘点表、迁移脚本和几何基线就绪；不改运行行为。

### P1 单位基准与静态层切换为弧度默认

**改动点**：

- `units.ts`：angle 基准 radian、`DEGREE=π/180`、`RADIAN=1`、`ValueWithUnits` angle 赋值切换、`DEFAULT_SCRIPT_UNIT.angle='radian'`。
- `lang/script-units.ts`：`UNIT_SCRIPT_CONSTANT` 翻转（`degree:'DEGREE'`，`radian:null`）。
- `cad-runtime/runtime.ts`：`DEGREE`/`RADIAN` 注册为可调用对象（`valueOf` 兼容乘法），`toDegrees`/`toRadians` 保留；确认 VM 与解释器均可调用与数值强制转换。
- `metadata-extractor.ts`：
  - `inferDim`/变量 `dimEnv` 识别 `DEGREE(...)`/`RADIAN(...)` 为 angle；
  - `Math.atan2/asin/acos/atan` 与 `toRadians` 可作为 angle 输入；`toDegrees` 翻转哨兵；
  - 删除 `isRadianByValue`、`looksLikePiMultiple`、`isRadianSource`、`radianWraps`/`applyRadianWraps` 调用；
  - `checkDim`：角度槽裸数字按弧度放行（不再打包/猜弧度），`setUnits({angle:'degree'})` 时包 `* DEGREE`；`DEGREE/RADIAN` 调用避免二次包裹；`expr-ref` 保留。
- `radian-wrap.ts`：停止调用/标记为待删除（若导出面无外部依赖可随阶段删除）。

**测试**：

- `DEGREE(59) === 59 * (Math.PI/180)`，`RADIAN(x) === x`（有限数校验，异常码 `E_ANGLE_ARG`）。
- `59 * DEGREE === 59 * (Math.PI/180)`、`Math.PI/2 * RADIAN === Math.PI/2`；旧 `90 * DEGREE` 表达式得到 π/2。
- `Math.tan(DEGREE(59))`、`Math.tan(59 * DEGREE)` 都等于 `Math.tan(59 * Math.PI/180)`。
- 含 `DEGREE(59)` 的脚本通过 check（不折叠、保留 expr-ref）；`Math.atan2`/`toRadians` 入角度槽通过；`toDegrees(...)` 入角度槽报错/提示。
- `cad.setUnits({ angle: 'degree' })` 下裸数字被包成 `* DEGREE` 后语义为度；默认下裸数字按弧度；纯 `Math.PI/2` 不再产生 `radianWraps`。
- VM 与解释器新语法行为一致。

**出口**：静态/运行时单测通过；无遗留旧启发式调用路径。

### P2 API 与内核统一弧度

**改动点**：

- 逐个修改 §3 角度槽清单：删除 `angleSlotToRadians`/`angleSlotToDegrees`、手写度↔弧度转换；直接按弧度使用参数。
- `api/transform.ts`、`api/revolve.ts`、`api/profile.ts`、`sketch/op.ts`、`api/boolean.ts` 优先；其余 op 按清单切换。
- `api/revolve.ts` 默认角度改 `2 * Math.PI`，范围检查按弧度；`revolveVec` 等内核适配改 `angleRad`，删除二次 `rad()` 转换。
- `occt-primitives.ts`、`api/*`、brep 接口中的 `angleDeg` 命名及注释清理为 `angleRad`；确认保留的第三方度参数仅在最底层显式转换。
- 清理 `profile` 弧段、`sketch`、`curve-sketch`、`boolean` 等内嵌角度字段的度转换。
- 保持带 `Deg` 输出字段（`startDeg`/`endDeg` 等）度制输出不变，并补测试锁定。

**测试**：

- 每个代表 op：旧语义下等价几何与迁移后写法（`90 * DEGREE` 或 `DEGREE(90)`）几何一致（体积/bbox/质心在现有容差内）。
- `Math.PI/2`、`Math.atan2(...)`、`toRadians(90)` 直接入角度槽得到与旧度制相同几何。
- `cad.revolve(..., { angle: RADIAN(5.9) })` 与 `{ angle: 5.9 }` 一致为 5.9 rad；超过 2π 的角度被正确拒绝。
- 记录传入内核的弧度值：不再出现度→弧度二次转换；`RADIAN(x)` 数值原样传递。
- VM/解释器与直接执行路径结果一致。

**出口**：角度相关 op 单测、集成几何测试全绿；typecheck 通过。

### P3 仓库代码、测试与文档迁移

**改动点**：

- 运行 P0 codemod 迁移仓库内 `.fai.js`（`packages/demo`、`packages/fixtures`、`packages/tests` 等）与测试脚本中的裸数字角度槽为 `DEGREE(...)`；抽查 diff，处理动态表达式/数组/对象字段。
- 对暂不重写的旧脚本可加 `cad.setUnits({ angle: 'degree' })`，但仓库内示例/官方 fixtures 应尽量改为显式 `DEGREE` 新语法。
- 更新 TS 测试（57 个含角度字段、44 个 rotate/revolve 相关）中的入参断言：把度数改为弧度或 `DEGREE()`；更新默认单位、错误码、警告、快照相关断言；删除/重写 `angle-unit-guess` 等旧启发式测试。
- 更新 `toDegrees`/`toRadians` 相关测试与注释（约 26/32 处）。
- 更新文档：`docs/language-design.zh.md`、`api-contract`、`docs/ops-api-inventory`、JSDoc 示例和错误说明；API 参数说明统一写“弧度”；重新生成 `api.d.ts`。
- 提示词/模型侧说明同步列入迁移清单并单独提交审核，不在本阶段直接改。
- `faijs-step`：扫描 40+ 逆向脚本中的裸角度（如 `angle: 360`），改为 `DEGREE(360)` 或对应弧度；其余 `* DEGREE` 保持不变；重跑 `compare_steps.mjs` 全部验收。

**出口**：仓库内脚本/测试/文档无遗留裸度数误解；官方示例使用新语法；`faijs-step` 回归通过。

### P4 清理收尾

- 删除废弃的 `radian-wrap.ts` 或空壳导出、`angleSlotToRadians/ToDegrees`、旧单元猜测函数与对应测试。
- 全仓 reference 审计：确认无 `angleDeg` 残留、无分散 `* Math.PI / 180`（除输出/显示/第三方适配）、无 `* RADIAN` 静态改写。
- 更新迁移说明与破坏性变更条目（外宿主、TS 直调、脚本 `setUnits` 桥）。
- 按仓库规则跑定向测试 → 相关测试 → `scripts/ci.ps1`；不要拿 CI 找 bug。

---

## §6 验收标准

1. **统一语义**：`Math.tan(5.9)`、`cad.revolve(..., { angle: 5.9 })` 均为 5.9 rad；角度槽默认弧度，JS `Math`、faijs API、OCCT 边界三者单位一致。
2. **新语法正确**：`DEGREE(59)` 等于 `59 * Math.PI/180`；`RADIAN(x) === x`；`Math.tan(DEGREE(59))`、`Math.tan(59 * DEGREE)`、`Math.tan(59 * Math.PI/180)` 一致；`DEGREE(30)+DEGREE(15)` 可作为 π/4 rad 直接入角度槽。
3. **旧显式单位兼容**：所有旧 `* DEGREE` / `* RADIAN` 脚本不改源码即可得到相同几何；`Math.PI` 表达式不再需要包装也结果不变；`cad.setUnits({ angle:'degree' })` 下裸数字角度行为与迁移前一致。
4. **迁移完成**：仓库内 `.fai.js`、官方示例、fixtures 和测试不再含“裸数字角度被误读为度”的用例；`faijs-step` 40 个逆向案例 `compare_steps.mjs` 全部维持原验收状态。
5. **旧机制清除**：`isRadianByValue`/`looksLikePiMultiple`/`radianWraps`/`angleSlotTo*` 不再存在或不再被调用；`toDegrees` 入角度槽有明确静态错误/提示。
6. **代码门禁**：定向测试、`npm run typecheck`、`npm run lint`、文档同步检查通过；新增导出 API/函数满足测试覆盖门禁；测试 stderr 零容忍。

---

## §7 风险与回滚

| 风险 | 影响 | 缓解 |
|:--|:--|:--|
| 旧脚本的裸数字角度（`angle: 90`）被按弧度解释 | 角度变成 57.3×，严重变形或被范围检查拒绝 | 发布说明 + 全仓 codemod 迁移为 `DEGREE(...)`；旧脚本可加 `cad.setUnits({ angle:'degree' })` 过渡；大版本变更标注 |
| 外部宿主/TS 调用方直接传度数 | 同样按弧度解释，静默错误 | 在 API 文档/迁移指南明确 `angle` 参数改为弧度；提供 `DEGREE()`/`toRadians()` 辅助；外部仓库不纳入自动迁移，需通知 |
| `toDegrees`/`toRadians` 语义哨兵翻转遗漏 | `toDegrees` 结果误入槽或 `toRadians` 被错误拒绝 | 明确类型规则、更新测试；静态 `inferDim` 增加哨兵并加回归用例；迁移脚本报告可疑入槽用法 |
| `DEGREE`/`RADIAN` 从常量变可调用对象导致旧表达式失效 | `59 * DEGREE` 得到 NaN 或 object | 用可调用函数 + `valueOf()`；VM/解释器双后端测试 `59 * DEGREE === 59 * π/180`；静态折叠使用新常量值 |
| 单位基准切换导致 `ValueWithUnits`/序列化/编辑器单位默认错位 | 显示、参数表或序列化值差 57.3× | P0 全仓引用审计（`BASE_UNITS.angle`、`DEFAULT_SCRIPT_UNIT`、`UNIT_SCALE`、`ValueWithUnits`）；补单位/序列化测试 |
| 内核层残留 `angleDeg`/二次转换 | 部分 op 结果差 57.3× 或精度漂移 | 按 §3 清单逐个清理并给每个 op 建几何对照测试；全仓 grep + 命名统一 `angleRad` |
| 输出字段 `startDeg`/`endDeg` 等被误认为已改弧度 | 调用方解读错误 | 明确输出字段保持度制并测试锁定；新字段如需弧度另命名 `*Rad`；文档写清输入输出单位边界 |
| 转换公式 ulp 差异（`* Math.PI/180` vs `/ (180/π)`） | 严格快照/断言失败 | 统一 `DEG_TO_RAD = Math.PI/180` 与 `RAD_TO_DEG = 180/Math.PI`；验收使用几何容差，记录 ulp 级差异 |
| codemod 误改/漏改复杂表达式 | 部分脚本几何回归 | 迁移脚本基于 AST 与 op 元数据；对动态/复杂表达式优先 `cad.setUnits({ angle:'degree' })` 兜底；全量跑 `faijs-step` 逆向回归 |
| 文档/提示词未同步 | 模型继续输出旧裸度数 | 文档随代码更新；提示词变更单独审核后落地；迁移说明列明推荐写法 |

**回滚策略**：单位基准切换集中在 `units.ts`、`script-units.ts`、`metadata-extractor.ts` 与 API 角度槽；先以 P1/P2 的测试与几何基线锁定，若几何回归不通过则保留旧基准分支（可通过提交回退 P2 的 API 切换或整体回退 P1）；P3 的源码迁移脚本可逆，旧 `* DEGREE` 写法在新旧基准下都能保持物理角度；P4 的删除操作放在验收通过后，且每阶段独立提交，可单独 revert。

---

## §8 已定口径与待确认项

**已按默认弧度口径确定：**

1. 角度基准/默认单位统一为**弧度**；JS `Math`、faijs API、OCCT 边界全部弧度直通。
2. 新增 `DEGREE(x)`/`RADIAN(x)` 调用语法；`DEGREE`/`RADIAN` 同时保留可调用常量的兼容数值用于 `* DEGREE`/`* RADIAN`；不引入 `Angle` 对象/标签，不做 `E_ANGLE_ARITH`。
3. 角度槽裸数字 = 弧度；不再做小数位猜弧度或 `Math.PI` 源码包装；`cad.setUnits({ angle:'degree' })` 作为显式旧兼容通道保留。
4. `Math.atan2` 等反三角结果与 `toRadians` 结果可直接入角度槽；`toDegrees` 仅用于显示/输出，不能入槽。
5. 带 `Deg` 后缀的输出字段保持度制，不与本次输入默认弧度混淆。

**实施前需确认/注意：**

1. **`DEGREE`/`RADIAN` 作为函数对象在宿主/编辑器暴露的签名**：需同步更新类型声明、补全与用户文档（不是数值常量）。
2. **TS 宿主调用范围的边界**：除 `packages/core`、`packages/tests` 外是否还有同仓其他包或外部工程直接调用 op 角度参数；P0 做全仓引用审计并确认是否提供兼容适配层，还是只发迁移指南。
3. **输出角度字段是否维持度制**：当前建议保持 `startDeg`/`endDeg` 等原样（只改输入/内部），若希望输出也统一弧度需另开兼容设计（增 `*Rad` 字段或大版本一起改），不与本次混做。
4. **旧启发式测试/告警的清理时点**：本方案在 P1/P4 删除猜弧度与 `radianWraps`；若外部旧脚本必须保留一个版本周期的兼容模式，需确定是否加显式开关（默认关闭）及其维护期限。
5. **迁移脚本输出风格**：裸数字字面量统一包成 `DEGREE(n)` 还是 `n * DEGREE` 需定一个团队规范（建议 `DEGREE(n)`，旧文可保留 `* DEGREE`）；确认后 codemod 固定输出。