# library 019/020 逆向问题驱动的 faijs 改进开发计划（讨论稿）

> 2026-12-19｜状态：讨论稿，待评审（本文件只定方案，不改代码）
> 来源：`../faijs-step/docs/2026-12-19-library-019-020逆向建模经验与faijs改进建议.md` 的 10 条建议，以及其后关于选择器可解释性、`loft/revolve` 的 `roleTable` 血缘两层归属的讨论。
> 基线：`@faicad/faijs 0.51.0`，当前 `main`；对照 `@faicad/faijs-cadquery 0.34.0` 与 `occt-wasm 5.28.0`。
> 说明：本方案不重复 `docs/plans/2026-12-19-faijs-improvement-design-and-implementation-plan.md` 已覆盖的 batch 21–40 改进项；已落地的 `history/lineage`、面演化、`shapeInfo`、`sections` 诊断等直接作为基础复用。

---

## §1 背景与目标

019（Futaba 舵机，4 solid）与 020（SM-S4303R 舵机，7 solid）已通过几何等价验收，但逆向过程暴露出两类结构性问题：

1. **选择器“选错不报错”**：`>Z[k]` 与 `>>Z[k]` 的预过滤、升序聚类和负索引语义容易误用；选择结果非空时后续 fillet 照常成功，错误完全静默。
2. **几何选择与持久命名耦合**：`loft/revolve` 结果没有 `roleTable`，而 `fillet` 收到选择器字符串后要先转成依赖邻面 `origin/role` 的 `EdgeTopoRef`，导致“本次运行内选一条边倒圆”也被持久命名阻塞，只能借助隐藏小盒 union 等 workaround。

本方案的目标：

- 保持 CadQuery 2.8 选择器语义与现有成功路径完全兼容，增加只读、同源的可解释能力；
- 把运行期几何选择与跨重建持久拓扑引用分开，并补齐生成类 op 的血缘传播；
- 将其余 8 条建议落实为可验收的接口、工具或模板；
- 所有改动可独立分批提交，不要求一次性重写拓扑命名层。

非目标：

- 不自创一套与 CadQuery 不同的选择器语法；
- 不引入新的 `cad.name/tag` 语法来绕开 `TopoRef`；
- 不修改 compare 的几何验收容差，也不把 020 的微移规避写进建模规范；
- 不静默自动吸附草图缺口、不静默回退无效几何。

---

## §2 工作项总览

| 编号 | 优先级 | 工作项 | 主要落点 | 前置依赖 | 验收核心 |
| --- | --- | --- | --- | --- | --- |
| WP-01 | P0 | 多实体比较默认逐实体配对布尔 | `packages/core/src/step/step-compare.ts`、`node-host`、比较 CLI | 无 | 020 重叠装配不再需要微移，单实体路径不变 |
| WP-02 | P0/P1 | 选择器可解释性 + 通用选择入口/链式 Selection（讨论重点 1） | `api/cadquery-selectors`、`api/explain-selector.ts`、新增 `api/selection.ts`、`shape.ts` 方法挂载、`cad` 命名空间 | 无；WP-02B 被 WP-04A 消费 | 语义零变化；可看到过滤/聚类/选中明细；`shape.faces(...).edges(...)` 链式查询；mesh 主动报错 |
| WP-03 | P0 | 全精度拓扑数据导出 | `faijs-step` 取证脚本、`faceDetails/edgeDetails` 文档 | 无 | 不再出现 6 位小数截断 |
| WP-04 | P1 | `loft/revolve/sweep` 血缘与两层拓扑身份（讨论重点 2） | `api/fillet`、`api/chamfer`、`api/loft*`、`api/revolve`、`api/sweep*`、`topology/naming`、`brep/face-evolution` | WP-02 | loft/revolve 后可直接 fillet；可建立可重放角色 |
| WP-05 | P1 | `unifySameDomain` 安全模式与角色合并策略 | `api/feature-repair.ts`、布尔 `unify` | WP-04 | 可限制合并面类型；无效结果不返回；角色不静默丢失 |
| WP-06 | P1 | 闭合草图校验与显式吸附 | `api/profile`、`wireFromEdges`、`profileFromRings` | 无 | 微缝可定位、可显式修复，不静默改线 |
| WP-07 | P1 | 布尔与倒圆的结构化诊断 | `api/boolean.ts`、`api/fillet.ts`、`api/chamfer.ts`、`shapeInfo` | WP-02 | 错误含输入状态、selector 摘要、失败原因分类 |
| WP-08 | P2 | 对称性检查辅助 | 查询 API、`mirror` 复用 | WP-01 | 指定对称面即可报告缺失/多出区域 |
| WP-09 | P2 | 可复用建模模板与回归样例 | `examples/modeling/` 或 `faijs-step` 模板目录 | WP-06 | 模板可执行、有体积/包围盒回归断言 |
| WP-10 | P2 | 比较报告单实体明细 | `step-compare` 报告与 CLI | WP-01 | 报告直接定位异常 solid 及配对残差 |

