# 建模实测暴露的 faijs 缺陷：完整修复方案（角度单位 / 布尔多操作数 / 锚点 / 参数形态 / 剖面档位 / 名册与告警）

- **状态**：方案待批（本文不含代码改动）
- **日期**：2026-12-14
- **范围**：`packages/core/src/{api,units.ts,anchor.ts,measurement,node-host,lang}`、`docs/ops-api-inventory.zh.md`、`docs/api-contract.md`、`test/**`
- **读者**：开发期 agent、faijs 维护者
- **一句话结论**：本轮「STEP → 参数化重建」把一个**共同的病根**暴露得很清楚——**faijs 在“写错了”和“写对了”之间，缺少能立刻分辨的反馈**。9 条缺陷里 6 条是「同一件事有多种合法写法/多种单位口径，但没有任何一处告诉调用方他选了哪一种」。修复重心因此不是加功能，而是**给每条歧义钉死一个口径 + 一个可断言的信号（错误码 / notice / 文档表格）**。

---

## 0. 用户要求（原话）

> 「那么告诉我，你这次开发过程中，发现了哪些faijs需要改进的地方?」

> 「好的，根据你的这些意见，请写一份完整详细的faijs修复技术方案，哪些改api接口，哪些改代码实现，哪些改正文档等等。」

补充约束（既有裁定，本方案必须遵守）：

- faijs 设计宗旨：**调用方不读 API 文档也能写对代码**；同一建模意图允许多种写法，只要无歧义就接受；faijs 用于表达建模，不是执行机器指令。
- 错误风格（inventory §2）：`Result`/`BrepError`，脚本面语句边界 unwrap → `ExecutionResult.failedAt`；错误必须**带 op 名 + 可执行 hint + `docsRef`**（`OpError` / `faijsError`）。
- 既有相关方案**不重做**：`2026-10-06-faijs-api-discoverability-and-defect-hardening-plan.md`、`2026-10-28-boolean-operand-validation.md`、`2026-11-03-boolean-coincident-cut-guard-plan.md`、`2026-11-14-circular-pattern-angle-step.md`、`2026-10-10-op-dims-declaration-guard.md`、`2026-12-05-remaining-improvements-design.md`。

---

## 1. 先纠正我自己此前的两处误判（否则方案会失真）

上一轮我在口头汇报里给了几条“API 静默返回错值”的判断，其中**两条经受控复现被推翻**，必须先撤回，否则会照着幽灵缺陷改代码：

### 1.1 「多刀 `cut` 只吃第一个刀体」——不成立

受控实测（`box(10,10,10)` + 两根穿体圆柱，各 7.853981633974483 mm³）：

| 写法 | 结果体积 |
|:--|:--|
| `cad.cut(b, c1)` 再 `cad.cut(前半, c2)` | 984.292036732051 |
| `cad.cut(b, c1, c2)` | **984.292036732051**（逐位相同） |
| 两个复合刀体（各 10/12 个不连通圆柱）：串两步 | 798.1621682976499 |
| 同上，一次多刀 `cad.cut(plate, ring, ring2)` | **798.1621682976499**（逐位相同） |

结论：`cut(a,b,c)` 的变参链式实现在 `api/boolean.ts:271`（`for bi = 1..boolIdx.length`）逐刀都跑，**没有任何一刀被吞**。我当时的“第二把刀没切到”实际是**建模判读错误**（把参考件上的凸台当成了凹坑），叠加一次 **box 锚点误判**（详见 §3.3）：我按“box 居中”读数，而 `box(10,10,10)` 的实际包围盒是 `[0,10]³`。

> 连带动作：`faijs-step` 仓 `1_87/Jante-Arriere/Jante-Arriere.fai.js:140-141` 的注释「多刀一次调用实测只吃第一个刀体」是**错的**，应改成“切口与凸台分属两队（cut 队 / union 队），不是 API 限制”。该注释修正随下一批改动一起提交到 `faijs-step`。

### 1.2 「`boolean(...'common')` 返回数量级离谱的值」——不成立（是我的输入本来就不相交）

同样源于 §3.3 的锚点误判：我用 `box(10,10,10)` 当“居中 1000 mm³ 块”，实际它在 `[0,10]³`，于是“穿过它的圆柱”其实在体外，交集本来就是 0。用 `{at:[0,0,0], align:'center'}` 明确居中后，单刀 / 多刀 common 全部给出解析值。**但**这次澄清顺带挖出一个**真缺陷**：`common` 的多刀语义与 `intersect` 变参语义**不一致**（§3.2，已定量复现）。

### 1.3 仍然成立、且已定量复现的（本方案的主战场）

| 编号 | 缺陷 | 类型 | 复现状态 |
|:--|:--|:--|:--|
| **F1** | `revolve.angle` 吃弧度，其它所有角度槽吃度；写 `90 * DEGREE` 静默得到错几何 | API 契约 + 实现 | ✅ 定量 |
| **F2** | `cad.boolean(args, tools, 'common')` = `args ∩ (∪tools)`，而 `cad.intersect(a,b,c)` = 链式 `a∩b∩c`；两者都静默、都无文档 | API 契约 + 文档 | ✅ 定量 |
| **F3** | 基元锚点：`at` 的**有无**会翻转 X/Y 的默认对齐（`at:[0,0,0]` ≠ 省略 `at`）；inventory §2.5 把 box 的 `at` 写成 CENTER | 文档 + 可发现性（不改实现） | ✅ 定量 |
| **F4** | 位置参数签名收到“具名选项对象”时，报 `count must be a positive integer, got undefined`，不告知签名 | 实现（通用参数形态守卫） | ✅ 定量 |
| **F5** | 剖面档位缺口：`sectionByPlane` 只给 1D 曲线（无面、无面积），要“截面面积”必须自己搭薄板做布尔 | 能力缺口 | ✅ 编码后确认 |
| **F6** | 测量名册只遍历 `terminals`：`let alias = b` 这种别名**不进名册**（但 `cad.volume(alias)` 正常） | 实现 | ✅ 定量 |
| **F7** | 静默告警只进 `diagnostics: string[]`（无 code、无分类），下游 CI 无法断言“零 notice” | API 契约 | ✅ 读代码 + 实测 |
| **F8** | 可发现性：`ops-api-inventory.zh.md` 单文件 190 KB 无意图索引；我因此**重造了已存在的 `sectionByPlane`** | 文档 | ✅ 本轮亲身踩 |
| **F9** | 文档-实现漂移小账：§2.5 的 box `at`；`2026-11-14` 方案写的 `PATTERN_INVALID_COUNT` 实际抛的是裸 `Error` 文本 | 文档 + 实现（补 code） | ✅ 读代码 |

