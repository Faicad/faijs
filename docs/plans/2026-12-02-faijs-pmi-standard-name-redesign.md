# faijs PMI API 规范名重构方案

> 方案出处：claude-opus-6 + WorkBuddy
> 状态：方案（未实施）
> 日期：2026-12-02

---

## 0. 用户原始需求

> 「既然你找到了规范，那么明显是faijs的api设计有问题呀。根本没有surfaceFinish呀。给我重新梳理faijs的pmi相关的api，重新设计，必需完全按照规范的名字来。写一份开发文档出来。」

相关裁定（同一需求链）：

> 「你这个处理还是有问题。surfaceFinish到底要不要ai处理，看情况呀……此外surfaceFinish和roughness到底什么关系？」

> 「surfaceFinish和roughness的关系，你去读相关规范……中文和英文……ann-class.md名字来自规范。」

> 「很明显，这个应该是程序处理啊……全局表面处理……检查bug并修复。」

---

## 1. 结论

faijs 当前 PMI 数据模型里的 `surfaceFinish` / `PmiSurfaceFinish` / `addSurfaceFinish` / `kind: 'surfaceFinish'` 不是规范名。规范里的类别是 **surface texture（表面结构）**；roughness（表面粗糙度）只是 surface texture 的 R-profile 成分，Ra/Rz/Rt/Rq 是参数符号，不是类别名。新 API 使用 `surfaceTexture` 一组名字，旧写入面整体下线，旧数据只在读取边界迁移。

适用范围轴从 `target` 的「有/无」改为显式字段 `scope: 'general' | 'local'`：`general` 表示图样统一标注，无拓扑目标，程序可直接落地；`local` 表示标注在具体面上，必须给 `FaceTopoRef`，只能由能判面的脚本/AI/人给出，程序不得伪造面。这样同时解决「名字不按规范」和「全局粗糙度被迫编造 `>Z` 面」两个问题。

---

## 2. 规范依据

| 规范 | 正式名称 | 在本方案中的作用 | 来源 |
|---|---|---|---|
| GB/T 131-2006（现行） | 产品几何技术规范(GPS) 技术产品文件中表面结构的表示法 / Geometrical Product Specifications (GPS) — Indication of surface texture in technical Product documentation | 中文规范名取「表面结构 / surface texture」，不取「表面光洁度 / surface finish」 | https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=E83E2264601B94071763C2D0537B927A |
| ISO 21920-1:2021 | Geometrical product specifications (GPS) — Surface texture: Profile — Part 1: Indication of surface texture | 现行国际标注规则，替代 ISO 1302:2002；类别名是 surface texture | https://iso.org/standard/72196.html |
| ISO 21920-2:2021 | Geometrical product specifications (GPS) — Surface texture: Profile — Part 2: Terms, definitions and surface texture parameters | 参数名与定义的权威来源；Ra/Rz/Rt/Rq 等是 surface texture parameter | https://iso.org/standard/72226.html |
| ASME Y14.36-2018 | Surface Texture Symbols | 美标符号名同样是 surface texture，不是 surface finish | https://asme.org/codes-standards/y14-standards |
| ASME B46.1-2019 | Surface Texture (Surface Roughness, Waviness, and Lay) | roughness / waviness / lay 是 surface texture 的组成成分；lay 是规范词 | https://asme.org/getmedia/e9205d79-74b8-4713-9c7c-bdaf10bf4b2f/B46-1_2019_ToC.pdf |
| ASME Y14.100 | Engineering Drawing Practices | general notes / local notes 的适用范围术语；沿用 `general` / `local` 两分 | https://asme.org/codes-standards/y14-standards |
| ASME Y14.5 | Dimensioning and Tolerancing | `gdt` 作为 GD&T 规范缩写、datum / dimension 等名称的依据 | https://asme.org/codes-standards/y14-standards |

规范名映射：

