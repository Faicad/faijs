# 脚本设施扩展：让 .fai.js 从「生成展开」回到「参数化表达」

> 2026-12-15｜状态：方案（待评审）
> 相关：`docs/plans/2026-12-11-model-language-control-flow-narrowing.md`（禁控制流裁决）、
> `docs/plans/2026-12-04-sketch-pattern-sites.md`（草图阵列）、`docs/reproducibility-contract.zh.md`、
> `packages/core/src/lang/metadata-extractor.ts`、`packages/core/src/api/{pattern,replicate,profile}.ts`

---

## §0.1 背景案例索引（供评审对照，均在 `..\faijs-step`）

本方案的形态判断来自三个真实交付案例，评审时可直接打开对照：

| 案例 | 路径 | 生成展开规模 | 对应本方案 |
|:--|:--|:--|:--|
| discs（STL→参数化，本次主案例） | `model3/discs_recon/`（交付根：`discs.fai.js` 954KB；`rebuilt.step`；`doc/APPROACH.md`、`doc/SEMANTIC_PIPELINE.md`、`doc/CGAL_VS_NUMPY.md`；脚本 `scripts/_tmp_*.py`，产物 `out/compare_v*.log`、`blades3.json`） | 10 叶片 × 9 层截面 + 4 盘字面展开 | §3.1 / §3.2 / §3.4 / §5 的迁移表 |
| Grid_box（STEP→精确重建，70 键孔） | `Dani_GT/Grid_box/`（`Grid_box.fai.js` 536 行；`doc/APPROACH.md`） | 70 × 4 段弧逐条手写 | §3.1 profile 级阵列的首个落地对象 |
| pushboton v4（离散 B-rep） | `Dani_GT/Polyformer_pushboton_v4/`（`v4_freecad.fai.js`；`doc/APPROACH.md`、`../../docs/2026-12-14-pushboton近似重建方案.md`） | 8136 面切片数据驱动 | §3.2 `fai.data` 的目标场景 |

另可参考 STEP 侧精确重建流水线的公共脚本：`faijs-step/scripts/{stepgeom.py, analyze_geom.py, compare_steps.mjs, fai_run.mjs}`。

---

## §0 背景与目标

现状工作流里，复杂件被迫走「Python 生成器算好一切 → 把结果字面展开成 .fai.js」的路：
discs 的 `discs.fai.js` 954 KB、Grid_box 的键孔逐条手写弧。这种产物不可读、不可编辑、
不可参数化，且把「生成逻辑」和「几何真源」混在一起。

目标：不推翻 2026-12-11 禁控制流裁决的前提下，补足三类设施，使常见重复模式（阵列、批量轮廓、
辅助几何构造、有界迭代）可用原生脚本面表达。分四批推进：API 层（无语法变更）→ 箭头作值 →
受控循环（需裁决）→ 迁移退役生成展开。

## §1 现状盘点（实测）

### 1.1 pattern 家族：实体级已齐，草图级已有，profile 级空白

| 层 | 设施 | 状态 |
|:--|:--|:--|
| 实体级 | `linearPattern` / `circularPattern` / `gridPattern` / `rectangularPattern` / `mirrorJoin` | 已有；BREP 路径 `kernel.fuseAll(raw)` 融合为单实体并回投 `replica[k]/<inner>` 角色；keep 语义不消费输入 |
| 草图级 | `cad.sketch` 形状条目上的 `pattern`(linear/grid/polar) + `sites` + `overrides`，实例表 `SketchSite` | 已有（2026-12-04 落地，plan 见 sketch-pattern-sites） |
| **profile 级** | 轮廓阵列构造器（`fai.repeated(loop, rule)`） | **空白**：`api/profile.ts` 与脚本面均无；discs 的叶片 loft、Grid_box 的 70 键孔都需要它 |

两个待处理事项（本方案 §3.4 先行）：

- **fuseAll 语义未实测**：discs 中 `cad.union` 会丢弃互不相交成员（4 盘阵列因此改用
  `cad.compound`）。`linearPattern` BREP 路径同样 `fuseAll` 后返回单实体，若内核适配器
  同语义，则 10 叶片（互不相交）与 4 盘这类最自然的用法会丢件。必须先实测再定 API。
- **动态数量**：sketch-pattern-sites §7 已记账「count 引用变量时 check 数不出实例数」，
  profile 级阵列沿用同一限制。

### 1.2 函数：声明式一等公民，箭头作值是缺口

- **FunctionDeclaration 完全合法**：metadata-extractor 顶层预扫描（L2003，params 须纯标识符），
  收集为 `FunctionEntry`（name/bodyRange/bodyHash）；执行侧 VM 由 JS 引擎原生 hoist、
  interp 由 `hoistBlockText` 文本提升；调用不存在函数报 `E_REFERENCE`。
  → `A(cx,cz,r,p0,p1,via)` 这类辅助函数**可以直接声明**，此前生成器逐点展开只是工程选择。
