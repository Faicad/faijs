# faijs / occt-wasm 承接 faijs-cadquery 几何需求开发计划方案

> 日期：2026-12-25｜状态：**方案（部分 CQ 侧已完成）**
>
> **已完成的部份**（`faijs-cadquery` 仓，commit `0ffc520`）：`twistExtrude`（正角度）、`helix`、`clean`、`faceFromPoints` 四项已在 CQ 侧委托给 faijs 标准 op，不再使用本地几何算法。详见 §4.1 F-2、§4.2 B 表对应行。
>
> 方案目标仓库：
> - `C:\my\Faicad\faijs`（`@faicad/faijs`，本文核对基线 commit：`fdb921f2`）
> - `C:\my\Faicad\occt-wasm`（本文核对基线 commit：`cabde82`）
>
> 下游需求与验收消费方：`C:\my\Faicad\faijs-cadquery`（本文核对基线 commit：`3fcd25f`）
> 原始需求文档：`C:\my\Faicad\faijs-cadquery\docs\plans\2026-12-23-op-delegation-and-faijs-gaps-plan.md`
>
> 约束遵守：本文件只写方案，不实施代码；按本仓规则，`docs/plans/` 文档不要求中英双语配对，也不被非 `docs/plans/` 文档反向引用。文中所有“已存在 / 不存在 / 当前状态”均以本方案写作时读取的源码、`cad` 符号表（226 个符号，`packages/core/src/lang/symbol-table.generated.ts`）、`occt.*` 命名空间（142 个方法）与下游 `tests/manifest.json` 实测结果为准，不沿用 12-23 文档中已过时的判断。

---

## 1. 用户原始要求

> 阅读这份文档C:\my\Faicad\faijs-cadquery\docs\plans\2026-12-23-op-delegation-and-faijs-gaps-plan.md， 它对本项目faijs有很多开发需求。请全面梳理这些需求，以及目前faijs的已有的能力，分析每个需求应该如何满足，是提供新的faijs的api，还是已有的功能组合就可以，还是需要occt-wasm进一步的支持。全部分析清楚。写一份本项目和occt-wasm项目的开发计划方案出来。

---

## 2. 总体结论（先给答案）

原需求文档把约 30 余项 CQ 本地几何入口和 F-1..F-9 九个缺口列为待开发项。逐项核对源码与上游 CadQuery（`C:\git\CADQ\cadquery`）真实 OCCT 调用后，结论是：

1. **绝大多数（约三分之二）需求不需要新建几何内核原语，也不需要新建 faijs API**，而是“faijs 已有 op + 参数/选项补齐或薄组合 + CQ 适配层接线修正”。原需求文档最大的偏差，是把 **CQ 本地没委托给 faijs**（如 `twistExtrude` 在 CQ 里自己做了 32 段 `rotate + loft`）误判成 **faijs 没有该能力**。
2. **真正需要新增 faijs 主命名空间（`cad.*`）标准 op 的只有 7 个**（其中 `cad.sweepSections`、`cad.remove`、`cad.project`、`cad.approximateSurface`、`cad.fillSurface` 里部分依赖 occt-wasm 新绑定，`cad.offsetWire2D` 基本复用已有内核绑定，`cad.twistExtrude` 则只需改参数不改名）。另有少量**现有 `cad` op 的可选参数/输入类型扩展**（不破坏旧签名）。
3. **真正需要 occt-wasm 支持的新增 OCCT 原语为 6 组、现有绑定修补为 5 处**（详见第 5 章与第 7 章）：
   - 新增原语：多截面扫掠（多次 `Add` 的 `BRepOffsetAPI_MakePipeShell` + `SetMode(gp_Ax2)`）、法向投影（`BRepAlgo_NormalProjection`）、柱面投影（`BRepProj_Projection`）、子形状移除（`BRepTools_ReShape`）、拔模棱柱（`LocOpe_DPrism`，以及按需评估的 `BRepFeat_MakeDPrism`）、UV 空间二维样条插值成边（`Geom2dAPI_Interpolate` + `BRepBuilderAPI_MakeEdge(curve2d, surface)`），外加曲线/曲面逼近的完整构造参数（`GeomAPI_PointsToBSpline` / `GeomAPI_PointsToBSplineSurface` 的 `DegMin/DegMax` 与 variational smoothing 重载）。
   - 现有绑定修补/补齐：`thicken` 的 Face/Shell 分支 `joinType` 硬编码 `GeomAbs_Arc`（上游为 `GeomAbs_Intersection`）、`offsetWire2D` 多环结果完整性核对、`fillSurface` 的 `SetResolParam` 参数核对、`writeStep` 漏开 `SetLayerMode`、XCAF layer 工具（`XCAFDoc_LayerTool`）与 `xcafSetColor` 的 `XCAFDoc_ColorSurf` 支持。
4. **原需求文档中的 4 个“缺口”被实测证伪或改名**：
   - F-2 `twistExtrude`：`cad.twistExtrude` 已存在，且底层已经是与上游同构的“直线 spine + 螺旋 auxSpine（CE=false）”路线（`sweepFns.ts:497-560`）。只需补负角度和含内孔组合，并在 CQ 侧直接调用它。
   - F-3 `planarCap`：上游自由函数 `cap()` 不是平面封口，而是带 G1 支撑相切约束的 `BRepOffsetAPI_MakeFilling`；字面“按平面补壳封口”可用现有 `sectionByPlane/faceFromWire/sew/makeSolid` 组合。
   - F-5 `remove`：与 `cad.defeature` 确实不同，但 OCCT `BRepTools_ReShape` 纯绑定即可，上游 `Shape.remove` 就是逐个子形状 `Remove` 后 `Apply`（`shapes.py:1885-1897`）。
   - F-9 `assembly subshape`：STEP 成员级 name/color 往返与 STEP 导入子形状 label 已经通过；剩余 4 条 blocked 中，**子形状 name/color 在原生 OCP（OCCT 7.9）直读同一 STEP 时也复现失败**，不能当成普通绑定缺失承诺解决；真正确定的 occt-wasm 缺口是 **Layer 绑定和 `writeStep` 的 `SetLayerMode`**。
5. **布尔近重合 B-spline（`kernel:boolean-near-coincident-bspline`）有独立的既有工具链**：`occt-wasm` 的 `booleanOp` 与 faijs 的 `cad.boolean`/`union`/`subtract`/`intersect` **已经支持 `fuzzyValue`**，faijs 还有自动 fuzzy 恢复阶梯。必须先做“让 CQ 直接调 `cad.twistExtrude` / 新多截面扫掠原语使候选几何与参考同构”的对照实验，再评估 fuzzy 与比较策略；**严禁直接放宽容差掩盖差异**。

---

## 3. 基线快照与判定原则

### 3.1 当前下游 `manifest.json` 精确快照

核对时点 `faijs-cadquery` 的 `tests/manifest.json` 共 697 条：`ported=595`、`skipped=55`、`blocked=47`。47 条 `blocked` 的真实 `blockedBy` 分布如下（用于把方案任务精确挂到验收用例）：

| `blockedBy` 标签 | 条数 | 具体用例 | 归属分类（本方案结论） |
|---|---:|---|---|
| `kernel:sweep-multisection-pipe` | 5 | `test_sweep__r5/r7`、MultisectionSweep 的 `specialSweep`/`arcSweep`/`normalSweep` | C（occt-wasm 多 `Add` 原语）+ B（`cad.sweepSections`）+ A（路径切向用现有 `interpolateCurve` 接线） |
| `kernel:geomplate-surface-interpolation` | 5 | `test_interpPlate__plate_1/2/3/4/6` | A/C 组合验证（occt-wasm `fillSurface` 已绑，thicken `joinType` 需核对；先跑现有原语行为测试定位真实失败点，再决定修绑定还是修参数） |
| `kernel:boolean-near-coincident-bspline` | 4 | `circletorectSweep`、`testTwistExtrude__r`、`testTwistExtrudeCombine__r`、`testTwistExtrudeCombineCut__cut` | A 优先（改用 `cad.twistExtrude` 同构几何）+ 既有 `fuzzyValue` 实验矩阵；不改比较容差 |
| `op:assembly-subshape-import` | 4 | `test_assembly_subshape_import__*`（2）与 `test_assembly_multi_subshape_import__*`（2），覆盖 step/xml 等格式 | C（Layer 工具、`writeStep` layer mode、`ColorSurf`）+ A（CQ 侧按原型 label 写子形状元数据）+ 上游 OCCT 限制探针（独立提案决策） |
| `kernel:sweep-aux-spine-mode` | 3 | `test_sweep_aux__r1/r2`、`testSweep__result` | A/C 排查（CE=true 偏差与 CE 参数/`maxSegments` 上限/Pappus 守卫），见 §8 全局原因清单 |
| `op:prism-from-face` | 3 | `test_prism__res5/res6`、`test_prism_taper__res5` | A（`extrude` 组合已使 res5/6 体积正确；失败在拓扑面数或 taper）+ C（taper 走 `LocOpe_DPrism`） |
| `op:history-subshape` | 3 | `test_history_extrude__sides`、`test_history_sweep__side`、`test_history_loft__side` | faijs 演化/naming 接线（非新几何原语） |
| `op:project` | 2 | `test_project__res`、`test_text__r9` | C（`BRepAlgo_NormalProjection` / `BRepProj_Projection`）+ B（`cad.project`） |
| `project` | 2 | `test_project__res_ex`、`test_project__res_o_ex` | C（`BRepProj_Projection`）+ B（`cad.project` 含外环/内环建面） |
| `history:images` | 2 | `test_imprint__b1_imp`、`test_imprint__b3_imp` | 非本需求几何缺口（imprint 演化记录），保留 CQ 侧或 faijs `boolean` 演化补齐项，不进本轮 occt-wasm 新原语 |
| 其余 14 个单条标签（各 1 条） | 14 | `remove`（`test_remove__br`）、`op:faceOn`（`test_faceOn__f2`）、`op:offset2D-multi-region`（`testOffset2D__s`）、`kernel:loft-coplanar-sections`（`test_loft__r4`）、`op:splitByFace`（`testParametricSurface__r2`）、`op:sweep-sketch-sections`（`testSketch__r6`）、`kernel:BRepFeat_MakeDPrism`（`testCutBlindUntilFace__wp`）、`op:extrude-until-face`（`testExtrudeUntilFace__wp_ref`）、`kernel:occt-wasm-shell-reflex-vertex (K-23)`（`testClosedShell__s3`）、`kernel:crash-polygon-cutThruAll`（`testPolygonPlugin__s`）、`op:assembly-solve`（`test_PointInPlane_3_parts__box_and_vertex`）、`comparator:mixed-dim-boolean`（`test_name_geometries__assy`）、`ref:step-roundtrip-drops-part`（`test_assembly_step_import_roundtrip__assy`）、`ref:degenerate-compound-vertex`（`test_loft_to_vertex__c`） | 几何/拓扑项见 §4.2 与 §4.4 逐项分析；装配约束、比较器与参考数据项按各自归属处理，不在几何内核写特判 |

> 核对说明：上表共 24 个不同 `blockedBy` 标签，前 10 个多案例标签合计 `33` 条，后 14 个单条标签合计 `14` 条，总计 **`33 + 14 = 47` 条**（已用脚本从 `manifest.json` 逐条统计复核；实施与验收时以脚本读取 `manifest.json` 为准，禁止手改该文件状态）。

### 3.2 三类交付路径判据（与原需求 §1.1 对齐）

| 路径 | 定义 | 本项目（faijs）落点 | occt-wasm 落点 |
|---|---|---|---|
| **路径 A：已有能力直接调用 / 现有功能组合** | 几何语义已由 `cad.*` 标准 op 覆盖，或可由若干 `cad` op 确定性地组合得到 | 不改 op 或只改 CQ 适配层接线；必要时修正过时 JSDoc/类型注释 | 不改 |
| **路径 B：新增或扩展 faijs 标准 op / 参数** | 通用几何语义（其他 CAD 也会用），faijs 没有，或已有 op 缺关键输入类型/选项；但底层 OCCT 能力已被现有绑定覆盖 | 新增 `defineOp({ brep, ... })` 或扩展现有 op 的可选参数；`engines`/`paramDims`/`naming`/JSDoc 同步 | 仅在需要透传已绑定方法的新参数时做 TS/raw 参数扩展 |
| **路径 C：需要 occt-wasm 原语支持** | 语义必须由 OCCT 特定算法类（`MakePipeShell` 多次 `Add`、`BRepAlgo_NormalProjection`、`BRepProj_Projection`、`BRepTools_ReShape`、`LocOpe_DPrism`、`Geom2dAPI_Interpolate` 等）精确完成，组合无法等价表达 | 新增薄 op 调用新 L1/TS 方法；不做业务筛选或特殊容差猜测 | 只封装纯 OCCT 原语：输入句柄/数值，输出句柄；**不在内核写 CQ 业务判断**（如 innerShell 识别、最近环排序、in-solid skip 规则、UV 伪影猜测） |

补充红线（同时约束 faijs 与 occt-wasm）：

- `cad` 只有 BREP 一条链，`defineOp` 只用 `brep` 实现槽；不恢复 mesh 槽或运行时回退。
- `occt-wasm` 只包装 OCCT 已有原语，每个新暴露选项必须有“改变行为”的测试（证明开关确实生效），不能只写冒烟透传测试；新增选项面一次性设计完整，同时保持旧 raw 绑定兼容（优先新增方法，或在 TS wrapper 层做新旧分发）。
- faijs JSDoc 只写唯一标准写法；历史别名/兼容写法只作运行时兜底，不进 JSDoc、`@param` 或示例。
- faijs 公开 TS 签名变更同步更新 `test-d/*.test-d.ts`（正向 `expectTypeOf` + 负向 `@ts-expect-error`）；新增导出 API/参数同步覆盖 API 测试覆盖门禁（L1 引用 + L2 参数调用覆盖）。
- 测试 stderr 零容忍；故意触发错误的测试必须 spy `console.warn/error` 并断言。所有 `.skip` 必须登记 baseline（本方案不新增 `.skip`）。
- 版本号只准 `npm run set-version -- <ver>` 改，禁止手改任何 `version` 或 `@faicad/*` range。改代码前先 `git pull --rebase`（工作区有他人未提交改动时先确认归属、只 stage 本任务文件），代码与对应文档同一提交，conventional commits 英文。

---

## 4. 需求全面梳理与逐项满足方案

下面分四部分完整覆盖原需求文档：
- §4.1：原需求 F-1..F-9 逐项深度分析与结论（最核心）；
- §4.2：原需求 §2.1（已委托 10 项）与 §2.2（本地实现 31 项）逐项核对表；
- §4.3：原需求 §3 必须留在 CQ 的 6 类内容，对 faijs/occt-wasm 的要求；
- §4.4：F 清单之外但与当前 47 条 blocked 直接相关的几何项归属。

### 4.1 F-1..F-9 逐项深度分析

#### F-1 多截面 sweep（原文最高优先）——结论：路径 C（occt-wasm 多 `Add` 原语）+ 路径 B（`cad.sweepSections`）+ 路径 A（局部接线修正）

**需求原意**：`cad.sweep` 扩展支持 `sections` 多截面或新增 `sweepSections(sections, spine)`，支持 `MakePipeShell::Add` 多截面/多引导线，带孔截面外环+内环，验收 `testMultisectionSweep__*`（以及 `op:sweep-sketch-sections`、`test_history_sweep__side`、`testSweep__result`）。

**上游 CadQuery 真实实现**（`occ_impl/shapes.py:4630-4688` 的 `Solid.sweep` 与 `cq.py:3910-3950` 的 `Workplane.sweep`）：
1. 把 `pendingWires` 列表作为多个 profile，对**同一个** `BRepOffsetAPI_MakePipeShell(spine)` 逐个 `Add(wire)`（多截面**不是**多次 `pipeShell` 后 `fuse`）。
2. 截面不在脊柱末端、或脊柱为弯曲线（`specialSweep` 截面 1 在 x=-10、截面 2 在 x=0 而脊柱终点在 x=10；`arcSweep` 4 个圆分布在直线-半圆弧-直线脊柱上）时，OCCT 由 `MakePipeShell` 沿参数/弦长完成截间插值并把首尾截面按规律延伸/闭合。上层用 `loft` 或逐段扫掠再 `union` **无法等价表达**这两点。
3. `mode` 为 Vector（`normal=(0,1,1)`）时，上游 `_setSweepMode` 调用的是 `builder.SetMode(gp_Ax2(pathStart, normalDir))`（固定标架）并返回 `rotate=True`，随后 `Add(profile, False, True)`；**不是** `SetMode(gp_Dir)`（固定副法线，faijs/occt-wasm 当前 `mode=2` FixedUp）。上游 `normal` 用例的 `faces('<Z')`/`faces('>Z')` 法向断言（`test_cadquery.py:1310-1320`）正依赖这一点。
4. `mode` 为 Wire（auxSpine）时，上游是 `SetMode(wire, curvilinearEquivalence)`，`Add` 默认参数。
5. 开截面扫掠且 path 不闭合时，上游用 `Face.makeNSidedSurface([endWires])`（`BRepOffsetAPI_MakeFilling`）封两端再 `Shell.makeShell` + `Solid.makeSolid`。
6. 路径构造 `Workplane("YZ").spline(pts, tangents=[(0,1,0),(0,1,0)])` 要求 spine 曲线支持端点切向插值。

