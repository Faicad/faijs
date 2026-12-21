# library 022–028 逆向驱动的 faijs 改进开发计划

> 2026-12-20｜状态：已实施（WP-1～WP-5，2026-12-21）｜2026-12-21 按最新 main 核对并拆出钣金计划
>
> 用户原话：请把你上面的分析写出一份完整的方案文档。 随后补充：其它的改进点是另外一份开发计划。
>
> 核对基线：`@faicad/faijs 0.52.0`（`main @ 86d9299b`）。

本计划只包含 022–028 逆向过程中暴露的**非角度、非钣金**能力缺口与工具链改进；角度口径统一已收口并由 `2026-12-20-angle-radian-unification-plan.md` 负责（默认弧度，按度写 `DEGREE(x)`）。薄壁折弯件的 sheetmetal 能力已拆出，见 `2026-12-21-sheetmetal-library-development-plan.md`。与已有 2026-12-19 方案、019-020 方案重合的事项在 §2、§3 标注归属，不重复设计。

## §1 背景与基线

### 1.1 022–028 结果

| 件名 | 实体数 | 状态 | 逆向暴露的缺口 |
| --- | --- | --- | --- |
| 022 | 7 | `EQUIVALENT`，已提交 | 多实体成员索引、装配级 compare 定位 |
| 023 | 1 | `EQUIVALENT`，已提交 | 无阻塞 |
| 024 | 1 | `EQUIVALENT`，已提交 | 无阻塞 |
| 026 | 219 实体 / 29 原型 | `EQUIVALENT`，已提交 | 大量重复原型的脚本组织、孔系阵列表达 |
| 028 | 17 | `EQUIVALENT`，已提交 | `cad.compound` 往返与逐成员核对 |
| 027 | 89 | 完成 79/89，整件未交付 | 多实体汇总、复杂连接器件、截面退化、放样面型 |

027 已完成实体的主要阻塞点集中在：

- `cad.sections` 在相切/临界层返回 `area=0、rings=0`，现有 `notes`（如 `'tangent'`）只是字符串提示，缺少 `empty` / `degenerate` 区分与候选偏移，需要人工改偏移重采样；
- `cad.loft` 的 `ruled` 默认就是 `true`，但两平行平面多边形截面仍生成 B 样条侧面，影响后续布尔与比较；
- 微小 B 样条过渡面已能读取次数、节点、控制点与权重，但缺少按参数采样、受 `maxDeviation` 控制的解析近似与误差报告；
- 布尔 `SLIVER_SUSPECT` / `unifySameDomain` 失败的诊断无法直接定位到残差特征；
- 批量生成脚本与错误提示仍需人工补脚手架。

027 的薄壁折弯件需求已拆出，由 `2026-12-21-sheetmetal-library-development-plan.md` 承接。

### 1.2 目标

- 让多实体装配（022/026/027/028）可以按成员稳定导入、建模、比较和定位差异；
- 把 027 剩余件和后续 029–101 批次的常见重复工作收敛为可复用能力；
- 不发明 faijs 独有规则；优先复用既有 op 与成熟 CAD API 语义，缺什么补什么。

## §2 与既有计划的去重关系

