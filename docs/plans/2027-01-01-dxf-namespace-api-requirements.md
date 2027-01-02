# faijs dxf 命名空间与 DXF 直接读写 API 开发需求

状态：实施中（2027-01-02 更新；P0 实现修复 + 契约文档/类型测试/需求对齐裁决已落地）　日期：2027-01-01　提出：faijs-projection 项目　落地仓库：`faijs`

## 0. 用户原话（原始需求，逐字记录）

> 然后绘图的api，不要放在cad命名空间，可以单独一个drawing命名空间。甚至是否可以用dxf兼容的语法？dxf是否支持这些不同的线型？

> 那么是否可以参考ezdxf的api呢？让faijs直接支持dxf呢？

> 这样吧，你单独写一份开发需求，让faijs直接支持dxf的api，参考ezdxf的设计。文档写在../faijs项目里。源代码可参考C:\my\ezdxf。
>
> 来源背景（此前一轮）：`faijs-projection` 第一步（Stage A 视图理解）必须产出 faijs 代码：建模轮廓用标准 sketch（语义零改动），其余线稿/辅助线（可见棱线、隐藏虚线、中心线等）用草图之外的独立画线 API；该画线 API 不放在 `cad` 命名空间，单独用 `drawing` 命名空间（后于 §0.1 裁定改名为 `dxf`）；要求产品代码纯 JS/C++、手机可运行、不引入 Python。

### 0.1 命名裁定（2027-01-01 追加）

> 好的。我要求直接用dxf的命名空间，而不是用drawing。请修改文档。

裁定：脚本面命名空间名定为 **`dxf`**（不是 `drawing`）。本文档中所有 API 命名空间、模块目录、子路径、错误码前缀、测试目录、契约文档名均按 `dxf` 命名：
- 脚本面：`dxf.new` / `dxf.readDXF` / `dxf.begin` / `dxf.toPNG` / `dxf.toSVG` …
- 模块：`packages/core/src/dxf/`；子路径 `@faicad/faijs/dxf`；测试 `packages/core/test/dxf/`；契约 `docs/dxf-contract.md`
- 错误码前缀：`E_DXF_*`
- §0 中「单独一个drawing命名空间」是当时的原话，保留不改；以本节裁定为准。文档对象类名 `Drawing` 沿用 ezdxf 概念名，不属于脚本面命名空间。

## 1. 目标

1. 在 faijs 中新增**独立的 `dxf` 脚本命名空间**（命名裁定见 §0.1：原定 `drawing`，2027-01-01 用户改为 `dxf`）（不挂在 `cad.*` 下、不改变 `cad` 命名空间与草图任何语义），提供 2D 线稿文档模型与实体创建能力。
2. `dxf` 提供 **DXF 直接读写**：按 DXF 文件格式解析（读）与生成（写）上述文档模型，能表达工程图线稿需要的图层、线型（实线/虚线/点划线等）、线宽、颜色与基本几何实体。
3. API 形状**参考 ezdxf 的设计**（文档对象 → 表资源 → 布局 → `add_*` 工厂方法 → 属性字典 → 读写），适配 faijs 的 JS 脚本面与类型体系；**不依赖、不移植 ezdxf 的 Python 实现**，纯 JS/TS 实现，浏览器与手机端 JS 引擎可运行（不依赖 Node 专有 API、不依赖 BREP 内核/wasm）。
4. 作为 `faijs-projection` 等下游的稳定底座：Stage A 生成的画线脚本用 `dxf` 写视图线稿，可 `doc.toDXF()` 导出给 CAD 查看器/第三方工具核对，也可从外部 DXF 读入做比对或二次识别。

## 2. 非目标（本期不做）

- 不做完整 DXF 规范：不实现 `HATCH`、`DIMENSION`（及关联标注块）、`INSERT`+`BLOCK` 展开/嵌套块引用执行、`3DFACE`/`3DSOLID`/ACIS 实体、栅格图像、二进制 DXF、对象启用器（object enablers）、`ACAD_*` 扩展字典、多文档/事务、图纸空间视口打印布局、`DXF R2007+` 专属特性。
- 不做 DXF 渲染器替代品：`ezdxf.addons.drawing` 的渲染能力不属于本 API；本需求只要求文档模型与 DXF 编解码。（`faijs-projection` 需要的 PNG/SVG 线稿渲染由其自身纯 JS 模块或后续独立需求负责，本 API 只需提供可遍历的文档/实体/样式数据。）
- 不依赖任何 Python 运行时或 ezdxf 包进入交付代码；ezdxf 只在开发机上作为**对照验证工具**（见 §9）。
- 不改变 `cad` 命名空间、`sketch` 子系统、BREP 链与 `cad_mesh` 命名空间。

