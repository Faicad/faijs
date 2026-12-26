# faijs 拓扑体系重构开发方案

> **状态**：方案（未实施）
> **优先级**：优先评审、优先实施（用户指定；`faijs-freecad` 的边血统转换支持以本方案产出的 `TopoRef` 与角色规范为前置依赖）
> **日期**：2026-12-26
> **核对基线**：`faijs` `main` 分支 commit `e8115c41`（`0.54.0` 版本线，`git pull --ff-only gitcode main` 后）
> **实施范围**：`faijs` monorepo 的 `packages/core`（`@faicad/faijs` 引擎与 `cad` 命名空间）及必要的契约测试/文档；npm 发布仍只涉及 `@faicad/faijs` 与 `@faicad/faijs-all` 两个包。不在本方案内实施 `faijs-freecad` 转换器改造，跨仓衔接只规定对外接口契约；转换器侧计划路径为 `../faijs-freecad/docs/plans/2026-12-26-edge-lineage-and-faijs-topology-refactor-plan.md`。

## 0. 原始需求（用户原话）

> @docs/analysis/2026-12-25-current-status-and-next-steps.md  阅读这份文档，分析其中提到的’如何提高参数化比例 第一梯队——边血统‘，其方案是否合理。还有，为何faijs不能兼容freecad的拓扑系统呢？faijs的拓扑其实并没有经过设计，是各种时期、各种需求和模式的杂凑，能否优化faijs的拓扑设计。然后写一份开发计划方案，包括可能的faijs拓扑体系重构，以及在faijs-freecad里支持所谓的边血统。

> 这样，faijs 拓扑体系重构这个单独写出一份新的文档，放在../faijs自己的对应目录里。这个方案先评审和实施。

---

## 1. 目标、范围与非目标

### 1.1 目标

1. 把 faijs 拓扑域里分散的**身份（identity）**、**持久引用（reference）**、**即时查询选择器（selector）**、**瞬态内核句柄（handle）**和**视图/场景行 ID（view id）**五类概念彻底分离，每类概念只有一个权威类型与一个权威存储位置。
2. 让**边和顶点拥有与面同级的原生 `(origin, role)` 身份**，不再用“两个邻面的 role 对”冒充边身份；支持圆角/倒角等 dressup 新生元素及多步 dressup 链（chained dressup）的稳定边引用。
3. 消除拓扑解析中的运行期模糊匹配兜底与隐式猜测：持久 `TopoRef` 在运行期只做精确查表与归属校验，查不到即明确报错，绝不静默选错边。
4. 保持 `cad` 单链 BREP、无运行期降级的架构（见 `AGENTS.md` 的 BREP 红线），并满足“拓扑数据必须来自 faijs、且与显示拾取的 mesh 一一对应”的约定（`AGENTS.md` 第 172 行）。

### 1.2 非目标（本方案不做）

- 不让 faijs 原生解析 FreeCAD 的 `MappedName`、`shadow` 或 `StringHasher` 字符串（那是转换期离线证据问题，不属于 faijs 运行时契约）。
- 不把 `cad_mesh` 网格面并入 `cad` 的拓扑身份体系；`cad` 仍是唯一 BREP 链，`cad_mesh` 独立命名空间不变。
- 不改动 `identity.ts` 既有 `ReferenceId` / `FaceId` / `EdgeId` / `ShapeId` 字符串编码格式，以免破坏场景树与外部宿主。
- 不在本方案内改变 `fillet`/`chamfer` 的变半径/多尺寸等几何能力边界；拓扑重构只保证“引用对的边不选错”，不放宽内核算子本身的能力门禁。

---

## 2. 现状核查（源码事实）

以下事实均在 `e8115c41` 基线逐文件核对，路径相对 `packages/core/src/`：

