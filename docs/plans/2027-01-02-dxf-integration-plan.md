# faijs DXF 读写、2D 轮廓层与拉伸链路整合方案

状态：已落地（2027-01-02；旧 `dxf-import` 兼容子路径已在 v0.60.0 发布后删除）　日期：2027-01-02　落地仓库：`faijs`

## 0. 用户原话（原始需求，逐字记录）

> 然后，按照你前面的分析写一份详细的整合方案：
> 整合建议（按分层收口，避免再造第三套实现）：
> 让新 dxf 成为唯一的 DXF 读入 / 文档模型。先在 dxf 里补齐读入侧需求：ELLIPSE 实体（模型 + 读写）、INSERT 展开（或至少把块内实体展开为普通实体并记 warning），统一 “70 缺省闭合” 规则并写成防回归测试；这样旧解析器 parseDxfEntities 就可以退休。
> 抽出纯 2D 轮廓层：DxfDocument 实体 → 闭合环提取 + bulge→arc / SPLINE 采样 → 复用 geometry2d/nesting.ts 的 classifyNested 做外轮廓 / 孔洞分组 → 输出 Blueprint 或 cad.profile 的 ProfileLoop 段数据。这层纯 TS、不碰 BREP，SVG 链路（svg-to-solid 的路径解析）也能复用它做嵌套分组。
> 拉伸路径统一到 cad.profile + cad.extrude：旧 dxfToSolid/dxfEntitiesToWires 收敛为薄适配 ——dxf.readDXF(text) → 轮廓抽取 → Blueprint/profile（自带自交校验、闭合容差、plane、孔洞处理）→ cad.extrude。这样 cad.dxfExtrude 就和官方推荐的 cad.profile + cad.extrude 同一语义，不再自己维护一套 makeFace/addHolesInFace/fuse；targetLongSide 缩放放在轮廓层或产物层做一次即可。SVG 同理，最终形成 “DXF / SVG / 草图 / 文本 → 2D 轮廓 → 同一套面化 + 拉伸 + 布尔” 的单管线。
> 写出侧：packages/sheetmetal/src/dxfFns.ts 还有第三套手写 R2000 DXF writer（带 MTEXT、分层、句柄是唯一递增的，实现得比新 dxf 的 R2000 写更严谨）。可以在新 dxf 修好 R2000 句柄 / MTEXT（或 sheetmetal 用 TEXT 替代 MTEXT）后，把 sheetmetal 的 DXF 输出迁到 DxfDocument，消除两套组码维护；过渡期保留 sheetmetal writer 可接受。

> 前置要求（上一轮，已落地）：好的，请先完成：新 dxf 的内部 bug（P0：R2000 句柄、builder pattern、bulge bounds）+ 补 docs/dxf-contract.md/ 类型测试与需求对齐裁决

### 0.1 本方案的前置事实

- 前序需求文档为 `docs/plans/2027-01-01-dxf-namespace-api-requirements.md`，其 §11 已裁决：dxf 错误采用同步 `throw FaijsError` + `doc.warnings`、不套 Result；R2000 句柄重编；bulge bounds 按 ezdxf 口径；原裁决标准线型 6 种；`ELLIPSE / INSERT / BLOCK / HATCH / DIMENSION / MTEXT` 原为“非目标，需另立需求”。本方案按用户本轮要求把 **ELLIPSE、INSERT 展开、MTEXT（或 TEXT 替代）、DOT 标准线型（合计 7 种）** 纳入实施范围，作为对前序 §2/§11 第 ⑨ 条的范围修订。
- 前序 P0 修复已提交（提交 `95c41f8c`），包括 R2000 写出句柄重编、builder `.layer({pattern})` 语义、`bounds()` 计入 bulge 圆弧极值，以及 `docs/dxf-contract.md` / `docs/dxf-contract.zh.md` / `docs/dxf-contract.i18n.yaml` 和 `packages/core/test-d/dxf.test-d.ts`。
- 本文件只是实施方案，不修改任何源代码、测试或既有契约文档；实施按下面阶段推进时，每一阶段再同步改代码与文档。

### 0.2 追加要求（2027-01-02，逐字记录）

> 这些问题都解决了吗？
> P1（功能 / 数据完整性问题）
> $EXTMIN/$EXTMAX 读写没真正实现：readHeader 每个头变量只取第一个值对（dxf/read.ts:90-120），$EXTMIN 的 y/z 丢掉，只留一个标量；写头时又完全忽略 doc.header 里的值，现场用 doc.bounds() 重算（write.ts:150-177）。
> SPLINE 多处静默降级 / 丢数据：
> R2000 写 SPLINE 不写 fitPoints（write.ts:507-522，74 组码固定 0），往返丢 fitPoints；
> readDXF 读 SPLINE 时 knots 数量不匹配就静默重新生成夹持节点，weights 长度不匹配就静默丢弃（read.ts:408-419），没有 warning；
> addSpline({ fitPoints }) 直接把 fitPoints 当控制点用（document.ts:385-386），拟合点样条的几何语义是错的，且没有 warning（读入侧反而有 warning）。
> 外部 DXF 版本支持过窄：readDXF 只认 AC1009/AC1015（read.ts:469-472），现代 CAD/ezdxf 默认导出的 AC1018/AC1021/AC1024/AC1027/AC1032 全部直接 E_DXF_UNSUPPORTED_VERSION。作为 “读外部 DXF 做比对” 的底座，实践上很容易被卡住；需求虽限定 R12/R2000，但至少要评估是否兼容读高版本中的同子集实体。
> 若干静默语义丢失：
> LAYER 的负颜色（表示图层关闭）被 Math.abs 洗掉、290 plot 未读（read.ts:193,201）；
> POLYLINE 的 z/30 丢弃，3D polyline 会被静默压平（read.ts:356-359）；
> BLOCKS 段里的 INSERT/ 块内容整段静默忽略（读取只处理 HEADER/TABLES/ENTITIES，read.ts:492-503），只有 ENTITIES 里的 INSERT 会记 warning，不满足需求 “不得静默丢失且不报告”。
> 标准线型少了需求列出的 DOT（document.ts:45-52 只有 6 种）。缺 addEllipse、doc.blocks 属需求允许的取舍，可接受。
> P2（工程 / 测试）
> 测试只有 packages/core/test/dxf/dxf.test.ts 一个文件、以自洽往返为主；需求 §9 要求的 “ezdxf 生成样本固化成的 .dxf 夹具与断言” 没有落地（packages/fixtures 下没有 .dxf 夹具）。dxf-import.test.ts 是旧解析器的测试，不覆盖新 dxf。

> 这些问题必须也都要解决啊

裁定：以上 P1/P2 全部纳入本方案实施范围，与四条整合建议一并交付；不得只记录为“已知边界”或留待后续需求。§4.6、§4.2、§4.4、§9、§11、§12 已逐条落为实施项与验收判据。

## 1. 现状盘点

### 1.1 当前并存的三套 DXF 相关实现

| 层 | 位置 | 能力 | 主要缺口/问题 |
|---|---|---|---|
| 新 `dxf` 文档模型与编解码 | `packages/core/src/dxf/`（`types.ts` / `document.ts` / `read.ts` / `write.ts` / `builder.ts` / `index.ts`） | 纯 TS；`dxf.new` / `readDXF` / `writeDXF` / `beginDrawing`；版本 R12 / R2000；实体 LINE / CIRCLE / ARC / POINT / LWPOLYLINE / POLYLINE / SPLINE / TEXT；图层、6 种标准线型、句柄重编、bulge bounds、warnings | 无 ELLIPSE；BLOCKS 段不处理、ENTITIES 的 INSERT 只记 warning；缺 70 组码默认不闭合（与旧导入器相反）；SPLINE `fitPoints` 读取被近似/写出丢失；R2000 写侧不写 fitPoints；无轮廓提取；无 MTEXT |
| 旧 DXF 导入器与拉伸 | `packages/core/src/brep/dxf/dxf-import.ts` + `dxf-to-solid.ts` | 独立组码解析器 `parseDxfEntities`；支持 LINE / CIRCLE / ARC / LWPOLYLINE / POLYLINE + bulge / ELLIPSE / SPLINE；BLOCKS + INSERT 展开（平移/旋转/等比平均缩放/行列阵列）；图层 include/exclude（大小写不敏感）；`dxfEntitiesToWires` 贪心端点链式组环；`importDxfProfiles` 采样 wire 后用 `classifyNested` 分内外轮廓；`dxfToSolid` 自己做 makeFace → addHolesInFace → 长边缩放 → extrude → fuse → 居中 | 与 `dxf` 模型两套解析/两套语义；缺 70 默认闭合；bulge 拱点方向与 DXF 规范相反（历史遗留，旧测试断言 `bulge=0.5` 拱点在弦上方，ezdxf 规范为弦下方）；INSERT 圆形/圆弧只取 `sqrt(|sx*sy|)` 平均缩放，非均匀缩放失真；INSERT 不递归、跳过块内 INSERT/TEXT；无 warning 通道；错误的 bulge 和采样会静默变成错形状 |
| sheetmetal 独立 writer | `packages/sheetmetal/src/dxfFns.ts` | 手写 AC1015 R2000 writer；`flatPatternToDXF` / `multiPatternToDXF`；唯一递增句柄 + 先 body 后按 `seedHex()` 写 `$HANDSEED`；5 个制造图层（OUTLINE/HOLES/BEND_LINES/FORM_CUTS/TEXT）及颜色；LINE / ARC / CIRCLE / SPLINE / LWPOLYLINE / MTEXT（带组码 41 参考宽度）；`$INSUNITS=4` | 第三套 DXF 组码实现，与新 `dxf` 的 R2000 writer 各自维护；新 `dxf` 目前不认 MTEXT，读写它的产物会丢注释/告警 |

### 1.2 旧拉伸入口与旁路

- `cad.dxfExtrude`（`packages/core/src/extra/ops/dxf-extrude.ts`）和 `cad.svgExtrude`（`extra/ops/svg-extrude.ts`）都是已标 `@deprecated` 的编辑器兼容 creator：`dxfExtrude` 调 `dxfToSolid`，`svgExtrude` 调 `svgToSolid`；两者另做 `placeOnFace`（`faceCenter` 时旋转到 `faceNormal` 并沿法向推 `depth/2`）与 `fromBrep` 登记。
- `packages/core/src/brep/svg/svg-to-solid.ts` 自带 `extractSvgPaths` / `parseSVGPathToWires` / `classifyHoles` / `svgToSolid`，与 `dxfToSolid` 是“同一骨架各写一遍”：各自 makeFace → addHolesInFace → extrude → fuse → 缩放/居中；`classifyHoles` 已复用 `geometry2d/nesting.ts` 的 `classifyNested`。
- `packages/core/src/api/profile.ts` 的 `cad.profile` 已具备：`Blueprint` / `ProfileLoop[]` 双输入、`ensureClosedBlueprints` 闭合检查与容差、`findSelfIntersection` 自交/重叠拒绝、`organiseBlueprints` 嵌套=孔/不相交=独立岛、`plane` / `planeOffset`、`as:'face'|'wire'`；下游 `cad.extrude` 共用同一套 BREP 面拉伸语义。
- `cad.load`（`extra/ops/load.ts`）注释和错误文案声称支持 `.svg/.dxf`，但当前格式白名单/分支只落 STEP/BREP（STL/3MF 被导流到 `cad_mesh.load`），需要作为本方案关联项决定“恢复路由”还是“修正文案”。
- 公共子路径 `@faicad/faijs/dxf`、`@faicad/faijs/brep/dxf/dxf-import`、`@faicad/faijs/brep/svg/svg-to-solid` 都在 `packages/core/package.json` 的 `exports` 中；`test-d/exports-subpaths.test-d.ts` 由 `gen-type-tests.mjs` 生成，任何导出面调整都要过类型测试、API 覆盖门禁和文档同步门禁。

