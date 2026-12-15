# SectionSet：STL / STEP 逆向建模的截面数据契约与 API（方案）

状态：**已落地**（2026-12-16；实际落点与偏差见 §14）

## 0. 需求原话

> 现在 mesh 和 brep 是分开的命名空间。而 brep 支持 sectionByPlane 方法。我想让 mesh 也支持这个方法，如何实现比较好？是转换为 brep 以后，调用 cad.sectionByPlane，还是在 mesh 端自己实现？

> 你需要理解使用场景，这个 sectionByPlane 用于 stl 文件的逆向建模。你去看 ../faijs-step/model3 目录的案例，然后告诉我应该如何设计，能否方便 ai 使用 faijs 进行逆向建模，而不是什么都是靠 python。

> 既然返回 SectionSet，就不要重用原来的 sectionByPlane 的 api。其次，如何导出这个 SectionSet。

> 原来的 step 逆向是否也可以重用这套 api？最好支持同样的 api。cad 侧需要有。

> levels 超出包围盒不应该报错啊，应该是空数据层。

> 好的，带上包含关系。请写出完整的设计和实现方案文档。

## 1. 背景：现有链路的实测代价

`faijs-step` 三批案例（`1_87`、`Dani_GT`、`model3/discs_recon`）的逆向建模链路都是**测量在 Python、建模在 faijs**：

| 环节 | 现有实现 | 规模 |
|---|---|---|
| STL 逐层截面 + 角向覆盖率 | `model3/discs_recon/scripts/_tmp_stl_topmeas.py` | 1840×1840 光栅 + shapely |
| 叶片截面连通域 + 扇区跟踪 | `_tmp_stl_blades3.py` | 49 层 × 10 片 |
| 截面 → `cad.profile` 字面展开 | `_tmp_gen_discs2.py` → `discs.fai.js` | 954 KB 源码 |
| 整模型体积/面积双向验证 | `_tmp_stl_compare3.py` | 自写三角-平面求交 |
| STEP 逐 band 截面 | `scripts/section_profiles.py` | 38 KB |
| STEP 面参数内省 | `scripts/stepgeom.py` + `analyze_geom.py` | 24 KB + 9.5 KB |

断点不在"faijs 不会建模"，在**测量这一段没有 faijs 侧的一等表达**。faijs 现有的 `cad.sectionByPlane` 是"切一刀、产出一个 `Shape`"，而逆向建模要的是"扫一批层、拿到可读数据、直接喂建模"。`scripts/README.md` 已经记录了这种错位的第一次让步：

> `slice_slab.mjs` …… **2026-12-14 起定位变更**：faijs 有了一等剖面面档（`sectionByPlane(..., { as: 'faces' })` + `cad.area` 直接给截面面积），单纯求面积不再需要薄板布尔；本脚本退为 golden 对照。

即：**产品侧已经在用 `sectionByPlane` 顶替测量工具，但它吐 `Shape`，测量结果读不出来、比不了、存不下**。本方案补的就是这一段。

## 2. 结论

新增一份**纯数据契约 `SectionSet`** 和五个围绕它的 op，`cad` 与 `cad_mesh` 提供**同名同参同产物**的入口：

| op | 命名空间 | 输入 | 输出 |
|---|---|---|---|
| `cad_mesh.sections` | mesh | `MeshShape` | `SectionSet` |
| `cad.sections` | cad | `Shape`（BREP） | `SectionSet` |
| `cad.profileFromRings` | cad | `SectionSet` | `Shape[]` |
| `cad.sectionsToJson` | cad | `SectionSet` | `string` |
| `cad.compareSections` | cad | `SectionSet` ×2 | 比较报告 |

三条总原则：

1. **不跨引擎转换。** mesh 截面自己算，不走 `cad.fromMesh` → BREP → 切。
2. **不复用 `sectionByPlane`。** 它是产物型 op（吐 `Shape`），语义与产物类型都不同。
3. **空层是数据，不是错误。** 扫描型 op 求不到交线是合法观测值。

## 3. 不变量

- **I-1 命名空间按类型分，不按场景分。** `cad_mesh.sections` 存在是因为**输入是 `MeshShape`**；`sectionsToJson` / `compareSections` / `profileFromRings` 是纯数据 op，一律放 `cad`（`cad` 是内置绑定，始终存在；`cad_mesh` 依赖宿主注入 `ports.meshNamespace`）。这与 2026-12-15 api-split 方案的不变量 2 同口径。
  > 方案调整记录：前几轮讨论中 `sectionsToJson` / `compareSections` 曾计划放 `cad_mesh`。按本不变量重估后移到 `cad`——否则纯 BREP 宿主（无 `cad_mesh`）无法比较两份 `SectionSet`。
