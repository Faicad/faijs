# faijs 拓扑架构与使用说明

[English](topology.md) | 中文

> 本文是 faijs 拓扑体系的当前状态参考：当前态语义选择、绑定快照的实体引用（`EntityRef`）、基于 lineage 的保留与演化、建立在其上的脚本与宿主 API，以及每个入口会抛出的错误码。拓扑是只属于 BREP 的能力：`cad_mesh` 形状不携带任何拓扑身份。

## 1. 设计目标与不变量

faijs 把三个问题分开回答：如何在当前 Shape 上找到某个实体、脚本如何保留对某个实体的引用，以及保留的引用如何到达派生的 Shape。当前态选择、实体引用、lineage 是三个独立层次。

- **当前态选择。** 选择器是对单份 Shape 快照及其实体几何的纯查询。`top` 指当前外法向朝 `+Z` 的平面面；模型旋转后哪张面是 `top` 会随之改变。选择器从不读取构造历史。
- **实体引用绑定快照。** 选择结果是绑定在一份不可变 Shape 快照上的 `EntityRef { shape, kind, ordinal }`。脚本把引用存入变量即完成实体保留；变量是单次执行内唯一的保留机制。
- **lineage 只服务保留。** 当来自较早 Shape 的引用被用到派生 Shape 上时，`resolveEntity` 沿派生链逐步应用每个 op 在产出派生 Shape 当时从内核历史数据采集到的 `EvolutionEdge` 映射。目标不相关、派生路径歧义、实体已删除或分裂、历史缺失，一律抛带码错误。
- **持久化使用选择器。** 跨执行保存的引用存储 `SelectorSpec { kind, selector }`，读取时用 `cad.select` 在目标 Shape 上重新求值。`EntityRef`、`Selection`、`ordinal` 与 `EntityLocatorDTO` 一律不持久化。
- **只做精确解析。** 解析没有几何打分、序号猜测或距离回退；每个失败都显式带码。
- **只支持 BREP。** 只有 BREP 形状携带实体引用、lineage 与拓扑行；mesh 形状在每个拓扑入口都以 `E_TOPO_MESH_UNSUPPORTED` 拒绝。
- **单一 ordinal 口径。** 选择、`EntityRef`、演化映射、命名行、显示行全部使用同一套 0 基 owner ordinal；显示 `faceIndex1 = ordinal + 1` 只在 `DisplayCrosswalk` 边界换算一次。
- **只有一套显示 mesh。** 一个 BREP 零件每次执行只三角化一次，拓扑行由同一份三角化结果构建，保证拓扑编号与显示拾取一一对应；违反时立即以 `E_TOPO_FACE_MESH_MISMATCH` 失败。

硬性不变量：

- **I1 选择不看历史。** 选择器只接收当前 Shape 与其候选实体，输出当前 Shape 上的实体引用；同一 Shape 上同一选择器结果确定。
- **I2 快照不可变。** 任何产生新几何的 op 必须返回新的 `Shape` 对象；`Shape` 的 BREP 句柄只在创建期（`attachBrep`）写入一次，之后不得改写为指向另一个 BREP 实体；存活 Shape 的 ordinal 枚举保持稳定。
- **I3 身份 = 快照 + 序号。** 两个 `EntityRef` 相等当且仅当 `shape === other.shape && kind === other.kind && ordinal === other.ordinal`。`ordinal` 是 owner Shape 的 `kernel.getSubShapes(brepOf(shape), kind)` 0 基下标，永不序列化、永不作为跨内核契约。
- **I4 单一枚举顺序。** 选择器、`EntityRef`、演化映射、命名行与显示行共用同一 0 基 owner ordinal；`SelectorRuntime` 行表即以该 ordinal 为键。
- **I5 无几何回退。** 解析失败一律抛带码错误。演化捕获允许用 `kernel.isSame` 核验原样幸存的实体（hash 分桶只做预筛），但不得只凭 `hashCode` 相等判同一。
- **I6 历史只服务保留。** 演化数据不参与任何选择器求值；只在较早 Shape 上保留的实体被用到派生 Shape 上时才查询。
- **I7 只支持 BREP。** 拓扑查询、关系、`created`、`evolution` 与演化解析遇到非 BREP Shape 一律抛 `E_TOPO_MESH_UNSUPPORTED`。`brepkit` 句柄合法值可以是 `0`，因此句柄存在性判断一律用 `!== undefined`。
- **I8 面 mesh 一致性。** BREP 面 ordinal 与显示 mesh 面组一一对应；面行区间越界或 crosswalk 数据不一致时抛 `E_TOPO_FACE_MESH_MISMATCH`。

## 2. 架构总览

```mermaid
flowchart LR
  Q["Script queries: faces, edges, vertices, face, edge, vertex, select"] --> S["Current-state selector evaluation"]
  S --> R["EntityRef: shape, kind, ordinal"]
  R --> V["Script variable holds the EntityRef"]
  R --> E["resolveEntity on a derived Shape"]
  E --> L["ShapeLineage WeakMap on output Shape"]
  L --> C["EvolutionEdge kindMaps captured at op finalize"]
  C --> K["Kernel WithHistory raw data"]
  R --> H["Host view bridge: ReferenceId and EntityRef"]
  H --> D["SelectorRuntime display row tables"]
  N["ExecutionResult.naming hint rows"] --> H
  P["SelectorSpec persistence"] --> Q
```