| 规范概念 | 中文 | 旧 API 名 | 新 API 名 |
|---|---|---|---|
| surface texture | 表面结构 | `surfaceFinish` / `PmiSurfaceFinish` / `kind: 'surfaceFinish'` | `surfaceTexture` / `PmiSurfaceTexture` / `kind: 'surfaceTexture'` |
| roughness profile | 粗糙度轮廓 | 隐含在 `parameter: 'Ra'` 里 | `profile: 'R'` + `parameter: 'Ra'` |
| waviness profile | 波纹度轮廓 | 无 | `profile: 'W'` |
| primary profile | 原始轮廓 | 无 | `profile: 'P'` |
| surface texture parameter | 表面结构参数 | `parameter` / `PmiSurfaceParameter` | `parameter` / `PmiSurfaceTextureParameter` |
| lay | 表面纹理方向 | `textureDirection` / `PmiTextureDirection` | `lay` / `PmiSurfaceTextureLay` |
| production method | 加工方法 | `method` | `productionMethod` |
| general / local indication | 统一标注 / 局部标注 | 用 `target` 有无隐式表达 | `scope: 'general' | 'local'` |

不使用 `roughness` 作为 PMI kind：roughness 是 surface texture 的一个 profile 成分，同一个符号还能规定 waviness、primary profile、motif、material ratio curve 等要求（ISO 1302:2002 摘要已明确这组 R/W/P 与 motif/material-ratio 分类）。把类别叫 `roughness` 会把未来的 W/P 要求塞进错的类目。

不使用 `surfaceFinish`：规范里没有这个类别；`roughness` 在渲染/材质领域还有另一个含义（PBR `roughness` 是 0–1 的材质参数，见 `api/appearance.ts`），继续用 finish/finish-like 名字会制造语义混淆。

---

## 3. 当前 API 清单（源码审计）

| 层 | 当前 API | 位置 | 处置 |
|---|---|---|---|
| 数据模型 | `PmiDimension` / `PmiGdt` / `PmiDatum` / `PmiSurfaceFinish` / `PmiLocalNote` / `PmiGeneralNote` / `PmiThreadHole` | `packages/core/src/api/pmi/types.ts:37,97,167,199,224,268,345` | 除 surface finish 外保留；`PmiSurfaceFinish` → `PmiSurfaceTexture` |
| 参数枚举 | `PmiDimensionType` / `PmiGdtType` / `PmiMaterialCondition` / `PmiDatumType` / `PmiSurfaceParameter` / `PmiTextureDirection` | `types.ts:19,65,82,150,182,185` | 规范术语或规范缩写，保留；后两者改名并收窄 |
| 工厂函数 | `dimension` / `gdt` / `datum` / `surfaceFinish` / `localNote` / `generalNote` / `threadHole` | `types.ts:414,423,432,441,456,473,486` | `surfaceFinish` → `surfaceTexture`，其余保留 |
| Shape 方法 | `addDimension` / `addGdt` / `addDatum` / `addSurfaceFinish` / `addLocalNote` / `addGeneralNote` / `addThreadHole` / `getPmi` / `clearPmi` | `api/pmi/methods.ts:63,70,77,84,91,102,122,128,134` | `addSurfaceFinish` → `addSurfaceTexture`，其余保留 |
| 查询函数 | `pmiItems` / `pmiOn` / `pmiDatums` / `pmiThreads` / `pmiGeneralNotes` | `api/pmi/query.ts:119,147,167,193,214` | 保留；新增 `pmiSurfaceTextures(shape)` 便捷查询 |
| 文本格式化 | `formatThreadHole` / `formatThreadSpec` / `formatGeneralNote` / `generalNoteLines` | `api/pmi/text.ts`、`api/pmi/general-note.ts` | 保留 |
| 注册表 | `pmiOf` / `addPmiItem` / `collectPmiOf` / `ownPmiOf` / `clearPmiOfPart` / `registerPmiParents` / `resetPmiRegistry` | `api/pmi/registry.ts` | 保留，不涉及命名 |
| 旧数据归一 | `normalizePmiKind` / `migratePmiItem` / `migratePmiSet` | `api/pmi/kind-alias.ts:60,75,100` | 扩展为 surface finish 旧数据与字段别名迁移 |
| 拓扑入口 | `faceBySelector` | `api/face-by-selector.ts:50,68` | 保留；`local` surface texture 的合法 target 入口 |
| 2D 渲染 | `drawSurfaceFinish` / `itemAnchors` / `drawItem` | `api/view/pmi-layer.ts:896,1102,1317` | 改名并支持 `scope: 'general'` 进全局 PMI 块 |
| STEP 导出 | `writePmiToXCAF` / `stepApVersionForPmi` | `brep/export/step-pmi.ts:243,301` | switch 分支改名；继续显式 skip，不谎称已写 AP242 SURFACE_TEXTURE |
| 库导出面 | `@faicad/faijs/api/pmi`、`@faicad/faijs/api` | `api/pmi/index.ts:22,38,47`、`api/index.ts:130,134` | 同步新类型/工厂/查询导出 |
| 生成面 | `api-manifest.json`、`scripts/api-surface-snapshot.json`、`lang/symbol-table.generated.ts` | 生成器产物 | 用生成器刷新，不手改 |
| 手册 | `docs/ops-api-inventory.md` / `.zh.md` / `.i18n.yaml` | 生成器产物 | 用 `npm run gen:ops-api-inventory` 刷新 |