- **I-2 `SectionSet` 是纯 JSON 可序列化值。** 字段只允许 `number` / `string` / `boolean` / 数组 / 普通对象。**禁止 TypedArray**（`Float32Array` 经 `JSON.stringify` 会退化成 `{"0":…}`，既膨胀又不可读）。这是与 `MeshShape` 的刻意差异。
- **I-3 空层不报错。** `levels` 规格展开后，逐层必有一条记录；无交线的层是 `{ at, area: 0, rings: [], ringCount: 0 }`。
- **I-4 `sectionByPlane` 的报错语义原样保留。** 它是产物型 op，"求截面却求不到"必须抛 `E_SECTION_BY_PLANE_NO_INTERSECTION`（原则 9）。两套语义各归各的 op。
- **I-5 一份分类事实。** 外环/孔的归属规则只实现一处（`assembleSectionLoops`），`buildSectionFace` 与 `cad.sections` 共用；mesh 侧也收敛到同一规则。
- **I-6 未量化坐标算面积。** `digits` 只作用于输出的 `pts`；`area` / `centroid` 用原始坐标计算，否则量化会污染 A(z)，discs 案例 ±0.06 mm² 的精度会被 4 位小数吃掉。

## 4. 契约：`SectionSet`

### 4.1 定义

```ts
/** 契约版本。字段语义变化必须进位。 */
export type SectionSetVersion = 1

/** 截面平面。`u`/`v` 是平面内正交基（单位向量），2D 点即 (p·u, p·v)。 */
export interface SectionPlane {
  /** 平面上一点（mm）。`levels` 自此处沿 `normal` 量。 */
  point: [number, number, number]
  /** 单位法向。 */
  normal: [number, number, number]
  /** 平面内 u 轴（单位向量，构造规则见 4.3）。 */
  u: [number, number, number]
  /** 平面内 v 轴（= normal × u）。 */
  v: [number, number, number]
  /** 轴向糖的记录：`axis:'z'` 时写 'z'，否则省略。 */
  axis?: 'x' | 'y' | 'z'
}

/** 一个环。外环与孔环同构，靠 `parent` 区分。 */
export interface SectionRing {
  /** 平面 2D 点，闭合环（首点不重复）。 */
  pts: Array<[number, number]>
  /** 是否为孔环（等价于 `parent >= 0`，冗余但便于阅读）。 */
  isHole: boolean
  /** 所属外环在本层 `rings` 数组中的下标；外环自身为 -1。 */
  parent: number
  /** 带符号面积（mm²）。外环为正、孔环为负，见 4.3。 */
  area: number
  /** 平面 2D 质心（按面积加权）。 */
  centroid: [number, number]
}

/** 一层截面的观测值。 */
export interface SectionLevel {
  /** 沿 `plane.normal` 自 `plane.point` 的有符号距离（mm）。 */
  at: number
  /** 净面积（mm²）= 各外环面积绝对值之和 − 其孔环面积绝对值之和。空层为 0。 */
  area: number
  /**
   * `area` 是否为精确值。`false` 表示走了降级路径（缝面失败，退回折线多边形面积），
   * 该层的 `area` 是近似值。缺省为 `true`。
   */
  areaExact?: boolean
  /** 环数（= rings.length），空层为 0。冗余字段，便于 AI 快速判空。 */
  ringCount: number
  /** 环数组。排列顺序：外环、其全部孔环、下一个外环……（见 4.2）。 */
  rings: SectionRing[]
  /** 该层发生降级或退化时的说明，例如 `'tangent'` / `'face-stitch-failed'`。 */
  notes?: string[]
}

/** 一次扫描的完整结果。 */
export interface SectionSet {
  /** 契约版本。 */
  v: SectionSetVersion
  /** 坐标单位，恒为 'mm'（见 4.5）。 */
  unit: 'mm'
  /** 输入声明的原始单位（mesh 侧可能非 mm）。 */
  sourceUnit?: string
  /** 平面与基。 */
  plane: SectionPlane
  /**
   * `pts` 的离散精度（mm，弦高）。`0` 表示精确（mesh 侧的三角-平面交点无离散化）。
   * 比较/验收时用来判断 `pts` 级指标的置信度。
   */
  tol: number
  /** 层数组，按 `at` 单调递增。 */
  levels: SectionLevel[]
}
```

### 4.2 环的排列与包含关系

需求原话：「带上包含关系」。落地为 `SectionRing.parent` + 数组顺序：

- 一层内 `rings` 按「外环、其全部孔环、下一个外环、……」排列。因此外环的下标是稳定锚点，孔环紧跟其宿主。
- 外环 `parent: -1`；孔环 `parent` = 宿主外环在本层 `rings` 里的下标。
- **嵌套只支持一层**：外环里的孔不再有岛。沿用 `section-face.ts` 的既有边界（「孔中岛不做」）。出现二层嵌套时按最内层容器归属，并在该层 `notes` 记 `'nesting-truncated'`。
- 归属判据统一为：**取环上的第一个顶点，找包含它的、面积绝对值最小的已认定外环**（`section-face.ts:264-279` 的既有规则）。不用质心——凹多边形的质心可能落在环外。