| 本次诉求 | 既有能力/归属 | 本计划动作 |
| --- | --- | --- |
| 多实体导入/导出、逐成员比较、成员索引与名称 | 019-020 WP-01/WP-10 核心已落地；多 solid 导入截断已修复，`cad.import_step({ path, assembly: true })` 已有 XCAF 装配导入；`compareStepBuffers` 已有逐实体配对布尔与 `solidDetails` | 不重复设计 API；复用现有实现并补 022/026/027/028 验收，同时列出字段缺口（现有逐成员表只有 6 个字段） |
| 选择器解释、拓扑血缘、布尔/倒圆结构化诊断、`unifySameDomain` 安全模式 | 019-020 WP-02/04/05/07 已落地 | 复用既有诊断字段；本计划只补“残差 solid 导出 STEP 供 `step_metrics` / `step-tools` 定位”的消费要求 |
| B 样条读取、NURBS 重建 | `cad.faceDetails().params.bspline`、`cad.edgeDetails().curve.bspline` 已输出次数、节点、重数、控制点、权重；`cad.nurbsCurve` / `cad.nurbsSurface` 与 core `step-tools` 的 `step_get_face` / `step_get_edge` 复用同构数据 | 不新增读取 API；只补按参数采样与 `maxDeviation` 解析近似 |
| 角度口径 | 全 API 弧度统一已收口 | 新增/修改字段按弧度契约与 `*Deg`/`*Rad` 互斥规则实施，无额外迁移门禁 |
| 布尔恢复阶梯与自动恢复事件 | 已落地能力（`W_BOOLEAN_AUTO_RECOVERED` 等） | 不改机制，只加 027 样件回归 |
| 平面放样、`sections` 退化诊断、错误提示与脚本生成器 | 现有计划未覆盖 | 本计划新建 WP-1～WP-5 |

## §3 需求台账

| 编号 | 来源 | 需求 | 优先级 | 归属 |
| --- | --- | --- | --- | --- |
| N-01 | 022/026/027/028 | 多实体成员稳定索引、逐成员 compare、首个差异定位（现有 `solidDetails` 仅 `aIndex/bIndex/volumeA/volumeB/centerDistance/matched`，需明确扩展字段） | P0 | 复用 019-020 已落地部分，本计划验收并补字段 |
| N-02 | 027 i32 等 | `cad.sections` 在现有 `notes`/`areaExact` 基础上区分 `empty` 与 `degenerate`，相切层给结构诊断或可选自动偏移 | P1 | WP-1 |
| N-03 | 027 i10/i77 等 | 两平行多边形截面放样（默认 `ruled=true` 或显式传入）生成纯平面侧面，不再隐式出 B 样条 | P1 | WP-2 |
| N-04 | 027 i3/i9 等 | B 样条读取复用现有 `faceDetails`/`edgeDetails`，补按参数采样，提供受 `maxDeviation` 控制的解析近似和误差报告 | P2 | WP-3 |
| N-05 | 027/026 脚本编写 | `import_step` 参数错误清晰提示正确调用形式；提供受约束的批量脚本骨架生成器 | P2 | WP-4 |
| N-06 | i35 折弯残差等 | compare 差异定位可导出 A-B/B-A 残差 solid 的 STEP 供二次测量 | P1 | WP-5（消费既有 compare 配对布尔与诊断成果） |
| N-07 | 022/026/028/027 | 多实体汇总前检查：solid 数量、索引顺序、成员体积/bbox/质心齐全 | P0 | 本计划验收清单，不新增 op |

## §4 调用方可见变更设计

### 4.1 多实体装配工作流（N-01/N-07）

**现状**

- 多 solid 导入不再截断；`cad.import_step({ path, assembly: true })` 已有 XCAF 装配导入，返回 compound，成员保持顺序，`shape.meta.metadata['faijs:assembly']` 与 `['faijs:assemblyMembers']` 记录 `name`、`color`、`location`、`path`；逐成员 bbox、体积、质心尚未写入元数据。
- `compareStepBuffers` 默认逐实体配对布尔；`solidDetails` 目前仅 `aIndex`、`bIndex`、`volumeA`、`volumeB`、`centerDistance`、`matched`，缺 `centerOfMass`、`bbox`、`faceCount`、`residualA`、`residualB`、`status`。
- `cad.exportStep` 按 compound children / assembly behavior 取成员名与颜色，尚未见消费 `faijs:assemblyMembers` 回灌 behavior 的路径；装配导入后直接导出是否保留成员名、颜色与位姿需实测，若缺失列入本计划补齐。

**调用方期望**

