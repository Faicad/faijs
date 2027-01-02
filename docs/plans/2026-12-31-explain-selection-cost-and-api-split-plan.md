# explainSelection 成本治理与「诊断 / 测量」职责分离方案（可执行版）

日期：2026-12-31
状态：待评审（尚未实施）
适用源码：faijs 0.57.1（文中行号仅用于定位，实施时以符号名为准）

## 0. 阅读约定

- 本文档是**实施唯一事实源**：代码块中的类型、函数签名、字段名、错误码、阈值全部是契约，不是示意；实现者不得自行改名或改默认值。
- 「必须 / 禁止 / 停止」是硬约束；「建议 / 可选」才允许裁量。
- 每个任务（T*.*）都给出**文件、动作、完成判据（DoD）**；没有 DoD 的任务视为未完成。
- 一次性切换，不设过渡期、不设 runtime warning 窗口、不做两阶段灰度（依据见 §2.3）。默认路径的提速随 P1 立即生效；`summarize:true` 的二次成本在 P2 修复——它是显式开启路径，允许在 P1↔P2 之间短暂仍慢，但不得把 P1 单独发版（发版必须 P1–P4 一并完成）。

## 1. 背景与证据

### 1.1 现象（sand3d 侧实测）

- sand3d 库从 faijs 0.57 拓扑 API 迁移时，最初用 `cadExplainSelection(sel).selected` 作为 `faceInfos`/`edgeInfos` 的逐实体数据来源（枚举走 `sel.items({kernel:'occt'})` + `faceDetails/edgeDetails`）。
- 一个 **1154 面** 的 station loft：`items()` + `details()` 合计约 **484 ms**；而 `cadExplainSelection(sel)` **超过 70 s 不返回**。
- 后果：`faijs-sand3d/src/solids/loft-station.test.ts` 的 mouse-toy 用例累计 **808 s**，触发 vitest 超时。
- sand3d 的临时规避：改用 `cadSelectionHandles(sel)`（一次 `getSubShapes` + 按 ordinal 取下标）+ 内核直测（`surfaceCenterOfMass` / `curveParameters`+`curvePointAtParam`+`curveTangent` / `surfaceNormal`），该用例降到 **8.6 s**，数值与 summary 逐项等价。

### 1.2 根因

`explainSelectionObject`（`packages/core/src/api/selection.ts:292-313`）在返回诊断时 eager 地为每个选中实体调用 `summarizeEntity`：

```ts
const handles = selectionRefsOf(sel).map((r) => ownerKindHandles[r.ordinal])
const selected = handles.map((h) => summarizeEntity(kind, h, ownerHandle))
```

`summarizeEntity`（同文件 `:67-79`）对每个面调用 `faceGeom(handle).direction(owner)`，即 `orientedFaceNormal`（`packages/core/src/api/cadquery-selectors/entity.ts:158-178`）：除 `uvBounds`、`surfaceNormal`、`getBoundingBox`、`pointOnSurface` 外，还会做一次 **`containsPoint(owner, probe, 1e-9)`** 内外探测来决定法向是否翻转。该包含判定与 owner 复杂度同阶，于是：

- F 个面 × 每次 O(owner) 的包含探测 ≈ **O(F²)**；
- 每实体固定支付 `hashCode`、`surfaceType`/`curveType` 等非必需字段；
- 「过程诊断（trace）」与「逐实体几何测量（summary）」绑死在一个接口里，调用方无法只要其一。

### 1.3 误导性引导

`packages/core/src/topology/selection/selector-kernel.ts:179` 的位置访问报错提示当前为：

> 跨核可移植代码请用唯一选择器 + .unique()、.count 或 .explain()；确需按位置取值时显式传 { kernel: 'occt' }。

它把 `.explain()` 当作「查看选择结果」的推荐替代路径，容易诱导调用方顺手取 `selected` 当几何数据源——这正是 sand3d 最初踩坑的路径。提示必须修正（见 T3.2，含逐字文案）。

### 1.4 语义与包内消费面核查

- `Selection` = owner Shape 快照 + kind + 0 基 ordinal 集合（升序去重）+ 步骤记录；运行期临时值，不是 Shape、不可持久化。
- `explain()` / `cad.explainSelection(sel)` / `cad.explainSelector(shape, kind, sel)` 输出 `SelectorExplanation`：
  - `steps`/`trace`：每步选择器表达式、候选数/命中数、原子与聚类明细（`ExprTrace`）；
  - `selected`：每实体 `{ kind, hash, center, direction, geomType? }`。口径：face `direction` 是 uv 中心处的**朝外**法向；edge `center`/`direction` 是**参数中点**的点与切向；`hash` 仅本次运行内区分实体，非可重放身份。
