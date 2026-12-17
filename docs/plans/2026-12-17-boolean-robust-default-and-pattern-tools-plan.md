# 布尔默认鲁棒化与阵列刀体单次差集：设计与实施方案

> 2026-12-17｜状态：已实施（P0/P1/P2 代码、测试与文档已落地）
> 范围：`@faicad/faijs` core 布尔层、`cad.pattern` 放置规则、脚本面文档与测试
> 相关代码：`packages/core/src/api/boolean.ts`、`packages/core/src/api/boolean-op/index.ts`、
> `packages/core/src/api/internal/{boolean-guard,boolean-recover,coincident-cut}.ts`、
> `packages/core/src/api/{pattern,pattern-object,replicate}.ts`

---

## §1 用户原话

> 请分析这些需求是否合理：
>
> cad.union 对共面、仅面接触或微小重叠的 band 应自动采用 robust fuse；当前错误提示虽详细，但默认策略仍不够稳。
>
> 增加 cad.patternBoolean(shape, tool, transformArray, mode)，一次性对阵列刀体做鲁棒差集，避免多次 cad.cut 的消耗语义。
>
> 好的，按照你的想法，先写出一份设计和实现方案出来。

---

## §2 方案摘要（给调用方看）

### 2.1 变更结论

1. **不新增 `cad.patternBoolean`，也不新增 `transformArray` / `mode` 这套词汇。**
2. **布尔默认鲁棒化**：`union` / `subtract` / `intersect` / `cad.boolean` 在现有出口体检发现坏结果时，默认按固定阶梯自动重算，不再直接把错误抛给脚本。脚本侧表现：
   - 之前会抛 `E_BOOLEAN_SUSPECT` / `E_OP_FAILED` 的共面、仅面接触、微小重叠场景（例如相邻 band 贴合处的 `union`），多数会直接成功返回正确几何；
   - 走了自动重算会发一条运行期告警 `W_BOOLEAN_AUTO_RECOVERED`，写明用了哪一级重算；重算路径不保留面演化 / `roleTable`，告警中如实说明；
   - 所有重算都过不了体检才抛错，错误 details 增加「已尝试哪些重算、各自体检结果」；
   - 主路径一次成功时行为逐位不变，也不发新告警。
3. **阵列刀体一次差集**用现有两样东西组合表达，不再另造 op：
   - 放置：`cad.pattern(tool, rule, { as: 'shapes' })` 返回一批独立刀体（不 fuse、不消费源 `tool`），规则沿用现有统一规则对象（`linear` / `polar` / `grid`，并打通 `sites` 三维位置表）；
   - 布尔：`cad.boolean([base], tools, 'subtract')` 一次内核调用减掉整组刀体。
4. **变参 `subtract(base, t1, t2)` 保持链式语义不变**（2026-12-14 已裁定链式与成组都合法，并有逐位相等的防回归测试）；需要一次多刀时用 `cad.boolean([base], tools, 'subtract')`，文档与 JSDoc 写清两条路的差别。

### 2.2 脚本写法对照

```js
// 之前：逐刀链式，每刀一次布尔，基体反复被消费；复用 tool 变量还会触发 W_USE_AFTER_CONSUME
const p1 = cad.subtract(part, hole0)
const p2 = cad.subtract(p1, hole1)
const p3 = cad.subtract(p2, hole2)

// 方案落地后：一次生成刀体 + 一次成组差集
const holes = cad.pattern(hole, { mode: 'polar', axis: [0, 0, 1], count: 8 }, { as: 'shapes' })
const out = cad.boolean([part], holes, 'subtract')

// 位置表驱动（sites 为绝对平移，刀体自身坐标系原点落到各点）
const tools = cad.pattern(drill, { mode: 'sites', sites: [[10, 10, 0], [30, 10, 0], [50, 10, 0]] }, { as: 'shapes' })
const plate2 = cad.boolean([plate], tools, 'subtract')
```

现有 `cad.pattern(solid, rule)`（两参）与 `linearPattern` / `circularPattern` / `gridPattern` 的行为、返回值、`replica[k]` 角色表全部不变。

