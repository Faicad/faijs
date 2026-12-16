# 草图圆锥曲线 & B 样条编辑——四仓闭环状态分析与后续计划

- **日期**：2026-12-16
- **类型**：状态分析 + 实施计划
- **关联方案**：`docs/plans/2026-12-09-sketch-capability-gap-analysis-and-plan.md`（§15 下一步任务）
- **关联交接**：`docs/plans/2026-12-09-sketch-handover.md`（§2 后续待推进功能）
- **涉及仓库**（四仓）：
  - `faijs`（本仓）
  - `occt-wasm`（`../occt-wasm`）
  - `app_faicad`（`../app_faicad`）
  - `faijs-freecad`（`../faijs-freecad`）

---

## §1 当前状态快照（2026-12-16）

### 1.1 occt-wasm 仓

| 项 | 状态 |
|---|---|
| npm 发布版本 | ✅ `5.28.0` 已发布 |
| 4 个新 API 源码 | ✅ 已合入（PR #628，5 个提交） |
| `makeHyperbolaArc(center, normal, majorR, minorR, startParam, endParam, xDir?)` | ✅ |
| `makeParabolaArc(vertex, normal, focal, startParam, endParam, xDir?)` | ✅ |
| `curveKnotSetMultiplicity(edge, knotIndex, multiplicity)` | ✅ |
| `curveDegreeReduce(edge, targetDegree, tolerance)` | ✅ |
| 上游修正（PR #628 commit 3-4） | ✅ 输入校验、`curveKnotSetMultiplicity` 语义修正（端点重数不可变、重数上限为 degree）、范围与方向保持 |

### 1.2 faijs 仓

| 项 | 状态 | 详情 |
|---|---|---|
| occt-wasm 依赖版本 | ✅ `5.28.0` | `package.json` overrides + `package-lock.json` |
| BrepEngineApi 4 个方法声明 | ✅ | `brep/engine/primitives.ts` |
| OCCT 适配层 4 个方法实现 | ✅ | `occt-kernel/occt-primitives.ts` 直连 `k.makeHyperbolaArc` 等 |
| brepkit / smlib / brep-mock 适配 | ✅ | stub / pass-through 已补齐 |
| `lift-on-plane.ts` 圆锥曲线构面 | ✅ | 全曲线 + trimmed 弧段，`makeHyperbolaArc` / `makeParabolaArc` |
| `bspline-edit.ts` stub → 真实实现 | ✅ | `setBSplineKnotMultiplicity` / `reduceBSplineDegree` 无 `KERNEL_STUB` 残留 |
| `auto-constrain.ts` `exposeInternalGeometry` | ✅ | 圆/椭圆/双曲线/抛物线/B 样条内部几何暴露 |
| 草图测试 | ✅ 594 passed / 56 skipped / 0 failed | 47 个测试文件 |
| **端到端 3D 构面验证** | ✅ 已完成 | `conic-3d-face.test.ts`（22 tests）覆盖 curveType 回读、makeWire→makeFace 建面、解析公式采样、参数区间、错误语义、3D 放置、NURBS 不可回读 |
| **B 样条编辑真实几何效果验证** | ✅ 已完成 | `bspline-edit.test.ts`（15 tests）新增 test 9–15：重数增减真实调用、端点重数不可变、降阶真实调用与精度验证、容差行为 GOTCHA 留档 |
| HEAD | `4a7f9959` | `feat(sketch): upgrade occt-wasm to 5.28.0` |

### 1.3 app_faicad 仓

| 项 | 状态 | 详情 |
|---|---|---|
| 4 个骨架测试文件 | ✅ 已提交 | commit `e5877d3b`，`packages/occt-native/tests/` 下 4 文件 |
| occt-wasm lock 版本 | ❌ 仍为 `5.24.1` | 未升级到 `5.28.0` |
| codegen 重跑 | ❌ 未执行 | 未重跑 `parse-occt-wasm.mjs` → `gen-raw-shim.mjs` → `gen-cabi.mjs` → `gen-koffi-bindings.mjs` |
| 原生库重编 | ❌ 未执行 | `build-full.mjs` 未跑 |
| 骨架测试转绿 | ❌ 红色 SKIP | 4 个骨架测试因 API 不存在而 SKIP |
| faijs 依赖版本 | ❌ `0.48.3` | 未升级到含新 API 的版本 |

### 1.4 faijs-freecad 仓

| 项 | 状态 |
|---|---|
| FC-1（Pole.Weight 读取） | ✅ |
| FC-2（Orientation 读取） | ✅ |
| FC-3（参考约束跳过） | ✅ |
| FC-4（椭圆弧焦点修正） | ✅ |
| FC-5（圆锥曲线解析） | ✅ |
| FC-6（虚拟空间 IsInVirtualSpace） | ✅ |
| FC-7（几何 ID 读写） | ✅ |
| FC-8（表达式驱动尺寸） | ❌ |

