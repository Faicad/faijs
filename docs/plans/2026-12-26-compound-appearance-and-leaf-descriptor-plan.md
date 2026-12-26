# Compound 外观方法与多零件句柄 Leaf 外观描述方案

> 日期：2026-12-26
> 状态：实施中（F1–F5、F7–F8 已落地并通过 CI；F6 npm 发布与 `app_faicad` 下游升级待执行）
> 影响仓库：`faijs`（实现与发布）、`app_faicad`（升级版本、消费 leaf 外观、四端复验）

---

## 0. 原始需求（用户原话）

1. > 解释：计划中仅剩「P6 移动端切换与 legacy 清理」，以及上游 faijs compound.setAppearance 对多 leaf 的支持缺口。

2. > 好的，那么完成这些后续的任务

3. > 如果你要更改faijs，你需要先写一份开发计划文档。说明需求是什么，要新增/修改的功能，以及实施和测试方案

4. > 那么这种多实体的step文件加载后，OCCT内部是如何处理的呢？为什么需要faijs自己搞一个壳CompoundShape，为何不用TopoDS_Compound？

5. > faijs 目前有两条 OCCT 导入通道？ 为什么有两个？是否合理

6. > 方案里写明，要重构cad.load， 对step格式 应该转发到 cad.import_step({ assembly: true })

7. > 然后handle 模式 importModel，应该如何处理？

---

## 1. 需求与问题定义

多零件 STEP 在句柄模式下由 `cad.load({ file })` 返回一个 `CompoundShape` 根变量（例如 `let part0 = cad.load({ file })`），其 `children` 是每个 leaf 的 `Shape`。当前 `compound()` 构造器只挂载了 selector 方法（供 compound 场景有限使用）与 `attachMetaMethods`，没有挂载 `attachAppearanceMethods`；`CompoundShape` 类型也没有声明外观方法或 `appearance` 字段。

因此脚本对多零件导入根执行 `part0.setAppearance(...)`、`setColor(...)`、`setOpacity(...)`、`setMaterial(...)` 时抛出 `E_TYPE_MISMATCH: "setAppearance" is not a function`。即使只在根上写入 `appearance` 字段，`retessellateHandles` 的 `leaves[]` 也只带 `color: [r,g,b] | null`，没有完整外观（透明度、粗糙度、金属度），宿主描述符无法把根级/叶级外观变化反映到渲染。

需求分三层：

1. **脚面 API 一致性**：compound 根必须与普通 `Shape` 一样支持外观方法，调用方式与单实体一致，返回 `this` 可链式调用，并进入现有 method trace / 撤销重做脚本。
2. **多 leaf 传播语义**：在 compound 根设置外观时，外观应合并传播到所有后代 leaf，且不能覆盖每个 leaf 从 STEP 读入的既有颜色（当本次 `spec` 未显式给出 color 时）。嵌套 compound 递归处理。
3. **句柄描述符数据完整**：`retessellateHandles` 返回的每个 leaf 必须带完整 `appearance`，使下游 `app_faicad` 四端的 `RenderMeshDescriptor.appearance` 能拿到颜色、透明度、粗糙度、金属度，而不只是颜色。

---

## 2. 范围与非目标

### 2.1 本次新增 / 修改的功能（faijs）

