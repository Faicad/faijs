# 钣金库架构与开发方案：原地增强 + OCCT 单内核 + 解析展开引擎

> 状态：**2026-12-23 已更新（原地增强阶段已落地；OCCT 单内核与解析展开引擎重构未实施、转为后续决策）**
> 方案出处：deepseek-V4.1-Flash + Workbuddy
> 日期：2026-12-21（初版）｜2026-12-23（按实际落地修订）
> 调研对象：`C:\my\faijs\packages\sheetmetal`、`C:\my\FreeCAD_SheetMetal`
> 关联实施文档：`docs/plans/2026-12-21-sheetmetal-library-development-plan.md`（S-01～S-09，2026-12-22 已落地）

## 0. 用户原话（逐字，最重要，方案以此为纲）

### 第 1 轮（2026-12-21，初版需求）

> 本项目有一个很初级的钣金库，缺少很多功能，比如变宽法兰，曲面板料等。还有外来件展开、Hem 几何等。你可以参考../FreeCAD_SheetMetal目录下的代码仓库。我们能否借鉴这个仓库的算法和代码实现。这个FreeCAD_SheetMetal 的设计优势在于**紧贴 OCCT**：很多地方直接使用解析圆柱面、相切面判定、`revolve`、`extrude`、布尔和偏移，自己少造数学轮子，所以几何底子扎实。我们的钣金库也可以绑定occt，不支持smlib/brepkit等几何内核。
> 所以你需要做一个判断，是继续增强本项目的sheetmetal库，添加新的功能，还是全新写一个钣金库。是只支持occt，还是尽量兼容smlib。brepkit不再需要支持。
> 请在全面调研本项目和freecad的钣金库代码后，写一份钣金库的开发方案出来。明确后续的架构策略和开发计划。

> 继续

### 第 2 轮（2026-12-23，文档更新需求）

> 请找的前几天写的一份关于本项目钣金库与freecad的钣金库的对比与重构的建议，你能找到这份文档吗？这份文档需要更新，因为后来本项目已经实现了变宽法兰等功能。

### 第 3 轮（2026-12-23，续办指令）

> 请继续完成未完成的任务。

后文全部从以上原话推导：要回答两个判断（原地增强还是重写；只支持 OCCT 还是兼容 smlib），给出 FreeCAD_SheetMetal 的可借鉴边界，并落到架构策略与分阶段开发计划；第 2、3 轮原话要求按后续实际实现（变宽法兰等）更新本方案，因此本文新增 §2.4、§4 落地状态、§6 实际执行结果、§10 方案修订与下一步建议，并订正已被实践推翻或推迟的判断。

## 1. 结论摘要（先给判断）

> 2026-12-23 修订：保留 2026-12-21 初版判断作为历史记录，并逐项标注实际落地状态。核心变化是 **D1「原地增强」已被实践验证并落地，但 D2「OCCT 单内核」与 D4「解析面图 V2 展开引擎」未实施**；实际路线是「原地增强 + 上游 brepjs-sheetmetal 0.5.0 同步 + 平台无关」。

| 问题 | 初版判断（2026-12-21） | 一句话理由 | 实际落地状态（2026-12-23） |
|---|---|---|---|
| 原地增强还是全新重写 | **原地增强，不全新重写** | 现有库的 2D 制造链（展开排版、DXF、嵌套、报告、校验、折弯补偿）、公开 API 和 20 个测试文件是有价值的资产；真正坏掉的是「几何构造层」与「展开引擎」两个模块，属于模块级替换而非整体重写 | **已验证并落地**：包名、公开 API、2D 制造链全部保留，测试扩到 27 个文件；S-01～S-09 全部完成，见 §2.4 |
| 只支持 OCCT 还是兼容 smlib | **OCCT 单内核**，不承诺兼容 smlib，brepkit 不再支持 | 钣金算法深度依赖解析面的参数域、2D 边曲线、相切判定、`revolve`/`loft`/`thicken`/`offset`/布尔/history；smlib 覆盖不足，硬做双内核会逼算法退回采样近似——这正是现有外来件展开精度差的根因 | **未实施，判断已暂缓**：`packages/sheetmetal/package.json` 仍为 `faijs.lib.platform: []`、无 `occt-wasm` peer；源码只经 `@faicad/faijs/api` 通用平台面调用，保持平台无关。§6 原 P0–P5 未启动 |
| 能否直接借鉴 FreeCAD_SheetMetal 代码 | **只借鉴算法思想与 OCCT 用法，不逐行移植代码** | FreeCAD_SheetMetal 是 LGPL-2.1，本包是 Apache-2.0；逐行翻译构成衍生作品。另有一个关键事实：**FreeCAD_SheetMetal 本身并没有变宽法兰（taper）和曲面板料展开**（全仓库 grep `taper` 零命中，展开器只认平面+圆柱折弯带），这两项必须自研 | **合规边界成立，参考源发生变化**：实际移植基准为 `D:\Faicad\brepjs` 的 `brepjs-sheetmetal 0.4.1～0.5.0`（Apache-2.0 同源上游），非 FreeCAD 代码；变宽法兰、面内折弯为自研扩展，其中变宽法兰已落地 |
| 现有库的根本问题 | **不是 API 少，而是缺几何内核层 + 展开模型建立在矩形假设上** | 3D 实体用 `box`/`cylinder` + `fuse` 拼段；`unfold` 走作者态特征树的矩形并集；`unfoldForeignSolid` 用采样拟合圆柱 + 平面配对 + 矩形轮廓；`hem` 用 ≤120° 子弧 + 0.05 人为间隙绕开非流形布尔 | **矩形假设已部分解除，几何层根因仍在**：变宽法兰引入区域多边形与 `FlatSide` 边映射，真圆柱/圆弧孔已落地；但外来件展开仍是 `sampleFace`/`fitCylinder`/`buildRectOutline2`，`hem` 仍保留 `CLOSED_HEM_HAIR = 0.05`，曲面板料与解析展开引擎未做 |

## 2. 本项目 `packages/sheetmetal` 现状

> 2026-12-23 提示：§2.1～§2.3 为 2026-12-21 初版基线快照，数字与局限描述**已过时**；最新落地状态以 §2.4 为准。

### 2.1 规模与模块（29 个源文件，约 11.6k 行；2026-12-21 基线）

