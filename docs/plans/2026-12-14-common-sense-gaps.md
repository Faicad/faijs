# 2026-12-14 常识写法的五处「不按常识走」：根因与方案

> **路径基准**：本文所有路径以 `faijs` 仓库根为 `./`。
>
> **状态**：已落地（2026-12-14）。Q0–Q5 全部实施，测试见 §6；与本文有一处偏差：§5.5 的「朝向规范化」经双向验证**假设不成立**，故未实施，改成把实测性质固化为回归测试（见 §3.5 末尾的验证结论）。
>
> **一句话结论**：这五处不是五个孤立的 bug，而是四条缺失的**横切校验**在五个 op 上显形——① 形状参数没有未知键校验（`kind` 被静默忽略）② 位置参数没有槽位类型校验（对象塞进数值槽）③ 数值没有 finite 守门（`NaN` 一路泄进 OCCT 就挂死）④ 选择器/布尔 op 没有「结果是否真的改变了模型」的守门（静默无操作）。补上这四条，五处里有四处自动消失，剩下一处（开放链 `as:'wire'`）是能力缺口，要单独补。

---

## §1 用户原话

本次要求：

> 这份写完的文档放在一边，现在回到当初的另外几个问题：
> 运行这些示例时遇到的 5 处「不按常识走」，已作为一个表收进 §11（带临时写法）
> ……
> 把这些问题分析清楚，然后写一份文档，给出解决方案。

表格原文（`docs/op-index.zh.md` §11 收录，此处照录）：

> | 常识写法 | 实际结果 | 影响 |
> | 件上有孔后 `fillet ({edges:'\|Z'})` | `E_TOPO_NOT_FOUND`（选到孔壁接缝边） | 必须先圆角后打孔 |
> | `rotate(p, {axis, angle})` | 挂死不返回 | 签名是位置参数 `rotate(p, 30, {axis})`，错传对象应报 `E_ARGS_FORM` 而不是卡住 |
> | `pattern:{kind:'polar'}` | `E_SKETCH_PATTERN_MODE` | 键名是 `mode`，报错没给修法 |
> | `pocket()` 轮廓朝外 | 静默不切，体积不变 | 无声失败最危险 |
> | `beginSketch('XZ',{as:'wire'}).moveTo().lineTo().build()` | `E_SKETCHC_NO_CONTOUR` | 清单里的金样例③本身就跑不通，开放脊柱只能用 `cad.wire` |

同一轮对话里定下的宗旨（本文的取舍标准）：

> 只要是默认按常识写出来的代码，就是应该可以正确运行，不应该报错，不要有surprise。

---

## §2 结论表

| # | 现象 | 根因（一句话） | 严重度 | 修法 |
|:--|:--|:--|:--|:--|
| G1 | `as:'wire'` + 开放链 → `E_SKETCHC_NO_CONTOUR` | `as:'wire'` 只决定"交外环还是交面"，**没有开放链这条路**：`extractContours` 只认闭合环，开放链必然 0 环 | 高（能力缺口，金样例跑不通） | 开放链按作者顺序串边成 `wire`（§5.1） |
| G2 | 有孔后 `fillet({edges:'|Z'})` → `E_TOPO_NOT_FOUND` | 选择器把边表达成"两邻面成对的 `EdgeTopoRef`"，而孔壁圆柱面的**接缝边只有 1 个邻面**，于是整条选择器在"选边"阶段就抛错 | 高（正确模型被判错，还逼出"先圆角后打孔"的顺序约束） | 选择阶段过滤接缝边（§5.2） |
| G3 | `rotate(p, {axis, angle})` 挂死 | 形态判别只看首参是 Shape → 判成位置形态；第二槽拿到对象，`Number(angle)` = `NaN` → `NaN` 进 OCCT → **进程挂死**（实测 45 s 无输出、无报错，只能外部超时杀） | 最高（挂死无法自诊断） | 槽位类型校验 + finite 守门（§5.3） |
| G4 | `pattern:{kind:'polar'}` → `E_SKETCH_PATTERN_MODE` 且不给修法 | 嵌套形状参数**不做未知键校验**：`kind` 被静默忽略，`switch(pattern.mode)` 落到 `default`，报 `unknown pattern mode "undefined"` | 中（错得明确，但没说怎么改） | 字段别名归一 + 未知键拒绝 + 文案给修法（§5.4） |
| G5 | `pocket()` 轮廓朝外 → 静默不切 | `profileToFace` 直接 `makeFace(wire)`，**不规范化朝向**（已读码确认）；反向面拉伸出"里外翻转"的工具实体，OCCT 的 Cut 对它不切任何材料，返回原形状（**推断，Q2 第一步先验证**，见 §3.5） | 最高（无声失败，体积谎报） | 朝向规范化 + 布尔 op 体积守门（§5.5） |