| 编号 | 位置 | 变更 |
|---|---|---|
| F1 | `packages/core/src/shape.ts` | `CompoundShape` 类型增加 `appearance?: PbrAppearance` 并声明 `ShapeAppearanceMethods`；`compound()` 构造时挂载外观方法（与 `attachMetaMethods` 同一挂载点），保留现有 `kind`、`children`、`meta` 与 selector 挂载 |
| F2 | `packages/core/src/api/appearance.ts` | `attachAppearanceMethods` 增加 compound 感知的传播实现：`setAppearance` / `setColor` / `setMaterial` / `setOpacity` 合并写入根 `appearance` 并递归合并写入所有后代 leaf 的 `appearance`；`getAppearance` 读取根 `appearance`；`setFaceColor` / `setFaceMaterial` 在 compound 上按无面结构抛既有 `E_FACE_UNAVAILABLE`，不试图把平坦面编号映射到叶子 |
| F3 | `packages/core/src/api/appearance.ts` | 传播实现必须复用既有 `mergeAppearance`、`normalizeColor`、通道校验与 `traceMethodEnter` / `traceMethodSettle` 包装，保持与普通 `Shape` 同口径的字段合并、颜色 alpha→opacity 规则和 method trace 事件；不新增脚本 op 或命名空间符号 |
| F4 | `packages/core/src/cad-runtime/runtime.ts` | `RetessellatedHandleLeaf` 增加 `appearance?: PbrAppearance | null`；`retessellateCompoundLeaves` 在缓存命中、新三角化、`no-solid` 三条分支都从 child 的 `appearance` 构造完整外观（缺省为 `null`）；既有 `color` 字段保留并由 `appearance.color` 派生，避免破坏现有消费者 |
| F5 | 测试与类型测试 | 补齐 compound 外观、嵌套传播、颜色保留、面级报错、trace/脚本回放、多 leaf `retessellateHandles`（含缓存命中与 `no-solid`）、`CompoundShape` 公共类型测试；不新增公开脚本 op |
| F6 | 发布与下游 | 通过 `npm run set-version -- <新版本>` 与发布流程发布新版本；`app_faicad` 升级 `@faicad/faijs-all`，重打 `faijs-runtime.js` / `native-core.js`，`handleDescriptorsOf`（`faijs-kernel` 与 `script-host`）消费 `leaf.appearance` 生成 `RenderMeshDescriptor.appearance`，四端多 leaf 夹具复验 |
| F7 | `packages/core/src/extra/ops/load.ts`、`packages/core/src/api/import-step.ts`、`packages/core/src/brep/brep-ops.ts` | 重构 `cad.load`：**非 handle 模式**下的 STEP（`.step`/`.stp`/`.stpz`）转发到 `cad.import_step({ assembly: true })` 的同一实现（抽共享 STEP 装配模型导入核心；`importStepAssembly` 与 `loadBrepAssembly` + `finishLoad` 两份并行建壳逻辑收敛为一份；XCAF 解析缓存随共享核心走；成员 `meta.name`/`appearance.color`/roleTable 统一由共享核心写出） |
| F8 | `packages/core/src/extra/ops/load.ts` | **handle 模式**（注入 `HostPorts.kernelHandles`）保持静态分支优先：STEP 继续走 `assets.resolveModelSource(file)` → `kernelHandles.importModel`，不转发 `import_step`；`ModelImportResult` 与共享 STEP 装配导入核心收敛到同一 `parts + assembly + unit` 契约和同一建壳/登记代码；叶子 `name`/`color` 统一落到 `child.meta.name` / `child.appearance.color`（与 F4 的 leaf 外观口径一致） |

### 2.2 明确不做

- 不把 `Shape` 原有 `positions` / `indices` 必填字段改成可选；不在本方案删 `Shape.positions`。
- 不为 compound 新增“按叶子下标设置外观”的脚本新 API；本方案只让根级方法可用并按规则传播。
- 不在 `RenderMeshDescriptor` 新增字段或改变其 `appearance` 形状；沿用既有 `{ color, opacity, roughness?, metalness? } | null`。
- 不修改 `cad.load` 的参数或返回结构，不改 `ModelImportResult` 的 `color` 字段。
- 不处理拓扑点/边拾取（仍按要求暂缓）；不处理 P6 legacy 清理之外的无关渲染改造。
- 不把 `cad.import_step` 改造成 handle 模式的 transport（仍是 `cad.import_step({ assembly: true })` 非 handle/JS 内核宿主入口；handle 宿主模型导入入口是 `cad.load` → `kernelHandles.importModel`）；不改 `ModelImportResult` / `ModelPartInfo` / `AssetSource` 契约字段。
- 不改变 `cad.load` 的参数面（`file` 仍是资产名）与资产解析端口（非 handle 用 `assets.resolveByKey`；handle 用 `assets.resolveModelSource`）；不把 `cad.load` 的 STEP 转发改成走 `assets.resolveFile`。
- 不转发 `fmt === 'brep'`（CASCADE BREP）导入路径；stl/3mf 仍按现状提示改走 `cad_mesh.load`。

