# OCCT 曲线长度积分修复方案：周期解析曲线分段积分（闭合椭圆）

> 状态：**已落地**（实现与回归测试已写入工作区；纯文档按规范不单独提交）
> 日期：2026-12-20
> 范围：`packages/core/src/occt-kernel/`（OCCT 适配层长度计算）及对应回归测试；不修改 `occt-wasm` / OCCT 第三方依赖，不改公开 API 与角度单位约定（弧度）。

---

## 1. 问题与根因

### 1.1 现象

OCCT 引擎下，闭合椭圆 edge 的 `cad.length()` / `cad.curveLength()` 返回偏大的弧长：`cad.ellipseEdge([0,0,0],[0,0,1],10,5)` 得到 `48.505863122387495`，解析周长与 Fusion 实测真值为 `48.44224110360625`，相对偏差 `+0.1314%`（`+0.0636220188 mm`）。偏心率越大误差越大：(10,2) 为 `+0.9628%`，(100,1) 为 `+1.8922%`；圆（`a=b=5`）误差为 0；同椭圆 1/4 圈误差约 `-3.2e-8%`、半圈约 `+8.6e-6%`。

### 1.2 调用链

1. `packages/core/src/occt-kernel/occt-primitives.ts:799-809` 的 `getLength(shape)` 对每条 edge 调用 `k.getLength(e)`；`curveLength`（`occt-primitives.ts:711`）直接调用 `k.curveLength(edge)`。
2. `occt-wasm` 的 `OcctKernel::getLength` 走 `BRepGProp::LinearProperties` → `BRepGProp_Cinert`；`OcctKernel::curveLength` 走 `GCPnts_AbscissaPoint::Length` → `CPnts_AbscissaPoint::Length`。
3. OCCT 两条路径对 `GeomAbs_Ellipse` 都使用**固定 10 点 Gauss-Legendre 单区间积分**：
   - `BRepGProp_EdgeTool::IntegrationOrder`（OCCT `BRepGProp_EdgeTool.cxx:34-56`）对 Ellipse 落入 `default: return 10`；
   - `CPnts_AbscissaPoint.cxx:57-77` 的 `order()` 对 Ellipse 同样落入 `default: return 10`，随后 `CPnts_AbscissaPoint.cxx:131-143` 调用 `math_GaussSingleIntegration(FG, U1, U2, order(C))`；
   - 解析椭圆在 `NbIntervals(C, GeomAbs_CN)` 中只有 1 个区间，因此整圈 `[0, 2π]` 被一次性积分。

### 1.3 数值证据

椭圆弧长被积函数为

\[
f(t)=\left\|p'(t)\right\|=\sqrt{a^2\sin^2 t+b^2\cos^2 t},\qquad t\in[0,2\pi]
\]

对 `(a,b)=(10,5)`，在 `[0,2π]` 上使用标准 10 点 Gauss-Legendre 节点与权重（`x = ±0.1488743389816312, ±0.4333953941292472, ±0.6794095682990244, ±0.8650633666889845, ±0.9739065285171717`）直接得到 `48.505863122387495`，与 faijs 返回值逐位一致；换 `(10,2)`、`(100,1)` 同样逐位命中 faijs 返回值。根因是 `sqrt(a² sin² z + b² cos² z)` 在复平面存在靠近实轴的支点 `tan z = ± i b/a`，整圈跨度相对于 10 点 Gauss 的节点间距过大，固定阶积分欠分辨；缩短参数区间后节点密度提高，误差迅速下降。

---

## 2. 方案设计

### 2.1 总体原则

