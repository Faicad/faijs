# CadQuery 移植所需 faijs 侧修改：分析与开发计划

- 日期：2026-12-25
- 状态：方案（未实施）
- 范围：仅 `faijs` 仓库（`packages/core` 及配套类型/文档/测试）；不修改 `occt-wasm`；不包含 `faijs-cadquery` 仓库的委托接线（另案跟进）
- 关联文档：`docs/plans/2026-12-25-cadquery-op-delegation-and-faijs-gaps-plan.md`（总计划）；`../faijs-cadquery/docs/plans/2026-12-23-op-delegation-and-faijs-gaps-plan.md`（原始需求）

## 0. 原始需求（用户原话）

> 查看文档C:\my\Faicad\faijs\docs\plans\2026-12-25-cadquery-op-delegation-and-faijs-gaps-plan.md， 然后查看../faijs-cadquery的现状，还有哪些CQ的移植是可以靠现有faijs的功能就可以完成的，请把这部分功能先完成了。
>
> 这份文档太长了C:\my\Faicad\faijs\docs\plans\2026-12-25-cadquery-op-delegation-and-faijs-gaps-plan.md， 已经完成的部分，就请直接从文档中删除。
>
> 好的。现在，请分析为了完成CQ移植，需要faijs项目本身进行哪些修改（先不处理需要修改occt-wasm才能实现的部分）？针对这些修改，单独写一份详细的分析和开发计划文档。

## 1. 结论摘要

完成 CadQuery（下称 CQ）剩余移植时，`faijs` 自身仍有一批**不需要修改 `occt-wasm`** 就能完成的工作。边界是：只使用当前已安装的 `occt-wasm@5.28.0`（`packages/core/package.json` 的 `^5.24.1` 当前解析结果）已经暴露的原语，以及 `faijs` 已有的 op 组合能力。

本轮 `faijs` 侧共识别出：

| 优先级 | 编号 | 项目 | 形态 | 直接解除的 CQ 本地路径 |
|---|---|---|---|---|
| P0 | F1 | `twistExtrude` 负角度 + 内孔 | 既有 op 行为/入参扩展 | `twistExtrude` 负角/内孔回落分支 |
| P0 | F2 | `shell` 的 `joinType` / `outward`（含 `offset` 透传 `joinType`） | 既有 op 扩参 | `shell` 的 `intersection` / 正厚度分支 |
| P0 | F3 | 新增 `cad.fillSurface` | 新标准 op（包装已有内核方法） | `cap` / `Face.makeNSidedSurface` / `interpPlate` 的封口路径 |
| P0 | F4 | `fillet` / `chamfer` 接受显式边 `Shape` 列表 | 既有 op 扩充 `edges` 入参 | `fillet`/`chamfer` 的 `faceSel` 派生边列表分支 |
| P0 | F5 | `wireFromEdges` 端点串链/桥接 + `heal` 容差 + `removeDegenerateEdges` | 既有 op 扩参 + 小 op | `planarCap` 的边链/容差分支、`clean` 的收尾步骤 |
| P0 | F6 | `import_brep` 接受裸文本；新增 `exportBin`/`importBin` | 既有 op 扩参 + 数据通道函数 | `exportBrep`/`importBrep`/`exportBin`/`importBin` 本地分支 |
| P1 | F7 | `extrude` 的 `both+upTo`/`next` 语义与注释；`draftPrism` 的 `paramDims` | 既有 op 行为/元数据修正 | `extrude` up-to 相关缺口与 `draftPrism` 单位缩放 |
| P1 | F8 | `sweepRaw` 的 Pappus 守卫在非 Pappus 模式下跳过 | 既有 op 守卫修正 | `auxSpine`/`support` 路径的前置误报 |
| P1 | F9 | `unifySameDomain` 非平面清理收口；`clean` 全链路可走 `cad.*` | 既有 op 修正 + 容差扩参 | `clean` / `cleanShapes` 兜底分支 |
| P1 | F10 | `sewAndSolidify` 凹顶点壳定向修复 | 既有 op/L1 包装修正 | `kernel:occt-wasm-shell-reflex-vertex`（`testClosedShell__s3`） |
| P1 | F11 | `cad.evolution` 覆盖 `imprint` 与 extrude/sweep/loft 子形状演化 | 演化记录映射补齐 | `history:images`、`op:history-subshape` |
| P2 | F12 | 新增 CQ 语义的楔台体 op（纯组合，不依赖新内核原语） | 可选新 op | `wedge`（仅当要求完全委托时） |
| P2 | F13 | `faceOn` 接受复合面/多面输入展开 | 局部输入展开 | `faceOn` 的多面输入部分（完整 UV pcurve 仍阻塞） |
| P2 | F14 | `PointInPlane` 三零件装配求解诊断 | 先复现，可能修 `api/assembly` | `test_PointInPlane_3_parts__box_and_vertex` |
| P2 | F15 | `loft` 共面/退化截面、`cutThruAll` 多边形崩溃探针 | 先最小复现，faijs 侧能修则修 | `test_loft__r4`、`test_loft_to_vertex__c`、`testPolygonPlugin__s` |

**对总计划中几处过时判断的修正（已按当前代码与已安装的 `occt-wasm@5.28.0` 重新核对）：**

1. `draft` 中性面（原 O-12）：`occt-wasm@5.28.0` 的 `draft` / `draftWithHistory` 已接受 `NeutralPlane`，`faijs` 的 `api/draft.ts` 已把 `neutral` 透传为 `neutralPlane`；CQ 的 `draft` 已经走 `cad.draft`。**无需 faijs 改动，也无需 occt-wasm 改动。**
2. `shell` 的 `joinType`：`occt-wasm@5.28.0` 已暴露 `shellWithHistory(..., joinType)` 与 `shell(..., joinType)`（`JoinType.Arc | JoinType.Intersection`）；缺口只在 `faijs` 的 `shell` op 没接收/透传 `joinType`，以及不支持正厚度向外的 CQ 语义。**归 F2（faijs-only）。**
3. `fillSurface` 的求解/分辨率参数：`occt-wasm@5.28.0` 的 `fillSurface` 已提供 `degree` / `pointsOnCurve` / `iterations` / `anisotropy` / 四个 tolerance / `maxDegree` / `maxSegments`，并且 `config.rs` 已把它们传给 `BRepOffsetAPI_MakeFilling` 构造器；CQ `cap()` 需要的 `SetResolParam(2, 15, 5)` 对应 `degree: 2, pointsOnCurve: 15, iterations: 5`。**`cad.fillSurface` 可以直接包装，归 F3（faijs-only）。**
4. 左手螺旋：`occt-wasm@5.28.0` 已有 `makeHelixWireHanded`，`faijs` 的 L1 `occt-primitives.ts#makeHelixWire` 已经暴露第 6 参 `leftHanded`。**F1 不需要 occt-wasm 改动。**
5. 二进制 BREP IO：`occt-wasm@5.28.0` 已有 `toBREPBinary` / `fromBREPBinary`（raw-types 第 115–116 行）；**`exportBin` / `importBin` 可以在 faijs 完成，归 F6。** 注意这与 `O-11` 的 XCAF XML/Bin CAF 文档读写不是同一件事，后者仍阻塞。
6. `cad.extrude` 目前**没有** `taper` 入参（`api/extrude.ts` 的 `ExtrudeOptions` 无该字段），原总计划“faijs `cad.extrude` 有 `taper` 参数”的表述已过时。新增 taper 必须等 occt-wasm 的 `LocOpe_DPrism`；本轮只保留 `draftPrism` 的 `paramDims` 修正（F7）。
7. `split` 的 `fuzzyValue`：`occt-wasm` 仓库 HEAD（`cabde82`）的 `config.rs` 已有 `splitWithOptions` 并计划由 TS wrapper 分派，但已安装的 `5.28.0` 的 `index.d.ts` / `raw-types.d.ts` 只有 `split(shape, tools)`，没有 options 版本。**属于“等待 occt-wasm 发布新版本”，本轮不纳入。**
8. `occt-wasm@5.28.0` 的 `index.d.ts` 已列出 `split(shape, tools)`、`shellWithHistory` 的 `joinType`、`apply`/`offsetWithHistory` 的 `joinType`；但不含 `sweepMultiSection`、法向/柱面投影、`ReShape`、`LocOpe_DPrism`、`BRepFeat_MakeDPrism`、任意面 UV 曲线插值、`thickenWithHistory` 的 joinType、XCAF 图层/颜色写入等。这些分别留在第 7 节“阻塞清单”。

## 2. CQ 剩余本地路径与归属盘点

说明：CQ 源码位置均指 `../faijs-cadquery/src/`。

