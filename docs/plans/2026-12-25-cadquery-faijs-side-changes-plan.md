# CadQuery 阻塞项 faijs 侧 API 变更与实施计划

日期：2026-12-25
状态：已落地（F1–F11 代码与测试已提交；F12/F13 按方案零改动移出 CQ；F14/F15 探针归因见 docs/analysis）
上游总计划：[2026-12-25-cadquery-op-delegation-and-faijs-gaps-plan.md](./2026-12-25-cadquery-op-delegation-and-faijs-gaps-plan.md)
契约依据：[api-contract.md](../api-contract.md)、[design-principles.md](../design-principles.md)、仓库根 `AGENTS.md`

---

## 0. 原始需求（用户原话）

1. > CadQuery 对 faijs 的 API 需求，我的想法是委托给 faijs 的对应 API，不满足的地方就给 faijs 提 issue，我让他们改，或者提 PR。但之前给我的很多说法有问题，他们把一些不能算是 BREP 的问题，也放到 faijs 里了。

2. > 大多数还是可以委托给 faijs 的。就是参数接口写法不太一致，官方名称可能不一致，或者局部功能缺失。像那种现在缺 API 的，先把问题补上。还有像参数名字不一样，这个很容易，把 CQ 的 API 在内部转换一下就行。

3. > 注意当前仓库只要求 faijs API 满足要求，并不要求封装后 API 的形状和 CQ 一模一样，只要脚本侧可以写出等价模型就行。

4. > 按 CAD 语义的 common denominator 处理。

5. > @C:\my\Faicad\faijs\docs\plans\2026-12-25-cadquery-faijs-side-changes-plan.md 阅读这份文档，看它对faijs的api设计和变更是否合理，是否有更好的设计。最好能符合常见cad软件api使用惯例，方便ai理解和写代码。

6. > cad.wedge不做，能用现有api组合出来的功能，直接在CQ相关库里实现，不增加faijs过多的冗余的api。明显是cadquery风格的api，其它CAD没有的，不要在faijs里新增。
   > 请根据你前面的分析，和我的总体原则，更新这份文档。

---

## 1. 结论摘要

本方案负责把 CadQuery 移植中**确属通用 BREP / 通用 CAD 能力缺口**的项目，通过 **faijs 现有公开 op（`cad.*`）的合理参数扩展或必要的新原语**补齐，使 CadQuery 移植侧把参数名、选择器、pending wires、工作平面坐标换算、名称映射、方法别名等适配留在 CQ 库内部完成。

### 1.1 归属铁律（本方案最高准则）

1. **faijs `cad` 只收通用 CAD / BREP 能力**：与常见 CAD 软件（SolidWorks、FreeCAD、OpenSCAD 的 BREP 语义、build123d、OCCT 原生能力）共通的实体/面/线/边操作。命名、参数形态按 `cad` 自身惯例（camelCase、位置参数简洁、尾部单一 `options` 对象、`Shape`/`Wire`/`Face`/`Selection`/`FaceRef` 等领域类型），方便人和 AI 直接写出等价模型，不追求与 CQ 方法签名逐字一致。
2. **能用现有 faijs API 组合出来的功能，直接在 CQ 相关库里实现，不增加 faijs 冗余 API**：
   - 楔形台（`wedge` 台体）由 CQ 库内用两个矩形 Wire + ruled `loft` 组合（CQ 库现有实现已做过 parity），faijs **不新增** `wedgeFrustum` / `wedgeBlock` / `makeWedge`。
   - 多面展开后调 `faceOn` 由 CQ 适配层入口预展开完成，faijs 不为此改 `wire-on.ts`。
   - CQ `clean` 的多步组合由 CQ 库内调用现有 `cad.fixShape` / `cad.simplify` / `cad.unifySameDomain` / `cad.heal` 组合，faijs **不新增** `cad.clean`。
   - 非对称倒角若只需明确参考面，不在本方案额外加 `faces`、`inner` 等 CQ 组合便利参数。
3. **明显是 CadQuery 风格的 API、参数别名或重复命名，一律不进 `cad` 脚本面**：
   - 不在 `cad` 新增 `exportBin` / `importBin`（`exportBin`/`importBin` 作为 `faijs-cadquery` TS 层内部辅助函数，内部调用 `cad.exportBrep` / `cad.import_brep`）。
   - 不给 `twistExtrude` 加 `{ outer, holes }` 私有包装对象或第 7 个位置参数 `holes`；带孔截面统一走通用 `Face`（外环 + 内环）入参。
   - 不给 `shell` 的 `joinType` 再发明 `'arc'|'tangent'|'intersection'` 之外的 `kind` 参数别名（保持单一参数名 `joinType`，只开放 OCCT 三维偏置实际支持的 `'arc' | 'intersection'`）。
   - 不把 CQ 方法名写进 `cad` JSDoc 示例（如 `cap()`、`planarCap`、`exportBin` 等）；JSDoc 只写唯一标准签名与标准几何示例。
4. **脚本面改动收敛结果**：本方案最终只为 `cad` **新增 1 个脚本符号——`cad.fillSurface`**（通用 N 边自由曲面填充）；其余 F 项全部是**现有 `cad` op 的参数扩展或内部行为修正**，不新增别名 op。

### 1.2 F1–F15 总表

| 编号 | 主题 | 优先级 / 波次 | faijs 侧处理结论 | CQ 库侧配套 |
|---|---|---|---|---|
| F1 | `twistExtrude` 负角度 + 内孔 | P0 / Wave 1 | 改现有 `twistExtrude`：`wire` 参数同时接受闭合 `Wire` 与带孔 `Face`；支持负角度左手螺旋；不新增位置参数 | pending wires 在 CQ 侧组装成带孔 `Face` 后调用 |
| F2 | `shell` / `offset` `joinType` 与 `shell` `outward` | P0 / Wave 1 | 改现有 `shell`、`offset`；`shell` 加 `joinType?: 'arc'\|'intersection'`、`outward?: boolean`；**保留 `openFaces: []` 合法** | CQ `kind` 在适配层映射为 `joinType`；`kind` 不传入 faijs |
| F3 | `fillSurface` 新原语 | P0 / Wave 1 | **唯一新增脚本符号** `cad.fillSurface`，完整透传 `FillSurfaceOptions` 参数面 | CQ `makeNSidedSurface` / `cap` 参数映射在 CQ 侧完成 |
| F4 | `fillet` / `chamfer` 接受显式边 `Shape` | P1 / Wave 2 | 扩展现有 `edges` 输入接受边 `Shape`/`Shape[]`；校验边属于输入体；沿用现有 `Selection` 支持 | CQ `resolveFaceEdgeSelection` 的句柄结果在 CQ 侧转为子形状 `Shape` 或 selector |
| F5 | `wireFromEdges` 串链 + `heal` 容差 | P1 / Wave 2 | 扩展 `wireFromEdges` 加 `order`/`bridge`；`heal`/`healSolid`/`autoHeal` 暴露 `tolerance`；**不做 `removeDegenerateEdges`** | 退化边清理由 CQ 用现有 `cad.fixShape` 组合 |
| F6 | BREP 文本/二进制导入导出 | P1 / Wave 2 | **零新增脚本符号**：扩展现有 `exportBrep(solid, { binary?: boolean })` 与 `import_brep({ text }\|{ data })`，均保持 `defineOp` 与 node 门禁 | CQ 的 `exportBin`/`importBin` 在 CQ 库内做薄包装 |
| F7 | `extrude` `both+upTo`（限 `'next'/'last'`） | P2 / Wave 3 | 扩展现有 `extrude` 支持 `both:true` 配 `upTo:'next'|'last'`（正反向独立求目标面）；`both+显式Face` 显式拒绝；**`draftPrism.paramDims` 不改**，另做 taper 组合探针 | `draftPrism` 缺 `LocOpe_DPrism` 维持阻塞；taper 组合探针成立后再评估 |
| F8 | `sweepRaw` Pappus 守卫放行 | P1 / Wave 2 | 修正守卫跳过条件：辅助脊柱/支撑面模式跳过，`law !== 'none'` 才跳过（不误伤 `law:'none'`） | 参数透传维持 CQ 现有映射 |
| F9 | `unifySameDomain` `kinds: 'all'` | P2 / Wave 2 | 现有 `unifySameDomain` 的 `kinds` 接受 `'all'` 并跳过非白名单计数比对；默认 `['plane']` 不变；**不新增 `clean` op** | `cleanShapes` 直接调现有 `cad.simplify` 或组合 `unifySameDomain` |
| F10 | `sewAndSolidify` 实体定向/有效性修复 | P2 / Wave 3 | 最小复现确认后，在现有 `sewAndSolidify` 内做条件性定向/有效性修复并管好句柄释放，不无脑全量 `fixShape` | 多层壳/多实体拼装规则留在 CQ 侧 |
| F11 | `evolution` 字段补齐 | P2 / Wave 3 | 补齐 `imprint`/`edges.generated` 等通用历史映射；先探针，不拿降级映射冒充 `exact` | 只消费权威映射，不在 CQ 侧自造拓扑演化 |
| F12 | `wedgeFrustum` 台体楔块 | **不做（移出 faijs）** | **faijs 零改动**，不新增任何 wedge 类 op | CQ 库内用两个矩形 Wire + `loft(..., { ruled: true })` 组合（沿用已验证的 CQ 本地实现） |
| F13 | `faceOn` 多面/compound 入参 | **不做（移出 faijs）** | **faijs 零改动**，不修改 `wire-on.ts` | CQ `faceOn` 入口维持/补上 face 预展开循环，逐个调现有 `cad.faceOn` |
| F14 | `PointInPlane` 约束异常 | P3 / Wave 4 | 先做最小复现归因；只有确认是 faijs 求解器/几何计算 bug 才修 faijs | CQ 工作平面点面构造若有问题在 CQ 侧修正；不新增脚本 API |
| F15 | loft 带孔 / `cutThruAll` 探针 | P3 / Wave 4 | 只做最小复现探针归因；若证实 faijs 现有 op 内部 bug 再单独立项修 bug；**不新增 cutThruAll 别名 op** | `cutThruAll` 组合逻辑留在 CQ 侧 |

### 1.3 已落地与阻塞边界

Wave 0 已落地项不在本方案重复改动（但各波次回归测试必须覆盖它们，防止新改动破坏）：

- `faceOn` 支持数组输入（已由 F13 改为 CQ 侧预展开组合承接，见 4.13）。
- `extrude` 的 `upTo` 支持 `'next'`、`'last'` 及选择器（F7 只扩 `both` 组合）。
- `draft` 的 `neutralPlane` 已透传。
- `cut` 的 `backwardUpTo` / `through` 等单方向布尔扩展、`shell` 基础 `openFaces` 非空数组路径已具备。

继续阻塞、不在本方案承诺交付的项：

- `LocOpe_DPrism` / `draftPrism` 精确棱柱拔模（先跑 F7 的纯 faijs `extrude + draft` 组合探针，再决定是否维持阻塞）。
- `loft` 非直纹带孔自动配对、`ShapeFix_Wire` 的 BREP 面上下文绑边（若 faijs 侧缺通用能力另立精确提案，不在本方案模糊扩 op）。
- `BRepOffsetAPI_ThruSections` 非 ruled 截面配对精确规则。
- `GeomAPI_ProjectPointOnSurf` 精确 UV p-curve 投影（`faceOn` 仍只做已有 UV 映射，不冒充精确 p-curve）。
- 局部 `thicken` 的 `joinType` 透传（独立 P2 提案，不并入 F2）。

---

## 2. 现状盘点与归属核对（已对照源码核实）

### 2.1 确属 faijs 侧通用能力缺口（本方案实施）

| 缺口 | 当前代码事实 | 改动文件（faijs） | 波及面 |
|---|---|---|---|
| `twistExtrude` 不支持负角度和内孔 | `packages/core/src/api/brep-operations/sweepFns.ts:497-575`：`angle < 0` 抛 `TWIST_NEGATIVE_ANGLE_UNSUPPORTED`；只取单个 `wire` 句柄。L1 `makeHelixWire` 已支持第 6 参 `leftHanded`（`occt-kernel/occt-primitives.ts:663-666`） | `sweepFns.ts`、`api/surface/arg-spec.ts`、JSDoc/生成物 | `twistExtrude` 位置参数与 `arg-spec` 同步，**不改 `params`/`geometryArgs`** |
| `shell` 固定 Arc join、不能 outward | `api/shell.ts`：`brep(solid, params)` 调 `shellWithRoleTable`/`closedShellWithRoleTable` 与 L1 `offset`；`brep/face-evolution.ts:392-413` 的 `shellWithHashEvolution` 调 `shellWithHistory` 未传 join code | `shell.ts`、`face-evolution.ts`、`api/offset.ts` 或 L1 offset 包装、`brep/engine/primitives.ts` | `BrepEngineApi` 签名变化需跑 `gen:engine-namespaces`，并给 brepkit 参数级静态门禁 |
| `fillSurface` 未进 `cad` 脚本面 | 现只有 `nonPlanarFace`（`api/surface-face/index.ts:118-131`），走内核 `makeNonPlanarFace` 而非通用 `BRepOffsetAPI_MakeFilling`；`occt-wasm` 已有 `fillSurface(boundaries, options)` | 新增 `api/fill-surface.ts`、挂 `api/api-namespace.ts`、arg-spec/符号表/清单生成 | 唯一新增 `cad` 脚本符号 |
| `fillet`/`chamfer` 不直接收边 `Shape` | `fillet.ts:126` / `chamfer.ts:59-93` 的参数断言支持 selector 字符串、`EdgeTopoRef`（或 `number` ordinal）、以及 `Selection`（`fillet.ts:86`、`chamfer.ts:64` 已有 `isSelection` 分支）；裸边 `Shape`（带 brep 句柄）未通过断言 | `api/fillet.ts`、`api/chamfer.ts`（手写 `defineOp`，同步参数类型/JSDoc） | 只扩 `edges` 元素类型，不加新参数键 |
| `wireFromEdges` 乱序输入失败、`heal` 系列容差硬编码 | `wire-from-edges.ts:43-72` 仅按输入顺序交 `makeWireFromEdges`；`WireFromEdgesOptions` 已有 `closed`、`closure: 'error'\|'snap'\|'none'`、`tolerance`（默认 `1e-5`）；`healingFns.ts` 的 `HEAL_PARAMS`/`HEAL_SOLID_PARAMS` 只有 1 个参数，`healFaceBrep`/`healWireBrep` 硬编码 `1e-6`（`healingFns.ts:69,82`） | `wire-from-edges.ts`、`healingFns.ts`、`arg-spec.ts`（`heal`/`healSolid`/`autoHeal` 条目） | 修改 arg-spec `params` 后重生成 `generated/topology.ts` |
| BREP 文本/二进制导出与导入 | `export-brep.ts` 的 `exportBrep` **本身已是 `defineOp`**（`export-brep.ts:62`），`brep` 返回 `string`，带 `hostGate('exportBrep', ['node'])`；`import-brep.ts` 的 `import_brep` 也是 `defineOp`，只接受 `{ asset }` | `api/export-brep.ts`、`api/import-brep.ts`、`api-namespace.ts`（已挂，无需新挂） | 零新增脚本符号；JSDoc 与测试同步 |
| `extrude` `both` 与 `upTo` 互斥 | `api/extrude.ts:205` `assertExtrudeOptions` 对 `both` 与 `upTo`/`backwardLength`/`through` 组合报错；`up-to.ts:250-285` 支持 `'next'|'last'|number` | `api/extrude.ts`、`api/up-to.ts`（如需双向解析辅助） | 保持 `both` 与 `backwardUpTo`/`backwardLength`/`through` 互斥 |
| `sweepRaw` Pappus 体积守卫误伤特殊扫掠 | `api/sweep-advanced.ts:161` `guard` 当前只对 `law !== 'none'` 跳过，辅助脊柱（`auxiliary`/`auxSpine`）和 `support` 曲面支撑模式截面非刚性运动仍套 `面积×弧长` 公式导致误报 | `api/sweep-advanced.ts` | 不新增参数，仅修正守卫条件 |
| `unifySameDomain` 白名单过窄 | `api/feature-repair.ts:202-205` `allowed` 固定 6 项，`212-221` 对不在 `kinds` 中的类型做面数变化拒绝；底层 `kernel.unifySameDomain`（`occt-wasm/dist/index.js:2033`）本身不区分类型统一全做 | `api/feature-repair.ts` | 支持 `kinds: 'all'`，跳过类型计数守卫 |

