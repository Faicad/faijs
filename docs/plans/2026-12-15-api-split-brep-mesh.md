# faijs 双面分离：cad（BREP）/ cad_mesh（网格）改造方案

状态：实施中（P0 已落地并推送；P1 代码改造完成但未推送；P2–P4 未开始）
版本影响：**breaking（major）**
范围：`packages/core` 全量、新增 `packages/mesh`、宿主装配面、语言层命名空间解析、测试与文档

本文件是执行依据。实现者只需按 §9 的阶段任务卡逐条执行；凡涉决策，以 §3 的 D1–D17 为准，不需要重新论证。

### 实施进度（2026-12-15）

| 阶段 | 状态 | 事实 |
|---|---|---|
| P0 类型归位 | 已落地、已推送 `main` | `src/shape/types.ts`、`src/display/`；`npm run typecheck` 绿；core 测试仅剩两个既有基线失败（`brepkit-batchC-fix`、`multi-engine-op-parity` 的 pocket/boss `E_PROFILE_OPEN`） |
| P1 cad 面单实现化 | 已落地、已推送分支 `wip/p1-cad-single-impl`（基于 `main` `496e74fd`） | `defineOp` 只剩 `brep` 槽；`backend-dispatch.ts` / `reconcile.ts` / `use-mesh-chain.ts` / `mesh-solid.ts` / `sdf.ts` / `knurl.ts` 已删；`ExecutionMode` / `config.mode` / `--mode` / 链偏好 / 三槽读写 / `MeshSolidRegistry` 已删；`api.d.ts`、符号表、L3 投影已重生成；`npm run typecheck`（含 `packages/core/test/**`，与 `main` 的错误集完全相同、0 新增）、`npm run lint` 绿 |
| P2 第二命名空间 `cad_mesh` | 已落地（**在 core 内**，不是独立包） | `src/shape/mesh-shape.ts`（`MeshShape` 契约 + `isMeshShape`/`assertMeshShape`/`toMeshShape`）、`src/mesh-ns/index.ts`（§6.8 的 18 个 op + `weldIndexedMesh` + `MESH_OP_META` + `hasMeshOp` + `createMeshNamespace`）；`createRuntime` 内置注册保留绑定 `cad_mesh`（`ports.meshNamespace` 可覆盖，`libs.cad_mesh` 抛 `E_CAD_RESERVED`）；`HostPorts.meshNamespace` 已加；`registerLib` 的 autoLift 推断改为 `!hasDualOp && !hasMeshOp`；`ctx.tessellate` 走当前 BREP 内核 `meshShape`（`getTessellation` 缺省密度） |
| P3 两条边界 | 两条都已落地 | `fromBrep` 不传密度时复用 `Shape` 的显示三角，传 `tol` 经内核重三角化且**不改写**原 `Shape`。`cad.fromMesh` 走「`weldIndexedMesh(tol)` → 内核 `importStl` + `reconstructSolidFromMesh` 愈合 → `fromBrep`」，`tol` 缺省 `max(1e-6, 包围盒对角 × 1e-6)`，错误码 `E_ARGS_FORM`/`E_FROM_MESH_EMPTY`/`E_FROM_MESH_NO_ENGINE`/`E_FROM_MESH_FAILED`/`E_FROM_MESH_NOT_SOLID`，新面登记 `imported:<i>` |
| P4 包拆分与文档 | 已落地（**物理拆包完成并已合并到 `main`**，`57272eb3` 起在主线） | 网格实现 67 个文件 + 3 个共享文件归位，42 个测试迁移；`packages/core/src` **零**网格依赖（tsc 通过 + 3 条 grep 断言）、`packages/mesh` 单向依赖 core；`cad.fromMesh` 已实现并双向有用例；core/mesh 两侧 tsc、lint、madge、build、覆盖率门禁、`doc-sync` 全绿 |

**与方案的偏差（据实记录）**

1. **P2 改为 core 内第二命名空间，没有新建 `packages/mesh`。** 原因见 P4 那一行的依赖清单：本轮无法在不破坏 core 的前提下物理拆包。用户可见契约（`cad` 只有 BREP、网格能力全在 `cad_mesh`、`MeshShape`、`fromBrep` 口子）已按 §6.5/§6.7/§6.8 落地，剩余差异是"包边界"而非"语义边界"。
2. **`cad_mesh` 默认内置注册**（方案 §6.5 规则 1 要求宿主经 `ports.meshNamespace` 注入）。core 自带实现时内置注册更符合"开箱即用"；宿主注入仍然优先，可用于替换实现。
3. **`defineMeshOp` 未作为独立构造函数导出**：18 个 op 在 `mesh-ns` 内以 `meshOp(name, fn)` 挂 `MESH_OP_META`，注册时显式 `autoLift: false`。`hasMeshOp` 与元数据槽已就位，后续拆包时把 `defineMeshOp` 补成公开 SDK 即可。

4. **协议层留在 core，实现层搬去网格包。** `MESH_OP_META` / `meshOp` / `hasMeshOp` / `MeshOpCtx` / `setMeshOpCtxProvider` / `getMeshOpCtx` / `defaultTessellate` 拆到新建的 `core/src/cad-runtime/mesh-op-bridge.ts`，网格包的 `mesh-ns` 只留 18 个 op + `createMeshNamespace` + `MESH_OP_NAMES`，改为 import core 的协议。理由：`registerLib` 的 autoLift 推断在 core，协议归 core 才不会让 core 反向依赖网格包。
5. **`weldIndexedMesh` 归 core**（`core/src/shape/weld-indexed.ts`，D14 单点实现）：`cad.fromMesh` 与 `cad_mesh.weld` 共用一份容差语义，否则两种焊接会给出不同顶点数。
6. **三个共享文件搬回 core**：`mesh/import-model.ts → shape/import-model.ts`、`mesh/threemf-pmi.ts → brep/export/threemf-pmi.ts`、`boolean/creased-normals.ts → display/creased-normals.ts`。它们是 BREP 侧也要用的纯数据/格式代码，留在网格包里会让 core 反向依赖它。
7. **`cad_mesh` 不再是内置绑定**（与上一轮偏差 2 相反，按 §6.5 规则 1 归位）：`createRuntime` 只在 `ports.meshNamespace` 提供时注册保留绑定；`packages/mesh` 的 `createNodeMeshPorts()` / `createBrowserMeshPorts()` 就是宿主那一侧。core 的 node/browser 宿主不再构造 `csg`/`sdf`。
8. **`E_BREP_ONLY_INPUT` 那条用例换了家**：原来的脚本用 `cad_mesh.fromBrep(...)` 造网格产物，core 宿主没有 `cad_mesh` 后该脚本连标识符都解析不到——覆盖随能力一起搬到 `packages/mesh/test/api/view-rejects-mesh.test.ts`（`cad.projectView` / `cad.projectSheet` 对 mesh-only 产物报 `E_BREP_ONLY_INPUT`），core 侧改由 `test/api/mesh-bridge-contract.test.ts` 钉 `cad.fromMesh` 入参契约、`weldIndexedMesh`、`mesh-op-bridge` 协议。
9. **覆盖率 baseline 有净变化**：`packages/mesh/api-coverage-baseline.json` 新建（L1 15 条、L2 10 条）；core 侧 baseline 因测试随实现迁出而重录——新增 24 条（align 助手、法线派生、PMI 序列化、`mesh-shape` 助手、`weldByPosition` 等，覆盖现在住在网格包），移除 36 条（`sdf`/`knurl`/`WorkerCsgBackend` 等已不在 core 导出）。`fromMesh`、`weldIndexedMesh`、`mesh-op-bridge` 三项**没有**进 baseline，是 core 自带用例真覆盖的。

**第二轮验证（2026-12-15 物理拆包）**

| 门禁 | 结果 |
|---|---|
| `packages/core` tsc（含 test） | 40 条错误 = `gitcode/main` 基线（20 类，全在 `test/**`），0 新增 |
| `packages/mesh` tsc（含 test） | 0 错误 |
| core 测试全套 | 1936 文件 / 5806 条 / 5708 通过 / 36 失败；**36 条在未改动的上游基线 worktree（`24463115`）上同样红**，不是本次拆分引入（详见下「上游既有红」） |
| 网格包测试全套 | 46 文件 / 392 条 / 385 通过 / 7 跳过 / 0 失败 |
| `npm run lint`（core src + mesh src） | 绿 |
| `npx madge --circular packages/mesh/src` | 无环 |
| `npx madge --circular packages/core/src` | 38 条（基线 35 条）；**无一条包含本次新增文件**，差异来自 `brep/mesh-solid.ts`、`api/internal/mesh-solid-op.ts`、`api/reconcile.ts` 已迁出（基线里 18 条含 `mesh-solid` 的环现为 0 条） |
| `npm run build -w @faicad/faijs` / `-w @faicad/faijs-mesh` | 双绿；`dist` 级冒烟（`cad_mesh.fromBrep` → `cad_mesh.volume` → `cad.fromMesh`）通过 |
| `check-api-test-coverage --package=core` / `=mesh` | 双绿 |
| `check-workspaces-order` / `check-ghost-deps` / `check-lockstep` | 全绿（11 workspaces、621 文件、8 包同线 0.50.0） |
| `npm run doc-sync` | 10 项门禁全绿（含重生成的 `docs/ops-api-inventory`） |

**上游既有红（与本拆分无关，需单独处理）**

