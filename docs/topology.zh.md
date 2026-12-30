# faijs 拓扑架构与使用说明

[English](topology.md) | 中文

> 本文是 faijs 拓扑体系的当前状态参考：什么才是持久身份、`TopoJournal` 如何随 `Shape` 传播、脚本、宿主与显示拾取如何配合使用，以及每一步会抛出哪些错误码。规范性契约条款位于 [api-contract.zh.md](api-contract.zh.md)（§11 与 §21）；本文解释这些条款背后的架构，并给出受支持的使用方式。拓扑是只属于 BREP 的能力：`cad_mesh` 形状不携带任何拓扑身份。

## 1. 设计目标

拓扑要回答一个问题：几何重建、改参、变量改名或保存恢复之后，脚本或宿主如何指认「同一张面、同一条边或同一个顶点」？faijs 用一组简洁规则来回答。

- **地址不是身份。** 内核序号或显示 `ReferenceId` 只是快照地址，只在一次执行、一个内核、一代 mesh 内有效；它用于查找与拾取，永远不作为身份保存。
- **唯一身份坐标。** 持久身份是运行时 `TopoKey = { kind, origin, role }`；三个字段全部一致才指向同一个子形状。
- **origin 是 Shape 对象。** `FeatureOrigin = Shape`，即脚本 Shape 变量求值得到的 Shape 对象。运行时 origin 从不是字符串、包装对象或显式 key；字符串只存在于外部 `ExportedTopoKey` JSON 形态。
- **账本是唯一载体。** `TopoJournal` 以不可变叠加层挂在 `Shape` 自身；执行期没有并行的演化表、角色表或谱系图，账本也从不序列化。
- **只做精确解析。** 解析严格从 key 到账本、再到当前序号与活内核句柄；缺失、已删除或歧义条目一律抛出带码错误，没有几何打分或 hint 回退。
- **整结果降级。** 当某个 op 无法权威地映射历史或角色时，整个输出挂显式 `noTracking` 账本，而不是伪造角色；不支持的组合绝不猜测。
- **只支持 BREP。** 只有 BREP 形状携带拓扑身份、账本与拓扑表；mesh 形状的拓扑引用以 `E_TOPO_MESH_UNSUPPORTED` 拒绝。
- **只有一套 mesh。** 一个 BREP 零件每次执行只三角化一次，拓扑行由同一份三角化结果构建，保证拓扑编号与显示拾取一一对应；违反不变式立即以 `E_TOPO_FACE_MESH_MISMATCH` 失败。

## 2. 架构总览

```mermaid
flowchart LR
  S["Script and API queries"] --> K["Runtime TopoKey { kind, origin: Shape, role: Role }"]
  K --> R["resolveTopoKey: journal lookup by anchor"]
  R --> J["TopoJournal overlay chain on Shape"]
  J --> H["Current BREP ordinal and handle"]
  K --> X["ExportedTopoKey JSON boundary"]
  J --> N["ExecutionResult.naming rows"]
  N --> V["View bridge: ReferenceId to TopoKey"]
  D["SelectorRuntime display row tables"] --> V
  V --> P["Display picking and DisplayCrosswalk"]
  E["cad.evolution: root lastOp snapshot"] --> J
```

实现按职责分层，每层只负责一件事。

| 层次 | 主要模块 | 职责 |
|---|---|---|
| key 与角色模型 | `topology/journal/types.ts`、`role.ts`、`support-table.ts` | 定义 `TopoKey`、`Role`、规范化、角色编码、8 种角色 × 3 种 kind 的矩阵，以及运行时能力门禁 `hasRoleSupport` |
| 账本 | `topology/journal/overlay-journal.ts`、`shape-journal.ts`、`primitive-roles.ts` | 出生账本、传播、墓碑与 split 处理、层压缩，以及 `journalOfShape` 挂载 |
| origin 与边界 | `topology/journal/origin.ts`、`origin-context.ts`、`origin-guard.ts`、`origin-validation.ts`、`root-origin-call.ts` | 规范导出名、同名写回校验与重锚定、JSON 边界转换、重命名辅助函数 |
| 解析 | `topology/journal/resolve-topo-key.ts`、`topo.ts` | 构造 key，以及精确的 key 到句柄解析 |
| 命名 | `topology/naming/*` | `ExecutionResult.naming` 行（`topoKey` 加显示 `hint`）、命名解析器、离线旧数据迁移 |
| 选择桥 | `api/selectors-to-refs.ts`、`api/face-by-selector.ts`、`api/face-ref.ts`、`api/edge-ref.ts` | 把语义选择器与 1 基序号转换为运行时 `TopoKey` |
| 显示桥 | `topology/journal/view-bridge.ts`、`topology/display-crosswalk.ts`、`CadRuntime` 拾取方法 | 只在当前 Shape 快照内双向映射 `ReferenceId`、面组命中与运行时 `TopoKey` |
| 演化 | `topology/evolution-query.ts`、`api/evolution.ts` | 挂在根账本 `lastOp` 上的单步 `ShapeEvolution` 快照 |