推进顺序：**M1（WP-02A → WP-01/WP-03/WP-10）→ M2（WP-02B、WP-04A → WP-04B/WP-05/WP-07）→ M3（WP-06/WP-08/WP-09）**。WP-04A 可独立先行，不等待完整历史传播方案。

---

## §3 两个讨论重点的对外设计

### 3.1 选择器可解释性与通用链式选择（WP-02）

#### 3.1.1 能力分层

CadQuery 中 `.faces(sel)` / `.edges(sel)` / `.vertices(sel)` 解决两件事：**指定候选实体类型**，以及在选中集合上继续窄化（如 `shape.faces(">Z").edges("|X")` 是“顶面的边”，不是整件里平行 X 的边）。faijs 内核已有 `resolveSelection(owner, chain)` 支持多步 `{kind, sel}` 窄化，但脚本面只有“由具体 op 决定 kind”的字符串参数，没有通用查询入口。

方案拆成两层，均保留：

- **WP-02A（P0）只读诊断 `cad.explainSelector(shape, kind, selector)`**：一次调用解释单步选择，保持已讨论的返回结构，低风险、先落地。
- **WP-02B（P1）通用选择查询 + 链式 `Selection`**：新增 `cad.faces/edges/vertices(target, selector?)`，返回轻量 `Selection` 对象，可在其上继续 `.faces/.edges/.vertices(selector?)`，并用 `cad.explainSelection(selection)` 查看完整多步 trace。

**调用形态（core 直接支持 Shape 方法）**：

```js
const edges = shape.faces('>Z').edges('|X')        // CadQuery 风格，core 直接支持
const diag = edges.explain()                       // 多步 trace + 最终实体摘要
const diag2 = cad.explainSelection(edges)          // 等价函数入口
const same = cad.explainSelector(shape, 'edge', '>>Z[-4]')  // 单步诊断快捷入口
const sameEdges = cad.faces(shape, '>Z').edges('|X')        // 等价函数入口

// WP-04A 完成后，Selection 可直接喂给对应参数
const rounded = cad.fillet(shape, shape.edges('>>Z[-4]'), 0.1)
```

`shape.faces(sel).edges(sel)` 与 `cad.faces(shape, sel).edges(sel)` 指向同一实现、同一 `Selection` 类型，不维护两套选择语义；Shape 上的方法是首选 CadQuery 风格入口，`cad.*` 入口保留给函数式写法和嵌套表达式。mesh 对象调用这些方法时**主动报错** `E_SELECTOR_MESH_UNSUPPORTED`，不返回空选择。

#### 3.1.2 `cad.faces/edges/vertices` 与 `Selection` 契约

- 顶层函数签名：`cad.faces(target, selector?)`、`cad.edges(target, selector?)`、`cad.vertices(target, selector?)`，`target` 为 `Shape | Selection`；省略 `selector` 表示收集当前目标上的全部该类型子实体（对齐 CadQuery `.faces()` 无参形态）。
- Shape 实例方法：`shape.faces(selector?)`、`shape.edges(selector?)`、`shape.vertices(selector?)`，与顶层函数共用同一实现；返回值同样是 `Selection`，可在其上继续调用 `.faces/.edges/.vertices` 和 `.explain()`。Shape 上方法只是运行期入口，不改变 Shape 的持久数据字段。
- 返回值是**选择器子系统专用的 `Selection`**，不是 Shape，不冒充实体/复合体，不能导出 STEP，也不写入持久数据；只在本脚本执行内有效。选择器 `kind` 由所属方法/函数天然确定，不再需要参数。
- `Selection` 自身提供同名链式方法 `.faces(selector?)`、`.edges(selector?)`、`.vertices(selector?)` 及 `.explain()`，每一步都从**当前选中集合**收集子实体并过滤（与现有 `resolveSelection` 的多步 gather/filter 一致），返回新的 `Selection`，不修改上一步。
- 空选择合法：无匹配时返回空 `Selection`，继续链式仍为空，便于 `explainSelection` 展示哪一步归零；真正消费几何的 op 收到空 Selection 时抛 `E_SELECTOR_EMPTY`。
- `Selection` 只做几何选择，不依赖 `roleTable`，可作用于 `loft/revolve` 等无名几何；持久引用仍走 `FaceTopoRef`/`EdgeTopoRef`。后续 WP-04A 让 fillet/chamfer 等 op 的对应参数接受 `Selection`，其余接收选择器的 op 按 WP 分批兼容。
- **Shape 方法挂载**：遵循现有 `attachMetaMethods`/建模方法挂载模式，新增 `attachSelectorMethods(shape)`，在 `shape.ts` 的 `solid()`、`baseShape()`、`compound()`、`fromBrep*()` 以及脚本运行期收养/导入/装配成员入口统一挂载；方法设为运行期非枚举/实例方法，不进入 JSON 与 STEP；跨 worker 经 structuredClone 丢失方法后，在运行期入口重新挂载，保证脚本内始终可调用。`Shape` 类型新增 `ShapeSelectorMethods` 接口并接入产物类型。
- **mesh 行为**：mesh 产物同样挂方法，但调用 `shape.faces/edges/vertices(...)` 时首先检查 BREP 句柄，缺失立即抛 `E_SELECTOR_MESH_UNSUPPORTED`，错误文案说明选择器只服务 BREP 精度链，不返回空 Selection；`cad.faces(meshShape, ...)`、`cad.explainSelector(meshShape, ...)` 同口径报错。

