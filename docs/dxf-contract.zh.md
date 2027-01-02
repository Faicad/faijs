# faijs DXF 契约

[English](dxf-contract.md) | 中文

> 定位：本文档记录 `dxf` 命名空间的契约 —— 不依赖内核的 2D DXF 文档模型、脚本面与库面、支持的 DXF 读写子集，以及错误与警告模型。
>
> 相关文档：
> - `docs/api-contract.md` —— 引擎与运行时契约、单位与错误约定
> - `docs/ops-api-inventory.md` —— 写 `.faijs` 代码的 API 手册（BREP 操作）

---

## 1. 命名空间与接口面

`dxf` 是由 `createRuntime` 注入的保留脚本绑定，独立于 `cad`。宿主不能覆盖它（`E_CAD_RESERVED`），它也不注册任何 BREP op：不进入 BREP 链，不消耗 occt/smlib wasm 资源。

实现位于 `packages/core/src/dxf/`，是纯 TypeScript，零内核、零 Node、零 wasm 依赖，可在浏览器 worker 与手机端 JS 引擎中运行。库侧子路径为 `@faicad/faijs/dxf`。

| 接口面 | 入口 | 输入 | 产物 |
|---|---|---|---|
| 脚本 | `dxf.new(version?)` | `'R12'`（默认）或 `'R2000'` | 空 `DxfDocument` |
| 脚本 | `dxf.readDXF(text, options?)` | DXF ASCII 文本或字节；`{ strict?, encoding? }` | `DxfDocument`，警告记录在 `doc.warnings` |
| 脚本 | `dxf.begin(opts?)` | `{ width?, height?, unit?, version? }` | `DxfBuilder` |
| 库 | `newDXF`、`readDXF`、`writeDXF`、`beginDrawing`、`createDxfNamespace` | 同参数 | 同产物 |

`dxf.begin` builder 是同一 `DxfDocument` 模型上的语法糖：各方法返回 `this`，`builder.document` 暴露底层文档，`builder.build()` 返回该文档。

## 2. 单位与属性

坐标单位为毫米。内存中的角度统一为弧度（`addArc` 起止角、`addText`/`addMText` 旋转角、椭圆参数），仅在 DXF 使用度的编解码边界转换为度。

`color` 为 ACI 索引（`0` BYBLOCK、`256` BYLAYER）；`trueColor` 为 24 位 RGB 整数；`lineweight` 为 1/100 mm 整数（`50` = 0.50 mm，`-1` BYLAYER，`-2` BYBLOCK，`-3` 默认）。实体默认值为 `layer: '0'`、`linetype: 'BYLAYER'`、`lineweight: -1`、`color: 256`。

`dxf.new()` 创建图层 `0` 与七种标准线型（GB/T 4457.4 / ISO 128 常用图案，单位 mm）：`CONTINUOUS`（`[]`）、`DASHED`（`[4, -2]`）、`HIDDEN`（`[2.5, -1.2]`）、`CENTER`（`[8, -1.5, 0, -1.5]`）、`DASHDOT`（`[4, -1.5, 0, -1.5]`）、`PHANTOM`（`[8, -1.5, 0, -1.5, 0, -1.5]`）、`DOT`（`[0, -2]`）。图案正值是实线段，负值是间隙，零是点。仍可通过 `doc.linetypes.add` 新增线型；`add` 与 builder `.layer(name, { pattern })` 都会替换已存在的图案。

## 3. 文档模型