一次建模步骤在系统中的流转如下。

1. op 完成输出 `Shape` 的收尾；顶层脚本绑定登记规范导出名，并校验任何同名派生写回。
2. op 经 `createBirthJournal` / `propagateJournal` 建立出生账本或传播输入账本，由 `hasRoleSupport` 把关，结果作为叠加层账本挂到输出 `Shape`。
3. 同名派生写回把新账本中所有桶 origin 与嵌套角色 origin 重锚定到新 `Shape`，然后释放旧 Shape 的导出名。
4. 脚本通过 `cad.topo`、选择器辅助函数或序号辅助函数取得运行时 `TopoKey`；key 的顶层 `origin` 锚定到查询所在的 Shape。
5. `resolveTopoKey` 按锚定 Shape 遍历账本，按角色找到活条目，再把其中保存的序号映射为当前 Shape 上的 BREP 句柄。
6. 宿主读取 `ExecutionResult.naming` 行与视图桥在显示拾取和运行时 key 之间转换；`cad.evolution` 读取根账本的 `lastOp` 快照。

## 3. 数据模型

### 3.1 运行时 key、角色与外部形态

运行时 `TopoKey` 有三个字段：`kind`（`'face' | 'edge' | 'vertex'`）、`origin`（锚定 `Shape`）、`role`（结构化 `Role` 对象）。`TopoRef`、`FaceTopoRef`、`EdgeTopoRef` 与 `VertexTopoRef` 都是同一运行时 key 的别名或收窄形态。

| 角色类型 | 负载字段 | 允许的 kind | 含义 |
|---|---|---|---|
| `named` | `name` | face、edge、vertex | 构造词表里的稳定名称，如 `top`、`cap-top`、`wall` |
| `indexed` | `base`、`index` | face、edge、vertex | 按基名与 0 基序号标识的构造词表条目，如序号为 0 的 `wall` |
| `instance` | `base`、`index` | face、edge、vertex | 阵列复制中定义槽位 `index` 对应的条目 |
| `adjacent` | `faces` | edge、vertex | 恰由两张命名面夹出的边，或至少触及三张面的顶点 |
| `xsect` | `faces` | edge | 由两个相交邻面 key 描述的布尔交线边 |
| `incident` | `edges` | vertex | 由至少两条关联边 key 描述的顶点 |
| `fillet-face` | `parent` | face | 由父边 key 经圆角或倒角生成的面 |
| `fillet-rim` | `parent`、`side` | edge | 圆角或倒角曲面的边界边，由父边与 `a`、`b` 或 `rim` 侧标识 |

- 8 × 3 兼容矩阵由 `normalizeRole(role, kind)` 强制校验；面用 `adjacent` 或边用 `fillet-face` 等禁止组合会抛 `E_TOPO_ROLE_INVALID`。
- 构造器 `namedRole`、`indexedRole`、`instanceRole`、`adjacentRole`、`xsectRole`、`incidentRole`、`filletFaceRole`、`filletRimRole` 位于 `@faicad/faijs/topology/journal`。`roleIndexKey(role)` 是诊断与账本索引使用的内部规范排序键，不是运行时身份字符串。
- 运行时 API（`cad.topo`、`resolveTopoKey`、`fillet.edges`）只接受结构化 `Role` 对象；传入角色字符串会抛 `E_TOPO_ROLE_INVALID`。
- 外部 JSON 形态是扁平的 `ExportedTopoKey { kind, origin: string, role: string }`，其中 `origin` 是合法 JS 变量名，`role` 是 `encodeRole` 生成的规范 JSON。唯一的转换入口是 `exportTopoKey(runtimeKey)` 与 `importTopoKey(exported, resolveShape)`，以及脚本形态的 `cad.exportTopoKey` 与 `cad.importTopoKey`。

