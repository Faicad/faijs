# 三视图外轮廓 · 图片工程图墨迹偏差比对

- **状态**：**P0 + P1 已实施**（2026-11-23，见文末「实施状态」）；图片侧与对齐度量归下游 2D 工程图项目，本仓库不实现
- **日期**：2026-11-23
- **范围**：新增 `packages/core/src/api/view/outline/`（模型侧折线）、`packages/core/src/api/view/compare/`（对齐与度量）、`packages/core/src/node-host/drawing/`（图片 → 折线）；**不修改** `projectView` / `projectSheet` 的现有语义与签名
- **读者**：开发期 agent
- **结论**：整条链路只在**折线域**工作。模型侧 = `projectEdges` 取 `visibleSharp ∪ visibleOutline` 后逐边采样；图片侧 = 二值化 + 按线宽筛出粗实线 + 骨架化 + 追踪；两侧都是点序列，对齐后算双向距离。**不含任何解析曲线反解**（见 §0.3）。

## 0. 需求与范围

### 0.1 要什么

> 「给定faijs模型，我想得到它在标准三视图的几何外轮廓……然后给定一个要检查的工程图图纸，能够把外轮廓画到这个图纸中的给定视图子图，位置重合，用来比较外轮廓的差异。」

> 「然后，必须支持图片格式的2D工程图的轮廓比对，这是最终目的。dxf、svg不强制，作为实现算法中间品可以有。」

> 「默认第一角、GB。」

> 「我要的只是 projectEdges → 取 sharp ∪ outline。目的就是比对图片里的墨迹，比对轮廓偏差。」

一句话：**把模型的可见外轮廓画成折线，叠到图纸对应视图上，量化两侧墨迹的偏差。**

### 0.2 明确不做

| 不做 | 理由 |
|:--|:--|
| 解析曲线反解（圆心 / 半径 / 椭圆轴） | 用户不需要；图片侧也支撑不了（§3.3） |
| `Curve2dObj` / `Circle2d` 等 2D 解析表示 | 同上，中间表示换成 `Point2d[]` 就够 |
| 嵌套判定 / 取最外环 / 内外孔区分 | 比对的是全部可见轮廓墨迹，工程图上内孔轮廓同样是粗实线，不该被筛掉 |
| 链化成闭合 loop | 度量用点到点集距离，不需要拓扑；且图片墨迹常不闭合（缺线、断线） |
| 组间几何去重 | 见 §2.4，双向 Hausdorff 对重复点免疫 |
| 自动视图分割 | 不可靠，ROI 一律人工给（§3.5） |

### 0.3 上一版错在哪（留档，避免重犯）

上一版方案把重心放在"外轮廓的解析解"上，设计了 `OutlineCurve2d` / `decode` 反解 / 残差验证 / 链化 / 嵌套这一整套。问题在于：**这套东西是把我自己的技术兴趣当成了需求**。用户从第一句起要的就是"轮廓偏差比对"，而解析表示在这个目标下没有消费者——图片侧拿不到解析参数，度量也不需要参数。

判断标准记下来：**中间表示只在有下游消费者时才值得引入。** 本方案的中间表示只有一种：`Point2d[]`。

## 1. 实测事实

本节数据来自 occt 通道实测（临时探针已删除，P0 落成正式测试）。

### 1.1 三组语义，与 GB 线型一一对应

| HLR 组 | 几何含义 | GB/T 4457.4 线型 | 是否参与比对 |
|:--|:--|:--|:--|
| `visibleSharp` | 真实棱边，相邻面法向突变（G1 不连续） | **粗实线**（可见轮廓线 / 可见棱边线） | **是** |
| `visibleOutline` | 曲面上不存在的剪影线（圆柱母线、球大圆） | **粗实线**（回转体外轮廓） | **是** |
| `visibleSmooth` | 相切过渡边（圆角与平面交界，G1 连续） | **细实线**（过渡线），GB 允许不画 | 否 |
| `hidden*` 三组 | 上述三类的被遮挡部分 | 细虚线 | 否 |

这张表是本方案的**理论基础**，不是经验约定。GB/T 4457.4-2002 规定：粗线宽度 `d`（0.5~2 mm，优先 0.5 / 0.7），细线约 `d/2`；粗实线表示可见轮廓线与可见棱边线，细实线表示过渡线、尺寸线、尺寸界线、剖面线等；"相贯线……如果存在圆角过渡则为过渡线（细实线）"。这与 `visibleSmooth` 的语义精确重合。