- 对 `dist` 全量 grep：**包内没有任何消费者**（仅定义、导出、类型与一处报错文案引用）。它是纯公开诊断 API。
- 独立 trace 路径：`cadquery-selectors/resolve.ts` 的 `explainStepSelection` / `evaluateHandlesTrace` 服务于选择器谓词，不走 `Selection.explain`，不在本方案范围。

### 1.5 宿主仓使用核查（faijs-step / faijs-freecad）

对两个兄弟仓全量 grep `explainSelection|explainSelector|\.explain\(|SelectedEntitySummary`：

- **faijs-step**：仅把这两个名字当作「当前态拓扑 API 必须存在」的门禁条目——`scripts/faijs_topology_compat.mjs` 的 `TOPOLOGY_REQUIRED_API`、`scripts/faijs_dist.mjs` 的 dist 特征串、`scripts/test_step2faijs_session_unit.mjs` / `test_faijs_topology_compat.mjs` 的存在性检查数组，以及技能文档/升级报告清单。**没有任何运行期调用，也不消费 `.selected`**；其 0.57 升级计划明确生成代码中 `explainSelector` 等 0 命中。
- **faijs-freecad**：仅在 `docs/plans/2026-12-31-faijs-topology-api-refactor-plan.md` 中计划把 `explainSelector`/`explainSelection` 加入转换器白名单 `NON_MODELING_CALLEES`（归类为查询/非建模 callee）；当前 `src/to-fcstd/plan.ts` 名单仍是旧条目（含 `faceBySelector`/`history`），**同样没有调用与摘要消费**。
- 结论：两个已知宿主对 `explain` 的耦合只有「API 存在性」与「callee 归类」，**没有几何摘要消费者**。默认行为一次性切换对它们无破坏，只要 API 名继续存在。

## 2. 目标与非目标

### 2.1 目标

1. `explain()` 默认是**轻量诊断**：只返回 trace + ordinal/EntityRef 级别信息，不再 eager 测量几何。
2. 需要几何摘要时显式开启（`summarize: true`），且成本可控（去掉逐实体包含探测、按需计算字段）。
3. 摘要行**可定位**：带上 `ordinal`（位置访问本已要求 `{kernel:'occt'}`，语义一致）。
4. 提供正式的「按选择取几何」入口 `cad.selectionGeometry(sel)`，把测量职责从 `explain` 剥离。
5. 修正报错提示与文档；补大形状基准回归，避免二次成本再上线。

### 2.2 非目标

- 不改变选择语义、ordinal 枚举口径、`Selection` 的链式收窄行为。
- 不删除 `explain`/`explainSelection`/`explainSelector`（名字与存在性契约保留，宿主门禁不受影响）；只调整默认行为与返回结构。
- 不改 `resolve.ts` 的选择器 trace 路径；不改 `Selection` 的构造与步骤记录结构。
- 不扩展 `faceDetails(shape, opts)` 接受 Selection（边界不干净，见 §3.4 备选说明）。

### 2.3 变更性质：一次性切换

默认 `summarize:false`、`selected` 改为可选。依据：包内零消费者（§1.4）、两个已知宿主零摘要消费（§1.5），破坏面仅剩未知第三方。以发版说明 + before/after 迁移示例控制风险，不设窗口期。

## 3. 契约（实施唯一事实源）

### 3.1 ExplainOptions 与全部签名

新增到 `packages/core/src/api/selection.ts`：

```ts
export type ExplainField = 'hash' | 'center' | 'direction' | 'geomType'

export interface ExplainOptions {
  /** 是否附带选中实体的几何摘要；默认 false（轻量诊断）。 */
  summarize?: boolean
  /** 仅在 summarize: true 时生效；缺省 = 全部四个字段。 */
  fields?: readonly ExplainField[]
}
```

全部对外签名（**参数次序固定，不得合并选项对象**）：

```ts
// Selection 方法
explain(options?: ExplainOptions): SelectorExplanation

// packages/core/src/api/selection-shape.ts
explainSelection(selection: Selection, options?: ExplainOptions): SelectorExplanation

// packages/core/src/api/selection.ts
explainSelectionObject(sel: Selection, options?: ExplainOptions): SelectorExplanation
explainOwnerSelection(
  shape: Shape,
  kind: EntityKind,
  selector: string,
  options?: SelectorKernelOptions,
  explainOptions?: ExplainOptions,
): SelectorExplanation

// packages/core/src/api/explain-selector.ts
explainSelector(
  of: Shape,
  kind: EntityKind,
  selector: string,
  options?: SelectorKernelOptions,   // 第 4 参仍是内核声明，含义不变
  explainOptions?: ExplainOptions,  // 新增第 5 参
): SelectorExplanation
```

注意：`explainSelector` 的第 4 参是既有的 `SelectorKernelOptions`，**不能**把 `ExplainOptions` 塞进第 4 参或改变其含义；需要同时声明内核与摘要的调用形如
`cad.explainSelector(part, 'face', '%BEZIER', { kernel: 'occt' }, { summarize: true })`。

