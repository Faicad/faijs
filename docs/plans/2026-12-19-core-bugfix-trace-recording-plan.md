# faijs 核心缺陷修复与录制能力补强开发计划（faijs-fusion 前置）

日期：2026-12-19 ｜ 范围：`C:\my\Faicad\faijs`（`packages/core`）｜ 关联方案：`faijs-fusion/docs/2026-12-19-faijs-to-fusion-full-coverage-plan.md`（§2.3、§4.2）

状态：**已实现（D1–D4 已完成并提交：964b5f5a D1 / aa0cb0ea D2 / c958e2e9 D3 / 7094580b D4）**

## 0. 用户原话

> 然后faijs的缺陷，请单独在faijs项目里写一份开发计划文件。这个先开发

来源：由 `faijs-freecad/docs/analysis/2026-12-19-p1-stratified-baseline.md`（§8.6、§8.7、§11.8）的 FCStd→faijs parity 实证 + faijs-fusion 全语法覆盖方案整理出的 **faijs 核心侧**问题；与 `faijs-fusion` 侧的转换器改进分开，按用户 2026-12-19 分工「需要 faijs 改进的功能在 faijs 项目开发」。

---

## 1. 总览（全局清单先列全，逐项处理）

| 编号 | 缺陷 / 能力 | 实证来源 | 影响面 | 优先级 |
|---|---|---|---|---|
| **D1** | `import_brep` / `import_step` 导入多 solid BREP/STEP 时静默只取第一个 solid（`loadBrep` 降级 take-first，`multiSolidCount` 被调用方丢弃） | freecad P1 §8.6-A：Simple door 4→1、Raspberry Pi 4B 89→1、Hirth-joint 16→1、DFN-8 22→7 等；`brep-ops.ts:989-1006`、`import-brep.ts:57`、`import-step.ts:217` | 所有依赖冻结资产/STEP 导入的模型丢几何；faijs-fusion frozen 兜底同样受影响 | P0 |
| **D2** | `drill` 非 `+Z` 轴结果异常（实测约只切 1/4 体积；仅 `+Z` 正常） | freecad §11.4/§11.8：`drill(shape,{axis:[1,0,0],depth})` 实测与「沿轴圆柱布尔差」不一致；`compoundFns.ts:168-258` + `brepHelpers.ts` `rotationZTo/composeAffine` | 非 +Z 钻孔全部错误；转换器无法与 faijs 事实对齐（freecad 已将其标 gap） | P0 |
| **D3** | 无厚度平面形状（profile / 平移后的 profile 等）经三角网格口径的体积误算（如 bbox 0..10 的平面体报 333.33） | freecad §11.8 尾注；`measurement/measure-roster.ts:146-172` `kernel.getVolume(handle)` 对 face/非实体句柄返回非 0 伪体积 | `executeScript({measure})` / 转换器对拍期望值错 | P0 |
| **D4** | 只读 trace 录制能力不足：仅 `defineOp` 最外层事件，缺 receiver 方法事件（外观/`keep`/builder 方法）、查询返回值、builder 归属 | faijs-fusion 全语法方案 §4.2：builder 方法（`beginSketch().rect().constraint()`）、`setColor/setOpacity`、`bboxMin/volume` 查询赋值、`keep()` 目前录不到 | Fusion 宏只能覆盖 defineOp 子集；全语法转换缺事实 | P0 |
| **D5** | 复核项：`import_step` 与 `import_brep` 共用 `loadBrep` 的 take-first 语义；修复时不能破坏既有 `cad.load`/`import_step` 行为契约 | — | 回归风险 | 随 D1 |

范围外：FreeCAD 侧 `Part::Box` Length/Width 互换（`faijs-freecad/src/feature-translate.ts` 自身缺陷）、freecad 侧丢草图附着偏移（其 codegen bug）。

---

## 2. D1：`import_brep` / `import_step` 多 solid 静默截断

