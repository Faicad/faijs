# faijs API 可用性与误用硬化改进方案

> 方案出处：Kimi-K3.2-Flash + WorkBuddy
> 日期：2026-12-24
> 核对基线：faijs 当前源码 `cdd666c0`（`0.53.2` 版本线）

## 1. 样本、方法与总体判断

### 1.1 分析样本

本方案基于相邻目录 `../stl`（STL 逆向参数化建模项目）的全部实测记录与脚本：

- `singles/001–025`、`pairs/001–012` 共 **37 份 `*.notes.md`**（逐模型记录「建模思路 / 犯过的错误与修复 / 验证结果 / 可复用经验」）与对应的 37 份可运行 `*.fai.js`。
- 项目 `AGENTS.md` 第 4 节「faijs 踩坑清单（已实测）」21 条沉淀结论。
- 核对方法：通读全部 37 份记录的错误/经验章节并做关键词定量统计；剔除属于 `stl` 自身分析脚本（`stl_core.js` 的 `sliceAt` 坐标轴序、`planeLoops` 共面环语义、`fitCircle` 三点定圆签名、`getTriangle` 返回嵌套数组）的误用后，把指向 faijs 的问题逐条对照 `cdd666c0` 源码定位，并编写了最小复现用例（M1–M16 编号，含合并项 M3b/M7）在当前代码上实测 `check` 与 `run`。

### 1.2 定量分布

37 份最终脚本中的 `cad.*` 调用频次（总调用与占比反映真实依赖）：

| op | 调用次数 | op | 调用次数 |
|---|---|---|---|
| `alignTo` | 95 | `union` | 31 |
| `extrude` | 88 | `subtract` | 22 |
| `profile` | 85 | `rotate` | 11 |
| `cylinder` | 70 | `cone` / `pattern` | 6 / 6 |
| `box` | 56 | `intersect` / `mirror` | 4 / 4 |
| `setUnits` / `exportStep` | 37 / 37 | `revolve` | 1 |
| `boolean` | 34 | | |

跨记录痛点覆盖度：

| 现象 | 覆盖记录数 |
|---|---|
| 名册输出 `W=no`，记录中专门解释「基线行为、不作缺陷判据」 | **32 / 37** |
| 退回「全部尺寸用纯 mm 裸数推导，入槽位时再 `* MM`」的写法 | **25 / 37** |
| 手工处理「刀具外伸 / 共面布尔退化」并反复试错 | **20 / 37** |
| 讨论平面局部坐标 / 法向方向（尤其 `XZ` 法向 `-Y`、`ZX` 法向 `+Y`） | **8 / 37** |
| 认为 `segments` 必须写直接段字面量、不能用 `.map` / 辅助函数 | **6 / 37** |
| 遇到句柄复用 `already consumed` 提示并改脚本绕开 | **4 / 37** |
| 显式传 `fuzzyValue` 修复或兜底布尔 | **4 / 37** |
| `E_PROFILE_OPEN`（另含大量未写错误码的轮廓不闭合） | **7 / 37** |

同时，37 份脚本里使用下列**已存在的内建参数**的次数：

| 已有内建能力 | 位置 | 37 份脚本中的使用次数 |
|---|---|---|
| `extrude` 的 `both: true`（对称居中拉伸） | `packages/core/src/api/extrude.ts:221` | **0** |
| `extrude` 的 `through`（自动外伸贯穿切削） | `packages/core/src/api/extrude.ts:223` | **0** |
| `extrude` 的 `mode: 'backward'` / `backwardLength` | `packages/core/src/api/extrude.ts:203-207` | **0**（`mode:` 出现的 6 次全部是 `pattern` 的 `mode:'linear'/'sites'`） |
| `profile` 的 `planeOffset` / `diagnose` | `packages/core/src/api/profile.ts:299,304` | **0 / 0** |
| `profile` 的 `snapTolerance` | `packages/core/src/api/profile.ts:311` | **0** |
| 布尔 `expectSolids` / `clearance` / `diagnose` | `packages/core/src/api/boolean-op/index.ts:130-139` | **0 / 0 / 0** |

### 1.3 总体判断

1. **主要矛盾不是几何内核缺功能，而是「内建能力不可发现 + 现有参数名误导」**。`alignTo` 以 95 次高居所有 op 之首，超过 `extrude`（88 次）：模型大量用「`extrude` 往负方向拉，再 `alignTo` 归位」「先建 Z 轴圆柱再 `rotate` 再 `alignTo`」完成本可由 `mode:'backward'`、`both:true`、`through:true` 或轴线参数直接表达的意图，随后再叠加手工刀具外伸去处理共面布尔（20/37 份记录涉及共面外伸试错）。
2. **多处报错文案与 `check` 结果给出错误归因，进而沉淀成错误的群体经验**。例如：`subtract` 传 `compound` 触发的底层 `getBoundingBox` 异常被包装成「近切触/退化接触，建议 `fuzzyValue`/`glue`」；内联 `cad.compound(...)` 触发中文 `E_TOPO_UNTRACKED_INPUT`；官方示例 `examples/modeling/exact-arc-contour.faijs` 同时存在非法 `arc` 段字段与错误的 `extrude` 参数名 `amount` 两处缺陷，`check` 全绿但 `run` 必失败，且 warning 建议的改名动作会把用户直接引入另一个字段报错。用户把这些现象写进项目 `AGENTS.md` 后，后续模型全部照单规避（例如 6 份记录坚信 `.map` 不能生成 `segments`，但实测当前纯表达式 `.map` 已可正常跑通）。此外，`profile` 对自交轮廓不做前置拦截：本次实测自交「蝴蝶结」轮廓 `check`/`run` 双通过，导出 `V=0.00` 的退化实体，而日志中另有两起轮廓自交走出错误体积、全靠外部 STL 比对才被发现（见 5.5）。
3. **`W=no` 作为名册中的默认输出字段，在 86% 的建模任务里出现并失去信息价值**。主路径布尔体检刻意放行 `isValid=false` 的结果，名册却又用 `isValid` 计算 `W=` 标记，导致模型产出正确闭合网格时仍带 `W=no`，最终所有使用者被训练成「永远忽略 `W`」。一旦忽略 `W`，真出现布尔破面时同样无人察觉。
4. **`setUnits` 与量纲推导存在两处会静默产出错误几何或误杀正常数学式的缺陷**：`setUnits('inch')` 下 `Math.*` 推导出的无量纲变量不换算也不告警（同一行 `box(a, 1, 1)` 可产出 `2.0 × 25.4 × 25.4 mm` 的混单位盒子）；规则 D 把「量纲不可知」当成「裸数」拒收 `length/length` 比值，直接逼退 25/37 的模型放弃量纲系统。

下文按工作包（WP1–WP7）给出当前根因、改进设计与可钉死的验收断言。每条验收断言同时列出**当前实测值**与**改进后期望值**，实施时直接落为仓库内长期 `*.test.ts` 测试。

---

## 2. WP1（P0）：名册有效性标记与布尔诊断可信度

### 2.1 `W=no` 口径与主路径放行策略互相矛盾

**现象与记录来源**：`singles/001,002,003,006,007,008,009,010,011,013,014,015,016,017,018,019,020,021,022,023,024,025` 及 `pairs/002,004,005,006,008,009,010` 等 32 份记录均出现 `W=no` 并专门解释；`stl/AGENTS.md` 第 4 节将「所有布尔结果 `W=no`」写成项目基线。

**当前代码根因**：

- 名册字段 `watertight` 定义为 `solid && valid`，其中 `valid` 是 `kernel.isValid(solid)`（OCCT 侧即 `BRepCheck_Analyzer`），输出到文本 `/W=ok|no`：`packages/core/src/measurement/measure-roster.ts:51-60,161-174,231`。`W` 字面缩写是 watertight（水密），实际算的却是 `isSolid && isValid`。
- 布尔出口体检 `finalizeBooleanHealth` 明确设计为：主路径（体积/包围盒不变量通过）**不因 `isValid=false` 拒收**，只对 recovery 重算后的结果按 `requireValid` 拒绝：`packages/core/src/api/internal/boolean-guard.ts:654-666`。注释说明理由是「OCCT 对含 NURBS 叶片的复杂布尔会给出 `isValid=false` 但体积/包围盒合法的结果（旧脚本依赖此行为）」。
- 当前实测（最小用例 M2）：两个相交盒体 `union` 再 `subtract` 一个小方孔，精确体积 `V=1460.00 mm³`（理论 `1500-40=1460`），导出 STL 闭合流形，名册输出 `d 15×10×10/24v/18f/40e/V=1460.00/W=no`。说明普通平面盒体布尔（非 NURBS 叶片）也会触发 `isValid=false`，并非只发生在复杂曲面。

**改进设计**：

1. **先定位 `isValid=false` 的具体 BRepCheck 子原因**：用 `occt-wasm` 句柄对 M2 的布尔结果做一次诊断探针（对比 `union` 前后各子壳 `BRepCheck` 项、`fixShape` 前后结果），确认是 pcurve/3D 曲线公差（`SameParameter`/`CurveOnSurface`）类假阳性还是壳方向/自由边问题，把结论固化为测试。
2. **在布尔 auto-recovery 阶梯中加入「条件性 `fixShape` 修复」一级**：`occt-wasm` 已提供 `fixShape(shape)` 与 `healSolid(shape, tolerance)`（`node_modules/occt-wasm/dist/index.d.ts:971,980`），但当前布尔链未对主路径 `isValid=false` 调用它。新增一级轻量恢复：仅当结果 `isValid===false`、且经 `fixShape` 后 `isValid===true`、且体积相对变化不超过容差（如 `1e-4`）、solid 数不变时，采用修复结果并复用 `W_BOOLEAN_AUTO_RECOVERED` 通知机制。避免对全量正常结果增加无谓开销（入口条件就是 `isValid===false`）。
3. **名册口径修正（严格遵守名册格式「只追加、不改已有字段顺序与分隔符」约束，`measure-roster.ts:209-213`）**：
   - 保持 `W=` 字段位置不变，但把 `W` 的判定与 `BRepCheck` 严格有效性解耦：为 `BrepEngineApi` 或测量层提供真实的壳闭合/自由边判定（每个非退化拓扑边在壳内被引用恰好 2 次，或内核 `isShellClosed` 能力），使 `W` 回归「watertight（闭合水密）」字面含义。OCCT `isSolid` 已保证拓扑闭合时，`W` 应反映闭合而非全量 `BRepCheck`。
   - 在 `W=` 之后追加 `/BV=ok|no`（BRep valid，即 `kernel.isValid`）字段，保留完整有效性可见性而不挤占原字段位置。
   - 当 `BV=no` 而 `W=ok` 时，名册行尾或紧随的 notice 输出一行可读说明（例如 `note: BV=no indicates BRepCheck tolerance/parameterization flag on an otherwise closed solid`），替代当前让用户猜 `W=no` 的局面。
   - 实施前同步检查依赖 `formatMeasurementRoster` 精确字符串的测试（如 `packages/core/test/node-host/measure-roster.test.ts` 中 `P5-1` 用例）并按「只追加」原则更新。

**验收测试断言（两值并钉）**：

| 用例 | 当前实测值 | 改进后期望值 |
|---|---|---|
| M2（相交盒 `union` 后 `subtract`）名册行 | 含 `W=no`，无 `BV` 字段 | 含 `W=ok`（闭合水密）；若 `fixShape` 阶梯生效且内核 `isValid` 修复，则同时含 `BV=ok`；`V=1460.00` 不变 |
| M2 结果导出 STL 的边配对检查 | 每条边恰好 2 个面共享（外部工具实测闭合） | 不变（作为新 `W` 判定的对拍基准） |
| `measure-roster` 既有 `base 60×40×10/8v/6f/12e/V=24000.00/W=ok` 前缀解析 | `W` 在第 6 个斜杠段 | `W=` 段位置与前缀逐字不变，`BV=` 只出现在 `W` 之后 |

### 2.2 `subtract` 遇 `compound` 工具失败，且 hint 开错药方

**现象与记录来源**：`pairs/002` 记录 `cad.subtract(baseBlank, cad.compound([holeL, holeR]))` 报 `getBoundingBox: shape has no geometry`，并将「`subtract` 不支持 compound 工具组」写入 `stl/AGENTS.md` 踩坑清单；`pairs/004` 及后续多个模型据此绕开 `compound`，改用链式 `subtract` 或 `boolean([base], tools, 'subtract')`。

**当前代码根因**（两个独立问题叠加）：

- **内联写法先撞血缘 N1**：当 `cad.compound([t1, t2])` 内联写在 `subtract` 参数里时（用例 M3a），抛 `E_TOPO_UNTRACKED_INPUT`：`<anon> 的第 1 个输入 Shape 没有 PartName（op 内部临时造的件？）。不允许默认成链根——那会产生"能解析但解析错面"的假身份。` 来自 `packages/core/src/topology/naming/lineage.ts:356-369`。原因：血缘 N1 要求 `draft.inputs` 中每个 Shape 都有经顶层变量登记的 `PartName`，内联临时返回的 `compound` 容器对象未获得 `PartName`。注意该错误消息为**中文**，违反同仓 `packages/core/src/cad-runtime/consume-rule.ts:121` 注明的「错误 message 统一英文」约定。
- **变量写法撞 `getBoundingBox` 并被误包装**：即使先 `const tools = cad.compound([t1, t2])` 再 `cad.subtract(base, tools)`（用例 M3b），`check` 依然 OK（`callees` 含 `compound, subtract`），`run` 仍报：
  `[api/boolean] subtract: getBoundingBox: shape has no geometry` + hint `Near-tangent or degenerate contact may cause boolean failure. Try: cad.subtract(a, b, { fuzzyValue: 1e-6 }) ... or { glue: 1 }`。
  - `packages/core/src/api/boolean.ts` 的 `booleanBrep` catch 分支（hint 文本见 `boolean.ts:335,385,518`）把所有非 `OpError`/`FaijsError` 异常一律当成「近切触/布尔退化」并统一附上 `fuzzyValue`/`glue` 建议。
  - 前置防护 `coincidentCutProtect` 直接调用 `kernel.getBoundingBox(tool)`（`packages/core/src/api/internal/coincident-cut.ts:145-153`），未对复合容器/非实体工具做保护；而 `api/boolean.ts` 内虽有针对 `cad.text` 多 solid compound 工具的拆包特例，但未覆盖通用的 `cad.compound` 容器路径。

