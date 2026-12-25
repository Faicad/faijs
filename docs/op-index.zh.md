# faijs 建模速查（我要做什么 → 用哪个 op）

[English](op-index.md) | 中文

> 这一页的目标：**读完就能写出跑得通的 `.faijs`**。前半是写脚本的常识约定，后半按「我要做什么」查 op。某个 op 的完整签名、参数与错误码在 `ops-api-inventory.zh.md`（按 op 名排序，190 KB，只在需要冷门参数时翻）。
>
> 默认值、显而易见的用法不写在这里；写出来的都是「照常识写就该这样」的形态。这些形态应当原样跑通 —— 跑不通按 §10 处理，不要先在脚本里绕。

## 1 写脚本前先知道这几件事

- **一行一个 op，变量就是零件。** 脚本是扁平语句序列（`let p = cad.xxx(...)`），通常不必包 `export default`。禁 `for` / `while` / `switch` / `try`（`if` 可以用）；要重复就写阵列 op，或多写几行。
- **单位 mm，+Z 向上，角度一律弧度。** 裸数字按 mm、按弧度读，能跑，但每个位置会出一条提示；要安静就写 `20 * MM`，按度写用 `DEGREE(90)`。预置常量：`MM`、`CM`、`INCH`、`DEGREE`（= π/180，可调用 `DEGREE(x)`）、`RADIAN`（可调用 `RADIAN(x)`；`x * DEGREE` / `x * RADIAN` 仅作为已废弃的兼容写法保留）。
- **产物 = 没被消费的变量。** 脚本里不用写导出语句：执行结束时，每个「最后一个写者、且之后没被别的 op 吃掉」的变量都是终端件，宿主 / CLI 按终端导出。
- **返回件的 op 会消费输入** —— 除非输入或产物是 2D。`cad.union(a, b)` 之后再用 `a` 会报 `was already consumed`；要留就写一行 `a.keep()`。返回数字的 op（`volume` / `area` / `bboxMax`…）不消费；输入与产物全是非体积（草图 / 面 / 线框）的 op 也不消费 —— 见 §2、§6。
- **草图图元以 `at` 为中心**（缺省 = 草图原点）：`rect(60, 40)` 占 u ∈ [−30, 30]、v ∈ [−20, 20]。基元 op 不是这个语义，见 §9。
- **默认写链式**：写 `p.fillet({...})` 而不是 `cad.fillet(p, {...})`（两者等价）。
- **三个命名平面**（草图坐标 u / v 到世界轴，法向就是默认拉伸方向）：

| 平面 | 草图 u | 草图 v | 面法向 |
|:--|:--|:--|:--|
| `'XY'` | +X | +Y | +Z |
| `'XZ'` | +X | +Z | −Y |
| `'YZ'` | +Y | +Z | +X |

任意坐标系：`cad.beginSketch({ origin: [0, 0, 10], normal: [0, 0, 1] })`（`origin` 与 `normal` 必须一起给）。

- **命名平面映射**：`plane:'XZ'` 的剖面局部坐标 `(u,v)` 映射到世界 `(x=u, z=v)`，`v >= 0` 的剖面落在 +Z 半侧；`plane:'XY'` 为 `(x=u, y=v)`。
- **`revolve` 起始相位**：θ 自 +Y 轴向 +Z 量（与 STEP `AXIS2_PLACEMENT_3D` 的 `atan2(z,y)` 同口径），`revolve` 起始母线位于 θ=90°。起始母线在 +Z 方向时 θ=90°；带扇区缺口/辐板、需要把模型相位对齐到该基准时，角度补偿为 `-90°`。

## 2 草图 → 实体（默认造件方式）

有明确截面的件都从草图开始：`cad.beginSketch(平面)` 返回 builder，图元方法按顺序进轮廓，终端方法直接出实体。整链一条语句是惯用法。