保留项不是「存量兼容妥协」：`dimension` / `datum` / `gdt` / `generalNote` / `localNote` / `threadHole` 本身就是规范用语或规范缩写；本方案只下线非规范的 surface finish 命名。

---

## 4. 新数据模型

`packages/core/src/api/pmi/types.ts` 中替换原「表面粗糙度」小节：

```ts
/** Surface texture profile per ISO 1302 / ISO 21920 / GB/T 131: R, W, P. */
export type PmiSurfaceProfile = 'R' | 'W' | 'P'

/** Surface texture parameters supported in the first release (R-profile). */
export type PmiSurfaceTextureParameter = 'Ra' | 'Rz' | 'Rt' | 'Rq'

/** Lay (predominant surface pattern direction), ASME B46.1 / ISO 1302. */
export type PmiSurfaceTextureLay =
  | 'parallel'
  | 'perpendicular'
  | 'cross'
  | 'multidirectional'
  | 'circular'
  | 'radial'
  | 'particulate'

/**
 * Surface texture requirement — the normative name for the symbol that used
 * to be called "surface finish". Roughness is profile 'R', not a separate kind.
 */
export interface PmiSurfaceTexture {
  readonly kind: 'surfaceTexture'
  /** General (whole-part / drawing-level) or local (attached to a face). */
  readonly scope: 'general' | 'local'
  /** R = roughness profile, W = waviness profile, P = primary profile. */
  readonly profile: PmiSurfaceProfile
  /** Parameter symbol; its unit is micrometres by standard convention. */
  readonly parameter: PmiSurfaceTextureParameter
  /** Parameter value in micrometres. */
  readonly value: number
  /** Required iff scope === 'local'; forbidden when scope === 'general'. */
  readonly target?: FaceTopoRef
  /** Lay requirement, when the symbol specifies one. */
  readonly lay?: PmiSurfaceTextureLay
  /** Production method requirement, when the symbol specifies one. */
  readonly productionMethod?: string
}
```

不变式由工厂和 Shape 方法共同执行，不在渲染层补救：

1. `scope === 'local'` 必须有 `target`，且 `target.kind === 'face'`。
2. `scope === 'general'` 不得有 `target`；程序不生成 `faceBySelector` 兜底面。
3. `profile` 与 `parameter` 必须相容；本版只开放 R-profile 的 `Ra|Rz|Rt|Rq`。W/P/motif/material-ratio 参数需要扩充枚举时另开变更，不靠自由字符串绕过。
4. 数值以 µm 存储；单位不由字符串携带，避免 `6.3µm` / `6.3` 两套口径。

`PmiItem` 联合体和 `PmiItemKind` 随之改为包含 `PmiSurfaceTexture` / `'surfaceTexture'`。

---

## 5. 脚本面 API 与示例

### 5.1 改名表

| 旧（下线） | 新（唯一写入名） |
|---|---|
| `PmiSurfaceFinish` | `PmiSurfaceTexture` |
| `PmiSurfaceParameter` | `PmiSurfaceTextureParameter` |
| `PmiTextureDirection` | `PmiSurfaceTextureLay` |
| `surfaceFinish()` | `surfaceTexture()` |
| `addSurfaceFinish()` | `addSurfaceTexture()` |
| `kind: 'surfaceFinish'` | `kind: 'surfaceTexture'` |
| `textureDirection` | `lay` |
| `method` | `productionMethod` |
| `{"target": ..., "parameter": "Ra", "value": 1.6}` | `{"scope":"local", "profile":"R", "target":..., "parameter":"Ra", "value":1.6}` |

### 5.2 统一标注（general）

```js
// 图样右上角统一标注 Ra 6.3：没有具体面，不需要拓扑，也不需要 AI 找面。
part0.addSurfaceTexture({
  scope: 'general',
  profile: 'R',
  parameter: 'Ra',
  value: 6.3,
})
```