#### 3.1.3 `SelectorExplanation` 返回结构

`cad.explainSelector` 与 `cad.explainSelection` 共用同一 trace 数据结构，纯数据、可 JSON 序列化：

- `kind`、`selector`、`candidateCount`、`selectedCount`；
- `steps[]`（`explainSelector` 为单步，`explainSelection` 为完整链）：
  - 每步 `kind`、`selector`、`candidateCount`、`selectedCount`、`trace`；
  - `trace` 为与表达式 AST 同构的树：atom 节点含 `atom`（语义重建文本）、`kind`、`inputCount`、`afterPrefilter`、`matchedCount`；Nth 节点附加 `detail`（`axis`、`max`、`requestedIndex`、`ordering`、`tolerance=1e-4`、升序 `clusters[{index,key,count}]`、`outputIndex`、`ascendingIndex`、`selectedCount`）；and/or/exc/not 节点含输入数、命中数与子项 trace；
- `selected[]`（最终一步）：`kind`、内核 hash（仅本次运行区分用）、`center`、`direction`、`geomType`。

**兼容与边界**：

- 与 `resolveStepHandles` / `resolveSelection` 共用同一套求值与聚类实现，仅记录中间量；所有选择器的返回集合、顺序、异常类型保持不变；
- 不提供自动改选候选的“智能纠错”；仅增强失败路径文案：Nth 越界时附可用簇数量与 key 列表，空集时附方向预过滤前后的候选数；
- 仅用于诊断与运行期选择，不替代 `faceBySelector` / `TopoRef` 持久引用；是否增加操作命名留到后续单独评审，不在本轮引入新语法。

#### 3.1.4 与 `cad.explainSelector` 的关系

链式 `Selection` 在表达多步选择、减少魔法下标和直接喂给 op 上更方便；`cad.explainSelector(shape, kind, selector)` 仍保留为“手里只有 Shape 和字符串”时的单步快捷诊断入口，两者不是两套实现：前者最终调用同一条 `resolveSelection`/trace 路径，`explainSelector` 等价于单步 `Selection.explain()`。

### 3.2 `roleTable` 血缘与拓扑身份分层（WP-04）

**归属结论**：

- OCCT 提供 BRep 拓扑、BOP/建模历史（`modified/generated/deleted`）以及可选的 TNaming/OCAF 机制，但不会自动产生业务角色；
- `roleTable`、`origin/role`、`TopoRef` 都是 faijs 的命名层设计。当前 `loft/revolve` 的报错根因在 faijs：这两个 op 直接 `fromBrep(..., { solid })`，不建立/传播 roleTable；`fillet` 又强制先把选择器转成 `EdgeTopoRef`，把运行期选边和跨重建持久引用绑在同一链路上。

**拓扑身份拆成两层**：

| 层 | 身份 | 生命周期 | 用途 |
| --- | --- | --- | --- |
| 运行期选择 | 内核句柄 / 本次解析出的 `Selection` | 单次脚本执行 | 当前 op 的几何输入，如 fillet 选边 |
| 持久命名 | `origin + role` 的 `TopoRef` / `roleTable` | 跨重建、跨编辑、可进 PMI/导出 | 稳定指认特征面/边 |

**对外行为变化**：

