# 选择器的几何身份：让 role 表跨内核成立（smlib 侧）

> 读者：开发期 AI agent / faijs 维护者。本文只写「要改成什么、为什么、落在哪、怎么验」，
> 不写实现细节（函数签名以源码为准）。读者若要改代码，先读 §2 的源码坐标，再读 §3。

## 0. 用户原话

本轮（faijs 改进第 4 条，需求源 `drawing/docs/plans/2026-12-04-faijs-csg-vs-sketch.md` §0）：

> 4. 检查faijs的选择器报 no role table / INVALID_SHAPE_ID 错误。faijs的选择器要同时支持occt和smlib。
> 这是和cadquery不同的地方。

本文的直接委托：

> 好的。你先出一份设计文档。

上一轮已落码、本文需承接的裁定（同源 §0 第三轮）：

> keep不存在的问题，你去查清楚。必然存在的啊。哪里的误用、误解？

## 1. 问题

### 1.1 两条报错，各自的形成条件

| 报错 | 触发形态 | 现状 |
|:--|:--|:--|
| `E_TOPO_NOT_FOUND: selector: input shape has no role table (nameless shape)` | 内联调用 `cad.chamfer(cad.box(...), { edges:'\|Z' })` | **已修**（`61174130`，内联输入按 Shape 对象记出生表 + 新造角色按 origin 合并） |
| `INVALID_SHAPE_ID: subShapeHashes: Invalid shape ID: N` | 「输入形状的 role 表里存着以旧句柄算出的 hash，句柄已被释放」 | **未复现**（见 1.3），修法见 §3.5 |

两条报错的共同点：**选择器要读 role 表，而 role 表的键是「内核 hash」**。第一条是「读不到表」，第二条是「表里记的句柄已死」。

### 1.2 为什么 occt 能过、smlib 过不了：hash 的语义不同

这是本文的核心事实，也是「和 CadQuery 不同的地方」的落点。

| | occt（occt-wasm） | smlib |
|:--|:--|:--|
| `subShapeHashes(shape,'face')` 返回什么 | 子形状的**拓扑/几何 hash**，同名几何在两次布尔之间保持不变 | `ordinalHash(ownerId, index)`：`((owner×1000003)+index) % bound`，**纯序号派生的整数**（`smlibKernel.ts#ordinalHash`、`#subShapeHashes`） |
| 跨 op 的稳定性 | 稳定（同一个面在两个结果里 hash 相同） | **不稳定**：`owner` 是句柄 id、`index` 是枚举序，任何一次布尔/倒角都会把两者一起换掉 |
| 跨轮（一次 `execute` 内 → 下一次） | 稳定 | **不稳定**：轮末清扫 `shapeEpoch++` + `subShapeOrdinal.clear()`，子形状的 `(owner,index)` 记录被丢，之后 `hashCode` 退回 `ordinalHash(handle,0)`（`smlibKernel.ts#releaseAllExcept`、`#hashCode`）——同一个面在下一轮换了一个 hash |
| `*WithHistory`（面演化） | `filletWithHistory` / `chamferWithHistory` / `cutWithHistory` 真实现 `modified/generated/deleted` | 只有集合差：`modified`、`generated` **恒为空数组**，只算 `deleted`（`smlibKernel.ts` 的 `filletWithHistory` / `cutWithHistory` / `fuseWithHistory` / `intersectWithHistory`） |

于是同一条链路在两个内核上命运不同：

```
occt：  输入表(hash 稳定) --演化推进--> 结果表，hash 仍能对上 → 选择器可用
smlib： 输入表(序 hash)   --演化恒空--> 结果表保留旧 hash，全 miss → 永远选不中
```

`smlib` 上 `propagateAllOriginsLocal` 拿到的 `hashEvo` 是空的，`mergeOriginRoles` 只是把旧 hash 原样搬过去；旧 hash 由**旧 owner 句柄**派生，旧句柄在轮末清扫里被释放（`runtime.ts#sweepGcLessTransients`，keep 只有 `solidCache` + 网格句柄；`smlibKernel.ts#releaseAllExcept` 是清理本体）。下一次解析若沿着旧 owner 去问内核，就得到 `Invalid shape ID`。