| 层 | 模块 | 职责 |
|---|---|---|
| 实体模型 | `topology/entity/types.ts`、`errors.ts`、`ref.ts`、`index.ts` | `EntityKind`、`EntityRef`、`EntityLocatorDTO`、`SelectorSpec`、`TopoErrorCode`、`topoError`/`throwTopoError`、`entityRefOf`、`isEntityRef`、`sameEntityRef`、`isEntityKind`、`subHandlesOf`、`entityRefHandle`、`handlesToOwnerOrdinals`，并 re-export `resolveEntity` |
| 当前态选择 | `topology/selection/index.ts`、`api/cadquery-selectors/*` | 选择器语法、谓词、Z-up 命名方向词、聚簇求值，以及返回升序 0 基 owner ordinal 与步骤 trace 的 `evaluateSelectorOrdinals` |
| 脚本 API | `api/entity.ts`、`api/selection.ts`、`api/selection-shape.ts`、`api/explain-selector.ts`、`api/evolution.ts` | `cad.face/edge/vertex`、`cad.faces/edges/vertices`、`cad.select`、`cad.sharedEdge/sharedEdges`、`cad.created`、`cad.evolution`、`Selection` 类、`cad.explainSelector`、`cad.explainSelection` |
| op 实体槽位 | `api/internal/resolve-entity-inputs.ts` | 建模 op（`fillet`、`chamfer`、`shell`、`draft`、`sketchOnFace`、`punchHole`、`faceFrame`、`upTo`、`fai_drill`）共用的统一 `EntityInput` 解析器与 `EntitySlotSpec` 选项 |
| 演化与保留 | `topology/evolution/types.ts`、`lineage.ts`、`capture.ts`、`resolve.ts`、`capability.ts`、`index.ts`、`define-op.ts`、`brep/face-evolution.ts`、`brep/subshape-evolution.ts` | 每 op 捕获 frame、经 `recordRawHistory` 投递原始 `BrepEvolutionData`、`byInput`/`generated` 解码、WeakMap lineage 存储、能力表、`resolveEntity`、`evolutionOf` |
| 命名行 | `topology/naming/types.ts`、`geom-hint.ts`、`build-naming.ts`、`index.ts` | 只含 hint 的 `ExecutionResult.naming` 行，按 0 基 ordinal 索引 |
| 宿主视图桥 | `topology/view-bridge.ts`、`topology/display-crosswalk.ts`、`topology/build-face-ids.ts`、`cad-runtime/runtime.ts` | 仅限当前 Shape 快照的 `ReferenceId`/面组命中与 `EntityRef` 双向映射；跨 worker 纯 DTO RPC |
| 显示行表 | `topology/build-selector-runtime.ts`、`build-vertex-adjacency.ts` | 注册进视图桥的 `SelectorRuntime` 行索引 `ReferenceId` 表 |

一次建模步骤依次经过以下环节。

1. 建模 op 在 `defineOp` 捕获 frame 内执行；从归一化调用实参中收集 BREP 输入 Shape，连同 op 名压栈。
2. 使用内核 `*WithHistory` 辅助函数的 op 实现通过 `recordRawHistory` 投递原始 `BrepEvolutionData` 与有序 `trackedInputs`；捕获不会重跑几何建模。
3. finalize 时 `defineOp` 为每个 BREP 输出 Shape 经 WeakMap 写入 `ShapeLineage`：0 输入输出枚举全部 kind 的 `generated`；有输入的输出按输入槽各写一条 `EvolutionEdge`，携带解码后的 `kindMaps`。
4. 脚本通过 `cad.face/edge/vertex`、`cad.faces/edges/vertices(...).first()/nth()/unique()` 或 `cad.sharedEdge` 取得 `EntityRef`，可存入变量。
5. 当该引用被传给目标 Shape 是派生 Shape 的 op 时，统一槽位解析器调用 `resolveEntity(ref, targetShape, kind)`，沿唯一边线路径逐步应用映射。
6. 宿主读取只含 hint 的 `ExecutionResult.naming` 行，经视图桥转换拾取结果，并用 `cad.created`/`cad.evolution` 做诊断。

## 3. 数据模型

### 3.1 EntityRef、SelectorSpec 与 EntityLocatorDTO

```ts
import type { Shape } from '@faicad/faijs/shape/types'

type EntityKind = 'face' | 'edge' | 'vertex'

interface EntityRef {
  readonly shape: Shape       // the immutable Shape snapshot this reference is bound to
  readonly kind: EntityKind
  readonly ordinal: number    // 0-based index into getSubShapes(brepOf(shape), kind)
}

interface SelectorSpec {
  readonly kind: EntityKind
  readonly selector: string   // selector expression; '' = all entities of the kind
}

interface EntityLocatorDTO {
  readonly partKey: string
  readonly kind: EntityKind
  readonly ordinal: number    // cross-worker pure DTO only; never persisted
}
```

- `entityRefOf(shape, kind, ordinal)` 按顺序校验：`kind`（非法抛 `E_SELECTOR_BAD_KIND`）、BREP 存在（`E_TOPO_MESH_UNSUPPORTED`）、`ordinal` 为 `[0, count)` 内的整数（否则 `E_ENTITY_STALE`），返回冻结的 `EntityRef`。
- `isEntityRef(v)` 只做结构校验：非 null 非数组对象、`shape` 通过 `isShape`、`kind` 属于三种之一、`ordinal` 为非负整数。它不要求 BREP 句柄存活或 ordinal 在范围；使用处解析时才抛对应错误码（`E_TOPO_MESH_UNSUPPORTED`、`E_ENTITY_STALE`）。
- `sameEntityRef(a, b)` 比较 `shape` 对象身份、`kind`、`ordinal`（I3）。
- `entityRefHandle(ref)` 与 `subHandlesOf(shape, kind, what)` 读取 `kernel.getSubShapes(brepOf(shape), kind)`；BREP 句柄失效或 ordinal 越界映射为 `E_ENTITY_STALE`。
- `EntityRef` 不存 `BrepHandle`；取句柄时从快照读取。若对已释放句柄的内核调用抛异常，捕获后归一为 `E_ENTITY_STALE`。
- `handlesToOwnerOrdinals(ownerShape, kind, handles)` 用 `isSame`（hash 分桶预筛）把内核句柄映射回升序去重的 owner ordinal；不属于 owner 枚举的句柄抛 `E_ENTITY_STALE`。

### 3.2 Selection

`Selection` 是 `api/selection.ts` 中的运行期类，绑定一份 owner Shape 快照，持有升序去重的 0 基 ordinal 列表与记录的步骤解释。

| 成员 | 契约 |
|---|---|
| `shape` | owner Shape 快照；链式收窄后仍是原始快照 |
| `kind` | 当前实体种类 |
| `count` | 选中实体数量 |
| `items()` | 按 ordinal 升序返回冻结 `EntityRef` 的新数组 |
| `first()` | ordinal 最小的 `EntityRef`；空选择抛 `E_SELECTION_EMPTY` |
| `nth(index)` | 0 基下标；非整数、负数或 `>= count` 抛 `E_SELECTION_OUT_OF_RANGE` |
| `unique()` | 要求唯一命中；0 条抛 `E_SELECTION_EMPTY`，多于 1 条抛 `E_SELECTION_NOT_UNIQUE` |
| `faces(selector?)`、`edges(selector?)`、`vertices(selector?)` | 链式收窄（见下） |
| `explain()` | 返回包含全部步骤与选中实体摘要的 `SelectorExplanation` |

- 构造器校验 `shape` 是对象（`E_SELECTION_BAD_INPUT`）、`kind` 合法（`E_SELECTOR_BAD_KIND`）、ordinal 为非负整数（否则 `E_ENTITY_STALE`），并把 ordinal 去重升序存储。
- 链式收窄（`selection.edges('|X')`）：从当前选中实体收集目标 kind 的子实体，经 `isSame` 映射回原始 `Selection.shape` 的 ordinal，再在该候选 ordinal 子集上求值选择器。结果仍归原始 Shape 快照所有。收集到不属于 owner 枚举的子实体抛 `E_ENTITY_STALE`。
- `Selection` 与 `EntityRef` 是脚本运行期临时值：不提供 `toJSON`、不提供持久化入口、序列化后不能作为身份恢复。