| # | 现状问题 | 代码位置与事实 |
|---|---|---|
| 1 | **边引用形态多路并存、互不通约** | `fillet`/`chamfer` 的 `edges` 输入分散支持：① `{kind:'edge', faces:[RoleQualifier, RoleQualifier]}`（`topology/naming/types.ts:48-58`，`api/fillet.ts:101-104` 硬校验 `faces.length === 2`）；② selector 字符串；③ `Selection`（`api/selection.ts`，持当前 owner 句柄，注释说明不可持久化）；④ Edge `Shape`（`isSame` 归属校验）；⑤ `'all'`；⑥ `allowOrdinals` 开关下的 `number`（`api/chamfer.ts:78`）。此外 GUI 侧另用 `identity.ts` 的 `ReferenceId` / `EdgeId`。 |
| 2 | **序号 0 基 / 1 基混用，报错文案与实现矛盾** | `api/edge-ref.ts:24` 参数为 1 基；`topology/naming/lineage-resolve.ts:105` 按 1 基取 `ctx.edges[ordinal - 1]`；而 `topology/evolution-types.ts` 的 `EdgeSubShapeEvolution` 注释声明 **0 基**边序号；`identity.ts:26-28` 的 `ShapeId` 示例 `o1.f0`（0 基）与 `FaceId` 示例 `o1.f1`（1 基）并存。`api/fillet.ts:99` 报错提示“检查边 ordinal 是否从 1 开始”，但其 `resolveFilletEdges` 分支（`fillet.ts:161-199`）对非字符串/非 Selection/非 Shape 的条目一律 `as EdgeTopoRef` 送入解析，裸 number 实际不可用。 |
| 3 | **`origin: StmtId` 绑定物理行号** | `cad-runtime/direct-executor.ts:1162` 生成 `id: \`s${unit.lineNo}\``，`lang/metadata-extractor.ts:2220` 生成 `asStmtId('s' + spec.line)`。脚本前插一行、格式化换行、或将一行链式语句展开成多行写回，`FaceTopoRef.origin` 与 `roleTable` 键全部漂移。 |
| 4 | **演化/命名事实多份并行存储且类型、解释不一致** | 同一事实同时挂在 `ShapeSlot`（`shape/types.ts` / `shape.ts:241-244`）的 `roleTable`、`faceEvolution`、`evolutionSource`、`evolution` 与 `Shape.evolution` 上，外加 `topology/naming/lineage.ts` 独立维护的 `LineageGraph`（`nodes` + `byPart` + `byStmt` + Shape 弱引用映射）。`LineageValue` 为 `string \| string[] \| { geomKey, ... }` 混型（`lineage-resolve.ts:65-70` 有对 TS `never` 的兼容窄化）。`faceEvolution` 在 `lineage.ts:101-114` 当 `Map<序号, 序号[]>` 解释，在 `lineage-resolve.ts:93` 遇到非 Map（HashEvolution 对象）直接变成 `undefined` 走 `no-evolution`。 |
| 5 | **同名 API / 概念多义** | `api/api-namespace.ts:218-220` 将 `evolution`、`history`、`lineage` 指向同一个函数（返回最近一次 op 快照），而 `topology/naming/lineage.ts` 的 `LineageGraph` 又是跨语句谱系图；`LineageEdgeOrdinal`（1 基）与 `EdgeSubShapeEvolution`（0 基）都用“lineage 边序号”语义命名。 |
| 6 | **谱系反查与演化合并含猜测规则** | `lineage.ts:475-482` 的 `nodeConsuming(part)` 遍历 nodes 返回第一个 `inputs` 含该 `PartName` 的节点——同一变量被分支复用或重赋值时走错分支；`lineage-resolve.ts:96` 多输出只取 `outputs[0]`；`lineage-resolve.ts:133` 用 `node.evolution.get(o) ?? [o]` 把演化表里不存在的序号默认当“原样保留”，把已删除/未追踪实体映射成存活。 |
| 7 | **解析器带运行期模糊兜底与分发漏洞** | `topology/naming/resolve-edge.ts:55-58` 给 `resolveFaceTopo` 传空 hint `{kind:'face'}` 落入 `resolve-face.ts:217-233` 的全形状几何打分 `geometric-fallback`；`resolve-edge.ts:108-123` 用两侧面集合笛卡尔积取共享边，再按 `length + midpoint distance` 以 `HINT_MARGIN = 1e-6` 打分决胜（单位相关、对称短边不可分）。`topology/naming/resolver.ts:36-44` 用 `if face / else if edge / else if vertex / else` 分发，任何未知 `kind` 都落入 `resolveDerivedFaceTopo`。 |
| 8 | **边历史数据已存在但未进入持久角色传播** | 内核 `BrepEvolutionData` 已提供 `edgeModifiedIndexed` / `edgeGeneratedIndexed` / `edgeDeletedIndexed`（`brep/engine/types.ts:206-208`、`brep/subshape-evolution.ts:5-11`），`brep/subshape-evolution.ts` 已有解码器，`brep/face-evolution.ts:677-686` 也解码了 `edges`——但仅用于生成单次 `cad.evolution` 快照，且在解码异常时 `catch { edges = undefined }` 静默丢弃；持久角色传播仍只覆盖 face。 |

**判断**：这些不是单一 API 缺参数的问题，而是缺少统一的“拓扑身份模型 + 随 Shape 传递的演化账本 + 精确解析器”。重构应围绕这三点一次性收敛，而不是在现有字段上再叠加新的引用包装。

---

## 3. 设计原则与硬约束

1. **一个事实一个家**：`TopoJournal` 是持久角色到当前子形状映射的唯一真值来源；`roleTable` 等旧字段在过渡期只作为由 journal 派生的只读视图，不双写。
2. **持久引用与即时查询严格分离**：持久引用（`TopoKey` / `TopoRef`）可序列化、可跨参数重算复用；即时查询（`Selection`、selector 字符串）在当前 Shape 快照上按几何谓词求值。即时查询是用户显式选择，**绝不作为持久引用解析失败后的自动兜底**。
3. **零运行期尝试**：持久 `TopoRef` 的运行期解析只有精确查表和 `isSame` 归属检查，**不执行几何打分、不执行 hint fallback、不做 try/catch 重选**。`cad` 链上 BREP op 失败直接报错暴露，不做运行期降级（对齐 `AGENTS.md` BREP 红线）。
4. **拓扑权威在 faijs，且与显示拾取 mesh 一一对应**：所有拓扑身份、邻接和角色传播由 faijs 产出；宿主/上层应用不自建拓扑。`TopoKey` 与视图拾取对象之间的桥必须经过 faijs 内部的拓扑/网格对应关系建立，保证拾取到的边与传给建模 op 的边是同一条拓扑实体。
5. **多内核诚实传播**：通过 `getBrepApi()` 的 L1 接口获取内核历史原语；`origin/role` 派生与账本合并在 `packages/core` TS 层完成（不往 `occt-wasm` 塞业务命名逻辑）。某内核/算子缺可靠边历史原语时，不给未追踪边伪造 role，精确引用如实返回 `not-found`。
6. **JSDoc 只写唯一标准写法**（`AGENTS.md` 第 180 行、`docs/AGENTS.md`）：兼容别名、旧 `faces` 对形式、序号桥等只保留运行时兼容，**不写入 JSDoc 的说明、`@param` 描述或 `@example`**，生成的 API 手册默认只展示标准写法。

---

## 4. 目标架构设计

### 4.1 五层概念分离总表

