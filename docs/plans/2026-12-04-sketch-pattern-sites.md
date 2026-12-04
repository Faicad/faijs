# 草图阵列与实例身份：`pattern` / `sites` / `overrides`

> 2026-12-04｜状态：设计已定，随本文同批落地
> 相关：`docs/sketch-contract.zh.md`（草图契约）、`packages/core/src/sketch/shapes.ts`（语义图元真源）
> 需求来源：`D:\Faicad\drawing\docs\plans\2026-12-04-faijs-csg-vs-sketch.md` §4.1（图元级阵列的三个硬缺口）

---

## §0 用户原话

> 我希望你能设计一个更优秀的api出来。比如你说的阵列。草图的阵列在其它主流方案里是如何设计的？

> 好的，按照你的这个设计，先写一份设计文档，写在../faijs项目的文档目录下，然后实现它。

问题起点（上一轮原话）：

> 解释F7, 图元级 sites[] 位置表（+ 实例 tag）， 以及这个设计符合业界的通用惯例吗

---

## §1 问题：`shapes[]` 是匿名数组

`cad.sketch({ shapes: [...] })` 的每一个形状条目在图纸语义上是**一处**，但图纸上标注的是**一组**。
上一轮实验（`drawing/experiments/features-from-strip/runs/20261204-113206-v4-step2/part.fai.js`）的
真实后果，逐条都能在源码里数出来：

| 后果 | 证据 |
|:--|:--|
| 8 个 M3 只能写 8 条 `circle`，且它们的坐标**不是网格**（`85 / 99 / -99 / -85` 是镜像对，网格表达不了） | 该文件第 90–97 行 |
| 4 个 M6 是纯 `2×2` 等距，本来一句能说清，也写了 4 条 | 第 110–113 行 |
| 每条 `circle` 自带一个手写 tag（`m3_1 … m3_8`），**一个孔阵在特征树上就是 8 个节点** | 同上（T4/T5 不满足） |
| `4×Ø2.5` 这条标注挂到哪个 tag 上，没有唯一答案 | — |

四条根因，只有第一条是语法层面能解决的：

1. **没有“一个图元 N 个实例”的表达**（实体级阵列只能阵列已建成的体，见 §4.1 的否决项）；
2. **实例没有身份**：`shapes` 的数组元素没有名字，标注回填、约束引用、特征树实例行都无从下手；
3. **镜像对/混合尺寸位置**用等距规则表达不了；
4. 禁循环（用户裁定第 1 条）之后，草图里**不存在**任何迭代手段。

## §2 主流怎么切这道题

| 方案 | 草图阵列 | 实例身份 | 逐实例例外 |
|:--|:--|:--|:--|
| SolidWorks | 草图内 Linear / Circular Sketch Pattern，树上一个 “Sketch Pattern” 节点，参数在对话框 | 无名字，按序号选 | 可单独压缩（suppress） |
| Fusion 360 / Inventor | Rectangular / Circular sketch pattern，草图里一个 pattern 节点 | 无名字 | 实例可删/压缩，删后序号前移 |
| Onshape | Rectangular / Circular sketch pattern | 内部确定性 id，脚本面不暴露 | 支持 |
| AutoCAD | `ARRAY` 是**关联阵列对象**：源对象 + 参数 + 实例清单，改参数全体跟随 | 实例可选可替换，靠对象句柄 | 可删/替换单个 |
| Creo / NX | 特征级 Pattern + **Pattern Table**：一行一个实例，逐行给尺寸 | 实例号 + 表行 | 表内逐行改、逐行跳过 |
| CadQuery（代码面） | `rarray` / `polarArray`；任意位置用 `pushPoints([...]).circle(r)` | 无名，按序 | 无 |
| SolveSpace | 无草图阵列，用**组级** Step Translating / Rotating | 序号 | 无 |

共同骨架四件东西：**源几何 + 生成规则 + 实例清单 + 逐实例例外**。差别只在实例清单是显式的
（AutoCAD / Creo）还是隐藏在参数里（SW / Fusion），以及例外是否一等公民（只有 Creo / NX 是）。

**三处不照抄的缺陷：**

1. 参数住在对话框里 → 代码面表达不了；规则函数又只能表达等距/等角，表达不了“距端 8、孔距 200、镜像成对”。
2. 身份靠序号（`Pattern1[3]`）→ 改 count 或删一个实例后，引用指向别的东西（拓扑命名问题的草图版）。
3. 例外藏在下标里 → 前面插一个实例，suppress 打到别人身上。

## §3 设计

### 3.1 一个真源：实例表

每个形状条目展开后，凡是有实例的，都落成一张表的一行：

