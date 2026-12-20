# faijs 全 API 弧度统一与 DEGREE(x) 唯一按度写法开发计划

> 2026-12-20｜状态：已实施（2026-12-20 收口，见 §8 完成记录）
>
> 用户原话：我已经明确了，faijs默认是弧度，之前默认度的代码和文档需要修正。度数要写DEGREE(x)。之前的x * DEGREE写法也要退役。

本计划同时作废 2026-12-18 方案中的 D3（“全部角度用度”）以及 2026-12-19 方案中保留 `bandProfiles`/`sections` 度数字段的决定。

## §1 最终口径（含 2026-12-20 最新确认）

- **默认角度单位**：faijs 脚本面、op 入参、公开 TypeScript API、内部几何计算默认一律使用**弧度**；脚本未调用 `setUnits` 时裸数字即弧度。
- **度是合法单位**：需要按度表达时推荐 `DEGREE(x)`；`RADIAN(x)` 保留作为显式弧度调用形式。`x * DEGREE`、`x * RADIAN` **作为兼容写法保留，但标记 `@deprecated`**，不得删除、不得报错阻断；JSDoc、类型注释、文档和提示词统一标 deprecated 并推荐 `DEGREE(x)`。
- **`cad.setUnits({ angle: 'degree' })` 合法保留**：默认角度单位仍是 `'radian'`；切到 `'degree'` 时裸数字按度解释，内部包装改为调用形式 `DEGREE(<源>)`，不再生成 `* DEGREE` 乘法写法。
- **显式 `Deg` 输入是唯一例外**：字段/参数名明确带 `Deg`/`deg`（如 `angleDeg`、`startDeg`、`rotationDeg`、`pressure_angle_deg`）的输入保持度语义；对象字段按双输入互斥规则可同时提供 `*Rad` 等价字段（如 `angleDeg` ↔ `angleRad`），两者只能填一个。
- **对象字段双输入**：同一角度对象字段同时提供度字段与弧度字段（如 `angleDeg` / `angleRad`），互斥填写；新增或重命名字段一律用 `angleRad` 这类显式后缀写法。
- **输出字段**：不互斥，同一对象可同时给出度与弧度两个等价字段（`*Deg` + `*Rad`）。
- **第三方库整改方式（2026-12-20 确认）**：`faijs-gears`、`sheetmetal`、`faijs-fasteners`、`cam` 等第三方库中“不带 `Deg` 后缀却默认度”的字段**统一改名加 `Deg`**（gears 保持 snake_case 用 `*_deg` / `*_rad`；其余按 camelCase 用 `*Deg` / `*Rad`），并配互斥 `*Rad` 输入。**绝不支持字段级默认度；改名后的字段不再接受旧裸名输入，旧裸名直接删除，不设兼容别名**——显式失败好于隐藏错误。禁止原地把同名字段从度改成弧度。
- **`faijs-gears` 依据**：`C:\git\CADQ\cq_gears` 为“公开构造参数按度输入、进入实现立即 `np.radians`、内部几何量弧度、边界再 `np.degrees`”；`faijs-gears` 当前逐字沿用 Python 参数名并同样按度解析，因此按上一条改名成 `pressure_angle_deg`/`pressure_angle_rad` 等，不静默翻转单位。
- **允许的边界**：STEP、DXF、3MF、PMI、SVG 等外部格式读写，以及 OCCT/smlib/brepkit 原生接口适配，允许在边界一次性度↔弧度转换。
- **`DEGREE(x)`**：只接受有限 number，返回 `x * π / 180` 弧度值，并带 `angle` 量纲；空参、非 number、字符串等沿用 `E_ANGLE_ARG` 报错。

> 下文 §2–§6 中凡与本节冲突的条款（删除 `x * DEGREE`、删除 `setUnits({angle:'degree'})`、禁止 `*Deg` 输入/输出、第三方库改默认值等），一律以本节及 §7 为准。

## §2 审计范围与基线

### 2.1 公开角度字段/入口审计（必须整改）

