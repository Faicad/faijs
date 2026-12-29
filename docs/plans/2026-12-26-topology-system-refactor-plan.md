# faijs 拓扑体系重构开发方案

> **状态**：方案（未实施）
> **优先级**：优先评审、优先实施（用户指定；`faijs-freecad` 的边血统转换支持以本方案产出的 `TopoKey` / `TopoRef` 与结构化角色规范为前置依赖）
> **日期**：2026-12-26（第四版，落实运行时结构化 `topo`/`role`、仅导出边界序列化为字符串、角色不重复外层 `kind` 前缀）
> **核对基线**：`faijs` 当前 HEAD `f5ffc2e9`（方案初版提交后工作区源码逐文件核对；原核查起点 `e8115c41` 的拓扑结构未发生本质变化）
> **内核支持口径（用户指定）**：**OCCT 优先**——`occt`（occt-wasm）是唯一必须完整通过的目标内核；**`brepkit` 不再支持**（不在本方案支持面内，不承诺其上的拓扑命名/持久引用行为）；**`smlib` 有限支持**（仅覆盖真实可靠、非集合差近似历史且有用例钉住的通道，缺即诚实 `no-tracking`）。
> **origin 口径（用户指定 + 本轮收敛）**：持久身份只认两个来源——显式 `originKey` 与左值变量名（存储为 `'var:<变量名>'`）；**两者都没有的匿名 shape 一律 `no-tracking`，只保留当次计算的几何句柄，不发持久身份标签**。删除原方案 `stmt:<index>/chain:<depth>` 匿名路径兜底。
>
> **2026-12-29 增补更正（当前实现口径，覆盖下方正文的旧字符串 origin 条款）**：按用户最终裁定，运行时 `FeatureOrigin` 已从 `string` 改为 `Shape` 对象本身——即脚本 Shape 变量求值得到的 Shape 对象，不是 `'var:<name>'`、不是 `originKey`、不是包装对象、无 `KeyOrigin`。`TopoKey.origin`、`TopoJournal` 的 `faceDeltas`/`edgeDeltas`/`vertexDeltas`/`removed` 外层 key、嵌套 `Role` 内 `TopoKey.origin` 全部使用 Shape 对象身份；字符串 `origin` 只存在于导出/导入边界 `ExportedTopoKey.origin`（合法 JS 变量名）与 `encodeRole`/`decodeRole` 的 JSON 中。`originKey` 参数、字段、schema、显式 key 重定位（`rebaseJournalOrigin`）及运行时 `renameOriginInRefs` 已全部删除，参数中出现 `originKey` 抛 `E_TOPO_ORIGIN_INVALID`。唯一字符串边界为 `exportTopoKey(runtime)` 与 `importTopoKey(exported, resolveShape)`；`cad.topo(kind, shape, role)` 只接受 Shape，脚本另提供 `cad.exportTopoKey(ref)` 与 `cad.importTopoKey(exported)`。变量改名只改源码标识符与导出边界字符串，运行时拓扑引用按 Shape 对象身份自然保持。下方正文凡涉及 `FeatureOrigin = string`、`'var:<name>'`、`originKey` 格式/唯一性、`rebaseJournalOrigin`、`renameOriginInRefs`、运行时 `importTopoKey(exported)` 单参的条款均以本段为准；§0 用户原话保持原样。
> **role 口径（用户指定，第四版核心）**：`topo` 和 `role` 在语言运行时都是结构化数据（`role` 为结构化对象树 `Role`，`TopoKey.role` 类型为 `Role`），**只在导出到外部交换 / 持久化 JSON 时才序列化为字符串**。`role` 对象内部不重复外层已给出的 `kind` 类型信息（外层 `kind: 'edge'` 时，角色内不写 `kind` 字段也不带 `'edge:'` 之类前缀）。
> **实施范围**：`faijs` monorepo 的 `packages/core`（`@faicad/faijs` 引擎与 `cad` 命名空间）及必要的契约测试/文档；npm 发布仍只涉及 `@faicad/faijs` 与 `@faicad/faijs-all` 两个包。不在本方案内实施 `faijs-freecad` 转换器改造，跨仓衔接只规定对外接口契约；转换器侧计划路径为 `../faijs-freecad/docs/plans/2026-12-26-edge-lineage-and-faijs-topology-refactor-plan.md`。

## 0. 原始需求（用户原话）

> @docs/analysis/2026-12-25-current-status-and-next-steps.md  阅读这份文档，分析其中提到的’如何提高参数化比例 第一梯队——边血统‘，其方案是否合理。还有，为何faijs不能兼容freecad的拓扑系统呢？faijs的拓扑其实并没有经过设计，是各种时期、各种需求和模式的杂凑，能否优化faijs的拓扑设计。然后写一份开发计划方案，包括可能的faijs拓扑体系重构，以及在faijs-freecad里支持所谓的边血统。

> 这样，faijs 拓扑体系重构这个单独写出一份新的文档，放在../faijs自己的对应目录里。这个方案先评审和实施。

> 请按照occt优先的方式完成这个拓扑系统的重构。brepkit不再支持，smlib有限支持。
> 然后，origin可以用变量名，faijs完全可以限制变量名的使用场合，比如同名变量不准赋值给无关的两个shape。
> 请根据你前面的分析，和我的意见，完成这份文档的修改。

> 问题2当然选B呀。只是导出到外部交换的时候可以用A，这不矛盾。让ai写的代码必须用B，防止写错。
> 问题3，变量改名当然自动全部改了。就是你说的方案A.
> 问题4， 也是A.
> 问题5， 选择B, 不需要考虑兼容性。

> 既没有左值变量、也没传 originKey 的匿名中间 shape：只保留临时几何句柄参与本次计算（标记 no-tracking），不发持久身份标签。 就应该是这个规则呀。

> origin 参数里的变量，是否就让ai写变量名，不要写字符串。字符串一律是originKey。这个方案是否可行？

> topo和role在语言运行时都应该是结构化数据，只是导出的时候序列化为字符串。
> 然后，你这个例子里，为何又重复的edge？
> cad.topo('edge', b, 'edge:bottom~front')， 是否多余？

> 好的，按照这个设计修正文档

---

## 1. 目标、范围与非目标

### 1.1 目标

1. 把 faijs 拓扑域里分散的**身份（identity）**、**持久引用（reference）**、**即时查询选择器（selector）**、**瞬态内核句柄（handle）**和**视图/场景行 ID（view id）**五类概念彻底分离，每类概念只有一个权威类型与一个权威存储位置。
2. 让**边和顶点拥有与面同级的原生 `(origin, role)` 身份**，不再用“两个邻面的角色字符串对”冒充边身份；支持圆角/倒角等 dressup 新生元素及多步 dressup 链（chained dressup）的稳定边引用。
3. 消除拓扑解析中的运行期模糊匹配兜底与隐式猜测：持久 `TopoKey`（脚本面类型别名 `TopoRef`）在运行期只做精确查表与归属校验，查不到即按机器可读错误码抛 `TopoRefError`，绝不静默选错边，也不把失败原因只藏在 message 字符串里。
4. 保持 `cad` 单链 BREP、无运行期降级的架构（见 `AGENTS.md` 的 BREP 红线），并满足“拓扑数据必须来自 faijs、且与显示拾取的 mesh 一一对应”的约定。
5. **内核策略 OCCT 优先**：以 `occt` 内核（`occt-wasm` 原生历史）为唯一完整目标；`smlib` 只做有限支持；`brepkit` 不纳入支持面。
6. **运行时结构化、导出才序列化（第四版明确分层）**：
   - 语言运行时（`cad.topo` 入参与返回值、`TopoJournal`、解析器、Shape 槽、`PartNaming` 的 `structuredClone`）里，`TopoKey` 是普通 JS 对象，`TopoKey.role` 是**结构化 `Role` 对象树**，不是字符串。
   - 脚本内（尤其 AI 生成代码）唯一标准构造入口为 `cad.topo(kind, origin, role)`，其中 `role` 传 `Role` 对象，`origin` 传变量标识符（Shape）或显式 `originKey` 字符串。
   - 外部交换 / 持久化 JSON（用户拍板的 A 扁平格式）为 `{ kind, origin, role: string }`（类型名 `ExportedTopoKey`），其中 `role` 字段的字符串由导出边界函数 `encodeRole` 生成，导入边界 `importTopoKey` / `decodeRole` 负责还原成 `Role` 对象。运行时不把字符串 `role` 当作 `TopoKey` 的标准内部形态。

### 1.2 非目标（本方案不做）

- 不让 faijs 原生解析 FreeCAD 的 `MappedName`、`shadow` 或 `StringHasher` 字符串（那是转换期离线证据问题，不属于 faijs 运行时契约）。
- 不把 `cad_mesh` 网格面并入 `cad` 的拓扑身份体系；`cad` 仍是唯一 BREP 链，`cad_mesh` 独立命名空间不变。
- 不改动 `identity.ts` 既有 `ReferenceId` / `FaceId` / `EdgeId` / `ShapeId` 字符串编码格式，以免破坏场景树与外部宿主；快照防错配通过桥接侧快照令牌完成，不往 `ReferenceId` 里塞版本号。
- 不在本方案内改变 `fillet`/`chamfer` 的变半径/多尺寸等几何能力边界；拓扑重构只保证“引用对的边不选错”，不放宽内核算子本身的能力门禁。
- 不让 `brepkit` 对齐新拓扑体系；不追求三个 BREP 内核的边历史原语口径一致。
- 不把几何数值（坐标、长度、变换矩阵量值）写进持久角色——角色只由拓扑序号、来源键、父实体引用与实例下标派生。
- 不在语言运行时中维护“以拼接字符串作为 `role` 值”的身份表示；也不为 `role` 发明一套私有分隔符文法让脚本或内部代码手工拼接与拆分。
- **不为旧 `LineageGraph` 解析链路、旧旁挂 `roleTable`、旧 `{faces}` 边引用或旧 `sN` 持久 `origin` 保留运行期兼容壳或模糊适配器**（用户第 5 项拍板选 B：不需要考虑兼容性）。存量外部数据如需迁移，只走显式离线工具，不进运行期解析热路径。
- 不给无 `originKey`、无左值变量绑定的匿名 shape（含内联中间调用、容器写入、忽略返回值）强行分配持久身份或匿名路径 origin。

---

## 2. 现状核查（源码事实）

以下事实均在 `f5ffc2e9` 工作区逐文件核对，路径相对 `packages/core/src/`：

| # | 现状问题 | 代码位置与事实 |
|---|---|---|
| 1 | **边引用形态多路并存、互不通约，且前置门禁硬绑 `faces` 对** | `fillet`/`chamfer` 的 `edges` 输入分散支持 `{kind:'edge', faces:[RoleQualifier, RoleQualifier]}`、selector 字符串、`Selection`、Edge `Shape`、`'all'`、`allowOrdinals` 下的 `number`；GUI 侧另用 `identity.ts` 的 `ReferenceId` / `EdgeId`。**关键拦截点**：`api/fillet.ts:442-443` 在 `brep` 入口第一行调用 `assertFilletParams`，其中 `api/fillet.ts:101-104` 硬校验 `faces.length === 2`；`api/chamfer.ts:798-799` 同样先调 `assertChamferParams`（`:59` 起）。只改下游解析函数而不改这两个前置断言，新的扁平 `TopoKey` 会在进解析器前被 `E_FILLET_BAD_EDGE_REF` 拒掉。 |
| 2 | **序号 0 基 / 1 基混用，报错文案与实现矛盾** | `api/edge-ref.ts:50` 参数 `edgeOrdinal` 为 1 基；`topology/naming/lineage-resolve.ts` 按 1 基取边；而 `topology/evolution-types.ts` 的 `EdgeSubShapeEvolution` 注释声明 0 基边序号；`identity.ts` 中 `ShapeId` 示例 `o1.f0`（0 基）与 `FaceId` 示例 `o1.f1`（1 基）并存。`api/fillet.ts:77` 等错误 hint 仍提示“检查边 ordinal 是否从 1 开始”，而 `resolveFilletEdges` 的非字符串/非 Selection/非 Shape 分支把条目强转成 `EdgeTopoRef`。 |
| 3 | **`origin: StmtId` 绑定物理行号** | `cad-runtime/direct-executor.ts:1162` 生成 `id: \`s${unit.lineNo}\``；`lang/metadata-extractor.ts` 同样以语句行号生成 `s` 前缀锚点。脚本前插一行、格式化换行、或将链式语句展开成多行写回，`FaceTopoRef.origin` 与 `roleTable` 键全部漂移。 |
| 4 | **演化/命名事实多份并行存储且类型、解释不一致** | `ShapeSlot` 上挂着 `faceEvolution`、`evolutionSource`、`evolution`；`roleTable` 已不在 slot（`shape.ts:267`、`runtime-state.ts:548` 注释），权威落点在 `topology/naming/lineage.ts` 血缘图旁挂的 `outputTables` / `outputTablesByPart` / `tablesByShape` 三张表（`lineage.ts:518-566`）。`LineageGraph` 另有 `nodes` + `byPart` + `byStmt` + Shape 弱引用映射；`LineageValue` 为 `string \| string[] \| { geomKey, ... }` 混型；`faceEvolution` 在 `lineage.ts` 当 `Map` 解释，在 `lineage-resolve.ts` 遇到非 `Map`（HashEvolution 对象）变成 `undefined` 走 `no-evolution`。 |
| 5 | **同名 API / 概念多义** | `api/api-namespace.ts:218-220` 将 `evolution`、`history`、`lineage` 指向同一函数（最近一次 op 快照），而 `topology/naming/lineage.ts` 的 `LineageGraph` 又是跨语句谱系图；`LineageEdgeOrdinal`（1 基）与 `EdgeSubShapeEvolution`（0 基）混用“lineage 边序号”语义。 |
| 6 | **谱系反查与演化合并含猜测规则** | `lineage.ts` 的 `nodeConsuming(part)` 遍历 nodes 返回第一个 `inputs` 含该 `PartName` 的节点；`lineage-resolve.ts` 多输出只取 `outputs[0]`，并用 `node.evolution.get(o) ?? [o]` 把演化表里不存在的序号默认当“原样保留”，把已删除/未追踪实体映射成存活。 |
| 7 | **解析器带运行期模糊兜底与分发漏洞** | `resolve-edge.ts` 给 `resolveFaceTopo` 传空 hint 落入全形状几何打分 `geometric-fallback`，并用 `length + midpoint distance` 以固定 `HINT_MARGIN` 打分决胜；`resolver.ts` 用 `if face / else if edge / else if vertex / else` 分发，未知 `kind` 落入 `resolveDerivedFaceTopo`。`TopoErrorCode` 尚无 `E_TOPO_UNKNOWN_KIND`。 |
| 8 | **边历史数据已存在但未进入持久角色传播，且解码失败被静默吞掉** | `BrepEvolutionData` 已定义 `edgeModifiedIndexed` / `edgeGeneratedIndexed` / `edgeDeletedIndexed`，`brep/subshape-evolution.ts` 已有解码器，`brep/face-evolution.ts:677-686` 也解码了 `edges`——但仅用于单次 `cad.evolution` 快照，且解码异常时 `catch { edges = undefined }` 静默丢弃；持久角色传播仍只覆盖 face。`subshape-evolution.ts` 内部解析 `*Indexed` 时本就按 `` `${input}:${ordinal}` `` 区分输入下标（`:225-226`），新账本若只按 `ordinal` 建 Map 会丢掉 `inputIndex` 维度。 |
| 9 | **L1 `*WithHistory` 只有 4 个；occt-only 历史面广得多；smlib 历史是集合差非权威映射** | `BrepEngineApi`（L1）只有 `filletWithHistory`、`cutWithHistory`、`fuseWithHistory`、`intersectWithHistory`；但 `getOcctKernel()`（occt-only 平台面）在 `native-history.ts:30-52` 声明了 22 项原生历史原语，且 `face-evolution.ts` 实际在调 `translateWithHistory`（`:278`）、`scaleWithHistory`（`:302`）、`rotateWithHistory`（`:333`）、`mirrorWithHistory`（`:366`）、`shellWithHistory`（`:403`）、`chamferWithHistory`（`:1184` 附近）。`native-history.ts:59` 中 `smlib` 虽列了 `fuse/cut/intersect` 三项，但 `hasAuthoritativeHistory`（`:95-100`）因 `SET_DIFF_HISTORY_ENGINES`（`:79`）对其返回 `false`——smlib 的 `subShapeHashes` 是 `ordinalHash(owner, i)`，跨 op 必变（`face-evolution.ts:791-794`）。L1 `subShapeHashes(shape, type, bound)` **已经支持 `'edge'` 与 `'vertex'`**（`primitives.ts:477`、`subshape-evolution.ts:154-156` 已调用 vertex hash）。`extrude`/`pattern` 无 `*WithHistory`；非等比 `scale`/`generalTransform` 无权威历史（`face-evolution.ts:285-286`）。 |
| 10 | **`Shape` 内部槽不跨 worker，现有命名行也不足以承载原生边/点身份** | `shape/types.ts:69-75` 注明 Symbol 槽不进 `postMessage`/`structuredClone`；可序列化出口 `ExecutionResult.naming` 的 `PartNaming` 目前只有 `faceNaming` 和 `edgeNaming`（`naming/types.ts:281-303`），其中 `EdgeNaming` 只有邻面 `faces` 对 + `hint`，**没有边自身的 `(origin, role)`，也没有 `vertexNaming`**；`captureTopoRef`（`capture-topo-ref.ts:28-48`）只会拼旧 `faces` 对或带 `hint` 的 `FaceTopoRef`。 |
| 11 | **旧 `TopoRef` 是公开联合类型，下游消费面超出 `fillet`/`chamfer`** | `topology/naming/types.ts:111-144` 定义 `FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef`/`DerivedFaceTopoRef` 联合 `TopoRef`，经 `./topology/naming` 与 `./topology/naming/types` 子路径 `export *` 公开。消费方包括 `extrude.upTo`/`backwardUpTo`（`api/extrude.ts:195,705`）、`draft.faces`、`up-to.ts`、`shell`（`brep-operations/topologyFns.ts`）、`step-pmi.ts`（`:48` `topoRefKey`）、`evolution-types.ts`/`evolution-query.ts`（构造带 `minimalHint()` 的 `FaceTopoRef`）、`assembly/types.ts`/`entities.ts`（`FaceMateFace`/`EdgeMateFace` 与 `resolveTopoRef`）和 `ref-params.ts`。 |
| 12 | **`.faijs` 语法与赋值模型与通用 JS 不同** | `lang/syntax-capabilities.ts` 中 `for/while` 循环族统一以 `E_CONTROL_FLOW` 静态与执行双拒（`:322-335`），数组 HOF 回调内调用命名空间 op 也被 `E_CONTROL_FLOW` 拒绝（`:254-281`）；解构仅允许 `<ns>.<op>(...)` 调用形式（`:109-131`）。`metadata-extractor.ts:3920-3936` 允许已声明标识符重赋值 `x = <op 调用>`，非 op 调用的 `a = b` 直接抛 `E_STATEMENT`（“re-assignment must be a cad.op() call”）。此外 `direct-executor.ts:230-236` 支持裸 geom op 调用原地写回首参。`splitByPlane` 的 `outputs` 是 `['positive','negative']`（`split-by-plane.ts:90`）。 |

**判断**：这些问题不是单一 API 缺参数造成的，而是缺少统一的“拓扑身份模型（含结构化角色数据） + 随 Shape 传递的演化账本 + 精确解析器”，同时旧命名载体、前置参数门禁、跨 worker 命名行和下游 `FaceTopoRef` 消费方没有一起收口。重构必须把这四层放在同一张迁移清单里，一次性收敛，不能再叠加一套并行的命名旁挂表。

**与既有计划的分工**：`docs/plans/2026-12-23-evolution-and-wire-on-development-plan.md` 负责 `*Indexed` 编码的解析规则与单次 `cad.evolution` 快照契约；本方案**消费**其解码纯函数与编码语义，不重复定义；本方案新引入的是持久账本（`TopoJournal`）、结构化角色模型（`Role`）、`cad.topo` 构造器与精确解析器。

---

## 3. 设计原则与硬约束

1. **一个事实一个家**：`TopoJournal` 是持久 `(origin, role)` 到当前子形状映射的唯一真值来源。旧 `LineageGraph` 反查和旁挂 `roleTable` 在内部消费者迁移完成后直接删除，不保留长期 `roleTable` 投影双写。
2. **持久引用与即时查询严格分离**：持久引用（运行时 `TopoKey` / `TopoRef`，`role` 为 `Role` 对象）可跨特征重算复用、可经边界函数导出 JSON；即时查询（`Selection`、selector 字符串）在当前 Shape 快照上按几何谓词求值。即时查询是用户显式选择，**绝不作为持久引用解析失败后的自动兜底**。
3. **运行时 `topo` 与 `role` 一律结构化（硬规则）**：
   - 运行时 `TopoKey` 是 `{ kind, origin, role: Role }` 普通对象，其中 `role` 永远是规范化后的 `Role` 对象树，**在语言运行时里绝不存字符串形式的 `role`**。
   - 内部查找、派生、合并、重命名、`origin` 重定位全部在对象树上做纯结构遍历；**禁止在运行时通过拼接字符串生成角色、也禁止解析角色字符串来提取信息**。
   - 字符串形式的 `role`（`role: string`）只存在于外部导出/导入边界（`ExportedTopoKey` 与 `encodeRole`/`decodeRole`），导入后第一时间变成 `Role` 对象再进入运行时。
