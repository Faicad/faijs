# 从 npm 发布包中彻底移除 three.js —— 分析与实施计划

> 方案出处：claude-opus-6 + WorkBuddy
> 写作日期：2026-12-17
> 范围界定：**只针对发布到 npm 的包产物（tarball 内的 package.json 依赖声明 + 入包文件）**。`packages/demo`（private）排除在外，其查看器仍可自由使用 three。
> 取证口径：仅依据当前工作区源码 / 配置 / `package.json` / `package-lock.json` 与 `npm pack --dry-run` 实扫结果；不引用历史方案文档。

## 实施结果（2026-12-17 已落地）

用户拍板：three.js 只允许测试与 private demo 使用，其余一律禁止；能移除的依赖全部移除。据此在本文方案基础上进一步完成：

1. **golden 固化，删除 `three-162`**：三个 parity 测试的 three r162 参照输出由 `scripts/collect-three-r162-golden.mjs` 预采集为测试内常量（`test/**/three-r162.golden.ts`，含固定输入与来源说明）。每个用例自带输入，测试遍历用例把输入喂给自研实现逐位比对（`Object.is`），不依赖 three 包、不依赖 PRNG 顺序。
2. **依赖清零**：删除 core dev 的 `three-162` + `@types/three`、root dev 的 `@types/three`、两份 `three-162.d.ts` shim；viewer 的 peer/dev/keywords three 已在上一步删除。刷新 lock 后 `three-162` 解析条目消失，`three`/`@types/three` 仅因 private demo 保留。
3. **守卫更新**：`three-surface.test.ts` 改为断言"three/three-162/@types/three 全部不在 core 依赖 + parity 测试不 import three + golden 文件存在"；新增 `scripts/check-no-three-published.mjs`（发布包零 three 门禁，含 7 例自测）接入 CI。
4. **验证**：core parity 44 例、three-surface 13 例、mesh parametric 4 例 + extrude 6 例、typecheck、ghost-deps、lockstep、zero-three 门禁全部通过；`npm pack --dry-run` 确认 viewer tarball 零 three 字样。

> 下方为原始分析与实施计划（保留作决策依据）。

---

## 0. 结论摘要

把范围收敛到"发布包"后，问题非常集中：

- **所有可发布包的 `dist/` 都没有 three 静态 import**（实扫含 dist 的 8 个发布包，`from 'three'`/`require('three')`/`three-162` 全为零）。运行时代码层面已经干净。
- **需要动手的只有 2 个包的 `package.json` 声明层**：
  - `@faicad/faijs-viewer`：**peerDependency `three`**（唯一的对外 three 依赖声明）+ dev 的 `three`/`@types/three` + keywords `three`。
  - `@faicad/faijs`（core）：dev 的 `@types/three`、`three-162`（别名指向 three）。
- **`three-162` / `@types/three` 是 devDependency**，只服务于三个 parity 测试与类型 shim，**不进发布产物、不构成消费者依赖**；但它们出现在 package.json 里，会污染"npm 包依赖里没有 three"的审计口径，需一并清理。
- **README 随包发布**：`npm pack --dry-run` 显示 viewer 的 `README.md`/`README.zh.md`/`README.i18n.yaml` 均入包（npm 默认包含 README，不受 `files` 字段限制），其中 3 处提到 `three` / `THREE`，需要同步改写。
- **root 的 `@types/three`** 属于 private monorepo 聚合器，不发布，但作为清理完整性的一环可一并移除。

一句话：**代码无需改，改的是声明、README 措辞，以及把测试参照基准 `three-162` 固化为 golden 常量。**

---

## 1. 发布边界与依赖全景

### 1.1 哪些包会发布

| 包 | name | private | 是否发布 | 带 three 声明 |
|---|---|---|---|---|
| `packages/core` | `@faicad/faijs` | 否 | ✅ | dev: `@types/three`、`three-162` |
| `packages/faijs-viewer` | `@faicad/faijs-viewer` | 否 | ✅ | peer: `three`；dev: `three`、`@types/three`；keywords: `three` |
| `packages/mesh` | `@faicad/faijs-mesh` | 否 | ✅ | 无 |
| `packages/cli` / `cam` / `gears` / `sheetmetal` / `fasteners` / `cq-compat-compare` | 各 `@faicad/*` | 否 | ✅ | 无 |
| `packages/demo` | `@faicad/faijs-demo` | 是 | ❌ 不发布 | `three`（**本次范围外，保留**） |
| `packages/fixtures` / `packages/tests` | — | 是 | ❌ | 无 |
| root | `@faicad/faijs-monorepo` | 是 | ❌ | dev: `@types/three`（private，可顺带清） |

