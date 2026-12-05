# 2026-12-05 faijs 剩余改进：设计与开发方案（v2，可交付第三方）

> 读者：**第三方实施者**（不读本仓历史、不参与过讨论）。本文给到「改哪、改成什么样、
> 用哪条脚本验、期望值是多少」；不写给第三方看内部沿革。落码结果回写 §9。
>
> v1 已随 `d6eddee4` 提交；**v2 起文档不单独提交**，随第一个工作包（P6）的代码一起落。

---

## §0 用户原话（逐字，两轮）

> 第 5 条 测量主动给， 这句话的意思是，建模的时候只需要负责建模呀，不需要考虑测量问题，不要写测量语句。
> 线上提示词完全屏蔽测量相关的api文档。
>
> 其它待处理问题，请写一份详细的设计和开发方案。

> 文档faijs/docs/plans/2026-12-05-remaining-improvements-design.md可以无歧义交给第三方实施吗？每个功能点，都写了使用场景、测试案例吗？

> 全局记住：写文档不单独提交，因为文档需要反复修改和审核的呀。

---

## §0.5 交付约定（第三方开工前必须遵守）

| 项 | 约定 |
|:--|:--|
| 环境 | Windows + PowerShell 7；`npx` / `node` 已装；**不 pip、不建 venv、不装新软件** |
| 单元 | 长度 mm；角度**脚本面用度**（`DEGREE` 常量），库内弧度 |
| 生成物 | `packages/core/src/api/generated/**`、`lang/symbol-table.generated.ts` **禁手改**，只跑生成命令 |
| 提交 | **一个工作包一个 commit**；commit 前 `git pull --rebase gitcode main`；推送 `git push gitcode main`（pre-push typecheck hook 会失败，先手动 `npx tsc --noEmit` 再 `--no-verify`） |
| 禁用 | `git stash`（任何形式）；未审核的提示词改动提交 |
| 文档 | 文档改动**不单独提交**，随对应功能点代码一起提交 |
| 测试 | `npx vitest run <file> --maxWorkers=1`；**禁** `--reporter=basic`（vitest 4 会失败）；本机 8 GB，**重型用例逐文件跑** |
| 判据 | 一律「与实测值比」，不写「比上一版算法好」；容差见各包 |

---

## §1 范围

覆盖上一轮盘点中**未完成 / 部分完成**的 7 个工作包（P1–P7）。
F7（草图图元级阵列 + `sites[]`）、F8（选择器双内核 S1–S8）**已完成**，不在范围内，
只作为已在位的能力被引用。

**明确不做**（不要顺手加）：脚本面测量/校验出口、特征树导出、函数/循环/任意代码、
smlib 逐边 chamfer、smlib 布尔共面合并差异。

---

## §2 原则（约束设计取舍）

1. **建模只负责建模**：脚本不写 `cad.volume/area/faceCount/...`；体积、面数、闭合性由程序算。
2. **线上提示词完全屏蔽测量 API 文档**：AI 看不到，而不是「被告知别用」。
3. **不猜值**：能算的算（字面量折叠），算不出的标 `dynamic` 并 warning，不编数。
4. **不静默**：文件名变化、几何没变化、终端被忽略，都必须打印。
5. **双内核同口径**：occt / smlib 的产物用同一组可观测事实（体积、面数、边数、包围盒、`shapeType`、`isSolid`）对齐。

---

## §3 现状事实（实测，实施时可直接当基线）

### 3.1 阵列：脚本面已双内核，缺的只有 `gridPattern`

| 调用 | occt 实测 | smlib 实测 | 备注 |
|:--|:--|:--|:--|
| `linearPattern(box10³,[1,0,0],3,20)` | V=3000，18 面/36 边，bb 0…50 | V=3000，18 面/36 边，bb −2e-5…50 | 可用 |
| `circularPattern(box4×4×10,[0,0,1],3,120,[20,0,0])` | V=480，18 面/36 边 | V=480，18 面/36 边 | 可用 |
| `rectangularPattern(box4³,{2×2,10})` | V=256，24 面/48 边，bb 14³ | V=256，24 面/48 边 | 可用 |
| `gridPattern(box10³,[1,0,0],[0,1,0],2,2,15,15)` | V=4000，24 面/48 边，`shapeType=compound`，`isSolid=false`，bb 25×25×10 | `E_OP_FAILED: [smlib-kernel] gridPattern: not implemented in P1` | **缺口** |

原因：脚本面这四个算子在 `api/api-namespace.ts:264` 起被手写覆盖
（`api/pattern.ts#linearPattern`、`api/replicate.ts#circularPattern/gridPattern/rectangularPattern`），
手写版走 `kernel.*` 桥、**不声明 `engines`**；会挡引擎的是 `api/surface/arg-spec.ts:1957/1965/…`
给**生成版 L1 导出**写的 `engines: ['occt']`。

`gridPattern` 的脚本面实现（`api/replicate.ts:285`）把 `kernel.gridPattern(...)` 的返回值**直接当结果**，
不再 fuse——所以内核必须回「含全部副本的**单个 compound 句柄**」。

### 3.2 名册（`node-host/measure-roster.ts`）

字段：`name / size / vertexCount / faceCount? / edgeCount? / solid? / shapeType? / source`。
**缺** `volume`、闭合性；文本 `formatMeasurementRoster` 只打 `name W×D×H/Nv`。

### 3.3 内核能力（两内核都有）

`primitives.ts:529 isValid`、`:521 getVolume`、`:445 isSolid`、`:447 subShapeCount`、`:453 shapeType`。
smlib 的 `isValid` 实现就是 `isSolid`（manifold 判定，`smlibKernel.ts:1555`）。

### 3.4 `check`

`runtime.ts#check` 只做语法 + 引用 + 量纲警告；语句元数据里**已有**
`positional: HostArg[]` 与 `args: Record<string, HostArg>`（`statement-summary.ts:53-58`），
`HostArg = JsonValue | HostRef`，`HostRef.kind ∈ {var-ref, param-ref, call-ref, expr-ref}`
（`lang/host-arg.ts:95-99`）。→ **数实例不需要新解析器**，只需一个深走折叠函数。

### 3.5 `--out`

`cli.ts:774-783`：多终端时写 `${outPath}_${i}_${name}.${ext}`（即 `x.stl_0_part.stl`），
**不打印任何改名提示**。

### 3.6 线上手册裁剪（drawing 仓）

`server/faijs_manual.py`：按 `GROUPS_BASE` 分组 + `COMMON_OPS` 算子白名单裁；
`COMMON_OPS` 点名了 `isValid/area/volume/centerOfMass`（第 88 行起）；
`Generated Script-Face Ops` 组里还带 `inspectMassProps / bounds3D / faceCount / edgeCount / isSolid`
（实测 markdown 行 2038/2047/2065/2074/2079/2147）。

---

## §4 工作包

每个包统一五节：**使用场景 → 设计（接口/契约/文案） → 落点 → 测试案例 → 风险**。

---

### P1 smlib `gridPattern` + 阵列声明收口 + 双内核阵列验收