### 3.2 返回结构与缺省语义

```ts
export interface SelectedEntitySummary {
  kind: EntityKind
  /** owner 0 基 ordinal（与 selectionHandles 的位置语义一致）。 */
  ordinal: number
  /** 内核 hash（仅本次运行内用于区分实体，非可重放身份）。 */
  hash: number
  /** face=曲面质心；edge=参数中点；vertex=顶点坐标。 */
  center: P3
  /** face=uv 中心处朝外单位法向；edge=参数中点切向；vertex=null。 */
  direction: P3 | null
  /** 内核几何类型（PLANE/CYLINDER/LINE/CIRCLE…）；顶点无此键。 */
  geomType?: string
}

export interface SelectorExplanation extends SelectionStepExplanation {
  steps: SelectionStepExplanation[]
  /** 本次响应是否携带几何摘要。 */
  summarized: boolean
  /**
   * 几何摘要行，按 owner ordinal 升序，长度恒等于 count。
   * summarize:false 时**整个键不存在**（不是空数组冒充「没选中」）。
   */
  selected?: SelectedEntitySummary[]
}
```

精确语义表：

| 调用 | `summarized` | `selected` | 说明 |
|---|---|---|---|
| `explain()` / 未传参 | `false` | **键不存在**（`'selected' in expl === false`，读取得 `undefined`） | 只做 owner 校验 + trace，不触碰内核几何枚举 |
| `explain({summarize:true})` | `true` | 数组，长度 = `count`；空选择为 `[]` | 走 `selectionHandles` + 逐实体投影；空选择短路，不调用 `subHandlesOf` |
| `explain({summarize:true, fields:[...]})` | `true` | 仅含被请求字段的行 | 见 §3.3 |

其余字段（`kind`、`selector`、`candidateCount`、`selectedCount`、`trace`、`steps`）在两种模式下完全不变。

### 3.3 fields 投影规则（summarize:true 时）

| 字段 | 触发的内核调用 | 输出键行为 |
|---|---|---|
| `hash` | `hashCode(handle, 1e9)` | 始终写出 |
| `center` | face=`surfaceCenterOfMass`；edge=`curveParameters`→中点→`curvePointAtParam`；vertex=`vertexPosition` | 始终写出 |
| `direction` | face=`orientedFaceNormal`（新实现，§4.3）；edge=中点 `curveTangent`；vertex 无 | 写出，顶点值为 `null` |
| `geomType` | face=`surfaceType`→LUT；edge=`curveType`→LUT | 有值才写出；顶点始终省略 |

规则：

- `fields` 缺省 = 四个字段全要（与改动前的全量摘要等价）。
- 未被请求的字段**不触发任何内核调用**，且输出行中**不写该键**（不是写 `undefined`）。
- 同一实体内共享计算只算一次（例如 edge 的 `curveParameters` 同时服务 `center` 与 `direction`）；缓存仅限单次 explain/`selectionGeometry` 调用内，禁止跨调用全局缓存。

### 3.4 正式测量入口：`cad.selectionGeometry(sel)`

新增独立模块 `packages/core/src/api/selection-geometry.ts`（不与 `selection.ts` 混放；后者只保留类型与 explain 核心）。

```ts
export type SelectionGeometryField =
  'hash' | 'center' | 'direction' | 'geomType' | 'area' | 'length'

export interface SelectionGeometryOptions {
  /** 缺省 = ['center', 'direction']；其余字段按需开启。 */
  fields?: readonly SelectionGeometryField[]
}

export interface SelectionGeometryItem {
  kind: EntityKind
  /** owner 0 基 ordinal；返回数组按 ordinal 升序去重。 */
  ordinal: number
  hash?: number
  center?: P3
  direction?: P3 | null
  geomType?: string
  /** kind='face' 时来自 faceDetails 的 area。 */
  area?: number
  /** kind='edge' 时的长度；解析优先，样条/椭圆走内核 getLength。 */
  length?: number
}

export function selectionGeometry(
  sel: Selection | readonly EntityRef[],
  options?: SelectionGeometryOptions,
): SelectionGeometryItem[]
```

算法契约：

