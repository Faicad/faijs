# 2026-12-05 faijs 剩余改进：设计与开发方案

> 读者：开发期 AI agent / 开发者。本文只写**方案与落点**；落码结果回写本文 §10，
> 不另开文档。判据以测试为准，本文不复制测试正文。

---

## §0 用户原话（逐字）

> 第 5 条 测量主动给， 这句话的意思是，建模的时候只需要负责建模呀，不需要考虑测量问题，不要写测量语句。
> 线上提示词完全屏蔽测量相关的api文档。
>
> 其它待处理问题，请写一份详细的设计和开发方案。

---

## §1 范围

本文覆盖上一轮盘点里**未完成 / 部分完成**的全部条目，共 7 个工作包（P1–P7）。
已完成部分（F7 草图图元级阵列 + `sites[]`、F8 选择器双内核 S1–S8）**不在范围内**，
只在 §3 作为“已确认事实”列出，防止重复实现。

---

## §2 总原则（本轮新增裁定）

1. **建模只负责建模。** 脚本里不出现 `cad.volume(...)` / `cad.faceCount(...)` 这类测量语句；
   尺寸、体积、面数、闭合性由**程序执行完自己算**（`node-host/measure-roster.ts` 已在做）。
   理由：AI 算不对、多写一句就多一份 token、错一次还会被当成“已验证”。
2. **线上提示词完全屏蔽测量 API 文档。** 手册里 `module: 'measurement'` 的算子（加 `isValid`）
   一律不进 `{{faijs_api_reference}}`；提示词正文也不列它们。
   判据不是“AI 别用”，而是**AI 看不到**。
3. **不给脚本面新增测量/校验出口。** 名册、闭合性、倒角生效量全部是程序侧字段与日志，
   脚本面 API 一个不加（`isSolid` / `isValid` 保留但只进 L1 TS 导出，不进线上文档）。
4. **一次一个功能点：改一个 → 验一个 → 提交一个**（commit + push `gitcode main`），
   提示词类改动（P7）未经用户审核不得提交。
5. **不猜值、不静默降级**：能算的算，算不出的给 `dynamic` / warning，不编一个数。

---

## §3 现状核对（实测，先钉事实再设计）

上一轮盘点里“实体级阵列仍 `engines:['occt']` → smlib 跑不了”这个结论**只对了一半**，
实测（`CadRuntime` + smlib 引擎，临时探针已删）：

| 调用 | occt | smlib | 结论 |
|:--|:--|:--|:--|
| `linearPattern(box10³,[1,0,0],3,20)` | V=3000，18 面/36 边 | V=3000，18 面/36 边 | **已可用** |
| `circularPattern(_,[0,0,1],3,120,[20,0,0])` | V=480，18 面/36 边 | V=480，18 面/36 边 | **已可用** |
| `rectangularPattern(_, {2×2, 间距 10})` | V=256，24 面/48 边 | V=256，24 面/48 边 | **已可用** |
| `gridPattern(_, …, 2, 2, 15, 15)` | 正常 | `E_OP_FAILED: [smlib-kernel] gridPattern: not implemented in P1` | **缺实现** |

原因是脚本面这四个算子在 `api/api-namespace.ts:264` 起被**手写覆盖**（`api/pattern.ts`，
带 `replica[k]` 角色表），手写版走 `kernel.*` 桥、不声明 `engines`；
会挡引擎的是 `arg-spec.ts` 里给**生成版 L1 导出**写的 `engines: ['occt']`（`arg-spec.ts:1957/1965`）。

所以 P1 的真实缺口是：**smlib 的 `gridPattern` 没实现** + **L1 声明与文档仍在说 occt only**。
（顺带：`smlibKernel.ts:879` 的 `linearPattern` 返回 `[shape, ...副本]`，含调用方的原句柄，
而 `api/pattern.ts:44-49` 会 `release` 掉返回数组里的每一项——需要一条“阵列后输入仍可用”的回归钉住。）

其余现状（用于设计落点）：

- 名册：`measure-roster.ts` 有 `name/size/vertexCount/faceCount/edgeCount/solid/shapeType/source`，
  **无 `volume`、无闭合性**；`formatMeasurementRoster` 只打 `name W×D×H/Nv`。