`gitcode/main` 的 `24463115`（基元默认对齐统一到 BASE + 给 621 处裸调 `cad.box` 补 `align:'min'`）把 Z 向几何从「居中」改成「底面贴 0」，测试期望没跟着改。在**未改动的基线 worktree**（`C:\my\faijs-mainwt`，detached `24463115`）上实测：

- `test/api/drill-up-to.test.ts` 9 条失败
- `test/api/cadquery-selectors/selectors.test.ts` 15 条失败
- `test/api/measure-query/volume-center-of-mass.test.ts` 6 条失败
- `test/api/selectors-seam.test.ts` 1 条失败
- `test/brep/engine/brepkit-batchC-fix.test.ts` 2–6 条（`E_PROFILE_OPEN`，环境相关波动）
- `test/brep/engine/multi-engine-op-parity.test.ts` 1 条（跨引擎分歧）

本次拆分**没有新增**失败：拆分最初引入的 2 条（`api-dts-sync` 失配、`op-dims-invariant` 找不到 `fromMesh` 条目）已分别用「重跑 `gen-api-dts`」和「给 `fromMesh` 补 `DimSpec`」修掉，复测均绿。上述约 34 条属上游 anchor 变更的历史账，不在本方案范围内。

**仍存在的能力缺口（据实记录，不掩盖）**

1. ~~`cliView` / `cliRun` 没有 `meshNamespace` 透传口~~ —— **已补**（见下「装配型 CLI」）：`cliRun` / `cliView` / `cliOutline` / `cliCheck` / `cliMain` 统一多了 `ports?: Partial<HostPorts>` 注入口，网格面的 `csg` / `sdf` / `meshNamespace` 从这里进来。
2. `smlib importStl` 桥（STL → 水密 BREP）仍未重建；`cad.fromMesh` 走的是内核 `importStl` + 愈合，不是 smlib 桥。
3. `fai_split.inPlaneAngle` 的网格分支覆盖未重建（BREP 分支是否支持该键未验证）。

**装配型 CLI：`packages/cli`（`@faicad/faijs-cli`，2026-12-15 追加）**

需求原话：「是否应该有个全局的 cli，引入所有的包，包括 gears 等包？」「实现这个新包。但是不要带上 cam，这个还是测试阶段的东西。」

- **为什么是叶子包而不是 core 的第二个入口**：core 是所有下游的底座，让它 `import` gears / sheetmetal / fasteners 等于把刚拆掉的环装回去，还会把 occt-wasm / manifold 拖进纯 BREP 用户的安装。判据一句话：**「谁认识所有人」只能发生在叶子**。
- **core 侧只开一条缝**：`withExtraPorts()`（`node-host/cli.ts`）+ 四个命令选项的 `ports` 字段 + `cliMain(argv, libs, ports)`。core 一个下游包都不认识。
- **脚本面绑定**：`cad`（内置）、`cad_mesh`（经 ports）、`gears` / `sheetmetal` / `fasteners`（经 libs，`autoLift` 由「命名空间里没有 dual-op」推断为 true）。**cam 故意不在内**。
- **顺手修掉的两条真缺陷**（不在本方案范围内，但不修 CLI 就跑不起来）：
  1. `@faicad/faijs-fasteners` 的 dist 里 35 处 `import … from './data/*.json'` 没有 `with { type: 'json' }`，Node 24 直接 `ERR_IMPORT_ATTRIBUTE_MISSING` ——**这个包 npm 装下来 import 即崩**（测试走 vitest 打包解析，所以一直没暴露）。已给 35 处补齐 import attribute。
  2. `cliCheck` 只把 `libs` 的键名塞进 unknown-op 的 known 集，**却没有用 libs 装配 check 期的运行时**，于是 `gears.spurGear(...)` 被判 `SEC_FREE_IDENT` ——「run 能跑、check 说这不是合法脚本」。已改为 `createRuntime(ports, libs)`，并补一条回归用例。
- **已知边界**：`cad_mesh.fromBrepX(...)` 这类**成员调用拼错**在 check 期不报（`packageName` 非空的调用被 unknown-op 守卫按设计排除，存在性由真跑兜底）。这条已写成 `GOTCHA:` 用例钉住真实行为。

**测试处置（按 §8 三类执行完毕）**

- 作废（链切换 / 网格实体）：`api/mesh-chain-switch`、`api/use-mesh-chain-direct`、`api/mesh-solid-*`、`api/load-mesh-solid`、`brep/mesh-solid`、`brep-mesh-equivalence`、`cad-runtime/backend-dispatch-*`、`brepkit-kernel/mesh-solid-topology`、`perf/mesh-*`、`brep/engine/capability-routing`、`extra/ops/fai_split`（整文件是 mesh 分支）、`extra/ops/fai-drill-tapped.mesh`、`mesh/threemf-extrude-chain`、`api/stl-brep-path.*`、`brep/case2-load-stl-cylinder-assembly`。
- 迁到 `cad_mesh`（网格数据处理）：`api/load-file-param` 的 mesh 描述块、`api/load-multipart` 的 3MF 描述块、`api/compound-geom` / `api/place` 的 mesh 路径用例（网格组合与变换由 `cad_mesh.compound` / `translate` / `rotate` 覆盖）、`node-host/cli` 的 `E_BREP_ONLY_INPUT` 用例（改用 `cad_mesh.fromBrep` 产物）。
- 保留：引擎间 parity、外壳选择器、BREP 单实现契约（`test/mesh-ns/cad-mesh-namespace.test.ts` 新增 10 条覆盖装配守卫 / `load` / 纯三角 op / `fromBrep` 两条路径）。
- 本轮删除的断言里，有两条属于**能力暂时缺口**，需在 `cad.fromMesh` 落地后按新入口重建：①`smlib importStl` 桥（STL → 水密 BREP，原 `api/load-file-param` 用例）；②`fai_split.inPlaneAngle` 的网格分支覆盖（BREP 分支是否支持该键未验证）。

P1、P2、P3、P4 与第①②步全部**已合并到 `main` 并推送**（`gitcode/main` 从 `24463115` 推进到 `f9e5cd00`，两条跨界 op、物理拆包、文档与守卫同步都在主线）。旧工作分支 `wip/p1-cad-single-impl` 已完全包含在 `main` 中，按用户要求不再往分支写代码：改一处、commit 一处、立刻 push。

### 第①步：清 cad 侧三角产线（2026-12-15 续做）

用户批准的路线是先清 cad 侧残留的三角代码（17 条依赖边），再把 `cad_mesh` 连同网格引擎搬进 `packages/mesh`，最后让 `packages/mesh` 单向依赖 core。本轮完成第一步。

**处置结论（逐文件）**

- `api/geom.ts`：`bboxMin` / `bboxMax` / `bboxCenter` 原来用三角包围盒（`mesh/query.boundingBox`），改为问内核（新 `src/brep/shape-bbox.ts`，`kernel.getBoundingBox` 优先、三角载荷仅作无句柄兜底）。包围盒是精确几何量，混进"显示密度"是错的。
- `api/geom.ts`：`faceNormal` 的 anchor 兜底从 `mesh/query.faceAt` 改为新 `src/shape/tri-query.ts:faceAt`——同一算法，但只读 `Shape` 自带的三角载荷，不 import mesh 引擎（符合 §6.1「三角化是派生物」）。
- `extra/ops/fai_split.ts`：缺省 `bbCenter` / `bboxSize` 推导改走 `shape-bbox`；`computeBasisFromNormal` / `separationOffset` 从 `extra/mesh/fai_split.ts` 迁到新 `src/extra/split-math.ts`（纯数学，两侧共用），mesh 侧保留同名转出。
- `api/sweep.ts`：`weldVertices` / `unifyOrientation` 原从 `mesh/reconcile` 取，改为新 `src/shape/weld.ts`（纯数据规整的唯一实现）。
- `api/index.ts`、`extra/ops/compound.ts`：不再 re-export `applyTransform`。它只改 `positions`、不动 BREP 句柄，挂在 cad 库面上会让"句柄 vs 三角载荷"失配；cad 侧整件变换用 `applyTransformBrep` / `cad.place` 族，mesh 侧由 `cad_mesh.translate|rotate` 承担。
- `extra/ops/load.ts`：`detectStepUnit`（STEP 声明的长度单位）原寄生在 `mesh/io.ts`，迁到新 `src/brep/step/step-unit.ts`（STEP 是 BREP 侧格式），`mesh/io.ts` 仅转出；`brep/export/export-model.ts` 的导出回读同改。

**实现归位（一个事实一个家）**

- 新 `src/shape/weld.ts`：`weldByPosition` + `unifyOrientation`。原先三份焊接实现（`mesh/meshdata/weld.weldMesh`、`boolean/csg-core.weldPositionsWorker`、`mesh/reconcile.weldVertices`）统一到此，三处保留历史名字转发。
- 新 `src/shape/rigid-transform.ts`：`applyTransform` 唯一实现；`mesh/rigid-transform.ts` 转发；装配回放（`cad-runtime/direct-executor.ts`）改指新家。

**screw / svg / text 三条的核查结论**

- **screw 是拆开，不是整块归 mesh**：`cad.screw` 一直是 BREP 实现（`api/screw.ts:screwBrep`），mesh 版是另一个函数 `makeScrew`（返回 `GeoData`）。故把 mesh 版从 `src/primitives/screw/screw.ts` 迁到 `src/mesh/primitives/screw.ts`；`screw-db` / `thread-spec` / `drill-spec` 留在 `primitives/screw/`（两侧共用的规格数据）。
- **text / svg 本来就已经分开**，无需再拆：cad 侧 `extra/ops/text.ts`、`extra/ops/svg-extrude.ts` 走 `brep/text/text-to-solid`、`brep/svg/svg-to-solid` + `fromBrep`；mesh 版在 `extra/extras/{text-geometry,text-cjk,svg-extrude}.ts`，只被 `extra/mesh/primitives.ts` 消费。P4 搬包时随网格引擎一起走即可。