### 2.3 消费与 keep 语义（明确写进 JSDoc）

| 调用 | 消费谁 | 不消费谁 |
|:--|:--|:--|
| `cad.pattern(shape, rule)`（默认 `as: 'fuse'`） | 无（保持现有 keep 语义） | `shape` |
| `cad.pattern(shape, rule, { as: 'shapes' })` | 无 | `shape`；返回的每个副本是独立 Shape |
| `cad.boolean(args, tools, kind)` | `args` 与 `tools` 中参与运算的每个 Shape（沿用现有一致规则） | 无 |
| `cad.subtract(a, b, c)` / `cad.cut(...)` | 链式逐步消费（不变） | 无 |

> 源 `tool` 经 `cad.pattern(..., { as: 'shapes' })` 生成副本后仍可继续使用；把返回数组交给 `cad.boolean` 时，被消费的是数组里的副本，不是源 `tool`。

### 2.4 兼容性承诺

- 不改变任何现有 op 的名称、参数位置、返回类型与几何默认结果；
- 主路径（体检通过）不触发重算，结果逐位不变，面演化 / `roleTable` / naming 不退化；
- 显式传入 `fuzzyValue` / `glue` 的调用以调用方选项为准，自动阶梯不覆盖调用方显式容差；
- 仅 OCCT 引擎支持 `cad.boolean` 的成组多工具路径（现状即如此，文档写明；`subtract` 变参链式仍走全引擎）。

---

## §3 现状盘点与已完成部分

### 3.1 已完成（本方案写作前已存在，本方案只复用、不重做）

| 能力 | 位置 | 现状 |
|:--|:--|:--|
| 布尔出口体检（体积区间、包围盒、包含关系、顶点见证） | `api/internal/boolean-guard.ts` | 已实现；能拦住 OCCT 在共面 / 近切触 / 微重叠上的负体积、吞输入、空结果 |
| 出口恢复（仅两步） | `api/boolean.ts` 的 `booleanBrepImpl`、`api/internal/boolean-recover.ts` | ① compound 拆 solid 成员重算；② union 且无容器输入时试 `fuseAll`；失败即抛 `E_BOOLEAN_SUSPECT` / `E_OP_FAILED` |
| 两输入主路径内的局部重试 | `api/boolean.ts` 的 `booleanBrepPrimary` | `booleanWithRoleTable` 抛错时试裸 `kernel[op]`，再试 `unifySameDomain(两输入)` 后重算；**只在抛错时**，不含体检失败后的带容差重试 |
| cut 零体积贴面防护 | `api/internal/coincident-cut.ts` + 两条布尔路径 | 默认开启，仅 cut 生效；bbox 粗筛后对零体积贴面外扩 `COINCIDENT_EPS = 0.01`，发 `W_COINCIDENT_CUT_GUARD` |
| 通用带选项布尔 | `api/boolean-op/index.ts` | `booleanOp`（occt 原生、一次调用、tools 成组），支持 `glue` / `fuzzyValue` / `simplifyAngularTolerance` / `clearance` / `diagnose` / `unify` / `expectSolids`；`naming: unmodeled` |
| 多输入 union 的一次合并 | `api/boolean.ts` 的 `booleanBrepPrimary` | ≥3 输入时先试 `kernel.fuseAll`，失败静默回链式；成功路径无面演化 / `roleTable`（已记录为代价） |
| 实体级统一阵列入口 | `api/pattern-object.ts` | `cad.pattern(solid, rule)` 接受 linear / polar / grid 统一规则对象，内部委托既有 pattern op（只做 fuse）；`sites` 显式报 `E_PATTERN_UNSUPPORTED` |
| 规则词汇表 | `sketch/pattern-spec.ts` | 草图 `pattern` / `fai.repeated` / 实体 `cad.pattern` 共用；plan 2026-12-15 已定「一个规则词汇表」「新 API 一律选项对象」 |
| 链式与成组语义文档化 | plan 2026-12-14 + `docs/ops-api-inventory` | 已写明 `subtract(a,b,c)` 链式 vs `boolean([a],[b,c],'subtract')` 成组，测试断言链式与两次单刀逐位相等 |

