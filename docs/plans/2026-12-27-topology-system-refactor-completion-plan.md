# faijs 拓扑体系重构剩余项今日开发计划（2026-12-27）

> **已被取代（历史存档，不再作为执行依据）**：本计划已由 `docs/plans/2026-12-27-topology-system-refactor-progress-handoff.md`（全面重写版，R0→R6）取代。文中进度勾选与算子清单仅反映当时的阶段性认知，失实条目已在 `docs/plans/2026-12-26-topology-system-refactor-corrections.md` 逐条更正；后续一律以重写版计划为准。

- **状态**：历史存档（已被上述全面重写版计划取代）
- **日期**：2026-12-27（UTC+8）
- **代码基线**：`186ec921`（`chore(release): v0.54.5`，已从 `gitcode main` 拉取同步，GitHub CI 当前为 `success`）
- **上游原方案**：`docs/plans/2026-12-26-topology-system-refactor-plan.md`（按用户拍板保持 680 行原版不动，本计划不修改该文件；文件 `git hash-object` = `324b2224d7a9e49d8276a001b6b8cbb31323e2e7`，早期记录的 `28d3f799` 是初始提交号而非文件哈希）
- **随行更正文档**：`docs/plans/2026-12-26-topology-system-refactor-corrections.md`（今天任何与原方案字面不一致的实现口径更新都写在这里，且必须与对应代码放在同一 commit，禁止文档单独提交）

---

## 0. 用户原始要求（原话）

### 0.1 本次会话直接相关原话

> 「680行版本必须恢复啊。然后继续把后续的部分开发完成」

> 「你去检查目前的完成情况。以及之前别人的意见，以及是否有一份更正文档，是否合理:」

> 「那么这次拓扑重构还有哪些地方没有完成？」

> 「写一份今天的开发计划文档，要把这些内容全部完成。」

「这些内容」指上一轮核查汇报中列出的 6 块拓扑重构未完成项：① 约 22 个算子未接 `TopoJournal`；② `cad.evolution` 未切换到根 `lastOp` 快照；③ P3.4 旧载体与新旧双轨（`roleTable`/`lineage` 旁路、旧 `TopoRef`/`{faces}` 兼容、`TopoRefInput` 联合过渡）未清理；④ origin 多绑定静态检测尾巴与同一绑定点多次执行（函数重复调用）时的 origin 行为；⑤ 存量 `origin:'sN'` 测试清理、真实跨 worker `postMessage` 测试与性能基准未做；⑥ 视图拾取桥（P4）只完成内部桥层、未接入宿主显示/拾取链路验证。结合原方案 §5–§7 的完整验收判据，今天要把上述剩余部分**全部做完并合入双远端至 CI 全绿**。

### 0.2 用户此前给出的 12 条评审意见（原文保留）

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

---

## 1. 今日目标、完成判据与硬约束

### 1.1 今日总目标

在当前最新基线 `186ec921`（v0.54.5）上，把原方案 P2/P3/P4 尚未落地的剩余项**一次性全部做完**：核心算子 journal 覆盖补齐、公开类型与所有内部消费者切到唯一 `TopoJournal`/`resolveTopoKey` 路径、彻底删除旧 `roleTable`/`LineageGraph` 解析反查与兼容壳（含他人为临时过测试加回的回退）、`cad.evolution` 切根 `lastOp` 快照、视图拾取桥与显示数据链路对齐并跑通端到端拾取、存量旧测试迁移、跨 worker 与性能验收完成，常设文档随对应代码同提交，推送到 gitcode 与 GitHub 且 GitHub CI 全绿。

### 1.2 硬约束（全程有效）

1. **680 行原方案不改**：`2026-12-26-topology-system-refactor-plan.md` 字节哈希保持 `324b2224d7a9e49d8276a001b6b8cbb31323e2e7` 不变（`28d3f799` 是初始提交号，不是文件哈希）；所有口径修正写 `corrections.md`（随代码同 commit）。计划实施前若发现更正文档旧描述过时，同步修订更正文档，不回改原方案。
2. **严禁文档单独提交**：每一个 commit 内，代码改动与对应 `docs/api-contract.{md,zh,i18n.yaml}`、生成清单、`corrections.md` 更新放在一起。**本计划文档自身（当前为未跟踪新文件）随 Wave 1 首个代码 commit 首次入库**，不在今天单独创建纯文档 commit。
3. **Git 安全与同步**：禁止任何 `git revert`/`git reset`/`git checkout --`/`git restore` 等丢修改命令；工作区只能逐个文件编辑。远端目前有他人活跃提交（`Ylt` 在推进 kernel-handle display mode、origin 校验和版本升级），动工前、每波次 commit 前、每次 push 前必须执行 `git pull --rebase gitcode main`；遇到别人刚改过的文件（如 `edge-ref.ts`、`origin-validation.ts`、`runtime.ts`）先重新 Read 最新内容再 Edit，绝不整文件覆盖他人修改。rebase 后重跑受影响的单步测试，提交后立刻推送 `gitcode` 和 GitHub，确认两端 commit 哈希一致。
4. **本机弱机红线（8G/2 核）**：禁止整条执行 `scripts/ci.mjs` / `ci.ps1` / `ci.sh` 的任何 profile。只做单步验证（lint 分组、单 tsc job 或 `--concurrency=1`、单包构建、vitest `--maxWorkers=1` 按目录/文件跑、各静态守卫单独跑、`npm run doc-sync` 单跑）。完整 `static`/`merge-queue` profile 交由 GitHub CI 验证。命令行工具用全局绝对路径：node `C:\Program Files\nodejs\node.exe`、npm `C:\Program Files\nodejs\npm.cmd`，禁用沙箱 `.workbuddy\binaries` / sandbox_runtime 工具链。
5. **测试卫生与 API 纪律**：先写/改自己的测试并跑绿，再单步跑可能受影响的测试，**严禁靠跑 CI 找 bug**；测试 stderr 零容忍（故意报错须测试内 spy `console.warn`/`console.error` 并断言）；禁 `.only`、禁新增未登记 `.skip`（brepkit 清理严格按 `scripts/skipped-tests-baseline.json` 台账只减不增）；公开 TS 签名变化同步写 `.test-d.ts`（`expectTypeOf` + `@ts-expect-error`）；公开 API/参数变化必须通过 L1/L2 API 覆盖守卫，跑生成器更新 `api.d.ts`、`api/generated`、符号表、`ops-api-inventory`，并更新 `scripts/api-surface-snapshot.json`（在 commit message 中写英文 `BREAKING CHANGE` 说明）；JSDoc 只写唯一标准英文写法，代码注释与 commit message 用英文；角度一律弧度，角度示例用 `DEGREE(x)`。
6. **版本与发布范围**：今天**默认不改版本号**（远端已是 v0.54.5，禁止手改任何 `package.json` 版本号），也不主动发布 npm；若用户中途要求发版供下游联调，严格走 `npm run set-version` 与 `check-lockstep.mjs`，并先完整阅读 `.agents/skills/faijs-npm-publish/SKILL.md`。`BREAKING CHANGE` 在各 commit 与最终汇总说明中写清楚。

---

