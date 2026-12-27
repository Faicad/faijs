# faijs 拓扑体系重构 — 真实进度核查与后续开发计划（2026-12-27 全面重写）

## 0. 用户原话（逐字，最重要，方案以此为纲）

> 本节按规则置于标题下第一部分。以下原话逐字保留、不改写、不转述；**后文全部进度判断、阶段划分、优先级、验收判据与执行约束都从本节原话与原方案条款推导**。若后文任何表述与上述原话冲突，一律以本节原话为准。

### 0.1 本轮对话直接原话（最高优先级）

> docs/plans/2026-12-27-topology-system-refactor-progress-handoff.md， 分析这份文档和当前的代码实现，是否有错漏。整体开发进度和当初的需求方案比是否有偏离？

> 那么，请完全重写这份文件，彻底重写接下来的开发计划。

### 0.2 原方案（680 行版）§0 记录的用户拍板原话（逐字）

> @docs/analysis/2026-12-25-current-status-and-next-steps.md  阅读这份文档，分析其中提到的’如何提高参数化比例 第一梯队——边血统‘，其方案是否合理。还有，为何faijs不能兼容freecad的拓扑系统呢？faijs的拓扑其实并没有经过设计，是各种时期、各种需求和模式的杂凑，能否优化faijs的拓扑设计。然后写一份开发计划方案，包括可能的faijs拓扑体系重构，以及在faijs-freecad里支持所谓的边血统。

> 这样，faijs 拓扑体系重构这个单独写出一份新的文档，放在../faijs自己的对应目录里。这个方案先评审和实施。

> 请按照occt优先的方式完成这个拓扑系统的重构。brepkit不再支持，smlib有限支持。
> 然后，origin可以用变量名，faijs完全可以限制变量名的使用场合，比如同名变量不准赋值给无关的两个shape。
> 请根据你前面的分析，和我的意见，完成这份文档的修改。

> 问题2当然选B呀。只是导出到外部交换的时候可以用A，这不矛盾。让ai写的代码必须用B，防止写错。
> 问题3，变量改名当然自动全部改了。就是你说的方案A.
> 问题4， 也是A.
> 问题5， 选择B, 不需要考虑兼容性。

> 既没有左值变量、也没传 originKey 的匿名中间 shape：只保留临时几何句柄参与本次计算（标记 no-tracking），不发持久身份标签。 就应该是这个规则呀。

> origin 参数里的变量，是否就让ai写变量名，不要写字符串。字符串一律是originKey。这个方案是否可行？

> topo和role在语言运行时都应该是结构化数据，只是导出的时候序列化为字符串。
> 然后，你这个例子里，为何又重复的edge？
> cad.topo('edge', b, 'edge:bottom~front')， 是否多余？

> 好的，按照这个设计修正文档

### 0.3 后续推进指令与用户 12 条评审意见原话（引自 completion-plan §0 原始记录，逐字保留）

> 「680行版本必须恢复啊。然后继续把后续的部分开发完成」

> 「你去检查目前的完成情况。以及之前别人的意见，以及是否有一份更正文档，是否合理:」

> 「那么这次拓扑重构还有哪些地方没有完成？」

> 「写一份今天的开发计划文档，要把这些内容全部完成。」

> 必须修正的硬矛盾
> instance 自相矛盾（§4.2 第 175 行 vs §7 第 678 行）：第 175 行先写 “instance.base 自身不得为 instance”，同一行又说多层阵列用嵌套 instance 表达；第 678 行还残留已废弃的导出记号 @inst:，与 “导出只用标准 JSON、无私有分隔符” 冲突。
> removed 墓碑未按 kind 分表（§4.4 第 316–320、334、338 行）：文档说按 face/edge/vertex 三表分桶、kind 不进桶键，但 TopoJournal 只有一个 removed: Set<string>。同一 (origin, role) 的面与边会互相遮蔽墓碑；应拆成三张删除集合，或把 kind 纳入墓碑键。
> Role 与 kind 的兼容矩阵未定死，且与角色表冲突（第 144–149、433 行）：第 433 行把 adjacent 列为可跨 kind 的通用角色，但角色表里 adjacent 只用于边和顶点，面角色用它描述语义不成立；同时 incident 只适用于顶点，却未列入限制名单。需要给出完整的 8×3 允许 / 禁止表。
> fillet-rim.side 的比较函数不存在（第 284 行）：文档要求比较 “两邻面规范化 TopoKey 的稳定序列化串”，但 roleIndexKey 只接收 Role。需明确 TopoKey 稳定键的定义（是否包含 origin 和 kind）。
> origin 导入与嵌套校验不完整（第 108、184、550 行）：importTopoKey 只拒绝空串和 sN，没有拒绝 'stmt:x'、无冒号的 'pad'、非法字符或非法 var: 变量名；normalizeRole 对嵌套 TopoKey.origin 也只写 “合法非空字符串”。需区分 assertValidOriginKey 与运行时 origin 校验（var:<JS 标识符> 或合法 originKey）。
> 错误码用错（第 465 行 vs 第 581 行）：边输入收到 kind: 'face' 时文档要求抛 E_TOPO_UNKNOWN_KIND，但 'face' 是合法已知类型，只是与边的上下文不匹配。应走参数校验错误（如 E_FILLET_BAD_EDGE_REF）或明确新增 kind 不匹配错误码。
> 实施前需要明确的契约
> originKey 重定位可能键冲突（第 210 行）：rebaseJournalOrigin 把输入 journal 的所有继承 origin 改成同一 originKey，没有规定多个原 origin 重定位后出现相同 (origin, role) 时怎么处理（合并、报 E_TOPO_ORIGIN_REBIND 还是保留）。
> 历史解码失败的降级粒度不一致（第 352 行）：写的是 “进入 noTracking（或该 kind 通道不产持久 key）”，两种行为不同，需二选一，否则 P1.3/P2 测试无法定验收。
> encodeRole 的使用边界冲突（第 437 行 vs 第 548 行）：cad.topo 的运行时错误诊断里用 encodeRole 列候选，但前文规定 encodeRole 只允许出现在导出 / 导入边界；建议诊断改用 roleIndexKey 或单独的调试格式化函数。
> lastOp 类型未收敛（第 301 行 vs 第 482、627 行）：TopoJournal.lastOp 仍引用旧的 ShapeEvolution，后文又要求 cad.evolution 改用新 TopoRef 的快照类型；需要明确新快照结构定义。
> edgeRef 对 split 的语义表述不准确（第 470、522 行）：一个 ordinal 只会属于一个 key，split 是 “一个 key 对应多个 ordinal”。应写成 “该 ordinal 所属 key 状态为 split，不能产出单值持久引用”，而不是 “反查不唯一”。
> 视图拾取桥依赖的数据源没有落到具体模块（第 533 行）：topoKeyToReferenceId 依赖 “faijs 内部拓扑 ↔ 显示网格对应表”，但方案没指明该表由哪个模块提供；当前源码 Shape 只有 faceRanges（面三角形分组），没有边索引映射。P4.1 前需补该接口设计。

### 0.4 本机验证边界与工具链全局硬规则原话（逐字）

> 给我全局记住，本机开发时不允许跑ci，不允许跑全量回归。只允许跑改动的代码影响到的测试。本机性能很差，跑不了全量。

> 你全局记住，当我说‘本机’的时候，就是这台机器，不是指其他的机器，也不是指本项目。本项目需要在很多的机器上跑。本机禁止ci，只是对这台机器适用。因为本机只有8G内存，很弱的cpu。

> 每次写好文件，给路径，不是简单的文件名

**由上述原话直接锁死的关键结论**：
1. **Q5 选 B（硬切、不考虑兼容）** 与原方案 §7.7 是最高架构裁决：不留 `LineageGraph`/`roleTable`/`{faces}`/`sN` 运行期兼容壳或长期投影；AI 脚本内标准入口是 `cad.topo(kind, 变量标识符, Role对象)`；外部 JSON A（`ExportedTopoKey`，`role: string`）只在边界经 `importTopoKey`/`exportTopoKey` 转换。
2. **身份必须真实**：匿名无 `originKey` shape 恒 `noTracking`；角色严禁靠数组下标、几何距离/最近邻、label 正则或“数量相等”猜测伪造；解析失败精确抛错，绝不选错边。
3. **OCCT 优先、`brepkit` 不支持、`smlib` 有限支持**；解码失败粒度按已定稿契约统一为**整次 `propagateJournal` 退化为显式 `noTracking`**（评审“二选一”已拍板整次降级，corrections §1 已记），不再混用“该 kind 不产 key”。
4. **本机禁令只对这台 8G 弱机生效**：本机禁跑任何 CI profile、禁跑全量回归，只跑**本轮改动代码所影响到的定向测试**。这一条优先于原方案 P5.1 字面“受影响目录全跑”的写法（全量回归与完整 CI profile 交由 GitHub CI / 其它强机器执行）。其他机器与本项目 CI 不受本机禁令限制。
5. **原方案 680 行文件永不修改**；所有与原方案字面不同的实现定稿口径写进 `corrections.md`，并与对应代码放**同一 commit**。

---

## 1. 本文档定位、仓库基线与执行纪律

### 1.1 定位与替代关系（重写后唯一执行依据）

- **状态**：进行中（未完成；Q5=B 硬切终态远未达成）。**本文最后核对日期**：2026-12-27。
- **核基代码**：本地 `HEAD = 99ad9b3243088bd602a561b619efc59d23389e5f`（`99ad9b32`，即旧交接文档提交）；核基时工作区干净；本地 `main`、`gitcode/main`、GitHub `main` 三者一致。
- **原方案只读校验**：`docs/plans/2026-12-26-topology-system-refactor-plan.md` 的 `git hash-object` = `324b2224d7a9e49d8276a001b6b8cbb31323e2e7`（实测核对一致）。注意：此前文档里写的短哈希 `28d3f799` 是恢复 680 行版本的**初始提交号**，不是文件 blob 哈希，后续校验一律用完整 blob 哈希 `324b2224...`。
- **替代关系**：
  - 本文件**全面取代** `docs/plans/2026-12-27-topology-system-refactor-completion-plan.md` 成为后续开发的**唯一执行计划**（completion-plan 中基于“未核查代码”写出的波次顺序、错误测试清单和误勾的 `[x]` 一律作废，以本文 R0–R6 为准）。
  - `docs/plans/2026-12-26-topology-system-refactor-corrections.md` 继续作为随行定稿口径记录本，但其中已被实测证伪的条目必须在对应代码修复的**同一 commit** 内同步更正（见 §2.4 清单），不得留着误导后来者。
  - 原方案 `2026-12-26-topology-system-refactor-plan.md` 不改一字。
- **提交纪律**：本文本次按用户要求直接重写落盘，**当前未执行 git commit**（用户本轮只要求改文件）。按原方案硬规则“严禁文档单独提交”，后续执行者必须将本文连同 `completion-plan`/`corrections` 的状态修正，放入 **R0 代码改动所在的第一个 commit** 一并入库，不得为本文单独建纯文档 commit。

### 1.2 远端与 GitHub CI 真实状态

- 远端配置：`gitcode`（URL `https://gitcode.com/Faicad/faijs.git`，同时配为 `origin`）与 GitHub `https://github.com/Faicad/faijs.git`。**没有名为 `github` 的 remote**——推 GitHub 必须写完整 URL（或明确写 `origin` 前先核对 `git remote -v` 指向，本仓 `origin` 实际指 gitcode！所以推 GitHub 固定写完整 URL `https://github.com/Faicad/faijs.git`）。
  - 修正旧交接文档的隐患：旧文 §1 写“推 `origin`（GitHub）”，但实测本机 `origin` 指向 gitcode；若按旧文推 `origin` 会推错远端。统一用 `gitcode` 名字推 gitcode、用完整 URL 推 GitHub。
- **GitHub CI 当前状态（旧交接文档“未等到 CI 结果”已过时）**：对完整 40 位 HEAD SHA 查询 GitHub API，HEAD `99ad9b32...` 的 `CI`（run `52073882641`）与 `OSV Scan`（run `52073882904`）均已是 `completed / success`。
- **为什么 CI 绿不代表拓扑重构完成**：现有测试已迁移/适配到当前实现，且 CI 门禁不检查原方案 §6 判据；本文 §2.2 列出的伪角色、`slot.evolution` 依赖、`hasRoleSupport` 零调用等问题**全部在 CI 绿和本地定向测试全过的情况下存在**。
- **查询 CI 注意**：GitHub API 的 `head_sha` 参数**必须传 40 位完整 SHA**，传 8 位短 SHA 会返回空列表造成误判。本机未装 `gh` CLI，用 PowerShell `Invoke-RestMethod` 或 `curl.exe --ssl-no-revoke` 查询（命令见 §7）。

### 1.3 工具链与本机硬约束（全程有效）

1. **禁止用 Bash 工具与沙箱内置二进制**：一律使用 PowerShell 7（`C:\Program Files\PowerShell\7\pwsh.exe`，当前 7.7.0），禁止 Windows PowerShell 5.1。
2. **禁止裸写 `node` / `npm` / `npx` / `git`**（PATH 中 `.workbuddy\binaries` 排在前面，裸写会命中沙箱 v22 node）。所有命令显式写全局绝对路径，并在每个执行会话开头先执行：
   ```powershell
   $env:PATH = "C:\Program Files\nodejs;C:\Users\zhang\Tools\Git\cmd;" + $env:PATH
   $node = "C:\Program Files\nodejs\node.exe"
   $npm  = "C:\Program Files\nodejs\npm.cmd"
   $git  = "C:\Users\zhang\Tools\Git\cmd\git.exe"
   ```
   禁止调用任何 `C:\Users\zhang\.workbuddy\binaries\**` 下的可执行文件。
3. **本机只跑定向测试**：vitest 一律 `--maxWorkers=1`（8G 内存防换页），只跑本轮改动直接影响的测试文件或最小必要测试目录；禁止本机跑 `scripts/ci.mjs` / `ci.ps1` / `ci.sh` 任何 profile，禁止本机全量回归（包括不带筛选的整库 `vitest run`、`npm run test --workspaces`）。`npm run doc-sync` 内部用 `npx tsx`，因此调用前必须先设上面的 `$env:PATH` 让 npm 子进程也命中全局 node。
4. **Git 安全**：严禁 `git revert` / `git reset` / `git checkout --` / `git restore` 等丢改动命令；禁止 `git push --no-verify`（pre-push 的 lefthook 会跑 `npm run typecheck` 即 `scripts/typecheck-all.mjs`，让它自然跑完，放后台等待结果即可，不绕过 hook）。gitcode 上有他人活跃提交（如 XCAF/DXF、版本发布准备），动代码前与每次 push 前执行 `& $git -C C:\my\faijs pull --rebase gitcode main`，rebase 后重跑受影响的定向测试。
5. **测试卫生与生成物纪律**：
   - `allowOnly: false`；禁 `.only`；禁新增未登记 `.skip`（命中 `scripts/skipped-tests-baseline.json` 且 `maxSkipCount` 只减不增；brepkit 相关清理优先改为断言不支持错误码而非 skip）。
   - 故意触发错误的测试必须 spy `console.warn`/`console.error` 并断言，保证 stderr `stderr |` 零容忍。
   - 公开 TS 类型签名变化同步更新 `packages/core/test-d/*.test-d.ts` 或 `src/**/*.test-d.ts`（`expectTypeOf` 正向 + `@ts-expect-error` 负向）；改 `package.json` `exports` 后必须重跑 `node scripts/gen-type-tests.mjs --write` 并保证 `--check` 通过。
   - 生成文件（`api.d.ts`、`api/generated/*`、`symbol-table.generated.ts`、`tsconfig.type-tests.json` 等）只跑生成器更新，禁止手改。
   - JSDoc 与代码注释、commit message 用英文（conventional commits）；JSDoc 只写唯一标准形式（`cad.topo` 唯一 `@example` 为 `const ref = cad.topo('face', pad, { type: 'named', name: 'top' })`）。
   - 公开 API 参数或导出变化必须通过 L1/L2 覆盖检查（`check-api-test-coverage.ts --package=core`）并同步 `api-contract.{md,zh.md,i18n.yaml}`、`ops-api-inventory`、`api-surface-snapshot.json`（放在同一 commit，英文 `BREAKING CHANGE:` 说明）。

---

## 2. 当前真实进度（经代码逐行核对与定向实测）

> 本轮审查已单步跑过：`test/topology-journal` 全目录 + `lineage-resolve.test.ts` + `modeling-methods.test.ts` + `direct-executor.test.ts` + `exec-backend-diff.test.ts` 共 **18 files / 195 tests 全过**（`--maxWorkers=1`）；并通过只读 tsx 探针和最小脚本实测了下文列出的各项代码偏差。结论：**“测试全过”掩盖了大量未接线、伪身份和双轨残留。**

### 2.1 已核实完成、可以保留不重做的部分

- **纯数据与角色层骨架**：`topology/journal/` 目录已建立；`Role` 8 变体、`ROLE_KIND_MATRIX` 8×3 矩阵（edge `adjacent` 恰 2 不同面、vertex `adjacent` ≥3 不同面、`incident` ≥2 不同边、`xsect` 2 个不同面 `TopoKey` 排序等）、64 层深度防御、`normalizeRole`/`sameRole`/`roleIndexKey`、`mapRoleOrigin` 均已实现；`encodeRole` 用标准紧凑 JSON（无 `%25` 二次转义、无私有前缀分隔符）；`exportTopoKey`/`importTopoKey`/`decodeRole` 分离运行时对象与外部字符串边界。
- **overlay journal 基础结构**：`faceDeltas`/`edgeDeltas`/`vertexDeltas` 三张 `TrackedEntity`（`role: Role` 对象、`ordinals` 0 基、`state: 'alive'|'split'`）+ 带 `kind` 前缀的 `removed` 墓碑键（不同 kind 不互遮墓碑）+ 单层查找先活 delta 后墓碑且命中墓碑阻断父链 + `compactJournal` 保留墓碑且只保留根自有 `lastOp` + `rebaseJournalOrigin` 本体函数（含撞 key 合并 `ordinals` 并标 `split`）已实现并有单测。
- **origin 校验与改名函数**：`origin-validation.ts` 的 `assertValidOriginKey`（强制冒号、ASCII 字母开头、长度 1–128、禁 `var:`/`stmt:` 前缀、字符集校验）与 `isRuntimeOrigin`（接受 `var:<合法JS标识符>` 或合法 `originKey`，拒 `stmt:`/裸 `sN`/无冒号裸名）已独立成模块；`importTopoKey`/`normalizeTopoKey`/`normalizeRole` 对嵌套 `TopoKey.origin` 走 `isRuntimeOrigin`；`renameOriginInSource`（acorn 作用域改名）、`renameOriginInRefs`/`renameOriginInExportedRefs`（递归改嵌套 `TopoKey.origin`）已有实现与测试。
- **部分 API 门禁与解析入口**：
  - `cad.topo` 已挂命名空间与符号表（运行时只收结构化 `Role` 对象，字符串 role 抛 `E_TOPO_ROLE_INVALID`）；`resolveTopoKey` 支持 `expandSplit` 重载、零几何打分。
  - `edgeRef`/`faceRef` 已删 `legacyEdgeRef`/`legacyFaceRef` 回退，只返回结构化 `TopoKey`（无 journal/`noTracking` 抛 `E_TOPO_NO_ROLE_TABLE` 含 `no-tracking`、split 抛 `E_TOPO_AMBIGUOUS`、mesh 抛 `E_TOPO_MESH_UNSUPPORTED`）；无 journal 时导入 STEP 上的 `edgeRef` 按此抛错属实。
  - `fillet`/`chamfer` 前置断言与 `resolveEdgeInputsToHandles` 已删 `{ kind:'edge', faces:[...] }` 兼容（抛 `E_FILLET_BAD_EDGE_REF`/`E_CHAMFER_BAD_EDGE_REF`），边槽收到 `kind:'face'` 走参数错误码而非 `E_TOPO_UNKNOWN_KIND`（符合评审第 6 条）；裸 `number` 仅 `opts.allowOrdinals` 下按 1 基接受。
  - `cad.lineage` 已从 `api-namespace.ts` 和 `symbol-table.generated.ts` 删除；`cad.history` 作为 `cad.evolution` 的运行时非 JSDoc 别名存在；`api-namespace` 含 `topo`。
  - `8ec72edf` 修复了非裸名链式调用 `cad.box(...).shell(...)` 的 root origin 绑定（receiver 只求值一次，args 在绑定生效前求值），`modeling-methods.test.ts`（26 tests）与 `direct-executor.test.ts`+`exec-backend-diff.test.ts`（108 tests）实测全绿。
