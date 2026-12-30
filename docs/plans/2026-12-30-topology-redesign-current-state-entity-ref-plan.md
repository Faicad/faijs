# faijs 拓扑体系重新设计方案：当前态语义选择 + 实体引用 + 独立保留/演化层

> 方案出处：Kimi-K3.2-Flash + WorkBuddy

- **状态**：实施中（Phase 2 完成，Phase 3 待开始）
- **日期**：2026-12-30（UTC+8）
- **代码基线**：`71558719`（`docs(topology): add topology architecture and usage guide`，`main`）
- **范围**：faijs core 的拓扑选择、拓扑引用、命名行、视图拾取、演化查询，以及依赖这些能力的内置 op 与宿主接口；不改 BREP 内核本身
- **替代对象**：现有 `TopoKey` / `Role` / `TopoJournal` / `origin` / `ExportedTopoKey` 运行期体系，以及基于它们的 `topology/evolution-query.ts` 面演化快照（对应文档 `docs/topology.*`、`docs/api-contract.*` §11/§21 中相关内容同步重写）

## 0. 用户原始要求（原话）

> 最后这个{ type: 'named', name: 'top' }, 按照最直观的理解，就是顶部的面。拓扑写的就是当前的。根本不需要理解过去发生了什么。
>
> 所以我认为整个拓扑系统需要重新设计。还是我当初的要求，每次选择拓扑，只看当前状态。
>
> 如果要选择历史上的拓扑，不应该是拓扑，本质是保留面、边、点。这不应该是拓扑选择的责任。
>
> 比如我要对一个模型的顶部面做操作，我根本不需要这个顶部的面是怎么构造出来的。只要语义上能唯一找到这个面即可。不应该有拓扑引用，只要实体引用。因为所谓的拓扑，也是要找到当初的那个对象。那在语言里直接保存那个对象到一个变量即可呀。
>
> 所有单独保留的面、边、点，这些需要历史occt提供的历史演化数据啊。
>
> 在赋值处：脚本里可以把选中的面 / 边存进变量；数据流重算时，选择语句随输入 Shape 一起重新求值。
>
> 在使用处，要根据历史演化找到在当前目标shape里的实际对应项。是否应该如此？
>
> 按照这个方案，请重新设计整个拓扑的架构、api设计和实现方案。
>
> 那么必须有cad.sharedEdge这个方法呀。
>
> 还有："方案文档中原来写的 'top' 示例，按这个口径应改为 '@top'，否则会和 CadQuery 的 top（+Y 视图）冲突。"???
> 这个必须采用本方案的约定，我们只是借鉴cadquery的语法，但是必须是z-up的语义。

**命名方向词约定**：选择器写作裸 `top`（不加 `@` 前缀），语义按 faijs Z-up 当前世界坐标定义（`top=+Z`），明确覆盖 CadQuery 的命名视图坐标映射；`@top` 不进入任何 API/语法。

## 1. 结论、设计总则与不变量

采用三层划分，去掉“历史身份混入拓扑语义”：

1. **当前态语义选择**：拓扑选择是当前 Shape 上的纯查询。`top` 就是当前朝上的顶面，旋转后随当前几何改变；不读取构造历史，不背 `Role` 词表。
2. **实体引用（EntityRef）**：选择结果是绑定到某一份 Shape 快照的实体引用 `{ shape, kind, ordinal }`。脚本可以把它直接存进变量；变量就是实体保留。
3. **独立保留/演化层**：只有当一份实体引用要作用到它的派生 Shape 上时，才沿派生链应用该步 op 在执行当时从 OCCT 历史数据采集到的 `input entity → output entity` 映射，把引用换算到目标 Shape 的对应实体。目标不是后代、历史缺失、实体已删除或分裂为多个时显式失败，不做几何猜测。

硬性不变量：

- **I1 选择不看历史**：选择器只接收当前 Shape 与其候选实体集合，输出当前 Shape 上的实体引用；同一 Shape 上同一选择器结果确定。
- **I2 快照不可变**：任何产生新几何的 op 必须返回新的 `Shape` 对象；Shape 的 BREP 句柄只在创建期（`shape.ts` 的 `attachBrep`）写入一次，之后任何代码不得改写 `runtime-state.slots.get(shape).solid` 指向另一个 BREP 实体；同一 `Shape` 存活期间其 BREP 子形状枚举与 ordinal 稳定。直接执行器装配成员位姿变换与预览变换中原地改写成员 Shape `slot.solid` 的路径（见 4.2 Phase 1 任务 6）改为产新 `Shape` 对象。
- **I3 实体身份 = 快照内序号**：`EntityRef` 相等性为 `shape === other.shape && kind === other.kind && ordinal === other.ordinal`；`ordinal` 是 owner Shape 的 **0 基** `kernel.getSubShapes(brepOf(shape), kind)` 下标，永不序列化、不跨内核当契约。
- **I4 单一枚举口径**：选择、`EntityRef`、演化映射、命名行、显示行全部使用同一 0 基 owner ordinal；显示 `faceIndex1 = ordinal + 1`，只在 `DisplayCrosswalk` 边界转换一次。`SelectorRuntime` 的 `faceReferenceByRowIndex` / `edgeReferenceByRowIndex` / `vertexReferenceByRowIndex` 键即该 0 基 ordinal（与 `display-crosswalk.ts` `rows[faceIndex1 - 1]` 同源 `getSubShapes` 顺序）。
- **I5 无几何回退**：解析失败一律抛带码错误；不按距离、面积、位置打分找“最像”的实体。演化“原样幸存”核验允许用 `kernel.isSame` 拓扑同一性判断（必要时用 `subShapeHashes` 分桶预筛），但不得只凭 `hashCode` 相等判同一。
- **I6 历史只服务保留**：演化数据不参与任何选择器求值，只在“保留的旧实体用在派生 Shape 上”时查询。
- **I7 只支持 BREP**：`cad_mesh` 无拓扑身份；选择、`sharedEdge`/`sharedEdges`、`created`、`evolution`、演化解析、`shape.faces/edges/vertices` 遇到非 BREP Shape（`!hasBrep(shape)` 或 `brepOf(shape) === undefined`）一律抛 `E_TOPO_MESH_UNSUPPORTED`。`brepkit` 合法句柄可以为 `0`，所有句柄存在性判断必须用 `!== undefined`，不用 truthy。
- **I8 mesh 面组一致性**：BREP 拓扑面序号与显示 mesh 面组一一对应；面行区间越界或无法对应时抛带 `.code = 'E_TOPO_FACE_MESH_MISMATCH'` 的错误（见 2.6、3.3）。

## 2. 架构设计

### 2.1 分层与模块

| 层 | 模块路径 | 职责 |
|---|---|---|
| 实体引用模型 | `topology/entity/types.ts`、`errors.ts`、`ref.ts`、`index.ts` | 权威 `EntityKind`/`EntityRef`/`SelectorSpec` 类型；`TopoErrorCode`；`entityRefOf`、`isEntityRef`、`sameEntityRef`；`index.ts` 同时 re-export `resolveEntity` 作为用户单入口 |
| 当前态选择器 | `topology/selection/`（新增薄封装）+ 改造现有 `api/cadquery-selectors/*` | 表达式解析与求值沿用 `api/cadquery-selectors`（补充 `namedView` atom 与 Z-up 语义）；`sharedEdge`/`sharedEdges` 邻接求值；输出 owner 0 基 ordinal 集合 |
| 演化与保留 | `topology/evolution/types.ts`、`capture.ts`、`lineage.ts`、`resolve.ts`、`capability.ts`、`index.ts` | 执行期捕获槽接收 op 的 `BrepEvolutionData`；解码为按输入局部 ordinal 的映射；WeakMap 派生链；跨 Shape 解析入口 `resolveEntity`（实现在 `evolution/resolve.ts`） |
| 脚本 API | `api/selection-shape.ts`、`api/selection.ts`、`api/entity.ts`（新增）、`api/evolution.ts`、各建模 op | `cad.faces/edges/vertices`、`cad.face/edge/vertex`、`cad.select`、`cad.sharedEdge/sharedEdges`、`cad.created`、`cad.evolution`、`cad.explainSelector/explainSelection`；op 接受实体引用/选择/选择器字符串 |
| Selection 运行期类 | `api/selection.ts`、`api/internal/selector-attach.ts`、`shape.ts` | `Selection` class 由“owner `Shape` + 0 基 ordinal 列表 + 步骤 trace”驱动；`selector-attach.ts` 与 `shape.ts` 的 `attachSelectorMethods` 改为传递 `Shape` 对象本身而非 `brepOf` 句柄（避免循环依赖仍走 `selector-attach` 槽位注入，不静态 import `selection.ts` 到 `shape.ts`） |
| 宿主接口 | `topology/view-bridge.ts`（新文件，替代 `topology/journal/view-bridge.ts`）、`topology/display-crosswalk.ts`、`cad-runtime/runtime.ts`、`topology/naming/*`（精简） | 显示 `ReferenceId`、面组命中与 `EntityRef` 双向映射；命名行只保留 hint；跨 worker 只传纯 DTO |
| 离线迁移 | `topology/migrate/*` | 旧 `ExportedTopoKey` 数据的离线转换与报告；运行期解析链不 import |

- 类型依赖方向：`topology/entity` 与 `topology/evolution` 不 import `api/*`（也不 import 带 `@platform occt` 标记、`brep/face-evolution.ts` 这类静态 import `occt-kernel` 的文件），只用 `brepOf`/`hasBrep`（`shape.ts`）、`getBrepApi`（`brep/handle-bridge`）、纯解码器（`brep/subshape-evolution.ts`）与 `faijsError`（`api/faijs-error.ts`）。`topology/evolution/*` 只 import `topology/entity/types`、`entity/ref`、`entity/errors`（不 import `entity/index.ts`）；`topology/entity/index.ts` 从 `../evolution/resolve` re-export `resolveEntity`，无桶文件循环依赖。`topology/selection` 纯函数求值，通过参数接收候选句柄/ordinal 与 owner 句柄；`api/*` 消费 topology 层。
- 现有 `api/cadquery-selectors/types.ts` 中的 `EntityKind` 改为从 `topology/entity/types.ts` re-export，保持全仓唯一声明（当前全仓仅此一处 `type EntityKind =` 定义）。
- 删除的旧模块：`topology/journal/*`（含 `TopoJournal`、`Role`、`TopoKey`、`topo`、`origin*`、`support-table`、旧 `view-bridge.ts`）、`topology/naming/{resolver,capture-topo-ref,role-name,part-lineage,ref-params,resolution-context,geom-key,migrate}.ts`（`index.ts` 精简 re-export，`build-naming.ts` 去 key 保留 hint，`geom-hint.ts` 保留）、`lang/origin-rules.ts` 及 origin 静态检查。
- 删除/替换的旧演化快照模块：`topology/evolution-query.ts`、`topology/evolution-types.ts` 及基于旧 `ShapeEvolution`（`coverage`/`records`）的 `evolutionImages`；同步清理 `api/evolution.ts`、`runtime.ts`（`ExecutionResult.evolution` 字段及填充点）、`define-op.ts`（旧 `evolutionQueryPromise`/`finalize` 中快照回填）、`src/index.ts:117` 旧 `ShapeEvolution`/`EvolutionRecord` 导出。新 `ShapeEvolution` 只表示 2.4.3 节的 lineage 诊断结构，全仓唯一。
- 现有 `api/cadquery-selectors/resolve.ts` 内部另有一个同名 `export interface Selection { owner, items }`，重命名为 `SelectorCandidateSet`（内部类型），避免与 `api/selection.ts` 的 `Selection` class 同名混淆。

### 2.2 核心数据模型

```ts
type EntityKind = 'face' | 'edge' | 'vertex'

// 运行时实体引用：绑定一份不可变 Shape 快照
interface EntityRef {
  readonly shape: Shape          // 所属 Shape 快照（对象身份即快照身份）
  readonly kind: EntityKind
  readonly ordinal: number       // 0 基，owner Shape 的 kernel.getSubShapes(brepOf(shape), kind) 下标
}

// Selection 是 api/selection.ts 中的 class（不是 plain interface）：
class Selection {
  constructor(shape: Shape, kind: EntityKind, ordinals: readonly number[], steps: SelectionStepExplanation[])
  readonly shape: Shape                                   // 始终是最初的 owner Shape 快照
  readonly kind: EntityKind
  readonly count: number                                  // getter；等于内部 ordinal 列表长度
  items(): readonly EntityRef[]                           // 按 ordinal 升序、去重后的新数组
  first(): EntityRef                                      // 空 -> E_SELECTION_EMPTY；否则取 ordinal 最小项
  nth(index: number): EntityRef                           // 0 基；越界/非整数/非负检查失败 -> E_SELECTION_OUT_OF_RANGE
  unique(): EntityRef                                     // 空 -> E_SELECTION_EMPTY；>1 -> E_SELECTION_NOT_UNIQUE
  faces(selector?: string): Selection
  edges(selector?: string): Selection
  vertices(selector?: string): Selection
  explain(): SelectorExplanation                          // 保留现有诊断结构；selected 摘要仍是几何摘要
}

// 跨 worker 纯 DTO（不是 EntityRef；禁止持久化）
interface EntityLocatorDTO {
  readonly partKey: string
  readonly kind: EntityKind
  readonly ordinal: number       // 0 基
}
```

- `EntityRef` 是纯数据对象（无 brand、无原型要求）；`entityRefOf(shape, kind, ordinal)` 先校验 `kind`（非法抛 `E_SELECTOR_BAD_KIND`）、BREP（非 BREP 抛 `E_TOPO_MESH_UNSUPPORTED`）、`ordinal` 为 `0 <= ordinal < kernel.getSubShapes(brepOf(shape), kind).length` 的整数（不合法抛 `E_ENTITY_STALE`），通过后返回新冻结或普通对象 `{ shape, kind, ordinal }`。
- `isEntityRef(v)` 做结构校验：`v` 为非 null 对象、`isShape(v.shape) && hasBrep(v.shape)` 不在这里强制（跨 worker 反序列化后的 Shape 或已释放句柄应落到使用处错误码）——结构校验只要求 `v.shape` 通过 `isShape(v.shape)`、`kind` 为 `face/edge/vertex`、`Number.isInteger(v.ordinal) && v.ordinal >= 0`。`sameEntityRef(a, b)` 按 I3 比较。
- `EntityRef` 不存 `BrepHandle`；取句柄时当下执行 `kernel.getSubShapes(brepOf(ref.shape) as BrepHandle, ref.kind)[ref.ordinal]`。每次取句柄都用 `!== undefined` 判断；若 BREP 句柄已被内核释放导致内核调用抛异常，捕获并映射为 `E_ENTITY_STALE`（内核无统一句柄存活查询接口，统一用 `brepOf` 非空 + 内核只读枚举调用 try/catch 归一）。
- `Selection` 构造器内部对 `ordinals` 校验为非负整数、去重并升序排序后存入私有字段（替代现有 `_owner: BrepHandle`/`_handles: BrepHandle[]`/`_kind` 外部字段；`_kind` 对外由 getter `kind` 提供）。保留 `selectionHandles(sel)` 时改为按 `sel.shape` + `ordinals` 取句柄的内部辅助，不作为身份载体。`shape.faces/edges/vertices` 实例方法与 `cad.faces/edges/vertices(shape, ...)` 等价。
- `Selection` 链式选择（`Selection.faces/edges/vertices(selector?)`）：从当前选中实体句柄集合收集目标 `kind` 的子形状，经 `kernel.isSame` 去重；再映射回 **owner `Selection.shape`** 的 `getSubShapes` ordinal（对每个 owner ordinal 的句柄与子形状句柄做 `isSame` 比对，可用 `hashCode` 分桶加速，禁止只用 `hashCode` 判等），再按第 2.3 节在该候选 ordinal 集上求值；结果 owner 仍是 `Selection.shape`，ordinal 去重升序。若链式收集到的子实体不属于 owner Shape 的子形状枚举（理论上不应发生），抛 `E_ENTITY_STALE` 而不是静默丢弃。
- `Selection` 与 `EntityRef` 是脚本运行期值，不实现 `toJSON()`、不提供导出入口、不可直接 `JSON.stringify` 后当身份恢复（`JSON.stringify(EntityRef)` 会因 `shape` 循环引用抛错或丢失句柄，属于预期行为）。

