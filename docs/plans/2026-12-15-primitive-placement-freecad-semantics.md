# 基元落位与包围盒对齐：采用 FreeCAD 语义的完整设计

- 日期：2026-12-15
- 基线：`2b9f910e`（`cad` = BREP-only，`cad_mesh` = 独立包）
- 状态：设计定稿，待实施
- 取代：本文件 v1/v2（v1 只处理基元；v2 用 `nativeOrigin` 表补偿两链路差异，已否决）

## 0 结论摘要

只做三件事，其余不动。

| # | 对象 | 结论 |
|:--|:--|:--|
| 1 | 基元落位 | 唯一参数 `pnt`（历史名作静默兼容别名），语义按图元固定，对齐 FreeCAD `Part.make*`；删除 `align` / `centered` / `AlignMode` / `AlignSpec` / `ResolvedAlign` / `ALIGN_*` / `E_ANCHOR_CONFLICT` |
| 2 | 包围盒对齐 | `alignTo` 改签名：锚点与目标**必须显式**、**一次算多轴**；实现从「occt 原生 alignX/Y/Z」改为「读 bbox → 算位移 → 内核平移」，于是不再 `engines:['occt']`，mesh 件同样可用 |
| 3 | 两处术语 | 基元的兼容名与新写的 `pnt` 同义同值；`revolve` 的轴点参数改名 `axisPoint`（旧名静默兼容、不进文档） |

一句话判据：**参数不能有半句话；一个名字一个意思；对齐是位置计算，不是几何生成。**

## 1 病根

| 事件 | 表面症状 | 真因 |
|:--|:--|:--|
| `2026-12-14-modeling-defect-hardening` §1 两处撤回 | 「cut 只吃第一刀」「交集成空」 | 按角点在原点读几何，实际是 BASE |
| `2026-12-15-script-facility-extension-plan` §1.1 | 「union 丢不相交成员」 | 探针件被锚点挪位，不再相交 |

三次都不是布尔算法错。根因是 `at` 只写了半句话：它说「锚框落在哪」，不说「框的哪一侧」，那半句由默认值补；默认值又随「有没有写 `at`」翻转（`a2c21f47`），源码再也读不出位置。几何错位半个盒宽却**不报错**，只能从布尔结果里露出马脚——布尔替锚点背了三次锅。

### 1.1 为什么 `Shape` 上没有 location（不是随手的选择，但确实缺一层）

事实：`Shape` 携带 BREP 句柄 + 三角载荷（`positions`/`indices`）+ 拓扑与血缘，**没有变换矩阵**。三条原因都可验证：

1. **内核边界没有矩阵槽。** occt-wasm 的 op 只吃句柄，句柄里的几何已是世界坐标；想传「句柄 + 矩阵」，必须在边界上先烘掉。矩阵存不住，只能烘进几何。
2. **拓扑命名靠具体几何。** `byAdjacency` 一类推导在真实面上跑；若有累积变换，每次命名都要携带矩阵，且布尔前仍须烘一次——矩阵是假的。
3. **mesh 链路没有 transform 这个概念。** 位置就是 `positions` 数组本身。

这不是实现错误，而是与 FreeCAD 同构的分层：**`Part.Shape` 也没有 Placement，Placement 在 `Part::Feature`（文档对象）上。** faijs 缺的不是「可变几何」，而是**文档对象那一层**。后果：在只有几何层的脚本面，位置只能二选一——构造时烘进去（`pnt`），或事后重生成一份（`alignTo`）。

要真正让位置「可改而不重造几何」，需引入 `Placed` 包装层，代价是所有 op 签名、`PartName` 身份、血缘都要改，**超出本次范围**。本次不动 `Shape` 的不可变性。

## 2 基元契约

### 2.1 唯一落位参数 `pnt`

| 项 | 规定 |
|:--|:--|
| 正式名 | `pnt`（与 FreeCAD 一致） |
| 兼容名 | 历史名（`at`）：与 `pnt` 同义同值。**类型声明里保留并标 `@deprecated`**（IDE 与 TS 用户照常能看到弃用提示）；但**基元 JSDoc 的 `@param` 列表、`@example`、`schema`、`op-index`、给 AI 的提示词一律只写 `pnt`**。两件事分开：弃用标记留在类型上，废弃内容不出现在文档面 |
| 同时给出 | 值相同 → 接受；值不同 → `E_ARGS_DUP`（**新码，仓库现无，本次新增**） |
| 缺省 | `[0,0,0]` |
| 类型 | `[x,y,z]`，单位 mm |

### 2.2 图元落位表（`pnt` = 构造原点）

| 图元 | `pnt` 指的位置 | 裸调包围盒 | FreeCAD 对应 |
|:--|:--|:--|:--|
| `box(w,d,h)` | 最小角点 | `0..w / 0..d / 0..h` | `Part.makeBox(l,w,h,pnt,dir)` |
| `cylinder(r,h)` | 底面圆心 | `±r, ±r, 0..h` | `Part.makeCylinder(r,h,pnt,dir,angle)` |
| `cone(r1,r2,h)` | 底面圆心 | `±r1, ±r1, 0..h` | `Part.makeCone(r1,r2,h,pnt,dir,angle)` |
| `sphere(r)` | 球心 | `±r, ±r, ±r` | `Part.makeSphere(r,pnt,dir,…)` |
| `wedge(…)` | 最小角点 | 同族 | `Part.makeWedge` 家族 |
| `torus(r1,r2)` | 环心 | 同族 | `Part.makeTorus` |