### 4.3 归一化规则（两实现必须一致）

| 项 | 规则 |
|---|---|
| `u`/`v` 基 | 由 `normal` 确定性构造：`pick = |n.x| < 0.9 ? X : Y`，`u = normalize(pick × n)`，`v = n × u`。与 `cross-section.ts:68` / `section-face.ts:173` 完全一致 |
| 朝向 | 外环 CCW（`area > 0`）、孔环 CW（`area < 0`），以 `(u, v)` 为坐标系。若某层的最大面积环为负，整层所有环一起反向（保持孔/外相对关系） |
| 起点 | 环旋转到以 `(u, v)` 下字典序最小的顶点起始（先比 u 再比 v）。目的仅是让同一输入的两次运行逐字节一致，不承担跨源对齐 |
| 面积 | 鞋带公式，**未量化坐标**（I-6） |
| 闭合 | `pts` 首点不重复；`pts.length >= 3`，否则该环丢弃 |
| 量化 | `digits`（缺省 4）只作用于 `pts` 与 `centroid` 的输出；内部计算全用原始 `number` |

**跨源不追求点数组一致**：BREP 侧的圆弧在 `pts` 里离散成 N 个点，mesh 侧留下的是 M 个交点，两者天然不同。跨源一致性只靠上面这张表和 §7 的比较器。

### 4.4 `levels` 参数

三种写法（faijs 宗旨：同一意图允许多种写法）：

```ts
levels: 3.5                                      // 单层，等价于 [3.5]
levels: [3.49, 3.5, 3.51]                        // 显式枚举
levels: { from: 3.49, to: 4.0, step: 0.01 }      // 步长展开（含端点，容差 1e-9）
levels: { from: 3.49, to: 4.0, count: 52 }       // 等分展开（含端点）
```

- 展开后的层数上限 `MAX_SECTION_LEVELS = 2000`，超出报 `E_SECTIONS_LEVELS_TOO_MANY`（防止 AI 手滑写 `step: 0.0001`）。
- `step` 必须为正、`to >= from`（法向为负时调用方给负的 `levels`），违反报 `E_SECTIONS_BAD_LEVELS`。
- 展开后 `at` 单调递增并去重（`1e-9` 容差）。

### 4.5 单位

`SectionSet.unit` 恒为 `'mm'`。输入单位非 mm 时（mesh 侧 3MF 可能是 inch），按 units 表换算到 mm 后再切，并把原始单位记进 `sourceUnit`。BREP 侧内核恒 mm，`sourceUnit` 省略。

## 5. 两个实现

### 5.1 mesh 侧：`cad_mesh.sections`

复用 `packages/mesh/src/boolean/cross-section.ts` 的 `computeSection(geometry, plane)`：三角-平面求交 → 端点量化缝合 → 外环/孔分类 → （预览用）earcut。新增批量入口 `computeSectionsBatch`，避免逐层重复建 `refs` 索引表：

```
computeSectionsBatch(mesh, { lines: Plane[], tol }) -> SectionLevel[]
  for each plane:
    segments = intersectMeshPlane(mesh, plane)        // 纯算术，O(n)
    loops    = stitchLoops(segments, basis, STITCH_TOL)
    rings    = classify(loops, basis)                 // 规则同 §4.2
    normalize(rings)                                  // 朝向 + 起点，§4.3
```

要点：

- 每个平面只遍历一次三角形；`refs` 在批内建一次（现状 `cross-section.ts:106-109` 每调用建一次，49 层就是 49 次 119k 对象分配）。
- `cross-section.ts` 的 `holesOf` 分类规则改为 §4.2（首个顶点 + 最内层容器），与 BREP 侧合并为同一规则（I-5）。**这会改动 `buildExtrudedProfile` 的入参语义**，改前先跑 `packages/mesh` 全量测试。
- 大坐标：`STITCH_TOL = 1e-4` 是绝对量，而 positions 是 `Float32Array`（相对 eps ≈ 1.19e-7），坐标超过约 840 mm 后浮点间距就大于缝合网格间距，`key2D` 会把相邻端点量化成不同 key、环缝不上。因此 `|coord| > 800` 时先平移到局部帧再切、再平移回来（与 BREP 侧 A1 同手法，阈值由 `1e-4 / 1.19e-7` 反推）。
- 缝不成环：该层记 `rings` 尽力结果 + `notes: ['open-chain']`，不报错（I-3）。

### 5.2 cad 侧：`cad.sections`

复用 `section-by-plane.ts` 的内核调用（含 A1 大坐标归一化）与 `section-face.ts` 的穿环装配。**前置重构**：把 `section-face.ts` 里"穿环 → 分类 → 建面"拆成两段：