### 2.3 当前态选择语义

#### 2.3.1 语法与 Z-up 语义总则

- **只借鉴 CadQuery 的表达式语法，不采用其命名视图坐标系**：保留现有选择器表达式语法（方向极值 `>Z`/`<Z`、法向平行 `|Z`、垂直 `#Z`、方向对齐 `+Z`/`-Z`/裸轴 `Z`、曲面/曲线类型 `%PLANE`、集合表达式 `and`/`or`/`exc`/`except`/`not` 与括号、索引簇 `[k]`、`>>A`/`<<A` 等）。
- 优先级沿用现有 `api/cadquery-selectors/grammar.ts`：`and` 最低 < `or` < `exc`/`except` < `not` 最高（右结合）；`(` 在表达式位置解析为分组括号（注意：现有 `grammar.ts` 中 `parseNot` 优先把 `(` 当分组括号处理，因此 `(x,y,z)` 向量字面量虽在注释/`SYNTAX_FEATURES` 中列出，当前解析器实际走分组分支——本方案不把 `(x,y,z)` 作为承诺语法，轴指令支持 `X/Y/Z/XY/YZ/XZ`）。命名方向词、`and/or/exc/except/not` 与 `%TYPE` 大小写不敏感；轴名 `X/Y/Z/XY/YZ/XZ` 大小写不敏感。
- `[k]` 索引必须是整数字面量（可带正负号）：修改 `grammar.ts` 的 `parseIndex`，去掉现有 `Math.trunc(parseNumber())` 的静默截断，改为 `Number.isInteger` 校验；`[1.5]`、`[1.2.3]`、`[]` 等 malformed 形式一律抛 `SyntaxError`（外层归一为 `E_SELECTOR_BAD_INPUT`）。
- 空选择器：`selector.trim() === ''`（`''` 或纯空白）在多选 API `cad.faces/edges/vertices`、`Selection.faces/edges/vertices`、`Selection` 链式中均表示“不过滤，全部候选”；`cad.select(shape, { kind, selector })` 同样允许 `''` 表示该 kind 全部实体。只有建模 op 槽位拒绝空白选择器（见 2.5）。
- 异常到错误码的映射在 `api/cadquery-selectors` 求值入口统一完成（或在 `topology/selection` 薄封装统一完成，内部一次）：
  - `SyntaxError`（非法字符、词法错误、缺操作数、括号不配对、未知 `%TYPE`、未知方向词、非整数 `[k]`）→ `E_SELECTOR_BAD_INPUT`。
  - `[k]` 簇索引越界：`nthCluster` 对非空输入越界目前抛原生 `RangeError`，求值层捕获后归一为 `E_SELECTOR_BAD_INPUT`（message 带 `k` 与簇总数，附 hint）。
  - **空候选输入不抛 `EmptyNthError` 到表达式顶层**：在 `applyAtom` 内部对 `minmax` / `minmaxNth` / `centerNth` 判断输入列表（`minmaxNth` 为方向平行预过滤后的 `parallel` 列表）长度是否为 0，为 0 时直接令该 atom 结果为 `[]`，不调用会抛 `EmptyNthError` 的 `nthCluster`。这样 `>Z or <Z`、`not >Z` 等嵌套表达式中的空 atom 只贡献空集，不会让整个表达式求值中断或产生错误补集。
  - 非空输入的 `nthCluster` 内部 `RangeError` 除簇索引越界外若有其它来源，同样按 `E_SELECTOR_BAD_INPUT` 处理；内核几何异常（如非实体句柄 `surfaceCenterOfMass` 失败）不吞掉，原样上抛或包 `E_ENTITY_STALE`（仅当句柄失效时）。

#### 2.3.2 方向语义名（faijs Z-up 当前世界坐标）

| 选择器 | 世界轴向量 `axis` | 面语义（`kind = face`） | 边/顶点语义（`kind = edge/vertex`） |
|---|---|---|---|
| `top` | `(0, 0, 1)` | 外法向对齐 `+Z` 的平面面中，取沿 `+Z` 投影最大簇 | 全部候选中取沿 `+Z` 投影最大簇（等价 `>Z`） |
| `bottom` | `(0, 0, -1)` | 外法向对齐 `-Z` 的平面面中，取沿 `-Z` 投影最大簇 | 全部候选中取沿 `-Z` 投影最大簇（等价 `<Z`） |
| `right` | `(1, 0, 0)` | 外法向对齐 `+X` 的平面面中，取沿 `+X` 投影最大簇 | 全部候选中取沿 `+X` 投影最大簇（等价 `>X`） |
| `left` | `(-1, 0, 0)` | 外法向对齐 `-X` 的平面面中，取沿 `-X` 投影最大簇 | 全部候选中取沿 `-X` 投影最大簇（等价 `<X`） |
| `back` | `(0, 1, 0)` | 外法向对齐 `+Y` 的平面面中，取沿 `+Y` 投影最大簇 | 全部候选中取沿 `+Y` 投影最大簇（等价 `>Y`） |
| `front` | `(0, -1, 0)` | 外法向对齐 `-Y` 的平面面中，取沿 `-Y` 投影最大簇 | 全部候选中取沿 `-Y` 投影最大簇（等价 `<Y`） |

> 投影方向统一规则：`bottom`/`left`/`front` 的 `axis` 已是负方向单位向量（如 `(0,0,-1)`），对 `center · axis` 取**最大簇**（`max = true`）就是取世界 `-Z`/`-X`/`-Y` 方向的极值簇（边/顶点语义因此与 `<Z`/`<X`/`<Y` 等价）。

精确判定算法：

1. **AST 表达**：`types.ts` 的 `AtomDesc` 新增成员 `{ kind: 'namedView'; view: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' }`。`grammar.ts` 的 `NAMED_VIEW` 表改为存 faijs Z-up `axis`（`top: (0,0,1)`、`bottom: (0,0,-1)`、`right: (1,0,0)`、`left: (-1,0,0)`、`back: (0,1,0)`、`front: (0,-1,0)`），`parseAtom` 第 6 步产出 `{ kind: 'namedView', view }` **而不是**现有的 `{ kind: 'minmax' }`——现有实现把 named view 编译为 `minmax` 会丢失“平面且外法向对齐”预过滤，使 `top` 退化为 `>Z`。同步在 `describeAtom` 与 `applyAtom` 增加 `namedView` 分支，`AtomTrace.atom` 记录原始小写方向词（`top` 等）。
2. **面候选预过滤**：直接复用 `resolve.ts` 的 `filterByTest(items, owner, (d) => isAligned(d, axis, 1))`。它内部调用 `isDirectionCandidate`（要求 `geomType() === 'PLANE'`）和 `entityDirection` → `orientedFaceNormal(k, face, owner)`（通过 `containsPoint(owner, probe)` 探针定向外法向），判定 `unitDot(normal, axis) >= 1 - DIR_TOLERANCE`（`DIR_TOLERANCE = 1e-4`）。`owner` 参数必须传**根 owner Shape 的 BREP 句柄**（`brepOf(ownerShape)`），链式 `Selection` 也传 `Selection.shape` 的句柄（与现有 `evaluateHandlesTrace(parent._owner, ...)` 一致），不能传父实体自身句柄。边/顶点跳过法向预过滤（边候选全集、顶点候选全集）。
3. **投影值**：`EntityGeom.center()` 与 `axis` 点积（`resolve.ts` 现有 `projKey`）。各 kind 的 `center()` 实际定义（`entity.ts`）：面 = `kernel.surfaceCenterOfMass(face)`（面积加权曲面质心）；边 = `curvePointAtParam` 取参数中点的位置（不是严格线质心）；顶点 = 顶点坐标。方案直接沿用这一 `EntityGeom.center()` 口径。
4. **聚类**：导出并复用 `resolve.ts` 的 `nthCluster`（现签名为 `nthCluster(items: EntityGeom[], axis: Vec3, max: boolean, n: number, detailOut?: (d: NthTrace) => void): EntityGeom[]`，容差固定为模块常量 `NTH_TOLERANCE = 1e-4`，不接收 `tolerance` 参数）。调用 `nthCluster(prefiltered, axis, true, -1)`：内部按投影值升序排序，相邻项与当前簇首投影差 `<= NTH_TOLERANCE` 归入同簇，取索引 `n < 0 ? length + n : n` 即 `clusters[length - 1]`（最大投影簇）的全部成员。步骤 1 或边候选为 0 时直接返回 `[]`，不调 `nthCluster`。
5. **结果映射**：求值输出句柄按 owner Shape 的 `getSubShapes(brep, kind)` 下标映射为 ordinal（`isSame` 匹配），去重并按 ordinal 升序输出。多选 API 0 条返回空 `Selection`；单值 API `first()/unique()` 或 `cad.face/edge/vertex` 按 2.3.3 抛错。
6. **表达式组合**：`namedView` 是普通 atom，可参与 `and`/`or`/`exc`/`not`。集合运算（`and`/`or`/`exc`/`not`）沿用“各子表达式分别作用于**同一份本次候选全集**再组合”的规则（`not` 为全集补集，因此 `not top` 包含非顶平面与所有非平面侧面；`top and %PLANE` 仍为顶平面）。集合求交/并/差与候选去重由现有按 `g.hash()`（`hashCode(g, 1e9)`）相等改为 **`kernel.isSame` 拓扑同一性**（可用 `hashCode` 分桶后逐对 `isSame`，防 hash 碰撞）。
7. **几何谓词语义**：除命名视图按上述规则外，`+A/-A/|A/#A`/裸轴 `A` 只对平面面与线性边生效（`isDirectionCandidate`：face 为 `PLANE`、edge 为 `LINE`、vertex 恒 false），其余运算符与 `%TYPE` 语义不变。

示例：`box` 绕 X 轴旋转 90°（`cad.rotate(box, DEGREE(90), { axis: [1, 0, 0] })`）后，`cad.face(boxRotated, 'top')` 返回旋转后外法向朝 `+Z` 的那张面，而不是构造时的顶面。

#### 2.3.3 空结果、错误与通用入口规则

- `cad.faces/edges/vertices`、`cad.select`、`Selection.faces/edges/vertices` 是**多选查询**：语法合法但 0 匹配时返回空 `Selection`（不抛错）；非 BREP 抛 `E_TOPO_MESH_UNSUPPORTED`；选择器语法/非整数索引/非空输入簇索引越界抛 `E_SELECTOR_BAD_INPUT`；kind 非法抛 `E_SELECTOR_BAD_KIND`；selector 参数非 string（含 `null`/`number`/对象）抛 `E_SELECTOR_BAD_INPUT`。`cad.explainSelector` 与 `cad.explainSelection` 同样允许 0 匹配，返回 `selectedCount: 0` 的解释结果，不因空匹配抛错。
- `cad.face/edge/vertex` 与 `Selection.first()/unique()` 是**单值查询**：0 条抛 `E_SELECTION_EMPTY`，多于 1 条抛 `E_SELECTION_NOT_UNIQUE`（`first()` 只要求非空，`nth(index)` 越界/非整数抛 `E_SELECTION_OUT_OF_RANGE`）。
- 建模 op 的拓扑槽位经公共解析器解析后的实体列表为空时，统一抛 `E_SELECTION_EMPTY`（message 含槽位名）；槽位声明 `allowEmpty: true` 的除外（当前仅 `shell.openFaces`：`openFaces: []` 表示全封闭薄壁，是合法语义，`shell.ts` 现有契约）。因此原 `fillet` 空边集的 `E_FILLET_NO_EDGES` 与 `draft` 空面集的 `E_DRAFT_NO_FACES` 在使用公共解析器后统一由 `E_SELECTION_EMPTY` 取代（相关测试同步迁移）。
- 接缝/退化边规则只作用于声明 `rejectSeamOrDegenerate: true` 的建模 op 边槽位（如 `fillet.edges`、`chamfer.edges`），不改变普通多选 `cad.edges`/`Selection`/`EntityRef` 查询——圆柱接缝边可以被 `cad.edges` 正常选中并用于非圆角用途。槽位对解析结果统一剔除接缝/退化边（判据复用 `selectors-to-refs.ts` 现有的邻接面数判据：边只邻接 1 张面即接缝/退化，不用几何距离猜测）；剔除后为空则抛 `E_SELECTION_EMPTY`，hint 提示收窄选择器。
- 非 BREP 输入统一抛 `E_TOPO_MESH_UNSUPPORTED`（含 `selector-attach.ts` 的 `SelectorMeshUnsupportedError` 改为带该 `.code` 的错误，或直接抛 `faijsError('E_TOPO_MESH_UNSUPPORTED', ...)`）；删除旧 `E_SELECTOR_MESH_UNSUPPORTED` 类与错误码并更新调用点。

#### 2.3.4 当前态拓扑关系：`sharedEdge` / `sharedEdges`

- `cad.sharedEdge(faceA: EntityRef, faceB: EntityRef): EntityRef`
  - `faceA`/`faceB` 必须先过 `isEntityRef`（不是合法 `EntityRef` 结构抛 `E_SELECTION_BAD_INPUT`），且 `kind === 'face'`（否则抛 `E_ENTITY_KIND_MISMATCH`）。
  - 必须属于同一 Shape 快照：`faceA.shape === faceB.shape`；否则抛 `E_ENTITY_FOREIGN_SHAPE`（关系查询只作用于同一当前快照，不做跨快照演化解析）。
  - 两者 `shape` 非 BREP 抛 `E_TOPO_MESH_UNSUPPORTED`；各自 `ordinal` 非整数或越界抛 `E_ENTITY_STALE`。
  - 求共享边：取 owner Shape 的 `getSubShapes(brep, 'edge')` 作为 owner edge 句柄数组；分别取 `kernel.getSubShapes(faceHandle, 'edge')` 得到两个面的边界边句柄，用 `kernel.isSame` 映射为 owner edge ordinal（禁止坐标/距离比较）；对两个 ordinal 集合求交集并升序。
  - 两面为同一张面（`faceA.ordinal === faceB.ordinal`）时共享边集合为空 → 抛 `E_SELECTION_EMPTY`。
  - 交集大小：0 → `E_SELECTION_EMPTY`；1 → 返回该边的 `EntityRef`（`shape` 为 `faceA.shape`）；>1 → `E_SELECTION_NOT_UNIQUE`（message 附候选 ordinal）。
- `cad.sharedEdges(faceA, faceB): Selection`
  - `faceA`/`faceB` 各自接受 face `EntityRef` 或 face `Selection`；其它类型抛 `E_SELECTION_BAD_INPUT`，`kind !== 'face'`（含 Selection 的 `kind` 或其中 `EntityRef` 的 `kind`）抛 `E_ENTITY_KIND_MISMATCH`。
  - 每个参数展开为该参数自身的 face ordinal 集合（去重）；空 `Selection` 参数抛 `E_SELECTION_EMPTY`；任一项 `ordinal` 越界抛 `E_ENTITY_STALE`。
  - 快照一致性：两个参数展开后所有 `EntityRef.shape` 必须严格等于同一个 `Shape` 对象；不同则抛 `E_ENTITY_FOREIGN_SHAPE`。非 BREP 抛 `E_TOPO_MESH_UNSUPPORTED`。
  - 对笛卡尔积中所有满足 `a ∈ setA`、`b ∈ setB` 且 `a !== b` 的 `(a, b)` 面 ordinal 对求共享 owner edge ordinal 并集，去重升序；返回 owner 为该共同 `shape`、`kind: 'edge'` 的 `Selection`。并集为空时返回空 `Selection`（不抛错）。