1. 输入归一：`Selection` 经既有内部访问器 `selectionRefsOf(sel)` 取升序去重的 `readonly EntityRef[]`（禁止在模块外重复实现私有字段读取）；`readonly EntityRef[]` 输入要求所有 ref 的 `shape` 为同一对象、`kind` 相同，校验后同样升序去重；空数组返回 `[]`；非法输入抛 `E_SELECTION_BAD_INPUT`。
2. owner 校验：`requireBrepOwner(shape, 'selectionGeometry')`；mesh 形状抛既有 `E_TOPO_MESH_UNSUPPORTED`。
3. 句柄与明细对齐：一次 `subHandlesOf(shape, kind)` 建全量句柄表，按 ordinal 取下标（与 `selectionHandles` 同策略）；若 `faceDetails`/`edgeDetails` 被用于 `area`/`length`/`geomType`/法向回退，必须断言行序与 ordinal 对齐（`details[i].index === i`），断言失败视为实现 bug，立即抛错而不是错位取值。
4. `center`/`direction` 用**句柄直测**（与 sand3d `faceInfos`/`edgeInfos` 同口径）：face 中心 `surfaceCenterOfMass`、方向 `orientedFaceNormal`；edge 中心/切向取参数中点。禁止用采样点重拟合。
5. `area` 取 `faceDetails` 行的 `area`；`length` 优先解析式（line = |p2−p1|；circle = radius·|b−a|，参数为弧度），否则内核 `getLength(handle)`。
6. 返回的 `center`/`direction` 数值必须与 `explain({summarize:true})` 的 `selected` 逐项一致（共用同一投影实现，验收时逐项比对，容差 0，允许 ±0）。
7. 默认字段仅 `center`/`direction`：`hash`/`geomType`/`area`/`length` 都是 opt-in，避免默认路径多付 wasm 调用。

备选（不采用）：扩展 `faceDetails(shape, opts)` 增加 `selection` 选项。它会让 measure-query 依赖 `Selection`，边界不如独立函数干净，**禁止**在本方案中实现。

### 3.5 错误码（不新增码）

| 场景 | 错误码 | 消息要点 |
|---|---|---|
| `options` 非对象 / `summarize` 非布尔 / `fields` 含未知字段 | `E_SELECTOR_BAD_INPUT` | `explain options: ...` |
| `selectionGeometry` 收到非 Selection / 非 EntityRef[] / refs 的 shape 或 kind 不一致 | `E_SELECTION_BAD_INPUT` | `selectionGeometry: ...` |
| 位置访问 ordinal 越界（句柄表缺失） | `E_ENTITY_STALE` | 沿用既有文案 |
| mesh 形状 | `E_TOPO_MESH_UNSUPPORTED` | 由 `requireBrepOwner` 抛出，沿用既有文案 |

## 4. 算法改造

### 4.1 explainSelectionObject（默认路径零几何枚举）

```ts
export function explainSelectionObject(sel: Selection, options?: ExplainOptions): SelectorExplanation {
  const opts = assertExplainOptions(options)
  const steps = sel._steps.map((s) => ({ ...s }))
  const last = steps[steps.length - 1]
  const base = {
    kind: last?.kind ?? sel.kind,
    selector: last?.selector ?? '',
    candidateCount: last?.candidateCount ?? sel.count,
    selectedCount: sel.count,
    trace: last?.trace ?? null,
    steps,
  }
  requireBrepOwner(sel.shape, 'explain')
  if (!opts.summarize) return { ...base, summarized: false }   // 不带 selected 键
  if (sel.count === 0) return { ...base, summarized: true, selected: [] }
  const handles = selectionHandles(sel)                        // 一次 getSubShapes + 下标映射
  return {
    ...base,
    summarized: true,
    selected: handles.map((h, i) => summarizeEntity(sel.kind, h, sel.shape, opts.fields, selectionRefsOf(sel)[i]!.ordinal)),
  }
}
```

要点：默认分支**禁止**调用 `subHandlesOf`；`summarize:true` 才允许枚举句柄。`requireBrepOwner` 两种模式都执行（保持 mesh 主动报错语义）。

### 4.2 summarizeEntity 惰性投影

把现有 `summarizeEntity` 重构为「单实体投影上下文 + 按请求字段取值」，示意：

```ts
function projectedEntity(kind: EntityKind, handle: BrepHandle, owner: BrepHandle) {
  // 每个惰性字段闭包内部 memo；只计算被读到的字段
  // center：face surfaceCenterOfMass / edge curveParameters→mid→curvePointAtParam / vertex vertexPosition
  // direction：face orientedFaceNormal(k, face, owner)（新实现）/ edge curveTangent(mid) / vertex null
  // hash：k.hashCode(handle, 1e9)
  // geomType：faceGeomType(k.surfaceType(face)) / edgeGeomType(k.curveType(edge)) / vertex undefined
  return { kind, center: memo(...), direction: memo(...), hash: memo(...), geomType: memo(...) }
}

function summarizeEntity(kind, handle, owner, fields, ordinal): SelectedEntitySummary {
  const ctx = projectedEntity(kind, handle, owner)
  const want = new Set(fields ?? ALL_EXPLAIN_FIELDS)
  const out: Partial<SelectedEntitySummary> = { kind, ordinal }
  if (want.has('hash')) out.hash = ctx.hash()
  if (want.has('center')) out.center = ctx.center()
  if (want.has('direction')) out.direction = ctx.direction()
  const t = want.has('geomType') ? ctx.geomType() : undefined
  if (t !== undefined) out.geomType = t
  return out as SelectedEntitySummary
}
```

