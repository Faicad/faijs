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

根因：轮廓间隙超过闭合阈值。错误带轮廓/段号、间隙值与修复提示。`snapTolerance` 是相邻 line 端点与弧-弧接头的位移预算（<= 1e-6 mm；后一段参数弧按 `fit: 'endpoints'` 投影）；吸附后残余间隙仍须 <= 1e-7 mm。`close: true` 只桥接不超过 `closeMaxGap`（mm，默认 `0.001`）的数值缺口，更大缺口抛 `E_PROFILE_OPEN`；相邻段方向写反会被直接点出。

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

根因：某段缺少该 `kind` 必需字段，或携带了不支持的字段。诊断会把缺失项与不支持项分段列出；`check()` 对静态可解析的轮廓跑同一套字段校验。`clockwise` 有专属提示：它已被布尔字段 `ccw` 取代且极性相反，仅把 `kind: 'arc'` 改成 `centerAngleArc` 还不够。

正确写法：line 提供两个端点（`x1, y1, x2, y2`），弧/spline 按对应段型提供精确字段：

```js
const seg = { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: 0, endAngle: Math.PI, ccw: true }
```

## E_PROFILE_SELF_INTERSECT

最小复现：

```js
const p = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 20 },
  { kind: 'line', x1: 20, y1: 20, x2: 0, y2: 20 },
  { kind: 'line', x1: 0, y1: 20, x2: 20, y2: 0 },
  { kind: 'line', x1: 20, y1: 0, x2: 0, y2: 0 },
] }] })
```

根因：闭合轮廓自交或含重叠/重复段；挤出这种轮廓可能静默产出 `V=0.00` 或错误体积。非相邻段的横截相交会被拒绝；相邻段共享接头端点合法，合法优弧本身不误伤。`check()` 对纯直线字面量轮廓提前报错并带源码行号；其它情况在 `run` 拦截。

正确写法：按错误给出的段索引与交点修正环顺序、弧侧（`ccw`/`direction`，或把 `threePointArc` 中点放到预期一侧），或删掉重复段：

```js
const p = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
  { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 20 },
  { kind: 'line', x1: 20, y1: 20, x2: 0, y2: 20 },
  { kind: 'line', x1: 0, y1: 20, x2: 0, y2: 0 },
] }] })
```

## E_PROFILE_ARC_DEGENERATE

最小复现：

```js
const loop = { segments: [{ kind: 'centerStartEndArc', cx: 0, cy: 0, x1: 10, y1: 0, x2: -10, y2: 0, direction: 'short' }] }
```

根因：两端点恰为直径两端（半圆），`short` / `long` 有歧义。错误附带可直接替换的 `threePointArc` 修复模板，弧中点落在圆上。

正确写法：替换为给出的 `threePointArc` 模板，或显式写 `direction: 'ccw' | 'cw'` / `ccw: true | false`：

```js
const arc = { kind: 'threePointArc', x1: 10, y1: 0, xm: 0, ym: 10, x2: -10, y2: 0 }
```

## E_EXTRUDE_UNKNOWN_OPTION

最小复现：

```js
let sk = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 }, { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 }, { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }] })
let s = cad.extrude(sk, { amount: 5 })
```

根因：给 `extrude` 传了未知且非 undefined 的选项键；`check()` 与 `run` 都会在读取 `length` 得到 `undefined` 之前报错。hint 会给出最接近的合法键（`amount` → `length`）。

正确写法：使用文档中的选项名，例如 `length`、`both: true` 或 `through: true`：

```js
let sk = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 }, { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 }, { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }] })
let s = cad.extrude(sk, { length: 5 * MM })
```

## E_DIM_DIVIDE_BY_UNIT

最小复现：

```js
let ratio = (10 + 2) / (4 * MM)
```

根因：规则只拒绝确证为裸数除以带量纲值。被除数量纲未知（如含 `Math.sin` 的推导链）时放行；`length / length` 比值合法通过。

正确写法：让两侧同为带量纲值并把比值当作无量纲数，或给被除数保留单位：

```js
const a = 10 * MM
const b = a * Math.sin(0.5)
const ratio = (b + a) / a
```