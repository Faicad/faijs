# naming 记账去积分轻量化（几何键 v2 + occt 演化驱动登记）

> 2026-12-07｜状态：**方案待裁决**（先裁决后动代码）
> 取代：`2026-12-07-naming-geomkey-performance.md`（增量优化路线）。旧提案 P1（同调用去重）/ P4（会话 memo）作废，P2（hash 透传）收编进本方案 D3，P3 的演化驱动方向保留并重设计为 D3。
> 相关：`packages/core/src/brep/face-evolution.ts`（`booleanWithRoleTable` / `registerCutNewFacesByGeom` / `refreshRoleGeomKeys` / `reconcileRoleTableByGeom`）、`packages/core/src/topology/naming/geom-key.ts`、`geom-hint.ts`
> 证据脚本：`packages/core/scripts/probe-naming-cost.ts`、`probe-hash-stability.ts`（已随旧提案进仓）

---

## §0 裁决背景

上游裁决（2026-12-07）：**记账比几何贵是设计缺陷，不是优化目标。记账路径禁止曲面积分；occt 不得为 smlib 的序号 hash 缺陷买单。** 旧提案"记账增量 −70%"的渐进路线作废，本方案按"积分必须从记账路径消失"重写。

## §1 根因：为什么记账比几何贵

三层叠加。每层独立看都不必然，叠起来才荒谬：

### §1.1 键格式把 L1 最贵的两个调用选成了身份令牌（设计层）

`face|<family>|<dir>|<center>|<area>`（geom-key.ts:153）的 center=`surfaceCenterOfMass`、area=`getSurfaceArea` 是 L1 仅有的两个**曲面数值积分**（BRepGProp 对修剪域高斯求积）。其余令牌（surfaceType / normal / uvBounds）都是查表或单点求值。S4a 选质心+面积是为了区分度，没做成本审计——而区分度有便宜得多的等价物（§2 D2）。

### §1.2 每次 op 多遍全量观测（冗余层）

一次 `booleanWithRoleTable('cut', …)` 的观测遍数（源码锚点）：

| # | 位置 | 观测对象 | 性质 |
|---|---|---|---|
| 1 | `registerCutNewFacesByGeom`（face-evolution.ts:531-534） | 结果全部面 + A 全部面 + B 全部面（3 组） | 首遍 |
| 2 | `refreshRoleGeomKeys`（:1234） | 结果全部面 | 同一批句柄第二遍 |
| 3 | `getUnionFaceHashes`（:441）之后 :450-451 再调 `getFaceHashes(a)`/`getFaceHashes(b)` | hash 列表 | 纯重复 wasm 调用（小额） |
| 4 | `generatedRoleValue`（:700，仅 fuse seam / gen 面） | 仅新面 | **这遍是对的** |

顺序布尔 N 次、面数 F 随之增长 → 积分调用次数 O(N×F) **二次增长**。实测（probe-naming-cost）：60cut/终态 306 面，纯内核 1.71s，含记账 7.36s（4.3x），记账增量 5.65s。重布尔负载 `--cpu-prof`（总 386s 采样）：98.8% 在 occt-wasm；`surfaceCenterOfMass` 138s + `getSurfaceArea` 138s 合计 71.4%。

### §1.3 occt 为 smlib 买单（归因层——"完全没有道理"的那部分）

`registerCutNewFacesByGeom`（S8）是**单一内核无关代码路径**。它的判定手段（几何匹配）是 smlib 逼出来的：smlib 的 `subShapeHashes` 是 `ordinalHash(owner,i)`，跨 op 必变、演化不可用（smlibKernel.ts:1645-1658 的 `cutWithHistory` 只有集合差，modified/generated 恒空），几何匹配是 smlib 的唯一选择。**occt 手握免费权威演化**——`cutWithHistory` 直接返回内核 BOP 历史的 modified/generated/deleted（occt-primitives.ts:148-156），`splitHashEvolutionByOrigin → mergeRoleTablesLocal` 已经在用它传播 hash——但 geomKey/naming 层从未消费它，跑的是同一条为 smlib 设计的几何路径。

`refreshRoleGeomKeys`（S4b）同理：全量重算是因为 smlib 的 hash 无法把表项定位到面；occt 的内容 hash（probe-hash-stability：平移后全部改变，hash ↔ 几何+位置一一对应）明明可以做 hash 定向刷新。

一句话：设计把「身份必须是几何的」（仅 smlib 成立）错当成了「身份必须每次全量重积分」（哪里都不成立）。

### §1.4 业界对照（记账贵过几何不是持久 CAD 的常态）