```js
// Flange: Φ80 disc, Φ20 centre bore, four Φ8 bolt holes, centre boss
let flange = cad.beginSketch('XY')
  .circle(40)
  .circle(10, { hole: true })
  .circle(4, { at: [28, 0], pattern: { mode: 'polar', count: 4 }, hole: true })
  .extrude(8)
let boss = cad.beginSketch({ origin: [0, 0, 8], normal: [0, 0, 1] }).circle(14).extrude(10)
let part = flange.join(boss)
```

| 图元方法 | 位置参数顺序 | 说明 |
|:--|:--|:--|
| `rect(w, d)` | 宽、深 | 矩形 |
| `roundedRect(w, d, r)` | 宽、深、圆角 | 四角同半径 |
| `circle(r)` | 半径 | |
| `ellipse(rx, ry)` | 两半轴 | |
| `polygon(n, r)` | 边数、外接圆半径 | n = 6 时一个顶点朝 +u |
| `slot(w, d)` | 直边、槽宽 | 两端半圆的长圆槽 |
| `trapezoid(w, h, a1)` | 下底、高、左下底角（弧度） | |
| `line(from, to)` · `polyline(pts)` · `arc(cx, cy, r, a0, a1)` · `bspline(pts)` | | 画笔图元，自定义轮廓 |
| `moveTo` · `lineTo` · `arcTo(r, x, y)` · `close()` | | 游标画笔 |
| `point(x, y)` | | 只参与约束，不进轮廓 |

- 每个图元都可带 `{ at: [u, v], hole: true }`；`hole: true` 即 `mode: 's'`（孔）。**孔靠包含关系判定**：环落在另一个环里面就是孔，不用额外声明。
- 同一图元要放多份：`{ pattern: { mode: 'linear' | 'grid' | 'polar', ... } }`（polar 缺省整圈均布）或 `{ sites: [[u, v], ...] }`（绝对坐标表），两者互斥。模式标签写成 `mode` / `kind` / `type` 都行，三者是同一个槽。
- 终端（直接出实体）：`.extrude(高度)` 沿面法向；`.revolve(角度弧度)` 绕草图局部 X 轴；`.sweep(脊柱)`；`.loft(另一个截面)`。`.build()` 只给平面，之后交给 `cad.extrude` / `cad.revolve` / `cad.sweep`。
- **草图是 2D，永远不被消费**：同一张草图可以拉伸两次（`cad.extrude(f, 10)` 后再 `cad.extrude(f, 6)`）。但喂进实体之后它会自动隐藏（`hiddenSource: 'implicit'`），画布上不叠画源轮廓；想让它重新可见就写一行 `f.keep()`。
- 需要一条**开放**线（扫掠脊柱、路径）时写 `cad.wire([[x, y, z], ...])` 或 `cad.wireFromEdges([...])`。

## 3 拉伸 / 旋转 / 扫掠 / 放样

| 我要做… | 写法 |
|:--|:--|
| 按长度拉伸一个面 | `cad.extrude(face, { length: 12 })`，或 `cad.extrude(face, [0, 0, 12])`；缺省沿面法向 |
| 双向拉伸 | `cad.extrude(face, { length: 8, backwardLength: 4 })` |
| 拉到某个面为止 | `cad.extrude(face, { upTo: '>Z', baseFeature: base })` |
| 反方向 | `cad.extrude(face, { length: 12, mode: 'backward' })` |
| 绕轴旋转成形 | `cad.revolve(profile, { axis: [0, 0, 1], angle: Math.PI / 2 })`（弧度，缺省 2π） |
| 等截面沿路径扫出管 | `cad.sweep(section, spine)` |
| 两个截面之间蒙皮 | `cad.loft([sec1, sec2])` |

- `revolve` 的截面平面**必须包含旋转轴**：轴垂直于截面时轮廓只在自身平面里打转，会以 `E_REVOLVE_ZERO_THICKNESS` 拒绝。绕 Z 转就把截面画在 `'XZ'` 或 `'YZ'` 上。
- `sweep` 的截面是面或闭合 wire，脊柱是 wire；折角会自动斜接，不用自己切角补料。

## 4 改件：布尔、圆角、抽壳、打孔