| 文件 | 行数 | 职责 | 现状评价 |
|---|---:|---|---|
| `foreignUnfoldFns.ts` | 1007 | 外来实体展开 | 采样拟合圆柱 + 平面配对 + 矩形布局；只支持平面+圆柱 |
| `unfoldFns.ts` | 937 | 作者态展开 | 特征树 BFS + 矩形并集轮廓；`MITER_NOT_DEVELOPED` 等降级警告 |
| `foldFns.ts` | 906 | 平板折回 3D | 与 `unfold` 互逆的区域树重放 |
| `authorFns.ts` | 842 | 基板 + 直边法兰构造 | `box`/`cylinder` + `fuse`/`cut` 拼装 |
| `types.ts` | 723 | 数据模型 | 以「矩形 base + 四边 side 法兰」为中心 |
| `facade.ts` | 704 | 流式门面 | 可用，但建立在上述模型上 |
| `api.ts` | 578 | 短名入口 | 保留对象 |
| `contourFlangeFns.ts` | 545 | 截面折线/圆弧沿直边扫掠 | 直边限定，段链 `fuse` |
| `reliefFns.ts` | 488 | 折弯释放槽/角部释放 | 2D 矩形缺口 + 布尔 |
| `bendTableFns.ts` | 418 | 折弯表查值/插值 | 保留并复用 |
| `formFns.ts` | 391 | 百叶/压筋 | 注释明写 simplified，圆用多边形近似 |
| `cutoutFns.ts` | 369 | 孔/槽/多边形切除 | 圆用折线近似 |
| `loftedFlangeFns.ts` | 346 | 放样法兰 | 两条折线轮廓间直纹三角片加厚 + 三角展开；非可展标 `approximate` |
| `dxfFns.ts` | 292 | DXF 输出 | 保留，需支持弧/样条 |
| `hemFns.ts` | 261 | 卷边 | 复用 contour 链，≤120° 子弧，闭口 hem 半径 +0.05 HAIR |
| `jogFns.ts` | 215 | 压筋（joggle） | 双反向弯 |
| `miterFns.ts` | 166 | 斜接 | 半空间布尔 |
| `geometryOps.ts` | 117 | 平台 op 适配 | `rotate/translate/cylinder/getBounds` |
| 其余（allowance/materials/nest/polygon/report/validate/featureTree/...） | ~1.4k | 补偿、材料、嵌套、多边形、报告、校验 | 2D 层成熟，保留 |

测试：20 个 `test/*.test.ts`，覆盖 author/fold/unfold/foreignUnfold/hem+jog/relief/cutout/multibend/nest/nfpNest/dxf/allowance/bendTable/angleDual/contourloft/formfeatures/invariants/reference/validate/featureTree/report/flatPatternPolylines，外加 `api-coverage-baseline.json`。这是重写方案很难保住的行为资产。

### 2.2 能力矩阵（已有 vs 局限）

| 能力 | 已有实现 | 关键局限（代码依据） |
|---|---|---|
| 基板 | `AuthorSpec.base: {length, width}` + 厚度 | 只支持矩形平板；不支持任意平面轮廓、不支持圆柱曲面板料 |
| 直边法兰 | `FlangeSpec`（side / offset / width / angle / rule） | 只能沿矩形基板/矩形法兰的直边折弯；3D 用 `box` + 圆柱环 `fuse` 拼 |
| 轮廓法兰 | 截面 line/arc 链沿直边扫掠 | 只沿直边；曲线边不支持 |
| 放样法兰 | 两平行开口折线间直纹面 + 加厚 | 三角片拼装；仅三角展开，非可展只警告 |
| Hem | closed/open/teardrop/rolled 四型 | 180° 拆 ≤120° 子弧；`CLOSED_HEM_HAIR = 0.05` 人为留缝；非真实截面回转几何 |
| Jog | 双反向弯 | 直边限定 |
| 外来件展开 | `unfoldForeignSolid` / `fitCylinder` | 采样拟合圆柱（`sampleFace`/`fitCylinder`/`axisFromNormals`）；平面两两配对；输出 `buildRectOutline2` 矩形轮廓；非圆柱曲面只发 `UNSUPPORTED_FACE` 警告；不保留孔、斜边、曲线边 |
| 作者态展开 | `unfold(part)` | 基于特征树 + `layoutTree` 的矩形并集；不读 3D 实体，因此作者态与展开结果可能脱节 |
| 下料 | DXF / nest(bbox,nfp) / report / validate | 2D 多边形口径；弧边在 `polygonFns` 中被端点近似 |
| 内核绑定 | `package.json`：`platform: []`，无 `occt-wasm` 依赖，只 import `@faicad/faijs/api` | 没有直接绑定 OCCT，也没有解析面查询/构造能力 |

### 2.3 结论：保留 / 替换 / 新增

- **保留**：公开 API 形状与导出、`allowanceFns`/`bendTableFns`/`materials`、`dxfFns`/`nestFns`/`polygonFns`/`reportFns`/`validateFns`（升级支持曲线）、`featureTreeFns`（作为作者态兼容路径）、20 个测试作为回归基线。
- **替换**：3D 几何构造（`authorFns`/`contourFlangeFns`/`hemFns`/`jogFns` 的 `box` 拼装 → OCCT 解析构造）；外来件展开（采样法 → 解析面图展开）；矩形轮廓布局（→ 保留曲线边的 2D 布局）。
- **新增**：`src/kernel/`（唯一 OCCT 接触层）、`src/analyze/`（面图/厚度/折弯识别/特征树识别）、`src/unfold/`（V2 展开引擎）、变宽法兰、曲面板料、曲边法兰、圆锥/可展直纹展开、Hem 全类型真实几何、Junction、BendCuts、fromSolid 反向重建。

### 2.4 实际落地快照（2026-12-22，按 `docs/plans/2026-12-21-sheetmetal-library-development-plan.md`）

后续并未执行 §5/§6 的 OCCT 单内核重构，而是按上游 `brepjs-sheetmetal 0.4.1～0.5.0` 同步 + 自研扩展完成了一轮原地增强。`src/` 仍为扁平结构（32 个源文件），**没有** `kernel/`、`analyze/`、`unfold/`、`author/` 子目录；测试从 20 个扩展到 27 个 `test/*.test.ts`。

**已完成（已落地并配套测试）**