### 3.2 TopoJournal

- **挂载方式。** `journalOfShape(shape)` 从以 Shape 对象为键的 `WeakMap` 读取账本（`shape-journal.ts`）。账本属于进程内数据，从不序列化。
- **层结构。** 每个 op 追加一层不可变叠加层。一层包含 `faceDeltas`、`edgeDeltas`、`vertexDeltas`（从桶 origin Shape 到「`roleIndexKey` → `TrackedEntity`」映射）、按 kind 加角色作键的 `removed` 墓碑集合、可选的根自有 `lastOp`，以及显式 `noTracking` 标记。深链会经 `compactJournal` 自动压缩，且不改变查询结果。
- **条目。** `TrackedEntity` 为 `{ role, ordinals, state: 'alive' | 'split', hashes? }`。序号是当前 Shape 的 BREP 子形状枚举的 0 基下标。`split` 状态或多序号条目对单值解析而言存在歧义；被墓碑命中的条目处于 `deleted` 状态。
- **查询。** `lookupJournalForAnchor(journal, kind, role)` 按锚定查询从最新层走向最旧层，并在遇到增量或墓碑时停止。`lookupJournal(journal, kind, bucketOrigin, role)` 查询显式桶 origin。`listLiveEntries(journal, kind)` 枚举带桶 origin 的活条目，供命名与诊断使用。
- **出生与传播。** 构造类 op 调用 `createBirthJournal`，为精确构造词表写入角色。继承类 op 调用 `propagateJournal`，输入解码后的内核历史映射；存活条目保留 `(origin, role)` key 并更新序号，新生条目得到 `xsect`、`incident`、`fillet-face`、`fillet-rim` 等派生角色，消失条目变成墓碑。若历史通道不可用、被截断或前后不一致，整个输出挂显式空 `noTracking` 账本。
- **显式未追踪状态。** `noTracking` 账本没有父层、没有 `lastOp`、没有墓碑。对它解析会抛 `E_TOPO_NO_ROLE_TABLE`（消息含 `no-tracking`），绝不回退到几何猜测。
- **能力门禁。** `hasRoleSupport(opKind, kind, role, engineId)` 是唯一运行时门禁。只有 OCCT 权威；`brepkit` 恒返回 false，`smlib` 默认 false。出生词表覆盖各基本体（`box`、`cylinder`、`cone`、`sphere`、`wedge`、`torus`、`ellipsoid`）、`extrude`/`pad` 与 `revolve`。阵列 op（`linearPattern`、`circularPattern`、`gridPattern`、`rectangularPattern`、`mirrorJoin`）产出 `instance(base, k)`。布尔 op 继承角色并补充 `xsect` 边与 `incident` 顶点；`fillet` 与 `chamfer` 补充 `fillet-face` 与 `fillet-rim`；`shell` 与 `fai_drill` 传播继承的面与边角色；变换、复制与镜像继承角色。列入不支持集合的 op（`applyMatrix`、`generalTransform`、`pocket`、`boss`、`splitByPlane`、`loft`、`sweep`、`unifySameDomain`、`heal`、`simplify`）以及表中不存在的 op 都会产出显式 `noTracking` 账本。

### 3.3 origin、规范导出名与同名写回