---

## 3. 关键语义与实现方案

### 3.1 compound 外观语义

- **根与叶字段**：`CompoundShape.appearance` 保存最近一次在根上合并后的外观（即使没有任何子叶也能读写）；每个后代 leaf 的 `appearance` 是 `mergeAppearance(leaf.appearance, spec)` 的结果。这样 STEP 读入时挂在每个 child 上的独立颜色会保留，根设置只覆盖显式给出的字段。
- **方法规则**：
  - `setAppearance(spec)`：清理 `undefined` 字段后合并到根与所有后代 leaf；跳过 `undefined` 字段的规则与普通 Shape 一致。
  - `setColor(color)`：按既有 `normalizeColor` 归一颜色；不带 alpha 的输入不清除既有 opacity；带 alpha 的输入写入 `opacity`；根与后代 leaf 合并同样字段。
  - `setMaterial(spec)`：按既有 `MaterialSpec` 规则合并到根与后代 leaf（不引入 color/opacity）。
  - `setOpacity(opacity)`：校验 0..1 后合并到根与后代 leaf 的 `opacity`。
  - `getAppearance()`：返回根 `appearance`（与普通 Shape 相同，不做语义改写）。
  - `setFaceColor` / `setFaceMaterial`：在 compound 上走 `mergeFaceAppearance` 的空白面结构分支，抛既有 `FaijsError('E_FACE_UNAVAILABLE')`；不得把面编号误施加到叶子。
- **遍历规则**：递归遍历 `children`；遇到带 `children` 数组的嵌套 compound 先合并其自身 `appearance` 再继续下行到其 leaf；使用 `Set<object>` 防止共享子对象/重复引用被重复处理（或保证重复合并幂等）。不处理函数字段，不依赖运行时构造器内部表，允许结构形态的 `CompoundShape`。
- **挂载与序列化**：`compound()` 在原对象上原地挂载方法，与 `attachMetaMethods`、selector 挂载顺序一致；方法不进入 JSON，`appearance` 和 `children[].appearance` 是纯数据字段，可随 ctx/worker 快照传递。沿用 method trace：脚本 `part0.setColor('#e74c3c')` 仍生成并记录 `method` 事件，撤销/重做重放同一行语句。`group()` / `assembly()` / `load` 多零件 / `replaceCompoundMember()` 都经 `compound()` 获得同一能力，不另写第二套挂载。

### 3.2 `retessellateHandles` leaf 外观

- `RetessellatedHandleLeaf.color` 保持现有行为（有合法 `color[3]` 时返回三元组，否则 `null`）。
- 新增 `appearance?: PbrAppearance | null`：从 child 的 `appearance` 深拷贝出纯数据对象；仅在有可序列化外观字段时返回非空对象，否则 `null`。至少完整保留 `color`、`opacity`、`roughness`、`metalness`（其余 `PbrAppearance` 字段原样保留，避免丢数据）。
- 三条分支必须一致：缓存命中（`skipped:'same-density'`）、新三角化成功、`no-solid` 失败分支都写入从 child 当前 `appearance` 计算出的 `appearance`；`no-solid` 分支仍返回 `appearance`，由宿主决定是否显示。
- 缓存键仍按既有 `(meshId, generation)` 和 deflection 判断；child `appearance` 变化不应触发重新三角化，只需在下一次 `retessellateHandles` 返回新外观（这与构建后脚本重放/描述符重建顺序一致，需由测试固定）。
- 单实体/非 compound 结果不新增字段；既有依赖 `leaves[].color` 的下游在升级前不需改，升级后切换到读取 `appearance` 并保留 `color` 兼容。

### 3.3 `cad.load` 的 STEP 转发与 handle 模式 `importModel`

**静态分派原则**：按宿主能力静态选择，无运行时回退；handle 分支判定排在 STEP 转发之前。

