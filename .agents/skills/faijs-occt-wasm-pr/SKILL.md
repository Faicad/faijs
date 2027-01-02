# Skill: faijs 给 occt-wasm 提上游 PR

当 faijs 需要 OCCT 能力、需要修改 occt-wasm 的封装或绑定、或准备向 occt-wasm 上游仓库提交 PR 时，遵守以下流程。

## 仓库与远端

- faijs：当前 faijs 仓库；依赖 npm 上已发布的 `occt-wasm`（根 `package.json` 固定版本，`packages/core/package.json` 有 peer range）。
- occt-wasm：独立仓库，路径按当前工作环境确认。**不要把本机绝对路径、用户名、token 或固定账号写进技能、PR 或测试。**
  - `origin`：fork，用于开可见 PR 和跑 CI
  - `upstream`：第三方上游
  - 首次操作前用 `git remote -v` 确认实际远端和目录，不要假设账号或路径
- **先用户审查，再提上游**：未经用户明确审查通过，不创建或开启上游 PR。

## 一、接口边界：什么该放 occt-wasm，什么该放 faijs

**occt-wasm 只封装 OCCT 已有原语/API，尽量 1:1 透传。** 不要把它当成业务逻辑层。

放 occt-wasm：

- OCCT 已有、faijs 无法用现有 API 获得的新原语。例：`classifyPoint` 直接包 `BRepClass3d_SolidClassifier::Perform + State`。
- OCCT 单个 API 的原生 setter / 参数面。例：`BRepAlgoAPI_Splitter` 的 `fuzzyValue`、`glue`、`nonDestructive`、`checkInverted`。

放 faijs（不要动 occt-wasm）：

- 业务判定、容差策略、零体积 cut 正则化、no-op 判定、`keepDegenerate` 组合、bbox 快速排除、顶点/边采样等组合算法。
- 能用 occt-wasm 已有原语组合出来的后处理。例：`SimplifyResult` 的同域合并语义在 faijs 用已有 `unifySameDomain` / `unifySameDomainWithin` 完成，不在 occt-wasm 的 `split` 上加 `simplify` 参数。
- 便利门控和策略分支。例："是否调用某个 OCCT 方法"的 `simplify: boolean` 不是 OCCT 参数；这类开关留在 faijs TS 层。

判断口诀：**这段逻辑是不是某一条 OCCT API 本身的入参或行为？是→考虑 occt-wasm；不是→faijs。**

## 二、暴露 OCCT 可选参数前逐项审计

不要看到 OCCT 有 setter 就全部照抄。每个参数都要过四问（本次 `split` 的教训）：

1. **单一来源**：是否来自 OCCT 单个 API 的原生参数/setter？必须对照 OCCT 源码确认，不凭直觉。
2. **wasm 真生效且 JS 可控**：
   - 构建是否具备运行前提？单线程 wasm（无 `-pthread`、无 TBB、worker 线程数为 0）中 `runParallel` 是 no-op，不暴露。
   - 是否有输入边界保护？`useOBB` 对无界 `halfSpace` 会产生错误结果；要么像 `booleanOp` 那样加 `allFinite` 守卫，要么不暴露。
3. **结果可观察**：只返回 shape 的 `splitWithOptions` 暴露 `fillHistory` 是死开关。需要历史时另设 `<op>WithHistory`，遵循现有设计：参数 `inputFaceHashes` + `hashUpperBound`（`>0` 才收集），返回 `EvolutionData`（result + 面/边 modified/generated/deleted + indexed 映射等）；不要给 shape-only 入口加 `fillHistory` bool。
4. **不是自造门控**：`SimplifyResult(unifyEdges, unifyFaces, angularTol)` 的 3 个参数本身是 OCCT 原生参数，但既然 faijs 已有同域合并原语，整体不进 occt-wasm；就算要进，也不该再造 `simplify` 包装开关。

本次 `split` 最终只保留四项：`fuzzyValue`、`glue`、`nonDestructive`、`checkInverted`。

## 三、API 设计与代码实现约定

