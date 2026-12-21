# brepjs 4 个月更新分析与 faijs 移植评估

> 2026-12-21｜分析基线：`D:\Faicad\brepjs` 由 `18.164.0`（`8685273a`，2026-08-30）更新至 `20.32.2`（`ac67de1e`，2026-12-20），期间 498 个提交；`brepjs-sheetmetal` 由 `0.3.1` 更新至 `0.5.0`（2026-11-14 后无新功能提交）。

## §1 范围与方法

本分析基于 `D:\Faicad\brepjs` 更新后的 `CHANGELOG.md`、`packages/brepjs-sheetmetal` 源码与 CHANGELOG、以及 2026-08-31 以来的 git 提交记录，核对 brepjs 主包与钣金包的功能增量和修复，并对照 faijs 当前代码判断哪些内容可移植。

范围聚焦四项：brepjs 主包的重大能力更新、`brepjs-sheetmetal` 的功能更新、faijs 当前实现与上游的差距、可移植项及适配要点。

## §2 brepjs 主包主要能力更新

### 2.1 拓扑编辑与曲面建模

| 能力 | API / 位置 | 版本与日期 | 说明 |
| --- | --- | --- | --- |
| 平面/面拉伸 | `stretch(shape, at, distance)` | 20.32.0 / 12-08 | 沿平面或选中面拉伸实体，跨平面特征随动，端部特征尺寸不变 |
| 移动选中面 | `moveFaces(shape, faces, distance, options?)` | 20.31.0 / 12-07 | 沿法向移动面，相邻面自动延伸/修剪，切向链整体移动 |
| 去特征删面 | `removeFaces(shape, faces)` | 20.9.0 / 10-23 | 删除孔、凸台、圆角等面并由邻面封口，带 `REMOVE_FACES_INCOMPLETE` 完整性校验 |
| 圆角/倒角失败定位 | `metadata.failedEdges` | 20.10.0 / 10-23 | 失败时返回具体失败的边索引，而非只给 `FILLET_FAILED` |
| 圆角端部归零 | `fillet` 半径律 | 20.14.0 / 10-30 | 圆角半径可在边的一端渐变到 0 |
| 指定面测倒角 | 倒角 face history | 20.13.0 / 10-30 | 可相对给定面测倒角并保留面历史 |
| 圆角角点 G2 补面 | 圆角 corner 控制 | 20.21.0 / 11-12 | 角点可回退或补 G2 patch |
| 曲面连续性工具 | `blendSurface` / `matchSurface` / `fairSurface` | 20.20.0 / 11-12 | G1/G2 混接、边匹配、公差内光顺；实现依赖 brepkit 内核 |
| 导轨放样与端条件 | `loft(..., { rails, start, end, startPoint, endPoint })` | 20.19.0 / 11-12 | 支持导轨和端条件；依赖支持 guided loft 的内核 |
| N 边补面与面上铺线 | `fillNSided` / lay edges | 20.17.0 / 11-02 | 填充 N 边面、把边贴到面上（occt-wasm） |
| B 样条曲面精确构造 | poles + knots 构造 | 20.18.0 / 11-02 | 直接由控制点、节点构造 B 样条曲面（occt-wasm 5.15） |
| 主轴包围盒 | `principalBoundingBox(shape)` | 20.3.0 / 10-08 | 基于体积惯性主轴求包围盒，适用于斜置零件 |
| 拉伸面语义角色 | `extrude:start/end/side:*` | 20.4.0 / 10-09 | 拉伸面自动记录语义角色，便于稳定选面 |
| 零件参数声明 | `defineParams(defs)` | 20.28.0 / 11-16 | 零件声明可复用参数定义与校验 |

### 2.2 内核、布尔与性能

- `occt-wasm` 支持布尔选项与 n 路面历史追踪（`booleanOp`，20.1.0）；不相交多实体 compound 可作为单个布尔操作数（20.1.2）。
- `opencascade.js` 双操作数布尔构建改为缓存复用（20.0.1）。
- 二维布尔支持跨弧交点、拆分边、共享边和嵌套修正；二维偏移、反转、bounds 在 occt-wasm 上改为精确实现（20.12.x）。
- `occt-wasm` 与 `OcctKernel` 之间支持形状交换 adapter（10-28）。