4. **角色不重复外层 `kind`**：外层 `TopoKey`（或外层 `kind` 参数）已经给出 `'face' | 'edge' | 'vertex'`，`Role` 结构本身**不含 `kind` 字段、不携带 `'edge:'` / `'face:'` / `'vertex:'` 类型前缀**。需要引用其它拓扑实体作为派生依据时（如圆角父边、交线邻面），嵌套的是完整 `TopoKey` 对象（嵌套 key 自带其自身的 `kind` 和 `origin`），这是引用另一个实体，不是重复当前实体的 `kind`。
5. **零运行期尝试、统一异常契约**：持久 `TopoKey` 的运行期解析只有精确查表和 `isSame`/序号归属检查，**不执行几何打分、不执行 hint fallback、不做 try/catch 重选**。解析器与 `cad.topo` 失败时统一抛 `TopoRefError`（带 `code: TopoErrorCode`），不返回 `'not-found'` 字符串，也不只靠 message 文字区分失败类别。`cad` 链上 BREP op 失败直接报错暴露，不做运行期降级。
6. **拓扑权威在 faijs，且与显示拾取 mesh 一一对应**：所有拓扑身份、邻接和角色传播由 faijs 产出；宿主/上层应用不自建拓扑。`TopoKey` 与视图拾取对象之间的桥必须经过 faijs 内部的拓扑/网格对应关系建立，保证拾取到的边与传给建模 op 的边是同一条拓扑实体。
7. **内核口径：OCCT 优先、`brepkit` 不支持、`smlib` 有限支持**：
   - `occt`：本方案全部声明支持的能力（face/edge/vertex 原生角色、dressup 链、多步参数化）必须在其上成立并通过测试；`occt-wasm` 原生历史未填充的边通道，先按 occt-wasm 规则向 `occt-wasm` 补原语（独立小 PR），补上前该通道诚实标记 `no-tracking`，不伪造 role。历史原语经两条明确路径取用：① L1 接口 `getBrepApi()`（现有 4 项）；② occt-only 平台面 `getOcctKernel()`（`chamferWithHistory`、`shellWithHistory`、`translateWithHistory`、`rotateWithHistory`、`mirrorWithHistory`、`scaleWithHistory` 等实际被本方案算子使用的原生历史方法）——所有 occt-only 历史方法统一经 **`brep/occt-history.ts` 单一封装入口**取用并标注 `occtOnly: true`，不在各算子里散落直调 `getOcctKernel()`；不要求先把它们全部提升进 L1。
   - `brepkit`：**不再支持**。`hasRoleSupport(..., 'brepkit')` 恒为 `false`；现有 `*brepkit*.test.ts` 中的命名/角色用例按测试卫生规则删除或登记进 `scripts/skipped-tests-baseline.json`（`maxSkipCount` 只减不增，不新增未登记 skip）。
   - `smlib`：**有限支持**。`hasRoleSupport` 判据必须排除集合差近似历史——对 `SET_DIFF_HISTORY_ENGINES` 或 `hasAuthoritativeHistory(kind) === false` 的跨 op 通道一律判不支持，不能只看 `typeof api.xWithHistory === 'function'`。只有不依赖跨 op hash 的出生角色或经专门证明的非集合差映射、且有用例在 smlib 实测钉住时才允许标 `true`；其余一律 `no-tracking`，解析抛 `E_TOPO_NO_ROLE_TABLE`（message 标 `no-tracking`）。
   - `brep_mock` 是测试替身，不参与口径。
8. **origin 只有两个来源，字符串空间互斥**：所有变量谱系的持久 origin 规范形式为 `'var:<变量名>'`（以保留前缀 `'var:'` 开头）；所有显式 `originKey` **禁止以 `'var:'` 或 `'stmt:'` 开头**，因此显式 `originKey` 与变量 origin 在字符串空间天然不相交。两者都没有的 shape 不发放 `FeatureOrigin`。
9. **角色里禁止出现几何值**：`Role` 只由固定角色名、局部拓扑序号、实例槽位下标、相邻面角色或嵌套父实体 `TopoKey` 构成；不得嵌入坐标、长度、矩阵量值等几何数值。
10. **账本不持有历史内核句柄**：`TopoJournal` 只存规范化 `Role` 对象与当前 shape 快照内的子形状序号和状态，不保存历史 `BrepHandle`，避免沿 parent 链滞留旧 BREP 对象。
11. **JSDoc 只写唯一标准写法**：脚本侧 `TopoKey` 的构造标准只写 `cad.topo(kind, origin, role)`（变量 origin 传变量标识符，`role` 传 `Role` 对象），不在 JSDoc 说明、`@param` 描述或 `@example` 中写字符串 `role`、旧 `{faces}` 对、`hint` 或兼容别名；外部交换 `ExportedTopoKey`（`role: string`）作为独立的导出/导入类型和边界契约说明，不混进脚本构造示例。`cad.evolution` 为演化查询标准名，`history` 仅运行时别名、不进 JSDoc。
12. **生成文件只用生成器更新**：`packages/core/src/api/generated/*`、`symbol-table.generated.ts`、`api.d.ts` 等生成物禁止手改；改 `api/surface/arg-spec.ts` / schema 后运行对应生成器（含 `gen-api-dts.ts`、`gen-type-tests.mjs --write` 等），并保证生成一致性守卫通过。

---

## 4. 目标架构设计

### 4.1 五层概念分离总表

| 层 | 概念 | 生命周期 | 权威类型 | 禁止事项 |
|---|---|---|---|---|
| L0 | 内核子形状句柄 | 单次运行、单个 Shape | `BrepHandle` | 写入脚本源码当跨会话身份；未经 `isSame` 跨 Shape 使用；存入 `TopoJournal` |
| L1 | 持久拓扑身份与引用 | 跨特征、跨参数重算 | 运行时 `TopoKey`（`role: Role` 对象），别名 `TopoRef`；导出形态 `ExportedTopoKey`（`role: string`）仅用于外部边界 | 运行时 `role` 存字符串；包含 `kind` 重复字段、几何量值或打分信息；混入 kernel hash 或运行期句柄 |
| L2 | 即时查询选择器 | 当前 Shape 快照一次查询 | `Selection` / selector 字符串 | 作为持久引用解析失败的隐式回退 |
| L3 | 拓扑演化账本 | 随 `Shape` 函数式值传递（进程内） | `TopoJournal`（不可变 overlay 结构，条目持有规范化 `Role` 对象） | 按变量名反查消费者；未映射序号默认透传；持有历史句柄；多父链查找语义不明；反解析 Map 键取对象 |
| L4 | 视图/场景行 ID | GUI 拓扑树与拾取快照 | `identity.ts` 的 `ReferenceId` / `EdgeId` / `FaceId` | 直接作为建模 op 的持久身份参数；跨快照当稳定身份 |

序号基准约定：**faijs 内部统一 0 基 `ordinal`**（与 `getSubShapes` 数组下标、`*Indexed` 的输出 position 一致）；`Role` 里的 `index`（局部序号或实例槽位 `instIndex`）也用 **0 基整数**；只有对外兼容旧 1 基参数（如 `edgeRef` 的 `edgeOrdinal` 或显式 `allowOrdinals`）时，在边界函数做一次显式转换且变量名带 `1Based` 后缀。

### 4.2 运行时核心类型：结构化 `Role` 与 `TopoKey`

新目录 `packages/core/src/topology/journal/` 作为拓扑重构的统一实现位置。以下纯类型定义在 `topology/journal/types.ts`（零运行时依赖的纯类型模块），`Role` 的规范化与导出/导入纯函数在 `topology/journal/role.ts`。`TopoErrorCode` 唯一定义在既有 `topology/naming/types.ts`（见 §4.8），不在 `journal/types.ts` 重复声明。

```ts ignore-check
// Design sketch: canonical runtime types (implementation JSDoc in English, one canonical form).
export type FeatureOrigin = string & { readonly __brand: 'FeatureOrigin' }

export type TopoKeyKind = 'face' | 'edge' | 'vertex'

/** Structured topological role tree; never contains a redundant kind tag or kind prefix. */
export type Role =
  | { readonly type: 'named'; readonly name: string }
  | { readonly type: 'indexed'; readonly base: string; readonly index: number }
  | { readonly type: 'instance'; readonly base: Role; readonly index: number }
  | { readonly type: 'adjacent'; readonly faces: readonly Role[] }
  | { readonly type: 'fillet-face'; readonly parent: TopoKey }
  | { readonly type: 'fillet-rim'; readonly parent: TopoKey; readonly side: 'a' | 'b' | 'rim' }
  | { readonly type: 'xsect'; readonly faces: readonly [TopoKey, TopoKey] }
  | { readonly type: 'incident'; readonly edges: readonly TopoKey[] }

/** Canonical runtime topological identity: structured role object, plain data. */
export interface TopoKey {
  readonly kind: TopoKeyKind
  readonly origin: FeatureOrigin
  readonly role: Role
}

/** Persistent reference alias; identical to TopoKey at runtime and in type space. */
export type TopoRef = TopoKey

/** External exchange / persisted JSON shape (form A): serialized at export boundary only. */
export interface ExportedTopoKey {
  readonly kind: TopoKeyKind
  readonly origin: string
  readonly role: string
}
```

`Role` 各变体含义（与外层 `TopoKey.kind` 配合，**`Role` 自身永远不带 `kind`**）：

| `Role.type` | 字段与含义 | 合法约束（`normalizeRole` 强制） |
|---|---|---|
| `'named'` | `name`：固定角色名，如 `'top'`、`'bottom'`、`'lateral'`、`'cap-top'` | `name` 为非空字符串且不含控制字符/NUL；规范构造函数产出的名字只用 ASCII 字母、数字、`-`、`_`（无特殊分隔符文法约束，序列化走标准 JSON） |
| `'indexed'` | `base`：类别名（如 `'wall'`、`'prof-top'`、`'side-edge'`），`index`：该类别内 **0 基序号** | `base` 同上为非空无控制字符字符串（规范生成器用 ASCII 字母数字与 `-`/`_`）；`index` 必须是 `Number.isInteger(index) && index >= 0` 的安全整数（拒绝 `1.5`、`-1`、`'0'` 字符串） |
| `'instance'` | `base`：种子局部 `Role`（嵌套对象），`index`：pattern 的 **0 基定义槽位序号** | `base` 递归规范化且 `base` 自身不得为 `'instance'`（连续多层阵列以从左到右嵌套 `{type:'instance', base:{type:'instance', ...}}` 规范表达，读语义统一为先内后外）；`index >= 0` 整数 |
| `'adjacent'` | `faces`：相邻面的**局部 `Role`** 列表（面角色本身不含 origin，与当前实体同 lineage 时共享 origin） | `faces.length >= 2`；每项都是合法 `Role`（通常 `named`/`indexed`）；规范化时按稳定比较键排序并去重，去重后不足 2 项报 `E_TOPO_ROLE_INVALID`。外层 `kind: 'edge'` 表示两面间的棱，`kind: 'vertex'` 表示三面交汇的角点 |
| `'fillet-face'` | `parent`：父边的完整 `TopoKey` 对象 | `parent` 是普通 `TopoKey` 且 `parent.kind === 'edge'`；递归规范化 `parent.role` |
| `'fillet-rim'` | `parent`：父边完整 `TopoKey`；`side`：边界侧 `'a' \| 'b' \| 'rim'` | `parent.kind === 'edge'`；`side` 严格为这三个字面量之一；递归规范化 `parent.role` |
| `'xsect'` | `faces`：布尔交线两侧邻面的完整 `TopoKey` 二元组 | 长度恰为 2，两个元素 `kind` 均为 `'face'`；规范化时按嵌套 `TopoKey` 稳定比较键排序，两面 key 相同（排序后结构完全相等）抛 `E_TOPO_ROLE_INVALID` |
| `'incident'` | `edges`：派生顶点关联的非 seam 边 `TopoKey` 列表 | 每项 `kind === 'edge'`；按稳定比较键排序去重后至少 2 条 |

**规范化 `normalizeRole(role: Role): Role`（唯一规范化入口，纯函数，不改入参）**：
1. 先验证 `role` 是 plain object（非字符串、非 null、非数组），按 `role.type` 穷尽 `switch` 校验字段类型（未知 `type`、字段缺失或类型错误一律抛 `E_TOPO_ROLE_INVALID`）。
2. 递归规范化嵌套 `Role` 和嵌套 `TopoKey.role`（嵌套 `TopoKey` 同时校验其 `kind` 合法、`origin` 为合法非空 origin 字符串），并按上面表格排序/去重数组。
3. **用固定字段书写顺序构造新对象字面量返回**（例如恒为 `{ type: 'indexed', base, index }`、`{ type: 'named', name }`、`{ type: 'xsect', faces }` 等固定属性顺序），保证结构等价的两个 `Role` 经 `JSON.stringify` 得到**逐字节相同**的字符串。
4. **嵌套深度上限 `MAX_ROLE_DEPTH = 64`**：递归遍历同时累计嵌套深度（`instance` 层与嵌套 `TopoKey.role` 层都计入），超过 64 层直接抛 `E_TOPO_ROLE_INVALID`，防止异常输入造成调用栈溢出。正常 dressup 链深（如 20 层）远在限值内。

**结构比较与内部索引键**：
- `sameRole(a: Role, b: Role): boolean`：先各自 `normalizeRole`（或由调用方保证已规范化），再做深结构比较（也可直接比对下述稳定键字符串，结果一致）。
- 内部函数 `roleIndexKey(role: Role): string`（**不导出为脚本 API，仅供内部 Map 索引与导出编码使用**）：对**已规范化**的 `Role` 对象执行 `JSON.stringify(role)`。之所以合法且安全：① `Role` 树里嵌套的是 `TopoKey`/`Role` **普通对象**，不是字符串，因此 `JSON.stringify` 只对整棵树编码一次，不存在“字符串里再嵌字符串”的多层转义膨胀，序列化长度随嵌套层数 **O(d) 线性**增长；② 字段顺序与数组顺序已被 `normalizeRole` 固定，输出完全确定。
- **JS `Map` 键与对象值的关系**：JS 原生 `Map` 以对象引用判等，两个内容相同但不同次创建的对象作 key 会查不到。因此 `TopoJournal` 的 Map 用 `roleIndexKey` 字符串做**内部私有哈希桶键**；**桶键只用来哈希定位条目，从不解析回对象**——每个 `TrackedEntity` 条目自身持有规范化后的 `role: Role` 对象（见 §4.4），查到什么对象就返回什么对象。

**`FeatureOrigin` 字符串规范（不变）**：`origin` 仍是字符串——变量谱系为 `'var:' + 变量名`（如 `'var:pad'`），显式 `originKey` 原样字符串；两类因 `'var:'` 前缀规则互斥（见 §4.2.1、§4.2.3）。

全仓**只存在这一个 `TopoRef` 定义**（`export type TopoRef = TopoKey`），`topology/naming/types.ts` 删除旧的四类联合定义，改为从 `../journal/types` 重导出该别名；禁止两个子路径各定义一套同名不同构的 `TopoRef`。

### 4.2.1 存储的 `origin` 字符串规范与两级优先级

`TopoKey.origin` 与账本索引里的 `origin` 只有两类字符串：

1. **变量谱系 origin**：`'var:' + 变量名`（如 `'var:pad'`）。`originKey` 禁止使用 `'var:'` 前缀，保证两者永不撞字符串。
2. **显式 `originKey`**：op 选项对象上的可选字段 `originKey?: string`（格式见 §4.2.3），**原样作为 `origin`**，不加前缀。

本 op 新产生角色的默认锚点 `opOrigin` 只按以下**两级**决定（无第三级 `stmt:` 路径）：

1. **当前 root 调用的显式 `originKey`**：该 op 自身 options/params 传了合法 `originKey` → 新生角色 `opOrigin = originKey`。
2. **语句根 `CallExpression` 的左值绑定名**：该 op 调用是单值声明/赋值语句右值的最外层调用（如 `const s = cad.fillet(b, ...)` 中的 `cad.fillet`），且该调用未指定 `originKey` → 新生角色 `opOrigin = 'var:s'`。同一变量的自引用派生写回（`pad = cad.fillet(pad, ...)`，以及裸 geom 写回 `cad.fillet(pad, ...)` / `pad.fillet({ ... })`）`opOrigin` 同样为 `'var:pad'`。
3. **以上皆无（匿名内层调用或无左值调用）**：没有可发放的 `opOrigin`。该 shape 作为中间值只保留当次几何句柄，其出生 journal 为空且标 `noTracking`（不产生任何 `var:` 或 `stmt:` 身份）；若它随后被喂入支持追踪的算子，其它有身份输入的存活 key 仍可正常传播，但依赖无 role 父实体的继承 key 和派生 role（如需嵌套父 `TopoKey` 的 `fillet-rim` / `xsect`）不伪造（详见 §4.4 规则 5）。

**继承角色与 `opOrigin` 的区别（消除“变换后 origin 是谁”歧义）**：`origin` 表达的是**拓扑谱系来源**，不是当前 JS 变量别名。`translate`/`rotate`/`scale` 等继承型算子默认保留输入的 `(origin, role)`（`role` 直接复用同一不可变 `Role` 对象引用），因此 `const b = cad.translate(a, ...)` 的普通继承面 origin 仍是源谱系（如 `'var:a'`）而非 `'var:b'`——这是刻意设计，使对移动前实体的持久引用在只做位置调整后继续有效。`cad.topo` 接收 Shape 变量时按 `kind` 与规范化 `Role` 反查该 Shape journal 的真实条目，自动返回真实继承 origin，不要求变量名等于继承 origin。若调用方显式给继承型 op 传了 `originKey`（如 `cad.translate(a, ..., { originKey: 'placement:2' })` 或 `cad.copy(a, { originKey: 'copy:2' })`），则视为要求**独立实例命名空间**：经 `rebaseJournalOrigin(journal, originKey)` 重定位该输出 journal 全部继承 key 的 `origin` 为 `originKey`；若条目的 `role` 树内嵌有携带旧 origin 的 `TopoKey` 节点，通过对象树递归函数 `mapRoleOrigin` 同步把这些嵌套 `origin` 映射为新 `originKey`（只改 origin 字段，不改 `role` 的其它结构）。

**典型对照示例**：

```js ignore-check
// Example A: inner box has a variable name -> both lineage origins are clean ('var:b' and 'var:s').
const b = cad.box(10, 20, 10)
const s = cad.fillet(b, { edges: [cad.topo('edge', b, { type: 'adjacent', faces: [{ type: 'named', name: 'bottom' }, { type: 'named', name: 'front' }] })] , radius: 2 })

// Example B: inline inner box WITHOUT originKey -> inner box is no-tracking; outer new rim has no persistent role because parent has no role.
const s2 = cad.fillet(cad.box(10, 20, 10), { edges: 'all', radius: 2 })

// Example C: inline inner box WITH explicit originKey -> inner box is tracked under 'base:body-1', outer new roles under 'var:s3'.
const s3 = cad.fillet(cad.box(10, 20, 10, { originKey: 'base:body-1' }), { edges: 'all', radius: 2 })
```

上面 Example C 的内层 `box` 因为带 `originKey: 'base:body-1'`，其出生 journal 以 `'base:body-1'` 为 origin 建账；外层 `fillet` 的继承面保留 `'base:body-1'`，新生圆角角色的外层 `opOrigin` 为 `'var:s3'`，其 `role` 树里的 `parent`（`TopoKey` 对象）记录的 `origin` 也是稳定的 `'base:body-1'`，不含行号也不含匿名标记。

### 4.2.2 把 `opOrigin` 传到 op 内部的机制（避开 JS 参数先求值陷阱）

`topoJournal` 在 `defineOp` 的 `brep` 实现内部生成时，需要拿到外层语句绑定的 `opOrigin`。不能直接在整个 RHS 外设一个普通上下文变量——JS 求值顺序是**先求值参数、再调用外层函数**：若给 `const s = cad.fillet(cad.box(...), ...)` 整体外层包一个“当前 origin = `var:s`”上下文，先执行的内层 `cad.box` 会抢先消费 `var:s`。

因此唯一指定机制为：**在 `DirectExecutor` 的 AST 调用重写边界（`ast-normalize` / `VmBackend` / `InterpBackend` 共用的调用点变换）只对语句右值根 `CallExpression`（含裸写回调用）注入一次性内部 origin 元数据**（经非字符串 symbol 键或独立内部参数槽传入 `defineOp` 包装层，在 `argKeys`/`schema` 参数校验前剥离，绝不进入用户可见 options 或持久 JSON），**嵌套在参数位置的 `CallExpression` 不注入**。这样内层 `box` 先执行时上下文里没有外层 origin，保持匿名；只有最外层 `fillet` 执行时读到一次性 origin 元数据。多输出解构语句的根调用携带按输出序号排列的绑定名映射（见 §4.2.4 约束 4）。`opOrigin` 消费后即刻清空，绝不泄漏给同一语句随后调用的其它 op。