| 层 | 概念 | 生命周期 | 权威类型 | 禁止事项 |
|---|---|---|---|---|
| L0 | 内核子形状句柄 | 单次运行、单个 Shape | `BrepHandle` | 写入脚本源码当跨会话身份；未经 `isSame` 跨 Shape 使用 |
| L1 | 持久拓扑身份与引用 | 跨特征、跨参数重算、可 JSON 序列化 | `TopoKey`（`TopoRef` 与之同构） | 包含 kernel hash、运行期句柄或打分 hint |
| L2 | 即时查询选择器 | 当前 Shape 快照一次查询 | `Selection` / selector 字符串 | 作为持久身份失败的隐式回退 |
| L3 | 拓扑演化账本 | 随 `Shape` 函数式值传递 | `TopoJournal`（不可变 overlay 结构） | 按变量名反查消费者；未映射序号默认透传 |
| L4 | 视图/场景行 ID | GUI 拓扑树与拾取快照 | `identity.ts` 的 `ReferenceId` / `EdgeId` / `FaceId` | 直接作为建模 op 的持久身份参数 |

序号基准约定：**faijs 内部统一 0 基 `ordinal`**（与 `getSubShapes` 数组下标一致）；角色字符串里的局部索引 `i` 也用 **0 基**（与既有 `wall:0` 一致）；只有对外兼容旧 1 基参数时，在边界函数做一次显式转换且变量名带 `1Based`。

### 4.2 持久身份与出生锚点

新目录 `packages/core/src/topology/journal/` 作为拓扑重构的统一实现位置（公开导出经既有子路径入口按仓内导出规范登记）：

```ts ignore-check
// Design sketch: exported types added by this plan (English JSDoc in implementation).
export type FeatureOrigin = string & { readonly __brand: 'FeatureOrigin' }

export type TopoKeyKind = 'face' | 'edge' | 'vertex'

/** Canonical serializable topological reference for faces, edges, and vertices. */
export interface TopoKey {
  readonly kind: TopoKeyKind
  readonly origin: FeatureOrigin
  readonly role: string
}

/** Persistent TopoRef is structurally identical to TopoKey. */
export type TopoRef = TopoKey
```

`FeatureOrigin` 生成优先级（在语句执行/元数据锚点生成处统一调用纯函数，唯一实现）：

1. 显式 `originKey`：语句元数据或宿主执行配置提供显式 `originKey` 时优先使用。`faijs-freecad` 转换器后续用 `"fcstd:" + encode(ObjectName)` 指定，使身份不依赖生成代码的排版。
2. 左值绑定名：语句为 `let pad = ...` / `const pad = ...` 等单值绑定且未指定 `originKey` 时，默认 `origin` 为 `"var:<变量名>"`（`PartName` 重赋值时以语句绑定身份为准——同一变量名在同一脚本作用域内若被重复赋值，用“声明位置语句索引 + 变量名”消歧，避免重赋值串身份）。稳定性质：插空行/注释、改缩进、链式调用显示展开或单行写回，均不改变该 origin。
3. AST 逻辑语句路径兜底：无左值的匿名链式语句按 AST 语句块内逻辑序号与调用深度生成路径（如 `stmt:<index>/chain:<depth>`），**不再使用物理行号**。

`StmtId`（`sN`）继续用于 `ExecutionAnchor`、`beforeStatement`/`afterStatement` hook 与调试断点，不改其字符串格式；内部维护显式 `StmtId ↔ FeatureOrigin` 映射，`roleTable` 旧只读视图允许用 `StmtId` 查询（内部转成 `FeatureOrigin` 查 journal）。

旧四类 `TopoRef` 的收敛映射：

- 面 `{kind:'face', origin, role, hint}` → 新扁平 `{kind:'face', origin, role}`；`hint` 不再属于新 `TopoRef` 类型（仅调试输出时可由 resolver 附带说明，不参与解析）。
- 旧边 `{kind:'edge', faces:[A, B], hint?}`、旧点 `{kind:'vertex', faces, hint?}` → 移出标准类型，保留内部 `legacy-ref-adapter.ts` 把旧结构转成确定性查询（见 §4.6）；新生成的脚本不再使用该结构。
- `DerivedFaceTopoRef`（`kind:'derived-face'`）→ 从持久 `TopoRef` 联合类型移出，改为显式即时查询构造器（例如 `cad.betweenFaces(...)` 返回 `Selection`）；原有调用由运行时兼容函数委托，不写进 JSDoc 示例。

### 4.3 原生边/顶点角色命名规范（唯一事实源 `role-spec.ts`）

所有角色字符串的生成与反解析集中在 `topology/journal/role-spec.ts`（纯函数，带单测），不在各算子里手拼字符串。

| 算子族 | 面角色（继承/对齐） | 新增原生边角色 | 新增顶点角色规则 |
|---|---|---|---|
| 直拉伸 `extrude` / `pad` / `pocket` | `cap:bottom`、`cap:top`、`wall:i`（沿用） | `prof-bottom:i`（底轮廓第 i 段边）、`prof-top:i`（顶轮廓第 i 段边）、`side-edge:i`（第 i 个轮廓顶点拉出的侧棱） | `corner-bottom:i`、`corner-top:i`（对应第 i 个轮廓角点） |
| `revolve` | 旋转壁与端盖角色（补齐确认现有 role 名） | `rev-rim:i`（母线第 i 段扫出的圆边/轮廓边角色，由轮廓段与端盖类型确定性区分） | 按母线端点角色派生 |
| 布尔 `union` / `subtract` / `intersect`（含 `fuse`/`cut`/`common` 兼容名） | 未改面经内核 modified/unchanged 映射继承原 `(origin, role)` | 存活原边继承原 `(origin, role)`；新生交线边 `origin` = 本次布尔语句 `FeatureOrigin`，`role` = `xsect:<faceRoleCodeA>~<faceRoleCodeB>`（由两个来源面角色编码按字典序规范化拼接；同角色多交线按段几何端点规范编码区分，不可分则不赋单一 role） | 由相邻面角色组合确定性派生，不可分不赋单一 role |
| 阵列/镜像 `pattern` / `mirror` | 未改实例面：`<原role>`；变换副本：`<原role>@inst:<instCode>` | 存活原边 `<原edgeRole>`；副本 `<原edgeRole>@inst:<instCode>`（`instCode` 为实例相对基准变换矩阵的定精度规范化编码，**不用数组下标**，删其它实例不漂移） | 同面规则 |
| `fillet` / `chamfer` | 未改面继承原 role；新圆角/倒角面 `fillet-face:<parentCode>` | 未改且存活的原边**继承原 `(origin, role)`**；被消耗的原边记入墓碑（不在当前活表中）；新圆角边界边 `origin` = 本次 dressup `FeatureOrigin`，`role` = `fillet-rim:<parentCode>:a` / `:b`（a/b 仅在能按两个邻面角色确定性区分时分配；不能区分时用 `<parentCode>:rim` 单集合角色，不强行猜 a/b） | 由所属圆角面角色确定性派生，不可分不赋单一 role |