**3.3.1 非 handle 模式：STEP 转发到 `cad.import_step({ assembly: true })` 的同一实现**

- `cad.load` 对 STEP（`.step`/`.stp`/`.stpz`）不再走自己的 `loadBrepAssembly` + `finishLoad` 建壳与 `loadCache`，转发到 `cad.import_step({ assembly: true })` 的同一实现。
- 为避免“字面调用命名空间 op”带来的双重包装与资产端口错配，在 core 内抽一个共享 **STEP 装配模型导入核心**（输入 STEP 字节/选项，输出 `{ shape: Shape | CompoundShape, parts, assembly, unit }`）；`cad.import_step({ assembly: true })` 与 `cad.load` 的 STEP 分支（非 handle）都调它，`importStepAssembly`（`import-step.ts`）与 `loadBrepAssembly` + `finishLoad`（`brep-ops.ts`/`load.ts`）的两份装配建壳逻辑收敛为一份。
- **资产字节来源保持各自入口不变**：`cad.import_step` 用 `assets.resolveFile(path)`（参数 `path`）；`cad.load` 的 `file` 是资产名（不含路径），继续用 `assets.resolveByKey(file)` 取字节后交给共享核心，不改成 `resolveFile`（浏览器宿主 `resolveFile` 抛错）。
- **XCAF 解析缓存随共享核心走**：现有 `load.ts` 的 `loadCache`（key = 引擎 id + 文件内容 SHA-256，注释见 `load.ts:341-356`）必须移入/保留在共享核心，两个入口共享命中；否则全量重放时同一文件会被 XCAF 重复解析，worker 环境累积资源导致 BOP 挂死（历史问题）。
- **`cad.load` 外层契约不变**：`registerImportModel`（由共享核心产出的 `parts`/`assembly`/`unit` 组成 `ImportModel`，写 `ExecutionResult.importModels` → 宿主批量建 part）、`registerDetectedUnit`、单件返回 `Shape` / 多件返回 `CompoundShape`、语句键 + part 键的 `runtimeLineage.recordOutput`。
- **成员 roleTable 保留**：现 `importStepAssembly` 成员 `fromBrep` 未带 roleTable，而 `cad.load` 原路径为每个成员建 `imported:<memberIdx>:<i>` 命名并合并登记；共享核心必须统一产出每成员 roleTable（`buildImportedRoles` 口径），避免转发后 `cad.load` 导入件失去命名/选择能力。
- **叶子身份/颜色统一落点**：共享核心对每个零件统一写 `child.meta.name`、`child.appearance.color`（合法 sRGB 三位组），compound 上写 `behavior.memberNames`/`memberColors` 与 `comp.meta.metadata['faijs:assembly'/'faijs:assemblyMembers']`；补齐现状缺口（`importStepAssembly` 不写 `child.appearance`、非 handle `finishLoad` 不写 `child.meta.name`/`appearance`），使 `cad.load` 与 `cad.import_step({ assembly: true })` 产物同口径，并保证 F4 `retessellateCompoundLeaves` 读到的 `child.meta.name` / `child.appearance` 在两条入口下都成立。
- **范围**：只转发 STEP；`fmt === 'brep'`（CASCADE BREP）维持现有 BREP 通道不变；stl/3mf 维持现状提示改走 `cad_mesh.load`。

**3.3.2 handle 模式：`importModel` 继续作为 STEP 模型导入的原生 transport**

handle 模式（注入了 `HostPorts.kernelHandles`，`load.ts:177-215`）**不转发 `import_step`**，继续走 `assets.resolveModelSource(file)` → `kernelHandles.importModel(source)`，理由：

1. **句柄域不同**：handle 模式几何句柄属于宿主原生内核（`KernelHandle.backend = 'occt-native'`）；`import_step` 的 TS XCAF 路径经 occt-wasm 单例解析（`importAssemblyFromStep` → `initOcctWasm`），两套 arena 的句柄 id 不互通，混用会把无效句柄送给宿主内核。
2. **资产入口不同**：handle 宿主通过 `resolveModelSource(key)` 给出原生可读的 `AssetSource`（`nativeFile` / `assetBytes`），不保证存在本地路径（`resolveFile` 在浏览器宿主抛错）。
3. **handle 通道既有能力**：零拷贝（不把字节搬进 JS）、后台 import job / 进度回调（`importModel(source, { signal, onProgress })`）依赖原生侧导入，转成 JS 字节解析会丢掉这些。

