# 布尔正则化与 BOP 封装补全实施计划（合并 faijs / occt-wasm 两侧上游提案）

> 状态：实施中（2026-12-24：occt-wasm 两个 PR 已开并通过 CI；faijs 2A 已落地并本地验证；2B/3 待 occt-wasm 新版本发布后推进）
> 日期：2026-12-24
> 上游输入：
> - `faijs-fusion/docs/2026-12-23-zero-volume-boolean-and-coincident-cut-policy-plan.md`（下称「文档 A」）
> - `faijs-freecad/docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`（下称「文档 B」）
> - `faijs-freecad/docs/issues/2026-12-23-faijs-proxy-replay-api.md`（下称「issue B」）
> 范围：`occt-wasm`（内核封装）→ `faijs`（契约/API/诊断）→ `faijs-fusion`、`faijs-freecad`、SolidWorks 适配（消费侧）

## §0 用户原话与方案约束

用户原话（2026-12-24）：

> 请阅读这两份文档，它都对本项目faijs和底层的occt-wasm项目有修改建议
> C:\my\Faicad\faijs-fusion\docs\2026-12-23-zero-volume-boolean-and-coincident-cut-policy-plan.md
> C:\my\Faicad\faijs-freecad\docs\plans\2026-12-23-python-proxy-l2-replay-plan.md
> 请分析和总结它们的意见，写一份实施计划方案。

约束：

- 本方案只写计划，不修改 `faijs` / `occt-wasm` / 下游仓的代码与语料。
- 语料 immutable：不得为让案例变绿修改 `faijs-freecad/fixtures/**`、期望事实或放宽容差。
- 上游（`occt-wasm`、`faijs`）与下游（`faijs-fusion`、`faijs-freecad`）提交分开，不混提。
- 文档名一律 ASCII；文档与对应代码同一次提交。

## §1 两份文档的意见总结

两份文档表面是两个独立问题（布尔语义 / FCStd 转换覆盖率），实际提出的是**同一类上游诉求**：**语义正确性必须落在 `occt-wasm` 的 BOP 封装层，`faijs` 负责把它变成契约和选项，下游只消费、不补偿。**

### 1.1 文档 A（零体积布尔与 coincident-cut 防护）

| 项 | 结论 |
|---|---|
| 核心主张 | `coincidentCutProtect` 的默认 0.01 mm 外扩改变了建模语义，**必须从默认路径移除** |
| 语义依据 | 正则化布尔：`int(A) ∩ int(B) = ∅` 时 `A \ B = A`；「相交体积为零 ⇒ 布尔减无定义」是错误前提 |
| 实证 | MATCH/069：faijs 期望 `Pocket001.volume=64.748131 / shells=4`（`Cut001` 被 OCCT 删掉）；Fusion 为 `67.613265 / shells=2`（no-op） |
| 真正解决的 | 只是 A 类「悬空贴面」（tool 完全在 base 外、一轴贴面，bbox `|tMin-bMax|<eps`）；copy1 变体是「侵入 + 同侧共面」，不触发 guard，通过应归功于 OCCT 正常处理 |
| guard 缺陷 | 整体 bbox 近似：假阳性（浅侵入被放大过切 0.015）、假阴性（compound 内部 solid 贴面漏判 → 069）、旋转/圆柱 tool 切出方形薄坑、多轴角接触生成错误壳体 |
| 修正方向 | `occt-wasm` 布尔入口做「零体积相交判定 + 原样返回 + 恒等 `EvolutionData`」；`faijs` 删默认 guard、`clearance` 默认改 0 并降级为显式 opt-in（deprecated）；`faijs-fusion` 删模拟薄壳的 prelude 逻辑；SolidWorks 先实机探针再定 |
| 测试漏洞 | 现有 `coincident-cut-guard-e2e.test.ts` 只断言出现 warning，未断言体积/面积/面数，等于把「会改几何」固化成了基线 |
| 分期 | Phase 0 最小复现+实测矩阵 → Phase 1 occt-wasm 正则化 → Phase 2 faijs 移除 guard → Phase 3 Fusion/SolidWorks 回归 |