- **跨 worker 纯数据基础**：`worker-postmessage.test.ts` 使用真实 `node:worker_threads` + `postMessage` 往返，`role` 保持结构化对象、嵌套 `TopoKey` 完整；`buildNamingInput` 已把 `journal` 传进命名行构建，行对象上有 `topoKey` 时 `captureTopoRef` 直接取它（`null` 抛 `E_TOPO_NOT_FOUND`）。
- **内部视图桥雏形**：`view-bridge.ts` 已分配进程内 `snapshotToken`（`WeakMap<Shape, token>`，不改 `ReferenceId` 格式），有 `registerShapeDisplayRows` 和 `registerSelectorRuntimeDisplayRows`（从 `SelectorRuntime` 三张行表取真实 `Reference.id`，未绑定显示行返回 `undefined` 不自造 ID），尚未从公开 `./topology/journal` 子路径泄露导出。

### 2.2 名义“已完成/已接入”但实测有实质缺陷、必须返工的项（核心问题表）

以下各项是旧交接文档、completion-plan 或 `corrections.md` 标为已完成/已接入，但代码实测违背原方案红线的部分：

| # | 项目 | 代码位置与实测事实 | 违背的原方案条款 |
|---|---|---|---|
| B1 | **`propagateJournal` 默认发放序号伪角色** | `packages/core/src/topology/journal/overlay-journal.ts:617-620` 在 `defaultRoles !== false` 时给未覆盖的输出 ordinal 自动造 `normalizeRole({ type:'indexed', base: kind, index: ordinal })`（即 `base:'face'/'edge'/'vertex'` 的伪角色）。`fillet.ts`/`chamfer.ts`/`shell.ts`/`fai_drill.ts` 调 `propagateTrackedJournal` 均未关它。实测 `cad.fillet(b, { edges:'all', radius:1 })` journal 的 `indexedBases` 含 `['face:face','edge:edge','vertex:vertex']`。 | §4.3 L292「禁止按本轮生成面/边数组下标构造角色」；§3.5 零猜测 |
| B2 | **`loft`/`sweep` 拿输出数组下标造出生角色** | `packages/core/src/api/internal/topo-tracking.ts:204-226` `buildOrdinalBirthJournal` 用 `kernel.getSubShapes` 输出数组下标 `i` 造 `indexed('<op>-face/edge/vertex', i)`。`corrections.md` §4 把这称为“构造期角色”，实为数组枚举序号。 | §4.3 L292、§4.5（loft/sweep 未在首批构造映射实证清单内） |
| B3 | **pattern 用几何最近邻猜实例 + label 正则** | `topo-tracking.ts:861-950` `buildPatternJournal` 用 `r.inverse(c)` 后对包围盒中心/质心做最近邻距离匹配配对 replica 与 seed，从 `r.label` 正则 `/\[(\d+)\]/g` 解析实例序号（非定义槽位下标）；catch 出错返回 `undefined`（不挂显式 `noTracking` journal）。 | §4.3 pattern 行与 L290（精确逐实例 ordinal 映射、0 基定义槽位、含实例 0 的 `instance` 节点）、§7.6 |
| B4 | **`extrude` 边序号不是草图轮廓段序号** | `topo-tracking.ts:397-493` `buildExtrudeBirthJournal` 的 `prof-bottom`/`prof-top`/`side-edge` 的 `index` 来自遍历 `edgeShapes` 的计数器 `profBottomIdx++`/`sideIdx++`，未按“外环在前、内环按序在后、环内 wire 遍历序”对齐草图段，未经带内孔/非对称多段轮廓实证。 | §4.3 extrude 行（`i` 为 0 基轮廓段/顶点序号）、§4.5 轮廓对齐要求 |
| B5 | **`hasRoleSupport` 零调用且规则自相矛盾** | `support-table.ts` 的 `hasRoleSupport` 在 `packages/core/src` **无任何调用方**（纯摆设）。实测：`cone` 支持 `top`、`cylinder` 支持 `apex`（共用 `PRIMITIVE_FACE_NAMES`）、`scale`（未分等比）为 `true`、`shell` `edge named('top')` 为 `true`；而运行期已挂 journal 的 `loft`/`sweep`/`linearPattern`（表里写 `'pattern'`）/`boolean`（`BOOLEAN_OPS` 漏 `'boolean'`）全返回 `false`；`indexed` 未限制 `base`。 | §4.5 支持表契约、§4.4 规则 5（不支持即 `noTracking`） |
| B6 | **`originKey` 继承重定位未接、schema 残缺** | `rebaseJournalOrigin`（`overlay-journal.ts:728-785`）在 `src/` **零调用**。实测 `cad.translate(b, { offset:[5,0,0], originKey:'placement:two' })` 不报错但完全忽略，结果 origin 仍是 `var:b`。`propagateIdentityJournal` 不收 `originKey`；`define-op.ts` 的 `AUTO_INHERIT_TOPOLOGY_OPS`（含非等比 `scale`）一律 `identityByOrdinal:true` 透传。`originKey` 只在 `box`/`cylinder`/`cone` 与 `extrude` 的 schema/`argKeys`/TS 类型完整落地；`fillet`/`chamfer`/`revolve` 仅代码零散读取或 cast。 | §4.2.1 继承 vs 显式 `originKey`、§4.2.3 放置位置与 `arg-spec` 接线、§4.3 变换行非等比 `no-tracking` |
| B7 | **origin 去重键错误 + 函数体内绑定点失效 + `E_ORIGIN_MULTI_BIND` 零实现** | `origin.ts:65-87` `claimedBindings` 是 `Set<string>` 只按 `'var:b'` 字符串去重（非 `(scriptSourceId, 绑定点AST节点ID, origin)`），不同函数各自的局部 `b` 会互抢导致第二次 `noTracking`；`createBirthJournal` 在产出前就先 claim，后续产出 `noTracking` 也白占坑。函数体内 `const b = cad.box(...)` 两次调用均 `noTracking`：因 `direct-executor.ts` 只对 `ns.op(...)`/成员方法包 `__rootCall`，本地函数调用 `makeBox()` 不带 root binding，且外层 caller 绑定与内层语句左值缺少分帧优先规则；`callWithRootOrigin` 在 `finally` 用 `takeCurrentRootOrigin()` 粗暴清空，对 async 嵌套不安全。`origin-context.ts:65` 对数组 `bindings` 恒返回 `bindings[0]`。`origin-guard.ts` **不存在**。`E_ORIGIN_MULTI_BIND` 在 `parse-error.ts` 和 `docs/api-contract` 里有声明，但全仓 `src/` **零发射点**（corrections 第 75 行说“未覆盖所有词法分支”是低估，实为完全未实现）。 | §4.2.2、§4.2.4 约束 1–4、§6 变量名约束判据 |
| B8 | **`fillet`/`chamfer`/`shell` 边顶点传播不走原生边历史、派生角色靠数量猜** | `topo-tracking.ts:318-334` `historyFromFaceEvolution` 把 `faceEvolution` 全硬编码为 `kind:'face'`；fillet/chamfer 只传它进 `propagateJournal`，edge/vertex 实际靠 hash 匹配 + `defaultRoles` 序号兜底，未用已解码的 `edgeModifiedIndexed`/`edgeGeneratedIndexed`/`edgeDeletedIndexed` 通道。`generatedFilletRoles` 仅因 `parentEdgeKeys.length === generatedOrdinals.length` 就按下标配对父边与生成面（corrections §4 第 45 行却写“不一一对应时不猜测”——数量相等根本证明不了拓扑顺序对应）。`computeFilletRimRoles` 把无法区分的多条边全赋 `'rim'`（靠合并成 `split` 尚可，但需在父边有 role 且仅按定稿规则赋 `rim`）。`face-evolution.ts`（约 L677–686）仍有 `try { edges = decodeSubShapeEvolution(...).edges } catch { edges = undefined }` 静默吞解码错误。 | §4.3 fillet/chamfer 行、§4.4 规则 4（解码失败不伪造墓碑、不静默当存活）、P2.4 |
| B9 | **布尔交线 `xsect` 同 origin 误判 + 引用比较** | `topo-tracking.ts` `computeBooleanXsectRoles`（约 L634）`if (a.origin === b.origin) continue` 错杀“同 origin 不同 role”的合法邻面交线；去重比较用 `u.role === k.role`（对象引用相等）而非 `sameRole`/结构键。`overlay-journal.ts:531-534` 在多层循环里对 `historiesModified`/`historiesDeleted` 用 `.find(...)` 线性查找，O(N²)。`unify: true` 的布尔结果直接丢 journal（`journalOfShape === undefined`）。 | §4.4 规则 2/3/4、§4.3 布尔行 |
| B10 | **`cad.evolution` 只拿 `lastOp` 当开关，数据全靠旧 `slot.evolution`** | `packages/core/src/topology/evolution-query.ts:469-478` `evolutionOf` 校验 `journal.lastOp` 存在且 `snapshot.op === lastOp.op` 后，直接返回 `getSlot(shape).evolution`。而 `lastOp` 类型 `JournalLastOp`（`journal/types.ts`）只有 `{ op: string }`，不含数据。快照由 `buildEvolutionSnapshot` 生成，仍依赖 `inputRoleTable`/`faceEvolution`/`EvolutionSource`，用 `minimalHint()` 造带 `hint` 的旧 `FaceTopoRef`，无 roleTable 时造 `role: face:${i}`；且 `evolution-query.ts:429` 用模板字符串 `` `${ref.origin}\u0000${ref.role}` `` 做去重键（一旦 `ref.role` 是 `Role` 对象就会全变 `[object Object]`）。因此 completion-plan §5 第 243 项与 corrections §1 第 17 行宣称“已切到只投影根 `lastOp` 快照”是**不完整的**：门禁是 `lastOp`，真值仍是旧 slot 快照。 | §4.6.4（`EvolutionRef` 用新 `TopoRef`、删 `minimalHint()`）、P3.4、§4.7 拍板 7 |
| B11 | **`lineage-resolve.ts` 改 `?? []` 引入静默丢面与基准错位** | `packages/core/src/topology/naming/lineage-resolve.ts:133`（提交 `97274df1`）把 `?? [o]` 改成 `?? []`，但文件头 L20–24 注释仍写 `?? [o]` 且明确警告“空集会被上层当成面被删除”。根因：`brep/face-evolution.ts` 的 `decodeEvolution` 返回的是 **0-based** map 且**只装 `evo.modified` 项**（unchanged 存活项与 deleted 项都不在 map 里），而 `lineage-resolve.ts` 按 **1-based**（`o - 1`）推进读取，`define-op.ts` 又把 `oslot.faceEvolution` 直接传给 `attachEvolution`。实测：map 只有 `[[2,[2]]]`、查询 ordinal `1` 时返回**成功的 `hashes: []`**（未修改存活项被静默丢弃）。`?? [o]` 会复活已删项，`?? []` 会杀掉未上报的存活项——**这条只看 `modified` map 的路径本身信息不全，修补单行无解**。 | §3.5、§4.4 规则 3（unchanged 须精确 hash 判定、删除进墓碑）、P4.2 |
| B12 | **公开类型与 `PartNaming` 未按硬切 schema 落地** | `packages/core/src/topology/naming/types.ts` 仍定义旧 `FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef`/`DerivedFaceTopoRef` 四元联合 `TopoRef`；`FaceNaming`/`EdgeNaming` 仍保留必填旧 `origin`/`role`/`faces`/`hint` 字段，仅新增可选 `topoKey?`；`PartNaming.vertexNaming?` 仍为可选；L276 注释仍写错误的“序号(1起) ↔ 数组下标”（应为 0 基 ordinal ↔ 数组下标）。`capture-topo-ref.ts` 对不含 `'topoKey' in row` 的旧 row 仍走 `faces`/`origin+role+hint` 旧分支。`resolver.ts` 仍导出 `TopoRefInput = TopoRef | JournalTopoKey | ExportedTopoKey` 并走旧 4 分支 `resolveFaceTopo` 等；`ref-params.ts` `isTopoRef` 只查 `role != null`（字符串 role 也返回 true，返回类型还是 `TopoRefInput`），并非只认运行时 `TopoKey`。 | §4.2.4 类型收敛（L265–270）、§4.6.1、§4.7.1 schema、Q5=B |
| B13 | **消费方“半迁移”与未迁移并存** | `up-to.ts`/`draft.ts`/`shell.ts`/`fai_drill` 能接运行时 `TopoKey` 但仍保留旧兼容分支或 `hint` 旁路（`resolveFaceGeometry` 仍有 `'hint' in ref` 分支；corrections §6 第 65 行说“已打通”、第 73 行又说“迁移尚未开始”，实为半迁移）。`shell.ts` 的 `ShellFaceSelector` 类型与 JSDoc 仍含 `FaceTopoRef` 且写“禁止 cad.faceRef”旧提示；`step-pmi.ts`/`step-pmi-import.ts`/`api/pmi/types.ts`、`assembly/types.ts`/`entities.ts` 尚未完成 `importTopoKey`/`exportTopoKey` 边界收口；`up-to`/`draft`/`shell`/`evolution-*` 等旧 `minimalHint` 未清。 | §4.6.4 消费方清单 |
| B14 | **离线迁移工具误转、漏转且被公开导出** | `packages/core/src/topology/naming/migrate.ts`：① 实测 `legacyRoleToRole('face_3')` 返回 `namedRole('face_3')`（其自身 JSDoc L114 却声称返回 `undefined`），`'gen:0'`→`indexed('gen',0)`、`'hole:1'`→`indexed('hole',1)`，违反严格转换表；② L266 先强制 `rec.origin` 为 string，导致旧 `{ kind:'edge', faces:[...] }` 即使传了显式 `partNameToOrigin`/`roleMap` 也一律进 `unmigrated`（违背 §4.8 L590）；③ `boundNameAtLine` 只查 VariableDeclaration/赋值左侧 Identifier，不验证 RHS 是形状 op 调用、不验证该行只有这一条语句（`const x = 123` 或一行两条声明都会错映射 `var:x`）。④ `legacyRoleToRole`、`migrateTopoRef`、`migrateRole` 经 `naming/index.ts` `export * from './migrate'` 公开导出。因此 completion-plan §5 第 245 项勾 `[x]` 不成立。 | §4.8 L585–590、§7.7（仅显式离线工具、不进热路径） |
| B15 | **静态守卫弱、公开旧子路径残留、常设文档有 `docs/plans/` 引用** | `no-legacy-topology-imports.test.ts:42` 对全文正则匹配函数名（注释会误报），L48–53 只查 `edgeRef.ts`/`face-ref.ts`，**漏查 completion-plan W3.4 要求的 `resolver.ts` 禁止 `roleTable` 导入**。`packages/core/test-d/exports-subpaths.test-d.ts` 仍导入 `@faicad/faijs/topology/naming/lineage`、`roles` 等旧子路径；旧 `migrate*` 在公开 barrel。`docs/api-contract.md`（及 `.zh.md`）CAM 小节仍残留 `docs/plans/2026-11-02-cam-web-port-design.md` 链接（P4.3 若 grep `docs/plans/` 会命中）。 | §4.8 L575、P4.2、P4.3 |
| B16 | **未追踪输出不挂显式 `noTracking` journal，且存在未接算子与 Wave 1 遗漏** | `extrude.ts`/`revolve.ts` 在 `journal.noTracking === true` 时无 `else`（不调用 `setJournalOfShape`），`shell.ts` 在 `source === undefined` 直接 return，导入类入口/`unify:true` 同样 `journalOfShape === undefined`（而非显式 `noTracking:true` 空 journal）。未接 journal 的算子：`drill`/`pocket`/`punchHole`/`loftAdvanced`/`sweepRaw`/`offset`/`draft`/`splitByPlane`/`split`/`boss` 等（`drillBrep`/`pocketBrep` 走无历史 `kernel.cut`，部分只走 `withResultRoles(...,'reconcile')` 产旧 `roleTable`）。**旧交接文档 §4 完全漏掉了整个 Wave 1 剩余清单。** | §4.4 规则 5/6（空活表 + `noTracking:true`，不透传父 journal）、§4.2.4 约束 4（`splitByPlane` 解构也 `noTracking`） |
| B17 | **视图桥实现与测试偏离 §4.7.2** | `view-bridge.ts:16-23` `BridgeRecord.ownerShape` 用**强引用**存进全局 Map（最多滞留 4096 个 Shape/BREP），非方案要求的 `WeakRef`；`trimRecords` 按插入顺序删（FIFO），更新已有 key 不刷新位置，**不是 LRU**；`occurrenceId` 参数被 `void` 丢弃；`records` 仅以 `String(refId)` 为键，而 `ReferenceId`（`topology|<selectorType>|<displaySelector>`）不含 snapshot token，跨 Shape/跨快照相同 selector 字符串会互相覆盖记录。桥完全未接 `DisplayCrosswalk`（`display-crosswalk.ts` 公开导出 `resolveDisplayFaceHit` 按 `(mesh.id, generation)` → `faceIndex1`）与生产拾取链路。测试 `topo-bridge-and-dressup.test.ts`（5 个 `it`）全用手工伪造 Map 与 `{}` shape；“split 双向 undefined”的反向断言用的是正向已返回 `undefined`、**从未写入 `records` 的 `refId`**，所以反向 `undefined` 只是“查无记录”，没测到“已登记记录后来变 split 被拒”的逻辑。容量上原方案只要求“有界上限/LRU”（`10,000` 只是 completion-plan 举例，现 4096 有界即可，不算硬偏差）。 | §4.7.2、P4.1 |
| B18 | **性能基准名不副实且跑法配置错位** | `packages/core/bench/topology-journal.bench.ts` 只用纯 `createBirthJournal` + `identityByOrdinal:true` 合成链，无真实 OCCT dressup；因 `propagateJournal` 层深 `>16` 自动 compact（`overlay-journal.ts:657`），**名为 20 层的链实际层深约 5**——这就是 corrections §7 记录“20 层 lookup 291k hz 反而比 1 层 218k hz 快”的真正原因（压平伪影）。compact 一致性只比单个 `TOP_ROLE` 的 JSON，未验全量 key 与墓碑集；未断言 20 层 `encodeRole` 长度 O(d) 线性；未测 `cad.topo`/`resolveTopoKey` 与句柄滞留。此外 core `npm run bench` 是 `vitest run --config vitest.perf.config.ts`（`include: bench/**/*.bench.ts`、`setup-perf.ts` **只注册 brepkit 引擎**），而旧交接文档用 `vitest bench bench/...` 默认配置——跑法口径不一，若真按 perf 配置加真实 OCCT 用例还会跑在只注册 brepkit 的 setup 上。completion-plan §5 第 249 项勾 `[x]` 不成立。 | P2.5、§4.4 规则 9 |

### 2.3 原方案 P1–P5 真实进度分层评估

完成度为按验收判据覆盖面的**粗略估计（非精确度量）**：