### 1.3 必须统一的分歧行为（现状对照）

| 行为 | 新 `dxf` 现状 | 旧 `dxf-import` 现状 | 整合后的唯一口径 |
|---|---|---|---|
| polyline 70 组码缺省 | 缺省视为不闭合 | 缺省视为闭合（兼容省略 70 的旧导出器） | **缺省闭合**；显式 70 bit0=0 仍是不闭合；写出一律显式写 70（见 §4.3） |
| bulge 圆弧方向 | 读模型保留 bulge，`bounds()` 按 ezdxf 公式计入极值；无导出曲线 | 自定义拱点公式，正 bulge 凸向弦左上方，与 DXF 规范相反 | 统一采用 DXF 规范/ezdxf 口径：`bulge = tan(sweep/4)`，正 bulge 为从顶点 a 到 b 的逆时针弧；修复旧方向错误并更新历史断言 |
| ELLIPSE | 不支持 | 全椭圆精确边，部分椭圆采样折线 | 文档模型一等实体；`Curve2dObj` 椭圆的精确曲线；部分椭圆作为开口曲线参与链式组环 |
| INSERT / BLOCKS | BLOCKS 不读，INSERT 记 warning 丢弃 | 展开 LINE/CIRCLE/ARC/ELLIPSE/SPLINE/POLYLINE，支持旋转/缩放/阵列；圆形/圆弧只按平均缩放；不递归 | 读时展开为普通模型空间实体并记 warning；支持嵌套、基点、旋转、缩放、行列阵列；非均匀缩放圆/弧转椭圆或精确变换；不支持的成员/缺失块/环引用记 warning |
| SPLINE fitPoints | 读入时 fit-only 当控制点近似，R2000 写侧丢弃 fitPoints | fitPoints 优先，按 fit 点折线采样；有控制点才 de Boor | 文档模型保留 `fitPoints` 与控制点两组数据；完整控制点/节点保留精确 BSpline；fit-only 写侧保留 fit 点字段，轮廓抽取按旧行为折线采样并记 warning |
| 图层过滤 | `query` 只按过滤对象匹配，未覆盖 include/exclude 语义 | `include` / `exclude` 互斥、默认大小写不敏感、按层分组 | 轮廓抽取提供同等 `layer` / `include` / `exclude` / `caseInsensitive` 选项，统一在抽取入口实现 |
| 嵌套分组 | 无 | 采样 wire 点集后走 `classifyNested` | 抽出纯 2D 轮廓层，统一 `classifyNested`；`organiseBlueprints` 也委托 `classifyNested`（`Blueprint` 提供采样点 + 首曲线中点 probe + 精确 `isInside` containsPoint，保持曲线/凹形轮廓语义） |
| 面化/拉伸/融合/居中 | 无 | `dxfToSolid` / `svgToSolid` 各写一套 kernel 调用 | 共用 `cad.profile` 的 `buildProfileShape` + `cad.extrude` 的同一内部拉伸核心；旧 creator 只留参数/错误/放置适配 |
| 写出 writer | `writeDXF` 纯 TS R2000（无 MTEXT、无 fitPoints 写出） | 无 | `dxf` 单一 writer；sheetmetal 的 `dxfFns.ts` 迁移后删除手写 writer；过渡期保留 |

## 2. 目标、非目标与设计原则

### 2.1 目标

1. **唯一 DXF 读入/文档模型**：所有 DXF 读入都经过 `dxf.readDXF` → `DxfDocument`；补齐 ELLIPSE、INSERT 展开、统一的 70 缺省闭合规则、SPLINE fitPoints 保留，使旧 `parseDxfEntities` 退休。
2. **唯一纯 2D 轮廓层**：新增不碰 BREP、纯 TS 的轮廓提取/嵌套分组模块，输入 `DxfDocument` 或 SVG 路径曲线，输出精确 `Blueprint`（及可选 `ProfileLoop` 段数据）；DXF 与 SVG 共用。
3. **唯一面化/拉伸/布尔管线**：DXF / SVG / 草图 / 文本最终都走 `Blueprint` / `ProfileLoop` → `buildProfileShape`（自交、闭合、plane、孔洞）→ 统一拉伸核心 →（需要时）融合/布尔；`cad.dxfExtrude`、`cad.svgExtrude` 降为薄适配，语义与 `cad.profile` + `cad.extrude` 相同；`targetLongSide` 只缩放一次。
4. **唯一 DXF 写出**：`sheetmetal/src/dxfFns.ts` 迁移到 `DxfDocument` + `writeDXF`；先补 MTEXT（或用 TEXT 替代，见 §8 决策点），过渡期允许保留旧 writer。
5. **契约与测试同步**：`docs/dxf-contract.md` 双语、类型测试 `test-d/dxf.test-d.ts`、旧测试迁移、防回归测试和 conformance 用例同步更新，门禁全部通过；用户列出的 P1（`$EXTMIN/$EXTMAX`、SPLINE、高版本读取、LAYER 关闭/plot、3D polyline、BLOCKS、DOT）与 P2（ezdxf `.dxf` 夹具与独立断言测试）必须全部关闭，不得留作已知边界。

### 2.2 非目标

- 不做完整 DXF：不实现 HATCH / DIMENSION / 3DFACE / 3DSOLID / 图片 / 二进制 DXF / 对象启用器 / R2007+ 专属特性 / 图纸空间布局打印。
- 不新增脚本面命名空间或 `cad.*` 新 op；不改变草图、`cad.profile`、`cad.extrude` 的既有语义和参数面；不改变 `cad_mesh`。
- 不为了统一而把 BREP 句柄塞进 `dxf` / `geometry2d`；轮廓层不得 import `brep` / 内核句柄 / Node 专有 API。
- 不做运行时“某类实体失败就降级成别的引擎/别的路径”的回退：能静态判定的能力缺失在入口校验并明确报错或 warning。
- 不改写已发布包的版本号；不引入 Python 或第三方 DXF 库进入交付代码；ezdxf 只作开发机对拍基准。

### 2.3 设计原则

- **单向分层**：`dxf`（纯文档/编解码）→ 纯 2D 轮廓层（`geometry2d` + dxf 曲线适配）→ `api/profile` + `api/extrude`（BREP 面化/拉伸）→ 旧 creator / sheetmetal 薄适配。反向依赖一律禁止。
- **几何精确优先**：文档模型和 `Blueprint` 保留圆弧、圆、椭圆、NURBS；只有嵌套分类的包含判定和 R12 降级 / fit-only SPLINE 才采样。采样只用于分类和退化输出，不成为主几何。
- **兼容优先、语义纠错显式化**：能保持的旧行为（70 缺省闭合、旧 volume/面积基准、错误码映射）保留；确属旧 bug 的（bulge 方向、平均缩放替代椭圆）修复并在契约/测试中以 `GOTCHA` 记录变更。
- **每阶段可独立验收**：每阶段先写能判红的测试再改实现；阶段完成即跑对应包测试与静态门禁，全部通过后才进入下一阶段。

## 3. 目标架构

### 3.1 读入与拉伸数据流

```text
DXF 文本 ── dxf.readDXF() ──▶ DxfDocument（纯文档模型；含 warnings）
                                  │
                                  ▼
                     dxf 实体 → Curve2dObj[]（精确曲线）
                                  │
SVG 文本 ── parseSvgPathToCurves() ──▶ Curve2dObj[]（纯 2D，含变换）
                                  │
                                  ▼
              纯 2D 轮廓层（geometry2d/contours）
              闭合环提取（端点链式/闭合实体）
              → bulge→arc / ELLIPSE→ellipse / SPLINE→bspline 或采样
              → 采样点/bbox/signedArea → classifyNested 分组（外轮廓+孔）
              → 输出 Blueprint[] / ContourGroup[] / 可选 ProfileLoop[]
                                  │
草图 / 文本 ── 直接产出 Blueprint / ProfileLoop ──► 同一入口
                                  │
                                  ▼
                 buildProfileShape（自交校验、闭合容差、plane、嵌套=孔）
                                  │
                                  ▼
                 buildExtrudeShape（与 cad.extrude 同一内部实现）
                                  │
                     ┌────────────┴────────────┐
                     ▼                         ▼
           cad.profile + cad.extrude      旧 creator 薄适配
           （公开语义、不隐式 fuse）      dxfExtrude / svgExtrude
                                          （targetLongSide、faceCenter、
                                           Result/错误码、legacy fuse/居中）
```

### 3.2 写出数据流

```text
sheetmetal FlatPattern / PlacedPattern[]
        │  组装（transform、图层、颜色、MTEXT/TEXT）
        ▼
DxfDocument（dxf.new('R2000') / beginDrawing）
        │  writeDXF
        ▼
R2000 DXF 文本
```

### 3.3 模块归属与职责

| 模块/文件 | 层 | 职责 | 允许依赖 |
|---|---|---|---|
| `packages/core/src/dxf/`（现有 + 扩展） | 纯文档/编解码 | `DxfDocument`、实体模型、`readDXF`/`writeDXF`、warnings、ELLIPSE/INSERT/SPLINE/MTEXT 支持 | 仅 `api/faijs-error`（现状）；可加 `geometry2d` 仅用于曲线转换模块，不得碰 BREP |
| `packages/core/src/geometry2d/contours.ts`（新增） | 纯 2D 几何 | 通用 `ContourLoop` / 链式组环 / 曲线采样 / `classifyNested` 分组 / 输出 `Blueprint`；不感知 DXF 实体类型 | `blueprint.ts`、`curve2d.ts`、`nesting.ts`、`bbox2d.ts` |
| `packages/core/src/geometry2d/svg-to-curves.ts`（新增/拆分） | 纯 2D 几何 | SVG `<path>`/基本形状 → `Curve2dObj[]` / `Blueprint`；仿射变换；SVG 嵌套分组复用 contours | `curve2d.ts`、`blueprint.ts`、`contours.ts`；不得 import BREP |
| `packages/core/src/dxf/contours.ts`（新增） | dxf → 2D 适配 | `DxfDocument` 实体 → `Curve2dObj[]`；实体类型到曲线的精确/采样规则；图层过滤；bulge 公式；调用 `geometry2d/contours.ts` | `./types.ts`、`geometry2d/curve2d`、`geometry2d/blueprint`、`geometry2d/contours` |
| `packages/core/src/api/contour-bridge.ts`（新增，可选） | 2D → profile 适配 | `Blueprint` ↔ `ProfileLoop` 段数据转换（圆拆半弧、spline 节点转 multiplicities 等）；不参与内部面化主路径时可只做导出/兼容 | `geometry2d`、`api/profile.ts` 类型 |
| `packages/core/src/api/profile.ts` + `api/extrude.ts` | BREP 面化/拉伸 | 抽出可供内部调用的 `buildExtrudeShape`（现 `extrude` op 的内部实现），`buildProfileShape` 保持唯一面化入口 | `brep`、`api`、`geometry2d` |
| `packages/core/src/extra/ops/dxf-extrude.ts` / `svg-extrude.ts` | 旧 creator 薄适配 | 读取资产文本 → 新链路；保留 `dxf`/`svg`/`depth`/`targetLongSide`/`faceCenter`/`faceNormal` 参数、deprecated 标记、旧错误码映射、面放置 | 新 `dxf`、轮廓层、共享 profile/extrude 核心、`placeOnFace` |
| `packages/core/src/brep/dxf/dxf-import.ts` | 兼容壳（过渡） | 旧导出函数改为委托新 dxf + 轮廓层的 deprecated 薄壳，不再自带解析逻辑；下一破坏性版本删除 | 新 `dxf`、轮廓层、BREP 内核（仅有 wire 输出需求的兼容壳） |
| `packages/core/src/brep/dxf/dxf-to-solid.ts` | 内部兼容壳/删除 | 内部不再使用；若需保留旧导出则委托共享拉伸 helper | 共享 profile/extrude 核心 |
| `packages/core/src/brep/svg/svg-to-solid.ts` | 兼容壳/薄适配 | `svgToSolid` 走共享管线；`parseSVGPathToWires`、`classifyHoles` 保留签名并委托纯 2D 层 | 纯 2D 层、共享 profile/extrude 核心 |
| `packages/sheetmetal/src/dxfFns.ts` | 写出适配 | 组装 `DxfDocument` → `writeDXF`；保留 `flatPatternToDXF` / `multiPatternToDXF` 的 `Result<string>` 接口 | `@faicad/faijs/dxf`（或 core 导出） |

