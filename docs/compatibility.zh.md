# faijs 兼容写法与多形态入参清单

[English](compatibility.md) | 中文

> 核对日期：2026-12-19。本文是**兼容层账本**，记录当前运行时真实接受的所有同义写法、参数别名、多形态入参与历史数据读取兼容；**不是正式接口文档**。正式接口仍以 JSDoc、`docs/api-contract.*.md`、`docs/op-index.*.md` 为准，正式文档不展开兼容名。
>
> 核对范围：`packages/core/src/api/`、`packages/core/src/extra/ops/`、`packages/core/src/step/`、`packages/core/src/topology/naming/`、`packages/core/src/sketch/`、`packages/core/src/units.ts`。未在源码找到实现的说法单独列为“未支持/已移除”，不做推断。

## 1. 总原则

1. **标准写法只有一份**；兼容写法只做无歧义归一化，必须落到同一个标准实现。
2. **不猜冲突**：标准名与别名同时出现且值不同 → 抛 `E_OPTION_CONFLICT`（基元落位点为 `E_ARGS_DUP`；草图字段为 `E_SKETCHC_ALIAS_CONFLICT`；pattern 规则为 `E_PATTERN_MODE`），错误提示给标准写法。
3. **别名不进正式文档/提示词/参数表**；只在本清单和兼容测试中记录。
4. **操作名别名静态声明**：在 `packages/core/src/api/api-namespace.ts` 的 `createApiNamespace()` 返回字面量里直接写属性（同名冲突编译期报错），由 `scripts/gen-ops-api-inventory.ts` 的 `NON_OP_SYMBOLS` 和 `role-vocab` 的规范名过滤列表挡在生成文档之外；symbol table 收录别名以通过脚本静态检查。
5. **异常默认值**：能无损归一就接受；不同值冲突则报错；未知字段不吞，由现有 schema/check 报错并给“标准写法”提示。

---

## 2. API 函数名别名（`cad.*`）

| 正式名 | 兼容名 | 说明 / 来源 |
|---|---|---|
| `cad.validateSolid` | `cad.checkShape` | 同一实现；`validate-solid.ts` |
| `cad.evolution` | `cad.history`、`cad.lineage` | 同一实现，返回 `ShapeEvolution`；`evolution.ts` |
| `cad.containsPoint` | `cad.isInside` | 同一 bool 判定；`point-query.ts` |
| `cad.import_step` | `cad.importStep` | 操作名 camelCase 兼容；`api-namespace.ts` |
| `cad.subtract` | `cad.cut` | 布尔差集；`boolean.ts` |
| `cad.union` | `cad.fuse` | 布尔并集；`boolean.ts` |
| `cad.createSketch` | `cad.sketch` | 草图 op 历史脚本键，同可调用体；`api-namespace.ts` + `sketch/op-names.ts` |
| `asm.solve()` | `asm.do_assemble()` | `cad.assembly()` 返回对象上的实例方法，完全同义；`extra/ops/compound.ts` |

补充：

- `cad.assembly()` 返回的 compound 上还有 `add_constraint()`；当前是 ABI 兼容 no-op（约束实际从 `cad.assembly({ constraints })` 读取），保留是为了历史编译产物 `ctx.<asm>.add_constraint({...})` 不崩。
- `cad.rayCast`（`castRays` 的别名）在方案里列为 P2 按需项，**当前未实现**。

---

## 3. 参数名 / 字段别名

### 3.1 基元落位点（`anchor.ts`）

| 图元 | 正式名 | 兼容键 | 冲突行为 |
|---|---|---|---|
| `box` / `cylinder` / `cone` / `sphere` | `pnt` | `box`/`cylinder`/`cone` 旧键 `at`；`sphere` 旧键 `center` | 值与 `pnt` 一致则接受；不同报 `E_ARGS_DUP`；非法值报 `E_INVALID_PNT` |

`pnt` 只收 `[x, y, z]` 三元数组；旧键只在运行时兜底读取，不进入正式文档。

### 3.2 定向基元与轴（`primitives.ts`、`option-normalize.ts`）

| 位置 | 正式名 | 兼容名 | 规则 |
|---|---|---|---|
| `cylinder` / `cone` 朝向 | `dir` | `direction`、`axis`、`direct` | 归一为 `dir`；支持 `[x,y,z]` 或 `{x,y,z}`；零向量报 `E_PRIMITIVE_ZERO_DIR`；不同值冲突报 `E_OPTION_CONFLICT` |
| `cylinder` / `cone` 圆周分段 | `nRad` | `segments` | `segments` 为 OpenSCAD 风格兼容键；规范值仍是 `nRad` |