- 这两个 API 是当前态纯拓扑查询，不读取 lineage 或任何历史数据；结果 `EntityRef`/`Selection` 绑定当前快照，可直接用于同一 Shape 上的 `cad.fillet/chamfer` 槽位。

### 2.4 保留实体的演化层

#### 2.4.1 数据模型与捕获契约

```ts
interface EvolutionEdge {
  readonly from: Shape          // 输入 Shape 快照对象
  readonly to: Shape            // 本条边对应的输出 Shape 快照对象（单输出 op 各边 to 相同）
  readonly op: string           // defineOp 的 op 名称
  readonly inputIndex: number   // 该输入在内核 tracked input 表（TrackedSubShapeInput.inputIndex）中的序号
  readonly kindMaps: Readonly<Record<EntityKind, KindEvolutionMap>>
}

// byInput 覆盖 from Shape 的每一个 ordinal（0..N_from-1）：
// 空数组 = 该输入实体在该步被删除；多个 ordinal = 分裂为多个输出实体；去重升序。
// byInput 的 value 是 to Shape 内该 kind 的 0 基输出 ordinal。
type KindEvolutionMap =
  | { readonly status: 'available'; readonly byInput: ReadonlyMap<number, readonly number[]> }
  | { readonly status: 'unavailable' }

interface ShapeLineage {
  readonly op: string | null    // 产出本 Shape 的 op 名称；外部直接构造的 Shape 为 null
  // 本 Shape 由哪些输入 Shape 经该步 op 派生而来；多输入 op 每个 tracked 输入槽各一条边
  readonly incoming: readonly EvolutionEdge[]
  // null = 该 kind 的新生集合不可知；空数组 = 确定没有新生实体；0 输入 op = 全部输出 ordinal
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}
```

**内核原生历史数据的事实约束**（依据 `packages/core/src/brep/engine/types.ts:181-224`、`brep/subshape-evolution.ts:122-204`、`brep/engine/native-history.ts`）：

- `BrepEvolutionData` 的位置键（`*Indexed`）通道只有**面**（`modifiedIndexed`/`generatedIndexed`/`deletedIndexed`）和**边**（`edgeModifiedIndexed`/`edgeGeneratedIndexed`/`edgeDeletedIndexed`）两组；**没有顶点（vertex）的 modified/generated/deleted 通道**，`BrepEngineApi` 也没有通用按句柄查询 `Modified`/`IsDeleted` 的接口。`subshape-evolution.ts` 头注释虽提到 kind 7，但实现只解码 face 与 edge 两组列表。
- `types.ts` 实测约定：`modified` 的 value 是输入面在结果里的后继（可 1→N）；未修改的面可能报自映射 `i -> [i]` 也可能整项不上报，因此读法是 `modified.get(i) ?? 未改幸存对应`；原生 `generated`（面）实测是中间形、在结果里 0 存活，边的 `edgeGenerated` 是边派生的新形状（如侧向面，`position` 是目标 `kind` 自己的序号，不是源 kind 的序号）。`decodeIndexedLists` 会对每个目标保留 `kindNum` 与 `position`（`position` 是该目标 `kind` 内的位置，且解码时已按 `limits.outputCounts[kind]` 做越界校验）。
- 原生 `hasNativeHistory(kind)`（`brep/engine/native-history.ts`）只声明哪些 `*WithHistory` 非桩：OCCT 有 21 个 `*WithHistory`；brepkit 只有 `fuse/cut/filletWithHistory`，smlib 只有布尔三项且是 hash 集合差近似。本方案 v1 只对 `occt` 标演化能力为 `true`（逐 `(op, kind)` 实测后填表），`brepkit`/`smlib`/`brep_mock` 的带输入边 kindMaps 一律 `unavailable`——这是有意的保守口径（宁可显式报 `E_EVOLUTION_UNAVAILABLE` 也不采用 hash 差近似或 ordinal 假设）。

**捕获规则与精确解码算法**（所有产生 `Shape` 的 BREP op 遵守）：

1. **每个 `defineOp` 输出 Shape 写 lineage 记录**（包括返回 `Shape[]` / `Record<string, Shape>` 的多输出 op：对每个输出 Shape 各写一份 `ShapeLineage`，其 `byInput` 的 value ordinal 均以该输出 Shape `to` 为坐标系）：
   - 0 输入 op（含 `box`/`cylinder` 等构造 op，以及走 `defineOp` 的 `import_step`/`import_brep` 等导入 op）：`incoming: []`、`op` 为 op 名、`generated[kind] = [0..N-1]`（相对空输入，全部实体均为新生）。
   - 未经 `defineOp` 直接由 `fromBrep`/`solid` 等低层构造或外部传入的 Shape：不强写假记录，lineage 查询按“无 lineage 记录”处理（见 2.4.2、2.4.3）。
2. **捕获挂接通道（禁止事后重跑内核补历史）**：在 `topology/evolution/capture.ts` 提供内部捕获栈（与 `define-op.ts` 的 `withExecutionContext` 嵌套隔离同模式，只最内层 frame 收集本 op 历史）：
   - op impl 内原本就调用了 `*WithHistory` 的路径，把内核返回的原始 `BrepEvolutionData` 与有序 `trackedInputs: TrackedSubShapeInput[]`（`{ shape: inputKernelHandle, inputIndex }`）通过 `recordRawHistory(trackedInputs, evo)` 投递到当前 op frame，几何流程不变、不二次执行建模 op。
   - 为避免静态依赖 `@platform occt` 的 `brep/face-evolution.ts`（该文件直接 import `getOcctKernel`），中立层捕获只接收已经拿到的 `BrepEvolutionData` 纯数据并调用纯解码器 `decodeIndexedLists`（`brep/subshape-evolution.ts`）；现有 `face-evolution.ts` 中只返回封装结果、丢弃原始 `evo` 的包装函数需拆出返回 `{ solid, evo }` 的内部变体供 op 投递，或用 `kernel.<op>WithHistory`（`BrepEngineApi` 方法）直接获取 `evo`。
   - op impl 内走裸内核调用、没有投递 `evo` 时，`defineOp` 在 finalize 仍为每个输入 Shape 写 `incoming` 边，但各 kind `kindMaps` 全为 `{ status: 'unavailable' }`。**不得省略 `incoming` 边**，否则后代关系丢失，错误会被误报为 `E_ENTITY_FOREIGN_SHAPE` 而不是 `E_EVOLUTION_UNAVAILABLE`。
3. **输入 Shape 收集与 `from` 绑定**：`defineOp` 现有几何输入收集是 `args.filter(isGeometryInput)`（只看顶层实参，`sketchOnFace({ on })`、`punchHole({ on, baseFeature })` 等嵌套在 `params` 对象里的 Shape 不会被收集）。lineage 捕获改为递归遍历归一化 `callArgs` 中的数组与普通对象（跳过 Shape 内部字段），收集所有 `isShape(a) && hasBrep(a)` 的输入 `Shape` 并按对象身份去重，与 `trackedInputs` 的 `inputIndex`/`shape`（内核句柄）对齐：
   - `EvolutionEdge.inputIndex = t.inputIndex`，`EvolutionEdge.from = 匹配到的输入 Shape`；`EvolutionEdge.to` 为该输出 Shape。
   - 若同一个 `Shape` 对象同时出现在多个 `inputIndex` 槽位（如 `union(a, a)`），按不同槽位写多条 `EvolutionEdge`（各自 `inputIndex` 不同），后续路径解析会因同 `from` 的多条平行边判 `E_ENTITY_AMBIGUOUS_PATH`。
   - **ordinal 对齐校验**：原生 `*Indexed` 里的 `ordinal` 是 `trackedInputs[inputIndex].shape` 的子形状序号。只有当该 tracked 句柄就是 `brepOf(edge.from)`，或逐 ordinal 用 `kernel.isSame(trackedSub[i], getSubShapes(brepOf(from), kind)[i])` 证明两边 ordinal 顺序一一对应时，才允许标 `available`；否则该输入边的该 kind 标 `unavailable`（防止内核内部临时合成体 ordinal 错位串号）。
4. **`face`/`edge` 的 `kindMaps` 解码公式**（对每条 `EvolutionEdge`，只取 `input === edge.inputIndex` 的数据）：
   - `kind = 'vertex'` 的带输入边：v1 一律 `{ status: 'unavailable' }`（原生无顶点历史通道，不用几何位置猜）。`EVOLUTION_CAPABILITY` 中所有带输入 op 的 `vertex` 初始为 `false`。
   - `kind` 为 `face`（`targetKind = 4`）或 `edge`（`targetKind = 6`）时：
     1. 通道存在性：该 kind 对应的 `*ModifiedIndexed` / `*DeletedIndexed` 至少一个有定义（或为可证明的 `isSame` 全量恒等变换情形，见下）；若两者全为 `undefined` 且经 `isSame` 全量核验不能覆盖全部输入 ordinal，则该 kind 标 `unavailable`。
     2. 调 `decodeIndexedLists`：face 传 `{ modifiedIndexed: evo.modifiedIndexed, deletedIndexed: evo.deletedIndexed }`，edge 传 `{ modifiedIndexed: evo.edgeModifiedIndexed, deletedIndexed: evo.edgeDeletedIndexed }`；`spec = { targetKind, sourceKind: kind }`；`limits.inputCounts` 为 `Map([[edge.inputIndex, N_from]])`（注意：`inputCounts` 与 `outputCounts` 必须覆盖解码过程中遇到的全部 `input`/`kindNum` 键——因此传入完整 `trackedInputs` 的 `inputCounts` 映射与完整三种 `outputCounts`，再只读取结果中 `input === edge.inputIndex` 的分支）；`limits.outputCounts` 传输出 `to` Shape 的 `{ face: M_face, edge: M_edge, vertex: M_vertex }`（按各 kind 实际 `getSubShapes` 计数）。
     3. 若解码抛 `SubShapeDecodeError` → 整 kind 标 `{ status: 'unavailable' }`，不抛出中断建模。
     4. 对 `i = 0 .. N_from - 1` 计算 `byInput[i]`（值为 `to` Shape 内 `0..M_kind-1` 的 ordinal，去重升序）：
        - `i` 在 `deleted` 中 → `[]`。
        - `i` 在 `modified` 中 → 取 `modified.get(i)` 的 `position` 列表（`decodeIndexedLists` 已按 `targetKind` 过滤且校验 `position < M_kind`），去重升序；若过滤后为空 → `[]`。**绝不并入 `generated`（原生 `generatedIndexed`/`edgeGeneratedIndexed`）的结果**：`generated` 是派生新子形状而非旧实体后继，并入会把“旧边 + 由它新生出的边/面序号”混成多元素列表，制造假 `E_ENTITY_SPLIT`。
        - `i` 既不在 `modified` 也不在 `deleted` 中（未提及 = 原样幸存）：在 `to` Shape 该 kind 的全部子形状句柄中找与 `from` Shape 第 `i` 个子形状句柄 `kernel.isSame` 的 ordinal（可用 `subShapeHashes`/`hashCode` 分桶预筛，最终以 `isSame` 为准）：命中若干 ordinal → 该 ordinal 列表；一个都没命中 → `[]`（实体已消失）。
     5. **变换类补充快路径**：对纯刚体/缩放变换（`translate`/`rotate`/`mirror`/`scale`/`applyMatrix`），若输出该 kind 每个输入 ordinal 都能在输出中找到 `isSame` 对应（或 native `modified` 给出对应），直接采用 `modified` 优先、未提及走 `isSame` 的同一公式即可，**禁止**沿用 `face-evolution.ts` 的 `identityHashEvolution`/`identityEvolution` 或现有非等比 `scale` 的 ordinal i→i 假设（`transform.ts` 非等比 scale 现在走 `identityHashEvolution`，本方案捕获不采信它，改由本公式实测判定；若 `isSame` 无法匹配且历史通道缺失则落 `unavailable`）。
5. **捕获后校验**：`status === 'available'` 时校验 `byInput` 的 key 集合恰好为 `{0..N_from-1}`，每个 value 为数组、元素均为 `0 <= x < M_kind` 的整数（去重升序）；任一项不满足 → 整个 kind 标 `unavailable`。捕获阶段任何内部异常只降级为 `unavailable` 并记录内部诊断计数，不向建模调用方抛错。
6. **`generated[kind]`（新生实体集合）计算**：
   - 0 输入 op → `[0..N-1]`。
   - 有输入 op：若任一 `incoming` 边该 kind 为 `unavailable` → `null`；否则把全部 `incoming` 边 `byInput` 的 value 求并集 `U`，`generated[kind]` = 输出该 kind 中不在 `U` 里的 ordinal 升序数组（输出侧补集，不读原生 `generated` 数组）。
7. **能力表** `EVOLUTION_CAPABILITY: Record<op, Record<engineId, Record<EntityKind, boolean>>>` 落在 `topology/evolution/capability.ts`，通过 `hasEvolutionSupport(op, engineId, kind)` 查询。初始口径：OCCT 逐 `(op, kind)` 实测填写（`face`/`edge` 按 2–5 条实现与测试，`vertex` 带输入恒 `false`）；`brepkit`、`smlib` 全 `false`。0 输入构造/导入 op 的 `generated` 全量枚举不依赖历史能力。`brepkit`/`smlib` 上同快照直接 `EntityRef` 可用，任何跨 Shape 解析经过带输入的边都因 `unavailable` 抛 `E_EVOLUTION_UNAVAILABLE`。
8. lineage 通过模块级 `WeakMap<Shape, ShapeLineage>` 挂在输出 Shape 对象上；不序列化、不跨执行、不跨 worker 传递；重算时随新 Shape 重新采集。`EvolutionEdge.from` 持有祖先 Shape 的强引用，用于路径匹配 `e.from === ref.shape` 与中间节点 `e_i.to === e_{i+1}.from` 的对象身份相等判断（因此中间未存入脚本变量的 Shape 只要派生后代还存活就仍可参与解析）；`to` 字段恒等于本 lineage 的 WeakMap key。不使用以 Shape 为强 key 的模块级 `Map`，后代 Shape 不可达时对应 WeakMap entry 及其沿 `from` 链持有的祖先引用整体可被 GC 回收（JS ephemeron 语义允许 entry value 引用 key）。

#### 2.4.2 解析规则

```ts
// 严格单值解析：split 永远报错，v1 不提供 expandSplit
function resolveEntity(ref: EntityRef, targetShape: Shape, expectedKind?: EntityKind): EntityRef
```

校验与解析顺序固定（实现严格按此顺序抛错）：

1. `!isEntityRef(ref)` → `E_SELECTION_BAD_INPUT`（`resolveEntity` 作为公开导出函数自守；经 op 槽位调用时槽位已先判过类型）。
2. `expectedKind` 存在且 `ref.kind !== expectedKind` → `E_ENTITY_KIND_MISMATCH`。
3. `targetShape` 或 `ref.shape` 非 BREP（`!isShape(s) || !hasBrep(s) || brepOf(s) === undefined`）→ `E_TOPO_MESH_UNSUPPORTED`。
4. **源引用自身合法性（同/跨 Shape 都做）**：
   - `ref.shape` 的 `getSubShapes` 枚举若因内核句柄失效抛错，或 `ref.ordinal` 不是整数/越界 → `E_ENTITY_STALE`。
   - `targetShape` 的 BREP 句柄枚举失败（句柄失效）→ `E_ENTITY_STALE`。