### 1.2 文档 B（Python-proxy 家族 L2 重放）

| 项 | 结论 |
|---|---|
| 核心主张 | FCStd 的 proxy 对象落盘 `Shape` 只是快照，与 `execute()` 重算的 truth 不一致；继续发快照（L3′ 冻结 `.brp`）这批语料永远 MATCH 不了 |
| 静态出路 | 以 FreeCAD 只读源码为规格，用 TS 规则重放为 faijs 解析构造（L2 rebuilt，不计 L1）；判不了即显式 gap，禁止回落缓存 |
| 最大杠杆 | P0：`CompoundFilter`（498 对象/25 文档）、`FeatureSlice`（73/30）、`FeatureConnect`（70/17）、`FeatureBooleanFragments`（47/14） |
| 对 faijs 的诉求 | R1 `child(shape,index)`；R2 `split` 支持 `fuzzy` + `keepDegenerate`（保留零面积退化件，`ship` 实测丢第 3 件导致 `items` 序号错位）；R3 `fragments(objects) ≡ split(fuseAll(objects), objects)` 确认或新增 op；R4 `FeatureConnect` 等价构造 |
| 归属判定 | R1 已在 faijs 落地（见 §2）；**R2 的 `fuzzy`/退化件属于 `occt-wasm` 的 `BOPAlgo_Splitter` 封装**，faijs 只透传 |
| 目标 | P0 五件（`01`/`benz`/`ship`/`TWS`/`折刀ID外观设计`）收敛；P1 Draft `BSpline`/`Wire`；P2 `freecad.Curves.*`；禁止 `rebuilt` 计入 L1 |

### 1.3 共同点与分歧处理

| 维度 | 文档 A | 文档 B | 合并口径 |
|---|---|---|---|
| 内核改动位置 | `xtask/src/codegen/config.rs` 的 `booleanOp`/`cutAll`/`booleanPipeline` | `config.rs` 的 `split`（`BOPAlgo_Splitter`） | 同一入口：改 `config.rs` 重新生成，不手改 `facade/generated/kernel.cpp` |
| 判定方式 | 静态/几何预判，不做运行期回退 | 静态提前可知，禁运行期修补 | 一致 |
| 默认行为 | `faijs` 默认语义变更（guard 移除） | `split` 默认行为**不变**（新参数缺省旧行为） | 区分：文档 A 是修正错误默认，文档 B 是增量能力 |
| 下游角色 | Fusion/SolidWorks 删补偿 | 转换器接线、不得发缓存冒充 | 下游只消费上游语义 |
| 主要风险 | record 期望变化、Common 判定成本、历史映射 | 退化件丢在哪一层未定位、R3/R4 语义未证 | Phase 0 先各自锁证据 |

**我的判断（评审要点）：**

1. 两份文档的方向都成立，不需要推翻其中任何一条；文档 A 的 Phase 1（occt-wasm 正则化）是前提，文档 B 的 R2 与之并行、互不依赖，可同一版本线交付。
2. 文档 A §4.2 对 `clearance` 给了两种落法（保留 bbox 薄壳 deprecated opt-in / 改成真实偏置），**方案里必须收口为一个决定**：实施期保留旧实现但默认 0、标 deprecated，真实偏置另立提案；不在本次把两个概念混做。
3. 文档 A 的「等 bbox 快筛 + 可疑再精确判定」应在 Phase 0 用实测耗时定阈值策略，方案不预先写死用 `BRepAlgoAPI_Common`。
4. 文档 B 的 R3 等价式不能口头承诺：`split(fuseAll(...), ...)` 与 FreeCAD `BOPAlgo_Builder` 的碎片序/去重口径未必一致，Phase 0 必须拿 `01`/`benz` 实证，证不成立就在 occt-wasm 直接封装 `BOPAlgo_Builder` 为 `fragments`，而不是在 faijs 拼装。
5. 文档 B 的 R4 `FeatureConnect` 需要读 `Mod/BOPTools/JoinFeatures.py` 源码给出精确构造，证不了就保持显式 gap，不做近似。

## §2 现状核对（2026-12-24）

