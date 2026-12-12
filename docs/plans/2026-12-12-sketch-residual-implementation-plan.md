# 草图能力缺口——剩余实施计划

- **日期**：2026-12-12
- **类型**：实施计划（承接 `2026-12-09-sketch-capability-gap-analysis-and-plan.md`）
- **涉及仓库**：faijs（本仓）、occt-wasm（`../occt-wasm`）、app_faicad（`../app_faicad`）、faijs-freecad（`../faijs-freecad`）

> 「请写一份新的开发计划，先完成所有不依赖occt-wasm发版的部分。然后全部完成它。」——用户原话

---

## §1 当前进度快照（2026-12-12 实测）

### 1.1 已完成的工作

| 阶段 | 内容 | 仓库 | 证据 |
|---|---|---|---|
| 阶段一 | 椭圆弧正向投影/读回（`project.ts` 写/读 `startAngle/endAngle`，含 `rx < ry` 参数平移） | faijs | `project.ts:244-262,328-346` |
| 阶段一 | 椭圆弧求解（`planegcs-backend.ts` push `arc_of_ellipse`，登记弧端点为可解点） | faijs | `planegcs-backend.ts:382-418` |
| 阶段一 | 椭圆弧轮廓（`contour.ts` 带弧段走开放链） | faijs | `contour.ts:167-168` |
| 阶段一 | 读层焦点按焦距计算 | faijs-freecad | `sketch-parse.ts:263-264` 已修正（用 `c = √(major²−minor²)`） |
| 阶段二 | `arcAngle` 降为 `difference` 约束参与求解 | faijs | `project.ts:441-443`, `planegcs-backend.ts:783-787` |
| 阶段三 | canonical `bspline` 增 `weights?` | faijs | `canonical.ts:58-66` |
| 阶段三 | `evalBSpline` 支持有理 de Boor | faijs | `bspline.ts` |
| 阶段三 | 投影透传 `weights` | faijs | `project.ts:200-225,276-277` |
| 阶段三 | 读层读取 `Pole.Weight` | faijs-freecad | `sketch-parse.ts:214-230` |
| 阶段三 | 精确构面（`contour.ts` 输出 `spline`/`ellipse` 段，不再折线化） | faijs | `contour.ts:10-18,144-152` |
| 阶段三 | `ProfileSplineSeg` 支持 `weights`/`periodic` | faijs | `api/profile.ts:77-98` |
| 阶段三 | `dim-spec.ts` 声明 `weights` 字段 | faijs | `dim-spec.ts:149,185` |
| 阶段四 | `driving`/`name`/`id`/`virtual`/`constraintOrientation` 字段 | faijs | `canonical.ts:49,84-88` |
| 阶段四 | 参考约束在后端入口跳过 | faijs | `planegcs-backend.ts:162-173` |
| 阶段四 | 参考约束直连路径跳过 | faijs-freecad | `convert.ts:244-252` |
| 阶段四 | `solveModeOf` 只统计驱动约束 | faijs | `canonical.ts:199-207` |
| 阶段四 | `referenceValues` 结构化回传 | faijs | `canonical.ts:225-270` |
| 阶段四 | `Block` 冻结几何参数 | faijs | `planegcs-backend.ts:175-183,279-282` |
| 阶段四 | `SnellsLaw` 约束 | faijs | `canonical.ts:115`, `project.ts:460-461` |
| 阶段四 | `Group`/`Text` 约束 | faijs | `canonical.ts:162`, `planegcs-backend.ts:189-195` |
| 阶段四 | `Weight` 约束 | faijs | `canonical.ts`, `planegcs-backend.ts:195` |
| 阶段四 | `ConstraintOrientations` 读出 | faijs-freecad | `sketch-parse.ts:432-453` |
| 阶段四 | `InternalAlignment` 约束 kind + 11 子类型 | faijs | `canonical.ts:118` |
| 阶段四 | `InternalAlignment` 读出 | faijs-freecad | `sketch-parse.ts:453` |
| 阶段五 | canonical `hyperbola`/`parabola` kind | faijs | `canonical.ts`, `shapes.ts:127-128` |
| 阶段五 | `project.ts` 双向投影 | faijs | `project.ts:268-295,352-357` |
| 阶段五 | `planegcs-backend.ts` push `arc_of_hyperbola`/`arc_of_parabola` | faijs | `planegcs-backend.ts:434-510` |
| 阶段五 | `contour.ts` 圆锥曲线弧段 | faijs | `contour.ts:195-231` |
| 阶段五 | `ProfileHyperbolaSeg`/`ProfileParabolaSeg` | faijs | `api/profile.ts:117-143` |
| 阶段五 | `geometry2d` 圆锥曲线 2D 曲线 | faijs | `geometry2d/curve2d.ts:52-62,137-147` |
| 阶段五 | `dim-spec.ts` 圆锥曲线字段 | faijs | `dim-spec.ts:141-142` |
| 阶段五 | `shapes.ts` 圆锥曲线图元 | faijs | `shapes.ts:127-128,253-254,1045-1065` |
| 阶段五 | 读层 `ArcOfHyperbola`/`ArcOfParabola`/`Hyperbola`/`Parabola` 解析 | faijs-freecad | `sketch-parse.ts:294-360` |
| 阶段五 | `InternalAlignment` 后端降为 planegcs | faijs | `planegcs-backend.ts:200` |
| 阶段六 | `bspline-edit.ts` 纯函数框架 | faijs | `sketch/bspline-edit.ts` |
| 阶段六 | `elevateBSplineDegree`/`insertBSplineKnot`/`removeBSplineKnot`/`convertToBSpline` | faijs | 用既有 API 实现 |
| occt-wasm | 4 个新 API 定义 + C++ 实现 + TS 绑定 + codegen + wasm.br | occt-wasm fork | PR #615 CI 全绿 |