```
assembleSectionLoops(kernel, curves, planePoint, normal) -> { outers: Loop[], holesOf: Map<Loop, Loop[]>, basis, degenerate }
buildSectionFace(kernel, curves, ...)  // 改为调用 assembleSectionLoops 后建面，对外行为逐位不变
```

`cad.sections` 每层：

1. `kernel.sectionByPlane(solid, point, normal)`（A1 归一化照旧）。
2. 空 → 空层（I-3）。
3. `assembleSectionLoops` → 环 + 归属。
4. `area` 优先取精确值：建面后 `kernel.getSurfaceArea(face)`；建面失败则退回折线多边形面积，`areaExact: false` + `notes: ['face-stitch-failed']`。
5. `pts`：交线按 `tol`（缺省 `1e-3` mm 弦高）采样后投影到 `(u, v)`。`sampleEdge` 现在硬编码 `0.05`（`section-face.ts:102`），要参数化——注意默认值改动会影响 `as:'faces'` 的缝面精度，**`buildSectionFace` 保持 `0.05` 不变，`sections` 单独传 `tol`**。

### 5.3 数据 → 轮廓：`cad.profileFromRings`

```
cad.profileFromRings(set: SectionSet, opts?) -> Shape[]
  opts: { levels?: number[] | {from,to,step}   // 只取部分层（复用 §4.4 展开）
          resample?: number      // 每环等点数，缺省 0 = 不重采样
          align?: 'none' | 'centroid' | 'first'  // 起点对齐，缺省 'centroid'
          ccw?: boolean          // 缺省 true }
```

实现：每层按 `parent` 分组 → 每组的 `pts` 转成 `ProfileLineSeg[]`（相邻点连线，末点回连首点）→ 组内第一个 contour 是外环、其余是孔 → 调 `buildProfileShape`，`plane` 用 `set.plane` 的 `{ origin: point, normal, xAxis: u }`。

`align`/`resample` 内建的理由：这是**放样契约**不是用户偏好。`SEMANTIC_PIPELINE §2` 整节在讲「鞋带公式定符号 → 起点选质心方向最远点 → 弧长均匀重采样固定点数」，否则 ruled loft 会扭曲。案例里这是 Python 的 `resample()` 在干。

返回 `Shape[]`（每层一个带孔轮廓）——注意 `Shape[]` **不能用 `defineOp` 包装**（`define-op.ts` 的 brep 包装会把返回值收养成单个 `Shape`，见 `api/measure-query/index.ts:15-20` 记录的形态二分），要写成普通函数 + `getBrepApi()`，按 `arg-spec` 登记。

### 5.4 导出：`cad.sectionsToJson`

```
cad.sectionsToJson(set: SectionSet, opts?) -> string
  opts: { fields?: 'areas' | 'rings' | 'all'   // 缺省 'all'
          levels?: ...                          // 子集，复用 §4.4
          digits?: number                       // 再量化一次，缺省沿用 set
          pretty?: boolean }                    // 缺省 false
```

三档产物：

| `fields` | 内容 | 体积（discs 49 层示例） | 用途 |
|---|---|---|---|
| `areas` | `{ v, unit, plane, levels: [{ at, area, ringCount }] }` | 几十 KB | **最高频**。A(z) 表，AI 直接看趋势 |
| `rings` | 各层 `rings`（`pts` + `parent` + `area`），不含 `plane` 冗余 | 数百 KB | 建模输入 / 几何复核 |
| `all` | 上面并集 + `plane` / `tol` | — | 存档、可重放 |

落盘走**现有通道，零宿主改动**：

```
node fai_run.mjs scan.fai.js --save json=out/sections.json
```

依据：`exportStl` / `exportStep` 一族都是"op 返回字节或文本、宿主落盘"，`scripts/README.md` 已确认 `activeValues` 转发非几何值、`--save 名字=路径` 直接可用。本 op 只需产出字符串。

**不受 `scriptExportPolicy: 'noop'` 门禁约束**：那个门禁管的是"产文件、读载荷"；本 op 只做字符串化，不碰文件系统，纯渲染宿主上照常工作。

**不做 `sectionsFromJson` 回读。** 下一轮脚本要同一批层，重跑 `cad_mesh.sections` / `cad.sections` 即可（O(n) 纯算术，远低于 100 MB STL 的加载成本）；开第二个数据入口会立刻产生"哪个是权威"的问题，违反「一个事实一个家」。

### 5.5 验收：`cad.compareSections`

```
cad.compareSections(a: SectionSet, b: SectionSet, opts?) -> SectionCompareReport
  opts: { areaAbs?: 1e-3, areaRel?: 1e-3, centroid?: 0.05, hausdorff?: 0.05 }
```