**推论一**：`sharp ∪ outline` 在内容上等于工程图的粗实线集合。

**推论二**（更实用）：粗实线与其它线型的宽度比是 **2:1**，这是标准规定的，**不是启发式**。图片侧据此做线宽分离（§3.2），比靠连通域面积或线型识别可靠得多。

实现位置：分类在 `occt-wasm.wasm` 内（OCCT `HLRBRep_HLRToShape`），命名在 `node_modules/occt-wasm/dist/types.d.ts:448`（`ProjectionData`），faijs 无一行分类代码——适配层 `occt-kernel/occt-primitives.ts:630` 原样转发，消费层 `api/view/view-projection.ts:122`（`COMPOUND_KEYS`）只把 6 个数字 id 折叠成 visible/hidden 两类画线。

### 1.2 实测输出形态

| 模型 / 视图 | `visibleSharp` | `visibleOutline` | 合计 |
|:--|:--|:--|:--|
| box 20×30×40 / front | 4× `line` | 0 | 4 条 = 矩形 |
| 圆角立方体（12 棱 fillet r3）/ front | 4× `line` + 4× `circle` | 0 | 8 条 = 圆角矩形 |
| 圆柱 r10 h30 / front | 3（顶圆投影、右母线、底圆） | 1× `line`（左母线） | 4 条 = 矩形 |
| 圆柱 / top | 1× `circle` | 0 | 1 条 |
| 球 r10 / iso | 0 | 1× `circle` | 1 条 |
| box + 缺口槽 / front | 7（外框被切段 + 槽壁 2） | 0 | 7 条 |

两件事值得注意：

- 圆柱的外轮廓**散在两组**（母线在 `outline`，端面圆在 `sharp`）⇒ 必须取并集，不能只取一组。
- 带槽盒子的槽壁线也在 `sharp` 里 ⇒ 工程图上槽壁同样是可见粗实线，本来就该参与比对。**这正是"不做嵌套筛选"的实证依据**：筛掉非外层的线会漏掉应该比的墨迹。

### 1.3 投影体系：默认第一角（GB）

依据 GB/T 14692-2008《技术制图 投影法》：

> 我国的机械图样**应优先使用第一角画法**布置六个基本视图，必要时（如按合同规定等）才允许使用第三角画法。

- **视图内容由观察方向唯一确定，与体系无关。**"俯视图"在任何体系下都是从 +Z 往下看。
- **体系的差别只有一处**：投影面在物体的哪一侧，由此决定这张视图**画在图纸哪一格**。

| 视图内容 | 观察方向 | 第一角版面 | 第三角版面 |
|:--|:--|:--|:--|
| 主视图 | 从前往后 | 中央 | 中央 |
| 俯视图 | 从 **+Z** 往下 | 主视图**下方** | 主视图**上方** |
| 仰视图 | 从 **−Z** 往上 | 主视图**上方** | 主视图**下方** |
| 左视图 | 从 **−X** 往右 | 主视图**右侧** | 主视图**左侧** |
| 右视图 | 从 **+X** 往左 | 主视图**左侧** | 主视图**右侧** |

所以"左视图"在两体系下**内容相同**，只是摆放位置相反。反过来说，如果只知道"主视图右边那格"，第一角是左视图、第三角是右视图，内容完全不同——**这才是必须声明体系的原因**。

**体系在本方案中的作用范围**：仅当调用者用"格位"指定要比对哪张视图时才需要（"主视图右边那格"）；若调用者直接说"这张图是主视图"，体系不影响几何。

**默认值**：`first-angle`。省略即第一角；第三角必须显式传。防误用不靠强制必填，靠三件事：所有输出回显生效的 `system`；报告标题栏打印格位映射；B 段检测到第三角识别符号而传入为第一角时抛 `E_PROJECTION_SYSTEM_MISMATCH`（§4.1）。

GB/T 14692-2008 还有一条对图片路径直接可用的规则：

> 第一角画法**不标**识别符号；第三角画法**必须**在标题栏附近画出第三角识别符号。

因此"图纸上没有投影符号"在中国语境下不是"体系不明"，而是标准规定的"就是第一角"。

### 1.4 六个常量的实测观察方向

判据：单侧凸台（4×4×5）放一侧，看它进 `visible` 还是 `hidden`。`cameraFromPlane`（`api/view/cameraFns.ts:93`）把 `dir` 原样传给内核，而内核契约（`dist/index.d.ts:518`）是「`viewDirection` = 从场景指向观察者的法向」——faijs 自己的注释（`cameraFns.ts:34`）却写成「相机看向的方向」，两者相反，故必须实测。