**faijs 现状**：
- `cad.sweep`（`api/sweep.ts`）只接受单截面 `profile`；`options` 支持 `orientation`（`'normal' | 'auxiliary'` 等）、`auxSpine`、`up` 等；`sweepBrep` 走 `kernel.sweepFull` / `sweepPipeShell`。
- `cad.sweepRaw`（`api/sweep-advanced.ts:151-227`）暴露 `withContact`、`auxSpine`、`support`、`orientation`、`transition`、`maxSegments`、`tol3d` 等，但其 Pappus 体积守卫（`assertSweptVolumeMatches`）只在 `opts.law` 非 `'none'` 时跳过，**没有**在 `auxSpine`/`support`/`orientation:'auxiliary'` 时跳过。辅助脊缩放或偏置截面时“截面积×脊柱长度”判据不成立，会误杀正确结果（faijs 侧应修）。
- `cad.loft` 默认 `ruled=true`（`api/loft.ts:37,70`），与上游 `loft(ruled=False)` 平滑默认不同（CQ 本地已有传参时保持透传）。
- `cad.interpolateCurve(points, { periodic, startTangent, endTangent })` **已存在**且非废弃（`curve-sketch/index.ts:671-728`），可直接生成带两端切向的 spine。`interpolateWithTangents`/`approximatePoints` 已 `@deprecated`，方案不推荐它们。CQ 本地 `Workplane.spline`（`workplane.ts:2889`）的 options 只有 `periodic/includeCurrent/makeWire`，未把 `tangents` 传给 faijs —— 属于 **CQ 侧接线缺失**。
- occt-wasm 现状：`sweepFull`/`sweepOriented` 底层 `emitter.rs:1632` 的 `buildSweep` 只支持**一次** `Add`；`mode` 枚举（0 Fixed/1 CorrectedFrenet/2 FixedUp(gp_Dir)/3 Auxiliary/4 XOY/5 YOY/6 ZOY）没有 `gp_Ax2` 固定标架；`buildSweep` 在 `maxSegments` 设置时会执行 `maker.SetMaxSegments(min(spans, sweepSegmentLimit(profile)))`，默认上限受 `min(100, ceiling)` 约束，截面极点多时可能压低逼近段数。`auxSpine` CE=true 的 3 条 blocked（`test_sweep_aux__r1/r2`、`testSweep__result`）属于既有参数映射/上限问题，见 §8 全局排查清单。

**满足路径设计**：
1. **occt-wasm 新增原语 `sweepMultiSection`**（纯 `BRepOffsetAPI_MakePipeShell` 包装，不改旧 `sweepFull` raw 签名）：
   - 输入：`profileIds`（ShapeId 列表编码，与现有数组参数编码一致）、`spineId`、`mode`（枚举扩展支持 `GpAx2` 固定标架与 Auxiliary）、`up`（`dx,dy,dz`）、`auxSpineId`、`curvilinearEquivalence`、`guideContact`、`transitionMode`、`tol3d`、`maxDegree`、`maxSegments`、`frenet`/`forceApproxC1`（对应 OCCT 同名 setter）、`withContact`、`withCorrection`、`makeSolid`。
   - 参数个数超过 WASI 16-scalar 标量限制时，按本仓 `fillSurface` 的既有做法打包 `options` 数值数组 + 长度校验，**不做魔法默认值猜测**。
   - C++ 主体：`BRepOffsetAPI_MakePipeShell maker(spineWire);` → 按模式调用 `SetMode`（Auxiliary 走 `SetMode(auxWire, CE, contact)`；固定标架 `GpAx2` 走 `SetMode(gp_Ax2(spineStartPoint, gp_Dir(dx,dy,dz)))`，其中 `spineStartPoint` 取脊柱起点——与上游 `gp_Ax2(path.startPoint(), dir)` 完全一致）→ 设置 tolerance/transition/maxDegree/maxSegments（仅当调用方显式传入时调用 setter，不再无条件压上限）→ 遍历 `profileIds` 逐个 `maker.Add(wire, WithContact, WithCorrection)`（注意上游 `normal` 模式在 `_setSweepMode` 返回 `rotate=True` 后调用的是 `Add(w, false, true)`，即 **`WithContact=false, WithCorrection=true`**，因此 `GpAx2` 模式下 `withCorrection` 缺省应为 `true`，其余默认模式为 `false`，并在 options 中允许显式覆盖）→ `Build()` → `makeSolid` 时 `MakeSolid()` → `store(maker.Shape())`。
   - 行为差异测试（必须写）：① 2 截面且末截面在 spine 中点时，体积大于纯 `loft` 体积且延伸到 spine 终点；② 弯脊柱 4 圆截面不产生分段 `fuse` 接缝或满足目标面数；③ `GpAx2` 模式（normal=(0,1,1)）端面法向断言与上游一致；④ `withContact`/`withCorrection`/`CE` 开关各自改变结果。
2. **faijs 新增标准 op `cad.sweepSections`**：
   - 规范签名（JSDoc 只写这一形态）：
     `sweepSections(sections: Array<Shape | { outer: Shape; inner?: Shape[] }>, spine: Shape, options?: SweepSectionsOptions): Shape`
   - `SweepSectionsOptions`：`orientation?: 'correctedFrenet' | 'frenet' | 'fixed' | 'normal' | 'auxiliary'`，`up?: Vec3`，`auxSpine?: Shape`（显式句柄；脚本面可用 `auxSpine` Shape 入参，若需命名引用走标准 selector 类型与现有 `sweep` 一致），`curvilinearEquivalence?: boolean`，`transition?: 'transformed' | 'round' | 'rightCorner'`，`tol3d?`、`maxDegree?`、`maxSegments?`、`makeSolid?: boolean`（默认 true）。
   - 实现：无内孔的截面序列单次调用内核 `sweepMultiSection`；含 `inner` 孔的截面按上游方式对每个截面集外环、各内环分别扫掠后用 `boolean`（`subtract`）减内环（业务组合留在 faijs op 层，符合上游 `Solid.sweep` 的内外环分做再 Cut 逻辑）。
   - 命名/演化：`naming` 与 `kernelNaming` 保持一致，返回 `Shape`；同时更新 `naming`/`arg-spec`（若该文件需手工登记非 skip 项）并确认自动进入 `symbol-table.generated.ts`（该文件由生成脚本维护，实施时按生成脚本更新，不手改生成文件头注释）。
   - 顺手修复：`sweepRawBrep` 在 `orientation === 'auxiliary'` 或 `auxSpine !== undefined` 或 `support !== undefined` 时同样跳过 Pappus 守卫（改为显式 `hasNonPappusMode` 判定）；补类型/JSDoc 一致性。
3. **CQ 下游接线（仅在本方案的协同验收节列出，不在 faijs 写 CQ 糖）**：`sweep` 多截面分支改调 `cad.sweepSections`；`normal` Vector 改调 `sweepSections` 的固定标架模式；`spline(..., tangents)` 的 spine 生成改调 `cad.interpolateCurve(pts, { startTangent, endTangent })`。
4. **验收用例**：`testMultisectionSweep__specialSweep`、`__arcSweep`、`__normalSweep`、`test_sweep__r5`、`test_sweep__r7`、`testSketch__r6`（`op:sweep-sketch-sections`，需先确认 sketch 截面提取后调 `sweepSections`），并观察 `test_history_sweep__side` 与 `testSweep__result`（后者还叠加 `auxSpine` 问题，见下节）。`circletorectSweep` 属于 `boolean-near-coincident-bspline`，走 §8 对照实验而非简单调容差。

#### F-2 twistExtrude——结论：路径 A（直接委托现有 `cad.twistExtrude`）+ 路径 B（小幅参数补齐：负角度）+ 组合处理内孔；不需要 occt-wasm 新绑定

> **CQ 侧已完成的部份**：`faijs-cadquery` 的 `workplane.ts` 中正角度已直接委托 `cad.twistExtrude(wireShape, angleRad, center, normal)`，删除了 32 段 rotate+loft 近似。负角度因 faijs 当前抛 `TWIST_NEGATIVE_ANGLE_UNSUPPORTED`，暂保留 loft 兜底并标记 `// faijs gap: cad.twistExtrude rejects negative angles`。
>
> **faijs 侧仍需做的部份**：①去掉负角度拒绝，改用 `makeHelixWireHanded(..., 1, true)` 生效左手螺旋；②第 1 参扩为 `Shape | { outer: Shape; inner?: Shape[] }` 以支持内孔组合。

**原需求误判**：原需求写“本仓自写 rotate+loft，faijs 缺口，立项 `cad.twistExtrude(profile, {height, angleRad, steps})`”。

**源码实证**：
- `cad.twistExtrude` **已存在**且在 `symbol-table.generated.ts` 与 `api.d.ts` 中，签名为 `twistExtrude(wire: Shape, angleRad: number, center?: Vec3, normal?: Vec3)`（单位 mm/rad；高度由 `normal` 向量长度表达）。
- 实现（`api/brep-operations/sweepFns.ts:497-560`）已经是：
  - 直线 `spine = center → center + normal`；
  - 计算 `pitch = (2π / |angle|) * |normal|`；
  - `makeHelixWire` 造半径 1、高度 `|normal|` 的螺旋辅助线；
  - `sweepOriented(profile, spine, Auxiliary, undefined, helix, { curvilinearEquivalence: false })`（`occt-wasm/ts/src/index.ts:953` 的第 6 参正是 `options` 对象，调用方式正确）。
- 上游 `Solid.extrudeLinearWithRotation`（`shapes.py:4311-4370`）完全同一几何模型：直线 spine、半径 1 螺旋 auxSpine（上游 `radius = 1` 也是硬编码，`shapes.py:4350`）、`pitch = 360/angleDegrees * vecNormal.Length`、`_extrudeAuxSpine` 里 `SetMode(auxSpine, False)`（CE=false）、`Add` 默认参数；外环扫完后对每个内环同样扫掠再 `Cut`。
- faijs 当前 `twistExtrudeBrep` 的真实限制只有两条：
  1. `angle < 0` 显式抛 `TWIST_NEGATIVE_ANGLE_UNSUPPORTED`（`sweepFns.ts:508-515`），尽管内核已有 `makeHelixWire`（faijs `cad.helix`/`makeHelix` 已支持 `lefthand` 参数）和 `makeHelixWireHanded`。
  2. 只接收单个 `wire`，不直接收内环数组（上游支持 `innerWires`）；另有 `profile` scaling law 参数显式不支持（上游 `twistExtrude` 本身也没有 scaling law 参数，无需补）。

**满足路径设计**：
- **内孔**：路径 A 组合即可。faijs 层扩展 `cad.twistExtrude` 第 1 参类型为 `wire: Shape | { outer: Shape; inner?: Shape[] }`（前 4 参位置与现有调用完全兼容；第 5 参历史占位 `profile` 不动），内部对 `outer` 与每个 `inner` 分别走同一 auxSpine 扫掠后用 `subtract` 切除（与上游逐行对应）。不需要新内核绑定。
- **负角度**：`twistExtrudeBrep` 去掉负角拒绝。已核实 `occt-wasm/ts/src/index.ts:1249` 的 `makeHelixWire(origin, axis, pitch, height, radius)` 第 5 参就是 `radius`（所以 `sweepFns.ts:542` 传的 `1` 确为半径 1），且 `makeHelixWire` **恒为右手螺旋**；左旋必须调用已存在的 `makeHelixWireHanded(origin, axis, pitch, height, radius, leftHanded)`（`index.ts:1267` 第 6 参 `leftHanded`）。因此 `angle < 0` 时调 `makeHelixWireHanded(..., 1, true)` 并把 `pitch` 取绝对值（或按上游负 pitch 语义映射后用行为测试校准转向），加负角度体积与端点位置测试。
- **为什么 `testTwistExtrude*` 当前 3 条 blocked**：当前 CQ 本地 `twistExtrude`（`workplane.ts:7743` 起）用 32 层旋转截面 `loft` 近似，而参考用 OCCT `MakePipeShell`；两套 B-spline 曲面极点不同但在空间上几乎重合，后续 `combine/cut` 或对称差布尔产生 `kernel:boolean-near-coincident-bspline`。**第一步只做接线实验**：让 CQ 镜像直接调现有 `cad.twistExtrude`（带内环切除），对比体积、面数与参考布尔对称差。预计大部分差异随之消失；剩余再做 `fuzzyValue` 小矩阵（`1e-7 / 1e-6`），仍失败才进入 §8 布尔全局清单，绝不改比较容差。
- `steps` 参数不进入 `cad.twistExtrude` 的 JSDoc（它是 CQ loft 近似的实现细节，精确扫掠不需要 `steps`）。

#### F-3 planarCap / 开放壳封口——结论：区分两种语义；字面平面封口走路径 A 组合，上游 `cap` 走路径 B（`cad.fillSurface` 包装已有内核）+ 少量 C 核对

**源码实证**：
1. 上游自由函数 `cap(s, ctx, constraints)`（`shapes.py:6313-6344`）和 `Face.makeNSidedSurface`（`shapes.py:3453`）都是 **`BRepOffsetAPI_MakeFilling`**：
   - `cap` 设 `SetResolParam(2, 15, 5)`，对每个边界 edge 找其所属 support face 并以 `GeomAbs_G1`（相切连续）加入 builder，再把额外约束（点/边）加入，用于光滑封口/补洞。
   - `Face.makeNSidedSurface(boundaryWires, constraints)` 默认 C0，额外支持支撑边/面 G1/G2、约束点、内部引导边。
   - 原需求 §5 F-3 写的“按平面补面并固化（`planarCap(shell, plane)`）”在 CadQuery 上游**并不存在这个 API**；上游 `sweep` 的开截面封口是 `Face.makeNSidedSurface`（fillSurface），而 `test_cap` 测的是带 G1 相切约束的 `cap()`。
2. faijs 已有：
   - `cad.nonPlanarFace(wire)`（`api/surface-face/index.ts`）：内核 `makeNonPlanarFace`（`config.rs:2551`），即默认参数 C0 `BRepOffsetAPI_MakeFilling`。
   - `occt.fillSurface`（仅在 `occt.*` 引擎命名空间，`engine-namespaces.generated.ts`，未进 `cad` 主符号表）：`config.rs:2580` 已绑定 `BRepOffsetAPI_MakeFilling`，支持 `supportEdges`、各边连续度、支撑面、`constraintPoints`、内部引导 `guideWires` 及 10 个参数 `[degree, nbPtsOnCur, nbIter, anisotropy, tol2d, tol3d, tolAng, tolCurv, maxDeg, maxSegments]`。
   - `cad.faceFromWire`、`cad.faceFromEdges`、`cad.sectionByPlane`、`cad.splitByPlane`、`cad.sew`、`cad.sewAndSolidify`、`cad.solidFromFaces`、`cad.makeSolid` 全部已在 `cad` 符号表。

**满足路径设计**：
- **若需求是“字面平面封口”**（开放壳在给定平面处封口成实体）：**路径 A 组合即可，不新增 op**：
  1. `cad.sectionByPlane(shellOrSolid, plane)` 或半空间盒 `cad.intersect` 取壳在平面上的闭合截线；
  2. `cad.faceFromWire(capWire)` 生成平面 cap 面（带内环时 `addHoles` 或 `faceFromWires` 既有方法）；
  3. `cad.sew([...openShellFaces, capFace], { tolerance })` → `cad.makeSolid(sewedShell)`（或 `cad.sewAndSolidify`）。
  CQ 的 `planarCap` 只是这套组合的薄封装（若属 CQ 特有选面/选平面规则，留在 CQ 侧；若作为通用 `closeShellWithPlane` 需要，再单独立薄组合 op，不混进 `solidFromFaces` 参数里）。`open wedge/capped shell` 验收用此组合。
- **若需求是 CQ `cap()` / `Face.makeNSidedSurface` / `Workplane.sweep` 开截面封口**：
  - **路径 B：新增 `cad.fillSurface` 主命名空间 op**（名字与 `occt.fillSurface` 一致，属通用曲面填充语义）：`fillSurface(boundary: Shape[], options?: FillSurfaceOptions)`，其中 `FillSurfaceOptions` 包含 `supportEdges?: Array<{ edge: Shape; face: Shape; continuity?: 'C0' | 'G1' | 'G2' }>`、`constraintPoints?: Vec3[]`、`guideWires?: Shape[]`、`params?: number[]`（10 元组，或命名参数对象映射，推荐命名参数对象避免调用方背顺序）。
  - **occt-wasm 仅需核对一处参数映射**：现有 `fillSurface` 的 10 参数对应的是 OCCT `SetConstrParam` 还是 `SetResolParam`，`SetResolParam` 是否单独可调。若未暴露 `SetResolParam`（用于 `cap` 的 `(2,15,5)`），在 `fillSurface` 增加可选尾部参数（TS wrapper 分发保旧 raw）或新增独立方法 `fillSurfaceWithResol`。必须写“G1 支撑相切后边界处法向差小于阈值，而 C0 默认填充不满足”的行为测试。
  - `interpPlate` 5 条 `kernel:geomplate-surface-interpolation` 阻塞也归这条线：上游 `interpPlate` 就是 `Face.makeNSidedSurface`（或带约束的 plate 填充）+ `thicken`（`cq.py:3929-3945`），先用现有 `occt.fillSurface` + 修正后的 `thicken` joinType 做单案探针，按探针结果决定是否需要补 `GeomPlate` 专用原语（不预设一定需要 `GeomPlate` 新类）。

