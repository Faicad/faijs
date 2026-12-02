# faijs PMI API 规范对齐重构方案（全规范对照版）

> 方案出处：claude-opus-6 + WorkBuddy
> 状态：已落地（faijs 侧 API 改造完成；drawing 流水线接入属后续节点）
> 日期：2026-12-02

---

## 0. 用户原始需求

> 「既然你找到了规范，那么明显是faijs的api设计有问题呀。根本没有surfaceFinish呀。给我重新梳理faijs的pmi相关的api，重新设计，必需完全按照规范的名字来。写一份开发文档出来。」

> 「那么是否其它规范里的内容，faijs也是没有对应设计的，你要全部对一遍，保证faijs的api符合规范，且ann class节点的输出，很容易匹配到faijs的api。此外，全局的和局部的，分成两个api。这样不会有混淆。程序只写全局的api。ai只写局部的api。」

相关裁定（同一需求链）：

> 「surfaceFinish到底要不要ai处理，看情况呀……全局表面处理不需要AI；标注在具体面上的需要AI找面。」

> 「你去读相关规范……中文和英文……ann-class.md名字来自规范。」

---

## 1. 结论

三条同时成立：

1. **命名按规范**。`surfaceFinish` / `PmiSurfaceFinish` / `addSurfaceFinish` / `kind:'surfaceFinish'` 不是规范名。规范的类别是 surface texture（表面结构）；roughness 是其 R-profile 成分，Ra/Rz/Rt/Rq 是参数符号。GDT 的 `circularity` / `concentricity` / `profileLine` / `profileSurface` 是 ASME 叫法，project 的 ann-class 已按 ISO/GB 定为 `roundness` / `coaxiality` / `lineProfile` / `surfaceProfile`，faijs 统一到这套名字，旧名只在读侧归一。
2. **全规范对照，不留空档**。ann-class 的 33 个规范特征值逐一对照 faijs PMI：尺寸注法 17 类、几何公差 14 项、基准、表面结构、螺纹、结构要素 6 类、未定义形状边、note。缺的补齐、错名的改正、二义的拆开（§4 给出完整对照总表）。
3. **全局/局部两分，职责不混**。凡是同时存在「图样统一标注」与「贴具体要素标注」两种写法的类别，拆成两个独立 API：程序只写全局 API，AI 只写局部 API。surface texture 与 note 按此拆；天然挂拓扑的 dimension / gdt / datum / threadHole 不拆（它们本来只有局部形态）。

---

## 2. 规范依据

| 规范 | 正式名称 | 在本方案中的作用 | 来源 |
|---|---|---|---|
| GB/T 131-2006 | GPS 技术产品文件中表面结构的表示法 | surface texture 类别名；统一标注 / 单独标注两种适用范围 | https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=E83E2264601B94071763C2D0537B927A |
| ISO 21920-1/-2:2021 | GPS — Surface texture: Profile — Indication / Parameters | 表面结构标注法与参数名（Ra/Rz/Rt/Rq…），替代 ISO 1302 | https://iso.org/standard/72196.html |
| GB/T 4458.4-2003 / ISO 129 | 机械制图 尺寸注法 | 尺寸注法 17 类的名称与符号 | 国标 / ISO 129 系列 |
| GB/T 1182-2018 / ISO 1101 | 几何公差 / GPS 几何规范 | 14 项几何特征名（ISO 英文叫法） | 国标 / ISO 1101 |
| GB/T 1182 / ISO 5459 | 基准 | datum 及其细分 | 国标 / ISO 5459 |
| GB/T 4459.1 / ISO 6410 | 螺纹表示法 | thread → threadHole | 国标 / ISO 6410 |
| GB/T 4459.5 / ISO 2540 | 中心孔表示法 | centerHole | 国标 / ISO 2540 |
| GB/T 324 / ISO 2553 | 焊缝符号表示法 | weld | 国标 / ISO 2553 |
| ISO 13715 | 未定义形状边 | undefinedShapeEdge | ISO 13715 |
| ISO 25378 / ISO 14405 系列 | GPS 特征与条件定义 / 尺寸特征 | characteristic 术语、尺寸修饰语 | ISO 25378 |
| ASME Y14.5 / Y14.36 / Y14.100 / B46.1 | GD&T / Surface Texture Symbols / Drawing Practices / Surface Texture | general/local 术语、lay、旧名来源对照 | https://asme.org/codes-standards/y14-standards |