| 包 / 文件 | 公开入口或字段 | 当前行为 | 整改目标 |
| --- | --- | --- | --- |
| `core/src/api/band-profiles/types.ts`、`band-profiles.ts`、`summary.ts` | `cad.bandProfiles` 的 `arcs[].a1/a2`、`angleUnit:'deg'` | 圆弧起止角为度，摘要按度展示 | 改为弧度；删除 `angleUnit:'deg'`；字段改为 `startAngle/endAngle`（弧度），更新摘要与测试 |
| `core/src/api/sections/contract.ts`、`segments.ts`、`profile-from-rings.ts` | `cad.sections` 的 `startDeg/endDeg/sweepDeg`、`angleUnit:'deg'`、`SectionElement.sweepDeg` | 弧段按度输出，`profileFromRings` 内部再 `toRadians` | 字段改 `startAngle/endAngle/sweepAngle` 弧度；删除 `angleUnit:'deg'`；`profileFromRings` 直接吃弧度 |
| `core/src/geometry2d/profile-construct.ts`，经 `core/src/api/fai.ts` 暴露 | `fai.polar(cx, cy, r, deg)`、`fai.polygonRing(r, n, center, startDeg)` | 脚本面按度计算，与同命名空间 `fai.arcSeg`（弧度）矛盾 | 角参数改弧度；改 JSDoc 与示例；脚本按度写改为 `DEGREE(θ)` |
| `core/src/api/assembly/types.ts`、`joints.ts`、`index.ts`；`core/src/extra/ops/compound.ts` | `cad.assembly` 约束 `angle.value`、关节角自由度/驱动值、`parallel/perpendicular` 的 0/90 | 装配求解器整体按度 | 公开角参数与返回关节值全部弧度；`parallel/perpendicular` 用 0/π；内部仅在单一入口转换 |
| `core/src/api/pmi/types.ts` | `AngularSize.nominal` | 声明为度 | 公开数据改弧度；STEP 解析边界转弧度，显示层 `toDegrees` |
| `core/src/shape/types.ts`、`core/src/brep/export/transform12.ts` | `transform.rotate.angle`、`WedgeParams.angle` 文档 | 变换角实际按度；`WedgeParams` 注释写度但 BREP 路径按弧度 | 变换角改弧度并改消费点；`WedgeParams` 统一弧度并修文档 |
| `core/src/display/deriveNormals.ts`、`creased-normals.ts` | `creaseAngleDeg` / `CreasedNormalsOptions.creaseAngleDeg` | 按度阈值转弧度 | 改 `creaseAngle`（弧度），默认 `Math.PI/3` |
| `core/src/step/analyze-geometry.ts` | `start_angle_deg`、`end_angle_deg`、`ccw_sweep_deg` | 报告按度输出 | 改 `start_angle_rad`、`end_angle_rad`、`ccw_sweep_rad`，值弧度 |
| `core/src/step/trimmed-curves.ts` | `TrimmedCurveArc.startAngle/endAngle` 注释为度 | 实际为度 | 数值改弧度并更新注释、CLI 输出 |
| `core/src/step/section-wireframe-diff.ts`、`section-wireframe-report.ts` | `SectionElement.sweepDeg` | 按度输出并进报告 | 改 `sweepAngle`（弧度），报告不再标 deg |
| `core/src/step/step-compare.ts` | `canonicalPose.twistAngleDeg` | 比较报告姿态角按度 | 改 `twistAngle`（弧度）；展示层自行转度 |
| `core/src/api/curve-sketch/index.ts` | 内部参数名 `startAngleDeg/endAngleDeg` | 实际传弧度，名称误导 | 标识符改名，行为不变 |
| `core/src/geometry2d/blueprint.ts`、`blueprints.ts`、`compound-blueprint.ts` | `rotate(angleDeg)` | 按度旋转 | 参数与内部计算改弧度 |
| `core/src/geometry2d/pen-sketcher.ts` | `BaseSketcher2d` 极坐标/角度方法、`penAngle` | 按度暴露与累加 | 全部改弧度；SVG 解析边界转换 |
| `core/src/geometry2d/svg-ellipse.ts` | `normalizeEllipseRadii(rotation)`、`makeEllipseArcFromSvgParams(rotationAngleDeg)` | 按度 | 公开入口改弧度；SVG 属性解析处转换 |
| `mesh/src/mesh-ns/index.ts`、`mesh/src/mesh/transform.ts` | `cad_mesh.rotate([rx,ry,rz])`、`rotate_euler` | 按度 | 欧拉角改弧度，与 `cad.rotate` 一致 |
| `mesh/src/mesh/primitives.ts`、`core/src/shape/types.ts` | `meshPrimitives.wedge({ angle })` | mesh 路径乘 `π/180`，BREP 路径直接用 | 统一弧度，删 mesh 转换 |
| `mesh/src/mesh/knurl/mapping.ts`、`KnurlGenerator.ts`、`displacement.ts` | `rotation`、`capAngle`、`bottomAngleLimit`、`topAngleLimit` | 按度换算，且注释自相矛盾 | 全部改弧度并删矛盾注释 |
| `mesh/src/extra/mesh/fai_split.ts` | `SplitWithParamsInput.inPlaneAngle`、欧拉角入口 | 按度 | 公开入口改弧度 |
| `mesh/src/boolean/csg-core.ts`、`joinery-shapes.ts` | 楔形/燕尾榫/榫头 `angleDeg` | 按度 | 改弧度并同步调用方与测试 |
| `sheetmetal/src/types.ts`、`authorFns.ts`、`api.ts`、`allowanceFns.ts`、`bendTableFns.ts`、`hemFns.ts`、`polygonFns.ts` | `BendFeature.angleDeg`、`FlangeFeature.angleDeg`、`angleDeg` 输入、`rotationDeg`、折弯表与 foreign unfold 角字段 | 公开特征与 API 整套按度 | 字段改 `angle`/`sweepAngle`（弧度）；外部折弯表按表头单位在解析适配器转换 |
| `faijs-gears/src/profile.ts` | 齿轮参数 `pressure_angle`、`helix_angle`、`twist_angle`、`cone_angle`、`lead_angle` | 公开输入按度，几何输出 `a0/helixAngle` 等按弧度 | 公开输入全部改弧度；Python 回归夹具适配器按度转换 |
| `faijs-gears/src/pairs.ts`、`crossed_pair.ts` | `BevelGearPairParams.axis_angle`、`PinionPlacement.axisAngleDeg`、`shaft_angle`、`gear1_helix_angle` | 按度 | 改弧度；`axisAngleDeg` 改 `axisAngle` |
| `faijs-fasteners/src/chain.ts`、`nut.ts`、`sprocket.ts`、`thread.ts`、`recess.ts` | 公开：`placeSprocket(rotationDeg)`、`polarArrayLocations(startAngleDeg,endAngleDeg)`、`isoThreadDimensions().threadAngle`；包内：`toothArcsForProbe(thetaDeg)`、`taperDeg` | 按度 | 公开入口/返回值改弧度；内部统一弧度，OCCT `draftPrism` 适配层再转度 |
| `cam/src/types.ts` | `includedAngleDeg` | 按度 | 改 `includedAngle`（弧度） |

### 2.2 `x * DEGREE` / `x * RADIAN` 写法审计（必须退役）