#### P1.1 使用场景

- **谁**：写图纸建模脚本的人（或 AI）；在 smlib 引擎上建「同一零件按两方向阵列」的板件（如 4 个安装孔、2×3 凸台）。
- **改前**：`cad.gridPattern(...)` 在 smlib 上直接失败：`E_OP_FAILED: [smlib-kernel] gridPattern: not implemented in P1`；
  L1 导出与手册仍写 `[OCCT only]`，使用者以为 smlib 不支持任何阵列。
- **改后**：四个阵列在 smlib 上与 occt 同体积、同面边数、同包围盒；`gridPattern` 返回 compound（与 occt 同形）。

#### P1.2 设计

1. **`smlibKernel.ts#gridPattern`** 语义（与 `primitives.ts:257` 契约一致）：
   - 入参：`shape, directionX, directionY, spacingX, spacingY, countX, countY`；
   - 生成 `countX*countY` 个副本：`primitives.translate(shape, ix*spacingX*dx + iy*spacingY*dy, …)`；
   - **返回单个 compound 句柄**：`newCompound(copies)`（smlibKernel 内已有该构造，`healSolid` 在用）；
   - **返回 compound，不 fuse**：occt 的 gridPattern 返回的就是 compound（实测 `shapeType=compound`、
     `isSolid=false`、24 面/48 边），smlib 必须同形，否则 `cad.isSolid`/名册 `solid`/导出形态都会分叉；
   - 退化输入：`countX<1 || countY<1` → 抛 `Error('[smlib-kernel] gridPattern: countX/countY must be >= 1')`。
2. **`linearPattern` / `circularPattern` 句柄归属**：返回数组**只含本次新造的副本句柄，不含入参句柄**
   （当前 smlib 实现把 `shape` 放在 `[0]`，而 `api/pattern.ts` / `api/replicate.ts` 会释放返回数组的每一项）。
   做法：副本一律 `primitives.translate/copy` 生成；`i=0` 的副本也用 copy，不复用原句柄。
   实测依据：现有实现在 smlib 上「阵列后 `cad.volume(base)` 仍可用」，说明释放是引用计数/延迟的；
   本项是**把语义写死、并加回归**，不改调用方行为。
3. **声明收口**：`api/surface/arg-spec.ts` 四条 pattern 的 `engines: ['occt']` → `['occt','smlib']`；
   跑 `npm run gen:surface` + `npx tsx packages/core/scripts/gen-symbol-table.ts`；
   手册里四条的 `[OCCT only]` 标记随之消失（生成物自带）。
4. **不改**：`rectangularPattern` 的实现（已是纯 JS `translate+fuseAll`）；`mirrorJoin`。

#### P1.3 落点

- `packages/core/src/smlib-kernel/smlibKernel.ts`（`gridPattern` 实现；`linearPattern`/`circularPattern` 的副本构造）
- `packages/core/src/api/surface/arg-spec.ts`（四行 `engines`）
- 生成物：`api/generated/operations.ts`、`api/generated/script-face-manifest.ts`、`lang/symbol-table.generated.ts`
- 新测试：`packages/core/test/api/dual-kernel-pattern-acceptance.test.ts`

#### P1.4 测试案例

测试装配照 `test/api/dual-kernel-selector-acceptance.test.ts`（`__resetEngineRegistriesForTests()`
+ `registerSmlibBrepEngine()` / `registerOcctBrepEngine()` + `new CadRuntime(hostPorts(),'brep',{cad:createApiNamespaceWithEditorOps()})`）。
体积取 `result.brepSolids.get(part)` 的 `kernel.getVolume`；面/边数取 `kernel.subShapeCount`；
包围盒取 `kernel.getBoundingBox`。容差：体积相对 **1e-6**，包围盒 **1e-3 mm**。

| # | 脚本（逐行） | 期望（两内核同值） | 文件 |
|:--|:--|:--|:--|
| P1-1 | `let base = cad.box({width:10,depth:10,height:10})`<br>`let arr = cad.linearPattern(base,[1,0,0],3,20)`<br>`arr.keep()` | V=3000；18 面/36 边；bb `[0,0,0]–[50,10,10]` | 同上 |
| P1-2 | 同上，换 smlib 引擎 | 同 P1-1 | 同上 |
| P1-3 | `let base = cad.box({width:4,depth:4,height:10})`<br>`let arr = cad.circularPattern(base,[0,0,1],3,120,[20,0,0])`<br>`arr.keep()` | V=480；18 面/36 边；bb x 0…33.4641、y −19.3205…17.3205、z 0…10 | 同上 |
| P1-4 | 同上，smlib | 同 P1-3 | 同上 |
| P1-5 | `let base = cad.box({width:4,depth:4,height:4})`<br>`let arr = cad.rectangularPattern(base,{xDir:[1,0,0],xCount:2,xSpacing:10,yDir:[0,1,0],yCount:2,ySpacing:10})`<br>`arr.keep()` | V=256；24 面/48 边；bb 14×14×4 | 同上 |
| P1-6 | 同上，smlib | 同 P1-5 | 同上 |
| P1-7 | `let base = cad.box({width:10,depth:10,height:10})`<br>`let g = cad.gridPattern(base,[1,0,0],[0,1,0],2,2,15,15)`<br>`g.keep()`（occt） | V=4000；24 面/48 边；`shapeType='compound'`；`isSolid=false`；bb 25×25×10 | 同上 |
| P1-8 | 同上，smlib（本包新增能力） | 同 P1-7（`shapeType` 必须是 `compound`） | 同上 |
| P1-9 | 阵列后**输入仍可用**：P1-1 脚本尾部追加 `let moved = cad.translate(base,[0,0,5])`<br>`moved.keep()` | 两内核都不报 `E_BAD_HANDLE`；`moved` 的 bb z = 5…15 | 同上 |
| P1-10 | `replica` 角色表：P1-7 后读 `result.naming.get(asPartName('g')).roleTable.get('s2')`（键类型 `StmtId`，串形） | smlib 与 occt 都存在至少一个以 `replica[0_0]/` 开头的 role 键；线性阵列对应 `replica[0]/` | 同上 |

**失败判据**：任一项出现「smlib 有值、occt 无值」或反之，除 `shapeType` 明确要求相等外，一律算回归。

#### P1.5 风险

- smlib compound 的 `subShapeHashes`/`getSubShapes` 若无 `replica` 身份，P1-10 会红 → 先跑 P1-10 再加实现（顺序固定）。
- smlib `newCompound` 的实现若要求 kids 非空，`countX*countY=1` 时要回退 `copy(shape)`（单副本也要 compound 与否，**按 occt 实测**：单副本 grid 实测未测，实施时先测一次并写进 §9）。

---

### P2 草图链式 builder（多语句链，一句一个节点）

#### P2.1 使用场景

- **谁**：写建模脚本的人/AI；画一个带 4 个孔和 1 个长圆槽的板面轮廓。
- **改前**（实测的写法）：`cad.sketch({ shapes: [ {kind:'rect',…}, {kind:'circle',…}, … ] })` 一个语句塞全部图元，
  UI 只能看到 1 个节点；要算孔位就得先写一堆坐标变量（`x0/y0/x1/y1`），变量名与数值容易错位。