- 运行时 `origin` 永远是 `Shape` 对象。公开查询结果（`cad.topo`、`topoKeyForOrdinal`、命名行、`faceBySelector`、选择器桥、`resolvePickedFaceHit`）的顶层 `origin` 锚定到查询所在的 Shape。内部账本桶与嵌套 `Role` 的 origin 字段记录来源 Shape，属于存储细节；同名写回后它们会重锚定到新 Shape。
- 顶层脚本变量绑定给 Shape 一个规范导出名。函数局部与匿名输出未绑定，无法导出（`E_TOPO_ORIGIN_UNBOUND`）。任一时刻一个变量名只映射一个 Shape；`const alias = part0` 这类别名绑定不会增加第二个规范名，一个 Shape 记录了多个导出名会触发 `E_TOPO_ORIGIN_AMBIGUOUS`。
- 把已有变量名重绑到不同 Shape 会以 `E_TOPO_ORIGIN_REBIND` 拒绝，唯一例外是同名派生写回：新账本按出生谱系派生自旧 Shape 的账本（追踪与 `noTracking` 账本一视同仁）。引擎先校验派生关系，再把新账本的 origin 从旧 Shape 重锚定到新 Shape，释放旧 Shape 的导出名，最后绑定新 Shape。裸调用 `cad.fillet(part0, ...)` 等价于显式赋值 `part0 = cad.fillet(part0, ...)`。
- 导出边界把 Shape origin 连同嵌套 `Role` origin 递归转换为变量名。`exportTopoKey` 在 Shape 没有规范名时抛 `E_TOPO_ORIGIN_UNBOUND`，在有多个规范名时抛 `E_TOPO_ORIGIN_AMBIGUOUS`；`importTopoKey` 校验名称格式并要求 resolver 返回规范且已追踪的 Shape，非法名抛 `E_TOPO_ORIGIN_INVALID`，裸 `sN` 行号 origin 抛 `E_TOPO_ORIGIN_LEGACY`，无法解析抛 `E_TOPO_ORIGIN_UNRESOLVED`。
- `renameOriginInSource(source, oldName, newName)` 通过 AST 作用域遍历改写变量绑定；`renameOriginInExportedRefs(refs, oldName, newName)` 改写导出的 JSON 引用以及嵌套角色 origin 字符串。运行时 key 持有 Shape 对象身份，因此变量改名不需要改写运行时引用。

### 3.4 命名行、视图桥与演化

- **命名行。** `ExecutionResult.naming` 把每个零件映射到 `{ source, faceNaming, edgeNaming, vertexNaming }`。每条命名行按 0 基序号索引，携带 `{ topoKey: TopoKey | null, hint }`。`hint`（`FaceHint`、`EdgeHint`、`VertexHint`）只是显示元数据，不参与身份与解析。`captureTopoRef(row)` 与 `captureTopoKeyFromNamingRow(row)` 返回持久 key，key 为 null 时抛 `E_TOPO_NOT_FOUND`。
- **视图桥。** 内部桥只在显示 `ReferenceId` 与运行时 `TopoKey` 属于同一 Shape 快照时做双向转换。显示行只能来自 faijs 拥有的 `SelectorRuntime` 映射（`faceReferenceByRowIndex`、`edgeReferenceByRowIndex`、`vertexReferenceByRowIndex`），经 `registerSelectorRuntimeDisplayRows` 或 `registerShapeDisplayRows` 绑定；桥从不自造 `ReferenceId` 字符串。记录按 `occurrenceId`、快照 token 与 `ReferenceId` 键入，持有 owner Shape 的 `WeakRef`，并放在有界 LRU 中。重算之后的旧引用、split 条目、未追踪形状与未绑定 key 都返回 `undefined`。
- **运行时拾取端点。** `CadRuntime.resolvePickedReference(partName, refId, occurrenceId?)` 把拾取到的显示 `ReferenceId` 映射为运行时 key；`resolvePickToReference(partName, occurrenceId, key)` 把 key 映射回 `ReferenceId`；`resolvePickedFaceHit(partName, hit, occurrenceId?)` 把 handle 显示模式的面组命中经 `DisplayCrosswalk` 映射到 BREP 面序号再得到运行时 key；`handleViewBridgeRpc(request)` 是纯数据的跨 worker 端点。在 handle 显示模式下，`DisplayCrosswalk` 按一对 `(mesh.id, mesh.generation)` 把每个显示面组映射到 `faceIndex1` 与 `brepHandle`，过期 mesh 代际解析为 `undefined`。
- **演化。** 根账本层拥有 `lastOp: JournalLastOp = { op, snapshot? }`，子层从不继承。`cad.evolution(shape)` 只读该 Shape 自身根层的 `lastOp`，返回可 JSON 序列化的 `ShapeEvolution`，包含 `coverage`、记录与 `generated`、`modified`、`deleted`、`unchanged` 分组。该属性缺失或账本未追踪时，`coverage` 为 `'none'`，且不会返回更早 op 的快照。

