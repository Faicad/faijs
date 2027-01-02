# faijs Language API Reference (AI / User Coding Manual)

English | [中文](ops-api-inventory.zh.md)

> 本手册由 `scripts/gen-ops-api-inventory.ts` 自动生成。**不要手改**——改 api JSDoc 后运行生成器（或 CI 的 `--check` 会拦截不一致）。
>
> **Not sure which op to use? Start with the [intent index op-index.md](op-index.md)** (what I want to do → which op, ~100 lines). This manual is sorted by op name: good for **looking up** a signature, bad for **finding** a capability.
>
> 逐 op 章节有两个来源：**手写 op** 取 `api/**/*.ts` 的 `@group` JSDoc 契约；**生成 op** 取 `api/surface/arg-spec.ts`（与其派生的 `script-face-manifest.ts` 同源），章节里以「自动派生」标出。生成器会断言章节符号集 == `lang/symbol-table.generated.ts` 键集，缺章即失败。
>
> - ✅ = 此接口正确、可放心使用
> - ⚠️ = 可用，但参数有已知缺陷
> - ❌ = 接口错误，**禁止使用**，等重做
> - 🚫 = **已废弃（deprecated）**，勿在新代码中使用
>
> 🚫 标记的 op 已**废弃（deprecated）**，新代码禁用，且**不参与任何对拍矩阵**：平台旧名（如 `surface` / `approximatePoints` 等）已有替代 op，按说明迁移；编辑器兼容项（`fai_*` / `copy` / `text` / `svgExtrude` / `dxfExtrude` 等）待 `../3d_editor` 迁移完成后从 faijs 删除。保留的编辑器 op 不标 🚫（如 `fai_drill_tapper` / `group` / `assembly` / `load`）。
>
> 相关文档：`docs/language-design.md`（语言与执行契约）、`docs/api-contract.md`（语句层内部契约）。

---

## 1. 三个 API 面

faijs 的 API 分三个面，消费者和形态各不同：

| 面 | 消费者 | 形态 | 位置 |
|---|---|---|---|
| ① TS 兼容面 | 第三方库（TS 代码，如 faijs-gears / sheetmetal） | brepjs 原样：位置参数 + `Result` 原生；同名同签名；`Sketcher` / `Blueprint` / `draw` DSL；`ok` / `err` / `isErr` / `pipe` 组合子 | `@faicad/faijs` 主导出（`packages/core/src/api/brepjs-compat/`） |
| ② cad 脚本面 | `.faijs`（UI / AI 生成代码） | `cad.*` 对象参数；语句边界 `Result` unwrap（err → 语句失败）；产物 = faijs `Shape`（mesh 载荷 + BREP 槽） | `cad` 命名空间（经门面 `createRuntime` 注入） |
| ③ 库边界面 | `registerLib` 注册的第三方库导出函数 | 库作者写纯 brepjs 代码；入口 `Shape` 原样直传，出口 `Solid` → 收养，`Result` 原样传递 | `runtime.registerLib(binding, ns, { autoLift: true })` |

**参数双形态（D11）**：① TS 面与 ② 脚本面是同一批函数，位置 / 对象两种形态都可用。明显可区分的参数用单名（如 `box`），人类看来不明显的用两个名字（如 `locations` / `at`）。

> 下方 § 3–§ 8 的逐 op 手册仅覆盖 ② 脚本面（`cad.*` 函数）。① TS 兼容面的符号清单见 `packages/core/src/api/brepjs-compat/index.ts`；③ 库边界面的使用方法见 `docs/library-dev-guide.md`。

---

## 2. 错误体系

faijs 对外 API 全面采用 `Result` / `BrepError` 体系（`ok` / `err` / `isOk` / `isErr` / `map` / `andThen` / `unwrap`）。在 ② 脚本面，语句边界自动 unwrap：`err` 转为带语句上下文的执行失败（`ExecutionResult.failedAt`），存量 `.faijs` 脚本零修改。在 ① TS 兼容面，`Result` 原生传递，库作者用 `isErr` / `map` / `andThen` 组合。

| 面 | Result 处置 | 消费者写法 |
|---|---|---|
| ① TS 兼容面 | 原样返回 `Result<T>` | `const r = fuse(a, b); if (isErr(r)) …` |
| ② cad 脚本面 | 语句边界 unwrap | `let p = cad.union(a, b)` — err → 语句失败 |
| ③ 库边界面 | 库内原样；边界 unwrap | 库内 `err` → 边界 unwrap → 脚本层语句失败 |

> 相关契约：`docs/api-contract.md` § 7（三个库契约面、库接纳）和 § 8（几何契约）定义了 op 与库函数的分派规则。

### 2.1 告警码（`diagnosticEntries` / `infoEntries`）

`executeScript` 同时给两路诊断：`diagnostics: string[]`（旧面，纯文本）与 `diagnosticEntries[]`（新面，**等长同序**、每条带 `code` / `severity` / 可选 `op` / `lineNo`）。要写「这次建模零告警」这类护栏，断言 entries 的 code，不要去 match 文本。

| code | severity | 含义 | 处理 |
|---|---|---|---|
| `E_DIM_BARE_NUMBER` | warn | 量纲槽位（长度/角度等）收到裸数字，按基本单位解释（角度=radian） | 写显式单位：`DEGREE(90)` / `MM` |
| `W_BOOLEAN_TOOLS_GROUPED` | warn | `boolean(args, tools, "common")` 收到多个 tools：它们**成组**（并集）参与，不是链式 | 链式相交请写 `cad.intersect(a, b, c)` |
| `W_BOOLEAN_AUTO_RECOVERED` | warn | 主布尔结果未通过体检/抛错，已用固定恢复阶梯某一级（explode-solids / unify-inputs / grouped-boolean / fuzzy-*）重算成功；丢失面演化/roleTable | 需要命名/面演化时改建模；查看 notice 的 details.method |
| `W_COINCIDENT_CUT_GUARD` | warn | 已废弃兼容分支：显式 `clearance > 0` 时按旧 bbox 外扩给贴面 tool 补薄壳（默认不再产生） | 移除 `clearance`（默认走正则化布尔 no-op）；需要余量请自行加长 tool |
| `W_USE_AFTER_CONSUME` | warn | 变量在布尔里被消费（tombstone）后又被引用 | 加 `.keep()`，或先复制一份再用 |
| `W_DETERMINISM` | info | 同一脚本两次执行结果不一致（遍历顺序 / 时间戳等） | 固定输入顺序；把不确定性挪出几何 |
| `W_UNCLASSIFIED` | info | 旧路径上报的提示没有 code（兜底归类） | 该条提示的源头需要补 code |

错误侧（`failedAt.code`）另有 `E_OP_FAILED` / `E_ARGS_FORM` / `E_ARGS_POSITIONAL` / `E_ANCHOR_CONFLICT` / `E_INVALID_ALIGN` / `E_ANGLE_OUT_OF_RANGE` / `E_PATTERN_INVALID_COUNT` / `E_PATTERN_INVALID_STEP` / `E_PATTERN_INVALID_AS` / `E_PATTERN_CONFLICT` / `E_SECTION_NOT_PLANAR` / `E_SECTION_FACE_FAILED` / `E_DIM_*` 等；结构化错误（`FaijsError`）还带 `hint` 与 `docsRef`，报错即文档。

---

## 2.5 基元落位约定（跨 op 设计决定）

**基元的位置参数是 `pnt`，指该图元的构造原点**：`box` / `wedge` 是最小角点，`cylinder` / `cone` 是底面圆心，`sphere` 是球心。与 FreeCAD `Part.makeBox/makeCylinder/makeSphere` 的 `pnt` 同义。

唯一公式（逐轴独立）：`bbox_min = pnt + nativeMinOffset`，`nativeMinOffset` 为 box `0`、cylinder/cone `(−r,−r,0)`、sphere `(−r,−r,−r)`。没有 `align` / `centered`，也没有默认对齐表。

### 裸调实测表（`pnt` 缺省 = `[0,0,0]`）

| 调用 | 结果包围盒 min → max |
|---|---|
| `box(10, 10, 10)` | `[0,0,0] → [10,10,10]`（角点在原点） |
| `box(10, 10, 10, { pnt: [1,2,3] })` | `[1,2,3] → [11,12,13]`（角点在 pnt） |
| `cylinder(1, 10)` | `[-1,-1,0] → [1,1,10]`（底面轴心在原点） |
| `cylinder(1, 10, { pnt: [1,2,3] })` | `[0,1,3] → [2,3,13]`（底面轴心在 pnt） |
| `sphere(1)` | `[-1,-1,-1] → [1,1,1]`（球心在原点） |

要居中或贴面，用 `alignTo` 一次算完三个轴（`{轴: [锚点, 目标]}`，锚点取 `min` / `center` / `max`，未出现的轴不动）：

```js
let plate = cad.box(MM(100), MM(80), MM(10))          // 角点在原点：0..100 / 0..80 / 0..10
let seated = cad.alignTo(plate, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })  // XY 居中、底面贴 z=0
let shaft = cad.cylinder(MM(5), MM(40))                // 底面轴心在原点，+Z 向上
let raised = cad.alignTo(shaft, { z: ['min', MM(10)] }) // 底面抬到 z=10mm
```

`align` / `centered` 已删除（传入抛 `E_ARGS_REMOVED`）；`AlignMode` / `AlignSpec` / `E_ANCHOR_CONFLICT` / `E_INVALID_ALIGN` 一并删除。

涉及 op：`box`、`cylinder`、`cone`、`makeBaseBox`。

---

## 2.5 外观方法（Shape 实例方法，非 op）✅

外观（颜色/材质/透明度）设置是 **Shape 实例方法**，不是 `cad.*` op。脚本写法：

```js
let box1 = cad.box(10, 10, 10)
box1.setColor('#e53935')                    // hex: #rgb / #rrggbb / #rrggbbaa；或数组 [r,g,b] / [r,g,b,a]（sRGB 0–1）
box1.setOpacity(0.5)                        // 透明度权威字段 0–1；#rrggbbaa / [r,g,b,a] 的 alpha 等价 opacity
box1.setMaterial({ metalness: 0.8, roughness: 0.2, transmission: 1, ior: 1.5 })
let a1 = box1.getAppearance()               // 读当前外观（可能 undefined）
```

- 方法集：`setAppearance(spec)` / `setColor(color)` / `setMaterial(spec)` / `setOpacity(opacity)` / `getAppearance()`。
- 语义：原地合并 `{...cur, ...spec}`（`undefined` 字段保留旧值），返回 `this`；**脚本面一次一条 `setX` 语句**（解析器只识别单层成员调用，链式 `a.setColor(...).setMaterial(...)` 脚本面不支持；TS 库面可链式）。
- 产物数据：`Shape.appearance`（`PbrAppearance`，JSON 可序列化）随 mesh/brep 双链路产物传递；几何 op 产物默认继承第一个携带外观的几何输入；编辑器渲染读 `shape.appearance`。
- 颜色值内部归一为 sRGB 0–1 数组；CSS 颜色名不支持（P1）。
- 注：旧 `return { shape, color, metalness, roughness }` 三字段通道已删除（死特性），`ScriptMetaIR.appearance` 不存在；return 对象未知 key 静默忽略。

---

## 3. 创建类操作（无上游输入）

### 3.1 `approximateCurve` ✅

点集**逼近**曲线：容差内贴合点集生成平滑 B 样条（不保证逐点通过）。

```js
const c = cad.approximateCurve([[0,0,0],[5,3,0],[10,0,0]], 1e-3)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `points` | `Vec3[]` | ✅ | — | 点集 [x,y,z][]（≥2 点） |
| `tolerance` | `number` |  | 1e-3）。type:number required:false | 逼近容差（mm， |

**同步**。Shape 1D 逼近曲线（kind:'curve'）。

> 平台 op：`kernel: 'occt'`（原生 approximatePoints）；需要严格过全部点时用 `cad.interpolateCurve`；需要极点+节点精确构造时用 `cad.nurbsCurve`。

### 3.2 `bandProfiles` ✅

沿主轴分段提取 band 精确截面轮廓（`section_profiles.py` 的 faijs / web 版本）。 内核在每个 band 中截面直接 `sectionByPlane`，交线经 `curveData` 变成精确 line / arc / other 段（角度为**度**），穿环与分岛复用 `section-face.ts`；面积用 Green 公式解析计算，并对每个 band 在 `checkLevels` 处调用内核 `getSurfaceArea` 做恒定截面自检（`band_checks`）。

```js
const bp = cad.bandProfiles(part, { axis: 'y', origin: [57.5, 160, 647.5] })
console.log(bp.bands, bp.islands['0'][0].area, bp.band_checks[0].constantCrossSection)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 目标实体（必须有 BREP 句柄） |
| `axis` | `string` | ✅ | — | 棱柱主轴 `'x' | 'y' | 'z'`（必填） |
| `origin` | `Vec3` |  | — | 局部原点偏移 `[x,y,z]`（local = world + origin）；缺省 [0,0,0] |
| `areaTol` | `number` |  | — | band 恒定截面相对面积容差；缺省 1e-4 |
| `checkLevels` | `number[]` |  | — | band 内检查位比例数组；缺省 [0.25, 0.5, 0.75] |

**同步**。BandProfileSet 纯数据（及字段说明）。

> 返回纯数据（非 Shape），所以是普通函数形态。输出与 Python `profiles.json` 字段同构：`{ v, unit, angleUnit, plane, axis, origin, radii, bands, islands, band_checks, warnings }`。`angleUnit` 恒为 `'deg'`：`arc.a1/a2` 是**度**（不再是 弧度，字段名沿用 profiles.json）；`plane.u/v` 显式给出（axis y 的 v=+Z，与 `cad.sections` 的 v=-Z 不同）。引擎无 `curveData` / `surfaceData` 时直接报 `E_BAND_PROFILES_NO_CURVE_DATA` / `E_BAND_PROFILES_NO_SURFACE_DATA`，不退回 折线拟合（无回退原则）。`bands` 由主轴法向平面（端帽/台阶面）的局部高度得出； `radii` 为轴向平行圆柱半径词表；`islands` 按面积降序，环起点归一到 `(u,v)` 字典序最小段起点、外环 CCW / 孔环 CW。`band_checks` 每 band 在 `checkLevels`（缺省 [0.25, 0.5, 0.75]）处用内核面积判断 `constantCrossSection`。

### 3.3 `beginSketch` ✅

开一个链式草图 builder —— 草图链是默认建模惯用法。 整链一条语句即可执行（`cad.beginSketch('XY').rect(60, 40).extrude(10)`），不发任何警告； 语句位链元数据零登记，需要逐步特征节点的宿主先 `expandChains(code)` 展开。 位置参数、字段别名、 游标画笔、`hole:true`、句柄引用、终端 `.extrude()` 的完整契约见 sketch-contract §6。