再叠一层：清扫同时 `shapeEpoch++` 并清空 `subShapeOrdinal`，于是**同一个面在下一轮的 hash 也变了**。这意味着「表里存 hash、跨轮再用」在 smlib 上没有任何可能成立。

结论：**不是「smlib 少写了一个 byAdjacency」，而是「role 表以 hash 为身份」这个前提在 GC-less 内核上不成立。** 在 smlib 上补一段「按 hash 传播」的代码没有意义，必须换身份。

### 1.3 `INVALID_SHAPE_ID` 的复现现状（如实）

已在 occt CLI 上逐一试过、**均未复现**：

- `cad.chamfer(cad.box(...), …)`（内联）→ 通过（修后）
- `a=box; b=chamfer(a); fuse(a,b)` → 通过
- box 连减三刀后 `chamfer(c3, {edges:'|Z'})` → 通过（`40×20×20/58v`）
- 原始实验件 `runs/20261204-113206-v4-step2/part.fai.js` → 通过（`240×680×16/112v`）

CLI 只注册 occt（`node-host/cli.ts` 的 `cliRun` 里 `registerOcctBrepEngine()`），而 `releaseAllExcept` 只有 smlib 实现。所以这条**只能在 smlib 宿主上钉死**：落码前先写一个 smlib 探针用例（注册 `registerSmlibBrepEngine` + `createEditorRuntime(ports,'brep')`，跑「多步布尔 + 选择器」），拿到原文，再改。**没有原文之前不许改清扫代码**——避免为不存在的 bug 改释放语义。

## 2. 事实盘点（改动前必读的源码坐标）

| 事实 | 位置 |
|:--|:--|
| `RoleTable = ReadonlyMap<StmtId, ReadonlyMap<role, readonly number[]>>`，值就是 hash 数组 | `topology/naming/types.ts` 的 `RoleTable` |
| 表的两处旁挂：语句键 / part 键；F8 新增对象键 `tablesByShape` | `topology/naming/lineage.ts` 的 `recordOutput` / `outputTableOf` / `tableOfPart` / `attachShapeTable` / `tableOfShape` |
| 表写入口：`attachBrep`（对象键 + 语句键）；`define-op.wrapped` 补 part 键 | `shape.ts#attachBrep`、`define-op.ts` 的 `wrapped` 里 brep 分支 |
| 新造面命名（**已经是集合谓词，不是内核 generated 桶**）：结果 hash − 输入 hash − 改型后继 → `gen:<op>:i` / `hole:i` | `brep/face-evolution.ts` 的 `directEditWithRoleTable` / `drillBrepWithRoleTable` / `mergeOriginRoles` |
| 选择器解析：`buildShapeResolutionContext` / `buildEdgeResolutionContext` 取表 | `api/topo-resolve.ts` |
| 面/边选择器 → ref：`faceHandleToRef` / `edgeHandleToRef`，最终 `findOriginRole` 用 hash 反查 | `api/selectors-to-refs.ts`、`api/edge-ref.ts`、`api/face-ref.ts` |
| 轴向面选择器（`>Z` 等）：取**面质心沿轴最外侧**，本身是纯几何 | `api/face-by-selector.ts#faceBySelector` |
| smlib 已实现的几何查询（选择器可用的前提） | `smlibKernel.ts`：`isSame` / `shapeType` / `surfaceType` / `surfaceNormal` / `uvBounds` / `surfaceCenterOfMass` / `getSubShapes` / `subShapeHashes` |
| 轮末清扫与句柄存活口径 | `runtime.ts#sweepGcLessTransients`（`releaseAllExcept` 调用点，keep = `solidCache` ∪ 网格句柄）；`smlibKernel.ts` 的 `disposeHandle` / `releaseAllExcept` / `disposeAll` |

两条可复用的既有结论：

