# Agent Note：视图可见轮廓折线（`viewPolylines`）

Status: implemented

[English](2026-11-23-view-outline-polylines.md) | 中文

## 问题

下游（2D 工程图侧）需要「模型在某个正交方向上的可见轮廓点序列」，才能把投影几何叠到图纸墨迹上量偏差。`projectView` / `projectSheet` 做不到：它们只交 SVG 路径字符串，坐标系（`flipY`、适配画布、图纸排版）只在散文里写，路径本身也说不清「这条线来自哪条边」。

三件事必须靠实测而不是读代码定论，因为它们直接决定下游能不能干活：

1. HLR 的边组能不能**逐边**取到（弧长采样要 `curveParameters` / `curveLength`，句柄只在 compound 存活期内有效）。
2. 下游要对齐的轮廓是否真的分在 `sharp` 与 `outline` 两组——若不分，取哪一组都一样。
3. faijs 的视图名到底指什么。下游按**观察方向**思考（"从上往下看"），faijs 的名字指**投影面所在侧**。

## 决定

新增宿主侧 TS API `viewPolylines(shape, view, { system?, step? })`（`api/view/outline/`），经 `@faicad/faijs/api/view` 导出；并加 `faijs-cli outline` 子命令，把同一份数据写成 JSON。

- **只在折线域**：结果是投影平面上的 `Point2d[][]`（mm，平面中心为原点，弧长等距）。不做解析曲线反解、不做二维参数化表示、不筛嵌套/最外环——内孔轮廓在图纸上同样是粗实线，筛掉就等于删掉下游要对比的特征。
- **取 `visibleSharp ∪ visibleOutline`**，一条边一条折线，`counts.{sharp,outline}` 报分组条数。并集不是修辞：圆柱 front 视图的两条竖直轮廓线**分别来自两组**（一条 `sharp`、一条 `outline`），只取一组就是半个轮廓。
- **弧长采样，不是参数域采样**：`line` / `circle` 在参数域等分（这两类的参数与弧长成线性）；其余（椭圆、bspline）数值反解——先密采样参数建弧长表，再在弧长上反查参数。方案里的警告落成代码路径的二分，而不只是注释。
- **补上方案留给下游的缺口**：每个视图同时给 `system`、`faijsView`、`stepMm`、`uAxis`、`vAxis`、`bboxMm`。没有平面基向量，下游无法无歧义地换算自己的坐标域（`top` 与 `bottom` 差 180°，`left` 与 `right` 同理）。
- **没有数据就报错**：brepkit 只报 visible/hidden，无法分组——给 `E_ENGINE_UNSUPPORTED`，不静默退成可见集。
- **不进 `cad.*`**：`Edge` 句柄穿不过 op 边界，只能做宿主 API。

## 落地位置

| 部件 | 文件 |
|---|---|
| 类型（`ViewPolylines` / `OrthoView` / `ProjectionSystem`） | `api/view/outline/types.ts` |
| 观察方向名 ↔ faijs 视图名、`viewAtSlot` | `api/view/outline/views.ts` |
| HLR 取边、引擎门、句柄生命周期 | `api/view/outline/hlr.ts` |
| 逐边弧长采样 | `api/view/outline/sample.ts` |
| `viewPolylines` + 对外再导出 | `api/view/outline/index.ts` |
| CLI `outline`（JSON 契约） | `node-host/cli.ts` |

## 实测结论（不是读出来的）

- 20×30×40 盒体 `front`：4 条折线、`sharp` 4、包围盒恰为 `[-10,-20,10,20]`；每段弦长与 `step` 相差 ≤1e-9；四条折线端点在两两交角处重合 ≤1e-9 mm。
- R10 H30 圆柱 `front`：`sharp` 3 + `outline` 1——并集是关键。
- R10 H30 圆柱俯视：一条 `⌈2π·10/0.1⌉ = 629` 点的折线，点全在 R10 上，弦长/step 相对差 <1%；闭合环去掉重复末点（629 而非 630）。
- 40 mm 边 `--step 1` → 41 点，参数确实传到采样器。
- case2 真实零件脚本经 CLI：一份 JSON 出 6 个视图，`front` 10 条、`top` 19 条、`right` 14 条。

## 考虑过的替代方案

- **复用 SVG 路径坐标**（`projectViewSvg`）：否决——进入路径空间的变换（适配 + flipY）每次都是有损且未逐调用记录的，路径也说不清来源边；下游要的是 mm 距离，不是排版坐标。
- **返回三维世界边、下游自己投影**：否决——那等于让下游重做 HLR（可见性、剪影生成），把 faijs 唯一权威的那件事复制一遍。
- **在 faijs 内部筛最外环**（`OuterWire()`）：否决——图纸上的内孔是粗实线，删掉它正好让比对在「模型最常出错的地方」失明。
- **所有曲线都在参数域采样**：否决——椭圆的参数与弧长不成线性，点间距会随位置变化，而下游假定等距。
- **brepkit 上静默返回可见集**：否决——看起来完整的半条轮廓比明确的错误更糟。

## 后果

- `test/api/view/view-outline.test.ts` 新增 10 条测试，钉住并集、采样、端点重合、mm 坐标系、step 透传、结构化错误与名字映射；`npm run typecheck`、`npm run lint`、`npm run check-api-coverage` 全过。
- 方案里「圆角立方体 8 条折线」这条断言**未进测试套**：`cad.fillet` 吃拓扑边引用而非序号，构造该 fixture 超出本接口范围；圆角弧是 `circle` 边、走同一采样器，已由圆柱用例覆盖。
- 下游拿到单一 JSON 契约（`docVersion/kind/source/part/views[]`），叠加图上的每个数字都能只靠这份文件复算。