## 4. 阶段一：把新 `dxf` 补全为唯一 DXF 文档模型

### 4.1 ELLIPSE 实体（模型 + 读写 + bounds）

1. **类型**（`dxf/types.ts`）：新增 `DxfEllipse` 加入 `DxfEntityType` 与 `DxfEntity` 联合：
   - `type: 'ELLIPSE'`
   - `center: DxfPoint2`（组码 10/20）
   - `majorAxis: DxfPoint2`（组码 11/21 的**矢量偏移**，从中心指向长轴端点，不是绝对端点；沿用 DXF 原义并在 JSDoc 写明）
   - `ratio: number`（组码 40，短轴/长轴，`0 < ratio <= 1`；超出范围报 `E_DXF_BAD_ARGS`）
   - `startParam: number`、`endParam: number`（组码 41/42，单位为**弧度**，全椭圆为 `0` 到 `2π`；内存中全部弧度，仅编解码边界不转度，因为 DXF 这两个组码本身即参数弧度）
   - 可选 `extrusion?: [number, number, number]` 仅当读入 210/220/230 非默认时保留/告警，模型平面仍按 XY 处理（见 §4.2 的 OCS 规则）。
2. **模型工厂**（`dxf/document.ts`）：`DxfModelspace.addEllipse(center, majorAxis, ratio, opts?: { startParam?: number; endParam?: number } & DxfAttribs)`；参数校验全部走 `dxfError(E_DXF_BAD_ARGS, ...)`；返回创建的实体对象（与其它 add* 一致）。
3. **读**（`dxf/read.ts`）：
   - 识别 `ELLIPSE` 实体并填全部字段；缺失 40 按 1，缺失 41/42 按 0/2π；非法 ratio/零长轴记 warning 并跳过；
   - `DxfModelspace` 类型过滤支持 `'ELLIPSE'`；`query({ type: 'ELLIPSE' })` 可用；
   - `bounds()` 精确计入椭圆极值：用参数方程对 x/y 求驻点或按 ezdxf 等价公式取全/部分椭圆极值（不得只取中心+轴端点盒）。
4. **写**：
   - R2000：原生 `ELLIPSE`（`AcDbEntity` + `AcDbEllipse`，10/20/30、11/21/31、210/220/230 默认 0/0/1、40 ratio、41 start、42 end）；保持句柄由统一 `Handles` 分配。
   - R12：DXF R12 无 ELLIPSE 实体，按既有 R12 降级策略采样为 `POLYLINE` 顶点（采样密度沿用 `sampleSpline` 同级参数，建议每 π/16 至少 2 段，端点包含起始/终止参数）；在 `docs/dxf-contract.md` 的版本降级表写明。
5. **测试**：`packages/core/test/dxf/dxf.test.ts` 增补全椭圆、部分椭圆、旋转长轴、ratio 校验、bounds、R2000 往返（读回字段一致、面积近似）、R12 降级采样、ezdxf 生成的 ELLIPSE 夹具对拍；`test-d/dxf.test-d.ts` 增补 `addEllipse` 正向/负向类型断言。

### 4.2 INSERT / BLOCKS 展开

1. **读取策略**：`dxf.readDXF` 在读取 BLOCKS 段时把块定义收集到内部表（`name → { basePoint, members }`，成员包含块内嵌套 INSERT、LINE/CIRCLE/ARC/ELLIPSE/LWPOLYLINE/POLYLINE/SPLINE/POINT/TEXT 等），**BLOCKS 段及块内内容不再整段静默忽略**；ENTITIES 段的 `INSERT` 在读取阶段展开为普通实体并按原顺序进入 `modelspace`。BLOCKS 中未被任何 INSERT 引用、或没有 ENTITIES 段只有块定义的旧导出形态，必须按明确规则处理并记 warning（不得静默丢弃）：若存在 ENTITIES 段则未引用块定义记 `E_DXF_BLOCK_UNREFERENCED`；若无 ENTITIES 且无 INSERT 的旧形态，按旧导入器“块内几何直接作为图形输出”的兼容策略展开（标记为兼容行为），或至少对块定义成员逐个展开并把来源写入 warning，规则在契约中写死并有夹具测试。
2. **展开变换**（与 DXF 语义、旧导入器对齐）：
   - 每个成员点先减去块基点 `basePoint`，再乘缩放 `(sx, sy)`（组码 41/42，默认 1），再绕插入点逆时针旋转组码 50（度→弧度），最后平移到 INSERT 插入点（10/20）；成员实体自身的图层/线型/颜色属性保留（不自动继承 INSERT 图层，保持与旧导入器一致，差异记录在契约）；
   - 行列阵列：组码 70/71 行列数（默认 1），44/45 间距；展开 `rows × cols` 份，阵列偏移按 DXF MINSERT 语义随 INSERT 旋转/缩放到世界坐标（旧实现是在旋转后直接加偏移，方案中要统一为规范语义并加测试；若确与历史输出冲突，以 DXF 规范为准并在迁移说明列出）；
   - 嵌套 INSERT：递归展开，带环引用检测（沿当前展开栈出现同名块 → 记 warning 并跳过该分支）和最大深度保护（建议 8 层，超过记 warning 并跳过）；
   - 支持成员类型：LINE、CIRCLE、ARC、ELLIPSE、LWPOLYLINE、POLYLINE（含 bulge）、SPLINE、POINT、TEXT（能精确变换的精确变换：LINE 端点、圆/圆弧中心+半径/角度、椭圆中心+长轴矢量+ratio、SPLINE 控制点/拟合点、多段线顶点/bulge、TEXT 位置/高度/旋转；**非均匀缩放**下圆/圆弧按精确仿射变为椭圆（圆弧变为部分椭圆，参数范围按原起止角映射），不再使用旧的平均缩放近似；如实现成本超预期，至少记 `E_DXF_INSERT_SKEW_APPROX` warning 并保留精确路径为必须项）；
   - 不支持成员类型（如 HATCH、DIMENSION、MTEXT 若未在本期支持、3DSOLID 等）→ 记 warning `E_DXF_UNSUPPORTED_ENTITY`（含块名、实体类型、源 handle/行号）并跳过；`strict: true` 时是否升级为错误：沿用契约“`strict` 只把 UNSUPPORTED_ENTITY 升级为 throw”，INSERT 展开提示类 warning（如展开成功、缺失块、环引用）不因 strict 抛错；
   - 缺失块定义、块成员为空、非默认 OCS（210/220/230 非 0/0/1）→ warning；OCS 非默认时本期不做一般 OCS 变换，跳过该实体（避免静默错几何）；
   - 文档说明：`dxf` 只负责“读入时展开”，写侧不重建 BLOCKS/INSERT；`doc.toDXF()` 输出的是展开后的普通实体（与 `toJSON` 一致）。
3. **warnings**：新增/明确 `DxfReadWarning.code` 取值（可继续用 `DxfErrorCode` 字符串或新增 warning 常量，保持 `code` 为字符串）：
   - `E_DXF_UNSUPPORTED_ENTITY`（原有）
   - `E_DXF_INSERT_EXPANDED`（信息级：某 INSERT 已展开，含块名/份数）
   - `E_DXF_INSERT_MISSING_BLOCK`（缺失块定义）
   - `E_DXF_INSERT_CYCLE`（块引用环）
   - `E_DXF_INSERT_UNSUPPORTED_MEMBER`（块内不支持的成员）
   - `E_DXF_BLOCK_UNREFERENCED`（块定义未被引用；处理方式见本节第 1 条）
   - `E_DXF_UNSUPPORTED_OCS`（非默认拉伸方向/OCS）
4. **测试**：块基点 + 平移 + 旋转 + 等比缩放、非均匀缩放圆→椭圆、行列阵列（含旋转）、嵌套 INSERT、环引用终止、缺失块 warning、strict 行为、写回后实体顺序与展开结果一致；旧 `dxf-import.test.ts` 的 `GOTCHA(insert)` 场景迁移到新 `dxf` 测试并保留等价断言。

### 4.3 统一“70 缺省闭合”规则

- **裁定**：polyline 的组码 70 缺失时，`closed = true`（缺省闭合）；显式 70 且 bit0=0 → `closed = false`；显式 70 且 bit0=1 → `closed = true`；首尾顶点在容差内重合不改变 `closed` 字段本身，但轮廓抽取把它视为闭合环（避免零长/断口）。
- **读写位置**：
  - `dxf/read.ts` 的 `LWPOLYLINE` / `POLYLINE` 解析：缺失 70 → `closed: true`；显式 70 按 bit0；
  - `dxf/write.ts`：无论 R12 还是 R2000，写出 polyline 时**始终显式写 70**（闭合写 1，不闭合写 0），避免二次读回产生歧义；
  - `dxf/contract.md` 补记此规则并标注它与 DXF 默认 0 的差异（为兼容历史导出器）；新 `dxf` 原有测试中“缺 70 为开放”的断言同步修正。
- **防回归测试**（`packages/core/test/dxf/dxf.test.ts`，带 `GOTCHA:` 注释）：
  1. 省略 70 的 LWPOLYLINE/POLYLINE 读入后 `closed === true`，轮廓抽取产出闭合环；
  2. 显式 `70=0` 的开放 polyline 读入 `closed === false`，轮廓抽取不得自动补弦；
  3. 显式 `70=1` 闭合；首尾重复点 + `70=0` 的环处理；
  4. 读写往返：任意 `closed` 值写出再读回不变；检查写出文本始终包含 70 组码。