| API | 行为 |
|---|---|
| `doc.dxfversion` / `doc.acadRelease` | 只读输出格式：`'AC1009'`/`'R12'` 或 `'AC1015'`/`'R2000'` |
| `doc.sourceAcadRelease` | 只读源 `$ACADVER`：读入时为 `AC1009`、`AC1015`、`AC1018`、`AC1021`、`AC1024`、`AC1027` 或 `AC1032`；新建文档等于输出格式 |
| `doc.header` | 头变量键去掉 `$` 前缀（例如 `doc.header.EXTMIN`）；默认 `INSUNITS: 4`、`LTSCALE: 1`、`MEASUREMENT: 1`；值为数字、字符串或数字数组 |
| `doc.layers` | `add(name, opts?)`、`get(name)`、`has(name)`、`list()`、`remove(name)`；图层 `0` 不可删除；`opts` 为 `{ color?, trueColor?, linetype?, lineweight?, plot?, off?, flags? }` |
| `doc.linetypes` | `add(name, { description?, pattern })`、`get(name)`、`has(name)`、`list()` |
| `doc.modelspace()` | 唯一模型空间布局，按创建顺序保存实体 |
| `doc.query(filter?)` | 对象过滤 `{ type?, layer?, linetype? }`（`type` 可为数组）或迷你表达式 `TYPE`、`*`、`TYPE[layer=="name"]`、`[linetype=="name"]` |
| `doc.bounds()` | `[minX, minY, maxX, maxY]`，空模型空间返回 `null` |
| `doc.toDXF()` | 按文档输出格式序列化后的 DXF ASCII 文本 |
| `doc.toJSON()` | 纯数据快照，`schema: 'faijs/dxf-document/1'`，含 `sourceAcadRelease` |

模型空间实体工厂：`addLine(start, end, attribs?)`、`addCircle(center, radius, attribs?)`、`addArc(center, radius, startAngle, endAngle, attribs?)`、`addEllipse(center, majorAxis, ratio, opts?)`、`addPoint(position, attribs?)`、`addPolyline(points, attribs?)`、`addLwPolyline(points, attribs?)`、`addSpline(input, attribs?)`、`addText(text, position, attribs?)`、`addMText(text, position, attribs?)`。

折线顶点为 `[x, y]`、`[x, y, bulge]` 或四项 `[x, y, bulge, z]`（第四项保留顶点 Z 坐标）；`addPolyline`/`addLwPolyline` 的 `attribs` 还接受 `{ closed?, elevation?, threeD? }`。工厂 `closed` 默认为 `false`。`addEllipse` 接收相对圆心的长轴矢量（不是端点）、`(0, 1]` 内的 `ratio` 以及 `{ startParam?, endParam?, extrusion? }`；默认 `0 .. 2π`、无显式拉伸方向。`addSpline` 接受控制点数组或 `{ controlPoints?, fitPoints?, degree?, knots?, weights?, closed? }`；控制点与拟合点独立保存，只有 `fitPoints`（至少 2 个）时 `controlPoints: []`。提供控制点且省略 `knots` 时生成夹持均匀节点向量。

`addText` 额外接受 `{ height?, rotation?, style?, halign?, valign? }`；`addMText` 接受 `{ height?, width?, rotation?, attachment?, style? }`，`width` 为参考矩形宽度（0 表示不限），`attachment` 为 1..9 的整数（默认 1）。MTEXT 文本按原始字符串保存并保留 `\P` 换行标记。

`attribs` 接受 `{ layer?, linetype?, lineweight?, color?, trueColor?, lineTypeScale?, invisible? }`。`layer` 必须已存在于图层表，`linetype` 必须已存在或为 `BYLAYER`/`BYBLOCK`，否则工厂抛出 `E_DXF_BAD_LAYER` / `E_DXF_BAD_LINETYPE`。所有工厂都会校验数值范围，非法输入抛出 `E_DXF_BAD_ARGS`。

实体的 `handle` 记录从文件读入时的源 DXF 句柄；它只是信息字段，写出时从不复用。

`doc.bounds()` 的折线包围盒由顶点加上每一段 bulge 圆弧的解析极值组成，包含闭合折线的收尾段。GOTCHA：DXF 的 bulge 为 `tan(sweep/4)`，正扫掠表示从顶点 `i` 到 `i + 1` 逆时针；从左到右的弦上正 bulge 向弦的下方凸出。`ELLIPSE` 包围盒使用参数方程的精确极值（含部分椭圆，不只是中心加轴端点盒）。`SPLINE` 包围盒取控制点凸包（存在拟合点时同时计入，为上界）。`TEXT` 与 `MTEXT` 使用近似 `0.7 × 高度 × 最长行长度` 并按文字旋转角旋转的盒。