| CQ 路径 / 用例 | CQ 现状（本地实现原因） | faijs 现状 | 归属 |
|---|---|---|---|
| `workplane.ts#twistExtrude`（负角度 + 内孔） | 本地按 outer/inner 分别扫掠/减出；`cad.twistExtrude` 拒绝负角且无内孔入参 | `sweepFns.ts:508` 抛 `TWIST_NEGATIVE_ANGLE_UNSUPPORTED`，L1 已有 `makeHelixWire(..., leftHanded)` | **F1** |
| `workplane.ts#shell`（`intersection` default / 正厚度向外 / 无 open faces） | `joinType` / 向外壳走 L1 `kernel.shell` | `api/shell.ts` 仅正厚度、无 `joinType`，`openFaces` 非空；底层 `shellWithHistory`/`shell` 已支持 `joinType` | **F2** |
| `cap` / `Face.makeNSidedSurface` / `interpPlate` 封口 | 有的走本地 `BRepOffsetAPI_MakeFilling` 调用或保留组合 | `occt.fillSurface` 仅在 `occt.*` 引擎命名空间，`cad` 符号表无 `fillSurface` | **F3** |
| `workplane.ts#fillet` / `#chamfer` 的 `faceSel` 派生边 | `resolveFaceEdgeSelection` 得到边句柄数组后直接调 L1 `filletWithHistory` / `chamferDistAngle` | `cad.fillet` / `cad.chamfer` 的 `edges` 只接受选择器/`EdgeTopoRef[]`，不接受 `Shape` 边句柄 | **F4** |
| `workplane.ts#planarCap` | 本地拼接边链、用 1e-2 容差补线、按 1e-2 调 `healWire` | `cad.wireFromEdges` 按输入顺序且无补桥；`cad.heal` 电线容差硬编码 `1e-6` | **F5** |
| `workplane.ts#exportBrep/importBrep/exportBin/importBin` | 直接调 `toBREP`/`fromBREP`/`toBREPBinary`/`fromBREPBinary` | `cad.exportBrep` 已有（node 宿主门）；`cad.import_brep` 只接受资产容器 `{ asset }`，无 `exportBin`/`importBin` | **F6** |
| `workplane.ts#extrude` 的 `both+upTo`、`next` 面中心注释/规则 | `cad.extrude` 在 `both:true` 时与 `upTo` 互斥；`up-to.ts` 中 `'next'` 的说明/判断与上游有差异 | `api/extrude.ts:483-505` 显式拒绝 `both + upTo`；`api/up-to.ts:261` 有“面中心投影近似”的旧注释 | **F7** |
| `workplane.ts#cutBlind` 的 taper（简单拉伸） | `cad.extrude` 无 `taper`；`cad.draftPrism` 的 `MakeDraft` 与 `LocOpe_DPrism` 不一致 | `api/solid-offset/index.ts` 的 `draftPrism` `paramDims` 把 `direction` 标成 `'length'`；`LocOpe_DPrism` 未绑定 | **F7（仅 `paramDims`）**；taper 本体阻塞 |
| `workplane.ts#sweep`（`auxSpine`/`support` 等非 Pappus 模式） | 守卫/内核语义问题 | `api/sweep-advanced.ts:199` 前置无条件做 Pappus 守卫 | **F8**（不包含 `curvilinearEquivalence` 参数缺口） |
| `workplane.ts#clean` / `cleanShapes` | `cleanShapes` 仍直接调 L1 `kernel.simplify`；`clean` 的 `cad.fixShape`+`cad.unifySameDomain` 偶发抛错后回退 L1 `fixShape→removeDegenerateEdges→healSolid` | `api/feature-repair.ts:195-230` 的 `unifySameDomain` 仅接受 6 类面且以事后计数守卫；`cad.simplify` 已存在；`healSolid`/`healWire` 不暴露容差，无 `removeDegenerateEdges` op | **F9** |
| `testClosedShell__s3`（`kernel:occt-wasm-shell-reflex-vertex`） | 凹顶点缝合出的实体定向不对；本地注释指 `sewAndSolidify` 缺 `ShapeFix_Solid` 步骤 | `api/feature-repair.ts#sewAndSolidify` 直接调 L1 `sewAndSolidify`，无定向/修复后处理 | **F10**（先最小复现，faijs 包装层修复） |
| `history:images`（2 条 imprint）、`op:history-subshape`（3 条 sides） | 依赖 `cad.evolution` 记录 `imprint`/扫掠/放样子形状映射 | `topology/evolution-query.ts` 已有 edges/caps/spineFaces 字段，但对应 op 的记录未补齐 | **F11** |
| `workplane.ts#wedge`（7 参数 OCCT `MakeWedge` 语义） | 本地用两矩形 wire + `loft` 组合，支持顶点退化 | `cad.wedge` 是三角楔（`width/height/angle/length`），语义不同；无 7 参数楔台 op | **F12（可选）** |
| `workplane.ts#faceOn` 多面展开 | 入口先展开所有 face，再调 `faijsFaceOn` | `api/wire-on.ts` 的 `faceOn` 要求 `faces: Shape[]`，不展开 compound | **F13（仅展开）**；精确 UV pcurve 阻塞 |
| `test_PointInPlane_3_parts__box_and_vertex` | CQ 装配约束求解/映射 | `api/assembly/solvers/global-solver.ts#point_in_plane` 受支撑项 | **F14（先诊断）** |
| `test_loft__r4`、`test_loft_to_vertex__c`、`testPolygonPlugin__s` | 共面/退化截面、多边形 cutThruAll 崩溃 | 需先最小复现；可能是 loft 前处理或内核问题 | **F15（探针）** |
| `solid`/`solidWithInner`、`splineWire3D`、`shape-class`、`sketch` 的本地同步状态机 | CQ 侧同步 API 约束 | faijs 对应 op 为异步；不是能力缺口 | CQ 侧改造，不改 faijs |
| `offset2D` 多区域、`remove`、`project`、多截面 sweep、`approximateCurve` 选项、`approximateSurface`、`thicken` joinType、`faceOn` 精确 UV、`edgeOn` 纯 UV 点列、XCAF/STEP 元数据、`split` fuzzy | 需要 occt-wasm 新原语/新参数/新发布 | 当前 5.28.0 不具备 | 第 7 节阻塞清单 |

## 3. 通用约定与修改落点

所有新 op / 扩参必须同步以下链路（不要只手改生成文件）：

- 人工维护的实现：`packages/core/src/api/**`（手写 op 或 `brep-operations/*.ts`），op 元数据/签名源头 `packages/core/src/api/surface/arg-spec.ts`。
- 生成物由脚本重建：`npm run gen:surface`（`scripts/gen-l3-surface.ts` → `api/generated/*`、`script-face-manifest.ts`）与 `npx tsx packages/core/scripts/gen-symbol-table.ts`（若符号表变化）、`npx tsx packages/core/scripts/gen-api-dts.ts`（若公开类型变化）、`npm run gen:ops-api-inventory`（API 手册清单）。
- 类型测试：公开 TS 签名变化补充 `packages/core/test-d/*.test-d.ts`（正向 + 负向 `@ts-expect-error`）或 `src/**/*.test-d.ts`；改 `package.json exports` 后运行 `node scripts/gen-type-tests.mjs --write`。
- API 测试覆盖门禁：新增导出/新参数必须在 `packages/core/test/` 有调用覆盖（L1/L2）。
- JSDoc 只写唯一标准写法；兼容旧入参形态只在运行时兜底，不写进 JSDoc 的推荐示例。
- 文档与代码同次提交，commit message 英文 conventional commits；推送同时推 gitcode 与 github；提交前按 AGENTS 跑对应静态门禁与 `doc-sync`（只跑受影响测试，不盲跑全量 CI）。

## 4. 详细开发项

### F1 `twistExtrude` 支持负角度与内孔（P0）

**目标**：让 CQ `twistExtrude` 的负角度（左旋）与带内孔双线轮廓可以直接委托 `cad.twistExtrude`，移除 CQ 本地回落。

**现状证据**

- `packages/core/src/api/brep-operations/sweepFns.ts:497-560`：`angle < 0` 返回 `TWIST_NEGATIVE_ANGLE_UNSUPPORTED`（注释仍写 “occt-wasm makeHelixWire has no handedness param”，已过时）；当前只调用右手 `makeHelixWire(...)`（第 537 行），且 `TWIST_EXTRUDE_PARAMS` 只接收一个 `wire`。
- `occt-wasm@5.28.0` 已暴露 `makeHelixWireHanded(origin, axis, pitch, height, radius, leftHanded)`；`faijs` 的 `packages/core/src/occt-kernel/occt-primitives.ts#makeHelixWire` 已有 `leftHanded = false` 透传。
- `profile`（变截面缩放 law）当前也不支持；本轮不做 law，保留明确报错，CQ law 分支另行处理。

**方案**