- **改后**：
  ```js
  let sk = cad.beginSketch('XY')
  sk.rect({ w: 60, d: 40 })
  sk.circle({ r: 3, cx: 22, cy: -14 })
  sk.circle({ r: 3, cx: 38, cy: -14 })
  sk.slot({ w: 12, d: 6, cx: 0, cy: 30, angle: 90 })
  let face = sk.build()
  let part = cad.extrude(face, { amount: 10 })
  ```
  每条语句 = 一个可命名的节点（`callee=rect/circle/slot`，`receiver=sk`），UI 据此建树。

#### P2.2 设计

1. **入口必须是普通库函数，不能是 `defineOp`。**
   事实：`cad.sketch` 是**单对象入参**的 defineOp（`sketch/op.ts:228`），内部第一句
   `assertSketchParams(params)` 就要求 `shapes`/`geoms` 二选一且非空（否则 `E_SKETCHC_NO_GEOMS`）。
   因此**不存在**「`cad.sketch()` 零参返回 builder」这种重载；builder 入口按仓内既有惯例
   （`useMeshChain` / `setBooleanOperandValidation` 就是「普通库函数，非 defineOp」）新增：
   `cad.beginSketch(plane?)` → `SketchBuilder`。
   *（名字若用户另定，只改这一个导出名与文档，不动语义。）*
2. **方法名 = `shapes[].kind`（逐字）**，参数是该 kind 的对象字面量去掉 `kind`：
   `rect / roundedRect / circle / ellipse / polygon / slot / trapezoid / line / polyline / arc / bspline / point / close`。
   无第二套命名表；新增 kind 时 builder 不加方法就不能用（由类型与运行期白名单共同约束）。
3. **`pattern` 不做成方法**：实例排布写在条目里
   （`sk.circle({ r:3, cx:22, cy:-14, pattern:{ mode:'grid', x:{count:2,spacing:16}, y:{count:2,spacing:16} } })`），
   理由：`.pattern()` 会引入「作用于哪一条」的隐式位置语义，与「不猜」冲突。
4. **等价性（硬约束）**：`sk.build({ as? })` 与 `cad.sketch({ plane, shapes:[按语句顺序累积] , as })`
   必须**逐字节等价**（同一 `sketchFaces` 调用、同一 `expandShapes`、同一 `anglesToRadians`）。
   实现方式：builder 只累积 `SketchShape[]`，`build()` 内部走 `expandShapes → sketchFaces`，
   不复制求解逻辑。
5. **`build()` 是 async**（与 `sketch` 一致，`@async true`）；返回 `Shape`（默认 `as:'face'`，`as:'wire'` 交外环）。
6. **builder 不是 Shape**：`build()` 之前把它传给任何几何 op（如 `cad.extrude(sk,…)`）必须报
   `E_SKETCH_BUILDER_UNBUILT`，文案：`sketch builder has no geometry yet — call sk.build() first`。
   判定只加在「几何入参解析」的一个入口（`brepHandleOf` 系列之上），不散落。
7. **`check` 期的能力边界（写进文档，防第三方误期）**：`sk.rect(...)` 是**成员调用**，
   `check` 只能看到 `callee='rect'`、`receiver='sk'`（`runtime.ts#check` 的 `calls[]` 形态），
   **看不到参数**；因此量纲/必填/取值只能**执行期**由 builder 校验。
   `check` 也不会因未知成员而报错（D11 守卫跳过实例方法）。
   量纲仍走同一份 `sketch/dim-spec.ts` 的 per-kind 字段规格，裸数字仍 warning。
8. **树的义务**：builder **不产出任何树结构字段**；UI 用「同一 `receiver` 变量的连续语句」建兄弟节点，
   `build()` 是父节点。这条只写进契约文档，不写代码。
9. **错误码**（新增四个，实测为准）：
   - `E_SKETCH_BUILDER_EMPTY`（`build()` 时 shapes 为空——**不复用** `E_SKETCHC_NO_GEOMS`：
     那个码的文案是「sketch requires at least one geometry」，指向的是对象式入口，用户会找错地方）；
   - `E_SKETCH_BUILDER_BUILT`（`build()` 之后再添图元）；
   - `E_SKETCH_BUILDER_UNKNOWN`（未知方法名，动态调用不许落成 `undefined is not a function`）；
   - `E_SKETCH_BUILDER_UNBUILT`（builder 直接进几何 op = 错误；从未 build 就结束 = **警告**）。
   `sk.rect({})` 缺必填 → 仍由 `shapes[]` 既有校验报 `E_SKETCHC_BAD_SHAPE`。
10. **`build()` 幂等**：调第二次按同一批图元再构一次（不锁死、不重复消费）。
11. **`mode` 不改写**：本文初稿写「闭合图元默认 `'s'`、画笔默认 `'c'`」是**错的**——
    `'s'` 是*挖孔*，套在唯一外框上直接 `E_SKETCHC_SUBTRACT_NOT_CONTAINED`（实测）；
    画笔闭合链由 `.close()` 自然成外环。builder 只透传参数，缺省沿用 `'a'`。

#### P2.3 落点

- 新文件 `packages/core/src/sketch/builder.ts`（`SketchBuilder` + `beginSketch`）
- `packages/core/src/api/api-namespace.ts`（把 `beginSketch` 挂进 `cad`，位置紧跟 `sketch`）
- `packages/core/src/lang/symbol-table` 生成物（跑 `gen-symbol-table.ts`；`beginSketch` 按「普通库函数」收录）
- `packages/core/src/api/surface/arg-spec.ts`（登记 `beginSketch` 为非 op 的脚本面函数，`kind:'skip'`）
- `docs/sketch-contract.md` 增「§3.x 链式 builder（与对象式等价）」
- 新测试：`packages/core/test/sketch/sketch-builder.test.ts`

#### P2.4 测试案例