### 3.3 ShapeLineage、EvolutionEdge 与 KindEvolutionMap

```ts
import type { Shape } from '@faicad/faijs/shape/types'
import type { EntityKind } from '@faicad/faijs/topology/entity/types'

interface EvolutionEdge {
  readonly from: Shape            // input Shape snapshot
  readonly to: Shape              // output Shape snapshot this edge belongs to
  readonly op: string             // op name that produced the output
  readonly inputIndex: number     // input slot index in the kernel tracked-input table
  readonly kindMaps: Readonly<Record<EntityKind, KindEvolutionMap>>
}

type KindEvolutionMap =
  | { readonly status: 'available'; readonly byInput: ReadonlyMap<number, readonly number[]> }
  | { readonly status: 'unavailable' }

interface ShapeLineage {
  readonly op: string | null      // null for externally constructed Shapes with no record
  readonly incoming: readonly EvolutionEdge[]
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}
```

- `byInput` 覆盖该边 `from` Shape 的每一个输入 ordinal `0 .. N_from - 1`：空数组表示该实体在该步被删除，多个 ordinal 表示分裂，值为 `to` 的输出 ordinal，升序去重。
- `generated[kind]` 是该 kind 输出中没有任何入边从输入实体映射到的 ordinal 集合：`null` 表示不可知，数组（可为空）是确定的新生实体集合。0 输入 op 产出全量 ordinal 区间。
- lineage 存在以输出 Shape 为 key 的模块级 `WeakMap` 中（`lineageOfShape`、`recordLineage`），不序列化、不跨执行或 worker 传递。`EvolutionEdge.from` 强引用祖先 Shape 以便按对象身份做路径匹配；WeakMap 的 ephemeron 语义保证后代不可达时整条祖先链可被回收。

## 4. 当前态选择

### 4.1 选择器语法与优先级

选择器表达式是手写递归下降文法，沿用 CadQuery 选择器语法，命名方向词采用 faijs Z-up 语义。

- **原子：** 裸轴 `X`/`Y`/`Z`/`XY`/`XZ`/`YZ`；命名方向词 `front`/`back`/`left`/`right`/`top`/`bottom`；类型过滤 `%TYPE`（`PLANE`、`CYLINDER`、`CONE`、`SPHERE`、`TORUS`、`BEZIER`、`BSPLINE`、`REVOLUTION`、`EXTRUSION`、`OFFSET`、`OTHER`、`LINE`、`CIRCLE`、`ELLIPSE`、`HYPERBOLA`、`PARABOLA`）；方向运算符 `>A`/`<A`（按投影取极值）、`>>A`/`<<A`（中心第 n）、`|A`（平行）、`#A`（垂直）、`+A`/`-A`（有向对齐）；方向原子后可带 `[k]` 索引后缀。
- **优先级（从低到高）：** `and` < `or` < `exc`/`except` < `not`。`not` 绑定最紧，`and` 位于树根。
- **大小写：** 命名方向词、逻辑连接词、`%TYPE` 名与轴名均大小写不敏感；trace 中命名方向词记录为小写。
- **索引后缀：** `[k]` 必须是可带符号的整数字面量。`[1.5]`、`[1.2.3]`、`[]` 等非整数或畸形形式是语法错误；在非空候选上簇索引越界同样被拒绝。两者都归一为 `E_SELECTOR_BAD_INPUT`。
- **空选择器：** `''` 或纯空白在多选入口（`cad.faces/edges/vertices`、`Selection.faces/edges/vertices`、`cad.select`）表示“不过滤、全部候选”。建模 op 槽位对空串或纯空白选择器抛 `E_SELECTOR_BAD_INPUT`。
- **错误映射：** 语法错误、未知 `%TYPE` 或方向词、非整数 `[k]`、簇索引越界归一为 `E_SELECTOR_BAD_INPUT`；`kind` 非法抛 `E_SELECTOR_BAD_KIND`；selector 非字符串抛 `E_SELECTOR_BAD_INPUT`。原子在空候选列表上求值时得到空集而不中断，因此 `>Z or <Z`、`not >Z` 等嵌套表达式正常求值。

### 4.2 命名方向词（faijs Z-up 世界坐标）

| 选择器 | 世界轴向 | 面语义 | 边 / 顶点语义 |
|---|---|---|---|
| `top` | `(0, 0, 1)` | 外法向对齐 `+Z` 的平面面；取沿 `+Z` 投影最大簇 | 全部候选中取 `+Z` 投影最大簇（等价 `>Z`） |
| `bottom` | `(0, 0, -1)` | 外法向对齐 `-Z` 的平面面；取沿 `-Z` 投影最大簇 | 取 `-Z` 投影最大簇（等价 `<Z`） |
| `right` | `(1, 0, 0)` | 外法向对齐 `+X` 的平面面；取沿 `+X` 投影最大簇 | 取 `+X` 投影最大簇（等价 `>X`） |
| `left` | `(-1, 0, 0)` | 外法向对齐 `-X` 的平面面；取沿 `-X` 投影最大簇 | 取 `-X` 投影最大簇（等价 `<X`） |
| `back` | `(0, 1, 0)` | 外法向对齐 `+Y` 的平面面；取沿 `+Y` 投影最大簇 | 取 `+Y` 投影最大簇（等价 `>Y`） |
| `front` | `(0, -1, 0)` | 外法向对齐 `-Y` 的平面面；取沿 `-Y` 投影最大簇 | 取 `-Y` 投影最大簇（等价 `<Y`） |

命名方向词采用 faijs Z-up 语义，有意覆盖 CadQuery 的命名视图坐标映射；借鉴的只是表达式语法。

精确求值：

1. 命名方向词是普通选择器原子（`{ kind: 'namedView' }`），可参与 `and`/`or`/`exc`/`not`。
2. **面预过滤：** `kind = 'face'` 时先把候选过滤为外法向在 `DIR_TOLERANCE = 1e-4` 内对齐视图轴的平面面（外法向用相对 owner BREP 句柄的包含探针定向）。边与顶点跳过法向预过滤，使用全部候选。
3. **投影值：** 实体中心与轴向的点积。面中心是面积加权的曲面质心，边中心是曲线参数中点的位置，顶点中心是顶点坐标。
4. **聚簇：** 按投影升序排序，相邻项与当前簇首投影差不超过 `NTH_TOLERANCE = 1e-4` 归入同簇；结果是最大簇的全部成员（含并列项）。输入为空时直接返回 `[]`，不调用聚簇求值。
5. **结果映射：** 句柄经 `isSame` 映射回 owner Shape 的 0 基 ordinal，去重升序。
6. **集合运算：** `and`/`or`/`exc`/`not` 的每个子表达式都在同一候选全集上求值再组合；`not` 是该全集上的补集，因此 `not top` 包含侧面与所有非平面面，`top and %PLANE` 仍为顶平面。成员判定与去重使用 `kernel.isSame` 拓扑同一性（hash 分桶只做加速）。