**术语口径**：`roughness` 是 surface texture 的 R-profile 成分，不是与 dimension / gdt / datum 并列的 PMI 类别；Ra/Rz 是 profile 参数。不使用 `surfaceFinish`（规范无此类别；渲染侧 PBR `roughness` 是 0–1 材质参数，见 `api/appearance.ts`，同名会制造语义混淆）。

---

## 3. 设计原则：全局与局部两分

| 形态 | 判据 | 写入方 | API |
|---|---|---|---|
| **全局**（general） | 符号/要求在图纸统一位置给出，或整件适用，无拓扑落点 | **程序**（drawing 的 `note_pmi`） | `addGeneralNote`、`addGeneralSurfaceTexture` |
| **局部**（local） | 符号贴在轮廓线/尺寸界线/引出线上，指向具体面/边/点 | **AI**（model 阶段脚本） | `addLocalNote`、`addLocalSurfaceTexture`、`addDimension`、`addGdt`、`addDatum`、`addThreadHole` |

- 只有**天然两义**的类别才拆：surface texture、note。拆后 `scope` 字段整体取消，适用范围由 kind 与 API 名直接表达，`target` 的有无由类型强制，不再靠运行时判。
- 天然局部类（dimension / gdt / datum / threadHole）必须挂拓扑或几何定位，没有全局写法，保持单一 API。threadHole 由 `fai_drill` 几何 op 自动产出，归入"几何即标注"，不属 AI 手写局部注记。
- 判定全局/局部的事实来自图样：右上角统一标注 = general；贴轮廓线/引出线 = local。程序读 `arrows` / `featureRef` 等字段判定，缺字段时才退回 AI 判。程序不造 `faceBySelector` 伪目标。

---

## 4. ann-class 特征全集 → faijs API 对照总表

ann-class 的闭集真源是 drawing 侧 `scripts/ddtools/ann_kinds.py:78-101`（`CHARACTERISTICS` / `GDT_CHARACTERISTICS`）。下表逐项给出 faijs 落点；「处置」列是本方案要做的改动。

### 4.1 尺寸注法 17 类 → `PmiDimension`

| ann-class characteristic | 图上写法 | faijs 现状 | 处置 |
|---|---|---|---|
| `linear` | 尺寸线 + 箭头 | `dimType:'linear'` | 保留 |
| `diameter` | `⌀` / `Ø` | `dimType:'diameter'` | 保留 |
| `radius` | `R` | `dimType:'radius'` | 保留 |
| `angle` | `°` / 圆弧尺寸线 | `dimType:'angle'` / `'angle3pt'` | 保留（angle3pt 为实现细分） |
| `depth` | `↧` | **缺** | 新增 `dimType:'depth'` |
| `chamfer` | `C` / `×45°` | **缺** | 新增 `dimType:'chamfer'` |
| `sphericalDiameter` | `S⌀` | **缺** | 新增 `dimType:'sphericalDiameter'` |
| `sphericalRadius` | `SR` | **缺** | 新增 `dimType:'sphericalRadius'` |
| `arcLength` | `⌒` 帽子 | **缺** | 新增 `dimType:'arcLength'` |
| `chordLength` | 弦长直线尺寸线 | **缺** | 新增 `dimType:'chordLength'` |
| `square` | `□` / `B×B` | **缺** | 新增 `dimType:'square'` |
| `thickness` | `t` | **缺** | 新增 `dimType:'thickness'` |
| `taper` | 锥度 `◁` / `1:n` | **缺** | 新增 `dimType:'taper'` |
| `slope` | 斜度 / `1:n` | **缺** | 新增 `dimType:'slope'` |
| `referenceDimension` | 数字带圆括号 | **缺**（无 reference 标志） | 新增 `dimType:'referenceDimension'` |
| `theoreticallyExactDimension` | 数字带方框 | `theoreticalExact?: boolean` 字段 | 升为 `dimType:'theoreticallyExactDimension'`；原字段保留为读侧别名 |
| `undefinedShapeEdge` | ISO 13715 边标记 | **缺** | 归 §4.6 `PmiFeatureDesignation` |