- **OCCT 官方 OCAF/TNaming**：纯演化驱动（PRIMITIVE/MODIFY/GENERATED/DELETE 版本链），记账零积分，几何只在歧义兜底。用户直觉的"执行前序号 → 执行后序号"就是官方方案。
- **脚本派**（用时选择器）：不记账，选完即用。
- faijs 现状是异类。本方案把它拉回「演化驱动为主 + 几何兜底（仅无演化引擎）」的正统结构。

## §2 设计

### D1 轻量观测——记账路径禁止积分（全内核）

`observeFaceGeom`（geom-key.ts:281）与 `captureFaceHint`（geom-hint.ts:113）**分家**：

- **键路径**（`observeFaceGeom` 重定义）：surfaceType + uvBounds + `surfaceNormal@(uMid,vMid)` + **anchor = `pointOnSurface@(uMid,vMid)`**（uvBounds 的 UV 中点是修剪面的确定性代表点）。不调 `surfaceCenterOfMass`、不调 `getSurfaceArea`。圆柱轴照旧 `captureCylinderFaceAxis`（geom-hint.ts:34——已是全便宜求值：2 采样点 + 原生半径 + 法向；便宜参数推导在库内已有先例）。
- **语义面**（`captureFaceHint` 保留质心）：TopoRef 的 FaceHint 快照（faceRef/selectors-to-refs/assembly/fai_drill——引用创建时 O(1) 次）、score.ts 打分、cq 选择器 `Center()`/sortFaces、entity.center、extrude/revolve/up-to/split/replica-role-table——都是 O(候选)/O(一次) 的语义用途，不是记账。

作用面（全部换轻量观测）：face-evolution.ts 的 `registerCutNewFacesByGeom` / `refreshRoleGeomKeys` / `reconcileRoleTableByGeom` / `generatedRoleValue`、roles.ts `assignRoles`（图元建表）、topo-resolve.ts 候选行观测（:303/:357）。

单面观测成本从「2 积分 + 3 便宜求值」（~170µs 实测量级）降到「4–6 个点求值/查表」（µs 级）。

### D2 键格式 v2：`face|<family>|<dir>|<anchor>|<surfId>`

- **anchor**（"在哪里"）：量化 UV 中点曲面点。量化口径不变（1µm、-0 归一）。未变面 → 同键精确幸存；同面不同修剪区域 → 不同 anchor。
- **surfId**（"在哪张面上"，**trim 不变**的解析面签名）：
  - plane：`pl(<offset>)`，offset = dot(anchor, n̂)。平面被削（slot 修剪、打孔、cut 削角）后 offset 逐字不变 → **修剪幸存匹配从「质心 ≤10µm + 面积不增」的容差启发式变成 surfId 精确匹配**。打孔场景严格优于现状（现状孔打在中部时质心漂移超容差会误判成新面；v2 同键精确幸存，与 OCCT `Modified()` 语义一致）。
  - cylinder：`cy(<axis-origin>,<axis-dir>,<radius>)`（`captureCylinderFaceAxis` + `getFaceCylinderData`，全便宜求值）。
  - cone/sphere/torus/B-spline：首版 `?`（锥/球/环的参数面 L1 尚未暴露，v2.1 扩展位）。
- area 令牌删除；`MIN_AREA` 退化面拒绝随之消失（风险 R3）。退化 uvBounds（如 brepkit ±1e6 哨兵）→ anchor 记 `?`，键退化为 family+dir 弱键（既有设计允许："缺项越多的键区分力越弱，显式多解好过假身份"）。
- 消歧 `#k` 后缀排序键 center → anchor；薄壁两面撞键照旧由消歧处理。
- 修剪幸存匹配（`nearestReshapedInput`）：同 family + 同 dir + 同 surfId + 最近 anchor 一对一；surfId=`?` 时 family+dir+anchor 距离容差兜底（R2）。
- 边键 `edge|<type>|<length>|<start>|<mid>|<end>` **不动**（`curveLength` 是便宜求值，不在禁令内）。

### D3 occt 演化驱动登记——cut/intersect 镜像 fuse 的 seam 路径

- occt 上 `registerCutNewFacesByGeom` 从 cut/intersect 路径**删除**。新面判定 = `resultHashes −`（传播后 role 覆盖的 hash）——内容 hash 差集，与 fuse 的 seam 判定（face-evolution.ts:468-469）同构、零积分。幸存/改型面由既有演化传播（`splitHashEvolutionByOrigin → mergeRoleTablesLocal`）权威归因，无需几何匹配。
- 新面逐个轻量观测 → `gen:<op>:<i>`（走 `generatedRoleValue` 路径，量级 = 新面数，不再是全量）。
- `refreshRoleGeomKeys`（occt）：hash 定向——只观测表中 hash 命中的结果面，不再全量。
- hash 透传（收编旧 P2）：`getUnionFaceHashes` 附带 A/B 两侧列表，删 :450-451 的重复 `subShapeHashes`。
- chamfer/fillet/shell/drill 历史轨的公共尾 pass（:1041）同样受益。

