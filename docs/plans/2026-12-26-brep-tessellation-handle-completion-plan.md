# faijs cad BREP 与三角化数据句柄化补齐方案

> 状态：方案（未实施）
> 日期：2026-12-26
> 核对基线：`faijs` `main` commit `6e1b2a48`；`app_faicad` `main` commit `1da6d1450`（本方案仅记录方案，不包含代码改动）
> 适用仓库：`faijs`（引擎与 `cad` 面契约）、`app_faicad`（四端宿主、native-core 与 wasm 接入）
> 关联架构文档：`app_faicad/docs/plans/2026-12-25-zero-copy-mesh-and-memory-architecture-design.md`（宿主侧零拷贝目标架构与分阶段迁移基线）

## 0. 原始需求（用户原话）

> 请分析最初的需求，就是cad的brep和mesh数据都是c++内存管理，js只引用句柄。这个需求全部完成了吗

> 方案里澄清，mesh数据和三角化数据，这是不同的类型。mesh数据是直接对应api的，是类似manifold这样的库生成的。而三角化数据专指brep模型显示的时候三角化的数据。三角化的数据，必需在occt层管理，不能复制到js堆里。至于mesh数据，本次需求完全不涉及。

> 好的，那么cad的brep和三角化数据都是c++内存管理，js只引用句柄。这个需求全部完成了吗

> 那么请写一份新的开发文档，把你上面的分析，以及改进计划都写下来。

## 1. 结论摘要

**需求没有全部完成。**

当前状态是“**四端 STEP/模型导入后的 BREP shape 与显示三角化数据句柄链已经打通，但整个 `cad` 建模面尚未统一为 OCCT 句柄管理**”。可以分成两句话判断：

- BREP 几何本体的归属基本成立：`cad` 形状的 BREP 几何以 OCCT shape 句柄表示（native 数字 id / wasm 句柄），JS `Shape` 不保存 BREP 曲面、边、控制点等几何数据。
- 三角化数据的句柄化只在“句柄模式导入 + 显示精化”链路成立：通过 `HostPorts.kernelHandles` 导入 STEP/BREP、`retessellateHandles()` 获取 `KernelHandle`，四端以 `meshTransport: "native-buffer"` 从原生缓冲上传渲染；但普通建模 op 仍由 `solidToShape()` 急切调用 `kernel.meshShape()`，把 `positions`、`indices`、`normals`、`faceGroups` 复制为 JS typed array，拓扑也仍从这些 JS 数组构建。

因此本方案要补齐的不是单点接口，而是把 `cad` 全路径的 **BREP 显示三角化数据** 都收口为 OCCT/native 内核持有的句柄，并把 legacy 数组复制路径、宿主临时读回路径和 wasm 未接入路径逐项关闭或明确隔离。

## 2. 术语与验收边界

### 2.1 三类数据严格区分

| 类型 | 定义 | 生成/所有者 | 是否属于本方案 |
|---|---|---|---|
| **BREP 几何数据** | OCCT 的 shape 几何（solid/shell/face/wire/vertex 及其精确曲面/曲线）；faijs 以 `BrepHandle` / `KernelHandle(kind:'shape')` 引用 | OCCT 内核持有；JS 只持 shape 句柄与轻量元数据 | 是 |
| **三角化数据（tessellation data）** | 专指 BREP 模型显示时由 OCCT 对 BREP shape 执行三角化产生的数据：`positions`、`normals`、`uvs`、`indices`、`faceGroups`、`faceGroupsIndexed` 等 | 必须在 OCCT/native 内核侧管理；JS 只持 `KernelHandle(kind:'mesh')` + `MeshInfo` 描述与临时 wasm view/lease 指针 | 是（本方案唯一针对的显示网格数据） |
| **mesh 数据（mesh API 数据）** | 直接对应 `cad_mesh` 命名空间 / Manifold 等网格库 API 的网格几何数据 | 网格 API / 网格库管理 | **完全不涉及** |

### 2.2 “JS 只引用句柄”的验收标准

1. **BREP shape**：JS 的 `Shape` / `CompoundShape` 只保存 shape 句柄（`solid` / `shape`）与元数据；不得把 BREP 曲面、边、点坐标物化到 JS 对象。
2. **三角化数据**：句柄模式下 JS 堆中不得生成或保留完整 `positions` / `normals` / `indices` / `faceGroups` typed array；`Shape.positions` / `Shape.indices` 只能是空占位（后续类型重构阶段再移出必填字段），显示只认 `Shape.mesh: KernelHandle` 与 `MeshInfo`。
3. **边界传输**：共享层、快照、命令 JSON、`postGeometry` / `meshPayload` 不得携带整份顶点/索引/法线数组或 base64；native 侧的 lease 指针、wasm 侧 `withMemoryView()` 的临时 view 只用于一次 GPU 上传或索引读取，不得缓存到 JS 堆。
4. **消费路径**：渲染、面拾取、拓扑、测量、详情消费方按内核缓冲或内核能力直接消费；导出按既有约定是唯一豁免（允许一次性在 JS 层处理），不作为本方案阻塞项。
5. **门禁方式**：所有能力绕过必须靠静态 capability 判定（是否有 `HostPorts.kernelHandles`、宿主是否声明 `meshTransport`），**禁止运行期 try/catch 回退到数组复制**；未启用句柄模式时只能显式走 legacy 模式，不得在句柄模式内部静默物化数组。
6. **拓扑约束**：拓扑数据必须来自 faijs/内核且与显示三角化一一对应；句柄模式下不能为了构建拓扑再把同一份三角化数据复制到 JS 堆。拓扑点/边拾取的完整原生能力仍按既有约定暂缓，但“不得因拓扑复制三角化数组”必须满足。