设计取舍：`referenceDimension` / `theoreticallyExactDimension` 在规范里是尺寸的修饰形式，但 ann-class 是单值特征轴，不会输出「参考直径」这类组合。因此让它们直接成为 `dimType` 的合法值，渲染层按规范画圆括号 / 方框；如需保留底层几何形态，工厂可另收 `baseDimType`，由后续节点补充，不影响本表的直接匹配。

### 4.2 几何公差 14 项 → `PmiGdt`

ann-class 用 ISO/GB 英文叫法；faijs 现用 ASME 叫法，4 项同义不同名。统一到 ann-class 的名字，旧名降级为读侧别名（§7.3）。

| ann-class `gdt` 值 | 中文 | faijs 现值 | 处置 |
|---|---|---|---|
| `straightness` | 直线度 | `straightness` | 保留 |
| `flatness` | 平面度 | `flatness` | 保留 |
| `roundness` | 圆度 | `circularity` | **改名** → `roundness` |
| `cylindricity` | 圆柱度 | `cylindricity` | 保留 |
| `lineProfile` | 线轮廓度 | `profileLine` | **改名** → `lineProfile` |
| `surfaceProfile` | 面轮廓度 | `profileSurface` | **改名** → `surfaceProfile` |
| `parallelism` | 平行度 | `parallelism` | 保留 |
| `perpendicularity` | 垂直度 | `perpendicularity` | 保留 |
| `angularity` | 倾斜度 | `angularity` | 保留 |
| `position` | 位置度 | `position` | 保留 |
| `coaxiality` | 同轴度 | `concentricity` | **改名** → `coaxiality` |
| `symmetry` | 对称度 | `symmetry` | 保留 |
| `circularRunout` | 圆跳动 | `circularRunout` | 保留 |
| `totalRunout` | 全跳动 | `totalRunout` | 保留 |

改名后 ann-class 的 `gdt` 值可直接填进 `PmiGdt.gdtType`，零翻译。

### 4.3 基准 → `PmiDatum`

ann-class 只有 `datum`；faijs `datumType`（datumPlane / datumAxis / datumPoint / datumTarget）是合法细分，保留。ann-class 输出 `datum` 时由 AI 在局部按几何形态选 `datumType`，字段名一致。

### 4.4 表面结构 → 两个 API

| ann-class 值 | 图样形态 | 新 API | 写入方 |
|---|---|---|---|
| `roughness`（全局） | 图样右上角统一标注、`Ra 6.3` 无引出线 | `addGeneralSurfaceTexture({profile:'R', parameter:'Ra', value:6.3})` | 程序 |
| `roughness`（局部） | 符号贴在轮廓线/引出线，指向具体面 | `addLocalSurfaceTexture({target, profile:'R', ...})` | AI |

### 4.5 螺纹 → `PmiThreadHole`

ann-class `thread`（GB/T 4459.1）→ `threadHole`。faijs 的 `PmiThreadHole` 同时承载底孔几何与攻丝标注，字段比 ann-class 的输出丰富；由 `fai_drill` 几何 op 自动产出，字段名一致，保留。

### 4.6 结构要素 6 类 + 未定义边 → `PmiFeatureDesignation`（新增）

faijs 当前**没有**对应类型，drawing 侧一律落 `generalNote` 纯文字。为让 ann-class 输出有规范落点，新增一个结构要素标记类型，`featureType` 取 ann-class 的原值：

