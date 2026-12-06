# Agent Note: Shape 几何方法面（链式建模，8 个 verb）

Status: implemented

[English](2026-12-06-shape-modeling-methods.md) | 中文

## Problem

链式建模（`let result = cad.box(20, 20, 20).fillet({ edges: '|Z', radius: 2 })`）是默认的书写惯用法，两个执行后端也已支持对非裸名 receiver 的成员调用求值（逐环节 await 结果）。但 Shape 实例上没有任何几何方法——只有外观/元数据/PMI 方法——几何链无从调用。各 verb 只存在函数式（`cad.fillet(shape, params)`），这使得链式惯用法成为等待发生的运行期 `TypeError`，语言层的链式支持缺少实体层对应物。

## Decision

`packages/core/src/api/modeling-methods.ts` 把首批 8 个高频 verb 挂成 Shape 实例方法：`fillet`、`chamfer`、`cut`、`join`、`intersect`、`hole`、`pocket`、`shell`。每个方法委托 `cad` 命名空间所服务的同一 `defineOp` 函数对象（单一实现，不重复造）：`cut` → `subtract`、`join` → `union`、`hole` → `drill`（圆柱孔语义），其余同名。方法签名 = 函数式签名去首参；方法是 async（引擎 op）、返回新 Shape 而非 `this`。

挂载在 `solid()` 里经注册槽（`api/modeling-attach.ts`）完成，不走静态导入：`shape → modeling-methods → op 模块 → define-op → shape` 是模块初始化环，而 op 模块在模块顶层就调用 `defineOp`，`shape.ts` 的静态导入会在 `define-op.ts` 求值中途求值 `fillet.ts`，撞上 `DUAL_OP_META` TDZ（4 个套件加载失败）。槽零依赖；`modeling-methods` 在模块求值时自注册进槽，求值边放在 `api-namespace`（`cad` 命名空间的构建先于任何 op 执行，attacher 在第一个 solid 产出前注册完毕）。槽未注册时原样放行——绕过 cad 命名空间直接调 op 模块产出的 solid 不带几何方法，与外观方法同一边界。

naming 同构由真实引擎测试钉住（`test/api/modeling-methods.test.ts`，19 个测试）：链式语句与手写嵌套形态共享同一条语句、同一求值序（receiver 先求值），因此血缘登记相同（首个注册的 op 拥有 anchor；后继环节跳过登记）、part 键 roleTable 相同（两种形态都是最后一次 `recordOutput` 落表）、面命名相同。钉比较覆盖体积、包围盒、roleTable 几何键（绝不比内核 hash——occt hash 是指针值，跨执行不定值）、血缘节点（op/inputs/outputs/provenance）与 `faceNaming`，横跨 check/vm/interpreter 三面，含双后端的混合链 `.fillet(...).setColor(...)`。`ShapeModelingMethods` 仅以类型导出，api-surface 快照零变化（已验证，零漂移）。

## Alternatives considered

- **`shape.ts` 静态导入方法面。** 否决：上述模块初始化环让 4 个测试套件死于 `DUAL_OP_META` TDZ；注册槽切断环，同时保持 `solid()` 是唯一挂载点。
- **Shape 上重复实现方法。** 否决：双实现会与 op 层漂移；委托同一 `defineOp` 对象使链式形态与函数式形态字面上是同一调用。
- **同步方法返回 `this`（外观先例）。** 否决：几何 verb 是产出新 Shape 的异步引擎 op；几何上返回 `this` 是错的。
- **`hole` 用 `punchHole`。** 否决：`punchHole` 是带 `on` 选择器的（params）轮廓打孔形态，不是 `(shape, params)`；`drill` 才匹配圆柱孔语义与签名。

## Consequences

- 链式惯用法在真实引擎上端到端执行，naming 与嵌套形态完全一致；展开链的宿主（见 expandChains note）拿到的逐环节语句，其几何与命名与手写代码逐项相同。
- `scripts/fix-import-extensions.mjs` 现在也改写 dist 里的裸 side-effect import（`import './x'`）——此前只覆盖 `from '...'` / `import('...')`，裸 import 的产物缺 `.js` 后缀，破坏构建产物的 Node ESM 加载。
- 运行时/命名空间路径之外的 solid（直接调 op 模块）在命名空间构建前不带几何方法；所有运行时路径都会挂载。
- 链式优先的 AI 可见面文档与示例清扫是后续工作，落地时携带自己的 note。