### 2.2 不应进入 faijs 的项（由 CQ 库内组合或消化）

| 原需求项 | 不进 faijs 的理由 | CQ 库内落地方案 |
|---|---|---|
| `wedgeFrustum` / `makeWedge`（F12） | 5.28.0 `occt-wasm` 没有 `makeWedge`；且两个矩形 Wire 的 ruled `loft` 在 faijs 现有 `cad.loft` 已可实现。属于可用现有 API 组合的普通几何，CQ `wedge` 已有本地 loft 实现 | `faijs-cadquery` 保留/收敛本地 `loft` 组合，不调用任何新 `cad` wedge op |
| `cad.clean` / `unifySameDomain` 别名 | CQ `clean` 语义是 `fixShape`/`simplify`/容差修复的组合策略，名字与步骤组合是 CQ Workplane 惯例，其它 CAD 脚本面并不统一叫 `clean` | CQ `cleanShapes` 在 TS 侧组合 `cad.fixShape`、`cad.simplify` 或 `cad.unifySameDomain(s, { kinds: 'all' })` |
| `removeDegenerateEdges`（F5 原提案子项） | `occt-wasm` 5.28.0 的 `removeDegenerateEdges(shape)` 无 `tolerance` 参数（`index.d.ts:984`），且 C++ 实现（`kernel.cpp:5544-5552`）内部就是一次 `ShapeFix_Shape`，与已有 `cad.fixShape` 完全同源 | CQ 需要该步骤时直接调用 `cad.fixShape` |
| `exportBin` / `importBin` 进 `cad` 脚本面（F6 原名） | `'Bin'` 后缀是 CQ/brepjs 命名习惯，且与已有 `exportBrep`、`import_brep` 形成 4 个重复入口，增加 AI 选错概率 | CQ 库内 TS 函数 `exportBin(s)` → `cad.exportBrep(s, { binary: true })`；`importBin(bytes)` → `cad.import_brep({ data: bytes })` |
| `faceOn` 自动展开 compound（F13） | `faceOnBrep` 本就已支持 `Shape | Shape[]`；CQ `faceOn` 入口本来就先展开 face 再逐个调用。为适配层便利去改 `wire-on.ts` 无必要 | CQ 适配层将 compound/shell 展开成 face 列表后循环调用现有 `cad.faceOn(host, faces)` |

---

## 3. 通用实现约定（所有 F 项共同遵守）

1. **op 声明与实现槽**：只写 `defineOp({ brep })`（或现有 `brep` 槽），不引入 `mesh` 槽、不做运行时 try-catch 引擎回退。OCCT 专属实现声明 `engines: ['occt']`；中立 op 内部若针对某参数只在 OCCT 支持（如 `shell` 的 `joinType`），必须在**执行前静态参数门禁**抛 `BrepUnsupportedError`（或在 `validate`/参数校验中抛对应静态不支持错误），不允许先调 brepkit 失败再回退。
2. **分层调用纪律**：
   - L1 `getBrepApi()` 已暴露的能力（如 `makeHelixWire(..., leftHanded)`、`healSolid(h, tolerance)`、`isSame`、`getSubShapes`、`cut`、`release`）优先走 L1，不绕过 L1 直调 `getOcctKernel()`。
   - `defineOp` 的 `brep` 函数内部组合多个几何步骤时，调用**句柄级**内核/L1 方法（如 `kernel.cut(h1, h2)`），**不得嵌套调用脚本层 op 包装函数**（避免二次输入门禁、消费追踪和 Result 包装混乱）。
3. **句柄所有权与释放（8GB 机器与 WASM 句柄表硬约束）**：
   - 输入 `Shape` 的句柄（`brepOf(input)`）是借用的，**绝不释放**。
   - 函数内部新建的中间句柄（bridge 直线边、临时 wire、`sweepOriented` 内孔实体、被 `cut`/修复替换的旧结果、为展开 Wire/Compound 临时包出的 `Shape` 底层句柄、`getSubShapes` 返回且未并入输出的子句柄）必须在 `try/finally` 中显式 `release`；替换句柄时只释放旧临时句柄，不释放最终返回句柄。
   - 新增或修改 `L1 BrepEngineApi` 方法签名时，必须同步 brepkit 适配器接口（不支持的方法按 L1 现有 unsupported 模式处理）并运行 `npm run gen:engine-namespaces`。
4. **参数、arg-spec 与错误码同步**：
   - 手写 `defineOp` 同步改：TypeScript 参数接口、`argNames`/`argKeys`、`schema`、`paramDims`、参数断言函数与 JSDoc。
   - 生成面 op（`heal`/`healSolid`/`autoHeal` 等）改 `api/surface/arg-spec.ts` 的 `args`、`params`，并在 `paramDims` 为新 `'options'` 键声明 `'plain'`（使 `scripts/check-op-dims.mjs` 第 1 规则通过）；`options.tolerance` 的单位/正数检查在实现内运行时参数校验完成（非法值抛 `FaijsError` 或返回 `validationError` Result，不裸抛 `Error`）。
   - 新错误码使用 `E_<DOMAIN>_<REASON>` 风格并就近复用现有错误族（如 `E_CHAMFER_*`、`E_FACEON_*`）；不自造与现有重复含义的新码（例如 `faceOn` 不引入 `E_FACE_ON_NO_FACE`，F13 移出后更不涉及）。
5. **消费与几何参数索引**：`arg-spec` 的 `geometryArgs`、`scriptFace`、`naming` 与 `argNames` 一致。凡把单形状参数扩展为可接受 `Face` 或 `Shape[]` 的（如 F1、F4），确认 `brepOf`/`brepHandleOf` 只在确定取值后调用一次，包装返回时按目标类型用正确的构造器（面用 `fromBrepFace`/`solidToShape` 同族既有路径，wire/edge 用现有子形状包装路径）。
6. **生成文件禁手改，按序执行生成命令**：
   ```bash
   # 改了 arg-spec.ts（gen-symbol-table 要求先刷新 L3 surface）：
   npm run gen:surface
   npx tsx packages/core/scripts/gen-symbol-table.ts
   # 改了公开 defineOp JSDoc / API 面：
   npx tsx packages/core/scripts/gen-api-dts.ts
   npm run gen-ops-api-inventory
   # 仅当改动 BrepEngineApi 接口时追加：
   npm run gen:engine-namespaces
   # 仅当新增/删除公开包导出（package.json exports 或公开模块签名影响 type tests）时：
   node scripts/gen-type-tests.mjs --write
   ```
   若新增的是只在 `api-namespace.ts` 字面量中挂载的手写 op（F3），确认它被 `script-face-manifest` / 符号表正确收录（手写 `api-namespace.ts` 键与生成脚本面键由 `gen-symbol-table.ts` 合并），不要手工编辑 `symbol-table.generated.ts`、`generated/*.ts`、`api.d.ts`。
7. **JSDoc 纪律**：严格遵循 `AGENTS.md`——只写唯一标准写法；兼容旧形态、别名、`@deprecated` 写法不得出现在 JSDoc 说明或示例中（可在运行时做兜底兼容，但不写进文档示例）。`@param` 标清单位（长度 mm、角度 rad、显式写 `type:string`/`type:object` 等既有惯例），每个公开 op 至少一个可直接运行的纯 CAD 场景 `@example`，示例中不出现 CQ 专有名称。运行 `npm run doc-sync` 前确保全绿或只含已核实的基线差异。
8. **测试卫生**：
   - `allowOnly` 全局禁止；**新增 `.skip` 必须命中 `scripts/skipped-tests-baseline.json` 且 `maxSkipCount` 只减不增**——因此本方案**不新增 `.skip` 或 `it.only`**。未通过的探针先以一次性探针脚本运行留档（探针脚本跑完清理，不进默认测试集）；转为正式回归测试时必须是可通过的测试。
   - 所有测试 spy 住预期的 `console.warn`/`console.error`，保证 CI 的 `stderr |` 零容忍门禁通过。
   - 公开参数/行为扩展必须满足 `check-api-test-coverage` 的 L1（本包 `test/` 引用）与 L2（新参数在调用点被覆盖，含合法值和拒绝路径）。
   - 核心验证结论按 `AGENTS.md` 落成可重复执行的 `*.test.ts`；与直觉不符的既有 API 行为用 `// GOTCHA:` 注释留档。

---

## 4. 详细方案

### 4.1 F1：`twistExtrude` 支持负角度与带孔 Face（不新增参数槽）

**目标与归属依据**：负角度螺旋扭转（左手螺旋）和带内孔轮廓的扭转挤出都是通用 CAD 成型能力，进 faijs。CQ 侧把多个 pending wires 组成为一个带内孔的 `Face` 后传入，不要求 faijs 理解 CQ 的 pending-wire 栈。

**已核实现状**：
- 脚本签名（`api/surface/arg-spec.ts:1955-1961`）：`twistExtrude(wire: Shape, angleRad: number, center: Vec3, normal: Vec3): Shape`，`geometryArgs: [0]`，`naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } }`。
- 实现 `sweepFns.ts:497-575`：`resolveArgs` 用 `TWIST_EXTRUDE_PARAMS` 解构 `[wire, angleRad, center, normal, profile]`；`angle < 0` 在 508 行直接报错；`height = extrusionLength = vecLength(n)`（`n` 为第 4 参 `normal`，长度即挤出高度，轴向为 `axisDir = n / |n|`）；`profile !== undefined && profile !== null` 报 `TWIST_EXTRUDE_LAW_UNSUPPORTED`。
- L1 `kernel.makeHelixWire(origin, axis, pitch, height, radius, leftHanded?)` 已支持手性（`occt-primitives.ts:663-666`，内部左手走 `makeHelixWireHanded`）。

**契约与签名**（`arg-spec.ts` 的 `params` 与 `args` 参数个数**保持不变**，只更新参数类型说明与 JSDoc）：

```ts
// wire 现在允许：闭合 Wire，或带内孔的平面 Face（自动取外环 + 全部内环）。
// center：旋转轴上一点；normal：挤出方向向量，模长为挤出高度（沿用既有语义）。
twistExtrude(wire: Shape, angleRad: number, center: Vec3, normal: Vec3): Shape
```

**实现要点**：
1. `angle < 0` 不再报错；`angleAbs = Math.abs(angle)`，`pitch = (2 * Math.PI / angleAbs) * extrusionLength`，`leftHanded = angle < 0`。保持 `angle === 0` 报 `ZERO_TWIST_ANGLE`、`extrusionLength < 1e-10` 报 `ZERO_LENGTH_EXTRUSION`、第 5 槽 `profile` 非空仍报 `TWIST_EXTRUDE_LAW_UNSUPPORTED`（脚本面类型不暴露第 5 参，但保留内部防御）。
2. 截面解析：先取 `w = brepHandleOf(wire)`；若 `kernel.shapeType(w)`（或现有 kind 判定 L1）为 `'face'`，用外环与内环集合（提取/复用 `sweep-advanced.ts` 的 `toProfileRingsView` 逻辑；若从 `sweep-advanced.ts` 直接 import 会造成模块环依赖，则把纯轮廓环提取函数下沉到无环的内部模块），得到 `{ outerWireHandle, innerWireHandles }`；若为 `'wire'`，`innerWireHandles` 为空。非 wire/face 抛 `E_TWIST_BAD_PROFILE`（或沿用现有 profile 输入错误码）。如果 `toProfileRingsView` 返回的是句柄数组，只借用不释放；若临时生成了新 wire 句柄，在 `finally` 中释放。
3. 螺旋导向与扫掠：保持现有直线 spine（`center` 到 `center + normal`）+ `radius = 1` 辅助螺旋导向的结构。正角度继续调用 `makeHelixWire`（`leftHanded` 传 `false`），负角度传 `true`。
   - 扫掠 options 必须显式传内核真实字段 `contact: SweepContact.None`（或既有枚举值对应项）。**注意 GOTCHA**：`sweepFns.ts:551` 旧代码传的是 `guideContact: SWEEP_CONTACT_CODE.none` 并 `as never` 强转，而已安装 `occt-wasm` 的 `sweepOriented`（`dist/index.js:621-622`）读取的是 `options.contact ?? SweepContact.None`，`guideContact` 实际被忽略（只因默认值恰好是 None 才结果正确）。本次统一外层与内环的调用参数，确保所有环扫掠时 `curvilinearEquivalence`、contact、orientation 完全一致。
   - 外层：保持现有单次 `sweepOriented` 产出 `outerSolid`（底层 C++ `sweepOriented` 会 `MakeSolid()`）。