| # | 输入 | 期望 | 文件 |
|:--|:--|:--|:--|
| P2-1 | 对象式：`cad.sketch({plane:'XY', shapes:[rect(w60,d40), circle(r3,cx22,cy-14), circle(r3,cx38,cy-14)]})`<br>链式：P2.1 示例去掉 slot | 两者 `cad.area` 差 ≤1e-6；包围盒逐轴差 ≤1e-9；`faceCount` 相等 | `sketch-builder.test.ts` |
| P2-2 | 只 `rect({w:60,d:40})` + `build()` | `cad.area(face)` = 2400 ±1e-6（实测 2400） | 同上 |
| P2-3 | `rect(60×40)` + `circle(r3)` ×2 | 与对象式 `cad.sketch({shapes})` **面积逐字相等**（实测两者都是 2400：多孔在既有 sketch 里落成 compound，不是单面减孔——**不是** 2343.4513） | 同上 |
| P2-4 | `rect(60×40)` + 1 条 circle 带 `pattern:{mode:'grid',x:{count:2,spacing:16},y:{count:2,spacing:16}}` | 与对象式面积相等；`check` 的 `instances` = `[{rect×1},{circle×4}]`（P3 已接） | 同上 |
| P2-5 | 逐 kind 冒烟：13 个方法各调一次（`line/polyline/arc/close` 组合成一个闭合轮廓） | 不抛错；`build()` 后 `faceCount===1` | 同上 |
| P2-6 | `cad.beginSketch({plane:'XY'})` 直接 `build()` | 抛 `E_SKETCH_BUILDER_EMPTY` | 同上 |
| P2-7 | `let sk = cad.beginSketch({plane:'XY'})` 后 `cad.extrude(sk,{amount:10})` | 抛 `E_SKETCH_BUILDER_UNBUILT`（文案逐字见 P2.2-6，由 `define-op` 的几何入参入口统一挡） | 同上 |
| P2-8 | `sk.build()` 调两次 | 两次都成功、`area` 相等（幂等，不重复消费） | 同上 |
| P2-9 | 单语句链：`cad.beginSketch({plane:'XY'}).rect({w:60,d:40}).build()` | 能执行，但**元数据只报第一个调用**——`check`/`plan` 看不到后续调用，故契约要求「一条语句一次调用」 | 同上 + `runtime.check` |

#### P2.5 风险

- `beginSketch` 若被登记成 op 会重新踩「零参 → `E_SKETCHC_NO_GEOMS`」的坑；落点里已明确 `kind:'skip'`。
- builder 若复制求解逻辑，等价性测试会红；实现必须复用 `expandShapes`/`sketchFaces`。
- `sk.rect()` 参数校验若绕过 `dim-spec`，裸数字 warning 会消失 → 测试补一条 `sk.rect({w:60,d:40})`
  的 `check` 仍产出 `E_DIM_BARE_NUMBER` 警告（warn 级）。

---

### P3 `check` 期实例计数 + 动态 `count` 警告

#### P3.1 使用场景

- **谁**：生成脚本前的 AI / 人；要在 `run` 之前知道「这批孔是不是 4 个」，并与图纸的 `count` 对账。
- **改前**：`check` 只回语法与量纲；实例数要等 `run` 完看名册，错误发现晚一步。
- **改后**：`faijs check x.fai.js` 直接多打一行 `plan: rect×1, circle×4, slot×1`；
  动态数量给一条 warning，不编数。

#### P3.2 设计

1. **纯函数** `lang/plan-instances.ts`：
   ```ts
   export function planInstances(lines: readonly StatementSummary[]): PlanInstance[]
   export interface PlanInstance { shapeId: StmtId; kind: string; count: number; dynamic?: true }
   ```
   折叠规则（白名单，**只做这些**）：
   - 只看 `callee==='sketch'`（对象式，`args.shapes`）与 builder 方法调用（P2 之后，按 `receiver` 归并到该 builder）；
   - 深走 `HostArg`：遇到 `HostRef`（`kind ∈ HOST_REF_KINDS`，`lang/host-arg.ts:98`）→ 该条目 `dynamic:true`，**不填 count**；
   - 条目的 `pattern`（字段形状以 `sketch/shapes.ts#planInstances` 为准）：`mode='linear'|'polar'` → `count`；
     `mode='grid'` → `x.count*y.count`；`sites` → 位置表长度；任一因子是 `HostRef` → `dynamic`；
   - `overrides`（**列表** `[{index,skip}]`，不是 map）里 `skip:true` 的字面量条目从总数里扣
     （`count = 乘积 − skip 数`），`skip` 是 `HostRef` → `dynamic`；
   - 非 `sketch` 的语句一律不看。
2. **`CheckResult` 追加**（`runtime.ts:120`）：
   ```ts
   instances?: PlanInstance[]
   ```
   不影响既有字段；`ok` 语义不变。
3. **warning**：`W_PATTERN_COUNT_DYNAMIC`，文案
   `instance count is dynamic (sketch line N: pattern count comes from a variable) — check cannot count it`。
   进 `warnings[]`，`ok` 仍 `true`。
4. **CLI**（`cli.ts#cliCheck`）：在既有输出后追加一行（`instances` 非空才打）：
   `plan: rect×1, circle×4`（顺序 = 语句顺序；`dynamic` 条目打成 `circle×?`）。
5. **不做**：不做表达式求值（`count: 2*2` → dynamic）；不做跨文件常量解析。

#### P3.3 落点

- 新文件 `packages/core/src/lang/plan-instances.ts`
- `packages/core/src/cad-runtime/runtime.ts`（`CheckResult.instances`、`check()` 里填）
- `packages/core/src/node-host/cli.ts`（`CliCheckResult` + 打印）
- 新测试：`packages/core/test/lang/plan-instances.test.ts`、`packages/core/test/node-host/cli-check-plan.test.ts`

#### P3.4 测试案例

| # | 脚本 | 期望 | 文件 |
|:--|:--|:--|:--|
| P3-1 | `let p = cad.sketch({shapes:[{kind:'rect',w:60,d:40},{kind:'circle',r:3,cx:22,cy:-14,pattern:{mode:'grid',x:{count:2,spacing:16},y:{count:2,spacing:16}}}]})` | `instances = [{kind:'rect',count:1},{kind:'circle',count:4}]`；CLI 打 `plan: rect×1, circle×4` | 两个文件 |
| P3-2 | 同上，`overrides:[{index:0,skip:true}]` | `circle×3` | 同上 |
| P3-3 | `let n = 4` + `pattern:{mode:'linear',count:n,spacing:20}` | `circle` 项 `dynamic:true`、无 `count`；`warnings` 含 `W_PATTERN_COUNT_DYNAMIC`；CLI 打 `circle×?` | 同上 |
| P3-4 | `let s = {kind:'circle',r:3}` + `shapes:[s]` | 该条目 `dynamic:true`（引用变量不算字面量） | 同上 |
| P3-5 | P3-1 的脚本 `faijs check` | 退出码 0；stdout 含 `plan:` 行；无 `W_` 警告 | `cli-check-plan.test.ts` |

#### P3.5 风险

- `args.shapes` 若是 `HostRef`（整体是变量）→ `dynamic`，别试图求值。
- 输出进 stdout 需保持**只追加**，不改既有行（宿主已有解析）。

---

### P4 倒角 / 圆角「生效量」（程序侧，不进脚本面）

#### P4.1 使用场景

- **谁**：跑 `faijs run` 的人 / 上层流水线；要发现「选了边、其实什么也没倒」的静默错误
  （选择器写错、边集为空、重复倒同一条边）。
- **改前**：`chamfer` 选错边也返回成功，只有肉眼看模型才发现。
- **改后**：`run` 末尾多打一行 `ops: chamfer 8 edges -12.35 mm³`；
  完全没变化时给 `W_OP_NO_EFFECT`，不阻断。

#### P4.2 设计