---

## 2. 病根：三条“没有出口的歧义”

把 F1–F9 归并，只有三种病：

1. **单位歧义**：同一个“角度”在 `units.ts` 里基单位是**度**（`UNIT_SCALE.degree = 1`），`angleSlotToRadians` 把“裸数字猜弧度”做成启发式；而 `revolve` 干脆自己按弧度写实现（`(angle*180)/Math.PI`）。于是**“角度”这个词在 faijs 内部有两个物理含义**。
2. **形态歧义**：`cad.boolean(args, tools, kind)`（两组）与 `cad.intersect(a,b,c)`（变参）是同一建模意图的两条路，**多操作数语义不同**；`circularPattern(shape, axis, count, angleStep, center)` 与“具名选项”形态共存于同一个命名空间，误用时报错不指向签名。
3. **默认值歧义**：`align`/`at` 的默认值依赖“`at` 是否出现”（`anchor.ts:164`），这条规则**正确但违反直觉**，且文档写错；`measure` 的“谁进名册”依赖“谁是 terminal”，别名不算。

修复原则（与宗旨一致）：**同一意图可以多种写法，但每一种写法都必须能被 caller 在 30 秒内验证对不对**——要么给解析后的数值（notice），要么给带签名的错误（E_ 码 + hint），要么给一张能对号的表（文档）。

---

## 3. 逐条方案（改 API / 改实现 / 改文档 / 补测试）

### 3.1 F1：角度槽统一为「基单位 = 度」，`revolve.angle` 改契约

**实证**（截面矩形 r∈[1,2]、x∈[0,1]，整周理论体积 `π(2²−1²)·1 = 9.424777960769378`）：

| 调用 | 体积 | 判定 |
|:--|:--|:--|
| `revolve(f, {axis:[1,0,0], at:[0,0,0]})` | 9.424777960769378 | ✅ 整周（默认 `2*Math.PI`） |
| `..., angle: Math.PI/2` | 2.356194490192345 | ✅ 四分之一（按弧度） |
| `..., angle: 90 * DEGREE` | **3.0531085492286474** | ❌ 静默错几何 |
| `..., angle: 90` | **3.0531085492286474** | ❌ 同上 |

`failedAt = undefined`，`diagnostics` 里也没有任何一条。原因在代码，两处：

- `packages/core/src/api/revolve.ts:164` 默认 `angle = 2 * Math.PI`；`:169` `kernel.revolveVec(..., (angle * 180) / Math.PI)` —— 内部契约是弧度；
- `api/revolve.ts:202` `paramDims: { face: 'plain' }` —— **`angle` 槽位没有任何量纲声明**，`2026-10-10-op-dims-declaration-guard.md` 的“每个数值参数都要被 `paramDims` 覆盖”在这里漏了，于是既无量纲校验，也没走 `angleSlotToRadians`。

**改 API 契约**：

```
revolve(face, { at?, axis?, angle? })   // angle 单位：度（= 语言基单位），缺省 360
```

- `angle` 与 `circularPattern.angleStep`、`rotate_euler`、`wedge.angle` 同口径（度），**与 `2026-11-14` 定的 `angleStep` 度制一致**；
- `angle: 2 * Math.PI` 这种“弧度写法”继续被接受（见下面的 π 倍数识别），但**必须给 notice**。

**改实现**：

1. `api/revolve.ts`：`paramDims` 补 `{ 'options.angle': 'angle', 'options.at': 'length', 'options.axis': 'plain' }`（`sectionByPlane` 的 `'params.point': 'length'` 已证明点路径键可用，`api/section-by-plane.ts:133`）；
2. 内部分支改为**直接用基单位（度）**：删除 `(angle * 180) / Math.PI`，默认值改 `360`；
3. 裸数字仍走 `angleSlotToRadians` 的同一条启发式入口（否则 `Math.PI/2` 会变成 1.57°），但换算方向反了——需要一个 `angleSlotToDegrees(v, onGuess)`，与 `angleSlotToRadians` **共用 `isRadianByValue`**（`units.ts:568`），只是最后一步 `fromBase` / `toBase` 反向；
4. **补 π 倍数识别**（新增 `looksLikePiMultiple(n)`，与 `isRadianByValue` 同文件、同纪律）：`|n|/π` 落在整数或半整数 1e-9 内（`π`、`π/2`、`2π`、`3π/2`…）→ 认定为弧度并 notice。理由：`isRadianByValue` 对 `2π≈6.2832` 返回 `false`（`a >= 2π` 直接排除），若不补这一条，**存量里最常见的 `angle: 2 * Math.PI` 会静默变成 6.28°**——这比现状更坏；
5. 越界守卫：换算后 `|angle| > 360`（或非有限）→ 抛 `E_ANGLE_OUT_OF_RANGE`。今天 `90 * RADIAN`（=5156.62）在 `circularPattern` 里能报错（`api/replicate.ts:146`），`revolve` 却会去转 14 圈——同一个病，两处不一致，顺手对齐。

**改文档**：inventory `revolve` 小节加一行「`angle`：度，缺省 360；写 `90 * DEGREE` 或 `Math.PI/2`（后者按弧度识别并提示）」；`docs/api-contract.md` §8 增一条“角度槽位一律基单位=度，弧度需 `* RADIAN` 或可识别的 π 倍数”。

