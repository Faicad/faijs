# faijs sheetmetal 库开发计划

> 2026-12-21｜状态：方案（未实施）｜基线：faijs main `0822e9ca`（`@faicad/faijs 0.52.1`）｜相关上游分析：`docs/analysis/2026-12-21-brepjs-update-analysis-and-porting.md`。
> 来源：从 `docs/plans/2026-12-20-library-022-028-faijs-improvement-plan.md` 拆出的钣金部分。开工前先同步 gitcode main 并确认工作区干净；若基线后代码变化，以本计划的行为契约和上游 0.5.0 源码基准为准。

## §1 范围与决策

### 1.1 目标与硬边界

本计划面向 `@faicad/sheetmetal` 与 `packages/core` 的必要支撑改动，完成 brepjs-sheetmetal 0.4.1～0.5.0 的修复同步，并补齐 faijs 自研的变宽法兰、面内折弯、hem 应用约束与 i35 端到端验收。

本计划必须以 `D:\Faicad\brepjs` 的 `brepjs-sheetmetal 0.5.0`（仓库 HEAD `ac67de1e`，关键提交 `e6c3ee58`、`6e36139b`、`75f4a4a1`、`f7df4444`、`9b685b59`）为上游行为基准；faijs 与上游不同的地方只有异步建模调用、`angleDeg`/`angleRad` 互斥契约、现有 API 命名、现有句柄释放策略和本文明确写出的扩展。

所有新增或修改的公开 API 必须保持现有字段语义兼容：`FlangeSpec`、`HemSpec`、`CutoutSpec`、`AuthorSpec` 的既有字段不改名、不改含义；新增字段默认为缺省值，缺省时行为与现有版本一致。

本计划不引入 FreeCAD 或 FreeCAD_SheetMetal 运行时依赖，不复制其 LGPL 源码，不修改 BREP 引擎，不新增 GUI、草图文档对象或选面/选边交互模型；仅按本计划写明的几何契约实现无头库 API。

本计划明确不包含以下内容：折弯面上的孔槽（`holesOnBend`）、止于平面区域内部的自由端折弯线、`HemSpec` 字段扩展、`FlangeSpec` 与 `miter` 的变宽组合、FreeCAD 式任意草图轮廓法兰；这些能力不在本次验收范围内，不预留半成品入口。

### 1.2 已冻结的设计决策

- **D1（S-06）**：变宽法兰使用 `FlangeSpec.lengthEnd?: number`，`length` 是 `offset` 端深度，`lengthEnd` 是 `offset + width` 端深度，沿宽度线性变化；缺省 `lengthEnd` 等于 `length`；与 `miter` 组合时若 `lengthEnd !== length` 必须报错。
- **D2（S-07）**：面内折弯使用 `InPlaneBendSpec` 与 `addInPlaneBend(part, spec)`；折弯线由区域局部坐标的 `start`/`end` 确定其支撑直线，必须与区域多边形边界相交于恰好两个点并把区域分成两个正面积多边形；不支持和区域内部终止的自由端折弯线。
- **D3（S-08）**：不扩展 `HemSpec`；i35 的 90° 卷曲端按现有 `FlangeSpec` 表达：内半径 0.5 mm、板厚 0.25 mm，外半径由板厚自动得到 0.75 mm。
- **D4（S-09）**：i35 样件夹具入库为 `packages/sheetmetal/test/fixtures/i35.step`，来源于 `D:\Faicad\faijs-step\library\027.step` 的 0-based solid 35；自动化测试不得依赖仓库外路径。
- **D5（S-01～S-05）**：上游移植项的数值容差、判定顺序和错误行为以上游 0.5.0 对应源码与测试为准；faijs 只做异步、角度契约、命名和句柄释放适配。

## §2 现有能力与缺口

基线 `@faicad/faijs 0.52.1` 已具备：