- 内核能力：`primitives.ts:529 isValid`、`:521 getVolume`、`:445 isSolid` 两内核都有；
  smlib 的 `isValid === isSolid`（manifold 判定），smlib `isSolid` 本体是 `k.isManifold`。
- `check`：`runtime.check()` 只做语法 + 引用 + 量纲警告（`runtime.ts` `check()`），
  语句元数据里**已经有** `args: Record<string, HostArg>` 与 `positional`（`statement-summary.ts:53-58`），
  所以“数实例”不需要新解析器，只需要一个纯折叠函数。
- `--out` 多终端：`cli.ts:774-783` 写成 `${outPath}_${i}_${name}.${ext}`（即 `x.stl_0_part.stl`），
  不打印任何“改了名”的提示。
- 线上手册：`drawing/server/faijs_manual.py` 按**分组 + 算子白名单**裁剪；
  `COMMON_OPS` 里目前点名了 `isValid / area / volume / centerOfMass`（第 88 行起），
  `Generated Script-Face Ops` 组里还带 `inspectMassProps / bounds3D / faceCount / edgeCount / isSolid`。

---

## §4 功能点

### P1 smlib `gridPattern` + 阵列声明收口 + 双内核阵列验收

**目标**：四个实体级阵列在 occt / smlib 上**同形同量**，L1 声明与文档不再说 occt only。

**设计**

1. `smlibKernel.ts#gridPattern`：按契约（`primitives.ts:257` “返回 compound 单句柄”）实现，
   内部只用已有的 `primitives.translate` + `fuseAll`，**不引入新 SMLib 原语**：
   ```ts
   // 伪码：countX×countY 逐格平移成副本 → 融成一个 compound/solid
   const copies = []
   for (let ix = 0; ix < countX; ix++)
     for (let iy = 0; iy < countY; iy++)
       copies.push(primitives.translate(shape, ix*spacingX*dx, iy*spacingY*dy, …))
   return fuseAll(copies)   // 单句柄
   ```
   循环只在内核实现里（TS 侧），不是脚本面能力——脚本仍然禁循环，用 `cad.gridPattern` 一句。
2. `linearPattern/circularPattern` 的返回数组语义按契约收紧：
   **返回的全是新句柄，不含入参句柄**（smlib 版把 `[shape]` 改成 `[copy(shape)]`），
   并在 `api/pattern.ts` 的 `finally` 里只释放“确实是本次新造的句柄”（加一句注释 + 测试钉住）。
3. `arg-spec.ts` 四条 pattern 的 `engines` 改 `['occt','smlib']`，`npm run gen:surface` 重生
   `generated/operations.ts` / `script-face-manifest.ts`，再跑 `gen-symbol-table.ts`。

**落点**：`smlib-kernel/smlibKernel.ts`、`api/surface/arg-spec.ts`、(生成物)、`api/pattern.ts`（释放归属注释）。

**验收**（新文件 `test/api/dual-kernel-pattern-acceptance.test.ts`）

- 四算子 × 两内核：体积（相对差 ≤1e-6）、面数、边数、包围盒（≤1e-3 mm）逐项相等；
- `replica[k]` 角色表在 smlib 上真的产出了（`result.naming` 里能查到 `replica[0]…` 的 face 条目）；
- 阵列后**输入变量仍可用**（`cad.faceCount(base)` 不报 `E_BAD_HANDLE`，或再 `cad.translate(base,…)` 成功）；
- `gridPattern` 在 smlib 上不再抛 `E_OP_FAILED`。

**风险**：smlib 的 compound→fuse 顺序会影响面数（布尔共面合并），验收以**体积 + 包围盒**为硬判据，
面数只对 grid（纯平移副本、无相交）严格要求；相交类阵列按“≥输入面数”判。

---

### P2 草图链式 builder（多语句链，一句一个节点）

**目标**：把“一个 `shapes` 数组 + 7 个中间坐标变量”变成“一句一个图元”，
让上层 UI 能按语句画树；**faijs 不实现树，只保证语法可建树**。

**设计**