### 2.3 IO 与数据交换

- STEP、IGES、STL 导入导出保留模型中的所有部件（`#2560`，20.13.1 / 10-29），不再只取首个部件。
- SVG 圆弧导入修正 sweep、large-arc 与椭圆形状（20.30.1）；STL、OBJ、3MF、SVG 按真实几何导入（20.12.8）。
- DXF 支持 R12 polyline 写出与读回（20.11.1）；`brep export --3dm` 支持按元素导出 Rhino 文件（20.11.0 前后续版本）。
- 文本增加 `setFallbackFont`，无字体文件也能生成文字实体（20.12.0 / 10-28）。

### 2.4 CSG、工具链与外围域

- CSG IR 新增 `Extension` 自定义节点，并补齐 shell、fillet、chamfer、color、profile、loft、sweep、extrude、revolve、path 等节点；`toJSON` 通过 `$ref` 保留 DAG 共享（20.x）。
- `brepjs-cad` CLI 增加 `--param` 改尺寸构建、`brep publish` 静态页、body 接触分类（touching/interfering/nested），以及 BIM session 的 agent 工具链。
- `brepjs-mesh2solid` / mesh2cad 新增从网格重建 B-rep 的分层能力：tier 0 基础转换、tier 1 解析面拟合、tier 2 特征程序与倒角/沉孔/多实体、tier 3 带噪扫描与修剪 B 样条面。
- `brepjs-bim` 与 `brepjs-families` 大量更新 IFC 语义、产品体归属、族映射、校验规则和文档/适配器入口拆分。

## §3 brepjs-sheetmetal 上游更新

`brepjs-sheetmetal` 从 0.3.1 到 0.5.0 只有 5 次功能提交（0.4.0 仅为依赖升级）：

| 版本 | 提交 | 类别 | 变更内容与行为影响 |
| --- | --- | --- | --- |
| 0.4.1 | `e6c3ee58` | 修复 | foreign unfold 的平板配对增加“面对面对峙”条件：除反平行与间距外，一个面的内部采样点投影必须落入另一面。修复 L 型支架在厚度接近或超过内圆角半径时端盖与相邻内面误配、展开面积偏小或整条法兰丢失 |
| 0.4.2 | `6e36139b` | 修复 | 真实 CAD 导出件展开三处修复：① 无配对平板按“同面积同周长的等效矩形”判断尺寸，解决合并 L 形侧面误报 `DETECTION_INCOMPLETE`；② `pairBends` 要求两圆柱半径差约为板厚且轴向区间有重叠，避免平行壁上等半径圆角误配成零长度折弯，退化轮廓返回 `DEGENERATE_LAYOUT`；③ `fitCylinder` 改为相对采样质心拟合，修复远离原点的零件拟合失败 |
| 0.4.3 | `75f4a4a1` | 修复 | `autoMiterCorner` 法向由“两条折弯轴之和”改为“两条向外方向的角平分线”，只修剪两条法兰端部，不再切掉零件一半，基板与折弯线保持完整 |
| 0.4.4 | `f7df4444` | 修复 | `buildFlangeFlat` 中 down 方向平板不再放在 `Z∈[-T,0]`，改为与 up 方向一样位于 `Z∈[0,T]`，仅旋转角符号相反，修复 down 法兰平板与折弯不连接 |
| 0.5.0 | `9b685b59` | 功能 | ① 新增 `addCutouts(part, specs)` 一次布尔切多个孔，`facade.cutouts` 与 Builder 同步暴露，`addCutout` 统一走 `punch`，任一 spec 校验失败则整批失败；② `hole` 用真实圆柱切削、`slot.round` 用真实圆弧（`threePointArc`），developed loop 仍为 48 段折线；③ 新增 `outlineBounds` 按圆心/半径算包围框，修复圆孔越界误报；④ `fold` 回放改为一次 `addCutouts`；⑤ foreign unfold 将贯穿平板的孔/圆弧柱面排除出折弯候选，并释放 `sharedEdges` 返回的临时句柄 |

上游 `brepjs-sheetmetal` 当前仍不提供沿边变宽/锥形法兰与面内局部折弯；`partial/offset` 法兰与四类 `hem`、`jog`、contour/lofted flange 均在 8 月版本已存在。

