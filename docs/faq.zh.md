# faijs FAQ

[English](faq.md) | 中文

> faijs API 面的常见问题。每条回答自包含；权威契约见 [api-contract.zh.md](api-contract.zh.md) 与 [library-dev-guide.zh.md](library-dev-guide.zh.md)。

## Q1: `compatOp` 的含义是什么？

一句话：**compatOp 是把"只有 BREP 实现——输入内核句柄、返回 `Result`——的库函数"包装成 faijs 语句 op 的适配器**——它不是第二条实现路径，而是站在 `defineOp` 之上的薄适配层。源码位置 `packages/core/src/api/internal/compat-op.ts`。

背景——op 三分类（见 `AGENTS.md`）：

| 类型 | 写法 | 引擎 | 例子 |
|---|---|---|---|
| op（`defineOp`） | `defineOp({ naming, brep, ... })` | 仅 BREP 链——`brep` 是唯一实现槽 | `box`、`union`、`fillet` |
| **compat op** | `compatOp(fn, spec)` | 仅 BREP 链——在 `defineOp` 之上适配"内核句柄 / 返回 `Result`"的函数 | `fuse`、`cut`、`extrude` |
| 纯投影 | re-export，不是 op | — | `Sketcher`、`ok`/`err`、`getFaces` |

为什么存在：`defineOp` 要求实现直接返回 Shape 产物，而 brepjs 形态的库函数收内核句柄、返回 `Result`。compatOp 是这个形态函数的唯一适配入口。（`cad` 只有 BREP 链，网格运算在独立的 `cad_mesh` 命名空间；`defineOp` 没有 mesh 槽。）

内核引擎：机制本身是内核中立的。适配器经 `getBrepApi()`（引擎中立的 L1 契约 `BrepEngineApi`）调用，已注册的引擎有 `occt`（默认）、`brepkit`、`brep_mock`（见 `brep/engine/types.ts` 的 `BREP_ENGINE_IDS`）。是否限定内核只由 `spec.kernel` 声明（`'common' | 'occt' | 'smlib'`，可带 `partial: true`；非 `'common'` 即"平台 op"）：`'common'` 在任何引擎上都能跑；`'occt'` / `'smlib'` 要求对应内核，已废弃的 `brepkit` 仍按 legacy 兼容例外放行 `'occt'`。已删除的 `engines` 字段会在声明期（以及 `assertLibConforms` / 库装配期）被明确报迁移错误并指向 `kernel`。内核不匹配时会在执行前静态报 `E_BREP_UNSUPPORTED`，没有运行时回退。

它只做两件事（其余机制全归 `defineOp` 所有）：

1. **spec 透传**：`CompatSpec` 直接继承 `Omit<DualOpOptions, 'mesh' | 'brep'>`，`kernel`/`partial`/`outputs`/`slotMap`/`schema`/`naming` 自动同步——单一事实来源，不自造字段。
2. **适配器构造**（defineOp 无法共享的两个桥接步骤）：
   - **调用 + unwrap**：调用库函数，经共享 `unwrapResult`——`err` 变成携带 op 名 + `BrepError` 码的 `OpError` 抛出；支持 async 库函数（先 await 再 unwrap）。
   - **adoptOut（收编）**：把产物里的顶层内核句柄（或 `outputs` 声明的字段）经 `adoptEntity` 收编为 faijs `Shape`（注销 finalizer + `fromHandle`），并透传调用点的 `segments` 三角化密度。

之后 defineOp 负责其余一切：按 `kernel` 对当前 BREP 引擎做静态校验、`DUAL_OP_META` 挂载、`assertLibConforms` 校验。所以 compatOp 产物与 defineOp 产物完全同构。