5. 若 `ref.shape === targetShape`：直接返回 `{ shape: targetShape, kind: ref.kind, ordinal: ref.ordinal }`（不查 lineage）。
6. 否则在 `targetShape` 的 lineage 祖先图中，沿 `incoming` 边反向查找从 `ref.shape` 到 `targetShape` 的简单路径。路径定义为有向 `EvolutionEdge` 序列 `e1...en`（`n >= 1`），满足 `e1.from === ref.shape`、`e_i.to === e_{i+1}.from`、`en.to === targetShape`。DFS 收集全部简单边序列（按边对象引用区分两条平行边；访问过的中间 `Shape` 不重复进入以杜绝环）：
   - 0 条路径 → `E_ENTITY_FOREIGN_SHAPE`（目标不是 `ref.shape` 的派生后代；与 `ref.shape` 自身是否有 lineage 无关——即使 `ref.shape` 是外部传入、本身没有 `ShapeLineage` 的 Shape，只要它参与了后续某个 `defineOp` 并成为其 `incoming` 的 `from`，就能沿那条边向后解析到后代）。
   - ≥2 条不同边对象序列 → `E_ENTITY_AMBIGUOUS_PATH`（即使所有路径换算结果相同 ordinal 也判歧义）。典型场景：菱形合并 `b = fillet(a)` 后 `c = union(a, b)`，`a` 到 `c` 同时存在直接边 `a→c` 与间接路径 `a→b→c`；v1 明确抛歧义并 hint 在目标 Shape 上重新选择。同一输入 Shape 出现在同一 `targetShape` 的两条平行 `incoming` 边中（如 `union(a, a)`）同样 ≥2 条不同边对象序列 → `E_ENTITY_AMBIGUOUS_PATH`。
7. 沿唯一路径从 `ref.shape` 一侧向 `targetShape` 逐步应用 `kindMaps[ref.kind]`（`current` 初值为 `ref.ordinal`，对每条边 `e`：只取该边 `kindMaps[ref.kind]` 的 `byInput.get(current)`，算出下一个 `current`）：
   - 某步 `status === 'unavailable'` → `E_EVOLUTION_UNAVAILABLE`（hint 建议在目标 Shape 上用选择器重新选择）。
   - 当前 ordinal 不在 `byInput`（防御性分支；捕获已保证覆盖）→ `E_EVOLUTION_UNAVAILABLE`。
   - 输出列表长度 0 → `E_ENTITY_DELETED`。
   - 输出列表长度 >1 → `E_ENTITY_SPLIT`（message 附候选输出 ordinal；用户应在当前 Shape 上用选择器重新选择）。
   - 长度 1 → 以该 ordinal 作为下一条边的输入 `current` 继续；最终返回 `{ shape: targetShape, kind: ref.kind, ordinal: current }`。
8. 全程不访问几何距离/坐标打分，解析结果只依赖 lineage 与 ordinal（`isSame` 只在捕获期使用，解析期不重新扫几何做匹配）。

附加规则：

- 多输入 Shape（`union(a,b)` 等）的 `incoming` 含每个 `inputIndex` 各一条边；从 `a` 的实体出发，每条边上的映射只取该边 `from === 当前 Shape` 的 `byInput`，不串到另一输入 `b` 的 `byInput`（实现按路径中的 `EvolutionEdge` 顺序依次 `kindMaps` 应用，天然只沿路径上的边前进）。
- 允许按需缓存路径查找结果（缓存键 `(ref.shape, targetShape)`，建议 WeakMap keyed by targetShape，value 为 WeakMap keyed by ref.shape），缓存只存路径（不存 `Shape` 强引用以外的全局表），不改变错误语义、错误顺序与结果；错误结果不缓存或只缓存到当前 Shape 生命周期结束。
- v1 不提供 `expandSplit`：分裂一律 `E_ENTITY_SPLIT`；需要覆盖分裂后的所有实体时，在当前 Shape 上重新选择（如 `cad.edges(shape, ...)`）。

#### 2.4.3 新生实体与演化诊断

- `cad.created(shape, kind): Selection`：
  - 非 BREP → `E_TOPO_MESH_UNSUPPORTED`；`kind` 非 `face/edge/vertex` → `E_SELECTOR_BAD_KIND`。
  - 取 `shape` 自身 `lineage` 的 `generated[kind]`：`null`（无 lineage 记录、或 `generated[kind] === null`）→ 抛 `E_EVOLUTION_UNAVAILABLE`；数组存在（可空）→ 返回 owner 为 `shape`、items 为这些 ordinal 的 `EntityRef`（升序）的 `Selection`。对 0 输入构造与 `defineOp` 导入类 op 恒返回全部实体（导入 Shape 全部面/边/点都视为本次导入新生）。
- `cad.evolution(shape): ShapeEvolution`（只读诊断）：

```ts
interface ShapeEvolution {
  readonly shape: Shape
  readonly op: string | null
  readonly incoming: readonly EvolutionEdge[]                 // 无记录时 []
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}
```

  - 非 BREP → `E_TOPO_MESH_UNSUPPORTED`。
  - Shape 无 lineage 记录时返回 `{ shape, op: null, incoming: [], generated: { face: null, edge: null, vertex: null } }`，不抛错。
  - `evolution` 不修改任何状态；`incoming` 元素的 `from`/`to` 是运行期 Shape 引用，不可 JSON 序列化。
  - 库内导出 `evolutionOf(shape)` 与 `cad.evolution(shape)` 同语义（返回上述新结构），替代 `topology/evolution-query.ts` 的旧同名函数；`lineageOfShape(shape): ShapeLineage | undefined` 供内部及诊断子路径使用。

### 2.5 脚本赋值、重算与使用

- **赋值处**：`let e = cad.edge(part0, 'front')` 是普通数据流语句，依赖它所在程序点之前的 `part0` Shape 节点。输入 Shape 因参数变化或上游编辑而重新生成（新 Shape 对象）时，该选择语句随输入重新求值，产生绑定新 Shape 的 `EntityRef`；不存在跨重算复用的旧引用。
- **变量保存**：`EntityRef`、`Selection`、`EntityRef[]` 可直接存进脚本变量；变量即保留，不需要 `export/import` 或名字注册表。faijs 支持 `let` 重绑定（`part0 = cad.fillet(part0, ...)` 已有测试先例 `dual-form-contract.test.ts`）。
- **无 lineage 的外部 Shape 向后派生**：外部通过低层构造传入、本身无 lineage 的 `part0`，若在当前执行里作为输入传给 `part1 = cad.fillet(part0, ...)`，`part1` 的 `incoming` 会写一条 `from === part0` 的边；因此绑定 `part0` 的 `EntityRef` 在 `part1` 上能正常找到路径并沿该边解析（前提是边 `kindMaps` 为 `available`）。`part0` 无 lineage 只意味着：它本身作为 `targetShape` 时 `incoming` 为空（只有 `ref.shape === part0` 的直接路径可用）、`cad.created(part0, kind)` 抛 `E_EVOLUTION_UNAVAILABLE`。
- **使用处（op 实体槽位）**：统一输入类型 `EntityInput` 与内部解析入口：

```ts
type EntityInput =
  | EntityRef
  | Selection
  | string                    // 非空选择器表达式；或在支持时等于 'all' sentinel
  | readonly EntityInput[]    // 递归展平

// 槽位解析选项（内部）：
interface EntitySlotSpec {
  readonly name: string                         // 槽位名（错误 message 用），如 'fillet.edges'
  readonly kind: EntityKind                     // expectedKind
  readonly targetShape: Shape                   // 该槽位的宿主目标 Shape（逐槽位固定，不靠猜）
  readonly allowAll?: boolean                   // 是否接受 'all'（边语义 = 全部非接缝/非退化边）
  readonly allowEmpty?: boolean                 // 解析结果允许空数组（仅 shell.openFaces 等）
  readonly rejectSeamOrDegenerate?: boolean     // 是否剔除接缝/退化边（fillet.edges/chamfer.edges）
  readonly allowCrossShapeEvolution?: boolean   // 默认 true；PMI/装配跨零件实体槽设 false（同/跨 Shape 按各自规则）
}

// 公共解析入口（内部）：
// resolveEntityInput(input, spec: EntitySlotSpec) -> EntityRef[]
// resolveEntityInputToHandles(input, spec: EntitySlotSpec) -> BrepHandle[]
```

  解析分派顺序（严格按序，先特化后一般）：
  1. 先校验 `spec.targetShape` 是 BREP（非 BREP → `E_TOPO_MESH_UNSUPPORTED`）；若输入为 `null`/`undefined`/`number`/`boolean`/function/非数组普通对象（既非 `Selection` 也非 `isEntityRef` 通过的对象）→ `E_SELECTION_BAD_INPUT`。数组则递归展平每个元素再走同一流程。
  2. `input === 'all'`：若 `spec.allowAll === true` → 直接收集 `targetShape` 的全部该 kind ordinal（边槽位再按 `rejectSeamOrDegenerate` 剔除接缝/退化边），作为本项贡献；若 `allowAll` 不为 true → 抛 `E_SELECTOR_BAD_INPUT`（`'all'` 不落入普通选择器解析，报文指明该槽位不支持 `'all'`）。注意只有 `input` 恰好等于字符串 `'all'` 才触发 sentinel；选择器表达式如 `'all'` 不与其它 atom 混写。
  3. `typeof input === 'string'`：若 `input.trim() === ''` → 抛 `E_SELECTOR_BAD_INPUT`（明确提示多选用 `cad.edges(targetShape)` 或支持时用 `'all'`，堵住纯空白串被当“全部候选”）；否则按 `expectedKind` 与当前 `targetShape` 用第 2.3 节求值，结果映射为该 `targetShape` 上的 ordinal 列表。
  4. `isSelection(input)`（`instanceof Selection` 或受控内部判别）：`input.kind !== spec.kind` → `E_ENTITY_KIND_MISMATCH`；空 `Selection`（`count === 0`）贡献空列表（最终整槽位是否报错看 `allowEmpty`）；对其中每个 `EntityRef` 调 `resolveEntity(item, spec.targetShape, spec.kind)`（带 `allowCrossShapeEvolution: false` 时要求 `item.shape === spec.targetShape`，不同则抛 `E_ENTITY_FOREIGN_SHAPE` 而不走演化）。
  5. `isEntityRef(input)`：先检查若 `allowCrossShapeEvolution === false` 且 `input.shape !== spec.targetShape` 则直接抛 `E_ENTITY_FOREIGN_SHAPE`；否则调 `resolveEntity(input, spec.targetShape, spec.kind)`（内含 `E_ENTITY_KIND_MISMATCH`、BREP、`E_ENTITY_STALE`、跨 Shape 演化解析）。
  6. 汇总所有分支得到的 `EntityRef`（必须全部 `shape === spec.targetShape`）：若 `rejectSeamOrDegenerate` 为 true 则先剔除接缝/退化边；然后按 `ordinal` 去重、升序；若结果数组为空且 `!spec.allowEmpty` → 抛 `E_SELECTION_EMPTY`（message 含 `spec.name`）。

- **槽位与 `targetShape` 对应表**（Phase 0/3 按此逐槽位落实，不只靠“第一 Shape 参数”猜测）：

| op / 字段 | expectedKind | `targetShape`（在目标实体上求值） | 特殊口径 |
|---|---|---|---|
| `fillet.edges` / `chamfer.edges`（BREP） | `edge` | 主输入实体 `shape` | `allowAll: true`、`rejectSeamOrDegenerate: true`；`allowOrdinals` BREP 分支删除 |
| `shell.openFaces`（BREP） | `face` | 主输入实体 | `allowEmpty: true`（空数组 = 全封闭薄壁）；不再接受 `FaceTopoRef`/1 基序号 |
| `draft.faces`（BREP） | `face` | 主输入实体 | `allowEmpty: false`（替代原 `E_DRAFT_NO_FACES`） |
| `sketchOnFace.face` / `punchHole.face`（BREP） | `face` | `params.on`（宿主实体） | `FaceSelector` 中删除 `number`（1 基序号）与 `FaceTopoRef`，改为 `EntityRef | Selection | string`；`plane-frame.ts` 同步适配 |
| `fai_drill.face`（BREP） | `face` | `input`（被加工主实体） | 不是刀具 Shape；替换 `FaceTopoRef` 为 `EntityRef` |
| `upTo`（`extrude` / `punchHole` 等）的面引用分支 | `face` | 实际解析 `upTo` 面的 support solid：`params.baseFeature ?? 主输入实体`（`punchHole` 默认 `on`；与 `up-to.ts` `UpToContext` 一致） | `upTo` 整体不是 `EntityInput`！`up-to.ts` 的 `UpToTarget` 联合只把旧 `FaceTopoRef`/`TopoKey`/`{kind:'face', ref}` 内引用分支换成 `EntityRef`（face `Selection` 可经 `.unique()`），保留 `{ plane }`、数值长度、`extent`、字符串选择器分支（数值字符串/数字含义是拉伸距离而非面序号，维持原契约）；`up-to.ts` 的 `'hint' in o`/`'role' in v` duck-type 改为 `isEntityRef` |

- 旧建模 op 的**拓扑选择槽位**不再接受独立 Edge/Face `Shape`（如 `edgeN`/`faceN` 产生的子 Shape）作为拓扑引用输入，传入时报 `E_SELECTION_BAD_INPUT`；BREP 链的 `allowOrdinals` 选项一并删除。**边界澄清**：`fillSurface` 的 `supportFace`、放样/扫掠轮廓等**几何 Shape 形参**接收独立 Face/Edge/Wire Shape 属于正常几何建模输入，不在移除范围内；`cad.edgeN`/`faceN`/`vertexN`（`api/subshape.ts`，1 基序号返回几何子 `Shape`）保留给这类几何用途，拓扑实体选取改用 `cad.faces/edges/vertices(shape).nth(n-1)`（0 基 `nth`）。
- **PMI 与装配**（`api/pmi/types.ts`、`api/assembly/types.ts` 当前使用 `FaceTopoRef`/`EdgeTopoRef`/`topoRef`）：
  - 持久化 JSON 字段改为 `SelectorSpec`：PMI 的 `target`/`targets` 改为 `SelectorSpec` / `readonly SelectorSpec[]`；装配原 `{ topoRef: FaceTopoRef }` 改为 `{ selector: SelectorSpec }`（`FaceMateFace` 等联合中的旧 `topoRef` 分支替换为 `{ selector: SelectorSpec }`）。
  - 运行期脚本构造这些对象时，额外接受在对应 part 当前 Shape 上直接解析的 `EntityRef`/face `Selection`，内部转换为绑定当前 part 当前 ordinal 的实体；跨 part Shape 不做演化解析（槽位 `allowCrossShapeEvolution: false`），跨零件关系由装配/PMI 各自解析到所属零件当前 Shape 后执行。装配中用 `hint.axis` 推圆柱轴的逻辑改为在解析后的实体句柄上直接查询轴线（`kernel` 几何接口），不依赖持久 `FaceTopoRef` 或 `naming` hint。
- **同名写回**：`part0 = cad.fillet(part0, ...)` 只是普通变量重绑定，旧 Shape 与新 Shape 是两份快照；写回前保存的 `EntityRef` 用于新 `part0` 时走演化映射，或在写回后重新选择。`origin` 守卫、`E_TOPO_ORIGIN_REBIND`、`commitOpExportBinding`、`bindShapeVariableName`、`resolveRootBinding`/`pushRootBindingSite` 等机制全部删除。
- **数据流依赖与缓存**：选择语句的 DAG 依赖加入输入 Shape 节点（以及 `kind`、选择器参数）；输入 Shape 节点重算产生新 `Shape` 对象时，下游选择语句与消费 op 必须重算。`statementCache` 与 `direct-executor` 增量缓存命中复用同一 `Shape` 对象时，`EntityRef.shape` 对象身份一致、直接路径有效；缓存键/失效判定必须包含输入 Shape 对象身份（或输入值版本号），不得把旧 `Shape` 上求值的 `EntityRef`/`Selection` 结果复用给新 `Shape` 对象。

### 2.6 宿主、显示与持久化

- **命名行**：`ExecutionResult.naming` 保持 `PartNaming { source, faceNaming, edgeNaming, vertexNaming }`，行类型去掉 `topoKey`：