## 2. 当前基线（`186ec921`）核查结论

### 2.1 已完成、今天不重做的部分

- 680 行原方案已恢复并合入主干；`Role` 8 变体、8×3 `ROLE_KIND_MATRIX`（含 edge `adjacent` 恰 2 面、vertex `adjacent` ≥3 面、`incident` ≥2 边等基数约束）、`encodeRole` 纯 JSON、墓碑键含 `kind`、`origin-validation.ts` 独立校验模块（`assertValidOriginKey` / `isRuntimeOrigin`）与无环依赖、`rebaseJournalOrigin` 撞键合并、`JournalLastOp` 类型收敛均已落地并有测试。
- `cad.topo`、`resolveTopoKey`（支持 `expandSplit` 重载、拒绝字符串 `role`）、`cad.lineage` 移除均已存在。
- `PartNaming.faceNaming`/`edgeNaming` 带 `topoKey`、`PartNaming.vertexNaming` 已写入并由 `buildNamingInput` 传入 journal；本地 `structuredClone` 测试已过。
- `view-bridge.ts` 已实现快照 token、`registerShapeDisplayRows`、`registerSelectorRuntimeDisplayRows`（从 `SelectorRuntime` 三张行表绑定真实 `Reference.id`），未绑定返回 `undefined` 不自造字符串。
- 静态门禁基线已在 v0.54.4/v0.54.5 远端被他人修复并保持 GitHub CI 全绿（JSDoc、inventory、runtime 循环、质量预算等当前在主干为通过状态）。

### 2.2 最新代码里新发现的偏差与冲突（今天必须一并纠正）

1. **`edgeRef` 与 `faceRef` 均被人加回了隐式旧 `roleTable` 回退（违反 P3.2/P4 拍板）**：最新 `packages/core/src/api/edge-ref.ts:48-49` 在 `journal === undefined` 时调用 `legacyEdgeRef` 返回 `{ kind:'edge', faces:[...], hint }`，并用 `as unknown as TopoKey` 强转成 `TopoKey` 返回；**`packages/core/src/api/face-ref.ts:46-47` 更严重**——在 `journal === undefined || journal.noTracking === true` 两种情况下都调 `legacyFaceRef`（返回带 `hint` 的 `FaceTopoRef`）并 `as unknown as TopoKey` 强转，导致显式 `noTracking` 的 Shape 连本应抛出的 `E_TOPO_NO_ROLE_TABLE` 都不抛。两者均违反原方案 §7 拍板 7（「选 B，不考虑兼容性，不留长期投影或薄运行时兼容壳」）与 §6（「持久解析零几何打分、零 hint fallback，返回 `role` 为 `Role` 对象的 `TopoKey`」）。
2. **新增 `DisplayCrosswalk` 显示链路（他人提交 `dd04e8e3`）**：`packages/core/src/topology/display-crosswalk.ts` 提供 `DisplayCrosswalk` 与 `resolveDisplayFaceHit(shape, hit)`（按 mesh `(id, generation)` 校验，把显示三角形/面组命中解析为 `faceIndex1` 1 基面序号 + `brepHandle`），同时 `runtime.ts` 加了 kernel-handle display mode（约 700 行）。它**只覆盖 face（三角形/面组）**，不含边/顶点拾取行映射。今天视图拾取桥必须与它对齐分工、复用其面级映射保证「拓扑与显示拾取 mesh 一一对应」，不能另造平行拓扑。
3. **原方案对「同一绑定点多次执行 origin」其实已有拍板口径**（纠正上一轮口头汇报中「循环内身份取舍待明确」的说法）：原方案 L653 明确写了「无独立 `originKey` 的绑定点重复执行第二份起 `noTracking`，显式不同 `originKey` 正常发放」。当前 `createBirthJournal` 里 `claimVariableBindingOrigin` 第二次返回 false → `noTracking` 正是该拍板行为，**不需要改语义**，今天只需补齐针对同一函数体内绑定点被重复执行（函数多次调用）与不同 `originKey` 的显式测试并写进常设文档（注意 `.faijs` 的 `for/while` 与 HOF 回调调 op 本就由 `E_CONTROL_FLOW` 双拒，测试载体不能用 `.faijs` 循环）。
4. **`fillet-rim.side` 口径**：按随行更正文档定稿口径（比较两邻面局部 `role` 的 `roleIndexKey` 字典序，不含 `origin`/`kind`；`k0===k1` 或非恰 2 候选边时 `'rim'`），原方案 L284 字面差异保留在 `corrections.md` 说明；需在常设文档 `api-contract` 中写明这一定稿语义并保证测试覆盖。

---

## 3. 今日实施波次（按依赖顺序串行推进，每个波次自测通过即独立 commit 双推）

> 安排说明：今天集中完成全部剩余项。拆成 6 个可独立验收的波次，每个波次完成「代码 + 测试 + 对应文档同 commit」→ `pull --rebase gitcode main`（重跑受影响测试）→ 立即 push gitcode 和 GitHub → 跟踪该 commit 的 GitHub CI。不要把所有风险堆到最后一个大 commit。若某一波次在 GitHub CI 暴露本机未跑到的问题，先在本地用对应单步测试复现修绿再进入下一波或同波次追加修复。

### Wave 1：算子接入补齐（P2.2/P2.3/P2.4 剩余算子 + `hasRoleSupport`）

**目标**：让当前约 22 个未接 journal 的 BREP 算子在 OCCT 上产出真实 `TopoJournal`（或按支持表明确 `noTracking`），彻底消除「核心建模链中段断链」。

1. **先精确盘点未接入清单与支持表**（支持表文件已确认存在：`packages/core/src/topology/journal/support-table.ts`）：
   - 读 `support-table.ts`（`hasRoleSupport`）与 `topo-tracking.ts` 中 `propagateTrackedJournal` 的分支，列出所有当前走默认 `noTracking` 或未挂 journal 的 op。原方案与实测涉及：`shell`（open/closed/outward）、`fai_drill`/`drill`/`pocket`/`punchHole`（含 `drillBrep`/`computeDrillGeometry` 链）、`loft`/`loftAdvanced`、`sweep`/`sweepRaw`、`sphere`/`torus`/`wedge`、`splitByPlane`/`split` 等。
   - **范围硬口径（消除「既要全部接入、又允许 noTracking」的歧义）**：
     - **硬必接（原方案 §4.5 L378–383 不回归清单点名，不允许交 `noTracking`）**：`shell`（open/closed/outward）与 `fai_drill` 孔特征主路径在 OCCT 上必须完成 journal 传播且 face 通道 `hasRoleSupport=true`；只有具体子 kind 通道（如 edge 历史缺失）经实测无法保证权威映射时，才按 `(op, kind, role)` 粒度标 false，不得整算子放弃。
     - **目标全覆盖项（其余约 20 个未接算子）**：以「OCCT 上接入真实 birth/propagation journal 且 `hasRoleSupport=true`」为完成标准全力推进；仅当某精确 `(op, kind, role)` 组合经实测确实无法获得非几何猜测的确定映射时，才允许 `hasRoleSupport=false` + `noTracking`，且必须在 `corrections.md` 与最终汇报中**逐行列出仍 `noTracking` 的精确组合与实测证据**（禁止笼统宣称「22 个全部接入」，也禁止未经实测直接摆烂标 false）。