- `cad.import_step(path, { assembly: true })` 导入 STEP 装配，`shape.meta.metadata['faijs:assembly']` / `['faijs:assemblyMembers']` 记录装配成员；`cad.faceDetails` / `cad.edgeDetails` 可读取 B 样条参数，`cad.nurbsCurve` / `cad.nurbsSurface` 可重建；`cad.exportStep` 已导出实体但未消费装配成员。
- `sheetmetal` 已具备 `authorPart` 基准、法兰、轮廓法兰、过渡法兰、`hem` 四类、`jog`、`cutout`（圆孔/腰槽/多边形）、`tab`、`form`、`miter`、`relief`、`validatePart`、`unfold`、`fold`、DXF、嵌套与报告。
- `sheetmetal` 当前 `FlangeSpec` 只有单一 `length` 与 `offset`/`width`；没有变宽/锥形法兰；没有平面区域内部控制折弯线；`cutoutFns` 的所有孔槽都离散成折线切削，圆孔和圆头腰槽会引入多面片而非真实圆柱/圆弧面；`foreignUnfoldFns` 缺少面对面对峙、等效矩形、圆柱配对约束、远离原点拟合、贯穿孔柱面和显式退化保护；`miterFns` 仍是两条折弯轴相加的旧法向；`buildFlangeFlat` 的 down 平板仍位于负厚度区间。

## §3 需求台账

| 编号 | 需求 | 优先级 / 验收口径 |
| --- | --- | --- |
| S-01 | `autoMiterCorner` 法向改为两条法兰向外方向的角平分线，只修剪两条法兰端部，基板与折弯线保持完整 | P0；移植上游 `75f4a4a1`，新增/通过 miter 回归 |
| S-02 | down 方向法兰平板与 up 方向一样位于 `Z∈[0,thickness]`，仅旋转角符号相反，修复法兰与折弯段不连接 | P0；移植上游 `f7df4444`，新增/通过 up/down 对拍 |
| S-03 | 外来件展开同步 0.4.1、0.4.2、0.5.0：面对面对峙配对、同面积同周长等效矩形与精确短边阈值、折弯半径差≈板厚且轴向重叠、圆柱相对质心拟合、退化保护、贯穿孔柱面过滤、临时句柄释放 | P0；按上游 `foreignUnfoldFns.ts` 与测试逐项对齐 |
| S-04 | 新增 `addCutouts(part, specs)` 批量冲孔，`addCutout` 统一走 `punch`，facade 与 Builder 同步暴露 `cutouts(specs)`，`fold` 回放改用批量入口 | P1；原子校验、顺序与默认行为与上游 0.5.0 一致 |
| S-05 | 圆孔使用真实圆柱切削，`slot.round` 使用真实圆弧切削；展开/DXF 环保持 48 段折线；越界校验按真实圆/圆弧/圆头腰槽外形计算；折弯面切孔不在本项 | P1；3D 拓扑含真实圆柱/圆弧面，2D 环保持折线 |
| S-06 | 变宽/锥形法兰：`FlangeSpec.lengthEnd?: number`，沿 `width` 线性变化；支持基板与父法兰、up/down、partial 偏移；`authorPart`、特征树、展开、`fold`、DXF、嵌套全部打通 | P1；解析几何、子特征与非法输入测试通过 |
| S-07 | 面内折弯：`InPlaneBendSpec` + `addInPlaneBend` + `AuthorSpec.localBends`，在平面区域内部沿边界到边界的折弯线拆成固定/运动两个子区域并写入特征树 | P1；解析几何、特征树、`fold`/`unfold`、DXF 与非法输入测试通过 |
| S-08 | hem 语义与 i35 90° 卷曲端：不扩展 `HemSpec`，现有四类 hem 语义不变；i35 90° 卷曲端用 `FlangeSpec`（内半径 0.5、外半径 0.75）建模并验证 | P1；S-09 中覆盖并记录无 hem 扩展 |
| S-09 | 027 i35 端到端验证：用 sheetmetal 特征树重建 i35 并与入库夹具 compare、`validatePart`、`unfold`、`fold`、DXF 全链路通过 | P1；自动化测试零失败，容差见 §7 |