### 4.2.3 `originKey` 格式、放置位置与唯一性

- **格式约束（单一校验函数 `assertValidOriginKey`，抛 `E_TOPO_ORIGIN_INVALID`）**：必须以 ASCII 字母 `[A-Za-z]` 开头；只允许字符集 `[A-Za-z0-9._:-]`；长度 ≤ 128；**必须包含至少一个命名空间冒号 `:`**（如 `'fcstd:Box001'`、`'hole:left'`、`'my:part-a'`）；不得以保留前缀 `'var:'` 或 `'stmt:'` 开头；不得包含 NUL 或控制字符。
  - 强制冒号的一个直接防呆作用：AI 若把变量名误加引号写成字符串 `'pad'`，因不含冒号会当场被判为非法 `originKey` 并报错，错误提示直接写“若要引用变量 pad，请去掉引号直接传 `pad`”。
  - 跨仓 FreeCAD 转换器约定：导出的 `origin` 字符串若用 FreeCAD 名生成显式键，使用 `'fcstd:' + base64urlNoPad(ObjectName)`（base64url 字符集 `A-Za-z0-9_-`、去 `=` padding，天然满足上述字符集；不要用会产生 `%` 的百分号编码，因 `%` 不在允许字符集内）。
- **放置位置必须与真实参数签名一致**：
  - 单 params 对象 op（`fillet(input, params)`、`chamfer(input, params)`、`draft`、`shell`、`extrude` 等）：`originKey` 是 **params 对象内的可选字段**（正确示例 `cad.fillet(s, { edges: [...], radius: 2, originKey: 'dress:fillet-1' })`）。**严禁**写成不存在的三参形式 `cad.fillet(s, edges, { radius, originKey })`。
  - 有尾部 options 的位置参数 op（如 `box(width, depth, height, options)`）：`originKey` 放进尾部 options，并同步加入 `schema` 与 `argKeys`（`box` 在 `primitives.ts:451-452` 有封闭 `argKeys` 白名单，漏加会触发 `E_ARGS_UNKNOWN_KEY`）。
  - 原本无 options 参数的 op（如 `clone(shape)`，`argNames: ['shape']`）：在 `api/surface/arg-spec.ts`（或对应参数规格源文件）补尾部可选 `options?: { originKey?: string }`，同步 `argNames`/`paramDims`/`argKeys` 后运行生成器更新 `api/generated/*` 与 `api.d.ts`，禁止手改生成文件。
- **同一运行内唯一性**：`originKey` 一旦发放给一个非匿名谱系，在同一运行内不得被另一条**无派生关系**的谱系占用。运行时维护本运行内 `originKey → birthJournalId` 占用表：同源派生重放（含后续 op 以同一 origin 作为新生角色命名空间）允许；两个无关 shape 传相同 `originKey` 时第二个直接抛 `E_TOPO_ORIGIN_REBIND`（message 指明重复 `originKey` 并提示换名），绝不静默合并两个不同几何实体。新一次脚本运行计数清空。显式 `originKey` 的结果**跳过**匿名无追踪规则和约束 1 的“变量名重绑定”检查，但仍须通过本项唯一性校验。

### 4.2.4 变量名作为 origin 的使用场合约束（与 `.faijs` 现有语法契约对齐）

变量名成为身份的前提是“一个名字只承载一条形状谱系”。约束在脚本静态检查（`check` 阶段，`lang` 层）与运行时双层强制。静态诊断优先级**不得抢占现有语法门禁码**：已因 `E_CONTROL_FLOW`（循环、HOF 命名空间回调）、`E_STATEMENT`（非 op 调用重赋值、非法解构）、`E_REFERENCE` 或 `E_VAR_REDECLARED` 被拒绝的代码，继续报原有诊断码，不改成 `E_ORIGIN_*`，以保证 `check-run-differential` 矩阵契约不变。

**判定术语**（静态纯规则表放在 `lang` 侧零依赖模块如 `lang/origin-rules.ts`，运行时派生/journal 判定放在 `topology/journal/origin-guard.ts`；静态模块**禁止 import** 运行时 `Shape`/`journal` 模块以免引入 `lang → topology` 分层倒置或循环依赖，两边只共享纯字符串常量表）：

- **形状绑定点**：① `let/const/var x = …`（解构每个标识符分别计）；② 语法已放行的 `x = <op 调用>`；③ 裸 geom 调用写回首参或接收者写回（`cad.fillet(pad, ...)` / `pad.fillet({...})`，绑定名为 `pad`）。RHS 保守判为形状值的条件：RHS 含已知几何 op 调用（通过符号表/`defineOp` 元数据识别，不靠肉眼猜 `cad.*` 名字，第三方注册 op 也可识别），或引用已知形状绑定标识符；纯数值/字符串/查询函数返回值不判为形状绑定点。注意 `cad.topo(...)` 返回的是 `TopoKey` 纯数据而非几何 `Shape`，不触发形状绑定点与 origin 发放。
- **重复执行**：同一绑定点 AST 节点序号在一次 `execute` 内第 2 次及以后被执行（当前语言主要可达场景为**被多次调用的用户函数内部**；`for` 循环当前已被 `E_CONTROL_FLOW` 拒绝，不为不存在的循环执行编造优先级规则）。运行时键为 `(scriptSourceId, 绑定点 AST 节点序号, 实际发放的 FeatureOrigin)`。新一次运行清空计数。
- **派生判定**：新值派生自旧值 ⇔ 新 Shape 的 `topoJournal` 输入/祖先谱系集合包含旧值的 birth journal 身份（纯运行时判定，不依赖 AST 猜测）。

| # | 约束 | 判定与错误行为 |
|---|---|---|
| 1 | **同名变量只能绑定一条形状谱系** | 对已绑定 `x` 的再次赋值/写回：新值必须派生自旧值（`pad = cad.fillet(pad, ...)` 满足）。**静态规则 S3**：右值 AST 是语法放行的 op 调用，但不引用同名变量 `x` 本身（直接引用或作为调用参数引用）→ `check` 报 `E_ORIGIN_STATIC_REBIND`（例：`a = cad.cylinder(...)` 覆盖原 `a`）。注意 `a = b`（右值不是 op 调用）由现有 `metadata-extractor.ts:3936` 先报 `E_STATEMENT`，本规则不抢占。静态放行的动态情形由运行时按“派生判定”复核，不派生则抛 `E_TOPO_ORIGIN_REBIND`，提示改用新变量名或显式不同 `originKey`。同一变量自引用连续派生属于同一谱系更新，不按约束 3 当作新实例惩罚。 |
| 2 | **同一词法命名空间内禁止同名多绑定点；跨函数同名在持久合流时防冲突** | **静态规则 S2**：同一词法作用域内出现第二个同名形状绑定点（且语言未先以 `E_VAR_REDECLARED` 拒绝），或同一脚本顶层命名空间内两个同名声明点均可产出持久 shape 时 → 报 `E_ORIGIN_MULTI_BIND`（带两处位置）。**跨函数/跨块的独立局部变量不一刀切禁名**（避免两个互不相干的 helper 各自写局部 `const b`、却根本不使用持久引用时，存量脚本被静态判死），但加上**运行时合流防线**：不同 birth 谱系若携带相同 `origin`（如两个函数各自的局部 `b` 都映射到 `'var:b'`）在同一个多输入 `topoJournal` 合流，且二者的 birth 祖先链互不包含 → 判定为“同名绑到无关谱系”，抛 `E_TOPO_ORIGIN_REBIND` 并提示改不同变量名或传不同 `originKey`（见 §4.4 规则 2）。 |
| 3 | **无显式独立 `originKey` 的重复实例化不重复发放同一身份** | 同一绑定点在一次运行内第 2 次执行、且本次调用没有每次不同的显式 `originKey` → 第二份起产出 Shape 标 `no-tracking`（不抛 rebind 错，也不污染第一份已发放的 `var:<name>`）。若本次调用传了不同的显式 `originKey`（如函数参数传入的 `'hole:left'`/`'hole:right'`）→ 按实际 `originKey` 正常发放身份，不受“AST 节点执行过”限制（判重键含实际 `origin`）。匿名无左值调用本身按 §4.2.1 恒 `no-tracking`。 |
| 4 | **多输出 op 仅在有角色支持时逐输出给身份；容器写入匿名不追踪** | 仅当多输出 op 在 `hasRoleSupport` 中对该 `kind` 支持时，`const { positive, negative } = cad.<multiOp>(...)` 的每个绑定名各自作为对应输出的新角色 origin `'var:<name>'`（未单独绑定的输出 no-tracking）。`splitByPlane` 的 `outputs` 为 `['positive','negative']`，但在其未接入 `hasRoleSupport` 前**默认 no-tracking**，即使解构写成 `const { positive, negative } = cad.splitByPlane(...)` 也不伪造持久角色（只有选择器/即时几何可用）。赋给对象属性、数组元素（`arr.push(cad.box())`）、忽略返回值的 shape 无左值变量名 → 若无 `originKey` 则 `no-tracking`。 |
| 5 | **变量重命名自动全改（用户拍板选 A）** | 宿主/UI 执行变量改名时必须同时完成两件事：① 调用 faijs 官方纯函数 `renameOriginInSource(source, oldName, newName)`（基于 acorn AST + 作用域分析重命名变量声明与引用标识符，**禁止正则全文替换**）改写 `.faijs` 源码——因为脚本里 `cad.topo(kind, pad, role)` 传的是变量标识符 `pad`（Shape 对象），源码里的 origin 参数随普通标识符重命名自动变成 `base`，无需字符串替换；② 对所有外部持久化的引用数据改写 `origin`：运行时 `TopoKey[]` 用 `renameOriginInRefs`，若持久化存的是外部 JSON `ExportedTopoKey[]`（`role` 为字符串），由导出/导入边界先 `importTopoKey` → `renameOriginInRefs` → `exportTopoKey`（或直接由提供同等语义的 `renameOriginInExportedRefs` 边界函数一次完成导入-改写-导出），内部统一走对象树上的 `mapRoleOrigin` 递归改写嵌套 `origin`，**禁止正则替换编码字符串**（见 §4.8）。faijs 不做运行期改名猜测。 |

旧 `StmtId`（`sN`）继续用于 `ExecutionAnchor`、`beforeStatement`/`afterStatement` hook 与调试断点，不改其字符串格式；**旧 `origin: 'sN'` 的持久引用不进入运行期解析**（匹配 `/^s\d+$/` 的旧 origin 字符串直接抛 `E_TOPO_ORIGIN_LEGACY`）。`TopoJournal` 内不维护 `StmtId ↔ FeatureOrigin` 运行期映射表。

旧四类 `TopoRef` 的收敛（配合用户第 5 项“不考虑兼容”拍板）：

- `TopoRef` 全仓唯一定义为运行时 `TopoKey`（`{ kind, origin, role: Role }`），`hint` 不再是持久引用字段；几何 `hint` 仅保留在命名行、内部几何快照和装配现场计算中（装配 `entities.ts` 本就可在解析出 handle 后调 `captureFaceHint`/`captureEdgeAxis` 现场计算）。
- 旧 `FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef` 在 `naming/types.ts` 改为 `kind` 窄化的类型别名（如 `type FaceTopoRef = TopoKey & { readonly kind: 'face' }`），供 TS 类型消费点迁移；所有构造旧 `hint` 字面量的内部点列入 §4.6 消费者改造清单同步清掉。
- 旧 `{ kind:'edge', faces:[A, B] }`、`{ kind:'vertex', faces }` 结构**不再进入运行期解析**，不设 `legacy-ref-adapter.ts`；`fillet`/`chamfer` 前置门禁明确拒绝并给出参数错误提示，外部存量数据只能经显式离线工具转换后重试。
- `DerivedFaceTopoRef`（`kind:'derived-face'`）从持久类型移除；需要“两面之间过渡面”的即时选择改为显式即时查询构造器（如 `cad.betweenFaces(...)` 返回 `Selection`），不伪装成跨重算稳定的持久 `TopoKey`。

### 4.3 原生边/顶点角色结构规范（唯一事实源 `role.ts`）

所有持久角色的**构造与规范化**集中在 `topology/journal/role.ts`（纯函数、无 I/O、不碰内核句柄），提供一组具名构造函数（如 `namedRole(name)`、`indexedRole(base, index)`、`instanceRole(base, index)`、`adjacentRole(faces)`、`xsectRole(faceA, faceB)`、`filletFaceRole(parent)`、`filletRimRole(parent, side)`、`incidentRole(edges)`）返回规范化 `Role`，供算子内部和 `cad.topo` 统一调用。**不在各算子里手拼任何角色字符串**。下表钉死每个算子族产出的 `Role` 结构，P1.2 直接固化为构造函数与测试，不再留待定名字：

| 算子族 | 面 `Role` 结构（`kind: 'face'`） | 原生边 `Role` 结构（`kind: 'edge'`） | 原生顶点 `Role` 结构（`kind: 'vertex'`） |
|---|---|---|---|
| 基础体 `box` | `{ type:'named', name }`，`name` 沿用现有 `assignRoles` 词表 `'top'`/`'bottom'`/`'front'`/`'back'`/`'left'`/`'right'`（`primitives.ts:461`） | `{ type:'adjacent', faces:[faceRoleA, faceRoleB] }`：`faces` 为相邻两面局部 `named` Role（规范化自动排序），12 条棱对应 12 个不同的无序面对，天然唯一，无 `'edge:'` 前缀 | `{ type:'adjacent', faces:[r1, r2, r3] }`：相邻三个面的局部 `named` Role（排序后），8 个角点与 8 个三面组一一对应 |
| 基础体 `cylinder` / `cone` | `{ type:'named', name }`，`name` 沿用 `'top'`、`'bottom'`、`'lateral'`（`primitives.ts:547,600`；`cone` 只写实际存在的面角色） | `{ type:'adjacent', faces:[{type:'named',name:'bottom'},{type:'named',name:'lateral'}] }`（底圆边）与 `top` 版（顶圆边）；圆锥底圆边同理；seam 边不赋持久边 role | 圆锥顶点固定 `{ type:'named', name:'apex' }`（仅当几何唯一可判时写入）；闭合圆周边若关联点集合不唯一则不赋单一顶点 role（宁缺不猜） |
| 直拉伸 `extrude` / `pad`（仅无基底切削的直拉伸；`pocket` 不在此行） | 顶底盖 `{ type:'named', name:'cap-bottom' }`、`{ type:'named', name:'cap-top' }`；壁面 `{ type:'indexed', base:'wall', index:i }` | `{ type:'indexed', base:'prof-bottom', index:i }`、`{ type:'indexed', base:'prof-top', index:i }`、`{ type:'indexed', base:'side-edge', index:i }`（`i` 为 0 基轮廓段/顶点序号） | `{ type:'indexed', base:'corner-bottom', index:i }`、`{ type:'indexed', base:'corner-top', index:i }` |
| `revolve` | 沿用现有 revolve 面角色分类，映射为 `named`（固定语义面名）或 `indexed`（`base` 为 `'rev-face'`，`index` 为母线段 0 基序号）——P1.2 按实测 revolve 面种类写常量映射与测试钉死 | 母线第 `i` 段两端点侧扫出圆边分别用 `{ type:'indexed', base:'rev-rim-start', index:i }` 与 `{ type:'indexed', base:'rev-rim-end', index:i }`（`base` 字符串只是类别名，外层 `kind` 已是 `'edge'`，不含 `'edge:'` 前缀） | `{ type:'indexed', base:'rev-corner-start', index:i }` / `{ type:'indexed', base:'rev-corner-end', index:i }` |
| 布尔 `union` / `subtract` / `intersect`（含 `fuse`/`cut`/`common` 兼容名） | 未改面经内核历史映射继承原 `(origin, role)`；`subtract` 中 tool 的存留壁面保留 tool 原 `(origin, role)` | 存活原边继承原 `(origin, role)`；新生交线边外层 `origin = opOrigin`（匿名无 `opOrigin` 时不赋持久 role），`role` 为 `{ type:'xsect', faces:[faceKeyA, faceKeyB] }`（`faceKeyA`/`faceKeyB` 为两邻面的完整 `TopoKey` 对象，自带各自 origin 与 `role`；规范化自动排序）。任一邻面在结果中无 role 时该边不赋 role。同一对面组合产生多条交线时归为同一 key 的 `split`，单值解析默认报 `E_TOPO_AMBIGUOUS`，显式 `expandSplit` 才展开 | `{ type:'incident', edges:[edgeKey1, edgeKey2, ...] }`（取顶点处非 seam 关联边的完整 `TopoKey` 列表，规范化排序去重且 ≥2 条；若同一角色集合对应多个顶点则不赋单一 role） |
| 阵列 `pattern` | `{ type:'instance', base: baseRole, index: instIndex }`（**实例 0 也是 `index: 0` 的 `instance` 节点**，所有实例统一；外层 `origin` 为本 pattern 的 `opOrigin`） | `{ type:'instance', base: seedEdgeRole, index: instIndex }`。`instIndex` 为 **pattern 定义中的 0 基实例槽位序号**，不是内核结果数组枚举下标（改间距/角度不改变槽位下标；减少实例数使靠后槽位消失时旧引用报 `E_TOPO_NOT_FOUND`） | 同边规则：`{ type:'instance', base: seedVertexRole, index: instIndex }` |
| `fillet` / `chamfer` | 未改面继承原 `(origin, role)`；新圆角/倒角面 `role = { type:'fillet-face', parent: parentEdgeTopoKey }`（仅当结果面唯一来自一条父边；相切多边合并成一个过渡面时不赋单一 role，记无角色；外层 `origin = opOrigin`） | 未改且存活的原边继承原 `(origin, role)`；被消耗的原边记入 `removed` 墓碑；新圆角边界边外层 `origin = opOrigin`（无 `opOrigin` 则不赋持久 role），`role = { type:'fillet-rim', parent: parentEdgeTopoKey, side }`。**`side` 精确定义**：比较 `roleIndexKey`（两邻面规范化 `TopoKey` 的稳定序列化串）字典序，较小编码那一侧邻接的新边界棱为 `'a'`，较大一侧为 `'b'`；仅当两张原邻面都存活、都有 role 可区分且两侧各自只对应一条边界棱时分配 `'a'`/`'b'`，否则用 `side: 'rim'`（多条边归同一 key 的 `split`）。**父边本身无 role 时不给新边界棱构造 `fillet-rim`，该新边不赋持久 role。** | 用 `incident` 引用可区分的新边/保留边 `TopoKey`；无法唯一对应则不赋单一 role |
| 变换/单副本 `translate` / `rotate` / `scale` / `alignTo` / `locate` / `place` / `applyMatrix` / `copy` / `clone` / `mirror` | **未传 `originKey`**：继承原 `(origin, role)`（`role` 对象直接复用，`origin` 保持源谱系）。**显式传入 `originKey`**：调用 `rebaseJournalOrigin` 将全部继承 key 的 `origin` 重定位为该 `originKey`，并用 `mapRoleOrigin` 同步改写嵌套 `role` 树里的 `origin`。`copy`/`clone`/`mirror` 单副本输出返回的是一个独立 `Shape`（源靠 `keep` 保留，不在结果内部），**不在角色里自动加 `instance` 包装** | 同面规则（继承保原边 `Role`；传 `originKey` 时整体重定位 origin）。非等比 `scale`、`applyMatrix` 等无权威历史且未通过 1:1 保序实证的路径仍按 §4.4 规则 5 `no-tracking`，不盲目透传 | 同面规则 |
| 未接入算子（`pocket`、`boss`、`shell` 未接入前、`splitByPlane`、`heal`、`simplify`、`unifySameDomain`、`sew`、`thicken`、`draft` 未接入前、`offset`、`sweep`、`loft`、`fai_*` 中未列入支持表者、`complexExtrude`、`twistExtrude`、`roof` 等） | **未在 §4.5 `hasRoleSupport` 落地前默认 no-tracking**（输出空活表 + `noTracking: true`，绝不透传父 journal）。现状已有 face 级传播的 `shell`（`face-evolution.ts:438-660`）、`fai_drill`（`fai_drill.ts:507-572`）按 §4.5 首批接入清单改成 journal 传播后再标支持，未接入批次前诚实标不支持 | 同左 | 同左 |

关键细则：