排序说明：G3 / G5 之所以最高，不是因为难改，而是因为它们**不报错**——G3 让人以为机器卡了，G5 让错误模型一路流到出图。

---

## §3 逐条分析

### 3.1 G1：`as:'wire'` 没有"开放链"这条路

复现（`beginSketch` 的 `as` 是**构造选项**，不是位置参数，`sketch-builder.ts:37` / `:75` 有明确文案）：

```js
const spine = cad.beginSketch('XZ', { as: 'wire' }).moveTo([0, 0]).lineTo([100, 0]).lineTo([100, 60]).build()
```

报 `E_SKETCHC_NO_CONTOUR: sketch produced no closed loop`。抛出点是 `sketch/faces.ts:132`：

```ts
const contours = extractContours(toFreeCadGeoms(geoms))
if (contours.length === 0) throw new Error('E_SKETCHC_NO_CONTOUR: sketch produced no closed loop')
```

`as` 只在**后续**才起作用（`faces.ts:140` 把 `as` 交给 `buildSketchOnPlaneWith`，`:146` 只在 `as !== 'wire'` 时校验孔），也就是说 `as:'wire'` 的语义是「**先把闭合环组成面，再只交它的外环**」。开放链连第一个条件都不满足。

这就是最典型的能力错配：用户说 `as:'wire'`，意思就是"我要一根线，不必闭合"；而实现的理解是"面做好了，只把外环给你"。`sweep` 的脊柱、`loft` 的导轨、`wireFromEdges` 的输入都属于前者，于是"只能用 `cad.wire`"——两个都能产 wire 的入口，一个能吃开放链一个不能，这本身就是 surprise。

修法见 §5.1：开放链按作者书写顺序串成一条 wire，不自动闭合（自动闭合也是 surprise：脊柱会多出一段）。

### 3.2 G2：`'|Z'` 选到了孔壁的接缝边

```js
const p = cad.subtract(cad.box(40, 40, 10), cad.cylinder(4, 30))
const q = cad.fillet(p, { edges: '|Z', radius: 2 })     // E_TOPO_NOT_FOUND
```

抛出点 `api/selectors-to-refs.ts:144–150`：

```ts
const faceOrdinals: number[] = []          // 逐面枚举它的边，看这条边属于几张面
for (const f of ctx.faces) { … }
if (faceOrdinals.length < 2) {
  throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge',
    `selector: edge has ${faceOrdinals.length} adjacent face(s); an EdgeTopoRef needs a two-face pair`)
}
```

`EdgeTopoRef` 的数据模型要求"一条边由两张邻面的 role 对来指认"（`edge-ref.ts:89` 同款）。圆柱面是参数曲面，它有一条**接缝边**（seam）：几何上首尾同一位置，拓扑上只挂在这张面自己身上 → `faceOrdinals.length === 1` → 抛错。

三个关键判断：

1. **接缝边不是模型特征**，它是参数化曲面的表示产物。用户说 `'|Z'`（竖边）时，脑子里没有接缝边这个概念；把它选进来再报错，等于把自己的内部表示泄漏给用户。
2. **失败发生在"选边"阶段，与圆角无关**——所以错误码 `E_TOPO_NOT_FOUND`（本意是命名血缘找不到）在这里是误导：不是找不到，是找到了一条不该被选的边。
3. **它逼出了一条假的建模顺序约束**（"先圆角后打孔"）。用户记住的是"圆角必须在孔之前"，而这在几何上毫无必要——同类 CAD 都能孔后圆角。

修法见 §5.2：选择器展开时就跳过 `faceOrdinals.length < 2` 的边；过滤后一条不剩才报 `E_SELECTOR_EMPTY` 并说明"匹配到的都是接缝/退化边"。这样 `E_TOPO_NOT_FOUND` 回归它真正的语义。