builder 的 `.layer(name, { pattern })` 创建或更新由 `opts.linetype` 命名的线型，省略时使用图层名（大写），随后赋给该图层。已存在线型的 pattern 会被替换而不是忽略。

## 4. DXF 版本与编解码子集

读取接受 ASCII DXF 且 `$ACADVER` 为 `AC1009`（R12）、`AC1015`（R2000）、`AC1018`（R2004）、`AC1021`（R2007）、`AC1024`（R2010）、`AC1027`（R2013）或 `AC1032`（R2018）。高版本按同一实体子集读取并规范化到 R2000 文档模型（`doc.dxfversion === 'AC1015'`、`doc.acadRelease === 'R2000'`），原版本记录在 `doc.sourceAcadRelease`；写出只输出 R2000 子集（R12 文档输出 R12），不保留高版本专属对象。其他 `$ACADVER` 与二进制 DXF 输入抛出 `E_DXF_UNSUPPORTED_VERSION` / `E_DXF_BAD_SYNTAX`。`CLASSES`、`OBJECTS`、`BASES` 等不支持的段跳过且不导致失败。

支持的实体：`LINE`、`CIRCLE`、`ARC`、`ELLIPSE`、`POINT`、`POLYLINE`（含 `VERTEX`/`SEQEND`）、`LWPOLYLINE`、`SPLINE`、`TEXT`、`MTEXT` 以及 `INSERT`（读入时展开，见下）。`HATCH`、`DIMENSION`、`3DFACE`、`3DSOLID` 等未建模实体跳过并在 `doc.warnings` 中按出现次数记录 `DxfReadWarning`（实体类型、存在的句柄、行号）；`strict: true` 时抛出 `E_DXF_UNSUPPORTED_ENTITY`。

| 方面 | R12 输出（`AC1009`） | R2000 输出（`AC1015`） |
|---|---|---|
| 几何 | `LINE`、`CIRCLE`、`ARC`、`POINT`、`POLYLINE`、`TEXT` | 同左，另支持原生 `LWPOLYLINE`、`ELLIPSE`、`SPLINE`、`MTEXT` |
| 降级 | `LWPOLYLINE` 转 `POLYLINE`；`SPLINE` 采样为 `POLYLINE` 顶点；`ELLIPSE` 采样为 `POLYLINE`（整椭圆闭合、部分椭圆开放）；`MTEXT` 按 `\P` 拆为逐行 `TEXT`，后续行每次下移 `1.5 × height` | 支持的实体无降级 |
| 样式组码 | 不写 `370` 线宽、不写 `420` 真彩、不写图层 `290` 打印标志 | 写出 `370` 线宽、`420` 真彩与图层 `290` 打印标志 |
| 句柄 | 无 | 每次写出都从 `0x100` 起按确定性顺序重新生成；`$HANDSEED` 严格大于所有已输出句柄 |

R12 输出字节确定且无句柄。R2000 输出让表、块、实体与对象共用一条单调递增的句柄序列，因此源句柄与新加实体不会撞号。

头变量键去掉 `$` 前缀。读取时点/向量变量（组码 `10/20/30`、`11/21/31` 等）组装为 `[x, y, z]`（z 缺省为 `0`）；其他数值变量单值为标量、存在多个数值时为数组；字符串变量取首个值。写出时 `$EXTMIN` 与 `$EXTMAX` 在 `doc.header.EXTMIN` / `doc.header.EXTMAX` 为有效数字数组（至少 x、y，z 缺省 0）时按原值写出，优先级高于计算包围盒；各自缺失时独立回退到 `doc.bounds()`（z = 0，模型空间为空则省略）。R2000 另输出 `$HANDSEED`。

图层的 `off` 标志映射为组码 `62` 的符号：读取时负颜色得到 `off: true` 且 `color = abs(value)`，正值得到 `off: false`；写出时 `off: true` 输出 `-color`。R2000 中组码 `290` 映射为 `plot`（`0` = false，缺省或非 0 = true）；R12 没有组码 `290`，因此 `plot` 无法经 R12 往返保留。