2. **分三类逐个接入（只用 8 种合法 `Role` 类型，不发明新角色 type）**：
   - **无 `*WithHistory` 但有确定构造拓扑的算子走显式出生建账 `createBirthJournal`**：
     - `sphere`（球面主面、上下极相关边用 `namedRole`/`adjacentRole` 按 8×3 矩阵合法表达，seam 边不给默认目标角色或标 `indexed`）、`torus`（环面 `named` + 主/副截面边角色）、`wedge`（按面几何朝向 `named`/`indexed` 出生，轮廓壁面角色同 extrude 规则）。注意 8×3 矩阵禁止 face 用 `adjacent`，面角色只能用 `named`/`indexed`/`instance`/`fillet-face`。
     - 不支持可靠角色映射的子实体宁可不赋 role，绝不按几何猜测伪造。
   - **有 OCCT history 的变形/切割算子走 `propagateJournal` / history 通道**：
     - `shell`：用 `occt-history` / `shellWithHistory` 的 face/edge 演化（或集合差/几何对应已验证通道）映射开口面、壁面、新边界边；若 OCCT `shell` 边历史缺失导致不可区分，按方案 P1.1 规则诚实将对应组合标 `hasRoleSupport=false` 并输出 `noTracking`，不伪造墓碑。优先保证 open/closed/outward 的 face 通道与入口/壳面继承可验证。
     - `fai_drill` / `drill` / `pocket` / `punchHole`：入口面/宿主面继承 + 孔壁面 `indexed`/`named` 出生角色，边通道依据 OCCT 历史实测（接不通的组合在 `hasRoleSupport` 里如实标 false）。
     - `splitByPlane`：按原方案 L653 已拍板「`splitByPlane` 未接入支持前即使解构也 `noTracking`」——若今天接入 OCCT 面/边传播则标支持，否则保持显式 `noTracking` 并加测试证明解构时不伪造持久 key（满足原方案 §6 判据）。
   - **扫掠/放样 `sweep`/`loft`**：轮廓段到侧面/顶底面的 `indexed`/`named` 构造期角色（直接 ordinal 映射）+ history 继承核验；链路过长或截面重排导致 ordinal 不可证时只对可证通道赋角色，其余诚实 `noTracking`。
3. **同步 `hasRoleSupport(opKind, kind, role, engineId)` 支持表**：OCCT 实测通过的 `(opKind, kind, role)` 标 `true`；`smlib` 仅非集合差已验证项 `true`，其余 `false`；`brepkit` 恒 `false`。`hasRoleSupport === false` 的算子输出显式 `noTracking:true` 空活表且不透传父 journal。
4. **测试与矩阵回收**：
   - 为每个新接入算子写 `packages/core/test/topology-journal/` 下测试：birth/传播后 `faceRef`/`edgeRef` 返回 `TopoKey` 且 `resolveTopoKey`（须显式传 `journal: journalOfShape(shape)`）解析回原几何句柄；无 role 通道/未支持组合抛 `E_TOPO_NO_ROLE_TABLE`（message 含 `no-tracking`）或 `E_TOPO_NOT_FOUND`。
   - 把 `role-vocabulary-matrix.test.ts` 中仍借道旧 `row` 构造旧 `FaceTopoRef` 的段，对已接入 journal 的算子改回直接测 `faceRef(shape, ordinal)` 返回的持久 `TopoKey`（仅保留少量专门测旧兼容删除前的离线解析测试，W2/W3 删除旧解析后一并清掉）。
5. **常设文档同 commit**：更新 `docs/api-contract.{md,zh.md}` 中 journal 支持算子列表、生成并同步 `.i18n.yaml` 与 `docs/ops-api-inventory*`（若有参数/JSDoc 变化），同步 `corrections.md` §4 已接入清单（移除已完成的算子）。

### Wave 2：公开类型与消费方切单一 `TopoKey`（P3.2/P3.3/P3.4 核心）

**目标**：消除 `TopoRefInput` 新旧联合过渡与 `edgeRef`/`faceRef` 假 `TopoKey` 回退，公开类型面只保留运行时 `TopoKey` 与外部 `ExportedTopoKey` 两种身份形态；`cad.evolution` 切到根 `lastOp` 快照。

1. **删掉 `faceRef`/`edgeRef` 旧回退壳**：
   - 删除 `edge-ref.ts` 中 `legacyEdgeRef` 及其调用（含 `return legacyEdgeRef(...) as unknown as TopoKey` 双断言）与 `face-ref.ts` 中 `legacyFaceRef` 及其调用（含 `journal.noTracking === true` 被拿去回退的分支，noTracking 必须抛 `E_TOPO_NO_ROLE_TABLE`）。越界/无归属抛 `E_TOPO_NOT_FOUND`；split 抛 `E_TOPO_AMBIGUOUS`；mesh 抛 `E_TOPO_MESH_UNSUPPORTED`。
   - 对原本依赖无 journal 也能调 `edgeRef`/`faceRef` 的旧内部调用方：如果是「当前执行内临时取一条边做几何操作」而非「跨历史持久寻址」，改用快照地址层（`getSubShapes`/选择器/1 基 ordinal）直接拿句柄，**不伪造持久 `TopoKey`**；更新对应测试与 `edge-ref-lineage-recovery.test.ts`（把「无 journal 走 legacy 回退」的断言改为按拍板抛 `E_TOPO_NO_ROLE_TABLE`，并保留 `roleTable` 局部损坏不影响已追踪 `TopoKey` 的断言）。
2. **收敛 `naming/types.ts` 类型定义**：
   - 把 `naming/types.ts` 的 `TopoRef` 改为 `topology/journal/types` 的 `TopoKey` 别名（处理循环导入：用 `import type` 纯类型导入不会形成运行时环，`check-runtime-cycles` 通过）。
   - 将 `FaceTopoRef`/`EdgeTopoRef`/`VertexTopoRef` 改为 `{ kind: 'face' } & TopoKey` 等窄化别名（或按内部剩余纯类型需要收敛），把 `DerivedFaceTopoRef` 移出持久 `TopoRef` 联合（派生面角色改由 `fillet-face` 等 `Role` 变体表达）。
   - `resolver.ts` 移除 `TopoRefInput` 联合类型导出（或保留为 `TopoKey` 别名过渡后立即在 P4 清理——按用户「全部完成」要求今天直接清理），`resolveTopoRef` 内部直接委托 `resolveTopoKey`（要求上下文提供 `shape`/`journal`/`kernel`；只传 `faces`/`edges` 数组的旧离线测试场景改为显式传 handle 上下文或迁移到新解析 API），删除 4 分支 `resolveFaceTopo`/`resolveEdgeTopo` 旧 `roleTable` 分发路径在持久入口的旁路。