| ann-class characteristic | 依据 | featureType |
|---|---|---|
| `centerHole` | GB/T 4459.5 | `'centerHole'` |
| `spline` | 花键标记 | `'spline'` |
| `weld` | GB/T 324 | `'weld'` |
| `gearData` | 齿轮参数表 | `'gearData'` |
| `knurl` | 滚花 | `'knurl'` |
| `undercut` | 退刀槽 | `'undercut'` |
| `undefinedShapeEdge` | ISO 13715 | `'undefinedShapeEdge'` |

设计定位：这类标记多贴在具体要素上（中心孔在轴端、焊缝在接缝、滚花在表面），按用户原则为**局部、AI 写**；作为图样统一说明出现时仍由程序写 `generalNote`。drawing 程序侧当前落 `generalNote` 的行为不在本次改动内；接入 `PmiFeatureDesignation` 是后续节点的事。参数以规范字段结构化承载，`text` 逐字保留。

### 4.7 note → 两个 API

`note` → 全局 `PmiGeneralNote` / 局部 `PmiLocalNote`，已按全局/局部拆开，保留。

### 4.8 gap 汇总

| 类别 | 缺口数 | 处置 |
|---|---|---|
| 尺寸注法 | 11 类缺 dimType，1 类仅字段级 | 补齐 dimType，theoreticallyExact 升格 |
| 几何公差 | 4 项命名不一致 | 统一到 ISO/GB 名，旧名读侧归一 |
| 表面结构 | 非规范名 + 全局/局部二义 | 改名 + 拆两个 API |
| 结构要素 | 6 类 + 未定义边无类型 | 新增 `PmiFeatureDesignation` |
| 基准 / 螺纹 / note | 无缺口 | 保留（note 已拆两 API） |

---

## 5. 新数据模型（`api/pmi/types.ts`）

```ts
/** 尺寸注法类型：ann-class 尺寸类 characteristic 全集 + faijs 实现细分。 */
export type PmiDimensionType =
  | 'linear' | 'diameter' | 'radius' | 'angle'
  | 'depth' | 'chamfer' | 'sphericalDiameter' | 'sphericalRadius'
  | 'arcLength' | 'chordLength' | 'square' | 'thickness' | 'taper' | 'slope'
  | 'referenceDimension' | 'theoreticallyExactDimension'
  | 'linearX' | 'linearY' | 'linearZ' | 'angle3pt'   // 实现细分

/** GD&T 几何特征：ISO/GB 名，与 ann-class `gdt` 值一致。 */
export type PmiGdtType =
  | 'straightness' | 'flatness' | 'roundness' | 'cylindricity'
  | 'lineProfile' | 'surfaceProfile'
  | 'parallelism' | 'perpendicularity' | 'angularity'
  | 'position' | 'coaxiality' | 'symmetry'
  | 'circularRunout' | 'totalRunout'

/** Surface texture profile：R 粗糙度 / W 波纹度 / P 原始轮廓。 */
export type PmiSurfaceProfile = 'R' | 'W' | 'P'
/** 参数符号：规范名，单位 µm 由规范约定，不进字符串。 */
export type PmiSurfaceTextureParameter = 'Ra' | 'Rz' | 'Rt' | 'Rq'
/** Lay（表面纹理方向），ASME B46.1 / ISO 21920 用词。 */
export type PmiSurfaceTextureLay =
  | 'parallel' | 'perpendicular' | 'cross' | 'multidirectional'
  | 'circular' | 'radial' | 'particulate'

/** 图样统一标注的表面结构：无拓扑目标，程序写。 */
export interface PmiGeneralSurfaceTexture {
  readonly kind: 'generalSurfaceTexture'
  readonly profile: PmiSurfaceProfile
  readonly parameter: PmiSurfaceTextureParameter
  readonly value: number
  readonly lay?: PmiSurfaceTextureLay
  readonly productionMethod?: string
}

/** 贴在具体面的表面结构：必须给 FaceTopoRef，AI 写。 */
export interface PmiLocalSurfaceTexture {
  readonly kind: 'localSurfaceTexture'
  readonly target: FaceTopoRef
  readonly profile: PmiSurfaceProfile
  readonly parameter: PmiSurfaceTextureParameter
  readonly value: number
  readonly lay?: PmiSurfaceTextureLay
  readonly productionMethod?: string
}

/** 结构要素标记：featureType 取 ann-class 原值，局部、AI 写。 */
export type PmiFeatureType =
  | 'centerHole' | 'spline' | 'weld' | 'gearData'
  | 'knurl' | 'undercut' | 'undefinedShapeEdge'

export interface PmiFeatureDesignation {
  readonly kind: 'featureDesignation'
  readonly featureType: PmiFeatureType
  readonly target?: TopoRef
  readonly text: string
  readonly params?: Readonly<Record<string, string | number>>
}
```