| 原方案阶段 | 粗略完成度 | 真实判断 |
|---|---|---|
| **P1 基础类型/Role/journal/解码** | 55%–65% | 纯类型、8×3 矩阵、边界序列化、overlay 结构就位；但 `defaultRoles` 伪角色、O(N²) 查找、`createBirthJournal` 提前占坑、`originKey` 参数面残缺、`E_ORIGIN_MULTI_BIND`/S2 与 `origin-guard.ts` 未做、P1.1 OCCT 边历史 go/no-go 未形成权威核对表。 |
| **P2 核心算子真实接入** | 30%–35% | 看似挂了很多 journal，实则大量依赖伪序号、hash 兜底、几何最近邻与 `identityByOrdinal`；`shell`/`fai_drill` 未真正完成 `*Indexed` 边/点传播；dressup 链 `fillet-face` 靠数量配对；`rebaseJournalOrigin` 未接；大量未接算子连显式 `noTracking` journal 都没挂。 |
| **P3 唯一解析器/公开 API/命名行/消费方** | 40%–45% | `cad.topo`、`resolveTopoKey`、`edgeRef`/`faceRef`、`fillet`/`chamfer` 门禁已完成硬切；但 `types.ts`/`PartNaming`/`resolver.ts`/`ref-params`/`capture-topo-ref` 未切，`up-to`/`step-pmi`/`assembly`/`evolution-*` 未彻底收口，`cad.evolution` 数据仍来自 `slot.evolution`，`sN` 测试未按语义迁移完。 |
| **P4 视图拾取桥 + 旧载体删除** | 20%–25% | 旧 `LineageGraph`/`roleTable`/`*WithRoleTable`/slot 双写**一样未删**；视图桥是孤立内部雏形（强引用/FIFO/键覆盖/未接 DisplayCrosswalk 与生产拾取/4 条规定测试未做）。 |
| **P5 单步验证/文档/版本与 CI** | 30%–35% | 当前 HEAD GitHub CI 虽绿，但那是未达标代码的绿；bench 失真；常设文档仍引用 `docs/plans/` 且宣称了未实现的 `E_ORIGIN_MULTI_BIND`；`corrections.md` 多处失实。 |
| **总体** | **全范围约 40%–50%；硬切终态约 30%** | 底层纯数据壳子完成过半，但用户拍板的“真实身份、无猜测、Q5=B 彻底删旧链”两个核心目标偏差很大。接手者**不能从 Wave 2 消费方迁移直接往下做**，必须先按下面 R0–R6 的顺序把伪身份源头堵住。 |

### 2.4 `corrections.md` 与 `completion-plan.md` 必须同步纠正的失实表述

以下修正**必须与 R0 或对应阶段代码放在同一 commit**，不单独提交文档：

1. `corrections.md` 第 3 行与 `completion-plan.md` L6/L52：把 `28d3f799` 标为文件“哈希”改为注明其为初始提交号，文件校验哈希统一写 `git hash-object` 值 `324b2224d7a9e49d8276a001b6b8cbb31323e2e7`。
2. `corrections.md` §1 第 17 行与 `completion-plan.md` §5 第 243 行（`[x]`）：改为如实描述“当前 `lastOp` 仅作 `{ op }` 门禁，records 仍来自旧 `slot.evolution`；真正由 journal 提供快照在 R4.4 完成”，`[x]` 改回 `[ ]`。
3. `corrections.md` §4 第 42 行：
   - 删掉 `loft`/`sweep`“按输出序号生成 `<op>-face/edge/vertex:i` 构造期角色”作为合法持久身份的表述（改为：已识别为输出数组下标伪角色，R0/R3 撤除，未实证前显式 `noTracking`）。
   - `shell`“新造面得语句绑定 origin 下的 `indexed` 面角色”若不是精确构造映射而是序号兜底，同步撤除并记录。
   - 补充说明 `defaultRoles` 在 fillet/chamfer/shell/fai_drill 中产生 `base:'face'/'edge'/'vertex'` 伪角色的问题及 R0 关闭措施。
4. `corrections.md` §4 第 45 行：“当生成面数与父边 key 数不一一对应时不猜测配对”改为如实记录“当前代码仅以 `length` 相等作判据按下标配对，不能证明拓扑一一对应，R3.5 改为仅在内核精确因果通道支持时赋 `fillet-face`”。
5. `corrections.md` §4 第 47 行：“旧 `roleTable`/`lineage` 载体与 `{ faces }` 边输入仍在运行期保留兼容读取”——更新为当前真实状态（`fillet`/`chamfer` 的 `{faces}` 与 `edgeRef`/`faceRef` 的 legacy 回退**已删除**；仍在的是旧 `TopoRef`/`roleTable`/`LineageGraph` 内部消费链与类型）。
6. `corrections.md` §6 第 65 行与第 73 行自相矛盾：统一改写为“`upTo`/`draft`/`shell`/`fai_drill` 已能消费运行时 `TopoKey`（经 `resolveTopoRef`），但旧 `FaceTopoRef`/`hint` 分支未删，属半迁移；`step-pmi`/`assembly`/`ref-params` 类型收口未完成”。
7. `corrections.md` §6 第 75 行：“`E_ORIGIN_MULTI_BIND` 未覆盖所有词法分支”改为“全仓 `src/` 零发射点，完全未实现；`api-contract` 提前写入该码，R2.5 实现或 R0 先行标注未实现”。
8. `corrections.md` §7 第 92 行 bench 数据：注明“20 层链因 `>16` 自动 compact 实际压扁到约 5 层，故 20 层 lookup 快于 1 层是压缩伪影，该组数据作废，待 R6.4 重测”。
9. `completion-plan.md` §5 第 243、245、249 行误勾的 3 个 `[x]` 全部改回 `[ ]`；并在文件顶部加醒目声明：本文件已被 `2026-12-27-topology-system-refactor-progress-handoff.md`（全面重写版）取代，仅作历史存档，不再作为执行依据。

---

## 3. 后续开发的不可违背红线（验收总纲）

以下红线来自 §0 用户原话、原方案 §3/§4/§6/§7 与已定稿评审契约，任何阶段都不得用“让测试先绿”为理由突破：

1. **持久身份只来自真实因果映射**：
   - 禁止按输出子形状数组下标构造持久角色（包括 `indexed` 的 `base` 写成 `'face'`/`'edge'`/`'vertex'`/`<op>-face` 等枚举类别）。
   - `indexed` 只允许用于原方案 §4.3 明确定义的**语义类别槽位**（如 `wall`、`prof-bottom`、`prof-top`、`side-edge`、`corner-bottom`、`corner-top`、`rev-face`、`rev-rim-start`、`rev-rim-end`、`rev-corner-start`、`rev-corner-end`），且 `index` 必须是 **0 基草图轮廓段/母线段序号**（外环在前、内环按草图轮廓数组顺序在后、环内沿 wire 遍历序），经带内孔/非对称轮廓 OCCT 测试证明与输出 ordinal 对齐。pattern 用 `instance`（`index` 为 0 基**定义槽位**下标，实例 0 也是 `{ type:'instance', base, index: 0 }`），禁止 `label` 正则与几何中心最近邻。
   - 派生角色（`fillet-face`/`fillet-rim`/`xsect`/`incident`）必须按 §4.3 结构规则嵌套真实父实体 `TopoKey`（父边无 role 就不造 `fillet-rim`，邻面无 role 就不造 `xsect`），禁止靠“数量相等”按下标配对。