3. **迁移 §4.6.4 剩余消费方（逐个文件 grep 销号）**：
   - `up-to.ts`/`extrude.ts`/`draft.ts`/`shell.ts`/`fai_drill.ts`/`topo-resolve.ts`：删除旧 `FaceTopoRef` 兼容分支与 `minimalHint` 伪造，只走 `resolveTopoKey`；`resolveFaceGeometry` 去掉 `'hint' in ref` 旧旁路分支（若保留非持久选择器函数入口，把选择器解析与持久引用解析拆成两个函数，不混在一个 `resolveFaceGeometry` 里靠字段判别）。
   - `step-pmi.ts`：持久 PMI 引用的序列化键 `topoRefKey` 用 `exportTopoKey` 稳定导出串，恢复时走 `importTopoKey`（不再用旧 `origin + role` 字符串拼接）。
   - `assembly/types.ts` 与 `assembly/entities.ts`：外部 JSON 载入边界统一 `importTopoKey`，内部只持 `TopoKey`。
   - `ref-params.ts`：`isTopoRef`/`originOf`/`resolveTopoArgs` 只针对运行时 `TopoKey` 判定，去掉 `between`/`faces` 旧字段兜底。
   - `cad-runtime/runtime.ts` 参数预检（如 `E_NO_FACES` 错误文案）去掉推荐旧 `faces` 引用写法的提示，改成标准 `cad.topo` / `faceRef` 用法。
4. **收口 `fillet`/`chamfer` 输入门禁（P3.3）**：
   - 读最新 `fillet.ts` 的 `assertFilletParams`（检查原 L61/L101-104 是否已改，以最新文件为准）与 `chamfer.ts` 的 `assertChamferParams`、以及 `resolve-edge-inputs.ts` 的 `resolveEdgeInputsToHandles` 和 `toRuntimeEdgeTopoKey`。
   - 放行标准形态：运行时 `TopoKey`（`role` 为 `Role` 对象）和外部 `ExportedTopoKey`（`role` 为合法 JSON 字符串，经 `importTopoKey` 一次转换）以及显式 `allowOrdinals` 下 1 基整数序号（如 `cad.fillet` 选择器/`edgeRef` 已有明确入口）。
   - **彻底拒绝并删除旧 `{faces: [...]}` 兼容分支**与裸 number 隐式强转（保留选择器字符串选择器入口，选择器字符串属于 selector 层非持久 ref）。错误码：kind 非 `'edge'` 继续走 `E_FILLET_BAD_EDGE_REF`/`E_CHAMFER_BAD_EDGE_REF`；字符串 role 非法 JSON/编码抛 `E_TOPO_ROLE_INVALID`。同步更新 JSDoc `type:` 后跑 `gen-api-dts.ts` 与 `gen-ops-api-inventory.ts`，更新 `test-d` 正负向断言与 L1/L2 测试。
5. **切换 `cad.evolution` 到根 `journal.lastOp` 快照（评审 `lastOp` 收尾 + P3.4）**：
   - 在 `evolution-query.ts`/`evolution-types.ts`（先读最新文件确定入口）让 `cad.evolution` 只读取根 `journalOfShape(shape).lastOp`（`JournalLastOp`），按 §4.6.4 定义新快照返回结构（`{ op: string }` 或包含该 op 持久引用解析所需的根快照字段，禁止继承父 layer 的 `lastOp`）。
   - **关键验收点（原方案 P3.4 明确要求）**：当根 `journal.lastOp` 为空（如该步 op 未写 `lastOp` 或 `noTracking`）时，**不得返回上一次操作的旧 `lastOp`**。写专门防回归测试：先执行写 `lastOp` 的 op，再执行不写 `lastOp` 的 op 或未追踪 op，断言 `cad.evolution` 不返回旧 op 快照。
   - `cad.history` 保持运行时非 JSDoc 别名（与更正文档及原方案 P3.4 一致）；确认 `lineage` 别名不在符号表与 `createApiNamespace()`。
6. **跨 worker 命名行真实 `postMessage` 测试（P3.4 剩余）**：
   - 新增 `packages/core/test/topology-journal/worker-postmessage.test.ts`：使用 Node 内置 `node:worker_threads`（vitest node 环境可真实跑）创建 Worker，传入含嵌套派生角色（如 `fillet-rim` 的 `parent` 是 `TopoKey`、`xsect` 的 `faces` 是 `TopoKey` 数组）的 `PartNaming`（含 `faceNaming`/`edgeNaming`/`vertexNaming` 的 `topoKey`），Worker 收到 `postMessage` 后 `structuredClone` 回传；主线程断言 `role` 仍为对象（`typeof role === 'object'`、非 string）、嵌套 `TopoKey.origin` 与 `role` 树完整无损、与 `exportTopoKey`/`importTopoKey` 往返一致。

### Wave 3：彻底删除 `LineageGraph` 解析链与旁挂 `roleTable`（P4.2 硬骨头）

**目标**：落实用户拍板 §7.7「选 B，不考虑兼容性」，内部选面选边只走 `topoJournal`/`resolveTopoKey`，删除旧 `roleTable`/`LineageGraph` 解析反查、冗余 slot 双写和运行期自动迁移兜底。

1. **先做消费者全局盘点清单（用 Grep 列出所有命中文件并分组销号，禁止跳步）**：
   - `LineageGraph`、`nodeConsuming`、`outputTables`、`outputTablesByPart`、`tablesByShape`、`LineageValue`（`topology/naming/lineage.ts`、`lineage-resolve.ts` 及 `runtime.ts`、`topo-resolve.ts`、`api/assembly/*`、`selectors-to-refs.ts` 等）。
   - `slot.faceEvolution`、`evolutionSource`、`slot.evolution`、`inputRoleTable`、`roleTableCache`、`*WithRoleTable`（`booleanWithRoleTable`、`shellWithRoleTable`、`filletWithRoleTable`、`chamferWithRoleTable`、`drillBrepWithRoleTable` 等）及 `recoverEdgeFaceRole`、`findOriginRole` 在运行期解析链中的调用。