| 项 | 实际实现 | 关键代码 / 测试 |
|---|---|---|
| S-01 斜接法向 | `autoMiterCorner` 法向改为两法兰向外方向角平分线，只修剪两法兰端部，基板与折弯线完整 | `src/miterFns.ts`、`test/miter.test.ts` |
| S-02 down 法兰平板 | down 方向平板与 up 同样位于 `Z∈[0,thickness]`，仅旋转方向相反 | `src/authorFns.ts` `buildFlangeFlat`、`test/author.test.ts` |
| S-03 外来件展开同步 0.5.0 | `facesOppose` 面对面对峙、同面积同周长等效矩形与精确短边阈值、圆柱配对（轴线点积 ≥0.99、轴向重叠）、相对质心拟合、贯穿孔柱面过滤、退化保护 `DEGENERATE_LAYOUT`、`try/finally` 释放临时句柄 | `src/foreignUnfoldFns.ts`、`test/foreignUnfold.test.ts` |
| S-04 批量冲孔 | `addCutouts(part, specs)` 原子校验与一次切削；`addCutout` 统一走 `punch`；facade 与 Builder 暴露 `cutouts(specs)`；`fold` 回放走批量入口 | `src/cutoutFns.ts`、`src/facade.ts`、`src/foldFns.ts`、`test/cutout.test.ts` |
| S-05 真圆弧孔槽 | `hole` 用真实圆柱刀具、`slot.round` 用真实圆弧（`threePointArc`）+ 直线；`outlineBounds` 按真实圆/弧计算越界；2D 展开/DXF 环仍为 48 段折线 | `src/cutoutFns.ts`、`src/geometryOps.ts`、`test/cutout.test.ts` |
| **S-06 变宽法兰（本次更新重点）** | `FlangeSpec.lengthEnd?: number`、`FlangeFeature.lengthEnd`；深度沿宽度线性变化 `L(u)=length+(lengthEnd−length)·u/span`；梯形平板与展开轮廓；区域多边形 + `FlatSide` 边映射泛化；斜远端边挂子法兰；梯形区域内/外 cutout；`INVALID_LENGTH_END`、`FLANGE_TAPER_MITER_CONFLICT`；`authorPart`/特征树/`unfold`/`fold`/DXF/嵌套全链路打通 | `src/authorFns.ts`（`trapezoidRegionShape`、梯形 `buildFlangeFlat`）、`src/regionPolygonFns.ts`、`src/types.ts`、`test/flangeTaper.test.ts` |
| **S-07 面内折弯** | `InPlaneBendSpec` + `addInPlaneBend` + `AuthorSpec.localBends`；折弯线由边界到边界交点确定，切分固定/运动双区域并写特征树；`INVALID_BEND_LINE`、`INVALID_BEND_ANGLE`、`LOCAL_BEND_REGION_BUSY`、`INVALID_REGION_EDGE`；facade `inPlaneBend`、`fold` 回放 | `src/localBendFns.ts`、`src/regionPolygonFns.ts`、`src/api.ts`、`src/facade.ts`、`test/inPlaneBend.test.ts` |
| S-08 hem 语义与 i35 卷曲端 | 不扩展 `HemSpec`，i35 90° 卷曲端由 `FlangeSpec`（内半径 0.5、板厚 0.25、外半径 0.75）表达 | `test/i35.test.ts`、`test/fixtures/reconstruct-i35.ts` |
| S-09 i35 端到端 | 夹具 `i35.step` + 提取脚本 `extract-i35.mjs` + 参考重建入仓；validate/unfold/fold/DXF/compare 全链路验收 | `test/i35.test.ts`、`test/fixtures/` |
| 其它新增 | `addTab`/`tabAndSlot` 舌片与插舌槽 | `src/tabFns.ts` |

**仍未实现（§2.2 与 §5 中仍成立的缺口）**

- 曲面板料 / `BaseSpec.cylindrical`：基板仍为矩形，无圆柱曲面基板与展开。
- 曲边法兰 / 非直折弯边：折弯边仍限直线、平面区域。
- 圆锥面 / 可展直纹面展开：外来件展开仍限平面 + 圆柱折弯带。
- 解析面图 V2 展开引擎：`foreignUnfoldFns.ts` 仍含 `sampleFace`/`fitCylinder`/`buildRectOutline2`，作者态 `unfold` 仍以特征树 + `layoutTree` 为源，未与 3D 实体统一到解析面图。
- Hem 真实截面扫掠：`hemFns.ts` 仍保留 `CLOSED_HEM_HAIR = 0.05` 与 ≤120° 子弧拆分。
- 折弯面上的孔槽（`holesOnBend`）、FreeCAD 式任意草图轮廓法兰、变宽法兰与 `miter` 组合（按设计显式报错）。
- OCCT 单内核绑定与 `fromSolid` 实体→特征树反向重建：`package.json` 仍 `platform: []`、无 `occt-wasm` peer；`facade.fromSolid` 是外来件展开入口，不是参数化特征树重建。

## 3. 参考仓库 `C:\my\FreeCAD_SheetMetal` 调研

### 3.1 规模（约 1.7 万行 Python，核心模块）

| 文件 | 行数 | 作用 |
|---|---:|---|
| `SheetMetalUnfolder.py` | 3214 | V1 旧展开器（legacy） |
| `SheetMetalCmd.py` | 2345 | 折弯/法兰命令与几何构造（`smBend`/`smMakeFace`/`smMakeReliefFace`/`smMiter`/`smModifiedFace`/`getSketchDetails`） |
| `SheetMetalNewUnfolder.py` | 1610 | V2 新展开器（本方案主要借鉴对象） |
| `SheetMetalTools.py` | 1432 | 公共工具/参数/UI 基座 |
| `SheetMetalUnfoldCmd.py` | 1128 | 展开命令：K 因子标准(ANSI/DIN)、材料表、手动 K、输出外轮廓/内线/折弯线分离草图、折弯角标注 |
| `SheetMetalCornerReliefCmd.py` | 897 | 角部释放槽 |
| `SheetMetalFromSolid.py` | 799 | 实体 → 钣金（特征识别） |
| `SheetMetalHem.py` | 712 | 卷边四型截面生成与参数 |
| `ExtrudedCutout.py` | 542 | 拉伸切除 |
| `SheetMetalExtendCmd.py` | 461 | 边缘延伸/法兰延长 |
| `SheetMetalBaseShapeCmd.py` | 443 | 基础形状 Flat/L/U/Tub/Hat/Box |
| `SheetMetalFoldCmd.py` | 402 | 从展开平板折回 |
| `SheetMetalFormingCmd.py` | 380 | 成形（百叶/压筋类） |
| `SheetMetalBendCuts.py` | 369 | 折弯避让切口（曲线边离散，lossy） |
| `SheetMetalRelief.py` | 249 | 释放槽 |
| `SheetMetalBendSolid.py` | 245 | 折弯实体构造 |
| `SheetMetalBend.py` | 244 | 折弯对象 |
| `SheetMetalKfactor.py` / `SheetMetalLookup.py` | 208 / 151 | K 因子材料标准 / CSV 查表插值 |
| `SheetMetalJunction.py` | 205 | 闭合角（corner junction） |

### 3.2 V2 展开器算法（`SheetMetalNewUnfolder.py`，最值得借鉴）