1. 负角度：
   - `angle < 0` 时取 `pitch = ((2π) / abs(angle)) * extrusionLength`，调用 `getOcctKernel().makeHelixWireHanded(origin, axis, pitch, extrusionLength, 1, true)`（或 L1 `makeHelixWire(..., true)`）；角度为 0 仍报 `ZERO_TWIST_ANGLE`。
   - 验证负角度结果与正角度关于轴/起点的镜像关系（体积相等、旋转方向相反、端面位置不变）；不凭空猜测 pitch 符号，按行为测试固定语义。
2. 内孔：
   - 扩展 op 入参：第一参 `wire` 接受 `Shape` 或 `{ outer: Shape; holes?: Shape[] }`（保留旧单 wire 调用）；新增/复用参数槽后在 `arg-spec.ts` 声明，生成投影同步。
   - 实现上先用同一左/右手螺旋与主轴分别对每个内孔 wire 扫出内实体，再用 `subtract(outerSolid, innerSolids...)` 减出；多内孔一次相减，返回实体；保留面演化/roleTable 能覆盖的外层映射（内孔产生的新面按既有布尔规则处理）。
   - 校验 `holes` 必须为闭合 wire / 可形成实体，非法输入报明确错误。
3. 保持 `profile !== undefined` 的 `TWIST_EXTRUDE_LAW_UNSUPPORTED`，不扩大本轮范围。

**修改文件**：`packages/core/src/api/brep-operations/sweepFns.ts`（`twistExtrudeBrep`）、`packages/core/src/occt-kernel/occt-primitives.ts`（如复用 L1 `makeHelixWire` 的 handed 参数需确认已透传）、`packages/core/src/api/surface/arg-spec.ts`（入参描述/生成元数据）、由脚本重建的 `api/generated/operations.ts`、`api/generated/script-face-manifest.ts`、`lang/symbol-table.generated.ts`、`api/api.d.ts`（如生成）、`docs/ops-api-inventory.md`。测试放 `packages/core/test/` 对应 sweep/twist 测试文件。

**测试与验收**

- 正/负角度对照（如 45° 与 -45°）：体积相等、重心关于中心对称、端面顶点角度方向相反。
- 带 1 个/2 个内孔的矩形/圆环轮廓：体积 = 外扫体积 - 内孔体积，且 `isValid`。
- 旧单 wire 正角度调用保持原结果（回归）。
- `angle = 0`、非闭合 wire、`profile` law 的报错仍明确。
- 回归 CQ `twistExtrude` 相关 vitest 与 parity（仅在 CQ 侧迁移完成后跑 CQ 委托测试；faijs 本轮只保证 API）。

### F2 `shell` / `offset` 支持 `joinType` 与向外抽壳（P0）

**目标**：`cad.shell` 覆盖 CQ `hollow` 的 `joinType='intersection'` 与正厚度向外语义（包括 `openFaces=[]` 的 `offset−solid` 组合）；`cad.offset` 同步能透传 `joinType`。

**现状证据**

- `packages/core/src/api/shell.ts#assertShellParams`：`thickness <= 0` 抛错；`openFaces` 要求非空；没有 `joinType` / `outward`。`api/shell.ts:116-131` 走 `shellWithRoleTable`（occt）或 L1 `shell`。
- `packages/core/src/api/brep-operations/topologyFns.ts#shellBrep`：`t <= 0` 抛 `INVALID_THICKNESS`；`faces.length === 0` 抛 `NO_FACES`；调用 `kernel.shell(s, faceHandles, t, tolerance)`（无 `joinType`）。
- `occt-wasm@5.28.0` 的 `shellWithHistory(solid, faces, thickness, tolerance, hashes, bound, joinType?)` 与 `shell(solid, faces, thickness, tolerance, joinType?)` 已支持 `JoinType.Arc | JoinType.Intersection`；向外厚度为负值（`shell` 的 TS 文档明确 negative thickness 向外，且 `shell` 有向外凹边 fallback，`shellWithHistory` 无 fallback）。`offsetWithHistory(..., joinType?)` 同样已支持。
- CQ `shell` 分支（`workplane.ts:6900-6930`）：`kind === 'intersection' || thickness > 0` 时走 L1 `kernel.shell`；`thickness < 0` 是 CQ 的向内掏空语义，正值是向外增厚；无待删面时用 `offset − solid`。

**方案**

1. 扩展 `ShellParams`：
   - `joinType?: 'arc' | 'intersection'`（只接受 OCCT 3D offset 支持的两种；`'tangent'` 不在该 API 的可行集合内，遇到报 `E_SHELL_BAD_JOIN_TYPE`）。
   - `outward?: boolean`（默认 `false`；保持“thickness 为正 = 向内掏空”的既有语义，新增向外显式开关，避免符号歧义）。
   - 允许 `outward:true` 且 `openFaces: []`（无待删面的完整向外增厚）；`outward:false` 时仍要求非空 `openFaces`（维持旧契约）。
2. 参数透传：
   - `shellWithRoleTable` / `brep/face-evolution.ts` 调 `shellWithHistory` 时追加 `joinType` 枚举值（字符串 `'arc'`/`'intersection'` → `JoinType.Arc`/`JoinType.Intersection`，按 occt-wasm 导出枚举值映射）。
   - L1 `BrepEngineApi.shell` / `offset` 增加可选 `joinType`（或 `ShellOptions`），occt adapter 透传给 `kernel.shell`/`kernel.offset`；brepkit 若无该能力，带 `joinType` 时在执行前以 `BrepUnsupportedError` 拒绝，不静默退回 `arc`。
3. 向外语义：
   - 有 `openFaces` 且 `outward:true`：有效厚度传 `-thickness`；优先调用 occt 公共 `shell` wrapper（对向外凹边有 offset 回退），避免 `shellWithHistory` 在凹边直接抛错；结果通过几何重合/邻近重建 `roleTable`（复用 `reconcileRoleTableByGeom` 或现有 shell 角色表回填路径），不伪造面演化，必要时标 `unmodeled`。
   - 无 `openFaces` 且 `outward:true`：走 `offsetWithHistory`/`offset` 得到外包体后 `subtract(outer, solid)`；如历史演化可用则保留，否则 `unmodeled`。
4. `cad.offset`：在 `parseOffsetParams` 支持 `joinType?: 'arc'|'intersection'` 并透传 `offsetWithHistory` / L1 `offset`。这一项让 CQ 的 CQ 侧 `offset` / `hollow` 组合也能统一走 `cad.*`。
5. JSDoc 写清：`thickness > 0` 是壁厚；`outward` 控制增厚方向；`joinType` 默认 `'arc'`；无 `openFaces` 只有 `outward:true` 合法。

**修改文件**：`packages/core/src/api/shell.ts`、`packages/core/src/api/brep-operations/topologyFns.ts`（`shellBrep`/`offsetBrep`）、`packages/core/src/brep/face-evolution.ts`、`packages/core/src/brep/engine/primitives.ts`、`packages/core/src/occt-kernel/occt-primitives.ts`（及 brepkit 对应适配器的能力守卫）、`packages/core/src/api/surface/arg-spec.ts` + 生成物（同上）、测试文件。

**测试与验收**

- box 抽壳对照：`joinType` 默认 arc 与 `intersection` 的棱数/体积差异；`outward:true` 体积增大；向内体积减小；`openFaces` 空 + `outward:true` 得到 `offset − solid` 结果；非法 `joinType` / 负厚度（不带 outward）报错。
- 与 CQ `shell`（含 `hollow(kind='intersection')`、正厚度 `hollow`）对照一组固定几何。
- `shellWithHistory` 路径仍产生合理 roleTable/演化测试不退化；brepkit 静态拒绝测试。

### F3 新增 `cad.fillSurface`（P0）

**目标**：把已绑定的 `occt.fillSurface`（`BRepOffsetAPI_MakeFilling`）提升为 `cad` 标准 op，覆盖 CQ `cap()`（G1 支撑相切）、`Face.makeNSidedSurface` 与 `interpPlate` 的封口需求。

**现状证据**

- `occt.fillSurface` 已在 `api/engine-namespaces.generated.ts` 注册，但不在 `cad` 符号表；`cad` 现有 `nonPlanarFace` 默认 C0。
- `occt-wasm@5.28.0` 的 `FillSurfaceBoundary` / `FillSurfaceOptions`：`boundary` 元素可为裸 `ShapeHandle`，或 `{ edge, support, continuity: 'G1' | 'G2' }`；`options` 支持 `points`, `guides`, `initSurface`, `degree`, `pointsOnCurve`, `iterations`, `anisotropy`, `tolerance2d`, `tolerance3d`, `toleranceAngular`, `toleranceCurvature`, `maxDegree`, `maxSegments`。默认值与 OCCT 相同（degree 3 / pointsOnCurve 15 / iterations 2 / …）。
- CQ `cap()` 的 `SetResolParam(2, 15, 5)` 可由 `{ degree: 2, pointsOnCurve: 15, iterations: 5 }` 精确表达，无需新增内核参数。

**方案**