### 3.2 待完成（本方案要解决）

1. **默认鲁棒性仍不够**：出口体检失败后没有「unify 输入」「成组一次布尔」「极小固定 `fuzzyValue`」等重算；两输入 union、cut、intersect 共用一套但只有 explode + union fuseAll 两条恢复；错误提示只能让用户自己改成 `{ fuzzyValue: 1e-6 }`。`faijs-step` 的 6 段 band 贴合 union 已踩到该坑（笔记：易返回吞输入 / 负体积，只能靠先整体并合再切孔或手工加重叠绕过）。
2. **不能对退化接触做预分类自动切换算法**：OCCT 没有单一「robust fuse」开关；「共面 / 微小重叠」靠带容差预判不可靠且成本高；自动在 union 输入上加重叠会改变外表面尺寸。方案改为**结果驱动**（体检失败才重算），不做接触类型预分类。
3. **阵列刀体一次差集缺落点**：`cad.pattern` 只能 fuse 副本，不能返回刀体数组；`sites` 未支持；`cad.subtract` 变参是链式多次 BOP。用户只能用 `boolean([base], [t1,t2], 'subtract')`，但还得手工造 N 个刀体。
4. **无需新增 `patternBoolean` / `transformArray` / `mode`**：会造出第二套阵列词汇、第二套布尔分派，并把鲁棒性绑死在阵列 op 上；鲁棒性应落在布尔公共层，阵列为纯放置。

---

## §4 实施设计（实现细节）

### 4.1 总体分层

```
脚本面（不变/新增可选参数）
  cad.union / subtract / intersect / cut / fuse / boolean
  cad.pattern(shape, rule, { as?: 'fuse' | 'shapes' })
        │
        ▼
布尔驱动层（api/boolean.ts、api/boolean-op/index.ts）
  primary 单次尝试 ──成功且体检通过──► 返回（行为逐位不变）
        │
        │ 抛错或体检失败
        ▼
统一恢复阶梯 api/internal/boolean-recover.ts（改造为唯一重算入口）
  R1 拆 compound 成员（现有）
  R2 输入 unifySameDomain 后原 op 重算（从 primary 上移）
  R3 成组一次布尔（union: fuseAll / occt booleanOp 全工具；cut/common: occt booleanOp 分组）
  R4 极小固定 fuzzyValue 重算（仅当调用方未显式给 fuzzyValue/glue）
        │
        ├─任一级通过体检──► 发 W_BOOLEAN_AUTO_RECOVERED，返回（无面演化/roleTable，如实告知）
        └─全部失败──────► 抛既有错误码，details 附 attempts[]
```

### 4.2 P0：统一布尔默认恢复阶梯

#### 4.2.1 模块职责划分

- `api/boolean.ts`：
  - `booleanBrepPrimary` 收敛为**单次干净尝试**：去掉内部的裸 `kernel[op]` 重试与 `unifySameDomain` 重试（统一搬到恢复梯级，避免两处重试叠加与语义分叉）；保留 cut 的 `coincidentCutProtect` 逐刀防护、多输入 union 的 `fuseAll` 首选、`options` 委托 `booleanOpBrep` 的分派。
  - `booleanBrepImpl` 改为调用公共驱动 `runBooleanWithRecovery(...)`；保留「合法空结果 / cut 无刀返回基体」等提前返回分支不进入体检与恢复（现有纪律不变）。
- `api/boolean-op/index.ts`：
  - `callBooleanOp` 同样走 `runBooleanWithRecovery`，只是「primary 单次尝试」为 `runBooleanOpOnce`；恢复阶梯中的 R3 直接复用 `runBooleanOpOnce` 的分组成组能力，不再写第二套。
- `api/internal/boolean-recover.ts`：
  - 定义 `BooleanRecoveryContext`：`kind: 'fuse' | 'cut' | 'common'`、原始 `inputs: Shape[]`（cut/common 下 `inputs[0]` 为 base，其余为 tools）、`primaryOp: () => Shape`、`attempt(kind, shapes) => Shape`、`options`、`logicalOpName`（`union` / `subtract` / `intersect` / `boolean`）。
  - 导出一个阶梯执行器 `recoverBoolean(ctx, failedReport): { shape: Shape; method: RecoveryMethod } | undefined`。
  - 保留并改造现有 `recoverWithExplodedSolids` 为阶梯 R1。