1. **厚度估计** `EstimateThickness`（L83）：统计圆柱面同心半径差取众数，或找一对平行平面量距离。
2. **解析相切判定** `TangentFaces`（L192）：按面类型对写解析判据——plane-plane 共面、plane-cylinder 轴到平面距离 == R、cylinder-cylinder 同轴/相切、plane-cone 顶点在平面、torus/sphere/extrusion 组合；非 plane/cylinder 发警告（L512 `well_supported_types`）。
3. **相切面图** `build_graph_of_tangent_faces`（L1088）：遍历共享边（恰有两个面祖先），相切则连边，取根面所在连通分量；单面体返回单节点图。
4. **展开** `unfold`（L1350）：最小生成树 → 以根面为源的有向树 → 对每条指向圆柱面的边调用：
   - `compute_unbend_transform`（L1240）：在参考边上建 LCS 对齐矩阵；变换 = 对齐⁻¹ ·（绕 x 轴反转 bendAngle + 沿 z 平移 ±R）·（沿 y 平移 BA）· 对齐；
   - `unroll_cylinder`（L1161）：把圆柱面参数域 (u=弯曲角, v=轴向) 线性映射到平面，`y_scale = BA / bendAngle`，2D 边保留 line / BSpline（L1186-1204）；输出折弯带中线 `BendInfo`（角度、半径、方向）；
   - 沿根到各面的路径累乘矩阵，把每条边和折弯线落到根面平面。
   - **硬限制**：折弯边必须是直线（L1400 否则 `RuntimeError`）；折弯面必须是圆柱；bendAngle < 359.9°。
5. **补偿** `BendAllowanceCalculator`（L702）：`BA = (radius + k·thickness) · angle`，ANSI/DIN 换算 + 查表。
6. **2D 提取** `SketchExtraction`（L556）：外轮廓/内线/孔分层、`move_to_origin` 对齐、折弯角文字标注。

### 3.3 特征构造与其它命令的可借鉴点

- **折弯/法兰**（`SheetMetalCmd.py`）：输入是「选中面 + 边」而非 side 枚举；先算并施加 miter / relief / gap / extend 修整，再构造；`BendType` 区分 Material Outside/Inside 等；`smMakeFace` 用 `extLen` 与 miter 角生成梯形面；`smModifiedFace` 求相邻面夹角。
- **Hem**（`SheetMetalHem.py`）：`generateOpenHem` / `generateTeardropHem` 生成截面参数（bendRadius、legLength），类型 Flat/Open/Teardrop/Rolled，带 width/opening/gap1/gap2/auto miter/minReliefGap；几何由截面沿边生成。
- **实体→钣金**（`SheetMetalFromSolid.py`）：`smfsEdgeInfo` 按共享面夹角区分 bend 边；`offsetEdge` 得到折弯边；`calculateRipRadius = (t + tol) / tan(faceAngle/2)`；`analyzeBend` 生成 filletArc，再重建带折弯特征的参数化实体。
- **基础形状 / 延伸 / 角释放 / 折弯切口 / 闭合角**：均为「选面/边 → 局部面片 → extrude 加厚 → 布尔」模式，可直接借鉴交互与参数口径，代码独立实现。

### 3.4 FreeCAD_SheetMetal 没有的能力（必须自研）

- **变宽法兰（taper flange）**：全仓库 `taper` 零命中。
- **曲面板料**：基板只能是平面；无圆柱面基板/曲面板料展开。
- **非直折弯边**：V2 明确报错 `bends across non-straight edges ... not yet supported`。
- **圆锥面 / 可展直纹面展开**：仅做平面+圆柱折弯带。
- 因此本项目的差异化能力（变宽法兰、曲面板料、曲边法兰、圆锥/可展面展开）不能从 FreeCAD 抄，只能借鉴其「解析面 + 相切图 + 矩阵复合 + 参数域映射」的框架，在 OCCT 上自研。

### 3.5 许可边界

`C:\my\FreeCAD_SheetMetal\LICENSE` 为 **LGPL-2.1**；`packages/sheetmetal/package.json` 为 **Apache-2.0**。

- 只借鉴算法思想、数学公式、OCCT API 用法、参数口径（不受版权保护的 idea），用 TypeScript 独立 clean-room 实现；
- 不复制其源码、注释、函数名、文件结构与常量表；
- 提交记录中注明参考来源与「独立实现」；
- 如确需直接复用某段代码，只能放进独立 LGPL 包并保留许可与源码，默认不做。

## 4. 架构决策（ADR）

> 2026-12-23 落地状态总览：**D1 生效并落地**；**D3 合规边界成立**（实际参考源改为同源上游 brepjs-sheetmetal 0.5.0）；**D2、D4、D5 未落地，暂缓为后续阶段**（详见 §10）。§4.1～§4.5 与 §5 目标架构保留为后续重构的可选方案，不代表当前代码状态。

| 决策 | 初版意图 | 2026-12-23 状态 |
|---|---|---|
| D1 原地增强 | 保留包名/API/2D 链，模块级替换 | **已落地**（S-01～S-09 原地增强，27 个测试） |
| D2 OCCT 单内核 | `platform: ["occt"]` + `occt-wasm` peer | **未实施**，保持 `platform: []` 平台无关 |
| D3 clean-room | 不逐行移植 LGPL 代码 | **成立**，实际基准为 Apache-2.0 同源上游 `brepjs-sheetmetal 0.5.0` |
| D4 解析面图 V2 展开 | 作者态/实体态统一到解析面图 | **未实施**，仍为特征树 + 采样拟合 + 矩形轮廓 |
| D5 双向数据流 | `fromSolid` 反向重建特征树 | **未实施**，`facade.fromSolid` 仍是外来件展开入口 |

### D1 原地增强，不全新重写

> **落地状态：已生效并验证。** 实际按 `docs/plans/2026-12-21-sheetmetal-library-development-plan.md` 落地 S-01～S-09；`types.ts` 虽已扩展区域多边形与 `FlatSide` 边映射以支持变宽法兰与面内折弯，但基板仍为矩形，未改 `BaseSpec`。

- **决策**：保留 `@faicad/sheetmetal` 包名、公开导出、数据模型外壳与 2D 制造链；替换几何构造层与展开引擎，新增分析/内核层。
- **理由**：(1) 现有缺陷集中在两个模块，非全局坏死；(2) 现有 20 个测试与 API 是回归 oracle，重写会丢失兼容性且无法证明「新库更好」；(3) 下游 CLI/示例已按现有 API 调用，重写需要同步改调用方。
- **代价**：`types.ts` 需要从矩形假设松绑（基板从 `{length,width}` 扩展为 `BaseSpec`），可能带来一次 major 版本；旧作者态布局 `unfoldFns` 在过渡期与新引擎并存，需明确以新引擎为唯一真源。

### D2 OCCT 单内核，不兼容 smlib

> **落地状态：未实施，暂缓。** `packages/sheetmetal/package.json` 维持 `faijs.lib.platform: []`、仅声明 `@faicad/faijs` peer；源码经 `@faicad/faijs/api` 通用平台面调用，变宽法兰、面内折弯、真圆弧孔槽均在此模型下完成。该决策不再描述当前架构，见 §10 修订。