- `cad.import_step({ path, assembly: true })` 返回结构化 compound，成员保持顺序并带 `meta.name`、颜色、位姿（已有）；补齐逐成员 bbox、体积、质心与易用的结构化成员视图；
- `cad.exportStep` 能消费同一结构并保持成员数、名称、颜色与位姿；
- `compareStepBuffers`/`compare_steps.mjs` 对多实体返回逐成员对照表：现有 `aIndex、bIndex、volumeA、volumeB、centerDistance、matched` 之上补齐 `centerOfMass、bbox、faceCount、residualA、residualB、status`（最终字段名以 API 评审为准）；
- 任一成员不等价时，报告直接给出第一个差异成员的索引与误差类型。

**验收样例**

- 022（7 solid）、026（219 solid）、028（17 solid）不经人工拆 STEP 即可逐成员核对；
- 027 合并后 89 solid 顺序与参考 0-based 索引一致，体积/质心/bbox 总差满足既有容差。

实现落在既有 019-020 已落地工作项；字段缺口只在本计划记录增量需求，不另起重复 API。

### 4.2 `cad.sections` 退化层诊断（N-02）

**现状**

- `SectionLevel` 现有 `notes`（`'tangent'`、`'open-chain'`、`'face-stitch-failed'`、`'segments-unavailable'`）与 `areaExact`；`rings=0` 且存在未归类交线链时已标 `'tangent'`，不是完全无提示，但没有 `empty`/`degenerate` 状态区分、链端点诊断与 `autoOffset`。

**调用方变化**

- 在现有 `notes`/`areaExact` 基础上新增状态字段：`status: 'compared' | 'empty' | 'degenerate' | 'error'`（名称以最终 API 评审为准，语义必须区分“无材料”与“交线退化”）；
- `degenerate` 时返回 `diagnostics`：未闭合链数量、各链端点坐标、候选偏移平面；
- 选项 `autoOffset` 允许自动沿法向做一次 epsilon 微偏移重试，并在结果写回 `sampledOffset`。

**实现要点**

- 复用并扩展现有 `notes`/`areaExact` 语义，不另造一套并行诊断；在内核 section 结果上检查交线链闭合度、环分类失败原因与相切条件；
- 不把 `area=0、rings=0` 一律当无材料；只有内核明确无交线且几何包围盒不相交才判 `empty`；
- 027 的临界层（如 `z=-9.25`）加入回归用例，验证 `autoOffset` 能给出有效截面或明确 `degenerate` 诊断。

### 4.3 平面直纹体与 `loft` 面型明确化（N-03）

**现状**

- `cad.loft` 的 `ruled` 默认值为 `true`；两平行平面多边形截面在默认 `ruled=true` 下仍生成 B 样条侧面。

**调用方变化**

- 两平行平面多边形截面放样时，侧面为平面而不是 B 样条；
- `cad.loft`（默认 `ruled=true`，或显式传入 `{ ruled: true }`）对两平面截面返回纯平面体；若输入不适合平面直纹，则明确报“不支持纯平面直纹”，不静默生成 B 样条面；
- 结果或诊断中给出各侧面 `surfaceType` 统计，便于确认。

**实现要点**

- 识别两平行平面截面并走平面侧面构造；非平行或含样条截面继续走既有 loft；
- 增加双矩形、带孔多边形两类的体积/bbox/面型断言；
- 不新增非标准 op 名称；优先在 `cad.loft` 内部修正，必要时才提供显式 `ruled` 选项。

### 4.4 B 样条过渡面读取与容差近似（N-04）

**现状**

