# faijs 草图能力对标 FreeCAD——后续功能交接文档

- **日期**：2026-12-09
- **关联方案**：`docs/plans/2026-12-09-sketch-capability-gap-analysis-and-plan.md`（本仓）
- **目的**：交接已完成的工作、当前状态、以及后续待推进的功能与跨仓待办
- **状态更新日期**：2026-12-10（据当前源码、git 记录与四仓工作区核对）
- **方案出处**：WorkBuddy（会话模型）+ 当前源码 / git diff 核对
- **涉及仓库**（四仓）：
  - `faijs`（本仓）
  - `occt-wasm`（`../occt-wasm`）
  - `app_faicad`（`../app_faicad`）
  - `faijs-freecad`（`../faijs-freecad`）

---

## §1 已完成工作总览

### 1.1 faijs 仓内已完成阶段

| 阶段 | 缺口编号 | 状态 | 草图测试数 | 关键产出 |
|---|---|---|---|---|
| 0 | G5-2 | ✅ | — | occt-wasm 依赖从 5.6.0 升到 5.24.1；圆锥曲线回归探针（8 用例）；API 契约定义 |
| 一 | G1-2 | ✅ | 334 | 椭圆弧全链贯通（投影→求解→轮廓）；`ellipse-arc-roundtrip.test.ts`（8 用例） |
| 二 | G2-2 | ✅ | 339 | `arcAngle` 参与求解（降为 planegcs `difference` 约束）；`arc-angle-constraint.test.ts`（5 用例） |
| 三 | G1-3/G1-7 | ✅ | 347 | B 样条权重 + 精确构面（椭圆/B 样条进面为精确曲线边，不再折线化）；`bspline-rational.test.ts`（8 用例） |
| 四 | G2-3/4/5/6/7 | ✅ | 369 | 约束语义补齐：driving/name/id/virtual/constraintOrientation 往返；Block/Weight/SnellsLaw/Text/Group 全补齐；referenceValues 实测值回传；`tangent_le`/`angle_via_point`/`point_on_ellipse` 求解形态 |
| 七（部分） | G3-1/G3-2/G1-4 | ✅ | 466 | 自动约束 11 方法（22 测试）；编辑算子 14 函数（23 测试）；3 点图元 5 种（7 测试）；外部几何扩展（15 测试） |
| 七补完 | G1-6 | ✅ | — | 插值 B 样条图元 `bsplineInterp`（9 测试） |
| 八 | G3-3/G4-3 | ✅ | 528 | 退化几何检测（9 测试）；16 种 MapMode 附着（21 测试）；partially redundant 明细诊断（3 测试） |
| 六 | G3-4 | ✅ | 528 | B 样条声明级精修：升阶/插删结点/转 B 样条（8 测试） |
| 五 | G1-1/G2-1 | ✅（faijs 仓内） | — | 圆锥曲线（hyperbola/parabola）canonical + 双向投影 + planegcs 求解 + 轮廓 + 2D 解析曲线；`internalAlignment` 11 子类型；`conic-sketch.test.ts`（17）+ `internal-alignment.test.ts`（12） |

**阶段五之后同步落地**：阶段七遗留的 `filletSketch` / `chamferSketch` / `offsetSketch`(arc) / `arcSlot` 完整轮廓与 `Folding` MapMode 已由后续 commit 补齐；阶段十 FreeCAD App 层测试移植 86 例已合入。

**当前 faijs 草图测试总数**：阶段八记录 528 个全部通过；阶段五新增 17+12 用例后未重跑全量，准确总数以实际执行为准。

### 1.2 跨仓已完成工作

#### faijs-freecad 仓（读层适配）

| 文件 | 改动内容 |
|---|---|
| `src/codegen.test.ts` | 修复 `PartFeatureRebuild` mock 类型不匹配（`Contour` → `DraftContour`，显式标注 `Map<string, PartFeatureRebuild>`） |
| `src/rebuild/step-union.test.ts` | 修复 `StepUnionRebuild` 联合类型窄化（增加 `if (v.tier !== 'gap')` 类型守卫） |