- 入口复用零参重载，不新增名字：
  ```js
  let sk = cad.sketch()                  // 0 参 → SketchBuilder（不是 Shape）
  sk.plane('XY')                         // 可选；不写默认 'XY'
  sk.rect({ w: 60, d: 40 })              // 方法名 == shapes[].kind，逐字一致
  sk.circle({ r: 3, cx: 22, cy: -14 })   // 同 kind 多句 = 多个条目
  sk.circle({ r: 3, cx: 38, cy: -14 })
  sk.slot({ w: 12, d: 6, cx: 0, cy: 30, angle: 90 })
  let face = sk.build()                  // → planar face（等价于 cad.sketch({plane, shapes}).result）
  ```
- **等价性**：`sk.build()` 与 `cad.sketch({ plane, shapes: [...按语句顺序累积] })` 逐字节等价，
  由一条对比测试钉住（同一个 shapes 数组，两条路产出的 face 的 area/包围盒/拓扑数相等）。
- **方法集 = kind 集**：`rect / roundedRect / circle / ellipse / polygon / slot / trapezoid /
  line / polyline / arc / bspline / point / close`，参数就是该 kind 的对象字面量（去掉 `kind` 键）。
  这样“方法名就是路径”，不存在第二套命名表（约定优于配置）。
- **`pattern` 不做成方法**：实例排布仍写在条目里
  （`sk.circle({ r: 3, cx: 22, cy: -14, pattern: { type: 'grid', countX: 2, … } })`）。
  理由：`.pattern()` 会引入“作用于哪一条”的隐式位置语义，和“不猜”冲突。
- **单表达式链也允许**（`cad.sketch().rect(…).circle(…).build()`），但它只是 1 个语句 = 1 个节点，
  文档里写明“多语句优于单链”，不禁止。
- **树血缘**：`StatementSummary` 已有 `receiver`（`statement-summary.ts:47`）与 `outputs`，
  UI 用「同一 receiver 变量的连续语句」画兄弟节点；faijs 不再加任何树结构字段。
- **安全**：builder 是普通对象，方法调用走既有成员调用通道；不触发 `SEC_FREE_IDENT`
  （只 `let sk = …`，方法调用不新声明标识符）。仍然没有函数/循环/任意代码。
- **量纲**：每个方法复用 `sketch/dim-spec.ts` 里同 kind 的字段规格（`shapesDimSpec()` 的 case），
  裸数字仍是 warning，不改口径。

**落点**：新文件 `packages/core/src/sketch/builder.ts`；`api/sketch.ts` 加零参返回 builder；
`api/surface/arg-spec.ts` 为 `sketch` 声明“0 参 → SketchBuilder”的重载说明（生成物重生）；
`docs/sketch-contract.md` 增一节“链式 builder（与对象式等价）”。

**验收**：`test/sketch/sketch-builder.test.ts`
（等价性、逐 kind 一遍、`pattern` 条目通过 builder 仍产 N 实例、单链与多语句同结果、
`build()` 之前 `extrude` 报错清晰、`sk.build()` 两次给同一 face 不重复消费）。

**风险**：builder 是**可变对象**，与“一次运行一次会话”无冲突，但要求 `build()` 幂等；
`check` 期只能看到方法名，看不到几何——与现状一致（sketch 本来就到执行期才算）。

---

### P3 `check` 期实例计数 + 动态 `count` 警告

**目标**：`check` 就能说“这批孔是 4 个”，不必等执行；动态数量给 warning，不猜。

**设计**

- 新纯函数模块 `lang/plan-instances.ts`：
  ```ts
  planInstances(lines: StatementSummary[]): InstancePlan[]   // { shapeId, kind, count, dynamic? }
  ```
  折叠规则（白名单，宁少不多）：
  1. `cad.sketch({shapes:[…]})` 或 builder 累积（P2 之后按 receiver 归并）——只认 **对象/数组/数字字面量**；
  2. 条目里 `pattern.count|countX|countY` 是字面量 → 乘起来；`overrides` 里 `skip` 的字面量条目扣掉；
  3. 任何一项是变量引用/算式/函数调用 → 该条目标 `dynamic: true`，**不填数**。
- `runtime.check()` 返回值加 `instances`（不影响既有字段）；`cli.ts#cliCheck` 多打一行
  `plan: rect×1, circle×4, slot×1`（空则不打）。