**改进设计**：

1. **统一在 `booleanBrepImpl` 入口对工具做容器归一**：当 `subtract`（`cut`）的某个工具 Shape 为 `compound`/`compsolid` 且包含多个 solid 成员时，统一用 `getSubShapes(h, 'solid')` 拆成独立工具 Shape 列表，再走既有的多工具成组 `cut` 路径（与 `cad.boolean([base], [t1, t2], 'subtract')` 等价），不依赖特定 op（如 `cad.text`）的特例分支。若 compound 内含非实体成员（wire/face），明确跳过或给出 `E_BOOLEAN_NON_SOLID_TOOL` 精确报错。
2. **修正 `booleanBrep` 错误分类包装**：只有内核布尔运算本身返回失败或几何退化异常时才使用「Near-tangent or degenerate contact」与 `fuzzyValue`/`glue` 提示；对 `getBoundingBox`、`shape has no geometry`、类型不支持、空工具列表等参数/输入结构类错误，单独归类为 `E_BOOLEAN_BAD_INPUT`（或保留原码），hint 指向「检查工具是否为有效实体、是否已释放或被重复消费」，不再把用户引向调 `fuzzyValue`。
3. **`coincidentCutProtect` 防御**：对 `getBoundingBox` 抛错的 tool 返回 `undefined`（跳过共面外扩保护，走主布尔路径），不让预保护的辅助查询成为布尔失败的第一爆点。
4. **血缘 N1 支持合法的脚本内联临时 Shape**（见 2.3）。

**验收测试断言（两值并钉）**：

| 用例 | 当前实测值 | 改进后期望值 |
|---|---|---|
| M3b（`tools = compound([t1,t2])` 后 `subtract(base, tools)`） | `run` 抛 `getBoundingBox: shape has no geometry`，hint 含 `fuzzyValue` | `run` 成功；`r` 体积精确等于 `4000 - 2×π×2²×10 = 4000 - 80π`（约 `3748.673 mm³`）；无错误 hint |
| M3a（`subtract(base, cad.compound([t1,t2]))` 内联写法） | 抛中文 `E_TOPO_UNTRACKED_INPUT`，无英文 code 前缀展示一致性 | `run` 成功且与 M3b 体积逐位一致；或若保留 N1 拒绝，则错误消息为英文 `E_TOPO_UNTRACKED_INPUT` 且给出 `const tool = ...` 改写示例（本方案优先前者：直接支持内联） |

### 2.3 内联嵌套 op 的血缘 N1 限制与错误文案

**现象**：`pairs/011` 的 `alignTo(extrude(profile(...)))` 可运行，而 `subtract(base, cad.compound([t1, t2]))` 因索引 1 输入（`compound` 容器 Shape）无 `PartName` 被拒。两条都是脚本作者正常的嵌套表达式写法，行为却不同；报错文案还猜测「op 内部临时造的件？」，把内部拓扑身份机制的约束当成用户错误。

**根因**：`packages/core/src/topology/naming/lineage.ts:356-369` 的 N1 一刀切要求 `draft.inputs` 里每个 Shape 都有已登记的 `PartName`；而 `PartName` 的登记（`packages/core/src/cad-runtime/direct-executor.ts` 的 `registerOutputIdentity`）只发生在语句/解构产出赋值时，语句内部子表达式产生的 Shape 没有统一的匿名身份登记。N1 的本意是防止「op 内部绕过脚本私自 new 一个壳混进血缘导致选错面」，不应惩罚脚本表达式树里的合法子节点。

**改进设计**：

1. **在 op 调用边界统一补登记子表达式临时 Shape 的身份**：在执行器（或 `defineOp` 包装层收集 `draft.inputs` 的位置）对属于当前语句表达式求值产生、但尚未有 `PartName` 的输入 Shape，分配确定性匿名 `PartName`（如 `<stmtId>.anon0`、`<stmtId>.anon1` 按出现顺序编号）并写入名称映射后再进入血缘 `register`。这样 `lineage.ts` 的 N1 仍然能拦住「op 内部在 `brep()` 执行过程中私自造壳塞进 inputs」的情况（那种壳在 op 边界之外才产生，预登记抓不到它，依然触发 N1），同时放行脚本作者的嵌套调用。
2. **N1/N2/N3 的 `LineageError` 消息统一改为英文**（`lineage.ts:342-365`），并在 N1 hint 中附上输入序号与「若是脚本内联子调用，请确认父 op 已升级到支持匿名中间输入的版本；或先赋值给顶层变量 `const tmp = ...`」的可操作指引。保留内部 `code` 与 `details` 结构化字段供宿主 i18n。

**验收测试断言**：

- 用例 `const r = cad.subtract(base, cad.compound([t1, t2]))`：当前抛 `E_TOPO_UNTRACKED_INPUT`；改进后 `run` 成功，且 `r` 的血缘 `inputs` 长度、后续拓扑命名查询（如 `r` 上的面选择器或体积）不抛错。
- 构造一个测试专用 op，在其 `brep` 实现内部自行创建一个新 `box` 句柄混入 `draft.inputs`：当前与改进后都必须继续抛 `E_TOPO_UNTRACKED_INPUT`（证明 N1 防内部私造壳的能力未被削弱）。

### 2.4 基元退化参数的前置拦截与 `cone(r, r, h)`

**现象**：`singles/011` 盲孔等径段用 `cad.cone(R, R, h)` 被 OCCT 拒绝，报 `makeCone: cone with two identic radii`，需手工改成 `cylinder`。同时 `singles/012` 遇到 `centerStartEndArc` 半圆 `short/long` 歧义（见 WP4）。

**改进设计**：在 `cone` op 入口（`packages/core/src/api/primitives.ts` 中 `cone` 的参数归一处）对 `bottomRadius === topRadius`（含两者均为 0 的退化先拦）直接归一调用 `cylinder` 路径（或先走 `cylinder` 再保持相同返回形态），并发出一次低噪音 info 或直接静默等价处理（纯数学等价、无歧义，可直接静默归一，文档 `@note` 注明「`bottomRadius === topRadius` 自动按 `cylinder` 构造」）。`bottomRadius` 或 `topRadius` 为 0 的另一端为锥顶合法，不拦；两端均为 0 时给 `E_PRIMITIVE_DEGENERATE` 明确参数错误而非 OCCT 英文拼写错误串。

**验收测试断言**：

- `cad.cone(5*MM, 5*MM, 10*MM)`：当前抛含 `two identic radii` 的内核错误；改进后返回单 solid，体积 `π×25×10 ≈ 785.398 mm³`，与 `cad.cylinder(5*MM, 10*MM)` 体积差 `< 1e-9 mm³`。
- `cad.cone(0, 0, 10*MM)`：改进后抛带明确 `code`（如 `E_PRIMITIVE_DEGENERATE`）的参数错误，消息含 `both radii are zero`。

---

## 3. WP2（P0）：`setUnits` 默认单位换算的静默混单位漏洞

### 3.1 现象与实测证据

`stl/AGENTS.md` 与 `singles/001`、`012` 记录的经验是「`setUnits` 只包裸数字字面量、不包变量，所以所有参数必须显式 `* INCH`」。在当前 `cdd666c0` 上实测发现情况已变化、但漏洞比旧记录更隐蔽：

1. **纯字面量变量已经会换算**：用例 M6 `cad.setUnits({ length: 'inch' }); const x = 1; cad.box(x, 2, 3)`，`run` 实测 bbox 为 **`25.4 × 50.8 × 76.2 mm`**（`x` 正确换算成 1 英寸）。
2. **嵌套 `profile` 槽位里的纯字面量变量也已换算**：用例 M11（`setUnits('inch')` 下 `profile` 四个 `line` 的 `x1/y1/x2/y2` 全用变量 `x=1`，`extrude` 的 `length: x`），实测挤出实体为 **`25.4 × 25.4 × 25.4 mm`**。
3. **含 `Math.*` 的变量被静默按 mm 处理，与同一行的裸数字单位不一致**：用例 M12：
   ```js
   cad.setUnits({ length: 'inch' })
   const a = Math.sqrt(4)   // 2，应表示 2 英寸
   const b = 2 * Math.PI    // ≈6.2832
   const boxA = cad.box(a, 1, 1)
   const boxB = cad.box(b, 1, 1, { pnt: [10 * INCH, 0, 0] })
   ```
   `check` 输出 **OK，0 error，0 warning**（没有裸数字警告，因为 `setUnits` 已声明默认单位）；`run` 实测输出：
   - `boxA` 的 bbox 是 `[0,2] × [0,25.4] × [0,25.4]`（体积 `1290.32 mm³`）——变量 `a` 按 **2 mm** 解释，而同一行第 2、3 个参数裸数字 `1` 却按 **25.4 mm** 换算；
   - `boxB` 的 x 尺寸为 **`6.2832 mm`** 而非 `159.464 mm`，直接落在 `10*INCH = 254 mm` 起点旁形成 2 个不连通实体（并触发 `W_BOOLEAN_MULTI_SOLID`）。

### 3.2 当前代码根因

- `packages/core/src/lang/metadata-extractor.ts:994-1010`：`checkDim` 仅在 `actualDim === 'bare'` 分支里 push `ctx.unitWraps`（把源码区间包成 `(src) * INCH`）。
- 同文件 `inferDim`（725 行起）对 `CallExpression` 的处理（`812-824` 行）只识别 `DEGREE/RADIAN`、角度转换函数和返回弧度的反三角函数，其余 `Math.sqrt`/`Math.sin` 等一律返回 `null`（不可知）；对含 `Math.PI` 的 `MemberExpression` 走 `default: return null`（`836-837` 行）。
- `a` 和 `b` 在 `const` 声明处因此以 `null`（unknown）记入量纲环境；传到 `length` 槽位时 `inferDim` 为 `null`，既不满足 `actualDim === 'bare'` 而跳过 `unitWraps`，又按 R5「不可知放行」跳过了 `bareNumberSites` 警告——最终运行时按脚本基本单位 mm 原样执行，与同行其它被包 `* INCH` 的参数发生静默单位分裂。

### 3.3 改进设计

`setUnits({ length: 'inch' })` 的用户心智契约应当是：**「凡是填入长度槽位、且没有自带明确长度量纲（如 `* MM` / `* INCH`）的数值表达式，一律按脚本声明的默认长度单位解释」**。当前 `checkDim` 对 `bare` 与 `null` 区别对待，违背了这一契约。修改 `metadata-extractor.ts` 的 `checkDim`（`994` 行附近）：

1. 当 `scriptDimUnit !== undefined`（脚本显式声明了该维度默认单位）时，`unitWraps` 的包裹条件从 `actualDim === 'bare'` 放宽为 **`actualDim === 'bare' || actualDim === null`**（即：只要不是已确定的具体量纲如 `length`/`angle`，或者量纲冲突哨兵，一律包裹 `* <UNIT>`）。
   - 不会双重换算：`const x = 2 * MM` 的 `inferDim(x)` 是 `'length'`，不属于 `'bare'`/`null`，不会被再包 `INCH`。
   - 半径/向量槽位一致性：确认 `contoursDimSpec`（`packages/core/src/sketch/dim-spec.ts` 或 `profile.ts` 引用的段字段量纲表）对 `x1/y1/radius` 等所有长度子字段都走同一套 `checkDim` 与 `unitWraps` 收集逻辑（M11 已验证 `line` 的 `x1` 会包；实施时用测试把圆弧的 `radius`、`centerAngleArc` 的 `cx/cy` 等一并覆盖）。
   - 若 `actualDim` 是具体其它量纲（如把 `angle` 传给 `length` 槽），继续走原有 `E_DIM_MISMATCH` 分支，不受影响。
2. **角度槽位同规则对齐**：`setUnits({ angle: 'degree' })` 下，`angle` 槽位里 `inferDim` 为 `null` 的表达式（如 `const a = 30 * Math.PI / 180` 若被识别为 angle 则不包；若是 `Math.atan(...)` 已返回 `'angle'` 不包；若是纯数 `null` 表达式则包 `DEGREE(...)`）同样按「`bare` 或 `null` 才包 `DEGREE`」统一，避免 `Math.PI` 类无量纲常量算式在角度槽里被包两次或漏包（已显式含 `RADIAN` 的推断为 `'angle'` 不包）。
3. **警告文案校准**：保留未声明 `setUnits` 时的 `bareNumberSites` 裸数警告现状；补充在 `setUnits` 已声明时若检测到 `MM`/`INCH` 显式换算混用为合法行为（不警告），仅在文档和 `setUnits` JSDoc 中写清上述换算契约。

**验收测试断言（两值并钉）**：

| 用例 | 当前实测值 | 改进后期望值 |
|---|---|---|
| M12（`setUnits inch`，`a=Math.sqrt(4)`，`box(a, 1, 1)`） | `check` 0 警告；`boxA` 实测 bbox `2.0 × 25.4 × 25.4 mm`（体积 `1290.32 mm³`），`boxB` 实测 x 尺寸 `6.2832 mm`（体积 `4053.66 mm³`） | `boxA` 尺寸 **`50.8 × 25.4 × 25.4 mm`**（2 英寸 × 1 英寸 × 1 英寸），体积 `32774.752 mm³`（`50.8×25.4×25.4`），`boxB` x 尺寸 `2π × 25.4 ≈ 159.464 mm` |
| `const x = 2 * MM` 在 `setUnits('inch')` 下传入 `box(x, x, x)` | 需验证不双重换算 | 尺寸恒为 `2 × 2 × 2 mm`（不得变成 `50.8 mm` 或重复乘 `MM`） |
| M6（`const x = 1`）与 M11（`profile` 变量坐标） | 尺寸 `25.4 mm` | 尺寸保持 `25.4 mm`（防回归） |

---

## 4. WP3（P1）：量纲推导准确度与规则 D 误杀

### 4.1 `Math.*` 量纲 `null` 污染与 `E_DIM_DIVIDE_BY_UNIT` 误报