### 2.3 本方案的非目标

- 不把 `cad_mesh` / Manifold 的 mesh 数据纳入 OCCT 内存管理，不改变 `cad_mesh` 的数组/网格库路径。
- 不新增执行模式，不改变 `cad` 只有 BREP 一条执行链的架构；不恢复 BREP/mesh 切换。
- 不把导出改成 C++ 导出；既有“导出是一次性 JS 层豁免”的约定保持不变。
- 不要求本方案完成拓扑点/边拾取的全部原生实现；只要求句柄模式下不因拓扑/拾取而复制整份三角化数据，后续拓扑重构方案可继续扩展 C++ topology registry。
- 不改变 `occt-wasm` 上游 npm 包；wasm 接入通过公开 `getRawKernel()` / `getRawModule()` 包装，且在上游输入字符串限制解决前保留既有 STEP/脚本大小预算。

## 3. 现状分析（源码事实）

### 3.1 已完成部分

| 能力 | 当前事实与代码位置 |
|---|---|
| BREP shape 句柄 | `packages/core/src/brep/brep-chain.ts` 的 `BrepHandle` 与 `Shape` 的 BREP 槽保存内核 shape 句柄；`packages/core/src/brep/engine/types.ts` 的 `BrepEngineApi` 以句柄调用 OCCT 几何算子。 |
| 句柄模式 `cad.load` | `packages/core/src/extra/ops/load.ts` 在 `HostPorts.kernelHandles` 存在时走 `assets.resolveModelSource()` → `kernelHandles.importModel()`，每 part 只构造空 `Float32Array(0)` / `Uint32Array(0)` 占位并写入 `solid` shape 句柄；不调用 `resolveByKey` 整文件解码和 JS 哈希。 |
| 句柄模式显示精化 | `packages/core/src/cad-runtime/runtime.ts` 的 `retessellateHandles()` / `retessellateCompoundLeaves()` 通过 `port.meshShapeHandle()` 取 `KernelHandle`、`port.meshInfo()` 取元数据，写入 `Shape.mesh`，由 `displayMeshHandles` 持有 logical ref，换密度后释放旧句柄。 |
| 内核句柄契约 | `packages/core/src/cad-runtime/kernel-mesh-handles.ts` 定义 `KernelHandle`、`MeshBufferRef`、`MeshInfo`、`RenderMeshDescriptor`、`KernelMeshHandlePort`。 |
| native 句柄 ABI 与 registry | `app_faicad/packages/occt-native/src/occt_handle_abi.cpp` 与 `packages/occt-native/src/occt_handle_abi.h` 提供 `onh_mesh_keep` / retain / release / lease / buffer_ptr / `onh_mesh_pick_json` / `onh_topology_build_for_mesh` 等；mesh registry 自有不可变缓冲并支持 lease。 |
| 四端 native-buffer 接线 | Windows `NativeHostBridge.cs`（`Occt.HasHandleAbi` 时声明 `meshTransport:"native-buffer"`）、Android `NativeHostBridge.kt`（`MeshNativeBufferPort.available`）、iOS `NativeHost.swift`、鸿蒙 `h1_host_port.h` 均已声明 `native-buffer`；`native-core` 的 `faijs-kernel` 与 `script-host` 在能力握手通过后向宿主发送 `mesh-handles` 描述符。 |
| 四端句柄链路验收 | `app_faicad` 提交 `cd02bb9a6`（Windows 收口，含 106MB STEP）、`ba74725a3`（Android 模拟器）、`2aa562674`（iOS 真机探针）、`fa2daa9eb`（鸿蒙真机探针）、`7aac3c3ce`（鸿蒙多 leaf 外观与导出）已记录对应端句柄导入/渲染/拾取/导出验证。 |
| occt-wasm 句柄适配器雏形 | `app_faicad/packages/native-core/src/host/wasm-handle-kernel/index.ts` 实现 `createWasmMeshHandleAdapter()`：包装 `raw.meshShape` 的 `RawMeshData`、引用计数、`withMemoryView()` / `copyMeshChunk()`、`importModel` 走 `raw.importStep` 且默认保留 50MB/500 行预算；有 mock 单测。 |