## §4 接口与行为详设

### 4.1 S-01 / S-02 上游同步

S-01 移植 `miterFns.ts` 中 `miterNormal` 与 `bendLineMid` 的上游 0.4.3 实现：法向取两条法兰向外方向的角平分线，`autoMiterCorner` 只修剪两条法兰端部，基板与折弯线不参与修剪；保持现有 `MiterPlane` 结构与同步纯函数签名，不改公开导出名。

S-02 移植 `authorFns.ts` 中 `buildFlangeFlat` 的上游 0.4.4 实现：down 方向法兰平板与 up 方向同样放在 `Z∈[0,thickness]`，只有绕折弯轴的旋转方向相反；通过 `geometryOps.ts` 的异步 `translate`/`rotate` 适配，不引入同步调用。

### 4.2 S-03 / S-04 / S-05 上游移植

**S-03 外来件展开**以 `D:\Faicad\brepjs\packages\brepjs-sheetmetal\src\foreignUnfoldFns.ts` 的 `facesOppose`、`inPlaneSize`、`isBendMate`、`pairBends`、`fitCylinder`、`goesThroughFlat` 和 `sharedEdges` 释放逻辑为准，数值容差全部沿用上游常量，不在 faijs 另定阈值。`inPlaneSize` 的等效矩形为 `half = perimeter / 2`、`disc = half² − 4·area`、`short = disc > 0 ? (half − sqrt(disc)) / 2 : half / 2`、`long = half − short`；面积或任一周边长不可测时，取 `getBounds` 三轴跨度降序排列的前两项作为 `long`/`short`。平板配对必须同时满足反平行、间距等于检测厚度且在容差内、至少一侧的内部采样点投影落入另一面；折弯配对必须同时满足轴线点积绝对值 ≥ 0.99、轴线距离 ≤ 10·GEOM_TOL、半径差与板厚差 ≤ `thickness·0.5 + GEOM_TOL`、轴向重叠 > `GEOM_TOL`；无配对平板的 `DETECTION_INCOMPLETE` 警告按上游 `size.short > thickness·4` 判断，不再另设 `板厚×2` 规则；退化展开轮廓返回 `validationError('DEGENERATE_LAYOUT', ...)`。查询 API 使用 faijs 现有导出（`distanceBetween`、`measureLength`、`measureArea`、`getBounds` 等），不为移植新增同义公开 API；上游 `DisposalScope` 改为函数内 `try/finally` 释放临时句柄。

**S-04 批量冲孔**新增 `addCutouts(part, specs): Result<SheetMetalPart>` 并保持同步纯函数形态（返回新 part，不修改输入）；`addCutout(part, spec)` 统一调用 `punch(part, [spec], 'addCutout')`，`addCutouts` 调用 `punch(part, specs, 'addCutouts')`。`punch` 先检查 `part.solid === undefined` 返回 `validationError('NO_SOLID', ...)`，再对 `specs.length === 0` 直接 `ok(part)`；随后一次性遍历特征树解析区域、按 `specs` 顺序校验并构造所有刀具与 `CutoutFeature`；任一 spec 校验失败或最终实体被切成多体时返回错误且不追加任何 cutout、solid 保持输入值；成功时 `cutouts` 按 `specs` 顺序追加，一次 `cutAll` 切削，单 spec 时走 `cut`。`SheetMetalPartHandle` 与 `SheetMetalBuilder` 都暴露 `cutouts(specs: readonly CutoutSpec[])`，现有单数 `cutout(spec)` 保留；`fold` 回放一批 cutout 时调用 `addCutouts`。