#### 4.2.2 恢复阶梯定义（固定顺序，固定参数）

| 级 | 方法标识 | 做什么 | 适用条件 | 记录/副作用 |
|:--|:--|:--|:--|:--|
| R1 | `explode-solids` | 把 compound / compsolid 输入拆成 solid 成员列表后按原 op 重算（现有逻辑） | 任一输入是 compound/compsolid 且含多个 solid | 丢失 compound 容器结构；结果按原 op 输出 |
| R2 | `unify-inputs` | 对每个输入分别 `unifySameDomain` 后按原 op 重算（临时句柄用后释放） | 主路径是两输入或链式（原 `booleanBrepPrimary` 内已有该尝试，搬到这里）；成组路径同样适用 | 面/边合并，可能改变输入拓扑；无面演化 |
| R3 | `grouped-boolean` | 见 4.2.3；union：`kernel.fuseAll(全部 solid)`；cut/common：occt 原生 `booleanOp`（args 一组、tools 成组，一次调用） | 仅当 `kind` 与引擎能力允许（cut/common 仅 occt；union 有 `fuseAll` 即可）；工具均为可测量实体 | **无面演化、无 roleTable**（fuseAll 与 booleanOp 都不产映射）；结果命名退化为 nameless，告警说明 |
| R4 | `fuzzy-fuse` (`fuzzy-cut` / `fuzzy-common`) | 以 `BOOLEAN_AUTO_FUZZY = 1e-6`（模型单位 mm）调用 occt `booleanOp`（成组）重算；清理临时句柄 | **仅当调用方未显式传入 `fuzzyValue` 且未传 `glue`**；仅 occt；其余引擎跳过本级 | 几何可能合并 ≤1e-6 的近重合元素；无面演化；告警说明容差值 |

硬约束：

- **复杂度预算**：输入总面数 > 128 时跳过 R2–R4（attempts 记 `skipped`，R1 仍跑）。实测高面数 NURBS 装配（296 面叶片 + 33 面盘体 = 329 面）上 `unifySameDomain` / fuzzy 成组布尔会卡住数分钟；共面 band 与孔阵列都在预算内。

- 每一级跑完都调用同一 `guardBooleanReport(kernel, kind, handles, resultHandle)` 复检；只有 `report.ok && report.valid !== false` 才采纳；未采纳立即 `release` 该级临时结果句柄。
- 固定顺序、固定容差，不做任何「接触类型识别」或动态容差猜测；`BOOLEAN_AUTO_FUZZY` 单一常量定义在 `boolean-recover.ts` 头注，注明取值依据（与既有错误提示 `fuzzyValue: 1e-6` 对齐）。
- 不做自动 `glue`（`glue: 2` 假设整面共享，猜错会吞输入，2026-12-14 实测已有吞叶案例）；`glue` 仍只由调用方显式传。
- 恢复后的最终结果仍要过 `finalizeBooleanHealth`（`expectSolids` 检查、W_BOOLEAN_MULTI_SOLID 等）；`expectSolids` 只对最终采纳结果判一次。
- 主路径（primary 体检通过）不进入阶梯，也不发新 notice。

#### 4.2.3 R3/R4 的成组调用细节

- union：`kind === 'fuse'` 时把 `measurableSolidHandles(inputs)` 的全部 solid 一次 `kernel.fuseAll(handles)`；当输入含 compound/compsolid 时，R1 已拆成员重算过，R3 对拆后列表执行（与现有「容器输入跳过 fuseAll」的注释保持一致，避免对原始 compound 重复走 OCCT 退化路径）。
- cut / common（仅 occt）：直接复用 `api/boolean-op/index.ts` 的 `runBooleanOpOnce([baseHandle, ...toolHandles], kind, opts)`，其中 cut 的 `coincidentCutProtect` 仍按 `base × 每个 tool` 逐一执行（现有逻辑，不改）；`opts` 只传 `fuzzyValue`（R4）或空对象（R3），不传 `unify`（`unify` 是结果清理选项，由调用方控制）。
- 引擎分派只读静态事实：union 的 R3 看 `kernel.fuseAll` 是否存在（L1 契约有 `fuseAll`）；cut/common 与 R4 仅 `getOcctKernel()` 可用时执行，其他引擎直接跳过该级并在 attempts 记录 `skipped`。