**现象与记录来源**：`singles/001` 因 `(lowerRise*x + lowerC + ...)/lowerRun` 报 `division by a value carrying length is not a unit conversion`；`singles/005` 因 `const hRatio = (nubZ - bottomZ) / centerDist` 报 `E_DIM_DIVIDE_BY_UNIT`（其中 `nubZ` 含 `Math.sin` 推导）。两份记录总结的规避经验都是「几何推导全用纯 mm 裸数，进槽位再 `* MM`」——25/37 的最终脚本都退成了这种写法。

**当前代码根因**：

- `inferDim` 的 `CallExpression` 分支（`packages/core/src/lang/metadata-extractor.ts:812-824`）把 `Math.sin`/`Math.cos`/`Math.tan`/`Math.sqrt` 等纯数学函数返回 `null`（unknown），而不是 `'bare'`（无量纲数）。
- `'*'` 分支（`772-780` 行）要求 `left === 'bare'` 才认为乘法一边是纯数：`length * Math.sin(φ)` 因右侧为 `null` 而落入末尾 `return null`（量纲丢失）。同理 `length - null` 在 `'+'/'-'` 分支（`791-806` 行）落入 `return null`。
- 规则 D（`metadata-extractor.ts:1175` 起）判据只检查除数带量纲且被除数 `concreteDim(inferDim(left))` 为空就报错：
  ```text
  const rightDim = concreteDim(inferDim(node.right, ctx.dimEnv))
  if (!rightDim) return false
  if (concreteDim(inferDim(node.left, ctx.dimEnv))) return false
  ```
  `concreteDim` 对 `'bare'`（裸数）和 `null`（不可知）都返回 `null`。代码注释把「不可知/dim」也当成「`1/dim` 无法表示」一起拒收，导致被除数只要含一个 `Math.sin` 或一个量纲未登记的中间变量，合法的 `length / length` 就被误杀。

**当前实测**（用例 M4）：
```js
const a = 10 * MM
const b = a * Math.sin(0.5)
const ratio = (b + a) / a
const box1 = cad.box(ratio * 10 * MM, 5 * MM, 5 * MM)
```
`check` 报错：`[dimension] [parser] line 3: division by a value carrying length is not a unit conversion: "(b + a) / a"...`。而数学上 `b`、`a` 都是长度，比值 `≈1.4794` 是无量纲数。

**改进设计**：

1. **补齐 `inferDim` 的数学函数与常用数学常数规则**（`metadata-extractor.ts` 的 `CallExpression` / `MemberExpression`）：
   - `Math.PI`、`Math.E`、`Math.SQRT1_2` 等数学常数 `MemberExpression` → `'bare'`。
   - 纯数数学函数（`Math.sin/cos/tan/asin/acos/atan/exp/log/log10/log2/sqrt/cbrt/abs/sign` 中参数按无量纲处理的函数）：当参数 `inferDim` 为 `'bare'` 或 `null` 时返回 `'bare'`；当参数为 `'angle'` 时，`sin/cos/tan` 返回 `'bare'`（这正好让 `a * Math.sin(phi)` 中 `phi` 为 angle 或 bare 时乘积都保持 `length`！），`asin/acos/atan` 保持现有 `'angle'`。
   - `Math.sqrt`：对 `'bare'` 返回 `'bare'`；对 `'length'` 返回 `null`（面积平方根超出 `DimName` 简单枚举，保持不可知，不进槽位硬判）。
   - 保持量纲的同参函数（`Math.abs/min/max/floor/ceil/round`）：若所有数值参数 `inferDim` 相同且非空（如都为 `'length'`）则返回该量纲（`Math.max(wallA, wallB)` 不再丢长度量纲）；否则参数均 `'bare'`/`null` 时返回 `'bare'`。
   - 同理检查全局 `hypot`（若允许调用）与自定义纯数函数返回值环境记录：用户顶层函数 `const slopeOf = (rise, run) => rise / run` 若经 `dimEnv` 无法推导保持 `null` 即可（配合下面规则 D 的 `null` 放行，不会再被误杀）。
2. **规则 D 只拒「确证的裸数除量纲」**：将第 3 个判断改为仅当 `inferDim(node.left, ctx.dimEnv) === 'bare'` 时报 `E_DIM_DIVIDE_BY_UNIT`；当左侧为 `null`（不可知）时遵循全局 R5 原则直接 `return false` 放行（运行期值就是普通 JS number 除 number，如果运行期真是 `bare/length` 得到的也是普通缩放系数，在几何槽位里无害；若填入长度槽位且有默认单位，则由 WP2 的 `unitWraps` 规则按数值处理）。`%` 取模同理。
3. **修正规则 D 报错文案中的误导示例**：现有 hint 写 `for a dimensionless ratio give the dividend the same dimension (\`a / (2 * MM)\`)`——`a / (2 * MM)` 若 `a` 是长度得到的是无量纲比值没错，但字面示例把除数写死成 `2 * MM` 很费解，且对 `singles/001` 的 `length/length` 场景应直接告诉用户「两侧同量纲相除本来就是合法比值；当前报错是因为左侧量纲被识别成了裸数」。改进后消息明确说明「left operand was inferred as a bare number while divisor has dimension `length`; if both are lengths in base units, keep `* MM` on the dividend or compute the ratio from two `length`-typed variables」。

**验收测试断言（两值并钉）**：

| 用例 | 当前实测值 | 改进后期望值 |
|---|---|---|
| M4（`a=10*MM, b=a*Math.sin(0.5), (b+a)/a`） | `check` 报 `E_DIM_DIVIDE_BY_UNIT`，`run` 同错失败 | `check` 0 error 通过；`box1` x 尺寸为 `(sin(0.5)+1)*10 ≈ 14.7942 mm`（总长乘 `10*MM` 比例后按脚本单位） |
| 纯长度变量相除 `const ratio = (10*MM) / (4*MM)` | 通过 | 保持通过 |
| 确证裸数除长度 `(10 + 2) / (4 * MM)` 传入非长度上下文（或按规则设计边界） | 报 `E_DIM_DIVIDE_BY_UNIT` | 仍报 `E_DIM_DIVIDE_BY_UNIT`（防过度放开误改单位语义） |
| `const m = Math.max(wallA, wallB)`（均为 `* MM`）后用于 `length` 槽位 | `inferDim` 返回 `null` | `inferDim` 返回 `'length'`，`check` 不产生任何裸数警告 |

### 4.2 保留名与沙箱标识符冲突的报错观感（`MM` 重声明、`top` 被禁）

**现象**：
1. `singles/004` 写 `const MM = 1`，`check` 报 `[security] SEC_RESERVED_ASSIGN: cannot declare reserved unit name "MM"`。`[security]` 标签与 `SEC_` 前缀让用户以为触发了代码安全沙箱漏洞，而不是「内置常量名冲突」。
2. 本次补测（用例 M15）：写 `const top = 10 * MM` 后用于轮廓坐标，`check` 报 `[security] [parser] line 3: [security] SEC_IDENT line 3: "top" is not allowed (line 3)`，`run` 同样失败。根因在 `packages/core/src/lang/security-scanner.ts:88-105`：`S1_IDENTS` 黑名单把浏览器全局逃逸别名 `'self'`、`'top'`、`'parent'`、`'frames'` 与 `eval`/`process` 放在同一组一律拦截（`security-scanner.ts:646-651`）。但在机械建模脚本里 `top`/`self`（如顶面高度、自身偏置）是极自然的局部常量名。同时报错字符串出现 `[security] ... [security] SEC_IDENT line 3: ... (line 3)` 的三重重复包装（安全扫描器内嵌一次、parser 外层再包一次、CLI 行号又追加一次）。

**改进设计**：
- 对 `SEC_RESERVED_ASSIGN`（检查点 `security-scanner.ts:401-404` 等）保留原错误码不变、只优化 message 与 hint 前置说明：`'MM' is the built-in millimeter unit constant (1 mm in base units); omit the declaration and write '... * MM' directly. Custom local constants must use a non-unit name (e.g. wallMm)`。
- 对 `SEC_IDENT`（`security-scanner.ts:650`）按名字类别拆分文案与策略：
  - 真正危险的代码执行/逃逸标识符（`eval`、`Function`、`globalThis`、`process`、`require` 等）维持硬拦截与现有文案核心语义。
  - 对 `top`、`self`、`parent`、`frames` 这类**仅在作为自由标识符读取 `globalThis` 时才有逃逸意义**的浏览器窗口别名，优先改为「按作用域判定」：若当前作用域已声明同名局部 `const`/`let` 变量（AST 解释执行只读局部绑定，不触碰 `globalThis`），放行局部绑定；未声明的自由引用仍拦截。若安全评审不允许局部遮蔽，则至少给出领域友好的专属 hint：`'top' is on the sandbox browser-global blocklist; rename this local constant to a domain name like topZ or upperSegs`。
- 清理 `security-scanner.ts` message 内嵌的 `[security] SEC_IDENT line N` 前缀与 `metadata-extractor.ts` / CLI 外层的重复行号拼接，保证最终 CLI 只显示一层 `[security] E_CODE line N: ...` 与一个 `line: N` 字段。

**验收测试断言（两值并钉）**：
- `const MM = 1`：当前报 `[security] SEC_RESERVED_ASSIGN`；改进后仍拦截，且 message 首句含 `built-in millimeter unit constant` 与替代写法提示。
- `const top = 10 * MM`（M15）：当前报三重嵌套的 `"top" is not allowed`；改进后按选定策略要么正常执行且 `top` 等于 `10 mm`，要么给出单层前缀且含 `rename this local constant`（或 `topZ` 建议）的错误，绝不出现重复 `[security]`/`line N`。



---

## 5. WP4（P1）：`profile` 段模型收敛、闭合安全网与 `check` 预检对齐

### 5.1 圆弧段 kind 与字段规则过多、报错只列混合字段表

**当前事实**：

- `packages/core/src/api/profile.ts:450-454` 的 `KNOWN_SEGMENT_KINDS` 共 **14 种** `kind`，其中**圆弧类达 9 种**：legacy `arc`（已 `@deprecated`）、`centerAngleArc`、`centerSweepArc`、`centerStartEndArc`、`threePointArc`、`radiusArc`、`sagittaArc`、`tangentArc`、`tangentRadiusArc`（定义见 `profile.ts:51-157`）。方向表达就有三套词汇：布尔 `ccw`、无符号 `sweepAngle`（正负表方向）、字符串 `direction: 'short'|'long'|'ccw'|'cw'`。
- `ARC_FIELD_RULES`（`profile.ts:463` 起）把 `required` 和 `optional` 分开存储，但报错消息只输出一行合并的 `valid fields are: ...`（用例 M1 实测输出：`valid fields are: cx, cy, radius, startAngle, endAngle, ccw, x1, y1, x2, y2`）。用户看不出哪些是必填、哪些是多给的。

**改进设计**：

1. **报错消息结构化拆分**：`E_PROFILE_SEG_FIELD` 在 `profile.ts` 字段校验处改为分两段列出：
   - 多余字段时：`unsupported field "radius" for kind "centerStartEndArc" (radius is determined by cx, cy and the two endpoints).`（若 `extra` 的 key 与必填字段名编辑距离 ≤2，提示 `did you mean "radius"?` 之类仅对真拼写错误，或针对已知易混组合给专属提示）。
   - 缺少必填字段时单独先检查并列出：`missing required field(s) for kind "centerAngleArc": radius, startAngle, endAngle, ccw (valid optional fields: ...)`。先报 missing 还是先报 unsupported：两者同时列出，但分行/分句标清 `missing` 与 `unsupported`，不让用户改完一个错再撞下一个错。
2. **`clockwise` 专属迁移 hint 与官方示例修复（实测铁证）**：
   - 官方示例 `examples/modeling/exact-arc-contour.faijs:17`（后缀是 `.faijs`）当前内容：
     `{ kind: 'arc', x1: 40, y1: 0, x2: 0, y2: 0, cx: 20, cy: 0, clockwise: false }`
     它**既没有 `radius/startAngle/endAngle/ccw` 四个必填字段，又带了非法字段 `clockwise`**。
   - 同一文件第 21 行还有**第二处独立必炸缺陷**：`const s = cad.extrude(sk, { amount: 5 })`——`ExtrudeOptions` 的参数名是 `length`（`extrude.ts:198-199`），根本没有 `amount`。`extrude` 对未知选项键不做拦截，`o.length` 为 `undefined`，直到运行期参数守卫才抛 `E_EXTRUDE_ZERO_LENGTH: extrude.length must be a non-zero finite number, got undefined`（`extrude.ts:413` 等）。
   - 用例实测当前仓库行为：
     - M1（只把段原样取出）：`faijs check` 输出 **OK（仅 `arc` deprecated 等 warning）**；`faijs run` 必抛 `E_PROFILE_SEG_FIELD: contour 0 segment 3 (arc) has unsupported field "clockwise"`。
     - M16（把第 4 段改成合法的 `centerAngleArc`，保留第 21 行 `amount: 5` 不动）：`check` 依然 **OK（0 error）**，`run` 在 `extrude` 抛 **`E_EXTRUDE_ZERO_LENGTH ... got undefined`**。也就是说，用户就算照着 deprecation warning 把第 17 行改对，下一步照样撞上 `amount` 这颗雷。
   - 这就是 `singles/001` 踩坑与 `stl/AGENTS.md`「老示例用 `clockwise` 会报错」的完整机制：示例本身已坏，`check` 既不查段字段也不查 `extrude` 选项键，warning 又只让改 `kind` 名字；用户把 `kind` 改成 `centerAngleArc` 而保留 `clockwise`（或照抄其它段的字段）后立即在 `run` 时报错，且 `ccw` 与 `clockwise` 方向语义相反（`ccw = !clockwise`）。
   - 改进措施：
     a) 立即修复 `examples/modeling/exact-arc-contour.faijs` 两处错误：该文件第 5–10 行定义 `const r = 10` 与 `arcPoints`（`start:[0,0], end:[2*r,0], mid:[r,-r]`，对应宽 `2r=20` 的下半圆），但第 14–17 行硬编码的直线宽度却是 `40`、`cx:20`，且 `arcPoints` 从未被引用——文件内部几何尺寸本身就不自洽。修复时统一以 `r` 和 `arcPoints` 驱动直线宽度（或明确取 `r = 20` 配宽 `40`），第 4 段改为完整的 `centerAngleArc`（宽 40、`r=20` 时 `cx:20, cy:0, radius:20, startAngle:0, endAngle:-Math.PI, ccw:false`，起点 `(40,0)` 经 `(20,-20)` 到 `(0,0)` 恰好为下半圆），第 21 行把 `{ amount: 5 }` 改为 `{ length: 5 }`（示例同时显式写单位或 `setUnits` 以免裸数 warning）。
     b) 把 `examples/modeling/*.faijs` 全量纳入示例冒烟测试：每个示例必须同时通过 `cliCheck`（0 error）与 `cliRun`（成功导出且 BREP 体积 > 0）。防住「`check` 绿、`run` 炸」的示例腐化。
     c) 字段校验遇到未知字段 `clockwise` 时，hint 明确写：`'clockwise' was replaced by boolean 'ccw' with INVERTED polarity (ccw: false corresponds to clockwise: true). Changing kind "arc" to "centerAngleArc" alone is not enough; also provide cx, cy, radius, startAngle, endAngle (in radians).` 同时 parser 的 `arc` deprecation warning 文案补上字段映射提醒，不再只写「use kind 'centerAngleArc'」。
     d) **`extrude` 未知选项键前置拦截**：在 `assertExtrudeOptions`（`extrude.ts` 参数校验处）对非 undefined 的未知自有键抛参数错误；当对象字面量出现在脚本 `cad.extrude(sk, { ... })` 中时，`cliCheck` 同步做静态键名检查。报错 hint 对 `amount` 直接给出 `did you mean "length"?`（编辑距离匹配），不再等到运行期用 `E_EXTRUDE_ZERO_LENGTH` 误导用户去查拉伸长度数值。