- **初始出生建账（`createBirthJournal`）与派生传播（`propagateJournal`）分离**：基础体（`box`/`cylinder`/`cone`）与直拉伸（`extrude`/`pad`）没有上游实体 journal 或没有 `*WithHistory`，它们的初始角色由各自 op 的**构造期映射函数**直接构造上表的 `Role` 对象并写入输出 journal，**不走 §4.4 的输入序号历史解码，也不依赖跨 op hash 匹配**。`pocket` 是对既有基底做切削的特征，不套用直拉伸出生角色，未补齐历史映射前归“未接入算子”行。`pattern` 要进入支持表，必须在 op 实现内部提供“实例槽位 i × 种子子形状 → 输出 ordinal”的确定性实例映射（例如按实例逐个建立变换/复制对应关系并用不对称多实例 OCCT 测试钉住）；做不到精确逐实例 ordinal 映射的 pattern 路径 `hasRoleSupport` 保持 `false`，不拿 hash 猜实例。
- **多步 dressup 链天然是 `Role` 嵌套树，无编码膨胀**：第 1 个 `fillet` 新生棱的角色是 `{ type:'fillet-rim', parent: 父边TopoKey, side:'a' }`，其中 `parent` 是一个普通 `TopoKey` 对象；第 2 个 `fillet` 引用它时，只需把第 1 步得到的 `parentEdge` `TopoKey` 对象作为新的 `parent` 嵌套进 `{ type:'fillet-rim', parent: prevRimKey, side:'a' }`——新 key 的 `origin` 是该 dressup 的 `opOrigin`，内部 `parent.origin` 保持上游谱系 origin。由于嵌套的是**对象而非已序列化字符串**，整棵 `role` 树内存开销与导出 JSON 长度都是 **O(链深) 线性**，不存在 `%25` 二次转义或字符串嵌套爆炸。
- **禁止**按“本轮生成面/边数组下标”构造角色（旧 `gen:fillet:<index>` 之类 `generated` 角色只可用于旧单次快照统计，不可作为持久 `Role`）。
- **seam 边规则**：seam 边本身不进入 fillet/chamfer 默认候选（与现有 `isSeamEdge` 一致），也不因闭合轮廓只有一个几何顶点而误判非 seam 闭合圆边为退化边（如圆柱顶圆边有 `top` 与 `lateral` 两个不同邻面，`adjacent` 角色正常成立）。
- **继承 `Role` 共享不可变对象**：因为 `Role` 视为不可变值，继承型 op 直接复用上游条目的 `role` 对象引用即可（不拷贝也可），只有 `rebaseJournalOrigin` 或 `mapRoleOrigin` 改写 `origin` 时才按需重建含 `TopoKey` 节点的祖先路径（结构共享，copy-on-write）。

### 4.4 唯一账本 `TopoJournal`（结构、传播与内存）

```ts ignore-check
// Design sketch: single immutable journal attached to each Shape slot.
import type { FeatureOrigin, Role, TopoKeyKind } from './types'
import type { ShapeEvolution } from '../evolution-types'

/** Tracked live entity set for one (origin, role) identity; 0-based ordinals in this shape's subshape enumeration. */
export interface TrackedEntity {
  /** Canonical structured role object of this entry (never a string; never re-parsed from map keys). */
  readonly role: Role
  readonly ordinals: readonly number[]
  readonly state: 'alive' | 'split'
  /** Optional cross-check fingerprints from subShapeHashes; never part of identity. */
  readonly hashes?: readonly number[]
}

/** Single-chain immutable overlay over a materialized parent/base journal. */
export interface TopoJournal {
  readonly parent?: TopoJournal
  readonly faceDeltas: ReadonlyMap<string, TrackedEntity>
  readonly edgeDeltas: ReadonlyMap<string, TrackedEntity>
  readonly vertexDeltas: ReadonlyMap<string, TrackedEntity>
  /** Tombstones deleted in this layer, keyed by internal bucket key `${origin}\0${roleIndexKey(role)}` (kind given by table). */
  readonly removed: ReadonlySet<string>
  /** Most-recent op snapshot for cad.evolution; read ONLY from root's own field, never inherited via parent. */
  readonly lastOp?: ShapeEvolution
  /** True when no persistent identity is usable on this shape (unsupported op, anonymous birth, or empty tracked result). */
  readonly noTracking?: boolean
}

/** Internal lookup result (not exported to script namespace). */
export type JournalLookupResult =
  | { readonly status: 'found'; readonly entity: TrackedEntity }
  | { readonly status: 'deleted' }
  | { readonly status: 'missing' }
```

内部 Map 桶键为 `${origin}\0${roleIndexKey(role)}`（`origin` 与规范化 `Role` 均禁止 NUL 字符，且 `roleIndexKey` 输出是 JSON 文本不会含裸控制符分隔问题），按 `kind` 分三张表因此 `kind` 不进桶键。删除状态**只用 `removed` 墓碑集合表达**，不再同时维护 `state='consumed'` 双轨，避免两处不同步。

内部纯查询接口（均接收结构化 `role: Role`，函数入口先做 `normalizeRole`）：

- `lookupJournal(journal, kind, origin, role: Role): JournalLookupResult`：按桶键逐层查找，返回 `'found'`（含持有 `Role` 对象的 `TrackedEntity`）/ `'deleted'`（命中墓碑）/ `'missing'`。
- `findByRole(journal, kind, role: Role): TrackedEntity[]`（或返回带 origin 的匹配项数组 `{ origin: FeatureOrigin; entity: TrackedEntity }[]`）：在同一 `kind` 的有效账本视图中，找出所有**规范化 `role` 与目标 `role` 结构相等**的活条目（供 `cad.topo` 第二参传 Shape 时按角色定位并检测多 origin 歧义）。实现上用内部桶键中的 role 部分前缀或按 `roleIndexKey` 建二级索引加速，不在热路径扫描无关 origin；同样遵守 delta 遮蔽与墓碑阻断规则。

传播与查找规则（`propagateJournal` 与 `createBirthJournal` 是唯一写入入口）：

1. **随 Shape 值直传，不做变量名反查**：`cad.fillet(input, ...)` 直接读 `input` slot 的 `topoJournal`，经本算子历史映射或构造映射计算输出 journal。废弃 `LineageGraph` 里按 `PartName` 查“第一个消费者”的路径；同一个输入 Shape 被两条支路分别消费、或变量被重赋值后旧引用再被使用，各自得到的输出 journal 相互独立、互不污染。
2. **多输入显式物化合并 + 同源/异源判别**：多输入 op（`union`/`subtract`/`intersect`）不支持多个并列 `parent` 链——先把每个输入 journal 的**有效全量视图**（沿各自 parent 链解析完的活 key 表与墓碑集）物化成一张合并基础三表作为输出的唯一 `parent`，再叠加本 op 的 delta。合并时按 `(inputIndex, ordinal)` 与来源 birth 谱系判别：
   - **同一 `(origin, role)` 来自同一 birth 谱系的不同实例/快照**（如 `union(a, translate(a))`，因变换默认保 origin 且 `sameRole` 为真）：合并该 key 映射到的结果 ordinal 并去重——恰 1 个记 `alive`，≥2 个记 `split`，0 个记入 `removed`。**这是诚实的 1→N 分裂：单值解析默认抛 `E_TOPO_AMBIGUOUS`，绝不静默挑第 0 个输入的边，也不声称“`union(a, translate(a))` 不撞 key”。** 需要两个实例各自独立寻址时，用 `pattern` 的 `instance` 角色，或给副本/变换显式传不同 `originKey` 重定位命名空间。
   - **同一 `origin` 来自互不相关的 birth 谱系**（如两个不同函数各自局部变量 `b` 都映射成 `'var:b'`，且两个输入 journal 的祖先 birth 标识不同；或绕过静态检查的重复 `originKey`）：视为“同名绑到无关谱系”，**直接抛 `E_TOPO_ORIGIN_REBIND`**，不把无关几何合并进同一 key。实现上在运行时 birth journal 上附进程内不可变 `birthId`（Symbol 槽元数据，不序列化），沿派生输入集传递用于本判别。
3. **按 `(inputIndex, inOrdinal)` 作用域与固定优先级映射**：对每个输入 `inputIndex`、上游每个 `(origin, role)` 的每个输入序号 `inOrdinal`（0 基），按下列固定优先级求其同 kind 的输出序号集合（历史条目里的 `input` 字段必须先匹配当前 `inputIndex`，严禁跨输入按裸序号套用）：
   1. `(inputIndex, inOrdinal)` ∈ `deleted` 集合 → 0 个输出（记入当前层 `removed` 墓碑）；
   2. `(inputIndex, inOrdinal)` ∈ `modified` 映射 → 其 targets 中**目标 kind 相同**的 `position` 集合（注意 `position` 是内核编码里的结果 position，必须与当前 `getSubShapes` 枚举序在 P1.1/P1.3 实证同序后才直接当下标用；若实证不同序，在解码层统一映射为 `getSubShapes` 0 基 ordinal）；
   3. **以上皆无 → unchanged 判定（仅在跨 op hash 语义有效时启用）**：OCCT 上取输入第 `inOrdinal` 个子形状 hash（`kernel.subShapeHashes(inputHandle, kind, BREP_HASH_BOUND)`，已支持 face/edge/vertex），在结果同 kind hash 表中找相等项：恰 1 个 → 该 position；多个 → 全部 position（汇总后若为 N≥2 个不同 position 记 `split`）；0 个 → 记入 `removed` 墓碑（不 `?? [old]` 透传）。**smlib 等 `ordinalHash` 跨 op 必变或集合差历史的内核/通道严禁走这一步 hash 匹配**；多输入合并时还要校验匹配到的结果 hash 没有被另一输入的同 hash 项混占（如两输入含全等且同位置的面导致一 hash 对多 position，按多 position 记 `split` 而非猜测归属）。`generatedIndexed` 只用于识别新生实体，不用于映射旧实体。
   汇总输出数：1 个 → `alive`（保留原 `(origin, role)`，`role` 复用原 `Role` 对象）；N≥2 个 → `split`（记录全部 ordinal，单值解析默认抛 `E_TOPO_AMBIGUOUS`）；0 个 → 写本层 `removed` 墓碑（不写入活 delta map）。若任一方拿不到所需 hash 表（长度与 `getSubShapes` 数量不一致也视为不可用）→ 该 unchanged 通道不可用，按规则 5 处理，绝不猜序号。
4. **严格按目标 kind 过滤索引历史、解码失败不伪造墓碑**：解码 `*Indexed` 复用 `brep/subshape-evolution.ts` 抽出的共享纯解码器，**严格按目标 kind（face=4、edge=6、vertex=7）过滤** target（source 侧同理核对源 kind），并按 `inputIndex` 分桶。解码数组截断、count 越界、kind 非法等**解码失败**与“某实体被删除”是两回事——解码失败必须返回“本通道历史不可用”并令本次传播进入 `noTracking`（或该 kind 通道不产持久 key），**严禁把解码异常当成 deleted 写入墓碑，也严禁像 `face-evolution.ts:683` 那样 `catch` 后静默当作不变存活**。
5. **算子级不支持 vs 输入局部缺身份（区分对待，避免一处匿名拖死全表）**：
   - **算子级 no-tracking**：凡不在 §4.5 `hasRoleSupport` 支持范围内、或该 op 必需的传播映射未实现的 op，输出空活三表 + 空 `removed` + `noTracking: true`，不透传父 journal、不写假墓碑。其上的持久引用一律抛 `E_TOPO_NO_ROLE_TABLE`（message 标 `no-tracking`），几何选择器 `Selection`/选择器字符串照常可用。
   - **输入局部缺身份**：当 op 本身支持传播（如 `union`/`fillet`），但某个输入是匿名 `noTracking` 或某些父边无 role 时，**不清空其它有身份输入的存活映射**。能从有 role 输入精确映射的 key 正常写入；无 role 输入贡献的继承实体不在 journal 中出现（自然无持久 key）；依赖无 role 父实体构造嵌套 `parent` 的派生新角色（如无父边 `TopoKey` 可填的 `fillet-rim`、邻面无 role 的 `xsect`）不构造该角色（不伪造空 origin 的 `TopoKey` 塞进 `Role`）。当输出最终没有任何可用持久 key 时将 `noTracking` 置 `true`（便于 `cad.topo` 与解析器给出明确的未追踪诊断）。
6. **L2/L3 与导入入口默认空追踪**：`import_brep` / `import_step` / `cad.load` 导入实体 / `fromMesh` 等直接给初始空 journal + `noTracking: true`（`lastOp` 不伪造历史快照），其上持久引用报 `E_TOPO_NO_ROLE_TABLE`（message 标 `no-tracking`）；后续对这些实体执行支持追踪的建模 op 时，新生成且带 `opOrigin` 的角色可以正常发放持久身份，继承自导入体的角色仍无 role。
7. **只存当前快照 0 基 ordinal，不存历史句柄**：`TrackedEntity.ordinals` 是当前 shape `getSubShapes(handle, kind)` 的 0 基下标；解析时在当前 shape 上按序号取句柄并做 `isSame` 归属与边界校验。旧 `BrepHandle` 不进 journal，旧 BREP 随旧 Shape GC 释放。`hashes` 仅作交叉校验，不作身份。
8. **进程内边界与可序列化出口**：`topoJournal` 挂在 Shape 的进程内槽（Symbol 或模块内 WeakMap，按仓内现有 slot 访问器模式落地）上，不进 `postMessage`/`structuredClone`。`resolveTopoKey`、`cad.topo`（Shape 分支）与视图桥必须在持有 Shape 的 runtime/worker 侧执行。跨 worker 传递纯数据用 **`structuredClone` 直接传运行时 `TopoKey`（`role` 为 `Role` 对象树）**，对象结构原生克隆、无需字符串序列化；只有写入 JSON 文件或跨语言外部交换（格式 A）时才用导出边界把 `role` 序列化为字符串（§4.7、§4.8）。`noTracking` 不序列化成持久身份；命名行未追踪时 `topoKey` 为 `null`。
9. **overlay 查找顺序与 compact 墓碑保留**：沿 `parent` 链逐层查找同一 `(kind, origin, role)` 时，每一层的固定顺序为：① 查本层活 delta map，命中即返回（遮蔽祖先一切记录）；② 查本层 `removed`，命中即返回 `'deleted'` 并**终止向 parent 查找**（防止穿透墓碑读到祖先活实体）；③ 都未命中才递归 `parent`。同层写入活 key 时同步从本层 `removed` 删掉该 key（允许同源角色在后续重建）。`compactJournal` 把多层的有效活 key 与有效墓碑合并成单个无 `parent` 的扁平 journal——**墓碑集合必须保留未复活的删除记录**，不能因为 compact 丢掉墓碑而让旧引用重新穿透；同时 `compact` 只合并根自有 `lastOp`（不继承祖先旧 `lastOp`）。链深超过阈值（如 16 层）或每 N 次写操作自动 compact，保证读复杂度有界；delta 内 `role` 对象引用与 ordinal 数组不可变复用。性能基准放 `packages/core/bench/topology-journal.bench.ts`（用 `npm run bench -w @faicad/faijs` 显式运行，不进默认测试集），覆盖 1→20 级 dressup 链的写入、compact 一致性与查询曲线，并断言 20 层嵌套 `Role` 树的导出字符串长度随链深呈 O(d) 线性增长。

### 4.5 核心算子接入顺序与 `hasRoleSupport` 支持表

算子角色支持表常量定义在 `topology/journal/support-table.ts`（由 `role.ts` 辅助校验），函数签名为 **`hasRoleSupport(opKind: string, kind: TopoKeyKind, role: Role, engineId: 'occt' | 'smlib' | 'brepkit'): boolean`**——直接传入一个具体的结构化 `Role` 查询“这个角色在本引擎的该算子上是否属于可持久支持面”，**不再用字符串 glob 通配符**。支持表内部按 `(opKind, engineId, kind)` 登记允许的规则项（每条规则限定 `role.type`，以及可选的 `named.name` 或 `indexed.base` 允许集合、`instance.base` 递归条件），匹配前对入参 `role` 做 `normalizeRole`：

- `occt`：首批清单内且经 OCCT 测试钉住的角色规则必须为 `true`（含 `createBirthJournal` 直接建账的基础体/直拉伸角色，它们不依赖 `*WithHistory` 存在）。例如 `box` 面 `named` 规则只放行 `name` 属于六个面名词表的角色；`extrude` 壁面 `indexed` 规则只放行 `base === 'wall'` 的角色。
- `smlib`：默认 `false`；仅当该通道有真实非集合差映射或确定构造映射、且有用例在 smlib 实测通过才标 `true`；`hasAuthoritativeHistory` 为 `false` 的集合差布尔跨 op 通道不得标 `true`。
- `brepkit`：恒 `false`。
- 只有命中该表且满足上述引擎条件的角色才对外声明可持久引用；`hasRoleSupport` 只是能力声明，真正的角色写入仍必须满足 §4.4 的历史可用性要求，禁止能力表写了 `true` 就在运行时伪造映射。

首批必达算子：

- **基础体出生角色**：`box` / `cylinder` / `cone` 按 §4.3 角色表写 `createBirthJournal`（face/edge/vertex 三类都建，seam 边除外）。
- **草图轮廓到直拉伸对齐**：`sketchOnPlane` / `createSketch` 的轮廓段序号到 `extrude`/`pad` 的 `indexed(base:'wall')`、`indexed(base:'side-edge')`、`indexed(base:'prof-top')`、`indexed(base:'prof-bottom')` 对齐。必须明确轮廓段遍历顺序（外环在前、内环按草图轮廓数组确定性顺序在后，每环内沿 wire 遍历序），用带内孔与不对称多段轮廓的 OCCT 测试验证 `index` 与 `wall` 角色序号对齐；L0 `profile` 轮廓 fallback 若无法保证同一映射，该路径的 `indexed` 拉伸角色 `hasRoleSupport` 标 `false`（不强行建账）。
- **直拉伸与旋转体出生角色**：`extrude`/`pad`（仅无基底直拉伸）与 `revolve` 的初始角色（`revolve` 若无 `*WithHistory` 也走构造期轮廓扫掠映射建初始角色，P2.2 用例验证后才进表）。
- **变换/复制与阵列**：`translate`/`rotate`/`scale`（等比且有 `scaleWithHistory`）/`alignTo`/`locate`/`place`（底层可归约为权威刚体历史或已实证 1:1 保序）与 `copy`/`clone`/`mirror` 按 §4.3 继承或 `originKey` 重定位规则；`pattern` 仅在拿到精确逐实例 ordinal 映射后按 `instance` 角色进表；非等比 `scale`/`applyMatrix` 无权威历史且未实证保序前 `hasRoleSupport` 为 `false`。
- **布尔 `union`/`subtract`/`intersect`（含 `fuse`/`cut`/`common` 兼容名）**：保留边继承与 `xsect` 交线角色（OCCT 经 L1 4 项历史原语；smlib 因集合差非权威历史默认 `false`）。
- **`fillet`/`chamfer`（OCCT 路径）**：未动边继承、被耗边墓碑、新生圆角面/棱的 `fillet-face` / `fillet-rim` 派生角色、同一条链上第 2 个 dressup 引用第 1 个 dressup 新生棱（`chamferWithHistory` 经 `brep/occt-history.ts` 单一入口取用）。
- **不回归清单（现状已有 face 级 `roleTable` 传播，必须在迁移批次内改成 journal 传播后才算完成）**：
  - `shell`（open / closed / outward 三条路径，`face-evolution.ts:438-660`，历史经 `occt-history.ts` 调 `shellWithHistory`）
  - `fai_drill` / 孔特征（`fai_drill.ts:507-572`）
  - `union` / `subtract` / `intersect`（`face-evolution.ts:650-770`）
  - `fillet` / `chamfer`（`face-evolution.ts:1170-1332`）
  - `translate` / `scale` / `rotate` / `mirror`（`face-evolution.ts:272-390`）

### 4.6 统一解析器、`cad.topo` 构造器与 `fillet`/`chamfer` 输入收敛

#### 4.6.1 唯一持久解析入口 `resolveTopoKey`（抛错契约，TS 重载）

`resolveTopoKey` 定义于 `topology/journal/resolve-topo-key.ts`，为同步函数，处理**运行时 `TopoKey`**（`role` 为 `Role` 对象），签名用 TS overload 明确单值/展开返回类型，失败一律抛 `TopoRefError`：

```ts ignore-check
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { Shape } from '../../shape/types'
import type { TopoKey, TopoJournal } from './types'

export interface ResolveTopoContext {
  readonly shape: Shape
  readonly journal?: TopoJournal
  readonly kernel: BrepEngineApi
}

export function resolveTopoKey(ref: TopoKey, ctx: ResolveTopoContext & { readonly expandSplit?: false }): BrepHandle
export function resolveTopoKey(ref: TopoKey, ctx: ResolveTopoContext & { readonly expandSplit: true }): BrepHandle[]
```

固定执行顺序：