#### 4.2.4 错误、告警与诊断

- 新增 notice code：`W_BOOLEAN_AUTO_RECOVERED`（severity: warning），经 `reportRuntimeNotice` 进入 `ExecutionResult.infos` 与诊断列表。文案：
  `[faijs] ${op}: 主布尔结果未通过体检，已用「${method}」重算成功（丢失面演化/roleTable${method === 'fuzzy-*' ? `，fuzzyValue=${BOOLEAN_AUTO_FUZZY}` : ''}）`
  同一脚本内同一 `op + method` 用 `reportRuntimeNoticeOnce` 去重，避免阵列/循环刷屏。
- 错误码保持不变：内核抛错 → `E_OP_FAILED`；体检判定坏结果 → `E_BOOLEAN_SUSPECT` / `E_BOOLEAN_INVALID_SHAPE`。`OpError.details` 增加：
  ```ts
  attempts: Array<{
    method: string            // 'primary' | 'explode-solids' | 'unify-inputs' | 'grouped-boolean' | 'fuzzy-fuse' | ...
    outcome: 'ok' | 'throw' | 'guard-failed' | 'skipped'
    health?: { volume?: number | null; bboxOk?: boolean; containmentOk?: boolean; valid?: boolean | null }
    message?: string
  }>
  ```
- 既有 `hint` 文案保留并补一句「已自动尝试的恢复级见 details.attempts；仍失败时可显式传 `{ fuzzyValue: 1e-6 }` 或 `{ glue: 1 }`，或改用几何等价校验」。

#### 4.2.5 调用方显式选项的优先级

- 显式 `fuzzyValue` / `glue` / `simplifyAngularTolerance`：主路径走 `booleanOpBrep`（现状），失败后的恢复阶梯照常执行 R1–R3，但 **R4 自动 fuzzy 跳过**（尊重调用方容差，不叠第二层容差）。
- 显式 `clearance`：只影响 cut 的 `coincidentCutProtect`，与恢复阶梯无关。
- `unify: true`：只在最终采纳结果上追加 `unifyBooleanResult`（保持现状：委托路径与链式路径都在出口做一次），不参与恢复判定。
- `expectSolids`：最终结果体检，不改变阶梯选择。

### 4.3 P1：阵列刀体放置与多刀一次差集

#### 4.3.1 `cad.pattern` 增加 `options.as`

签名（兼容追加，第三参可选选项对象）：

```ts
cad.pattern(shape, rule)                          // 现状：副本 fuse 成单实体
cad.pattern(shape, rule, { as: 'fuse' })          // 显式同默认
cad.pattern(shape, rule, { as: 'shapes' })        // 返回 Shape[]：N 个独立副本，不 fuse
```

- 规则词汇不变：`linear` / `polar` / `grid`（别名 `rectangular`）/ `sites`；非法 `as` 值抛 `E_PATTERN_MODE`（或新码 `E_PATTERN_INVALID_AS`，实施时与现有错误码风格对齐后定稿）。
- `as: 'shapes'` 语义：
  - 返回数组长度 = 实例数；第 0 个实例仍位于原位置（与现有 pattern 含原位置的约定一致）；
  - 每个元素为独立 BREP 句柄的 Shape（用 `kernel.translate` / `kernel.rotate` 生成，不复用同一句柄），源 `shape` 不消费（`keepHidden(shape)`，同 pattern 家族）；
  - 不建 `replica[k]` 角色表（没有融合产物，数组元素各自保留源面的身份即可；`roleTable` 继承自源 shape 的输入表由 `fromBrep` 现状决定，文档写明不保证跨数组的 `replica[k]` 角色）；
  - 实例数与现有 pattern 相同限制（`count` 正整数、`E_PATTERN_INVALID_COUNT` / `E_PATTERN_INVALID_STEP` / `E_PATTERN_TOO_LARGE` 上限 1e4，沿用 `plan 2026-12-15` 定的 `E_PATTERN_TOO_LARGE`）。