1. `cad.fillet` / `cad.chamfer` 接收选择器字符串时，直接解析为内核边句柄供本次执行使用，不再要求先把每条边转成 `EdgeTopoRef`；输入有 roleTable 时照常传播，没有时也能执行，并只为本次新生成的面建立来源记录。
2. `revolve`、`loft`、`loftAdvanced`、`sweep`、`sweepAdvanced` 生成结果时必须有确定性的面角色：
   - 优先消费内核历史：输入面保留来源，新面按剖面边/截面映射生成；
   - 内核不提供可用历史时，使用**过程性角色**（由 op 输入结构决定，不用内核面枚举序号）：如 `loft:startCap`、`loft:endCap`、`loft:side:<i>`；`revolve:revolved:<profileEdgeIndex>`、`revolve:capStart/capEnd`；`sweep:startCap/endCap/side:<i>`。角色名在参数尺寸变化但拓扑结构不变时保持稳定，并在文档中说明其稳定性边界。
3. `unify:true` / `unifySameDomain` 不得再无声把 roleTable 清空：能合并角色别名时保留；确实无法保留时在形状元数据中记 `lineageLostAt` 与 op 语句，并在后续依赖血统的查询中给出明确错误“在哪个语句丢了血统”，而不是笼统的 `nameless shape`。
4. 持久引用失败仍严格报错，但区分 `E_TOPO_NO_ROLE_TABLE` 与 `E_TOPO_ROLE_MISSING`（几何选到了，但该实体没有稳定角色）。

---

## §4 十项工作包细化

### WP-01 多实体比较默认逐实体配对布尔（P0）

**现状**：`step-compare.ts` 多实体路径先做整体 compound `cut(A,B)`/`cut(B,A)`，只在无效或明显退化时回退 per-member。020 中整体 cut 返回了“非零但看似有效”的全量残差，绕过回退，导致等价装配被判 DIFFERENT。

**方案**：

- 多实体（任一侧 solid 数 > 1）默认走逐实体配对；单实体保持原整体布尔路径。
- 配对复用并抽出现有 canonical 路径的配对思路：先按体积降序，再以 bbox/质心距离作为评分做一对一稳定配对，平局按索引确定性打破；数量不一致时报告未配对成员并回退整体比较（在报告中明确原因，不静默）。
- 每个配对分别做 `cut(ai,bj)` 与 `cut(bj,ai)`，单对残差不得超过成员体积（防虚假结果）；汇总全部配对残差。配对无效时记录该对并继续，不把退化残差计成 0。
- 新增参数/CLI：
  - 内核选项 `booleanMode?: 'paired' | 'whole' | 'auto'`；多实体默认 `'paired'`，显式 `'whole'` 恢复旧行为；`'auto'` 保留现有先整体后回退逻辑；
  - CLI `--compound-boolean` 等价于 `booleanMode: 'whole'`，并在报告标出。
- 报告记录 `booleanMode` 与配对方式；验收阈值不变。

**测试**：020 复现例（重叠螺钉 + 主壳，要求无需微移即可 EQUIVALENT）；单实体原用例；左右实体数不等；两个实体互换顺序仍正确配对；`--compound-boolean` 保留旧行为并可复现病态。

**风险**：多实体默认结果与旧版数字会变化，需在 CLI/文档注明；配对只要求几何一一对应，不依赖实体原始顺序。

### WP-02 选择器可解释性与通用链式选择（P0/P1，讨论重点 1）

拆成 02A（只读诊断，先落地）与 02B（通用 `Selection` 链式查询）。

**WP-02A `cad.explainSelector`（P0）**

- `cadquery-selectors/resolve.ts` 将 `nthCluster` 的聚类结果通过可选 trace 输出，不改变排序/聚类算法；`evalExpr` 增加带 trace 的等价入口；`resolveSelection`/`resolveStepHandles` 默认不收集 trace，零额外开销。
- 新增 `api/explain-selector.ts` 作为 `cad.explainSelector(shape, kind, selector)` 的薄封装，负责 BREP 前置检查、实体摘要投影和纯数据返回；不进入命名层。
- 错误信息增强仅作用于失败路径：Nth 越界列出簇数与前若干簇 key；空预过滤说明 `minmaxNth` 的方向过滤移除多少候选。

**WP-02B `shape.faces/edges/vertices` + `cad.faces/edges/vertices` 与 `Selection`（P1）**