**补测试**：`test/api/revolve-angle-units.test.ts`
- 4 个解析值断言（表里四个数字，`toBeCloseTo(…, 9)`）：`9.424777960769378` / `2.356194490192345` / `2.356194490192345`（`90*DEGREE`）/ `2.356194490192345`（裸 `Math.PI/2`）；
- `angle: 90 * RADIAN` → 断言抛 `E_ANGLE_OUT_OF_RANGE`；
- `angle: 2 * Math.PI` → 体积 = 整周 **且** `diagnostics` 里有一条含 `RADIAN by numeric heuristic` 的 notice；
- 回归：`angle: 1.5708`（裸）→ 四分之一 + notice。

**风险**：`drawing` 项目与历史 `.fai.js` 里凡 `angle:` 传裸弧度的调用，行为会变（`1.5708` 仍对，`0.785398` 仍对，`6.2832` 靠 π 倍数识别保住）。落地前先跑：
`rg -n "revolve\(" C:\my\faijs C:\my\faijs-step C:\my\drawing --glob '!**/dist/**'` 逐条人眼过一遍，把结果写进本方案的执行记录。

---

### 3.2 F2：多操作数布尔语义二义——文档钉死 + 一条 notice + 一条测试

**实证**（`box` 明确居中 10³；两根 r=1、h=20 的圆柱穿体，位于 x=∓2，彼此不连通；单根穿体 = 31.41592653589793）：

| 写法 | 体积 | 实际语义 |
|:--|:--|:--|
| `cad.boolean([box], [c1, c2], 'common')` | **62.831853071795855** | `box ∩ (c1 ∪ c2)` |
| `cad.intersect(box, c1, c2)` | **0** | `(box ∩ c1) ∩ c2` |

两条都是“合法且合理”的语义，但**没人能猜到**：`api/boolean.ts` 的三支是**链式**（`:271`），而 `cad.boolean` 走 `boolean-op/index.ts:150` 的 `callBooleanOp([...args, ...tools], kind, options)`——**一次 occt 原生调用，tools 天然成组**。文档里 `intersect` 只写“所有输入的重叠部分”，`boolean` 的 `tools` 对 `common` 的语义**一个字都没有**。

**改 API 契约（不动行为）**：明确两条口径并写进 inventory：

| 入口 | 多操作数语义 |
|:--|:--|
| `union/subtract/intersect/cut/fuse(...shapes)` | **链式**：依次把第 2..n 个操作数并/减/交到累积结果上（`cut(a,b,c)` ≡ `cut(cut(a,b),c)`） |
| `boolean(args[], tools[], 'fuse'|'cut'|'common')` | **一组一次**：`args` 作主体、`tools` 作刀具组，一次内核调用。`cut` = 减去 `∪tools`；`common` = `args ∩ (∪tools)`；`fuse` = `args ∪ tools` |

**改实现（最小侵入）**：在 `api/boolean-op/index.ts` 的 `booleanBrep` 入口，当 `tools.length > 1 && kind === 'common'` 时 `reportRuntimeNotice`：

```
[faijs] boolean common: tools 按「并集成组」参与 —— 结果 = args ∩ (∪tools)。
链式交集请写 cad.intersect(a, b, c)（= a∩b∩c）。
```

理由：语义不改（改语义会打断存量脚本，且两种语义都有真实用途），只把“你选了哪一种”说出来——这是宗旨“无歧义就接受”的落地方式。

**改文档**：inventory `boolean` 小节 + `../api-contract.md` §7 各加一张上面的两行表；`intersect` 的 `@note` 补一句“多输入为链式，与 `boolean(...,'common')` 的成组语义不同”。

**补测试**：`test/api/boolean-multi-operand-semantics.test.ts` —— 断言上表两个数字（`62.831853071795855` / `0`），并断言链式与两次单刀等价（`cut(a,c1,c2)` vs `cut(cut(a,c1),c2)` 逐位相等：`984.292036732051`）。

**附带**（不做改动，只记录）：`coincidentCutProtect` 会在“贴面 cut”时把刀体外扩 `COINCIDENT_EPS`（`api/boolean.ts:281`、`boolean-op/index.ts:171`）。这会让 STEP 级比对出现 1e-6 量级差异，属**如实降级**，需在 inventory 的 `fuzzyValue`/`glue` 提示块旁写一句。

---

### 3.3 F3：锚点——文档错、实现对；只改文档 + 加一条可发现性 notice

**实证**（`measure` 的 bbox，逐位）：

| 调用 | bbox min → max |
|:--|:--|
| `box(10,10,10)` | `[0,0,0] → [10,10,10]` |
| `box(10,10,10,{at:[1,2,3]})` | `[-4,-3,3] → [6,7,13]` |
| `box(10,10,10,{at:[1,2,3],align:'center'})` | `[-4,-3,-2] → [6,7,8]` |
| `box(10,10,10,{align:'center'})` | `[-5,-5,-5] → [5,5,5]` |
| `cylinder(1,10,{at:[1,2,3]})` | `[0,1,3] → [2,3,13]` |

两条事实：

1. **给了 `at` 的 box，X/Y 是居中、Z 是底面**（`ALIGN_BASE = ['center','center','min']`，`anchor.ts:61`）——所以 `at` 对 box **不是** CENTER；
2. **`at` 的有无会翻转 X/Y 的默认对齐**：省略 `at` → `ALIGN_MIN_ALL`（角点在原点，`primitives.ts:78` 传 `nativeAlign = ALIGN_MIN_ALL`），给 `at` → `ALIGN_BASE`。于是 **`box(10,10,10,{at:[0,0,0]})` ≠ `box(10,10,10)`**（前者 `[-5,-5,0]→[5,5,10]`，后者 `[0,0,0]→[10,10,10]`）。

`anchor.ts` 的注释把第 2 条写成**设计**（“`align:'none'` 与省略 `at` 的裸调用逐点等价”），实现自洽；错的是**文档**：`docs/ops-api-inventory.zh.md:52` 写「`at`（cylinder/cone 为 BASE、box 为 **CENTER**）」，与 `ALIGN_BASE` 直接冲突。