4. 内环求差（仅当 `innerWireHandles.length > 0`）：用同一个 `spine` 和同一个辅助 `helix` 句柄，对每个内环句柄调用相同 `sweepOriented` 得到 `holeSolid`，在句柄级循环执行 `outer = kernel.cut(outer, holeSolid)`。每轮及时释放上一个中间 `outer` 与用完的 `holeSolid`；所有 `try/finally` 兜底释放 spine、helix 及尚未释放的中间实体句柄。输入 `wire`（含 Face 本身）不释放。
5. `naming` / `roleTable`：带孔 `cut` 复合后外侧面与内侧壁的 `byAdjacency` 映射可能改变，保留 `arg-spec` `naming` 声明前必须实测；若 `byAdjacency` 对 `cut` 结果不成立，将该 op 的 `naming` 调整为与 `sweepRaw` 一致的现有声明策略并同步生成物，禁止虚标 `exact` 角色表。JSDoc 明确：正角度为绕轴正向（右手），负角度反向（左手），返回实体（单环截面或多环截面合成后的单个 BREP 结果）。

**明确不做**：不加第 7 个位置参数 `holes`，不加 `{ outer, holes }` 第一参对象形态，不支持 `profile` 缩放律（仍由专用变截面扫掠 API 承担）。

**验收测试**（新增 `packages/core/test/brep-operations/twist-extrude-extensions.test.ts`，并跑既有 `twistExtrude` 测试）：
- 旧签名回归：`cad.twistExtrude(w, DEGREE(90), [0,0,0], [0,0,25])` 与带孔正角度用例（先组 Face）可运行。
- 负角度几何：矩形 wire 以 `-90°` 扭转 25 mm，与 `+90°` 结果关于过中心轴且垂直于挤出方向的平面互为镜像（镜像后对称差体积近似 0，或直接比较体积、bbox、截面特征面法向/角点旋转方向验证左/右手）。
- 内孔 Face：外方内圆轮廓扭转后体积约等于扭转前截面积 `A_outer - A_hole` 乘 `extrusionLength`（扭转挤出截面面积守恒），且结果 `isValid === true`、为单 solid、孔贯通（中心轴采样点不在实体内）。
- 参数覆盖（API coverage L2）：`Face` 输入、负 `angleRad`、`center` 非原点偏移轴分别调用覆盖。
- 错误分支：零角度、零挤出向量、退化内环超外环导致无实体时返回明确错误（不 panic、不挂死 WASM）。

---

### 4.2 F2：`shell` / `offset` 支持 `joinType` 与 `shell` 支持 `outward`（保留闭壳契约）

**目标与归属依据**：三维偏置/抽壳的交角连接方式（圆弧 vs 交线延伸）和向内/向外壁厚方向是 OCCT/FreeCAD 等通用 BREP 能力。参数名用 faijs 风格的 `joinType` 和 `outward`；CQ 的 `kind` 参数名映射由 CQ 适配层负责，不进 faijs。

**已核实现状与旧稿纠错**：
- `api/shell.ts` 的 `assertShellParams`（约 150–154 行）**允许 `openFaces: []`**，且 `shell.ts:126` 对空数组走 `closedShellWithRoleTable`（`brep/face-evolution.ts:508-520`，内部 `cut(solid, offset(solid, -t))`）生成闭壳薄壁实体；测试 `role-vocabulary-matrix.test.ts:436-451` 明确断言该闭壳路径产出 12 面薄壁体，并注明裸 `kernel.shell(solid, [], t)` 会退化成内偏置体。**绝不能在 `outward:false` 时强制要求 `openFaces` 非空。**
- `shellWithHashEvolution`（`face-evolution.ts:392-413`）调 `getOcctKernel().shellWithHistory` 目前只传 `(solid, faces, thickness, tolerance, inputHashes, HASH_UPPER_BOUND)`，未传第 7 个参数 join code。
- `occt-wasm` 的 `shell` 包装器（`dist/index.js:189-198`）接收 `JoinType` 枚举值并转 `rawJoinCode`：`JoinType.Arc`（0）→ 2（GeomAbs_Arc），`JoinType.Intersection`（2）→ 1（GeomAbs_Intersection）；`JoinType.Tangent`（1）→ 3，但 3D 实体偏置的 `solidJoinCode` 会拒绝 `JoinType.Tangent`（抛不支持 Tangent 错）。因此 `cad` 只开放 `'arc' | 'intersection'`，且实现里传**枚举 `JoinType.Arc`/`JoinType.Intersection` 或对应正确 raw code**，严禁直接写死数字 `0/1` 想当然对应（raw code 0 在 GeomAbs 里不是 Intersection）。
- `L1 offset` 在 `brep/engine/primitives.ts` 已有签名，需核对当前 L1 `offset` 与 `getOcctKernel().offset` 的 join 参数位。

**契约与签名**：

```ts
// shell 扩展 options（openFaces 允许空数组 = 不开口闭壳薄壁）：
interface ShellOptions {
  openFaces: FaceRef | FaceRef[] | string
  thickness: number
  tolerance?: number
  joinType?: 'arc' | 'intersection'   // 默认 'arc'
  outward?: boolean                   // 默认 false（向内，保持既有语义）
}

// L1 offset 若尚未透传 joinType，则同步扩 L1 与 raw 转发（向后兼容可选参）：
offset(shape: BrepHandle, offsetValue: number, tolerance?: number, joinType?: 'arc' | 'intersection'): BrepHandle
```

脚本 `cad.shell` 保持既有 `params` 签名与 `argKeys`（把 `joinType`、`outward` 加进 `argKeys`/`schema` 白名单，布尔键默认 false，字符串键默认 `'arc'`）。JSDoc 写清：faijs `thickness` 始终是正的壁厚值，`outward` 控制壁向实体外或内生长（不改成 CQ 负值表示向内的符号约定）。

**实现要点**：
1. 参数校验：`joinType` 非 `'arc'`/`'intersection'` 时抛 `E_SHELL_BAD_JOIN_TYPE`；`outward` 非 undefined 且非 boolean 时抛参数类型错；`openFaces` 非数组时包装成单元素数组（沿用现有 `FaceRef` 解析），**空数组合法**。`thickness <= 0` 或非有限数维持报错。
2. 向内路径（`outward !== true`）：
   - `openFaces` 非空：走现有 `shellWithRoleTable`，把 `joinType` 一路透传到 `shellWithHashEvolution` 的第 7 个参数（传 `JoinType.Arc` 或 `JoinType.Intersection` 对应的内核 join code；核对 `shellWithHistory` 在 `occt-wasm/dist/index.d.ts` 中第 7 参类型签名后按枚举/签名类型传入，不盲传数字字面量）。`closedShellWithRoleTable` 若底层使用 L1 `offset(solid, -thickness)`，在 `joinType === 'intersection'` 时也把 `joinType` 传入 `offset`（否则闭壳角接与指定 joinType 不一致）。
   - `openFaces: []`：继续走 `closedShellWithRoleTable` 的 `cut(solid, offset(solid, -t))` 闭壳薄壁逻辑（透传 `joinType` 和 `tolerance`），保证 roleTable 与 12 面薄壁语义不退化。
3. 向外路径（`outward === true`）：
   - `openFaces` 非空：优先使用句柄级 OCCT shell 包装（如 `getOcctKernel().shell(h, faceHandles, -thickness, tolerance, joinCode)` 或已核实参数序的等价公开接口，负偏置对应向外）执行，而不是直接复用遇凹边即抛的 `shellWithHistory` 默认 inward 检查；执行后用既有 `reconcileRoleTable` 类方法或显式按拓扑映射规则关联 `openFaces` 角色（**不要引用不存在的 `reconcileRoleTableByGeom`**——实现前先在 `face-evolution.ts` 搜现有可用 reconcile 辅助函数并写出实际函数名；若没有可用映射则按现有 fallback 规则处理并诚实声明角色表覆盖范围）。
   - `openFaces: []`（向外闭壳薄壁）：外层偏移实体 `outer = offset(solid, +thickness, tolerance, joinType)` 与 `solid` 做句柄级 `cut(outer, solid)`，得到外壁外扩、内壁贴合原外表面的闭壳空心体（非实体填充块）。`outer` 句柄在 `cut` 后释放，结果包成带明确命名策略的 `Shape`。
4. L1 `offset` / `BrepEngineApi` 若因增加可选 `joinType` 而改了接口：同步实现/转发并跑 `npm run gen:engine-namespaces`。对 `shell` 的 `joinType !== 'arc'`、`outward === true` 在非 OCCT 引擎上的静态预检：由于 `shell` 标注中立（不声明 `engines`），在非 OCCT 当前引擎上收到非默认 `joinType` 或 `outward:true` 时必须在执行前抛 `BrepUnsupportedError`，不触发内核调用。

**明确不做**：不接受 `'tangent'`（3D 实体偏置不支持）；不新增 `kind` 参数别名；不改 `thickness` 正负号约定；不把 `openFaces: []` 禁掉。

**验收测试**（扩展 `packages/core/test/api/shell-params.test.ts` 或新建 `shell-join-outward.test.ts`）：
- 默认兼容：现有 `cad.shell` 非空 `openFaces` 用例不变；`cad.shell(s, { openFaces: [], thickness: t })` 仍返回 12 面闭壳薄壁（既有测试全绿）。
- `joinType`：箱体顶部开口抽壳分别用 `'arc'` 与 `'intersection'`，二者体积不同、内角形状不同且均 `isValid`；非法 `'tangent'` 抛 `E_SHELL_BAD_JOIN_TYPE`（注意 spy console 防 stderr 污染）。
- `outward`：`outward: true` 非空 `openFaces` 体积大于原实体体积、内腔保留原外形（外尺寸增加 `2*t` 方向尺寸、开口处外扩）；`outward: true, openFaces: []` 生成双层壳且 `volume(壳) = volume(offsetOut) - volume(solid)` 近似相等。
- API coverage L2：覆盖 `joinType` 两个合法值与非法值、`outward` true/false/undefined。

---

### 4.3 F3：新增通用 N 边曲面填充原语 `fillSurface`

**目标与归属依据**：用边界约束（位置/切向支撑面）填充一个自由曲面并返回 `Face`，是 OCCT `BRepOffsetAPI_MakeFilling` 直接提供的通用 BREP 曲面原语（FreeCAD Surface workbench 的 Filling 同义），其它 CAD 也有。CQ 的 `cap`/`makeNSidedSurface` 只是参数组织差异，留在 CQ 侧映射。

**已核实现状**：
- `occt-wasm` 5.28.0 暴露 `fillSurface(boundaries: FillSurfaceBoundary[], options?: FillSurfaceOptions): ShapeHandle`（`dist/index.d.ts:255-259`）。
- `FillSurfaceOptions`（`dist/types.d.ts:408-426`）已支持 `degree?`、`pointsOnCurve?`、`iterations?`（C++ 内部调用 `SetResolParam(degree, nbPtsOnCur, nbIter)`）、`tolerance2d?`、`tolerance3d?`、`toleranceAngular?`、`toleranceCurvature?`、`maxDegree?`、`maxSegments?`、`anisotropy?`（在 `AnisoBool` 型字段按现有 types.d.ts 字段名核对后映射）、`initSurface?`、`points?: Vec3[]`、`guides?: ShapeHandle[]`。
- `FillSurfaceBoundary` 支持 `{ edge: ShapeHandle, continuity?: number }` 或 `{ edge: ShapeHandle, support: ShapeHandle, continuity?: number }`（`support` 字段名以 `types.d.ts` 的 `FillSurfaceBoundary` 定义为准，实现前先核对字段名是 `support` 还是 `supportFace`——occt-wasm C++/JS 包装读 `b.support`，本方案传参给 `fillSurface` 时必须用内核真实字段名，见下文）。
- L1 `getBrepApi()` **未暴露** `fillSurface`，所以新 op 声明 `engines: ['occt']` 并直调 `getOcctKernel().fillSurface`（与 `nonPlanarFace` 调用平台内核一致），但仍走标准 `defineOp` 边界。

**先核实两个字段名再编码**（本方案定死核对要求，不留模糊）：
- 用 `Select-String`/TypeScript 编译确认 `FillSurfaceBoundary` 的字段名（`edge`、`support`/`supportFace`、`continuity`）与 `FillSurfaceOptions` 各字段精确拼写，JSDoc 与 TS 类型以 `occt-wasm/dist/types.d.ts` 为准。内核 `continuity` 编码为 `0 = G0, 1 = G1, 2 = G2`（`fillSurface` 内部按 continuity 转阶），有 `support` 时默认 G1（`1`）。

**公开契约与签名**：

```ts
export type FillSurfaceBoundaryInput =
  | Shape // 边 Edge Shape，或闭合 Wire Shape（展开为有序边链，C0 约束）
  | Shape[] // 边/线混合数组，构成边界约束集合
  | Array<
      | Shape
      | {
          edge: Shape // Edge Shape（若为 Wire Shape 则展开其边并统一应用 supportFace/continuity）
          supportFace?: Shape // 相切/曲率约束参考面 Shape
          continuity?: 'G0' | 'G1' | 'G2'
        }
    >

export interface FillSurfaceOptions {
  degree?: number
  pointsOnCurve?: number
  iterations?: number
  tolerance2d?: number
  tolerance3d?: number
  toleranceAngular?: number
  toleranceCurvature?: number
  maxDegree?: number
  maxSegments?: number
  anisotropy?: boolean
  points?: Vec3[] // 曲面内部须穿过的点约束（仅作控制，非可省几何）
}

export const fillSurface = defineOp({
  // engines: ['occt']
  // brep: (boundary: FillSurfaceBoundaryInput, options?: FillSurfaceOptions) => Face Shape
})
```