- 新增 `api/selection.ts`：
  - `Selection` 为轻量不透明对象（不可变），内部保存 `owner`、当前 `kind` 的句柄集合与逐 step trace；**不是 Shape**，不参与几何运算/导出/持久化，只在本脚本执行内有效；
  - Shape 实例方法 `shape.faces/edges/vertices(selector?)` 与顶层函数 `cad.faces/edges/vertices(target, selector?)` 共用同一实现；`target` 可为 `Shape` 或上一级 `Selection`，省略 selector 收集全部该类型子实体；
  - `Selection` 实例方法 `.faces(selector?)` / `.edges(selector?)` / `.vertices(selector?)` 返回新的 `Selection`，严格按“当前选中实体的子实体收集 → selector 过滤”求值，直接复用 `resolveSelection` 的多步链语义；`.explain()` 与 `cad.explainSelection(selection)` 等价；
  - 内部复用同一 trace 收集器；`cad.explainSelection(selection)` 汇总多步 `steps[]` 与最终实体摘要，`cad.explainSelector` 保持单步入口；
  - 空选择返回空 `Selection` 并保留 trace；几何 op 消费空 Selection 时抛 `E_SELECTOR_EMPTY`。
- Shape 方法挂载与运行时：
  - 复用现有 `attachMetaMethods`/建模方法挂载模式，新增 `ShapeSelectorMethods` 与 `attachSelectorMethods(shape)`，在 `shape.ts` 的产物构造点（`solid`/`baseShape`/`compound`/`fromBrep*`）及 runtime 收养、STEP 导入、load、pattern、装配成员入口统一挂载；
  - 方法是运行期实例方法，不写成可序列化字段，不进 JSON/STEP；跨 worker `structuredClone` 后由运行期入口重新挂载；需在脚本类型声明/JSDoc 中列出方法，并验证 VM 与解释器两个后端均可调用；
  - `shape` 为 mesh 产物时，方法存在但调用立即抛 `E_SELECTOR_MESH_UNSUPPORTED`（主动报错，不返回空选择）；`cad.faces/edges/vertices(meshShape, ...)` 与 `cad.explainSelector(meshShape, ...)` 同口径报错；错误文案说明选择器仅支持 BREP 精度链。
- 与建模 op 的衔接：选择器子系统先独立交付查询与诊断；WP-04A 完成“运行期几何选择直接消费句柄”后，`fillet`/`chamfer` 等对应参数接受 `string | string[] | Selection`，其余接收面/边选择器的 op 按同类适配逐步接入，不强制一次改完。
- 注解与生成物：补 `@group/@inputs/@name/@returns/@example` 与 `api.d.ts`/symbol table，确保 `shape.faces/edges/vertices` 在脚本类型中可见，且 `cad.faces/edges/vertices/explainSelection/explainSelector` 静态可见。

**测试**：

- 既有 CadQuery 2.8 等价用例全部原样通过；`resolveSelection` 原有断言不变；
- 单位立方体：Nth 类语义校验——`>Z[0]` 在边上 `afterPrefilter=4`、簇为单个 z=0.5 簇；`>>Z[-1]` 得到 z=0/0.5/1 三个簇，选中最高簇；
- 复合表达式 `|Z and %PLANE` 的 trace 子项数、输入数和结果数与直接解析一致；
- 链式语义：`shape.faces('>Z').edges('|X')` 与 `cad.faces(shape, '>Z').edges('|X')` 选中顶面上的 2 条 X 向边，与直接链 `[{face,'>Z'},{edge,'|X'}]` 一致；`shape.faces('>Z').vertices()` 为 4 个顶点；空选择继续链式仍为空且 trace 可读；
- `cad.explainSelector(cube,'edge','>>Z[-1]')` 与 `cube.edges('>>Z[-1]').explain()` / `cad.explainSelection(cad.edges(cube,'>>Z[-1]'))` 的单步结果一致；
- mesh 对象调用 `mesh.faces()`、`mesh.edges()`、`mesh.vertices()`、`cad.faces(mesh, ...)` 均抛 `E_SELECTOR_MESH_UNSUPPORTED`，不返回空 Selection；
- 方法挂载覆盖：STEP 导入、primitive、boolean、pattern、`compound` 产物上 `shape.faces/edges/vertices` 均存在且可调用；模拟 worker `structuredClone` 后在运行期重新挂载仍可调用；JSON 序列化字段不含方法；
- WP-04A 后：`cad.fillet(shape, shape.edges('>>Z[-4]'), 0.1)` 与传字符串结果等价，空 Selection 报 `E_SELECTOR_EMPTY`；
- 对 `loft/revolve` 产物可正常选择与解释（无 roleTable 也能用），但持久 `TopoRef` 仍按命名层规则校验；
- 类型/导出边界：`Selection` 不能被当 Shape 传给 `exportStep`/`union` 等几何 op。

**兼容性**：02A 纯新增只读 API；02B 为新增类型、Shape 实例方法与顶层函数，不改变现有 op 的字符串选择器行为。Shape 方法沿用现有 `attachMetaMethods` 运行期挂载机制，不写入持久字段、不改变序列化格式；mesh 调用主动抛 `E_SELECTOR_MESH_UNSUPPORTED`。

