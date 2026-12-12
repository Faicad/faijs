# faijs CI 现状与后续处理（2026-12-12 全量一轮）

> 报告出处：本地 `scripts/ci.ps1 all` 一轮全量执行 + 失败短路后逐项补跑；结论只对应此刻代码状态。
> 写作日期：2026-12-12
> 基线：`main` @ `977ded98`（工作区含该提交后的句柄生命周期改动，已推送 gitcode main）。
> 范围：只记录现状、归因与后续处理清单，不含实施方案。

## 0. 结论速览

| 步骤 | 结果 | 关键证据 |
|---|---|---|
| 1/8 `npm run lint` | 通过 | 未出现在失败清单 |
| 2/8 `npm run typecheck`（根 + workspaces） | **失败** | `packages/core/test/sketch/conic-rational-bezier-probe.test.ts` 8 个类型错误 |
| 3/8 `npm run build` + 测试内核夹具 | 通过 | — |
| 4/8 `@faicad/faijs` 测试 | **失败** | CI：watchdog 1500s 预算耗尽被强杀（`screw-op.test.ts` 单文件 567s）；手动全量复跑：538 文件 5 失败 / 532 通过（见 2.2） |
| 4/8 `@faicad/sheetmetal`（22 文件） | 通过 | — |
| 4/8 `@faicad/faijs-gears`（4 文件） | 通过 | — |
| 4/8 `@faicad/faijs-fasteners`（13 文件） | 通过 | — |
| 4/8 `@faicad/faijs-tests`（87 文件） | **失败** | 1 文件失败 / 84 通过 / 2 跳过；`blocks.test.ts` 5 个用例 |
| 4/8 `@faicad/faijs-demo` 单测（2 文件）+ `test:install` | 通过 | — |
| 5/8 守卫集 | **失败** | 停在 `check-platform-imports`：`sketch/bspline-edit.ts` 违反 R1 |
| 6/8 demo e2e（dev server） | **失败** | 2 失败 / 2 flaky / 19 通过，34.1 分钟 |
| 7/8 demo e2e:preview（CDN/importmap） | 通过（1 跳过） | CDN 不可达，脚本自身 skip |
| 8/8 `npm run doc-sync` | **失败** | 停在 `verify-agent-note-format`：两份 2026-12-12 bug-fix 决策记录格式不合规 |

总耗时 5327.9s（约 89 分钟），6 个步骤失败。**没有任何一项失败落在本次句柄生命周期改动新增或修改的代码上**；归因见第 3 节。

上表是当日那一轮的原始结果。写作后已经修掉的项：2.1（`9881de0f`）、2.4（`58c84756`）、2.3（`fix(tests)` 提交，见 2.3），修复证据各自写在小节里，表不改写。

## 1. 这一轮 CI 是在什么状态下跑的

工作区包含句柄生命周期改动（`nativeLifetime: 'eager' | 'gc'`，缺省 `'eager'`）与方案文档修订，跑完 CI 后才提交为 `977ded98`。因此本轮结果等价于"该提交 + 当时工作区"的一次全量验证。

两个环境事实影响判读：这台机器当时负载很高（同轮 e2e 的 4 个用例靠 retry 才通过，另有 2 个用例在截图/下载处 120s 超时）；`ci.ps1` 的守卫与 doc-sync 步骤内部是 `&&` 串联，任一检查失败即短路，后面的检查在本轮**没有被执行**（第 3.7 节是补跑结果）。

## 2. 失败项逐条归因

### 2.1 typecheck：8 个错误全在一个既有探针文件

错误都是同一类：`occt-wasm` 不再导出 `CurveData`，`OcctKernel` 上没有 `curveData`——共 1 个 TS2305 + 7 个 TS2339，全部位于 `packages/core/test/sketch/conic-rational-bezier-probe.test.ts`（该文件最后一次改动是 `f4095ef9`，2026-12-09，早于本次改动）。根目录 `tsc --noEmit` 不覆盖该测试目录，所以 pre-push 钩子的 typecheck 能通过、CI 的 workspace typecheck 不能——这是两道门的范围差异，不是本次改动引入。

处理方向：按当前内核面改写该探针（`curveData` 已不存在，改用现成的曲线查询面），或判定探针过期后删除；不要靠排除文件让门禁变绿。