- **在 faijs 的 OCCT 适配层修正椭圆弧长**：不修改 `occt-wasm` 的 WASM 产物，也不改 `BRepGProp` / `GCPnts_AbscissaPoint` 的上游实现；所有依赖 `k.getLength(edge)` 与 `k.curveLength(edge)` 的 OCCT 引擎调用都通过同一个适配层入口获得修正后的长度。
- **仅对解析椭圆启用分段积分**：`curveType(edge) === 'ellipse'` 走新逻辑；其余曲线类型（line、circle、parabola、hyperbola、bspline 等）保持原有内核路径，避免影响既有行为与性能。圆虽同属默认 10 点分支，但被积函数为常数 `r`，10 点 Gauss 已精确，不在本次改动范围。
- **角度单位保持弧度**：`curveData.first` / `curveData.last` 为弧度参数，分段、求值与角度运算全程使用弧度，不做任何度制换算。
- **公开 API 与返回值类型不变**：修复位于 `BrepEngineApi.getLength` / `BrepEngineApi.curveLength` 的 OCCT 实现内部，外部调用方（`cad.length`、`measurement.length`、`lengthOf`、`captureEdgeHint` 等）无需改动。

### 2.2 分段积分算法

新增纯函数模块 `packages/core/src/occt-kernel/curve-length.ts`，提供 `ellipseArcLength(a, b, first, last)` 与 `occtEdgeLength(kernel, edge)`：

1. **读取参数**：`occtEdgeLength` 先判断 `kernel.curveType(edge) === 'ellipse'`；非椭圆直接返回 `kernel.getLength(edge)`。椭圆调用 `kernel.curveData(edge)`，取 `majorRadius`、`minorRadius`、`first`、`last`（均为弧度；`majorRadius = a`，`minorRadius = b`）。
2. **规范化区间**：取 `u0 = Math.min(first, last)`、`u1 = Math.max(first, last)`，令 `span = u1 - u0`。跨度 `span <= 0` 时返回 `0`；参数方向不影响弧长。
3. **按 π/2 分段**：`panelCount = Math.max(1, Math.ceil(span / (Math.PI / 2)))`，把 `[u0, u1]` 等分为 `panelCount` 段。闭合整椭圆 `[0, 2π]` 得到 **4 段、每段 π/2**；半圈 2 段；不超过 π/2 的弧 1 段。相比直接拆成 π 段，π/2 面板能把每段内的复奇点影响进一步压低，仍保持极少面板数。
4. **每段使用 32 点 Gauss-Legendre 求积**：预计算 32 点节点/权重常量表（`Float64Array` 或只读数组，模块加载时生成一次），对每段 `[t0, t1]` 计算
   \[
   \int_{t_0}^{t_1}\sqrt{a^2\sin^2 t+b^2\cos^2 t}\,\mathrm dt
   \]
   并累加。总求值次数：闭合整椭圆 `4 × 32 = 128` 次，成本远低于现有 WASM 调用，且不额外创建或释放 OCCT shape handle。
5. **高偏心率保护**：当 `a / b > 50` 时把单段上限收紧到 `π/4`（即 `panelStep = Math.PI / 4`），避免极端扁椭圆在 π/2 面板上仍出现可观误差；阈值与步长均为确定性常量，不依赖随机采样或运行时状态。
6. **防御性回退**：若 `curveData` 返回的 `first` / `last` / 半径非有限数或半径非正，回退到 `kernel.getLength(edge)`，不静默返回 `NaN` 或 0。

### 2.3 精度预期

固定 32 点 Gauss-Legendre、按 π/2 分段（极端 `a/b > 50` 按 π/4）的离线数值验证结果：

| 椭圆 (a,b) | 真实/参考周长（mm） | 本方案相对误差（32 点、π/2 分段） | 10 点整圈旧误差 |
|---|---:|---:|---:|
| (10, 5) | 48.44224110360625 | ≤ `4e-14`（机器精度） | +0.1314% |
| (10, 2) | 42.020089079378224 | ≤ `4e-14`（机器精度） | +0.9628% |
| (100, 1) | 400.10983297226977 | 约 `2.2e-8`（≤ `1e-5` mm；`a/b>50` 走 π/4 后约 `-7e-10` 相对） | +1.8922% |
| (5, 5) 圆 | 31.41592653589793 | 0（解析常数） | 0 |

