# 2026-12-26 拓扑系统重构方案修正说明

本文件是 `docs/plans/2026-12-26-topology-system-refactor-plan.md` 的随行修正说明。原方案文件不改；按用户要求，凡实现与方案原文不一致或需要补充实现口径的部分，统一记录在这里。

## 1. 数据结构与角色口径

- `TopoJournal.removed` 保持单一 `ReadonlySet<string>`；内部墓碑键为 `${kind}\0${origin}\0${roleIndexKey(role)}`，避免 face/edge/vertex 同名角色互相遮蔽。该编码仅用于内部桶键，不是外部交换格式。
- `Role` 的 `instance.base` 允许继续嵌套 `Role`（含嵌套 `instance`），用于表达多层阵列。允许的 Role/kind 组合为：
  - face：`named` / `indexed` / `instance` / `fillet-face` / `adjacent`（相邻面在 face 上不生成，但规范化不额外拒绝兼容对象）
  - edge：`named` / `indexed` / `instance` / `adjacent` / `xsect` / `fillet-rim`
  - vertex：`named` / `indexed` / `instance` / `adjacent` / `incident`
- 传播过程中任一 kind 的历史/hash 通道不可用或不确定性出现时，整次 `propagateJournal` 输出退化为 `noTracking`：不造墓碑、不透传 parent、不按序号猜测继承。单 kind 的历史通道缺失不会产出部分可信的混合账本。
- 传播中的刚性变换优先使用 `identityByOrdinal`，避免平移/旋转改变子形状 hash 后被误判为墓碑。
- `lastOp` 目前以 `unknown` 承载，新 op 写入 `{ op: '<opName>' }`；`cad.evolution` 的新投影格式留待后续收敛，不把它当作稳定对外契约。

## 2. Origin 与运行时约束

- 变量绑定 origin 采用 `var:<identifier>`。显式 `originKey` 必须 ASCII 字母开头、字符集 `[A-Za-z0-9._:-]`、长度不超过 128、至少含一个冒号，禁止 `var:`/`stmt:` 前缀。
- 同一绑定点在单次运行内首次出生可占用 `var:<name>`；再次执行同一绑定点的无显式 `originKey` 出生返回 `noTracking`，不抛 rebind 错。显式 `originKey` 由运行内占用表按 birth 谱系判定：同谱系派生允许，无关谱系复用抛 `E_TOPO_ORIGIN_REBIND`。
- `runCode` 全量重置时同时清空 origin 占用表与根 origin 绑定栈。
- 脚本 `cad.topo(kind, origin, role)` 的 `origin` 字符串按显式 `originKey` 校验；运行期 `role` 只接受结构化对象，字符串 role 抛 `E_TOPO_ROLE_INVALID`。外部 JSON 只通过 `encodeRole` / `decodeRole` / `exportTopoKey` / `importTopoKey` 边界转换。
- `originKey` 已加入 box / cylinder / cone 的 options schema 与未知键白名单；extrude/revolve/fillet/chamfer 从参数对象读取 `originKey`。

## 3. 算子接入状态与过渡口径