```ts
export interface SectionCompareReport {
  verdict: 'EQUAL' | 'DIFFERENT' | 'UNDETERMINED'
  /** 只比较两侧都存在的层；`at` 按 areaAbs 之外的对齐容差匹配，不匹配的层列在这里。 */
  missingInB: number[]
  missingInA: number[]
  levels: Array<{
    at: number
    areaA: number
    areaB: number
    areaDiff: number
    areaRel: number
    centroidDist: number
    hausdorff: number
    pass: boolean
  }>
  /** 逐层积分差 ∫ΔA d(at)（mm³）。逆向建模最常用的单一指标。 */
  volumeIntegralDiff: number
  worstLevel: number | null
}
```

- **不比点数组**：两侧顶点集天生不同。
- Hausdorff 用采样近似：把 B 的环点按 `maxEdge/hausdorff` 采样后求到 A 环多边形的最短距离，取单向上界。
- 层匹配按 `at` 的绝对值容差（缺省 `max(1e-6, 1e-6 * |at|)`），不匹配的进 `missing*`，不静默跳过。
- `volumeIntegralDiff` 用梯形法在**两侧共同存在的层**上积分，并记录样本范围——这直接对应 discs 案例的 `∫A(z)dz` 指标。

## 6. 参数与错误码

统一入参：

```ts
type PlaneSpec =
  | { axis: 'x' | 'y' | 'z' }                        // 糖：point=[0,0,0]，normal=单位轴
  | { point: [number, number, number]; normal: [number, number, number] }

interface SectionsCommonOpts {
  plane?: PlaneSpec            // 与 axis 二选一
  levels: LevelsSpec           // §4.4
  digits?: number              // 4
  minArea?: number             // 0；面积小于此值的环丢弃（案例里 <0.1 mm² 的碎屑）
  tol?: number                 // 仅 cad 侧有效（pts 弦高），缺省 1e-3；mesh 侧忽略并记 tol: 0
}
```

| 错误码 | 触发 |
|---|---|
| `E_SECTIONS_BAD_VEC` | `point` / `normal` 不是 3 个有限数、`normal` 为零向量 |
| `E_SECTIONS_BAD_PLANE` | `axis` 与 `point/normal` 同时给（或都不给） |
| `E_SECTIONS_BAD_LEVELS` | `step <= 0`、`to < from`、`count < 1`、数组为空 |
| `E_SECTIONS_LEVELS_TOO_MANY` | 展开后层数 > 2000 |
| `E_SECTIONS_BAD_INPUT` | 输入不是 `MeshShape` / 不是 BREP `Shape` / 不是 `SectionSet` |
| `E_SECTIONS_UNIT` | 输入单位不在 units 表内 |

**明确不设**：`E_SECTIONS_NO_INTERSECTION`。空层是数据（I-3）。

## 7. 实现落点

| 文件 | 动作 |
|---|---|
| `packages/core/src/api/sections/contract.ts` | 新增。`SectionSet` 全部类型 + `normalizeSection(rings, basis, digits)` + `expandLevels(spec)` + `quantize` |
| `packages/core/src/api/sections/section-loops.ts` | 新增。从 `section-face.ts` 抽出 `assembleSectionLoops` / `classifyLoops` / `planeBasis` |
| `packages/core/src/api/sections/sections.ts` | 新增。`cad.sections`（普通函数 + `getBrepApi()`，不走 `defineOp`） |
| `packages/core/src/api/sections/profile-from-rings.ts` | 新增。`cad.profileFromRings`（返回 `Shape[]`，普通函数） |
| `packages/core/src/api/sections/sections-to-json.ts` | 新增。`cad.sectionsToJson` |
| `packages/core/src/api/sections/compare.ts` | 新增。`cad.compareSections` |
| `packages/core/src/api/section-face.ts` | 改。`buildSectionFace` 改调 `assembleSectionLoops`，`sampleEdge` 的 `0.05` 提为参数（默认不变），对外逐位不变 |
| `packages/mesh/src/mesh-ns/sections.ts` | 新增。`cad_mesh.sections`（`meshOp`，返回对象，先例 `cad_mesh.bbox`） |
| `packages/mesh/src/boolean/cross-section.ts` | 改。加 `computeSectionsBatch`；分类规则收敛到 §4.2；加 canonical start；加 ~800 mm 归一化 |
| `packages/core/src/api/profile.ts` | 不改。`profileFromRings` 复用其 `buildProfileShape` |
| `packages/core/src/api/surface/arg-spec.ts` | 登记 4 个 cad 侧 op（`@group 测量`），`levels` 的量纲 spec 参照 `contoursDimSpec` |
| `packages/mesh/src/mesh-ns/index.ts` | `MeshNamespace` + `createMeshNamespace` + `MESH_OP_NAMES` 加 `sections` |

## 8. 生成物与门禁

新增脚本面 op 会牵动下列生成物/门禁，缺一个 CI 就红：