**验收测试断言**：

- `examples/modeling/exact-arc-contour.faijs`：当前 `check` OK 但 `run` 先抛 `E_PROFILE_SEG_FIELD`（修段后则抛 `E_EXTRUDE_ZERO_LENGTH`）；两处都修复后 `check` 0 error、`run` 成功且实体 `volume > 0`（若采用宽 40、矩形高 30、半径 20 下半圆，解析截面积为 `40×30 + π×20²/2 = 1200 + 200π mm²`，`extrude({ length: 5 })` 的期望 BREP 体积为 `6000 + 1000π ≈ 9141.593 mm³`，测试按解析式计算期望值断言相对误差 `< 1e-6`）。
- `cad.extrude(sk, { amount: 5 })`（M16）：当前 `check` 0 error、`run` 抛 `E_EXTRUDE_ZERO_LENGTH`；改进后 `check` 与 `run` 均报未知选项键错误且 hint 含 `did you mean "length"`，不再出现 `ZERO_LENGTH`。
- `kind:'centerStartEndArc'` 多传 `radius`（`pairs/010` 踩坑）：报错消息同时包含 `unsupported field "radius"` 和 `cx, cy, x1, y1, x2, y2, direction` 的必填清单，且 hint 说明 `radius is derived from endpoints and center`。

### 5.2 半圆歧义与重复手搓腰形/胶囊轮廓

**现象**：

- `singles/012`、`pairs/011`、`pairs/012` 三次记录：`centerStartEndArc` 用 `direction:'short'|'long'` 在两端恰为直径两端（180°）时报歧义错误，被迫改用 `threePointArc` 或 `ccw/cw`。
- 当前 `packages/core/src/geometry2d/adapt.ts:349` 在 `Math.abs(ccwDelta - Math.PI) <= 1e-7` 时抛 `E_PROFILE_ARC_DEGENERATE: start and end are diametrically opposite; short/long is ambiguous — use direction ccw or cw`。这条错误消息本身是清楚的，问题在于**用户难以预判自己的两端是不是恰好 180°**（参数一改就可能刚好 180°，例如 `singles/012` 改参数后槽拱变成精确半圆）。
- 同时，腰形孔（slot / stadium / 跑道形轮廓）在 37 个模型中被重复手写了十几次（`singles/003,009,013,020,025`、`pairs/002,012` 等）：每次都是「两条平行直线 + 两端半圆」，每次都要手算圆心距、切点、`startAngle/endAngle/ccw` 或三点弧中点，然后撞上闭合和绕向错误（`singles/009` 甚至专门把「腰形孔轮廓写法」列为经验总结）。直线与圆相切点求法也在 `pairs/002`、`singles/019` 重复手写 `atan2 + acos` 与角平分线中点公式。

**改进设计**：新增一组**纯数据几何段生成器**（不是 BREP op，返回普通 `ProfileSeg[]` / 点数组对象，不创建内核句柄、不进 `terminals`、不触发 `lineConsumes` 与 `PartName` 消费规则，因此可以在变量、辅助函数、`.map`、`.concat` 里自由组合后整体传给 `cad.profile`）：

1. `cad.segLine(x1, y1, x2, y2)` → `{ kind:'line', x1, y1, x2, y2 }`（内部已验证 `line()` 辅助函数可用，见 5.4，提供官方标准名后用户不必各自造轮子）。
2. `cad.slotSegments(x1, y1, x2, y2, r)`：给定两端半圆圆心与半径 `r`，按两端连线方向自动返回 4 段逆时针闭合段（2 条切线 + 2 个 `threePointArc` 半圆），切点由法向向量解析给出；若两端距离 `d <= 2r` 的退化边界（同心整圆或相交退化）给明确参数错误。`x1,y1,x2,y2` 走长度量纲槽位，`r` 走长度量纲。
3. `cad.arcSeg(x1, y1, x2, y2, options: { radius: number, side: 'left' | 'right', span?: 'short' | 'long' })` 或直接复用已有 `kind:'radiusArc'`（`profile.ts:116-125` 已定义 `radiusArc` 带 `side:'left'|'right'` 与 `span:'short'|'long'`！）——调查发现 `radiusArc` 这种「给两端点+半径+左右侧」的直观段类型**已经在 API 里存在**，但 37 个最终脚本中使用次数为 **0**（段类型统计：`line` 519、`centerAngleArc` 86、`threePointArc` 36、`centerStartEndArc` 25、`centerSweepArc` 10，`radiusArc`/`sagittaArc`/`tangentArc` 全为 0）！这再次证明问题在可发现性而非数量不够。因此不新造 `arcSeg`，改为：
   - 在 `ops-api-inventory.zh.md` 的 `profile` 章节与 `parametric-recipes.zh.md` 中给一张**「已知条件 → 推荐 kind」决策表**（已知圆心半径起止角 → `centerAngleArc`；已知圆心和有符号扫角 → `centerSweepArc`；已知两端点+圆心+行进方向 → `centerStartEndArc` + `ccw/cw`；已知两端点+半径+在行进方向左侧/右侧 → `radiusArc`；已知圆上三点 → `threePointArc`）。
   - 只为重复率最高、手算最易错的「腰形/胶囊孔」提供 `cad.slotSegments`（或作为纯函数数据助手导出，避免占用 cad op 表；若放进 `cad` 命名空间，因其返回值是纯数组而非 `Shape`，需在 `lineConsumes` R3 自然不消费，且 `cliCheck` 的 unknown-op 检查已认 `known` 表即可）。
4. **半圆歧义的智能回退**：`adapt.ts:349` 的报错发生在只有单段上下文时；在 `profileSegToCurve` 或 `toContourBlueprints` 层面可拿到整环相邻段：当 `centerStartEndArc` 为 `short/long` 且恰为 180° 时，若相邻直线段在起点处存在非平行切向（可推断行进转弯方向），或者 contour 其它部分绕向已确定，可按行进方向自动选定弧侧并发出一条明确 notice（`I_PROFILE_ARC_SEMICIRCLE_SIDE` 说明自动选了 `ccw` 还是 `cw`）；仅当完全孤立无法判断时才保留原报错。为避免「静默猜错侧」风险，更稳妥的做法是**不做静默猜测**，而是把 180° 报错的 hint 强化为带具体数值的改写模板：直接给出把该段替换为 `threePointArc` 的完整 JSON（含算好的弧中点 `xm, ym`），像 `contour-closure.ts` 的 `repair` 模板一样让用户一键替换。优先采用「报错自带可直接替换的段 JSON 模板」这一确定性方案。

**验收测试断言**：

- `centerStartEndArc` 半圆 + `direction:'short'`：当前抛不含修复模板的 `start and end are diametrically opposite...`；改进后 `E_PROFILE_ARC_DEGENERATE` 的 `details.repair` 或 message 中包含一个可直接代入的 `threePointArc` 对象且弧中点位于圆上（到圆心距离 = 半径，误差 `< 1e-12`）。
- `slotSegments`（若新增）：生成 4 段后喂给 `cad.profile` + `cad.extrude`，所得实体面积精确等于 `2*d*r + π*r²`（`d` 为圆心距），体积相对误差 `< 1e-9`，且改 `x1/y1/x2/y2/r` 任一个参数后首尾闭合不报 `E_PROFILE_OPEN`。

### 5.3 `close: true` 无阈值补线与弧-弧接头吸附缺口

**当前代码事实**（`packages/core/src/api/internal/contour-closure.ts`）：

- `WIRE_JOIN_TOL = 1e-7` mm（20 行），`MAX_SNAP_TOLERANCE = 1e-6` mm（23 行），`snapTolerance` 默认 0（229 行）。
- `openError`（115–154 行）已带 `gap`、修复模板 `threePointArc` 及 `centerStartEndArc({ fit: 'endpoints' })` 提示——这部分设计是好的。
- **缺口 1：`snapJoin`（189–208 行）对「两条参数圆弧相接」直接返回 `undefined`**（205–207 行注释：调 `startAngle` 消不了径向差）。但圆弧与圆弧相接正是参数推导轮廓最常见的接头之一；当 `fit` 未显式写 `'endpoints'`（默认 `'strict'`）且圆心/半径手算有 `1e-7 ~ 1e-6` mm 偏差时（`singles/010` 手填 `KA_R` 差 `2.7e-6`、`singles/011` 手填切点导致半径偏差 `8.3e-6` 报 `E_PROFILE_ARC_DEGENERATE`），即使传了 `snapTolerance: 1e-6`，弧-弧接头也不会被吸附，仍报 `E_PROFILE_OPEN`。
- **缺口 2：`close: true` 补首末直线段没有间隙上限**（`contour-closure.ts:293-309`）。只要中间接头连续，无论末尾离起点多远，都会补一条直线段连上，且只发 `severity: 'info'` 的 `I_PROFILE_AUTO_CLOSED` 提示。`singles/008` 的 run 日志实际打印了 `auto-closed from [16.65,24.6] to [16.65,18.6]`——这是 **6.0 mm** 的缺口！同样 `singles/003` 的 `[-34,0]` 到 `[0,0]` 是 34 mm 级缺口（003 当时未开 `close:true` 所以报错拦住了）。开 `close:true` 后，6 mm 的漏段会被静默补成一条直边，轮廓照样闭合、挤出照样成功，只在用户不仔细看的 info 日志里留一行——`pairs/009` 和 `singles/008` 都把这类 `auto-closed` info 当成「正常安全网」保留了。如果这条补线斜跨了真实开口边界，就会产生体积偏差百分之几以内、包围盒却完全正常的错误几何。

**改进设计**：

1. **给 `close: true` 加最大自动闭合间隙阈值**：在 `ProfileParams` 新增可选 `closeMaxGap?: number`（长度槽位 mm，默认建议 `1e-3` mm，即 1 μm 级数值噪声预算；显式传更大值如 `closeMaxGap: 10` 才允许跨毫米级缺口补线）。
   - `closingGap <= WIRE_JOIN_TOL`：直接闭合不补段、不发 notice（现状保持）。
   - `WIRE_JOIN_TOL < closingGap <= closeMaxGap`：补直线闭合并保持 `I_PROFILE_AUTO_CLOSED`（info），日志中明确打印 `gap` 数值（当前日志没打 gap，只打了两个点坐标）。
   - `closingGap > closeMaxGap`：**抛 `E_PROFILE_OPEN`**，message 明确写 `closing gap is X mm, exceeding closeMaxGap (Y mm); close:true only bridges numerical closure noise, not missing segments. Fix the missing segment or pass an explicit closeMaxGap if a straight chord is intended`。这一刀能挡住「漏写一整段轮廓却被 `close:true` 掩盖成低体积误差零件」的静默事故。
2. **弧-弧接头的有界吸附**：当 `snapTolerance > 0` 且两侧为参数圆弧接头 gap ≤ `snapTolerance` 时，`snapJoin` 增加回退策略：将后一条参数弧按 `fit:'endpoints'` 方式投影圆心到两端点垂直平分线（或微调整条弧的圆心/半径使其精确经过 `prevEnd` 且保持原 `curveEnd`），并用 `curveStart` 回算校验残余 gap ≤ `WIRE_JOIN_TOL`。若几何无法满足（如圆心+半径严格约束冲突），维持现有 `openError` 并附 `fit:'endpoints'` 替换模板。
3. **`E_PROFILE_OPEN` 增加「方向写反」专项识别**：在 `openError` 中除比较 `prevEnd` 与 `nextStart` 外，额外计算 `dist(prevEnd, curveEnd(next))` 与 `dist(curveStart(prev), nextStart)`。若段间错位很大（如 gap > 1 mm）但 `dist(prevEnd, curveEnd(next))` 极小（如 `< 1e-3` mm），说明第 `i+1` 段的**终点**恰好接在第 `i` 段终点上——99% 是该段圆弧 `ccw`/`direction` 写反（或起止角对调）。在 message 和 hint 顶部直接给出明确诊断：`next segment appears reversed: its END point [..] nearly coincides with segment i's end point (distance .. mm); check ccw/direction or swap startAngle/endAngle`。
   - 这直接命中 `singles/005` 总结的规律（「`E_PROFILE_OPEN` 时九成是 `ccw` 或起止角写反，终点落到另一侧」）和 `singles/005`/`pairs/008`/`singles/025` 反复出现的同类错误，把原来需要人工读坐标推理的一步变成引擎直接指出。

**验收测试断言（两值并钉）**：