**已按第一种办（`9881de0f`）**：`CurveData` 换成 `NurbsCurveData`，5 处 `kernel.curveData(edge)` 改为 `curveType` + 参数采样（`curveParameters` / `curvePointAtParam`），断言从"曲线数据块"改成"采样几何"（含 probe 6 的椭圆半轴改用首点/四分点量）。8 项通过；`packages/core` 的 `tsc --noEmit` 从 8 个错误降到 0。

### 2.2 `@faicad/faijs` 测试：CI 里是 25 分钟预算耗尽；手动全量复跑 538 文件 5 失败

CI 里 watchdog 在第 1500s 强杀进程树（`child exit code=1`），没有任何用例报错。耗时集中在少数重 op 用例：`test/api/screw-op.test.ts`（14 个用例）单项 567s，`test/extra/ops/fai-drill-brep-semantics.test.ts` 192.8s，螺纹/轴承族用例普遍 20–90s/条。

为了分清"预算不够"和"真的有断言失败"，我在本机去掉 watchdog 预算、手动跑完整 core 套件。第一轮（加固测试之前）是 `538 文件：7 失败 / 530 通过 / 1 跳过`，耗时 1920.8s；其中 2 项是本次新增用例的稳定性缺陷（见下文），修掉后第二轮为 `538 文件：5 失败 / 532 通过 / 1 跳过`，10 个用例失败，耗时 1234.3s——**比 1500s 预算只剩约 18% 余量**，仍是边缘状态。5 个失败文件当时判为既有问题：

| 失败文件 | 用例数 | 当时归因 |
|---|---|---|
| `test/sketch/conic-rational-bezier-probe.test.ts` | 5 | 内核面过期（`kernel.curveData is not a function`），与 2.1 同一根因 |
| `test/brep/export/step-export.test.ts` | 2 | 颜色/label 断言，OCCT 5.24.1 行为变化 |
| `test/api/export-stl-brep.test.ts` | 1 | STEP/3MF 层级 PRODUCT 数断言 |
| `test/api/sweep-kernel-behavior.test.ts` | 1 | K6b rightCorner 折线断言 |
| `test/brep/engine/phase0-kernel-probes.test.ts` | 1 | 内核历史族数量断言 |

**后续复核推翻了后四行的归因**：这台机器的 `node_modules/occt-wasm` 实际装的是 **5.6.0**，而 `package.json` 与 `package-lock.json` 都要求 **5.24.1**（本地树陈旧，不是代码问题）。`npm install` 把内核补到 5.24.1 后，上述 4 个文件 106 项全过（含 K6b、PRODUCT 数、历史族 21 项、两处颜色断言）——所谓"既有断言失败"全是旧内核造成的假红。教训写在这里：**判定"环境 vs 真失败"之前先核对实际装载的内核版本**，否则会把陈旧依赖记成回归。

补 5.24.1 后的完整 core 复跑（本机空闲，无其它任务）：`538 文件：1 失败 / 536 通过 / 1 跳过`，5943 项里 5873 通过 / 69 跳过，**耗时 1635.3s**。两个结论：

- 唯一失败是 `test/brep/svg/svg-to-solid.test.ts > logo111.svg > should produce a solid with non-zero volume`；单独跑该文件 20 项全过（`465.4s`），说明是全并行下的负载敏感抖动，不是确定性缺陷——但它出现在"体积必须非零"这种硬断言上，值得单独盯（第 5 条）。
- 1635s 已经**超过 1500s 的 watchdog 预算**，而且这是在 5.24.1（比 5.6.0 慢，旧数字 1234s 是 5.6.0 的），环境还是空闲的。也就是说预算问题不再是"边缘"，是必然触发：调预算或拆慢速套件，必须二选一（第 5 条）。

第一轮里属于本次新增用例的 2 项失败值得记下来，因为它是本方案已知特性在测试上的投影：两个"等 finalizer"的断言在隔离跑时 300–600ms 就通过，但全套并行时 20s 预算内没等到。把预算放宽到 60s 仍然复现（并行跑 `test/cad-runtime` + `test/smlib-kernel`，同一断言再失败），说明不是"慢一点"，而是**压力类型不对**：并行负载下 wrapper 已被提升到老生代，只分配短命小对象和 typed array 只会触发年轻代 scavenge，碰不到老生代里已不可达的对象，`FinalizationRegistry` 自然不执行。