```ts
interface FaceNaming   { readonly hint: FaceHint }
interface EdgeNaming   { readonly hint: EdgeHint }
interface VertexNaming { readonly hint: VertexHint }
```

  行数组下标 = owner Shape 的 0 基 ordinal（`FaceHint`/`EdgeHint`/`VertexHint` 结构不变）；`topology/naming/types.ts` 精简保留这些 hint 与行类型以及 `PartNaming`，不再定义 `TopoErrorCode`/`Role`/`TopoRef`。宿主用 `entityRefOf(resultShape, kind, rowIndex)` 构造本地 `EntityRef`；不做“无 hint 时的身份回退”（hint 本来就是纯几何摘要，不参与身份）。`captureTopoRef`/`captureTopoKeyFromNamingRow` 删除。

- **视图拾取桥**：新建 `topology/view-bridge.ts`（删除旧 `topology/journal/view-bridge.ts`），只做当前 Shape 快照内的 `ReferenceId ↔ EntityRef` 映射：
  - 使用 `SelectorRuntime` 三张显示行表（`faceReferenceByRowIndex`/`edgeReferenceByRowIndex`/`vertexReferenceByRowIndex`，key 为 0 基 ordinal，value 为 `{ id: ReferenceId | string }`）与 `registerSelectorRuntimeDisplayRows(shape, runtime)` / `seedDisplayReferences(shape, occurrenceId)`。
  - **反向映射数据通路（关键）**：旧实现的反向解析依赖 `records` LRU 表中的 `BridgeRecord`，而 `seedDisplayReferences` 只遍历旧 journal 的 live entries 播种——去掉 journal 后旧播种逻辑会一无所获。新实现规定：`seedDisplayReferences(shape, occurrenceId)` 必须遍历该 `shape` 已注册的三张显示行表的**全部行**，把每个 `(kind, ordinal0, referenceId)` 播种进桥接索引（key 含 `occurrenceId`、`snapshotToken` 与 `String(referenceId)`）；或者更直接地：`referenceIdToEntityRef` 在已注册的 `displayTables` 三张行表中反查 `id === refId` 的条目（配合按 `(shape, kind)` 建立的 `referenceId → ordinal0` 反查 Map 加速），要求命中行数恰好为 1 且 `occurrenceId` 与桥接注册 occurrence 匹配（`occurrenceId` 省略时按 `runtime.ts` 现有规则取 `selector.singleOccurrenceId ?? 'o1'`）。采用后一种直接反查显示行表的方案为主路径时，`records` LRU（上限保持 4096）只用于缓存正向映射或可选省略；桥仍持有 owner `Shape` 的 `WeakRef` 与 `snapshotTokens`（WeakMap）校验快照身份。两种实现只能选一种作为规范，本方案定为：**直接以注册的三张显示行表 + 预建的每 kind `Map<string, ordinal0[]>` 反查表为准，不再维护按实体播种的 `records` 表**；`seedDisplayReferences` 保留函数名做兼容入口（内部改为触发/校验反查索引构建），LRU 只保留给热点查询缓存（上限 4096）。
  - 多 occurrence 共享同一 `Shape` 对象时，`EntityRef` 只含 `{ shape, kind, ordinal }`（不含 `occurrenceId`）；`occurrenceId` 只在桥接校验阶段用于确认该拾取属于当前显示实例。
  - 校验条件：owner Shape `WeakRef` 指向当前 `prepareViewBridge` 得到的 Shape、snapshot token 匹配、`occurrenceId` 匹配、反查索引存在该 `ReferenceId` 且唯一对应一个 `(kind, ordinal0)`、`ordinal0` 在该 kind 显示行表与 BREP `getSubShapes` 范围内；未绑定/过期/无 BREP/不唯一一律返回 `undefined`。
  - `resolvePickedReference(partName, refId, occurrenceId?) -> EntityRef | undefined`（绑定 `prepareViewBridge(partName)` 当前 Shape）。
  - `resolvePickToReference(partName, occurrenceId, entityRef) -> ReferenceId | undefined`：`entityRef.shape` 不是当前 prepared Shape、非 BREP、ordinal 非整数/越界、无对应显示行或对应多个 `ReferenceId` → `undefined`；否则返回该 ordinal 对应行表的 `Reference.id`（与现有行表值一致）。
  - `resolvePickedFaceHit(partName, hit, occurrenceId?) -> EntityRef | undefined`：先确认当前 `DisplayCrosswalk` 存在，经 `resolveDisplayFaceHit` 得到 `faceIndex1`，计算 `ordinal0 = faceIndex1 - 1`；检查 `faceReferenceByRowIndex.has(ordinal0)` 且对应显示 `ReferenceId` 有效（返回 `EntityRef` 前校验该 ordinal 在 owner Shape BREP 面数范围内，越界返回 `undefined`），满足则返回 `entityRefOf(shape, 'face', ordinal0)`；crosswalk/面表与显示 mesh 三角形数不一致时抛 `E_TOPO_FACE_MESH_MISMATCH`（见下）。
  - `E_TOPO_FACE_MESH_MISMATCH` 现状修正：当前代码里它只作为字符串前缀出现在 `topology/build-face-ids.ts:108` 的 `new Error(...)` 中（没有 `.code`，也不在旧 `TopoErrorCode` 联合中，`display-crosswalk.ts` 未抛它）。本方案将其正式纳入新 `TopoErrorCode` 联合，并在 `build-face-ids.ts` 的面行区间越界处以及 `DisplayCrosswalk.build`/拾取校验的不一致分支统一用 `faijsError('E_TOPO_FACE_MESH_MISMATCH', message, { hint })` 抛出（带 `.code`），同时更新现有断言消息前缀或断言 `.code` 的测试（断言 `.code` 更稳，测试同时检查两者不冲突）。

- **跨 worker RPC（纯 DTO）**：

```ts
type ViewBridgeRpcRequest =
  | { readonly op: 'referenceIdToEntity'; readonly partKey: string; readonly refId: string; readonly occurrenceId?: string }
  | { readonly op: 'entityToReferenceId'; readonly partKey: string; readonly occurrenceId: string;
      readonly entity: { readonly kind: EntityKind; readonly ordinal: number } }

type ViewBridgeRpcResponse =
  | { readonly ok: true; readonly result: EntityLocatorDTO | null } // referenceIdToEntity
  | { readonly ok: true; readonly result: string | null }            // entityToReferenceId（ReferenceId 字符串）
  | { readonly ok: false; readonly code: 'E_VIEW_BRIDGE_RPC_INVALID'; readonly message: string }
```

  - `referenceIdToEntity` 成功无映射返回 `{ ok: true, result: null }`；有唯一映射返回 `{ ok: true, result: { partKey: 请求partKey, kind, ordinal } }`（`partKey` 取请求顶层字符串，与 `EntityLocatorDTO.partKey` 一致）。接收端若要本地 `EntityRef`，需自己把 `partKey` 解析为本地当前 `Shape` 后再构造 `EntityRef`。
  - `entityToReferenceId` 成功无映射返回 `{ ok: true, result: null }`。
  - 请求结构校验（不满足则一律返回 `{ ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message }`，不抛异常）：
    - `request` 为非 null 对象且非数组，`typeof request.op === 'string'` 且 `op` 是上述两种之一（未知 `op` 也返回 `E_VIEW_BRIDGE_RPC_INVALID`）。
    - `partKey` 为 string；`occurrenceId` 在 `entityToReferenceId` 中必须为 string、在 `referenceIdToEntity` 中若存在必须为 string；`referenceIdToEntity` 的 `refId` 必须为 string。
    - `entityToReferenceId` 的 `entity` 为非 null 对象、`entity.kind` ∈ `{'face','edge','vertex'}`、`typeof entity.ordinal === 'number' && Number.isInteger(entity.ordinal)`。
  - 结构合法后的值级查不到（`ordinal < 0`、超出 BREP 子形状数、不在显示行表或对应多个 `ReferenceId`、stale 快照、part 不存在）一律返回 `{ ok: true, result: null }`，不报 RPC 错误。
  - worker 侧只接受上述纯数据，不接收 Shape/BrepHandle/`EntityRef`（含 Shape 引用）/Map；旧 `referenceIdToTopoKey`/`topoKeyToReferenceId` 两个 RPC op 名删除。

- **持久化口径**：`.faijs` 脚本即源头，保存当前态选择器表达式；跨执行恢复的 PMI/装配/场景引用保存 `SelectorSpec { kind: EntityKind; selector: string }`（JSON 安全），通过 `cad.select(shape, spec)` 在目标 Shape 上重新求值。**`EntityRef`、`ordinal`（单独作为引用时）、`EntityLocatorDTO`、`Selection` 一律不得持久化。** 本方案不实现 `RetentionSpec`（跨执行保留“中间特征那一个实体”的持久化描述）；若后续需要单独出方案。脚本内跨步骤保留用变量保存 `EntityRef` 即可，不跨执行持久化。

## 3. API 设计

### 3.1 脚本面（`cad` 命名空间）与 Selection 方法

| API | 签名 | 说明 |
|---|---|---|
| `cad.faces(shapeOrSelection, selector?)` | `→ Selection` | 当前态面多选；`selector` 省略或 `trim()===''` = 全部；0 匹配返回空 Selection |
| `cad.edges(shapeOrSelection, selector?)` | `→ Selection` | 当前态边多选（含接缝边，不按 fillet 规则剔除） |
| `cad.vertices(shapeOrSelection, selector?)` | `→ Selection` | 当前态顶点多选 |
| `cad.face(shape, selector?)` | `→ EntityRef` | 当前态面单选；0 个 `E_SELECTION_EMPTY`，>1 个 `E_SELECTION_NOT_UNIQUE`（`selector` 缺省/空白 = 全部面中要求唯一） |
| `cad.edge(shape, selector?)` | `→ EntityRef` | 当前态边单选 |
| `cad.vertex(shape, selector?)` | `→ EntityRef` | 当前态顶点单选 |
| `cad.select(shape, spec: SelectorSpec)` | `→ Selection` | 按 `{kind, selector}` 通用当前态求值；spec 非对象 `E_SELECTION_BAD_INPUT`；`kind` 非法 `E_SELECTOR_BAD_KIND`；`selector` 非字符串/语法错/索引越界 `E_SELECTOR_BAD_INPUT`（`selector: ''` 合法，表示该 kind 全部实体）；0 匹配返回空 Selection |
| `cad.sharedEdge(faceA: EntityRef, faceB: EntityRef)` | `→ EntityRef` | 同快照两面共享唯一边；规则见 2.3.4 |
| `cad.sharedEdges(faceA, faceB)` | `→ Selection` | `faceA/faceB` 为 face `EntityRef` 或 face `Selection`；返回共享边 Selection（可空），规则见 2.3.4 |
| `cad.created(shape, kind)` | `→ Selection` | 产出该 Shape 的最后一步 op 新建的实体（`generated[kind]`）；不可用 → `E_EVOLUTION_UNAVAILABLE`；可空数组返回空 Selection |
| `cad.evolution(shape)` | `→ ShapeEvolution` | 只读 lineage 诊断（2.4.3 结构）；非 BREP → `E_TOPO_MESH_UNSUPPORTED`；无记录返回 `op:null, incoming:[], generated` 全 `null` |
| `cad.explainSelector(shape, kind, selector)` | `→ SelectorExplanation` | 单步选择诊断（`api/explain-selector.ts` 重写到底层 ordinal 求值）；使用新 Z-up 语义和错误码 |
| `cad.explainSelection(selection)` | `→ SelectorExplanation` | 链式选择诊断（接受 `Selection`，其它输入抛 `E_SELECTION_BAD_INPUT`） |
| `shape.faces(selector?)` / `shape.edges(...)` / `shape.vertices(...)` | `→ Selection` | Shape 实例方法保留，等价于 `cad.faces(shape, selector)` 等（经 `selector-attach` 传 `Shape`） |

`Selection` 公开成员固定为 2.2 节所列：`shape`、`kind`、`count`、`items()`、`first()`、`nth(index)`、`unique()`、`faces/edges/vertices(selector?)`、`explain()`。`nth` 为 0 基非负整数；越界或非整数/负数抛 `E_SELECTION_OUT_OF_RANGE`。`cad.select` 返回的 `Selection` 与 `cad.faces` 等同类（因此示例中 `.unique()` 合法）。

```ts
interface SelectorSpec {
  readonly kind: EntityKind
  readonly selector: string
}
```

脚本样例（脚本面 `MM(x)` / `DEGREE(x)` 是可调用单位构造器，角度基准为弧度；`rotate` 第三参为 `{ axis }` options；`chamfer` 宽度参数名为 `width`）：

```js
// 当前态选择：top 永远是当前 +Z 朝上的面
let part0 = cad.box(MM(30), MM(40), MM(50))
let top = cad.face(part0, 'top')
let part1 = cad.shell(part0, { openFaces: [top], thickness: MM(2) })

// 绕 X 轴旋转 90° 后 top 跟随当前几何变化
let part2 = cad.rotate(part0, DEGREE(90), { axis: [1, 0, 0] })
let top2 = cad.face(part2, 'top')

// 当前态拓扑关系：front 面与 right 面的公共边
let base = cad.box(MM(10), MM(20), MM(30))
let frontFace = cad.face(base, 'front')
let rightFace = cad.face(base, 'right')
let edge0 = cad.sharedEdge(frontFace, rightFace)
cad.fillet(base, { edges: [edge0], type: 'equal', radius: MM(4) })

// 保留一条边（EntityRef），跨后续派生步骤使用时靠演化映射找到对应边
let e = cad.edges(part0, '|X').first()
let part3 = cad.fillet(part0, { edges: cad.edges(part0, '|Y'), type: 'equal', radius: MM(2) })
let part4 = cad.chamfer(part3, { edges: [e], width: MM(1) }) // 自动沿 part0 -> part3 演化解析 e

// 新生实体的引用（fillet 产生的圆角过渡面）
let roundFaces = cad.created(part3, 'face')
let roundFace0 = roundFaces.first()

// 持久化视图重新求值（重新在 part1 当前 Shape 上选择）
let top3 = cad.select(part1, { kind: 'face', selector: 'top' }).unique()
```

> 注意：`part0` 上的 `'|X'` 共 4 条平行 X 的边，`.first()` 取 ordinal 最小的一条；若要求唯一命中需写更具体的选择器并配合 `.unique()`（多命中抛 `E_SELECTION_NOT_UNIQUE`）。

### 3.2 建模 op 的实体参数口径

- 统一解析器：`resolveEntityInput(input, spec)` / `resolveEntityInputToHandles(input, spec)`，规则见 2.5；实现放在公共内部模块 `api/internal/resolve-entity-inputs.ts`（可复用文件路径替换 `resolve-edge-inputs.ts`），删除 `api/internal/resolve-edge-inputs.ts` 的 `allowOrdinals` 与旧 TopoKey/Edge Shape 分支，或删除旧文件改由新模块替代。替换调用点包括 `fillet.ts`、`chamfer.ts`（其第 571 行附近的 `newTopoInput ? resolveEdgeInputsToHandles(...) : ...` 分支一并收编为公共解析器调用）。
- 解析结果只返回 `EntityRef[]` 或按 owner `getSubShapes` ordinal 取出的内核句柄；op 内部不再触碰 `TopoKey`、`Role`、`TopoJournal`、`topo-tracking.ts`（`topo-tracking.ts` 与 `native-journal.ts` 只把其中纯 `BrepEvolutionData` 解码所需的片段移植到 `topology/evolution/capture.ts`，Role/Journal 代码本身删除）。
- 受影响槽位与 `targetShape` 对应关系以 2.5 节表格为准逐项销号；每个槽位在 op 签名/JSDoc/`api/surface/arg-spec.ts`（若该 op 由 `arg-spec.ts` 驱动生成 `api/generated/*`）写明参数类型与 `targetShape`。
- 保留兼容的 op 非拓扑参数语义（如 `fillet/chamfer` 的 `edges: 'all'`、`shell.openFaces: []`、`extrude`/`punchHole` 的数值/`{plane}` `upTo`），拓扑槽位移除独立 Edge/Face `Shape` 与 BREP 1 基数字序号（含 `FaceSelector` 中的 `number`）。`fillet` 省略 `edges` 的“必填参数缺失”检查若保留为参数校验，也在 `assertFilletParams` 统一为 `E_SELECTION_EMPTY` 并写 hint（与空集错误码一致）。