- 已接入 journal 出生或传播：`box` / `cylinder` / `cone`、`translate`/`rotate`/`scale`/`alignTo`/`locate`/`place`/`copy`/`clone`/`mirror` 的继承型自动传播、直拉伸 `extrude`/`pad`（含 upTo/backwardUpTo/both 的定长路径）、`revolve`、`union`/`subtract`/`intersect`、`fillet` / `chamfer`、`linearPattern` / `circularPattern` / `gridPattern` / `rectangularPattern` / `mirrorJoin`。
- 布尔结果新增交线边 `xsect[faceKeyA,faceKeyB]`；新交点按 `incident` 关联可区分的非 seam 边 key（至少 2 条）。若邻面缺失 role，该新边不赋 role。
- 圆角/倒角生成 `fillet-face(parentEdgeKey)`；新边界边按相邻存活面的 `roleIndexKey` 字典序分配 `fillet-rim(parent,'a'|'b')`，两侧无法区分或多条边界边归为 `'rim'`。当生成面数与父边 key 数不一一对应时，不猜测配对，不生成 fillet 派生角色。
- `sphere` / `wedge` 以及尚未接入的算子当前不产生持久角色：显式挂 `noTracking` 或保持无 journal，后续 `cad.topo`/解析按 `E_TOPO_NO_ROLE_TABLE`（message 含 no-tracking）拒绝。`shell`、`fai_drill`、`splitByPlane` 等仍走旧面命名/无 journal 路径，计划中的 journal 传播与多输出身份尚未接入，属于后续迁移项。
- 为降低存量测试破坏，旧 `roleTable`/`lineage` 载体与 `{ kind:'edge', faces:[...] }` 边输入仍在运行期保留兼容读取；`fillet`/`chamfer` 优先消费运行时 `TopoKey` 与外部 `ExportedTopoKey`。`cad.history` 保留为 `cad.evolution` 的运行时非 JSDoc 别名；`cad.lineage` 已从命名空间与符号表删除。旧载体与兼容输入将在后续提交中按方案 P3.4 删除。

## 4. 视图拾取桥

新增 `packages/core/src/topology/journal/view-bridge.ts`（内部模块，不在公开 `./topology/journal` 子路径导出）：

- 每个 Shape 快照首次入桥分配进程内 `snapshotToken`（`WeakMap<Shape, token>`），不写入 `ReferenceId`，不持久化。
- `topoKeyToReferenceId(shape, occurrenceId, key)` 仅在 journal 存在、非 noTracking、key 为唯一 alive 且单 ordinal 时生成并登记 `ReferenceId`。
- `referenceIdToTopoKey(shape, refId)` 先校验登记记录存在、`ownerShape` 严格等于入参 Shape 且 snapshotToken 一致；因此 shape 重算产生新对象后，旧 `ReferenceId` 立即返回 `undefined`，不会按 ordinal 误配。反向解析只接受能唯一对应单个 alive key 的 ordinal；split/未追踪/越界返回 `undefined`。
- 显示行来源：调用方可通过 `registerShapeDisplayRows(shape, rows)` 注入 faijs 侧提供的拓扑↔显示行映射；未注入时默认按 `topology|<kind>|<f>|<e>|<v><ordinal0+1>` 生成单 occurrence 约定 ReferenceId。跨 worker 调用时桥只在持有 Shape/journal 的侧运行，主线程仅传纯数据 RPC。

## 5. 诊断与验证说明

- 运行时错误码提示表已补齐 `E_TOPO_NO_ROLE_TABLE`、`E_TOPO_DELETED`、`E_TOPO_UNKNOWN_KIND`、`E_TOPO_ORIGIN_LEGACY`、`E_TOPO_ORIGIN_REBIND`、`E_TOPO_ORIGIN_INVALID`、`E_TOPO_ROLE_INVALID`。
- 静态诊断 `E_ORIGIN_STATIC_REBIND` 已覆盖“重赋值 RHS 为 op 调用但不引用同名变量”；`E_ORIGIN_MULTI_BIND` 的多绑定点静态检测尚未在所有词法分支落地（同块重复声明仍由既有 `E_VAR_REDECLARED` 优先拒绝），作为后续项保留。
- 本机为 8G/2 核弱机，按仓规未跑整条 CI profile，只做单步验证：
  - `tsc -p packages/core/tsconfig.json --noEmit`
  - `tsc -p tsconfig.type-tests.json --noEmit`
  - `vitest run test/topology-journal/journal-core.test.ts test/topology-journal/topo-runtime-smoke.test.ts test/topology-journal/topo-bridge-and-dressup.test.ts`
- 新增测试覆盖：Role 规范化/编码/嵌套深度/重命名/墓碑/compact/rebase、runtime box/translate/topo/fillet-face/boolean/pattern、view-bridge 往返与旧快照拒绝、fillet-rim 派生、untracked shape 的 no-tracking 行为。