- **箭头作值不可用**：op 实参静态求值通道 `parseValueExpr` 的白名单是 Literal / Identifier /
  运算 / 模板 / 条件 / 数组 / `<ns>.<fn>(...)` / 白名单表达式（`isExprWhitelist`），
  `ArrowFunctionExpression` 落 default → `E_VALUE: unsupported value expression`。
  注意解释器本身支持箭头（`eval-expr.ts` L186 返回 `InterpClosure`），堵点只在参数通道。
- 内建几何 helper 缺失：脚本 globals 现有 `toDegrees/toRadians` 这类单位换算注册先例，
  但没有 `pt/polar/arc/ring` 这类几何构造器。

## §2 设计原则

沿用仓库既有裁决，不重开争议：单条语句 = 一个执行单元、产物写在 ctx、append 是代码编辑、
check/run 同一门禁、双后端 parity、量纲 `* MM / * DEGREE` 显式。本方案只做「补出口」，
不改执行模型；语法放宽（若有）必须连带资源护栏，详见 §5。

## §3 API 层设计（无语法变更，可立即开工）

### 3.1 profile 级阵列：注册轮廓阵列构造器

复用草图阵列为同一套语义（源 + 规则 + 实例表 + 例外）。注意 `ProfileLoop` 本体是
`{segments:[…]}` 纯数据（`api/profile.ts:151`），且 op 实参白名单不接受 object spread
（metadata-extractor L1471），所以**不采用「条目挂 pattern 属性」的写法**，而是注册
script-global 构造器，产物即展开后的 loop 数组，可整体作 `contours:` 元素
（Identifier 或 `<ns>.fn(...)` call-ref 均已在实参通道合法，先例：`cad.asset()`）：

```js
const hole = fai.circleRing(1.2*MM)                 // 单个 loop 数据（48 点圆环）
const holes = fai.repeated(hole, {
  mode:'grid', x:{count:7, spacing:4*MM}, y:{count:10, spacing:4*MM},
  overrides:[{index:13, skip:true}],
})
cad.profile({ contours: [plateLoop, holes] })     // contours 接受嵌套数组，op 内拍平
```

落点：`packages/core/src/api/` 新增纯函数模块（TS 侧展开，实例序与 tag 派生复刻
sketch/shapes.ts `planInstances`），经 units/script-globals 注册表挂到脚本面。
新增错误码 `E_PATTERN_*`（冲突、spacing=0、index 越界、超上限——沿用草图方案的错误分类）。
实例表写入命名元数据供未来 UI 特征树使用（与 SketchSite 同构）。
不合并进实体级 `gridPattern` 的理由与草图方案 §3.5 相同：步骤粒度不同，profile 必须在
求解/拉伸之前存在。`fai.repeated` 与实体级 pattern 的关系 = 草图阵列 vs 特征阵列，分层一致。

**业界对照（2026-12-15 调研）**：三层做法——(a) 语言级循环（OpenSCAD `for`、CadQuery/
build123d 原生 for/map；faijs 禁控制流恰好抽掉此层）；(b) 库级位置对象（build123d
`GridLocations/PolarLocations` + `with ... : Circle(mode=SUBTRACT)`、CadQuery `.rarray()`/
`.polar_array()`）；(c) 应用级特征命令（SW/Fusion/NX/CATIA 的草图级 vs 特征级两组
Linear/Circular Pattern，含 skip/起始角/沿路径/数据表驱动）。OCCT 内核无任何 pattern
算子——pattern 永远是服务层组合。本方案取 (b) 的函数式变体；**待裁决项**：是否先抽
`fai.locations(rule)` 位置表原语（与 Locations 心智模型对齐、支撑 skip 子集与未来沿路径
阵列），`fai.repeated` 退化为它的应用；最小实现维持现设计。

### 3.2 数据表驱动：`fai.data(key)`

loft 的多层截面（discs 的 49 层 × 10 片）本质是数据表，不该由脚本语言「生成」，而应作为
资产读入。挂点已存在：`cad.asset(key)` 返回 UTF-8 字符串。新增注册型 script global：

```js
fai.data('disc_blade0')   // → 解析后的数组（JSON 资产），形状 [{x,y}, …]
```

实现：runtime 注册纯函数，内部 `getBackends().assets.resolveByKey` + JSON.parse，缓存。
脚本写 `const sec = fai.data('disc_blade0'); ... cad.loft(sec.map((p,i)=>profileAt(p,i)))`
（需 §4.1 箭头放行；或让 `fai.data` 直接返回预构造截面数组，连 map 都不需要）。
配套：harness `--asset name=path` 注入。这样生成器退化为「数据准备器」，只产 JSON 资产与
参数头，不再产 954 KB JS。