#### F-4 project（曲线/面→曲面投影）——结论：路径 C（两个纯 OCCT 投影绑定）+ 路径 B（新增 `cad.project`）

**原需求不完整处**：原文只点名 `BRepProj_Projection`。核对上游源码后，`project` 实际有**两套 OCCT 算法 + 两种返回形态**：

1. **自由函数 `project(s, base, continuity='C2', degree=3, maxseg=30, tol=1e-4)`**（`shapes.py:6708-6728`，无 direction 重载）：
   - 用 **`BRepAlgo_NormalProjection(base)`**（法向投影），`SetParams(tol, tol**(2/3), GeomAbs_C1/C2/C3, degree, maxseg)`，对每个输入 wire `Add` 后 `Build()`，返回 `Projection()`（`_compound_or_shape`：单结果返回单 shape，多结果返回 compound）。
   - 对应 blocked：`test_project__res`（圆柱面上投影圆边，断言返回单 `Edge`、`IsClosed()`、valid）。
2. **自由函数 `project(s, base, direction)`**（`shapes.py:6732-6748`，有 direction 重载）：
   - 用 **`BRepProj_Projection(edge, base, dir)`**（柱面/平行方向投影），**对每个 edge** 循环 `More()/Current()/Next()` 收集结果，最终 `_normalize(compound(results))`。
   - 对应 `test_project` 中 `w.project(f, (0,0,1))` 断言（无孔单环投影返回特定 wire/compound，`closest=False` 时可返回多个 wire 元组）。
3. **`Face.project(other, d)` 方法**（`shapes.py:3732-3737`）：
   - 对 `outerWire` 和每个 `innerWire` 分别调 `wire.project(other, d)`，然后调用 **`self.constructOn(other, outer_p, *inner_p)`**（在宿主面上用投影后的 pcurve 边界构造新 Face，保留内外环拓扑）。
   - 对应 blocked：`test_project__res_ex`（字母 T 投影到球面后向下 extrude 0.5，断言 valid 且 **10 个面**）、`test_project__res_o_ex`（带内孔字母 O 投影后 extrude）、以及文字投影 `test_text__r9`（`op:project`）。

**faijs 现状**：`cad` 符号表有 `projectPointOnFace`（点投影）、`projectEdges`（HLR 消隐投影边，非曲面投影）；**没有** `project`。occt-wasm 的 `BRepProj_Projection`、`BRepAlgo_NormalProjection` 均未绑定（`config.rs` 搜索为 0）。

**满足路径设计**：
- **occt-wasm 新增两个独立纯原语**（不合并成一个带业务 mode 的黑盒，便于 1:1 测试）：
  1. `normalProjection(curveOrWireIds, faceId, tol, continuity, degree, maxSegments)`：
     - C++：`BRepAlgo_NormalProjection builder(get(faceId)); builder.SetParams(tol, std::pow(tol, 2.0/3.0), static_cast<GeomAbs_Shape>(continuityCode), degree, maxSegments);` 对每个输入 wire/edge 添加（输入列表为单 shape 或 compound 时仅提取其 wire/edge 集合的纯拓扑遍历）→ `Build()` → `IsDone()` 检查 → `store(builder.Projection())`。
     - 行为测试：`tol`/`degree`/`maxSegments` 改变投影边离散精度；单圆边投影为闭合结果；不同 `continuity` 枚举透传生效。
  2. `cylindricalProjection(edgeIds, targetId, dx, dy, dz)`：
     - C++：对每个 `edgeId` 构造 `BRepProj_Projection proj(edge, targetShapeOrFace, gp_Dir(dx,dy,dz))`（target 支持 Face；若传入 `Geom_Surface` 需求再增 Surface overload），`while (proj.More()) { collect(proj.Current()); proj.Next(); }`，把所有投影片段组成 compound `store(compound)`（**纯收集，不做“按距离取最近”筛选**；最近的筛选放 faijs 层）。
     - 行为测试：斜圆柱或球面投影方向 `(0,0,1)` 与 `(0,0,-1)` 产生不同结果；一条被球面“中间遮挡”的边会产生多个分支，`Count` 测试覆盖多段收集循环。
- **faijs 新增 `cad.project`**（标准脚本面 + 库面通用 op）：
  - 规范签名：`project(curves: Shape | Shape[], target: Shape, options?: ProjectOptions): Shape`
  - `ProjectOptions`：`direction?: Vec3`（不传则法向投影 `BRepAlgo_NormalProjection`，传则柱面投影 `BRepProj_Projection`）、`continuity?: 'C1' | 'C2' | 'C3'`（默认 `'C2'`）、`degree?: number`（默认 3）、`maxSegments?: number`（默认 30）、`tolerance?: number`（默认 `1e-4`，`paramDims` 标 `'length'`）、`closest?: boolean`（仅用于把多段结果合并/过滤的显式选项，默认不做 CQ 式隐藏排序）、`output?: 'wires' | 'faces'`（默认 `'wires'`；`output:'faces'` 或调用方传 Face 且要建面时用 faijs 已有的面构造能力在宿主面上构造外环+内环 face/compound）。
  - 建面落点：faijs `cad` 已有 `faceOnSurface` 和内核 `makeFaceOnSurface`（`wire-on.ts:226` 已使用），方案优先在 faijs 层用“投影后 wire → 宿主面 pcurve/trim 建面 + 内外环组合”实现 `output:'faces'`，支撑 T 和带孔 O 投影后直接 `extrude` 得到正确面数。若现有 `makeFaceOnSurface` 对多环 pcurve 不收敛，再在 occt-wasm 补一个纯 `BRepBuilderAPI_MakeFace(surface, wires)` 透传原语（先测现有再决定，不预加）。

#### F-5 remove / ReShape——结论：路径 C（1 个极简纯原语）+ 路径 B（新增 `cad.remove`）

**上游源码实证**（`shapes.py:1885-1897`）：
- `Shape.remove(*subshape)` 的实现就是字面三行：`bldr = BRepTools_ReShape()`；对每个子形状 `bldr.Remove(el.wrapped)`；`bldr.Apply(self.wrapped)`。连 `b.innerShells()` 也是直接把 shell 句柄传给 `Remove`（`test_shapes.py:296-306`：2×2×2 挖去一半小方块后 12 面，remove innerShells 后变 6 面且 `isValid()`）。
- 注意同文件 `Compound.remove`（`shapes.py:4724`）用的是 `TopoDS_Builder().Remove(compound, child)`（只移除 compound 直接子节点），与 `Shape.remove` 的 ReShape 语义不同。faijs `cad.remove` 只定义标准 ReShape 语义并在 JSDoc 写清“移除任意层级子形状”，CQ 的 `Compound.remove` 由 CQ 薄层自行决定走 ReShape 或直接子节点筛选。

**faijs/occt-wasm 现状**：
- faijs 有 `cad.defeature`（`BRepAlgoAPI_Defeaturing`，带自动延伸愈合）和 `cad.fixShape`/`cad.heal`，**没有** `remove`。
- occt-wasm 未绑 `BRepTools_ReShape`（搜索 `ReShape` 无结果）。

**满足路径设计**：
- **occt-wasm 新增 `reshapeRemove(shapeId, removeIds)`**：纯包装 `BRepTools_ReShape`，循环 `Remove` 后 `Apply`，`store(result)`。不做“移除面后自动补洞”或“只留外壳”逻辑（那些是 CQ/faijs 调用方显式选择 `innerShells()` 的责任）。行为测试：移除内壳后壳数从 2 变 1、面数从 12 变 6；移除单个外侧面后拓扑变化与 `defeature` 对比明显不同。
- **faijs 新增 `cad.remove(shape, subshapes)`**：`shape: Shape, subshapes: Shape | Shape[]`，薄调 `kernel.reshapeRemove`，返回 `Shape`；`engines: ['occt']`，`naming` 用未建模/明确的来源策略（实现时按 naming 规范登记，`reason` 说明子形状直接移除无源面角色继承或显式继承策略，禁止伪造 naming 映射）。验收：`test_remove__br` 的 `remove` blocked 转 ported，且 `cad.defeature` 现有测试不受影响。

#### F-6 extrude up-to with taper / DPrism——结论：拆成 4 个独立子问题，分别归 A、B、C，禁止用一个 `draftPrismToFace` 混包

原需求把 `'next'`、`until`、taper、arbitrary face 截止和 CQ `BRepFeat_MakeDPrism` 的斜底伪影全混在 F-6 一项里。核对源码后必须拆开：

| 子项 | 上游真实语义与证据 | faijs / occt-wasm 现状 | 满足路径 |
|---|---|---|---|
| **F-6a `'next'` / `'last'` 平面方向 until（无 taper）** | CQ 射线沿方向穿过截面，跳过型材内部出口面，到下一目标面 | faijs `cad.extrude` **已支持** `upTo: 'first' \| 'last' \| 'next'`、`backwardUpTo`；`up-to.ts` 已有基于 `castRays` 的 COG 射线行走实现，但 `ExtrudeUpTo` 类型注释仍写“面中心投影近似”（注释过时）。另外 `upTo` 的 `'next'` 是否实现 CQ 的“in-solid skip”需用 I-beam `part` 用例实测 | **路径 A**：先直接调 `cad.extrude(..., { upTo: 'next' })` 跑 I-beam 用例（`testExtrudeUntilFace` 中未 blocked 的 `part` 用例镜像当前调 CQ 本地 `buildUntilFaceTool` 的 `{kind:'index', index:0}` 选面，没走 `cad.extrude`）。若 `cad.extrude` 的 `'next'` 已正确，仅改 CQ 接线和 faijs 过时注释；若有偏差，修 faijs `up-to.ts` 射线过滤逻辑（纯 faijs 组合层） |
| **F-6b `both: true` + `upTo`** | CQ 允许 `extrude('next', both=True, taper=5)` | faijs `ExtrudeOptions` 注释明确 `both` 与 `upTo` 互斥（`extrude.ts:226`） | **路径 A 组合**：faijs 内或 CQ 适配层做正向 `upTo` 拉伸 + 反向 `backwardUpTo`/`both` 单次拉伸后 `union`；优先在 faijs `extrude` 实现层内部支持 `both && upTo`（内部走双向构建），这样调用方无需感知互斥，也不用新内核 |
| **F-6c 普通 `taper` 拉伸（非 upTo）与 `LocOpe_DPrism`** | 上游 `extrudeLinear` 在 `taper != 0` 时调用 `LocOpe_DPrism(face, height/cos(taperRad), taperRad)`（`shapes.py:4438-4446`） | faijs `cad.extrude` 有 `taper` 参数；`cad.draftPrism` 也有，但 `draftPrismBrep` 调内核 `draftPrism`，其 occt-wasm 实现是 **`BRepOffsetAPI_MakeDraft`**（`config.rs:5382-5440`），与 `LocOpe_DPrism` 的体积/拓扑面数不同（测试已记录 `draftPrism` f=10 vs 参考 f=8） | **路径 C（1 个小纯原语 `dPrism`）+ 路径 B（`cad.extrude` taper 路径路由 / `cad.draftPrism` 保留旧语义）**：occt-wasm 新增纯 `LocOpe_DPrism` 绑定 `dPrism(faceId, length, angleRad)`，原样把 `length`、`angleRad` 传给 `LocOpe_DPrism` 构造器（**不做 `height/cos` 换算或业务补偿**，`height/cos` 是调用方约定，放在 faijs `extrude` 的 taper 分支里）。同时修 `draftPrismBrep` 的 `paramDims`（`direction` 是方向向量，标 `'length'` 会在单位缩放时出错，应为 `'none'`/`plain`） |
| **F-6d 带 taper / 任意目标面 `cutBlind`（`BRepFeat_MakeDPrism` 语义）** | 上游 `Solid.extrudeLinear` 的 until-face / `cutBlind` 走 `BRepFeat_MakeDPrism`（`shapes.py:4080` 等）及 `Perform(upToFace)`。实测证据：`testCutBlindUntilFace__wp` 上游目标面虽在 `y=0` 平面，但上游 `Perform` 产生的底面 UV 斜切范围为 `y∈[-1.05, 0.41]`，参考体积 `89.551` vs 干净平面裁剪体积 `93.584`（mark-blocked 已留档） | faijs `extrude` 的 `upTo` 平面裁剪给的是干净的 `y=0` 平底，几何上更合理但与该参考逐位不一致 | **先提案决策，再写代码**：① 推荐先在 CQ 把 `cutBlind` 迁到 `cad.extrude({ upTo })` + `subtract`（路径 A 组合），得到干净平底，并把该用例的 `ref` 差异按下游规则作为**上游 OCCT UV 依赖伪影**单独提案处理（不得为凑数改比较器）；② 若业务明确要求逐位复刻 `BRepFeat_MakeDPrism` 的斜底行为，则走 **路径 C**：occt-wasm 新增纯 `BRepFeat_MakeDPrism` 绑定（构造器参数按 OCCT 头文件核对：`BasisS`/`Sket`/`SketAndBasis` 等原样透传，提供 `perform(depth)` / `performUntilFace(faceId)` 纯原语），faijs 侧命名为通用 `cad.prismFromFace`（不冒充 `extrude` 默认行为），仅在 CQ 兼容分支显式调用。同时修镜像本身写错的 `testExtrudeUntilFace__wp_ref`（镜像里写成了 `box(mv,5,5,5)` 而不是 `faces('>X[1]').workplane().circle(...).extrude('until')`），镜像修正走下游测试维护流程 |

`op:prism-from-face` 的 3 条 blocked（`test_prism__res5/res6`、`test_prism_taper__res5`）特别说明：
- `test_prism__res5/res6` 的 `.faijs` 注释实测显示：用现有 `extrude` + `union` 组合已经得到参考体积 `1.5`，失败点是面数（faijs `7` vs 参考 `9`）/拓扑差异；`manifest` 的 `blockedBy` 说明文字（“缺 face-to-face loft”）与镜像实测注释矛盾。
- 处理顺序：**先核对这两例到底断言什么**（若只比体积与有效则应 PASS；若比面数，需用 `LocOpe_DPrism` / 上游对应构造对比面数来源），不得为把 7 面凑成 9 面去关闭合理的布尔合面或给 occt-wasm 塞特判。

#### F-7 offset2d 多区域——结论：路径 B（新增 `cad.offsetWire2D`）+ 核对已有 occt-wasm `offsetWire2D` 的多环返回；基本不需要新 OCCT 绑定

**原需求误判点**：原文把 `cad.offset2d` 当作 wire 的 2D 偏置，并认为多区域要新立 `MakeOffset2D`。源码实证：

- `cad` 符号表里有的是 **`offset2d`**（小写 `d`），`api/offset2d.ts:92` 调用的是 `kernel.offset2D`（对面/壳做 3D 曲面上的 offset 并建面，`E_OFFSET2D_NOT_FACE` 要求 Face 输入）。**它不是 wire→wire(s) 的偏置**。
- occt-wasm **已经绑了** `offsetWire2D`（`config.rs:1309-1380`），内部正是 `BRepOffsetAPI_MakeOffset maker(wire, jt); maker.Perform(offset)`（支持 `joinType`：默认 `Arc`、`1=Intersection`、`2=Tangent`），且在 `occt.*` 命名空间可调用（`occt.offsetWire2D`）。
- 多区域：`BRepOffsetAPI_MakeOffset` 对自交/收缩 wire 在 `Perform` 后 `maker.Shape()` 通常返回包含所有环的 compound。当前 `offsetWire2D` 直接 `return store(maker.Shape())`，**代码层面没有主动丢环**；`testOffset2D__s` 失败很可能只是因为 CQ 镜像没调它、或调了封装后只取了第一个 wire/把 compound 当一个 wire 解释。需要用 `maker.Shape()` 的子 wire 遍历做一次验证（若 `Shape()` 只返回首环，OCCT `BRepOffsetAPI_MakeOffset` 本身还提供 `Shapes()` 迭代器——C++ 只须把结果统一收成 compound 返回，属于既有绑定的纯结果收集修正）。

**满足路径设计**：
- **faijs 新增标准 op `cad.offsetWire2D`**（与 `cad.offset2d` 的 Face 偏置明确分工，JSDoc 写清两者边界）：
  - 规范签名：`offsetWire2D(wire: Shape, offset: number, options?: { join?: 'arc' | 'intersection' | 'tangent' }): Shape`
  - 语义：平面闭合（或内核支持的开）wire 的平面偏置，返回偏置后的 `wire` 或 `compound`（多环保留全部环，由调用方按需 `cad.faceFromWire` 或查询子 wire）。`paramDims: { offset: 'length' }`。
  - 薄调 `kernel.offsetWire2D`，不重新实现偏置几何。