- **决策**：新几何能力直接绑定 OCCT；库级声明 `faijs.lib.platform: ["occt"]`，`peerDependencies` 增加 `occt-wasm`（按 `docs/library-dev-guide.zh.md` §2.11：platform 含 occt ⟹ 必须声明 occt-wasm peer）；新增内核绑定函数在元数据上标 `kernel: 'occt'`。
- **理由**：解析面参数域、边上 2D 曲线（PCurve）、相切连续性、`revolve`/`loft`/`thicken`/`offset`/`sweep`/布尔/history 是钣金展开与特征构造的必需品；smlib 覆盖不足且语义未必等价；双内核会把算法逼回「采样 + 近似」，与现有 `foreignUnfoldFns` 的教训一致。
- **合规约束**：不 `import 'occt-wasm'`、不调用 `initOcctWasm()`/`setOcctWasmInitFn()`（启动内核是宿主职责）；不读裸槽位 `getBackends().kernel.*`；只经 `getOcctKernel()`（平台面，来自 `@faicad/faijs/occt-kernel/occtKernel`）或 core 公共 API；内核调用全部收敛在 `src/kernel/`。
- **代价**：smlib 宿主无法使用本包（明确声明，不做静默降级）；brepkit 不再支持（类型层已标 deprecated）。

### D3 借鉴方式：clean-room

见 §3.5。代码评审加一条检查：新增文件不得出现 FreeCAD 仓库的逐行翻译痕迹。

> **落地状态：合规边界成立，参考源变化。** 后续实施以 `D:\Faicad\brepjs` 的 `brepjs-sheetmetal 0.4.1～0.5.0` 为行为基准并做异步/角度契约/命名/句柄释放适配；变宽法兰与面内折弯为自研扩展，不是 FreeCAD 移植。

### D4 展开模型：作者态与实体态统一到解析面图

> **落地状态：未实施，暂缓。** `src/unfold/` 未建立；`foreignUnfoldFns.ts` 在同步上游 0.5.0 修复后仍属采样拟合 + 矩形轮廓路线，作者态展开仍走特征树 + `layoutTree`。

- 新增 `src/unfold/` 解析展开引擎，输入是 OCCT 实体（含解析面信息）+ 根面选择 + 折弯补偿规则，输出带曲线边的 2D 图案；
- `unfold(part)` 与 `unfoldForeignSolid(solid)` 都走同一引擎：作者态特征树先生成真实 OCCT 实体，再走面图展开，保证「3D 与展开同源」；
- 旧矩形布局 `layoutTree` 仅保留作回归对照，不再作为新能力的实现路径。

### D5 双向数据流

`author`（特征 spec → 实体）与 `fromSolid`（实体 → 特征树）共用 `src/analyze/` 的面图/折弯带识别层，保证「导入件可展开、可编辑」。

> **落地状态：未实施，暂缓。** `src/analyze/` 未建立；当前 `facade.fromSolid` 仅为外来件展开入口，不支持反向重建参数化特征树。

## 5. 目标架构

### 5.1 分层

```
┌───────────────────────────────────────────────────────────────┐
│ L4 制造输出层（保留+升级）                                      │
│   dxfFns（弧/样条/分层标注）· nestFns · reportFns · validateFns │
├───────────────────────────────────────────────────────────────┤
│ L3 特征作者层（重构）                                           │
│   base(矩形/轮廓/圆柱曲面) · flange(直边/变宽/曲边) · contour    │
│   · loft · hem(5 型真实扫掠) · jog · junction · relief         │
│   · bendCuts · cutout · form                                   │
├───────────────────────────────────────────────────────────────┤
│ L2 展开引擎（新增，替代采样法）                                  │
│   unfoldSolid: 面图→生成树→逐面变换→2D 布局                     │
│   develop: 平面 / 圆柱 / 圆锥 / 可展直纹                         │
│   outline: 外轮廓/内线/孔/折弯线/切口（保留曲线边）              │
├───────────────────────────────────────────────────────────────┤
│ L1 分析与内核适配层（新增）                                      │
│   analyze: faceGraph · thickness · bends · featureTree识别     │
│   kernel: occt.ts · surface.ts · edge2d.ts · tangent.ts        │
│           build.ts · topology.ts   ← 唯一接触 OCCT 的地方        │
├───────────────────────────────────────────────────────────────┤
│ L0 数据模型与补偿（保留+扩展）                                   │
│   types.ts · allowanceFns · bendTableFns · materials           │
└───────────────────────────────────────────────────────────────┘
        公共入口：index.ts / api.ts / facade.ts（签名保持）
```

### 5.2 目录结构（新增/重构文件清单）

```
packages/sheetmetal/src/
  kernel/
    occt.ts         getOcctKernel() 封装、引擎断言、句柄桥接
    surface.ts      解析面类型/参数域/UV 求值/法向/轴/半径/半顶角
    edge2d.ts       边上 2D 曲线（PCurve）、参数域、BSpline 控制点
    tangent.ts      相切/连续判定（含解析判据与采样复核）
    build.ts        revolve / extrude / loft(thru sections) / thicken / offset / sweep / heal
    topology.ts     面/边邻接、共享边、history 面映射
  analyze/
    faceGraph.ts    相切面图 + 根面连通分量
    thickness.ts    厚度估计（同心圆柱众数 + 平行平面距离）
    bends.ts        折弯带识别（内/外同心圆柱、半径、角度、方向、中心线）
    featureTree.ts  实体 → 参数化特征树（fromSolid）
  unfold/
    unfoldSolid.ts  主流程
    transforms.ts   4x4 矩阵、unbend 变换复合
    develop.ts      平面/圆柱/圆锥/可展直纹展开映射
    outline.ts      外轮廓/内线/孔/折弯线/切口提取
    sketch.ts       2D 线段/弧/样条、容差清理、去重
  author/
    base.ts         矩形/任意轮廓/圆柱曲面板料
    flange.ts       直边/变宽(taper)/曲边法兰
    hem.ts          5 型真实截面扫掠（替代 HAIR hack）
    ...             contour/loft/jog/junction/relief/bendCuts/cutout/form
```

### 5.3 数据模型扩展（保持旧字段可读）

- `SheetMetalPart.base`：`{ kind: 'rect', length, width } | { kind: 'profile', loops: Loop2D[] } | { kind: 'cylindrical', radius, angleDeg, width }`（旧 `baseLength`/`width` 保留为 rect 的投影）。
- `FlatPattern.outline`：从「多边形点列」扩展为 `Loop2D`（line/arc/bspline 段），保留旧 `points` 兼容字段。
- 折弯记录 `BendFeature` 增加：`innerRadius`、`angleDeg`、`direction`、`allowance`、`developedLength`、`centerline2D`、`faceRefs`。
- `UnfoldResult` 增加 `diagnostics`（面映射表、容差、不支持面清单、seam 切口清单）。