### 1.2 未完成的工作

| # | 内容 | 仓库 | 阻塞原因 |
|---|---|---|---|
| A1 | `lift-on-plane.ts`：圆锥曲线精确 3D 构面（调用 `makeHyperbolaArc`/`makeParabolaArc`） | faijs | 需 occt-wasm 发版 |
| A2 | brep 适配器调用 `makeHyperbolaArc`/`makeParabolaArc` | faijs | 需 occt-wasm 发版 |
| A3 | `bspline-edit.ts`：`setBSplineKnotMultiplicity` stub → 真实调用 `curveKnotSetMultiplicity` | faijs | 需 occt-wasm 发版 |
| A4 | `bspline-edit.ts`：`reduceBSplineDegree` stub → 真实调用 `curveDegreeReduce` | faijs | 需 occt-wasm 发版 |
| A5 | 升级 faijs `occt-wasm` 依赖到含新 API 的版本 | faijs | 需 occt-wasm 发版 |
| B1 | app_faicad 升锁版本 + codegen + 门禁 + 编译打包 + 四端同步 | app_faicad | 需 occt-wasm 发版 |
| C1 | 阶段一~四测试用例补齐 | faijs | 无阻塞，可立即推进 |
| C2 | 阶段五测试用例（圆锥曲线求解/成环/构面） | faijs | A1/A2 完成后 |
| C3 | 阶段六测试用例（bspline-edit 精确性/降阶） | faijs | A3/A4 完成后 |
| D1 | 阶段七：编辑算子（`sketch/edit.ts`） | faijs | 无阻塞（部分依赖阶段三） |
| D2 | 阶段七：自动约束（`sketch/auto-constrain.ts`） | faijs | 无阻塞 |
| D3 | 阶段七：3 点图元、槽族、外部几何、型值点 B 样条 | faijs | 无阻塞 |
| D4 | 阶段八：退化检测（`sketch/validate.ts`） | faijs | 无阻塞 |
| D5 | 阶段八：附着 MapMode（`attachTo`） | faijs | 无阻塞 |
| D6 | 阶段八：约束形态不再静默丢失（`droppedConstraints` 为空验证） | faijs | 无阻塞 |
| E1 | 阶段九：文档与契约同步（四仓） | 全部 | 各阶段完成后 |
| E2 | 阶段十：FreeCAD 测试全集移植（94 个 App 层用例） | faijs + faijs-freecad | 各阶段完成后 |

### 1.3 测试现状

- faijs 草图测试：44 个文件，557 passed / 56 skipped，零失败
- app_faicad：4 个骨架测试文件已建（红色，等 codegen 转绿）
- occt-wasm：PR #615 CI 全绿（Build WASI + Crate tests + Lint + Browser Smoke）

---

## §2 本计划的结构