**S-05 真圆弧孔槽**保持 `CutoutSpec` 字段不变：`hole` 的切削体改为以 `(x, y)` 为中心、半径 `diameter/2`、轴线为区域法向、长度 `thickness + 2·HAIR` 且从底面 `−HAIR` 处起始的真实圆柱；`slot.round === true` 按 `straight = max(length/2 − width/2, 0)` 生成两段真实圆弧（`threePointArc`）与两段直线（`straight > 0` 时），形成真实圆头腰槽；`length <= width` 时退化为直径 `width` 的真实圆，不再生成负直线或重复边；角度解析必须走 `tryResolveAnglePair`，支持 `angleDeg`/`angleRad` 互斥并统一转弧度，禁止沿用上游直接读 `angleDeg` 的写法。`outlineBounds` 对 `hole` 返回 `[x−r, x+r]×[y−r, y+r]`，对 `slot.round` 返回 `dx = |straight·cos(a)| + width/2`、`dy = |straight·sin(a)| + width/2` 的中心对称包围框，其余类型按折线点集取包围框；越界判定仍使用区域 `Extent` 与 `EPS`。展开与 DXF 的 `CutoutFeature.loop` 仍由 48 段圆/圆弧离散环生成，保持现有 2D 契约不变。所有区域只允许是平面区域 ID（`root`/`base`/`face-0` 或法兰 ID 或 S-07 产生的平面子区域 ID）；传入折弯面或未知 ID 返回 `UNKNOWN_REGION`。折弯面上的孔槽、`holesOnBend` 选项不在本项实现。

### 4.3 S-06 变宽法兰

公开类型变更：`FlangeSpec` 增加可选字段 `lengthEnd?: number`；`FlangeFeature` 增加必填记录字段 `lengthEnd: number`（缺省规格写入时等于 `length`）。语义：`span = width ?? (父边总长 − offset)`；对父边局部坐标 `u ∈ [0, span]`，法兰深度线性变化为 `L(u) = length + (lengthEnd − length)·(u / span)`；`length` 是 `offset` 端深度，`lengthEnd` 是 `offset + span` 端深度；`lengthEnd` 缺省时 `L(u) = length`，结果与现有矩形法兰逐项一致。

几何构造：折弯段仍是半径 `r`、转角 `angle`、轴向宽度 `span` 的圆柱面片，不随 `u` 改变半径或转角；法兰平板是平面梯形，局部平面内边界为 `(0,0) → (span,0) → (span,lengthEnd) → (0,length)`，沿法向拉伸 `thickness`；展开平板外边界为 `(0,0) → (span,0) → (span,BA+lengthEnd) → (0,BA+length)`，其中 `BA` 是现有折弯补偿算法对该法兰规则算出的展开长度；折弯线仍是距近端边 `BA` 的直线。

特征树与坐标系：区域的平面边界按上述四边形处理，不再假定所有区域都是 `uLen × vLen` 矩形；区域局部原点、`u` 轴（沿折弯边）和 `v` 轴（沿法兰延伸方向）不变，`v` 向最大范围由 `length`/`lengthEnd` 给出。每个平面区域在特征树中显式记录 `FlatSide -> { start, end, out }` 四条边映射：矩形区域按现有规则；变宽法兰的 `ymax` 指向斜远端边、`ymin` 指向近端边、`xmin`/`xmax` 指向两条侧边，边方向 `dir` 与边长度按实际顶点计算，`out` 是平面内垂直于 `dir` 且指向区域外侧的单位向量。`parentEdge` 从该映射取边；矩形区域的 `dir/out/length` 必须与现有实现逐项一致。子法兰、`hem`、`jog` 的 `offset/width` 沿映射边的实际长度解释；`cutout`、`tab`、`form` 的区域局部坐标仍为 `x` 沿 `u`、`y` 沿 `v`，越界判定改为点集是否落在区域内（梯形边界，边界含等号），不再使用 `[0,uLen]×[0,vLen]` 的矩形判定；允许在斜远端边上挂子法兰，子法兰的弯曲轴是那条斜边，宽度默认取该斜边长度。