| faijs 名 | `dir` | 观察者实际在 | 实测判据 | 观察方向 |
|:--|:--|:--|:--|:--|
| `front` | `[0,-1,0]` | −Y 侧 | −Y 凸台 visible | 从前往后 |
| `back` | `[0,1,0]` | +Y 侧 | +Y 凸台 visible | 从后往前 |
| `top` | `[0,0,-1]` | −Z 侧 | 顶凸台 **hidden** | **从下往上（仰视）** |
| `bottom` | `[0,0,1]` | +Z 侧 | 顶凸台 visible | **从上往下（俯视）** |
| `left` | `[1,0,0]` | +X 侧 | 左凸台 **hidden** | **从右往左（右视图）** |
| `right` | `[-1,0,0]` | −X 侧 | 左凸台 visible | **从左往右（左视图）** |

**命名的真实含义**：faijs 的视图名表达的是**投影面所在侧**，不是**观察方向**。这套约定内部自洽（`top`/`bottom`、`left`/`right` 两两成对），但与"视图名 = 观察方向"的通行习惯相反。**直接按名字取视图必然错位。**

因此 GB 第一角三视图（主 + 俯 + 左）在 faijs 名下的组合是 **`['front', 'bottom', 'right']`**。

### 1.5 与采样相关的坑

1. **`deflection` 无效**：`occt-primitives.ts:630` 是 `(_hiddenLines, _deflection) =>`，两参被显式丢弃（occt-wasm 原生只有 4 参）。实测 4 档 deflection（1 / 0.1 / 1e-3 / 1e-5）输出完全一致。**采样密度必须自己控制**，不能指望内核参数。
2. **参数域不可当弧长用**：同一 compound 内 `line` 的 `params=[3,37]`（长度参数化）与 `circle` 的 `params=[4.712,6.283]`（弧度）并存；且该圆角参数按弧度读是 270°→360°，实测端点却是 `(3,0)→(0,3)`，几何上是 180°→270°。源码 `brep/engine/primitives.ts:319` 已警告「不要把参数值当角度用」。**⇒ 采样必须按弧长归一化，不能按参数均匀取。**
3. **brepkit 无三组细分**：`view-projection.ts:148` 按引擎分派，brepkit 只回 `{visible, hidden}` 两组折线。本方案**仅支持 occt**，brepkit 下抛 `E_ENGINE_UNSUPPORTED`。
4. **脚本层不可达**：`cad.projectView` 返回 48 点采样 SVG 字符串，Edge 句柄无法穿过 op 边界（`view-projection.ts:11`）。本方案是宿主侧 TS API。
5. **退化包装不影响本方案**：圆投影成直线时内核输出 deg-1 `bspline`（15 poles 共线）。本方案只采样点，不关心类型标签——**上一版需要处理这个，这一版天然免疫**。

## 2. 模型侧：`sharp ∪ outline` → 折线

### 2.1 数据流

```
.fai.js
  └─ rt.execute()                 → Shape
      └─ brepOf(shape)            → BrepHandle
          └─ api.projectEdges(shape, origin, dir, xAxis)
              ├─ visibleSharp  ─┐
              └─ visibleOutline ┴→ getSubShapes(id,'edge') → 逐边采样 → Point2d[]
```

投影坐标直接取 HLR 输出前两分量（`p.x`, `p.y`；实测 `p.z ≈ 0`，见 `view-projection.ts:103` 的 GOTCHA），**不要**再做一次 dot 投影。

### 2.2 采样

- **按弧长归一化**：每条边先取 `curveLength`，再在 `[0, L]` 上等距取点，用弧长反查参数求值。不能用参数均匀取（§1.5-2）。
- **端点必含**：`t=first` 与 `t=last` 精确入列，否则相邻边在拐角处留缝，偏差被误判。
- **步长**：`step ≈ tol/2`，`tol` 由图纸分辨率决定（§3.3）。图纸未知时默认 `0.1 mm`——300 dpi 下 1 px = 0.085 mm，0.1 mm 已足够细。
- **闭合边**：首末点重合时去掉末点，避免零长段。

### 2.3 接口