不变式由工厂与 Shape 方法执行，不在渲染层补救：

1. `localSurfaceTexture` 必须有 `target` 且 `target.kind === 'face'`；`generalSurfaceTexture` 不得有 `target`。程序不生成 `faceBySelector` 兜底面。
2. `profile` 与 `parameter` 相容；本版只开 R-profile 的 `Ra|Rz|Rt|Rq`，W/P/motif 参数扩充另开变更，不靠自由字符串绕过。
3. `PmiItem` 联合与 `PmiItemKind` 同步为：`dimension | gdt | datum | generalSurfaceTexture | localSurfaceTexture | featureDesignation | localNote | generalNote | threadHole`。

---

## 6. 脚本面 API 与示例

### 6.1 改名与新增对照

| 旧（下线写入） | 新（唯一写入名） |
|---|---|
| `PmiSurfaceFinish` / `surfaceFinish()` / `addSurfaceFinish()` | `PmiGeneralSurfaceTexture` / `generalSurfaceTexture()` / `addGeneralSurfaceTexture()`（`general`）|
| 同上 | `PmiLocalSurfaceTexture` / `localSurfaceTexture()` / `addLocalSurfaceTexture()`（`local`）|
| `kind:'surfaceFinish'` | `kind:'generalSurfaceTexture'` 或 `kind:'localSurfaceTexture'` |
| `textureDirection` / `PmiTextureDirection` | `lay` / `PmiSurfaceTextureLay` |
| `method` | `productionMethod` |
| `PmiGdtType:'circularity'/'concentricity'/'profileLine'/'profileSurface'` | `'roundness'/'coaxiality'/'lineProfile'/'surfaceProfile'` |
| `theoreticalExact:true` | `dimType:'theoreticallyExactDimension'`（旧字段读侧保留）|
| 无 | `PmiFeatureDesignation` / `featureDesignation()` / `addFeatureDesignation()` |

### 6.2 全局 API（程序写）

```js
// 图样右上角统一 Ra 6.3：无面、无拓扑，程序从图纸识别结果直接生成。
part0.addGeneralSurfaceTexture({ profile: 'R', parameter: 'Ra', value: 6.3 })
// 全局说明文字仍走 generalNote。
part0.addGeneralNote({ items: [{ text: '未注圆角 R2' }] })
```

这是 case1 a01 的目标形态：`part.fai.js` 里不出现 `faceBySelector(part0, '>Z')` 伪目标。

### 6.3 局部 API（AI 写）

```js
// 符号贴在轮廓线上，指向具体面：由 AI 判面后给 target。
let face = cad.faceBySelector(part0, '>Z')
part0.addLocalSurfaceTexture({
  target: face, profile: 'R', parameter: 'Ra', value: 1.6, lay: 'circular',
})
part0.addLocalNote({ target: face, text: '此面淬火 HRC45' })
```

### 6.4 ann-class 输出直连