本计划分**两大阶段**：

- **Part A**：不依赖 occt-wasm 发版的全部工作——faijs 测试补齐、阶段七/八功能实现、faijs-freecad 读层补齐。
- **Part B**：依赖 occt-wasm 发版的全部工作——圆锥曲线精确构面、B 样条编辑 stub 填实、app_faicad 同步、四仓收尾。

---

## §3 Part A：不依赖 occt-wasm 发版的工作

### A-1 阶段一~四测试补齐

**目标**：为已实现但未测试的功能点补齐测试用例。

**改动文件**：
- `packages/core/test/sketch/ellipse-arc-roundtrip.test.ts`（新建）
- `packages/core/test/sketch/arc-angle-constraint.test.ts`（新建）
- `packages/core/test/sketch/bspline-rational.test.ts`（新建）
- `packages/core/test/sketch/constraint-semantics.test.ts`（新建）

**用例清单**：

| 文件 | 用例 | 钉住什么 |
|---|---|---|
| `ellipse-arc-roundtrip.test.ts` | `rx > ry` 往返；`rx < ry` 往返（参数平移）；带 `angle` 往返；弧端点求解后移动；椭圆弧+直线围成面积 | 阶段一第 1-4 步 |
| `arc-angle-constraint.test.ts` | 半径改变后弧角保持；弧角+端点重合不冲突 | 阶段二 |
| `bspline-rational.test.ts` | 有理二次 B 样条表示四分之一圆弧（逐点误差 < 1e-9）；无 weights 零回归；精确构面后边类型为 B 样条边 | 阶段三 |
| `constraint-semantics.test.ts` | reference-driven 往返；只有参考约束 ⇒ `as-authored`；`Block` 冻结几何；四种 `constraintOrientation` 求解；`SnellsLaw`/`Weight` 各一组；`referenceValues` 等于实测值 | 阶段四 |

**验收**：新测试全绿；`npx tsc --noEmit` 零错误；既有 557 个测试不回退。

---

### A-2 阶段七：编辑算子（G3-1）

**目标**：实现 FreeCAD 草图编辑算子，全部建模为对草图声明的纯函数变换。

**改动文件**：
- `packages/core/src/sketch/edit.ts`（已存在，补全 stub）
- `packages/core/src/sketch/index.ts`（导出）
- `packages/core/test/sketch/edit.test.ts`（新建）

**函数清单**（已在 `edit.ts` 中定义，需补全实现）：

| 函数 | 当前状态 | 实现方式 |
|---|---|---|
| `filletSketch` | KERNEL stub | 经内核求交 + 圆弧构造（既有 `makeCircleArc`） |
| `chamferSketch` | KERNEL stub | 经内核求交 + 直线构造 |
| `trimSketch` | 纯函数 | 参数域裁剪 |
| `extendSketch` | 纯函数 | 参数域延长 |
| `splitSketch` | 纯函数 | 在参数处分割 |
| `joinSketch` | 纯函数 | 首尾拼接 |
| `intersectSketch` | KERNEL stub | 经内核求交 |
| `offsetSketch` | KERNEL stub | 经内核 `offsetWire2D` |
| `symmetrySketch` | 纯函数 | 点/线对称变换 |
| `carbonCopy` | 纯函数 | 按放置变换复制 |
| `transformSketch` | 纯函数 | clone/copy/move/rotate/scale/mirror |
| `rectangularArraySketch` | 纯函数 | 矩形阵列 + 等距约束 |
| `mergeSketch` | 纯函数 | 合并两张草图 |

**实现规则**：
- 每个函数同步处理约束：被删除几何上的约束删除，被拆分/替换几何上的约束迁移。
- 涉及求解的步骤（倒角保持相切、阵列保持等距）在函数内调用阶段四的约束 kind。
- 确定性：同样输入永远得到同样输出。

**测试**：每个函数的前后几何与约束对照断言；移植 FreeCAD `TestSketchFillet.py` 11 用例。

---

### A-3 阶段七：自动约束（G3-2）

**改动文件**：
- `packages/core/src/sketch/auto-constrain.ts`（已存在，补全 stub）
- `packages/core/test/sketch/auto-constrain.test.ts`（新建）

**函数清单**：

