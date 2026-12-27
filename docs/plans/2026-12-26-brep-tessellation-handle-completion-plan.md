# faijs cad BREP 与三角化数据句柄化补齐方案

> 状态：方案（未实施）
> 日期：2026-12-26
> 核对基线：`faijs` `main` commit `5e1b327d`（已包含拓扑重构方案文档 `f5ffc2e9`）；`app_faicad` `main` commit `1da6d1450`（本方案仅记录方案，不包含代码改动）
> 适用仓库：`faijs`（引擎与 `cad` 面契约）、`app_faicad`（四端宿主、native-core 与 wasm 接入；C ABI 小改限 `occt-native`，不改 `occt-wasm` 上游包）
> 关联架构文档：`app_faicad/docs/plans/2026-12-25-zero-copy-mesh-and-memory-architecture-design.md`（宿主侧零拷贝目标架构与分阶段迁移基线）
> 关联方案：[2026-12-26-topology-system-refactor-plan.md](2026-12-26-topology-system-refactor-plan.md)（BREP 持久拓扑身份与 `TopoJournal`；本方案只负责显示句柄及其视图映射边界）

## 0. 原始需求（用户原话）

> 方案里澄清，mesh数据和三角化数据，这是不同的类型。mesh数据是直接对应api的，是类似manifold这样的库生成的。而三角化数据专指brep模型显示的时候三角化的数据。三角化的数据，必需在occt层管理，不能复制到js堆里。至于mesh数据，本次需求完全不涉及。

> 好的，那么cad的brep和三角化数据都是c++内存管理，js只引用句柄。这个需求全部完成了吗

> 那么请写一份新的开发文档，把你上面的分析，以及改进计划都写下来。

> 给我查看方案C:\my\Faicad\faijs\docs\plans\2026-12-26-brep-tessellation-handle-completion-plan.md，设计是否合理？ 还有这个方案里的拓扑，和这个C:\my\Faicad\faijs\docs\plans\2026-12-26-topology-system-refactor-plan.md方案里的拓扑是什么关系？

> 那么请修复这份方案docs\plans\2026-12-26-brep-tessellation-handle-completion-plan.md

## 1. 结论摘要

**需求没有全部完成。**

当前状态是“**四端 STEP/模型导入后的 BREP shape 与显示三角化数据句柄链已经打通，但整个 `cad` 建模面尚未统一为 OCCT 句柄管理**”。可以分成两句话判断：

- BREP 几何本体的归属基本成立：`cad` 形状的 BREP 几何以 OCCT shape 句柄表示（native 数字 id / wasm 句柄），JS `Shape` 不保存 BREP 曲面、边、控制点等几何数据。
- 三角化数据的句柄化只在“句柄模式导入 + 显示精化”链路成立：通过 `HostPorts.kernelHandles` 导入 STEP/BREP、`retessellateHandles()` 获取 `KernelHandle`，四端以 `meshTransport: "native-buffer"` 从原生缓冲上传渲染；但普通建模 op 仍由 `solidToShape()` 急切调用 `kernel.meshShape()`，把 `positions`、`indices`、`normals`、`faceGroups` 复制为 JS typed array，拓扑也仍从这些 JS 数组构建。

因此本方案要补齐的不是单点接口，而是把 `cad` 全路径的 **BREP 显示三角化数据** 都收口为 OCCT/native 内核持有的句柄，并把 legacy 数组复制路径、宿主临时读回路径和 wasm 未接入路径逐项关闭或明确隔离。

补齐工作遵循三条总原则：显示三角化的归属/传输模式与三角化时机分开建模；句柄收尾在 runtime 执行锁内部完成，不嵌套调用带锁公开方法；显示句柄、原生拾取布局缓冲与 BREP 持久拓扑身份严格分层，拓扑身份始终归 faijs 管理。

## 2. 术语与验收边界

### 2.1 三类数据严格区分

| 类型 | 定义 | 生成/所有者 | 是否属于本方案 |
|---|---|---|---|
| **BREP 几何数据** | OCCT 的 shape 几何（solid/shell/face/wire/vertex 及其精确曲面/曲线）；faijs 以 `BrepHandle` / `KernelHandle(kind:'shape')` 引用 | OCCT 内核持有；JS 只持 shape 句柄与轻量元数据 | 是 |
| **三角化数据（tessellation data）** | 专指 BREP 模型显示时由 OCCT 对 BREP shape 执行三角化产生的数据：`positions`、`normals`、`uvs`、`indices`、`faceGroups`、`faceGroupsIndexed` 等 | 必须在 OCCT/native 内核侧管理；JS 只持 `KernelHandle(kind:'mesh')` + `MeshInfo` 描述与临时 wasm view/lease 指针 | 是（本方案唯一针对的显示网格数据） |
| **mesh 数据（mesh API 数据）** | 直接对应 `cad_mesh` 命名空间 / Manifold 等网格库 API 的网格几何数据 | 网格 API / 网格库管理 | **完全不涉及** |

### 2.2 “JS 只引用句柄”的验收标准

1. **BREP shape**：JS 的 `Shape` / `CompoundShape` 只通过 `brepOf(shape)` 对应的 BREP 槽保存 shape 句柄与元数据，不得把 BREP 曲面、边、控制点坐标物化到 JS 对象；`solidToShape` 产生的句柄三角化描述符只引用该 `solid`，物化前必须与 `brepOf(shape)` 当前句柄核对一致。
2. **三角化数据**：句柄模式下 JS 堆中不得生成、拷贝或保留完整 `positions` / `normals` / `uvs` / `indices` / `faceGroups` / `faceGroupsIndexed` typed array；`Shape.positions` / `Shape.indices` 兼容期只能是零长度占位，显示只认 `Shape.mesh: KernelHandle` 与 `MeshInfo`。
   - 轻量映射元数据允许存在：每个 BREP 面一条的三角形区间 `[start, count]`（`faceRanges` / `materialGroups`）、面哈希、BREP 子形状句柄数组与 `TopoJournal` 角色表属于拓扑/外观映射元数据，规模随 BREP 拓扑实体数增长，不属于整份三角化顶点/索引缓冲。
3. **边界传输**：共享层、快照、命令 JSON、`postGeometry` / `meshPayload`、增量预览事件不得携带整份顶点/索引/法线数组或 base64。native lease 指针、wasm `withMemoryView()` 临时 view 只用于一次 GPU 上传或内核侧查询，用完立即释放/失效，不得缓存到 JS 堆。Worker 跨线程消费若暂用 `copyMeshChunk()`，单块上限 4 MiB，只作一次性瞬时传输块，消费后立即丢弃，禁止在 JS 侧拼接或缓存为整份 mesh。
4. **消费路径**：渲染、面拾取、面外观区间、测量、详情消费方通过 faijs 端口/内核标量查询或 native 缓冲直接消费；点/边完整原生拾取继续暂缓，不为了它把折线/顶点数组读进 JS。导出是唯一豁免，允许在导出边界一次性读回并在导出完成后立即释放临时缓冲。
5. **静态门禁与禁止回退**：`displayMeshMode: 'handle'` 的启用必须同时通过三项静态判定：① `ports.kernelHandles` 存在且 `meshTransport` 满足宿主显示协议；② 当前 active BREP 引擎与该端口的 shape 句柄域匹配（`port.supportsBrepEngine(getBrepApi()) === true`）；③ 宿主已完成句柄描述符消费接线。其中 ①②由 faijs `createRuntime`（及引擎切换后的执行前复检）判定，③由宿主在决定是否传入 `displayMeshMode:'handle'` 前自检（faijs 不臆测宿主渲染器状态）。任一不满足都明确拒绝开启或抛 `E_HANDLE_DISPLAY_UNAVAILABLE`，**禁止 try/catch 或 `??` 回退到 `kernel.meshShape` / 数组物化**。
6. **拓扑与身份真源**：拓扑身份和跨重算解析只能来自 faijs 管理的 BREP 拓扑数据（`TopoJournal` 或当前明确的 BREP 子形状句柄映射）；C++ `onh_topology_*` 只提供绑定具体 mesh 句柄的原生显示拾取/布局缓冲，不产生 `TopoRef`，宿主端不得自行推导持久拓扑。拓扑映射必须与当前 `(mesh.id, mesh.generation)` 精确一一对应。

### 2.3 本方案的非目标

- 不把 `cad_mesh` / Manifold 的 mesh 数据纳入 OCCT 内存管理，不改变 `cad_mesh` 的数组/网格库路径；`cad_mesh` 不引入拓扑概念。
- 不新增执行模式，不改变 `cad` 只有 BREP 一条执行链的架构；不恢复 BREP/mesh 双链切换。
- 不实现 `TopoKey`、`TopoJournal`、算子历史解码或持久 `TopoRef` 角色推导；这些归《2026-12-26-topology-system-refactor-plan.md》。本方案只提供显示句柄的轻量 crosswalk，并定义与拓扑方案 `view-bridge.ts` 的接口。
- 不把导出改成 C++ 导出；既有“导出是一次性 JS 层豁免”的约定保持不变（包括通过 native 导出桥完成写出后立即释放临时缓冲的实现）。
- 不要求本方案完成拓扑点/边拾取的全部原生交互；面拾取必须闭环，点/边覆盖层若展示只能由 native 侧直接消费 topology lease 缓冲，不复制到 JS。
- 不修改 `occt-wasm` 上游 npm 包；wasm 接入只使用 `getRawKernel()` / `getRawModule()` 公开接口，在上游输入限制解决前保留 STEP 50MB / 脚本 500 行预算。允许对 `app_faicad/packages/occt-native` 的自有 C ABI 做小范围补齐。

### 2.4 三类“拓扑”的关系与职责边界

仓库和两份方案中同时存在三个都叫 topology 的概念，实施和命名时必须区分：