### 3.3 G3：对象塞进数值槽 → `NaN` → 内核挂死

```js
const q = cad.rotate(p, { axis: [0, 0, 1], angle: 30 })   // 挂死，无输出
```

调用链：`api/brep-operations/topologyFns.ts:267` 声明 `params: ['shape', 'angle', 'options']`；`:281` `resolveArgs` 归一化；`:291` `const theta = (Number(angle) * Math.PI) / 180`。

`api/internal/dual-form-args.ts:52` 的形态判别式只看**首参**：

```ts
if (first === null || typeof first !== 'object') return false
if (isShape(first)) return false          // ← 首参是 Shape，直接判"位置形态"
```

首参是 `Shape` → 位置形态 → 第二槽原样接收那个对象 → `Number({axis,angle})` = `NaN` → `theta = NaN` → Rodrigues 矩阵全 `NaN` → `kernel.transform(s, m12)` 把 `NaN` 送进 OCCT。**OCCT 不会拒绝 `NaN`**，它在布尔/变换内部进入不可终止的状态，进程挂死。实测：45 秒无任何输出，只能靠外部超时杀掉。

三层问题叠在一起：

1. **槽位没有类型校验**——`params` 表只描述"名字与顺序"，没有"这一槽是数"。所以对象能进数值槽。
2. **数值没有 finite 守门**——`Number.isFinite` 的检查在 `topologyFns.ts` 里只出现在 `alen < 1e-12`（轴长度）一处，`angle` 没有。
3. **`NaN` 的代价被放大到进程级**——只要有一个 `NaN` 进内核，整个运行就没了，"错传参数"与"机器坏了"在用户看来无法区分。

第三条是本文最该制度化的一条：**内核调用边界必须 finite 守门**（不是某个 op 的补丁，而是 `defineOp` / `compatOp` 的入口统一做）。修法见 §5.3。

### 3.4 G4：`kind` vs `mode`——未知键被静默忽略

```js
cad.circle(5).pattern({ kind: 'polar', count: 6 })      // E_SKETCH_PATTERN_MODE
```

`sketch/shapes.ts:1577–1583`：

```ts
default: {
  const mode = (pattern as { mode?: unknown }).mode
  throw new SketchShapeError('E_SKETCH_PATTERN_MODE',
    `unknown pattern mode "${String(mode)}" — supported: linear | grid | polar`)
}
```

`pattern.mode` 是 `undefined`（用户写的是 `kind`），于是落到 `default`，文案说"unknown pattern mode "undefined""——**把内部取值念给用户听，却不说他多写了一个键**。

为什么未知键能一路走到运行时：形状参数的维度声明在 `sketch/dim-spec.ts:54`（`polar: { kind:'object', fields: { center, count, step, rotate } }`），静态侧 `lang/metadata-extractor.ts:1093` 的递归比对**只读它认识的字段**，多出来的键不报错；运行时的 `pattern()` 直接 `switch (pattern.mode)`，同样不校验未知键。也就是说**"未知键"这条信息在整条链上被丢了三次**。

三类改法，按性价比排序（§5.4 全部采纳）：

1. **别名归一**：`kind` / `type` / `mode` 同义（这是最常识的三种拼法），归一后再判别——直接让这句代码跑通，而不是报错。
2. **未知键拒绝**：别名归一之后仍不认识的键，报 `E_ARGS_UNKNOWN_KEY`，文案列出该参数支持的键。宁可报错也不静默忽略。
3. **文案带修法**：任何 `E_*_MODE` 类错误都必须写"你给的是 `kind`，这里叫 `mode`"这种可执行的下一步。

### 3.5 G5：`pocket()` 轮廓朝外 → 静默不切

`api/brep-operations/compoundFns.ts:243` 的 `pocketBrep` 流程：取目标面法向 `normal` → 把轮廓面平移到面中心（`:305`）→ 沿 `-normal` 拉伸 `depth`（`:308–309`）→ `kernel.cut(s, tool)`（`:311`）。

问题在 `profileToFace`（同文件）：

```ts
const wire = brepHandleOf(profile)
return ok(kernel.makeFace(wire))      // 没有朝向规范化
```