这张表是唯一需要背的东西，四行起步，不含任何「默认对齐」概念。

**范围界定（据 `2b9f910e` 实测）**：当前只有 `box` / `sphere` / `cylinder` / `cone` 带锚点参数（`api/primitives.ts` 里 4 处 `assertAnchorParams`）。`wedge` 是手写 op（`api/primitives.ts:446`）但无锚点参数；`torus` 是生成投影 op（`brep-operations/primitiveFns.ts:24`），也无锚点参数。**这两行只是语义登记，本次不新增参数、不改代码**——将来要加，按 FreeCAD 同族语义填表，不得套 box 的式子。

### 2.3 唯一公式：在生产端归一，不在消费端补偿

```
顶点帧 = 图元原生帧（§2.2，min 在原点）
shift   = pnt
```

即：**基元生成出来的几何，其顶点坐标本身就必须是 §2.2 那一栏**（box 顶点 `0..w`，cylinder 底圈 `z=0`，sphere 顶点 `±r`）。`pnt` 只是把整块顶点加上 `pnt`，没有第二种解释。

两链路的分歧来自历史：BREP 走 `BRepPrimAPI_MakeBox(gp_Ax2(p,d), l,w,h)`，天然角点在原点；mesh 走 three.js 那套几何，天然居中。曾考虑用 `nativeOrigin` 表吸收差值（`shift = pnt − nativeOrigin`）——**已否决**：它把「两链路存了不同帧」固化成必须长期维护的常量表，每加一个图元要填两格，漏填就回到「半个盒宽」。

改为在生产端消掉分歧：`packages/mesh/src/mesh/meshdata/parametric.ts` 的三个几何生成器直接产出 §2.2 的帧。实测现状与改法：

| 生成器 | 现状（three.js 风格） | 改为 |
|:--|:--|:--|
| `boxGeometry`（39 行） | `±size/2`（`widthHalf`/`heightHalf`/`depthHalf`） | `0…size` |
| `cylinderGeometry`（120 行） | 轴向 `±h/2`（`-v*height + halfHeight`） | `0…h`，cone 同（同一函数） |
| `sphereGeometry`（237 行） | 球心在原点 | 不变 |

收益：公式只剩 `shift = pnt`，无表、无按链路分支；两链路几何坐标**逐点相同**（不只是包围盒），`brep-mesh-equivalence` 的容差补偿可删。代价：mesh 侧黄金值整体平移半个尺寸（§5.1）。

## 3 `alignTo` 契约

### 3.1 为什么留

`pnt` 只解决「尺寸已知」的落位。三类件的包围盒写代码时算不出来：布尔结果、导入件（STEP 的原点是上游随意定的）、阵列/放样输出。FreeCAD 里对应 `Shape.BoundBox` 查询 + 设 `Placement.Base`；faijs 没有 `Placement`，所以保留一个 op 承担。

### 3.2 业界对照（决定新签名）

| 系统 | 「目标」是什么 | 锚点词表 | 一次几轴 | 改动什么 |
|:--|:--|:--|:--|:--|
| faijs 现状 `alignTo(shape,axis,{target,anchor})` | 裸标量 | bbox 三档 | 单轴 | 几何（新 shape） |
| Blender `object.align(align_axis, relative_to, align_mode)` | 场景原点 / 3D 光标 / 选集 / 活动对象 | 侧（Center/Side） | `align_axis` 是集合 | 对象变换 |
| AutoCAD `ALIGN` | 目标点（点对映射 2–3 对） | 任意点 | 多对点 | 对象位置 |
| build123d `BoundBox.to_align_offset(align)` + `move()` | 无（只算位移） | `Align` 三档 | 三轴各有 | 纯函数返回位移 |

共同点：目标显式、锚点显式、轴可多选、缺参数报错<RichMediaReference>["https://docs.blender.org/api/blender_python_api_2_76_9/bpy.ops.object.html"]</RichMediaReference><RichMediaReference>["https://jwagenet.github.io/build123d/html/_modules/objects_sketch.html"]</RichMediaReference>。faijs 现状四条全反着，尤其「透传 occt 原生默认 `anchor=center`」，使 `alignTo(part,'z')` 把**中点**搬到 0（`z∈[0,10]` 的件变成 `z∈[-5,5]`，测试 A4b 已钉住）。

### 3.3 新签名与规则

```js
cad.alignTo(shape, { x: ['min', 0], y: ['center', 50], z: ['max', 100] })
```

| 规则 | 内容 |
|:--|:--|
| 第二参数 | 对齐计划（plain object）：键只能是 `x`/`y`/`z`，值为 `[anchor, target]` |
| `anchor` | `'min' \| 'center' \| 'max'`，**必填** |
| `target` | 有限数，mm，**必填** |
| 空对象 | `{}` → `E_ALIGNTO_EMPTY` |
| 未知键 | `{ w: [...] }` → `E_ALIGNTO_BAD_AXIS`（文案列合法键） |
| 值形态错 | `{ z: ['min'] }` / `{ z: 'min' }` / 非数组 → `E_ALIGNTO_BAD_SPEC` |
| 锚点非法 | `{ z: ['top', 0] }` → `E_ALIGNTO_BAD_ANCHOR` |
| 目标非法 | NaN/Infinity/非数字 → `E_ALIGNTO_BAD_TARGET`（`defineOp` 的 `E_ARGS_NOT_FINITE` 也会先挡一次） |
| 旧形态 | `alignTo(shape, 'z', {...})` → `E_ALIGNTO_BAD_SPEC`，文案给新写法。**不保留兼容**：只有测试在调（§5.1），留着就是第二套读法 |
| 无位移 | `target` 恰等于当前值 → 合法，返回平移量为 0 的新 shape |
| 返回 | 新 shape，输入不变 |