### WP-03 全精度拓扑数据导出（P0）

**现状**：019/020 取证过程中手动按 6 位小数 round，螺钉球冠半径 `8.8890625` 被截成 `8.889062`，单件可过、多实体重叠布尔放大。

**方案**：

- 核心查询 `faceDetails` / `edgeDetails` / `sections` 已是 JS 双精度数值，补充契约测试与文档，禁止在序列化前 `.toFixed()` / round；
- 在 `faijs-step` 取证脚本（`analyze_geom.mjs` 等）统一输出完整双精度 JSON；如需可读性，提供显式 `--round=N`，默认全精度；
- 比较失败或面参数差异排查时，报告附带双方关键 `surfaceData/curveData` 的原始数值片段（按差异阈值筛选，避免刷屏）。

**测试**：加入 `8.8890625` / `0.0000001` 等值的 JSON 往返回归，断言不丢位；确认现有脚本无默认 round。

### WP-04 `loft/revolve/sweep` 血缘与两层拓扑身份（P1，讨论重点 2）

拆成 4A/4B/4C 三个可独立验收的子步。

**WP-04A 运行期选择与持久名字解耦**

- `fillet`/`chamfer`：字符串选择器与 WP-02B `Selection` 直接解析为边句柄；`EdgeTopoRef` 数组仍走原命名解析路径，不放宽持久引用校验。
- 输入无 roleTable 时，允许执行；新生成的面（圆角/倒角面）以 `origin=当前语句` 建立基础角色，输入原有面保持无名；若输入有 roleTable，继续走 `filletWithRoleTable` 传播。
- 验收：`revolve → cad.fillet(shape, '>>Z[-1]')`、`loft → fillet` 不再报 `nameless shape`，也不需要隐藏盒 union。
- 测试：上述链路、无选择器结果为空时仍报选择为空、边 TopoRef 指向无名面时仍明确报持久血统缺失。

**WP-04B 生成类 op 的角色生产**

- 先做技术探针：检查当前 occt-wasm 5.28 对 loft/revolve/sweep 是否提供 `*WithHistory` 或等价修改历史；有则复用 `decodeEvolution` 类通路。
- 无历史时落地过程性角色，规则固定、文档化：
  - revolve：轮廓边 i → `revolved:<i>`，两端封盖 `capStart/capEnd`（或按 360° 是否闭合确定）；
  - loft：`startCap/endCap`，第 i 段连接面 `side:<i>`；输入截面带上角色时优先沿用；
  - sweep：`startCap/endCap`，轮廓边 i 扫出面 `side:<i>`；
- 角色以语句 `origin` 为命名空间；边角色继续由相邻两面角色二元组导出，不单独维护易漂移的边表；
- 结果形状保存 `roleTable` 与 `shapeMeta` 的来源/丢失记录，避免只留下几何。

**WP-04C 拓扑引用错误与查询契约**

- 统一错误码：`E_TOPO_NO_ROLE_TABLE`（从未建立）、`E_TOPO_ROLE_MISSING`（有表但目标面无角色）、`E_TOPO_LINEAGE_LOST`（某语句 unify 等操作丢失，带语句信息）；
- `cad.lineage(shape)` / `shapeInfo` 提供血统状态摘要（表存在性、来源 op、是否丢过血统）。

**测试**：revolve/loft/sweep 后选择面并生成 `FaceTopoRef` 可解析；参数尺寸变化但段数不变时 role 名集合保持稳定；连续两次重建角色一致；`union` 后原角色仍可追踪；unify 丢失后错误包含丢失语句。

**风险与边界**：过程性角色只承诺“同拓扑结构下稳定”，不承诺拓扑重排/段数变化后的自动匹配；无内核历史时不做跨拓扑推断。若 smlib 暂不支持历史，过程性角色仍由 faijs 侧生成，不依赖引擎。

### WP-05 `unifySameDomain` 安全模式（P1）

**对外接口（建议）**：

```
cad.unifySameDomain(shape, {
  kinds?: ('plane'|'cylinder'|'cone'|'sphere'|'torus'|'bspline')[],
  validate?: boolean,              // 默认 true
  onInvalid?: 'throw' | 'fallback', // 默认 throw
  preserveRoles?: boolean           // 默认 true
})
```

**方案**：