- 读取已具备：`cad.faceDetails().params.bspline` 提供 `degreeU/degreeV`、`knotsU/knotsV`、`multiplicitiesU/multiplicitiesV`、`poles`、`weights`、`periodicU/periodicV`；`cad.edgeDetails().curve.bspline` 提供 `degree`、`rational`、`periodic`、`knots`、`multiplicities`、`poles`、`weights`。
- core `step-tools` 的 `step_get_face` / `step_get_edge` 已携带上述 `params` / `curve`（`include_control_points` 参数当前不改变返回内容）；旧的 `analyzeStepGeometry` / `step-geom` 属 faijs-step 脚本，不再作为 core 侧扩展点。
- `cad.nurbsSurface` / `cad.nurbsCurve` 已可使用与 `faceDetails`/`edgeDetails` 同构的数据重建；旧 `cad.surface` / `cad.approximatePoints` / `cad.interpolateWithTangents` 已标记 deprecated。
- 缺口是：按参数采样工具、受 `maxDeviation` 约束的解析近似（圆弧/平面/圆柱）与误差报告；命名须避开 `cad.approximateCurve` / `cad.approximatePoints`。

**调用方变化**

- B 样条边/面的次数、节点、控制点、权重直接使用现有 `faceDetails`/`edgeDetails` 与 `step-tools` 输出；本计划只补按参数采样点；
- 提供近似工具：对选定边/面按 `maxDeviation` 拟合解析圆弧/平面/圆柱，并返回最大偏差、样本数与是否超差；
- 近似结果必须显式标注 `approximate: true` 与误差，不冒充精确原件。

**实现要点**

- 不新增读取 API，复用 `faceDetails`/`edgeDetails` 与 `step-tools`；不改变既有 line/circle 字段语义；
- 以 027 i33/i34/i35/i36 的微小过渡面为基准：i35 平均宽度近似已通过验收，作为允许近似样例；i33/i34/i36 用于判断保留 B 样条还是可解析近似；
- 若需要内核能力而 OCCT 已可提供，则由 core 实现；不静默降级采样拟合。

### 4.5 错误提示与脚本骨架生成器（N-05）

**调用方变化**

- `importStep` 传入字符串时，报错直接提示 canonical 形式 `cad.import_step({ path })`，并说明字符串与对象两种传参为何不兼容；
- 批量脚本生成器读取 STEP 取证 JSON/数据表，输出带参数常量、solid 索引表、成员函数占位与核对注释的 faijs 脚本骨架。

**实现要点**

- 修正 `api/import-step` 参数守卫错误信息与 `E_*` 详情，不改变正常调用行为；
- 生成器输出遵守 faijs DSL 与角度契约：无 `for/while`，无 `console.log`，默认弧度、按度写 `DEGREE(x)`；对象角度字段使用 `*Deg`/`*Rad` 互斥字段，旧裸名不接受、不保留兼容别名；
- 对 026 这类重复原型，生成“唯一原型函数 + 实例调用”结构；对 027 生成 `solidIndex` 清单与 `cad.compound({ members })` 骨架；
- 不引入 `cad.patternBoolean` 等非标准 API。

### 4.6 compare 残差 STEP 导出（N-06）

**现状**

- `compareStepBuffers` 的 `booleanDiff` 给出 `aMinusB`/`bMinusA` 的体积与 `nonEmpty`，以及 `diagnostics`（状态、残差面积比等），但不产出残差 solid 句柄或 STEP；
- core `step-tools` 的 `computeStepDeviation` 可按 solid 给出 `relVolumeDiff`、`bboxMaxDiff`、`comDist` 等偏差分量；`step_inspect_residual`、`step_section_diff` 只在 `tools.json` 目录中声明，`runStepTool` 尚未实现，调用会报 `unknown step tool`。

**调用方变化**

- compare 在差异超差时可选导出 `A-minus-B.step` 与 `B-minus-A.step` 残差 solid；
- 报告附带残差 bbox、体积与首个残差中心，便于直接用 `step_metrics`/`analyze_geom` 或 `step-tools`（`step_inspect_residual`，待实现）定位。

实现依赖既有 compare 配对布尔与诊断字段；本计划只定义“导出残差文件 + 027 i35/i38 回归样例”，不扩写内部实现。若要接入 `step-tools`，先实现目录中的 P1 工具，不把未实现的 `step_inspect_residual` 当作既有能力。