**验证状态**：`tsc --noEmit` 零错误；eslint 零错误；测试全绿。

#### app_faicad 仓（几何单测骨架）

| 测试文件 | 内容 |
|---|---|
| `tests/conic-construction-geometry.test.mjs` | 圆锥曲线构造 API 真实 DLL 几何断言骨架 |
| `tests/bspline-edit-geometry.test.mjs` | B 样条编辑 API 真实 DLL 几何断言骨架 |
| `tests/new-api-surface-assert.test.mjs` | 四层生成物中新增 API 名存在的显式断言 |
| `tests/dual-backend-conic-parity.test.mjs` | wasm 与 native 双后端一致性测试骨架 |

**状态**：红色骨架（符合阶段 0 契约先行原则；待 occt-wasm 新 API 发版后转绿）。

---

## §2 后续待推进功能

按优先级和依赖关系排列。每项标注责任仓、前置条件、预估工作量。

### 2.1 阶段五：圆锥曲线与内部对齐（G1-1 / G2-1）——四仓原子变更

**当前状态**：faijs 仓内功能已完成（commit `1d50abd`，2026-12-10）；**四仓原子变更未闭环，这是当前最高优先级待办**。按 §3 纪律，一仓未同步即不算完成。

| 项 | 说明 |
|---|---|
| 缺口 | G1-1（圆锥曲线全缺）、G2-1（InternalAlignment 12 子类型） |
| 优先级 | 最高 |
| 责任仓 | occt-wasm → faijs → app_faicad → faijs-freecad（四仓原子变更） |
| 前置条件 | 阶段 0 ✅；faijs 仓内实现 ✅；occt-wasm 源码已提交 4 个新 API，待发版 |
| 预估工作量 | 大（跨四仓） |

**已完成**：

- faijs 仓内：`hyperbola` / `parabola` canonical kind、`project.ts` 双向投影、`planegcs-backend.ts` 求解（登记顶点/焦点/端点，`pullBack` 回读）、`contour.ts` + 2D 解析曲线开放链闭合、`shapes.ts`/`dim-spec.ts`/`builder.ts` 语义入口；`internalAlignment` 11 子类型降为 planegcs `internal_alignment_*`；测试 `conic-sketch.test.ts`（17）、`internal-alignment.test.ts`（12）。
- occt-wasm 源仓：`ab7fd5f` 已提交 `makeHyperbolaArc` / `makeParabolaArc` / `curveKnotSetMultiplicity` / `curveDegreeReduce`（`xtask/src/codegen/config.rs` + codegen 生成文件），`fba9030` 补头文件声明，`97d89f6` 重嵌 wasm.br。**但版本仍为 5.27.0，未发版**。

**occt-wasm 侧待做**：
1. 清理工作区未跟踪文件（`.pr-body-fixed.md` / `.pr-payload.json` / `.atomcode/`）并提交
2. 确认 `cargo xtask build` + `cd ts && npx vitest run` + typecheck 全绿
3. 发版（release-please 双组件，产出 ≥5.28.0），CHANGELOG 记录 4 个新 API

**faijs 侧待做**：
1. 升 `occt-wasm` 依赖到新发版版本（走 `set-version` 流程），当前锁 5.24.1
2. 接入 4 个新 API：圆锥曲线构面改走内核 `makeHyperbolaArc` / `makeParabolaArc`，补 `curveData().kind` 回读断言（当前仓内无内核调用，仅 2D 解析曲线）
3. `bspline-edit.ts` 的 `setBSplineKnotMultiplicity` / `reduceBSplineDegree` 从 KERNEL STUB 转真实实现（见 §2.2）