### 4.4 SPLINE fitPoints 与控制点（P1 全量修复）

- **模型**：`DxfSpline` 保留 `controlPoints`、`degree`、`knots`、`weights?`、`fitPoints?`；允许 `controlPoints` 为空数组而 `fitPoints` 非空的 fit-only 形态（类型与 JSDoc 明确“二者至少一个非空”）；新增可选 `closed` 表达（70 bit0），与 knot 周期语义对齐。不得再把 `fitPoints` 复制/别名为 `controlPoints`。
- **`addSpline({ fitPoints })` 修复**（`document.ts:381-425`）：
  - `controlPoints` 与 `fitPoints` 分别独立保存；仅 `fitPoints` 时 `controlPoints` 置空并在实体上记录 `fitOnly` 语义（可通过字段组合判断，不新增冗余必填字段），不再 `opts.controlPoints ?? opts.fitPoints`；
  - 两者都为空或控制点数不足时报 `E_DXF_BAD_ARGS`；对 fit-only 输入在 JSDoc/契约标注“仅拟合点，轮廓抽取按 fit 点采样”，如果需要可记 warning（写侧无 warning 通道时由文档说明）；
  - `evalSpline` / `sampleSpline`：有控制点/合法 knots 走 de Boor；fit-only 不得把 fit 点当控制点求值，改为明确的 fit 点插值/采样实现（与阶段二轮廓采样共用），或对 `evalSpline` 抛 `E_DXF_BAD_ARGS` 并在 doc 注明；测试覆盖 `addSpline({ fitPoints })` 不再产出错误几何。
- **读入**（`read.ts:368-421`）：
  - 控制点 + knots 有效时保留精确 BSpline 数据；`fitPoints` 只要存在就保留到模型（现在仅 `ctrl.length >= 2` 时才写入 `fitPoints`，fit-only 丢失，修复为始终保留）；
  - `knots.length !== controlPoints.length + degree + 1`：不再静默重新生成夹持节点，必须记录 warning `E_DXF_SPLINE_BAD_KNOTS`（说明期望/实际长度）并按契约修复（仅此 warning 路径生成 clamped uniform knots；`strict` 可选升级策略按既有契约仅针对 UNSUPPORTED_ENTITY，这里保持 warning）；
  - `weights.length !== controlPoints.length`：不再静默丢弃，记录 warning `E_DXF_SPLINE_BAD_WEIGHTS` 并按契约处理（缺省 1 或丢弃并说明），测试断言 warning 存在；
  - 控制点为空且 fit 点存在：保留 fit-only 实体并记信息级 warning `E_DXF_SPLINE_FIT_ONLY`，不得静默近似。
- **写出**：
  - R2000：有精确控制点/节点时写控制点模式（含 knots、weights）；仅 fitPoints 时写 fit-point 模式（组码 11/21 重复点、71 次数、72=0、73=0、74=fit 点数量、75=1，与 sheetmetal 现有 SPLINE 输出一致）；两种模式不混写；写出前校验 `controlPoints`/`fitPoints` 至少一个非空，否则 `E_DXF_BAD_ARGS`；
  - R12：继续按采样 POLYLINE 降级，采样规则统一走 `sampleSpline`/fit 采样，文档注明降级；不得在 R2000 往返中丢 `fitPoints`。
- **轮廓抽取（阶段二消费）**：完整控制数据 → `makeBSpline2d` 精确曲线；fit-only → 按 fit 点顺序折线/采样（与旧导入器行为一致，记 warning），不得静默丢弃。
- **测试**：`addSpline({ fitPoints })` 不再污染 `controlPoints`；R2000 fit-only 往返保留 `fitPoints` 组码 74/11/21；knots/weights 不匹配产生 warning 且不静默；控制点 + fitPoints 混合读写；`evalSpline`/`sampleSpline` fit-only 行为；R12 降级；ezdxf 生成的 fit-only/control-point 夹具。

### 4.5 MTEXT（与 sheetmetal 写出迁移配套，方案二选一）

现状 sheetmetal 输出使用 MTEXT（单行角度标注 `∠90° U/D` + 组码 41 参考宽度），新 `dxf` 尚无 MTEXT 模型且读到时记 `E_DXF_UNSUPPORTED_ENTITY`。两条路线二选一，建议 **路线 A**：

- **路线 A（推荐）：dxf 增加最小 MTEXT 支持**：
  - 模型新增 `DxfMText`：`type: 'MTEXT'`、`text`（保留换行 `\P` 原始字符串或解码后字符串 + 写出编码策略，契约明确）、`position: DxfPoint2`、`height`、`width`（组码 41，0 表示不限）、`rotation`（弧度，组码 50）、`attachment`（组码 71，默认 1）、`style`；公共 `DxfAttribs` 继承；
  - R2000 读写，读入不丢弃、写侧 `AcDbMText` 子类标记与现有 sheetmetal writer 对齐；R12 无 MTEXT，降级为 TEXT（多行按 `\P` 拆成多行 TEXT 或首行，契约注明）；
  - `addMText(...)` 工厂、query/类型测试/API 覆盖同步；
  - 代价：小幅增加模型与 codec 工作量，但能无损承接 sheetmetal 输出及一般 DXF 注释。
- **路线 B（最小改动）：sheetmetal 用 TEXT 替代 MTEXT**：在迁移 sheetmetal writer 时把 `writeMText` 改为 `TEXT` 实体（单行标注完全可表达），同步修改 sheetmetal 测试对 `MTEXT`/`AcDbMText`/组码 41 的断言；`dxf` 仍把 MTEXT 视为不支持并记 warning。代价：输出外观/下游读取习惯变化，且新 `dxf` 仍读不了含 MTEXT 的外部文件。

过渡期：sheetmetal 的旧 writer 保留，不阻塞阶段一/二；待路线确定后再做阶段四迁移。

### 4.6 读入/写出侧 P1 问题全量修复（强制项，不得留作已知边界）

以下每一项都必须在阶段一实现并用单测 + ezdxf 夹具锁定，不允许只在契约里登记为“已知边界”。

#### 4.6.1 `$EXTMIN/$EXTMAX` 与多值头变量（P1）

- **读入**（`read.ts:90-120`）：`readHeader` 改为按头变量收集全部值对；对点/向量类头变量（10/20/30、11/21/31 等重复组码）组装成数值数组（`DxfHeader` 的索引签名已允许 `number[]`），至少保证 `$EXTMIN` / `$EXTMAX` 读回 `[x, y, z]` 而不是只留标量；标量变量保持单值；对未知头变量也不得因配对逻辑丢值或错位。
- **写出**（`write.ts:152-177`）：`writeHeader` 不再忽略 `doc.header`：
  - `doc.header.EXTMIN` / `EXTMAX` 为有效三元数组时按 `doc.header` 原值写 `9/$EXTMIN` + `10/20/30`、`9/$EXTMAX` + `10/20/30`，保证读入→写出不漂移；
  - 两个值缺失时才回退到 `doc.bounds()` 计算并写三元组（z 按 0 或模型 z 范围，与契约一致）；若仅其中一个存在，缺失的那个单独回退 bounds，不互相覆盖；
  - 其它已读入且契约覆盖的标量头变量（INSUNITS/LTSCALE/MEASUREMENT）继续按 doc.header 写，不丢自定义值。
- **测试**：头变量含 `$EXTMIN` 的 10/20/30 三个值读回 `[x,y,z]`；写出使用 `doc.header` 值；缺省时用 bounds 回退；`doc.header.EXTMIN` 与 bounds 不一致时以 header 为准（契约写清优先级）；读→写→读往返一致。

#### 4.6.2 高版本外部 DXF 读取兼容（P1）

- **读入版本集合**：`readDXF` 除 `AC1009`（R12）、`AC1015`（R2000）外，接受 `AC1018`（R2004）、`AC1021`（R2007）、`AC1024`（R2010）、`AC1027`（R2013）、`AC1032`（R2018）的 ASCII DXF，按本模型支持的同一实体子集读取；不再对这些常见版本直接抛 `E_DXF_UNSUPPORTED_VERSION`。未知/未来版本仍报 `E_DXF_UNSUPPORTED_VERSION`（错误信息列出可接受集合）。
- **模型与写出版本**：高版本读入后文档模型仍使用 `R2000` 子集语义；新增只读元信息记录源版本（如 `sourceAcadRelease`，或扩宽 `acadRelease` 并同步类型/契约，二选一确定后写进契约与类型测试）；`doc.toDXF()` 仍默认写 R2000（可选 R12 降级规则不变），不承诺保留高版本专属对象/类/对象启用器。读高版本文件再写出会规范化到目标版本子集，契约明确说明。
- **编码/结构**：`AC1021+` 的 DXF 通常为 UTF-8；字符串输入直接按给定文本处理，字节输入遵循 `ReadDxfOptions.encoding`（契约建议并测试默认/显式 utf-8）；`CLASSES`/`OBJECTS`/`BASES` 等不支持的段按“跳过并可选 info warning”处理，不因看到未知段失败；实体仍只读支持的子集，不支持实体照旧记 warning，不静默丢失；二进制 DXF 继续明确拒绝并报错。
- **测试**：用 ezdxf 生成 AC1015/AC1018/AC1021/AC1024/AC1027/AC1032 的同子集 DXF 夹具（同一组 LINE/CIRCLE/ARC/LWPOLYLINE/ELLIPSE/SPLINE/TEXT，含 UTF-8 文字），`readDXF` 均成功且几何/图层/实体数量一致，未知版本（如虚构 AC9999）仍报错；高版本读入→写 R2000→再读一致。

#### 4.6.3 LAYER 负颜色（关闭）与 290 plot（P1）

- **模型**：`DxfLayer` 增加 `off: boolean`（默认 `false`，表示图层关闭；`plot` 已有字段保留），`DxfLayerOptions` 支持 `off?: boolean`；`add(name, opts)` 校验与默认值补齐，并同步 `test-d` 类型契约。
- **读入**（`read.ts:176-203`）：组码 62 为负值时保留关闭语义：`color = abs(value)`、`off = true`；正值/缺省 `off = false`；读取组码 290：存在且为 0 → `plot = false`，缺省或非 0 → `plot = true`（按 DXF 规范）；不再固定 `plot: true` 或静默 `Math.abs` 洗掉状态。若 290 语义存在版本差异，在契约中写清采用 DXF 组码 290 `0/1` 的规则。
- **写出**：`writeLayerR12` / `writeLayerR2000` 在 `off === true` 时把组码 62 写成 `-color`，否则写正色；R2000 写 290（plot 0/1），R12 无 290 时按契约仅保留负色/说明限制；保证 sheetmetal 迁移后 5 个图层输出不受影响（它们 `off=false, plot=true`）。
- **测试**：负色图层读入 `off=true`、写出再读回保持关闭；290=0 读入 `plot=false` 并写出 290=0；默认图层 `plot=true`；type tests 增加 `DxfLayer.off`、`layers.add({ off: true })`；ezdxf 夹具含关闭图层与不打印图层。

#### 4.6.4 POLYLINE 3D z / elevation 保留（P1）