### 3.2 未完成部分与根因（全局清单）

| 编号 | 缺口 | 源码事实 | 对需求的影响 |
|---|---|---|---|
| **G1** | **普通 `cad` 建模 op 仍急切三角化并复制到 JS 堆** | `packages/core/src/brep/brep-ops.ts` 的 `solidToShape()` 在默认 `tessellationTiming: 'eager'` 分支调用 `kernel.meshShape(solid, ...)`，构造 `new Float32Array(mesh.positions)`、`new Uint32Array(mesh.indices)`、`new Float32Array(mesh.normals)`、`new Int32Array(mesh.faceGroups)` 并写入 `Shape` 与 `BREP_TESS`；`defer` 分支只是延迟，物化仍写数组。调用点分布于 `api/primitives.ts`、`api/fillet.ts`、`api/brep-operations/joinery-brep.ts`、`brep/primitives-brep.ts`、`cad-runtime/mesh-op-bridge.ts`、`brep/brep-topology.ts`、`brep/deferred-tess.ts`、`occt-kernel/highLevelApi.ts`、`occt-kernel/occtKernel.ts` 等。`app_faicad` 的 `faijs-kernel` 与 `script-host` 创建 runtime 时只传 `{ tessellation: PREVIEW_DENSITY }`，没有 `tessellationTiming: 'handle'` 或等价模式。 | `cad.box`、布尔、倒角、变换、草图拉伸等脚本产物仍会在每次执行/预览时复制整份三角化数组到 V8/JS 堆；四端 STEP 导入链路通过 `retessellateHandles()` 掩盖了显示输出，但没有消除建模过程中的 JS 数组物化。 |
| **G2** | **拓扑仍从 JS 网格数组构建，拓扑句柄未成为实际来源** | `brep/brep-topology.ts` 直接调用 `kernel.meshShape()` 获取网格数组再构造面/边/点拓扑；`runtime.ts` 的 `statementCache` / `computeContentKey` 依赖 `shape.positions` / `shape.indices`；`app_faicad/packages/native-core/src/host/faijs-kernel/index.js` 的句柄描述符恒为 `topology: null`，且句柄模式显式把 `runtime.buildCompoundBrepTopology` 替换为返回 `null`（注释说明拓扑暂缓、等待内核拓扑能力）。C++ `onh_topology_build_for_mesh` 虽已存在，但 faijs 端口契约与宿主流程尚未消费它的 topology handle。 | 要把三角化数据从 JS 堆彻底移出，拓扑构建不能再依赖 JS 数组；当前拓扑既未接入句柄，也存在单实体/复合体行为不一致。 |
| **G3** | **legacy 复制路径仍保留且可从部分入口进入** | `CadRuntime.retessellate()` 仍保留 `kernel.meshShape()` + `new Float32Array/ Uint32Array` 路径并标 `@deprecated`；`brep/handle-bridge.ts` 的 `meshHandle()` / `fromHandle()` 仍把 `MeshData` 复制进 `Shape`；`Shape` 类型仍要求必填的 `positions: Float32Array`、`indices: Uint32Array`；共享层仍有 `meshPayload` / `positionsB64` / `indicesB64` / `normalsB64` 与 `b64:` 遗留分支；`cad.import_step({assembly:true})` 与 `cad.import_brep` 仍走 legacy `importStepAssemblyModel` / `loadBrepAssemblyNative` 路径，句柄模式没有覆盖这两个公开入口。 | 类型层面无法静态保证 JS 不持有数组；旧路径仍可能被脚本、旧宿主或能力握手失败的宿主触发；P6 全端清理和旧分支删除尚未完成。 |
| **G4** | **occt-wasm 句柄适配未接入生产宿主** | `wasm-handle-kernel` 只在 `app_faicad` 的 `native-core` 单测中出现；mweb/weapp/web 生产宿主没有创建/注入该 adapter，也没有声明句柄 mesh transport；现有宿主仍走 legacy 数组/字符串路径，且 wasm `importModel` 只支持 `assetBytes` 与 `raw.importStep`，`supportsModelSourceImport` 为 false。 | “occt-native 和 occt-wasm 两个后端都走通 C++/内核内存 + JS 句柄”的目标尚未达成；wasm 端仍受 STEP 字符串解码与预算限制。 |
| **G5** | **部分 CPU 消费路径存在临时读回/过渡复制** | Windows 句柄链路中存在 CPU 拾取临时读回顶点/索引数组（`PickParts()`），以及详情面板 `meshSourceVisibleJson()` 通过 lease → base64 生成输入；句柄模式 `topology: null`，native topology 租约点/边拾取尚未接入；`ScenePicker` / 部分测量消费仍依赖本地 CPU 数据。导出按约定豁免，但拾取/详情/测量不属于导出豁免。 | 严格按“不能复制到 JS 堆”验收时，这些路径仍会产生临时完整/半完整数组或 base64；需要迁移到 lease 原生缓冲、C++ pick/info JSON，或明确作为过渡限制登记。 |
| **G6** | **`cad.load` 之外的一些导入入口和格式覆盖不统一** | `extra/ops/load.ts` 的句柄分支位于格式判断之后，对 STEP/BREP 走 `kernelHandles.importModel`；`kernel-mesh-handles.ts` 的 `AssetSource.format` 只声明 `step` / `stp` / `stpz` / `brep`，而 `cad.load` 白名单仍包含 `svg` / `dxf`，句柄宿主没有声明对应原生 reader，存在句柄模式走模型导入端口时格式不匹配或绕过预期路径的风险。`cad.import_step` 与 `cad.import_brep` 在句柄宿主上也没有统一转发到 handle port。 | 用户看到的 `cad` 导入 API 面未全部纳入句柄契约；格式能力边界需要静态校验并显式报错，不能在任何导入入口退回 JS 数组三角化。 |
| **G7** | **缺少端到端静态/运行时防回归门禁** | 目前有 `kernel-mesh-handles.test.ts` 等句柄导入/精化测试，但没有覆盖“建模 op 句柄模式不得调用 `kernel.meshShape` 数组路径 / 不得产生 `positions` 数组 / 不得出现 `positionsB64`”的全局测试；`Shape.positions/indices` 仍为必填字段使部分调用点可以继续隐藏物化。 | 没有门禁就无法阻止后续新 op 再走 `solidToShape()` 数组分支，也无法量化“全部完成”。 |