### 3.3.1 一句话语义 + 数字例

**`alignTo` 不建造、不改形，只做一次刚体平移；平移量由「包围盒的某条边或中线现在在哪」与「你要它在哪」之差决定。**

`anchor` 取哪个数：`'min'` → `bbox.min[axis]`，`'center'` → `(min+max)/2`，`'max'` → `bbox.max[axis]`。

以 `10×10×10` 盒、`pnt=[0,0,5]`（故 `z∈[5,15]`）为例：

```js
cad.alignTo(b, { z: ['min', 0] })    // dz = 0−5 = −5 → z∈[0,10]
cad.alignTo(b, { z: ['max', 100] })  // dz = 100−15 = 85 → z∈[90,100]
cad.alignTo(b, { y: ['center', 50] })// dy = 50−5 = 45 → y∈[40,60]
cad.alignTo(b, { x: ['min',0], y: ['center',50], z: ['max',100] })
// dx=0, dy=45, dz=85 ⇒ 一次平移向量 [0,45,85]
```

多轴不是三次调用，是**一次**位移向量：中途不产生三个中间 shape，不三次重推拓扑命名。

### 3.4 实现：bbox + 内核平移，两条链路同一实现

现状走 `k.alignX/alignY/alignZ`，因此被迫 `engines:['occt']`，mesh-only 形状抛 `E_ALIGNTO_NO_BREP`——该限制由实现方式带来，不是需求。

新实现（写在 `alignTo` 的 `brep` 实现体内，按后端分派——`defineOp` 只有 `brep` 一个槽，双链路都在里面分支，写法照 `packages/core/src/api/shell.ts`）：

1. 读 bbox：BREP 侧用 `packages/core/src/api/geom.ts` 的 `bboxMin` / `bboxMax`；mesh 侧用 `packages/mesh/src/mesh/query.ts` 的 `boundingBox(shape) → {min,max}`。分派依据 `hasBrep(shape)`。
2. 算 `dx/dy/dz`（未给的轴为 0）。
3. 施加：
   - BREP：`getBrepApi().translate(handle, dx, dy, dz)`（L1 契约，见 `brep/engine/primitives.ts:240`），结果经 `solidToShape` / `fromBrep` 包装。
   - mesh：`packages/mesh/src/mesh/transform.ts` 的 `translate(shape, [dx,dy,dz])`（27 行）。**不得**改用 `api/transform.ts` 里的 `transformBrep`——那条是 3d_editor 消费面。

结果：不再 `engines:['occt']`，`E_ALIGNTO_NO_BREP` 删除；`naming` 仍为 `kernel` + `byAdjacency`（刚体平移不改面集）。

4. **脚本面登记（必做，三处）**：实测两面都是**显式白名单，没有按可达性自动派生**——`cad` 面由 `api/api-namespace.ts` 逐个 import 列举；`cad_mesh` 面由 `packages/mesh/src/mesh-ns/index.ts` 的 `createMeshNamespace()` 逐个挂载，名字清单在 `MESH_OP_NAMES`（412 行，当前 18 个：`load/sdf/knurl/union/subtract/intersect/translate/rotate/scale/compound/weld/volume/area/bbox/isWatertight/exportStl/export3mf/fromBrep`），且宿主必须注入 `meshNamespace` 才有 `cad_mesh` 绑定。所以要让 `cad_mesh.alignTo` 可用，必须改三处：
   - `MESH_OP_NAMES` 增加 `'alignTo'`；
   - `createMeshNamespace()` 的返回对象增加 `alignTo` 实现——它需要 `bbox` 与 `translate` 两个积木，而这两者**已在同一个命名空间里**（`bbox`、`translate`），直接复用即可；
   - `packages/mesh/test/mesh-ns/cad-mesh-namespace.test.ts` 增一条断言（照现有条目的写法）。

副作用一处：`npm run scan:occt-ops` 会把 `alignX/alignY/alignZ` 从「已接入」降为「未接入」。处置：在 `packages/core/scripts/scan-occt-op-coverage.ts` 的 allowlist 登记三者，注明「由 `alignTo` 改走 L1 后不再直调，原生保留」，**不删** 原生方法。

### 3.5 PMI 补偿：不能靠 `pmiRemap` 声明，要在实现体内登记

`translate` 带 `pmiRemap`（`(params) => PmiAffine`），因为它能从参数 `offset` 直接读到位移。`alignTo` 的位移由**输入 shape 的包围盒**决定，而 `pmiRemap` 只拿得到 params（`define-op.ts:157`），拿不到 bbox——**声明期算不出来**。

所以：在实现体内算出 `delta` 后，直接向 `api/pmi/registry.ts` 的登记入口写入 `translationAffine(delta)`（与 `translate` 的 `pmiRemap` 最终落到同一处），不要在 `alignTo` 上声明 `pmiRemap`。

现状 `alignTo` 完全没登记：带 PMI 的件被它挪动后注记仍指旧世界坐标，属既有缺陷，本次一并修。

### 3.6 为什么不拆成 `alignOffset` + `translate`

考虑照 build123d 拆成「纯函数算位移」+「施加位移」。否决理由：