**实测（脚本 `mesh-dep-scan` 口径：core 非网格目录对 `mesh/**` `sdf/**` 的 import）**

- 模块数 28 → 27、引用文件数 31 → 26。（模块数没降反升 1，是因为 `mesh/primitives/screw` 经 `primitives/index.ts`、`browser.ts` 两个统一出口转出；这两个出口属 P4 搬迁范围。）
- cad 侧"真遗留缺陷"从约 17 条边清到只剩 2 类，且都属方案允许的"三角化派生物"：`extra/ops/load.ts` 的 `ImportModel` 类型、`brep/export/export-model.ts` 的 STL 写出器与 3MF PMI 序列化。
- 其余 22 条边全部是"`cad_mesh` 暂住 core"与"宿主装配面注入"（`manifold-loader`、`sdf/*`、`knurl/*`、`mesh/boolean|transform`、`mesh-ns`、`mesh/query`、`mesh/io`、`meshdata/*`、`extra/mesh/*`、`extra/extras/*`、`primitives/mesh-primitives`），P4 搬包后自然消失。

**验证**

- `packages/core` 的 `tsc --noEmit`（含 `test/**`）：`src` 0 错；`test` 错误集与 `gitcode/main`（`496e74fd`）**完全相同**（20 类，0 新增 0 修复）——`main` 自身在 `packages/core/test/**` 上就是红的，因为仓库根的 `npm run typecheck` 不覆盖 core 的测试目录。
- 本轮命中测试：`test/extra`、`test/primitives`、`test/api`、`test/mesh-ns`、`test/brep/export`、`test/mesh/reconcile`、`test/topology/naming/*` 合计 218 文件 2320 条全绿、无 stderr。

---

## 1. 需求原话

> 我想彻底改造faijs，让mesh和brep彻底分离，api也彻底分离。目前的cad空间留个brep，mesh独立用cad_mesh空间，是否合适？

> 彻底删除cad命名空间的mesh相关代码呀，类型当然彻底分离呀。现有代码里的mesh部分可以全部扔掉。之前的隐式mesh与brep转换全部改成显式。你继续分析这个方案

> 明明说了api分开呀。那么cad.load当然不支持stl呀。

> 三角化当然是cad的功能呀。我说的是mesh的操作能力，api，不是这个渲染时的三角化。

> api分开，当然cad里面就没有什么双槽了呀。而且不考虑兼容性。没有任何软件依赖cad命名空间里的mesh支持

> 我希望的场景是能够互操作。比如mesh转brep，以及brep转mesh，仍然是faijs的能力，只不过是显式转换，没有auto。

> 现有的这些"knurl 去留和 3MF 导入"，都迁移到cad_mesh里呀

归纳为七条约束：

1. cad 面只剩 BREP；网格的操作能力与 API 独立成 `cad_mesh`。
2. `defineOp` 不再有 `{ mesh, brep }` 双槽；cad 面每个 op 只有一个实现。
3. 三角化（BREP → 三角）属于 cad，留在 cad 侧，不在分离范围内。
4. 不考虑兼容性：存量脚本、公开子路径、测试、CLI 模式可以直接删。
5. 没有任何软件依赖 cad 命名空间里的 mesh 支持。
6. 互操作保留为 faijs 能力：`mesh → brep`、`brep → mesh` 两条**显式**转换，不存在 `auto`。
7. `knurl`、`sdf`、3MF 导入、STL 导入全部迁移到 `cad_mesh`。

---

## 2. 术语表

| 术语 | 含义 |
|---|---|
| `Shape` | BREP 实体的数据载体：句柄（外置在 runtime `slots`）+ 拓扑 + 三角载荷 + 元数据。**本次改造中字段不变** |
| `MeshShape` | 网格真源：纯三角 + 材质分组 + 变换 + 单位。无句柄、无拓扑、无命名、无 PMI |
| 三角载荷 | `Shape` 上的 `positions` / `indices` / `normals`，供显示、导出、拾取。属于 cad |
| 产出侧归属 | 转换 op 住在**产出类型**所属的命名空间：`fromMesh` 产出 `Shape` → 住 `cad`；`fromBrep` 产出 `MeshShape` → 住 `cad_mesh` |
| 绑定（binding） | 脚本里能直接写的命名空间名：`cad`、`cad_mesh`。与 npm 包名不是一回事 |
| 网格链 / BREP 链 | 旧概念，改造后不复存在。本文出现该词只用于描述**现状**或旧代码（如 `chainPref`）；新契约的判据一律是"是不是 `Shape`" |

---

## 3. 决策清单（D1–D17）

| # | 决策 | 依据 |
|---|---|---|
| D1 | `cad_mesh` 是**同进程的第二内置绑定**，实现放在独立包 `@faicad/faijs-mesh`；core 不依赖该包 | `manifold-3d` 是 wasm，不能拖累所有 core 用户；句柄不跨边界（三角是纯数据），分包不影响转换质量 |
| D2 | SDK 保留两个构造函数 `defineOp`（brep）与 `defineMeshOp`（mesh），各自单实现；`dispatchPath` 整文件删除 | 无双槽则无分派；"走哪条链"由编写期选构造函数决定 |
| D3 | `Shape` 保留三角载荷；三端壳消费的 `positions/indices/normals` 契约不变 | 三角化是 cad 能力；改它会把改动外溢到仓库之外 |
| D4 | 跨界只有两条 op：`cad.fromMesh`、`cad_mesh.fromBrep`，各归产出侧 | 与 `importStep`/`importBrep` 归属口径一致 |
| D5 | `knurl`、`sdf`、3MF 导入、STL 导入全部迁 `cad_mesh`；cad 面零引用 | 用户明确要求 |
| D6 | `cad_mesh` **不镜像** cad 的建模 op（不提供 `cad_mesh.box`）；要网格盒写 `cad_mesh.fromBrep(cad.box(...))` | 镜像 op 的唯一用途是替代 cad op，前提已被废止 |
| D7 | 单位：`MeshShape.unit` 必填；构造 op（`load` / `sdf` / `fromBrep`）缺单位直接报 `E_MESH_UNIT_REQUIRED`，**不设 `'mm'` 兜底**；`cad.fromMesh` 的 `unit` 仅作覆盖；删 `registerDetectedUnit` 全局态 | 单位猜测是隐式语义假设，必须由数据或调用方声明。缺省 `'mm'` 是第三条隐式路径，与删除 `guessStlUnit` 的动机相悖 |
| D8 | `Shape` 的身份设施对 `MeshShape` **不支持**：`keep`、角色表（`replica[k]`）、`faceRef`、PMI、拓扑命名一律报错 | 网格没有身份系统；复制等于把 L3 拓扑再实现一遍 |
| D9 | `cad_mesh` 的函数名存在性由 **check 期宿主传入的命名空间键集**校验（第一层）；静态符号表的网格部分由网格包自带（第二层，见 D17）；core 自身的符号表生成只扫 cad | core 不能 import 网格包，core 的静态表无法生成 mesh 名；第三方库已有同款的第一层机制 |
| D10 | `createRuntime` 删除 `mode` 参数位：`createRuntime(ports, libs?, options?)`；全仓约 148 处调用点同步改 | `mode` 的语义被"用哪个命名空间"取代，留下死参数比改调用点更贵 |
| D11 | 无兼容层：不保留 `./mesh/*` 子路径、不保留 `--mode`、不保留 `useMeshChain`、不保留 `solid()` 产物出口 | 用户明确"不考虑兼容性" |
| D12 | 默认参数：`fromBrep` 的 `tol=0.1`、`angular=2π/32`（与显示三角化同口径）；`fromMesh` 的 `tol=max(1e-6, 包围盒对角×1e-6)`、`heal=true` | 复用 `brep/mesh-solid.ts` 已定标的缺省值，避免再造一套 |
| D13 | `defineMeshOp` 的实现签名是 `(inputs, params, ctx)`（与 `defineOp` 同序，`ctx` 排第三）；`ctx.tessellate(shape, density)` 由 `CadRuntime` 在调用时注入，是 `cad_mesh.fromBrep` 重三角化的**唯一**能力来源 | 重三角化需要 runtime 私有状态（BREP 内核、句柄缓存、执行锁，见 `runtime.ts:2617`）；只有 `inputs`/`params` 两个参数时拿不到它，`tol`/`angular` 会变成假参数 |
| D14 | 纯三角的顶点焊接 `weldIndexedMesh` 放在 **core** `src/shape/`，`faijs-mesh` 引用它；`cad_mesh.weld` 与 `cad.fromMesh` 共用这一份。`fromMesh` 的管线改为 `weldIndexedMesh(tol)`（core，纯数据）→ 内核 `importIndexedMesh` → 内核 `unify`；内核私有 `weld` 不再被 `fromMesh` 调用 | 依赖方向是 `faijs-mesh → faijs`，焊接放在网格包则 core 无法引用，必然出现两套焊接、两套容差含义 |
| D15 | `cad_mesh.load` **始终返回单个 `MeshShape`**；多对象 3MF 的子件放 `children`，不返回数组 | 同一个 op 按文件内容改变返回类型，正是本次改造要消灭的隐式多态 |
| D16 | `MeshShape.transform` 只由 3MF 组件导入写入、导出时透传；`translate` / `rotate` / `scale` 一律**烘焙进顶点**，查询 op 不应用 `transform` | 顶点与 `transform` 字段同时承载位移会产生"体积算不算 transform"的歧义；与 `Shape.transform` 现状（导入写入、导出只读）一致 |
| D17 | `faijs-mesh` 构建时用 core 导出的符号表生成函数，对自己的 op 源码生成 `cad_mesh` 符号表并随包发布（`@faicad/faijs-mesh/symbol-table`）；`check` 能解析到该包时合并进静态校验 | `cad_mesh` 是内置绑定，按第三方库的动态路径校验会让拼写错误只能到 run 期才暴露；生成函数复用不引入 core → mesh 的依赖 |