## 4. 改进方案

### 4.1 总体设计

把 `cad` 面的显示三角化从“每个 op 急切产出 JS typed array”改为“**内核句柄模式（kernel-handle display）**”：

1. **BREP op 只产出 shape 句柄与轻量 Shape 壳**：`cad.box`、布尔、倒角、变换、草图拉伸等 op 继续同步执行 OCCT shape 运算并得到 `solid` / shape handle；在句柄模式下不再调用 `kernel.meshShape()` 数组接口，不把三角化结果写入 `Shape.positions` / `normals` / `indices` / `BREP_TESS`。
2. **显示三角化异步收口到内核 handle**：`CadRuntime.execute()` 已在最外层是 `async`，由它在脚本执行完成后对所有终端 BREP 产物调用 `HostPorts.kernelHandles.meshShapeHandle(shapeHandle, resolvedDensity)`，拿到 `KernelHandle(kind:'mesh')` 与 `MeshInfo`，写入 `Shape.mesh`；句柄生命周期由 runtime 的 `displayMeshHandles` 统一持有、换密度先取新后释放旧、工程关闭/`dispose()` 释放。宿主现有 `retessellateHandles()` 仍可做最终高精度精化，但只能替换/释放句柄，不能回退到数组物化。
3. **用新选项显式开启句柄显示模式**：在 `CadRuntime` 的 tessellation 选项中增加 `tessellationTiming: 'handle'`（第三态，与 `'eager'` / `'defer'` 区分）；`createRuntime(ports, libs, { tessellationTiming: 'handle' })` 要求 `ports.kernelHandles` 存在，否则在 `createRuntime` 阶段抛明确错误，不运行期降级。`app_faicad` 的 `faijs-kernel` / `script-host` 仅在 `hostNativeBufferCaps()` 且 `getHandleMeshPort()` 可用时传入 `'handle'`；未声明 `native-buffer` 的宿主保持 legacy，不伪造句柄。
4. **Shape 类型演进分两步**：
   - 第一步（兼容期）：`Shape.positions` / `Shape.indices` 仍保留类型字段，但句柄模式一律写零长度占位（沿用 `HANDLE_EMPTY_POSITIONS` / `HANDLE_EMPTY_INDICES`），任何消费方只能通过 `shape.mesh` + `MeshInfo` 读取显示数据；对句柄模式调用旧数组读取点加运行时/测试断言。
   - 第二步（独立 breaking major）：将 `Shape.positions/indices` 改为 legacy-only 可选字段或拆出 `HandleShape` / `LegacyMeshShape` 类型，删除必填数组约束；不在本方案内直接破坏现有公开类型签名，需按仓库规则同步 `test-d` 与发布说明。
5. **拓扑与内容键不再依赖 JS 三角化数组**：句柄模式跳过基于 `positions/indices` 的 `computeContentKey()`；内容键改为使用内核 `MeshInfo.contentKey`（或未取到 mesh 前的稳定 `backend:shapeId:density` 占位）。拓扑构建改为消费内核 topology handle / 元数据（优先 `onh_topology_build_for_mesh` 的 topology registry 信息）；若当前阶段拓扑点/边仍暂缓，则句柄模式显式返回 `topology: null` 并禁止调用 `kernel.meshShape` 数组路径，不能为构建 JS 拓扑再物化一份三角化数据。
6. **单一样本真源与生命周期**：`Shape.mesh` 的 `KernelHandle` 与 `displayMeshHandles` 是显示数据的唯一持有者；`statementCache` / `topologyCache` / `namingCache` 只保存轻量键和句柄引用，不保存数组副本；句柄失效（换密度、换 solid、工程关闭）同步失效对应派生缓存。