### 3.3 拔模（`draft.ts`）

| 位置 | 正式名 | 兼容名 / 多形态 | 规则 |
|---|---|---|---|
| 顶部中性面 | `neutral` | `neutralPlane` | 二选一；冲突报 `E_OPTION_CONFLICT` |
| `neutral` 内落点 | `point` | `origin` | 冲突报 `E_OPTION_CONFLICT` |
| `neutral` 内法向 | `normal` | `direction` | 冲突报 `E_OPTION_CONFLICT`；支持 `[x,y,z]` / `{x,y,z}` |
| 拔模角 | `angleRad` | 单值 `number` 或与 `faces` 等长的 `number[]` | 弧度；`normal` 缺省取归一化 `pull` |

### 3.4 切平面 / 面参数（`split-by-plane.ts` 等）

| API | 正式名 | 兼容名 | 规则 |
|---|---|---|---|
| `cad.splitByPlane(shape, plane)` | `{ point, normal }` | `{ origin, normal }`、`{ point, direction }`、`{ origin, direction }` | `point`/`origin` 互斥同义，`normal`/`direction` 互斥同义；向量支持 `[x,y,z]` / `{x,y,z}`；冲突报 `E_OPTION_CONFLICT` |
| `cad.split(shape, tools)` | `Shape[]` | `{ tools: Shape[] }` | 二者等价；其他形态报错提示两种写法 |

平面对象的通用归一化助手是 `api/internal/option-normalize.ts`；`draft.neutral` 与 `splitByPlane.plane` 使用同一口径。`sectionByPlane` 当前接受自己的 `{ point, normal }` 形式，未走该别名助手。

### 3.5 回转 / 轮廓 / 草图字段

| API / 数据 | 正式写法 | 兼容写法 | 说明 |
|---|---|---|---|
| `cad.revolve` 轴心 | `axisPoint` | `at` | 旧键；`at` 为 `[x,y,z]` 数组 |
| `cad.profile` 圆弧段 | `kind: 'centerAngleArc'` / `'centerSweepArc'` / `'centerStartEndArc'` / `'threePointArc'` 等 | 旧 `kind: 'arc'`（`ProfileArcSeg`） | 旧形态给端点 `x1,y1,x2,y2`，可带 `cx,cy,r,ccw`；与当前弧类型冲突/自相矛盾时报错（`profile.ts`） |
| `cad.profile` 轮廓 | `Blueprint` / `Blueprint[]` / 轮廓数组 | 多边形环数组可嵌套一层（外轮廓 + 孔） | `flattenContours` / `toContourBlueprints` |
| 草图图元字段（`createSketch` 与 `beginSketch` 共用 `normalizeShape`） | `w` / `d` / `r` / `rx` / `ry` / `n` / `a1` / `a0` / `cx` / `cy` | `width`/`x`/`xLen`→`w`；`depth`/`height`/`y`/`yLen`→`d`；`radius`→`r`；`radiusX`/`a`→`rx`；`radiusY`/`b`→`ry`；`sides`→`n`；`baseAngle`→`a1`；`startAngle`/`endAngle`→`a0`/`a1`；`at: [x,y]`→`cx`/`cy` | 主名与别名数值不同报 `E_SKETCHC_ALIAS_CONFLICT` |
| 草图挖孔 | `mode: 's'` | `hole: true` | `hole:false` 归一为未声明 `mode`；`hole:true` → `mode:'s'`；与非 `'s'` 的 `mode` 同给报 `E_SKETCHC_ALIAS_CONFLICT` |
| pattern 规则模式 | `mode: 'linear' \| 'polar' \| 'grid' \| 'sites'` | `kind`、`type` | 三个键都接受，大小写不敏感；同时出现且不一致报 `E_PATTERN_MODE` |

### 3.6 STEP 导入与导出（`import-step.ts`、`export-step.ts`）

| 位置 | 正式写法 | 兼容写法 | 规则 |
|---|---|---|---|
| 装配导入 | `assembly: true` | `as: 'assembly'` | 都请求 XCAF 装配读入并返回结构化 compound；冲突值报 `E_OPTION_CONFLICT` |
| 操作名 | `cad.import_step` | `cad.importStep` | 见 §2 |
| `heal` | `heal: 'auto'` / `true` / `false` / `{ maxTolerance?, sew?, unifySameDomain?, fixOrientation? }` | 顶层历史键 `maxTolerance` / `sew` / `unifySameDomain` / `fixOrientation` 在 `heal` 存在时合并入 heal 配置 | 未给 `heal` 时顶层历史键不单独生效；其他值报 `E_ARGS` |
| 导出 | `exportStep(shape, options?)` | 无别名；固定返回/写文件形态 | `exportStepInfo` 不另设别名 |