对脚本开发者的实际意义：`.faijs` 里调 `cad.fuse(...)` / `cad.cut(...)` / `cad.extrude(...)`，背后就是 compatOp 包装的 op，跑在 BREP 链上（`cad` 唯一一条链）；当前引擎不在其 `kernel` 允许范围时执行前静态报 `E_BREP_UNSUPPORTED`，没有运行时回退。库开发者写第三方 op 时：自己对着 BREP 链实现就用 `defineOp`；包装"内核句柄 / 返回 `Result`"的函数就用 `compatOp`，边界上的 Result 自动 unwrap；网格运算在独立的 `cad_mesh` 命名空间声明，不经 `defineOp`。经 `registerLib` 注册的库函数会被 `admitCompatLib` 自动经 compatOp 提升，裸函数无法绕过语句级边界契约。

## Q2: 纯投影和 op 的区别是什么？

核心一句话：**op 是"执行引擎会调度执行的运算"，纯投影只是"TS 层的 re-export/包装函数"——它根本不是 op，不走执行链路。**

| | op（dual-op / compat op） | 纯投影 |
|---|---|---|
| 本质 | `defineOp` / `compatOp` 产生的运算对象，带 `DUAL_OP_META` 元数据 | 普通函数/类的 re-export，无 op 元数据 |
| 执行方式 | 进 faijs 虚拟机执行，语句级调度 | 被调用代码同步直接调用，就是一次普通函数调用 |
| 引擎校验 | 执行前按 `kernel` 对当前 BREP 引擎做静态校验，无运行时回退 | 无引擎校验 |
| Result 边界 | 语句边界自动 unwrap（err → `failedAt`） | 无语句边界；是 TS 兼容面，Result 原样返回给调用者 |
| 符号表 | 进 `symbol-table.generated.ts`，是脚本面 `cad.<name>` 的合法 op | 不进 op 符号表，脚本面（`.faijs`）一般看不到它 |
| 典型例子 | `box`、`union`、`fuse`、`extrude`、`fillet` | `Sketcher`/`Blueprint`/`draw` DSL、`ok`/`err`/`isErr` 组合子、`getFaces`/`getEdges` 子形状查询 |

为什么要区分：`cad` 命名空间里除了"几何运算"还有一类东西——查询、组合子、DSL 构造器。它们的共同特征是：

1. **不产生新的几何产物需要引擎计算**——比如 `getFaces(shape)` 只是把已有形状的子形状列出来；`ok`/`err` 是 Result 工具函数，跟几何无关。
2. **不是 op 包装**——没有 `defineOp`/`compatOp` 元数据、没有语句级 Result 边界、没有引擎校验，自然不适用 op 机制。
3. **面向 TS 库开发者，不面向 `.faijs` 脚本**——纯投影属于"TS 兼容面"：库开发者从 `@faicad/faijs/*` 子路径 import 直接用，调用即执行，返回值不经语句级 unwrap。

判据：这个东西需要引擎在语句执行时沿着 BREP 链算出几何 → 是 op（用 `defineOp` 或 `compatOp`）；这个东西只是把已有能力换个名字暴露出去（re-export、查询、工具函数、DSL）→ 是纯投影，直接 re-export，别包成 op。

## Q3: 扫掠（`cad.sweep` / `cad.pipe`）体积为什么明显偏小？

**脊柱不许折线。** 内核沿脊柱扫掠时按**脊柱切向**推导截面朝向，折线脊柱的每一段只有整段一个方向，相邻段的转角被"跳过"，于是体积按 **2/π ≈ 0.6366** 打折（N 段密采样圆弧结果一致，采样再密也救不回来；两段 90° 折线更惨，只剩 1/2）。

- 可用形态：**单段直线**，或**单段真弧**；
- 真弧写法：`cad.circleArc` 产出**一条 edge**，用 `cad.wireFromEdges([arc])` 组装成 wire 再当脊柱：
  ```js
  let spine = cad.wireFromEdges([cad.circleArc([0,-10,0], [1,0,0], 10, DEGREE(0), DEGREE(90))])
  let part  = cad.sweep(cad.box(4,4,0.1), spine)
  ```