**改实现：不改**。把 `atAlign` 改成“有无 at 一致”会打断所有存量基元几何（`drawing` 全库、`1_87` 全部脚本），收益远小于风险。这条**必须写进方案作为显式不做项**。

**改文档（主战场）**：
1. `docs/ops-api-inventory.zh.md` §2.5：把上面那张 bbox 表原样搬进去；box 的 `at` 改为「**底面中心**（逐轴 `['center','center','min']`）」；补一行大字警告：
   > ⚠️ **`at` 的有无不改语义，但改默认对齐**：省略 `at` = 原生锚点（box 角点在原点 / cylinder 底面轴心在原点）；给了 `at` = BASE（X/Y 居中、Z 底面）。`at:[0,0,0]` 与省略 `at` **不等价**（差半个 X/Y 尺寸）。要三轴居中请显式 `align:'center'`。
2. `packages/core/src/api/primitives.ts` 的 `box` JSDoc 加同一句（`@param at` 那一行）。

**改实现（仅加 notice，不改几何）**：`resolveAlign` 已能判别“`at` 给了但 `align`/`centered` 都没给”（`anchor.ts:164`）。在该分支、且 `atAlign !== nativeAlign` 时 `reportRuntimeNotice` 一次：

```
[faijs] box: 给了 at 但没给 align —— 默认逐轴对齐 ['center','center','min']
（X/Y 居中、Z 底面）。要三轴居中写 align:'center'；要角点贴 at 写 align:'min'。
```

注意频率：同一脚本里同一 op 只报一次（`reportRuntimeNotice` 已有去重习惯，实施时确认），否则阵列里会刷屏。

**补测试**：`test/api/anchor-at-defaults.test.ts` —— 断言上表 5 个 bbox 逐位相等；断言 `box(...,{at:[0,0,0]})` 的 bbox 与本表第 2 行同形；断言 notice 出现且只出现一次。

---

### 3.4 F4：参数形态错用 → 报“签名”，而不是“undefined”

**实证**：

```js
cad.circularPattern(pin, { count: 10, angleStep: 36 })
// failedAt.code = E_OP_FAILED
// message: [api/circularPattern] count must be a positive integer, got undefined
```

`api/replicate.ts:174/185` 的形参是 `(input, axis, count, angleStep?, center?)`，于是对象被塞进 `axis`，`count` 自然 `undefined`。报错文本既没说是位置参数，也没给签名——`2026-10-06-…-discoverability…plan` 的“报错即文档”在这里没落到实处。

**改实现（通用机制，一次改动覆盖所有 op）**：在 `defineOp` 的参数校验前置层（`packages/core/src/sdk/**` 的 op 包装 / `api/assert.ts` 旁新增 `assertPositionalForm`）加一条判定：

> 若某个**必填的位置参数**收到一个“非 Shape、非数组、非函数、非字符串”的普通对象，且该对象里含有本 op 其它参数名（`count` / `angleStep` / `axis` …）→ 抛 `E_ARGS_POSITIONAL`：

```
[faijs/args] circularPattern: E_ARGS_POSITIONAL: 第 2 个参数是 axis（[x,y,z]），收到的是选项对象 {count, angleStep}。
规范签名：circularPattern(shape, axis, count, angleStep?, center?)
正确写法：cad.circularPattern(pin, [0, 0, 1], 10, 36 * DEGREE)
```

**改 API 契约**：`E_ARGS_POSITIONAL` 进 `docs/ops-api-inventory.zh.md` §2 错误表；与既有 `E_ARGS_FORM`（`primitives.ts:71` 的“对象形态已删除”）并列，语义区分清楚：`E_ARGS_FORM` = 旧形态已废除；`E_ARGS_POSITIONAL` = 位置参数错位/错形态。

**补测试**：`test/api/args-positional-form.test.ts` —— 覆盖 `circularPattern`（对象占 `axis`）、`box`（`{size}` 旧形态走 `E_ARGS_FORM`）、`cylinder`（`{radius,height}` 旧形态）三例，断言 `code` 与 message 里出现规范签名。

**不做**：不给每个 op 加“具名选项”重载。理由：141 个 op 全面加对象形态会让“位置 vs 对象”再次二义，与“同一意图多种写法只要无歧义”冲突——这条歧义恰恰是不可消除的那一类。

---

### 3.5 F5：剖面档位缺口（`sectionByPlane` 只给曲线）→ 新增 `sliceByPlane`

**现状（读码确认）**：

- `cad.sectionByPlane(shape, {point, normal})` → **1D 曲线 compound**（`kind:'curve'`，`api/section-by-plane.ts:110-111`），有“大坐标归一化”，平面不相交时 `E_SECTION_BY_PLANE_NO_INTERSECTION`；
- `cad.splitByPlane(...)` → `{positive, negative}` 两半。

两者都**没有**“截面是一个平面区域、能报面积”这一档。而我的实际工作流（`1_87` 每个件的 3° 楔形切片、缺口占比 0.48850 反推）需要的是**面积这个数**，于是我在 `faijs-step/scripts/slice_slab.mjs` 里自己搭“薄板布尔 + 面积”。这不是“重复造轮子”，而是**档位缺失**（区别于 §3.8 的 `splitByPlane` 我不知道它存在）。

**改 API 契约（新增 op，非破坏）**：

```
sliceByPlane(shape, { point, normal, merge?: boolean })
  → Shape      // kind:'face'（单个或多个共面 planar face）
及其测量：cad.area(slice) 已存在，无需新增
```

或最小改动版（推荐先做这版）：给 `sectionByPlane` 加 `{ as: 'curves' | 'faces' }`，`as:'faces'` 时把交线用 `kernel.makeFace`/`buildFace` 缝成平面面；默认仍是 `'curves'`（**零行为变化**）。选后者：一个 op 一套几何求解，不新增名字，符合“一个概念一个实现”。

**改实现**：

