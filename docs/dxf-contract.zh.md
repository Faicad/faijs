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

坐标单位为毫米。内存中的角度统一为弧度（`addArc` 起止角、`addText` 旋转角），仅在编解码边界转换为 DXF 的度。

`color` 为 ACI 索引（`0` BYBLOCK、`256` BYLAYER）；`trueColor` 为 24 位 RGB 整数；`lineweight` 为 1/100 mm 整数（`50` = 0.50 mm，`-1` BYLAYER，`-2` BYBLOCK，`-3` 默认）。实体默认值为 `layer: '0'`、`linetype: 'BYLAYER'`、`lineweight: -1`、`color: 256`。

`dxf.new()` 创建图层 `0` 与六种标准线型（GB/T 4457.4 / ISO 128 常用图案，单位 mm）：`CONTINUOUS`（`[]`）、`DASHED`（`[4, -2]`）、`HIDDEN`（`[2.5, -1.2]`）、`CENTER`（`[8, -1.5, 0, -1.5]`）、`DASHDOT`（`[4, -1.5, 0, -1.5]`）、`PHANTOM`（`[8, -1.5, 0, -1.5, 0, -1.5]`）。图案正值是实线段，负值是间隙，零是点。`DOT` 等其他线型通过 `doc.linetypes.add` 创建。

## 3. 文档模型

| API | 行为 |
|---|---|
| `doc.dxfversion` / `doc.acadRelease` | 只读 `'AC1009'`/`'R12'` 或 `'AC1015'`/`'R2000'` |
| `doc.header` | 标量头变量；默认 `INSUNITS: 4`、`LTSCALE: 1`、`MEASUREMENT: 1` |
| `doc.layers` | `add(name, opts?)`、`get(name)`、`has(name)`、`list()`、`remove(name)`；图层 `0` 不可删除；`opts` 为 `{ color?, trueColor?, linetype?, lineweight?, plot?, flags? }` |
| `doc.linetypes` | `add(name, { description?, pattern })`、`get(name)`、`has(name)`、`list()` |
| `doc.modelspace()` | 唯一模型空间布局，按创建顺序保存实体 |
| `doc.query(filter?)` | 对象过滤 `{ type?, layer?, linetype? }`（`type` 可为数组）或迷你表达式 `TYPE`、`*`、`TYPE[layer=="name"]`、`[linetype=="name"]` |
| `doc.bounds()` | `[minX, minY, maxX, maxY]`，空模型空间返回 `null` |
| `doc.toDXF()` | 序列化后的 DXF ASCII 文本 |
| `doc.toJSON()` | 纯数据快照，`schema: 'faijs/dxf-document/1'` |

模型空间实体工厂：`addLine(start, end, attribs?)`、`addCircle(center, radius, attribs?)`、`addArc(center, radius, startAngle, endAngle, attribs?)`、`addPoint(position, attribs?)`、`addPolyline(points, attribs?)`、`addLwPolyline(points, attribs?)`、`addSpline(input, attribs?)`、`addText(text, position, attribs?)`。折线顶点为 `[x, y]` 或 `[x, y, bulge]`；`attribs.closed` 默认为 `false`。`addSpline` 接受控制点数组或 `{ controlPoints?, fitPoints?, degree?, knots?, weights? }`；省略 `knots` 时生成夹持均匀节点向量。

`attribs` 接受 `{ layer?, linetype?, lineweight?, color?, trueColor?, lineTypeScale?, invisible? }`；`addText` 额外接受 `{ height?, rotation?, style?, halign?, valign? }`。`layer` 必须已存在于图层表，`linetype` 必须已存在或为 `BYLAYER`/`BYBLOCK`，否则工厂抛出 `E_DXF_BAD_LAYER` / `E_DXF_BAD_LINETYPE`。

实体的 `handle` 记录从文件读入时的源 DXF 句柄；它只是信息字段，写出时从不复用。

`doc.bounds()` 的折线包围盒由顶点加上每一段 bulge 圆弧的解析极值组成，包含闭合折线的收尾段。GOTCHA：DXF 的 bulge 为 `tan(sweep/4)`，正扫掠表示从顶点 `i` 到 `i + 1` 逆时针；从左到右的弦上正 bulge 向弦的下方凸出。`SPLINE` 包围盒取控制点凸包（上界）；`TEXT` 使用近似 `0.7 × 高度 × 长度` 盒。

builder 的 `.layer(name, { pattern })` 创建或更新由 `opts.linetype` 命名的线型，省略时使用图层名（大写），随后赋给该图层。已存在线型的 pattern 会被替换而不是忽略。

## 4. DXF 版本与编解码子集