```ts
export type ProjectionSystem = 'first-angle' | 'third-angle'
export type OrthoView = 'front' | 'top' | 'bottom' | 'left' | 'right' | 'back'

export interface ViewPolylines {
  readonly system: ProjectionSystem      // 回显实际生效值（§1.3）
  readonly view: OrthoView               // 调用者语义名（观察方向）
  readonly faijsView: OrthoView          // 实际传给内核的名字，便于排查
  readonly polylines: Point2d[][]        // 每边一条，已按弧长采样
  readonly counts: { sharp: number; outline: number }
}

export function viewPolylines(
  shape: Shape,
  view: OrthoView,
  opts?: { system?: ProjectionSystem; step?: number },
): Result<ViewPolylines>
```

`view` 用**观察方向**语义（`'top'` = 俯视），内部经 `OBSERVER_VIEW` 换成 faijs 名（`'bottom'`）。这层转换只做一次，出口同时给两个字段，避免下游再猜。

```ts
/** 观察方向语义 → faijs 实际视图名（§1.4 实测）。 */
export const OBSERVER_VIEW: Record<OrthoView, OrthoView> = {
  front: 'front', back: 'back',
  top: 'bottom', bottom: 'top',
  left: 'right', right: 'left',
}

/** 格位 → 视图（仅"主视图右边那格"这类调用需要）。 */
export function viewAtSlot(
  slot: 'center' | 'above' | 'below' | 'left' | 'right',
  system?: ProjectionSystem,            // 默认 'first-angle'
): OrthoView
```

### 2.4 为什么不做组间去重

同一圆角实测在 `visibleSharp`、`visibleSmooth`、`hiddenSharp` 各出现一次。**但我们只取 `sharp ∪ outline`，已在源头排除 `smooth` 与全部 `hidden`**。剩下的两组语义互补（G1 不连续 vs 曲面剪影），实测无重叠。

即便偶有重叠，也不需要去重：双向 Hausdorff 是 `sup` 型指标，重复点 `a₁ = a₂` 有 `d(a₁,B) = d(a₂,B)`，不改变上确界。唯一受影响的是"覆盖率"这类**带权比例**指标（重复点会放大某处权重）⇒ 算覆盖率前对模型点做一次 1e-6 精度的位置去重即可，成本 O(n log n)，但**这不是为了几何正确性**。

## 3. 图片侧：墨迹 → 折线

### 3.1 流水线

```
图片文件 (PNG / JPEG / TIFF)
 → 解码 → 灰度 → 中值去噪 (3×3)
 → 二值化（Otsu；拍照用 Sauvola 自适应）
 → [可选] 去斜（Hough 主方向）
 → ROI 裁剪 + 排除矩形
 → 距离变换 → 线宽估计 → 按 d : d/2 分离（保留粗线）
 → 骨架化（Zhang–Suen）
 → 轮廓追踪（Moore 邻域）
 → RDP 简化（ε = 1~2 px）
 → 像素 → 图纸 mm
```

### 3.2 线宽分离是核心判据，不是启发式

GB/T 4457.4-2002 规定粗线 `d`、细线约 `d/2`，且"同一图样中同类图线宽度应一致"。这条给了图片侧一个**二维可分**的特征：

| 要保留 | 要排除 | 判据 |
|:--|:--|:--|
| 可见轮廓线（粗实线，`d`） | 尺寸线 / 尺寸界线 / 指引线（细，`d/2`） | 宽度 |
| 可见棱边线（粗实线，`d`） | 剖面线（细，`d/2`，且等距成片） | 宽度 + 方向密度 |
| — | 过渡线（细实线，`d/2`） | 宽度 |
| — | 不可见轮廓（细虚线，`d/2`，断续） | 宽度 + 断续 |
| — | 中心线（细点画线，断续） | 宽度 + 断续 |

做法：对二值图做距离变换，每个前景像素的 `2×dist` 即该处线宽的近似；对连通域取线宽中位数，得到**双峰分布**，按两峰中点阈值二分。若分布单峰（图纸只用了粗线，或分辨率不足），按下面的退化规则处理。

**退化情形必须如实报告，不许静默**：

- 线宽比达不到 2:1（扫描模糊、分辨率低）⇒ 两峰不可分，报 `lineWidthSeparable: false`，此时全部墨迹进比对，报告须标注"未做线型分离，偏差可能含标注线"。
- 粗细线宽度接近（用户自制图，未按国标）⇒ 同上。
- 单峰但可分度低 ⇒ 报 `peakRatio`，由用户判断是否可信。

### 3.3 精度上限