这是 case1 a01 这类标注的目标形态。程序从图纸识别结果直接生成这几行；`part.fai.js` 里不出现任何 `faceBySelector(part0, '>Z')` 伪目标。

### 5.3 局部标注（local）

```js
// 符号贴在轮廓线 / 尺寸界线 / 引出线上，指向具体面。
let face = cad.faceBySelector(part0, '>Z')
part0.addSurfaceTexture({
  scope: 'local',
  target: face,
  profile: 'R',
  parameter: 'Ra',
  value: 1.6,
  lay: 'circular',
})
```

局部目标的语义判读由 AI/人给出；程序只补 `parameter` / `value` / `profile` 等图上已可判的事实，不替 AI 选面，也不用序号式 `faceRef` 生成脚本。

### 5.4 查询

```js
const all = cad.pmiItems(part0, { kind: 'surfaceTexture' })
const textures = cad.pmiSurfaceTextures(part0)
```

`pmiItems` / `pmiOn` 的 `getTargets()` 对 `surfaceTexture` 返回 `scope === 'local' ? [item.target] : []`；`general` 条目不参与按拓扑查询。

---

## 6. 渲染、导出与迁移

### 6.1 2D PMI 图层

- `drawSurfaceFinish` 改名 `drawSurfaceTexture`，符号文字由 `profile` + `parameter` + `value` 组成，lay / production method 按符号位置追加。
- `itemAnchors()`：`scope === 'general'` 返回 `'global'`，与 `generalNote` 同样进图纸级 PMI 块，但渲染为表面结构符号，不降级成文字说明；`scope === 'local'` 返回 `anchorOf(target)`。
- `drawItem()`：`general` 条目只画一次；`local` 条目按现有「每条标注只出现一次」规则挑视图，目标解析失败计入 `pmi.skipped`，不静默改挂到别的面。
- 全局表面结构块不输出伪造的目标锚点，也不参与视图打分。

### 6.2 STEP / 3MF

- `writePmiToXCAF()` 的 `case 'surfaceFinish'` 改为 `case 'surfaceTexture'`。AP242 有 surface texture 语义，但当前 occt-wasm 未暴露相应写入绑定；分支继续显式 skip，并写明数据保留在 `PmiSet`。不得把 skip 写成「已导出 PMI」。
- `stepApVersionForPmi()` 的语义 PMI 判据仍只看 dimension/gdt/datum，因为 surface texture 尚未写入 XCAF。
- 3MF metadata 直接序列化 `PmiSet`，新 kind 与字段自动随包流转。

### 6.3 旧数据读取迁移

`kind-alias.ts` 增加一条读路径，不增加写路径：

| 旧输入 | 归一结果 |
|---|---|
| `kind: 'surfaceFinish'` | `kind: 'surfaceTexture'` |
| `textureDirection` | `lay` |
| `method` | `productionMethod` |
| `parameter: 'Rmax'` | 记为旧参数；本版不写入新 API，读时保留为诊断字段或按调用方策略拒绝，不伪装成新闭集成员 |
| 有 `target` 且无 `scope` | `scope: 'local'` |
| 无 `target` 且无 `scope` | `scope: 'general'` |

迁移后必须过 §4 不变式；不合法的外部数据抛错或在调用方边界显式拒绝，不静默补面。

---

## 7. 对 drawing 流水线的影响

| 环节 | 现在 | 目标 |
|---|---|---|
| `ann-class` | `characteristic: "roughness"`（来自 GB/T 131 表面粗糙度） | 保留；这是识别侧类别名，不改成 surfaceFinish |
| `pmi_claims._DIRECT` | `roughness → surfaceFinish` | `roughness → surfaceTexture`；claim 带 `profile:'R'` |
| `note_pmi` 全局粗糙度 | 程序块写 `addSurfaceFinish` + 伪 `faceBySelector('>Z')` | 写 `addSurfaceTexture({scope:'general', profile:'R', ...})`，无 target |
| `note_pmi` 局部粗糙度 | 依赖 AI 手写脚本行 | `scope:'local'` + AI 给出的 `target`；程序核对 target 存在与数值一致 |
| `prompts/model.md` | 「surfaceFinish 程序追加，你不写」 | 改为「surfaceTexture 统一标注由程序追加；局部标注由你给面引用」 |
| 回归包 | case1 交稿含旧 API | 只改 `tests/regression/cases/<case>/<mode>/stub/` 并同步 `manifest.json`；`<包>/run/` 只是现场产物 |