2. **按依赖顺序迁移与删除**：
   - **内核演化双写收敛**：`brep/brep-ops.ts` 与 `api/internal/topo-tracking.ts` 中 op 执行后同时生成 `roleTable` 与 `topoJournal` 的路径改为**只生成/传播 `topoJournal`**。若 `propagateJournal` 依赖 OCCT 原始 history 句柄/哈希，直接从 `BrepEvolutionData` 解码（复用 P1.3 抽出的按 `(inputIndex, inOrdinal)` 分桶共享解码器）喂给 `propagateJournal`，不再绕经 `roleTable` 字符串拼键。
   - **删除 `lineage.ts` 反查与旁挂表**：内部消费者迁完后，删除 `nodeConsuming`、`outputTables`/`outputTablesByPart`/`tablesByShape` 解析作用及 `LineageValue` 混型；若 `lineage.ts` 整文件无保留价值则整文件删除（若有纯类型仍被引用则只保留纯类型并改名归位，不留「只作诊断但还双写」状态）。同步清理 `slot.faceEvolution`/`evolutionSource`/`slot.evolution` 冗余写入（若 `cad.evolution` 在 Wave 2 已切到 `journal.lastOp`，这里直接删除旧字段）。
   - `lineage-resolve.ts` 与 `migrate.ts`：删除 `?? [o]` 这种「按 ordinal 硬兜底透传」路径；把 `migrateTopoRef`/`migrateRole` 从运行期自动解析调用链中移除。**注意：`migrateLegacyRefs` 与 `legacyRoleToRole` 经 grep 核实当前在 `packages/` 下 0 匹配、根本尚未实现**，不能只写「保留」，必须按原方案 L585–590 在 `packages/core/src/topology/naming/migrate.ts` **新建实现**：
     - 函数签名：`migrateLegacyRefs(refs: readonly unknown[], sourceAtCapture: string | undefined, options?: { partNameToOrigin?: ReadonlyMap<string, string>; roleMap?: ReadonlyMap<string, Role> }): { migrated: TopoKey[]; unmigrated: number[] }`（返回运行时 `TopoKey` 对象列表，`unmigrated` 存原输入下标；调用方要存 JSON 自行 `exportTopoKey`）。
     - 源码行号核真：`sourceAtCapture` 必须是非空字符串（生成旧 `sN` 那次执行时的原始脚本源码快照）才处理 `sN` 项——`sN` 即 `s<lineNo>` 物理行号，用 acorn AST 核对该行确为单值左值变量绑定形状语句（`let/const x = …` 或 `x = <op>`）才改写 `origin` 为 `'var:'+x`；`sourceAtCapture` 缺失/为编辑后源码、行号越界、该行非单值左值绑定 → 一律进 `unmigrated`，**绝不按当前行号硬猜、绝不把匿名语句映射成已废弃的 `stmt:`**。
     - `legacyRoleToRole(text)` 严格转换表（仅被 `migrateLegacyRefs` 内部调用）：只转换词表明确无歧义的旧名（如 `'top'` → `namedRole('top')`、`'wall:3'` 满足非负整数正则 → `indexedRole('wall', 3)`）；无法精确匹配的旧字符串 role 或含 hint 猜测结构一律进 `unmigrated`。旧 `{ kind:'edge', faces:[...] }` 或 PartName origin（如 `'part0'`）无显式 `options.partNameToOrigin` / `options.roleMap` 映射时不做纯函数盲猜，原样进 `unmigrated`。
     - 边界纪律：`resolveTopoKey`/`resolveTopoRef` 等**运行期解析链严禁 import 或调用**这两个函数；从公开子路径导出时补英文标准 JSDoc（明确声明「仅显式离线迁移工具，不用于运行期解析」）、L1/L2 API 覆盖测试、`api-surface-snapshot` 更新。
     - 专项单测（放 `packages/core/test/topology-journal/`）：① 给无 `sourceAtCapture` 或插行后编辑过源码时，旧 `sN` 进 `unmigrated` 不错误迁到别人的 `var:`；② 原始源码为匿名无左值语句时不映射 `stmt:` 而进 `unmigrated`；③ 有精确左值绑定的 `'s12'` + 可精确转换旧 role 成功迁移为运行时 `TopoKey`；④ 无法匹配的字符串 role / 未给 `partNameToOrigin` 的旧 `{faces}` 引用进 `unmigrated`。
   - **`evolution` 旧解码吞错检查（P2.4 遗留）**：检查 `face-evolution.ts`（原方案提到 L683 解码异常被静默吞掉当不变）当前代码，若仍存在 `try/catch` 后默认不变或 `?? [old]` 透传，改为返回显式历史不可用 → 触发整次 `noTracking` 信号，配防回归测试。
   - **清理 P2.5 影子对拍**：若 `test` 辅助里还有旧 `roleTable` 面解析 vs journal `isSame` 影子对拍代码，随旧载体一并删除。
3. **公开导出与符号表清理 + API 快照**：
   - 从 `src/index.ts`/`node.ts`/`browser.ts`/`topology/naming/index.ts` 清理仅服务于旧 `roleTable`/`LineageGraph` 运行期的导出（纯离线迁移工具 `migrateLegacyRefs`/`legacyRoleToRole` 保留公开显式入口并写 JSDoc 说明其离线用途）。
   - 运行 `gen-api-dts.ts`、`gen-type-tests.mjs --write`（若子路径变化）、更新 `api-surface-snapshot.mjs --write` 并 `--check`，commit message 明确写 `BREAKING CHANGE` 列出删除/变更的旧类型与导出。同步更新 `docs/api-contract.{md,zh.md}`（删除 `roleTable` 长期状态表述，改为 `topoJournal` 唯一账本描述）与 `.i18n.yaml`、`corrections.md`。
4. **静态防回潮守卫（落为可重复测试）**：
   - 新增测试（放 `packages/core/test/topology-journal/no-legacy-topology-imports.test.ts`，基于源码 AST 或读取源码 import 语句断言）：`packages/core/src/topology/journal/**` 与 `resolve-topo-key.ts` 禁止 import `LineageGraph`/`lineage` 或打分模块（`score`/`scoreCandidate`）；运行期 `edge-ref.ts`/`face-ref.ts`/`resolver.ts` 禁止出现 `roleTable` 导入；运行期 `resolver.ts`/`resolve-topo-key.ts`/`topo-resolve.ts` 禁止 import 或调用 `migrateLegacyRefs`/`legacyRoleToRole`（离线迁移工具不进热路径）。测试内不打印 stderr。
5. **旧测试大规模适配策略（绝不靠 skip 蒙混）**：
   - 对直接测旧 `roleTable` 内部机制的测试：若测的是被删除的内部实现细节，随被删模块一并删除其纯实现单测（不是删功能测试，而是删已删模块的死测试）；若测的是建模语义（如 fillet 后选面、boolean 后选边、perturbation 稳定性），**改写为通过 `cad.topo`/`faceRef`/`edgeRef`/`resolveTopoKey` 的新契约等价测试**，保证建模稳定性回归覆盖不丢。
   - `brepkit` 命名/引用用例：方案规定 `brepkit` `hasRoleSupport` 恒 false，相关用例改为断言不支持（或按仓规登记进 `scripts/skipped-tests-baseline.json` 并跑 `check-skips.mjs` 验证，优先改为断言错误码而非 skip）。
   - `smlib`：仅 `hasRoleSupport === true` 用例跑通过，其余断言抛 `E_TOPO_NO_ROLE_TABLE`（含 `no-tracking`）或 `E_TOPO_NOT_FOUND`。

### Wave 4：origin 静态/运行时约束与重命名收尾 + 存量 `sN` 测试迁移

**目标**：对齐原方案 P1.5/P2.3/P2.1 与 §6 origin 判据的全部细节，消除多绑定检测盲区，迁移全部硬编码 `sN` 测试。