校验与错误码：`lengthEnd` 非有限数或 `<= 0` 返回 `validationError('INVALID_LENGTH_END', ...)`；`span <= 0`、`offset < 0` 或 `offset + span > 父边长度` 沿用现有法兰范围校验错误；`lengthEnd !== length` 且同时给出 `miter` 时返回 `validationError('FLANGE_TAPER_MITER_CONFLICT', ...)`；`lengthEnd === length` 且给出 `miter` 时保持现有斜接行为；缺省 `lengthEnd` 不触发任何新校验失败。

展开、回放与导出：`featureTree`、`layoutTree`、`unfold`、`flatPatternToPolylines`、`flatPatternToDXF`、`nest`、`fold` 全部使用梯形边界与真实边长；`fold` 从平展输入重建时保留每个法兰的 `lengthEnd`；DXF 外轮廓为梯形折线，折弯线位置与矩形情况同公式；嵌套矩形包围盒按梯形实际顶点计算。

必测用例：`lengthEnd` 缺省/等于 `length` 与现有矩形用例结果一致；`length=2.847`、`lengthEnd=2.795` 的梯形法兰解析面积、体积、包围盒与展开轮廓；变宽法兰上 `up` 与 `down`；斜远端边挂子法兰；梯形区域内/外 cutout；`fold` 回放；`lengthEnd<=0`、与 `miter` 冲突、越界 span 的错误码断言。

### 4.4 S-07 面内折弯

公开类型与入口：新增导出接口 `InPlaneBendSpec` 与异步函数 `addInPlaneBend(part: SheetMetalPart, spec: InPlaneBendSpec): Promise<Result<SheetMetalPart>>`；`AuthorSpec` 增加可选字段 `localBends?: InPlaneBendSpec[]`；`SheetMetalPartHandle` 增加 `inPlaneBend(spec): Promise<SheetMetalPartHandle>`；`SheetMetalBuilder` 不新增方法，构建期通过 `AuthorSpec.localBends` 使用。`InPlaneBendSpec` 字段固定为：`id: string`（唯一，不得含 `::`）、`region: string`、`line: { start: [number, number]; end: [number, number] }`、互斥的 `angleDeg?: number` / `angleRad?: number`、`direction?: 'up' | 'down'`（默认 `'up'`）、`fixedSide?: 'left' | 'right'`（默认 `'left'`）、`rule: BendRule`。

折弯线规则：`line.start` 与 `line.end` 是目标区域局部坐标（原点在区域底面近角，`x` 沿 `u`、`y` 沿 `v`）中的两个不同点，二者只确定支撑直线；该直线必须与区域多边形边界相交于恰好两个不同点，并把区域分成两个面积均大于 `EPS` 的多边形。直线与边界重合、相切、经过区域顶点、交点多于两个、或任一侧面积为 0 时返回 `validationError('INVALID_BEND_LINE', ...)`；`start`/`end` 可以给在区域边界外或延长线上，实际折弯线取两个边界交点之间的线段，实际折弯宽度是该线段长度，不另设 `span` 参数。该版本不支持折弯线终止于区域内部；此类输入按 `INVALID_BEND_LINE` 拒绝，不生成 relief 或舌片。

保持侧与角度：沿 `start → end` 方向看，`fixedSide: 'left'` 表示满足 `cross(end−start, p−start) > 0` 的一侧保持不动，`'right'` 相反；默认 `'left'`。`angleDeg`/`angleRad` 必须二选一，角度范围 `(0, 180°]` / `(0, π]`，缺失、同时给出或越界返回 `validationError('INVALID_BEND_ANGLE', ...)`；`direction` 与 `authorPart` 的 up/down 定义一致，`rule` 必填并按其内半径与折弯规则计算 `BA`。

几何构造：在目标区域局部坐标系中，用边界交线把区域多边形切成固定多边形与运动多边形；固定多边形沿区域法向拉伸 `thickness` 保持不动；运动多边形先沿平面内垂直于折弯线、指向运动侧的单位方向平移 `BA`，再绕折弯轴旋转 `angle`，旋转轴位于区域底面上方 `thickness + r`（`up`）或下方 `r`（`down`）、方向沿边界交线，旋转符号与 `authorPart`/`buildArcBend` 的 up/down 约定完全一致；折弯面片用现有 `buildBendPatch` 生成，轴向覆盖边界交线全长、厚度为 `thickness`，与固定/运动实体融合；若目标区域在法兰上，上述构造在区域局部系完成后通过该区域的世界坐标系整体变换到零件空间。前向验证式：固定多边形面积 + `BA × 交线长度` + 运动多边形面积 等于展开后对应区域总面积（保留数值容差内的割线近似）。