修法是给压力工具补第二档：`test/support/force-gc.ts` 现在交替做「年轻代压力（同龄短命小对象 + 大块外部内存）」与「老生代压力（周期性持有再丢弃 12–36 万个对象的对象图，逼出 mark-compact）」，默认预算 30s，两处关键等待显式 60s。同时把 `GOTCHA` 用例里"不加压时一个都没释放"改成"远没有全部释放"——并行负载下偶发回收一两个是正常现象，不该判失败。修后的验证：`test/cad-runtime` + `test/smlib-kernel` 并行 70 文件 / 766 项全绿；6 个 CPU 占用任务干扰下两个 GC 文件 15 项全绿（`GOTCHA` 用例 24.9s）；完整 core 套件 538 文件复跑通过（即上面的 5 失败 / 532 通过）。

处理方向：core 套件的固有耗时需要正视（重 op 用例抽样或单列慢速套件），但在动预算之前，先把 2.1 的过期探针和上面 4 个既有失败文件清掉——它们让"哪些红是环境、哪些红是真失败"无法判读。

### 2.3 `@faicad/faijs-tests`：5 个块语法用例仍用被禁的控制流

失败文件 `packages/tests/faijs/no-ir/blocks/blocks.test.ts`，报错统一是解析器拒绝 `for` / `while`（2026-12-11 控制流收窄：只允许 `if/else`，循环要用数组方法或展开语句）。触发提交是 `703a580b`（`feat(lang)!: narrow model-language control flow to if/else only`）——它同步改了 core 侧的十几个测试文件，但**没有改 tests 包的这个文件**。5 个用例：A-6 三条（for 块产出、for 块内独立 shape、append 后 for 块行号）、A-11 两条（for 内嵌 if、while 产出）。

处理方向：把这 5 个用例改写成 `if/else` + 数组方法形态，保留原本断言的语义（块产出进 ctx、terminals 含存活者、append 后行号稳定）；不要放宽解析器。

**已改写（`fix(tests): migrate the block suite off the banned control flow`）**：for 块三条、while 一条、嵌套块一条全部落到 `if/else` + 数组字面量，断言语义不变（块产出仍进 `blockOutputs` 且行号为块起始行，append 后行号按全文重算，`terminals` 仍含存活者）。6 项通过。

改写过程暴露一个既有执行器缺口，已单列成 4 节第 6 条：api-contract 写的是"数组推导（`map`/`filter`/`flatMap` 箭头）"，实际两种形态都跑不通——`xs.map((n) => cad.box(...))` 在 vm 变换管线的实参位置编译失败（`missing ) after argument list`），`xs.map(fn)` 传本机函数名能过编译但本机函数是 async，`map` 收到的是 Promise 数组，后续 `pieces[0]` 进 op 直接 `E_OP_FAILED`。所以用例改成数组字面量（`[cad.box(...), cad.box(...)]`），没有放宽任何门禁。

### 2.4 守卫：`sketch/bspline-edit.ts` 静态 import 平台模块

`[R1] packages/core/src/sketch/bspline-edit.ts: neutral module must not import platform module "../occt-kernel/occtKernel.js"`。该 import 来自 `1d50abdd`（2026-12-10，conic 几何与 InternalAlignment 约束）。规则目的是保护小程序 bundle（静态 import 平台模块会拖入整条 wasm 加载链），豁免只有三种：头注释 `@platform` 标注、平台模块自身实现文件、`brep/engine/adapters/`。

处理方向：把平台调用改成运行期经 L1/能力声明取得（首选），或该文件整体标注 `@platform occt` 并让调用方按平台分派——不能靠加白名单绕过。

**已按首选办（`58c84756`）**：`curveDegreeElevate` / `curveKnotInsert` / `curveKnotRemove` 作为可选成员进 `BrepEngineApi`（只由 occt 适配器实现，brepkit 没有等价物），`bspline-edit.ts` 改经 `getBrepApi()` 取引擎、缺方法时报 `E_BSPLINE_EDIT_KERNEL_UNSUPPORTED`；同时删掉两处 kernel-stub 报错里指向 `docs/plans/` 的路径。守卫 `check-platform-imports` 现在 497 文件 0 违规；`test/sketch` 全目录 45 文件 566 项通过；`tsc --noEmit` 0 错误。

### 2.5 demo e2e：2 个超时，已定位到具体原因并修好

失败用例是 `demo.spec.ts:388`（STEP/STL 下载按钮，`download.path: canceled`）与 `demo.spec.ts:444`（Open Folder 后 `#canvas-mesh` 截图 120s 超时）；两次 retry 都失败。另有 2 个用例（切换示例、Ctrl+Enter）首次失败、retry 通过，属 flaky。