折线闭合状态：读取时**缺少**组码 `70` 按 `closed: true` 处理（兼容历史导出器；GOTCHA：这与 DXF 默认开放不同）；显式 `70` 按 bit 0（`1` 闭合、`0` 开放）。R12 与 R2000 写出器对每条折线始终显式写 `70`。顶点 Z（组码 `30`）、POLYLINE 头部 elevation（组码 `30`）、LWPOLYLINE elevation（组码 `38`）与 3D 标志（组码 `70` bit 8，`AcDb3dPolyline`）读写均保留。

`SPLINE` 语义：`fitPoints` 绝不会被复制或当作 `controlPoints`。控制点样条读写控制数据（`72`、`73`、`40`、可选 `41`、`10/20/30`）；若同时存在拟合点，R2000 写出器会在同一实体中额外写拟合数据（`74`、`75`、`11/21/31`），保证两组数据都能往返。fit-only 样条读入为 `controlPoints: []` 并记 `E_DXF_SPLINE_FIT_ONLY` 警告，写出为 `72 = 0`、`73 = 0`、`74 = 拟合点数`、`75 = 1` 及 `11/21/31` 组。fit-only 样条的 `sampleSpline` 直接返回拟合点折线，`evalSpline` 在归一化参数上线性插值；控制点样条走 B 样条求值。读取时节点数不符会生成夹持均匀节点并记 `E_DXF_SPLINE_BAD_KNOTS`；权重长度不符或含非正值会丢弃权重并记 `E_DXF_SPLINE_BAD_WEIGHTS`。`70` bit 0 映射为 `closed`。

`INSERT`/`BLOCKS`：读取器收集块定义，并把顶层 `INSERT` 按源顺序展开为普通模型空间实体；不暴露 `doc.blocks`，写出也不重建 `BLOCKS`/`INSERT`。展开规则：

- 成员几何依次执行：减去块基点、按组码 `41`/`42` 缩放、按组码 `50` 逆时针旋转、按插入点 `10/20` 平移。成员自身的图层/线型/颜色属性保留，不继承 `INSERT` 的图层。
- 嵌套 `INSERT` 递归展开，带环检测与最大 8 层深度保护（环记 `E_DXF_INSERT_CYCLE`，超深记 `E_DXF_INSERT_DEPTH`）。缺失块记 `E_DXF_INSERT_MISSING_BLOCK`；空块与不支持成员记 `E_DXF_INSERT_UNSUPPORTED_MEMBER` / `E_DXF_UNSUPPORTED_ENTITY`；成功展开记 `E_DXF_INSERT_EXPANDED`。这些展开提示在 `strict` 下不会抛错；不支持实体（含块内不支持成员）仍会抛错。
- `MINSERT` 阵列数取组码 `70`/`71`（默认 1）、间距取 `44`/`45`；单元偏移 `(列 × 44, 行 × 45)` 随 `INSERT` 旋转但不缩放，重合放置会去重。
- 支持成员精确变换：`LINE`、`CIRCLE`、`ARC`、`ELLIPSE`、`LWPOLYLINE`、`POLYLINE`、`SPLINE`、`POINT`、`TEXT`、`MTEXT`。非均匀缩放下圆/圆弧精确变为椭圆/椭圆弧。相似变换下折线 bulge 保留（反射使其变号）；非相似变换下带 bulge 的段拆成精确的 `LINE`/`ELLIPSE`/`ARC`。
- 仅支持默认法向 `(0, 0, 1)`。实体或 `INSERT` 的非默认 OCS 跳过并记 `E_DXF_UNSUPPORTED_OCS`；`ELLIPSE` 的非默认 `extrusion` 保留在模型上并记同一警告，不变换其几何。
- 未引用块：顶层实体至少含一个 `INSERT` 时，未引用块定义跳过并记 `E_DXF_BLOCK_UNREFERENCED`；没有顶层 `INSERT` 的旧式纯块导出，按旧兼容策略直接展开非布局块成员并记 `E_DXF_BLOCK_UNREFERENCED`。布局块 `*Model_Space` / `*Paper_Space` 忽略且不告警。