| 名称 | 所属层 | 内容 | 生命周期与稳定性 | 本方案中的处理 |
|---|---|---|---|---|
| `TopoKey` / `TopoRef` + `TopoJournal` | BREP 持久拓扑身份（拓扑重构方案） | `{kind, origin, role}` 与对应 BREP 子形状句柄、历史表 | 随 `Shape` 值/槽传递；参数重算后同角色可稳定解析，与三角化密度无关 | **不由本方案实现**；换 mesh 句柄或换密度不得清空 `TopoJournal` |
| `KernelHandle(kind:'topology')` / `onh_topology_*` | 绑定显示 mesh 的原生拾取/布局缓冲 | 源 mesh 的面三角分组区间（`faceGroups`）引用、native 持有的边折线点与边组缓冲、引用计数 | 严格绑定具体 `(mesh.id, mesh.generation)`；内部对源 mesh 持 `+1` 引用；换 mesh 后旧 topology 句柄不得附到新描述符 | 通过 `port.meshTopology` 端口组封装；注释统一称 **display topology layout / 显示拓扑布局**，不是持久拓扑 |
| `PartTopology` / `SelectorRuntimeData`（`ExecutionResult.topology`） | 现有 selector/命名/行清单运行时结果 | 面/边/顶点行、邻接、hash、selector 与 `faceHints` 数据 | 目前随 `topologyCache` 和 `partName` 管理，部分逻辑默认按当前显示内容缓存 | 句柄模式下禁止由 `kernel.meshShape` 数组构建；未构建条目不进 `topologyCache`，并用显式状态字段报告 |

两条数据流方向不得混淆：

- **建模选边/选面**：`TopoRef` → faijs `TopoJournal` + `kernel.isSame` → BREP 子形状句柄 → 内核算子。整条链路不需要显示 mesh，也不调用 `onh_topology_*`。
- **视图面拾取到引用**：画布射线 → C++ `onh_mesh_pick_json`（返回 `triangle` 与 `faceGroupIndex`/`faceHash` 标量）→ faijs `topology/display-crosswalk.ts`（按当前 mesh 句柄+generation 定位 BREP face handle / 面序号）→ 若 `TopoJournal` 已建立，再交给拓扑重构方案的 `view-bridge.ts` 反查 `TopoKey`；反查不到则返回 `undefined`，由调用方按“仅当前快照有效”的非持久选择处理，绝不伪造 role。

`display-crosswalk.ts` 归 faijs 所有，宿主 C#/Kotlin/Swift/ArkTS 只把 native 拾取标量结果传给 faijs，不在宿主侧自建拓扑身份表。

## 3. 现状分析（源码事实）

### 3.1 已完成部分

| 能力 | 当前事实与代码位置 |
|---|---|
| BREP shape 句柄 | `packages/core/src/brep/brep-chain.ts` 的 `BrepHandle` 与 `Shape` 的 BREP 槽保存内核 shape 句柄；`packages/core/src/brep/engine/types.ts` 的 `BrepEngineApi` 以句柄调用 OCCT 几何算子。 |
| 句柄模式 `cad.load` | `packages/core/src/extra/ops/load.ts` 在 `HostPorts.kernelHandles` 存在时走 `assets.resolveModelSource()` → `kernelHandles.importModel()`，每 part 只构造空 `Float32Array(0)` / `Uint32Array(0)` 占位并写入 `solid` shape 句柄；不调用 `resolveByKey` 整文件解码和 JS 哈希。 |
| 句柄模式显示精化 | `packages/core/src/cad-runtime/runtime.ts` 的 `retessellateHandles()` / `retessellateCompoundLeaves()` 通过 `port.meshShapeHandle()` 取 `KernelHandle`、`port.meshInfo()` 取元数据，写入 `Shape.mesh`，由 `displayMeshHandles` 持有 logical ref，换密度后释放旧句柄。 |
| 内核句柄契约 | `packages/core/src/cad-runtime/kernel-mesh-handles.ts` 定义 `KernelHandle`、`MeshBufferRef`、`MeshInfo`、`RenderMeshDescriptor`、`KernelMeshHandlePort`。 |
| native 句柄 ABI 与 registry | `app_faicad/packages/occt-native/src/occt_handle_abi.cpp` 与 `packages/occt-native/src/occt_handle_abi.h` 提供 `onh_mesh_keep` / retain / release / lease / buffer_ptr / `onh_mesh_pick_json` / `onh_topology_build_for_mesh` 等；mesh registry 自有不可变缓冲并支持 lease。`NativeHandleKernelPort`（`occt-native-host/src/native-handle-kernel.ts`）**已经实现** `buildTopologyForMesh` / `topologyInfo` / `retainTopology` / `releaseTopology`，只是 faijs 核心 `KernelMeshHandlePort` 尚未声明这组能力，也没有消费方。 |
| 四端 native-buffer 接线 | Windows `NativeHostBridge.cs`（`Occt.HasHandleAbi` 时声明 `meshTransport:"native-buffer"`）、Android `NativeHostBridge.kt`（`MeshNativeBufferPort.available`）、iOS `NativeHost.swift`、鸿蒙 `h1_host_port.h` 均已声明 `native-buffer`；`native-core` 的 `faijs-kernel` 与 `script-host` 在能力握手通过后向宿主发送 `mesh-handles` 描述符。 |
| 四端句柄链路验收 | `app_faicad` 提交 `cd02bb9a6`（Windows 收口，含 106MB STEP）、`ba74725a3`（Android 模拟器）、`2aa562674`（iOS 真机探针）、`fa2daa9eb`（鸿蒙真机探针）、`7aac3c3ce`（鸿蒙多 leaf 外观与导出）已记录对应端句柄导入/渲染/拾取/导出验证。 |
| occt-wasm 句柄适配器雏形 | `app_faicad/packages/native-core/src/host/wasm-handle-kernel/index.ts` 实现 `createWasmMeshHandleAdapter()`：包装 `raw.meshShape` 的 `RawMeshData`、引用计数、`withMemoryView()` / `copyMeshChunk()`、`importModel` 走 `raw.importStep` 且默认保留 50MB/500 行预算；有 mock 单测。 |

### 3.2 未完成部分与根因（全局清单）