1. **结构与角色规范化校验（穷尽分发）**：`kind` 只允许 `'face' | 'edge' | 'vertex'`，其余一律抛 `E_TOPO_UNKNOWN_KIND`（`resolver.ts` 同步改穷尽 `switch` + `default` 抛 `E_TOPO_UNKNOWN_KIND`，修掉未知 kind 落入 derived 的问题）。`origin` 必须是合法非空字符串；匹配 `/^s\d+$/` 的旧行号 origin 直接抛 `E_TOPO_ORIGIN_LEGACY`（提示走离线迁移），其它空串/非法字符抛 `E_TOPO_ORIGIN_INVALID`。`role` 直接调 `normalizeRole` 做结构校验并得规范 `Role`——若收到的是字符串 `role`（例如有人把未转换的外部 JSON A 直接传给 `resolveTopoKey`）或其它非法结构，抛 `E_TOPO_ROLE_INVALID`，错误提示明确“运行时 `TopoKey.role` 必须是结构化 `Role` 对象；外部 JSON `role` 字符串请先经 `importTopoKey` 转换”。
2. **精确查账本（区分未追踪、未找到、已删除）**：`ctx.journal` 缺失或 `ctx.journal.noTracking === true` → 抛 `E_TOPO_NO_ROLE_TABLE`（message 固定含 `no-tracking`）。用 `lookupJournal` 以 `(kind, origin, normalizedRole)` 查账：结果为 `'missing'` → 抛 `E_TOPO_NOT_FOUND`；结果为 `'deleted'` → 抛 `E_TOPO_DELETED`。若条目状态为 `split`（或有效 ordinal 数 >1）且 `expandSplit !== true` → 抛 `E_TOPO_AMBIGUOUS`。
3. **按序号取当前 shape 句柄并做归属校验**：按有效 0 基 `ordinals` 在当前 shape 的同 kind 子形状枚举（`kernel.getSubShapes(currentBrepHandle, kind)`）中取句柄，先查下标越界（越界视为账本/快照不一致，抛 `E_TOPO_NOT_FOUND` 并在 message 注明 ordinal 越界，不取邻近项），再用 `kernel.isSame` 核对该句柄确实属于当前 shape 枚举集合。`expandSplit: true` 时返回去重后的全部句柄数组（`split` 才展开；`deleted`/`missing`/`noTracking` 仍按上面抛错，绝不因 `expandSplit` 放宽）。

外部交换 JSON（格式 A，`ExportedTopoKey`，其中 `role: string`）进入解析器的**唯一桥接函数**是公开纯函数 `importTopoKey(exported: ExportedTopoKey): TopoKey`（内部校验 `kind`/`origin` 并调 `decodeRole(exported.role)` 还原 `Role` 对象）。建模 op 的输入归一化（如 `resolveEdgeInputsToHandles`）在入口接受 `TopoKey | ExportedTopoKey`：遇到 `role` 为字符串的对象先调一次 `importTopoKey` 变成运行时 `TopoKey`，再进 `resolveTopoKey`——因此外部 A 数据可以直接喂给 `fillet`，而运行时内部 `resolveTopoKey` 与账本永远只见结构化 `Role`。

`resolve-topo-key.ts` 与 `resolver.ts` 的持久解析路径内**不出现任何 `scoreCandidate`、`outcomeOf`、`hint` 打分或 `geometric-fallback`**。旧打分函数如需保留，只允许服务于显式几何选择器内部，且文件/模块边界与持久解析器隔离，配静态 import 守卫测试防回流。`TopoRefError`（`naming/types.ts`）的 `refKind` 类型随 `TopoRef = TopoKey` 更新为 `'face' | 'edge' | 'vertex'`（若其 `ref` 字段引用 `TopoRef`，自动变为新运行时 `TopoKey`）。

#### 4.6.2 脚本标准构造器 `cad.topo(kind, origin, role)`（用户拍板选 B + 运行时 role 结构化）

`topo` 是纯同步函数（普通查询/构造函数，**不是** `defineOp` 几何算子，与 `faceRef`/`edgeRef` 同性质），既经 `@faicad/faijs/topology/journal` 导出，也挂到 `cad` 命名空间（`api-namespace.ts`），并按 `faceRef` 的注册路径同步进脚本符号表/生成面（跑生成器，保证 `check()`、`VmBackend`、`InterpBackend` 都认 `cad.topo`）。

```ts ignore-check
import type { Shape } from '../../shape/types'
import type { Role, TopoKey, TopoKeyKind } from './types'

export declare function topo(kind: TopoKeyKind, origin: Shape | string, role: Role): TopoKey
```

`cad.topo` 的固定语义（返回运行时 `TopoKey` 普通对象 `{ kind, origin, role }`，其中 `role` 是规范化后的 `Role` 对象树，无 class 原型）：

1. **公共参数校验（`kind` 与 `role`）**：
   - `kind` 非 `'face'|'edge'|'vertex'` 抛 `E_TOPO_UNKNOWN_KIND`。
   - `role` 必须是 `Role` 结构化对象：直接调 `normalizeRole(role)` 校验字段与嵌套约束并返回规范 `Role`（非法字段如 `index: -1`、未知 `type`、`parent.kind` 不对、嵌套过深等抛 `E_TOPO_ROLE_INVALID`）。**若传入字符串 `role`（如 `'top'` 或 `'wall:0'`），同样抛 `E_TOPO_ROLE_INVALID`**，错误提示“`role` 在运行时必须为结构化对象，例如 `{ type: 'named', name: 'top' }`；只有导出 JSON 时才使用字符串 role”——不在 `cad.topo` 里替调用方解析字符串角色，从入口杜绝字符串角色混入运行时。
   - **校验 `Role` 与 `kind` 的一致性防呆**：对不允许跨 kind 混用的角色类型做静态结构约束检查——例如 `fillet-face`、`fillet-rim`、`xsect` 的局部角色只允许用于特定 `kind`（`fillet-rim`、`xsect` 用于 `kind: 'edge'`；`fillet-face` 用于 `kind: 'face'`；若传 `cad.topo('vertex', b, { type: 'fillet-rim', ... })` 当场抛 `E_TOPO_ROLE_INVALID`），而 `named`、`indexed`、`adjacent`、`instance` 这类通用角色允许跨 `kind`（含义由外层 `kind` 决定），具体兼容矩阵在 `role.ts` 一张小表里写死并配测试。
2. **`origin` 为 Shape（脚本里写变量标识符 `pad`，即 JSDoc 标准示例）**：`cad.topo` 在进程内直接读该 Shape 的 `topoJournal`：
   - journal 缺失或 `noTracking` → 抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`，并明确提示“匿名 shape 无持久身份，请先赋给变量名或传 `originKey`”）。
   - 用 `findByRole(journal, kind, canonicalRole)` 在该 Shape 的有效账本里按 `kind` 与规范化 `Role` 查匹配项（遵守 delta 遮蔽墓碑规则）：
     - **0 个匹配** → 抛 `E_TOPO_NOT_FOUND`，并在 message 中列出该 Shape 当前 journal 里同 `kind` **真实存在的前若干个角色结构摘要**（如最多前 20 条的 `encodeRole(entry.role)` 文本或可读简述，仅作诊断展示，绝不自动挑选执行，代码内部比对仍用 `sameRole`）。
     - **恰好 1 个 distinct `(origin, role)` key 匹配** → 返回 `{ kind, origin: matched.origin, role: entry.role }`（`origin` 直接取账本真实记录，`role` 复用账本中的规范 `Role` 对象，无论是变量 origin `'var:pad'`、继承 origin 还是显式 `originKey` 都准确无误）。
     - **多于 1 个 distinct origin 拥有结构相同的 `role`**（如 `u = union(a, b)` 后两个来源各有 `indexed('wall', 0)`）→ 抛 `E_TOPO_AMBIGUOUS`，message 列出候选 origin 并提示“直接传具体源变量（如 `a` 或 `b`）作第二参数，或传显式 `originKey` 字符串消歧”。
   - 若调用方传的不是左值变量而是一个内联表达式 Shape（如 `cad.topo('edge', cad.box(1,1,1), role)`）：同样走上述 journal 检查——该匿名 Shape `noTracking`，自然被当场拦截报错，无需静态 AST 特判也能防住。
3. **`origin` 为 string（字符串一律是显式 `originKey`）**：只调用 `assertValidOriginKey(origin)` 校验 `originKey` 格式（含强制命名空间冒号、禁 `'var:'`/`'stmt:'` 前缀）：
   - `'var:pad'`、`'stmt:...'` 字符串 → 抛 `E_TOPO_ORIGIN_INVALID`，提示引用变量应直接传变量标识符 `pad` 而非 `'var:...'` 字符串。
   - 无冒号的 `'pad'` 字符串（AI 误给变量加引号）→ 抛 `E_TOPO_ORIGIN_INVALID`，提示“若引用变量请去掉引号直接写 `pad`”。
   - 合法 `originKey` 字符串 → 直接返回 `{ kind, origin: origin as FeatureOrigin, role: canonicalRole }`。此分支没有 Shape 在手，只做结构与文法校验；存在性在传给建模 op 或 `resolveTopoKey` 时精确查账，查不到抛 `E_TOPO_NO_ROLE_TABLE` / `E_TOPO_NOT_FOUND`，绝不回退模糊匹配。

**脚本写法示例**（JSDoc 只选其中一个最简单无歧义的标准形式作唯一 `@example`，其余放说明性测试或正文示例）：

```js ignore-check
// JSDoc canonical @example (only one example in JSDoc):
const ref = cad.topo('face', pad, { type: 'named', name: 'top' })

// Body examples showing other Role variants (no 'edge:' prefix inside role):
const edge = cad.topo('edge', b, { type: 'adjacent', faces: [{ type: 'named', name: 'bottom' }, { type: 'named', name: 'front' }] })
const side0 = cad.topo('edge', ext, { type: 'indexed', base: 'side-edge', index: 0 })
const rim = cad.topo('edge', s, { type: 'fillet-rim', parent: edge, side: 'a' })
```

JSDoc 中 `topo` 的 `@param` 类型写 `kind: TopoKeyKind`、`origin: Shape | string`、`role: Role`，`@example` 只写 `const ref = cad.topo('face', pad, { type: 'named', name: 'top' })`，不并列展示字符串 `role` 或旧格式写法。

#### 4.6.3 `fillet` / `chamfer` 输入门禁与归一化同步收敛

`fillet`/`chamfer` 的 `edges` 标准持久写法为运行时 `TopoKey`（脚本里用 `cad.topo` 构造、或 `edgeRef` 等返回）或 `TopoKey[]`；外部交换边界也可传入 `ExportedTopoKey`（`role: string`），在 op 边界统一经 `importTopoKey` 转成运行时 `TopoKey`；即时筛选仍支持 `Selection` 与选择器字符串、`Edge` `Shape`、`'all'`。

- **先改前置断言（P3.3 硬任务）**：修改 `assertFilletParams`（`api/fillet.ts:61`，尤其 `:101-104` 的 `faces.length === 2` 硬校验）与 `assertChamferParams`（`api/chamfer.ts:59`），使其接受扁平 `{ kind: 'edge', origin: string, role }`（`kind==='edge'`、`origin` 非空字符串；`role` 为 `Role` 对象或外部导入用的非空字符串，结构校验交随后的 `importTopoKey` / `normalizeRole`），**拒绝**缺 `origin`/`role` 的旧 `{faces}` 残缺对象并给出明确错误文案。同步更新两函数 JSDoc `@param params.edges` 的 `type:` 声明与 params schema/`arg-spec` 类型（写明运行时 `TopoKey` 或导出 `ExportedTopoKey`），重跑 `gen-api-dts.ts`。
- **内部统一归一化**：实现单一函数 `resolveEdgeInputsToHandles(input, edges, opts): BrepHandle[]`，显式分支处理：扁平 `TopoKey` 或 `ExportedTopoKey`（先经边界函数 `toRuntimeTopoKey`：若 `typeof item.role === 'string'` 则 `importTopoKey`，否则校验运行时 `TopoKey`；要求 `kind==='edge'`，否则抛 `E_TOPO_UNKNOWN_KIND`；调 `resolveTopoKey`，`expandSplit` 默认 `false`，遇到 `split` 报 `E_TOPO_AMBIGUOUS`，不隐式把分裂成多条的所有边都拿去倒角）、`isSelection`、selector 字符串、Edge `Shape`（保留 `isSame` 归属校验）、`'all'`，最后统一按 `kernel.isSame` 去重并验证属于 `input`。**删除**把裸 number 强转成 `EdgeTopoRef` 的分支与旧 `{faces}` 运行期 adapter；裸 `number` 仅在显式 `allowOrdinals` 兼容入口处理，报错文案写清真实支持的类型与 1 基序号基准，去掉所有误导性的“检查 ordinal 是否从 1 开始”模板 hint。
- **`allowOrdinals` 默认关闭**：普通脚本传裸数字默认报参数类型错误；显式开启 `allowOrdinals` 时才按 1 基整数转换并在内部减 1 转 0 基。

`cad.edgeRef` 与 `cad.faceRef` 的运行时行为（切到 journal）：

- `cad.edgeRef(shape, edgeOrdinal1Based)`（参数变量名显式带 `1Based` 语义，JSDoc 继续写明 1 基 = FreeCAD `EdgeN`）：校验正整数后转成 0 基 `idx = edgeOrdinal1Based - 1`，在 journal 有效活表中找**唯一且 `state === 'alive'` 的反查归属项**（该 ordinal 只属于这一条 key，且不处于 `split` 多 ordinal 项中），找到则返回运行时 `EdgeTopoKey`（即 `kind:'edge'` 的 `TopoKey`，`role` 为 `entry.role` 对象，无 `faces` 对、无 `hint`）。找不到（含无 journal/`noTracking`）抛 `E_TOPO_NOT_FOUND`；若该 ordinal 属于 `split` 集合导致反查不唯一，抛 `E_TOPO_AMBIGUOUS`。`cad.faceRef` 同理返回 `kind:'face'` 的运行时 `TopoKey`（保留 `faceOrdinal` 1 基入参语义不变，内部显式转换）。

#### 4.6.4 旧 `TopoRef` / `roleTable` 内部消费方直接迁移清单（Q5 选 B，不留长期投影）

不做“由 journal 长期投影旧 `RoleTable`（hash 数组 + `StmtId` 外层键）”的兼容层。以下消费方在 P3 直接改为读取 `topoJournal` / 调 `resolveTopoKey` / 使用新 `TopoRef`（= 运行时 `TopoKey`）类型，迁移完成后删除旧载体：

| 消费面 | 文件位置（`packages/core/src/` 下） | 迁移要求 |
|---|---|---|
| `extrude` 的 `upTo`/`backwardUpTo` 与面引用解析 | `api/up-to.ts`、`api/extrude.ts`、`api/topo-resolve.ts`、`topology/naming/ref-params.ts` | `ExtrudeUpTo` 中的 `FaceTopoRef` 用新窄化类型；参数预检不再要求 `hint` 或旧 `RoleQualifier`；内部解析改走 `resolveTopoKey`（若宿主外部入参带 `role` 字符串，先在边界 `importTopoKey`） |
| `draft.faces`、`shell` 选面等面引用入口 | `api/draft.ts`、`api/brep-operations/topologyFns.ts`、`api/modeling-methods.ts`、`cad-runtime/runtime.ts` 相关参数预检 | 前置参数守卫接受扁平 `{kind:'face',origin,role}`，拒绝旧缺字段结构；解析走 `resolveTopoKey`，不在错误 hint 里再写旧 `faces` 示例 |
| `edgeRef`/`faceRef` 与解析器出口 | `api/edge-ref.ts`、`api/face-ref.ts`、`topology/naming/resolver.ts`、`resolve-face.ts`/`resolve-edge.ts`/`resolve-vertex.ts`/`resolve-derived.ts`（仅显式即时选择保留所需部分） | 持久路径全部切 `resolveTopoKey`；`edgeRef`/`faceRef` 返回 `role` 为 `Role` 对象的扁平 `TopoKey`；`resolve-derived` 只供显式 `Selection` 即时查询使用 |
| STEP PMI 映射键 | `brep/export/step-pmi.ts`（`:45-48` `topoRefKey`） | 作为 Map/字典内部稳定键的场景使用导出字符串编码（`encodeRole` + `kind`/`origin` 组成稳定键，或直接调 `encodeTopoKeyJson` 边界工具），不再拼旧字段假设；PMI 里存的身份对象恢复时走 `importTopoKey` 还原 `Role` |
| 单次演化快照类型与查询 | `topology/evolution-types.ts`、`topology/evolution-query.ts` | `EvolutionRef`/`ref`/`to`/`unattributed` 改用新运行时 `TopoRef`（`role: Role`）；删除构造假 `minimalHint()` 的逻辑，快照若需要几何展示信息放到独立快照字段而非身份引用 |
| 装配约束实体 | `api/assembly/types.ts`、`api/assembly/entities.ts` | `FaceMateFace`/`EdgeMateFace` 的 `topoRef` 类型用新窄化 `FaceTopoRef`/`EdgeTopoRef`；`entities.ts` 的 `resolveTopoRef` 调用切到新解析器（外部持久化装配 JSON 载入时先 `importTopoKey` 一次），几何轴继续从解析出的 handle 现场 `captureFaceHint`/`captureEdgeAxis` 获取（不依赖 `ref.hint`） |
| 跨 worker 命名行与构造函数 | `topology/naming/build-naming.ts`、`capture-topo-ref.ts`、`cad-runtime/runtime.ts` | 按 §4.7 新命名行 schema 生成和消费（`topoKey` 持有 `Role` 对象），删除拼 `faces` 对逻辑 |

`cad.evolution` 为规范函数名，只从当前根 `topoJournal.lastOp`（根自有字段，不沿 parent 继承旧快照）投影；`cad.history` 保留为运行时别名引用但不写进 JSDoc；`cad.lineage` 别名**删除**（消除与跨语句血缘图的同名多义，符合 Q5 不保留旧概念兼容的方向）。

### 4.7 视图拾取桥与跨 worker 命名行契约

#### 4.7.1 跨 worker 命名行升级（`structuredClone` 直接传结构化 `TopoKey`）

`topoJournal` 挂在进程内 slot 上不出 worker，因此 `ExecutionResult.naming` 成为携带 `TopoKey` 的纯数据出口。注意：worker 消息传递用的是浏览器/worker 原生 **`structuredClone` 算法**（支持普通对象、数组、字符串、Map 之外也可，但这里全用 plain object/Array 最稳），**它原生克隆嵌套对象树，不需要把 `role` 先转成字符串**！因此跨 worker 命名行直接持有**运行时 `TopoKey`**（`role` 为 `Role` 对象），与用户“运行时 `topo`/`role` 都是结构化数据，导出才序列化为字符串”完全一致。

统一三种命名行结构（Q5 不保留旧 `faces`/`StmtId` 分离字段兼容壳，消费方随 P3 同一提交迁移）：

```ts ignore-check
import type { TopoKey } from '../journal/types'

export interface FaceNaming {
  readonly topoKey: TopoKey | null
  readonly hint: FaceHint
}

export interface EdgeNaming {
  readonly topoKey: TopoKey | null
  readonly hint: EdgeHint
}

export interface VertexNaming {
  readonly topoKey: TopoKey | null
  readonly hint: VertexHint
}