### 3.3 错误码与判定顺序

所有本方案错误统一通过 `faijsError(code, message, { hint })` 抛出（`api/faijs-error.ts` 的 `FaijsError` 带 `readonly code: string` 与 `hint`）。`TopoErrorCode` 联合类型迁移到新文件 `topology/entity/errors.ts`（旧位置 `topology/naming/types.ts:146` 删除该类型及 `TopoRefError` 类或把 `TopoRefError` 一并移除），更新为以下唯一集合：

| 错误码 | 触发条件 |
|---|---|
| `E_SELECTION_EMPTY` | 单值查询（`cad.face/edge/vertex`、`first`/`unique`）0 匹配；`sharedEdge` 交集为 0（含同面）；未设 `allowEmpty` 的 op 槽位解析后为空（含 fillet/chamfer 槽位全部命中被剔为接缝/退化边） |
| `E_SELECTION_NOT_UNIQUE` | 单值查询/`unique()`/`sharedEdge` 命中 >1 实体 |
| `E_SELECTION_BAD_INPUT` | `Selection`/关系辅助函数参数类型非法；`EntityInput` 含非支持类型（number/boolean/null/普通非 EntityRef 对象/拓扑槽位传独立 Edge/Face `Shape`）；`cad.select` 的 `spec` 非对象；`resolveEntity` 收到结构非法 `ref` |
| `E_SELECTION_OUT_OF_RANGE` | `Selection.nth(index)` 非整数、负数或 `>= count` |
| `E_SELECTOR_BAD_INPUT` | selector 非字符串；语法错误、未知 `%TYPE`/方向词、非整数或畸形 `[k]`；非空候选下 `[k]` 簇索引越界；op 槽位传 `''`/纯空白选择器；槽位不支持 `'all'` 时传 `'all'` |
| `E_SELECTOR_BAD_KIND` | `kind` 不是 `'face'`/`'edge'`/`'vertex'`（用于 `cad.select`、`cad.created`、`explainSelector`、`entityRefOf` 等的 `kind` 参数校验） |
| `E_ENTITY_KIND_MISMATCH` | `EntityRef`/`Selection` 的 `kind` 与槽位/`expectedKind`/`sharedEdge(s)` 要求不符 |
| `E_ENTITY_FOREIGN_SHAPE` | 目标不是 `ref.shape` 的派生后代（0 条路径）；`sharedEdge(s)` 参数不在同一 `Shape` 对象；`allowCrossShapeEvolution:false` 槽位收到异快照引用 |
| `E_ENTITY_AMBIGUOUS_PATH` | 祖先图存在 ≥2 条不同 `EvolutionEdge` 序列从 `ref.shape` 到 `targetShape`（含平行边与菱形汇合） |
| `E_ENTITY_DELETED` | 演化映射中某输入 ordinal 得到 0 个输出 |
| `E_ENTITY_SPLIT` | 演化映射中某输入 ordinal 得到 >1 个输出（v1 无 expandSplit） |
| `E_EVOLUTION_UNAVAILABLE` | 路径某步 `kindMap` 为 `unavailable`（含 `vertex` 带输入演化、非 OCCT 引擎带输入边、无历史通道 op）；`byInput` 防御性缺 key；`created` 时无 lineage 或 `generated[kind] === null` |
| `E_ENTITY_STALE` | `ref.ordinal` 非整数/负数/超出 `ref.shape` 该 kind 数量；`ref.shape` 或 `targetShape` 的 BREP 句柄已失效导致只读枚举抛错；`entityRefOf` 的 `ordinal` 越界 |
| `E_TOPO_MESH_UNSUPPORTED` | 任何拓扑/选择/关系/演化/视图实体解析入口收到非 BREP Shape（保留现有错误码字符串，替换 `E_SELECTOR_MESH_UNSUPPORTED`） |
| `E_TOPO_FACE_MESH_MISMATCH` | 拓扑面表与显示 mesh 面组/三角形区间不一致（由消息前缀升级为正式 `.code` 并加入联合） |
| `E_VIEW_BRIDGE_RPC_INVALID` | 视图桥 RPC 请求结构/`op`/`kind`/`ordinal` 类型非法（沿用 RPC 返回对象中的 `code` 字段字符串，不 throw） |

删除的旧错误码与类型（不进入新联合）：`E_TOPO_ORIGIN_LEGACY`、`E_TOPO_ORIGIN_REBIND`、`E_TOPO_ORIGIN_INVALID`、`E_TOPO_ORIGIN_UNBOUND`、`E_TOPO_ORIGIN_AMBIGUOUS`、`E_TOPO_ORIGIN_UNRESOLVED`、`E_TOPO_ROLE_INVALID`、`E_TOPO_ROLE_MISSING`、`E_TOPO_NO_ROLE_TABLE`、`E_TOPO_DELETED`、`E_TOPO_AMBIGUOUS`、`E_TOPO_NOT_FOUND`、`E_TOPO_LINEAGE_LOST`、`E_TOPO_UNKNOWN_KIND`、`E_SELECTOR_EMPTY`、`E_SELECTOR_MESH_UNSUPPORTED`，以及类 `TopoRefError`、`SelectionEmptyError`（改为 `faijsError` 抛出，外部 `instanceof` 测试改为断言 `.code`）、`SelectorMeshUnsupportedError`、`failTopo`（`topology/journal/types.ts` 中，随 journal 删除）。同步更新 `runtime.ts:800` 附近的错误码→中文提示映射表，填入新错误码提示并删旧条目。

选择器求值判定顺序：① 目标 `Shape` 是否 BREP（`E_TOPO_MESH_UNSUPPORTED`）→ ② `kind` 是否合法（`E_SELECTOR_BAD_KIND`）→ ③ selector 类型与语法/整数 `[k]` 合法性（`E_SELECTOR_BAD_INPUT`）→ ④ 求值（空候选 atom 得空集；非空输入 `[k]` 簇索引越界 `E_SELECTOR_BAD_INPUT`）→ ⑤ 多选返回（允许空），单值再判 `E_SELECTION_EMPTY`/`E_SELECTION_NOT_UNIQUE`。
实体槽位解析判定顺序：`targetShape` BREP 检查 → 输入类型检查（`E_SELECTION_BAD_INPUT`）/槽位 `kind` 检查（`E_ENTITY_KIND_MISMATCH`）→ 各项 `EntityRef` 解析按 2.4.2 顺序 → 槽位 seam/退化剔除与 `allowEmpty` 空集判定（`E_SELECTION_EMPTY`）。

### 3.4 宿主/库接口与公开子路径

- `ExecutionResult.naming`：类型为 2.6 节精简 `FaceNaming/EdgeNaming/VertexNaming`（仅 `hint`），从 `topology/naming/types.ts` 导出；`ExecutionResult.evolution`（旧 `Map<PartName, ShapeEvolution>`，`runtime.ts:264`）删除，宿主如需诊断可对各输出 `cad.evolution(shape)` 现场查询。
- `CadRuntime` 拾取方法签名（`cad-runtime/runtime.ts` 中 `partName` 形参类型与现状一致为 `PartName | string`）：
  - `resolvePickedReference(partName: PartName | string, refId: ReferenceId | string, occurrenceId?: string): EntityRef | undefined`
  - `resolvePickToReference(partName: PartName | string, occurrenceId: string, entityRef: EntityRef): ReferenceId | undefined`
  - `resolvePickedFaceHit(partName: PartName | string, hit: DisplayFaceHit, occurrenceId?: string): EntityRef | undefined`
  - `handleViewBridgeRpc(request: unknown): ViewBridgeRpcResponse`（入参放宽为 `unknown` 以便对非对象/畸形请求返回 `E_VIEW_BRIDGE_RPC_INVALID` 而不是 TS 调用方被迫强转；返回类型为 2.6 节联合）
- `package.json` `exports` 变动（当前 `exports` 无 `./topology/*` 通配，只有显式条目加 `./api/*` 等通配）：
  - **新增** `./topology/entity`、`./topology/evolution` 两个显式子路径（指向各自 `index.ts`）。
  - **移除** `./topology/journal`。
  - **保留精简版** `./topology/naming` 与 `./topology/naming/types`（因为根 `src/index.ts:46` 仍 `export * from './topology/naming'` 且宿主消费 `ExecutionResult.naming` 的 `hint` 类型需要公开类型入口；`index.ts` 只导出精简后的 hint/行类型与 `buildPartNaming`）。
  - `./api/*` 通配下旧文件 `api/topo.ts`、`api/face-ref.ts`、`api/edge-ref.ts`、`api/face-by-selector.ts` 物理删除后通配不再命中；同步清理 `api-namespace.ts`、`api/index.ts`、`src/index.ts`、`sdk.ts` 中的引用与类型 re-export。
  - 改 `exports` 后必须运行 `node scripts/gen-type-tests.mjs --write` 并保证 `--check` 通过（生成 `tsconfig.type-tests.json` 与 `packages/core/test-d/exports-subpaths.test-d.ts`），同步更新 `packages/core/test-d/*.test-d.ts` 与 `packages/core/src/**/*.test-d.ts` 中公开类型的 `expectTypeOf` 正向和 `@ts-expect-error` 负向断言（负向 `@ts-expect-error` 必须真实报错否则 tsc 失败）。
  - `@faicad/faijs/topology/entity` 导出：`EntityKind`、`EntityRef`、`EntityLocatorDTO`、`SelectorSpec`、`TopoErrorCode`、`entityRefOf`、`isEntityRef`、`sameEntityRef`、`resolveEntity`；不导出 `Selection`（`Selection` 仍在 `api/selection.ts` / 既有公开入口）。
  - `@faicad/faijs/topology/evolution` 导出：`EvolutionEdge`、`KindEvolutionMap`、`ShapeLineage`、`ShapeEvolution`、`lineageOfShape`、`evolutionOf`、`hasEvolutionSupport`、`EVOLUTION_CAPABILITY`；`recordRawHistory`/`captureEvolution` 内部接口（`capture.ts` 内导出但不挂 package.json 子路径）供 `define-op.ts` 与 op impl 内部 import。
  - `src/index.ts` 根 barrel 导出新增公开 `EntityRef`/`EntityKind`/`SelectorSpec`/`TopoErrorCode` 等类型与工具；删除 `./topology/naming` 带出的 `Role`/`TopoRef`/`RoleName` 等旧类型（同步核对 `npm run typecheck` 中 13 组 tsc job 与包外 `packages/viewer`、`packages/tests` 引用）。

### 3.5 旧 API/概念迁移表

| 旧概念/API | 新对应 | 处理 |
|---|---|---|
| `TopoKey` / `TopoRef` / `FaceTopoRef` / `EdgeTopoRef` / `VertexTopoRef` / `RoleQualifier` / `FaceIdentity` | `EntityRef`（运行期）或 `SelectorSpec`（持久化） | 删除旧类型与 `cad.topo`；`TopoKey` 的 `kind:'face'/'edge'/'vertex'` 不再作为脚本实体输入形态 |
| 8 种 `Role`、`encodeRole`/`decodeRole`/`normalizeRole`/`roleIndexKey`、`support-table`、`primitive-roles`、`primitive-roles`/`RoleName` 词表 | 无 | 删除；语义由当前态选择器 + `sharedEdge/sharedEdges` 表达 |
| `cad.topo(kind, shape, role)` | `cad.face/edge/vertex(shape, selector)`、`cad.faces/edges/vertices`、`cad.sharedEdge/sharedEdges` | 删除 `cad.topo` |
| `Role` 的 `adjacent(faces:[named front, named right])` | `cad.sharedEdge(cad.face(shape, 'front'), cad.face(shape, 'right'))` | 当前态邻接查询，不读历史 |
| `cad.faceRef(shape, n)` / `cad.edgeRef(shape, n)`（返回 `TopoKey`，1 基） | `cad.faces(shape).nth(n-1)` / `cad.edges(shape).nth(n-1)` 或 `cad.face/edge` | 删除旧 API；取消 1 基持久引用语义 |
| `cad.faceN` / `cad.edgeN` / `cad.vertexN`（`api/subshape.ts`，1 基返回几何子 `Shape`） | 几何形参继续用子 `Shape`；拓扑实体选取改用 `cad.faces/edges/vertices(shape).nth(n-1)` | 保留函数供几何形参用途（如 `fillSurface`），文档/JSDoc 去掉“可直接传给 `fillet`/`chamfer`”的说法（拓扑槽不再收几何 Shape） |
| `cad.faceBySelector(shape, selector)` | `cad.face(shape, selector)` | 删除旧 API（不留薄别名）；新接口支持完整选择器表达式并返回 `EntityRef`；调用方在 Phase 3 前迁移 |
| `cad.exportTopoKey`/`cad.importTopoKey`/`exportTopoKey`/`importTopoKey`/`scriptImportTopoKey`/`ExportedTopoKey` | `SelectorSpec { kind, selector }` + `cad.select(shape, spec)` | 删除运行期 key 序列化边界（含 `api/topo.ts`）；不引入 `RetentionSpec` |
| `cad.evolution` 旧返回（`evolution-query.ts` 的 `ShapeEvolution`：`coverage/records/unattributed/generated/modified/deleted/unchanged`）及 `cad.history` 别名、`evolutionImages`、`ExecutionResult.evolution` | 新 `cad.evolution(shape)`（2.4.3 `ShapeEvolution`） | 同名替换 `cad.evolution`；删除 `cad.history` 别名、`evolutionImages`、`ExecutionResult.evolution`、`evolution-query.ts`/`evolution-types.ts`；测试 `evolution-images-compose.test.ts` 等列入 Phase 0 映射核销 |
| `TopoJournal`、`origin*`、`bindShapeVariableName`、`commitOpExportBinding`、`lang/origin-rules.ts`、`lang/rename-origin.ts` 的拓扑 origin 逻辑及全部 `E_TOPO_ORIGIN_*`/`E_TOPO_ROLE_*`/`E_TOPO_NO_ROLE_TABLE`/`E_TOPO_DELETED`/`E_TOPO_AMBIGUOUS`/`E_TOPO_NOT_FOUND`/`E_TOPO_LINEAGE_LOST`/`E_TOPO_UNKNOWN_KIND`/`E_SELECTOR_EMPTY`/`E_SELECTOR_MESH_UNSUPPORTED` | `ShapeLineage`/`EvolutionEdge` + 3.3 节新错误码 | 删除旧错误码、守卫、错误类与模块；检查 `lang/metadata-extractor.ts`、`lang/parse-error.ts`、`direct-executor.ts` 对 `origin-rules`/`origin` 的引用一并清理 |
| `ExecutionResult.naming.*.topoKey`、`captureTopoRef` | 行仅留 `hint`，数组下标即 0 基 ordinal；宿主 `entityRefOf` | 类型与 `build-naming.ts`、消费方同步改 |
| `view-bridge` 的 `topoKeyToReferenceId`/`referenceIdToTopoKey`、`topoKeyForOrdinal` 以及 `referenceIdToTopoKey`/`topoKeyToReferenceId` RPC | `EntityRef ↔ ReferenceId`；RPC 改为 `referenceIdToEntity`/`entityToReferenceId`，DTO 用 2.6 节结构 | 新建 `topology/view-bridge.ts` 重写；`journal/overlay-journal.ts` 的 `topoKeyForOrdinal` 一并删除 |
| 旧 op 拓扑槽位的 `TopoKey`/`FaceTopoRef`/`FaceSelector number`/独立 Edge/Face `Shape`/`allowOrdinals`（BREP） | `EntityRef`、`Selection`、非空选择器字符串、（支持时）`'all'` | Phase 3 前完成迁移并清理调用点 |
| `api/topo.ts` 等旧公开模块与 `./topology/journal` 子路径 | `./topology/entity`、`./topology/evolution` | 按 3.4 更新 `package.json` exports、根 `src/index.ts` 并重跑 codegen 与 type-tests |