- **`byAdjacency` 不是「少了实现」**：它是 `NewFaceRule` 里的声明，实际判定在新造面命名那一步用「结果 − 输入 − 改型后继」的集合差完成，与内核历史无关。这段判定两个内核都能跑（occt 额外有真演化可用，smlib 只有空演化），真正缺的是**输入面的身份怎么在结果里再认出来**。
- **几何选择器与身份是两件事**：`>Z` 已经能纯几何选出「质心最靠 +Z 的面」；它失败在最后一步「这张面在表里叫什么」。

## 3. 设计

### 3.1 一句话

**把 role 表的身份从「内核 hash」换成「几何指纹（GeomKey）」**；hash 降级为 occt 侧的加速键，几何键成为跨内核的唯一身份。选择器分两段：几何选中面/边（已有）→ 用 GeomKey 在表里反查 `(origin, role)`（新增）。

这样 smlib 不需要历史、也不需要稳定 hash：**只要几何还在，身份就能现算**。

### 3.2 GeomKey 的构成

指纹必须是**内核无关的不变量**，且能区分同一实体上的不同面/边。取「类型 + 规范化参数 + 位置 + 尺度」四段，逐段量化成字符串：

**面**

1. `surfaceType`：`plane` / `cylinder` / `cone` / `sphere` / `torus` / `other`
2. 方向：平面取外法向；回转面取轴向。**轴向要先归一**：取与 `+Z` 夹角 ≤ 90° 的那一解（`nz < 0` 时整体取反）——否则同一张圆柱面在两个内核里可能给出相反的法向，被算成两个不同的面
3. 质心（`surfaceCenterOfMass`）量化到 `1e-4 mm`
4. 面积量化到相对 `1e-3`（`1e-3` 的相对差足够区分「同一位置不同大小的面」，又容得下两内核三角化的差异）

**边**

1. 类型：`line` / `circle` / `other`
2. 长度量化到相对 `1e-3`
3. 三点点位（起点 / 中点 / 终点）量化到 `1e-4 mm`——点位比「中点 + 方向」更能区分同心圆弧

量化必须是**十进制四舍五入到固定小数位**，不能拿浮点直接比（跨内核会有 `1e-12` 级抖动）。同一个面的正反两次枚举必须给出同一个键。

**退化与重名（必须显式处理，不许「随便挑一个」）**

- 面积/长度低于阈值（`1e-9 mm²` / `1e-9 mm`）的面/边**不进指纹表**：它们是数值噪声，不是可引用的几何。
- 两个面给出完全相同的 GeomKey（对称件的两侧同几何、重合面）→ 追加**同类内排序后缀**（按质心 `x,y,z` 字典序），并在表里记 `ambiguous: true`。选择器命中这种键时，若只选中一张就正常返回；若一次选中多张，返回多条并按序编号——**不静默取第一个**。

### 3.3 表的两态与统一读口

不新造一张表，改的是**表的值能落到几何键上**：

```
roleTable[origin][role] = { hashes?: number[], geomKeys?: string[] }
```

- occt：`hashes` 照旧写（加速 + 现有回走逻辑一行不改），`geomKeys` 同时写（校验用）。
- smlib：只写 `geomKeys`；`hashes` 缺省。

**跨轮只认 GeomKey**：hash 只在「同一轮内、句柄仍存活」时有意义（smlib 连这条都不成立，见 §1.2）。任何跨 `execute` 的复用（宿主回灌、特征树重建、再次选面）一律走 GeomKey。

读口收敛到一处：`findOriginRole` 现在按 hash 比；改成**先比 hash（有就比），miss 再比 GeomKey**。这样：

- occt 路径零行为变化（hash 命中就直接返回）；
- smlib 路径靠 GeomKey 命中；
- 两边都不命中 → 保持现有 `no role lineage` 报错（**不猜**）。

`tableOfShape` / `tableOfPart` 的签名与优先级不动（F8 已定的「先对象键、后 part 键」保留），变的只是表里的值与匹配逻辑。

### 3.4 新造面判定改为「几何差集」

现有 `directEditWithRoleTable` / `drillBrepWithRoleTable` / `booleanWithRoleTable` 用 hash 差集判新造面。改成**优先几何差集**：

```
生成面 = 结果面集合 − 输入面集合（按 GeomKey 比）− 改型后继（有演化时才有）
```