- **occt-wasm 检查项**：为 `offsetWire2D` 增加“内凹 L 形/自交 wire 偏置产生 4 个独立闭合区域”的行为测试（断言返回 shape 下解出的 wire 数量为 4、面积符合参考），若发现 `maker.Shape()` 未含全部环，在 C++ 中改为收集 `BRepOffsetAPI_MakeOffset` 的全部结果环再 `store`（保留单环直接返回或统一 compound 的现有约定，TS 层注明）。
- 下游验收：`testOffset2D__s`（`op:offset2D-multi-region`）4 区域与面积对比。

#### F-8 曲线/曲面构造补齐与 textOnPath——结论：分 4 项，大部分已有；真正缺的是 `approximateCurve`/`approximateSurface` 的完整逼近参数

| 原需求子项 | 上游真实实现 | faijs 现状 | 满足路径 |
|---|---|---|---|
| `parametricCurve`（两种 CQ 含义需区分） | ① `Workplane.parametricCurve(fn, N, start, stop)` 只是按参数采样 `fn(t)` 得到点列后构造样条；② `Edge.makeSplineApprox(pts, tol=1e-3, smoothing?, minDeg=1, maxDeg=6)` 走 `GeomAPI_PointsToBSpline`（`shapes.py:2724-2760`）：无 smoothing 用 `(pnts, DegMin, DegMax, Tol3D=tol)`（默认连续度 `C2`），有 smoothing 用 `(pnts, SmoothX, SmoothY, SmoothZ, DegMax, Tol3D)` 变分光滑重载 | ① 路径 A：`cad.interpolateCurve`（严格过点、支持 `periodic`/端切向）与 `cad.approximateCurve` 都已有；采样函数 `fn` 是 CQ 语法适配，采样后调 `cad.interpolateCurve` 即可。② faijs `cad.approximateCurve(points, tolerance?)` 只透传 tolerance，内核 `approximatePoints` 硬编码 `GeomAPI_PointsToBSpline(pts, 3, 8, GeomAbs_C2, tolerance)`（`config.rs:4456`） | **① 路径 A 组合**（faijs 无需新 `parametricCurve(fn)` op，避免把 JS 回调传进几何核心）；**② 路径 C 扩展曲线逼近原语 + 路径 B 扩展 `cad.approximateCurve` 可选第三参**：occt-wasm 新增 `approximateCurveParams`（或在 `approximatePoints` 上新方法保留旧 raw）支持 `{ degMin, degMax, continuity, tolerance, smoothing?: [sx, sy, sz] }` 并选用对应 OCCT 构造重载；faijs 给 `cad.approximateCurve` 加可选第三参 `options?: { minDegree?, maxDegree?, continuity?, smoothing? }`（JSDoc 同时更新为唯一标准完整签名）。写 `minDegree/maxDegree` 改变结果阶数、`smoothing` 开关改变点贴合距离的**行为测试** |
| `parametricSurface` / `splineFace` / `Face.makeSplineApprox` | `Face.makeSplineApprox(points2d, tol=1e-2, smoothing?, minDeg=1, maxDeg=3)`（`shapes.py:3618-3655`）：同样两种 `GeomAPI_PointsToBSplineSurface` 重载（注意签名 `maxDeg` 默认是 **3**，与 docstring 写的 6 不一致，以签名为准），最后 `BRepBuilderAPI_MakeFace(surf, Precision.Confusion)` 直接产 **Face** | faijs 已有 `interpolateSurface`（严格插值）和 `nurbsSurface`（极点/权重精确构造）、`surface`、`loftAdvanced`；`occt.bsplineSurface` 硬编码 `(points, 3, 8, GeomAbs_C2, 1e-3)`（`config.rs:2783`），没有 `DegMin/DegMax/tol` 自定义与 smoothing 重载，也没有 `MakeFace` 一步成面的 `cad` op | **路径 C（1 个小纯原语 `approximateSurfaceFace`）+ 路径 B（新增 `cad.approximateSurface`）**：occt-wasm 包装 `GeomAPI_PointsToBSplineSurface`（支持 `degMin/degMax/continuity/tol3d` 与可选 `smoothing` 三元组重载，`pointsFlat` + `uCount`/`vCount` 校验网格尺寸）+ `BRepBuilderAPI_MakeFace(surface, Precision::Confusion())` 返回 `ShapeId`（Face）。faijs 新增 `cad.approximateSurface(points: Vec3[][], options?: { tolerance?, minDegree?, maxDegree?, continuity?, smoothing? }): Shape`。同时 CQ 的 `splineFace`/`parametricSurface` 按“纯曲面样条逼近”或“网格插值”选 `approximateSurface` / `interpolateSurface`（薄接线，不再直接 `kern().bsplineSurface`） |
| `textOnPath` / `textOnSpine` | CQ 文本先由字体构造平面 glyph 面，再沿 spine 扫掠/排列 | faijs `cad.text` 已生成平面 text solid（`text` 在符号表，`brep/text/text-to-solid.ts`）；`cad.sweep` 支持沿路径扫掠，`cad.makeHelix` 等曲线也齐 | **路径 A 优先组合验证**：glyph face 外环/内环提取 → 作为截面调 `cad.sweep`（若文字要沿脊柱倾斜，用辅助/法向模式）。若组合探针无法表达 CQ 特定的字间距逐字放置/脊柱标架，再在 faijs 加**纯组合层**薄 op（不新增 occt-wasm 字体原语；字体原语 `Font_BRepTextBuilder` 已在现有文字链中使用）。`test_text__r9` 的主阻塞是 F-4 `project`，不是字体绑定 |

#### F-9 assembly subshape metadata——结论：不是单纯补一个读取绑定；需 occt-wasm 补 Layer/ColorSurf/STEP 静态参数，faijs 补子形状元数据透出，并接受上游 OCCT STEP 子形状限制探针结论

**已证实的事实**（来自 occt-wasm `config.rs`、`facade/src/kernel.cpp:3133`、`ts/src/xcaf-document.ts` 与 CQ 守卫测试 `src/assembly-subshape-import-guard.test.ts`）：

1. **已经通的**：STEP 导入后子形状 label 计数（`test_assembly_step_import__subshape_assy` 已 `ported`）；`XcafDocument` 的 `getSubShapes` 能拿到子形状 label handle；`setName`/`setColor` 已绑定；装配成员级 name/color STEP 往返已通。
2. **4 条 blocked 的真实性质**：测试对 `kind ∈ {step, xml, xbf}` 参数化（`test_assembly.py:1079,1102` 的 fixture 参数，包含 XML/XBF 原生 CAF 持久化及 STEP），执行 `assy.save(...)` → `Assembly.importStep` / `Assembly.load` 回读后，子形状的 `name` 变成空、`color` 丢失或子形状数变化。守卫测试实测：
   - 原生 OCP（OCCT 7.9.x）`STEPCAFControl_Writer` 直写再直读同一 STEP，**也**出现 `color=False`、子形状 label 被重建（每原型 1 条）的情况——即上游 OCCT 自身的 STEP 子形状颜色/名称映射限制，不是 occt-wasm 单独造成的。
   - `writeStep`（`kernel.cpp:3133`）只开了 `SetColorMode(true)` 和 `SetNameMode(true)`，**没开 `SetLayerMode(true)` 和 `SetPropsMode(true)`**，也没设 `Interface_Static` 的子形状相关 STEP 参数（上游用 `write.stepcaf.subshapes.name` / `read.stepcaf.subshapes.name` 静态开关控制子形状名称写入，需核对数值语义 0/1/2）。
   - `xcafSetColor`（`config.rs:3746`）**硬编码 `XCAFDoc_ColorGen`**，而上游写面颜色用的是 `XCAFDoc_ColorSurf`（`assembly.py:1925`）；STEP 颜色 mode 有多个槽位，通用色与面色混用会导致导出后读回的是面默认色或材质色。
   - **Layer 工具完全未绑定**：`config.rs` 里没有任何 `XCAFDoc_LayerTool` 方法（没有 `SetLayer`/`GetLayerLabels`/`GetLayers`/`AddToLayer`）。上游 `assembly.py` 对子形状 layer 的处理是：先 `shapeTool.GetSubShapes(partLabel, sublabels)` 拿 label，再 `layerTool.AddToLayer(layerLabel, subLabel)`。虽然 `xcafImportSTEP`（`config.rs:8016`）已经设了 `SetLayerMode(true)`，但没有 LayerTool 就无法读写 layer。
   - **XML/Bin 驱动未绑**：`xcafImportSTEP` 走 `STEPCAFControl_Reader`，`xcafExportSTEP` 走 `writeStep`；没有 `XmlXCAFDrivers` / `BinXCAFDrivers`（`TDocStd_Application` 或 `LDom` 流式保存）绑定。而 CQ 的 `Assembly.save('*.xml')` / `Assembly.load('*.xml')` 用的是原生 OCAF XML/Bin 文档保存。

**满足路径设计（分 P0 必做探针、P1 确定绑定、P2 条件项）**：
- **P0 先做 2 个最小对照探针（在 occt-wasm 测试环境写一次性探针，重要结论按规则沉淀为测试代码）**：
  - 探针 1（纯 C++ OCCT 或 wasm 内 C++ 原语对照）：对同一装配，测 `SetLayerMode(true) + SetPropsMode(true)`、`Interface_Static` 的 `write.stepcaf.subshapes.name` / `read.stepcaf.subshapes.name`（核对 OCCT 8.0 中该参数的取值定义）以及 `XCAFDoc_ColorSurf` 组合下，子形状 name/color 的 STEP 往返是否改善；明确区分“参数没开”与“OCCT 8.0 本身不支持”。此结论写成 `test/` 里的行为测试。
  - 探针 2：确认 4 条 blocked 的镜像 `.faijs` 里实际保存的格式后缀（step 与 xml 各占多少），避免把 XML/Bin 的问题误派给 STEP writer。
- **P1 occt-wasm 确定要做的纯 XCAF 原语补齐**（全部无业务逻辑，只包 XCAF 工具方法）：
  1. `writeStep` / `readStep`（XCAF 路径）：补 `writer.SetLayerMode(true)`、`writer.SetPropsMode(true)`（reader 对应 `SetLayerMode(true)`/`SetPropsMode(true)`，import 侧 layer mode 已开则核对 props mode）；按探针 1 结论决定 `Interface_Static` 参数是否在 `xcafExportSTEP`/`xcafImportSTEP` 内显式设置。
  2. `xcafSetColor`：增加 `colorType` 参数（`0 = XCAFDoc_ColorGen, 1 = XCAFDoc_ColorSurf, 2 = XCAFDoc_ColorCurv`），TS wrapper `setColor` 保留旧签名默认 `ColorGen`（兼容已有测试），新增可选参数供 CQ/faijs 传 `ColorSurf`；同时核对 `STEPCAFControl_Writer` 的 `SetColorMode` 对 `ColorSurf` 的覆盖。写“`ColorSurf` 导出的 STEP 能被 `STEPControl_Reader` 读到面样式颜色”的行为测试。
  3. 新增 `XCAFDoc_LayerTool` 纯绑定组（句柄体系复用现有 `xcafSetName(docHandle, targetHandle, ...)` 的 doc/label 解析约定——实施前读 `xcafSetName` 的 C++ body 确认 `targetHandle` 编码是 label handle 还是 shape handle，保持一致）：
     - `xcafLayerSetName(docHandle, layerLabelOrShapeHandle, name)` 或 `xcafGetLayerTool` 句柄管理：推荐**不暴露裸工具类指针句柄**（避免生命周期泄漏），沿用现有方法对句柄的设计——若现有 xcaf 方法第一个参数都是 document/shape label handle，则 Layer 绑定直接以 `docHandle` 或 `labelHandle` 为参数，在 C++ 内部 `XCAFDoc_DocumentTool::LayerTool(Locator(label))` 获取工具。方法列表：`xcafGetLayerLabels(docHandle)`（返回 layer label 句柄数组，需沿用本仓字符串/数组返回编码或新增只读查询方法 + 按索引取值方法，参照现有 `xcafGetSubShapeLabels` 的编码方式）、`xcafGetLayerName`（可复用 `xcafGetName`）、`xcafNewLayer(docHandle, name)`、`xcafAddToLayer(docHandle, layerHandle, itemHandle)`、`xcafGetLayers(docHandle, itemHandle)`（返回 layer 名称数组，用 JSON 字符串或现有字符串列表编码返回，避免复杂 handle 数组泄漏）。
     - 每个绑定写 round-trip 测试：设 layer → 导出 STEP → 重新 import → `xcafGetLayers` 读回 layer 名。
  4. XML/Bin CAF 持久化（若探针 2 确认 blocked 含 XML 且产品决定覆盖）：绑定 OCCT 自带的 `XmlXCAFDrivers::DefineFormat` + `TDocStd_Application::SaveAs`（写临时文件到 Emscripten/WASI 虚拟 FS 读字节返回，或内存 `LDOM_ByteChannel` 流）与对应 `Open` 恢复 document。若团队决定 CQ 的 XML/XBF 持久化由 CQ 自己用序列化层实现，则这条划给 CQ 本地 IO（不违背几何算法红线，因为 OCAF XML 容器持久化不属于几何算法），**需用户拍板归属**。
- **P1 faijs 侧改动**：
  - `packages/core/src/occt-kernel/occtKernel.ts:347` 附近的 `importXCAFFromSTEP` 包装：目前主要整理成员级名称/颜色，扩展装配树节点类型，增加可选 `subshapes?: Array<{ shape: Shape; name?: string; color?: [number, number, number]; layers?: string[] }>`（可选字段保证向后兼容），内部通过新 `occt` 方法/`xcafGetSubShapeLabels` 与几何 hash 匹配提取。STEP 回读子形状 label 只返回“原型内局部 face/shell”时，faijs 负责用 `TShape` 位置对应到调用方的成员面（对应 CQ 守卫测试注释提到的“step: subshape labels are reported in prototype-local frame”）。
  - 导出侧：faijs 现有 STEP 导出（`exportStep` / `api/export`）若已有装配导出接口，补可选子形状元数据透传参数（或走底层 `XcafDocument` 方法供 CQ 调用）；公开 TS 类型改动补 `test-d` 正/负类型测试。
- **P1 CQ 侧（协同说明）**：上游写子形状属性的正确顺序（`assembly.py:1908-1936`）是：先 `GetSubShapes` 收集 part 原型已有的 sublabels，**不是**无条件重复 `AddSubShape`；按面集合把每个 sublabel 与输入 face 对上，再设 `name`（可选）、`ColorSurf`、layer。CQ 侧 `Assembly` 包装照此调用，避免重复 label 导致读回时多出一层原型 label（守卫测试已观察到 `cube_1` 原型多 1 条、`cyl_1` 原型多 2 条 label 的现象）。
- **验收**：4 条 `op:assembly-subshape-import` 中，Layer 相关断言由新绑定支撑；STEP 子形状 name/color 若 P0 探针证明 OCCT 8.0 原生限制仍在，则形成证据文件并走单独提案（决定是否将对应断言降级为 XCAF 内存内往返验证或修改测试期望），**不靠改比较容差或伪造标签混过**。

### 4.2 原需求 §2.1 / §2.2 逐项核对与迁移归属表

下面覆盖原需求 §2.1（10 行）与 §2.2（31 行）的每一行。表中“faijs 目标核对”一栏的符号均已对照 `symbol-table.generated.ts` 精确验证（`√` = 在 `cad` 符号表，`occt` = 在 `occt.*` 命名空间但不在 `cad`）。

#### A. 原需求 §2.1（已委托项复核）