在 `arg-spec.ts` 同步登记 `name: 'fillSurface'`（`kind: 'brep-op'`、`engines: ['occt']`、`scriptFace: true`、`geometryArgs: [0]`、`args`/`params: ['boundary', 'options']`、`paramDims: { options: 'plain' }`、`naming: { kind: 'unmodeled', reason: ... }`），并挂入 `api-namespace.ts` 字面量（或按 `scriptFace: true` 由生成 `script-face` 挂载——二选一保持唯一挂载，与 `nonPlanarFace` 现有挂载方式对齐；实现前先看 `nonPlanarFace` 在 `script-face-manifest.ts` 和 `api-namespace.ts` 的实际挂载方式并照做，避免重复键）。

**实现要点**：
1. 输入校验与展开：
   - `boundary` 非数组时包装成 `[boundary]`；空数组抛 `E_FILLSURFACE_EMPTY_BOUNDARY`。
   - 元素为普通 `Shape`（用 `isShape` 判定）时：用 L1 `shapeType` 判断——`edge` 直接作为一条 C0（无支撑默认 G0）或按描述项约束的边界边；`wire` 展开为其构成边。**展开 Wire 不要直接用无序的 `getSubShapes(wire, 'edge')` 喂给 MakeFilling 当有序环**：使用 faijs 现有按拓扑顺序遍历 wire 边的工具函数（先搜 `src/topology` 或 `api/` 是否已有 wire 边序遍历/采样工具，或经 `BRepTools_WireExplorer` 对应的 L1/内核方法；若确实没有任何有序展开工具，先补一个内部有序 wire→ordered edges 辅助函数并释放遍历临时句柄）。仅作无序约束边输入的场合即使展开，也要保证每条边句柄方向合法，且调用方从 `wire` 展开时不重复添加同一条边（`isSame` 去重）。
   - 元素为 `{ edge, supportFace, continuity }` 描述对象时：校验 `edge` 是 `Shape` 且为 edge/wire、`supportFace` 若提供必须是 face `Shape`；`continuity` 映射 `'G0'→0, 'G1'→1, 'G2'→2`，提供 `supportFace` 且未指定 `continuity` 时默认 `1`（G1），无 `supportFace` 且未指定时默认 `0`（G0）。若提供 `continuity:'G1'`/`'G2'` 却未给 `supportFace`，抛 `E_FILLSURFACE_SUPPORT_REQUIRED`（避免无支撑切向约束被内核忽略后误导 AI）。
2. 边界数组传给 `getOcctKernel().fillSurface` 时，每个元素严格映射为内核 `FillSurfaceBoundary` 期望的形状（`{ edge: edgeHandle, support?: supportHandle, continuity: code }` 中的 `support` 键名按核实后的 types.d.ts 写）。
3. `options` 透传与 `points` 处理：
   - 数值型容差/阶数参数原样映射到 `FillSurfaceOptions` 对应字段（如 `tolerance3d` → `tolerance3d`），正数校验失败抛参数错。
   - `points?: Vec3[]`：检查 occt-wasm `fillSurface` 内部对 `options.points` 的要求（`index.js:798-806` 直接作为 `options.points` 传给原生层——原生层接受点坐标对象还是点 handle 必须核对 `occt-wasm/dist/types.d.ts` 或实现源码；若原生层只接受内部控制点句柄/点几何结构，不要直接传裸数组导致 native 报错。若 `options.points` 需要的是 `Geom_Point` handle 数组，则在 faijs 侧用 `makePoint` 构造点句柄数组并在 `fillSurface` 返回后立即在 `finally` 中 `release`）。`anisotropy` 字段按内核布尔映射。
4. 结果包装与句柄：返回 handle 用 `nonPlanarFace` 相同的包装路径（`solidToShape(kernel, resultHandle)` + `fromBrepFace`，或项目标准的 face 构造器，保证 `brepOf(face)` 与类型标记一致），返回结果类型 `Shape`（脚本面表现为面）。检查返回句柄非空且 `shapeType` 为 `'face'`，否则释放句柄并抛 `E_FILLSURFACE_FAILED`。调用方传入的 edge/supportFace 原句柄绝不释放。

**明确不做**：不在 JSDoc 写 CQ `cap()`/`makeNSidedSurface` 别名示例；不自动把非闭合散边强行缝成面（边界不连通由内核失败如实抛错）；不接管 CQ 的 `constraints` 多形态解释器（CQ 适配层把 CQ 约束参数转换为上述 `boundary`/`options` 结构）。

**验收测试**（新增 `packages/core/test/api/fill-surface.test.ts`）：
- 4 条封闭边构成的空间非平面边界（如鞍形四点边界），不传支撑面 G0 填充：`isValid` 为 true、返回 Face、面积大于 0 且偏离初始平面。
- 单 Wire 输入等价性：同一闭合 Wire 与展开后的 Edge[] 分别调用，生成面的面积接近（容差内）。
- 带支撑面约束：在一个已有相邻曲面的边界边上用 `{ edge, supportFace }` 默认 G1 填充，生成面有效且在该边上的切向与支撑面接近（采样边中点两侧法向夹角小于给定角度阈值）。
- `options` 覆盖：传 `{ degree: 2, pointsOnCurve: 15, iterations: 5, tolerance3d: 1e-4 }` 以及 `points: [[x,y,z]]`（若内核支持）调用覆盖，确保 L2 全参数在测试调用点出现。
- 负向：空边界、非边/非线 Shape、`G1` 无 `supportFace` 分别抛对应 `FaijsError` 码。

---

### 4.4 F4：`fillet` / `chamfer` 接受显式边 Shape 并校验归属

**目标与归属依据**：除 selector 字符串、拓扑引用 `EdgeTopoRef` 和已有 `Selection` 外，直接传入一条或多条边的 `Shape`（如 `solid` 子形状或几何查找得到的边）是通用 CAD 子形状引用方式，对 AI 编程尤其直观。

**已核实现状与纠错**：
- 现有 `edges` 已支持三类输入：selector 字符串、`EdgeTopoRef`（及数组）、`Selection`（`fillet.ts:86` 和 `chamfer.ts:64` 已有 `isSelection` 分支，旧稿遗漏了 `Selection`）。本项在其上**追加边 `Shape` 或边 `Shape[]`**，不破坏任何旧分支。
- `chamfer` 的 `type` 实际取值是 **`'equal' | 'twoDistances' | 'distanceAngle'`**，参数字段是 `width`、`width1`、`width2`、`angle`（`chamfer.ts:94-117`），不要写成 `'distance'`/`length`。
- `chamfer.ts:137-144` 已有现成的 `refFaceIndex(kernel, faceHandles, edge)`：按 `getSubShapes(solid, 'face')` 顺序查找内核参考面下标（注释标明复刻 occt-wasm 双层枚举规则）。`twoDistParams` 正是用它把 `width1` 映射到参考面。

**契约扩展**：

```ts
// edges 元素新增 Edge Shape：
type EdgeInputItem = string | EdgeTopoRef | Shape // 数字 ordinal（仅 allowOrdinals 通道）与 Selection 保持原有支持
```

**实现要点**：
1. 参数断言（`assertFilletParams` / `assertChamferParams`）：
   - 顶层 `edges` 若是 `isShape(edges)` 且为单个边 Shape，按单元素列表处理（顶层单个 `Shape` 与 `Shape[]` 都接受，最符合 AI 直觉）。
   - 遍历列表项时，若 `isShape(item)` 为 true：用 L1/内核 shapeType 检查其类型必须是 `'edge'`，否则抛 `E_FILLET_BAD_EDGE_REF` / `E_CHAMFER_BAD_EDGE_REF`。若该项既不是 string、`EdgeTopoRef` 也不是 `Shape`，维持原错误。
   - 空 `Shape[]` 数组仍走原空列表拒绝逻辑。
2. 归属与复合体定位（在 `resolveFilletEdges` 及 `chamfer` 对应解析函数中）：
   - 显式边 `Shape` 的句柄 `eh = brepOf(item)` 是**借用的，不释放**；直接 push 进 `edgeHandles` 数组（不经过 `EdgeTopoRef` 的 `resolveTopoRef`）。
   - 校验该边确实属于目标 `solid`：若目标为 compound 且含多个子实体，先确认目标子实体（沿用现有 compound `partIndex` 解析逻辑），用 `getSubShapes(targetSolid, 'edge')` + `kernel.isSame` 检查 `eh` 是否在边集合中（查询完释放返回的临时子边句柄数组句柄）。不属于目标实体时抛明确错误码（如 `E_FILLET_EDGE_NOT_ON_SOLID` / `E_CHAMFER_EDGE_NOT_ON_SOLID`），避免把别的零件的边传给 fillet 内核。
   - 去重沿用现有 `dedupeHandles`（内部用 `kernel.isSame`），保证重复传入同一 `Shape` 不会重复构造倒角边。
3. `chamfer` `twoDistances` 参考面确定规则（无需新增 `refFace` 参数）：
   - 对 `Shape` 直给的边，`twoDistParams` 所需的参考面用现有 `refFaceIndex` 计算（`faceHandles = getSubShapes(solid, 'face')` 后的 0 起下标，与 selector/EdgeTopoRef 路径保持完全一致的内核参考面约定）；另一条相邻面作为非参考面（通过遍历边相邻面排除 `refFaceIndex` 求得）。`width1` 对应 `refFaceIndex` 所在面，`width2` 对应另一面。
   - 在 `chamfer` JSDoc 和防回归测试 `GOTCHA:` 注释中写明这条确定性规则，确保 AI 能预测 `width1`/`width2` 的方向；如果测试发现与 CQ 期望的 `width1` 参考面相反，应在 CQ 适配层交换 `width1`/`width2` 参数值，而不是在 faijs 改非对称参数语义。
4. 类型与 L1/L2 覆盖：`fillet.ts` / `chamfer.ts` 的导出 TS 类型签名若收紧或扩宽了 `edges` 元素联合类型，检查 `packages/core/test-d/*.test-d.ts` 是否引用，必要时同步并保证 `npx tsc` type-tests 通过；JSDoc 的 `@param params.edges` 更新标准说明（不提兼容历史）。

**明确不做**：不新增 `faces` 参数（按面选边由 CQ 适配层用现有 `edges`/`Selection` 查询边后传入）；不新增 `inner` 凹凸过滤参数（凹凸边已由几何角度 `β` 计算，调用方用选择器自选）；不改 `type` 字段名或 `'twoDistances'` 拼写。

**验收测试**（新增 `packages/core/test/api/fillet-chamfer-explicit-edges.test.ts`）：
- `fillet`：从箱体取一条边 Shape（或 4 条竖边 Shape[]），与用等价 selector 字符串分别调用 `cad.fillet`，体积与 bbox 在容差内一致。
- `chamfer` `equal`、`distanceAngle`、`twoDistances` 分别传边 `Shape` 与 `EdgeTopoRef`/selector 做 parity；`twoDistances` 断言 `width1` 所在参考面与 selector 路径相同（破坏或交换 `width1`/`width2` 能测出差异，保证测试非空转）。
- 混合输入与去重：同一数组中混传 selector、`EdgeTopoRef` 和 `Shape` 不重复倒角。
- 错误分支：传 Face `Shape` 给 `edges` 抛 `E_*_BAD_EDGE_REF`；传另一个独立实体的边给 `solid` 抛 `E_*_EDGE_NOT_ON_SOLID`；空 `Shape[]` 抛错。

---

### 4.5 F5：`wireFromEdges` 顺序归整与 `heal` 容差透传（去掉 `removeDegenerateEdges`）

**目标与归属依据**：从一组可能乱序/方向不一致的边构造 `Wire`、按容差桥接小缝隙，以及显式指定 ShapeFix 容差，都是 OCCT/FreeCAD 通用的线框与几何修复能力。至于“按什么策略串联 CQ 曲线生成的边”由参数控制，CQ 特定的策略组合在 CQ 侧调用。

#### A. `wireFromEdges` 扩展

**已核实现状**（`api/wire-from-edges.ts`）：
- `WireFromEdgesOptions` 当前字段：`closed?: boolean`（默认 true）、`closure?: 'error' | 'snap' | 'none'`（默认 `'none'`）、`tolerance?: number`（默认 `1e-5`）。**没有 `'direct'` 这个 `closure` 值。**
- 现有实现先对输入按顺序直接 `makeWireFromEdges(handles)`，失败时再按 `closure` 和 `tolerance` 做 `sew`/snap/heal 补救（`wire-from-edges.ts:43-72`）。

**契约扩展**：

```ts
interface WireFromEdgesOptions {
  closed?: boolean
  closure?: 'error' | 'snap' | 'none'
  tolerance?: number // 长度单位 mm，默认沿用现有 1e-5（不改为其它默认值）
  order?: 'input' | 'chain' // 默认 'input'（行为与现状完全一致）；'chain' 按端点连通性串链
  bridge?: boolean // 默认 false；仅 order:'chain' 时有意义，true 时允许在 tolerance 内补桥接边
}
```

**实现要点**：
1. `order: 'input'`（默认）保持原路径不变；`order` 非法值抛 `E_WIRE_FROM_EDGES_BAD_ORDER`。
2. `order: 'chain'` 串链算法（不使用固定窗口数截断、不靠纯最近邻盲目跳点）：
   - 提取每条输入边的起点/终点（用 L1/内核端点接口或既有 `edgeStart`/`edgeEnd` 工具，不临时发明浮点 `===` 字符串比较；端点距离 `≤ tolerance` 视为同一点）。
   - 先从 `closed:true` 要求的首边出发或从输入第一条边出发构建链：在当前链尾端点附近搜索未使用的边端点；若有**唯一**候选在容差内连通，则接入（比较端点时允许翻转匹配方向，构造 Wire 时 `BRepBuilderAPI_MakeWire` 会处理边定向；若手动翻转边方向产生新句柄，必须释放旧临时句柄）。
   - 若最近候选间隙 `> tolerance`：仅当 `bridge === true` 时，用句柄级 `makeLineEdge(prevEnd, nextStart)` 新建直线边加入链（加入后立即记录临时句柄到待释放列表）；若 `bridge === false` 且找不到连通边，抛 `E_WIRE_FROM_EDGES_DISCONNECTED`。
   - 若当前链尾同时有两个及以上未使用候选与容差相近（分叉/歧义），抛 `E_WIRE_FROM_EDGES_AMBIGUOUS_CHAIN`（或优先选精确共享拓扑顶点的边，仍有并列再抛错），保证 U 形等紧凑几何不会贪心跳错边。
   - 所有输入边都必须恰好入链一次；出现多环/多链或无法用完所有边时抛 `E_WIRE_FROM_EDGES_DISCONNECTED`，不悄悄丢弃边。`closed: true` 时最终首尾须闭合（距离 `≤ tolerance` 或直接拓扑闭合），再交现有 `closure`/`heal` 与 `makeWireFromEdges` 收尾。