### 2.1 现状与证据

- `packages/core/src/brep/brep-ops.ts:948-1007` `loadBrep`：`solids = kernel.getSubShapes(top,'solid')`；`solids.length > 1` 时按「§5.4 单零件收敛」只取 `solids[0]`，把其余 solid `release` 掉，返回 `{ solid: first, shape, multiSolidCount }`。
- `packages/core/src/api/import-brep.ts:57`：`const { solid: solidHandle, shape } = loadBrep(...)` —— **`multiSolidCount` 直接丢弃**，无诊断。
- `packages/core/src/api/import-step.ts:217`：同样调用并丢弃。
- 实证：freecad P1 报告 §8.6-A、§8.6-E、§8.9（Hirth 16→1、Raspberry Pi 89→1 等），并指出 `.brp` 资产本身完整。

### 2.2 修复设计

1. `loadBrep` 增加选项 `multiSolid?: 'first' | 'all'`（默认 `'first'` 保持 `cad.load` 等旧调用方行为不变）；`'all'` 时不再释放其余 solid，而是返回：
   `{ solid: compoundHandle, solids: BrepHandle[], shape, multiSolidCount }`
   其中 `compoundHandle` 由内核把全部 solids 合成一个 compound（用 `kernel` 现有 compound/compose API；若无则补最小 `makeCompound` 适配，不引新概念）。单 solid / 非实体逻辑不变。
2. `import_brep`、`import_step` 传 `multiSolid: 'all'`：
   - `solidHandle` = compound handle，`fromBrep` 的 Shape 持完整多体；
   - roleTable 面角色按 `kernel.subShapeHashes(compoundHandle,'face',…)` 枚举（`imported:0..n-1`），天然覆盖全部 solid；
   - 若 `multiSolidCount > 1`，追加诊断条目 `W_IMPORT_MULTI_SOLID`（info，含 `solidCount`）进 `diagnosticEntries`（不写 stderr），文本说明「已导入 N 个 solid」。
3. 下游行为核查：布尔/变换/测量对 compound 的支持走现有 `getSubShapes(handle,'solid')` 路径；对本计划涉及的 op 跑回归（`union/subtract/intersect/translate/rotate/mirror/fillet 无`、`volume/bbox`、`exportStep/exportBrep`）。
4. 旧测试/契约同步：更新 `loadBrep` JSDoc、`docs/api-contract.md` 中多 solid 导入相关说明（若英文/中文配对需同 PR 更新），把「import_brep 单零件 take-first」改为「全量 compound；`cad.load` 保持 take-first + pending」。

### 2.3 测试（留档为可重复测试）

- 新增 `packages/core/test/import-multi-solid.test.ts`：
  - 构造两盒不相交的 STEP/BRP（通过 faijs 导出或手写 test fixture）→ `cad.import_brep` / `cad.import_step` 后 `volume` = 两盒之和、solid 数 = 2、faces = 12；
  - `subtract` 只切其中一个 solid 的结果仍保留另一个；
  - 诊断 `W_IMPORT_MULTI_SOLID` 出现且 `severity='info'`；
  - `loadBrep({})` 默认仍取第一个 solid（旧契约 GOTCHA 测试）。
- 回归：`vitest run` 相关 `test/brep/**`、`import-*`、`step/**`。

### 2.4 验收

多 solid `.brp`/`.step` 导入后体积 = 全部 solid 之和；无静默丢弃；旧单 solid 行为不变；零 stderr。

---

## 3. D2：`drill` 非 `+Z` 轴错误

### 3.1 现状与证据

- `packages/core/src/api/brep-operations/compoundFns.ts:54-67` `cylinderAt`：
  `base = kernel.makeCylinder(radius, height)` → `located(base, composeAffine(rotationZTo(dir), translationMatrix(pos)))` → `kernel.cut(s, tool)`。