| 编号 | 缺口 | 源码事实 | 对需求的影响 |
|---|---|---|---|
| **G1** | **普通 `cad` 建模 op 仍急切三角化并复制到 JS 堆** | `packages/core/src/brep/brep-ops.ts` 的 `solidToShape()` 在默认 `tessellationTiming: 'eager'` 分支调用 `kernel.meshShape(solid, ...)`，构造 `new Float32Array(mesh.positions)`、`new Uint32Array(mesh.indices)`、`new Float32Array(mesh.normals)`、`new Int32Array(mesh.faceGroups)` 并写入 `Shape` 与 `BREP_TESS`；`defer` 分支只是延迟，物化仍写数组。调用点分布于 `api/primitives.ts`、`api/fillet.ts`、`api/brep-operations/joinery-brep.ts`、`brep/primitives-brep.ts`、`cad-runtime/mesh-op-bridge.ts`、`brep/brep-topology.ts`、`brep/deferred-tess.ts`、`occt-kernel/highLevelApi.ts`、`occt-kernel/occtKernel.ts` 等。`app_faicad` 的 `faijs-kernel` 与 `script-host` 创建 runtime 时只传 `{ tessellation: PREVIEW_DENSITY }`，没有 `displayMeshMode: 'handle'` 或等价句柄显示模式。 | `cad.box`、布尔、倒角、变换、草图拉伸等脚本产物仍会在每次执行/预览时复制整份三角化数组到 V8/JS 堆；四端 STEP 导入链路通过 `retessellateHandles()` 掩盖了显示输出，但没有消除建模过程中的 JS 数组物化。 |
| **G2** | **旧 `PartTopology` 仍从 JS 网格数组构建，且三类拓扑职责未区分** | `brep/brep-topology.ts` 调用 `kernel.meshShape()` 获取数组再构造行表；`runtime.ts` 默认 `topoMode: 'auto'` 时只要 `topoMode !== 'off'` 就调 `buildBrepTopology()`，而句柄模式下无 `BREP_TESS` / `meshShapeCache` 缓存时会落入 `buildSolidTopologyRuntime()`（内部必调 `kernel.meshShape`）；`statementCache` / `computeContentKey` 也依赖 `shape.positions` / `shape.indices`。`faijs-kernel` 只 monkeypatch 了 `buildCompoundBrepTopology` 返回 `null`，**单实体 `buildBrepTopology` 仍会触发数组三角化**，且描述符恒为 `topology: null`。C++ `onh_topology_build_for_mesh` 的折线默认按 `mesh.linDefl` 离散，与 `topologyExt.ts` 的 `max(bboxDiag*0.001, 0.01)` 不一致。 | 若 H1 只改 `solidToShape` 而推迟拓扑门控，句柄模式默认参数下仍会调用 `kernel.meshShape`；同时不能把 native mesh 布局句柄误当成持久 `TopoRef` 或直接等同于 `PartTopology`。 |
| **G3** | **legacy 复制路径仍保留且可从部分入口进入** | `CadRuntime.retessellate()` 仍保留 `kernel.meshShape()` + `new Float32Array/ Uint32Array` 路径并标 `@deprecated`；`brep/handle-bridge.ts` 的 `meshHandle()` / `fromHandle()` 仍把 `MeshData` 复制进 `Shape`；`Shape` 类型仍要求必填的 `positions: Float32Array`、`indices: Uint32Array`；共享层仍有 `meshPayload` / `positionsB64` / `indicesB64` / `normalsB64` 与 `b64:` 遗留分支；`cad.import_step({assembly:true})` 与 `cad.import_brep` 仍走 legacy `importStepAssemblyModel` / `loadBrepAssemblyNative` 路径，句柄模式没有覆盖这两个公开入口。 | 类型层面无法静态保证 JS 不持有数组；旧路径仍可能被脚本、旧宿主或能力握手失败的宿主触发；P6 全端清理和旧分支删除尚未完成。 |
| **G4** | **occt-wasm 句柄适配未接入生产宿主** | `wasm-handle-kernel` 只在 `app_faicad` 的 `native-core` 单测中出现；mweb/weapp/web 生产宿主没有创建/注入该 adapter，也没有声明句柄 mesh transport；现有宿主仍走 legacy 数组/字符串路径，且 wasm `importModel` 只支持 `assetBytes` 与 `raw.importStep`，`supportsModelSourceImport` 为 false。 | “occt-native 和 occt-wasm 两个后端都走通 C++/内核内存 + JS 句柄”的目标尚未达成；wasm 端仍受 STEP 字符串解码与预算限制。 |
| **G5** | **部分 CPU 消费路径存在临时读回/过渡复制，且现有 native ABI 未直接给出完整面拾取结果** | Windows 句柄链路存在 CPU 拾取临时读回顶点/索引数组（`PickParts()`）与详情面板 `meshSourceVisibleJson()` 的 lease → base64；句柄模式 STL/3MF 导出仍存在未完成接线。`onh_mesh_pick_json` 当前只返回 `{hit, triangle, distance, point, normal}`（**不含面行/面哈希**），实现为全三角暴力扫描且在扫描期间持有全局 registry 锁；`topologyInfoJson` 的 `pointCount` 是边折线采样点数而非 BREP 顶点数，且不返回 bbox 或拓扑顶点计数。面级 `setFaceColor` / `materialGroups` 仍依赖 JS `faceGroups` 生成的 `faceRanges`。导出按约定豁免，拾取/详情/测量不属于豁免。 | 不能只改一行调用就把 `onh_mesh_pick_json` 当成已完成的原生面拾取；需要 C++ 侧补三角形→面组映射、缩短全局锁持有并做轻量面区间 crosswalk，测量/详情改为内核标量查询。 |
| **G6** | **`cad.load` 之外的一些导入入口和格式覆盖不统一** | `extra/ops/load.ts` 的句柄分支位于格式判断之后，对 STEP/BREP 走 `kernelHandles.importModel`；`kernel-mesh-handles.ts` 的 `AssetSource.format` 只声明 `step` / `stp` / `stpz` / `brep`，而 `cad.load` 白名单仍包含 `svg` / `dxf`，句柄宿主没有声明对应原生 reader，存在句柄模式走模型导入端口时格式不匹配或绕过预期路径的风险。`cad.import_step` 与 `cad.import_brep` 在句柄宿主上也没有统一转发到 handle port。 | 用户看到的 `cad` 导入 API 面未全部纳入句柄契约；格式能力边界需要静态校验并显式报错，不能在任何导入入口退回 JS 数组三角化。 |
| **G7** | **缺少端到端静态/运行时防回归门禁** | 目前有 `kernel-mesh-handles.test.ts` 等句柄导入/精化测试，但没有覆盖“建模 op 句柄模式不得调用 `kernel.meshShape` 数组路径 / 不得产生 `positions` 数组 / 不得出现 `positionsB64`”的全局测试；`Shape.positions/indices` 仍为必填字段使部分调用点可以继续隐藏物化。 | 没有门禁就无法阻止后续新 op 再走 `solidToShape()` 数组分支，也无法量化“全部完成”。 |
| **G8** | **句柄收尾与 runtime 执行锁、同步收集器、同步 getter 及流式预览存在冲突** | `execute` / `append` / `update` 外层已持有 `withExecutionLock`（FIFO Promise 队列，不可重入）；在锁内 `await this.retessellateHandles()` 会排到当前任务之后并永久等待，造成死锁。结果收集函数 `collectDirectResult` 是同步函数，共 5 个调用点（`runtime.ts` 内 execute / append / update / cached / incremental 分支），物化数组后立即写 `statementCache` 与拓扑缓存。`statementCache` 面向所有 `shapeVarNames`，而 `getCachedOutput` / `getLiveOutput` 是同步接口；`faijs-kernel` 现有句柄模式尚无逐语句预览帧。 | 若结果收集内嵌套调用公开带锁的 `retessellateHandles()` 会死锁；若只物化可见终端而不定义非终端/隐藏缓存和同步 getter 契约，宿主读取缓存时会拿到空数组壳；直接默认切 handle 还会让未升级宿主丢预览帧。 |
| **G9** | **shape 句柄域、`generation`、内容键、配置作用域和拓扑引用释放缺少契约** | runtime 手工构造 `{backend, kind:'shape', id:Number(solid), generation:0}`（native import 实际返回 `nativeKernelEpoch()`），未验证当前 `BrepEngineApi` 或 wasm `OcctKernel` 实例与 handle port 共享同一 shape arena；wasm 适配器还放行了 `kind:'mesh'` 输入，且 `contentKey` 为 `wasm-mesh-${id}-${generation}`（每次新生成，非内容键）。`tessellationTiming` 是三角化时机配置，并被 `solidToShape` 经 execution context / 全局状态读取。native topology 句柄对源 mesh 多持一份引用，但 `KernelMeshHandlePort` 与 `displayMeshHandles` 均无对应回收；`faijs-kernel` 和 `script-host` 的 `handleDescriptorsOf` 把 `topology` 写死为 `null`。另外 native `stpz` 导入要求宿主先解压成 `.step`，SVG/DXF 也不是模型 tessellation 导入格式。 | 错误引擎/实例会产生句柄孤岛或错误拾取；用句柄 id 当内容键会使缓存永不命中或误判；公共 FIFO 锁与全局配置易串扰；topology handle 不纳入生命周期管理会连带泄漏源 mesh。 |

## 4. 改进方案

### 4.1 总体设计

把 `cad` 面的显示三角化从“每个 op 急切产出 JS typed array”改为“**内核句柄显示模式（kernel-handle display）**”。模式默认仍为 `'arrays'`，只有在 native 宿主完成 H2 接线后由宿主显式切到 `'handle'`，避免 H1 单独落地时让未升级宿主丢失预览或 selector 输入。

1. **BREP op 只产出 shape 句柄与轻量 Shape 壳**：`cad.box`、布尔、倒角、变换、草图拉伸等 op 继续同步执行 OCCT shape 运算得到 `solid`（BrepHandle）；在 `displayMeshMode === 'handle'` 时不调用 `kernel.meshShape()` 数组接口，只返回带零长度 `positions`/`indices` 占位的壳，并通过内部 `Symbol` 描述符记录 `{ solid, linearDeflection, angularDeflection }`。描述符的 deflection 在 op 处按既有规则一次性解析（保留 `segments` 与 bbox 相对精度语义），供 runtime 异步物化使用，不进入脚本 JSON。所有 `solidToShape` 调用点保证产物已通过 `fromBrep` / `setBrep` 写入 BREP 槽；物化前核对 `brepOf(shape)` 与描述符 `solid` 一致，绝不只凭 `solidCache.get(partName)` 猜句柄。
2. **配置与三角化时机解耦**：在 `CadRuntime` 选项中新增正交的 `displayMeshMode?: 'arrays' | 'handle'`（默认 `'arrays'`），不再给表示时机的 `tessellationTiming` 增加 `'handle'` 第三态。`tessellationTiming: 'eager' | 'defer'` 仅服务数组模式。runtime 把 `displayMeshMode` 存在实例字段中，并只在 `runInCtx` 内写入 `ExecutionContext` 供 `solidToShape` 读取；禁止在 context 外调用全局 setter（消除 `createRuntime` 构造时全局写 `tessellationTiming` 造成的跨实例串扰）。直接脱离 runtime 上下文调用 TS `solidToShape` 仍按 `'arrays'`。
3. **静态能力门控与 shape 句柄域绑定**：
   - `KernelMeshHandlePort` 新增必需方法 `supportsBrepEngine(kernel: BrepEngineApi): boolean` 与 `shapeHandleOf(brepHandle: BrepHandle): KernelHandle`。前者由 adapter 核对 `BrepEngineApi` 实例是否正是本端口包装的 OCCT 内核；后者返回带真实 `generation`（native 内核 epoch / wasm 内核 epoch）的 `kind:'shape'` 句柄。runtime 和宿主一律通过 `port.shapeHandleOf(brepOf(shape))` 取得 shape 句柄，禁止手写 `{ id: Number(solid), generation: 0 }`。
   - `createRuntime(ports, libs, { displayMeshMode: 'handle' })` 在 `ports.kernelHandles` 缺失、`meshTransport` 不满足宿主协议或 `supportsBrepEngine(getBrepApi())` 为 false 时，在 `createRuntime` 阶段抛 `E_HANDLE_DISPLAY_UNAVAILABLE`；运行中切换 BREP 引擎后在下次执行前重新做同一静态校验。任何检查都不使用 try/catch 回退。
   - `app_faicad` 的 `faijs-kernel` / `script-host` 只有在 `displayMeshMode === 'handle'` 的配置被显式开启、`hostNativeBufferCaps()` 通过、`getHandleMeshPort()` 可用且句柄描述符/预览协议已升级时，才向 `createRuntime` 传 `displayMeshMode: 'handle'`。未升级的宿主显式保持 `'arrays'` 并在能力快照中如实标识，不由 faijs 在 handle 内部自行降级。
4. **锁内私有物化与两阶段异步结果收集**：
   - 把句柄物化逻辑抽为 runtime **不加锁私有方法** `resolveDisplayMeshHandlesUnlocked(targets, options)`；公开 `retessellateHandles()` 只做 `withExecutionLock` 包装并调用它。`execute` / `append` / `update` 等已持有锁的路径只能直接 `await resolveDisplayMeshHandlesUnlocked`，严禁嵌套 `await this.retessellateHandles()`（避免 FIFO 自死锁）。
   - `collectDirectResult` 改为 async（同步改造全部 5 个调用点，覆盖 execute/append/update/cached/incremental 路径），顺序固定为：同步产出 Shape 壳 → `await resolveDisplayMeshHandlesUnlocked` 物化目标句柄并写 `shape.mesh` / `faceRanges` → 计算 `statementCache` 内容键 → 按模式生成轻量拓扑状态与 `ExecutionResult`。
   - 脚本收尾默认只为可见终端（含 compound/装配的可见叶）物化显示 mesh，不为隐藏变量和非终端中间变量三角化。`statementCache` 中未物化的条目显式标 `displayResolved: false`；需要按需显示时调用新增公开异步方法 `await runtime.ensureDisplayMesh(partName)` 物化并纳入 `displayMeshHandles` 生命周期。
   - 同步 `getCachedOutput()` / `getLiveOutput()` 在 handle 模式只做同步读取：若目标 `shape.mesh` 尚未解析，抛 `E_DISPLAY_MESH_NOT_RESOLVED` 并提示调用 `ensureDisplayMesh()`，绝不触发同步/异步数组物化，也不返回伪装成完整几何的全零壳。
   - 增量预览/流式帧采用独立的轻量句柄帧事件（只含 `KernelHandle` / `MeshInfo` 与 occurrence 信息），不携带 `positions/indices`。宿主支持句柄流式帧时可逐语句预览；H2 完成前 native 生产宿主不启用建模 handle 模式，从机制上避免静默丢预览帧。