- 新增 `packages/core/src/api/fill-surface.ts`（或在 `api/surface-face/` 中），手写 `defineOp({ name: 'fillSurface', engines: ['occt'], ... })`。
- 标准签名：
  ```ts
  cad.fillSurface(
    boundary: Shape | Shape[] | Array<{
      edge: Shape
      supportFace?: Shape
      continuity?: 'G1' | 'G2'
    }>,
    options?: {
      points?: Vec3[]
      guides?: Shape | Shape[]
      initSurface?: Shape
      degree?: number
      pointsOnCurve?: number
      iterations?: number
      anisotropy?: boolean
      tolerance2d?: number
      tolerance3d?: number
      toleranceAngular?: number
      toleranceCurvature?: number
      maxDegree?: number
      maxSegments?: number
    },
  ): Shape
  ```
- 归一：单个 `Shape` 视为单条裸边；`Shape[]` 每条作为裸边；描述对象转 `{ edge, support, continuity }`；裸边的 `continuity` 不传（C0）；有 `supportFace` 时默认 `'G1'`（用 occt-wasm 的默认行为），显式 `'G2'` 才传 G2；`guides` 单 Shape 归一为数组；校验边/支撑面为 Edge/Face 类型，错误码明确（如 `E_FILL_SURFACE_BAD_BOUNDARY`、`E_FILL_SURFACE_NO_BOUNDARY`）。
- 结果经 `fromBrep(solidToShape? 或 adopt)` 收养；命名使用 `kernelNaming`/`unmodeled` 与 `nonPlanarFace` 一致；返回值非实体允许（face）。
- JSDoc 中注明 `cap()` 的推荐参数组合示例，不写 CQ 名称作为 API 别名。

**修改文件**：新增 `packages/core/src/api/fill-surface.ts`、`packages/core/src/api/index.ts` 导出、`api/surface/arg-spec.ts`（若入 script face 注册）、`api/api-namespace.ts`（若不在自动面）、生成物（symbol table / api.d.ts / inventory）、测试。

**测试与验收**

- 平面开口环 + 裸边 → 平面/非平面修补面；球面/圆柱面边界 + `supportFace` `'G1'` → 切向连续（用相邻面法向夹角/面积/`isValid` 断言，避免只测 bbox）。
- `points` 强制通过点、`guides` 内部引导线、`initSurface` 给定初始面、显式 `degree/pointsOnCurve/iterations`（含 CQ cap 的 `2/15/5`）与默认结果可区分。
- CQ `cap`/`Face.makeNSidedSurface`/`interpPlate` 对应几何的回归（CQ 迁移后跑）。
- 错误输入（空 boundary、非法 support、非 Edge）明确报错；`brep_mock`/非 occt 引擎被 `engines:['occt']` 静态拒绝。

### F4 `fillet` / `chamfer` 接受显式边 `Shape`（P0）

**目标**：让 CQ 由面选择器派生出的边句柄列表可以直接传给 `cad.fillet`/`cad.chamfer`，不再走 CQ 本地 L1 调用。

**现状证据**

- `packages/core/src/api/fillet.ts#assertFilletParams` / `resolveFilletEdges`：`edges` 只接受 `'all'`/selector 字符串/`EdgeTopoRef[]`；`brepOf` 句柄来自输入 solid 的面/边解析。
- `packages/core/src/api/chamfer.ts#assertChamferParams` / `chamferBrep`：同样只接受选择器/角色引用；`chamferTwoDistances` 依赖 `EdgeTopoRef → ctx.faces` 的边-面关系来算参考面。
- CQ `fillet` / `chamfer`（`workplane.ts:6700` 附近）已有 `resolveFaceEdgeSelection` 返回的边句柄数组，但 faijs 不接受这种输入。

**方案**

1. 统一一个边输入归一函数（放在 `api/topo-resolve.ts` 或 `api/selectors-to-refs.ts`），支持：
   - 既有：`string | string[] | EdgeTopoRef[] | 'all'`；
   - 新增：`Shape`（单条边子形状）或 `Shape[]`（每条必须是 Edge 子形状）。检测方式：用 `brepOf(v) !== undefined` 识别 Shape，避免与 `EdgeTopoRef` 普通对象混淆；再以 L1 `getShapeType`/拓扑校验确认是 edge，出错抛 `E_..._BAD_EDGE`。
2. `fillet`：显式边 Shape 直接进入 `edgeHandles`，不经过 selector 展开；radius 计算/历史/角色表路径同既有（`filletWithHistory`）。
3. `chamfer`：显式边 Shape 进入 direct edge 列表；对于 `type:'twoDistances'`，从输入 solid 的拓扑构建边-相邻面关系（复用 `buildEdgeContextFromSolid` / 对每边找共享该边的两个面），不要求调用方带 roleTable；找不到两张相邻面/多于两张时报明确错误。
4. 保留 compound 成员处理（`partIndex`）与现有 `replaceCompoundMember` 行为；若输入是 compound 且指向多个 solid，保持 `partIndex` 必填/既有错误，不隐式挑第一个。
5. 同步扩展 `EdgeInput` 的类型定义与 JSDoc（JSDoc 只写“selector / EdgeTopoRef / 显式边 Shape”）。如需新增公开类型，补 `test-d`。

**修改文件**：`packages/core/src/api/fillet.ts`、`packages/core/src/api/chamfer.ts`、`api/topo-resolve.ts`（或 `api/selectors-to-refs.ts`）、`api/surface/arg-spec.ts` + 生成物、测试。

**测试与验收**

- box 的所有/指定边：显式 `Shape[]` 与 selector 字符串得到的体积、面数、边数一致。
- 圆角 `radius` 与不等半径（若现有支持）；`twoDistances` 非对称倒角在显式边输入下与 CQ 本地结果参考一致（box 棱边，证明参考面选定正确）。
- 复合体/非法非边 Shape/空数组/未命中边 报错明确。
- 不破坏现有 `EdgeTopoRef[]` selector 测试。

### F5 `wireFromEdges` 串链/桥接与 `heal` 容差（P0）

**目标**：让 `planarCap` 的边链闭合（含 1e-2 间隙补线）与容差愈合可全部走 `cad.*`；同时让 CQ `clean` 的收尾步骤有 `cad.*` 入口。

**现状证据**

- `packages/core/src/api/wire-from-edges.ts`：已有 `tolerance`（默认 `1e-6`）和 `closure: 'direct' | 'snap'`，但**无端点重排/补桥**；直接 `kernel.makeWire(edges)` 对输入顺序敏感，`snap` 只在已有 wire 上做 `sew`。
- `packages/core/src/api/brep-operations/healingFns.ts:79-94,157-168`：`healWireBrep` / `fixSelfIntersectionBrep` 调 `healWire(..., 1e-6)` 硬编码；`healSolidBrep` 调 `healSolid(h)` 无容差；`api/generated/topology.ts` 的 `heal` / `healSolid` 参数无 options。
- 底层 occt-wasm/ L1 已有 `healWire(handle, tolerance)`、`healFace(handle, tolerance)`、`healSolid(handle, tolerance?)`、`removeDegenerateEdges(handle, tolerance?)`（`occt-primitives.ts` 已暴露其中多数）。

**方案**

1. 扩展 `cad.wireFromEdges(edges, options?)`：
   - 新增 `order?: 'input' | 'chain'`（默认 `'input'`，旧行为不变）。
   - `order:'chain'` 时按端点距离做贪心串链（每次从未用边中选离当前尾部最近且 ≤ `tolerance` 的边，必要时反转方向），若段间有间隙且 `bridge !== false` 则用直线边补桥（桥长度 ≤ `tolerance`）；`closure` 仍控制最终闭合方式（`direct` / `snap`）；最终调用 `healWire(wire, tolerance)` 或让 `closure:'snap'` 接手。
   - 若串链得到多环，抛出明确错误（含环数）而不是静默取第一条；单一闭环才返回 wire。
   - 容差默认仍 `1e-6`；CQ 调用显式传 `tolerance: 1e-2`。
2. 扩展 `cad.heal` / `cad.healSolid` / `cad.autoHeal`：
   - `heal(shape, options?: { tolerance?: number })`：按 shape 类型分发时把 tolerance 传给 `healSolid`/`healFace`/`healWire`；默认 `1e-6` 不变。
   - `healSolid(solid, options?: { tolerance?: number })` 透传到 L1/occt。
   - `autoHeal` 内部写死的 `healWire(..., 1e-6)` 改为使用其选项或默认值（保持公开行为不变）。
3. 新增 `cad.removeDegenerateEdges(shape, options?: { tolerance?: number })`：
   - 仅 occt 引擎 op，包一层 `kernel.removeDegenerateEdges`（若 L1 尚未暴露则补 L1 occt adapter 转发）；返回 Shape，错误码明确；参数 `tolerance` 可选。
4. JSDoc 标明 `order:'chain'` 的贪心规则与容差条件，避免被当成通用轮廓重建器（仅用于同平面/近共面边集）。