- `brepHelpers.ts:117-139` `rotationZTo`：Rodrigues 把 +Z 转到 `axis`；**`axis ≈ -Z` 时 `crossLen = hypot(-ny,nx,0) = 0` → 除以 0 → NaN 矩阵**（已知疑点之二）。
- freecad §11.4/§11.8：`axis:[1,0,0]` 的 `drill` 结果与「位于 `at` 沿轴延伸 `depth` 的圆柱布尔差」不一致（体积异常、甚至几乎不切），只有 `+Z` 正确。方向旋转可能来自矩阵方言（`composeAffine` 行主序 vs `kernel.located` 期望）或 `rotationZTo` 公式/退化的符号问题。
- `drillBrep` 其余部分（depth/through 投影、upTo trim）都直接依赖 `cylinderAt`，故先定位 `cylinderAt` 产出的圆柱实际轴与范围。

### 3.2 诊断步骤（写成测试，不做一次性脚本）

1. 新测试 `test/drill-axis.test.ts`：
   - 对 axes：`[0,0,1]`、`[1,0,0]`、`[-1,0,0]`、`[0,1,0]`、`[0,-1,0]`、`[0,0,-1]`、`[1,1,0]` 归一化，`box(20,20,20)` + `drill({at:[10,10,10] or 相应轴上的面心, radius:3, depth:10/through})`；
   - 期望体积：对同一 `box` 用「`cad.cylinder(r,h,{pnt,direction})`（若可用）或独立解析圆柱 ∩ box 体积」计算，判断 `volume(after) ≈ volume(before) - expectedIntersection`；
   - 附加 `mirror`/`translate` 后 drill 的交叉验证。
2. 若失败，打印 `cylinderAt` 结果 bbox 定位：是旋转方向反了（矩阵转置）、还是 `-Z` NaN、还是 `located` 未生效。
3. 修复（按实测结论二选一/都做）：
   - `rotationZTo`：处理 `axis ≈ -Z`（绕 X 轴转 180°，即 `[1,0,0,0, 0,-1,0,0, 0,0,-1,0]`），并去掉 `crossLen` 除零路径；`Math.abs(nz-1)<1e-9` 的 `+Z` 快捷分支保留。
   - 若矩阵方言错位：修正 `cylinderAt` 传入 `located` 的矩阵（与 `rotate`/`mirror` 已实测正确的写法保持一致，参考 `api/rotate.ts` 或 `compound-geom` 的矩阵构造）；同一函数被 `dir` 所有分支共用，修一处全好。
4. GOTCHA 注释 + 测试留档（AGENTS「与预期不一致的 API 用法必须留档为测试」）。

### 3.3 回归

- `test/brep/**drill*`、`test/extra/ops/fai-drill-*.test.ts`、`test/**compound*`；`npm run build -w @faicad/faijs` 后通知 faijs-fusion 重跑 drill fixture。

### 3.4 验收

六轴 + 斜轴 drill（depth/through/upTo）体积/bbox 与解析期望一致；`-Z` 不再 NaN；既有 +Z 用例不变。

---

## 4. D3：无厚度平面形状体积误算

### 4.1 现状与证据

- freecad P1 §11.8：「faijs 对无厚度平面形状三角网格体积误算（如 translate 后的 profile bbox 0..10 体积 333.33）」→ 其转换器只能特判「任意轴厚度 <1e-9 时 expected volume 置 0」。
- 位置：`measurement/measure-roster.ts:146-172` `measureBrep` 对非实体句柄直接 `kernel.getVolume(entry.solid)`；`api/generated/measurement.ts` 的 `volume/measureVolumeProps` 也直接读 `getVolume`。OCCT 对 face/shell 等非封闭实体可能返回非零伪值（网格积分口径）。

### 4.2 修复设计