- 实现落点：`api/pattern-object.ts` 把现有 `planSolidPattern` 拆成「规则归一 + 实例变换表」与「执行」两步：
  - 归一后得到每实例的刚体变换 `{ translate: Vec3, rotate?: { center, axis, angleDeg } }[]`（linear/grid 纯平移，polar 旋转，sites 纯平移）；
  - `as: 'fuse'`：继续委托既有 `linearPattern` / `circularPattern` / `gridPattern`（保持角色表、keep、守卫零变化）；`sites` 的 fuse 模式用「逐点平移 + `kernel.fuseAll`」新路径（plan 2026-12-15 §9 已预留为独立功能点）；
  - `as: 'shapes'`：按实例变换表逐个调用 L1 `translate` / `rotate`，包装成 `Shape[]` 返回；释放中间句柄，不 fuse。
  - 注意：`cad.pattern` 是普通函数（非 op），返回数组需要语言层/运行时支持把数组作为表达式值；实施时先验证 `.fai.js` 中 `const tools = cad.pattern(tool, rule, { as: 'shapes' })` 后把 `tools` 传给 `cad.boolean` 的参数解析（`Shape[]` 已在 `boolean` schema 中，无需新语法）。若数组值在当前 direct-executor 存在限制，改为在 TS 库面先可用并同步评估脚本面（见 §6 风险）。

#### 4.3.2 `sites` 三维位置表

- 规则形态：`{ mode: 'sites', sites: Array<[x, y, z]> }`（可沿用 `mode/kind/type` 别名归一与冲突报错 `E_PATTERN_MODE`）。
- 语义：实例 k 的局部原点 `(0,0,0)` 平移到 `sites[k]`（绝对坐标，对齐草图 `sites` 与 `fai.repeated` 的「sites 是绝对」约定）；不旋转。
- 校验：每个点必须是 3 个有限数；空数组 → `E_PATTERN_INVALID_COUNT`；点数 > 1e4 → `E_PATTERN_TOO_LARGE`；与 `mode` 同时给 `sites` 且 `mode !== 'sites'` → `E_PATTERN_CONFLICT`（规则冲突，不猜意图）。
- `sites` 同时支持 `{ as:'fuse' }`（平移后 `fuseAll`；不相交则结果仍是合法 compound/solids，受 `W_BOOLEAN_MULTI_SOLID` 语义约束）与 `{ as:'shapes' }`（平移副本数组）。
- 删除 `E_PATTERN_UNSUPPORTED` 的 sites 拒绝分支与对应测试；更新 `pattern-object.ts` 头注与 inventory `sites` 标注。

#### 4.3.3 多刀一次差集：推荐路径与文档

- 以 `cad.boolean([base], tools, 'subtract')` 为唯一推荐的一次多刀入口（内部已是 occt 原生 `booleanOp` 一次调用；P0 后自动继承鲁棒恢复阶梯与体检）。
- 不改变 `cad.subtract(base, t1, t2, ...)` 链式语义；JSDoc / inventory / API contract 写清三条路对比表：
  - `cad.subtract(a, b, c)`：链式，逐刀 BOP，支持全引擎，结果命名/面演化逐步传播；
  - `cad.boolean([a], [b, c], 'subtract')`：成组一次 BOP（仅 occt），几何 = a − (b ∪ c)，naming unmodeled；
  - `cad.pattern(tool, rule, { as:'shapes' })` + `cad.boolean([base], tools, 'subtract')`：阵列刀体一次差集。
- 不再新增 `patternBoolean` / `transformArray` / `mode` 枚举；如后续确需高层糖，也只允许做薄函数转发（复用同一规则对象与 `BooleanOptions`），另立项评审。

#### 4.3.4 引擎与资源

