# STEP 逆向暴露的 faijs P0/P1 改进开发计划

> 2026-12-17｜状态：已落地
> 范围：
>
> `D:\Faicad\faijs-step\docs\逆向工作总结与faijs改进建议.md`
>
>  中的 P0（1–4）与 P1（5–9）建议。

## §0 用户原话

> 好的，把你的 P0 和 P1 的建议，单独在 faijs 项目写一份开发计划。写清楚需求和 api 设计等细节。
> 你的方案里的 4 和 5，是否可以通过草图拉伸来完成，是否更方便，因为可以选择底面和方向。
> plane:'XZ' 法向为 -Y， 而‘ZX' 就是 + Y, 这点你知道吗？你读哪些 faijs 文档？
> 解释：06 的 rebuilt 出现 4 个 solid，但脚本运行没有在早期明显提示 “布尔结果分裂为多个实体”；
> 我不是太懂你的文档，不清楚你每个功能，到底变更了哪些地方？你需要从使用者的角度来写、调用方的角度来写。写变化的部分。实现细节放到具体实施章节。

## §1 怎么读这份文档

这份文档只回答三件事：**你现在怎么写、改完以后怎么写、旧脚本会不会受影响**。每项先列调用方能看到的变化、标准调用方式和报错 / 诊断；内部函数、算法、改哪些源码文件和测试放在最后的「§5 实施章节」，不写进功能说明。

本计划只写方案，不改代码。`fai_run.mjs`、`compare_steps.mjs` 属于 `D:\Faicad\faijs-step` 仓，本文只定义调用方契约，代码改动在实施章节中单独标注归属。

## §2 变更总览



| 编号   | 调用方能看到的变化                                                                                                          | 旧脚本是否受影响                                               | 主要入口                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| P0-1 | Loft 明确并锁定 `ruled` 默认语义；新增 `diagnose` 输入诊断和截面 warning / 报错定位                                                       | 不破坏；只有开启 `diagnose` 才多输出信息                             | `cad.loft` / `cad.loftAdvanced`                                                              |
| P0-2 | 布尔结果多 solid 默认警告；新增 `expectSolids`；新增 `validateSolid` 的 solid 数 / 有效性 / 容差报告；`fai_run`、`compare_steps` 强校验 solid 数 | 合法多 solid 脚本会多一条 warning，可用 `expectSolids:'any'` 关闭    | `cad.union/subtract/intersect/boolean`、`cad.validateSolid`、`fai_run.mjs`、`compare_steps.mjs` |
| P0-3 | 草图坐标系可由 `faceFrame` 取得；`plane+origin/offset` 可直接使用；拉伸支持有符号 `length`、`both` 对称拉伸和 `through` 贯穿切削                    | 旧写法继续可用；`mode` 等旧写法只保留运行时兼容                            | `cad.faceFrame`、`cad.beginSketch`、`cad.extrude`                                              |
| P0-4 | 草图 / 轮廓统一平面写法；`diagnose` 输出本地坐标到世界坐标映射；新增 `cad.planeFrame`                                                         | 不破坏；旧 `plane:'XZ'/'ZX'` 方向不变                           | `cad.profile`、`cad.beginSketch`、`cad.createSketch`、`cad.sketchOnPlane`、`cad.planeFrame`      |
| P1-5 | 新增标准 API `cad.setUnits({ length, angle })` 设置本脚本默认单位；裸数字警告合并为一次执行最多一条 | 不调用 `setUnits` 的旧脚本几何不变，仅警告从逐条变为一条聚合提示；`--quiet-warnings` 只影响终端展示 | `cad.setUnits`、CLI、`fai_run.mjs` |
| P1-6 | 禁止循环的报错直接给出可复制的 `map` / `flatMap` / `reduce` 写法，并带 `hint`                                                          | 错误码和禁用规则不变，错误文案升级                                      | faijs 解析 / 检查                                                                                |
| P1-7 | `import_step` 新增 `heal:'auto'` / `heal:true` 及容差诊断；默认导入几何不变                                                        | 不传 `heal` 时行为不变                                        | `cad.import_step`                                                                            |
| P1-8 | `compare_steps` 新分级状态、原因码、阶段进度和超时；布尔发散不再当主布尔差；solid 不一致直接失败                                                        | 旧 JSON 字段保留；新的 `GEOMETRY_EQUIVALENT_UNVERIFIED` 默认非零退出 | `compare_steps.mjs`                                                                          |
| P1-9 | `exportStep` / `exportStepInfo` 默认不再打印 OCCT 传输统计；新增 `quiet:false` 或 CLI `--verbose-occt` 打开日志                      | 默认终端输出变干净；STEP 文本逐字节不变                                 | `cad.exportStep`、`cad.exportStepInfo`                                                        |

## §3 逐项变更：调用方视角

### 3.1 P0-1 Loft 默认插值与诊断

**改完以后的标准行为**



* 省略 `ruled` 与显式写 `{ ruled: true }` 等价：按直线（ruled）蒙皮。需要平滑放样必须显式写 `{ ruled: false }`。当前源码注释已写缺省 `true`，但 17 号件实测出现过必须显式写 `{ ruled: true }` 才一致的情况，因此本项把「省略 === `{ruled:true}`」作为必须由测试锁定的契约；如现状不一致，按缺陷修到一致。

* 新增可选 `diagnose: true`。开启后在成功结果上额外输出截面信息；不开启时旧脚本输出不变。

* 截面顶点数不一致、相邻截面绕向相反、线性截面使用平滑插值时，会在对应操作上看到明确的 warning；底层放样失败时，错误消息会指出具体截面索引和原因。

**调用示例**



```
const body = cad.loft([s0, s1, s2], { ruled: true, diagnose: true })
const smooth = cad.loft([s0, s1, s2], { ruled: false })
```

**新增选项与诊断**



