# STEP 装配导入移除测量摘要（显示必需数据边界）实施计划

- 日期：2026-12-28
- 状态：已落地（faijs 0.54.8 已发布；app_faicad 阶段 3 四端终验通过，2026-12-28）
- 范围：`faijs`（`cad.load` 导入组装与 `stepPlacements` 返回字段收缩、类型/测试/契约文档与版本发布）+ 下游 `app_faicad` 升级验收的对接边界；本计划只评审 faijs 侧改动，不改代码、不发布

## 0. 用户原话

按时间顺序逐字记录：

1. 「为什么需要这些呢？而是其中 getVolume 和 getCenterOfMass」
2. 「为什么装配需要这些数据，没有道理的呀！」
3. 「这是错误的设计呀。给我彻底分析清楚。到底step加载过程中，哪些是显示必须的，哪些不是。不准要求这些非必须数据。必须更改faijs的设计。给我写一份开发计划文档。把fiajs和四端全部改正。」
4. 「@docs/plans/2026-12-28-step-load-display-critical-path-design.md 阅读这份文档，设计和实施计划是否合理，请修复错漏」
5. 「阅读这份文档docs/plans/2026-12-28-step-load-display-critical-path-design.md，然后开始实施」（下游 `app_faicad` 仓阶段 3 的前置评审项）

## 1. 目标与边界

核心目标：`cad.load` 与 `cad.import_step({ assembly: true })` 导入热路径只生产显示与场景结构必需数据（精确 BREP `solid` 句柄、显示网格/handle 描述、名称、颜色、`path`/`location` 放置元数据、装配树、单位），不预计算体积、质心、成员摘要包围盒与面数；需要这些数值的调用方在导入完成后对明确选出的子 Shape 显式调用既有测量算子。

保留同步的行为：非实体叶子修剪 `scanStepAssembly` 的 `getSubShapes(rawHandle, 'solid')`（结构筛选，不是面数测量）、`xcafMetadata()`、`attachLeafIdentity()`、`finishModelImport()`（含 R5 拓扑重构后的 `setUntrackedJournal()` journal-only 导入）、`registerLoadedModel()` 与 `'solid'` 主控 solid 缓存语义都不动。基线中 R5 拓扑重构已移除原 `buildMemberRoles`/`roleTable`/`runtimeLineage.recordOutput` 载体，本计划在 rebase 后按现行 journal-only 结构保留。

非装配单实体 `cad.import_step({ path })` 同步收口（同一「STEP 加载只算显示必需」口径）：`inspectTolerances` / `inspectShapeHealth` / `inspectTopologyCounts` 只在显式 `diagnose: true` 或请求 `heal` 时执行；未请求诊断/heal 的普通导入不跑容差、形状健康与全拓扑计数扫描。`diagnose` 产出的 `faijs:stepHealth`、`heal` 产出的 `faijs:stepHeal` 行为不变；`stepPlacements` 读路径与 `setUntrackedJournal()` 保留（放置/拓扑记录必需）。

坐标口径：内核 `solid` 句柄、`faceDetails`/`edgeDetails` 与显式内核测量结果已经是世界坐标；`location` 是描述性 XCAF 标签 3×4 行主序 12 元数组，只作元数据展示，不得再乘到内核坐标或 `faceDetails` 上；`handleImportResultToData()` 的 `leafLocations` 优先、`part.localTransform` 兜底保持原样。

## 2. 真实调用链与修改落点