export interface PartNaming {
  readonly source: 'brep' | 'primitive' | 'mesh'
  readonly faceNaming: ReadonlyArray<FaceNaming>
  readonly edgeNaming: ReadonlyArray<EdgeNaming>
  readonly vertexNaming: ReadonlyArray<VertexNaming>
}
```

- `build-naming.ts` 从当前 shape 的 `topoJournal` 正查每个子形状 ordinal 对应的唯一 `alive` `(origin, role)`：找到则写 `topoKey: { kind, origin, role: entry.role }`，找不到、属于 `split`（非单一身份）或未追踪则写 `topoKey: null`，**绝不伪造空 origin 或字符串 role**。数组下标与 0 基 ordinal 一一对应，并在类型注释写清 ordinal(0 基) ↔ 数组下标映射（修正旧注释“序号(1起) ↔ 数组下标”的表述歧义，宿主拾取行号映射由 faijs 内部桥统一处理）。
- `captureTopoRef(row)` 改为从 `FaceNaming | EdgeNaming | VertexNaming` 直接取出 `row.topoKey` 返回（运行时 `TopoKey` 类型）；`row.topoKey === null` 时抛 `TopoRefError('E_TOPO_NOT_FOUND', ...)`，不再拼 `faces` 对或 `hint` 进引用。若主线程要把某条 `topoKey` 导出成外部 JSON 持久化（如写场景文件），由宿主调导出边界 `exportTopoKey(topoKey)` 生成 `ExportedTopoKey`；从文件读回时调 `importTopoKey` 恢复。
- `PartNaming` 全部由 plain object/Array/null 构成，P3 测试必须通过真实 `structuredClone` / `postMessage` 往返测试验证面、边、点三类 `topoKey` 及其嵌套 `role` 对象树完整存活、字段结构不变（且测试断言 `typeof row.topoKey.role === 'object'`）。

#### 4.7.2 视图拾取桥（带快照令牌，保证重算后旧 `ReferenceId` 不误配）

新增内部模块 `topology/journal/view-bridge.ts`，运行在持有 shape、journal 与显示拓扑/mesh 对应表的 runtime/worker 侧。不改动 `identity.ts` 的 `ReferenceId` 字符串格式（仍是 `topology|<selectorType>|<displaySelector>`）。

- **快照令牌注册表（进程内内存，不序列化进 `ReferenceId`）**：每个不可变 `Shape` 快照在创建/首次入桥时分配一个进程内唯一 `snapshotToken`（普通 UUID/计数串均可，禁止当持久 `TopoKey` 使用），维护 `WeakMap<Shape对象, snapshotToken>`。`topoKeyToReferenceId` 每生成一个 `ReferenceId`，在桥注册表记录 `` refId -> { snapshotToken, kind, ordinal0, ownerShapeWeakRef } ``（并对同一 occurrence 的注册项设容量上限/LRU 或随旧 Shape GC 清理，防长期内存泄漏）。
- `topoKeyToReferenceId(shape, occurrenceId, key): ReferenceId | undefined`（入参 `key` 为运行时 `TopoKey`，`key.role` 为 `Role` 对象）：
  1. 在 `shape` 的 journal 中精确查 `key`：仅当 `state === 'alive'` 且唯一 ordinal 可确定时继续；`noTracking`/`split`/`missing`/`deleted` 返回 `undefined`。
  2. 通过 faijs 内部的拓扑 ↔ 显示网格对应表（面 `faceRanges`/边索引映射由 faijs 侧统一提供，上层不自算）找到该 ordinal 对应的当前快照 `ReferenceId` 行；若该拓扑实体不在当前显示拾取表中则返回 `undefined`。
  3. 生成 `ReferenceId` 并登记上述快照令牌归属记录后返回。
- `referenceIdToTopoKey(shape, refId): TopoKey | undefined`（返回运行时 `TopoKey`，`role` 为账本中的 `Role` 对象）：
  1. **先验快照令牌**：查桥注册表中 `refId` 的发放记录，要求记录存在、其 `ownerShapeWeakRef` 指向的 Shape 与入参 `shape` 是**同一个 Shape 对象**（且 `snapshotToken` 相同）。shape 重算后传入新 `shape` 时，旧 `refId` 的归属 token/对象不匹配，**立即返回 `undefined`**——即使新 shape 的 ordinal 范围仍覆盖旧序号也绝不继续解析。
  2. 归属校验通过后，从 `refId`/记录中的当前快照 ordinal 在 journal 做反向唯一性检查：只接受能唯一对应到**单个 `alive` 且非 `split` key** 的 ordinal；若反查不到、ordinal 越界或对应多个 key/`split` 项 → 返回 `undefined`（GUI 侧可显式退回即时 `Selection` 并提示“仅当前快照有效或需重新拾取”，绝不编造 role 或返回一个解析必报 `AMBIGUOUS` 的 key）。
- 跨 worker 调用时，`referenceIdToTopoKey` 与 `topoKeyToReferenceId` 都在 worker 侧执行；主线程 GUI 只通过运行时 RPC 传 `{ partKey, refId }` 或运行时 `key` 纯对象调用 worker 内桥函数（RPC 若为 `structuredClone` 则直接传 `key` 对象；若某宿主 RPC 强制走 JSON 文本序列化，则仅在该 RPC 适配层调 `exportTopoKey`/`importTopoKey` 做文本编解码，引擎内部不变），不在主线程自行按序号解析 `ReferenceId`。

### 4.8 规格细则（导出/导入边界、角色树改写、公开导出面、错误码与离线迁移）

**导出与导入边界（字符串只在这一层出现，与运行时完全分离）**：

- `encodeRole(role: Role): string`：`return JSON.stringify(normalizeRole(role))`。导出字符串就是**规范化 `Role` 对象树的紧凑 JSON 文本**。
  - 简单示例：`{ type: 'named', name: 'top' }` 导出为 `'{"type":"named","name":"top"}'`；`{ type: 'indexed', base: 'wall', index: 0 }` 导出为 `'{"type":"indexed","base":"wall","index":0}'`。
  - 因嵌套 `parent`/`faces`/`edges` 里是 `TopoKey` 对象而非字符串，`encodeRole` 不会对内部内容做多层字符串转义——20 层 `fillet-rim` 嵌套树的导出字符串长度随层数 **O(d) 线性**增长（每层只是固定 JSON 字段包装，无递归转义），不用哈希、不含 `%` 编码，任何语言用标准 JSON 库即可 `JSON.parse` 阅读结构（如 FreeCAD 侧 Python `json.loads` 后直接看到嵌套 dict）。
  - 导出串里**没有任何 `'edge:'` 重复类型前缀**——角色类型由外层 `kind` 表达，角色自身 `type` 表达的是“命名的/序号的/相邻面的/圆角边界的”这种**角色构造方式**。
- `decodeRole(text: string): Role`：先用标准 `JSON.parse`（解析失败抛 `E_TOPO_ROLE_INVALID`，message 带解析位置摘要），再调 `normalizeRole` 做完整结构校验与规范化（非规范前导类型、字段类型不对、数组长度不对、`parent.kind` 不对、超过 64 层深度等全部在此拦截抛 `E_TOPO_ROLE_INVALID`）。**该函数只允许在外部导入边界调用**；运行期热路径解析 `resolveTopoKey` 不调用它。
- `exportTopoKey(key: TopoKey): ExportedTopoKey`：返回 `{ kind: key.kind, origin: key.origin, role: encodeRole(key.role) }`（这就是用户拍板的外部交换 A 扁平结构：`role` 字段为字符串）。
- `importTopoKey(exported: ExportedTopoKey): TopoKey`：校验 `kind`（非法抛 `E_TOPO_UNKNOWN_KIND`）与 `origin`（空串/非串抛 `E_TOPO_ORIGIN_INVALID`；`/^\s*s\d+\s*$/` 或裸 `/^s\d+$/` 的旧行号 origin 抛 `E_TOPO_ORIGIN_LEGACY`——规范变量 origin 均以 `'var:'` 开头、显式 `originKey` 必含冒号，裸 `'s12'` 永不合法），然后 `role: decodeRole(exported.role)`，返回运行时 `{ kind, origin, role }`。
- `topoJournal` 内部使用的 `roleIndexKey(role)` 与 `encodeRole` 共用同一个 `JSON.stringify(normalizeRole(role))` 结果，因此内部哈希桶键与导出字符串天然一致，但**运行时查表从不把桶键 parse 回对象**，对象直接从 `TrackedEntity.role` 读取。

**角色树遍历改写原语（纯对象操作，无字符串拼接）**：

- `mapRoleOrigin(role: Role, mapOrigin: (origin: FeatureOrigin) => FeatureOrigin): Role`：对已规范化（或先规范化）的 `Role` 树做不可变递归映射：
  - `'named'` / `'indexed'` 节点不含嵌套 `TopoKey`，按固定字段顺序原样返回；
  - `'instance'` 节点递归处理 `base: mapRoleOrigin(role.base, mapOrigin)`，重组节点；
  - `'adjacent'` 节点递归处理 `faces` 数组中的每个局部 `Role`（它们没有自己的 origin，但内部仍统一走递归以防嵌套），重组节点；
  - `'fillet-face'` / `'fillet-rim'` 节点递归处理 `parent: mapTopoKeyOrigin(role.parent, mapOrigin)`，再与 `side` 重组节点；
  - `'xsect'` 节点递归映射 `faces` 中两个 `TopoKey` 的 `origin` 与内部 `role`（若映射后两个面 key 结构排序需要调整，按规范化规则保持有序并检查不撞同 key），重组节点；
  - `'incident'` 节点递归映射 `edges` 中每个 `TopoKey`（重组后规范化排序去重），重组节点。
  - 辅助内部函数 `mapTopoKeyOrigin(key: TopoKey, mapOrigin): TopoKey` 返回 `{ kind: key.kind, origin: mapOrigin(key.origin), role: mapRoleOrigin(key.role, mapOrigin) }`。所有返回值经固定字段顺序构造，保证幂等与结构确定性，不修改入参。
- `renameOriginInRefs(refs: readonly TopoRef[], oldName: string, newName: string): TopoRef[]`：处理**运行时 `TopoKey` 列表**；校验 `oldName`/`newName` 为非空合法 JS 变量标识符（裸变量名，不带 `'var:'` 前缀）。对每条 `ref` 构造映射函数 `f = (o) => o === 'var:' + oldName ? ('var:' + newName) as FeatureOrigin : o`，返回 `{ kind: ref.kind, origin: f(ref.origin), role: mapRoleOrigin(ref.role, f) }`。由于 `mapRoleOrigin` 会递归进嵌套 `parent`/`face`/`edge` 的 `origin` 并调同一个 `f`，所有引用旧变量 origin 的嵌套位置一次性改干净，且只改等于 `'var:' + oldName` 的精确 origin，不会误改 `originKey` 字符串。`oldName === newName` 返回等值新数组。不修改入参数组与对象。
- `renameOriginInExportedRefs(refs: readonly ExportedTopoKey[], oldName: string, newName: string): ExportedTopoKey[]`（供外部持久化 JSON 列表直接调用）：内部仅做 `refs.map(r => exportTopoKey( renameOriginInRefs([importTopoKey(r)], oldName, newName)[0] ))`——字符串导入一次、树改写一次、导出一次，外部代码一行调用完成“自动全改”，无需自己拼字符串。若输入中有任意一条无法合法导入（如历史遗留非法 `role` 字符串），不静默跳过，向上抛出对应 `E_TOPO_*` 错误让调用方走离线迁移处理。
- `renameOriginInSource(source: string, oldName: string, newName: string): string`：基于 acorn 解析与作用域绑定关系（复用 `lang` 已有的 scope 收集逻辑）重命名 `oldName` 的声明与绑定引用（跳过属性名非计算键、字符串字面量、命名空间保留名），使 `cad.topo(kind, pad, ...)` 中的变量标识符 `pad` 随变量声明一起改名；遇到跨作用域同名遮蔽时只改同绑定的标识符，不误改其它同名局部变量。配重命名测试覆盖遮蔽作用域与对象属性同名场景。

**公开导出面**：

- 新增子路径 `@faicad/faijs/topology/journal`（在 `packages/core/package.json` 的 `exports` 登记为 `./topology/journal`，改完跑 `node scripts/gen-type-tests.mjs --write` 并保证 `--check` 通过）。
- 该子路径公开导出：
  - 类型：`FeatureOrigin` / `Role` / `TopoKey` / `TopoRef` / `TopoKeyKind` / `ExportedTopoKey` / `TrackedEntity` / `TopoJournal`（`TopoJournal` 仅类型导出，注明内部挂载于 Shape）。
  - 运行时纯函数：`topo` / `normalizeRole` / `sameRole` / `mapRoleOrigin` / `renameOriginInRefs` / `renameOriginInSource` / `hasRoleSupport` 以及 §4.3 列出的角色构造函数（如 `namedRole`、`indexedRole`、`instanceRole`、`adjacentRole`、`xsectRole`、`filletFaceRole`、`filletRimRole`、`incidentRole`，全部返回规范化 `Role` 对象）。
  - 导出/导入边界函数（JSDoc 明确标注“用于外部交换/持久化边界，运行期请直接用 `topo` 与 `Role` 对象”）：`encodeRole` / `decodeRole` / `exportTopoKey` / `importTopoKey` / `renameOriginInExportedRefs`。公开函数 JSDoc 全用英文且只写各自单一标准形式（`topo` 的 JSDoc 只出现 `role: Role` 对象示例，不出现字符串 role 示例）。
- `topo` 同时注册进 `cad` 命名空间（脚本内 `cad.topo(...)`）和 `createApiNamespace()` 对应面（按 `faceRef` 的非 op 普通函数路径登记，重跑相应 surface/symbol-table 生成器，确保 `lang/symbol-table.generated.ts` 与 `check()` 识别 `cad.topo`）。注意：`.faijs` 脚本里对象字面量 `{ type: 'named', name: 'top' }` 必须是语言合法子集——P1 必须实测 acorn 解析、codegen、`VmBackend` 与 `InterpBackend` 对含嵌套对象/数组字面量的参数传递完全一致（若脚本沙箱对原型或对象字面量有特殊处理，在 `topo` 入口只按 plain JSON 字段读取，不依赖 `instanceof` 或原型链）。
- `lookupJournal` / `findByRole` / `roleIndexKey` / `propagateJournal` / `createBirthJournal` / `rebaseJournalOrigin` / `view-bridge.ts` 标 `@internal`（或只从内部文件导出、不在 package `exports` 子路径导出），不进公开 JSDoc 手册与 `api.d.ts` 生成面。所有公开导出函数与参数（含 `topo` 的 `kind`/`origin`/`role` 全分支与 `Role` 各变体、`ExportedTopoKey` 边界函数的各参数）必须补本包 `test/` 内 L1/L2 测试，通过 `check-api-test-coverage.ts`。

**错误码归属（唯一登记处）**：

- 运行时错误码（联合类型唯一定义在 `topology/naming/types.ts` 的 `TopoErrorCode`，`journal` 内部直接 `import type` 使用；同步更新 `docs/api-contract.md` / `docs/api-contract.zh.md` 与 `docs/api-contract.i18n.yaml`）：
  - 沿用现有码：`E_TOPO_DELETED`（墓碑/已删除）、`E_TOPO_AMBIGUOUS`（`split` 未展开或 `cad.topo` 同角色多来源歧义）、`E_TOPO_NOT_FOUND`（已追踪账本上查无此 key / `topoKey:null` 捕获失败）、`E_TOPO_NO_ROLE_TABLE`（shape `noTracking`/无可用 journal，message 标 `no-tracking`）、`E_TOPO_MESH_UNSUPPORTED`（保留给显式网格链拓扑引用拒绝路径）。其余仅服务旧载体的错误码若迁移后全仓零引用可删除，有引用则保留不扩张。
  - 新增 5 个码：`E_TOPO_UNKNOWN_KIND`、`E_TOPO_ORIGIN_LEGACY`、`E_TOPO_ORIGIN_REBIND`（同名变量无关重绑定、无关谱系同 origin 合流或重复 `originKey` 冲突）、`E_TOPO_ORIGIN_INVALID`（`originKey`/`origin` 字符串格式非法、`'var:'` 或 `'stmt:'` 前缀违规）、`E_TOPO_ROLE_INVALID`（`Role` 结构校验失败：传了字符串 role、未知 `type`、非法 `index`、`side`/`base`/`name` 不合法、`parent.kind` 不符、嵌套超过 64 层、`Role` 类型与目标 `kind` 不允许的组合；或 `decodeRole` 导入外部字符串时 JSON 语法/结构非法）。
  - 所有解析与构造失败统一抛 `TopoRefError`（`code` 为上述 `TopoErrorCode` 之一）；参数类型本身不对（如 `fillet.edges` 传了 number 但未开 `allowOrdinals`）仍走 faijs 参数校验错误体系（如 `E_FILLET_BAD_EDGE_REF`），两类边界在测试中分别断言 `code`。
- 静态诊断码（`lang` `check()` 诊断，级别 error 非 warning，登记进 lang 诊断码表并加入 `docs/api-contract` 对应诊断码章节，与代码同一提交）：`E_ORIGIN_MULTI_BIND`（约束 2 同词法/可证明重叠命名空间多绑定点）、`E_ORIGIN_STATIC_REBIND`（约束 1 静态可判的 op 调用重赋值未引用同名变量）。严禁改变 `E_CONTROL_FLOW`/`E_STATEMENT`/`E_VAR_REDECLARED` 在既有语法负例上的优先码。

**离线迁移契约（不进运行期解析热路径）**：在 `topology/naming/migrate.ts` 中新增显式离线工具 `migrateLegacyRefs(refs: readonly unknown[], sourceAtCapture: string | undefined, options?: { partNameToOrigin?: ReadonlyMap<string, string>; roleMap?: ReadonlyMap<string, Role> }): { migrated: TopoRef[]; unmigrated: number[] }`（返回**运行时 `TopoKey`**，调用方要存 JSON 再自行 `exportTopoKey`）：

- **`sourceAtCapture` 必须是生成旧 `sN` 那次执行时的原始脚本源码快照**（因为旧 `sN = s<lineNo>` 绑的是当时的物理行号）。调用方若只能提供编辑后的当前源码，必须传 `undefined`——**禁止拿编辑后源码按行号反查左值**（插行后第 N 行可能已是另一条语句，会把引用静默迁到错误变量的同名 role 上）。拿不到原始源码快照时所有 `'sN'` 项直接进 `unmigrated`。
- 在 `sourceAtCapture` 中按行号定位语句后，还须用 AST 确认该行确为**单值左值变量绑定的形状语句**（`let/const x = …` 或 `x = <op>`）才改写 `origin` 为 `'var:' + x`。旧匿名无左值语句的 `sN` **不映射成 `stmt:`**（`stmt:` 已废弃），一律进 `unmigrated`，由调用方给语句补变量名或 `originKey` 后重试。`unmigrated` 数组存原输入下标，无信息静默丢失。
- 旧 `role` 字符串（如旧 `'box:top'` 或 `'wall:0'`）要转成新的结构化 `Role`：只允许走**显式转换规则表**——对词表明确且无语义歧义的旧名字（如 `'top'` → `{ type:'named', name:'top' }`，旧 `'wall:3'` 在非负整数正则全匹配后 → `indexedRole('wall', 3)`）由 `legacyRoleToRole` 离线辅助函数做严格转换，无法精确匹配转换表的旧字符串 role 或含 hint 猜测结构的项一律进 `unmigrated`；该函数只被 `migrateLegacyRefs` 离线工具调用，运行期 `resolveTopoKey` 绝不调用。
- 旧 `{ kind:'edge', faces: [...] }` 或旧 PartName origin（如 `'part0'`）引用**不做纯函数盲猜**：无显式 `options.partNameToOrigin` 映射时原样列入 `unmigrated`（`roleMap` 等辅助映射也只允许显式给出确定性 `Role`）。`migrateRole` 旧函数若保留仅作上述离线辅助内部步骤，不在 `resolveTopoKey` 运行期自动调用。
- 仓内约 61 个硬编码 `origin:'sN'` 的测试文件不是运行期兼容对象：P3 按语义逐个文件改为 `'var:'` origin 字面量 + 结构化 `Role` 对象（纯解析器测试）或 `cad.topo(...)`（集成脚本测试），并把原 `'sN'` 预期能用的断言改为断言抛 `E_TOPO_ORIGIN_LEGACY`（少量专门保留的负向用例）。

---

## 5. 分阶段实施计划（全部为待办项）

> **流程纪律（必须遵守）**：
> 1. 先写/跑自己写的测试 → 单独跑可能受影响的测试 → 全部通过后才谈 CI。**严禁通过跑 CI 找 bug。**
> 2. **本机硬件红线（8G 内存、2 核低配笔记本）**：本机**禁止整条执行** `scripts/ci.mjs` / `ci.ps1` / `ci.sh` 的任何 profile（包括 `static`、`pr-fast`、`merge-queue`），即使为了测耗时也不整条连跑。本机只做**单步验证**（lint、typecheck 分组、build、各包/单文件测试、各静态守卫、`doc-sync` 各自单独跑）；完整 profile 交由强机器或 GitHub CI 执行。
> 3. 测试 stderr 零容忍：故意触发错误的测试必须 spy `console.warn`/`console.error` 并断言，不得出现未捕获的 `stderr |` 输出。所有 vitest 配置 `allowOnly: false`，不新增未登记 `.skip`（brepkit 命名用例移除/跳过按 `scripts/skipped-tests-baseline.json` 登记，`maxSkipCount` 只减不增）。公开 TS 类型签名改动同步写 `.test-d.ts`（`expectTypeOf` 正向 + `@ts-expect-error` 负向）。新增公开导出 API 与参数必须通过本包 `test/` 的 L1/L2 覆盖检查。
> 4. 代码注释与 commit message 用英文（conventional commits）；JSDoc 只写标准写法英文；生成文件一律跑生成器，不手改。
> 5. **文档与代码同一提交（硬规则）**：任何常设文档、接口契约文档或本方案文档的改动，必须随对应代码改动放在**同一个 commit** 中，**严禁文档单独提交**。`P4.3` 只是最终核对节点，不能把文档更新攒到 P4/P5 再单独 commit。
> 6. **推送纪律**：动新代码或推送前若远端可能有新提交，先同步；每次提交后必须立刻推送到 `gitcode`，且 push 前必须先执行 `git pull --rebase gitcode main`（rebase 后重跑受影响的单步测试）；同时按仓规推送 `origin`（GitHub），随后查看并修复 GitHub CI 至全绿。

### 阶段 P1：基础类型、结构化角色规范与纯函数账本（不侵入现有运行行为，但先接好纯类型与生成面）

- [ ] **P1.1 核对 OCCT 边历史与实例映射（go/no-go 门）**：在 OCCT 上写最小原型并跑通测试：① `box` → `fillet` → 第二次 `fillet` 引用第一次新生棱（及 `chamfer` 同构），实测 `filletWithHistory`（L1）与 `chamferWithHistory`（`getOcctKernel()`）返回的 `edgeModifiedIndexed` / `edgeGeneratedIndexed` / `edgeDeletedIndexed` 是否真实填充、target `position` 与 `getSubShapes(result,'edge')` 0 基下标是否同序、`*Indexed` 的 source ordinal 与输入枚举序是否同序；② 验证 `union`/`cut` 多输入下 `(inputIndex, ordinal)` 分桶及同 hash 冲突行为；③ 验证 `shellWithHistory`、`translateWithHistory`、`rotateWithHistory`、`scaleWithHistory`、`mirrorWithHistory` 在 `getOcctKernel()` 上的边历史通道可用性；④ 验证 `extrude`/`pad` 构造期轮廓段到 `wall`/`prof-*`/`side-edge` 的 `index` 直接 ordinal 映射，以及 `pattern` 逐实例槽位到输出 ordinal 的精确映射原型。产出核对表写进 PR 描述并落为可重复执行的 `*.test.ts`（不留一次性脚本）。**若 OCCT 边历史通道为空或缺原语 → 触发 occt-wasm 上游补原语（独立小 PR），并暂停 P2.4 及 P2.2/P2.3 中依赖该缺失边历史的角色项，不得伪造 role**（纯构造期出生角色如 `box` 不依赖边历史，可继续）。`brepkit` 不做核对；`smlib` 只登记 `native-history.ts` 的集合差非权威事实并确认默认 `hasRoleSupport=false`。
- [ ] **P1.2 建立 `topology/journal/` 纯类型、`role.ts` 结构化角色模块与编码边界**：新建 `types.ts`（`FeatureOrigin`、`Role`、`TopoKey`、`TopoRef = TopoKey`、`ExportedTopoKey`、`TopoKeyKind`、`TrackedEntity`（含 `role: Role`）、`TopoJournal`；`import type { TopoErrorCode } from '../naming/types'`，并先在 `topology/naming/types.ts` 给 `TopoErrorCode` 补齐 5 个新码 `E_TOPO_UNKNOWN_KIND`/`E_TOPO_ORIGIN_LEGACY`/`E_TOPO_ORIGIN_REBIND`/`E_TOPO_ORIGIN_INVALID`/`E_TOPO_ROLE_INVALID`，单点定义）、`role.ts`（`normalizeRole` 含字段顺序固定构造与 64 层深度上限、`sameRole`、内部 `roleIndexKey`、`namedRole` 等 8 个具名角色构造函数、`Role` 与 `kind` 允许组合矩阵表、`mapRoleOrigin`/`mapTopoKeyOrigin` 对象树改写、以及导出/导入边界函数 `encodeRole`/`decodeRole`/`exportTopoKey`/`importTopoKey`；`topo` 纯函数骨架可先实现 string `origin` 分支并在 P2 挂接 Shape 分支）、`support-table.ts`（`hasRoleSupport(opKind, kind, role, engineId)` 支持表，未接入项先全 `false`）、`origin.ts`（`assertValidOriginKey` 含强制冒号与 `'var:'`/`'stmt:'` 前缀检查、`originKey` 运行内占用/谱系冲突校验、`renameOriginInRefs`/`renameOriginInExportedRefs`；`renameOriginInSource` 放 lang 侧纯模块实现后 re-export 保持单实现）、`overlay-journal.ts`（`lookupJournal`、`findByRole`、delta 写入、墓碑遮蔽规则、`compactJournal` 保留墓碑、`rebaseJournalOrigin`、`createBirthJournal` 与 `propagateJournal` 的纯数据组合含 `(inputIndex, ordinal)` 分桶与三优先级映射、多输入同源 `split` 与异源 `E_TOPO_ORIGIN_REBIND` 判别所需的数据接口）。所有导出 JSDoc 用英文且只写标准形式。
- [ ] **P1.3 抽出共享的按 `(inputIndex, kind, inOrdinal)` 解码纯函数**：在 `brep/subshape-evolution.ts` 中把 `parseIndexedEntries` / `parseIndexedPairs` 抽成导出（或经 `brep/` 内部模块导出）的共享纯解码器，输入 `BrepEvolutionData` 与 tracked 输入列表，输出**按 `inputIndex` 分桶、按目标 kind 过滤**的 `Map<inputIndex, Map<inOrdinal0, outOrdinal0[]>>` 和 `Map<inputIndex, Set<inOrdinal0>>` deleted 集合；对数组长度不完整、count 越界、负下标等明确返回解码失败错误（Result/异常）而非静默截断丢弃。`subshape-evolution.ts` 原函数改调共享解码器，保持其既有测试全绿并补截断/越界/跨 kind 过滤测试。同时核实 `kernel.subShapeHashes(shape, 'edge'|'vertex', bound)` 数组长度与 `getSubShapes` 枚举数量、下标顺序一一对应（**L1 `subShapeHashes` 已支持 edge/vertex，不要重复扩展不存在的参数**，只写顺序一致性与跨 op hash 稳定性测试，smlib `ordinalHash` 跨 op 必变的行为也写成显式 `GOTCHA:` 测试）。
- [ ] **P1.4 `originKey` 参数面与生成物接线**：在 `api/surface/arg-spec.ts`（或各 op 的 schema/`argKeys` 源）为首批支持 `originKey` 的 op 增加 `originKey` 可选字段：单 params 对象 op 放进 params schema，尾部 options op（含 `box`）放进 options 并补 `argKeys`，`clone` 等无 options 的 op 在 `arg-spec` 补尾部 options。运行对应生成器更新 `api/generated/*` 与 `api.d.ts`，跑 `gen-type-tests` 更新并校验 `tsconfig.type-tests.json`。在 `packages/core/package.json` 登记 `./topology/journal` 子路径并跑 `node scripts/gen-type-tests.mjs --write`（此阶段 `topo` 暂不公开挂进 `cad` 脚本命名空间，避免 journal 尚未挂到 Shape 前被提前调用，P3.2 统一开放）。
- [ ] **P1.5 脚本对象字面量兼容性、`origin` 词法/静态与运行时规则接线**：在 `lang` 测试（`check` + `execute` 差分）实测 `.faijs` 脚本向普通函数 `cad.topo`（或测试用普通函数）传递嵌套 `Role` 对象字面量与数组字面量（如 `{ type: 'adjacent', faces: [{ type: 'named', name: 'bottom' }, { type: 'named', name: 'front' }] }`）在 acorn 解析、codegen、`VmBackend`、`InterpBackend` 下行为一致且通过参数 schema 白名单检查（`Role` 对象作为普通参数值不应被误判为未知 op options 字段——若 op 参数校验对嵌套对象有通用 schema 规则，确保 `Role` 不走 options `argKeys` 检查或为其声明合法嵌套 schema）。同时在 `lang` 侧建零依赖纯规则模块（不 import `Shape`/`journal`）实现 S2（限定同词法/可证明重叠命名空间）与 S3（只针对语法放行的 RHS 为 op 调用且不引用同名变量；不抢占 `E_STATEMENT`/`E_CONTROL_FLOW`/`E_VAR_REDECLARED`），接入 `check()` 并同步更新 `lang` 诊断码表；实现 `renameOriginInSource`（AST 作用域标识符重命名）。在 `topology/journal/origin-guard.ts` 写运行时派生判定、birth 谱系 `birthId` 占用与重复实例化判重纯逻辑。写静态/运行时优先级差分测试：既有语法负例码全部保持原样，`a = cad.cylinder(...)` 覆盖 `a` 报 `E_ORIGIN_STATIC_REBIND`，跨函数不相关局部 `const b` 静态不误杀。
- [ ] **P1.6 P1 测试与类型测试**：在 `packages/core/test/topology-journal/` 新建纯函数单测：`normalizeRole` 幂等与结构等价不同字面顺序对象生成完全相同的 `roleIndexKey`/`encodeRole`；`adjacent.faces`/`xsect.faces`/`incident.edges` 乱序输入规范化后结果一致；`index: -1`、`index: 1.5`、字符串 `role`、`unknown type`、超 64 层嵌套抛 `E_TOPO_ROLE_INVALID`；20 层嵌套 `fillet-rim` 树的 `encodeRole` 字符串长度 O(d) 线性增长（数百至一千字符量级，无 `%25` 多层转义爆炸）且 `decodeRole(encodeRole(r))` 与 `r` 深度结构相等；`mapRoleOrigin` 只改目标 origin 不动嵌套其他谱系 origin、不改入参对象；`renameOriginInExportedRefs` 对外部 JSON 列表完整改写；`TrackedEntity.role` 对象查找与墓碑遮蔽、compact 后墓碑不丢、`rebaseJournalOrigin` 后嵌套 `parent` origin 同步更新；`(inputIndex, inOrdinal)` 分桶不串 A/B 输入。添加 `packages/core/test-d/topology-journal.test-d.ts`（`TopoKey`/`TopoRef` 等价性、`TopoKey.role` 为 `Role` 而非 `string` 的正向断言与字符串 role 赋值 `@ts-expect-error` 负向、`ExportedTopoKey.role` 为 `string` 的区分断言、`topo` 参数类型正负向）。

### 阶段 P2：核心算子接入 `TopoJournal`（OCCT 先行，逐步替换旧写入）

- [ ] **P2.1 建立 Shape slot 单一挂载点、AST 根调用 `opOrigin` 注入与 `topo` 内部就绪**：在 `shape.ts` / `runtime-state.ts` 的 Shape slot 机制中增加内部 `topoJournal` 与 `birthId` 元数据访问器（只通过内部 helper 读写，随新 Shape 产生新对象，不共享可变 Map）；实现 §4.2.2 的**仅根 RHS `CallExpression` 注入一次性 origin 元数据**（在参数校验前剥离，`VmBackend` 与 `InterpBackend` 行为一致，配内层调用不抢 origin 的专门测试，覆盖 `const s = cad.fillet(cad.box(...), ...)` 与 `const u = cad.union(cad.box(...), cad.box(...))`）。接入裸 geom 写回（`cad.fillet(pad,...)` / `pad.fillet({...})`）的左值谱系识别。接通 `topo` 的 Shape 入参分支（读 `topoJournal`、按 `kind` + `sameRole` 查 `findByRole`、处理 `E_TOPO_NO_ROLE_TABLE` / `E_TOPO_NOT_FOUND` 候选提示 / `E_TOPO_AMBIGUOUS` 多来源提示）及 `role` 与 `kind` 允许组合矩阵校验；实现 `rebaseJournalOrigin`（含 `mapRoleOrigin`）供继承型 op 显式 `originKey` 使用。
- [ ] **P2.2 接入出生建账、轮廓拉伸/旋转、变换与阵列**：实现 `createBirthJournal` 并接入 `box`/`cylinder`/`cone` 与 `extrude`/`pad` 初始 face/edge/vertex `Role` 结构角色（带内孔与不对称多段轮廓测试验证 `index` 与壁面角色对齐；`hasRoleSupport` 同步把实测通过的组合标 true）；覆盖 `revolve` 角色；`translate`/`rotate`/`scale`（等比）/`alignTo`/`locate`/`place`/`copy`/`clone`/`mirror` 的继承保身份（复用原 `Role` 对象）与显式 `originKey` 重定位；`pattern` 在拿到逐实例 ordinal 精确映射后接入 `instance` 角色（0 基定义槽位、含实例 0 的 `index: 0` 节点，改间距/角度不漂移、减实例 not-found）；`import_brep`/`import_step`/`fromMesh`/`load` 等导入入口挂空追踪 `noTracking` journal 并断言持久解析抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`）。对 `hasRoleSupport === false` 的算子断言输出空活表 + `noTracking:true` 且不透传父 journal。
- [ ] **P2.3 接入布尔与不回归清单算子，落地 origin 约束运行时门**：覆盖 `union`/`subtract`/`intersect`（`(inputIndex, ordinal)` 分桶映射、存活继承、`xsect` 嵌套两面 `TopoKey` 交线角色与多交线 `split`）及 `shell`（open/closed/outward，走 `occt-history.ts`）、`fai_drill` 等不回归清单算子的 face/edge/vertex journal 传播。在赋值/写回与多输入合流边界接入 `origin-guard`：同名变量无关重赋值抛 `E_TOPO_ORIGIN_REBIND`，重复实例化第二份起 `noTracking` 且显式不同 `originKey` 正常发放。用三组以上测试证明：① 同一中间 Shape 同时喂两条分支 op 互不污染；② `union(a, translate(a))` 同源同 key 合并为 `split` 且单值解析诚实报 `E_TOPO_AMBIGUOUS`；③ 两个函数内同名局部 `b` 产出无关谱系在 `union` 合流时抛 `E_TOPO_ORIGIN_REBIND`，而给不同 `originKey` 后正常合并。
- [ ] **P2.4 接入 `fillet`/`chamfer` 及 dressup 链（依赖 P1.1 门通过）**：实现未动原边继承、被耗边 `removed` 墓碑、`fillet-face` / `fillet-rim`（`parent` 直接存父边 `TopoKey` 对象，`side` 严格按邻面规范化稳定键字典序归属 `'a'`/`'b'`/`'rim'`）派生规则、相切多边合并面 no-role、父边无 role 时新边界棱不构造 `fillet-rim`；删除 `face-evolution.ts:683` 解码异常静默吞掉当不变的行为（改为显式历史不可用 → `noTracking` 信号并配测试）。参数化测试证明：对第 1 个 fillet 新生圆角棱引用（其 `role.parent` 直接嵌套父边 `TopoKey` 对象）再建第 2 个 dressup，修改第 1 个 fillet 的 `radius` 后仍选中同一拓扑边；闭合整圆边可作 dressup 目标且不误判；seam 边不作默认目标误配；链深 20 层 `Role` 树规范化和解析性能正常且导出串长度线性可控。
- [ ] **P2.5 开发期临时影子对拍（只限内部测试配置，不进公开面）与基准**：仅在测试内部 helper 中保留临时的“旧 `roleTable` 面解析结果 vs 新 journal 面解析结果 `isSame` 对拍”断言，用于迁移不回归清单时比对（不新增脚本语法、不作为运行时回退开关）；编写 `packages/core/bench/topology-journal.bench.ts` 并用 `npm run bench -w @faicad/faijs` 验证 1→20 级 dressup 链账本更新与查询接近线性、compact 结果一致、旧 shape 释放后无句柄滞留。影子对拍代码在 P3.4 旧载体删除时一并移除。

### 阶段 P3：解析器、公开 API、参数门禁、跨 worker 命名行与消费方一次性切换

- [ ] **P3.1 实现精确 `resolveTopoKey` 与 `resolver.ts` 穷尽分发**：新建 `resolve-topo-key.ts`（按 §4.6.1 overload 与错误码顺序实现：只接运行时 `TopoKey`、拒绝字符串 `role` 并报 `E_TOPO_ROLE_INVALID` 提示用 `importTopoKey`，零打分、零 hint fallback、`expandSplit` 显式展开）；`topology/naming/resolver.ts` 改穷尽 `switch` + `default` 抛 `E_TOPO_UNKNOWN_KIND`；补 `resolveTopoKey` overload、`TopoKey.role`/`ExportedTopoKey.role` 类型分离的 `.test-d.ts` 正负向类型测试；按仓规 spy `console.warn/error` 保证负向测试 stderr 零泄漏。
- [ ] **P3.2 开放 `cad.topo`、切换 `faceRef`/`edgeRef`/`TopoRef` 并迁移全部下游类型消费方（与常设文档同提交）**：把 P2.1 就绪的 `topo` 正式挂进 `cad` 命名空间、`createApiNamespace()` 面与符号表（跑生成器，更新 `api.d.ts`——`topo` 非 op，按其普通函数手册生成通道登记并验证 JSDoc `@param` 为 `Role`、唯一 `@example` 为 `const ref = cad.topo('face', pad, { type: 'named', name: 'top' })`，绝不含 `'edge:'` 前缀或字符串 role）；`naming/types.ts` 的 `TopoRef` 替换为运行时 `TopoKey` 别名、`FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef` 改窄化别名、移除旧 `DerivedFaceTopoRef` 出持久联合（`topology/naming/index.ts` 导出整理避免与 `journal` 子路径重复冲突导出同名不同类型）；`faceRef`/`edgeRef` 按 journal 唯一 `alive` 反查返回 `role` 为 `Role` 对象的运行时 `TopoKey`；按 §4.6.4 表迁移 `up-to.ts`/`extrude.ts`（`ExtrudeUpTo`）、`draft.ts`、shell 参数门、`step-pmi.ts`（`topoRefKey` 用稳定导出键、恢复走 `importTopoKey`）、`evolution-types.ts`/`evolution-query.ts`、`assembly/types.ts`/`entities.ts`（外部 JSON 载入边界 `importTopoKey`）、`ref-params.ts`、`topo-resolve.ts`、`cad-runtime/runtime.ts` 中的参数预检（如 `E_NO_FACES` 文案去掉旧 `faces` 写法）。**同步在同一提交内**完成 `docs/api-contract.md`、`docs/api-contract.zh.md` 对应章节与 `TopoErrorCode` 错误码章节更新并跑 `npx tsx scripts/verify-translation-pairing.ts --write docs/api-contract.md` 更新 `.i18n.yaml`（文档不单独提交）。把仓内约 61 个硬编码 `origin:'sN'` 测试文件按语义改写为 `'var:'` origin + 结构化 `Role`（纯解析测试）或 `cad.topo`（脚本集成测试），保留少量 `sN` 抛 `E_TOPO_ORIGIN_LEGACY` 的专门负向断言。
- [ ] **P3.3 同步改前置门禁与 `fillet`/`chamfer` 边输入归一化**：先改 `assertFilletParams`（`fillet.ts:61`，去掉 `:101-104` `faces` 硬绑）与 `assertChamferParams`（`chamfer.ts:59`），放行 `role` 为 `Role` 对象的运行时 `TopoKey` 和 `role` 为非空字符串的外部 `ExportedTopoKey`（在 `resolveEdgeInputsToHandles` 入口统一经 `importTopoKey`/运行时校验归一），拒绝旧 `{faces}`；实现 `resolveEdgeInputsToHandles` 并接入两个 `brep` 入口（确保前置断言与解析归一顺序一致）；删除裸 number 强转分支与误导性 hint；显式 `allowOrdinals` 下单独处理 1 基 number；`edges` 参数类型与 JSDoc `type:` 同步后重跑 `gen-api-dts.ts`；在 `packages/core/test-d/` 更新 `edges` 参数类型覆盖与旧 `{faces}` 负向测试；L1/L2 覆盖测试补齐 `topo` 的 `kind`/`origin`（Shape 变量、合法/非法/带引号变量名/`var:` 字符串各分支）/`role`（全部 8 种 `Role` 变体合法用例、各结构非法字段负向用例、字符串 role 被拒负向用例）以及所有新增导出/导入边界函数的参数调用点。
- [ ] **P3.4 升级跨 worker 命名行、切换 `cad.evolution` 并直接删除旧 `roleTable` 投影路径**：将 `FaceNaming`/`EdgeNaming`/`PartNaming` 改为 §4.7.1 schema（`topoKey: TopoKey | null` 持有 `Role` 对象）并新增 `VertexNaming`（同步 `vertexNaming` 字段），改 `build-naming.ts` 与 `captureTopoRef`，同步迁移 `cad-runtime/runtime.ts` 及全部消费 `PartNaming`/`EdgeNaming.faces`/`FaceNaming.origin` 的内部代码与测试，跑真实 `structuredClone`/`postMessage` 往返测试并断言 `role` 保持对象类型且嵌套结构完整；`cad.evolution` 改为只投影根 `topoJournal.lastOp`（空快照不返回上一次 op 的旧 `lastOp`），`history` 仅留运行时非 JSDoc 别名，删除 `lineage` 函数别名（同步从符号表生成面更新）；删除内部 `roleTable` 读取旁路与 P2.5 临时影子对拍代码，确认内部选面选边只走 `resolveTopoKey`。
- [ ] **P3.5 内核口径、旧测试卫生与 L1/L2 覆盖验证**：在 OCCT 上跑全部新增/受影响测试（本机按包/文件单步跑，不全量连跑；硬门）；`smlib` 上只跑 `hasRoleSupport` 为 `true` 的用例，其余断言抛 `E_TOPO_NO_ROLE_TABLE`（`no-tracking`）或 `E_TOPO_NOT_FOUND` 且不伪造 role；`brepkit` 相关命名/引用用例删除或登记进 `scripts/skipped-tests-baseline.json`（跑对应 baseline 守卫验证）；`_test-kernels` 对拍归 nightly 口径；所有故意报错测试 spy `console.error`/`console.warn` 并断言，stderr 零泄漏；运行 `node scripts/check-api-test-coverage.ts --package=packages/core`（单步守卫）确认 `topo`、新增导出/导入函数及所有新参数 L1/L2 达标。

### 阶段 P4：视图拾取桥与旧载体彻底清理（无运行时兼容壳）

- [ ] **P4.1 实现带快照令牌的视图拾取桥 `view-bridge.ts`**：按 §4.7.2 实现 `topoKeyToReferenceId` / `referenceIdToTopoKey`（入参/返回均为运行时 `TopoKey`、`role` 为 `Role` 对象；含进程内 `WeakMap` 快照令牌与 refId 发放归属注册表、LRU/弱引用清理），基于 faijs 内部拓扑与显示 mesh 对应数据，不写外部拓扑。测试覆盖：点选视图边转 `TopoKey` 传给 `cad.fillet` 选中同一条边；**shape 重算生成新 Shape 后，拿旧 `refId` 调 `referenceIdToTopoKey(新Shape, 旧refId)` 即使新 shape 边数充足也返回 `undefined`**；`split` 边或非追踪元素双向桥返回 `undefined`；worker 侧桥 + 主线程只传纯数据 RPC 调用测试通过。
- [ ] **P4.2 彻底删除旧 `LineageGraph` 解析链与旁挂表（Q5 选 B，不保留薄兼容层）**：先 grep `packages/` 确认内部消费者已全部迁移（对外跨仓影响在 PR 描述中显式列为 breaking change 并在转换器仓后续计划中对接），删除 `lineage.ts` 的 `nodeConsuming` 反查与 `outputTables`/`outputTablesByPart`/`tablesByShape` 旁挂在实体解析中的作用（`LineageGraph` 文件若已无任何内部/公开保留价值则整文件删除，不留“只作诊断但还双写”的半吊子状态）；删除 `slot.faceEvolution`/`evolutionSource`/`slot.evolution` 旧冗余写入与 `LineageValue` 混型（若 `cad.evolution` 仍需演化数据结构，收敛为单一由 `topoJournal.lastOp` 提供的新快照类型）；删除 `lineage-resolve.ts` 的 `?? [o]` 路径、`migrate.ts` 中运行期旧 `migrateTopoRef`/`migrateRole` 自动调用链（`migrateLegacyRefs` 与 `legacyRoleToRole` 仅作显式离线工具保留，测试覆盖“给编辑后源码/无源码时不按行硬猜进 `unmigrated`”及旧字符串 role 无精确映射进 `unmigrated`）。加静态守卫测试或分层规则检查：`topology/journal/**` 与 `resolve-topo-key.ts` 禁止 import `LineageGraph` 或打分模块。
- [ ] **P4.3 常设文档与清单最终核对（不单独提交任何文档）**：确认 `docs/api-contract.md`/`.zh.md`/`.i18n.yaml`（含运行时 `topo`/`role` 均为结构化对象、`Role` 八种变体结构规范、角色不含 `kind` 重复字段或 `edge:` 前缀、仅外部导出/导入 JSON A 边界使用 `role: string` 的 `ExportedTopoKey` 与 `encodeRole`/`decodeRole`/`exportTopoKey`/`importTopoKey`、跨 worker `structuredClone` 直传 `Role` 对象、变量 origin 两种合法来源与匿名 `noTracking`、`cad.topo` 的 Shape 标识符 vs 字符串 `originKey` 规则、`originKey` 强制冒号与运行内唯一性、`renameOriginInSource`/`renameOriginInRefs`/`renameOriginInExportedRefs` 重命名职责、无 `stmt:` 路径、`role` 无几何值、`instance` 定义槽位下标语义、多输入同源 `split` 规则、OCCT 优先 / brepkit 不支持 / smlib 有限支持口径、全部新旧 `TopoErrorCode`）已随 P3 对应代码提交同 commit 入库；`docs/ops-api-inventory.md` 若涉签名变化按其生成命令重新生成（生成文件改动同样与代码同提交）。本节点只在单步执行 `npm run doc-sync`（单步跑，需要 dist 时只先单步构建必要包）并检查文档与代码同提交归属，不新起独立文档提交；常设文档正文自包含陈述规则，不引用 `docs/plans/` 路径。

### 阶段 P5：单步本地验证、版本升级与双远端推送/GitHub CI 核验

- [ ] **P5.1 本机单步验证（严禁整条 CI profile）**：在本机（8G/2 核）只逐项单步执行，每步通过后再走下一步，哪步错只修哪步、只重跑那步：① `npm run lint`（若过重按 `scripts/lint-all.mjs` 支持的 target 分组单跑）与 `node scripts/check-ghost-deps.mjs`、`node scripts/check-workspaces-order.mjs` 等守卫逐项跑；② `npm run typecheck`（若内存不足按 `scripts/typecheck-all.mjs` 的单个 tsc job 或 `--concurrency=1` 单步执行）及类型测试 tsc job；③ 必要包构建（core 等，串行）；④ `npm run test -w @faicad/faijs`（串行/限制并发 `--maxWorkers=1` 或按测试目录拆小批跑）与 `npm run test -w @faicad/faijs-tests` 中受影响测试文件单跑；⑤ `npm run doc-sync`、`node scripts/check-api-test-coverage.ts --package=packages/core`、`node scripts/gen-type-tests.mjs --check`、`node scripts/check-lockstep.mjs` 各守卫单跑；⑥ `node scripts/pack-smoke.mjs --structure-only` 或打包结构单步检查（隔离安装完整 pack-smoke 若内存占用大可放到强机器/GitHub CI 跑并如实记录）。**不在本机执行 `node scripts/ci.mjs --profile=static` 或 `--profile=pr-fast` 整条流程**；完整 `static` / `pr-fast` profile 交由强机器或 GitHub CI 完成。提交前按推送纪律先 `git pull --rebase gitcode main`（rebase 后重跑受影响的单步测试），代码与对应文档放同一 commit，commit message 用英文 conventional commits。
- [ ] **P5.2 版本升级（如需发布 npm 供转换器联调）**：严格只运行 `npm run set-version -- <MAJOR.MINOR.PATCH>` 与 `node scripts/check-lockstep.mjs`（单步），禁止手改任何 `package.json` 的 `version` 或 `@faicad/*` range；因本方案删除/变更公开 `TopoRef` 等导出（Q5 无兼容拍板），版本升级时必须在 release/PR 说明中明确列出 breaking changes。发布前单步阅读并遵循 `.agents/skills/faijs-npm-publish/SKILL.md`（npm 只发布 `@faicad/faijs` 与 `@faicad/faijs-all` 两个包，其余 publish-frozen 不动）。若不立即发布 npm，则只提交代码并在下游联调仓记录所需的最低 faijs 版本与 commit。
- [ ] **P5.3 每次提交后立即推双远端并核验 GitHub CI**：每次 commit 后先执行 `git pull --rebase gitcode main`，随即立即推送 `gitcode`（`main` 或对应分支），并同步推送 `origin`（GitHub）对应分支，确认两远端该分支 commit 哈希一致（绝不把 commit 留在本地过夜不推 gitcode）。随后用 `gh run list --repo Faicad/faijs --branch main` / `gh run watch --repo Faicad/faijs <run-id>` 查看 GitHub CI 状态；若 GitHub CI 失败，在本地用**对应单步测试/单步检查**复现并验证修复（不靠反复重跑 CI 猜 bug，也不把失败测试标记成 skip），修复 commit 同样立即双推，直至 GitHub CI 全绿。

---

## 6. 验收判据汇总

| 维度 | 硬性判据 |
|---|---|
| 身份正确性与统一抛错 | 持久解析路径零几何打分、零 hint fallback、零 `try/catch` 重选边；解析失败一律抛 `TopoRefError` 且 `code` 精确区分：`E_TOPO_NO_ROLE_TABLE`（noTracking）、`E_TOPO_NOT_FOUND`（未找到）、`E_TOPO_DELETED`（墓碑）、`E_TOPO_AMBIGUOUS`（split 未展开）、`E_TOPO_UNKNOWN_KIND`、`E_TOPO_ORIGIN_LEGACY`、`E_TOPO_ROLE_INVALID`；旧 `sN` origin 运行期不翻译、不建 `StmtId↔FeatureOrigin` 映射 |
| 运行时 `topo`/`role` 结构化 | 运行时 `TopoKey` 恒为 `{ kind, origin: string, role: Role }` 对象，`role` 在任何账本条目、查询返回、`cad.topo` 返回值中都是 `Role` 对象（测试断言非 string）；`cad.topo` 第三参传字符串 role 当场抛 `E_TOPO_ROLE_INVALID`；`resolveTopoKey` 内部只做结构化 `Role` 规范化与查表，不 parse 角色字符串、不拼接角色字符串 |
| 角色无 `kind` 重复前缀 | `Role` 所有变体均不含 `kind` 字段，不含 `'edge:'`/`'face:'`/`'vertex:'` 前缀字符串；文档与 JSDoc 示例无 `cad.topo('edge', b, 'edge:...')` 写法；box 棱角色为 `{ type:'adjacent', faces:[两面局部 Role] }` 直接表达邻接关系 |
| 导出/导入边界隔离 | `ExportedTopoKey` 类型为 `{ kind, origin: string, role: string }`，与运行时 `TopoKey` 在 TS 类型上明确区分（有 `.test-d.ts` 正负向测试）；`encodeRole`/`decodeRole`/`exportTopoKey`/`importTopoKey` 只在导出/导入边界调用；外部 A JSON 对象可直接传给 `fillet`/`chamfer`（op 边界经 `importTopoKey` 自动转一次运行时对象）；跨 worker `PartNaming` 经 `structuredClone`/`postMessage` 直接传运行时 `TopoKey` 对象树且 `role` 保持对象不转字符串 |
| `origin` 两来源与匿名规则 | 持久 `origin` 字符串只有 `'var:<变量名>'` 与合法 `originKey` 两种；删除 `stmt:` 生成与解析路径；匿名内层调用（无 `originKey`）产 `noTracking` 临时 shape 不伪造 origin；`originKey` 强制含命名空间冒号、禁 `var:`/`stmt:` 前缀、同运行内被无关谱系重复占用抛 `E_TOPO_ORIGIN_REBIND`；内联 `cad.box(..., { originKey: 'base:x' })` 可作为稳定父链供外层派生角色引用 |
| 变量名约束与语法兼容 | 同名变量无关 op 重赋值静态报 `E_ORIGIN_STATIC_REBIND`（仅限语法已放行 RHS），动态非派生重绑定运行时抛 `E_TOPO_ORIGIN_REBIND`；不抢占 `a = b` 的 `E_STATEMENT` 和循环的 `E_CONTROL_FLOW`；跨函数局部同名变量静态不误杀，但无关 birth 谱系同 `origin` 合流抛 `E_TOPO_ORIGIN_REBIND`；无独立 `originKey` 的绑定点重复执行第二份起 `noTracking`，显式不同 `originKey` 正常发放；`splitByPlane` 未接入支持前即使解构也 `noTracking`；`Role` 嵌套对象字面量传参在 `check` 与执行后端一致 |
| 变量重命名自动全改 | 变量改名流程同时执行 `renameOriginInSource`（作用域安全 AST 标识符重命名，脚本内 `cad.topo` 的 Shape 入参标识符同步更新且不误改字符串字面量/遮蔽变量）与 `renameOriginInRefs`/`renameOriginInExportedRefs`（运行时对象树或外部 JSON 列表的顶层 `origin` 及嵌套 `Role` 树内所有 `TopoKey.origin` 全改；只精确匹配 `'var:'+oldName`，不误改无关 originKey，不做正则替换） |
| `cad.topo` 防错契约 | 脚本内 JSDoc/手册唯一标准写法 `cad.topo(kind, origin, role)`，返回 `{ kind, origin, role }`（`role` 为规范化 `Role` 对象）；第二参传变量标识符（Shape）时当场查该 Shape journal：noTracking 报 `E_TOPO_NO_ROLE_TABLE`、无此角色报 `E_TOPO_NOT_FOUND` 并附真实角色候选摘要（不自动选）、同角色多 origin 报 `E_TOPO_AMBIGUOUS`；第二参传字符串一律按 `originKey` 校验（`'pad'` 无冒号、`'var:pad'` 字符串均抛 `E_TOPO_ORIGIN_INVALID` 并给去引号提示）；`role` 结构非法或不符合 `kind` 允许组合抛 `E_TOPO_ROLE_INVALID`，复杂派生角色直接嵌套 `TopoKey` 对象无需手拼编码 |
| 角色稳定性与编码规模 | 插空行/格式化/链展开换行后 `'var:'` 与 `originKey` 不变；修改上游 dressup 半径或 pattern 间距后指向未变边或派生边的 `TopoRef` 仍指同一拓扑实体；`Role` 嵌套的是对象而非字符串，规范化固定字段顺序使 `JSON.stringify` 唯一确定；导出串 `encodeRole` 无多层转义爆炸，链深 20 长度 O(d) 线性，且不含当前实体 `kind` 前缀；派生角色超 64 层嵌套防御性拒绝 |
| 角色分裂与多输入语义 | 拓扑 1→N 分裂默认 `split` 报 `E_TOPO_AMBIGUOUS` 不盲选一条，仅显式 `expandSplit:true` 返回全部句柄；`union(a, translate(a))` 同源同 key 明确合并为 `split`（不伪称不撞 key、不静默挑第 0 个输入），异源同名合流抛 `E_TOPO_ORIGIN_REBIND`；`pattern` 用 `{ type:'instance', base, index: 0基定义槽位 }`（含实例 0），实例减少旧引用精确报 `E_TOPO_NOT_FOUND` |
| 历史映射与解码健壮性 | 多输入映射严格按 `(inputIndex, inOrdinal)` 分桶不串 A/B；`*Indexed` 解码按目标 kind（4/6/7）过滤；解码失败或所需 hash 通道不可用进入诚实 `noTracking`/通道不可用，不写成 `deleted` 墓碑也不 `?? [old]` 透传；`unchanged` hash 匹配禁用于 smlib `ordinalHash` 跨 op 通道；无 `*WithHistory` 的基础体/直拉伸走显式 `createBirthJournal` 出生建账，不硬套输入序号传播 |
| 唯一账本与无旧兼容壳 | 内部写入只写 `topoJournal`（条目自持 `role` 对象，从不反解析 Map 桶键）；overlay 单层查找先活 delta 后 `removed` 墓碑、命中墓碑立即终止父链查找，`compact` 保留墓碑；`lastOp` 只读根自有字段不继承旧 op 快照；内部消费者全部直连 journal 后彻底删除 `LineageGraph` 解析反查、旁挂 `roleTable` 与长期投影（无薄运行时兼容壳） |
| 前置门禁与下游消费收口 | `assertFilletParams`（`fillet.ts:101-104` 旧 `faces` 硬校验已移除）与 `assertChamferParams` 放行新扁平 `TopoKey`/`ExportedTopoKey` 并拒绝旧 `{faces}`；`upTo`/`draft`/shell/`step-pmi`/`evolution-*`/`assembly`/`ref-params` 全部改用新运行时 `TopoRef` 且构造处不再伪造 `minimalHint()`；`captureTopoRef` 直接取命名行上的 `topoKey` |
| 视图桥快照防错配 | 不改 `ReferenceId` 字符串格式；桥注册表校验快照 token 与 Shape 身份，`shape` 重算后旧 `refId` 必返回 `undefined` 不选新 shape 同序号边；反向解析只返回唯一 `alive` 非 `split` 的运行时 `TopoKey` |
| 内核口径 | OCCT 上全部新增/受影响用例通过（硬门）；smlib 仅在实测非集合差或构造映射支持项上通过，集合差跨 op 通道 `hasRoleSupport` 为 false 且精确报 `E_TOPO_NO_ROLE_TABLE`；brepkit `hasRoleSupport` 恒 false，相关用例移除或按 baseline 登记 skip |
| 导出、测试与 CI 纪律 | `./topology/journal` 子路径与 `gen-type-tests` 生成一致，`api.d.ts`/符号表/`api/generated` 由生成器更新；L1/L2 参数覆盖、`.test-d.ts` 正负向、stderr 零泄漏达标；本机只单步验证不跑整条 CI profile，完整 profile 由强机器或 GitHub CI 通过；所有文档改动与对应代码同 commit（零独立文档提交），每次提交后先 `git pull --rebase gitcode main` 再立即推 `gitcode` 并同步推 `origin`，GitHub CI 全绿 |

---

## 7. 已拍板的决策与执行约束（全部已拍板，无待定项）

> 以下口径均已由用户明确拍板，实施与评审不得再擅自改回旧方案：

1. **内核口径（已拍板）**：OCCT 优先为唯一完整目标；`brepkit` 不再支持；`smlib` 有限支持（缺可靠非集合差历史即诚实 `no-tracking`）。
2. **origin 来源与匿名规则（已拍板）**：origin 采用左值变量名（存储 `'var:<变量名>'`）并由 faijs 限制同名变量绑定无关谱系（静态 S3/合流异源校验/运行时派生判定）；显式 `originKey` 为另一独立来源（强制命名空间冒号、禁 `var:`/`stmt:` 前缀、运行内无关占用报错）。**既无左值变量也未传 `originKey` 的匿名中间 shape 只保留当次几何句柄并标记 `no-tracking`，不发持久身份标签**——原方案的 `stmt:<index>/chain:<depth>` 三级兜底整体删除。
3. **脚本构造入口与外部交换分离（问题 2 拍板选 B）**：脚本内（尤其 AI 生成代码）唯一标准构造入口为 `cad.topo(kind, origin, role)`，JSDoc 与手册只写该形式；`cad.topo` 中 `origin` 直接写**变量标识符本身**（传 Shape 对象，内部查真实 journal 校验并取真实 origin），**字符串一律视为显式 `originKey`**。外部交换与持久化 JSON 用扁平对象 A `{ kind: string, origin: string, role: string }`（TS 类型名 `ExportedTopoKey`），字符串 role 由导出边界生成、导入时先转回结构化对象。外部 A 可以直接传给 `fillet` 等 op（op 输入边界自动 `importTopoKey` 一次）。“AI 必须用 B”通过 JSDoc 唯一标准示例、API 手册和 AI 提示词约束落实，不增设未登记的 `check()` 字面量报错规则以免误伤外部 JSON 导入。
4. **运行时 `topo`/`role` 结构化与角色无 `kind` 重复（本轮用户明确拍板）**：
   - **语言运行时里 `topo` 和 `role` 都是结构化数据**——`topo` 是普通对象 `{ kind, origin, role }`，`role` 是结构化对象树 `Role`（8 种 `type` 变体），**只在导出到外部交换/持久化 JSON 时才把 `role` 序列化为字符串**；字符串编码与解析只放在导出/导入边界函数（`encodeRole`/`decodeRole`/`exportTopoKey`/`importTopoKey`），运行期查表、派生、改名全在 `Role` 对象树上做。跨 worker `structuredClone` 直接传 `Role` 对象树，不转字符串。
   - **`role` 内不重复外层 `kind`**：删除 `Role` 里的 `kind` 字段或 `'edge:'`/`'face:'` 类型前缀（明确否定 `cad.topo('edge', b, 'edge:bottom~front')` 这种写法），角色只描述角色本身含义（如相邻两个面、某类第几个、哪个父边的哪一侧）；派生角色需要引用父实体时，嵌套的是完整的 `TopoKey` 对象。
5. **变量重命名：自动全部改（问题 3 拍板选 A）**：宿主/UI 改名时必须同时用 `renameOriginInSource` 做源码作用域感知的 AST 标识符重命名（脚本里 `cad.topo` 的 Shape 标识符随之更新），并用 `renameOriginInRefs`（外部 JSON 列表用 `renameOriginInExportedRefs`）改写全部持久 `TopoKey` 的字符串 `origin` 及嵌套 `Role` 树内嵌套 `TopoKey.origin`；faijs 不做运行期自动猜测。
6. **实例槽位：按定义下标 `instance` 角色 + 过期 `not-found`（问题 4 拍板选 A）**：`pattern` 实例角色的 `role` 为 `{ type:'instance', base: 种子局部Role, index: instIndex }`，实例 0 也带 `index: 0` 的 `instance` 节点（导出字符串中的 `@inst:` 只是可选序列化格式细节，运行时一律用对象结构，不暴露字符串拼接）；`instIndex` 是 0 基**定义槽位序号**而非结果枚举序。改间距/角度不漂移；实例减少/槽位消失导致旧引用找不到时精确报 `E_TOPO_NOT_FOUND`，不把多实例身份强行塞成必须 `expandSplit` 才能区分的单集合。
7. **旧载体清理：选 B，不考虑兼容性（问题 5 拍板选 B）**：`LineageGraph` 内部反查、旁挂 `roleTable`、`slot.faceEvolution`/`evolutionSource`/`slot.evolution` 冗余与旧 `{faces}`/`sN` 持久解析不设长期只读投影或薄运行时兼容壳；内部消费者直接迁到 `topoJournal` 后删除旧代码，对外类型 breaking change 在版本与 PR 说明中明示。仅保留显式离线迁移工具 `migrateLegacyRefs`（要求原始执行时源码快照校验，无法可靠核实的进 `unmigrated`，绝不按当前行号硬猜）。
8. **继承与角色几何约束细则（锁定）**：角色只含固定名、拓扑序号、实例下标与嵌套 `TopoKey` 结构，禁止坐标/长度/矩阵等几何量值；实例 token 只用非负整数，取消任何 `'mirror'` 字符串特例；继承型 op 未传 `originKey` 时继承源 `(origin, role)`（`Role` 对象复用），传 `originKey` 时经 `rebaseJournalOrigin` + `mapRoleOrigin` 在对象树上整体重定位 origin 命名空间。