`selectionGeometry` 复用同一 `projectedEntity`，保证数值同源。

### 4.3 orientedFaceNormal：先证明，后替换

新实现（探测删除，`_owner` 仅为兼容既有导出调用而保留、内部不读）：

```ts
export function orientedFaceNormal(
  k: BrepEngineApi,
  face: BrepHandle,
  _owner?: BrepHandle,   // 兼容保留；新实现不使用
): P3 {
  const uv = k.uvBounds(face)
  return v(k.surfaceNormal(face, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2))
}
```

`EntityGeom.direction(owner)` 的签名保持不变（选择器谓词 `predicates.ts:109`、装配 `assembly/entities.ts:140`、PMI `view/pmi-layer.ts:478` 等调用点不动），只是内部不再做包含探测。

**P0 等价门槛（硬性，未通过则禁止进入 P2）**：

- 测试文件：`packages/core/test/api/oriented-normal-parity.test.ts`（永久回归）。
- 参照实现：在测试内保留**改动前的旧公式副本**（含 `containsPoint` 探针），对同一 face 计算参照法向。
- 夹具（occt 全量；smlib 至少前 4 个可构造夹具，构造失败的夹具记录 skip 原因，不允许静默丢弃）：
  1. box（平面 + 棱边）；
  2. cylinder（平面 cap + 圆柱面）；
  3. hollow box = `cad.shell`（内表面，验证「朝外」在空腔面上仍正确）；
  4. box − cylinder 通孔（内圆柱面）；
  5. 两 box 并集（布尔后表面）；
  6. `reverseSurfaceU`/反向朝向面可得时的反向面 fixture（不可构造则记录）。
- 判据：对每个夹具的每个面，新法向与参照法向**逐分量绝对差 ≤ 1e-9**，等价于单位向量点积 ≥ 1 − 1e-9。**不允许整体反号**（反号即语义破坏，测试必须失败）。
- 失败处置：**停止** P2 的删除动作；要么补齐夹具找到引擎差异根因，要么回退本方案中 `orientedFaceNormal` 的改动（保留探测），仅交付契约切换与 `selectionGeometry`。不允许带病删除探测、不允许「多数一致就放行」。
- 谓词回归：改动后必须原样跑通既有双引擎选择器矩阵（`selectors-smlib` 系列与 `selector-kernel-compat-matrix`），确保 `>Z`/`|X`/`#Y` 等行为不变。

### 4.4 明确不做的优化

- 不做跨调用全局缓存（Shape 句柄生命周期复杂，易悬垂）。
- 不为「批量法向/批量 uvBounds」引入新的内核批处理 API（当前 L1 无此契约；收益不在瓶颈上）。
- 不放宽/调整任何选择器谓词 tolerance 与 `NTH_TOLERANCE`。
- 不改 `faceDetails.normal` 的既有口径（它只是 `selectionGeometry` 的对照来源之一）。

## 5. 任务分解

### P0 验证与基准（先于任何行为变更）

**T0.1 法向等价矩阵（阻断性）**
- 文件：新增 `packages/core/test/api/oriented-normal-parity.test.ts`。
- 动作：按 §4.3 实现夹具矩阵与旧公式参照；两个引擎各跑一遍。
- DoD：全部可构造夹具通过；skip 项有显式记录；测试接入常规 vitest。未通过则后续任务全部暂停。

**T0.2 perf 基准骨架（先记录，不 gate）**
- 文件：新增 `packages/core/test/api/selection-perf.test.ts`（`@vitest-environment node`，`testTimeout: 120000`）。
- 动作：用 `cad.beginSketch('XY').polygon(1000, 50).build()` + `cad.extrude(sk, 2)` 构造 ≥1000 面的形状（断言 `cad.faceCount(shape) >= 1000`；若某引擎不支持该构造，回退用 `cad.profile` + `cad.segLine` 构造千边折线拉伸，并在注释记录）；另取一个 6 面 box 作对照；每项计时取 5 次中位数；原始耗时写入 `packages/core/test/api/selection-perf.baseline.json`。
- DoD：测试能产出三组耗时与面数记录；**此刻不加阈值断言**（当前 eager 实现必然超标）。

### P1 契约一次性切换

**T1.1 类型与签名**
- 文件：`packages/core/src/api/selection.ts`、`selection-shape.ts`、`explain-selector.ts`。
- 动作：落地 §3.1–§3.3 的类型、五个签名、`assertExplainOptions`、默认分支不带 `selected` 键；更新 `Selection.explain` 与 `explainSelector` 的 JSDoc（默认不含几何摘要）。
- DoD：typecheck 通过；`explain()` 返回不含 `selected` 键；`summarize:true` 仍返回全字段。