| 函数 | FreeCAD 对应 | 当前状态 |
|---|---|---|
| `autoConstrain(input)` | `autoconstraint` | stub（返回输入不变） |
| `detectMissingCoincidents` | `detectMissing` 系列 | 待实现 |
| `detectMissingHorizontal` | 同上 | 待实现 |
| `detectMissingVertical` | 同上 | 待实现 |
| `detectMissingEqual` | 同上 | 待实现 |
| `detectMissingParallel` | 同上 | 待实现 |
| `detectMissingPerpendicular` | 同上 | 待实现 |
| `detectMissingTangent` | 同上 | 待实现 |
| `detectMissingPointOnObject` | 同上 | 待实现 |
| `detectMissingSymmetry` | 同上 | 待实现 |
| `detectMissingAll` | `autoconstraint` 全量 | 待实现 |

**实现方式**：几何近似判定（容差 1e-6），返回建议约束列表，不自动求解。

**测试**：重合/水平/相等各一；斜线不误判；结果喂回 `solveSketch` 不 `conflicting`。

---

### A-4 阶段七：新图元与外部几何（G1-4/G1-5/G1-6/G3-5）

**改动文件**：
- `packages/core/src/sketch/shapes.ts`（增图元声明）
- `packages/core/src/sketch/dim-spec.ts`（增字段声明）
- `packages/core/src/sketch/builder.ts`（增构建方法）
- `packages/core/src/sketch/canonical.ts`（增 canonical kind）
- `packages/core/src/sketch/project.ts`（增投影）
- `packages/core/src/sketch/contour.ts`（增轮廓段）

**新图元清单**：

| 图元 | FreeCAD 对应 | 语义 |
|---|---|---|
| `arcSlot`/`oblong` | `CreateSlot` | 两端圆弧+直线连接的槽形 |
| 三点圆弧 `arc3p` | `CreateArc` 三点 | 过三点的圆弧 |
| 三点圆 `circle3p` | `CreateCircle` 三点 | 过三点的圆 |
| 三点椭圆 `ellipse3p` | — | 过三点的椭圆（faijs 扩展） |
| `bsplineInterp`（型值点式） | `CreateBSpline` 型值点 | 过给定点的 B 样条（已有 kind，补求解/构面） |

**外部几何**（G3-5，D8 已裁定）：faijs 把外部几何作为草图输入的一等成员。实现 `expandShapes` 计算圆心/半径/起止角/长短轴，发射现有 canonical 与阶段四约束 kind。

---

### A-5 阶段八：退化检测与附着

**改动文件**：
- `packages/core/src/sketch/validate.ts`（新建）
- `packages/core/src/sketch/attach.ts`（新建）
- `packages/core/test/sketch/degenerate-detect.test.ts`（新建）
- `packages/core/test/sketch/internal-faces-port.test.ts`（新建）

**退化检测**（G3-3）：
- `detectDegenerateGeoms(input)`：零长度线、重复点、自交。
- `removeDegenerateGeoms(input)`：移除退化几何。
- 在 `extractContours` 之前和 op 入口两处调用。
- 移植 FreeCAD `TestSketchValidateCoincidents.py` 5 用例 + `TestSketchInternalFaces.py` 45 用例。

**附着 MapMode**（G4-3）：
- `attachTo(support, mode, options?) => Frame`，16 个取值各一个实现。
- 输入不足以唯一确定标架时明确报错。

**约束形态不再静默丢失**（G2-7）：
- 以 fcstd-port 语料为输入，断言 `droppedConstraints` 为空。

---

### A-6 faijs-freecad 读层补齐

**改动文件**：
- `../faijs-freecad/src/sketch-parse.ts`
- `../faijs-freecad/src/convert.ts`
- `../faijs-freecad/src/sketch-solver.test.ts`

**任务清单**：

| # | 任务 | 当前状态 |
|---|---|---|
| 1 | `ArcOfHyperbola`/`ArcOfParabola`/`Hyperbola`/`Parabola` 解析 | ✅ 已完成 |
| 2 | `InternalAlignmentType` 读出 | ✅ 已完成 |
| 3 | 参考约束跳过（直连路径） | ✅ 已完成 |
| 4 | `ConstraintOrientations` 读出 | ✅ 已完成 |
| 5 | `Weight` 约束读出 | ✅ 已完成（`Pole.Weight` 属性） |
| 6 | `Block`/`Group`/`Text`/`SnellsLaw` 约束读出 | ✅ 已完成 |
| 7 | `isDriving` 字段读出 | ✅ 已完成 |
| 8 | 圆锥曲线解析测试 | 待补 |
| 9 | 约束属性读出测试 | 待补 |
| 10 | `convert.ts` 约束字段透传 | 待检查 |