5. **Shape 类型演进分两步**：
   - 第一步（兼容期）：`Shape.positions` / `Shape.indices` 保留必填类型但一律为零长度 `HANDLE_EMPTY_POSITIONS` / `HANDLE_EMPTY_INDICES`；`shape.faceRanges` 允许由 crosswalk 写入每 BREP 面对应的三角形 `{start,count}` 轻量区间，以维持 `setFaceColor` / `setFaceMaterial` 语义；显示顶点/索引只认 `shape.mesh` + `MeshInfo`。
   - 第二步（独立 breaking major）：将 `Shape.positions/indices` 改为 arrays 模式专属可选字段或拆出 `HandleShape` / `LegacyMeshShape` 类型，删除必填数组约束；按仓库规则同步 `test-d`、API 覆盖基线与发布说明。
6. **内容键与生命周期**：
   - `MeshInfo.contentKey` 的契约是“同一后端对相同几何三角化缓冲与精度参数的确定性内容指纹”，不能含 mesh 自增 id/generation。native 修正哈希输入使精度 header 真正参与哈希（当前代码构造了 `header` 却 `(void)header`）；wasm 适配器直接在 wasm `HEAPU8` view 上按块做 FNV 哈希（只产生临时 view、不分配 mesh 大数组），保证同模型同精度重复三角化得到相同 `contentKey`。
   - `statementCache.outputContentKey` 只在 mesh 已物化时使用真实 `MeshInfo.contentKey`；未物化条目使用带显式标记的临时键（含当前 BREP 句柄、内核 epoch 与已解析精度），且只用于定位缓存壳，**不得作为“几何未变/可复用拓扑身份”的证据**。
   - `displayMeshHandles` 是 runtime 唯一 mesh 引用持有表；私有 `displayTopologyHandles: Map<DisplayKey, KernelHandle>` 与之并列持有 `kind:'topology'` 引用。替换句柄时先为新 mesh 及（如需立即构建的）新 topology 各建立引用，成功后再先 `releaseTopology` 后 `releaseMesh` 旧句柄；任一步失败回滚本次新建句柄并保留旧有效显示句柄，`dispose()` / `releaseProject()` 清空两表。`topologyCache` 中遗留的 `PartTopology` 不得跨 mesh generation 复用；换 mesh 句柄或换密度**绝不清空 `TopoJournal`**。
7. **显示拓扑布局与 crosswalk**：
   - `KernelMeshHandlePort` 通过可选组合对象 `meshTopology` 表达原生显示拓扑布局能力；`meshTopology` 存在即静态代表该后端支持拓扑布局构建/查询/引用计数，不再在端口上散放 optional 方法后用 try/catch 探测。`RenderMeshDescriptor` 同步新增可选字段 `topologyLayoutStatus?: 'not-built' | 'ready' | 'not-supported'` 与 `topologyRevision?: number`（后者变化只更新拓扑字段，不触发网格重传）。wasm 未实现 native registry 前不提供 `meshTopology`，描述符 `topology: null` 并标 `topologyLayoutStatus: 'not-supported'`。
   - `onh_topology_*` 布局句柄按需异步构建（公开 `runtime.ensureDisplayTopology(partName)` 或拾取/高亮首次需要时触发），**不在每次脚本执行收尾对所有零件同步构建**。布局使用的边折线 deflection 统一由 faijs 按 `max(bboxDiagonal*0.001, 0.01)`（从 `meshInfo(mesh).bbox` 计算）显式传入并统一 `source` 参数，与 `topologyExt.ts` 对齐；bbox 从 `meshInfo` 读，BREP 面/边/顶点计数通过 `getSubShapes` 返回的句柄数组长度获得（临时句柄及时释放），不使用 `topologyInfo.pointCount` 充当拓扑顶点数。
   - faijs 新增 `topology/display-crosswalk.ts`，按 `(mesh.id, mesh.generation)` 管理轻量映射：`faceGroupRow ↔ faceHash ↔ BREP face 序号/句柄` 与三角形区间。构建时使用 `getSubShapes` 句柄表与 `kernel.isSame` / 哈希冲突队列消歧，**不读取 positions/indices 到 JS**；映射表随 mesh 句柄释放同步删除。它是 `view-bridge.ts` 的数据源，不直接生成 `TopoKey`。

### 4.2 分阶段实施计划

#### 阶段 H0：端口契约、原生 C ABI 基础补齐与静态门禁（faijs + app_faicad）

- **faijs `kernel-mesh-handles.ts` 契约**：
  - `KernelMeshHandlePort` 新增 `supportsBrepEngine(kernel: BrepEngineApi): boolean`、`shapeHandleOf(brepHandle: BrepHandle): KernelHandle` 和 `meshFaceRanges(mesh: KernelHandle): ReadonlyArray<{ faceGroupRow: number; faceHash: string; start: number; count: number }>`（`start`/`count` 单位统一为**三角形**而非索引下标；`faceGroupRow` 保留原生面组行号，避免把未三角化面跳过后错当连续面序号）。
  - 新增 `KernelMeshTopologyLayoutPort` 并通过可选组合属性 `meshTopology?: KernelMeshTopologyLayoutPort` 挂载：`buildForMesh(mesh, { deflection, source }): Promise<KernelHandle>`、`info(topology): TopologyLayoutInfo`、`retain(topology): void`、`release(topology): void`。JSDoc 明确它是绑定显示 mesh 的布局缓冲，不是 `TopoRef`。补充 `TopologyLayoutInfo` 字段：`mesh`、`faceGroupCount`、`edgeGroupCount`、`polylinePointCount`、`linearDeflection`（不包含伪造的 bbox 或拓扑顶点计数）。`RenderMeshDescriptor` 增加可选 `topologyLayoutStatus?: 'not-built' | 'ready' | 'not-supported'` 与 `topologyRevision?: number`；`RetessellateHandlePartResult` 增加 `topology?: KernelHandle | null` 与 `topologyLayoutStatus?: 'not-built' | 'ready' | 'not-supported'`。
  - `MeshInfo` 补充 `surfaceArea?: number`、`volume?: number`（native C++ 已返回，消除 `native-handle-kernel.ts` 局部类型分叉）；明确 `meshTransport` 联合类型已包含 `'native-buffer' | 'wasm-memory-view' | 'chunk'`，本阶段不再重复改 union，只校验各宿主声明值与 adapter 实现一致。
  - 补充 `contentKey` 内容寻址语义与 `meshShapeHandle` 引用计数约定；`AssetSource.format` 与端口支持的直接导入格式通过新增 `supportedModelFormats: ReadonlyArray<'step' | 'stp' | 'brep'>` 明确声明（native 原生不直接读压缩 `.stpz`）。
- **native C ABI 最小补齐（仅 `occt-native` / `occt-native-host`）**：
  - 导出轻量标量接口 `onh_shape_epoch()` 返回 `nativeKernelEpoch()`；`occt-native-host` 的 `shapeHandleOf()` 用它构造 `generation` 正确的 shape 句柄，并在 `supportsBrepEngine()` 中核对自己包装的 native BREP 引擎实例身份。
  - 扩展 `onh_mesh_pick_json`：命中 JSON 增加 `faceGroupIndex`（三角形所属面组行号）与 `faceHash`；在 native `MeshEntry` 中一次性预计算三角形 → 面组行映射（内存留在 C++）。射线遍历前在全局 `g_registryMutex` 内只完成 mesh 引用/快照指针获取，**扫描期间释放全局锁**，避免大模型拾取阻塞全部 mesh 上传/释放；大模型面拾取增加或复用 C++ 侧空间加速结构，禁止全场景反复全三角暴力扫描成为主路径。
  - 修正 `onh_mesh_keep` 计算 `contentKey` 时未使用 `header` 的问题，使线性/角度精度参与内容键；`onh_topology_build_for_mesh` 未显式传 `options.deflection` 时改用与 `topologyExt.ts` 一致的 `max(bboxDiagonal*0.001, 0.01)`。同时收窄 `onh_topology_build_for_mesh` 的全局 `g_registryMutex` 范围：只在锁内定位源 mesh、校验代次并增加源 mesh 引用计数后释放锁，在锁外执行耗时 `wireframe()` 与折线缓冲拷贝，再重新加锁登记 topology 条目（若登记前源 mesh 已失效则回滚新建资源并报错），避免后台折线计算同样卡住全局 registry。`topologyInfo` JSON 保留旧 `pointCount` 字段作兼容，同时新增语义明确的 `polylinePointCount`，文档注明二者都是折线点数。
  - native-host 的 `NativeHandleKernelPort` 已有 `buildTopologyForMesh` / `topologyInfo` / `retainTopology` / `releaseTopology`，用薄封装映射为 `meshTopology` 端口组与 `meshFaceRanges`（native 侧返回每面区间轻量表，不复制整份顶点/索引到 JS）；`supportsBrepEngine` 精确比对注入给 faijs 的 native BREP 引擎实例。