1. **收集器**：`api/internal/op-effect.ts`
   ```ts
   export interface OpEffect {
     stmtId: string
     callee: 'chamfer' | 'fillet'
     requestedEdges: number
     volumeDelta: number   // 前 − 后（正数 = 被削去）
     faceDelta: number     // 后 − 前
   }
   export function recordOpEffect(e: OpEffect): void
   ```
   收集器按「当前执行」隔离（`runtime-state` 里已有 `getCurrentStmt`；新增一个 run-scoped 数组，`execute` 开头清空）。
2. **`ExecutionResult` 追加**（`runtime.ts:172`）：`effects?: OpEffect[]`。
3. **`chamfer.ts` / `fillet.ts`**：在算出结果后各算一次
   `volumeDelta = kernel.getVolume(前) − kernel.getVolume(后)`、`faceDelta`；
   `requestedEdges` = 本次解析出的边数（`edges`/`edge` 归一后的数量）。
   **只对 `requestedEdges > 0` 记**；smlib 上 `E_CHAMFER_NO_PER_EDGE` 先抛，不会走到这里。
4. **判据（只报警）**：
   - `requestedEdges > 0 && volumeDelta === 0 && faceDelta === 0` → `W_OP_NO_EFFECT`，
     文案：`chamfer selected N edge(s) but geometry did not change (stmt sK)`；
   - 其余只记录，不判（体积变大/变小都可能合法）。
   容差：`volumeDelta` 与 `faceDelta` 用**严格相等**判 0（浮点差 <1e-9 视为 0）。
5. **CLI**（`cli.ts#cliRun`）：名册行之后追加一行（`effects` 非空才打）：
   `ops: chamfer 8 edges -12.35 mm³, fillet 4 edges -3.10 mm³`（`mm³` 保留两位）。
6. **不进脚本面**：无新 op、无返回值变更。

#### P4.3 落点

- 新文件 `packages/core/src/api/internal/op-effect.ts`
- `packages/core/src/api/chamfer.ts`、`packages/core/src/api/fillet.ts`
- `packages/core/src/cad-runtime/runtime.ts`（`effects` 透出）
- `packages/core/src/node-host/cli.ts`（打印）
- 新测试：`packages/core/test/api/op-effect.test.ts`

#### P4.4 测试案例

| # | 脚本 | 期望 | 文件 |
|:--|:--|:--|:--|
| P4-1 | `let b = cad.box({width:20,depth:20,height:20})`<br>`let p = cad.chamfer(b,{edges:'>Z',type:'equal',width:2})`<br>`p.keep()` | `effects[0].requestedEdges===4`；`volumeDelta≈160`（0.5·w²·L·4 = 0.5·4·20·4；8000 → 7840）；`faceDelta===4`（6→10）；无 `W_` | `op-effect.test.ts` |
| P4-2 | 对 P4-1 的结果再 `chamfer(p,{edges:'>Z',…,width:2})` | `requestedEdges>0` 且 `volumeDelta===0`、`faceDelta===0` → `W_OP_NO_EFFECT`（同一条边已倒过） | 同上 |
| P4-3 | `cad.fillet(b,{edges:'>Z',type:'equal',radius:2})`（20³） | `volumeDelta≈68.67`（(r²−πr²/4)·L·4；8000 → 7931.33）；`faceDelta===4` | 同上 |
| P4-4 | smlib 上 `cad.chamfer(b,{edges:'>Z',…})` | 先抛 `E_CHAMFER_NO_PER_EDGE`；`effects` 无条目 | 同上 |

> P4-1/P4-3 的 7840 / 7931.33 由几何算出（倒角 0.5·w²·L、圆角 (r²−πr²/4)·L），与既有实测的
> `chamfer(box,w2)=7840` 一致；实施时以实测回写 §9，测试断言用相对差 1e-6 而不是硬编码三位小数。

#### P4.5 风险

- 体积两次求值对大实体是额外开销：只在这两个 op 上算，且 `requestedEdges>0` 才做。
- `faceDelta` 在 smlib 上可能因布尔共面合并为 0（即使真倒了）→ 因此加 `volumeDelta` 同时判零；
  仅 `faceDelta=0` 不报警。

---

### P5 名册补 `volume` / 闭合性 + 文本追加字段

#### P5.1 使用场景

- **谁**：跑 `run` 的人 / 上层流水线 / 以后的人工复核。
- **改前**：`parts: base 60×40×10/8v` —— 只知道尺寸和顶点数，不知道体积，也不知道是不是闭合实体。
- **改后**：`parts: base 60×40×10/8v/6f/12e/V=24000.00/W=ok` —— 一眼看出体积与闭合性。

#### P5.2 设计

1. `PartMeasurement` 追加三个可选字段：
   ```ts
   volume?: number      // mm³，两位小数（round 同现有 size）
   valid?: boolean      // kernel.isValid
   watertight?: boolean // = kernel.isSolid(s) && kernel.isValid(s)
   ```
2. **口径写进注释**：`watertight` 是**内核判定**，不是修复保证；
   occt 侧 `isValid` 走 BRepCheck，smlib 侧 `isValid === isSolid`（manifold）。
   字段名不叫 `checkSolid`，也不承诺「可加工」。
3. **仅 BREP 终端**有这三个字段；mesh 终端保持 `name/size/vertexCount`（`source:'mesh'`）。
4. **文本只追加**：`formatMeasurementRoster` 输出
   `${name} ${size.join('×')}/${n}v`，BREP 再拼 `/${f}f/${e}e/V=${vol}/W=${ok|no}`；
   `vol` 用 `Number.toFixed(2)`；`ok = watertight ? 'ok' : 'no'`。
   空名册仍 `(none)`。**前缀不动**（宿主/日志已有解析）。
5. 名册不进 AI 上下文（P7 后），因此不再受「提示词缓存」限制；但格式仍只追加，避免日志解析返工。

#### P5.3 落点

- `packages/core/src/node-host/measure-roster.ts`
- 测试：`packages/core/test/node-host/measure-roster.test.ts`（既有文件扩用例）

#### P5.4 测试案例

| # | 输入 | 期望 | 文件 |
|:--|:--|:--|:--|
| P5-1 | `let base = cad.box({width:60,depth:40,height:10})`<br>`base.keep()` → `formatMeasurementRoster` | 逐字 `base 60×40×10/8v/6f/12e/V=24000.00/W=ok` | 同上 |
| P5-2 | mesh 终端（`outputs` 给 positions，无 `brepSolids` 条目） | 只到 `/Nv`，无 `f/e/V/W` | 同上 |
| P5-3 | compound 终端（grid 结果） | `volume` 为各副本之和；`W=no`（`isSolid=false`） | 同上 |
| P5-4 | 空名册 | `(none)` | 同上 |

#### P5.5 风险

- `getVolume` 对非实体（面/线）可能抛错 → `measureBrep` 已有 try/catch 逐项降级，保持「缺字段不影响整张名册」。

---

### P6 `--out` 单件语义 / `--all-parts`（消除静默改名）

#### P6.1 使用场景