| 场景 | 当前实测/源码行为 | 改进后期望值 |
|---|---|---|
| 内部连续但首尾相距 6.0 mm，`close: true` 未传 `closeMaxGap` | 静默补 6 mm 直线段，发 info `I_PROFILE_AUTO_CLOSED`（`singles/008` 日志已实证） | 抛 `E_PROFILE_OPEN`，错误消息含 `6.0` 与 `closeMaxGap` |
| 首尾浮点间隙 `1e-12 mm`，`close: true` | 补一段 `1e-12` 长的微小直线（可能制造退化边）且发 info | 若 `closingGap <= closeMaxGap` 可补线；更优是首尾微差时直接对最后一条为 line 的段执行 `snapJoin` 改末端点而不新增零长度边，不触发 `I_PROFILE_AUTO_CLOSED` 噪音 |
| 两段 `centerAngleArc` 相接、圆心由手算近似值给出导致 gap = `5e-7 mm`，传 `snapTolerance: 1e-6` | `snapJoin` 返回 `undefined`（`contour-closure.ts:205-207`），抛 `E_PROFILE_OPEN` | 吸附成功（残余 gap ≤ `1e-7 mm`），发 `I_PROFILE_JOIN_SNAPPED` info，`run` 正常挤出 |
| 相邻两段弧的 `ccw` 写反（终点互相对上、起点差几十 mm） | 报通用 `ends at A but next point is B` | 错误 message/hint 含 `next segment appears reversed` 及两段索引与接近距离 |

### 5.4 `check` 与 `run` 的段校验一致性 + 数组/段生成能力的事实澄清

**当前实测（用例 M1、M5、M8、M9）揭示的矛盾**：

- **M1（legacy `arc` 字段非法）**：`check` 报 OK；`run` 报 `E_PROFILE_SEG_FIELD`。说明 `cliCheck` 只做了 `kind` 是否为已知字符串与 `arc` deprecation 警告，没有调用 `ARC_FIELD_RULES` 做字段级预检。
- **M8（纯表达式 `.map` 生成段数组）**：
  ```js
  const segs = pts.map((p, i) => ({ kind: 'line', x1: p[0], y1: p[1], x2: ..., y2: ... }))
  const sk = cad.profile({ contours: [{ segments: segs }] })
  ```
  在当前 `cdd666c0` 上 `check` **OK**、`run` **成功**（`s 10×10×5/8v/6f/12e/V=500.00/W=ok`）！
- **M9（顶层辅助函数 `line(x1,y1,x2,y2)` + `[line(...), ...]` 数组字面量）**：`check` **OK**、`run` **成功**（`V=500.00/W=ok`）！
- **M5（块体箭头 `.map((p, i) => { const q = ...; return {...} })`）**：历史实测（2026-12-24）`check` 报 `arrow in args must be a pure data arrow: (x) => expression, identifier params only, no namespace calls inside (hoist the call to its own statement first)`，无法区分「块体语句」「命名空间调用」还是「非纯数据表达式」。**2026-12-25 已按 `docs/plans/2026-12-25-arrow-args-relaxation-plan.md` 落地**：纯数据箭头现支持表达式体或受控块体（`const`/`let`、`if`/`else`、`return`、纯表达式语句）、标识符或简单解构形参、仅白名单同步纯调用（`Math.<pure>`、`DEGREE`/`RADIAN`/`toRadians`/`parseInt` 等且全局根名未遮蔽）；统一可自纠文案为 `arrow in args must be a pure data arrow: expression or controlled block body, identifier or simple destructuring params only, only pure Math / angle-unit calls ... allowed inside; no namespace, user-function or method calls (hoist the call to its own statement first)`。`cad.*` 等已注册命名空间回调仍报 `E_CONTROL_FLOW`，非白名单调用/非法形参报 `E_VALUE`。

也就是说，`stl/AGENTS.md` 和 6 份记录里写的「`segments` 必须直接段字面量，不能 `.map` 或辅助函数」是**基于旧经验形成的过度保守结论**；当前真正仍受限的是：

1. **链式数组方法或不被白名单放行的数组方法**：`singles/004` 写了 `chain0.map(rotLine).concat(...)` 报 `script does not support array method calls (cad.concat)`；而 `.map` 单独赋值已支持。查看 `packages/core/src/node-host/cli.ts:505-535`：`check` 的 unknown-op 守卫把 `receiver` 非空且方法名在 `ARRAY_METHOD_NAMES` 中的调用挑出来（`checked` 过滤器），若方法名不在 `known` 集合里，就统一报 `script does not support array method calls (cad.${name}): the statement language has no mutation of existing arrays. Write the whole point list as ONE array literal ...`，并且 `errors.push` 时硬编码 `line: undefined, stmtId: undefined`——**报错没有行号**，且把 `.concat` 显示成 `cad.concat`，最后给的建议「手写一整块字面量」完全忽略了 `.map` 其实已经可用。
2. **表达式内部 `.map` 回调的规则与 `DirectExecutor` 源码正则重写的边界**：`singles/004` 报过 `E_PROFILE_SEG_UNKNOWN_KIND: segment 12 has unknown kind "__ctx.line"`——`__ctx.line` 是 `direct-executor.ts` 对源码做自由标识符正则重写（见 `direct-executor.ts` 头注与 `__ctx.${name}` 替换逻辑，源码注释里亦记录了 `'parent: "carrier"'` 被误替换为 `'__ctx.carrier'` 和 `__ctx.__ctx.x` 双前缀的历史问题）时，把字符串或回调引用里的标识符 `line` 替换成了 `__ctx.line`。当脚本走 AST `interp` 后端（M8/M9）时正确，走到源码字符串变换路径时就被污染，属于**后端不一致隐患**。
3. **量纲标记 `* MM` 在段坐标中的合法位置**：M8 没写 `* MM`，写了 `* MM` 或块体后受纯数据箭头白名单约束。

**改进设计**：

1. **`check` 接入字面量/静态可求值 `segments` 的字段级预检**：当 `cad.profile({...})` 的 `contours`/`segments` 在 AST 上是对象/数组字面量（或引用同作用域先前声明的 `const` 字面量数组，或直接由纯字面量构成的段对象数组）时，`cliCheck` 直接复用 `profile.ts` 的段校验函数（抽出纯校验入口，不依赖 OCCT 构面）执行 `ARC_FIELD_RULES` 字段检查、必填项检查、枚举值检查，把 `E_PROFILE_SEG_FIELD` 提前到 `check` 阶段报错并带上精确 `line`。
2. **统一段对象的执行后端与 `kind` 保护**：在源码标识符重写路径中，AST 级保证字符串字面量内容永不被正则替换（彻底排查 `direct-executor.ts` 的替换正则，确保替换只作用于 Identifier token 而非字符串内部——源码注释显示已做部分豁免，需补一条钉死 `'line'`/`'arc'`/`'centerAngleArc'` 字符串在含顶层同名局部变量时绝不变成 `__ctx.*` 的回归测试）。所有 `E_PROFILE_SEG_UNKNOWN_KIND` 报错在展示前过滤 `__ctx.` 前缀，若检测到值以 `__ctx.` 开头则提示「internal identifier rewrite leaked into segment kind; report with your segments expression」。
3. **修正数组方法报错文案与行号**（`cli.ts:505-535`）：
   - 填上该调用的真实源码行号（从 `result.script.calls` 携带的行号或 AST 位置取，不要写死 `line: undefined`）。
   - 不再把 `pts.concat(...)` 写成 `cad.concat`；按方法名给出精确支持矩阵：
     - 对 `.map`：既然纯数据箭头 `.map` 已支持，就不该报「不支持数组方法」；若某场景不支持（如嵌套链式 `.map(...).concat(...)`），明确指出「不支持在同一个表达式里链式调用 `.map().concat()`；请拆成独立赋值语句 `const a = pts.map(...)` 后再使用」，给出可直接照做的拆句示例。
     - 对 `.push`/`.pop`（真变异方法）：保留「不支持原地修改数组」的准确说明与改用 `.concat` 或字面量的建议（而不是对所有 `ARRAY_METHOD_NAMES` 一刀切说「has no mutation」却又拒绝非变异方法）。
4. **数组字面量展开 `...` 对段对象数组的误判与错误 hint**（本次补测用例 M14、`singles/001` 错误 #2）：
   - 现象：纯数字 `const` 数组在调用参数里展开（`cad.union(...legs)`）受支持，但**段对象数组**写在数组字面量里展开：`const segs = [...bottomSegs, ...upperSegs]`（其中 `bottomSegs`/`upperSegs` 为前面单独声明的 `kind:'line'` 对象数组），`check`/`run` 均报 `cannot statically evaluate spread in args (expected ... then cad.union(...legs))`。用户按提示改 `.concat([...])` 又会撞上 `.concat` 不支持，两条路互指死循环（`singles/001` 正是从 `...spread` 被赶到 `.concat`，再撞一次错）。
   - 根因链（`packages/core/src/lang/metadata-extractor.ts`）：
     a) 局部 `const` 数组只有 `isStaticConstArray(value)` 为真才登记进 `constArrayValues`（`2655-2657` 行）；
     b) `isStaticConstArrayElement`（`249-255` 行）为拦截内部包装对象写了 `if (kind !== undefined) return false`（254 行）——而段对象的业务判别字段恰恰就叫 `kind: 'line'`，导致**所有段字面量对象都被当成非静态内部对象拒绝登记**；
     c) `parseValueExpr` 的 `ArrayExpression` 展开分支（`1534-1546` 行）用 `tryFoldConstExpr` 折叠后直接 `out.push(...r.value)`，没有像非展开元素（1548 行 `parseValueExpr(el, ctx, childPath)`）那样逐元素走量纲/槽位处理；且报错 hint 硬编码 `cad.union(...legs)` 例子，在 `profile` 段场景严重误导。
   - 改进设计：
     - 把 `isStaticConstArrayElement` 对内部包装对象的判别收窄为明确的内部标签（如 `kind === 'var-ref' || kind === 'param-ref'`，上面 252 行已经处理过这两种），不再对其它带 `kind` 字段的普通数据对象一律否决。
     - 数组字面量遇到 `SpreadElement` 时，按被展开数组的元素 AST/槽位路径逐元素调用 `parseValueExpr`（槽位路径沿用 `segments[...]` 索引递增），保证展开进来的段字段与直接写在字面量里的段字段享有完全相同的量纲包裹、`dimEnv` 与字段检查，不绕过 `parseValueExpr`。
     - spread 报错 hint 按槽位上下文给例子：在 `profile`/`segments` 槽位给段变量引用列表或「纯表达式 `.map`」示例，删掉文不对题的 `cad.union(...legs)` 硬编码。
5. **文档同步纠错**：更新 `docs/ops-api-inventory.zh.md`（及对应英文版 `docs/ops-api-inventory.md`）`profile` / `pattern` 节与 `docs/api-contract.zh.md`，写清「段数组可通过纯数据箭头 `.map` 与顶层纯数据函数生成；受控块体、简单解构形参与白名单同步纯调用（`Math.cos` / `DEGREE` 等）已放行；禁止箭头内 `cad.*` / 用户函数 / 原生方法调用（`E_CONTROL_FLOW` / `E_VALUE`）」的真实规则，附正反例。消除错误经验在踩坑清单里的进一步传播。

**验收测试断言（两值并钉）**：

| 用例 | 当前实测值 | 改进后期望值 |
|---|---|---|
| M1（官方示例 `arc` + `clockwise`、缺必填项） | `check` 0 error 通过；`run` 报 `E_PROFILE_SEG_FIELD` | `check` 即报 `E_PROFILE_SEG_FIELD`（带行号与 missing/unsupported 明细），且示例修复后 `check`/`run` 双绿 |
| M8（纯表达式 `.map` 生成 `segments`） | `check`/`run` 均通过 | 保持通过（钉死为正式契约，写入 `packages/tests` 或 `core/test` 防回归） |
| M9（顶层 `line()` 函数返回段对象数组） | `check`/`run` 均通过 | 保持通过 |
| M14（`const segs = [...bottomSegs, ...upperSegs]` 展开两个 `kind:'line'` 段数组） | `check`/`run` 报 `cannot statically evaluate spread in args` 且 hint 硬编码 `cad.union(...legs)` | `check`/`run` 均通过，产出 `10×10×5`、体积 `500 mm³`；若展开对象数组含 `* MM` 坐标则与直接内联字面量的 bbox 逐位一致 |
| 含 `.concat` 的链式调用触发 `check` 报错 | message 为 `script does not support array method calls (cad.concat)`，CLI 定位无行号（`line: undefined`） | 报错携带准确行号；不再出现 `cad.concat` 伪 op 名；提示语区分「拆成独立赋值」与「改写字面量」 |

### 5.5 轮廓自交静默通过：产出 `V=0.00` 退化实体或错误体积

**现象与实测证据**：
- 本次补测用例 M13：4 条直线组成「蝴蝶结」自交轮廓 `(0,0)→(20,20)→(0,20)→(20,0)→(0,0)`，调用 `cad.profile` → `cad.extrude({ length: 5*MM })`。实测 `check` **OK（0 error）**、`run` **成功导出 STEP**，名册输出 `solid 20×20×5/8v/6f/12e/V=0.00/W=no`——没有自交报错，直接交付了一个零体积退化实体，包围盒却完全正常（`20×20×5`）。
- 记录中的真实代价更高，且不只发生在纯直线轮廓：
  - `singles/020` 错误 #1：`threePointArc` 的「弧中点」符号写反，中点落到优弧一侧，三点仍共圆所以段校验完全合法，BREP 走出 336° 优弧导致轮廓自交——`run` 照常导出，包围盒变成 `[-57,26.9]`、体积虚增 **+68%**，全靠外部 `compare_stl` 才发现。
  - `singles/023` 错误 #2：斜墙方程符号写错造成多边形自交，`run` 依然正常导出，体积差 `-0.426%`、表面偏差 `1.14 / 3.20 mm`，同样只有外部比对能抓到。