### 5.4 解析展开引擎算法（V2）

1. **面识别**：遍历实体面 → 解析类型（plane/cylinder/cone/torus/bspline/other），记录参数域、轴/半径/半顶角、面积。
2. **相切边判定**：对共享边的两面在边上取中点+两端，比较面法向/切平面（容差 1e-6 rad）；plane-cylinder 用解析判据（轴到平面距离 == R）；cylinder-cylinder 同轴且同心 → 折弯带内外皮配对。
3. **折弯带识别**：一对同心圆柱面（R 与 R+T）+ 两条直/曲折弯边 → 一个折弯带，记录 bendAngle、半径、方向、轴向范围、中心线；平面-平面共面合并。
4. **面图与生成树**：节点=面，边=相切共享边；取用户指定根面（缺省最大平面）所在连通分量；最小生成树 → 以根为源的有向树；非树边（闭环折弯）标为 seam cut 并警告。
5. **展开变换**（独立实现 FreeCAD 同构数学）：
   - 圆柱带：参数域 u=角向、v=轴向；`BA` 由现有 `allowanceFns`/`bendTableFns` 解析（K 因子 / 折弯表 / 折弯扣除）；平面映射 `(u,v) → (v - vmin, (u - umin)·BA/bendAngle)`，边上 2D 曲线按同映射（line→line，BSpline 缩放控制点）；得到折弯带平面条带（曲线边自然保留，从而支持变宽/曲边）。
   - 相邻平面：在共享边建局部坐标系，反向旋转 bendAngle、沿法向平移 R、沿展开方向平移 BA，沿生成树路径累乘 4×4 矩阵。
   - 平面面：仅刚体对齐，保留全部原边（孔、槽、曲线边、缺口）。
   - 圆锥面：半顶角 α → 展开为扇形，展开角 `2π·sin α`，半径=母线长；可展直纹面：按母线离散或解析展开为条带（相邻母线保长）；不可展面（球/自由曲面）：返回 `NON_DEVELOPABLE` 错误，可选 `approximate: true` 三角展开并警告。
6. **2D 输出**：全部边按树路径变换到根面平面 → 去重/合并共线/清理小边 → 外轮廓、内轮廓（孔/切口）、折弯线（带角度/方向/半径/BA/展开长度）。DXF 分层：`OUTLINE` / `HOLES` / `BEND_LINES` / `FORM_CUTS` / `TEXT`。

**验收口径**：可展面展开前后面积相对误差 < 1e-6；每条边长度守恒；折弯带展开长度 == BA；折弯线位置与折弯带中线一致；round-trip（unfold → fold 或重新拉伸）体积/表面积误差 < 1e-6。

### 5.5 内核适配层需要确认/补齐的 OCCT 能力（P0 先盘点）

现有 core 已暴露：`revolve`、`loft`（`occt-primitives.ts` L430）、`thicken`（L462）、`surfaceType`（L715）、`getFaces`/`getEdges`/`sharedEdges`/`faceCenter`/`normalAt`/`pointOnSurface`/`isValid`/`bounds3D`、布尔、`applyMatrix` 等。

待盘点（P0 逐项验证 occt-wasm / `occtKernel.ts` 是否导出，缺口需在 core 的 `occt-kernel` 增加导出）：
- 面参数域与 UV 求值（`ParameterRange`、`ValueAt(u,v)`、`NormalAt(u,v)`）；
- 边上 2D 曲线（`CurveOnSurface`、Geom2d Line/BSpline 控制点与权重）；
- 解析面属性（圆柱轴/半径/参数范围、圆锥半顶角、平面位置/法向）；
- 相切/连续性查询（或退化为法向采样）；
- 构造：`BRepOffsetAPI_ThruSections`（变宽/曲边法兰放样）、`BRepPrimAPI_MakeRevol`（hem 截面回转）、`BRepBuilderAPI_Transform`、`BRepOffsetAPI_MakeThickSolid`/`offset`、`sweep`（沿曲线边法兰）；
- 拓扑/修复：`unifySameDomain`、`sew`、`ShapeUpgrade`/`heal`、history（面映射）。

### 5.6 特征作者层设计

| 特征 | 目标实现 | 展开方式 |
|---|---|---|
| 基板 `rect` | 保留（兼容） | 平面直接布局 |
| 基板 `profile` | 任意闭合平面轮廓（line/arc/bspline）→ `face` + `extrude` 厚度 | 平面直接布局 |
| 曲面板料 `cylindrical` | 圆弧截面 `revolve`/扫掠 + 厚度（shell/thicken） | 圆柱面参数域映射为矩形（弧长 = R·θ） |
| 直边法兰 | 沿直边构造折弯圆柱带 + 平面法兰（OCCT 解析面，不拼 box） | 折弯带 BA + 平面 |
| 变宽法兰 taper | 两开口轮廓（基边与末端，宽度/角度独立）→ `loft`(ruled/thru sections) + 加厚 | 折弯带按参数域展开 + 梯形/扇形平面（可展条件校验，非可展标近似） |
| 曲边法兰 | 沿圆弧/样条边扫掠截面（sweep）+ 加厚 | 等距曲线长度展开 |
| Contour flange | 截面链沿边扫掠（直边/曲边） | 各段 developed length 累加 |
| Lofted flange | 两开口轮廓直纹面 + 加厚（OCCT loft） | 可展→精确；否则三角近似 + 警告 |
| Hem | 5 型（Flat/Open/Teardrop/Rolled/Closed）截面生成 + 沿边 `revolve`/扫掠真实几何；移除 `CLOSED_HEM_HAIR` | 各弧段 BA + 直段长度（解析） |
| Jog | 双反向弯（真实圆柱带） | 解析 |
| Junction / 闭合角 | 两法兰交角处生成闭合/接缝几何 | 随父特征展开 |
| BendCuts | 折弯带端部避让切口（直边精确，曲边离散并标注 lossy） | 切口随展开落到折弯线端部 |
| CornerRelief / BendRelief | 圆/方/泪滴/长圆缺口，OCCT 精确圆 | 2D 缺口 |
| Cutout | 圆/槽/多边形/草图 → 真圆/样条工具实体布尔 | 保留精确曲线 |
| Form（louver/emboss） | 真实成形面（扫掠/放样）或明确标注近似 | 展开为成形切口/标记 |

### 5.7 API 兼容与版本策略