`makeFace` 产出的面朝向由轮廓绕向决定。绕向与目标面相反时，`extrude` 得到的工具实体是**里外翻转**的：OCCT 认定它的材料在"外侧"，于是 `Cut` 从 `s` 里切不到任何材料，`cut` 正常返回原形状。没有异常、没有警告、体积不变——正是用户说的"无声失败最危险"。

**这一段是推断，必须先验证再动手**（Q2 的第一步）：用同一轮廓的正向 / 反向两种绕向各跑一次 `pocket`，若两次 `getVolume` 一为"原体积"一为"变小"，则朝向就是根因；若两次都不切，则根因在别处（先查 `resolveTargetFace` 选到的面与 `depth` 方向，再看 `cut` 的输入是否为空实体）。本仓的规矩：**根因未验证前不写修复**。

两层修法（§5.5）：

1. **朝向规范化**：`profileToFace` 之后按目标面法向对齐（`makeFace` → 若 `faceNormal·targetNormal < 0` 则 `reverse`），让工具实体的方向只由 `depth` 与法向决定，与用户怎么写轮廓绕向无关。这是"同一建模意图允许多种写法"的直接落点。
2. **体积守门**：`cut` 之后比体积，`|V_after − V_before| < 1e-9 · V_before` 就报 `E_POCKET_NO_MATERIAL`（文案：轮廓可能不在材料侧 / 深度不够）。`boss`（`fuse`）对称地报 `E_BOSS_NO_MATERIAL`。

第 2 条要写成**不变量**而不是补丁：pocket / boss / hole / drill 这类"意图明确要改变材料量"的 op，结果体积不变就是错误，不能算成功。

**实施时的验证结论（2026-12-14，本段推翻了上面的假设）**：`box(20,20,10)` 居中 + `wire(CCW,{closed:true})` 与 `wire(CW,…)` 各跑一次 `pocket({profile, depth:3})`，两次体积**逐位相同**，都是 `3952 = 4000 − 48`。也就是说绕向**不**决定工具朝向，`makeFace` 出来的面朝向不影响 `cut` 切掉哪一侧的材料——上面「里外翻转」的推断不成立，因此第 1 条（`profileToFace` 收 `targetNormal`）**按 §9「根因未验证前不写修复」刻意未实施**，改为把这条性质写成回归测试 `test/api/pocket-orientation.test.ts`（两种绕向同体积），防止后人再基于错误推断加上翻面逻辑。

真正的静默失败在实测中被抓到另一处：**开口轮廓当截面**。`pocket` 用一条未闭合的 wire 当 profile 时不报错，但返回的是体积 `−27.733 mm³` 的坏实体。所以第 2 条落地为 `volumeGuard(op, before, after)`（容差 `max(1e-9, |before| * 1e-9)`）：结果非法（负数 / `NaN`）→ `E_POCKET_INVALID_RESULT` / `E_BOSS_INVALID_RESULT`；方向不对（`pocket` 没减少 / `boss` 没增加）→ `E_POCKET_NO_MATERIAL` / `E_BOSS_NO_MATERIAL`，返回前释放那个布尔结果。

**G5c（2026-12-14 追加，用户复核后要求补的）**：上面那道体积守门是**事后**判定——跑完布尔才说"结果不对"，说不出"轮廓开口"，根因一直敞着（`profileToFace` 只调 `makeFace`，从不问 wire 是否闭合）。补法是把闭合性挪到**前门**：`profileToFace` 先 `curveIsClosed` 再 `makeFace`，开口（含"近闭合"这一档，`makeFace` 会造出非法面）报 `E_PROFILE_OPEN`，文案给 `cad.wire(points, { closed: true })` 并说明 `as:'wire'` 的开放链是脊柱/路径。体积守门保留：它继续管前门管不到的三类（工具整体在体外、共面退化、自交轮廓）。对照其他 CAD——SolidWorks / Fusion 360 / FreeCAD / Onshape 都在草图或特征入口拒绝开放轮廓，没有一个是靠"事后量体积"发现的。

---

## §4 横切根因

五个现象背后是四条缺失的校验，它们各自能解释不止一处：

| # | 缺失的校验 | 今天的样子 | 显形处 |
|:--|:--|:--|:--|
| C1 | 形状参数的**未知键**校验 | 静态只读认识的字段、运行时直接 `switch`，多写的键被丢弃 | G4 |
| C2 | 位置参数的**槽位类型**校验 | `params` 只表名字与顺序，不标类型；对象能进数值槽 | G3 |
| C3 | 数值的 **finite 守门** | 只在少数几处手写 `Number.isFinite`；`NaN` 可直达内核 | G3（挂死） |
| C4 | 布尔 op 的**结果守门** | `cut`/`fuse` 只要没抛异常就算成功，不比对体积 | G5 |