```js
let plate = cad.beginSketch('XY').rect(60, 40).extrude(10)
let p2 = plate.fillet({ edges: '|Z', radius: 3 })    // four vertical edges, R3
let p3 = p2.cut(cad.cylinder(4, 30))                 // through hole
```

| 我要做… | 写法 |
|:--|:--|
| 合并 | `a.join(b)` · `cad.union(a, b)` |
| 减去 | `a.cut(b, c)` · `cad.subtract(a, b, c)`（第一个是主体） |
| 求交 | `a.intersect(b)` · `cad.intersect(a, b)` |
| 通用布尔（主体表 + 工具表 + 运算名） | `cad.boolean([a, b], [tool], 'common')`（CadQuery 同族；运算名是 `'union'` / `'cut'` / `'common'`） |
| 按平面切开 | `cad.splitByPlane(p, { point: [0, 0, 5], normal: [0, 0, 1] })` → `{ positive, negative }` |
| 圆角 | `a.fillet({ edges: '\|Z', radius: 3 })`；变半径 `cad.filletVariable(a, '\|Z', 1, 4)` |
| 倒角 | `a.chamfer({ edges: '>Z', type: 'equal', width: 1 })` |
| 抽壳 | `a.shell({ openFaces: '>Z', thickness: 2 })`（产物仍是实体） |
| 沿 +Z 钻直孔 | `a.hole({ at: [20, 0], radius: 3 })`（缺省通孔，`depth` 给盲孔） |
| 挖口袋 | `a.pocket({ profile: cad.wire([...], { closed: true }), depth: 3 })`，或直接用草图拉伸求减 |

**面 / 边怎么指**：写 CadQuery 选择器字符串，不要用序号。

| 选择器 | 选中 |
|:--|:--|
| `'>Z'` / `'<Z'` | 法向朝 +Z / −Z 的面；用在边上时取 Z 最高 / 最低的那些边 |
| `'\|Z'` | 面：法向平行 Z；边：平行 Z 的竖直棱 |
| `'#Z'` | 与 Z 垂直 |
| `'>Z[0]'` | 并列多张时取第一张 |
| `'%PLANE'` · `'%CYLINDER'` | 按曲面类型过滤 |
| `'X' 'Y' 'Z' 'XY' 'XZ' 'YZ'` | 方向；可用 `and` / `or` / `not` / `except` 组合 |

- 命名视图 `front` / `back` / `left` / `right` / `top` / `bottom` 是 CadQuery 口径（`top` = +Y 最大处，不是 +Z）—— 不确定就写 `'>Z'` 这种轴显式形式。
- 接缝边不进候选集：圆柱孔壁上那条接缝边只挂在曲面自己身上，选择器展开时会被跳过。所以件上已经有孔时 `'|Z'` 选到的就是四条外竖棱——先圆角后打孔、先打孔后圆角都行。

## 5 阵列、镜像、变换

| 我要做… | 写法 |
|:--|:--|
| 线性阵列 | `cad.linearPattern(p, [1, 0, 0], 4, 20)`（方向、个数含原位、间距） |
| 环形阵列 | `cad.circularPattern(p, [0, 0, 1], 6)`（缺省整圈均布；绕 `center` 转，缺省原点） |
| 栅格阵列 | `cad.gridPattern(p, [1, 0, 0], [0, 1, 0], 3, 2, 20, 20)` |
| 平移（纯平移） | `cad.translate(p, [10, 0, 0])`（也支持 `{ offset }` / `(dx, dy, dz)`） |
| 旋转（轴角） | `cad.rotate(p, DEGREE(30), { axis: [0, 0, 1], at: [0, 0, 0] })` —— 角度是第二个位置参数（弧度） |
| 旋转（欧拉角/任意方向） | 用 `cad.rotate` 分轴组合（X/Y/Z 各一次），或用 `cad.place(p, { rotation: [x,y,z,w], position })` 传四元数；旧 `rotate_euler` 已废弃 |
| 放置（旋转 + 平移，刚体） | `cad.place(p, { rotation: [x,y,z,w], position: [10, 0, 0] })` —— 先绕局部原点旋转再平移，不含缩放 |
| 缩放（纯缩放） | `cad.scale(p, 2)`（等比）或 `cad.scale(p, [2, 1.5, 0.5], { center: [0, 0, 0] })`；`[s,s,s]` 等价于标量；旧 `scale3d` 为兼容别名，已废弃 |
| 完整仿射变换 | `cad.applyMatrix(p, 矩阵)` —— 平移 + 旋转 + 缩放 + 错切兜底 |
| 镜像 | `cad.mirror(p, { normal: [1, 0, 0], at: [0, 0, 0] })`（`at` 是镜像面上一点，缺省过原点） |
| 镜像并成一体 | `cad.mirrorJoin(p, { normal: [1, 0, 0] })` |
| 摆在台面上 / 居中对齐 | `cad.alignTo(p, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })`（锚点 `min`/`center`/`max` + 目标坐标；未写的轴不动，多轴一次算） |