- **runtime 配置与静态守卫**：
  - 在 `runtime.ts` / `runtime-state.ts` 增加实例级 `displayMeshMode` 与 execution context 字段（默认 `'arrays'`），实现 `createRuntime` 内部静态门控（port 存在、transport 匹配、`supportsBrepEngine(getBrepApi())`）及引擎切换后的执行前复检（宿主侧的第 ③ 项描述符消费接线自检在宿主选择传参前完成）；禁止 context 外全局 setter。
  - 增加**限定调用路径的 AST/结构守卫**：只约束 `displayMeshMode === 'handle'` 分支和 handle 收尾/导入入口不得调用 `kernel.meshShape`、`tessellate`、`meshBatch`、`buildSolidTopologyRuntime`、`buildCompoundTopologyRuntime`、`materializeTessellation` 数组物化、`CadRuntime.retessellate()`、`meshHandle/fromHandle` 及 `positionsB64/indicesB64/normalsB64` 生产函数；legacy `'arrays'` 分支明确豁免，避免一刀切 grep 误伤保留代码。最终由运行时 spy 断言兜底。
- 退出条件：`test-d` 正向/负向类型测试与 API 参数覆盖通过；无 port、`meshTransport` 不符或 `supportsBrepEngine` 返回 false 时 `createRuntime({displayMeshMode:'handle'})` 均抛 `E_HANDLE_DISPLAY_UNAVAILABLE`；legacy `eager`/`defer` 测试全绿。

#### 阶段 H1：`cad` 建模 op 句柄三角化、锁安全收尾与最小拓扑切流（核心缺口 G1，前移 G2 阻断子集）

- **改造 `solidToShape` 与延迟描述符**：
  - 在 `packages/core/src/brep/brep-ops.ts` 中按 execution context 的 `displayMeshMode === 'handle'` 分支：不读全局 `tessellationTiming`，不调用 `kernel.meshShape()`，只构造 `{ positions: EMPTY, indices: EMPTY }` 壳并附内部 `Symbol` 描述符 `{ solid, linearDeflection, angularDeflection }`。保留 `eager` / `defer` 旧分支给 `'arrays'` 模式。
  - 在 `packages/core/src/brep/deferred-tess.ts` 提供纯句柄物化函数 `materializeHandleTessellation(shape, port, overrides?)`：校验 `brepOf(shape)` 存在且与描述符/override 的 `solid` 一致，经 `port.shapeHandleOf(solid)` 取得合法 `kind:'shape'` 句柄后调用 `port.meshShapeHandle()`，写入 `shape.mesh` 并移除临时描述符；不写 `positions/indices/normals/faceGroups/BREP_TESS`。物化失败时不留下半成品 `shape.mesh`。
  - 审计所有 `solidToShape()` 裸返回值：凡返回给脚本/终端结果的必须经 `fromBrep` / 对应 holder 构造器写入 BREP 槽，确保 `brepOf(shape)` 可用；修复不走 BREP 槽的旁路 `primitiveBrep` / `mesh-op-bridge` 壳构造。
- **改造 `CadRuntime` 锁安全收尾与缓存/getter 契约**：
  - 将 `retessellateHandles` / `retessellateCompoundLeaves` 内部主体抽为不加锁私有方法；`execute` / `append` / `update` / 增量缓存路径中的 async `collectDirectResult` 直接调用该私有方法，只物化可见终端的 BREP 实体及 compound 可见叶。物化失败执行原子回滚：释放本次已新建的 mesh（及 topology）引用，恢复旧 `displayMeshHandles` 与上一版有效 `Shape.mesh`。
  - `statementCache` 仅缓存轻量壳、BREP 槽和解析状态：已物化条目使用 `MeshInfo.contentKey`；未物化隐藏/非终端条目标 `displayResolved:false`，不触发三角化。新增公开异步 `ensureDisplayMesh(partName): Promise<Shape | CompoundShape | undefined>`，按需物化指定缓存条目并统一计入 `displayMeshHandles`（compound 用 `<part>#<leafIndex>` / occurrence 稳定键），同样支持换精度先取新后释放旧。
  - `getCachedOutput()` / `getLiveOutput()` 在 handle 模式移除 `materializeTessellation()` 调用：已解析项原样返回；存在条目但未解析显示 mesh 时抛 `E_DISPLAY_MESH_NOT_RESOLVED`（提示先 `await ensureDisplayMesh`）；不存在仍返回 `undefined`。
- **最小拓扑切流（必须在 H1 完成，不能拖到 H2）**：
  - `collectDirectResult` 及 `buildBrepTopology` / `buildCompoundBrepTopology` / `buildTopologyFromMesh` 的内部调用处在 `displayMeshMode === 'handle'` 时直接跳过所有 legacy `PartTopology` 数组构建，**即使调用方未传 `topoMode`（默认 `'auto'`）或显式传 `'brep'` 也绝不落入 `buildSolidTopologyRuntime`**；`topologyCache` 不写入任何旧 mesh 或 legacy 模式遗留的条目，`getTopology(partName)` 无当前有效显式拓扑源时返回 `undefined`。
  - 新增 JSON 可序列化的 `ExecutionResult.topologyStatus?: Record<string, 'not-built' | 'display-layout-only' | 'ready' | 'unsupported'>` 与 runtime 同名查询方法，表示 `ExecutionResult.topology`（`PartTopology`）的可用状态，不表示 `TopoJournal` 状态。H1 未显式提供 selector runtime 时对应零件状态为 `'not-built'`，`ExecutionResult.topology` 不包含该零件伪空行表。`TopoJournal` 若存在则独立存于 Shape slot，不受 `topologyCache` 清空或换 mesh 影响。
  - `faceHints` 在 handle 模式不从 `PartTopology` 伪造：尚未切换到 `TopoJournal` 持久解析的旧命名路径在 handle 模式显式报“持久命名解析未就绪”错误；字符串几何 selector / `Selection` 若直接基于 BREP 句柄可正常工作则保持原语义，并为二者分别写测试钉死，不允许静默选错边。
- **清理直接数组调用点与面区间来源**：
  - 逐一处理 `api/primitives.ts`、`api/fillet.ts`、`api/chamfer.ts`、`api/brep-operations/joinery-brep.ts`、`brep/primitives-brep.ts`、`cad-runtime/mesh-op-bridge.ts`、`brep/brep-topology.ts`、`brep/deferred-tess.ts`、`occt-kernel/highLevelApi.ts`、`occt-kernel/occtKernel.ts` 的 `kernel.meshShape` / `meshShape` 解包调用：生成 `Shape` 的点统一走 `solidToShape` handle 分支；纯 CPU 查询/高级 legacy API 标记为 arrays-only，handle 模式要么用内核句柄/BREP handle 查询返回轻量结果，要么显式抛不支持错误，绝不内部复制 mesh 数组。
  - handle 模式的 `faceRanges` / `materialGroups` 改由 `display-crosswalk.ts` 通过 `port.meshFaceRanges(mesh)` + `getSubShapes` 面句柄顺序对齐生成（每面一条三角形区间），供 `setFaceColor` / `setFaceMaterial` 与渲染分面使用，不触碰完整 `faceGroups` typed array。
- **本阶段宿主接入限制**：`faijs-kernel` / `script-host` 在 H1 只提供测试注入开关，**生产默认不开启 `displayMeshMode:'handle'`**，等 H2 完成描述符/预览协议和删除 monkeypatch 后再切生产默认。
- 退出条件：默认 `topoMode:'auto'` 与显式 `'brep'` 下，建模 handle 脚本 spy `kernel.meshShape` / `tessellate` / `meshBatch` 次数均为 `0`，`Shape.positions.length === 0` 且可见终端 `Shape.mesh` 有效；`execute`/`append`/`update` 全程无锁内公开 API 自等待（带 watchdog 超时断言）；同步 getter 未解析抛 `E_DISPLAY_MESH_NOT_RESOLVED`，`ensureDisplayMesh` 后可正常读取句柄；`setFaceColor` 面区间映射正确；legacy 数组模式零回归。

#### 阶段 H2：显示描述符/预览协议、原生拓扑布局与 crosswalk、导入 API 对齐（缺口 G2、G6、G8、G9）

- **runtime 与 native-host 拓扑布局接线**：
  - native-host 通过 H0 的 `meshTopology` 组合端口复用已有的 `buildTopologyForMesh` / `topologyInfo` / `retainTopology` / `releaseTopology`。由于现有 `buildTopologyForMesh` 在 JS 侧是同步 `wire` 调用并会触发 C++ `wireframe`，**放到 microtask 里执行仍然会阻塞所在 JS 线程**；因此 native-host 的 `meshTopology.buildForMesh` 必须在独立于 UI/渲染线程的原生后台工作线程（或独立 worker 隔离的 host 调用通道）中执行该构建，再 resolve 为 `Promise<KernelHandle>`（后续如需再平滑替换为 C ABI job，端口签名不变）。faijs 只提供按需 `await runtime.ensureDisplayTopology(partName)`，不在 `execute` 收尾默认对所有零件构建。
  - runtime 用私有 `displayTopologyHandles: Map<DisplayKey, KernelHandle>` 持有一份 topology logical ref，释放时先 `meshTopology.release(topology)` 再 `releaseMesh(mesh)`。构建 topology 时从 `meshInfo.bbox` 计算统一折线 deflection 并传入 `{ deflection, source }`，保证边分组参数与 faijs `topologyExt` 对齐；bbox 只从 `meshInfo` 读，group 计数注明是布局组数，`polylinePointCount` 明确是折线点数。
  - 拓扑布局异步结果必须带请求时的 `(mesh.id, mesh.generation)`：完成时若该零件已换成新 mesh 句柄，立即释放这个过期 topology 句柄并丢弃结果，禁止附到新 mesh 上。