- `cad.boolean` 仍为 `engines: ['occt']`（不改 L1 契约）；非 occt 引擎的成组多刀需求不在本期（用户可链式）。
- `as: 'shapes'` 生成的每个副本是独立句柄：失败/异常路径逐个 `release`；正常交给 `cad.boolean` 后由布尔消费方统一处理；源 `shape` 不释放。
- 检测并避免 `W_USE_AFTER_CONSUME`：数组里的副本各自只被消费一次；文档示例不要复用同一个副本两次。

### 4.4 P2：文档、类型与生成物

- `packages/core/scripts/gen-api-dts.ts` 重跑生成 `api/api.d.ts`（`union/subtract/intersect/boolean` 的 options 与新 notice 码说明、`pattern` 签名、`sites` / `as`）。
- `docs/ops-api-inventory.md` + `.zh.md` + `.i18n.yaml`：布尔恢复阶梯与告警码表、`W_BOOLEAN_AUTO_RECOVERED`、`cad.pattern` 第三参与 `sites`、三路差集对照表、`cad.boolean` 多刀成组示例。
- `docs/api-contract.md` + `.zh.md` + `.i18n.yaml`：布尔语义（默认恢复、naming 退化与告警、显式容差优先级）。
- JSDoc 只写标准写法（不把内部回退细节塞进参数表；告警码与 `details.attempts` 写清）。
- 运行 `npm run doc-sync` 通过全部 10 项门禁。

---

## §5 测试与验收

### 5.1 必测用例（新增 `*.test.ts`，留在仓库）

1. **band 贴合 union 回归**（对应 `faijs-step` 26 案模式）：
   - 两段相邻拉伸板，共享完整平面贴合（共面、零重叠）→ `cad.union(a, b)` 返回单 valid solid，体积 = 两体之和，bbox 正确；若主路径失败走恢复，断言收到 `W_BOOLEAN_AUTO_RECOVERED` 且 method 在允许集合内；
   - 6 段 band 一次 `cad.union(b0..b5)` 与分步 union 都正确；对照 `faijs-step/bench/faijs/26_982e774306` 重跑验收仍为 `EQUIVALENT`。
   - 微小重叠（如 1e-4 mm 搭接）与浅重叠（1e-6~1e-3 mm 多档）稳定成功。
2. **不得误伤的语义**：
   - 仅棱/点接触或完全不相交的两体 union：不因自动恢复被强行粘成单 solid；仍按多 solid 语义返回并发 `W_BOOLEAN_MULTI_SOLID`；`expectSolids: 1` 仍抛 `E_BOOLEAN_SOLID_COUNT_MISMATCH`；
   - 真正坏结果且所有阶梯都失败时，仍抛 `E_BOOLEAN_SUSPECT` / `E_OP_FAILED`，`details.attempts` 记录每级结果；不得静默返回坏壳。
3. **默认恢复阶梯行为**：
   - 主路径成功时无新 notice、无额外内核调用（用 spy 计 `booleanOp` / `fuse` 调用次数不变）；
   - 构造需 R2（输入 unify 后成功）、R4（fuzzy 1e-6 后成功）的用例，断言对应 method 与 notice 文案、结果 valid、体积/bbox 通过体检；
   - 显式 `fuzzyValue`/`glue` 时不触发 R4 自动覆盖；显式 `unify: true` 仍在最终结果上做一次 `unifySameDomain`；
   - 面演化/roleTable：主路径既有测试全绿；走恢复路径断言不带假演化表（不伪造恒等映射）。
4. **cut/common 恢复**：共面 / 仅面接触 / 微小重叠的 cut 与 intersect 用例；cut 的 `coincidentCutProtect` 仍逐刀生效，notice `W_COINCIDENT_CUT_GUARD` 与 `W_BOOLEAN_AUTO_RECOVERED` 不冲突。
5. **pattern `as:'shapes'` 与 sites**：
   - `linear/polar/grid/sites` 四模式返回数组长度、各元素 bbox/质心位置正确、彼此独立（修改/消费一个不影响其他）；
   - 源 `shape` 仍可用（不消费）；`as:'fuse'` 与两参调用结果逐位不变、`replica[k]` 角色表测试全绿；
   - 错误：非法 `as`、`sites` 空表/非有限值/与 mode 冲突/超上限各自错误码。