- warning 码：`W_PATTERN_COUNT_DYNAMIC`（“instance count is dynamic (count comes from a variable)”），
  文案一行，进 `result.warnings[]`，不阻断（`check` 退出码仍 0）。

**落点**：`lang/plan-instances.ts`（新）、`cad-runtime/runtime.ts#check`、`node-host/cli.ts#cliCheck`。

**验收**：`test/lang/plan-instances.test.ts`（字面量/嵌套 pattern/overrides.skip/变量 count → dynamic）、
`test/node-host/cli-check-plan.test.ts`（stdout 有 `plan:` 行；动态时 warnings 有一条）。

---

### P4 倒角 / 圆角“生效量”（程序侧，不进脚本面）

**目标**：抓“选了边但等于没倒”的静默错误（`chamfer` 选中 0 条 / 选中了但几何没变），
**不要求 AI 去量**，也不新增脚本 API。

**设计**

- 新模块 `api/internal/op-effect.ts`：`recordOpEffect({ callee, requested, volumeDelta, faceDelta })`
  → 写进本次运行的 `ExecutionResult.effects[]`（`runtime-state` 里挂一个按语句 id 的收集器）。
- `chamfer.ts` / `fillet.ts` 在拿到结果后各算一次：`ΔV = V(前) - V(后)`、`ΔF = F(后) - F(前)`；
  只对 `requested > 0` 的调用记。
- 判据（只报警，不改结果）：
  - `requested > 0 && ΔV === 0 && ΔF === 0` → `W_OP_NO_EFFECT`（“chamfer 选了 3 条边，几何未变化”）；
  - `ΔV < 0 && ΔF > 0` → 正常，只记录；
  - 其它（体积变大等）→ 记录，不判。
- 输出：`cli run` 在 `parts:` 之后追加 `ops: chamfer 8 edges -12.35 mm³, fillet 4 edges -3.10 mm³`（有才打）。
- **不进脚本面**：没有 `cad.chamferEffect(...)`，也没有返回值形状变更。

**落点**：`api/internal/op-effect.ts`（新）、`api/chamfer.ts`、`api/fillet.ts`、`cad-runtime`（结果透出）、`node-host/cli.ts`。

**验收**：`test/api/op-effect.test.ts`（正常倒角有 delta；选同一条边两次 → 第二次 `W_OP_NO_EFFECT`；
smlib 上 `E_CHAMFER_NO_PER_EDGE` 优先，不产生 effect）。

**风险**：体积要多算一次（大实体上是 O(面数)）；只在这两个 op 上算，可接受。

---

### P5 名册补 `volume` / 闭合性 + 文本追加字段

**目标**：执行完的“这个件多大、是不是闭合实体”完整给到人/日志，不再让脚本问。

**设计**

- `PartMeasurement` 追加：`volume?: number`（`kernel.getVolume`）、`valid?: boolean`（`kernel.isValid`）、
  `watertight?: boolean`。
- **口径写清**：`watertight := kernel.isSolid(shape) && kernel.isValid(shape)`，
  注释里明写“**这是内核判定，不是修复保证**；occt 侧是 BRepCheck，smlib 侧是 manifold”。
  不叫 `checkSolid`，也不承诺“水密”之外的几何质量。
- 文本格式**只追加**：`base 60×40×10/8v/12f/24e/V=24000.00/W=ok`
  （`W=ok|no`，`V` 两位小数；BREP 才有，mesh 终端仍只到 `/Nv`）。
- 空名册仍 `(none)`。

**落点**：`node-host/measure-roster.ts`、`node-host/cli.ts`（打印处无需改，格式函数内部变）。

**验收**：`test/node-host/measure-roster.test.ts` 扩：BREP 件有 V/W，mesh 件没有；
`formatMeasurementRoster` 前缀不变、只在尾部追加（同 weapp `formatRoster` 的稳定性约定）。

---

### P6 `--out` 单件语义 / `--all-parts`（消除静默改名）

**目标**：`--out part.stl` 得到的文件就叫 `part.stl`；多件时不静默改名。

**设计**（行为矩阵）