- **模型**：保留二维模型不变的前提下传递 z：`DxfPolyVertex` 扩展为 `[x, y, bulge?, z?]`（第 3 位仍是 bulge，第 4 位可选 z，兼容现有 2D 元组字面量）；`DxfPolyline` / `DxfLwpolyline` 增加可选 `elevation?: number`（组码 30 / LWPOLYLINE 38）与 3D 标志（POLYLINE 70 bit 8 可由 `z`/elevation 或显式 `threeD?: boolean` 表达），类型测试与契约同步。
- **读入**（`read.ts:334-366`）：POLYLINE 解析读取头组码 30 的 elevation、每个 VERTEX 的组码 30 写入顶点第 4 位 z、70 bit 8 记录 3D 标志；LWPOLYLINE 读组码 38 elevation；不得仅取 10/20/42 丢弃 30。
- **写出**：R2000/R12 在存在 z/elevation（任一非零或 3D 标志）时写出组码 30/38 及相应 70 标志；2D 文件输出保持与现有一致。
- **下游语义**：纯 2D 轮廓层遇到 3D polyline 或顶点 z 非零 / elevation 非零时，不得静默压平成 XY 轮廓：默认记 warning `E_DXF_3D_POLYLINE` 并跳过该实体（或在调用方显式 opt-in 投影时按投影规则处理）；`dxfExtrude` 结果中不得悄悄丢掉 z；错误/警告口径写进契约并测试。
- **测试**：3D POLYLINE 顶点 z 与 elevation 读入保留、写回一致；2D polyline 仍按 `[x,y,bulge?]` 输出；轮廓抽取对 3D 实体产生 warning 且不产生错误 XY 轮廓；type tests 覆盖 4 元组顶点与 `elevation`。

#### 4.6.5 标准线型 DOT 与 `addEllipse` 补齐（P1）

- `STANDARD_LINETYPES`（`document.ts:45-52`）增加需求列出的 `DOT`（如 `{ name: 'DOT', description: 'Dot . . . .', pattern: [0, -2.0] }`，若合同要求特定图案按需求/ezdxf 标准线型表定稿）；`dxf.new()` 默认创建 7 种标准线型（CONTINUOUS/DASHED/HIDDEN/CENTER/DASHDOT/PHANTOM/DOT）；契约文档中的“6 种”更新为实际数量并列出 DOT；测试断言 `doc.linetypes.has('DOT')` 且 pattern 可读写往返。
- `addEllipse` 按 §4.1 实现并加入公开工厂与类型测试（不再是“可接受缺失”）；`doc.blocks` 仍不暴露（可按需求接受，但 BLOCKS 段内容必须在读取时按 §4.2 展开/告警，不得静默忽略）。

#### 4.6.6 其它契约补强与类型测试

- `doc.bounds()` 扩展计入 ELLIPSE、SPLINE 控制点凸包上界、MTEXT/TEXT 近似盒（TEXT 已有约定），并继续保留 bulge 极值修复；`bounds()` 在 3D polyline 不参与 2D 轮廓时不影响原有 2D 输出。
- `test-d/dxf.test-d.ts` 增加 `addEllipse`、`addMText`（路线 A）、`DxfEllipse`、`DxfMText`、`DxfLayer.off`、`addPolyline` z/elevation 类型正/负向断言；`docs/dxf-contract.md` / `.zh.md` / `.i18n.yaml` 同步更新所有已修复行为。

## 5. 阶段二：抽出纯 2D 轮廓层

### 5.1 通用轮廓模型（`packages/core/src/geometry2d/contours.ts`）

新增纯 TS、无 BREP 依赖的 API（库内部 + 可经 `@faicad/faijs/dxf` 或专用子路径导出；是否进脚本命名空间另行决定，默认**不**扩展脚本面 `dxf.*`）：

```ts
export interface ContourLoop {
  curves: Curve2dObj[]                 // 有序、闭合的精确 2D 曲线
  points: NestPoint[]                  // 均匀采样点（仅用于 bbox/面积/包含判定）
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
  signedArea: number
  layer?: string
  source?: { kind: 'dxf' | 'svg'; entityType?: string; index?: number; blockName?: string }
}

export interface ContourGroup {
  outer: ContourLoop
  holes: ContourLoop[]
  depth?: number
}

export interface ContourWarnings {
  code: string
  message: string
  source?: ContourLoop['source']
}

export interface ChainOptions {
  tolerance?: number        // 端点匹配容差，默认 1e-6
  samplesPerCurve?: number  // 采样密度，默认按曲线类型/曲率取点
  maxChains?: number
}
```

函数职责：

- `chainCurvesToLoops(curves, opts)`：把开口曲线（LINE / ARC / 开口 polyline / 部分 ELLIPSE / SPLINE）按端点贪心链式组环，返回 `{ loops, openChains, warnings }`；环必须端点残差 `<= tolerance`，超差不得静默补长直线（`profile` 的 `close:true` 才允许受控补弦）；分支处按确定顺序（输入序/角度）避免非确定性。
- `makeContourLoop(curves, meta)`：校验首尾相接，构建 `points/bbox/signedArea`。`points` 采样要覆盖每条曲线（至少首尾端点 + 按弧长/曲率取点，保证圆弧极值在 bbox 中）；`bbox` 同时用 `curve2d` 的精确曲线包围盒校正。
- `classifyContourLoops(loops)`：调用 `geometry2d/nesting.ts` 的 `classifyNested`（每项提供 `points`、`bbox`、`signedArea`），返回按 `ContourGroup[]`（偶数深度当外轮廓、深度奇数挂到最近外轮廓；深度 2 的孔中岛作为独立外轮廓组，与 `classifyNested` 现有语义一致）；保留输入下标映射，避免面积排序后组错位（`nesting.ts` 已修复此点，新代码直接复用）。
- `loopsToBlueprints(loops)`：`new Blueprint(loop.curves)`，输出顺序稳定；供 `cad.profile` / 共享面化使用。
- 轮廓层的 `ProfileLoop` 适配（放 `api/contour-bridge.ts` 以避免逆依赖）：
  - 主路径**不**走 `ProfileLoop` 转译：`cad.profile` 已直接接受 `Blueprint`，`Blueprint` 能原样保留圆/圆弧/椭圆/BSpline；转成 `ProfileLoop` 再解析回去多一次精度/语义风险；
  - `ProfileLoop` 输出作为可选 API/序列化用途：line→`line`；圆弧→`centerSweepArc`（中心+半径+起始角+有符号扫角）；完整圆拆成两段 `centerSweepArc` 半圆；椭圆→`ellipse`（`cx/cy/majorRadius/minorRadius/angleXU/startAngle/endAngle`，全椭圆 `0..2π`）；BSpline→`spline`（把 knot 向量压成唯一 `knots` + `multiplicities`，degree、poles 扁平化、weights 保留）。每类转换配往返/体积累加测试。

### 5.2 DXF 实体 → 2D 曲线（`packages/core/src/dxf/contours.ts`）

对外提供例如：

```ts
export interface DxfContourOptions {
  layer?: string
  include?: readonly string[]
  exclude?: readonly string[]
  caseInsensitive?: boolean       // 默认 true，对齐旧 importDxfLayers
  closeTolerance?: number
  splineSamples?: number
}
export interface DxfContourResult {
  loops: ContourLoop[]
  groups: ContourGroup[]
  byLayer?: Array<{ layer: string; loops: ContourLoop[]; groups: ContourGroup[] }>
  warnings: ContourWarnings[]
}
export function dxfDocumentToContours(doc: DxfDocument, opts?: DxfContourOptions): DxfContourResult
```

实体映射规则：

| DXF 实体 | 2D 曲线表示 | 备注 |
|---|---|---|
| LINE | `makeLine2d` | 零长段跳过并 warning |
| CIRCLE | `makeCircle2d(cx, cy, r)` | 自身闭合环 |
| ARC | 三点圆弧/`TrimmedCurve2d` 圆裁剪 | DXF 圆弧固定逆时针从 50° 到 51°，`end <= start` 时加 2π（与旧导入器一致）；起止相同/零扫角 warning 跳过 |
| LWPOLYLINE / POLYLINE | 直线段 + bulge 段圆弧；闭合时补收尾段（用**最后一个顶点**的 bulge） | 闭合判定按 §4.3；bulge 公式按 ezdxf 口径修正（§5.3） |
| ELLIPSE | 全椭圆 `makeEllipse2d` 闭合环；部分椭圆开口曲线参与组环 | 主轴旋转角 `atan2(majorAxis.y, majorAxis.x)`，major/minor 半径按 majorAxis 长度与 ratio 计算；参数范围按 41/42 弧度 |
| SPLINE | 控制数据完整 → `makeBSpline2d` / `makeBezier2d` 精确曲线；fit-only → fit 点折线采样并 warning | 与 §4.4 一致；采样密度可配置 |
| POINT / TEXT / MTEXT | 不参与轮廓（注释/点非轮廓几何） | 轮廓抽取不因它们报 warning，除非未来需要文本轮廓 |

- 图层过滤在抽取入口完成：`include` 与 `exclude` 互斥（同时给 → `E_DXF_BAD_ARGS`，与旧 `importDxfLayers` 的校验结果类型由适配层转换），默认大小写不敏感；`byLayer` 分组用于需要逐层处理的下游。
- 自交/重叠不在这里判：统一交给 `buildProfileShape` 的 `findSelfIntersection`（返回 `E_PROFILE_SELF_INTERSECT`），轮廓层只负责“提取有序闭合环 + 嵌套分组”，避免两套自交判定口径。

### 5.3 bulge 方向纠错（必做，带防回归）

- 唯一公式（与 ezdxf `bulge_center` / `bulge_to_arc` 一致）：对顶点 a→b 的弦，`bulge = tan(sweep/4)`，正值为逆时针扫掠；以 `a=(0,0), b=(4,0), bulge=0.5` 为例：中心 `(2, 1.5)`、半径 `2.5`、扫掠约 `106.26°`，弧最低点 `(2, -1)`（凸向弦的右下方），而不是旧实现断言的上方 `(2, 1)`。
- 实现时用 ezdxf 公式或等价三点法生成圆弧（注意三点法取的是右侧法向的 sagitta 方向），并覆盖：正/负 bulge、`|bulge| > 1`（优弧）、闭合多边形收尾段 bulge、零长弦退化跳过、多点 polyline；写入 `dxf` 的 bulge 数据时保持顶点上的 bulge 语义不变。
- 旧 `dxf-import.test.ts` 中断言旧拱点方向的用例按新语义改正并保留 `GOTCHA` 注释说明“旧实现方向与 DXF 规范相反，2027-01-02 统一到规范”；同时核对旧 conformance 夹具中是否用到 bulge，若有变化需以 ezdxf 对拍确认新结果并更新 pin 的期望值（属于修复 bug 导致的期望变更，不是放宽断言）。
- 与 `bounds()` 的既有 bulge 极值测试保持一致（那边已按 ezdxf 公式修复，可作为交叉断言）。

### 5.4 SVG 路径解析复用纯 2D 层