对 smlib：演化恒空，于是「消失的输入面」= 输入有、结果无；「新造面」= 结果有、输入无。这条在 occt 上也成立且结果与现实现一致（现实现本来就是集合差，只是集合元素是 hash）。**同一段代码两个内核共用**，不再分叉。

代价：几何差集对「两个面互换位置」的模型（极少见，如对称件整体翻转）会判错。处理方式与 3.2 的 `ambiguous` 同一条：判不出就标 `ambiguous`，让选择器报「命中多张」，不猜。

### 3.5 句柄失效的收口（`INVALID_SHAPE_ID`）

三件事，按顺序做，前两件不依赖复现：

1. **解析前判存活**：`findOriginRole` 与 `recoverEdgeFaceRole` 前，先确认候选句柄仍在内核登记表里（`isSame` 探一下 / 或内核提供存活判定）；失效就**跳过该候选、改用 GeomKey 路径**，不把 raw id 送进 `subShapeHashes`。这一步把「内核崩溃」变成「一次未命中」。
2. **句柄只在 `outputHandleOf(stmt)` 单点持有，且必须可判存活**：`roleTable` 本身从不存句柄（只存 hash / GeomKey）。解析用到历史句柄时先判存活；失效则按 part 名从 `solidCache` / `hydratedShapes` 重建，重建失败即按「无身份」报错（明确文案，不静默）。
3. **回走不许直接喂历史句柄**：`recoverEdgeFaceRole` / `lineageHashesAt` 会拿 `outputHandleOf(stmt)` 的历史句柄去 `subShapeHashes`。句柄一旦失效，这一步就是 `Invalid shape ID` 的直接来源（**当前最可疑的一条**，需 S5 的 smlib 原文确认）。改法：回走改用 GeomKey 推进（几何不依赖句柄），历史句柄只作**同轮内**的加速，失效即跳过。
   **不改清扫口径**：`sweepGcLessTransients` 保护的是 GC-less 内核的泄漏，本身不是 bug；错的是「表与回走依赖 hash」。只有 S5 复现出「脚本仍可引用的变量其句柄被清扫」时，才回头讨论扩 keep。

### 3.6 选择器的两段式（写进契约的部分）

```
选择器字符串 --几何--> 面/边句柄集合 --GeomKey--> (origin, role) --TopoRef--> 后续 op / PMI
        第一段：内核无关，smlib 已可用
                              第二段：本文新增，替掉「hash 反查」
```

对上层（脚本作者 / AI）**没有任何语法变化**：`edges: '|Z'`、`openFaces: '>Z'`、`faces: '%CIRCLE'` 写法照旧。变化只在「选中之后怎么认它」。

## 4. 否决的备选

| 备选 | 否决理由 |
|:--|:--|
| 给 smlib 造「稳定 hash」 | 要么按几何算（那就是 GeomKey，多一层包装）；要么按序号（跨 op 必变）。等于绕一圈回到本文 |
| 让 smlib 伪造 `modified/generated` | 伪造历史会污染 PMI 父链与回走（`docs/reverted-algorithms.md` 的红线：不许造结论） |
| 选择器改为「只要几何、不要身份」 | 丢掉 `(origin, role)` 后，PMI 目标、特征树、跨轮回走全部失效；CadQuery 不需要身份是因为它没有 PMI 与特征树 |
| 要求脚本/AI 传「第 N 张面」 | 序号跨内核漂移，正是本文要消灭的东西；且会让 AI 输出与内核实现耦合 |
| 在 smlib 上直接禁用选择器、报「请换 occt」 | 与用户裁定「选择器要同时支持 occt 和 smlib」直接冲突 |

## 5. 落点与顺序（一次一个，各自可验、可提交）

