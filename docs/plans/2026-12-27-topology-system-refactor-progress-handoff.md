# faijs 拓扑系统重构 — 进度与交接文档（交接给后续开发者）

> 状态：进行中（未完成）。最后更新：2026-12-27。
> 目标总方案：`docs/plans/2026-12-27-topology-system-refactor-completion-plan.md`（6 个 wave 的 checklist）。
> 偏差与落地记录：`docs/plans/2026-12-26-topology-system-refactor-corrections.md`（每轮实测结论、未解决项都记在这里，接手前先读这两份）。
> 只读约束：原始方案 `docs/plans/2026-12-26-topology-system-refactor-plan.md` 不得修改（`git hash-object` 必须保持 `324b2224d7a9e49d8276a001b6b8cbb31323e2e7`）。

## 1. 当前仓库与分支状态

- 仓库：`C:\my\faijs`，分支 `main`。
- 远端：`gitcode`（也是 `origin`，https://gitcode.com/Faicad/faijs.git）与 `https://github.com/Faicad/faijs.git`（**没有**名为 `github` 的 remote，推送必须写完整 URL）。
- 每次提交后立即双推：`git pull --rebase gitcode main` → `git push gitcode main` → `git push https://github.com/Faicad/faijs.git main`。
- 注意 gitcode 上可能有其他机器推送的提交（如 0.54.6 发布准备、XCAF/DXF 新功能）；动代码前先 `git pull --rebase gitcode main`，推送前再 pull 一次。
- 本机是 8G 内存 / 2 核弱机：**禁止整条跑 `scripts/ci.mjs` / `ci.ps1` / `ci.sh` 的任何 profile**（包括 `pr-fast`、`static`）；只允许单步验证（lint / typecheck / 单测 / 守卫各算一步，哪步错只重跑那步）。pre-push hook 会自动跑完整 `scripts/typecheck-all.mjs`（约 3.5–5 分钟），push 建议放后台避免工具超时。
- GitHub CI 状态查询（无需 token）：
  `Invoke-RestMethod "https://api.github.com/repos/Faicad/faijs/actions/runs?head_sha=<full sha>" -Headers @{ 'User-Agent'='faijs-ci-check' }`
  失败时可用 `.../check-runs/<job id>/annotations` 看断言摘要（拿不到完整日志）。

## 2. 已完成的提交（按时间倒序，含同线其他人的提交需注意区分）

拓扑重构相关（本轮系列）：

- `97274df1` `refactor(topology): drop identity fallback in legacy lineage resolve` —— `lineage-resolve.ts` 去掉 `node.evolution.get(o) ?? [o]` 兜底，改 `?? []`。
- `c4ee6b04` `test(topology): cover origin rename helpers end to end` —— `renameOriginInRefs` / `renameOriginInExportedRefs` / `renameOriginInSource` 端到端测试。
- `1d1b94b6` `test(topology): cover origin claim and rebind guards` —— `E_TOPO_ORIGIN_REBIND` 及 `claimVariableBindingOrigin` 测试。
- `8ec72edf` `fix(cad-runtime): bind root origin on chained method calls` —— **重要修复**：`direct-executor.ts` 非裸名 receiver 链式调用（`cad.box(...).shell(...)`）用 `__rootCall` 绑定 root origin（async 箭头内只求值一次 receiver，args 在绑定生效前求值）。修掉了 `modeling-methods.test.ts` shell 链式/嵌套同构红灯。
- `11f77c95` `fix(test): rely on multi-ordinal birth entries for split state` —— 桥测试 split 用例改用 `ordinals:[0,1]` 自动派生 `split`。
- `9bfb8370` `test(topology): cover view bridge split entries and capacity eviction` —— 视图桥 split 双向 `undefined` + 超 4096 条淘汰最早记录。
- 之前已推送的（`25971206`、`160faced`、`5ca081ce` 等）：
  - Wave 1 部分：primitives `box/cylinder/cone/sphere/wedge/torus/ellipsoid` birth journal；`shell` 三路径；`fai_drill`；support-table RULES。
  - Wave 2 部分：`cad.evolution` 只投影根 `journal.lastOp`；`boolean` 挂 journal；`extrude/loft/sweep` originKey 及序号出生 journal；`ExtrudeOptions/LoftOptions/SweepOptions` 增加 `originKey?: string`；worker `postMessage` 往返测试；删除 `legacyFaceRef`/`legacyEdgeRef`（无 journal / `noTracking` 一律 `E_TOPO_NO_ROLE_TABLE`，message 含 `no-tracking`）；`fillet`/`chamfer` 与 `resolveEdgeInputsToHandles` 拒绝旧 `{ kind:'edge', faces:[...] }`（`E_FILLET_BAD_EDGE_REF` / `E_CHAMFER_BAD_EDGE_REF`）；相关测试迁移到运行时/导出 TopoKey 与选择器入口；`api-contract.{md,zh.md,i18n.yaml}`、`ops-api-inventory`、`api.d.ts` 已更新。
  - 离线迁移工具 `migrateLegacyRefs` / `legacyRoleToRole`（`topology/naming/migrate.ts`，经 `./topology/naming` 导出，`api-surface-snapshot.json` 已更新）；`ref-params.ts` 的 `isTopoRef`/`originOf` 只认持久拓扑键；`E_NO_FACES` 文案更新；`no-legacy-topology-imports.test.ts` 静态守卫。
  - `bench/topology-journal.bench.ts` 已刷新并单步跑过并记录数据（见 corrections.md）。