**T1.2 导出与脚本面可见性**
- 文件：`packages/core/src/api/index.ts`（导出 `ExplainOptions`、`ExplainField`）、`api-namespace.ts` 暂不动（`selectionGeometry` 在 T3 加入）。
- 动作：导出类型；运行 `npx tsx packages/core/scripts/gen-symbol-table.ts` 前先完成 T1.1（本任务不加新函数，符号表内容不变，仅需确认无漂移）。
- DoD：`npm run check-ops-api-inventory --check` 与符号表检查无漂移。

**T1.3 文档与提示占位**
- 文件：`docs/topology.md`、`docs/topology.zh.md`。
- 动作：更新 `explain()` 描述（§7 表格行的「all steps and selected entity summaries」改为新语义）、`cad.explainSelector/explainSelection` 两行、新增 `selectionGeometry` 段落（可先写契约，T3 后复核）。
- DoD：`npm run verify-md-links` / `verify-translation-pairing` 通过。

### P2 成本修复

**T2.1 summarizeEntity 惰性化**
- 文件：`selection.ts`。
- 动作：按 §4.2 重构；`fields` 子集不触发对应内核调用。
- DoD：新增单测覆盖 `fields:['center']` 时输出无 `hash`/`geomType`/`direction` 键（用对象键断言，而非 mock）。

**T2.2 orientedFaceNormal 替换**
- 文件：`packages/core/src/api/cadquery-selectors/entity.ts`。
- 动作：仅在 T0.1 通过后置换为 §4.3 新实现；更新函数头注释（删掉 containsPoint 说明）。
- DoD：T0.1 矩阵转绿；既有选择器双引擎套件全绿。

### P3 测量入口与提示

**T3.1 selectionGeometry 落地**
- 文件：新增 `packages/core/src/api/selection-geometry.ts`；改 `api/index.ts`（导出函数与类型）、`api-namespace.ts`（import + 字面量条目，放在 `explainSelection` 之后，禁止 spread）。
- 动作：按 §3.4 实现；JSDoc 带 `@group 查询`、`@inputs 1`、`@async false`、`@qual ok`、`@name selectionGeometry`、`@returns`、`@param sel`、`@example`（与 `explainSelector` 同规格）。
- 动作：运行 `npx tsx packages/core/scripts/gen-symbol-table.ts` 与 `npm run gen-ops-api-inventory`；提交重新生成的 `symbol-table.generated.ts`、`api-manifest.json`、inventory 文档。
- DoD：脚本内 `cad.selectionGeometry(sel)` 通过 check()；`check-api-coverage` 对新导出不报未分类缺口（由 T4.1 的新测试覆盖）。

**T3.2 报错提示逐字替换**
- 文件：`packages/core/src/topology/selection/selector-kernel.ts:179`。
- 新文案（逐字）：
  > 跨核可移植代码请用唯一选择器 + .unique()、.count，或用 .explain() 查看选择过程（默认不含几何摘要）；需要按选择取几何请用 cad.selectionGeometry(sel)；确需按位置取值时显式传 { kernel: 'occt' }。
- DoD：既有断言提示文案的测试同步更新且全绿。

### P4 验收收口

**T4.1 新增测试**
- `packages/core/test/api/selection-explain-options.test.ts`：默认 `summarized:false` 且 `'selected' in expl === false`；`summarize:true` 与旧实现逐项相等（小形状，分量容差 1e-9，不允许反向；`ordinal` 与 `items({kernel:'occt'})` 顺序一致）；`fields` 子集键控；空选择 `[]`；非法 options 报 `E_SELECTOR_BAD_INPUT`；vertex 行 `direction:null` 且无 `geomType`。
- `packages/core/test/api/selection-geometry.test.ts`：`center/direction` 与 `explain({summarize:true})` 逐项相等；`area` 与 `faceDetails` 一致；`EntityRef[]` 输入与 Selection 输入等价；错误码用例。
- 复用 T0.2 的 perf 测试：此时开启阈值断言（§7）。

**T4.2 全量验证命令**
- `npm run typecheck`、`npm run lint`、`npm run build`。
- 受影响 vitest  suites（逐一跑，勿跑无关套件）：`test/api/selection.test.ts`、`test/api/oriented-normal-parity.test.ts`、`test/api/selection-explain-options.test.ts`、`test/api/selection-geometry.test.ts`、`test/api/selection-perf.test.ts`、`test/topology-entity/current-state-selection.test.ts`、`test/topology/selection/selector-kernel-compat-matrix.test.ts`、`test/api/cadquery-selectors/**`、`test/parity-engines/query-parity.test.ts`、`test-d/selector-kernel.test-d.ts`。
- `npm run check-api-coverage`、`npm run doc-sync`。
- DoD：全部通过；stderr 无新增告警；CI 看门狗内不超时。

## 6. 受影响测试迁移清单（逐文件）

1. `packages/core/test/api/selection.test.ts`
   - 现状只断言 `selectedCount`/`steps`，**不需改**；在其 `explain collects all steps...` 用例补一条默认 `'selected' in expl === false`。