- `api/section-by-plane.ts`：`SectionByPlaneParams` 加 `as?: 'curves' | 'faces'`；`as:'faces'` 分支在 `makeCompound(curves)` 之后调内核封面前，**先判共面**（法向∥`normal` 且点距 < 1e-7），不共面（如剖到锥面）→ 抛 `E_SECTION_NOT_PLANAR`，hint 指向“用薄板布尔 `cad.cut(solid, slab)` 求非平面剖面”；
- `paramDims` 不变；`naming` 从 `unmodeled` 改 `{kind:'construct', …}` 只有当 `as:'faces'`——保持 `'curves'` 路径的 `unmodeled` 语义（1D 曲线没有面角色词表）。

**改文档**：inventory §5.32 `sectionByPlane` 加 `as` 参数表与“曲线 vs 面 vs 面积”三种用法示例；在 `slice_slab.mjs` 的 README 里注明“faijs 侧已有一等档位后，本脚本仅作 golden 对照”。

**补测试**：`test/api/section-by-plane-faces.test.ts`
- `1_87/Jante-Arriere` 的缺口楔形（θ∈[8.793104°, 27.206896°]，r∈[2.5,3.0]，x∈[-2.0,-0.2]）截面面积断言 —— 用 `slice_slab.mjs` 已跑出的 **70.09 mm²**（面积，`slice_slab` 第一版只切半边时是 35.04，正好是这条断言的护栏）作 golden；
- 非平面剖面（剖圆锥）→ 断言 `E_SECTION_NOT_PLANAR`；
- `as:'curves'` 路径逐位回归（曲线条数与端点）。

---

### 3.6 F6：测量名册漏掉“别名变量”

**实证**：

```js
let b2 = cad.box(10,10,10, {at:[0,0,0], align:'center'})
let alias = b2
let vAlias = cad.volume(alias)      // 999.9999999999998（正常）
// roster names = ["b1","c1","c2","iChain","b2"]   ← 没有 "alias"
```

`measure-roster.ts:77` 只遍历 `source.terminals`（“存活终端 ∩ 有几何”），而 `let alias = b` 不产生新终端（同一 Shape 身份），于是别名变量在名册里**静默消失**，但 `cad.volume` 正常。对“用 import 的参考件与自建件同脚本比对”这种用法，这是直接的误导。

**改实现（两选一，倾向 A）**：

- **A（推荐，改动最小）**：`measureTerminals` 的输入从 `terminals` 扩到 `outputs`（几何变量全集），`hidden` 判定改为“该变量是否在被 `keepHidden` 表里”；`PartMeasurement` **只追加**可选字段 `consumedAt`（纪律见 `measure-roster.ts:161` 的“只追加”），`formatOne` 末尾追加 `/C`（已消费）或什么都不加；
- B：在 `lang` 侧把 `let a = b`（同一 Shape 的别名语句）登记为一个 terminal 别名。风险：会改变 `terminals` 语义（下游宿主拿 terminals 当“可导出件”），不做。

**改文档**：inventory 测量小节 + `measure-roster.ts` 头注释补一句“名册键 = **脚本变量名**，别名与已消费变量同样在册（`consumedAt` 标记）”。

**补测试**：`test/measurement/roster-alias.test.ts` —— 断言 `names` 含 `alias`；断言 `consumedAt` 在 `cad.cut` 之后对 base 出现在册项上；断言 `includeConsumed:false` 时被过滤（`node-host/execute-script.ts:143` 已有该开关，缺测试）。

---

### 3.7 F7：告警可见性契约（`diagnostics` 只有字符串）

**现状**：`executeScript` 把 `ExecutionResult.infos` 原样作为 `diagnostics: string[]`（`node-host/execute-script.ts:151`）。三类重要告警都在里面：裸数字角度猜测（`units.ts:601`）、贴面 cut 自动外扩（`api/boolean.ts:284`）、消费后再引用（`cad-runtime/direct-executor.ts:1199`，warn 档）。

问题不在“没告诉”，而在**不可断言**：字符串里没有 code、没有 op、没有行号，CI/脚本无法写 `expect(diagnostics).toHaveLength(0)` 这种护栏——**我这几轮的比对脚本就从来没打印过 `diagnostics`**，这就是“静默”的最后一段路。

**改 API 契约（向后兼容的追加）**：

```ts
interface ExecuteScriptResult {
  diagnostics: string[]           // 保持原样（不进位的消费方不受影响）
  diagnosticEntries?: Array<{     // 新增
    code: string                  // 'W_ANGLE_GUESS' | 'W_COINCIDENT_CUT_GUARD' | 'W_USE_AFTER_CONSUME' | …
    severity: 'info' | 'warn'
    op?: string                   // 'revolve' / 'cut'
    lineNo?: number
    message: string
  }>
}
```

`reportRuntimeNotice(text, meta?)` 加第二个参数（`code`/`op`/`lineNo`），`runtime-state` 内部保留 `infos: string[]` 不变（宿主兼容）。

**改实现清单**：`units.ts:601`、`api/boolean.ts:284`、`api/boolean-op/index.ts:182`、`cad-runtime/direct-executor.ts:1199` 四处 `reportRuntimeNotice` 补 `code`。

**改文档**：inventory §2 加“告警码表”（`W_*` 与 `E_*` 分开列）。

**补测试**：`test/node-host/diagnostics-codes.test.ts` —— 三个告警各造一个最小脚本，断言 `diagosticEntries` 的 code 与 lineNo。

**顺带（faijs-step 侧）**：`scripts/compare_steps.mjs` 增加 `--diagnostics=strict`（有任何 `W_*` 即非 EQUIVALENT）与默认打印 notice 计数。这是把“静默”补上的最后一颗钉子。

---

### 3.8 F8：可发现性——190 KB 单文件清单没有“意图索引”

**实证（我自己的踩坑记录）**：我用 `rg "sectionByPlane"` 找过切片能力，但 `ops-api-inventory.zh.md` 是 3727 行单文件、§5 按 op 名排序；我在“想知道怎么把一个体切开看截面”时没有任何入口，于是**自己写了 `slice_wedge.mjs`（现在又写了 `slice_slab.mjs`）**，而 `sectionByPlane` / `splitByPlane` 一直都在。这是文档结构问题，不是能力问题。