| 本仓入口 | 原需求目标 | 源码核对结果 | 后续动作与归属路径 |
|---|---|---|---|
| `box/sphere/cylinder/cone/wedge/torus` | `cad.box/.../wedge` | `wedge` 及所有基本体均在符号表；CQ 本地 `wedge` 是否仍自造几何需在迁移 W0 用 `rg` 扫一次 `workplane.ts` | **A**：确认后接线到 `cad.wedge`，删除本地几何构造 |
| `fuse/union/cut/intersect/combine/imprint` | `cad.union/subtract/intersect/booleanOp` | `union/subtract/intersect` 均在符号表，且都支持 `fuzzyValue`/`glue`/`simplifyAngularTolerance`/`unify`；**`booleanOp` 不在 `cad` 符号表**，带完整选项的通用布尔规范名是 **`cad.boolean`**（`api/boolean-op/index.ts`）。`imprint` 当前还有 2 条 `history:images` blocked | **A**：`booleanOp` 调用改为 `cad.boolean`（或 `union/subtract/intersect` 传 options）；`imprint` 的演化 images 属历史链补齐（§4.4），不在 occt-wasm 加新几何原语 |
| `translate/rotate/mirror/moved` | `cad.translate/rotate_euler/mirror` | `translate`、`rotate`、`rotate_euler`、`mirror` **都已在符号表** | **A**：维持委托，W1 清理残留 L1 直调 |
| `extrude` | `cad.extrude` | `cad.extrude` 支持 `taper/upTo/both/through/backwardUpTo` 等；CQ 本地 `workplane.ts:3515` 把 `taper`、非平面 `until`、快捷截面（rect/circle/polygon）拆在本地做，且 `taper` 与 `upTo` 同时存在时 CQ 本地拒绝 | **A 为主 + F-6 组合**：能组合的直接组合；`taper` 非零在通用层需要精确 `LocOpe_DPrism` 时走 F-6c；`both && upTo` 在 faijs `extrude` 内支持或双向组合 |
| `revolve` | `cad.revolve` | `revolve` 在符号表 | **A**：维持/清理本地残留直调 |
| `loft` | `cad.loft / cad.loftAdvanced` | `loft` 与 `loftAdvanced` 都在符号表；`cad.loft` 默认 `ruled=true` 与 CQ 默认平滑不同，调用必须显式传 `ruled`；`test_loft__r4` 的 `kernel:loft-coplanar-sections`（共面截面 loft）与 `test_loft_to_vertex__c`（顶点截面退化）是特殊用例 | **A**：常规 loft 直接委托并显式传 `ruled`；共面多截面 loft 若 OCCT `ThruSections` 本身限制，先跑小探针确认是否需 faijs 预处理（不预设新内核绑定） |
| `sweep` | `cad.sweep` | 单截面已可委托；多截面与 `normal` 见 F-1；auxSpine 见 F-1 顺带排查 | **A + F-1** |
| `faceOn` | `cad.faceOn` | `faceOn` 在符号表，但实现（`wire-on.ts`）只接收 `Face` 数组（compound 文字输入直接报 `E_FACEON_INPUT_NOT_FACE`），且用 3D 点插值近似而不是上游的 UV `Geom2dAPI_Interpolate` pcurve（详见下方 `faceOn` 专条） | **B + C**：扩 `faceOn` 接受复合 Face 输入/内部展开 `Faces()`；补齐 UV 2D 插值绑定以解决 `test_faceOn__f2` |
| `history / History` | `cad.evolution` + `evolutionImages` | `evolution` 与 `history` 在符号表；**`evolutionImages` 不是独立 `cad` 符号**（它是演化记录上的查询字段/属性或底层 API） | **A**：CQ 薄适配调 `cad.evolution`/`cad.history` 的返回对象或库层查询接口，不新建同名几何 op |

#### B. 原需求 §2.2（本地几何实现 31 行逐项核对）

| 本仓入口 | 原需求拟定的 faijs 目标 | 源码核对结果（精确名与现状） | 满足路径与具体方案 |
|---|---|---|---|
| `cutBlind` | `cad.extrude({combine:'cut', upTo})` | 已核实 `ExtrudeOptions` **本来就支持** `combine?: 'union' \| 'cut'`（`api/extrude.ts:223`）与 `baseFeature`，内部走 `cutFromBase`（`extrude.ts:549-554`），并且 `upTo` 支持平面/选择器截止；CQ `cutBlind` 的 `clean` 选项在 CQ 适配层组合 `cad.unifySameDomain` 处理 | **A**：直接调 `cad.extrude(profile, { combine: 'cut', baseFeature, upTo })`（无需 CQ 侧再手写一次 `subtract`）；仅 `BRepFeat_MakeDPrism` 斜底伪影复刻时涉及 F-6d |
| `cutThruAll` | `cad.extrude({through})` + `cad.subtract` | `extrude` 支持 `through`，但已核实源码契约（`extrude.ts:470`）：`through` **必须同时传 `combine: 'cut'` 和 `baseFeature`**，不能与 `length`/`upTo` 等混用；当前还有 1 条 `kernel:crash-polygon-cutThruAll`（多边形 cutThruAll 崩溃） | **A**：直接调 `cad.extrude(profile, { through: true, combine: 'cut', baseFeature })`（或在非 cut 场景用 `through` 生成刀具再 `subtract`）；`cutThruAll` 崩溃单列调试任务（先最小复现，看是大深度数值问题还是截面拓扑问题） |
| `hole/cboreHole/cskHole/threadedHole` | `cad.extrude/revolve + subtract`，thread 用 `cad.thread/screw` | `cad.thread` 和 `cad.screw` **均在符号表**；`threadedHole` 的螺纹精度由 thread op 支持 | **A**：CQ sugar 组合基本体/revolve profile + `subtract` + `thread`/`screw`，保留参数解析在 CQ |
| `fillet/chamfer` | `cad.fillet/cad.chamfer` | 两者都在符号表；且已核实 `cad.chamfer` **已支持**距离-角度模式（`chamfer.ts:20,104,359`：`type='distanceAngle'` 配 `angle` 弧度参数走 `chamferDistAngle`） | **A**：直接迁移 `cad.fillet`/`cad.chamfer`，角距模式透传 `type:'distanceAngle'` 与 `angle`，不新增参数 |
| `shell/hollow` | `cad.shell` | `cad.shell`（挖空去面壳体，`shell(shape, faces?, thickness)`）和 `cad.offset`（3D 曲面偏置）都在符号表。上游 `Shell.makeShell(faces)` 是**缝壳**，与 `shell()` 抽壳不同——CQ 适配时必须区分 `cad.shell`（hollow）与 `cad.sew`（makeShell） | **A**：hollow 走 `cad.shell`，缝壳走 `cad.sew`/`sewAndSolidify`；注意 `cad.shell` 的 `faces` 参数类型（`Shape[]` 或 selector 引用，按 `shell.ts` schema 接线） |
| `draft` | `cad.draft` | `cad.draft` 在符号表；已核实 occt-wasm 的 draft C++ custom body 写死了 `maker.Add(face, pullDir, angleRad, gp_Pln())`——`gp_Pln()` 默认构造即**原点 XY 中性面**，所以非原点/非 XY 中性面必然失效 | **A（默认中性面）+ C/B（非默认中性面）**：occt-wasm 把硬编码的 `gp_Pln()` 改为由透传的中性面点坐标与法向量构造 `gp_Pln(gp_Pnt(px,py,pz), gp_Dir(nx,ny,nz))`（工作包 O-12，纯参数透传，保持 TS 旧调用默认原点 XY）；faijs `draft` 把 `neutralPlane` 的点/法向传入 |
| `offset` | `cad.thicken/offset` | `cad.offset` 已在符号表（`api/offset.ts`，调 `BRepOffset_MakeOffset` skin 模式，`offset`/`offsetFaces` 支持厚度与可选 `offsetFaces` 列表）；`thicken` 也在 | **A**：直接委托 `cad.offset`；thicken 的 joinType 见下 |
| `splitFace/split` | `cad.splitByPlane`/`cad.split` | `splitByPlane`、`split` 都在符号表；`cad.split`（`splitBrep`）接受 `tool: Shape \| Shape[]`（含面工具）并调内核 `split(h, tools)`，目前未传 `fuzzyValue`（内核 `split` 已支持 fuzzy）；`op:splitByFace` 还剩 `testParametricSurface__r2` 1 条 blocked（带内点的参数曲面分割） | **A + 小修**：常规走 `cad.splitByPlane`/`cad.split`；若 `cad.split` 遇到近重合分割失败，给 `split` options 补 `fuzzyValue` 透传（内核已有，纯 B 层参数透传） |
| `section` | `cad.sectionByPlane` | `sectionByPlane` 在符号表 | **A**：迁移 |
| `clean` | `cad.unifySameDomain` | `unifySameDomain` 与 `simplify` 都在符号表；**`clean` 不在符号表**（无需把 CQ 方法名 `clean` 立成新几何 op） | ✅ **已完成**（CQ 侧）：`workplane.ts` 已优先调 `cad.fixShape` + `cad.unifySameDomain`（含 `kinds` 与 `onInvalid:'fallback'`），L1 兜底保留并标记 `// faijs gap:`。 |
| `consolidateWires` | `cad.wire/sew/unifySameDomain` 或立项 | 上游 `Workplane.consolidateWires`（`cq.py:2321-2343`）主要是**修改 `pendingWires`/`pendingEdges` 状态机**，内部尝试把相连 wire 合并。原需求 §2.2 与 §3.2 自相矛盾：§3.2 已正确把 `consolidateWires` 列为“必须留在本仓的 2D 状态” | **A + 留在 CQ 状态层**：CQ 保留 `consolidateWires` 状态处理；其几何部分用现有 `cad.wire` / `cad.wireFromEdges`（`wire`/`wireFromEdges` 均在符号表）组合相连边，尝试失败回退原 wire 列表。不立项 faijs 几何 op |
| `helix` | `cad.helix` | `helix` 和 `makeHelix` 都在符号表（`helix(pitch, height, radius, center?, dir?, lefthand?)`），内核 `makeHelixWire`/`makeHelixWireHanded` 都在 | ✅ **已完成**（CQ 侧）：`workplane.ts` 已委托 `cad.helix({ radius, pitch, turns, axis, origin, handed })`，删除本地 `makeHelixWireHanded` 直调。关于 F 清单外提到的 helix 扫掠问题：见 §4.4 `helix` 说明（BSpline 管面非解析圆柱是 `MakePipeShell` 正常结果） |
| `twistExtrude` | 原需求写"faijs 缺口" | **误判**：`cad.twistExtrude` 已存在且算法路线与上游一致 | ✅ **CQ 侧正角度委托已完成**：`workplane.ts` 正角度直接调 `cad.twistExtrude`；负角度保留 loft 兜底并标记 `// faijs gap:`。faijs 侧仍需补负角度（见 **F-2**） |
| `sweep` 多截面 | 原需求写“K-21 缺口，逐截面 pipeShell+fuse” | CQ 本地 `workplane.ts` 多截面确实不是正确多 `Add` 原语；faijs 无多 `Add` | 见 **F-1**（C 新 `sweepMultiSection` + B `cad.sweepSections`） |
| `sweep normal=` | `cad.sweep`/`sweepRaw` orientation | faijs `sweep` 有 `orientation:'normal'`，但底层 `buildSweep` 的 `mode=2` 是 `SetMode(gp_Dir)`（副法线），上游 `normal` 是 `SetMode(gp_Ax2)`（固定标架） | 随 **F-1** 一并补齐 `gp_Ax2` 模式，CQ 把 `normal` 映射到该模式 |
| `planarCap` | `cad.planarCap` 或 `solidFromFaces` 扩展 | 上游无同名平面封口函数；字面平面封口可用现有 op 组合 | 见 **F-3**（A 组合；上游 `cap` 走 B `cad.fillSurface`） |
| `solidFromFaces/shellFromFaces/solid/solidWithInner/addCavity` | `cad.solidFromFaces/sewAndSolidify/union/subtract` | `solidFromFaces`、`sew`、`sewAndSolidify`、`makeSolid`、`union`、`subtract` 都在 `cad` 符号表；`shellFromFaces`/`solidWithInner`/`addCavity` 不在 `cad`（其中 `addCavity` 当前在 CQ 本地用 `cut` 加壳组合，且 `test_addCavity__*` 已全部 **`ported`**） | **A**：缝壳→`cad.sew`→`cad.makeSolid`（= `shellFromFaces` 组合）或 `solidFromFaces`；带内壳实体→外环 `makeSolid`/`sewAndSolidify` 加内壳壳体组合（若 `makeSolid` 只收单壳，用布尔 `subtract` 构造腔体即可覆盖 cavity 语义）。不新增同名 op |
| `faceFromPoints` | `cad.nonPlanarFace/faceOnSurface` | `nonPlanarFace` 和 `faceOnSurface` **都在符号表**（`makeNonPlanarFace` 是内核名不是 `cad` 符号） | ✅ **已完成**（CQ 侧）：改为 async，委托 `cad.wire(ring, { closed: true })` + `cad.faceFromWire(wireShape)`。 |
| `faceMakePlane/faceMakeSplineApprox` | `cad.profile/nurbsSurface/surface` | `profile`、`nurbsSurface`、`surface`、`interpolateSurface` 均在符号表；`faceMakeSplineApprox` 需要点阵**逼近**成 Face，见 F-8 第二行 | 平面：A（`cad.faceFromWire`/`profile`）；SplineApprox：走 F-8 的 B+C（`cad.approximateSurface`） |
| `parametricCurve/parametricSurface` | `cad.interpolateCurve/surface/nurbsSurface` | 见 F-8 第一、二行 | 采样插值走 A（`interpolateCurve`/`interpolateSurface`）；带 `DegMin/DegMax/smoothing` 的逼近走 F-8 的 B+C |
| `splineFace` | `cad.surface/interpolateSurface` | 同上 | A 优先；`Face.makeSplineApprox` 精确参数语义走 `cad.approximateSurface`（F-8） |
| `text/textOnSpine` | faijs text + `cad.sweep` | `cad.text` 已在符号表；`textOnSpine` 不在符号表 | A 组合（`text`/`profile` 线框 + `sweep`）；`text` 的 CQ 对齐/字距参数按 §3.5 留在 CQ（见 F-8 第四行） |
| `offset2D` | `cad.offset2d`（原文误指） | `cad.offset2d` 是 Face 偏置；wire 偏置要新建 `cad.offsetWire2D` 包装已有的内核 `offsetWire2D` | 见 **F-7**（B 新 `cad.offsetWire2D`，内核原语基本已备） |
| `slot2D/mirrorX/mirrorY/rotateAboutCenter` | `cad.profile/mirror/rotate` | `profile`、`mirror`、`rotate` 均在符号表；这三项是 CQ 坐标/原点约定糖 | **A**：按原需求 §3.5 保留 CQ sugar 组合，不新建 op |
| `exportBrep/importBrep/exportBin/importBin` | faijs `exportBrep/import_brep` 等 | 符号表中精确名字是 **`exportBrep` 和 `import_brep`**（`importBrep`/`export_brep` 不在符号表）；STEP/STL/3MF 为 `exportStep/importStep/import_step/exportStl/export3mf`；**`exportBin`/`importBin` 不在符号表**（若 CQ 的 `.bin` 指二进制 BREP `BinTools`/`BRepTools` binary stream，faijs `exportBrep` 当前是 ASCII BREP 字符串，`export-brep.ts:72`） | BREP/STEP：**A**（用符号表真实名字接线，库层 `import { importBrep }` 是否另有 TS 导出可在实施时查 `api/index.ts`）；**Bin**：先确认 CQ `exportBin` 指 BREP 二进制流还是 OCAF Bin（见 F-9）；若是 BREP 二进制流，在 occt-wasm 补纯 `BinTools`/`BRepTools` binary stream 读写绑定（返回 `Uint8Array`），再在 faijs 导出或按 CQ 本地 IO 薄适配保留 |
| `shape-class` 的 `volumeOf/areaOf/...` | 原文写 `cad.measureVolume/measureArea` | 原文名字**不存在**！符号表真实名字是 **`volume`、`area`、`length`、`centerOfMass`**（`measureVolume`/`measureArea` 均不存在）；包围盒是 **`bounds3D`/`bboxMin`/`bboxMax`**（`boundingBox` 不在符号表）；其余有 `shapeInfo`、`faceDetails`、`isValid`、`shapeType` | **A**：CQ 薄查询适配直接映射到上述真实 `cad` 查询 op（或库层查询 API），无需新建 `measureVolume/measureArea` |
| `splitShapeBy/replaceFacesOnSolid` | `cad.split`/`cad.sewAndSolidify` | `split`、`sewAndSolidify` 均在符号表；另外 `replaceFacesOnSolid` 的替换拓扑在 OCCT 通常用 `BRepTools_ReShape::Replace`（本方案 F-5 已引入 `BRepTools_ReShape`） | 分割：A（`cad.split`）；替换面：若 `split+sewAndSolidify` 组合探针结果不满足面替换几何，可在 `reshapeRemove` 同模块顺手补一个纯 `reshapeReplace(shapeId, oldIds, newIds)`（纯 `ReShape::Replace` 包装，与 `reshapeRemove` 成对、同为纯原语），faijs 提供薄组合，不为 CQ 写特殊判断 |
| `sketch.ts` 全部几何 | faijs `sketch/profile/sketchOnPlane` + solver | `sketch`、`sketchOnPlane`、`profile` 均在 `cad` 符号表；faijs 草图求解经 planegcs 由 `setSketchSolverInitFn` 注入（见根 `AGENTS.md`） | **A 迁移为主**：几何构造改调 faijs sketch/profile 与约束 API；CQ Sketch DSL 状态保留在 CQ。注意宿主/测试环境必须初始化 planegcs solver init fn，否则草图约束求解不可用 |
| `assembly` 求解 | 已委托 `api/assembly/*` | 源码确认 CQ assembly 已走 faijs；当前仅剩 1 条 `op:assembly-solve`（`test_PointInPlane_3_parts__box_and_vertex`：点面约束 + 多零件） | **A 排障**：属 `api/assembly` 求解器约束映射问题，不需要 occt-wasm 新几何原语；在 faijs `api/assembly` 补 PointInPlane 点面约束测试定位 |