| 项 | 现状 | 位置/证据 |
|---|---|---|
| `coincidentCutProtect` 默认路径 | 仍在：`boolean.ts` 逐 tool 调用（硬编码 `COINCIDENT_EPS`），`boolean-op/index.ts` `clearance ?? COINCIDENT_EPS` | `packages/core/src/api/internal/coincident-cut.ts`、`api/boolean.ts:294`、`api/boolean-op/index.ts:291` |
| `occt-wasm` 布尔入口 | `booleanOp`/`cutAll`/`booleanPipeline` 均直接 `BRepAlgoAPI_Cut`，无零体积判定 | `xtask/src/codegen/config.rs:385/421/504` |
| `occt-wasm` split | `BOPAlgo_Splitter` + `SetArguments/SetTools/Build`，无 `fuzzy`、无保退化件选项 | `xtask/src/codegen/config.rs` `name: "split"`；`facade/generated/kernel.cpp:1923` |
| faijs `split` | 仅 `(shape, tools)`，直接转发 `kernel.split` | `packages/core/src/api/brep-operations/booleanFns.ts:103` |
| faijs `child` | R1 已落地并改名 `cad.childShapes`（commit `e1860f68`、`095281fe`） | `packages/core/src/api/brep-operations/childFns.ts` |
| occt-wasm 版本 | 本地 `main` 已合 upstream（5.28.0 / crate 8.7.0） | `git log` |

## §3 实施计划

### Phase 0：锁定证据（不改语义）

**A. occt-wasm 布尔最小复现**

1. 在 `occt-wasm/test/` 构造 069 最小复现：base = 含同轴孔的圆柱/环组合 + compound 变体（`solidA + ringB`，tool 仅与 `ringB` 端面贴合），tool = 同轴 `r=1.5` 端面贴 base 平面的圆柱。
2. 逐一记录 `BRepAlgoAPI_Cut` 的 `IsDone/HasErrors/HasWarnings` 与结果 solids/shells/faces/volume；测试 `fuzzyValue`、`Glue(Shift/Full)`、`SimplifyResult`、`SetNonDestructive` 对结果的影响。
3. 测 `BRepAlgoAPI_Common(base, tool)` 判定内部交集的可靠性与耗时（含 069 compound 与简单盒贴面），以及 `GProp` 体积累加方式；记录单次成本，决定「bbox 快筛 + 可疑精确判定」的门控策略。
4. 确认 `BRepCheck_Analyzer` / `BOPAlgo_ArgumentAnalyzer` 能否低成本识别此类退化。

**B. occt-wasm split 退化件定位**

5. 用 `ship` 等价输入（两个 tool 把 base 切出 3 个单元，其中 1 个零面积）跑 `BOPAlgo_Splitter`，确认零面积单元是在 OCCT builder 阶段被丢、`store()` 被丢、还是 faijs 侧后处理被丢；记录 FreeCAD 的 `Slice` 所用构造方式（`BOPAlgo_Splitter` / `BOPAlgo_Builder` 参数）作对照。
6. 确认 `fuzzy` 透传的 OCCT API（`SetFuzzyValue` 在 `BOPAlgo_Options` 上）与 `keepDegenerate` 的实现手段（`BOPAlgo_Builder::SetKeepEmpty` 类选项或 `MyShapes` 原始单元回填）。

**C. faijs 与下游盘点**

7. 全语料统计 `W_COINCIDENT_CUT_GUARD` 命中与显式 `clearance` 使用（`fixtures/bench/MATCH`、`fixtures/library/MATCH`、`faijs-step` 记录、`fixtures/qq`），输出影响清单，不改期望。
8. SolidWorks 实机探针：简单盒贴面 cut、069 等价 compound 贴面 cut，记录 `InsertCombineFeature(CUT)` 返回；写入 `faijs-fusion/docs/analysis/solidworks-api-matrix.md`。Fusion 侧复用既有 069 证据不重复跑。
9. 读 FreeCAD 源码 `Mod/BOPTools/SplitFeatures.py`、`JoinFeatures.py` 关于 `FeatureBooleanFragments`、`FeatureConnect` 的 `execute()`，写出与 faijs 的对应构造（R3/R4 的结论草案）。