**修改文件**：`packages/core/src/api/wire-from-edges.ts`、`packages/core/src/api/brep-operations/healingFns.ts`、`packages/core/src/brep/engine/primitives.ts`/`occt-kernel/occt-primitives.ts`（`removeDegenerateEdges`/容差透传）、`api/feature-repair.ts` 或 `api/surface/arg-spec.ts` + 生成物、测试。

**测试与验收**

- 乱序的矩形 4 边 + 各间隙 5e-3（tolerance=1e-2）：`order:'chain', closure:'direct'` 得到闭合 wire、面积正确；`order:'input'` 保持旧报错/旧行为。
- 间隙超过 tolerance 报错；多环输入报错；单条边/空输入既有错误保持。
- `heal` 带 tolerance 对 1e-2 间隙有效、默认 1e-6 仍不吞大间隙；`removeDegenerateEdges` 对含退化边的面/壳拓扑数量变化正确。
- CQ `planarCap`、`clean` 迁移后的回归用例。

### F6 BREP 文本/二进制 IO 扩口（P0）

**目标**：让 `exportBrep` / `importBrep` / `exportBin` / `importBin` 全部走 `cad.*`，消除 CQ BREP IO 本地分支。

**现状证据**

- `api/export-brep.ts`：`exportBrep(shape)` 返回 `string | undefined`，经 `hostGate('exportBrep', ['node'])` + engine gate `['occt']`；底层 `getOcctKernel().toBREP(handle)`。
- `api/import-brep.ts`：`import_brep({ asset })` 只支持资产容器 key，读取 `getBackends().assets.resolveByKey(asset)` 的字节后 `loadBrep`；无 raw text/bytes 入参。
- `occt-wasm@5.28.0` 已暴露 `toBREP(shape)`、`toBREPBinary(shape)`、`fromBREP(text)`、`fromBREPBinary(bytes)`（`index.d.ts` / `raw-types.d.ts`）。
- CQ `workplane.ts` 的 exportBrep/importBrep/exportBin/importBin 当前直接调 `OCCT` 原生方法；`brep-io.test.ts` 已覆盖文本与二进制 round-trip。

**方案**

1. 扩展 `cad.import_brep` 输入归一（保留现有 `{ asset }` 且不改变其行为）：
   - 新支持 `{ text: string }`：走 `kernel.fromBREP(text)`，再按现有导入契约构造 Shape、roleTable（沿用 `imported:<i>` 与 multi-solid compound 规则）；
   - 新支持 `{ data: Uint8Array }`：走 `kernel.fromBREPBinary(data)`，后续收养/roleTable 与文本路径一致；
   - 继续要求 occt 引擎；非法文本/空 bytes 报明确错误（如 `E_IMPORT_BREP_BAD_TEXT` / `E_IMPORT_BREP_BAD_DATA`）；`asset` 与 `text`/`data` 互斥。
   - 同步更新 `arg-spec.ts`/JSDoc 生成物；既有 `{ asset }` 示例保留为唯一推荐资产导入写法，新增 `text` / `data` 示例分别列出。
2. 新增数据导出函数（与 `exportBrep` 同属“非 Shape 返回值”的普通函数形态，不塞进 defineOp）：
   - `exportBin(shape): Uint8Array | undefined`：先 `hostGate('exportBin', ['node'])`（与 exportBrep 一致的宿主策略；若后续 CQ 证明需要在非 node 宿主取字节，再单独提案修改 HostEnv 策略，不在本计划默认放开），engine gate `['occt']`，调用 `getOcctKernel().toBREPBinary(handle)`；校验非空后返回。
   - 说明：`exportBrep` 的现有 host gate 在 CQ 使用 `createNodePorts()`（`hostEnv: 'node'`）时可通过；**先按现状验证 CQ 调用路径**，不为了 CQ 的旧注释贸然放宽浏览器/weapp 门禁。
3. （可选以便 CQ 直接对称迁移）新增 `importBin(data: Uint8Array): Shape` 包装函数或 op：复用 `fromBREPBinary` + 与 `import_brep` 相同的收养/roleTable 逻辑；若通过 `import_brep({ data })` 已足够，CQ 可统一改走该入口。计划建议同时提供 `importBin` 以匹配 CQ API 形态，内部调用同一实现，避免两份解析逻辑。
4. 不涉及 `occt-wasm` 修改；若后续发现 `fromBREP`/`fromBREPBinary` 对大文件释放/句柄生命周期有问题，另记入内核风险。

**修改文件**：`packages/core/src/api/import-brep.ts`、`packages/core/src/api/export-brep.ts`（或拆 `api/brep-io.ts`）、`packages/core/src/api/index.ts` / `api/api-namespace.ts`（导出/命名空间）、`api/surface/arg-spec.ts` + 生成物、测试。

**测试与验收**

- `box(1,1,1)` 文本 round-trip：体积/面数/有效性；空心盒 12 面拓扑不扁平化；非法文本/空 bytes 报错。
- 二进制 round-trip 同上；`exportBin` 返回 `Uint8Array` 且非空；`importBin` 接受 `Uint8Array`；`import_brep({ text })` / `{ data }` 等价。
- 混合调用：`exportBrep → import_brep({ text }) → exportBin → importBin` 全链路有效。
- CQ `brep-io.test.ts` 迁移后的用例（含 DSL 字节跨边界用例）通过。

### F7 `extrude` 的 `both+upTo`、`next` 规则与 `draftPrism.paramDims`（P1）

**目标**：补齐 `cad.extrude` 剩余可纯 faijs 解决的 up-to/both 语义与错误注释，并修正 `draftPrism` 单位缩放元数据；taper 本体继续留给 occt-wasm（见阻塞清单）。

**现状证据**

- `api/extrude.ts:198-232`：`ExtrudeOptions` 有 `both?: boolean`、`upTo?: ExtrudeUpTo`、`backwardUpTo`、`backwardLength`，但 `assertExtrudeOptions`（483-505 行附近）在 `both === true` 时与 `upTo/backwardUpTo/backwardLength/through` 全部互斥，CQ 的 `extrude(until, both=True)` 无法委托。
- `api/up-to.ts:261` 附近注释仍写 “面中心投影近似”，但实际实现已是射线法（`resolveNextFacePlane` 等）；需核对 `'next'` 对 **in-solid 面跳过** 的规则是否与 CQ 一致并修正注释/实现。
- `api/solid-offset/index.ts#draftPrism`：`paramDims: { direction: 'length', angleRad: 'angle' }`；`direction` 是 `[dx,dy,dz]` 方向向量，不是单一长度标量，按 `'length'` 参与单位缩放会错误缩放向量；应改为 `'plain'`（或只保留 `angleRad: 'angle'`），JSDoc 同步说明“方向向量长度即挤出距离”但不标为 length 维度。
- `api/extrude.ts` 当前无 `taper` 字段；不要在本轮误以为已存在。

**方案**

1. `both + upTo`：
   - 移除 `both:true` 与 `upTo`（及 `backwardUpTo` 可选组合）的粗粒度互斥；按语义支持：
     - `both:true, upTo:<target>`：沿 +normal 拉伸到正向目标面，再沿 -normal 拉伸到反向目标（当目标为 `'next'`/`'last'`/`'first'` 时分别在两侧基体内解析；当目标是显式面选择器时，仅在反向能解析到唯一/合法目标时支持，否则明确报错，不静默退化成单向）；
     - 两次拉伸得到的实体以输入面为内部平面，`union` 成单个实体（若 `combine:'cut'` 按既有切割语义处理）；
     - 与 `backwardLength`/`through` 的互斥关系保持并给出清晰错误码；
   - 复用 `extrude.ts` 内部已有 helper/两次单侧调用，不另造内核参数。
2. `next` 规则：
   - 写一个与 CQ 语义对照的最小用例集（射线命中凸起/凹槽/内部面），核对 `resolveNextFacePlane` 是否跳过位于起始实体内部/与起点重叠的面；若不一致，在 `api/up-to.ts` 的候选过滤中修正，更新第 261 行注释；
   - 不改内核射线原语（只做 faijs 过滤/选面逻辑）。
3. `draftPrism.paramDims`：`direction` 从 `'length'` 移除（改 `'plain'` 或删掉键），保留 `angleRad: 'angle'`；补一个单位缩放或参数维度测试防止回归。
4. 不实现 `taper` 字段；在 `ExtrudeOptions` JSDoc 中如提到 taper 须明确当前不支持（或完全不提，避免误导）。

**修改文件**：`packages/core/src/api/extrude.ts`、`packages/core/src/api/up-to.ts`、`packages/core/src/api/solid-offset/index.ts`、`api/surface/arg-spec.ts` + 生成物、测试。

**测试与验收**