| DPI | 1 px ≈ (mm) | 0.5 mm 粗线 ≈ px |
|:--|:--|:--|
| 150 | 0.169 | 3 |
| 300 | 0.085 | 6 |
| 600 | 0.042 | 12 |

300 dpi 下骨架化中心线抖动约 ±1 px ≈ ±0.085 mm ⇒ `tol` 建议 `2~3 px ≈ 0.2~0.3 mm`。**报告必须输出 `dpi` / `pxPerMm` / `tolMm`**。

图片侧不提供、也不应提供任何解析量（圆心、半径、角度）。原因：像素量化 ±0.5 px 加骨架抖动 ±1 px，一条 R10 的圆半径不确定度约 ±0.1 mm；更根本的是，扫描拉伸与纸面翘曲会把它变成椭圆，而**几何上无法区分"原件是圆但成像畸变了"与"原件本来就不圆"**。若业务需要"此处是否 R10"，只能做**与已知值的匹配**（`|r−10| ≤ tol`），报告标 `estimated`。

### 3.4 污染源与缓解

| 污染 | 特征 | 缓解 | 可靠性 |
|:--|:--|:--|:--|
| 尺寸线 / 箭头 / 文字 | 细线、小连通域 | **线宽过滤**（`d/2`）+ 面积过滤 | 高（线宽可用时） |
| 剖面线 | 等距细斜线成片 | 线宽过滤 + Hough 方向密度 | 中高 |
| 中心线 / 点划线 | 细、断续 | 线宽过滤 + 断裂计数 | 中高 |
| 过渡线（圆角处） | 细实线 | 线宽过滤 | 高 |
| 图框 / 标题栏 | 粗长直线 | ROI 内排除 | 高（靠用户） |
| 技术要求文字 | 小连通域 | 面积过滤 | 中高 |
| 扫描噪点 | 孤立小点 | 中值 + 面积过滤 | 高 |

**如实说明**：线宽过滤把可靠性从"中"提到"高"，但它依赖 §3.2 的可分性。故方案强制三点：① ROI 必须用户框选，**不做自动视图分割**；② 支持用户追加排除矩形；③ 报告列出**被过滤连通域的数量与总面积**及 `lineWidthSeparable`，让用户判断是否误杀。

### 3.5 ROI 与范围限制

必填：图纸像素坐标矩形 `{x0,y0,x1,y1}`。可选：若干排除矩形。自动检测仅作辅助提示，不参与判定。

**明确的范围限制**（写进报告，避免结论被过度解读）：

- 只支持**未剖切的外形视图**。剖视图把内部特征画成粗实线，与"投影外轮廓"本就不是同一集合。
- 工程图允许**简化与省略**（省略相贯线、省略小圆角等）。因此超差可能是"制图省略"而非"几何错误"，报告只报偏差位置与幅值，不裁决对错。
- 装配图、焊接图、钣金展开图不在范围。

## 4. 对齐与度量

### 4.1 体系确认（图片路径独有）

- 检测标题栏附近的第三角识别符号 ⇒ 图纸为第三角；
- 未检测到任何符号 ⇒ 按 GB/T 14692-2008 视为第一角；
- 与调用方传入的 `system` 矛盾 ⇒ 抛 `E_PROJECTION_SYSTEM_MISMATCH`，**不静默取其一**；
- 符号检测属启发式，失败不阻断流程，但报告须记 `symbolDetected: 'third' | 'none' | 'uncertain'`。

体系决定"ROI 那一格该拿模型哪个视图来比"，所以必须在对齐之前定。

### 4.2 对齐

- 变换族：等比缩放 `s` + 平移 `(tx,ty)`；可选 90° 整数倍旋转、镜像（镜像只应为**图纸翻转扫描**所致，与投影体系无关）
- 初值：两侧 bbox 归一化
- 细化：最小化双向距离（Nelder–Mead，维数 ≤ 4）
- **不引入**：非等比缩放、任意角旋转——出现即说明 ROI 选错或扫描畸变，应报错而非硬拟合

比例来源优先级：用户给定（1:1 / 1:2 / ROI 已知物理宽度）> bbox 推定。**bbox 推定必须标注"比例未校验"**，否则真实比例错误会被伪装成"形状一致"。

### 4.3 度量

主指标不是单个 Hausdorff。只报最大值会出现"一个点超标就报警，但不知道是漏画还是多画"的问题。四项并报：

