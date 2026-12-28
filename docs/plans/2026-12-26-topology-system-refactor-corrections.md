# 2026-12-26 拓扑系统重构方案修正说明

本文件是 `docs/plans/2026-12-26-topology-system-refactor-plan.md` 的随行修正说明。原方案文件保持 680 行原版不改（`git hash-object docs/plans/2026-12-26-topology-system-refactor-plan.md` = `324b2224d7a9e49d8276a001b6b8cbb31323e2e7`；早期记录的 `28d3f799` 是该方案的初始**提交号**，不是文件哈希）；按用户要求，凡实现与方案原文不一致或需要补充实现口径的部分，统一记录在这里。当前执行依据已改为 `docs/plans/2026-12-27-topology-system-refactor-progress-handoff.md`（全面重写版）。

## 1. 数据结构与角色口径

- `TopoJournal.removed` 保持单一 `ReadonlySet<string>` 字段，但墓碑键编码为 `${kind}\0${origin}\0${roleIndexKey(role)}`，即把 `kind` 纳入墓碑键：face/edge/vertex 同 `(origin, role)` 的墓碑互不在同一键上，不会互相遮蔽。该编码仅用于内部键，不是外部交换格式。
- `Role` 的 `instance.base` 允许继续嵌套 `Role`（含嵌套 `instance`，用于多层阵列），`instanceRole` 构造器与 `normalizeRole` 均支持。`encodeRole` 使用标准 JSON 序列化，不存在 `@inst:` 等私有前缀分隔符。
- `ROLE_KIND_MATRIX`（`topology/journal/role.ts`）固定完整 8×3 允许/禁止表，未列出组合一律抛 `E_TOPO_ROLE_INVALID`：
  - face：`named` / `indexed` / `instance` / `fillet-face`（**不含** `adjacent`）
  - edge：`named` / `indexed` / `instance` / `adjacent` / `xsect` / `fillet-rim`
  - vertex：`named` / `indexed` / `instance` / `adjacent` / `incident`
  - 基数约束：edge 的 `adjacent.faces` 恰为 2 个不同面；vertex 的 `adjacent.faces` 至少 3 个不同面；`incident.edges` 至少 2 条不同边；`xsect.faces` 恰为 2 个且按 `topoKeyIndexKey` 判定不同的面 `TopoKey`（规范化后按 `topoKeyIndexKey` 升序排列）。
- 传播过程中任一 kind 的历史/hash 通道不可用、截断或出现不确定性时，整次 `propagateJournal` 输出退化为**显式 `noTracking` 空 journal**（空三表、空 `removed`、无 `parent`、无 `lastOp`，即“整次降级”而非“仅该 kind 通道不产 key”）：不造墓碑、不透传 parent、不按序号猜测继承。按 `(kind, inputIndex, inOrdinal0)` 预建 Map 桶（消除 O(N²) `.find`），固定优先级为 ① `deleted` → 写本层 `removed`；② `modified` 同 kind 目标 0 基 position；③ 以上皆无时的 `unchanged` hash 匹配，且仅在权威内容 hash 引擎（`occt`/`brepkit`）且输入/输出 hash 数组长度与 `getSubShapes` 数量一致时启用；0 命中写墓碑、1 命中 `alive`、≥2 命中 `split`，**禁止 `?? [old]` 透传**。角色去重统一用 `sameRole` 结构相等，禁止 `===` 引用比较。
- 传播中的刚性变换优先使用 `identityByOrdinal`，避免平移/旋转改变子形状 hash 后被误判为墓碑（R2/R3 将改由 `*Indexed` 原生历史提供精确映射）。
- 多输入合并先物化为**唯一扁平 `parent`**（不保留多条并列 parent 链）：同源 birth 谱系同 `(origin, role)` 合并 ordinals（1→`alive`、≥2→`split`、0→`removed`）；`relatedBirths` 与 `claimOriginKey` 均按祖先 birthId 闭包判定同谱系（允许同一根的兄弟分支合流），无关谱系复用同一 `origin` 抛 `E_TOPO_ORIGIN_REBIND`。`createBirthJournal` 先做 `isRuntimeOrigin` 校验并规范化 entries，确认可产出有效追踪后才 `claimVariableBindingOrigin`/`claimOriginKey`——产出 `noTracking` 的分支不消耗绑定名额。
- `rebaseJournalOrigin(journal, originKey)` 重定位契约（评审契约 7）：把 journal 内所有实体、嵌套 `Role` 内 `TopoKey.origin` 及墓碑 origin 统一映射到目标 `originKey`；映射后落入同一 `(originKey, normalizedRole)` 桶的多个原 key 合并 `ordinals`（去重并升序排序），合并后 `ordinals.length > 1` 置 `state='split'`，长度为 1 置 `'alive'`，不抛 `E_TOPO_ORIGIN_REBIND`。
- `TopoJournal.lastOp` 类型收敛为 `JournalLastOp { readonly op: string }`（不再是 `unknown`），仅由根 journal 持有、不由子层继承。**实测更正（R0）**：当前 `lastOp` 仅作 `{ op }` 门禁，`evolutionOf`（`packages/core/src/topology/evolution-query.ts`）返回的全部 records 仍来自旧 `getSlot(shape).evolution` 快照（`buildEvolutionSnapshot` 依赖 `inputRoleTable`/`faceEvolution`/`minimalHint`），并非由 journal 独立提供；真正由 journal 提供快照在 **R4.4** 完成，完成前不得删除 `slot.evolution` 双写。
- `fillet-rim.side` 的比较口径与方案 L284 字面不同（评审硬 4）：`roleIndexKey` 只接收 `Role` 参数，代码（`api/internal/topo-tracking.ts` `filletRimRoles`）比较的是两个邻面局部 `role` 的 `roleIndexKey`（不含 `origin` 和 `kind`，因此 origin 字符串不影响左右侧分配）；仅当恰好有 2 条候选边界边且 `k0 !== k1` 时字典序小者记 `'a'`、大者记 `'b'`，`k0 === k1` 或边界边数不为 2 时一律记 `'rim'`。

## 2. Origin 与运行时约束

- 校验函数分为两个明确入口（评审硬 5）：
  - `assertValidOriginKey(origin)` 校验显式 `originKey`：长度 1–128、无控制字符、以 ASCII 字母开头、必须含 `:`、字符集 `[A-Za-z0-9._:-]`，禁止以 `var:` 或 `stmt:` 开头；失败抛 `E_TOPO_ORIGIN_INVALID`。
  - `isRuntimeOrigin(origin)` 校验运行时 origin：为 `var:<合法 JS 标识符>`（支持 Unicode 标识符起始字符及 `_`/`$`）或能通过 `assertValidOriginKey` 的显式 `originKey`；`stmt:` 前缀、无冒号裸名（如 `pad`）、`var:` 后非法标识符（如 `var:1bad`）一律返回 `false`。
- `importTopoKey` 与 `normalizeTopoKey` 以及 `normalizeRole` 对嵌套 `Role` 内 `TopoKey.origin`（如 `fillet-rim.parent`、`xsect.faces`）统一执行 `isRuntimeOrigin` 校验；非法时抛 `E_TOPO_ORIGIN_INVALID`，裸 `sN` 形态抛 `E_TOPO_ORIGIN_LEGACY`。脚本 `cad.topo(kind, origin, role)` 的 `origin` 参数按显式 `originKey` 规则处理。
- 同一绑定点在单次运行内首次出生可占用 `var:<name>`；再次执行同一绑定点的无显式 `originKey` 出生返回 `noTracking`，不抛 rebind 错。显式 `originKey` 由运行内占用表按 birth 谱系判定：同谱系派生允许，无关谱系复用抛 `E_TOPO_ORIGIN_REBIND`。
- `runCode` 全量重置时同时清空 origin 占用表与根 origin 绑定栈。
- 运行期 `role` 只接受结构化 `Role` 对象，直接给 `normalizeTopoKey` 或 `resolveTopoKey` 传字符串 role 抛 `E_TOPO_ROLE_INVALID`。`encodeRole`/`decodeRole`/`exportTopoKey`/`importTopoKey` 仅用于外部导出/导入边界（评审契约 9）：内部运行时错误诊断（`api/topo.ts` 候选列表）使用 `roleIndexKey` 格式化角色，不调用 `encodeRole`。
- `originKey` 已加入 box / cylinder / cone 的 options schema 与未知键白名单；extrude/revolve/fillet/chamfer 从参数对象读取 `originKey`；`extrude` 的 `originKey` 已加入 `ExtrudeOptions` 与 `EXTRA_KNOWN_OPTION_KEYS`；`loft` / `sweep` 的选项新增可选 `originKey`（直接 API 调用显式给出；脚本面缺省取根绑定名）。

## 3. 错误码与 `edgeRef` / `faceRef` 边界口径（评审硬 6、契约 11）