## §4 faijs 现状对照

| 能力/条目 | 上游最新状态 | faijs 当前状态 | 结论 |
| --- | --- | --- | --- |
| `autoMiterCorner` 法向 | 0.4.3 已修复 | `miterFns.ts` 仍是旧 `miterNormal(dirA, dirB)`（两条折弯轴之和） | 缺失，需移植 |
| down 法兰平板构造 | 0.4.4 已修复 | `authorFns.ts` 仍将 down 平板平移到 `-thickness` | 缺失，需移植 |
| foreign unfold 平板配对/圆柱拟合/退化保护/贯穿孔处理/句柄释放 | 0.4.1、0.4.2、0.5.0 已修复 | `foreignUnfoldFns.ts` 仍是 8 月实现：无 `facesOppose`，无等效矩形尺寸，`pairBends` 不检查半径差与轴向重叠，`fitCylinder` 用世界坐标，未处理贯穿孔柱面 | 缺失，需移植 |
| 批量冲孔 `addCutouts` | 0.5.0 新增 | 无 `addCutouts` / `cutouts` 入口，`fold` 仍逐个回放 `addCutout` | 缺失，可移植 |
| 真圆柱孔与真圆弧腰槽 | 0.5.0 实现 | `cutoutFns.ts` 所有孔槽都按折线顶点拉伸，圆孔/腰槽为多平面面片 | 缺失，可移植，改动面较大 |
| 角度字段口径 | brepjs 用 `angleDeg` | faijs 统一 `angleDeg` / `angleRad` 互斥，内部弧度，`angles.ts` 提供 `tryResolveAnglePair` | 移植时必须保留 faijs 口径 |
| 同步/异步模型 | brepjs sheetmetal 同步返回 `Result` | faijs 建模 op 为异步 `Promise<Shape>`，通过 `geometryOps.ts` 适配 | 移植时所有建模调用需 `await` 并保持异步签名 |
| 查询与释放 API | `measureDistance`、`vertex`、`getEdges`、`measureLength`、`DisposalScope` 等 | 存在等价能力但命名或导出不同（如 `distanceBetween`、`measureLength`）；未导出公开 `DisposalScope` | 需做薄适配或改用 faijs 现有句柄释放方式 |
| 变宽/锥形法兰 | 上游没有 | `FlangeSpec` 只有单一 `length` 与 `offset`/`width` | 无法靠同步上游获得，faijs 自研 |
| 面内局部折弯 | 上游没有 | 无该特征，现有 `contourFlange` 是沿边扫掠轮廓 | 无法靠同步上游获得，faijs 自研 |
| 卷曲 hem | 四类 `closed/open/teardrop/rolled` | 已同源具备；无任意总卷曲角与显式开口方向 | 先评估复用，缺口再扩展 |
| B 样条精确构造 | 20.18.0 提供 poles/knots 构造 | 已有 `cad.nurbsCurve` / `cad.nurbsSurface`，`faceDetails`/`edgeDetails` 可读同构参数 | 不需移植 |
| 多部件 STEP/IGES/STL | `#2560` 保留全部部件 | 多 solid STEP 导入截断已修复；导出装配往返仍需核对 | 只作行为核对参考，不直接复制 |
| `blendSurface` / `matchSurface` / `fairSurface` | 依赖 brepkit 内核 | faijs 使用 OCCT（brepkit 已退出支持） | 不能直接移植 |
| 导轨 `loft` 与端条件 | 依赖 guided loft 内核能力 | faijs 当前 OCCT 放样路径无对应选项 | 不直接移植，仅可参考选项设计 |

## §5 移植建议

### 5.1 优先移植到 faijs sheetmetal