- 合并前按面类型过滤，`kinds` 只允许指定类型，避免把多个圆柱片段过度合成；**建议默认 `kinds: ['plane']`**（020 线塞事故来自圆柱被合并），如评审认为破坏兼容则保留全类型默认但强制 validate。
- 合并后检查 `isValid`：无效时默认抛 `E_UNIFY_INVALID`（带输入/输出面数、类型分布），`fallback: 'fallback'` 才返回原形状并记录；绝不返回 `isValid=false` 当成功。
- 角色策略：被合并面的 role 以别名集合并入保留面角色；无法建立时为形状标 `E_TOPO_LINEAGE_LOST` 记录，`preserveRoles:true` 且无法保留时按 `throw`/`fallback` 策略处理。
- 布尔 `unify: true` 走同一套安全实现；保留原有参数语义但不允许静默丢表。

**测试**：020 主壳 plane-only 合并后 valid 且面数符合预期；线塞不对圆柱做默认合并；强制全类型时若合并出无效结果按策略报错/回退；合并后原面 `TopoRef` 可通过别名解析。

### WP-06 闭合草图校验与显式吸附（P1）

**问题**：019/020 的法兰圆弧端点差约 `6e-7`，fillet 报 invalid solid，根因被误判为半径问题。

**方案**：

- 新增只读查询 `cad.checkProfile(wireOrProfile)` → `{ closed, edgeCount, gap, gapStart, gapEnd, nearVertices[] }`；
- `cad.profile` / `wireFromEdges` / `profileFromRings` 增加 `{ closure?: 'error' | 'snap' | 'none', tolerance?: number }`：
  - 默认 `'error'`（闭合轮廓入口遇到未闭合直接报 `E_PROFILE_OPEN`，附缺口大小与两端坐标）；
  - `'snap'` 仅在容差内合并首尾端点并返回新线框，不原地改输入；`'none'` 保留旧行为；
- `extrude`/`fillet` 等下游失败时，如果输入线框存在未闭合，错误详情附 `checkProfile` 结果与“可能来自微缝”提示；
- 不自动猜测切点；模板/文档沉淀统一由切点公式生成共享端点的方法。

**测试**：差 `1e-7` 的缺口在默认模式报 `E_PROFILE_OPEN` 并给坐标，`snap` 后闭合；差 `1e-3` 超出容差拒绝吸附；正常闭合轮廓不回归；下游 fillet 对微缝线框给出提示。

### WP-07 布尔与倒圆的结构化诊断（P1）

**方案**：

- 错误对象统一带 `details`（保持错误码/文案主干兼容）：
  - fillet/chamfer：输入 solid 数、面数、`isValid`、是否有 roleTable、选择器解析 trace 摘要、选中边数、失败阶段（选边/命名解析/内核倒圆/退化检查）；
  - 布尔：A/B 输入面数与体积、操作类型、`unify` 设置、输出 `isValid`、roleTable 是否保留/丢失；
- 扩展 `cad.shapeInfo(shape)`（或已有等价体检入口，不新造重复 API）返回 `valid`、`solids`、`faces`、`lineageStatus`、面类型直方图；
- `fillet` 失败时若输入是微缝/缺血统/半径过大，错误文案按分类给出可操作建议（先查 profile、换直接几何选择、检查半径）。

**测试**：分别构造无效倒圆、无表输入、开缝输入、布尔无效结果，断言错误码与 `details` 字段；正常路径结果不变。

### WP-08 对称性检查辅助（P2）

**方案**：

- 新增只读查询 `cad.checkSymmetry(shape, { plane: 'XY'|'XZ'|'YZ' | { origin, normal }, tolerance? })`；
- 实现：按平面镜像 shape 后按 solid 配对做布尔差，输出 `{ symmetric, residualVolume, residualParts: [{ volume, bbox, center }], message }`；多实体先逐 solid 配对避开 compound 布尔病态；
- 不做自动对称面发现，避免结果不稳定；镜像建模本身复用现有 `mirror` / `mirrorJoin`，不新增重复 op；
- 用途：020 漏建左凸台这类问题可直接由残差 bbox 定位。

**测试**：左右对称件残差近 0；缺一侧凸台时残差体积与 bbox 命中缺失区域；多实体装配逐实体配对正确。

### WP-09 可复用建模模板与回归样例（P2）

**方案**：以可执行 `.fai.js` 模板而非纯文字沉淀，放在 `examples/modeling/`（或仓库约定示例目录），纳入 CI 冒烟并按体积/bbox/面数断言：

1. `exact-arc-contour`：切线/交点公式共享端点闭合轮廓；
2. `revolved-shell`：回转壳 + 同轴台阶/中心孔；
3. `circular-cutter-array`：楔形刀 + `circularPattern` 圆周阵列 + 差集；
4. `tooth-profile`：周期齿形/花键轮廓；
5. `multi-solid-compound`：多实体分别建模 + `compound` 汇总，含元数据/命名注意点。

`faijs-step` skill 与 README 的引用更新单独走提示词/文档审核流程，不与代码同批提交。

