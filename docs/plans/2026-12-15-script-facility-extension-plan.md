# 脚本设施扩展：让 .fai.js 从「生成展开」回到「参数化表达」

> 2026-12-15｜状态：方案（待评审，已按首轮评审意见修订）
> 相关：`docs/plans/2026-12-11-model-language-control-flow-narrowing.md`（禁控制流裁决）、
> `docs/plans/2026-12-04-sketch-pattern-sites.md`（草图阵列）、`docs/reproducibility-contract.zh.md`、
> `packages/core/src/lang/metadata-extractor.ts`、`packages/core/src/lang/plan-instances.ts`、
> `packages/core/src/sketch/pattern-spec.ts`、`packages/core/src/api/{pattern,replicate,profile}.ts`

---

## §0.1 背景案例索引（供评审对照，均在 `..\faijs-step`）

本方案的形态判断来自三个真实交付案例，评审时可直接打开对照：

| 案例 | 路径 | 生成展开规模 | 对应本方案 |
|:--|:--|:--|:--|
| discs（STL→参数化，本次主案例） | `model3/discs_recon/`（交付根：`discs.fai.js` 954KB；`rebuilt.step`；`doc/APPROACH.md`、`doc/SEMANTIC_PIPELINE.md`、`doc/CGAL_VS_NUMPY.md`；脚本 `scripts/_tmp_*.py`，产物 `out/compare_v*.log`、`blades3.json`） | 10 叶片 × 9 层截面 + 4 盘字面展开 | §4 / §6 的迁移表 |
| Grid_box（STEP→精确重建，70 键孔） | `Dani_GT/Grid_box/`（`Grid_box.fai.js` 536 行；`doc/APPROACH.md`） | 70 × 4 段弧逐条手写 | §4.2 profile 级阵列的首个落地对象 |
| pushboton v4（离散 B-rep） | `Dani_GT/Polyformer_pushboton_v4/`（`v4_freecad.fai.js`；`doc/APPROACH.md`、`../../docs/2026-12-14-pushboton近似重建方案.md`） | 8136 面切片数据驱动 | §4.4 `fai.data` 的目标场景 |

另可参考 STEP 侧精确重建流水线的公共脚本：`faijs-step/scripts/{stepgeom.py, analyze_geom.py, compare_steps.mjs, fai_run.mjs}`。

---

## §0 背景与目标

现状工作流里，复杂件被迫走「Python 生成器算好一切 → 把结果字面展开成 .fai.js」的路：
discs 的 `discs.fai.js` 954 KB、Grid_box 的键孔逐条手写弧。这种产物不可读、不可编辑、
不可参数化，且把「生成逻辑」和「几何真源」混在一起。

目标：不推翻 2026-12-11 禁控制流裁决的前提下，补足三类设施，使常见重复模式（阵列、批量轮廓、
辅助几何构造、数据表驱动）可用原生脚本面表达。分批推进：API 层（无语法变更）→ 箭头作值 →
（受控循环，建议不重开）→ 迁移退役生成展开。

### 首轮评审修订点（相对本方案初稿）

1. **新增 `fai.locations(rule)` 作为阵列规则的唯一原语**（§4.1），`fai.repeated`、草图 `planInstances`、
   实体级新入口 `cad.pattern` 三处共用同一规则对象，不再各写一份规则实现。
2. **删除 `fai.circleRing`（48 点多边形冒充圆）**，改为精确几何 helper `fai.circle` / `fai.slotRing`，
   多边形环改名 `fai.polygonRing(r, n)` 且 n 必填（§4.3）。
3. **写明 `fai.repeated` 的位置语义与旋转语义**：规则 = 相对 loop 自身坐标增量；`sites` = loop 局部
   原点落到的绝对坐标；实例逐份深拷贝；旋转对全部 6 种段精确成立（§4.2）。
4. **check 期实例计数**：`fai.*` 为纯函数，`lang/plan-instances.ts` 对 `fai.repeated(...)` 字面量实参
   直接求值计数，不受「count 引用变量」限制之外的黑箱限制（§4.5）。
5. **实例身份落点**：`fai.repeated` 返回数组携带 `sites` 实例表，`cad.profile` 透传到 Shape 元数据，
   与 `SketchSite` 同构（§4.2）。
6. **`fai.data` 资产内容哈希**纳入运行元数据，对齐可复现契约「资产随源码内容寻址」（§4.4、§7）。
7. **受控循环（P3）建议取消**：`fai.locations` + `map` 覆盖后循环无剩余场景，不再花三层护栏成本（§5.2、§9）。

## §1 现状盘点（实测）

### 1.1 pattern 家族：实体级已齐，草图级已有，profile 级空白；规则词汇表已有三套