示例：`cad.rotate(box, DEGREE(90), { axis: [1, 0, 0] })` 之后，`cad.face(rotated, 'top')` 返回当前外法向朝 `+Z` 的那张面，而不是构造时的顶面。

### 4.3 空结果、单值查询与错误顺序

- **多选**（`cad.faces/edges/vertices`、`cad.select`、`Selection.faces/edges/vertices`）允许语法合法但 0 匹配，返回空 `Selection`（`count === 0`）；非 BREP 目标抛 `E_TOPO_MESH_UNSUPPORTED`；选择器类型/语法/索引问题抛 `E_SELECTOR_BAD_INPUT`；`kind` 非法抛 `E_SELECTOR_BAD_KIND`。
- **单值**（`cad.face/edge/vertex`、`Selection.first()/unique()`、`cad.sharedEdge`）0 匹配抛 `E_SELECTION_EMPTY`，多于 1 条抛 `E_SELECTION_NOT_UNIQUE`；`Selection.nth(index)` 越界/非整数/负数抛 `E_SELECTION_OUT_OF_RANGE`。
- **求值顺序：** 目标是 BREP（`E_TOPO_MESH_UNSUPPORTED`）→ `kind` 合法（`E_SELECTOR_BAD_KIND`）→ selector 类型与语法/索引合法（`E_SELECTOR_BAD_INPUT`）→ 求值（空候选原子得空集；非空输入簇索引越界为 `E_SELECTOR_BAD_INPUT`）→ 多选返回（可空），单值再判空/唯一。
- **接缝与退化边：** “只邻接 1 张面的边即接缝或退化边”只作用于声明 `rejectSeamOrDegenerate: true` 的 op 槽位（如 `fillet.edges`、`chamfer.edges`）。普通多选查询 `cad.edges(cyl)` 包含圆柱接缝边。
- **非 BREP 输入：** 所有拓扑入口（含 `shape.faces/edges/vertices`）都抛 `E_TOPO_MESH_UNSUPPORTED`。

### 4.4 拓扑关系：sharedEdge 与 sharedEdges

`cad.sharedEdge(faceA, faceB)` 返回同一 Shape 快照上两张面共享的唯一棱边 `EntityRef`。

- 两个参数都必须是结构合法的 `EntityRef` 且 `kind === 'face'`；非 `EntityRef` 抛 `E_SELECTION_BAD_INPUT`，种类不符抛 `E_ENTITY_KIND_MISMATCH`。
- 两张面必须属于同一个 Shape 对象（`faceA.shape === faceB.shape`），否则抛 `E_ENTITY_FOREIGN_SHAPE`。
- 非 BREP Shape 抛 `E_TOPO_MESH_UNSUPPORTED`；面 ordinal 非整数或越界抛 `E_ENTITY_STALE`。
- 共享边通过把每张面的边界边用 `isSame` 映射为 owner 边 ordinal 后求交集得到，不比较坐标或距离。
- 同一张面（`faceA.ordinal === faceB.ordinal`）与无公共边抛 `E_SELECTION_EMPTY`；恰好 1 条公共边返回 `faceA.shape` 上的 `EntityRef`；多于 1 条抛 `E_SELECTION_NOT_UNIQUE`，message 附候选 ordinal。

`cad.sharedEdges(faceA, faceB)` 返回共享边并集的边 `Selection`。

- 每个参数接受面 `EntityRef` 或面 `Selection`；其它值抛 `E_SELECTION_BAD_INPUT`，种类不符抛 `E_ENTITY_KIND_MISMATCH`，空面 `Selection` 抛 `E_SELECTION_EMPTY`。
- 展开后的全部面引用必须属于同一个 Shape 对象，否则抛 `E_ENTITY_FOREIGN_SHAPE`；ordinal 越界抛 `E_ENTITY_STALE`。
- 对两组面 ordinal 的笛卡尔积（排除 `a === b` 的配对）求公共边并集，ordinal 去重升序。并集为空返回空 `Selection`（不抛错）。

这两个 API 是当前态纯拓扑查询，从不读取 lineage，可直接用于同一 Shape 上的 `cad.fillet` / `cad.chamfer`。

## 5. lineage 与演化

### 5.1 捕获契约与能力表

- **记录什么：** `defineOp` 为每个 op 压入捕获 frame，从归一化调用实参的数组与普通 record 中递归收集 BREP 输入 Shape（跳过 `EntityRef`、`Selection`、Shape 内部字段、非普通类实例），按对象身份去重。finalize 时为该 op 产出的每个 BREP 输出 Shape（单个 Shape、数组或 record）写入 `ShapeLineage`；已有 lineage 且无新投递直接透传的输出保留原记录。
- **0 输入 op：** `incoming: []`，`op` 为 op 名，`generated[kind]` 为完整的 `[0 .. N-1]` ordinal 区间；不依赖能力表。
- **有输入 op：** 每个输入槽（`inputIndex`）写一条 `EvolutionEdge`。op 实现通过 `recordRawHistory(trackedInputs, evo)` 投递原始历史时，解码器构建 `kindMaps`；没有投递或 op 未列入能力表时，该边仍存在但所有 `kindMaps` 为 `unavailable`，从而保证派生关系仍被识别，报错是 `E_EVOLUTION_UNAVAILABLE` 而不是 `E_ENTITY_FOREIGN_SHAPE`。
- **可用通道：** 内核 `*WithHistory` 数据只有面与边的 indexed modified/deleted 列表，没有顶点历史通道。因此带输入边的 `vertex` 映射恒为 `unavailable`；0 输入顶点通过 `generated` 全量枚举。
- **单个 kind（`face` 或 `edge`）的解码：**
  1. 能力表未放行则该 kind 为 `unavailable`。
  2. modified 与 deleted 通道均无数据时，尝试对每个输入 ordinal 做全量 `isSame` 核验；全部输入都能找到输出匹配才可用，否则 `unavailable`。
  3. 否则用 `decodeIndexedLists` 按目标 kind 与输入/输出上界解码 modified/deleted indexed 列表。`deleted` 优先于 `modified`（`[]`）；命中 `modified` 取其目标位置（去重升序，过滤后为空则为 `[]`）；既不在 modified 也不在 deleted 的输入 ordinal 是未改幸存者，按 `isSame` 在输出子形状句柄中查找（找不到为 `[]`）。原生 `generatedIndexed`/`edgeGeneratedIndexed` 列表绝不并入幸存者的后继列表，以免制造假分裂。
  4. 后检：`byInput` 必须恰好覆盖 `0 .. N_from - 1`，每个值必须是输出范围内整数的升序去重数组；任一项不满足则整个 kind 降级为 `unavailable`。
  5. 捕获或解码阶段任何异常都降级为 `unavailable` 并累加内部诊断计数（`getEvolutionCaptureDiagnostics`），绝不向建模调用方抛错。