- `translate` 在 faijs 里不是平台面 op：其 JSDoc 写明「为 `../3d_editor` 消费面提供，faijs 平台面不提供等价 op；需要时另行设计，不得直接搬用」；
- 要拆就得再发明一个平台级 `place`/`moveTo`，属新增符号，违反「不发明」；
- 两个符号干一件事，用户还要记「先算后施加」。

结论：一个符号 `alignTo` 承载，内部按 §3.4 实现。

## 4 实现改动面

| 文件 | 动作 |
|:--|:--|
| `packages/core/src/anchor.ts` | 收缩为：`AlignAnchor`（保留，给 `alignTo`）+ `resolvePnt(op, params)`（`pnt ?? 兼容名`，冲突报 `E_ARGS_DUP`）+ `pntShift({pnt})`。删除 `resolveAlign` / `alignOffset` / `ALIGN_BASE` / `ALIGN_MIN_ALL` / `ALIGN_CENTER_ALL` / `AnchorRequest` / `ShiftRequest` / `ResolvedAlign`；**不引入 `nativeOrigin` 表** |
| `packages/core/src/api/primitives.ts` | 校验改 `resolvePnt`；`schema` 去 `align`/`centered`、加 `pnt`；拦截 `align`/`centered` 报 `E_ARGS_REMOVED`（**新码，本次新增**，文案给替代写法）；四个基元 JSDoc 按 §2.2 重写（驱动 `api.d.ts`、inventory、skill docs） |
| 同一文件的现有代码：`assertAnchorParams`（44–55 行）与 4 处调用（box 82 / sphere 92 / cylinder 111 / cone 132） | 全部替换 |
| `packages/core/src/primitives/brep-primitives.ts` | 4 处（box 85–94 / sphere 119–127 / cylinder 153–157 / cone 182–187）删 `nativeMin`+`defaultAlign`，改 `pntShift({pnt})`；OCCT 原生帧已符合 §2.2，几何不动 |
| `packages/mesh/src/mesh/primitives.ts` | 4 处同上；**并改几何帧**（见 §2.3 表，落在 `meshdata/parametric.ts`）；`segments` 保留 |
| `packages/core/src/shape/types.ts` | 参数类型：保留 `pnt` 与兼容名两个字段，兼容名上方标 `/** @deprecated 用 pnt */`；去 `align`/`centered`，删 `AlignSpec` 的基元用法。**此处保留 `@deprecated` 是有意的**：类型面要告诉人“该换了”，文档面不能告诉模型“这个能用”（§4.3） |
| `packages/mesh/src/mesh-ns/index.ts` + `packages/mesh/test/mesh-ns/cad-mesh-namespace.test.ts` | `MESH_OP_NAMES` 加 `'alignTo'`；`createMeshNamespace()` 用现成的 `bbox` + `translate` 实现它；测试补断言（§3.4 第 4 步） |
| `packages/core/src/api/align/index.ts` | 重写：§3.3 签名与校验、§3.4 双链路实现、§3.5 PMI 登记、删 `engines:['occt']`、删 `E_ALIGNTO_NO_BREP`、模块注释删掉「透传原生默认」的 GOTCHA |
| `packages/core/src/sketch/builder.ts` 的 `SketchTerminals.revolve` 与 `cad.revolve` 的轴点参数 | 改名 `axisPoint`（§9.2） |
| 生成物 | `npm run gen:surface`（L3 surface / `api.d.ts` / symbol table）；`npm run gen-ops-api-inventory` |
| `packages/core/api-coverage-baseline.json` | 删 `ALIGN_BASE` / `ALIGN_CENTER_ALL` / `ALIGN_MIN_ALL` / `anchorShift` / `resolveAlign` |
| `packages/core/scripts/scan-occt-op-coverage.ts` | allowlist 登记 `alignX/alignY/alignZ` |
| `docs/op-index.{md,zh.md}` §9、`docs/api-contract.{md,zh.md}` §8.7、`docs/ops-api-inventory*.md`、`docs/*.i18n.yaml` | 按本文件重写；i18n 用 `npx tsx scripts/verify-translation-pairing.ts --write` 重录 |

### 4.1 JSDoc 是 AI 唯一读得到的地方（比本文件更重要）

本文件给人看；写脚本的 AI 只看得到 JSDoc、`api.d.ts`、示例。设计再好，JSDoc 不写死就等于没做。四个基元与 `alignTo` 的 JSDoc 必须各含：

1. **第一句就写死原点含义**：「`pnt` 指最小角点」/「`pnt` 指底面圆心」/「`pnt` 指球心」。不要写「参考点」这类中性词。
2. **一个 `pnt` 的正例**：`cad.cylinder(5,10,{pnt:[0,0,20]})` → `z∈[20,30]`（给数字，不给形容词）。
3. **一句「要居中/顶对齐怎么办」**——写成规则，不是建议：**一律用 `alignTo`，禁止手算 `pnt` 偏移**。
   ```js
   // 居中放在 (0,0,0)：三轴都取 center
   const p = cad.alignTo(cad.box(10,20,30), { x:['center',0], y:['center',0], z:['center',0] })
   // 底面贴 z=0、XY 居中
   const q = cad.alignTo(cad.box(10,20,30), { x:['center',0], y:['center',0], z:['min',0] })
   ```
   这是一条**表达式**，不需要中间变量，也不需要算术。手算 `pnt:[−5,−10,−15]` 虽然也是单调用、少一次内核平移，但算错不报错——所以规则是禁止手算。