关键细则：

- `<parentCode>` 是父边 `TopoKey`（`kind + origin + role` 规范序列化）的确定性编码（例如可读转义串或 `sha1` 前 12 位十六进制 + 固定前缀，全仓统一一个函数）。
- **禁止** `gen:fillet:<index>` 这类按“本轮生成面/边数组下标”命名的持久角色（`topology/naming/role-name.ts:63` 的 `generated` 角色只可用于非持久统计，不可作为持久 `TopoKey.role`）。
- 圆锥/球面等只有一个不同邻面的 seam 边：seam 边本身不进入 fillet/chamfer 默认候选（与现有 `isSeamEdge` 行为一致），但顶点/边角色表对合法非 seam 闭合边（如圆柱顶圆边：邻接 `cap:top` 与 `wall:0`，有两个不同邻面、仅 1 个顶点）**正常赋 role，不按顶点数 1 判退化**。

### 4.4 唯一账本 `TopoJournal`（结构、传播与内存）

```ts ignore-check
// Design sketch: single immutable journal attached to each Shape slot.
import type { BrepHandle } from '../../brep/engine/types'
import type { FeatureOrigin, TopoKeyKind } from './types'

/** Tracked entity set for one (origin, role) key on a Shape snapshot. */
export interface TrackedEntity {
  readonly handles: readonly BrepHandle[]
  readonly state: 'alive' | 'split' | 'consumed'
}

/** Overlay over a parent journal so long chains copy deltas only. */
export interface TopoJournal {
  readonly parent?: TopoJournal
  readonly faceDeltas: ReadonlyMap<string, TrackedEntity>
  readonly edgeDeltas: ReadonlyMap<string, TrackedEntity>
  readonly vertexDeltas: ReadonlyMap<string, TrackedEntity>
  /** Set of `${kind}:${origin}\0${role}` removed in this op (tombstones for deletion diagnostics). */
  readonly removed: ReadonlySet<string>
  /** Single most-recent op snapshot for cad.evolution; stored in exactly one place. */
  readonly lastOp?: ShapeEvolution
  readonly originByStmt?: ReadonlyMap<string, FeatureOrigin>
}

export declare function journalLookup(journal: TopoJournal, kind: TopoKeyKind, origin: FeatureOrigin, role: string): TrackedEntity | undefined
export declare function propagateJournal(inputs: readonly unknown[], opOrigin: FeatureOrigin, opKind: string, history: unknown): TopoJournal
```

传播规则（`propagateJournal` 是唯一写入入口）：

1. **随 Shape 值直传，不做变量名反查**：`cad.fillet(input, ...)` 直接读 `input` slot 的 `topoJournal`，经本算子的历史映射计算出输出 journal。废弃 `LineageGraph` 里按 `PartName` 查“第一个消费者”的路径；同一个输入 Shape 被两条支路分别消费、或变量被重赋值后旧引用再被使用，各自得到的输出 journal 相互独立、互不污染。
2. **多输入显式合并**：`fuse(a, b)` / `cut(a, b)` 把 `[a, b]` 的 journal 作为显式输入数组传入，利用各自 `origin` 命名空间合并面/边/点表；对同一 `(origin, role)` 在多输入同时出现的合并结果重算 `alive`（合并句柄去重后恰 1 个）或 `split`（>1 个）或 `consumed`（0 个）。
3. **状态机闭包**：对上游每个 `(origin, role)`，通过本 op 的 modified/unchanged 索引映射求其在结果 shape 中的存活句柄集合：
   - 映射到 0 个输出 → `state: 'consumed'`（记 `removed` 墓碑供错误诊断，活查询按不可解析处理），**严禁**用 `?? [old]` 把原序号当结果序号透传；
   - 映射到 1 个 → `state: 'alive'`，保留原 `(origin, role)`；
   - 映射到 N 个（≥2） → `state: 'split'`，记录全部子实体 handle，单值解析默认报 `E_TOPO_AMBIGUOUS`。
   - 本 op 新生成的子形状按 §4.3 规则分配 `origin = opOrigin` 的新角色写入 `edgeDeltas`/`faceDeltas`。
4. **按目标类型过滤索引历史**：解码 `*Indexed` 编码时复用 `brep/subshape-evolution.ts` 的解析规则（提取共享解码纯函数，不在两处各写一份 `*Indexed` 数组解析），并**严格按目标 `kind`（face=4、edge=6、vertex=7）过滤**，防止布尔/圆角历史里不同子形状类型的 target position 混入。解码失败必须返回“该通道无历史”（上层不伪造追踪），禁止像 `face-evolution.ts:683` 那样 `catch` 静默吞掉后当作不变。
5. **L2/L3 入口为空追踪**：`import_brep` 等直接给 `TopoJournal` 初始化为空三表 + 空 `removed`（保留 `lastOp` 空快照），不伪造 `origin`；其上调用持久 `TopoRef` 返回明确 `not-found`（错误信息标明 `no-tracking`），几何选择器 `Selection` 照常可用。
6. **内存与性能**：overlay 查找沿 `parent` 链深度优先（当前 op delta 优先），链深大时用路径压缩（每 k 层或超过阈值 compact 一次）或持久 Map 结构保证读复杂度有界；delta 里的只读 handle 数组直接复用引用，不深拷贝未变项。性能基准放 `packages/core/bench/topology-journal.bench.ts`（用 `npm run bench -w @faicad/faijs` 显式运行，不进默认测试集），覆盖 1→20 级 dressup 链的写入与解析曲线。