| 写法                             | 结果                                                       |
| ------------------------------ | -------------------------------------------------------- |
| 省略 `ruled` 或 `{ ruled: true }` | 直线蒙皮                                                     |
| `{ ruled: false }`             | 平滑蒙皮                                                     |
| `{ diagnose: true }`           | 多输出 `I_LOFT_INPUT`（截面数、每截面顶点 / 边数、绕向、是否线性排列）             |
| 顶点数不一致                         | `W_LOFT_SECTION_VERTEX_DIVERGENCE`，列出各截面顶点数，不阻断          |
| 相邻截面绕向相反                       | `W_LOFT_SECTION_WINDING_MISMATCH`，建议翻转其中一个截面             |
| 线性截面 + 平滑插值                    | `W_LOFT_SMOOTH_ON_LINEAR_STACK`，提示可显式写 `{ ruled: true }` |
| 放样失败                           | 保留 `E_LOFT_FAILED`，消息补 `section[i]` 索引、顶点数、是否闭合          |

**旧脚本影响**：不写 `ruled` 的脚本仍按默认直线蒙皮；不开启 `diagnose` 不会增加信息输出；只有截面存在上述可疑情况时多 warning，不改变成功 / 失败结果。

### 3.2 P0-2 布尔结果健康检查与多 solid 提示

**改完以后调用方能看到什么**



1. 布尔成功但结果分裂成多个 solid 时，默认出现一条 `W_BOOLEAN_MULTI_SOLID`，直接告诉你有几个 solid，并列出各 solid 的包围盒和体积。不再等到 compare 才发现 06 的 `1 vs 4`。

2. 想屏蔽或强制要求实体数时，用新增的 `expectSolids`：



```
const part = cad.union(a, b, { expectSolids: 1 }) // 结果不是 1 个 solid -> 报错 E_BOOLEAN_SOLID_COUNT_MISMATCH
const ok = cad.union(a, b, { expectSolids: 'any' }) // 合法的多 solid 并集：不警告、不报错
const diag = cad.subtract(a, b, { diagnose: true }) // 额外输出 I_BOOLEAN_DIAGNOSTICS（含 solid 明细与有效性）
```



1. 布尔恢复后结果仍不合法时，报 `E_BOOLEAN_INVALID_SHAPE`，不再把坏形状交给后续步骤。

2. `cad.validateSolid(shape)` 的报告新增字段，旧字段全部保留：



```
const r = cad.validateSolid(part, { perSolid: true })
r.solid_count      // 例如 4
r.is_valid         // true / false / null（内核无法查询时）
r.shape_type       // 'solid' | 'compound' | ...
r.tolerances       // { max_vertex, max_edge, outlier_vertices, outlier_edges }
r.solids           // perSolid:true 或 solid_count>1 时提供逐 solid 的 volume_mm3/box/is_valid
```



1. 命令行和比较工具的调用方变化：

* `fai_run.mjs <file> --expect-solids 1`：最终输出不是 1 个 solid 时退出非零，并打印每个 solid 的 bbox / 体积。

* `compare_steps.mjs A B`：A/B 的 solid 数不一致时直接判 `DIFFERENT`，原因写 `SOLID_COUNT_MISMATCH`，不再因为体积在容差内给 `EQUIVALENT`。

* `compare_steps.mjs A B --expect-solids 1`：额外要求 A、B 各自都是 1 个 solid。

**新增选项与结果**



| 写法                    | 结果                                                                          |
| --------------------- | --------------------------------------------------------------------------- |
| `expectSolids` 不传     | 多 solid 发一次 `W_BOOLEAN_MULTI_SOLID`；单 solid 无提示                             |
| `expectSolids: 'any'` | 完全关闭多 solid 警告                                                              |
| `expectSolids: N`     | 实际数量不等于 N 时抛 `E_BOOLEAN_SOLID_COUNT_MISMATCH`，details 含期望 / 实际 / 各 solid 摘要 |
| `diagnose: true`      | 成功时额外输出 `I_BOOLEAN_DIAGNOSTICS`，包含 `isValid`、`solidCount`、`solids[]`        |
| 恢复后仍非法                | 抛 `E_BOOLEAN_INVALID_SHAPE`                                                 |

**旧脚本影响**：合法单 solid 结果完全不受影响；合法的多 solid 结果（例如两个不相连 box 的并集）会多一条 warning，可用 `{ expectSolids: 'any' }` 关闭；其余几何与 `unify` 默认值不变。

### 3.3 P0-3 用 “草图 + 定向拉伸” 做方向特征

**主路径变化**：以后做定向孔、槽、凸台、筋，标准写法是选坐标系 + 画草图 + 定向拉伸，不再先摆一个 box/cylinder 再平移旋转。`box/cylinder/cone` 原语定位选项本轮暂不扩展（见 3.3.4），现有写法继续可用。

#### 3.3.1 从已有面直接取草图坐标系

新增 `cad.faceFrame({ on, face, xAxis?, flip? })`，返回可直接交给 `beginSketch` 的坐标系：



```
const frame = cad.faceFrame({ on: part0, face: '>Z' })
// frame = { origin, normal, xAxis, yAxis }

const hole = cad.beginSketch(frame)
  .circle(5, { hole: true })
  .extrude({ length: -20, combine: 'cut', baseFeature: part0 })

const fromPicked = cad.faceFrame({ on: part0, face: pickedFace, flip: true })
```



| 参数      | 含义                                    | 默认              |
| ------- | ------------------------------------- | --------------- |
| `on`    | 宿主形状                                  | 必填              |
| `face`  | 面选择器字符串（如 `'>Z'`）、拾取的面引用或 1-based 面序号 | 必填              |
| `xAxis` | 希望的面内 X 方向参考，会投影到面平面                  | 缺省自动取与法向不平行的世界轴 |
| `flip`  | `true` 时反转法向，并按右手系重算 `yAxis`          | `false`         |



* 原点取面中心；`normal` 沿面法向；返回值含 `origin`、`normal`、`xAxis`、`yAxis`。

* 选择器找不到 / 不唯一沿用面选择器报错；`xAxis` 与面法向平行时报 `E_FACE_FRAME_XAXIS_PARALLEL`。

#### 3.3.2 命名平面加原点 / 偏移

已核对 CadQuery `Workplane(inPlane, origin)` 与 `workplane(offset=...)` 的设计：平面名与方向表与 CadQuery `Plane.named` 完全一致，`origin` 是世界坐标，`offset` 沿平面正法向平移。faijs 按同样的写法组织调用：