- 现在这个错误**会被挡下**：`sweep` / `sweepRaw` / `pipe` 在出结果前用 `面积 × 脊柱长度` 对账体积，偏差 >5% 抛 `E_SWEEP_VOLUME_MISMATCH`（阈值可用 `setSweepVolumeTolerance` 调，默认 5%）。

## Q4: `cad.revolve` 转出来是"一片"，体积 0，但 `shapeType` 还说是 solid？

截面平面**不含旋转轴**。轮廓落在与轴垂直的平面上时，绕轴一圈扫出的是零厚度平面环——体积恒为 0，但拓扑上它仍是"闭合的面片"，所以类型查询会答 `solid`，别拿它当判据。

- 修：把轮廓搬到**含轴平面**（如 XZ 绕 Z 轴）。注意 `cad.profile` **只吃 `contours`、没有 `plane` 参数**（轮廓永远在 XY），要用 `cad.rotate(pr, DEGREE(90), { axis: [1, 0, 0] })` 搬过去（可用 `rotate` / `place` / `applyMatrix`）；
- 判据：`cad.revolve` 已内置零厚度守卫，直接抛 `E_REVOLVE_ZERO_THICKNESS`，不会再交出"体积 0 的实心件"。

## Q5: 多输入 `cad.union` 之后面命名（`faceRef`）为什么拿不到了？

`union` 在 **≥3 个输入**时走内核一次合并（`fuseAll`），几何正确（不再出现链式 fuse 的丢操作数/非流形边），但**内核 fuseAll 不产面演化表** ⇒ 结果没有 `roleTable` ⇒ `faceRef` 退化为 nameless。

- 几何正确优先：这是既定取舍，不是缺陷；
- 需要面命名时：改写成两两 `cad.union(a, b)` 链式（每步都有 `*WithHistory`），或先在链式路径上 `unifySameDomain` 再取面。

## Q6: 几何验收报告该怎么判读？

| 情形 | 报告状态 | 是否可标 EQUIVALENT | 处理要求 |
| --- | --- | --- | --- |
| 包围盒/体积/质心/拓扑达标，布尔 `OK` | `EQUIVALENT` | 是 | 正常入库 |
| 几何指标达标，布尔 `SLIVER_SUSPECT` | `GEOMETRY_EQUIVALENT_UNVERIFIED` | 否 | 检查 `residualOverArea`、`suspectCause` 与源 STEP 容差，人工复核后仍不得自动改判 |
| 几何指标达标，布尔 `DEGENERATE_SUSPECT` / `UNAVAILABLE` / `TIMEOUT` | `GEOMETRY_EQUIVALENT_UNVERIFIED` | 否 | 检查 `booleanPerturbation` 与 `suspectCause`，必要时拆分实体逐件比较 |
| 体积/质心/包围盒/拓扑任一不达标 | `DIFFERENT` | 否 | 定位首个差异面/成员再修，不接受用布尔扰动掩盖 |

报告首部记录 `engineVersion` 与生效的 `compareOptions`（`linearTolerance`、`volumeRelativeTolerance`、`booleanVolumeTolerance`、`booleanSliverFactor`、`booleanMode`、`pairingStrategy`、`poseMode`），避免旧报告与当前内核结果混淆。

## Q7: 内核坐标是局部坐标还是世界坐标？

`import_step` 产出的形状句柄已烘焙 XCAF 放置变换：`faceDetails` / `edgeDetails` 的坐标（`location`、`normal`、`axis`、`p1`/`p2`）以及所有内核测量均为**世界坐标**。**不要**再把 `faijs:assemblyMembers`（或 `cad.stepPlacements`）的 `location` 乘到内核查询结果上，否则会双重变换。`cad.stepPlacements(shape)` 只读元数据，`location` 为 3×4 行主序 `[r00,r01,r02,tx,r10,r11,r12,ty,r20,r21,r22,tz]`，缺失时返回空数组。直接读 STEP 文本局部坐标的解析器必须先自行映射放置（faijs-step `analyze_geom.mjs --world`）再与内核查询对拍。