4. **不写否定句**：JSDoc 里**不出现** `align` / `centered` / `E_ARGS_REMOVED`。AI 不知道旧写法，提了等于给它一个错误选项。这类信息只留在本文件的迁移章节与测试断言里（§5.2、§7 第 5 条）。

`alignTo` 自己的 JSDoc 给全三轴例（§3.3.1 那段），因为它的参数形态（`[anchor, target]` 元组）是唯一需要记顺序的地方。

### 4.2 一句话口径（可直接贴进提示词 / `op-index` 首段）

就两行，只讲怎么用，不讲师出无名的旧写法：

```
1. 基元的位置参数是 pnt，指该图元的构造原点：box/wedge 是最小角点，cylinder/cone 是底面圆心，sphere 是球心。
2. 要居中或对齐到某个坐标，用 alignTo(件, {x:['center',0], y:['center',0], z:['min',0]})，不要手算 pnt 的偏移。
```

这两行同时进：每个基元的 JSDoc 首句、`docs/op-index` 第 9 节开头、以及给 AI 的脚本写作提示词。反面信息（哪个参数被删、报什么码）只存在于迁移章节与测试，不进任何模型会读到的表面。

### 4.3 弃用标记与文档面分离（两条不能混的规则）

`@deprecated` 保留在类型上是对的：它面向的是**读代码的人和 IDE**，作用是提醒迁移。问题在于它同时会被写进 JSDoc、`api.d.ts`、inventory 与提示词，而那些是**模型读的面**——模型不知道历史，只会看到一个"存在的可选参数"，于是照样写。

所以按面切开：

| 面 | 兼容名 | 被删参数（`align` / `centered`） |
|:--|:--|:--|
| `shape/types.ts` 字段声明 | **保留**，带 `@deprecated` | 不保留（已删） |
| 基元 op 的 JSDoc `@param` / `@example` | **不列** | 不列、不提 |
| `api.d.ts` / inventory / `op-index` / skill docs | 由类型生成，字段在但**不进参数说明表** | 不出现 |
| 给 AI 的提示词 / 生成示例 | 不出现 | 不出现 |
| 迁移章节、测试断言（本文件 §5.2、§7） | 出现 | 出现 |

机检判据（放进 `npm run verify-script-face-jsdoc`，这是已有脚本，不必新造）：

1. 四个基元的 JSDoc `@param` 行里不得出现兼容名与 `align`/`centered`；
2. `docs/op-index.*.md`、`docs/ops-api-inventory*.md` 的参数表里不得出现三者；
3. `shape/types.ts` 里兼容名字段必须带 `@deprecated`（防止有人为了"文档干净"把它连同标记一起删掉）。

## 5 迁移

### 5.1 规模（`2b9f910e` 实测）

| 对象 | 数量 | 处置 |
|:--|:--|:--|
| 测试 `align: …` | 568 | 删键。等价性按图元区分：**box** 删掉 `align:'min'` 后与原值相同（新默认就是角点）；**cylinder/cone** 删掉 `align:'min'` 会变（新默认是底面圆心，不是全轴 min），需按 §2.2 重算；**sphere** 删掉 `align:'center'` 等价；三元组形态一律重算 |
| 测试 `at: […]` | 226 | 保留（别名有效），建议批量改 `pnt` 以便检索 |
| 测试 `centered:` | 941（含非基元上下文） | 逐文件判定：真糖删键补 `pnt`；无关不动 |
| `alignTo` 调用点 | `test/api/occt-s4-boolean-align.test.ts` A4–A6（6 组） | 按 §3.3 改写；A4b 删除（默认值不存在了） |
| 生产侧带 `at` 的调用（drawing / 3d_editor / faijs-step） | 337 处 | 见 §5.2 规则 4；字面量可 codemod，变量尺寸需人工复核 |
| 锚点专项测试（`anchor-align` / `anchor-at-defaults` / `box-at-base-anchor` / `cylinder-base-anchor-gotcha`） | 4 文件 | 删除，改写为「`pnt` 落位表」契约测试 |
| mesh 几何黄金值（STL facet 坐标、mesh bbox、`brep-mesh-equivalence` 容差） | 待清点 | 按 §2.3 新帧重算，容差补偿可删 |

### 5.2 codemod 规则（按顺序执行）

1. 删 `align` / `centered` 键；尾参对象只剩空 `{}` 时整段删除。
2. 仅在「基元调用实参」上动手：`cad.box|cylinder|cone|sphere|wedge|torus`，不要碰 `alignTo` 的 `anchor`。
3. 删键后几何若变化（原靠 `align:'center'`/`'max'`），黄金值按 §2.2 重算，不留旧数。
4. **`at` 补偿**：旧默认是 BASE（XY 居中、Z 在底面），即旧 `bbox_min = at + (−w/2, −d/2, 0)`。要保住原几何，用新公式 `bbox_min = pnt` 反解，字面量尺寸按下面逐图元改写；尺寸是变量的必须人工复核，不许猜：
   - `box(w,d,h)`：`pnt' = [at.x − w/2, at.y − d/2, at.z]`
   - `cylinder/cone`（半径 `r`）：`pnt' = [at.x − r, at.y − r, at.z]`
   - `sphere`（旧默认三轴居中，旧球心 = `at`）：`pnt' = at`（只改名，不改数）
   - `wedge/torus`：无锚点参数（§2.2 范围界定），**无需迁移**；codemod 不得在这两个名字上做任何改写
5. `alignTo(shape, 'z', { target, anchor })` → `alignTo(shape, { z: [anchor, target] })`；`alignTo(shape,'z')` 无参数形态无法自动迁移（旧默认 `anchor='center'` 已废除），逐处补锚点。