### 3.7 装配约束（`extra/ops/compound.ts`、`api/assembly/normalize.ts`）

| 位置 | 正式写法 | 兼容写法 |
|---|---|---|
| 约束类型 | `type: 'mate'` | 旧 `type: 'face_mate'`，字段 `fixedPartName`/`fixedFace`/`movingPartName`/`movingFace` 会重排为 `mate` 的 `a`/`b` |
| 面实体引用 | `{ part, face: { topoRef } }` | `{ part, face: { surfaceType?, center, normal } }` 旧快照（面向历史持久化脚本） |
| 边实体引用 | `{ part, edge: { topoRef } }` | `{ part, edge: { axis: { origin, direction } } }` 旧快照 |
| 成员名/成员表 | `members: Shape[]` 或位置参数 | 历史 IR 可传字符串成员名数组（经 `keep()` 反查） |
| 求解方法 | `solve()` | `do_assemble()` |

装配约束角度字段采用显式互斥双输入 `valueDeg` / `valueRad`（旧裸名 `value` 已删除；同给报 `E_ANGLE_UNIT_CONFLICT`，都未给报 `E_ANGLE_MISSING`）；求解器内部统一弧度，`parallel` / `perpendicular` 使用 0 / π。

---

## 4. 多形态入参（同一参数接受多种数据格式）

### 4.1 通用位置形态 / 对象形态

- `api/internal/dual-form-args.ts`：首参为 plain object（非 Shape、非数组、非句柄）按对象形态映射，否则按参数表顺序做位置形态。例如 `cad.box(10, 20, 30, ...)` 与 `cad.box({ width, depth, height, ... })`（具体参数表以生成投影为准）。
- 槽位类型校验只认 `number` / `angle` / `vec3`（数组形式）/ `object`；对象 `{x,y,z}` 只在 `option-normalize` 的向量归一化点接受（`draft.neutral`、`cylinder/cone.dir`、`splitByPlane.plane` 等），不是所有 vec 槽位通用。

### 4.2 布尔操作数与布尔 op

覆盖 `cad.union` / `cad.subtract` / `cad.intersect` / `cad.cut` / `cad.fuse` / `cad.boolean`：

| 写法 | 示例 / 规则 |
|---|---|
| 标量 | `cad.union(a, b)` |
| 数组与一层嵌套数组 | `cad.union([a, b])`、`cad.union([[a, b], c])`（递归展平） |
| 变参 / `...spread` | `cad.subtract(base, t1, t2)`、`const ts=[...]; cad.subtract(base, ...ts)`（前端要求可静态求值的数组/参数） |
| 单元素 `[base]` | 布尔并/交自身会因少于两个操作数报错；差集可接收 |
| 对象 bundle | `subtract({ base, tools })`、`union({ shapes: [...] })`、`boolean({ base \| args, tools, kind, options })` |
| 空工具数组 | `subtract(base, [])` 返回原部件并报告 `I_BOOLEAN_EMPTY_TOOLS`；`union/intersect` 零输入报错 |
| 操作类型字符串 | `cad.boolean(..., kind)` 大小写不敏感；`subtract` / `cut` → 差集；`unite` / `union` / `fuse` → 并集；`intersect` / `common` → 交集（OCCT 原词 `fuse` / `cut` / `common` 与脚本动词均接受） |

### 4.3 拉伸 `cad.extrude`

- 位置形态：`cad.extrude(face, 10)`（长度，前向）或 `cad.extrude(face, [x,y,z])`（向量 = 方向 × 长度）。
- 对象形态：`cad.extrude(face, { length, normal, mode, upTo, backwardLength, backwardUpTo, both, through, combine, baseFeature, ... })`。
- `upTo` 多形态（`api/up-to.ts`）：面选择器或 `'first'\|'last'\|'next'` 字符串 / 旧 `{ plane: { point, normal } }` / 带 `hint` 的 `FaceTopoRef` / `{ kind: 'distance'\|'face'\|'selector'\|'extent'\|'plane', ... }` 规范形态；`upTo` 目标当前只支持平面，非平面 face/selector 目标报 `E_UP_TO_NONPLANAR_TARGET`（不是数字形态，长度请用 `length`）。
- `through` 多形态：`true`、`'forward'\|'backward'\|'both'`、`{ direction?, margin? }`；要求 `combine:'cut'` 且提供 `baseFeature`；`through` 与 `length`/`both`/`upTo` 等互斥，冲突报 `E_EXTRUDE_THROUGH_CONFLICT`。