环形阵列与 `rotate` 缺省的轴都过**原点**，不是件中心。要绕件自己转，显式给 `center` / `at`（或先用 `place` 的 rotation/position 组合），或先把件摆到原点附近。

## 6 量测

| 我要做… | 写法 |
|:--|:--|
| 体积 / 面积 / 曲线长 | `cad.volume(p)` · `cad.area(face)` · `cad.length(curve)` |
| 包围盒 / 质心 | `cad.bboxMin(p)` · `cad.bboxMax(p)` · `cad.centerOfMass(p)` |
| 截面面积 | `cad.area(cad.sectionByPlane(p, { point: [0, 0, 5], normal: [0, 0, 1], as: 'faces' }))` |
| 精确截面段（LINE/圆弧参数，角度为弧度） | `cad.sections(p, { plane: { axis: 'z' }, levels: [1] }).levels[0].rings[0].segments` |
| band 截面轮廓（棱柱逆向） | `cad.bandProfiles(p, { axis: 'z' })` · `cad.formatBandProfilesSummary(bp)` · `cad.sliceBandProfiles(bp, { band: 0 })` |
| 面数 / 边数 / 顶点数 | `cad.faceCount(p)` · `cad.edgeCount(p)` · `cad.vertexCount(p)` |
| 合法性 | `cad.isValid(p)` |

量测结果赋值给变量不会变成零件；量测本身不吃输入。**求截面也不动实体**：`cad.sectionByPlane(p, …)` 的产物是 2D（交线 / 平面面），不进零件、不消费 `p`，`p` 仍是可继续用的实体终端；要那张截面面留在画布上就写 `sec.keep()`。

## 7 导入导出、出图

- 脚本里**不写文件**：终端件由宿主 / CLI 导出（`faijs run x.faijs --out y.step`，也支持 `stl` / `3mf`）。
- 要文本或字节：`cad.exportStep(p)` · `cad.exportStl(p, { ascii: true })` · `cad.export3mf(p)` · `cad.exportBrep(p)`。
- 读几何：`cad.import_step({ path })` · `cad.import_brep(text)`；轮廓导入 `cad.svgExtrude(...)` · `cad.dxfExtrude(...)`；装配位姿只读元数据 `cad.stepPlacements(shape)`（内核/`faceDetails` 已是世界坐标，不要再乘 `location`）；STEP 规范导出名是 `cad.exportStep(shape, { path })`。
- 布尔差异诊断：`cad.booleanDiagnose(a, b)`（双向 cut、薄片/容差归因，不消费输入）。
- 出图：`cad.toPNG(...)` · `cad.toSVG(...)` · `cad.projectView(...)` · `cad.projectSheet(...)`。

## 8 装配、拓扑、修复

| 我要做… | 写法 |
|:--|:--|
| 分组 / 装配 | `cad.group([a, b])` · `cad.assembly({ ... })` · `cad.compound([...])` |
| 遍历子形状 | `cad.iterShapes(p)` · `cad.shapeInfo(p)` · `cad.faceDetails(p)`（含解析面法向/半径/轴向） · `cad.edgeDetails(p)`（边精确曲线参数） |
| 校验 / 修复 | `cad.validateSolid(p)` · `cad.heal(p)` · `cad.fixShape(p)` · `cad.sew(...)` |