同线上别人的提交（不是拓扑重构，拉代码时不要误改）：`a2df1ba9` 0.54.6 发布准备、`db0ebfc7` XCAF 装配 STEP 导出、`a89164a7` DXF 图层/ELLIPSE/SPLINE、`82ceac23` `cad.load` STEP 走 XCAF 装配路径、`5845258d`/`7587d858` XCAF 守卫修复等。

## 3. 已验证结论 / 已知坑

- **链式调用 root origin**：`let result = cad.box(...).shell(...)` 之前丢失 root binding 导致 shell 结果 `noTracking`；现已由 `8ec72edf` 修复。新增链式语义改动后务必跑 `packages/core/test/api/modeling-methods.test.ts`（26 tests）和 `test/cad-runtime/direct-executor.test.ts` + `exec-backend-diff.test.ts`（108 tests）。
- **函数体内 `var:` 绑定点（未解决偏差）**：`.faijs` 函数体内 `const b = cad.box(...)` 两次调用当前均为匿名 `noTracking`（不是计划写的「第 1 次 `var:b`、第 2 次 noTracking」）。已在 `origin-repeat-binding.test.ts` 钉死现状（`createBirthJournal` 同 `var:` 首次追踪、二次 noTracking；显式不同 `originKey` 两次都发放）。若要让函数体内绑定被追踪，需要 VM/direct-executor 把 root binding 传入函数体 op 调用，属未完成功能。
- `claimOriginKey` 对显式 originKey 重复声明（无关谱系）会抛 `E_TOPO_ORIGIN_REBIND`；`createBirthJournal` 内部也会调用它。测试构造两条同 origin 无关谱系需在两次 birth 之间 `clearOriginClaims()`。
- `cad.edgeRef` 对导入 STEP（`cad.load`）无 journal 会抛 `no topology journal (no-tracking)`；这些用例用选择器（`>Z` 等）或 `cad.topo(...)`。cadquery 选择器不支持 `"all"`。
- `cad.topo('edge', shape, { type:'adjacent', faces:[...] })` 可用；`cad.edgeRef(part, ordinal)`、`cad.faceRef` 脚本面可用。
- `symbol-table.generated.ts` 里有 `history` 与 `evolution`，**没有** `lineage`。
- 测试卫生：新增 `.skip` 会踩 `scripts/skipped-tests-baseline.json`；公开 TS 签名改动要同步 `packages/core/test-d/*.test-d.ts`；改 `package.json` exports 要跑 `gen-type-tests.mjs --write`；改 API JSDoc/schema 要重跑：
  - `npx tsx packages/core/scripts/gen-api-dts.ts`
  - `npx tsx scripts/gen-ops-api-inventory.ts`（并更新 `docs/ops-api-inventory.{md,zh.md,i18n.yaml}`）
  - `node scripts/api-surface-snapshot.mjs --check`（若导出变化则 `--write` 并一起提交）
  - `npx tsx scripts/check-api-test-coverage.ts --package=core`（L1/L2 覆盖门禁，参数没被测试覆盖会红）