**Phase 0 产出**：失败复现测试 + 一页实测矩阵（OCCT 结果/选项/耗时 + Fusion/SolidWorks 结果）+ faijs 影响案例清单 + R3/R4 结论草案。

### Phase 1：`occt-wasm` 两处封装升级

#### 1A 布尔 cut 正则化（文档 A Phase 1）

- 修改 `xtask/src/codegen/config.rs` 的 `booleanOp`、`cutAll`、`booleanPipeline` 模板并重新生成；同步 `facade/src/kernel.cpp` 手写部分（如有）。
- 零体积判定：bbox 轴分离快筛（重叠深度 ≤ 形状容差派生阈值）→ 可疑时精确判定（Phase 0 选定的 OCCT 手段）；阈值派生自 `BRep_Tool::Tolerance` / bbox 尺度，**不引入业务常数 `0.01`**。
- no-op 返回：返回 base 形状副本，**不调 `unifyCopy` 重排拓扑**；`EvolutionData` 对 base faces 恒等映射、tool faces 无输出（新增 `appendIdentityEvolution` 或等价空 `BRepTools_History` 后走 `appendEvolution`）。
- 多 tool：过滤零体积 tool；全空返回 base，否则只把正体积 tool 交给 `BRepAlgoAPI_Cut`。
- `booleanPipeline`：cut 步骤零体积则跳过；全部跳过直接返回当前 base；fuse/common 不套用 cut 的 no-op 规则。
- 保留 `recoverLostFuse`、显式 `glue`/`fuzzyValue`、`simplifyAngularTolerance`、face hash 追踪；显式参数调用不得被 no-op 绕过错误检查。
- 测试：简单盒贴面、069 compound、同侧共面正体积、旋转/圆柱 tool 贴面、pipeline 混合、`cutAll` 混合 tool、face hash / `indexed-history` 回归。
- 降级方案（仅当 Phase 0 证明无可靠判定手段）：`booleanOp` 增显式 `regularize` 参数由 faijs 传 true；优先级低于默认正则化。

#### 1B split 封装升级（文档 B R2）

- `split` 增加可选参数 `fuzzy`（`SetFuzzyValue` 透传，缺省 0）与 `keepDegenerate`（缺省 false，保持现有行为）。
- `keepDegenerate: true` 时返回的 compound children 数量/顺序与 `BOPAlgo_Splitter` 全部单元一致（含零面积退化件）；具体实现按 Phase 0 定位结果定：保留 OCCT 原始单元或内部改用 `BOPAlgo_Builder` 后按序取回。
- 新增（仅当 R3 实证不成立）：`fragments(shapeIds)` 封装 `BOPAlgo_Builder` 全量碎片化；若 R3 成立不新增函数，由 faijs 组合。

### Phase 2：`faijs` 契约与透传

#### 2A 移除默认 guard（文档 A Phase 2）

- `coincident-cut.ts`：`COINCIDENT_EPS` 不再作为默认值；模块注释删除「零体积 = 布尔减无定义」的错误描述。
- `boolean.ts`、`boolean-op/index.ts`：删除默认 `coincidentCutProtect` 调用；`clearance` 默认 `0`；显式 `clearance > 0` 走兼容分支并输出 deprecated 诊断（保留旧 bbox 实现，真实偏置另立提案）。
- 诊断：`W_COINCIDENT_CUT_GUARD` 不再默认产生；可选新增非侵入式 `W_COINCIDENT_CUT_NOOP`（依赖 occt-wasm 的 no-op 标记字段，同步类型与生成脚本）。
- 类型/文档：`api.d.ts` 重生成；`docs/ops-api-inventory.md`/`.zh.md` 诊断码同步；`docs/api-contract.md` 增「零体积相交与共面布尔」契约（cut/common/union 正则化定义，零体积只由内部交集体积判定）。
- 测试：重写 `coincident-cut-guard-e2e.test.ts` 为「悬空贴面 = no-op」断言几何/拓扑与 base 完全一致；新增 069 compound、同侧共面正体积、旋转 tool、多轴角接触用例；更新 `packages/mesh` guard 测试与 `diagnostics-codes.test.ts`。