- 现有导出与签名全部保留；`unfold(part)`、`unfoldForeignSolid(solid, opts?)` 内部切换到 V2 引擎；新增可选 `opts`：`rootFace?`、`kFactor?`/`bendTable?`、`allowApproximate?`、`tolerance?`。
- 新增 API：`sheetMetal().base({kind:'profile'|'cylindrical',...})`、`.taperFlange(...)`、`.curvedFlange(...)`、`.hem({type:'rolled'|'teardrop'|...})`、`fromSolid(solid, opts)` 返回 `{ part, featureTree, diagnostics }`。
- 版本：纯扩展字段走 minor；若必须改 `SheetMetalPart` 必填字段则走 major，按 `AGENTS.md` 版本流程用 `npm run set-version -- <ver>` 并由脚本改写所有版本号。

## 6. 开发计划（P0–P5）

> 2026-12-23 状态：以下 P0–P5 为初版计划，**均未启动**。实际执行的是 `docs/plans/2026-12-21-sheetmetal-library-development-plan.md` 的 WP-1～WP-5（见 §6.0 实际执行结果）；P0–P5 保留作为后续是否需要内核级重构的备选路线。

### 6.0 实际执行结果（WP-1～WP-5，2026-12-22）

| 工作包 | 需求 | 落地结果 | 对应初版计划覆盖 |
|---|---|---|---|
| WP-1 | S-01、S-02 | 完成：`miterFns.ts` 角平分线法向、`authorFns.ts` down 平板区间 | 部分覆盖 P3 斜接与布尔问题 |
| WP-2 | S-03、S-04、S-05 | 完成：外来件展开同步上游 0.5.0、`addCutouts`、真圆柱/圆弧孔槽 | 部分覆盖 P3 Cutout；**未覆盖** P1 解析面图 V2 |
| WP-3 | S-06 | 完成：`lengthEnd` 变宽法兰、梯形区域与 `FlatSide` 边映射、斜边子法兰、梯形 cutout | 覆盖 P2 变宽法兰（但用解析梯形构造，非 OCCT loft） |
| WP-4 | S-07、S-08 | 完成：`InPlaneBendSpec`/`addInPlaneBend`/`localBends`；hem 不扩展 | 初版未列；**未覆盖** P3 Hem 真实扫掠 |
| WP-5 | S-09 | 完成：`i35.step` 夹具入仓 + 端到端重建/compare/unfold/fold/DXF | 新增验收闭环 |

结论：初版 §6 中「变宽法兰」一项已由 WP-3 以更低风险的方式达成，曲面板料、曲边法兰、圆锥/直纹展开、解析展开引擎、Hem 真实几何、`fromSolid` 仍未启动；后续是否启用 P0–P5 见 §10。

> 估算按单人全职；每阶段结束必须：自写测试 → 受影响测试 → 全绿后才允许跑 CI（`scripts/ci.ps1`），且只重跑失败项。

### P0 能力盘点与护栏（约 1 周）

- **任务**：① 盘点 occt-wasm / `occtKernel.ts` 导出能力（§5.5 清单），落盘缺口与 core 补口任务；② 建立 sheetmetal 的 OCCT 测试夹具（直接取 `getOcctKernel()` 的测试 setup）；③ 固化现有 20 个测试为回归基线并记录展开精度基线；④ `package.json` 增加 `platform: ["occt"]`、`occt-wasm` peer、`kernel: 'occt'` 标注规范；⑤ 建立 LGPL clean-room 记录模板。
- **验收**：能力清单文档落盘；现有测试全绿；夹具能跑通一次 `getOcctKernel()` 调用；无新增 lint/typecheck 错误。

### P1 解析展开引擎 V2（平面 + 圆柱，约 2–3 周）

- **交付**：`src/kernel/`（surface/edge2d/tangent/topology/build 骨架）、`src/analyze/`（faceGraph/thickness/bends）、`src/unfold/`（unfoldSolid/transforms/develop(plane+cylinder)/outline/sketch）；`unfoldForeignSolid` 切到 V2；支持任意平面轮廓、孔、切口、曲线边保留；DXF 分层升级。
- **测试**：现有 foreignUnfold 用例全部通过；新增：带圆孔/长圆孔/斜边/多弯链/盒体/闭环 seam/非圆柱面报错用例；面积/边长/BA/round-trip 精度断言；10 面零件 < 1s。
- **风险**：闭环折弯（盒四角）与分支路径的 seam 策略；相切判定容差。

### P2 曲面基板 + 变宽法兰 + 曲边法兰 + 圆锥/直纹展开（约 2–3 周）

- **交付**：`BaseSpec.profile`/`cylindrical`；`taperFlange`（两轮廓 loft + 加厚 + 展开）；`curvedFlange`（沿曲线边扫掠）；圆锥扇形展开、可展直纹展开、`NON_DEVELOPABLE` 错误路径；`author` 层切换到 OCCT 构造（不再 box 拼装）。
- **测试**：圆柱基板展开矩形（弧长 == R·θ，误差 < 1e-6）；变宽法兰上下底 == 实际边长；圆台展开扇形角 == 2π·sin α；STEP 导出→导入→展开一致；体积/面积对照解析解。
- **风险**：loft/thicken 在薄板上的布尔稳定性；非可展判定阈值。

### P3 Hem / Jog / Junction / Relief / BendCuts / Form 几何升级（约 2 周）

- **交付**：Hem 5 型真实扫掠几何（移除 `CLOSED_HEM_HAIR` 与 ≤120° 子弧拆分的几何妥协）；Junction 闭合角；BendCuts；CornerRelief 类型齐全；Cutout 使用真圆/样条；Form 真实成形或明确 `approximate` 标注。
- **测试**：hem 截面面积/展开长度解析对照；closed hem 无自交且 `isValid`；切口位置与 3D 一致；round-trip。
- **风险**：薄板扫掠自交；相切面布尔。

### P4 fromSolid 实体 → 特征树（约 2–3 周）

- **交付**：`analyze/featureTree`：bend 边识别（共享面夹角 + 同心圆柱配对）、厚度估计、半径/角度/方向、折弯中心线；重建参数化特征树并可重新生成实体；失败时输出诊断（哪张面/哪条边不支持）。
- **测试**：对 author 生成的 L/U/盒/带 hem/带 taper 五类零件识别重建后重新展开，与直接展开误差 < 1e-5；非钣金实体（如球、普通拉伸块）给出明确失败原因。
- **风险**：识别歧义（多折弯交汇、非标准圆角）；需与 P1/P2 的展开结果互为 oracle。

### P5 制造输出 / 性能 / 稳定化 / 文档（约 1–2 周）

- **交付**：DXF 支持弧/样条/折弯标注；`report` 增加折弯半径/角度/BA/展开长度/方向；`validate` 增加最小折弯半径、折弯干涉、切口间距、孔到折弯距离；性能优化（面查询缓存、批量拓扑）；文档、示例、`api-coverage` 刷新。
- **验收**：`npm run doc-sync`、API 覆盖门禁、`scripts/ci.ps1` 全绿。