G1 / G2 不属于这四条，它们是**语义模型**的问题：G1 是"`as:'wire'` 只实现了一半语义"，G2 是"选择器的数据模型把内部表示（接缝边）当成用户可指认的对象"。

这两条的共性值得记下来：**内部表示一旦泄漏到用户可见的判定里，就会长出假的约束**——G2 长出"先圆角后打孔"，G1 长出"开放脊柱只能用 `cad.wire`"。判断标准很简单：**用户能不能在我的报错里看到"接缝边""外环"这类只有实现者才关心的词**。

---

## §5 方案

### 5.1 G1：`as:'wire'` 支持开放链

在 `sketch/faces.ts` 的 `shapeFromGeoms` 里，`contours.length === 0` 且 `as === 'wire'` 时改走开放链分支：

```ts
const contours = extractContours(toFreeCadGeoms(geoms))
if (contours.length === 0) {
  if (as === 'wire') return openChainWire(geoms, plane)   // 新增
  throw new Error('E_SKETCHC_NO_CONTOUR: …（文案补：开放链请用 as:"wire"）')
}
```

`openChainWire` 的规则（三条，都是"不猜"）：

- 按**作者书写顺序**取边，不做排序、不做最近邻重排（顺序就是意图）；
- 首尾相接校验：相邻边端点距离 > 1e-6 时，报 `E_SKETCHC_DISJOINT`（文案给出断开的坐标），**不自动补线、不自动闭合**；
- 结果是一根 `wire`（`wireFromEdges`），`kind` 落在 `wire`，可被 `sweep` / `loft` 直接消费；拿它去 `extrude` 会得到开口面，是否允许由 `extrude` 自己的输入校验决定（本文不改 `extrude`）。

同时补的语义澄清（写进 `docs/sketch-contract.md`）：`as:'wire'` 的两条路径——闭合轮廓 → 外环；开放链 → 整条链。原来只有前者。

### 5.2 G2：选择器过滤接缝边与退化边

在 `api/selectors-to-refs.ts` 的 `edgeHandleToRef` 里，把"少于两张邻面"从**抛错**改成**跳过**，由上层判断"过滤后是否为空"：

```ts
if (faceOrdinals.length < 2) return undefined    // 接缝边 / 退化边：不可指认，跳过
```

调用侧（`expandEdgeSelectorRefs` 的结果汇总处）：

```ts
if (refs.length === 0) {
  throw new TopoRefError('E_SELECTOR_EMPTY', 'edge',
    `selector "${selector}" matched only seam/degenerate edges — a seam edge of a parametric ` +
    `surface has one adjacent face and cannot be filleted. Narrow the selector geometrically, ` +
    `or pass explicit edge refs (edgeRef / ordinal).`)
}
```

配套两条：

- **`E_TOPO_NOT_FOUND` 收窄**：只在"命名血缘真的缺项"时抛（role table 缺、经血缘回走仍找不到）；"选到了不可指认的边"不再借用这个码。
- **`|Z` 的语义不必改**：它仍然是"与 Z 平行"，只是不再把接缝边算作候选。用户写的 `|Z` 不变，孔后圆角直接可用，"先圆角后打孔"这条约束从文档里删掉。

验收要包含反向用例：**只剩接缝边时**必须报 `E_SELECTOR_EMPTY` 且文案含"seam"，不能让用户又回到猜的状态。

### 5.3 G3：槽位类型校验 + finite 守门

两道闸，缺一不可（第一道给人话，第二道给机器安全）。

**闸一：`resolveArgs` 之后按槽位类型校验。** `ArgSpec.params` 从 `string[]` 扩成 `(string | { name: string; type: 'shape' | 'number' | 'angle' | 'vec3' | 'object' })[]`（保持 `string` 兼容：纯字符串即"不校验"）。`rotate` 的声明改为：

```ts
const ROTATE_PARAMS = {
  name: 'rotate',
  params: [{ name: 'shape', type: 'shape' }, { name: 'angle', type: 'angle' }, { name: 'options', type: 'object' }],
  formClass: 'A' as FormClass,
}
```