## 4. 使用说明

### 4.1 脚本：构造、选择与解析拓扑

```js
let part0 = cad.box(MM(30), MM(40), MM(50))
let top = cad.topo('face', part0, { type: 'named', name: 'top' })
let e = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
let part1 = cad.fillet(part0, { edges: [e], radius: MM(2) })
```

- `cad.topo(kind, shape, role)` 在查询 Shape 的账本中按结构化角色查找，返回顶层 `origin` 锚定到该 Shape 的运行时 key。角色缺失抛 `E_TOPO_NOT_FOUND` 并列出可用角色；同一角色存在于多个 origin 下抛 `E_TOPO_AMBIGUOUS` 并要求传入具体来源 Shape；未追踪 Shape 抛 `E_TOPO_NO_ROLE_TABLE`。
- 运行时 key 可用于边与面参数槽，例如 `fillet` 与 `chamfer` 的 edges、`shell.openFaces`、`draft.faces`，以及 `extrude`、`drill`、`pocket`、`punchHole`、`fai_drill` 的 `upTo` 目标；这些 op 在执行时于当前输入 Shape 上解析 key。
- `cad.faceRef(shape, n)` 与 `cad.edgeRef(shape, n)` 接受 1 基序号，返回当前执行中该序号唯一对应的活运行时 key。越界序号抛 `E_TOPO_NOT_FOUND`，split 条目抛 `E_TOPO_AMBIGUOUS`，未追踪 Shape 抛 `E_TOPO_NO_ROLE_TABLE`，非 BREP Shape 抛 `E_TOPO_MESH_UNSUPPORTED`。序号是快照地址：不要持久化，也不要生成依赖序号的脚本。
- 生成脚本时应优先使用语义选择：`cad.faceBySelector(part0, '>Z')` 沿某轴或命名视图取最外侧的面并返回 `FaceTopoRef`；`'>Z'`、`'|Z'`、`'%PLANE'`、`'|Z and %PLANE'` 这类选择器字符串也可直接用于面和边参数槽。邻面不足两张的接缝边与退化边会被跳过；如果选择器只命中这类边，调用抛 `E_SELECTOR_EMPTY`，并提示收窄选择器或改用显式引用。

### 4.2 脚本：持久化与恢复引用

```js
let top = cad.topo('face', part0, { type: 'named', name: 'top' })
let saved = cad.exportTopoKey(top)
// saved = { kind: 'face', origin: 'part0', role: '{"type":"named","name":"top"}' }
let restored = cad.importTopoKey(saved)
// restored.origin === part0 (the current top-level Shape bound to that variable name)
```

- `cad.exportTopoKey(ref)` 返回纯 JSON，可用于 PMI 数据、场景数据或外部存储。`cad.importTopoKey(exported)` 从当前脚本顶层作用域解析变量名，并要求与规范导出名一致；拥有自有作用域的宿主调用 `importTopoKey(exported, resolveShape)`。
- 导出的 `origin` 必须是裸的合法 JS 标识符。`var:part0`、`hole:left`、`fcstd:Pad001` 这类带前缀形式、空串与非标识符都会抛 `E_TOPO_ORIGIN_INVALID`；`s12` 这类裸行号 origin 抛 `E_TOPO_ORIGIN_LEGACY`；resolver 无法绑定到规范且已追踪的 Shape 时抛 `E_TOPO_ORIGIN_UNRESOLVED`。
- 源码与存储 JSON 中的变量改名分别由 `renameOriginInSource` 与 `renameOriginInExportedRefs` 处理；运行时 key 引用 Shape 对象，不需要改写。
- 同名派生写回保留变量名，并把拓扑重锚定到新 Shape；请在新 Shape 上重新查询角色，不要导出仍持有已取代 Shape 的旧 key。

```js
let part0 = cad.box(MM(30), MM(40), MM(50))
let e0 = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
part0 = cad.fillet(part0, { edges: [e0], radius: MM(2) })
let parent = cad.topo('edge', part0, e0.role)
let rim = cad.topo('edge', part0, { type: 'fillet-rim', parent, side: 'a' })
let exported = cad.exportTopoKey(rim) // origin is 'part0'; nested parent origin is also 'part0'
```