---

## §2 原方案 §15 / 交接文档 §2 任务完成矩阵

### P0（最高优先级，四仓闭环）

| 任务 | 责任仓 | 状态 |
|---|---|---|
| 发版 occt-wasm 5.28.0 | occt-wasm | ✅ |
| faijs 升 occt-wasm 到 5.28.0 + 接入 4 个新 API | faijs | ✅ |
| app_faicad 同步（升 lock → codegen → 门禁 → 重编 → 骨架转绿） | app_faicad | ❌ |

### P1

| 任务 | 责任仓 | 状态 |
|---|---|---|
| faijs-freecad FC-1~FC-8 | faijs-freecad | 🔶 FC-1~7 ✅, FC-8 ❌ |
| 阶段六补完：B 样条 stub 转真实实现 | faijs | ✅ |

### P2

| 任务 | 责任仓 | 状态 |
|---|---|---|
| 阶段九文档同步 | 四仓 | ❌ |
| 阶段十移植收尾（94 例 → 86 例已完成） | faijs + 宿主 | 🔶 |

### P3

| 任务 | 责任仓 | 状态 |
|---|---|---|
| offsetSketch 非 arc 部分 | faijs | ❌ stub |

---

## §3 本轮实施计划

### 3.1 已完成（faijs 仓内）

#### A. ✅ 圆锥曲线端到端 3D 构面验证测试

**文件**：`packages/core/test/sketch/conic-3d-face.test.ts`（22 tests，全通过）

**已验证目标**：
1. ✅ `makeHyperbolaArc` 构造 edge → `curveType()` 回读为 `'hyperbola'`
2. ✅ `makeParabolaArc` 构造 edge → `curveType()` 回读为 `'parabola'`
3. ✅ 双曲线 edge → `makeWire` → `makeFace` 成功建面（非空 face handle）
4. ✅ 抛物线 edge → `makeWire` → `makeFace` 成功建面
5. ✅ `curvePointAtParam` 采样点与解析公式吻合：
   - 双曲线：P(u) = C + (a·cosh u)·X + (b·sinh u)·Y
   - 抛物线：P(u) = V + (u²/(4f))·D + u·(D⊥)
6. ✅ `curveParameters` 返回正确的参数区间（startParam / endParam 与输入一致）
7. ✅ 错误语义：非正半径 / 非正焦距 → 抛错；startParam ≥ endParam → 抛错
8. ✅ 3D 放置（非 XY 平面）+ xDir 可选参数方向正确性
9. ✅ GOTCHA 留档：解析圆锥曲线 edge 不是 NURBS，`getNurbsCurveData` 抛错（需先 `convertToBSpline`）

#### B. ✅ B 样条编辑算子真实几何效果验证测试

**文件**：`packages/core/test/sketch/bspline-edit.test.ts`（15 tests，全通过）

**新增测试用例（test 9–15）**：
1. ✅ `setBSplineKnotMultiplicity` 真实调用：插入内结点后重数增加 → 设为更高重数 → 回读确认重数变化
2. ✅ `setBSplineKnotMultiplicity` 设为当前重数 = no-op（形状保持）
3. ✅ `setBSplineKnotMultiplicity` 降低重数（形状近似保持）
4. ✅ `reduceBSplineDegree` 真实调用：degree 3 → ≤2（GOTCHA: OCCT 可能降更低）
5. ✅ `reduceBSplineDegree` 形状近似保持（大容差验证）
6. ✅ `reduceBSplineDegree` 极小容差仍产出有效结果（GOTCHA: OCCT 不抛错，总是给出近似）
7. ✅ `setBSplineKnotMultiplicity` 端点重数不可变（内核拒绝）

### 3.2 后续实施（跨仓）

#### C. app_faicad 同步

**前置条件**：faijs 测试全绿 + `set-version` + `pack` 产出 tgz

**步骤**：
1. app_faicad 升 occt-wasm lock 到 `5.28.0`
2. 重跑 codegen 全链（`parse-occt-wasm.mjs` → `gen-raw-shim.mjs` → `gen-cabi.mjs` → `gen-koffi-bindings.mjs` / `gen-transport.mjs`）
3. `api-surface-gate.mjs` / `full-api-coverage.test.mjs` / `full-geometry.test.mjs` 三绿
4. `build-full.mjs` 重编原生库；`pack-dist.mjs` 重打包
5. `sync-host-bundle.mjs` + `verify-host-bundle.mjs` 四处同步
6. 4 个骨架测试转绿

#### D. faijs-freecad FC-6~FC-8

**当前状态调研（2026-12-16）**：