- 文档改动：`docs/api-contract.md` / `.zh.md` 改后跑 `npx tsx scripts/verify-translation-pairing.ts --write docs/api-contract.md` 再 `--check`；`docs/plans/` 不要求双语配对。文档不要单独提交（本交接文档是用户明确要求的独立交付，单独提交）。
- 提交信息用英文 conventional commits；代码注释用英文；`docs/plans/` 下例外。
- 严禁 `git revert/reset/checkout/restore` 等丢改动命令（用户硬性要求），需要回退手改单个文件。
- 不要修改/引用已归档 plans 目录；不要改 `2026-12-26-topology-system-refactor-plan.md`。

## 4. 接下来要做的任务（按 wave，接手后按顺序推进，每步验证后提交并双推）

先读 `docs/plans/2026-12-27-topology-system-refactor-completion-plan.md` 里未勾选的 checklist 与 `corrections.md` 的未解决项，以它们为准。概要：

### Wave 2（进行中）：公开类型切单一 TopoKey + 消费方迁移
- `packages/core/src/topology/naming/types.ts`：`TopoRef` 统一为 `TopoKey` 别名（注意 import type 循环）；`FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef` 窄化为 `{ kind:'face' } & TopoKey` 等；`DerivedFaceTopoRef` 移出联合。
- `packages/core/src/topology/naming/resolver.ts`：移除 `TopoRefInput` 旧联合、`resolveTopoRef` 委托 `resolveTopoKey`；旧 `resolveFaceTopo`/`resolveEdgeTopo` 的 legacy 分支与测试（`test/topology/naming/resolve.test.ts` 等）同步迁移。
- 消费方删旧 FaceTopoRef 兼容分支与 `minimalHint` 伪造：`up-to.ts`、`extrude.ts`、`draft.ts`、`shell.ts`（`ShellFaceSelector` 含 `FaceTopoRef`+JSDoc）、`fai_drill`、`topo-resolve.ts`（`resolveFaceGeometry` 去 `'hint' in ref` 旁路）；`assembly/types.ts` + `entities.ts` 外部 JSON 边界统一 `importTopoKey`。
- `step-pmi.ts`：`topoRefKey` 改 `exportTopoKey` 稳定导出串，恢复走 `importTopoKey`；`step-pmi-import.ts` 的 `LabelToTopoRefMap = Map<number, TopoRef>` 同步；PMI 类型（`api/pmi/types.ts` 目前用旧 `TopoRef`/`FaceTopoRef`）与大量 PMI 测试要一起迁移。
- `naming/ref-params.ts`：已完成只认持久 TopoKey；剩余消费方测试里的旧 `{ faces }`/`{ between }` 形态清理。
- `cad.history` 别名确认完成，`lineage` 不在符号表——可补一条断言测试固定。

### Wave 3（部分完成）：删除 LineageGraph/roleTable 旁路
- 已完成：`migrateLegacyRefs`/`legacyRoleToRole` 离线工具 + `no-legacy-topology-imports` 守卫；`lineage-resolve.ts` 去 `?? [o]` 兜底。
- 未完成：删除 `LineageGraph`/`roleTable` 双写与 `*WithRoleTable` 链；删除 `topology/naming/lineage.ts`、`roles.ts`、`score.ts` 等旧运行期旁路（对应测试迁移），保留 `build-naming` 对 journal 的读取；清理 `migrate.ts` 里旧的 `migrateTopoRef`/`migrateRole`（如果计划要求删）。

### Wave 4（部分完成）：origin 约束收尾 + 存量 sN 测试迁移
- 已完成：`origin-claims.test.ts`、`rename-origin.test.ts`、`origin-repeat-binding.test.ts`（含已知偏差记录）、`migrate-legacy-refs` 行号校验测试。
- 未完成：函数体内 `var:` 绑定点追踪（需 VM/direct-executor 传 root binding 进函数体，或按计划确认口径）；批量迁移仍硬编码 `origin: 'sN'` 的测试（Grep 命中约 24 个文件，集中在 PMI 测试、`topology-naming`、`assembly`、`mesh-primitive`、`smlib-selector-geom-identity`、`journal-core` 等，其中 PMI 依赖 Wave 2 类型迁移）。