特征树与入口约束：目标区域必须存在于当前特征树中且名称解析规则与 cutout 一致（`'base'`/`'face-0'` 解析到根区域），否则 `UNKNOWN_REGION`。调用时目标区域必须没有任何依附特征或子区域（子法兰、`hem`、`jog`、`cutout`、`tab`、`form`、`relief`、`miter` 中锚定到该区域的项，及已有 `localBend` 子区域），否则返回 `validationError('LOCAL_BEND_REGION_BUSY', ...)` 且不修改输入。成功后目标原区域 ID 从特征树移除，生成两个新平面区域 ID：`localBend::<id>::fixed` 与 `localBend::<id>::moving`，以及一个折弯记录 ID `localBend::<id>`；两个新区域各自记录 `FlatFrame`、多边形边界、`FlatSide -> { start, end, out }` 边映射和父折弯关系，`BendFeature.axisOrigin`/`axisDir` 记录世界坐标，`angleDeg`/`angleRad`、`direction`、`rule` 与现有折弯一致。新区域的边映射继承原区域被切分后各 `FlatSide` 剩余的唯一共线直线段；切出的折弯边不映射到任何 `FlatSide`；若某个 `FlatSide` 被切成零段或多段，后续在该侧挂接子法兰、`hem`、`jog`、`tab` 时返回 `validationError('INVALID_REGION_EDGE', ...)`，`cutout` 与 `form` 只受多边形包含判定约束。`AuthorSpec.localBends` 在构建完基板后、按数组顺序依次应用，数组元素可引用根区域或此前元素生成的 `localBend::<id>::fixed`/`::moving`；随后构建 `flanges` 时 `FlangeSpec.parent` 可直接引用这些新区域 ID。对已有零件调用 `addInPlaneBend` 时，新区域随后可正常挂载子法兰、`hem`、`cutout` 等特征。

展开、折叠与导出：特征树同时记录固定与运动两个平面节点及其折弯边；展开时固定多边形保持原位，运动多边形沿折弯法向平移 `BA`，展开边界为固定多边形 + `BA × 交线长度` 的折弯矩形带 + 运动多边形；折弯线 (`BendLine`) 使用两个边界交点展开后的对应线段；`fold` 按特征顺序回放 `localBends` 与后续特征，`partToFlatInput`/DXF 保留 `localBend::<id>` 折弯线；`flatPatternToPolylines`、嵌套、报告使用两个新区域和折弯带后的真实轮廓。

错误码汇总：`INVALID_BEND_LINE`、`INVALID_BEND_ANGLE`、`UNKNOWN_REGION`、`LOCAL_BEND_REGION_BUSY`、`INVALID_REGION_EDGE`；布尔运算或几何构造失败沿用 `kernelError` 的现有内核错误并保持输入 part 不变。

必测用例：根区域 90° 上折/下折，`fixedSide` 左/右各一例；解析 bbox/体积/展开面积；斜折弯线；在 `AuthorSpec.localBends` 中连续两次局部折弯并挂子法兰；在法兰上对无依附特征的区域执行局部折弯；各种 `INVALID_BEND_LINE`（相切、过顶点、共线、完全在外、面积为零）；`LOCAL_BEND_REGION_BUSY`、被切没的 `FlatSide` 触发 `INVALID_REGION_EDGE`；`fold`/`unfold` 往返与 DXF 折弯线断言。

### 4.5 S-08 hem 语义与 i35 卷曲端