- 从 `packages/core/src/brep/svg/svg-to-solid.ts` 拆出纯 2D 部分到 `geometry2d/svg-to-curves.ts`：
  - `extractSvgPathDs(svg)`（纯字符串解析，保留 `<rect>/<circle>/<ellipse>/<polygon>/<polyline>/<path>` 展开逻辑）；
  - `parseSvgPathToCurves(d)`：把 SVG path 命令直接构造成 `Curve2dObj[]`/`Blueprint`（line/arc 三点/bezier/bspline 等），不再在内核边阶段才组装；圆弧 `A` 命令起终点重合的整圆保持现有“两段三点弧”行为；
  - 支持 `<g transform>`：新增纯 2D 仿射变换器 `applyAffineToCurves(curves, matrix)`，对 line 端点、bezier/bspline 控制点精确变换，对圆/圆弧/椭圆做仿射后重新参数化为椭圆/椭圆弧（非均匀缩放不能继续当圆）；消除目前依赖 `kernel.generalTransform` 的做法；若某些退化曲线无法解析变换则采样并记 warning；
  - SVG 尺寸语义保持现状：`naturalWidth/naturalHeight`（viewBox/width/height）存在时按其长边算缩放，否则按轮廓 bbox；缩放/居中在纯 2D 层做一次，`depth` 不受缩放影响。
- `parseSVGPathToWires(kernel, d)` 保留为兼容导出：内部调用 `parseSvgPathToCurves` + 现有 `assembleWire`（`Blueprint` 到 XY 平面 wire），确保 public subpath 不破坏；
- `classifyHoles(subpaths)` 保留签名，内部改为共用 `classifyContourLoops`/`classifyNested`；
- `svgToSolid` 变为薄适配：纯 2D 提取 + `buildProfileShape` + 共享拉伸/融合/居中；现有 `logo111.svg`、各基本形状、孔洞、缩放、居中断言全部保留并刷新为同一管线结果。

### 5.5 与 `cad.profile` 现有分类的关系

- `cad.profile` 的 `organiseBlueprints` 现委托共享 `classifyNested`：每个 `Blueprint` 提供采样点（面积排序/bbox）、首曲线中点 probe 与精确 `isInside` 的 `containsPoint` 回退，外部结果与原精确曲线包含语义一致；普通点集调用仍走多边形射线法，新增可选 `probe` / `containsPoint` 字段向后兼容。
- 集成到 `cad.profile` 时，主路径将 `loopsToBlueprints(loops)` 平铺传给 `buildProfileShape({ contours: blueprints, plane: 'XY', ... })`，由它现有的 `organiseBlueprints` 完成最终“嵌套=孔、不相交=独立岛”判定并构面；轮廓层的 `groups` 用于需要显式分组的消费者（旧 `importDxfProfiles` 兼容层、SVG `classifyHoles`、可能的调试/JSON 导出）。
- 交叉验收测试（“回”字形、双岛、孔中岛、多圆、椭圆、嵌套多边形）继续锁定 `classifyNested` 的 `groups` 与 `organiseBlueprints` 分组语义一致；凹形外轮廓与 `logo111.svg` 的真实曲线回归覆盖 probe + exact containment 路径。

## 6. 阶段三：拉伸路径统一到 `cad.profile` + `cad.extrude`

### 6.1 抽出共享内部核心

- `packages/core/src/api/extrude.ts`：把 `extrude` op 的 `brep` 实现体抽成导出（内部）函数 `buildExtrudeShape(input: Shape, params/options)`，op 本身只保留参数校验 + 调用；行为、默认方向、`planeNormal` 提示、负向 depth、`mode`/`upTo` 等选项不变。
- `packages/core/src/api/profile.ts` 的 `buildProfileShape` 保持唯一构面函数（自交 `E_PROFILE_SELF_INTERSECT`、闭合容差 `ensureClosedBlueprints`、`plane`/`planeOffset`、`organiseBlueprints` 嵌套/岛、`as` 形态）。
- 新增共享内部 vector-to-solid 适配（例如 `packages/core/src/api/vector-extrude.ts` 或 `extra/ops/_vector-extrude.ts`）：
  1. 输入：`Blueprint[]`（已经过 2D 缩放/居中） + `depth` + 可选 `targetLongSide` 缩放策略 + 可选 `faceCenter/faceNormal` + 旧 creator 需要的后处理旗标（fuse、居中、错误码前缀）；
  2. 流程：`buildProfileShape({ contours: blueprints, plane: 'XY' })` → `buildExtrudeShape(faceShape, { depth })`（对多岛 compound 逐面拉伸，行为与 `cad.extrude` 一致）→ 需要单一实体时走统一 `fuseAll`（失败回落逐对 fuse，沿用现有逻辑）→ 旧 creator 的居中（XY 居中、Z 底部对齐 0）→ `placeOnFace`（faceCenter 时推 `depth/2`）→ `fromBrep` 登记；
  3. 只在这里维护一次 `makeFace` / 孔洞 / 拉伸 / 融合 / 缩放 / 居中逻辑；旧 `dxfToSolid` 与 `svgToSolid` 里各自的 kernel 循环全部删除或委托此函数。

### 6.2 `cad.dxfExtrude` 薄适配改造

新流程（`extra/ops/dxf-extrude.ts`）：

1. 参数校验继续由 `assertDxfExtrudeParams` 完成（`dxf` 必填、`depth` 有限数、`targetLongSide` 语义不变；保留旧行为：`targetLongSide <= 0` 时按不缩放处理，由共享 helper 明确写出）。
2. 通过 `resolveAssetTextArg` 取 DXF 文本（保持资产 key/内联文本两种输入）。
3. `readDXF(dxfText)`（捕获 `FaijsError`；错误映射到旧错误码或新错误码，遵循 §6.4）→ `dxfDocumentToContours(doc, { ... })` → 得到 `loops`（含 groups）。
4. 2D 预处理（只做一次）：
   - 计算所有 selected loops 的合并 2D bbox 长边 `L = max(width, height)`；`scale = L > 1e-9 && targetLongSide > 0 ? targetLongSide / L : 1`；
   - 对每个 loop 的所有曲线用 `scaleCurve2d` 做均匀 XY 缩放（绕原点/bbox 中心等价变换，按精确曲线变换保留圆/圆弧），再 `translateCurve2d` 把 bbox 中心平移到原点（匹配旧 `dxfToSolid` 的 XY 居中输出姿态）；
   - `depth` 不参与缩放，保持旧语义。
5. 调共享 vector-to-solid 适配（`buildProfileShape` + `buildExtrudeShape` + legacy fuse/居中/Z 对齐），保留 `faceCenter` / `faceNormal` 的 `placeOnFace` 路径与 `fromBrep` 登记。
6. 保留 `deprecated` 标记与 JSDoc（更新 `@note`：内部改为新 `dxf` + 轮廓层 + `cad.profile` 管线，不再声称自带独立解析器，也不再声称支持旧解析器独有的行为）。
7. 保留旧错误码兼容：`E_DXF_TO_SOLID_BAD_DEPTH`、`E_DXF_TO_SOLID_IMPORT_FAILED`、`E_DXF_TO_SOLID_NO_CONTOURS`、`E_DXF_TO_SOLID_FACE_FAILED`、`E_DXF_TO_SOLID_EXTRUDE_FAILED` 的触发条件改为从新链路相应错误/空结果映射（例如 `readDXF` 语法错误 → `E_DXF_TO_SOLID_IMPORT_FAILED` 并带上原始 `E_DXF_*` 信息；零轮廓 → `E_DXF_TO_SOLID_NO_CONTOURS`；`buildProfileShape` 自交 → 旧 `FACE_FAILED` 或保留新 `E_PROFILE_SELF_INTERSECT` 需在测试中定稿并写契约）；确保现有针对旧错误码的测试同步或明确变更。

### 6.3 `cad.svgExtrude` / `svgToSolid` 薄适配改造

1. `parseSvgPathToCurves` + `extractSvgContours` 产出纯 2D `Curve2dObj[]`/`Blueprint[]`，应用 `<g transform>`（纯 2D 仿射），按 `naturalWidth/naturalHeight` 计算一次缩放并把缩放/居中做到 2D 曲线上（保持旧 `svgToSolid` 的缩放口径与 depth 不缩放）；
2. 后续与 `dxfExtrude` 共用同一个 `vector-to-solid` helper（`buildProfileShape` + `buildExtrudeShape` + fuse/居中 + `placeOnFace`）；`svgToSolid` 保留 `BrepHandle` 返回和旧错误码（`E_SVG_TO_SOLID_*`）映射；`parseSVGPathToWires` / `classifyHoles` 保留兼容签名；
3. `cad.svgExtrude` 参数面（`svg`、`depth`、`targetLongSide`、`faceCenter`、`faceNormal`）与 deprecated 状态不变；`faceCenter` 语义与 `dxfExtrude` 完全一致；
4. `svgToSolid` 的 `logo111.svg` 基准体积、STEP 含 `ADVANCED_FACE`、居中/缩放/孔洞用例必须保持（若管线变化导致数值差异，必须查明是否几何退化，不允许直接放宽断言）。

### 6.4 统一语义与旧 creator 的边界

- `cad.profile` + `cad.extrude` 是公开推荐路径：不隐式把多岛面融合为单实体（除非用户显式布尔），保留 `plane`、`mode`、`upTo` 等完整能力；
- `cad.dxfExtrude` / `cad.svgExtrude` 是旧兼容路径：仅额外保留“旧参数/旧错误码/长边归一/XY 居中/legacy 单实体融合/`faceCenter` 放置”这些兼容行为，不再拥有自己的面化、孔洞、拉伸、融合算法；
- 同一份轮廓经两条路径（`cad.profile + cad.extrude` 与 `cad.dxfExtrude`）得到的几何体积、包围盒、面数/拓扑一致性用专门测试锁定；差异只允许来自旧 creator 的显式兼容后处理（如隐式融合/居中）。

### 6.5 旧解析器退休与兼容壳

1. **内部清零**：`extra/ops/dxf-extrude.ts`、`dxf-to-solid.ts`、`dxf-import.ts` 内部以及测试全部不再引用 `parseDxfEntities` 作为主实现；`grep parseDxfEntities packages/core/src` 仅允许出现在兼容壳文件。
2. **公共子路径兼容**（`@faicad/faijs/brep/dxf/dxf-import` 是已发布导出）：
   - 保留导出名 `parseDxfEntities`、`dxfEntitiesToWires`、`importDxf`、`importDxfLayers`、`importDxfProfiles` 的签名（或至少在类型上保持兼容），全部标记 `@deprecated`，内部改为调用 `readDXF` + `dxfDocumentToContours` + 现有 wire 组装 adapter；
   - `parseDxfEntities` 的旧 `DxfParsed` 结构若不便完整重造，可先从 `DxfDocument` 反推它所需的实体分组（LINE/CIRCLE/ARC/POLYLINE/ELLIPSE/SPLINE）保住类型形状；不要求兼容旧实现的每个内部字段 bug，但保持调用方可编译；
   - `importDxfLayers` 的 include/exclude/大小写不敏感语义委托新轮廓层的图层过滤；`importDxfProfiles` 的 `{outer, holes}` wire 输出委托 `dxfDocumentToContours` + `assembleWire`；
   - `dxf-import.ts` 不再新增任何解析逻辑；过渡期允许此兼容壳存在，下一个破坏性版本删除并在变更说明中列出。