### 5.3 阶段与出口条件

| 阶段 | 内容 | 出口 |
|:--|:--|:--|
| S1 | `anchor.ts` + 四基元（brep + mesh）+ 类型 + `api/primitives.ts` 校验；mesh 几何帧改造 | `npm run typecheck` 干净；探针实测 §7 第 1–6、12–13 条 |
| S2 | `alignTo` 重写（含 mesh 分支、PMI 登记）+ 覆盖率 allowlist；`revolve` 改名 | §7 第 7–11、14 条通过 |
| S3 | 测试 codemod + 锚点测试重写 + `alignTo` 测试改写 | 受影响测试文件全绿 |
| S4 | 文档重写 + `npm run gen:surface` + `npm run gen-ops-api-inventory` + i18n `--write` | §7 第 15–16 条（分面校验 + `scan:occt-ops` + `doc-sync`）全绿 |
| S5 | 全量基线分批跑（每批 ≤30 文件）+ 提交推送 | 除既有 brepkit `pocket/boss` 失败外全绿 |

## 6 文档要改的口径

`docs/op-index` 第 9 节现有表述「`at` 是底面锚点（box 是角点）」自相矛盾，按**肯定陈述**重写（不写「没有 X」「X 已删除」这类否定句）：

- 基元：`pnt` = 图元构造原点，逐图元查 §2.2 表；
- 对齐：`alignTo(shape, {轴: [anchor, target]})`，锚点与目标必填，可多轴；居中/贴底给标准例；
- 草图链路的三层落位（§9）单列一节，含默认原点表。

## 7 验收标准（逐条可执行）

1. `cad.box(10,10,10)` → bbox `[0,0,0]..[10,10,10]`，brep 与 mesh 相同。
2. `cad.box(10,10,10,{pnt:[1,2,3]})` → `[1,2,3]..[11,12,13]`；用兼容名同值调用结果相同。
3. `cad.cylinder(5,10)` → `[-5,-5,0]..[5,5,10]`；`{pnt:[0,0,5]}` → `z∈[5,15]`。
4. `cad.sphere(5,{pnt:[10,0,0]})` → 球心 `(10,0,0)`。
5. `cad.box(10,10,10,{align:'min'})` → `E_ARGS_REMOVED`，文案含替代写法；`{centered:true}` 同。
6. `cad.box(10,10,10,{pnt:[1,2,3], at:[1,2,3]})` → 通过；`at:[9,9,9]` → `E_ARGS_DUP`。
7. `alignTo(box(10,10,10), {z:['min',0]})` → `z∈[0,10]`；`box(…,{pnt:[0,0,5]})` 后同样调用 → `z∈[0,10]`（下移 5）。
8. `alignTo(box(10,10,10), {x:['min',0], y:['center',50], z:['max',100]})` → `x∈[0,10]`、y 中点 50、`zmax=100`，一次调用。
9. 错误码：`{}` → `E_ALIGNTO_EMPTY`；`{w:['min',0]}` → `E_ALIGNTO_BAD_AXIS`；`{z:['min']}` → `E_ALIGNTO_BAD_SPEC`；`{z:['top',0]}` → `E_ALIGNTO_BAD_ANCHOR`；旧三参形态 → `E_ALIGNTO_BAD_SPEC`。
10. mesh 链路的 `alignTo` 与 brep 同输入同输出（旧实现在此抛 `E_ALIGNTO_NO_BREP`）；`cad_mesh.alignTo` 与 `cad.alignTo` 同名同签名（§3.4 第 4 步三处登记完成）。
11. 带 PMI 的件经 `alignTo` 后，注记 `anchor` 随平移同步（§3.5）。
12. mesh 几何与 brep **顶点级**一致：`box(10,10,10)` 的 mesh 顶点最小分量必须是 `0` 而非 `-5`，容差 `1e-9`。
13. `grep -n nativeOrigin packages` 零命中。
14. `revolve` 的公开 JSDoc / schema / `api.d.ts` 里只有 `axisPoint`，**旧轴点名**在 `docs/` 与生成物中零命中（`grep -rn "axisPoint" docs` 有命中；基元的兼容名 `at` 只允许出现在本文件的迁移章节）；旧名仍可调用。
15. 分面校验（§4.3）：`shape/types.ts` 的兼容名字段带 `@deprecated`；四个基元的 JSDoc `@param` 与 `docs/op-index*.md` 参数表中三者（兼容名、`align`、`centered`）零命中——由 `verify-script-face-jsdoc` 机检。
16. `npm run scan:occt-ops` 通过（allowlist 生效）；`npm run doc-sync` 全绿。

## 8 风险与不做

**风险**

1. 生产 337 处带 `at` 的调用升级时若按 §5.2 规则 4 漏算，几何位移半个盒宽且不报错——这是本次最大风险，字面量必须机器改、变量必须人工核。
2. `box(...)` 不再接受 `align`/`centered`：要居中/顶对齐走 `alignTo`（一条表达式，见 §4.1 第 3 条）。代价是这条路多一次内核平移（先建在原点、再移动），单件可忽略，上百件的脚本会多一轮平移调用——可接受，换来的是不用手算、不静默错。
3. mesh 侧 `segments` 体积差（64 段圆柱约 −0.15%）长期存在，文档须标注「合法近似」，避免再被误报为布尔缺陷。
4. `alignX/Y/Z` 退出直调后若有人重新直调，allowlist 会挡住——有意。