| 位置 | 当前机制或用法 | 整改目标 |
| --- | --- | --- |
| `core/src/units.ts` | `ScriptAngleUnit.valueOf()` 与 `makeAngleUnit` 给 `DEGREE/RADIAN` 挂了数值因子，`59 * DEGREE` 靠对象强制转换生效 | 移除 `valueOf` 兼容因子；函数对象不再有数值语义 |
| `core/src/lang/unit-wrap.ts` | `applyUnitWraps` 把裸数字包成 `(<源>) * DEGREE` / `(<源>) * RADIAN` | 改为调用形式 `DEGREE(<源>)` / `RADIAN(<源>)`；`setUnits({angle:'degree'})` 默认度路径整体退役 |
| `core/src/cad-runtime/runtime.ts` | 注释与全局注册说明提及 `59 * DEGREE` 经 `valueOf` 生效 | 更新说明；确保运行时对旧乘法写法给出清晰错误而非静默 NaN |
| `core/src/lang/metadata-extractor.ts` | `toDegrees` 报错提示 `* DEGREE`；注释多处推荐 `x * DEGREE` | 全部改为只推荐 `DEGREE(x)`；静态层识别 `... * DEGREE` / `... * RADIAN` 并报统一退役错误 |
| `core/src/api/profile.ts`、`replicate.ts`、`revolve.ts`、`wire-from-edges.ts`、`boolean-op/index.ts` | JSDoc 示例与错误提示仍写 `0 * DEGREE`、`36 * DEGREE`、`90 * DEGREE`、`1 * DEGREE` | 全部改为 `DEGREE(x)` |
| `core/src/api/fai.ts`、`core/test/**`、`packages/tests/**` | 测试与示例脚本大量使用 `x * DEGREE` | 全量改为 `DEGREE(x)`；补退役写法负向测试 |
| `docs/api-contract.md/.zh.md`、`op-index.md/.zh.md`、`sketch-contract.md/.zh.md`、`ops-api-inventory*.md` 及 `.i18n.yaml` | 文档仍把 `x * DEGREE` 列为兼容写法，且多处写“角度用度” | 只保留 `DEGREE(x)`；删除“旧兼容写法”表述；同步 i18n 记录 |
| `faijs-step` 脚本、SKILL、文档与测试夹具 | 扫描到约 599 行 / 136 文件使用 `* DEGREE`，还不含归档产物外的 library 脚本 | 随 faijs 版本迁移为 `DEGREE(x)`；展示层仍可用 `toDegrees` |
| 仓库级统计（本次扫描） | faijs 非 plans 源/文档约 251 行 / 83 文件；`faijs-step` 约 599 行 / 136 文件 | 列作迁移批次与验收统计基线 |

### 2.3 文档与注释冲突

| 位置 | 现状 | 整改目标 |
| --- | --- | --- |
| `docs/api-contract.md` / `.zh.md` R-5 与 §“角度输入” | 主契约是弧度，但同文保留 `x * DEGREE` 兼容写法与 `setUnits({angle:'degree'})` 迁移桥 | 只表述 `DEGREE(x)`；删除乘法写法与默认度桥 |
| `docs/op-index.md` / `.zh.md` 第 12 行 | 写“角度一律弧度”，又列兼容形式 `90 * DEGREE` | 删除兼容形式说明 |
| `docs/sketch-contract.md` / `.zh.md` §2 | 写 `x * DEGREE` 兼容，且写“Legacy `*Deg` 输出字段保留为度” | 按全弧度契约重写，删除 legacy 度输出口径 |
| `docs/compatibility.md` / `.zh.md` 第 104 行 | 把装配约束 `angle` 为度解释为历史例外 | 整改后删除该例外 |
| `AGENTS.md` 第 83 行、`packages/core/src/shape/types.ts` 顶部、`packages/mesh/src/mesh/index.ts` 顶部 | 写“角度用度” | 改为“角度弧度” |
| `packages/core/src/geometry2d/adapt.ts` | 报错写 `sweepAngle <= 360 degrees`，实际值弧度 | 改为 `<= 2π radians` |
| `docs/ops-api-inventory.md/.zh.md` | 由源码生成，含 `bandProfiles` 角度为度等旧文案 | 随源码重跑 `gen-ops-api-inventory` |
| `docs/plans/2026-12-18-step-reverse-python-to-faijs-plan.md`、`2026-12-19-*` | 历史 D3 与保留 `*Deg` 的决定 | 不修改历史方案正文；由本计划声明作废，新实现不得引用为现行契约 |

### 2.4 边界白名单

- 外部文件格式：`core/src/brep/dxf/dxf-import.ts`、STEP/DXF/3MF/PMI 解析与导出；仅在读写边界转换。
- 内核适配器：`core/src/occt-kernel/*`、`smlib-kernel/*`、`brepkit-kernel/*`、`smlib/*`；仅在调用原生度接口时转换。
- 显示与报告文本：`toDegrees(rad)` 返回度数仅用于人类可读文本、日志、格式输出；不得进入角度槽或公开数值字段。
- 兼容检查脚本可以统计旧写法，但不得把 `* DEGREE` 作为运行时能力保留。

## §3 调用方可见变更