- 根因：`buildProfileShape`（`packages/core/src/api/profile.ts:596`）与 `toContourBlueprints`（`profile.ts:365`）只做段字段、角度与首尾闭合校验，闭合 wire 直接交内核构面/挤出；`kernel.isValid` 对这类退化面未在 `profile`/`extrude` 主路径上拦截（名册 `W` 也不作判据）。仓库虽有 `packages/core/src/sketch/validate-degenerate.ts` 的 `selfIntersect` 类型，但只服务于草图求解器的直线重叠清理，未接入 `profile` 蓝图的「任意相邻/非相邻段相交」检查（相邻段共享一个端点是合法的，非相邻段相交或同边重叠才是缺陷；错误 #1 的 `E_PROFILE_OPEN` 重复段场景也属于这一类，`singles/024` 错误 #4 的多写一段直线连同一对端点同理）。

**改进设计**：
1. **在 `toContourBlueprints` 完成闭合与吸附后、构面之前插入二维段对自交检查**（纯几何层，不依赖 OCCT 布尔，开销远小于构面）：
   - 覆盖直线-直线精确相交、直线-圆弧解析交点、圆弧-圆弧解析交点；对非圆二次曲线沿用现有采样细分/数值交点工具（`geometry2d/curve2d.ts` 已有带 self-intersection 处理的数值逻辑可参考）。
   - 明确豁免「相邻段共享唯一公共接头」（含闭合环第 0 段与最后一段共享首尾点，以及 `close:true` 补出的闭合段接头）；除此之外，任意两段出现横截交点（非公共端点交叉）或部分重叠即判定自交。注意区分 `threePointArc` 正常首尾相接与 336° 优弧跨界：自交检查看的是**其它段**是否穿过本段内部，而不拒绝合法的优弧本身（`singles/020` 的 336° 弧正是因为撞上了轮廓里其它立柱/臂边才自交；若真遇到单段自交或环面积严重异常再配合 `W` 检查）。对 M13 蝴蝶结这种精确交叉，段对检查能直接算出精确交点 `(10, 10)`。
2. **默认抛结构化错误 `E_PROFILE_SELF_INTERSECT`，附精确段索引与交点坐标**：消息如 `contour 0 self-intersects between segment 0 and segment 2 near [10, 10]`，`details` 携带 `{ contourIndex, segA, segB, point: [x, y] }`；hint 针对高频诱因给出两条具体排查建议：`For arcs, check ccw/direction or the threePointArc midpoint side (a midpoint on the wrong side sweeps the major arc); for lines, check for a duplicated edge or reversed sign.` 直接点破 `singles/020` 与 `singles/005`/`024` 的两类根因。
3. **`cliCheck` 对纯直线字面量轮廓同步预检**：全 `line` 段且坐标静态可求值时在 `check` 阶段就报 `E_PROFILE_SELF_INTERSECT`（带源码行号）；含弧段的非字面量场景在 `run` 阶段统一拦截。
4. **与 `closeMaxGap` 协同**：自交检查在 `close` 补段之后执行，确保补线若斜跨已有边也能被同一检查抓出。

**验收测试断言（两值并钉）**：

| 场景 | 当前实测值 | 改进后期望值 |
|---|---|---|
| M13（4 段直线蝴蝶结轮廓 `extrude`） | `check` OK；`run` 成功导出，`V=0.00`、bbox `20×20×5` | `check`（纯线静态）与 `run` 均抛 `E_PROFILE_SELF_INTERSECT`，指出 `segment 0` 与 `segment 2`、交点 `[10, 10]` |
| 正常外凸轮廓含一段 270° 合法圆弧但不与其它段相交 | 正常挤出 | 保持正常挤出（不误伤合法优弧） |
| 相邻两段共享公共端点（含 `close:true` 微差闭合） | 正常挤出 | 不误报自交 |
| `singles/024` 式「多写一段直线连接同一对相邻端点」 | 报通用 `E_PROFILE_OPEN` 或闭合异常 | 报错消息明确指向重复/重叠段索引 |

---

## 6. WP5（P1）：定位、拉伸与基元朝向的人体工学

### 6.1 `extrude.offset` 命名误导与内建拉伸参数零使用

**现象**：

- `singles/001` 把 `extrude` 的 `offset` 当成「挤出起点平移量」使用，发现 Z 仍从 0 开始，改用 `alignTo(z:['center',0])`；`stl/AGENTS.md` 把「`extrude.offset` 不平移挤出起点」记为坑。
- 37 份脚本里 `extrude` 后紧跟 `alignTo` 归位成为绝对主流（`alignTo` 95 次），而 `both`、`through`、`mode:'backward'`、`planeOffset` 使用次数全为 0。典型如 `XZ` 平面挤出方向为 `-Y`（`profile.ts:293-294` 对齐 CadQuery 平面命名：`'XZ'` 局部 `(u,v)→(X,Z)`、法向 `-Y`；`'ZX'` 才是法向 `+Y`），用户不想记法向符号，统一靠「随便选平面挤完再 `alignTo` 把 min/max 拉回来」规避（`singles/014,020,024`、`pairs/007` 明确写了这种策略）。

**当前代码根因**：

- `packages/core/src/api/extrude.ts:214-215`：`offset` 的注释是 `/** 截断面沿其法向的偏移（mm）；缺省 0。 */`，紧跟在 `upTo`/`baseFeature` 后面，但参数名就叫裸 `offset`，夹在通用字段中间。需确认未给 `upTo` 时传 `offset` 的实际行为（若被静默忽略，正是「参数接收了但不生效、零警告」的典型陷阱）。
- `profile.ts:301-304` 已有 `diagnose: true` 输出 `I_SKETCH_FRAME` 面法向与默认挤出方向提示，默认关闭，37 份脚本无人开启。

**改进设计**：

1. **`offset` 语义显式化与防误用警告**：为 `ExtrudeOptions` 增加语义清晰的别名 `upToOffset`（与 `offset` 同效，`offset` 标记兼容保留）。当传了 `offset` 但**未传 `upTo`** 时：在 op 入口发出明确 warning notice（如 `W_EXTRUDE_ORPHAN_OFFSET: extrude offset only shifts an upTo truncation plane; it does not move the sketch start plane. Use profile { planeOffset }, extrude { both: true } for symmetric extrusion, or alignTo to position the result`），若当前 `offset` 在无 `upTo` 时是完全静默忽略，则这条 warning 直接把「静默不生效」变成「当场告知正确参数」。
2. **提供起点偏移正参数或文档对齐**：用户想要「拉伸起点沿法向偏移 d」时，底层若已支持起始面平移可暴露 `startOffset?: number`（沿拉伸方向把起始面向前/向后平移 `startOffset` 后再拉 `length`；若底层尚未实现，则在 op 内等价于「先挤出 `length + startOffset` 再裁剪/或沿面法向偏移输入 face 后再挤出」，优先直接偏移构面起点不改变厚度语义）；不想加新参数则在 `offset` warning 中固定引导 `profile.planeOffset` 或 `extrude({ both: true })`（本方案默认先加 warning 与别名，不盲目扩大参数表，除非确认底层起始偏移实现成本极低）。
3. **在 `check` 中提供非阻断「可简化写法」提示（hint 级 info，不进 errors、不影响 `check` 通过状态）**：当 `cliCheck` 检测到 `const a = extrude(sk, { length: L })` 紧跟一条 `const b = alignTo(a, { z: ['center', 0] })`（或 `mode:'backward'` 可替代的纯反向对齐）时，在 `check` 的 `notes`/`hints` 输出一条建议：`Tip: extrude(sk, { length: ..., both: true }) centers the extrusion without alignTo; for XZ +Y extrusion use plane 'ZX' or mode: 'backward'.` 让「好参数没人知道」变成「写老办法时顺手提醒一次新参数」。同理对 `through`：当用户挤出刀具后手工给长度加 margin 再减除时暂不自动推断（避免误报），仅平面/居中两条高确定性场景做提示，保证零误报骚扰。
4. **平面法向速查表前置**：在 `docs/ops-api-inventory.zh.md` 的 `profile` 与 `extrude` 开头并列放置一张 6 行小表（`XY`→u:x,v:y,+Z；`YZ`→u:y,v:z,+X；`ZX`→u:z,v:x,+Y；`XZ`→u:x,v:z,-Y；以及 `'front'/'back'` 等别名若有则一并列出，以 `packages/core/src/api/internal/sketch-plane-spec.ts` 的 `resolvePlane` 实际映射表为准），并在 `profile` 的 `diagnose` JSDoc 中写明可开 `diagnose: true` 在 `run` 时打印法向。无需改默认 `diagnose` 为 true（避免增加正常脚本噪音）。

**验收测试断言**：

- `cad.extrude(sk, { length: 10, offset: 5 })`（不传 `upTo`）：当前需核实是否静默忽略；改进后 `run` 必定发出含 `both: true` / `planeOffset` 关键词的 warning notice（或按 `startOffset` 语义明确生效，二选一并在测试中钉死唯一行为）。
- `cad.extrude(sk, { length: 20, both: true })`：结果沿法向两端对称（bbox 中心 = 草图平面中心，z 范围如 `[-10, 10]`），与 `extrude` + `alignTo(z:['center',0])` 的 bbox 完全一致（已有 op 能力，补契约测试即可）。
- `check` 对「`extrude` 后紧跟居中 `alignTo`」输出包含 `both: true` 的 hint 文本，且 `check` 仍返回 OK（0 error）。

### 6.2 基元定位与朝向：两对角点 `box`、两点定轴 `cylinder`

**现象与记录来源**：

- `box` 的 `pnt` 是**最小角点**而非中心，`cylinder`/`cone` 的 `pnt` 是**底面圆心**，`sphere` 是球心（`pairs/001` 专门引用 `ops-api-inventory.zh.md` 说明；已删除的旧参数 `align`/`centered` 不能再用）。
- `box` 刀具/底盖位置反复算错： `singles/017` 底盖刀具连续两次写错 `pnt.z` 与高度跨度（一次把整个下半边掏掉、一次只盖到 `-13.5` 漏掉一段），`singles/016` 一字槽刀具高度算错 `0.1 mm`（`pnt.y = -0.1` 配 `height = depth + 0.2` 导致槽底落在 `0.86` 而非 `0.76`）。根因都是：用户手里拿到的是目标区间 `[z0, z1]`（图纸语义），却被迫换算成「最小角点 `pnt` + 长度 `size`」并在脑中验算 `pnt + size = z1`。
- 非 Z 轴圆柱的定位三步链反复出现：「`cad.rotate(cad.cylinder(r, L), DEGREE(90), { axis: ... })` + `cad.alignTo`」在 `singles/006,014,015,021,024`、`pairs/006` 中大量使用；`cylinder` 虽然已有 `dir` 参数（如 `singles/011,020` 用了 `{ pnt: ..., dir: [0,1,0] }`），但很多用户先用默认 Z 轴圆柱再 `rotate` 90°，说明 `dir` 的可发现性也不够，且给了 `dir` 后还要自己算 `pnt`（底面圆心世界坐标）与沿 `dir` 的 `height`。

**改进设计**：

1. **`box` 支持边界区间构造（新增尾参形式或并列构造入口）**：在不破坏现有 `cad.box(width, depth, height, { pnt })` 的前提下，支持 `cad.box({ from: [x0, y0, z0], to: [x1, y1, z1] })`（或并列 op `cad.boxBounds(xMin, xMax, yMin, yMax, zMin, zMax)`——推荐 **并列 op 或显式参数键 `box({ from, to })`**，二选一并写清理由）。
   - 推荐 `cad.box({ from, to, segments? })` 与位置参数 `(width, depth, height, options)` 通过 `defineOp` 现有归一机制共存（检查 `primitives.ts` 的位置参数归一器，增加单参数朴素对象 `{ from, to }` 分支）；`from`/`to` 不要求预排序（内部自动 `min/max` 或要求 `to > from` 并在不合法时报明确错误，建议自动取 min/max 对刀具最友好，但顺序颠倒给 warning；更简单是要求 `to >= from` 严格校验，让用户意图显式）。采用：内部自动规范化 `min/max` 且若存在 `from[i] > to[i]` 时给出 `E_BOX_INVERTED_BOUNDS` 明确报错，防止负尺寸静默翻转。
   - 效果：上面 `singles/017` 的底盖刀具直接写 `{ from: [-inf?, -25, -25], to: ... }` 的有限区间 `[x0, x1]×[-25, -11.5]`，跨度一眼可读，不再需要心算 `pnt + height`；`singles/016` 的槽刀直接写 `y` 从 `-0.1` 到 `0.76`。
2. **`cylinder` 支持轴线两端点构造**：新增并列便捷参数形式 `cad.cylinder(radius, { from: [x0,y0,z0], to: [x1,y1,z1], segments? })`（或在参数对象里给 `{ r, from, to }`）：由 `dir = normalize(to - from)`、`height = |to - from|`、`pnt = from` 直接生成圆柱刀具。
   - 效果：沿 Y 或 X 的任意位置通孔刀具直接写「进刀口坐标 + 出刀口坐标」（用户只需把两端点各外伸 1–2 mm 写进坐标，如 `from:[5, -32.4, 0], to:[5, -27.4, 0]`），彻底替代「`cylinder` → `rotate(DEGREE(90))` → `alignTo`」三步链，同时消灭旋转正负号绕 `axis` 方向的认知负担（`singles/006,011,014` 都手调过旋转 ±90° 方向）。
3. **补齐 `primitives.ts` JSDoc 中的定位警示与正例**：`primitives.ts:259` 的 `pnt` 注释较长且是单行说明，确保在生成 `ops-api-inventory` 的手册渲染中首行就能看到「`pnt` = 最小角点（非中心）；中心定位请用 `{ from, to }` 或 `alignTo`」。

**验收测试断言**：

- `cad.box({ from: [0, -0.1, -10], to: [10, 0.76, 10] })`：产出 bbox 精确为 `x[0,10], y[-0.1,0.76], z[-10,10]`，y 尺寸 `0.86`、体积 `86 mm³`（对应 `singles/016` 正确槽深上界 `0.76`，当前用 `pnt`+`height` 手算实测会得到 `0.86` 错位上界）。
- `cad.cylinder(2*MM, { from: [5*MM, -32.4*MM, 0], to: [5*MM, -27.4*MM, 0] })`：产出单 solid，bbox `y ∈ [-32.4, -27.4]`（允许微小三角化误差）、高度 `5 mm`、体积 `π×4×5 ≈ 62.832 mm³`，与「cylinder + rotate + alignTo」产物体积差 `< 1e-9 mm³`。
- 原有 `cad.box(10, 20, 30, { pnt: [1, 2, 3] })` 与 `cad.cylinder(2, 10, { dir: [0, 1, 0] })` 行为逐位不变。