### 里程碑

| 里程碑 | 内容 | 判定 |
|---|---|---|
| M1（P0+P1） | 外来件展开升级为解析引擎 | 任意平面+圆柱件展开精度达标，旧测试全绿 |
| M2（P2） | 变宽法兰 + 曲面板料 + 圆锥/直纹展开 | 三项新能力各有解析解对照测试 |
| M3（P3） | Hem 全类型真实几何 + 切口/闭合角 | 移除 HAIR hack，几何有效 |
| M4（P4） | 实体→特征树 | author 生成的五类件可反向重建并一致展开 |
| M5（P5） | 制造输出与稳定化 | CI/门禁全绿 |

## 7. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| occt-wasm 未导出所需 OCCT 能力（参数域/PCurve/thruSections/history） | P1/P2 阻塞 | P0 先盘点；缺口在 core `occt-kernel` 增加导出并补 core 测试；必要时用现有 `loft`/`thicken`/`revolve` 组合替代 |
| 布尔共面/相切导致 fuse 失败（现有 hem HAIR 即此问题） | 几何无效 | 用 OCCT 解析构造替代 box 拼装；先修整后布尔；`unifySameDomain`/`heal`；容差参数化并测试覆盖 |
| 闭环/分支/多折弯交汇 | 展开错位或漏面 | seam cut 策略 + 明确警告；盒体/四角件列为 P1/P2 重点用例；生成树选型可配置 |
| LGPL 污染 | 许可风险 | clean-room 规范 + PR 检查；不复制 FreeCAD 代码/注释/结构 |
| 数据模型兼容 | 下游破坏 | 旧字段保留、扩展字段可选；迁移层；必要时按版本流程升 major |
| 性能（WASM 调用开销、拓扑遍历） | 大件慢 | 面/边查询缓存；解析优先、避免采样；批量拓扑接口 |
| 非可展面误判 | 错误展开 | 默认报 `NON_DEVELOPABLE`，近似展开必须显式开启并带警告 |

## 8. 非目标（明确不做）

> 2026-12-23 注：首条「不兼容 smlib」是初版 D2 的推论，**目前未生效**；当前实现保持平台无关，既未绑定 OCCT 也未绑定 smlib。其余条目仍有效。

- 不兼容 smlib，不恢复 brepkit（初版 D2 推论，暂缓）；
- 不移植 FreeCAD 的命令/GUI/TaskPanel/属性系统；
- 不做折弯机工艺规划、排样算法重写（保留现有 `nestFns` 并仅升级输入几何）；
- 不做装配/动画/渲染；
- 不逐行翻译 FreeCAD_SheetMetal 源码。

## 9. 建议拍板项（默认值已给）

> 2026-12-23 状态：以上 4 项在 2026-12-21 均未拍板；后续实施绕开了这些决策（未改 `SheetMetalPart` 必填字段、未启用非可展面近似路径、未做 `fromSolid`、未扩 `HemSpec`），因此**仍待拍板**，但紧迫性已下降。

1. 版本策略：若 `SheetMetalPart` 必填字段变更，是否接受一次 major？（默认：接受，按脚本升版）
2. 非可展面：默认报错，还是默认近似展开？（默认：报错，`allowApproximate: true` 才近似）
3. `fromSolid` 是否纳入本期（P4）？（默认：纳入，排在 P2 之后）
4. Hem 是否要支持「rolled」全周卷圆与开口间隙参数？（默认：支持 Flat/Open/Teardrop/Rolled/Closed 五型）

## 10. 方案修订与下一步建议（2026-12-23）

### 10.1 修订后的判断

1. **「原地增强」已由实践验证，继续坚持**：在不改包名、不破坏公开 API、保持 `platform: []` 的前提下，已通过上游同源同步 + 自研扩展打通变宽法兰、面内折弯、真圆弧孔槽与 i35 端到端验收，且测试扩到 27 个文件。初版认为「必须靠 OCCT 单内核绑定才能推进」的前提**已被反证**，至少对已落地的几何能力不成立。
2. **「OCCT 单内核 + 解析面图 V2」从既定架构降级为条件性备选**：仅当出现当前平台面无法表达的需求（曲面板料、曲边法兰、圆锥/可展直纹面、物理精确 Hem 截面、导入件特征树反向重建）时，才重新评估 D2/D4/D5；重新启用前须先完成 §5.5 的 OCCT 能力盘点与 §9 拍板。
3. **变宽法兰的口径以已落地实现为准**：`FlangeSpec.lengthEnd?: number` 线性深度 + 梯形区域 + `FlatSide` 边映射，而非 §5.6 中的「两开口轮廓 `loft` + 加厚」；`lengthEnd !== length` 与 `miter` 组合显式报 `FLANGE_TAPER_MITER_CONFLICT`，不预留半成品入口。
4. **与 FreeCAD_SheetMetal 的对比结论不变**：其 V2 展开器仍仅支持平面 + 圆柱折弯带、折弯边必须直线，且无 taper / 曲面板料；本项目在变宽法兰与面内折弯上已超出 FreeCAD_SheetMetal 的能力范围，这一点需在后续对外说明中如实反映。

### 10.2 剩余缺口与建议顺序

| 顺序 | 缺口 | 建议路径 | 是否触发内核级重构 |
|---|---|---|---|
| 1 | 曲面板料、曲边法兰、圆锥/可展直纹展开 | 先做需求与可展性边界定义，再按 §5.5 盘点平台面/OCCT 能力缺口；若现有 API 已足够，优先沿用平台面增量实现 | 待定 |
| 2 | Hem 真实截面扫掠（移除 `CLOSED_HEM_HAIR`） | 先评估闭口 hem 自交与布尔稳定性；按 D3 clean-room 独立实现 | 待定 |
| 3 | 外来件展开统一到解析面图（3D 与展开同源） | 仅在曲面板料/曲边需求落地后启动，替代 `sampleFace`/`fitCylinder`/`buildRectOutline2` | 是 |
| 4 | `fromSolid` 实体 → 特征树 | 排在展开引擎统一之后，与作者态互为 oracle | 是 |
| 5 | DXF 弧/样条分层与制造校验增强 | 可独立完成，不依赖内核决策 | 否 |

### 10.3 文档使用口径

- 本文 §1～§9 记录 2026-12-21 的调研与方案原貌（含已过时判断），配合 §2.4、§4 落地状态、§6.0 与 §10 阅读；
- 当前代码行为与验收契约以 `docs/plans/2026-12-21-sheetmetal-library-development-plan.md` 及 `packages/sheetmetal/test/` 为准；
- 后续若拍板启动 OCCT 单内核重构，应新建独立方案文档，不在本文中直接改写已落地的原地增强结论。