| 指标 | 定义 | 回答什么 |
|:--|:--|:--|
| **双向 Hausdorff** | `max(sup d(a,B), sup d(b,A))` | 最坏偏差多大 |
| **覆盖率（模型侧）** | 模型点中 `d(a,B) ≤ tol` 的比例 | 图纸**漏画**了多少轮廓 |
| **覆盖率（图纸侧）** | 墨迹点中 `d(b,A) ≤ tol` 的比例 | 图纸上**多出**多少墨迹（含未被过滤的标注） |
| **距离分位数** | 两侧距离的 P50 / P95 / P99 / max | 偏差的分布形态，而非单点极值 |

**超差分段定位**：把 `d > tol` 的模型点按折线上相邻关系聚成段，输出每段起止坐标与最大偏差。报告给"第 3 段圆角处偏差 1.2 mm"，而不是只有"最大偏差 1.2 mm"。

判定：`hausdorff <= tol && coverageModel >= 0.98 && coverageInk >= 0.95`。两个覆盖率阈值不对称——模型侧漏画是硬缺陷，图纸侧多出的墨迹可能只是没过滤干净的标注，容忍度更高。

面积对称差**可选**：需要两侧都能闭合成单环，而图片墨迹常不闭合。仅在可闭合时作为附加指标，不作为判定依据。

### 4.4 可视化

输出 **SVG 叠加**：`<image href="data:image/png;base64,…">` 作底图 + 模型折线（虚线）+ 超差段（红色加粗），viewBox 与 ROI 一致。无需引入 PNG 编码器（`occt-wasm/dist/png.d.ts` 只能渲染 shape，不能编码任意位图）。

### 4.5 依赖与放置

| 需求 | 现状 | 方案 |
|:--|:--|:--|
| 图片解码 | `sharp` 仅在 `node_modules` 残留，**不在任何依赖树**（`npm ls sharp` 为空）；`occt-wasm/dist/png.d.ts` 只编码不解码 | 新增解码依赖：`sharp`（原生，快，支持 SVG 栅格化）或 `pngjs`+`jpeg-js`（纯 JS，轻） |
| 图像算子 | 无 | 自实现（灰度/二值/形态学/距离变换/骨架/追踪/RDP），约 600 行，**不引 OpenCV** |
| 放置 | — | 图像 I/O 与算子一律放 `node-host/drawing/`（`@faicad/faijs/node` 子路径），**不得进 core 公共入口**——浏览器构建不能引 node 原生 |

推荐 `sharp`：它同时解决"解码 JPEG/PNG"和"把 SVG 栅格化成测试用图纸"（§7-7 闭环验收要用）。挂 optional dependency，不进浏览器构建图。

## 5. 模块划分（每文件 ≤ 1500 行）

| 文件 | 职责 | 预估 |
|:--|:--|:--|
| `api/view/outline/types.ts` | `ViewPolylines` 等接口 | ~70 |
| `api/view/outline/views.ts` | `OBSERVER_VIEW` / `viewAtSlot` / 默认 `first-angle` | ~90 |
| `api/view/outline/hlr.ts` | `projectEdges` → `sharp ∪ outline` 边集；引擎门禁 | ~100 |
| `api/view/outline/sample.ts` | 逐边弧长归一化采样 → `Point2d[]` | ~120 |
| `api/view/outline/index.ts` | `viewPolylines` 编排 | ~70 |
| `api/view/compare/types.ts` | 比对侧接口、报告结构 | ~90 |
| `api/view/compare/align.ts` | 体系确认 + bbox 初对齐 + 距离细化 | ~240 |
| `api/view/compare/metric.ts` | 双向 Hausdorff / 覆盖率 / 分位数 / 分段 | ~220 |
| `api/view/compare/render-svg.ts` | 叠 base64 图片的 SVG | ~150 |
| `node-host/drawing/decode.ts` | 图片解码（sharp / pngjs 适配） | ~120 |
| `node-host/drawing/binarize.ts` | 灰度 / Otsu / Sauvola / 中值 | ~200 |
| `node-host/drawing/linewidth.ts` | 距离变换 + 线宽双峰分离 | ~160 |
| `node-host/drawing/morph.ts` | 腐蚀膨胀 / 连通域标记 | ~140 |
| `node-host/drawing/skeleton.ts` | Zhang–Suen 细化 | ~160 |
| `node-host/drawing/trace.ts` | Moore 邻域轮廓追踪 | ~220 |
| `node-host/drawing/rdp.ts` | RDP 简化 | ~80 |
| `node-host/drawing/vectorize.ts` | 编排：图片 → `Point2d[][]`（mm） | ~180 |