```
// 1) 平面名（同 CadQuery Workplane("XY")）
cad.beginSketch('XY')

// 2) 平面名 + 世界原点（同 CadQuery Workplane("XZ", origin=(0,5,0))）
cad.beginSketch('XZ', { origin: [0, 5, 0] })
// 也可写成对象内字段，等价
cad.beginSketch({ plane: 'XZ', origin: [0, 5, 0] }) // normal = -Y

// 3) 沿法向偏移（同 CadQuery Workplane("ZX").workplane(offset=-5)）
cad.beginSketch('ZX', { offset: -5 })                // normal = +Y, 原点 (0,-5,0)
cad.beginSketch({ plane: 'ZX', offset: -5 })

// origin 与 offset 同时给：等价于先放到 origin，再沿法向偏移 offset
cad.beginSketch('ZX', { origin: [1, 0, 0], offset: 5 })

// 4) 显式坐标系（faijs 对任意面的补充形态）
cad.beginSketch({ origin: [0, 0, 10], normal: [0, -1, 0], xAxis: [1, 0, 0] })
```



* `origin` 采用世界坐标；有效原点 = `(origin ?? [0,0,0]) + offset * normal`；`offset` 单位 mm，正数沿该命名平面法向，负数反向。

* `plane:'XZ'` 仍是 `xDir=+X、yDir=+Z、normal=-Y`；`plane:'ZX'` 仍是 `xDir=+Z、yDir=+X、normal=+Y`，与 CadQuery 表一致，没有改变旧方向。

* `beginSketch` 的两个参数形态 `beginSketch('XZ', { origin, offset, diagnose })` 与 `beginSketch({ plane:'XZ', origin, offset, diagnose })` 都支持；`plane` 对象和显式 `{origin, normal}` 混写、非法平面名仍报明确错误。