### 4.3 原需求 §3 保留在 CQ 的内容：faijs 侧需要提供什么支撑

原需求 §3 列出的 Workplane 状态机、2D 草图状态、选择器、Sketch/Assembly DSL、CQ sugar、查询/类型薄适配**都应该留在 CQ**，不搬进 faijs。但它们要薄到“只调 faijs”，需要 faijs 保证以下底座完备（都是已有或小幅整理，不需要 occt-wasm 新几何原语）：

1. **选择器解析（§3.3）**：faijs 已有 `api/cadquery-selectors` 源码，且**已经公开**在 `packages/core/package.json` 的 `exports` 子路径 **`./api/cadquery-selectors`** 中（即 `@faicad/faijs/api/cadquery-selectors`），无需改动 `package.json` `exports` 或重跑 `gen-type-tests`（本方案没有其他新增 exports 子路径需求）。CQ 侧直接按该库子路径导入选择器解析，删除自写的第二套字符串解析算法（脚本面 `cad` 符号表不包含 selector 类构造器属正常设计）。
2. **查询底座（§3.6）**：统一使用已核实的 `cad` 符号：`volume`、`area`、`length`、`centerOfMass`、`bounds3D`/`bboxMin`/`bboxMax`、`shapeInfo`、`faceDetails`、`isValid`、`shapeType`、`outerWire`/`isWire`。若 CQ 需要 `radiusOf`/`geomTypeOf` 等，先查库层 `@faicad/faijs` 的类型查询函数，不要用不存在的 `cad.measureVolume`。
3. **2D 轮廓状态（§3.2）**：`consolidateWires` 状态留在 CQ，几何用 `cad.wire`/`cad.wireFromEdges`；曲线原语推荐非废弃的 `cad.interpolateCurve`（支持切向）与 `cad.approximateCurve`。
4. **Assembly（§3.4）**：约束求解继续走 faijs `api/assembly`，需要修的是 `PointInPlane` 单条用例；持久化容器（XML/XBF）的归属按 F-9 边界拍板（几何/装配数据模型仍走 faijs，OCAF 容器读写若要跨平台复用才放 occt-wasm/faijs IO，若纯 CQ 文件格式兼容保留 CQ 薄 IO 适配也符合“非几何算法”定位）。

### 4.4 未进原需求 F-1..F-9、但在当前 47 条 blocked / CQ 测试中出现的几何相关项归属

这部分是为了避免方案落地后 F 清单全绿、manifest 仍有大量“漏网几何 blocked”：

1. **`faceOn` / `wireOn` / `edgeOn` 精确 UV 语义（当前 `op:faceOn` 1 条：`test_faceOn__f2`）**：
   - 纠偏：`edgeOn/wireOn/faceOn` 把输入曲线点的 `(x, y)` 当 UV、忽略 `z` 是**上游本来就这么定义的**（上游 `shapes.py:5448` 就是 `pts = [(el.x, el.y) for el in pts3D]`），所以 faijs 这里方向没错。
   - 真正差异有两点：
     - 上游在 UV 空间用 **`Geom2dAPI_Interpolate(pts2d, params, periodic, tol)`** 插出 2D 曲线，再 `BRepBuilderAPI_MakeEdge(curve2d, surface)` + `BRepLib.BuildCurves3d_s(rv)`（`shapes.py:5467-5474`）。而 faijs `wire-on.ts` 先用 UV 采样出 3D 点、再 `interpolatePoints` 做 **3D 插值**，曲面上并没有精确的 2D pcurve；occt-wasm 已有的 `edgeOnSurface` 也是 3D `GeomAPI_Interpolate` 而非 2D UV 插值。
     - 上游 `faceOn` 对输入 shape 遍历 `el.Faces()`（所以 compound 文字 `"CQ"` 的每个字母面都会被处理），再用 `fbase.trim(wire, innerWires...)` 修剪；faijs `faceOnBrep` 在 `shapeType(fh) !== 'face'` 时直接抛错（`wire-on.ts:214`），对字母 `"C"` 和 `"Q"` 投影到球面 UV 时周期 unwrap/跨 seam 和孔环方向也更容易失败（`test_faceOn__f2` 期望 `len(f2.Faces()) == 2`）。
   - **方案**：
     - 路径 C（1 个小纯原语 `interpolateUVCurveOnSurface`）：在 occt-wasm 包装 `Geom2dAPI_Interpolate`（输入 `uvFlat`、`paramsFlat`（空则自动参数化）、`periodic`、`tol`、`faceId`），构造 `BRepBuilderAPI_MakeEdge(curve2d, face)` 后调 `BRepLib::BuildCurves3d`，返回 Edge `ShapeId`。纯 OCCT 原语，无任何业务判断。同时这条原语可直接补齐上游 `edgeOn(fbase, uvPoints, periodic, tol)` 的纯 UV 点数组重载！
     - 路径 B：faijs `edgeOn`/`wireOn`/`faceOn` 内部改用该 2D pcurve 原语构造精确曲面上的边（3D 曲线由 OCCT `BuildCurves3d` 自动生成），`faceOn` 输入改为递归展开 `Shape` 下的所有 `face`（而非只收顶层数组里的单面），再用现有宿主面建面能力构造 face/compound。`edgeOn` 同时支持 `edges`（现有）与纯 UV 点列（扩展第一参数形态或独立 `edgeFromUV` 参数，JSDoc 写标准形态）。验收 `test_faceOn__f2` 以及 `edgeOn/wireOn` 回归测试。
2. **`kernel:sweep-aux-spine-mode`（3 条：`test_sweep_aux__r1/r2`、`testSweep__result`）**：
   - 留档显示 `curvilinearEquivalence: true` 时体积 17759.157 与上游 OCP 20218.347 相差约 12.16%，而 `false` 或单模式基本正常。
   - 按根 `AGENTS.md`“分析 bug 不准钻牛角尖，先给全局清单”规则，列出所有可能原因再逐一做排除实验（不在方案阶段瞎猜唯一根因）：
     - 候选 1：`curvilinearEquivalence` 参数在 TS wrapper（`ts/src/index.ts:971` `options.curvilinearEquivalence ?? false`）或 `sweepOriented` 调用点被默认覆盖（`sweepFns` 某些路径传了对象/undefined 导致回落到 false）；
     - 候选 2：`buildSweep` 的 `SetMaxSegments(min(spans, sweepSegmentLimit(profile)))` 默认上限导致辅助线离散密度不足；
     - 候选 3：`SetMode(aux, CE, contact)` 第三参 `contact`（guideContact）上游默认 `BRepFill_NoContact`，faijs/CQ 调用点传了非 0 contact（如 `ModifiedContact`/`AngularContact`）；
     - 候选 4：`SetTransitionMode` 默认在 `sweepRawBrep` 与上游 `'transformed'` 不一致；
     - 候选 5：带孔/偏心截面在多引导线投影上的 `Add` 顺序与上游不同。
   - 每个候选对应一个独立开关在 occt-wasm 做矩阵探针（改 1 个变量测 1 次体积/截面位置），定位后只修对应参数透传或默认值映射；若发现是 `SetMode` 重载参数写错，属于纯绑定修复，不需要新算法。同时修 §4.1 F-1 已指出的 `sweepRaw` Pappus 守卫误杀问题。
3. **布尔近重合 B-spline（`kernel:boolean-near-coincident-bspline` 4 条）全局清单**：
   - 可能原因：① CQ 本地用 `loft` 近似生成的曲面与上游 `MakePipeShell` 曲面参数化不同但空间重叠；② 参考导出 STEP 再读回改变了 B-spline knots/poles 精度；③ 布尔默认 `fuzzyValue=0` 对重合容差敏感；④ 对称差比较（`compare` 用 `cut(a,b)` 与 `cut(b,a)`）在共面接触时自身数值噪声；⑤ 候选几何本身在端点有微小自交（先用 `isValid`/`BRepAlgoAPI_Check` 检查候选有效性）。
   - 实验顺序（严格按序，前一格解决就不做后一格）：
     1. 换用 `cad.twistExtrude` 真扫掠和 F-1 新 `sweepMultiSection` 生成与上游同构的几何，再跑比较器（**CQ 侧 `cad.twistExtrude` 正角度委托已完成**，负角度待 faijs 侧补齐后完全同构；`sweepMultiSection` 待 F-1 实施）；
     2. 检查候选 `isValid` 与导出 STEP round-trip 是否改变对称差；
     3. 在 CQ 自己的布尔调用处使用已有 `fuzzyValue`（先 1e-7 再 1e-6）；
     4. 若仍残留而体积/面积/包围盒/逐面质心均高度吻合，属于**比较器策略**问题——按 CQ 仓规则单独提交提案说明，绝不在几何内核里注入偏移量来骗过布尔。
4. **其余非核心几何/参考类 blocked**（不在 faijs/occt-wasm 盲立几何 API，只做明确归属）：
   - `kernel:occt-wasm-shell-reflex-vertex (K-23)`（`testClosedShell__s3`）：凹顶点 shell 缝合成实体，先最小复现并检查 `BRepBuilderAPI_Sewing` 后的 `ShapeFix_Solid` / `BRepCheck_Analyzer` 错误码；若 `sewAndSolidify` 缺少 `ShapeFix_Solid` 定向壳步骤，属于既有缝合封装流程修复（C 级小修，不加新业务概念）。
   - `history:images`（2 条 `test_imprint`）与 `op:history-subshape`（3 条 extrude/sweep/loft `sides`）：属 faijs 拓扑演化记录（`cad.evolution` / op `naming` / `Provenance`）覆盖面，不是新几何算法；在 faijs 对应 op 的 history 映射补演化项。
   - `ref:step-roundtrip-drops-part`、`ref:degenerate-compound-vertex`、`comparator:mixed-dim-boolean`、`op:assembly-solve`、`kernel:crash-polygon-cutThruAll`：前两个是参考数据/比较口径性质，后三个分别是装配约束映射（§4.2 末行）与布尔/拉伸崩溃复现任务（`cutThruAll` 多边形插件）。统一走“先最小复现、写 `*.test.ts` 回归、再修根因”的流程，不打包进 occt-wasm 原语开发。

---

## 5. 开发计划方案（一）：`occt-wasm` 项目

仓库：`C:\my\Faicad\occt-wasm`。代码生成核心文件：`xtask/src/codegen/config.rs`（方法声明与 custom body）、`xtask/src/codegen/emitter.rs`（如 `buildSweep` 等生成器逻辑）；TS 包装层：`ts/src/index.ts`、`ts/src/xcaf-document.ts`、类型定义文件（按现有 `types.ts` / `index.ts` 布局）；C++ 静态辅助（如 `writeStep`）在 `facade/src/kernel.cpp`（及对应头文件）。

### 5.1 实施前环境与工程约束

- 本次检查发现本机 `C:\my\Faicad\occt-wasm\occt` 目录当前为空（OCCT 子模块未在本地 Windows 检出）。occt-wasm 的 WASM 构建依赖 OCCT 源码、容器或 WASI 工具链；**开始 occt-wasm 开发前，先按该仓 `CLAUDE.md` / `README.md` 初始化子模块并确认可构建环境**。如果本机 Windows 不能直接构建 wasm，则在可用 Linux/容器环境完成 codegen → wasm build → `npm test`（或该仓对应测试命令），不要未编译验证就把绑定标为完成。
- 严格只封装 OCCT 原语：不写 CQ 的最近面排序、innerShell 筛选、in-solid 跳面规则或“为了像参考”的几何偏移。
- 向后兼容：保留旧 raw 方法签名；新参数面或新算法通过**新增方法**或 TS 层重载分发实现。方法名不得与已有 142 个 `occt.*` 方法冲突（例如不要复用已被 HLR 占用的 `projectEdges` 名字）。
- 每个新增方法/新增参数必须配“行为差异测试”（证明不同输入/开关产生不同几何或元数据结果），并通过 `ts/src/index.ts` 的类型签名与 `XcafDocument` 包装。
- 按需求方/用户既定规则：上游开源 PR 若涉及向第三方仓库提交，必须先让用户审查方案与 diff（相关经验规则）；版本号、发布按 occt-wasm 仓自身流程，不用手改下游硬编码版本来假装升级。

### 5.2 occt-wasm 工作包清单（按优先级与依赖排序）