| 步 | 内容 | 落点 | 提交判据 |
|:--|:--|:--|:--|
| S1 | `GeomKey` 纯函数：面/边指纹 + 量化 + 退化过滤 + 同类排序后缀 | 新文件 `topology/naming/geom-key.ts` | 单测：同一实体两内核各取一次指纹，键集相同；对称件给出不同后缀 |
| S2 | 表值扩成 `{hashes?, geomKeys?}`；写入口同时写两种键 | `topology/naming/lineage.ts`、`types.ts`、`shape.ts#attachBrep`、`define-op.ts` | 既有 naming 测试零回归；occt 下 hash 路径仍优先 |
| S3 | `findOriginRole` 两级匹配（hash → GeomKey） | `topology/naming/build-naming.ts`、`resolve-face.ts`、`resolve-edge.ts`、`api/topo-resolve.ts`（填 geomKey）、`api/selectors-to-refs.ts`、`api/edge-ref.ts`、`api/face-by-selector.ts` | occt 全量选择器测试零回归；smlib 上三步选择器脚本跑通 |
| S4 | 新造面判定改几何差集（两内核共用一段代码） | `brep/face-evolution.ts` | occt 下 `gen:*` / `hole:*` 命名不变（体积 / 面数 / 名册逐项相同） |
| S5 | smlib 探针：钉住 `INVALID_SHAPE_ID` 原文（先写用例，不改代码） | `test/smlib-kernel/` 新用例 | 拿到原文并记录；未复现则记「未复现」并停在这里 |
| S6 | 按 §3.5 收口：解析前判存活 + 回走改 GeomKey 推进 | `api/topo-resolve.ts`（`recoverEdgeFaceRole` / `lineageHashesAt`）；清扫口径不动 | smlib 用例由红转绿；occt 零回归 |
| S7 | 双内核一致性验收：同一脚本在两个内核上选同一批面/边 | `test/api/inline-input-selectors.test.ts` 参数化引擎 + 新用例 | 选中数、体积、面/边计数逐项一致（体积相对 `1e-6`） |

S1–S4 与 S5/S6 相互独立：前者让 smlib「能选」，后者只在复现成立时才动。

**已落码**：S1（`42ed9e95`）、S2（`99588fe2`）、S3（本次提交）。两处实现口径与上表原文的偏差，后续步骤按此为准：

1. **S2 表值用「联合」而非纯对象**：`RoleValue = readonly number[] | { hashes?, geomKeys? }`，读口一律走
   `hashesOf` / `geomKeysOf` 归一。好处是既有构造点（`load` / `extrude` / `revolve` / `replica` 等十余处
   仍写裸 hash 数组）零改造；代价是读表必须走辅助函数（tsc 会抓漏网的 `for (const h of value)`）。
2. **S2 只给「链根」写几何键**（`assignRoles`）。`gen:*` / `hole:*` / `seam` 等新造面目前只落 hash，
   它们的几何键归 S4 的几何差集一并补；在此之前，smlib 上「新造面 → 下游选择」仍会 miss（已知缺口）。
3. **S3 的几何键在上下文构造时整组现算**（`buildShapeResolutionContext` / `buildEdgeResolutionContext`），
   没有加缓存。选择器每条语句解析一次，面数量级在百以内时开销可接受；若实测变慢再按 `(solid, epoch)` 缓存。

## 6. 验收

1. **smlib 可用**：`cad.chamfer(part, { edges:'|Z' })`、`openFaces: '>Z'`、`faces: '%CIRCLE'` 在 smlib 宿主上不再抛 `no role table` / `no role lineage` / `Invalid shape ID`。
2. **双内核一致**：同一脚本在 occt 与 smlib 上，被选中的面/边**数量相同**，结果体积相对差 `< 1e-6`，面/边/顶点计数相同。判据是几何等价，不是「不报错」。
3. **零回归**：`test/api/inline-input-selectors.test.ts`（F8 的 5 例）、`test/topology/naming/*`、`test/api/{selectors-to-refs,fillet,chamfer-math,boolean-consume}*`、`test/node-host/*`、`test/smlib-kernel/*` 全绿；`tsc --noEmit` exit 0；`check-api-coverage` ✅。
4. **不许猜**：任何「多张面同键且无法区分」的情形必须显式报出（`ambiguous` + 候选列表），不许静默取第一张。

## 7. 未做 / 风险