- **旧 raw ABI 不变**：保留 `split(shape, toolIds)`；新增 `splitWithOptions(...)`，旧调用方零改动。
- **TS 层自动分发**：`OcctKernel.split(shape, tools, options?)` 无 options 或 `{}` 走 `split`，否则走 `splitWithOptions`；`OcctWorkerProxy.split` 接收同一 options 类型。
- `SplitOptions` 等类型导出在 `ts/src/types.ts`；默认值对齐 OCCT 默认（如 `glue=Off`、`nonDestructive=false`、`checkInverted=true`；`fuzzyValue=0` 表示不调用 setter、保留 OCCT 默认容差）。
- 一次把该 API 的完整原生选项面审计完，避免后面反复改 occt-wasm；但审计不通过或属于 faijs 组合的项不要塞进去。
- 修改清单（以 split 为例）：
  - `xtask/src/codegen/config.rs`：新增 `MethodSpec`（`FacadeParam` 列表 + `setup_code`）
  - 运行 `cargo xtask codegen`，**必须再跑 `cargo fmt --all`**（否则未格式化生成文件会产生几千行 diff）
  - `facade/include/occt_kernel.h`：手写声明要同步更新（codegen 不改它，漏了会编译失败）
  - `facade/generated/*`、`crate/src/kernel_generated.rs`：生成文件，不手改
  - `ts/src/index.ts`、`types.ts`、`raw-types.ts`、`worker.ts`
  - `crate/src/occt-wasm.wasm.br`：每次 facade/generated 改动后必须从 CI 的 WASI artifact 刷新并提交，否则 `WASI build + stale-check` 失败
- 不要留无关改动：生成方法不需要 `clippy::fn_params_excessive_bools` 时不要保留该 allow；分支提交前把中间修补整理成单个 feature commit；一个 PR / commit 只对应一个功能或一个 API。
- `facade/generated` 被 `.gitignore` 但文件已被跟踪；修改后用 `git add -u`，不要 `git add facade/generated`（会提示 ignored）。

## 四、测试要求：每个保留选项都要有行为测试

不能只做"传了不报错"的冒烟。每个保留选项都必须有对照断言，证明传/不传产生可观察差异，并验证默认值等于 OCCT 默认。

本次 `test/split-options.test.ts` 的可复用模式：

- 两参数 `split(shape, tools)` 与 `split(shape, tools, {})` 兼容；
- `fuzzyValue`：近重合工具（重叠 `1e-5`）默认分 2 个 solid，`fuzzyValue: 1e-4` 合并为 1 solid 且 6 faces / 体积 1000；
- `glue`：融合相邻立方体 + 刀，`Off` = 2 solids/16 faces，`Shift` = 1 solid/10 faces/24 edges，`Full` = 1 solid/10 faces/22 edges，三者体积 2000 且 valid；
- `nonDestructive`：用 `subShapeHashes` 比较结果与输入共享的 vertex/edge hash 数量，`true` 比默认 `false` 共享更少（输入子形状不被复用/修改），几何一致且输入有效；
- `checkInverted`：`reverseShape` 得到的负体积 solid 分裂，默认（true）与 `false` 的 solid 数不同（2 vs 1），体积都保持 -1000 且 valid；
- 非法选项抛错（如 `glue: 99` 命中 `/glue/`）。

探索行为时可先写临时 vitest 打印结果，确认后删除临时文件，把断言写进正式测试。测试导入方式参照既有测试（动态 import `dist/occt-wasm.js` 与 `ts/src/index.ts`）。

## 五、本地先编译测试通过，再提交与开 PR

**铁律：任何分支必须先在本地用当前分支源码编译出 wasm 并跑通测试，之后才允许 commit、push、开 PR。CI 只做最终确认，禁止用 CI 暴露编译错误或测试断言错误。**