6. **阵列刀体一次差集**：
   - 8 孔极坐标阵列 + `cad.boolean([base], holes, 'subtract')`：体积 = 解析值，孔真贯穿，结果 valid；
   - 与逐刀 `subtract` 链式结果体积/bbox/布尔差在容差内一致；断言内核成组调用次数 = 1（链式为 N）；
   - 复用同一源 `tool` 生成两批阵列不触发 `W_USE_AFTER_CONSUME`。
7. **API 测试覆盖门禁**：新增参数（`as`、`sites`）与新增导出/选项在调用点全覆盖，`--generate-baseline` 不新增缺口。

### 5.2 回归与性能

- 单包测试：`npm run test -w @faicad/faijs`；受影响子集：布尔、face-evolution、union-multi、coincident-cut、pattern/replicate、API 覆盖门禁；测试 stderr 零容忍。
- 现有防回归断言必须保留：`boolean-multi-operand-semantics`（链式 vs 成组两个数字、链式逐位 `984.292036732051`）、`union-multi` naming 断言、`validate-solid` 5-box union 体积 3000。
- 性能实测（写进验收记录，不设模糊门禁）：100 孔平板分别用（a）100 次链式 cut、（b）`pattern(..., {as:'shapes'})` + 一次 `boolean`，记录耗时与调用次数；确认主路径无性能退化（恢复阶梯只在失败时发生）。

### 5.3 分阶段验收

| 阶段 | 交付 | 验收 |
|:--|:--|:--|
| P0 | 统一恢复阶梯 + `W_BOOLEAN_AUTO_RECOVERED` + 错误 details.attempts | 5.1 中 1–4、5.2 全部通过；26 案重跑 `EQUIVALENT` |
| P1 | `cad.pattern` 第三参 `as`、`sites`、多刀文档 | 5.1 中 5–6 通过；性能实测记录完成 |
| P2 | 文档、类型、inventory、contract | `npm run doc-sync`、typecheck、lint、API coverage 全绿 |

每阶段完成且测试通过后，按仓库纪律提交并 push 到 `gitcode` 远端 `main`（提交前 `git pull --rebase gitcode main`；文档随功能点一并提交）。

---

## §6 风险与边界

1. **R4 自动容差改变几何的风险**：固定 `1e-6` mm 远小于常见制造公差，但相对极薄特征仍可能并面。仅体检失败时触发并发告警；调用方显式给 `fuzzyValue`/`glue` 时不覆盖；不允许自动上探更大容差。
2. **恢复后命名/面演化丢失**：R3/R4 无历史映射，不伪造 roleTable；告警明确提示。需要后续按面选择/追名字的建模场景若走到恢复，应视为降级并让用户显式改建模或加重叠。
3. **`cad.boolean` 成组路径仅 occt**：与现状一致，不改 L1；其他引擎保持链式 `subtract`。若未来要求全引擎一次多刀，需在 L1 增补多工具 cut 成员，另立项。
4. **`as:'shapes'` 返回数组在脚本面的运行时支持**：需要确认 `.fai.js` 的数组值、`cad.pattern(...)` 返回值可以绑定变量并作为 `cad.boolean` 第二参（`Shape[]` schema）传递；若 direct-executor 对 op 返回数组或数组传参有约束，P1 先提供 TS 库面实现并同步补运行时数组支持测试，不改成自创 `patternBoolean`。
5. **恢复阶梯的重复计算成本**：只在 primary 抛错或体检失败时发生；体检本身已有固定开销，不新增预分类扫描。对 `fuseAll` / 成组 `booleanOp` 的调用次数用 spy 断言，防止主路径退化。
6. **多工具成组 BOP 的规模**：上百把刀一次 BOP 的内存与耗时需按 5.2 实测；若超过可接受范围，后续可考虑分批，但不在本期 API 增加参数。
7. **`sites` 的方向/旋转**：本期只做平移（与草图 sites 语义一致）；需要带方向的阵列先用 polar 规则或对 `tool` 预旋转。方向支持若要加，须走同一规则对象的 `overrides` 扩展评审，不另造 `transformArray`。