## 3. 设计参考（ezdxf 源码位置：`C:\my\ezdxf`）

| ezdxf 位置 | 参考什么 | faijs 对应 |
|---|---|---|
| `src/ezdxf/document.py`（`Drawing`：`new`/`read`/`write`/`saveas`/`modelspace`/`layers`/`linetypes`/`query`） | 文档对象作为中枢：版本、头变量、表资源、布局/块、实体查询 | `dxf.new()` / `dxf.readDXF()`；`doc.layers` / `doc.linetypes` / `doc.modelspace()` / `doc.query()` / `doc.toDXF()` |
| `src/ezdxf/sections/table.py`（`LayerTable` / `LinetypeTable`，`add(name, color=BYLAYER, true_color, linetype='Continuous', lineweight=BYLAYER, plot=True)`） | 表资源以 `add(name, ...)` 创建；`BYLAYER`/`BYBLOCK` 等特殊值 | `doc.layers.add(name, { color, trueColor, linetype, lineweight, plot })`、`doc.linetypes.add(name, { description, pattern })` |
| `src/ezdxf/layouts/base.py`、`src/ezdxf/graphicsfactory.py`（`add_line(start, end, dxfattribs=None)`、`add_circle`、`add_arc`、`add_lwpolyline`、`add_spline`、`add_text`、`add_point`、`add_ellipse`） | 实体只能经布局/容器的 `add_*` 工厂方法创建，不直接实例化；公共 DXF 属性用 `dxfattribs` 字典传入 | `doc.modelspace().addLine(...)` 等（JS 驼峰），公共属性作为末尾可选字典 |
| `src/ezdxf/lldxf/tagger.py` / `tagwriter.py`、`src/ezdxf/filemanagement.py` | 组码-值对（group code/value）流式读写、section 结构、DXF 版本差异处理 | 自研纯 JS 组码读写器：`readDXF(text)` 解析、`toDXF()` 输出 |
| `src/ezdxf/entities/line.py`、`circle.py`、`arc.py`、`lwpolyline.py`、`spline.py`、`text.py`、`layer.py`、`ltype.py` | 每种实体的 DXF 属性名与默认值、子类标记、必需组码 | 实体数据结构与 DXF 映射表（§6） |
| `src/ezdxf/math/`、`src/ezdxf/path/` | 几何辅助（向量、圆弧参数化、点/曲线查询） | 只需要求最小 2D 几何工具；不照搬整套 math 包 |

注意：ezdxf 是 Python 库，仅作**设计参考 + 开发机对拍工具**；faijs 实现不逐行翻译 Python，不复制其源代码。

## 4. 脚本面 API 需求（`.fai.js` 内的 `dxf` 命名空间）

### 4.1 命名空间与装配

- 脚本面保留绑定名 `dxf`，由运行时内置注入（与 `cad` 同级的保留绑定），宿主不得覆盖。
- 纯 JS/TS 实现，**不依赖 BREP 内核、不占用 BREP 链、不消耗 wasm/occt/smlib 资源**；实体与文档是普通可序列化值（或明确的可遍历对象），不落内核句柄。
- 与 `cad` 完全分离：`cad` 下不新增任何画线/DXF op；草图（`cad.createSketch`/`cad.beginSketch`）零改动。
- 命名风格：JS 驼峰（`addLine`、`addLwPolyline`、`toDXF`、`readDXF`），实体属性名与 DXF 概念一一对应（`layer`/`linetype`/`lineweight`/`color`/`trueColor`），线型名沿用 DXF `LTYPE` 名（`CONTINUOUS`/`DASHED`/`HIDDEN`/`CENTER`/`DASHDOT`/`PHANTOM` 等，大小写按 DXF 惯例不敏感）。
- 值语义与单位：坐标单位 mm；文档内存中角度统一为 faijs 惯例**弧度**，仅在 DXF 编解码边界转换为 DXF 的**度**（`ARC` 起止角、`TEXT` 旋转角等）；`color` 用 ACI 索引（`0` BYBLOCK、`256` BYLAYER），`trueColor` 用 24 位 RGB 整数；`lineweight` 按 DXF 1/100 mm 整数（`0.50 mm → 50`，`0.25 mm → 25`，`-1` BYLAYER，`-2` BYBLOCK，`-3` 默认），**不**在 API 层改成浮点 mm（与 DXF 一致，便于互操作）；如需便捷可另加只读换算说明文档。
- 错误处理遵守 faijs **Result 体系**（`ok`/`err`，`BrepError` 同构的错误对象；脚本面语句边界自动 unwrap）：非法参数、不支持的实体/组码、损坏的 DXF 均返回结构化错误（含错误码、实体类型、组码/行号），不得静默丢线；"可忽略项"需显式返回在结果的 `skipped`/`warnings` 列表中。