**验收**：每个模板可被 CLI 执行且产出有效 STEP/BRep；CI 有数值断言；模板中的注释说明稳定性边界。

### WP-10 比较报告单实体明细（P2）

**方案**：

- `step-compare` 报告新增 `solids: { a: [...], b: [...], pairs: [...] }`，每个 solid 记录：index、volume、centerOfMass、bbox、faceCount、配对对象、双向残差、状态（MATCH/DIFF/DEGENERATE/UNPAIRED）；
- 与 WP-01 共用配对函数，保证“判定布尔”和“明细展示”口径一致；
- CLI 默认输出摘要表，`--json` 输出完整结构；大数据集提供 `--no-solid-details`；
- 保持现有顶层字段兼容，仅在新增字段做 schema 版本说明。

**测试**：019/020 报告能列出 4/7 个实体及各自残差；人为破坏一个螺钉后明细直接指向对应 pair；单实体报告结构兼容。

---

## §5 跨领域实施约束

### 5.1 兼容性与 API 规范

- 新增脚本面函数必须进 `api-namespace` 字面量、JSDoc 脚本标注、symbol table 与 `api.d.ts` 生成物；不得只导出内部函数让 AI 不可见。
- `ShapeSelectorMethods` 沿用 `attachMetaMethods` 的运行期实例挂载模式：方法不序列化、不进 JSON/STEP，worker 边界后在运行期入口重新挂载；`Selection` 是选择器子系统的运行期值类型，不并入 `Shape` 数据字段；其类型声明需列出链式方法与 `explain` 摘要，且两个脚本后端行为一致。
- 兼容别名沿用既有隐藏策略，不在 JSDoc/提示词/参数表出现。
- 选择器诊断与 CadQuery 2.8 锁定用例作为兼容红线；任何 trace 改动不得改 `resolveStepHandles` 输出顺序。
- 所有 op 保持“不静默降级”：能执行就给确定结果，不能执行就报结构化错误。

### 5.2 测试与回归

- 核心单测：选择器 parity + trace、step-compare 配对策略、unify 安全模式、profile 闭合、lineage 角色稳定性、shapeInfo/错误 details；
- 端到端回归：019/020 现有 `compare_steps` 结果不退化；020 在不加微移的前提下用默认配对模式重新验收；
- CLI 测试：`faijs-step/scripts/test_compare_steps.mjs`、取证脚本精度往返测试。

### 5.3 文档与审核

- 方案评审通过后按 WP 分批实现；每个 WP 完成并测试通过后立即提交推送 `gitcode/main`，文档随对应功能点提交。
- 涉及 `faijs-step` skill/提示词的修改先出 diff 给用户审核，审核前不 commit/push。
- 本讨论稿只新增计划文档；评审前不启动代码修改。

---

## §6 待确认事项（带建议默认值）

1. **通用选择 API 形态（已确认直接支持 Shape 方法）**：core 同时提供 `shape.faces/edges/vertices(sel)` 与 `cad.faces/edges/vertices(shape, sel)`，返回可链式 `Selection`；`shape.faces(sel).edges(sel)` 为首选 CadQuery 风格，`cad.explainSelector(shape, kind, sel)` 保留为单步快捷诊断；mesh 对象调用时主动抛 `E_SELECTOR_MESH_UNSUPPORTED`。剩余待确认：是否同时在 `Selection` 上提供 `.explain()`（建议提供，等价 `cad.explainSelection(selection)`）。
2. **`Selection` 接入建模 op 的范围**：建议 02B 先交付查询与诊断，WP-04A 先让 `fillet/chamfer` 接受 `Selection`，其余接收面/边选择器的 op 分批适配；是否要求一次覆盖全部 op？
3. **持久引用错误与行为边界**：`fillet` 收字符串/`Selection` 时直接消费几何句柄，显式 `EdgeTopoRef` 仍严格校验持久血统；无内核历史时采用过程性角色（`side:<i>` / `revolved:<i>` 等），只承诺同拓扑结构下稳定。是否同意？
4. **`unifySameDomain` 默认合并类型**：建议默认 `kinds:['plane']` + `validate:true`，避免圆柱/环面被过度合并；该默认会改变部分旧脚本的面数结果，是否同意，还是只增加选项、保持全类型默认？
5. **多实体比较默认策略**：建议多实体默认 `booleanMode:'paired'`，`--compound-boolean` 显式恢复旧整体布尔；是否接受这处比较行为变更？
6. **模板归属**：建议模板 `.fai.js` 放 faijs 仓 `examples/modeling/` 并进 CI，`faijs-step` 只做文档引用；或改放 `faijs-step` 模板目录？