**改文档（P2，但性价比最高）**：新建 `docs/op-index.zh.md`（≤120 行），只做一件事：**“我要做什么 → 用哪个 op”**，按意图分组，每条 1 行 + 1 行最小示例：

| 意图 | op |
|:--|:--|
| 把体切成两半 | `splitByPlane` |
| 求截面曲线 / 截面面积 | `sectionByPlane`（`as:'faces'` 后可直接 `cad.area`） |
| 减掉一组刀体 | `subtract` / `cut`（多刀链式）或 `boolean(args, tools, 'cut')` |
| 环形/线性/栅格重复 | `circularPattern` / `linearPattern` / `gridPattern` |
| 报面数/体积/包围盒 | 测量名册（`measure:true`）或 `cad.validateSolid` |
| 量两个件的差 | 双向布尔差（`boolean(...,'common')`） |

并在 `ops-api-inventory.zh.md` 顶部加一段“先看 `op-index.zh.md`”，以及一个 §5 的 op 名索引表（生成物，防手写漂移）。

**补测试**：`test/docs/op-index-coverage.test.ts` —— 解析 op-index 里的每个 op 名，断言都存在于 `symbol-table.generated.ts`（防索引写不存在的东西）。

---

### 3.9 F9：文档-实现漂移小账

| 位置 | 漂移 | 处理 |
|:--|:--|:--|
| `docs/ops-api-inventory.zh.md:52` | box `at` 写 CENTER | §3.3 改文档 |
| `docs/plans/2026-11-14-circular-pattern-angle-step.md:69-70` | 写 `PATTERN_INVALID_COUNT` / `PATTERN_INVALID_STEP`，实现抛裸 `Error` 文本（`api/replicate.ts:143/148`） | 实现侧补 code：改为 `faijsError('E_PATTERN_INVALID_COUNT', …)` / `E_PATTERN_INVALID_STEP`（统一 `E_` 前缀，和 `E_ARGS_*`/`E_OP_FAILED` 一套）；plan 里的码名回填为本方案的实际码 |
| `faijs-step/1_87/Jante-Arriere/Jante-Arriere.fai.js:140-141` | “多刀只吃第一刀”错注释 | §1.1，随下一批提交改 |

---

## 4. 分类汇总（谁改什么）

### 4.1 改 API 契约（签名 / 语义 / 错误码）

| 项 | 变化 | 兼容性 |
|:--|:--|:--|
| `revolve.angle` | 弧度 → **度**（缺省 360）；补 `paramDims` | 破性（有 π 倍数/启发式兜底 + 存量扫描） |
| `sectionByPlane` | 加 `as?: 'curves'|'faces'` | 纯追加 |
| `boolean/…/common` | **语义不变**，只加 notice + 文档 | 纯追加 |
| `executeScript` | 加 `diagnosticEntries?` | 纯追加 |
| `circularPattern` 等 | 新增错误码 `E_ARGS_POSITIONAL`、`E_ANGLE_OUT_OF_RANGE`、`E_PATTERN_INVALID_*`、`E_SECTION_NOT_PLANAR` | 纯追加 |
| `PartMeasurement` | 加 `consumedAt?` | 纯追加（格式“只追加”纪律） |

### 4.2 改代码实现

| 文件 | 改动 |
|:--|:--|
| `api/revolve.ts` | 度制、`paramDims`、越界守卫 |
| `units.ts` | 新增 `angleSlotToDegrees`、`looksLikePiMultiple`（与 `isRadianByValue` 同源） |
| `api/boolean-op/index.ts` | `common` + 多 tools 的 notice |
| `anchor.ts` / `primitives.ts` | `at` 无 `align` 且 `atAlign ≠ nativeAlign` 时 notice（不改几何） |
| `sdk/**` 或 `api/assert.ts` | `assertPositionalForm`（`E_ARGS_POSITIONAL`） |
| `api/section-by-plane.ts` | `as:'faces'` 分支 + 共面判定 |
| `measurement/measure-roster.ts` | 遍历 `outputs`、加 `consumedAt` |
| `runtime-state` 的 `reportRuntimeNotice` | 收 `meta{code,op,lineNo}` |
| `node-host/execute-script.ts` | 透出 `diagnosticEntries` |
| `api/replicate.ts` | 三个 `Error` 换成带 code 的 `faijsError` |

### 4.3 改文档

| 文件 | 改动 |
|:--|:--|
| `docs/ops-api-inventory.zh.md` | §2 错误表（新码）+ 告警码表；§2.5 锚点表与警告；`revolve`/`boolean`/`intersect`/`sectionByPlane` 小节；顶部指向 op-index |
| `docs/api-contract.md` | §7 多操作数两行表；§8 角度槽位一律度 |
| `docs/op-index.zh.md` | **新建**（意图→op） |
| 代码 JSDoc | `primitives.ts` 的 `at`、`replicate.ts` 的签名、`measure-roster.ts` 头注释 |

### 4.4 补测试（8 个新文件，全部断言具体数字）

| 测试文件 | 覆盖 | 关键断言 |
|:--|:--|:--|
| `test/api/revolve-angle-units.test.ts` | F1 | `9.424777960769378` / `2.356194490192345`×3 / `E_ANGLE_OUT_OF_RANGE` |
| `test/api/boolean-multi-operand-semantics.test.ts` | F2 | `62.831853071795855` vs `0`；`984.292036732051` 逐位 |
| `test/api/anchor-at-defaults.test.ts` | F3 | 5 个 bbox 逐位 + notice 恰一次 |
| `test/api/args-positional-form.test.ts` | F4 | `E_ARGS_POSITIONAL` + message 含规范签名 |
| `test/api/section-by-plane-faces.test.ts` | F5 | 解析 golden：10³→`100`、带孔→`100−4π`、圆环→`16π`、双区域→`200`、斜切→`100/√2`；`E_SECTION_NOT_PLANAR`（见 §9.2 为何换掉 70.09） |
| `test/measurement/roster-alias.test.ts` | F6 | names 含 `alias`；`consumedAt`；`includeConsumed:false` 过滤 |
| `test/node-host/diagnostics-codes.test.ts` | F7 | `W_ANGLE_GUESS` / `W_COINCIDENT_CUT_GUARD` / `W_USE_AFTER_CONSUME` |
| `test/docs/op-index-coverage.test.ts` | F8 | 索引 op 名全部存在于符号表 |