### 4.2 分阶段实施计划

#### 阶段 H0：契约与防回归门禁（faijs + app_faicad）

- 在 `packages/core/src/cad-runtime/kernel-mesh-handles.ts` 增加/明确句柄显示能力字段与类型注释：明确 `KernelMeshHandlePort` 是显示三角化的唯一句柄入口；`MeshInfo.contentKey` 是内核侧内容键；补充 `meshShapeHandle` 的调用约定（调用方持一份 logical ref，换新后 release 旧）。
- 在 `packages/core/src/cad-runtime/runtime.ts` / `runtime-state.ts` 增加 `tessellationTiming: 'handle'` 类型与 `createRuntime` 校验；缺 `ports.kernelHandles` 时抛错，不静默回退。
- 增加静态守卫或测试辅助：在 `handle` 模式下禁止调用 `kernel.meshShape(` 数组入口、`CadRuntime.retessellate()`、`meshHandle()` / `fromHandle()` 及共享层 `positionsB64/indicesB64/normalsB64` 输出；对 `packages/core/src` 与 `app_faicad/packages/native-core/src` 增加 grep/AST 守卫或 spy 测试。
- 已有测试基线：`packages/core/test/cad-runtime/kernel-mesh-handles.test.ts` 增加失败用例：`tessellationTiming:'handle'` 无 port 必须抛错；`native-buffer` 句柄模式不得调用 legacy `retessellate`。
- 退出条件：类型检查与新增门禁测试通过，且 legacy `eager` / `defer` 行为不回归。

#### 阶段 H1：`cad` 建模 op 三角化句柄化（核心缺口 G1）

- **改造 `solidToShape` 与延迟描述符**：
  - 在 `packages/core/src/brep/brep-ops.ts` 中为 `tessellationTiming: 'handle'` 增加分支：不调用 `kernel.meshShape()`，只构造 `{ positions: EMPTY, indices: EMPTY }` 的空 Shape 壳并附上内部句柄三角化描述（solid handle + 已解析的 linear/angular deflection，或 shape handle + density）；该描述只供 `CadRuntime` 异步解析，不进入脚本 JSON。
  - 保留 `eager` / `defer` 旧分支用于 legacy 宿主；旧分支只能由非句柄模式触发。
  - 在 `packages/core/src/brep/deferred-tess.ts`（或新增零依赖叶子模块）提供句柄模式材料化函数：验证 Shape 有合法 BREP shape handle，调用 `kernelHandles.meshShapeHandle()`，把 `KernelHandle` 写到 `shape.mesh`，删除临时描述符，绝不写 `shape.positions/indices/normals/BREP_TESS`。
- **改造 `CadRuntime` 收尾流程**：
  - `runtime.ts` 的终端判定与结果收集在 `tessellationTiming === 'handle'` 时调用句柄材料化：对每个 visible terminal 的 BREP shape 取得 `KernelHandle`；对 compound 逐 leaf 走现有 `retessellateCompoundLeaves` 的句柄路径；跳过 `computeContentKey(shape.positions, shape.indices)`，改用 `MeshInfo.contentKey` 或稳定占位键。
  - 流式/预览帧若需要显示几何：只发送句柄描述符或通过同一 `meshShapeHandle()` 取句柄，不生成预览数组帧；若宿主未升级流式句柄协议，则显式停在“无预览帧但主路径正确”的已声明能力状态，不退回数组。
  - 对 `runtime.ts` 中 `getCachedOutput()` / `getLiveOutput()` 的 `materializeTessellation()` 分支加模式判断：`handle` 模式禁止物化，返回 `shape.mesh` 已解析的 Shape 或明确无 mesh 错误。
- **清理直接调用点**：
  - 逐一处理当前 `kernel.meshShape()` 调用点：`api/primitives.ts`（`primitiveBrep` 路径）、`api/fillet.ts`、`api/brep-operations/joinery-brep.ts`、`brep/primitives-brep.ts`、`cad-runtime/mesh-op-bridge.ts`、`brep/brep-topology.ts`、`brep/deferred-tess.ts`、`occt-kernel/highLevelApi.ts`、`occt-kernel/occtKernel.ts`。
  - 其中负责生成 `Shape` 的调用点改为走 `solidToShape()` 的统一句柄分支；只负责 CPU 查询/高级 API 的调用点（如 `highLevelApi.ts`、`brep-topology.ts`）在句柄模式下改为调用内核句柄能力或显式标记 legacy-only，禁止在句柄执行链中调用。
