# faijs 参数化配方

[English](parametric-recipes.md) | 中文

> 已验证的建模配方，含可运行片段与适用边界。

## 多角圆角板：box − (box − cylinder)

适用场景：板件同心圆角的快速减法圆角刀具（053 / 057）。外盒与刀具盒共享上下表面，差集留下干净的凹圆角。

```js
let base = cad.box(60, 40, 5)
let tool = cad.box(60, 40, 5, { pnt: [0, 0, 5] })
let cyl = cad.cylinder(6, 20, { pnt: [10, 10, 0] })
let cutTool = cad.subtract(tool, cyl)
let plate = cad.subtract(base, cutTool)
```

边界：圆柱必须同时穿透刀具盒的上下表面；如果板件后续还要与其他实体 union，圆角应在 union 之前完成。

## 从 STEP 弧段精确重建：threePointArc 或 centerStartEndArc({ fit: 'endpoints' })

适用场景：轮廓端点是 STEP 精确值、而给定圆心/半径来自取整值（041 A[1]）。`threePointArc` 用三个精确点定弧；`centerStartEndArc` 配合 `fit: 'endpoints'` 可保持圆心/半径并只移动 line 端点（位移与半径变化 <= 1e-4 mm，吸附后残余 <= 1e-7 mm）。

```js
let loop = { segments: [
  { kind: 'line', x1: 25.375, y1: 240, x2: 24.38001178996, y2: 239.9 },
  { kind: 'threePointArc', x1: 24.38001178996, y1: 239.9, x2: 24.38001178996, y2: 240.9, x3: 23.380011789959, y3: 239.9 },
] }
const profile = cad.profile({ contours: [loop] })
```

边界：两侧都是参数弧时，`snapTolerance`（上限 `1e-6 mm`）可对下一段弧按 `fit: 'endpoints'` 投影微调，仅在残余间隙 <= `1e-7 mm` 时吸附成功；手算圆心偏差更大时改用 `threePointArc` 或 `centerStartEndArc({ fit: 'endpoints' })` 并给精确端点。`close: true` 只桥接不超过 `closeMaxGap`（默认 `0.001 mm`）的数值缺口；更大的缺口报 `E_PROFILE_OPEN`。自交或重叠的闭合轮廓报 `E_PROFILE_SELF_INTERSECT`。

## 由两圆心生成腰形轮廓：`slotSegments`

适用场景：由两端半圆圆心与半径定义的腰形/胶囊孔。`slotSegments` 返回逆时针闭合的四段环（两条切线 + 两个 `threePointArc` 半圆）；两圆心距必须大于 `2 * r`。段是普通数据、不消耗句柄；`segLine(x1, y1, x2, y2)` 以同样风格构造单条直线段。

```js
const capDist = 20 * MM
const r = 5 * MM
const slot = cad.profile({ contours: [{ segments: cad.slotSegments(0, 0, capDist, 0, r) }] })
const plate = cad.extrude(slot, { length: 4 * MM })
let lineSeg = cad.segLine(0, 0, 10 * MM, 0)
```

边界：两圆心重合（整圆）或端圆相交会抛 `E_VALUE`；圆孔请用同一圆心周围的两段 `threePointArc`。产出的轮廓是 2D 终端，可被多次 `extrude` 复用。

## 用边界区间或轴线端点写刀具：`box({ from, to })` 与 `cylinder(radius, { from, to })`

适用场景：按图纸区间（`[z0, z1]`、`[x0, x1]`）或孔进/出刀点写刀具，免去 `pnt + size` 心算和 `cylinder → rotate → alignTo` 三步链。盒体的 `from`/`to` 是两对角点（分量倒置报 `E_BOX_INVERTED_BOUNDS`），圆柱的 `from`/`to` 是轴线两端点（重合报 `E_CYLINDER_ZERO_AXIS`）。

```js
const slotTool = cad.box({ from: [0, -0.1 * MM, -10 * MM], to: [10 * MM, 0.76 * MM, 10 * MM] })
const holeTool = cad.cylinder(2 * MM, { from: [5 * MM, -32.4 * MM, 0], to: [5 * MM, -27.4 * MM, 0] })
```

边界：`{ from, to }` 不可与位置形态的 `width/depth/height` 或 `height/dir/pnt` 选项混用（`E_ARGS_FORM`）。`segments` 只影响预览网格；导出的 STL 密度需要在 CLI `run` 传 `--linear-deflection` / `--angular-deflection`。