| 输入 | 行为 |
|:--|:--|
| `--out x.stl`，实体终端 1 个 | 写 `x.stl`（不变） |
| `--out x.stl`，实体终端多个，有 `--part p` | 只写 `p` → `x.stl`，打 `Exported "p" -> x.stl` |
| `--out x.stl`，多个，无 `--part` | 只写**最后一个实体终端**（与既有 “use last output” 兜底同口径），打 `Exported "<name>" -> x.stl`，并打 `Ignored N terminal(s): a, b (pass --part <name> or --all-parts)` |
| `--out x.stl --all-parts` | 旧行为：`x.stl_<i>_<name>.stl`，并在 `infos` 里逐条列出 |
| `--out dir/`（结尾分隔符） | 每件 `dir/<name>.stl`（重名加 `-2`） |

- “实体终端”= `selectExportableTerminals` 之后 `isExportableSolid` 的那批（2D 已排除）。
- 所有忽略/改名都必须**打印**（`infos` + stdout），不再静默。

**落点**：`node-host/cli.ts`（`exportExecutionResult` 多终端分支、`cliRun` 选项、`--help`）、
`README.md` 命令索引一句。

**验收**：`test/node-host/cli-export-out.test.ts`（四种组合 + 目录形式 + 忽略项文案）。

---

### P7 线上提示词：屏蔽测量 + 三条坑（**待用户审核后才提交**）

**目标**：AI 看不见测量 API，也不写测量语句；同时补上草图路线 / `normal` / 角度单位三条坑。

**P7-a 手册裁剪（drawing 仓 `server/faijs_manual.py`）**

- 新增 `MEASUREMENT_OPS = ("area","volume","centerOfMass","bounds3D","faceCount","edgeCount",
  "isSolid","isValid","inspectMassProps")`，从 `COMMON_OPS` 里删掉 `isValid/area/volume/centerOfMass`；
- `select_groups()` 收尾时按 `MEASUREMENT_OPS` 再剔一遍小节（防 `DRAWING_FAIJS_OPS_FULL=1` 或某族白名单漏网）；
- 守门测试（drawing）：`server/tests/test_faijs_manual.py` 断言渲染结果**不含** `cad.volume(` /
  `### \`faceCount(` 等 9 个；另加 `test_measurement_ops_inventory`（faijs 侧）：
  `module === 'measurement'` 的算子集合 == 本清单 → 新增测量算子必红，逼人同步。

**P7-b 提示词正文（`server/prompts/model.md`，草案）**

- 在「faijs API 手册」节的三条项目约定后加第四条：
  > 4. 体积、面积、面数、包围盒、是否实体/闭合**不是建模内容**：执行完由程序自己算并回给你，
  > 脚本里不写这类语句（手册里没有它们）。
- 「四条会建错但不报错的坑」扩到六条：
  - 5｜草图路线：轮廓用 `cad.sketch()` 链式逐句加（`rect`/`circle`/`slot`…）再 `build()`，
    或一次性给 `cad.sketch({shapes:[…]})`；**不要**用 `profile` 拼坐标数组去凑轮廓。
  - 6｜非 Z 方向拉伸/开孔要显式给 `normal`，漏了会沿 +Z 拉，看着成却方向错。
  - 7｜角度写 `DEGREE`（如 `90*DEGREE`）或 `Math.PI`（按弧度解释）；别再写裸 `1.57` 这种既不是度也不是弧度的数。
- 自检表加一行：「8｜脚本里没有测量语句（`volume/area/faceCount/…`）」。

**落点**：`drawing/server/faijs_manual.py`、`drawing/server/prompts/model.md`、
`drawing/server/tests/test_faijs_manual.py`、faijs 侧清单守门测试。

**验收**：手册渲染产物里 0 处测量小节；`pytest server/tests/test_faijs_manual.py` 绿；
提示词 diff 交用户看过再 commit。

---

## §5 开发顺序与提交切分