读取会跳过不支持的实体并在 `doc.warnings` 中按出现次数记录 `DxfReadWarning`（实体类型、存在的句柄、行号）；`strict: true` 时改为抛出 `E_DXF_UNSUPPORTED_ENTITY`。被引用但缺失的图层或线型会自动按默认值补建（已知线型名使用标准图案）并记警告。字节输入经 `TextDecoder` 按 `options.encoding` 解码（默认 `utf-8`）；读取时解码 `\U+XXXX` 转义。AC1021+ 文件通常为 UTF-8；字符串输入按给定文本直接处理。TEXT 的对齐组码 `72`/`73` 映射为 `halign`/`valign`，对齐点写为位置。

## 5. 错误与警告模型

错误以 `FaijsError` 实例同步抛出，带机器可读的 `E_DXF_*` 错误码、以错误码为前缀的消息以及可选 hint。脚本运行时在语句边界把抛出的错误转为 `ExecutionResult.failedAt`。不使用 `Result` 返回包装：`readDXF` 直接返回 `DxfDocument`，可恢复的读取发现记录在 `doc.warnings` 的 `DxfReadWarning` 中（`code` 为 `DxfErrorCode` 值）。

| 错误码 | 触发或记录条件 |
|---|---|
| `E_DXF_BAD_SYNTAX` | 组码流格式错误、缺少值行、非法数字或结构损坏（消息含行号）；二进制 DXF 输入 |
| `E_DXF_UNSUPPORTED_VERSION` | 读取未知 `$ACADVER` 或 `new` 时传入不支持的版本 |
| `E_DXF_UNSUPPORTED_ENTITY` | `strict` 模式下遇到不支持的实体；顶点数少于 2 的 `POLYLINE`；块内不支持的实体（警告含块名，`strict` 下抛错）；没有可用点的 `SPLINE` |
| `E_DXF_UNSUPPORTED_GROUP` | 自动补建图层/线型与忽略内容时使用的警告码 |
| `E_DXF_UNSUPPORTED_OCS` | 实体或 `INSERT` 使用非默认拉伸方向/OCS 的警告（实体跳过） |
| `E_DXF_BAD_ARGS` | 非法坐标、半径、椭圆 ratio/长轴、attachment、degree、knots、weights、pattern 数值或查询表达式；写出没有可用数据的样条 |
| `E_DXF_BAD_LAYER` | 图层名为空/重复/未知，或尝试删除图层 `0` |
| `E_DXF_BAD_LINETYPE` | 缺少或非法线型定义，或引用了未知线型 |
| `E_DXF_SPLINE_BAD_KNOTS` | 警告：样条节点向量长度不符，已重新生成夹持均匀节点 |
| `E_DXF_SPLINE_BAD_WEIGHTS` | 警告：样条权重长度不符或含非正值，已丢弃权重 |
| `E_DXF_SPLINE_FIT_ONLY` | 警告：读入仅含拟合点的样条（`controlPoints: []`） |
| `E_DXF_INSERT_EXPANDED` | 警告：某个 `INSERT` 已展开（含块名与放置份数） |
| `E_DXF_INSERT_MISSING_BLOCK` | 警告：`INSERT` 引用的块未定义 |
| `E_DXF_INSERT_CYCLE` | 警告：检测到块循环引用并跳过 |
| `E_DXF_INSERT_DEPTH` | 警告：嵌套块展开超过 8 层 |
| `E_DXF_INSERT_UNSUPPORTED_MEMBER` | 警告：展开时空块跳过或成员不支持 |
| `E_DXF_BLOCK_UNREFERENCED` | 警告：未引用块定义被跳过，或按旧兼容模式展开 |
| `E_DXF_3D_POLYLINE` | 警告：2D 轮廓层跳过 3D 折线 / 非零 elevation，除非显式请求投影 |