| 项 | 命令/位置 |
|---|---|
| 符号表 `lang/symbol-table.generated.ts` | `npx tsx packages/core/scripts/gen-symbol-table.ts` |
| `api/api.d.ts` | `npx tsx packages/core/scripts/gen-api-dts.ts` |
| API 手册 `docs/ops-api-inventory.md` | `npx tsx scripts/gen-ops-api-inventory.ts` |
| op 目录覆盖测试 `test/docs/op-index-coverage.test.ts` | 补目录条目后跑 |
| `paramDims` 一致性 `node scripts/check-op-dims.mjs` | 5 个 op 都要登记 |
| API 测试覆盖 `npx tsx scripts/check-api-test-coverage.ts --package=packages/mesh` | L1 + L2，`packages/mesh/api-coverage-baseline.json` 若需暂放则显式记录 |
| 文档规范 `npm run doc-sync` | JSDoc / 链接 / Mermaid 等 10 项 |

## 9. 测试计划

| 测试文件 | 断言 |
|---|---|
| `packages/mesh/test/sections/section-levels.test.ts` | `levels` 四种写法展开一致；`step<=0` / `to<from` / 超 2000 层各报对应错误码 |
| `packages/mesh/test/sections/empty-levels.test.ts` | 全部层在包围盒外 → 每层 `{area:0, rings:[], ringCount:0}`，**不抛错**；部分层在外 → 只有空层为空，其余正常；`sectionsToJson({fields:'areas'})` 里空层表现为 `area: 0` 而不是缺行 |
| `packages/mesh/test/sections/holes-parent.test.ts` | 带通孔件：外环 `parent:-1`、孔环 `parent` 指向宿主；`rings` 顺序为「外环、其孔」；`area` 净面积 = 外环 − 孔；`minArea` 丢碎屑 |
| `packages/mesh/test/sections/normalize.test.ts` | 外环 `area>0`、孔环 `area<0`；起点为字典序最小顶点；同输入两次运行逐字节相同；`digits` 只改 `pts` 不改 `area` |
| `packages/mesh/test/sections/big-coord.test.ts` | 同一几何平移到 5000 mm 外再切，环数/面积与原位一致（归一化生效）；不归一化时该用例会失败（`GOTCHA:` 注释钉住） |
| `packages/core/test/sections/assemble-loops-parity.test.ts` | `assembleSectionLoops` 抽函数后，`sectionByPlane({as:'faces'})` 的面积/面数逐位不变（回归基线取自现状） |
| `packages/core/test/sections/sections-brep.test.ts` | box 中分 4 层面积 = w×d；带孔件 `area` 走精确值（`areaExact !== false`）与解析值差 < 1e-9 |
| `packages/core/test/sections/tangent-degrade.test.ts` | 平面切在圆柱顶面相切 → `notes` 含 `'tangent'`、`area≈0`、不抛错；缝面人为失败 → `areaExact:false` + `'face-stitch-failed'` |
| `packages/core/test/sections/profile-from-rings.test.ts` | 每层 `Shape[]` 长度 = 层数；`cad.loft(shapes,{ruled:true})` 可跑通且体积与解析值差 < 1e-6；`resample` 后每环点数一致；`align:'centroid'` 时各层起点在同一物理方向 |
| `packages/core/test/sections/sections-to-json.test.ts` | `fields` 三档字段集合精确匹配；`round-trip`（`JSON.parse` → 再 `sectionsToJson`）逐字节一致；`levels` 子集只影响条目不改变数值 |
| `packages/core/test/sections/compare.test.ts` | 同一件自比 → `EQUAL`、`volumeIntegralDiff=0`；层错位 → `missingInA/B` 正确；面积超差单层 → `verdict:'DIFFERENT'` 且 `worstLevel` 指向该层 |
| `packages/tests/faijs/sections/discs-golden.test.ts` | 用 `model3/discs_recon` 的 `ex00.stl` 跑 49 层，A(z) 与 `doc/APPROACH.md` 表格逐点对齐（容差 0.1 mm²）；`∫A dz` 与源体积 167.372 mm³ 差 < 0.5% |

## 10. 里程碑

| 阶段 | 内容 | 验收判据 |
|---|---|---|
| **P0** | `SectionSet` 契约 + `cad_mesh.sections` + `cad.sectionsToJson` | discs 49 层 A(z) 与 `doc/APPROACH.md` 表格对齐（±0.1 mm²）；JSON 落盘可读 |
| **P0** | `cad.profileFromRings` | 3 行脚本复刻 `discs.fai.js` 的叶片 loft（954 KB 生成物 → 3 行） |
| **P1** | `cad.sections` + `assembleSectionLoops` 重构 | `Box_wires.step` 逐 band 面积复刻 `scripts/out/profiles.json`；`as:'faces'` 回归零变化 |
| **P1** | `cad.compareSections` | 源件自比 `EQUAL`；重建件对比给出与 `compare_steps.mjs` 同量级的 `volumeIntegralDiff` |
| **P2** | 三角分桶（按 z 区间索引三角形，把 O(n·L) 降到 O(n + 命中)） | 119k 三角 × 49 层耗时从 ~1 s 降到 < 0.2 s |
| **P2** | `sectionsToJson({ format: 'csv' })` 长表 | 仅在有真实消费方时做 |