| 接口/数据 | 变更后形态 |
| --- | --- |
| 脚本按度写法 | 只写 `DEGREE(90)`；`90 * DEGREE` 静态报错并给迁移提示；`90 * RADIAN` 同样退役 |
| `cad.setUnits` | 不再接受 `{ angle: 'degree' }`；角度默认与唯一输入单位均为弧度 |
| `cad.bandProfiles` | 弧段字段 `startAngle/endAngle`（弧度），无 `angleUnit:'deg'` |
| `cad.sections` | 弧段 `startAngle/endAngle/sweepAngle`（弧度），派生端点/中点/扫角全部弧度；删 `angleUnit:'deg'` |
| `fai.polar` / `fai.polygonRing` | 角度参数为弧度 |
| `cad.assembly` | 约束角、关节自由度/驱动值均弧度；`parallel/perpendicular` 用 0/π |
| STEP 取证/比较报告 | `analyzeStepGeometry` 用 `*_rad`；`diffStepSections` 用 `sweepAngle`；`compareStepBuffers` 用 `twistAngle` |
| `Shape.transform.rotate` / `WedgeParams` | 角度弧度；BREP 与 mesh 的 `wedge` 同参数同结果 |
| `geometry2d` | `rotate`、`BaseSketcher2d`、`svg-ellipse` 全弧度 |
| `cad_mesh` 与 mesh 包 | `rotate`、`rotate_euler`、`wedge`、`knurl` 参数、`fai_split`、CSG/榫头角全弧度 |
| `sheetmetal` / `faijs-gears` / `faijs-fasteners` / `cam` | 公开输入、特征数据、返回角度全弧度，公开类型无 `*Deg` |
| 旧字段/旧写法 | 找不到 `startDeg`/`a1/a2` 等旧字段时立即失败；`x * DEGREE` 在检查/运行阶段给出明确错误，不静默产生 NaN |

## §4 工作包

### WP-1 契约、文档与语法门禁（P0）

1. 更新 `AGENTS.md`、`api-contract`、`sketch-contract`、`op-index`、`compatibility`、`ops-api-inventory` 及全部 `.zh.md`/`.i18n.yaml`，删除“角度用度”“Legacy `*Deg` 字段”“`x * DEGREE` 兼容写法”“`setUnits({angle:'degree'})`”表述。
2. 更新 `units.ts`：`ScriptAngleUnit` 去掉 `valueOf`，`DEGREE/RADIAN` 仅保留调用语义。
3. 更新 `unit-wrap.ts`：角度包装改 `DEGREE(<源>)` / `RADIAN(<源>)`；`setUnits` 默认度分支移除或报错。
4. 更新 `metadata-extractor.ts`：静态识别 `BinaryExpression('*')` 且右/左为 `DEGREE`/`RADIAN` 标识符的写法，报 `E_LEGACY_ANGLE_MULTIPLY`，提示改为 `DEGREE(x)` / 直接弧度。
5. 修正 `curve-sketch` 内部 `*Deg` 命名、`geometry2d/adapt.ts` 报错文案。
6. 重跑 `npm run gen:surface`、`npm run gen-ops-api-inventory`。

验收：静态负向用例 `cad.wedge(..., 45 * DEGREE, ...)` 在 check/execute 阶段显式报错且不执行；`DEGREE(45)` 正常；`toDegrees(...)` 进角度槽仍报 `E_DIM_MISMATCH`。

### WP-2 core 公开角度字段整改（P0）

1. `bandProfiles`：`a1/a2` → `startAngle/endAngle` 弧度，删 `angleUnit:'deg'`，改 `summary`、`band_checks` 文案、类型和测试。
2. `sections`：`startDeg/endDeg/sweepDeg` → `startAngle/endAngle/sweepAngle` 弧度，删 `angleUnit:'deg'`；改 `profile-from-rings.ts` 直接吃弧度；改 wireframe diff/report。
3. `fai.polar` / `fai.polygonRing` 改弧度，改 `profile-construct.ts` JSDoc 与示例。
4. `cad.assembly`：公开约束/关节值/驱动值/初始值改弧度；`parallel/perpendicular` 改 0/π；内部求解器只在入口转换一次。
5. PMI、`Shape.transform.rotate`、`WedgeParams` 注释与 BREP 语义统一弧度。
6. `deriveNormals`/`creased-normals` 改 `creaseAngle` 弧度。
7. `analyzeStepGeometry`（`*_rad`）、`trimmed-curves`、`section-wireframe-diff`、`step-compare`（`twistAngle`）及所有 `format*Report`/CLI 输出改弧度，文本展示自行 `toDegrees`。

验收：现有 sketch 角度测试通过；`bandProfiles`/`sections` 端点、中点、扫角、area 与解析几何一致；`fai.polar(0,0,10,Math.PI/2)` 得 `(0,10)`；装配用 `Math.PI/2` 与旧 `90` 结果等价；STEP 报告字段均为弧度。

### WP-3 geometry2d 与 mesh/`cad_mesh`（P0/P1）

1. `Blueprint/Blueprints/CompoundBlueprint.rotate`、`BaseSketcher2d`、`svg-ellipse` 公开入口改弧度；SVG 字符串解析边界转换。
2. `meshPrimitives.wedge` 删除 `π/180`，与 BREP `WedgeParams` 同为弧度。
3. `rotate_euler`、`cad_mesh.rotate` 改弧度并改 JSDoc/示例。
4. knurl 的 `rotation/capAngle/bottomAngleLimit/topAngleLimit` 与 `MappingSettings` 改弧度，删除矛盾注释。
5. `fai_split` 欧拉角与 `inPlaneAngle` 改弧度。
6. `csg-core`、`joinery-shapes` 的楔形/榫头角改弧度。

验收：同一角度用 `cad.rotate`、`cad_mesh.rotate`、`rotate_euler`、`Blueprint.rotate` 得到一致朝向；同一 `WedgeParams.angle` 下 BREP 与 mesh bbox 一致；knurl 示例与旧度输入结果按 `π/180` 等价。

### WP-4 领域库整改（P1）

1. `sheetmetal`：所有公开特征/参数/返回值改弧度；折弯表、foreign unfold、hem、polygon、`bendAllowance`、`authorPart` 全链路统一；外部表格解析器按表头单位转换。
2. `faijs-gears`：所有公开角参数改弧度；Python 回归夹具适配器按度转换；`PinionPlacement.axisAngle`；检查输出几何量仍为弧度。
3. `faijs-fasteners`：公开 `placeSprocket`、`polarArrayLocations`、`isoThreadDimensions().threadAngle` 及包内工具改弧度；OCCT `draftPrism` 适配点集中转换。
4. `cam`：`includedAngleDeg` → `includedAngle` 弧度。