### 3.6 旧数据迁移口径

- 现有 `ExportedTopoKey` 的 `named` 角色是构造坐标系语义（如构造时的 `top`），与新的当前态 `top` 在模型被变换后可能不是同一张面；**不做静默等价转换**。
- 离线迁移（`topology/migrate`，独立入口或脚本工具，运行期 `cad` 命名空间与 runtime 不 import）只转换语义可明确判定的记录：
  - 无变换/无坐标系偏移链上、确认对应世界方向极值的 `named top/bottom/front/back/left/right` 角色记录 → `{ kind, selector: 'top' | 'bottom' | ... }`（`SelectorSpec`），并标记 `semanticShift: 'z-up-current'` 警告（提醒用户旧角色是构造系、新选择器是当前世界系）。
  - 纯选择器类角色（`>Z`/`|Z`/`%PLANE` 等字符串表达式）→ 保持原表达式作为 `selector`。
  - `adjacent` 角色若无法塌缩为单一当前态选择器表达式 → 返回 `needsReselect`（在报告中给出可手工改写的 `cad.sharedEdge(cad.face(shape, selA), cad.face(shape, selB))` 提示，而不是伪造单个 `SelectorSpec`）。
  - 其余（含 `indexed`、`origin` 指向特定历史语句的 `role` 字符串、`replica[k]` 等）→ 返回 `needsReselect`。
- 输出结构固定为 `{ migrated: Array<{ sourceIndex: number; spec: SelectorSpec; warnings?: string[] }>; needsReselect: Array<{ sourceIndex: number; raw: unknown; reason: string; suggestion?: string }> }`；迁移结果只生成 `SelectorSpec` JSON 与报告，不生成运行期 key、不生成 `ordinal`。
- 旧 CadQuery 命名视图 parity 测试的期望值（旧实现 `top=+Y`、`front=+Z`）按有意修正调整，并在测试中单独标注 faijs Z-up 命名方向词与上游 CadQuery 命名视图的差异；运算符/几何谓词 parity 测试继续保持与上游一致。

## 4. 实现方案

### 4.1 分阶段实施（代码与对应文档同阶段推进）

**Phase 0：基线与规格冻结**

1. 盘点全部引用与消费方：代码、测试、文档、生成文件（`api/api.d.ts`、`lang/symbol-table.generated.ts`、`api/generated/script-face*.ts`、`script-face-manifest.ts`、ops-api-inventory、`package.json` exports、根 `src/index.ts` 与 `sdk.ts`）中 `TopoKey`、`TopoRef`、`FaceTopoRef`、`TopoJournal`、`Role`、`origin`、`E_TOPO_*`、`E_SELECTOR_EMPTY`、`E_SELECTOR_MESH_UNSUPPORTED`、`cad.topo`、`faceBySelector`、`faceRef/edgeRef`、`exportTopoKey/importTopoKey`、`cad.history`、`evolutionImages`、`ExecutionResult.evolution`、`naming.topoKey`、`view-bridge`、`lang/origin-rules`、旧拓扑测试（基线 `packages/core/test/topology-journal/` 共 29 个文件，api 测试、`test/evolution-images-compose.test.ts` 等、`packages/tests`、`packages/viewer` 引用），形成**文件销号清单 + 旧测试→新测试映射表**（每项标“改写语义/删除冗余/迁移到新文件”）。基线 commit `71558719`。
2. 冻结 2.2–3.4 的类型、API、错误码、判定顺序与测试规格；新增规格测试覆盖 Z-up 方向语义（含边/顶点 `top`/`bottom`/`front`）、并列簇、`top and %PLANE`/`not top`、空候选与 `[k]` 索引规则、整数 `[k]` 截断拒绝、`Selection` 链式 ordinal 映射、`sharedEdge/sharedEdges`、错误码优先级。
3. 确认 `api/selection.ts` 与 `api/internal/selector-attach.ts` 重构接口：`SelectionFromOwner` 改为 `(shape: Shape, kind: EntityKind, selector?: string) => Selection`；`shape.ts` 的 `attachSelectorMethods` 闭包捕获 `shape` 本身传给 `applySelectionFromOwner`，保持 `selector-attach` 函数指针注入模式不破循环依赖。

**Phase 1：当前态实体引用与选择 API**

1. 新增 `topology/entity/`（`types.ts`/`errors.ts`/`ref.ts`）与 `topology/selection/` 薄封装：实现 `EntityRef`、`entityRefOf`、`isEntityRef`、`sameEntityRef`、`TopoErrorCode`；实现 `cad.select`、`sharedEdge/sharedEdges`。
2. 改造 `api/cadquery-selectors`：`types.ts` 加 `AtomDesc` 的 `namedView` 成员、重命名内部 `Selection` 接口；`grammar.ts` 改 `NAMED_VIEW` 为 Z-up `axis` 表、`parseAtom` 产出 `namedView`、`parseIndex` 拒绝非整数；`resolve.ts` 导出 `nthCluster`、增加 `namedView` 的 `applyAtom`/`describeAtom` 分支、空候选 atom 在 `applyAtom` 内返回 `[]`（`minmax`/`minmaxNth`/`centerNth`）、捕获 `RangeError` 簇索引越界并交由上层转 `E_SELECTOR_BAD_INPUT`、集合运算与去重改用 `isSame`（hash 分桶加速）；`EntityKind` 改从 `topology/entity/types.ts` re-export。
3. 重构 `api/selection-shape.ts` 与 `api/selection.ts`：`Selection` 改为 `(shape, kind, ordinals, steps)` 构造器与去重升序；实现 `shape`、`kind`、`count`、`items/first/nth/unique`、`faces/edges/vertices`（按 2.2 映射回 owner ordinal）、`explain()`（`SelectedEntitySummary` 继续用现有 `faceGeom/edgeGeom/vertexGeom` 计算，可附 ordinal 但不改变既有字段结构）；更新 `selection-shape.ts`、`api/explain-selector.ts` 接新错误码与空选择器 `trim()===''` 规则。改 `selector-attach.ts` 与 `shape.ts` 使 `shape.faces/edges/vertices` 传 `Shape` 并把非 BREP 错误统一为 `E_TOPO_MESH_UNSUPPORTED`（删 `SelectorMeshUnsupportedError`）。
4. 新增 `api/entity.ts` 并在 `api-namespace.ts` 注册 `cad.face`、`cad.edge`、`cad.vertex`、`cad.select`、`cad.sharedEdge`、`cad.sharedEdges`；删除或暂留壳接线的 `cad.faceBySelector`/`faceRef`/`edgeRef` 直接按 Phase 3 统一删除节奏执行（Phase 1 新测试只针对新 API）。写当前态与关系测试：`EntityRef` 相等性/越界/非 BREP、`rotate` 后 `top`、错误码优先级。
5. 建模 op 拓扑槽位公共解析器 `api/internal/resolve-entity-inputs.ts`：实现 2.5 节 `EntityInput`/`EntitySlotSpec` 与分派顺序（跨 Shape `resolveEntity` 在 Phase 2 接入前先调接口骨架：同 Shape 直接解析，`ref.shape !== targetShape` 先抛 `E_ENTITY_FOREIGN_SHAPE`，Phase 2 换实现不改签名）。逐项迁移 `fillet`/`chamfer`/`shell`/`draft`/`fai_drill`/`sketchOnFace`/`punchHole`/`plane-frame`/`upTo`（BREP 链），同步删除 BREP `allowOrdinals`、`FaceSelector` 的 `number` 与 `FaceTopoRef`、拓扑槽的独立子 Shape 输入，保留几何形参与 `upTo` 非拓扑分支。
6. **I2 快照不可变整改**：排查 `state.slots`/`ensureSlot(...).solid` 二次写入点（基线已知 `cad-runtime/direct-executor.ts:1104` 装配成员变换原地 `slot.solid = transformed`、`cad-runtime/preview-exec.ts:69` 原地写 `ensureSlot(shape).solid`）：改为创建新的成员/预览 `Shape` 对象并替换集合引用（`children[t.index]` 等），不修改已存在 `Shape` 的 BREP slot；加单测断言：被保留 `EntityRef` 引用的旧 Shape 在任何后续变换后 `brepOf(oldShape)` 与 ordinal 映射保持不变。

**Phase 2：演化采集与保留解析**

1. 新增 `topology/evolution/`：`types.ts`（`EvolutionEdge`/`KindEvolutionMap`/`ShapeLineage`/新 `ShapeEvolution`）、`capability.ts`（`EVOLUTION_CAPABILITY`/`hasEvolutionSupport`）、`capture.ts`（内部捕获栈 `recordRawHistory`、纯解码与 `byInput`/`generated` 计算、`Shape` 递归输入收集与 ordinal 对齐校验）、`lineage.ts`（WeakMap 读写 `lineageOfShape`/`recordLineage`）、`resolve.ts`（`resolveEntity`、`evolutionOf`）。
2. 拆改 `brep/face-evolution.ts` 与各 op 的 `*WithHistory` 调用路径（或 op 内直接调 `kernel.*WithHistory`）：保证原始 `BrepEvolutionData` + 有序 `trackedInputs` 投递到当前 op 捕获 frame，**不重复执行几何建模、不在捕获层 import `occt-kernel`**。`define-op.ts` 在 `finalize` 用捕获结果给所有输出 Shape（含数组/record 多输出）写 lineage：0 输入写全量 `generated`，有输入写每输入 `incoming` 边与解码 `kindMaps`（无 `evo` 投递则全 `unavailable`）。移除 `define-op.ts` 旧 `journal`/`propagateIdentityJournal`/`evolutionQueryPromise` 填充分支。
3. `EVOLUTION_CAPABILITY` 逐 `(op, kind, engine)` 实测填写：为 `face`/`edge` 每个标 `true` 的组合写正向几何核验测试（命中真实保留实体，非仅 ordinal 数值断言），每个 `false`/`unavailable` 组合写 `E_EVOLUTION_UNAVAILABLE` 测试；`vertex` 带输入边验证 `E_EVOLUTION_UNAVAILABLE`（0 输入 `generated.vertex` 全量正向测试）。显式验证不采用 `identityHashEvolution` 的 ordinal i→i 假设（如非等比 `scale` 在无权威对应时落 `unavailable` 或按真实映射）。
4. 实现 `resolveEntity`（严格按 2.4.2 第 1–8 步顺序）与 `cad.evolution`（重写 `api/evolution.ts`）、`cad.created`（`api/entity.ts` 或 `api/evolution.ts` 导出后注册到 `api-namespace.ts`）；把 op 槽位解析器从 Phase 1 骨架切到真实 `resolveEntity`（含 `allowCrossShapeEvolution` 开关）。
5. 数据流与增量执行验证：选择语句随输入 `Shape` 重算（含 DAG/statement cache 键含 Shape 身份验证）；statement cache 不把旧 `Shape` 的 `EntityRef` 复用给新 `Shape`；缓存复用同一 `Shape` 对象时直接路径命中；同名写回 `part0 = cad.fillet(part0, ...)` 后写回前保存的 `EntityRef` 在新 `part0` 上经演化命中。
6. 测试场景清单（全部落成可重复跑的 `*.test.ts`）：保留边/面跨单步与多步派生（圆角、倒角、布尔、壳、平移、旋转）命中正确当前实体并核验几何位置/法向；删除（`E_ENTITY_DELETED`）、分裂（`E_ENTITY_SPLIT`，如布尔切分保留面）、无历史/非 OCCT（`E_EVOLUTION_UNAVAILABLE`）分别命中对应码；无关 Shape 报 `E_ENTITY_FOREIGN_SHAPE`（不混为 `E_EVOLUTION_UNAVAILABLE`）；**无自身 lineage 的外部输入 Shape 作为后续 op 输入时可向后正常解析**（验证 2.5 节修正规则）；菱形汇合 `union(a, fillet(a,...))` 与 `union(a, a)` 报 `E_ENTITY_AMBIGUOUS_PATH`；`union(a,b)` 多输入不串源（a/b 同 ordinal 各自映射到不同来源面并分别几何核验）；`brepkit` 同快照直接解析通过、跨 Shape 报 `E_EVOLUTION_UNAVAILABLE`；I2 原地改写防护测试通过。

**Phase 3：删除旧拓扑体系并切换消费方**

1. 删除 `topology/journal/*`（含旧 `view-bridge.ts`、`overlay-journal.ts` 的 `topoKeyForOrdinal` 等）、`topology/naming` 中的旧身份/解析文件（见 2.1 删除清单）、`topology/evolution-query.ts`、`topology/evolution-types.ts`、`lang/origin-rules.ts` 与 origin 静态守卫、`origin-context.ts`（随 journal 删除）及 `runtime-state` 中纯拓扑 origin/journal 槽位；清理 `lang/metadata-extractor.ts`、`lang/parse-error.ts`、`direct-executor.ts`、`define-op.ts` 对 origin/journal 的 import 与分支。
2. 删除 `cad.topo`、`cad.faceBySelector`、`cad.faceRef`、`cad.edgeRef`、`cad.exportTopoKey`、`cad.importTopoKey`、`cad.history` 别名、`evolutionImages` 与旧 `api/evolution.ts` 类型导出、`api/topo.ts`、`api/face-ref.ts`、`api/edge-ref.ts`、`api/face-by-selector.ts`、`ExecutionResult.evolution`；更新 `api-namespace.ts`、`api/index.ts`、根 `src/index.ts`、`sdk.ts`、`symbol-table.ts` 及 `api/surface/arg-spec.ts` 中对应条目。重跑生成脚本：
   - `npx tsx packages/core/scripts/gen-api-dts.ts`
   - `npx tsx packages/core/scripts/gen-symbol-table.ts`
   - `npm run gen:surface`（若 `arg-spec.ts` 或 script-face 条目变动）
   - `npm run gen-ops-api-inventory`
   - `node scripts/api-surface-snapshot.mjs --write`（注意是 `.mjs`、位于根 `scripts/`）
   - 按 3.4 更新 `packages/core/package.json` 的 `exports`（增 `./topology/entity`、`./topology/evolution`，移除 `./topology/journal`，保留精简 `./topology/naming`、`./topology/naming/types`）后，运行 `node scripts/gen-type-tests.mjs --write` 并 `--check` 通过；更新 `test-d` 与 `*.test-d.ts` 正负向类型断言。
3. 改造命名行与宿主：`build-naming.ts`/`buildPartNaming` 去 `topoKey`、`ExecutionResult.naming` 类型更新（仅 `hint`）、精简 `topology/naming/types.ts` 与 `index.ts`；新建 `topology/view-bridge.ts` 按 2.6 实现基于显示行表反查索引的 `EntityRef ↔ ReferenceId` 映射与 snapshot token/occurrence/WeakRef 校验（LRU 缓存上限 4096 若启用）；`runtime.ts` 更新 `prepareViewBridge`/`resolvePickedReference`/`resolvePickToReference`/`resolvePickedFaceHit`/`handleViewBridgeRpc` 并删 `ExecutionResult.evolution` 与 `evolutionOf` 旧 import（`runtime.ts:110`）；`E_TOPO_FACE_MESH_MISMATCH` 改为带 `.code` 的 `faijsError`；同步更新 `runtime.ts` 错误提示表（`runtime.ts:800` 附近）。`DisplayCrosswalk` 与 `faceIndex1 = ordinal + 1` 边界保持并测试。
4. 清理所有内部消费方并 grep 销号：PMI（`api/pmi/types.ts`、`query.ts` 等）与装配约束（`api/assembly/types.ts` 等）的持久化引用改 `SelectorSpec`（2.5 节规则）；`sketchOnFace`、`fai_*`、`boolean`/`pattern`、草图附着、`upTo` 等；检查 `packages/core/bench` 中引用旧 API 的基准（若有）一并改写，确保不被默认测试集或 build 遗漏。所有 `cad.*` op JSDoc（含 `fillet.ts`/`chamfer.ts`/`shell.ts` 中 `TopoKey`/`FaceTopoRef`/`roleTable` 示例）改为新标准写法，保证 `verify-script-face-jsdoc` / `verify-export-jsdoc` 通过。
5. 测试迁移与防回潮：按 Phase 0 映射表删除或改写旧 `topology-journal/`（基线 29 文件）、`evolution-images-compose.test.ts` 等旧测试；新增静态守卫防回潮：源码/公开导出不得再出现 `TopoKey`、`TopoJournal`、`Role`（作为拓扑角色类型）、`ExportedTopoKey`、`originKey`、`exportTopoKey`/`importTopoKey`、`cad.topo`、`cad.faceBySelector`、`faceRef`/`edgeRef`、`E_TOPO_ORIGIN_*`、`E_TOPO_ROLE_*`、`E_SELECTOR_EMPTY`、`E_SELECTOR_MESH_UNSUPPORTED`（守卫白名单只放行 `docs/plans/` 设计与迁移说明、离线 `topology/migrate` 的 legacy 输入类型声明，守卫只扫 `src/` 公开/运行期源码）。`edgeN`/`faceN`/`vertexN` 因不再指向拓扑槽，JSDoc 同步清理。