`angle` 槽收到对象 → `E_ARGS_FORM: rotate: parameter 2 (angle) expects a number, got an object {"axis":…,"angle":30}. Write rotate(shape, 30, { axis: [0,0,1] })`。**文案必须给出正确写法**——这正是用户表格里自己写的那句期望。

**闸二：内核边界的 finite 守门。** 在 `defineOp` / `compatOp` 的统一入口（`sdk` 的 op 包装处）对每个 `number` / `angle` / `vec3` 实参做 `Number.isFinite`，任一不成立就 `err(validationError('E_ARGS_NOT_FINITE', …))`。理由不是洁癖：实测 `NaN` 进 OCCT 会挂死整个进程，**这条守门的收益是"报错"而不是"更准"**。

`angle` 槽默认按度（契约见 `docs/api-contract.md`），闸一只校验"是有限数"，单位换算仍由 op 自己做（`applyRadianWraps` 那条路不变）。

### 5.4 G4：字段别名归一 + 未知键拒绝 + 文案带修法

三层，按"先宽容、后严格、再解释"的顺序：

1. **别名归一**（宽容层）：对 `pattern` / `pattern` 同类的 `mode` 字段，接受 `mode` / `kind` / `type` 三种拼法（优先级 `mode > kind > type`，同时给多个且值不同 → `E_ARGS_CONFLICT`）。归一后 `{kind:'polar'}` 直接跑通。这条落在 `sketch/shapes.ts` 读取 `pattern.mode` 之前的一个 `pickMode(pattern)` 里，改动面只有一处。
2. **未知键拒绝**（严格层）：`pickMode` 之外，`pattern` 的其余键必须是 `{mode, count, center, step, rotate, x, y, overrides, z}` 的并集；多出来的报 `E_ARGS_UNKNOWN_KEY`，文案列出支持集合。静态侧（`metadata-extractor.ts:1093` 的递归比对）同步补"未知键即报错"，让错误在 `check` 阶段就出现，而不是等运行。
3. **文案带修法**（解释层）：`E_SKETCH_PATTERN_MODE` 的文案改成——`unknown pattern mode "X"; supported: linear | grid | polar`，若检测到用户写了别的键，追加 `you passed "kind"; this parameter is named "mode" (both are accepted)`。

第 3 层要制度化：见 §5.6 的错误文案规范。

### 5.5 G5：朝向规范化 + 体积守门

> 落地情况（2026-12-14）：**只做了体积守门**。朝向规范化的前提假设被实测推翻，见 §3.5 末尾的验证结论；本条第一段保留为「当时为什么这么想」的记录，不要照它实现。

**朝向规范化**放在 `profileToFace`：

```ts
const face = kernel.makeFace(wire)
const n = faceNormalAt(kernel, face)
return ok(dot(n, targetNormal) < 0 ? kernel.reverseShape(face) : face)
```

（`reverseShape` 与 `getVolume` 都是 L1 契约现有方法：`brep/engine/primitives.ts:549` / `:555`。）

`profileToFace` 的签名要多收一个 `targetNormal`（三处调用：`pocket` / `boss` / `drill` 的轮廓面）。原则：**工具实体的方向只由调用者给的 `depth` 与目标面法向决定，与轮廓绕向无关**——绕向是书写习惯，不是设计意图。

**体积守门**放在布尔结果返回前：

```ts
const before = kernel.getVolume(s)
const after = kernel.getVolume(result)
if (Math.abs(after - before) <= 1e-9 * Math.max(before, 1)) {
  return err(validationError('E_POCKET_NO_MATERIAL',
    `pocket removed no material (V=${before}). The profile may be outside the material, or depth=${depth} too shallow.`))
}
```

适用范围（意图明确要改变材料量的 op）：`pocket` / `boss` / `hole` / `drill`。**不**适用于 `union` / `cut` 的通用形式（两个相同实体求并，体积本来就不变，那是合法结果）。

### 5.6 错误文案规范（跨方案）

本轮五处里有三处的痛点其实在文案：`E_SKETCH_PATTERN_MODE`（不说怎么改）、`E_TOPO_NOT_FOUND`（把内部表示念出来）、`E_ARGS_FORM`（该报没报）。定一条规则并加门禁：