ann-class 交 `{"id":5,"c":"gdt","gdt":"coaxiality"}` → AI 在 model 阶段直接写 `addGdt({gdtType:'coaxiality', target, tolerance, datums})`；`gdt` 值即 `gdtType` 值。交 `c:'depth'` → `addDimension({dimType:'depth', targets, ...})`；`c` 值即 `dimType` 值。除表面结构需按图样判全局/局部、结构要素需选 `featureType` 外，其余类别零翻译。

### 6.5 查询

```js
cad.pmiItems(part0, { kind: 'generalSurfaceTexture' })
cad.pmiGeneralSurfaceTextures(part0)
cad.pmiLocalSurfaceTextures(part0)
```

`pmiOn` 的 `getTargets()`：全局类返回 `[]`，局部类返回 `[item.target]`；全局条目不参与按拓扑查询。

---

## 7. 渲染、导出与迁移

### 7.1 2D PMI 图层

- `drawSurfaceFinish` → `drawGeneralSurfaceTexture` / `drawLocalSurfaceTexture`，符号文字由 `profile + parameter + value` 组成，lay / production method 按符号位置追加。
- `itemAnchors()`：全局类返回 `'global'`，进图纸级 PMI 块，渲染为表面结构符号而非降级文字；局部类返回 `anchorOf(target)`。
- `drawItem()`：全局条目只画一次，局部条目按既有「每条只出现一次」规则挑视图；目标解析失败计入 `pmi.skipped`，不静默改挂。

### 7.2 STEP / 3MF

- `writePmiToXCAF()` 的两个 surfaceTexture 分支继续显式 skip（occt-wasm 未暴露 AP242 surface texture 写入绑定），数据保留在 `PmiSet`，不谎称已导出。
- `stepApVersionForPmi()` 的语义 PMI 判据仍只看 dimension/gdt/datum。
- 3MF metadata 直接序列化 `PmiSet`，新 kind 与字段随包流转。
- `step-pmi-import.ts:212` 的 `mapStepGdtType` 与 `mapStepDimensionType` 同步新字面量，读侧保留旧名映射。

### 7.3 旧数据读取迁移（`kind-alias.ts`）

只在读侧归一，不增加写路径：

| 旧输入 | 归一结果 |
|---|---|
| `kind:'surfaceFinish'` 且有 `target` | `kind:'localSurfaceTexture'` |
| `kind:'surfaceFinish'` 且无 `target` | `kind:'generalSurfaceTexture'` |
| `textureDirection` / `method` | `lay` / `productionMethod` |
| `gdtType:'circularity'/'concentricity'/'profileLine'/'profileSurface'` | 规范名 |
| `theoreticalExact:true` | `dimType:'theoreticallyExactDimension'` |
| `parameter:'Rmax'` | 旧参数，不伪装成新闭集成员；保留诊断或按调用方策略拒绝 |

迁移后过 §5 不变式；非法外部数据抛错或在调用方边界拒绝，不静默补面。

---

## 8. drawing 流水线影响

| 环节 | 现在 | 目标 |
|---|---|---|
| `ann-class` | 33 个规范特征值 | 不变；这是识别侧特征名，不改成 faijs 内部名 |
| `pmi_claims._DIRECT` | `roughness → surfaceFinish` | `roughness → generalSurfaceTexture/localSurfaceTexture`，按图样判适用范围 |
| `pmi_claims._DIM_KINDS` | 16 个尺寸类 | 补 `theoreticallyExactDimension`；`undefinedShapeEdge` 归 featureDesignation |
| `note_pmi` 全局粗糙度 | 程序块写 `addSurfaceFinish` + 伪 selector | 写 `addGeneralSurfaceTexture({...})`，无 target |
| `note_pmi` TOPO 通道 | `gdt/datum/localNote` | 加 `localSurfaceTexture`、`featureDesignation`（由 AI 在 model 写脚本行）|
| `prompts/model.md` | 「surfaceFinish 程序追加，你不写」 | 「全局 surfaceTexture 由程序追加；局部由你给面引用；gdt 用 ISO 名」 |
| 回归包 | case1 交稿含旧 API | 只改 `tests/regression/cases/<case>/<mode>/stub/` 并同步 `manifest.json`；`<包>/run/` 是现场产物 |