## §5 工作包

| 工作包 | 内容 | 优先级 | 依赖 |
| --- | --- | --- | --- |
| WP-1 `sections` 退化诊断 | 复用 `notes`/`areaExact`，补状态区分、诊断链、`autoOffset`、i32 临界层回归 | P1 | 无（按弧度契约） |
| WP-2 平面直纹放样 | 两平行平面多边形截面平面侧面（含默认 `ruled=true`）、`ruled` 面型校验、错误边界 | P1 | 无 |
| WP-3 B 样条取证与容差近似 | 复用 `faceDetails`/`edgeDetails` 与 `step-tools` 读取；补按参数采样、解析近似与误差报告、027 样件基准 | P2 | WP-2 可并行 |
| WP-4 错误提示与脚本生成器 | import 参数提示、多实体脚本骨架、重复原型函数化 | P2 | 多实体成员 API（既有实现）+ 角度契约 |
| WP-5 多实体与残差验收 | 022/026/028 逐成员验收（复用现有配对比较并扩展字段），027 89 solid 合并，残差 STEP 导出与定位 | P0/P1 | 019-020 已落地部分 + 本计划增量字段 |

## §6 执行顺序与里程碑

1. **M1**：WP-5 的多实体验收先行，覆盖 022/026/028；固定逐成员报告字段和成员索引（含现有 `solidDetails` 六字段与扩展项）。
2. **M2**：WP-1 + WP-2，解决 027 剩余件最常见的 `sections` 退化与 `loft` 面型问题；随后继续推进 027 剩余 10 个实体中由本计划覆盖的部分，薄壁折弯件按独立 sheetmetal 计划推进。
3. **M3**：WP-3，补齐 B 样条采样与容差近似；i35 等过渡面作为样件基准。
4. **M4**：WP-4，错误提示与脚本生成器，服务 029–101 批次提效。

## §7 验收矩阵

| 验证项 | 样例 | 通过标准 |
| --- | --- | --- |
| 多实体逐成员 compare | 022 / 026 / 028 / 027 | 成员数量、顺序、体积、质心、bbox 逐项对应；首个差异可定位；明确现有 `solidDetails` 与扩展字段的边界 |
| 退化截面诊断 | 027 i32 的 `z=-9.25` 等临界层 | 在现有 `notes`（`tangent` 等）与 `areaExact` 基础上，返回 `degenerate` 诊断或 `autoOffset` 后有效截面，不静默空层 |
| 平面直纹放样 | 两个平行矩形/带孔多边形截面 | 默认 `ruled=true` 下所有侧面 `plane`，体积/bbox 与解析值一致；不适用输入明确报错 |
| B 样条读取/近似 | 027 i33/i34/i35/i36 | 现有 `faceDetails`/`edgeDetails` 的度/节点/控制点/权重完整；新增采样与近似报告有最大偏差且不超 `maxDeviation` |
| 错误提示与生成器 | `importStep("x.step")`、022/026/028 骨架 | 错误文案给出对象形式；生成脚本可运行、无禁用语法且符合弧度/`*Deg`/`*Rad` 契约 |
| 残差定位 | 027 i35/i38 已知残差件 | 导出残差 STEP 后 `step_metrics` 或已实现的 step-tools 能定位到具体 bbox/特征；`step_inspect_residual` 未实现前不作验收前提 |

## §8 风险与处理