handle 模式 `importModel` 的处理口径：

- **分支顺序保持静态门禁**：`cad.load` 现有顺序不变——参数/后缀/unit 校验 → `if (kernelHandles)` handle 分支 → 非 handle 的 STEP 才转发共享核心。handle 分支不得回退 `resolveByKey` 或共享 XCAF 核心；现有静态门禁（`supportsModelSourceImport !== true`、缺 `resolveModelSource` 直接报错）与锁定测试原样保留。
- **契约统一**：`ModelImportResult`（`unit` / `contentHash` / `parts: ModelPartInfo[]` / `rootIndices` / `assembly`）与共享核心产出统一映射为同一份「模型导入结果」：`parts[{ name, color, solidHandle, ... }] + assembly + unit`；`cad.load` 的建壳/登记逻辑（现 `finishLoad`）只保留一份，由两种 transport 共用：
  - handle transport：`p.shape.id` 作 solid 句柄；`p.name` → `child.meta.name`；`p.color` → `child.appearance.color`；`result.assembly` / `result.unit` 原样透传；`localTransform` 只作描述性元数据（几何已 located，不得二次施加）。
  - wasm/共享核心 transport（3.3.1）：由共享核心产出的同形状 `parts/assembly/unit`，交同一 `finishLoad` 建壳/登记。
  - 统一后不再存在 `result.parts[i].color` 与 `child.appearance.color` 两处手写映射，也消除 handle 分支对 children 单独补 name/color 的二次循环（`load.ts:201-213`）。
- **`cad.import_step({ assembly: true })` 在 handle 宿主上的定位**：本次不改造为 handle transport（`importModel` 只有 `AssetSource` 入参、无 `roleTable` / `heal` / `diagnose` / `normalize` 对应能力，强塞会让 import_step 的语义在两种宿主分叉）；在契约/JSDoc 写明：handle 模式下 STEP/模型导入入口是 `cad.load`（`kernelHandles.importModel`），`import_step({ assembly: true })` 装配导入用于非 handle 的 JS/wasm 内核宿主。未来若需要在 handle 宿主使用 `import_step`，必须走同一 `importModel` transport 并单独立项。

### 3.4 下游 `app_faicad` 消费口径（发布后实施）

- `packages/native-core/src/host/faijs-kernel/index.js` 与 `packages/native-core/src/host/script-host/index.js` 的 `handleDescriptorsOf`：leaf 描述符优先读 `leaf.appearance`：
  - `color` 取 `leaf.appearance.color`（合法三元组）或回退 `leaf.color`；
  - `opacity` 取数值且 clamp 到 0..1，缺省 1；
  - `roughness` / `metalness` 为数值时透传，非数值不写；
  - 若只有 `opacity`/材质而没有颜色，按共享默认外观颜色补齐（与单实体 `DEFAULT_COLOR` 同源，不能静默丢透明度），具体常量位置在实施时按现有共享默认色真源确认。
- 重打 `faijs-runtime.js`、`native-core.js` 并同步四端资源；四端多 leaf 夹具复验根 `part0.setAppearance({ color, opacity })` 后描述符与渲染实际变化，且 undo/redo/导出不受影响。

---

## 4. 实施步骤