- **路径 A（handle 模式 `nativeFile` STEP）**：`packages/core/src/extra/ops/load.ts` 的 `fmt === 'step'` → `importModelViaHandlePort()` → `finishLoad(handleImportResultToData(kernel, imported, { mode }))`；`packages/core/src/api/internal/handle-import.ts` 在 `handleImportResultToData()` 中逐个 part 调用 `...measureMember(kernel, solid)`。C++ `runImportModelJob` 与 `occt-native-host` 的 `NativeModelPartInfo` 只有结构字段，不改原生代码、不重编内核库。
- **路径 B（共享 XCAF 字节路径）**：`load.ts` 调 `importStepAssemblyModel()`（`packages/core/src/api/internal/step-model-import.ts`）；`scanStepAssembly()` 构造 `CachedPart.assemblyMember` 时调用 `...measureMember(kernel, handle)`；扫描结果按内容 SHA-256 缓存主控 solid，命中与未命中都走这份结构 `assemblyMember`。
- **共用 `handleImportResultToData()` 的旁路**：`cad.load` 的 BREP handle 分支与 `cad.import_brep` 的 handle 分支（`packages/core/src/api/import-brep.ts`）同步覆盖测试。
- **路径 C（非装配单实体 `cad.import_step({ path })`）**：`packages/core/src/api/import-step.ts` 的 `importStepImpl()` 在 `diagnose`/`heal` 均未请求时仍无条件调用 `inspectTolerances()`、`inspectShapeHealth()` 与 `inspectTopologyCounts()`（4 次 `subShapeHashes` 扫描）；`topo` 仅在 `diagnose: true` 时被写入 `faijs:stepHealth`，`beforeTol`/`beforeHealth` 仅在 `diagnose` 或 `healReq !== undefined` 时被消费。改为惰性求值：`needsDiagnostics = diagnose || healReq !== undefined` 决定是否跑容差/健康检查，`topo` 仅在 `diagnose` 时计算。（R5 拓扑重构后该路径已改为 `setUntrackedJournal`，普通导入本就不再有 face 哈希扫描。）
- **为什么删完 `measureMember` 后仍有网格阶段**：handle 模式下 `measureMember` 在 `port.importModel` resolve 后同步跑；显示网格由运行时 `retessellateHandles` / `retessellateCompoundLeaves` 逐个 `await port.meshShapeHandle(...)` 物化，进度包装由 `script-host` / `faijs-kernel` 的 `wrapHandlePortProgress` / `wrapRuntimeProgress` 负责，本计划不改该状态机；若下游真机实测暴露进度状态机问题，另在共享源修正，不改进包副本。

## 3. 目标契约（字段级最小改动）

### 3.1 `packages/core/src/api/internal/step-model-import.ts`

```ts
export interface StepAssemblyMemberInfo {
  name: string
  color: [number, number, number] | null
  location?: number[]
  path: string
}
```

- 删除 `MemberMeasure` 类型、`measureMember()` 函数与 `scanStepAssembly()` 中的 `...measureMember(kernel, handle)`。
- `handle-import.ts`：移除 `measureMember` import 和 `assemblyMember` 字面量里的 `...measureMember(kernel, solid)`，其余 `{ name, color, ...(location ? { location } : {}), path }` 不变。
- `ModelImportPart`（保留 `index/name/color/solid/mesh/assemblyMember?`）、`ModelImportData`、`ModelImportResult`（`parts` 仍为 `{index,name,color}[]`）、`CachedPart` 其他字段不变。
- 元数据键只收窄内容、不改键名：叶子 `meta.metadata['faijs:assemblyMember']` 仍为 `{ index, path, color?, location? }`；根/叶的 `'faijs:assembly'` 与 `'faijs:assemblyMembers'` 键名保留，不删除 `faijs:assemblyMembers`。

### 3.2 `packages/core/src/api/step-placements.ts`

```ts
export interface StepPlacement {
  name: string
  path?: string
  location: number[] | null
}
```

- `stepPlacements(shape: Shape): StepPlacement[]` 保持普通只读查询（`cad` 命名空间与非消费查询名单不变，`CONTRACT_VERSION` 保持 `3` 不变，不改 `symbol-table.generated.ts` 或 `api.d.ts`）。
- 映射只输出 `name`（字符串，默认 `''`）、`path`（存在且为字符串时写入）、`location`（12 元素数组转 `number[]`，否则 `null`）；删除 `bbox`/`centerOfMass`/`volume`/`faceCount` 四个展开分支与 `BrepBoundingBox`、`BrepVec3` 类型 import；外部旧 JSON 含四键时输出也明确不带它们。
- 空值契约不变：无元数据、非字符串、JSON 解析失败或非数组均返回 `[]`。
- JSDoc `@returns` 改为「每项 `{ name, path?, location: number[12] | null }`；`location` 为 3×4 行主序 `[r00,r01,r02,tx,r10,r11,r12,ty,r20,r21,r22,tz]`」，保留「不要重复乘 `location`」警告。

### 3.3 显式测量路径（不新增 API）

- 调用方需要体积、质心、包围盒、面数时，在导入完成后对明确子 Shape（`CompoundShape.children[i]` 或 `cad.iterShapes` 选出的形状）显式调用既有接口：脚本侧 `cad.volume` / `cad.centerOfMass` / `cad.bounds3D` / `cad.faceCount` / `cad.inspectMassProps`；TS 库侧 `packages/core/src/api/measurement/index.ts` 的异步 `volume`/`centerOfMass`/`bounds3D`/`faceCount`，`src/api/brep-topology.ts` 的同步 `bounds3D` 与 `src/api/generated/measurement.ts` 的同步 `inspectMassProps`。
- 这些调用不得发生在 `cad.load`、`cad.import_step({assembly:true})` 或 `handleImportResultToData` 热路径里，也不写回导入元数据做隐式缓存。