### 4.2 文档对象（`Drawing`）

| API | 说明 |
|---|---|
| `dxf.new(version?)` | 新建空文档；`version`: `'R12'`（AC1009，默认）或 `'R2000'`（AC1015，可选 Phase 2）；默认自动带标准线型 `CONTINUOUS`、`DASHED`、`HIDDEN`、`CENTER`、`DASHDOT`、`PHANTOM` 与图层 `0` |
| `dxf.readDXF(text, options?)` | 解析 DXF 文本 → `Drawing`；`options`: `{ strict?: boolean, encoding? }`；不支持的实体/组码记入警告/错误（见 §6.2） |
| `doc.dxfversion` / `doc.acadRelease` | 只读版本信息（`'AC1009'`/`'R12'` 等） |
| `doc.header` | 头变量读写（至少 `$INSUNITS`、`$EXTMIN`、`$EXTMAX`、`$LTSCALE`、`$MEASUREMENT`；未知变量保留或忽略并记录） |
| `doc.layers` | 图层表；`.add(name, opts?)`、`.get(name)`、`.has(name)`、`.list()`、`.remove(name)`（`0` 层不可删） |
| `doc.linetypes` | 线型表；`.add(name, { description?, pattern })`、`.get`、`.has`、`.list`；`pattern` 为 mm 虚线段数组，正=实、负=空、0=点（如 `[8, -1.5, 0, -1.5]` 对应点划线，映射 DXF `LTYPE` 的 49/72/73/40/9 组码） |
| `doc.blocks` | 本期只保留最小结构：读取时跳过/记录 `INSERT`，不提供块创建（非目标）；接口可先不暴露 |
| `doc.modelspace()` | 返回模型空间布局对象（唯一实体容器） |
| `doc.query(filter?)` | 轻量查询：按实体类型、`layer`、`linetype` 过滤，返回实体数组（不实现 ezdxf 的完整查询表达式语言；如需可支持 `'LINE[layer=="visible"]'` 这样最简单的子集或直接对象过滤） |
| `doc.bounds()` | 计算所有实体 2D 包围盒（给下游布局/比对用） |
| `doc.toDXF()` | → DXF 字符串（`\r\n` 或 `\n` 行结束符可选，默认按 DXF 惯例） |
| `doc.toJSON()` | → 纯 JSON 文档快照（版本/头/图层/线型/实体），便于下游消费与测试快照 |

图层属性（`Layer`）：`name`、`color`（ACI）、`trueColor?`、`linetype`（默认 `'Continuous'`）、`lineweight`（默认 `-3`）、`plot`（默认 `true`）、`flags`（冻结/锁定等，最小支持可读写）。
线型属性（`Linetype`）：`name`、`description`、`pattern`（`number[]`）、`length`（=各段绝对值和）。

### 4.3 模型空间实体工厂（`doc.modelspace()`）

统一约定：`addXxx(几何参数…, attribs?)`，最后一个可选 `attribs` 对象接受公共 DXF 属性 `{ layer?, linetype?, lineweight?, color?, trueColor?, lineTypeScale?, invisible? }`，默认值按 DXF：`layer:'0'`、`linetype:'BYLAYER'`、`lineweight:-1`、`color:256`。实体创建后返回实体对象，属性可读写。