- **`app_faicad` 宿主接线**：
  - `packages/native-core/src/host/faijs-kernel/index.js` 与 `script-host/index.js` 的 `createRuntime` 调用在 `hostNativeBufferCaps()` 且 handle port 可用时传 `tessellationTiming: 'handle'`；不满足门控时继续 legacy，并在能力快照中如实标识 `legacy-json`。
  - `finishRun` / `finalHandleRefOf` 仍可执行最终高精度 `retessellateHandles()`，但断言返回的是句柄且 `shape.positions.length === 0`；验证脚本 `cad.box` / 布尔 / 倒角在句柄模式下不触发 legacy meshPayload。
- 退出条件：新增句柄模式建模 op 测试通过；句柄脚本执行后 `Shape.positions.length === 0`、`Shape.mesh` 为 `KernelHandle`、spy `kernel.meshShape` 调用次数为 0；legacy 模式现有测试全部通过。

#### 阶段 H2：拓扑解耦与导入 API 对齐（缺口 G2、G6）

- **拓扑解耦**：
  - `packages/core/src/brep/brep-topology.ts` 的 BREP 拓扑构建拆出两路：legacy 数组路仅用于 legacy 模式；句柄模式通过内核拓扑元数据/句柄构建，不在 JS 调用 `kernel.meshShape()` 取数组。
  - 在 `KernelMeshHandlePort` 上评估/增加 topology 相关只读能力（如 `buildTopologyHandle(mesh)` / `topologyInfo` / topology buffer lease），优先复用 `occt-native` 已存在的 `onh_topology_build_for_mesh` 与 topology registry；`RenderMeshDescriptor.topology` 不再无条件写 `null`。
  - 句柄模式下 `buildCompoundBrepTopology` 的暂缓策略统一为“明确能力缺口 + 不复制三角化数据”，不再在 JS 侧扫描 `shape.positions`；单实体拓扑统计可先使用 C++ `topology_info`（面/边/点计数、bbox 等）而不物化网格。
- **导入入口统一**：
  - `cad.load` 句柄分支对 STEP/STP/STPZ/BREP 继续走 `kernelHandles.importModel()`；对于句柄宿主不支持的格式（SVG/DXF 等），在进入 `resolveModelSource`/`importModel` 前做静态格式能力校验，明确报不支持并指引对应非句柄路径或专用导入端口，禁止传给 `importModel` 造成格式误解或退回数组路径。
  - `cad.import_step({ assembly: true })` 与 `cad.import_brep` 在句柄宿主下统一走同一 `ModelImportResult` / `finishModelImport` 建壳器，或明确报“句柄宿主请使用 `cad.load` 句柄导入”（按产品兼容性二选一，需在开发前定案并写入 API 文档）；两者都不得在句柄模式调用 legacy `importStepAssemblyModel` 后把三角化数组写入 JS。
  - `extra/ops/load.ts` 的 `formatFromFile` 白名单与 `AssetSource.format` 做类型/运行时一致性校验，补测试覆盖 STEP/BREP/SVG/DXF × handle/legacy 四组合。
- 退出条件：句柄模式下 `cad.load`、`cad.import_step`、`cad.import_brep` 的导入产物均无 JS 三角化数组；拓扑构建/描述符在可用时返回 handle，在暂缓能力上明确返回 `null` 且不触发 `kernel.meshShape` 数组路径。

#### 阶段 H3：`occt-wasm` 句柄链路生产接入（缺口 G4）

- **宿主接线**：
  - 在 `app_faicad` 的 web/mweb/weapp（以及需要的 worker 宿主）中创建 `createWasmMeshHandleAdapter(owner)`，把端口挂到 `HostPorts.kernelHandles`；按宿主能力声明 `meshTransport`（wasm 主线程用 `wasm-memory-view` / worker 用 `chunk`，与 native 的 `native-buffer` 分支区分，需在 `kernel-mesh-handles.ts` 的 capability 类型中补全并同步各端握手）。
  - `wasm-handle-kernel` 的 `importModel` 支持从宿主资产表取 `assetBytes` 并按现有 `raw.importStep` 建 BREP shape；明确拒绝 `nativeFile`，保持 `maxStepBytes` / `maxScriptLines` / `maxAssetBytes` / `maxTriangles` 预算，不因句柄化绕过上游输入限制。
  - 渲染消费：主线程 WebGL 通过 `withMemoryView(mesh, ref, fn)` 做临时 `HEAPF32/HEAPU32` subarray 上传，上传完立即丢弃 view，不缓存；Worker 模式只通过 `copyMeshChunk()` 按块读取，禁止整份复制。验证 wasm memory grow 后每次重新取 view 的现状约束。