2. `packages/core/test/topology-entity/current-state-selection.test.ts:208`
   - `expect(expl.selected).toEqual([])` → `expect(expl.summarized).toBe(false); expect(expl.selected).toBeUndefined()`；另起一行断言 `explainSelector(box,'face','%CYLINDER', undefined, { summarize:true }).selected` 为 `[]`。
3. `packages/core/test/topology/selection/selector-kernel-compat-matrix.test.ts:345-347, 788-789`
   - `explainSelector(box,'face','>Z')` → 追加第 5 参 `{ summarize: true }`；`explainSelection(topSel)` / `explainSelection(sel)` → 第 2 参 `{ summarize: true }`；`topSel.explain()` / `sel.explain()` → `explain({ summarize: true })`。
4. `packages/core/test/parity-engines/query-parity.test.ts`
   - `explainSelection` 用例脚本：`cad.explainSelection(es)` → `cad.explainSelection(es, { summarize: true })`；`normalizeExplain` 增加 `expect(stripped.summarized).toBe(true)`。
   - `explainSelector` 用例脚本：改为先建链再解释——`let s = cad.faces(a, '>Z')\nlet v = s.explain({ summarize: true })`（保持两引擎同构，避免依赖位置参数占位写法）。
   - `oo.selected[0].geomType` 断言随脚本改动保留可用。
5. `packages/core/test-d/selector-kernel.test-d.ts:36`
   - `expectTypeOf(explainSelector(shape,'face','%PLANE',{kernel:'occt'})).toHaveProperty('selected')` → 改为对第 5 参 `{summarize:true}` 的调用断言 `.selected` 类型为 `SelectedEntitySummary[] | undefined`。
6. 历史计划文档（如 `docs/plans/2026-12-19-library-019-020-...`）**不改**——它们是历史记录；只改现行文档（topology.md/zh、inventory 生成物）。

## 7. 验收标准

| 项 | 标准 |
|---|---|
| 小形状语义 | `summarize:true` 的 `center/direction/hash/geomType` 与旧实现逐项相等（分量容差 1e-9；**不允许整体反向**，点积 ≥ 1−1e-9）；`ordinal` 与 `items()` 顺序一致 |
| 缺省契约 | 无参 `explain()` 返回不含 `selected` 键、`summarized:false`；宿主门禁（faijs-step `TOPOLOGY_REQUIRED_API`、faijs-freecad 白名单归类）不受影响 |
| 双引擎 | occt/smlib 上选择行为、`direction`、`geomType` 与改动前一致（T0.1 + 既有 selectors 双引擎套件） |
| 默认成本 | 1000+ 面形状：`explain()` 默认 ≤ **500 ms**（默认路径不做几何枚举，面数增加不应显著放大耗时；记录原始值即可） |
| 摘要成本 | `explain({summarize:true})` ≤ **30 s**（旧实现 1154 面 >70 s）；且 `t_sum(1000面)/t_sum(6面box) ≤ 500`（线性预期约 170；二次方约 2.8e4），各取 5 次中位数 |
| 测量入口成本 | `selectionGeometry(sel)`（默认字段）≤ **10 s**；同样满足 `≤ 500` 的 1000面/6面比值；返回值与 `summarize:true` 摘要逐项一致（容差 0） |
| 数值对照 | 与 sand3d `faijs-sand3d/src/kernel/index.ts`（selectionHandles + 内核直测）在盒/圆柱/壳/孔例上逐项一致 |
| 文档/提示 | 报错提示不再把 `.explain()` 描述为取数入口；docs 与 inventory 同步；`npm run doc-sync` 绿 |
| 迁移排查 | 五个宿主仓 grep 完成（命令见 §8），结果留档 |

perf 基线数据落盘于 `packages/core/test/api/selection-perf.baseline.json`；CI 只读断言，不改写。阈值调整必须附实测数据与理由，禁止静默放宽。

阈值调整留档（2027-01-02）：`ratioMax` 400 → 500。依据：GitHub CI Ubuntu runner 同机连续两次 merge-queue 实测比值 411.8 / 428.1（run 53295418283、53291319174），均略超 400；本机 Windows 基线标定 317.4 / 333.9；同一测试在另一次 run 中通过。绝对耗时（1000 面 summarize ≈ 73 ms，阈值 30 s）有约 400 倍余量，判定为不同机器固定开销占比/微架构常数因子差异，不是复杂度退化。500 仍远低于二次方量级 2.8e4，数量级退化仍会被抓住。

## 8. 发布迁移与宿主动作

### 8.1 before/after（写入发版说明）

```js
// Before：把 explain 的 selected 当几何数据源
const sel = cad.faces(part, '>Z')
for (const s of cad.explainSelection(sel).selected) { use(s.center, s.direction) }

// After A：只要几何 → 走正门
for (const g of cad.selectionGeometry(sel)) { use(g.center, g.direction) }

// After B：既要诊断又要摘要 → 显式开启
const expl = cad.explainSelection(sel, { summarize: true })
```