### Wave 5（部分完成）：视图拾取桥对齐 DisplayCrosswalk + 端到端拾取
- 已完成：`view-bridge.ts` 已有 snapshot token 守卫、4096 条容量淘汰、`registerSelectorRuntimeDisplayRows` 接 SelectorRuntime 的 face/edge/vertex 行号表；`topo-bridge-and-dressup.test.ts` 已有 live/stale、split、容量、untracked、fillet-rim 测试。
- 未完成（按计划 checklist 核对）：与真实 `DisplayCrosswalk`/`SelectorRuntime` 生产路径的端到端拾取测试（4 条专项：box → faceRef → 显示 refId 往返；切除后旧 refId 失效；translate 后新快照新 refId；draft/sweep 的 role 家族）；LRU 上限计划指标约 10,000（现为 4096，需确认是否按计划调整并更新测试）；`view-bridge` 仍为 internal，检查是否需接入生产拾取调用点。

### Wave 6（部分完成）：基准 + 单步验证 + 文档核对 + CI 全绿
- 已完成：`bench/topology-journal.bench.ts` 刷新并单步跑出数据（1/5/10/20 层链、compact 一致）；`api-contract` §21、`ops-api-inventory`、`api-surface-snapshot` 已同步。
- 未完成：全部波次完成后把 `2026-12-27-topology-system-refactor-completion-plan.md` 状态改为「已落地」并勾完 §5 验收清单；`corrections.md` 未解决项清零（或如实列阻塞）；最终 GitHub CI 全绿确认（注意最近一次已知 CI 失败是 shell 链式同构，已由 `8ec72edf` 修复并本地验证，但尚未等到新提交的 GitHub CI 结果）。

## 5. 接手后可直接复制的单步验证命令

（Node 绝对路径 `C:\Program Files\nodejs\node.exe`，不要裸写命令名。）

```powershell
# core 类型检查
cd C:\my\faijs\packages\core
& "C:\Program Files\nodejs\node.exe" ..\..\node_modules\typescript\bin\tsc --noEmit

# core 单测（示例）
& "C:\Program Files\nodejs\node.exe" ..\..\node_modules\vitest\vitest.mjs run test/topology-journal --maxWorkers=1
& "C:\Program Files\nodejs\node.exe" ..\..\node_modules\vitest\vitest.mjs run test/api/modeling-methods.test.ts --maxWorkers=1

# 集成测试（packages/tests）
cd C:\my\faijs\packages\tests
& "C:\Program Files\nodejs\node.exe" ..\..\node_modules\vitest\vitest.mjs run faijs/topology-naming --maxWorkers=1

# 文档/API 守卫
cd C:\my\faijs
& "C:\Program Files\nodejs\node.exe" node_modules\tsx\dist\cli.mjs scripts/verify-translation-pairing.ts
& "C:\Program Files\nodejs\node.exe" node_modules\tsx\dist\cli.mjs scripts/check-api-test-coverage.ts --package=core
& "C:\Program Files\nodejs\node.exe" scripts/api-surface-snapshot.mjs --check

# 基准（放最后，耗内存）
cd C:\my\faijs\packages\core
& "C:\Program Files\nodejs\node.exe" --max-old-space-size=2048 ..\..\node_modules\vitest\vitest.mjs bench bench/topology-journal.bench.ts --maxWorkers=1
```

## 6. 交接检查清单

- [ ] 读完 `completion-plan.md`（未勾选项）+ `corrections.md` 全文。
- [ ] `git pull --rebase gitcode main` 同步别人的提交，确认原 680 行方案 hash 未变。
- [ ] 从 Wave 2 剩余项开始，每次只改一个模块，先跑对应单测 + core `tsc`，再提交并双推。
- [ ] 涉及公开导出变化时，同步 `api.d.ts` / `ops-api-inventory` / `api-surface-snapshot.json` / `test-d` 并跑 API 覆盖门禁。
- [ ] 最后勾完 completion-plan 验收清单、把状态改为「已落地」，确认 GitHub CI 全绿。