2. **诚实 `noTracking` 且显式挂 journal**：凡 `hasRoleSupport === false`、算子必需历史通道缺失、`*Indexed` 解码失败、所需 hash 通道不可用或长度不齐、历史不确定性出现时，输出**显式空 journal + `noTracking: true`**（空三表 + 空 `removed` + **不写 `lastOp`**，不透传父 journal、不写假墓碑）。解析一律抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`）。**全仓所有返回 Shape 的路径（含匿名中间结果、导入 `load`/`import_step`/`import_brep`/`fromMesh`、未接入算子、`unify:true`）都必须挂显式 `noTracking` journal，禁止 `journalOfShape(shape) === undefined` 悬空**（开发期可用一个统一 helper `setUntrackedJournal(shape)` 收口）。
   - 区分两个粒度（严格按已定稿口径）：
     - **算子级传播通道不可用 / 解码失败 / 不确定性** → **整次 `propagateJournal` 输出 `noTracking: true`**（评审第 8 条“二选一”已定稿整次降级）。
     - **算子本身支持且通道可用，仅个别输入是匿名 `noTracking` 或个别父边无 role**（§4.4 规则 5“输入局部缺身份”）→ 不清空其它有身份输入的存活继承映射，只省略依赖无 role 父实体的派生 key；若最终没有任何可用持久 key，则将输出 `noTracking` 置 `true`（同时省略 `lastOp`）。
3. **运行时 `Role`/`TopoKey` 全结构化、边界外零字符串 role**：运行时账本、`TrackedEntity.role`、`cad.topo` 返回值、`PartNaming.topoKey`、`resolveTopoKey` 入参的 `role` 恒为 `Role` 对象（`typeof role === 'object'`），不含外层 `kind` 重复字段、无 `'edge:'` 等前缀、无坐标/长度等几何数值。`role: string` 只允许出现在 `ExportedTopoKey` 与 `encodeRole`/`decodeRole`/`exportTopoKey`/`importTopoKey` 边界。内部 Map 去重键一律用 `roleIndexKey(role)` / `topoKeyIndexKey(key)`，禁止 `` `${ref.role}` `` 模板字符串（会变成 `[object Object]`）或 `encodeRole` 用于内部诊断（`cad.topo` 候选列表用 `roleIndexKey` 格式化，评审第 9 条）。`isTopoRef` 只认运行时 `TopoKey`（拒绝字符串 role）。
4. **origin 只有两来源，无 `stmt:` 无 `sN` 运行期解析**：`'var:<合法JS标识符>'` 与合法显式 `originKey`（强制含 `:`、ASCII 字母开头、禁 `var:`/`stmt:` 前缀、`[A-Za-z0-9._:-]`、≤128 字符、NUL/控制字符拒绝）。`sN` 运行期一律抛 `E_TOPO_ORIGIN_LEGACY`。`originKey` 占用冲突按 `birthId` 谱系判 `E_TOPO_ORIGIN_REBIND`；同一 AST 绑定点重复执行判重键为 **`(scriptSourceId, 绑定点 AST 节点 ID, 实际发放的 origin)`**，首次 `'var:x'`、第二次无独立 `originKey` 起 `noTracking`，显式不同 `originKey` 各次正常发放。静态规则 S2/S3 绝不抢占 `E_CONTROL_FLOW`/`E_STATEMENT`/`E_REFERENCE`/`E_VAR_REDECLARED`。
5. **`hasRoleSupport` 是真实能力白名单且必须接线**：OCCT 实测通过的精确 `(opKind, kind, role)` 才为 `true`；`smlib` 默认 `false`（`SET_DIFF_HISTORY_ENGINES` 或 `hasAuthoritativeHistory === false` 的集合差跨 op 通道一律 `false`，且禁 unchanged hash 匹配，仅允许纯构造出生映射等已实测非跨 op hash 通道）；`brepkit` 恒 `false`。运行期实际写入任何非 `noTracking` 持久角色都必须落在 `hasRoleSupport === true` 集合内（双向一致性测试钉死），禁止“表写 false 运行照发”或“表写 true 运行伪造”。
6. **OCCT 历史取用单一入口**：所有 occt-only `*WithHistory` 方法统一经 `brep/occt-history.ts`（标注 `occtOnly: true`）取用，不在算子里散落直调 `getOcctKernel()`；L1 已有的 4 项（`filletWithHistory`/`cutWithHistory`/`fuseWithHistory`/`intersectWithHistory`）经 `getBrepApi()`。传播直接消费共享解码器按 `(inputIndex, targetKind, inOrdinal0)` 分桶的结果，不绕 `roleTable`。
7. **序号基准统一**：faijs 内部与 journal `ordinals`、`Role.index`、`SelectorRuntime` `rowIndex` 全部 0 基；只有对外 1 基参数（`faceRef`/`edgeRef` 的序号入参、显式 `allowOrdinals` 的裸 number）在边界显式转换且变量名带 `1Based` 后缀。解析后必须做 0 基越界检查与 `kernel.isSame` 归属校验，越界报 `E_TOPO_NOT_FOUND`，`split` 未 `expandSplit` 报 `E_TOPO_AMBIGUOUS`。
8. **Q5=B 硬切不留双轨**：`topoJournal` 是唯一持久账本，`resolveTopoKey` 是唯一持久解析入口；内部消费者迁完后物理删除 `LineageGraph` 反查、旁挂 `roleTable`、`slot.faceEvolution`/`evolutionSource`/`slot.evolution` 冗余写入和 `*WithRoleTable` 链。离线迁移只留显式 `migrateLegacyRefs`，绝不进运行期热路径。
9. **流程纪律**：先写/改测试并定向跑绿，再跑受影响的测试文件；不靠 CI 找 bug；文档/契约/生成物/`corrections.md`/计划状态更新与对应代码同一 commit，**零纯文档 commit**；每次 commit 后 `git pull --rebase gitcode main`（重跑受影响定向测试）→ 立即推 `gitcode` 与 GitHub 完整 URL → 跟踪该 40 位 SHA 的 GitHub CI 至绿。

---

## 4. 彻底重写的开发计划（R0 → R6 严格按依赖顺序执行）

> **为什么重排顺序**：旧 completion-plan 先做算子铺开（Wave 1）、再做类型迁移（Wave 2）、最后才删旧载体（Wave 3）并把 origin 规则放到 Wave 4——结果是带着 `defaultRoles` 伪角色和未接线的 `hasRoleSupport` 去铺更多算子、在 `cad.evolution` 还依赖 `slot.evolution` 时就想删 `slot.evolution`、在函数体 `var:b` 机制没通时只改测试断言绕过。
> 新顺序：**R0 先止损关伪角色并纠文档 → R1 实测原生历史+账本/解码地基 → R2 origin/支持表/root binding 机制 → R3 算子真实映射接入 → R4 类型硬切/消费方/`cad.evolution` 真收口/离线迁移 → R5 真删旧载体与公开导出 → R6 视图生产桥/真实基准/文档与 CI 终验**。
> 每个阶段内部可再切 2–4 个小步 commit，**每个 commit 都必须：代码 + 测试 + 对应常设文档/生成物/`corrections.md` 同一 commit；本 commit 涉及的定向测试全绿；不单独提交文档；commit 后立即按 §1.3/§6 双推。**

### 阶段 R0：止损——关闭伪身份源头、隔离坏路径、纠偏计划与失实文档（第一个可提交单元）

**目标**：立刻停止系统继续产出伪持久角色；纠正 completion-plan 误勾和 `corrections.md`/契约文档的失实声明；本文随此阶段首个代码 commit 一起入库。

1. **代码止损（本阶段必须有代码改动，因此文档可合法同 commit 入库）**：
   - 在 `packages/core/src/topology/journal/overlay-journal.ts`：
     - 彻底**删除** `defaultRoles` 输入选项及 L617–620 自动造 `indexed(kind, ordinal)` 的分支（所有调用点同步去掉该字段，`tsc` 保证零残留）。
     - 去掉 `propagateJournal` 默认的 `identityByOrdinal` 猜测透传风险：无显式历史/构造映射输入时不得默认当 `identityByOrdinal` 透传（仅显式已证 1:1 刚体路径由调用方明确传 `identityByOrdinal: true`）。
   - 在 `packages/core/src/api/internal/topo-tracking.ts`：
     - 停用 `buildOrdinalBirthJournal` 给 `loft`/`sweep` 按输出数组下标造 `<op>-face/edge/vertex:i` 角色的路径（删除该函数或改为返回显式 `noTracking` 空 journal），`loft`/`sweep` 在 R3 拿到精确构造映射前统一挂显式 `noTracking` journal。
     - 停用 `buildPatternJournal` 的最近邻几何匹配与 `r.label` 正则路径，pattern 在 R3.3 精确槽位映射落地前统一挂显式 `noTracking` journal（catch 分支也挂 `noTracking` journal，不返回 `undefined`）。
     - 对 `fillet`/`chamfer`/`shell`/`fai_drill`：删掉 `defaultRoles` 参数后，凡 R3.5/R3.6 尚未接入真实 `*Indexed` 边历史的通道，按 §3 红线 2 走诚实 `noTracking` 或只保留能被 `*Indexed` 精确继承的 key——**不允许再留序号兜底让测试假装追踪成功**。受影响的旧测试在本步同步改成断言“不支持组合抛 `E_TOPO_NO_ROLE_TABLE`”或改用选择器/`allowOrdinals`（禁止用 `.skip` 蒙混）。
   - 隔离 `lineage-resolve.ts` 坏逻辑（提交 `97274df1` 的后遗症）：grep 确认运行期还有谁调用 `lineage-resolve`，把这些生产调用方切到现有 `resolveTopoKey`（若输入是旧引用则要求走显式选择器，不走静默猜测）；在 R5 整文件删除前，先把 `lineage-resolve.ts` 中 1-based 读 0-based `modified`-only map 的逻辑从生产路径摘掉，并把 `lineage-resolve.test.ts` 里钉死 `?? []` 静默空 `hashes` 的断言改为显式拒绝/删除对应旁路单测（若该函数在 R5 前已无任何调用方，允许在 R0 直接删除文件与其专属死测试，避免带着坏代码进入后续阶段）。
2. **文档纠偏（全部放进本 R0 代码 commit）**：
   - 本文（已重写）与 `docs/plans/2026-12-27-topology-system-refactor-completion-plan.md` 顶部“已被本文取代”声明、§5 三个误勾 `[x]` 改回 `[ ]`。
   - 按 **§2.4 全部 9 条**更正 `corrections.md`（同时把 `corrections.md` 里失实的算子接入清单更新为 R0 止损后的真实清单）。
   - 修正 `docs/api-contract.md` 与 `.zh.md`：把尚未实现的 `E_ORIGIN_MULTI_BIND` 标注为“规划中/未实现”或直接暂时从“已支持静态诊断”列表移出（R2.5 实现后同 commit 正式写入），并删除 CAM 小节的 `docs/plans/2026-11-02-cam-web-port-design.md` 引用（改为自包含说明）；跑 `verify-translation-pairing.ts` 更新 `.i18n.yaml`。
3. **R0 定向验证（只跑受影响文件，`--maxWorkers=1`）**：
   - `packages/core/test/topology-journal/` 全目录；
   - 受关 `defaultRoles` 影响的 `test/api/{fillet,chamfer,shell,loft,sweep,loft-history,sweep-history,extrude-history}.test.ts`（存在哪个跑哪个）、`test/topology/evolution-boolean-history.test.ts`、涉及 pattern 的命名测试文件；
   - `packages/core` 单包 `tsc --noEmit --incremental false`；
   - `verify-translation-pairing.ts --write docs/api-contract.md` 后 `--check`。
4. **commit 与推送**：英文 commit message（如 `refactor(topology): stop fabricating ordinal roles and align handoff plan`），message 中含 `BREAKING CHANGE:`（未精确映射的 loft/sweep/pattern/fillet 派生项转为 noTracking 或精确错误码）。按 §1.3 流程 rebase → 重跑上述定向测试 → 推 `gitcode` 和 GitHub 完整 URL → 用完整 40 位 SHA 查 CI。

### 阶段 R1：OCCT 原生历史 go/no-go 实证 + 共享解码器与 overlay 账本地基加固（原 P1.1/P1.3/P1.6 + P2.4 前置）

**目标**：先弄清 OCCT 内核到底给了哪些真实、同序的边/面/顶点历史，再动算子；彻底消除解码静默吞错和 O(N²) 查找。

1. **R1.1 OCCT 历史 go/no-go 实证矩阵（先写测试跑出事实，产出落为常驻 `*.test.ts` 核对表）**：
   在 `packages/core/test/topology-journal/occt-history-capability.test.ts` 写实证测试（测试断言的是“已核实通道的真实行为”，不允许断言伪造值），逐通道记录到 `corrections.md` 新增的“OCCT 原生历史核对表”：
   - 实测 L1 `filletWithHistory` 与 `occt-history.ts` 的 `chamferWithHistory`：返回的 `faceModifiedIndexed`/`faceGeneratedIndexed`/`faceDeletedIndexed` 与 `edgeModifiedIndexed`/`edgeGeneratedIndexed`/`edgeDeletedIndexed` 是否非空；source `input`/`ordinal` 与输入 `getSubShapes(shape, kind)` 0 基下标是否同序；target `position` 与输出 `getSubShapes(result, kind)` 0 基下标是否同序（若不同序，在解码层写统一映射函数并用 `isSame` 验证）。
   - 实测**“生成 fillet 面 ← 唯一父边”是否有内核历史因果证据**（例如 `faceGeneratedIndexed` 的生成来源编码是否指向父边，或内核是否另有生成面对应通道）：有 → `fillet-face` 允许进入后续支持表；无 → 明确记录 `fillet-face` 在 OCCT 上无法无猜测生成，`hasRoleSupport('fillet'|'chamfer', 'face', filletFaceRole)` 保持 `false`（原方案允许“映射做不到则不赋单一 role/标 false”，禁止拿数量配对凑出 `fillet-face`）。
   - 实测 `shellWithHistory`（open/closed/outward）、`translateWithHistory`/`rotateWithHistory`/`scaleWithHistory`/`mirrorWithHistory`（区分等比/非等比）在 face/edge/vertex 三 kind 上的 `*Indexed` 填充与 ordinal 同序性。
   - 实测 `union`/`subtract`/`intersect` 多输入 `(inputIndex, ordinal)` 分桶行为：A 的第 0 面与 B 的第 0 面不能串桶；两个输入含同位置全等面导致同一 hash 对应多个输出 position 时记 `split` 而非盲选。
   - 核实 `kernel.subShapeHashes(handle, 'edge'|'vertex', BREP_HASH_BOUND)` 返回数组长度与 `getSubShapes` 数量及下标一一对应；smlib 的 `ordinalHash` 跨 op 必变写成显式 `GOTCHA:` 测试钉死。
   - `pattern` 精确槽位映射原型测试：验证不依赖 label/质心，能否在 op 内部按定义实例变换逐个建立“定义槽位 `instIndex` → 种子子形状 → 输出 ordinal”对应关系；`extrude` 带内孔 + 不对称多段轮廓的轮廓段序 → 输出 `wall`/`side-edge`/`prof-*` ordinal 直接映射测试。
   - 门禁规则：某通道为空或缺原语 → 该精确 `(op, kind, role)` 组合在支持表标 `false` 并输出显式 `noTracking`；若属于硬必接的 OCCT 原语缺失（如 fillet 边历史未填），按原方案 P1.1 记为 `occt-wasm` 上游补原语依赖（独立小 PR 路径写进 `corrections.md`），上游补齐前**绝不伪造 role**。
2. **R1.2 共享按 `(inputIndex, targetKind, inOrdinal0)` 解码纯函数**（`packages/core/src/brep/subshape-evolution.ts`）：
   - 从 `parseIndexedEntries`/`parseIndexedPairs` 抽出共享纯解码器并导出（供 `brep` 与 `topology/journal` 内部复用，不进公开 API），输出 `modified: Map<inputIndex, Map<inOrdinal0, outOrdinal0[]>>`、`generated: Map<inOrdinal0? -> 严格按定义>`（注意 `generated` 语义以输入源编码实测为准，若编码不含源 inOrdinal 则返回独立生成集合结构，不硬塞 inputIndex 维度）与 `deleted: Map<inputIndex, Set<inOrdinal0>>`。
   - 严格按目标 kind（face=4、edge=6、vertex=7）过滤 target、核对源 kind；数组长度截断、count 越界、负下标、非整数一律返回显式 `decodeFailed`（Result 联合或抛内部专用错误），禁止静默 `slice` 截断或跳过。
   - 原 `decodeSubShapeEvolution` 改调共享解码器，保持既有测试通过并补截断/越界/跨 kind 过滤单测。
   - **删除 `face-evolution.ts` 的 `catch { edges = undefined }`**：边演化解码失败必须向调用方传播“历史不可用”信号，触发传播方整次显式 `noTracking`，绝不静默当 `edges` 不存在继续按 face-only 传播；补防回归测试（构造损坏 `*Indexed` 编码 → 断言输出 journal `noTracking === true` 且无假墓碑）。
3. **R1.3 `overlay-journal.ts` 账本与 `noTracking` 一致性加固**：
   - `propagateJournal` 严格实现 §4.4 规则 3 固定优先级（按 `(inputIndex, inOrdinal0)` 作用域，`input` 字段必须匹配当前 `inputIndex`）：① `deleted` → 写本层 `removed`（键含 `kind`）；② `modified` 同 kind 目标 `position`（经 R1.1 验证或映射后的 `getSubShapes` 0 基 ordinal）；③ 以上皆无时的 `unchanged` hash 匹配（仅限非 `SET_DIFF_HISTORY_ENGINES` 且 `hasAuthoritativeHistory` 允许、输入/输出 hash 数组长度与 `getSubShapes` 数量一致的通道；0 个 → `removed` 墓碑、1 个 → `alive`、≥2 个 → `split`，**禁止 `?? [old]` 透传**）。结果 ordinal 统一去重升序。传播过程中任一 kind 必需历史/hash 通道不可用、解码失败 → **整次输出显式 `noTracking` 空 journal**（空三表、空 `removed`、无 `lastOp`）。
   - 把 L531–534 的 `.find(...)` 历史查找改为循环外按 `(inputIndex, inOrdinal0)` 预建 `Map` 桶索引（消除 O(N²)）；比较 `Role` 去重统一用 `roleIndexKey`/`sameRole`，禁止 `===` 引用比较。
   - `createBirthJournal`（`overlay-journal.ts:324-370`）：先完成 `origin` 合法性校验（`isRuntimeOrigin` 通过，非法直接抛 `E_TOPO_ORIGIN_INVALID`/`E_TOPO_ORIGIN_LEGACY`）与 entries 规范化、确认能产出非空有效追踪后，再调用 `claimVariableBindingOrigin`（或由 `origin.ts` 提供“占位后失败回滚”接口，确保任何产出 `noTracking` 的分支都不消耗绑定点/origin 占用名额）。`variableOrigin` 本身也做 `isRuntimeOrigin` 校验，不只靠上游假设。
   - 多输入 journal 合并（`union`/`subtract`/`intersect` 等）：先把每个输入的有效全量视图物化成唯一扁平 `parent`（不保留多条并列 parent 链），同源 birth 谱系同 `(origin, role)` 合并 ordinals（1→`alive`、≥2→`split`、0→`removed`）；异源 `birthId`（进程内 Symbol 元数据，不序列化，沿派生传递）携带相同 `origin` 合流抛 `E_TOPO_ORIGIN_REBIND`。
   - 统一 `setUntrackedJournal(shape)` helper（内部模块）：写入 `{ faceDeltas:new Map(), edgeDeltas:new Map(), vertexDeltas:new Map(), removed:new Set(), noTracking:true }`（**不带 `lastOp`**）。接入 `extrude.ts`/`revolve.ts` 的 `noTracking` 分支（补 `else`）、`shell.ts` 的 `source === undefined` 早退分支、`unify:true`、以及 `import_brep`/`import_step`/`cad.load`/`fromMesh` 等所有导入路径。补测试断言这些路径 `journalOfShape(shape)?.noTracking === true` 且 `lastOp === undefined`，`faceRef`/`edgeRef` 抛 `E_TOPO_NO_ROLE_TABLE`。
4. **R1 定向验证**：`test/topology-journal` 全目录、`test/topology/evolution-boolean-history.test.ts`、`test/evolution-query.test.ts`、`test/evolution-images-compose.test.ts`、受影响的 `import`/`load`/`unify` 测试文件（grep `setJournalOfShape` 改动反查测试），core `tsc --noEmit --incremental false`；同 commit 更新 `corrections.md` §1（把“解码失败粒度”统一明确为整次 `noTracking`，删掉残留的二选一措辞）与 `api-contract`（如有行为变化）。

### 阶段 R2：支持表接线、origin 两来源与绑定点机制、`originKey` rebase 全链路（原 P1.4/P1.5/P2.1 + 原 Wave 4）

**目标**：让 `hasRoleSupport` 成为真实门禁；`originKey` 传了就生效、不传则变量左值生效、两者皆无显式 `noTracking`；`E_ORIGIN_MULTI_BIND` 真正实现。

1. **R2.1 重写 `support-table.ts` 并把 `hasRoleSupport` 接入运行期写入路径**：
   - 规则修正：
     - `named` 面词表按算子分开：`box` 六向（`top/bottom/front/back/left/right`）；`cylinder`（`top/bottom/lateral`，**不含** `apex`）；`cone` 面按实际存在的面（普通尖顶 cone 只支持 `bottom/lateral` 面与 `apex` 顶点角色，`top` 仅在 frustum 有顶面路径经测试放行）；`sphere`/`torus`/`ellipsoid` 按已实测的 `named('surface')` 与各自 `named` 集合，`wedge` 按实测六向 `named` 集合。
     - `indexed` 必须限定 `base` 在允许集合内（`extrude` 只允许 `wall/prof-bottom/prof-top/side-edge/corner-bottom/corner-top` 等 §4.3 表内 `base`；`revolve` 只允许 `rev-*` 白名单），**严禁裸放行 `base:'face'|'edge'|'vertex'`**。
     - `pattern` 类键名改为真实运行 op 名 `'linearPattern'/'circularPattern'/'gridPattern'/'rectangularPattern'/'mirrorJoin'`（只在 R3.3 对应实现拿到精确槽位映射且测试通过的变体上标 `instance` true）；`loft`/`sweep` 只有在 R3 提供精确构造映射后才加规则（R2 阶段保持 `false`）。
     - 布尔规则键包含 `'union'/'subtract'/'intersect'` 以及 `'boolean'`（对应 `cad.boolean` 的 `lastOp.op = 'boolean'`）。
     - `scale` 只在等比且有 `scaleWithHistory` 实证时支持继承角色（非等比 `scale`、`applyMatrix`、`generalTransform` 一律 `false`，除非 `hasAuthoritativeHistory` 或 1:1 保序实证通过）。
     - `shell` 与 `fai_drill` 的 edge/vertex 规则按 R3.6 实测通道开放，R2 阶段只先放已实测的 face 组合；`DRESSUP_OPS` 的 `indexed` 同样受 `base` 白名单约束。
     - `brepkit` 恒 `false`；`smlib` 默认 `false`，排除 `SET_DIFF_HISTORY_ENGINES` 与 `hasAuthoritativeHistory(...) === false` 的跨 op 通道。
   - 运行期接线：
     - `propagateTrackedJournal`/`propagateJournal` 入口查 `hasRoleSupport(opKind, kind, role, engineId)`：算子级不支持或该 `(opKind, kind)` 必需通道 `hasRoleSupport` 为 false → 直接输出 `setUntrackedJournal` 的显式 `noTracking` 结果；具体某条新生派生角色（如 `xsect`/`fillet-face`）不在表内 → 不赋该新生角色（已验证的输入局部缺身份按 §3 红线 2 处理）。
     - `createBirthJournal` 写入每个角色前过滤 `hasRoleSupport(opName, kind, role, engineId)`，不在表内的不写入；全部被过滤则输出显式 `noTracking`。
     - 加双向一致性测试：对所有声明支持的组合跑真实算子断言 `hasRoleSupport` 与运行期产出吻合，且断言 `hasRoleSupport(op, kind, role, 'brepkit') === false` 对所有抽样 role 成立。
2. **R2.2 新建 `topology/journal/origin-guard.ts` 与修正 `origin.ts`**：
   - `claimVariableBindingOrigin` 签名改为接收 `{ scriptSourceId, bindingSiteId, origin }`（`bindingSiteId` 为 AST 绑定点稳定节点序号/位置键，不是变量名字符串），内部占用键为 `` `${scriptSourceId}\0${bindingSiteId}\0${origin}` ``。同一绑定点第 1 次执行返回 true、第 2 次无独立 `originKey` 返回 false（调用方据此产出 `noTracking`）；不同函数的同名局部 `b` 因 `bindingSiteId` 不同**互不抢占**。纯单元测试若直接调旧签名，改为显式传测试用 `bindingSiteId`（不保留“只按字符串 name 全局判重”的旧行为）。
   - 在 `origin-guard.ts` 实现运行时派生判定（新 Shape journal 的 birth 祖先集包含旧 Shape `birthId`）与同名变量非派生重绑定校验（动态绕过静态 S3 时抛 `E_TOPO_ORIGIN_REBIND`），以及 `runCode` 全量重置入口清空占用表与 root origin 栈。
3. **R2.3 按 §4.2.2 修正 AST 根调用 origin 注入与栈帧纪律**（`packages/core/src/cad-runtime/direct-executor.ts`、`topology/journal/root-origin-call.ts`、`origin-context.ts`）：
   - 在 AST 调用点变换（`ast-normalize`/`DirectExecutor`）对**每一个语句 RHS 的根 `CallExpression`**（包括用户函数体内部的 `const b = cad.box(...)`）注入一次性内部 origin 元数据（symbol 键或内部槽，进入 `defineOp` 后在 `argKeys`/`schema` 校验**之前**剥离，绝不进用户 options 或 JSON）；参数位置的嵌套 `CallExpression`（如 `cad.fillet(cad.box(...), ...)` 的内层 `box`）不注入。
   - 用**按对象引用配对弹栈的栈帧**替代 `takeCurrentRootOrigin()` 清空式 `finally`：
     - 外层 `const first = makeBox()`（RHS 是用户函数调用）压入 caller 帧 `var:first`；函数体内若有自己的语句级左值声明 `const b = cad.box(...)`，内层语句 RHS 根帧 `var:b` 入栈并**优先被该语句的 `cad.box` 消费**（`try { push(frame); ... } finally { removeByIdentity(frame) }`，只移除自己那一帧，绝不清空整个栈或误弹外层帧，async 嵌套调用安全）。
     - 若函数体内无内层左值语句、直接 `return cad.box(...)`，维持现有 caller root 回退语义（继承外层调用左值 `var:first`）并写测试钉死、在 `corrections.md` 明确记录这一函数返回包装约定。
     - 本地函数调用 `makeBox()` 的识别基于 AST 函数绑定而非 `ns.op` 字符串前缀；多输出解构 `const { positive, negative } = ...` 的 bindings 数组按**输出 ordinal 取对应元素**（修 `origin-context.ts:65` 恒取 `bindings[0]`），未单独绑定的输出 `noTracking`；`splitByPlane` 未进支持表前即使解构也 `noTracking`。
   - 验收测试（改写现有 `origin-repeat-binding.test.ts` 钉死偏差的断言为原方案正解）：`.faijs` 函数体内 `const b = cad.box(...)` 连续调用函数两次 → 第 1 次 `var:b` 追踪可 `resolveTopoKey`，第 2 次无 `originKey` 显式 `noTracking`（不污染第 1 份），传不同显式 `originKey`（`'ns:item-a'`/`'ns:item-b'`）两次都发放；两个不同函数各自写局部 `const b = cad.box(...)` 调用一次 → **两份都得到各自追踪（不互抢 `var:b`）**，但若二者 birth 谱系无关且以相同 origin 合流进 `union` 则按规则抛 `E_TOPO_ORIGIN_REBIND`；匿名 `const s = cad.fillet(cad.box(...), ...)` 内层 box 仍 `noTracking` 且不抢外层 `var:s`。测试载体用**函数重复调用**而非 `for/while`（`E_CONTROL_FLOW` 仍双拒）。
4. **R2.4 `originKey` schema 全量接线与 `rebaseJournalOrigin` 接入**：
   - 按 §4.2.3 在 `api/surface/arg-spec.ts` 与各 op 的 schema/`argKeys` 为所有支持 origin 的 op 补 `originKey?: string`：params 对象型（`fillet`/`chamfer`/`shell`/`draft`/`revolve`/`extrude`/`loft`/`sweep`/`pattern` 等）放进 params schema 与 TS `*Options` 类型；尾部 options 型（`box`/`cylinder`/`cone`/`translate`/`rotate`/`scale`/`alignTo`/`locate`/`place`/`mirror` 等）放进尾部 options 并同步 `argKeys` 白名单（防 `E_ARGS_UNKNOWN_KEY`）；原本无 options 的 `clone(shape)`/`copy` 等在 `arg-spec` 补尾部 `options?: { originKey?: string }` 并更新 `argNames`/`paramDims`/`argKeys`。
   - 继承型 op（`propagateIdentityJournal` 及 `define-op.ts` 的 `AUTO_INHERIT_TOPOLOGY_OPS`）：未传 `originKey` 时按 §4.4 继承（`identityByOrdinal` 仅限 R1.1 实证 1:1 保序或刚体 `*WithHistory` 路径；非等比 `scale` 未实证前 `noTracking`）；显式传 `originKey` 时先过 `assertValidOriginKey` + `claimOriginKey` 唯一性校验（同谱系允许、无关谱系抛 `E_TOPO_ORIGIN_REBIND`），再调 **`rebaseJournalOrigin(journal, originKey)` + `mapRoleOrigin`** 重定位全部继承 origin、嵌套 `TopoKey.origin` 及墓碑 origin（撞同 `(originKey, role)` 桶合并 ordinals 并标 `split`）。
   - 跑生成器更新 `api/generated/*` 与 `api.d.ts`，更新 `packages/core/test-d/` 正负向类型测试；跑 L1/L2 API 覆盖测试覆盖新 `originKey` 参数分支。
   - 实测防回归：`cad.translate(b, { offset:[5,0,0], originKey:'placement:two' })` 的 journal 所有 origins 均为 `placement:two`（无 `var:b` 残留，嵌套 `parent.origin` 同步改写）；无 `originKey` 的普通 `translate` 仍继承源 origin；`clone`/`copy` 传 `originKey` 不自动包 `instance`；`fillet` 传 `originKey` 作为新生 `fillet-face`/`fillet-rim` 的外层 `opOrigin`。
5. **R2.5 静态规则 S2/S3 落地（`E_ORIGIN_MULTI_BIND`）与重命名收尾**：
   - 新建 `packages/core/src/lang/origin-rules.ts`（**零依赖纯模块，严禁 import `Shape`/`journal`/`topology`，只共享纯字符串常量表**，防 `lang → topology` 分层倒置）：
     - **S2 `E_ORIGIN_MULTI_BIND`**：同一词法作用域内出现第二个同名**形状绑定点**（§4.2.4 定义：RHS 含符号表/`defineOp` 元数据可识别的几何 op 调用或引用已知形状绑定标识符；`let/const/var` 解构每个标识符分别计、`x = <op>`、`cad.fillet(pad,...)`/`pad.fillet(...)` 写回都算；`const x = 123` 不算），且未被 `E_VAR_REDECLARED` 先行拒绝时 → 报 `E_ORIGIN_MULTI_BIND`（诊断带两处位置）；同一脚本顶层命名空间两个可产出持久 shape 的同名声明点同样报。`cad.topo(...)` 返回纯数据不算形状绑定点。
     - **S3 `E_ORIGIN_STATIC_REBIND`** 核对全分支：已声明变量重赋值 RHS 为语法放行的 op 调用且不引用同名变量 → 报 `E_ORIGIN_STATIC_REBIND`（`metadata-extractor.ts` 已有基础实现，核查条件/非顶层等词法分支补齐）。
     - **优先级硬门**：`check-run-differential` 测试矩阵证明 `E_CONTROL_FLOW`（`for`/`while`/HOF 回调）、`E_STATEMENT`（`a = b` 非 op 重赋值、非法解构）、`E_REFERENCE`、`E_VAR_REDECLARED` 在原有负例上**全部保持原优先码不变**，绝不改成 `E_ORIGIN_*`；跨函数不相关的局部 `const b` 静态**不误杀**。
   - 接入 `check()`、lang 诊断码表与 `docs/api-contract`（随代码同 commit，此时把 R0 暂标的“未实现”改为正式支持说明，含精确判定与优先级规则）。
   - 重命名收尾：补 `renameOriginInSource` 跨作用域同名遮蔽只改同绑定标识符、不改对象属性非计算键名与字符串字面量的测试；补 `renameOriginInRefs`/`renameOriginInExportedRefs` 对前缀相似 `originKey`（如 `'var:pad'` 字符串本身非法、`originKey 'ns:pad'` 不被 `'var:pad'` 误改）不误伤测试。
6. **R2 定向验证**：`test/topology-journal`、`test/lang`（或 `lang/` 对应 `origin`/`check-run-differential`/`metadata-extractor` 测试文件）、`test/cad-runtime/{direct-executor,exec-backend-diff,modeling-methods}.test.ts`（按实际所在目录 grep 定位后显式列出）、`test/api/{primitives,fillet,extrude,transform}` 相关文件、core `tsc --noEmit` 与 `tsconfig.type-tests.json` tsc job、`gen-api-dts.ts` 一致性、`api-surface-snapshot.mjs --check`（若变了先 `--write` 并在 commit 写明）、`check-api-test-coverage.ts --package=core`。同 commit 更新 `docs/api-contract.{md,zh.md,i18n.yaml}` 与 `corrections.md`。

### 阶段 R3：核心算子真实出生与传播映射（OCCT 优先；原 P2.2/P2.3/P2.4 + Wave 1 剩余）

**目标**：所有挂非 `noTracking` journal 的算子，其角色都来自 §4.3 规定的构造映射或 R1 实证的 `*Indexed` 原生历史；所有不支持项显式 `noTracking` 并在 `support-table` 与 `corrections.md` 三方一致。

1. **R3.1 基础体出生角色精确核验**：`box`/`cylinder`/`cone`/`sphere`/`wedge`/`torus`/`ellipsoid` 按 §4.3 表核对 `createBirthJournal` 角色：面 `named` 词表、棱 `adjacent.faces` 为相邻两面的**局部 `Role`**（非嵌套 TopoKey，若无局部 `named` 可表达则不伪造）、顶点 `adjacent` ≥3 局部面角色、seam 边不赋持久 `adjacent` role、圆锥 `apex` 仅唯一顶点时赋、圆闭合边顶点关联不唯一不赋单一顶点 role。为每类基础体写 `resolveTopoKey` 回解测试并核验句柄几何（面法向/质心方向、边两邻面 `isSame` 确实对应 `adjacent.faces` 声明的那两面），防止“角色名写对但 ordinal 指错面”。同步对齐支持表 `named`/`adjacent` 规则。
2. **R3.2 `extrude`/`pad` 与 `revolve` 出生映射重做**（`topo-tracking.ts` `buildExtrudeBirthJournal`、revolve 建账处）：
   - 删除按 `edgeShapes` 遍历计数器赋 `prof-*`/`side-edge` `index` 的做法；改为显式遍历**草图轮廓结构**建立“0 基轮廓段号 `i` → 拉伸后该段对应 `wall` 面、`prof-bottom`/`prof-top` 边、`side-edge` 棱、`corner-bottom`/`corner-top` 顶点 ordinal”的直接映射（外环在前、内环按草图轮廓数组顺序在后、每环沿 wire 遍历序）。
   - 顶底盖面 `named('cap-bottom')`/`named('cap-top')` 与 `wall` 面 `indexed('wall', i)` 一致对齐。
   - 用带**内孔 + 不对称多段轮廓**（如带圆角/斜边的多边形外环 + 偏心内孔）的 OCCT 测试验证每个 `index` 解析回正确几何段，且改拉伸长度后 `top`/`cap-top` 等引用稳定、改轮廓段顺序后旧段序号行为符合槽位定义。
   - L0 `profile` 轮廓 fallback 若不能保证同一映射 → 该路径 `indexed` 拉伸角色 `hasRoleSupport` 标 `false` 并输出显式 `noTracking`（在 `corrections.md` 写明）。`pocket` 不套用直拉伸出生角色。
   - `revolve` 按母线第 `i` 段实测映射 `named`/`indexed('rev-face', i)` 面、`rev-rim-start`/`rev-rim-end` 圆边、`rev-corner-start`/`rev-corner-end` 顶点，写死常量映射表与测试后同步支持表。
3. **R3.3 `pattern` 精确实例槽位映射**：在 pattern op 实现内部（`linearPattern`/`circularPattern`/`gridPattern`/`rectangularPattern`/`mirrorJoin` 各自真实几何生成处）按**定义中的 0 基实例槽位 `instIndex`**（含实例 0）逐个用其实例变换构造种子子形状的对应目标，并精确确定该槽位在输出中的各 ordinal（可通过逐实例变换后句柄 `isSame`/内核变换历史确定，禁止中心距最近邻与 label 正则）。角色为 `instanceRole(seedLocalRole, instIndex)`，外层 `origin = opOrigin`（匿名无 `opOrigin` 不赋新生持久角色）。测试：① 含实例 0 的 `index:0` `instance` 节点存在；② 改间距/角度后同一 `instIndex` 仍指同一逻辑实例（几何位置随新参数平移但身份不漂移）；③ 减少实例数使靠后槽位消失时旧引用精确抛 `E_TOPO_NOT_FOUND`（不是 `E_TOPO_AMBIGUOUS`）；④ 多层嵌套 pattern 的 `instance.base` 递归嵌套合法。做不到精确槽位映射的 pattern 变体 `hasRoleSupport=false` + 显式 `noTracking`。
4. **R3.4 布尔 `union`/`subtract`/`intersect`/`cad.boolean`**：
   - `attachBooleanJournal` 直接基于共享解码器从 `*Indexed`（face/edge/vertex 三通道）传播：存活原边/面/点继承原 `(origin, role)`（严格按 `(inputIndex, inOrdinal)` 分桶）；删除项写 `removed`。
   - 新生交线 `xsect`：修 `if (a.origin === b.origin) continue` 为按结构键 `topoKeyIndexKey` 比较两个邻面 `TopoKey`（允许同 origin 不同 role 的两面生成交线）；两邻面须都在结果中有确定角色才构造 `xsectRole(faceKeyA, faceKeyB)`；同一对面组合多条交线归同一 key `split`（单值解析默认 `E_TOPO_AMBIGUOUS`，`expandSplit:true` 才展开）。新生交线外层 origin 取 `opOrigin`（无 `opOrigin` 不赋持久角色）。
   - 新顶点 `incident`：取顶点处非 seam 关联边 `TopoKey`（≥2 条、规范化排序去重）构造 `incidentRole`，同一集合对应多个顶点则不赋单一 role。
   - 多输入 hash 冲突（两输入同位置全等面）按 §4.4 规则 3 记 `split` 不猜归属；测试 `union(a, translate(a))` 同源合并 `split` 且单值解析抛 `E_TOPO_AMBIGUOUS`、两个无关函数局部同名 `b` 在 `union` 合流抛 `E_TOPO_ORIGIN_REBIND`（显式不同 `originKey` 后正常合并）。
   - `unify: true` 若内核算子未提供可靠保序映射则输出显式 `noTracking` journal（`lastOp` 不伪造），不留 `undefined`。
5. **R3.5 `fillet`/`chamfer` 及多步 dressup 链（核心硬仗）**：
   - 在 `brep/occt-history.ts` 封装取 `filletWithHistory`（L1）与 `chamferWithHistory`（occt-only）的 `BrepEvolutionData`，经 R1.2 共享解码器同时解码 **face 与 edge、vertex 的 `*Indexed` 通道**，不再只把 `faceEvolution` 硬编码 `'face'` 传给 `propagateJournal`。
   - 未动且存活原边继承原 `(origin, role)`；被消耗原边写 `removed` 墓碑；`edge/vertex` 传播按 §4.4 规则 3 优先级与 `identityByOrdinal`/hash 兜底规则（`fillet`/`chamfer` 的 `attach` 路径禁止再开 `defaultRoles`）。
   - `fillet-face`：**仅当** R1.1 实证存在精确“结果面 ← 唯一父边”因果映射时才写 `filletFaceRole(parentEdgeTopoKey)`；相切多边合并成一个过渡面不赋单一 role；R1.1 若证实内核无该通道则支持表 `fillet-face` 保持 `false`、运行期不产出（删除 `generatedFilletRoles` 中 `parentEdgeKeys.length === generatedOrdinals.length` 就按下标配对的代码）。
   - `fillet-rim` 严格按定稿规则（corrections §1 评审硬 4 口径，写进 `api-contract`）：`side` 比较两邻面局部 `role` 的 `roleIndexKey`（不含 `origin`/`kind`）字典序，仅当恰好 2 条候选边界棱且 `k0 !== k1` 时小者 `'a'`、大者 `'b'`；`k0 === k1` 或候选棱数 ≠ 2 时 `'rim'`，多条 `'rim'` 边归同一 key 的 `split`。父边本身无 role 时不构造 `fillet-rim`（新棱不赋持久 role）。新生角色外层 `origin = opOrigin`（无 `opOrigin` 不赋新生 role）。
   - 顶点：用 `incident` 引用可区分的新边/保留边 `TopoKey`，无法唯一对应则不赋单一 role。
   - **必过测试**：① `box` → 第 1 次 `fillet` 得 `fillet-rim` key → 第 2 次 `chamfer`/`fillet` 用该 key（嵌套 `parent` 为第 1 步边 `TopoKey` 对象）成功选中边 → **修改第 1 个 `fillet` 的 `radius` 重算后仍选中同一拓扑棱**；② `chamfer` 同构；③ 闭合整圆边可作 dressup 目标不误判 seam；④ seam 边不作默认误配；⑤ 断言 `fillet`/`chamfer` 非 `noTracking` journal 的所有条目**零 `base:'face'|'edge'|'vertex'` 伪角色**，且每个非 `noTracking` 角色满足 `hasRoleSupport(..., 'occt') === true`；⑥ 无 `opOrigin`（匿名内联 box 且无 `originKey`）的 fillet 不伪造新生持久角色。
6. **R3.6 不回归清单 `shell` 与 `fai_drill` 真实化**：
   - `shell`（open/closed/outward 三路径）：统一经 `occt-history.ts` 调 `shellWithHistory` 并用真实 face/edge `*Indexed` 历史走 `propagateJournal`；撤掉“新造面一律按序号赋 `indexed` 面角色”的规则（只对能精确映射的存活/生成面赋角色）；若 OCCT `shell` 某子通道历史缺失导致不可区分，按整次降级契约处理或按实测收窄 `(op, kind, role)` 支持表（若整算子 face 主通道可用但 edge 不可用，遵循已定稿的“传播必需 kind 通道不可用整次降级”规则；如果产品层希望保留 face-only，必须先修改评审粒度并写进 `corrections.md`——**本计划默认严格执行已定稿的整次降级，不擅自两套粒度并存**）。
   - `fai_drill`（simple/tapped 主路径）：接真实历史传播 face/edge/vertex，`holeType:'screw'` 等无历史子路径显式挂 `noTracking` journal。保证 OCCT 上 `shell` 与 `fai_drill` 主路径 face 通道 `hasRoleSupport === true` 且实测通过（原 completion-plan §5 硬必接项）。
7. **R3.7 其余未接算子收口与 `loft`/`sweep` 处置**：
   - 对 `drill`/`pocket`/`punchHole`/`loftAdvanced`/`sweepRaw`/`offset`/`draft`/`splitByPlane`/`split`/`boss`/`heal`/`simplify`/`unifySameDomain`/`sew`/`thicken`/`complexExtrude`/`twistExtrude`/`roof` 等：逐个查 `occt-history.ts` 是否有真实原生历史。有可靠历史且测试通过的按 `(op, kind, role)` 接入并标 `hasRoleSupport=true`；没有的**全部统一挂显式 `noTracking` journal**（`journalOfShape` 不再为 `undefined`），支持表对应项为 `false`。
   - `loft`/`sweep`：只有能给出**非输出数组下标**的精确构造映射（例如由轮廓段定义序确定的截面边/面结构，且经非对称截面与路径扭转测试验证 index 与轮廓段严格对应）才允许以构造期 `indexed` 角色接入；否则保持 R0 后的显式 `noTracking`（默认保守口径：未证明前 `hasRoleSupport=false`）。
   - `splitByPlane`：默认保持 `noTracking`（即使 `const { positive, negative } = cad.splitByPlane(...)` 解构也不发持久 key），写专项测试钉死。
   - 所有仍 `noTracking` 的精确 `(op, kind, role)` 组合连同实测证据（哪个原语为空/集合差/无映射）逐行列进 `corrections.md`（禁止笼统写“约 22 个算子未接”）。
8. **R3 定向验证**：每个小步先跑自己新增/修改的 `test/topology-journal/*.test.ts`（单文件 `--maxWorkers=1`），再跑 `test/topology-journal` 目录、`test/api/{fillet,chamfer,shell,drill,pocket,pattern,loft,sweep,extrude,revolve}` 相关文件、`packages/tests` 中受影响的 `fillet`/`chamfer`/`edge-ref`/`shell`/`topology-naming` 测试文件（显式文件清单，不跑整包全量）；core `tsc --noEmit`；`corrections.md` §4 已接清单与 `docs/api-contract` 算子支持表同 commit 更新。

### 阶段 R4：公开类型与消费方硬切、`cad.evolution` 真快照、离线迁移工具修正（原 P3.2–P3.4 类型部分）

**目标**：运行时只剩 `TopoKey`（`role: Role` 对象）与边界 `ExportedTopoKey`（`role: string`）；`cad.evolution` 真正从 journal 提供数据，为 R5 删 `slot.evolution` 扫清最后障碍；离线迁移工具精确可靠。

1. **R4.1 `types.ts` / `resolver.ts` / `resolve-topo-key.ts` / `ref-params.ts` 收敛**：
   - `packages/core/src/topology/naming/types.ts`：`TopoRef` 改为运行时 `TopoKey` 别名（`import type` 纯类型导入，避免循环依赖，`check-runtime-cycles` 须过）；`FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef` 改为窄化别名 `type FaceTopoRef = TopoKey & { readonly kind: 'face' }` 等（供 TS 迁移点过渡，函数签名与公开文档主推 `TopoKey`/`TopoRef`）；`DerivedFaceTopoRef` **从 `TopoRef` 联合和持久类型定义移除**（需要“两面过渡面”的即时选择改由返回 `Selection` 的即时查询提供，不伪装持久 `TopoKey`）。`TopoErrorCode` 仍在 `naming/types.ts` 单点定义，`TopoRefError.refKind` 收窄为 `'face'|'edge'|'vertex'`。
   - `topology/naming/resolver.ts`：删除 `TopoRefInput` 联合类型导出（外部边界若需接 `ExportedTopoKey`，在各自 op 入口 `importTopoKey` 一次归一，`resolver` 内部只收运行时 `TopoKey`）；`resolveTopoRef` 直接委托 `resolveTopoKey`；`kind` 改穷尽 `switch` + `default` 抛 `E_TOPO_UNKNOWN_KIND`（修未知 kind 落入 derived 的漏洞）；删除 `resolveFaceTopo`/`resolveEdgeTopo`/`resolveVertexTopo` 在持久入口上的旧 `roleTable`/`hint` 分发分支（`resolve-derived` 等仅显式即时 `Selection` 需要的部分保留在 selector 专用模块，与持久路径物理隔离）。持久解析路径 grep 零 `scoreCandidate`/`hint`/`geometric-fallback`。
   - `resolve-topo-key.ts` 复核：字符串 `role` 抛 `E_TOPO_ROLE_INVALID`（提示先用 `importTopoKey`）；`origin` 匹配 `/^s\d+$/` 抛 `E_TOPO_ORIGIN_LEGACY`，其它非法（含 `stmt:`、裸 `'pad'`、`'var:1bad'`）抛 `E_TOPO_ORIGIN_INVALID`；`ctx.journal` 缺失或 `noTracking` 抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`）；`missing`→`E_TOPO_NOT_FOUND`、`deleted`→`E_TOPO_DELETED`、`split` 且未 `expandSplit`→`E_TOPO_AMBIGUOUS`；按 0 基 ordinal 取 `getSubShapes` 句柄查越界与 `isSame` 归属。补 `.test-d.ts` overload 正负向测试。
   - `ref-params.ts`：`isTopoRef` 改为只判运行时 `TopoKey`（`kind` 三选一、`origin` 为合法字符串、`role` 为**非 null 非字符串对象**），返回类型谓词改为 `item is TopoKey`（不再是 `TopoRefInput`）；`originOf`/`resolveTopoArgs` 同步只接受运行时 `TopoKey`，外部 JSON 先 `importTopoKey`。补“字符串 `role` 对象传 `isTopoRef` 返回 false”测试。
2. **R4.2 `PartNaming` 按 §4.7.1 schema 硬切**：
   - `FaceNaming` = `{ readonly topoKey: TopoKey | null; readonly hint: FaceHint }`；`EdgeNaming` = `{ readonly topoKey: TopoKey | null; readonly hint: EdgeHint }`；`VertexNaming` = `{ readonly topoKey: TopoKey | null; readonly hint: VertexHint }`；**删除 `FaceNaming`/`EdgeNaming` 上旧必填 `origin`/`role`/`faces` 字段**。`PartNaming` 的 `vertexNaming: ReadonlyArray<VertexNaming>` 改为**必填**（与 `faceNaming`/`edgeNaming` 同级必有）。修正类型注释为“`ordinal`（0 基）↔ 数组下标”（删掉“序号(1起)”错误表述）。
   - `build-naming.ts`：从当前 shape `topoJournal` 正查每个子形状 0 基 ordinal 对应的唯一 `alive` 非 split `(origin, role)`：找到写 `{ kind, origin, role: entry.role }`，找不到/split/未追踪写 `topoKey: null`（绝不伪造空 origin 或字符串 role）。
   - `capture-topo-ref.ts`：只接受 `FaceNaming | EdgeNaming | VertexNaming` 并直接返回 `row.topoKey`（`null` 抛 `TopoRefError('E_TOPO_NOT_FOUND', ...)`），**删除 `'topoKey' in row` 判断与旧 `faces`/`origin+role+hint` 分支**。
   - 全局 grep `\.faceNaming\[`、`.origin`/`\.faces`（限定消费 `FaceNaming`/`EdgeNaming` 类型的位置）迁移所有读旧行字段的内部代码与测试（含 `runtime.ts`、`assembly`、viewer 交互纯数据消费点——宿主只需要 `topoKey` 或 `hint`）。
   - 扩展 `worker-postmessage.test.ts`：`faceNaming`/`edgeNaming`/`vertexNaming` 三类（含 `topoKey: null` 行与嵌套 `fillet-rim`/`xsect`/`incident` `Role` 树）经真实 Worker `postMessage` + `structuredClone` 往返后字段结构完全一致，断言 `typeof row.topoKey.role === 'object'`。
3. **R4.3 剩余消费方逐项 grep 销号迁移（§4.6.4 表）**：
   - `up-to.ts`/`extrude.ts`（`ExtrudeUpTo`）/`topo-resolve.ts`/`draft.ts`/`fai_drill`：持久面引用入参预检不再要求 `hint`/`faces`/`RoleQualifier` 对，解析统一 `resolveTopoKey`（外部 `ExportedTopoKey` 在入口 `importTopoKey`）；删除 `minimalHint()` 伪造与 `'hint' in ref` 旧旁路（`resolveFaceGeometry` 拆分为“持久 `resolveTopoKey` 解析 + 现场采样”与“即时选择器解析”两个函数，不靠字段形状混判）。跨实体 `upTo` 无 `hint` 时需 `baseFeature` 的既定行为写进 `api-contract` 与测试（沿用 corrections §6 已记录的语义）。
   - `shell.ts` 与 `brep-operations/topologyFns.ts`、`modeling-methods.ts`、`cad-runtime/runtime.ts`：`ShellFaceSelector` 类型与 `@param` JSDoc 删除旧 `FaceTopoRef`/`faces` 示例与“禁止 cad.faceRef”过时话术，改为唯一标准 `TopoKey` / `cad.topo` / `faceRef` / 选择器字符串；`E_NO_FACES` 错误文案只推荐 `cad.topo`/`faceRef`/选择器。
   - `brep/export/step-pmi.ts`/`step-pmi-import.ts`/`api/pmi/types.ts`：`topoRefKey` 改用 `exportTopoKey` 生成稳定字符串键（如 `JSON.stringify` 扁平三字段或专用键拼接函数，内部 Map key 不混旧 `origin + role` 假设），PMI 内持久身份恢复统一 `importTopoKey`；`LabelToTopoRefMap = Map<number, TopoKey>`；PMI 类型不再引用旧 `FaceTopoRef`（用 `TopoKey`/`FaceTopoRef` 窄化别名二选一并统一），同步迁移全部 PMI 测试中的旧引用字面量。
   - `api/assembly/types.ts`/`entities.ts`：`FaceMateFace`/`EdgeMateFace.topoRef` 用 `FaceTopoRef`/`EdgeTopoRef`（窄化 `TopoKey`）或 `TopoKey`；外部持久化装配 JSON 载入边界统一 `importTopoKey` 一次转运行时对象，内部解析只走 `resolveTopoKey`；配合几何轴现场 `captureFaceHint`/`captureEdgeAxis` 计算，不读 `ref.hint`。
4. **R4.4 `cad.evolution` 真值切根 `lastOp`、删 `minimalHint` 与旧快照类型字段（为 R5 删 `slot.evolution` 解锁）**：
   - 扩展 `journal/types.ts` 的 `JournalLastOp` 为 `{ readonly op: string; readonly snapshot: ShapeEvolution }`（或恢复原方案 §4.4 L322 `lastOp?: ShapeEvolution` 设计；本计划统一选 `JournalLastOp { op: string; snapshot: ShapeEvolution }` 保留已定稿类型名，并在 `corrections.md` 记录这一收敛消除评审第 10 条的类型冲突）。
   - 改 `topology/evolution-types.ts` 的 `EvolutionRef`（`ref`/`to`/`unattributed` 元素）为**运行时 `TopoKey`**（`role: Role` 对象，无 `hint`/`faces`）；对单步演化里**没有持久 key**的子形状（如匿名输入或导入 STEP 的子形状），快照记录用独立的 `inputOrdinals`/`ordinals` 0 基纯序号字段与 `hash` 字段表达对应关系，`ref`/`to` 只在存在真实唯一持久 key 时给出（或为空数组），**绝不伪造 `role` 或 `minimalHint()`**。快照若需几何展示信息放独立非身份字段。
   - 快照生成：在 `propagateJournal` / 算子执行处直接利用本步已算出的精确 `(inputIndex, inOrdinal0) → outOrdinal0[]` / `deleted` 映射与新生集合构建 `ShapeEvolution`（`coverage` 按真实来源标 `'exact'`，删除 `'roles'` 靠 `roleTable` 伪造的覆盖类型或保留字面联合但本实现不再产生 `'roles'`），写入**当前根 journal 自有 `lastOp`**。规则：`lastOp` **绝不沿 `parent` 继承**（`propagateJournal`/`createBirthJournal` 只设置本层新 `lastOp`，无映射或 `noTracking` 层不写 `lastOp`），`compactJournal` 只保留根自有 `lastOp`。
   - 重写 `evolutionOf(shape)`（`evolution-query.ts`）：只读 `journalOfShape(shape)`（非 `noTracking`）上的根自有 `journal.lastOp?.snapshot`；`lastOp` 缺失或 journal `noTracking` 一律返回 `emptyEvolution(null)`，**绝不读 `slot.evolution`**。顺带修复 `evolution-query.ts` 内所有 `` `${ref.origin}\u0000${ref.role}` `` 字符串拼接为 `topoKeyIndexKey(ref)`，把 `faces: FaceTopoRef[]` 等旧类型签名同步改成新 `TopoKey` 类型并更新 `cad.history` 别名与 `selectEvolution*` 辅助查询（L420–455 处的 `record.inputOrdinal`/`target.kind` 字段名按新 `ShapeEvolution` 结构对齐）。
   - 测试：更新 `evolution-lastop.test.ts` 并新增防回归：① 先执行写 `lastOp` 的 op，再执行不写 `lastOp`/`noTracking` 的 op，断言 `cad.evolution` 返回 `op: null` 且不返回上一次 op 快照；② 断言 `cad.evolution(shape).records`/`unattributed` 的 `ref.role` 全部是对象（`typeof === 'object'`）且不含 `'hint' in ref`；③ 构造 `slot.evolution` 被篡改或删除的场景证明 `cad.evolution` 完全不受旧 slot 快照影响（验证不依赖 `slot.evolution`）；④ 更新所有 `evolution-query` 相关测试与 `.test-d.ts`。
5. **R4.5 离线迁移工具 `migrate.ts` 精确化与导出收敛**：
   - 严格转换表重写 `legacyRoleToRole`（**改为模块内部函数，不 `export`**，只在 `migrate.ts` 内被 `migrateLegacyRefs` 调用；从 `naming/index.ts` 的 `export *` 中剔除（改为显式命名导出 `migrateLegacyRefs` 及其公开 options/result 类型），`migrateTopoRef`/`migrateRole` 也一并移出公开 barrel 并确认运行期零调用）：
     - 仅放行明确无歧义映射（如 `'top'`→`namedRole('top')`、`'bottom'` 等固定词表，及 `'wall:3'` 满足 `/^wall:(0|[1-9]\d*)$/` 严格非负整数全匹配 → `indexedRole('wall', 3)`）。
     - 其它一律返回 `undefined` → `unmigrated`：实测负例 `'face_3'`、`'gen:0'`、`'hole:1'`、`'edge:bottom~front'`、带 hint 猜测结构必须进 `unmigrated`（修正 L114 JSDoc 与实际返回值一致）。
   - `migrateLegacyRefs` 输入分派修正（修掉 L266 前置 `typeof rec.origin === 'string'` 硬拦截）：
     - 先识别合法旧记录形状：带 `sN` origin 的旧面/边引用，或 `{ kind:'edge', faces:[...] }` 旧边引用，或带 PartName origin（如 `'part0'`）的旧引用。
     - 对 `sN` origin：必须 `sourceAtCapture` 为非空原始源码快照，且 `boundNameAtLine` 用 acorn AST 核验**该物理行恰好包含一条语句**、该语句为**单值左值变量绑定且 RHS 为几何形状 op 调用**（`let/const/var x = <几何op调用>` 或 `x = <几何op调用>`；通过符号表/`defineOp` 元数据或 `isShapeOpCallee` 判 RHS 是几何 op 而非 `cad.topo` 纯数据函数/数值字面量）；`const x = 123`、一行 `const a = box(); const x = 1`、匿名无左值语句一律进 `unmigrated`（原输入下标），绝不生成 `stmt:` 或裸 `sN` origin。无 `sourceAtCapture` 直接全部 `'sN'` 进 `unmigrated`。
     - 对 `{ kind:'edge', faces:[...] }` 或 PartName origin：有显式 `options.partNameToOrigin`（PartName/面来源映射）和 `options.roleMap`（邻面角色映射，或明确确定性组合规则）能构造出确定角色时才迁移，无显式映射时**原样进 `unmigrated`**，绝不纯函数盲猜。
     - 返回值 `migrated: TopoKey[]`（运行时 `role: Role` 对象，`origin` 符合 `isRuntimeOrigin`）、`unmigrated: number[]`（存原输入数组下标，无信息丢失）。
   - 公开离线入口 `migrateLegacyRefs` 补英文 JSDoc（首句明确 `Offline migration utility only; never call in runtime resolution.`）与 L1/L2 覆盖测试（覆盖 `refs` 各输入分支、`sourceAtCapture` undefined/有值、`options.partNameToOrigin`/`options.roleMap` 有/无全分支）。
   - 专项单测（补齐原方案 §4.8 L585–590 与 completion-plan 原 4 条 + 新增误转负例）：① 无源码/插行后源码进 `unmigrated`；② 原始匿名语句、`const x = 123`、一行两语句进 `unmigrated`；③ 真实左值 `'s12'` + 合法 `'wall:3'` 成功转为运行时 `TopoKey`；④ 无法匹配字符串 role 与未给映射的 `{faces}` 进 `unmigrated`；⑤ 给了显式 `partNameToOrigin`/`roleMap` 的 `{faces}` 成功迁移；⑥ `'face_3'`/`'gen:0'`/`'hole:1'` 全部进 `unmigrated`；⑦ grep/静态测试证明 `resolveTopoKey`/`resolver.ts`/`topo-resolve.ts` 不 import `migrate.ts`。
6. **R4.6 存量硬编码 `origin:'sN'` 测试按语义精确迁移**：
   - 不用“约 24 个文件”这种模糊口径：在 `packages/` 下跑精确 Grep `origin:\s*['"]s\d+`（再补查异步插值/模板字符串形态，如 `s${` 或 `origin: \`s`），把命中文件完整清单写入当日执行记录/`corrections.md`。
   - 逐文件人工分类（避免把负例改坏）：
     - **A 类保留不动**：专门断言 `'s12'` 抛 `E_TOPO_ORIGIN_LEGACY` 的负向用例（如 `chamfer-gate`/`fillet` 拒旧引用测试中的 `sN` 断言）、离线迁移工具测试里的合法旧输入样本（`migrate-legacy-refs.test.ts`、`migrate.test.ts` 中测迁移的用例，但其中“无源码误迁成功”之类错误预期需按 R4.5 修正）。
     - **B 类必须迁移**：仍依赖运行期把 `sN` 当合法 `origin` 解析的正向测试（PMI 测试、`topology-naming`、`assembly`、`mesh-primitive`、`smlib-selector-geom-identity`、`journal-core` 等中的正例）→ 纯解析单测改为 `'var:part0'` 或 `'ns:explicit'` origin + 结构化 `Role` 对象；脚本集成测试改为 `cad.topo(kind, shapeVar, roleObj)` 或 `faceRef`/`edgeRef`。
     - 检查 `async-op-interleaving.test.ts` 中 `s2`/`s4` 等模式是否被正则漏掉，一并按语义处理。
   - 每改一批文件立即单步 `vitest run <显式文件清单> --maxWorkers=1` 验证绿且 stderr 零泄漏，再进下一批。
7. **R4 定向验证与生成物**：分批跑 `test/topology-journal`、`test/topology/naming`（已迁移的持久测试）、`test/topology`、`test/api/pmi` 受影响文件、`test/api/assembly` 相关文件、`test/api/{fillet,chamfer,extrude,up-to,drill-up-to,shell-offset-options}` 等受影响文件、`packages/tests` 受影响测试文件；core `tsc --noEmit` + `packages/tests` `tsc`（单包 typecheck）+ `tsconfig.type-tests.json` tsc；跑 `gen-api-dts.ts`、`gen-ops-api-inventory.ts`、`api-surface-snapshot.mjs --write` 后 `--check`；更新 `test-d`（`TopoRef`/`TopoRefInput`/`isTopoRef`/`PartNaming`/`FaceNaming` 类型正负向断言）；`verify-translation-pairing.ts` 同步双语；`corrections.md` 与 `api-contract` 同 commit 更新。所有导出/类型删除在 commit message 写 `BREAKING CHANGE:`。

### 阶段 R5：物理删除旧载体、双写与旧公开导出（Q5=B 硬切终态；原 P4.2 / 原 Wave 3）

> **开工硬门禁（缺一不可，先跑 grep 验证再动手删）**：
> - `evolutionOf` 与 `selectEvolution*` 已 100% 不读 `slot.evolution`（R4.4 完成）；
> - `resolver.ts`/`topo-resolve.ts`/`up-to`/`shell`/`step-pmi`/`assembly`/`ref-params`/`build-naming` 在持久路径已 100% 不读 `roleTable`/`LineageGraph`（R4.1–R4.3 完成）；
> - `propagateJournal` 不依赖 `inputRoleTable`（R1/R3 完成）。

1. **R5.1 全局消费者盘点（先 Grep 留清单，分组销号）**：在 `packages/` 下 grep 并列出所有命中文件：`LineageGraph`、`nodeConsuming`、`outputTables`、`outputTablesByPart`、`tablesByShape`、`LineageValue`、`lineage-resolve`、`roleTable`、`inputRoleTable`、`roleTableCache`、`slot.faceEvolution`、`evolutionSource`、`slot.evolution`、`booleanWithRoleTable`、`shellWithRoleTable`、`filletWithRoleTable`、`chamferWithRoleTable`、`drillBrepWithRoleTable`、`*WithRoleTable`、`recoverEdgeFaceRole`、`findOriginRole`、`migrateTopoRef`、`migrateRole`。
2. **R5.2 删除内核演化双写与 `*WithRoleTable` 链**：
   - `brep/brep-ops.ts` 与 `api/internal/topo-tracking.ts` 中 op 执行后同时写 `roleTable` 和 `topoJournal` 的路径改为**只生成/传播 `topoJournal`**（`propagateJournal` 消费 R1.2 共享解码器的 `(inputIndex, inOrdinal0)` 结果，不再生成字符串拼键 `roleTable`）。
   - 删除 `booleanWithRoleTable`/`shellWithRoleTable`/`filletWithRoleTable`/`chamferWithRoleTable`/`drillBrepWithRoleTable` 及其它 `*WithRoleTable` 函数与内部调用链（若某函数同时是对外几何 op 的唯一包装则内联进纯几何实现并去掉 roleTable 参数与返回字段，调用方全部改签名）。
   - 删除 `ShapeSlot`/`runtime-state.ts` 上 `slot.faceEvolution`/`evolutionSource`/`slot.evolution` 冗余字段及全部写入点、`inputRoleTable`/`roleTableCache`/`buildEvolutionSnapshot` 对 `inputRoleTable` 的依赖分支。
   - 删除 P2.5 开发期临时“旧 `roleTable` 面解析 vs journal `isSame` 影子对拍”辅助代码（若还有残留）。
3. **R5.3 删除 `LineageGraph` 旁路与 `lineage-resolve`**：
   - 删除 `topology/naming/lineage-resolve.ts` 整文件及其专属死测试（若 R0 未删，此处必删，彻底带走 `?? []`/`?? [o]`/1-based 错位三宗罪）。
   - 删除 `topology/naming/lineage.ts` 的 `nodeConsuming` 反查与 `outputTables`/`outputTablesByPart`/`tablesByShape` 旁挂表及 `LineageValue` 混型；若 `lineage.ts` 整文件已无任何内部价值则**整文件删除**（若仅剩个别纯类型被引用，移入纯类型模块并更新引用，不留“只作诊断但还双写”的半吊子文件）。
   - `naming/roles.ts`、`naming/score.ts` 等旧模块：凡只服务旧 `roleTable`/打分回退的整删；`scoreCandidate`/`geometric-fallback` 若确实仍被**显式即时选择器**内部需要，隔离到 selector 专用文件并确认 `resolve-topo-key.ts`/`resolver.ts`/`journal/**` 静态不 import 它们。`attachEvolution`/`runtimeLineage` 等只为旧 `LineageGraph` 服务的钩子同步删除（检查 `define-op.ts` 里 `oslot?.faceEvolution` 传参一并删掉）。
4. **R5.4 公开导出、`exports` 子路径、`test-d` 与静态守卫收口**：
   - 清理 `src/index.ts`/`node.ts`/`browser.ts`/`topology/naming/index.ts` 的公开导出：只保留离线迁移入口 `migrateLegacyRefs`（及纯类型）与合法的新命名类型；不再公开导出 `LineageGraph`/`roleTable` 类型、`migrateTopoRef`/`migrateRole`/`legacyRoleToRole`（R4.5 已收的在此复核零残留）。
   - `packages/core/package.json` 的 `exports`：移除或收敛旧 `./topology/naming/lineage`、`./topology/naming/roles` 等纯旧运行期子路径（注意：改 `exports` **必须先跑** `& $node scripts/gen-type-tests.mjs --write` 生成 `tsconfig.type-tests.json` 并 `--check` 通过）；同步修改 `packages/core/test-d/exports-subpaths.test-d.ts` 删除旧子路径 import 并按需要补 `@ts-expect-error` 负向断言（防止 `tsc` 报未使用 `@ts-expect-error`）；更新 `tsconfig.type-tests.json`。
   - 按 §4.8 L569–575 核对公开子路径 `@faicad/faijs/topology/journal` 导出清单：只导出允许的类型、`topo`/角色构造函数/规范化与树改写纯函数、`hasRoleSupport`、重命名函数与导出/导入边界函数；确认 `lookupJournal`/`findByRole`/`roleIndexKey`/`propagateJournal`/`createBirthJournal`/`rebaseJournalOrigin`/`view-bridge.ts` **未泄露到公开子路径**。
   - 跑 `gen-api-dts.ts`、`gen-ops-api-inventory.ts`（同步 `docs/ops-api-inventory.{md,zh.md,i18n.yaml}`）、`api-surface-snapshot.mjs --write` 后 `--check`；`check-api-test-coverage.ts --package=core` 通过；更新 `docs/api-contract.{md,zh.md,i18n.yaml}` 删除所有 `roleTable` 长期状态/`LineageGraph` 兼容表述。commit message 用英文写全 `BREAKING CHANGE:` 删除清单。
   - 强化 `no-legacy-topology-imports.test.ts`（基于 TS AST import 节点解析或先剥离注释再匹配 import 语句，杜绝注释误报）：
     - `packages/core/src/topology/journal/**` 与 `resolve-topo-key.ts` 禁止 import `lineage`、`lineage-resolve`、`score`、`roles`（旧模块）或 `migrate.ts`；
     - `edge-ref.ts`、`face-ref.ts`、**`resolver.ts`**（补旧守卫漏项）、`topo-resolve.ts` 禁止 import `roleTable` 或 `LineageGraph`；
     - `resolver.ts`、`resolve-topo-key.ts`、`topo-resolve.ts` 禁止 import `migrate.ts`（查模块来源路径，不只做全文字符串匹配函数名）；
     - `topology/journal/index.ts`（公开出口）禁止 re-export `view-bridge`、`overlay-journal` 内部写入函数。
   - 旧测试适配纪律：测已删内部实现细节的死测试随模块删除；测建模语义（fillet 后选面、boolean 后选边、参数扰动稳定性）的测试**改写为 `cad.topo`/`faceRef`/`edgeRef`/`resolveTopoKey` 等价新契约测试**，不丢建模稳定性覆盖，严禁靠新增 `.skip` 蒙混；brepkit 命名用例优先改为断言 `hasRoleSupport=false`/`E_TOPO_NO_ROLE_TABLE`（`brepkit` 本来就不支持新命名），确需保留跳过的严格按 baseline 登记；smlib 只对 `hasRoleSupport=true` 项断言通过、其余断言抛 `E_TOPO_NO_ROLE_TABLE` 或 `E_TOPO_NOT_FOUND`。
5. **R5 定向验证**：core `tsc --noEmit --incremental false`（以及所有 import 了被删导出的包如 `packages/tests`/`mesh`/`viewer` 受影响单包 tsc）、`tsc -p tsconfig.type-tests.json --noEmit`、`packages/core/test-d` 类型测试 job；分批单跑受影响的 `test/topology-journal`、`test/topology`、`test/api`、`test/brep` 相关测试文件（按 R5.1 grep 命中测试文件清单跑，不在本机一次跑全库）与 `packages/tests` 受影响文件；跑 `node scripts/check-ghost-deps.mjs`、分层守卫 `node scripts/check-lib-layering.mjs` 与 `node scripts/check-workspaces-order.mjs`；同 commit 更新 `corrections.md`（旧载体删除完成记录）。

### 阶段 R6：视图拾取桥生产对齐、真实 dressup 基准、常设文档与 CI 终验（原 P4.1/P4.3/P5）

**目标**：视图拾取与显示 mesh 一一对应并接通生产链路；4 条原方案规定验收测试真实落地；基准测真 dressup 链且口径诚实；文档自包含无 `docs/plans/` 引用；GitHub CI 全绿。

1. **R6.1 `view-bridge.ts` 按 §4.7.2 重写内存、键与 LRU**（文件：`packages/core/src/topology/journal/view-bridge.ts`，保持内部模块不进公开子路径）：
   - `BridgeRecord` 存 **`ownerShapeWeakRef: WeakRef<Shape>`**（严禁强引用 Shape）、`snapshotToken`、`kind`、`ordinal0`、`key`（运行时 `TopoKey`，含不可变 `role` 对象，不存 `BrepHandle`）、`occurrenceId`（不得再 `void` 丢弃）、`refId`。
   - **记录索引键隔离快照与 occurrence**：改为二级结构（如 `Map<occurrenceId, Map<snapshotToken, Map<refId, BridgeRecord>>>` 或复合字符串键含 occurrenceId 与 snapshotToken）；反向解析 `referenceIdToTopoKey(shape, refId)` 时遍历匹配 `refId` 的记录并严格校验 `ownerShapeWeakRef.deref() === shape` 且 `snapshotToken` 等于当前 shape 的 token：若唯一匹配则继续反向唯一性检查，若匹配到多条（同 shape 多 occurrence 共用字符串 refId）则按 occurrence 上下文区分，无法安全区分时返回 `undefined`，**绝不跨快照覆盖或串号**。
   - **真 LRU**：维护有界容量常量（保持 4096 或调成 10,000 均可——写明“原方案只要求有界上限防泄漏，10,000 是示例非硬指标”，默认保持 4096 避免无谓 churn）；每次 `referenceIdToTopoKey`/`topoKeyToReferenceId` 命中已有记录和写入记录时执行 `map.delete(k); map.set(k, rec)` 把该项移到 Map 末尾；超容量时删除 `map.keys().next().value`（最久未使用项）。清理 `WeakRef` 已失效（`deref() === undefined`）的死记录。测试用例显式验证“读取刷新 LRU 顺序”（老 key 被读一次后，超容量时先被淘汰的是没读过的次老 key，而非 FIFO）。
   - 反向解析只接受能唯一对应单个 `alive` 非 `split` key 的 ordinal；`noTracking`/缺失/越界/`split` 返回 `undefined`。正向 `topoKeyToReferenceId` 只在 journal 查得唯一 `alive` 单 ordinal 且已绑定当前显示行时返回真实 `Reference.id`。
2. **R6.2 接 `DisplayCrosswalk` + `SelectorRuntime` 并打通生产拾取与 worker RPC**：
   - 明确显示数据源分工（写进代码注释与 `api-contract`）：
     - **面拾取命中 → BREP 面序号**：复用 `packages/core/src/topology/display-crosswalk.ts` 的 `DisplayCrosswalk`/`resolveDisplayFaceHit`（校验 mesh `(id, generation)`）得到当前 BREP 快照 `faceIndex1`（1 基面序号）。
     - **BREP 面/边/顶点 ↔ `ReferenceId`**：由 `SelectorRuntime` 的 `faceReferenceByRowIndex`/`edgeReferenceByRowIndex`/`vertexReferenceByRowIndex` 提供真实 `Reference.id`（`DisplayCrosswalk` 只覆盖 face，边/顶点拾取必须走 `SelectorRuntime` 对应行表，不自造边显示 ID）。桥同时登记 `topology: handle` 对应的边/点 ordinal 映射（若宿主拾取返回 edge `ReferenceId`，直接用 `SelectorRuntime` 行表反查 `rowIndex = ordinal0`）。
     - 用 OCCT 多几何体（`box`、`fillet`、`shell`、`union`、带 seam 的圆柱/球）逐面/逐边测试 `DisplayCrosswalk.faceIndex1 - 1` 与 `SelectorRuntime` `rowIndex` 及 journal `ordinals[0]` 指向同一个 `isSame` 句柄（枚举序一致性是硬前提；若发现 mesh 三角形分组序与 `getSubShapes` 不同源，桥一律走 `SelectorRuntime` rowIndex 映射，绝不猜固定偏移）。
   - **接入生产拾取落点（不允许再写“检查是否需接入”）**：在 `packages/core/src` 与 `packages/viewer/src` grep `resolveDisplayFaceHit`、`ReferenceId`、`referenceIdToTopoKey`、`topoKeyToReferenceId` 找真实拾取入口（如 core `topology/` 或 `api/` 现有拾取辅助函数/selector 入口），把“视图拾取 `refId` → 运行时 `TopoKey`（worker 侧经桥解析）”接入该内部调用链，或在 core 提供明确的内部拾取桥接函数并由真实宿主路径调用（用测试证明走的是生产入口而非测试专用旁路）。遵守 `AGENTS.md`：不自造 `ReferenceId` 格式、拓扑来自 faijs、与显示 mesh 一一对应。
   - **跨 worker 纯数据 RPC**：桥与 `resolveTopoKey` 在持有 Shape 的 worker 侧执行；主线程只通过 RPC 传纯数据 `{ partKey, refId, occurrenceId }` 或运行时 `TopoKey` 纯对象（若宿主 RPC 强制 JSON 文本，仅在 RPC 适配层用 `exportTopoKey`/`importTopoKey`），绝不跨线程传 `Shape`/`BrepHandle`/`TopoJournal`。
3. **R6.3 实现原方案 P4.1 规定的 4 条端到端验收测试（替换旧交接文档错误的测试清单）**：
   在 `packages/core/test/topology-journal/topo-bridge-and-dressup.test.ts`（或新增 `view-bridge-e2e.test.ts`）**使用真实 OCCT Shape、真实 `buildSelectorRuntimeMaps`/`SelectorRuntime` 的 `Reference` 行表与真实 `DisplayCrosswalk`**（禁止再手工伪造 `{}` shape 和假 `faceReferenceByRowIndex` Map），实现并跑绿以下 4 条：
   - ① **视图拾边 → `TopoKey` → `fillet` 选同一条边**：构造 `box` 或带特征 Shape，模拟视图拾取某条边得到真实显示行 `refId`，经桥得运行时 `TopoKey`（`role` 为 `Role` 对象），传给 `cad.fillet(shape, { edges: [pickedKey], radius: ... })`，用几何核验（解析倒角面/棱归属 `isSame` 或体积与预期位置对比）证明倒的就是视图点中的那一条边，且不是邻近其它边。
   - ② **shape 重算后旧 `refId` 必失效**：`shape1` 登记并拾取得 `refId`；用不同参数重算生成新 Shape 对象 `shape2`（边数充足、ordinal 范围覆盖旧序号），调 `referenceIdToTopoKey(shape2, refId)` **必须返回 `undefined`**；同时补“两个不同 shape 恰好有相同 `ReferenceId` 字符串”测试证明复合键隔离不互相覆盖、也不把 `shape1` 的 `refId` 错配到 `shape2` 同序号边上。
   - ③ **`split` 边与未追踪元素双向 `undefined`（反向必须真实登记过记录）**：用真实 op（如 `union(a, translate(a))` 同源合并产生 `split` 边，或多次分割算子）构造 `state === 'split'` 的 key；正向 `topoKeyToReferenceId` 返回 `undefined`。**反向测试必须先把一条当前 live 边正常经桥登记进 `records`（断言正向拿到了非空 `refId` 且 `records` 里确有此记录）**，再通过同一登记快照下使该 ordinal 对应多个/split key 或移除其活 key 的场景调用 `referenceIdToTopoKey`，断言因反向唯一性/存活校验失败而返回 `undefined`（而不是因为 `records` 里根本没这条 key）；未追踪（`noTracking`）Shape 的正向与反向均返回 `undefined`。
   - ④ **worker 侧桥 + 主线程纯数据 RPC 往返**：用 `node:worker_threads` 建真实 Worker，worker 内持有 Shape + journal + `SelectorRuntime` 并执行桥函数；主线程只发/收纯 JSON 可克隆数据（`{ refId }` / 运行时 `TopoKey` 对象或 `ExportedTopoKey`），完成 `topoKeyToReferenceId` 与 `referenceIdToTopoKey` 往返，断言主线程从未接触 `Shape`/`BrepHandle`，返回的 `key.role` 为结构化对象。
   另保留/更新容量 LRU、WeakRef 失效清理、untracked 返回 `undefined` 测试；确认 `view-bridge` 未从 `./topology/journal` 公开导出（纳入 R5 静态守卫）。
4. **R6.4 真实性能基准与句柄滞留验证（重写 `packages/core/bench/topology-journal.bench.ts`）**：
   - **先修跑法与引擎注册**：当前 `topology-journal.bench.ts` 用 `import { bench, describe } from 'vitest'`，而 core `npm run bench` 跑的是 `vitest run --config vitest.perf.config.ts`（且该配置 `bench/setup-perf.ts` **只注册 brepkit**）。处理方案：为拓扑基准建立专用 `vitest.topology-bench.config.ts`（或调整 bench 脚本参数显式指定配置文件与 `setupFiles` 为 OCCT 装配，同时确认 `vitest bench` 命令模式下 `bench()` 真正被执行），保证 dressup 基准跑在 **OCCT 引擎**上（`setup` 注册 OCCT 并设为默认 BREP 引擎，在 bench 首行断言当前默认引擎为 `occt`，防重蹈 `setup-perf.ts` 注释里“探针静默跑错引擎数据作废”的覆辙）；把准确可跑的 bench 命令写进 `AGENTS.md` 允许的位置或 `corrections.md`（不修改只读原方案）。
   - **基准内容**：
     - **真实 dressup 链**：在 OCCT 上用真实几何算子（`box` → 连续 `fillet`/`chamfer` 交替或连续对前一步新生棱做 dressup）构造 1、5、10、20 级链；同时测 journal 更新耗时与 `cad.topo`/`lookupJournal`/`resolveTopoKey` 查询耗时。鉴于 `chainDepth > 16` 会自动 compact：分别报告**阈值内未压缩链（1、4、8、16 层，并断言实际 `chainDepth(journal)` 等于标称层数）**和**跨 compact 阈值的稳态链（20 层，注明会发生自动 compact，断言压平后层深）**两组数据，杜绝再把压扁到约 5 层的链标称“20 层未压缩链”。若未压缩阈值内曲线明显超线性，定位 `normalizeRole`/`roleIndexKey` 重复序列化开销并加缓存优化（Map 桶键本身已是规范化 `roleIndexKey`，热路径禁止每次重算整棵 `Role` 树 JSON）。
     - **纯 `Role` 树编码线性度**：20 层嵌套 `fillet-rim` 树断言 `encodeRole(role).length` 随链深 O(d) 线性增长（在数百至一千字符量级、不含 `%25` 多层转义），`decodeRole(encodeRole(r))` 与 `r` 深度结构相等。
     - **compact 一致性全量校验**：`compactJournal` 前后对**所有活 key** `lookupJournal` 结果一致、对**所有 `removed` 墓碑 key** 均返回 `'deleted'`（防墓碑丢失导致旧引用复活）、根自有 `lastOp` 一致且无祖先旧 `lastOp` 混入。
     - **句柄滞留检查**：用 `handle-liveness.test.ts` 现有的 `getNativeLifetime`/句柄作用域计数器接口（先读该测试文件复用其方法）写断言：旧 Shape 释放引用并触发 GC/作用域结束后，旧 BREP 句柄不滞留（journal 只存 `Role` 与 0 基 ordinal，不持 `BrepHandle`）。
   - 本机单步执行（`--maxWorkers=1`，node `--max-old-space-size=2048`），控制迭代次数防内存换页；真实数据写进 `corrections.md`，并明确注明旧的“20 层比 1 层快”数据已作废原因。
5. **R6.5 常设文档总核对（P4.3，所有改动随最后功能/清理代码 commit 同提交，不单独 commit）**：
   - 核对 `docs/api-contract.md`、`docs/api-contract.zh.md`、`docs/api-contract.i18n.yaml` 完整覆盖且与代码一致：
     - 运行时 `TopoKey`/`TopoRef`（`role: Role` 对象）与外部 `ExportedTopoKey`（`role: string`）严格分离及 4 个边界函数；`Role` 8 变体与 8×3 矩阵、基数约束、无外层 `kind` 重复字段/前缀/几何数值；跨 worker `structuredClone` 直传 `Role` 对象树；`PartNaming` 新 schema（含必填 `vertexNaming` 与 `topoKey: TopoKey | null`）；`cad.evolution`/`history`（`history` 非 JSDoc 别名）只读根 `lastOp` 快照语义及无 `lastOp` 返回 `op:null`。
     - origin 两来源、`originKey` 强制冒号与前缀黑名单、放置位置（params 字段 vs 尾部 options）与 `arg-spec`、显式 `originKey` rebase 撞 key 合并 `split`、继承保源 origin、匿名 `noTracking`、同一 AST 绑定点重复执行第 2 份起 `noTracking` 与函数体内左值优先级、`E_ORIGIN_MULTI_BIND`/`E_ORIGIN_STATIC_REBIND` 精确规则及不抢占 `E_CONTROL_FLOW`/`E_STATEMENT`/`E_VAR_REDECLARED`、`E_TOPO_ORIGIN_REBIND` 合流/重绑场景。
     - 变量重命名四函数（`renameOriginInSource`/`renameOriginInRefs`/`renameOriginInExportedRefs`）职责与边界。
     - `cad.topo` 唯一标准签名与 `@example`、Shape 变量第二参 vs 字符串 `originKey`（`'pad'`、`'var:pad'` 报 `E_TOPO_ORIGIN_INVALID` 并提示去引号）、`findByRole` 0/1/多 origin 匹配行为、`role` 8 变体 L1/L2 参数覆盖齐全。
     - 解析错误码全集（`E_TOPO_NO_ROLE_TABLE` message 含 `no-tracking`、`E_TOPO_NOT_FOUND`、`E_TOPO_DELETED`、`E_TOPO_AMBIGUOUS`、`E_TOPO_UNKNOWN_KIND`、`E_TOPO_ORIGIN_LEGACY`、`E_TOPO_ORIGIN_INVALID`、`E_TOPO_ORIGIN_REBIND`、`E_TOPO_ROLE_INVALID`、`E_TOPO_MESH_UNSUPPORTED`），参数错误码（`E_FILLET_BAD_EDGE_REF`/`E_CHAMFER_BAD_EDGE_REF`）与拓扑码分界；`fillet`/`chamfer` 拒 `{faces}`、`allowOrdinals` 默认关、`split`/`expandSplit` 语义与“一个 key 多个 ordinal”准确表述（评审第 11 条）。
     - `hasRoleSupport` 真实算子支持矩阵、OCCT 优先/`brepkit` 不支持/`smlib` 有限支持口径、多输入同源 `split` 与异源 `E_TOPO_ORIGIN_REBIND`、解码失败整次 `noTracking`、视图桥快照 token 防错配与 `DisplayCrosswalk`/`SelectorRuntime` 分工、离线迁移工具 `migrateLegacyRefs` 契约。
   - **删除常设文档里所有 `docs/plans/` 路径引用**（含 `api-contract` CAM 段的 `docs/plans/2026-11-02-cam-web-port-design.md`）：用 Grep 搜 `docs/plans/` 对 `docs/api-contract.*` 与 `docs/ops-api-inventory.*` 必须 0 命中（正文自包含陈述规则，确需引用其它设计背景时改写为常设文档路径或删除链接）。
   - `corrections.md` 终态清理：已修复的偏差条目更新为最终落地口径，未解决项清零；若确有 `occt-wasm` 上游原语阻塞导致某些 `(op, kind, role)` 仍 `noTracking` 的项，**如实列为外部依赖阻塞并附实测证据**，绝不写“已落地”。
   - 单步跑 `npm run doc-sync`（先设 `$env:PATH` 保证 npm 内部 `npx tsx` 用全局 node；若内存吃紧可按 `package.json` 里 `doc-sync` 的 10 个子命令用 `& $node node_modules\tsx\dist\cli.mjs <script>` 逐条单步跑，效果等价且更省内存）。
6. **R6.6 P5.1 本机定向验证、版本与 P5.3 双推 + GitHub CI**：
   - **本机验证范围（严格按 §0.4 用户原话，只跑改动影响到的测试，禁 CI profile、禁全量回归）**：
     - lint/分层/依赖：单步跑 `check-lib-layering.mjs`、`check-ghost-deps.mjs`、`check-workspaces-order.mjs`，对改动源码文件分批跑 eslint（`--max-old-space-size=2048`），不整条跑合并 CI 脚本。
     - typecheck：单步跑 core `tsc --noEmit --incremental false`、`tsc -p tsconfig.type-tests.json --noEmit` 及其它受影响单包 tsc；`gen-type-tests.mjs --check`。push 时 lefthook `pre-push` 会自然跑 `typecheck-all.mjs`，让它跑完，不 `--no-verify`。
     - 测试：按本阶段实际改动的源码文件反查对应测试文件，显式列出测试文件路径用 `vitest run <文件清单> --maxWorkers=1` 跑绿；不同模块分小批跑，禁止在本机跑不带文件筛选的全量测试。全量回归交给 GitHub CI。
     - 守卫单步各跑：`check-api-test-coverage.ts --package=core`、`api-surface-snapshot.mjs --check`、`check-lockstep.mjs`、文档双语配对 `verify-translation-pairing.ts --check`（及上述 10 个 doc-sync 子项）、以及 `scripts/` 下改动相关的静态守卫（逐个 node 脚本单跑，看 `scripts/quality-manifest.mjs` 的 `STATIC_GUARDS` 清单按本次改动挑相关的跑，避免一次性并发拉满内存）。
     - 构建与打包结构：单步串行构建受影响包（如 `& $npm run build -w @faicad/faijs`），再单步跑 `node scripts/pack-smoke.mjs --structure-only`（重内存完整隔离安装冒烟放 GitHub CI 跑并在汇报中说明）。
   - **版本号（默认不改）**：默认不改版本、不发 npm。若用户中途要求发版供 `faijs-freecad` 联调：严格运行 `& $npm run set-version -- <MAJOR.MINOR.PATCH>` 再 `& $node scripts/check-lockstep.mjs`（禁止手改任何 `package.json` `version` 或 `@faicad/*` range）；发布前完整阅读 `.agents/skills/faijs-npm-publish/SKILL.md`（npm 只发布 `@faicad/faijs` 与 `@faicad/faijs-all` 两个包，其余 publish-frozen 不动），release/PR 说明列出所有 `BREAKING CHANGE`。
   - **每次 commit 后双推与 CI 核验**：
     1. `& $git -C C:\my\faijs pull --rebase gitcode main`（若有 rebase 冲突，手工逐文件合并保留双方改动，**严禁 checkout/reset/restore**；rebase 后重跑受影响定向测试）。
     2. 立即 `& $git -C C:\my\faijs push gitcode main` 和 `& $git -C C:\my\faijs push https://github.com/Faicad/faijs.git HEAD:main`。
     3. `& $git -C C:\my\faijs ls-remote` 核对本地 HEAD、`gitcode` main、GitHub main 三端 40 位 commit 哈希一致（绝不留 commit 在本地过夜）。
     4. 用 `Invoke-RestMethod` 查 `https://api.github.com/repos/Faicad/faijs/actions/runs?head_sha=<40位完整SHA>`（带 `-Headers @{ 'User-Agent'='faijs-ci-check' }`）及 `/actions/runs/<run-id>/jobs`，确认 `CI` 与 `OSV Scan` 均为 `completed` / `success`。
     5. CI 若失败：看失败 job/step 与 annotations，**在本机用对应单个测试文件或单步守卫复现并修绿**（不靠反复重跑 CI 猜 bug、不标 skip），修复 commit 同样带对应测试/文档同 commit 双推，直至最新 `main` 的 GitHub CI 全绿。全部满足后才在**最后一个代码/清理 commit** 中把本文 §1.1 状态改为「已落地」并勾完 §5 全部验收项（随该代码 commit 同提交，不单独文档 commit）。

---

## 5. 最终验收总清单（替代 completion-plan §5）

> 只有下列全部满足才算拓扑重构完成。除已在本次只读审查中实测为真的客观基线条目外，一律保持 `[ ]`；完成时必须附对应 commit SHA 或测试文件依据，不得凭感觉勾选。

- [x] `docs/plans/2026-12-26-topology-system-refactor-plan.md` 保持 680 行原版未改（实测 `git hash-object` = `324b2224d7a9e49d8276a001b6b8cbb31323e2e7`；接手后每次 push 前仍需复核）。
- [x] `edgeRef`/`faceRef` 无 `legacyEdgeRef`/`legacyFaceRef` 旧 `roleTable`/`hint` 回退，只返回运行时 `TopoKey` 或精确错误码（已实测核对）。
- [x] `fillet`/`chamfer` 前置门禁与 `resolveEdgeInputsToHandles` 拒绝旧 `{faces}`（抛 `E_FILLET_BAD_EDGE_REF`/`E_CHAMFER_BAD_EDGE_REF`），裸数字仅显式 `allowOrdinals` 按 1 基接受；`lineage` 不在 `cad` 命名空间与符号表（已实测核对）。
- [x] R0 止损完成：`defaultRoles` 参数与序号兜底分支已从代码删除；`loft`/`sweep`/`pattern`/`fillet` 等不再产出数组下标伪角色；本文与 `corrections.md`/`completion-plan` 修正已随 R0 代码同 commit 入库（零纯文档 commit）。
- [x] `hasRoleSupport` 规则无矛盾（cone/cylinder 词表分离、`base` 白名单、真实 op 键名含 `boolean` 与各 pattern 实名、非等比 `scale` 与非权威 `smlib` 通道为 false、`brepkit` 恒 false），已接入 birth/propagation 门禁，且有“运行期产出角色 ⊆ 支持表”与反向实测一致性测试。（R2.1：`test/topology-journal/r2-support-gate.test.ts` 7 tests）
- [ ] OCCT `*Indexed` 解码走共享纯解码器（按 `(inputIndex, targetKind, inOrdinal0)` 分桶、严格 kind 4/6/7 过滤）；解码失败与历史通道不可用整次退化为显式 `noTracking`，`face-evolution.ts` 静默 `catch` 吞边错误已删除；全仓 Shape 输出无 `journalOfShape === undefined`（导入、匿名、不支持算子均显式 `noTracking:true` 空 journal 且无 `lastOp`）。
- [ ] 硬必接项 `shell`（open/closed/outward）与 `fai_drill` 主路径在 OCCT 上经真实历史接通 journal 且 face 通道 `hasRoleSupport=true`；所有仍 `noTracking` 的精确 `(op, kind, role)` 组合均在 `corrections.md` 逐行列出实测证据；`splitByPlane` 未进支持表前即使解构也 `noTracking`。
- [ ] `extrude`/`pad` 的 `wall`/`prof-*`/`side-edge`/`corner-*` `index` 为 0 基草图轮廓段序号（外环在前、内环按序在后、环内 wire 序），带内孔与非对称轮廓测试证明对齐；无输出数组下标伪角色。
- [ ] `pattern` 使用 `instanceRole(seedRole, instIndex)`（`instIndex` 为 0 基定义槽位、含实例 0 `index:0`），零 label 正则、零几何最近邻；改间距/角度不漂移、减实例旧引用精确报 `E_TOPO_NOT_FOUND`。
- [ ] 布尔 `xsect`/`incident` 按结构键与 `(inputIndex, ordinal)` 精确生成，同 origin 不同 role 邻面不误跳、去重不用引用 `===`；`union(a, translate(a))` 同源 `split` 单值解析报 `E_TOPO_AMBIGUOUS`；`propagateJournal` 历史查找无 O(N²) `.find`。
- [ ] `fillet`/`chamfer` 未动原边继承、被耗边写 `removed` 墓碑，edge/vertex 走 `*Indexed` 原生边历史；`fillet-face` 仅在内核因果通道支持时生成（无 `length` 相等配对），`fillet-rim` 按定稿 `side` 规则且父边无 role 不构造；第 2 个 dressup 引用第 1 个新生棱后改第 1 个半径仍选中同一拓扑边；非 `noTracking` journal 零 `base:'face'|'edge'|'vertex'` 伪角色。
- [ ] `originKey` 在所有相关 op 的 schema/`arg-spec`/`argKeys`/TS Options 类型完整落地；继承型 op 传显式 `originKey` 实测经 `rebaseJournalOrigin`+`mapRoleOrigin` 全树重定位（含嵌套 `TopoKey.origin` 与撞 key `split` 合并），不传则继承源 origin；无关占用抛 `E_TOPO_ORIGIN_REBIND`。
- [x] `origin-guard.ts` 存在；`claimVariableBindingOrigin` 判重键为 `(scriptSourceId, AST绑定点ID, origin)` 且失败 `noTracking` 不占名额；函数体内 `const b = cad.box(...)` 第 1 次 `var:b`、第 2 次 `noTracking`、不同显式 `originKey` 正常发放、不同函数同名局部 `b` 不互抢；多输出 `bindings` 按输出 ordinal 取对应名；root origin 栈帧按引用弹栈且参数内层 op 不抢外层 origin。（R2.2/R2.3 实测通过）
- [x] `E_ORIGIN_MULTI_BIND`（S2）与 `E_ORIGIN_STATIC_REBIND`（S3）在 `lang/origin-rules.ts`（零 `topology` import）实现并接入 `check()`，全词法分支测试通过；`E_CONTROL_FLOW`/`E_STATEMENT`/`E_REFERENCE`/`E_VAR_REDECLARED` 优先级不被抢占；跨函数局部同名静态不误杀；重命名四函数遮蔽/嵌套 origin 端到端测试通过。（R2.5；S2 在现有语法下于解析期重复声明/S3 之后运行，故同块重复声明保持 `E_VAR_REDECLARED` 优先码）
- [ ] `naming/types.ts` 的 `TopoRef = TopoKey`（`role: Role`），`FaceTopoRef` 等为窄化别名，`DerivedFaceTopoRef` 移出持久类型；`TopoRefInput` 删除；`resolver.ts` 委托 `resolveTopoKey` 且 `kind` 穷尽 `switch` 抛 `E_TOPO_UNKNOWN_KIND`；`isTopoRef` 只认运行时 `TopoKey`（字符串 role 返回 false）；持久路径零 `minimalHint`/`hint` 打分/`geometric-fallback`。
- [ ] `PartNaming` 按 §4.7.1 落地（`FaceNaming`/`EdgeNaming`/`VertexNaming` 仅 `{ topoKey: TopoKey | null, hint }`，`vertexNaming` 必填，注释写 0 基 ordinal ↔ 数组下标），`captureTopoRef` 只取 `row.topoKey`；`step-pmi`/`assembly`/`up-to`/`draft`/`shell`/`fai_drill`/`topo-resolve` 消费方直连 `resolveTopoKey`/`importTopoKey`，`test-d` 正负向与 L1/L2 通过。
- [ ] `cad.evolution` 返回的 records/`to`/`unattributed` 真值全部来自根自有 `journal.lastOp` 快照（非 `slot.evolution` 门禁转发），`EvolutionRef` 为 `TopoKey` 且无 `minimalHint`，无持久 key 的子形状用独立序号字段表达；空根 `lastOp`/`noTracking` 返回 `op:null` 不回退旧快照；Map 去重键无 `` `${ref.role}` `` 模板拼接。
- [ ] `LineageGraph` 反查与 `outputTables`/`outputTablesByPart`/`tablesByShape` 旁挂表、`lineage.ts`/`lineage-resolve.ts` 死路径、`slot.faceEvolution`/`evolutionSource`/`slot.evolution` 冗余写入、`inputRoleTable`/`roleTableCache`、`*WithRoleTable` 调用链、运行期 `migrateTopoRef`/`migrateRole` 全部删除；强化后的 `no-legacy-topology-imports.test.ts`（剥注释、含 `resolver.ts` 禁 `roleTable`）通过；旧 `lineage`/`roles` 子路径与 `test-d/exports-subpaths.test-d.ts` 旧导入清理，`gen-type-tests --check` 通过。
- [ ] 离线迁移工具：`migrateLegacyRefs` 为唯一公开离线入口（`legacyRoleToRole`/`migrateTopoRef`/`migrateRole` 不公开导出且运行期零调用）；`legacyRoleToRole` 只转严格白名单（`'face_3'`/`'gen:0'`/`'hole:1'` 进 `unmigrated`）；`{faces}` 有显式映射可转、无映射进 `unmigrated`；`boundNameAtLine` 经 AST 严格校验单行单句形状左值（`const x = 123`、一行两语句进 `unmigrated`）；无原始源码快照一律进 `unmigrated`。
- [ ] 仓内除专门负向断言（`E_TOPO_ORIGIN_LEGACY`）与离线迁移测试样本外的所有硬编码 `origin:'sN'` 测试已按精确清单逐个迁移为 `'var:'`/`originKey` + 结构化 `Role` 或 `cad.topo`，分批定向测试全绿、stderr 零泄漏。
- [ ] 视图拾取桥：`ownerShapeWeakRef` 为 `WeakRef`、真 LRU（读写均刷新顺序）容量有界、记录键含 `occurrenceId` 与 `snapshotToken` 不跨快照互覆、`ReferenceId` 格式未改、接 `DisplayCrosswalk` 与 `SelectorRuntime` 三张行表且枚举序一致性经 `isSame` 实测、已接入真实生产拾取入口、未泄露进 `./topology/journal` 公开导出。
- [ ] 视图桥 4 条规定验收测试全部用真实 OCCT Shape + 真实 `SelectorRuntime`/`DisplayCrosswalk` 通过：① 视图拾边→`TopoKey`→`fillet` 选同一条边；② 新 Shape 用旧 `refId` 返回 `undefined`（含跨快照同 refId 串不互覆）；③ `split`/未追踪双向 `undefined`（反向基于已真实登记入表的 `refId` 测试）；④ worker 侧桥 + 主线程纯数据 RPC 往返通过。
- [ ] 真实跨 worker `postMessage` 测试覆盖 `PartNaming` 新 schema 的面/边/顶点 `topoKey`（含嵌套 `Role` 树与 `null`）且 `role` 保持对象；`originKey`/`topo` 等所有公开导出与参数通过 `check-api-test-coverage.ts --package=core` L1/L2。
- [ ] 性能基准在明确 OCCT 引擎的 bench 配置下跑真实 dressup 链与未压缩/跨 compact 两组曲线（标称层深 == 实际 `chainDepth`）、`cad.topo`/`resolveTopoKey` 查询、compact 前后全量 key+墓碑一致、20 层 `encodeRole` 长度 O(d) 线性、旧 Shape 句柄无滞留；真实数据记入 `corrections.md`（旧压扁 5 层伪“20 层”数据已声明作废）。
- [ ] 常设文档（`docs/api-contract.{md,zh.md,i18n.yaml}`、重新生成的 `ops-api-inventory`）与 `corrections.md` 均随对应代码同 commit 入库（全程零独立文档 commit）；`doc-sync` 10 项单步通过；常设文档 Grep `docs/plans/` 为 0；`corrections.md` 未解决项清零（或如实列上游阻塞与实测证据，无谎报）。
- [ ] 本机全程未跑任何 CI profile、未跑全量回归（只单步跑 lint/tsc/定向测试文件/静态守卫/L1/L2/`check-lockstep`/`pack-smoke --structure-only`）；需要版本变更时严格走 `set-version` + `check-lockstep` 且未手改版本。
- [ ] 所有代码与文档 commit 均先 `git pull --rebase gitcode main` 后推送 `gitcode` 与 GitHub 完整 URL，经 `ls-remote` 确认三端 commit 哈希一致；最新 `main`（40 位完整 SHA 查询）的 GitHub CI（`CI` 与 `OSV Scan`）均为 `completed / success`。

---

## 6. 接手后可直接复制的单步命令（全部全局绝对路径，PowerShell 7）

> 使用 `C:\Program Files\PowerShell\7\pwsh.exe` 执行（不要用 Windows PowerShell 5.1，不要用 Bash 工具）。每个命令块第一行先设 `$env:PATH`，防止 `npm` 脚本内部 `npx`/`node` 命中 `.workbuddy\binaries` 沙箱版本。

### 6.1 会话初始化与 Git 同步检查

```powershell
$env:PATH = "C:\Program Files\nodejs;C:\Users\zhang\Tools\Git\cmd;" + $env:PATH
$node = "C:\Program Files\nodejs\node.exe"
$npm  = "C:\Program Files\nodejs\npm.cmd"
$git  = "C:\Users\zhang\Tools\Git\cmd\git.exe"
$tsx  = "C:\my\faijs\node_modules\tsx\dist\cli.mjs"
$vitest = "C:\my\faijs\node_modules\vitest\vitest.mjs"
$tsc  = "C:\my\faijs\node_modules\typescript\bin\tsc"

Set-Location C:\my\faijs
& $git -C C:\my\faijs remote -v
& $git -C C:\my\faijs status --short
# 动代码前同步（禁止 reset/revert/checkout/restore）
& $git -C C:\my\faijs pull --rebase gitcode main
# 原方案 blob 哈希核对（必须输出 324b2224d7a9e49d8276a001b6b8cbb31323e2e7）
& $git -C C:\my\faijs hash-object docs/plans/2026-12-26-topology-system-refactor-plan.md
# 常量核对（若脚本改的是 tsc 参数，确认 tsc 路径）
Test-Path $node, $npm, $git, $tsx, $vitest, $tsc
```

### 6.2 core 类型检查与定向单测

```powershell
# 以下工作目录假设在 C:\my\faijs\packages\core（在 C:\my\faijs 下用 Push-Location 切换）
Push-Location C:\my\faijs\packages\core
# core src + test tsc
& $node $tsc --noEmit --incremental false
# 定向测试（示例：按本轮改动挑选显式文件或最小目录，--maxWorkers=1）
& $node $vitest run test/topology-journal --maxWorkers=1
& $node $vitest run test/topology-journal/origin-repeat-binding.test.ts test/topology-journal/support-table.test.ts --maxWorkers=1
& $node $vitest run test/api/modeling-methods.test.ts test/cad-runtime/direct-executor.test.ts test/cad-runtime/exec-backend-diff.test.ts --maxWorkers=1
# 类型测试 tsc（根目录 tsconfig）
Push-Location C:\my\faijs
& $node $tsc -p tsconfig.type-tests.json --noEmit
Pop-Location
# 集成测试单跑受影响文件（cwd 切到 packages/tests）
Push-Location C:\my\faijs\packages\tests
& $node $vitest run faijs/topology-naming/g3-replay-chains.test.ts --maxWorkers=1
Pop-Location
Pop-Location
```

### 6.3 生成器与 API / 文档守卫（按改动类型挑选单步执行）

```powershell
# 在 C:\my\faijs 下执行（tsx 直接指向 cli.mjs，不用裸 npx）
Push-Location C:\my\faijs
# api.d.ts 生成器在 packages/core/scripts/ 下（输出路径按 __dirname 解析，cwd 在根目录也可）
& $node $tsx packages/core/scripts/gen-api-dts.ts
& $node $tsx scripts/gen-ops-api-inventory.ts
& $node scripts/gen-type-tests.mjs --write
& $node scripts/gen-type-tests.mjs --check
# 导出快照：先核对 diff 确认是预期 breaking change 再 --write，然后 --check
& $node scripts/api-surface-snapshot.mjs --check
# 需要更新快照时：& $node scripts/api-surface-snapshot.mjs --write  然后再次 --check

# L1/L2 API 参数覆盖
& $node $tsx scripts/check-api-test-coverage.ts --package=core

# api-contract 双语配对（改完 docs/api-contract.md 后先 --write 同步 .i18n.yaml 再 --check）
& $node $tsx scripts/verify-translation-pairing.ts --write docs/api-contract.md
& $node $tsx scripts/verify-translation-pairing.ts --check docs/api-contract.md

# doc-sync：先设了全局 PATH 可跑整条 npm script（内部 npx tsx 会命中全局 node）；内存紧则逐个跑：
# check-ops-api-inventory / verify-script-face-jsdoc / verify-md-links / verify-md-wrap /
# verify-translation-pairing / verify-type-equiv / verify-mermaid / verify-export-jsdoc /
# doc-typecheck / verify-doc-refs（tsx 脚本前加 & $node $tsx，纯 mjs 直接用 & $node）
& $npm run doc-sync

# 静态与打包结构守卫（各自单步跑，不连成 CI 链）
& $node scripts/check-lib-layering.mjs
& $node scripts/check-ghost-deps.mjs
& $node scripts/check-workspaces-order.mjs
& $node scripts/check-lockstep.mjs
Pop-Location
```

### 6.4 真实 dressup 基准（R6.4 建好专用 OCCT bench 配置后使用）

```powershell
# 注意：不要用旧交接文档的 `vitest bench bench/...`（那会吃默认 test-setup），
# 也不要直接用只注册 brepkit 的 vitest.perf.config.ts。
# R6.4 落地 vitest.topology-bench.config.ts 后按以下单步方式跑（cwd = packages/core）：
Push-Location C:\my\faijs\packages\core
& $node --max-old-space-size=2048 $vitest bench --config vitest.topology-bench.config.ts bench/topology-journal.bench.ts --maxWorkers=1
Pop-Location
```

### 6.5 推送、三端一致性与 GitHub CI 查询（40 位完整 SHA）

```powershell
# 每次 commit 后执行（commit message 英文 conventional commits，文档已同 commit）
Push-Location C:\my\faijs
& $git -C C:\my\faijs pull --rebase gitcode main
# rebase 若带来新代码，重跑受影响的定向测试（见 6.2）后再推；禁止 --no-verify
& $git -C C:\my\faijs push gitcode main
& $git -C C:\my\faijs push https://github.com/Faicad/faijs.git HEAD:main
& $git -C C:\my\faijs ls-remote gitcode main
& $git -C C:\my\faijs ls-remote https://github.com/Faicad/faijs.git main
& $git -C C:\my\faijs rev-parse HEAD

# 查 GitHub CI（head_sha 必须填上面 rev-parse 得到的完整 40 位 SHA，短 SHA 会返回空）
$sha = (& $git -C C:\my\faijs rev-parse HEAD).Trim()
$runs = Invoke-RestMethod "https://api.github.com/repos/Faicad/faijs/actions/runs?head_sha=$sha" -Headers @{ 'User-Agent'='faijs-ci-check' }
$runs.workflow_runs | Select-Object id, name, status, conclusion, head_sha
# 查某个 run 的 jobs 详情：
# Invoke-RestMethod "https://api.github.com/repos/Faicad/faijs/actions/runs/<id>/jobs" -Headers @{ 'User-Agent'='faijs-ci-check' } | Select-Object -ExpandProperty jobs | Select-Object name, status, conclusion
Pop-Location
```

---

## 7. 风险与应对（只列真实高风险项）

| 风险 | 具体后果 | 应对（必须执行，不许绕过） |
|---|---|---|
| 关 `defaultRoles` / 撤伪角色后大量旧测试变红 | 旧测试其实一直在消费伪序号角色 | 这正是 R0 的目的：把测试分为“测真实持久身份”与“只需要当前快照选边/选面”两类；后者改用显式选择器字符串/`Selection`/`allowOrdinals` 1 基序号或 `getSubShapes` 地址层句柄，**严禁把伪角色加回来让测试绿，也严禁批量加 `.skip`**。 |
| OCCT 原生 `fillet`/`chamfer` 历史缺 `fillet-face` 生成面→父边因果通道或边 `*Indexed` 不全 | 按原方案严格做会拿不到 `fillet-face` 或部分边继承 | 走 R1.1 go/no-go 如实标 `hasRoleSupport=false` + 显式 `noTracking`，并把需要 `occt-wasm` 上游补的原语写成独立小 PR 需求记入 `corrections.md`；`shell`/`fai_drill` 硬必接 face 通道优先保通。绝不拿数量配对或几何距离补洞。 |
| 函数体 origin 栈帧改动影响 `8ec72edf` 已修好的链式调用 | `modeling-methods` / `direct-executor` / `exec-backend-diff` 回归 | 每次改 root binding 栈必跑这 3 个测试文件（`--maxWorkers=1`）；内层语句帧与外层 caller 帧严格按引用 `finally` 移除，内层参数 CallExpression 不入栈。 |
| R4/R5 类型硬切与删 `roleTable` 波及几十个测试与下游包编译 | 单波 `tsc` 报错多、易误删别人新加的 XCAF/display 代码 | 严格遵守“先消费方迁移完再删载体”的 R4→R5 顺序；R5 内部再按 `resolver`→`assembly`/PMI→内核双写→`lineage` 文件分小步改，每小步保持 core `tsc` 可编译；每步开工前 `pull --rebase gitcode main` 并重读别人刚改过的文件再 Edit，冲突手工合并绝不 checkout。 |
| `ViewCrosswalk`/`faceIndex1` 与 journal `ordinal0` 枚举序不一致 | 视图点 A 面、fillet 倒了 B 面（严重几何事故） | 用 box/fillet/shell/union/带 seam 圆柱球逐面做 `isSame` 比对；发现不同源时桥只认 `SelectorRuntime` `rowIndex` 映射，绝不用 `faceIndex1 - 1` 硬减或猜偏移。 |
| 他人持续向 gitcode 推送新版本/功能提交 | rebase 冲突或把 commit 留本地；`origin` 指向 gitcode 导致推错远端 | 推 GitHub 固定写完整 URL `https://github.com/Faicad/faijs.git`；每次 commit 后立即 rebase+双推并用 `ls-remote` 核对三端一致；本机禁跑整条 CI，远端 CI 失败只在本机用单文件定向复现修复。 |