| 编号 | 工作包 | OCCT 原语与 C++ 行为 | TS 包装签名（示意） | 优先级 | 行为验收测试要点 | 支撑的 faijs / CQ 需求 |
|---|---|---|---|---|---|---|
| **O-1** | 多截面管道扫掠 + 固定标架模式 | 新增 `sweepMultiSection`：`BRepOffsetAPI_MakePipeShell` 多次 `Add(profile, withContact, withCorrection)`；完整暴露 `SetMode`（含 Auxiliary CE/contact 与新增 `gp_Ax2` 固定标架，固定标架需明确起点坐标与方向）与 `SetTransitionMode/SetTolerance/SetMaxSegments/SetMaxDegree/SetForceApproxC1/SetFrenet`；`maxSegments` 仅在显式传入时设置；可选 `MakeSolid()`；打包参数数组规避 WASI 16-scalar 限制。同时检查既有 `sweepFull` 的 `maxSegments` 默认压上限逻辑是否需要修正（保留旧 raw 行为或经 TS 分发新参数面） | `sweepMultiSection(profileIds: ShapeHandle[], spine: ShapeHandle, options?: MultiSectionSweepOptions): ShapeHandle` | P0（最高） | ① 截面位于 spine 中点时能延伸到 spine 末端（区分 loft）；② 弯 spine 4 截面体积/端点与 OCP 参考一致；③ `GpAx2` 固定标架 `normal=(0,1,1)` 端面法向断言通过；④ `maxSegments`、`withCorrection`、`transitionMode` 各自开关生效测试 | F-1（`cad.sweepSections`）、`normal` 扫掠、部分 `testSweep__result` |
| **O-2** | 修正扫掠参数映射导致的 `auxSpine` CE=true 偏差 | 不改算法，按 §4.4 的 5 候选矩阵定位：`curvilinearEquivalence` 透传、`guideContact` 枚举映射、`maxSegments` 上限、`transitionMode` 默认值、`SetMode(aux, CE, contact)` 重载选择；只改有证据的参数映射/默认值，修复同步用于 `sweepFull` 与 O-1 共用 helper | 复用 `sweepOriented` / `sweepFull` TS options（若 TS options 缺参数透传则补齐） | P0 | 对 3 个 auxSpine CE=true 参考体积（如 `20218.347` 级参考）在显式传参与默认传参下结果一致；每个默认参数映射有防回归测试 | F-1 延伸、`kernel:sweep-aux-spine-mode` 3 条 |
| **O-3** | 两种曲面投影原语 | 新增两个独立方法：① `normalProjection(wireOrEdgeIds, faceId, tol, continuity, degree, maxSegments)` 包装 `BRepAlgo_NormalProjection` + `SetParams`；② `cylindricalProjection(edgeIds, targetId, dx, dy, dz)` 包装 `BRepProj_Projection` 逐 edge 循环 `More/Current/Next` 收集全部投影片段进 compound（方法名避开 HLR `projectEdges`） | `normalProject(curves: ShapeHandle[], face: ShapeHandle, options?: NormalProjectOptions): ShapeHandle`<br>`cylindricalProject(edges: ShapeHandle[], target: ShapeHandle, direction: Vec3): ShapeHandle` | P0 | ① 法向投影闭合力圆在圆柱面上仍为闭合曲线，`degree`/`tol` 影响离散；② 柱面投影在方向反转/有遮挡多分支时正确返回全部片段（`res_w1, res_w2` 场景）；③ 投影到平面/圆柱/球面宿主 | F-4（`cad.project`）、`test_project__*` 3 条与 `test_text__r9` |
| **O-4** | `BRepTools_ReShape` 移除/替换 | 新增 `reshapeRemove(shapeId, removeIds)`（循环 `Remove` + `Apply`）与按需同批的 `reshapeReplace(shapeId, oldIds, newIds)`（`Replace` + `Apply`，仅在 F-5 连带项确认需要时做）；纯拓扑替换，不做自动愈合 | `reshapeRemove(shape: ShapeHandle, subshapes: ShapeHandle[]): ShapeHandle`（replace 同理） | P0 | ① `test_remove__br` 场景（挖腔后删 innerShell）：shell 数 2→1、面数 12→6、`isValid`；② 移除单个面 vs `defeature` 结果不同；③ 删不存在子形状的安全行为 | F-5（`cad.remove`）、`test_remove__br` |
| **O-5** | `LocOpe_DPrism` 拔模棱柱原语 | 新增 `dPrism(faceId, length, angleRad)`：直接调 `LocOpe_DPrism(face, length, angleRad)`，`IsDone` 检查后 `store(dprism.Shape())`；`length` 与 `angleRad` 不做内部换算（`height/cos` 放在 faijs 调用侧）。按需做 `dPrism` 的 until-face 重载前必须先读 OCCT 8.0 头文件确认构造器面列表 | `dPrism(face: ShapeHandle, length: number, angleRad: number): ShapeHandle` | P1（F-6c/F-6d 拍板后提级） | 与 `BRepOffsetAPI_MakeDraft` 在相同输入下的高度/角度/面数行为差异对比；`angle` 正负方向测试 | F-6c（`extrude` taper 精确路径、`prism`） |
| **O-5b** | `BRepFeat_MakeDPrism` until-face（条件项，需先拍板） | 纯包装 `BRepFeat_MakeDPrism` 的 basis/sketch 构造、`Perform(depth)`、`Perform(upToFace)`；**先完成 F-6d 的产品决策**（接受干净平面 until 并走参考提案，还是必须复刻 UV 斜底）再启动 | 若实施：`dPrismUntilFace(...)` 参数按 OCCT 构造器原样透传 | P2（条件） | 复刻模式与参考 `testCutBlindUntilFace__wp` 的底面范围与体积一致；干净模式不受影响 | F-6d、`kernel:BRepFeat_MakeDPrism` 1 条 |
| **O-6** | 曲线/曲面点逼近完整参数 | 新增两个纯原语（保留旧 `approximatePoints`/`bsplineSurface` raw 不变）：① `approximateCurveAdvanced(flatPoints, optionsPacked)`：`GeomAPI_PointsToBSpline` 的 `(DegMin, DegMax, Continuity, Tol3D)` 重载与 `(SmoothX, SmoothY, SmoothZ, DegMax, Tol3D)` smoothing 重载，`MakeEdge` 返回；② `approximateSurfaceFace(pointsFlat, uCount, vCount, optionsPacked)`：`GeomAPI_PointsToBSplineSurface` 两种重载 + `BRepBuilderAPI_MakeFace(surf, Precision::Confusion())` 返回 Face | `approximateCurveWithOptions(points: Vec3[], options: ApproxCurveOptions): ShapeHandle`<br>`approximateSurface(pointsGrid: Vec3[][], options: ApproxSurfaceOptions): ShapeHandle`（内部展平并校验 `uCount*vCount`） | P1 | ① `degMin/degMax` 改变曲线/曲面的 U 或 V 阶数；② `smoothing` 开启后与精确插值不同（残差随权重增大）且保留非 smoothing 参数默认 `minDeg=1, maxDeg=6/3` 与旧硬编码 `3,8` 的行为差异；③ 返回结果是 Face | F-8（`cad.approximateCurve` 扩参、`cad.approximateSurface`）、`parametricSurface/splineFace` 迁移 |
| **O-7** | UV 空间二维样条插值生成曲面边 | 新增 `interpolateUVCurveOnSurface(uvFlat, paramsFlat, periodic, tol, faceId)`：`Geom2dAPI_Interpolate`（带显式 `params` 或默认参数化）→ `BRepBuilderAPI_MakeEdge(curve2d, face)` → `BRepLib::BuildCurves3d` → `store` | `edgeFromUVPointsOnSurface(face: ShapeHandle, uvPoints: [number,number][], options?: { params?: number[]; periodic?: boolean; tolerance?: number }): ShapeHandle` | P1 | ① 2D UV 点拟合精度满足 `tol`；② 与 faijs 原 3D 点插值在弯曲曲面上的形状不同（证明用了 UV 曲线）；③ `periodic=true` 闭合有效 | `edgeOn/wireOn/faceOn` 修正、`test_faceOn__f2` |
| **O-8** | `thicken` 的 joinType 与 `fillSurface` 的 `SetResolParam` 参数补齐 | ① `thicken`（`config.rs:2600-2637`）Face/Shell 分支当前硬编码 `GeomAbs_Arc`：为 `thicken` 增加 `joinType` 参数（沿用 `0=Arc, 1=Intersection, 2=Tangent` 编码，TS wrapper 保留旧调用默认 Arc，CQ/faijs 需要上游对齐时传 Intersection）；② `fillSurface`（`config.rs:2580`）：核对现有 10 参数对应 `SetConstrParam` 的映射，增加可选 `resolParams`（三元组 `SetResolParam`）或扩展参数对象透传 | `thicken(shape, offset, tolerance?, joinType?)`（保持 TS 旧参数兼容）；`fillSurface` 扩展可选参数由 TS options 暴露 | P0（小改动、解锁多条填充线） | ① 凹角/收缩边界下 `Arc` 与 `Intersection` 面面积或圆角边数不同；② `SetResolParam` 改变填充收敛/参数化结果；③ `fillSurface` 支撑面 G1 约束生效测试 | F-3 `cap`/`fillSurface`、F-1 开截面封口、`interpPlate` 5 条、`thicken` CQ 迁移 |
| **O-9** | `offsetWire2D` 多环完整性核对 | 核对 `config.rs:1357-1371` 的 `BRepOffsetAPI_MakeOffset::Shape()` 在 4 区域自交/收缩输入下是否包含全部结果环；若有丢失，用 `BRepOffsetAPI_MakeOffset` 的结果迭代/`TopExp_Explorer` 收集全部 wire 组成 compound 返回（仅结果收集，不改偏置算法）；保留单 edge 拆分的既有兼容逻辑 | 复用现有 `offsetWire2D(wireId, offset, joinType)`；TS 包装层文档明确可能返回 compound | P1（F-7 前置验证） | 内凹/自交测试输入返回 4 个独立闭合 wire，面积与参考一致 | F-7（`cad.offsetWire2D`）、`testOffset2D__s` |
| **O-10** | XCAF Layer 工具、`ColorSurf` 与 STEP writer 参数 | ① `writeStep`（`kernel.cpp:3133`）补 `SetLayerMode(true)`、`SetPropsMode(true)`（并核对 `xcafImportSTEP` 的 props mode）；② `xcafSetColor` 增加 `colorType`（`ColorGen`/`ColorSurf`/`ColorCurv`），TS 旧调用保持默认；③ 新增基于 `XCAFDoc_DocumentTool::LayerTool` 的原语：`xcafNewLayer`、`xcafAddToLayer`、`xcafGetLayerNames`（返回 string/JSON 数组）、`xcafGetLayerLabels` 等，句柄编码严格复用 `xcafSetName` 的现有约定；④ 按 P0 探针结论决定是否设置 `write/read.stepcaf.subshapes.name` `Interface_Static` 参数 | `XcafDocument` 增加：`createLayer(name): XcafLabel`、`addToLayer(layer: XcafLabel, target: XcafLabel): void`、`getLayers(target?: XcafLabel): string[]`；`setColor(target, color, kind?: 'gen' \| 'surf' \| 'curv')` | P1（先做 F-9 P0 探针） | ① 设 layer → STEP 导出 → 导入 → `getLayers` 读回名称；② `ColorSurf` 与 `ColorGen` 在 STEP 导出结构中的样式类型不同；③ 原生 OCCT 8.0 子形状 name/color STEP 限制探针沉淀为测试与结论报告 | F-9、`op:assembly-subshape-import` |
| **O-11** | XML/Bin CAF 文档持久化 与 二进制 BREP IO（按边界拍板决定） | 若决定由 occt-wasm 承担：`XmlXCAFDrivers`/`BinXCAFDrivers` 的 format 注册、内存/虚拟文件 Save/Open（返回字节/读入字节）；若是 BREP `BinTools` 流：`BinTools_ShapeSet` 或 `BRepTools` binary 流读写绑定 | 字节数组进出，不暴露文件系统路径依赖 | P2（条件项） | 内存 round-trip 保持子形状 label、名称、颜色、layer | CQ `exportBin/importBin` 或 Assembly XML/XBF 持久化 |
| **O-12** | `draft` 中性面位置参数透传（极小修复） | 已核实 C++ custom body 写死 `maker.Add(face, pullDir, angleRad, gp_Pln())`（默认构造即原点 XY 面）：将 `gp_Pln()` 改为由新增参数 `nx, ny, nz, px, py, pz` 构造 `gp_Pln(gp_Pnt(px,py,pz), gp_Dir(nx,ny,nz))`；为保留旧 raw 签名兼容，新增重载方法 `draftAngleAtPlane`（或 TS 层分发），旧 `draft` 内部调新方法并传默认 `(0,0,0,1,0,0)` 中性面 | `draftAngleAtPlane(shape: ShapeHandle, faceIds: ShapeHandle[], pullDir: Vec3, neutralPoint: Vec3, neutralNormal: Vec3, angleRad: number): ShapeHandle`（返回面列表/新形状规则与原 `draft` 保持一致，实施时按原签名返回类型写全） | P1 | ① 非原点中性面（如 z=5）与原点中性面的拔模体积/位置不同且符合几何预期；② 倾斜中性面法向生效；③ 默认中性面与原 `draft` 结果完全一致 | §4.2 `draft` 行、`cad.draft` 非原点中性面支持 |

### 5.3 occt-wasm 测试与交付步骤（每个工作包统一执行）

1. 在 `xtask/src/codegen/config.rs` / `emitter.rs` 改声明与生成代码后，运行本仓 codegen 检查（`cargo` 侧测试/格式检查按 `CLAUDE.md`），生成 raw bindings 与 TS 声明。
2. 构建 wasm 与 TS 包；为每个新绑定写测试（放置在该仓既有测试目录 `test/` 或对应 TS 测试目录，遵循本仓 `*.test.ts` 与测试 runner 配置），覆盖：正常行为、边界/失败输入（非 wire 传进 `MakePipeShell`、空方向向量传进投影等）和**选项行为差异**。
3. 在 occt-wasm 仓库内跑 `npm test`（或其完整测试脚本）与类型检查/lint；所有新增测试不得靠 `.skip` 通过。
4. 版本升级与发布：按 occt-wasm 自身发布流程升版本；随后 faijs 在 `packages/core/package.json` 更新 `occt-wasm` 依赖版本并安装（遵循 lockfile 与 lockstep 规则，禁止用本地绝对路径 link 冒充发布版本提交到仓库）。
5. 向 faijs 提供交接清单：新增/修改的方法名、TS 签名、错误码/抛错行为、默认参数值与测试样例，供 faijs 侧做 L1/L3 封装。

---

## 6. 开发计划方案（二）：`faijs` 项目

仓库：`C:\my\Faicad\faijs`。核心 L3 API 位于 `packages/core/src/api/`；脚本面由 `createRuntime` 内置注入 `cad`（唯一保留绑定名），库面走具名子路径导出（如 `@faicad/faijs/api`、`@faicad/faijs/sdk`），两套面不混用。

### 6.1 faijs 新增 op 汇总（只列真正需要新增的）

| 新 op 名（全部进 `cad` 主符号表） | 规范签名（JSDoc 只写此形态） | 底层来源 | 关键实现/契约要点 |
|---|---|---|---|
| **`sweepSections`** | `sweepSections(sections: Array<Shape \| { outer: Shape; inner?: Shape[] }>, spine: Shape, options?: SweepSectionsOptions): Shape` | O-1 `sweepMultiSection`（C） | 单截面集合一次多 `Add`；内孔按上游先外后内再 `subtract`；选项支持固定标架 `normal`（`gp_Ax2`）、auxSpine（`CE`）、transition/tol/maxSegments/maxDegree；`paramDims` 正确标注长度/角度 |
| **`project`** | `project(curves: Shape \| Shape[], target: Shape, options?: ProjectOptions): Shape` | O-3 `normalProject` + `cylindricalProject`（C） | `direction` 决定法向/柱面投影；支持 `continuity/degree/maxSegments/tolerance`；当 `output:'faces'`（或明确的面投影标准选项）时用宿主面 pcurve 构造含内外环的 Face/compound，供后续 `extrude` 直接拉伸出正确面数；`engines: ['occt']` |
| **`remove`** | `remove(shape: Shape, subshapes: Shape \| Shape[]): Shape` | O-4 `reshapeRemove`（C） | `BRepTools_ReShape` 直接移除，不做延伸愈合（区别于 `defeature`）；返回移除后的 Shape |
| **`offsetWire2D`** | `offsetWire2D(wire: Shape, offset: number, options?: { join?: 'arc' \| 'intersection' \| 'tangent' }): Shape` | 已有内核 `offsetWire2D`（O-9 核对多环） | 平面 wire 偏置；保留全部区域环（单环返回 wire，多环返回 compound，JSDoc 写明）；与 `offset2d`（Face 偏置）区分；`paramDims: { offset: 'length' }` |
| **`approximateSurface`** | `approximateSurface(points: Vec3[][], options?: ApproximateSurfaceOptions): Shape` | O-6 `approximateSurface`（C） | 点网格 `GeomAPI_PointsToBSplineSurface`（`tolerance` 默认 1e-2，minDegree 默认 1，maxDegree 默认 3）+ `MakeFace` 成 Face；支持可选 `smoothing: [number, number, number]`；校验每行点数一致 |
| **`fillSurface`** | `fillSurface(boundary: Shape \| Shape[], options?: FillSurfaceOptions): Shape` | 已有内核 `fillSurface` + O-8 `SetResolParam`/G1 参数核对 | 通用多约束填充（`supportEdges`/`supportFaces`/连续度 G0-G2/约束点/引导线）；把原来只在 `occt.*` 的能力提升到 `cad` 标准 op，JSDoc 写命名参数对象标准形态 |

> 明确**不新增**的同名 op：`twistExtrude`（已有，只扩参）、`planarCap`（A 组合即可，不建新几何 op）、`spline`（已有 `interpolateCurve`）、`measureVolume`/`measureArea`（用 `volume`/`area`）、`clean`（CQ 薄适配映射到 `unifySameDomain`）、`consolidateWires`（状态机留 CQ）、`booleanOp`（用 `cad.boolean`）、`textOnPath`（先 A 组合验证，确有必要再单独立纯组合层 op）、`shellFromFaces`/`addCavity`（A 组合即可，CQ `addCavity` 已 ported）。

### 6.2 faijs 现有 op 的参数/行为修正清单（向后兼容）

| 现有 op / 文件 | 改动内容 | 兼容性与类型/测试要求 |
|---|---|---|
| `twistExtrude`（`api/brep-operations/sweepFns.ts` + 对应 defineOp 声明处） | ① 去掉 `angle < 0` 拒绝，`angle < 0` 时调用已有的 `makeHelixWireHanded(origin, axis, absPitch, height, 1, true)` 生成长度为高度、半径 1 的左手辅助螺旋（`angle = 0` 保持清晰报错，避免零俯仰螺旋退化）；② 第 1 参扩为联合类型 `wire: Shape \| { outer: Shape; inner?: Shape[] }`（前 4 参位置不变；第 5 参历史占位 `profile` 不动；内环按上游逐环扫掠后 `subtract`）；`paramDims` 确认 `angleRad` 标 `'angle'` | CQ 侧正角度委托已完成（`workplane.ts` 直接调 `cad.twistExtrude`）；负角度待 faijs 侧实现后移除 loft 兜底。旧调用 100% 兼容；补正角度、负角度、带内孔截面的体积/有效性测试 |
| `extrude`（`api/extrude.ts` + `api/up-to.ts`） | ① 修正 `ExtrudeUpTo` 过时注释（`up-to.ts` 已是 COG 射线行走）；② 明确 `both: true` 与 `upTo` 支持（内部双向组合，移除或收窄互斥报错，保留文档更新）；③ 核对 `'next'` 的 in-solid skip（I-beam 用例）；④ 非零 `taper` 路径路由到 O-5 `dPrism`（`LocOpe_DPrism`）作为精确实现，同时保留旧选项语义 | 更新 JSDoc 与 `api.d.ts`（注意 `api.d.ts` 是 `packages/core/scripts/gen-api-dts.ts` 生成文件，禁止手改）；同步 `test-d`；补 `both+upTo`、非零 taper 测试 |
| `draftPrism`（`api/solid-offset/index.ts`） | 修 `paramDims`：`direction` 是方向向量不应标 `'length'`（会导致单位缩放误改方向）；JSDoc 说明它底层是 `BRepOffsetAPI_MakeDraft`，与 `LocOpe_DPrism` 区别在文档里写清（不要在 JSDoc 列兼容别名） | 补单位缩放不变方向测试 |
| `draft`（`api/draft.ts` + occt-wasm draft C++ body，工作包 O-12） | 已确认内核 draft C++ body 硬编码默认构造的 `gp_Pln()`：接入 O-12 透传的中性面点/法向，faijs `draft` options 的 `neutralPlane`（点与法向）完整传给内核 | 加非原点中性面与倾斜中性面法向拔模测试 |
| `thicken`（`api/thicken.ts` + 引擎类型声明） | 透传 O-8 的 `joinType?: 'arc' \| 'intersection' \| 'tangent'`（为保持 faijs 存量测试不回归，默认保持 `arc` 并在 JSDoc 写明；CQ 需要 Intersection 时在调用处显式传 `'intersection'`） | 补 `joinType` 各值行为差异测试与 `test-d` |
| `sweepRaw`（`api/sweep-advanced.ts`） | Pappus 守卫跳过条件扩展为：`law` 非 `'none'`、或 `orientation === 'auxiliary'`、或显式 `auxSpine`/`support` 时跳过 | 加带偏置/缩放 auxSpine 的扫掠回归测试，证明原先误报守卫的场景现在通过且几何正确 |
| `faceOn` / `wireOn` / `edgeOn`（`api/wire-on.ts`） | ① 改走 O-7 的 `interpolateUVCurveOnSurface` 生成带精确 pcurve 的边；② `faceOn` 输入展开所有子面（接受复合文字 Shape），处理周期 U unwrap 与内外环方向；③ `edgeOn` 支持纯 UV 点列输入形态（`Vec2[]` 或 `[number,number][]`） | 既有 `edgeOn/wireOn/faceOn` 测试全绿 + `test_faceOn__f2` 目标场景单测（球面文字 2 个字母面） |
| `approximateCurve`（`api/curve-sketch/index.ts`） | 增加可选第三参 `options?: { minDegree?: number; maxDegree?: number; continuity?: 'C0' \| 'C1' \| 'C2'; smoothing?: [number, number, number] }` 调 O-6 新原语；JSDoc 去掉旧兼容示例，只写标准形态（`@deprecated` 的 `approximatePoints` 保持不动） | `paramDims` 补齐 `minDegree/maxDegree` 为 `'plain'`、`tolerance` 为 `'length'`；补参数透传行为测试 |
| `split`（`api/brep-operations/booleanFns.ts`） | 若 `splitBrep` 调用内核 `split` 未传 fuzzy，给 `cad.split` options 补可选 `fuzzyValue` 并透传（内核已支持） | 近共面分割行为测试 |
| `ExtrudeUpTo` 类型注释 / `draftPrism` / `sweepRaw` 等文档 | 代码行为改动同步更新对应 README/JSDoc；`packages/core/src/api/api.d.ts` 改 schema 后重跑 `npx tsx packages/core/scripts/gen-api-dts.ts`；本方案不需要新增 `package.json` `exports` 子路径（`./api/cadquery-selectors` 已公开） | 满足 `doc-sync`（10 项门禁）与生成文件同步检查 |
| XCAF/装配元数据（`occt-kernel/occtKernel.ts`、`api` 导出/导入装配处） | ① 导入侧读取子形状 `name/color/layer` 并映射为装配节点的可选 `subshapes` 元数据（注意 prototype-local 坐标系与成员实例位置的关系）；② 导出侧支持将子形状 `ColorSurf`/name/layer 写入 XCAF label（使用上游的“先 `GetSubShapes` 匹配 label、再设属性”逻辑，逻辑放 faijs/CQ 的 XCAF 适配层而非 occt-wasm 原语内） | 公开类型补 `test-d`；XCAF round-trip 测试同时验证成员级与子形状级结果 |