#### 2B split 透传与 fragments/connect（文档 B R2–R4）

- `split(shape, tools, options?: { fuzzy?: number; keepDegenerate?: boolean })` 透传到 occt-wasm。
- R3 成立则映射 `split(fuseAll(objects), objects)`；不成立则新增 `cad.booleanFragments(objects)`（若 occt-wasm 提供 `fragments`）。
- R4 按 Phase 0 的源码结论：能映射到既有 op 则只写映射文档，否则保持 unsupported（不新增猜测性 op）。
- 更新 `arg-spec.ts`、`gen:surface`、`gen-symbol-table`、ops-api-inventory；单测断言 `ship` 场景 `keepDegenerate` 返回 3 个 child 且第 3 件 `length ≈ 416.03`、`fuzzy` 透传。

### Phase 3：下游接线与回归

**faijs-fusion（文档 A Phase 3）**

- 删除 `prelude.py` 中 `op_combine` 模拟旧 guard 的薄壳逻辑，保留多 target/tool、`bounds_overlap` 与原生调用。
- 单案重 record：最小 fixture → `MATCH/069`（期望 `Pocket001 = Compound`：`volume 67.613263 / area 162.1647 / shells 2`）；再按 Phase 0 影响清单逐案重 record，不手改 expected。
- Fusion 实机：069 单案 live 通过且下游 `Fusion`/`Chamfer`/`assembly` 连锁 diff 消失；MATCH/013 等原命中案例逐一 live。
- SolidWorks：按 Phase 0 探针结果决定是否需 no-op 规范化；把 069 等价案例加入 T0/live 验证。
- 更新状态文档与 `state/` 台账，`state.mjs check` 无异常 stale。

**faijs-freecad（文档 B P0–P3）**

- 以发布后的 faijs 包打开 `proxy-replay` 几何接线（`CompoundFilter` 按 `childShapes(pieces, i)` 取件 + `split(..., { keepDegenerate, fuzzy })`）；`compoundFilterBases` 不再返回 `proxy-replay-needs-child-extraction`。
- 按文档 B 分期推进：P0 五件 → P1 Draft `BSpline`/`Wire` → P2 `freecad.Curves.*` → P3 全量 161 件重跑；每期跑文档 B §5 验收命令，`rebuilt` 单列、不计 L1。

**faijs 方案文档收口**

- `docs/plans/2026-11-03-boolean-coincident-cut-guard-plan.md` 标注「已废弃，被本方案替代」；`2026-12-14-modeling-defect-hardening.md`、`2026-12-17-boolean-robust-default-and-pattern-tools-plan.md` 中关于 guard 的默认行为描述同步改为指向本方案。

## §4 验收标准

1. **语义**：悬空贴面 cut（盒/圆柱/旋转/多轴角接触）结果 `volume/area/bbox/solids/shells/faces` 与 base 完全一致且无新面；同侧共面正体积切除正确；069 最小 compound 保持两 solid、`volume=67.61326314381222`、`area=162.164701`；`clearance:0` 与默认一致，显式 `clearance>0` 仅影响显式调用。
2. **split**：`keepDegenerate` 缺省行为与现状一致；`true` 时 `ship` 返回 3 个 child 且 `childShapes(pieces, 2).length ≈ 416.03`；`fuzzy` 透传到 OCCT。
3. **R3/R4**：各有明确书面结论（成立给等价式，不成立给 gap 或新 op 提案），不留「未定性」。
4. **实机**：Fusion 069 单案 live 通过；SolidWorks 贴面探针有版本/命令/返回值记录；MATCH 语料回跑结果入台账，不得用截图/静态转换代替数值对拍。
5. **回归**：`occt-wasm` boolean/history/unify/split 测试全绿；`faijs` 全量 `npm test`、typecheck、lint、API 覆盖门禁、doc-sync 全绿；`faijs-fusion`/`faijs-freecad` 各自测试与 T0 全绿。
6. **性能**：Phase 0 记录零体积判定开销；正常布尔（正体积 intrude 快筛命中）路径不得出现可感知退化；不得以关闭语义正确性换性能。