3. `bridge` 创建的临时直线边句柄在 `makeWireFromEdges` 消费完成后的 `finally` 中释放（MakeWire 会复制/引用拓扑子边，先确认项目内 `makeWireFromEdges` 释放惯例，与 `wire.ts` 中 `makeWireFromEdges` 对输入边句柄的处理保持一致）。原有的 `sew` 中间句柄泄漏（`wire-from-edges.ts:57-59`）顺手用 `try/finally` 修干净。
4. JSDoc：标准签名 `wireFromEdges(edges: Shape[], options?: WireFromEdgesOptions): Shape`，示例演示一组逆序/乱序闭合边用 `{ order: 'chain' }` 组成 wire。

#### B. `heal` / `healSolid` / `autoHeal` 的 `tolerance` 透传

**已核实现状**：
- `healBrep`（`healingFns.ts:123` 起）已按 solid/face/wire 分发到 `healSolidBrep`/`healFaceBrep`/`healWireBrep`（并非只处理实体），但它只用 `HEAL_PARAMS = { params: ['shape'] }` 解一个参数；`healSolidBrep` 的 `HEAL_SOLID_PARAMS` 也只有 `['solid']`。
- `healSolidBrep` 调 L1 `kernel.healSolid(h)`（L1 `primitives.ts:614` 支持 `healSolid(shape, tolerance?)`）；`healFaceBrep`（`healingFns.ts:69`）与 `healWireBrep`（`healingFns.ts:82`）直调 `getOcctKernel().healFace(handle, 1e-6)` / `healWire(handle, 1e-6)` 把容差写死为 `1e-6`。
- `healSolidBrep` 现有句柄泄漏：第 58 行 `!kernel.isValid(result)` 返回 `err(...)` 前未释放新建的 `result` 句柄；本项顺手补上。
- `autoHealBrep`（`healingFns.ts:228-330`）已有 `AutoHealOptions`（含 `sewTolerance` 等），`setCurrent`（265-269 行）已示范了正确的中间句柄替换释放写法（`prev !== input && prev !== next` 时 release `prev`）；但 288 行 `getOcctKernel().healWire(wire, 1e-6)` 既硬编码 `1e-6` 又未释放返回的新 wire 句柄、也未把返回值接回后续流程——属现有实现瑕疵，最小修复仅透传容差并管好句柄（若发现接回逻辑复杂超出本项，保持原调用行为不变，只补 `tolerance` 参数传入与临时句柄 release，并在测试注明 `GOTCHA:`）。

**契约扩展**：

```ts
// arg-spec 与类型同步：
heal(shape: Shape, options?: { tolerance?: number }): Shape
healSolid(solid: Shape, options?: { tolerance?: number }): Shape
// AutoHealOptions 增加可选 tolerance?: number（默认 1e-6 保持既有数值）
```

**实现要点**：
- `healingFns.ts` 中 `HEAL_PARAMS` 改为 `params: ['shape', 'options']`，`HEAL_SOLID_PARAMS` 改为 `params: ['solid', 'options']`；同步把内部 `healSolidBrep(current)` 在 `healBrep` 内的调用传入容差（避免内部再调时丢 options），`healFaceBrep`/`healWireBrep` 增加 `tolerance` 形参（默认 `1e-6`）替换硬编码。
- 内部归一辅助 `resolveHealTolerance(options)`：`options` 允许 `undefined` 或 `{ tolerance?: number }`；若收到旧式数值 `number`（运行时兜底兼容，不写进 JSDoc）或非法负数/0/NaN，非有限或非正数抛参数校验错误；有效默认值为 `1e-6`（与当前硬编码值一致，保证默认输出不变）。
- `arg-spec.ts` 中 `heal`、`healSolid` 条目的 `args` 与 `params` 同步加 `options`，`paramDims` 改为 `{ options: 'plain' }`（保持 `check-op-dims` 通过）；`autoHeal` 已有 `options` 参数，只需确认 `AutoHealOptions` 类型与 `schema`（若条目声明了 schema）同步。重跑 `gen-l3-surface.ts`、`gen-symbol-table.ts`。
- `healSolidBrep` 在 `!kernel.isValid(result)` 等失败返回 `err` 前补 `if (result != null && result !== h) kernel.release(result)`。

**明确不做**：不新增 `cad.removeDegenerateEdges`（与 `fixShape` 内核实现完全同源且无容差参数）；不在 `heal` 加含糊的 `all`/`maxIter` 选项；不把默认容差从现有值改掉。

**验收测试**（新增 `packages/core/test/api/wire-chain-and-heal-tol.test.ts`）：
- `wireFromEdges` `order: 'input'` 对已有顺序边行为不变（既有测试全绿）；乱序/反向混合边在 `{ order: 'chain' }` 下成功生成闭合 wire，`cad.fillSurface` 或 `nonPlanarFace` 可把它成面。
- 小间隙（`0.5 * tolerance`）配 `{ order: 'chain', bridge: true, tolerance }` 成功闭链；同间隙 `bridge: false` 抛断链错误；多环输入抛多链错误；分叉歧义构型抛歧义错误。
- `heal(s, { tolerance: 1e-4 })`、`healSolid(s, { tolerance: 1e-4 })`、`autoHeal(s, { tolerance: 1e-4 })` 正常返回且调用覆盖 `options.tolerance`；传 `{ tolerance: -1 }` 抛参数错误。
- 跑 `node scripts/check-op-dims.mjs` 与相关 healing/wire 既有测试无回归。

---

### 4.6 F6：BREP 文本/二进制 IO 扩展现有 op（零新增脚本符号）

**目标与归属依据**：OCCT BREP 原生格式的文本（ASCII BREP）与二进制序列化/反序列化是通用 BREP IO 能力（FreeCAD 等同样使用 `.brp`/BREP 序列化）。但参数别名名如 `exportBin`/`importBin` 是 CQ/brepjs 风格，不放进 `cad` 脚本面。

**已核实现状与纠错**：
- `exportBrep`（`api/export-brep.ts`）**已经是 `defineOp`**（第 62 行），`brep(solid)` 直接返回 `api.toBREP(...)` 字符串，并带 `hostGate('exportBrep', ['node'])` 与 `hostGate('exportBrep', ..., 'non-geometry')` 类导出包装（实现时保留现有门禁调用原样，不绕过）；`cad` 脚本符号表中已有 `exportBrep`。
- `import_brep`（`api/import-brep.ts`）也是 `defineOp`，当前 `brep(data)` 只接受 `{ asset: string }` 并读取资产文本后 `fromBREP`；`cad` 脚本符号表中已有 `import_brep`，**没有 `importBrep` 或 `importBin`**。
- `occt-wasm` 公开实例方法 `toBREPBinary(shape): Uint8Array` 与 `fromBREPBinary(bytes): ShapeHandle`（`dist/index.d.ts:164,417` 附近已核对存在）。

**契约扩展（只扩这两个已存在的 op）**：

```ts
// 1) exportBrep：options 可选，默认行为完全不变
exportBrep(solid: Shape, options?: { binary?: boolean }): string | Uint8Array
// binary 缺省/false → 返回 ASCII BREP string（与现状一致）
// binary: true → 返回 Uint8Array（toBREPBinary）

// 2) import_brep：三种互斥输入形态（asset 为现有标准形态）
import_brep(input: { asset: string } | { text: string } | { data: Uint8Array }): Shape
```

**实现要点**：
1. `exportBrep`（手写 `defineOp`）：
   - 参数签名改为 `brep(solid: Shape, options?: { binary?: boolean })`，把 `'options'` 加入 `argNames`（或在现有 `argNames` 尾部追加，保持第 1 位 `solid` 不变），按该手写 `defineOp` 现有结构同步 `argKeys: ['binary']` 与 `schema: { binary: 'boolean?' }`（参照 `shell.ts` 手写 `argKeys`/`schema` 的确切写法）。保留现有 `hostGate`（仅 `'node'`）与现有非 Shape 返回值门禁。
   - `binary !== true` 走原 `toBREP` 逻辑返回 `string`；`binary === true` 调 `getOcctKernel().toBREPBinary(brepHandleOf(solid))` 返回 `Uint8Array`（或 L1 若已有 `toBREPBinary` 则走 L1，先核对 L1 `BrepEngineApi`；`engines` 门禁若现有 `exportBrep` 未显式声明或声明了特定引擎，保持其平台声明策略并跑引擎门禁测试）。
   - `options.binary` 非 boolean 时抛参数校验错。
2. `import_brep`（`api/import-brep.ts`）：
   - `params` 从 `data`（现有入参变量名）读取对象：检查 `{ asset }`、`{ text }`、`{ data }` **三者必须恰好存在一个**；多于一个或一个都没有时抛 `E_BREP_IMPORT_INPUT`。
   - `{ asset }` 分支完全走原有资产读取代码不变（沿用现有 `hostGate` 或资产端口读取方式）。
   - `{ text }`：校验 `typeof text === 'string' && text.trim().length > 0`，调 `getOcctKernel().fromBREP(text)`（`fromBREP` 走原解析路径；若现有 asset 分支用的是 L1 `fromBrep` 或封装辅助，优先复用同一字符串解析辅助函数保证一致）。
   - `{ data }`：校验 `data instanceof Uint8Array && data.byteLength > 0`，调 `getOcctKernel().fromBREPBinary(data)` 得到新 `BrepHandle`，再用 `solidToShape`（或现有 `import-brep` asset 分支把 handle 包成 `Shape` 的同一辅助函数）包装为 `Shape` 返回。若解析抛异常或返回空/无效 handle，转成带明确原因的错误返回，不泄露未包装句柄。
   - `import_brep` 的 `argNames` 保持单参数名（例如 `'input'` 或现有名称，**不改动参数槽名以免破坏 `import_brep({ asset: ... })` 的 key-value 解析**——先读 `import-brep.ts` 的 `argNames`/`schema`/`resolveArgs` 具体键名：若其参数键名是 `source`/`data`/`input`，保持同名；调用形式 `cad.import_brep({ text: ... })` 要求脚本位置参数直接收 `{ text }` 对象，若现有 `defineOp` 用 `argKeys` 解构了第一位置参数对象，则必须同时允许 `{ text }`/`{ data }` 透传到 `brep` 函数。实现时对照 `shell.ts` 位置参数+options 与 `import-brep.ts` 单对象参数的实际 `resolveArgs` 行为写一条验证测试确认）。
3. CQ 库内的 `exportBin`/`importBin` 只是 `faijs-cadquery` 包内部 TS 函数（不进 faijs）：
   - `exportBin(s)` = `cad.exportBrep(s, { binary: true })`
   - `importBin(bytes)` = `cad.import_brep({ data: bytes })`
4. JSDoc 纪律：
   - `exportBrep` 标准示例展示常用文本导出与二进制导出（两个不同合法能力的明确示例可以写，但不要写 `@deprecated` 或历史别名说明）。
   - `import_brep` JSDoc 以 `{ asset }` 为主要示例，并用一句话说明支持 `{ text }`（内存中的 BREP 字符串）与 `{ data }`（BREP 二进制字节数组）输入形式——这三种是不同数据来源的并列正式形态，不是历史别名；JSDoc 中绝不提 CQ `exportBin`/`importBin` 名称。
   - hostGate 保持 `'node'`：浏览器/worker 宿主如需内存 BREP 解析，作为独立宿主门禁议题另行提案，本方案不放宽。

**明确不做**：不在 `cad` 新增 `exportBin`、`importBin`、`importBrep` 符号；不改成非 `defineOp` 的普通函数绕过门禁；不加 `name?: string` 之类 Workplane 标签位置参数（标签由 CQ Workplane 对象自己持有）。

**验收测试**（扩展 `packages/core/test/api/import-export-brep.test.ts` 或新建测试）：
- 往返：实体 `s` 分别走 `cad.exportBrep(s)` → `cad.import_brep({ text })` 和 `cad.exportBrep(s, { binary: true })` → `cad.import_brep({ data })`，导入结果与原实体 `isSameShape`（或体积、面数、bbox 完全一致且 `isValid` 为 true）。
- 默认兼容：`import_brep({ asset: ... })` 既有 fixture 测试原样通过；`cad.exportBrep(s)` 默认返回 `string`。
- API coverage L2：`options.binary` true/false/省略均覆盖。
- 负向与宿主门禁：同时传 `{ text, data }`、空对象、空字符串、空 `Uint8Array`、`binary: 'yes'` 均抛明确错误；在非 node `hostEnv` 模拟下仍触发既有 hostGate 拒绝（spy 控制台）。

---

### 4.7 F7：`extrude` 受控支持 `both + upTo('next'|'last')` 与 taper 探针（不改 `draftPrism.paramDims`）

**目标与归属依据**：对称双向拉伸到邻近面/最后面是常见 CAD 拉伸语义（SolidWorks/FreeCAD/CQ 均有双向到目标）。但仅开放规则清晰的目标类型；CQ `taper` 与 `LocOpe_DPrism` 的差异先探明，不凭猜测乱改参数维度或内核。