### 4.5 核心算子接入顺序与角色覆盖清单

先明确**算子角色支持表**（代码内常量表，测试与转换器都可查询）：`hasRoleSupport(opKind, kind, rolePattern): boolean`。只有写入该表且经过对拍测试的角色组合，才对外声明为可持久引用。

- 首批必达算子（覆盖 dressup 主链路）：
  - 草图轮廓来源：`sketchOnPlane` / `createSketch` 的轮廓段索引到 `extrude`/`pad`/`pocket` 的 `wall:i`、`side-edge:i`、`prof-top:i`、`prof-bottom:i` 对齐（明确草图 0 基段序号与 `i` 的映射，L0 `profile` 轮廓 fallback 若无法保证同一角色则列入不支持持久边角色）。
  - 基础体：`box` / `cylinder` 的棱与圆边角色（例如 `box` 的 12 条棱用确定性几何角色 `edge:<i><j>` 或方向角色，必须先确认现有 `faceRef` 在 box/cylinder 上的 role 命名并保持一致风格）。
  - 布尔 `union` / `subtract` / `intersect` 与 `pattern` / `mirror`：保留边继承与 `@inst:<instCode>`。
  - `fillet` / `chamfer`：未动边继承、被耗边墓碑、新生圆角面/棱由父边派生、同一条链上第 2 个 dressup 引用第 1 个 dressup 新生棱。

### 4.6 统一解析器与 `fillet`/`chamfer` 输入收敛

唯一解析入口 `resolveTopoKey(ref: TopoKey, ctx: { shape: Shape, journal: TopoJournal, kernel: BrepApi, expandSplit?: boolean })`：

1. 校验结构与 `kind`：只允许 `'face' | 'edge' | 'vertex'`，其余一律抛 `E_TOPO_UNKNOWN_KIND`（使用穷尽 `switch`，修掉 `resolver.ts:42` 的 `else` 落入 derived 问题）。
2. 从 `journalLookup` 精确查 `(origin, role)`：未找到或 `consumed` → 抛 `E_TOPO_DELETED` / `E_TOPO_NOT_FOUND`（若 shape 为无追踪 L2/L3 输入，错误码用 `E_TOPO_NOT_FOUND`、message 标 `no-tracking`）；`alive` 时验证 handle 属于 `shape` 当前 BREP 的对应类型子形状集合（`kernel.isSame` 过滤）；`split` 时默认抛 `E_TOPO_AMBIGUOUS`，只有调用方显式传 `expandSplit: true` 才返回全部句柄。
3. **运行期解析函数内不出现任何 `scoreCandidate`、`outcomeOf`、`hint` 打分或 `geometric-fallback`**；旧打分工具函数仅留在显式几何选择器内部使用。错误码沿用 `TopologyError` / `faijsError` 体系并同步错误码清单文档。

`fillet` / `chamfer` 的 `edges` 统一归一化：

- 标准写法只暴露持久 `TopoRef`（或 `TopoRef[]`）与 `Selection` / 选择器字符串（按 `docs/api-contract.md` 既有约定选定唯一主推荐形式写入 JSDoc，其余兼容形式只在运行时代码处理）。本方案主推荐：`TopoRef` 字面量（或数组）用于跨特征持久引用，`Selection` 用于即时几何筛选。
- 内部收敛为单一函数 `resolveEdgeInputsToHandles(input, edges, opts): BrepHandle[]`，按分支显式处理：扁平 `TopoRef`（调 `resolveTopoKey`）、旧 `faces` 对 adapter、`isSelection`、selector 字符串、Edge `Shape`、`'all'`，最后统一 `isSame` 去重并验证属于 `input`。删除 `fillet.ts:196-198` 把裸 number 当 `EdgeTopoRef` 强转的分支（裸 `number` 仅在 `allowOrdinals` 显式开启的兼容入口处理，报错文案写清真实支持的输入类型与序号基准）。
- 旧 `faces` 对 adapter 的确定性规则：只用两个 `RoleQualifier` 在 journal 精确查到的面集合，求共同邻接的、属于当前 shape 的边集合；结果恰 1 条则返回，0 条报 `not-found`/`deleted`，>1 条报 `E_TOPO_AMBIGUOUS`。**不做 hint 打分挑选**。

`cad.edgeRef` 与 `cad.faceRef` 等旧入口的运行时兼容：

- `cad.edgeRef(shape, ordinal1Based)` 内部先反查该序号边 handle 在 journal 中对应的 `(origin, role)`：查到则返回**原生扁平 `TopoKey`**（不再是 `faces` 对）；查不到再退回确定性 adapter 可处理的表示或明确报错。JSDoc 与生成手册只展示标准 `TopoRef` 写法，不把序号桥写成推荐用法。
- `cad.evolution` 为规范函数名；`cad.history`、`cad.lineage` 保留为同一函数的运行时别名引用，不写入 JSDoc 说明或示例。

### 4.7 视图拾取桥（与 mesh 显示一一对应）