**app_faicad 侧待做**（U1 强制）：
1. 将 4 个几何测试骨架文件纳入跟踪并提交（当前为未跟踪状态）
2. 升 occt-wasm 锁版本至新发布版本
3. 重跑 codegen 全链（`parse-occt-wasm.mjs` → `gen-raw-shim.mjs` → `gen-cabi.mjs` → `gen-koffi-bindings.mjs` / `gen-transport.mjs`）
4. `api-surface-gate.mjs` / `full-api-coverage.test.mjs` / `full-geometry.test.mjs` 三绿
5. `build-full.mjs` 重编原生库；`pack-dist.mjs` 重打包
6. `sync-host-bundle.mjs` + `verify-host-bundle.mjs` 四处同步
7. 4 个骨架测试转绿（`conic-construction-geometry.test.mjs` / `bspline-edit-geometry.test.mjs` / `new-api-surface-assert.test.mjs` / `dual-backend-conic-parity.test.mjs`）

**faijs-freecad 侧待做**：
1. `sketch-parse.ts:269-273` 的 `default` 分支补 `ArcOfHyperbola` / `ArcOfParabola` / `Hyperbola` / `Parabola` 解析（FC-5）
2. 整支双曲线与抛物线按 FreeCAD 存盘时的参数范围转成弧段

**验收标准**：四仓 tsc / vitest / 门禁全绿；occt-wasm CHANGELOG 记录新增 API；faijs 构面边 `curveData().kind` 与 FreeCAD 一致；app 双后端 conic 一致性通过；fcstd-port 语料中 `InternalAlignment` 不再出现 `unsupported-type`。

### 2.2 阶段六补完：B 样条降阶与设定结点重数——四仓原子变更

| 项 | 说明 |
|---|---|
| 缺口 | G3-4 遗留的两个 stub |
| 优先级 | 高 |
| 责任仓 | occt-wasm → faijs → app_faicad |
| 前置条件 | 阶段六 faijs 侧已完成（升阶/插删结点/转 B 样条），仅缺两个新内核 API |
| 预估工作量 | 中 |

**occt-wasm 侧待做**：
1. 新增 `curveKnotSetMultiplicity(edge: ShapeHandle, knotIndex: number, multiplicity: number): ShapeHandle`
   - 底层 `Geom_BSplineCurve::SetKnot(Index, K, M)`（OCCT `Geom_BSplineCurve.hxx:359`）
2. 新增 `curveDegreeReduce(edge: ShapeHandle, targetDegree: number, tolerance: number): ShapeHandle`
   - 带容差的逼近，语义与 FreeCAD 一致（`SketchObjectOperations.cpp:2962`）
   - 逼近失败时返回 typed error，不返回不达容差的结果
3. 可以与阶段五的 API 合并成一次 occt-wasm 发版，减少 app_faicad 同步次数

**faijs 侧待做**：
1. `sketch/bspline-edit.ts` 中 `setBSplineKnotMultiplicity` 和 `reduceBSplineDegree` 从 stub 改为真实实现
2. 补测试：精确降阶（偏差=0）、不可精确降阶（容差内通过/容差外报错）

**app_faicad 侧待做**：同阶段五第 14–19 步。

### 2.3 faijs-freecad 读层适配（跨仓待办）

这些是 faijs 仓内已实现但 faijs-freecad 仓尚未同步的读层适配项：

| 编号 | 待做内容 | 对应 faijs 阶段 | 优先级 |
|---|---|---|---|
| FC-1 | 读层读取 `Pole` 的 `Weight` 属性（缺省为 1），透传 `weights` | 阶段三（G1-3） | 高 |
| FC-2 | 读层读取 `Orientation` 属性并写入 `constraintOrientation` | 阶段四（G2-6） | 高 |
| FC-3 | 转换器直连后端路径跳过 `isDriving=false` 的参考约束 | 阶段四（G2-3） | 高 |
| FC-4 | `ArcOfEllipse` 焦点改为按焦距 `c = √(major² − minor²)` 计算（与整椭圆分支一致） | 阶段一（G1-2） | 高 |
| FC-5 | 圆锥曲线（Hyperbola/Parabola/ArcOfHyperbola/ArcOfParabola）解析 | 阶段五（G1-1） | 中（依赖阶段五） |
| FC-6 | 虚拟空间 `IsInVirtualSpace` 属性读取 | 阶段四（G4-1） | 中 |
| FC-7 | 几何 `id` / 约束 `id` 读写保持 | 阶段四（G4-6） | 中 |
| FC-8 | FreeCAD 表达式驱动尺寸转成按约束 `name` 引用尺寸的 JS 表达式 | 阶段四（G4-2） | 低 |