P0 两项做完，"AI 写 faijs 做 STL 逆向"就成立：测量、建模、落盘全在一条脚本里，不需要 Python 当中转。

## 11. 与既有工具的迁移关系

| 现有工具 | 处置 |
|---|---|
| `scripts/slice_slab.mjs` | 已退为 golden 对照（README 2026-12-14 记录）；`cad.sections` 正式取代其求面积/取轮廓用途 |
| `scripts/section_profiles.py` | P1 完成后由 `cad.sections` 取代；保留为独立实现做交叉验证 |
| `scripts/slice_wedge.mjs` | **不动**。角向薄楔取的是"某一角度的真实剖面"，与平面截面不同问题 |
| `model3/discs_recon/scripts/_tmp_*.py` | 保留为 golden 数据源（§9 的 golden 测试直接吃它的产物） |
| `cad.sectionByPlane` | **零改动**。测试、`keep()` 语义、`as:'curves'/'faces'` 全部照旧 |

## 12. 未决 / 边界

1. **孔中岛不做**。沿用 `section-face.ts` 的既有边界；二层嵌套记 `'nesting-truncated'`。要支持需把 `parent` 改成树。
2. **非平面剖面不做**。锥面/球面剖面仍走薄板布尔。`sections` 只承诺"平面与体的交"。
3. **`cad.sections` 的 `tol` 默认值**（`1e-3` mm）需要实测校准：太粗会让 `pts` 级 Hausdorff 失真，太细会让 `pts` 点数爆炸（Ø8 圆在 1e-3 弦高下约 32 点，可接受；Ø800 下会到 300+ 点）。P1 时用 `1_87/Jante-*` 两个大件标定。
4. **`assembleSectionLoops` 重构的回归面**。`sectionByPlane({as:'faces'})` 是既有产品能力（`slice_slab.mjs` 已转向它），重构必须先落 `assemble-loops-parity.test.ts` 基线再动代码。
5. **mesh 侧分类规则收敛的副作用**。`cross-section.ts` 的 `holesOf` 同时供 `buildExtrudedProfile`（拉伸预览）使用，规则改动会影响预览的 cap 三角化。改前跑 `packages/mesh` 全量测试。

## 13. 与 2026-11-07 mesh 冻结条款的关系

`AGENTS.md` 记录「2026-11-07 起 mesh 执行链冻结、不新增能力」，指的是 **op 内的 mesh 实现槽**（当年 `defineOp({mesh, brep})` 的第二槽）冻结、不修不扩。2026-12-15 的 api-split 方案把网格能力重立为独立维护面 `cad_mesh`，本方案新增的是 `cad_mesh` 自己的 op，不触碰任何 op 内的 mesh 实现槽。

建议在 `AGENTS.md` 补一句明确边界：

> BREP 是唯一的精确执行链；`cad_mesh` 是独立维护的网格面，可新增网格能力。冻结的是 op 内的 mesh 实现槽，不约束 `cad_mesh` 命名空间。

不补这句，下一个执行的人会按冻结条款把本方案挡回来。

## 14. 实施记录（2026-12-16）

状态：**已落地**。本节记录实际落点与上面 §5/§7/§9 的偏差——以代码为准，本节只解释"为什么和方案不一样"。

### 14.1 落点偏差

