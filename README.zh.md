# @faicad/faijs

[English](README.md) | 中文

Faicad CAD 执行引擎，面向 AI 辅助建模：包含 `faijs` 脚本语言 parser、BREP 几何层、独立网格命名空间以及 `CadRuntime` 编排器。脚本表达建模意图，引擎在选定的 BREP 内核上执行。

## 语言与执行模型

`faijs` 是合法的 JavaScript 子集，仅保留 `if`/`else` 控制流；其余控制流（`for`/`while`/`do`/`switch`/`try` 等）在任意 AST 位置拒绝。脚本经 acorn 解析、编译为零 import 的 ESM 模块，由 JS VM 执行（不使用 `eval`/`new Function`）。

## 架构分层

- **L0 文本层**（`src/lang/`）：parser、元数据提取、符号表、静态预检。
- **L1 几何层**：BREP 引擎链（`src/brep/`，OCCT 与 smlib）与 BREP 建模命名空间。
- **L2 编排**（`src/cad-runtime/`）：`CadRuntime` + `HostPorts`。
- **L3 宿主**（`src/node-host/` / `src/browser-host/`）。

## 命名空间

- `cad` —— 可移植建模面。每个成员都带显式 `kernel` 标记（`'common' | 'occt' | 'smlib'`）；smlib 只部分支持的 op 带 `partial: true`。
- `occt` / `smlib` —— 引擎独占原生方法，按各自 wasm 包类型声明静态生成。共同能力有意不放入；可移植脚本请用 `cad`。
- `cad_mesh` —— 独立网格建模命名空间（`@faicad/faijs-mesh`）；BREP 与网格只通过 `cad.fromMesh`（网格 → BREP，有损）与 `cad_mesh.fromBrep`（BREP → 网格）两条跨界 op 交互。

## 引擎兼容预检

`faijs check <script> --engine <occt|smlib>` 逐语句静态报告引擎兼容性：`ok`、`partial`、`unsupported`、`unknown`。`partial` 表示该 op 在 smlib 上仅部分支持，具体参数能否执行需实际运行验证；`--strict` 将任何非 `ok` 结果视为阻断。

## 约定

单位毫米，+Z 向上，角度用度。

## 入口

| Import | 内容 |
|---|---|
| `@faicad/faijs` | 全量 API（L0–L3，含 Node host） |
| `@faicad/faijs/browser` | 浏览器安全子集（无 `node:*`） |
| `@faicad/faijs/node` | Node host 入口 |
| `@faicad/faijs/sdk` | 第三方库开发面（零重依赖） |
| `@faicad/faijs/symbol-table` | 内置 `cad` 符号表与宿主扩展注册入口 |

## 文档

- 接口契约：`docs/api-contract.zh.md`
- 语言设计：`docs/language-design.zh.md`
- 草图契约：`docs/sketch-contract.zh.md`
- 第三方库开发：`docs/library-dev-guide.zh.md`
- 归档格式：`docs/fai-zip-format.zh.md`