### D4 smlib / brepkit 降级路径：结构不动，观测换轻量

`reconcileRoleTableByGeom` 与 smlib 的 `registerCutNewFacesByGeom` 保留几何对账——没有演化可用时这是唯一正确路径。D1 之后全扫成本从 2 积分/面降到 4–6 个点求值/面（~1000x），全扫变得可接受。occt 的裸布尔降级分支（boolean.ts:241 重试路径）行为不变。

### 明确作废（相对旧提案）

- **P1 同调用去重**：冗余 pass 被 D3 直接删除，无东西可去重。
- **P4 会话 {hash→geomKey} memo**：memo 缓存的是积分结果；积分没了，重算比 memo 管理便宜。
- **P3 的中间态**（"改型+新造面 ×1 观测"仍含积分）：一步到位到 D3 的"新面 ×1 轻量观测"。

### 明确不做（维持旧提案 §4）

occt-wasm 内核侧更便宜的面积/质心（另仓另案）；惰性/消费侧驱动 role 表（op 后句柄释放的架构约束不变）；smlib hash 语义改造。

## §3 迁移与兼容

- 键格式变更的内部一致性：geomKey 生产（`observeFaceGeom`/`assignFaceGeomKeys`/`assignRoles`）与消费（resolve 两级查找 hash→geomKey、`build-naming`、记账匹配）**同 PR 全量切换**，不留新旧混读窗口。类型层强制：`FaceGeomObs` 结构变更让旧调用编译失败（R5）。
- 持久化核查（实施第一步）：全库 grep 键的序列化面（roleTableCache / dump / PartNaming 落盘路径），确认无跨进程格式依赖；若有，迁移面单列补案。
- S4a/S4b/S8 钉测试：格式断言更新，**一个不删**；resolve 三态语义测试不动。
- occt 演化路径 vs 现几何路径的 role 表 diff：逐条归因。演化把几何匹配误判"新造"的面正确归因为 modified 是**改进**，逐例确认，不要求逐字相等。

## §4 验收（同会话 A/B 纪律；跨会话计时不可比）

1. probe-naming-cost：60cut 记账增量 5.65s → **≤0.5s**（记账 ≤ 纯内核 1.71s 的 30%）。两探针脚本继续作回归基尺。
2. 重布尔负载同会话 A/B：profile 中两个积分的 71.4% 份额基本消失；端到端实测值记录进案（不预设倍数）。
3. faijs core 全量测试绿（S4a/S4b/S8 更新后）+ faijs-tests 全绿。
4. 下游建模库全量语料三态对账零回归（下游仓 CI 验证，不在本仓）。
5. stderr 零容忍 / 看门狗纪律照旧。

## §5 PR 拆分

- **PR1 = D1+D2**：全内核轻量观测 + 键 v2。自包含、独立可合：多遍 pass 还在，但每遍成本 ~1000x 降。验收 1/3。
- **PR2 = D3**：occt 演化驱动登记 + hash 透传 + hash 定向刷新。依赖 PR1。验收 1/2/3/4。
- 两个 PR 都不改变 resolve 的两级查找结构与三态语义。

## §6 风险

| # | 风险 | 缓解 |
|---|---|---|
| R1 | surfId 平面/圆柱推导在边缘面（periodic/seam/求值失败）退化 | 退化记 `?` 走兜底；语料对账统计覆盖率 |
| R2 | B-spline 面（fillet 过渡面）修剪幸存匹配变弱（anchor 漂移 > 容差） | occt 主路由 D3 演化精确归因；smlib 记录为已知限制；语料 diff 逐例归因 |
| R3 | MIN_AREA 拒绝消失，退化/噪声面获得身份 | 语料对账观察 gen 面数变化；若噪声泛滥，补 uvBounds 域面积下限（便宜求值） |
| R4 | 修剪幸存从"容差启发式"变"surfId 精确"，行为差异 | §3 diff 归因纪律；平面/圆柱严格改进（打孔场景），预期差异小 |
| R5 | 键格式变更漏改某个生产/消费点 | 同 PR 全量切换 + `FaceGeomObs` 结构变更的编译期强制 |