**规则**：所有面向 `.fai.js` 作者的错误，必须包含三段——`E_*` 码、一句"发生了什么"、一句"怎么改"（含可直接抄的写法或合法取值集合）。禁止把内部量（`"undefined"`、`"edge has 1 adjacent face(s)"`）当作解释。

**门禁**：新增测试 `test/lang/error-message-shape.test.ts`，遍历 `packages/core/src` 里注册的错误码，断言其模板至少包含码名 + `write`/`use`/`try`/`pass`/`supported`/`改成`/`请` 之一；对新错误码强制。老错误码进白名单，按本文 G1–G5 顺手清掉五条。

---

## §6 验收

每条都给 CLI 探针（`& "C:\Program Files\nodejs\node.exe" .\node_modules\tsx\dist\cli.mjs packages/core/scripts/faijs-cli.ts run <file> --out <stl>`）与期望行为：

| # | 探针 | 期望 |
|:--|:--|:--|
| G1 | `beginSketch('XZ',{as:'wire'}).moveTo([0,0]).lineTo([100,0]).lineTo([100,60]).build()` | 得到一根 2 段 `wire`；`kind === 'wire'`；不再 `E_SKETCHC_NO_CONTOUR`。断开链（`lineTo([100,0])` 后再 `moveTo`）报 `E_SKETCHC_DISJOINT` 且文案给断点坐标 |
| G2 | `subtract(box(40,40,10), cylinder(4,30))` 后 `fillet({edges:'|Z', radius:2})` | 成功，圆角落在四条竖外棱；无需调整建模顺序。另测"只有孔"的中间体（无外竖棱）→ `E_SELECTOR_EMPTY` 且文案含 `seam` |
| G3 | `rotate(p, {axis:[0,0,1], angle:30})` | 立即 `E_ARGS_FORM`，文案含 `rotate(shape, 30, { axis: … })`；**30 秒内返回**（防止再挂死） |
| G3b | `rotate(p, 30, {axis:[0,0,1]})` | 与改造前完全一致（回归） |
| G4 | `cad.circle(5).pattern({kind:'polar', count:6})` | 6 个实例，与 `mode:'polar'` 结果逐字节一致；`{mode:'polar', kind:'grid'}` → `E_ARGS_CONFLICT`；`{mode:'polar', count:6, foo:1}` → `E_ARGS_UNKNOWN_KEY` |
| G5 | `pocket(box, {profile: 反向绕向的 wire, depth: 5})`（以及正向绕向同一脚本） | 两者**结果体积相同**且都 < 原体积；完全打在材料外时 → `E_POCKET_NO_MATERIAL`，不再静默成功 |

测试层：

- G1：`sketch/test/open-chain-wire.test.ts`（开放链、断开链、闭合链 + `as:'wire'` 三条）。
- G2：`test/api/selectors-seam.test.ts`（接缝边跳过、全接缝 `E_SELECTOR_EMPTY`、`E_TOPO_NOT_FOUND` 只在线血缺失时出现）。
- G3：`test/api/args-slot-types.test.ts`（每个 `type` 槽各一例错型 + 一条 finite 用例；断言"不进入内核"用 spy）。
- G4：`test/sketch/pattern-mode-alias.test.ts`（三种拼法等价、冲突、未知键）。
- G5：`test/api/pocket-orientation.test.ts`（两向绕向同体积）+ `pocket-empty` 用例。
- 文案规范：`test/lang/error-message-shape.test.ts`（§5.6 门禁）。
- 五条探针同时进 `docs/op-index.zh.md` §11 的"已修复"回落清单：§11 那张表在 Q5 之后应只剩**真正无法消除**的限制。

---

## §7 工作包