验收目标：常规椭圆（`a/b <= 50`）闭合整圈与任意子弧相对误差 `< 1e-9`；`a/b = 100` 极端扁椭圆相对误差 `< 1e-8`。与 Fusion `SketchEllipse.length` / 高精度数值积分对齐到 `1e-9` 相对量级。

---

## 3. 代码改动点

| 文件 | 改动 | 说明 |
|---|---|---|
| `packages/core/src/occt-kernel/curve-length.ts`（新增） | 导出 `ellipseArcLength`、`occtEdgeLength` 及 32 点 Gauss-Legendre 常量表 | 纯函数，便于单测；不引入 WASM 依赖，类型只依赖 `OcctKernel` / `ShapeHandle`（来自 `occt-wasm`） |
| `packages/core/src/occt-kernel/occt-primitives.ts:711` | `curveLength: (edge) => occtEdgeLength(k, asShape(edge))` | 替换原始 `k.curveLength(asShape(edge))`，同时修复 `GCPnts_AbscissaPoint` 路径 |
| `packages/core/src/occt-kernel/occt-primitives.ts:799-809` | `getLength` 循环中 `total += occtEdgeLength(k, e)` | 替换 `k.getLength(e)`；保持现有 edge 枚举与 checkpoint/releaseSince 逻辑不变 |
| `packages/core/src/occt-kernel/topologyExt.ts:803,1009` | `kernel.curveLength(edge)` 改为 `occtEdgeLength(kernel, edge)` | 保证轮廓总边长统计与退化边判定也使用修正后的椭圆弧长 |
| `packages/core/test/api/curve-ellipse-engines.test.ts` | 收紧 OCCT 闭合椭圆/整圈负扫角的长度容差（原 `5e-3` → `1e-9`）并更新注释 | 原有测试已经记录了 `48.505863` 偏差，修复后改为严格断言 |
| `packages/core/test/occt-kernel/curve-length.test.ts`（新增，或并入现有 occt 测试） | 纯函数与适配层回归测试，见 §4 | 保留可重复执行测试，覆盖多种跨度与偏心率 |

说明：`packages/core/src/api/measurement/index.ts`、`api/generated/measurement.ts`、`api/internal/{spine-analysis,sweep-guard}.ts`、`topology/naming/geom-hint.ts`、`api/view/outline/sample.ts` 等均通过 `BrepEngineApi.getLength` / `curveLength` 间接调用适配层，无需逐处改动；修复后自动获益。`step/section-wireframe-diff.ts`、`step/topology-diff.ts` 若直接接收引擎 API 也同样自动生效；如其中存在直接持有原始 `OcctKernel` 的 `k.getLength(edge)` 调用，按上表同样替换为 `occtEdgeLength(k, edge)`。

---

## 4. 测试与验收

### 4.1 纯函数单元测试

对 `ellipseArcLength(a, b, first, last)` 覆盖以下用例（参考值用高精度数值积分或已知全部椭圆周长生成，容差按相对误差断言）：

- 闭合整圈 `(10,5)`：`0 .. 2π` → `48.44224110360625`，相对误差 `< 1e-9`；
- 闭合整圈 `(10,2)` → `42.020089079378224`；`(100,1)` → `400.10983297226977`；
- 子弧：`0 .. π/2`、`π/2 .. π`、`0.37 .. 0.37+4.1` 等任意起止参数，与参考值比较；
- 方向无关：`first > last` 与 `first < last` 结果一致；
- 零跨度：`first === last` → `0`；
- 圆退化：`a === b` → `a * |last - first|`（精确）；
- 连续拼接：将 `[0,2π]` 拆成若干子弧求和，等于整圈结果（相对误差 `< 1e-12`）。

### 4.2 适配层与 API 回归测试