**不做**

- 不引入 `dir`、局部回转 `angle`、球面 `angle1/2/3`。
- 不保留 `align`/`centered` 兼容期（一次性删透）。
- 不新增 `alignOffset` / `place` / `moveTo` 符号（§3.6）。
- 不把 `segments` 做成全局 `$fn` 式设置。
- 不改 `translate` 的 deprecated 定位。
- 不改 `Shape` 的不可变性、不引入 `Placed` 包装层（§1.1）。

## 9 附：草图拉伸链路的落位（不引入任何新参数）

草图链路不需要 `pnt`，也不需要 `align`。位置在这条链路上本来就分三层，每层有独立入口且都能指到 FreeCAD 出处：

| 层 | 由什么决定 | 现有入口 | FreeCAD 对照 |
|:--|:--|:--|:--|
| ① 平面在哪、朝哪 | `origin` + `normal` + `xAxis` | `plane:'XY'` 或显式框架；贴已有面用 `attachTo(support, MapMode)`（16 种已实现，`sketch/attach.ts:81`） | Sketch 的 Attachment |
| ② 轮廓在平面内哪 | 2D `cx/cy` 或 2D 约束 | `rect({w,d,cx,cy})`、`circle`、`constraint(...)` | Sketcher 几何 + 约束 |
| ③ 实体沿法向多高 | `length` / `backwardLength`（双向）/ `upTo`（到面、`'last'`/`'first'`） | `sk.extrude(...)`、`cad.extrude(face, …)` | Pad 的 Length / Reversed / Up to face |

包围盒 = ①×②×③ 的合成，`pnt` 没有语义入口。

```js
const sk = cad.beginSketch({ plane: { origin: [0, 0, 20], normal: [0, 0, 1] } })
sk.rect({ w: 100, d: 60 })            // 中心在平面原点
const plate = await sk.extrude(10)    // x∈[-50,50] y∈[-30,30] z∈[20,30]
```

要摆到别处，按优先级：改 `plane.origin`（贴面用 `attachTo`）→ 改 `cx/cy` 或加约束 → 双向用 `backwardLength`、到面用 `upTo` → 最后才 `alignTo`（仅用于包围盒不可预知的结果）。

### 9.1 默认原点表（必须钉死）

| 层 | 默认原点 | 出处 |
|:--|:--|:--|
| 3D 基元 | 角点 / 底面圆心 / 球心 | FreeCAD `Part.make*`（§2.2） |
| 2D 草图画元 | **中心**（`cx/cy` 默认 0，`shapes.ts:360` `rectCorners(w,d,cx=0,cy=0)`） | CadQuery `rect(centered=True)`、build123d `Rectangle(align=CENTER)` |
| 草图平面 | 命名平面原点或 `attachTo` 支撑点 | FreeCAD Attachment |

`rect` 中心在草图原点、`box` 角点在 `pnt`——两套默认并存，但**不同层、不共享参数**，各有出处，不是自创。强改统一需改编辑器草图模型（`rectCorners` 与拖拽手柄都按中心定义），代价高收益低，本次不做。

### 9.2 `revolve` 轴点参数改名 `axisPoint`

`cad.revolve(face, { angle, axis, axisPoint })` 与 `sk.revolve(angle, axis, axisPoint)` 的轴点参数（`sk.revolve` 的第三个位置参数 / `cad.revolve` 的 options 键）是**旋转轴上的一点**，与基元的 `pnt` 无关。改名后：

- 正式名 `axisPoint`，进 JSDoc / schema / `api.d.ts` / 全部文档；
- 旧名仅作运行时静默兼容键（值与 `axisPoint` 同义，同时给且不同值 → `E_ARGS_DUP`），**不出现在任何文档与生成物中**，防止这个词再以第二个含义流传；
- 旧名定位：见 `packages/core/src/api/revolve.ts` 现有 options 键与 `sketch/builder.ts:47` 的 `revolve(...)` 签名（本文件刻意不转录该词，实现时从代码取）；
- 本次不写迁移公告（旧名继续可用），只保证新名是唯一可见写法。

## 10 执行清单（给别人照做，按序）

前置：`git` 不在 PATH，先 `$env:PATH = "C:\Program Files\Git\cmd;$env:PATH"`；推送前另需 `$env:PATH = "C:\Program Files\nodejs;$env:PATH"`（否则 pre-push hook 报 `npm: command not found`）。仓库 `D:\Faicad\faijs`，分支 `main`，远端名 `gitcode`。