验收：各库“新弧度输入 vs 旧度输入”等价回归通过；公开类型检查无 `*Deg` 字段；代表样例几何/展开/刀路不变。

### WP-5 全仓脚本、测试与下游迁移（P1）

1. 替换 faijs 仓库内所有 `x * DEGREE` / `x * RADIAN` 示例与测试为 `DEGREE(x)` / 直接弧度（基线约 251 行 / 83 文件，排除 plans）。
2. 迁移 `faijs-step`（基线约 599 行 / 136 文件）脚本、SKILL、文档与测试；展示层统一 `toDegrees`，数据层消费弧度。
3. 迁移 library 022–028 现有脚本中任何 `* DEGREE` 与旧角度字段读取；027 未完成临时脚本同样按新契约写。
4. 发布说明列为破坏性变更：旧 `*Deg` 字段删除、`x * DEGREE` 退役、`setUnits({angle:'degree'})` 退役。

验收：仓库级检索 `\*\s*(DEGREE|RADIAN)\b` 在非 plans 源/文档与 faijs-step 中归零（仅历史 plans 与 legacy 检测样例除外）；022/023/024/026/028 compare 仍 `EQUIVALENT`；027 已完成单件回归通过。

### WP-6 自动门禁与测试矩阵（P0/P1）

- 静态门禁：公开导出类型/JSDoc/op inventory/报告字段禁止 `*Deg` 角度名；文档非 plans 禁止“角度用度”“Legacy *Deg”；源码禁止 `x * DEGREE` 示例与测试。
- 行为测试：`DEGREE(x)`、`Math.PI` 表达式、裸弧度值三者可用；`x * DEGREE`、`x * RADIAN` 报统一错误；`toDegrees` 仅用于文本，不得进角度槽。
- 几何等价测试：所有整改 API 用旧度输入结果与新弧度输入结果按 `π/180` 精确对照。
- 文档同步：中英 standing docs、`.i18n.yaml`、生成 inventory 同步。

## §5 实施顺序

1. **M1**：WP-1 契约与语法门禁；先让旧写法显式失败、新写法唯一。
2. **M2**：WP-2 core 公开角度字段整改；同步更新 core 测试与报告格式。
3. **M3**：WP-3 geometry2d/mesh，再 WP-4 四个领域库。
4. **M4**：WP-5 faijs-step 与 library 脚本迁移；运行 022/023/024/026/028 与 027 已完成件回归。
5. **M5**：WP-6 门禁固化，生成文档与发布说明定稿。

## §6 风险与处理

- 旧脚本大量使用 `x * DEGREE`：通过静态 `E_LEGACY_ANGLE_MULTIPLY` 给出明确迁移建议，不静默产生 NaN；迁移批次按仓库统计推进。
- 同名换单位风险：所有 `*Deg` 字段必须改名，禁止保留同名只改数值单位。
- 外部格式与库参考数据：只在解析/适配边界转换；公开 API 永远弧度。
- `setUnits({angle:'degree'})` 退役影响旧脚本：不保留默认度入口，统一迁移到 `DEGREE(x)`。
- 生成文档漂移：`api/generated/**`、`ops-api-inventory*` 必须由生成器重跑，不手改。

## §7 最新决策与剩余字段清单（2026-12-20 修订，覆盖前文冲突）

### 7.1 已拍板

1. `x * DEGREE` / `x * RADIAN` 保留为兼容写法，`@deprecated`；不设静态阻断错误，不删除 `valueOf` 兼容；`setUnits({angle:'degree'})` 保留合法，包装源码改为 `DEGREE(<源>)`。
2. 显式 `Deg` 命名的输入保持度（唯一例外）；对象输入字段双写互斥（`angleDeg` ↔ `angleRad` 写法）；输出可同时给度与弧度等价字段。
3. 第三方库（`faijs-gears`、`sheetmetal`、`faijs-fasteners`、`cam`）不带 `Deg` 后缀的度字段改名加 `Deg` 并补互斥 `*Rad` 输入；**旧裸名直接删除，不保留别名、不按度兜底**；内部几何量保持弧度。`faijs-gears` 8 组字段按 §7.2 映射。本项目尚未大规模使用，允许破坏兼容性，由实施方同步修正仓库内全部受影响调用方/测试/脚本。
4. **绝不支持字段级默认度**：未标 `Deg`/`Rad` 的字段不得按度解释；改名后的字段只认新名。项目未大规模使用，破坏兼容可接受；所有受影响客户代码（仓库内脚本、测试、夹具、示例、下游调用）由本次实施一并修正。

### 7.2 `faijs-gears` 字段映射（依据 cq_gears：公开输入度、内部弧度）

| 原裸名 | 显式度字段 | 互斥弧度字段 |
|---|---|---|
| `pressure_angle` | `pressure_angle_deg` | `pressure_angle_rad` |
| `helix_angle` | `helix_angle_deg` | `helix_angle_rad` |
| `twist_angle` | `twist_angle_deg` | `twist_angle_rad` |
| `axis_angle` | `axis_angle_deg` | `axis_angle_rad` |
| `shaft_angle` | `shaft_angle_deg` | `shaft_angle_rad` |
| `gear1_helix_angle` | `gear1_helix_angle_deg` | `gear1_helix_angle_rad` |
| `cone_angle` | `cone_angle_deg` | `cone_angle_rad` |
| `lead_angle` | `lead_angle_deg` | `lead_angle_rad` |