1. **`E_ORIGIN_MULTI_BIND` 与 S2/S3 静态规则全分支补齐**（先读 `origin-guard.ts`、`lang/` 下现有 origin 静态检查模块与 `origin-context.ts`）：
   - 确认 S3 只针对「语法已放行的重赋值、且 RHS 为 op 调用且不引用同名变量」，报 `E_ORIGIN_STATIC_REBIND`，不抢占 `E_STATEMENT`、`E_CONTROL_FLOW`、`E_VAR_REDECLARED`；跨函数不相关局部同名变量静态不误杀。
   - `E_ORIGIN_MULTI_BIND` 补齐剩余词法分支（如跨块/不同作用域可证明同命名空间重叠、参数与局部变量同名后又被赋 op 等），保持「同块重复声明由 `E_VAR_REDECLARED` 优先」不变。
   - 运行时补测：同名变量无关 op 动态重绑定抛 `E_TOPO_ORIGIN_REBIND`（非派生重绑定）；同一中间 Shape 喂两条分支 op 互不污染；`union(a, translate(a))` 同源合并为 `split` 且单值解析报 `E_TOPO_AMBIGUOUS`；两个函数内同名局部 `b` 产出无关谱系 `union` 合流抛 `E_TOPO_ORIGIN_REBIND`，显式不同 `originKey` 正常合并。
2. **同一绑定点多次执行的 `var:` 语义测试钉死**（按原方案 L259/L653 已拍板口径，测试载体是**函数重复调用**而非 `.faijs` 循环，因 `.faijs` `for/while` 与 HOF 回调调 op 均抛 `E_CONTROL_FLOW`）：
   - 在 `test/topology-journal/` 增加 `.faijs` 脚本集成测试：函数体内写同一绑定点 `const b = cad.box(...)`（或 `let b` 单语句绑定），连续调用该函数两次——断言第 1 次产出的 shape 为 `'var:b'` 追踪、第 2 次无显式 `originKey` 调用产出 `noTracking`（其 `faceRef`/`edgeRef` 抛 `E_TOPO_NO_ROLE_TABLE` 且 message 含 `no-tracking`），且第 1 份身份不被污染；函数参数传显式不同 `originKey`（如 `'ns:item-a'`、`'ns:item-b'`）调用两次时两份都正常发放且 `resolveTopoKey` 可解析；另补负向用例确认 `.faijs` 写 `for`/`while` 仍优先抛 `E_CONTROL_FLOW`。把该标准语义写入 `docs/api-contract.{md,zh.md}` 变量 origin 小节（随代码同 commit）。
3. **变量重命名全链路验证**：
   - 补集成测试验证 `renameOriginInSource`（`cad.topo` 的 Shape 标识符同步改、不误改字符串字面量/遮蔽变量）与 `renameOriginInRefs`/`renameOriginInExportedRefs`（顶层 `origin` 和嵌套 `Role` 树内所有 `TopoKey.origin` 全改，只精确匹配 `'var:'+oldName`，不误改前缀相似的 originKey）同时调用的端到端场景。
4. **批量迁移硬编码 `origin:'sN'` 测试文件（原方案 P3.2 估计约 61 个）**：
   - 第一步用 Grep 在 `packages/` 下精确统计当前匹配 `origin:\s*['"]s\d+`（含对象字面量、`'s12'` 等）的文件清单，把清单写进当日执行记录（本计划跟踪项）。
   - 按语义分类改写：纯解析单测改为 `'var:part0'` 或 `'ns:explicit-key'` origin + 结构化 `Role`；脚本集成测试改为 `cad.topo(kind, shapeVar, roleObj)` 或 `faceRef`/`edgeRef`；只保留专门验证 `'s12'`/`'stmt:x'` 抛 `E_TOPO_ORIGIN_LEGACY`/`E_TOPO_ORIGIN_INVALID` 的少量负向测试。
   - 分批跑每个改动测试文件的 vitest（`--maxWorkers=1`），确保全部通过且 stderr 零泄漏。

### Wave 5：视图拾取桥（P4.1）与 `DisplayCrosswalk` 对齐及宿主端到端接通

**目标**：把 `view-bridge.ts` 从孤立内部模块接入真实显示/拾取链路，与 v0.54.5 新引入的 kernel-handle display mode / `DisplayCrosswalk` 分工协同，并满足原方案 P4.1 与 §6 判据。

1. **明确显示数据分层（一个事实一个家）**：
   - 显示三角形 → BREP 面：`DisplayCrosswalk`（`resolveDisplayFaceHit`，校验 mesh `(id, generation)`）给出当前 BREP 快照的 `faceIndex1`（1 基面序号）与 `brepHandle`。
   - BREP 序号 ↔ 显示 `ReferenceId`：`SelectorRuntime` 的三张 `faceReferenceByRowIndex`/`edgeReferenceByRowIndex`/`vertexReferenceByRowIndex`（`registerSelectorRuntimeDisplayRows` 已接入）负责显示 ID 行绑定；journal `ordinal0` 与 0 基 `rowIndex` 的一致性用测试验证（box、fillet、union 各取面/边/顶点实测序号与 `Reference.id` 对应关系）。
   - 面拾取端到端：视图命中 → `resolveDisplayFaceHit` 得 `faceIndex1` → 若该面在 journal 有唯一 alive `TopoKey` 则返回运行时 `TopoKey`（未追踪/journal 缺失则返回 `undefined` 或按桥契约返回 `undefined`），保证点选结果可直接传给 `cad.fillet`/`cad.chamfer`。写测试验证 `DisplayCrosswalk` 解析出的 `faceIndex1` 与该面在 `topoJournal` 中的 `ordinals[0] + 1` 完全一致（OCCT tessellation 枚举序一致性是硬前提，若发现 mesh 三角形枚举与 journal ordinal 不同源，必须先统一走 `SelectorRuntime` 的 rowIndex 映射，绝不用猜测偏移）。**同时确认遵守 AGENTS.md 红线：拓扑数据必须来自 faijs，上层不得自写拓扑，且拓扑与显示拾取 mesh 一一对应。**
2. **补齐桥端点边界与内存清理（P4.1 细则）**：
   - 检查 `view-bridge.ts` 的 `ReferenceId` 反查注册表（普通 `Map` 无限增长风险）：加上有界容量（如上限 10,000 条 LRU 逐出）或按 `WeakMap` 关联 Shape 生命周期的清理机制，并写测试验证超出容量后最旧条目被逐出、不会无限增长。
   - 确保不改 `ReferenceId` 字符串格式（只透传 `SelectorRuntime` 的真实 `Reference.id`），注册表严格校验 `ownerShape` 与 `snapshotToken`；新 Shape 重算后拿旧 `refId` 调 `referenceIdToTopoKey(新Shape, 旧refId)` 必返回 `undefined`（即使新 shape 同序号边充足）。
   - 反向解析 `referenceIdToTopoKey` 只返回唯一 `alive` 且非 `split` 的运行时 `TopoKey`；split 边或非追踪元素双向桥均返回 `undefined`。
   - `view-bridge.ts` **仍不在公开 `./topology/journal` 子路径导出**（遵守原方案 L575）。宿主侧通过 core 内部拾取辅助入口使用：在 core 内部（如 `topology/` 下合适的拾取入口或 `api/` 已有拾取函数处，先 grep `referenceIdToTopoKey`/`topoKeyToReferenceId` 和 `viewer` 包拾取代号找真实落点）提供纯数据 RPC 函数：worker 侧桥完成 `TopoKey`↔`ReferenceId` 转换，跨线程只传纯 JSON（运行时结构化对象或 `ExportedTopoKey`，绝不跨 worker 传 `BrepHandle` 或 Shape 内部槽位）。
   - 测试覆盖（对齐 P4.1 原文 4 条）：
     ① 点选视图边转 `TopoKey` 传给 `cad.fillet` 选中同一条边（几何核验倒角边数/体积变化符合预期）；
     ② shape 重算生成新 Shape 后旧 `refId` 解析返回 `undefined`；
     ③ `split` 边/非追踪元素双向桥返回 `undefined`；
     ④ worker 侧桥 + 主线程纯数据 RPC 往返调用测试通过（可用 `node:worker_threads` 承载 bridge 所在侧模拟 worker 线程）。