本轮在空闲机器、正确内核（5.24.1）下两个用例都能稳定复现，逐层插桩（临时 `console.log` 计时 + 临时探针 spec，探针用完即删）得到的事实：

1. 两个用例其实都是**预算不够**，不是"偶发环境噪声"。默认示例首跑 headless 下约 90–95s，`locator.screenshot` 单次 9–15s（`#canvas-mesh` boundingBox 12 次采样完全稳定，566/450.5/834/449.5，渲染本身没问题）。
2. STEP 用例卡在 `await step.path()`：download 事件已到（T2），随后挂 ~290s 直到用例超时抛 `canceled`。把 `main.ts` 里 `downloadBlob` 的 `URL.revokeObjectURL` 从 10s 临时改成 600s 后同一用例通过，实测 **download 事件 → `path()` 落地要 100s**（T2→T3 = 100 026ms）——10s 的 revoke 定时器正好把大 STEP 下载截断，于是 Playwright 侧表现为"事件到了但路径永远拿不到"。
3. `main.ts` 里那条既有注释（"立即 revoke 会让 Chromium 取消下载，10s 是防护"）方向对但量级错：大 BREP STEP 在 headless SwiftShader 下需要两个数量级更长的时间。

修法（都在 `packages/demo`）：

- `main.ts` `downloadBlob`：object URL 改成"页面存活期间保留 + 10min 兜底回收 + `pagehide` 统一释放"（`pendingExportUrls` + `releaseExportUrl`），既不截断在途下载，也不跨页面泄漏。这是产品侧真 bug（真实用户在网络/磁盘慢时同样可能被 10s 定时器截断大文件导出），不是为测试让步。
- `playwright.config.ts` `timeout: 120_000 → 240_000`；两个重用例显式 `test.setTimeout()`（STEP/STL 300s、Open Folder 360s）；`waitForStatusOk` 默认 120s → 180s 且两段断言共用一个预算，重用例传 240s。

验证：STEP/STL 用例单独跑 3.7m 通过（含一次 100s 的下载等待）；Open Folder 用例单独跑 1.7m 通过；两者连跑时 Open Folder 仍会在"首屏等内核"上被 120s 卡住，故把该用例的首屏等待也提到 240s。最终全量 `demo.spec.ts` 23 项一次通过、0 重试、总耗时 30.4m（之前约 20m 就跑不完且有 2 项必红）——单看总时长变长是因为大文件下载与截图现在能真正等到结束，而不是被中途掐断。

### 2.6 doc-sync：两类文档规范问题

第一类是两份 2026-12-12 的 bug-fix 决策记录格式不合规（`2026-12-12-occt-5241-brep-regression-triage.md`、`2026-12-12-occt-5241-history-family-expansion.md`，均来自 `470214ac`）：标题不是 `# Agent Note: <title>`，首节是 `## Decision` 而非 `## Problem`，缺 `## Consequences` 与 `## Alternatives considered`。共 8 条违规。

第二类是补跑时发现的：`docs/api-contract.md` 与 `docs/api-contract.zh.md` 的中英配对记录（`.i18n.yaml`）落后于内容——`703a580b` 同时改了中英两侧（各 18 行），但没有重录哈希。属于记录未更新，不是译文缺失。

处理方向：两份决策记录按格式补 `## Problem` 与 `## Consequences`（缺失的 `## Alternatives considered` 按 README 的 grandfather 注释处理，不允许编造当时未记录的备选）；`api-contract` 确认两侧内容一致后用 `--write` 重录。

**结论有变**：这两份记录连同整个 `.agents/notes/` 已由 `9628fcc5`（用户裁定：AGENTS 从不读取 Agent Note）删除，`verify-agent-note-format` / `verify-agent-note-classification` / `verify-archived-agent-notes` 三个门禁一并移除，doc-sync 从 12 项减为 10 项。所以本条的"补格式"部分作废——不是修好了，是对象不存在了；日后若恢复决策记录机制，这份登记需要重开。`api-contract` 的第二类仍成立并已处理：确认中英两侧内容等价（`703a580b` 两侧同改 18 行，只有记录滞后）后 `--write` 重录，`verify-translation-pairing` 225 对全一致。

### 2.7 被短路、本轮没有在 CI 里跑到的检查（已逐项补跑）