- faijs-freecad 仓存在于 `../faijs-freecad`，版本 `0.35.2`，依赖 `@faicad/faijs ^0.48.4`（faijs core 当前 `0.50.0`，需升级）
- `sketch-parse.ts` 中**无任何** `IsInVirtualSpace` / `virtual` / `GeometryId` / `.id` / `expression` 相关代码——FC-6/7/8 完全未开始
- faijs core 侧已准备好数据结构基础：
  - `FcstdSketchGeom`（`fcstd-types.ts`）和 `GeomMeta`（`canonical.ts`）已有 `id?: number` 和 `virtual?: boolean` 字段
  - `FcstdSketchCon`（`fcstd-types.ts`）和 `ConstraintMeta`（`canonical.ts`）已有 `id?: number` 和 `virtual?: boolean` 字段
  - `faijs-freecad/expressions.ts` 已有表达式基础设施，FC-8 可在此基础上扩展

**FC-6：虚拟空间 `IsInVirtualSpace` 属性读取**

- **改动位置**：`faijs-freecad/src/sketch-parse.ts` 的 `parseGeometryList` 和 `parseConstraintList`
- **几何侧**：FreeCAD 在 `<Geometry>` 元素上序列化 `<GeoExtension>` 携带 `IsInVirtualSpace` 属性；读取后写入 `SketchGeom.virtual`（已有字段）
- **约束侧**：`<Constrain>` 元素上的 `IsInVirtualSpace` 属性读取后写入 `SketchCon.virtual`（已有字段）
- **验证**：用带虚拟空间几何的 FCStd fixture 测试

**FC-7：几何 `id` / 约束 `id` 读写保持**

- **改动位置**：`faijs-freecad/src/sketch-parse.ts` 的 `parseGeometryList` 和 `parseConstraintList`
- **几何侧**：FreeCAD 的 `<GeoExtension>` 携带 `GeometryId`（或 `<UID>` 元素），读取后写入 `SketchGeom.id`（已有字段）
- **约束侧**：`<Constrain>` 元素上的 `GeometryId` 属性读取后写入 `SketchCon.id`（已有字段）
- **验证**：同一 FCStd 文件读入→写出→读入，id 保持一致

**FC-8：FreeCAD 表达式驱动尺寸转成 JS 表达式**

- **改动位置**：`faijs-freecad/src/convert.ts` 或 `faijs-freecad/src/expressions.ts`
- **原理**：FreeCAD 用 `Spreadsheet` + `ExpressionEngine` 驱动尺寸值（如 `<<Sketch>>.Constraints.MyLength * 2`）；faijs 不另写表达式引擎，把 FreeCAD 表达式转成按约束 `name` 引用尺寸的 JS 表达式
- **前置**：`SketchCon.name` 必须可靠读取（已由 FC-2 实现）
- **复杂度**：最高——需要解析 FreeCAD 表达式语法并映射到 JS

**推进顺序**：FC-6 → FC-7 → FC-8（复杂度递增，前两个仅改 `sketch-parse.ts`）

**前置条件**：faijs-freecad 需先升 `@faicad/faijs` 到 `0.50.0`（当前 `0.48.4`）

**FC-6/FC-7 完成记录（2026-12-16）**：

- ✅ **faijs core `FcstdSketchGeom` 类型扩展**：`packages/core/src/sketch/fcstd-types.ts` 所有变体新增 `id?: number` + `virtual?: boolean` 字段（此前只有 `FcstdSketchCon` 和 `canonical.ts` 的 `GeomMeta` 有）
- ✅ **faijs core 构建并 pack**：`faicad-faijs-0.50.0.tgz` 产出
- ✅ **faijs-freecad 依赖升级**：`@faicad/faijs` 从 `0.48.4` → `0.50.0`（peer + dev tgz）
- ✅ **`createRuntime` API 签名适配**：`0.50.0` 的 `createRuntime(ports, libs?, options?)` 不再接受引擎字符串 `'brep'`（`emit-rehearsal.ts` + `sketch-contour.test.ts` 修正）
- ✅ **FC-6 实现**：
  - 几何侧：`geometryModeFlags` bit 2（VirtualSpace）→ `geom.virtual`
  - 约束侧：`<Constrain IsInVirtualSpace="1">` → `con.virtual`
- ✅ **FC-7 实现**：
  - 几何侧：`<GeoExtension id="N">` → `geom.id`
  - 约束侧：`<Constrain GeometryId="N">` → `con.id`
- ✅ **测试**：`sketch-parse.test.ts` 新增 10 个测试用例（FC-6: 6, FC-7: 4），全通过
- ✅ **全量测试**：faijs-freecad 524 passed / 22 skipped / 0 failed（38 files）

#### E. 阶段九文档同步

**当前状态调研（2026-12-16）**：

四仓各自需要同步的文档：

