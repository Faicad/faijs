# faijs 改进需求汇总、设计与实施方案

> 2026-12-19｜状态：实施中（WP-1/3/4/6/7/8/11 核心与 WP-2/WP-9 取证接线已落地；aijs-step SKILL/README 文字修改待用户审核后提交）
> 核对基线：
>
> `@faicad/faijs`
>
>
>
> **0.51.0**
>
> （
>
> `main @ 087664d7`
>
> ），
>
> `occt-wasm`
>
>  5.28.0；对照
>
> `@faicad/faijs-cadquery`
>
>  0.34.0
> 需求来源：
> `faijs-step/docs/2026-12-17-STEP逆向21-25总结与faijs改进建议.md`
> `faijs-step/docs/2026-12-17-STEP逆向26-30总结与faijs改进建议.md`
> `faijs-step/docs/2026-12-18-STEP逆向31-35总结与faijs改进建议.md`
> `faijs-cadquery/docs/plans/2026-12-19-cadquery-support-gap-analysis.md`
>
> （下称 “gap 分析”）
> 交叉参考：
>
> `faijs-step/docs/逆向工作总结与faijs改进建议.md`
>
> （01–40 总体总结，其中与 21–40 重合的建议以本三条批次文档逐条编号核对）
> 说明：bench 36–40 目前
>
> **没有独立的批次总结文档**
>
> （
>
> `faijs-step/docs/`
>
>  中只有 21–25、26–30、31–35 三份），本方案不臆造 36–40 的建议；总体总结里与 21–40 重合的条目在相关行内注明。



***

## §1 结论摘要

### 1.1 一句话结论

bench 21–40 暴露的 faijs 建议，**一半以上已在 0.51.0 落地或以其它设计更好地解决**（单位对象→弧度重构、默认角度弧度、布尔默认恢复阶梯、函数封装 CAD、退化布尔诊断 / 微扰、band 截面自检、profileFromRings、命名平面、step 文本解析 P 层迁移等）；**真正尚未补的集中在四类**：



1. **诊断可信度的 “最后一公里”**：退化布尔逐成员复核仍可能把整件体积当 `measured`，compare 仍只给 `GEOMETRY_EQUIVALENT_UNVERIFIED`，没有 `degenerate-suspect / SLIVER_SUSPECT` 分级、单方向布尔摘要与残差占比；`import_step` 还缺非流形边 / 自由边报告。

2. **gap 分析直接点名、必须在 faijs 做的三件事**：`draft` 中性面（K-12，faijs L1 适配器仍拒绝非原点 neutral）、**公共的面演化 / 派生查询 API**（History 的 5 条 blocked 卡在这里）、**装配成员与子形状元数据通道**。

3. **两个 “静默近似” 风险**：`extrude({upTo})` 对曲面目标面会按面中心法向切一个切平面而非报错（实际是平面近似，gap 分析里的 DPrism 缺位）；`exportStep` 在成员没有 BREP 句柄时会静默退回 mesh 重建。

4. **配套文档 / 技能已与 0.51 脱节**：`faijs-step/skills/step-reverse-engineering/SKILL.md` 仍写 “角度槽是度、RADIAN=180/π”，与 0.51“默认弧度、`DEGREE(x)`/`RADIAN(x)` 可调用” 的契约相反；本批次新踩的坑也未写入。

### 1.2 已实施（0.51.0 可直接依赖）