1. 在测量层（`measure-roster.ts` 的 `measureBrep`，以及 `api/generated/measurement.ts`/`api/measurement` 对 `volume/volumeCenterOfMass/inspectMassProps` 的 volume 口径）先判定实体性：
   - 统计 `kernel.getSubShapes(handle,'solid')`：0 个 solid（纯 face/wire/shell/平面体）→ `volume = 0`（不隐藏 bbox/area；`solid=false` 已有），并保证不抛错；
   - 有 ≥1 个 solid 时按 solid 求和（compound 多 solid 也正确，与 D1 配套）。
2. 契约明确：非实体（无 solid）`volume = 0`，`surfaceArea` 仍有效；在相关 JSDoc / `docs/api-contract.md` 写明（英文 + 中文配对 + i18n 若改）。
3. 避免用「bbox 厚度 < eps」这种几何猜测作判据——静态用 solid 子形数判定（符合「静态判定、不猜」。

### 4.3 测试

- 新增 `test/measurement-plane-volume.test.ts`：
  - `profile`（XY 矩形）→ `volume === 0`、bbox 非零；
  - `translate(profile)` → `volume === 0`、bbox 平移正确；
  - `wire`/`sketchOnPlane`/`faceFromWire` 同样 0；
  - `box`/`cylinder`/`union` → 正常体积（非零）；
  - multi-solid compound volume = 各 solid 之和（与 D1 联动）。
- 回归：`test/measurement/**`、`test/**measure*`、`test/brep/measure*`。

### 4.4 验收

平面形状 measurement volume 恒为 0；实体体积不变；faijs-fusion/freecad 可删除特判。

---

## 5. D4：只读 trace 录制能力补强

### 5.1 现状（`packages/core/src/op-trace.ts`）

已录：`defineOp` 外层调用的 `{seq, op, callee?, line?, stmtId?, outputs?, args, out?, error?}`，几何对象 → `{$h, kind}`；嵌套调用不录；无 session 零开销。
缺：
- `beginSketch('XY').rect(10,20).constraint(...)` 的 builder 方法（只有终端触发的 `createSketch`/`extrude` 事件，无 rect/polygon/圆/约束事件）；
- 外观方法 `shape.setColor(...)`/`setOpacity`/`setAppearance`/`setMaterial`（`api/appearance.ts:329 attachAppearanceMethods`）；
- `keep()`（`runtime-state.ts:999`）与消费/可见性；
- 查询返回值（`bboxMin/volume/faceNormal/...` 等普通函数不在 `defineOp` 内，无事件、无返回值）；
- builder 句柄归属（接收者 ref）。

### 5.2 设计

在 `op-trace.ts` 增加通用「方法/观测」事件通道（仍只读、只对最外层、无 session 零开销）：

```ts
export interface OpTraceEvent {
  seq: number
  kind?: 'op' | 'method' | 'query' | 'keep'   // 缺省 'op'（兼容旧事件）
  op: string          // op 名 / 方法名 / 查询名
  receiver?: OpTraceRef  // method/keep 的接收者（Shape/builder 句柄）
  callee?: string; line?: number; stmtId?: string; outputs?: string[]
  args: unknown[]; out?: unknown; value?: unknown; error?: string
}
```

1. **`traceMethod(receiver, method, args, result?)`** 工具函数（内部走同 session/depth/serialize）：
   - 在 `attachAppearanceMethods`（`api/appearance.ts`）里给每个外观方法包装：调用前后 `traceMethod`；
   - 在 sketch builder 的方法派发层（`sketch/builder.ts` 的 proxy/handler 或各方法入口）调用 `traceMethod(builder, methodName, args, returnedBuilderOrSelf)`，使 `rect/roundedRect/circle/ellipse/polygon/slot/trapezoid/line/polyline/arc/spline/constraint/moveTo/lineTo/arcTo/close/build` 全部可见，且带 `receiver: { $h, kind:'builder' }`；
   - 链式返回同一 builder 时 `out` 同为该 builder 引用；`build()` 输出 Shape 引用；
   - 不改变方法返回值和异常语义。