- **谁**：命令行跑建模脚本的人 / 上层流水线；`faijs run part.fai.js --out part.stl` 之后要去读 `part.stl`。
- **改前**：脚本里还有 `ring`、`base` 两个未消费终端时，实际写出的是 `part.stl_0_part.stl`、
  `part.stl_1_base.stl`…而屏幕上一句话不说，读 `part.stl` 的人拿到「文件不存在」。
- **改后**：`part.stl` 就是 `part.stl`；多件时明确告诉你写了谁、忽略了谁。

#### P6.2 设计（行为矩阵，顺序 = 实现顺序）

设 `S` = 可导出实体终端（`selectExportableTerminals` 之后 `isExportableSolid` 的那批），
顺序 = `terminals[]` 数组顺序（= 语句顺序，最后一条 = 最后一条未消费的实体语句）。

| 条件 | 行为 | 必须打印 |
|:--|:--|:--|
| `outPath` 以 `/` 或 `\` 结尾 | 目录导出：每个 `s∈S` 写 `<dir>/<name>.<ext>`，重名加 `-2`、`-3` | `Exported N part(s) to <dir>` + 逐件名 |
| 否则 `S.length===1` | 写 `outPath`（**不变**） | 既有 `Exported …` |
| 否则 `S.length>1` 且有 `--part p` | 只写 `p` → `outPath`；`p` 不在 `S` 里 → 报错 `E_PART_NOT_FOUND`，列出 `S` 的名字 | `Exported "p" -> outPath` |
| 否则 `S.length>1` 无 `--part` | 只写**最后一个** `s∈S` → `outPath` | `Exported "<name>" -> outPath`<br>`Ignored N terminal(s): a, b (pass --part <name> or --all-parts)` |
| 否则 `S.length>1` 且 `--all-parts` | 旧行为：`${outPath}_${i}_${name}.${ext}` 逐件 | 逐件 `Exported …`（不静默） |
| 无 `S` 但有 2D 终端 | 既有报错文案（All … are 2D） | 不变 |

新增 CLI 选项：`--part <name>`（run/导出用；`view` 已有同名选项，语义一致）、`--all-parts`（布尔）。
`E_PART_NOT_FOUND` 文案：`part "p" is not an exportable solid terminal (available: a, b)`。

#### P6.3 落点

- `packages/core/src/node-host/cli.ts`：`exportExecutionResult()` 多终端分支、`cliRun` 选项解析、`--help`
- `README.md` 命令索引补 `--part` / `--all-parts` 各一行
- 新测试：`packages/core/test/node-host/cli-export-out.test.ts`

#### P6.4 测试案例

| # | 命令 | 期望 | 文件 |
|:--|:--|:--|:--|
| P6-1 | 脚本三终端（`base`,`ring`,`part`）+ `--out a.stl` | 只有 `a.stl`；stdout 含 `Exported "part" -> a.stl` 与 `Ignored 2 terminal(s): base, ring` | 同上 |
| P6-2 | 同上 + `--part ring` | 只有 `a.stl`，内容是 ring（体积 = ring 的）；stdout `Exported "ring" -> a.stl`；无 `Ignored` | 同上 |
| P6-3 | 同上 + `--all-parts` | 生成 `a.stl_0_base.stl`、`a.stl_1_ring.stl`、`a.stl_2_part.stl`；逐条 `Exported` | 同上 |
| P6-4 | 同上 + `--out out\`（目录形式） | `out\base.stl`、`out\ring.stl`、`out\part.stl` | 同上 |
| P6-5 | 单终端 + `--out a.stl` | 只有 `a.stl`（与今日一致，回归） | 同上 |
| P6-6 | `--part nope` | 退出码非 0，stderr 含 `E_PART_NOT_FOUND` 与 `available: base, ring, part` | 同上 |

#### P6.5 风险

- 行为变更影响既有用法：单件路径**不变**；多件只在默认时少写文件，且打印 —— 不破坏读 `a.stl` 的脚本。
- 目录形式的文件名冲突规则要可复现（`-2` 起，按 `S` 顺序）。

---

### P7 线上提示词：屏蔽测量 + 三条坑（**待用户审核后才提交**）

#### P7.1 使用场景

- **谁**：线上 `model` 节点的 AI。
- **改前**：手册里带 `volume/area/centerOfMass/inspectMassProps/bounds3D/faceCount/edgeCount/isSolid/isValid`
  九个小节，AI 会写 `cad.volume(part)` 这类语句去「自检」，既花 token 又给出假的确定感。
- **改后**：手册里 0 处测量算子；提示词明确「测量不是建模内容」；同时补上草图路线/`normal`/角度单位三条坑。

#### P7.2 设计（drawing 仓）

1. `server/faijs_manual.py`：
   - 新增 `MEASUREMENT_OPS = ("area","volume","centerOfMass","bounds3D","faceCount","edgeCount","isSolid","isValid","inspectMassProps")`；
   - `COMMON_OPS` 删除 `isValid / area / volume / centerOfMass`；
   - `select_groups()` 收尾按 `MEASUREMENT_OPS` **再剔一遍**小节（防 `DRAWING_FAIJS_OPS_FULL=1` 或某族白名单漏网）。
2. faijs 侧守门：`packages/core/test/api/measurement-ops-inventory.test.ts`
   断言「`script-face-manifest` 里 `module==='measurement'` 的算子集合 + `isValid`」== 上述 9 个；
   新增测量算子必红 → 逼人同步 drawing 的清单。
3. `server/prompts/model.md`（草案，逐字待审）：
   - 在「faijs API 手册」节的项目约定后加第 4 条：
     > 4. 体积、面积、面数、包围盒、是否实体/闭合**不是建模内容**：执行完由程序自己算并回给你，
     > 脚本里不写这类语句（手册里也没有它们）。
   - 「四条会建错但不报错的坑」扩成七条，新增：
     > 5｜草图路线：轮廓用 `cad.beginSketch({ plane: 'XY' })` 逐句加图元（`rect`/`circle`/`slot`…）再 `build()`；
     > 一条语句一次调用（整链写一句时元数据只登记第一个调用）；
     > 或一次性给 `cad.sketch({shapes:[…]})`。不要用坐标数组去凑轮廓。
     >
     > 6｜非 Z 方向拉伸必须显式给 `normal`（`cad.extrude(prof, { length: t, normal: [1,0,0] })`）；
     > 漏了会沿 +Z 拉，语法全过、方向错。（开孔走 `punchHole`/布尔，`normal` 未在 arg-spec 里核到，不写进提示词。）
     >
     > 7｜角度写 `DEGREE`（如 `90*DEGREE`）或 `Math.PI`（按弧度解释）；不写 `1.57` 这种既非度也非弧度的数。
   - 自检表加第 8 行：`8｜脚本里没有测量语句（volume/area/faceCount/…）`。
4. **顺序约束**：P7 依赖 P2 的 `beginSketch` 已落地（否则坑 5 的例子不存在），排在最后。

#### P7.3 落点

- `drawing/server/faijs_manual.py`、`drawing/server/prompts/model.md`、`drawing/server/tests/test_faijs_manual.py`
- `faijs/packages/core/test/api/measurement-ops-inventory.test.ts`

#### P7.4 测试案例

| # | 检查 | 期望 | 文件 |
|:--|:--|:--|:--|
| P7-1 | 渲染 occt/brepkit 两本手册 | 全文 0 处 `### \`volume(` / `### \`area(` / `### \`faceCount(` / `### \`bounds3D(` / `### \`isSolid(` / `### \`isValid(` / `### \`centerOfMass(` / `### \`inspectMassProps(` / `### \`edgeCount(` | `test_faijs_manual.py` |
| P7-2 | 渲染任一工艺族 | 手册里不出现字符串 `cad.volume` | 同上 |
| P7-3 | `DRAWING_FAIJS_OPS_FULL=1` 渲染 | 仍 0 处测量小节（收尾剔除生效） | 同上 |
| P7-4 | faijs 侧清单 | `module==='measurement'` == 11 个（`inspectMassProps/area/length/volume/centerOfMass/bounds3D/faceCount/edgeCount/vertexCount/isSolid/shapeType`）；其中 **8 个 + `isValid`（归 `topology`）== drawing 黑名单 9 个**，差额必须恰好是 `length/vertexCount/shapeType` | `measurement-ops-inventory.test.ts` |
| P7-5 | 提示词 diff | 只改上述四处（第 4 条约定、坑 5/6/7、自检第 8 行），不删既有内容 | 人工审阅 |