| 层 | 设施 | 状态 |
|:--|:--|:--|
| 实体级 | `linearPattern` / `circularPattern` / `gridPattern` / `rectangularPattern` / `mirrorJoin` | 已有；BREP 路径把全部副本融合为单实体并回投 `replica[k]/<inner>` 角色；keep 语义不消费输入 |
| 草图级 | `cad.sketch` 形状条目上的 `pattern`(linear/grid/polar) + `sites` + `overrides`，实例表 `SketchSite` | 已有（2026-12-04 落地，plan 见 sketch-pattern-sites）；`check` 期计数已有 `lang/plan-instances.ts`（字面量可数，动态 count 标 `dynamic`） |
| **profile 级** | 轮廓阵列构造器 | **空白**：`api/profile.ts` 与脚本面均无；discs 的叶片 loft、Grid_box 的 70 键孔都需要它 |

**规则词汇表现状（本方案要收口的问题）**——同一个「两向等距网格」目前有三种写法：

- 草图 `pattern: { mode:'grid', x:{count, spacing}, y:{count, spacing} }`（键名契约在 `sketch/pattern-spec.ts`，叶子模块）；
- 实体级 `gridPattern(input, dx, dy, countX, countY, spacingX, spacingY)`（七个位置参数）；
- 实体级 `rectangularPattern(input, { xDir, xCount, xSpacing, yDir, yCount, ySpacing })`（选项对象，键名又不同）。

实例序也不一致：草图 grid 是 x 为内层（行优先：`(0,0),(1,0),(0,1)…`），`gridPattern` 的角色标签
`replica[ix_iy]` 是 ix 为外层。两者都是已交付行为，**本方案不改既有标签顺序**，但新增设施统一取
草图的行优先序（§4.1），并把既有差异登记在 `docs/ops-api-inventory` 对应条目。

其它待处理事项：

- **动态数量**：sketch-pattern-sites §7 已记账「count 引用变量时 check 数不出实例数」，沿用。

实体级 pattern 的融合与布尔操作已实测无异常，互不相交的副本不会丢件，因此 profile 级阵列
沿用同一口径即可，不需要额外的「保留成员」选项；discs 的 10 叶片、4 盘这类最自然的用法
可直接用 pattern 家族表达（§6）。

### 1.2 函数：声明式一等公民，箭头作值是缺口

- **FunctionDeclaration 完全合法**：metadata-extractor 顶层预扫描（params 须纯标识符），
  收集为 `FunctionEntry`（name/bodyRange/bodyHash）；执行侧 VM 由 JS 引擎原生 hoist、
  interp 由 `hoistBlockText` 文本提升；调用不存在函数报 `E_REFERENCE`。
  → `A(cx,cz,r,p0,p1,via)` 这类辅助函数**可以直接声明**，此前生成器逐点展开只是工程选择。
- **箭头作值不可用**：op 实参静态求值通道 `parseValueExpr` 的白名单是 Literal / Identifier /
  运算 / 模板 / 条件 / 数组 / `<ns>.<fn>(...)` / 白名单表达式（`isExprWhitelist`），
  `ArrowFunctionExpression` 落 default → `E_VALUE: unsupported value expression`。
  注意解释器本身支持箭头（`eval-expr.ts` 返回 `InterpClosure`），堵点只在参数通道。
- **`<ns>.<fn>(...)` 在实参里是 `call-ref`**：check 期只记录 callee 与实参，不求值。因此任何
  `fai.*` 构造器放在 op 实参里，对 check 都是黑箱——§4.5 的计数方案专门解决这一点。
- 内建几何 helper 缺失：脚本 globals 现有 `toDegrees/toRadians` 这类单位换算注册先例，
  但没有 `pt/polar/arc/ring` 这类几何构造器。

## §2 业界对照：草图 pattern、实体 pattern 与二者的关系

### 2.1 三层做法

- **(a) 语言级循环**：OpenSCAD 没有 pattern 命令，`for` + `translate/rotate` 直接生成，2D 与 3D
  子系统写法完全相同，副本靠 `union` 合并。faijs 禁控制流恰好抽掉了此层，必须用库级补位。