**结论**：faijs-freecad 读层实现已基本完成，主要是**测试补齐**。

---

## §4 Part B：依赖 occt-wasm 发版的工作

### B-0 occt-wasm 发版

**前提**：PR #615 已 CI 全绿。

**如果上游接受**：等待 merge 后上游发版，faijs 升依赖到正式版本号。

**如果上游不接受（自托管方案）**：

OCCT（OpenCascade C++ 几何内核）与 occt-wasm（andymai 的 WASM 封装项目）是两个独立项目。我们 fork 了 occt-wasm，只改了 facade 层（4 个新 API 定义），没有改 OCCT 源码。fork 独立发版没有任何技术障碍：

1. 在 fork `main` 分支（`d69294e`，CI 全绿）打 tag：`git tag v5.28.0-faicad.1 && git push origin v5.28.0-faicad.1`
2. tag 触发 Release workflow（release-please 双组件：npm 包 + crate）
3. 发版成功后 faijs 升依赖：`npm install occt-wasm@5.28.0-faicad.1`（或 `npm install Faicad/occt-wasm#v5.28.0-faicad.1`）
4. 后续上游接受后，切回正式版本号即可——改动是纯增量，无兼容性问题

---

### B-1 faijs 升依赖 + 圆锥曲线精确构面

**改动文件**：
- `package.json` / `package-lock.json`（升 `occt-wasm` 依赖）
- `packages/core/src/sketch/contour.ts`（已输出 `hyperbola`/`parabola` 段）
- `packages/core/src/api/profile.ts`（已有 `ProfileHyperbolaSeg`/`ProfileParabolaSeg`）
- `packages/core/src/geometry2d/adapt.ts`（已有 `profileSegToCurve` hyperbola/parabola 分支）
- brep 引擎适配器（调用 `makeHyperbolaArc`/`makeParabolaArc`）

**当前 gap**：`adapt.ts:152-161` 已有 hyperbola/parabola 的 `profileSegToCurve` 分支，但 brep 适配器还未调用 `makeHyperbolaArc`/`makeParabolaArc`（因为 faijs 锁定的 occt-wasm 5.24.1 没有这两个 API）。

**步骤**：
1. 升 `occt-wasm` 依赖
2. 在 brep 适配器中为 `hyperbola`/`parabola` 曲线类型调用 `makeHyperbolaArc`/`makeParabolaArc`
3. 用 `curveData().kind` 回读验证面上边为 `hyperbola`/`parabola`

---

### B-2 B 样条编辑 stub 填实

**改动文件**：
- `packages/core/src/sketch/bspline-edit.ts`

**当前 stub**：
- `setBSplineKnotMultiplicity`：抛 `E_BSPLINE_EDIT_KERNEL_STUB`（`bspline-edit.ts:357-373`）
- `reduceBSplineDegree`：抛 `E_BSPLINE_EDIT_KERNEL_STUB`（`bspline-edit.ts:382-398`）

**填实方式**：
1. `setBSplineKnotMultiplicity`：canonical B 样条 → `makeBSplineEdge` 构边 → `curveKnotSetMultiplicity(edge, knotIndex, multiplicity)` → `curveData(edge).bspline` 回读 → 写回 canonical
2. `reduceBSplineDegree`：同上路径，调用 `curveDegreeReduce(edge, targetDegree, tolerance)`，偏差超过容差时报 typed error
3. 回读必须带 weights（与阶段三打通）

---

### B-3 B 样条编辑测试

**改动文件**：
- `packages/core/test/sketch/bspline-edit.test.ts`（新建）

**用例**：
- 升阶、插结点、升重数、设定重数：编辑前后在原节点处采样点不变（误差 < 1e-9）
- 回读的 degree / knots / multiplicities 符合预期
- 降阶：可精确降阶的曲线偏差为 0；不可精确降阶的在容差内通过、容差外报错
- 没有权重的用例结果与现实现一致
- 编辑后重新 `solveSketch` 不冲突
- **变异验证**：把回读时节点去重规则改错，第二条用例必须变红