1. 在 faijs 仓库核对当前 `compound()`、`attachAppearanceMethods`、`retessellateCompoundLeaves` 与现有 appearance / kernel-mesh-handles 测试夹具，先写失败测试复现 `compound.setAppearance` 不存在与 leaf 只返回 color 的问题。
2. 修改 `packages/core/src/shape.ts` 的 `CompoundShape` 类型与 `compound()` 挂载。
3. 修改 `packages/core/src/api/appearance.ts` 的挂载实现，抽取可复用的“对目标及后代 leaf 合并外观”辅助函数，保持普通 Shape 路径行为逐字段等价。
4. 修改 `packages/core/src/cad-runtime/runtime.ts` 的 `RetessellatedHandleLeaf` 与 `retessellateCompoundLeaves`，确保缓存命中、新三角化与 `no-solid` 分支外观一致。
5. 补测试与 type-tests，运行定向单测与类型检查，记录结果。
6. 重构 `cad.load` 的 STEP 导入（§3.3）：在 core 内抽共享 STEP 装配模型导入核心（XCAF 解析 + 解析缓存 + 成员 `meta.name`/`appearance.color`/roleTable + `parts/assembly/unit`），`cad.import_step({ assembly: true })` 与 `cad.load` 的非 handle STEP 分支都调它，删除两份并行建壳逻辑；handle 分支保持 `kernelHandles.importModel` 静态优先，并统一 `finishLoad` 建壳/叶子字段落点（`ModelImportResult` 与共享核心产出同一 `parts + assembly + unit` 契约）。
7. 按 faijs 发布流程用 `npm run set-version -- <next-version>` 更新版本号（新增公开方法面，建议下次 additive minor；具体版本按发布时维护者口径），运行 `npm run check-lockstep`、构建与发布脚本；在具备 npm 凭证的真实终端发布，不在 sandbox 环境尝试发布或改 `.npmrc`。
8. 发布后在 `app_faicad` 升级 `@faicad/faijs-all` 版本，修改两个 host 的 `handleDescriptorsOf`，重打 `faijs-runtime.js` / `native-core.js`，跑共享层与四端句柄复验，提交并推送两个仓库。

---

## 5. 测试方案

### 5.1 faijs 单元与类型测试（实施阶段必须全部落为可重复测试）

- **compound 外观 API**：
  - `compound([a, b])`（以及 `cad.group({ members:[...] })` / `cad.assembly(...)`）实例有 `setAppearance` / `setColor` / `setMaterial` / `setOpacity` / `getAppearance`；链式返回值严格等于根对象。
  - `setAppearance({ opacity: 0.5 })`：根与所有子叶的 `appearance.opacity` 变为 0.5，两个子叶原有的 STEP 颜色保持不变；`setColor('#e74c3c')` 更新根与子叶颜色且不清除既有 opacity；带 alpha 的颜色覆盖 opacity；`setMaterial` 只改材质字段；`setOpacity` 校验范围。
  - 嵌套 compound：孙叶也获得合并后的外观；重复共享的 child 不会异常/不丢字段；`meta.name` 等既有字段不受影响。
  - 面级方法：compound 调 `setFaceColor`/`setFaceMaterial` 抛 `E_FACE_UNAVAILABLE`，且不改变根/子叶外观。
  - 序列化：`JSON.stringify(compound)` 不含方法、保留根与子叶 `appearance`；重新解析后的数据仍可继续挂载/读取。
- **trace 与脚本语义**：通过 `createRuntime` 执行含 `let part0 = ...; part0.setAppearance({ color: '#e74c3c', opacity: 0.5 })` 的脚本，断言执行成功、`opTrace` 记录 method 事件、`ctx.part0` 的子叶外观已更新，撤销/重做重放后结果仍一致。
- **句柄多 leaf leaf 外观**：在 `kernel-mesh-handles.test.ts` 的假 `kernelHandles` 端口用例中，先导入多 leaf compound 并 `setAppearance`，再调 `retessellateHandles`：新三角化分支每个 `leaves[i].appearance` 含根设置合并后的 `color`/`opacity`/`roughness`/`metalness`，`leaves[i].color` 与 `appearance.color` 一致；同一密度第二次调用走 `same-density` 缓存分支仍返回最新 `appearance`；构造缺少 `solid` 的 leaf 验证 `no-solid` 分支仍带外观且不崩溃。
- **回归**：既有单实体 appearance 测试、`group`/`assembly` 结构测试、`load` 多零件测试、`retessellateHandles` 单实体/多 leaf 测试全部保持通过。
- **公共类型测试**：在 `packages/core/test-d/` 增补 `CompoundShape` 可调用 `setAppearance` 等方法的正向类型断言，以及 `appearance` 字段类型；确认不破坏 `SolidShape`/`FaceShape`/`WireShape` 既有类型。
- **调用门禁**：按仓库规则跑 `npm run typecheck`、定向 `vitest`、相关 `lint`、`check-lockstep`、类型测试生成检查；先用定向测试全绿，再跑一次 `node scripts/ci.mjs --profile=pr-fast`（若失败只重跑失败项，不反复全量找错）。