- `both + upTo('next')` 与 `both + upTo(face)`：体积/面数对照预期（两个方向总长度）；单侧 `upTo` 与旧结果不变。
- `both + upTo` 冲突组合（`backwardLength`/`through`）报错明确。
- `'next'` 跳过 in-solid 面用例；旧 `upTo:'last'/'first'`/选择器回归。
- `draftPrism` 在单位缩放测试中方向向量不被错误缩放，角度仍按角度换算。

### F8 `sweepRaw` Pappus 守卫按模式跳过（P1）

**目标**：`sweepRaw` 在 `orientation:'auxiliary'`、`auxSpine` 或 `support` 存在时不做 Pappus 体积等式检查，避免对合法非 Pappus 扫掠误报；不改变 `normal` 模式的守卫。

**现状证据**

- `api/sweep-advanced.ts:199` 无条件调用 `assertSweptVolumeMatches(...)`；文件头注释已经承认 `law`/`support`/`auxSpine` 会把料推到脊柱包围盒外并冲突（第 7-9 行），但守卫条件未覆盖 `orientation === 'auxiliary'`/`auxSpine`/`support`。

**方案**

1. 引入显式 `hasNonPappusMode = orientation === 'auxiliary' || auxSpine !== undefined || support !== undefined || law !== undefined`（先核对当前 `law` 分支是否已跳过；若已跳过则合并条件），仅当 `!hasNonPappusMode` 时执行 `assertSweptVolumeMatches`。
2. 保持 `assertSweptVolumeMatches` 本身不变（仍用于 normal/frenet/fixedUp 等 Pappus 适用模式）；不新增业务判定进内核。
3. 更新 JSDoc/类型注释，明确哪些选项豁免守卫。

**修改文件**：`packages/core/src/api/sweep-advanced.ts`、测试。

**测试与验收**

- `orientation:'auxiliary'` + 合法导引线扫掠不再触发 Pappus 误报；`support` 扫掠不再误报；`auxSpine` 不再被守卫拦截（若内核本身仍不支持某组合，让其自身错误可见，不在 faijs 伪装通过）。
- 普通 `normal` 模式下的面积×长度不匹配仍触发 Pappus 错误（回归）。

### F9 `clean` 全链路：`unifySameDomain` 非平面收口与容差修复入口（P1）

**目标**：让 CQ `clean` 与 `cleanShapes` 不再需要 L1 回退：`cad.unifySameDomain` 能按显式全类型处理非平面面合并；`cad.heal`/`cad.fixShape`/`removeDegenerateEdges` 能提供带容差的完整链。

**现状证据**

- CQ `workplane.ts:3141-3167#clean` 已尝试 `cad.fixShape` + `cad.unifySameDomain({ kinds: ['plane','cylinder','cone','sphere','torus','bspline'], validate:false, onInvalid:'fallback' })`，但某些非平面组合仍走 catch 回退 `kernel.fixShape → removeDegenerateEdges(tol) → healSolid(tol)`；`cleanShapes`（约 704 行）仍直接用 L1 `kernel.simplify`（注释说 `cad.unifySameDomain` 对非平面失败）。
- `api/feature-repair.ts:195-230`：`kinds` 只允许 6 个字符串，守卫是“未列入 kinds 的类型面数发生变化就判违规”；`kernel.unifySameDomain` 实际由底层做全部同域合并；若 `surfaceType` 返回 `'bezier'`/`'offset'`/`'other'` 等类型，既不在 allowed 也不在可传 kinds 中。
- `api/generated/topology.ts` 有 `cad.fixShape`、`cad.heal`、`cad.simplify`；`cad.simplify` 已包装 `kernel.simplify`，CQ `cleanShapes` 可直接改用它（CQ 侧切换，无需 faijs 改）——但需 faijs 测试确认其在非平面上行为一致。
- `heal`/`healSolid` 无容差（见 F5）。

**方案**

1. 重现 CQ `clean` catch 的真实错误（用 `test_clean` 对应 wedge/非平面用例写 faijs 回归测试），确认是 `cad.fixShape` 返回问题、`unifySameDomain` 守卫误伤、还是 `isValid` 校验。
2. 扩展 `UnifySameDomainOptions.kinds`：
   - 接受 `'all'` 简写（等价于允许所有实际 surface type，包括 `'bezier'`/`'offset'`/`'other'`；
   - 或直接把允许集合扩展到 `surfaceType` 的完整枚举并在 JSDoc 列出；推荐同时支持 `kinds: 'all'`，保留数组写法。
   - 错误信息提示用 `kinds:'all'` 或配置具体类型；`onInvalid:'fallback'` 语义保持。
3. `cad.simplify` 与 `unifySameDomain` 的分工写清：`simplify` 直接走 `kernel.simplify`（等价于 L1 的 relaxed `ShapeUpgrade_UnifySameDomain`），`unifySameDomain` 提供类型守卫/`validate`/`onInvalid` 选项；确保两者在典型非平面（球/圆柱/圆环）上都有测试，CQ `cleanShapes` 可无回退地改用 `cad.simplify`。
4. 结合 F5 的 `heal` 容差与 `removeDegenerateEdges`，补 `fixShape`/`heal` 的串联测试；若 `cad.fixShape` 对非平面失败，定位并修复其 op 包装（不新增内核能力）。
5. `clean` 语义不额外造 `cad.clean` 特化 op（避免重复组合）；CQ 保留组合调用即可。

**修改文件**：`packages/core/src/api/feature-repair.ts`、`api/brep-operations/healingFns.ts`（若 fixShape 校验需调整）、测试；生成物若 `kinds` 类型变化影响 `api.d.ts`。

**测试与验收**

- 带球/圆柱/圆环同域面的实体：`cad.unifySameDomain(shape, { kinds: 'all' })` 合并后有效，面数下降；默认 `kinds:['plane']` 仍拒绝非平面意外变化（防回归）。
- `cad.simplify` 与 L1 `kernel.simplify` 结果面数/体积一致（含 wedge 等非平面用例）。
- CQ `clean`/`cleanShapes` 对应测试迁移后无回退分支命中（可在测试中断言未走 fallback 或直接删分支）。

### F10 `sewAndSolidify` 凹顶点壳定向修复（P1）

**目标**：修复 `testClosedShell__s3`（`kernel:occt-wasm-shell-reflex-vertex`）所暴露的凹顶点缝合实体定向问题，优先在 faijs op/L1 包装层用已有内核方法完成。

**现状证据**

- `api/feature-repair.ts#sewAndSolidify` 直接调用 L1 `kernel.sewAndSolidify(handles, tolerance)` 并 `adopt` 结果，没有 `ShapeFix_Solid`/有效性/定向后处理。
- 旧总计划第 333 行指出：该用例先最小复现，检查 `BRepBuilderAPI_Sewing` 后的 `ShapeFix_Solid`/`BRepCheck_Analyzer` 错误码；若 `sewAndSolidify` 缺少 `ShapeFix_Solid` 定向壳步骤，属于现有缝合封装流程修复。

**方案**

1. 先写一个 faijs 最小复现测试（凹顶点 box 壳面组，来自 CQ `testClosedShell__s3` 几何），记录当前 `sewAndSolidify` 输出：`isValid`、体积符号、壳/面定向。
2. 若确认仅缺定向/修复：
   - 在 faijs `sewAndSolidify` 包装层（或 occt L1 `sewAndSolidify` adapter，不修改 occt-wasm C++）在缝合结果上调用现有 `kernel.fixShape` 或 `kernel.healSolid`（可先试 `fixShape`，仅在结果仍为 solid/合法时采用；保留失败时原结果+错误码策略）；或将定向修复作为 `sewAndSolidify` 的自有后处理步骤，避免影响 `sew`。
   - 若 `fixShape` 不能修复，检查 occt-wasm 是否已有 `orientSolid`/`reverseShape` 等已有方法可组合；仍无法解决再记入 occt-wasm 阻塞清单，不在 faijs 伪造外壳。
3. 增加行为测试防止对正常壳引入额外退化或改变拓扑。

**修改文件**：`packages/core/src/api/feature-repair.ts`、必要时 `packages/core/src/occt-kernel/occt-primitives.ts`、测试。

**测试与验收**

- 凹顶点壳组缝合后实体 `isValid`、体积为正且与参考体积一致、面数吻合；普通 6 面 box `sewAndSolidify` 结果不退化。
- `sew`（只缝合不固化）行为不变；tolerance 透传仍生效。

### F11 拓扑演化记录补齐（P1）

**目标**：把 `cad.evolution` / `evolutionImages` 对 `imprint` 与 extrude/sweep/loft 子形状（sides）的覆盖补齐，解除 CQ `history:images`（2 条）与 `op:history-subshape`（3 条）。

**现状证据**