## §5 风险与待决项

| 风险 | 缓解 |
|---|---|
| 移除 guard 使旧 record 期望变化 | Phase 0 先出影响清单；单案重 record + 下游 live，禁止批量盲刷；不手改 expected |
| 外部脚本依赖隐式 0.01 切除 | 变更说明写明；迁移方式：显式 `clearance` 或手动加长 tool |
| `occt-wasm` 生成代码被覆盖 | 只改 `xtask/src/codegen/config.rs` 再生成；上游 upstream 同步冲突控制面最小 |
| no-op 破坏 face hash / 历史 | 恒等 `EvolutionData` + `indexed-history`/face hash 单测锁定 |
| 精确判定成本 | bbox 快筛优先，可疑才精确判；Phase 0 实测预算写进 PR |
| `keepDegenerate` 改变了 split 语义边界 | 缺省 `false` 保持现状；只在新选项下启用 |
| R3/R4 语义判断错误 | 以 FreeCAD 安装版源码（26.3）为规格，升级时逐类复核 |

| 待决项 | 建议默认 | 备选 |
|---|---|---|
| 零体积 cut 默认结果 | 正则化 no-op，返回 base 原拓扑 | 旧外扩仅作显式 opt-in（不推荐） |
| `clearance` | 默认 0；显式 >0 保留旧实现并标 deprecated；真实偏置另立提案 | 直接删除（破坏性大） |
| 非侵入诊断 | `W_COINCIDENT_CUT_NOOP` 按现有 diagnose 策略输出 | 完全静默 |
| 判定实现 | OCCT 原生选项优先，否则 Common 体积判定 + bbox 快筛 | faijs 侧检测（仅当 occt-wasm 不可行） |
| split 退化件保留实现 | 按 Phase 0 定位结果定（保留原始单元 / 内部 `BOPAlgo_Builder`） | faijs 侧回填 |
| R3 实现 | 实证成立走 faijs 组合，否则 occt-wasm `fragments` | 保持 gap |

## §6 建议提交拆分

1. `feat(occt-wasm): regularize zero-volume boolean cuts` — `config.rs` + 生成产物 + 最小复现与回归测试 + `CHANGELOG.md`。
2. `feat(occt-wasm): add fuzzy and keepDegenerate options to split` — `config.rs` + 生成产物 + split 完整性测试（含 `fragments` 若需新增）。
3. `feat(faijs): make zero-volume boolean cut a no-op by default` — 移除默认 guard、`clearance` 默认/文档/诊断、core+mesh 测试、API 契约文档与方案状态更新。
4. `feat(faijs): expose split fuzzy/keepDegenerate and fragments mapping` — `split` 透传、`childShapes` 配套文档、生成文件与 inventory。
5. `fix(faijs-fusion): remove coincident-cut shell emulation and refresh MATCH regression` — Fusion prelude 清理、单案 record/live、台账与状态文档。
6. `feat(faijs-freecad): enable proxy-replay geometry wiring` — P0 五件接线与回归（只消费已发布 faijs，不含上游改动）。

> 上游发布顺序：1/2 先进 `occt-wasm` 发布 → 3/4 进 `faijs` 发布 → 5/6 消费；下游两个仓互不依赖，可并行。
## §7 实施进度（2026-12-24）

### 已完成 / 已开 PR