- **未做（本文不承诺）**：阵列类算子（`linearPattern` / `rectangularPattern` / `circularPattern` / `gridPattern`）的 smlib 支持；它们是 `engines:['occt']`，属另一条线。
- **风险 1：几何指纹在小面/薄壁上不稳**。面积相对容差 `1e-3` 对 `0.1 mm` 级的倒角面已经接近噪声。缓解：这类面不进指纹表、选择器报「不可命名」，而不是给一个可能错的角色。
- **风险 2：实测成本**。smlib 走 wasm，双内核用例要起两次内核；按本机 8 GB 内存，同文件里只跑一组双内核用例，禁止并发。
- **风险 3：`ordinalHash` 不能动**。它同时被 `meshShape` 的 `faceGroups` 复用（见 `ordinalHash` 上方的 JSDoc：「meshShape faceGroups 与 subShapeHashes 必须同源」），改 hash 语义会连带改 mesh 分组。本文只加 GeomKey 层，不碰 hash。

## 8. 落码结果（S1–S7 全落，含实测）

| 步 | 提交 | 结果 |
|:--|:--|:--|
| S1 | `42ed9e95` | `geom-key.ts`；box 20³ 两内核 6 面 / 12 边键集完全相同 |
| S2 | `99588fe2` | 表值联合 `RoleValue`；`assignRoles` 双态写；6 个语义 role 的几何键按 role 逐项相同 |
| S3 | `cbe9a1bf` | `findOriginRole` 两级匹配；smlib 上 `box→chamfer→fillet` 首次跑通 |
| S4a | `9e317354` | `gen:*` / `hole:*` / `seam` 带几何键 |
| S4b | `144bf969` | `reconcileRoleTableByGeom`（无历史路径按几何差集重建）+ `refreshRoleGeomKeys`（occt 有历史路径按 hash→结果面重刷几何键）；occt 表覆盖率 5/10 → 10/10 |
| S5 | `7b44b0be` | 探针钉原文：`Invalid shape ID <n>` 来自 **内核注册表 miss**，不是身份判定失败 |
| S6 | `85622e94` | `faceHashesOrEmpty` / `isHandleAlive`：解析前判存活，失效 → 一次未命中（不再抛）；顺带修「role 值联合类型被当数组迭代」（`rootHashes is not iterable`，smlib `cut→fillet` 实测命中） |
| S7 | 本文件同批 | 双内核验收 `test/api/dual-kernel-selector-acceptance.test.ts`：`fillet(|Z)` / `fillet(>Z)` / `shell(>Z)` 三段脚本，面数 / 边数 / 体积（相对 1e-6）/ 包围盒（1e-3 mm）逐项一致 |

### 8.1 S7 实测出的三类不一致（都不属于「选择器身份」，如实记下）

| 现象 | 实测 | 归属 / 处置 |
|:--|:--|:--|
| `chamfer(|Z, width 2)` 几何不同 | occt 10 面 23840 mm³；smlib 18 面 23656.971 mm³ | smlib 裸 chamfer 不逐边。**2026-12-04 裁定：不改 smlib 源码，改为明确报错**（见 §9） |
| `shell(chamfer(|Z), >Z, 2)` | occt 19 面 7016.706 mm³；smlib 90 面 23651.494 mm³（≈ 没切掉料） | 上一条的下游：倒角全边后该实体在 smlib 上抽壳退化。chamfer 报错后本组合不再可达 |
| `cut → fillet(|Z)` | 修前 smlib 报 `adjacent face ordinal 7 has no role lineage`；**修后两内核 18 面 / 48 边 / 22000.000 mm³ 完全一致** | cut 新造面未登记 → **已修**（§9 第 1 条） |
| `cut → fillet(>Z)` | occt 18 面 / 40 边 / 21961.372 mm³；smlib 22 面 / 48 边 / 21961.455 mm³（相对 3.8e-6） | smlib 布尔多留面 → `>Z` 选中的面集不同。属 smlib 布尔几何，未修 |
| `fuse → fillet(|Z)` | 体积相同 10965.664；occt 22 面 / 60 边，smlib 18 面 / 48 边 | smlib 布尔保留共面合并，面/边数天然少于 occt |