未填时使用标准默认值（压力角 20°、螺旋角 0°、轴交角 90° 等），内部归一为弧度；`_deg` 与 `_rad` 同时填写报单位冲突错误。

### 7.3 core + mesh 剩余字段（去掉显式 Deg 与第三方库后）

按“独立逻辑字段”计 **21 个**（core 16 个 + mesh 6 个，`flapsAngle` 跨 core/mesh 共享计 1 个）；按类型声明处数计 **40 处**（core 30 处、mesh 10 处）。位置参数 8 个接口另计。

**core（16 个逻辑字段）**

| 逻辑字段 | 涉及声明/位置 | 处理 |
|---|---|---|
| `rotate.angle` | `shape/types.ts` `Shape.transform.rotate`、`shape/mesh-shape.ts` `MeshTransform.rotate`、`assembly/solvers/assembly-tree.ts` `AssemblyNode`/`AssemblyNodeOptions`、`api/internal/export-members.ts` `ExportTransform`、`brep/export/export-model.ts` `ExportEntry`、`brep/export/transform12.ts` `NodeTransform`（共 7 处） | 改为显式 `angleDeg` + 互斥 `angleRad` 双输入；**删除旧 `angle` 字段，不兜底**；输出/存储可同时保留两者；内部统一弧度 |
| `WedgeParams.angle` | `shape/types.ts` | 改为 `angleDeg` / `angleRad` 互斥并删除旧 `angle` 字段，BREP 与 mesh 同口径 |
| `AngleConstraint.value` | `api/assembly/types.ts` | 改为 `valueDeg` / `valueRad` 互斥并删除旧 `value` 字段，求解器内部弧度 |
| `JointOptions.min/max/value` | `api/assembly/solvers/joints-kinematics.ts`（另 `Joint`、`JointDOF` 镜像输出） | 角度自由度用 `minDeg/maxDeg/valueDeg` + `*Rad` 互斥；默认 `±180` 改 `±π` 语义；`parallel/perpendicular` 内部用 0/π |
| `CylindricalOptions.rotation`、`PlanarOptions.rotation`、`SphericalOptions.x/y/z` | `joints-kinematics.ts` | 旋转自由度选项按上一条成对字段处理（5 处字段声明） |
| `PmiDimension.nominal/upperTolerance/lowerTolerance` | `api/pmi/types.ts`（`dimType` 为角度类时） | 角度尺寸改 `nominalDeg/nominalRad` 等互斥（或输出双字段），线性尺寸不变；STEP 边界转换 |
| `PmiPilotHole.drillPointAngle` | `api/pmi/types.ts` | 改 `drillPointAngleDeg` + `drillPointAngleRad` |
| `flapsAngle`（core 侧 3 处） | `shape/types.ts` `DovetailSplitParams.groove`、`api/brep-operations/joinery-brep.ts` `GrooveParams`、`cad-runtime/csg-port-types.ts` `DovetailGrooveParams` | 与 mesh 统一（见下） |

**mesh（6 个逻辑字段，含共享 `flapsAngle`）**

| 逻辑字段 | 涉及声明/位置 | 处理 |
|---|---|---|
| `rotation` | `mesh/knurl/KnurlGenerator.ts` `KnurlParams`、`mesh/knurl/mapping.ts` `MappingSettings` | 改 `rotationDeg` + `rotationRad` 互斥 |
| `bottomAngleLimit` | `KnurlParams`、`mesh/knurl/displacement.ts` `DisplacementSettings` | 改 `bottomAngleLimitDeg` + `bottomAngleLimitRad` 互斥（默认 5° 转弧度常量） |
| `topAngleLimit` | `KnurlParams`、`DisplacementSettings` | 改 `topAngleLimitDeg` + `topAngleLimitRad` 互斥 |
| `capAngle` | `MappingSettings` | 改 `capAngleDeg` + `capAngleRad` 互斥（默认 20°） |
| `inPlaneAngle` | `extra/mesh/fai_split.ts` `SplitWithParamsInput` | 改 `inPlaneAngleDeg` + `inPlaneAngleRad` 互斥；修正当前按度传入 `computeBasisFromNormal`（该函数吃弧度）的错位 |
| `flapsAngle` | `fai_split.ts` `groove.flapsAngle`、`boolean/csg-core.ts` 匿名 `flapsAngle`（与 core 3 处共享） | 统一改 `flapsAngleDeg` + `flapsAngleRad` 互斥，全链路内部弧度（修正当前 mesh 度、BREP 弧度不一致） |

**位置参数另计（8 个接口）**：`BaseSketcher2d.polarLine(angle)`、`ellipseTo(rotation)`、`ellipse(rotation)`、`normalizeEllipseRadii(rotation)`、`computePlaneParams` 3 角、`computePlaneBasis` 3 角、`cad_mesh.rotate([rx,ry,rz])`、`rotate_euler(angles)`。这些没有对象字段可改名，后续按“对象重载/具名入口或现地改弧度”单独定案，不计入上面的 21。

**输出字段（不互斥，保留度并补弧度等价）**：`bandProfiles` `a1/a2`（当前 `angleUnit:'deg'`）、`trimmed-curves` `startAngle/endAngle`、`penAngle` getter，以及显式 `*Deg` 输出 `sections.startDeg/endDeg/sweepDeg`、`analyzeGeometry.*_deg`、`sweepDeg`、`twistAngleDeg`、`isoThreadDimensions().threadAngle` 等，均按“同时给两个”补 `*Rad`。
## 8. 2026-12-20 实施状态与未完成替换清单（严格核对）