### 5.2 `cad.load` STEP 转发与 handle `importModel` 测试

- **两入口同口径（非 handle）**：同一多零件 STEP 经 `cad.load({ file })` 与 `cad.import_step({ path, assembly: true })` 产物一致：children 数量与顺序、`child.meta.name`、`child.appearance.color`（sRGB 0..1 三元组）、`behavior.memberNames`/`memberColors`、compound `meta.metadata['faijs:assembly'/'faijs:assemblyMembers']` 结构；单件 STEP 两边都返回单 `Shape`。`cad.load` 额外产物 `importModels`（parts/assembly/unit）与单位登记保持正确；成员 roleTable（`imported:<memberIdx>:<i>`）存在且 `edgeRef`/命名解析可用。
- **缓存**：非 handle 路径同一文件连续两次 execute 只触发一次 XCAF 解析（共享核心解析缓存命中，等价原 `loadCache` 防 worker 挂死作用）。
- **handle 模式（`kernel-mesh-handles.test.ts`）**：现有 handle load 用例全绿；新增断言 handle 模式 `cad.load` 的 STEP 不调用 `resolveFile`、不进入共享 XCAF 核心、不调用 `resolveByKey`，只调用 `resolveModelSource` + `importModel`；`importModel` 返回的 name/color/assembly/unit 经同一 `finishLoad` 落到 children/compound/ImportModel，与 TS 路径同一夹具对照一致；缺 `resolveModelSource` / `supportsModelSourceImport=false` 仍静态报错不回退。
- **范围守卫**：`fmt === 'brep'` 既有测试不回归（不进入 STEP 转发）；stl/3mf 仍提示改走 `cad_mesh.load`。
- **调用门禁**：按仓库规则跑 `npm run typecheck`、定向 `vitest`、相关 `lint`、`check-lockstep`、类型测试生成检查；先用定向测试全绿，再跑一次 `node scripts/ci.mjs --profile=pr-fast`（若失败只重跑失败项，不反复全量找错）。

### 5.3 `app_faicad` 升级后的集成测试

- 单元：`faijs-kernel` 与 `script-host` 的 `handleDescriptorsOf` 测试覆盖 `leaf.appearance` 含 color+opacity+roughness+metalness、仅 opacity 时默认色补齐、旧 `leaf.color` 兼容分支。
- 共享层/端侧：`npm run build:faijs-runtime`、`npm run build:native-core` 同步四端产物；Windows/Android 模拟器/iOS 真机/鸿蒙真机各用 `cube5.step` 或 `mini_mold.stp` 验证 `part0.setAppearance({ color, opacity })` 后描述符/画布外观变化、undo/redo、三格式导出、清场不回归。

### 5.4 验收判据

- 多零件句柄导入根 `part0` 上 `setAppearance` / `setColor` / `setOpacity` / `setMaterial` 不再报 `E_TYPE_MISMATCH`，行为与单实体规则一致。
- 每 leaf 描述符携带完整外观字段，四端渲染可见变化；单实体与既有测试无回归。
- 非 handle 的 `cad.load` STEP 与 `cad.import_step({ assembly: true })` 共用同一实现且产物同口径（零件名/颜色/assembly/roleTable/缓存）；handle 模式保持 `kernelHandles.importModel` 静态通道且与共享核心输出契约一致。
- 公开类型测试与 lockstep/静态门禁通过；npm 发布在真实终端完成并验证新版本可被下游安装。