### Wave 6：性能基准、P5 单步全量验证、文档总核对与 GitHub CI 全绿

1. **性能基准 `packages/core/bench/topology-journal.bench.ts`（P2.5 遗留）**：
   - 写 vitest bench（`describe`/`bench` from `vitest`）覆盖：1、5、10、20 级 dressup 链（fillet/chamfer 交替或连续 fillet 派生边链）的 `propagateJournal` 账本更新耗时、`cad.topo`/`resolveTopoKey` 查询耗时、`compactJournal` 前后解析结果一致；以及旧 shape 释放/丢弃后句柄无滞留（用 `getNativeLifetime`/句柄作用域计数器或现有 liveness 测试接口验证，先读 `handle-liveness.test.ts` 复用其计数方法）。
   - 在本机单独执行 `npm run bench -w @faicad/faijs`（不属于 CI profile，单步允许；本机 8G 内存给 bench 设 `--max-old-space-size=2048` 并限制迭代规模防换页），记录 1→20 链耗时增长倍率。若明显超线性（如 20 级比 1 级慢 >50 倍），定位 overlay 链深查找/规范化重复开销并优化（如对 `lookupJournal` 加本层 Map 缓存规范化键——账本 `Map` 本身存的就是规范化 bucket key，禁止每次查找重算整棵树序列化，若发现热路径重复 `encodeRole`/`normalizeRole` 做缓存优化）。
2. **P5.1 本机单步验证清单（逐项跑，哪步错修哪步只重跑该步）**：
   - ① lint：分层检查 `check-lib-layering.mjs`、幽灵依赖 `check-ghost-deps.mjs`、对改动文件跑 eslint（分批控制 `--max-old-space-size=2048`）。
   - ② typecheck：core 单包 `tsc --noEmit --incremental false`、`tsconfig.type-tests.json` 单独 tsc、`npm run typecheck -w @faicad/faijs-tests`、其它受影响 workspace 包 `tsc` 单步跑（不跑整条 `ci.mjs`；pre-push 的 `typecheck-all.mjs` 由 lefthook 自动跑，让它自然通过）。
   - ③ 测试：core 测试按目录拆小批 `vitest run --maxWorkers=1`（`test/topology-journal`、`test/topology`、`test/api`、`test/extra`、`test/cad-runtime`、`test/parity-engines` 等受影响目录全跑）+ `packages/tests` 受影响目录全跑。本机不强求一口气跑完 core 全量 600+ 测试文件（防内存爆），按目录分批跑完所有受影响目录，全量测试交给 GitHub CI。
   - ④ 文档与静态守卫：`npm run doc-sync`（10 项全过，包含 `ops-api-inventory` 同步与 `verify-translation-pairing`）+ 27 个 `STATIC_GUARDS` 纯 node 脚本逐个单跑 0 失败 + `check-api-test-coverage.ts --package=core`（L1/L2 全过）+ `gen-api-dts.ts` / `gen-type-tests.mjs --check` 一致 + `api-surface-snapshot.mjs --check` 通过 + `check-lockstep.mjs` 通过。
   - ⑤ 构建与打包结构：单步串行构建必要包（`npm run build -w @faicad/faijs` 等受影响包），跑 `node scripts/pack-smoke.mjs --structure-only`（重内存隔离安装冒烟放 GitHub CI 验证并在汇报中如实说明）。
3. **P4.3 常设文档最终核对（所有文档随对应代码 commit，不单独提交）**：
   - 逐项核对 `docs/api-contract.md`、`.zh.md`、`.i18n.yaml` 已覆盖：`TopoKey`/`Role` 8 变体结构、无 `kind` 重复字段、无私有前缀、仅 `ExportedTopoKey` 外部边界用 `role:string`、跨 worker `structuredClone`/`postMessage` 传 `Role` 对象树、`var:` 与 `originKey` 两来源及匿名 `noTracking`、循环重复绑定点第 2 份起 `noTracking` 规则、`originKey` 强制冒号与谱系占用 `E_TOPO_ORIGIN_REBIND`、`cad.topo` 第二参 Shape 标识符 vs 字符串 `originKey`（含 `'pad'`/`'var:pad'` 字符串报错提示）、`renameOrigin*` 职责、多输入同源 `split` 规则、`lastOp` 只读根快照且空时不回退旧 op、`cad.evolution` 语义、`fillet`/`chamfer` 拒绝 `{faces}`、OCCT 优先/brepkit 不支持/smlib 有限支持、全部 `TopoErrorCode`、视图桥快照防错配与 `DisplayCrosswalk` 协作关系。
   - 确认常设文档正文自包含、不引用 `docs/plans/` 路径；`corrections.md` 更新为最终状态，未解决项清零（若确有外部依赖阻塞的项，按 AGENTS.md 铁律如实写明阻塞原因，绝不谎报已落地）。
4. **P5.3 双远端推送与 GitHub CI 跟踪**：
   - 每个 commit 后 `git pull --rebase gitcode main`（rebase 后重跑受影响单步测试），立即 `git push gitcode main` 与 `git push https://github.com/Faicad/faijs.git HEAD:main`，用 `git ls-remote` 确认三端哈希一致（绝不把 commit 留在本地过夜）。
   - 本机未安装 `gh` CLI，使用 `curl.exe --ssl-no-revoke -H "User-Agent: faijs-ci-check"` 查询 `https://api.github.com/repos/Faicad/faijs/actions/runs?head_sha=<sha>` 与 `/actions/runs/<id>/jobs` 查看 `CI` 与 `OSV Scan` 状态；CI 失败时下载/查看 job 失败 step，并在**本地用对应单步测试或守卫复现**，修复 commit 同流程双推，直至最新 main 提交的 GitHub CI 为 `completed / success`。
   - 同步将 `corrections.md` 与 `docs/api-contract` 保持最新（与最后一次代码修复同 commit）；本计划文档首次入库随 Wave 1 代码 commit，其「状态」字段在最后一波代码 commit 中更新为「已落地」（若全部验收判据通过，绝不单独提交文档 commit）。

---

## 4. 风险与具体应对

