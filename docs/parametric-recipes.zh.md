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

边界：两侧都是参数弧时不要依赖 `snapTolerance`；改用 `threePointArc` 或 `centerStartEndArc({ fit: 'endpoints' })` 并给精确端点。残余间隙超过 `WIRE_JOIN_TOL`（1e-7 mm）会报 `E_PROFILE_OPEN`/`E_PROFILE_WIRE_TRUNCATED`。