不修改 `HemSpec` 的字段、默认值、类型和展开语义：`closed`/`open`/`teardrop`/`rolled` 继续保持现有几何和校验。i35 的 90° 卷曲端使用现有 `FlangeSpec`：在对应父边上设置 `angleDeg: 90`（或 `angleRad: π/2`）、`rule` 的内半径为 `0.5`，板厚 `0.25` 由零件 `thickness` 提供，生成的外表面半径应为 `0.5 + 0.25 = 0.75`。S-09 的 i35 测试必须包含该端的建模与包围盒/体积断言，以证明无需新增 hem 参数；若 i35 夹具检查发现该端不是 90° 折弯而是大于 180° 的卷边，则视为 S-08 夹具假设不成立，停止用例并回到设计评审，不得临时增加未冻结字段。

### 4.6 S-09 i35 端到端样件

夹具生成：使用 faijs 导入 `D:\Faicad\faijs-step\library\027.step`，按 0-based solid 顺序取第 35 个 solid（与 i35 编号对应，027 共 89 solids），单独导出为 `packages/sheetmetal/test/fixtures/i35.step` 入仓；同时在 `packages/sheetmetal/test/fixtures/README.md` 写明确切的提取脚本命令或脚本 `extract-i35.mjs`（从 027.step 读取并写出 i35.step），测试只读取入仓夹具，不读取仓库外路径。

参考建模：在 `packages/sheetmetal/test/i35.test.ts` 中用 `@faicad/sheetmetal` 公开 API 重建 i35，至少包含基板及底边两个 r0.2 半圆缺口、后侧 90° 折弯耳片（内半径 0.05、外半径 0.30）、左右 30° 小折钩、主弹臂 20° 折弯、2.847→2.795 的线性收窄梯形段、顶部 90° 卷曲端（内半径 0.5、外半径 0.75）；不得使用外部临时脚本或软链接替代。参考重建脚本随本计划一并入仓并在测试中直接调用。

验收：`validatePart` 返回零 error；`unfold` 成功返回非退化平展结果（不得返回 `DEGENERATE_LAYOUT`、`DETECTION_INCOMPLETE`）；`fold` 回放成功且展开-折叠-再展开的平展面积差 ≤ 1e-6 相对值；重建实体与 `i35.step` 使用仓库现有 compare 流程判定为 `EQUIVALENT`，且体积相对误差 ≤ 0.5%、包围盒各轴差 ≤ 0.05 mm；DXF 输出成功并包含预期折弯线数量；若参考件存在 B 样条过渡面导致超差，测试必须失败并输出差值，不得自动记作已知偏差放行。

## §5 工作包

| 工作包 | 包含需求 | 主要动作 | 验收 |
| --- | --- | --- | --- |
| WP-1 | S-01、S-02 | 移植 `miterFns.ts` 与 `authorFns.ts` 两处上游修复；补/迁上游断言 | 相关单测通过；`miter.test.ts`/`author.test.ts` 无回归 |
| WP-2 | S-03、S-04、S-05 | 按 §4.2 逐函数移植并适配异步、角度契约、查询命名和句柄释放；新增 `addCutouts`/`cutouts`；真实圆/圆弧刀具；更新 `fold` 回放 | 上游 foreign unfold、cutout 用例迁移后全过；3D 拓扑含真实圆柱/圆弧面，2D 环仍为 48 段 |
| WP-3 | S-06 | 扩展 `FlangeSpec`/`FlangeFeature` 与 `parentEdge`/`regionExtent`/`layoutTree`；实现梯形平面、斜远端边子特征、cutout 梯形越界；补错误码 | §4.3 必测用例全过；既有 rectangular 用例逐项不变 |
| WP-4 | S-07、S-08 | 新增 `InPlaneBendSpec`、`addInPlaneBend`、`AuthorSpec.localBends`、特征树双区域、展开/折叠/DXF；S-08 按 §4.5 不扩 hem 并在 i35 中验证 | §4.4 必测用例全过；hem 既有测试不变；i35 卷曲端断言通过 |
| WP-5 | S-09 | 提取 i35 夹具并入仓；编写 `i35.test.ts` 与参考重建；跑 compare、validate、unfold、fold、DXF | `npm test -w @faicad/sheetmetal` 与构建/类型检查全过；§4.6 指标达标 |