#### P7.5 风险

- 删小节会让手册出现「组标题在、内容空」→ 收尾剔除要连标题一起剔，避免空 `##`。
- `DRAWING_FAIJS_OPS_FULL` 是排障开关，不能因为屏蔽测量而让它绕过（P7-3 钉住）。

---

## §5 实施顺序（一次一个包：改 → 验 → 提交）

| 序 | 包 | 前置 | 提交内容 |
|:--|:--|:--|:--|
| 1 | P6 `--out` | 无 | 代码 + 测试 + README + 本文（首次随代码提交） |
| 2 | P5 名册 | 无 | 代码 + 测试 |
| 3 | P1 阵列 | 无（P1-10 先跑，红了先停） | 代码 + 生成物 + 测试 |
| 4 | P4 生效量 | P5（体积口径） | 代码 + 测试 |
| 5 | P3 实例计数 | P2 的 builder **不**必需（对象式即可先做） | 代码 + 测试 |
| 6 | P2 builder | 无 | 代码 + 测试 + `docs/sketch-contract.md` + 生成物 |
| 7 | P7 提示词 | P2 | drawing 代码 + 提示词（**审核后**） |

**每个包完成即回写 §9 一行**（commit / 验证命令 / 实测数字 / 与本文的偏差）。

---

## §6 门禁

```powershell
cd D:\Faicad\faijs
npx tsc --noEmit
npx vitest run <本包测试> --maxWorkers=1
npm run gen:surface            # 改了 arg-spec 时
npx tsx packages/core/scripts/gen-symbol-table.ts
npm run check-api-coverage     # 新导出必须带完整 JSDoc
git pull --rebase gitcode main
git push gitcode main --no-verify   # 先手动 tsc
```

`check-api-coverage` 现状基线：502 test files / 41 fixtures；L1 1052 exports / 181 gaps；L2 159 / 92 gaps。
**只在模块内部使用的函数不要 `export`**（否则覆盖门失败）。

---

## §7 验收清单（Definition of Done）

每个包必须同时满足：

1. 代码落点与本文一致（改动的文件清单能对上）；
2. 表里每条测试案例都有对应用例，且**期望值是本文的数**（若实测不同，先改本文再改代码）；
3. `npx tsc --noEmit` 干净；
4. `check-api-coverage` 未新增 gap；
5. 一个 commit，message 前缀 `feat(scope):` / `fix(scope):` / `docs(plans):`（文档随代码时用代码前缀）；
6. §9 回写一行。

---

## §8 待拍板（带默认，未回复按默认执行）

| # | 问题 | 默认 | 影响面 |
|:--|:--|:--|:--|
| 1 | P2 入口名 | `cad.beginSketch(plane?)` | 只影响一个导出名 + 文档 |
| 2 | P6 多终端无 `--part` | 写最后一个实体终端 + 打印忽略项 | 不打断现有用法；想更严可改报错 |
| 3 | P5 字段名 | `watertight`（`isSolid && isValid`）+ `valid` 同时给 | 只影响名册 JSON 字段 |
| 4 | P4 判据 | `volumeDelta===0 && faceDelta===0` 才报 | 更严的「与边长期望不符」不做 |
| 5 | P7 文案 | §P7.2-3 逐字 | 提示词审核 |

---

## §9 落码结果