---

## 5. 落地顺序（四批，每批一个可 push 的提交）

| 批 | 内容 | 为什么这个顺序 |
|:--|:--|:--|
| **P0（静默错几何）** | F1 + F2 文档/notice + F3 文档/notice | 这三条会让**算错而不报警**，是唯一会污染几何的类别；F1 有破性，必须最先过存量扫描 |
| **P1（歧义与可见性）** | F4 + F7 + F9 | 都是“让调用方立刻知道写错了”，纯追加、零几何风险 |
| **P2（档位与名册）** | F5 + F6 | 新增能力/修名册，不碰既有几何路径 |
| **P3（可发现性）** | F8 + op-index 生成物 | 纯文档 + 一个覆盖率测试 |

每批的 DoD：

1. `npm test` 全绿（含新测试）；
2. `verify-doc-refs` 通过（本方案改了 `docsRef`，必须跑）；
3. 存量扫描干净：`rg -n "revolve\("` 与 `rg -n "circularPattern\("` 的每一处人工确认；
4. 文档与代码**同一提交**（既有规矩），提交后立刻 `git pull --rebase gitcode main` → `push`。

---

## 6. 显式不做（并写清理由）

| 不做 | 理由 |
|:--|:--|
| 把 `at` 的默认对齐改成“有无 `at` 一致” | 破性几何变更，`drawing` + `1_87` 全部基元会位移；收益（少一条反直觉规则）远小于风险 |
| 给每个 op 加“具名选项”重载 | 会让“位置 vs 对象”二义永久化；正确做法是 `E_ARGS_POSITIONAL` 把位置签名说清楚 |
| 改 `boolean` 的 tools 成组语义为链式 | 成组语义是内核原生、且 `common` 场景真实需要（“这一组刀切到的所有区域”）；只补文档 + notice |
| 把 `measure` 的消费规则默认改成 `error` | warn→error 会打断既有脚本；先补 `diagnosticEntries` 让下游能断言严格模式 |
| 在名册里“伪造”别名终端 | 避免改动 `terminals` 的“可导出件”语义（宿主依赖） |

---

## 7. 验收：这份方案是否解决了“静默”

一条自检线——**把本轮 `1_87` 的历史错误做法重放一遍，应该全部被拦住或说清楚**：

| 历史做法 | 今天的结果 | 修完后的结果 |
|:--|:--|:--|
| `revolve(..., { angle: 90 * DEGREE })` | 静默错几何（3.0531） | `2.356194490192345`（F1） |
| `box(10,10,10)` 当成“居中块” | 静默错 1/8 体积 | notice 指明 `at`/`align` 语义 + 文档表（F3） |
| `cad.cut(base, gaps, dimples)` 怀疑“只吃一刀” | 无从判断 | 文档一句话（链式，逐刀都跑）+ §1.1 撤回（F2/文档） |
| `boolean([s],[a,b],'common')` 得到“离谱值” | 无从判断 | notice 说明成组语义（F2） |
| `circularPattern(pin, {count, angleStep})` | `got undefined` | `E_ARGS_POSITIONAL` + 规范签名（F4） |
| 想算截面面积 | 自己写薄板布尔脚本 | `sectionByPlane(...,{as:'faces'})` + `cad.area`（F5） |
| `let alias = ref` 想在名册里看参考件 | 名册静默缺项 | 名册在册 + `consumedAt`（F6） |
| 比对脚本没打印 `diagnostics` | 三条 warn 全漏 | `diagnosticEntries` + `compare_steps --diagnostics=strict`（F7） |

---

## 8. 附：本文所有数字的取数方式（可复现）

统一经 `faijs-step/scripts/fai_run.mjs` 的 `runScript(code, {measure:true})`（`executeScript` + OCCT 直连），`cad.volume` 取内核体积，`measurements` 取 bbox。

- 整周旋转体理论值：`π(2²−1²)·1 = 9.424777960769378`；
- 单根穿体圆柱：`π·1²·10 = 31.41592653589793`（`box` 居中时），在角点锚点下为 1/4；
- 两刀等价：`999.9999999999998 − 2×7.853981633974483 = 984.292036732051`；
- 缺口楔形截面面积 golden：`70.09 mm²`（`slice_slab.mjs`，半边误切的错值 `35.04`）——**仓外对照值**；
  core 测试改用解析 golden（§9.2）。

> 探针脚本按“先评估复用价值再删”的规矩处理：`_probe_*` 一次性探针本轮**不删**，留在 `faijs-step/_recover/`，等本方案 P0 落地时把其中“角度槽 / 锚点 / 布尔语义”三条升级为 `test/` 里的正式用例（本方案 §4.4 已给文件名）。

---

## 9. 实施记录（落地时发现与方案不一致的地方）

方案是「写的时候以为」的版本，下面是**写完代码/跑完实测**之后的更正。四批已全部落地并 push：

| 批 | commit | 内容 |
|:--|:--|:--|
| P0 | `94633e85` | F1 revolve 度制 + F2 布尔成组可见 + F3 锚点文档 |
| P1 | `aae1c3dd` | F4 位置参数守卫 + F7 结构化诊断 + F9 错误码 |
| P2 | `80526036` | F5 剖面「面」档 + F6 名册纳入别名 |
| P3 | 本提交 | F8 意图索引 + inventory 告警码表 + 本节回填 |

### 9.1 F1 的真实机制与方案写的不同

方案 §3.1 把根因写成「`revolve` 缺 `paramDims.angle` 声明」，并提议在 op 内用
`angleSlotToDegrees` 换算。**实测发现：声明 `paramDims: { angle: 'angle' }` 之后，静态量纲层
（`lang/metadata-extractor.ts` 的 `radianWraps` / `isRadianSource`）会把源码里的 π 表达式改写成
`x * RADIAN`，于是在脚本面 `2 * Math.PI` 到达 op 时已经是 **360**、`Math.PI/2` 已经是 **90**。**