* 对齐依据：CadQuery `Workplane(inPlane, origin)`、`workplane(offset=...)` 与 `Plane.named` 表（[https://cadquery.readthedocs.io/en/latest/classreference.html](https://cadquery.readthedocs.io/en/latest/classreference.html)）。

#### 3.3.3 拉伸支持有符号长度、对称拉伸和贯穿切削

已核对 CadQuery `Workplane.extrude(until, combine, both, ...)`：数值距离为正沿工作平面法向、为负反向；`both=True` 时关于草图面对称拉伸；贯穿切削由 `cutThruAll()` 表达。faijs 保持现有 `length`/`combine` 字段以兼容旧脚本，并补齐同样语义：



```
// 正数沿法向，负数反向（同 CadQuery extrude(until) 的数值正负语义）
const pad = cad.extrude(sk, { length: 10 })
const back = cad.extrude(sk, { length: -10 })

// 对称拉伸（对齐 CadQuery both=True）：length 为总长，法向两侧各 length/2
const sym = cad.extrude(sk, { length: 20, both: true })

// 贯穿切削（语义对齐 CadQuery cutThruAll()）：不用自己算长度，自动穿透 baseFeature，两侧各留 1mm 余量
const cutter = cad.extrude(sk, {
  combine: 'cut',
  baseFeature: part0,
  through: true,
})
const oneWay = cad.extrude(sk, {
  combine: 'cut',
  baseFeature: part0,
  through: { direction: 'forward', margin: 0.5 },
})
```



| 写法                                                                            | 含义                                                                                                                                      |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `length` 正数 / 负数                                                              | 沿 `normal` / 逆 `normal` 拉伸；`0` 或非有限数报 `E_EXTRUDE_ZERO_LENGTH`；数值正负语义对齐 CadQuery `extrude(until)`                                        |
| `both: true`                                                                  | 关于草图面对称拉伸，`length` 为总长、两侧各 `length/2`；对齐 CadQuery `extrude(..., both=True)`；与 `through` / `upTo` / `backwardUpTo` / `backwardLength` 互斥 |
| `through: true`                                                               | 等价 `{ direction: 'both', margin: 1 }`，从草图面两侧延伸到 `baseFeature` 包围盒外；语义对齐 CadQuery `cutThruAll()`                                         |
| `through: 'forward' \| 'backward' \| 'both'`                                  | 单侧或双侧贯穿；`margin` 缺省 1 mm，必须 ≥0                                                                                                          |
| `through` 与 `length` / `both` / `upTo` / `backwardUpTo` / `backwardLength` 同用 | 报 `E_EXTRUDE_THROUGH_CONFLICT`                                                                                                          |
| `both:true` 与 `upTo` / `backwardUpTo` / `backwardLength` / `through` 同用       | 报 `E_EXTRUDE_BOTH_CONFLICT`                                                                                                             |
| `through` 但未给 `baseFeature` 或 `combine` 不是 `'cut'`                            | 报 `E_EXTRUDE_THROUGH_REQUIRES_CUT`                                                                                                      |
| `diagnose: true`                                                              | 输出 `I_EXTRUDE_FRAME`：输入坐标系、解析方向、最终拉伸范围                                                                                                  |



* `combine: 'cut'` 对齐 CadQuery `extrude(..., combine='cut')`；现有的 `length` 负值 + `combine:'cut'` 即等价于 CadQuery `cutBlind` 的反向定长切削，不再另增 `cutBlind` 名称。

* 旧的 `mode:'backward'` 和 `backwardLength` 仍能运行；新文档和示例统一写有符号 `length`、`both` 或 `through`。

* 草图链 `.extrude(...)` 支持同一组选项；草图方向有疑问时打开 `diagnose:true` 就能看到实际方向和范围。

* 对齐依据：CadQuery `Workplane.extrude`、`cutThruAll`（[https://cadquery.readthedocs.io/en/latest/classreference.html](https://cadquery.readthedocs.io/en/latest/classreference.html)）。

#### 3.3.4 快捷原语的定位选项（本轮暂不支持）



* 本轮**不新增** `box` / `cylinder` / `cone` 的 `axis`、`anchor` 选项，也不新增 `cylinderBetween` / `coneBetween`。

* 现有原语定位语义保持不变：`box` 的 `pnt` 是包围盒最小角点，`cylinder`/`cone` 的 `pnt` 是底面轴心，`sphere` 的 `pnt` 是球心；需要自定义方向或底面时使用 §3.3.1–§3.3.3 的草图 + 定向拉伸主路径。

* 如后续需要补齐原语定位选项，单独开计划讨论，不纳入本轮 P0/P1 实施范围。

### 3.4 P0-4 草图坐标系可读性

**调用方变化**



* 四个入口的平面写法统一为 §3.3.2 的 `PlaneSpec`：平面名、`{ plane, origin?, offset? }`、`{ origin, normal, xAxis? }`。

* `profile` 额外支持位置选项 `planeOffset?: number`；与 `plane` 对象里的 `offset` 同时给定且不一致时报 `E_PROFILE_PLANE_CONFLICT`。

* `profile` / `beginSketch` / `createSketch` / `sketchOnPlane` 打开 `diagnose:true` 时，会多一条 `I_SKETCH_FRAME`，内容包括：`plane`（如有）、`origin`、`normal`、`xAxis`、`yAxis`、映射公式 `world = origin + x*xAxis + y*yAxis`、以及该草图默认拉伸方向。

* 新增纯数据函数 `cad.planeFrame(...)`，返回同一套 `{ origin, normal, xAxis, yAxis }`，不产生几何：



```
cad.planeFrame({ plane: 'XZ', offset: 5 })
// origin=(0,-5,0), normal=(0,-1,0), xAxis=(1,0,0), yAxis=(0,0,1)

cad.planeFrame({ plane: 'ZX', offset: 5 })
// origin=(0,5,0), normal=(0,1,0), xAxis=(0,0,1), yAxis=(1,0,0)
```

**命名平面方向速查（不变）**



| plane | 局部 x 轴 | 局部 y 轴 | 法向 / 默认拉伸方向 |
| ----- | ------ | ------ | ----------- |
| `XY`  | +X     | +Y     | +Z          |
| `XZ`  | +X     | +Z     | -Y          |
| `ZX`  | +Z     | +X     | +Y          |
| `YZ`  | +Y     | +Z     | +X          |
| `YX`  | +Y     | +X     | -Z          |
| `ZY`  | +Z     | +Y     | -X          |

**旧脚本影响**：方向表没有变化；不打开 `diagnose` 不增加输出；`planeOffset` 和 `planeFrame` 是新增能力。文档统一按上表写例子，不再用 `XZ` 默认方向再额外 `translate` 绕行。

### 3.5 P1-5 脚本默认单位 API 与裸数字单次警告

**变化**：不新增注释指令或语法糖；新增标准 API `cad.setUnits(...)` 设置本脚本的默认单位。没有显式写单位的裸数字，按本脚本默认单位解释；默认未调用 `cad.setUnits` 时，长度仍是 mm、角度仍是 degree，且一次执行最多只出现一条 `E_DIM_BARE_NUMBER`。

**脚本里怎么写**

```js
// 明确声明本脚本默认单位（这句写完后，以下裸数字不再按缺省单位猜）
cad.setUnits({ length: 'mm', angle: 'degree' })

const w = 25.4
const part = cad.box(w, 10, 5)
```

```js
// 也可以改成英寸；裸数字会按英寸换算成 faijs 内部 mm
cad.setUnits({ length: 'inch' })

const plate = cad.box(1, 2, 0.5)      // 25.4 x 50.8 x 12.7 mm
const boss = cad.cylinder(0.5, 0.25)  // r=12.7 mm, h=6.35 mm
const fixed = cad.box(10 * MM, 2, 1)  // 显式带单位的 10*MM 始终是 10 mm，不受默认单位影响
```

| 写法 | 含义 |
|---|---|
| `cad.setUnits({ length: 'mm', angle: 'degree' })` | 本脚本长度/角度默认单位；可只写其中一项，缺省项继续用 mm / degree |
| `length` 可取 | `mm`、`cm`、`m`、`micron`、`inch`、`foot`、`yard`（与现有单位表一致） |
| `angle` 可取 | `degree`、`radian`（与现有单位表一致） |
| 传未知字段、未知单位或维度与单位不匹配 | 报 `E_UNITS_INVALID` |
| 重复调用、非顶层调用、写在第一条建模语句之后、参数不是字面量对象 | 报 `E_UNITS_POSITION` |

- `cad.setUnits` 是本脚本的顶层配置调用，放在第一条建模语句之前调用一次；它只影响**没有写单位**的裸数字：长度/角度槽位中的裸数字按默认单位换算到 faijs 内部基本单位（mm / degree）；显式写 `* MM`、`* INCH`、`* DEGREE`、`* RADIAN` 或 `toDegrees(...)` 的表达式不受影响。
- 没有维度的槽位（如 `segments`、数量、布尔值）不受 `setUnits` 影响。
- 某个维度在 `cad.setUnits` 里显式设置了默认单位（例如 `length:'mm'`）后，该维度的裸数字不再产生 `E_DIM_BARE_NUMBER`；没有显式设置的维度仍按内置默认单位读，并参与下面的一次性警告。
- 不调用 `cad.setUnits` 或只设置了部分维度时，一次 `check`/`run` 执行**最多只发一条** `E_DIM_BARE_NUMBER` warning：消息说明默认单位（长度未声明时默认 mm，角度未声明时默认 degree）、涉及所有裸数字的总次数和首次出现行号；不再按每个数字重复刷屏。
- 警告仍不阻断执行；旧脚本的几何数值不变（裸长度仍按 mm 读、裸角度仍按 degree 读）。

**命令行怎么写**

```bash
fai_run.mjs 17.fai.js --quiet-warnings E_DIM_BARE_NUMBER
```

- `--quiet-warnings` 支持逗号分隔多个 code；`all` 隐藏全部 warning 组。
- 只是不打印这些警告，JSON 报告、诊断数组、退出码都不变；核心 CLI 同样支持该选项。

**旧脚本影响**：已有脚本无需改写；不调用 `cad.setUnits` 时长度/角度默认单位仍是 mm/degree，只是裸数字警告从逐条变成一次执行一条；只有需要非 mm/degree 默认单位时才调用 `cad.setUnits`。

### 3.6 P1-6 禁止循环时报错直接给改写示例

**变化**：`for`、`for...of`、`for...in`、`while`、`do...while` 仍然不允许，错误码仍是 `E_CONTROL_FLOW`，但报错消息和结构化 `hint` 会给出可直接复制的等价写法：



```
for loops are not allowed in faijs model code (line 12).
Use array methods instead:
  const parts = [0, 1, 2].map((i) => cad.box(10, 10, 10, { pnt: [i * 12, 0, 0] }));
  const holes = specs.flatMap((s) => [cad.cylinder(s.r, s.h, { pnt: s.p })]);
  const body = specs.reduce((acc, s) => cad.cut(acc, makeCut(s)), base);
```



* CLI 单独打印 `hint`，JSON 诊断带 `hint` 字段。

* `switch`、`try/catch` 等其它禁用构造保留既有禁用语义，文案分别提示 `if/else`、依赖失败位置 `failedAt` 等替代方式。

**旧脚本影响**：合法脚本不变；触发禁用构造的脚本失败位置和错误码不变，只是更容易照着改。

### 3.7 P1-7 `import_step` 容差自愈

**调用方变化**



```
// 默认：与现在完全一样，不改几何
const a = cad.import_step({ path })

// 09 类容差问题：自动检测，发现异常才修
const b = cad.import_step({ path, heal: 'auto', diagnose: true })

// 强制修复；失败会报错
const c = cad.import_step({ path, heal: true, maxTolerance: 0.01 })

// 细项控制
const d = cad.import_step({
  path,
  heal: { maxTolerance: 0.01, sew: false, unifySameDomain: false, fixOrientation: true },
})
```



| 写法                       | 结果                                                                            |
| ------------------------ | ----------------------------------------------------------------------------- |
| 不传 `heal` / `heal:false` | 几何与现在逐字节一致；`diagnose:true` 时若发现容差异常仍会发 `W_STEP_TOLERANCE_OUTLIER`             |
| `heal:'auto'`            | 先检测；只有发现异常才做容差对齐 / 朝向修正，不改坐标；发现异常但修不了则保留原形状并发 `W_STEP_HEAL_SKIPPED`（无需 `diagnose`） |
| `heal:true` 或对象          | 按选项强制修复；超过 `maxTolerance` 或内核拒绝时抛 `E_STEP_HEAL_FAILED`                        |
| `diagnose:true`          | 修过发 `I_STEP_HEAL`，没修 / 跳过发 warning                                            |
| 结果里的自愈记录                 | `shape.meta.metadata['faijs:stepHeal']` 含请求模式、是否执行、修复前后最大顶点 / 边容差、异常数量、执行过的操作 |



* `maxTolerance` 默认 0.01 mm，可写 `'auto'`；`sew`、`unifySameDomain` 默认 `false`，`fixOrientation` 默认 `true`。

* 自愈只调整容差、朝向及显式开启的 sew/unify，不移动几何点；`normalize` 语义不变。

**旧脚本影响**：不传 `heal` 完全不变；需要 09 类能力时显式开启即可。

### 3.8 P1-8 `compare_steps` 分级输出与超时

**调用方变化**



```
node scripts/compare_steps.mjs A.step B.step --timeout 60 --json out.json
node scripts/compare_steps.mjs A.step B.step --expect-solids 1
node scripts/compare_steps.mjs A.step B.step --allow-unverified-boolean
```



* 新增 `status` 分级：



| status                           | 含义                                 | 默认退出码                                 |
| -------------------------------- | ---------------------------------- | ------------------------------------- |
| `EQUIVALENT`                     | 几何指标、solid 数、布尔差全部通过               | 0                                     |
| `GEOMETRY_EQUIVALENT_UNVERIFIED` | 几何指标与 solid 数通过，但布尔阶段不可用 / 发散 / 超时 | 2；加 `--allow-unverified-boolean` 后为 0 |
| `DIFFERENT`                      | 几何指标不通过，或 solid 数不一致               | 非 0                                   |
| `ERROR`                          | 导入或执行异常                            | 1                                     |



* solid 数不一致（如 06 的 `1 vs 4`）直接写进 `reasons`：`{ code: 'SOLID_COUNT_MISMATCH', severity: 'fail', a: 1, b: 4 }`，不会仅因体积 / COM 通过就判等价。

* 布尔不可用或扰动发散时，不把发散的 `A-B` / `B-A` 数值当作主布尔差；对应字段返回 `null`，同时给出：


  * `boolean.status`: `ok | unavailable | divergent | timeout`

  * `boolean.reasonCode`: 例如 `VERTEX_TOLERANCE_OUTLIER`、`DEGENERATE_SHAPE`、`BOOLEAN_FAILED`、`TIMEOUT`

  * `boolean.recommendation`: 可执行建议，如提示用 `heal:'auto'` 重新导入或检查容差离群

* `--timeout <秒>` 限制每个阶段（import A/B、metrics、A-B、B-A 等），默认 60 秒；超时返回 `timeout`，不再无限挂起。阶段进度默认写到 stderr，`--progress=none` 可关闭。

* JSON 增加 `timing.totalMs` 和 `timing.phases[]`；旧字段保留可读。

**旧脚本影响**：读取旧字段的脚本仍能读；自动化若只看退出码，遇到布尔不可用会得到非零（2）而不是把不可用当通过；需要放行时显式加 `--allow-unverified-boolean`。

### 3.9 P1-9 STEP 导出去掉 OCCT 横幅

**调用方变化**



```
const text = cad.exportStep(part0) // 默认安静，不再打印 Statistics on Transfer (Write)
const noisy = cad.exportStep(part0, { quiet: false }) // 需要看内核日志时显式打开
```



* `exportStep`、`exportStepInfo` 新增 `quiet?: boolean`，默认 `true`：不把 OCCT 的传输统计打印到 stdout/stderr。

* CLI 默认安静；需要看日志时加 `--verbose-occt`（或 `--no-quiet`）。

* `quiet` 只影响日志，不改变 STEP 文本、字节数、`unit`/`schema` 行为和错误；空装配仍报 `E_EXPORT_STEP_EMPTY`。

**旧脚本影响**：导出结果逐字节不变，只是终端少掉内核统计横幅；显式 `quiet:false` 可恢复旧输出。

## §4 调用方迁移速查



| 旧写法 / 旧现象                         | 推荐新写法                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| 靠段落注释猜 loft 是直线还是平滑               | 需要直线写 `{ ruled: true }`，需要平滑写 `{ ruled: false }`；查输入统计加 `{ diagnose: true }`           |
| 布尔后不知道分裂成几个 solid                 | 看默认 `W_BOOLEAN_MULTI_SOLID`；要卡死写 `{ expectSolids: 1 }`，合法多体写 `{ expectSolids: 'any' }` |
| 手工算贯穿刀体长度                         | `cad.extrude(sk, { combine: 'cut', baseFeature, through: true })`                      |
| 按面的法向 / 位置硬算草图坐标                  | `cad.faceFrame({ on, face })` 后交给 `cad.beginSketch(frame)`                             |
| `plane:'XZ'` 挤出反了再 `translate` 补救 | 预计向 `-Y` 用 `XZ`；要 `+Y` 直接用 `ZX`；或 `extrude(..., { length: -d })`                       |
| 大量坐标裸数字刷 `E_DIM_BARE_NUMBER`      | 脚本开头写 `cad.setUnits({ length: 'mm', angle: 'degree' })`；未声明时一次执行也只警告一条聚合 `E_DIM_BARE_NUMBER`；只想隐藏展示用 `--quiet-warnings`                                     |
| 写 `for` 被拒绝                       | 按报错里的 `map` / `flatMap` / `reduce` 示例改写                                                |
| 09 类 STEP 导入后布尔发散                 | `cad.import_step({ path, heal: 'auto', diagnose: true })`                              |
| compare 长时间挂住或布尔差乱跳               | 加 `--timeout 60`；读 `status` / `reasons` / `boolean.status`，不要只盯布尔体积                    |
| STEP 导出刷 OCCT 统计                  | 默认已安静；需要日志再传 `{ quiet: false }` 或 `--verbose-occt`                                     |

## §5 实施章节（内部细节，非调用方契约）

> 本节是给 faijs 开发者的实现落点、算法、测试与交付顺序；调用方只需要看 §2–§4。

### 5.1 内部规范与生成门禁



* 脚本面 API 走 `defineOp({ brep })` 进入 `cad`；返回纯数据的函数（`validateSolid`、`faceFrame`、`planeFrame`）走普通导出函数，不冒充 Shape。

* schema 变更后运行 `npx tsx packages/core/scripts/gen-api-dts.ts`、`npm run gen:surface`、`npm run gen-ops-api-inventory`，不得手改 `packages/core/src/api/api.d.ts` 与生成符号表。

* JSDoc、生成类型、`docs/ops-api-inventory.md`、`docs/sketch-contract.md` 只写 §3 的唯一标准写法；`mode:'backward'`、旧 `arc` 等兼容形态只留运行时兜底，不进 JSDoc 示例。

* 新增导出 API / 参数 / 错误路径必须通过 API 测试覆盖门禁；测试覆盖错误路径时 spy `console.warn/error`，不得泄漏 stderr。

* 诊断码：`I_LOFT_INPUT`、`W_LOFT_SECTION_VERTEX_DIVERGENCE`、`W_LOFT_SECTION_WINDING_MISMATCH`、`W_LOFT_SMOOTH_ON_LINEAR_STACK`、`W_BOOLEAN_MULTI_SOLID`、`E_BOOLEAN_SOLID_COUNT_MISMATCH`、`E_BOOLEAN_INVALID_SHAPE`、`I_BOOLEAN_DIAGNOSTICS`、`I_EXTRUDE_FRAME`、`E_EXTRUDE_ZERO_LENGTH`、`E_EXTRUDE_ZERO_NORMAL`、`E_EXTRUDE_THROUGH_CONFLICT`、`E_EXTRUDE_THROUGH_REQUIRES_CUT`、`E_EXTRUDE_BOTH_CONFLICT`、`E_FACE_FRAME_XAXIS_PARALLEL`、`I_SKETCH_FRAME`、`E_PLANE_UNKNOWN`、`E_DIM_BARE_NUMBER`（每次执行聚合最多一条）、`E_UNITS_INVALID`、`E_UNITS_POSITION`、`I_STEP_HEAL`、`W_STEP_TOLERANCE_OUTLIER`、`W_STEP_HEAL_SKIPPED`、`E_STEP_HEAL_FAILED`。

### 5.2 P0-1 实现落点



* `packages/core/src/api/loft.ts`、`packages/core/src/api/loft-advanced.ts`：抽取截面预检与元数据收集（顶点数、边数、闭合、法向、质心、线性叠放判定）；把 `diagnose` 加入 `LoftOptions`/`LoftAdvancedOptions`。

* 在调用 `kernel.loft` / `kernel.loftShell` 前完成 warning 判定，发 notice 使用现有 runtime notice 通道；失败 catch 中补 `section[i]` 与相邻截面统计。先写契约测试锁定 `undefined`、`{ruled:true}`、`{ruled:false}` 的实际几何，再决定是否修正默认值实现；不得以旧行为为准反推文档。

* 测试：`packages/core/test/api/loft-diagnostics.test.ts`，用线性棱柱、反向绕向、顶点数不等（圆→方）与 17 号侧面刀体截面做 golden。

### 5.3 P0-2 实现落点



* `packages/core/src/api/internal/boolean-guard.ts`：`BooleanGuardReport` 增加 `valid`、`solidCount`、`solids[]`；收集用 `kernel.isValid`、`getSubShapes(result,'solid')`、逐成员 `getVolume`/`getBoundingBox`，finally 释放成员句柄。体积 / 包围盒不变量失败触发 recovery 后复诊，invalid 或显式 `expectSolids` 不符进入错误路径。

* `packages/core/src/api/boolean.ts` 与 `packages/core/src/api/boolean-op/index.ts`：两出口统一读取 `expectSolids`（`number|'any'`）；未给且 `solidCount>1` 用 `reportRuntimeNoticeOnce` 发 `W_BOOLEAN_MULTI_SOLID`；`BooleanOptions` 及 `collectBooleanDetails`/`emitBooleanDiagnoseNotice` 扩展 validity/solids 字段；保持 `unify` 默认 false、emptySolid 等合法分支不误报。

* `packages/core/src/api/validate-solid.ts`：`SolidReport` 增 `shape_type`、`solid_count`、`is_valid`、`tolerances`、可选 `solids`；容差巡检抽到共享 helper 供进口 heal 复用；既有网格闭合计算与错误码不变。

* `packages/cli` 与 `D:\Faicad\faijs-step\scripts\fai_run.mjs`：加 `--expect-solids <n|any>`，对最终输出 shape 调用 `validateSolid`；退出码非零时输出逐 solid bbox / 体积。`D:\Faicad\faijs-step\scripts\compare_steps.mjs`：接入 `solid_count` 差异为 fail reason。

* 测试：`packages/core/test/api/boolean-solid-count.test.ts`、`validate-solid.test.ts`；覆盖连通并集 1 个、双 box 并集 2 个、compound 成员释放、invalid 恢复失败、`expectSolids` 三态、06 rebuilt 4 solid 诊断。

### 5.4 P0-3 / P0-4 实现落点



* `packages/core/src/geometry2d/bridge/plane.ts` 已有 `NAMED_PLANES`（`XZ` 法向 -Y、`ZX` 法向 +Y）与 `makePlane`，复用而不是再写方向表；新增共享 `PlaneSpec` 解析函数（处理 string / `{plane,origin,offset}` / `{origin,normal,xAxis}`，计算有效 origin、`offset * normal`、右手系 xAxis 推导）供 `profile`、`createSketch`、`beginSketch`、`sketchOnPlane` 使用。

* `packages/core/src/api/sketch-builder.ts`、`packages/core/src/sketch/builder.ts`：`SketchBuilderOptions` 增 `origin`、`offset`、`diagnose`；`resolveBuilderOptions` 保持现有形态互斥报错，增加 `plane+origin/offset` 分支；`beginSketch` 透传到 `createSketch`。

* `packages/core/src/api/face-frame.ts`（新）：普通导出函数，解析 `FaceSelector`（复用 `resolveFaceHandle`/selector 解析），`origin=surfaceCenterOfMass`，`normal=surfaceNormal@UV 中点`，`xAxis` 投影 / 单位化，`yAxis=normal×xAxis`；`flip` 只反转 normal 并重算 yAxis；错误码 `E_FACE_FRAME_XAXIS_PARALLEL`、`E_TOPO_NOT_FOUND`。

* `packages/core/src/api/extrude.ts`：`normalizeExtrudeOptions` 接受有符号 `length`；旧 `mode`/`backwardLength` 归一保持一致；新增 `both?: boolean`：`both:true` 时按总长 `length` 均分两侧（各 `length/2`）构造对称拉伸，对齐 CadQuery `Workplane.extrude(..., both=True)`（实施时加一条与 CadQuery 等价的 golden 断言：总长与两侧范围符合契约）；`through` 分支基于 `baseFeature` bbox 在 normal 上投影 `[tmin,tmax]` 算正 / 负向长度并复用现有 `kernel.extrude`/`combine:'cut'`；`assertExtrudeOptions` 增加 `through`/`both` 互斥与 requires-cut 校验；`diagnose` 发 `I_EXTRUDE_FRAME`；`extrude` 仍消费面、保留双向 upTo 与角色表逻辑。

* `packages/core/src/api/profile.ts`：`PlaneSpec` 复用、`planeOffset` 冲突校验、`diagnose` 输出 `I_SKETCH_FRAME`（保留 `I_PROFILE_PLANE_NORMAL` 兼容读取但内容统一）；`planeFrame` 纯函数导出。

* `packages/core/src/api/internal/dual-form-args.ts` / `metadata-extractor.ts`：若 `PlaneSpec` 新增对象键出现在量纲检查或 dual-form 参数表，同步更新 schema 生成与量纲槽位映射；`beginSketch` 第二参数与 `{plane, origin, offset}` 对象均按 `PlaneSpec` 校验，`offset/planeOffset` 按 length 处理。`packages/core/src/api/primitives.ts` 本轮不改。

* 测试：`face-frame.test.ts`、`extrude-through.test.ts`、`profile-plane-frame.test.ts`；断言 `XZ`/`ZX` 方向、`faceFrame` 右手正交、through 在斜面 / 内表面完全穿透、有符号 length、`both:true` 对称两侧范围、旧原语默认 pnt 语义不变（不加新测试需求）。

### 5.5 P1-5 / P1-6 实现落点



* `cad.setUnits` 作为普通导出函数加入 `cad` 命名空间（返回 `undefined`，不产生 Shape）；`metadata-extractor.ts` 在顶层语句前缀扫描顶层字面量调用 `cad.setUnits({...})`，记录 `scriptUnits`（未写维度保持内置基本单位 mm / degree）；未知键、未知单位或单位维度不匹配抛 `E_UNITS_INVALID`，重复调用、非顶层调用、位于第一条建模语句之后或参数非字面量对象抛 `E_UNITS_POSITION`；运行时函数保留为无副作用配置入口。量纲检查 `checkDim` 遇到裸数字槽位时先查 `scriptUnits`：已显式声明该维度的槽位不再计入警告；未声明维度按该维度默认单位解释，若默认单位不是内部基本单位（如 `length:'inch'`、`angle:'radian'`），把该裸表达式登记到源码改写区间，按现有 `radianWraps` 机制包成 `(expr * INCH)` / `(expr * RADIAN)` 等，保证换算为内部 mm / degree；`E_DIM_BARE_NUMBER` 不在每个槽位 push，而是汇总裸数字点位数、首次行号、未声明维度默认单位，在 `extractMetadata` 结束时对一次执行只 push 一条聚合 warning（details 记 `count`、`defaults`、`firstLine`）。

* CLI `CheckOptions`/`RunOptions` 与 `D:\Faicad\faijs-step\scripts\fai_run.mjs` 增加 `quietWarnings?: string[]` / `--quiet-warnings`；只在最终 formatter 过滤展示组，JSON 与 result.diagnostics 完整保留；核心侧需确认 `check`/`run` 两入口共用同一 formatter。

* `packages/core/src/lang/metadata-extractor.ts` 的 `BANNED_CONTROL_FLOW` 拆分 `For*` 专用文案与 hint；`ParseError` 增加可选 `hint`，CLI 输出与 JSON 序列化带出；保留 `E_CONTROL_FLOW` 码、行号计算和 AST 遍历顺序。

* 测试：`packages/core/test/lang/units-default-api.test.ts`、`control-flow-hint.test.ts`；断言 `cad.setUnits({length:'mm',angle:'degree'})` 后对应维度不再警告、`length:'inch'` 时裸数字按 25.4 换算且显式 `* MM` 不受影响、重复/晚于建模/未知单位报错、不声明时多个裸数字只产生一条聚合 `E_DIM_BARE_NUMBER` 且带默认单位与次数、`--quiet-warnings` 不改退出码与 JSON。

### 5.6 P1-7 实现落点



* `packages/core/src/api/import-step.ts`：`ImportStepParams` 增加 `heal?: boolean | 'auto' | StepHealOptions`、`diagnose?: boolean`；`loadBrep` 后运行共享容差巡检（顶点 / 边容差 min/max/median、bboxDiag、离群判定 `tol > max(1e-6, 10*median)` 及顶点 / 相邻边差阈值）；对齐容差调用内核已有修复能力（若断壳需 `ShapeFix`/`fixShape` 接口则在 `BrepEngineApi` 抽象后由 occt/brepkit 适配器实现），不在 op 层直接调引擎内部类。

* 自愈顺序：容差对齐 → 可选 `fixOrientation` → 可选 `sew` → 可选 `unifySameDomain`；每一步记录进 `shape.meta.metadata['faijs:stepHeal']` JSON；超过 `maxTolerance` 显式 `heal:true` 抛 `E_STEP_HEAL_FAILED`，`auto` 回退原 shape + `W_STEP_HEAL_SKIPPED`；`normalize` 平移和 roleTable 生成保持原顺序 / 语义。

* 测试：`packages/core/test/api/step-heal.test.ts` 使用 09 夹具或合成容差离群 STEP；断言 `heal:false` 几何 / 体积逐字节一致、`auto` 后 `validateSolid.tolerances.outlier_vertices` 下降且 bbox / 体积变化不超过 1e-7 mm / 1e-9 mm³、显式失败错误与 meta 摘要正确。

### 5.7 P1-8 实现落点（faijs-step 仓）



* `D:\Faicad\faijs-step\scripts\compare_steps.mjs`：重构为阶段执行器，阶段 `importA/importB/metrics/booleanAB/booleanBA/perturbation`，每阶段计时与进度；将布尔计算放入可终止的 worker / 子进程，超时杀进程并把 bool 置 `timeout`；输出新 schema（`status`、`reasons`、`metrics`、`boolean`、`timing`），保留旧字段读取。

* 判定集中到一个纯函数 `classifyCompareResult(...)`，按 §3.8 顺序：solid mismatch → DIFFERENT；几何 diff → DIFFERENT；几何通过但 bool 非 ok → GEOMETRY\_EQUIVALENT\_UNVERIFIED；全通过 → EQUIVALENT；异常 → ERROR。`--allow-unverified-boolean` 只改退出码，不改 status；`--progress=none` 关闭进度。

* 测试：`scripts` 侧单测覆盖 06/09/16 真实产物、超时（`--timeout 1`）、`--expect-solids`、`--allow-unverified-boolean`；旧 JSON 兼容读取测试。

### 5.8 P1-9 实现落点



* `packages/core/src/api/export-step.ts`：`ExportStepOptions` 增 `quiet?: boolean` 默认 `true`；`library` 侧 `ExportOptions`（`brep/export/export-model.ts`）同步透传；在 STEP 导出适配层用内核消息回调 / 捕获通道屏蔽 `Statistics on Transfer (Write)` 类信息，不吞异常。

* `packages/cli` 与 `D:\Faicad\faijs-step\scripts\fai_run.mjs` 默认 quiet，加 `--verbose-occt` / `--no-quiet` 覆盖为 `quiet:false`；测试 spy console 断言默认无输出、`quiet:false` 可由回调捕获、STEP 文本逐字节不变。

### 5.9 批次与回归



1. 第一批：P0-2 布尔 / 体检底座、P1-6 循环 hint、P1-9 导出静默、P1-5 `cad.setUnits` 与聚合裸数字警告及 `--quiet-warnings`。

2. 第二批：P0-1 loft 契约与诊断；P0-3/P0-4 平面 / 坐标系、`faceFrame`、`extrude`（含 `both`/`through`）；同步生成 API 类型 / 符号表 / API inventory 与文档。原语定位选项不在本批实施。

3. 第三批：P1-7 import heal；P1-8 faijs-step compare 与 `fai_run` 透传。

4. 每批先跑 `packages/core` 对应单测与 `npm run typecheck`/ 相关 lint；再用 `../faijs-step` 的 01–20 脚本回归（至少确保既有 `EQUIVALENT` 不退化，06/09/16 诊断符合新契约）；全量 CI 只在批次单测通过后按 AGENTS 要求运行，失败后只复跑失败项。

5. 测试文件：`loft-diagnostics.test.ts`、`boolean-solid-count.test.ts`、`validate-solid.test.ts`、`extrude-through.test.ts`、`face-frame.test.ts`、`profile-plane-frame.test.ts`、`step-heal.test.ts`、`export-step-quiet.test.ts`、`units-default-api.test.ts`、`control-flow-hint.test.ts`；faijs-step 侧补 compare 单测。

### 5.10 非目标



* 不重写几何内核、不新增 BREP 引擎、不改 `unify` 默认关闭策略、不改变 `glue/fuzzyValue/simplifyAngularTolerance/clearance` 现有语义。

* 不扩展 `box`/`cylinder`/`cone` 的定位选项（`axis`、`anchor`、`cylinderBetween`/`coneBetween`）：3.3.4 本轮暂不支持，原语保持现有 `pnt` 语义。

* 不把 `E_DIM_BARE_NUMBER` 改回报错；`cad.setUnits` 只声明本脚本默认单位并按对应比例换算，不改变显式带单位的表达式，也不影响无维度槽位。

* 不删除 `mode:'backward'`、旧 `arc` 等运行时兼容写法，只是不再进入新 JSDoc/API 手册。

* 不强制改写已验收的 01–05/12/17 脚本；只允许在回归测试中用新写法验证等价。

* `compare_steps` 不把 `GEOMETRY_EQUIVALENT_UNVERIFIED` 隐式视为 `EQUIVALENT`，必须由 `--allow-unverified-boolean` 显式放行。