- **能力表：** `topology/evolution/capability.ts` 中的 `EVOLUTION_CAPABILITY`，经 `hasEvolutionSupport(op, engineId, kind)` 查询。OCCT 上 `face` 与 `edge` 启用的 op 为 `fillet`、`chamfer`、`union`、`subtract`、`intersect`、`shell`、`translate`、`rotate`、`scale`、`mirror`。其它组合全部为 `false`：所有带输入的 `vertex`、所有 `brepkit` 与 `smlib` 条目、未列出的 op。即使 op 已启用，某条参数化路径未投递内核历史或缺少通道时仍降级为 `unavailable`（如 `chamfer` 的 `distanceAngle`/`twoDistances`、非等比 `scale`）。
- **新生集合（`generated`）：** 有输入时，只要某条入边该 kind 的映射为 `unavailable`，`generated[kind]` 为 `null`；否则为输出该 kind 中不在全部入边映射到的输出 ordinal 并集中的补集。

### 5.2 resolveEntity

`resolveEntity(ref, targetShape, expectedKind?)` 把一个 `EntityRef` 解析为 `targetShape` 上的对应实体，失败抛带码错误。校验与执行按以下固定顺序：

1. `ref` 必须是结构合法的 `EntityRef`，否则抛 `E_SELECTION_BAD_INPUT`。
2. 提供 `expectedKind` 时，`ref.kind` 必须与之相等（否则 `E_ENTITY_KIND_MISMATCH`），且必须是合法 kind（否则 `E_SELECTOR_BAD_KIND`）。
3. `ref.shape` 与 `targetShape` 都必须是 BREP Shape，否则抛 `E_TOPO_MESH_UNSUPPORTED`。
4. 源 ordinal 必须是源 Shape 枚举范围内的整数（否则 `E_ENTITY_STALE`），且双方 BREP 句柄都能存活枚举（否则 `E_ENTITY_STALE`）。
5. 若 `ref.shape === targetShape`，直接返回同 kind、同 ordinal 的新冻结引用；不查 lineage。
6. 否则在 `targetShape` 的 `incoming` 祖先图中查找从 `ref.shape` 到 `targetShape` 的简单有向边序列（路径按 `EvolutionEdge` 对象序列区分；不重复进入中间 Shape）。0 条路径抛 `E_ENTITY_FOREIGN_SHAPE`。2 条及以上抛 `E_ENTITY_AMBIGUOUS_PATH`，即使各路径换算结果一致也一样——包括 `union(a, fillet(a, ...))` 这样的菱形汇合与 `union(a, a)` 这样的平行边；此时应在目标 Shape 上重新选择。
7. 沿唯一路径从 `ref.ordinal` 起步逐步应用 `kindMaps[ref.kind]`：映射为 `unavailable` 或 `byInput` 缺少当前 ordinal 抛 `E_EVOLUTION_UNAVAILABLE`；得到 0 个输出抛 `E_ENTITY_DELETED`；多于 1 个输出抛 `E_ENTITY_SPLIT`（本设计没有 `expandSplit`，应在目标 Shape 上重新选择）；恰好 1 个输出则继续下一步。最终返回 `{ shape: targetShape, kind: ref.kind, ordinal }`。
8. 解析全程不访问几何距离或坐标；`isSame` 只在捕获期使用。

附加规则：

- 每条 `EvolutionEdge` 只携带自身 `from` Shape 的映射，因此多输入布尔（`union(a, b)`）不会把 `a` 与 `b` 的映射串源；`a` 与 `b` 上相同的 ordinal 可以映射到不同的输出实体。
- 在 `defineOp` 之外产生的 Shape（因此没有自身 lineage 记录）可作为 `from` 正常使用：它被传给后续 op 时，该 op 的输出会携带一条从它出发的 `incoming` 边，解析沿该边前进。它本身没有入边，因此只能作为直接解析的源或派生根。
- 路径查找可按 `(ref.shape, targetShape)` 缓存而不改变结果与错误语义；缓存不得持有全局强引用 Shape。

### 5.3 created、evolution 与库层查询

- `cad.created(shape, kind)` 返回 `shape` 自身 lineage 的 `generated[kind]` 对应 `Selection`。非 BREP 抛 `E_TOPO_MESH_UNSUPPORTED`；`kind` 非法抛 `E_SELECTOR_BAD_KIND`；无 lineage 记录或 `generated[kind] === null` 抛 `E_EVOLUTION_UNAVAILABLE`。0 输入 op 返回该 kind 全部实体；数组可以为空。
- `cad.evolution(shape)` 返回只读的 `ShapeEvolution` 诊断：

```ts
import type { Shape } from '@faicad/faijs/shape/types'
import type { EntityKind } from '@faicad/faijs/topology/entity/types'
import type { EvolutionEdge } from '@faicad/faijs/topology/evolution/types'

interface ShapeEvolution {
  readonly shape: Shape
  readonly op: string | null
  readonly incoming: readonly EvolutionEdge[]
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}
```

- `cad.evolution(shape)` 对非 BREP 输入抛 `E_TOPO_MESH_UNSUPPORTED`。没有 lineage 记录的 Shape 返回 `{ shape, op: null, incoming: [], generated: { face: null, edge: null, vertex: null } }`，不抛错。结果携带运行期 Shape 引用（`shape` 与 `incoming[*].from/to`），不可 JSON 序列化。
- 库层等价入口：`lineageOfShape(shape)` 返回原始 `ShapeLineage | undefined`；`evolutionOf(shape)` 与 `cad.evolution` 同语义；`hasEvolutionSupport(op, engineId, kind)` 查询能力表。

## 6. 脚本 API

### 6.1 查询 API