| 优先级 | 内容 | 移植方式 | 风险与适配 |
| --- | --- | --- | --- |
| P0 | `autoMiterCorner` 修复 | 直接移植 `miterFns.ts` 的 `miterNormal` / `bendLineMid` 改动及对应测试 | 低风险，纯向量数学，同步函数结构一致 |
| P0 | down 法兰 `buildFlangeFlat` 修复 | 移植 `authorFns.ts` 的平板定位与旋转符号改动 | 低风险，需保留 faijs 的 `await translate/rotate` 形态 |
| P0 | foreign unfold 修复包（0.4.1 + 0.4.2 + 0.5.0 foreign 部分） | 移植 `facesOppose`、`inPlaneSize`、`isBendMate`、`fitCylinder` 质心化、退化段/轮廓保护、贯穿孔过滤与 `sharedEdges` 释放 | 中风险，需把 brepjs 查询名替换为 faijs 等价 API；同步查询路径可保持同步 |
| P1 | `addCutouts` 批量冲孔 | 移植 `punch`、`addCutouts`、facade/Builder 入口和 `fold` 批量回放；faijs 侧所有 op 加 `await`，工具用 `cutAll` 合并 | 中风险，校验失败原子性与 features 顺序需测试 |
| P1 | 真圆柱孔与真圆弧腰槽 | 按 `buildTool` 新分支用 faijs 圆柱/圆弧 op 替换折线拉伸，移植 `outlineBounds` 与 `obroundEdges` | 中高风险，涉及实体拓扑变化、`fold/unfold`/DXF 一致性与圆弧 op 适配；`angleDeg` 必须改走角度解析契约 |

### 5.2 可选评估的主包能力

| 内容 | 评估结论 |
| --- | --- |
| 多部件 STEP/IGES/STL 保留 | 检查 faijs `exportStep` 装配往返是否保持全部成员与元数据；只参考行为，不复制 brepjs 内核代码 |
| `principalBoundingBox` | 算法独立（体积惯性矩阵 + Jacobi 特征向量 + 旋转包围盒），若 faijs 暴露惯性查询可移植，服务测量与斜置件比较 |
| `removeFaces` | 若 faijs 的 OCCT 绑定暴露 `BRepAlgoAPI_Defeaturing` 可参考其验收规则；无绑定则不硬搬 |
| `stretch` / `moveFaces` / 高级圆角倒角 | 设计语义可参考，实现依赖 OCCT 对应建模 binding；作为独立能力评估，不纳入 sheetmetal 移植 |
| `fillNSided` / 面上铺线 | 可检查 OCCT 是否有等价 Filling/LayEdges 能力再决定；不阻塞当前计划 |
| `loft` 导轨与端条件 | brepjs 依赖 guided kernel；faijs 不能直接照搬代码，仅参考参数设计 |
| `blendSurface` / `matchSurface` / `fairSurface` | brepkit-only，当前 faijs 不可移植 |
| `defineParams` / CSG IR / `brepjs-cad` CLI / mesh2solid / BIM / families | 与 faijs 脚本建模库或 sheetmetal 目标重叠低，不建议纳入移植范围 |

### 5.3 移植通用适配清单

- 所有实体建模调用必须适配 faijs 的异步 op（`await`），不要引入同步假设。
- 角度输入保持 faijs 契约：`angleDeg` / `angleRad` 互斥，内部弧度，脚本按度写 `DEGREE(x)`；上游函数里直接读 `angleDeg` 的位置需改走 `tryResolveAnglePair`。
- 几何查询替换为 faijs 现有导出（如 `distanceBetween` 对应距离查询、`measureLength` 等），不要为了移植新增同义公开 API。
- 上游使用 `DisposalScope` 管理中间句柄的位置，改为 faijs 现有释放策略；若没有对应能力，明确作用域并在函数结束统一释放。
- 每项移植同时移植上游对应测试断言（foreign unfold 的多厚度 L/U/tray、远离原点圆柱、圆孔与腰槽用例），以现有 faijs 测试框架跑通。

## §6 结论

brepjs 4 个月的主要更新集中在拓扑编辑、曲面连续性、IO 多部件保留、CSG IR 与新域（mesh2solid/BIM/families），大多数依赖 brepkit/occt-wasm 或与 faijs 定位重叠，不能直接移植。

`brepjs-sheetmetal` 有 5 项实际增量：3 项纯 bugfix（miterCorner、down 法兰、foreign unfold 修复包）风险低收益直接，应优先同步；`addCutouts` 批量冲孔与真圆弧孔槽可显著改善孔系性能与几何保真，建议随后移植；上游没有变宽法兰与面内局部折弯，这两项仍需 faijs 自行设计实现。