- **建模 op 适配**：wasm 句柄模式同样接入 H1 的 `tessellationTiming:'handle'`；`occt-wasm` 侧的 shape handle / mesh handle 统一在 wasm 内存中，JS 只持数值句柄与 `MeshInfo`。对 wasm 不支持或超预算的输入保持显式错误，不回退到 JS 数组。
- 退出条件：mweb/weapp/web 的句柄模式 STEP 导入、`cad.box`/布尔等建模 op、显示描述符走 wasm handle port；单测 + Node 真实 wasm 冒烟 + 至少一个浏览器端集成测试证明无 `positionsB64`/数组复制，预算拦截用例仍生效。

#### 阶段 H4：CPU 消费路径与 legacy 收敛（缺口 G3、G5）

- **CPU 拾取/详情/测量**：
  - Windows：句柄渲染路径的面拾取改用 `onh_mesh_pick_json` / C++ pick API；`PickParts()` 的 CPU 临时读回改为仅保留给非句柄 legacy 路径；`meshSourceVisibleJson()` 改由 C++ `meshInfo`/拓扑元数据生成轻量详情，不再 lease→整份 base64 读取。若某消费方暂时必须 CPU 完整网格，登记为明确的过渡限制并限制在单件临时 buffer，不进入场景快照/命令/缓存。
  - Android/iOS/鸿蒙：核对已接 `onh_mesh_pick_json` / topology lease 的路径，补齐点/边拾取能力缺口；与 H2 topology 端口统一。
  - 测量/测量报告等工具：只通过内核导出/计算接口或显式 lease 消费，不把完整 mesh 留在 `lastRun` / `statementCache`。
- **legacy 清理（P6）**：
  - 四端全部默认句柄模式后，在 `app_faicad` 清理共享层旧渲染填充：`meshPayload` 的 `b64Of` / `positionsB64` / `indicesB64` / `normalsB64` 生产引用、legacy `attachImportedMesh` / `mergePartMeshes` 生产引用、MeshCache 读写调用、legacy STEP `b64:` 导入分支；`Shape.positions/indices` 最终按独立 breaking major 改为可选/拆型。
  - faijs 侧将 `CadRuntime.retessellate()`、`meshHandle()`、`fromHandle()`、`meshShape` 数组接口标为 legacy-only（保留 `@deprecated` 语义到 major 再删）；禁止句柄执行链调用。
- 退出条件：handle 模式生产代码中零 `kernel.meshShape` 数组调用、零 `positionsB64/indicesB64/normalsB64`、零 `Convert.FromBase64String` 网格解码（导出豁免路径除外且单独标注）；legacy 仍可显式运行但不再被 native-buffer 宿主选中。

#### 阶段 H5：验证矩阵与跨端收口

- **faijs 测试**：
  - `packages/core/test/cad-runtime/kernel-mesh-handles.test.ts`：补 `tessellationTiming:'handle'` 无 port 抛错、handle 模式不调用 `retessellate`、换密度释放旧句柄、compound 多 leaf 句柄生命周期。
  - 新增建模 op 句柄测试：`cad.box`、`cad.union`/`cad.cut`、`cad.fillet`、变换/拉伸在 `tessellationTiming:'handle'` 下 `Shape.positions.length === 0`、`Shape.mesh` 有效、spy `kernel.meshShape` 次数为 0；`contentKey` 来自 `MeshInfo.contentKey`。
  - 拓扑与导入测试：句柄模式 `cad.load` STEP/BREP、`cad.import_step`、`cad.import_brep` 不产生 JS 数组；SVG/DXF 在 handle 宿主明确报不支持且不误走 `importModel`；拓扑能力可用时 descriptor 带 topology handle，暂缓时显式 `null` 且零数组调用。
  - 按需跑 `npx vitest run` 单测文件、`npm run lint`、受影响包 `tsc --noEmit`；涉及公开 TS 类型改动同步 `test-d` 并跑 `node scripts/gen-type-tests.mjs --check`；不做与本改动无关的全量重型测试。
- **app_faicad 测试与真机回归**：
  - `packages/native-core/src/host/faijs-kernel/index.test.ts`、`script-host/index.test.ts`：native-buffer 能力下 `createRuntime` 传 `tessellationTiming:'handle'`；建模脚本只返回句柄描述符；不调用 legacy `meshPayload`/`retessellate`；legacy 宿主行为不变。
  - Windows 真实窗口句柄回归（沿用既有 probe + 106MB STEP、8MB 多零件、`cad.box`/布尔/倒角/导出三格式），断言 `Shape.positions` 为空且渲染来自 C++ buffer；Android 模拟器、iOS 真机、鸿蒙真机复用既有 `HandleFlowProbe` 加建模 op + 多 leaf 用例；四端均验证 `meshTransportMode() === 'mesh-handles'`。
  - wasm：`wasm-handle-kernel` 单测 + 真实 `occt-wasm` Node 冒烟 + web/mweb 集成测试；验证 `withMemoryView` 临时 view 不缓存、预算拦截仍生效。
  - golden 对照：native 与 wasm 对同一 STEP/box 模型的 mesh buffer（顶点/索引/法线/faceGroups）一致；`onh_*` 调用计数、lease/retain/release 平衡、`releaseProject()` 后 mesh registry 归零；`meshPayload` / base64 字段计数为 0（导出豁免单独记录）。