## 6. 已知边界

`HATCH`、`DIMENSION`、`3DFACE`、`3DSOLID` 等未建模实体读取时按不支持告警。仅支持默认 OCS 法向 `(0, 0, 1)`；非默认拉伸方向以 `E_DXF_UNSUPPORTED_OCS` 跳过（`ELLIPSE` 仅把 `extrusion` 保留作诊断元数据），不做一般 OCS 变换。二进制 DXF 明确拒绝。`doc.blocks` 不暴露：块在读入时展开，写出只输出普通实体。R12 输出无法携带线宽、真彩或图层 `290` 打印状态，并按上表降级 `LWPOLYLINE`、`SPLINE`、`ELLIPSE` 与 `MTEXT`。`TEXT` 转义在两种版本中都把非 ASCII 码元映射为 `\U+XXXX`，Node 侧 `gbk` 解码依赖宿主 `TextDecoder` 支持该标签。

## 7. 示例

```js
const doc = dxf
  .begin({ width: 210, height: 297, unit: 'mm' })
  .layer('visible', { color: 7, lineweight: 50 })
  .layer('hidden', { linetype: 'HIDDEN', pattern: [2.5, -1.2], lineweight: 25 })
  .circle([0, 0], 33)
  .line([-40, 0], [40, 0], { layer: 'visible' })
  .build()
const text = doc.toDXF()
const back = dxf.readDXF(text)
const circles = back.query('CIRCLE')
```

## 8. 二维轮廓抽取

无内核的轮廓层把 `DxfDocument` 模型空间实体转换为精确二维曲线与闭合环，并与 SVG 管线共享组环 / 嵌套分组逻辑（`@faicad/faijs/geometry2d`）。它不做自交校验：自交校验仍只由 `cad.profile`（`buildProfileShape`）负责。

- `dxfDocumentToContours(doc, options?)` 把受支持实体映射为 `Curve2dObj`，在 `closeTolerance`（默认 `1e-6`）内把开放曲线组环，用 `classifyNested` 分组（偶数深度为外轮廓、奇数深度为孔、孔中岛为独立外轮廓组），返回 `{ loops, groups, byLayer, warnings }`。
- 支持输入：`LINE`、`LWPOLYLINE` / `POLYLINE`（含 bulge 与二维 `elevation`/Z 处理）、`CIRCLE`、`ARC`、`ELLIPSE` 与 `SPLINE`。带控制点的 `SPLINE` 使用精确 B 样条数据；仅含拟合点的样条按拟合点折线采样并发出 `E_DXF_SPLINE_FIT_ONLY`；坏节点发出 `E_DXF_SPLINE_BAD_KNOTS`；不支持或退化实体发出 `CONTOUR_DEGENERATE` 警告。
- 默认跳过 3D 折线与非零 elevation 实体并发出 `E_DXF_3D_POLYLINE`；传 `project3d: true` 则投影到 XY。图层过滤支持 `layer` 或互斥的 `include` / `exclude`，默认大小写不敏感，`caseInsensitive: false` 可关闭。
- `bulgeToCurve2d(x1, y1, x2, y2, bulge)` 把 DXF bulge 段转为精确圆弧（`bulge > 0` 表示起点到终点逆时针，`|bulge| > 1` 为优弧）。
- `chainCurvesToLoops` / `classifyContourLoops` / `loopsToBlueprints` 是共享的纯二维辅助函数；`blueprintToProfileLoop` 与 `contourLoopToProfileLoop`（来自 `@faicad/faijs/api`）把结果适配为 `cad.profile` 的 `ProfileLoop` 数据。主集成路径把 `Blueprint` 直接交给 `buildProfileShape`，以保留精确圆、圆弧、椭圆与 B 样条。

## 9. 拉伸管线统一