- **faijs crosswalk 与拓扑重构方案的接缝**：
  - 实现 `packages/core/src/topology/display-crosswalk.ts`：以 `(mesh.id, mesh.generation)` 为键，保存每 BREP 面对应的 `{ faceGroupRow, faceHash, triangleStart, triangleCount, faceIndex1 }`（`faceIndex1` 为 `getSubShapes(shape, 'face')` 的 1 起序号）与 BREP face 句柄，用 `faceHash` + `kernel.isSame` 处理重复哈希，不读取 JS 顶点/索引数组。crosswalk 为表内子形状句柄持有独立一份引用，映射销毁（换 mesh/`dispose`）时按 BREP 引擎句柄释放规则释放这些自建句柄，绝不动 `Shape` slot / `TopoJournal` 自己的句柄。
  - 提供 faijs 同步方法 `resolveDisplayFaceHit(shape, hit): { faceIndex1: number; brepHandle: BrepHandle } | undefined`（返回的 `brepHandle` 借用 crosswalk 内句柄，调用方不得 release）：校验 `hit.mesh` 与当前 `shape.mesh` 的 id/generation 完全一致，按 `faceGroupIndex` 查 crosswalk；查不到或代次过期返回 `undefined`。`resolveDisplayFaceHit` 只做 mesh 拾取标量 → 当前 BREP 面身份转换，职责单一，不内部分支去查 `TopoKey`。
  - 与 `2026-12-26-topology-system-refactor-plan.md` 的 `view-bridge.ts` 对接：由 `view-bridge.ts` 调用 `resolveDisplayFaceHit` 取得 `brepHandle` 后，再反查 `TopoJournal` 得 `TopoKey`（查不到返回 `undefined`）。本方案 H2 出口只用自己的单元测试 + 模拟 journal 回调测试钉死 crosswalk 契约，**不要求拓扑重构方案的 `view-bridge.ts` 先完成**；若拓扑重构 P4.1 已先合并，则顺手执行联合集成测试，否则该联合测试登记在拓扑方案 P4.1 出口执行，不阻塞本方案 H2 独立发布。
- **描述符下发与宿主 monkeypatch 清理**：
  - `RetessellateHandlePartResult` 携带 `topology: KernelHandle | null` 与 `topologyLayoutStatus: 'not-built' | 'ready' | 'not-supported'`；runtime 另提供 `getDisplayTopologyHandle(displayKey): { topology: KernelHandle | null; topologyLayoutStatus: 'not-built' | 'ready' | 'not-supported'; topologyRevision: number }`，数据源同为 `displayTopologyHandles` 映射。`handleDescriptorsOf` 在 `faijs-kernel/index.js` 与 `script-host/index.js` 从该 getter 填充描述符字段，不再恒写 `null`。
  - 删除 `faijs-kernel` 中 `runtime.buildCompoundBrepTopology = () => null` 的 monkeypatch，改由 H1 的 `displayMeshMode` 内部静态分支控制。换 mesh 时下发的新 `RenderMeshDescriptor` 立即携带新 `mesh`、`topology: null`（状态 `'not-built'`）与递增的 `topologyRevision`。
  - 布局句柄由宿主在需要原生高亮/拓扑布局时通过 native-core 桥命令显式调用 `ensureDisplayTopology(partName)` 触发（其返回类型定为 `Promise<{ mesh: KernelHandle; topology: KernelHandle; topologyLayoutStatus: 'ready' | 'not-supported'; topologyRevision: number }>`；端口无 `meshTopology` 时抛明确不支持错误而非返回假句柄）。完成后宿主比较返回的 mesh id/generation 与当前描述符是否一致：一致才发送只更新拓扑字段的轻量描述符更新消息 `{ partName, mesh, topology, topologyLayoutStatus, topologyRevision }`（`meshVersion` 不变，避免重传顶点缓冲），不一致则丢弃并把新句柄归还 runtime 生命周期回收（不保留引用）。
  - native 渲染器高亮直接使用 native lease / topology layout buffer；JS 侧不需要为渲染拿回 `positions/indices`。
- **句柄流式预览协议与生产切换门控**：
  - 定义轻量增量句柄帧消息：只包含 part/occurrence 标识、`KernelHandle` mesh 描述符、`MeshInfo` 元数据与释放代次，不包含任何顶点/索引/base64；runtime 在语句完成且该语句是可见终端候选时可发出句柄帧。若宿主尚未支持消费增量句柄帧，能力快照明确写 `handleStreamingPreview: false`，不发送数组预览冒充支持。
  - native 生产宿主只有同时满足 `hostNativeBufferCaps()`、handle port 的 `supportsBrepEngine` 为真、`handleDescriptorsOf` 与增量句柄帧消费已就绪（或宿主显式配置关闭逐语句预览并已在 UI 声明）时，才在 `createRuntime` 传 `displayMeshMode: 'handle'`。升级完成后 `faijs-kernel` / `script-host` 的 native-buffer 默认配置切为 `'handle'`，能力快照继续如实记录 `meshTransportMode: 'mesh-handles'`。
- **导入入口统一（定案，不再留“开发前二选一”）**：
  - `cad.load`：句柄模式下 `step` / `stp` / `brep` 走 `port.importModel`；`stpz` 先由宿主 `assets.resolveModelSource` 按既有规则解压为临时 `.step` 并以 `format:'step'` 传给 `importModel`，完成后立即删除临时文件（不依赖 `port.supportedModelFormats` 直接含 `'stpz'`）。`svg` / `dxf` 属于矢量→BREP 草图格式，**不传给模型网格 `importModel`**：在 handle 宿主上走专用 SVG/DXF 解析器生成 BREP shape 句柄后再经 handle 显示链三角化；若该宿主尚无对应解析器，则静态能力校验明确抛 `E_IMPORT_FORMAT_UNSUPPORTED`，绝不指引或自动回退到会产生 JS 三角化数组的 legacy 分支。
  - `cad.import_step`（含 `{ assembly: true }`）与 `cad.import_brep` 在 handle 宿主上**统一转发到 `port.importModel` + `finishModelImport` 句柄建壳器**，保持原 API 的返回类型与装配语义（单位、变换、part 名称与 legacy 做 golden 对比）；不允许报“请改用 `cad.load`”来绕过公开 API。若 native `importModel` 对 `brep` 或 assembly 参数支持尚缺，先在 native importer 补齐参数与结果映射，测试通过后才开放。
- 退出条件：handle 模式下 `cad.load`（含 `stpz` 解压路径）、`cad.import_step`（含 `assembly:true`）与 `cad.import_brep` 产物无 JS 三角化数组；SVG/DXF 进入专用 BREP 路径或明确能力错误；两个宿主均不再 monkeypatch `buildCompoundBrepTopology`，`RenderMeshDescriptor.topology` 按实际布局状态下发且永不跨代错配；native 生产 handle 切换门控与句柄流式预览测试通过。

#### 阶段 H3：`occt-wasm` 句柄链路生产接入（缺口 G4、G9）

- **实例与句柄域绑定**：`createWasmMeshHandleAdapter(owner)` 只能绑定**当前为 faijs BREP 引擎提供算力的那个 `OcctKernel` 实例**；`supportsBrepEngine(kernel)` 核对该实例身份，`shapeHandleOf(brepHandle)` 校验后端为该实例并返回真实内核 epoch/generation。修正 `meshShapeHandle` 入口校验：只接受 `kind:'shape'` 且 `backend === 'occt-wasm'` 的句柄，**删除把 `kind:'mesh'` 当作 shape 放行的错误分支**。
- **端口补齐与预算**：
  - `meshTransport` 类型在 `kernel-mesh-handles.ts` 已包含 `'wasm-memory-view' | 'chunk'`，本阶段只需各 wasm 宿主握手如实声明。实现 `meshFaceRanges`（直接在 wasm 内存 view 上逐行读取小型 `faceGroups` 映射为三角形区间，不创建完整 typed array）。
  - `importModel` 支持从宿主资产表取 `assetBytes` 走 `raw.importStep` 建 BREP shape，`supportedModelFormats` 声明为 `['step', 'stp']`（仅实际支持项），明确拒绝 `nativeFile` 与 `stpz` 原始压缩字节（或先由宿主解压成 step `assetBytes`），保持 `maxStepBytes` / `maxScriptLines` / `maxAssetBytes` / `maxTriangles` 预算。
  - `contentKey` 改为确定性内容哈希：通过 `getRawModule()` 的 `HEAPU8` 临时视图按 64 KiB 窗口流式计算 FNV 哈希（覆盖 positions、indices 与 deflection 字节），每次调用重新获取 `HEAPU8` 防 memory grow 失效，不分配完整 JS 顶点/索引数组。
  - `meshTopology` 在 wasm 端不提供：描述符 `topology` 为 `null`、`topologyLayoutStatus` 为 `'not-supported'`、`topologyStatus` 为 `'unsupported'` 或 `'not-built'`（按 `PartTopology` 是否显式注入），能力矩阵明确写出 wasm 暂无 native topology registry。wasm 面拾取若 raw kernel 已有句柄式射线查询接口则包装该接口，否则本阶段在 wasm 明确声明原生面拾取能力未接入，**禁止为拾取把整份 positions/indices 拷到 JS**。
- **宿主接线与渲染消费**：在 `app_faicad` 的 web/mweb/weapp（以及需要的 worker 宿主）创建绑定同一 `OcctKernel` 实例的 adapter，挂到 `HostPorts.kernelHandles`：
  - 主线程 WebGL 在 `withMemoryView(mesh, ref, fn)` 内用临时 `HEAPF32/HEAPU32` subarray 上传，回调返回后 view 即失效且不保存引用；每次调用重新取 view 以兼容 wasm memory grow。
  - Worker 消费只通过 `copyMeshChunk()` 分块读取（单块 ≤ 4 MiB，边下边消费），禁止整份复制到单个 JS typed array、禁止拼接缓存或进快照。
  - wasm 宿主在 H1 + 本阶段测试通过后传 `displayMeshMode: 'handle'`；`occt-wasm` 的 shape handle / mesh handle 留在 wasm 内存中，JS 只持数值句柄与 `MeshInfo`。超预算或上游不支持的输入直接报明确错误，不回退 JS 数组。