---

## 4. 现状代码事实

### 4.1 op 层：mesh 实现是核心词汇

`packages/core/src/api` 共 186 个 `.ts` 文件 42,623 行（含少量同目录测试），`defineOp` 定义点 153 处。带 mesh 实现的是 **14 个双实现 + 2 个仅网格**：

| op 族 | 文件 | op |
|---|---|---|
| 基本体 | `api/primitives.ts` | `box` `sphere` `cylinder` `cone` `wedge` |
| 布尔 | `api/boolean.ts` | `union` `subtract` `intersect` |
| 变换 | `api/transform.ts` | `translate` `rotate_euler` `scale` `scale3d` |
| 定位/装配 | `api/place.ts`、`api/screw.ts` | `place` `screw` |
| 仅网格 | `api/sdf.ts`、`api/knurl.ts` | `sdf` `knurl` |

注：`api/brep-operations/joinery-brep.ts` 里出现的 `mesh:` 是函数参数名，不是 op 实现，勿误删。

### 4.2 分派层：287 行判定逻辑将失去全部输入

`cad-runtime/backend-dispatch.ts`（287 行）：

| 符号 | 行 | 职责 |
|---|---|---|
| `assertShapeSlotExclusive` | 40 | 三种句柄槽互斥校验 |
| `assertMeshSolidInputs` | 84 | 网格实体输入与后端声明校验 |
| `dispatchPath` | 162 | 对外唯一入口 |
| `decidePath` | 199 | `mode` × `engines` × 是否在链上，三轴判定 |

依赖四份 runtime 全局态：`config.mode`、`config.brepEngineId`、`getChainPreference()`、`Backends.kernel.meshSolid`。cad 面去掉 mesh 实现后 `impls.mesh` 恒 `undefined`，mesh 分支全部不可达。

### 4.3 值层：一个 `Shape` 背三种身份

`Shape` 定义在 `mesh/types.ts:99`；句柄不在字段上，外置在 `runtime-state.slots`（`WeakMap<Shape, {solid?, meshSolid?, meshFace?}>`）。`shape.ts`（544 行）五个构造入口：

| 构造器 | 行 | 产出身份 | 本次处置 |
|---|---|---|---|
| `solid(mesh)` | 72 | **无句柄** | 保留为内部原语，删四条外部出口（见 4.3.1） |
| `curve(mesh)` | 87 | 无句柄 | 同上 |
| `fromBrep(mesh, holder)` | 108 | BREP 链 | 成为唯一固体入口 |
| `fromMeshSolid(mesh, holder)` | 147 | 网格实体 | 删除 |
| `fromMeshFace(mesh, holder)` | 172 | 网格链面 | 删除 |

`attachBrep`（`shape.ts:286`）内还有反向互斥，抛 `E_SHAPE_SLOT_EXCLUSIVE`（`:292`），随三槽删除。

#### 4.3.1 `solid()` 的四条外部出口（必须逐一改掉，否则"Shape 必有句柄"不成立）

| 位置 | 现状 | 处理 |
|---|---|---|
| `define-op.ts:237 wrapMeshOne` | 库函数返回 `MeshData` 时包成 `solid()` | 随 mesh 槽删除 |
| `extra/ops/load.ts:349 buildMeshPart` | 无网格后端时 `return solid(shape)` | 随网格导入迁出，cad 侧不存在 |
| `extra/ops/fai_split.ts:187` | `{ front: solid(...), back: solid(...) }` | 随 mesh 分支删除 |
| `api/wire.ts:63` | `curve({...})` 产出无句柄曲线 | 改走 `fromBrepCurve` |

### 4.4 网格内核与端口

| 组件 | 位置 | 规模 |
|---|---|---|
| 网格内核 | `mesh/*.ts` | 32 文件 7,125 行 |
| SDF | `sdf/` | 5 文件 706 行 |
| 滚花 | `mesh/knurl/` | 6 文件 1,819 行 |
| CSG（manifold） | `boolean/`（11 文件 2,223 行）中的 `csg-core.ts` 753 / `csg-backend.ts` 198 / `manifold-preview.ts` 55 | 约 1,000 行 |
| 网格实体后端 | `brep/mesh-solid.ts` + `brep/engine/adapters/*` | 内核私有 `weld`/`unify` |
| 宿主端口 | `cad-runtime/ports.ts`：`CsgBackend`(:279)、`SdfBackend`(:280) | 随包迁出 |
| 依赖 | `packages/core/package.json` | `manifold-3d@^3.5.1` |

`brep/mesh-solid.ts` 已定死的规范化顺序（**不可交换**）：`importIndexedMesh → weldShellsAndFaces(tol) → unifyFaces()`；先 `unifyFaces` 会把实体做坏（体积归零）。缺省焊接容差 `max(1e-6, 包围盒对角线 × 1e-6)`；缺省三角化 `0.1 / 2π/32`。

### 4.5 导入导出：格式路由藏在 `load` 里

`extra/ops/load.ts`（约 470 行）：

| 格式 | 现状路径 | 备注 |
|---|---|---|
| STEP / BREP | BREP 通道（XCAF 装配树 / `loadBrepAssemblyNative`） | 保留 |
| STL | **BREP 通道，实为网格重建**：`importStl → weld → unify`（brepkit，条件 `meshBackend.kernel === kernel`）或 OCCT 愈合管线 `reconstructSolidFromMesh`（`occt-kernel/meshReconstruct.ts`：`fixShape → healSolid → fixFaceOrientations → removeDegenerateEdges → unifySameDomain`，容差重试 1e-5 / 1e-4 / 1e-3 / 1e-2） | 迁网格面 + `fromMesh` |
| 3MF | **只能网格**（「内核无 import3mf」） | 迁网格面 |
| 单位 | `guessStlUnit` 尺寸猜测 + `registerDetectedUnit`（该文件 5 处）写 runtime 全局 | 删除 |

导出侧：`api/export-stl.ts` 直接序列化 `Shape` 自带三角（无内核调用）；`api/export-3mf.ts` 额外读 `materialGroups` / `vertexColors`。

### 4.6 语言层命名空间解析

| 事实 | 位置 | 影响 |
|---|---|---|
| 缺省命名空间是**单值**字符串 `defaultNsName` | `metadata-extractor`（`nsBindings` + `defaultNsName` 判定） | `cad_mesh.xxx` 会被当 `unknown variable` |
| 命名空间裸调用分支要求 `callee.object.type === 'Identifier'` | `metadata-extractor.ts:2610` | 三层 `cad.mesh.box(...)` 落不到该分支 |
| 非裸名 receiver 的裸调用按副作用语句处理、不产 `StatementSummary` | `metadata-extractor.ts:2640` | 同上，故不采用子命名空间 |
| 符号表是扁平裸名键；扩展条目走 `registerSymbolTableEntries` | `lang/symbol-table.ts:49` | 无命名空间维度 |
| check 的 unknown-op 守卫**只查默认命名空间** | `node-host/cli.ts:408` 起 | `cad_mesh` 的拼写错误默认不拦 |
| 保留绑定是静态 `Set(['cad'])` + `_cadReserved` 布尔 | `runtime.ts:724`、`:784` | 加第二绑定要改成注入式 |
| `createRuntime(ports, mode?, libs?, options?)` | `runtime.ts:3697` | 删 `mode` 位影响全仓约 148 处调用 |
| `ExecutionMode = 'auto' \| 'brep' \| 'mesh'` | `ports.ts:308` | 删除 |
| 模块解析保留前缀要求精确或 `前缀 + '/'` 匹配 | `module-resolver/resolver.ts` `isReserved` | `@faicad/faijs-mesh` **不**被 `@faicad/faijs` 前缀覆盖 |

### 4.7 公开面与测试规模

- `packages/core/package.json`：117 个 export 子路径，其中 20 个与网格相关（`./mesh` + 16 个 `./mesh/*`，加 `./brep/mesh-solid`、`./primitives/mesh-primitives`、`./occt-kernel/meshReconstruct`）。
- `Shape.positions`/`indices` 在 `src/` 被 45 个文件、158 处引用（api 26 / boolean 25 / occt-kernel 20 / brep 14 / brepkit 12 / cad-runtime 10 / smlib 9 / browser-host 5 / node-host 3 / 其余 3）。
- 按文件名命中 mesh/parity/csg/sdf/knurl/threemf/stl 的测试 **58 个**（处置见 §8）。
- 测试与 fixture 引用 `.stl`/`.3mf` 共 **119 处**；CLI `--mode` 出现 **18 处**。

---

## 5. 六个隐式转换现场