### 3.3 几何 helper 库：统一 `fai.*` 命名空间

与 `toDegrees/toRadians` 的注册机制同源（units.ts 注册表 + runtime 挂 globalThis），
但**命名空间风格必须区分**——这是本方案的明确裁定：

| 类别 | 形态 | 例子 |
|:--|:--|:--|
| 既有裸名全局（保留，不改） | 无前缀、挂 `globalThis`，静态层已按类型识别 | `toDegrees(x)` / `toRadians(x)`（units.ts `SCRIPT_ANGLE_CONVERSIONS`）、`MM/INCH/DEGREE/RADIAN…`（`SCRIPT_UNIT_CONSTANTS`） |
| 新 helper（一律带前缀） | `fai.<name>(...)`，命名空间对象挂 `globalThis.fai` | `fai.pt` / `fai.polar` / `fai.arcSeg` / `fai.circleRing` / `fai.slotRing` / `fai.repeated` / `fai.data` |

理由三条：其一，**短名裸全局必然撞车**——`pt/polar/arc/data/repeated/flare` 这类名字用户
极可能自定义同名变量或函数，裸名注册（即使 `if (!(name in g))` 不覆盖）也会产生「调用到
的是谁的实现」的静默歧义；`fai.` 前缀从语法上消除该歧义。其二，**静态层已有命名空间
通道**——metadata-extractor 的 `namespaces`（`cad/ui/cfg/sketch`）与 `<ns>.<fn>()` call-ref
分支就是为这种库准备的，新增 `fai` 进该列表即可，自由标识符告警（S4_UNREGISTERED_GLOBAL）
也天然不适用。其三，**兼容既有裁决**——`toDegrees/toRadians` 是 2026-12-14 刚落地的裸名
事实标准（含静态类型特判与 `angle: toRadians(90)` 报错文案），改名等于推翻一批已交付件；
而它们的名字足够独特、不带量纲前缀也不易误用，保留裸名成本最低。结论：**新的短名 helper
一律命名空间化；单位常量与角度换算维持现状裸名**；若未来要统一，只能以「新增别名、
旧名只读弃用」的渐进方式迁移，不做破坏性切换。

| 函数 | 作用 |
|:--|:--|
| `fai.pt(x, y)` | 点字面量 |
| `fai.polar(cx, cy, r, deg)` | 极坐标点（内部 `deg*DEGREE` 换算走既有 radianWraps） |
| `fai.arcSeg(cx, cz, r, a0, a1, via)` | 圆弧段（两端点 + 过点判绕向，取代手写 A()） |
| `fai.circleRing(r, n)` | n 点圆环（默认 48） |
| `fai.slotRing(w, d)` | 腰形环 |

规则：全部纯函数、确定性、无 IO；入参量纲按 dim-spec 登记；错误码 `E_HELPER_*`。
注册落点：units.ts 同级新增 helper 模块 + runtime 注册循环（与 `SCRIPT_ANGLE_CONVERSIONS`
同一位置，L1033 同款）；`namespaces` 增加 `'fai'`。`A()` 类手算 atan2 的场景整体消失。

### 3.4 pattern 不相交保留语义

第一步实测：对互不相交的两份副本分别跑 `kernel.fuseAll` 与 `cad.union`，比较成员数。
两种结果对应两个设计：

- 若 `fuseAll` 已保留全部成员 → 只需在文档明确该语义，discs 的 4 盘/10 叶片即可改用
  pattern 家族（附测试锁死语义）。
- 若同 `union` 丢成员 → 五个 pattern op 增加选项 `fuse?: boolean`（默认 true 保持兼容），
  `fuse:false` 返回 `cad.compound` 形态的成员集合；角色表对「未融合」形态如实缺席
  （同网格链口径）。另加 `cad.patternMembers(...)`？不需要——compound 已是既有设施。

## §4 语法层设计

### 4.1 箭头作值（P1，低风险，等价于既有 FunctionDeclaration 能力）

改动点仅两处白名单：`parseValueExpr` 与 `isExprWhitelist` 增加 `ArrowFunctionExpression`，
约束与 FunctionDeclaration 对齐——params 为纯标识符、body 为首期为 expression（block body
第二阶段再说）、不得捕获运行时可变状态（词法捕获允许，与 interp InterpClosure 现状一致）。
效果：`.map(x => …)` / `.filter(…)` 在 op 实参里可用；同时补 `E_VALUE` 文案说明合法形态。
验收：parity 测试覆盖 `[1,2,3].map(x=>x*2)` 在两后端一致；量纲测试角度 helper 嵌套箭头。

### 4.2 受控循环（P2，高门槛，需 Owner 裁决）

前提：不满足下述任一条件的循环一律维持 `E_CONTROL_FLOW`。放行形态限定为**静态可证有界**：