**操作步骤**（每个适配项）：
1. faijs `npm run set-version -- <新版本号>` → `npm run pack`
2. faijs-freecad 升 `@faicad/faijs`（先移走 `node_modules/@faicad/faijs` 并删除 lock 再重装）
3. 改 `src/sketch-parse.ts` / `src/convert.ts`
4. `npx tsc --noEmit` → `npx vitest run`
5. 用真实 FCStd fixture 验证

### 2.4 app_faicad 几何单测骨架转绿

| 测试文件 | 转绿条件 |
|---|---|
| `conic-construction-geometry.test.mjs` | occt-wasm 发版 `makeHyperbolaArc` / `makeParabolaArc` 后 |
| `bspline-edit-geometry.test.mjs` | occt-wasm 发版 `curveKnotSetMultiplicity` / `curveDegreeReduce` 后 |
| `new-api-surface-assert.test.mjs` | occt-wasm 发版后重跑 codegen，断言四层生成物中存在新 API 名 |
| `dual-backend-conic-parity.test.mjs` | 同一 conic 脚本分别在 wasm 与 native 内核执行，断言 BREP 几何结果一致 |

### 2.5 阶段七遗留：编辑算子内核接线

| 函数 | 当前状态 | 待做 |
|---|---|---|
| `filletSketch` | ✅ 已由 commit `1e24b70` 实现 | — |
| `chamferSketch` | ✅ 已由 commit `1e24b70` 实现 | — |
| `arcSlot` | ✅ 已由 commit `1e24b70` 补全轮廓 | — |
| `offsetSketch`（arc） | ✅ 已由 commit `1e24b70` 实现 | — |
| `offsetSketch`（弧/椭圆/B 样条非 arc 部分） | KERNEL stub | 需 OCCT 偏移算法（先检索 `occt_kernel.h` 全量方法面，有就复用） |

### 2.6 阶段八遗留

| 项 | 当前状态 | 待做 |
|---|---|---|
| `Folding` MapMode | ✅ 已由 commit `1e24b70` 实现 | — |
| 宿主契约文档 | 待编写 | 待 §6 裁定项全部落地后编写 |

### 2.7 阶段九：文档与契约同步（四仓）

| 仓 | 待做 |
|---|---|
| faijs | `docs/sketch-contract.zh.md` / `.md` / `.i18n.yaml` 更新；`docs/ops-api-inventory.md` 更新；`npm run doc-sync` 全绿 |
| occt-wasm | 新增 API 的 TS JSDoc 与 `CLAUDE.md` 同步 |
| app_faicad | `API-COVERAGE.md` 新基线数字；`docs/plans/native-port/` 同步记录 |
| faijs-freecad | 解析器支持的字段与几何 kind 清单；与 core 最低版本要求 |

### 2.8 阶段十：FreeCAD 草图测试全集移植

| 项 | 说明 |
|---|---|
| 优先级 | 高（独立测试轨，可与阶段五~九并行） |
| 目标 | 94 个 App 层用例 100% 进入移植清单 |
| 责任仓 | faijs + faijs-freecad + fcstd-port + 宿主 |
| 当前状态 | 移植清单已建立（`docs/analysis/freecad-sketch-test-port-matrix.md`）；已合入 86 例（commit `0f39b1a`），剩余约 8 例待补 |