结论：op **不能**再猜一次（会双重换算）。现在 `revolve` 直接按度收值；运行时的
`angleSlotToDegrees` 只兜「宿主直调 / 变量路径」这两条不经静态层的情况；裸小数（如 `1.5708`）
由静态层折成弧度并发 `E_RADIAN_INFERRED` 告警。

### 9.2 F5 的实现比方案多一个陷阱，golden 换成解析值

方案 §3.5 只写了「makeCompound 之后调内核封面前先判共面」。**实测：把全部截面边一次性
`makeWire` 再 `makeFace`，OCCT 会把内环当第二块外区累加** —— 10×10 带 φ4 通孔得
`112.56637061435916`（= 100 + 4π），而正确答案是 `87.43362938564081`（= 100 − 4π）。
所以 `sectionByPlane` 的 faces 档必须：采样端点 → 穿环 → 平面基底投影算有向面积 → 最大者为外环、
其余按「点在环内」归给最小的容器 → `makeFace(外环)` + `addHolesInFace(孔)`。这段装配独立成
`api/section-face.ts`，可单测（共面断言用纯函数喂点）。

**golden 变更**：方案 §4.4 写的 `1_87/Jante-Arriere` 缺口面积 `70.09` 来自仓库外的
`slice_slab.mjs` 实测，装不进 core 的测试（依赖 `C:\my\faijs-step` 里的 STEP）。改用**解析值**
做 golden，同样能卡住累加错误：10³ 中分 `100`、带孔 `100−4π`（并断言 `< 100`）、圆环 `16π`、
双区域 `200`、斜切 `100/√2`、x=5000 大坐标 `100`。`slice_slab.mjs` 的 70.09 保留为仓外对照。

### 9.3 F6 的「别名 vs 已消费」必须分开

方案 §3.6 只说「输入从 `terminals` 扩到 `outputs`」。**实测：`outputs` 里绝大多数是 `cad.cut` /
`cad.fuse` 留下的中间件，全列进摘要会淹掉真正的产物。** 所以按 `consumedAt`（`ConsumeTracker`
当前世代）分成两类：

- `consumedAt` 没有该变量 → 别名（`let alias = b`），**任何时候都在册**；
- 有 → 已消费中间件，**默认不进**，`includeConsumed: true` 时进并打 `/C<行号>`。

顺带实测：已消费的件 BREP 句柄已释放，只剩 mesh 口径（无 `f/e/V/W`），所以 `/C` 对两种
`source` 都要追加（`formatOne` 的早退位置改了）。

### 9.4 F7 落地的码表

方案 §3.7 只列了 3 个告警。实际落地 7 个 `W_*` + 复用 `E_DIM_*`：
`W_ANGLE_GUESS`、`W_COINCIDENT_CUT_GUARD`、`W_BOOLEAN_TOOLS_GROUPED`、`W_ANCHOR_AT_DEFAULT`、
`W_DETERMINISM`、`W_USE_AFTER_CONSUME`、`W_UNCLASSIFIED`。文案与处置已进
`ops-api-inventory` §2.1 的告警码表。

### 9.5 F9 的一个连带发现

`box({ size })` 的 `E_ARGS_FORM` 原本是**裸 `Error`**，而 `toOpFailure` 只认 `.code`，于是到
脚本面变成 `E_OP_FAILED` ——「参数形态写错」和「几何算失败」被压成同一个码。已改成
`faijsError('E_ARGS_FORM', …)`；这条是 P1 跑测试时才暴露的（`args-positional-form.test.ts`
第 3 例先红后绿）。

### 9.6 没做的（方案 §6 之外新增）

- 名册把「已消费件」也做成 BREP 口径：需要在消费瞬间快照测量，属执行期改造，收益小，不做。
- `faijsError` 的 message 在脚本面会出现 `E_XXX: … E_XXX: …` 双前缀（`faijsError` 自带前缀 +
  `toOpFailure` 再补一次）。这是**既存**格式，动它会影响所有 `toThrow(/E_XXX/)` 断言，单独提案。

### 9.7 验收期暴露的两个既有缺陷（P4，同批修掉）

全量跑 core 包时 5 例失败，其中 4 例是 `test/brep/svg` 的超时（`Test timed out in 300000ms`）。
追下去不是「跑得慢」，是 `svgToSolid` 在 logo111.svg 上有两个真实缺陷：

1. **逐对链式 fuse 退化**。8 个轮廓（主体带 8 洞 + 7 个 `<rect>`）链式 `kernel.fuse` 时，
   最后一次融合单独吃 157 s（另一次 232 s），累计 166 s；改成一次 `kernel.fuseAll(solids)`
   后该段 5.5 s。已改，并保留链式作回落（`fuseAll` 抛错时退回，不因优化丢功能）。
2. **共面碎面没合并 → 后续每一步都计时爆炸**。fuse 后同一平面留多张 face，随后
   `translate` 一步要 147 s；补一次 `unifySameDomain` 后 70 ms，整条 `svgToSolid`
   166 s → 4 s（热）。顺带修正体积：共面重复计入让体积偏大约 4.8%（同口径探针
   30496.79 → 29102.70）。

两处都改在 `packages/core/src/brep/svg/svg-to-solid.ts`，并把原本只断言「体积 > 0」的用例
换成钉住 `291.0469` + 120 s 耗时预算（`toBeCloseTo(…, 2)`，同进程连跑两次 6 位相同）。

**同时记下一个没修的既存问题**：该 fixture 融合结果 `isValid=false`，且 `fuseAll` 输出本身
就已经 false（不是 unify 引入的）；`fixShape` 能修好（体积 29102.70 → 29089.77，-0.04%）。
修它会让 `svgToSolid` 的产出几何量整体变动、并影响 STEP 导出与拓扑重建的下游 golden，
不属本次「修失败」，留作单独提案。