### 6.3 `cylinder.segments` 参数名误导（只影响显示网格、不影响导出 STL）

**现象**：`singles/017` 记录「`cad.cylinder` 的 `segments` 参数不影响 OCCT 导出网格的三角化（导出按挠度），比对时不必纠结该值」；而 `singles/010,022,023` 记录因导出 STL 在圆柱上固定约 128 段（如 R95 弦高 `0.0286 mm`）导致 `compare` 偏差无法压到 `0.01 mm` 以内。

**当前代码事实**：

- `packages/core/src/api/primitives.ts:260`（及 `354,394`）JSDoc 写 `@param options.segments - 细分度（影响三角化）`，源码中 `primitives.ts:165` 用 `segments` 计算 `angularDeflection` 传给 `brepPrimitiveMesh` 生成 Shape 自带的显示/预览 `positions` 网格。
- 导出 STL / STEP 时走的是内核 BREP 重新三角化（按 deflection 参数），不沿用创建 `cylinder` 时的预览网格；同时宿主侧其实已有全局精度旋钮 `configureTessellation({ angularDeflection, linearDeflection })` 与 `createRuntime({ tessellation })`（`packages/core/src/runtime-state.ts:848`、`packages/core/src/cad-runtime/runtime.ts:1100`），但脚本面与 CLI `run` 没有把它暴露出来。

**改进设计**：

1. **修正 JSDoc 与手册描述**：把 `box`/`cylinder`/`cone` 的 `segments` 说明改为「预览/显示网格的角向细分度（只影响交互显示三角化，不影响 STEP 导出或 BREP 精确几何；STL 导出网格密度由导出/全局 tessellation 参数决定）」。改完重跑 `gen-ops-api-inventory.ts` 同步手册（并检查项目 doc-sync 校验要求）。
2. **给 `exportStl` / CLI `run` 暴露网格精度旋钮**：在 CLI `run` 增加可选参数 `--linear-deflection <mm>` 与 `--angular-deflection <rad>`（或复用已有 tessellation 配置名 `--tessellation-angular` 等，命名与 `configureTessellation` 字段对齐：`--linear-deflection`、`--angular-deflection`），在 `cliRun` 装配 `createRuntime` 时把对应值传进 `options.tessellation`（`runtime.ts:1100` 已支持），并在实施时核实 STL 导出三角化路径（`brep/brep-ops.ts` 的 mesh/export 调用）确实读取该 `tessellation` 设置而非写死的 deflection；若导出路径目前写死了 `linearDeflection`，将导出函数参数与该全局配置接通。

**验收测试断言**：

- 同一 R95 圆柱（`singles/022` 场景）在 CLI `run --out a.stl`（默认参数）与 `run --linear-deflection 0.002 --angular-deflection 0.02 --out b.stl` 下：默认 STL 的 R95 柱面三角面最大弦高维持当前量级（约 `0.02–0.03 mm`），而传入精细参数后导出的 STL 中圆弧顶点/边中点到解析 R95 圆柱面的最大径向偏差 **≤ 0.005 mm**（实测当前精细参数无 CLI 入口）。

---

## 7. WP6（P1）：句柄消费与复用语义的透明度

### 7.1 `already consumed` 文案像致命报错，但 warn 档实际未阻断

**现象与记录来源**：`singles/007`（`slantCut`）、`singles/017`（`envelope` 被两个 `intersect` 引用）、`pairs/002`（`lugPrism` 传给两次 `alignTo`）均遇到 `already consumed` 提示，记录中有的称「报错」、有的称「提示/隐患」，随后都改写了脚本绕开（`singles/017` 特意建了两个数值完全相同的圆柱 `envelopeR`/`envelopeL`；`pairs/002` 改为调用两次 `cad.extrude`）。`stl/AGENTS.md` 也记为「输入句柄复用 → `already consumed ... must not be referenced again`」。

**当前代码事实**：

- 消费判定 `lineConsumes`（`packages/core/src/cad-runtime/live-shapes.ts`）有 R6 产物分层规则：**非体积产物（2D 面/草图/wire）永不被消费**——所以 `lugSection` 同一个 2D profile 喂两次 `extrude` 天然合法（这解释了为什么 `pairs/002` 对 `lugSection` 挤出两次没报错，而对 3D `lugPrism` 做两次 `alignTo` 就提示消费）；而承载体积的 3D 实体在「有赋值、产出体积型几何」的语句中会被判为消费（消费后变量从存活终端名册中移除）。
- 消费规则档位 `consumeRuleMode` 缺省为 **`'warn'`**（`packages/core/src/cad-runtime/runtime.ts:1098`：`this.consumeRuleMode = options.consumeRule ?? 'warn'`）。`packages/core/src/cad-runtime/consume-rule.ts:25-26,58-61` 注释明确：`warn` 是过渡档，**只报不释放，脚本行为不变**；只有切到 `'error'` 档才阻断并当场回收资源（`releaseConsumedAt`）。
- 但 warn 档产出的文案（`consume-rule.ts:127-133` 的 `describeViolation`）是：
  `"${v.name}" was already consumed at line ${v.consumeLine} (produced at line ${v.producerLine}), so it is released there and must not be referenced again (line ${v.useLine}); declare "${v.name}.keep()" if you need it later`
  问题：这句英文明确声称 **"it is released there and must not be referenced again"（已在该行释放，禁止再次引用）**，而 warn 档实际上**根本没有释放、也没有阻断引用**！文案描述的物理事实与 warn 档行为完全相反，连 `already consumed` 是否报错、是否还安全，用户根本无法判断。同时 `faijs check` 完全不检查消费冲突，全部留到 `run` 输出里才出现。

**改进设计**：

1. **按档位输出符合事实的文案**：
   - `warn` 档文案改为：`"[consume-rule:warn] variable '${v.name}' (assigned at line ${v.producerLine}) was already used as an input at line ${v.consumeLine} and is marked consumed for terminal visibility; this run still keeps its value so line ${v.useLine} executes normally. Add '${v.name}.keep()' to keep it visible/exportable, or ignore this notice in CLI runs."` 明确告诉用户：**本次执行不会被阻断，几何结果照常产生**；`keep()` 的作用也说准确（从 `live-shapes.ts` R1 看，`keep` 是「不被消费/保持存活可见」的声明，而不是几何上的深拷贝复制——现有文案只说 `declare "x.keep()"` 会让用户以为 `.keep()` 是 clone 副本）。
   - `error` 档才使用 `must not be referenced again` 语气，并同样把提示写准（当前 `describeViolation` 末尾写 `declare "${v.name}.keep()"` 语法也不对，脚本里 `keep()` 是语句级声明 `${v.name}.keep()` 而非 `declare` 关键字，文案统一为 `add a statement '${v.name}.keep()' before line ${v.consumeLine}`）。
2. **CLI 运行结果中对 warn 级消费提示分级展示**：在 `cliRun` 的文本输出中，把 consume warn 归入带 `[warning]`/`[info]` 标签的明确分组（当前混在 `ℹ` notice 里，而文本内容又极具威胁性），不要让它看起来像未捕获异常。
3. **`faijs check` 增加静态消费提示**：`ConsumeTracker` 本身只依赖 `StatementSummary`（不依赖内核句柄），在 `cliCheck` 中可基于 `meta.lines` 与静态推导的 `shapeVarNames` 预跑一遍消费账本，把潜在的消费后引用以 `warning`（非 error）形式在 `check` 阶段列出（含生产行、消费行、引用行三行号），让用户在 `run` 之前就知道哪个变量会被标记消费、以及「`keep()` 只是保持可见，如需两个独立实体请分别构造」。
4. **评估 `alignTo`/`rotate`/`mirror` 的只读变换豁免（中期设计，需实测内存/缓存影响后决策）**：`alignTo` 语义是空间定位，几何脚本里「同一母体摆出 4 个位置的 4 个实例」是极自然的需求。当前一旦切 `error` 档，`const leg = extrude(...); const l1 = alignTo(leg, ...); const l2 = alignTo(leg, ...)` 会直接抛错，逼所有人写两次 `extrude`（或 `pattern(..., { as:'shapes' })`）。
   - 建议架构方向：区分「**拓扑/终端存活所有权**」与「**几何对象只读引用**」。对于纯空间变换类 op（`alignTo`/`rotate`/`translate`/`mirror` 等不改拓扑语义的刚体变换），在 `lineConsumes` 或执行器层允许通过隐式引用保留（底层 BREP `Shape` 句柄引用计数 +1 或克隆轻量句柄包装，成本远低于重算一次 `extrude`/`boolean`）实现「不销毁源实体、不因复用报错」，把消费限制真正聚焦在布尔加减交等「吃掉基体」的语义上。若暂不改动消费规则本身，至少把 `pattern(source, rule, { as:'shapes' })` 作为官方推荐的「一母多实例」写法写进 `alignTo` 的 JSDoc 和手册，让 `singles/017` 不必手工建两个重复圆柱。

**验收测试断言（两值并钉）**：

| 场景 | 当前实测/源码行为 | 改进后期望值 |
|---|---|---|
| 默认（`warn` 档）脚本中 `a` 被 `alignTo` 后再次传给另一个 op | `infos` 出现 `"... was already consumed ... so it is released there and must not be referenced again ..."`，但实际未释放、脚本可继续运行 | 消息明确包含 `consume-rule:warn`、`continues without release`（或等价明确表述），不再声称 `it is released there` |
| `faijs check` 检查含上述复用的脚本 | `check` 0 相关提示，消费问题只到 `run` 才出现 | `check` 在 warnings 中给出静态消费提示（含三行号），且不阻断 `check` 通过 |
| `mode: 'error'` 下消费后引用 | 抛 `E_USE_AFTER_CONSUME` | 继续抛 `E_USE_AFTER_CONSUME`（若实施第 4 项只读变换豁免，则仅针对列入白名单的刚体变换 op 放开，布尔输入复用仍抛） |

---

## 8. WP7（P2）：CLI 报告口径、提示噪音与外围手册

### 8.1 `faijs check` 的 `callees` 列表漏掉嵌套调用

**现象**：`pairs/011`、`pairs/012` 两次记录：`alignTo(extrude(profile(...)))` 加上 `exportStep` 的脚本，`faijs check` 只打印 `statements: 2 / callees: alignTo, exportStep`，漏掉 `profile` 和 `extrude`；嵌套写了 `union`、`subtract` 也一样不显示，用户怀疑静态扫描没扫到、进而怀疑脚本或检查器有缺陷。

**当前代码根因**：

- `packages/core/src/cad-runtime/runtime.ts:3397`：`callees: meta.lines.map((l) => l.callee)`——`callees` 收集的是**每条顶层语句的主 callee 名**，天然不含语句内部嵌套表达式里的子调用。
- 同一个 `runtime.ts`（3398 行）同时构造了 `calls: scriptCalls`（完整调用列表），而 `packages/core/src/node-host/cli.ts` 在做 unknown-op 静态检查时用的正是 `result.script.calls`（见 `cli.ts` 中 `result.script.calls ?? result.script.callees.map(...)`），只有打印摘要那一行 `process.stdout.write(\`  callees: ${result.script.callees.join(', ')}\n\`)` 用的是 `script.callees`。

**改进设计**：

- 不改变 `script.callees` 字段本身的含义（避免影响依赖它的下游解析），只改 CLI `check` 的人类可读输出（或在该行之后追加一行）：
  - 保留 `callees:` 行或改为明确语义的输出；更好是打印 `callees:` 时输出 `script.calls` 中出现的所有 `cad` 命名空间 op 名（保持语句出现顺序去重，或保留出现次序但标注口径），例如 `callees (all calls): profile, extrude, alignTo, exportStep`（或保持 `callees:` 键名不变、值改为完整去重调用名，并在 `script` 摘要对象里把 `statementCallees` 作为新追加字段保留旧口径）。
  - 由于 `callees` 输出也面向 AI/脚本摘要，最稳妥是不删 `callees:` 字段名、只把其值改为完整调用列表（因为它比现在的残缺列表信息量严格更大、更真实），同时检查仓库内是否有测试断言了旧的部分列表（grep `callees:` 相关 CLI 测试并同步更新期望值）。

**验收测试断言**：对脚本 `const p = cad.alignTo(cad.extrude(cad.profile({ contours }), { length: 5 }), { z: ['min', 0] }); cad.exportStep(p, 'a.step')` 执行 `cliCheck`：当前 CLI 输出 `callees` 行只含 `alignTo, exportStep`；改进后 `callees` 输出同时包含 `profile, extrude, alignTo, exportStep`。

### 8.2 数组方法报错中的 `ARRAY_METHOD_NAMES` 名单一致性

`cli.ts` 的 I6 用 `ARRAY_METHOD_NAMES` 判断哪些成员方法名应当落入「数组方法」特殊提示，但 `.map` 已被执行层支持而 `.concat` 不支持时，两者的分流完全依赖该静态名单是否包含对应名字与 `known` 表。实施 WP4.4 时同步审查 `ARRAY_METHOD_NAMES` 的定义来源（在 `cli.ts` 或 `lang/` 常量中），保证名单、执行器真正支持的纯数据数组方法集合（`.map` 等）与报错提示三者出自同一份事实源（或测试钉住差集），不要再出现「支持的报不支持、不支持的无行号」。

### 8.3 CLI 运行提示降噪与中英混排消息清理

**现象**：

- `Hidden N intermediate 2D terminal(s) absorbed by a solid: sk (pass --include-2d to export them with the solids)`：几乎每个用到 `profile` 的模型 `run` 都会打印（本次实测 c8、c11、c12 均打印），`pairs/007` 等记录专门说明「属正常提示，无需处理」；`stl/AGENTS.md` 把它当坑列了一行。
- `chained statement: metadata invisible; UI hosts should expandChains`：`stl/AGENTS.md` 列为坑，并建议「尽量把 `.concat`/`.map` 拆成独立赋值语句可消除」——为了消除一条 UI 提示而改变脚本写法。
- `W_BOOLEAN_MULTI_SOLID` 警告文本（`packages/core/src/api/internal/boolean-guard.ts:726` 附近）实测输出中英混排：`[faijs] boolean boolean/union: result contains 2 solids — solid[0] volume=... bbox=...; solid[1] ... 同一零件分裂成多个 solid 可能导致导出/比较失配；传 { expectSolids: 'any' } 可关闭本警告...`（本次用例 M12 实测原文），且 op 名重复成 `boolean boolean/union`。