**放置原则**：`api/view/compare/` 不碰像素，只消费 `Point2d[][]`，可在浏览器复用；像素部分全在 `node-host/drawing/`。

## 6. 分阶段

| 阶段 | 内容 | 前置 |
|:--|:--|:--|
| **P0** | `views.ts`：观察方向映射 + 默认 `first-angle` + §1.4 实测表落成测试；`projectSheet` JSDoc 示例改 `['front','bottom','right']` | — |
| **P1** | 模型侧：`hlr.ts` + `sample.ts` + `index.ts` | P0 |
| **P2** | 比对侧：`align.ts`（先用模型对模型自测，验证对齐） | P1 |
| **P3** | 比对侧：`metric.ts` + `render-svg.ts` | P2 |
| **P4** | 图片侧：解码 + 二值化 + ROI + 排除 | — |
| **P5** | 图片侧：**线宽分离** + 形态学 + 骨架 + 追踪 + RDP | P4 |
| **P6** | 端到端：`vectorize` 接入 `compare`，闭环验收 | P3, P5 |
| **P7** | 可选：DXF/SVG 交叉验证；拍照透视校正 | P6 |

**P4–P6 是主路径**（图片是最终目的）。P1–P3（模型侧 + 度量）可先独立跑通——用模型自己当"图纸"即可验证全链（§7-7 的简化版）。

## 7. 验收标准（可执行断言）

模型侧：

1. **box** 20×30×40 `front`：`polylines.length === 4`，闭合后 bbox 为 20×40。
2. **圆角立方体** 12 棱 fillet r3 `front`：`polylines.length === 8`（4 直线 + 4 圆角），闭合，bbox 20×40。
3. **圆柱** r10 h30 `front`：`counts.sharp === 3 && counts.outline === 1`（母线来自 outline），合计 4 条构成矩形。
4. **带槽盒子** `front`：`polylines.length === 7`，槽壁两条线**必须在**（不得被当作内部特征筛掉）。
5. **采样弧长性**：圆角边（`circle` R3）采样后相邻点弦长与弧长之比 > 0.999；且单位长度点数与 `line` 段一致（±5%）。
6. **端点精确**：相邻两条折线的端点距离 < 1e-9（拐角不留缝）。

自包含端到端（不依赖外部图纸）：

7. **自生成图纸闭环**：`projectSheet` 生成已知零件三视图 SVG → `sharp` 栅格化 300 dpi PNG → 喂进 B 流水线 → `hausdorff < 0.3 mm` 且两侧覆盖率 ≥ 0.98。这条同时验证解码、二值化、线宽分离、追踪、对齐全链。
8. **缺陷检出**：删掉 SVG 里一个圆角再栅格化 ⇒ 模型侧覆盖率下降且**分段定位**命中该圆角位置（`segments[0]` 坐标落在该圆角 5 mm 内）。
9. **多余墨迹检出**：自生成图叠加若干尺寸线 ⇒ 线宽分离后 `coverageInk` 仍 ≥ 0.95（细线被正确排除）；若强制关闭线宽分离，该断言应**变红**（证明分离确实起作用）。
10. **线宽可分性**：自生成图（粗 0.7 mm / 细 0.35 mm，300 dpi ⇒ 约 8 px / 4 px）⇒ `lineWidthSeparable === true`，两峰比 ≈ 2 ± 0.3。
11. **精度声明**：报告含 `dpi` / `pxPerMm` / `tolMm`，且 `tolMm ≈ 2~3 × (25.4/dpi)`。

体系：

12. **默认体系回显**：不传 `system` 时 `ViewPolylines.system === 'first-angle'`，报告标题栏显示"主/俯/左"格位映射。
13. **体系映射**：`viewAtSlot('right','first-angle') === 'left'`、`viewAtSlot('right','third-angle') === 'right'`、`OBSERVER_VIEW.top === 'bottom'`。
14. **体系冲突不静默**：带第三角符号的图纸 + 默认调用 ⇒ 抛 `E_PROJECTION_SYSTEM_MISMATCH`；显式传 `'third-angle'` 则通过。

## 8. 未决与风险