## §6 执行顺序与工期

先 WP-1，再 WP-2；WP-3 与 WP-2 可并行（WP-3 需先与 WP-2 对齐 `parentEdge`/`regionExtent` 的公共改动）；WP-4 依赖 WP-3 的平面区域多边形与特征树改动；WP-5 依赖 WP-1～WP-4。预计总工期 6～8 个开发工作日：WP-1 0.5 天，WP-2 1.5 天，WP-3 1.5 天，WP-4 2 天，WP-5 1.5 天。

## §7 验收矩阵与命令

| 范围 | 命令 | 通过标准 |
| --- | --- | --- |
| 构建 | `npm run build -w @faicad/sheetmetal` | 零错误 |
| 类型检查 | `npm run typecheck -w @faicad/sheetmetal` | 零错误 |
| 单元与集成 | `npm test -w @faicad/sheetmetal` | 全新用例与既有 `author`、`miter`、`cutout`、`foreignUnfold`、`fold`、`unfold2d`、`hemjog`、`dxf`、`nest` 全过 |
| S-03 专项 | `npx vitest run packages/sheetmetal/test/foreignUnfold.test.ts` | 上游迁移用例全过，覆盖 L/U/tray、远离原点圆柱、孔槽柱面、退化轮廓 |
| S-04/S-05 专项 | `npx vitest run packages/sheetmetal/test/cutout.test.ts packages/sheetmetal/test/fold.test.ts` | 批量原子性、顺序、真空数组、真实圆柱/圆弧、48 段展开环、越界断言全过 |
| S-06/S-07 专项 | `npx vitest run packages/sheetmetal/test/flangeTaper.test.ts packages/sheetmetal/test/inPlaneBend.test.ts` | §4.3/§4.4 全部必测用例通过 |
| S-09 专项 | `npx vitest run packages/sheetmetal/test/i35.test.ts` | §4.6 全部验收指标通过 |

## §8 风险与处理

- **S-06 坐标系泛化风险**：梯形区域会牵动 `parentEdge`、`regionExtent`、子法兰 frame、cutout 越界、梯形 developed outline 和嵌套包围盒，改动面比单纯加一个字段大；处理方式是先保持矩形路径逐项回归，再打开 `lengthEnd !== length` 分支，并对斜远端边单独做解析对拍。
- **S-07 特征树与实体重建风险**：拆分区域会产生两个新 ID 和一段折弯带，`fold` 回放和已有依赖特征必须按顺序重建；处理方式是以 `AuthorSpec.localBends` 为构建期唯一入口，强制 `LOCAL_BEND_REGION_BUSY` 约束，先做根区域与单折弯带的全链路测试，再做连续折弯和法兰上折弯。
- **S-03 查询 API 差异风险**：faijs 的 `distanceBetween`、`measureLength`、`measureArea`、`getBounds` 与 brepjs 返回结构不完全同形；处理方式是逐函数封装薄适配并以上游断言迁移为验收，不改变上游容差。
- **S-05 拓扑与展开一致性风险**：真实圆弧刀具会让 3D 圆柱/圆弧面数量与旧版多面片不同，但 2D 环必须继续 48 段折线；处理方式是对 3D 面类型、2D 环顶点数、`fold` 回放和 DXF 输出同时断言。
- **S-09 参考件残差风险**：i35 折弯段存在微小 B 样条过渡面，解析梯形可能与参考件局部面不一致；处理方式是先完成入仓夹具和数值基线再运行验收，超过 §4.6 公差即失败，不放宽为“已知偏差”。
- **测试与提交约束**：`tests/regression/cases` 只保留最新数据；提示词改动未经审核不得提交；本次改动与测试一起提交到 gitcode 远端 main，不单独提交文档。