**已核实现状与纠错**：
- `extrude.ts:205` 拒绝 `both` 与 `upTo`/`backwardLength`/`through` 组合；`up-to.ts:250-285` 已实现 `'next'`/`'last'` 的面列表解析（沿光线相交面过滤，按距离排序）。
- 上游 CQ `_extrude` 的 `both` 语义：数值距离时分别沿 `+eDir`、`-eDir` 各拉伸后 `fuse`（对称于基面）；`upToFace` 为 `'next'`（对应 CQ 枚举 index 0）或 `'last'`（index -1）时，`getFacesList` 分别在 `+eDir` 和 `-eDir` 方向收集目标面列表并各自取 `limitFace`/`limitFace2`；`both=True` 时若**任一方向**没有候选面会报错。且 CQ 对 `'next'` 有特殊处理：若轮廓中心在基体内部（`isInside`）且为加料拉伸，`upToFace` 从 0 递增为 1（即跳过起点所在的面、取真正穿出基体的下一面）。
- **`draftPrism.paramDims` 旧稿依据错误，本方案不改 `paramDims`**：
  - `paramDims` 是静态量纲检查元数据，不会把 `direction` 向量乘以标量缩放因子；且手写 `draftPrism` 没有 `argNames`/`slotMap`，位置参数当前也不进 `checkDim` 的位置参数检查。
  - `direction` 的分量若模长代表挤出距离，本身就是长度量纲向量，把 `'length'` 改成 `'plain'` 反而会把它声明成无量纲。
  - `draftPrismBrep` 在 `solid-offset/index.ts:86` 已有 `const a = angleRad ?? 0`，运行时本来就默认 0。
  - 已安装的 `draftPrism` C++ 实现走的是 `BRepPrimAPI_MakePrism` 直线棱柱 + `BRepOffsetAPI_DraftAngle` 拔模（**不是 `MakeDraft`**，更不是 `LocOpe_DPrism`），且 C++ 把中性面放在 **bbox 中点**（`occt-wasm` `generated/kernel.cpp:2545-2556`），所以半高以上和以下的拔模角部行为与以底面为中性面的 CQ `taper` 不同。

**`extrude` 契约扩展**：

```ts
// 允许的新组合：
// 1) 数值长度 both：沿用现有 both:true + 数值 length（±|length| 对称，既有行为不动）
// 2) upTo 为 'next' 或 'last' 时允许 both:true：
cad.extrude(face, lengthOrVec, { upTo: 'next', both: true })
cad.extrude(face, lengthOrVec, { upTo: 'last', both: true })
// 仍拒绝：both + upTo(显式 Face 或 Face 选择器)（本轮不做，报明确参数错误）
//         both + backwardUpTo / backwardLength / through（继续互斥）
```

**实现要点（`extrude` 双向到面）**：
1. 参数门禁 `assertExtrudeOptions`：仅当 `both === true` 且 `upTo` 严格等于 `'next'` 或 `'last'`（字符串）时放行该组合；`both:true, upTo:<Face 或普通 selector 字符串>` 抛 `E_EXTRUDE_BAD_OPTIONS`（错误消息说明 `both` 当前只支持数值长度、`'next'` 或 `'last'`）。`both` 与 `backwardUpTo`/`backwardLength`/`through` 继续互斥。JSDoc 同步写明支持矩阵，不写含糊的“尽量支持”。
2. 执行逻辑（在 `extrude` 的 `brep` 分支内部，句柄级操作）：
   - 沿 `+normal` 方向用 `upTo` 现有解析辅助求 `+` 侧目标面（对 `'next'`：若起点轮廓中心位于基体内部则跳过第 1 个候选取下一面——需通过参数或内部调用选项把 `isInside` 判断传进去，仅作用于 `both` 分支或经探针确认对所有 `'next'` 都是正确预期；若为缩小改动面，只在 `both` 分支实现跳过逻辑并在 JSDoc 写明，避免改变已验收的单向 `'next'` 行为）。
   - 若 `+` 侧找不到目标面：释放临时句柄并抛明确错误（如 `E_UPTO_NO_TARGET`），不静默退化为固定长度拉伸。
   - 沿 `-normal` 方向用同一规则求 `-` 侧目标面；找不到同样抛错并释放已产生的临时句柄。
   - 以输入 `face`（平面轮廓面）分别向两侧生成棱柱 `posSolid`、`negSolid`（复用 `up-to.ts` 内现有的面到目标面拉伸原语，保证与单向 `upTo` 相同的算法和高度计算），再句柄级 `fused = kernel.fuse(posSolid, negSolid)`。两侧共享基面，布尔 fuse 成一个实体；对 `fused` 结果可调用现有 `simplify`/`unifySameDomain`（仅当原 `extrude` 的 clean 默认策略如此，保持一致）并在 `finally` 释放 `posSolid`、`negSolid` 及中间句柄。
   - 若 `extrude` 支持 `combine: 'cut'` 语境（作为切割工具的双向棱柱），确认返回的双向拉伸结果同样能被现有 `cut` 路径消费（不自动改 `combine` 语义）。
3. 更新 `up-to.ts:261` 或 `extrude` 相关注释前先跑单向 `'next'` 探针：确认现有光线求交排序到底跳没跳过起点面，让注释和代码一致（不在注释里写未经测试断言的“现状”）。

**taper 纯 faijs 组合探针（一次性探针，不进默认测试，也不改 `draftPrism`）**：
- 在临时探针脚本中测试组合：`cad.extrude(baseFace, height)` 得直柱 → 选出侧面集合（用现有选择器或几何法向判定非顶底面）→ 调 `cad.draft(solid, angleRad, { neutralPlane: <底面 FaceRef/选择器>, faces: <侧面选择器> })`（以 `api/draft.ts` 当前真实参数名为准）。
- 测量拔模后实体顶面尺寸是否等于 `bottom - 2*height*tan(angle)`（或按法向约定符号）、中性面（底面）轮廓是否保持不变。
- 结论写入本方案后续验证记录或上游总计划：`cad.draft` 组合若满足 `LocOpe_DPrism` 对称拔模效果，则在 CQ 库内把 `taper` 实现为 `extrude + draft` 组合，**faijs 仍不需要改 `draftPrism`**；若该组合也不满足，再将 `LocOpe_DPrism` 保留在阻塞表并附最小复现。

**明确不做**：不改 `draftPrism.paramDims` 的 `direction` 值；不加 `draftPrism` 多余默认参数改动；不开放语义含糊的 `both + 显式 Face`；不在 faijs 加 CQ `taper` 参数别名（除非 `extrude + draft` 探针证明足够，也是在 CQ 侧组合）。

**验收测试**（扩展 `packages/core/test/api/extrude-up-to.test.ts`）：
- `both: true, upTo: 'next'`：基体轮廓位于两平行目标面之间的实体上，向两侧各拉伸到最近穿出面，结果为一个连通 solid，bbox 上下边界分别等于两侧目标面坐标，`isValid` 为 true。
- `both: true, upTo: 'last'`：正反向均到达各自方向最远处目标面，与分别单向拉伸再 fuse 的体积相等（容差内）。
- 单向某侧无目标面（如孤立平面无 `-Z` 阻挡体）：抛明确错误码，不返回半侧拉伸结果。
- `both + 显式 Face` 选择器、`both + backwardUpTo` 仍抛参数错误（回归断言）。
- `draftPrism` 现有测试原样全绿（证明未改 `paramDims` 未引入回归）；taper 组合探针结论以一段测试代码形式留存（若探针结论为“组合可行”，将 `extrude + draft` 的对称拔模尺寸断言保留为正式测试）。

---

### 4.8 F8：`sweepRaw` Pappus 守卫对非等截面/非平面支撑模式正确跳过

**目标与归属依据**：Pappus 体积校验只是 faijs 用来发现截面塌陷/朝向错误的内部保护性启发式，不应把合法的辅助脊柱扫掠或支撑面扫掠误判为 bug。属于现有 op 内部正确性修正，无 API 变更。

**已核实现状**：
- `api/sweep-advanced.ts:161` 当前为 `const guard = !(opts?.law !== undefined && opts.law !== 'none')`，即**已经**跳过了 `law` 非 `'none'` 的情形；但 `orientation: 'auxiliary'`、`auxSpine` 引导线、`support` 支撑面模式下，截面沿引导线缩放或随支撑面倾转，体积不再满足简单 `截面积 × 脊柱弧长` 公式（代码第 199–205 行对每个环分别计算 `areaOfProfileWire * spineLen` 并比对体积相对偏差）。
- `SweepOrientation` 取值为 `'fixed' | 'frenet' | 'fixedUp' | 'auxiliary'`（`sweep-advanced.ts:56`），JSDoc 注明 `orientation` 默认走内核缺省；`coreSweep` 会根据选项决定走 `sweepPipeShell` 还是 `sweepFull`（需保证修正守卫不影响正常固定截面模式的塌陷检测）。

**实现要点**：
1. 把第 161 行守卫条件精确改为（逻辑等价于“仅普通等截面扫掠启用 Pappus 守卫”）：

   ```ts
   const guard =
     (opts?.law === undefined || opts.law === 'none') &&
     opts?.orientation !== 'auxiliary' &&
     opts?.auxSpine === undefined &&
     opts?.support === undefined
   ```

   **严禁**写成 `opts.law !== undefined` 而漏掉 `opts.law !== 'none'`（否则显式传 `law: 'none'` 会误跳过守卫）。
2. 核查 `coreSweep` 实际执行分支：如果调用方传了 `auxSpine`/`support` 但由于选项组合实际落入了不走对应模式的 `sweepPipeShell` 分支，守卫应依据**实际生效的扫掠模式**或 `coreSweep` 暴露的模式判定，而不是只看 `opts` 原字段（实现时加一个小型纯函数 `shouldApplyPappusGuard(opts, resolvedMode)` 便于单测）。
3. 关于 `'fixed'`/`'fixedUp'` 在弯曲脊柱上是否满足 `A×L`：用一段圆弧脊柱（非直线的 G1 圆弧）+ 小矩形截面做一次性探针测试 `coreSweep` 实际体积与 `A*L` 的偏差。若偏差同样大（例如截面未垂直于切线导致斜截体积偏差），把实际触发非 Pappus 几何的 `'fixed'`/`'fixedUp'` 条件一并纳入守卫跳过条件并在注释写明原因；若偏差很小（截面仍垂直脊柱），保持守卫不动。用探针数据决定，不凭模式名字猜测。
4. 更新 `sweepRaw` 内部注释：说明守卫只对“截面面积沿脊柱近似不变的等截面扫掠”成立；`law !== 'none'`、`auxiliary`/`auxSpine`、`support`（以及探针证实必要的固定朝向弯曲脊柱模式）不应用该体积恒等式拦截。

**明确不做**：不加 CQ 专用参数；不放宽非 Pappus 模式下对 `sweep` 自身返回空句柄/非有效 BREP 的既有错误检查；Pappus 守卫失败原有的错误码与提示保持不变。

**验收测试**（扩展 `packages/core/test/api/sweep-raw.test.ts` 或新建 `sweep-pappus-guard.test.ts`）：
- 正向：用 90° 圆弧脊柱配 `auxSpine` 或 `orientation: 'auxiliary'`（截面在辅助脊柱模式下可合法缩放）构造一组体积明显偏离 `A*L` 但能正常扫掠的实例，断言 `sweepRaw` 成功返回有效实体、不抛 Pappus 错误。
- `support` 支撑面模式实例：断言不再被 Pappus 启发式误杀。
- 回归：普通直柱/简单圆管（无 law、无 auxSpine、无 support）的 Pappus 计算路径仍工作；`law: 'none'` 显式传入时守卫仍开启（可构造一个真实触发塌陷的斜接/变换截面用例验证仍报错，确认没有误关守卫）。
- `law: 'linear'` 带 `lawLength` 继续正常工作。

---

### 4.9 F9：`unifySameDomain` 支持 `kinds: 'all'`（不新增 `clean`）

**目标与归属依据**：按面/边同域合并时允许一次性合并所有曲面类型，是通用拓扑清理需求。至于合并哪些类型的策略选择通过现有 `kinds` 参数表达，不为 CQ 单独造 `clean` op。

**已核实现状与事实校正**：
- `api/feature-repair.ts:199-228`：`kinds` 默认 `['plane']`；`allowed` 集合只有 `['plane','cylinder','cone','sphere','torus','bspline']`（第 202 行）；先 `kernel.unifySameDomain(solid)` 做无差别合并，再用 `faceTypeCounts`（第 169–176 行，`String(kernel.surfaceType(f)).toLowerCase()`）统计合并前后各曲面类型面数，若不在 `kinds` 白名单中的类型面数变了就报 `E_UNIFY_INVALID`（或 `onInvalid: 'fallback'` 时释放 unified 并返回原输入）。
- **底层事实**：`kernel.simplify` 与 `kernel.unifySameDomain` 在 `occt-wasm` 5.28.0 的 C++ 实现里**调用的是同一个 `ShapeUpgrade_UnifySameDomain`**（`kernel.cpp:2383-2385` 与 `unifySameDomain` 内部同源），两者在 faijs 的差别只在 op 包装层：`simplify`（`healingFns.ts#simplifyBrep`）直接返回 `kernel.simplify` 结果、不做曲面类型计数守卫；`unifySameDomain` 额外包了 `kinds` 类型白名单守卫、`validate` 和 `onInvalid`。旧稿把 `simplify` 描述成另一种 relaxed `ShapeUpgrade` 变体不准确，应改正。

**契约扩展**：

```ts
interface UnifySameDomainOptions {
  kinds?: Array<'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'bspline' | 'bezier' | 'offset' | 'other'> | 'all'
  validate?: boolean
  onInvalid?: 'throw' | 'fallback'
}
// kinds 默认仍为 ['plane']（与现状完全一致）
// 支持 kinds: 'all'（字符串形式），以及把完整类型列表数组传给 kinds 两种写法
```

**实现要点**：
1. 类型校验：若 `kinds === 'all'`，`isAll = true`；若 `Array.isArray(kinds)`，每个元素必须在扩展后的 `allowed` 集合内（加入 `'bezier'`、`'offset'`、`'other'`，这些字符串与 `kernel.surfaceType` 转小写后的可能输出对齐——先核对内核 `surfaceType` 对 Bezier/Offset/Other 的实际返回字符串拼写并补入测试覆盖）；其他值（如 `kinds: 'planes'` 或数字）抛 `E_UNIFY_BAD_KIND`。
2. 守卫循环调整：
   - `kinds === 'all'` 时直接跳过 `for (const [type, n] of before)` 的类型面数变化检查（`violation` 保持 `undefined`），不做任何枚举遗漏限制。
   - `kinds` 为数组时保持现有白名单逻辑不变（默认 `['plane']` 不会意外合并圆柱面，否则返回 `onInvalid` 指定行为）。
   - `validate` 与 `onInvalid` 逻辑保持原样；`unified` 被释放后返回原 `input` 的 fallback 分支不释放 `input`；`faceTypeCounts` 中 `getSubShapes` 的子面句柄在统计后补释放（修掉现有循环未 release 的小泄漏）。