- 新增内部桥模块 `topology/journal/view-bridge.ts`：
  - `topoKeyToReferenceId(shape, occurrenceId, key): ReferenceId | undefined`：经 journal 找到该 `TopoKey` 在当前 shape 的实体，确认其拓扑序号，并按 faijs 内部拓扑 ↔ 显示网格对应表（faceRanges / 边索引映射由 faijs 侧统一提供，上层不自算）生成 `ReferenceId`。
  - `referenceIdToTopoKey(shape, refId): TopoKey | undefined`：从 `ReferenceId` 解出当前快照实体，校验其属于当前 shape，再反查 journal 持有该 handle 的 `(origin, role)` 返回 `TopoKey`；反查不到返回 `undefined`（GUI 侧可退回即时 `Selection` 并提示“仅当前快照有效”，绝不编造 role）。
- 不改动 `identity.ts` 中任何 `ReferenceId` / `FaceId` / `EdgeId` / `ShapeId` 的字符串格式与编码函数，只增加上述显式桥接函数；若场景 occurrence 或快照变更导致 ordinal 失效，桥函数返回 `undefined` 而不是取邻近项。

---

## 5. 分阶段实施计划（全部为待办项）

> 每步流程纪律（摘自 `faijs/AGENTS.md`）：先写/跑自己的测试 → 单独跑可能受影响的测试 → 通过后才跑统一 CI（**严禁通过跑 CI 找 bug**，CI 唯一入口 `node scripts/ci.mjs --profile=<profile>`，本地先跑 `--profile=static`，通过后再跑 `--profile=pr-fast` 或目标 profile）。测试 stderr 零容忍：故意触发错误的测试必须 spy `console.warn/error` 并断言，不得出现未捕获的 `stderr |` 输出。所有 vitest 配置 `allowOnly: false`，不新增未登记 `.skip`。公开 TS 类型签名改动同步写 `.test-d.ts`（`expectTypeOf` 正向 + `@ts-expect-error` 负向）。新增导出 API 与参数必须通过 `check-api-test-coverage.ts`（本包 `test/` 内覆盖 L1/L2），代码注释与 commit message 用英文（conventional commits），提交时按用户全局规则先 `git pull --rebase` 同步，并同时推送 `gitcode` 与 `origin`（GitHub）。

### 阶段 P1：基础类型、角色规范与纯函数账本（不侵入现有运行行为）

- [ ] **P1.1 核对 L1 历史原语面**：逐项核对 `packages/core/src/brep/engine/primitives.ts` 的 `BrepEngineApi` 与 `handle-bridge.ts` 的 `getBrepApi()` 已暴露的 `*WithHistory` 方法（`fuseWithHistory`、`cutWithHistory`、`filletWithHistory`、chamfer/extrude/pattern 对应方法）返回的 `BrepEvolutionData` 字段（`modifiedIndexed`/`deletedIndexed`/`edgeModifiedIndexed`/`edgeGeneratedIndexed`/`edgeDeletedIndexed` 等）及各字段在 occt 与 brepkit 下的真实填充情况。产出核对表写进 PR 描述；若某边通道缺纯原语，先只在已有原语可用处接入，确需上游补纯原语时按 `occt-wasm` 规则单独小 PR 且不在未发版前强依赖。
- [ ] **P1.2 建立 `packages/core/src/topology/journal/` 骨架**：新建 `types.ts`（`FeatureOrigin`、`TopoKey`、`TrackedEntity`、`TopoJournal`）、`role-spec.ts`（§4.3 所有角色构造函数、解析函数、`<parentCode>` 编码、算子角色支持表 `hasRoleSupport`）、`origin.ts`（显式 `originKey` → 左值 `var:` 绑定 → AST 路径的 `FeatureOrigin` 生成与 `StmtId` 映射）、`overlay-journal.ts`（`journalLookup`、delta 写入、tombstone 记录、`compactJournal` 及 `propagateJournal` 的纯数据组合部分）。所有新增导出 JSDoc 用英文且只写标准形式。
- [ ] **P1.3 抽出共享的按 kind 过滤的历史索引解码纯函数**：在 `brep/` 内从 `subshape-evolution.ts` 抽出供 face/edge/vertex 三类共用的索引映射解码器（输入 `BrepEvolutionData` 与输入 shape 索引，输出按目标 kind 过滤后的 `Map<inOrdinal0, outOrdinal0[]>` 与 deleted 集合），原 `subshape-evolution.ts` 改为调用它，保持其既有测试全绿，不复制正则/数组解析逻辑。
- [ ] **P1.4 P1 测试与类型测试**：在 `packages/core/test/topology-journal/` 新建纯函数单测（角色命名确定性、`<instCode>` 不受其它实例删除影响、`<parentCode>` 不同父边不碰撞、origin 对插空行/换行/同行展开不变、overlay 跨多层 parent 查找与 compact 一致、`alive/split/consumed` 组合闭包）；在 `packages/core/test-d/` 或 `src/**/*.test-d.ts` 添加 `TopoKey`/`TopoRef` 的 `expectTypeOf` 与 `@ts-expect-error` 负向用例。

### 阶段 P2：核心算子接入 `TopoJournal`（先影子模式）