### 3.4 版本策略

- `CONTRACT_VERSION` 保持 `3`。
- `StepAssemblyMemberInfo`、`stepPlacements` 返回字段、`faijs:assemblyMembers` 内容与 `measureMember` 深子路径被删除属于公开行为/类型收缩：按 0.x 语义升 minor（当前 `0.54.7`，目标示例 `0.55.0`；实施时先 `npm view @faicad/faijs version` 确认 registry 最新发布版本再定号）。
- 版本号只用 `npm run set-version -- <MAJOR.MINOR.PATCH>` 写入，严禁手改任何 `version`、根 `config.faijsVersion` 或 `@faicad/*` range；改完跑 `node scripts/check-lockstep.mjs`。

## 4. 实施步骤

### 4.1 源码修改清单

1. `packages/core/src/api/internal/step-model-import.ts`：收缩 `StepAssemblyMemberInfo`；删除 `MemberMeasure`、`measureMember()` 及 `scanStepAssembly()` 调用点；保留 `'solid'` 修剪、主控 solid `copy()`、`xcafMetadata` 与 `finishModelImport`（现行 journal-only：`setUntrackedJournal` + `attachLeafIdentity`）原逻辑；同步文件头注释不再宣称成员携带测量摘要。
2. `packages/core/src/api/internal/handle-import.ts`：删除 `measureMember` import 与调用，更新注释为结构元数据说明；`solidToShapeWithMode` 与 `buildAssemblyColumns` 不动。
3. `packages/core/src/api/step-placements.ts`：按 §3.2 收缩接口、映射与 JSDoc。
4. `packages/core/src/api/import-step.ts`：非装配路径把 `inspectTolerances`/`inspectShapeHealth` 收进 `diagnose || healReq !== undefined` 分支，`inspectTopologyCounts` 收进 `diagnose === true` 分支；`stepHealth`/`stepHeal` 元数据、`diagnose` 告警与 heal 逻辑保持不变。
5. 不修改原生内核/C ABI/宿主端口数据；不新增壳侧业务方法。

### 4.2 测试修改与新增

1. **`packages/core/test/api/step-placements.test.ts`**：第一例用精确 `toEqual` 断言 `[{ name, path, location }]`，输入旧 JSON 故意保留四个测量键以断言输出不含它们；保留缺失/非法 JSON/非数组返回 `[]`、无放置矩阵 `location` 为 `null`，补无 `path` 时不产生 `path` 键一例。
2. **`packages/core/test/step/step-compare-solids.test.ts`**：装配用例改名（不再宣称暴露 `bbox/volume/COM/faceCount`）并断言 `faijs:assemblyMembers` 含结构字段且逐个 `not.toHaveProperty` 四键；`stepPlacements(comp)` 只返回放置字段；几何数值改为对 `comp.children[i]` 显式调用测量算子（`measurement` 异步 `await`，`bounds3D` 同步）验证体积/面数/质心/包围盒仍正确；同文件 roundtrip 用例在 `members` 处补四键不存在断言。
3. **既有测试同步**：`load-import-step-shared.test.ts` 补 `faijs:assemblyMembers` 与 `faijs:assemblyMember` 不含四键断言；`xcaf-assembly-path-parity.test.ts` 保留 location/color/path 比对并补无测量键断言（mock 不得再补假测量实现）；`op-fault-injection-matrix.test.ts` 与 `parity-engines/common-exclusions.ts` 按名字引用 `stepPlacements` 跑一遍。
4. **新增 `packages/core/test/api/step-load-display-critical-path.test.ts`**：
   - Handle 路径零测量断言：构造多零件 `PortImportResult` 与记录型 mock `BrepEngineApi`，调用 `handleImportResultToData` + `finishModelImport`，断言 `getVolume` / `getCenterOfMass` / `getSubShapes(h,'face')` 调用次数为 0，`linearMode: 'absolute'` 下 `getBoundingBox` 为 0；`mode: 'arrays'` 同样为 0；元数据与 `stepPlacements` 无四键且 `location`/`path`/`color`/`name` 与输入一致；子 Shape 的 BREP 句柄、`meta.name`/`appearance.color` 正确。
   - 静态源码守卫：`step-model-import.ts` 与 `handle-import.ts` 不含 `measureMember(`、`getVolume(`、`getCenterOfMass(`、`getSubShapes(..., 'face')` 调用，且 `getSubShapes(rawHandle, 'solid')` 修剪仍存在。
   - 缓存与旁路一致性：用真实 OCCT wasm 从两 box 构造小 STEP 装配，`importStepAssemblyModel` 跑两次（首次扫描 + 缓存命中），两次 `faijs:assemblyMembers` 与 `stepPlacements` 都只有结构字段、几何子件数量一致。
   - 非装配 `import_step` 零诊断断言：记录型 mock 内核上调用 `importStepImpl({ path })`（未传 `diagnose`/`heal`），断言 `inspectTolerances`/`inspectShapeHealth`/`inspectTopologyCounts` 所用的容差（`edgeTolerance`/`vertexTolerance` 等）与全拓扑哈希扫描不发生或调用被收紧；显式 `diagnose: true` 时仍写 `faijs:stepHealth` 且行为不变。
   - 测试卫生：不加 `.skip` / `.only`，不产生未 spy 的 stderr 输出。