2. **`traceQuery(op, args, result)`**：对查询类普通函数加薄包装（集中在 `api/measurement`、`api/generated/measurement.ts` 与查询型 api 模块的导出处，或统一在 `createApiNamespace()` 给 `measured/level` 表登记的查询函数包一层）：记录 `{kind:'query', op, args, value}`。先覆盖转换器需要的：`bboxMin/bboxMax/bboxCenter/bounds3D/volume/area/length/centerOfMass/volumeCenterOfMass/linearCenterOfMass/faceNormal/faceCount/edgeCount/vertexCount/isSolid/shapeType/sections/faceDetails/edgeDetails/shapeInfo`。返回原值不变。
3. **`keep()`**：在 `runtime-state.ts` 的 `keep()` 内 `traceKeep(args)` 记录 `{kind:'keep', args}`（或在执行器层），不影响既有 keep 语义。
4. **消费图**：不加新运行时机制——`op`/`method` 事件 args 里的 `{$h}` 引用离线即可推出「谁被谁消费」；`keep` 与 `terminals` 决定可见性。
5. 兼容性：旧事件无 `kind` 字段读作 `'op'`；`faijs-fusion/src/ir.mjs` 现有 `normalizeTrace` 不受影响（新增事件被识别或跳过由下游处理）。

### 5.3 测试（`test/op-trace.test.ts` 增用例 + 新 `test/op-trace-methods.test.ts`）

- builder 链 `beginSketch('XY').rect(10,20).circle(3,{at:[5,10]}).build()` → method 事件含 rect/circle/build，带同一 builder receiver 引用与参数；
- 外观 `let s = cad.box(...); s.setColor('#ff0000')` → `kind:'method', receiver:{$h: s}, op:'setColor', args:['#ff0000']`；
- `keep(s)` → `kind:'keep'`；
- 查询 `let h = cad.bboxMax(s)` → `kind:'query', op:'bboxMax', value:[...]`，且 `value` 与脚本后续实参一致；
- 旧 4 个测试原样通过（事件序列不变）；无 trace 时零开销/零 console；JSON 可序列化。

### 5.4 验收

上述事件全部录到、JSON 可序列化、无 session 无额外输出；`vitest` 相关测试全绿；`npm run build -w @faicad/faijs` 成功，faijs-fusion 可消费（事件结构写入其 README/IR 读入适配由 fusion 侧后续任务处理）。

---

## 6. 开发顺序与交付

1. **D1 → D2 → D3**（核心几何正确性，先写失败测试再修；每项独立提交，英文 conventional commit）；
2. **D4**（trace 补强，独立提交）；
3. 每步按 AGENTS「开发完成后的测试步骤」：先跑自己写的测试 → 相关受影响测试 → 全过后才考虑 CI；不跑 CI 找 bug；`npm run build -w @faicad/faijs` 重建 dist 供 faijs-fusion 消费；
4. 文档随代码同 PR/commit（apis/contracts 若有改）；版本号不动（改版本走 `set-version.mjs`）。

## 7. 风险与注意

| 风险 | 对策 |
|---|---|
| D1 改动 compound 语义影响下游布尔/修饰/测量 | 默认 `'first'` 保持旧调用；只 import_brep/import_step 走 `'all'`；全量相关回归 + 新多 solid 测试 |
| `kernel.makeCompound` 不存在/签名不同 | 先查 `brep/engine/primitives.ts` 现有 API；最小适配，不引新引擎概念 |
| D2 根因可能是矩阵方言而非 `rotationZTo` | 测试打印 `cylinderAt` bbox 定位后再改；修完把错误用法写成 GOTCHA 测试 |
| D3 影响现有 measurement 快照/测试期望 | 只对无 solid 形状把 volume 判 0；全量 measurement 测试回归 |
| D4 包装方法/查询可能改变返回值/性能（step 会记录深度） | 仅当 session 存在才做额外工作；返回原值/原 this；旧测试断言事件序列 |