**已完成**：`solver-port.test.ts`、`internal-faces-port.test.ts`、`fillet-contract.test.ts`、`degenerate-detect.test.ts`、`remaining-app-port.test.ts`（共 86 例）。

**待做步骤**：
1. 补齐移植清单至 94 行，未覆盖用例标注 `BLOCKED` / `INCOMPATIBLE`
2. 按模块分批转写剩余用例：
   - `solver-port.test.ts`（24 用例，`TestSketcherSolver.py`）
   - `internal-faces-port.test.ts`（45 用例，`TestSketchInternalFaces.py`）
   - `fillet-contract.test.ts`（11 用例，`TestSketchFillet.py`）
   - `degenerate-detect.test.ts`（5 用例，`TestSketchValidateCoincidents.py`）
   - 椭圆/表达式/碳拷贝/放置（13 用例）
3. 每个用例标注 `PORTED` / `BLOCKED:<缺口编号>` / `INCOMPATIBLE:<原因>`
4. 51 个 GUI 用例转写成宿主侧界面测试规格

---

## §3 跨仓开发顺序（U1 硬规则）

任何涉及 occt-wasm API 变更的功能必须按以下顺序执行，不得跳步：

```
1. occt-wasm 源仓改 config.rs → codegen → 提交生成文件 → build → test → typecheck
2. occt-wasm reembed wasm.br（用 CI 产物）→ 发版（release-please）
3. faijs 升 occt-wasm 依赖 → 接入新 API → tsc → vitest → ci.ps1
4. faijs set-version → pack（产出 tgz）
5. app_faicad update-faijs（拉入 tgz）→ 升 occt-wasm lock → 重跑 codegen → 重编 DLL → 重打包 dist → 四处同步 host bundle → 跑门禁
6. faijs-freecad 升 @faicad/faijs → 改读层 → test
```

**关键纪律**：
- 任何一仓未同步，该功能阶段**不算完成**
- 新增 API 必须走完 occt-wasm 发版 → faijs 接入 → app_faicad 同步的全过程
- 不得拆成"先 wasm 后补原生"的过渡状态
- 阶段五与阶段六的内核改动（共 4 个新 API）可以合并成一次发版

---

## §4 新增内核 API 清单（共 4 个）

| API | 参数 | 返回 | 责任阶段 |
|---|---|---|---|
| `makeHyperbolaArc` | `center: Vec3, normal: Vec3, majorRadius: number, minorRadius: number, startParam: number, endParam: number, xDir?: Vec3` | `ShapeHandle` | 阶段五 |
| `makeParabolaArc` | `vertex: Vec3, normal: Vec3, focal: number, startParam: number, endParam: number, xDir?: Vec3` | `ShapeHandle` | 阶段五 |
| `curveKnotSetMultiplicity` | `edge: ShapeHandle, knotIndex: number, multiplicity: number` | `ShapeHandle` | 阶段六 |
| `curveDegreeReduce` | `edge: ShapeHandle, targetDegree: number, tolerance: number` | `ShapeHandle` | 阶段六 |

**已确认不需要新增的 API**（复用既有）：
- 升阶：`curveDegreeElevate`（`occt_kernel.h:866`，faijs 5.6.0 即有）
- 插结点：`curveKnotInsert`（`occt_kernel.h:867`）
- 删结点：`curveKnotRemove`（`occt_kernel.h:868`）
- 分割：`curveSplit`（`occt_kernel.h:869`）
- 插值：`interpolatePoints`（`occt_kernel.h:764`）

---

## §5 当前状态快照

### 5.1 faijs 仓

- **HEAD**：`2715211`（2026-12-10）；阶段五落地于 `1d50abd`
- **版本**：`config.faijsVersion` / core 均为 `0.48.4`
- **occt-wasm 依赖**：`5.24.1` / `^5.24.1`（未随新 API 升级）
- **草图测试**：阶段八记录 528/528；阶段五新增 29 用例后未重跑全量
- **阶段完成度**：0/一/二/三/四/五（仓内）/六（仓内）/七/七补完/八 均已完成；四仓同步未完成
- **工作区**：干净