| 包 | commit | 验证 | 实测 | 偏差 |
|:--|:--|:--|:--|:--|
| P6 | `feat(cli)` 本源改进（本提交） | `npx vitest run test/node-host/cli-export-out.test.ts --maxWorkers=1`（6/6）、`test/node-host/cli.test.ts`（63 passed / 2 skipped） | 多终端默认只写最后一件，`Exported "part" -> a.stl` + `Ignored 2 terminal(s): base, ring`；`--part ring` 写出 ring（bb 12×12×10）；`--all-parts` 仍写 `a.stl_i_name.stl`；目录形式 `out\` 写 `out\base.stl` 等 | ① `--out out\` 目录形式无扩展名，**缺省 STL**（本文未规定取扩展名的来源）；② `exportLines` 打在 **stdout**（`infos` 仍走 stderr），本文只写「必须打印」未定流；③ 仓库 README 无 CLI 命令索引，`--part`/`--all-parts` 只更新了 `--help` |
| P7 | `feat(prompt)` 屏蔽测量 + 三条坑（drawing 仓 `1f3cf374`；`model.md` 待审未提交） | drawing：`python -E -m pytest server/tests/test_faijs_manual.py -q`（**32/32**）；实机渲染 `faijs_occt_0.48.2.md`（本机 `DRAWING_FAIJS_OPS_FULL` 关/开两次）。faijs：`npx vitest run test/api/measurement-ops-inventory.test.ts --maxWorkers=1`（3/3） | 真实片段：`plain` 原始 5 处测量小节 → 渲染后 **0** 处、`cad.volume` **0** 次、9 个分组全在、1610 行；`family=turning` → 0 处 / 691 行 / 8 组（`布尔` 被族裁空属既有行为）；`DRAWING_FAIJS_OPS_FULL=1` + `turning` → 仍 0 处（`helix` 等族外算子回来了，证明开关只关「按族裁算子」）。faijs 清单实测：`module==='measurement'` **11 个**（inspectMassProps/area/length/volume/centerOfMass/bounds3D/faceCount/edgeCount/vertexCount/isSolid/shapeType），`isValid` 归 `topology` | ① **本文的 9 个不是「measurement 模块全量」**：画的 9 = 8 个 + `isValid`，另 3 个（`length`/`vertexCount`/`shapeType`）只在未注入的 `## 查询` 组，故不进黑名单；`measurement-ops-inventory.test.ts` 把这层差额钉死（差额必须恰好是这三个）；② **`select_groups` 收尾新增 `strip_measurement_ops()` 无条件执行**（不是只在 `!ops_full()` 时）：连标题一起剔，整组只剩测量时连 `## 组` 丢，避免空章；③ 本文 P7.3 的坑 5 例子 `cad.beginSketch('XY')` **写法不存在**（真实签名是 `cad.beginSketch({ plane: 'XY' })`），且必须补「一条语句一次调用」；坑 6 收窄到已验证的 `cad.extrude(prof,{length,normal})`（`punchHole` 的 `normal` 未在 arg-spec 里核到，不写进提示词）；两段示例已用真机脚本跑过：链式 rect60×40+孔 r5 沿 `+X` 拉 10 → bb x −30…40 / y −20…20 / 7 面，`failedAt` 空；④ `model.md` 按本文四处改动**已落草稿、未 commit**（提示词改动待审）；⑤ 既有事实：brepkit 0.48.2 片段没有 `## 布尔` 组，`select_groups` 会直接报「缺少分组 布尔」（本包前就是这样，与测量无关；线上缺省内核是 occt） |
| P5 | `feat(roster)` 名册 volume/闭合性（本提交） | `npx vitest run test/node-host/measure-roster.test.ts --maxWorkers=1`（11/11）；`faijs-cli run p5-smoke.fai.js`（occt） | 实测逐字 `parts: base 60×40×10/8v/6f/12e/V=24000.00/W=ok`（与本文 P5-1 **完全一致**） | 无；新增用例 `单项内核查询抛错只丢该字段`（`getVolume` 抛错时 `V=` 整段省略，其余字段保留） |
| P1 | `feat(smlib)` gridPattern + 阵列引擎声明（本提交） | `npx vitest run test/api/dual-kernel-pattern-acceptance.test.ts --maxWorkers=1`（6/6）；`consume-input`（13）、`op-set-consistency`（6）、`smlib-p2-ops`（32）、`circular-pattern-step`（2） | 两内核同值：linear V=3000 / 18 面 36 边 / bb x=50；circular V=480 / 18·36 / bb 33.4641×36.6409×10；rectangular V=256 / 24·48 / bb 14×14×4；grid V=4000 / 24·48 / `shapeType=compound` / `isSolid=false` / bb 25×25×10；P1-9 阵列后 `translate(base)` 仍可用（moved bb z 5…15）；P1-10 两内核都有 `replica[0_0]/…`（grid）与 `replica[0]/…`（linear） | ① **`shapeType` 只对 grid 判等**：`fuseAll` 融合 3 个互不相交副本时 occt 回 `compound`、smlib 回 `solid`（既有内核差异，本包未动 fuseAll，不影响体积/面边数）；② 生成物只有 `operations.ts` / `script-face-manifest.ts` 各 4 行引擎位变化，`symbol-table.generated.ts` 无变化（引擎位不进符号表） |
| P4 | `feat(api)` op-effect（本提交） | `npx vitest run test/api/op-effect.test.ts --maxWorkers=1`（5/5）；`faijs-cli run p4-smoke.fai.js` | 实测 `ops: chamfer 4 edges -149.33 mm³`，名册 `p 20×20×20/12v/10f/20e/V=7850.67/W=ok`（8000 − 149.33）；fillet r=2 实测 −65.6047 mm³ / 面 +4；smlib 先抛 `E_CHAMFER_NO_PER_EDGE`、effects 空 | ① **§P4.4 的粗算值偏大**：`'>Z'` 的 4 条边成环，四角互相吃/补，实测 chamfer 149.333（非 160）、fillet 65.6047（非 68.67）——断言改按实测值的相对差 1e-6；② **P4-2 前提不成立**：同选择器二次倒角会命中新倒角面与顶面交线，体积仍 −88.3 mm³（不是零效果），故改用「零效果判据」纯函数单测（`isNoEffect` + `formatNoEffectWarning` 逐字文案）+ 一条 `GOTCHA` 用例记录该事实；③ 警告落在 `ExecutionResult.infos`（`ExecutionResult` 没有 `warnings` 字段），`W_OP_NO_EFFECT` 前缀稳定 |
| P3 | `feat(lang)` plan-instances（本提交） | `npx vitest run test/lang/plan-instances.test.ts`（6/6）、`test/node-host/cli-check-plan.test.ts`（2/2）；`faijs-cli check p3-probe.fai.js` | 实测 stdout：`callees: sketch` + `plan: rect×1, circle×4`；变量数量脚本 → `plan: circle×?` 且警告逐字含 `W_PATTERN_COUNT_DYNAMIC: instance count is dynamic (sketch line 2: …)`；`sites` 3 点 → 3；无草图时 `instances` 缺省 | ① **本文 §P3 的字段形状写错了**（`pattern.type/countX/countY/dx`、`overrides` 当 map）：真实实现是 `pattern.mode` + grid 的 `x/y` 子对象、`overrides` 为**列表** `[{index,skip}]`、另有 `sites`——已按 `sketch/shapes.ts#planInstances` 改代码，并把 §P2-3/§P3.2/§P3.4 的例子与折叠规则同步改正；② `HostRef` 本身也是 plain object，判定必须先 `isHostRef` 再 `isPlainObject`（否则 `kind:'var-ref'` 被当成图元种类）；③ `check` 的 `callees` 不含成员方法调用（`sk.keep()`），故 P3-5 断言改为 `callees: sketch` |
| P2 | `feat(sketch)` beginSketch（本提交） | `npx vitest run test/api/sketch-builder.test.ts --maxWorkers=1`（10/10）；`test/sketch`（19 文件 265 用例）；`check-api-coverage`（L1 已知缺口 181→180） | 链式 rect+1 孔 = **2321.4602**（= 2400 − 25π，与对象式同值）；polyline 反向绕 + close = **400**；双孔/带 pattern 的两例与对象式**面积逐字相等**；`sk.bogus()` → `E_SKETCH_BUILDER_UNKNOWN`；`cad.extrude(sk,…)` → `E_SKETCH_BUILDER_UNBUILT`；未 build 的 builder → 同码**警告**、执行仍成功；`check` 在链式脚本上数出 `rect×1, circle×4` | ① **`mode` 不改写**（本文初稿「闭合默认 's'、画笔默认 'c'」错：`'s'` 是挖孔，实测直接 `E_SKETCHC_SUBTRACT_NOT_CONTAINED`）；② **整链一条语句不可见**：`sk.rect().circle().build()` 能执行，但元数据只报第一个调用（`check`/`plan`/时间线都看不到后续），故契约要求「一条语句一次调用」，测试与文档示例均按此写；③ 空 builder 用新码 `E_SKETCH_BUILDER_EMPTY` 而非复用 `E_SKETCHC_NO_GEOMS`（后者文案指向对象式入口）；④ 「多孔 sketch」在既有 sketch 里落成 compound（2 面、面积仍 2400），故 P2-3/P2-4 的判据改为「与对象式逐字相等」而不是本文的减孔面积 |