1. 开发前确认分支基于最新 `upstream/main`；在 faijs 仓库操作前遵循 faijs 自己的 git 规则（pull --rebase、提交/推送约定）。
2. 本地编译环境（首次一次性准备）：
   - Windows 不能直接运行 CI builder 里的 Linux Emscripten 二进制；在 WSL/Linux 下准备与 CI 相同的工具链和预编译 OCCT 库：
     - 从 `.github/workflows/build-wasm.yml` 引用的 builder 镜像（`occt-wasm-builder:latest`）提取 Emscripten 工具链和 `workspace/occt/build` 的预编译静态库/头文件；
     - 按当前仓库 `occt` 子模块 pin 的 commit 准备 OCCT 源码；生成头文件中写死的 builder 绝对 include 路径（如 `/workspace/occt/src/...`）要指向本地 OCCT 源码目录，确保编译能解析到与 CI 相同版本的源码；
     - 按 `scripts/fetch-rapidjson.sh` 准备 RapidJSON 1.1.0 头文件到 `3rdparty/rapidjson`（包含该脚本的 const-member 补丁）。
   - 不要求每次重建 OCCT 静态库；复用上述预编译库即可。首次准备完成后应保留本地缓存，避免每次重新下载/解压。
3. 每个 API 分支的本地编译与测试（必须在提交/推送之前完成）：
   - 在当前分支源码上重新编译 facade C++（`facade/src/*.cpp` + `facade/generated/kernel.cpp` + `facade/generated/bindings.cpp`，排除 `wasi_exports.cpp`），并链接预编译 OCCT 静态库，生成该分支专属的 `dist/occt-wasm.js` / `dist/occt-wasm.wasm`；不得使用旧 dist、其它分支的 dist 或 CI 下载产物替代本地编译。
   - 编译/link 参数对齐 `xtask/src/build.rs`：`-fwasm-exceptions -msimd128`、`-sEXPORT_ES6=1`、`-sMODULARIZE=1`、`-sEXPORT_NAME=createOcctWasm`、`--pre-js`/`--post-js`、以及 `wasm-opt` 等。
   - 用同一套 Emscripten 环境在本地构建 WASI 版本并刷新 `crate/src/occt-wasm.wasm.br`（`cargo xtask build-wasi` 或等价步骤），不要等 CI 产出后才补提交旧 wasm.br。
4. 本地验证命令（全部通过后才允许提交）：

   ```powershell
   cargo xtask codegen
   cargo fmt --all
   cargo clippy --all-targets -- -D warnings
   cd ts
   npm run build
   npx tsgo --noEmit
   npx tsgo --noEmit -p ../tsconfig.test.json
   npx vitest run ../test/<name>.test.ts
   npx vitest run
   cd ..
   npm run test:bundler
   node scripts/check-doc-snippets.mjs
   cd ts && npx tsgo --noEmit -p ../target/doc-snippets/tsconfig.json && cd ..
   ```

   - `cd ts && npm run build` 是必需的：`test/raw-access.test.ts` 等测试读 `ts/dist/index.js` 与 `ts/dist/occt-wasm.wasm`；不先构建会出现假失败。
   - 新 API 测试文件必须通过，完整 `npx vitest run` 也必须通过，范围与 CI `build-test` 对齐。
   - Windows 下 `npm run typecheck:docs`（`scripts/check-doc-snippets.mjs` 内 `npx` 子进程）可能本地误报；该脚本会先重新生成 `target/doc-snippets/`，随后用上面的 `npx tsgo --noEmit -p ../target/doc-snippets/tsconfig.json` 直接验证。
   - Windows 下 `test/reembed-wasmbr.test.ts` 依赖 bash 脚本与 symlink（会因路径转换/`EPERM` 失败），`npm run test:bundler` 的 Vite 检查会因 Windows 路径分隔符失败；这两项不是分支代码问题，需在 Linux/WSL 或 CI 上覆盖，但其余测试不得借此跳过。
   - 任一项失败就在本地修复并重跑，禁止先 push 让 CI 暴露问题。
5. 本地全部通过后，提交（一个 API 一个 feature commit，代码、测试、文档、`crate/src/occt-wasm.wasm.br` 一起提交；不要提交本地临时 `dist/` 产物）并推送分支到 fork `origin`。
   - `crate/src/occt-wasm.wasm.br` 必须在本地按当前分支重新构建 WASI wasm 后用与 `xtask` 相同的 Rust `brotli`（quality 11）压缩刷新；只做源码改动而不刷新该文件会导致 CI `WASI build + stale-check` 失败。