### 已完成并已提交（未 push）
- `adafa72a`：core/mesh 主要字段、`faijs-gears` 8 组字段、fasteners `threadAngleRad`、相关测试调用点；`unit-wrap` 改 `DEGREE(...)`/`RADIAN(...)`；`resolveAnglePair`/`anglePairOutput` 落地。
- `5fee7eec`：PMI 角度尺寸 `nominalDeg/Rad`、公差双输入、`drillPointAngleDeg/Rad`、STEP 导入导出与 pmi-layer。
- `c2174d3d`：sheetmetal `JogSpec.angle` 删除，改 `angleDeg`/`angleRad` 互斥，`jogFns` 用 resolver，测试调用点迁移。
- `5e09b215`：`docs/api-contract.md` / `.zh.md` 对象双输入与兼容写法说明。

### 仍未完成的替换（继续开发必须逐项清零）
1. **sheetmetal 剩余公开角度字段未配 `angleRad` / 未统一 resolver**
   - `packages/sheetmetal/src/types.ts`：`BendFeature.angleDeg`(80)、`FlangeFeature.angleDeg`(95)、`CutoutSpec.angleDeg`(177)、`ProfileSegment` arc `angleDeg`(299)、`ContourFlangeFeature.angleDeg`(340)、`HemFeature.angleDeg`(451)、`JogFeature.angleDeg`(510/516)、`FlatPattern`/`BendReport`/`FoldRegion` 的 `angleDeg`(552/582/640) 等仍需逐个判定输入/输出；输入应改 `angleDeg`+`angleRad` 互斥并走 resolver，输出应补 `angleRad` 等价字段。
   - `authorFns.ts`、`contourFlangeFns.ts`、`cutoutFns.ts`、`allowanceFns.ts`、`api.ts`、`bendTableFns.ts`、`geometryOps.ts`、`foldFns.ts`、`tabFns.ts`、`unfoldFns.ts`、`foreignUnfoldFns.ts` 等内部调用方仍大量假定 `angleDeg` 为度，需要随字段改造逐一迁移并保证不重复 *π/180。
   - sheetmetal 测试（含 `hemjog.test.ts` 和其他 sheetmetal test）需补充 `angleRad` 用例与错误码断言；`hemjog.test.ts` 当前仍有 3 个 `singleSolid` 几何断言失败，需先复现基线/修复后再算通过。
2. **fasteners 剩余对象字段**
   - `JogSpec` 等无 `Deg` 后缀的对象字段按同一规则改名并配 `*Rad`（本次扫描 `src` 未发现 `JogSpec` 定义，但需继续核对 `packages/faijs-fasteners` 与测试/文档的 DTO）。
   - `thread.ts:464 threadAngle` 等非公开内部签名需判定；`isoThreadDimensions().threadAngle` 已补 `threadAngleRad`，其余显式 `*Deg` 位置参数（`placeSprocket(rotationDeg)`、`polarArrayLocations(startAngleDeg,endAngleDeg)`、`bendAllowance(angleDeg,...)`、`draftPrismFace(...,angleDeg)`、`toothArcsForProbe(thetaDeg)` 等）按“显式 Deg 例外”保留度，不再做双参。
3. **cam**
   - `packages/cam/src/types.ts` `includedAngleDeg?: number` 为显式 Deg 字段，按例外保留度输入；若纳入对象字段统一规则，需补互斥 `includedAngleRad` 并更新调用方/测试/文档（当前未做）。
4. **core 遗留检查项**
   - `packages/core/src/extra/ops/fai_split.ts` 的 op 参数名仍为 `grooveFlapsAngle`/`inPlaneAngle`（内部已按弧度消费），是否改名 `*Rad` 需与脚本 API/文档/生成清单一致后统一处理。
   - `fasteners` / `core` 中非公开 `rotationMatrix3x3` 已改为弧度；需核对所有测试/外部 import 无旧度语义调用。
   - 需复扫所有 `*.test.ts`、`examples/`、`packages/tests/` 中残留的旧字段名与显式 `* DEGREE`/度数对象字段用法。
5. **文档与生成物**
   - `docs/op-index*.md`、`docs/ops-api-inventory*.md`、`docs/sketch-contract*.md`、`docs/compatibility*.md`、`AGENTS.md` 等旧角度说明与生成清单仍待同步。
   - 需运行 `npm run doc-sync`、`npm run gen:ops-api-inventory`、`npm run gen:surface`（按仓库脚本）并确认生成物差异提交。
6. **验证与提交**
   - 未运行全量测试；已知 `packages/sheetmetal/test/hemjog.test.ts` 3 个 `singleSolid` 失败未清零。
   - 在全量测试、typecheck、doc-sync 全部通过前不得 push；当前 4 个提交仅本地。