- 退出条件：mweb/weapp/web 的句柄模式 STEP 导入、`cad.box`/布尔/倒角等建模 op、显示描述符走 wasm handle port；内容键重复三角化稳定；不同 `OcctKernel` 实例或 `kind:'mesh'` 输入被拒绝；单测 + Node 真实 wasm 冒烟 + 至少一个浏览器端集成测试证明无 `positionsB64`/整份 mesh typed array 分配，worker chunk 峰值块大小与瞬时释放断言、预算拦截用例全部生效。

#### 阶段 H4：CPU 消费路径、导出闭环与 legacy 收敛（缺口 G3、G5）

- **面拾取闭环（全 native 四端）**：
  - Windows `PickParts()` 句柄路径不再读取 positions/indices 到 C# 或 JS 数组，改为调用 native `onh_mesh_pick_json`（或宿主封装的同一 ABI），取得 `{hit, triangle, faceGroupIndex, faceHash, distance, point, normal}`。射线扫描使用 H0 的 native 三角形→面组映射与 C++ 空间加速，扫描期间不持有全局 registry 锁。非句柄 legacy 路径才保留 `PickParts()` 数组读取。
  - 拾取结果交给 faijs `resolveDisplayFaceHit`（或宿主向 faijs 发起的等价内部 RPC）解析到当前 `Shape` 的 BREP face 序号/句柄。需要持久 `TopoKey` 的上层选择服务在拓扑重构方案落地后调用 `view-bridge.ts` 完成 `TopoKey` 反查；`view-bridge` 未返回 `TopoKey` 时明确返回 `persistent: false` 的当前快照选择信息，不伪造 role。任何 `hit.mesh` 与当前显示 `mesh` generation 不一致的结果都判过期丢弃。
  - Android/iOS/鸿蒙核对现有 `onh_mesh_pick_json` 调用路径，统一消费新返回的 `faceGroupIndex`/`faceHash` 标量与 faijs crosswalk。**点/边拾取的完整原生交互不在本阶段补齐**：边高亮等 native 覆盖层如消费 `meshTopology` 的折线缓冲，只走 native buffer lease 在宿主原生层绘制，不在 JS 生成折线 `Float32Array`。
- **详情与测量零整网格复制**：
  - `meshSourceVisibleJson()` 去掉 lease → base64 分支，改由 `meshInfo`（顶点数、三角形数、bbox、表面积、体积）与轻量拓扑计数生成 JSON 标量；C++ 计算统计，JS/C# 只收轻量 JSON。
  - 精确测量（长度/面积/体积/两实体距离等）优先调用 BREP 内核句柄测量接口；显示包围盒/三角形统计从 `meshInfo` 读取。确需基于三角网格的专项测量由 C++ 在持有 lease/内部快照期间直接算标量返回，不把完整 mesh 留在 `lastRun` 或 `statementCache`。
- **导出豁免闭环**：保持导出不重写为 JS 三角化逻辑。STEP 走现有 shape handle 导出；针对当前句柄宿主 STL/3MF 导出未接通的问题，用导出豁免实现 native 直接导出桥（优先）或导出期 lease 分块读取并立即释放临时缓冲的桥接，导出结束即归还引用。消除句柄模式 STL/3MF 抛未支持错误的状态，使 H5 三格式导出测试真实可过。
- **legacy 清理（P6）**：
  - `CadRuntime.retessellate()`、`meshHandle()`、`fromHandle()` 和 arrays 三角化路径明确为 `'arrays'` 模式专用；在 handle 模式被调用时直接抛明确模式错误并提示 `retessellateHandles` / `ensureDisplayMesh`，不静默切模式或转数组。JSDoc 的 `@deprecated` 只放在标准 tag 中，不在说明正文罗列别名/兼容写法。
  - 四端 native-buffer 宿主默认切换 handle 后，在 `app_faicad` 清理其生产路径中的 `meshPayload` 的 `b64Of` / `positionsB64` / `indicesB64` / `normalsB64` 生产引用、legacy `attachImportedMesh` / `mergePartMeshes` 生产引用、MeshCache 数组读写调用、legacy STEP `b64:` 导入分支。非 native 或显式 legacy 测试入口是否继续保留由能力白名单静态界定，不得在 handle 分支可达。
  - `Shape.positions/indices` 改可选/拆 `HandleShape` 类型放到**独立 breaking major PR**，不在本轮直接改破坏类型；本轮以类型注释 + 运行期空占位断言 + `test-d` 固定兼容契约。
- 退出条件：handle 模式生产代码路径中零 `kernel.meshShape` 数组调用、零 `positionsB64/indicesB64/normalsB64` 生产与解码、零非导出整网格 lease 读回；面拾取结果经 faijs crosswalk 定位正确 BREP 面，详情/测量标量与几何真值一致，STEP/STL/3MF 三格式导出在 handle 建模产物上全部成功；显式 legacy 模式仍可运行但不会被 native-buffer 宿主自动选中。

#### 阶段 H5：验证矩阵、两仓门禁与分端发布收口

- **faijs 测试（新增能力全部覆盖 L1 引用与 L2 参数）**：
  - 契约与静态门控（`packages/core/test/cad-runtime/kernel-mesh-handles.test.ts` 及新测试文件）：`displayMeshMode:'handle'` 无 port、无合法 `meshTransport`、`supportsBrepEngine` 为 false 时均抛 `E_HANDLE_DISPLAY_UNAVAILABLE`；handle 模式调用 `retessellate()` / `getCachedOutput` 读未物化项报明确错误，`ensureDisplayMesh` 后读取成功；两个不同 runtime 并发或交错执行互不污染 `displayMeshMode`。
  - 建模 op 与拓扑零数组：对 `cad.box`、`union/cut`、`fillet`/`chamfer`、变换、草图拉伸与 compound 多叶脚本，在默认 `topoMode:'auto'` 与 `'brep'` 下同时 spy `kernel.meshShape` / `tessellate` / `meshBatch` / `buildSolidTopologyRuntime` / `buildCompoundTopologyRuntime`，断言调用数为 `0`、`positions/indices` 为空、`shape.mesh` 有效、`topologyStatus` 如实标注。用 spy `TopoJournal`（测试替身即可）验证换密度/换 mesh 句柄不会清空持久拓扑账本。
  - 并发与生命周期（外部 watchdog 超时保护）：① `execute` / `append` / `update` 内部句柄收尾与外部并发 `retessellateHandles` 按 FIFO 完成，无自死锁；② 多终端第 N 个物化失败回滚，新建句柄全部释放且旧显示句柄仍有效；③ 先新后旧替换、换密度、`dispose` 后 `mesh` 与 `topology` 两类 handle 的 retain/release 精确配平；④ 模拟慢速 topology 布局在换 mesh 后才完成，过期句柄被立即释放且不写入新描述符。
  - 内容键与缓存：同一 shape 同精度重复 handle 三角化 `contentKey` 稳定，改变精度或几何后改变；未物化临时键不触发内容级复用；跨 mesh generation 不复用旧 `PartTopology`。
  - crosswalk、外观、导入与导出：box 对称/多面与重复 hash 场景的拾取标量映射到正确 BREP 面序号；`setFaceColor` 只作用目标面区间；`.stpz` 经宿主解压成 `.step`、`cad.import_step({assembly:true})`、`cad.import_brep` 与 legacy 几何/装配语义等价，SVG/DXF 专用路径或明确能力错误；handle 建模产物导出 STEP/STL/3MF 非空且可回读校验。
  - 公开 TS 类型变更同步 `packages/core/test-d/*.test-d.ts`（`expectTypeOf` 正向 + `@ts-expect-error` 负向），按 AGENTS 门禁先跑自己写的 vitest，再跑受影响测试、`npm run lint`、受影响包 `npm run typecheck` 与 `node scripts/check-api-test-coverage.ts` / `node scripts/gen-type-tests.mjs --check`；自测全过后才跑 `node scripts/ci.mjs --profile=static` / `pr-fast`，严禁拿 CI 找 bug，后续 CI 失败只重跑失败项。若改 schema/`package.json` exports，按规则重跑 `gen-api-dts.ts` / `gen-type-tests.mjs --write`。
- **app_faicad 测试与端侧回归**：
  - C++ ABI 与 adapter 测试：覆盖 `onh_shape_epoch`、pick JSON 的 `faceGroupIndex`/`faceHash`、扫描期间全局 registry 锁不阻塞并发 `meshInfo`/lease 请求（用并发测试断言）、折线 deflection 与 `topologyExt` 公式一致、`polylinePointCount` 语义；`native-handle-kernel.ts` 的 `shapeHandleOf` 返回真实 epoch、`supportsBrepEngine` 拒绝其他引擎实例。
  - `faijs-kernel/index.test.ts` 与 `script-host/index.test.ts`：native-buffer 满足全部门控时传 `displayMeshMode:'handle'`；建模脚本与增量句柄预览帧只含句柄/元数据、不含 `meshPayload`/`positionsB64`；描述符 `topology` 来自 runtime getter、删除 monkeypatch、跨代异步布局更新不串 mesh；不满足门控时显式走 `'arrays'` 且能力快照标明 `legacy-json`。
  - native 四端面拾取与性能：`HandleFlowProbe` 增加建模 op（`cad.box`→布尔→倒角）+ 非原样名称面拾取 golden（与 BREP `getSubShapes` 面对照）+ `setFaceColor` + 详情 + 三格式导出。106MB `Smart_Injector+v15.step` 夹具记录单次 native 面拾取耗时与内存峰值，要求优于或不劣于原 `PickParts` 读回方案且过程零 JS/C# 全网格数组分配（具体耗时阈值在 H0 实测基线后写入验收常量）。
  - 分端生产验收顺序：**Windows 真实窗口（含 106MB 与 8MB 多零件夹具）→ Android 模拟器 → iOS 真机（编译、签名、装机并运行）→ 鸿蒙真机 → wasm（web/mweb/weapp）**。iOS/鸿蒙不以模拟器或缺签名理由替代；每一步通过后才进入下一步。
  - golden 对照：native 与 wasm 对同一小模型在相同精度下校验 `positions`/`indices`/`normals`/面区间数量与几何容差（允许后端浮点实现差异，逐轴/逐项容差写入测试，不口头假设字节绝对相等）；native 四端之间面区间与 BREP 面映射严格一致。`releaseProject()` 后 mesh registry、topology registry 与 crosswalk 表全部归零（导出豁免临时缓冲不计常驻）。