包围盒在两内核间差 4e-5 ~ 1.6e-4 mm（occt 解析 Bnd_Box vs smlib 采样近似），故 S7 的包围盒容差取 1e-3 mm，体积仍按 1e-6 相对差判。

### 8.2 实现口径与 §5 原文的偏差（后续以此为准）

1. **S4b 的两条路径**：有原生历史（occt `*WithHistory`）时 hash 有效，几何键由 `refreshRoleGeomKeys` 按结果面重刷；无历史（smlib）时走 `reconcileRoleTableByGeom` 的几何差集 + 「改型幸存」判定（质心位移 ≤ 10 µm、面积不增超过 0.1%，否则判为新造面）。
2. **S6 不做「回走改 GeomKey 推进」**：回走仍按 hash 推进（同轮加速），句柄失效时降级为「未命中」，再由 S3 的几何键段接住。语义等价、代码小得多；`lineageHashesAt` 不新增几何观测。
3. **S6 顺带修 union 读口**：`lineage-resolve.ts` 与 `topo-resolve.ts` 仍按裸数组迭代 role 值（`rootHashes is not iterable`），改走 `hashesOf`。这条不改就是 smlib 布尔下游的硬失败。

## 9. S8：S7 之后的两条收口（2026-12-04 用户裁定）

### 9.1 cut / intersect 的新造面登记（已修）

`booleanWithRoleTable` 原来只有 fuse 登记新造面（`seam`），cut / intersect 一刀没写：切削壁面、相交新生面既不属于 A 也不属于 B，于是选择器在新面上必然 `no role lineage`。

改法（`brep/face-evolution.ts#registerCutNewFacesByGeom`）：

1. **按几何判新造**，不用 hash 差集——smlib 的 hash 是 `ordinalHash(owner,index)`，跨 op 必变，hash 差集会把每个结果面都判成新造；
2. 两段认领：原样幸存（几何键相同）→ 改型幸存（同族同向 + 质心 ≤10 µm + 面积不增，一对一），改型命中的新键**补回原 role**（否则 `refreshRoleGeomKeys` 在 smlib 上补不出来，hash 不可信）；
3. 剩下没人认领的 → `gen:<op>:<i>`（与 `gen:chamfer:*` / `hole:*` 同族）；合并时走 `mergeOriginRoles`，不冲掉同 origin 的上游 role。

fuse 保持既有 `seam` 语义与 hash 差集路径不动（零回归）。

验收：`cut → fillet(|Z)` 在两内核上 **18 面 / 48 边 / 22000.000 mm³ 完全一致**（修前 smlib 报 `adjacent face ordinal 7 has no role lineage`）；occt 侧 41 个测试文件 406 例全绿。

### 9.2 smlib 的 chamfer 不逐边 → 明确报错（已改，不动 smlib 源码）

smlib 适配器的 chamfer 忽略 `edges`、对整件所有边倒角。以前这条路径静默通过——用户选 4 条边得到 12 条边全倒，几何是错的，下游还要在这份错的几何上找身份。

改法（`api/chamfer.ts#assertPerEdgeChamferSupported`）：

- 判据取**引擎事实**（`getActiveBrepEngineId() === 'smlib'`），不探测实现面；brepkit 的裸 chamfer 是逐边的，不受影响；
- 报错码 `E_CHAMFER_NO_PER_EDGE`，文案给出「请求 N 条 / 实体共 M 条」与三个可行替代（occt 引擎 / `cad.fillet` / 传入全部边）；
- **唯一放行**：请求的边集恰好等于该实体全部边——这时全边语义与调用方意图一致（`edges: '%LINE'` 在 box 上即 12 条）。

验收：`test/smlib-kernel/chamfer-per-edge-unsupported.test.ts` 三例（局部选边报错 / 全部边放行 18 面 / occt 不受影响 10 面）。
连带调整：`smlib-selector-geom-identity.test.ts` 的三步脚本由 `chamfer→fillet` 改为 `fillet→fillet`（该用例验的是跨 op 选择器身份，与倒角能力无关）。