| # | 隐式转换 | 现场 | 显式替代 |
|---|---|---|---|
| 1 | 按输入猜链（auto） | `backend-dispatch.ts:278` | 不存在：类型决定 |
| 2 | 脚本中途切链 | `api/use-mesh-chain.ts` | 删除 |
| 3 | 断链归约 brep → mesh | `api/reconcile.ts` + `mesh/reconcile.ts` | 不存在：没有"断链"状态 |
| 4 | 格式路由（STL 走内核愈合、3MF 走网格） | `extra/ops/load.ts:110-136` | `cad.load` 只收 STEP/BREP；`cad_mesh.load` 收 STL/3MF；转 brep 走 `cad.fromMesh` |
| 5 | 单位猜测 | `guessStlUnit` + `registerDetectedUnit` | `MeshShape.unit` 必填；`fromMesh` 的 `unit` 仅覆盖 |
| 6 | 网格实体在 cad op 内被规范化 | `api/primitives.ts` 的 `setPendingMeshSolid` / `normalizeMeshSolid` | 随 mesh 实现删除 |

第 4 条的两条 mesh→brep 通道**必须合并成一个名字** `cad.fromMesh`，不允许暴露两个入口。

滚花是第 3 条最典型的实例：`api/knurl.ts:53` 目前调用 `reconcileBrepInputs([input])` 把 BREP 输入静默焊成网格；迁移后这行消失，因为 BREP 输入不可能到达 `cad_mesh`。

---

## 6. 目标架构

### 6.1 三条不变量

1. **`Shape` 必为 BREP 实体（必有句柄）。** 唯一固体构造入口 `fromBrep`（曲线 `fromBrepCurve`）；`solid()`/`curve()` 降为内部数据壳原语，§4.3.1 四条外部出口清空后无法再产出无句柄 Shape。
2. **跨界只有两条边，各归产出侧。** `cad.fromMesh`（产出 `Shape`）、`cad_mesh.fromBrep`（产出 `MeshShape`）。其余 op 只吃吐自己那一种类型。
3. **三角化是派生物，不是值。** 没有任何 API 把三角化当几何输入；`Shape` 的三角只服务显示、导出、拾取。

### 6.2 SDK：两个构造函数

签名示意（参数形态沿用现有 `DualOpOptions`，此处只表达"单实现"）：

```ts
// @faicad/faijs/sdk
export function defineOp(decl: {
  name: string
  brep: (inputs: readonly Shape[], params: unknown) => Shape | Promise<Shape>
  schema: ArgSchema
  naming: Provenance
  slotMap?: SlotMap
  paramDims?: ParamDims
  engines?: readonly BrepEngineId[]
}): OpFunction

// @faicad/faijs-mesh/sdk
export function defineMeshOp(decl: {
  name: string
  mesh: (
    inputs: readonly MeshShape[],
    params: unknown,
    ctx: { tessellate(shape: Shape, density: TessellationDensity): Shape },
  ) => MeshShape | Promise<MeshShape>
  schema: ArgSchema
  paramDims?: ParamDims
}): MeshOpFunction
```

- 两个构造函数各自单实现，**没有"实现集"概念**。
- **两个构造函数的参数顺序统一为 `(inputs, params)`**（D13 的 `ctx` 排第三）：现有 `union` 的 brep 实现已是 `(...shapes)` 加尾部 `extractOptions`，沿用这一顺序，库开发者不必在两套构造函数之间切换习惯。
- 实现返回类型**沿用现状**（同步值或 `Promise` 均可，由包装器统一 `await`）；上面的 `Shape | Promise<Shape>` 只表达"单实现"，不改变现有同步实现。
- `defineMeshOp` 的 `ctx.tessellate` 由 `CadRuntime` 提供（D13）：只有 `fromBrep` 使用它；其余网格 op 忽略 `ctx`。
- `dispatchPath` 里原本承担两件事，删除时**只删一件**：
  - 「路径选择」（按 mode/chain/输入判 brep 还是 mesh）→ 随 mesh 消失；
  - 「引擎身份校验」（`engines` 白名单，原 `decidePath` 的 D11-2/D11-4）→ **搬进 `defineOp` 包装器**，在实现调用前静态抛 `BrepUnsupportedError`。否则 `cad.surface()` 在 brepkit 上会跑进实现再炸，退化成"运行时才发现"。
- `compatOp`（`api/internal/compat-op.ts`）保持现状，其"brep-only"语义由特例变成唯一语义。
- `defineMeshOp` 不产生 `naming` / `slotMap` / `engines`：网格没有面身份，也没有引擎白名单。

### 6.3 类型契约

**`Shape`**：字段不变（`positions` / `indices` / `normals` / `appearance` / `materialGroups` / `vertexColors` / `meta` / `pmi` / `transform` / `faceRanges` / `children` + 三个内部三角槽）。仅删除 `meshSolid` / `meshFace` 两个槽的读写函数。文件从 `src/mesh/types.ts` 迁到 `src/shape/types.ts`，新增公开子路径 `./shape/types`，删除 `./mesh/types`。

**`MeshShape`**（文件：`src/shape/mesh-shape.ts`，经 `./shape/types` 公开）：

```ts
export interface MeshShape {
  readonly kind: 'mesh'
  positions: Float32Array
  indices: Uint32Array
  normals?: Float32Array
  materialGroups?: Array<{ start: number; count: number; appearance: PbrAppearance }>
  vertexColors?: Float32Array
  transform?: { translate?: Vec3; rotate?: { angle: number; axis?: Vec3 }; matrix?: number[] }
  /**
   * 必填字段，由构造 op 填满，不读任何全局态，也没有缺省值（D7）：
   * 文件有单位声明 → 取声明；无声明（STL / SDF）→ 取调用方传入值；
   * 两者皆无 → 构造 op 报 `E_MESH_UNIT_REQUIRED`，不产出 MeshShape。
   */
  unit: UnitName
  name?: PartName
  /** 多零件（3MF multi-object）唯一需要的树结构；`load` 始终返回单个 MeshShape，子件在此（D15）。 */
  children?: MeshShape[]
  meta?: { name?: string; description?: string }
}
```

`transform` 的写入方只有 3MF 组件导入，导出时透传；`translate` / `rotate` / `scale` 直接改写顶点，不写本字段；`volume` / `area` / `bbox` / `isWatertight` 不应用本字段（D16）。

刻意不复制：`pmi`、`faceRanges`、角色表、`keep`、拓扑命名。理由见 D8。

### 6.4 两条跨界 op

```ts
// cad 侧（core）：网格 → 精确实体。有损重建。
cad.fromMesh(mesh: MeshShape, opts?: { unit?: UnitName; tol?: number; heal?: boolean })
  : Promise<Result<Shape, FromMeshError>>

// 网格侧（packages/mesh）：精确实体 → 网格。离散化派生。
cad_mesh.fromBrep(shape: Shape, opts?: { tol?: number; angular?: number })
  : Promise<MeshShape>
```

`FromMeshError` 字段（实现必须全部回传，禁止只给一句"几何无效"）：

| 字段 | 类型 | 含义 |
|---|---|---|
| `code` | `'E_FROM_MESH_OPEN' \| 'E_FROM_MESH_NONMANIFOLD' \| 'E_FROM_MESH_SELF_INTERSECT' \| 'E_FROM_MESH_NO_ENGINE'` | 失败类别 |
| `channel` | `'indexed' \| 'stl'` | 实际走的通道（`indexed` 优先；引擎无该原语时退 `stl`） |
| `toleranceUsed` | `number` | 实际焊接容差 |
| `weldedVertices` | `number` | 焊接掉的重复顶点数 |
| `mergedFaces` | `number` | `unify` 合并的共面面数 |
| `watertight` | `boolean` | 结果是否水密 |
| `attempts` | `Array<{ tol: number; ok: boolean; reason?: string }>` | 每一档容差的尝试记录（不许静默重试） |

语义硬约束：

- `fromBrep` **不因几何原因失败**；同参数结果稳定可复现，误差只有离散化误差。宿主或内核错误（如重三角化时内核抛错）照常抛出，不吞成 `Result`。未传 `tol` / `angular` 时直接读取 `Shape` 已有的显示三角；传了则经 `ctx.tessellate`（D13）按该密度重新三角化，不修改 `Shape` 自身的显示几何。
- `fromMesh` **会失败**，失败必须带完整诊断。管线固定为 `weldIndexedMesh(tol)`（core 纯数据，D14）→ 内核 `importIndexedMesh` → 内核 `unify`；三段顺序不可交换（先 `unify` 会把实体做坏，见 §4.4）。
- **往返不闭合**：`fromMesh(fromBrep(x)) ≠ x`，丢的是曲面、面边界、拓扑、公差。这是几何事实，必须写进 `docs/api-contract.md`。

### 6.5 装配与命名空间解析

```ts
createRuntime(ports: HostPorts, libs?: Record<string, LibNamespace>, options?: CadRuntimeOptions): CadRuntime
```

`HostPorts` 新增一项：

```ts
/** 网格命名空间。提供即注册为保留绑定 cad_mesh；不提供则该绑定不存在。 */
meshNamespace?: LibNamespace
```

装配规则（实现细节，逐条可验）：