---

### B-4 app_faicad 同步

**改动文件**（app_faicad 仓）：
- `package.json` / lock（升 `occt-wasm` 锁版本）
- `packages/occt-native/codegen/` 全链重跑
- `packages/occt-native/tests/`（4 个骨架测试转绿）
- `packages/occt-native/scripts/build-full.mjs`（重编原生库）
- `packages/occt-native/scripts/pack-dist.mjs`（重打包）
- `packages/occt-native/scripts/sync-host-bundle.mjs`（四端同步）

**步骤**：
1. 升 `occt-wasm` 锁版本至发版新版本
2. 重跑 codegen 全链：`parse-occt-wasm.mjs` → `gen-raw-shim.mjs` → `gen-cabi.mjs` → `gen-koffi-bindings.mjs` / `gen-transport.mjs`
3. `api-surface-gate.mjs` / `full-api-coverage.test.mjs` / `full-geometry.test.mjs` 三绿
4. `build-full.mjs` 重编原生库；`pack-dist.mjs` 重打包
5. `sync-host-bundle.mjs` + `verify-host-bundle.mjs` 四处同步
6. 双后端一致性测试（同一 conic 脚本在 wasm 与 native 执行，断言一致）
7. 4 个骨架测试转绿

---

### B-5 圆锥曲线求解/构面测试

**改动文件**：
- `packages/core/test/sketch/conic-sketch.test.ts`（新建）

**用例**：
- hyperbola/parabola 参数区间往返
- 求解后弧端点被约束移动
- 圆锥弧 + 直线围成封闭区域
- 构面后面上边类型为 `hyperbola`/`parabola`（`curveData().kind` 回读）
- `radius`/`diameter` 作用于圆锥曲线时报错

---

## §5 执行顺序与依赖关系

```
Part A（无阻塞，立即开始）
  ├── A-1 测试补齐（阶段一~四）───────────────────┐
  ├── A-2 编辑算子（阶段七 G3-1）─────────────────┤
  ├── A-3 自动约束（阶段七 G3-2）─────────────────┤
  ├── A-4 新图元与外部几何（阶段七 G1-4/5/6/G3-5）─┤
  ├── A-5 退化检测与附着（阶段八）─────────────────┤
  └── A-6 faijs-freecad 读层测试补齐 ──────────────┘
                                                   │
Part B（需 occt-wasm 发版）                        │
  ├── B-0 occt-wasm 发版（PR #615 或 fork 自发版） │
  ├── B-1 faijs 升依赖 + 圆锥曲线精确构面 ◄────────┤
  ├── B-2 B 样条编辑 stub 填实 ◄───────────────────┤
  ├── B-3 B 样条编辑测试 ◄─────────────────────────┤
  ├── B-4 app_faicad 同步 ◄────────────────────────┤
  └── B-5 圆锥曲线求解/构面测试 ◄──────────────────┘
                                                   │
收尾                                               │
  ├── E-1 文档与契约同步（四仓）◄──────────────────┘
  └── E-2 FreeCAD 测试全集移植（94 用例）
```

**Part A 与 Part B 可并行**：Part A 不依赖 occt-wasm 发版，可在等待 PR review 的同时立即推进。Part B 的 B-0 是唯一阻塞点，一旦发版完成，B-1~B-5 按序解锁。

---

## §6 验收标准

### Part A 验收

- `npx tsc --noEmit` 零错误
- `npx vitest run packages/core/test/sketch/` 全绿（含新增测试）
- `npm run lint` 零警告
- 既有 557 个测试不回退
- faijs-freecad 测试通过

### Part B 验收

- faijs `occt-wasm` 依赖升级后全量测试通过
- `bspline-edit.ts` 两个 stub 填实，新测试全绿
- 圆锥曲线精确构面后 `curveData().kind` 回读为 `hyperbola`/`parabola`
- app_faicad 4 个骨架测试转绿
- app_faicad `api-surface-gate.mjs` / `full-api-coverage.test.mjs` / `full-geometry.test.mjs` 三绿
- 双后端一致性测试通过

### 收尾验收

- `npm run doc-sync` 全绿
- 四仓文档同步
- fcstd-port 语料中 `droppedConstraints` 为空
- FreeCAD App 层 94 个用例移植完成