### 4.4 平面 / 命名平面 / 坐标系

- `plane-frame.ts` 与 `sketch-on-plane.ts` 的平面输入：
  - 命名平面字符串：`'XY'`、`'YZ'`、`'ZX'` 等（及对应反向命名），由 `namedPlane` 解析。
  - `{ plane }` / `{ name }`（`name` 为旧写法，运行期兼容）。
  - 框架对象：`{ origin, normal, xAxis }`（`origin` 也可写成三元数组/对象向量）。
  - 命名平面 + 偏移：`{ plane, origin?, offset? }`。
- 坐标系 `cad.sketchOnPlane` 还接受 `point`/`normal` 等已有字段；具体以 `sketch-on-plane.ts` 类型为准。

### 4.5 草图（`cad.createSketch` 与 `cad.beginSketch` 链式 builder）

- `cad.beginSketch()` / `cad.beginSketch('XY')` / `cad.beginSketch({ plane, as })` / `cad.beginSketch({ origin, normal })`。
- builder 方法支持**位置参数**与对象字面量：
  - `sk.rect(60, 40)` = `sk.rect({ w: 60, d: 40 })`；`sk.circle(5, { at:[10,10] })`。
  - 顺序：`rect`/`slot` `w,d`；`roundedRect` `w,d,r`；`circle` `r`；`ellipse` `rx,ry`；`polygon` `n,r`；`trapezoid` `w,h,a1`；`line` `from,to`；`polyline`/`bspline` `pts`；`arc` `cx,cy,r,a0,a1`；`point` `x,y`。
- 游标方法 `moveTo(x,y)`、`lineTo(x,y)`、`arcTo(r,x,y,ccw?)` 的点可写 `[x,y]` 或两个数字。
- `cad.sketch` 是 `cad.createSketch` 的兼容函数名；对象式 `shapes[]` 与链式 builder 都走 `normalizeShape` 别名归一。

### 4.6 `cad.sections`

`cad.sections` 参数多形态（`api/sections/contract.ts`）：

- `plane`：二选一：`{ axis: 'x'|'y'|'z' }`（offset 由 levels 给）或 `{ point: [x,y,z], normal: [x,y,z] }`；两者同给/都不给报 `E_SECTIONS_BAD_PLANE`。
- `levels`：单个数值、数值数组、`{ from, to, count }`、`{ from, to, step }`（`expandLevels`）。
- 返回结果中弧段同时带标准字段 `{ cx, cy, r, startDeg, endDeg, ccw }` 与派生只读字段 `{ x1, y1, x2, y2, xm, ym, sweepDeg }`，以及弧度等价字段 `startRad`、`endRad`、`sweepRad`（记录型输出可同时给出度与弧度等价字段；其余输入仍统一弧度）。
- `profileFromRings(set, { exact: true })` 可直接把 `sections` 结果转回 profile 轮廓，避免手工转写弧参数。

### 4.7 选择器与拓扑引用

- 面选择器字符串：`>X`、`<X`、`>Y`、`<Y`、`>Z`、`<Z`；`+X/-X/+Y/-Y/+Z/-Z` 是等价别名；带索引后缀如 `>Z[-2]`；六个 CadQuery 命名视图 `front/back/left/right/top/bottom` 映射到对应轴选择器（`cadquery-selectors/face.ts`）。
- 大量接收面的 op（`shell.openFaces`、`draft.faces`、`fillet`/`chamfer` 的边等）同时接受选择器字符串、字符串数组、`FaceTopoRef`/`EdgeTopoRef` 数组；网格链在特定位置允许 1 起序号（具体以各 op 校验为准）。
- 拓扑引用 V1→V2 数据兼容（`topology/naming/migrate.ts`）：旧 `role` 前缀（如 `box:top` / `cylinder:lateral` / `extrude:face_3`）读取时去前缀成为 `top` / `lateral` / `face_3`；`origin` 原样保留；迁移幂等。旧表 `RoleEntry` 里裸 hash 数组也按 `{ hashes }` 读入并归一。

### 4.8 装配 / 组合