职责边界落到一句话：**程序只产生无拓扑的全局条目，AI 只产生带拓扑的局部条目**；程序拿不到 `TopoRef`，就不写局部 API。

---

## 9. 测试计划

「探针必须固化为测试」：每条写进现有测试文件，不写一次性脚本；缺陷测试同时钉住当前错误值与应有正确值。

| 测试文件 | 钉住内容 |
|---|---|
| `packages/core/test/api/pmi/pmi-types.test.ts` | 尺寸 17 类 dimType 齐；GDT 用规范名且旧名不在写入面；general/local surfaceTexture 工厂与 target 不变式；lay 闭集 |
| `packages/core/test/api/pmi/pmi-methods.test.ts` | Shape 挂载拆分后的 9 个 `addXxx`；写入面不再提供 `addSurfaceFinish` |
| `packages/core/test/api/pmi/pmi-query.test.ts` | 按新 kind 命中；`pmiOn` 对全局不命中、对局部命中 |
| `packages/core/test/api/pmi/pmi-kind-alias.test.ts` | 旧 surfaceFinish/gdt 旧名/theoreticalExact 字段的迁移；非法旧数据不静默补面 |
| `packages/core/test/api/view/view-pmi-layer.test.ts` | 全局表面结构进全局块且只画一次；局部挂目标面；无伪锚点 |
| `packages/core/test/brep/step-pmi-export.test.ts` | surfaceTexture 分支被 skip 且 PmiSet 保留；GDT import 映射新名 |
| `drawing: tests/test_pmi_rules.py` | 33 个 characteristic 全覆盖映射；roughness 按图样判 global/local |
| `drawing: tests/test_note_pmi.py` | 全局块写 `addGeneralSurfaceTexture` 且脚本无 `faceBySelector` 伪目标；局部 target 缺失报错 |

新增 API 过 `scripts/check-api-test-coverage.ts` L1/L2；生成面重跑 `npm run gen:surface` 与 `npm run gen:ops-api-inventory`，不手改生成文件。

---

## 10. 实施清单

1. `types.ts`：dimType 补 11 类、theoreticallyExact 升格；GDT 4 项改名；拆出 general/local surfaceTexture；新增 `PmiFeatureDesignation`；更新 `PmiItem` / `PmiItemKind` 与工厂。
2. `methods.ts`：Shape 接口与挂载更新（9 个 `addXxx` + 查询）。
3. `query.ts`：`getTargets()` 分支、新增两类 surfaceTexture 查询、`pmiOn` 全局排除。
4. `kind-alias.ts` + `step-pmi-import.ts`：旧名/字段读侧归一。
5. `api/view/pmi-layer.ts`：渲染改名、全局/局部分支、全局块画符号。
6. `brep/export/step-pmi.ts`：分支改名，skip 注释按当前事实写。
7. `api/pmi/index.ts` / `api/index.ts`：导出面同步。
8. 重跑生成器：`npm run gen:surface`、`npm run gen:ops-api-inventory`。
9. 测试按 §9 补齐并全绿后，再更新 drawing 侧映射、提示词与回归包 stub/manifest。
10. 本方案状态翻为「已落地」只在上述全部完成后进行。

---

## 11. 不在本方案范围

- 不改变 PMI 注册表、血缘聚合、仿射重映射机制；与命名无关。
- 不新增 AP242 SURFACE_TEXTURE 写入能力；那是 occt-wasm 绑定工程，另行立项。
- 不把 PBR 材质 `roughness`（`api/appearance.ts`）与表面结构参数混为一谈。
- 不改 ann-class 的特征值名；它已是规范名，且是识别侧真源。
- drawing 程序侧对结构要素落 `generalNote` 的行为不改；接入 `PmiFeatureDesignation` 属后续节点。