| 工厂方法 | 几何参数（JS 数组 `[x,y]`，z 恒 0） | DXF 实体 | 期 |
|---|---|---|---|
| `addLine(start, end, attribs?)` | 两点 | `LINE` | M1 |
| `addCircle(center, radius, attribs?)` | 圆心、半径 | `CIRCLE` | M1 |
| `addArc(center, radius, startAngle, endAngle, attribs?)` | 圆心、半径、起止角（弧度，逆时针） | `ARC` | M1 |
| `addPoint(position, attribs?)` | 一点 | `POINT` | M1 |
| `addLwPolyline(points, attribs?)` | 顶点数组 `[x,y]` 或 `[x,y,bulge]`；`attribs.closed?` | `LWPOLYLINE`（R2000） | M1（仅 R2000 输出） |
| `addPolyline(points, attribs?)` | 顶点数组（可选每点 bulge）；`attribs.closed?` | `POLYLINE`+`VERTEX`+`SEQEND`（R12 表达折线/凸度圆弧） | M1 |
| `addSpline(points, attribs?)` | `{ controlPoints, knots?, weights?, degree?, fitPoints? }` 至少支持 2D 控制点+节点（或由控制点自动生成夹持节点） | `SPLINE` | M1 读写（R12 输出可降级为 POLYLINE 采样并标注 warning，或仅 R2000 输出；实现时任选其一并在文档写明） |
| `addText(text, position, attribs?)` | 文本、位置；`attribs`: `{ height?, rotation?, style?, halign?, valign? }` | `TEXT` | M2（工程图尺寸文字/标签；R12/R2000 均支持，注意 DWG 代码页/UTF-8 问题，见 §7） |
| `addEllipse(center, majorAxis, ratio, attribs?)` | 可选 | `ELLIPSE` | 可选（视觉上可用 SPLINE/ARC 替代；本期非必需） |
| `addMText` / `addHatch` / `addDimension` / `addInsert` | — | — | 非目标，不提供或显式报错 `E_DXF_UNSUPPORTED_ENTITY` |

实体公共读取属性：`type`、`layer`、`linetype`、`lineweight`、`color`、`trueColor`、`handle?`（从 DXF 读入时保留原句柄；写出时重编）。`LINE` 等保留 `dxf` 侧等价名（不强制暴露组码，文档给出映射表）。

### 4.4 便捷链式 builder（可选，同文档模型薄封装）

`const lw = dxf.begin({ width, height, unit:'mm' })`：`.layer(name, { linetype?, lineweight?, color?, pattern? })` 创建/更新图层与线型、`.line(from,to,{layer})`/`.circle(...)`/`.arc(...)`/`.polyline(...)`/`.spline(...)`/`.text(...)`、`.build()` → `Drawing`（或直接提供 `doc.toDXF()`）。该 builder **只是同一 `Drawing` 文档模型上的语法糖**，不另立第二套数据模型；内部统一走 `doc.layers.add` / `doc.modelspace().addXxx`。

## 5. 库/TypeScript 面

- 模块位置：`packages/core/src/dxf/`（纯 TS，零 Node 专有依赖、零 BREP 依赖）；建议子路径导出 `@faicad/faijs/dxf`（`Drawing` 类、表/实体类型、`readDXF`/`writeDXF`、错误码常量、类型定义），脚本面 `dxf` 命名空间由 runtime 内置注入并复用同一实现。
- 导出 API 必须配齐：完整 JSDoc、TS 类型、`*.test-d.ts` 类型测试（正/负向）；遵循 `check-api-test-coverage` 门禁（L1/L2 覆盖）；不暴露"大而全内核对象"给库开发者（库侧 import 具体模块）。
- 不注册为 `defineOp({ brep })`（不占 BREP 链）；按 faijs 现有非 BREP 纯 JS 能力的命名空间装配方式注入（参考草图 builder 的注入路径）。

## 6. DXF 读写子集需求

### 6.1 写（`doc.toDXF()`）

- **M1：DXF R12 ASCII（`AC1009`）**
  - 段：`HEADER`（`$ACADVER`、`$INSUNITS`、`$EXTMIN`/`$EXTMAX` 等最小集）、`TABLES`（`LTYPE`、`LAYER`；`STYLE` 仅当有 TEXT 时最小写）、`ENTITIES`（实体）、`EOF`。R12 无需句柄/类段，易被 CAD 与 ezdxf 读取。
  - 线型：`LTYPE` 表写标准线型及用户自定义图案（组码 2 名称、3 描述、72=65、73 段数、40 总长、49 每段长度、9 空段）；R12 **无 370 线宽/420 真彩**，线宽信息在 R12 输出保留在文档模型里但不写入 DXF（文档需注明：要携带线宽请用 R2000 输出）。
  - 图层：`LAYER` 表写名称(2)、标志(70)、颜色(62)、线型(6)。
  - 实体：`LINE`(10/20/30/11/21/31)、`CIRCLE`(10/20/40)、`ARC`(10/20/40/50/51，角度为**度**)、`POLYLINE`(70 闭合/bulge 等)+`VERTEX`(10/20/42 bulge)+`SEQEND`、`POINT`、`TEXT`(1 文本、10/20/40 高度、50 旋转角、7 样式、72/73 对齐)。实体公共属性写组码 8 图层、6 线型、62 颜色（BYLAYER 可省略）。
  - 实体颜色/线型为 `BYLAYER` 时可省略，由图层继承；非默认值显式写出。