### 6.3 faijs 侧工程落地规范（每个新 op 必查清单）

1. **文件与注册**：op 放在 `packages/core/src/api/` 对应语义模块（或新文件），使用 `defineOp({ name, brep, schema, argNames, argKeys, paramDims, naming, engines })`（如仅用 `occt` 特有方法，显式声明 `engines: ['occt']`，确保非 occt 引擎在执行前被静态拦截抛 `BrepUnsupportedError`，不做运行时 try-catch 回退）。`api/api-namespace.ts` 通过 `core` 聚合自动收录导出（若 `index.ts` re-export 则自动进入命名空间；`symbol-table.generated.ts` 用其生成脚本更新，确认生成脚本命令后执行，不手改）。
2. **签名与类型**：公开类型改动同步到 `packages/core/test-d/*.test-d.ts`（或对应 `src/**/*.test-d.ts`）加正向 `expectTypeOf` 与负向 `@ts-expect-error`。`paramDims` 仔细核对每个参数维度（长度、角度、纯数），避免方向向量被标长度。
3. **测试**：测试放 `packages/core/test/**/*.test.ts`（不与源码同目录），覆盖：
   - 新 op 的几何正确性（体积、面数、端面法向、有效性 `isValid`）与所有新参数 L2 调用覆盖（满足 `check-api-test-coverage.ts` 门禁）；
   - 错误路径测试：故意触发抛错时用 `vi.spyOn(console, 'error').mockImplementation(...)` 等捕获并断言（满足 stderr 零容忍）；
   - 防回归测试：把本次核对发现的“与直觉不符”事实写成 `GOTCHA:` 测试留档（根 `AGENTS.md` 铁律 2），例如：`cad.offset2d` 是 Face 偏置而非 wire 偏置、`cad.boolean` 而非 `cad.booleanOp`、`edgeOn` 的 XY→UV 语义、`LocOpe_DPrism` 与 `BRepOffsetAPI_MakeDraft` 的拓扑差异。
4. **执行顺序（严禁用 CI 找 bug）**：
   1. 先跑自己新写/修改的测试文件（vitest 定向跑，wasm 测试注意内存，8GB 机器避免高并发重型文件）；
   2. 单独跑可能受影响的测试（`sweep`、`extrude`、`thicken`、`offset`、`draft`、`loft`、`boolean`、`step`、assembly 相关测试）；
   3. 跑 `npm run typecheck`（或单包 typecheck + `test-d` tsc）、`npm run lint`、`node scripts/check-ghost-deps.mjs`、API 测试覆盖门禁；
   4. 以上全绿后才跑 CI：`node scripts/ci.mjs --profile=static`，再按需 `--profile=pr-fast`；每次 CI 失败记住失败项，后续只重跑失败项，不反复跑全量 CI。新增导出 op 后还需确认 `npm run doc-sync` 通过（非 plans 文档不引用本 plans 文档）。

---

## 7. 跨项目顺序、里程碑与波次对齐

### 7.1 依赖顺序（关键路径）

`occt-wasm` 必须先发布新版本，faijs 才能依赖其新 raw 方法（或联调期间本地临时链接验证、提测前切回 npm 正式版本），faijs 合入并发布后，下游 `faijs-cadquery` 才能正式接线验收。

建议拆成 4 个里程碑，避免“9 个 F 项全部做完才交付”导致的大爆炸：

| 里程碑 | 包含工作包 | 目标与可独立交付的结果 | 下游 `manifest` 预期影响（验收以实测为准，不预先手改状态） |
|---|---|---|---|
| **M0：基线核实与探针清零（不改公开行为）** | faijs 过时注释/测试基线核对；occt-wasm 环境准备与 O-2 / F-9 P0 / F-6d 决策探针；F-2 现有 `cad.twistExtrude` 直连实验 | 用 1–3 天拿到三组硬证据：① `cad.twistExtrude` 直接替换 CQ 本地 loft 后 4 条 `boolean-near-coincident-bspline` 剩余多少（**CQ 侧正角度委托已完成**，待 faijs 补负角度后全量验证）；② `auxSpine` CE=true 的 5 候选矩阵结果；③ F-9 STEP 子形状在原生 OCCT 8.0 下的极限边界、F-6d 斜底语义是否复刻的产品拍板 | 可能仅靠接线就解锁部分 twist / auxSpine 用例；把不确定项全部变成有证据的确定项 |
| **M1：高价值新原语与对应标准 op（核心 4 件套）** | occt-wasm：**O-1、O-2、O-3、O-4、O-8**；faijs：**`cad.sweepSections`、`cad.project`、`cad.remove`、`cad.fillSurface`** + `sweepRaw` Pappus 守卫修复 + `twistExtrude` 负角度/内孔补齐 | 一次性打通多截面扫掠、两种投影、ReShape 移除和带约束填充。每个包独立测试、独立发布小版本（occt-wasm → faijs） | 直接覆盖 `sweep-multisection-pipe`（5）、`op:project`（2）+ `project`（2）+ `test_text__r9`、F-5 `remove`（1）、`interpPlate` 相关的大部分路径 |
| **M2：2D 偏置、精确拉伸参数、逼近曲面与贴曲面 UV** | occt-wasm：**O-5、O-6、O-7、O-9**（O-5b 视 F-6d 决策）；faijs：**`cad.offsetWire2D`、`cad.approximateSurface`** + `twistExtrude`/`extrude` taper/`approximateCurve`/`draft` 参数扩展 + `faceOn`/`edgeOn`/`wireOn` UV 精确化 | 完成 §4.1 剩余通用几何项，补齐 `draft` 中性面、thicken joinType 等已知参数短板 | 覆盖 `offset2D-multi-region`（1）、`op:faceOn`（1）、`op:prism-from-face` 中 taper 部分、`testExtrudeUntilFace` 镜像修正后重判；F-8 参数曲线/曲面落地 |
| **M3：装配子形状元数据与外围 blocked 收口** | occt-wasm：**O-10**（O-11 按拍板）；faijs：XCAF 子形状元数据导入导出透出；并行处理 §4.4 的演化 images/subshape、`PointInPlane` 装配约束、多边形 `cutThruAll` 崩溃 | 完成 F-9 可在 wasm/STEP 层完成的部分；明确哪些残余必须走 CQ 参考/比较器提案或上游 OCCT 限制记录 | `op:assembly-subshape-import`（4）按探针结论最大化收敛；`history:*` 等按独立子任务收敛 |

### 7.2 与原需求 W0..W5 迁移波次的对齐建议（供下游仓参考执行）

原需求 W0–W5 是下游 `faijs-cadquery` 的迁移顺序，本方案不改变其“CQ 不私藏几何算法”的目标，但建议调整依赖关系：

- **W0（冻结新增）**：不变；但在静态守卫白名单中区分“faijs 缺口标记”和“纯 CQ 状态机”。原需求 §8 验收要求的 `npm run typecheck && npm run lint && npm run build && npm test` 需结合该仓 `CLAUDE.md` 允许的命令执行（`CLAUDE.md` 明确禁止默认使用 `npm run build` 重建 binding，因为会同步清掉 `tests/` 镜像文件！**这是下游仓的一个硬冲突点**：原需求 §8.3 要求 `npm run build`，而 `faijs-cadquery/CLAUDE.md` 明确写“构建只用 `npx tsc -p tsconfig.build.json`，绝不使用 `npm run build` 除非要求重建 bindings”——下游执行 W1 验收时必须遵守 `CLAUDE.md` 用 `tsc -p tsconfig.build.json`，不能跑会覆盖测试镜像的 `npm run build`）。本方案在此特别标注，避免后续执行时把 790 个测试镜像冲掉。
- **W1（特征/变换/布尔收口）**：依赖 M1 前已有的 `cad.fillet/chamfer/shell/draft/offset/unifySameDomain/split/splitByPlane/sectionByPlane`，现在就能做，**不必等 M1**。每个 op 迁移按原需求 §8.4 提供“调用了 faijs op 的探针/单测 + 几何回归”。
- **W2（extrude/revolve/loft/sweep 全分支）**：拆两批——无缺口分支立即走 A；多截面/`normal`/up-to taper 分支对接 M1/M2 发布的新 op。
- **W3（Sketch/Assembly）**：sketch 几何走 `cad.sketch`/`sketchOnPlane`/`profile`（注意 solver 初始化注入），assembly 求解维持 `api/assembly` 并修 `PointInPlane`。
- **W4（IO/查询/Shape 包装）**：立即做，映射到真实符号 `exportBrep/import_brep`、`volume/area/length/centerOfMass/bounds3D/shapeInfo/faceDetails/isValid/shapeType`；Bin/XML 按 F-9/O-11 拍板执行。
- **W5（faijs 缺口落地）**：更名为“接入 M1–M3 已落地的标准 op”，不在 CQ 内先写私有实现，过渡期只保留带明确 `faijs gap: <op>` 注释的显式失败/现状保留并登记。**已完成的部份**：`twistExtrude`（正角度）、`helix`、`clean`、`faceFromPoints` 四项已在 CQ 侧委托给 faijs 标准 op（`cad.twistExtrude`、`cad.helix`、`cad.fixShape`+`cad.unifySameDomain`、`cad.wire`+`cad.faceFromWire`），其中 `twistExtrude` 负角度仍保留 loft 兜底并标记 gap。
- **红线重申**：迁移过程中绝不手动改 `tests/manifest.json` 的 `status`/`blockedBy` 状态（状态翻转由该仓测试 runner / manifest 生成脚本根据 ref 对比结果判定）；绝不放宽容差；`compare` 策略若要调整必须单独提案。

---

## 8. 风险清单与全局排障预案

| 风险 | 影响 | 预防/应对策略 |
|---|---|---|
| **下游消费的包版本与源码不同步** | CQ 的 `package.json` 依赖 npm 版本，而 faijs 源码已演进（例如符号表有 226 个符号，部分旧注释写于更早版本）。在 faijs 源码里核到的 op，CQ `node_modules` 里不一定已装上 | 每个里程碑结束后正式构建/发布新版本（版本号必须走 `set-version` 脚本），CQ 升级安装后再测；联调期本地链接验证不作为交付状态 |
| **把 OCCT 上游固有限制当成 occt-wasm bug 死磕** | F-9 STEP 子形状 name/color、F-6d `BRepFeat_MakeDPrism` UV 斜底已证明在原生 OCP/OCCT 下同样存在或属于特定算法行为 | M0 强制先做原生 C++/OCP 对照探针；确属上游限制的，产出最小 C++ 复现与测试证据，走单独提案决定产品验收口径，**不伪造元数据、不放宽比较器容差** |
| **新 op 参数维度（`paramDims`）或 `naming` 错误导致单位缩放或 History 测试劣化** | 例如 `draftPrism` 把 `direction` 标 `length`、新扫掠 op 命名演化不符合 `cq.history` 预期 | 新 op PR 必查 `paramDims` 表；`cq.history` 对 extrude/loft/sweep 的 coverage 必须达到 `exact` 或明确 `roles`（原需求 W2 验收线），不拿私有布尔覆盖结果 slot |
| **occt-wasm WASI 16 标量参数上限与句柄泄漏** | `sweepMultiSection`/`fillSurface` 等参数多，超限时 wasm-bindgen/Emscripten 签名报错或临时 handle 未释放 | 按 `fillSurface` 现有模式打包 `number[]` options 并做长度校验；返回复合 compound 由 `store` 接管所有权，临时构造的 wire/shape 按现有 C++ 惯例管理（非 handle 栈对象自动析构，TS 层 `Handle` 及时 release） |
| **测试 stderr 零容忍 / API 覆盖门禁 / `test-d` 漏改** | faijs CI 硬门禁失败 | 按 §6.3 清单在每个工作包内自检；API 覆盖 L1+L2 跑 `npx tsx scripts/check-api-test-coverage.ts --package=packages/core`（或包脚本）确认 |
| **下游误跑 `npm run build` 清空测试镜像** | `faijs-cadquery` 的 790 个 `.faijs` 镜像被重置，测试基线丢失 | 下游只用 `npx tsc -p tsconfig.build.json` 编译 `src/`（依据该仓 `CLAUDE.md`）；若必须重建 bindings，先提交并确认流程 |
| **大改现有 op（如 `extrude` taper 默认切到 `LocOpe_DPrism`）造成既有测试面数变化** | 原有用 `BRepOffsetAPI_MakeDraft` 预期面数的测试回归 | 分两步：先新增 `cad.draftPrism`/`extrude` 的精确参数或独立实现路径供 CQ 使用并跑受影响测试；确认 `LocOpe_DPrism` 语义对齐后再决定是否替换默认 `taper` 实现，并同步更新行为差异测试 |

---

## 9. 最终验收标准（本方案开发完成后）

1. **faijs 侧**：
   - 新增 6 个标准 op（`sweepSections`、`project`、`remove`、`offsetWire2D`、`approximateSurface`、`fillSurface`）全部进入 `cad` 符号表并可被 `.faijs` 脚本直接调用（`engines` 静态白名单正确）；
   - §6.2 列出的现有 op 参数/行为补齐全部落地，旧调用签名无破坏，`api.d.ts` 与生成物同步；
   - `cadquery-selectors` 直接按已公开的子路径 `@faicad/faijs/api/cadquery-selectors` 被下游库面导入（无需改 `exports`）；
   - 新增/修改代码通过自身测试、受影响测试、`typecheck`（含 `test-d`）、`lint`、API 测试覆盖门禁、`doc-sync`，并在最后跑通 `node scripts/ci.mjs --profile=static`（或 `pr-fast`）。
2. **occt-wasm 侧**：
   - O-1..O-10 与 O-12（及拍板纳入的 O-5b/O-11）按纯 OCCT 原语边界实现，无 CQ 业务逻辑混入；
   - 每个新方法和每个新选项都有“能证明行为差异”的测试；旧 raw 方法签名保持兼容；
   - wasm 与 TS 全量测试、类型检查/lint 全绿，发布正式 npm 版本。
3. **下游协同验收（`faijs-cadquery`）**：
   - 上述 6 个 `cad` 新 op 与现有 op 扩展被 CQ 适配层真实调用（有 mock/调用计数单测），`workplane.ts`/`shape-class.ts`/`sketch.ts` 对应本地几何算法删除，`kern().<geometryOp>` 直调白名单缩减；
   - F-1..F-9 对应的验收用例在**参考对比口径不放松**的前提下逐个重跑；结果如实写回（状态由测试/manifest 工具自动判定，不手改 JSON）；对于探针证明属于上游 OCCT 8.0 或参考数据本身限制的残余项，附最小复现测试和单独提案链接，不标“已解决”。