- `topology/evolution-query.ts` 已定义 `ShapeEvolution`、`EdgeSubShapeEvolution`、`CapsEvolution`、`SpineGeneratedFaces`、`evolutionImages()`；但 CQ 的 `history.test.ts` 只验证了基础 subtract/extrude generated(edges)/loft records，尚缺 `imprint` 的 images 与 sweep/loft/extrude 的部分 side subshape 记录。
- CQ `imprint.test.ts` 注释说明 `imprint` 走 boolean/fuseAll 路径，历史记录目前只有部分映射；具体 blocked parity 标签见总计划第 57–58、334 行。

**方案**

1. 先在 faijs 编写对应回归探针测试，明确每条缺失项：
   - `imprint(b1,b2)` / `imprint(b1,b3)`：`cad.evolution` 对输入 solid 的面在结果中的 `modified`/`unchanged` images 是否缺失，补齐 boolean/fuseAll 的进化映射（`fuseWithHistory` 已有，检查 `api/booleanFns` 是否正确传递并保留双输入）。若当前 `imprint` 映射到 `fuseAll` 丢失双父本，改成逐次或保留映射的合流逻辑（仍走已有内核调用，不改内核）。
   - extrude/sweep/loft `sides`：补 profile 边 → generated side face 的 `edges.generated` 记录或 subshape 关系映射；优先使用内核已有的 `extrudeWithHistory` / `sweepWithHistory` / `loftWithHistory` 输出，不新增 occt-wasm 方法；若某 op 没有对应的内核 history 字段，先尝试从拓扑几何稳定推导（边界/相邻关系），并记录 `coverage` 降级规则而非伪造 `exact`。
2. 保证 `evolution` 报告 JSON 安全、无会话 hash，命名/`Provenance` 不与 roleTable 冲突。
3. 更新 CQ 对应测试前，先只验证 faijs API 返回的 records/images 数量与 `isValidShape`；CQ 迁移后跑 parity。

**修改文件**：`packages/core/src/topology/evolution-query.ts`、`packages/core/src/brep/face-evolution.ts`、相关 op（`api/extrude.ts`、`api/sweep*.ts`、`api/loft*.ts`、boolean/imprint 所在文件）、测试。

**测试与验收**

- imprint 两例：`history.images(input)` 能返回有效 shape 且 coverage 为 exact（或按实际能力如实标注）；不出现空 images。
- extrude/sweep/loft：`generated(edges)` 返回 side faces 数量正确且有效；coverage 不倒退。
- 既有 `history.test.ts` 与 `evolution-query` 测试回归。

### F12 可选：新增 CQ 语义楔台体 op（P2）

**目标**：仅当要求 `wedge` 完全委托时为 CQ 7 参数 `MakeWedge` 语义提供 faijs 组合 op；当前 CQ 本地 loft 组合已通过 parity，因此本项不阻塞主链路。

**现状证据**

- 现有 `cad.wedge({ width, height, angleDeg, length })` 是三角楔（`api/primitives.ts:603-632`），与 CQ/OCCT `MakeWedge(dx,dy,dz,xmin,zmin,xmax,zmax)` 语义不同。
- `occt-wasm@5.28.0` 未绑定 `makeWedge`；但该几何可由“两个矩形/点截面 wire + 放样/封面/缝合成实体”纯 faijs 组合得到（CQ 本地代码就是这么做的），无需新内核原语。

**方案**

- 新增独立 op（建议工作名 `cad.wedgeFrustum` 或 `cad.wedgeBlock`，不重载现有 `cad.wedge`，避免两种语义混在一个 op）：
  - 参数：`{ dx, dy, dz, xmin, zmin, xmax, zmax }`（或位置形式），可选 `origin?`/`centered?`? 仅放几何构建，`centered/combine/clean` 留在 CQ 层组合；退化顶面（`xmin===xmax && zmin===zmax`）走点截面/尖顶；
  - 实现：用 `wireFromEdges`/`faceFromWire`/`loft`/`sew`/`makeSolid` 组合，复用 CQ 已验证的角点配对顺序，确保 `isValid` 且体积/面数与参考一致。
- 该 op 需更新 `arg-spec`、symbol table、api.d.ts、docs inventory、测试；若用户认为不必要，可在 CQ 保留本地组合，不纳入本轮 faijs 修改。

**验收**：与 CQ `wedge` 一组参考体积/bbox/面数一致；退化顶面、负坐标范围、顶点顺序镜像等边界用例；不改变现有 `cad.wedge`。

### F13 可选：`faceOn` 多面/复合面输入展开（P2）

**目标**：`api/wire-on.ts#faceOn` 接受复合面（compound）或多个 face Shape，自动展开所有子面，减少 CQ 侧预处理；**不声称解决精确 UV pcurve 缺口**（该部分需 occt-wasm O-7）。

**现状与方案**

- 目前 `faceOn` 的 `faces` 是 `Shape[]` 且假定每个都是单面；遇到 compound 时需调用方先拆。增加归一：输入 `Shape | Shape[]`，若某输入是 compound，则用 L1 `getSubShapes(..., 'face')` 展开为多个 face Shape 并逐面映射；空面/无 face 报既有 `E_FACE_ON_NO_FACE` 类错误。
- 测试：平面/球面 host 上输入 compound 与显式多面列表结果一致。
- 注意：若展开后的面仍需要 UV 空间精确表示（非平面周期面、文字轮廓等），在 occt-wasm 提供 `interpolateUVCurveOnSurface` 前仍可能不满足全部 parity；本项只做输入展开与回归，不阻塞验收其他 P0/P1。

### F14 `PointInPlane` 三零件装配求解诊断（P2）

**目标**：对 `test_PointInPlane_3_parts__box_and_vertex` 先做最小复现，确认问题在 faijs `api/assembly` 求解器还是在 CQ 约束构造/映射；若在 faijs，则修复求解器中的 `point_in_plane` 约束项。

**现状与方案**

- 相关实现：`api/assembly/solvers/global-solver.ts` 的 `point_in_plane` 残差（第 144–150 行）与 `pushCoincident`/`pushDistance` 构造（第 735–773 行），其中平面法向/原点与点坐标经 `markerPoint`/`markerDir` 变换。
- 复现步骤：用 CQ 测试几何（3 parts：box + vertex + …）构造最小 faijs 装配；检查初始残差、雅可比秩/DOF、是否过约束或 `point_in_plane` 符号/变换顺序导致收敛到镜像/未收敛。
- 若定位为 faijs：
  - 修正约束项或求解收敛逻辑（保持其他装配测试）；
  - 增加对应 faijs 回归测试（含 `>X`/`<X` 面选择对照，类似 CQ `assembly-n3-mutation.test.ts`）。
- 若定位为 CQ 侧约束映射/测试期望，记录结论，faijs 不改代码。

### F15 loft/cutThruAll 探针（P2）

**目标**：对 `test_loft__r4`（共面截面）、`test_loft_to_vertex__c`（退化 compound/点截面）、`testPolygonPlugin__s`（多边形 `cutThruAll` 崩溃）先最小复现，判断 faijs 前置处理能否解决；不在未确认根因时改内核或写特判。

**方案**

- `loft`：检查共面/重合截面、点截面输入在 `api/loft.ts`/`loftAdvanced` 归一阶段是否被错误传为普通 wire；如只需 faijs 侧去除重复截面/规范化退化顶点 wire（通用几何前置规则，不依赖 CQ 业务判断），则落地并加测试；若需要 occt-wasm 新能力/修复，记入阻塞清单。
- `cutThruAll`：用最小多边形轮廓 + `cad.extrude({ through })` + `cad.subtract`（或 CQ 多边形插件对应 faijs 组合）复现崩溃；先判断是输入构造（多边形 wire/三角形化）还是布尔内核崩溃；faijs 侧能规避则修，否则记阻塞并保留最小回归用例（xfail/skip 需遵循测试卫生基线）。
- `ref:step-roundtrip-drops-part`、`comparator:mixed-dim-boolean` 属参考数据/比较口径，不在 faijs 几何修改范围，另案处理。

## 5. 开发波次与提交顺序

建议按“解除 CQ 本地分支最多、风险最低”排序，每项独立提交代码+测试+文档（遵循仓库规则）：

1. **Wave 1（P0 主链路）**：F6（BREP IO 无新几何风险）→ F1（twistExtrude）→ F2（shell/offset）→ F3（fillSurface）。
2. **Wave 2（P0/P1 特征补齐）**：F4（显式边 fillet/chamfer）→ F5（wire 串链 + heal 容差 + removeDegenerateEdges）→ F7（extrude both/next + draftPrism）→ F8（sweepRaw 守卫）。
3. **Wave 3（清理与演化）**：F9（unifySameDomain/clean）→ F10（sewAndSolidify 定向）→ F11（evolution 覆盖）。
4. **Wave 4（探针与可选项）**：F14（PointInPlane）、F15（loft/cutThruAll）先探针后决定；F12/F13 按产品是否要求完全委托再实施。

每项完成标准：

