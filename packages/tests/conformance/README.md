# faijs conformance 测试用例集

以「每个语法特性 + 每个脚本面 `cad.*` API 至少一个小案例」为口径的**完整性与一致性（conformance）**用例集。
它位于 faijs 仓内，是唯一事实源；`faijs-fusion` 与 `faijs-freecad` 只放薄 runner，读取本目录的用例并各自产出进度表。

## 目录结构

```
packages/tests/conformance/
├── README.md                 本文件
├── manifest.json             API 面快照：204 个脚本面 cad.* 符号（符号表生成）+ 用例目录约定 + faijsVersion
├── assets/                   conformance 资产（box_boss.step / cube-10x5x5.stl / boss-solid.brp / logo.svg / logo.dxf）
├── cases/
│   ├── ops/<name>.fai.js     204 个 API 各自的最小案例（文件名 = 符号名，manifest.ops 一一对应）
│   └── syntax/<id>.fai.js    语法特性正/负向案例 + <id>.json 元数据（kind/feature/doc/expect/requires）
├── run-core.mjs              faijs core 运行时 runner（occt-wasm BREP + manifold mesh ports + assetsDir + 默认字体）
├── reports/core.json         最近一次 core 运行报告（机器可读）
└── PROGRESS.md               faijs core 进度表（生成物）
```

下游两个项目的 runner 与进度表：

| 项目 | runner | 进度表（生成物） |
|---|---|---|
| faijs-fusion | `tools/conformance/run.mjs` | `tools/conformance/PROGRESS.md` + `report.json` |
| faijs-freecad | `tools/conformance/run.ts`（tsx） | `tools/conformance/PROGRESS.md` + `report.json` |

## 运行

```powershell
# faijs core
node packages/tests/conformance/run-core.mjs [--filter <substr>] [--out <json>] [--progress <md>]

# faijs-fusion（从 faijs-fusion 仓运行）
node tools/conformance/run.mjs [--filter <substr>] [--conformance <dir>]

# faijs-freecad（从 faijs-freecad 仓运行）
npx tsx tools/conformance/run.ts [--filter <substr>] [--conformance <dir>]
```

- 用例中出现的仓库相对路径（如 `cad.importStep({ path: 'packages/tests/conformance/assets/box_boss.step' })`）由 runner 统一 `chdir` 到 faijs 仓根解析，保证三个项目语义一致。
- 资产类用例使用资产名/`cad.asset('<key>')`，资产放在本目录 `assets/`。

## 状态口径

- **通过**：用例按契约执行成功（正的被接受且跑通；负的被拒绝且诊断码符合 `docs/language-design.md` §2 的契约）。
- **失败**：实现与用例契约不符（抛错、被误接受、诊断码不符、转换崩溃）。
- **暂时 gap**：转换项目前显式做不到的能力（`FcGapError` 未登记 callee、generation issues 等）。
  **gap 只是暂时的待办，必须解决，不是合法终态。**
- **降级（frozen / computed）**：已通过但依赖 STEP 冻结或 Shape 缓存兜底（fusion 的 `frozen`、freecad 的 `computed`）。
  在进度表里单列，待逐步升级为原生/重建/组合对象。

## 语法特性清单（`cases/syntax/`）

- 正向（`pos-*`）：容器形态（`export default async (cad) => {}`、`// apiVersion: 1`）、注释、`let` 重赋值（cad op）、解构、
  参数折叠与单位常量（MM/CM/INCH、DEGREE）、二元/三元/模板/逻辑/一元表达式、嵌套调用、语句变量表达式、
  顶层 `if/else`、顶层函数定义（if/else 体、局部 let/const/var、嵌套定义、命名选项绑定、解构返回、多位置参数、数组返回、重赋值/副作用调用）、
  链式 shape 方法与 sketch builder、成员方法调用、顶层 `return { shape }` / `return [ { shape } ]`、`await` 剥离、
  JS 安全全局（Math/Number/String/Boolean/JSON/Date/Object/Array/parseInt）、Unicode 标识符、遮蔽全局、
  纯数据箭头（map 推导）、数组索引、已注册命名空间 `import`、pattern 别名 `kind`/`type`、spread 折叠。
- 负向（`neg-*`）：`for / for-in / for-of / while / do-while / switch / try-catch / try-finally / throw / label / break / continue`
  （契约 `E_CONTROL_FLOW`）、动态 `import()`（`E_IMPORT`）、`eval` / `new Function` / `new` / 非法 `export`（`E_SYNTAX`）、
  函数体内 import、非连续 import、未注册命名空间 import（`E_IMPORT`）、函数体内调用本地函数、重复函数名（`E_STATEMENT`）、
  顶层调用未定义函数（`E_REFERENCE`）、未声明选项键（`E_ARGS_UNKNOWN_KEY`）、别名冲突（`E_ARGS_CONFLICT`）、
  未知别名取值、自由标识符（`SEC_FREE_IDENT`）、保留单位名赋值/声明（`SEC_RESERVED_ASSIGN`）、const 重赋值、class、with、解构形参。

元数据 `<id>.json` 字段：

```json
{
  "id": "neg-for-loop",
  "feature": "for loop rejected",
  "kind": "negative",
  "doc": "docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW)",
  "expect": { "rejected": true, "codes": ["E_CONTROL_FLOW"] },
  "requires": ["registered-lib"]
}
```

- `expect.rejected=false`：必须被接受并执行成功。
- `expect.rejected=true`：必须被拒绝；`codes` 非空时诊断码必须命中其中之一，缺省（或空数组）表示任意诊断均可。
- `requires`（可选）：需要 runner 额外提供的能力（如 `registered-lib` → faijs core / fusion 的 executor 注册了 `mylib: { inc }`；freecad 暂未提供则记为暂时 gap）。

## 新增/维护用例

- 新增/改名 API：更新符号表后重生成 `manifest.json`（`ops` 必须是符号表的全量有序列表），并为每个新符号补 `cases/ops/<name>.fai.js`。
- 新增语法特性：在 `cases/syntax/` 加 `<id>.fai.js` + `<id>.json`，在 `feature`/`doc` 里写明契约出处与期望码。
- runner 会用 `manifest.ops` 与 `cases/ops/*.fai.js` 做双向比对，缺失/多余都会在报告中列出。