- `for (const x of ARRAY_LITERAL)`：ARRAY_LITERAL 为字面量数组（元素个数即上界）；
- `for (let i = 0; i < N; i++)`：N 为字面量或常量折叠可得（复用 `tryFoldConstExpr`）。

三层护栏（缺一不可，回应 2026-12-11 plan §1 的三条缺口）：

1. **静态**：`assertNoBannedControlFlow` 就地升级——命中循环先做上界证明，通过则记
   `unit.loopBound` 供 check 打印；证明失败仍拒。
2. **运行期**：插桩——循环体每轮检查 deadline（把 `executionTimeoutMs` 的检查点从
   「单元间」下沉到「块边界」，复用 execution-limit-error 的 code=E_EXEC_LIMIT 口径）；
   interp 侧加 `MAX_LOOP_ITERS`（默认 1e5 量级，超了 `E_LOOP_LIMIT`）。
3. **双后端**：vm 后端块内是原生 JS，插桩走文本改写（在循环体首行注入
   `__f_loop_tick(__f_stmt())` 计数调用），interp 走解释器计数——两者共用同一限额常量；
   parity 契约新增循环用例。任一后端无法等价 → 该形态降级为 interp-only 并在 check 告警。

明确不做：while/do-while、break/continue、switch/try 维持禁止；循环内禁止 await/IO
（SecurityScanner S2 既有能力黑名单照常生效）。

## §5 迁移路径（以 discs 为例，其余件同理）

| 现状 | 目标形态 |
|:--|:--|
| 4 盘 `buildDisc()` ×4 + translate + compound | `cad.gridPattern(disc, [1,0,0],[0,1,0], 2,2, 14.298*MM,14.298*MM, {fuse:false})` |
| 10 叶片各自 loft 展开 | `cad.circularPattern(blade, [0,0,1], 10, 36*DEGREE, {fuse:false})` |
| 49 层 × 20 点截面字面量 | `fai.data('disc_blade0')` JSON 资产 + `flare` 变 helper `fai.flare(...)` |
| 954 KB JS | 参数区 + 数据资产 + ≤200 行脚本 |

Grid_box 的 70 键孔 → `fai.repeated`（§3.1）。pushboton 件 → `fai.data`
承载截面表（其多边形离散性天然适配数据驱动）。生成器保留但职责收窄为：测量 → JSON 资产 +
参数头，产物审阅只读脚本即可。

## §6 风险与护栏清单

1. `fuseAll` 语义未定前不得宣称 pattern 可用于不相交件（§3.4 先行实测）。
2. `fai.data` 资产须纳入 harness 校验（存在性、JSON 合法、量纲由 dim-spec 管）；资产缺失
   报 `E_ASSET_MISSING`，与 import 的错误面一致。
3. 循环放行的静态证明误判（把动态当上界）→ 单测覆盖反例；run 侧限额兜底。
4. 体积/质量：profile pattern 展开发生在 op 内，展开规模 = 实例数 × loop 大小，需上限
   （默认 1e4 loop，超出 `E_PATTERN_TOO_LARGE`），避免 UI 场景误用炸内存。
5. 兼容性：所有新增均为可选参数/新增函数，旧脚本（含已交付的 9 个件）零改动回放通过。

## §7 验收

1. 单测：profile pattern 实例序/tag/错误码；helper 量纲；`fai.data` 解析与缺失；
   箭头白名单正反例；循环上界证明正反例 + 限额触发。
2. parity：`test/lang`、reproducibility-contract §5 全绿，新增循环/箭头/map-helper 用例。
3. 端到端（真 occt）：discs 用新形态重建 → compare_v6 同指标（体积差 −0.01% 内）；
   Grid_box 键孔件体积差维持 ≤1e-9%；pushboton 件回放。
4. 回归：`scripts/check-api-coverage`、harness dry-run、现有件全量重放。

## §8 分期与裁决点

| 批次 | 内容 | 风险 | 依赖 |
|:--|:--|:--|:--|
| P0 | §3.1 profile pattern + §3.3 helper 库 | 低 | 无 |
| P1 | §3.4 fuse 语义实测与选项 + §3.2 fai.data | 低 | P0 |
| P2 | §4.1 箭头作值 | 低 | P0/P1 并行 |
| P3 | §4.2 受控循环 | 高（重开裁决） | P2 + 三层护栏 + parity |
| P4 | §5 迁移与生成器退役 | 中 | P0–P3 |

裁决点：P3 需 Owner 确认「静态可证有界 + 双层限额」是否构成对 2026-12-11 裁决的有效修订；
若否，P3 取消，靠 P0–P2 的 comprehension（map/filter/flatMap + helper）+ 数据资产覆盖
绝大多数场景——现有证据（discs/Grid_box/pushboton 的形态）表明这一覆盖是够的。