**Phase 4：宿主、持久化、离线迁移与文档**

1. 范围明确：本仓 `packages/*`（core、viewer、freecad 转换器、tests 等）与仓库内测试全部切换；外部 `app_faicad` 适配不在本仓代码改动内，但本方案输出迁移契约与代码样例供其同步。`packages/tests`、`packages/viewer` 等按 Phase 0 清单适配。
2. 持久化：宿主/场景/PMI/装配持久化数据只保存 `SelectorSpec`（或 2.5 约定的 `{ selector: SelectorSpec }` 包装），读取时用 `cad.select` 在所属 part 当前 Shape 上重新求值；移除持久化 `ExportedTopoKey`/裸 `ordinal` 的路径；不实现 `RetentionSpec`，宿主不持久化 `EntityRef`/`Selection`/`EntityLocatorDTO`。
3. 离线迁移工具 `topology/migrate`：输入旧 `ExportedTopoKey`/旧引用 JSON 记录，按 3.6 节转换并输出 `{ migrated, needsReselect }` 报告；运行期 `cad`/`CadRuntime` 不 import 它；补齐转换与 `needsReselect` 分支单测。
4. 重写公开文档：`docs/topology.{md,zh.md,i18n.yaml}`、`docs/api-contract.{md,zh.md}` §11/§21 相关条目、`docs/ops-api-inventory.*`（由脚本生成）、错误手册、库开发指南拓扑章节；运行 `npm run doc-sync` 通过全部子检查（`check-ops-api-inventory`、`verify-script-face-jsdoc`、`verify-md-links`、`verify-md-wrap`、`verify-translation-pairing`、`verify-type-equiv`、`verify-mermaid`、`verify-export-jsdoc`、`doc-typecheck`、`verify-doc-refs`），改动的 `.i18n.yaml` 用 `npx tsx scripts/verify-translation-pairing.ts --write` 重录。
5. 破坏性变更说明：移除 `TopoKey`/`Role`/`TopoJournal`/`exportTopoKey`/`faceBySelector`/`faceRef`/`edgeRef`/`cad.history`/`evolutionImages` 等公开导出与 `ExecutionResult.evolution` 字段；op 拓扑槽位移除独立子 Shape/1 基数字序号入口；`shell.openFaces: []` 保留合法但其余槽位空集统一 `E_SELECTION_EMPTY`（取代 `E_FILLET_NO_EDGES`/`E_DRAFT_NO_FACES`）；`cad.evolution` 返回结构重定义；CadQuery 命名视图改为 faijs Z-up 当前态语义。commit message 写 `BREAKING CHANGE` 并列出迁移替换方式。

**Phase 5：验收与回归**

1. 新增/重写测试覆盖第 5 节验收清单。执行顺序：先运行新增测试文件与受影响测试目录（vitest 分批、单 worker），再运行受影响 package 的 `npm run test -w <pkg>` 与 `npm run typecheck`、受影响 lint 与 `npm run lint`、静态守卫与 `npm run doc-sync`；全部通过后按仓库流程运行统一 CI（`node scripts/ci.mjs --profile=...`），记录失败项并针对性重跑失败测试。
2. 性能：基准放 `packages/core/bench/topology-entity.bench.ts`（按仓库约定 `.bench.ts` 不进默认测试集，用 `npm run bench -w @faicad/faijs` 显式运行），覆盖：当前态 `cad.faces/edges/vertices` 选择耗时对比基线；演化捕获单步额外开销（确认每步只做一次 ordinal 解码/必要的 `isSame` 核验，不重跑建模 op）；保留解析 1/5/10/20 步链耗时；长链与大量 Shape 下 lineage 内存随 `WeakMap` key GC 释放（用 `WeakRef` + GC 或 Node `--expose-gc` 条件测试验证不建全局强引用缓存）。

## 5. 验收清单（硬判据）

1. **Z-up 当前态语义**：`box` 绕 X 轴旋转 90°（`cad.rotate(box, DEGREE(90), { axis: [1, 0, 0] })`）后，`cad.face(boxRotated, 'top')` 返回当前外法向朝 `+Z` 的平面面；`top/bottom/right/left/back/front` 方向向量严格等于 2.3.2 表（`top=+Z`、`front=-Y`、`right=+X` 等）；`top` 在面上要求平面+外法向预过滤（与 `>Z` 在倾斜截面上的差异有测试证明），在边/顶点上等价于对应轴最大簇；选择器源码路径不 import `lineage` 或 journal。
2. **选择器语法与错误**：优先级 `and < or < exc < not` 保持；`[1.5]` 抛 `E_SELECTOR_BAD_INPUT`；非空输入 `[10]` 越界抛 `E_SELECTOR_BAD_INPUT`；空候选上的 `>Z` 返回空集合而 `>Z or <Z`/`not >Z` 不抛 `EmptyNthError`；`''`/纯空白在多选 API 表示全部候选，在 op 槽位抛 `E_SELECTOR_BAD_INPUT`；未知 `%FOO`、非法语法抛 `E_SELECTOR_BAD_INPUT`；kind 非法抛 `E_SELECTOR_BAD_KIND`。
3. **空/多值与 Selection**：`cad.faces(shape, selector)` 0 匹配返回空 `Selection`（`count === 0`）；`cad.face/edge/vertex` 0 匹配抛 `E_SELECTION_EMPTY`、多匹配抛 `E_SELECTION_NOT_UNIQUE`；`first()` 空抛 `E_SELECTION_EMPTY`、多值取首不报错；`nth` 非整数/负数/越界抛 `E_SELECTION_OUT_OF_RANGE`；`unique()` 空抛 `E_SELECTION_EMPTY`、>1 抛 `E_SELECTION_NOT_UNIQUE`；`shape.faces('top').edges('|X')` 与 `cad.faces(shape,'top').edges('|X')` 等价且 items 的 `shape` 都是原 owner Shape、ordinal 去重升序；非 BREP 输入所有入口抛 `E_TOPO_MESH_UNSUPPORTED`（含 `shape.faces`）。
4. **`sharedEdge/sharedEdges`**：`cad.sharedEdge(cad.face(base,'front'), cad.face(base,'right'))` 返回两面公共棱边 `EntityRef`；box 尺寸改变重算后仍命中当前 front/right 公共棱；单面共享（同面）、0 公共边抛 `E_SELECTION_EMPTY`；>1 公共边抛 `E_SELECTION_NOT_UNIQUE`（构造多公共边面或测试替身）；跨快照抛 `E_ENTITY_FOREIGN_SHAPE`；非 face kind 抛 `E_ENTITY_KIND_MISMATCH`；非 `EntityRef` 结构抛 `E_SELECTION_BAD_INPUT`；`sharedEdges` 笛卡尔积 `a !== b` 语义与可空返回符合 2.3.4；全程不读 lineage。
5. **EntityRef 与演化保留**：同快照直接解析且不做 ordinal 演化重排；`part0` 的 `EntityRef` 用于后代 `part1` 按演化解析并几何核验；用于无关 Shape 抛 `E_ENTITY_FOREIGN_SHAPE`；伪造越界 `ordinal` 在跨 Shape 时也抛 `E_ENTITY_STALE`（而非 `E_EVOLUTION_UNAVAILABLE`）；`ref.kind` 与 `expectedKind` 不符抛 `E_ENTITY_KIND_MISMATCH`；删除/分裂/无历史分别抛 `E_ENTITY_DELETED`/`E_ENTITY_SPLIT`/`E_EVOLUTION_UNAVAILABLE`；无几何距离打分回退；多路径（菱形合并与同 Shape 平行输入边）抛 `E_ENTITY_AMBIGUOUS_PATH`；外部传入但无自身 lineage 的 Shape 作为后续 op 输入时可向后正常演化解析。
6. **多输入、新生与引擎边界**：`union(a,b)` 中 `a`/`b` 同 ordinal 不串源（分别核验几何归属）；`cad.created` 能取 `fillet` 新生面、0 输入 box 返回全部实体；`generated[kind]` 为 `null` 或无 lineage 时 `cad.created` 抛 `E_EVOLUTION_UNAVAILABLE`；`cad.evolution` 无记录返回 `op:null, incoming:[], generated` 全 `null`、有记录结构与 2.4.3 一致且不抛错；`vertex` 带输入跨 Shape 演化抛 `E_EVOLUTION_UNAVAILABLE`（v1 原生无顶点通道）；`brepkit` 同快照直接解析可用、跨 Shape 抛 `E_EVOLUTION_UNAVAILABLE`；OCCT 能力表每个 `(op,kind)` 的 true/false 项都有对应测试。
7. **快照不可变、重算与缓存**：被保留 `EntityRef` 引用的旧 Shape 在后续 `translate`/`rotate`/装配位姿变化后其 `brepOf` 句柄与 ordinal 子形状不发生变化（I2，覆盖 `direct-executor` 装配成员与 preview 路径）；参数修改后选择语句随新 Shape 重新求值；statement cache 不复用旧 Shape 的 EntityRef；同一缓存 Shape 对象命中直接路径；同名写回语义正确。
8. **槽位迁移与边界兼容**：`shell.openFaces: []` 仍生成全封闭薄壁（不抛 `E_SELECTION_EMPTY`）；`fillet` 槽位空边/纯接缝边抛 `E_SELECTION_EMPTY` 而 `cad.edges(cyl)` 仍能返回接缝边；`sketchOnFace.face`/`punchHole.face` 目标 Shape 为 `params.on`，`upTo` 面引用目标为 `baseFeature ?? 宿主实体` 且 `upTo: { plane: ... }`/数值长度正常工作；`EntityInput` 传 `number`、普通对象、拓扑槽传独立 Edge/Face Shape 抛 `E_SELECTION_BAD_INPUT`；`'all'` 只在 `allowAll` 槽位有效；PMI/装配持久化只存 `SelectorSpec`、跨零件引用不串演化。
9. **显示/宿主/RPC**：`ReferenceId ↔ EntityRef` 对当前显示行表全量行可往返（验证去掉 journal 后 `resolvePickedReference` 对所有行表 `ReferenceId` 仍非空返回，不出现旧播种机制空表问题）；stale/未绑定/非法 ordinal/多映射返回 `undefined`；跨 worker RPC 请求/响应只含纯 JSON DTO（`EntityLocatorDTO`），RPC 结构非法（含 `entity.kind` 非法、`ordinal` 非整数、未知 `op`）返回 `E_VIEW_BRIDGE_RPC_INVALID`，结构合法但查不到（含 `ordinal < 0`）返回 `{ ok: true, result: null }`；`E_TOPO_FACE_MESH_MISMATCH` 以 `.code` 抛出（覆盖原 `build-face-ids.ts` 越界场景）；`naming` 行仅 `hint` 且数组下标为 0 基 ordinal。
10. **清理与工程门禁**：源码/公开导出不再出现 3.5 节列出的旧概念/错误码/API（含 `cad.history`、`evolutionImages`、`ExecutionResult.evolution`）；防回潮静态守卫通过；`package.json` exports 与 `src/index.ts` 导出一致，`gen-type-tests.mjs --check`、`test-d` 负向断言、13 组 typecheck、`api-surface-snapshot --check`、符号表与 `api.d.ts` 检查通过；`docs/topology.*`、`api-contract`、`ops-api-inventory` 与实现一致，`npm run doc-sync` 全部通过；离线迁移工具产出 `SelectorSpec`/`needsReselect` 报告且运行期不 import；受影响测试全部通过且 stderr 无告警输出。

## 6. 风险与已定边界

1. **方向语义已定稿**：按 2.3.2 的 Z-up 表、`DIR_TOLERANCE`/`NTH_TOLERANCE` 与 `nthCluster` 最大簇（与簇首比较、容差 `1e-4`）定义，所有并列项随最大簇返回；单值入口对 >1 项抛 `E_SELECTION_NOT_UNIQUE`。`not top` 会包含侧面等非顶平面属于集合补集的正常语义，文档与测试明确固定。
2. **OCCT 演化覆盖与通道边界**：OCCT `*WithHistory` 只提供面与边的 `*Indexed` 历史通道（`BrepEvolutionData` 无顶点 modified/generated/deleted 字段，也无通用按句柄查询历史接口），因此 v1 带输入边的 `vertex` 演化固定 `unavailable`；`face`/`edge` 各 op 覆盖以 `EVOLUTION_CAPABILITY` 实测表为准，缺通道组合落 `unavailable` 并抛 `E_EVOLUTION_UNAVAILABLE`，不按 ordinal 猜、不用几何位置猜。原生 `generated` 字段不并入旧实体后继映射，避免伪分裂。
3. **非 OCCT 引擎**：`brepkit`/`smlib` 的带输入 `EVOLUTION_CAPABILITY` 全 `false`（brepkit 虽有 fuse/cut/fillet 部分原生历史，v1 为统一严格口径不启用；smlib 的 hash 集合差近似不满足无猜测口径）；同快照当前态选择/直接 `EntityRef` 正常，任何带输入边的跨 Shape 演化解析报 `E_EVOLUTION_UNAVAILABLE`。这是明确接受的行为边界，测试覆盖。
4. **菱形/多路径解析取舍**：同一 `from` 沿多条不同派生路径到达同一 `targetShape`（如把 `part0` 与其自身修改版做 `union`）v1 一律报 `E_ENTITY_AMBIGUOUS_PATH` 而不做“多路径结果一致则合并”的启发式，保持规则简单确定；需要合并结果的用户在目标 Shape 上重选。
5. **性能与内存**：捕获在 op 收尾一次解码 `*Indexed` 数据并做必要的 `isSame` 核验，缓存有序 `getSubShapes` 结果避免同一 `byInput` 构建期间反复分配内核句柄；lineage 挂在 WeakMap（key 为输出 Shape）并随 Shape GC，不在模块级建 `Map<Shape, ...>` 强引用；解析路径缓存按需 WeakMap 双层索引，不引入跨 Shape 全局强引用。
6. **破坏性变更**：移除 `TopoKey`/`Role`/`TopoJournal`/`exportTopoKey`/`faceBySelector`/`faceRef`/`edgeRef`/`cad.history`/`evolutionImages`/`ExecutionResult.evolution` 等公开导出；op 拓扑槽位移除独立子 Shape/1 基序号入口；部分槽位空集错误码收敛到 `E_SELECTION_EMPTY`；`cad.evolution` 返回结构改为非 JSON 的 lineage 诊断；CadQuery 命名视图语义改为 faijs Z-up 当前世界坐标。需在 commit 与迁移说明中明示。
7. **明确不做（Out of Scope）**：`RetentionSpec`（跨执行的中间特征精确实体持久化）、mesh 拓扑身份、改变 CadQuery 其余运算符/几何谓词语法、非 BREP 引擎的演化历史、带输入 `vertex` 原生历史通道扩展（需改 occt-wasm 原生桥时另行立项）、外部 `app_faicad` 仓库代码同步（仅输出契约与生成代码样例供其适配）。