## 9 造基元（能不用就不用）

**基元的位置参数是 `pnt`，指该图元的构造原点**：`box` / `wedge` 是最小角点，`cylinder` / `cone` 是底面圆心，`sphere` 是球心。这与 FreeCAD `Part.makeBox/makeCylinder/makeSphere` 的 `pnt` 同一个意思——没有第二种对齐规则，也没有默认对齐表。

要居中或对齐到某个坐标，用 `alignTo`，不要手算 `pnt` 的偏移：

```js
let b = cad.box(40, 30, 20)                     // corner at the origin: 0..40 / 0..30 / 0..20
let onTable = cad.alignTo(b, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })  // centred in XY, base on z=0
let c = cad.cylinder(5, 20)                     // base centre at the origin: x/y in -5..5, z in 0..20
```

想「居中原点」也可以直接给 `pnt`：`cad.box(40, 30, 20, { pnt: [-20, -15, -10] })`。同一个件用草图拉伸更好对齐：

确实需要基元时：

| 需要 | op |
|:--|:--|
| 长方体 | `cad.box(w, d, h)` |
| 圆柱 / 圆锥 | `cad.cylinder(r, h)` · `cad.cone(rBottom, rTop, h)` |
| 球 / 椭球 | `cad.sphere(r)` · `cad.ellipsoid(...)` |
| 圆环 / 楔形 | `cad.torus(...)` · `cad.wedge(...)` |
| 螺旋 / 螺钉 | `cad.helix(...)` · `cad.screw({ spec: 'M16', length: 40 })` |
| 文字 | `cad.text({ text: 'faijs', size: 20, depth: 3 })` |

## 10 跑不通、查不到时

1. `faijs check x.faijs` 干跑：不执行、不加载内核，直接报字段与参数错误。
2. 报错自带 `hint` 与 `docsRef`（「报错即文档」）—— 先读它给的修法。
3. 关键词搜手册：`rg "截面" docs/ops-api-inventory.zh.md`。
4. 都没有 → 是**能力缺口或 bug**，值得提 issue：「按常识写却跑不通」的形态是引擎要修的对象，不该由脚本作者绕。
5. STEP 对比的布尔门：整体 cut 与逐成员 cut 都退化时，FA-1 默认做轴向微扰重算（6 方向投票）并输出 `booleanDiff.method:'perturbed'` 与 `perturbation` 证据；微扰结论不一致时保持 `status:'unavailable'`、`degenerateReason:'perturbation-inconsistent'`。`--no-boolean-perturbation`（`booleanPerturbation:false`）保留旧口径 `degenerateReason:'degenerate-tangent'` 与 `auditChannels` 中的退化通道标记。

## 11 曾经踩过的坑（2026-12-14 全部修好）

下面每一条原来都会失败、且不说怎么改。现在要么本来就通过，要么报错里带修法。

| 你大概会写 | 现在的行为 |
|:--|:--|
| `cad.beginSketch('XZ', { as: 'wire' }).moveTo([0, 0]).lineTo([80, 0]).build()` | 通过：开放链按**你书写的顺序**串成一根 wire（不替你闭合；断开时报出两端坐标） |
| 件上有孔时 `fillet({ edges: '\|Z' })` | 通过：接缝边从来不是候选，圆角落在四条外竖棱上 |
| `cad.rotate(p, { axis: [0, 0, 1], angle: 30 })` | `E_ARGS_FORM`：指到角度槽并打印正确写法 —— 不再卡住 |
| `pattern: { kind: 'polar', count: 4 }` | 通过：`mode` / `kind` / `type` 三个别名同义；键名打错报 `E_ARGS_UNKNOWN_KEY` 并列出合法键 |
| `pocket(...)` 什么都切不掉，或截面是开口轮廓 | 开口轮廓报 `E_PROFILE_OPEN`；切不到材料报 `E_POCKET_NO_MATERIAL` —— 不再原样返回输入 |