| 仓 | 待做 |
|---|---|
| faijs | `docs/sketch-contract.zh.md` / `.md` / `.i18n.yaml` 更新（圆锥曲线、B 样条编辑、内部对齐约束）；`docs/ops-api-inventory.md` 更新；`npm run doc-sync` 全绿 |
| occt-wasm | 新增 4 个 API 的 TS JSDoc 与 `CLAUDE.md` 同步 |
| app_faicad | `API-COVERAGE.md` 新基线数字；`docs/plans/native-port/` 同步记录 |
| faijs-freecad | 解析器支持的字段与几何 kind 清单；与 core 最低版本要求 |

faijs 仓内的 `doc-sync` 检查是 CI 门禁之一。

#### F. 阶段十移植收尾

**当前状态调研（2026-12-16）**：

- 已移植 **86 例**（FreeCAD App 层用例），目标 **94 例**
- 差距 **8 例**未移植
- 51 个 GUI 层用例需转宿主测试规格（落 `app_faicad` 侧）
- 移植清单文档：`docs/analysis/freecad-sketch-test-port-matrix.md`（需确认是否已创建）

#### G. offsetSketch 非 arc 部分

**当前状态调研（2026-12-16）**：

- **已实现**：`line` / `circle` / `arc` 三种几何的偏移（`edit.ts:634-656`）
  - line：法向平移
  - circle：半径 ± distance
  - arc：半径 ± distance，圆心和角度保持（几何正确）
- **未实现（KERNEL stub）**：`ellipse` / `bspline` / `hyperbola` / `parabola` 四种几何
  - 椭圆偏移：不是简单的 rx/ry ± distance（偏移后的椭圆与原椭圆不共焦，需要 OCCT `GeomAdaptor_Surface::Offset` 或数值近似）
  - B 样条偏移：需要 OCCT `Geom_OffsetCurve` 或 `BRepOffsetAPI_MakeOffset`
  - 双曲线/抛物线偏移：同椭圆，非均匀偏移

**arc 偏移的几何正确性复核**：

arc 的偏移（`r + distance`，圆心和角度不变）是**几何正确**的——圆弧的法向偏移就是同心弧的新半径。原始需求中"offsetSketch 非 arc 部分"指的是 ellipse / bspline / hyperbola / parabola 的偏移，这些都不是简单的半径平移，需要内核支持。

**内核 API 调研**：

- `BrepEngineApi`（`brep/engine/primitives.ts`）中**无**曲线偏移方法
- occt-wasm 有 `offsetWire2D`（已在 `api/offset2d.ts` 平台 op 中使用），但这是 2D 轮廓级别的偏移（产 wire），不是草图声明级别的偏移（产 `SketchGeom`）
- `offsetSketch` 是草图纯函数（`edit.ts`），不走 BREP 链——要支持非 arc 几何需要：
  1. 在 L1 `BrepEngineApi` 新增曲线偏移方法（如 `offsetCurve2d`），或
  2. 在 `edit.ts` 里用数值近似（采样→偏移→拟合），或
  3. 把 `offsetSketch` 改为异步 op，经 BREP 链做偏移后回读为 `SketchGeom`

**结论**：offsetSketch 非 arc 部分需要先确定实现路径（L1 扩展 vs 数值近似 vs op 化），再推进实现。优先级 P3，不阻塞其他任务。

---

## §4 验收标准

| 项 | 判据 | 状态 |
|---|---|---|
| faijs 草图测试 | 594 + 37 新增全绿，0 failed | ✅ conic-3d-face 22 + bspline-edit 15 = 37 新增全通过 |
| 圆锥曲线 3D 构面 | `curveType()` 回读 `hyperbola`/`parabola`；`makeFace` 成功 | ✅ |
| B 样条编辑真实效果 | `setBSplineKnotMultiplicity` 重数变化确认；`reduceBSplineDegree` 降阶后 degree 匹配 | ✅ |
| app_faicad | 4 个骨架测试转绿；双后端 conic 一致性通过 | ❌ 待做 |
| faijs-freecad FC-6~8 | virtual/id 读取 + 表达式转换 | 🔶 FC-6/FC-7 ✅, FC-8 ❌ |
| 阶段九文档同步 | `npm run doc-sync` 全绿 | ❌ 待做 |
| 阶段十移植收尾 | 94 例移植清单全量标注 | 🔶 86/94 |
| offsetSketch 非 arc | ellipse/bspline/hyperbola/parabola 偏移 | ❌ 需确定实现路径 |

---

## §5 关键纪律

1. **U1**：四仓原子变更——faijs 仓内完成不等于功能完成，app_faicad 未同步不算闭环
2. **U5**：所有新能力只落 BREP 链，不写 mesh 实现
3. **测试纪律**：先跑自己写的测试 → 跑可能受影响的测试 → 全绿后才跑 CI
4. **版本号**：只走 `npm run set-version`，禁止手改