1. `git pull --rebase gitcode main`；确认 HEAD 为 `2b9f910e` 或其后代，工作区干净（只允许本文件未提交）。
2. S1：改 `anchor.ts` → `api/primitives.ts` → `primitives/brep-primitives.ts` → `packages/mesh/src/mesh/meshdata/parametric.ts` + `mesh/primitives.ts` → `shape/types.ts`。
3. 门禁：`npm run typecheck`；用 Node 宿主 `executeScript` 探针跑 §7 第 1–6、12–13 条（探针件一次性，跑完删）。
4. S2：重写 `api/align/index.ts`；改 `scan-occt-op-coverage.ts` allowlist；改 `revolve` 参数名（`sketch/builder.ts` + `api` 侧）。
5. 门禁：§7 第 7–11、14 条 + `npm run scan:occt-ops` + `npm run check-api-coverage`（删掉 `ALIGN_*` 等导出后基线需同步）。
6. S3：新写一个 quote-aware codemod 脚本（按 §5.2 五条规则；放临时目录，**不提交**），先 dry-run 打印逐文件改动摘要，确认无误再 `--apply`；随后手工处理变量尺寸与 `alignTo` 旧形态。
7. 门禁：`cd packages/core; npx vitest run --reporter=dot <受影响文件>`（`packages/mesh` 的测试在 `packages/mesh` 下跑），分批 ≤30 文件——全套 `npx vitest run` 会挂住不结束，不要跑；`--reporter=basic` 在 vitest 4 不存在。
8. S4：改 `op-index` / `api-contract` / inventory 源；`npm run gen:surface`；`npm run gen-ops-api-inventory`；`npx tsx scripts/verify-translation-pairing.ts --write`；最后 `npm run doc-sync` 全绿。
9. S5：全量分批基线；`git add` → 单条 commit（代码 + 文档同一提交）→ `git pull --rebase gitcode main` → `git push gitcode main`。
10. 全程禁止 `git stash`；遇 `pull --rebase` 冲突自行解决；不得改 git 配置与远端。
## 11 实施记录（2026-12-15 落地，含实测数据与残留）

### 11.1 已落地的语义

| 事情 | 结果 |
|:--|:--|
| 基元落位 | 唯一参数 `pnt`，公式 `bbox_min = pnt + nativeMinOffset`；box `0`、cylinder/cone `(−r,−r,0)`、sphere `(−r,−r,−r)` |
| 旧参数 | `align` / `centered` → `E_ARGS_REMOVED`；`at`（sphere `center`）静默等价 `pnt`，双写异值 → `E_ARGS_DUP` |
| 删除的符号 | `AlignMode` / `AlignSpec` / `ResolvedAlign` / `ALIGN_*` / `E_ANCHOR_CONFLICT` / `assertAnchorParams` |
| `alignTo` | `alignTo(shape, { x: ['min'|'center'|'max', target], ... })`；锚点与目标必填；空计划 `E_ALIGNTO_EMPTY`；多轴合成一个平移；bbox 缺省走内核、纯网格退化三角统计；brep/mesh 双链路可用，PMI 同步登记 |
| `cad_mesh` | 新增 `alignTo`（清单 18 → 19），委托 core 实现后贴回 unit/name |
| `revolve` | 轴点参数改名 `axisPoint`，旧名 `at` 静默兼容、文档零出镜 |
| 参数面 | `segments` 只属 mesh 曲面图元；`nRad` 不进 core |

实测（Node 宿主 `executeScript` + `measure:{spec:['bbox']}`，探针脚本跑完已删）：

- `box(10,10,10)` → `[0,0,0]..[10,10,10]`；`{pnt:[0,0,5]}` → `z 5..15`；`{at:[0,0,5]}` 同解
- `cylinder(5,10)` → `x/y −5..5`、`z 0..10`；`{pnt:[10,0,0]}` → `x 5..15`
- `sphere(5)` → `−5..5` 三轴；`{center:[0,0,15]}` 同解
- `alignTo(box, {x/ y/ z:['center',0]})` → `−5..5`³；`{x:['max',100]}` → `x 90..100`，其余轴不动，输入不被改写

### 11.2 迁移做法

引用式补偿迁移（不是改断言）：`pnt = at + offset(align, size) − nativeMinOffset`。三轮叠加共动 282 个测试/fixture 文件；`test/lang/`、`packages/tests/**/*.fai.js`、`packages/mesh/test/mesh/mesh-api.test.ts`、`packages/demo/**` 都按同一公式迁；`box({size: N})` 这种简写按三轴同尺寸展开，`align:'min'` 落到 `pnt:[0,0,0]` 时整段 options 直接删掉（新默认就是角点在原点）。

### 11.3 基线（本次实测）

| 范围 | 结果 |
|:--|:--|
| `npm run typecheck` | 通过 |
| `packages/core` 全量分批 | 通过，除下列既有缺陷 |
| `packages/mesh` | 47 文件全通过 |
| `npm run doc-sync` | 全绿（含 translation-pairing 17 对） |
| `npm run check-api-coverage` | 通过（基线去掉 5 个已删符号，`alignTo` 缺口改为 `plan`，登记 `sphereBrep.center` 别名盲区） |
| `npm run gen:surface` / `gen-ops-api-inventory` / `scan:occt-ops` | 已重生成并提交 |

`drill-up-to.test.ts` 的 9 例历史失败随本改动**转绿**：旧测试假定 `box(10,10,20,{centered:false})` 跨 `0..10`，而旧默认是 XY 居中；新语义裸调即角点在原点，测试意图与实现终于一致。

### 11.4 与本次改动无关的既有缺陷（未修，另案）

1. `test/brep/engine/brepkit-batchC-fix.test.ts` 与 `multi-engine-op-parity.test.ts`：brepkit 三个版本 `pocket`/`boss` 抛 `E_PROFILE_OPEN`。
2. `packages/tests`（e2e）整体跑不起来：`faijs/_support/editor-runtime.ts` 的 `createEditorRuntime(ports, mode)` 把 `mode` 传进了 `createRuntime(ports, libs)` 的第 2 参，触发 `'cad' in 'brep'` TypeError。`createRuntime` 的 `(ports, libs, options)` 签名自 2026-10-08 生效，该 helper 自 2026-10-13 起未跟进——约两个月的既有断裂，不是本次语义改动的结果；另有 29 处测试直接以同样形态调用。修它需要单独一轮：`createRuntime(ports)` + 引擎走注册表，并重录受影响的 golden。