| 包 | 内容 | 依赖 | 出口 |
|:--|:--|:--|:--|
| Q0 | 错误文案规范（§5.6）：规则 + 门禁测试 + 五条错误码的文案重写 | 无（先做，后面各包直接受益） | 门禁绿；五条文案都含"怎么改" |
| Q1 | G3 双闸（§5.3）：`ArgSpec` 槽位类型 + 内核边界 finite 守门 | 无（**优先级最高**：挂死不可接受） | G3 立即报错、G3b 回归一致 |
| Q2 | G5（§5.5）：**先做朝向假设的双向验证**，根因确认后再落 `profileToFace` 收 `targetNormal` + 体积守门 | 无 | G5 两向同体积；空切报错 |
| Q3 | G2（§5.2）：接缝边跳过 + `E_SELECTOR_EMPTY` + 收窄 `E_TOPO_NOT_FOUND` | Q0（文案） | G2 孔后圆角可用 |
| Q4 | G4（§5.4）：`pickMode` 别名 + 未知键拒绝（运行时 + 静态） | Q0 | 三种拼法等价；未知键报错 |
| Q5 | G1（§5.1）：开放链 `openChainWire` + `sketch-contract.md` 语义澄清 + 清理 `op-index` §11 的对应行 | 无（可并行，但和 Q4 都动 `sketch/`，建议串行） | 金样例③跑通 |

顺序建议 **Q1 → Q0 → Q5 → Q3 → Q2 → Q4**：先消灭挂死，再让所有报错会说人话，然后补能力缺口，最后处理两个"选错/不生效"型问题（它们的用户感知最弱）。

---

## §8 风险

| 风险 | 影响 | 缓解 |
|:--|:--|:--|
| 槽位类型校验误伤合法用法（有些 op 的数值槽真能吃对象，如 `{value, unit}`） | 既有脚本报错 | `type` 缺省为"不校验"（`params: string[]` 保持可用），只给你明确声明的 op 加持；先只改 `rotate` 一个，跑全量测试再推 |
| finite 守门放在 op 入口增加开销 | 大批量调用变慢 | 只对声明了 `number/angle/vec3` 的槽做 `Number.isFinite`，是常数级；性能敏感路径用现有基准对比 |
| 接缝边跳过导致"用户真的想选接缝边"无法表达 | 能力缺口 | 极少见（接缝边圆角本身无几何意义）；若真有需求，留 `rawEdges` 高级入口，不进默认选择器 |
| 未知键拒绝破坏第三方库传入的超集对象 | 下游报错 | 只对**形状参数对象**（`pattern` 等）拒未知键，不对 `options` 泛拒；规则写进 `docs/api-contract.md` |
| 体积守门误报（`depth` 小于容差但确实切了极薄一层） | 合法极薄切被拒 | 容差用相对值 `1e-9·V`；真需要极薄切时提示改用 `cut` 通用形式 |
| 开放链 `wire` 的 `kind` 与既有 `curve` 断言冲突 | 与 2026-12-14 消费语义方案（`getShapeKind`）交叉 | 按那份方案的 §5.2 走：`wire` 是目标态，`curve` 退役；两方案同一提交窗口内合入时先落 kind 扩容 |

---

## §9 边界（明确不做）

- 不把 `|Z` 改成语义更窄的选择器（如"只要凸竖棱"）：选择器的语义应当稳定，问题在候选集不该含接缝边。
- 不在 `rotate` 里"猜"对象形态（`{axis, angle}` 自动拆包）：那是把歧义合法化；正确做法是报错并给出正确写法。
- 不自动闭合开放链：脊柱/导轨多一段边是几何错误，比报错更难查。
- 不对 `cut` / `union` 的通用形式加体积守门：同体积可能是合法结果。
- 不为 `pocket` 增加"自动判断轮廓在不在材料内"的预检：体积守门已经能给准确的失败，预检只会引入一套新的几何猜测。

---

## §10 落地时要同步改的文档（与代码同一提交）

| 文档 | 改动 |
|:--|:--|
| `docs/op-index.zh.md` + `docs/op-index.md` | §11 tripwire 表：删掉 G2/G3/G4/G5 四行，G1 从"跑不通"改成"开放链写法示例"；§4 圆角节删掉"先圆角后打孔" |
| `docs/sketch-contract.md` | `as:'wire'` 的两条路径（闭合 → 外环；开放 → 整条链）；`pattern` 的 `mode` 别名与未知键规则 |
| `docs/api-contract.md` + `.zh.md` | 槽位类型与 finite 守门（错误码 `E_ARGS_FORM` / `E_ARGS_NOT_FINITE`）；`pattern` 未知键 `E_ARGS_UNKNOWN_KEY`；pocket/boss 的体积守门；错误文案三段规范 |
| `docs/language-design.md` + `.zh.md` | 未知键即错误；同名概念的多拼法归一（`mode`/`kind`/`type`）属于语言层宽容度，不是 op 特例 |