| 项 | 现状 | 处置 |
|:--|:--|:--|
| 视图命名与观察方向相反 | 实测确认（§1.4） | `OBSERVER_VIEW` 隔离；是否重命名属破坏性变更（影响 3d_editor），需另案 |
| faijs 无投影体系概念 | `projectSheet` 仅按数组排格位 | 上层 `views.ts` 提供映射与默认 `first-angle`，**不改** `projectSheet` 签名；JSDoc 示例按 P0 修正 |
| 线宽不可分 | 低分辨率 / 模糊扫描 | 报 `lineWidthSeparable: false`，全部墨迹进比对并标注，**不静默** |
| 制图省略 vs 几何错误 | 报告无法裁决 | 只报位置与幅值；文档与报告都写清范围限制（§3.5） |
| 剖视图 / 装配图 | 不适用 | 明确排除，不做兼容 |
| 拍照（透视/光照） | 未覆盖 | P7 可选，需四点标定；主路径假设正射扫描或 PDF 转图 |
| 新增解码依赖 | `sharp` 原生、跨平台二进制 | 挂 optional，放 node 子路径；禁用原生则退 `pngjs`+`jpeg-js` |
| 采样密度不可由内核调 | `deflection` 被丢弃（§1.5-1） | 自行按弧长采样，步长 `tol/2`，报告中声明 |

## 9. 与现有能力的关系

| 已有 | 位置 | 本方案如何用 |
|:--|:--|:--|
| HLR 投影 | `api/view/view-projection.ts` | 复用 `projectEdges` 调用；**不复用**其 48 点采样与 SVG 输出路径 |
| 多视图排版 | `api/view/view-sheet.ts` | 提供模型侧折线的替代来源；其数组顺序无角法语义 |
| 视图常量 | `api/view/projectionPlanes.ts`、`cameraFns.ts` | 直接用；`OBSERVER_VIEW` 包在其上 |
| SVG 线稿输出 | `toSVG` / `projectSheet` | 闭环验收的"图纸"来源（§7-7） |
| `geometry2d/curve2d.ts` | — | **不使用**。本方案不需要解析曲线与求交 |

**不新增公开 op**：均为宿主侧 TS API，不进 `cad.*` 命名空间。若后续要在 `.fai.js` 内调用，另开返回字符串的 op（模式同 `projectView`）。

## 10. 实施状态（2026-11-23）

**P0 + P1 已交付**，验收见 `packages/core/test/api/view/view-outline.test.ts`（10 条）、
`npm run typecheck` / `npm run lint` / `npm run check-api-coverage` 全绿。

| 落地 | 位置 |
|:--|:--|
| 类型与契约 | `packages/core/src/api/view/outline/types.ts` |
| 观察语义 ↔ faijs 名、`viewAtSlot` | `packages/core/src/api/view/outline/views.ts` |
| HLR 取边 + 引擎门 + 句柄生命周期 | `packages/core/src/api/view/outline/hlr.ts` |
| 逐边弧长采样 | `packages/core/src/api/view/outline/sample.ts` |
| `viewPolylines` + 再导出（`@faicad/faijs/api/view`） | `packages/core/src/api/view/outline/index.ts` |
| `faijs-cli outline`（JSON 契约） | `packages/core/src/node-host/cli.ts` |

**相对本方案的实现偏差（均已在接口返回里体现，不是暗改）**：

1. `ViewPolylines` 增 `system` / `stepMm` / `uAxis` / `vAxis` / `bboxMm` 五键——没有平面基向量，下游无法无歧义换算自己的坐标域（`top` 与 `bottom` 差 180°）。
2. `view` 入参是**观察方向语义**，内部经 `OBSERVER_VIEW` 换名；`faijsView` 回显实际投影名。
3. 采样按曲线类型二分：`line` / `circle` 参数域等分（参数与弧长线性），其余数值反解弧长表。
4. brepkit → `E_ENGINE_UNSUPPORTED`（只报 visible/hidden，无 sharp/outline 分组）。
5. `--step 0.1` 为缺省；闭合环去掉重复末点（R10 圆 → 629 点 = ⌈2π·10/0.1⌉）。
6. 方案 §7 的「圆角立方体 8 条折线」**未落成测试**：`cad.fillet` 吃拓扑边引用而非序号，构造该 fixture 超出本接口范围；圆角弧是 `circle` 边，走同一采样器，已由 R10 圆用例覆盖（方案 §7-3）。

**未实施（本仓库不属）**：`api/view/compare/`、`node-host/drawing/` 两条——图片侧与对齐度量归下游 2D 工程图项目
（见该仓库 `docs/plans/2026-11-23-view-outline-ink-compare-image-side.md`）。§4.1 的第三角符号检测亦在其中。