- **跨仓提交、发布与推送顺序**：
  1. **faijs 先行**：H0 + H1 + H2 的 faijs 侧契约/crosswalk/导入入口在同一特性分支实现并自测；`docs/api-contract.md` + `.zh.md` + `.i18n.yaml`（及需要时 `AGENTS.md`）与代码同一提交同步更新，`npm run doc-sync` 通过。按仓库版本流程只用 `npm run set-version -- <x.y.z>` 和 `node scripts/check-lockstep.mjs` 升版本，禁止手改版本号；按发布 skill 发布 `@faicad/faijs` 与 `@faicad/faijs-all`（不额外发布 publish-frozen 子包），英文 commit message，推送 GitHub 与 GitCode 并查看/修复 GitHub CI。推送前按用户全局规则先 `git pull --rebase`。
  2. **app_faicad 升级**：消费侧只依赖 `@faicad/faijs-all`（不声明其他 faijs 子包依赖、不加 `overrides` 强压），升级 lockfile 并重打 `faijs-runtime.js` / `native-core.js` / `occt-native-host.js` bundle；与 `occt-native` C ABI、adapter、宿主预览/拾取/详情/导出改动一起按阶段通过测试后提交。每次修改 `occt-native` 尽量保持单一职责 commit，文档与对应代码同提交。
  3. **native 切换后再删 legacy**：四端 native 依次完成生产验收后才合并 H4 中各端生产 legacy 分支清理；`Shape.positions/indices` 公开类型去必填化另开独立 breaking major PR，不与本方案混合发布。

## 5. 关键风险与已收敛决策

| 风险/决策点 | 影响 | 本方案定案策略 |
|---|---|---|
| 建模 op 同步执行 vs `meshShapeHandle` 异步 | 把 op 改成 async 会破坏脚本语义 | 保持 op 同步只产 shape 句柄与描述符；由已处于 async 上下文的 runtime 收尾私有方法或宿主 `retessellateHandles` / `ensureDisplayMesh` await 物化，不在 op 内 await。 |
| 执行锁内调用公开 `retessellateHandles` | `withExecutionLock` 为 FIFO Promise 队列，锁内再入并 await 必然自死锁 | 公共带锁包装与不加锁私有实现分离；`execute`/`append`/`update` 内的 async `collectDirectResult` 只调私有实现，并配超时 watchdog 测试。 |
| 旧 `PartTopology` 在默认 `topoMode:'auto'` 下偷跑 `meshShape` | H1 单独改 `solidToShape` 仍无法通过“零 `kernel.meshShape`”验收 | 最小拓扑切流前移到 H1；`PartTopology` 构建跳过并给 `topologyStatus` 显式状态。`TopoKey/TopoJournal` 持久身份不受影响。 |
| native topology 布局句柄被误当持久拓扑或 `PartTopology` | 换密度/重算后身份漂移，或拾取映射错面 | 术语与字段注释明确它是 `(mesh.id, mesh.generation)` 绑定的显示布局缓冲；`TopoJournal` 归 faijs，面身份由 faijs crosswalk 建立，`view-bridge.ts` 负责 `TopoKey` 反查。 |
| `onh_mesh_pick_json` 与 `topology_info` 现有 ABI 能力被高估 | 只有三角形没有面身份、bbox/顶点计数口径错误、大模型扫描慢且长持全局锁 | H0 在 native 补 `faceGroupIndex`/`faceHash`、预计算三角→面组映射并释放全局锁后遍历/空间加速；bbox 读 `meshInfo`，BREP 顶点数读 `getSubShapes` 句柄长度，`pointCount` 明确为折线点数并新增 `polylinePointCount`。 |
| shape 句柄空间或 wasm `OcctKernel` 实例不一致 | 把其他引擎/实例的 shape id 交给 native/wasm 三角化，取错实体或崩溃 | 端口提供 `supportsBrepEngine` + `shapeHandleOf`，禁止手工拼 `generation:0`；wasm 只允许 `kind:'shape'` 且绑定 active BREP 的同一 `OcctKernel` 实例。 |
| 内容键不稳定或未物化临时键误复用 | 缓存永不命中或错误复用拓扑/几何结果 | `contentKey` 必须是内容哈希（native 纳入精度 header，wasm 在内存视图上分块哈希）；`statementCache` 区分 `displayResolved` 与临时定位键；显示拓扑 crosswalk 键只认 mesh id+generation。 |
| 非终端缓存、同步 getter 与预览帧缺口 | 同步接口无法 await `meshShapeHandle`，未升级宿主直接切 handle 丢预览 | 可见终端在收尾物化，其余通过异步 `ensureDisplayMesh` 按需物化；同步 getter 未物化时抛 `E_DISPLAY_MESH_NOT_RESOLVED`；native 生产默认在 H2 完成描述符与增量句柄预览帧后才切 `'handle'`。 |
| topology 布局异步构建与替换竞态/泄漏 | 布局句柄内部 `+1` 持有源 mesh，过期回调可能把旧布局附到新 mesh 或漏释放 | `displayTopologyHandles` 与 `displayMeshHandles` 同生命周期管理；先取新后放旧（先放 topology 再放 mesh）；完成时核对 mesh id+generation，过期结果立即释放；描述符只携同代 topology 句柄。 |
| `setFaceColor` / `faceRanges` 依赖 `faceGroups` | 不复制 `faceGroups` 后可能丢失面级外观 | 通过 `port.meshFaceRanges` + crosswalk 生成每 BREP 面一条的轻量三角形区间（三角形单位，`faceGroupRow` 显式保留），允许写入 `Shape.faceRanges`。 |
| `stpz` / SVG / DXF / assembly 导入及 STL/3MF 导出边界 | `stpz` 原生导入拒收压缩包，SVG/DXF 不是模型网格，assembly/BREP 入口未接入，导出测试假绿 | `stpz` 由宿主解压成 `.step` 后导入；SVG/DXF 走专用 BREP 解析或明确能力错误；`import_step`/`import_brep` 统一接入 `importModel` 并保持公开返回语义；导出豁免补齐 STL/3MF 桥并保证三格式实测通过。 |
| `occt-wasm` 上游字符串预算与 memory grow | 句柄化不能消除 STEP 解码与 wasm 线性内存增长 | 保留 50MB / 500 行等预算；每次使用 `HEAPU8`/`HEAPF32` 前重新取 view；worker chunk 限单块 ≤ 4 MiB 且不缓存拼接。 |
| 跨仓版本与文件冲突 | 两份方案同时改 `runtime.ts` / `brep-topology.ts` / `fillet.ts` / `api-contract` | 按 §4.2 与拓扑重构方案的接缝分工推进：本方案不实现 `TopoJournal`/`view-bridge.ts`，只提供 `display-crosswalk.ts`；合并前对齐共享文件接口，避免并行分支重复改写同一函数。公开类型去必填化另走独立 breaking major。 |

## 6. 交付定义（完成判据）

满足以下全部条件后，才可将“`cad` 的 BREP 和三角化数据都是 C++ / OCCT 内核内存管理、JS 只引用句柄”标记为完成：

1. 在 `displayMeshMode: 'handle'` 下，所有 `cad` BREP 显示路径（导入、基本体、布尔、倒角、变换、草图/拉伸及常见编辑器 op 的可见终端）产出的 `Shape` 只含 shape handle 元数据、零长度占位数组（或后续 major 的可选数组）、`Shape.mesh: KernelHandle` 与轻量 `faceRanges`；`execute`/`append`/`update` 全程零 `kernel.meshShape()` 等三角化数组转移、零完整顶点/索引/法线/`faceGroups` typed array 构造、零死锁。
2. 四个 native 宿主（Windows / Android / iOS / 鸿蒙）在生产默认 handle 模式下，渲染、**面拾取**、面外观、详情与测量均基于内核句柄、native 缓冲/lease 或 C++ 标量结果；`RenderMeshDescriptor.topology` 只携带当前同代 mesh 的布局句柄（未构建时显式状态 + `null`），非导出路径无整份 mesh base64/JSON 传输和持久 JS 数组副本；`TopoJournal` 是否可用有显式区分，不把 native 布局句柄伪装成持久拓扑。
3. `occt-wasm` 生产宿主接入绑定同一 `OcctKernel` 实例的 `createWasmMeshHandleAdapter`：主线程只用临时 wasm memory view 上传，worker 只用单块 ≤ 4 MiB 的瞬时分块消费，内容键稳定，预算门禁有效；无 `meshTopology` 与原生面拾取时能力矩阵和 `topologyStatus` 如实声明不支持，不偷拷数组。
4. `cad.load`（含 `stpz` 解压链路与明确的 SVG/DXF 分支）、`cad.import_step`（含 `assembly:true`）、`cad.import_brep` 在 handle 模式均无 JS 三角化数组且公开返回语义不缩水；STEP/STL/3MF 三格式导出在 handle 建模产物上实测通过。
5. 两仓单元、`test-d`/API 覆盖、lint/typecheck、相关集成测试、文档门禁（`doc-sync`）与 CI 全绿；Windows 真实窗口、Android 模拟器、iOS 真机、鸿蒙真机及 wasm 浏览器测试按序通过，106MB 夹具面拾取满足实测基线阈值，`releaseProject()` 后 mesh、topology registry 与 crosswalk 全部释放归零。
6. 文档（`AGENTS.md` 如有规则更新、`docs/api-contract.md/.zh.md` 及 `app_faicad` 侧架构契约）与对应代码同一提交记录 `displayMeshMode`、三类 topology 边界、legacy 显式模式、跨方案 crosswalk/view-bridge 接口与 wasm 限制。拓扑点/边完整原生拾取与 `TopoKey` 规则本身分别按其非目标边界和拓扑重构方案独立验收，不混入本条完成口径。