**改进设计**：

1. **2D 中间终端吸收提示默认折叠**：`Hidden N intermediate 2D terminal(s)` 属于设计内正常行为（`profile` 面被 `extrude` 吸收本就该隐藏）。CLI 默认输出中不逐行刷屏，改为：默认不打印或仅在一行末尾汇总（如 `info: 1 intermediate 2D profile absorbed`），`--verbose` 时完整展开并附 `--include-2d` 说明。既保留「想找 2D 截面却找不到」时的出口信息，又不再让每个新手以为漏了零件。
2. **非 UI 宿主抑制 `chained statement` 提示**：该提示来自 `metadata-extractor` / `runtime` 的 UI 元数据扩展性警告，只对 `expandChains` 相关的 UI 宿主有意义。在 `cliCheck`/`cliRun`（`node-host/cli.ts`）的 diagnostics 展示层按 code 过滤掉这条纯 UI 元数据 notice（保留在 `ExecutionResult` 数据里供 UI 宿主读取），不让 CLI 用户为它改写 `.concat` 代码。
3. **通知文本语言统一为英文、修正 op 名重复**：把 `W_BOOLEAN_MULTI_SOLID` 的中文尾句翻成英文（i18n 翻译键若宿主需要中文，由宿主侧 i18n 表承担，内核 `reportRuntimeNotice` 的 message 统一英文，与 `consume-rule.ts:121` 既定规范一致）；修正 `boolean boolean/union` 重复前缀（检查 `emitBooleanDiagnoseNotice` 或调用 `reportRuntimeNoticeOnce` 时传入的 `op` 标签拼接处，避免外层已加 `op` 前缀内层又拼一次 `boolean/${operation}`）。

**验收测试断言**：

- 用 M8（含 `profile` 被 `extrude` 吸收）跑 CLI `run`：默认输出不再含 `Hidden 1 intermediate 2D terminal(s)` 整行；加 `--verbose` 时该说明可见。
- 制造 2 个不相交实体 `union`：notice message 全部为英文 ASCII 文本，且不包含连续重复的 `boolean boolean/`。

---

## 9. 实施顺序与批次划分

按「先消除会产出错误几何/误导性判据的 P0 缺陷，再落地高频参数与段体验 P1，最后清理报告口径 P2」推进，每批完成后按项目流程跑自身测试与受影响测试：

### 第一批：正确性与可信度止血（WP1 + WP2）

1. WP1.2 `subtract` 工具 `compound` 入口拆包归一 + `coincidentCutProtect` 防御 + `booleanBrep` 错误分类 hint 纠偏。
2. WP1.3 语句内联子表达式 Shape 的匿名 `PartName` 预登记（消除 `E_TOPO_UNTRACKED_INPUT` 误杀）+ `lineage.ts` 错误消息英文化。
3. WP1.1 布尔结果 `isValid=false` 诊断探针固化 → 条件性 `fixShape` 恢复阶梯 → 名册 `W` 口径回归闭合水密、追加 `BV=` 字段（同步更新 `measure-roster` 测试）。
4. WP2 `setUnits` 在 `bare`/`null` 上统一包默认单位，修复 `Math.sqrt(4)` 按 mm 而裸数字 `1` 按 inch 的静默混单位漏洞。
5. WP1.4 `cone(r, r, h)` 自动归一 `cylinder` 与双零半径明确报错（小而独立，可并入本批）。

### 第二批：轮廓、量纲与定位高频摩擦（WP3 + WP4 + WP5）

1. WP4.1 官方示例 `examples/modeling/exact-arc-contour.faijs` 两处缺陷修复（第 17 行 `centerAngleArc` 字段 + 第 21 行 `amount: 5` 改为 `length`）+ `extrude` 未知选项键拦截（`amount` → `did you mean "length"`）+ `examples/modeling/*.faijs` 全量 `check`+`run` 冒烟测试（最先做，立刻止损官方模板误导）。
2. WP4.1/4.4 字段校验错误拆分 missing/unsupported + `clockwise` 取反 hint + `cliCheck` 静态 `segments` 字段预检 + 数组方法报错行号与文案修正 + 段对象数组 `...spread` 展开修复（`kind` 误判与逐元素 `parseValueExpr`）+ `__ctx.*` 泄漏防护回归测试。
3. WP3.1 规则 D 改为只拒确证 `'bare'`、`inferDim` 补 `Math.*` 纯数函数与 `Math.PI` 量纲（直接受益 25/37 的推导写法，让量纲系统重新可用）+ WP3.2 `MM` 保留名文案优化与 `SEC_IDENT`/`top` 局部遮蔽或专属改名提示、去三重重复前缀。
4. WP4.3 `closeMaxGap` 默认阈值防 6 mm 缺口静默补弦 + 弧-弧 `snapTolerance` 吸附回退 + `E_PROFILE_OPEN` 方向写反专项诊断 + WP4.5 轮廓自交 `E_PROFILE_SELF_INTERSECT` 拦截（防 `V=0.00` 或 336° 优弧自交静默导出）。
5. WP4.2 `radiusArc` 决策表与手册补全、半圆歧义报错附 `threePointArc` 替换模板、可选纯数据 `slotSegments` 段助手。
6. WP5 `extrude.offset` 孤儿参数 warning 与 `upToOffset` 别名、`box` 的 `{ from, to }` 与 `cylinder` 的 `{ from, to }` 构造形式、`segments` JSDoc 纠偏与 CLI 导出精度旋钮对接 `configureTessellation`。

### 第三批：消费语义、检查器口径与文档生态（WP6 + WP7）

1. WP6 `consume-rule` warn/error 文案按事实重写（消除 `it is released there` 假陈述）、`check` 静态消费 warning、只读刚体变换复用语义评估与落地。
2. WP7 `check` 的 `callees` 输出覆盖嵌套调用、`Hidden 2D` 与 `chained statement` CLI 降噪、`W_BOOLEAN_MULTI_SOLID` 英文化与 op 名去重。
3. 文档同步：`docs/ops-api-inventory.zh.md` / `docs/ops-api-inventory.md`、`docs/api-contract.zh.md` / `docs/api-contract.md`、`docs/parametric-recipes.zh.md` / `docs/parametric-recipes.md`、`docs/error-cookbook.zh.md` / `docs/error-cookbook.md`（所有公开签名变更同步 `test-d` 与手册生成脚本）。

---

## 10. 测试落点与两值并钉汇总

按仓库惯例，以上验证断言实施时分别落入既有或新建的长期 `*.test.ts`（不写一次性探针文件）：

- 名册与 `W`/`BV` 口径：扩展 `packages/core/test/node-host/measure-roster.test.ts` 与布尔集成测试。
- `compound` 减除工具、内联 `PartName` 匿名身份、N1 防内部私造壳保留：扩展 `packages/core/test/api/boolean*`（或 `packages/tests/faijs/boolean*`）与血缘测试文件；每个缺陷用例同时断言「修复前错误码/错误消息关键词（当前值）」与「修复后正确体积/bbox（期望值）」，修复落地后翻转断言为期望值并保留防回归用例。
- `setUnits` 混单位（M6、M11、M12、`2*MM` 不重复包）：补充到 `packages/core/test/lang/` 现有 `setUnits` / `unit-wrap` / `operator-dim-semantics.test.ts` 对应文件中（规则 D 的现有用例在 `packages/core/test/lang/operator-dim-semantics.test.ts`，修改规则 D 判据时必须保留其中「确证 `bare/length` 仍报错」的用例并新增 `null/length` 放行用例）。
- 段字段静态预检、`clockwise` hint、`closeMaxGap`、弧-弧吸附、方向写反检测、自交拦截（M13 及合法优弧/相邻公共端点豁免）：落在 `profile` 与闭合检查对应测试文件（如 `packages/core/test/api/profile-wire-gap.test.ts`、`profile-arc-kinds.test.ts`、`packages/core/test/geometry2d/profile-construct.test.ts`）；示例冒烟测试新建 `packages/core/test/examples/modeling-examples-run.test.ts`（或归入 `packages/tests` 的示例测试套件），逐个执行 `examples/modeling/*.faijs`（同时核对 `packages/core/test/api/profile-jsdoc-example.test.ts` 是否引用同一示例文件）。
- 纯表达式 `.map` 与顶层 `line()` 辅助函数生成 `segments`（M8、M9）以及段数组 `...spread`（M14）：固化为长期契约测试，防止未来静态检查收紧时把正常写法禁掉或再次漏掉量纲包裹。
- `MM` 保留名与 `top`/`SEC_IDENT` 文案及前缀去重：扩展 `packages/core/test/lang/security-scanner.test.ts`（及 `.ast.test.ts` 若有 AST 层断言）。
- `box`/`cylinder` 的 `{ from, to }`、`extrude` `offset` 孤儿警告与 `amount` 未知键报错（M16）、`both:true` 对称契约：扩展 `packages/core/test/api/` 下对应基元与 `extrude` 测试。
- `consume-rule` warn/error 文案与 `check` 静态消费提示：扩展 `packages/core/test/cad-runtime/runtime-consume-rule.test.ts` 与 `packages/core/test/node-host/diagnostics-codes.test.ts`。
- CLI `callees` 完整输出与提示降噪：扩展 `packages/core/test/node-host/` 下对应 `cli` 测试文件。
- 公开 TS 类型签名（`box`/`cylinder`/`extrude`/`profile` 选项新增字段）同步补 `packages/core/test-d/*.test-d.ts` 的 `expectTypeOf` 正反向断言，并按项目规范重新生成类型测试清单。

---

## 附录：本次核实的最小复现用例索引（M1–M16）

所有用例均已在 `cdd666c0` 上经 `npx tsx packages/core/scripts/faijs-cli.ts check|run` 实测（脚本内几何尺寸显式 `* MM` 或按测试目的使用纯数）：

| 编号 | 核心内容（一两行概括） | 当前实测结果摘要 | 对应章节 |
|---|---|---|---|
| M1 | 复刻 `examples/modeling/exact-arc-contour.faijs` 第 17 行 `arc` + `clockwise`、缺 `radius/startAngle/endAngle/ccw` | `check` OK（仅 `arc` deprecated 等警告）；`run` 抛 `E_PROFILE_SEG_FIELD: ... unsupported field "clockwise"` | 5.1, 5.4 |
| M2 | `union` 两个相交盒体后 `subtract` 一个方孔 | `run` 成功，`V=1460.00`（理论精确值 1460），名册 `W=no` | 2.1 |
| M3a | `cad.subtract(base, cad.compound([t1, t2]))` 内联 compound | `check` OK；`run` 抛中文 `E_TOPO_UNTRACKED_INPUT`（第 1 个输入无 PartName） | 2.2, 2.3 |
| M3b | `const tools = cad.compound([t1,t2]); cad.subtract(base, tools)`（同 M7） | `check` OK；`run` 抛 `getBoundingBox: shape has no geometry` + `fuzzyValue` hint | 2.2 |
| M4 | `const a = 10*MM; const b = a*Math.sin(0.5); (b+a)/a` | `check` 报 `E_DIM_DIVIDE_BY_UNIT`；`run` 同错失败 | 4.1 |
| M5 | 块体箭头 `.map((p, i) => { const q = ...; return {...} })` | `check` 报 `arrow in args must be a pure data arrow` | 5.4 |
| M6 | `setUnits({length:'inch'})` 后 `const x = 1; cad.box(x, 2, 3)` | `run` 成功，bbox `25.4 × 50.8 × 76.2 mm`（`x` 被正确换算） | 3.1 |
| M7 | `compound` 先赋给变量再传 `subtract`（早期编号，与 M3b 为同一用例） | 同 M3b | 2.2 |
| M8 | `pts.map((p, i) => ({ kind:'line', ... }))` 纯表达式生成 `segments` | `check` OK；`run` 成功，`10×10×5`、`V=500.00`、`W=ok` | 5.4 |
| M9 | 顶层 `const line = (...) => ({kind:'line',...})` 拼字面量数组 | `check` OK；`run` 成功，`V=500.00`、`W=ok` | 5.4 |
| M10 | `setUnits inch` 下 `box(x,x,x)` 与 `profile` 后 union | union 把内部小体吞没，需拆单件测（引出 M11） | 3.1 |
| M11 | `setUnits inch` 下 `profile` 段坐标与 `extrude.length` 全用变量 `x=1` | `run` 成功，尺寸 `25.4 × 25.4 × 25.4 mm` | 3.1 |
| M12 | `setUnits inch` 下 `a = Math.sqrt(4)` 传 `box(a, 1, 1)`、`b = 2*Math.PI` 传 `box(b, 1, 1)` | `check` 0 error 0 warning；`boxA` bbox `2.0 × 25.4 × 25.4 mm`，`boxB` x 尺寸 `6.2832 mm`，union 分裂 2 solid 并发中英混排 `W_BOOLEAN_MULTI_SOLID` | 3.1, 8.3 |
| M13 | 4 段直线蝴蝶结自交轮廓 `profile` + `extrude` | `check` OK（0 error）；`run` 成功导出，`V=0.00`、bbox `20×20×5`、8v/6f/12e | 5.5 |
| M14 | `const segs = [...bottomSegs, ...upperSegs]` 展开两个 `kind:'line'` 段数组后传入 `profile` | `check`/`run` 报 `cannot statically evaluate spread in args`，hint 硬编码 `cad.union(...legs)` | 5.4 |
| M15 | `const top = 10 * MM` 作为局部常量用于轮廓坐标 | `check`/`run` 报 `SEC_IDENT: "top" is not allowed`，且消息带三重重复 `[security]` 与 `(line N)` 包装 | 4.2 |
| M16 | 官方示例第 4 段改成合法 `centerAngleArc`，保留第 21 行 `extrude(sk, { amount: 5 })` | `check` OK（0 error）；`run` 抛 `E_EXTRUDE_ZERO_LENGTH: extrude.length ... got undefined` | 5.1 |