- **M2：DXF R2000 ASCII（`AC1015`，最小合法）**：支持 `LWPOLYLINE`（10/20/42/70/90）、`SPLINE`、组码 370 `lineweight`、420 `trueColor`、`LAYER` 表的 370 线宽；需带最小句柄/子类标记结构，保证 ezdxf 与主流 CAD 可打开。若最小合法 R2000 结构难以稳定实现，M2 可拆分为「R2000 读优先、写后置」，并在文档明确 R12 写 + R2000 写的能力差异。
- 输出必须确定性：同一文档两次 `toDXF()` 字节一致（句柄按稳定规则生成），便于快照测试与下游缓存。

### 6.2 读（`dxf.readDXF(text)`）

- 组码-值对词法：逐行读取（跳过空行/注释 999），支持 `\r\n`/`\n`；按 `SECTION`/`ENDSEC`、`TABLE`/`ENDTAB`、`BLOCK`/`ENDBLK`、`EOF` 组织；读到未知段可跳过并记录 warning。
- 解析范围：`HEADER` 常用变量（`$ACADVER`、`$INSUNITS`、`$EXTMIN`/`$EXTMAX`、`$LTSCALE`、`$MEASUREMENT`、`$DIMSCALE` 等，未知保留/忽略）；`TABLES`：`LTYPE`（名称、描述、图案 49 列表）、`LAYER`（名称、颜色 62、线型 6、线宽 370、标志 70）；`ENTITIES`：§4.3 表中 M1/M2 实体；`BLOCKS`：记录存在性，遇到 `INSERT` 记 warning 不展开。
- 属性继承与规范化：实体 `color=256`/`linetype=BYLAYER`/`lineweight=-1` 读为 BYLAYER 哨兵值；未在图层表定义的线型/图层自动补默认项并记 warning；圆弧角度度→弧度；`POLYLINE` 的 bulge 转顶点属性或保留；闭标记 `70&1` 映射 `closed`。
- **不支持项**：`HATCH`/`DIMENSION`/`MTEXT`/`INSERT`/`3DFACE`/`3DSOLID`/`REGION`/`XLINE` 等 → 默认忽略并在结果的 `warnings`/`skipped` 中按「实体类型 + 数量（+ 句柄）」列出；`strict: true` 时直接返回错误。**不得**静默丢失且不报告。
- 错误码（建议，最终按 faijs 错误码规范定名）：`E_DXF_BAD_SYNTAX`（组码/结构损坏，含行号）、`E_DXF_UNSUPPORTED_VERSION`、`E_DXF_UNSUPPORTED_ENTITY`、`E_DXF_UNSUPPORTED_GROUP`、`E_DXF_BAD_ARGS`、`E_DXF_BAD_LAYER`、`E_DXF_BAD_LINETYPE`。

### 6.3 编码

- M1 读：UTF-8 与 ASCII；遇到非 UTF-8 代码页（R12/R2000 常见 ANSI/GBK）时支持 `options.encoding`（至少承认 `gbk`/`cp1252` 作为可选，核心先做 UTF-8 并明确报错/警告）；写：ASCII/UTF-8（非 ASCII 文本在 R12 下需转义 `\U+XXXX` 或限制为 ASCII，文档明确）。中文尺寸文字是 `faijs-projection` 现实需求（如 `Ø66`），M1 至少保证 Latin-1 字符（`Ø`=U+00D8）可正确往返；非 Latin-1 中文在 M2 处理。

### 6.4 实现选型：自研核心，开源 JS 库只作参考/候选

结论（需求建议）：**自研**本子集的读写器（纯 TS，工作量约 1.5–2.5k 行），不把任何第三方 DXF JS 库作为运行时依赖；现有开源库只用于对照设计与开发期验证。

已调研的 JS/TS 候选：