### 4.3 查询与诊断

```js
let evo = cad.evolution(part1)
// evo.op === 'fillet', evo.coverage, evo.generated / evo.modified / evo.deleted / evo.unchanged
```

- `cad.evolution(shape)` 返回产出 `shape` 那一步 op 的演化快照；`cad.history` 只是运行时别名，不是文档推荐写法。
- 宿主诊断与 UI 消费读取 `ExecutionResult.naming` 行，并调用 `captureTopoRef(row)` 取得运行时 key；`topoKey` 为 null 时没有仅靠 hint 的回退路径。
- 存量旧引用的离线迁移使用 `@faicad/faijs/topology/naming` 中的 `migrateLegacyRefs(refs, sourceAtCapture, options?)`。它只转换无歧义的旧角色与可核实的行绑定；未迁移输入按下标返回。运行期解析从不调用它。

### 4.4 宿主集成

1. 执行完成后读取每个零件的 `ExecutionResult.naming`，或以零件名或复合体叶子显示键调用运行时拾取端点。
2. 渲染端上报拾取的显示 `ReferenceId` 时，调用 `resolvePickedReference(partName, refId, occurrenceId?)`；结果是可回灌到建模语句的运行时 `TopoKey`，快照过期、元素 split 或形状未追踪时返回 `undefined`。
3. 需要高亮或聚焦已保存的运行时 key 时，调用 `resolvePickToReference(partName, occurrenceId, key)`；它返回当前快照拥有的显示 `ReferenceId` 或 `undefined`。
4. 在 handle 显示模式下，用 `resolvePickedFaceHit(partName, hit, occurrenceId?)` 映射面组命中；它复用 `DisplayCrosswalk` 与 `SelectorRuntime` 面行表所用的同一账本序号。宿主只消费这些结果，绝不另建第二份拓扑映射；拓扑与显示 mesh 面编号不一致会抛 `E_TOPO_FACE_MESH_MISMATCH`。
5. 跨 worker 边界时，只向 `handleViewBridgeRpc` 发送纯 DTO，绝不传 Shape 对象、句柄或账本。应答为 `{ ok: true, result }`（`result` 是 `ExportedTopoKey`、`ReferenceId` 或 `null`），或 `{ ok: false, code, message }`（`E_VIEW_BRIDGE_RPC_INVALID`）。接收侧用 `importTopoKey(dto, resolveShape)` 恢复运行时 key。

```js
const reply = runtime.handleViewBridgeRpc({
  op: 'topoKeyToReferenceId',
  partKey: 'part0',
  occurrenceId: 'o1',
  key: { kind: 'edge', origin: 'part0', role: JSON.stringify(e.role) },
})
// reply = { ok: true, result: '<reference id>' } or { ok: true, result: null }
```

### 4.5 库与工具开发

- 公开子路径为 `@faicad/faijs/topology/journal`（类型、角色构造器、规范化、`encodeRole` / `decodeRole`、`exportTopoKey` / `importTopoKey`、`topo`、`hasRoleSupport`、`journalOfShape`、origin 改名辅助函数）与 `@faicad/faijs/topology/naming`（hint 类型、解析上下文、命名行构建器、`captureTopoRef`、`migrateLegacyRefs`）。视图桥属于内部模块，不导出。
- 需要精确解析 key 时调用 `resolveTopoKey(key, { shape, journal: journalOfShape(shape), kernel })`；传入 `expandSplit: true` 可把 split 条目展开为所有匹配句柄。解析器返回活内核句柄，任何失败都抛出带码的 `TopoRefError` / `TopoKeyError`。
- 新增 op 必须在能力表中声明角色词表，并通过 defineOp 边界写 `createBirthJournal` 或 `propagateJournal` 层。绝不能按序号或几何发明角色；没有权威通道时给整个输出挂显式 `noTracking` 账本，并在 `packages/core/test/topology-journal/` 下补测试。
- `topoKeyForOrdinal(journal, kind, ordinal, anchorShape)` 是把唯一活序号转换为锚定到当前查询 Shape 的运行时 key 的辅助函数；对未追踪、split 或缺失条目返回 `null`。