| 方案写的 | 实际落地 | 原因 |
|---|---|---|
| `sections/contract.ts` 含 `normalizeSection` + `quantize` | `contract.ts` 只放类型 + `resolveSectionPlane` / `expandLevels` / `normalizeRings` / `netAreaOf` / `emptyLevel` / `makeLevel` / 三个常量；`quantize` 与平面几何原语另立 `sections/plane-geometry.ts` | 平面基、投影、带符号面积、点在多边形内、质心、反环、旋转到 canonical 起点这 8 个纯函数是两实现（BREP / mesh）共用的最小集，混进 `contract.ts` 会让"契约"文件变成算法文件 |
| 新建 `sections/section-loops.ts`，从 `section-face.ts` 抽 `assembleSectionLoops` / `classifyLoops` / `planeBasis` | **没有这个文件**。改成在 `section-face.ts` 里 `export` `Loop` / `SectionEdge` / `chainLoops` / `sampleEdge`（加 `deflection` 形参），新增 `collectSectionEdges` 并让 `buildSectionFace` 走它 | 抽出去的只有"取边 + 穿环"两步，`buildSectionFace` 剩下的逻辑（判共面、缝面、挖孔）与截面无关，抽 `assembleSectionLoops` 反而要复制一遍句柄释放顺序。导出 `chainLoops` 后 `sections.ts` 直接复用，回归面等于 0（`sectionByPlane` 的曲线收集改成 `collectSectionEdges`，行为逐位不变） |
| `cross-section.ts` 加 `computeSectionsBatch`、分类规则收敛、~800 mm 归一化 | `computeSectionsBatch` **没做**（测量口径改走新文件 `mesh/src/boolean/plane-loops.ts`）；`cross-section.ts` 只改三处：`STITCH_TOL` 提为可传 `options.stitchTol`、导出 `adaptiveStitchTol`、`key2D` 接受容差 | 方案 §12.5 自己提过风险：`computeSection` 的 `holesOf` 同时供 `buildExtrudedProfile`（拉伸预览的 cap）使用。实测发现它的缝合在"交点恰好落在顶点/面中分点"时走错分支留开放链（立方体 z=5 截面给 7 点、面积 87.5 而非 8 点 100）——修它会连带改预览 cap。所以测量口径**另立** `planeLoops()`（焊接 → 去重 → 按最小转角走环），预览口径原样不动 |
| `arg-spec.ts` 登记 4 个 cad 侧 op（`@group 测量`） | **没有登记**。4 个 op 是普通函数（返回纯数据 / `Shape[]`），不进 `ARG_SPEC`；手册章节改由 JSDoc `@group` 提供：`sections` / `sectionsToJson` / `compareSections` 归 `查询`，`profileFromRings` 归 `创建` | `arg-spec` 是 `defineOp` 派生路径的入参规格表；`paramDims` 同理不存在，`check-op-dims.mjs` 因此不要求它们 |
| `api.d.ts` 由生成器自动产出 | 生成器的 op 目录是**手写** `API_ENTRIES` + `ORDER` + 分区分组，已加 4 条 + 新分区「截面测量」+ 两条 type import（`SectionSet` / `SectionCompareReport`） | 该生成器不扫源码推导签名，只渲染手写目录 |
| `planeBasis`（方案未指定取法） | `planeBasisOf` 用「参考主轴在平面内的投影」定 `u`，`v = n × u` | 若用 `pick × n`，z 截面的 `(u, v)` 会转成 `(−y, x)`——读数不再等于 `(x, y)`，逆向建模对表时全部要换轴 |
| 方案未提 | `sections.ts` 新增两个实现细节：① 平面代表点改用「包围盒中心在该层平面上的投影」；② `trimClosingDuplicate` 去掉穿环末点 | ① OCCT 的 `sectionByPlane` 在**平面点远离几何**时静默返回空集（10 mm 盒子放 5000 mm 处、点位仍写 (0,0,2005) → 0 条交线；同平面改用 (5005,3005,2005) → 4 条）。A1 平移归一化只压浮点，救不了"点离几何太远"。`sectionByPlane` 同步修了（`section-by-plane.ts`，回归测试 `section-by-plane-far-point.test.ts`）。② `chainLoops` 闭合时末点 == 首点，留着会让 `cad.profile` 的 `makeLineEdge` 构造零长边失败 |

### 14.2 测试偏差

| 方案写的 | 实际 |
|---|---|
| `mesh/test/sections/{section-levels,empty-levels,holes-parent,normalize,big-coord}.test.ts` 五个文件 | 合成一个 `mesh/test/sections/mesh-sections.test.ts`（10 例）。用例覆盖：命名空间登记、空层不抛错、批量区间、inch→mm、1e6 mm 大坐标、`minArea`、`digits`、`step` 缺省报错、斜截面 |
| `core/test/sections/{assemble-loops-parity,sections-brep,tangent-degrade,profile-from-rings,sections-to-json,compare}.test.ts` | `core/test/api/sections-contract.test.ts`（19 例：`levels` 四写法、错误码、归一化、包含关系、JSON 三档、`profileFromRings` 与 `loft`）+ `core/test/api/sections-brep.test.ts`（19 例：box 逐层、带孔件精确面积、相切降级、A1 大坐标） |
| `packages/tests/faijs/sections/discs-golden.test.ts`（`model3/discs_recon` 49 层 A(z) 对表） | **未做**。golden 需要 `faijs-step` 的 STL 素材，跨仓依赖不进 CI；`∫A dz` 与源体积的核对留作使用方验收步骤 |

### 14.3 仍未决

1. `cad.sections` 的 `tol` 仍取 `1e-3` mm，**未**用 `1_87/Jante-*` 标定（§12.3 原样挂着）。
2. `SectionSet` 没有 `tol` 之外的置信度字段；`areaExact:false` + `notes` 是当前的唯一弱信号。
3. `mesh` 侧 `tol` 恒记 `0`（三角面本身没有弦高概念），已在 `SectionsOptions.tol` 的 JSDoc 里写明。