| 库 | 能力 | 评估 |
|---|---|---|
| `dxf-parser`（bjnortier/gdsestimating 系，MIT） | 只读解析（浏览器/Node），输出普通 JS 对象，历史久、维护偏慢 | 可读实体/表，但只读；对 `LTYPE`/`LAYER` 线宽(370)/真彩(420) 等工程图样式属性覆盖不保证，错误模型是普通异常，难以满足 faijs Result/错误码/严格 skipped 报告 |
| `@tarikjabiri/dxf`（MIT） | 只写，TS，面向 AC1021+，实体集 ARC/CIRCLE/ELLIPSE/LINE/POINT/POLYLINE/SPLINE/TEXT 等，最小化输出 | 无读能力；线型/线宽支持有限；输出偏向新版本，不满足 R12 兼容与确定性/可控组码诉求 |
| `dxf-writer`（MIT，gdsestimating 系） | 只写，老牌 | 同样只写，版本与属性覆盖有限 |
| `@node-projects/acad-ts`（ACadSharp 的 TS 移植，MIT） | 读写 DXF（ASCII/二进制）+ DWG，表/块/标注等很全 | 功能远超需求、体量大、含 DWG 二进制与大量对象；不适合作为 faijs core 的轻量依赖，但可作实现参考 |
| `dxf-render` / `dxf-viewer`（MIT） | 解析 + 渲染（three.js/WebGL） | 面向查看器，带图形渲染依赖，不满足"核心纯 JS 无额外渲染依赖"的定位 |
| `@isopodlabs/dwg` | TS，只读 DWG/DXF（R12+） | 只读，无写 |

不直接依赖第三方的理由：

1. **需求面很小**：§6.1/§6.2 只需 ASCII 组码流 + `LTYPE/LAYER` 表 + 约 8 种线框实体，且要精确控制输出组码/行结构、确定性字节输出、R12 与 R2000 差异；自研更短更可控。
2. **faijs 契约不一致**：faijs 要求 `Result` 错误体系、错误码、`skipped` 列表、脚本面 `dxf` 命名空间与文档模型（`doc.layers/linetypes/modelspace`），任何第三方库都要再包一层转换，职责与报错信息会被稀释。
3. **平台与分发**：交付物进 `@faicad/faijs` 核心包，要能在浏览器 worker/手机 JS 引擎里跑、零原生/零 Node 依赖；减少依赖体积与供应链风险。
4. **可参考而不复制**：ezdxf（`C:\my\ezdxf`）是首要设计参考；上述 JS 库可用于核对实体字段/组码写法与边角样例（开发期）。

若后续评估发现自研成本超预期，允许退路：仅把第三方库当作**开发期/离线**参考（devDependency 或对照脚本），交付代码仍走自研实现；不把第三方库作为 `dxf` 公共 API 的底层依赖。
### 6.5 线型与工程图语义映射（给下游的约定）

- 工程图默认样式（`faijs-projection` 侧约定，API 不强制）：图层 `visible`=粗实线（`CONTINUOUS`，0.50 mm → lineweight 50）、`hidden`=细虚线（`HIDDEN`，0.25 mm → 25，图案约 `[2.5,-1.2]`）、`center`=细点划线（`CENTER`，0.25 mm → 25，图案约 `[8,-1.5,0,-1.5]`）。
- 隐藏线是**完整几何图元 + 线型标记**（`lineType:'dashed'` 或图层线型），**不得**拆成短线段；DXF 的 `LTYPE` 正好表达这种语义，这是选择 DXF 作为画线语法/交换格式的核心原因。
- 标准线型预置图案（可随 `dxf.new()` 自动建入表，具体数值实现时按 GB/ISO 常用值定稿并写入文档）：`CONTINUOUS`（空）、`DASHED`、`HIDDEN`、`CENTER`、`DASHDOT`、`PHANTOM`、`DOT`。

## 7. 平台与工程约束

- 产品代码（`packages/core` 及随包分发的任何代码）**只用 TypeScript/JS（必要时 C++ 原生原语）**，严禁引入 Python/ezdxf 运行时；纯 JS 实现需能在浏览器 worker 与手机端 JS 引擎中运行（无 `fs`/`path`/`Buffer` 硬依赖；文件读写由宿主负责传递字符串）。
- 不改动 `cad` 命名空间、草图、BREP/`cad_mesh` 链；不违反 `AGENTS.md` 的 `defineOp` 约束（本能力不走 `defineOp({brep})`）。
- 公开 API 需文档同步：`docs/ops-api-inventory.md` 或独立 `docs/dxf-contract.md`（建议独立契约文档，记录 `dxf` 命名空间、DXF 支持的版本/实体/组码子集、错误码、与 ezdxf 的差异清单）；JSDoc 只写唯一标准写法。
- 不引用 `docs/plans/` 于任何非 plans 文档；本需求文档落地后，实现阶段的契约写进 `docs/` 正式文档。