读取接受 `AC1009`（R12）与 `AC1015`（R2000）；其他 `$ACADVER` 抛出 `E_DXF_UNSUPPORTED_VERSION`。支持的实体为 `LINE`、`CIRCLE`、`ARC`、`POINT`、`POLYLINE`（含 `VERTEX`/`SEQEND`）、`LWPOLYLINE`、`SPLINE`、`TEXT`。

| 方面 | R12 输出（`AC1009`） | R2000 输出（`AC1015`） |
|---|---|---|
| 几何 | `LINE`、`CIRCLE`、`ARC`、`POINT`、`POLYLINE`、`TEXT` | 同左，另支持原生 `LWPOLYLINE` 与 `SPLINE` |
| 降级 | `LWPOLYLINE` 转 `POLYLINE`；`SPLINE` 采样为 `POLYLINE` 顶点 | 支持的实体无降级 |
| 样式组码 | 不写 `370` 线宽、不写 `420` 真彩 | 写出 `370` 线宽与 `420` 真彩 |
| 句柄 | 无 | 每次写出都从 `0x100` 起按确定性顺序重新生成；`$HANDSEED` 严格大于所有已输出句柄 |

R12 输出字节确定且无句柄。R2000 输出让表、块、实体与对象共用一条单调递增的句柄序列，因此源句柄与新加实体不会撞号。

写头会输出 `$ACADVER`、`$INSUNITS`、`$LTSCALE`、`$MEASUREMENT`，模型空间非空时还会按 `doc.bounds()` 输出 `$EXTMIN`/`$EXTMAX`；R2000 另输出 `$HANDSEED`。读取时每个头变量只保存其首个组码值对（因此 `$EXTMIN`/`$EXTMAX` 读作单个标量）；其余数值与字符串头变量保留在 `doc.header`。

读取会跳过不支持的实体并在 `doc.warnings` 中按出现次数记录 `DxfReadWarning`（实体类型、存在的句柄、行号）；`strict: true` 时改为抛出 `E_DXF_UNSUPPORTED_ENTITY`。被引用但缺失的图层或线型会自动按默认值补建（已知线型名使用标准图案）并记警告。字节输入经 `TextDecoder` 按 `options.encoding` 解码（默认 `utf-8`）；读取时解码 `\U+XXXX` 转义。TEXT 的对齐组码 `72`/`73` 映射为 `halign`/`valign`，对齐点写为位置。

## 5. 错误与警告模型

错误以 `FaijsError` 实例同步抛出，带机器可读的 `E_DXF_*` 错误码、以错误码为前缀的消息以及可选 hint。脚本运行时在语句边界把抛出的错误转为 `ExecutionResult.failedAt`。不使用 `Result` 返回包装：`readDXF` 直接返回 `DxfDocument`，可恢复的读取发现记录在 `doc.warnings` 的 `DxfReadWarning` 中。

| 错误码 | 触发条件 |
|---|---|
| `E_DXF_BAD_SYNTAX` | 组码流格式错误、缺少值行、非法数字或结构损坏（消息含行号） |
| `E_DXF_UNSUPPORTED_VERSION` | `new` 时或读取 `$ACADVER` 时遇到不支持的 DXF 版本 |
| `E_DXF_UNSUPPORTED_ENTITY` | `strict` 模式下遇到不支持的实体；以及顶点数少于 2 的 `POLYLINE` |
| `E_DXF_UNSUPPORTED_GROUP` | 自动补建图层/线型与忽略内容时使用的警告码 |
| `E_DXF_BAD_ARGS` | 非法坐标、半径、degree、knots、weights、pattern 数值或查询表达式 |
| `E_DXF_BAD_LAYER` | 图层名为空/重复/未知，或尝试删除图层 `0` |
| `E_DXF_BAD_LINETYPE` | 缺少或非法线型定义，或引用了未知线型 |

## 6. 已知边界

不在范围内、读取时按 unsupported 报告：`ELLIPSE`、`INSERT`/块展开、`HATCH`、`DIMENSION`、`MTEXT`、`3DFACE`、`3DSOLID`、二进制 DXF 以及 DXF R2007+ 专属特性。`doc.blocks` 不暴露。R12 输出无法携带线宽或真彩，且会降级样条；需要这些能力时使用 R2000 输出。`SPLINE` 的拟合点保留在内存中，但 R2000 写出器不写拟合点；输入样条只有拟合点时，读取器把拟合点当作控制点使用。`POLYLINE`/`LWPOLYLINE` 的闭合状态跟随组码 `70` 的 bit 1；缺少 `70` 组码时读作不闭合。`TEXT` 转义在两种版本中都把非 ASCII 码元映射为 `\U+XXXX`，Node 侧 `gbk` 解码依赖宿主 `TextDecoder` 支持该标签。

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