```ts
interface SketchSite {
  tag: string      // 实例身份 = 该实例第一条派生 geom 的 tag
  x: number        // 草图坐标（mm）
  y: number
  angle: number    // 该实例相对形状原朝向的追加旋转（弧度）
  shapeIndex: number
  instance: number // 本条目内 0 基序号，按生成顺序
}
```

`ExpandedShapes.sites` 是下游唯一入口：标注回填、特征树的实例行、选择器都读这张表。
**只有带 `pattern` / `sites` 的条目进表**——单实例的坐标本来就能从 `cx/cy` 读出来，再抄一遍是第二份真相
（判据：这一行删掉，信息有没有丢）。

### 3.2 两个入口

**A. `pattern` — 规则阵列（增量语义：以本图元自身位置为第 0 个实例）**

```js
// 单向等距：位移 = dir(归一化) × spacing × k
{ kind:'circle', tag:'m6', r:2.5, cx:-100, cy:20,
  pattern:{ mode:'linear', dir:[1,0], count:2, spacing:200 } }

// 两向网格：x 为内层（先跑完一行）。实例序 = (0,0),(1,0),(0,1),(1,1)…
{ kind:'circle', tag:'m6', r:2.5, pattern:{
  mode:'grid', x:{count:2, spacing:200}, y:{count:2, spacing:40} } }

// 环形：缺省整圈均布（step = 2π/count），实例跟着绕自身位置转（rotate:false 可关）
{ kind:'slot', tag:'oil', w:8, d:4,
  pattern:{ mode:'polar', center:[0,0], count:6 } }
```

**B. `sites` — 任意位置表（绝对语义：图纸坐标直接抄）**

```js
{ kind:'circle', tag:'m3', r:1.25,
  sites:[[85,157],[99,157],[-99,157],[-85,157],[85,-157],[99,-157],[-99,-157],[-85,-157]] }
```

`sites` 只收 `[x, y]` 二元组：带方向的实例（槽要转向）用 `overrides` 的 `angle`，不在同一处开第二种写法。

**C. `overrides` — 逐实例例外（两个入口通用）**

```js
pattern:{ mode:'grid', x:{count:2,spacing:200}, y:{count:2,spacing:40},
          overrides:[{ index:1, skip:true }, { index:3, angle:45*DEGREE }] }
```

- 写成**列表**而不是以序号为键的 map：键序在 JS 里不稳定，且 map 无法在 `dim-spec` 里声明
  （`Record<number, …>` 没有对应的 `DimSpec` 变体，等于绕过量纲检查）。
- `index` 只在本条目内有效，出了这条声明就是死数据——漂移半径被限制在一句话里（比 SW/Fusion 的
  全局序号安全一个量级）；跨语句绑定一律用 `tag`。
- `angle` 是**追加**旋转（与 polar 的旋转叠加），不是绝对值。
- `index` 越界直接报错，不静默忽略。

### 3.3 身份：从名字推出来，不新造命名

实例 tag = **该实例第一条派生 geom 的 tag**（`derivedTag(形状名, instance × 每实例 geom 数)`）：

| 形状 | 每实例 geom | 实例 tag |
|:--|:--|:--|
| `circle` / `point` | 1 | `m3.0 … m3.7` |
| `slot` / `rect` / `trapezoid` | 4 | `oil.0`、`oil.4`、`oil.8`… |
| `roundedRect` | 8 | `rr.0`、`rr.8`… |

不发明第三套分隔符（如 `m3#2`）的理由：**同一个东西两个名字就是第二份真相**。单 geom 图元上
“实例 tag”与“geom tag”本来就是同一个串，多 geom 图元上取首条 geom 也是既有派生规则的自然推论。
配套记录：`ShapeSpan.instanceCount` 给出该条目的实例数，`span.start` + `instanceCount` 足以还原全部 geom 下标。

### 3.4 边界（不写清楚就会长出第二种语义）

| 规则 | 处置 |
|:--|:--|
| `pattern` 与 `sites` 同时给 | `E_SKETCH_PATTERN_CONFLICT`（两种位置来源不许互相覆盖） |
| `pattern`/`sites` 挂在画笔图元（`line`/`polyline`/`arc`/`bspline`）或 `close` 上 | `E_SKETCH_PATTERN_KIND`——N 个实例的链“谁接谁、`close` 收哪条”没有唯一解，硬接就是猜 |
| `count` 非整数 / < 1 | `E_SKETCHC_SHAPE_BAD_PARAM` |
| `spacing` / `step` 为 0（且该向 count > 1） | 同上——零间距 = 想写 1 个实例，不是阵列 |
| polar 旋转落在不支持 `angle` 的图元上（`rect`/`roundedRect`）且未 `rotate:false` | `E_SKETCH_PATTERN_ROTATE`（不许静默不转） |
| 嵌套阵列（pattern 里再 pattern） | 语法上不存在；两向用 `grid`，更多向说明该拆语句 |
| `sites` 为空数组 | 同上（`BAD_PARAM`） |