| API | 签名 | 行为 |
|---|---|---|
| `cad.faces(target, selector?)` | `→ Selection` | 当前态面多选；`target` 为 Shape 或父 `Selection`；省略/空选择器 = 全部面；0 匹配返回空 `Selection` |
| `cad.edges(target, selector?)` | `→ Selection` | 边多选；保留接缝边 |
| `cad.vertices(target, selector?)` | `→ Selection` | 顶点多选 |
| `cad.face(shape, selector?)` | `→ EntityRef` | 面单选；省略选择器时要求该 Shape 恰好只有一张面；委托 `Selection.unique()` |
| `cad.edge(shape, selector?)` | `→ EntityRef` | 边单选；第一个参数不是 Shape 时分派到曲线边构造 `cad.edge(v1, v2)` |
| `cad.vertex(shape, selector?)` | `→ EntityRef` | 顶点单选 |
| `cad.select(shape, spec)` | `→ Selection` | 按 `SelectorSpec { kind, selector }` 求值；spec 非对象 `E_SELECTION_BAD_INPUT`，kind 非法 `E_SELECTOR_BAD_KIND`，selector 非字符串 `E_SELECTION_BAD_INPUT`；`selector: ''` 表示全部；0 匹配返回空 `Selection` |
| `cad.sharedEdge(faceA, faceB)` | `→ EntityRef` | 同快照两张面的共享边（见 4.4） |
| `cad.sharedEdges(faceA, faceB)` | `→ Selection` | 面 `EntityRef` 或面 `Selection` 参数的共享边并集；可空 |
| `cad.created(shape, kind)` | `→ Selection` | 产出 `shape` 的 op 新建的实体；可空；集合不可知抛 `E_EVOLUTION_UNAVAILABLE` |
| `cad.evolution(shape)` | `→ ShapeEvolution` | 只读 lineage 诊断（见 5.3） |
| `cad.explainSelector(shape, kind, selector)` | `→ SelectorExplanation` | 使用同一求值器的单步诊断；0 匹配返回 `selectedCount: 0` 不抛错 |
| `cad.explainSelection(selection)` | `→ SelectorExplanation` | 链式选择诊断；非 `Selection` 输入抛 `E_SELECTION_BAD_INPUT` |
| `shape.faces(selector?)`、`shape.edges(selector?)`、`shape.vertices(selector?)` | `→ Selection` | Shape 实例方法，等价于 `cad.faces(shape, selector)` 等；非 BREP 抛 `E_TOPO_MESH_UNSUPPORTED` |

### 6.2 示例

```js
// Current-state selection: top is always the face currently facing +Z
let part0 = cad.box(MM(30), MM(40), MM(50))
let top = cad.face(part0, 'top')
let part1 = cad.shell(part0, { openFaces: [top], thickness: MM(2) })

// After a 90-degree rotation around X, top follows the current geometry
let part2 = cad.rotate(part0, DEGREE(90), { axis: [1, 0, 0] })
let top2 = cad.face(part2, 'top')

// Current-state topological relation: edge shared by the front and right faces
let base = cad.box(MM(10), MM(20), MM(30))
let frontFace = cad.face(base, 'front')
let rightFace = cad.face(base, 'right')
let edge0 = cad.sharedEdge(frontFace, rightFace)
cad.fillet(base, { edges: [edge0], type: 'equal', radius: MM(4) })

// Keep one edge as an EntityRef and reuse it on a derived Shape
let e = cad.edges(part0, '|X').first()
let part3 = cad.fillet(part0, { edges: cad.edges(part0, '|Y'), type: 'equal', radius: MM(2) })
let part4 = cad.chamfer(part3, { edges: [e], width: MM(1) })

// New entities created by the fillet step
let roundFaces = cad.created(part3, 'face')
let roundFace0 = roundFaces.first()

// Re-evaluate a persisted selector on the current Shape
let top3 = cad.select(part1, { kind: 'face', selector: 'top' }).unique()
```

`part0` 有 4 条平行 X 的边，`cad.edges(part0, '|X').first()` 取 ordinal 最小的一条；需要唯一命中时请使用更具体的选择器配合 `.unique()`。

### 6.3 建模 op 实体槽位

建模 op 的拓扑槽位统一经一个解析器解析。统一输入类型为：

```ts
import type { EntityRef } from '@faicad/faijs/topology/entity/types'
import type { Selection } from '@faicad/faijs/api/selection'

type EntityInput =
  | EntityRef
  | Selection
  | string                    // non-empty selector expression, or the 'all' sentinel when the slot allows it
  | readonly EntityInput[]    // recursively flattened
```

内部槽位选项（`EntitySlotSpec`）：

| 选项 | 含义 |
|---|---|
| `name` | 错误消息中的槽位名，如 `fillet.edges` |
| `kind` | 期望的实体种类 |
| `targetShape` | 该槽位所属的 Shape；引用必须解析到这个 Shape 上 |
| `allowAll` | 接受精确字符串 `'all'`，表示该 kind 全部实体（需要时再剔除接缝边）；默认 `false` |
| `allowEmpty` | 允许解析结果为空（如 `shell.openFaces: []` 表示全封闭薄壁）；默认 `false` |
| `rejectSeamOrDegenerate` | 从解析结果剔除只邻接少于两张面的边；默认 `false` |
| `allowCrossShapeEvolution` | 为 `false` 时异 Shape 引用直接抛 `E_ENTITY_FOREIGN_SHAPE` 而不走演化；默认 `true` |

分派顺序：

1. 校验 `targetShape` 为 BREP（`E_TOPO_MESH_UNSUPPORTED`）；数组输入递归展平。
2. `'all'`：仅在 `allowAll` 为 true 时接受，否则抛 `E_SELECTOR_BAD_INPUT`。
3. 非空选择器字符串：按槽位 kind 用当前态求值器在 `targetShape` 上求值。空串或纯空白抛 `E_SELECTOR_BAD_INPUT`。
4. `Selection`：种类不符抛 `E_ENTITY_KIND_MISMATCH`；空 `Selection` 不贡献任何项；每项用 `resolveEntity(item, targetShape, kind)` 解析，禁用跨 Shape 演化时异快照项抛 `E_ENTITY_FOREIGN_SHAPE`。
5. `EntityRef`：种类不符抛 `E_ENTITY_KIND_MISMATCH`；用 `resolveEntity(input, targetShape, kind)` 解析。
6. 其它任何输入（数字、布尔、null、普通对象、独立 Edge/Face Shape 对象、旧 key 对象）抛 `E_SELECTION_BAD_INPUT`。
7. 解析得到的 ordinal 按需剔除接缝/退化边，去重升序；结果为空且未设置 `allowEmpty` 时抛 `E_SELECTION_EMPTY`，message 含槽位名。

槽位对照表：

| op / 字段 | 种类 | `targetShape` | 选项与说明 |
|---|---|---|---|
| `fillet.edges`、`chamfer.edges` | edge | 主输入 Shape | `allowAll`、`rejectSeamOrDegenerate`；省略/空边集或只剩接缝边抛 `E_SELECTION_EMPTY` |
| `shell.openFaces` | face | 主输入 Shape | `allowEmpty`：`[]` 生成全封闭薄壁 |
| `draft.faces` | face | 主输入 Shape | 空集抛 `E_SELECTION_EMPTY` |
| `sketchOnFace.face`、`punchHole.face`、`faceFrame.face` | face | `params.on` | 必须恰好解析出一张面（否则 `E_SELECTION_NOT_UNIQUE`） |
| `upTo` 面引用分支（extrude、punchHole 等） | face | `baseFeature ??` 宿主输入 Shape | 非拓扑分支（`{ plane }`、数值长度、extent、选择器字符串）保持原语义 |
| `fai_drill.face` | face | `input`（被加工实体） | 必须恰好解析出一张面 |