3. JSDoc：更新 `@param params.kinds` 标准说明（列出可用曲面类型及 `'all'`），给一个用 `kinds: 'all'` 合并完整同域面的 `@example`；不把 `clean` 写进 JSDoc。

**明确不做**：不把 `cad.clean` 加进 `cad` 或符号表；不把 `kinds` 默认值从 `['plane']` 改成 `'all'`（避免破坏现有行为）；不删 `simplify` op（它已经在脚本面，CQ `cleanShapes` 直接调它即可）。

**验收测试**（扩展 `packages/core/test/api/feature-repair.test.ts`）：
- 在同时含可合并平面碎片与圆柱面碎片（被分割线切开的圆柱）的实体上：`kinds: 'all'` 合并后两类同域碎片都减少且 `isValid`；对比 `kinds: ['plane']` 在默认 `onInvalid:'throw'` 下因圆柱面数变化触发 `E_UNIFY_INVALID`（spy 控制台），证明 `'all'` 与默认数组确实不同。
- `kinds: ['plane', 'cylinder']` 正常合并且通过白名单检查；非法 `kinds: 'bad'` 或 `kinds: ['bogus']` 抛 `E_UNIFY_BAD_KIND`。
- `onInvalid: 'fallback'` 在默认数组触发违例时返回原输入实体且句柄无泄漏。
- CQ 侧对照测试（在 `faijs-cadquery` 仓库）：`cleanShapes` 改调 `cad.simplify` 或 `cad.unifySameDomain(s, { kinds: 'all' })` 后与基准几何 parity 达标（不在 faijs 仓改 CQ 测试文件）。

---

### 4.10 F10：`sewAndSolidify` 实体定向/有效性条件修复

**目标与归属依据**：用缝合后的闭合壳体生成有效且正体积定向的实体是通用 BREP 能力，不是 CQ 私有概念。但前提是先用最小复现确认是 faijs 包装缺失 `ShapeFix_Solid` 还是特定退化输入本身的问题。

**已核实现状**：
- `occt-wasm` C++ `sewAndSolidify`（`generated/kernel.cpp:3630-3650`）：`BRepBuilderAPI_Sewing` 后仅当 `sewn.ShapeType() == TopAbs_SHELL` 时才 `BRepBuilderAPI_MakeSolid` 并 `Build()`，**不做壳定向修正（不调 `ShapeFix_Solid`）**；若 `sewn` 返回的是包含单个壳的 `TopAbs_COMPOUND`（OCCT Sewing 常见行为），甚至不会进入 `MakeSolid` 分支而直接返回壳/Compound。
- faijs 包装在 `api/feature-repair.ts`（`sewAndSolidify` op，使用 `adopt` 管理结果）。L1 `BrepEngineApi` 已有 `healSolid(shape, tolerance?)`（`ShapeFix_Solid`）与 `fixShape(shape)`（`ShapeFix_Shape`）。

**实施前置最小探针（先于写修复代码）**：
- 构造一个已知 `isValid` 或可通过 `MakeSolid` 成体的闭合多面壳，包含导致凹面朝向翻转/reflex 顶点的面组合，检查 `sewAndSolidify` 直接返回值的：
  1) `shapeType` 是否为 `'solid'`；
  2) 体积是否为正、`isValid` 是否为 true；
  3) 每块面外法向是否指向实体外部（抽 3–5 个面中心外偏 `1e-3` 与内偏 `1e-3` 点用 `isInside` 或点分类测试判断内外方向）。

**实现要点（按探针结果二选一，不盲目全量修）**：
1. 若直接产物 `shapeType !== 'solid'` 但内部含唯一闭合 Shell：在 faijs `sewAndSolidify` 的 `brep` 实现内先用现有拓扑转换/提取壳句柄，经 L1 或内核构造 Solid 句柄（保持中立 op 语义：若 `sewAndSolidify` 声明 `engines: ['occt']` 则调 OCCT L1 能力；若为中立 op 则同步 L1 契约），再进入下一步有效性检查。
2. 对已经是 `solid` 的产物：
   - 若 `!kernel.isValid(h)` 或实体体积为负（符号反向）：调用 L1 `kernel.healSolid(h, tolerance)`（`ShapeFix_Solid` 负责定向和 Solid 级修复）修正；若 `healSolid` 返回的是**新句柄**，在 `try/finally` 中释放被替换的旧临时结果句柄（输入原壳句柄是借用的不释放）；若返回原句柄则不重复释放。
   - **不要对所有本来 `isValid` 且体积为正的实体无脑串 `fixShape`/`healSolid`**：全量 ShapeFix 可能重排边/拆分面导致 `roleTable`/拓扑映射改变。正常路径保持零额外修复，结果句柄仍走现有 `adopt` 与命名登记。
3. 若探针证明问题来自 `sew` 本身未闭合（而非定向）：如实把结论归入 `sew`/输入质量前置条件，不在 `sewAndSolidify` 里用不断加大容差掩盖；可在 JSDoc 写明 `tolerance` 是缝合容差，非自动几何再造。

**明确不做**：不在 `sewAndSolidify` 外再套一个新的 CQ 组合 op；不改变默认缝合容差；不吞掉修复后仍无效的错误（修复后仍无效则返回明确 `err`/错误码并释放临时句柄）。

**验收测试**（扩展 `packages/core/test/api/feature-repair.test.ts` 或独立 `sew-solidify-orientation.test.ts`）：
- 最小复现的翻转壳输入：修复后 `sewAndSolidify` 返回 `solid`，`isValid` 为 true，体积为正，外法向抽样全部指向外部。
- 正常盒子壳体输入：面数、体积与输入完全一致（证明正常路径未被全量 ShapeFix 改写拓扑）。
- 不可成体的开口壳（非闭合壳）：不产出伪 solid，按既有错误路径抛明确错误。

---

### 4.11 F11：`evolution` 字段覆盖补齐（先探针后改，不虚标精确映射）

**目标与归属依据**：faijs 统一持有权威拓扑演化（`evolution`/`faceEvolution`/`roleTable`），上层应用不得自造拓扑映射。补齐 `imprint` 与部分 `edges` 的 `generated` 映射属通用内部数据契约完善，不涉及 AI 脚本面签名变化。

**已核实现状**：
- 主要映射集中在 `packages/core/src/brep/face-evolution.ts`（含 `shellWithHashEvolution`、`decodeEvolution`、`fuseAll` 演化、extrude/draft/fillet 等演化），另有 `topology/evolution.ts`、`api/internal/brep-history.ts`。
- 上游测试报告缺口集中在：`imprint` 演化字段部分类型缺失、若干历史算子的 `edges.generated` 映射为空或未填充（详细条目编号由上游总计划对应清单维护，实施前按清单逐项核对当前 HEAD 是否仍存在，已落地的不要重复改）。

**实施要点**：
1. **前置核对**：读取上游总计划的 evolution 明细与当前 HEAD 对应测试，把剩余真正未覆盖的字段列成表（算子名 × 期望 `evolution` 字段 × 当前实际返回 × 失败最小脚本），避免按已过期清单重复施工。
2. 只使用 OCCT 内核已有 `BRepAlgoAPI`/`BRepPrimAPI` history（`Generated`/`Modified`/`IsDeleted`）或 faijs 已有的 `recordBrepHistory`/`faceEvolution` 机制补齐真实来源的映射：
   - 若 `edges.generated` 可从内核已有 `Generated` 历史直接解码（或从已构造的面-边拓扑包含关系按确定规则派生且无歧义），按现有 `decodeHashEvolution` 的规范实现。
   - 若某类边在 OCCT 中没有直接 `Generated` 报告（例如某些缝合/布尔边界由多段交线合成），只能给出有明确依据的近似映射并标记非 `exact` 置信度，或如实说明不支持原因；**严禁把 `modified` 填进 `generated` 或伪造全量一对一映射冒充 `exact`**（用户与上游红线：拓扑必须来自 faijs 且真实）。
3. 共享函数（如 `extrudeWithHistory`、fuse 映射）改动面较大，优先在局部缺口函数内补齐，控制对既有 `roleTable`/命名回归的影响面。

**验收测试**（放入对应 `packages/core/test/topology/*evolution*.test.ts`）：
- 对清单中的每个缺口算子各写一条确定性测试（`beforeAll` 内 `await initOcctWasm()`，两次独立运行结果一致）：断言补齐后的 `evolution` 字段非空/映射目标句柄均属于输出实体、与 `roleTable` 一致，且不污染无关字段。
- 跑既有拓扑/命名/角色矩阵测试无回归。

---

### 4.12 F12：楔形台体 `wedgeFrustum`——**移出 faijs，CQ 库内组合实现**

**明确结论**：**faijs 零改动，不新增 `wedgeFrustum`、`wedgeBlock` 或任何 wedge 类新 op。**

理由（与用户原则一致）：
- `occt-wasm` 5.28.0 没有公开 `makeWedge` 方法；faijs 现有的 `cad.wedge` 是三角楔原语，与四棱台楔块不同。
- 四棱台楔块用两个矩形截面 Wire 做 ruled `loft` 即可构造；CQ 库内现有的 `wedge` 实现（`faijs-cadquery/src/workplane.ts` 约 1935–2018 行）本来就已经是用矩形 Wire + `loft` 构造并通过了几何 parity 的，根本不需要 faijs 再暴露一层 7 个位置参数的专用原语。
- `loft` 配合 `rect`/线框构造器已是 `cad` 正式能力，AI 在 faijs 脚本中也能直接用现有多截面放样表达。

CQ 库侧要求（不在 faijs 仓执行，仅作归属交代）：
- CQ `wedge(dx, dy, dz, xmin, zmin, xmax, zmax)` 参数换算为底面/顶面两个矩形四个角点坐标（坐标系与基面原点、`centered` 参数约定一致），调用现有 `cad.loft`（传 `ruled: true` 或 CQ 侧对应的现有 ruled 放样入口）生成实体。
- 保留退化到尖点的特殊情况处理（若顶面矩形退化为线段/点，沿用 CQ 侧已有的 `loftWithVertices` 或分段 loft 兼容逻辑，不为退化边界在 faijs 新增原语）。
- 验收：在 `faijs-cadquery` 仓跑 CQ `wedge` 既有 parity 用例（含普通四棱台与偏置顶面），不依赖 faijs 新版本。

---

### 4.13 F13：`faceOn` 多面/compound 展开——**移出 faijs，CQ 适配层预展开**

**明确结论**：**faijs 零改动，不修改 `packages/core/src/api/wire-on.ts`。**

理由：
- `faceOnBrep`（`wire-on.ts:210-235`）的 `faces` 参数**本身就已支持 `Shape | Shape[]`**（内部 `asList` 处理单值或数组，返回 1 个映射面时返回 Face、多个时返回 Compound），所以数组输入支持已经落地。
- 对 `faces` 传 Compound 时自动展开为多个面再逐个 UV 映射，本质上只是入参预处理循环；CQ 库当前的 `faceOn` 入口本来就在调 faijs 前先展开所有 face（上游总计划归属表亦确认“入口先展开所有 face，再调 faijsFaceOn”）。为这点便利去改 `wire-on.ts` 属于不必要扩大 faijs 面。
- `faceOn` 的已知阻塞是**精确 UV p-curve 投影（`GeomAPI_ProjectPointOnSurf`）**，多面展开并不能解决该精度阻塞，不应把两件事混在一起给 AI 造成“已支持精确投影”的错觉。

CQ 库侧要求（归属交代）：
- CQ `faceOn` 适配层在调 `cad.faceOn(host, faces)` 前统一把 `faces` 中的 Compound/Shell 用现有 `cad` 子形状查询或 CQ 自身 face 列表展开成平面目标 `Face` 数组，再传入现有 `faceOn`。
- JSDoc/文档层面若用户直接调 `cad.faceOn`，faijs 现有说明保持不变；精确 p-curve 缺口继续列在阻塞表中。

---

### 4.14 F14：`PointInPlane` 约束异常——先最小复现归因，确认 faijs 侧 bug 再修

**目标与归属**：装配约束求解的通用几何计算若在 faijs 侧出错，属于 faijs 内部 bug 修复；若只是 CQ 适配层把构造几何坐标/法向方向传错，则在 CQ 侧修参数转换。**不新增任何脚本 API、不改脚本签名。**

**实施要点**：
1. 在最小可复现脚本中用 faijs 原生构造直接摆一个已知几何关系的平面与点（例如底面为 XY 平面、z = 5 的点），调用 faijs 求解器对应的 PointInPlane 约束入口（不经 CQ `Constraint` 类包装）跑求解。
2. 判据：
   - 若 faijs 原生最小复现得到正确解（点落在平面上、残差 `≈ 0`、无异常），则问题在 CQ 适配层对 Plane 原点/法向或 `param` 偏移方向的转换——记录结论交 CQ 侧修复，**本方案 faijs 代码零改动**。
   - 若 faijs 原生最小复现也报错、发散或把点放到错误一侧：定位到 `packages/core` 内具体约束残差计算或雅可比求解位置（先出全局候选点清单：坐标系定义、法向符号、offset 量纲、约束权重/残差雅可比符号，再单点定位，遵守 AGENTS 禁止钻牛角尖规则），做最小修复并补回归测试。
3. 遵循根规则：长任务或累计改动先 commit 再修该 bug（若发生在实施中段），修复代码单独 commit。

**验收测试**：只有确认 faijs 侧有 bug 时才新增 `packages/core/test/sketch/point-in-plane-regression.test.ts`（文件名按实际求解器所在目录放），测试点距平面距离 `< 1e-7`，且不新增 `.skip`。

**落地结论**：faijs 原生 `solveAssembly(..., { solver: 'global' })` 最小复现收敛且约束残差 ~1e-21，点位满足 x=0.5、z=3.5，y 为自由自由度；faijs 零改动，归因见 [2026-12-25-point-in-plane-assembly-attribution.md](../analysis/2026-12-25-point-in-plane-assembly-attribution.md)。