| 项 | 位置 | 状态 |
|---|---|---|
| Phase 1A 零体积 cut 正则化 | `occt-wasm` PR #1（分支 `feat/regularize-zero-volume-cut`，基于 `477ebfe`） | CI 全绿（Lint/Typecheck、WASM Build & Test 含 benchmark 门禁、Browser Smoke）；`build-wasi` 通过前已提交刷新后的 `crate/src/occt-wasm.wasm.br`，待该 job 复跑确认 |
| Phase 1B split 扩展 | `occt-wasm` PR #2（分支 `feat/split-fuzzy-keep-degenerate`，基于 `25e6d44`） | 新增 `splitWithOptions(shapeId, toolIds, fuzzy, keepDegenerate)`：`fuzzy` 透传 `SetFuzzyValue`；`keepDegenerate=true` 走 FreeCAD 同口径 `BRepAlgoAPI_BuilderAlgo` general fuse（tool 包 compound，取 `Modified(base)` 历史序，含退化/低维片）。CI WASM 测试通过，已提交刷新后的 wasm.br，待复跑确认 |
| Phase 2A 移除默认 guard | `faijs` `api/boolean.ts`、`api/boolean-op/index.ts`、`api/internal/coincident-cut.ts`、诊断/测试/文档 | `clearance` 默认 0；显式 `>0` 保留旧 bbox 实现并标 deprecated；新测试 `zero-volume-cut-regularization.test.ts` + 重写 guard e2e/浅侵入/诊断码测试，使用 occt-wasm PR #1 构建的 wasm 本地验证 10 个布尔相关测试文件 48 用例全绿；core tsc、eslint、API 覆盖门禁通过 |

**关键实现细节（PR #1）**：`cutToolIsEmpty` 的判定路径为：bbox 轴分离（≤ `Precision::Confusion()`）直接判 no-op → 工具顶点/边中点严格落在 base 实体内即判有正体积交（`CutBaseProbe` 每次布尔调用复用 base 的 bbox 与 `BRepClass3d_SolidClassifier`）→ 仍有歧义才做 `BRepAlgoAPI_Common` 体积判定。首版无条件 Common 令 `gridfinity plate cutAll 3×3` benchmark +120% 失败；上述快路径+缓存后通过门禁。no-op 返回 base 原拓扑（非 compound 包一层 compound，不重排 faces），`cutWithHistory`/`booleanOp(cut)` 带恒等演化（tool 记为 absent），`cutAll`/`booleanPipeline` 过滤零体积 tool。

### Phase 0 结论（FreeCAD 源码核对）

- `FeatureSlice`（`Mod/Part/BOPTools/SplitFeatures.py`）：不是 `BRepAlgoAPI_Splitter`，而是 `Part.generalFuse([base, compound(tools)], tolerance)` + `GeneralFuseResult.piecesFromSource(base)`，按 `Modified(base)` 顺序取件，因此包含零面积/低维退化片。这对应 PR #2 的 `keepDegenerate` 路径。
- **R3**：`FeatureBooleanFragments` 等价于对全部 `Objects` 做一次 general fuse（`BRepAlgoAPI_BuilderAlgo`，arguments=全部对象、无 tools）后取结果 compound，**不是** `split(fuseAll(objects), objects)`。需在 occt-wasm 新增 `generalFuse(shapeIds)`（独立 API，单独提交），不能只在 faijs 拼装。
- **R4**：`FeatureConnect`（`Mod/Part/BOPTools/JoinAPI.py:connect`）= `generalFuse` → `GeneralFuseResult.splitAggregates()` → 按「dangling piece 归属唯一源 + 邻接可达」选 keeper（`ShapeMerge.isConnected`）→ `ShapeMerge.mergeShapes`。依赖拓扑邻接关系判定，**不是** split/fuse 可表达的简单 op；保持显式 gap，另立 `connect` op 提案。另：FreeCAD 属性为 `Objects`（LinkList），文档 B 写的 `Base/Tools` 与源码不符。

### 未完成（待 occt-wasm 新版本发布 / 后续提交）

- occt-wasm：`generalFuse`（R3）新 API；两个 PR 合并与版本发布（faijs 依赖 npm 版 occt-wasm 才能把 2A/2B 合入）。
- faijs Phase 2B：`split` 透传 `fuzzy`/`keepDegenerate`（依赖发布后的 `splitWithOptions`）、`booleanFragments` 映射、arg-spec/surface/API 文档与类型测试更新。
- faijs-fusion Phase 3：删除 `prelude.py` 薄壳模拟、单案重 record（MATCH/069）与 Fusion live；SolidWorks 探针与验证。
- faijs-freecad Phase 3：proxy-replay 几何接线（P0 五件）与回归。