1. `meshNamespace` 存在 → `registerLib('cad_mesh', ns, { packageName: '@faicad/faijs-mesh' })`，并把 `cad_mesh` 加入该 runtime 的保留名集合。
2. 脚本里 `cad_mesh.xxx` 在静态分析阶段识别为命名空间调用：`metadata-extractor` 的"内置命名空间名集合"由**装配期注入**（`defaultNsName` 单值 → `builtinNsNames: readonly string[]`）。绑定名 `cad_mesh` 是设计常量（与 `cad` 同层，允许出现在 runtime 装配代码里）；**不允许硬编码的是函数名**，语言层不得认识 `load`/`union` 之类的具体 op。
3. 未装配时 `cad_mesh` 不在内置命名空间集合里，走 `E_REFERENCE`；但诊断必须特判 `cad_mesh.` 前缀，文案为「`cad_mesh` 未装配：`@faicad/faijs-mesh` 未安装或宿主未注入 `ports.meshNamespace`」，不得只报 `unknown variable`。
4. 保留名守卫从 `Set(['cad'])` + `_cadReserved` 布尔，改为按 runtime 实例持有的保留名集合；宿主再注册同名绑定仍抛 `E_CAD_RESERVED`。
5. `registerLib` 的 `autoLift` 推断需扩展：现在是 `!hasDualOp(ns)`，改为 `!hasDualOp(ns) && !hasMeshOp(ns)`。否则注册进来的网格命名空间会被 `compatOp` 当 brep 函数包装（`compatOp` 是 brep-only），整面失效。
6. runtime 调用网格 op 时传入第三参数 `ctx`，其 `tessellate` 复用 `retessellateOne` 的密度换算与内核调用，但**只返回新三角、不写回** runtime 内的显示 `Shape`（D13）。

校准规则（D9 + D17），两层叠加：

- **第一层（运行期键集）**：`cad_mesh` 的函数名存在性由 check 期传入的命名空间对象键集校验：`node-host/cli.ts` 的 unknown-op 守卫现在只查缺省命名空间；改为"按 binding 查对应 ns 的键集"，未提供该 ns 时跳过（与第三方库现行行为一致）。**同一规则同时适用于 `runtime.check()` 与 `cli check`**，两处必须一致，不得只改 CLI。
- **第二层（静态符号表）**：`gen-symbol-table.ts` 改为导出一个生成函数，`gen-symbol-table.ts` 自身的调用方式与产出不变，静态表的 cad 部分仍只扫 core；`faijs-mesh` 在自己的构建步骤里调用该函数扫描自己的 op 源码，产出 `@faicad/faijs-mesh/symbol-table`。`check` 能解析到该子路径时把 `cad_mesh` 条目并入静态校验，解析不到时退回第一层。core 不 import 网格包。
- 残余代价（写进契约，不要当缺陷报）：宿主既未注入 `meshNamespace`、又装不上 `@faicad/faijs-mesh` 时，`cad_mesh` 拼写错误在 `check` 阶段漏过，由 `run` 兜底。

`ExecutionMode` 删除后：

- `CadRuntime` 构造签名同步删 `mode`；
- 全仓约 **148 处** `createRuntime(` 与 **6 处** `createBareRuntime(` 调用点需改（多数只传 `ports`，机械修改）；
- `node-host/cli.ts` 的 `--mode` 及其文档、`packages/tests`、`packages/demo` 同步删。

### 6.6 包与目录

```
packages/core   @faicad/faijs        Shape / MeshShape 类型契约、cad 面、BREP 实体链、三角化、weldIndexedMesh、fromMesh、display
packages/mesh   @faicad/faijs-mesh   MeshShape 操作集、网格内核、manifold-3d、sdf、STL/3MF 导入、fromBrep、cad_mesh 符号表
```

- 依赖方向单向：`faijs-mesh → faijs`；core 的 `dependencies` 移除 `manifold-3d`。
- `manifold-3d`、`fflate`、`@xmldom/xmldom`：前者随包迁走；后两者被 3MF 写出器使用，写出器留 core，故**留在 core**。
- `fromMesh` 留 core：它产出 `Shape`，与 `importStep`/`importBrep` 同归属。它所需的内核原语（`importIndexedMesh`/`unify`）是纯三角进、句柄出，发生在消费侧内核实例内，**句柄不跨界**；入口处的顶点焊接用 core 自己的 `weldIndexedMesh`（`src/shape/`，D14），`faijs-mesh` 的 `cad_mesh.weld` 引用同一函数。
- 工程项（缺一不可）：`workspaces` 数组顺序追加在 core 之后（`check-workspaces-order.mjs` 断言）；根 `tsconfig` paths；vitest alias；`npm run build` 顺序；`check-lockstep.mjs` 覆盖新包（版本与 `config.faijsVersion` 同线）；新包 `api-coverage-baseline.json`；`scripts/check-ghost-deps.mjs` 通过。

### 6.7 MeshShape 在运行时中的身份（此前未定义，本次定死）

| 关注点 | 规则 |
|---|---|
| 语句产出类型 | `ExecutionResult.outputs` 类型为 `Array<Shape \| MeshShape>`；判别用 `obj.kind === 'mesh'`。宿主只读 `positions/indices/normals`，两类型字段同形，三端的显示路径不改（TS 侧加一次窄化）；拾取路径按本表"拾取"一行处理 |
| 导出权限 | `cad_mesh.exportStl` / `export3mf` 与 cad 侧同一条 `hostEnv === 'node'` 门禁，非 node 宿主报 `E_HOST_UNSUPPORTED` |
| 变量与输出命名 | 与 cad 一致：语句产出按词法名分配（`part0` / `part1`…），`ExecutionResult` 的输出列表含 MeshShape 条目 |
| 句柄登记 | **不登记**，`runtime-state.slots` 不写条目 |
| 拓扑缓存 | **不写** `topologyCache` |
| 拾取 | **只支持整体拾取**：不产出拓扑数据、没有面级命中。三端壳对 `kind === 'mesh'` 的输出不得按面查询拓扑（拓扑 ↔ 显示一一对应的红线只约束 `Shape`） |
| 显示 | 宿主直接读 `positions/indices/normals`；`transform` 由壳在渲染时应用（与 `Shape.transform` 的壳侧处理相同） |
| 变换 op | `translate` / `rotate` / `scale` 改写顶点，不写 `transform`（D16） |
| `keep` | `part0.keep()` 对 MeshShape 报 `E_KEEP_ON_MESH`（keep 依赖拓扑角色） |
| 角色表 / `faceRef` / `pmimark` | 不可用，报 `E_NO_IDENTITY_ON_MESH` |
| 方法挂载 | 只挂 `meta`（名称/描述）；不挂 appearance 方法、不挂 PMI 方法；外观用 `materialGroups` 字段 |
| 增量重放 | 语句键 = 语句文本哈希 + 输入 MeshShape 内容哈希；不参与拓扑 diff |
| 序列化 | 可 `structuredClone`（全字段纯数据）；worker 往返回转后仍等值 |

### 6.8 `cad_mesh` 的 op 清单（18 个，D6 之外的完整面）

| 类别 | op | 签名要点 |
|---|---|---|
| 导入 | `load(file, { unit? })` | 仅 STL / 3MF；后缀白名单外直接报错；始终返回单个 `MeshShape`，多对象子件在 `children`（D15）；文件与入参都没有单位时报 `E_MESH_UNIT_REQUIRED`（D7） |
| 生成 | `sdf({ code, box?, resolution?, unit, params? })` | 距离场采样；`unit` 必填（D7） |
| 生成 | `knurl(mesh, params)` | 自 `cad.knurl` 迁入，入参为 MeshShape |
| 布尔 | `union` / `subtract` / `intersect` | manifold 内核，走 `csg` 端口 |
| 变换 | `translate` / `rotate` / `scale` | 改写顶点，不写 `transform`（D16） |
| 组合 | `compound(meshes)` | 3MF 多零件 / 多对象 |
| 修复 | `weld(mesh, { tol? })` | 调用 core 的 `weldIndexedMesh`，与 `cad.fromMesh` 入口是同一个函数（D14） |
| 查询 | `volume` / `area` / `bbox` / `isWatertight` | 纯三角计算；不应用 `transform`（D16） |
| 导出 | `exportStl` / `export3mf` | 与 cad 侧共用底层写出器，入口两侧各一 |
| 跨界 | `fromBrep(shape, opts?)` | 唯一 brep → mesh 入口；未传 `tol`/`angular` 读显示三角，传了经 `ctx.tessellate` 重三角化（D13） |

表中顺序是**脚本调用序**；`defineMeshOp` 实现体内统一为 `(inputs, params, ctx)` 三个参数（D13），多输入 op（`union`/`compound`）从 `inputs` 取，只有 `fromBrep` 使用 `ctx`。

### 6.9 迁移后的调用形态

```js
// 滚花：原来 cad.knurl 内部对 BREP 输入做隐式归约（api/knurl.ts:53）
const mesh = cad_mesh.fromBrep(part0, { tol: 0.1 })
const knurled = cad_mesh.knurl(mesh, { knurlTextureHeight: 0.5 })
cad_mesh.exportStl(knurled, 'grip.stl')

// STL：cad 侧不再读网格文件
const m = cad_mesh.load('scan.stl', { unit: 'mm' })
const solid = cad.fromMesh(m, { tol: 1e-4 })   // 有损重建；err 在语句边界展开为 failedAt

// 3MF：只存在于网格面。load 始终返回单个 MeshShape，多对象子件在 children
const asm = cad_mesh.load('bambu.3mf')
const merged = cad_mesh.union(asm.children)
```

`Result` 仍由语句边界自动展开（err → `ExecutionResult.failedAt`），脚本里不写 `await`。

### 6.10 保留清单（易误删，逐条对照）