| 能力                                                                                                                                                                                                                  | 实现位置 / 提交                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 角度统一为弧度，`DEGREE(x)`/`RADIAN(x)` 可调用，`Math.tan(DEGREE(59))` 不再静默错                                                                                                                                                    | `41b3cbea`；`docs/api-contract.zh.md` §15.3                                                                      |
| 布尔默认鲁棒：`union/subtract/intersect/boolean` 共用固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-\*），成功发 `W_BOOLEAN_AUTO_RECOVERED`                                                                       | `e878c0c8`；`api/boolean.ts`、`api/boolean-op/index.ts`、`api/internal/boolean-recover.ts`                         |
| 阵列刀体差集：不新增 `patternBoolean`，用 `cad.pattern(tool, rule, { as: 'shapes' })` + `cad.boolean([base], tools, 'subtract')`                                                                                                | `e878c0c8`；`api/pattern-object.ts`、`docs/plans/2026-12-17-boolean-robust-default-and-pattern-tools-plan.md`     |
| 退化布尔诊断与微扰投票：`booleanDiff.status/method/perturbation/degenerateReason/auditChannels`，整体退化时自动轴向微扰重试（默认开）                                                                                                              | `875593b3`、`35842c7b`；`step/step-compare.ts`                                                                    |
| 布尔健康检查与多 solid 提示：`W_BOOLEAN_MULTI_SOLID` 等；`validateSolid` 输出 `is_valid`、`solid_count`、体积、逐 solid 明细、容差离群统计                                                                                                        | `875593b3`；`api/validate-solid.ts`、`api/internal/shape-health.ts`                                               |
| 本机函数封装 CAD：顶层 `function f(a){ return cad.scale(a, 2) }` 可执行（v1：函数体内不得再调用另一本机函数；箭头函数仍只作纯数据值）                                                                                                                         | `function-execute.test.ts`、`block-local-fn-await.test.ts`；`docs/language-design.zh.md`                          |
| 多刀 / 数组入口：`cad.subtract(base, t1, t2, ...)` 变参、`cad.boolean([base], toolsArray, kind)` 数组；`cad.pattern` 可产出 `Shape[]`                                                                                               | `api/boolean.ts`、`api/boolean-op/index.ts`、`api/pattern-object.ts`                                              |
| `import_step` 容差自愈与告警：\`heal:'auto'                                                                                                                                                                                 | true                                                                                                            |
| `compare_steps` 分级与超时：`--timeout`（按阶段重设）、布尔超时保留几何指标进入分类、`--expect-solids`、`--allow-unverified-boolean`、`GEOMETRY_EQUIVALENT_UNVERIFIED`                                                                             | `35842c7b`、`875593b3`；`faijs-step/scripts/compare_steps.mjs`                                                    |
| `exportStep` 默认静默 OCCT 传输横幅（`quiet` 缺省 true）                                                                                                                                                                        | `875593b3`；`api/export-step.ts`                                                                                 |
| 单位 / 告警降噪：`cad.setUnits({...})`；裸数字汇总为单条 `E_DIM_BARE_NUMBER`；`fai_run --quiet-warnings=...`、`--diagnostics=strict`                                                                                                  | `875593b3`；`lang/metadata-extractor.ts`、`faijs-step/scripts/fai_run.mjs`                                        |
| 控制流 / 拒绝报错附改写示例                                                                                                                                                                                                     | `875593b3`；`docs/plans/2026-12-16-step-reverse-engineering-p0-p1-plan.md` §3.6                                  |
| `profile` 命名平面 + `planeOffset` + `PlaneSpec{origin,normal,xAxis}`；`diagnose:true` 发 `I_SKETCH_FRAME`；`extrude` 支持 `through`（boolean/direction/margin）、`backwardLength`、`both`、`upTo`、`backwardUpTo`、`combine:'cut'` | `66e9fb67`、`875593b3`；`api/profile.ts`、`api/extrude.ts`                                                         |
| 截面→轮廓标准化：`cad.sections` 精确段（line/arc/spline）、`cad.profileFromRings(set, {exact:true})` 直接产出可喂 `loft/extrude` 的轮廓面；`cad.bandProfiles` 精确截面 + `band_checks`（`areas`、`maxRel`、`constantCrossSection`）                  | `a74b21d2`、`c3848c72`、`e500be27`、`35842c7b`；`api/sections/*`、`api/band-profiles/*`                              |
| profile 8 种具名圆弧段（`centerSweepArc`/`centerStartEndArc`/`threePointArc`/`radiusArc`/`sagittaArc`/`tangentArc`/`tangentRadiusArc` 等）+ 旧 `arc` deprecated                                                               | `19742387`；`api/profile.ts`                                                                                     |
| STEP 取证能力进 core（纯 TS P 层）：`extractStepGeometry/analyzeStepGeometry/summarizeStepGeometry/extractStepTrimmedCurves`；K 层 `locateStepTopologyDiff`（L3 边 / 顶点未配对定位）、`diffStepSections`                                  | `ace63e85`、`875593b3`；`step/*`、`packages/core/src/step/index.ts`                                                |
| 引擎三命名空间：`cad` + 静态生成 `occt`/`smlib`（含 `occt.castRays`、`occt.intersectionCells`、`occt.draftWithHistory` 等 raw 方法），`E_USE_CAD_OP` 反滥用门禁                                                                               | `85e365ae`、`3446fa84`；`api/engine-namespaces*.ts`、`docs/plans/2026-12-18-faijs-architecture-adjustment-plan.md` |

### 1.3 尚未实施 / 部分实施（本方案要解决的）



| 优先级      | 缺口                                                                                                                              | 来源                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **P0**   | `draft` 中性面：L1 适配器拒绝非原点 neutral，且仍逐面折叠调用旧单面签名，未使用 occt-wasm 5.28 的 `neutralPlane` + 数组 faces                                    | gap K-12（P0）                             |
| **P0**   | 退化布尔复核漏洞 + compare 分级：逐 member 交叉复核仍可能把整件体积当 `measured`；无 `degenerate-suspect`、无单方向摘要、无 `SLIVER_SUSPECT`、无残差 / 表面积占比            | bench 21-25 P0-1、26-30 第 3 条、31-35 P0-4  |
| **P0**   | `extrude({upTo})` 对曲面目标面无保护：`FaceHint` 对所有面型都带 `center/normal`，upTo 会按面中心处法向切一个切平面，**静默近似**且无告警                                 | gap K-01 + 本次核对新发现                       |
| **P1**   | 面演化 / 派生公共查询 API 未公开（`brep/face-evolution` 仅内部，`ExecutionResult` 无 lineage），History 5 条 blocked                                 | gap 2.2/2.3（P1）                          |
| **P1**   | 装配成员 / 子形状元数据通道未做（`import_step` 单句柄，无成员树，无 `_subshape_names` 通道）                                                                | gap 3.1（P1）                              |
| **P1**   | 体检与导出诊断不全：`validateSolid` 缺面 / 边 / 点 /shell/ 开放边 / 非流形边计数；`import_step` 缺非流形边 / 自由边报告；`exportStepInfo.warnings` 恒空，mesh 回退导出无告警 | bench 21-25 P0-2/P1-5/P1-6               |
| **P1**   | `split` 无效切分无告警（贴合表面的 arc edge 工具无效但不报错）；`splitByPlane` 具名产物文档有、`origin` 别名无                                                    | bench 21-25 P0-4                         |
| **P2**   | `cylinder`/`cone` 无 `dir` 轴向（`pnt` 有）；`sweep` 仅单截面（受 K-21 限制）                                                                   | bench 31-35 P0-3；gap K-21                |
| **P2**   | K-03 三态点分类无（仅 bool `containsPoint`）；K-02 `castRays` 仅 raw `occt.*` 可达，L1 未桥接                                                    | gap 2.7 / K-02 / K-03（按需）                |
| **P2**   | `compare_steps` 未接 core 的 L3 边级定位；`analyze_geom` 环未重排闭合；`sections` 弧段无端点 / 中点 / 扫角派生字段                                          | bench 31-35 P1-5/P2-9、21-25 P2-11        |
| 工具链 / 文档 | `faijs-step` SKILL 角度描述过期、本批次坑未写入；`fsum/outl/gen35sec/gen33` 未沉淀 `scripts/`；25 类退化件未入自动回归；35 脚本参数化未整理                           | bench 21-25 P2-10/12、31-35 P1-8/P2-10/11 |

### 1.4 明确不按原建议新增的 API 与兼容别名策略

> 本节按 [`docs/design-principles.zh.md`](../design-principles.zh.md) 修订：标准写法只有一套，语义无歧义的同义写法/输入形态作为运行时别名接受但不进 JSDoc；不因“成熟库没有这个概念”就发明新规则，也不因“名字不完全一样”就拒绝 AI 按直觉写出的语义正确代码。

| 原建议                                                     | 决定                            | 理由 / 已有替代                                                                                                                                         |
| ------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cad.patternBoolean(shape, tool, transformArray, mode)` | **不新增**（已按 2026-12-17 决策落地）   | `cad.pattern(tool, rule, {as:'shapes'})` + `cad.boolean([base], tools, 'subtract')`；鲁棒性落在布尔公共层                                                    |
| `cad.checkShape(part)`                                  | **标准名仍 `validateSolid`，加运行时别名 `cad.checkShape`** | 已有 `cad.validateSolid(part)`，本方案只给它补计数字段（面 / 边 / 点 /shell/ 自由边 / 非流形边）；`checkShape` 作为同义别名调用同一实现，JSDoc 不列 |
| `cad.measureExported()`                                 | **不新增**                       | 改为 `exportStep` 对 mesh 回退发 `W_STEP_EXPORT_FROM_MESH` + `exportStepInfo.warnings` 填实；导出后验证用 `import_step` + `compareStepBuffers` / `validateSolid` |
| `cad.extrudeLayers([...])` / `layeredExtrusion`         | **不新增**（成熟库无此语义，属 faijs 独有规则） | 用 `cad.union(p1, p2, ..., {unify:true})`（默认恢复阶梯已覆盖共面 / 面接触）；实测仍失败时给恢复阶梯补 “glue” 通用级，不加新 op                                                        |
| `revolve` 的 `startAngle/seamAngle/splitAngles`          | **不新增**                       | 绕同一轴先 `cad.rotate(profile, δ)` 即移动 seam；分扇区用 `splitByPlane`；写成配方                                                                                  |
| `cad.sections` 弧段同时输出 `{x1,y1,xm,ym,x2,y2,sweepDeg}`    | **采用（派生只读字段）**              | 由标准字段 `cx,cy,r,startDeg,endDeg,ccw` 精确计算并随弧段输出；输入不要求提供，不改变既有字段；与 `threePointArc` 直觉对齐。同时保留 `profileFromRings({exact:true})` 直通 |
| `splitByPlane` 增加 `origin` 别名                           | **采用（运行时别名）**                       | 与 CadQuery `Plane(origin, xDir, normal)` / `Workplane(..., origin=)` 对齐：所有平面输入同时接受 `{point, normal}` 与 `{origin, normal}`，二者互斥同义；标准写法仍为 `point`，别名不进 JSDoc |
| `cad.subtract(base, toolsArray)` / `...spread`          | **采用（多输入形态）**                       | 布尔操作统一支持标量、数组、一层嵌套数组、变参、`...` 展开与单元素 `[base]`；与 `cad.boolean` 数组入口同归一化层，见 §4.8 |
| `interpPlate` 等新 op                                     | **暂不设计正式接口**                  | 内核无绑定（GeomPlate / ReShape / MakeFillet2d），不做空壳 op                                                                                                 |

### 1.5 建议分期



| 阶段        | 内容                                                                                                                | 预估            |
| --------- | ----------------------------------------------------------------------------------------------------------------- | ------------- |
| **P0**    | K-12 `draft` 中性面（含 `origin/direction/neutralPlane` 别名）；布尔 /compare 诊断加固；`upTo` 曲面保护；`faijs-step` SKILL 角度描述修正（跨仓，1 小时级）；WP-11 通用归一化助手先行半天         | 2.5–3.5 人日      |
| **P1**    | evolution 公共 API（含 `history/lineage` 别名与分组视图）；assembly/subshape 元数据通道（含 XCAF 探针与 `importStep`/`as:'assembly'` 别名）；`validateSolid`/`import_step`/`exportStep` 体检告警；`split` 无效果告警；布尔多输入形态、`origin` 平面别名、`checkShape`/`isInside` 别名  | 6–8 人日         |
| **P2**    | `cylinder/cone.dir`（含 `direction/axis/direct` 别名）；`classifyPoint` 四态与 `castRays` L1（按需，含 `isInside`/`rayCast` 别名）；`sections` 弧段派生字段；core 取证能力接线（L3 边级定位进 compare、analyze\_geom 环闭合）；工具脚本沉淀与 25 号回归 | 3–5 人日         |
| **随内核排期** | K-01 DPrism 切换、K-21 多截面、K-07 cap、K-05、K-08、K-14、GeomPlate、ReShape                                                 | 等 `occt-wasm` |



***

## §2 需求来源与核对口径

### 2.1 核对了什么

逐条打开三份批次总结的 “改进建议” 小节（21–25 共 12 条、26–30 共 4 条、31–35 共 11 条）和 gap 分析里所有出现 `faijs` 的段落，然后在 faijs 0.51.0 工作副本上按源码、测试与 git 提交核实，不用记忆判定。

### 2.2 基线事实（实测）



* faijs 工作副本在 `main`，HEAD `087664d7 chore: bump version to 0.51.0`，工作区干净；`node_modules/occt-wasm` 为 **5.28.0**（d.ts 已有 `draft(..., neutralPlane?)`、`castRays`、`XCAFDocument.getSubShapes/addSubShape`）。

* `faijs-step/scripts/compare_steps.mjs` 已调用 core 的 `compareStepBuffers` / `formatCompareReport`，CLI 分类词为 `EQUIVALENT / DIFFERENT / GEOMETRY_EQUIVALENT_UNVERIFIED / ERROR / timeout`。

* `faijs-cadquery/node_modules/occt-wasm` 实际安装的是 5.6.0（其 `draft` 仍是 4 参、单 face），与 gap 分析写的 “raw 5.28 有 neutralPlane” 存在环境差异 ——**K-12 的验收必须以 faijs 的 5.28.0 为准，并推动 cq 侧升级依赖**。

* bench 36–40 无独立总结；总体总结（06–20 为主）中的 P0/P1 已在 `2026-12-16-step-reverse-engineering-p0-p1-plan.md`（状态：已落地）与 `875593b3/35842c7b` 中实施，本文只在重合处标注，不重复开单。



***

## §3 需求台账与落实情况

状态图例：✅ 已实施 ｜ 🟡 部分实施（可引用但不满足原诉求） ｜ ❌ 未实施 ｜ ➖ 不采纳（有替代 / 不符合 API 原则） ｜ 🔜 依赖内核

### 3.1 bench 21–25 总结（12 条）



| 编号     | 来源条目                           | 建议要点                                                                                                                                      | 状态 | 证据与缺口                                                                                                                                                                                                                                                                                                                                     |
| ------ | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B25-1a | P0-1 布尔退化诊断与降级加固               | cut 体积≈整件（尤其逐 member 仍如此）不得当真实 measured；标 `degenerate-suspect` 进 unavailable / 人工审计，保留每次 cut 的 solids/faces/isValid/ 体积                   | 🟡 | 已有：`booleanDiff.status='unavailable'`、`degenerateReason`、`perturbation.attempts`（含 epsilon/axis/vol/area/outcome），`equivalent` 对 unavailable 不判失败。**缺口**：`step-compare.ts` 逐成员交叉复核只要每个成员 cut `isValid` 就累加体积，没有 “逐成员仍是整件体积” 的不可能值守卫，也未有双向整卷声明时的微扰复投；CLI 不输出 `degenerate-suspect` 词                                                        |
| B25-1b | P0-1 单方向布尔诊断摘要                 | `compare_steps` 报告增加单方向 `valid/solid count/volume/bbox/是否等于 cap`                                                                          | ❌  | core 结果有 `booleanDiff` 但无 solid count /bbox/cap 比值；`classifyCompareResult` 把非零一律折叠成 `aMinusB:null`（divergent），不打印摘要                                                                                                                                                                                                                       |
| B25-2  | P0-2 退化相切导入 / 布尔处理             | `import_step` 容差 / 退化报告列出 tolerance 异常顶点、仅 1 邻面的边、相切面；布尔前可选 heal 或 `--boolean-mode=robust`                                                | 🟡 | 已有：`heal`/`maxTolerance`/`sew`/`unifySameDomain`/`fixOrientation`，`W_STEP_TOLERANCE_OUTLIER`（只报统计），布尔默认恢复阶梯（取代 robust 模式）。**缺口**：无自由边（1 邻面）/ 非流形边 / 相切面清单                                                                                                                                                                                 |
| B25-3  | P0-3 回转面 seam 与分割控制            | `revolve` 增 `startAngle/seamAngle/splitAngles/segments` 或按子午面分割面的稳定操作                                                                     | ❌  | `api/revolve.ts` 仅 `axis/axisPoint/angle`（弧度）。建议改为配方：先绕轴 `rotate` 轮廓定 seam；分扇区用 `splitByPlane`（不新增参数）                                                                                                                                                                                                                                     |
| B25-4  | P0-4 split 工具能力 + splitByPlane | 明确并支持 edge/wire/face/shell 工具；无效切分要显式告警；`splitByPlane` 支持 `origin` 别名并明确返回形态                                                              | 🟡 | `split` 接受任意 `Shape[]` 工具（`splitBrep`），gap 探针已验证圆柱面可切；返回值文档写 compound of pieces；`splitByPlane` 是具名产物 `{positive,negative}` 已写明。**缺口**：无 `W_SPLIT_NO_EFFECT` 告警；无 `origin` 别名（决定不采纳，见 §4.8）；edge/wire/shell 工具行为无测试                                                                                                                        |
| B25-5  | P1-5 布尔结果健康检查                  | 布尔后自动检查 `isValid`/solid 数 / 体积异常并出 warning；`fai_run --diagnostics=strict` 可暴露；提供 `cad.checkShape` 含面 / 边 / 点 /solid/shell/ 开放边 / 体积 /bbox | 🟡 | 已有：出口体检 + 恢复阶梯 + `details.attempts` + `W_BOOLEAN_AUTO_RECOVERED`/`W_BOOLEAN_MULTI_SOLID`，`fai_run --diagnostics=strict` 将 warn 视为失败；`cad.validateSolid` 提供 `is_valid`、`solid_count`、`volume_mm3`、`shape_type`、`tolerances`、逐 solid 体积 /bbox。**缺口**：无 face/edge/vertex/shell 计数、无开放边 / 自由边 / 非流形边计数（决定复用 `validateSolid` 不另起 `checkShape`） |
| B25-6  | P1-6 导出 / 度量一致性                | 度量与导出不一致时提示；提供 `cad.measureExported()`；`exportStep` 静默横幅                                                                                  | 🟡 | 已有：`exportStep({quiet})` 默认 true；`exportStepInfo` 有 `text/bytes/members/requestedSchema/detectedSchema/warnings`。**缺口**：无一致性提示，`exportStepInfo.warnings` 恒为 `[]`；`stepEntryOf` 无句柄时静默退回 mesh 重建。决定：不新增 `measureExported`，改为 mesh 回退告警 + 回读验收配方（§4.2）                                                                                      |
| B25-7  | P1-7 DSL 静默 / 抑制重复单位警告         | `--quiet-warnings=E_DIM_BARE_NUMBER` 或 `cad.setUnits` 后自动抑制裸数字提示                                                                          | ✅  | `cad.setUnits`（`api/set-units.ts`）；裸数字汇总为单条 `E_DIM_BARE_NUMBER`（`metadata-extractor.ts` P1-5）；`fai_run --quiet-warnings`、`--no-quiet`                                                                                                                                                                                                     |
| B25-8  | P1-8 控制流错误附示例                  | 拒绝 `for`/ 复杂函数时报错给 `map`/ 展开等可复制示例                                                                                                        | ✅  | `2026-12-16-step-reverse-engineering-p0-p1-plan.md` §3.6；0.51 另支持顶层 `function` 声明封装 CAD                                                                                                                                                                                                                                                   |
| B25-9  | P1-9 profile/extrude 定向可读性     | 诊断输出局部→世界映射与挤出方向；支持 `origin/offset/signedLength/through` 等写法                                                                              | ✅  | `profile({plane:'YZ', planeOffset, diagnose:true})` 发 `I_SKETCH_FRAME`/`I_PROFILE_PLANE_NORMAL`；`extrude` 有 `mode`、`backwardLength`、`both`、`through`、`upTo`；`cad.translate` 回移需求已消除                                                                                                                                                       |
| B25-10 | P2-10 把 25 类退化相切件纳入回归          | `.fai.js` 与关键指标作为回归样例，覆盖 “几何等价但布尔退化”                                                                                                      | 🟡 | bench 目录保留 25 号脚本与 `compare_report.json`（夹具在），core 有 `degenerate-detect-port.test.ts` 等单测；**但 25 号几何未进 faijs 自动回归**                                                                                                                                                                                                                       |
| B25-11 | P2-11 B-Rep 面 / 边对照工具          | `stepgeom.py`/ 辅助脚本按面类型匹配出边环差异摘要                                                                                                          | 🟡 | core 有 `locateStepTopologyDiff`（`step/topology-diff.ts`，按几何容差配对边 / 顶点并分类 collinear/tangent/isolated，`@faicad/faijs/step` 导出）与 `diffStepSections`；**但&#x20;**`compare_steps.mjs`**&#x20;未调用 L3 定位**，Python oracle 未加面环匹配摘要                                                                                                                 |
| B25-12 | P2-12 逆向 Skill 补经验             | 记退化相切、回转 seam、split 工具尺寸影响顶点、必须同时看 metrics 与拓扑                                                                                            | ❌  | `faijs-step/skills/step-reverse-engineering/SKILL.md` 未写入；且仍写 “角度槽是度；RADIAN=180/π”（与 0.51 契约冲突）                                                                                                                                                                                                                                           |

### 3.2 bench 26–30 总结（4 条）



| 编号    | 建议要点                                                                                | 状态      | 证据与缺口                                                                                                                                        |
| ----- | ----------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| B30-1 | `cad.union` 对共面、仅面接触、微小重叠 band 默认 robust fuse                                       | ✅       | `e878c0c8`；`runGuardedBoolean` 覆盖 `union/subtract/intersect/boolean` 全操作，阶梯 explode-solids → unify-inputs → grouped-boolean → fuzzy-\*       |
| B30-2 | 新增 `cad.patternBoolean(shape, tool, transformArray, mode)` 一次做阵列刀体鲁棒差集              | ➖ ✅     | 按 2026-12-17 评审决定**不新增**；`cad.pattern(tool, rule, {as:'shapes'})` + `cad.boolean([base], tools, 'subtract')` 已落地（同一规则词汇、同一 `BooleanOptions`） |
| B30-3 | `compare_steps` 在几何全同但布尔发散时给 `GEOMETRY_EQUIVALENT_UNVERIFIED` 之外的 “疑似同几何但内核布尔退化” 分级 | ❌       | `classifyCompareResult` 只有 `divergent/timeout/unavailable` 三类，最终都归 `GEOMETRY_EQUIVALENT_UNVERIFIED`，无 `degenerate-suspect/sliver-suspect` 词  |
| B30-4 | `section_profiles.py` 输出中截面与 kernel 实测面积偏差字段，避免误把非恒定 band 当棱柱                       | ✅（载体变更） | 能力已进 core `cad.bandProfiles`：`band_checks[]` 含 `areas[]`、`areaExact[]`、`maxRel`、\`constantCrossSection:true                                  |

### 3.3 bench 31–35 总结（11 条）



| 编号     | 来源条目                                               | 建议要点                                                                                                                 | 状态        | 证据与缺口                                                                                                                                                                                                                                                                                               |
| ------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B35-1  | P0-1 单位对象与 `Math.*` 静默混用                           | `ValueWithUnits` 传 `Math.*` 自动换算或报 `E_UNIT_MISMATCH`；提供 `sinDeg/tanDeg`                                              | ✅（设计重构）   | `41b3cbea`：**取消单位对象**，基准改弧度，`DEGREE(x)` 返回 `x·π/180` 的普通数字、`RADIAN(x)` 返回 `x`，`Math.tan(DEGREE(59))`/`Math.tan(59*DEGREE)` 均正确；`toDegrees/toRadians` 显式换算；旧 `setUnits({angle:'degree'})` 兼容。无需 `tanDeg` 辅助                                                                                          |
| B35-2a | P0-2 支持函数封装 CAD 操作                                 | `function makeHole(r,x,y,z){ return cad.rotate(cad.cone(...)) }` 可用，否则给明确拒绝码而非 `__ns` 语法错误                           | ✅（形态限定）   | 顶层 `function` 声明可含 `cad.*` 执行（`function-execute.test.ts`、`block-local-fn-await.test.ts`）；**限制**：v1 函数体内不能再调用另一本机函数；箭头函数仍仅纯数据值（`arrow-args.test.ts`）。箭头写 CAD 仍报错 —— 文档需写清用 `function` 声明                                                                                                             |
| B35-2b | P0-2 数组入参 / 静态数组展开                                 | `cut/union` 支持数组入参 `cad.cut(part, tools)` 或对静态字面量数组 `...spread`，取消每刀独立命名                                             | 🟡        | 已支持：`cad.boolean([base], toolsArray, kind)`（`Shape[]` schema 实打实收数组，`cad.pattern` 产物可直传）；`cut/subtract/union` 变参多刀已可用。**缺口**：`...spread` 仅能静态折叠字面量数组（`metadata-extractor.ts` 的 `tryFoldConstExpr`），运行时 `Shape[]` 变量不能展开；`cut(part, arr)` 不接收数组。替代入口已覆盖需求，是否给 `subtract(base, tools[])` 增重载见 §4.8 决策 |
| B35-3a | P0-3 定向基元 cylinder/cone `axis` 或 `from/to`         | 增加 `{axis:[1,0,0], pnt:[x,y,z]}` 或起止点直写                                                                              | ❌         | `api/primitives.ts` 中 cylinder/cone 只有 `pnt`（底面轴心、默认 +Z），无方向或起止点参数                                                                                                                                                                                                                                  |
| B35-3b | P0-3 `extrude`/ 布尔刀体 `through`/`upTo`              | 自动伸出目标 1–2mm 避免漏夹层                                                                                                   | ✅         | \`ExtrudeOptions.through: boolean                                                                                                                                                                                                                                                                   |
| B35-4  | P0-4 compare 鲁棒性与超时可控                              | `--timeout`、`--boolean-tol`（或相对容差）、`SLIVER_SUSPECT` 分级（残差 < 表面积 ×1e-4）；报告附残差体积、表面积占比与建议动作                            | 🟡        | 已有：`--timeout`（阶段级重设、布尔超时保留几何指标进入分类）、`--allow-unverified-boolean`；core 有 `booleanVolumeTolerance`、微扰时 `surfaceArea/sliverBoundMm3`（仅 adopted 时带出）。**缺口**：CLI 无 `--boolean-tol` 透传；无 `SLIVER_SUSPECT` 分级；divergent 不输出残差表面积占比与建议动作                                                                   |
| B35-5a | P1-5 `cad.sections` 圆弧段直接给端点 / 中点 / 扫角             | 输出 `{x1,y1,xm,ym,x2,y2,sweepDeg}` 与 `threePointArc` 对齐                                                               | ❌         | `SectionArcSegment` 为 `{type:'arc', cx, cy, r, startDeg, endDeg, ccw}` + `angleUnit:'deg'`；无派生端点 / 中点字段（`profileFromRings({exact:true})` 是替代直通路径）                                                                                                                                                   |
| B35-5b | P1-5 `analyze_geom.mjs` 的 `faces[].loops` 已按顺序闭合的链 | 环内边按几何顺序串联闭合                                                                                                         | ❌         | `step/analyze-geometry.ts` 依 `loops` 的 oriented edge 文件顺序输出（带 `oriented:'T'/'F'` 与 `computedStart/End`），不重排不合并成闭合顶点链                                                                                                                                                                                |
| B35-5c | P1-5 `geom.json` 内核精确 bbox 与文本点近似 bbox 分开命名        | 两字段分开，例如 `bboxExact`/`bboxTextApprox`                                                                                | 🟡        | `summarizeStepGeometry` 已有 `bboxTextPoints` + 固定 `bboxNote`（“approximate … use kernel bbox for exact bounds”），`step_geom.mjs` 输出为 `bbox_textpoints_approx`；`analyzeStepGeometry`**&#x20;的&#x20;**`geom.json`**&#x20;仍只有名为&#x20;**`bbox`**&#x20;的文本点近似值**，未同时带内核精确 bbox                              |
| B35-6  | P1-6 `profile` 定向与截面导入便利化                          | 支持 `{plane:'YZ', origin:[x,0,0]}` 简写、显示局部→世界映射；`profileFromSection(section, level)` 或脚本工具把截面段转 `.fai.js`             | ✅（载体不同）   | `profile({plane:'YZ', planeOffset: x})`、`PlaneSpec{origin,normal,xAxis}`、`diagnose:true` 发 `I_SKETCH_FRAME` 已实现；`cad.profileFromRings(set,{levels,exact:true})` 已把截面直接转轮廓面（比 “转代码” 更通用）。**代码生成器**未做，属 faijs-step 工具脚本层面                                                                             |
| B35-7  | P1-7 多层等截面棱柱正式支持                                   | `cad.extrudeLayers([...])` / `layeredExtrusion` 一次生成并自动合并且不产生多余共面；或文档写清推荐流程                                          | ➖（不新增 op） | 用 `cad.union(prism1, prism2, ..., {unify:true})` + 默认恢复阶梯；文档 / 技能写 “先 `bandProfiles.band_checks.constantCrossSection` 核对面环层区间” 的流程。若实测层间共面 union 仍失败，先给恢复阶梯加通用 glue 级（不新 op）                                                                                                                        |
| B35-8  | P1-8 沉淀可复用脚本                                       | `fsum.mjs`（面概览）、`outl.mjs`（面环重排 / 弧向）、`gen35sec.mjs`（截面→profile）、`gen33.mjs`（弧中点）整理进 `faijs-step/scripts/` 并写 README | ❌         | `faijs-step/scripts/` 无这四个文件（本批次产物仍在 agent 工作区）；注意其中 “面概览” 能力 core 已有 `formatAnalyzeGeometryReport`/`describeStepForAi`，应优先薄包装而不是重写                                                                                                                                                                 |
| B35-9  | P2-9 边级拓扑差异诊断                                      | compare 报告附边级 / 面级匹配摘要（多出 / 缺少的边类型、所在面）                                                                              | 🟡        | core 有 L3 `locateStepTopologyDiff`（返回未配对边 / 顶点及 collinear/tangent/isolated、coplanar-tangent-point 分类 + `formatTopologyDiffReport`）；**缺口**：未接入 `compare_steps.mjs` 报告；只到边 / 顶点，无 “所在面 / 面级摘要”                                                                                                        |
| B35-10 | P2-10 Skill 补本批次坑                                  | 写 `Math.tan(DEGREE(59))` 用法、优弧 `ccw` 求中点、弧中点精度 ≥10–12 位、盲孔回退、分层棱柱核对、geom.json bbox 近似等                               | ❌         | SKILL 现文与 0.51 角度契约相左（见 B25-12）；上述坑未入                                                                                                                                                                                                                                                               |
| B35-11 | P2-11 35 参数化二次整理                                   | 提炼层厚、圆弧半径、30° 端面角、对称关系为命名常量与特征注释                                                                                     | 不属于 faijs | bench 脚本侧工作，列入 faijs-step 遗留清单即可                                                                                                                                                                                                                                                                    |

### 3.4 gap 分析（cadquery-support-gap-analysis）落在 faijs 侧的需求



| 编号   | gap 条目                                                                                                        | faijs 侧现状                                                                                                                                                                                                 | 归类                   | faijs 待办                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G-01 | K-12 draft 中性面（§2.7、P0-1）                                                                                     | `api/draft.ts` 接受 `neutral:{point,normal?}` 但非原点 `point` 由 L1 拒绝、`normal` 抛 `E_DRAFT_NEUTRAL_NORMAL_UNUSED`；`occt-primitives.draft` 逐面折叠旧单面签名，未传 neutralPlane                                             | **直接需求（P0）**         | 改 L1 契约为 `BrepNeutralPlane{origin,normal}`；occt 适配器单次传 faces 数组 + `neutralPlane`；`normal` 缺省 = `pull`；删拒绝错误码；补 3 档体积断言                                                                                                                                                                |
| G-02 | `op:history-subshape`（3 条）+ `history:images`（2 条）（§2.2/2.3，P1-4）                                              | `brep/face-evolution.ts` 有 `decodeHashEvolution/booleanWithRoleTable/*WithHistory` 等，但仅内部；`cad` 无查询 API，`ExecutionResult` 无 lineage；`@faicad/faijs` 根 /`cad` 未导出                                          | **直接需求（P1）**         | 新增 `cad.evolution(shape)` 公共查询与 `ExecutionResult.evolution`（见 §4.4）；cq 做 History 包装                                                                                                                                                                                                   |
| G-03 | `op:assembly-subshape-import` faijs 半边（§3.1，P1-7）                                                             | `import_step` 单句柄 + P21 文本捞伙伴级 description/UDA；无成员树；`ShapeMeta` 无子形状名字 / 颜色字段                                                                                                                             | **直接需求（P1）**         | 成员级：`import_step({assembly:true})` 经 XCAF（`importXCAFFromSTEP`/`getRoots/getChildren/getReferredLabel/getLabelInfo/getLocation`）返回带 name/color/placement 的成员结构；子形状级：`ShapeMeta.subshape` 通道 + XCAF `getSubShapes/addSubShape`（**5.28 d.ts 已有**，与 gap 分析 “内核还没有” 矛盾，需先 1 个探针确认，见 §6.5） |
| G-04 | K-03 点 - 体分类（§2.7）                                                                                            | `cad.containsPoint(shape, point, tol?)` 已有（bool，边界按 true）；无 IN/OUT/ON 三态；L1 契约注释列 containsPoint/distanceBetween 为 “13 个原生方法不在 L1 契约”                                                                      | 按需通用能力               | cq 可**立即**把 `isInside` 切到 `containsPoint`；三态若成为真实需求，再设计 `cad.classifyPoint`（P2，见 §4.6），不在 P0/P1                                                                                                                                                                                       |
| G-05 | K-02 `castRays`（附录 A）                                                                                         | raw `castRays` 已通过 0.51 静态生成的 `occt.castRays` 可达（`engine-namespaces.generated.ts`）；L1 未桥接，无 `cad.*` 通用入口；无 blocked 消费者                                                                                    | 按需 / 文档              | 文档注明 `occt.castRays` 可用及其语义（direction 长度 = 射线长度，仅首命中，face = 面索引）；有通用消费者再桥接 L1 + `cad.rayCast`（P2 可选）                                                                                                                                                                                  |
| G-06 | K-01 `BRepFeat_MakeDPrism` / `extrude({upTo})`（§2.6，C 类）                                                      | faijs `extrude({upTo})` 是 “面中心投影 + 半空间裁剪” 的平面近似；`resolveUpToPlane` 对 `face/selector` 直接取 `FaceHint.center+normal`，而 `captureFaceHint` 对任意面型都在 (u,v) 中点算过一个 `normal` → **曲面目标面会被静默按切平面裁剪**，既不是 DPrism 也不告警 | 内核 + **faijs 立即补护栏** | P0：`upTo` 目标面 `hint.surfaceType !== 'plane'` 时抛 `E_UP_TO_NONPLANAR_TARGET`（或至少 `W_UP_TO_PLANE_APPROX`，建议抛错，符合 “拒绝而非静默近似”）；内核补 DPrism 后再切精确语义                                                                                                                                          |
| G-07 | K-21 多截面扫掠 `MakePipeShell::Add`（gap P2-8）                                                                     | `cad.sweep(profile, spine, options)` 单截面；`loft` 多截面可用但语义不同                                                                                                                                                | 🔜 内核依赖              | faijs 不做假接口；内核支持后规划 `sections` 多截面入口与 frame-aware 放置（见 §4.7）                                                                                                                                                                                                                          |
| G-08 | K-05 MakeFillet2d、K-07 thicken cap、K-08 offset2D 多区域、K-14 splineFace 近似、GeomPlate 插值曲面、ReShape remove（gap P2） | 均无对应新 op（`sketch.fillet` 近似、`thicken` 无 cap、`offset2d` 单轮廓、无 interpPlate/remove；`defeature`≠remove）                                                                                                       | 🔜 内核依赖              | 不抢跑；在 §4.7 记下内核补齐后 faijs 接口形态与必须保持的语义差异                                                                                                                                                                                                                                               |
| G-09 | K-06 `intersectionCells` keep-cells                                                                           | `occt.intersectionCells` 已在 `occt` 命名空间（returns shape）暴露；`commonCells` 等通用 cell 选择已有                                                                                                                      | ➖ 无需 faijs 改动        | cq 侧直接 `occt.intersectionCells` 做探针；若确需语义化入口再议                                                                                                                                                                                                                                        |
| G-10 | `op:faceOn`、`op:prism-from-face`、`op:splitByFace`、`op:extrude-until-face`（A 类）                                | 通用原语已齐：`sketchOnSurface/sketchOnFace/faceOnSurface/punchHole/profile`、`loft/loftAdvanced/extrude.upTo/combine/booleanOp/split`；`split(shape, tools)` 收任意 Shape 工具                                         | ➖ 已具备                | faijs 侧只补**验收测试**：`split` 用参数曲面（不仅圆柱面）复跑 gap r2 探针；`upTo` 曲面保护后与 cq 对齐错误文案；其余由 cq 组合                                                                                                                                                                                                  |
| G-11 | A 类落层原则与 “字符串选择器在 faijs、对象选择器类在本仓” 的不一致（§2.0）                                                                 | `api/cadquery-selectors`、`api/chamfer-math`、`assembly solve-tree` 在 faijs                                                                                                                                 | 文档 / 边界              | 不动代码；在 faijs `api/cadquery-selectors` 模块头与文档索引补 “本仓仅消费、对象选择器类归 faijs-cadquery” 的边界说明，避免后续继续漂移                                                                                                                                                                                         |

### 3.5 状态汇总



| 来源              | ✅ 已实施 | 🟡 部分 | ❌ 未实施 | ➖ 不采纳 / 替代 | 非 faijs                                                             |
| --------------- | ----- | ----- | ----- | ---------- | ------------------------------------------------------------------- |
| bench 21–25（12） | 3     | 6     | 3     | 0          | 0                                                                   |
| bench 26–30（4）  | 2     | 0     | 1     | 1          | 0                                                                   |
| bench 31–35（11） | 3     | 4     | 3     | 1          | 1（35 参数化）                                                           |
| gap 分析（11 组）    | —     | —     | —     | —          | 其中直接需求 3 组（G-01/02/03）、护栏 1 组（G-06）、按需 2 组、内核依赖 2 组、无需改动 2 组、文档 1 组 |

> 注：31–35 里 B35-1、B35-2a、B35-3b、B35-6 记为 ✅ 的条目均为 “需求已满足，但实现形态与原建议不同”，上文逐条写明替代形态。



***

## §4 变更设计（调用方视角）

本章只描述**使用者 / 调用方会看到什么变化、边界是什么**；实现落在 §6。

### 4.1 `cad.draft`：中性面支持任意位置与法向（P0，gap K-12）

**现在（0.51）**



```
// 非原点 neutral 会被 L1 拒绝；写 normal 直接抛 E_DRAFT_NEUTRAL_NORMAL_UNUSED
cad.draft(part0, { faces: '|Z', angleRad: DEGREE(3), neutral: { point: [0, 0, -5] } })
// -> Error: occt draft: neutral plane is not supported ... only the origin neutral is representable
```

**变更后**



```
// 只有 point：中性平面过 point、法向缺省取 pull 方向（即垂直于拔模方向）
const d1 = cad.draft(part0, {
  faces: '|Z',
  angleRad: DEGREE(3),
  pull: [0, 0, 1],
  neutral: { point: [0, 0, 100] },
})

// 显式 normal：中性平面 = 过 point 且法向为 normal 的平面
const d2 = cad.draft(part0, {
  faces: ['|Z', '|X'],              // 多面一次拔模；不再逐面折叠
  angleRad: DEGREE(3),
  neutral: { point: [0, 0, 0], normal: [0, 0, 1] },
})
```

调用方可见约定：



1. `neutral.normal` 缺省值 = 归一化后的 `pull`（`pull` 缺省 `[0,0,1]`，与旧行为 “过原点的 XY 平面” 在缺省时数值一致；非原点 + 无 normal 时得到 “过该点且垂直于 pull 的平面”，符合拔模中性面直觉）。

2. 删除 `E_DRAFT_NEUTRAL_NORMAL_UNUSED`；`neutral` 省略仍等价于过原点的 XY 平面（与 occt-wasm raw 默认一致）。

3. **多面拔模一次调用内核**：occt-wasm 5.28 的 raw `draft(shape, faces | faces[], angleRad | angleRad[], direction, neutralPlane?)` 文档明确 “早先结果的面会被拒绝：必须一次调用一起拔模”。旧适配器逐面折叠在新内核上本就会出错，本次一并修正；每面独立角度（`angleRad: number[]`）作为同构能力顺带支持（若脚本面只传单值则所有面同角）。

4. 仅 occt 引擎（`engines:['occt']` 不变）；brepkit 保持 deprecated 不修。
5. **兼容别名（按设计原则）**：`neutral` 内 `point` 为标准写法，运行时同时接受 `origin`；`normal` 为标准写法，运行时同时接受 `direction`；顶层 `neutral` 运行时同时接受 `neutralPlane` 作为别名。标准/别名混用且指向同一概念时正常归一化；同时给出两个冲突值（如不同的 `point` 与 `origin`）时报 `E_OPTION_CONFLICT` 并给出标准写法示例。别名不写入 JSDoc。

验收：盒体 z∈\[0,10]，`pull=[0,0,1]`、单侧面，`neutral z=-0.5 / 0 / +0.5` 的体积依次约 0.9563 / 1.0 / 1.0437（gap 分析实测）；非轴向 `neutral.normal` 探针体积与解析值一致；`origin`/`direction`/`neutralPlane` 别名各有一条等价测试。

### 4.2 验收与诊断可信度：布尔、compare、体检、导出（P0/P1）

#### 4.2.1 退化布尔判定加固（core `step-compare.ts`）

**问题回顾（25 号件）**：整体 cut 返回整件体积 → 触发逐成员复核 → 逐成员 cut 也返回整件体积、`isValid` 为 true → 被当 `measured` 的大残差 → 判 divergent → `GEOMETRY_EQUIVALENT_UNVERIFIED`。

**变更（不改判定结论口径，只把证据做真、标签做细）**：



1. **逐成员复核加 “不可能值” 守卫**：每个成员 cut 结果须 `isValid`、体积有限且 `0 ≤ v ≤ 该成员自身体积 + booleanVolumeTolerance`；任一不满足即该方向证据不可信，进入微扰 / 不可用通道。

2. **双向整卷声明触发微扰复投**：当 A−B ≥ cap−tol 且 B−A ≥ cap−tol（两个方向都声称 “整件差值”，等价于互相宣称不相交）时，视为退化嫌疑，调用现有轴向微扰投票（`booleanPerturbation`）：微扰后得到等价则采纳 `method:'perturbed'`；微扰不一致 / 仍不可用则 `status:'unavailable'`、`degenerateReason:'degenerate-tangent'`、`auditChannels` 加 `degenerate-suspect`。`equivalent` 对 unavailable 的处理保持现状（由体积 / 质心 /bbox 门定级，不伪通过）。

3. **保留每次 cut 证据**：`booleanDiff.diagnostics` 新增：



```
{
  "aMinusB": { "status": "measured|unavailable|suspect", "volume": 123.4, "capRatio": 0.0,
               "surfaceArea": 456.7, "residualOverArea": 0.0003, "solids": 1, "isValid": true, "attempts": 1 },
  "bMinusA": { "...": "同上" },
  "grade": "OK | DIVERGENT | SLIVER_SUSPECT | DEGENERATE_SUSPECT | UNAVAILABLE | TIMEOUT"
}
```

`SLIVER_SUSPECT` 判据：几何侧（体积 / 质心 /bbox/ 拓扑）全部通过，布尔残差非零但 `残差体积 ≤ 受检表面积 × sliverFactor`（默认 `1e-4`，可配置 `booleanSliverFactor`），即 “小于几何舍入尺度的残差”。`residualOverArea` = 残差体积 ÷ 表面积，供报告直接展示。

**判定口径保持不变**（避免悄悄放宽验收）：`SLIVER_SUSPECT/DEGENERATE_SUSPECT` 仍归 `GEOMETRY_EQUIVALENT_UNVERIFIED`（退出码 2，除非 `--allow-unverified-boolean`），只是报告、`recommendation`、`reasons` 里给出分级词与建议动作（例如 “残差为表面积的 3e-5，疑似内核布尔退化；可用 `--allow-unverified-boolean` 知情放行”）。

#### 4.2.2 `compare_steps.mjs` 报告增强（faijs-step，消费 core 新字段）



* 报告新增顶层 `boolean` 段（上文结构）+ `booleanDiag` 文本行：每个方向打印 `status/valid/solids/volume/capRatio/residualOverArea`。

* 新增参数：`--boolean-tol <mm3>`（透传 `booleanVolumeTolerance`）、`--boolean-surface-factor <f>`（sliver 判据系数）、`--topology-diff`（可选调用 core `locateStepTopologyDiff` 输出未配对边 / 顶点摘要）。

* `reasons` / `recommendation` 词表新增 `BOOLEAN_SLIVER_SUSPECT`、`BOOLEAN_DEGENERATE_SUSPECT`；`status` 词表不变。

#### 4.2.3 体检报告：`validateSolid` 扩展取代 `cad.checkShape`

`cad.validateSolid(part)` 追加（向后兼容，只增字段）：



| 字段                                                           | 含义                         |
| ------------------------------------------------------------ | -------------------------- |
| `face_count` / `edge_count` / `vertex_count` / `shell_count` | 拓扑计数                       |
| `open_edges` / `free_edges`                                  | 仅邻 1 个面的边（开放边 / 自由边）       |
| `non_manifold_edges`                                         | 邻接面数 > 2 的边                |
| `solids[]`（已有）                                               | 逐 solid 体积、bbox、`is_valid` |
| `tolerances`（已有）                                             | 最大 / 离群顶点与边容差              |

同时 `cad.import_step({ path, diagnose: true })` 在 `W_STEP_TOLERANCE_OUTLIER` 之外，若 `open_edges/free_edges/non_manifold_edges > 0` 发 `W_STEP_OPEN_EDGES` / `W_STEP_NONMANIFOLD_EDGES`（info/warn 级，不阻断），并把摘要写进 `shape.meta.metadata['faijs:stepHealth']`（JSON 字符串，沿用 `faijs:stepHeal` 先例）。相切面检测成本高且需要相切判据，列为可选后续（不在 P1 承诺）。

#### 4.2.4 导出诊断：不新增 `measureExported`



* `stepEntryOf` 在某成员无 BREP 句柄、退回 `mesh` 重建时，记录 `{member, source:'mesh'}`；

* `cad.exportStep` / `exportStepInfo` 发 `W_STEP_EXPORT_FROM_MESH`（runtime notice），`exportStepInfo.warnings` 从恒 `[]` 变为 `string[]`（填该告警文本）；

* 文档给出 “导出后验证” 配方：`cad.validateSolid(part)` → `exportStep` →（宿主落盘）`import_step` → `compareStepBuffers`/`cad.compareSections` 或量测体积 / 质心 /bbox。不新造 `measureExported` op。

#### 4.2.5 import 退化告警的布尔前处理

默认恢复阶梯已自动处理共面 / 相切退化，不再新增 `--boolean-mode=robust`。文档明确：若 `W_STEP_TOLERANCE_OUTLIER`/`W_STEP_NONMANIFOLD_EDGES` 出现，可在 `import_step` 加 `{heal:'auto', diagnose:true}` 再进布尔；heal 只对齐容差 / 缝合不移动点。

### 4.3 建模 API 的护栏与配方

#### 4.3.1 `extrude({upTo})` 曲面目标保护（P0）

**现状问题**：`resolveUpToPlane` 对 `face`/`selector` 目标直接取 `FaceHint.center + normal`；`captureFaceHint`（`topology/naming/geom-hint.ts`）对任意面型都在参数域 `(u,v)` 中点调用 `surfaceNormal`，所以圆柱 / 圆锥 / 球 / 环面 / B 样条面也会给出一个 “中心处法向”。当前 `extrude({upTo: ref})` 会以该点的切平面裁剪，**既不精确也不报错**。

**变更**：



* `resolveUpToPlane` 在 `target.kind==='face'|'selector'` 时检查 `hint.surfaceType`：非 `'plane'`（或缺失且无法确认平面）时抛 `E_UP_TO_NONPLANAR_TARGET`，提示 “upTo 当前仅支持平面目标；曲面到面需要 DPrism（内核 K-01），可改用 `length`/`through`/`upTo:{plane}`”。

* `target.kind==='extent'`（`'last'/'first'`）取包围盒端面，仍按平面处理；`extent:'next'` 已有 “仅面中心投影” 的文档边界，保留但补一条 `W_UP_TO_APPROX` notice（可选，若不想噪声可在 P2 再定）。

* 内核补 `BRepFeat_MakeDPrism` 后：`extrude({upTo})` 默认切到 DPrism（含 taper / 曲面限制面），现有平面裁剪路径保留给 `upTo:{plane}`。

#### 4.3.2 `split` 无效切分告警

`cad.split(shape, tools)` 在 `kernel.split` 返回后比较结果与输入的 solid 数与面 hash 集合：若数量不变且面 hash 集合相同（无任何面被切开 / 新增），发 `W_SPLIT_NO_EFFECT`（op:`split`，details 带 tools 的 shapeType 列表与建议：“工具未与目标相交或只是贴合表面；edge/wire 工具不会切开实体，请改用面 / 壳 / 实体工具”）。返回值不变（仍是 compound of pieces，无论是否切开）。工具类型支持矩阵写入文档：face/shell/solid 可切；edge/wire 仅对可切对象有意义（切割曲线 / 线框）或告警。

#### 4.3.3 `splitByPlane`

返回形态已在文档与实现写明为具名产物 `{positive, negative}`（法向正侧 = positive），保持不变。按设计原则与 CadQuery `Plane(origin, xDir, normal)` 的习惯对齐：平面对象同时接受 `{point:[x,y,z], normal}` 与 `{origin:[x,y,z], normal}`，两者互斥同义，冲突时抛 `E_OPTION_CONFLICT` 并提示标准写法 `point`；`origin` 是运行时别名，不进 JSDoc。`draft.neutral`、`splitByPlane` 等所有平面入参共用同一个归一化助手。

#### 4.3.4 `revolve` seam 与分层棱柱：配方而非新 op



* **seam**：`revolve` 的起始母线固定（θ 从 +Y 向 +Z 量、θ=90° 起），绕同一轴先 `cad.rotate(profile, axis, δ)` 即把 seam 转到 δ；需要子午分割时用 `cad.splitByPlane(rev, {point:轴上一点, normal:垂直该子午面})` 拆半 / 扇区。写入 faijs-step SKILL 与文档示例。

* **多层等截面棱柱**：标准流程 `cad.bandProfiles`（或 `step_geom`/`analyze_geom`）核对 `band_checks.constantCrossSection === true` → 每层 `cad.extrude(profile,{length})` → `cad.union(p0, p1, ..., {unify:true})`（恢复阶梯兜底）。不新增 `extrudeLayers`。若实测某件层间共面 union 仍需人工 fuzzy，则在恢复阶梯 `fuzzy-*` 前插入通用 `glue` 级（对所有布尔生效，不绑阵列 / 层叠），并给该件夹具。

#### 4.3.5 `cylinder`/`cone` 定向参数（P2）

按 CadQuery `Solid.makeCylinder(radius, height, pnt, dir, angleDegrees)` / `Solid.makeCone(..., pnt, dir, angleDegrees)` 的既成语义，为 `cylinder`/`cone` 增加可选 `dir?: [x,y,z]`（轴向，缺省 `[0,0,1]`），`pnt` 仍是底面圆心 / 轴心（现有语义）。按设计原则接受运行时别名：`direction`、`axis`、`direct`（CadQuery Workplane.cylinder 用 `direct`）都归一化到 `dir`；同一对象里给多个且推导值不同时抛 `E_OPTION_CONFLICT`。不引入 `from/to`（成熟库无此参数；需要起止点用 `pnt` + `dir` 自己算）。`extrude` 的 `through` 仍是贯穿 / 自动伸出目标的唯一位置，不扩散到 `subtract`。

#### 4.3.6 `sections` / `profile` 的便利性决定

* `cad.sections` 的弧段标准字段保持 `{type:'arc', cx, cy, r, startDeg, endDeg, ccw}`，**同时附带派生只读字段** `x1,y1,x2,y2,xm,ym,sweepDeg`（起点、终点、弧中点、扫角），由标准字段精确计算；输入不要求提供这些派生字段。这样 AI 按 `threePointArc(x1,y1,xm,ym,x2,y2)` 直觉读取弧段可直接使用，同时不改变既有字段与 `angleUnit:'deg'` 契约；手工写 profile 仍用 `centerAngleArc`（弧度）或 `centerSweepArc`，自动化直通一律 `cad.profileFromRings(set,{exact:true})`。
* `analyze_geom` 环闭合重排、`geom.json` 同时带 `bboxTextApprox` 与 `bboxExact`：列入 P2 工具链 / 核心增强（需要 K 层时由 `.mjs` 包装合并内核 bbox，P 层 `analyzeStepGeometry` 保持无内核，新增字段名 `bboxTextApprox` 并保留旧 `bbox` 兼容别名或 deprecate）。

### 4.4 面演化 / 派生公共查询 API（P1，gap G-02）

这是 gap 分析里唯一需要 faijs 先 “开门” 才能解锁 cq 5 条 blocked（`history_subshape` 3 + `history:images` 2）的能力。

#### 4.4.1 调用方形态

新增普通函数 `cad.evolution(shape)`（按 design-principles：成熟库先例是 CadQuery `History`，OCCT 称 evolution；因此运行时同时接受 `cad.history(shape)`、`cad.lineage(shape)` 作为别名，标准名仍为 `cad.evolution`，别名不进 JSDoc），返回**纯数据、JSON 可序列化**的 `ShapeEvolution`：

```
interface ShapeEvolution {
  /** 生成这个形状的语句 op 名（'subtract' / 'fillet' / 'extrude' …）；无记录为 null */
  op: string | null
  /** 覆盖度：exact=内核 *WithHistory 逐面映射；roles=仅角色表可判；none=无记录 */
  coverage: 'exact' | 'roles' | 'none'
  records: EvolutionRecord[]
  /** 本形状中找不到任何 predecessor 记录的面（新造且无法归属） */
  unattributed: FaceTopoRef[]
  /** 以下四组是 records 按 relation 分组的派生视图，便于 CadQuery History 直觉的读取（generated/modified/deleted） */
  generated: EvolutionRecord[]
  modified: EvolutionRecord[]
  deleted: EvolutionRecord[]
  unchanged: EvolutionRecord[]
}