3. **`svg-to-solid` 公共导出**：`svgToSolid`、`parseSVGPathToWires`、`classifyHoles`、`extractSvgPaths` 保留；`svgToSolid` 内部走新管线；`parseSVGPathToWires` 委托纯 2D 解析 + wire 组装；`classifyHoles` 委托共享分类器。
4. **删除/退休验收**：用静态检查/测试确认 `dxf` 与 `geometry2d/contours` 不 import `brep`/内核；`dxf-extrude.ts` 不 import `dxf-import.ts`；旧解析器相关测试迁移到新 `dxf` 测试；兼容壳单测覆盖签名/委托行为。

## 7. 阶段四：sheetmetal DXF 写出迁移到 `DxfDocument`

### 7.1 迁移映射

在 `packages/sheetmetal/src/dxfFns.ts` 内删除手写 `DxfWriter` 与逐组码函数，改为：

1. 创建文档：`newDXF('R2000')`（或 `beginDrawing({ version: 'R2000' })`），设置 `doc.header.INSUNITS = 4`（mm）；若 `doc` 默认不写入 INSUNITS，需在 dxf 契约/测试中明确 header 写出行为；
2. 建图层：`OUTLINE`（7）、`HOLES`（3）、`BEND_LINES`（1）、`FORM_CUTS`（4）、`TEXT`（2），线型 CONTINUOUS，plot 默认 true，按现有 options 可加 `textHeight` 校验（非法仍返回 `err(validationError('INVALID_TEXT_HEIGHT', ...))`）；
3. 实体写入（全部经 `doc.modelspace().add*`；坐标先按 `pattern.transform` 在适配层变换，dxf 实体本身不带 Transform2）：
   - 纯直线闭合环 → 闭合 `LWPOLYLINE`（顶点数、70=1）；
   - 含 arc/bspline 的 `Loop2D` → 逐段 `LINE` / `ARC` / `SPLINE`（或按原 `writeLoop` 策略）；ARC 继续按“中点在弧上”计算 DXF 逆时针起止角（保持现有 `writeArc` 语义，含完整圆 → `CIRCLE`）；`bspline` 点列按 fit 点 SPLINE 写入（依赖 §4.4 的 fitPoints 写出支持，确保输出与旧 writer 的 `70=8 / 71=3 / 74=点数 / 75=1 / 11,21` 等价）；
   - 开放 `LWPOLYLINE`（FORM_CUTS 的 U 切路径）：`closed: false`；
   - 折弯线 `LINE` + 标注：若选路线 A 用 `addMText`（位置、高度、宽度组码 41、图层 TEXT、颜色 2）；路线 B 用 `addText`（单行 `∠90° U/D`，同样图层 TEXT）；标注文本生成 `annotation()` 不变；
   - 折弯线/孔/展开边界/成形特征的写入顺序与图层保持与旧 writer 一致；
4. 调用 `writeDXF(doc)` 得到文本；捕获 `FaijsError` 并转成 `err(validationError(...))`，保持 `flatPatternToDXF` / `multiPatternToDXF` 的 `Result<string>` 返回类型和 `DxfOptions` 类型不变；`packages/sheetmetal/src/api.ts`、`facade.ts`、`index.ts` 的 `toDXF` 调用面不变；
5. 过渡期：先让 `dxfFns.ts` 新实现与旧 writer 并存（测试同时覆盖或通过内部开关切换），新输出语义/结构测试通过后删除旧 `DxfWriter`/`writeHeader`/`writeTables`/`writeLoop` 等手写函数；过渡期内旧 writer 不修新功能，只修阻塞 bug。

### 7.2 迁移验收测试

- 复用并更新 `packages/sheetmetal/test/dxf.test.ts`、`integration.test.ts`、`inPlaneBend.test.ts`、`flangeTaper.test.ts`、`formfeature*.test.ts` 中断言：SECTION/EOF、`$INSUNITS=4`、5 个图层及颜色、LAYER 表记录数、闭合 OUTLINE 顶点数、BEND_LINES LINE + TEXT 层标注（`∠90° U/D`，路线 A 保留 `MTEXT`/`AcDbMText`/组码 41，路线 B 改断言 `TEXT`）、`Result` 错误；
- 新增：用新 `dxf` 的 `readDXF` 读回 sheetmetal 输出的 DXF——无 unsupported warning、图层齐全、实体数量/类型/图层/标注文本正确、所有句柄唯一且 `$HANDSEED` 大于最大句柄（复用既有 R2000 句柄测试辅助）、二次写出一致；
- 新增：`multiPatternToDXF` 多图案 `Transform2` 平移+旋转后坐标/标注位置正确；非法 `textHeight` 返回原错误码；
- 旧 writer 删除后检查无残留私有函数被引用、API 覆盖门禁通过（`flatPatternToDXF`/`multiPatternToDXF` 参数均在测试覆盖）。

## 8. 待决决策点（实施前拍板，本方案给推荐）

| 编号 | 决策点 | 可选方案 | 推荐 | 影响 |
|---|---|---|---|---|
| D1 | MTEXT 支持 | A：`dxf` 新增最小 MTEXT 模型 + R2000 读写；B：sheetmetal 改 TEXT，dxf 继续忽略 MTEXT | A（保留现有 sheetmetal 输出形态与下游兼容；`dxf` 能读外部 MTEXT） | 增加一个实体类型、类型测试/API 覆盖/R12 降级说明；B 工作量更小但行为变化在 sheetmetal 端 |
| D2 | 旧公共子路径兼容壳存续 | A：保留 `@faicad/faijs/brep/dxf/dxf-import` deprecated 薄壳一个发布周期；B：本版本直接删除导出 | A | B 是破坏性 API 变更，且 `exports-subpaths`/类型测试需同步删；A 只增薄壳 |
| D3 | `cad.dxfExtrude` 遇到自交轮廓 | A：沿用 `buildProfileShape` 抛 `E_PROFILE_SELF_INTERSECT`（新语义，测试更新）；B：映射回 `E_DXF_TO_SOLID_FACE_FAILED`（完全旧错误码） | A 并在 `dxf-contract` 记录；如需旧错误码兼容可由兼容层包一层 | 影响已有 `brep-ops-features`/conformance 的错误断言 |
| D4 | INSERT 非均匀缩放圆/弧 | A：精确转椭圆（含部分椭圆）；B：保持平均缩放 + warning | A | A 需要椭圆参数映射测试；B 保旧行为但已知失真 |
| D5 | fit-only SPLINE 轮廓采样 | A：按旧导入器 fit 点折线采样；B：拟合样条后采样 | A（先兼容旧体积基准，后续可升级为显式选项） | B 可能改变旧体积曲线，需更多对拍 |
| D6 | `cad.load` 的 `.svg/.dxf` 文案 | A：恢复 svg/dxf load 路由（接新轮廓/拉伸管线）；B：从注释/错误文案中删除 `.svg/.dxf` | B（本方案只统一已有 `dxfExtrude`/`svgExtrude` 链路；恢复 `cad.load` 若需要另立需求） | 文案与文档一致性；A 会新增脚本入口行为面 |

## 9. 测试与门禁矩阵

### 9.1 新增/修改测试文件

| 文件 | 覆盖内容 |
|---|---|
| `packages/core/test/dxf/dxf.test.ts` | §4 全部单元测试：ELLIPSE 读写/bounds/R12 降级、INSERT 展开/阵列/嵌套/非均匀缩放/警告/strict、70 缺省闭合防回归、SPLINE fitPoints/控制点/坏 knots/坏 weights/`addSpline({fitPoints})`、MTEXT（路线 A）、`$EXTMIN/$EXTMAX` 头变量读写、高版本读入、LAYER `off`/`plot`(290)、3D POLYLINE z/elevation、DOT 线型；保留既有句柄/builder/bulge bounds 测试 |
| `packages/core/test/dxf/dxf-read-fixtures.test.ts`（新增） | **ezdxf 固化的 `.dxf` 夹具断言测试**（不再只做自洽往返）：从 `packages/fixtures/data/dxf/` 读取跨版本（AC1015/AC1018/AC1021/AC1024/AC1027/AC1032）、ELLIPSE（全/部分/旋转）、INSERT/BLOCKS（基点/旋转/缩放/阵列/嵌套/缺失块/未引用块）、SPLINE（fit-only/control-points/坏 knots/坏 weights）、LAYER（负色关闭、290 plot=false）、3D POLYLINE、`$EXTMIN/$EXTMAX`、DOT 线型、MTEXT 夹具，逐字段断言实体/图层/头变量/warnings；含 utf-8 文本与未知版本拒绝用例 |
| `packages/core/test-d/dxf.test-d.ts` | 新增 `addEllipse`、`DxfEllipse`、`addMText`/`DxfMText`（路线 A）、`DxfLayer.off`、polyline 顶点 z/elevation 及负向参数断言；不破坏既有 183 行契约 |
| `packages/core/test/geometry2d/contours.test.ts`（新增） | 纯 2D：链式组环/容差/开口链 warning、bulge 正负/优弧/收尾段、ELLIPSE 全/部分、SPLINE 精确/fit-only、`classifyNested` 外轮廓/孔/岛/多图层、Blueprint 输出、与 `organiseBlueprints` 交叉一致性、3D polyline 不静默压平 warning；断言模块无 BREP 依赖 |
| `packages/core/test/dxf/contours.test.ts`（新增） | `DxfDocument` 实体 → 曲线映射、图层 include/exclude/大小写、与 `dxfToSolid` 基准体积/面积对照、椭圆/样条/INSERT 展开后的轮廓、3D polyline/关闭图层等夹具路径 |
| `packages/fixtures/data/dxf/`（新增夹具目录） | 提交 ezdxf 生成的 `.dxf` 夹具与说明（生成脚本、ezdxf 版本、每个夹具覆盖点）；生成脚本仅开发机使用，测试运行不依赖 Python；夹具须能覆盖 §4.4/§4.6/§5 所有 P1 路径 |
| `packages/core/test/dxf-import.test.ts` | 旧兼容壳/迁移后的等价断言；更新 bulge 方向、70 缺省闭合、ELLIPSE、INSERT、图层、链式组环历史用例；明确它不再承担新 `dxf` 覆盖面（由新增夹具/单元测试承担） |
| `packages/core/test/brep/svg/svg-to-solid.test.ts` | 纯 2D 解析+仿射变换+共享管线回归：基本形状、孔洞、多路径、缩放、居中、`logo111.svg` 体积与 STEP 面类型；`parseSVGPathToWires`/`classifyHoles` 兼容签名 |
| `packages/core/test/brep/dxf/...` / `dxf-extrude` 相关测试（含 `brep-ops-features.test.ts`、`api/ops-l2-params.test.ts`） | `cad.dxfExtrude`/`cad.svgExtrude` 参数、错误码、体积、缩放只做一次、负深度、`faceCenter` 放置、与 `cad.profile + cad.extrude` 同语义等价测试；3D polyline 不静默压平 |
| `packages/tests/conformance/cases/ops/dxfExtrude.faijs`、`svgExtrude.faijs` | 更新期望（如因 bulge/管线纠正变化需与 ezdxf/基准对拍确认）；保持脚本面兼容 |
| `packages/sheetmetal/test/dxf.test.ts` + `integration.test.ts` 等 | 迁移后结构/图层/实体/标注断言 + 新 `readDXF` 回读往返测试 |

### 9.2 命令级验收（实施阶段执行，本方案不执行）