- **跨仓验收顺序**：先 faijs 契约/单测通过并发布版本线（按 `faijs-npm-publish` skill），再 `app_faicad` 升级 umbrella 依赖、重打 `faijs-runtime.js` / `native-core.js` / `occt-native-host.js`，依次完成 Windows → Android → iOS → 鸿蒙 → wasm 的生产接线验证；一步通过后再进入下一步，不在同一提交里跳过失败步骤。

## 5. 关键风险与决策点

| 风险/决策 | 影响 | 处理策略 |
|---|---|---|
| 建模 op 同步执行 vs `meshShapeHandle` 异步 | 若把 op 改成 async 会破坏脚本语义与大量 API 调用点 | 保持 op 同步只产 shape handle；由已经是 async 的 `CadRuntime.execute()` / 宿主精化阶段异步取 mesh handle，不在 op 内 await。 |
| 内容键、statementCache、拓扑缓存依赖三角化字节 | 去掉数组后哈希与拓扑输入消失，可能出现缓存错配/命名漂移 | 句柄模式统一改用 `MeshInfo.contentKey` 与 shape handle 身份；在 mesh handle 变化时同步清空 topology/naming/statement 相关缓存；legacy 模式保持原哈希逻辑以零回归。 |
| 拓扑能力尚未完整（点/边暂缓） | 若继续构建 JS 拓扑会重新复制三角化数组；若直接关掉可能影响详情/拾取 | 强制“不复制”与“功能可用”分阶段：先禁止 JS 数组路径并用 C++ 元数据满足基础统计；完整 topology handle/点边拾取由后续拓扑重构方案接入，句柄描述符如实标记 `topology:null`，不伪造。 |
| 预览/流式与测量/详情等中间消费者 | 移除数组后这些路径可能空白或报错 | 逐项迁移到句柄描述符/C++ 查询/lease；不支持的过渡阶段在 UI 显示明确能力限制文案，不静默回退到 `meshPayload` 或隐藏数组复制。 |
| `occt-wasm` 上游输入字符串与内存增长 | 句柄化只解决三角化数组，无法消除 STEP 文本解码和 wasm 堆峰值 | 保留 wasm 预算门禁与错误文案；每次调用重新取 memory view；只在主线程/WASM view 上传，worker 用 chunk；不宣称 wasm 可无上限导入。 |
| `Shape.positions/indices` 仍必填造成新的隐式复制 | 新代码可能继续读写数组而绕过句柄 | 兼容期以空占位 + 运行期断言/静态守卫拦截；独立 major 再改公开类型，按仓库规则同步 `test-d`、类型测试与文档。 |
| 跨端不一致 | 四端 native 与 wasm、mweb/weapp 各自接法不同导致回退或空白 | 能力握手单点定义在 faijs `kernel-mesh-handles.ts`；宿主侧只做 transport 接线与平台渲染适配，平台差异仅限原生缓冲/内存 view 的读取 API，禁止各端自建 mesh 传输协议。 |

## 6. 交付定义（完成判据）

满足以下全部条件后，才可将“`cad` 的 BREP 和三角化数据都是 C++ 内存管理、JS 只引用句柄”标记为完成：

1. 在 `tessellationTiming: 'handle'` 句柄模式下，所有 `cad` BREP op（含导入、基本体、布尔、倒角、变换、草图/拉伸及常见编辑器 op）产出的 `Shape` 只含 shape handle、空占位数组（或后续可选数组字段）和 `Shape.mesh: KernelHandle`；执行全程零 `kernel.meshShape()` 数组转移、零完整 typed array 构造。
2. 四端 native 宿主（Windows/Android/iOS/鸿蒙）句柄路径的渲染、面拾取、详情、拓扑消费均基于内核缓冲/句柄或 C++ 查询；非导出路径无整份 mesh base64/JSON 传输和持久 JS 数组副本。
3. `occt-wasm` 生产宿主接入 `createWasmMeshHandleAdapter`，主线程仅使用临时 wasm memory view 上传，worker 仅分块读取，预算门禁保持有效。
4. 已有测试与真机/模拟器探针回归通过，并新增静态/运行时防回归门禁：句柄模式 `meshPayload`、`positionsB64`、`indicesB64`、`normalsB64`、legacy `retessellate` 命中数均为 0（导出豁免单独白名单）。
5. 文档（`AGENTS.md`、`docs/api-contract.md/.zh.md` 及宿主侧架构文档）同步记录句柄显示模式、legacy 边界、拓扑暂缓项与 wasm 限制。