### 5.2 faijs-freecad 仓

- **跨仓测试修复**：工作区有未提交改动（`sketch-parse.ts`、`convert.ts` 等）
- **读层适配**：8 项待做（见 §2.3），均未闭环
- **依赖**：`@faicad/faijs ^0.48.4`（package.json 声明），本地 tgz 指向 `faicad-faijs-0.48.4.tgz`

### 5.3 app_faicad 仓

- **几何单测骨架**：4 个文件为未跟踪状态，未提交
- **occt-wasm lock**：`5.24.1`
- **faijs 依赖**：`0.48.3`（待随 faijs 新版升级）
- **工作区**：`test-all.mjs` 已修改

### 5.4 occt-wasm 仓

- **HEAD**：`97d89f6`（2026-12-10 重嵌 wasm.br）
- **源码版本**：`5.27.0`；4 个新 API 已提交（`ab7fd5f`）、头文件声明已补（`fba9030`），**尚未发版**
- **工作区**：有未跟踪文件（`.pr-body-fixed.md` / `.pr-payload.json` / `.atomcode/`）

---

## §6 推荐执行顺序

```
第一优先：阶段五/六四仓闭环（faijs 仓内功能已完成，卡在跨仓同步）
  1. occt-wasm 清理工作区 → 验证 → 发版（4 个新 API 合并一次，≥5.28.0）
  2. faijs 升 occt-wasm 依赖 → 圆锥曲线构面接内核 API + curveData().kind 回读 → 两个 B 样条 stub 转真
  3. app_faicad 提交骨架 → 升 lock → codegen 全链 → 三门禁 → 重编/重打包/四处同步 → 骨架转绿
  4. faijs-freecad 读层解析圆锥曲线（FC-5）
  验收：四仓全绿；阶段五 §4.6 精确边断言通过

第二优先：faijs-freecad 读层适配（FC-1 ~ FC-4、FC-6 ~ FC-8）
  ├─ 升 @faicad/faijs 到含新 API 的版本
  ├─ Pole.Weight 读取（FC-1）
  ├─ Orientation 读取（FC-2）
  ├─ 参考约束跳过（FC-3）
  ├─ ArcOfEllipse 焦点修正（FC-4）
  └─ 虚拟空间 / 几何 ID / 表达式（FC-6 ~ FC-8）

并行推进：
  ├─ 阶段九（四仓文档与契约同步，doc-sync 全绿）
  ├─ 阶段十收尾（移植清单补至 94 例；51 个 GUI 用例转宿主规格）
  └─ 遗留 stub（offsetSketch 非 arc 部分；宿主契约文档）
```

---

## §7 关键纪律提醒

1. **U1**：occt-wasm 的每一次 API 扩展都是三仓原子变更，只改 occt-wasm 会使原生端与浏览器端能力不一致
2. **U5**：所有新能力只落 BREP 链，不写 mesh 对应实现
3. **U6**：FreeCAD 有的能力 faijs 就要有；不一致时改 faijs
4. **U7**：不承担旧版兼容负担
5. **提新内核 API 前**：先在 `node_modules/occt-wasm/dist/index.d.ts` 与 `facade/include/occt_kernel.h` 全量检索
6. **测试纪律**：先跑自己写的测试 → 跑可能受影响的测试 → 全绿后才跑 CI；严禁通过跑 CI 找 bug
7. **版本号**：只走 `npm run set-version`，禁止手改
8. **跨仓顺序固定**：faijs 先完成并通过 CI → 升版本 → pack → app 侧 update-faijs → 再做项目
9. **app_faicad 门禁**：`api-surface-gate.mjs` 只查 missing 不查 extra，必须额外断言新 API 名在四层生成物中存在
10. **测试 stderr 零容忍**：任何测试输出 `stderr |` 行即判失败