| 项 | 位置 | 为什么留 |
|---|---|---|
| `Shape` 的三角载荷、`BREP_TESS` / `BREP_LAZY_TESS` | `src/shape/types.ts` | cad 的显示/导出管线；拓扑 ↔ 显示一一对应的载体 |
| `retessellate` | `cad-runtime/runtime.ts:2617` | 宿主按需重新三角化（延迟物化） |
| `display-geometry.ts` 与 `deriveNormals` | 现 `mesh/display-geometry.ts`、`boolean/deriveNormals.ts` → 都迁 `src/display/` | 法线口径（OCCT 节点法线 / 60° 折痕）。它是 cad 的显示能力，不是网格链代码 |
| `buildTopologyFromMesh` | `brep/brep-topology.ts` | "给内核实体从三角化建拓扑"，服务 BREP 侧 |
| 引擎 `importStl` | L1 | `fromMesh` 的备选通道 |
| `occt-kernel/meshReconstruct.ts` | `occt-kernel/` | `fromMesh` 的 OCCT 愈合实现 |
| STL / 3MF 写出器 | `brep/export/stl.ts`、`api/export-3mf.ts` 的底层写出 | cad 导出仍需要；网格侧复用同一实现 |
| `SdfBackend` / `CsgBackend` 的**调用方约定** | — | 端口随包迁走，但"宿主注入、引擎不探测环境"的约定不变 |

---

## 7. 不可表示清单

删除双槽后，下列状态不再能被构造。它们今天的守卫是一批错误码，之后由类型守卫：

| 消失的状态 | 今天的守卫 |
|---|---|
| 一个 Shape 同时带 BREP 句柄与网格句柄 | `E_SHAPE_SLOT_EXCLUSIVE`（`backend-dispatch.ts:40`、`shape.ts:292`） |
| 网格实体与裸网格混在同一调用 | `E_MESH_SOLID_MIXED`（`:94`） |
| 网格后端未声明却收到网格实体 | `E_MESH_SOLID_UNSUPPORTED`（`:104`） |
| op 没有 mesh 实现却被迫走 mesh | `E_MESH_UNSUPPORTED`（`:210`、`:233`） |
| op 没有 brep 实现 / 输入不在链上 | `E_BREP_UNSUPPORTED` 的**路径类**用法（`:244`、`:247`）。注意：引擎身份类（`engines` 白名单不匹配）保留，搬进 `defineOp` 包装器 |
| BREP 链断裂 | `part-brep-lost` 事件（`EventSink` 本身保留，只删这个事件类型） |
| 脚本中途切链 | `useMeshChain` + `chainPref` 前缀扫描（`runtime.ts:3548`） |

---

## 8. 测试处置

规则：凡断言"cad 面能产出网格/能切链/能混链"的用例**作废**；凡断言 BREP 引擎间一致性的**保留**；凡只测网格数据处理的**迁 `packages/mesh`**。

| 类别 | 处置 | 代表文件 |
|---|---|---|
| 链切换与混链 | 作废 | `test/api/mesh-chain-switch.test.ts`、`use-mesh-chain-direct.test.ts`、`cad-runtime/backend-dispatch-mesh-solid.test.ts`、`brep-mesh-equivalence.test.ts`、`tests/faijs/parity/parity.test.ts` |
| 网格实体建模 | 作废 | `test/api/mesh-solid-*.test.ts`（4 个）、`load-mesh-solid.test.ts`、`tests/faijs/mesh-solid/`、`multi-mesh/` |
| CSG / SDF 后端 | 迁包 | `test/boolean/csg-*.test.ts`（4 个）、`browser-host/inline-{csg,sdf}-backend.test.ts`、`sdf/sdf-core-inline.test.ts` |
| 网格数据处理 | 迁包 | `test/mesh/**`（11 个：2 个 knurl、2 个 meshdata、`mesh-api`、`stl-loader`、5 个 threemf）、`primitives/mesh-primitives.test.ts`、`perf/mesh-*` |
| STL / 3MF 导入 | 迁包 + 改判据 | `stl-brep-path.{occt,brepkit}.test.ts`、`smlib-stl-import.test.ts`、`case2-load-stl-cylinder-assembly.test.ts`（改走 `cad_mesh.load` + `cad.fromMesh`） |
| 引擎间 parity | 保留 | `multi-engine-op-parity`、`measurement-parity`、`spline-primitive-l1-parity`、`sketch/engine-parity` |
| 外壳/选择器一致性 | 保留 | `tests/faijs/shell/**`（4 个） |

新增测试（每个都是一条不变量，缺一不可）：

| 文件 | 断言 |
|---|---|
| `test/shape/invariant-handle-required.test.ts` | 不存在任何路径能产出无句柄 `Shape`（TS 类型测试 + 运行时反射 `slots` 为空时报错） |
| `test/mesh-namespace/assembled.test.ts` | 注入 `meshNamespace` 后 `cad_mesh.load` 可用；不注入时报错文案匹配 |
| `test/mesh-namespace/boundary.test.ts` | `cad.union(meshShape)` 编译期报错；`cad_mesh.fromBrep` 与 `cad.fromMesh` 往返只承诺容差 |
| `test/mesh-namespace/identity-rejected.test.ts` | `keep` / `faceRef` / PMI 对 MeshShape 报 `E_KEEP_ON_MESH` / `E_NO_IDENTITY_ON_MESH` |
| `test/mesh-namespace/from-mesh-diagnostics.test.ts` | 开口壳样例返回 Err，`attempts` 非空、`channel` 与 `toleranceUsed` 有值 |
| `test/mesh-namespace/no-engine.test.ts` | 不注入任何 brep kernel 的 runtime 里，`load → union → exportStl` 全通；`cad.fromMesh` 报 `E_FROM_MESH_NO_ENGINE` |
| `test/mesh-namespace/unit-required.test.ts` | `cad_mesh.load('x.stl')` 不传 `unit`、`cad_mesh.sdf` 不传 `unit` 均报 `E_MESH_UNIT_REQUIRED`，不产出 `MeshShape`（D7） |
| `test/mesh-namespace/load-single-shape.test.ts` | 多对象 3MF 的 `load` 返回单个 `MeshShape`、子件在 `children`（D15）；`translate` 后顶点位移且 `transform` 为 `undefined`，`bbox` 不随 `transform` 变化（D16） |
| `test/mesh-namespace/from-brep-tessellate.test.ts` | `fromBrep` 不传密度时结果与 `Shape` 的显示三角逐元素相等；传密度时经 `ctx.tessellate` 且原 `Shape` 的显示三角未被改写（D13） |
| `test/mesh-namespace/symbol-table.test.ts` | `@faicad/faijs-mesh/symbol-table` 的键集等于网格命名空间导出的 op 名集合；`cad_mesh.uniion` 在 `check` 期被拦截（D17） |

---

## 9. 实施阶段任务卡

每阶段一个提交；前置阶段验收通过才进入下一阶段。提交信息用英文 conventional commits；文档与代码同一次提交。

**推送纪律**：P1 完成后主干暂时没有网格能力（`sdf` / `knurl` / STL / 3MF 要到 P2 才在新包里回来），所以 P1 与 P2 须连续完成、验收通过后一并推送，不在两者之间推送主干。

### P0 类型归位（无行为变化）

- 动作：`src/mesh/types.ts` → `src/shape/types.ts`；`display-geometry.ts` 与 `boolean/deriveNormals.ts` → `src/display/`；全仓 import 改写；`package.json` 删 `./mesh/types`、加 `./shape/types`。
- 验收：`npm run typecheck`；`npm run test -w @faicad/faijs`；`npm run doc-sync`。
- 回滚：纯路径改动，可整提交 revert。

### P1 cad 面单实现化

- 动作：
  1. 删 14 份 mesh 实现与 `sdf`/`knurl` 的 cad 入口（`api/primitives.ts`、`boolean.ts`、`transform.ts`、`place.ts`、`screw.ts`、`sdf.ts`、`knurl.ts`）。
  2. `defineOp` 去 `mesh` 槽；删 `define-op.ts:237 wrapMeshOne`。
  3. 删 `backend-dispatch.ts` / `api/reconcile.ts` / `mesh/reconcile.ts` / `api/use-mesh-chain.ts` / `chainPref` / `ExecutionMode` / `meshSolidRegistry` / `pendingMesh*` / `part-brep-lost`。
  4. 删三槽读写：`attachMeshSolid` `attachMeshFace` `fromMeshSolid` `fromMeshFace` `hasMeshSolid` `hasMeshFace` `meshSolidOf` `meshFaceOf`。
  5. `solid()`/`curve()` 四条外部出口改掉（§4.3.1）。
  6. `createRuntime` 删 `mode` 位，改 148 + 6 处调用点；`cli.ts` 删 `--mode`；删 `ExecutionMode` 类型及其在 `index.ts`、`ports.ts`、`runtime-state.ts` 的导出。
  7. **删 §8 的"作废"类测试**（不删则 P1 不可能转绿）；"迁包"类测试留到 P2。
- 验收：
  - `Grep` 断言零命中：`E_SHAPE_SLOT_EXCLUSIVE`、`E_MESH_SOLID_MIXED`、`E_MESH_SOLID_UNSUPPORTED`、`E_MESH_UNSUPPORTED`、`part-brep-lost`、`chainPref`、`useMeshChain`、`dispatchPath`。
  - `Grep` 断言零命中（`E_BREP_UNSUPPORTED` 的两条路径文案）：`input is not BREP`、`has no BREP implementation`。**注意 `E_BREP_UNSUPPORTED` 本身要保留**——引擎身份校验仍在用。
  - 新增 `invariant-handle-required` 测试通过。
  - 全部 BREP 测试绿；`npm run typecheck`；`npm run lint`。
- 回滚：本阶段是最大的一刀，单独成提交，revert 即回滚。

### P2 建 `packages/mesh` 与第二绑定