| 序 | 工作包 | 为什么这个顺序 | 提交粒度 |
|:--|:--|:--|:--|
| 1 | **P6** `--out` | 最小、纯 CLI 行为，先止血“文件改名” | 1 commit |
| 2 | **P5** 名册补字段 | 与 §2 裁定直接相关，程序侧产物先到位 | 1 commit |
| 3 | **P1** smlib gridPattern + 声明 | 独立、有明确双内核判据 | 1 commit（实现+声明+测试） |
| 4 | **P4** 倒角生效量 | 依赖 P5 的口径（体积），顺路 | 1 commit |
| 5 | **P3** check 实例计数 | 纯 `lang` 层，无内核依赖 | 1 commit |
| 6 | **P2** 草图 builder | 最大，放最后（要改合约文档 + 重生 surface） | 1 commit（builder+等价测试+文档） |
| 7 | **P7** 提示词与手册 | 必须经用户审核，单独走 | 审核通过后 1 commit |

每个 commit 自带：源码 + 测试 + 本文 §10 一行结果。**不合并提交、不攒批。**

---

## §6 门禁与验证命令

```powershell
cd D:\Faicad\faijs
npx tsc --noEmit
npx vitest run <本包测试文件> --maxWorkers=1
# 改 arg-spec / 新导出时
npm run gen:surface
npx tsx packages/core/scripts/gen-symbol-table.ts
npm run check-api-coverage
```

- 本机 8 GB：**重型用例逐文件跑**，不并发（并发会以 `0xC0000005` 假崩）。
- `--reporter=basic` 在 vitest 4 会失败，别用。
- commit 前 `git pull --rebase gitcode main`；pre-push typecheck hook 必失败 →
  手动 `npx tsc --noEmit` 后 `git push gitcode main --no-verify`；**禁 stash**。
- drawing 仓：`python -m pytest server/tests/test_faijs_manual.py`（用 `-E` 全局解释器）。

---

## §7 风险与回退

| 风险 | 触发点 | 处置 |
|:--|:--|:--|
| smlib pattern 句柄所有权 | P1 改 `[shape]`→`[copy(shape)]` | 先加“输入仍可用”测试，红了再改实现；回退只回这一处 |
| smlib grid 面数少于 occt | 布尔共面合并 | 面数只对 grid 强判；相交类按体积+包围盒 |
| builder 变成“第二套草图 API” | P2 | 等价性测试强制两条路同结果；文档只写“同一 shapes 的另一种写法” |
| `--out` 行为变更影响既有脚本 | P6 | 默认仍写**一个**文件（不报错）；旧多文件行为由 `--all-parts` 显式恢复 |
| 名册字段进提示词缓存 | P5 | 名册只给人/日志看（§2），格式改动不影响缓存；若将来回灌 AI，按“只追加”处理 |
| 提示词裁剪误删算子 | P7 | 守门测试按 9 个名字逐条断言；faijs 侧 inventory 测试防新增漂移 |

**回退原则**：只回退本包改动；删代码同时按 `docs/reverted-algorithms.md` 五字段立账。

---

## §8 明确不做

1. 脚本面新增 `watertight` / `checkSolid` / `chamferEffect` 等测量、校验出口（§2）。
2. `faijs tree --json` 之类的特征树导出（树归 UI 层，语法可建树即可）。
3. 函数、循环、任意代码（阵列/草图一律内建算子）。
4. smlib 逐边 chamfer（已按裁定改成 `E_CHAMFER_NO_PER_EDGE` 明确报错）。
5. smlib 布尔共面合并导致的面/边数差异（用户已说先不处理）。

---

## §9 待拍板（开工前需要用户一句话）

1. **P6 默认件**：多终端无 `--part` 时，默认写“最后一个实体终端 + 打印忽略项”，
   还是直接报错要求 `--part`？（我倾向后者更“不猜”，但会给流水线多一个参数。）
2. **P2 入口**：`cad.sketch()`（0 参重载）还是新名字 `cad.sketchOn(plane)`？
   我倾向 0 参重载——不新增名字、与对象式同一入口。
3. **P5 口径**：名册字段叫 `watertight`（`isSolid && isValid`）是否可接受？
   还是只叫 `valid` + `solid` 两个字段，不合并成“水密”。
4. **P4 判据**：`ΔV===0 && ΔF===0` 才报 `W_OP_NO_EFFECT`，够不够？（更严的“体积变化与边长期望不符”我先不做。）
5. **P7 文案**：§4 P7-b 的四条约定 + 三条坑，需你逐字点头后才改 `model.md`。

---

## §10 落码结果

（待做；每完成一个包回写一行：包号 / commit / 验证命令 / 实测数字 / 偏差。）