## 8. 里程碑与验收

| 里程碑 | 内容 | 验收 |
|---|---|---|
| M1 文档模型 + R12 读写 | `dxf.new`、`doc.layers/linetypes/modelspace`、`addLine/addCircle/addArc/addPoint/addPolyline`、`doc.toDXF()`（R12）、`dxf.readDXF()`（R12 子集）、`doc.toJSON()`、`doc.bounds()`、`doc.query`（基础过滤） | ① 单测：构造含 `visible/hidden/center` 三图层的三视图线稿（垫圈：两同心圆 + 矩形 + 隐藏虚线 + 中心线）→ `toDXF()` → `readDXF()` 往返，实体几何/图层/线型/线宽（模型内）/颜色完全一致，文本快照稳定；② 开发机用 Python ezdxf 打开 faijs 生成的 DXF，实体数/类型/图层/线型逐一匹对；③ 用 ezdxf 生成含 LINE/CIRCLE/ARC/POLYLINE/LAYER/LTYPE 的 R12 文件，faijs 读入后与 ezdxf 读取结果比对；④ 浏览器/无 Node 环境 smoke：`dxf` 纯 JS 路径可在 worker 中执行（不加载 occt/smlib）；⑤ 类型测试 + API 覆盖门禁 + `doc-sync` 通过 |
| M2 R2000 + 线宽/文字 | R2000（AC1015）最小合法写（`LWPOLYLINE`/`SPLINE`/370 lineweight/420 trueColor）、R2000 读、`addText`（含 `Ø` 等 Latin-1 往返）、可选 R2000 写降级策略定稿 | ① 同一三视图线稿 R2000 `toDXF()` 被 ezdxf/主流 CAD 打开，`lineweight=50/25` 正确；② ezdxf 生成的 R2000 样例（LWPOLYLINE/SPLINE/带线宽图层）被 faijs 读入后实体/属性一致；③ 不支持实体 read 时 `skipped` 列表准确（用含 HATCH/DIMENSION 的样本验证） |
| M3 下游对接（可选/在 faijs-projection P1 联动） | `dxf.begin()` builder 封装、与 `faijs-projection` Stage A 输出脚本/三视图比对对接 | `faijs-projection` 生成的 `*.lines.fai.js` 使用 `dxf` 命名空间跑通；导出的 DXF 与 `views.png` 线型语义一致 |

## 9. 测试与对照验证策略

- 单元测试：`packages/core/test/dxf/*.test.ts`（词典驱动：实体几何、表、编解码、错误码、边界）；DXF 文本用简短内联夹具或 `packages/fixtures` 小文件（ASCII 文件名）。
- 对拍测试（开发机辅助，不进交付物）：开发机 Python + `C:\my\ezdxf` 写双向对拍脚本（读 faijs 输出、生成 faijs 输入），结论固化为仓内不依赖 Python 的 `.dxf` 夹具与 vitest 断言（符合 `AGENTS.md`「关键验证必须留成可重复测试」）。
- 关键 GOTCHA 留档为测试：DXF 角度用度、`BYLAYER` 哨兵值、bulge 的 tan(θ/4) 语义、R12 无 370、`POLYLINE` 闭合 70 位、LTYPE 总长 40 与 49 段符号约定等。
- 性能：不引入性能基准门禁；线稿规模（千级实体）`toDXF`/`readDXF` 应在毫秒级。

## 10. 待确认问题（实现前与需求方对齐）

1. M2 的 R2000 最小写结构工作量较大：是否接受「M1 先交付 R12 写 + R12/R2000 读，R2000 写后置」的节奏？
2. `dxf` 命名空间是否需要在 **faijs-projection 之外的宿主**（如 CLI）也默认可见？还是仅内置进 `createRuntime` 的标准命名空间集？
3. `doc.query` 是否需要支持 ezdxf 的字符串查询表达式（`'LINE[layer=="visible"]'`），还是只做对象过滤即可？
4. 中文（非 Latin-1）文字在 R12 下用 `\U+XXXX` 转义还是仅在 R2000+ 支持 UTF-8？`Ø` 等符号优先保证。
5. 绘线渲染（PNG/SVG 光栅化）是否也进入 faijs（例如 `dxf.toPNG/toSVG`），还是留在 `faijs-projection` 侧？本需求默认后者，仅要求文档模型与 DXF 编解码。