第 5 步在 `check-platform-imports` 中断，第 8 步在 `verify-agent-note-format` 中断。逐项补跑结论：

| 检查 | 结果 |
|---|---|
| `check-ghost-deps` / `check-workspaces-order` / `check-lockstep` / `check-facade` / `madge --circular` | 通过（CI 内已执行） |
| `check-lib-layering` / `api-surface-snapshot`（17 子路径）/ `check-dist-sync`（184 键）/ `check-core-no-brepjs`（718 文件）/ `check-lib-src-language` / `check-test-fs-scope` / `check-tsconfig-paths` / `check-op-dims` / `check-deprecated-op-names` | 通过 |
| API 测试覆盖门禁：core | **失败**，6 项缺口 |
| API 测试覆盖门禁：sheetmetal / faijs-gears / faijs-fasteners / faijs-viewer | 通过（均在 baseline 内） |
| `verify-agent-note-classification` / `verify-type-equiv` / `verify-mermaid`（18 块）/ `doc-typecheck` / `verify-doc-refs`（724 文件）/ `verify-archived-agent-notes` | 通过 |
| `verify-translation-pairing` | **失败**，即 2.6 第二类 |
| `verify-export-jsdoc` | 修掉本次新增导出的 6 处 JSDoc 缺失后通过 |

core 的 6 项覆盖缺口：L1 是 `exposeInternalGeometry`、`makeHyperbola2d`、`makeParabola2d`，L2 是 `carbonCopy` 的 `[angle, scale]`、`filletSketch` 的 `[trim]`、`rectangularArraySketch` 的 `[constrain]`。全部落在本次未触碰的模块。本次新增的导出（`NativeLifetime` 系列、`adoptNativeHandle`、`getNativeLifetime`、`getNativeLifetimeMode`、`setNativeLifetime`、`CadRuntimeOptions.nativeLifetime`）已由新增的接线用例覆盖，缺口为 0。

## 3. 与本次句柄生命周期改动的关系

改动的验证状态（都在本轮 CI 之外单独跑过）：新增测试 15 项全绿（occt 9 + smlib 6，含 §2.2 悬垂复现、容器所有权、dispose、finalizer 时机、接线）；相关回归全绿（`update-after-retessellate.probe.test.ts`、`smlib-handle-reclaim.test.ts`、`engine-switch-smlib.test.ts` 12 项）；`eslint src` 通过；`tsc --noEmit -p tsconfig.json` 除 2.1 的既有 8 个错误外无新增。

改动本身在 CI 里的证据：`test/cad-runtime/native-handle-lifetime-gc.test.ts`（9 项）与 `test/smlib-kernel/smlib-native-lifetime-gc.test.ts`（6 项）在 CI 的 core 测试阶段内通过后，整包才因预算耗尽被杀。

不过去掉预算的手动全量复跑暴露出这两个文件的稳定性问题：两个"等 finalizer"的断言各失败 1 项。放宽预算到 60s 仍能复现，最终定位为"并行负载下 wrapper 被提升到老生代，纯年轻代压力触发不了 mark-compact"，已按 2.2 修好。修后的完整 core 套件复跑里这两个文件全绿，两处失败归零。这也是本方案自身已知特性在测试上的投影：**释放时机不可控，测试只能断言"最终会释放"**，不能断言"多快释放"。

一句风险提醒（与 CI 无关，但与后续动作有关）：`'gc'` 档的内存高水位取决于宿主分配行为——实测无分配压力时 30 轮、150 个已不可达句柄一个都没释放，加压后才全部释放。所以翻默认档的前置条件不是"CI 绿"，而是端侧具备主动触发 GC 的手段 + 真机内存基准。

## 4. 后续处理清单（按优先级）

P0——挡发布，且都是既有回归，建议尽快独立修：

1. 修 `conic-rational-bezier-probe.test.ts` 的 8 个类型错误（2.1）。**已修** `9881de0f`：8/8 通过，`tsc --noEmit` 0 错误。
2. 修 `sketch/bspline-edit.ts` 的平台 import 隔离违规（2.4）。**已修** `58c84756`：守卫 0 违规，`test/sketch` 566 项通过。
3. 迁移 `blocks.test.ts` 的 5 个 `for/while` 用例（2.3）。**已修** `fix(tests): migrate the block suite off the banned control flow`：6/6 通过。
4. 补两份 Agent Note 的格式，重录 `api-contract` 配对记录（2.6）。**半作废**：两份记录随 `.agents/notes/` 被 `9628fcc5` 整体删除（门禁同时移除），格式部分不再需要；`api-contract` 配对记录已重录，225 对一致。