6. 让用户审查 diff 时，在 fork 开 OPEN PR（不是只发分支 URL；分支页可能看不出变更，也不要在审查前关闭它）：

   ```powershell
   $fork = gh repo view --json nameWithOwner -q .nameWithOwner
   gh pr create -R $fork --base main --head feat/<name> --title "..." --body-file <file>
   ```

7. CI 会跑：`Lint & Typecheck`、`build-test / WASM Build & Test`、`Browser Smoke Test`、`WASI build + stale-check`、`Crate integration tests (release)`、`osv-scanner`。全部通过才能汇报完成。
   - CI 里的 `occt-wasm-dist` 与 `occt-wasm.wasm.br-fresh` 产物可用于交叉核对，但不能反过来替代本地编译和本地 vitest。
   - 若 CI 失败，先用本地同一套编译/测试命令复现并修复，再重新推送；不要靠 CI 反复试错。
8. 用户审查通过并明确要求"提上游 PR"后执行：

   ```powershell
   $fork = gh repo view --json nameWithOwner -q .nameWithOwner  # 在 occt-wasm 仓库内，origin=fork
   $upstream = "<upstream-owner>/<occt-wasm-repo>"  # 从 upstream 远端确认
   $owner = $fork.Split('/')[0]
   gh pr create -R $upstream --base main --head "${owner}:feat/<name>" --title "..." --body-file <file>
   ```

   创建后检查 `gh pr checks <n> -R $upstream` 直到全绿；fork PR 可注明被上游 PR 取代后关闭。
9. 若 `gh pr edit` 报 token 缺 `read:org`，改用 API 改标题/正文：

   ```powershell
   gh api --method PATCH repos/<owner>/<repo>/pulls/<n> -f title="..." -F body=@<file>
   ```

10. **上游未发版前，faijs 不准调用新 API。** faijs CI 使用 npm 上已发布的 `occt-wasm`；等上游 merge 并 release 后，按 `.agents/skills/faijs-occt-wasm-upgrade/SKILL.md` 完成全仓版本升级（所有 package.json 声明、lockfile、CDN 元数据、引擎分类台账与覆盖快照），再在 `packages/core/src/api/split.ts` 传 options、补 faijs 测试并跑 faijs CI。

## 六、PR 说明写法

- 英文；面向通用 CAD/OCCT 用户，**不出现 faijs 等内部下游项目名**。
- 只写本 PR 的改动、兼容性与测试/CI。
- **禁止**写自己之前犯的错、被删掉的功能、"为什么不做某功能"之类内部说明或自我辩解（错误示例："Post-build simplification is intentionally not included..."）。
- 模板：

```markdown
## Summary

<当前 API 缺什么；本 PR 新增什么入口；旧 raw ABI 是否保持不变>

The options forwarded are the ... setters that change ...:

- `fuzzyValue` -> `SetFuzzyValue` (...)
- `glue` -> `SetGlue` (...)
- ...

The TypeScript `split(shape, tools, options?)` dispatches to plain `split` when no options are given and to `splitWithOptions` otherwise. `OcctWorkerProxy.split` accepts the same options.

## Tests

`test/split-options.test.ts` covers:

- ...
CI: Lint & Typecheck, WASM Build & Test, Browser Smoke Test, WASI build + stale-check, Crate integration tests (release).
```

## 相关文件

- `.agents/skills/faijs-npm-publish/SKILL.md`：faijs 自身 npm 发布流程
- `.agents/skills/faijs-occt-wasm-upgrade/SKILL.md`：升级 occt-wasm 版本时全仓同步清单
- `AGENTS.md`：faijs 仓库通用规则
- `xtask/src/codegen/config.rs`（occt-wasm 仓库内）：生成方法的权威配置
- `test/split-options.test.ts`（occt-wasm 仓库内）：本次选项行为测试范例