| 风险点 | 影响 | 应对策略 |
|---|---|---|
| 远端他人（`Ylt`）持续提交 display mode / origin / release | rebase 冲突或覆盖他人刚改的 `edge-ref.ts`、`origin-validation.ts`、`runtime.ts` | 每波次开工前和 push 前都 `pull --rebase gitcode main`；冲突文件逐个手工合并保留双方改动，绝不使用 checkout/reset；尽量小批次早推 |
| Wave 3 删除 `roleTable`/`LineageGraph` 波及面大（涉及几十个测试文件） | 单波编译错误多、测试改动量大 | 在 Wave 3 内部再分小步（先迁 `resolver`/`topo-resolve` → 再迁 `assembly`/PMI → 再删内核双写 → 最后删 `lineage` 文件与导出），每小步保持 core `tsc` 可编译、跑对应目录测试，最后合成一个完整 P4.2 commit（代码与文档同 commit） |
| `edgeRef`/`faceRef` 删回退后，未接入 journal 的边角算子导致存量 `.faijs` 报错 | 部分建模测试失败 | 先按 Wave 1 把核心算子 journal 接入铺开（`hasRoleSupport=true` 实测通过的覆盖面最大化）；对原方案允许 `noTracking` 的算子，测试明确断言抛 `E_TOPO_NO_ROLE_TABLE` 或改用选择器/地址层选边，不恢复假 `TopoKey` |
| `DisplayCrosswalk.faceIndex1` 与 journal `ordinal` 枚举序不一致 | 点选视图后 `fillet` 选错面（严重几何事故） | Wave 5 用 OCCT 多几何体（box/fillet/shell/union、带 seam 圆柱/球）逐面实测两者 `handle` `isSame` 对应关系；若不同源，桥接一律经 `SelectorRuntime` 行表映射而非直接用 ordinal |
| `cad.evolution` 切换影响旧查询测试 | evolution/查询测试失败 | 按新快照契约改写旧测试，专门补「空根 `lastOp` 不返回上一次 op」测试；不写旧结构投影兜底 |
| 8G 内存跑全量测试/bench 卡死 | 本机工作停摆 | 严格 `--maxWorkers=1`、按目录拆批、eslint `--max-old-space-size=2048`；整条 CI profile 一律不在本机执行 |

---

## 5. 今日「全部完成」最终验收清单

以下全部满足才算今天任务完成（任一项未完成都如实列为遗留，不写已完成）：

- [ ] `docs/plans/2026-12-26-topology-system-refactor-plan.md` 保持 680 行原版未改（`git hash-object` = `324b2224d7a9e49d8276a001b6b8cbb31323e2e7`）。
- [ ] 硬必接项 `shell`（open/closed/outward）与 `fai_drill` 孔特征在 OCCT 上 face 通道 journal 传播接通且 `hasRoleSupport=true`；其余约 20 个未接算子以全部接入为目标，凡仍 `noTracking` 的精确 `(op, kind, role)` 组合均已在 `corrections.md` 逐行列出实测证据；`splitByPlane` 满足原方案 L653/L260 判据。
- [ ] `edgeRef`/`faceRef` 无 `legacyEdgeRef` 等旧 `roleTable`/`hint` 回退（不再把 `{faces, hint}` 强转 `TopoKey`），只返回结构化 `TopoKey` 或精确错误码。
- [ ] `naming/types.ts` 的 `TopoRef` 与运行时 `TopoKey` 统一，`TopoRefInput` 联合兼容过渡移除；`step-pmi`、`assembly`、`evolution-*`、`ref-params`、`topo-resolve` 等消费方直连 journal/`resolveTopoKey`。
- [ ] `fillet`/`chamfer` 前置门禁与 `resolveEdgeInputsToHandles` 放行 `TopoKey`/`ExportedTopoKey`、拒绝旧 `{faces}` 并删除 `{faces}` 运行期兼容分支；`test-d` 正负向与 L1/L2 覆盖通过。
- [ ] `cad.evolution` 只投影根 `journal.lastOp` 快照，且有测试证明空根 `lastOp` 不返回上一次旧 op；`lineage` 不在命名空间/符号表。（实测：`lastOp` 仅作门禁，records 仍来自 `slot.evolution`，见重写版 R4.4）
- [ ] `LineageGraph` 解析反查与旁挂表、`slot.faceEvolution`/`evolutionSource`/`slot.evolution` 冗余写入、`lineage-resolve.ts` `?? [o]` 硬兜底、运行期 `migrateTopoRef`/`migrateRole` 自动调用、旧 `roleTable` 双写与 `*WithRoleTable` 内部调用链按方案删除（或仅保留纯离线工具 `migrateLegacyRefs`/`legacyRoleToRole`）；有静态测试防止 `topology/journal/**` 与 `resolve-topo-key.ts` 重新 import 旧 lineage/打分模块。
- [ ] 已新建实现离线迁移工具 `migrateLegacyRefs` 与内部 `legacyRoleToRole`（原代码库 0 匹配），对无可靠原始源码快照、非单值左值绑定或无法精确转换的旧引用全部放入 `unmigrated`（专项单测覆盖且运行期解析链零调用）。（实测：`legacyRoleToRole` 被公开导出且误转模糊串、`{faces}` 不支持显式映射、`boundNameAtLine` 不校验形状语句，见重写版 R4.5）
- [ ] `E_ORIGIN_MULTI_BIND`/`E_ORIGIN_STATIC_REBIND` 全词法分支按原方案优先级测试通过；同一绑定点多次执行（函数重复调用）「第 2 份起 `noTracking`、显式不同 `originKey` 正常发放、不抢占 `E_CONTROL_FLOW`」有集成测试；变量重命名源码与 refs 端到端测试通过。
- [ ] 仓内硬编码 `origin:'sN'` 测试文件（除专门测 `E_TOPO_ORIGIN_LEGACY` 负向用例外）全部迁移为 `'var:'`/`originKey` + 结构化 `Role`。
- [x] 真实 `node:worker_threads` `postMessage` 往返测试通过，`PartNaming` 中 `topoKey.role` 保持对象、嵌套 `TopoKey` 完整。
- [ ] `topology-journal.bench.ts` 写好并单步运行记录结果（1→20 链线性度与 `compact` 一致性有数据，若超线性已优化或如实记录原因）。（实测：20 层链被 `>16` 自动压缩到约 5 层且只测合成 identity 链，原数据作废，见重写版 R6.4）
- [ ] 视图拾取桥与 `DisplayCrosswalk`/`SelectorRuntime` 对齐并经测试验证：点选视图边转 `TopoKey` 传给 `cad.fillet` 选中同一条边、新 Shape 用旧 `refId` 返回 `undefined`、split/未追踪双向返回 `undefined`、worker 侧桥 + 纯数据 RPC 往返通过、反查表有容量/LRU 上限；`view-bridge` 未违规泄露到 `./topology/journal` 公开导出。
- [ ] 常设文档（`docs/api-contract.{md,zh.md,i18n.yaml}`、重新生成的 `ops-api-inventory`）与 `corrections.md` 均已随对应代码同 commit 入库（零独立文档提交），`npm run doc-sync` 10 项通过；常设文档不含 `docs/plans/` 引用。
- [ ] 本机单步验证（分批 lint/tsc/vitest、27 个 node 静态守卫、L1/L2、`check-lockstep`、`pack-smoke --structure-only`）全过，本机未跑任何整条 CI profile。
- [ ] 全部代码与文档 commit 均已先 `git pull --rebase gitcode main` 后推送 gitcode 与 GitHub，三端 commit 哈希一致；最新 GitHub CI（`CI` 与 `OSV Scan`）为 `completed / success`。