```js
let f = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true }).extrude(10)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `optionsOrPlane` | `string|SketchBuilderOptions|PlaneFrame` |  | — | 平面名 / 选项对象 / 显式框架（可省） |
| `extra` | `SketchBuilderOptions` |  | — | 追尾的选项对象（仅当首参是平面名时可用） |

**同步**。SketchBuilder 链式 builder（图元 → 约束 → `.build()` / 终端 `.extrude()`）。

> 草图链入口：返回 builder（非 Shape）；`.build()` 交 `cad.createSketch` 同一条 op 路径，终端 `.extrude()` 走 `cad.extrude` 同一条 op。

### 3.4 `box` ✅

创建长方体。

```js
const part0 = cad.box(MM(10), MM(20), MM(30))
const part1 = cad.box(MM(30), MM(20), MM(10), { pnt: [MM(15), MM(10), 0], segments: 64 })
const slotTool = cad.box({ from: [MM(0), MM(-0.1), MM(-10)], to: [MM(10), MM(0.76), MM(10)] })
标准签名：`box(width: number, depth: number, height: number, options?: { pnt?: [number, number, number]; segments?: number }): Shape` 或 `box({ from: [x0,y0,z0], to: [x1,y1,z1], segments?: number }): Shape`。
落位：`pnt` 是**最小角点**（非中心），与 FreeCAD `Part.makeBox` 一致；brep 与 mesh 两条链路的顶点坐标逐点相同。`{ from, to }` 直接写边界区间，无需心算 pnt + size。
裸数字按基本单位（mm）读：未声明 `cad.setUnits` 时给警告，声明后静默合法；建议长度写 `MM(10)` 单位调用。
要居中或把底面贴到某个高度，用 cad.alignTo（一条表达式，不必手算 pnt）：
cad.alignTo(cad.box(MM(10), MM(20), MM(30)), { x: ['center', 0], y: ['center', 0], z: ['min', 0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `width` | `number` | ✅ | — | X 方向边长（mm） |
| `depth` | `number` | ✅ | — | Y 方向边长（mm） |
| `height` | `number` | ✅ | — | Z 方向边长（mm） |
| `pnt` | `[x,y,z] 可选` |  | — | 尾参选项对象 `{ pnt?: [number, number, number]; segments?: number }` 中的位置（mm），缺省 [0,0,0]：**pnt 是最小角点（非中心）**，裸调包围盒为 0..width / 0..depth / 0..height。外层必须写 `{ pnt: [x, y, z] }`（不是 `pnt[...]`）。中心定位请用 `{ from, to }` 或 `alignTo` |
| `from` | `[x,y,z] 可选` |  | — | 边界区间最小值角点 `[x0, y0, z0]`（mm），与 `to` 配对使用 `box({ from, to, segments? })`；不可与 width/depth/height/pnt 同给；from 每个分量必须 <= to |
| `to` | `[x,y,z] 可选` |  | — | 边界区间最大值角点 `[x1, y1, z1]`（mm），与 `from` 配对使用；`from[i] > to[i]` 报 E_BOX_INVERTED_BOUNDS |
| `segments` | `number` |  | 64（= brepjs standard 等效） | 预览/显示网格的角向细分度（只影响交互显示三角化，不影响 STEP 导出或 BREP 精确几何；STL 导出网格密度由 --linear-deflection / --angular-deflection 或全局 tessellation 决定） |

**同步**。Shape 长方体几何，可作为后续 op 的输入。

### 3.5 `circleArc` ✅

构造圆弧：圆心 + 法向 + 半径 + 起止角（弧度，绕法向右手逆时针）。

```js
const a = cad.circleArc([0,0,0], [0,0,1], 5, 0, DEGREE(90))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `center` | `Vec3` | ✅ | — | 圆心 [x,y,z] |
| `normal` | `Vec3` | ✅ | — | 圆面法向 [x,y,z]（非零） |
| `radius` | `number` | ✅ | — | 半径（mm，>0） |
| `startAngle` | `number` | ✅ | — | 起始角（弧度，自法向基准 X 方向起量） |
| `endAngle` | `number` | ✅ | — | 终止角（弧度） |

**同步**。Shape 1D 圆弧（kind:'curve'）。

> 中立 op：角度基准由本 op 定死（世界 +X 在圆面内的投影为 0°，绕法向逆时针为正）， **参数起点恒为 startAngle 对应的点**，两个引擎给出同一条弧、同一方向。闭合边 （跨度 2π）的接缝位置随引擎、几何无差别。跨度超过 2π 报 `E_CIRCLEARC_SPAN`。 角度单位是**弧度**。

### 3.6 `cone` ✅

创建圆锥体。radiusTop 等于 radiusBottom 时即圆柱，0 为尖锥。 落位：`pnt` 是**底面轴心**（FreeCAD `Part.makeCone`），缺省原点 ⇒ 底面在 z=0、沿 +Z 延伸。

```js
const c0 = cad.cone(10, 4, 30)
const c1 = cad.cone(10, 0, 30, { pnt: [0, 0, 20], segments: 64 })
标准签名：`cone(radiusBottom: number, radiusTop: number, height: number, options?: { pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }): Shape`。
落位：`pnt` 是底面轴心，`dir` 是轴向（缺省 +Z）。
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `radiusBottom` | `number` | ✅ | — | 底半径（mm） |
| `radiusTop` | `number` | ✅ | — | 顶半径（mm），0 为尖锥，非负，等于 radiusBottom 得圆柱 |
| `height` | `number` | ✅ | — | 高度（mm），沿 +Z 轴 |
| `pnt` | `[x,y,z] 可选` |  | — | 尾参选项对象中的底面圆心位置（mm），缺省 [0,0,0]：裸调包围盒为 ±radiusBottom, ±radiusBottom, 0..height。外层写 `{ pnt: [x, y, z] }` |
| `dir` | `[x,y,z] 可选` |  | — | 轴向（缺省 [0,0,1]），从底面圆心出发 |
| `segments` | `number` |  | 64（= brepjs standard 等效） | 预览/显示网格的角向细分度（只影响交互显示三角化，不影响 STEP 导出或 BREP 精确几何；STL 导出网格密度由全局 tessellation 决定） |

**同步**。Shape 圆锥体几何，可作为后续 op 的输入。

### 3.7 `convexHull` ✅

点集构造 → Result(Solid)，单产物，brep-op

```js
convexHull(points: Vec3[]): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `points` | `Vec3[]` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/hullFns.ts#convexHullBrep`。

### 3.8 `createSketch` ✅

Sketch (semantic shapes / geometry + constraints) → solve → face / outer wire. 两条入口（二选一）： - `shapes`：语义图元（矩形/圆/……/画笔图元/close）→ 库面 `expandShapes` 展开成 canonical 几何 + 形状自带约束，再与调用方给的 `constraints` 合并求解； - `geoms`：直接给展开后的 canonical 几何（存量语句形态）。 BREP-only (the `cad` face has only the BREP chain); mesh modelling lives in the separate `cad_mesh` namespace. Sketch APIs are never part of the mesh face — industry precedent (CadQuery, FreeCAD) solves sketches onto exact BREP edges. 推荐写法：草图链整链一条语句——`cad.beginSketch('XY').rect(60, 40) .circle(5, { hole: true }).extrude(10)` 是默认建模惯用法（执行原样放行、不发任何警告； 语句位链元数据零登记，需要逐步特征节点的宿主先 `expandChains` 展开）。位置参数、字段别名、 游标画笔、`hole:true`、句柄引用、终端 `.extrude()` 都在这条路上。下面的例子先给整链 金样例与逐图元种类示例（模型该照着写的样子），最后是对象式 `cad.createSketch` 的参数参考。

```js
// 金样例①：板件带孔，一次出实体（整链一条语句）
const plate = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true }).extrude(10)
```

```js
// 金样例②：长圆槽按位置表阵列（sites 是绝对坐标）
const plate2 = cad.beginSketch('XY').rect(80, 40).slot(12, 6, { sites: [[-20, 0], [20, 0]], hole: true }).build()
```

```js
// 金样例③：草图当扫掠脊柱（as:'wire' 出外环，不能再 extrude）
const path = cad.beginSketch('XZ', { as: 'wire' }).moveTo(0, 0).lineTo(80, 0).build()
const tube = cad.sweep(section, path)
```

```js
// rect — 位置参数 w, d（= { w: 60, d: 40 }；别名 width/height 也认）
cad.beginSketch('XY').rect(60, 40).build()
```

```js
// roundedRect — w, d, r
cad.beginSketch('XY').roundedRect(60, 40, 4).build()          // 四角 R4
```

```js
// circle — r，at 是圆心
cad.beginSketch('XY').circle(5).build()                       // 圆心 (0,0)
cad.beginSketch('XY').circle(5, { at: [20, 0] }).build()      // 圆心 (20,0)
cad.beginSketch('XY').circle(3, { hole: true }).build()       // 孔（= mode: 's'）
```

```js
// ellipse — rx, ry
cad.beginSketch('XY').ellipse(12, 6).build()
```

```js
// polygon — 边数 n, 外接圆半径 r（n=6 时顶点朝 +x）
cad.beginSketch('XY').polygon(6, 10).build()
```

```js
// slot — 直边长度 w, 槽宽 d（两端半圆）
cad.beginSketch('XY').slot(20, 5).build()
```

```js
// trapezoid — 下底 w, 高 h, 左下底角 a1（度）
cad.beginSketch('XY').trapezoid(60, 30, 15).build()
```

```js
// line — 两点
cad.beginSketch('XY').line([0, 0], [60, 0]).build()
```

```js
// polyline — 折线顶点表（相邻段自动接上）
cad.beginSketch('XY').polyline([[0, 0], [60, 0], [60, 40]]).build()
```

```js
// arc — 圆心 cx, cy, 半径 r, 起始角 a0, 终止角 a1（度，逆时针）
cad.beginSketch('XY').arc(0, 0, 10, 0, 90).build()            // 四分之一圆
```

```js
// bspline — 控制点表（缺省 3 次）
cad.beginSketch('XY').bspline([[0, 0], [20, 10], [40, -10], [60, 0]]).build()
```

```js
// point — 单个点（参与约束、不进轮廓）
cad.beginSketch('XY').point(10, 10).build()
```

```js
// close — 收口紧邻的画笔链（缺省回到链首；也可 close('g0')）
cad.beginSketch('XY').moveTo(0, 0).lineTo(60, 0).lineTo(60, 40).close().build()
```

```js
const plate = cad.createSketch({
plane: 'XY',
shapes: [
{ kind: 'rect', w: 100, d: 60, tag: 'g0' },
{ kind: 'circle', r: 10, cx: 30, cy: 20, tag: 'hole', mode: 's' },
],
constraints: [{ kind: 'length', of: { tag: 'g0.0' }, value: 100 }],
})
```

```js
const f = cad.createSketch({
geoms: [{ tag:'bottom', kind:'line', x1:0, y1:0, x2:80, y2:3 }],
constraints: [{ kind:'horizontal', of: { tag:'bottom' } }, { kind:'length', of: { tag:'bottom' }, value: 80 }],
})
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `SketchShape[]` |  | — | 语义图元清单（与 geoms 二选一） |
| `geoms` | `SketchGeom[]` |  | — | 展开后的草图几何（线段/圆/圆弧，与 shapes 二选一） |
| `constraints` | `SketchConstraint[]` |  | — | 草图约束（可空；追加在形状自带约束之后） |
| `as` | `'face'|'wire'` |  | ）构面；'wire' 只交外环 wire。type:'face'|'wire' required:false | 产物形态：'face'（ |
| `plane` | `string` |  | 'XY'；如 'XZ' / 'YZ'）。type:string required:false | 放置目标命名平面（ |

**异步**。Shape 平面几何（求解后构面）；`as:'wire'` 时返回外环 1D 曲线。

### 3.9 `cylinder` ✅

创建圆柱体。 落位：`pnt` 是**底面轴心**（FreeCAD `Part.makeCylinder`），缺省原点 ⇒ 底面在 z=0、沿 +Z 延伸。

```js
const c0 = cad.cylinder(5, 40)
const c1 = cad.cylinder(5, 40, { pnt: [0, 0, 20], segments: 64 })
const holeTool = cad.cylinder(MM(2), { from: [MM(5), MM(-32.4), 0], to: [MM(5), MM(-27.4), 0] })
标准签名：`cylinder(radius: number, height: number, options?: { pnt?: [number, number, number]; dir?: [number, number, number]; segments?: number }): Shape`（位置/轴向构造）或 `cylinder(radius: number, { from: [x0,y0,z0], to: [x1,y1,z1], segments?: number }): Shape`（轴线两端点构造，替代 cylinder → rotate → alignTo 三步链）。
落位：`pnt` 是底面轴心，`dir` 是轴向（缺省 +Z）。
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `radius` | `number` | ✅ | — | 底面半径（mm） |
| `height` | `number` | ✅ | — | 高度（mm），沿 +Z 轴 |
| `pnt` | `[x,y,z] 可选` |  | — | 尾参选项对象中的底面圆心位置（mm），缺省 [0,0,0]：裸调包围盒为 ±radius, ±radius, 0..height。外层写 `{ pnt: [x, y, z] }` |
| `dir` | `[x,y,z] 可选` |  | — | 轴向（缺省 [0,0,1]），从底面圆心出发 |
| `from` | `[x,y,z] 可选` |  | — | 轴线起点 `[x0, y0, z0]`（底面圆心，mm），与 `to` 配对使用 `cylinder(radius, { from, to, segments? })`（自动求出 dir 与 height）；不可与 height/dir/pnt 同给 |
| `to` | `[x,y,z] 可选` |  | — | 轴线终点 `[x1, y1, z1]`（顶面圆心，mm），与 `from` 配对使用；两点重合报 E_CYLINDER_ZERO_AXIS |
| `segments` | `number` |  | 64（= brepjs standard 等效） | 预览/显示网格的角向细分度（只影响交互显示三角化，不影响 STEP 导出或 BREP 精确几何；STL 导出网格密度由 --linear-deflection / --angular-deflection 或全局 tessellation 决定） |

**同步**。Shape 圆柱体几何，可作为后续 op 的输入。

### 3.10 `draftPrism` ✅

拔模棱柱：把平面基底（face 或 wire）沿方向挤出，并施加拔模角（上下截面渐变）。

```js
const s = cad.draftPrism(squareFace, [0, 0, 10], DEGREE(5))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `base` | `Shape` | ✅ | — | 平面基底（face 或闭合 wire） |
| `direction` | `Vec3` | ✅ | — | 挤出方向 [dx,dy,dz]（非零；长度即挤出距离） |
| `angleRad` | `number` | ✅ | — | 拔模角（弧度） |

**同步**。Shape 拔模挤出体。

> 平台 op：仅 occt 引擎（原生 draftPrism，形参即 angleDeg——原生吃**度**，faijs 收弧度， 原生接口吃度，这里 toDegrees 传入）。角度为 0 时等价普通挤出。

### 3.11 `dxfExtrude` ⚠️ 🚫

从二维 DXF 轮廓挤出零件（拓扑操作）。

> 🚫 **已废弃（deprecated）**：已废弃（编辑器兼容创建器，待删除）：请优先改用 `cad.profile` + `cad.extrude`。`../3d_editor` 迁移完即可删除。

```js
const s = cad.dxfExtrude({ dxf: 'logo.dxf', depth: 5, targetLongSide: 20 })
```

```js
const s = cad.dxfExtrude({ dxf: 'logo.dxf', depth: 5, targetLongSide: 20, faceCenter: [0, 0, 15], faceNormal: [0, 0, 1] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `dxf` | `string` | ✅ | — | DXF 内容：资产 key（推荐）或整份 DXF 文本（兼容） |
| `depth` | `number` | ✅ | — | 挤出深度（mm）；允许负值，负值=沿 -Z 负向拉伸（凹陷口袋，与草图负向拉伸同逻辑） |
| `targetLongSide` | `number` |  | 20 | 长边目标尺寸（mm） |
| `faceCenter` | `[x,y,z]` |  | — | 面心（给了就贴在该面上：轮廓中心落此处、厚度朝面外） |
| `faceNormal` | `[x,y,z]` |  | — | 面外法向（与 faceCenter 配套；缺省 [0,0,1]） |

**异步**。Shape DXF 挤出几何，生成独立零件。

> DXF 是外部资产，应优先用资产引用（`cad.asset(key)` 经 CallRefIR）而非整份文件内联拷贝。内部使用新 `dxf` 文档模型（支持 AC1009/AC1015/AC1018/AC1021/AC1024/AC1027/AC1032 ASCII，高版本规范化为 R2000 读入）+ 纯 2D 轮廓层 + `cad.profile`/`cad.extrude` 同一构面与拉伸管线，不再维护独立解析器；自交轮廓抛 `E_PROFILE_SELF_INTERSECT`。尺寸语义由调用方给 `targetLongSide` 长边归一（DXF 图纸单位不可信，不读 $INSUNITS）。
>
> faceCenter 只有 BREP 实现：mesh 几何上传 faceCenter 会显式报错（不静默忽略）。不给 faceCenter 时保持历史行为（XY 居中、Z 底部对齐原点）。

### 3.12 `edge` ✅

两顶点构造边。顶点入参可以是 vertex Shape，也可以是 `[x,y,z]` 点。

```js
const e = cad.edge([0,0,0], [10,0,0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `v1` | `Shape|Vec3` | ✅ | — | 第一个顶点（vertex Shape 或 [x,y,z]） |
| `v2` | `Shape|Vec3` | ✅ | — | 第二个顶点（vertex Shape 或 [x,y,z]） |

**同步**。Shape 1D 直线边（kind:'curve'）。

> 中立 op：L1 `makeLineEdge`（顶点 Shape 经 `vertexPosition` 取值，不物化顶点 —— smlib 没有 `makeVertex`）。occt 上等价于旧的 `makeEdge(v,v)`，几何一致。

### 3.13 `edgeOn` ✅

Map one or more edges onto a host face surface: curve `(x, y)` is read as host `(u, v)` and interpolated natively in the host UV domain into a pcurve edge. Also accepts a UV point list `[[u, v], ...]` as direct input (interpolated on the host surface without reading a 3D edge). `adaptive: true` subdivides the parameter intervals using posterior `projectPointOnEdge` deviation.

```js
const e = await cad.edgeOn(hostFace, cad.edge([0,0,0],[0,10,0]))
```

```js
const p = await cad.edgeOn(hostFace, [[0.2,1],[0.8,1],[0.8,3]], { periodic: false })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `hostFace` | `Shape` | ✅ | — | 宿主面（承载曲面） |
| `edges` | `Shape|Shape[]|UvPoint[]` | ✅ | — | 输入边或边数组（或 UV 点列 `[[u,v],...]`） |
| `options` | `EdgeOnOptions` |  | — | 采样、容差、周期与自适应选项 |
| `tol` | `number` |  | 1e-6 | 3D 模型空间最大允许偏差（长度量纲 mm，非 UV）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED |
| `samples` | `number` |  | 20 | 每条边的采样区间数（adaptive 时初始根区间数） |
| `strictTolerance` | `boolean` |  | false | true 时超差直接抛 E_WIREON_TOLERANCE_EXCEEDED |
| `periodic` | `boolean` |  | false | 仅 UV 点列输入生效：true 按周期闭合插值（至少 3 点且首尾不重复） |
| `adaptive` | `boolean` |  | false | true 启用 UV pcurve 自适应二分细分（仅 Shape 输入） |
| `maxSamples` | `number` |  | Math.max(4096, samples*256) | 自适应叶子区间上限（adaptive:true 时至少 3） |

**异步**。Shape 生成的边（单边直接返回，多条边返回 Compound）。

> 平台 op：仅 occt 引擎（occt-wasm 原生 interpolateUVCurveOnSurface / projectPointOnEdge）。 宿主必须是唯一面；Shape 输入按 (x,y) 读作宿主 UV；UV 点列入参直接作宿主 UV。 地图塌缩/退化抛 E_EDGE_ON_DEGENERATE；超容差 strictTolerance=true 抛 E_WIREON_TOLERANCE_EXCEEDED， 否则发 W_WIREON_TOLERANCE_EXCEEDED 诊断。

### 3.14 `ellipseArc` ✅

构造椭圆弧：中心 + 法向 + 长短半轴 + 起止角（弧度）。

```js
const a = cad.ellipseArc([0,0,0], [0,0,1], 10, 5, 0, DEGREE(90))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `center` | `Vec3` | ✅ | — | 椭圆中心 [x,y,z] |
| `normal` | `Vec3` | ✅ | — | 椭圆面法向 [x,y,z]（非零） |
| `majorRadius` | `number` | ✅ | — | 长半轴（mm，>0） |
| `minorRadius` | `number` | ✅ | — | 短半轴（mm，>0 且 <= 长半轴） |
| `startAngle` | `number` | ✅ | — | 起始角（弧度） |
| `endAngle` | `number` | ✅ | — | 终止角（弧度） |

**同步**。Shape 1D 椭圆弧（kind:'curve'）。

> 中立 op（occt + smlib）。角度单位是**弧度**（L1 契约同口径）。语义如实： occt 走原生解析椭圆（`curveType` = `ellipse`，参数域 = [起角, 止角]，经内核轴基旋转对齐后 端点落在契约帧的起止角点）；smlib 走精确有理二次 NURBS（`curveType` = `bspline`、 参数域 = [0, nSeg]、nSeg = ceil(|跨度|/(π/2))）。负跨度 = 顺时针（CW）—— 走向按 `shapeOrientation` 读：occt 上是 REVERSED 边，smlib 上是真实反向参数化。跨度必须 0 < |end − start| <= 2π（弧度），否则 E_ELLIPSEARC_ZERO_SPAN / E_ELLIPSEARC_SPAN。

### 3.15 `ellipseEdge` ✅

构造整椭圆边：中心 + 法向 + 长半轴 + 短半轴。

```js
const e = cad.ellipseEdge([0,0,0], [0,0,1], 10, 5)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `center` | `Vec3` | ✅ | — | 椭圆中心 [x,y,z] |
| `normal` | `Vec3` | ✅ | — | 椭圆面法向 [x,y,z]（非零） |
| `majorRadius` | `number` | ✅ | — | 长半轴（mm，>0） |
| `minorRadius` | `number` | ✅ | — | 短半轴（mm，>0 且 <= 长半轴） |

**同步**。Shape 1D 椭圆边（kind:'curve'）。

> 中立 op（occt + smlib）。语义如实、不抹平：occt 走原生解析椭圆 ⇒ `curveType` 报 `ellipse`（解析面、弧长积分精确）；smlib 走**精确有理二次 NURBS** ⇒ `curveType` 报 `bspline`、侧面是 NURBS 面，点几何与解析椭圆同值（残差 ~1e-16）、长度积分相对 ~1e-6。 跨引擎对拍**比采样几何，不比类型标签**。要求 majorRadius >= minorRadius。

### 3.16 `ellipsoid` ✅

纯数值整件构造（rx/ry/rz → ValidSolid），brep-op

```js
ellipsoid(rx: number, ry: number, rz: number, options?: EllipsoidOptions): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `rx` | `number` | ✅ | 数值 / 选项参数 |
| `ry` | `number` | ✅ | 数值 / 选项参数 |
| `rz` | `number` | ✅ | 数值 / 选项参数 |
| `options` | `EllipsoidOptions` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/primitiveFns.ts#ellipsoidBrep`。

### 3.17 `faceFromWire` ✅

平面 wire → face：由闭合平面 wire 构造面（可选孔 wire）。

```js
const rect = cad.wire([[0,0,0],[10,0,0],[10,6,0],[0,6,0]], { closed: true })
const face = cad.faceFromWire(rect)
const box = cad.extrude(face, 5)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `wire` | `Shape` | ✅ | — | 闭合平面 wire Shape（`cad.wire` / `cad.wireFromEdges` / `cad.outerWire` 等产物） |
| `holes` | `Shape[]` |  | — | 可选孔 wire 列表（落在面内，经 addHolesInFace） |

**同步**。Shape 平面 face（可显示、可被 extrude/revolve/thicken 消费）。

> 中立 op：L1 makeFace 两引擎 dialect（smlib 侧 makeFaceFromWire）。 平面限定——非平面 wire 抛 E_FACE_FROM_WIRE_NOT_PLANAR（走 cad.nonPlanarFace）。

### 3.18 `faceOn` ✅

Build faces on a host surface from planar face inputs by reinterpreting their boundary XY coordinates as host UV coordinates. 与 `cad.faceOnSurface` / `cad.nonPlanarFace` 的区别：本 op 的输入是**平面 Face**（其边界 XY 被当作宿主 UV 映射到曲面），天然支持内孔（平面 face 的多个 wire）；若手上是真实落在 曲面上的 3D 空间环，用 `cad.faceOnSurface(hostFace, wire, { holes })`；`cad.nonPlanarFace` 只由空间 wire 求自由填充面、不指定宿主曲面。也接受由 Face 组成的 compound（逐面展开）。 反例：把空间圆环直接传给 `cad.faceOn(host, circle3d)` 期待贴到球面 —— `faceOn` 只收 Face 且把 X/Y 当 UV；空间环请用 `cad.faceOnSurface(hostFace, wire)`。 方向：内部按面带符号的面积质心处法向对齐宿主（失败发 `W_FACEON_ORIENT_UNVERIFIED` 诊断，不静默）。

```js
const f = await cad.faceOn(curvedHost, planarFace)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `hostFace` | `Shape` | ✅ | — | 宿主面（承载曲面） |
| `faces` | `Shape|Shape[]` | ✅ | — | 输入面或面数组（其边界 XY 作为宿主 UV） |
| `options` | `EdgeOnOptions` |  | — | 采样、容差、周期与自适应选项 |
| `tol` | `number` |  | 1e-6 | 3D 模型空间最大允许偏差（长度量纲 mm）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED |
| `samples` | `number` |  | 20 | 每条边的采样区间数（adaptive 时初始根区间数） |
| `strictTolerance` | `boolean` |  | false | true 时超差直接抛错 |
| `periodic` | `boolean` |  | false | 仅 edgeOn UV 点列生效，本 op 忽略 |
| `adaptive` | `boolean` |  | false | true 启用 UV pcurve 自适应二分细分 |
| `maxSamples` | `number` |  | Math.max(4096, samples*256) | 自适应叶子区间上限（adaptive:true 时至少 3） |

**异步**。Shape 生成的面（单面直接返回，多面返回 Compound）。

> 平台 op：仅 occt 引擎。宿主必须是唯一面；输入必须是 Face 或仅含 Face 的 compound。

### 3.19 `faceOnSurface` ✅

在已有曲面上建面：以宿主面（承载曲面）为底，用曲面上的闭合 3D wire 圈出新面； 可选 `holes` 多内环、显式 `orientation`、贴合容差 `tol` 与 p-curve 模式 `pcurveMode`。 与 `cad.faceOn` 的区别：`faceOn` 的输入是**平面 Face**，其 XY 坐标被解释为宿主面 UV； 本 op 的输入是**真实落在宿主曲面上的 3D wire**（例如球面/柱面上的空间环）。 与 `cad.nonPlanarFace` 的区别：`nonPlanarFace` 只由空间 wire 求一张自由填充面， 不指定宿主曲面；需要“贴在指定曲面上”的面请用本 op 或 `cad.faceOn`。 反例：想在一张平面上开孔，不需要先做 3D 空间环再调本 op，用 `cad.faceOn` 或平面 profile 更直接； 想让空间曲线贴合曲面成为边界线，先用 `cad.wireOn` / `cad.edgeOn`。

```js
const f = cad.faceOnSurface(cylFace, boundaryWire)
```

```js
const holed = cad.faceOnSurface(sphereFace, outerWire, { holes: [innerWire], orientation: 'forward' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `hostFace` | `Shape` | ✅ | — | 宿主面（承载曲面）；也接受恰含一张面的实体/壳 |
| `wire` | `Shape` | ✅ | — | 曲面上的闭合边界外环 3D wire |
| `options` | `FaceOnSurfaceOptions` |  | — | 多环与方向选项 |
| `holes` | `Shape[]` |  | — | 内孔闭合 3D wire 列表（宿主曲面上的环） |
| `orientation` | `FaceOnSurfaceOrientation` |  | ）按面内点法向校验。type:FaceOnSurfaceOrientation required:false | 结果方向：'forward' 保持 / 'reversed' 翻转 / 'auto'（ |
| `tol` | `number` |  | 1e-6）。type:number required:false | 贴面修复容差（长度 mm， |
| `pcurveMode` | `FaceOnSurfacePcurveMode` |  | ，原边 + fixWireOnFace）或 'project'（按宿主 UV 重投影重建边）。type:FaceOnSurfacePcurveMode required:false | 'native'（ |
| `adaptivePcurve` | `boolean` |  | — | true 时对输入 3D wire 采用宿主 UV 重投影 + 自适应加密插值（不依赖输入原生 pcurve；与显式 pcurveMode:'native' 互斥） |

**同步**。Shape 新建的面。

> 平台 op：仅 occt 引擎（原生 makeFaceOnSurface + addHolesInFace + ShapeFix）。 成面失败/面积异常时抛 `E_FACEONSURFACE_BUILD_FAILED`（带 hostFaceArea / wireLength / 平均贴合距离 details 与 hint）；`orientation:'auto'` 校验失败不再静默，发 `W_FACEON_ORIENT_UNVERIFIED` 诊断；`'forward'`/`'reversed'` 不做自动翻转。

### 3.20 `fillSurface` ✅

通用 N 边自由曲面填充（OCCT `BRepOffsetAPI_MakeFilling`）：由边界边/闭合 wire 约束（可选相切/曲率支撑面）填充出一张自由曲面并返回 Face。 与 `cad.nonPlanarFace` 的区别：`nonPlanarFace` 只接受单条闭合 wire 做 C0 填充； 本 op 接受任意边界边集合、每边独立的支撑面与 G1/G2 连续性、以及内部点约束与求解参数。 CQ `cap` / `makeNSidedSurface` 的参数组织由 CQ 适配层转换到本 op。

```js
const f = cad.fillSurface([e1, e2, e3, e4], { degree: 3 })
```

```js
const f2 = cad.fillSurface([{ edge: e1, supportFace: faceA }, e2, e3, e4])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `boundary` | `FillSurfaceBoundaryInput` | ✅ | — | 边界约束：Edge/Wire Shape、数组，或 `{ edge, supportFace?, continuity? }` 列表 |
| `options` | `FillSurfaceOptions` |  | 值）。type:FillSurfaceOptions required:false | 求解参数（缺省走 OCCT |
| `degree` | `number` |  | 3）。type:number required:false | 能量最小曲面的阶数（ |
| `pointsOnCurve` | `number` |  | 15）。type:number required:false | 每条约束曲线上的采样点数（ |
| `iterations` | `number` |  | 2）。type:number required:false | 求解迭代次数（ |
| `tolerance2d` | `number` |  | 1e-5）。type:number required:false | 2D 容差（ |
| `tolerance3d` | `number` |  | 1e-4）。type:number required:false | 3D 容差（ |
| `toleranceAngular` | `number` |  | 1e-2）。type:number required:false | 切向约束角容差（弧度， |
| `toleranceCurvature` | `number` |  | 0.1）。type:number required:false | 曲率容差（ |
| `maxDegree` | `number` |  | 8）。type:number required:false | 逼近 B 样条最高阶数（ |
| `maxSegments` | `number` |  | 9）。type:number required:false | 逼近 B 样条最多段数（ |
| `anisotropy` | `boolean` |  | false）。type:boolean required:false | 是否让求解器偏向某一参数方向（ |
| `points` | `Vec3[]` |  | — | 曲面内部必须穿过的点（`[x, y, z]` 元组列表） |

**同步**。Shape 填充出的自由曲面（Face）。

> 平台 op：仅 occt 引擎（原生 fillSurface，L1 契约无对应成员）。边界不连通或 求解失败由内核如实抛错。 边界输入形态：Edge/Wire Shape、它们的数组，或 `{ edge, supportFace?, continuity? }` 描述项数组。continuity 缺省时有 supportFace 为 `'G1'`、无 supportFace 为 `'G0'`； `'G1'`/`'G2'` 必须给 supportFace（否则报 E_FILLSURFACE_SUPPORT_REQUIRED）； 有 supportFace 时只接受 `'G1'`/`'G2'`（内核不支持带支撑的 G0，报 E_FILLSURFACE_BAD_CONTINUITY）。

### 3.21 `fromMesh` ✅

网格 → BREP 实体（方案 §6.2 的唯一跨界入口之一）。 有损重建：曲面、面边界、拓扑与公差都会丢，`fromMesh(fromBrep(x))` 不等于 `x`。 失败时抛带诊断的 `E_FROM_MESH_*`（空网格 / 无引擎 / 重建失败 / 非实体），语句边界 自动落成 `ExecutionResult.failedAt`。

```js
const m = cad_mesh.load('bracket.stl', { unit: 'mm' })
const s = cad.fromMesh(m, { tol: 1e-4 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `mesh` | `` |  | — | `cad_mesh` 侧产物（`MeshShape`） |
| `options` | `` |  | — | `unit` / `tol` / `heal` |

**异步**。Promise<Shape> 持内核句柄的实体。

### 3.22 `halfSpace` ✅

构造无限半空间实体（无界布尔工具）。

```js
const half = cad.halfSpace({ origin: [0, 0, 5], normal: [0, 0, 1] })
const lower = part0.cut(half)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `origin` | `Vec3` | ✅ | — | 边界平面上一点 [x,y,z]（mm） |
| `normal` | `Vec3` | ✅ | — | 边界平面法向 [x,y,z]（非零；保留侧 = 法向所指侧） |

**同步**。Shape 无限半空间实体（brep 句柄有效、mesh 为空）。

> 平台 op：仅 occt 引擎（原生 halfSpace，L1 契约无对应成员）。非 occt 引擎 执行前报错；brep_mock 不拦截。产物是**无界实体**：面载荷为空（无有限面可 离散），单独渲染无意义，用法是喂给布尔 op 作工具 （`part0.cut(cad.halfSpace({ origin: [0,0,5], normal: [0,0,1] }))` 切出 z<=5 的一半）。

### 3.23 `helix` ✅

构造螺旋线（1D 曲线）。

```js
const h = cad.helix({ radius: 5, pitch: 2, turns: 3 })
const lh = cad.helix({ radius: 5, pitch: 2, turns: 3, handed: 'left' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `radius` | `number` | ✅ | — | 螺旋半径（mm，>0） |
| `pitch` | `number` | ✅ | — | 螺距（mm，≠0） |
| `turns` | `number` | ✅ | — | 圈数（>0） |
| `axis` | `Vec3` |  | +Z）。type:Vec3 required:false | 螺旋轴方向（ |
| `origin` | `Vec3` |  | 原点）。type:Vec3 required:false | 起点（ |
| `handed` | `HelixHanded` |  | ）或 'left'。type:HelixHanded required:false | 手性：'right'（ |

**同步**。Shape 1D 螺旋线（kind:'curve'）。

> 全平台中立 op：手性是 L1 `makeHelixWire` 的形参（`leftHanded`）——右手两引擎都可建（smlib 侧为采样拟合近似）；左手仅 occt 原生支持，smlib 适配器显式失败（不镜像兜底）。

### 3.24 `import_brep` ✅

平台 BREP 导入：从容器资产、文本或二进制字节装成持 OCCT 句柄的 Shape。 三种来源**三选一**（互斥）： - `{ asset }`：资产名（去扩展名，沿用 `FsAssetResolver` 的 `key = basename(file)` 规则）， 由宿主资产解析器按 key 解析（与 `cad.load` 同套解析器）； - `{ text }`：内联文本 BREP（`cad.exportBrep` 缺省产物或 STEP 文本）； - `{ data }`：内联二进制 BREP（`cad.exportBrep(shape, { binary: true })` 产物）。 `text` / `data` 不经过宿主资产解析器：可直接接 `cad.exportBrep` 的返回值做往返。

```js
const a = cad.import_brep({ asset: 'Array001.Shape' })
```

```js
const b = cad.import_brep({ text: cad.exportBrep(part0) })
```

```js
const c = cad.import_brep({ data: cad.exportBrep(part0, { binary: true }) })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `asset` | `string` |  | — | 容器资产名（去扩展名）。与 `text` / `data` 互斥 |
| `text` | `string` |  | — | 内联文本 BREP（`cad.exportBrep` 缺省产物）。与 `asset` / `data` 互斥 |
| `data` | `Uint8Array` |  | — | 内联二进制 BREP（`cad.exportBrep(shape, { binary: true })` 产物）。与 `asset` / `text` 互斥 |

**异步**。Promise<Shape> 持 OCCT 句柄的几何（非实体亦可）。

> 非实体一等（C6）：wire/face/shell 一律可导入，本 op 不设 `allowNonSolid` 一类开关。需要实体的 op（布尔、up-to 目标面）在**使用点**报错，而不是在导入点拒绝。
>
> 这是**平台**资产导入 op。编辑器 `cad.load` 是 `../3d_editor` 的「文件导入 Feature」（key/path/url 三键分流 + 画布语句位置语义），平台侧不要复用它（C7）。
>
> GOTCHA（2026-09-30）：必须经 defineOp 包装进入 cad 命名空间，不能是裸 async 函数。part 键 roleTable（outputTablesByPart）只在 define-op.ts 包装层的 brep 分支登记（shape.ts attachBrep 只落语句键表，因为 fromBrep 时刻 shape 还没被 executor 命名）。裸函数产物没有 part 键身份表 → 下游 place 输入身份断流 → 拓扑引用报 nameless shape（fcstd 语料 43 例，如 ISO4032_Hex_Nut_M10 的 chamfer(Pocket001__place)）。

### 3.25 `import_step` ✅

api import_step — 任意路径 STEP 文件导入 op 与 `import_brep`（容器资产）和 `cad.load`（编辑器 FileRef）的职责切分： - `cad.import_step` 是 faijs **平台**几何 op：单一本地路径（宿主 `resolveFile`）， OCCT STEPControl_Reader 读入，返回持 OCCT 句柄 + roleTable 的 Shape。 - `import_brep` 读的是容器 `assets/` 里的冻结 BREP 资产（key，去扩展名）； `cad.load` 是 `../3d_editor` 的「文件导入 Feature」（key/path/url 三键分流、 画布语句位置语义），平台侧不要复用它（C7）。 非实体（wire/face/shell）一等公民（C6，对齐 import_brep）：始终 allowNonSolid。 STEP 是 BREP 专属格式：mesh / 无内核模式抛 E_BREP_UNSUPPORTED。

```js
const a = cad.import_step({ path: 'D:/models/box.step' })
// 归一化坐标（平移到原点附近，消除大坐标偏移）
const b = cad.import_step({ path: 'D:/models/clamp.step', normalize: true })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `path` | `string` | ✅ | — | 本地绝对路径（宿主 resolveFile 解析） |
| `normalize` | `boolean` |  | — | `true` 时平移几何使包围盒最小角对齐原点（xmin/ymin/zmin → 0），消除大坐标偏移；原始 placement 记录在 `shape.meta.metadata['faijs:originalPlacement']` |
| `heal` | `'auto'|boolean|{maxTolerance?:number|'auto',sew?:boolean,unifySameDomain?:boolean,fixOrientation?:boolean}` |  | 不修。type:'auto'|boolean|{maxTolerance?:number|'auto',sew?:boolean,unifySameDomain?:boolean,fixOrientation?:boolean} required:false | 容差自愈：'auto' 检测到异常才修（不改坐标），true/对象强制修复 |
| `maxTolerance` | `number|'auto'` |  | 0.01；可写 'auto'。type:number|'auto' required:false | heal 的最大容差（mm）， |
| `diagnose` | `boolean` |  | — | true 时输出 W_STEP_TOLERANCE_OUTLIER（未修时）、W_STEP_OPEN_EDGES / W_STEP_NONMANIFOLD_EDGES 与 I_STEP_HEAL / W_STEP_HEAL_SKIPPED；拓扑摘要写入 shape.meta.metadata['faijs:stepHealth'] |
| `assembly` | `boolean` |  | — | `true` 时走 XCAF 装配读入，保留成员层级、名字、颜色与实例位姿（缺省 false 保持单 Shape 展平）。单零件文件返回单 Shape，多零件返回 CompoundShape |

**异步**。Promise<Shape> 持 OCCT 句柄的几何（非实体亦可；`assembly: true` 且多零件时为 CompoundShape）。

> 平台 STEP 导入 op。读文件经宿主资产解析器（`assets.resolveFile`），与 `cad.load` 同一通道；语义为「任意路径 STEP → OCCT 读入的 Shape」。
>
> 非实体一等（C6）：wire/face/shell 一律可导入。需要实体的 op（布尔、up-to 目标面）在**使用点**报错。
>
> 装配读入（`assembly: true`）与 `cad.load` 的 STEP 路径共用同一实现（XCAF 扫描 + 解析缓存 + 成员身份/颜色/roleTable）；handle 模式宿主（注入 `HostPorts.kernelHandles`）的 STEP/模型导入入口是 `cad.load`（宿主原生 `importModel` transport），`import_step({ assembly: true })` 用于非 handle 的 JS/wasm 内核宿主。
>
> GOTCHA（2026-09-30）：与 import_brep 同——必须经 defineOp 包装进入 cad 命名空间，不能是裸 async 函数。part 键 roleTable（outputTablesByPart）只在 define-op.ts 包装层的 brep 分支登记；裸 async 函数产物没有 part 键身份表，下游 place/拓扑引用报 nameless shape。

### 3.26 `interpolateCurve` ✅

过全部输入点的 B 样条插值曲线；可选周期闭合与两端切向约束。

```js
const c = cad.interpolateCurve([[0,0,0],[5,3,0],[10,0,0]])
const t = cad.interpolateCurve([[0,0,0],[5,3,0],[10,0,0]], { startTangent: [1,0,0], endTangent: [1,0,0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `points` | `Vec3[]` | ✅ | — | 点集 [x,y,z][]（≥2 点，曲线经过全部点） |
| `options` | `InterpolateCurveOptions` |  | — | 可选项 `{ periodic?, startTangent?, endTangent? }` |

**同步**。Shape 1D 插值曲线（kind:'curve'）。

> 平台 op：`kernel: 'occt'`；无切向走原生 `interpolatePoints(points, periodic)`， 两端切向都给出时走 `interpolatePointsWithTangents`（不支持与 periodic 同用）。 容差内逼近用 `cad.approximateCurve`，极点+节点精确构造用 `cad.nurbsCurve`。

### 3.27 `interpolateSurface` ✅

由行优先点阵生成 B 样条曲面（插值/经过点阵路线，不是极点+节点精确构造）。

```js
const s = cad.interpolateSurface({ points: [[-5,-5,0],[5,-5,0],[-5,5,0],[5,5,0]], rows: 2, cols: 2 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `options` | `InterpolateSurfaceOptions` | ✅ | — | 点阵参数 `{ points, rows, cols }` |

**同步**。Shape 曲面（面产物，可作 thicken/sweep 的输入）。

> 平台 op：`kernel: 'occt'`（原生 bsplineSurface）；非 occt 引擎执行前报 E_BREP_UNSUPPORTED。 需要极点、权重、节点、重数精确构造曲面时使用 `cad.nurbsSurface`。

### 3.28 `liftCurve2d` ✅

把 2D 点集抬升到指定平面上，构造平面 wire。

```js
const w = cad.liftCurve2d([[0,0],[10,0],[10,5]], [0,0,0], [0,0,1], [1,0,0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `points2d` | `Array` | ✅ | — | 2D 点集 [[x,y], …]（≥2 点） |
| `planeOrigin` | `Vec3` | ✅ | — | 平面原点 [x,y,z] |
| `planeZ` | `Vec3` | ✅ | — | 平面法向 [x,y,z]（非零） |
| `planeX` | `Vec3` | ✅ | — | 平面内 X 轴方向 [x,y,z]（非零） |

**同步**。Shape 平面上的 wire（登记为 kind:'curve'）。

> 平台 op：仅 occt 引擎（原生 liftCurve2dToPlane，L1 契约无对应成员）。 非 occt 引擎执行前报错；brep_mock 不拦截。 坐标收 `[x,y]` 数对（脚本面习惯），内部转成上游的 `{x,y}` 对象； planeZ/planeX 须非零且互不平行。

### 3.29 `load` ✅

加载几何资产。`file` 指定资产名（用户上传文件名，不含路径、含后缀），内容经宿主资产解析器按名解析，**引用而非拷贝**。

```js
const p = cad.load({ file: 'box.step' })
const p = cad.load({ file: 'model.step' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `file` | `string` |  | — | 资产文件名（用户上传名，不含路径、含后缀，如 'vise.3mf'）；内容按名从宿主资产库取 |
| `unit` | `string` |  | — | **不支持**：STEP/BREP 走 OCCT 链、单位由文件内部声明决定 （读取时折算）；SVG/DXF 保留图纸/路径坐标，不做单位换算。提供 unit 直接报错。网格源的单位折算属 `cad_mesh.load` |

**异步**。Shape 加载的几何，永远是 part 的第一条语句，后面可接特征链。单零件返回 Shape，多零件返回 CompoundShape。

> 语言正常化后 loadFile/loadUrl/loadByKey 别名已删除（A4），统一为 `load` 一个函数。
>
> STEP 在非 handle 的 OCCT 宿主上转发到与 `cad.import_step({ assembly: true })` 同一实现（XCAF 装配导入 + 共享解析缓存 + 成员身份/颜色/roleTable）；单零件返回单 Shape，多零件返回 CompoundShape。
>
> handle 模式宿主（注入 `HostPorts.kernelHandles`）走静态分支 `assets.resolveModelSource` → `kernelHandles.importModel`，不转发 `import_step`；其 `parts+assembly+unit` 结果与 XCAF 通道收敛到同一统一契约与同一建壳器，叶子 name/color 落 `child.meta.name` / `child.appearance.color`。
>
> 格式由 `file` 后缀白名单自判：step/stp/stpz/brep/svg/dxf。宿主不再传 `format`。
>
> 后缀白名单未命中 → 报错（不猜格式）。
>
> SVG/DXF 返回 XY 平面上的轮廓面（不自动拉伸、不缩放、不居中）：单岛为 face，多岛为 face 的 compound；继续 `cad.extrude(profile, { length })` 即进入与 `cad.profile` 相同的面化/拉伸/孔洞管线。handle 显示模式宿主暂未提供 SVG/DXF 宿主解析端口，静态报 `E_IMPORT_FORMAT_UNSUPPORTED`（不静默退回 JS 三角化）。
>
> 本 op 支持实体和非实体几何叶（wire/face/shell/edge/vertex 等）；OCCT 下 nativeFile 与字节 XCAF 两条路径均保留非实体叶，仅完全不含任何几何叶的文件报 `E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY`。
>
> **保留（不废弃）**：`../3d_editor` 的「文件导入 Feature」，按宿主资产库文件名解析（用户上传名，不含路径），多零件返回 compound 并注册 `ExecutionResult.importModels` 供宿主批量建 part，语句位置/命名属画布语义。平台几何导入用 `cad.import_step({ path })` / `cad.import_brep({ asset })`（不注册 `importModels`）。**变更其 API 形态必须同步更新 `../3d_editor`**。

### 3.30 `makeBaseBox` ✅

```js
(xLength: number, yLength: number, zLength: number) -> Shape3D
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `xLength` | `number` | ✅ | 数值 / 选项参数 |
| `yLength` | `number` | ✅ | 数值 / 选项参数 |
| `zLength` | `number` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `sketching`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/primitiveFns.ts#makeBaseBoxBrep`。

### 3.31 `makeSolid` ✅

把已闭合的壳升为实体（输入是壳，不做缝合——缝合链见 `sewAndSolidify`）。

```js
const s = cad.makeSolid(closedShell)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shell` | `Shape` | ✅ | — | 已闭合的壳 |

**同步**。Shape 实体。

> 平台 op：仅 occt 引擎（原生 makeSolid）。输入须为闭合 shell。

### 3.32 `nonPlanarFace` ✅

由非平面闭合 wire 构造面（L1 `makeFace` 只处理平面 wire；本 op 补非平面缺口）。 与 `cad.faceOnSurface` / `cad.faceOn` 的区别：本 op 只给一条空间闭合 wire 求一张 自由填充面，**不指定宿主曲面**；若要让面贴在指定曲面上（例如圆柱面、球面裁剪片）， 请用 `cad.faceOnSurface(hostFace, wire, { holes })` 或 `cad.faceOn(host, uvFace)`。 误用反例：`cad.nonPlanarFace(wire)` 期待得到宿主圆柱面上的一张裁剪面 —— 得到的只是 通用填充面，不保证曲率/贴合；应改用 `cad.faceOnSurface(cylFace, wire)`。

```js
const f = cad.nonPlanarFace(curvedBoundaryWire)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `wire` | `Shape` | ✅ | — | 闭合边界 wire（可非平面） |

**同步**。Shape 构造出的面。

> 平台 op：仅 occt 引擎（原生 makeNonPlanarFace）。wire 须闭合。

### 3.33 `nurbsCurve` ✅

由极点、权重、节点、重数、次数精确构造 NURBS/BSpline 曲线（整条 basis curve）。

```js
const c = cad.nurbsCurve({ degree: 1, poles: [[0,0,0],[10,0,0]], knots: [0,1], multiplicities: [2,2] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `options` | `NurbsCurveOptions` | ✅ | — | NURBS 曲线定义数据 |

**同步**。Shape 1D 曲线（kind:'curve'）。

> 平台 op：`kernel: 'occt'`（L1 makeBSplineEdge → occt 原生，完整保留 periodic/rational）。 输入与 `cad.edgeDetails().curve.bspline` 对齐，可直接读取参考边数据后重建。 产物只覆盖整条 basis curve；参考边为子区间时用 `cad.curveSplit` 裁剪。

### 3.34 `nurbsSurface` ✅

由极点、权重、节点、重数、次数精确构造 NURBS/BSpline 曲面。

```js
const s = cad.nurbsSurface({
degreeU: 1, degreeV: 1,
poles: [[[-5,-5,0],[5,-5,0]],[[-5,5,0],[5,5,0]]],
knotsU: [0,1], knotsV: [0,1],
multiplicitiesU: [2,2], multiplicitiesV: [2,2],
})
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `options` | `NurbsSurfaceOptions` | ✅ | — | NURBS 曲面定义数据 |

**同步**。Shape 曲面（面产物，完整参数域）。

> 平台 op：`kernel: 'occt'`（原生 nurbsSurface）；非 occt 引擎执行前报 E_BREP_UNSUPPORTED。 输入与 `cad.faceDetails().params.bspline` 同构，可直接读取参考面数据后重建。 只构造完整参数域曲面；非矩形边界/开孔请用 `cad.faceOnSurface` 裁剪。

### 3.35 `profile` ✅

从 2D 轮廓构造平面（creator，无输入）。仅 BREP 可用。 **产物与消费**：缺省产物是 `face`，`as:'wire'` 是 `wire`（多链为 `compound`）；两者都是 2D， **永不被消费**（R6）——同一个 `f` 可以喂给多次 `cad.extrude`。喂进体积型语句后按 R7 隐式隐藏（`hiddenSource: 'implicit'`），`--include-2d` 可与实体一并导出。

```js
const f = cad.profile({ contours: [{ segments: [{ kind:'line', x1:0,y1:0,x2:10,y2:0 }, ...] }] })
const w = cad.profile({ contours: [{ segments: [{ kind:'line', x1:0,y1:0,x2:10,y2:0 }, ...] }], as: 'wire' })
// XZ 平面构面（法向 -Y），随后 cad.extrude(f, 5) 缺省即沿 -Y；反向挤出用 cad.extrude(f, 5, { mode: 'backward' })
const fx = cad.profile({ contours: [loop], plane: 'XZ' })
// 需要面法向 +Y 时用成对反向平面 ZX（局部 (u,v)->(Z,X)），与 CadQuery Plane.named 一致
const fz = cad.profile({ contours: [loop], plane: 'ZX' })
// 角度槽位显式带单位：脚本面角度基准是弧度；按度写请用 DEGREE(x)。
const loop = { segments: [{ kind: 'line', x1: -10, y1: 0, x2: 10, y2: 0 }, { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: DEGREE(0), endAngle: DEGREE(180), ccw: true }] }
const f = cad.profile({ contours: [loop] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `contours` | `ProfileLoop[]|Blueprint|Blueprint[]` | ✅ | — | 有序 2D 轮廓环（外环 + 孔），或已绘制轮廓（单个 Blueprint 或其数组）。每段 kind 可为：line；centerAngleArc / centerSweepArc / centerStartEndArc / threePointArc / radiusArc / sagittaArc / tangentArc / tangentRadiusArc；spline（NURBS 控制数据，first/last 为基曲线参数轴裁剪，省略即全曲线）；ellipse / hyperbola / parabola。STEP 端点/中段取证重建优先 threePointArc 或 centerStartEndArc({ fit: 'endpoints' })；纯参数化设计（已知圆心半径角度）用 centerAngleArc；已知两端点+圆心+行进方向用 centerStartEndArc（direction 缺省严格校验，半圆歧义报 E_PROFILE_ARC_DEGENERATE 并给 threePointArc 替换模板）；已知两端点+半径+左右侧用 radiusArc；已知圆上三点用 threePointArc。段数组可用纯数据箭头 .map 或顶层纯数据函数生成（表达式体或受控块体、标识符或简单解构形参、仅白名单同步纯调用如 Math.cos / DEGREE；箭头内 cad.* 调用不允许，报 E_CONTROL_FLOW）。闭合后自交或重叠轮廓报 E_PROFILE_SELF_INTERSECT |
| `as` | `'face'|'wire'` |  | ）构面；'wire' 逐链交 wire（单链 1D 线框，多链 compound）。type:'face'|'wire' required:false | 产物形态：'face'（ |
| `close` | `boolean` |  | false，首尾不重合抛 E_PROFILE_OPEN；true 时补一条首尾直线边并报 I_PROFILE_AUTO_CLOSED（仅当缺口 <= closeMaxGap）。type:boolean required:false | 构面时自动闭合轮廓： |
| `closeMaxGap` | `number` |  | 0.001）；缺口更大会抛 E_PROFILE_OPEN 并提示补缺段或显式给大此值。type:number required:false | close:true 时可桥接的最大闭合缺口（mm， |
| `snapTolerance` | `number` |  | 0，上限 1e-6）。支持相邻 line 端点与两侧均为参数弧的接头（弧按 fit:'endpoints' 微调，残余间隙必须 <= 1e-7 mm）；吸附后残余仍超限时失败并提示 threePointArc / centerStartEndArc({ fit: 'endpoints' })。type:number required:false | 显式端点吸附位移预算（mm， |
| `plane` | `string|object` |  | — | 目标平面：平面名字符串（'XY'（缺省）/ 'YZ' / 'ZX' / 'XZ' / 'YX' / 'ZY' / 'front' / …，命名与方向表与 CadQuery Plane.named 一致）或 `{ origin, normal, xAxis }` 坐标系（与 `cad.sketchOnPlane` 同口径）。XZ 法向 -Y，ZX 法向 +Y |
| `diagnose` | `boolean` |  | false）。type:boolean required:false | true 时输出 I_PROFILE_PLANE_NORMAL 信息提示面法向与 extrude 缺省方向（ |

**同步**。Shape 平面几何（mesh 三角化 + BREP 句柄）；`as:'wire'` 时返回 1D 线框（运行期 kind 为 `wire` / `edge`，多链为 `compound`）。

### 3.36 `profileFromRings` ✅

把截面的有序环转成可喂 `cad.loft` / `cad.extrude` 的轮廓面。 每层产出一个 `Shape`（带孔时为一张带孔面），返回顺序与 `levels` 一致；空层被跳过 （不产出假轮廓）。

```js
const sec = cad_mesh.sections(mesh, { axis: 'z', levels: { from: 3.49, to: 4.0, step: 0.01 } })
const profs = cad.profileFromRings(sec, { resample: 20 })
const blade = cad.loft(profs, { ruled: true })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `set` | `` |  | — | `cad.sections` / `cad_mesh.sections` 的产物 |
| `opts` | `` |  | — | 层子集、重采样点数、起点对齐、逆时针归一 |

**同步**。每层一个轮廓面（`Shape[]`）。

> 逆向建模的主路径：`cad_mesh.sections` → 本 op → `cad.loft`。`resample` / `align` / `ccw` 是**放样契约**而非风格偏好——各层点数不同、起点漂移、顺逆向混杂都会让直纹 面扭成麻花。空层被跳过（不产出假轮廓），返回顺序与所选层一致。`exact: true` 时 直接用环的精确 `segments`（line → line；arc → centerSweepArc，度；带样条的 other → spline），不再采样 `pts`，与 `resample` 互斥；缺段报 `E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE`。

### 3.37 `punchHole` ✅

`cad.punchHole`: cut a face-placed 2D profile out of a solid.

```js
// loop = 一个闭合 2D 轮廓：{ segments: [{ kind: 'line', x1, y1, x2, y2 }, ...] }
const plate = cad.punchHole({ contours: [loop], on: cad.box(40, 40, 4), face: '>Z' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `contours` | `any[]` | ✅ | — | ordered 2D closed contours (the hole profile). |
| `on` | `Shape` | ✅ | — | the target solid to punch. |
| `face` | `EntityRef|Selection|string` | ✅ | — | host face: 面 EntityRef / 单元素 face Selection / 面选择器字符串（如 ">Z"，在 on 上解析且必须唯一） |
| `height` | `number|object` |  | — | blind depth along the face inward normal (null/absent = through). Mutually exclusive with `upTo`. |
| `upTo` | `any` |  | — | terminate at a target plane/face/extent instead of a fixed height: EntityRef | 'last' | 'first' | CadQuery selector string | {plane:{point,normal}}. BREP-only. |
| `baseFeature` | `Shape` |  | — | support body for `upTo` extent/selector; defaults to `on`. |
| `offset` | `number` |  | — | cut-plane offset along its normal (mm). |
| `draftAngle` | `number` |  | — | wall taper in radians (default 0 = straight; built as an occt loft frustum). |
| `scaleMode` | `string` |  | — | UV mapping: 'original' | 'bounds' | 'native'. |

**同步**。Shape with the profile punched out of `on`.

### 3.38 `screw` ✅

生成螺丝零件（螺纹 + 头型）。

```js
const s = cad.screw({ spec: 'M16', length: 40 })
const s = cad.screw({ spec: 'M16×1.5', length: 40, head: 'hex' })
const s = cad.screw({ spec: 'M16', thread: 'none', length: 40 })
```

```js
const s = cad.screw({ system: 'metric', specIdx: 6, thread: 'coarse', length: 20, head: 'hex' })
const s = cad.screw({ system: 'metric', specIdx: 6, thread: 'coarse', length: 20, head: 'hex', nRad: 64 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `system` | `'metric' | 'imperial'` | ✅ | — | 制式 |
| `specIdx` | `number` | ✅ | — | 规格索引（决定公称直径，如 5 → M5、6 → M6） |
| `spec` | `string` |  | — | 描述性螺纹规格串（推荐，如 'M16'、'M16×1.5'、'1/4"-20'、'M16-6g'）。给出时为规格唯一来源：缺省取粗牙；不可与 system/specIdx/pitchCustom 或 thread（'none' 除外）同给，违者 E_ARG；解析失败 E_THREAD_SPEC（错误信息附最近表项建议，绝不自动应用）。OCR 变体白名单同 `fai_drill` 的 `thread` 参数（NFKC 等价、形近字映射、数字逗号小数、公差等级唯一修复；白名单外显式拒绝） |
| `thread` | `'coarse' | 'fine' | 'custom' | 'none'` |  | 'coarse' | 螺纹类型 |
| `length` | `number` | ✅ | — | 螺杆长度（mm） |
| `head` | `'hex' | 'chc' | 'none'` |  | 'none' | 头型（hex 六角 / chc 沉头 / none 无头） |
| `pitchCustom` | `number` |  | — | 自定螺距（thread='custom' 时用） |
| `nRad` | `number` |  | 32 | 径向分段数（拓扑参数） |

**异步**。Shape 螺丝几何，生成独立零件。

> nRad 是拓扑参数不是渲染参数：mesh 路径直接决定分段数；BREP 路径用精确曲面，nRad 仅作 BREP→mesh 三角化角度提示（angular deflection ≈ 2π/nRad）。.faijs 默认 32 不输出，非默认才输出以保证可复现。
>
> pitchCustom 执行层已支持（makeScrew/threadBrep 均读取），codegen 曾不序列化（TODO）；当前已机械输出。

### 3.39 `segmentBSplineSurface` ✅

将一张精确 NURBS 面按其原始参数矩形 `[u0,u1] × [v0,v1]` 裁剪成同次数的精确子 NURBS 面。 纯数学 Böhm 节点插入（U/V 分别把边界参数插至重数 `degree+1` 后截取控制点/节点/权值）， 保持 `degreeU/degreeV` 与有理权重不变；结果参数域保持母曲面的原始 UV 数值（不重新归一化）， 即子面在 `(u,v)` 处的求值与原面一致。输入与 `cad.faceDetails().params.bspline` / `cad.nurbsSurface` 同构（`poles[i][j]`，i 沿 U，j 沿 V）；越界或 `last <= first` 抛 `E_SURFACE_SEGMENT_RANGE`（details 带 `axis,first,last,domainMin,domainMax`）。 周期面（`periodicU/V=true`）支持：先纯 TS 移植 OCCT `Unperiodize` 展开为非周期（非 clamped） B-spline 再分段，合法域即原周期面的 UV 参数域 `[knotsU[0],knotsU[last]]×[knotsV[0],knotsV[last]]`； 结构非法抛 `E_SURFACE_SEGMENT_BAD_DEGREE`/`E_SURFACE_SEGMENT_BAD_POLES`/`E_SURFACE_SEGMENT_BAD_KNOTS`/ `E_SURFACE_SEGMENT_BAD_WEIGHTS`。

```js
const big = { degreeU: 1, degreeV: 1, poles: [[[0,0,0],[0,10,0]],[[10,0,0],[10,10,0]]], knotsU: [0,1], knotsV: [0,1], multiplicitiesU: [2,2], multiplicitiesV: [2,2] }
const patch = cad.segmentBSplineSurface(big, 0.25, 0.75, 0, 1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `bspline` | `NurbsSurfaceOptions` | ✅ | — | NURBS 面定义数据（同 nurbsSurface 参数） |
| `u0` | `number` | ✅ | — | U 子区间起点（母曲面参数） |
| `u1` | `number` | ✅ | — | U 子区间终点（母曲面参数） |
| `v0` | `number` | ✅ | — | V 子区间起点（母曲面参数） |
| `v1` | `number` | ✅ | — | V 子区间终点（母曲面参数） |

**同步**。Shape 精确子 NURBS 面（完整参数矩形）。

> 平台 op：`kernel: 'occt'`（结果经 `nurbsSurface` 收养为面 Shape）。

### 3.40 `segmentCurve` ✅

把一个 NURBS 曲线/边按其参数区间 `[first, last]` 精确分段（几何不变、degree/weights 保持）。 内核使用 OCCT 原生 `curveSplit`（等价 `Geom_BSplineCurve::Segment`），输出为**非周期夹持** B 样条（输入为周期曲线时，子区间结果同样 `periodic:false` 且几何精确一致）。参数沿用 母曲线参数区间 `[first, last]`（不归一化）。越界/倒置（`last <= first` 或超出母曲线 参数域）抛 `E_CURVE_SEGMENT_RANGE`（details 带 `first,last,domainMin,domainMax`）， 不做静默截断。

```js
const base = cad.nurbsCurve({ degree: 2, poles: [[-5,0,0],[-5,5,0],[0,5,0],[5,5,0],[5,0,0]], knots: [0, Math.PI/2, Math.PI], multiplicities: [3,2,3], weights: [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1] })
const sub = cad.segmentCurve(base, Math.PI / 4, 3 * Math.PI / 4)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `curveOrParams` | `Shape|NurbsCurveOptions` | ✅ | — | 母曲线 Shape 或 NURBS 参数对象 |
| `first` | `number` | ✅ | — | 子区间起点参数（母曲线参数，有限数） |
| `last` | `number` | ✅ | — | 子区间终点参数（母曲线参数，有限数） |

**同步**。Shape 分段后的 1D 曲线（kind:'curve'，参数域 `[first,last]`）。

> 平台 op：`kernel: 'occt'`（原生 `curveSplit`）。`curveOrParams` 可以是 `cad.nurbsCurve`/边/曲线 Shape，也可以是 `nurbsCurve` 的参数对象 `{ degree, poles, knots, multiplicities, weights?, periodic? }`。

### 3.41 `sketchOnFace` ✅

`cad.sketchOnFace`: place 2D contours on a **planar** face of a solid and construct a Shape. Engine-neutral (no `kernel` restriction): works on the OCCT BREP engine and the smlib BREP engine. **产物与消费**：缺省产物是 `face`，`as:'wire'` 是 `wire`；`on` 实体是只读宿主，**不被消费** （面是 2D 产物，R6）。产物同样永不被消费，喂进体积型语句后按 R7 隐式隐藏 （`hiddenSource: 'implicit'`）。

```js
// loop = 一个闭合 2D 轮廓：{ segments: [{ kind: 'line', x1, y1, x2, y2 }, ...] }
const face = cad.sketchOnFace({ contours: [loop], on: cad.box(20, 20, 10), face: '>Z' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `contours` | `any[]` | ✅ | — | ordered 2D closed contours (same shape as `cad.profile`). |
| `on` | `Shape` | ✅ | — | the target solid on which the face lives. |
| `face` | `EntityRef|Selection|string` | ✅ | — | the host face: 面 EntityRef / 单元素 face Selection / 面选择器字符串（如 ">Z" 或 "top"，在 on 上解析且必须唯一） |
| `scaleMode` | `string` |  | — | UV mapping: 'original' (identity) | 'bounds'/'native' (affine-fit; OCCT planar only). |
| `as` | `string` |  | — | `'face'` (default) or `'wire'` (outer loop only). |

**同步**。Shape on the target face (face, or a wire curve when `as:'wire'`).

### 3.42 `sketchOnPlane` ✅

`cad.sketchOnPlane`: place 2D contours on a plane and construct a Shape. **产物与消费**：缺省产物是 `face`（多轮廓为 `compound`），`as:'wire'` 是 `wire`（多链为 `compound`）。产物是 2D，**永不被消费**（R6）——同一个截面可喂给多次 `cad.sweep` / `cad.extrude`；喂进体积型语句后按 R7 隐式隐藏。

```js
// loop = 一个闭合 2D 轮廓：{ segments: [{ kind: 'line', x1, y1, x2, y2 }, ...] }
const face = cad.sketchOnPlane({ contours: [loop], plane: 'XY' })
// 显式坐标系：截面落在任意空间点，法向沿扫掠脊柱起点切向（不必再记 XY/XZ/YZ 的
// cx/cy 映射，也不用手工 translate）。下面把截面放在 (0,0,90)、法向 +Y：
const sec = cad.sketchOnPlane({
contours: [ring],                     // ring = 圆环轮廓（外圆 + 内圆）
plane: { origin: [0, 0, 90], normal: [0, 1, 0] },
})
// 只给 normal 时平面内 xAxis 是自动推导的（normal=[0,1,0] ⇒ 局部 +X 落在世界 +Z），
// 圆形/对称截面无所谓；**非对称截面要固定朝向就必须显式给 xAxis**：
const asymmetric = cad.sketchOnPlane({
contours: [rect],
plane: { origin: [0, 0, 90], normal: [0, 1, 0], xAxis: [1, 0, 0] },
})
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `contours` | `any` | ✅ | — | ordered 2D contours (same shape as `cad.profile`: segment loops, or a drawn `Blueprint`). |
| `plane` | `any` | ✅ | — | 平面名（`'XY'` / `'XZ'`…，字符串形态）或 `{ origin, normal, xAxis }` 坐标系。. |
| `as` | `string` |  | — | `'face'` (default) or `'wire'` (one wire per input chain; compound when multiple). |

**同步**。Shape on the target plane (face / face compound, or wire / wire compound when `as:'wire'`).

### 3.43 `sketchOnSurface` ✅

`cad.sketchOnSurface`: place 2D contours on a face of a solid via UV-conform placement and construct a Shape. Curved/UV-conform variant of `cad.sketchOnFace` (which is now planar-only and engine-neutral). This op maps the contour into the face's `(u,v)` domain and snaps it to the surface, a step that needs the OCCT BREP platform, hence `kernel: 'occt'`. **产物与消费**：缺省产物是 `face`，`as:'wire'` 是 `wire`；`on` 实体是只读宿主，**不被消费**。 UV 贴合产物是 2D，永不被消费（R6），喂进体积型语句后按 R7 隐式隐藏。

```js
// loop = 一个闭合 2D 轮廓：{ segments: [{ kind: 'line', x1, y1, x2, y2 }, ...] }
const sk = cad.sketchOnSurface({ contours: [loop], on: cad.cylinder(20, 30), face: '>Z', scaleMode: 'original' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `contours` | `any[]` | ✅ | — | ordered 2D closed contours (same shape as `cad.profile`). |
| `on` | `Shape` | ✅ | — | the target solid on which the face lives. |
| `face` | `EntityRef|Selection|string` | ✅ | — | the host face: 面 EntityRef / 单元素 face Selection / 面选择器字符串（如 ">Z"，在 on 上解析且必须唯一） |
| `scaleMode` | `string` |  | — | UV mapping: 'original' (identity) | 'bounds'/'native' (affine-fit). |
| `as` | `string` |  | — | `'face'` (default) or `'wire'` (outer loop only). |

**同步**。Shape on the target face (face, or a wire curve when `as:'wire'`).

### 3.44 `sphere` ✅

创建球体。

```js
const r0 = cad.sphere(10)
const r1 = cad.sphere(10, { pnt: [0, 0, 10], segments: 64 })
// 球扇区/球冠推荐用 revolve（半圆弧母线绕直径轴）：
// const cap = cad.revolve(arcProfile, { axis: [0, 1, 0], angle: Math.PI / 2 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `radius` | `number` | ✅ | — | 半径（mm） |
| `pnt` | `[x,y,z] 可选` |  | — | 尾参选项对象中的球心位置（mm），缺省 [0,0,0]：裸调包围盒为 ±radius。外层写 `{ pnt: [x, y, z] }` |
| `segments` | `number` |  | 64（= brepjs standard 等效） | 预览/显示网格的角向细分度（只影响交互显示三角化，不影响 STEP 导出或 BREP 精确几何；STL 导出网格密度由全局 tessellation 决定） |

**同步**。Shape 球体几何，可作为后续 op 的输入。

> **球冠 / 球扇区推荐构造法**：`cad.sphere` 只构造完整全球；需要局部球冠、球扇区或凹球腔回转刀时， 推荐用 `cad.revolve` 旋转半圆弧母线（轮廓平面含旋转轴，`angle` 为弧度，例如 `angle: Math.PI / 2` 或 `angle: DEGREE(90)`）生成，几何精确且 STEP 导出最稳。直接在完整球面上做大跨度/跨缝布尔裁剪 可能触发 FAI-1 的 STEP 往返裁剪域问题（导出再导入后球面域可能从 3/4 变成互补 1/4），详见 faijs-step 仓的 `2026-12-31-faijs-surface-partial-and-wire-on-improvements.md`。

### 3.45 `svgExtrude` ⚠️ 🚫

从二维 SVG 轮廓挤出零件（拓扑操作）。

> 🚫 **已废弃（deprecated）**：已废弃（编辑器兼容创建器，待删除）：请优先改用 `cad.profile` + `cad.extrude`。`../3d_editor` 迁移完即可删除。

```js
const s = cad.svgExtrude({ svg: 'logo.svg', depth: 5, targetLongSide: 20 })
```

```js
const s = cad.svgExtrude({ svg: 'logo.svg', depth: 5, targetLongSide: 20, faceCenter: [0, 0, 15], faceNormal: [0, 0, 1] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `svg` | `string` | ✅ | — | SVG 内容：资产 key（推荐）或整份 SVG 文本（兼容） |
| `depth` | `number` | ✅ | — | 挤出深度（mm）；允许负值，负值=沿 -Z 负向拉伸（凹陷口袋，与草图负向拉伸同逻辑） |
| `targetLongSide` | `number` |  | 20 | 长边目标尺寸（mm） |
| `faceCenter` | `[x,y,z]` |  | — | 面心（给了就贴在该面上：轮廓中心落此处、厚度朝面外） |
| `faceNormal` | `[x,y,z]` |  | — | 面外法向（与 faceCenter 配套；缺省 [0,0,1]） |

**异步**。Shape SVG 挤出几何，生成独立零件。

> SVG 是外部资产，应优先用资产引用（`cad.asset(key)` 经 CallRefIR）而非整份 XML 内联拷贝。内部使用 SVG 语法层 + 纯 2D 轮廓层 + `cad.profile`/`cad.extrude` 同一构面与拉伸管线；自然尺寸（viewBox / width / height）在 2D 轮廓阶段换算一次缩放，depth 不参与缩放。
>
> faceCenter 只有 BREP 实现：mesh 几何上传 faceCenter 会显式报错（不静默忽略）。不给 faceCenter 时保持历史行为（XY 居中、Z 底部对齐原点）。

### 3.46 `sweep` ✅

扫掠：把等截面沿任意三维中心线扫成（可空心）的实体，一次调用给出解析体积。 三条策略（`internal/sweep-strategy.ts`，全部实测）： - `single`——单边 / 同类型多边全 G1：内核一次扫，精确； - `miter`——有 G0 折角：一次扫 + `rightCorner` 斜接，0.9936（4 拐角）/ 0.9996（16 拐角）； - `segments`——混合边类型（弧 + 直腿）全 G1：逐段扫 + 共面接缝 fuse，精确； - `closed`——闭合中心线：一次扫掠，环面体积 = 面积 × 周长。 逐段直接 union 在折角上是错的（4×4/90° 实测 304，精确 320 —— 转角重叠被 fuse 吞掉、 外侧没有斜接补料，而且只差 5% 刚好压在 C1 容差界上），所以折角要么由内核给斜接， 要么按「逐段过量延伸 + 角平分面裁剪 + fuse」在策略层造（smlib 走这条）。 **引擎能力**（不支持的组合在扫掠前拒绝，`E_SWEEP_ENGINE_CAP`）： occt 全策略；smlib `single` / `miter`（平面折角内核给、空间折角策略层自补）/ `segments` / `closed`。 无解脊柱显式拒绝（带修法）：断裂 `E_SPINE_DISCONTINUOUS`、折返 `E_SPINE_FOLD`、 零长边 `E_SPINE_DEGENERATE`、混合 + 折角 `E_SPINE_MIXED_CORNER`、斜接必自交 `E_SPINE_MITER_SELF_INTERSECT`（含「延伸会越过相邻折点」这种造不出来的折角）。 判据：C1 体积（净面积 × 长度）、C2 端面法向 vs 端点切向（抓「截面没转」的塌陷， 15° 折角体积只偏 1.7% 也逃不掉；occt + smlib 可评，|dot| 判据不依赖 shapeOrientation）、 C3 产物 bbox 必须覆盖脊柱。

```js
const path = cad.wireFromEdges([leg1, bend, leg2]) // 直线 / 真弧任意拼接
const tube = cad.sweep(annulusFace, path)          // 一次调用，截面自动落位
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `section` | `Shape` | ✅ | — | 等截面（实心 face / 带孔 face / 闭合 wire） |
| `spine` | `Shape` | ✅ | — | 三维中心线 wire（直线 / 真弧 / 样条任意组合） |
| `opts` | `SweepOptions` |  | — | 见 `SweepOptions`（策略覆写、落位、容差、严格度） |

**同步**。Shape 完整扫掠体（带孔截面产空心管实体）。

> 三引擎 op，能力按引擎分级（见上）。脊柱须为 wire；截面可以是 face（全部环 参与，外环扫实体、孔环 cut 出内腔）或闭合 wire。

### 3.47 `tangentArc` ✅

构造圆弧：过起点、以给定切向出发、终于终点（GC_MakeArcOfCircle 语义）。

```js
const a = cad.tangentArc([0,0,0], [1,0,0], [5,5,0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `start` | `Vec3` | ✅ | — | 起点 [x,y,z] |
| `tangent` | `Vec3` | ✅ | — | 起点切向 [x,y,z]（非零，不必单位化） |
| `end` | `Vec3` | ✅ | — | 终点 [x,y,z] |

**同步**。Shape 1D 圆弧（kind:'curve'）。

> 中立 op：圆心由本 op 自己解（切向定方向、等距定位置），再走 L1 `makeArcEdge` （三点弧）⇒ occt / smlib 都能用，几何与 occt 原生 `GC_MakeArcOfCircle` 同解。 切向为零向量非法；切向与弦共线（弧退化成直线）报 `E_TANGENTARC_COLLINEAR`。

### 3.48 `text` ⚠️ 🚫

生成文字零件（文字轮廓挤出，X/Z 居中、Y 底部对齐原点）。

> 🚫 **已废弃（deprecated）**：已废弃（编辑器兼容创建器，待删除）：请优先改用 `cad.profile` + `cad.extrude`。`../3d_editor` 迁移完即可删除。

```js
const t = cad.text({ text: 'Hello', size: 20, depth: 5 })
```

```js
const t = cad.text({ text: 'Hello', size: 20, depth: 5, faceCenter: [0, 0, 15], faceNormal: [0, 0, 1] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `text` | `string` | ✅ | — | 要生成的文字 |
| `size` | `number` | ✅ | — | 字号（mm） |
| `depth` | `number` | ✅ | — | 挤出深度（mm）；允许负值，负值=沿 -Z 负向拉伸（凹陷口袋，与草图负向拉伸同逻辑） |
| `font` | `string` |  | 默认字体 | 字体 |
| `faceCenter` | `[x,y,z]` |  | — | 面心（给了就贴在该面上：文字中心落此处、厚度朝面外） |
| `faceNormal` | `[x,y,z]` |  | — | 面外法向（与 faceCenter 配套；缺省 [0,0,1]） |

**异步**。Shape 文字几何，生成独立零件。

> font 语义未定（当前只有默认字体），⚠️ 暂不要传。兼容 `cad.text(part0, {...})` 带输入形态（输入被忽略），正常写 `cad.text({...})` 即可。
>
> faceCenter 只有 BREP 实现：mesh 几何上传 faceCenter 会显式报错（不静默忽略）。不给 faceCenter 时保持历史行为（X 居中、Y 底部对齐原点）。

### 3.49 `thread` ✅

仅参数构造 → Result(Shape3D)，单产物，brep-op

```js
thread(options: ThreadOptions): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `options` | `ThreadOptions` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/threadFns.ts#threadBrepOp`。

### 3.50 `torus` ✅

```js
(majorRadius: number, minorRadius: number, options?: TorusOptions)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `majorRadius` | `number` | ✅ | 数值 / 选项参数 |
| `minorRadius` | `number` | ✅ | 数值 / 选项参数 |
| `options` | `TorusOptions` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/primitiveFns.ts#torusBrep`。

### 3.51 `wedge` ✅

创建楔形体。唯一契约是 width/height/angle/length（width/height/angle 为正数，length 沿切割方向）， 旧文档的 size 形态已废弃，传 { size } 会抛错。

```js
const w = cad.wedge({ width: 30, height: 20, angleDeg: 45, length: 10 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `width` | `number` | ✅ | — | 底面宽度（mm） |
| `height` | `number` | ✅ | — | 高度（mm） |
| `angleDeg` | `number` | ✅ | — | 楔形角度（度，与 `angleRad` 互斥） |
| `angleRad` | `number` | ✅ | 弧度单位，推荐位置参数直接传弧度）。type:number required:true | 楔形角度（弧度，与 `angleDeg` 互斥 |
| `length` | `number` | ✅ | — | 沿切割方向的长度（mm） |

**同步**。Shape 楔形体几何，可作为后续 op 的输入。

> 曾与 UI 面板的 `size` 形态并存并写入文档，但断言层确认唯一合法契约是 width/height/angle/length；传 `{ size }` 直接抛错。已按真源收敛。

### 3.52 `wire` ✅

从点列构造 1D 曲线（折线 / 闭合轮廓 / 平滑样条）。

```js
const w = cad.wire([[0,0,0],[10,0,0],[10,10,0]], { closed: true })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `points` | `Vec3[]` | ✅ | — | 有序点列 [[x,y,z], ...]，至少 2 点 |
| `closed` | `boolean` |  | — | 闭合轮廓（首尾相连） |
| `smooth` | `boolean` |  | 折线）。type:boolean required:false | 平滑曲线（B-样条穿过全部点， |
| `degree` | `number` |  | 3）。type:number required:false | smooth 时的样条次数（ |

**同步**。Shape 1D 曲线（kind:'curve'，无三角载荷；显示经 wireframe）。

### 3.53 `wireFromEdges` ✅

边列表 → wire：把边 Shape 组装成一条 wire（1D 曲线）。

```js
const e1 = cad.edge([0,0,0],[10,0,0])
const e2 = cad.edge([10,0,0],[10,10,0])
const w = cad.wireFromEdges([e1, e2])
// 乱序/反向的闭合边 → 按端点串链成闭合 wire
const loop = cad.wireFromEdges([e2, cad.edge([0,0,0],[0,10,0]), cad.edge([10,10,0],[0,10,0]), e1], { order: 'chain', closed: true })
// 单条真弧 → wire，可直接当扫掠脊柱（扫掠体积须等于 面积 × 弧长）
const spine = cad.wireFromEdges([cad.circleArc([0,-10,0],[1,0,0],10,DEGREE(0),DEGREE(90))])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `edges` | `Shape[]` | ✅ | — | 边 Shape 列表（`cad.edge` / `cad.circleArc` / `cad.tangentArc` 等产物），至少 1 条 |
| `closed` | `boolean` |  | false 开链合法）。type:boolean required:false | 要求闭合链（组装后校验首尾相连，不闭合抛 E_WIRE_FROM_EDGES_NOT_CLOSED |
| `order` | `string` |  | ，按入参顺序）或 'chain'（按端点连通性串链，可翻转边方向；非法值抛 E_WIRE_FROM_EDGES_BAD_ORDER）。type:string 默认 'input' | 边排序策略：'input'（ |
| `bridge` | `boolean` |  | false。type:boolean 默认 false | 仅 order:'chain' 时有意义：true 时对未精确重合的端点（容差内或最近未使用边端点）插入直线桥接边；false 时遇间隙抛 E_WIRE_FROM_EDGES_DISCONNECTED |

**同步**。Shape 1D 曲线（kind:'curve'）。

> 中立 op：L1 makeWire 两引擎同实现。默认按入参顺序组装（`order:'input'`）， 不做端点排序；`order:'chain'` 按端点连通性串链（自动翻转边方向；`bridge:true` 时对容差内/最近的小间隙插入直线桥接边，否则报断链/歧义/多环错误）。 单边合法（2026-11-14 放宽，原下限是 2）：`makeWire([singleEdge])` 本身就 是内核支持的形态（探针实测 `makeWire([circleEdge])` 即整圆 wire）。这条对 **扫掠脊柱**是关键出路——`cad.circleArc` 产出单条 edge，只有允许单边组 wire， 脚本层才能写出"单段真弧脊柱"（`cad.sweep(section, cad.wireFromEdges([arc]))`）。 此前下限 2 让真弧脊柱在脚本层无路可走，只能退化成折线（体积按 2/π 丢）。

### 3.54 `wireOn` ✅

Map one or more wires (or edges) onto a host face surface: each edge is mapped by reading its `(x, y)` as host `(u, v)` into a native pcurve edge, then healed by ShapeFix into a valid wire on the host.

```js
const w = await cad.wireOn(hostFace, boundaryWire)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `hostFace` | `Shape` | ✅ | — | 宿主面（承载曲面） |
| `wires` | `Shape|Shape[]` | ✅ | — | 输入 wire 或 wire 数组 |
| `options` | `EdgeOnOptions` |  | — | 采样、容差、周期与自适应选项 |
| `tol` | `number` |  | 1e-6 | 3D 模型空间最大允许偏差（长度量纲 mm）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED |
| `samples` | `number` |  | 20 | 每条边的采样区间数（adaptive 时初始根区间数） |
| `strictTolerance` | `boolean` |  | false | true 时超差直接抛错 |
| `periodic` | `boolean` |  | false | 仅 edgeOn UV 点列生效，本 op 忽略 |
| `adaptive` | `boolean` |  | false | true 启用 UV pcurve 自适应二分细分 |
| `maxSamples` | `number` |  | Math.max(4096, samples*256) | 自适应叶子区间上限（adaptive:true 时至少 3） |

**异步**。Shape 生成的 wire（单 wire 直接返回，多 wire 返回 Compound）。

> 平台 op：仅 occt 引擎。宿主必须是唯一面；输入 wire/边按 (x,y) 读作宿主 UV。 与 edgeOn 共享采样、容差、adaptive 选项；超差按 strictTolerance 抛错或告警。

---

## 4. 变换类操作（inputs ≥ 1）

### 4.1 `alignTo` ✅

把形状沿轴平移，使其包围盒的指定锚点落到目标坐标。

```js
// 居中放在原点
const centered = cad.alignTo(part0, { x: ['center', 0], y: ['center', 0], z: ['center', 0] })
// 底面贴 z=0、XY 居中（最常见的"摆到台面上"）
const onTable = cad.alignTo(part0, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })
// 只动一个轴：让右端面落到 x=100
const moved = cad.alignTo(part0, { x: ['max', 100] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被对齐的形状 |
| `plan` | `object` | ✅ | — | 对齐计划：`{ x?: [anchor, target], y?: ..., z?: ... }`，锚点取包围盒 `min|center|max`，两者都必填 |

**同步**。Shape 对齐后的形状。

> 输入的原形状**不会被改动**——返回新形状。 多轴一次算完，只施加一次平移（不产生中间形状、不重复推导拓扑命名）。

### 4.2 `applyMatrix` ✅

faijs 用 applyTransform（不同名），整件矩阵变换 → brep-op

```js
applyMatrix(shape: Shape, matrix: unknown): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `matrix` | `unknown` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> **任意仿射变换就是这样做的**——等价 OpenSCAD `multmatrix`：`matrix` 是**行主序 4×4**（四个 `[x,y,z,w]` 行组成的数组，底行必须 `[0,0,0,1]`，否则报错），如绕 Z 转 90° 的 `cad.applyMatrix(b, [[0,-1,0,0],[1,0,0,0],[0,0,1,0],[0,0,0,1]])`；也可给结构形态 `{ linear: 9 个数（行主序）, translation: [tx,ty,tz] }`。线性部分行列式 ≈ 0（不可逆）报错；正交等长行（旋转 + 等比缩放）走仿射快路径，其余走通用变换。下游常误判「faijs 不具备任意仿射能力」，实为本 op 此前未进手册所致。
>
> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/topologyFns.ts#applyMatrixBrep`。

### 4.3 `locate` ✅

faijs 无同名，整件定位变换 → brep-op

```js
locate(shape: Shape, placement: unknown): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `placement` | `unknown` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/topologyFns.ts#locateBrep`。

### 4.4 `offset` ✅

faijs 无同名偏置 → brep-op

```js
offset(shape: Shape, distance: number | { distance: number, tolerance?: number, joinType?: "arc" | "intersection" }, options?: { tolerance?: number, joinType?: "arc" | "intersection" }): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `distance` | `number | { distance: number, tolerance?: number, joinType?: "arc" | "intersection" }` | ✅ | 数值 / 选项参数 |
| `options` | `{ tolerance?: number, joinType?: "arc" | "intersection" }` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/topologyFns.ts#offsetBrep`。

### 4.5 `place` ✅

刚性放置几何体：旋转（四元数，绕局部原点）后平移。两者皆可缺省 = 恒等。

```js
const p = cad.place(part0, { rotation: [0, 0, Math.sin(Math.PI/4), Math.cos(Math.PI/4)], position: [10, 0, 0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `rotation` | `[number,number,number,number]` |  | — | 旋转四元数 [x,y,z,w]（Hamilton，绕局部原点） |
| `position` | `[number,number,number]` |  | — | 平移向量 [x,y,z]（mm） |

**同步**。Shape 放置后的几何（持 OCCT 句柄，可继续变换/导出）。

### 4.6 `rotate` ✅

faijs 轴角旋转入口 rotate → brep-op 进脚本面。⚠️ cad.rotate 是 brep-only（compatOp 契约：mesh 模式/断链抛错，从不回退），3d_editor UI 不得暴露；将来暴露前必须先补 mesh 实现。

```js
rotate(shape: Shape, angle: number, options?: { at?, axis? }): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `angle` | `number` | ✅ | 数值 / 选项参数 |
| `options` | `{ at?, axis? }` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/topologyFns.ts#rotateBrep`。
>
> 参数量纲：`angle`→`angle`。

### 4.7 `scale` ✅

缩放几何体（正式入口）。`factor` 可以是： - 正标量：等比缩放； - 正 vec3 `[sx, sy, sz]`：三轴独立缩放；三分量精确相等时按等比路径执行； - 对象形态 `{ factor, center }` 与尾参 `{ center }` 均支持。 `center` 为不动点（缺省原点）；不支持负因子（反射请用 `cad.mirror`）。

```js
const p1 = cad.scale(part0, 2)
const p2 = cad.scale(part0, [2, 1.5, 0.5], { center: [10, 0, 0] })
const p3 = cad.scale(part0, { factor: 2, center: [10, 0, 0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `factor` | `number | [x,y,z]` | ✅ | — | 等比缩放系数或三轴系数（均 > 0） |
| `center` | `[x,y,z]` |  | [0,0,0]（原点） | 缩放不动点（p 保持不动） |

**同步**。Shape 缩放后的几何。

### 4.8 `translate` ✅

纯平移几何体（不改旋转/缩放）。`offset` 为平移向量（mm）；支持向量简写、 对象形态 `{ offset }` 与三分量位置形态 `translate(p, x, y, z)`。

```js
const p1 = cad.translate(part0, [10, 0, 0])
const p2 = cad.translate(part0, { offset: [10, 0, 0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `offset` | `[x,y,z]` | ✅ | — | 平移向量（mm） |

**同步**。Shape 平移后的几何。

---

## 5. 特征类操作（inputs ≥ 1）

### 5.1 `boolean` ✅

通用布尔运算：一次调用对 args / tools 两组形状做布尔，并支持粘连、模糊容差与 结果简化选项（脚本面的 union/subtract/intersect 同样支持尾参选项对象）。

```js
// 两盒相减（第二个盒作为工具）
const hollow = cad.boolean([boxA], [boxB], 'subtract')
// STEP 逆向重建只关心几何等价：布尔后合并共面冗余面
const cleaned = cad.boolean([boxA], [boxB], 'subtract', { unify: true })
// 带容差的并集（近乎重合的面会被合并）
const joined = cad.boolean([p1, p2], [p3], 'unite', { fuzzyValue: 1e-4 })
// 注意语义：tools 成组 ⇒ 结果 = args ∩ (∪tools)
const hit = cad.boolean([blank], [hole1, hole2], 'intersect')
// 链式交集请用变参形态： (blank ∩ hole1) ∩ hole2
const chain = blank.intersect(hole1, hole2)
// 阵列刀体一次差集
const holes = cad.pattern(hole, { mode: 'polar', axis: [0, 0, 1], count: 8 }, { as: 'shapes' })
const drilled = cad.boolean([plate], holes, 'subtract')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `args` | `Shape[]` | ✅ | — | 参与运算的形状（≥1） |
| `tools` | `Shape[]` | ✅ | — | 工具形状组（≥1，**成组**参与：一次内核调用，`∪tools` 作为一侧） |
| `kind` | `string` | ✅ | — | 算子，推荐动词 `'unite'` | `'subtract'` | `'intersect'`（兼容 OCCT 原词 `'fuse'` | `'cut'` | `'common'`，另接受 `'union'`；去空白、忽略大小写） |
| `glue` | `number` |  | — | 共面粘连模式 0|1|2 |
| `fuzzyValue` | `number` |  | — | 模糊容差（模型单位） |
| `simplifyAngularTolerance` | `number` |  | — | 同域合并角阈值（弧度；按度写 `DEGREE(1)`） |
| `diagnose` | `boolean` |  | — | true 时成功也输出 `I_BOOLEAN_DIAGNOSTICS` 诊断 |
| `unify` | `boolean` |  | false，会丢失面演化/roleTable）。type:boolean required:false | true 时布尔后追加 `unifySameDomain` 合并共面冗余细分面（ |

**同步**。Shape 布尔结果。

> 平台 op：仅 occt 引擎（原生 booleanOp，L1 契约无对应成员）。 非 occt 引擎执行前报错；brep_mock 不拦截。 血缘：原生只回扁平的面 hash 列表（modified/generated/deleted），不是 输入面→结果面的映射，无法构造 faceEvolution，故 naming 为 unmodeled。 默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给 fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有 错误码，`details.attempts` 记录每一级结果。阵列刀体一次差集写法： `cad.pattern(tool, rule, { as: 'shapes' })` + `cad.boolean([base], tools, 'subtract')`。

### 5.2 `boss` ✅

Shapeable<Shape3D> → Result<T>，brep-op

```js
boss(shape: Shape, options: BossOptions): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `options` | `BossOptions` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/compoundFns.ts#bossBrep`。

### 5.3 `chamfer` ✅

在几何体上倒角（等距 / 双距 / 距角）。

```js
const e = cad.edge(part0, '|X and >Y and >Z')
const p = part0.chamfer({ edges: [e], type:'equal', width:1 })
// AI 生成可写 CadQuery 边选择器字符串
const p2 = part0.chamfer({ edges: "|Z", type:'equal', width:1 })
const p3 = part0.chamfer({ edges: cad.edges(part0, '|X'), type:'equal', width:1 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `edges` | `EntityInput` | ✅ | — | 参与倒角的边：边 EntityRef（`cad.edge` 产物）/ edge Selection（`cad.edges` 产物）/ 非空选择器字符串（如 `"|Z"`）/ `'all'` 哨兵 / 上述项的数组 |
| `type` | `string` | ✅ | — | 倒角类型（equal | twoDistances | distanceAngle） |
| `width` | `number` |  | 1 | type=equal: 倒角宽度（mm） |
| `width1` | `number` |  | — | type=twoDistances: width1 对应内核参考面（由 `refFaceIndex` 按 0 起面枚举确定的相邻面）一侧的距离（mm） |
| `width2` | `number` |  | — | type=twoDistances: width2 对应另一相邻面一侧的距离（mm） |
| `angle` | `number` |  | — | type=distanceAngle: 与参考面夹角（弧度，(0,π/2)） |

**异步**。Shape 倒角后的几何。

> BREP 输入走完整三形态；**网格实体**输入只支持 `equal` / `distanceAngle` （`twoDistances` 需要 role 可解析的邻面，近似拓扑没有 role）。 `width1` 沿 faces[0] 侧、`width2` 沿 faces[1] 侧（BREP 路径）。

### 5.4 `circularPattern` ✅

环形阵列：绕 axis 复制 count 份（含原位置），第 k 份转过 k·angleStep。

```js
const p = cad.circularPattern(part0, [0, 0, 1], 6)
const arc = cad.circularPattern(part0, [0, 0, 1], 4, DEGREE(30))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `axis` | `[x,y,z]` | ✅ | — | 旋转轴方向 |
| `count` | `number` | ✅ | — | 副本总数（含原位置） |
| `angleStep` | `number` |  | — | 相邻两份夹角（弧度，缺省 2π/count） |
| `center` | `[x,y,z]` |  | — | 旋转轴上一点（缺省原点） |

**异步**。Shape 所有副本 fused 后的几何。

> BREP-only。keep 语义：不消费输入。结果面回投输入面角色，产出 `replica[k]/<inner>`。

### 5.5 `clone` ✅

深拷贝句柄：返回独立副本（源保留）。

```js
const p = cad.clone(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|

**异步**。Shape 克隆的新几何。

> BREP-only。keep 语义：不消费输入（薄 override 委托生成 op，行为不变）。

### 5.6 `complexExtrude` ✅

wire → Result(Shape3D)，brep-op

```js
complexExtrude(wire: Shape, center: Vec3, normal: Vec3, profile?: ExtrusionProfile): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `wire` | `Shape` | ✅ | 几何输入（Shape） |
| `center` | `Vec3` | ✅ | 数值 / 选项参数 |
| `normal` | `Vec3` | ✅ | 数值 / 选项参数 |
| `profile` | `ExtrusionProfile` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/sweepFns.ts#complexExtrudeBrep`。

### 5.7 `copy` ✅ 🚫

深拷贝几何为独立新对象（源不变，源与副本都显示）。

> 🚫 **已废弃（deprecated）**：已废弃（编辑器兼容 op，待删除）：请改用 `cad.clone`。`../3d_editor` 迁移完即可删除。

```js
const part1 = cad.copy(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|

**同步**。Shape 源几何的深拷贝。copy 不消费其源（画布显示 box 和副本两份），改副本不影响源。

### 5.8 `cut` ✅

Boolean cut (subtract): remove `tool` from `base` — {@link subtract} 的别名。 brepjs 兼容名。与 `subtract` 是同一个函数对象（同一实现、同一 schema、同一 消费语义），`cut(a, b)` ≡ `subtract(a, b)`；变参形态同样适用（`cut(a, b, c)` 从 a 中依次减去 b、c）。

```js
const hollow = part0.cut(part1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 参与运算的几何（第一个为主体） |
| `unify` | `boolean` |  | false）。type:boolean required:false | 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（ |

**异步**。Shape base 依次减去其余输入。

### 5.9 `draft` ✅

拔模：对选定面施加拔模斜度（铸造/注塑出模角）。

```js
const d = cad.draft(part0, { faces: cad.faces(part0, "|Z"), angleRad: DEGREE(3) })
// AI 生成可写 CadQuery 面选择器字符串（"|Z" 法向平行 Z 的面）
const d2 = cad.draft(part0, { faces: "|Z", angleRad: DEGREE(3) })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `faces` | `EntityInput` | ✅ | — | 拔模面：面 EntityRef / face Selection / 面选择器字符串（如 "|Z"）或它们的数组（空集报 E_SELECTION_EMPTY） |
| `angleRad` | `number` | ✅ | — | 拔模角（弧度，≠0） |
| `pull` | `Vec3` |  | +Z）。type:Vec3 required:false | 拔模方向（ |
| `neutral` | `{point:Vec3,normal?:Vec3}` |  | — | 中性平面 `{ point, normal? }`；normal 缺省取归一化后的 pull（省略 neutral 等价于过原点的 XY 平面） |

**异步**。Shape 拔模后的几何。

> **occt-only**（`kernel: 'occt'`；实证收窄，非平台依赖——见文件头实证： smlib 破坏对称性且部分 ordinal 静默无操作）。`neutral` 是任意位置与法向的中性平面 `{ point, normal? }`：`normal` 缺省取归一化后的 `pull`，省略 `neutral` 等价于过原点的 XY 平面。多面拔模在一次内核调用中完成（早先结果的面会被内核拒绝）。仅 BREP 可用 （mesh 输入执行前报错）。

### 5.10 `drill` ✅

Shapeable<Shape3D> → Result<T>，brep-op

```js
drill(shape: Shape, options: DrillOptions): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `options` | `DrillOptions` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/compoundFns.ts#drillBrep`。

### 5.11 `extrude` ✅

沿 normal 拉伸几何（面 → 棱柱）。 up-to 模式（`upTo`）与长度模式（`length`）二选一；长度模式委托生成投影 （brepjs extrude 为唯一引擎），up-to 模式走半空间组合。 **网格链**（方案 2026-10-01 §4 Phase 3）：输入是 `cad.sketchOnFace` 在网格实体识别面上铺出的网格链面时，本 op 沿同一份方向语义 拉伸出**一个新的网格零件**。网格链上不支持 `upTo` （需精度链求交裁切）——会以 `E_MESH_SOLID_UNSUPPORTED` 明确拒绝，不静默当定长拉伸。 **产物与消费**：产物是 `solid`。输入的 2D 草图 / 面**永不被消费**（R6）——`cad.extrude(f, 10)` 之后再 `cad.extrude(f, 6)` 合法；它们会以 `hiddenSource: 'implicit'` 被隐式隐藏（R7）， `--include-2d` 可一并导出。1D 输入（`wire` / `edge`）在预检阶段被拒 （`E_EXTRUDE_NEEDS_FACE`，文案带 `cad.faceFromWire(w)` 修法）。

```js
const p = cad.extrude(part0, [0, 0, 10])
const p = cad.extrude(part0, { length: 10 })
// 双向到最近/最远目标面（如基体夹在两个平行面之间时向两侧各自截断）
const p = cad.extrude(sk, { upTo: 'next', both: true, baseFeature: base })
// upTo 接受当前 Shape 的面 EntityRef（如 cad.face(base, 'top')）或面选择器字符串
const p = cad.extrude(sk, { upTo: cad.face(base, 'top') })
const p = cad.extrude(sk, { upTo: 'last', baseFeature: part0 })
// AI 生成可写 CadQuery 面选择器字符串（在 baseFeature 上解析）
const p = cad.extrude(sk, { upTo: '>Z', baseFeature: part0 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `length` | `number` |  | — | 总拉伸量（mm，>0）。up-to 模式下无需给 |
| `normal` | `[x,y,z]` |  | 输入面法向（无提示时取 UV 中点 surfaceNormal，再退 +Z） | 拉伸方向（世界坐标） |
| `mode` | `'forward' | 'backward'` |  | 'forward' | 沿 normal 的前进方向：forward 正向 / backward 反向 |
| `backwardLength` | `number` |  | 0 | 负向长度（mm，≥0，缺省 0 = 单向）。>0 时与 length 组成双向拉伸（输入面成为棱柱内部平面）；与 mode:'backward' / upTo 互斥 |
| `upTo` | `EntityRef|Selection|'last' | 'first' | 'next' | string | object` |  | — | 拉伸到面：当前 Shape 的面 EntityRef（或单选 face Selection）/ 'last' 支持体远端面 / 'first' 近端面 / 'next' 沿方向遇到的下一个面（面中心投影近似）/ 面选择器字符串（如 ">Z"，在 baseFeature 上解析，多面命中抛错）。提供时忽略 length |
| `baseFeature` | `Shape` |  | — | upTo 目标 / combine:'cut' 的支持体几何（累积支持体） |
| `offset` | `number` |  | 0 | 截断面沿其法向的偏移（mm），仅在 upTo/backwardUpTo 模式生效；未给 upTo 时发 W_EXTRUDE_ORPHAN_OFFSET 警告 |
| `upToOffset` | `number` |  | — | offset 的语义化别名（mm），与 offset 同效 |
| `combine` | `'union' | 'cut'` |  | 'union' | 'union'（缺省，产出拉伸实体）/ 'cut'（拉伸体作刀具从 baseFeature 减去；需 baseFeature 与 upTo/backwardUpTo） |
| `backwardUpTo` | `EntityRef|Selection|'last' | 'first' | 'next' | string` |  | — | 负向 up-to 目标：与 upTo/length 组成双向到面拉伸；与 backwardLength、mode:'backward' 互斥 |
| `both` | `boolean` |  | false | 关于草图面对称拉伸：数值 length 时为总长（两侧各 length/2）；与 `upTo:'next'|'last'` 组合时沿 ±normal 分别拉伸截断后融合（需 baseFeature，显式面/选择器/平面目标不支持）。与 through/backwardUpTo/backwardLength 互斥 |

**异步**。Shape 拉伸后的几何。

### 5.12 `fai_drill` ✅ 🚫

在几何体上钻孔（CSG 减除）。depth=0 为通孔，>0 为盲孔。 孔型三选一（`holeType`）： - `simple`：光孔（圆柱）； - `screw`：**建模螺纹**——几何里真的切出螺旋牙； - `tapped`：**攻丝孔**——几何只钻底孔，螺纹信息进 PMI（`PmiThreadHole`， 底孔 + 螺纹同属一条标注）。`diameter` 可省略，按「公称直径 − 螺距」反算（M6 → Φ5）。

> 🚫 **已废弃（deprecated）**：已废弃（编辑器兼容 op，待删除）：请改用 `cad.drill`（支持 `upTo` 到面/基准面截断）。`../3d_editor` 迁移完即可删除。

```js
const p = cad.fai_drill(part0, { diameter: 5 })
const p = cad.fai_drill(part0, { diameter: 5, depth: 3 })
// 描述性建模：M16 螺纹通孔（底孔 Φ14 表反算；串内无公差后缀 → 无 PMI）
const p = cad.fai_drill(part0, { position: [0, 0, 30], direction: 'z', thread: 'M16' })
// 图纸标注组合：PMI 产出（公差 6H 来自串内后缀），孔深 18 来自 ↧ 后缀
const p = cad.fai_drill(part0, { position: [0, 0, 30], direction: 'z', thread: 'M16-6H↧18' })
```

```js
const p = cad.fai_drill(part0, { diameter: 5.2, depth: 8, holeType: 'screw', screwSystem: 'metric', screwSpecIdx: 4, screwThread: 'coarse', screwHead: 'none' })
// 攻丝孔：几何只钻 Φ5×16，螺纹 M6-6H ↓14 进 PMI
const p = cad.fai_drill(part0, { position: [0, 0, 30], direction: 'z', holeType: 'tapped', screwSpecIdx: 5, depth: 16, threadDepth: 14 })
// 管螺纹 PT1/8（锥管螺纹）：几何只钻 Φ8.8×20 底孔，PT1/8 螺纹进 PMI
const p = cad.fai_drill(part0, { position: [47.5, 0, 55], direction: 'x', holeType: 'tapped', screwSystem: 'pipe', screwSpecIdx: 0, diameter: 8.8, depth: 20 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `diameter` | `number` |  | — | 孔径（mm）；`tapped`/`screw` 时省略则按表反算底孔（M16 → Φ14；显式值优先，图纸值唯一真源），`simple` 必填 |
| `thread` | `string` |  | — | 描述性螺纹规格（一个键即完整规格，不写 `screwSystem`/`screwSpecIdx`/`screwThread`）：metric `'M<dia>[×<pitch>][-<class>][↧|↓<depth>]'`（'M16'、'M16×1.5'、'M4 X 0.7 - 6H'、'M16-6H↧18'）、imperial `'(#<gauge>|<frac>"|<dec>")[-<tpi>][-<class>][↧|↓<depth>]'`（'1/4"-20-2B↧10'）、pipe `'PT|R|Rc<size>[↧|↓<depth>]'`（'PT1/8'）。空格/大小写全容忍。深度后缀亦可用 `'<depth> DEEP'`（'M16 18 DEEP'）；`'THRU'`/`'THROUGH'` 后缀 = 通孔（与显式 `depth` 同给报错）。OCR 变体白名单（只收敛、不扩语法）：NFKC 等价（全角、分数字形）、破折号/×/引号/箭头形近字、数字逗号小数（'1,5'→'1.5'）、前导点小数英寸（'.25"'）、公差等级闭字母表唯一修复（'GH'→'6H'、'ZB'→'2B'，自由数字绝不猜测，仅报错并附最近表项建议）；白名单外显式拒绝（>64 字符、零宽/双向控制字符、表外字符如西里尔 'М'、注入载荷）。给出后：`holeType` 缺省 `'tapped'`（显式 `'tapped'`/`'screw'` 合法，`'simple'` 报错）；底孔按表反算（显式 `diameter` 优先）；**串内带公差后缀（-6H）或显式 `threadClass` 才产出 PMI**（'M4×0.7' 无 PMI）；串内 `↧18`/`↓18`/`18 DEEP` = 孔深 18（与显式 `depth` 同给报错）；解析失败/表外显式报错（E_THREAD_SPEC），不静默回落 |
| `depth` | `number` |  | 0 | 孔深（mm）；0 = 通孔，> 0 = 盲孔。与 `upTo` 互斥 |
| `upTo` | `'last' | 'first' | EntityRef | string | object` |  | — | 钻孔到面：面 EntityRef / 'last' 支持体远端面 / 'first' 近端面 / CadQuery 面选择器字符串（如 '>Z'，在 baseFeature 上解析）/ {plane:{point,normal}} 显式基准面。提供时按其解析实际孔深，与 `depth` 及带深度后缀的描述串互斥。BREP-only |
| `baseFeature` | `Shape` |  | — | upTo 'last'/'first'/面选择器的支持体几何；缺省用输入体 |
| `offset` | `number` |  | 0 | upTo 截断面沿其法向的偏移（mm） |
| `holeType` | `'simple' | 'screw' | 'tapped'` |  | 'simple' | 孔类型：simple 光孔 / screw 建模螺纹 / tapped 攻丝孔（底孔 + 螺纹 PMI）。`thread` 给出时缺省 'tapped' |
| `direction` | `'normal' | 'x' | 'y' | 'z'` |  | 'normal' | 钻孔轴向：`'normal'` = 沿该面法向进入材料（面在底面时即"向上"），`x`/`y`/`z` = 世界轴，两类都会按面法向自动定号；PMI 的 `axis.direction` 记的是定号后的实际钻孔方向 |
| `position` | `[x,y,z]` |  | 原点 | 孔心位置 |
| `face` | `EntityRef|Selection|string` |  | — | 面引用：面 EntityRef / 单元素 face Selection / 面选择器字符串（targetShape 为主输入实体 `input`，解析其面法向；若同时显式传 `faceNormal` 则优先用 `faceNormal`） |
| `faceNormal` | `[x,y,z]` |  | [0,0,1] | 面法向（决定朝向；历史兜底，§6.2 起宿主不再写，改由 `face` 解析） |
| `tolerance` | `number` |  | — | 公差（mm）；BREP 链缺省 0（名义孔径，+tolerance/2 扩孔），mesh 链缺省 0.3（冻结链）；screw 孔不吃 tolerance（底孔+牙型配对不可扩孔） |
| `screwSystem` | `'metric' | 'imperial' | 'pipe'` |  | 'metric' | 螺纹制式（holeType='screw'/'tapped' 时用）。'metric' 公制 / 'imperial' 英制 / 'pipe' 55° 锥管螺纹（PT·R·BSPT，**只支持 tapped**：几何只钻底孔、螺纹进 PMI；'screw' + 'pipe' 会直接报错） |
| `screwSpecIdx` | `number` |  | 4 | 螺丝规格索引（holeType='screw'/'tapped' 时用；metric 4 → M5、5 → M6；pipe 0 → PT1/8、1 → PT1/4、2 → PT3/8、3 → PT1/2） |
| `screwThread` | `'coarse' | 'fine' | 'custom'` |  | 'coarse' | 螺丝螺纹类型 |
| `screwPitchCustom` | `number` |  | — | 自定螺距（mm；`screwThread='custom'` 时生效，缺省回落粗牙螺距） |
| `screwHead` | `'hex' | 'chc' | 'none'` |  | 'none' | 螺丝头型 |
| `threadDepth` | `number` |  | — | 有效螺纹深度（mm），仅标注用；须 ≤ depth，缺省与 depth 同深 |
| `threadClass` | `string` |  | 。type:string | 螺纹公差等级（如 '6H'），仅标注用；旧三键路径 metric 缺省 '6H'、imperial 缺省 '2B'，描述串路径不 |
| `handedness` | `'right' | 'left'` |  | 'right' | 螺纹旋向，仅标注用（写入 PMI；几何旋向不随此参数改变） |

**异步**。Shape 钻孔后的几何（`tapped` / `screw` 会附带 `PmiThreadHole` 标注）。

> 键名以本表为准：`type: 'through'|'blind'` 与 `direction` 为向量的旧素材是无效写法——孔型由 `depth`（0=通孔）推导，`direction` 是 'normal'|'x'|'y'|'z' 枚举。

### 5.13 `fai_drill_tapper` ✅

双串攻丝孔：钻孔串 + 攻丝串各表一职——`drill` 决定底孔几何（直径 + 深度）， `tap` 决定螺纹规格（公差等级 / 丝深 / 旋向随串或参数）。

```js
// 通孔攻丝：底孔 Φ2.5 贯穿，M3-6H 贯穿（PMI：'M3-6H 通（底孔 Φ2.5 通，攻丝）'）
const p = cad.fai_drill_tapper(part0, { drill: 'Ø2.5 完全贯穿', tap: 'M3-6H 完全贯穿', position: [0, 0, 30], direction: 'z' })
// 盲孔攻丝：底孔 Φ2.5×12，丝深 8（孔底留 4 光底；PMI：'M3-6H ↓8（底孔 Φ2.5 ↓12，攻丝）'）
const p = cad.fai_drill_tapper(part0, { drill: 'Ø2.5 深12', tap: 'M3-6H ↓8', position: [0, 0, 30], direction: 'z' })
// 通孔 + 攻丝定深（Q2）：贯穿底孔上的 ↓8 丝段
const p = cad.fai_drill_tapper(part0, { drill: 'Ø2.5 完全贯穿', tap: 'M3-6H ↓8', position: [0, 0, 30], direction: 'z' })
// 管螺纹：底孔 Φ8.7×20，PT1/8（无公差概念，PMI 无公差等级）
const p = cad.fai_drill_tapper(part0, { drill: 'Ø8.7 深20', tap: 'PT1/8', position: [0, 0, 30], direction: 'z' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `drill` | `string` | ✅ | — | 钻孔串（底孔几何唯一真源）：`'Ø<diameter>[↧|↓|▼<depth> | 深<depth> | <depth> DEEP | THRU | 完全贯穿]'`，如 'Ø2.5 完全贯穿'、'Ø5 深10'、'Ø14 18 DEEP'。直径符号 Ø/⌀/Φ/φ/ϕ/∅ 等价（OCR 白名单）；无深度后缀 = 通孔。解析失败 E_THREAD_SPEC |
| `tap` | `string` | ✅ | 6H）。解析失败 E_THREAD_SPEC。type:string required:true | 攻丝串（螺纹规格唯一真源）：`parseThreadSpec` 全文法（metric 'M3-6H'、imperial '1/4"-20-2B'、pipe 'PT1/8'；深度后缀 = 丝深，'THRU'/'完全贯穿' = 通丝）。串内 '-6H' → PMI 公差等级；无后缀则 PMI 无公差（不 |
| `direction` | `'normal' | 'x' | 'y' | 'z'` |  | 'normal' | 钻孔轴向：`'normal'` = 沿该面法向进入材料，`x`/`y`/`z` = 世界轴，按面法向自动定号；PMI 的 `axis.direction` 记定号后的实际钻孔方向 |
| `position` | `[x,y,z]` |  | 原点 | 孔心位置（模型局部空间） |
| `face` | `` |  | — | 面引用（`EntityRef` / `Selection` / 选择器，执行期按输入 Shape 解析派生法向；优先于 `faceNormal`） |
| `faceNormal` | `[x,y,z]` |  | [0,0,1] | 面法向快照（历史兜底） |
| `partIndex` | `number` |  | — | 多零件 load 的 compound 成员索引（结果替换回原 compound） |
| `handedness` | `'right' | 'left'` |  | 'right' | 螺纹旋向，仅标注用（写入 PMI；几何旋向不随此参数改变） |

**同步**。Shape 钻孔后的几何（恒附 `PmiThreadHole` 标注：底孔 + 螺纹一体）。

> **明确保留（不废弃）**：`../3d_editor` 消费面，`fai_` 前缀 op 服务编辑器双串攻丝孔负载；**变更其 API 形态必须同步更新 `../3d_editor`**。BREP-only（mesh 链冻结，2026-11-07 起）：无 mesh 实现，mesh 模式显式报错。
>
> 两串独立解析、跨串校验（E_ARG）：底孔直径必须 < 公称大径；tap 串 THRU 要求 drill 串也是通孔；盲丝丝深不得超过孔深。通孔 + 攻丝定深（'Ø2.5 完全贯穿' + 'M3-6H ↓8'）合法。由串推导的键（diameter/depth/thread/threadDepth/threadClass/holeType/旧三键/tolerance）显式给出即报错。
>
> PMI 恒产出 `PmiThreadHole`（本 op 语义即攻丝孔）；公差等级缺省不补——tap 串带 '-6H' 才有（Q3，2026-11-08）。

### 5.14 `fai_extrude` ✅ 🚫

沿法向拉伸几何。

> 🚫 **已废弃（deprecated）**：已废弃（编辑器兼容 op，待删除）：请改用 `cad.extrude`（2D 轮廓生成新实体；已有实体的加长/缩短需先从轮廓重建）。`../3d_editor` 迁移完即可删除。

```js
const p = cad.fai_extrude(part0, { length: 10 })
const p = cad.fai_extrude(part0, { length: 10, mode: 'forward' })
const p = cad.fai_extrude(part0, { length: 10, normal: [0,0,1], planeDistance: 2 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `length` | `number` | ✅ | — | 总拉伸量（mm） |
| `mode` | `'centered' | 'forward' | 'backward'` |  | 'centered' | 拉伸方向：centered 双向各一半 / forward 正向 / backward 反向 |
| `normal` | `[x,y,z]` |  | 当前面法向 [0,0,1] | 拉伸方向法向 |
| `planeDistance` | `number` |  | 0 | 切面在法向上的偏移 |
| `space` | `'local' | 'world'` |  | — | 坐标空间声明 |

**异步**。Shape 拉伸后的几何。

### 5.15 `fai_split` ⚠️ 🚫

分割几何，返回具名对象 { front, back } 两个独立零件。

> 🚫 **已废弃（deprecated）**：已废弃（编辑器兼容 op，待删除）：请改用 `cad.split`。`../3d_editor` 迁移完即可删除。

```js
const { front: part1, back: part2 } = cad.fai_split(part0, { normal: [0, 0, 1], offset: 5, cutMode: 'dovetail', grooveDepth: 3, grooveWidth: 5 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `cutMode` | `'plane' | 'dovetail' | 'dowel' | 'tenon' | 'straight-tenon' | 'straight'` |  | 'plane' | 切割模式 |
| `normal` | `[x,y,z]` |  | [0,0,1] | 切割面法向 |
| `offset` | `number` |  | 0 | 切割面沿法向偏移（过 bbCenter） |
| `inPlaneAngle` | `number` |  | 0 | 切割面面内旋转角（弧度，按度写用 DEGREE(...)） |
| `bbCenter` | `[x,y,z]` |  | 自动 | 包围盒中心（缺省自动推导） |
| `bboxSize` | `[x,y,z]` |  | 自动 | 包围盒尺寸（缺省自动推导） |
| `grooveDepth` | `number` |  | — | 燕尾槽深（cutMode='dovetail'） |
| `grooveWidth` | `number` |  | — | 燕尾槽宽（cutMode='dovetail'） |
| `grooveDepthTolerance` | `number` |  | — | 燕尾槽深公差 |
| `grooveWidthTolerance` | `number` |  | — | 燕尾槽宽公差 |
| `grooveFlapsAngle` | `number` |  | — | 燕尾槽翼角（弧度，按度写用 DEGREE(...)） |
| `dowelDiameter` | `number` |  | — | 定位销直径（cutMode='dowel'） |
| `dowelDiameterTolerance` | `number` |  | — | 定位销直径公差 |
| `dowelHeight` | `number` |  | — | 定位销高度 |
| `dowelHeightTolerance` | `number` |  | — | 定位销高度公差 |
| `tenonSideLength` | `number` |  | — | 直榫边长（cutMode='tenon'/'straight-tenon'） |
| `tenonSideLengthTolerance` | `number` |  | — | 直榫边长公差 |
| `tenonHeight` | `number` |  | — | 直榫高度 |
| `tenonHeightTolerance` | `number` |  | — | 直榫高度公差 |
| `selectedSections` | `number[]` |  | — | 参与榫卯的截面下标 |
| `separationRatio` | `number` |  | 0 | 分割后两半沿切割面法向对开的单侧距离中「占 bbox 对角线的比例」部分。**比值不是百分数**：0.02 表示 2% |
| `separation` | `number` |  | 0 | 分割后两半沿切割面法向对开的单侧距离中的绝对追加量（mm），典型值 = 半个榫卯深度（不拉开至少半个榫长，榫头仍插在槽里） |

**异步**。{ front: Shape; back: Shape } 必须用解构 `const { front: partA, back: partB } = cad.fai_split(...)` 取出两个零件。

> 切割面统一用 `normal`/`offset`/`inPlaneAngle` 描述；早期文本层曾与执行层键名断裂（planeRotation/planePosition），已修并统一为上述键名。

### 5.16 `fillet` ✅

在几何体上做圆角（等半径）。 BREP 输入走 `filletWithHistory`（带面演化与 roleTable 传播）；**网格实体**输入走网格后端 （近似拓扑无 role，边按几何或序号解析，无面演化）。非 BREP 的**裸网格**输入仍抛 `E_MESH_SOLID_UNSUPPORTED`——裸网格没有近似拓扑，没有边可选。

```js
const e = cad.edge(part0, '|X and >Y and >Z')
const p = part0.fillet({ edges: [e], radius: 2 })
// AI 生成可写 CadQuery 边选择器字符串（"|Z" 切线平行 Z 的边），或用数组 / or 组合
const p2 = part0.fillet({ edges: "|Z", radius: 2 })
const p3 = part0.fillet({ edges: ['>Z', '<Z'], radius: 2 })
const p4 = part0.fillet({ edges: '>Z or <Z', radius: 2 })
const p5 = part0.fillet({ edges: 'all', radius: 2 })
const p6 = part0.fillet({ edges: cad.edges(part0, '|Z'), radius: 2 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `edges` | `EntityInput` | ✅ | 全边）。type:EntityInput required:true | 参与圆角的边：EntityRef（`cad.edge` 产物）/ edge Selection（`cad.edges` 产物）/ 非空选择器字符串（如 `"|Z"`）/ `'all'` 哨兵（全部非接缝边）/ 上述项的数组。省略、空数组或纯接缝边报 `E_SELECTION_EMPTY`（不 |
| `radius` | `number` | ✅ | — | 圆角半径（mm，>0） |

**异步**。Shape 圆角后的几何。

> `radius` 为正数（mm）。BREP 路径圆角后 roleTable 经 filletWithHistory 传播， 后续特征仍可按 role 选面/选边；网格实体路径没有 role 层，边只能按几何或 序号（近似拓扑 `edges` 数组下标 + 1）指认。

### 5.17 `filletVariable` ✅ 🚫

变半径圆角：对单条边施加从起点到终点的线性变半径圆角。

> 🚫 **已废弃（deprecated）**：已废弃（OCCT-only 兼容 op）：smlib 不支持变半径圆角；请改用 `cad.fillet` 等半径，或 `occt` 命名空间的变半径圆角。

```js
const v = cad.filletVariable(part0, partEdges[0], 1, 4)
// AI 生成可写 CadQuery 边选择器字符串
const v2 = cad.filletVariable(part0, "|Z", 1, 4)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `edge` | `EntityInput` | ✅ | — | 目标边：边选择器字符串（如 `'>Z'`）或 EntityRef（如 `cad.edges(shape, '>Z and |X').unique()`）（多边命中抛错） |
| `r1` | `number` | ✅ | — | 起点半径（mm，>0） |
| `r2` | `number` | ✅ | — | 终点半径（mm，>0） |

**异步**。Shape 变半径圆角后的几何。

> 仅 OCCT/BREP 可用，不参与双引擎对拍。`r1 == r2` 时与 cad.fillet 等半径 结果等价。旧版的 per-edge 回调变半径（variableFillet）不上脚本面。 仅 BREP 可用。

### 5.18 `fuse` ✅

Boolean fuse (union) — {@link union} 的别名。 brepjs 兼容名。与 `union` 是同一个函数对象（同一实现、同一 schema、同一 消费语义），`fuse(a, b)` ≡ `union(a, b)`；变参形态同样适用。

```js
const joined = part0.join(part1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 参与运算的几何（变量引用，≥2 个） |
| `unify` | `boolean` |  | false）。type:boolean required:false | 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（ |

**异步**。Shape 所有输入的并集。

> 默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给 fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有错误码，`details.attempts` 记录每一级结果。

### 5.19 `gridPattern` ✅

二维栅格阵列：沿 directionX × directionY 复制 countX×countY 份（含原位置）。

```js
const p = cad.gridPattern(part0, [1, 0, 0], [0, 1, 0], 3, 2, 20, 20)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `directionX` | `[x,y,z]` | ✅ | — | 第一方向 |
| `directionY` | `[x,y,z]` | ✅ | — | 第二方向 |
| `countX` | `number` | ✅ | — | X 向副本数 |
| `countY` | `number` | ✅ | — | Y 向副本数 |
| `spacingX` | `number` | ✅ | — | X 向间距 |
| `spacingY` | `number` | ✅ | — | Y 向间距 |

**异步**。Shape 全部副本的 compound。

> BREP-only。keep 语义：不消费输入。结果面回投输入面角色，产出 `replica[ix]/replica[iy]/<inner>`。

### 5.20 `intersect` ✅

布尔交集：所有输入的重叠部分。

```js
const overlap = part0.intersect(part1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 参与运算的几何（变量引用） |
| `unify` | `boolean` |  | false，会丢失面演化/roleTable）。type:boolean required:false | 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（ |

**异步**。Shape 所有输入的交集。

> 默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给 fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有错误码，`details.attempts` 记录每一级结果。
>
> 多输入是**链式**：`intersect(a, b, c)` ≡ `(a ∩ b) ∩ c`。这与 `cad.boolean([a], [b, c], 'common')` 的「tools 成组」语义不同 （后者 = `a ∩ (b ∪ c)`，实测 2026-12-14：a=10³ 居中 + 两根不连通穿体圆柱， 成组给 62.83、链式给 0）。两个入口都合法；成组那条运行时会报一条 notice。

### 5.21 `linearPattern` ✅

线性阵列：沿 direction 复制 count 份（含原位置）。

```js
const p = cad.linearPattern(part0, [1, 0, 0], 3, 20)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `direction` | `[x,y,z]` | ✅ | — | 阵列方向 |
| `count` | `number` | ✅ | — | 副本总数（含原位置） |
| `spacing` | `number` | ✅ | — | 副本间距 |

**异步**。Shape 所有副本 fused 后的几何。

> 输入走质心聚类回投，结果面按份数 k 回投影到输入面角色，产出 `replica[k]/<inner>` 面命名。只收 BREP 实体；非 BREP 输入被拒绝。

### 5.22 `loft` ✅

放样：按给定顺序在截面之间蒙皮生成体。

```js
const bottom = cad.profile({ contours: [{ segments: [
{ kind: 'line', x1: -5, y1: -5, x2: 5, y2: -5 },
{ kind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 },
{ kind: 'line', x1: 5, y1: 5, x2: -5, y2: 5 },
{ kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },
] }] })
const top = cad.translate(cad.profile({ contours: [{ segments: [
{ kind: 'line', x1: -3, y1: -3, x2: 3, y2: -3 },
{ kind: 'line', x1: 3, y1: -3, x2: 3, y2: 3 },
{ kind: 'line', x1: 3, y1: 3, x2: -3, y2: 3 },
{ kind: 'line', x1: -3, y1: 3, x2: -3, y2: -3 },
] }] }), [0, 0, 20])
const body = cad.loft([bottom, top])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `sections` | `Shape[]` | ✅ | — | 有序截面集合（wire 或面；面取其外环） |
| `opts` | `LoftOptions` |  | — | 放样配置（ruled / endPoint / as，`as:'surface'` 复用 `loftShell`，`closed:true` 输出闭合壳体） |

**异步**。Shape 放样体；`as: 'surface'` 时为只含蒙皮壳的 surface/shell（非实体）。

> 基础 op：**occt 与 smlib 两内核都支持**（occt `BRepOffsetAPI_ThruSections`； smlib `loft` / `loftSmooth` / `loftWithOptions`）。截面可为 wire 或面 （面取其外环），至少 2 个；`endPoint` 可做终点退化到点的蒙皮。选项集 = 两内核交集 = `{ ruled, endPoint }` —— `startPoint` 与 `tolerance` 只有 occt 有，用 `cad.loftAdvanced`。默认 `ruled: true` 下，两个平行平面多边形截面走 纯平面直纹构造（侧面全为 `plane`，结果 `meta.metadata['faijs:loftSurfaceTypes']` 记录面型统计），拓扑不匹配/对应边不共面会报 `E_LOFT_PLANAR_RULED_UNSUPPORTED`（不支持纯平面直纹），不静默产出 B 样条面； 含曲线/样条或非平行截面仍走既有内核路径。smlib 链对顶点数不一致的截面（如圆 → 方） 由内核重采样兜底，直接可达。

### 5.23 `loftAdvanced` ✅

放样（完整语义）：按给定顺序在截面之间蒙皮生成体。

```js
const bottom = cad.profile({ contours: [{ segments: [
{ kind: 'line', x1: -5, y1: -5, x2: 5, y2: -5 },
{ kind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 },
{ kind: 'line', x1: 5, y1: 5, x2: -5, y2: 5 },
{ kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },
] }] })
const top = cad.translate(cad.profile({ contours: [{ segments: [
{ kind: 'line', x1: -3, y1: -3, x2: 3, y2: -3 },
{ kind: 'line', x1: 3, y1: -3, x2: 3, y2: 3 },
{ kind: 'line', x1: 3, y1: 3, x2: -3, y2: 3 },
{ kind: 'line', x1: -3, y1: 3, x2: -3, y2: -3 },
] }] }), [0, 0, 20])
const body = cad.loftAdvanced([bottom, top], { endPoint: [0, 0, 30] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `sections` | `Shape[]` | ✅ | — | 有序截面集合（wire 或面；面取其外环） |
| `opts` | `LoftAdvancedOptions` |  | — | 放样完整配置（ruled / startPoint / endPoint / tolerance） |

**异步**。Shape 放样体。

> 平台 op：仅 occt 引擎（BRepOffsetAPI_ThruSections）。截面可为 wire 或面 （面取其外环），至少 2 个；`startPoint` / `endPoint` 可做退化到点的蒙皮； `tolerance` 控制缝合公差。非 occt 引擎执行前报错；brep_mock 不拦截。 基础放样（两内核交集）用 `cad.loft`。不做 `loftAll`（数组产物）。

### 5.24 `mirror` ✅

镜像：返回镜像后的新 Shape（源保留）。

```js
const p = cad.mirror(part0, { normal: [1, 0, 0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `options` | `MirrorOptions` |  | — | { normal?, at? } 镜像面 |

**异步**。Shape 镜像后的新几何。

> BREP-only。keep 语义：不消费输入（薄 override 委托生成 op，行为不变）。

### 5.25 `mirrorJoin` ✅

镜像并融合：原物（replica[0]）+ 沿平面镜像（replica[1]）fuse 成一体。

```js
const p = cad.mirrorJoin(part0, { normal: [1, 0, 0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `options` | `MirrorJoinOptions` |  | — | { normal?, at? } 镜像面法向与面上一点 |

**异步**。Shape fuse 后的几何。

> BREP-only。keep 语义：不消费输入。结果面回投输入面角色，产出 `replica[0|1]/<inner>`。

### 5.26 `offset2d` ✅

2D 轮廓偏置：把平面轮廓（wire 或面）沿其法向等距偏移，产出新的 1D 轮廓。

```js
const c = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true })
const outer = cad.offset2d(c, 2)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `profile` | `Shape` | ✅ | — | 轮廓几何（wire；面取其外环） |
| `delta` | `number` | ✅ | — | 偏置距离（mm） |
| `options` | `Offset2DOptions` |  | — | 偏置配置（joinType） |

**异步**。Shape 1D 偏置轮廓（kind:'curve'）。

> 平台 op：仅 occt 引擎（原生 offsetWire2D，L1 契约无对应成员）。非 occt 引擎执行前报错；brep_mock 不拦截。`delta` 可正可负（正 = 外扩， 负 = 内缩，方向随 contour 走向）；轮廓接受 wire 或面（面取其外环）。

### 5.27 `pattern` ✅

实体级阵列（统一规则入口）。 与草图 `cad.pattern` / `fai.repeated` **同一套规则对象**，向量升到三维。 支持的规则（其余模式显式报错，不猜）： - `{ mode: 'linear', dir?: [x,y,z], count, spacing }` - `{ mode: 'polar', axis?: [x,y,z], count, step?, center? }`（`step` 缺省 2π/count，单位弧度） - `{ mode: 'grid', x: { dir?, count, spacing }, y: { dir?, count?, spacing } }` - `{ mode: 'sites', sites: [[x,y,z], …] }`（三维绝对位置表，实例原点平移到各点） 第三参选项（默认 `{ as: 'fuse' }`，保持原有融合行为与 `replica[k]` 角色表）： - `{ as: 'shapes' }`：返回 `Shape[]`，每份副本独立、不融合、不消费源 `shape`； 常与 `cad.boolean([base], tools, 'subtract')` 组合成一次成组差集。 `cad.pattern` 不接收逐项回调；`sites` 点表可由纯数据箭头 `.map` 生成（如 `angles.map(a => [Math.cos(a) * R, Math.sin(a) * R, 0])`）， 回调内可写白名单同步纯调用（`Math.cos` / `DEGREE` 等），也可写受控块体与简单解构形参， 但禁止 `cad.*` / 用户函数 / 原生方法调用（分别报 `E_CONTROL_FLOW` / `E_VALUE`）。

```js
const ring = cad.pattern(blade, { mode: 'polar', axis: [0, 0, 1], count: 10 })
const mat = cad.pattern(cell, { mode: 'grid', x: { count: 3, spacing: 20 }, y: { count: 2, spacing: 20 } })
const holes = cad.pattern(drill, { mode: 'sites', sites: [[10, 10, 0], [30, 10, 0]] }, { as: 'shapes' })
const plate2 = cad.boolean([plate], holes, 'subtract')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `rule` | `object` | ✅ | — | 阵列规则对象（与草图 pattern 同名同义） |
| `as` | `string` |  | — | 取值 fuse（缺省，融合为单实体）或 shapes（返回独立副本数组） |

**异步**。默认返回融合后的 Shape；`{ as: 'shapes' }` 返回 `Shape[]` 副本数组。

> BREP-only。keep 语义：默认 `as:'fuse'` 由被委托 op 负责（`replica[k]` 命名照旧）； `as:'shapes'` 不融合、不产 `replica[k]` 角色表，源 `shape` 保留，返回的每个副本是独立 Shape。

### 5.28 `pocket` ✅

Shapeable<Shape3D> → Result<T>，brep-op

```js
pocket(shape: Shape, options: PocketOptions): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `options` | `PocketOptions` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/compoundFns.ts#pocketBrep`。

### 5.29 `rectangularPattern` ✅

矩形阵列：按 options（xDir/xCount/xSpacing/yDir/yCount/ySpacing）复制并 fuse。

```js
const p = cad.rectangularPattern(part0, { xDir: [1,0,0], xCount: 3, xSpacing: 20, yDir: [0,1,0], yCount: 2, ySpacing: 15 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `options` | `RectangularPatternOptions` | ✅ | — | 阵列参数 |

**异步**。Shape 所有副本 fused 后的几何。

> BREP-only。keep 语义：不消费输入。结果面回投输入面角色，产出 `replica[ix]/replica[iy]/<inner>`。

### 5.30 `revolve` ✅

旋转成形：把平面轮廓绕轴旋转（兼容生成投影签名）。 **硬约束（实测，2026-11-14）**：截面平面必须**包含**旋转轴。轴垂直于截面平面时 轮廓只是在自身平面里打转，永远扫不出体积——产物 volume=0、包围盒某向厚度=0， 而 `shapeType` 仍报 `'solid'`（所以类型判断抓不住）。此时抛 `E_REVOLVE_ZERO_THICKNESS`。 对照（同一台机器、同一内核）： - 截面在 **XZ**、绕 **Z** 转 182° → volume 7466.74（Pappus 精确值）； - 截面在 **XZ**、绕 **Z** 转 2π → volume 14769.37； - 截面在 **XY**、绕 **Z** 转任何角度 → volume 0（退化）。 `cad.profile({ contours, plane: 'XZ' })` 可在含轴平面构面（法向 -Y），也可用 `cad.rotate(profile, DEGREE(90), { axis: [1, 0, 0] })` 把 XY 轮廓绕 X 轴转 90° 落到 XZ。 起始相位：θ 自 +Y 轴向 +Z 量（与 STEP `AXIS2_PLACEMENT_3D` 的 `atan2(z,y)` 同口径）， 起始母线位于 θ=90°。 **角度单位（2026-12-18 裁定）**：`angle` 是**弧度**，缺省 `2π`。 `|angle| > 2π` 抛 `E_ANGLE_OUT_OF_RANGE`（多整周对 OCCT 无意义）。

```js
// 同一 90° 的两种写法（angle 默认单位是弧度，不是度）：
const p1 = cad.revolve(part0, { axis: [0, 0, 1], axisPoint: [0, 0, 0], angle: Math.PI / 2 })
const p2 = cad.revolve(part0, { axis: [0, 0, 1], axisPoint: [0, 0, 0], angle: DEGREE(90) })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `face` | `Shape` | ✅ | — | 平面轮廓（**所在平面必须含旋转轴**） |
| `options` | `RevolveOptions` |  | — | 旋转轴/点/角度。**angle 是弧度（radians），不是度**（缺省 `2π`；90° 写 `Math.PI / 2` 或 `DEGREE(90)`） |

**异步**。Shape 旋转体（带链根 roleTable：bottom/top/wall:i）。

### 5.31 `roof` ✅

wire → Result(ValidSolid)→solid，brep-op

```js
roof(wire: Shape, options?: RoofOptions): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `wire` | `Shape` | ✅ | 几何输入（Shape） |
| `options` | `RoofOptions` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/roofFns.ts#roofBrep`。

### 5.32 `sectionByPlane` ✅

求实体与无限平面的精确截面（缺省 1D 交线；`as:'faces'` 给平面面可求面积）。 **产物与消费**：缺省产物是 `compound`（内含 `edge` 交线，运行期 kind 由内核解析）， `as:'faces'` 是 `face`。实体输入**不被消费**——求截面不动实体（R6 产物位：产物全是非体积 就不消费输入），`p` 仍是可继续用的实体终端；要那张截面面留在画布上就写 `sec.keep()`。 `as:'faces'` 的面若随后喂给体积型语句，会按 R7 隐式隐藏。

```js
const sec = cad.sectionByPlane(part0, { point: [0,0,5], normal: [0,0,1] })
const area = await cad.area(cad.sectionByPlane(part0, { point: [0,0,5], normal: [0,0,1], as: 'faces' }))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `point` | `Vec3` | ✅ | — | 平面上一点 [x,y,z]（mm） |
| `normal` | `Vec3` | ✅ | — | 平面法向 [x,y,z] |
| `as` | `string` |  | — | 产物档位：'curves'（缺省，1D 交线）| 'faces'（平面面） |

**异步**。Shape 1D 截面曲线；`as:'faces'` 时为平面面。

> 中立 op：L1 sectionByPlane 两引擎同实现。缺省产物是 1D 交线（运行期 kind 由内核 解析为 `wire` / `edge`，全部交线收拢为一个 compound）；`as:'faces'` 把同一批交线穿环成一张平面面 （外环 + 内环作孔），`cad.area(sec)` 即截面面积——不必再自己搭薄板做布尔。 缝面前先判共面，交线离开给定平面超过 1e-6 mm 抛 `E_SECTION_NOT_PLANAR`； 交线不闭合/缝面失败抛 `E_SECTION_FACE_FAILED`。平面不与体相交时显式报错。 A1: 当形状包围盒中心距原点超过 1000 mm 时，自动做坐标归一化（平移到 原点附近计算再平移回去），消除大坐标浮点误差导致的静默失败。

### 5.33 `shell` ✅

抽壳/薄壁：移除指定面并把余下面偏置成等厚薄壁（产物仍是**实体**，不是壳——壳构造走 `cad.sew`）。

```js
const sh = part0.shell({ openFaces: cad.face(part0, "top"), thickness: 2 })
// 尖角过渡 + 向外增厚（occt）：原实体表面成为内壁，外壁外扩 2mm
const shOut = part0.shell({ openFaces: ">Z", thickness: 2, joinType: "intersection", outward: true })
// AI 生成可写 CadQuery 面选择器字符串（"|Z" 法向平行 Z 的面、"top" 命名视图）
const sh2 = part0.shell({ openFaces: "top", thickness: 2 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `openFaces` | `EntityInput` | ✅ | — | 要移除的面：面 EntityRef / face Selection / 面选择器字符串（如 "top"、"|Z"）或它们的数组（空数组 [] = 全封闭薄壁） |
| `thickness` | `number` | ✅ | — | 壁厚（mm，>0；始终为正值） |
| `tolerance` | `number` |  | — | 容差（mm） |
| `joinType` | `'arc'|'intersection'` |  | ，圆角）或 'intersection'（尖角相交）；仅 occt 支持非默认值。type:'arc'|'intersection' required:false | 拐角连接方式：'arc'（ |
| `outward` | `boolean` |  | false 向内）；仅 occt 支持 true。type:boolean required:false | 是否向外偏置（ |

**异步**。Shape 抽壳后的薄壁体（实体）。

> 中立 op：L1 shell 两引擎同实现。`openFaces` 为空数组时生成全封闭薄壁。 **`cad.shell` ≠ 壳构造**：输入实体、产物也是实体（薄壁体）；把面/壳 组装成壳的正门是 `cad.sew`（缝合）。BREP 精度链用面 EntityRef、face Selection 或 CadQuery 面选择器字符串；不接受 1 基数字序号与旧拓扑引用。

### 5.34 `solidFromFaces` ✅

面集一次成型为实体：把一组共享边界的面缝合成一个实体（occt 原生一次构造）。

```js
const solid = cad.solidFromFaces([f0, f1, f2, f3, f4, f5])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `faces` | `Shape[]` | ✅ | — | 面集合（共享边界、构成闭合壳） |
| `tolerance` | `number` |  | occt 1e-6）。type:number required:false | 缝合容差（mm， |

**异步**。Shape 缝合固化后的实体。

> 平台 op：仅 occt 引擎（原生 buildSolidFromFaces，L1 契约无对应成员）。 非 occt 引擎执行前报错；brep_mock 不拦截。中立路径见 `sewAndSolidify`。

### 5.35 `split` ✅

用工具几何切分目标几何（BRepAlgoAPI_Splitter），返回所有碎片组成的几何。

```js
const pieces = cad.split(part0, [part1])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `tools` | `Shape[]` | ✅ | — | 切刀几何（数组） |

**异步**。Shape 切分后的几何（compound of pieces）。

> BREP-only：非 BREP 输入被拒绝。切分产生的截面 / 被切细的侧面 片记 `splinter(#j)` 命名。平台 op：仅 occt 引擎（原生 split）。

### 5.36 `splitByPlane` ✅

沿无限平面把实体切成两半，返回法向正/负两半（具名产物）。

```js
const { positive, negative } = cad.splitByPlane(part0, { point: [0,0,5], normal: [0,0,1] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `point` | `Vec3` | ✅ | — | 平面上一点 [x,y,z]（mm） |
| `normal` | `Vec3` | ✅ | — | 平面法向 [x,y,z] |

**异步**。具名产物 positive/negative。

> 中立 op：L1 splitByPlane 两引擎同实现。产物是具名两半 `{ positive, negative }`（不是数组）；法向正侧 = positive。

### 5.37 `subtract` ✅

布尔差集：第一个为主体，减去其余输入。

```js
const hollow = part0.cut(part1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 参与运算的几何（变量引用，第一个为主体） |
| `unify` | `boolean` |  | false，会丢失面演化/roleTable）。type:boolean required:false | 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（ |

**异步**。Shape part0 减 part1 的差集（第一个为主体）。

> 默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给 fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有错误码，`details.attempts` 记录每一级结果。

### 5.38 `sweepRaw` ✅

扫掠（内核控制面直通）：把 occt `sweepFull` 的完整选项面暴露给脚本。

```js
const path = cad.wire([[0, 0, 0], [0, 0, 50]])
const body = cad.sweepRaw(section, path, { orientation: 'frenet' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `profile` | `Shape` | ✅ | — | 截面几何（wire 或面；面取其外环） |
| `spine` | `Shape` | ✅ | — | 脊柱路径（wire） |
| `opts` | `SweepRawOptions` |  | — | 扫掠完整控制面 |

**异步**。Shape 扫掠体。

> 平台 op：仅 occt 引擎（BRepOffsetAPI_MakePipeShell / simplePipe）。截面接受 wire 或面（面取其外环）；脊柱必须为 wire。非 occt 引擎执行前报错； brep_mock 不拦截。`shellMode` 不暴露（元组产物跨不过单产物边界）。 **这是逃生口，不是主入口**：日常「等截面沿中心线扫出管」用 `cad.sweep` （自动策略 + 落位 + C1–C3 判据）。本 op 不做策略选择，只在脊柱事实的基础 上给默认过渡（G0 → `rightCorner`）—— 给 `orientation` / `up` / `auxSpine` / `curvilinearEquivalence` / `guideContact` / `withContact` / `withCorrection` / `support` / `maxDegree` / `maxSegments` / `law` / `lawLength` / `lawEndFactor` / `tol3d` / `boundTol` / `tolAngular` 任一，即改走 occt 原生 `sweepFull`。`law ≠ 'none'`、`orientation:'auxiliary'`、`auxSpine` 或 `support` 生效时体积恒等式不成立，C1–C3 守卫自动跳过（由调用方负责）。

### 5.39 `thicken` ✅

加厚：把面（或壳）沿法向偏置成等厚实体。

```js
const face = cad.profile({ contours: [{ segments: [
{ kind: 'line', x1: -10, y1: -10, x2: 10, y2: -10 },
{ kind: 'line', x1: 10, y1: -10, x2: 10, y2: 10 },
{ kind: 'line', x1: 10, y1: 10, x2: -10, y2: 10 },
{ kind: 'line', x1: -10, y1: 10, x2: -10, y2: -10 },
] }] })
const solid = cad.thicken(face, 2)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `thickness` | `number` | ✅ | — | 厚度（mm，≠0；正沿法向，负反向） |

**异步**。Shape 加厚后的实体。

> 平台 op：仅 occt 引擎（BRepOffset）。输入为面/壳 Shape（如 cad.profile 产物）； 正厚度沿法向、负厚度反向。非 occt 引擎执行前报错；brep_mock 不拦截。

### 5.40 `twistExtrude` ✅

wire 或带内孔平面 face → Result(Shape3D)，brep-op；angleRad 正=右手、负=左手，normal 模长即挤出高度

```js
twistExtrude(wire: Shape, angleRad: number, center: Vec3, normal: Vec3): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `wire` | `Shape` | ✅ | 几何输入（Shape） |
| `angleRad` | `number` | ✅ | 数值 / 选项参数 |
| `center` | `Vec3` | ✅ | 数值 / 选项参数 |
| `normal` | `Vec3` | ✅ | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `operations`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/sweepFns.ts#twistExtrudeBrep`。
>
> 参数量纲：`angleRad`→`angle`。

### 5.41 `union` ✅

布尔并集：合并所有输入几何（≥2 个输入）。

```js
const joined = part0.join(part1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 参与运算的几何（变量引用，≥2 个） |
| `unify` | `boolean` |  | false，会丢失面演化/roleTable）。type:boolean required:false | 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（ |

**异步**。Shape 所有输入的并集。函数名即操作，输入全是变量引用，可用 `cad.union(a, b, c)` 多输入。

---

## 6. 修复类操作（inputs ≥ 1）

### 6.1 `autoHeal` ✅

整件自动修复（Result<Shape>），brep-op

```js
autoHeal(shape: Shape, options?: AutoHealOptions): { shape: Shape, report }
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `options` | `AutoHealOptions` |  | 数值 / 选项参数 |

**异步**。多产物对象（`shape` 为 Shape 包装位，同对象其余键如诊断原样透传；脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/healingFns.ts#autoHealBrep`。

### 6.2 `defeature` ✅

移除特征面（孔/凸台等），恢复基础形状。

```js
// 面选择器字符串
const base2 = cad.defeature(part0, "|Z")
// 或当前 Shape 上的面实体
const base = cad.defeature(part0, cad.face(part0, 'top'))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `faces` | `EntityInput` | ✅ | — | 要移除的面：面选择器字符串（如 "|Z"）、face EntityRef、Selection 或它们的数组 |

**异步**。Shape 移除特征后的几何。

> 中立 op：L1 defeature 两引擎同实现。仅 BREP 可用。

### 6.3 `fixSelfIntersection` ✅

```js
fixSelfIntersection(shape: Shape): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/healingFns.ts#fixSelfIntersectionBrep`。

### 6.4 `fixShape` ✅

整件修复（Result<Shape>），brep-op

```js
fixShape(shape: Shape): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/healingFns.ts#fixShapeBrep`。

### 6.5 `heal` ✅

faijs 无同名整件修复 → brep-op

```js
heal(shape: Shape, options?: { tolerance?: number }): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `options` | `{ tolerance?: number }` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/healingFns.ts#healBrep`。

### 6.6 `healSolid` ✅

Solid 修复（Result<ValidSolid>），brep-op

```js
healSolid(solid: Shape, options?: { tolerance?: number }): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `solid` | `Shape` | ✅ | 几何输入（Shape） |
| `options` | `{ tolerance?: number }` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`brep-operations/healingFns.ts#healSolidBrep`。

### 6.7 `removeHolesFromFace` ✅

移除面（或实体某面）上的孔。

```js
const plain = cad.removeHolesFromFace(faceWithHoles)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `face` | `Shape` | ✅ | — | 含孔的面几何 |

**异步**。Shape 去孔后的面。

> 中立 op：L1 removeHolesFromFace 两引擎同实现。入参为含孔的面 Shape （L1 形参是面句柄；借入输入 Shape 的 BREP 槽位句柄）。

### 6.8 `reverseShape` ✅

反转壳体朝向（内表面 ↔ 外表面）。

```js
const flipped = cad.reverseShape(sh)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|

**异步**。Shape 朝向反转后的几何。

> **occt-only**（`kernel: 'occt'`，实证收窄）：smlib 实测在 op 级抛 `invalid solid handle: index N is out of bounds`（非输入侧失败）， 故由静态门在执行前拒绝而非等到运行时。产物 `getVolume` 返回**有向**体积 （朝向反转 ⇒ 符号翻转）。仅 BREP 可用。

### 6.9 `sew` ✅

缝合：把一组面/壳沿公共边缝成一张壳。**壳构造的正门**（面/壳集 → 壳的唯一脚本面入口）。

```js
const shellShape = cad.sew([f1, f2, f3], { tolerance: 1e-5 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 面/壳集合 |
| `tolerance` | `number` |  | — | 缝合容差（mm） |

**异步**。Shape 缝合后的壳。

> 中立 op：L1 sew 两引擎同实现。产物是壳（不保证闭合）；要实体用 sewAndSolidify。 组装链定位：`cad.wireFromEdges`（边→线）→ `cad.faceFromWire`（线→面）→ `cad.sew`（面/壳集→壳，本 op）→ `cad.sewAndSolidify` 或 `cad.solidFromFaces` （→实体）。要"由面集一步成实体"直接走 `cad.solidFromFaces`；sew+solidify 则允许先得到中间壳。

### 6.10 `sewAndSolidify` ✅

缝合并固化为实体：缝合后若闭合则生成 solid。

```js
const solid = cad.sewAndSolidify([f1, f2, f3, f4, f5, f6])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 面/壳集合 |
| `tolerance` | `number` |  | — | 缝合容差（mm） |

**异步**。Shape 缝合固化后的实体。

> 中立 op：L1 sewAndSolidify 两引擎同实现。仅 BREP 可用。封闭壳缝合成体时若结果朝向 反向（体积为负）或无效，内部用 ShapeFix_Solid 条件修复并保持外法向朝外；正常结果零额外修复。 无法修复为有效实体时抛 E_SEW_AND_SOLIDIFY_INVALID，不返回伪实体。 `tolerance` 是缝合容差，非自动几何再造。

### 6.11 `simplify` ✅

faijs 无同名整件简化 → brep-op

```js
simplify(shape: Shape): Shape
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/healingFns.ts#simplifyBrep`。

### 6.12 `unifySameDomain` ✅

合并同域面/边（去除被分割成多片的冗余细分）。

```js
const merged = cad.unifySameDomain(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|

**异步**。Shape 合并后的几何。

> 中立 op：L1 unifySameDomain 两引擎同实现。仅 BREP 可用。

### 6.13 `unifySameDomain` ✅

合并同域面/边（去除被分割成多片的冗余细分）。

```js
// 仅合并同域平面（默认）
const merged = cad.unifySameDomain(part0)
// 一次性合并全部曲面类型（平面、圆柱面等同域碎片都合并）
const mergedAll = cad.unifySameDomain(part0, { kinds: 'all' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `kinds` | `string[]|string` |  | ['plane']；可用类型：'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'bspline' | 'bezier' | 'offset' | 'revolution' | 'extrusion' | 'other'；传 'all' 跳过类型限制合并全部同域面。type:string[]|string required:false | 允许合并的面类型数组， |
| `validate` | `boolean` |  | true。type:boolean required:false | 是否校验 isValid， |
| `onInvalid` | `string` |  | 'throw'。type:string required:false | 无效时 'throw' | 'fallback'， |

**异步**。Shape 合并后的几何。

> 中立 op：仅 BREP 可用。默认只允许合并共面（kinds:['plane']）并校验结果 isValid； 圆柱/环面等其他面类型默认不动；`kinds:'all'` 跳过类型面数变化守卫（合并全部曲面类型）。 onInvalid:'fallback' 时返回原形状，否则抛 E_UNIFY_INVALID。

---

## 7. 结构类操作（结构 / 聚合）

### 7.1 `assembly` ⚠️

装配：成员 + 约束。结构语句，无几何输出，成员用变量名引用、实体用 EntityRef / 拓扑引用。 求解内核复用 chain-solver solveConstraints（链式拓扑调度 / DOF / converged / unsupported 诊断）；输出为 per-member 终态变换（每成员一条，恒等位姿不输出）。

```js
let asm1 = cad.assembly({ name: '主轴组件', members: [part0, part1, part2], constraints: [ { type: 'fixed', part: 'part0' }, { type: 'mate', a: { part: 'part0', face: { selector: { kind: 'face', selector: 'top' } } }, b: { part: 'part1', face: { selector: { kind: 'face', selector: 'bottom' } } } }, { type: 'concentric', a: { part: 'part1', face: { selector: { kind: 'face', selector: 'not top and not bottom' } } }, b: { part: 'part2', face: { selector: { kind: 'face', selector: 'not top and not bottom' } } } } ] })
asm1.solve()
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `name` | `string` |  | — | 装配名 |
| `members` | `Shape[]` |  | — | 成员（裸变量引用） |
| `constraints` | `AssemblyConstraint[]` |  | — | 约束数组（遗留 face_mate 形态或上述新形态 { type, a, b }） |
| `more` | `Shape[]` |  | — | 位置参数形态的成员（cad.assembly(a, b, ...)），经 normalizeGroupCall 归入 members |

**同步**。CompoundShape + AssemblyBehavior（含 do_assemble / solve 方法）。

> **保留（不废弃）**：`../3d_editor` 结构 op，声明成员/约束/关节并输出求解后的装配行为；平台无等价约束求解/装配结构 op。**变更其 API 形态必须同步更新 `../3d_editor`**。
>
> 约束类型（a=参考、b=从动，移动 b 去贴合 a）：`mate` 面对面贴合（法向反向+面中心重合，遗留 face_mate 的新名，求解降级为 concentric + 轴编码）；`align` 同向对齐（法向同向+面中心重合）；`coincident` 共面/共点/共线（保留面内 2 个平移 DOF）；`concentric` 轴重合（孔轴配合，圆柱/圆锥面需 hint.axis，直边/圆边需 EdgeHint.axis）；`distance` 定距（mm，带 value）；`angle` 夹角（deg，带 value）；`parallel`/`perpendicular` 平行/垂直（angle 0°/90° 语法糖）；`fixed` 锚定部件（地基）；`fixedPoint`/`fixedAxis`/`fixedRotation` 世界锚定 unary（把成员子实体钉到世界字面点/方向、锁朝向，平移其余 DOF 仍自由，仅 `solver:'global'` 支持）；`face_mate` 为遗留别名（规范化为 mate，新代码不再使用）。
>
> EntityRef 四种形态：`{ part, face: { selector } | { surfaceType?, center, normal } }`、`{ part, edge: { selector } | { axis: { origin, direction } } }`、`{ part, point: [x,y,z] }`、`{ part, faceIndex }`（1 起，仅调试简写）。
>
> 不收敛（实体类型不匹配/环/参考不可达）→ 抛错并带 unsupported 明细；成员名为空串 → 求解前抛错；mesh 快照缺 axis 的圆柱/圆锥面作轴实体 → E_TOPO_NOT_FOUND（绝不静默降级）。`mate`（中心重合）与 `coincident`（只共面）是两种不同语义，不互相映射。
>
> 早期文档/示例曾用 `fixedPartId`/`movingPartId`/`faceRowIndex`/`faceId`/`invalid`——这些键在代码中不存在。真实契约是 `fixedPartName`/`movingPartName` + `fixedFace`/`movingFace`（遗留 face_mate）。`faceId` 字段随 §6.2 移除，不再写入。

### 7.2 `childShapes` ✅

faijs 无顶层 compound 子件列表；FCStd CompoundFilter.items 需要按 childShapes 顺序取件

```js
childShapes(shape: Shape, cumOri?: boolean, cumLoc?: boolean): Shape[]
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `cumOri` | `boolean` |  | 数值 / 选项参数 |
| `cumLoc` | `boolean` |  | 数值 / 选项参数 |

**异步**。Shape 几何产物（脚本面语句边界 unwrap `Result`，err → 语句失败）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`brep-operations/childFns.ts#childShapesBrep`。

### 7.3 `compound` ✅

`cad.compound({ members, name?, dropSubsumed? })` → 几何复合体 Shape（持 OCCT 句柄）。

```js
const c = cad.compound({ members: [part0, part1] })
```

```js
// drop members fully subsumed by a later member (FreeCAD truth mirror)
const c = cad.compound({ members: [pad, pocket, pad001], dropSubsumed: [0, 1, 2] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `members` | `Shape[]` |  | — | 成员数组（Shape 或结构 compound；编译产物 ctx.<var> 引用） |
| `name` | `string` |  | — | 可选名称 |
| `dropSubsumed` | `number[]` |  | — | 可选「吞并删除」参与成员的下标列表（BREP-only） |
| `dedupe` | `boolean` |  | false）：false 保持逐成员出现次数口径（同一顶层句柄在 members 字面重复时，仅为多出的重复成员 materialize 独立 TShape）；true 在构造时按 kernel.isSame 去重成员，所有读出口按唯一 TShape 统计。type:boolean | 可选（ |

**同步**。Shape 几何复合体（brep 路径持句柄，可变换/可导出）。

> 成员经 `params.members` 传入，不是位置参数。与编辑器 `cad.group` 的区别：本 op 产出**几何**复合体（持 OCCT 句柄，可放置/导出），`group` 是结构壳（无句柄）。平台侧不要用 `group`。
>
> `dropSubsumed` 是 FreeCAD truth（`export-fcstd-truth.py` 的 `drop_cumulative_part_design`，经 fcstd-port `freecad-parity.py` 逐条移植）的 内核侧镜像：成员 i（在列表内）被更晚的列表内成员 j 以「逐 solid 体积和 ≥ i 的 ×(1−1e−6) 且 i 的包围盒落在 j 的包围盒内（容差 1e−6·max(1,|b|))」 吞并时，i 从复合体中删除。不在列表内的成员既不被删也不参与吞并（对应 truth 的 `is_pd` 门槛）。典型用途：Body-less PartDesign 链的中间特征 结果是 truth root（减材料步骤永不吞并前一特征），需要按同规则裁剪后 才能与 FreeCAD 场景对齐。

### 7.4 `group` ✅

分组：零约束，保持当前布局。结构语句，无几何输出，成员用变量名引用。

```js
const part0 = cad.box(MM(30), MM(20), MM(10), { pnt: [MM(-15), MM(-10), MM(-5)] })
cad.group({ name: '底板组', members: [part0] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `name` | `string` |  | — | 组名 |
| `members` | `Shape[]` |  | — | 成员（编译产物 ctx.<var> 引用；结构语句里是裸变量引用，非字符串数组） |
| `more` | `Shape[]` |  | — | 位置参数形态的成员（cad.group(a, b, ...)），经 normalizeGroupCall 归入 members |

**同步**。CompoundShape 复合几何（kind='compound'，children 为成员 Shape 引用）。

> **保留（不废弃）**：`../3d_editor` 结构 op，无几何输出，服务画布分组与时间线（零约束、保留成员引用）；平台无等价结构 op。**平台侧需要几何复合体请用 `cad.compound`**（内核 `makeCompound`，持 OCCT 句柄，可变换/可导出）。**变更其 API 形态必须同步更新 `../3d_editor`**。
>
> members 在 .faijs 里是裸变量引用（编译为 ctx.<var>），字符串数组形态的成员名经 keep() 反查兼容历史 IR。

---

## 8. 查询类操作（几何 / 资产引用 / 装配查询）

### 8.1 `area` ✅

```js
(shape: Shape) -> number(面积 mm²)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。number(面积 mm²) —— 纯数据结果（非 Shape）。

> **中立 op**：直连 L1 测量面，无引擎绑定，occt / smlib 上同一份 `.faijs` 都跑。返回纯数字，不产 Shape；需要体积+面积+质心一次取回且接受 occt 独占时用 `cad.inspectMassProps`。
>
> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#area`。

### 8.2 `asset` ✅

查询资产 key 内容为 UTF-8 字符串（SVG 等文本资产）。嵌套调用，供 text/svg 类 op 作资产引用。

```js
const svg = cad.asset('logo_cfg')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `key` | `string` | ✅ | — | 资产 key |

**异步**。Promise<string> 资产内容字符串（UTF-8 解码）。`cad.asset('cfg')` 返回 SVG 等文本资产，可作 svgExtrude 的 svg 参数。

### 8.3 `bboxCenter` ✅

查询几何包围盒中心。

```js
const c = cad.bboxCenter(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `of` | `Shape` | ✅ | — | 目标几何 |

**同步**。Vec3 包围盒中心 [x,y,z]。交互式可编辑（参数量引用）。

### 8.4 `bboxMax` ✅

查询几何包围盒最大角点。

```js
const mx = cad.bboxMax(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `of` | `Shape` | ✅ | — | 目标几何 |

**同步**。Vec3 包围盒最大角点 [x,y,z]。

### 8.5 `bboxMin` ✅

查询几何包围盒最小角点。

```js
const mn = cad.bboxMin(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `of` | `Shape` | ✅ | — | 目标几何 |

**同步**。Vec3 包围盒最小角点 [x,y,z]。

### 8.6 `booleanDiagnose` ✅

api/boolean-diagnose — 只读内存布尔诊断（I-07） 对两个 Shape 做双向布尔差并在内存中给出体积/面积/薄片比/residualBbox/ 源容差摘要与启发式 suspectCause；输入形状不消费、不导出 STEP、不改判定。 与 step-compare 共享 diagnoseBooleanDirections，不复制判定逻辑。

```js
const d = cad.booleanDiagnose(a, b)
console.log(d.aMinusB.volume, d.aMinusB.suspectCause)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapeA` | `Shape` | ✅ | — | 参照形状 |
| `shapeB` | `Shape` | ✅ | — | 对比形状 |
| `options` | `object` |  | — | 可选 `{ booleanVolumeTolerance?, booleanSliverFactor?, booleanPerturbation? }` |

**同步**。object 布尔诊断 `{ volumeA, volumeB, aMinusB, bMinusA, grade, sourceTolerance, withinTolerance, perturbation? }`。

> 输入形状的句柄不被释放；诊断结果仅作解释，不改变 equivalent 判定。

### 8.7 `bounds3D` ✅

```js
(shape: Shape) -> { min: Vec3; max: Vec3 }
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。{ min: Vec3; max: Vec3 } —— 纯数据结果（非 Shape）。

> **中立 op**：直连内核包围盒（不是 mesh 载荷的空盒）。`max - min` 即外形尺寸。
>
> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#bounds3D`。

### 8.8 `centerOfMass` ✅

```js
(shape: Shape) -> BrepVec3(质心 mm)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。BrepVec3(质心 mm) —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#centerOfMass`。

### 8.9 `classifyPointOnFace` ✅

UV 点相对面边界的分类（BRepClass_FaceClassifier）。

```js
const cls = cad.classifyPointOnFace(f, 0.5, 0.5)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `face` | `Shape` | ✅ | — | 被判定的面 |
| `u` | `number` | ✅ | — | U 参数 |
| `v` | `number` | ✅ | — | V 参数 |

**同步**。string 'in' | 'on' | 'out'。

> 平台 op：仅 occt 引擎（原生 classifyPointOnFace）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.10 `compareSections` ✅

比较两份截面的几何等价性。

```js
const report = cad.compareSections(cad.sections(src, opts), cad.sections(reb, opts))
if (report.verdict !== 'EQUAL') console.log(report.worstLevel, report.volumeIntegralDiff)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `a` | `` |  | — | 基准截面集（通常是源件） |
| `b` | `` |  | — | 待比较截面集（通常是重建件） |
| `opts` | `` |  | — | 四项容差与层匹配容差 |

**同步**。对比报告。

> 验收闭环用：面积差（绝对值/相对）、质心漂移、Hausdorff 距离、逐层面积积分差 `volumeIntegralDiff` 四项一起判，`verdict` 取最严的那一项。它属于 `cad`（不变量 I-1：纯 BREP 宿主没有 `cad_mesh` 也要能比两份截面），两份 `SectionSet` 可分别来自 `cad.sections` 与 `cad_mesh.sections`——这正是 STEP 源 vs STL 重建的比法。

### 8.11 `containsPoint` ✅

点是否在实体内（含边界，带容差）。

```js
const inside = cad.containsPoint(box, [1, 1, 1])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被检测的形状（语义上是实体/壳） |
| `point` | `Vec3` | ✅ | — | 待判定点 [x,y,z] |
| `tolerance` | `number` |  | — | 判定容差（模型单位） |

**同步**。boolean 点是否在形状内。

> 平台 op：仅 occt 引擎（原生 containsPoint，L1 契约无对应成员）。 非 occt 引擎执行前报 E_BREP_UNSUPPORTED。坐标收脚本面的 [x,y,z]。

### 8.12 `created` ✅

返回 `shape` 最后一步 op 新生成的指定种类实体（`lineage.generated[kind]`）。

```js
const roundFaces = cad.created(part, 'face')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `` |  | — | BREP Shape 快照 |
| `kind` | `` |  | — | 实体种类（'face' | 'edge' | 'vertex'） |

**同步**。新生实体的 Selection（可空）。

### 8.13 `curveDegreeElevate` ✅

NURBS 曲线升阶：把边/曲线的阶数提升 `elevateBy`（几何不变，表示空间变大）。

```js
const up = cad.curveDegreeElevate(e, 2)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `curve` | `Shape` | ✅ | — | 输入边/曲线 |
| `elevateBy` | `number` | ✅ | — | 升阶量（正整数） |

**同步**。Shape 升阶后的 1D 曲线（kind:'curve'）。

> 平台 op：仅 occt 引擎（原生 curveDegreeElevate）。输入边/曲线。

### 8.14 `curveIsPeriodic` ✅

曲线是否周期（契约只有 `curveIsClosed`，周期性是 occt 原生独有查询）。

```js
const c = cad.circleArc([0,0,0], [0,0,1], 5, 0, 360)
const periodic = cad.curveIsPeriodic(c)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `curve` | `Shape` | ✅ | — | 被查询的边/曲线 |

**同步**。boolean 是否为周期曲线。

> 平台 op：仅 occt 引擎（原生 curveIsPeriodic，L1 无对应成员）。非 occt 引擎 执行前报 E_BREP_UNSUPPORTED。

### 8.15 `curveKnotInsert` ✅

NURBS 曲线插节点：在曲线参数 `knot` 处插入节点 `times` 次（几何不变）。

```js
const refined = cad.curveKnotInsert(e, 0.5, 1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `curve` | `Shape` | ✅ | — | 输入边/曲线 |
| `knot` | `number` | ✅ | — | 目标节点参数 |
| `times` | `number` | ✅ | — | 重复次数（正整数） |

**同步**。Shape 插节点后的 1D 曲线（kind:'curve'）。

> 平台 op：仅 occt 引擎（原生 curveKnotInsert）。knot 是曲线参数（不是长度）。

### 8.16 `curveKnotRemove` ✅

NURBS 曲线去节点：在容差内移除参数 `knot` 处的节点（几何漂移不超过 tolerance）。

```js
const lean = cad.curveKnotRemove(e, 0.5, 1e-4)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `curve` | `Shape` | ✅ | — | 输入边/曲线 |
| `knot` | `number` | ✅ | — | 目标节点参数 |
| `tolerance` | `number` | ✅ | — | 允许的几何漂移（mm，>0） |

**同步**。Shape 去节点后的 1D 曲线（kind:'curve'）。

> 平台 op：仅 occt 引擎（原生 curveKnotRemove）。knot 是曲线参数（不是长度）。

### 8.17 `distanceBetween` ✅

两形状之间的最短距离。

```js
const gap = cad.distanceBetween(box1, box2)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `a` | `Shape` | ✅ | — | 第一个形状 |
| `b` | `Shape` | ✅ | — | 第二个形状 |

**同步**。number 最短距离（模型单位；相交为 0）。

> 平台 op：仅 occt 引擎（原生 distanceBetween，BRepExtrema_DistShapeShape）。 非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.18 `edge` ✅

当前态边单选（selector 缺省/空白时要求全部边中唯一）。 脚本面 `cad.edge` 同时兼容两顶点构造直线边 `cad.edge(v1, v2)` 的调用形式。

```js
const topEdge = cad.edge(part, '>Z and |X')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `` |  | — | BREP Shape 快照 |
| `selector` | `` |  | — | 选择器表达式 |
| `options` | `` |  | — | 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`） |

**同步**。唯一命中的边 EntityRef。

### 8.19 `edgeCount` ✅

```js
(shape: Shape) -> number(边数)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。number(边数) —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#edgeCount`。

### 8.20 `evolution` ✅

查询 Shape 的 lineage 诊断（与库内 `evolutionOf` 同语义）。 非 BREP 抛 E_TOPO_MESH_UNSUPPORTED；无 lineage 记录返回 `op:null, incoming:[], generated` 全 null。

```js
const info = cad.evolution(part)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `` |  | — | 要诊断的 BREP Shape |

**同步**。只读 ShapeEvolution 结构。

### 8.21 `explainSelector` ✅

api/explain-selector — 只读诊断：解释单步选择器为什么选中这些实体 与 `Selection` 共用同一套当前态求值实现，不改变选择语义；不依赖构造历史。 链式查询请用 `shape.faces(sel).edges(sel).explain()` 或 `cad.explainSelection(selection)`。

```js
const diag = cad.explainSelector(part, 'edge', '>>Z[-4]')
// diag.trace.detail.clusters 可见每一簇的 key 与数量
const withGeom = cad.explainSelector(part, 'face', '%BEZIER', { kernel: 'occt' }, { summarize: true })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `of` | `Shape` | ✅ | — | 目标几何（BREP 实体） |
| `kind` | `string` | ✅ | — | 要选择的子实体类型：'face' | 'edge' | 'vertex' |
| `selector` | `string` | ✅ | — | 字符串选择器，如 '>Z[k]' / '>>Z[-1]' / 'top' / '|Z and %PLANE' |
| `options` | `object` |  | — | 可选内核声明（OCCT-only 类型原子须显式传 `{ kernel: 'occt' }`） |
| `explainOptions` | `object` |  | `{ summarize: false }`；传 `{ summarize: true }` 才返回 `selected` 几何摘要）。type:object required:false | 可选摘要投影选项（ |

**同步**。SelectorExplanation 单步选择诊断（候选数、过滤/聚类明细与 trace；默认不投影选中实体几何摘要）。

> 当前态纯几何诊断；mesh 输入主动抛 E_TOPO_MESH_UNSUPPORTED。

### 8.22 `face` ✅

当前态面单选（selector 缺省/空白时要求全部面中唯一）。

```js
const topFace = cad.face(part, 'top')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `` |  | — | BREP Shape 快照 |
| `selector` | `` |  | — | 选择器表达式（如 'top'） |
| `options` | `` |  | — | 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`） |

**同步**。唯一命中的面 EntityRef。

### 8.23 `faceCount` ✅

```js
(shape: Shape) -> number(面数)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。number(面数) —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#faceCount`。

### 8.24 `faceFrame` ✅

Derive a sketch frame from an existing planar face. The origin is the face center and the normal follows the face normal. When `xAxis` is given it is projected onto the face plane; if it is parallel to the face normal, `E_FACE_FRAME_XAXIS_PARALLEL` is thrown. With `flip:true` the normal is reversed and `yAxis` is recomputed right-handed.

```js
const frame = cad.faceFrame({ on: part0, face: '>Z' })
const hole = cad.beginSketch(frame).circle(5, { hole: true }).extrude({ length: -20, combine: 'cut', baseFeature: part0 })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `on` | `Shape` | ✅ | — | 宿主形状 |
| `face` | `EntityRef|Selection|string` | ✅ | — | 面 EntityRef、单元素 face Selection 或面选择器字符串（如 ">Z"） |
| `xAxis` | `[x,y,z]` |  | — | 希望的面内 X 方向参考（投影到面平面）；缺省自动取与法向不平行的世界轴 |
| `flip` | `boolean` |  | — | true 时反转法向并按右手系重算 yAxis |

**同步**。PlaneFrame 草图坐标系纯数据 `{ origin, normal, xAxis, yAxis }`（可直接交给 beginSketch）。

### 8.25 `faceNormal` ✅

查询面上某点（锚点）的法向。

```js
const n = cad.faceNormal(part0, [0, 0, 5])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `of` | `Shape` | ✅ | — | 目标几何（编译产物 ctx.<var> 引用） |
| `anchor` | `[x,y,z]` |  | — | 锚点（几何反查兜底） |
| `ordinal` | `number` |  | — | 面序号（BREP 拓扑引用优先） |

**同步**。Vec3 面上锚点处的法向 [x,y,z]。

### 8.26 `formatGeneralNote` ✅

通用注释的完整显示文本（多行，以 `\n` 连接）。 例：`'技术要求\n1. 未注倒角 C0.3\n2. 未注公差按 GB/T 1804-m'`。

```js
const text = cad.formatGeneralNote(cad.pmiGeneralNotes(part0)[0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `item` | `PmiGeneralNote` | ✅ | — | the general note. |

**同步**。string 多行显示文本。

### 8.27 `formatThreadHole` ✅

螺纹孔标注的完整显示文本——**底孔 + 螺纹一起呈现**。 例： - 攻丝孔：`'4×M6-6H ↓14（底孔 Φ5 ↓16，攻丝）'` - 无公差等级：`'M6 ↓14（底孔 Φ5 ↓16，攻丝）'` - 建模螺纹：`'M6 ↓14（实体螺纹）'`

```js
const text = cad.formatThreadHole(cad.pmiThreads(part0)[0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `item` | `PmiThreadHole` | ✅ | — | the thread-hole annotation. |

**同步**。string 单行显示文本。

### 8.28 `inertia` ✅

绕质心的惯性矩阵（row-major 3×3，长度 9；对称：[1]==[3]、[2]==[6]、[5]==[7]）。

```js
const m = cad.inertia(box)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被测量的形状 |

**同步**。number[] row-major 3×3 惯性矩阵。

> 平台 op：仅 occt 引擎（原生 getInertia）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.29 `inspectMassProps` ✅

occt 独占诊断（绕轴惯性矩/主轴，中立面没有）→ inspect* 命名进脚本面（§7 待裁决 4）

```js
(shape: Shape) -> { volume, area, centerOfMass }（core）
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 目标实体（体积/质心/惯量/主轴） |

**同步**。{ volume: number; area: number; centerOfMass: { x: number; y: number; z: number } } —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> **平台限定**：kernel = `occt`（缺能力时执行前静态报错，不回退）。
>
> 实现：`measurement/measureFns.js#measureVolumeProps`。

### 8.30 `inverseKinematics` ✅

`cad.inverseKinematics({ joints, endEffector, target, options? })` — damped-least-squares IK：求使末端到达 target 的关节值。关节范围在每个迭代 clamp；不可达目标返回 converged:false 与最优配置。纯函数，无副作用。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `p` | `InverseKinematicsParams` | ✅ | — | IK 查询参数 |

**同步**。IKResult 关节值 + 收敛诊断（converged / iterations / error）。

> 纯函数：输入输出都是纯数据，不产 Shape、不依赖引擎；装配面契约见 `docs/api-contract.md` §12。

### 8.31 `isCompound` ✅

形状是否为复合体（compound）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被判别的形状 |

**同步**。boolean 是否为复合体。

> 平台 op：仅 occt 引擎（原生 isCompound）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.32 `isCompSolid` ✅

形状是否为组合实体（comp-solid）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被判别的形状 |

**同步**。boolean 是否为组合实体。

> 平台 op：仅 occt 引擎（原生 isCompSolid）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.33 `isEdge` ✅

形状是否为边（edge）。

```js
const e = cad.makeLineEdge([0,0,0],[1,0,0])
const yes = cad.isEdge(e)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被判别的形状 |

**同步**。boolean 是否为边。

> 平台 op：仅 occt 引擎（原生 isEdge）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.34 `isEqual` ✅

两个形状是否为同一几何实体（occt 原生 `isEqual` 语义）。 occt 的 `IsEqual` 当且仅当两形状共享同一 `TShape` 且 `Location`/`Orientation` 相同时返回 true——即「同一几何实体」，不是「几何内容相同但独立构造」。因此两个 几何相同但各自 `makeBox` 出来的形状会返回 false；要比较「内容相同」需另走几何 比较（非本 op 职责）。区别于 `isSame`（同一句柄引用）。

```js
const same = cad.isEqual(part0, part0)   // true（同一手柄）
const diff = cad.isEqual(part0, part1)   // 独立构造的相同几何 → false
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `a` | `Shape` | ✅ | — | 第一个形状 |
| `b` | `Shape` | ✅ | — | 第二个形状 |

**同步**。boolean 是否为同一几何实体。

> 平台 op：仅 occt 引擎（原生 isEqual，L1 无对应成员）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.35 `isFace` ✅

形状是否为面（face）。

```js
const f = cad.makeFace(wire)
const yes = cad.isFace(f)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被判别的形状 |

**同步**。boolean 是否为面。

> 平台 op：仅 occt 引擎（原生 isFace）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.36 `isSameShape` ✅

两整件同构比较（纯数据），query

```js
isSameShape(a: Shape, b: Shape): boolean（core）
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `a` | `Shape` | ✅ | 第一个被比较形状 |
| `b` | `Shape` | ✅ | 第二个被比较形状 |

**同步**。boolean —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`core:brep-operations#isSameShape`。

### 8.37 `isShell` ✅

形状是否为壳（shell）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被判别的形状 |

**同步**。boolean 是否为壳。

> 平台 op：仅 occt 引擎（原生 isShell）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.38 `isSolid` ✅

```js
(shape: Shape) -> boolean(是否实体)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。boolean(是否实体) —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#isSolid`。

### 8.39 `isValid` ✅

整件合法性检查（Shape → boolean 纯数据），query

```js
isValid(shape: Shape): boolean（core）
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。boolean —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `topology`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`core:brep-operations#isValid`。

### 8.40 `isVertex` ✅

形状是否为顶点（vertex）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被判别的形状 |

**同步**。boolean 是否为顶点。

> 平台 op：仅 occt 引擎（原生 isVertex）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.41 `isWire` ✅

形状是否为线（wire）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被判别的形状 |

**同步**。boolean 是否为线。

> 平台 op：仅 occt 引擎（原生 isWire）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.42 `iterShapes` ✅

遍历全部子形状（递归展平，返回 Shape[]）。

```js
const subs = cad.iterShapes(box)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被遍历的形状 |

**同步**。Shape[] 子形状列表（vertex/edge/wire 形态为 curve）。

> 平台 op：仅 occt 引擎（原生 iterShapes；L1 契约的 getSubShapes 只按类型单层取）。 非 occt 引擎执行前报 E_BREP_UNSUPPORTED。 返回 Shape 数组（非单个 Shape）⇒ 普通函数形态，与 shape-type 同口径。

### 8.43 `jointTrajectory` ✅

`cad.jointTrajectory({ joints, from, to, steps })` — 关节空间直线路径采样。 产出 steps+1 个采样（含两端点）；joints 缺省值在两端取存储值。 无 endEffector 参数（关节空间插值，不追踪端点）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `p` | `JointTrajectoryParams` | ✅ | — | 轨迹查询参数 |

**同步**。FaijsTrajectorySample[] 采样序列（steps+1 个，含两端点）。

> 纯函数：输入输出都是纯数据，不产 Shape、不依赖引擎；装配面契约见 `docs/api-contract.md` §12。

### 8.44 `length` ✅

```js
(shape: Shape) -> number(长度 mm)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。number(长度 mm) —— 纯数据结果（非 Shape）。

> **中立 op**：直连 L1 测量面，无引擎绑定，occt / smlib 上同一份 `.faijs` 都跑（线/边长度）。返回纯数字，不产 Shape。
>
> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#length`。

### 8.45 `linearCenterOfMass` ✅

线性质心（按边长加权的质心；wire/edge 用它与体积质心区分）。

```js
const c = cad.linearCenterOfMass(wire)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被测量的形状 |

**同步**。Vec3 线性质心坐标 [x,y,z]。

> 平台 op：仅 occt 引擎（原生 getLinearCenterOfMass）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。返回脚本面的 [x,y,z]（非 occt 的 {x,y,z} 对象）。 **仅用于 wire/edge**：这是线框质心（按边长加权），实体上误差巨大； 实体请用 `cad.volumeCenterOfMass`。

### 8.46 `mechanismDOF` ✅

`cad.mechanismDOF({ joints })` — 开链机构自由度 = 各 joint DOF 数之和 （revolute/prismatic 各 1；串联两 revolute = 2）。纯函数，无副作用。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `p` | `MechanismDOFParams` | ✅ | — | 自由度查询参数 |

**同步**。number 机构总自由度。

> 纯函数：输入输出都是纯数据，不产 Shape、不依赖引擎；装配面契约见 `docs/api-contract.md` §12。

### 8.47 `outerWire` ✅

取面的外环（outer wire）：面上边界中最大的闭合 wire，1D 产物。

```js
const ow = cad.outerWire(face0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `face` | `Shape` | ✅ | — | 输入面 |

**同步**。Shape 面的外环（1D `wire`）。

> 平台 op：仅 occt 引擎（原生 outerWire）。产物是 1D `wire`，**永不被消费**（2D 产物， R6）；喂进体积型语句后按 R7 隐式隐藏。

### 8.48 `planeFrame` ✅

Resolve a plane specification into pure data (no geometry created). Accepts a named plane string, `{ plane, origin?, offset? }` (legacy `{ name }` also accepted), or an explicit `{ origin, normal, xAxis? }` frame. `offset` shifts the origin along the plane's positive normal (mm).

```js
const f = cad.planeFrame({ plane: 'XZ', offset: 5 })
// origin=(0,-5,0), normal=(0,-1,0), xAxis=(1,0,0), yAxis=(0,0,1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `plane` | `string|PlaneSpec` | ✅ | — | 平面名（'XY'/'XZ'/'ZX'…）或 PlaneSpec `{ plane, origin?, offset? }` / `{ origin, normal, xAxis? }` |

**同步**。PlaneFrame 草图坐标系纯数据 `{ origin, normal, xAxis, yAxis }`（数组形式，可直接交给 beginSketch）。

### 8.49 `pmiDatums` ✅

Query datum identifier → datum mapping.

```js
const datums = cad.pmiDatums(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | the shape to query. |

**同步**。Record<string, PmiDatum> — datum identifier → datum.

### 8.50 `pmiGeneralNotes` ✅

查询通用注释（整张图 / 整个零件适用；编号条目块或单条无编号要求）。 便捷封装：等价 `pmiItems(shape, { kind: 'generalNote' })`，但返回精确类型。 这类条目无 `target` / `anchor`，渲染时进图纸的通用注释区，不参与视图归属打分。

```js
const blocks = cad.pmiGeneralNotes(part0)
console.log(cad.formatGeneralNote(blocks[0]))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | the shape to query. |

**同步**。PmiGeneralNote[] — 该零件上的全部通用注释。

### 8.51 `pmiGeneralSurfaceTextures` ✅

查询图样统一标注的表面结构（无拓扑目标，程序写入）。 便捷封装：等价 `pmiItems(shape, { kind: 'generalSurfaceTexture' })`。

```js
const textures = cad.pmiGeneralSurfaceTextures(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | the shape to query. |

**同步**。PmiGeneralSurfaceTexture[] — 该零件上的全部全局表面结构标注。

### 8.52 `pmiItems` ✅

Query PMI annotations on a shape, optionally filtered by kind or target type.

```js
const dims = cad.pmiItems(part0, { kind: 'dimension' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | the shape to query. |
| `filter` | `object` |  | — | optional filter. |

**同步**。PmiItem[] — matching PMI annotations.

### 8.53 `pmiLocalSurfaceTextures` ✅

查询贴在具体面上的表面结构（AI 在 model 阶段写入）。 便捷封装：等价 `pmiItems(shape, { kind: 'localSurfaceTexture' })`。

```js
const textures = cad.pmiLocalSurfaceTextures(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | the shape to query. |

**同步**。PmiLocalSurfaceTexture[] — 该零件上的全部局部表面结构标注。

### 8.54 `pmiOn` ✅

Query all PMI annotations attached to a specific EntityRef.

```js
const annos = cad.pmiOn(part0, cad.select(part0, { kind: 'face', selector: '>Z' }))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | the shape to query. |
| `ref` | `EntityRef` | ✅ | — | the topology reference (face/edge/vertex). |

**同步**。PmiItem[] — annotations attached to the given EntityRef.

### 8.55 `pmiThreads` ✅

查询螺纹孔标注（含底孔几何 + 后加工攻丝两组信息）。 便捷封装：等价 `pmiItems(shape, { kind: 'threadHole' })`，但返回精确类型。

```js
const taps = cad.pmiThreads(part0)
console.log(cad.formatThreadHole(taps[0]))  // 'M6-6H ↓14（底孔 Φ5 ↓16，攻丝）'
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | the shape to query. |

**同步**。PmiThreadHole[] — 该零件上的全部螺纹孔标注。

### 8.56 `projectPointOnEdge` ✅

点到边的最近点（含该处切向与参数）。

```js
const hit = cad.projectPointOnEdge(e, [3, 4, 0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `edge` | `Shape` | ✅ | — | 被投影的边 |
| `point` | `Vec3` | ✅ | — | 待投影点 [x,y,z] |

**同步**。object { point: Vec3; tangent: Vec3; parameter: number }。

> 平台 op：仅 occt 引擎（原生 projectPointOnEdge）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。返回体里的 point/tangent 是脚本面的 [x,y,z]。

### 8.57 `projectPointOnFace` ✅

点到面的最近点（三维坐标）。

```js
const p = cad.projectPointOnFace(f, [3, 4, 5])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `face` | `Shape` | ✅ | — | 被投影的面 |
| `point` | `Vec3` | ✅ | — | 待投影点 [x,y,z] |

**同步**。Vec3 面上的最近点 [x,y,z]。

> 平台 op：仅 occt 引擎（原生 projectPointOnFace）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。要 UV 参数用 `uvFromPoint`。

### 8.58 `projectSheet` ✅

多视图投影图纸 → 组合 SVG 字符串（纯数据，不消费/修改 shape）。

```js
const sheet = cad.projectSheet(part0, ['front', 'top', 'right', 'iso'])
const sheet = cad.projectSheet(part0, [{ view: 'front', label: '主视图' }], { cols: 2, gap: 40, labels: true })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 目标几何（必须有 BREP 槽；mesh-only 抛 E_BREP_ONLY_INPUT） |
| `views` | `(string|{view,label?})[]` | ✅ | — | 视图列表：视图规格字符串，或 { view, label? } 对象（方向对象自动生成 x,y,z 标签） |
| `cols` | `number` |  | 2 | 网格列数 |
| `gap` | `number` |  | — | 格间距（模型单位；缺省 = 最大视图高度 × 0.12） |
| `padding` | `number` |  | — | 图纸外留白（模型单位；缺省 = 最大视图高度 × 0.12） |
| `labels` | `boolean` |  | true | 是否渲染 <text> 标签 |
| `labelFontSize` | `number` |  | — | 标签字号（模型单位；缺省 = 最大视图高度 × 0.07） |
| `pmi` | `boolean|object` |  | true | PMI 图层：每条标注**只在一个视图里出现**（自动挑最看得清该特征的视图，见 assignPmiToViews），各视图独立 <g> 图层、自动摆放；全局注释块整张图纸只画一次、位于右下角。true/缺省自动渲染，false 关闭 |

**同步**。SVG 字符串（嵌套 <svg x y width height viewBox preserveAspectRatio> + <text> 标签）。空列表返回空 SVG 不抛错。

### 8.59 `projectView` ✅

单视图投影 → SVG 线稿字符串（纯数据，不消费/修改 shape）。

```js
const svg = cad.projectView(part0, 'front')
const svg = cad.projectView(part0, 'iso', { strokeWidth: 1, dash: '4,4', hiddenOpacity: 0.6 })
const svg = cad.projectView(part0, 'front', { pmi: { fontSize: 9, showHiddenTargets: false } })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 目标几何（必须有 BREP 槽；mesh-only 抛 E_BREP_ONLY_INPUT） |
| `view` | `string|{dir,xAxis?}` | ✅ | — | 视图规格（同 viewCamera：标准视图名 / iso / 轴对平面 / 方向对象） |
| `strokeWidth` | `number` |  | 1 | 可见线宽（stroke-width） |
| `dash` | `string` |  | '4,4' | 隐藏线虚线样式（stroke-dasharray） |
| `hiddenOpacity` | `number` |  | 0.6 | 隐藏线透明度 |
| `margin` | `number` |  | 1 | viewBox 外扩边距 |
| `width` | `number` |  | — | 输出宽度（缺省 = viewBox 宽度） |
| `height` | `number` |  | — | 输出高度（缺省 = viewBox 高度） |
| `curveTolerance` | `number` |  | 0.001 | SVG 近似容差（mm，仅作用于 SVG 无法精确表达的曲线） |
| `pmi` | `boolean|object` |  | true | PMI 图层：true/缺省自动渲染 shape 上的 PMI 标注（独立 <g> 图层，自动摆放），false 关闭，对象可定制字号/颜色/背面标注/全局块 |

**同步**。SVG 字符串（<svg viewBox="…"> + 可见实线 <path> + 隐藏虚线 <path>）。直线/圆/椭圆/多项式 Bezier 精确输出（L/Q/C/A），SVG 不支持的曲线按 curveTolerance 近似。裸调用 cad.projectView(part0, 'front') 不消费 part0，part 仍留在 canvas。

### 8.60 `reverseSurfaceU` ✅

反转面的 U 参数方向（occt `Geom_Surface::UReverse` 语义）：返回新面代理， 其曲面是原曲面的 U 反转版（拓扑不变，UV 求值随之镜像）。

```js
const flipped = cad.reverseSurfaceU(f)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `face` | `Shape` | ✅ | — | 输入面 |

**同步**。Shape U 反转后的面。

> 平台 op：仅 occt 引擎（原生 reverseSurfaceU）。输入面。

### 8.61 `sections` ✅

求 BREP 实体与一族平行平面的截面（逐层扫描，产物是纯数据）。 每层：内核求交 → 穿环 → 归一到 `(u, v)` 2D → 分类外环/孔 → 面积。 `area` 优先取内核精确值（缝面后 `getSurfaceArea`）；缝面失败时退回折线多边形面积 并置 `areaExact: false`，**不中断整批扫描**。

```js
const sec = cad.sections(part, { plane: { axis: 'z' }, levels: { from: 0, to: 4, step: 0.05 } })
const json = cad.sectionsToJson(sec, { fields: 'areas' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 目标实体（必须有 BREP 句柄；mesh-only 形状报 `E_SECTIONS_BAD_INPUT`） |
| `plane` | `object` |  | — | 平面：`{ axis: 'z' }`（缺省）或 `{ point, normal }`，二选一 |
| `levels` | `object` | ✅ | — | 层规格：数 n（等分包围盒）| 显式数组 | `{ from, to, step }` | `{ from, to, count }` |
| `digits` | `number` |  | — | `pts` 的小数位（缺省 4）；`area` 不受影响 |
| `minArea` | `number` |  | — | 丢弃面积绝对值小于该值的碎屑环（缺省 0） |
| `tol` | `number` |  | — | 交线离散弦高容差 mm（缺省 1e-3） |
| `autoOffset` | `number` |  | — | 退化层自动沿法向 ±ε 微偏移重试：`true` 用缺省 1e-3 mm，或给正数 ε |

**同步**。SectionSet 纯数据：`{ v, unit, plane, tol, levels[] }`。

> 与 `cad_mesh.sections` 同名、同参、同产物：BREP 源走本 op，STL/3MF 网格源走 `cad_mesh.sections`。`levels` 超出包围盒不报错，给空层（`area: 0, rings: []`，`status: 'empty'`）—— "扫一片过去"里没有交点本身就是观测值。每层新增 `status`: `compared`（正常）/ `empty`（平面与包围盒不相交）/ `degenerate`（平面在包围盒内但交线退化：空交线/相切/开链/零面积，带 `diagnostics` 端点与候选偏移）/ `error`（单层异常不中断扫描）。`autoOffset: true | ε` 时退化层沿法向 ±ε 重试，命中后 `at` 保留请求层位、 `sampledOffset` 写回实际偏移。`pts` 是 `(u, v)` 平面坐标（`u × v = n`）， 量长度请用平面内两点距离，不是 3D 距离；`area` 优先取内核精确值，缝面失败才退回 折线面积并标 `areaExact: false`。孔环 `parent` 指向前面的外环下标。

### 8.62 `sectionsToJson` ✅

把 `SectionSet` 序列化成 JSON 字符串。

```js
const areas = cad.sectionsToJson(sec, { fields: 'areas' })
const full = cad.sectionsToJson(sec)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `set` | `` |  | — | `cad.sections` / `cad_mesh.sections` 的产物 |
| `opts` | `` |  | — | 档位、层子集、再量化位数、缩进 |

**同步**。JSON 字符串（宿主的 `--save 名字=路径` 可直接落盘）。

> 这是 `SectionSet` 的**唯一导出通道**：产物是字符串，宿主的运行器直接落盘 （如 faijs-step 的 `fai_run.mjs scan.faijs --save json=out/sections.json`；本仓 `faijs` CLI 没有 `--save`），不需要新增文件 IO op，也不受 `scriptExportPolicy: 'noop'` 门禁。`fields: 'areas'` 只出 A(z) 表（几十 KB）， 要拿去和 Python 的测量结果比对就用这档；`fields: 'segments'` 只出每环精确段 （line/arc/other，不带 `pts`，弧角为度）；`fields: 'all'` 两者都带。环没有精确段时 不输出 `segments` 字段。

### 8.63 `select` ✅

按 `{ kind, selector }` 在当前 Shape 上通用求值；0 匹配返回空 Selection（不抛错）。

```js
const top = cad.select(part, { kind: 'face', selector: 'top' }).unique()
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `` |  | — | BREP Shape 快照 |
| `spec` | `` |  | — | 选择器描述 `{ kind, selector }`（selector 必须是字符串，`''` 表示全部） |
| `options` | `` |  | — | 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`） |

**同步**。当前态 Selection。

### 8.64 `selectionGeometry` ✅

Project per-entity geometry for a Selection or EntityRef[]. Center and direction come from direct kernel handle queries (same projection as `explain({ summarize: true })`); default fields are `center` and `direction`.

```js
const geom = cad.selectionGeometry(cad.faces(part, '>Z'))
// geom[0].center / geom[0].direction
const measured = cad.selectionGeometry(sel, { fields: ['area', 'hash'] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `sel` | `Selection|EntityRef[]` | ✅ | — | Selection 或同一 Shape 的 EntityRef 数组 |
| `options` | `object` |  | `['center', 'direction']`）。type:object required:false | 可选字段投影（ |

**同步**。SelectionGeometryItem[] 选中实体的几何投影（按 ordinal 升序去重）。

> mesh 形状抛 E_TOPO_MESH_UNSUPPORTED；非法输入或 options 抛 E_SELECTION_BAD_INPUT；ordinal 越界抛 E_ENTITY_STALE。

### 8.65 `shapeType` ✅

```js
(shape: Shape) -> string(solid/face/edge/wire/compound)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。string(solid/face/edge/wire/compound) —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#shapeType`。

### 8.66 `sharedEdge` ✅

求同一当前 Shape 快照上两张面的唯一公共棱边 EntityRef。

```js
const e = cad.sharedEdge(cad.face(base, 'front'), cad.face(base, 'right'))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `faceA` | `` |  | — | 面 EntityRef（shape 为 owner 快照） |
| `faceB` | `` |  | — | 面 EntityRef（必须与 faceA 同一 shape 对象） |

**同步**。唯一共享边的 EntityRef（kind:'edge'）。

### 8.67 `sharedEdges` ✅

求两组面之间笛卡尔积（排除 a === b）的所有公共边并集 Selection（可空）。

```js
const shared = cad.sharedEdges(cad.faces(base, '|Z'), cad.faces(base, '|X'))
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `faceA` | `` |  | — | 面 EntityRef 或 face Selection |
| `faceB` | `` |  | — | 面 EntityRef 或 face Selection（与 faceA 同一 Shape 快照） |

**同步**。共享边 Selection（owner 为该共同 shape，kind:'edge'）。

### 8.68 `stepPlacements` ✅

api/step-placements — 只读读取 import_step 装配成员放置元数据（I-08） 内核句柄已是世界坐标；本函数只回读 `faijs:assemblyMembers` 元数据，不做 任何坐标变换、不消费形状。无装配元数据时返回空数组。

```js
const placements = cad.stepPlacements(imported)
console.log(placements[0]?.location)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | `import_step` 产出的 Shape |

**同步**。object[] 每项 `{ name, path?, location: number[12] | null }`；`location` 为 3×4 行主序 `[r00,r01,r02,tx,r10,r11,r12,ty,r20,r21,r22,tz]`。

> 只读元数据；内核几何/faceDetails/edgeDetails 已经是世界坐标，切勿再把 `location` 乘到它们上面。

### 8.69 `subShapeCount` ✅

子形状计数（不物化逐个子形状句柄）。

```js
const n = cad.subShapeCount(box, 'face')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被统计的形状 |
| `type` | `string` | ✅ | — | 子形状类型（vertex/edge/wire/face/shell/solid） |

**同步**。number 该类子形状的个数。

> 平台 op：仅 occt 引擎（原生 subShapeCount；L1 契约只有 getSubShapes， 计数能力是 occt 独有）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.70 `uvFromPoint` ✅

三维点 → 面的 UV 参数。

```js
const { u, v } = cad.uvFromPoint(f, [1, 2, 0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `face` | `Shape` | ✅ | — | 目标面 |
| `point` | `Vec3` | ✅ | — | 三维点 [x,y,z] |

**同步**。object { u: number; v: number }。

> 平台 op：仅 occt 引擎（原生 uvFromPoint）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 8.71 `vertex` ✅

当前态顶点单选（selector 缺省/空白时要求全部顶点中唯一）。

```js
const v = cad.vertex(part, '>Z and >X')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `` |  | — | BREP Shape 快照 |
| `selector` | `` |  | — | 选择器表达式 |
| `options` | `` |  | — | 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`） |

**同步**。唯一命中的顶点 EntityRef。

### 8.72 `vertexCount` ✅

```js
(shape: Shape) -> number(顶点数)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。number(顶点数) —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#vertexCount`。

### 8.73 `vertexPosition` ✅

顶点坐标。

```js
const p = cad.vertexPosition(v)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `vertex` | `Shape` | ✅ | — | 顶点形状 |

**同步**。Vec3 顶点坐标 [x,y,z]。

> 平台 op：仅 occt 引擎（原生 vertexPosition）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。返回脚本面的 [x,y,z]。

### 8.74 `viewCamera` ✅

解析视图规格为投影相机（纯数据，无 Shape 输入；不消费任何几何）。

```js
const cam = cad.viewCamera('iso')
const cam = cad.viewCamera({ dir: [1, -1, 1] })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `view` | `string|{dir,xAxis?}` | ✅ | — | 视图规格：标准视图名（front/back/top/bottom/left/right/iso（=isometric）/XY/XZ/YZ/YX/ZX/ZY）或方向对象 |

**同步**。{ direction, xAxis? } 归一化方向向量（iso = (1,-1,1)/√3，与 FreeCAD/OCCT 惯例一致）。未知视图名抛错；零方向向量抛错。用于 3d_editor 侧三轴相机渲染（mesh/SDF 形状的截图通道）。

### 8.75 `volume` ✅

```js
(shape: Shape) -> number(体积 mm³)
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |

**同步**。number(体积 mm³) —— 纯数据结果（非 Shape）。

> **中立 op**：直连 L1 测量面，无引擎绑定，occt / smlib 上同一份 `.faijs` 都跑。返回纯数字，不产 Shape；需要体积+面积+质心一次取回且接受 occt 独占时用 `cad.inspectMassProps`。
>
> 自动派生自 `api/surface/arg-spec.ts`（module `measurement`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`measurement/index.js#volume`。

---

## 9. 测量类操作（inputs ≥ 1）

### 9.1 `approximateEdge` ✅

按容差把选定边近似为解析直线/圆弧；超差返回 `fitted:'none'` 并提示保留 B 样条。 只读、纯数据返回。采样沿曲线参数域 [a, b] 均匀取点（`sampleCount` 缺省 65）， 先试直线再试圆（Kåsa 代数圆拟合 + 最小二乘平面）。结果恒带 `approximate: true` 与实测偏差，不冒充精确原件。角度字段为弧度。

```js
const fit = cad.approximateEdge(part0, 3, { maxDeviation: 0.01 })
if (fit.fitted === 'circle' && fit.withinTolerance) console.log(fit.circle?.radius)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 含目标边的形状 |
| `index` | `number` | ✅ | — | 目标边下标（`cad.edgeDetails` 的 index） |
| `options` | `object` |  | — | `{ maxDeviation?: number; sampleCount?: number }` |

**同步**。object `{ approximate: true, target: 'edge', index, curveKind, fitted, line?, circle?, maxDeviation, tolerance, sampleCount, withinTolerance, keepBspline, attempts? }`。

> 命名避开已废弃的 `cad.approximateCurve`（点列拟合 B 样条）；本函数方向相反。

### 9.2 `approximateFace` ✅

按容差把选定面近似为解析平面/圆柱；超差返回 `fitted:'none'` 并提示保留 B 样条。 只读、纯数据返回。在面 UV 参数域均匀采样 `sampleCount × sampleCount` 个点并取 表面法向（`sampleCount` 缺省 17）：先拟合平面（点云 PCA），超差再拟合圆柱（法向 PCA 定轴 + 轴向投影 Kåsa 圆拟合）。结果恒带 `approximate: true` 与实测偏差，不冒充 精确原件。

```js
const fit = cad.approximateFace(part0, 2, { maxDeviation: 0.01 })
if (fit.fitted === 'cylinder' && fit.withinTolerance) console.log(fit.cylinder?.radius)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 含目标面的形状 |
| `index` | `number` | ✅ | — | 目标面下标（`cad.faceDetails` 的 index） |
| `options` | `object` |  | — | `{ maxDeviation?: number; sampleCount?: number }` |

**同步**。object `{ approximate: true, target: 'face', index, surfaceType, fitted, plane?, cylinder?, maxDeviation, tolerance, sampleCount, withinTolerance, keepBspline, attempts? }`。

### 9.3 `edgeDetails` ✅

逐边内省：返回每条边的曲线类型、参数域与解析曲线参数等明细。 按需调用（大件全量遍历有开销）。只读操作，不改形状。所有 BREP 引擎可用。 引擎不支持精确曲线参数（无 L1 `curveData`）时 `curve` 为 undefined（降级而非抛错）。 `p1`/`p2` 是曲线参数 `a`/`b` 处的点（与内核 `curvePointAtParam` 一致），`a`/`b` 及 `curve.first`/`curve.last` 为内核原生参数（圆锥曲线为弧度；乘 `RADIAN` 得度）。

```js
const edges = cad.edgeDetails(part0)
edges.filter(e => e.curveKind === 'circle').forEach(e => console.log(e.curve?.radius, e.a, e.b))
const sampled = cad.edgeDetails(part0, { sample: { count: 33 } })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被内省的形状 |
| `opts` | `object` |  | — | 可选 `{ sample: { count?, params? } }`：启用后每条边附 `samples`（沿 [a,b] 均匀采样或缺省 17 点；`params` 显式给参数序列），用于 B 样条按参数采样 |

**同步**。object[] 每条边的明细 `Array<{ index, curveKind, p1, p2, a, b, curve?, samples? }>`。

> 中立 op：直连 L1 契约 `getSubShapes('edge')` + `curveType` + `curveParameters` + `curvePointAtParam`，并尽力读取可选 `curveData`。
>
> GOTCHA: 与 `faceDetails` 相同，compound 输入按 OCCT `getSubShapes('edge')` 枚举——共享 TShape 的重复成员只出现一次（唯一 TShape 视图），与高层出现次数口径不同。

### 9.4 `faceDetails` ✅

逐面内省：返回每个面的曲面类型、面积与解析参数等明细。 按需调用（大件全量遍历有开销）。只读操作，不改形状。所有 BREP 引擎可用。 引擎不支持精确曲面参数（无 L1 `surfaceData`）时 radius/axis/location/normal/params 为 undefined（降级而非抛错）。

```js
const details = cad.faceDetails(part0)
details.forEach(d => console.log(d.index, d.surfaceType, d.radius, d.normal))
const sampled = cad.faceDetails(part0, { sample: { countU: 9, countV: 9 } })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被内省的形状 |
| `opts` | `object` |  | — | 可选 `{ sample: { countU?, countV? } }`：启用后每面附 `samples` 参数点阵（点阵 `points[i][j]` 对应 `(paramsU[i], paramsV[j])`），用于 B 样条按参数采样 |

**同步**。object[] 每个面的明细 `Array<{ index, surfaceType, radius?, axis?, location?, area, normal?, params?, samples? }>`。

> 中立 op：直连 L1 契约 `getSubShapes('face')` + `surfaceType` + `getSurfaceArea`，并尽力读取可选 `surfaceData` 与 `surfaceNormal` （uvBounds 中心处的朝外单位法向，已含面 orientation）。无 `surfaceData` 的引擎（smlib）只给 index/surfaceType/area/normal。
>
> GOTCHA: compound 输入按 OCCT `getSubShapes('face')` 枚举——共享 TShape 的重复成员只出现一次（唯一 TShape 视图），与 `validateSolid` / 测量名册 / `shapeInfo` 的逐成员出现次数口径不同；重复成员请用 `cad.compound({ members, dedupe: true })` 或看高层统计。

### 9.5 `formatBandProfilesSummary` ✅

把 `BandProfileSet` 渲染成简洁摘要文本（适合 AI 工具输出或终端查看）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `set` | `BandProfileSet` | ✅ | — | `cad.bandProfiles` 的返回值 |
| `opts` | `BandProfilesSummaryOptions` |  | — | 摘要选项（maxIslandsPerBand 缺省 10、maxSegments 缺省 0 不展开） |

**同步**。多行纯文本摘要。

> 仅辅助展示，不改变任何几何数据；字段口径与 `cad.bandProfiles` 一致（角度为度）。

### 9.6 `nativeToBspline` ✅

Convert a native `EdgePcurve` to an exact non-periodic rational 2D B-spline. Supported kinds: `line`, `circle`, `ellipse`, `bspline`, `bezier`. Circles/ellipses produce quadratic rational NURBS on `[0, 1]` with a `rational-arc-mobius` parameter map; B-spline/Bezier input is trimmed on its natural domain via `trimNurbsCurve` when `domainAligned` is false.

```js
const bs = cad.nativeToBspline(pcurves[0])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `p` | `object` | ✅ | — | Native `EdgePcurve` (from `cad.pcurves(shape, { source: 'native' })`). |

**同步**。object Exact non-periodic rational 2D B-spline plus parameter map.

> Converts native pcurve data only; no OCCT handle is consumed or leaked.

### 9.7 `pcurves` ✅

查询每条边界边在其宿主面上的二维 p-curve 参数（UV 参数空间）。 默认 `source:'reconstructed'` 走 `uvFromPoint(face, edgePoint)` 的宿主 UV 采样重建（直线/圆周边界给出解析 `kind:'line'|'circle'`，其余给出三次 B 样条 `kind:'bspline'`，并附 `fitError`），返回对象不含新增 native 字段。 `source:'native'` 读取 occt-wasm `curveOnSurfaceData` 的存储 p-curve（平面边界 无存储时由内核投影），返回真实 2D 曲线类型与参数域；缝边按唯一边只返回面方向 选中的一支，如需 seam 双向使用序列请用 `topologyGraph` 的 `wires[i].edgeUses`。

```js
const sets = cad.pcurves(part0)
const nativeSets = cad.pcurves(part0, { source: 'native' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 面或包含面的形状（实体/壳/compound） |
| `options` | `object` |  | `'reconstructed'`。type:object required:false | 可选 `{ source?: 'reconstructed' | 'native' }`， |

**同步**。object[] 每张面一组 `{ faceIndex, surfaceType, nativeUvBounds?, pcurves: EdgePcurve[] }`。

> 平台 op：仅 occt 引擎。

### 9.8 `sectionProfile` ✅

Exact arbitrary-plane section profile with analytic segments, faces/holes containment forest, source face attribution and optional face area.

```js
const p = cad.sectionProfile(part0, { plane: { point: [0, 0, 5], normal: [0, 0, 1] } })
console.log(p.islands[0]?.area)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | Solid/shell/compound to section. |
| `options` | `object` | ✅ | — | `{ plane, want?, strictClosed?, withSourceSolid? }`. |

**同步**。object Section profile result with islands, openChains and diagnostics.

> Platform op: OCCT only. Angles are degrees; lengths are mm.

### 9.9 `shapeInfo` ✅

形状内省：返回面/边/顶点/实体计数、水密性判定与曲面类型分布。 只读操作：不改形状、不进布尔。所有 BREP 引擎可用（L1 契约 `getSubShapes` + `surfaceType` + `getSurfaceArea`）。

```js
const info = cad.shapeInfo(part0)
console.log(info.faces, info.surfaceTypes.cylinder)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被内省的形状 |

**同步**。object { faces, edges, vertices, solids, watertight, surfaceTypes }。

> 中立 op：直连 L1 契约，无引擎绑定。`watertight` 判定基于： solid 存在且面/边计数 > 0。曲面类型经 `surfaceType` 枚举。

### 9.10 `sliceBandProfiles` ✅

按 band / island 对 `BandProfileSet` 分页切片（输出与 `BandProfileSet` 同构，附 `page` 元信息）。 缺省对"所选 band 的全部岛按 (band, island 下标) 扁平展开"做 offset/limit 分页； 给 `band` 时只保留该 band 的区间/岛/自检记录；再给 `island` 时只保留该岛。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `set` | `BandProfileSet` | ✅ | — | 原始 `cad.bandProfiles` 返回 |
| `opts` | `BandProfilesSliceOptions` |  | — | 分页/筛选选项（offset 缺省 0，limit 缺省 20） |

**同步**。同构子集与分页信息。

> 仅裁剪输出，不重新计算；`page.nextOffset === null` 表示已到末尾。

### 9.11 `subShapeExtents` ✅

Projected extents of sub-shapes along an arbitrary direction.

```js
const r = cad.subShapeExtents(part0, { dir: [0, 0, 1], kinds: ['face', 'edge'] })
console.log(r.whole?.width)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | Shape whose sub-shapes are measured. |
| `options` | `object` | ✅ | — | `{ dir, kinds?, ordinals? }`. |

**同步**。object `{ schemaVersion, units, dir, items, whole }`.

> Platform op: OCCT only. Directions are normalized; results are in mm. Uses rotated exact bounding boxes, except vertices and degenerate edges which use exact vertex positions.

### 9.12 `subShapeVertices` ✅

Deduplicated vertex positions of a shape, in `getSubShapes(shape, 'vertex')` order. Deduplication uses exact coordinate values (`-0` normalized to `0`), without a distance tolerance. This is a geometry point list and is independent from the `cad.vertices` selector.

```js
const points = cad.subShapeVertices(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | Shape whose vertices are collected. |

**同步**。Vec3[] First-occurrence deduplicated vertex coordinates `[x, y, z]`.

> Platform op: OCCT only.

### 9.13 `topologyGraph` ✅

Read-only topology graph of a shape (solids/shells/faces/wires/edges/vertices + adjacency).

```js
const g = cad.topologyGraph(part0, { withPcurves: true })
console.log(g.counts.faces, g.wires[0]?.edgeUses)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | Shape to inspect. |
| `options` | `object` |  | — | Optional flags (`withCurveParams`, `withSurfaceParams`, `withPcurves`, `extents`). |

**同步**。object Topology graph with counts, records, adjacency and diagnostics.

> Platform op: OCCT only. Indices match `getSubShapes` ordinals.

### 9.14 `volumeCenterOfMass` ✅

体积质心（实体/面集合的体积加权质心）。 与 `linearCenterOfMass`（线框质心，仅 occt）的区别： - 本函数走 L1 契约 `getCenterOfMass`，**所有 BREP 引擎可用**（非平台 op）。 - 实体请用本函数；`linearCenterOfMass` 仅用于 wire/edge，实体上误差巨大。 返回脚本面统一数组惯例 `[x, y, z]`（与 `linearCenterOfMass` / 包围盒一致）； TS/库面如需 `{x, y, z}` 对象形态，用 `measureVolumeProps`（`api/generated/measurement.ts`）。

```js
const c = cad.volumeCenterOfMass(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 目标实体（体积质心） |

**同步**。Vec3 体积质心坐标 [x,y,z]。

> 中立 op：直连 L1 测量面 `getCenterOfMass`，无引擎绑定，occt / smlib 上同一份 `.faijs` 都跑。返回纯数据 `[x,y,z]`，不产 Shape。 **请勿与 `linearCenterOfMass` 混淆**：后者是线框（wire/edge）质心， 仅 occt 引擎可用，实体上结果不正确。

---

## 10. 布尔类操作（inputs ≥ 1）

### 10.1 `commonCells` ✅

求多个形状的重叠区域（通用熔合胞元，常用于干涉检查）。

```js
const overlap = cad.commonCells([boxA, boxB, boxC])
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shapes` | `Shape[]` | ✅ | — | 输入形状数组（≥2） |

**同步**。Shape 重叠区域（无重叠时为空复合体）。

> 平台 op：仅 occt 引擎（原生 intersectionCells；与 `intersect` 的区别： 后者是两形状求交，本 op 支持 ≥2 输入并返回全部重叠胞元）。 非 occt 引擎执行前报错；brep_mock 不拦截。

---

## 11. 导出类操作（inputs ≥ 1）

### 11.1 `export3mf` ✅

导出 3MF（ZIP 容器字节）。

```js
const bytes = cad.export3mf(part0)
const asmBytes = cad.export3mf(asm1)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape|CompoundShape` | ✅ | — | 目标几何（单件 Shape 或装配 compound） |
| `unit` | `UnitName` |  | — | 文件里声明的长度单位，缺省 mm（坐标随之换算） |

**同步**。Uint8Array 3MF (ZIP) bytes; undefined on a 'noop' host.

> 薄壳 op：条目构造后一律交库面 `exportModelSync(entries,'3mf',{unit})` 序列化， 故同一入参下脚本面字节与库面**逐字节一致**（同一真源）。返回 **ZIP 字节** （`Uint8Array`），由宿主写入 `.3mf` 文件——内核不 import fs。`unit` 只声明单位 （写 `<model unit>`），坐标随之换算，两者同源（缺省 mm）。 入参可为单件 Shape 或装配 compound；compound 逐成员导出并带上成员名与 `memberColors`（basematerials）。条目**只交 mesh**：无 mesh 的条目会被写出器 静默跳过、产出「ZIP 合法但对象为空」的假成功，故三角数为 0 的成员视为不可导出， 全体不可导出时显式报 E_EXPORT_3MF_EMPTY。 **宿主门**：仅 `'node'` 宿主可执行；browser / weapp / 未声明宿主报 E_HOST_UNSUPPORTED（门在读取载荷之前）。无引擎门——写出器是纯 XML + ZIP， 与引擎身份无关。With `scriptExportPolicy: 'noop'` on the host (pure render hosts) this op short-circuits to a no-op: returns undefined, produces no bytes.

### 11.2 `exportBrep` ✅

导出 BREP 文本或二进制数据（与 `import_brep` 成对的导出侧）。

```js
const text = cad.exportBrep(part0)
```

```js
const bytes = cad.exportBrep(part0, { binary: true })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 目标几何（必须带 BREP 槽；mesh-only 输入报 E_EXPORT_BREP_NO_BREP） |
| `options` | `ExportBrepOptions` |  | — | 导出选项（可选） |
| `binary` | `boolean` |  | — | `true` 导出二进制 BREP（`Uint8Array`），缺省/false 导出文本 BREP（`string`） |

**同步**。string | Uint8Array OCCT BREP text (default) or binary bytes (`binary: true`); undefined on a 'noop' host.

> 平台 op：仅 occt 引擎（原生 toBREP / toBREPBinary，L1 契约无对应导出成员）。非 occt 引擎 执行前报 E_BREP_UNSUPPORTED；brep_mock 不拦截（引擎身份判定读 `config.brepEngineId`）。缺省返回**纯文本** BREP（`string`），`{ binary: true }` 返回二进制 BREP（`Uint8Array`）；两种形态都能经 `import_brep` 无损回读 （精确 BREP，非 mesh 回填）。 **宿主门**：仅 `'node'` 宿主可执行，且宿主门先于引擎门——browser / weapp / 未声明宿主报 E_HOST_UNSUPPORTED（不读 BREP 槽、不触碰内核）。 With `scriptExportPolicy: 'noop'` on the host (pure render hosts) this op short-circuits to a no-op: returns undefined, produces no bytes.

### 11.3 `exportStep` ✅

导出 STEP 文本（与 `cad.import_step` 成对的导出侧）。

```js
const text = cad.exportStep(part0)
const asm = cad.exportStep(asm1, { unit: 'inch' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape|CompoundShape` | ✅ | — | 目标几何（单件 Shape 或装配 compound） |
| `unit` | `UnitName` |  | — | 文件里声明的长度单位，缺省 mm（坐标随之换算） |
| `schema` | `` |  | — | STEP schema 版本（`'AP214'` | `'AP242'`），缺省 AP214 |
| `allowNonSolid` | `boolean` |  | — | 允许没有 solid/shell/face 的非实体（如线框）导出，缺省 false |

**同步**。string STEP（ISO-10303-21）文本。

> 薄壳 op：条目构造后一律交库面 `exportModelSync(entries,'step',{unit})` 序列化， 故同一入参下脚本面文本与库面**逐字节一致**（同一真源，不另起写出通道）。 返回**纯文本**（ISO-10303-21），由宿主写入 `.step` / `.stp` 文件——内核不 import fs。`unit` 只声明单位，坐标换算与声明由库面成对完成（缺省 mm）。 入参可为单件 Shape 或装配 compound（`cad.assembly` / `cad.group` 产物）， compound 逐成员导出并带上成员名与 `memberColors`；空装配显式报 E_EXPORT_STEP_EMPTY，不落空文件。 `allowNonSolid: true` 放行不含 solid/shell/face 的非实体（线框）导出——走 OCCT 几何曲线集通道（GEOMETRIC_CURVE_SET），回环是几何回环而非拓扑回环； 缺省 false 时 0 面输入报 E_EXPORT_STEP_NO_SOLID。 **宿主门**：仅 `'node'`（browser / weapp / 未声明报 E_HOST_UNSUPPORTED）。 With `scriptExportPolicy: 'noop'` on the host (pure render hosts) this op short-circuits to a no-op: returns undefined, produces no bytes. 引擎通道无门禁：库面按当前引擎分派——smlib → 内核原生通道（unit/fileMeta 不生效），occt → XCAF 装配通道。 **坐标系**：导出坐标系 = 建模坐标系，不自动归一。若导入时用了 `normalize: true`， 导出的几何已平移到原点附近；要还原原始坐标系，用 `shape.meta.metadata['faijs:originalPlacement']` 中的偏移量做反向 `cad.translate`。

### 11.4 `exportStepInfo` ✅

导出 STEP 并返回完整导出元信息（文本、字节数、成员名、schema 判定）。

```js
const { text, bytes } = cad.exportStepInfo(part0)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape|CompoundShape` | ✅ | — | 目标几何（单件 Shape 或装配 compound） |
| `options` | `object` |  | — | 导出选项（同 `exportStep`：unit / schema / quiet / allowNonSolid） |
| `unit` | `UnitName` |  | — | 文件里声明的长度单位，缺省 mm |
| `schema` | `string` |  | — | STEP schema 版本（`'AP214'` | `'AP242'`） |
| `quiet` | `boolean` |  | — | 是否静默 OCCT 传输横幅，缺省 true |
| `allowNonSolid` | `boolean` |  | — | 允许没有 solid/shell/face 的非实体（如线框）导出，缺省 false |

**同步**。导出元信息对象；宿主 skip 时返回 undefined。

> 与 `cad.exportStep` 共用同一次序列化，`text` 逐字节一致；宿主门禁 `'skip'` 时返回 `undefined`。仅 `'node'` 宿主开放。

### 11.5 `exportStl` ✅

导出 STL（二进制 / ASCII 双形态）。

```js
const bytes = cad.exportStl(part0)
const text = cad.exportStl(part0, { ascii: true, name: 'bracket' })
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 目标几何（brep 或 mesh 链路的 Shape） |
| `ascii` | `boolean` |  | — | true = ASCII STL 文本，缺省 = 二进制 |
| `name` | `string` |  | — | 实体名（缺省 'Faicad STL'） |

**同步**。Uint8Array 二进制 STL 字节；`options.ascii === true` 时返回 ASCII 文本 string。

> 中立 op：只序列化 Shape 自带的三角载荷（brep 与 mesh 链路同一份实现）， 不走原生二次三角化，产物与显示 mesh 逐三角形一致。空 mesh（如 `cad.halfSpace` 产的无界体）显式报 E_EXPORT_STL_EMPTY，不返回空文件。 返回值是**纯数据**（二进制 `Uint8Array` 或 ASCII 文本），由宿主写入文件。 **宿主门**：仅 `'node'` 宿主可执行；browser / weapp / 未声明宿主报 E_HOST_UNSUPPORTED（门在读取载荷之前），浏览器与小程序里导出走宿主入口。 With `scriptExportPolicy: 'noop'` on the host (pure render hosts) this op short-circuits to a no-op: returns undefined, produces no bytes.

---

## 12. 视图类操作（inputs ≥ 1）

### 12.1 `projectViewCurves` ✅

```js
(shape: Shape, view: ViewSpec) -> ProjectedViewCurves
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `shape` | `Shape` | ✅ | 几何输入（Shape） |
| `view` | `ViewSpec` | ✅ | 数值 / 选项参数 |

**同步**。ProjectedViewCurves —— 纯数据结果（非 Shape）。

> 自动派生自 `api/surface/arg-spec.ts`（module `view`）——生成 op 无手写 JSDoc 契约。
>
> 实现：`view/index.js#projectViewCurves`。

### 12.2 `toMultiviewPNG` ✅

将形状栅格化为多视图 PNG 字节（与 toMultiviewSVG 同绘制）。

```js
const sheet = cad.toMultiviewPNG(box)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被渲染的形状 |
| `options` | `object` |  | — | 多视图渲染选项 |

**异步**。Promise<Uint8Array> 多视图 PNG 字节流。

> 平台 op：仅 occt 引擎（原生 toMultiviewPNG，返回 Promise<Uint8Array>）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 12.3 `toMultiviewSVG` ✅

将形状渲染为多视图 SVG 图纸（Front/Top/Right/Iso 默认排布，含 gnomons 与尺寸标注）。

```js
const sheet = cad.toMultiviewSVG(box)
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被渲染的形状 |
| `options` | `object` |  | — | 多视图渲染选项 |

**同步**。string 多视图 SVG 文本。

> 平台 op：仅 occt 引擎（原生 toMultiviewSVG）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

### 12.4 `toPNG` ✅

将形状栅格化为 PNG 字节（与 toSVG 同绘制，经 CompressionStream 压缩）。

```js
const png = cad.toPNG(box, 'iso')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被渲染的形状 |
| `view` | `string` |  | — | 命名视图（front/top/right/iso 等） |
| `options` | `object` |  | — | PNG 渲染选项 |

**异步**。Promise<Uint8Array> PNG 字节流。

> 平台 op：仅 occt 引擎（原生 toPNG，返回 Promise<Uint8Array>）。非 occt 引擎 执行前报 E_BREP_UNSUPPORTED。

### 12.5 `toSVG` ✅

将形状渲染为 SVG 字符串（HLR 隐藏线消除，单命名视图）。

```js
const svg = cad.toSVG(box, 'iso')
```

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `shape` | `Shape` | ✅ | — | 被渲染的形状 |
| `view` | `string` |  | — | 命名视图（front/top/right/iso 等） |
| `options` | `object` |  | — | SVG 渲染选项 |

**同步**。string SVG 文本（含命名视图与隐藏边虚线样式）。

> 平台 op：仅 occt 引擎（原生 toSVG）。非 occt 引擎执行前报 E_BREP_UNSUPPORTED。

---

## 12. BREP 能力声明（compat op → 内核方法真名）

来自 `packages/core/src/api/surface/capability-map.json`（Phase 0 生成，36 compat op、64 个唯一内核方法）；能力名三层结构、静态前置判定与报错形态见 `docs/api-contract.md` §7.9 / §8.1；引擎侧可执行性由各适配器的 `capabilities.methods` / `evolution` 声明决定（缺能力执行前静态报错，不伪造）。

| compat op | 内核方法真名（kernelMethods） |
|---|---|
| torus | generalTransform、makeTorus、release |
| extrude | extrude |
| revolve | revolveVec |
| sweep | simplePipe、sweepFull、sweepPipeShell |
| complexExtrude | release、sweepPipeShell |
| twistExtrude | cut、getBoundingBox、getSubShapes、makeHelixWireHanded、release、shapeType、sweepOriented |
| linearPattern | linearPattern |
| circularPattern | circularPattern |
| gridPattern | gridPattern |
| roof | buildTriFace、fixShape、isSolid、release、sew、sewAndSolidify、unifySameDomain |
| drill | common、cut、getBoundingBox、getVolume、release |
| pocket | cut、extrude、getBoundingBox、release、translate |
| boss | extrude、fuse、release、translate |
| mirrorJoin | fuse、mirror、release |
| rectangularPattern | fuseAll、release、translate |
| thread | loft、makeLineEdge、makeWire、release |
| convexHull | hullFromPoints、isSolid、release |
| makeBaseBox | extrude、makeRectangle、release |
| ellipsoid | makeEllipsoid |
| rotate | getSubShapes、rotateWithHistory、transform |
| mirror | getSubShapes、mirror、mirrorWithHistory |
| clone | copyShape |
| applyMatrix | generalTransform、transform |
| locate | locate |
| section | makeCompound、sectionByPlane |
| childShapes | getSubShapes、shapeType |
| split | split |
| shell | shell |
| offset | offsetWithHistory |
| heal | getShapeType、healSolid、isSolid、isValid |
| simplify | simplify |
| autoHeal | getSubShapes、healSolid、healWire、isSolid、isValid、release、sew |
| fixShape | fixShape |
| healSolid | healSolid、isSolid、isValid |
| fixSelfIntersection | getShapeType、healWire |

---

## 13. 接口品质状态（自动派生自 @qual）

| op | 品质 | 说明 |
|---|---|---|
| `assembly` | ⚠️ | **保留（不废弃）**：`../3d_editor` 结构 op，声明成员/约束/关节并输出求解后的装配行为；平台无等价约束求解/装配结构 op。**变更其 API 形态必须同步更新 `../3d_editor`**。 |
| `dxfExtrude` | ⚠️ | DXF 是外部资产，应优先用资产引用（`cad.asset(key)` 经 CallRefIR）而非整份文件内联拷贝。内部使用新 `dxf` 文档模型（支持 AC1009/AC1015/AC1018/AC1021/AC1024/AC1027/AC1032 ASCII，高版本规范化为 R2000 读入）+ 纯 2D 轮廓层 + `cad.profile`/`cad.extrude` 同一构面与拉伸管线，不再维护独立解析器；自交轮廓抛 `E_PROFILE_SELF_INTERSECT`。尺寸语义由调用方给 `targetLongSide` 长边归一（DXF 图纸单位不可信，不读 $INSUNITS）。 |
| `fai_split` | ⚠️ | 切割面统一用 `normal`/`offset`/`inPlaneAngle` 描述；早期文本层曾与执行层键名断裂（planeRotation/planePosition），已修并统一为上述键名。 |
| `svgExtrude` | ⚠️ | SVG 是外部资产，应优先用资产引用（`cad.asset(key)` 经 CallRefIR）而非整份 XML 内联拷贝。内部使用 SVG 语法层 + 纯 2D 轮廓层 + `cad.profile`/`cad.extrude` 同一构面与拉伸管线；自然尺寸（viewBox / width / height）在 2D 轮廓阶段换算一次缩放，depth 不参与缩放。 |
| `text` | ⚠️ | font 语义未定（当前只有默认字体），⚠️ 暂不要传。兼容 `cad.text(part0, {...})` 带输入形态（输入被忽略），正常写 `cad.text({...})` 即可。 |


---

## 14. 写给 AI 的速查（一句话总结每个可用 op）

```
创建: approximateCurve / bandProfiles / beginSketch / box / circleArc / cone / convexHull / createSketch / cylinder / draftPrism / edge / edgeOn / ellipseArc / ellipseEdge / ellipsoid / faceFromWire / faceOn / faceOnSurface / fillSurface / fromMesh / halfSpace / helix / import_brep / import_step / interpolateCurve / interpolateSurface / liftCurve2d / load / makeBaseBox / makeSolid / nonPlanarFace / nurbsCurve / nurbsSurface / profile / profileFromRings / punchHole / screw / segmentBSplineSurface / segmentCurve / sketchOnFace / sketchOnPlane / sketchOnSurface / sphere / sweep / tangentArc / thread / torus / wedge / wire / wireFromEdges / wireOn
变换: alignTo / applyMatrix / locate / offset / place / rotate / scale / translate
特征: boolean / boss / chamfer / circularPattern / clone / complexExtrude / cut / draft / drill / extrude / fai_drill_tapper / fillet / fuse / gridPattern / intersect / linearPattern / loft / loftAdvanced / mirror / mirrorJoin / offset2d / pattern / pocket / rectangularPattern / revolve / roof / sectionByPlane / shell / solidFromFaces / split / splitByPlane / subtract / sweepRaw / thicken / twistExtrude / union
修复: autoHeal / defeature / fixSelfIntersection / fixShape / heal / healSolid / removeHolesFromFace / reverseShape / sew / sewAndSolidify / simplify / unifySameDomain / unifySameDomain
结构: assembly / childShapes / compound / group
查询: area / asset / bboxCenter / bboxMax / bboxMin / booleanDiagnose / bounds3D / centerOfMass / classifyPointOnFace / compareSections / containsPoint / created / curveDegreeElevate / curveIsPeriodic / curveKnotInsert / curveKnotRemove / distanceBetween / edge / edgeCount / evolution / explainSelector / face / faceCount / faceFrame / faceNormal / formatGeneralNote / formatThreadHole / inertia / inspectMassProps / inverseKinematics / isCompound / isCompSolid / isEdge / isEqual / isFace / isSameShape / isShell / isSolid / isValid / isVertex / isWire / iterShapes / jointTrajectory / length / linearCenterOfMass / mechanismDOF / outerWire / planeFrame / pmiDatums / pmiGeneralNotes / pmiGeneralSurfaceTextures / pmiItems / pmiLocalSurfaceTextures / pmiOn / pmiThreads / projectPointOnEdge / projectPointOnFace / projectSheet / projectView / reverseSurfaceU / sections / sectionsToJson / select / selectionGeometry / shapeType / sharedEdge / sharedEdges / stepPlacements / subShapeCount / uvFromPoint / vertex / vertexCount / vertexPosition / viewCamera / volume
测量: approximateEdge / approximateFace / edgeDetails / faceDetails / formatBandProfilesSummary / nativeToBspline / pcurves / sectionProfile / shapeInfo / sliceBandProfiles / subShapeExtents / subShapeVertices / topologyGraph / volumeCenterOfMass
布尔: commonCells
导出: export3mf / exportBrep / exportStep / exportStepInfo / exportStl
视图: projectViewCurves / toMultiviewPNG / toMultiviewSVG / toPNG / toSVG
废弃（勿用，新代码禁用，不参与对拍）: filletVariable、copy、dxfExtrude、fai_drill、fai_extrude、fai_split、svgExtrude、text
```