P1——门禁真的在红，需要判断"改代码"还是"改预算"：

5. core 套件的固有耗时（2.2）：5.24.1 空闲机器实测 1635.3s，已超 1500s 预算。数据摆在这里，两条路——(a) 把 CI 的 `test:core` 预算提到 2400s（约 1.45×，留 45% 余量）；(b) 拆"慢速套件"：`screw-op.test.ts`（567s）、`svg-to-solid.test.ts`（465s）、sweep 族（20–90s/条）单列，与快套件分两次跑。倾向 (b)（预算只是把红灯推后，慢用例仍在拖慢每次 CI），但这属于 CI 策略，需拍板；同时 `svg-to-solid` 的 logo111 用例在并行下偶发"体积为零"，拆套件时顺带查是否与并行资源争抢有关（隔离 20 项全绿）。
6. core API 覆盖 6 项缺口（2.7）。**已修**：新增用例把三处 L1 与三处 L2 参数都钉住——`makeHyperbola2d` / `makeParabola2d` 在 `test/geometry2d/curve2d.test.ts` 里按参数方程断言采样点与切线（含 sense 翻转、轴旋转、trim + 序列化往返）；`exposeInternalGeometry` 在 `test/sketch/auto-constrain.test.ts` 里断言圆/抛物线的构造点与 `internalAlignment` 记录；`carbonCopy` 补 `angle + scale`（旋转→缩放→平移的顺序敏感值）、`filletSketch` 补 `trim: false`（线不动、弧照出）、`rectangularArraySketch` 补 `constrain`（声明式旗标，今天不加约束，用例把"无效果"钉死，将来实现必须显式改这条）。门禁：`check-api-test-coverage --package=core` 通过（L1 1107 导出 / 176 baseline 缺口，L2 175 / 92）。
7. **新发现**：模型语言的数组推导不可用（2.3 改写时踩到）。`xs.map(箭头)` 编译失败，`xs.map(本机函数名)` 得到 Promise 数组。要么修执行器（箭头实参发射 + 本机函数同步化/在推导里 await），要么把 api-contract 的"数组推导"表述收窄到实际可用形态——二者必须选一，别让契约写得比实现宽。

P1.5——本轮已修并验证，无需再排期：

8. `test/support/force-gc.ts` 与两个 GC 用例的稳定性加固（2.2）：并行目录、CPU 争抢、完整 core 套件三种场景均已通过。

P2——原判"需要低负载复跑才能定性"，本轮已定性并修完：

9. demo e2e 两个超时用例（2.5）。**已修**：STEP/STL 卡在 `download.path()` 的真因是 `downloadBlob` 的 10s `revokeObjectURL` 截断了在途大文件下载（实测事件→落地 100s）；Open Folder 是整条用例预算不足。改法见 2.5，两个用例分别 3.7m / 1.7m 通过；全量 `demo.spec.ts` 23 项一次通过（30.4m，0 重试），原先"切换示例""Ctrl+Enter"两个 flaky 也一次通过。

P3——本轮无法在本机完成：

10. 端侧（iOS）GC 触发接线与真机内存基准，决定 `nativeLifetime` 是否翻默认；以及翻转后把 `solidCache.size` 监控口径改成存活句柄数 + 宿主内存。

## 5. 复核方式

```
pwsh -NoProfile -File scripts/ci.ps1 all          # 全量，输出到 ci.log
node scripts/check-platform-imports.mjs            # 单跑守卫
npx tsx scripts/check-api-test-coverage.ts --package=core
npm run doc-sync                                   # 10 项文档门禁（notes 三项随目录删除）
npx vitest run test/cad-runtime/native-handle-lifetime-gc.test.ts test/smlib-kernel/smlib-native-lifetime-gc.test.ts   # cwd=packages/core
node -p "require('occt-wasm/package.json').version" # 先确认装载的内核版本（本轮踩过 5.6.0 假红）
```

注意：`ci.ps1` 的守卫与 doc-sync 步骤内部 `&&` 串联，前一项失败会短路后续检查——排查时不要只看 CI 的失败清单，按上表逐项补跑，否则会把"没跑到"误读成"通过"。