## 11. 实施对齐裁决（2027-01-02）

本节对实现与 §4/§6 需求文本的差异作出裁定；契约正文以 `docs/dxf-contract.md` 为准。

1. **错误与警告模型**：不采用 §4.1 的 `Result` 返回包装。`dxf` 是同步纯 JS 库面，错误统一同步 `throw FaijsError`（`E_DXF_*` 错误码 + 前缀消息 + hint），脚本运行时在语句边界转为 `ExecutionResult.failedAt`；`readDXF` 直接返回 `DxfDocument`，可恢复读取发现放进 `doc.warnings`（`DxfReadWarning[]`）；`strict: true` 只把 `UNSUPPORTED_ENTITY` 警告升级为抛出。§4.1 中“返回结构化错误/Result”的表述以本条为准。
2. **契约文档**：独立契约文档落地为 `docs/dxf-contract.md`（英文）+ `docs/dxf-contract.zh.md`（中文）+ `docs/dxf-contract.i18n.yaml`，记录命名空间、API、版本/实体/组码子集、错误与警告模型、已知边界。
3. **类型测试**：新增 `packages/core/test-d/dxf.test-d.ts`，覆盖 `@faicad/faijs/dxf` 公开构造器、文档/表/布局/实体工厂、builder 与选项类型（正向 `expectTypeOf` + 负向 `@ts-expect-error`）。
4. **R2000 句柄**：满足 §4.3“从 DXF 读入时保留原句柄；写出时重编”与 §6.1 确定性要求。R2000 写出时全部句柄从 `0x100` 起按确定顺序重新生成，实体源 `handle` 只作信息字段保留、绝不复用；`$HANDSEED` 取写完所有对象后的下一个未用句柄，严格大于所有已输出句柄，杜绝与源句柄撞号。
5. **Builder `pattern` 语义**：`.layer(name, { pattern })` 的线型名取 `opts.linetype ?? name`（大写）；线型不存在则创建，已存在则替换其 `pattern`；不再默认落到 `CONTINUOUS`（原实现会让仅传 `pattern` 的调用静默失效）。非数组 pattern 抛 `E_DXF_BAD_LINETYPE`，非有限数值抛 `E_DXF_BAD_ARGS`。
6. **包围盒 bulge 语义**：`doc.bounds()` 对 `POLYLINE`/`LWPOLYLINE` 的每个非零 bulge 段按解析圆弧参数纳入真实极值（包含闭合折线的收尾段）。GOTCHA：DXF bulge = `tan(sweep/4)`，正扫掠从顶点 `i` 到 `i+1` 逆时针，因此从左到右的弦上正 bulge 向弦下方凸出（旧 `brep/dxf/dxf-import.ts` 的拱点方向与 DXF 规范相反，属历史遗留，不在新命名空间沿用）。`SPLINE` 用控制点凸包（上界），`TEXT` 用近似盒。
7. **标准线型**：`dxf.new()` 预置 `CONTINUOUS`/`DASHED`/`HIDDEN`/`CENTER`/`DASHDOT`/`PHANTOM` 六种；§6.5 列出的 `DOT` 不预置，需要时通过 `doc.linetypes.add('DOT', { pattern: [...] })` 或 builder `pattern` 创建。
8. **头变量 `$EXTMIN`/`$EXTMAX`**：写出时始终按 `doc.bounds()` 计算并写入；读入时头变量只保留其首个组码值对（标量），不承诺结构化 extents 数组。此行为记录在契约文档中。
9. **范围边界**：`ELLIPSE`、`INSERT`/`BLOCK` 展开、`HATCH`/`DIMENSION`/`MTEXT` 等仍属非目标（读入按 unsupported 报告）；旧 `dxfExtrude`/旧 `dxf-import.ts` 的整合若需要 ELLIPSE/INSERT 能力，另立需求补入，不在本命名空间本期擅自扩面。
10. **已知有损/近似行为文档化**：R12 输出 `LWPOLYLINE`→`POLYLINE`、`SPLINE` 采样为 `POLYLINE` 且无写侧警告通道；R2000 写出器不写 `SPLINE.fitPoints`；输入样条只有 fitPoints 时按控制点近似。均作为当前契约写在 `docs/dxf-contract.md` §4/§6，后续若要消 loss 另立条目。
