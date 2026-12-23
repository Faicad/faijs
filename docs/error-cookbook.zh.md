# faijs 错误码手册

[English](error-cookbook.md) | 中文

> faijs 运行期错误的「最小复现 → 根因 → 正确写法」。每条配方与当前源码行为一致；错误文案变化时两侧文档与回归测试一并更新。

## E_VALUE

最小复现：

```js
const loop = { segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }] }
```

根因：某个值未通过范围/类型/定义域校验（角度槽位漏写单位也会落入此类）。

正确写法：传合法值，角度显式带单位：

```js
const loop = { segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: DEGREE(0), endAngle: DEGREE(180), ccw: true }] }
```

## E_SYNTAX

最小复现：

```js
let a = cad.box(10, 10, 10) let b = cad.box(5, 5, 5)
```

根因：faijs 脚本一行只能写一条语句，同一行出现第二条语句会被拒绝；在 `forEach`/`map` 回调里调用 `cad.*` 也会因控制流限制被拒绝。

正确写法：语句分行，重复用局部 `const` 数组加 spread 或 `cad.pattern`：

```js
let a = cad.box(10, 10, 10)
let b = cad.box(5, 5, 5)
const legs = [a, b]
let u = cad.union(a, ...legs)
```

## E_STATEMENT

最小复现：

```js
for (let i = 0; i < 3; i++) { cad.box(1, 1, 1) }
```

根因：语句 DSL 不允许 `for` / `switch` / `try`；分支用 `if`，重复用阵列 op。

正确写法：显式写多条语句，或使用 `cad.pattern`。

## E_REFERENCE

最小复现：

```js
let b = cad.box(10, 10, 10)
let c = cad.translate(missing, [1, 0, 0])
```

根因：引用了未声明变量或不存在的变量。

正确写法：先声明后使用；重新赋值时每步用新变量名。

## E_DIM_BARE_NUMBER

最小复现：

```js
let b = cad.box(10, 10, 10)
```

根因：裸数字维度能运行但会提示单位不显式。

正确写法：显式携带单位：

```js
let b = cad.box(10 * MM, 10 * MM, 10 * MM)
```

## E_DIM_MISMATCH

最小复现：

```js
let b = cad.box(10 * MM, 0.5 * INCH, 10)
```

根因：维度混入不兼容的单位表达式或产生非法长度。

正确写法：所有坐标统一到同一单位尺度（内部单位是 mm）：

```js
let b = cad.box(10 * MM, 12 * MM, 10 * MM)
```

## E_FILLET_NO_EDGES

最小复现：

```js
let f = cad.fillet(cad.box(10, 10, 10), 1)
```

根因：省略或传空 `edges`；圆角 op 要求显式边选择。

正确写法：传 `'all'`、数组或选择器字符串：

```js
let f = cad.fillet(cad.box(10, 10, 10), 1, { edges: 'all' })
```

## E_SELECTOR_EMPTY

最小复现：

```js
let f = cad.fillet(cad.box(10, 10, 10), 1, { edges: '>Z' })
```

根因：选择器零命中；错误会给出总边数与过滤计数以便修正选择器。

正确写法：使用该形状确实存在的选择器，例如 `'>Z or <Z or |Z'`。

## E_PROFILE_OPEN

最小复现：

```js
const p = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }] }] })
```

根因：轮廓间隙超过闭合阈值。错误带轮廓/段号、间隙值与修复提示。`snapTolerance` 仅是相邻 line 端点的位移预算（<= 1e-6 mm），吸附后残余间隙仍须 <= 1e-7 mm；两侧都是参数弧时不吸附。

正确写法：显式闭合，或在报错位置补修复段（`threePointArc` / `centerStartEndArc({ fit: 'endpoints' })`）：

```js
const p = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 0, y2: 0 }] }] })
```

## E_PROFILE_WIRE_TRUNCATED

最小复现：

```js
const p = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 0, y2: 0 }] }] })
let e = cad.extrude(p, 5)
```

根因：`makeWire` 对端点间隙超过 `WIRE_JOIN_TOL`（1e-7 mm）的边会静默截断，产生开放轮廓或零实体挤出；守卫改报 `E_PROFILE_WIRE_TRUNCATED` 而不是静默返回空几何。

正确写法：在 `profile`/`extrude` 前把轮廓端点对齐到 `1e-7 mm` 内（如上面的显式闭合线）。

## E_PROFILE_ARC_INCONSISTENT

最小复现：

```js
const loop = { segments: [{ kind: 'centerStartEndArc', cx: 0, cy: 0, radius: 1, startAngle: 0, endAngle: Math.PI, x3: 5, y3: 5 }] }
```

根因：给定圆心/半径与起止点不一致。`fit:'strict'` 拒绝任何不等距；`fit:'endpoints'` 仅在圆心投影位移与半径变化 <= 1e-4 mm 时放行。

正确写法：三点精确用 `threePointArc`，端点为真值时用 `centerStartEndArc({ fit: 'endpoints' })`：

```js
const arc = { kind: 'threePointArc', x1: 1, y1: 0, x2: 0, y2: 1, x3: -1, y3: 0 }
```

## E_PROFILE_SEG_FIELD

最小复现：

```js
const seg = { kind: 'line', x1: 0, y1: 0 }
```

根因：某段缺少该 `kind` 必需字段。

正确写法：line 提供两个端点（`x1, y1, x2, y2`），弧/spline 按对应段型提供精确字段。