### 3.5 与实体级阵列的分层

- **草图阵列**（本文）：一次表达多个**轮廓**——一个树节点、N 个实例；
- **实体级阵列**（`linearPattern` / `rectangularPattern` / `circularPattern`，已存在）：复制**已建成的体**。

分层与 SW 的 sketch pattern vs feature pattern 一致。两者不合并：草图阵列必须在求解/拉伸**之前**
存在，实体阵列在**之后**；合并会让“步骤粒度”破掉（上一轮实测的教训：为阵列先把单孔做成刀体，
“画草图→拉伸切除”这条步骤就散了）。

## §4 否决的备选

| 备选 | 否决理由 |
|:--|:--|
| 用数组下标当身份（`replica[3]`），不加 tag | 删/插一个实例后全部错位；这就是拓扑命名问题的草图版 |
| `sites` 兼做规则（既给点又能给间距） | 一条声明混两种语义，特征树没法建（T1：一句一节点） |
| Creo 式 Pattern Table（逐实例给全部尺寸） | 每个实例都变成一行全参数，树上与校验上都过重；图纸真正会出现的例外只有“哪几个不打”“哪个要转向” |
| 支持 `for` / `map` 生成位置 | 违反“禁任意代码执行”（用户裁定 1）；且展开次数依赖运行时值，`check` 永远数不出来 |
| 让 `check` 期统计实例数并打印 `m3 ×4` | 需要 `check` 具备“展开字面量 shapes”的能力，属独立能力（见 §7）；本批不做，别用半成品冒充 |

## §5 实现落点

| 文件 | 改动 |
|:--|:--|
| `packages/core/src/sketch/shapes.ts` | `ShapeBase` 加 `pattern`/`sites`/`overrides`；新增 `SketchPattern` / `SketchSite` / `SketchSiteOverride` 类型；`planInstances()` 把条目算成实例清单；`expandShapes` 按实例逐次展开、写 `sites[]`、`ShapeSpan.instanceCount`；`SKETCH_SHAPE_KINDS` 不变（没有新 kind） |
| `packages/core/src/sketch/op.ts` | `anglesToRadians` 追加：`pattern.step`、`overrides[].angle`（度→弧度，只此一处换算） |
| `packages/core/src/sketch/dim-spec.ts` | `pattern`（tagged by `mode`）、`sites`（`[x,y]` 数组）、`overrides`（`{index, angle}` 数组）登记 LENGTH/ANGLE；挂在 8 个可阵列的区域图元上 |
| `packages/core/test/sketch/shapes.test.ts` | 展开/顺序/tag/实例表/错误码 |
| `packages/core/test/sketch/pattern-dims.test.ts`（新） | 量纲：`spacing`/`step`/`angle` 裸数字告警、单位正确换算 |

`cad.sketch` 的 op 入口不变——阵列是**形状条目**的属性，不新增 op，`check` 的 op 集合与三源一致测试不受影响。

## §6 验收

1. 单测：`linear/grid/polar` 的实例数与坐标；`sites` 表序；`overrides` 的 skip/angle；上表所有错误码。
2. 量纲：`spacing:200` 裸数字给 warning（`E_DIM_BARE_NUMBER` 只作警告码）、`spacing:200*MM` 无警告；`step:45*DEGREE` 进内部为 `π/4`。
3. 端到端（真 occt）：`60×40` 板上 `grid 2×2` 的 4 个 `Ø4` 孔（`mode:'s'`）拉伸 5 → 包围盒 `60×40×5`、
   体积 = `(2400 − 4·π·2²)·5`（零件名册由 `run` 的 `parts:` 行给出）。
4. 回归：`packages/core/test/sketch`、`test/lang`（量纲）、`test/api` 全绿；`check-api-coverage` 通过。

## §7 未做（明确记账，不当作已完成）

1. **`check` 期实例计数**：静态展开字面量 `shapes` 才能打印 `m3 ×4`。属 `check` 的新能力，单独立项。
   当前守卫在 `expandShapes`（执行期），错误码与文案已可读。
2. **`pattern` 的 `count` 引用变量**：允许，但此时实例数只有执行期才知道——`check` 无法计数，
   将来做第 1 项时对动态 count 给 warning（“instance count is dynamic”）。
3. **实体级阵列双引擎**：`linearPattern` 等仍 `engines:['occt']`，与本设计正交，另案。