### 1.2 逐条证据（发布相关）

**`@faicad/faijs-viewer`（核心整改对象）**

| 位置 | 内容 | 性质 |
|---|---|---|
| `package.json:45` | `"three": "^0.162.0 \|\| ^0.184.0"` in `peerDependencies` | **唯一对外 three 依赖**，消费者会被要求安装 → 必删 |
| `package.json:53,51` | dev `three` / `@types/three` | 开发期，需随测试基准一起清 |
| `package.json:18` | keywords `"three"` | 发布元数据，删 |
| `README.md:118` / `README.zh.md:118` | "peer `three` —— 由 faijs-extra 的 B 组 op 携带" | 入包，措辞已过时（extra 已并入 core，core 无 three）→ 改写 |
| `README.md:5` / `README.zh.md:5` | "no THREE, no DOM…" | 入包，描述返回值零依赖，**语义正确可保留**（非依赖声明） |
| `dist/*.js`,`dist/*.d.ts` | 注释 "no THREE or DOM in sight" 等 | 仅注释，非 import，不影响依赖；可保留 |

实扫确认：viewer 的 `src/` 与 `test/` **零 `from 'three'`**，peer 声明在代码层无对应使用，判定为**残留声明**。

**`@faicad/faijs`（core）**

| 位置 | 内容 | 性质 |
|---|---|---|
| `package.json:459` | dev `"three-162": "npm:three@^0.162.0"` | parity 测试基准（lock 解析 0.162.0）→ 固化后删 |
| `package.json:456` | dev `@types/three` | 配合别名 shim 的类型 → 删 |
| `test/support/three-162.d.ts` | `declare module 'three-162' { export * from 'three' }` | 类型 shim，随基准删除 |
| `test/math3d/three-parity.test.ts:12` | `import * as THREE from 'three-162'` | 逐位一致性测试（含 `REVISION===162` 自检）→ 改为 golden 常量 |
| `package.json:417-419` | `"./brep/export/threemf-pmi"` 导出子路径 | **3MF 格式，非 three.js**，不动（白名单） |

`core/src/` 逐文件实扫：仅注释提及 `THREE.Matrix4`/`THREE.Points` 等对照说明，无 import。

**root / lock**

- `package.json:77` dev `@types/three`：private 聚合器，不发布，可顺带清。
- `package-lock.json`：`node_modules/three`(6897)、`node_modules/three-162`(≈6901)、`node_modules/@types/three`(1912)、core 的 three-162 devDep(7574)。lock 不随单包发布，但清理后需 `npm install` 刷新以消除解析残留。

### 1.3 白名单（同名但无关，不动）

- `threemf-*` / `ThreeMFExportOptions` / `ThreeMFMaterial`（3MF 文件格式）。
- 注释里的 "no THREE"、"THREE.Matrix4 column-major"、"groups of three"、英文 "three outcomes / three family packages"。
- `scripts/` 里的英文 "three CI pipelines / three-way merge" 等。

---

## 2. 决策点（需拍板后实施）

- **D1 · 测试基准处置**（决定 devDependency 能否清零）
  - 选项 1（推荐）：把 three r162 的 golden 输出固化为测试内常量，删 `three-162`/`@types/three` 与 shim —— 发布包 package.json 彻底无 three 字样，验证能力保留（符合仓库"探针固化为测试、两值并钉"纪律）。
  - 选项 2：仅删 viewer 的 peer/dev/keywords，保留 core dev 的 `three-162`（devDep 不构成消费者依赖，但 package.json 仍有 three 字样）。
- **D2 · README 措辞**：推荐改写 viewer 的 peer `three` 条目为"返回值宿主无关、无 three 依赖"；`no THREE` 这类**断言返回值零依赖**的描述可保留。是否连这类字样也要清零（纯字面审计口径）请确认。
- **D3 · root `@types/three`**：推荐顺带删除（private，不影响发布，保持全仓一致）。

> 移除依赖本身**不改 `faijsVersion`**；若需发版，另按版本号升级流程（脚本唯一写入口）执行。

---

## 3. 分阶段实施步骤