- 动作：
  1. 新包骨架（`package.json` / `tsconfig` / exports / vitest alias / workspaces 顺序 / lockstep / api-coverage baseline）。
  2. 迁入：网格内核、`sdf/`、`knurl/`、threemf/stl 导入、CSG、`csg`/`sdf` 端口、`fromBrep`。
  3. `createRuntime` 增 `ports.meshNamespace`；保留名集合化；`builtinNsNames` 注入；`cli.ts` 校验按 binding 查键集；runtime 调用网格 op 时传入 `ctx.tessellate`（D13，复用 `retessellateOne` 的密度换算，只返回不写回）。
  4. core 新增纯函数 `weldIndexedMesh`（`src/shape/`，公开子路径 `./shape/weld`），`cad_mesh.weld` 引用它（D14）。
  5. `gen-symbol-table.ts` 导出生成函数；`faijs-mesh` 构建时生成 `@faicad/faijs-mesh/symbol-table`；`check` 能解析到该子路径时并入静态校验（D17）。
  6. `MeshShape` 运行时规则落地（§6.7）。
  7. 把 §8 的"迁包"类测试搬到新包并跑通。
  8. 根 `src/index.ts` 删 `export * from './mesh'` / `'./boolean'` / `'./sdf'` 三块（`deriveNormals` 已随 `src/display/` 迁走并单独导出）。
- 验收：`assembled` / `identity-rejected` / `no-engine` / `unit-required` / `load-single-shape` / `symbol-table` 六个测试；`npm run build -w @faicad/faijs-mesh`；`node scripts/check-workspaces-order.mjs`；`node scripts/check-lockstep.mjs`。
- 回滚：删新包 + 回退 core 装配改动（两处独立提交）。

### P3 两条边界

- 动作：
  1. L1（`brep/engine/primitives.ts`）增 `importIndexedMesh` / `unify`（或封装成"网格重建"能力面），三引擎实现：brepkit 已有、OCCT 复用 `meshReconstruct`、smlib 走 `importStl` 桥。顶点焊接不在内核里做，由入口的 `weldIndexedMesh` 先完成（D14）；内核私有 `weld` 不再被 `fromMesh` 调用，三引擎的失败判定表需按新管线重新标定（§11）。
  2. `cad.fromMesh` 合并两条通道，返回 `Result<Shape, FromMeshError>`。
  3. `cad_mesh.fromBrep` 接 `retessellate` 同口径的参数：不传读显示三角，传了走 `ctx.tessellate`（D13）。
  4. 删 `load` 的格式路由与两条 mesh→brep 通道；`cad.load` 只收 STEP/BREP；删 `registerDetectedUnit`。
- 验收：`from-mesh-diagnostics` / `from-brep-tessellate` 测试；同一 STL 经 `fromMesh` 后 `isValid === true`；`fromBrep → fromMesh` 往返只断言体积误差在容差内。
- 回滚：`fromMesh` 与 L1 扩展同一次提交；导入侧改动独立提交。

### P4 清理与文档同步

- 动作：删 `manifold-3d` 依赖、20 个网格子路径、`--mode` 残留、demo 网格路径、fixture；重生成 api-coverage baseline。作废测试已于 P1 删除、迁包测试已于 P2 迁走，本阶段不再动测试。
- 文档同步（缺一不可）：

| 文件 | 改什么 |
|---|---|
| `AGENTS.md` | 架构段：三链路执行 → 双命名空间；`cad` 唯一保留绑定 → 两个内置绑定；删"mesh 链冻结"的表述，改为"网格面独立" |
| `docs/api-contract.md` + `.zh.md` + `.i18n.yaml` | 三条不变量、两条跨界 op 的签名与失败语义、往返不闭合、`MeshShape` 契约 |
| `docs/ops-api-inventory.md` + `.zh.md` | 拆成两本：cad 面一本、`cad_mesh` 一本（18 个 op） |
| `docs/language-design.md` + `.zh.md` | 命名空间模型：内置绑定集合、`builtinNsNames`、`cad_mesh` 静态识别 |
| `docs/library-dev-guide.md` + `.zh.md` | SDK 两个构造函数（参数顺序统一为 `(inputs, params)`、`ctx.tessellate` 只供 `fromBrep`）；`compatOp` 语义归一；mesh 库如何声明 |
| `docs/sketch-contract.md` | 检查是否有 "mesh 模式" 表述需删 |
| `docs/op-index.md` | 索引分两节 |

- 验收：`npm run doc-sync`（10 项门禁）；`pwsh -NoProfile scripts/ci.ps1`（**只在前面单测已绿之后跑一次**，禁止用 CI 找 bug）。

---

## 10. 验收总表

| 维度 | 判据 | 验证方式 |
|---|---|---|
| 类型 | `Shape` 与 `MeshShape` 无公共父类型；跨类型传参是编译错误 | `invariant-handle-required`、`boundary` |
| 分派 | 源码不存在 `dispatchPath` / `BrepPath` / `chainPref` / `'mesh'` 模式分支 | `Grep` 断言 |
| 错误码 | 4 个链/槽错误码（`E_SHAPE_SLOT_EXCLUSIVE`、`E_MESH_SOLID_MIXED`、`E_MESH_SOLID_UNSUPPORTED`、`E_MESH_UNSUPPORTED`）+ `part-brep-lost` / `chainPref` 零出现；`E_BREP_UNSUPPORTED` 仅剩引擎身份类用法 | `Grep` 断言 |
| 能力 | 无 BREP 引擎的 runtime 里网格面可 `load → union → export` | `no-engine` |
| 互操作 | `fromMesh` 返回 Result 且诊断字段齐全；`fromBrep` 不因几何原因失败；往返只承诺容差 | `from-mesh-diagnostics`、`from-brep-tessellate` |
| 单位 | 构造 op 缺单位报 `E_MESH_UNIT_REQUIRED`，源码中不存在 `'mm'` 缺省赋值 | `unit-required`、`Grep` 断言 |
| 网格面返回形态 | `cad_mesh.load` 只返回 `MeshShape`；变换 op 不写 `transform` | `load-single-shape` |
| 静态校验 | 网格包自带符号表，`cad_mesh` 的函数名拼写在 `check` 期被拦 | `symbol-table` |
| 迁移完整 | `knurl` / `sdf` / 3MF / STL 只存在于 `cad_mesh`，`cad` 面零引用 | `Grep` 断言 |
| 体积 | core 净减约 8–9k 行；`manifold-3d` 不在 core 依赖 | `git diff --stat`、`package.json` |
| 工程 | workspaces 顺序、lockstep、ghost-deps、api-coverage 全绿 | 对应脚本 |
| 文档 | `doc-sync` 10 项通过；`api-contract` 载明三条不变量与往返不闭合 | `npm run doc-sync` |

---

## 11. 仍未定（只一条，不阻塞 P0–P2）

| # | 问题 | 影响 | 谁定 |
|---|---|---|---|
| 1 | `fromMesh` 三引擎的失败语义统一口径 | brepkit 走 `importIndexedMesh`/`unify`；OCCT 走愈合管线（会"修好"）；smlib 走 `importStl` 桥。顶点焊接移到入口（D14）后三者的"失败"判定需按新管线重新标定，定一张判定表 | 阶段 P3 开工前 |

原第 2 条（`MeshShape.children` 是否必要）已由 D15 定为保留，不再是未定项。

---

## 12. 风险

| 风险 | 触发 | 应对 |
|---|---|---|
| `fromMesh` 变成新的隐式黑洞 | 愈合管线内部静默多档重试 | `attempts[]` 必须回传每档结果；`heal: false` 时原样失败 |
| 三端壳误以为要改 | 以为 `Shape` 去掉三角 | 明确：三角载荷不动，三端零改动 |
| `cad_mesh` 与 `cad` 版本漂移 | 两包独立发版 | `check-lockstep.mjs` 覆盖新包 |
| 网格面被当"预览"复活 | 有人用 `fromBrep` 做轻量预览 | 契约写明：预览走宿主幽灵渲染，不建网格实体 |
| 存量脚本静默失效 | 用了 `--mode mesh` / `useMeshChain` / `cad.load('x.stl')` | 无兼容要求，但 release note 明示；错误文案指向 `cad_mesh.load` + `cad.fromMesh` |
| 滚花后再想精加工 | 先 `cad_mesh.knurl` 再 `cad.fillet` | 契约写明"滚花后产物不再是 `Shape`"：先精加工再滚花 |
| `cad_mesh` 名字拼错误只在 run 期暴露 | 宿主既未注入 `meshNamespace`、又装不上 `@faicad/faijs-mesh`（D17 的两层校验都落空） | 写进契约作为残余代价；正常装配下由网格包自带的符号表在 `check` 期拦住 |
| 顶点焊接移出入口后 `fromMesh` 结果漂移 | 内核私有 `weld` 与 `weldIndexedMesh` 的合并判定不同（D14） | P3 用同一批 STL fixture 对比改造前后的 `weldedVertices` / 体积，差异写入 §11 的判定表 |

---

## 13. 为什么不是"子命名空间"（备选方案记录）

备选是 `cad.mesh.box(...)`。放弃理由：`metadata-extractor.ts:2610` 的命名空间裸调用分支要求 `callee.object.type === 'Identifier'`，三层调用作为**裸调用语句**会落到 `:2640` 的"非裸名 receiver"分支，被当副作用语句、不产 `StatementSummary`。要让三层成立，改的是同一批语言层文件，收益却更小（嵌套对象同样需要内置名字集合）。