- 边槽位收到 `kind: 'face'` 属于「合法已知 kind 与参数上下文不匹配」，不抛 `E_TOPO_UNKNOWN_KIND`（后者保留给非法 kind 字面量）：`toRuntimeEdgeTopoKey(item, opName = 'fillet')` 在 `fillet` 下抛参数校验错误 `E_FILLET_BAD_EDGE_REF`，在 `chamfer` 下（`opName: 'chamfer'`）抛 `E_CHAMFER_BAD_EDGE_REF`。`resolveEdgeInputsToHandles` 调用时透传对应 op 名。
- `faceRef(shape, faceOrdinal)` 与 `edgeRef(shape, edgeOrdinal)`（参数为 **1 起**面/边序号）返回运行时 `TopoKey`（`role` 为 `Role` 对象，无 `hint`/`faces` 字段）：
  - 非 BREP / mesh 形状抛 `E_TOPO_MESH_UNSUPPORTED`。
  - 形状无 `topoJournal` 或 journal 为 `noTracking` 抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`）。方案 L470 行内简写「找不到（含无 journal）抛 `E_TOPO_NOT_FOUND`」与方案 L580/L648 错误码表冲突，实现以错误码表为准。
  - 序号越界、或形状有追踪但 `ordinals` 无该序号归属抛 `E_TOPO_NOT_FOUND`。
  - `split` 的准确语义是**一个 key 对应多个 ordinal**（`TrackedEntity.ordinals` 多值、`state: 'split'`），不是「一个 ordinal 对应多个 key」。当传入序号落在某个 `split` 条目的 `ordinals` 中时，无法产出单值持久引用，抛 `E_TOPO_AMBIGUOUS`（`findByOrdinal` 反查同样按歧义拒绝）。

## 4. 算子接入状态与过渡口径

- **R0 止损后的真实算子清单（取代此前“全部已接 journal”的失实表述）**：
  - 已删除 `propagateJournal` 的 `defaultRoles` 选项及 `indexed(kind, ordinal)` 自动兜底分支；`fillet`/`chamfer`/`shell`/`fai_drill` 不再产出 `base:'face'|'edge'|'vertex'` 的序号伪角色，缺精确通道时按 §3 红线 2 整次降级为显式 `noTracking` journal。
  - 真实出生/继承可用：`box` / `cylinder` / `cone` / `sphere` / `wedge` / `torus` / `ellipsoid` 的语义出生账；`translate`/`rotate`/`scale`/`alignTo`/`locate`/`place`/`copy`/`clone`/`mirror` 的 `identityByOrdinal` 刚体继承（其中 `scale` 非均匀与显式 `originKey` rebase 待 R2 收口）。
  - 仍待 R3 实证构造序号基准：`extrude`/`pad`、`revolve` 的语义 `indexed` 角色（当前边/顶点序号源自输出枚举计数器，未证明与 0 基草图轮廓段号一致，见 `api/internal/topo-tracking.ts` `buildExtrudeBirthJournal`/`buildRevolveBirthJournal`）。
  - 布尔：`union`/`subtract`/`intersect` 与 `cad.boolean` 共用 `attachBooleanJournal`（`lastOp.op = 'boolean'`）；`xsect`/`incident` 中同 origin 不同 role 的合法交线误跳过与角色引用比较已按 R1.3 修复（改用 `sameRole`），`unify: true` 结果现挂显式 `noTracking` journal（无 `lastOp`；`boolean.ts` 不再在 unify 之后覆盖该 journal）。
  - **R0 主动撤除伪身份**：`loft`/`sweep`（原 `buildOrdinalBirthJournal` 按输出数组下标造 `<op>-face/edge/vertex:i`，已删除）、`linearPattern`/`circularPattern`/`gridPattern`/`rectangularPattern`/`mirrorJoin`（原 `buildPatternJournal` 用质心最近邻 + `label` 正则猜 replica/seed，已删除）——以上 7 个 op 在 R3 拿到精确构造/槽位映射前统一挂显式 `noTracking` journal。
  - `fillet`/`chamfer`/`shell`/`fai_drill`：仍以 `faceEvolution`（仅 face 通道）+ hash 匹配传播继承角色，边/顶点未按 `*Indexed` 原生历史精确传播；在 R1 完成 OCCT 历史 go/no-go 实证、R3.5/R3.6 接入前，相关非精确路径不得发持久角色。
- `sphere`：单球面面角色 `named('surface')`，相邻两面以上的边得 `adjacent`（seam 边无角色）；`torus`/`ellipsoid`：单面面角色 `named('surface')`；`wedge`：六向面 `named`、边/顶点 `adjacent`（顶点 ≥3 邻面）。支持表 `RULES` 已同步 `sphere`/`wedge`/`torus`/`ellipsoid`/`shell`/`fai_drill` 条目。
- 布尔结果新增交线边 `xsect`（parent 两面 `TopoKey`）；新交点按 `incident` 关联可区分的非 seam 边 key（至少 2 条）。若邻面缺失 role，该新边不赋 role。
- 圆角/倒角生成 `fillet-face(parentEdgeKey)`；新边界边按 §1 的 `fillet-rim` 规则赋 `'a'|'b'|'rim'`。**实测更正（R0）**：`generatedFilletRoles`（`api/internal/topo-tracking.ts`）当前仅以 `parentEdgeKeys.length === generatedOrdinals.length` 作判据按下标配对，数量相等不能证明拓扑一一对应；R3.5 改为仅在内核精确因果通道（`*Indexed` 历史）支持时才赋 `fillet-face`，否则不生成派生角色。
- 尚未接入 journal 的算子（实测仍无 journal / 显式 `noTracking`）：`drill`、`pocket`、`punchHole`、`loftAdvanced`、`sweepRaw`、`offset`、`draft`、`splitByPlane`、`split`、`boss` 等；对其调用 `faceRef`/`edgeRef` 抛 `E_TOPO_NO_ROLE_TABLE`。实测依据：`drillBrep`/`pocketBrep` 走 `kernel.cut` 无历史通道，`splitByPlane`/`offset`/`draft` 走 `withResultRoles(..., 'reconcile')` 只产旧 `roleTable`，`journalOfShape` 为 `undefined`（R1.3 已提供统一 `setUntrackedJournal(shape)` helper 并接入 `extrude`/`revolve`/`shell`/`boolean unify`/`import_brep`/`import_step`/`finishModelImport`/`fromMesh` 等路径；上述剩余算子仍待 R3 接入，属后续波次待办）。`splitByPlane` 按原方案 L653 口径保持「即使解构也不发放持久 key」。
- **实测更正（R0）**：`fillet`/`chamfer` 的 `{ faces }` 边输入兼容分支与 `edgeRef`/`faceRef` 的 `legacyEdgeRef`/`legacyFaceRef` 回退**已删除**；仍在的是旧 `TopoRef`/`FaceTopoRef` 类型、`roleTable`/`LineageGraph` 内部消费链与 `slot.evolution` 双写（R4/R5 硬切）。`fillet`/`chamfer` 优先消费运行时 `TopoKey` 与外部 `ExportedTopoKey`。`cad.history` 保留为 `cad.evolution` 的运行时非 JSDoc 别名；`cad.lineage` 已从命名空间与符号表删除。

## 5. 视图拾取桥（评审契约 12 与 P4）

内部模块 `packages/core/src/topology/journal/view-bridge.ts`（不在公开 `./topology/journal` 子路径导出）：

- 每个 Shape 快照首次入桥分配进程内 `snapshotToken`（`WeakMap<Shape, token>`），不写入 `ReferenceId`，不持久化。
- **桥绝不自造任何 `ReferenceId` 格式**（遵守 `AGENTS.md`「上层应用不准自己写拓扑」「拓扑必须和显示拾取 mesh 一一对应」红线）。显示 ID 只能来自 faijs 自身的显示行表：
  - 显式注入：`registerShapeDisplayRows(shape, rows)` 手动绑定 `kind + origin + roleIndexKey` → `ReferenceId`。
  - 真实运行时表注入：`registerSelectorRuntimeDisplayRows(shape, runtime)`（`runtime` 为 `topology/build-selector-runtime.ts` 的 `SelectorRuntime` 或 `buildSelectorRuntimeMaps` 产物），从 `faceReferenceByRowIndex` / `edgeReferenceByRowIndex` / `vertexReferenceByRowIndex` 提取真实 `Reference.id`（Map 的 0 基 `rowIndex` 即 `ordinal0`），同时覆盖 face/edge/vertex 三个通道（补齐了 Shape 仅有 `faceRanges` 面分组时边/顶点显示行来源的问题——数据源由 `SelectorRuntime` 三张行表统一提供）。
- `topoKeyToReferenceId(shape, occurrenceId, key)` 在 journal 存在、非 `noTracking`、key 为唯一 alive 单 ordinal **且已绑定显示行**时返回真实 `ReferenceId`；未绑定显示行时返回 `undefined`（不生成兜底字符串）。
- `referenceIdToTopoKey(shape, refId)` 校验登记记录存在、`ownerShape` 严格等于入参 Shape 且 `snapshotToken` 一致；shape 重算产生新对象后旧 `ReferenceId` 立即返回 `undefined`。反向解析只接受能唯一对应单个 alive key 的显示行；split/未追踪/越界返回 `undefined`。

## 6. 本轮 P3 收敛进展与明确未完成项

本轮已完成并验证：

- `faceRef`/`edgeRef` 切换到返回运行时 `TopoKey`（返回契约 BREAKING CHANGE，已更新 `scripts/api-surface-snapshot.json` 并在提交信息声明）。`resolveTopoRef` 参数类型扩为 `TopoRefInput`（联合旧 `naming` `TopoRef`、运行时 `TopoKey`、`ExportedTopoKey`），`ResolutionContext` 增加可选 `journal`/`shape`，由 `buildShapeResolutionContext` 填充；`resolveDurableInput` 把 journal 的 0 基 `ordinals[0]` 转为上下文一致的 1 基 `ordinal`。
- 消费方半迁移（实测口径统一）：`upTo`（`extrude` / `drill` / `pocket` / `punchHole` / `fai_drill`）、`shell.openFaces`、`draft.faces`、`fai_drill.face` 及 `resolveFaceGeometry` 已能消费运行时 `TopoKey`（经 `resolveTopoRef`），但旧 `FaceTopoRef`/`hint` 分支未删，属半迁移；`resolveFaceGeometry` 中持久 `TopoKey` 跳过旧 `roleTable` 旁路，且 R0 已从该路径摘除 `lineage-resolve` 回走推进器。`step-pmi`/`assembly`/`ref-params` 类型收口未完成。
- **相对旧 `FaceTopoRef` 的行为差异**：运行时 `TopoKey` 按方案不携带 `hint.center`/`hint.normal` 快照，因此 `upTo` 传入属于第三方实体的 `faceRef` 结果时必须显式提供 `baseFeature: <承载目标面的实体>`（旧 `FaceTopoRef` 自带 hint 时省略 `baseFeature` 也能求目标平面）。`extrude-upto.test.ts` 中两处跨实体 upTo 脚本已按此补充 `baseFeature: part0`。
- `PartNaming` 增加 `vertexNaming?: readonly { hint: VertexHint; topoKey: TopoKey | null }[]`，`faceNaming`/`edgeNaming`/`vertexNaming` 行恒带 `topoKey: TopoKey | null`（无 journal 时为 `null`）；`runtime.ts` 的 `buildNamingInput` 补上漏传的 `journal`。当行对象声明了 `topoKey` 键时，`captureTopoRef(row)` 直接返回该 `TopoKey`（`null` 抛 `E_TOPO_NOT_FOUND`）；未声明 `topoKey` 键的旧式 row 才走旧 `hint`/`faces` 分支。已用真实 `structuredClone` 往返测试验证 `topoKey.role` 保持结构化对象。

**明确未完成项（不谎报已完成）**：

1. 其余算子（见 §4 下行清单：`drill`/`pocket`/`punchHole`/`loftAdvanced`/`sweepRaw`/`offset`/`draft`/`splitByPlane` 等）尚未接入 journal；`role-vocabulary-matrix.test.ts` 因此继续直接测旧 `roleTable` 命名行词汇与 `resolveFaceTopo`/`resolveEdgeTopo`（不借道已切换契约的 `faceRef`）。
2. `cad.evolution` 当前仅用 `lastOp` 作门禁、records 仍来自旧 `slot.evolution`；真正切到 journal 快照在 R4.4，完成前不得删 `slot.evolution`。`extrude` 直接 API 调用需显式 `originKey`，`cad.boolean` 已补 journal 传播；`loft`/`sweep` 在 R0 已撤为显式 `noTracking`。
3. 方案 P3.4 的旧载体彻底删除未做：`naming/types.ts` 旧 `TopoRef`/`FaceTopoRef`（含 `hint`）类型、`roleTable`/`lineage` 运行期旁路仍保留作为兼容输入；**但 `faceRef`/`edgeRef` 的 `legacyFaceRef`/`legacyEdgeRef` 回退与 `fillet`/`chamfer` 的 `{faces}` 兼容分支已删除**（无 journal/`noTracking` 一律抛 `E_TOPO_NO_ROLE_TABLE`，旧 `{ kind:'edge', faces }` 条目一律以 `E_FILLET_BAD_EDGE_REF`/`E_CHAMFER_BAD_EDGE_REF` 拒绝）。`upTo`/`draft`/`shell`/`fai_drill` 属消费方半迁移（已能消费运行时 `TopoKey`，旧 `FaceTopoRef`/`hint` 分支未删）；`step-pmi`/`assembly`/`ref-params` 类型收口未完成。`test-d` 断言锁定的是新 `faceRef`/`edgeRef` 返回 `TopoKey`。
4. 方案 L625 提到的仓内存量硬编码 `origin: 'sN'` 测试文件批量改写为 `var:` origin + 结构化 `Role` 未做。真实跨 worker `postMessage` 往返测试已完成（`test/topology-journal/worker-postmessage.test.ts`，`node:worker_threads` 真实 Worker + `structuredClone` 回传，覆盖 `fillet-face`/`fillet-rim`/`xsect`/`incident` 嵌套 `Role` 对象与 `exportTopoKey`/`importTopoKey` 往返）。
5. 静态诊断 `E_ORIGIN_MULTI_BIND` 在 `packages/core/src` **零发射点、完全未实现**（R2.5 落地，未实现前 `docs/api-contract*`标注为规划中）；`E_ORIGIN_STATIC_REBIND` 已覆盖「重赋值 RHS 为 op 调用但不引用同名变量」。
6. 运行时错误码提示表已补齐 `E_TOPO_NO_ROLE_TABLE`、`E_TOPO_DELETED`、`E_TOPO_UNKNOWN_KIND`、`E_TOPO_ORIGIN_LEGACY`、`E_TOPO_ORIGIN_REBIND`、`E_TOPO_ORIGIN_INVALID`、`E_TOPO_ROLE_INVALID`。

## 7. 验证记录（本机 8G/2 核弱机，仅单步执行，未跑整条 CI profile）

- 2026-12-27 Wave 2 增量：`cad.evolution` 切根 `journal.lastOp`（`topology/evolution-query.ts`；根快照 `op` 与 `lastOp.op` 不一致返回 `emptyEvolution(lastOp.op)`），新增 `test/topology-journal/evolution-lastop.test.ts`；`cad.boolean` 补 `attachBooleanJournal`（`lastOp.op = 'boolean'`）；`extrude` 的 `originKey` 纳入已知选项并避免原生历史分支与 `finishLengthResult` 重复占用同一声明 originKey；`loft`/`sweep` 曾挂序号构造 journal（`buildOrdinalBirthJournal`，**R0 已删除并改为显式 `noTracking`**）；新增真实 `node:worker_threads` `postMessage` 往返测试 `test/topology-journal/worker-postmessage.test.ts`；迁移 `evolution-query.test.ts`、`evolution-boolean-history.test.ts`、`extrude-history.test.ts`、`loft-history.test.ts`、`sweep-history.test.ts` 到显式 `originKey`。
- 实测偏差（Wave 4 未完成项）：`.faijs` 函数体内的 `const b = cad.box(...)` 当前拿不到 root origin 绑定——顶层 `const first = makeBox()` 只把 `first` 作为 root caller 标记传给用户函数，函数体内 `cad.box` 的 origin 为 undefined，因此重复调用两次均为匿名 `noTracking`（两份都 `journalOfShape(shape).noTracking === true`），而不是计划所写的「第 1 次 `var:b` 追踪、第 2 次 noTracking」。已落地测试 `test/topology-journal/origin-repeat-binding.test.ts` 钉死：`createBirthJournal({ origin: 'var:...' })` 同绑定点首次追踪、第二次 `noTracking`；函数体内绑定无 `originKey` 两次均 `noTracking`；显式不同 `originKey`（`ns:item-a` / `ns:item-b`）两次调用都发放且可 `lookupJournal`。要让函数体内绑定点也被追踪，需要 VM/direct-executor 把 root binding 传入函数体 op 调用（或按函数调用发放稳定 origin），属未完成功能项，如实保留。
- 2026-12-27 Wave 3 去兜底（**历史留档，R0 已作废**）：`topology/naming/lineage-resolve.ts` 曾把 `node.evolution.get(o) ?? [o]` 改成 `?? []`；该改动叠加 1-based/0-based 错位会把未上报的存活面静默变成空成功集，R0 已从生产路径摘除该回走器并删除 `lineage-resolve.ts` 与其专属死测试（不再是当前代码行为）。

- 2026-12-27 Wave 4 重命名工具测试：新增 `test/topology-journal/rename-origin.test.ts`（3 tests）——`renameOriginInRefs` 递归改写嵌套 role（`filletRimRole` 父 edge key）中的 `var:pad` → `var:base` 并拒绝非法变量名；`renameOriginInExportedRefs` 经 import/rename/export 往返后导出串含 `var:base` 且不含 `var:pad`；`renameOriginInSource` 同步改写绑定名与引用、同名返回原文。

- 2026-12-27 Wave 4 origin 约束测试：新增 `test/topology-journal/origin-claims.test.ts`（3 tests）——`claimVariableBindingOrigin` 首次 true、重复 false、`clearOriginClaims` 后可重新声明；`claimOriginKey` 同 birthId/同谱系后代放行、无关谱系抛 `E_TOPO_ORIGIN_REBIND`；`propagateJournal` 跨两条无关谱系共享同一 origin 的多输入抛 `E_TOPO_ORIGIN_REBIND`。全部通过。

- 2026-12-27 修复链式方法丢失 root origin：`direct-executor.ts` 的非裸名 receiver 成员调用分支（`cad.box(...).shell(...)`）此前直接发射 `await (recv).method(...)`，没有 `__rootCall` 包装，导致链式结果 `resolveOpOrigin()` 为 undefined、shell 结果变成 noTracking（`modeling-methods.test.ts` 的 shell 链式/嵌套同构失败）。现改为 `await (async (__r) => __rootCall(__r.method, __r, [args], bindings))(recv)`：receiver 只求值一次，args 在 root binding 生效前求值。单步验证：`modeling-methods.test.ts` 26/26 通过；`direct-executor.test.ts` + `exec-backend-diff.test.ts` 108/108 通过；core `tsc --noEmit` 0 错。

- 2026-12-27 Wave 5 桥测试补充：`test/topology-journal/topo-bridge-and-dressup.test.ts` 新增「split 条目双向返回 undefined」（`state:'split'` 的边 key 正向 `topoKeyToReferenceId` 返回 undefined，反向 `referenceIdToTopoKey` 对旧 refId 返回 undefined）与「超过 4096 条后淘汰最早记录」（注入 4100 条显示行，第 1 条 refId 反向解析失效、第 4100 条正常）两条用例。

- 2026-12-27 Wave 6 基准（**数据作废，待 R6.4 重测**）：更新 `packages/core/bench/topology-journal.bench.ts` 为当前 API（`lookupJournal(journal, kind, origin, role)`、1/5/10/20 层恒等 propagate 链、`compactJournal` 结果一致断言）。本机单步 `vitest bench bench/topology-journal.bench.ts --maxWorkers=1`（`--max-old-space-size=2048`）曾记录：`normalizeRole` deep-20 53.6k hz / deep-64 17.4k hz；`encode/decode` deep-20 9.45k hz；`propagateJournal` 1 层 29.1k hz、5 层 124.7k hz、10 层 123.0k hz、20 层 92.4k hz；`lookupJournal` 1/5/10/20 层 218k/295k/294k/291k hz；`compactJournal` 20 层后 lookup 133k hz。**实测更正（R0）**：`propagateJournal` 在 `chainDepth > 16` 自动 `compactJournal`（`overlay-journal.ts`），所谓“20 层链”实际被压扁到约 5 层，且 bench 只构造纯 `identityByOrdinal` 合成链、无真实 OCCT fillet/chamfer dressup 链与句柄滞留指标；因此“20 层 lookup 快于 1 层”是压缩伪影，该组数据不得作为 1→20 层线性度证据，R6.4 已在 OCCT 专用 bench 配置下重测并作废全部旧数据，见 §8.7。
- 2026-12-27 Wave 2/3 增量：`topology/naming/ref-params.ts` 的 `isTopoRef`/`originOf` 只认持久拓扑键（`face`/`edge`/`vertex` + 非空字符串 `origin` + `role`），删除 `faces`/`between` 兜底；`runtime.ts` 与 `topologyFns.ts` 的 `E_NO_FACES` 文案改为推荐选择器字符串 / `cad.faceRef` / `cad.topo`。新建离线迁移工具 `migrateLegacyRefs` 与 `legacyRoleToRole`（`topology/naming/migrate.ts`，经 `./topology/naming` 公开导出，`api-surface-snapshot.json` 已更新），专项单测 `test/topology-journal/migrate-legacy-refs.test.ts`（5 tests）通过；`ref-params.test.ts`、`resolve.test.ts` 迁移后 29 tests 通过；core `tsc --noEmit` 0 错。
- 2026-12-27 Wave 2 契约收口：删除 `api/edge-ref.ts` 的 `legacyEdgeRef` 与 `api/face-ref.ts` 的 `legacyFaceRef`（无 journal 或 `noTracking` 均抛 `E_TOPO_NO_ROLE_TABLE`，message 含 `no-tracking`）；`assertFilletParams`/`assertChamferParams` 与 `resolveEdgeInputsToHandles` 删除 `{ faces }` 兼容分支（抛 `E_FILLET_BAD_EDGE_REF`/`E_CHAMFER_BAD_EDGE_REF`），同步更新 fillet/chamfer JSDoc 的 `@param params.edges` 类型 `type:TopoKey[]|...` 并重跑 `gen-api-dts` 与 `gen-ops-api-inventory`。迁移测试：`test/api/fillet.test.ts`、`test/api/load-step-parametric-edit.test.ts`（导入 STEP 改选择器入口并断言 `edgeRef` 抛 `E_TOPO_NO_ROLE_TABLE`）、`test/api/load-step-compound-chamfer.brepkit.test.ts`、`test/api/step-compound-edge-adjacency.brepkit.test.ts`、`packages/tests/faijs/{fillet,chamfer}/*`、`packages/tests/faijs/topology-naming/g3-replay-chains.test.ts`（L6 转绿并入 `GREEN_CHAINS`）。新增 `test/api/chamfer-gate.test.ts`、`test/topology-journal/wave2-contract-gates.test.ts`。单步验证：core `tsc --noEmit` 0 错；`test/topology-journal` 等 39 files / 319 tests 全过；新增 2 文件 + `fillet.test.ts` 共 14 tests 全过；`packages/tests` `fillet`/`chamfer`/`edge-ref`/`topology-naming`/`shell` 20 files / 104 tests 全过；3 个 STEP/compound 单测文件全过。
- 本轮单步验证（`vitest run ... --maxWorkers=1`）：`test/topology-journal` + `test/evolution-query.test.ts` + `test/evolution-images-compose.test.ts` + `test/api/{extrude,loft,sweep}-history.test.ts` + `test/topology/evolution-boolean-history.test.ts` 13 files / 59 tests 全过（含新增 worker postMessage）；`tsc -p packages/core/tsconfig.json --noEmit --incremental false` exit 0。
- 2026-12-27 Wave 1 增量：新增 `packages/core/test/topology-journal/wave1-birth-ops.test.ts`（sphere/wedge/torus/ellipsoid 出生账、shell open/closed/outward 传播与 `top` 面解析到实体外顶面、`fai_drill` 简单孔传播），`vitest run test/topology-journal --maxWorkers=1` 该文件 5/5 通过。
- `tsc -p packages/core/tsconfig.json --noEmit --incremental false`：exit 0。
- `tsc -p tsconfig.type-tests.json --noEmit`：exit 0（含 `test-d/topology-journal.test-d.ts` 新增 `edgeRef`/`faceRef` 返回 `TopoKey`、`TopoRefInput`、`JournalLastOp` 正向断言与旧 `FaceTopoRef` 负向断言）。
- `npm run typecheck -w @faicad/faijs-tests`：exit 0。
- 单步 vitest（`--maxWorkers=1`）通过：
  - core：`test/topology-journal/`（含新增 `review-closure-and-p3.test.ts` 覆盖 8×3 矩阵、`assertValidOriginKey`/`isRuntimeOrigin` 与嵌套 origin、边槽 kind 参数错误码、rebase 撞键合并 split、`TopoKey` 解析与 `structuredClone`、view-bridge edge/vertex 显示行提取、split `E_TOPO_AMBIGUOUS`）、`test/topology/naming/`（含解耦后的 `role-vocabulary-matrix.test.ts` 44/44）、`face-ref` / `up-to` / `drill-up-to` / `fai-drill-up-to` / `fillet-chamfer-explicit-edges` / `extrude-upto` / `shell-offset-options` / `taper-extrude-draft` 等；
  - `packages/tests`：`faijs/edge-ref`（含改写为验证 `edgeRef` 不受 `roleTable` 损坏影响、`noTracking` journal 抛 `E_TOPO_NO_ROLE_TABLE` 的 `edge-ref-lineage-recovery.test.ts`）。
- 生成与守卫（均单步通过）：`gen-api-dts.ts`（重生成 `src/api/api.d.ts`）、`api-surface-snapshot.mjs --write` 后 `--check` OK、`check-api-test-coverage.ts --package=core` L1/L2 通过、`verify-translation-pairing.ts --write docs/api-contract.md` 同步双语契约。

## 8. OCCT 原生历史核对表与 R1 账本地基（2026-12-27 实测）

常驻实证测试：`packages/core/test/topology-journal/occt-history-capability.test.ts`（9 tests，断言已核实内核事实，不伪造角色）。环境：`occt-wasm 5.28.0`。

| 通道 | 实测事实 | go/no-go |
|---|---|---|
| face `modified/generated/deleted *Indexed` | 有填充（kind=4），source `input`/`ordinal` 与输入 `getSubShapes` 0 基同序，target `position` 与输出 0 基同序 | GO |
| edge `modified/generated/deleted *Indexed` | 有填充（kind=6），同上同序 | GO |
| `edgeGeneratedIndexed` → face target（kind=4） | fillet/chamfer 给出「输入边 ordinal → 生成面 ordinal」精确因果通道 | GO：`fillet-face` 在 OCCT 上具备无猜测因果证据（R3.5 接入） |
| vertex `*Indexed` target（kind=7） | 仅布尔 `generatedIndexed`/`edgeGeneratedIndexed` 中的新顶点；无 vertex modified/deleted/unchanged 通道 | NO_GO：完整持久 vertex 身份不能由 OCCT 原生历史产出 |
| 多输入 `(inputIndex, ordinal)` 分桶 | 0=A、1=B 互不串桶；同位置全等面导致同一 hash 命中多输出记 `split` | GO |
| `extrudeWithHistory` / `sweepWithHistory` / `loftWithHistory` | `edgeGeneratedIndexed` 给出「轮廓边 0 基 ordinal → 生成壁面 ordinal」；`firstShapeIndexed`/`lastShapeIndexed` 给出端盖 | GO：推翻 R0「无内核面历史」前提，R3 必须改用这些通道而非输出数组下标 |
| pattern 定义槽位映射 | `linearPattern` 返回逐槽实体，槽位面 hash 在 fuse 结果中 6/6 存活 | GO：可按 `(slot k, inOrdinal i)` 精确映射，无需质心/label 猜测（R3.4） |
| `subShapeHashes` ↔ `getSubShapes` | 长度相等、下标一一对应、hash 唯一 | GO |

**GOTCHA**：`edgeGeneratedIndexed` 与 `edgeDeletedIndexed` 可同时提及同一输入边（fillet 边 0 被生成面 2 取代）；不变匹配必须把「任一通道提及」视为权威，不能再仅凭 hash 相等推断存活。

**R1.2 共享严格解码器**：`packages/core/src/brep/subshape-evolution.ts` 抽出 `decodeIndexedEntries`/`decodeIndexedPairs`，对数组截断、count 越界、负下标、非整数、跨 kind 一律显式 `decodeFailed`（抛内部错误），禁止静默 `slice` 截断；`face-evolution.ts` 删除 `catch { edges = undefined }`，边演化解码失败向上传播触发整次 `noTracking`。防回归测试：`test/brep/subshape-evolution-strict.test.ts`（5 tests）。

**R1.3 账本地基**：`test/topology-journal/r1-ledger-hardening.test.ts`（13 tests）钉死固定优先级、按输入索引隔离、0 命中墓碑/多命中 `split`、`unavailableKinds` 与长度不一致整次显式 `noTracking`（无 `lastOp`/`parent`/墓碑）、同源兄弟合流唯一扁平 parent、无关谱系 `E_TOPO_ORIGIN_REBIND`、权威 hash 引擎白名单、`setUntrackedJournal` 规范无 `lastOp`、unify/pattern 输出 `faceRef` 失败。

**R1 本机单步验证**：core `tsc --noEmit --incremental false` exit 0；定向 28 files / 147 tests 全过（`test/topology-journal` 全目录、`test/brep/subshape-evolution*.test.ts`、`face-evolution-impl.test.ts`、`topology/evolution-boolean-history.test.ts`、`evolution-query.test.ts`、`evolution-images-compose.test.ts`、`api/{boolean-unify,unify-same-domain-kinds,import-step,import-step-normalize,mesh-bridge-contract,load-import-step-shared}.test.ts`）。未跑整条 CI profile 或全量回归。

### 8.1 R3 算子真实映射落地（2026-12-28）



- **R3.2 extrude**：`buildExtrudeJournalFromHistory` 以 `extrudeWithHistory` 的 `edgeGeneratedIndexed` 建立「0 基草图轮廓段 ordinal → `wall:i`」；`firstShapeIndexed`/`lastShapeIndexed` 按拉伸法向投影决定 `cap-bottom`/`cap-top`；输出边/顶点按面邻接与轮廓段序号结构推导 `prof-bottom:i`/`prof-top:i`/`side-edge:k`/`corner-bottom:k`/`corner-top:k`（重复/歧义一律不赋）。无 history 的 up-to/through/bidirectional 路径显式 `noTracking`（不再用旧几何角色表冒充）。
- **R3.3 pattern**：`linearPattern`/`circularPattern`/`gridPattern`/`rectangularPattern`/`mirrorJoin` 在 fuse 前保留定义槽位句柄，`buildPatternJournalFromSlots` 以「槽位 k 子形状 hash → 输出唯一 ordinal」给出 `instance(baseRole, k)`；槽位数/哈希歧义时回退 `noTracking`。支持表同步放开这 5 个真实 op 名的 `instance` 角色。
- **R3.4 boolean**：`xsect` 邻面去重改按 `topoKeyIndexKey`；`incident` 去重后同一结构键命中多个顶点则不赋单一 role。实测 OCCT 布尔无面改型历史，邻面缺 role 时**不伪造** `xsect`（`r3-operator-mapping.test.ts` 断言 union 输出 `xsect` 为 0，且 `xsectRole` 排序/退化拒绝成立）。
- **R3.5 fillet/chamfer**：`face-evolution` 的 `directEditWithRoleTable`/`filletWithRoleTable`/`chamferWithRoleTable` 返回原生 `evolution`；`filletFaceRolesFromHistory` 仅凭 `edgeGeneratedIndexed` 的 kind=4 目标（唯一父输入边且父边有唯一活跃 key）建立 `fillet-face`；`fillet-rim` 继续按生成边界规则派生；`propagateDirectEdit` 用完整 `*Indexed` face+edge 解码（`edgeGeneratedIndexed`+`edgeDeletedIndexed` 合并视为权威提及）。chamfer 非 equal 分支无原生 evo → 显式 `noTracking`。
- **R3.6 shell / fai_drill**：`shellWithRoleTable`/`closedShellWithRoleTable`/`drillBrepWithRoleTable` 返回 `evolution`（闭壳同时记录双输入计数，outward 闭壳映射 inputIndex=1）；`shell`/`fai_drill` 支持表放开 face+edge 通道并走 `decodeDirectEditHistory`；outward 开口 shell 与 screw 孔无权威历史 → 显式 `noTracking`；不伪造新造面序号角色。
- **诚实 noTracking 清单（无精确映射的算子）**：`loft`/`sweep`/`unifySameDomain`/`heal`/`simplify`/`applyMatrix`/`generalTransform`/`splitByPlane`/`pocket`/`boss` 在支持表 `UNSUPPORTED_OPS` 拒绝角色；`pattern` 包装 op 自身不声明角色（fuse 形态委托真实 replicate op 产出 journal）；非 OCCT 引擎（brepkit/smlib）支持表一律 false；布尔无面改型历史不造 `xsect`；fillet/chamfer 非 equal 路径与 screw 孔显式 `noTracking`。证据测试：`test/topology-journal/r3-operator-mapping.test.ts`（5 tests）。

## 9. R2 origin / 支持表 / 根绑定机制（2026-12-27）

本节更正 §6 第 5 条「`E_ORIGIN_MULTI_BIND` 未实现」与 §6 第 82 行「零发射点」：R2.5 已在 `lang/origin-rules.ts`（零 topology 依赖）实现 S2 并接入 `extractMetadata`，`docs/api-contract{,.zh}.md` 同步转为正式支持说明。

- **R2.1 支持表运行期门禁**：`support-table.ts` 重写为真实能力白名单，`hasRoleSupport`/`hasRoleSupportForKind` 接入 `createBirthJournal` 与 `propagateJournal`；`cylinder` 面词表 `top/bottom/lateral`（无 `apex`），`cone` 顶点 `apex`，`shell`/`fai_drill` 仅开放 face 继承，pattern 使用真实 op 名且全空规则，`BOOLEAN_OPS` 包含 `'boolean'`，`brepkit` 恒 false、`smlib` 默认 false；非等比 `scale` 显式 `noTracking`。常驻测试 `test/topology-journal/r2-support-gate.test.ts`（7 tests）。
- **R2.2 绑定点 origin 与运行时重绑防线**：`claimVariableBindingOrigin` 判重键改为 `(scriptSourceId, bindingSiteId, origin)`，不同函数同名局部 `b` 互不抢占；新增 `origin-guard.ts` 提供 `isDerivedJournal`/`assertSameNameRebindIsDerived`，`runCode` 全量重置占用表与 root origin 栈。测试 `origin-claims.test.ts` + `r2-origin-guard.test.ts`（5 tests）。
- **R2.3 AST 根调用注入与按对象引用弹栈**：语句 RHS 根 `CallExpression` 注入一次性 root origin frame 与绑定点坐标，参数位置嵌套调用不注入；`callWithRootOrigin` 用 `try/finally { removeRootOriginFrame(frame) }` 按对象身份弹栈；多输出解构按输出 ordinal 取绑定名；`define-op.ts` 消费 runtime frame 并对称 push/pop binding site。**函数返回包装约定**：若函数体内无内层语句级左值、直接 `return cad.box(...)`，则继承调用方语句的根帧（`var:first`），而非匿名。布尔出口 `attachBooleanJournalSafely` 对 `E_TOPO_ORIGIN_REBIND` 不再吞错，其余可选传播失败降级为显式 `noTracking`；`fillet`/`chamfer` 输入 `noTracking` 时输出显式 `attachNoTracking(out)`，消除 `journalOfShape === undefined` 悬空。常驻测试 `origin-repeat-binding.test.ts` 改写为原方案正解（6 tests）。
- **R2.4 `originKey` 生效与账本重定位**：`propagateIdentityJournal`/`propagateTrackedJournal` 经 `rebaseIfExplicitOriginKey` 调 `rebaseJournalOrigin` + `mapRoleOrigin`，继承型 op（translate/rotate/scale/clone/copy/mirror/fillet/chamfer/shell 等）传显式 `originKey` 时整棵账本（键、嵌套 Role origin、墓碑）重定位且经 `claimOriginKey` 校验，不传则继承源 origin；静态 `checkClosedObjectKeys` 统一放行 `originKey`。常驻测试 `r2-originkey-rebase.test.ts`（7 tests，含 `shell` + `originKey` 的 L2 参数覆盖）。**尚未完成**：R2.4 计划中的全量 per-op schema/`arg-spec`/`argKeys`/TS Options 字面声明与布尔新生角色 `originKey` 外层 `opOrigin` 语义留待后续同阶段补齐，故验收总清单 `originKey 全量落地` 一条保持 `[ ]`。
- **R2.5 静态规则 S2/S3 与重命名收尾**：`lang/origin-rules.ts` 纯函数 `findOriginMultiBindings` 按词法作用域检测同名持久形状绑定点并带两处行号；在 `extractMetadata` 末尾运行以保证 `E_CONTROL_FLOW`/`E_STATEMENT`/`E_REFERENCE`/`E_VAR_REDECLARED`/`E_ORIGIN_STATIC_REBIND` 优先码不变、跨函数同名局部不误杀、`cad.topo` 纯数据不判为形状绑定点。常驻测试 `test/lang/origin-rules.test.ts`（8 tests）及 `rename-origin.test.ts` 补充遮蔽/对象键/字符串字面量与相似 `originKey` 防误伤（5 tests）。

**R2 本机单步验证**：core `tsc --noEmit --incremental false` exit 0；`tsconfig.type-tests.json` tsc exit 0；`gen-type-tests.mjs --check` OK（335 concrete subpaths）；`lint-all.mjs` / `check-lib-layering.mjs` / `verify-export-jsdoc.ts` / `check-api-test-coverage.ts --package=core`（L1 1191 exports、L2 204 APIs / 317 option params）/ `api-surface-snapshot.mjs --check`（103/103）/ `verify-translation-pairing.ts`（22 pairs）/ `check-lockstep.mjs` 全过。定向测试两批全绿：`test/topology-journal` + `test/lang` + `runtime-error-diagnostics` 55 files / 757 tests；受影响 `cad-runtime/{direct-executor,exec-backend-diff}`、`api/{modeling-methods,fillet,fillet-all-edges,fillet-chamfer-explicit-edges,chamfer-gate,chamfer-math,extrude,boolean-options,boolean-unify,shell-offset-options,shell-outward-engine-gate}`、`topology/evolution-boolean-history`、`brep/subshape-evolution-strict` 15 files / 225 tests。未跑整条 CI profile 或全量回归。

### 8.2 R4 类型与消费方硬切落地（2026-12-28）

- `TopoRef = TopoKey`（运行时结构化 Role 对象），`FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef` 仅收窄 kind；`TopoRefInput` 导出删除，`resolveTopoRef` 只收运行时 `TopoKey` 并委托 `resolveTopoKey`，不接受的字符串 role 抛 `E_TOPO_ROLE_INVALID`。
- 命名行硬切为 `{ topoKey, hint }`（face/edge/vertex），`PartNaming.vertexNaming` 必填；`buildPartNaming` 只按 `topoJournal` 填 `topoKey`；`captureTopoRef` 直接返回 `row.topoKey`，null 抛 `E_TOPO_NOT_FOUND`。
- `cad.evolution` / `evolutionOf(shape)` 只读 shape 自身 journal 的 `lastOp.snapshot`；define-op 终态把 snapshot 写入 journal lastOp，不再写 `slot.evolution`。`ShapeEvolution` refs 改为运行时 `TopoKey`，无持久 key 子形状用 0 基 `inputOrdinals`/`outputOrdinals` 表达；coverage 仅 `'exact' | 'none'`。
- `migrateLegacyRefs` 公开，`legacyRoleToRole` 收为模块内部严格白名单（固定 named 词 + `/^wall:(0|[1-9]\d*)$/`）；sN 迁移要求源码物理行恰一条语句、单值左值绑定且 RHS 为几何 op 调用；`{kind:'edge',faces}` 仅在显式 partNameToOrigin+roleMap 可确定时迁移，否则 unmigrated。
- 消费方：`selectors-to-refs`/`face-by-selector` 直接由 journal 的 `topoKeyForOrdinal` 产出持久键；PMI/step-pmi 测试改用结构化 Role；旧 naming 遗留测试删除，新增 `test/topology-journal/r4-hard-cut.test.ts`（5 tests）与重写 `migrate-legacy-refs.test.ts`（4 tests）。

### 8.3 R5 旧载体清理（2026-12-28，已完成）

- **第一批（已落地）**：删除已无生产调用方的旧命名解析死模块 `topology/naming/resolve-face.ts`、`resolve-edge.ts`、`resolve-vertex.ts`、`resolve-derived.ts`、`score.ts`；活类型（`ResolutionContext`/`FaceCandidateEntry`/`EdgeCandidateEntry`/`VertexCandidateEntry`）迁到新模块 `topology/naming/resolution-context.ts` 并从 `ResolutionContext` 移除 `roleTable` 字段（resolver 只认 journal）。`core/package.json` 移除 `./topology/naming/resolve-face` 子路径导出并重跑 `gen-type-tests --write`。`api/face-by-selector.ts` 的 `ctx.roleTable` 门禁改为 journal/noTracking 门禁（错误码 `E_TOPO_NO_ROLE_TABLE`）；`api/chamfer.ts` 两距离定位改调 `buildEdgeContextFromSolid(kernel, current)`（去 roleTable 参数）。删除旧测试 `core/test/topology/naming/score.test.ts` 与依赖已删 `buildTopoError` 的 `tests/faijs/shell/mesh-chain-face-ref.test.ts`；`no-legacy-topology-imports.test.ts` 增加全局禁引旧解析模块与 package exports 守卫。
- **第二批（已落地，3bf56fcc）**：删除旧载体 `topology/naming/roles.ts`、`topology/naming/lineage.ts`、`api/internal/result-roles.ts`、`api/construct-roles.ts` 与 `brep/face-evolution.ts` 的 `*WithRoleTable` 双写；新增 `topology/journal/primitive-roles.ts` 承接基础几何角色；`define-op.ts` 终态 snapshot 只从 journal 构造；旧子路径 `./topology/naming/{lineage,roles}` 与相关测试/探针删除；`buildPartNaming` 改认 journal。`LineageError` 收窄为 `part-lineage.ts` 内部校验错误类型，仍由 `./topology/naming` 导出。
- **第三批（R6.5 收口，已落地）**：清理剩余旧 `roleTable`/`faceEvolution` 载体——`runtime.ts` 删除私有 `faceEvolutionCache`/`roleTableCache`、executor `setFaceEvolution`/`setRoleTable` hooks，`buildNamingInput` 只从 Shape 的 journal 取数并去掉 `roleTable`/`ordinalToHash`；`direct-executor.ts` 删除同名 hooks 与 `identityEvolution` 双写；`preview-exec.ts` 删除 `faceEvolutionCache`/`roleTableCache` 及 `getFaceEvolution`/`setFaceEvolution` 入口；`brep-chain.ts` 删除 `BrepChainState` 两缓存字段及初始化；`sweep.ts` 删除无消费方的 `roleTable`/`evolutionSource` 构造与 native 历史解码；`define-op.ts` / `evolution-types.ts` 删除无消费方的 `EvolutionSource` 载体；`topology/naming/build-naming.ts` 删除 `roleOfOrdinal`/`findOriginRole`/`PartNamingInput.roleTable`/`ordinalToHash`，`topology/naming/types.ts` 删除 `RoleTable`/`RoleEntry`/`RoleValue`/`hashesOf`/`geomKeysOf`/`makeRoleValue`；`smlib-selector-geom-identity.test.ts` 删除 A3 旧 `findOriginRole` 单测。同步更新 `api-surface-snapshot.json`、`api-coverage-exemptions.json`（L1 1155 exports / 160 exemptions，L2 204 APIs / 315 params）、`faijs-all`（903 exports，已无 `findOriginRole`/`RoleTable` 等旧符号）与 `gen-api-dts.ts`（无 diff）。
- **本批本机单步验证**：core `tsc --noEmit --incremental false` exit 0；定向 eslint exit 0；`vitest run test/cad-runtime/preview-exec.test.ts test/topology/naming/smlib-selector-geom-identity.test.ts` 2 files / 5 tests 全绿；`vitest run test/topology-journal test/evolution-query.test.ts test/topology/evolution-boolean-history.test.ts test/api/sweep-history.test.ts test/api/sweep-along.test.ts test/api/chamfer-gate.test.ts test/api/fillet-chamfer-explicit-edges.test.ts test/api/fillet-all-edges.test.ts` 30 files / 160 tests 全绿。未跑整条 CI profile 或全量回归。

### 8.4 R4 遗留消费方收口（2026-12-28）

- 修通 pre-push `npm run typecheck` 的 3 个失败 job（`@faicad/faijs-mesh` / `@faicad/faijs-tests` / type-tests）：`core/test-d/topology-journal.test-d.ts` 删除重复 `TopoRef` 导入；`mesh/test/mesh/threemf-pmi.test.ts` 改用运行时 `TopoKey{kind, origin:'var:stock', role:{type:'named',name:'top'}}`。
- `tests` 包 9 个旧消费方同步到 R4 硬切契约：`fillet/fillet.test.ts`、`fillet/fillet-per-edge-occt.test.ts`、`refactor-acceptance/refactor-acceptance.test.ts`、`shell/cross-kernel-portability.test.ts`（openFaces 改 `cad.faceBySelector(part0,'>X')`；role 从 `topoKey.role` 读，occt/brepkit 均断言 `'right'` 通过）、`topology-naming/extrude-first-stmt-naming.test.ts`（角色改读 `topoKey.role`：`cap-bottom`/`cap-top`/`wall:i`）、`assembly/assembly-constraints.test.ts`（P0 改由 `topoKey` 建 ref；P1 脚本内联字符串 role 改 `cad.topo('face', part, { type:'named', name })`）。
- 删除已被 `core/test/topology-journal/*` 取代的旧 naming 遗留套件：`tests/faijs/topology-naming/topology-naming.test.ts`（R4 后 8 failed / 2 passed 已红）、`g3-replay-chains.test.ts`、`phase0-coverage-baseline.test.ts`。
- **本批单步验证**：`tsc` 分别对 `@faicad/faijs-mesh` / `@faicad/faijs-tests` / `tsconfig.type-tests.json` 均 exit 0；定向 vitest 通过：extrude-first-stmt-naming（5）、fillet-per-edge-occt（1）、assembly-constraints（5）、cross-kernel-portability（2）、fillet（8）、refactor-acceptance（8）。未跑整条 CI profile 或全量回归。
- **生成物同步**：`scripts/api-surface-snapshot.json` 已按 R4/R5 当前导出重新生成（`api-surface-snapshot.mjs --write`，102 export keys / 335 concrete subpaths；`--check` OK）。仍待收口：`api.d.ts`、ops inventory、`faijs-all/index.d.ts`、`docs/api-contract{,.zh}.md`，以及 `check-api-test-coverage` 报的 7 个 L1 缺口（`constructRoleTable`/`edgeRowToHint`/`faceRowToHint`/`inputRoleTable`/`originOf`/`resolveTopoArgs`/`stampRoleTableByGeom`，均为旧角色表遗留导出）。

### 8.5 API 覆盖门禁收口与 faijs-all 入口重生成（2026-12-28）

- **`check-api-test-coverage --package=core` 门禁修复**：7 个 L1 缺口均为 R5 尚未删除的旧角色表/几何提示脚手架导出（`constructRoleTable`/`stampRoleTableByGeom`/`inputRoleTable`/`faceRowToHint`/`edgeRowToHint`/`originOf`/`resolveTopoArgs`），在 `src` 仍有生产调用方，本轮按“补测试引用 + 刷新豁免”处理，不提前删除 API：
  - `test/topology/naming/ref-params.test.ts` 增补 `originOf` / `resolveTopoArgs` 用例，并纠正 R4 硬切后已失效的旧断言——`isTopoRef({ kind:'edge', origin:'var:p', role:'{"type":"named","name":"e1"}' })` 由 `true` 改为 `false`（导出字符串 role 必须经 `importTopoKey`，运行时 `TopoKey` 才合法）。
  - 新增 `test/topology/naming/geom-hint-rows.test.ts`（6 tests，纯数据）：覆盖 `faceRowToHint` / `edgeRowToHint` 的正常行、畸形 normal/center、非有限 area、axis 缺字段与空行。
  - 新增 `test/brep/role-table-scaffolding.test.ts`（4 tests，真实 OCCT）：`constructRoleTable` 给 6 面各生成 `gen:*:i` + hash/geomKey；`stampRoleTableByGeom` 同实体保留 named 词、不同尺寸 box 产出 `gen:stamp:*`；`fromBrep` 后 `inputRoleTable(shape)` 回读同一表，空对象返回 `undefined`。
  - `packages/core/api-coverage-exemptions.json` 经 `--generate-exemptions` 刷新，移除已不存在的 `AMBIGUITY_THRESHOLD` 条目；门禁通过：L1 1176 exports（160 条归类豁免）、L2 204 APIs（317 option params）。
- **生成物**：`gen-api-dts.ts`（228 行）与 `gen-ops-api-inventory.ts` 重跑均无 diff；`packages/faijs-all` 先重建 core dist（`npm run build -w @faicad/faijs`）再 `node packages/faijs-all/build.mjs --no-build-deps`，`index.js`/`index.d.ts` 重生成——运行时导出 921 个（4 个消歧别名），新增 `TopoKey`/`TopoKeyKind` 类型导出，移除已删符号（`AMBIGUITY_THRESHOLD`、`MIN_SCORE`、`FaceScorer`、`TopoRefInput`、`buildTopoError`、`defaultFaceScorer`、`findOriginRole`、`legacyRoleToRole`、`matchEdgeByHint`、`migrateRole`、`migrateTopoRef`、`resolve{DerivedFace,Edge,Face,Vertex}Topo`、`scoreCandidate`、`scoreFaceRow`、`facesForQualifier` 等）。
- **本批单步验证**：`vitest run test/topology-journal test/topology/naming`（core）36 files / 249 tests 全绿；`check-api-test-coverage --package=core` 通过。未跑整条 CI profile 或全量回归，`docs/api-contract{,.zh}.md` 仍待同步。

### 8.6 R6.2 生产拾取入口与 worker RPC 接入（2026-12-28）

- `CadRuntime` 新增生产拾取入口：`resolvePickedReference(partName, refId, occurrenceId?)`（ReferenceId → TopoKey）、`resolvePickToReference(partName, occurrenceId, key)`（TopoKey → ReferenceId）、`resolvePickedFaceHit(partName, hit, occurrenceId?)`（显示面命中 → TopoKey）与 `handleViewBridgeRpc(request)`；内部按 Shape 缓存真实 `SelectorRuntime`，创建或解析前先 `registerSelectorRuntimeDisplayRows` 并 `seedDisplayReferences` 登记当前 live 单 ordinal 引用。`view-bridge.ts` 新增 `@internal seedDisplayReferences`。
- `handleViewBridgeRpc` 只用 inline union 纯数据请求/返回：`referenceIdToTopoKey` 返回 `TopoKey|null`，`topoKeyToReferenceId` 返回 `ReferenceId|null`，非法请求返回 `{ ok:false, code:'E_VIEW_BRIDGE_RPC_INVALID'|string, message }`，不跨 RPC 抛异常。
- 测试：`view-bridge-e2e.test.ts`（4）验证生产入口、fillet 几何唯一核验、重算后旧 key 不解析、RPC 纯数据/非法码/null；`handle-display-mode.test.ts`（22）覆盖 box/fillet/shell/union/cylinder/sphere 的 crosswalk、selector 行表、正反桥、face-hit 与 stale mesh generation；新增 `view-bridge-worker-rpc.test.ts` + `_support/view-bridge-rpc-worker.ts`（1）验证真实 worker 线程经 `postMessage` 只传 plain data 完成双向往返。`check-api-test-coverage --package=core` 刷新豁免后通过（L1 1159 exports / 162 exemptions，L2 204 APIs / 317 params）。
- **本批单步验证**：core `tsc --noEmit --incremental false` exit 0；`api-surface-snapshot.mjs --write/--check` OK（100 export keys / 330 concrete subpaths）；`gen-type-tests.mjs --check` OK；定向 vitest 3 files / 27 tests 全绿。未跑整条 CI profile 或全量回归；R6.4、R6.5 尚未完成。

### 8.7 R6.4 真实 OCCT dressup 基准、compact 一致性与句柄滞留验证（2026-12-28）

- **旧数据作废声明**：§7 中 Wave 6 的合成 `identityByOrdinal` 链基准（含“20 层比 1 层快”）为压缩伪影，全部作废，不得作为任何性能结论；以本节为准。
- **专用装配**：新增 `packages/core/vitest.topology-bench.config.ts`（`allowOnly:false`、node 环境、setupFiles `bench/setup-topology-bench.ts`）与 `bench/setup-topology-bench.ts`（显式 `initOcctWasm()` + `registerOcctBrepEngine()`，不触碰只注册 brepkit 的 `bench/setup-perf.ts`）；bench 首行断言 `getActiveBrepEngineId() === 'occt'`。新增脚本 `bench:topology`。准确可跑命令：`npm run bench:topology -w @faicad/faijs -- --maxWorkers=1`（本机另设 `NODE_OPTIONS=--max-old-space-size=2048`；等价命令 `node node_modules/vitest/vitest.mjs bench --run --config packages/core/vitest.topology-bench.config.ts --maxWorkers=1`）。
- **真实链**：`bench/topology-journal.bench.ts` 用真实 OCCT 在 `cad.box(200,120,80)` 上逐边调用 19 次 `cad.chamfer(..., {type:'equal', width:0.03})`（每次从 `getEdges(prev)` 选内核接受的首选边，所有候选均失败即抛错，不伪造链）；标称 1/4/8/16 层对应 0/3/7/15 次 chamfer，断言实际 `chainDepth` = 1/4/8/16；标称 20 层对应 19 次 chamfer，第 16 次 chamfer 后 `chainDepth=17` 触发 `>16` 自动 compact，最终压平后实际 `chainDepth=4`，显式断言该值。
- **全量一致性与句柄不滞留（module 加载时一次性断言，失败即中止基准）**：
  - `assertCompactConsistent` 对 real-8/16/20 全量校验：每个 live key（face/edge/vertex）compact 前后 `lookupJournal` 结果逐字段 JSON 相等且返回 `found`；每层 `removed` 中所有有效墓碑（原始 `lookupJournal` 为 `deleted`）在 compact 后均仍为 `deleted`，并断言 real-16/20 至少各有一条有效墓碑（实际链 8 次 chamfer 累计 12 条）；`compactJournal` 后的 `parent === undefined`、`lastOp` 严格等于根自身 `lastOp`、不等于任何祖先 `lastOp`，另用“根无 lastOp + 父有 lastOp”的合成账断言 compact 后不会继承祖先 lastOp。
  - 句柄滞留：`nativeLifetime:'gc'` + `createHandleCounter()` + `untilAfterGc`，真实 `cad.box` 后 `a = cad.translate(a, [5,0,0])` 使旧 Shape 不可达但强持旧 journal；断言旧 BREP 句柄释放事件 reason 为 `collected`、旧 journal 仍有 6 个 live face、顶层无 `handle`/`brepHandle`/`solid`/`shape` 字段且实体 ordinals 全为非负整数，证明 journal 只存 Role + 0 基 ordinal、不持 BrepHandle/Shape。
- **本机实测数据**（8G/2 核 Windows，本机单步 `--maxWorkers=1`，OCCT，vitest 4.1.12，总耗时约 22s；`mean` 单位 ms/op，rme 见各套件 ±2.8%~±25.8%（个别 lookup/resolve 噪声大），数值为单次本机观测）：
  - 纯 Role 编码（20 层嵌套 fillet-rim）：`normalizeRole` mean 0.0122ms；`encodeRole` 0.0301ms；`decodeRole(encodeRole())` 0.0706ms。`encodeRole` 长度随深度线性：depth 1/4/8/16/20 = 116/374/718/1406/1750 字符，每加一层固定 +86 字符；无 `%25` 转义；`decodeRole(encodeRole(deep20))` 与深 20 原树深度结构相等且外层 fillet-rim 嵌套深度=20。
  - journal 更新（`propagateJournal` over real chain journal，kernel 除外）：nominal 1/4/8/16/20 = 0.3430 / 0.6094 / 0.2859 / 0.9028 / 0.3979ms。注意该调用按有效 live 条目数决定工作量：1 层 box 有 26 条目，后段 chamfer 链 live face 仅 6 且 edge 归零，故中间点不单调；16 层相对 8 层约 3.2x（含 16→17 自动 compact），20 层已压平到 depth4 为 0.40ms（并不比 1 层 0.34ms 快），无超线性膨胀。
  - 查询 `cad.topo`（`api.topo('face', shape, role)`）：nominal 1/4/8/16/20 = 0.0052 / 0.0135 / 0.0102 / 0.0114 / 0.0074ms。优化前首轮同机曾测到 0.0072 / 0.1292 / 0.0883 / 0.2094 / 0.0777ms（depth16 相对 depth1 约 29x）；已定位为 `findByRole` 对每个 live 条目重复 `roleIndexKey`（再次 normalizeRole + JSON.stringify 整棵 Role 树）与 `listLiveEntries` 每次 `JSON.parse+normalizeRole` 解码墓碑后缀。优化：`listLiveEntries`/`findByRole` 共用 `collectLiveBucketEntries`，直接使用 Map 桶键 `origin\0canonicalRoleJson` 的 roleKey 片段比较，墓碑用 `parseRemovedKeyRaw` 直接按已规范化的 `kind\0origin\0roleJson` 拆分（不再解析/规范化 Role），无行为变化。优化后 depth16 `cad.topo` 0.0114ms（约 18.4x 提升），depth1→16 约 2.2x，未见超线性。
  - 查询 `lookupJournal`：nominal 1/4/8/16/20 = 0.0029 / 0.0075（rme ±25.8% 噪声，p75 0.0039）/ 0.0030 / 0.0027 / 0.0028ms，基本不随层数增长（逐层 Map 直查）。
  - 查询 `resolveTopoKey`（经真实 kernel 子形状表）：0.0245 / 0.0212 / 0.0237 / 0.0329 / 0.0488ms，几何密集的 depth4 稳态链（nominal20）略高，与层数无超线性关系。
  - `compactJournal`：nominal16（depth16）0.4555ms；nominal20（depth4）0.2130ms。全量一致性校验 `compact consistency`（全 live+全部有效墓碑+lastOp+合成无 lastOp 根）：16 层 1.2875ms、20 层 1.0143ms。
  - 句柄滞留断言：`old Shape handle GC-released while journal retained` 通过（该套件含 GC 等待总耗时约 2.9s）。
- **本批单步验证**：`vitest run test/topology-journal --maxWorkers=1` 23 files / 116 tests 全绿；core `tsc --noEmit --incremental false` exit 0；`bench:topology` 两次完整运行均 exit 0 且全部断言通过。未跑整条 CI profile 或全量回归。

### 8.8 R6.5 常设文档同步与终验（2026-12-28）

- **`docs/api-contract.md` / `docs/api-contract.zh.md` 同步到当前终态**：§8.3 删除 `BrepChainState.faceEvolutionCache`；§10.2.1 布尔自动恢复说明改为“拓扑账本追踪丢失（解析持久 `TopoKey` 抛 `E_TOPO_NO_ROLE_TABLE`）”；§11 整体重写为 `TopoKey` + `TopoJournal` 单一跨历史身份层、结构化 `Role` / 外部 `ExportedTopoKey`、唯一 `exact` 解析与 journal 错误码、0 基命名行 `{topoKey, hint}`、无并行缓存、无 hint/face-list 兜底；§11.2 的 I0/非 BREP 段落改 `TopoKey`；§12 约束解析说明改为 `TopoKey` journal 通道 + 活 BREP 轴采集；§20.3 修正 `coverage: 'exact' | 'none'`、运行时 `TopoKey` 端点、0 基 `inputOrdinal`/`inputOrdinals`/`outputOrdinals`、journal 推导的边/端盖/扫掠面字段与直接调用说明；§21 修正 `resolveTopoRef`/`resolveTopoKey` 只收运行时 `TopoKey`、`PartNaming.vertexNaming` 始终存在、`migrateLegacyRefs` 为唯一公开离线迁移入口、`isTopoRef`/`originOf`/`resolveTopoArgs` 只认结构化 `TopoKey`，并补充 R6.2 的 `CadRuntime.resolvePickedReference`/`resolvePickToReference`/`resolvePickedFaceHit`/`handleViewBridgeRpc`、惰性 `SelectorRuntime` 缓存与纯数据 RPC 契约。
- **文档生成物与配对同步**：`docs/api-contract.i18n.yaml` 记录新的中英文 blob hash；`gen-ops-api-inventory.ts` 重生成 `docs/ops-api-inventory.{md,zh.md,i18n.yaml}` 且 `--check` 同步；`api-surface-snapshot.mjs --check` OK（100 export keys / 330 concrete subpaths）；`gen-type-tests.mjs --check` OK（330 concrete subpaths）；`check-api-test-coverage --package=core` 通过（L1 1155 exports / 160 exemptions，L2 204 APIs / 315 params）。
- **构建与包入口**：`npm run build -w @faicad/faijs` exit 0；`node packages/faijs-all/build.mjs --no-build-deps` 重生成 `index.js`/`index.d.ts`（runtime exports=903，旧 `findOriginRole`/`RoleTable` 等符号已移除）；`gen-api-dts.ts` 重生成无 diff。
- **本机单步验证**：core `tsc --noEmit --incremental false` exit 0；定向 eslint exit 0；定向 vitest 30 files / 160 tests 全绿（见 §8.3）；`npm run doc-sync` 全部 10 项门禁通过（ops inventory、script-face JSDoc、md links、md wrap、translation pairing、type-equiv、mermaid、export JSDoc、doc-typecheck、doc-refs）；`node --input-type=module` 导入 `packages/faijs-all/index.js` 成功（903 exports，`findOriginRole`/`RoleTable` 均不存在）。本机弱机未跑整条 CI profile 或全量测试。
- **原已留档未修项（现已在 R6.6 修复，保留原始现象备查）**：OCCT 原生连续 fillet/chamfer 历史会把大量边标 deleted，`computeFilletRimRoles` 原对单条父边新生的 4 条 boundary edge 全部同赋 `side:'rim'`，在 journal 中形成 4 路 `state:'split'`，`resolveTopoKey` 抛 `E_TOPO_AMBIGUOUS`，导致 R6.4 bench 只能用真实 OCCT 直接 API 对 `getEdges(prev)` 首选边构造 19 次 chamfer 链、无法使用 journal edge selector。
- **修复（R6.6）**：`computeFilletRimRoles` 新增 `inputJournal` 参数，按输入 solid 的 face/edge 句柄与 `kernel.isSame` 几何推导每条父边的两张原邻面角色键；只把邻接这两张原邻面的新生边界边纳入 `fillet-rim`（按原方案 L284 的 `roleIndexKey` 字典序分配 `'a'`/`'b'`），端弧边界不再混入同一 `'rim'` 桶。因推导基于几何句柄而非 `adjacent.faces`，嵌套 `fillet-rim` 父边同样成立。`fillet.ts` / `chamfer.ts` 传入 `sourceJournal`。
- **修复证据**：新增 `packages/core/test/topology-journal/dressup-journal-selector.test.ts`（2 tests）：① 单步 `chamfer`/`fillet` 后恰好 2 条唯一 `alive` 的 `fillet-rim` 边（`side:'a'`/`'b'`），零 split；② 4 步 `cad.chamfer` 链完全由 `cad.edgeRef` + 嵌套 `cad.topo('edge', ..., { type:'fillet-rim', parent, side })` 驱动，`w1=2` 与 `w1=3` 均通过，证明第一步宽度变化不破坏后续 journal 选边。本机定向复验 8 files / 78 tests 全绿。

### 8.9 R6.6 main HEAD CI annotations 修复（2026-12-28）

- 发现 `main` HEAD `234e1b09320e5470c0a639c8ed76df0ef011dbc0` 的 GitHub `CI` run `52217690187` 失败（10 条 annotations，`OSV Scan` 成功）。全部为 R4/R5 硬切后的旧断言/旧 API 残留，逐项在本机定向复现并修复：
  - `packages/core/src/api/selectors-to-refs.ts`：`edgeHandleToRef` 原用面 ordinal 调 `topoKeyForOrdinal(..., 'edge', fo-1)`，改为从 `ctx.edges` 反查真实边 ordinal 后取 journal `TopoKey`；接缝/退化边（`<2` 邻面）仍返回 `undefined`。修复 `selectors-seam.test.ts` 2 条 `E_TOPO_NOT_FOUND`。
  - `packages/core/src/api/fillet-variable.ts`：删除无用 `isTopoKeyEdgeEntry` import 与空 `if` 块（`Empty block statement` annotation）。
  - `test/parity-engines/query-parity.test.ts`：`faceBySelector` 断言升级到结构化 `TopoKey`（`origin:'var:a'`、`role:{type:'named',name:'top'}`）。
  - `test/api/revolve-probe.test.ts`：删除依赖已移除 `runtimeLineage.outputTablesByPart` 的旧探针，改为有效 XZ 截面 revolve 的 `TopoJournal` 回归（`rev-face`/`bottom`/`top`）。
  - `test/api/dual-kernel-pattern-acceptance.test.ts`：P1-10 更新为 `instanceRole` 0 基定义槽位与 brepkit/grid 诚实 `noTracking`。
  - `test/api/extrude.test.ts`：双向 `backwardLength` 路径无权威 profile-segment 历史，R3.2/R4/R5 口径为显式 `noTracking`，断言从伪造 `cap-top`/`cap-bottom`/`wall` 角色改为零伪造 `topoKey===null`。
  - `test/api/extrude-history.test.ts`：R5 `evo.edges[].targets` 只含 0 基 `kind:'edge'` 目标，不再含旧 M3 face targets；4 个 `indexed('wall', i)` 侧面由 `evo.generated` 的结构化角色断言。
  - `test/brep/engine/brepkit-clone-fix.test.ts`：clone 的 identity 血统在 occt × brepkit 三版本均继承 6 个源语义面；fillet 仅在有原生历史通道的 occt 上产出 `named`/`fillet-face`，brepkit 三版本诚实 `noTracking`、零伪造角色。
- **本机定向验证**：受影响 8 files / 78 tests 全绿；核心拓扑定向 7 files / 31 tests 全绿；改动文件 `eslint` 与 core `tsc --noEmit` 全绿。未跑 CI profile 或全量回归。

### 8.10 R6.6 `15f5ef1b` 剩余 CI 失败修复（2026-12-28）

- `15f5ef1be2e06d4af93caf1f745cf95f51394268` 的 GitHub `CI` run `52225508312` 失败（`OSV Scan` 成功）；与上一 HEAD `234e1b09` 日志对比，剩余 4 类错误全部是 R4/R5 硬切前已存在、且此前被 10 条 annotations 掩盖的存量问题：
  - `guard:exports-imports`：3 个集成测试经包子路径 `@faicad/faijs/topology/naming/part-lineage` 白盒 import 未声明导出；改为仓内标准相对路径 `../../../core/src/topology/naming/part-lineage`（p4-l3-e2e / lineage-wiring / v53-lib-brep-dispatch）。
  - `test/extra/ops/fai-drill-tapped.test.ts`：`drillBrepPath` 自 R0/R3.6 删除 `hole:N` 序号伪角色后不再产出孔壁 `FaceTopoRef`，`item.target` 显式缺席；断言由 `toBeDefined()` 改为 `toBeUndefined()`。
  - `test/extra/ops/fai-drill-tapper.test.ts`：旧用例传字符串 role 被 R4/R5 硬切判 `E_TOPO_ROLE_INVALID`；拆成两条——结构化 `TopoKey` 在无命名上下文裸形状上报 `E_TOPO_NO_ROLE_TABLE`，旧字符串 role 报 `E_TOPO_ROLE_INVALID`。
  - `packages/tests/faijs/fillet/fillet-per-edge-brepkit.test.ts`：brepkit 的 XZ 草图+定向 extrude 是显式 `noTracking` 形状，`cad.edgeRef` 拒绝无持久身份的边；保留原几何，改用 CadQuery 几何选择器 `cad.edges(part0, expr)` 逐条选 12 条边（Selection 携活句柄、不依赖 TopoKey），缺陷清单按新选择序标定为 `failures=[2,4]` / `degenerate=[0,1,7]`（2 条 `E_FILLET_RADIUS_TOO_LARGE` + 3 条 `E_FILLET_DEGENERATE_MESH`，与原缺陷总数及语义一致）。
- **本机单步验证**：`check-package-exports-imports.mjs` OK；core 2 files / 40 tests、tests 4 files / 14 tests 全绿；改动文件 `eslint`、core + tests `tsc --noEmit` 全绿。未跑 CI profile 或全量回归。