`cad.dxfExtrude`、`cad.svgExtrude` 以及导出的 `dxfToSolid` / `svgToSolid` 都是同一共享管线上的薄适配层：新 `dxf.readDXF`（或 SVG 语法层）→ 纯二维轮廓（`dxfDocumentToContours` / `extractSvgContours`）→ 一次统一二维缩放 → `buildProfileShape`（`cad.profile` 核心）→ `buildExtrudeShape`（`cad.extrude` 定长拉伸核心）→ 可选的旧版融合 / `unifySameDomain` 及 XY 居中 / Z 底部对齐。适配层不再拥有独立的面化、挖孔、拉伸或布尔算法。

- `cad.dxfExtrude` 保留旧参数与旧错误码：`E_DXF_TO_SOLID_BAD_DEPTH`、`E_DXF_TO_SOLID_IMPORT_FAILED`（DXF 读取/语法失败）、`E_DXF_TO_SOLID_NO_CONTOURS`（没有闭合轮廓）、`E_DXF_TO_SOLID_FACE_FAILED` 与 `E_DXF_TO_SOLID_EXTRUDE_FAILED`。自交轮廓保留 `cad.profile` 抛出的 `E_PROFILE_SELF_INTERSECT`（决策 D3）。`targetLongSide` 只对二维轮廓缩放一次；`depth` 不参与缩放。旧版 `layer` 过滤、XY 居中、Z 底部对齐与单实体融合只属于该兼容创建器。
- `cad.svgExtrude` 保留 `E_SVG_TO_SOLID_NO_PATHS`、`E_SVG_TO_SOLID_NO_CLOSED_SUBPATHS` 与 `E_SVG_TO_SOLID_NO_SOLIDS`。当 SVG 的自然宽度与高度都大于 0 时，二维轮廓按 `targetLongSide` 缩放一次；没有自然尺寸的 SVG 使用缩放 1。旧版 `unifySameDomain` 步骤为兼容 SVG 保留开启。
- `cad.profile` + `cad.extrude` 仍是公开推荐路径：它们不会隐式缩放、居中或融合多个岛。给定相同的二维轮廓与深度，在计入兼容创建器的居中/融合后处理后，体积、包围盒尺寸与拓扑一致。
- 旧子路径 `@faicad/faijs/brep/dxf/dxf-import`（及其 `parseDxfEntities` / `dxfEntitiesToWires` / `importDxf*` 导出）已在 v0.60.0 兼容发布后删除。请改用 `readDXF` + `dxfDocumentToContours`。`cad.load` 接收 STEP/BREP 模型文件以及 `.svg`/`.dxf` 矢量图；SVG/DXF 经纯二维轮廓层与 `buildProfileShape` 读入，返回 XY 平面轮廓（face 或 face compound），可直接进入共享的 `cad.extrude` 管线；它不会自动缩放、居中或拉伸。`handle` 显示模式宿主尚未提供专用 SVG/DXF 解析端口，因此 `cad.load` 对矢量文件静态报 `E_IMPORT_FORMAT_UNSUPPORTED`。

## 10. 迁移说明

- **直接 DXF 解析**：已被删除的 `parseDxfEntities` / `dxfEntitiesToWires` / `importDxfProfiles` 调用改用 `readDXF` → `dxfDocumentToContours` → `loopsToBlueprints` / `blueprintToProfileLoop`（整文件导入可直接走脚本面 `cad.load({ file })` → `cad.extrude`）。
- **拉伸创建器**：`cad.dxfExtrude` 与 `cad.svgExtrude` 作为已废弃兼容路径保留旧缩放/居中/融合行为；新代码使用 `cad.load({ file: 'part.dxf' })` + `cad.extrude(profile, { length })`（不做隐式缩放）或显式 `cad.profile` + `cad.extrude`。`dxfToSolid` / `svgToSolid` 仍是同一 profile/extrude 核心上的薄适配层。
- **图层与文字**：实体属性缺省图层为 `0`；非 ASCII 字符串在 R2000 输出编码为 `\U+XXXX` 转义；sheetmetal DXF 输出使用同一套 `DxfDocument` / `writeDXF` 写出器，图层、MTEXT 标注、句柄与 `$HANDSEED` 共享同一实现。