- 拓扑槽位不再接受裸数字序号、独立 Edge/Face `Shape`、旧 key 对象；传入时抛 `E_SELECTION_BAD_INPUT`。
- 几何 Shape 形参与拓扑槽位不同：`fillSurface.supportFace`、放样/扫掠轮廓等仍接收几何 Face/Edge/Wire Shape。`cad.edgeN(shape, n)`、`cad.faceN(shape, n)`、`cad.vertexN(shape, n)` 以 1 基序号返回几何子 Shape 供这类几何形参使用；拓扑实体选取改用 `cad.faces(shape).nth(n - 1)`、`cad.edges(shape).nth(n - 1)` 或 `cad.vertices(shape).nth(n - 1)`（`nth` 为 0 基）。

### 6.4 赋值、重算与缓存

- `let e = cad.edge(part0, 'front')` 这类选择语句依赖该程序点之前的 `part0` Shape 节点。参数变化或上游编辑重新生成新的 `part0` Shape 对象时，选择语句随之重新求值，产生绑定新 Shape 的 `EntityRef`；旧引用不会跨重算复用。
- `EntityRef` 与 `Selection` 可直接存入脚本变量。同名写回（`part0 = cad.fillet(part0, ...)`）是普通变量重绑定：旧 Shape 与新 Shape 是两份快照。写回前保存的引用在新 `part0` 上经 lineage 演化解析，或在写回后在新 Shape 上重新选择。
- 增量缓存以 Shape 对象身份为键：缓存复用同一个 Shape 对象时 `ref.shape` 身份一致、直接路径命中；在旧 Shape 上求得的结果绝不会服务于新的 Shape 对象。

## 7. 宿主、显示与持久化

### 7.1 命名行

`ExecutionResult.naming` 为每个零件保留 `PartNaming { source, faceNaming, edgeNaming, vertexNaming }`。每行只携带几何摘要：

```ts
import type { FaceHint, EdgeHint, VertexHint } from '@faicad/faijs/topology/naming/types'

interface FaceNaming   { readonly hint: FaceHint }
interface EdgeNaming   { readonly hint: EdgeHint }
interface VertexNaming { readonly hint: VertexHint }
```

数组下标即 0 基 owner ordinal。命名行不携带身份或历史状态；宿主需要某一行的 `EntityRef` 时用 `entityRefOf(shape, kind, rowIndex)` 构造。hint（`FaceHint`、`EdgeHint`、`VertexHint`，含轴 hint）只是显示元数据，绝不参与选择或解析。

### 7.2 视图桥与拾取入口

视图桥（`topology/view-bridge.ts`，内部模块）在已注册的一份 Shape 快照上完成显示 `ReferenceId` 与 `EntityRef` 的互转。显示行来自 faijs 自有的 `SelectorRuntime` 行表（`faceReferenceByRowIndex`、`edgeReferenceByRowIndex`、`vertexReferenceByRowIndex`，键为 0 基 ordinal），通过 `registerSelectorRuntimeDisplayRows(shape, runtime)` 注册；`seedDisplayReferences(shape, occurrenceId)` 为快照标记合法 occurrence 标签。反向查找使用直接由这些行表构建的按 kind 的 `ReferenceId -> ordinal[]` 索引；桥中不读取或写入任何 journal 或身份历史。

- **有效性规则：** Shape 必须仍是已注册显示行的当前 prepared 快照、是 BREP 且句柄存活；提供的 `occurrenceId` 必须匹配已注册 occurrence；`ReferenceId` 必须唯一对应一个 `(kind, ordinal)`，且 ordinal 在该 kind 的行表与 BREP 枚举范围内。过期快照、未知或歧义引用、越界 ordinal 返回 `undefined`。
- `CadRuntime.resolvePickedReference(partName, refId, occurrenceId?)` 返回当前 Shape 的 `EntityRef` 或 `undefined`。
- `CadRuntime.resolvePickToReference(partName, occurrenceId, entityRef)` 返回当前快照拥有的显示 `ReferenceId`；引用属于其它 Shape、非 BREP、越界或无唯一显示行时返回 `undefined`。
- `CadRuntime.resolvePickedFaceHit(partName, hit, occurrenceId?)` 经 `DisplayCrosswalk` 把渲染器面组命中解析为 `faceIndex1`，计算 `ordinal0 = faceIndex1 - 1`，确认面行存在且 ordinal 在 BREP 面数范围内，返回面 `EntityRef` 或 `undefined`。
- 拓扑面表与显示 mesh 面组/三角形区间不一致时（如 `build-face-ids.ts` 中面行区间越界）抛带 `.code` 的 `E_TOPO_FACE_MESH_MISMATCH`；宿主应快速失败并上报 faijs 缺陷，而不是自行重建映射。

### 7.3 跨 worker RPC

`CadRuntime.handleViewBridgeRpc(request)` 只接受纯可克隆 DTO 并返回纯数据，从不抛异常。

| 请求 | 成功响应 |
|---|---|
| `{ op: 'referenceIdToEntity', partKey: string, refId: string, occurrenceId?: string }` | `{ ok: true, result: { partKey, kind, ordinal } \| null }` |
| `{ op: 'entityToReferenceId', partKey: string, occurrenceId: string, entity: { kind, ordinal } }` | `{ ok: true, result: string \| null }` |

- `referenceIdToEntity` 解析成功时返回带请求 `partKey` 的 `EntityLocatorDTO`，否则返回 `null`。接收方先在本机把 `partKey` 解析为当前 `Shape`，再构造 `EntityRef`。
- `entityToReferenceId` 返回 `ReferenceId` 字符串或 `null`；负 `ordinal` 属于值级未命中，返回 `{ ok: true, result: null }`。
- 结构非法返回 `{ ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message }`：请求非对象或是数组、`op` 非字符串或未知、`partKey` 非字符串、`refId` 非字符串或缺失、`occurrenceId` 类型非法，或 `entity.kind` 不属于三种之一、`entity.ordinal` 非整数。
- worker 之间只传 `partKey`、`kind`、`ordinal` 与 `ReferenceId` 字符串；Shape 对象、BREP 句柄、`EntityRef` 与 journal 绝不跨边界。

### 7.4 持久化