- **与既有计划并行修改冲突**：019-020 的 WP-01～WP-10 核心已落地；2026-12-19 方案仍有部分实施中。本计划多实体/残差项复用现有实现，只补验收和明确缺口，不重复改同一 API；019-020 方案文档顶部仍写“讨论稿，待评审”，状态行尚未同步，实施前以最新 main 与代码现状为准。
- **多实体字段口径误判**：现有 `solidDetails` 只有 6 个字段，不等于方案期望的完整逐成员表；实施前先固化现有字段与扩展字段清单，避免把已落地能力当成已完成验收。
- **step-tools 目录与实现差距**：`step_inspect_residual`、`step_section_diff` 仅在目录声明，尚未实现；不得按已存在工具估算工作量或验收前提。
- **B 样条近似影响比较**：近似必须输出误差并默认不冒充精确几何；027 验收以 compare 容差为准。
- **与 sheetmetal 计划共享 027 i35 样例**：i35 同时作为本计划 N-04/N-06 的过渡面与残差基准、以及 sheetmetal 计划的端到端样件；各自文档只定义本侧能力与验收，不重复实现对方特征。
- **脚本生成器生成非法 DSL**：生成器以 faijs parser/check 为第一道自检，生成后立即跑 `check()` 与最小 `execute()`。

## §9 实施记录（2026-12-21）

| 工作包 | 落地内容 | 验证 |
| --- | --- | --- |
| WP-1 | `cad.sections` 区分 `compared/empty/degenerate/error`，`degenerate` 带未闭合链端点与候选偏移面；`autoOffset: true | number` 自动 ±ε 重试并回写 `sampledOffset`；JSON 透传 `status/diagnostics/sampledOffset` | `packages/core/test/api/sections-brep.test.ts` 24 用例通过 |
| WP-2 | `cad.loft` 两平行平面多边形截面（含孔）走纯平面直纹构造，写入 `faijs:loftSurfaceTypes`；不适用输入报 `E_LOFT_PLANAR_RULED_UNSUPPORTED` | `packages/core/test/api/sweep-loft.test.ts` 30 用例通过（方→方 6 plane，带孔 10 plane） |
| WP-3 | `faceDetails/edgeDetails` 支持 UV/参数采样；新增 `cad.approximateEdge`（line/circle）与 `cad.approximateFace`（plane/cylinder），报告 `maxDeviation/tolerance/sampleCount/keepBspline/approximate:true` | `packages/core/test/api/bspline-approx.test.ts` 10 用例通过 |
| WP-4 | `import_step("x.step")` 报错给出 `cad.import_step({ path: "x.step" })` 对象形式说明；`generateFaijsSkeleton` 从 STEP 取证 JSON 生成带 `PARAMS`/`solidIndex`/重复原型函数/`cad.compound({ members })` 的可运行骨架（CLI：`scripts/gen-faijs-skeleton.ts`） | `packages/core/test/step-tools/skeleton.test.ts` 与 `import-step.test.ts` 通过；生成脚本通过 `checkStaticGate` 并由 runtime 执行 |
| WP-5 | `compareStepBuffers/solidDetails` 扩展 `status/centerOfMass/bbox/faceCount/residualA/residualB/differences` 与 `firstDifference`；`CompareOptions.residualStep` 捕获 A-B/B-A 残差 STEP，`compareStepFiles({ residualStepDir })` 写 `A-minus-B.step`/`B-minus-A.step`；报告输出逐成员表与残差 bbox/体积/中心；`import_step({ assembly: true })` 逐成员元数据补 `bbox/volume/centerOfMass/faceCount` 并返回带名/色的 compound children，`exportStep` 往返保留成员数/名称/颜色/几何 | `packages/core/test/step/step-compare-solids.test.ts` 6 用例通过；真实样件 022（7 solid）、028（17 solid）自比逐成员 `matched` 且字段齐全；026（219 solid）大型样件自比在本机运行超过 10 分钟未在本次会话内结束（逐成员布尔 cut 耗时），其字段与逻辑由合成多实体测试覆盖；`faijs-step/scripts/compare_steps.mjs` 增加 `--residual-dir` 与 `MEMBER_DIFFERENCE` 原因 |

已知边界：`step_inspect_residual` / `step_section_diff` 仍为目录占位，未作为本计划验收前提；027 整件 89 solid 未交付前，逐成员验收由 022/028 实测、合成多实体单元测试与 026 样件的 `step_overview` 基线覆盖。