判定全局/局部的事实来自图样：符号在右上角统一给出 = `general`；符号贴在轮廓线/尺寸界线/引出线上 = `local`。这条判定属于标注语义，不能靠 API 默认值猜；drawing 侧已有 `arrows` / `featureRef` 等字段时由程序读取，没有时退回 AI 判 `scope`。

---

## 8. 测试计划

「探针必须固化为测试」：以下每条都写进现有测试文件，不写一次性脚本；缺陷测试同时钉住当前错误值与应有正确值。

| 测试文件 | 钉住内容 |
|---|---|
| `packages/core/test/api/pmi/pmi-types.test.ts` | `surfaceTexture()` 产出 `kind:'surfaceTexture'`；`scope/target` 四种组合的通过/抛错；`Ra/Rz/Rt/Rq` 闭集；`lay` 闭集 |
| `packages/core/test/api/pmi/pmi-methods.test.ts` | Shape 挂载 `addSurfaceTexture`；写入面不再提供 `addSurfaceFinish` |
| `packages/core/test/api/pmi/pmi-query.test.ts` | `pmiItems(..., {kind:'surfaceTexture'})` 命中；`pmiOn` 对 general 不命中、对 local 命中 |
| `packages/core/test/api/pmi/pmi-kind-alias.test.ts`（新增） | 旧 `surfaceFinish` 数据迁移后的 kind/字段；非法旧数据不静默补面 |
| `packages/core/test/api/view/view-pmi-layer.test.ts` | general 表面结构进全局块且只画一次；local 挂目标面并只出现一次；无伪锚点 |
| `packages/core/test/brep/step-pmi-export.test.ts` | surfaceTexture 在 STEP 分支被 skip 且 `PmiSet` 保留；计数与 skip 原因明确 |
| `drawing: tests/test_pmi_rules.py` | `roughness → surfaceTexture` 映射；claim 带 `profile:'R'` |
| `drawing: tests/test_note_pmi.py` | 全局块写 `addSurfaceTexture` 且脚本中无 `faceBySelector` 伪目标；局部块 target 缺失时报错 |

新增 API 必须过 `scripts/check-api-test-coverage.ts` 的 L1/L2；生成面必须重跑 `npm run gen:surface` 与 `npm run gen:ops-api-inventory`，不手改生成文件。文档按 `docs/AGENTS.md` 做双语配对与非 plans 文档引用检查。

---

## 9. 实施清单

1. `types.ts`：替换表面粗糙度小节，新增 `PmiSurfaceProfile` / `PmiSurfaceTextureParameter` / `PmiSurfaceTextureLay` / `PmiSurfaceTexture`，更新 `PmiItem` / `PmiItemKind` 与工厂。
2. `methods.ts`：Shape 接口与挂载改为 `addSurfaceTexture`；工厂调用处同步。
3. `query.ts`：`getTargets()` 分支、新增 `pmiSurfaceTextures()`。
4. `kind-alias.ts`：旧 kind / 字段迁移与不变式校验。
5. `api/view/pmi-layer.ts`：渲染改名，`scope` 分支，全局块渲染表面结构符号。
6. `brep/export/step-pmi.ts`：switch 分支改名，skip 注释按当前事实写。
7. `api/pmi/index.ts` / `api/index.ts`：导出面同步。
8. 重跑生成器：`npm run gen:surface`、`npm run gen:ops-api-inventory`；检查 `api-manifest.json`、API surface snapshot、symbol table。
9. 测试按 §8 补齐并全绿后，再更新 drawing 侧映射、提示词与回归包 stub/manifest。
10. 本方案状态翻为「已落地」只在上述全部完成后进行。

---

## 10. 不在本方案范围

- 不改变 PMI 注册表、血缘聚合、仿射重映射机制；这些与命名无关。
- 不新增 AP242 SURFACE_TEXTURE 写入能力；那是 occt-wasm 绑定工程，另行立项。
- 不把 PBR 材质 `roughness`（`api/appearance.ts`）与表面结构参数混为一谈。
- 不重命名 dimension / gdt / datum / generalNote / localNote / threadHole；它们是规范名或规范缩写。