- 先写目标失败用例，再实现；只跑本项相关 vitest + 可能受影响的模块测试；全部通过后才跑静态门禁（`npm run lint` 相关、`npm run typecheck` / 指定 tsc、`npm run doc-sync`、必要时 `node scripts/ci.mjs --profile=pr-fast`，不盲跑全量 CI）。
- 新/改公开 API 同步 `test-d`、类型生成与 `docs/ops-api-inventory`；生成文件只经脚本重建。
- 提交信息英文 conventional commits（如 `feat(core): add cad.fillSurface op wrapping occt fillSurface`）；文档与对应代码同次提交；推送同时推 gitcode 与 github（按仓库远端配置）。
- 每项完成后，在 `../faijs-cadquery` 对应本地分支补委托迁移与 parity 用例（另案 PR/提交；本轮只输出 faijs 侧计划与实现前提）。

## 6. 验收总览（对应 CQ 剩余标签/测试）

完成上述 P0/P1 后，以下 CQ 本地路径应可移除本地实现并走 `cad.*`（迁移完成后由 CQ 侧验证）：

- `twistExtrude`（负角度、内孔）→ F1
- `shell` / `hollow`（`intersection`、正厚度向外、无待删面）→ F2
- `cap` / `Face.makeNSidedSurface` / `interpPlate` 封口部分 → F3（`interpPlate` 若有 `thicken` joinType 需求仍需等阻塞清单 O-8）
- `fillet` / `chamfer` 的 faceSel 派生边 → F4
- `planarCap`、`clean` 收尾 → F5（配合 F9）
- `exportBrep` / `importBrep` / `exportBin` / `importBin` → F6
- `extrude` both+upTo、`next` 相关 → F7（`taper` / `BRepFeat_MakeDPrism` 仍阻塞）
- `sweep` 非 Pappus 模式的误报消除 → F8（多截面/auxSpine CE 等仍阻塞 O-1/O-2）
- `cleanShapes` 可直接使用 `cad.simplify`；`clean` 无 L1 回退 → F9
- `testClosedShell__s3` → F10
- `history:images`（2 条）、`op:history-subshape`（3 条）→ F11
- 可选：`wedge`、`faceOn` 多面展开、PointInPlane、loft 探针。

faijs 侧验收命令（每项合并前至少执行）：

- 相关 vitest：`npx vitest run <受影响测试文件>`（在 `packages/core` 或根目录按现有脚本）。
- 类型检查：`npx tsc --noEmit -p packages/core/tsconfig.json` 及公开类型测试对应 job。
- 静态：`npm run lint`（或 `node scripts/lint-all.mjs` 相关）、`npm run doc-sync`、按需 `node scripts/gen-type-tests.mjs --check`。
- 全部受影响测试通过后再跑 `node scripts/ci.mjs --profile=pr-fast`；不通过时只重跑失败测试并定位，不重复盲跑全量 CI。

## 7. 阻塞清单：需要修改/升级 occt-wasm 才能实现（本轮不做）

以下项不在本计划实施范围；后续 occt-wasm 提供能力或发布新版本后，再按“薄包装 + faijs op”方式补：

| 项目 | 需要的 occt-wasm 能力/状态（当前 5.28.0 现状） | 后续 faijs 侧工作 |
|---|---|---|
| 多截面扫掠（`cad.sweepSections` / CQ `multisection`） | 需 `MakePipeShell` 多 `Add` 的纯原语；5.28.0 无 | 新增 faijs op（组合端面 fillSurface 等） |
| `auxSpine` 的 `CurvilinearEquivalence` / guide contact 精确语义 | 已有辅助线 sweep 参数，但 CQ 的 CE/接触语义仍需参数映射/内核核对（O-2） | 待内核确认后补 faijs 选项 |
| `cad.project`（法向/柱面投影） | `BRepAlgo_NormalProjection`、`BRepProj_Projection` 未绑定（5.28.0 无） | 新增 op（含外/内环建面） |
| `cad.remove` / `splitShapeBy/replaceFacesOnSolid` 的 ReShape 替换 | `BRepTools_ReShape` 未绑定（5.28.0 无） | 新增 op 包装（纯收集/替换） |
| `extrude` 的 `taper`（普通与 until-face） | `LocOpe_DPrism`（O-5）与 `BRepFeat_MakeDPrism`（O-5b）未绑定；5.28.0 的 `draftPrism` 走 `BRepOffsetAPI_MakeDraft`，不等价 | occt-wasm 绑定后，faijs 在 `extrude` taper 分支显式路由并保留 `draftPrism` 旧语义 |
| `approximateCurve` 的 degree/smoothing 选项、`approximateSurface` | `GeomAPI_PointsToBSpline` / `PointsToBSplineSurface` 完整参数未绑定（现有 `approximatePoints(points, tolerance)` 只有容差） | 内核扩参后 faijs 扩展第三参/新增 op |
| `faceOn`/`wireOn`/`edgeOn` 的任意曲面 UV 2D 曲线（`Geom2dAPI_Interpolate`） | 5.28.0 仅有 3D 点投影的 `edgeOnSurface`/`wireOnSurface`，无 `interpolateUVCurveOnSurface` | occt-wasm O-7 后替换 faijs 近似路径；F13 只做输入展开 |
| `cad.thicken` 的 `joinType`（CQ `interpPlate` 需要） | 5.28.0 `thickenWithHistory` 只有 thickness/tolerance，无 joinType；`shellWithHistory`/`offsetWithHistory` 有 joinType | 内核给 `thickenWithHistory` 加 joinType 后仅扩 faijs 参数/透传 |
| `cad.split` 的 `fuzzyValue` | occt-wasm 仓库 HEAD `cabde82` 已有 `splitWithOptions`，但 5.28.0 未发布；faijs 当前只有 `split(input, tools)` | 升级依赖到含该方法的发布版后，加 options schema + 透传 + 测试 |
| `cad.offset2d` 多区域输出核对 | 需核对/完善 `offsetWire2D` 是否收集所有结果环（O-9）；faijs 当前直接透传 | 内核确认后决定是否在 faijs 侧合并/校验输出 |
| `importXCAFFromSTEP` 子形状名称/颜色/层与 STEP 导出元数据 | occt-wasm XCAF Layer/ColorSurf/STEP writer 参数（O-10）未齐 | 内核补齐后扩 faijs 导入/导出选项 |
| XCAF XML/Bin CAF 文档读写（与二进制 BREP `toBREPBinary` 不同） | occt-wasm 无 XML/Bin CAF 文档接口（O-11） | 后续新增文档级 IO op |
| `draft` 中性面（原 O-12） | **已由 occt-wasm 5.28.0 支持**，faijs 已透传，CQ 已委托 | 无 |

> 说明：本清单中的 `splitWithOptions` 等虽在 occt-wasm 源仓库 HEAD 有代码，但本轮约束是“不修改 occt-wasm”，且 `faijs` 依赖解析到已发布的 5.28.0，因此不能把 HEAD 未发布能力当成可用能力写入 faijs。

## 8. 风险与待确认项

1. **occt-wasm 版本漂移**：`^5.24.1` 未来可能解析到更新版本；实现时以锁文件实际安装的 5.28.0 为准并写清最小版本要求。若 CI 升级到含 `splitWithOptions` 的版本，可另开小项把 `fuzzyValue` 接入，不影响本计划。
2. **shell 向外路径**：`shellWithHistory` 对向外凹边无 fallback，而不能静默用无历史 L1 导致 roleTable 断流；实现时需在“历史精度”和“几何成功”之间给出明确策略（优先公共 `shell` wrapper + 几何角色重建，并标注演化降级），测试覆盖凹边。
3. **fillSurface 参数命名**：faijs 层 `supportFace`/`continuity`/`points`/`guides`/`initSurface` 的命名需与现有 JSDoc/生成文档一致；生成物由 `gen:surface` 重建，不要手改 `api/generated/*`。
4. **F4 显式边与 compound**：CQ 传入的边句柄属于 solid；若跨 compound 分属不同成员，必须要求 `partIndex` 或明确拒绝，避免隐式错配。
5. **F11 演化覆盖**：`cad.evolution` 的 `exact` 覆盖必须以真实内核历史/可验证映射为依据；不能为满足 CQ 标签把降级结果标成 `exact`。若某项没有内核历史且无法稳定推导，移入阻塞清单并记录。
6. **F7 `both+upTo` 语义**：实现前用 CQ `extrude(until, both=True)` 的参考体积/方向确认“双向都到目标面”还是“仅单向/对称长度”，避免凭猜测写反；测试先行。
7. **F10/F15 根因归属**：先最小复现；如果本质是 occt-wasm 内核算法缺陷而非 faijs 包装步骤，不在 faijs 写业务特判，转入阻塞清单并保留回归用例。
8. **命名决策**：F12 的 7 参数楔台体 op 名称（`wedgeFrustum`/`wedgeBlock` 或其他）以及是否必须完全委托，需要在实施前确认；不重载现有 `cad.wedge`。