- **(b) 库级位置对象**：CadQuery 的 `rarray / polarArray / pushPoints` 都是「把一串点压到
  Workplane 栈上，后续 `circle()` 对每个点各画一个」，`polarArray` 带 `fill/rotate` 两个开关
  （[CadQuery Class Reference](https://cadquery.readthedocs.io/en/latest/classreference.html?highlight=workplane)）。
  build123d 进一步把点列抽成 `Locations` 对象：`GridLocations / PolarLocations / HexLocations / Locations(*pts)`，
  `with GridLocations(...): Circle(mode=SUBTRACT)` 在草图里打孔，`PolarLocations(r, n) * Hole(...)`
  在 3D 里打孔——**同一个对象、同一套语法，同时服务 2D 与 3D**
  （[build123d Introductory Examples](https://jwagenet.github.io/build123d/html/introductory_examples.html)、
  [build123d Cheat Sheet](https://davidstraub.de/teaching-materials/cax-programmierung/build123d%20Cheat%20Sheet.pdf)）。
  本方案 `fai.locations` 对齐的就是这一形态。
- **(c) 应用级特征命令**：SolidWorks / Fusion / Onshape / FreeCAD 每个软件都是两组同名的
  Linear / Circular Pattern——一组在草图工具栏复制草图图元，一组在特征工具栏复制特征/面/体；
  SW 另有 Sketch Driven（草图点表驱动特征阵列）、Table Driven（X-Y 坐标表）、Curve Driven、Fill Pattern
  （[SW Types of Patterns](https://help.solidworks.com/2014/English/solidworks/sldworks/c_Types_of_Patterns_Folder.htm)）；
  Onshape 把特征阵列细分为 Part / Feature / Face 三种，Face 最快因为只复制面、不重生成特征
  （[Onshape Tech Tip](https://www.onshape.com/fr/resource-center/tech-tips/tech-tip-how-to-create-faster-patterns-in-onshape)）；
  FreeCAD 没有草图阵列，只有 PartDesign 的 `LinearPattern / PolarPattern`（特征级），且 26.3 起
  支持逐实例禁用与逐实例角度
  （[FreeCAD PartDesign PolarPattern](https://reqrefusion.github.io/FreeCAD-Documentation-html/wiki/pt-br/PartDesign_PolarPattern.html)）。
- **内核层**：OCCT 内核无任何 pattern 算子——pattern 永远是服务层组合。

### 2.2 共同骨架与逐实例例外

共同骨架四件东西：**源几何 + 生成规则 + 实例清单 + 逐实例例外**。逐实例例外正在成为标配：
SW 的 Instances to skip、Creo 的 Pattern Table、Onshape 可删单个草图实例、FreeCAD 26.3 的逐实例
禁用/改角。faijs 的 `overrides:[{index, skip, angle}]`（index 只在条目内有效）在这一项上不落后，
本方案原样沿用到 profile 级。

### 2.3 2D 与 3D 阵列的三种关系

1. **同一套规则词汇**：linear / circular(polar) / grid 在两层同名同义，差别只在参考物——草图圆阵列
   绕草图原点或构造线，特征圆阵列必须选一条 3D 轴（边、轴线、临时轴）
   （[SW Feature Based Features](https://workforce.libretexts.org/@api/deki/pages/31535/pdf/4.3%253A%2bFeature%2bBased%2bFeatures.pdf)）。
2. **2D 位置表可以驱动 3D 阵列**：SW 的 Sketch Driven / Table Driven Pattern 就是「草图点表 → 特征实例」。
   faijs 目前缺这座桥：sketch `sites` 只能复制 2D 图元，实体级 `linearPattern` 只接受规则不接受点表。
   §4.6 的 `cad.pattern(solid, rule)` 接受同一规则对象，`sites` 形态随之打通。
3. **业界使用建议：尽量用 3D 特征阵列，少用草图阵列**。理由是 GUI 草图阵列要让约束求解器处理
   N 倍图元：SW 实测草图阵列比重建慢数倍到 20 倍
   （[CATI 测试](https://www.cati.com/blog/picking-apart-pattern-performance-features-faces-and-sketches)），
   Fusion 官方对大草图阵列卡死的建议就是「改用 3D 特征阵列」
   （[Autodesk 支持](https://www.autodesk.com/support/technical/article/caas/sfdcarticles/sfdcarticles/Editing-a-sketch-containing-a-large-sketch-pattern-causes-Fusion-360-to-hang.html)），
   Onshape 称草图阵列是「最被滥用的阵列类型」。

这条建议翻译到 faijs 要换算，因为 faijs 的 2D 有两条路，成本结构不同：

| faijs 设施 | 对应业界 | 成本 | 适用 |
|:--|:--|:--|:--|
| `cad.sketch` 形状条目 `pattern` | 草图阵列 | 重（planegcs 求解 N 倍图元） | 需要约束的参数化草图；大数量慎用 |
| `fai.repeated` + `cad.profile` | faijs 独有轻量层 | 轻（纯数据构面，不经求解器） | 只要位置、不要约束：键孔板、通风孔、叶片截面 |
| `cad.linearPattern` / `circularPattern` / `gridPattern` | 特征阵列 | 中（BREP 复制 + fuse） | 已建成体再复制：叶片、盘、柱阵 |

## §3 设计原则

沿用仓库既有裁决，不重开争议：单条语句 = 一个执行单元、产物写在 ctx、append 是代码编辑、
check/run 同一门禁、双后端 parity、量纲 `* MM / * DEGREE` 显式、**BREP = 精确几何**（AGENTS.md 术语约定，
helper 不得以多边形近似替代可用精确曲线表达的几何）。本方案只做「补出口」，不改执行模型。

新增一条本方案自己的原则：**一个规则词汇表**。阵列规则（linear/grid/polar/sites/overrides）的键名、
别名归一、实例序、错误分类只有一处真源（§4.1），草图级、profile 级、实体级都引用它，不复制。

## §4 API 层设计（无语法变更，可立即开工）

### 4.1 `fai.locations(rule)`：阵列规则原语（P0，本方案的地基）

纯函数：规则 → 实例位置表。二维形态返回 `{ x, y, angle }[]`（mm / 弧度），与 `SketchSite` 去掉身份字段同形；
三维形态返回 `{ origin, axis, angle }[]`，供实体级使用。

```js
fai.locations({ mode:'grid', x:{ count:7, spacing:4*MM }, y:{ count:10, spacing:4*MM },
                overrides:[{ index:13, skip:true }] })
// → 69 个 { x, y, angle:0 }，实例序行优先（x 内层）
fai.locations({ mode:'polar', center:[0,0], count:10 })      // 缺省整圈均布，angle 随实例
fai.locations({ sites:[[85,157],[99,157],[-99,157],[-85,157]] }) // 任意位置表
```

- **规则键名与别名**直接沿用 `sketch/pattern-spec.ts`（`mode/kind/type` 三别名、每模式合法键表），
  该表升格为三层共用的唯一词汇表；新增 `sites` 与 `overrides` 的键契约也登记在此。
- **实例序**：grid 为 x 内层行优先（与草图一致）。既有 `gridPattern` 的 `replica[ix_iy]` 标签顺序
  不改（兼容），差异登记在 API 手册。
- **落点**：新叶子模块 `packages/core/src/lang/locations.ts`（不 import 任何重模块，`lang/plan-instances.ts`
  与 `sketch/shapes.ts#planInstances` 都能引它而不带出依赖图）；`sketch/shapes.ts#planInstances` 改为
  调用它（行为不变，用既有 `shapes.test.ts` 做回归）。
- **量纲**：`spacing`/`step` 走 dim-spec LENGTH/ANGLE 登记（与草图同口径），裸数字告警规则不变。
- **错误码**：`E_PATTERN_MODE`（未知模式）、`E_PATTERN_CONFLICT`（规则与 sites 同给）、
  `E_PATTERN_INVALID_COUNT`、`E_PATTERN_INVALID_STEP`、`E_PATTERN_INDEX`（override 越界）、
  `E_PATTERN_TOO_LARGE`（实例数 > 1e4）。与草图既有 `E_SKETCH_PATTERN_*` 的映射表写在模块头注释，
  草图层保留原错误码不破坏已交付件。

### 4.2 `fai.repeated(loop, rule, opts?)`：profile 级阵列

把 `fai.locations` 的位置表应用到一条 `ProfileLoop`，返回展开后的 loop 数组，可整体作 `contours:` 元素
（Identifier 或 `<ns>.fn(...)` call-ref 均已在实参通道合法，先例：`cad.asset()`）：

```js
const hole  = fai.circle(1.2*MM)                  // 精确圆：一段 2π 的 arc（真圆，非多边形）
const holes = fai.repeated(hole, {
  mode:'grid', x:{ count:7, spacing:4*MM }, y:{ count:10, spacing:4*MM },
  overrides:[{ index:13, skip:true }],
}, { tag:'hole' })
cad.profile({ contours: [plateLoop, holes] })    // contours 接受嵌套数组，op 内拍平
```

**三条语义（必须写死，否则长出第二种语义）**：

1. **位置语义**。`mode` 规则（linear/grid/polar）是**增量**：实例 k 的 loop = 原 loop 整体平移到
   `fai.locations` 给出的 `(x, y)`（原 loop 自身坐标为第 0 个实例，与草图 `pattern` 一致）。
   `sites` 是**绝对**：实例 k 的 loop 其**局部原点 `(0,0)`** 平移到 `sites[k]`；`opts.anchor:[x,y]`
   可改参考点（缺省 `[0,0]`）。`fai.circle` 等以原点为中心的 helper 让 `sites` 直接就是圆心坐标。
   规则与 `sites` 同给 → `E_PATTERN_CONFLICT`。
2. **旋转语义**。polar 的 `angle` 与 `overrides[].angle` 是对 loop 的刚性旋转（绕规则 `center`），
   `rotate:false` 可关。旋转对 `ProfileSeg` 全部 6 种段**精确**成立，首期全部实现并逐种单测：
   line 旋转两端点；arc 旋转圆心、起止角加 Δ、`ccw` 不变、端点同步；ellipse/hyperbola 旋转中心、
   `angleXU` 加 Δ；parabola 旋转顶点、`angleXU` 加 Δ；spline 旋转全部 `poles`（控制多边形刚性变换
   是 B 样条的精确变换，`knots/multiplicities/weights` 不变）。
3. **实例语义**。每个实例都是 `segments` 的**深拷贝**（`cad.profile` 的 `contourAnglesToRadians`
   会就地改写 arc 角度，共享对象会被换算多次；用户传入的 loop 对象也不许被改）。`skip` 后的序号
   不回收。实例身份：返回数组携带不可枚举属性 `sites: ProfileSite[]`（`{ tag, x, y, angle, instance }`，
   `tag = `${opts.tag ?? 'rep'}.${k}``），`cad.profile` 收集到 Shape 元数据 `profileSites`，与
   `SketchSite` 同构，供未来 UI 特征树与标注回填。无 `tag` 时不进表（单实例不抄第二份真相的判据同草图）。

**展开上限**：实例数 × 每实例段数 > 1e5 → `E_PATTERN_TOO_LARGE`（§7）。

不合并进实体级 `gridPattern` 的理由与草图方案 §3.5 相同：步骤粒度不同，profile 必须在
求解/拉伸之前存在。`fai.repeated` 与实体级 pattern 的关系 = 草图阵列 vs 特征阵列，分层一致。

### 4.3 几何 helper 库：统一 `fai.*` 命名空间，全部精确几何

| 函数 | 作用 | 段形态 |
|:--|:--|:--|
| `fai.pt(x, y)` | 点字面量 `[x, y]` | — |
| `fai.polar(cx, cy, r, deg)` | 极坐标点（内部 `deg*DEGREE` 换算走既有 radianWraps） | — |
| `fai.arcSeg(cx, cy, r, a0, a1, ccw)` | 圆弧段（取代手写 A()）；`a0/a1` 为度，op 入口统一换算 | 一段 `kind:'arc'` |
| `fai.circle(r)` | **精确圆**：一段扫角 2π 的 arc（`geometry2d/adapt.ts` 对 2π 扫角保留 `makeCircle2d`，构面时拆两段半圆） | 一段 `kind:'arc'` |
| `fai.slotRing(w, d)` | 腰形环：两段半圆 + 两段直线，精确 | 4 段 |
| `fai.polygonRing(r, n)` | 正 n 边形环，**n 必填**、无默认值；这是唯一的多边形近似入口 | n 段 line |

**删除初稿的 `fai.circleRing(r, n=48)`**：它把孔做成 48 段直线，拉伸后一孔 48 个平面而非 1 个圆柱面，
下游 `fai_drill`、倒角、PMI 孔标注、STEP 导出（`ADVANCED_FACE` 圆柱面）全部退化，违反 BREP = 精确几何。
需要多边形时显式写 `fai.polygonRing`，让近似成为作者的有意选择。

规则：全部纯函数、确定性、无 IO；入参量纲按 dim-spec 登记；错误码 `E_HELPER_*`（`n < 3`、`r <= 0`、
`w <= d` 等）。

**注册与命名空间**：与 `toDegrees/toRadians` 的注册机制同源（units.ts 注册表 + runtime 挂 globalThis），
但命名空间风格必须区分——这是本方案的明确裁定：

| 类别 | 形态 | 例子 |
|:--|:--|:--|
| 既有裸名全局（保留，不改） | 无前缀、挂 `globalThis`，静态层已按类型识别 | `toDegrees(x)` / `toRadians(x)`（units.ts `SCRIPT_ANGLE_CONVERSIONS`）、`MM/INCH/DEGREE/RADIAN…`（`SCRIPT_UNIT_CONSTANTS`） |
| 新 helper（一律带前缀） | `fai.<name>(...)`，命名空间对象挂 `globalThis.fai` | `fai.pt` / `fai.polar` / `fai.arcSeg` / `fai.circle` / `fai.slotRing` / `fai.polygonRing` / `fai.locations` / `fai.repeated` / `fai.data` |

理由三条：其一，**短名裸全局必然撞车**——`pt/polar/arc/data/repeated` 这类名字用户极可能自定义同名变量或函数，
裸名注册（即使 `if (!(name in g))` 不覆盖）也会产生「调用到的是谁的实现」的静默歧义；`fai.` 前缀从语法上
消除该歧义。其二，**静态层已有命名空间通道**——metadata-extractor 的 `namespaces`（`cad/ui/cfg/sketch`）
与 `<ns>.<fn>()` call-ref 分支就是为这种库准备的，新增 `fai` 进该列表即可。其三，**兼容既有裁决**——
`toDegrees/toRadians` 是 2026-12-14 刚落地的裸名事实标准，改名等于推翻一批已交付件。
结论：**新的短名 helper 一律命名空间化；单位常量与角度换算维持现状裸名**；若未来要统一，只能以
「新增别名、旧名只读弃用」的渐进方式迁移。

`fai.locations` 与 `fai.repeated` 的**实现本体**放在 `lang/locations.ts` 与 `geometry2d/` 的叶子模块，
`api/` 侧只做注册；这样 `lang/plan-instances.ts` 可直接 import 同一实现做 check 期求值（§4.5），
不让 `lang/` 反向依赖 `api/`。

### 4.4 数据表驱动：`fai.data(key)`

loft 的多层截面（discs 的 49 层 × 10 片）本质是数据表，不该由脚本语言「生成」，而应作为资产读入。
挂点已存在：`cad.asset(key)` 返回 UTF-8 字符串。新增注册型 script global：

```js
fai.data('disc_blade0')   // → 解析后的数组（JSON 资产），形状 [{x,y}, …]
```

- 实现：runtime 注册纯函数，内部 `getBackends().assets.resolveByKey` + JSON.parse，按 key 缓存。
- **返回裸 JSON**（数组/对象），不返回预构造截面——否则资产格式与几何类型耦合。
  脚本写 `const sec = fai.data('disc_blade0'); cad.loft(sec.map((p,i) => profileAt(p,i)))`
  （需 §5.1 箭头放行）。
- **可复现性**：按 `docs/reproducibility-contract.zh.md`「字体、资产、纹理必须随源码内容寻址」，
  `fai.data` 读入的资产内容哈希（SHA-256）写入运行元数据（`ExecutionResult.infos` 与导出文件头），
  资产路径或内容变化即可在 compare 中暴露；同脚本不同资产不得判为等价。
- 配套：harness `--asset name=path` 注入。生成器退化为「数据准备器」，只产 JSON 资产与参数头。

### 4.5 check 期实例计数：对 `fai.*` 字面量实参直接求值

`<ns>.<fn>(...)` 在实参里是 `call-ref`，check 不求值；但 `fai.locations` / `fai.repeated` 是纯函数，
且实现在叶子模块，`lang/plan-instances.ts` 可以直接调用：

- `cad.profile({ contours: [..., fai.repeated(fai.circle(1.2*MM), {mode:'grid', x:{count:7,...}, ...})] })`
  中 call-ref 的实参全部为字面量/单位常量 → check 调用同一实现得到实例数，打印 `hole ×70`；
- 任一因子是变量/表达式 → 标 `dynamic`，runtime 发 `W_PATTERN_COUNT_DYNAMIC`（与草图既有口径一致）；
- `fai.repeated` 的首参（loop）若是 `fai.circle(...)` 等 helper 的 call-ref，同样静态求值；若是用户
  变量则 `dynamic`。

效果：profile 级阵列在 check 期**不比草图级差**，而且绕开了「count 引用变量才数不出」之外的黑箱。

**本期未做**（2026-12-15 实现时裁定延后）：`lang/plan-instances.ts` 的 `call-ref` 求值分支没有接
`fai.repeated`。原因：该文件的白名单是「草图语句」，profile 语句的条目归并逻辑与草图不同（草图条目按
`shapes[].kind` 计数，profile 的孔是 `contours` 里的一个数组元素），要接就得同时改条目形状与名册口径；
而它只是 check 期的**诊断增强**，不影响任何执行结果。现状：`fai.repeated` 的位置在 check 期不打印实例数，
run 完看名册仍是权威口径。单独立项时连同名册形状一起改。

### 4.6 实体级：新增 `cad.pattern(solid, rule)` 统一入口（P1）

既有 `linearPattern / circularPattern / gridPattern / rectangularPattern` 全部保留（已交付件零改动）。
新增一个接受**同一规则对象**的入口，向量升为 3D：

```js
cad.pattern(blade, { mode:'polar', axis:[0,0,1], center:[0,0,0], count:10 })      // = circularPattern
cad.pattern(disc,  { mode:'grid', x:{ dir:[1,0,0], count:2, spacing:14.298*MM },
                            y:{ dir:[0,1,0], count:2, spacing:14.298*MM } })      // = gridPattern
```

落地形态（2026-12-15 实现，`api/pattern-object.ts`）：

- **是一个 `defineOp`，不是普通函数**：它产出几何、要被 `check` 的符号表认识、要被 op 手册收录，三条都要求
  它走 op 注册通道；实现体只做「模式归一 + 参数翻译」，然后交给既有 `linearPattern / circularPattern /
  gridPattern`（`define-op` 的嵌套调用守卫会跳过内层语句锚点，角色表仍由被委托 op 产出，`replica[k]` 照旧）。
- 归一：`mode` / `kind` / `type` 三个别名都收，**同时出现且不一致**报 `E_PATTERN_MODE`（alias conflict），
  不猜意图；未知模式同样显式报错，不静默当 `linear`。
- 单轴退化：`grid` 的某一向 `count === 1` 时退化成 `linear`，避免 `gridPattern` 把标签写成 `replica[ix_iy]`
  （几何等价，标签变差）。
- 份数/间距/轴的合法性**不在这里重复校验**，由被委托 op 自己的断言负责，错误码与直接调用完全一致。
- 新 API 一律选项对象，不再增加位置参数（仓库已为位置参数错槽做过 F4 守卫，七参数的 `gridPattern`
  是同类风险）；`rectangularPattern` 与 `gridPattern` 是同一件事的两个签名，API 手册标注
  `rectangularPattern` 为兼容别名、推荐 `cad.pattern`。
- **`sites` 放弃在本期打通**（初稿把「2D 点表驱动 3D」列在本节）：它需要逐点平移 + `fuse` 的独立 BREP
  路径，与「只翻译参数」的定位不同；本期给显式 `E_PATTERN_UNSUPPORTED`（提示改用 `fai.repeated` 做 2D），
  不静默降级。§2.3 第 2 条的关系仍然成立，只是**实现侧**留作独立功能点。

## §5 语法层设计

### 5.1 箭头作值（P2，低风险，等价于既有 FunctionDeclaration 能力）

改动点仅两处白名单：`parseValueExpr` 与 `isExprWhitelist` 增加 `ArrowFunctionExpression`，
约束与 FunctionDeclaration 对齐——params 为纯标识符、body 为首期为 expression（block body
第二阶段再说）、不得捕获运行时可变状态（词法捕获允许，与 interp InterpClosure 现状一致）。
效果：`.map(x => …)` / `.filter(…)` 在 op 实参里可用；同时补 `E_VALUE` 文案说明合法形态。
验收：parity 测试覆盖 `[1,2,3].map(x=>x*2)` 在两后端一致；量纲测试角度 helper 嵌套箭头。

### 5.2 受控循环（P3）：建议取消，不重开 2026-12-11 裁决

初稿设计了「静态可证有界 + 运行期插桩 + 双后端 parity」三层护栏。首轮评审意见：**取消 P3**。

- 循环的剩余场景在 `fai.locations`（位置表）+ `map/filter`（截面表）+ `fai.data`（数据表）落地后
  基本为零；discs / Grid_box / pushboton 三个案例无一需要语句级循环。
- 三层护栏（静态求值器、interp/vm 双后端插桩、deadline 检查点下沉）各自是非平凡实现，且任一层漏过
  即卡死宿主主线程——2026-12-11 裁决的否决理由全部仍然成立。
- 若将来出现确需循环的案例，按初稿三层护栏方案单独立项，不在本方案内预留半成品。

明确不做：while/do-while、break/continue、switch/try 维持禁止。

## §6 迁移路径（以 discs 为例，其余件同理）

| 现状 | 目标形态 |
|:--|:--|
| 4 盘 `buildDisc()` ×4 + translate + compound | `cad.pattern(disc, { mode:'grid', x:{dir:[1,0,0], count:2, spacing:14.298*MM}, y:{dir:[0,1,0], count:2, spacing:14.298*MM} })`（P1 前用既有 `gridPattern`） |
| 10 叶片各自 loft 展开 | 先 loft 一个叶片，再 `cad.pattern(blade, { mode:'polar', axis:[0,0,1], count:10 })`（P1 前用既有 `circularPattern(blade, [0,0,1], 10)`） |
| 49 层 × 20 点截面字面量 | `fai.data('disc_blade0')` JSON 资产 + `flare` 变 helper `fai.flare(...)` |
| 954 KB JS | 参数区 + 数据资产 + ≤200 行脚本 |

Grid_box 的 70 键孔 → `fai.repeated(fai.circle(…), { mode:'grid', … })`（§4.2，精确圆柱孔）。
pushboton 件 → `fai.data` 承载截面表（其多边形离散性天然适配数据驱动）。
生成器保留但职责收窄为：测量 → JSON 资产 + 参数头，产物审阅只读脚本即可。

## §7 风险与护栏清单

1. `fai.data` 资产须纳入 harness 校验（存在性、JSON 合法、量纲由 dim-spec 管）；资产缺失
   报 `E_ASSET_MISSING`，与 import 的错误面一致；**资产内容哈希进运行元数据**（§4.4）。
2. 体积/质量：profile pattern 展开发生在 op 内，展开规模 = 实例数 × loop 段数，上限 1e5 段
   （`E_PATTERN_TOO_LARGE`），避免 UI 场景误用炸内存；`fai.locations` 实例数上限 1e4。
3. 规则词汇表收口的回归风险：`sketch/shapes.ts#planInstances` 改为调用 `fai.locations` 的实现后，
   既有 `shapes.test.ts` / `pattern-dims.test.ts` 必须零改动全绿；`gridPattern` 的标签顺序不动。
4. 精确 helper 的端到端验证：`fai.circle` 拉伸后的孔必须是**圆柱面**（面类型断言），STEP 导出含
   `CYLINDRICAL_SURFACE`；这条测试是防止 `circleRing` 类回潮的钉子。实测口径（2026-12-15）：孔的环由
   两段半圆边组成（`blueprintToWire` 把整圆拆两段 `makeArcEdge`），因此**每个孔是 2 个圆柱面**（母线处
   切开），断言写 `70 * 2` 而不是 `70`；若谁改回 48 段多边形，圆柱面数会归零（变 48 个平面），断言立刻红。
5. 兼容性：所有新增均为可选参数/新增函数/新增 op，旧脚本（含已交付的 9 个件）零改动回放通过。

## §8 验收

1. 单测：`fai.locations` 各模式实例序/坐标/override/错误码；`fai.repeated` 三条语义（增量/绝对、
   6 种段旋转逐种、深拷贝）；helper 量纲与 `E_HELPER_*`；`fai.data` 解析、缺失、哈希登记；
   箭头白名单正反例。
2. check：`plan-instances` 对 `fai.repeated` 字面量实参打印实例数，动态因子标 `dynamic`。
3. parity：`test/lang`、reproducibility-contract §5 全绿，新增箭头/map-helper 用例。
4. 端到端（真 occt）：discs 用新形态重建 → compare_v6 同指标（体积差 −0.01% 内）；
   Grid_box 键孔件体积差维持 ≤1e-9%，且 70 孔各为单圆柱面；pushboton 件回放。
5. 回归：`scripts/check-api-coverage`、harness dry-run、现有件全量重放。

## §9 分期与裁决点

| 批次 | 内容 | 风险 | 依赖 | 状态（2026-12-15） |
|:--|:--|:--|:--|:--|
| P0 | §4.1 `fai.locations`（含 `planInstances` 收口）+ §4.2 `fai.repeated` + §4.3 精确 helper + §4.5 check 计数 | 低 | 无 | 已交付；§4.5 延后（见该节） |
| P1 | §4.4 `fai.data`（含资产哈希）+ §4.6 `cad.pattern` | 低 | P0 | 已交付；`sites` 延后（见 §4.6） |
| P2 | §5.1 箭头作值 | 低 | P0 并行 | 已交付（vm / interp 双后端） |
| ~~P3~~ | ~~§5.2 受控循环~~ **已取消** | — | — | 按裁决不做 |
| P4 | §6 迁移与生成器退役 | 中 | P0–P2 | 未开始（依赖已齐） |

落地清单（对应源码，便于核对）：

- `lang/locations.ts`：三层唯一规则求值器（`planRuleInstances` / `planRulePositions` / `instancePoints`），
  14 种 `RuleIssueKind`；`sketch/shapes.ts#planInstances` 改调它后 `test/sketch` 594 项零改动全绿。
- `geometry2d/profile-construct.ts`：`fai.pt/polar/arcSeg/circle/slotRing/polygonRing/locations/repeated`，
  `circle` 是真圆弧（不是多边形环），六种段精确仿射，`sites` 表挂在返回数组的**不可枚举**属性上。
- `api/fai.ts` + `runtime-state.ts`：命名空间注入、`fai.data` 的 SHA-256 登记（`ExecutionResult.assetDigests`）。
- `api/pattern-object.ts`：`cad.pattern(solid, rule)`（defineOp，委托既有 pattern op）。
- `lang/metadata-extractor.ts` + `cad-runtime/{direct-executor,interp/closure,interp/eval-expr}.ts`：箭头作值
  （vm 与 interp 双后端，含同名遮蔽用例）。

测试：`test/lang/locations`(20)、`test/geometry2d/profile-construct`(15)、`test/cad-runtime/fai-namespace`(6)、
`test/cad-runtime/arrow-args`(4)、`test/cad-runtime/pattern-object`(10)、`test/runtime-state-asset-digests`(4)；
另 `test/lang test/geometry2d test/sketch test/api` 合计 268 文件 / 3074 项全绿。

裁决点（均已裁决）：

1. `fai.locations` 作为三层共用原语落地 —— **是**；
2. P3 受控循环 —— **取消**；
3. `rectangularPattern` 降为兼容别名、推荐 `cad.pattern` —— **是**（手册随生成器口径）。