5. **`packages/core/test-d/public-contracts.test-d.ts`**：从 `@faicad/faijs/api/step-placements` 导入 `stepPlacements` 与 `type StepPlacement`，正向断言元素形状，负向用 `// @ts-expect-error` 断言 `placement.volume`、`placement.bbox` 编译报错。

### 4.3 文档同步（与代码同一提交）

1. 改完 JSDoc 后运行 `npm run gen-ops-api-inventory`，同步 `docs/ops-api-inventory.md` 与 `docs/ops-api-inventory.zh.md`，禁止手改生成面。
2. `docs/api-contract.md` 与 `docs/api-contract.zh.md` 的 `stepPlacements` 返回字段说明从 `name / path / location / bbox / centerOfMass / volume / faceCount` 改为 `name / path / location`，保留 3×4 行主序与「内核/`faceDetails`/`edgeDetails` 已是世界坐标、不要再乘 `location`」说明。
3. 运行 `npx tsx scripts/verify-translation-pairing.ts --write` 更新 `docs/api-contract.i18n.yaml` 及本次触及的其他双语对 `.i18n.yaml`；`docs/faq.md` / `.zh.md` 仅提 `location`，无需改内容，若脚本重写其 i18n 记录一并核对。
4. 非 `docs/plans/` 文档不得引用 `docs/plans/`：契约文档只陈述新契约，不链接本计划。
5. **公开导出面快照**：删除 `measureMember`（`@faicad/faijs/api/internal/step-model-import` 的 deep subpath 导出）与收缩 `StepPlacement` 签名会改公开导出面，必须在同一提交跑 `node scripts/api-surface-snapshot.mjs --write` 更新 `scripts/api-surface-snapshot.json`，并在 PR 说明中声明 BREAKING CHANGE 影响（CI 的 `api-surface --check` 会拦截漂移）。

### 4.4 分层验证与发布

按顺序执行，上一层绿才进下一层，失败只重跑失败项：

1. 受影响单测：`npx vitest run packages/core/test/api/step-load-display-critical-path.test.ts packages/core/test/api/step-placements.test.ts packages/core/test/api/load-import-step-shared.test.ts packages/core/test/api/xcaf-assembly-path-parity.test.ts`；`npx vitest run packages/core/test/step/step-compare-solids.test.ts packages/core/test/api/op-fault-injection-matrix.test.ts`。
2. 类型/lint/生成物：`npm run typecheck`（含 `test-d`）、`npm run lint`、`npm run gen-ops-api-inventory` 后 `npm run doc-sync`、`node scripts/api-surface-snapshot.mjs --write` 后 `node scripts/api-surface-snapshot.mjs --check`、`npm run build`（`check-dist-sync` 不红）。
3. 版本与发布：确认目标版本后 `npm run set-version -- <新版本>`、`node scripts/check-lockstep.mjs`；跑受影响包级 smoke / `scripts/pack-smoke.mjs`；发布必须遵循 `.agents/skills/faijs-npm-publish/SKILL.md` 并取得用户当次授权，发布 `@faicad/faijs` 与 `@faicad/faijs-all`，发布后 `npm view @faicad/faijs-all@<新版本> version` 验证可解析；git 推送按本仓规则处理，未经授权不强推、不改写远端历史。
4. 下游 `app_faicad` 严禁本地 tgz/link，必须等 npm registry 可解析新版本后才升级 7 处 `@faicad/faijs-all` 依赖、重建 `faijs-runtime.js` 与 `native-core.js` 并做四端终验。

## 5. 评审门禁

本计划与下游 `app_faicad` 的 `docs/plans/2026-12-28-step-load-display-critical-path-design.md` 经用户评审通过后，才开始修改 faijs 代码；未经评审不创建发布 tag、不发布 npm、不改版本号。