- [ ] **P2.1 建立 Shape slot 单一挂载点与 journal 传播辅助器**：在 `shape/types.ts` 与 `shape.ts` 的 slot 结构中增加内部 `topoJournal` 字段与 `setTopoJournal`/`getTopoJournal` 访问器（`Shape` 值语义：派生新 Shape 时只由 `propagateJournal` 赋值，不从输入对象共享可变引用）；写 `applyJournalToShape(shape, prevJournals, ...)` 内部助手供各 op 调用。
- [ ] **P2.2 接入轮廓与拉伸/旋转算子**：覆盖 `sketchOnPlane`/`createSketch` 到 `extrude`/`pad`/`pocket` 的 `wall:i`/`side-edge:i`/`prof-top:i`/`prof-bottom:i` 边角色（用不对称多段轮廓 + 内孔草图测试验证段序号 `i` 与 `wall:i` 对齐）；覆盖 `revolve` 的已确认角色；`import_brep`/`profile` L2 入口挂空追踪 journal 并测试其上持久 `TopoRef` 明确报 `not-found`。
- [ ] **P2.3 接入布尔、阵列/镜像算子**：覆盖 `union`/`subtract`/`intersect`（多输入 journal 合并、存活边继承、`xsect:` 交线角色）与 `pattern`/`mirror`（`@inst:<instCode>`）；用“同一中间变量同时喂两条分支 op”和“同一变量重赋值后再引用旧引用”两组测试证明不会发生串链。
- [ ] **P2.4 接入 `fillet`/`chamfer` 及 dressup 链**：实现未动原边继承、被耗边墓碑、`fillet-face:<parentCode>` / `fillet-rim:<parentCode>` 派生规则；用参数化单测证明：对第 1 个 fillet 新生圆角棱引用再建第 2 个 dressup，修改第 1 个 fillet 的 `radius` 后仍选中同一拓扑边；闭合整圆边可作 dressup 目标；圆柱 seam 边不作为默认目标误配。删除边历史解码处静默 `catch` 吞错的行为（改为显式不可用标记，测试断言）。
- [ ] **P2.5 影子对拍开关与基准**：添加包内部测试配置开关（非脚本语法）开启“旧 `roleTable` 面解析结果 vs 新 journal 面解析结果 `isSame` 对拍”，跑通现有面命名/演化测试；编写 `packages/core/bench/topology-journal.bench.ts` 并用 `npm run bench -w @faicad/faijs` 验证 1→20 级 dressup 链账本更新与查询接近线性。

### 阶段 P3：解析器与 API 面切换（journal 成为唯一真值）

- [ ] **P3.1 实现精确 `resolveTopoKey` 与统一 `resolver.ts` 分发**：新建 `resolve-topo-key.ts`（零打分、零 hint fallback、`expandSplit` 显式契约、`isSame` 归属检查）；`topology/naming/resolver.ts` 改穷尽 `switch` + `default` 抛 `E_TOPO_UNKNOWN_KIND`；`topology/naming/errors` 或对应错误码文件补充所需错误码（沿用既有 `E_TOPO_*` 命名体系）。
- [ ] **P3.2 切换 `faceRef`/`edgeRef`/`TopoRef` 解析到 journal**：`faceRef` 标准调用返回扁平面 `TopoRef`（`origin` 用 `FeatureOrigin`），旧输入字段兼容在运行时适配；`cad.edgeRef` 有 journal 时返回原生边 `TopoKey`，无 journal 时走明确错误/兼容路径；JSDoc 只写标准 `TopoRef` 形式，重写相关函数 `scripts/gen-api-dts.ts` 对应的参数描述后按规则重新生成 `api.d.ts`（`npx tsx packages/core/scripts/gen-api-dts.ts`）及生成式 API 清单。
- [ ] **P3.3 收敛 `fillet`/`chamfer` 边输入归一化**：实现 `resolveEdgeInputsToHandles` 统一输出当前输入上的去重句柄数组；接入扁平 `TopoRef` 分支；旧 `{faces}` 对象走确定性 adapter（>1 候选报 `E_TOPO_AMBIGUOUS`，不打分）；修复 `fillet.ts` 裸 number 强转与误导性报错文案。同步更新 `packages/core/test-d/` 类型测试覆盖所有公开 `edges` 参数类型与负向类型。
- [ ] **P3.4 `roleTable` 切为 journal 派生只读投影**：修改 `shape` 层 `roleTable` 读取处，由 `topoJournal` 的面表惰性生成兼容 `Map`（值类型适配旧 `RoleValue`），内部所有写入只写 `topoJournal`；跑现有 `s2-role-coexist`、`role-coverage`、`face-evolution-chain` 等测试确认消费方行为一致；`cad.evolution` 快照只从 `topoJournal.lastOp` 投影，`history`/`lineage` 别名继续指向 `evolution` 函数对象。
- [ ] **P3.5 跨内核与测试卫生验证**：在 occt 上跑全部新增/受影响测试；在 brepkit 上跑已支持的 journal 传播测试（对缺原语项断言“诚实不伪造 role、返回 not-found”），`_test-kernels` 对拍归入仓规指定的 `test:engine-compat`/nightly 口径；所有故意报错测试加 `console.error`/`console.warn` spy 与断言，确保 stderr 零泄漏；检查并补齐所有新增导出 API 的参数级测试以过 `check-api-test-coverage.ts`。

### 阶段 P4：视图拾取桥、旧载体清理与常设文档更新

- [ ] **P4.1 实现视图拾取桥 `view-bridge.ts`**：实现 `topoKeyToReferenceId` / `referenceIdToTopoKey`（基于 faijs 内部拓扑与显示 mesh 对应数据，不写外部拓扑），测试覆盖：点选视图边转成 `TopoKey` 后直接传给 `cad.fillet` 选中同一条边、shape 重算后旧快照 `ReferenceId` 桥返回 `undefined` 而不选错边、非追踪元素返回 `undefined`。
- [ ] **P4.2 清理旧真值载体（全仓与下游消费面核对后执行）**：先 grep `packages/` 及可访问的下游仓确认 `LineageGraph` 内部反查、`slot.faceEvolution`/`evolutionSource`/`slot.evolution` 写入、`LineageValue` 混型、`faces` 对主路径的外部引用面；将仍被外部引用的导出保留为薄兼容层（内部转 journal），删除内部双写与 `lineage-resolve.ts` 的 `?? [o]`、`nodeConsuming` 参与实体解析的路径。若某外部符号仍需保留但无内部消费者，标为内部 runtime 兼容实现且不写入标准 JSDoc。
- [ ] **P4.3 更新常设文档（双语三件套同步）**：更新 `docs/api-contract.md` 与 `docs/api-contract.zh.md` 中关于 `TopoRef`、`edgeRef`、`fillet`/`chamfer` 边选择、演化查询、错误码的章节，确保只描述标准写法并满足“拓扑数据来自 faijs、与显示拾取 mesh 对应”的约束；执行 `npx tsx scripts/verify-translation-pairing.ts --write docs/api-contract.md` 更新 `docs/api-contract.i18n.yaml` 哈希；`docs/ops-api-inventory.md` 若涉签名变化按其生成命令重新生成（不手改生成清单）。常设文档中只自包含陈述规则，不引用 `docs/plans/` 文档路径。