- `cad.group` / `cad.assembly` 成员形态：
  - 对象形态：`cad.group({ name?, members? })`、`cad.assembly({ name?, members, constraints, joints, drive, memberColors, solver })`；`members` 为 Shape 数组，历史 IR 可传字符串成员名。
  - 位置参数：`cad.group(a, b, c)`、`cad.assembly(a, b, c)`。
  - 直接数组：`cad.assembly([a, b])` → 归一成 `members`。
  - 约束集合也可为空；空约束对象兼容。
  - **不支持 `new Map()`，也不支持 `{ partA: shape, partB: shape }` 这种成员映射表**。源码 `normalizeGroupCall` 只处理数组/对象成员数组/位置参数；若需要 map 形式应视为新增需求，不是已有兼容写法。
- `EntityRef` 四种形态：`{ part, face }`、`{ part, edge }`、`{ part, point }`、`{ part, faceIndex }`（1 起，调试简写）；`face`/`edge` 内又支持 `{ topoRef }` 或上述旧快照。

### 4.9 外部数据 / 资源 / 文字与历史兼容

| 位置 | 兼容形态 | 说明 |
|---|---|---|
| `cad.svg_extrude` / `cad.dxf_extrude` | `params.svg` / `params.dxf` 可为**资产 key**（推荐）或整份 SVG/DXF 文本 | `extra/ops/svg-extrude.ts`、`dxf-extrude.ts` |
| `cad.text` | `cad.text({ text, size, depth, ... })`；兼容 `cad.text(part0, { text, size, depth, ... })`（输入被忽略） | `extra/ops/text.ts` |
| `cad.load` | 仅 `load` 一个函数；`loadFile`/`loadUrl`/`loadByKey` 已删除，不再接受 | `extra/ops/load.ts` 注释 |
| `fai_drill` 螺纹 | 新描述串 `thread: 'M16-6H↧18'`；旧三键 `screwSystem` + `screwSpecIdx` + `screwThread`（三键单独使用仍可用；与 `thread` 同给报 `E_ARG`） | `extra/ops/fai_drill.ts` |
| PMI 外部读入 | `note`/`techNote`/`surfaceFinish` 旧 `kind`；`textureDirection`→`lay`、`method`→`productionMethod`；ASME GD&T `circularity`→`roundness`、`concentricity`→`coaxiality`、`profileLine`→`lineProfile`、`profileSurface`→`surfaceProfile`；`theoreticalExact:true`→`dimType:'theoreticallyExactDimension'` | `api/pmi/kind-alias.ts` 只读迁移，不提供旧名写回 |
| 单位/角度语法 | `DEGREE(x)`（推荐）；旧乘法写法 `x * DEGREE` / `x * RADIAN` 仍可运行但已 `@deprecated`；`RADIAN(x)` 原样返回 x | 当前默认角度单位为弧度；`DEGREE`/`RADIAN` 均可调用；`x / RADIAN` 静态报 `E_DIM_DIVIDE_BY_UNIT`；`setUnits({ angle: 'degree' })` 把裸角度实参包装为 `DEGREE(<源>)` |

---

## 5. 明确未支持 / 已移除（不要当兼容写法使用）

- 基元旧的 `at`/`align`/`centered` 组合契约已删除：`at` 只是 `pnt` 的运行时旧键；`align`/`centered`/`size` 等旧参数会报 `E_ARGS_REMOVED`（`primitives.ts`）。
- `loadFile` / `loadUrl` / `loadByKey` 已删除，统一 `cad.load`。
- `cad.classifyPoint` 四态点分类、`cad.castRays` L1 桥接和 `cad.rayCast` 别名按方案属 P2 按需项，当前未实现。
- `cad.assembly` 的 `Map` / 键值成员表不是现有能力（见 §4.8）。
- `cad.rayCast` 等未落地别名不要写给用户；新增兼容名必须先补等价测试、冲突测试，并同步更新本清单。

## 6. 维护检查清单

新增/修改兼容写法时逐项确认：

1. 标准实现只有一处，别名/多形态最终折叠到标准参数。
2. 别名冲突抛既有错误码并带标准写法提示；同步 `E_OPTION_CONFLICT` / `E_ARGS_DUP` / `E_SKETCHC_ALIAS_CONFLICT`。
3. 别名不进入 JSDoc、提示词、`ops-api-inventory`、`api-contract`、`api.d.ts`；本清单与兼容测试例外。
4. 操作名别名在 `api-namespace.ts` 静态声明，加入生成器隐藏名单，确保同名冲突编译期报错。
5. 补等价测试（与标准写法结果一致）和冲突测试；历史数据迁移只读、幂等。
6. 同步更新本清单。