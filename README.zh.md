# @faicad/faijs

[English](README.md) | 中文

Faicad CAD 执行引擎——`faijs` 语言 parser、BREP 几何运算（`cad` 命名空间）与独立的网格命名空间（`cad_mesh`，`@faicad/faijs-mesh`），以及 `CadRuntime` 编排器。

- **L0 文本层**（`src/lang/`）：`faijs` 是合法的 JavaScript 子集，仅保留 `if`／`else`（顶层与函数体均可），其余控制流（`for`/`while`/`do`/`switch`/`try` 等）在任意 AST 位置拒绝。脚本经 acorn 解析、编译为零 import 的 ESM 模块，由 JS VM 执行（不使用 `eval`/`new Function`）。
- **L1 几何层**：`cad` 命名空间只有 BREP（`src/brep/`，OCCT）；网格运算在独立的 `cad_mesh` 命名空间（`packages/mesh`，manifold-3d），两面之间只有 `cad.fromMesh`（网格 → BREP，有损）与 `cad_mesh.fromBrep`（BREP → 网格）两条跨界 op。
- **L2 编排**（`src/cad-runtime/`）：`CadRuntime` + `HostPorts`。
- **L3 宿主**（`src/node-host/` / `src/browser-host/`）。

几何之外的建模能力（契约：`docs/api-contract.md` §12；清单：`docs/ops-api-inventory.md` §2.5、§8.25、§8.38、§8.41）：

- **装配约束**：约束求解层接受 `mate` / `align` / `coincident` / `concentric` / `distance` / `angle` / `parallel` / `perpendicular` / `fixed`（另有世界锚定 `fixedPoint` / `fixedAxis` / `fixedRotation`），由内置链式求解器或 CadQuery 语义的全局求解器（Levenberg–Marquardt）求解；输出为逐成员终态位姿。
- **运动关节与运动查询**：带限位的单 DOF `revolute` / `prismatic` 运动副（`assembly({ joints, drive })`；多 DOF 类型显式拒绝、绝不静默降级）；解算位姿经 `ExecutionResult.kinematics` 输出；纯查询 op `cad.jointTrajectory`、`cad.inverseKinematics`、`cad.mechanismDOF` 补全运动面。
- **外观 / 材质**：`Shape` 实例方法 `setColor` / `setMaterial` / `setOpacity` / `setAppearance` / `getAppearance` 携带 JSON 可序列化的 `PbrAppearance` 贯穿 mesh 与 BREP 双链路；下游几何默认继承第一个携带外观的几何输入。

单位：毫米，+Z 向上，角度用度。契约文档：`docs/api-contract.md`、`docs/language-design.md`、`docs/sketch-contract.md`、`docs/fai-zip-format.md`。

## Entry points

| Import | Contents |
|---|---|
| `@faicad/faijs` | 全量 API（L0–L3，含 Node host）；内置 `cad` 库 op 在此重导出 |
| `@faicad/faijs/browser` | 浏览器安全子集（无 `node:*`） |
| `@faicad/faijs/node` | Node host 入口 |
| `@faicad/faijs/sdk` | **第三方库开发面**（零重依赖） |
| `@faicad/faijs/symbol-table` | 内置 `cad` 库的符号表，以及宿主用来登记库函数名的扩展注册入口 |

编辑器扩展 op 是 `@faicad/faijs` 的子路径（2026-10-13 合并进 core）。**它不是标准库，也不属于 faijs 语言核心库**：这些 op 原本为 3d_editor 应用编写、满足该应用的特定需求，其他应用原则上不应依赖它：

| Import | 内容 |
|---|---|
| `@faicad/faijs/extra` | 编辑器 op（`fai_drill` `fai_extrude` `fai_split` `group` `assembly` `copy` `load`）与创建器（`text` `svgExtrude`），含 svg／3D 文字预览辅助函数 |
| `@faicad/faijs/extra/browser` | 浏览器／worker 入口——同一份面 |
| `@faicad/faijs/extra/editor-ops` | 不含创建器的编辑器 op：只用 three 基础 API，不触达 `three/examples`——供不得打包 addons 的宿主使用 |

## Developing a third-party library (`@faicad/faijs/sdk`)

`.fai.js` 脚本可以 `import * as gear from 'my-lib'` 并调用 `gear.makeSpurGear(...)`；宿主加载你的模块（`import(url)`）并在任何 check/execute 之前通过 `CadRuntime.registerLib(binding, module)` 注册。已发布示例：`@faicad/faijs-gears`（15 个齿轮工厂，CadQuery 逐字移植）。

你的模块是一个导出函数的普通 ESM 文件——通过 SDK 入口编写：

```ts ignore-check
// my-lib.mjs
import { solid, fromBrep, keep, getBackends, CONTRACT_VERSION } from '@faicad/faijs/sdk'

// Optional but recommended: pin the runtime contract version (registerLib validates it).
export const contractVersion = CONTRACT_VERSION

// Library functions follow the faijs source signature: (inputShapes…, params) — no hidden args.
export function makeSpurGear({ module = 2, teeth_number = 24, width = 8 } = {}) {
  // Shapes you produce MUST be created through the constructors so the engine
  // recognizes them (identity table) and can union/drill/extrude them downstream.
  const mesh = buildSpurGearMesh(module, teeth_number, width)
  return solid(mesh)
}

export function cutGear(input, { module: m, teeth }) {
  const { csg } = getBackends() // kernel / csg / sdf / fonts / assets are injectable resources
  const result = cutTeeth(input, m, teeth)
  // BREP chain: register the OCCT handle so hasBrep()/brepOf()/STEP export work.
  return fromBrep(result.mesh, { solid: result.solid, faceEvolution: result.faceEvolution })
}
```

Contract points:

- **Signature form**: `(input, params)` — matches the faijs source form; the engine calls `ns.<callee>(inputs..., args)` with the args object merged, exactly like the built-in `cad.*` ops. No hidden `exec` parameter.
- **Shape identity**: every returned shape must come from `solid(mesh)` / `fromBrep(mesh, holder)` / `compound(children)`; otherwise the engine treats it as an opaque value and downstream geometry ops (union, drill, …) reject it.
- **`keep(...shapes)` / `keepHidden(...shapes)`**: call inside your function body to declare which input shapes stay visible / hidden after your op (replaces the old per-op `keep` type annotations).
- **`contractVersion`**: export it (matching `CONTRACT_VERSION`) so `registerLib` can reject incompatible versions loudly instead of silently misbehaving.
- **BREP 单链**：`hasBrep(shape)` / `brepOf(shape)` 用来判断输入是否在 BREP 链上；`defineOp` 声明的 op 只走 BREP 链，非 BREP 输入在执行前静态拒绝，绝不在运行时 try/catch 降级到 mesh。

Loading is the host's job (URL → `import(url)` → `registerLib`); the SDK never loads modules itself and ships with **zero heavy runtime dependencies** (no `three`, `occt-wasm`, `manifold`, `node:*`) — enforced by a dist guard test.