### 阶段 P5：统一 CI、发版与双远端推送验证

- [ ] **P5.1 本地分级验证通过后跑统一 CI**：依次执行 `npm run lint`、`npm run typecheck`、`npm run test -w @faicad/faijs`（重型测试文件按本机 8GB 内存约束限制并发串行执行）、`npm run doc-sync`（本地需先 `npm run build` 以满足 `doc-typecheck` 的声明引用）；再依次执行 `node scripts/ci.mjs --profile=static` 与 `node scripts/ci.mjs --profile=pr-fast`。全部本地通过后，推送前按用户规则先同步远端（`git pull --rebase`），commit message 用英文 conventional commits。
- [ ] **P5.2 版本升级（如本阶段需发布 npm 供转换器联调）**：严格只运行 `npm run set-version -- <MAJOR.MINOR.PATCH>` 与 `node scripts/check-lockstep.mjs`，禁止手改任何 `package.json` 的 `version` 或 `@faicad/*` range；发布前阅读并遵循 `.agents/skills/faijs-npm-publish/SKILL.md`（发布 `@faicad/faijs` 与 `@faicad/faijs-all` 两个包，其余包 publish-frozen 不动）。若不立即发布 npm，则只提交代码并在下游联调仓记录所需的最低 faijs 版本。
- [ ] **P5.3 推送双远端并核验 GitHub CI**：每次推送同时推送 `gitcode` 与 `origin`（GitHub）的 `main`（或对应 PR 分支），确认两远端该分支 commit 哈希一致；随后用 `gh run list --repo Faicad/faijs --branch main` / `gh run watch --repo Faicad/faijs <run-id>` 查看 GitHub CI 状态，若 CI 失败，修复后在本地复现测试通过再推（不靠反复重跑 CI 猜 bug），直至 GitHub CI 全绿。

---

## 6. 验收判据汇总

| 维度 | 硬性判据 |
|---|---|
| 身份正确性 | 持久 `TopoRef` 解析路径中零几何打分、零 hint fallback、零 `try/catch` 重选边；解析失败抛明确 `E_TOPO_*` 错误 |
| 角色稳定性 | 插空行/格式化/一行链展开为多行后 `origin` 不变；修改上游 dressup 半径后，指向该 dressup 未变边或派生边的 `TopoRef` 仍指向同一拓扑意义的边；1→N 分裂默认报 `E_TOPO_AMBIGUOUS` 不盲选一条；1→0 删除报 `E_TOPO_DELETED` 不映射到新边 |
| 分支/重赋值隔离 | 同一中间 Shape 被多条分支消费、同一变量重赋值后引用旧值时，各分支 `TopoJournal` 独立，无跨支串边 |
| 唯一账本 | 所有内部写入只写 `topoJournal`；`roleTable` 仅为投影；face/edge/vertex 历史解码共用同一纯解码器且按目标 kind 过滤 |
| 兼容与文档 | 存量 `.faijs` 脚本无需改写；JSDoc 只含标准写法；`api-contract` 双语三件套 `doc-sync` 通过；版本号只由 `set-version` 脚本改写 |
| 测试与 CI | 新增 API 与参数 L1/L2 测试覆盖达标、`.test-d.ts` 正负向通过、测试 stderr 零泄漏、本地 `static` 与 `pr-fast` 通过、GitHub CI 全绿 |

---

## 7. 评审需拍板的设计决策点

1. **无左值匿名链的 origin 规则**：采用“显式 `originKey` > `var:<左值名>`（同作用域重复赋值附声明语句序号消歧）> AST 逻辑语句路径”三级优先级。这意味着无左值匿名链在**插入/删除前置语句**时 origin 仍可能变（插空行、格式化、同行链展开多行不变）。是否接受这一边界写入 `api-contract`？
2. **持久 `TopoRef` 标准写法与 JSDoc 推荐面**：主推荐对外标准形式定为**扁平字面量 `TopoRef`**（`{ kind: 'edge', origin: '...', role: '...' }`）写入 JSDoc 与生成手册，而 `Selection` 作为即时查询入口。是否认可 `TopoRef` 字面量作为脚本面与 AI 生成面的首选形式（可读性、可 diff 性、无额外 helper 调用），还是希望标准形式包一层构造 helper（如 `cad.topo(...)`）？
3. **角色后缀编码长度 vs 可读性**：`<parentCode>` 与 `<instCode>` 可选“可读转义串”（长、肉眼可溯源）或“`sha1` 短哈希”（紧凑、不透明）。本方案推荐：`origin` 保留可读（如 `var:pad` / `fcstd:Pad001`），`role` 内嵌的 `<parentCode>` 用定长短哈希避免嵌套多层 fillet 时 role 字符串指数膨胀（多层 dressup 链下纯转义串会每层翻倍拼接父串），`<instCode>` 用定精度变换量化串。是否认可？
4. **清理旧载体的力度**：P4.2 拟将 `lineage.ts` 的 `LineageGraph` 反查解析与多旁挂字段从内部真值链路移除（外部仍在 import 的导出符号保留薄 runtime 兼容层，不进 JSDoc）。若 P4.2 前的 grep 发现外部宿主直接依赖 `LineageGraph` 结构字段，你希望保留完整 `LineageGraph` 作为独立诊断快照（但不参与选边/选面解析），还是直接标记下个主版本移除？推荐前者（保留独立诊断快照，绝不参与身份解析），风险最小。