查找清单：`grep -rn "explainSelection\|explainSelector\|\.explain()\|\.selected" <repo>`。

### 8.2 宿主动作清单

| 仓 | 动作 | 判据 |
|---|---|---|
| faijs-step | **不改代码**；跑 `node scripts/test_faijs_topology_compat.mjs`（或对应单测）确认 `explainSelector`/`explainSelection` 仍在 `TOPOLOGY_REQUIRED_API` 通过 | 门禁绿；无需加 `selectionGeometry`（不强制） |
| faijs-freecad | 在其 0.57 refactor 计划的 `NON_MODELING_CALLEES` 草稿中，把 `selectionGeometry` 与 `explainSelector`/`explainSelection` 并列登记；本轮**不改** `src/to-fcstd/plan.ts` | 计划文档更新；生成器未产出该 callee，无运行时影响 |
| faijs-cadquery / faijs-openscad | 各跑一次 grep 清单，确认无 `.selected` 热路径消费 | 结果留档（预期零命中） |
| faijs-sand3d | 作为数值对照来源；不要求迁移到 `selectionGeometry`（其 `faceInfos/edgeInfos` 已有记账语义，保持现状并用新 API 复核） | `new-topology.test.ts` 等既有钉测试保持绿 |

## 9. 风险与回滚

- **方向语义漂移**：`containsPoint` 删除依赖「内核 `surfaceNormal` 已应用面 orientation」。P0 矩阵若不完备（细分/反向面、布尔后朝向异常），可能个别面朝内。缓解：矩阵覆盖壳内表面、通孔、布尔体；**不通过就停止删除**（§4.3），仅交付契约切换与 `selectionGeometry`。
- **一次性破坏的未知第三方**：包内与两个已知宿主均无摘要消费，但不排除外部使用者。缓解：发版说明显式列出 before/after；`summarize:true` 一行恢复旧语义。
- **基准抖动**：阈值取数量级余量；原始数据落盘便于归因；CI 机器方差导致误报时，以同机连续 3 次复测为准，不得直接改阈值。
- **回滚**：契约切换与成本修复分 commit。回退契约时只需恢复 `explainSelectionObject` 的 eager 分支与必填 `selected`；`selectionGeometry`、`ExplainOptions` 与符号表条目可独立保留。

## 10. 附录

### 10.1 相关文件

- `packages/core/src/api/selection.ts`（`Selection`、`SelectedEntitySummary`、`SelectorExplanation`、`explainSelectionObject`、`selectionHandles`）
- `packages/core/src/api/selection-shape.ts`（`faces/edges/vertices`、`explainSelection`）
- `packages/core/src/api/explain-selector.ts`（`explainSelector`）
- `packages/core/src/api/cadquery-selectors/entity.ts`（`faceGeom`/`edgeGeom`/`orientedFaceNormal`）
- `packages/core/src/api/measure-query/index.ts`（`faceDetails.normal` 口径来源，`:995-1001`）
- `packages/core/src/api/api-namespace.ts`、`packages/core/src/api/index.ts`（命名空间字面量与导出面）
- `packages/core/src/topology/selection/selector-kernel.ts:179`（报错提示）
- `packages/core/scripts/gen-symbol-table.ts` → `src/lang/symbol-table.generated.ts`；`scripts/gen-ops-api-inventory.ts` → `docs/ops-api-inventory.{md,zh.md}`
- `docs/topology.md` / `docs/topology.zh.md`（`explain()` 描述、API 表）
- 新增：`packages/core/src/api/selection-geometry.ts`、`packages/core/test/api/oriented-normal-parity.test.ts`、`selection-explain-options.test.ts`、`selection-geometry.test.ts`、`selection-perf.test.ts`

### 10.2 sand3d 对照实现（已落地）

`faijs-sand3d/src/kernel/index.ts` 的 `faceInfos`/`edgeInfos`：`sel.items({kernel:'occt'})` + `assertOrdinalAligned` + `cadSelectionHandles(sel)`，再逐 ordinal 走 `surfaceCenterOfMass`/`surfaceNormal`、`curveParameters`→`curvePointAtParam`/`curveTangent`；边长解析优先（line/circle 闭式），其余 `getLength` 兜底。1154 面 loft 的 loft-station 用例 808 s → 8.6 s。该实现是本方案 §4/§3.4 的可行性佐证与数值对照来源。

### 10.3 一句话结论

`explain` 应回答「选了谁、为什么」，不应承担「逐个测几何」。把摘要改为显式可选、把逐实体测量收敛到 `selectionGeometry`、把 `orientedFaceNormal` 的每面包含探测降为常量级（经等价矩阵守门），是成本、语义与兼容性都可控的修法。