interface EvolutionRecord {
  relation: 'modified' | 'generated' | 'deleted' | 'unchanged'
  /** 输入侧面（父）。generated 且无面父时为空数组 */
  from: Array<FaceTopoRef | EdgeTopoRef | VertexTopoRef>
  /** 输出面（本形状内稳定引用）；deleted 时为空数组 */
  to: FaceTopoRef[]
  /** roles 覆盖时来源角色名（如 extrude 的 'wall:3' 对应 profile 第 3 条边） */
  fromRole?: string
}
```

使用示例（替换 `history_subshape`）：



```
const cut = cad.subtract(plate, hole)          // 消费 plate/hole
const evo = cad.evolution(cut)
// 某个输入面的后继：在 records 里找 from 含该 FaceTopoRef 的记录 → to
// 新造面（如尖角倒圆过渡面）：relation === 'generated'
// 被切没的面：relation === 'deleted'，to: []
```

宿主侧同时新增 `ExecutionResult.evolution?: Map<PartName, ShapeEvolution>`（键同 `outputs` 的终端 / 变量名；只对有记录的形状出现），使 cq 这类包装器无需脚本里再调一次 `cad.evolution` 即可拿到同一份数据。`@faicad/faijs` 的根 /`./export` 导出 `ShapeEvolution`/`EvolutionRecord` 类型；`cad.evolution` 进入符号表与 `api-contract`。

#### 4.4.2 各 op 的覆盖度与诚实边界



| op 家族                                                                                                                                  | coverage   | 说明                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 布尔（`subtract/cut/union/fuse/intersect/boolean`）、`fillet/chamfer/offset/shell/thicken/draft/directEdit`、`mirror/translate/rotate/scale` | `exact`    | 内核 `*WithHistory` 返回 `BrepEvolutionData`（`modified` 分段 `[inHash,count,outHash…]`、`deleted` 扁平；`generated` 实测结果中 0 存活，新造面 = 补集）→ 映射为输入 / 输出 `TopoRef` 对 |
| 构造类 `extrude/revolve/sweep/loft/split`                                                                                                 | `roles`    | 没有统一 `*WithHistory`；用角色表给 survived/new 面稳定引用；侧面等可映射的来源写 `fromRole`（extrude `wall:i` ↔ profile 第 i 条边）并尽量给 `EdgeTopoRef`；无法配父的进 `unattributed`          |
| 其它 / 多步复合 / 导入                                                                                                                         | `none` 或退化 | 不伪造恒等映射，`op:null`                                                                                                                                      |

**硬约束**：公共输出不得出现会话内 face hash（不稳定）；只用 `TopoRef`（`FaceTopoRef/EdgeTopoRef/VertexTopoRef`，JSON 安全且跨重放稳定）。`generated` 必须如实：内核 `generated` 字段不存活，新造面按 “既不在输入 hash 集也不在任何 modified 输出” 的补集判定，不能把 `generated` 原始分段误读为父映射。

#### 4.4.3 对 cq 的解锁

cq 的 `History.generated(shape)/modified(shape)/images()` 只需在本仓把 “输入形状的面 / 边” 映射为 `FaceTopoRef`，再在 `evo.records` 上按 `from` 过滤；faijs 不实现任何 CadQuery 命名或 History 类。5 条 blocked 解封后以 cq 的 `tests/mark-blocked.ts` 验收，faijs 以单测验收（见 §6）。

### 4.5 装配成员与子形状元数据通道（P1，gap G-03）

#### 4.5.1 成员级（先做）



* `cad.import_step({ path, assembly: true })`：为 true 时走 XCAF 装配读入（`importXCAFFromSTEP` + `getRoots/getChildren/getReferredLabel/getLabelInfo/getLocation`），返回**结构化 compound**（与 `cad.assembly/group` 产物同形态）。按 design-principles，运行时同时接受 `as: 'assembly'` 作为 `assembly: true` 的别名、接受 `cad.importStep` 作为 `cad.import_step` 的操作名别名（camelCase 直觉；标准名仍为 `import_step` / `assembly: true`，不进 JSDoc）；参数互不冲突时归一化，冲突时报 `E_OPTION_CONFLICT`：


  * 每个成员是带几何的 `Shape`，`meta.name`/`meta.description`/`meta.partNumber`/`meta.metadata` 来自 label 名与 P21 伙伴级描述 / UDA，颜色来自 label color；

  * 组件实例按其 `getLocation` 的 3×4 矩阵烘焙到世界位姿（与 cq 期望一致），嵌套子装配保留层级（compound 成员为子 compound，名字 / 颜色在各节点）；

  * 缺省 `assembly:false` 行为完全不变（单 Shape 展平），保证旧脚本不破。

* `cad.exportStep` 已按 `exportMembersOf` 逐成员写 XCAF 装配（name/color/memberColors）；补验收：export→import（assembly:true）往返后成员数、名字、颜色、位姿一致。

#### 4.5.2 子形状级（`ShapeMeta.subshape` 通道）



```
interface SubshapeMeta { name?: string; color?: [number, number, number] }
interface ShapeMeta {
  // …既有 name/description/partNumber/metadata
  /** 子形状级名称/颜色：键 = 该形状自身命名空间内的稳定 role（如 'imported:3'、'top'），不含语句 origin */
  subshape?: Record<string, SubshapeMeta>
}
```



* 读：`import_step` 从 XCAF 标签 `getSubShapes(label)` 拿子形状标签（`getLabelInfo` 的 name/color/hasColor），用标签 shape handle 与实体的面 / 边逐一比对（`isSame` 或 hash）定位到该面的 role（导入件即 `imported:i`），写入 `meta.subshape`。

* 写：`exportStep` 对成员逐个按 `meta.subshape` 的 role 解析到面 / 边，调 `XCAFDocument.addSubShape(label, subshape, {name,color})` 再导出。

* **证据冲突必须先探针**：gap 分析写 “occt-wasm 没有子形状级命名映射”，但 faijs 安装的 `occt-wasm@5.28.0` 的 `xcaf-document.d.ts` 已有 `getSubShapes(label): LabelTag[]` 与 `addSubShape(label, shape, options)` 的完整文档注释（“faces, edges or solids that carry their own name or color”“用于往返保留名字 / 颜色”）。实施前先写 1 个探针：`addSubShape` 命名一个面 → `exportSTEP` → `importXCAFFromSTEP` → `getSubShapes` 读回名字 / 颜色；通过则子形状级与成员级同批交付，不通过则本轮只交付成员级 + `ShapeMeta.subshape` 类型与内存透传（STEP 不回写），并如实写入 gap 台账。

* 约束：`meta.subshape` 键为角色名而非 TopoRef（meta 随 Shape 走；跨语句引用已由 roleTable 维持，导入件的 `imported:i` 枚举序稳定）。

### 4.6 按需能力：三态点分类与 `castRays`（P2）



* **三态点分类**：现有 `cad.containsPoint(shape, point, tol?)` 返回 bool（边界按 true）。按 OCCT `TopAbs_State` 的 `IN/OUT/ON/UNKNOWN` 四态先例与 design-principles，新增 `cad.classifyPoint(shape, point, {tolerance?}) → 'in' | 'out' | 'on' | 'unknown'`，同时提供 `cad.isInside(shape, point, tol?)` 作为 `containsPoint` 的 bool 别名（CadQuery/build123d 直觉写法，不进 JSDoc）。实现策略：先用 `containsPoint(..., tol)` 判 `in`（含边界）；`on` 需点到形状的距离 ≤ tol，目前 L1 无点到形状距离（`distanceBetween` 仅 shape-shape 且 occt-only、不在 L1 契约），因此走 `occt` 原生距离 / 投影能力（平台 op，仅 occt）计算 `on/out`，无法判定时返回 `'unknown'`（不猜 `out`）；不支持该能力的引擎抛 `BrepUnsupportedError` 由静态校验拦截。**按需排期（P2）**，cq 侧可先切到 `containsPoint`/`isInside`。

* `castRays`：`occt.castRays(shape, rays, tolerance?)` 已可用；语义：`Ray{origin, direction}` 的 `direction` **长度即射线长度**，每个射线只返回首命中 `{distance, point, face}`（`face` 为形状面枚举下标，可经 `cad.faceRef`/ 拓扑名转 TopoRef）。按 design-principles 的“语义正确的直觉代码应尽量可执行”，P2 在 L1 桥接后提供 `cad.castRays(shape, rays | ray, opts?)`：接受单个射线对象或数组，返回数组（单射线可解包或返回单元素数组，二选一写进契约并测试）；别名 `cad.rayCast` 指向同一实现；标准名 `cad.castRays`。文档写明 `direction` 长度语义。

### 4.7 内核待补项的 faijs 接口预留（🔜）

只记录 “内核到位后 faijs 怎么接”，**现在不改代码、不做空壳 op**：



| 内核缺口                | faijs 现状                          | 内核补齐后的 faijs 变更                                                  |
| ------------------- | --------------------------------- | ---------------------------------------------------------------- |
| K-01 dPrism / taper | `extrude({upTo})` 平面近似；本轮加非平面目标拒绝 | `extrude({upTo})` 切到精确到面（支持曲面限制面与 taper），保留 `{plane}` 显式平面路径     |
| K-21 多截面扫掠          | `sweep(profile, spine)` 单截面       | `sweep` 首参扩展为 \`Shape                                            |
| K-07 thicken cap    | `thicken(face, offset)` 无 cap 选项  | 增加 \`cap?: boolean                                               |
| K-05 MakeFillet2d   | `sketch.fillet` 近似                | sketch 圆角内部切到精确 MakeFillet2d，API 不变，发布说明标注几何更精确                  |
| K-08 offset2D 多区域   | `offset2d` 单轮廓                    | 轮廓集合入参 / 返回多区域，保持单轮廓旧形态兼容                                        |
| K-14 splineFace 近似  | loft 侧近似                          | 仅在需要精确时切换；先补对比测试                                                 |
| GeomPlate 插值曲面      | 无                                 | 新增 `cad.interpPlate(points/boundary, opts)`（名称待与 cq/OCCT 术语对齐后定） |
| ReShape remove      | 仅 `defeature`（不等价）                | 新增独立 remove 语义 op；严禁把 `defeature` 映射成 remove                     |

### 4.8 明确不新增 / 不修改的契约（汇总）

见 §1.4 表。按 design-principles 修订后的布尔多输入形态策略（替代原“不建议加数组重载”）：

```js
// 以下写法语义相同，全部接受并归一化为同一标准调用：
cad.subtract(base, toolA)
cad.subtract(base, [toolA, toolB])
cad.subtract(base, toolA, toolB)
cad.subtract(base, ...[toolA, toolB])   // 静态/运行时数组展开
cad.subtract([base], [toolA, toolB])    // 单元素 [base] 与 cad.boolean([base], tools, 'subtract') 习惯对齐
cad.subtract(base, [[toolA], [toolB]])  // 一层嵌套数组展平
```

`union`、`intersect`、`cut`、`fuse`、`common` 共用同一归一化：接受 `Shape | Shape[]`，数组一层展平；空数组按各自语义处理——`union`/`intersect` 至少一个输入，零输入报错；`subtract` 工具为空数组时返回原部件并发 `I_BOOLEAN_EMPTY_TOOLS` info，不静默吞掉语义。`...spread` 需在语言前端对可接受列表/变参的形参放行，运行时归一化层完成展平；同时支持 `cad.subtract({ base, tools })` 对象形态（与 `cad.boolean({base, tools, kind})` 对齐）作为运行时别名。标准写法仍以 JSDoc 现有 `cad.subtract(base, ...tools)` 为准，其他输入形态为兼容接受。



***

## §5 API 变更总表



| API / 文件                                                  | 类型         | 变更                                                                                           | 阶段                                                                   |
| --------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `cad.draft` `DraftParams.neutral`                         | 行为变更 + 别名   | 支持任意 `point`；`normal` 缺省 =`pull`；删 `E_DRAFT_NEUTRAL_NORMAL_UNUSED`；多面一次调用；运行时别名 `origin`/`direction`/`neutralPlane`        | P0                                                                   |
| 布尔多输入形态（`union/subtract/intersect/cut/fuse/common/boolean`） | 兼容增强       | 接受标量、数组、一层嵌套数组、变参、`...spread`、单元素 `[base]` 与 `{base, tools}` 对象形态；统一归一化层                                  | P1（前端 + 运行时）                                                         |
| L1 `BrepEngineApi.draft`                                  | 契约变更       | `neutral: BrepVec3` → \`neutralPlane: BrepNeutralPlane                                       | null`（`{origin,normal}\`）；occt 适配器用 raw 5.28 数组 faces + neutralPlane |
| `compareStepBuffers` 结果 `booleanDiff.diagnostics`         | 新增字段       | 单方向 volume/capRatio/surfaceArea/residualOverArea/solids/isValid/status + `grade`             | P0                                                                   |
| `compareStepBuffers` 选项 `booleanSliverFactor?`            | 新增选项       | sliver 判据系数，默认 1e-4                                                                          | P0                                                                   |
| `faijs-step/scripts/compare_steps.mjs`                    | 工具变更       | 报告 `boolean` 段 + `--boolean-tol` / `--boolean-surface-factor` / `--topology-diff`；reasons 新词 | P0                                                                   |
| `cad.extrude({upTo})` 曲面目标                                | 行为收紧       | 新增 `E_UP_TO_NONPLANAR_TARGET`（仅非平面目标）                                                        | P0                                                                   |
| `cad.evolution(shape)` + `ShapeEvolution/EvolutionRecord` | 新增 API + 别名 | 面派生查询，纯数据；含 `generated/modified/deleted/unchanged` 派生分组视图；运行时别名 `cad.history` / `cad.lineage` | P1                                                                   |
| `ExecutionResult.evolution`                               | 新增字段       | `Map<PartName, ShapeEvolution>`                                                              | P1                                                                   |
| `cad.import_step` `assembly?: boolean`                    | 新增选项 + 别名  | true 返回结构化 compound（成员 meta / 颜色 / 位姿）；别名 `as:'assembly'`、操作名 `cad.importStep` | P1                                                                   |
| `ShapeMeta.subshape`                                      | 新增字段       | 子形状级 `{name?,color?}` 映射（键 = role）                                                           | P1                                                                   |
| `cad.validateSolid`                                       | 新增字段 + 别名  | `face/edge/vertex/shell_count`、`open_edges/free_edges/non_manifold_edges`；运行时别名 `cad.checkShape` | P1                                                                   |
| `cad.splitByPlane` / 平面入参                                | 兼容别名       | 同时接受 `{point, normal}` 与 `{origin, normal}`（互斥同义，冲突抛 `E_OPTION_CONFLICT`）；标准写法 `point` | P1                                                                   |
| `cad.import_step` `diagnose`                              | 新增告警       | `W_STEP_OPEN_EDGES` / `W_STEP_NONMANIFOLD_EDGES`；meta `faijs:stepHealth`                     | P1                                                                   |
| `cad.exportStep` / `exportStepInfo`                       | 新增告警       | `W_STEP_EXPORT_FROM_MESH`；`warnings` 填实                                                      | P1                                                                   |
| `cad.split`                                               | 新增告警       | `W_SPLIT_NO_EFFECT`                                                                          | P1                                                                   |
| `cad.cylinder` / `cad.cone` `dir?`                        | 新增选项 + 别名  | 轴向，缺省 `[0,0,1]`；运行时别名 `direction`/`axis`/`direct`                                        | P2                                                                   |
| `cad.sections` 弧段派生字段                                   | 新增派生字段     | `x1,y1,x2,y2,xm,ym,sweepDeg` 由标准字段精确计算并附带，不要求输入                                     | P2（随 WP-9）                                                          |
| `cad.classifyPoint` + `cad.isInside`                      | 新增 API + 别名  | 四态 `in/out/on/unknown`（OCCT TopAbs_State 对齐）；`isInside` 为 `containsPoint` bool 别名；按需             | P2（按需）                                                               |
| `cad.castRays` / `cad.rayCast`                            | 新增 API + 别名  | L1 桥接；接受单射线或数组；`rayCast` 别名指向同一实现；`occt.castRays` 文档写明                         | P2（按需）                                                               |
| `faijs-step/skills/.../SKILL.md`、`scripts/README.md`      | 文档         | 角度语义修正、新坑、脚本清单、25 号回归                                                                        | 随 P0 起                                                               |



***

## §6 具体实施章节（内部细节）

### 6.1 工作包总表



| WP     | 优先级    | 内容                                                             | 主要落点                                                                                                                                                                 | 依赖                       | 预估                            |
| ------ | ------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------- |
| WP-1   | P0     | `draft` 中性面 + 多面单次调用                                           | `api/draft.ts`、`occt-kernel/occt-primitives.ts`、`brep/engine/primitives.ts`、`brep/engine/types.ts`、`feature-family.test.ts`/ 新增单测                                    | occt-wasm 5.28           | 0.5–1 d                       |
| WP-2   | P0     | 退化布尔诊断加固 + compare 报告                                          | `step/step-compare.ts`、`step/step-compare-report.ts`、`faijs-step/scripts/compare_steps.mjs`、`degenerate-detect-port.test.ts` 等                                       | 无                        | 1–1.5 d                       |
| WP-3   | P0     | `upTo` 非平面目标护栏                                                 | `api/up-to.ts`、`api/extrude.ts` 测试、文档                                                                                                                                | 无                        | 0.5 d                         |
| WP-4   | P1     | evolution 公共查询 API                                             | `brep/face-evolution.ts`、新 `api/evolution.ts`（或 `shape-lineage.ts`）、`api-namespace.ts`、`cad-runtime/runtime.ts`（ExecutionResult）、`index.ts`、`sdk/define-op` 相关、文档    | WP 无硬依赖                  | 2–3 d                         |
| WP-5   | P1     | 装配 / 子形状元数据                                                    | `api/import-step.ts`、`api/export-step.ts`、`api/meta.ts`、`brep/export/export-model.ts`、`api/internal/export-members.ts`、XCAF 探针                                       | occt-wasm 5.28 XCAF；探针结果 | 2–3 d（成员 1–1.5 d；子形状 1–1.5 d） |
| WP-6   | P1     | 体检 / 导入 / 导出诊断                                                 | `api/validate-solid.ts`、`api/internal/shape-health.ts`、`api/import-step.ts`、`api/export-step.ts`                                                                     | 无                        | 1–1.5 d                       |
| WP-7   | P1     | `split` 无效果告警 + 文档配方（revolve / 分层棱柱 /splitByPlane）             | `api/split.ts`、测试、`api-contract`/`op-index`、SKILL                                                                                                                    | 无                        | 0.5–1 d                       |
| WP-8   | P2     | `cylinder/cone.dir`                                            | `api/primitives.ts`、测试、参数表                                                                                                                                           | 无                        | 0.5 d                         |
| WP-9   | P2     | L3 边级定位接入 compare；`analyze_geom` 环闭合；geom bbox 双字段；脚本沉淀；25 号回归 | `faijs-step/scripts/*`、`step/analyze-geometry.ts`、`step/step-geom.ts`、tests                                                                                          | WP-2 报告结构                | 1.5–2.5 d                     |
| WP-10  | P2+    | 内核待补项接入（K-01/K-21/K-07/K-05/K-08/K-14/GeomPlate/ReShape）       | 待内核                                                                                                                                                                  | occt-wasm                | 随内核                           |
| WP-11  | P1 / P2 分批 | AI 直觉兼容层：别名与多输入形态归一化（布尔数组/展开、平面 `origin`、draft/import/evolution 别名、`checkShape`/`isInside`、操作名 camelCase 别名） | `api/internal/option-normalize.ts`（新建）、`api/boolean.ts`、`api/boolean-op/index.ts`、`api/draft.ts`、`api/split-by-plane.ts`、`api/import-step.ts`、`api/evolution.ts`、`api/validate-solid.ts`、`lang/metadata-extractor.ts`（spread 放行）、`symbol-table` 别名表、单测 | 随对应 WP 落地（WP-1/2/4/5/6 各带自己的别名，通用归一化助手先行） | 1–1.5 d |
| WP-DOC | P0（跨仓） | 文档 / 技能同步                                                      | `faijs-step/skills/.../SKILL.md`、`faijs-step/scripts/README.md`、`faijs/docs/{api-contract,ops-api-inventory,language-design}.zh.md`、`faijs-cadquery` 升级 occt-wasm 提醒 | 无                        | 0.5 d                         |

### 6.2 各工作包实施要点

#### WP-1 `draft` 中性面



1. 类型：`brep/engine/types.ts` 新增 `export interface BrepNeutralPlane { origin: BrepVec3; normal: BrepVec3 }`；`primitives.ts` 的 `draft` 签名改为 `draft(shape: BrepHandle, faces: BrepHandle[], pull: BrepVec3, neutralPlane: BrepNeutralPlane | null, angleRad: number | number[]): BrepHandle`。同步更新 `occt-kernel/occt-primitives.ts`、`brepkit-kernel/brepkitKernel.ts`（deprecated，可只做最小适配：`neutralPlane` 仅取 `origin`，`normal` 非默认时抛错或忽略由引擎门禁挡住 ——draft 已是 occt-only，保持编译通过即可）。

2. occt 适配器：



```
draft: (shape, facesList, pull, neutralPlane, angleRad) =>
  asHandle(k.draft(asShape(shape), shapes(facesList), angleRad, pull,
     neutralPlane ? { origin: neutralPlane.origin, normal: neutralPlane.normal } : undefined))
```

删除逐面 `for` 折叠与 origin-only 拒绝；`neutralPlane` 为空时传 `undefined`（raw 默认过原点的 XY 平面）。



1. `api/draft.ts`：

* `neutral?: { point: Vec3; normal?: Vec3 }`；`normal = params.neutral?.normal ?? params.pull ?? [0,0,1]`，归一化并校验非零；

* 构造 `BrepNeutralPlane{ origin:{x,y,z}, normal:{x,y,z} }`；省略 `neutral` 时传 `null`（保持原默认平面语义）；

* 删除 `E_DRAFT_NEUTRAL_NORMAL_UNUSED` 分支与注释；更新 JSDoc（删除 “只支持原点” 的 note，改为新默认规则）。

1. 测试（新增或扩 `packages/core/test/cad-runtime/feature-family.test.ts` / `occt-high-level`）：

* 盒体 10×10×10，拔模单侧面、`pull=[0,0,1]`、`neutral z=-0.5/0/+0.5` 体积断言（相对误差 <1e-6，目标 0.9563/1.0/1.0437 量级由探针标定）；

* `neutral.normal` 显式设置与缺省 `pull` 等价；`pull=[1,0,0]` 时缺省 normal 为 `[1,0,0]`；

* 多面 `faces:['|Z','|X']` 一次调用成功（旧折叠实现会在 5.28 上抛 raw 错误，测试即守卫）。

1. 文档：`docs/ops-api-inventory.zh.md` draft 条目、`docs/api-contract.zh.md`（若列 draft 参数）；`faijs-cadquery` 需升级 `occt-wasm` 依赖后再删其拒答（不在本仓改）。

#### WP-2 退化布尔诊断 + compare



1. `step/step-compare.ts`：

* 在 `per-member cross-check` 累加处对每个成员 cut 做 `plausible(v, memberVol)`、`isValid`、finite 检查，失败则 `failed=true`（走 `unavailable`）；

* 记录 `booleanDiagAttempt = { whole: {vA, vB, validA, validB}, perMember?: {xab, xba, members: n, failed} }`；

* 双向整卷声明（`vA >= cap - tol && vB >= cap - tol`）时：若微扰开启，调用现有 perturbation 逻辑（把当前只对 “整体 cut 不可信” 触发的入口条件扩展为 “含嫌疑整卷”）；返回时填 `booleanDiff.diagnostics` 与 `grade`；

* `residualOverArea` 计算需要表面积：整体结果有效时取 `kernel.getSurfaceArea`（若 L1 有；否则取输入 `volA/volB` 的 surface area 之和作上界并在实现注释说明）；`sliverFactor` 选项加入 `CompareOptions`；

* `booleanStatus` 增 `'suspect'`? 为兼容保持 `status: 'measured'|'unavailable'`，新增 `grade` 字段表达 suspect；`auditChannels` 增 `'degenerate-suspect'`、`'sliver-suspect'`。

1. `step/step-compare-report.ts` 与 `faijs-step/scripts/compare_steps.mjs`：输出 / 透传 `boolean.diagnostics`；`classifyCompareResult` 在几何门全过且 `grade` 为 `SLIVER_SUSPECT|DEGENERATE_SUSPECT` 时，`status` 仍 `GEOMETRY_EQUIVALENT_UNVERIFIED`，但 `reasons` 带词、`recommendation` 说明残差比率与动作；`--boolean-tol`、`--boolean-surface-factor` 解析并传入 `compareStepBuffers`。

2. 测试：

* 单测直接构造 mock kernel 结果或复用现有 `degenerate-detect-port.test.ts` 夹具：整卷双向声明 + 逐成员返回整卷 → 断言不判 measured 假发散，进入 perturbed/unavailable 且 `grade` 正确；

* 正常 cut/fuse：`grade:'OK'`，无新增告警；

* sliver：体积 / 质心 /bbox/ 拓扑全过、残差 = 表面积的 5e-5 → `SLIVER_SUSPECT`，退出码分类仍 2（除非 allow）；

* 25 号件回归（WP-9 接入自动回归时一并复测）。

1. 必须保持：`equivalent` 的既有绿测（`step-compare` 现有测试全绿）；未开启微扰时 `booleanPerturbation:false` 行为与旧 `degenerateReason` 一致。

#### WP-3 `upTo` 非平面护栏



1. `api/up-to.ts`：`resolveUpToPlane` 的 `face`/`selector` 分支：



```
if (hint.surfaceType && hint.surfaceType !== 'plane') {
  throw new Error(`E_UP_TO_NONPLANAR_TARGET: upTo target face is ${hint.surfaceType}, not planar; ...`)
}
```

若 `surfaceType` 缺失：不放行（不能确认平面时同样拒绝并提示用 `{plane:{point,normal}}`）。`extent` 分支不动。



1. 测试：`upTo` 指向盒体平面面仍成功（现有测试）；指向圆柱侧面 ref/selector 抛 `E_UP_TO_NONPLANAR_TARGET`（新增）；`extrude({through:true})` 不受影响。

2. 文档：`extrude` 的 `upTo` 参数说明写 “仅平面目标；曲面到面待 DPrism / 内核 K-01”；SKILL/faq。

#### WP-4 evolution 公共 API



1. 数据构造：

* 新增内部模块（如 `brep/lineage-record.ts` 或并入 `brep/face-evolution.ts`）：`buildEvolutionFromHashEvolution(inputParts, outputPart, hashEvo)` 把 `HashEvolution`（`fromHash→toHashes`、`deleted`、输入 / 输出 hash↔TopoRef）转成 `EvolutionRecord[]`；

* 输入 / 输出 hash→TopoRef：用各 Shape 的 `roleTable`（`inputRoleTable`）与 `formatRoleName` 还原 `RoleQualifier`，再到 `FaceTopoRef{origin,role,hint}`；hint 用现有 capture（如果 output 句柄在时省略 / 填最小 `{}` 要符合类型，需看 `FaceTopoRef.hint` 必需字段 —— 实现时用 `captureFaceHint` 或只给 `{kind:'face'}` 可接受的最小值）；

* 对 `*WithHistory` 调用点：boolean 路径（`booleanWithRoleTable`/`booleanBrep`）、`filletWithRoleTable`、`chamferWithRoleTable`、`identityEvolution`/`directEditWithRoleTable`、`shellWithHistory`、`thickenWithHistory`、`draftWithHistory`（WP-1 之后可用，暂可不接）、`transform`（已有 `translateWithHashEvolution` 等）把生成的 `EvolutionRecord[]` 挂到结果 Shape 的内部符号字段（如 `LINEAGE`，不进入 `meta`，不序列化）。

1. 查询与宿主：

* 新 `api/evolution.ts`：`export function evolution(shape: Shape): ShapeEvolution`（普通函数，返回克隆的纯数据；无记录返回 `{op:null, coverage:'none', records:[], unattributed:[]}`）；注册到 `api-namespace.ts`、`symbol-table.generated.ts`（按仓库生成脚本重生成）、`cad-kernel-map.ts`（`kernel:'common'`，若有门禁默认）；

* `ShapeEvolution`/`EvolutionRecord` 类型从 `packages/core/src/index.ts` 与 `./export` 导出；`package.json` 已有 `./export`。

* `cad-runtime/runtime.ts` 的 `ExecutionResult` 增 `evolution?: Map<PartName, ShapeEvolution>`，在 `execute/update` 汇总 `outputs`/`terminals` 时逐 Shape 取内部 lineage 填表（无记录不建键，保持旧测试快照兼容）。

1. construct 类（roles 覆盖）：

* `extrude`：op 内已有 `wall:i`/`bottom`/`top` 角色，在同处生成 records：`wall:i` → `{relation:'generated', fromRole:'profile-edge:i', from:[], to:[wallFaceRef]}`（TopoRef 获取走该 shape 的 roleTable → capture）；如果 profile 的边可解析为 `EdgeTopoRef` 则填 `from`，否则只留 `fromRole` 并标 `coverage:'roles'`；

* `revolve/sweep/loft/split`：同理以 “现有角色表 + 新造面补集” 生成最小 records；拿不准的放 `unattributed`，不猜父面；

* 此步可拆成 WP-4a（exact：\*WithHistory + API + ExecutionResult）与 WP-4b（roles：extrude/sweep/loft/split），WP-4a 先行解锁大部分 History 测试。

1. 测试：

* cut：box−hole，断言 survived（unchanged）面、modified 面（若内核上报）、generated 新面、deleted 面记录齐全且 JSON.stringify 可往返；同一脚本重放后 refs 稳定；

* fillet/chamfer：新造过渡面在 generated 且 `unattributed` 不误报已有父的面；

* extrude：`wall:i` 与 profile 边对应；

* `ExecutionResult.evolution.get('part1')` 与 `cad.evolution(part1)` 同构；

* 不产出任何 hash 数字字段（断言 JSON 里无 `hash` 键 / 数值 id）。

#### WP-5 装配与子形状元数据



1. **探针（0.5 h）**：node 脚本用 faijs 的 `occt-wasm@5.28.0`：创建 box → `XCAFDocument.addShape(...,{name:'part'})` → `getSubShapes`? 需先 `addSubShape(label, face, {name:'faceA', color})` → `exportSTEP` → `importXCAFFromSTEP` → 对 label 调 `getSubShapes` 读 `getLabelInfo` 确认 name/color 往返。记录结果到本文档实施记录（不改 gap 文档）。

2. 成员级：

* `api/import-step.ts` 增 `assembly?: boolean`；走新的 `importStepAssemblyXCAF(buffer)` 路径：`kernel.importXCAFFromSTEP`（或 `createXCAFDocument().importSTEP`，按 5.28 类型名核对）→ 遍历 roots：`getLabelInfo`（name/color/isAssembly/isComponent）、component 用 `getReferredLabel`+`getLocation`；对每个叶子 label 取 shape handle（`getLabelInfo` 的 shapeHandle 或文档提供的取形状方法，需按 d.ts 实际字段）→ `kernel.getSubShapes(shape,'solid')` 或直接 shape 句柄收为成员 Shape；按 3×4 矩阵 `transform` 烘焙位姿；`meta.name/description/partNumber/metadata` 从 label/P21 文本填；返回 `CompoundShape`/ 结构壳（与 `cad.assembly` 产物同构，成员名写 `compoundNames`/ 成员 `meta.name`）。实现前先读 `xcaf-document.d.ts` 与 `exportMembersOf`/`exportModelSync` 的装配写入口，保证 export 能消费该结构。

* 兼容：`assembly:false` 仍走现有 `kernel.importStep` 单句柄路径；`normalize/heal/diagnose` 对成员级同样可用（逐成员）。

1. 子形状级（探针通过才做）：

* `api/meta.ts` 增 `SubshapeMeta` 与 `ShapeMeta.subshape?`（合并规则：`mergeMeta` 对 `subshape` 做键级合并，`''`/ 空对象清除键，与 `metadata` 同风格）；`getMeta/setMeta` 文档更新；

* import：遍历 `getSubShapes(label)` → 对每个子标签取 shape handle，与 `kernel.getSubShapes(solid,'face'|'edge')` 比对（hash 或 `isSame`）→ role（`imported:i` 等）→ 写 `meta.subshape[role]`；若与 `meta.name` 的伙伴级字段冲突以后者为准（不覆盖）。

* export：`brep/export/export-model.ts` 的 XCAF 装配写入口在 `addShape/addChild` 之后，对成员 `meta.subshape` 每项解析 role→面 / 边句柄 → `doc.addSubShape(label, handle, {name,color})`；未提供名字时只设颜色；无 `meta.subshape` 零改动。

1. 测试：两成员（不同 name/color/placement）export→import (assembly:true) 往返断言成员数、名字、颜色、位姿 /bbox；嵌套子装配层级；子形状级往返（探针通过时）；`assembly:false` 旧测试全绿。

#### WP-6 体检 / 导入 / 导出诊断



1. `shape-health.ts` + `validateSolid`：用 `kernel.getSubShapes(shape,'face'|'edge'|'vertex'|'shell')` 取计数；边邻接面数通过 “遍历每个 face 的 `getSubShapes(face,'edge')`，以 `subShapeHashes`/ 句柄相等建 `edge→faceCount` 表” 得到（对实体；shell-only 形状同理）；派生 `open_edges`（= 游离 / 仅 1 邻面且非缝边的简化口径，具体定义写入 JSDoc：邻面数 ==1）、`free_edges`（若与 open 同义则合并为一个字段并说明）、`non_manifold_edges`（>2）；`validateSolid` 返回增字段；性能测试（10k 面级）确认可接受，必要时 `validateSolid(shape,{topology:true})` 才计算，缺省仍计算（无句柄 / 网格形状返回 null）。

2. `import_step`：`diagnose:true` 时调用同一健康汇总；`open_edges>0` 发 `W_STEP_OPEN_EDGES`，`non_manifold_edges>0` 发 `W_STEP_NONMANIFOLD_EDGES`，`details` 带计数与最大值；写 `shape.meta.metadata['faijs:stepHealth']`（JSON）；`heal` 成功后再体检一次更新记录。

3. `exportStep`：`stepEntryOf` 返回结构化 `{entry?, source:'solid'|'mesh'}`，聚合 `meshFallbackMembers`；`exportStepInternal` 把 `warnings: string[]` 带回；`exportStepInfo` 填 `warnings`；`exportStep` 调 `reportRuntimeNotice` 发 `W_STEP_EXPORT_FROM_MESH`（severity warn, op:'exportStep', details:{members}）；`quiet` 不影响告警。

4. 测试：开放壳（缺面盒）`validateSolid` 报 `open_edges>0`；非流形构造（两面夹一边）报 `non_manifold_edges>0`；mesh-only 形状导出触发告警且 `exportStepInfo.warnings` 非空；正常实体导出无告警。

#### WP-7 `split` 告警与配方文档



1. `api/split.ts`：`kernel.split` 后取结果面 hash 集与输入面 hash 集、结果 solid 数；若 `resultHashes` 全部命中 `inputHashSet`（无新面）且 `resultSolids === inputSolids`，`reportRuntimeNotice` 发 `W_SPLIT_NO_EFFECT`（severity warn, details:{toolTypes, inputSolids, resultSolids}）；保留返回值。

2. 测试：盒体用贴合表面的 arc edge 作工具 → 告警；用穿过盒体的面 / 圆柱面 → 不告警且有新面；用不与实体相交的远处盒体 → 告警（无变化）。

3. 文档配方：`docs/api-contract.zh.md`/inventory：split 工具类型能力矩阵；revolve seam recipe；多层棱柱 `bandProfiles → extrude → union` 流程与 `constantCrossSection` 核对；SKILL 同步。

#### WP-8 `cylinder/cone.dir`（P2）

`api/primitives.ts`：`radius/height/...` 参数对象增 `dir?: Vec3`，构造期归一化并校验非零（零向量抛 `E_PRIMITIVE_ZERO_DIR` 或复用既有零向量错误码，实现时查是否已有）；先构造默认 +Z 的圆柱 / 圆锥再由旋转矩阵把 +Z 转到 `dir` 并平移 `pnt`（或直接用内核带方向的构造，按现有实现选最小改动）；参数表 / 提示词 / 测试（`dir:[1,0,0]` 的圆柱 bbox/volume；`dir` 与 `pnt` 组合；缺省行为不变）。

#### WP-9 工具链与取证接线（P2）



1. `compare_steps.mjs`：`--topology-diff` 时，几何 EQUIVALENT 且拓扑计数不一致（或用户要求）时调用 core `locateStepTopologyDiff` 并把 `formatTopologyDiffReport` 摘要写进报告 `topologyDiff` 字段（仅同坐标系；姿态不同先按现有 canonical 路径提示）。

2. `analyze-geometry.ts`：`loops[].edges` 增 `points`/`closed`（按 `computedStart→computedEnd` 端点容差串成顺序闭合顶点 / 边链，段保持原曲线参数；不重排原数组，新增 `orderedEdges` 字段，避免破坏旧字段语义）；测试闭合环 `orderedEdges` 长度 = edges 数且首尾相接、方向符号正确。

3. `geom.json`：`summarizeStepGeometry` 已区分；`analyzeStepGeometry` 增 `bboxTextApprox`（与现有 `bbox` 同值）并在 `analyze_geom.mjs --kernel-bbox`（或默认当 dist 可用时）补 `bboxExact`（K 层 bbox）；文档写清哪个是精确。

4. 脚本沉淀（`faijs-step/scripts/`）：`fsum.mjs` 改为薄包装 `formatAnalyzeGeometryReport`/`summarizeStepGeometry`（或写进 README 说明已有替代）；`outl.mjs` 逻辑先看是否已被 `profileFromRings`/ 新 `orderedEdges` 覆盖，未覆盖再入库；`gen35sec.mjs`、`gen33.mjs` 放 `scripts/tools/` 或 README “生成器” 节，头注释写输入 / 输出；README 更新脚本清单。

5. 25 号回归：在 faijs 测试里加一个 `step-compare` 夹具（从 bench 25 的参考 / 重建 STEP 截最小可用几何或以小型退化相切模型构造，避免把大 STEP 塞进 core 仓库；若需要原文件由 faijs-step 侧加 `scripts/regression/` 并在 CI 调 compare\_steps）。

6. SKILL/README：修角度语义（默认弧度、`DEGREE(x)`、`RADIAN(x)` 可调用、`Math.tan(DEGREE(59))` 正确、旧 `59*DEGREE` 兼容）；补 21–35 的坑列表（退化相切、seam、优弧 `ccw`、弧中点精度、盲孔回退、分层棱柱核对、bbox 近似、用 `function` 不用箭头封装 CAD、数组刀体走 `cad.boolean` 或变参、`through` 用法）；35 参数化列为 faijs-step 遗留。

7. 文档同步：`docs/ops-api-inventory.zh.md` 重生成 / 更新（注意核对旧文里个别 “角度单位是度” 的 op 条目是否已随 0.51 迁移更新，若仍描述旧口径一并修）；`docs/api-contract.zh.md` 新 API 小节（draft neutral、evolution、validateSolid 字段、import\_step assembly、split 告警）。

#### WP-10 内核待补项接入（随内核）

按 §4.7 表逐项开计划：先写 “内核 API 到位探针 → faijs 适配器 / API → 回归测试 → 文档”；禁止在 faijs 提前暴露会静默失败的参数（可先不加参数；内核补齐后再加）。

#### WP-11 AI 直觉兼容层（别名与多输入形态）

按 [`docs/design-principles.zh.md`](../design-principles.zh.md) 实施，标准实现只有一份，别名全部在参数归一化层折叠到标准写法：

1. 新建 `api/internal/option-normalize.ts`：`normalizeVec3`（`[x,y,z]` / `{x,y,z}`）；`normalizePlane`（`{point|origin, normal|direction}`，两者互斥同义，冲突抛 `E_OPTION_CONFLICT` 并提示标准写法 `point`）；`normalizeAxisOptions`（`dir|direction|axis|direct` → `dir`）；`normalizeBooleanInputs`（标量/数组/一层嵌套/变参/单元素 `[base]`/`{base, tools}` 对象 → 标准 `base + tools[]`）。已知别名之间冲突一律 `E_OPTION_CONFLICT`，未知键不吞。
2. 布尔归一化接入 `api/boolean.ts` 与 `api/boolean-op/index.ts`：`union/subtract/intersect/boolean/cut/fuse/common` 共用；`lang/metadata-extractor.ts` 对接受列表/变参的 op 形参放行 `...spread`（运行时展开后走同一归一化）；空工具数组 `subtract` 返回原部件并发 `I_BOOLEAN_EMPTY_TOOLS`，`union/intersect` 零输入报错。
3. 别名注册：在 `api-namespace.ts`/`symbol-table.generated.ts` 为 `cad.checkShape` → `validateSolid`、`cad.history`/`cad.lineage` → `evolution`、`cad.importStep` → `import_step`、`cad.isInside` → `containsPoint`、`cad.rayCast` → `castRays` 建运行时别名入口（不新增 JSDoc、`api.d.ts` 不列；提示词只说标准名）；操作别名只在无符号冲突时注册，冲突则不注册并在生成期报错。
4. `api/draft.ts`：`neutral` 内 `origin`→`point`、`direction`→`normal`，顶层 `neutralPlane`→`neutral`；`api/import-step.ts`：`as:'assembly'`→`assembly:true`；`api/split-by-plane.ts` 等平面入参用 `normalizePlane`。
5. 测试：每个别名/输入形态与标准写法几何结果一致（体积/bbox/引用相等语义）；冲突值抛 `E_OPTION_CONFLICT` 且 message 含标准写法；未知别名或拼错参数给出“是否想用 X”提示；`...spread` 的静态与运行时数组各一例；`cad.checkShape`/`cad.history` 别名调用与标准调用同构。

### 6.3 测试与验收标准



| 项    | 验收                                                                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-1 | 新增 draft 中性面 3 档体积测试 + 多面一次调用测试全绿；既有 `feature-family`/`draft` 测试全绿；`occt-primitives.draft` 无 origin-only 抛错路径                                                                                           |
| WP-2 | 新单测覆盖 “双向整卷 + 逐成员整卷 → 不误判 measured 假发散、grade=DEGENERATE\_SUSPECT/UNAVAILABLE 或 PERTURBED”、sliver 判据、compare 报告含 diagnostics；所有既有 step-compare 测试全绿；用 bench 25 实跑 `compare_steps` 看报告词与建议动作（结论是否变化由用户裁定） |
| WP-3 | 平面 upTo 旧测试全绿；曲面目标抛 `E_UP_TO_NONPLANAR_TARGET`；文档同步                                                                                                                                                     |
| WP-4 | cut/fillet/extrude 三类 lineage 单测通过；`cad.evolution` 返回 JSON 可序列化且不含 hash；`ExecutionResult.evolution` 存在且与 API 同构；已有 runtime 快照测试不破（新字段可选，仅存在时出现）                                                         |
| WP-5 | 探针结论记录在实施记录；成员级 export→import 往返 3 项断言（数 / 名 / 色 / 位姿）通过；子形状级如探针通过则往返通过，否则如实记 “内核未支持” 并保留类型 / 内存通道                                                                                                      |
| WP-6 | 开放壳 / 非流形 /mesh 导出告警单测通过；正常件无新告警（诊断零回归）                                                                                                                                                                 |
| WP-7 | 无效 split 告警单测；有效 split 不告警；文档配方评审通过                                                                                                                                                                     |
| WP-8 | 定向圆柱 / 圆锥体积与 bbox 单测；缺省行为快照不变                                                                                                                                                                           |
| WP-9 | `--topology-diff` 报告出未配对边摘要；`orderedEdges` 闭合断言；SKILL 角度描述 grep 无旧说法；`scripts/README` 清单与实际文件一致                                                                                                         |
| WP-11 | 每个别名/输入形态与标准写法结果一致；冲突值抛 `E_OPTION_CONFLICT` 且提示标准写法；`...spread` 静态/运行时数组均通过；别名不进入 JSDoc/`api.d.ts`；拼错参数有“是否想用 X”提示                                                                                |
| 全量   | `packages/core` 全量测试绿；`faijs-cadquery` 侧在升级 occt-wasm 依赖后按其 blocked 清单回归（History 5 条、K-12、splitByFace 等，由 cq 仓验收）；每次改动按仓库规则先 `git pull --rebase gitcode main`，功能点 + 测试通过后提交并推 gitcode main（文档随代码一并提交）   |

### 6.4 跨仓边界与节奏



* **本仓（faijs）**：WP-1…WP-9、WP-11 与 WP-10 的内核适配；文档在 `faijs/docs`（新常设文档 `docs/design-principles.md` / `.zh.md` / `.i18n.yaml`）。

* **faijs-step**：`compare_steps.mjs/fai_run` 适配、脚本沉淀、SKILL/README 修正、25 号回归夹具（本次任务的文档改动不跨仓改代码，实施时按各仓规则提交）。

* **faijs-cadquery**：K-12 去掉 workplane 拒答、`isInside` 切 `containsPoint`、`splitByFace` 包 `cad.split`、History 包装 `cad.evolution`、assembly 元数据消费；先升级其 `occt-wasm` 依赖到 5.28.0（当前实际安装 5.6.0 与 baseline 描述不一致，须先对齐再做探针）。

* **occt-wasm**：K-01/K-21/K-07/K-05/K-08/K-14/GeomPlate/ReShape 等由 gap 分析推动；faijs 只做适配。

* 提交节奏：每个 WP 独立功能点提交；文档不单独提交（随功能点）；提示词 / 技能文档（若涉及 AI 提示词）改动需先经用户审核后再提交（沿用既有约定）；不用的临时脚本 / 编译产物直接删不入回收站。

### 6.5 风险与权衡



1. **25 号退化判定政策**：WP-2 只改 “证据可信度 + 分级词”，**不自动把疑似退化件改成通过**；`--allow-unverified-boolean` 仍由使用者显式知情放行。若用户希望 `SLIVER_SUSPECT` 在严格模式下也退出 0，需要单独立项改验收口径。

2. **逐成员整卷的 “合法不相交” 情形**：两实体真的不相交时双向整卷声明也是真值；此时微扰投票会给出 residual 大（divergent）且一致，判 `DIVERGENT`，不会误标 suspect—— 实现时须用微扰一致性区分，不能只凭 “双向整卷” 就标 suspect。

3. **evolution API 的&#x20;**`roles`**&#x20;覆盖诚实性**：extrude/sweep/loft 的父映射依赖角色词汇是否覆盖全部侧面；覆盖不全的放 `unattributed` 而不是猜。若发现某 op 角色词汇本身缺面（如历史已知 “10 面只覆盖 6” 类 bug），单独修命名，不混进 evolution。

4. **WP-5 子形状级依赖探针**：gap 分析称内核无子形状命名，5.28 d.ts 却有 API；以探针为准。探针失败不影响成员级交付与 cq 大头的装配元数据。

5. `compare_steps`**&#x20;报告字段扩展对上游脚本的兼容**：只加字段不改 `status/aMinusB` 旧结构（保留 `aMinusB` 的现有字段与 `booleanDiff.status` 语义）；`classifyCompareResult` 现有调用签名不变。

6. **文档漂移**：本次核对已发现 `faijs-step` SKILL 角度描述过期；`faijs/docs/plans/2026-12-18-angle-runtime-unit-call-plan.md` 头部仍写 “待实施”（实际已落地）；`faijs/docs/plans/2026-12-15-script-facility-extension-plan.md` 头部仍写 “待评审”。实施时按 “文档随功能点” 顺带修正这些状态行。
7. **别名层的语义风险**：别名只做无歧义归一化，不得改变单位、符号、轴向或消费/复制语义；别名永不进入 JSDoc 与参数表，避免 AI 把兼容写法当标准写法扩散。若某个别名与已有概念或另一参数冲突（例如 `normal` 与 `direction` 同时给不同值），必须抛 `E_OPTION_CONFLICT` 并提示标准写法，不得按“先到先得”猜一个；新增别名需同时加等价性测试与冲突测试。

### 6.6 原决策点（已按《faijs 设计原则》裁决，不再待定）

以下 6 项已按 [`docs/design-principles.zh.md`](../design-principles.zh.md)（参考 CadQuery、build123d、FreeCAD、OCCT 等同类 API）裁决；若评审另有意见只改对应条目，不阻塞其它 WP。

| 原决策点 | 裁决 | 依据（同类软件 + 设计原则） | 落地 |
|---|---|---|---|
| WP-2 `degenerate-suspect` 是否放行 | **维持严格**：仍为 `GEOMETRY_EQUIVALENT_UNVERIFIED`（exit 2），只加诊断分级；放行须显式 `--allow-unverified-boolean` | 第 5 节 A 档：验收工具不得隐式放宽通过标准；证据可疑只加标签 | WP-2；`--allow-unverified-boolean` 保持不变 |
| WP-3 非平面 `upTo` 抛错还是告警放行 | **默认抛 `E_UP_TO_NONPLANAR_TARGET`**，消息给出 `length`/`through`/`upTo:{plane}` 的改写示例；不静默按切平面裁剪 | build123d 有 `extrude_until(..., target=..., until=...)` 可到曲面边界、FreeCAD Pad 有 `UpToFace`，说明语义应为真到面；faijs 内核缺 DPrism 时按第 5 节 A 档报错而非近似。内核补齐后同一调用直接变为精确 | WP-3；WP-10 K-01 到位后切换 |
| WP-4 evolution API 名与别名 | 标准名 `cad.evolution(shape)`；运行时别名 `cad.history`、`cad.lineage`（CadQuery `History` 直觉）；返回同时提供 `records` 与 `generated/modified/deleted/unchanged` 分组视图；`ExecutionResult.evolution`；`evolutionOf`/`shape.evolution()` 不加 | 第 4 节：同义写法作运行时别名、不进 JSDoc；`generated/modified/deleted` 对齐 CadQuery `History` 词汇 | WP-4 + WP-11 |
| WP-5 子形状级与 `ShapeMeta.subshape` 键 | 探针通过则本轮同批交付；键用稳定 role 名（`imported:i`/`top`），不用 TopoRef；`import_step` 同时接受 `assembly:true` 与别名 `as:'assembly'`、操作名别名 `cad.importStep` | 第 4 节：成员/位置/颜色对齐 CadQuery `Assembly.importStep/load` 的直觉；role 是 meta 可携带的稳定键，与 roleTable 一致 | WP-5 + WP-11 |
| B35-2b `cad.subtract(base, toolsArray)` 是否收数组 | **收**：标量/数组/一层嵌套/变参/`...spread`/单元素 `[base]`/`{base, tools}` 全接受并归一化 | 第 4 节“标量、列表、变参、展开”与第 3 节兼容；build123d 的 `+/-` 与 CadQuery `cut` 都面向可迭代实体集合，AI 写数组是常态 | WP-11 + `lang/metadata-extractor.ts` spread 放行 |
| 优先级 | 先 P0（WP-1/2/3 + SKILL 修正），再 P1（WP-4/5/6/7/11），P2 按 WP-8/9/10；WP-11 的通用归一化助手先于其它 WP 半天落地 | 第 6 节检查清单要求别名/输入形态与标准实现同批测试；先做助手避免各 WP 各写一套 | §1.5 / §6.1 顺序 |



***

## 附：本文核对所用关键证据索引



| 结论                            | 证据                                                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 布尔恢复阶梯                        | `packages/core/src/api/internal/boolean-recover.ts`、`boolean.ts`、`boolean-op/index.ts`；提交 `e878c0c8`                                                                                                                            |
| 布尔诊断 / 微扰                     | `packages/core/src/step/step-compare.ts`（`StepCompareResult.booleanDiff`、`BooleanPerturbationAttempt`、`booleanPerturbation`）；`faijs-step/scripts/compare_steps.mjs`                                                             |
| 退化检测细分                        | `packages/core/test/step/degenerate-detect-port.test.ts`                                                                                                                                                                        |
| 角度重构                          | `docs/api-contract.zh.md` §15；提交 `41b3cbea`                                                                                                                                                                                     |
| 本机函数                          | `packages/core/test/cad-runtime/function-execute.test.ts`、`block-local-fn-await.test.ts`、`arrow-args.test.ts`；`docs/language-design.zh.md`                                                                                      |
| 参数数组 / 变参                     | `api/boolean.ts`（`subtract`/`union` variadic、布尔选项）、`api/boolean-op/index.ts`、`api/pattern-object.ts`                                                                                                                            |
| draft 缺口                      | `api/draft.ts`（拒绝 normal、只传 point）、`occt-kernel/occt-primitives.ts`（origin-only 抛错、逐面折叠）；`node_modules/occt-wasm/dist/index.d.ts` 的 `draft(..., neutralPlane?: NeutralPlane)`                                                   |
| upTo 曲面风险                     | `api/up-to.ts#resolveUpToPlane`（直接取 `hint.center/normal`）、`topology/naming/geom-hint.ts#captureFaceHint`（任意面型在 (u,v) 中点算 normal）                                                                                                |
| validateSolid 现状              | `api/validate-solid.ts`、`api/internal/shape-health.ts`                                                                                                                                                                          |
| exportStep 现状                 | `api/export-step.ts`（`stepEntryOf` 静默 mesh 回退、`warnings: []`）                                                                                                                                                                   |
| sections/profile/bandProfiles | `api/sections/contract.ts`、`api/sections/segments.ts`、`api/sections/profile-from-rings.ts`、`api/band-profiles/types.ts`                                                                                                         |
| step 取证 core                  | `packages/core/src/step/index.ts`（`locateStepTopologyDiff`、`diffStepSections`、`analyzeStepGeometry`、`summarizeStepGeometry`）                                                                                                    |
| evolution 内部实现                | `brep/face-evolution.ts`（`decodeHashEvolution`、`booleanWithRoleTable` 等）、`brep/engine/types.ts#BrepEvolutionData`；`cad-runtime/runtime.ts#ExecutionResult` 无 lineage 字段                                                         |
| 引擎命名空间                        | `api/engine-namespaces.generated.ts`（`castRays`、`intersectionCells`、`draftWithHistory`）、`api/engine-namespaces.ts`                                                                                                              |
| XCAF 子形状标签                    | `node_modules/occt-wasm/dist/xcaf-document.d.ts`（`getSubShapes`/`addSubShape`、`importXCAFFromSTEP`、`getLabelInfo`）                                                                                                              |
| faijs-step 文档 / 技能            | `faijs-step/skills/step-reverse-engineering/SKILL.md`（角度旧口径在第 161 行附近）、`faijs-step/scripts/README.md`、`faijs-step/scripts/analyze_geom.mjs`、`step_geom.mjs`                                                                     |
| 前置 P0/P1 已落地记录                | `faijs/docs/plans/2026-12-16-step-reverse-engineering-p0-p1-plan.md`（状态：已落地）；`faijs/docs/plans/2026-12-17-boolean-robust-default-and-pattern-tools-plan.md`；`faijs/docs/plans/2026-12-18-faijs-architecture-adjustment-plan.md` |

***

## 实施记录（2026-12-19）

### 已落地（代码 + 测试）

| WP | 落地内容 | 验证 |
|---|---|---|
| WP-1 | `api/draft.ts` 支持任意 `neutral: { point, normal? }`（normal 缺省取归一化 `pull`）、`origin`/`direction`/`neutralPlane` 别名、`angleRad` 单值或数组；`occt-primitives.ts` 单次调用内核 `draft` 并传真实中性面；删除原 “neutral 仅原点 / normal 必须平行 pull” 限制 | `feature-family.test.ts` 新增任意平面 / 缺省法向 / 别名等价 3 例；原 `E_DRAFT_NEUTRAL_NORMAL_UNUSED` 旧断言随行为更新 |
| WP-2 | `step/step-compare.ts` 保留逐方向 `diagnostics`（status/volume/capRatio/surfaceArea/residualOverArea/solids/isValid/attempts）与 `grade`（OK/DIVERGENT/SLIVER_SUSPECT/DEGENERATE_SUSPECT/UNAVAILABLE/TIMEOUT）；逐成员 cut 加 isValid / 体积不可能值守卫；双向整卷触发微扰与 `degenerate-suspect` 审计通道；`booleanSliverFactor` 默认 1e-4 | `step-compare-buffers.test.ts` / `degenerate-detect-port.test.ts` 既有 15 例通过 |
| WP-3 | `api/up-to.ts` 对 `face` / `selector` 的非平面目标抛 `E_UP_TO_NONPLANAR_TARGET`，hint 给出 `length` / `through` / 显式平面改写 | `ai-intuition-compat.test.ts` 圆柱侧面 upTo 用例 |
| WP-4 | 新增 `topology/evolution-query.ts`（`ShapeEvolution`、`buildEvolutionSnapshot`、`evolutionOf`）、`api/evolution.ts`（`cad.evolution`，别名 `history`/`lineage`）；`define-op.ts` 写入 `slot.evolution`；`ExecutionResult.evolution` 按输出名提供快照 | `ai-intuition-compat.test.ts` evolution 用例 |
| WP-5 | `import_step({ assembly: true })`（别名 `as:'assembly'`）走 XCAF 装配导入，保留成员名/颜色/位姿与嵌套层级到 `meta.metadata['faijs:assembly']` / `['faijs:assemblyMembers']`；`ShapeMeta.subshape` 与 `mergeMeta` 键级合并；`occtKernel` 装配树节点增 `location` | 待补 XCAF 装配往返单测；子形状级 XCAF 回写探针未通过，暂只有内存透传 |
| WP-6 | `validateSolid`（别名 `checkShape`）增 `face_count/edge_count/vertex_count/shell_count/open_edges/free_edges/non_manifold_edges/topology`；`import_step({ diagnose:true })` 发 `W_STEP_OPEN_EDGES` / `W_STEP_NONMANIFOLD_EDGES` 并写 `faijs:stepHealth`；`exportStep` / `exportStepInfo` 在 mesh 回退时发 `W_STEP_EXPORT_FROM_MESH` 并回填 `warnings` | `ai-intuition-compat.test.ts` validateSolid 用例；开放壳 / 非流形 / mesh 导出测试待补 |
| WP-7 | `splitByPlane` 接受 `origin`/`direction` 别名；`split` 接受 `{tools}` 形态，空工具与无新面切分发 `W_SPLIT_NO_EFFECT` | `ai-intuition-compat.test.ts` 两用例 |
| WP-8 | `cylinder` / `cone` 接受 `dir`（别名 `direction`/`axis`/`direct`），Rodrigues 旋转 +Z → dir 后平移 `pnt`；JSDoc 仅写标准名 `dir` | `ai-intuition-compat.test.ts` 定向 bbox/volume 与别名等价用例 |
| WP-9 | `sections` 弧段新增 `x1,y1,x2,y2,xm,ym,sweepDeg`；`analyzeStepGeometry` 每个环输出 `orderedEdges/points/closed` 与 `bboxTextApprox`/`bboxExact`；`faijs-step/scripts/analyze_geom.mjs` 默认用内核补精确 `bboxExact`（`--kernel-bbox` / `--no-kernel-bbox`）；`faijs-step/scripts/compare_steps.mjs` 报告 `boolean.diagnostics/grade`、`booleanDiag` 行，新增 `--boolean-tol` / `--boolean-surface-factor` / `--topology-diff`，`reasons` 增 `BOOLEAN_SLIVER_SUSPECT` / `BOOLEAN_DEGENERATE_SUSPECT` | `ai-intuition-compat.test.ts` sections 用例；`faijs-step/scripts/test_compare_steps.mjs` 通过 |
| WP-11 | 新增 `api/internal/option-normalize.ts`（向量、轴、平面、布尔操作数归一化与 `E_OPTION_CONFLICT`）；布尔接受标量/数组/嵌套/变参/`{base,tools}`/`{shapes}`；`api-namespace` 增别名 `checkShape`/`history`/`lineage`/`isInside`/`importStep`；`cad.import_step`/`exportStep` 参数兼容 | `ai-intuition-compat.test.ts` 布尔多输入与别名冲突用例 |

### 文档更新

- `docs/design-principles.md` / `.zh.md` / `.i18n.yaml`：AI 直觉兼容设计原则（参考同类软件、默认兼容、多别名多输入形态、异常三档、API 七条检查清单）。
- `docs/api-contract.md` / `.zh.md`：新增 §20 “AI 直觉兼容层与诊断增强”，并重录 `api-contract.i18n.yaml`。
- `docs/ops-api-inventory.md` / `.zh.md`：已由 `npm run gen-ops-api-inventory` 重新生成。\n- **兼容别名不泄漏**：`api-contract` §20 只写正式接口；兼容别名（`history`/`lineage`/`checkShape`/`isInside`/`importStep`）静态声明在 `createApiNamespace()` 字面量中（同名冲突编译期报错），并列入生成器的文档隐藏名单；`role-vocab` 仅保留规范名。symbol table 收录别名供脚本静态检查，ops-api-inventory / api-contract / `api.d.ts` 不展开别名。

### 未完成 / 遗留

- WP-5 子形状级 XCAF 标签（`addSubShape` / `getSubShapes`）探针与导出回写未实现；当前仅成员级 compound 元数据 + `ShapeMeta.subshape` 内存模型。
- WP-9：`analyze_geom.mjs` 精确 `bboxExact`、`scripts/README.md` 弧度契约与脚本沉淀说明已完成；`SKILL.md` 文字已按当前弧度/诊断/工具链修正，按提示词审核约定暂不提交，待用户审核。
- WP-11：`cad.classifyPoint` 四态、`cad.rayCast`/`castRays` P2 桥接与未知键 “是否想用 X” 建议未做；`api.d.ts`/symbol table 生成物未重跑（别名按约定不应泄漏进生成类型，需生成器验证）。
- WP-10 内核待补项（DPrism/到曲面 upTo 等）保持后续计划，不在本轮暴露。
- `doc-sync` 基线遗留：`verify-script-face-jsdoc` 8 个旧 op（`fai_drill`/`copy`/`text` 等）无 JSDoc；`op-index` / `sketch-contract` 双语配对在本次前已 stale。

### 兼容写法账本

- 新增 [`2026-12-19-faijs-compatibility-inventory.md`](./2026-12-19-faijs-compatibility-inventory.md)：集中记录当前运行时接受的 API 函数名别名、参数/字段别名、多形态入参、外部数据读取兼容，以及明确未支持/已移除项。