### 2026-12-20 收口记录（上述 1–6 项已完成）
- **sheetmetal**：新增 `src/angles.ts`（`tryResolveAnglePair`/`angleRadOf`/`anglePair`）；`authorFns`、`contourFlangeFns`、`cutoutFns`、`jogFns`、`foldFns`、`unfoldFns`、`foreignUnfoldFns`、`hemFns`、`validateFns`、`dxfFns`、`miterFns`、`formFns`、`reliefFns`、`geometryOps` 等统一内部弧度；输入对象字段 `angleDeg`/`angleRad` 互斥，特征与输出（`BendFeature`/`FlangeFeature`/`JogFeature`/`FlatPattern.bendLines`/`BendReport.bends`）同时输出 `angleDeg` 与 `angleRad`；`hemjog` 等既有测试通过。
- **fasteners/cam**：`thread.ts` 内部 `threadAngle` 改名 `threadAngleDeg`，`plasticBottleThreadDimensions` 增补 `threadAnglesRad` 双输出；`cam/src/types.ts` 的 `CamCutterDefinition` 增补与 `includedAngleDeg` 互斥的 `includedAngleRad`。显式 `Deg` 位置参数按例外保留度语义。
- **core**：`fai_split` 的 `inPlaneAngle`/`grooveFlapsAngle` 保持 op 名与弧度消费（文档已注明按度写用 `DEGREE(...)`）；修复 `define-op.ts` 对普通对象数据产物取首字段作为 `outShape` 时把原始值当 WeakMap key 的问题（compat-e2e 暴露）。
- **文档与生成物**：`AGENTS.md`、`docs/{api-contract,compatibility,faq,library-dev-guide,op-index,sketch-contract}.md/.zh.md` 及 `.i18n.yaml`、`docs/ops-api-inventory.md/.zh.md`、`packages/core/src/api/api.d.ts`、`packages/core/src/api/generated/**` 已同步；`gen-ops-api-inventory`、`gen:surface`、`gen-api-dts`、双语配对记录已重跑。
- **验证**：根 `npm run typecheck` 通过；`@faicad/sheetmetal` 23 文件/236 测试通过（含 `test/angleDual.test.ts`）；`@faicad/cam` 10 文件/82 测试通过；fasteners `test/thread.test.ts` 36 测试通过；`packages/tests` 的 compat-e2e 12 文件/38 测试、`engine-compat/gears.test.ts` 与 `chamfer.test.ts` 通过。
- **已知未纳入本次改动**：`packages/tests/conformance/README.md` 预存在的 `verify-md-wrap`/双语配对失败；§9 父目录其他项目尚未改动；`packages/core/test` 内旧的 `x * DEGREE` 兼容测试保留。

## 9. 父目录 D:\Faicad 下其他 faijs* 项目兼容性核对（2026-12-20）

检查范围：`faijs_server`、`faijs-cadquery`、`faijs-freecad`、`faijs-head-check`、`faijs-openscad`、`faijs-step`（排除 `node_modules` / `dist` / `out` / 锁文件）。

### 未发现旧角度写法（暂无需修改）
- `faijs_server`：顶层扫描未命中旧角度模式。
- `faijs-head-check`：仅含 `node_modules`，无项目源码/文档可检查。

### 需要更新或复核的过时/不兼容点
1. **faijs-cadquery**
   - `src/sketch.ts:195-197` `rotateFace(..., angleDeg)` 仍以度参数并在内部 `* Math.PI/180`；需确认是否公开输入，按显式 Deg 例外保留或增加 Rad 双输入。
   - `src/workplane.ts:405/3395-3400/3638/3685`：注释仍写「angle-domain primitives take degrees」；`wire.angle`/`draftPrism(..., angleDeg)` 仍按度转弧度，需与新默认弧度口径核对并迁移。
   - `docs/cq-api-reference.md:185` 与 `docs/faijs-cadquery-architecture.md:282`：仍描述 `revolve(angleDegrees=360)`、gears `pressure_angle`/`helix_angle` 旧参数名，需更新为双输入/resolver 口径。
2. **faijs-freecad**
   - `src/to-fcstd/plan.ts:1678-1685/1852-1853/2419-2421`：`angleDeg` 为 FreeCAD `App::PropertyAngle` 输出转换中间量，需确认仅内部可保留，但若作为公开契约需改双输出。
   - `src/to-fcstd/to-fcstd.test.ts:243/249/409/496/551/697` 仍使用旧 `90 * DEGREE` / `cad.wedge({ angle: ... })` / `rotate_euler` 度数写法；`wedge.angle` 已删除，必须改 `angleDeg` 或 `angleRad`，并补双输入测试。
   - `docs/plans/2026-12-18-full-fcstd-conversion-plan.md:117`、`docs/plans/2026-12-19-faijs-to-fcstd-plan.md:656` 仍描述旧「脚本面角度基单位是度」与 `angleSlotToRadians` 数值启发式；需标注为历史方案或更新口径。
   - `scripts/p2r3-generate-fixtures.ts:90-119` 内部 `angleDeg` 转弧度可保留为显式命名例外，但需确认不依赖默认度 API。
3. **faijs-openscad**
   - `packages/ext/src/ops/revolve.ts:107-188/319-323/380`：内部 `angleDeg`/`options.angle ?? 360` 仍按度处理；须核对对外 `revolve` API 与 `cad.revolve` 弧度语义是否错位，若 options.angle 为公开对象字段应改 `angleDeg`/`angleRad` 互斥并修正默认 2π。
   - `docs/plans/2026-10-05-faijs-openscad-development-plan.md:128/188/790`：仍写「大部分其他 faijs 角度槽是度」「常规角度输出 `* DEGREE`」等过时说明，需更新。
4. **faijs-step**
   - `scripts/build_from_profiles.mjs:46/102`：生成脚本仍输出 `* DEGREE` 写法；虽兼容保留但应按 deprecated 口径尽量改 `DEGREE(x)`。
   - `scripts/README.md:116/192/214`：角度说明已部分更新，但 canonicalPose 字段只列 `twistAngleDeg`，需补 `twistAngleRad` 说明。
   - `scripts/test_fai_run_check.mjs:15` 含量纲不匹配测试字符串，复核是否仍符合新错误码/提示。
   - `docs/2026-12-18-STEP逆向31-35总结与faijs改进建议.md:52/57/60/113` 与 `docs/2026-12-20-library-022-028逆向阶段总结与faijs改进方案.md:450`：仍描述旧 `* DEGREE` 数值陷阱/「一并退役」旧口径；需标注历史或更新为兼容 `@deprecated` 口径。
5. **跨项目统一后续**
   - 上述项目还需在各自仓库中复扫 `*.test.ts` / `tests/` / `examples/` / `docs/` 的 `angleDeg`、`pressure_angle`、`helix_angle`、`setUnits`、`* DEGREE` 旧字段，并按各自可独立发布节奏修正调用方。
   - 其他 faijs* 目录后续若有新增，应纳入同一检查清单。