## 5. 错误码参考

| 错误码 | 抛出时机 | 处理方式 |
|---|---|---|
| `E_TOPO_NO_ROLE_TABLE` | Shape 挂的是显式 `noTracking` 账本 | 使用受支持的 op 或引擎，或避免在匿名与未追踪形状上使用拓扑引用 |
| `E_TOPO_NOT_FOUND` | 角色或序号不存在、越界或无所属 | 查看消息列出的可用角色，并对正确的 Shape 查询 |
| `E_TOPO_DELETED` | 条目被上游编辑打上墓碑 | 改用仍然存活的角色或面 |
| `E_TOPO_AMBIGUOUS` | 命中 split 条目，或角色存在于多个 origin 下 | 传入具体来源 Shape，或在 API 支持处使用 `expandSplit` |
| `E_TOPO_ROLE_INVALID` | 角色格式非法、运行时传角色字符串，或角色与 kind 不匹配 | 使用该 kind 允许的 8 种结构化角色之一 |
| `E_TOPO_UNKNOWN_KIND` | `kind` 不是 `face`、`edge` 或 `vertex` | 传入受支持的 kind |
| `E_TOPO_MESH_UNSUPPORTED` | 对非 BREP 或 mesh Shape 请求拓扑 | 拓扑只支持 BREP；mesh 形状留在 `cad_mesh` |
| `E_TOPO_ORIGIN_INVALID` | 把字符串、包装对象或非法名用作 origin | 运行时传 Shape 对象，导出 JSON 用裸 JS 标识符 |
| `E_TOPO_ORIGIN_LEGACY` | 导出的 origin 是旧 `sN` 行号 | 用 `migrateLegacyRefs` 做离线迁移 |
| `E_TOPO_ORIGIN_UNBOUND` | Shape 没有规范导出变量名 | 把 op 结果绑定到顶层脚本变量 |
| `E_TOPO_ORIGIN_AMBIGUOUS` | Shape 记录了多个导出名 | 每个 Shape 只保留一个顶层规范名 |
| `E_TOPO_ORIGIN_UNRESOLVED` | 导入 resolver 无法返回规范且已追踪的 Shape | 从脚本作用域解析当前顶层变量名 |
| `E_TOPO_ORIGIN_REBIND` | 已有变量名被重绑到无关 Shape | 只有同名派生写回可以复用变量名 |
| `E_SELECTOR_EMPTY` | 选择器只命中接缝边或退化边 | 用几何子句收窄选择器，或改用 `cad.topo` / `edgeRef` |
| `E_VIEW_BRIDGE_RPC_INVALID` | 视图桥 RPC 请求的 op 或载荷非法 | 按文档发送纯 DTO 字段 |
| `E_ORIGIN_MULTI_BIND` | 静态检查：同一作用域出现第二个同名持久绑定位置 | 每个名字只保留一个绑定位置 |
| `E_TOPO_FACE_MESH_MISMATCH` | 拓扑与显示 mesh 的不变式被破坏 | 快速失败；作为 faijs 缺陷上报，宿主不要自行重算映射 |

## 6. 边界与非目标

- mesh 几何没有拓扑身份：`cad_mesh` 形状、STL 与 3MF 导入不携带角色、账本或 `TopoKey`。
- 面号与边号从不是可移植身份，也从不构成跨内核或持久化契约。
- 解析不做几何打分、hint 回退或序号猜测；所有失败都显式带码。
- 账本、角色表与显示映射从不序列化；只有 `ExportedTopoKey` JSON 跨越存储边界。
- 运行时 origin 从不是字符串、包装对象或 `originKey` 字段；旧数据只通过显式离线迁移或导入边界进入。

## 相关文档

- [API 契约](api-contract.zh.md)：§11 与 §21 的规范性拓扑条款，含面与 mesh 不变式及角色矩阵。
- [Ops API 清单](ops-api-inventory.zh.md)：`cad.topo`、`cad.faceRef`、`cad.edgeRef`、`cad.evolution` 及相关查询的生成参考。
- [错误手册](error-cookbook.zh.md)：运行时错误码的最小复现与正确写法。
- [库开发指南](library-dev-guide.zh.md)：op 编写、`defineOp` 边界与公开子路径规则。