---

### 4.15 F15：loft 带孔与 `cutThruAll` 组合——仅做探针归因，CQ 组合不进 faijs

**目标与归属**：
- `cutThruAll` 是 CQ Workplane 的“双向穿透切割”便利方法，其它 CAD 脚本面可以直接 `cut` 或由 `extrude` 双向完成后布尔减。这类组合**在 CQ 库内用现有 `cad.extrude` / `cad.cut` 组合**，faijs 不新增 `cutThruAll` op。
- 如果 CQ 在组合 `loft`（带内孔轮廓）或 `cut` 时触发了几何错误或布尔失败，先用 faijs 原生最小脚本复现，确认是 faijs `loft`/`cut` 的 bug 还是 CQ 传参/线框方向问题。

**实施要点**：
1. 复现 A（带孔 `loft`）：在 faijs 脚本面直接用现有的带孔截面表达（若 `loft` 当前接受外环 + 内环 wire 列表或截面 Face 列表，按其现有签名构造两组外方内圆截面），检查生成实体体积是否为 `(A外 - A内) × 高度`（或按 taper 线性缩放）、孔道是否贯通。
2. 复现 B（`cutThruAll` 组合）：用 `cad.extrude` 在 `both: true` 下按足以穿透的最大厚度（或双向 `upTo:'last'`）生成切割工具，再 `cad.cut(base, tool)`，检查目标孔贯穿且基体外部残留正确。
3. 归因分支：
   - 若 faijs 原生复现正常：把对应调用配方写进给 CQ 侧的结论说明，由 CQ 适配层采用该组合；faijs 代码不改。
   - 若证实 faijs `loft`/`cut` 内部 bug：只针对复现点做最小修复，不扩张新 API；保留回归测试。
4. 测试卫生：探针脚本一次性运行确认；若某场景属于当前内核客观限制短期不修，**不新增未登记的 `.skip`**（把探针结论记录进 `docs/analysis/` 或上游台账，正式测试只写当前确定可通过的断言）。

**落地结论**：`cutThruAll` 用 `both:true + upTo:'last'` extrude 后 cut 体积正确；带孔 loft 用 `loft(outer) − loft(inner)` 组合体积正确；Face 截面单次 loft 仅取外环为既有文档口径，faijs 不新增 op。结论与配方见 [2026-12-25-loft-hole-and-cutthruall-probe.md](../analysis/2026-12-25-loft-hole-and-cutthruall-probe.md)，回归见 `packages/core/test/api/loft-hole-and-cutthruall-composition.test.ts`。

---

## 5. 开发波次与提交顺序

每个波次内部先写失败测试（对行为扩展而言），实现通过后立即跑目标测试、受影响邻接测试与静态门禁，全绿后才提交并推送。严禁通过跑 CI 找 bug。

**每波次通用前置与验证命令**（在 faijs 仓根执行）：
```bash
git pull --rebase gitcode main
# 1. 先跑本波次新增/修改的测试文件（vitest 路径按实际包目录执行）
npx vitest run <本波次测试文件...>
# 2. 单独跑邻接受影响测试（shell/role/naming、fillet/chamfer、healing/wire、export/import、extrude/up-to、sweep、feature-repair）
# 3. 静态门禁
node scripts/check-op-dims.mjs
node scripts/check-lockstep.mjs
npm run lint
npm run typecheck
# 4. 文档与 API 覆盖
npm run doc-sync
npx tsx scripts/check-api-test-coverage.ts --package=packages/core
```

提交纪律：
- 每个 F 项或每个独立可验证小组单独成 commit（英文 conventional commits，如 `feat(api): add fillSurface op with full MakeFilling options`、`feat(api): support joinType and outward in shell`）。
- 代码与对应 JSDoc/生成物/文档更新在同一 commit，不单开 docs commit；生成文件只由脚本产出。
- 推送：`git pull --rebase gitcode main` 后推送 gitcode 与 github（`git push gitcode main && git push github main`），并查看 github 远端 CI 状态；远端 CI 失败先拉取失败测试名在本地复现修复，不在本地重跑全量 CI 找 bug。

| 波次 | 包含项 | 波次退出条件 |
|---|---|---|
| **Wave 1（纯增量 + 无争议现有 op 扩展）** | F3 `fillSurface`（唯一新符号）、F2 `shell`/`offset` `joinType` 与 `outward`（含闭壳保护）、F6 BREP 文本/二进制扩展现有 `exportBrep` 与 `import_brep` | 各自新测试与邻接测试通过；既有闭壳 `openFaces: []` 测试全绿；零新增 `exportBin`/`importBin` 符号；生成物与 doc-sync 通过 |
| **Wave 2（轮廓/选择/线框与修复扩展）** | F1 `twistExtrude` 负角度与带孔 Face、F4 显式边 `Shape`、F5 `wireFromEdges` `order`/`bridge` 与 `heal` 容差、F8 `sweepRaw` 守卫条件、F9 `unifySameDomain` `kinds:'all'` | 各专项测试 + topology/roleTable 映射测试通过；句柄释放与失败分支无泄漏检查通过；无 `removeDegenerateEdges` 新 op；API coverage L1/L2 通过 |
| **Wave 3（双向到面、sew 与 evolution 条件项）** | F7 `extrude` `both` 限 `'next'/'last'`（及 taper 组合探针结论落档）、F10 `sewAndSolidify` 条件定向修复、F11 `evolution` 缺口补齐 | 最小探针结论明确；正常路径不被无条件 ShapeFix 改写；evolution 映射真实不冒标 `exact`；邻接布尔/extrude 测试全绿 |
| **Wave 4（仅诊断驱动、确认 faijs 侧原因才改码）** | F14 `PointInPlane` 归因、F15 loft 带孔 / `cutThruAll` 组合探针归因 | 若归因在 CQ 适配层：faijs 零代码改动，仅向上游总计划回写结论与组合配方；若归因在 faijs：最小修复 + 独立 commit + 防回归测试通过 |

**波次完成后与 CQ 侧交接（在 `faijs-cadquery` 仓做的适配，不混进 faijs commit）**：
- `twistExtrude`：CQ pending wires 组装带孔 Face，负角度直接传负 `angleRad`。
- `shell`：`kind: 'arc' | 'intersection'` → `joinType`，向外偏置参数 → `outward: true`（`thickness` 取绝对值正数）；空 `faceList` 保留 `openFaces: []` 以利用 faijs 闭壳路径。
- `fillet`/`chamfer`：CQ 已选中的边句柄集合包装成边 `Shape[]`（在 CQ 侧只借用/包装，不随意释放内核管理的 owner 边句柄；若临时 `fromBrep` 创建的是独立持有句柄，使用后按生命周期释放）传入 `edges`；`twoDistances` 若与 faijs 参考面相反则在 CQ 侧交换 `width1`/`width2`。
- `wireFromEdges`：CQ `planarCap` 在确有需要时传 `{ order: 'chain', bridge: true, tolerance: ... }`，其余 `closure` 映射使用 `'error' | 'snap' | 'none'` 真实取值。
- BREP IO：CQ `exportBin`/`importBin` 在 CQ 侧薄包装 `cad.exportBrep(s, { binary: true })` / `cad.import_brep({ data })`。
- `wedge`、`faceOn` 多面、`clean`、`cutThruAll`：全部按 4.12、4.13、4.9、4.15 在 CQ 库内用现有 API 组合完成，不依赖任何 faijs 新符号。

---

## 6. 验收总览（上游阻塞项闭环对照）

| 上游场景 | faijs 侧最终提供的通用入口 | 闭环位置 |
|---|---|---|
| `twistExtrude` 负角度、带孔拉伸 | `cad.twistExtrude(wireOrFace, angleRad, center, normal)`（支持 Face 内环与负 angleRad） | faijs 几何 + CQ 参数装配 |
| `shell` `kind='intersection'`、向外壳体 | `cad.shell(s, { openFaces, thickness, joinType, outward })`（含 `openFaces: []` 双向闭壳） | faijs 几何 + CQ `kind` 名称映射 |
| `fillSurface` / N 边曲面填充 | `cad.fillSurface(boundary, options)`（F3 唯一新符号） | faijs 原语 + CQ 参数转换 |
| `fillet`/`chamfer` 传入已选边对象 | `cad.fillet`/`cad.chamfer` 的 `edges` 接受边 `Shape`（并保留 `Selection`/selector/EdgeTopoRef） | faijs 扩展 + CQ 句柄包装 |
| `planarCap` 乱序边成 wire、修复容差 | `cad.wireFromEdges(edges, { order:'chain', bridge, tolerance })`、`cad.heal(s, { tolerance })` 等 | faijs 通用参数 + CQ 组合策略 |
| BREP 二进制/文本序列化往返 | `cad.exportBrep(s, { binary: true })`、`cad.import_brep({ text } | { data })` | faijs 现有两 op 扩展 + CQ `Bin` 别名包装 |
| `extrude` `both` 到 `'next'/'last'` | `cad.extrude(..., { upTo: 'next'|'last', both: true })` | faijs 几何；`taper` 视探针结果在 CQ 用 `extrude+draft` 组合或维持阻塞 |
| 特殊模式 `sweepRaw` 被 Pappus 误杀 | `cad.sweepRaw` 内部守卫精确跳过辅助脊柱/支撑面/非等截面律 | faijs 内部修正 |
| `cleanShapes` 全面类型合并 | 现有 `cad.simplify` / `cad.unifySameDomain(s, { kinds: 'all' })` / `cad.fixShape` | CQ 侧组合调用 |
| `sewAndSolidify` 壳成体后反向 | 修正后的现有 `cad.sewAndSolidify` | faijs 内部条件修复 |
| CQ `wedge` 楔形台 | **不依赖 faijs 新 API** | CQ 库内两个矩形 Wire + ruled `loft` |
| CQ `faceOn` 多面输入 | **不依赖 faijs 新 API**（`cad.faceOn` 已支持数组） | CQ 入口预展开 |
| `cutThruAll` | **不依赖 faijs 新 op** | CQ 库内 `extrude({ both:true })` + `cut` 组合 |

---

## 7. 阻塞与暂不纳入项（持续跟踪，不用伪实现充数）

| 项 | 当前状态与已核实原因 | 下一步边界 |
|---|---|---|
| `LocOpe_DPrism` 精确棱柱拔模 / `taper` | 现有 `cad.draftPrism` 走 `BRepPrimAPI_MakePrism` + `BRepOffsetAPI_DraftAngle` 且中性面在 bbox 中点，与底面中性面棱柱拔模几何不同 | 先跑 F7 的 `extrude + cad.draft` 组合探针；探针成立则在 CQ 侧组合闭环，不成立则维持阻塞或单独立 `LocOpe_DPrism` 绑定提案（一次只绑一个 OCCT 原语） |
| `GeomAPI_ProjectPointOnSurf` 精确 UV p-curve（`faceOn` 精度阻塞） | 现有 `faceOn` 为 UV 映射近似 | 维持阻塞，不把多面展开或普通 `faceOn` 宣传为精确 p-curve 解 |
| `BRepOffsetAPI_ThruSections` 非直纹复杂截面自动配对 | 已有 ruled 放样可用，非直纹复杂扭转配对存在截面兼容问题 | 维持阻塞；CQ 侧能拆段或显式给导线则先在 CQ 组合 |
| `ShapeFix_Wire` 绑定面上下文修边 | 当前 `healWire` 修线不绑定目标 Face 曲面上下文 | 若上游 `fixWireOnFace` 现有入口已够 CQ 使用则直接调现有入口；否则另立小提案，不塞进 F5 泛化 `heal` |
| 局部 `thicken` 的 `joinType` 参数透传 | 3D 加厚曲面 `MakeThickSolid` join 能力独立 | 独立小提案跟踪，不与 F2 混做 |

---

## 8. 主要风险与实施前检查点

1. **句柄生命周期回归（最高优先级风险）**：`twistExtrude` 内孔 `cut` 循环、`wireFromEdges` 桥接边、`sewAndSolidify` 条件修复、`import_brep` 二进制导入都会创建新中间句柄。每个实现 PR 自审一遍：借用句柄没释放、替换掉的临时句柄已释放、失败分支也走 `finally` 释放。测试可挂接内核句柄计数/诊断（若项目已有 handle-leak 测试工具，参考 `test/` 中既有句柄计数用法）验证批量循环 50 次句柄表不持续增长。
2. **闭壳与角色表回归**：F2 任何改动都必须先跑 `role-vocabulary-matrix.test.ts` 等角色表套件；`openFaces: []` 必须保持 12 面闭壳薄壁语义。向外抽壳不做虚假 `exact` 角色承诺。
3. **`import_brep` 单对象参数解析**：实施第一步先读 `import-brep.ts` 的 `defineOp` 配置（`argNames`/`argKeys`/`schema`），写一条最小测试确认 `{ text }`、`{ data }` 原样到达 `brep` 函数的第一个参数而不是被 `resolveArgs` 当成位置参数表拆开；若被拆，按 `defineOp` 参数槽正确声明方式修，而不是绕过门禁。
4. **内核 `FillSurfaceOptions` 字段拼写**：F3 动手前把 `occt-wasm/dist/types.d.ts` 的 `FillSurfaceBoundary` 与 `FillSurfaceOptions` 完整贴入实现草稿核对（特别是 `support` vs `supportFace`、`points` 元素类型、`anisotropy` 字段类型），全部以编译器 `tsc` 校验为准，禁止用 `as never` 掩盖字段名错误（现有 `sweepFns.ts` 的 `guideContact` 失效就是 `as never` 掩盖真实字段名的教训——新增代码不重复这个模式）。
5. **`naming` 声明与实际执行路径一致**：F1 引入 `cut` 求差后检查 `twistExtrude` 的 `byAdjacency` 声明是否仍准确；若不符，同步调整声明并跑命名回归测试，不为了过关保留错误元数据。
6. **仓库边界**：本计划所有代码、测试、生成物 commit 都发生在 `faijs` 仓；涉及 CQ 侧的薄包装（`exportBin`/`importBin` 函数、`wedge` loft、`cleanShapes` 组合、`faceOn` 预展开）在 `faijs-cadquery` 仓另行按同样纪律实施，不在 faijs 仓顺手改外部仓库文件。