- 受影响包单测：`npm run test -w @faicad/faijs`、`npm run test -w @faicad/faijs-tests`、`npm run test -w @faicad/sheetmetal`（按改动范围先跑新增/单文件，再跑对应包）；
- 类型：`tsc --noEmit`（core/sheetmetal）+ `node_modules/typescript/bin/tsc -p tsconfig.type-tests.json --noEmit`；
- lint / 幽灵依赖 / 分层：`npm run lint`（含 `check-lib-layering.mjs`、eslint）、`node scripts/check-ghost-deps.mjs`；
- API 覆盖：`npx tsx scripts/check-api-test-coverage.ts --package=packages/core` 与 sheetmetal 对应命令；
- 文档：修改 `docs/dxf-contract.md` / `.zh.md` 后用 `verify-translation-pairing.ts --write docs/dxf-contract.md` 更新 i18n 记录，跑 `npm run doc-sync`（10 项门禁）；
- 导出面变化（若新增公共子路径/导出）：`node scripts/gen-type-tests.mjs --write` 并跑 `--check`；`npm run typecheck`；
- 全部通过后才跑 CI 对应 profile；不通过跑 CI 找 bug。

## 10. 风险、迁移注意与回滚

1. **bulge 方向修复会改变旧 dxfExtrude 几何**：旧实现方向与 DXF 规范相反，修复后凡含 bulge 的旧模型输出会变为规范几何（可能改变体积断言）。 mitigation：用 ezdxf 生成最小夹具对拍、列出受影响的 conformance/fixture、在提交信息与契约中明确这是修正；不要用放宽断言掩盖。
2. **70 缺省闭合改变新 dxf 读行为**：新 dxf 原先把缺 70 当开放，改为缺省闭合后，依赖旧新行为的调用会变化；按旧导入器兼容口径裁决，并在契约与测试中显式写清；写出始终显式 70，避免后续文件往返漂移。
3. **`cad.profile` 与 `classifyNested` 分类已统一**：`organiseBlueprints` 委托 `classifyNested`，通过可选 `containsPoint` / `probe` 保留 Blueprint 精确曲线包含语义；sketch/profile/文本/SVG/DXF 回归与 `logo111.svg` 固定体积/合法性测试共同守住边界，修改嵌套判定时必须同时跑这些套件。
4. **椭圆、非均匀缩放 INSERT、仿射 SVG 变换的几何精度**：全部保留精确曲线优先；不能精确变换的退化情形必须显式 warning + 文档化，禁止静默采样成错误形状。圆/弧/椭圆变换后扫掠方向与参数范围必须覆盖测试（含旋转+负数缩放/镜像）。
5. **公共 API 兼容**：`@faicad/faijs/dxf`、`@faicad/faijs/brep/dxf/dxf-import`、`@faicad/faijs/brep/svg/svg-to-solid` 均有导出契约；旧函数以 deprecated 兼容壳 + 类型测试/API 覆盖保住，不直接删除。`cad.dxfExtrude`/`cad.svgExtrude` 保持 deprecated、参数面与 `fromBrep` 命名登记行为。
6. **sheetmetal 输出字节变化**：迁移后 DXF 头/表/对象/句柄顺序可能变化，测试应对齐**语义结构**（SECTION、INSUNITS、图层颜色、实体类型/数量/属性、MTEXT/TEXT 内容、句柄唯一性、HANDSEED）；若下游对字节/实体顺序有硬约束，逐项对照旧 writer 修正而非整体回退。
7. **回滚策略**：阶段一（dxf 扩展）独立提交，若后续阶段失败可保留已通过的 dxf 文档模型改动；阶段三/四旧实现以适配层并存方式过渡，测试未全绿前不删除旧 writer/兼容壳。
8. **高版本读取兼容风险**：AC1018+ 只承诺读取同一支持子集（LINE/CIRCLE/ARC/POINT/POLYLINE/LWPOLYLINE/SPLINE/ELLIPSE/TEXT/MTEXT/BLOCKS-INSERT），不承诺 HATCH/DIMENSION/ACIS/布局等完整语义；读到不支持实体必须记 warning 而非静默；未知段跳过并可选 info warning；二进制 DXF 明确报错；`toDXF()` 默认规范化为 R2000 子集并在契约写明，避免“读高版本 = 支持高版本写出”的误解；UTF-8 字节解码与夹具覆盖。
9. **LAYER/3D polyline 状态保真风险**：`off`/`plot` 与 z/elevation 一旦进入模型就必须参与读写往返与类型测试；轮廓/拉伸层遇到 3D 数据只能显式警告跳过或显式投影，禁止静默压平；如果旧调用方依赖 `DxfLayer` 纯正整数 `color`，新模型保持 `color` 正数 + `off` 布尔，避免把负色泄漏给渲染/下游。
10. **夹具可复现性**：ezdxf 生成的 `.dxf` 夹具必须把生成脚本、ezdxf 版本、固化和断言说明随夹具提交；测试只读 `.dxf` 文件，不依赖 Python/ezdxf 运行时；夹具内容固定以保证跨机 CI 可复现，禁止测试时临时生成再断言（避免“自洽往返”替代真实外部样本）。

## 11. 实施顺序与里程碑（建议）

| 里程碑 | 内容 | 出口条件 |
|---|---|---|
| M0 决策与夹具 | 拍板 §8 的 D1–D6；冻结旧行为基线（dxf-import 测试、svg logo111 体积、conformance、sheetmetal 断言）；建立 `packages/fixtures/data/dxf/` 与 ezdxf 生成脚本，固化 §4 全部 P1 夹具（含高版本、ELLIPSE、INSERT/BLOCKS、SPLINE、LAYER、3D POLYLINE、EXTMIN/EXTMAX、DOT、MTEXT） | 决策记录追加到本方案；基线测试全绿；夹具已提交且可被新增夹具测试读取 |
| M1 `dxf` 读模型补全与 P1 修复 | §4：ELLIPSE + `addEllipse`、INSERT/BLOCKS 展开（含未引用块规则）+ warnings、70 缺省闭合（防回归）、SPLINE 全量修复、`$EXTMIN/$EXTMAX` 与多值头变量、高版本只读兼容、LAYER off/plot、3D POLYLINE z/elevation、DOT 线型、MTEXT 路线选定实现、契约/类型测试更新 | `dxf.test.ts` / `dxf-read-fixtures.test.ts` / `test-d` / `doc-sync` / API 覆盖通过；所有 P1 项均有单测和夹具断言；无旧解析器新增调用 |
| M2 纯 2D 轮廓层 | §5：`geometry2d/contours.ts`、`dxf/contours.ts`、SVG 纯 2D 拆分与仿射变换、bulge 方向修复、`classifyNested` 分组、3D polyline/非法实体 warning、交叉分类测试 | 轮廓层单测全绿；无 BREP import；SVG 既有单测通过 |
| M3 拉伸管线统一 | §6：抽 `buildExtrudeShape` + 共享 vector-to-solid、dxfExtrude/svgExtrude/dxfToSolid/svgToSolid 薄适配、旧解析器内部退休 + 兼容壳、错误码/放置/融合回归 | `cad.dxfExtrude`/`cad.svgExtrude`、conformance、`cad.profile+cad.extrude` 等价测试通过；旧测试迁移完成 |
| M4 sheetmetal 写出迁移 | §7：`dxfFns.ts` 改用 `DxfDocument` + `writeDXF`，删除手写 writer；更新/新增回读测试 | sheetmetal 全量测试 + dxf 回读往返通过 |
| M5 清理与门禁 | 删除可删除的旧内部文件/死代码（保留必要 deprecated 兼容壳），全量 check-lib-layering / lint / typecheck / type tests / API 覆盖 / doc-sync，更新 `docs/dxf-contract` 双语与 i18n | 所有门禁通过；按仓库测试流程提交（本文件只作方案，不在本轮提交） |

## 12. 完成判据（本方案落地后自检清单）

- [x] 全仓 `parseDxfEntities` 已随 `@faicad/faijs/brep/dxf/dxf-import` 兼容子路径在 v0.60.0 发布后删除，生产链路全部 `readDXF` → `DxfDocument`。
- [x] ELLIPSE 模型/读写/bounds/R12 降级与 `addEllipse` 齐全；INSERT 展开（含块基点、旋转、缩放、阵列、嵌套、未引用块规则、warning）可用；BLOCKS 段不再静默忽略；70 缺省闭合有 `GOTCHA` 防回归测试；SPLINE 双向保留 `fitPoints`/控制点且坏 knots/weights 有 warning、`addSpline({fitPoints})` 语义正确；MTEXT 路线落地。
- [x] `$EXTMIN/$EXTMAX` 读写三元组且写出尊重 `doc.header`（缺失才回退 bounds）；高版本 AC1018/AC1021/AC1024/AC1027/AC1032 同子集读取成功、未知版本仍报错；LAYER 负色关闭与 290 plot 读写往返正确；3D POLYLINE z/elevation 保留且轮廓/拉伸不静默压平；标准线型包含 DOT 共 7 种。
- [x] `packages/fixtures/data/dxf/` 有 ezdxf 固化 `.dxf` 夹具与说明，`dxf-read-fixtures.test.ts` 用夹具断言（含跨版本/ELLIPSE/INSERT/SPLINE/LAYER/3D polyline/EXTMIN/EXTMAX/DOT/MTEXT），不再只有 `dxf.test.ts` 自洽往返；旧 `dxf-import.test.ts` 不再承担新 dxf 覆盖。
- [x] 纯 2D 轮廓层（`geometry2d/contours.ts` + `dxf/contours.ts`）无 BREP 依赖，DXF/SVG 共用，复用 `classifyNested`，输出精确 `Blueprint` 与可选 `ProfileLoop` 适配。
- [x] `cad.dxfExtrude` / `cad.svgExtrude` 与 `cad.profile` + `cad.extrude` 共用 `buildProfileShape` + `buildExtrudeShape`，旧 creator 仅剩参数/错误码/放置/融合/居中适配；targetLongSide 只缩放一次。
- [x] sheetmetal DXF 由 `DxfDocument` + `writeDXF` 输出，手写 R2000 writer 删除，输出结构/图层/标注/句柄/回读测试通过。
- [x] `docs/dxf-contract.md` / `.zh.md` / `.i18n.yaml`、类型测试、`dxf.test.ts`、`dxf-read-fixtures.test.ts`、轮廓/SVG/拉伸/sheetmetal 测试与 API 覆盖/文档门禁全部同步通过。

## 13. 后续补做（D6 路线 A）

- [x] `cad.load` 恢复 `.svg/.dxf` 后缀路由：`readDXF` + `dxfDocumentToContours` 或 `extractSvgContours` → `loopsToBlueprints` → `buildProfileShapeWithKernel`，返回 XY 平面轮廓（单岛 face / 多岛 face compound，不自动缩放/居中/拉伸），下游统一走 `cad.extrude`；`unit` 参数与空轮廓/解析失败显式报错。`handle` 显示模式仍按 2026-12-26 方案静态报 `E_IMPORT_FORMAT_UNSUPPORTED`（宿主无专用 SVG/DXF 解析端口）。新增回归 `packages/core/test/dxf/dxf-load.test.ts`，`docs/dxf-contract` 双语补充 `.svg/.dxf` 路由与迁移说明。