- `cad.ellipseEdge([0,0,0],[0,0,1],10,5)` 的 `cad.length()`（经 `getLength`）与 `cad.curveLength()`（经 `curveLength`）都返回约 `48.44224110360625`，相对误差 `< 1e-9`。
- `cad.ellipseArc(..., 0, 2π)`、`ellipseArc(..., 0, -2π)` 的整圈长度同理；`ellipseArc` 任意起止角的弧长与解析参考一致。
- 含椭圆边的 wire / compound：`getLength` 的唯一边求和结果正确（例如椭圆 + 直线组合）。
- 非椭圆回归：line、circle、circleArc、bspline 长度结果与修复前一致（原有测试保持通过）。
- 现有 `curve-ellipse-engines.test.ts` 中 OCCT 的宽松容差收紧为 `1e-9`，smlib 保持原有容差；`occt-s4-curve-sketch*.test.ts` 中既有椭圆测试全部通过。
- 运行：新增测试 → `npx vitest run packages/core/test/api/curve-ellipse-engines.test.ts packages/core/test/occt-kernel/curve-length.test.ts` → `npm run typecheck -w @faicad/faijs` → `npm run lint`（或仓库 CI 前先跑受影响的 core 测试集），确保测试 stderr 为空。

### 4.3 验收标准

- 闭合椭圆（10,5）`cad.length` 与 `curveLength` 相对误差 `< 1e-9`，与 Fusion `SketchEllipse.length`（`48.44224110360625 mm`）一致；
- 上述所有新增/既有测试通过，无类型错误与 lint 错误；
- 公开 API 签名、返回单位（mm 长度、弧度参数）不变；
- 未改动 `occt-wasm` / OCCT 源码或依赖版本，未改动 smlib 椭圆实现。

---

## 5. 风险、边界与后续

- **非周期圆锥曲线**：本方案按用户要求聚焦周期解析曲线（尤其闭合椭圆）。Hyperbola / Parabola 在 OCCT 中同样走固定阶默认积分（抛物线 5 点、双曲线默认 10 点），当前常见跨度下误差较小；如后续发现长参数区间误差，可复用同一个 `curve-length.ts` 模块按 `curveData` 对相应解析曲线增加分段求积。
- **上游根因仍在**：OCCT 的 `BRepGProp_EdgeTool::IntegrationOrder` 与 `CPnts_AbscissaPoint::order` 对 Ellipse 均仍固定 10 点单区间；faijs 适配层修复后，faijs 自身不再暴露该误差，其他直接使用 occt-wasm `getLength` / `curveLength` 或原生 OCCT 的调用方仍会受影响。可将本问题的复现数据与分段积分方案同步给 occt-wasm / OCCT 上游参考。
- **性能与确定性**：仅对椭圆 edge 增加最多 `4×32`（高偏心率 `8×32`）次 JS 标量运算与 1 次 `curveData` 读取；节点/权重表为固定常量，结果逐位可复现，减少 WASM 侧 `getLength` 调用次数（椭圆 edge 不再调用 `k.getLength`），对整体建模开销无实质影响。
- **边界行为**：修复只改变数值结果，不改变 edge/wire/compound 拓扑与参数；`getLength` 的去重/求和口径（唯一边弧长之和）保持现状。

## 6. 实施步骤

1. 新建 `packages/core/src/occt-kernel/curve-length.ts`，实现 32 点 Gauss-Legendre 常量表、`ellipseArcLength`、`occtEdgeLength`。
2. 在 `occt-primitives.ts` 的 `curveLength` 与 `getLength` 接入 `occtEdgeLength`；在 `topologyExt.ts` 两处原始 `kernel.curveLength(edge)` 接入同一 helper；审计 `occt-kernel/` 内是否还有原始 `k.getLength(edge)` / `k.curveLength(edge)` 调用并统一替换。
3. 新增 `curve-length` 单测与适配层回归测试；收紧 `curve-ellipse-engines.test.ts` 的 OCCT 长度容差并更新注释。
4. 运行新增测试与受影响测试、typecheck、lint；确认无 stderr 输出、无其他引擎回归。
5. 提交时仅提交本次代码与测试改动（文档不单独提交；本方案文档留在工作区）。