**M0 · 立门禁（针对发布包）**
新增或扩展守卫脚本（如 `scripts/check-no-three-published.mjs`），对每个可发布包检查：
1. `package.json` 的 `dependencies` / `peerDependencies` / `optionalDependencies` / `keywords` 无 `three`/`@types/three`/`three-162`；
2. `npm pack --dry-run --ignore-scripts --json` 入包文件清单中，`package.json` 无上述依赖键、README 无 `peer three` 声明；
3. 发布包 `dist/**` 无 `from 'three'`/`require('three')`/`three-162` 静态引用；
4. 白名单放行 `threemf-*` 与纯注释字样。
接入 `ci.ps1`/`ci.sh`。**先跑一次记录当前失败项**作为基线（预期命中 viewer peer/dev/keywords、core dev、README）。

**M1 · 清理 viewer 对外声明（最关键）**
删除 `packages/faijs-viewer/package.json` 的 peer `three`、dev `three`/`@types/three`、keywords `three`；改写 `README.md`/`README.zh.md` 第 118 行的 peer 条目（按 D2）。

**M2 · 固化 core 测试基准（依赖 D1）**
按选项 1：将 `three-parity.test.ts` 中 three 参照输出固化为固定种子的 golden 常量数组，保留逐位 `Object.is` 断言与 r162 语义说明，删除 `import * as THREE from 'three-162'`；删除两份 `three-162.d.ts` shim 与 core dev 的 `@types/three`/`three-162`。若 D1 选选项 2，则本阶段只删 `@types/three`、`three-162` 之外不动测试（但 package.json 保留 three 字样，需在门禁白名单显式放行）。

**M3 · 清理 root 与刷新 lock（依赖 D3）**
删除 root dev `@types/three`；执行 `npm install` 刷新 `package-lock.json`，确认 three / three-162 / @types/three 解析条目消失。但注意 demo 仍声明 `three`/`@types/three`（范围外保留），因此 lock 中 `node_modules/three` 与 `@types/three` 会因子 workspace 依赖继续存在——此时验收口径应以"发布包 package.json 零声明 + tarball 零引用"为准，而非全仓 lock 清零。

**M4 · 验证与收口**
跑新门禁 → `npm run typecheck` → 受影响包单测（core parity、viewer）→ `npm run pack`（确认逐包 tarball 干净）→ 全量 CI（`scripts/ci.ps1`，只跑一次，之后只跑失败测试）。每个功能点完成按纪律自动提交并推送（先 pull 后 push，冲突自解；`git add` 用显式路径，不 `-A`）。

---

## 4. 验收标准

1. `node scripts/check-no-three-published.mjs` 全绿（新门禁）。
2. 对所有可发布包执行 `npm pack --dry-run --json`，其 `package.json` 依赖声明域（deps/peer/optional）与 keywords **零 three 字样**；README 无 `peer three` 声明。
3. 所有发布包 `dist/**` 无 three 静态 import（`grep -rn "from 'three\|from \"three" packages/*/dist` 为空，覆盖子路径）。
4. 若 D1 选项 1：core 与 viewer 的 `package.json` 无 `three`/`three-162`/`@types/three` 键；demo 的 private 声明按范围放行。lock 中 three 条目因 demo 保留可继续存在，不作清零要求。
5. core parity 测试仍全绿，golden 常量可独立复跑；viewer 测试全绿。
6. `npm run typecheck`、workspace 测试、`scripts/ci.ps1` 通过，stderr 零容忍。

---

## 5. 风险与回退

| 风险 | 应对 |
|---|---|
| 删 viewer peer `three` 后消费者旧代码仍依赖它透传 | viewer 源码零 import，返回值宿主无关；在 CHANGELOG/发布说明中标注 peer 移除，属主版本语义变化提示 |
| parity golden 固化后失去与新 three 版本对照能力 | 锁定 r162 逐位语义本就是测试目的；固化不降低对自研代码的约束 |
| `npm pack` 把 README 带入导致字面 three 残留 | 按 D2 改写 README；门禁用 dry-run 清单覆盖 README |
| npm 发布镜像 / node_modules 残留 three | 只靠 `npm install`/构建刷新，不手改 `node_modules` |
| 他人未提交改动与本次修改冲突 | 只动上述明确路径；显式路径提交，冲突自解到可跑通 |

---

## 6. 工作量与依赖顺序

`M0 → M1 → M2 → M3 → M4`；M1 是最关键且最小的一步（删一条 peer 声明即可解除对外依赖），M2 取决于 D1。done 判定以第 4 节六条门禁全绿为准。demo 的 three 使用不在本方案范围，保持现状。