- `.faijs` 脚本是源头，保存当前态选择器表达式。
- 跨执行保存的引用（PMI target、装配配合、场景引用）以 JSON 保存 `SelectorSpec { kind, selector }`，读取时用 `cad.select(shape, spec)` 在目标 Shape 上重新求值。
- `EntityRef`、单独作为引用的 `ordinal`、`Selection` 与 `EntityLocatorDTO` 一律不得持久化。不存在跨执行保留某个中间实体的持久化描述；单次脚本内保留实体的方式是把它存进变量。

## 8. 错误参考

所有拓扑错误经 `faijsError` 抛出为带 `.code` 与可选 `hint` 的 `FaijsError`（`TopoErrorCode` 定义在 `topology/entity/errors.ts`）。`E_VIEW_BRIDGE_RPC_INVALID` 只作为 RPC 返回对象的 `code` 字段字符串。

| 错误码 | 触发条件 | 处理方式 |
|---|---|---|
| `E_SELECTION_EMPTY` | 单值查询（`cad.face/edge/vertex`、`first`、`unique`）0 匹配；`sharedEdge` 无公共边或同面；未设 `allowEmpty` 的 op 槽位解析为空（含全部边被剔为接缝/退化边） | 使用至少命中一条的选择器/列表，或检查目标 Shape |
| `E_SELECTION_NOT_UNIQUE` | 单值查询或 `unique()` 多于 1 条；`sharedEdge` 多于 1 条公共边；单面槽位解析出多张面 | 收窄选择器，或用 `nth` 取单项 |
| `E_SELECTION_BAD_INPUT` | 选择辅助函数收到非 `Selection`；`EntityInput` 含不支持的值（数字、布尔、null、普通对象、独立 Edge/Face Shape）；`cad.select` spec 非对象；`resolveEntity` 收到畸形 ref；`sharedEdges` 参数既非面 `EntityRef` 也非面 `Selection` | 传 `EntityRef`、`Selection`、非空选择器字符串或它们的数组 |
| `E_SELECTION_OUT_OF_RANGE` | `Selection.nth(index)` 非整数、负数或越界 | 传 0 基整数下标且小于 `count` |
| `E_SELECTOR_BAD_INPUT` | selector 非字符串；语法错误、未知 `%TYPE` 或方向词、非整数或畸形 `[k]`；非空输入下簇索引越界；op 槽位传空串/纯空白选择器；槽位不支持 `'all'` 时传 `'all'` | 修正选择器表达式或改用槽位支持的输入形态 |
| `E_SELECTOR_BAD_KIND` | `cad.select`、`cad.created`、`explainSelector`、`entityRefOf` 或 `resolveEntity` 的 `expectedKind` 中 `kind` 不是 `face`/`edge`/`vertex` | 传三种 kind 之一 |
| `E_ENTITY_KIND_MISMATCH` | `EntityRef`/`Selection` 的 kind 与槽位 kind、`expectedKind` 或 `sharedEdge(s)` 的面要求不符 | 传所需种类的实体 |
| `E_ENTITY_FOREIGN_SHAPE` | 目标 Shape 不是 `ref.shape` 的派生后代；`sharedEdge(s)` 参数不在同一 Shape 对象；`allowCrossShapeEvolution: false` 的槽位收到异快照引用 | 在目标 Shape 上重新选择，或传由它派生的引用 |
| `E_ENTITY_AMBIGUOUS_PATH` | 存在 2 条及以上不同 `EvolutionEdge` 序列连接 `ref.shape` 与 `targetShape`（菱形汇合或同 Shape 平行输入边） | 直接在 `targetShape` 上重新选择该实体 |
| `E_ENTITY_DELETED` | 某步把输入 ordinal 映射为 0 个输出 | 改用幸存实体，或在目标 Shape 上重新选择 |
| `E_ENTITY_SPLIT` | 某步把输入 ordinal 映射为多于 1 个输出 | 在目标 Shape 上重新选择所需实体 |
| `E_EVOLUTION_UNAVAILABLE` | 某步 kind 映射为 `unavailable`（带输入顶点、非 OCCT 引擎带输入、无历史通道的 op/参数化）；`byInput` 缺 key；`cad.created` 对无 lineage 或 `generated[kind] === null` 的 Shape 调用 | 用当前态选择器在目标 Shape 上重新选择 |
| `E_ENTITY_STALE` | `ordinal` 非整数、负数或超出 Shape 该 kind 数量；Shape 的 BREP 句柄失效导致枚举失败；`entityRefOf` ordinal 越界 | 在存活 Shape 上重新求值选择 |
| `E_TOPO_MESH_UNSUPPORTED` | 任何拓扑、选择、关系、演化或视图实体入口收到非 BREP Shape | 拓扑只支持 BREP；mesh 形状请留在 `cad_mesh` |
| `E_TOPO_FACE_MESH_MISMATCH` | 拓扑面表与显示 mesh 面组或三角形区间不一致 | 快速失败；上报 faijs 缺陷，宿主不要自行重建映射 |
| `E_VIEW_BRIDGE_RPC_INVALID` | 视图桥 RPC 请求结构、`op`、`kind` 或 `ordinal` 类型非法（在 RPC 响应中返回，不抛出） | 发送文档规定的纯 DTO 字段 |

## 9. 边界与非目标

- mesh 几何没有拓扑身份：`cad_mesh` 形状、STL 与 3MF 导入不携带实体引用、lineage 或拓扑行。
- ordinal 与显示 `ReferenceId` 是快照地址，不是可移植身份，永不进入跨内核或持久化契约。
- 带输入顶点演化不可用，因为 OCCT 历史通道只覆盖面与边；0 输入顶点的 `generated` 集合可全量枚举。
- `brepkit` 与 `smlib` 支持同快照选择与直接 `EntityRef` 解析，但所有带输入演化映射为 `unavailable`；在这些引擎上做跨 Shape 演化抛 `E_EVOLUTION_UNAVAILABLE`。
- 分裂实体一律抛 `E_ENTITY_SPLIT`，没有 `expandSplit` 选项。派生路径歧义一律抛 `E_ENTITY_AMBIGUOUS_PATH`，没有多路径合并启发式。
- 不存在跨执行保留某个中间特征实体的持久化描述；持久化只保存选择器。
- lineage、显示映射、`Selection` 与 `EntityRef` 从不序列化；跨存储边界的只有 `.faijs` 脚本与 `SelectorSpec` JSON。

## 相关文档

- [API 契约](api-contract.zh.md)：运行期结果、形状与错误处理的规范性条款。
- [ops API 手册](ops-api-inventory.zh.md)：脚本面 `cad.*` API 的生成参考。
- [错误手册](error-cookbook.zh.md)：运行期错误码的最小复现与正确写法。
- [库开发手册](library-dev-guide.zh.md)：op 编写、`defineOp` 边界与公开模块规则。
