# naming 几何键记账的重复观测消除（occt 演化驱动 + 会话级 geomKey memo）

> 2026-12-07｜状态：**已被取代**——见 `2026-12-07-naming-accounting-lightweight.md`（裁决：记账路径禁止曲面积分，occt 不为 smlib 买单；本文件的 P1/P4 作废、P2 收编、P3 重设计）。证据基线（§2）仍有效。
> 相关：`packages/core/src/brep/face-evolution.ts`（`booleanWithRoleTable` / `registerCutNewFacesByGeom` / `refreshRoleGeomKeys`）、`packages/core/src/topology/naming/geom-key.ts`（`observeFaceGeom` / `assignFaceGeomKeys`）、`packages/core/src/topology/naming/geom-hint.ts`（`captureFaceHint`）
> 证据脚本：`packages/core/scripts/probe-naming-cost.ts`、`packages/core/scripts/probe-hash-stability.ts`（随本提案进仓，均为只读探针）
> 背景系列：S4a（`2026-12-04-selector-geom-identity.md`）面几何键、S4b `refreshRoleGeomKeys`、S8 `registerCutNewFacesByGeom`

---

## §1 背景动机

布尔后 role 表的几何键记账（S4a/S4b/S8）让每个 cut/intersect/fuse 都做**全量面观测**：`observeFaceGeom` 对每个面跑两个昂贵 OCCT 面积分（`surfaceCenterOfMass` + `getSurfaceArea`，另有 `surfaceNormal`/`uvBounds`）。观测次数随「顺序布尔数 × 当前面数」增长——**对结果面数二次增长**，重布尔模型（几十次 cut 作用在不断长面的实体上）被记账号吃掉数倍于内核本身的执行时间。

## §2 证据基线（2026-12-07 实测，本机）

### §2.1 探针量化（`probe-naming-cost.ts`）

同一几何（基体 + 网格盲孔顺序 cut），只换记账路径：

| 规模 | A `cutWithHistoryBrep`（纯内核） | B `booleanWithRoleTable`（含记账） | 记账增量 |
|---|---|---|---|
| 30 cut，终态 156 面 | 0.71s（24ms/op） | 1.53s（51ms/op） | 0.82s（**2.2x**） |
| 60 cut，终态 306 面 | 1.71s（29ms/op） | 7.36s（123ms/op） | 5.65s（**4.3x**） |

模型翻倍，记账增量 ×6.9——二次增长实证。profile（`--cpu-prof`）进一步定位（重布尔工作负载，总 386s 采样）：JS 侧仅 ~4.5s，**98.8% 在 occt-wasm**；其中 `surfaceCenterOfMass` 138s + `getSurfaceArea` 138s（合计 71%），调用方按耗时排序：`registerCutNewFacesByGeom` 174s → `refreshRoleGeomKeys` 93s → `captureFaceHint`（两者共用）。

### §2.2 重复工作清单（源码锚点）

一次 `booleanWithRoleTable('cut', …)` 的观测遍数：

| # | 位置 | 观测对象 | 性质 |
|---|---|---|---|
| 1 | `registerCutNewFacesByGeom`（face-evolution.ts:531-534） | 结果全部面 | 首遍 |
| 2 | 同上（:533） | 输入 a + b 全部面 | **跨 op 重复**：幸存面每次布尔都被重新观测 |
| 3 | `refreshRoleGeomKeys`（face-evolution.ts:1234） | 结果全部面 | **同一次调用内重复**：#1 刚观测过同一批句柄 |
| 4 | `getUnionFaceHashes`（:441）之后 :450-451 再调 `getFaceHashes(a)`/`getFaceHashes(b)` | hash 列表 | 纯重复（wasm 调用，小额） |

### §2.3 前置探针（`probe-hash-stability.ts`）

`subShapeHashes` 在**平移（Location 变化）后全部改变**（实测 before/after 六面 hash 零重合）。⇒ hash 与几何一一对应（同一 hash ⇒ 同一几何+同一位置），{hash → geomKey} 记忆化不会命中陈旧键；这也是既有 role 表以 hash 为身份的同一假设，**不引入新风险**。

## §3 逐项提案

### P1 同调用内去重观测（低风险，先行）

**现状**：#1 与 #3 在同一次布尔里对同一批结果面句柄各跑一遍 `observeFaceGeom`。
**改法**：`booleanWithRoleTable` 把 `registerCutNewFacesByGeom` 已算好的结果面观察/键（或 hash→key 映射）传给 `refreshRoleGeomKeys`，删除第二遍。
**风险**：无语义变化（同一批句柄、同一批函数）；`directEditWithRoleTable`/`drillBrepWithRoleTable` 同构改。
**收益评级**：记账成本约 **−25%**（省 4 遍中的 1 遍）。

### P2 hash 列表透传（平凡）

**改法**：`getUnionFaceHashes` 返回值附带 A/B 两侧列表（或调用点改调两次 `getFaceHashes` 后自行求并），删除 :450-451 的重复 `subShapeHashes`。
**收益评级**：小额（wasm 调用 ×2/op），顺手做。

### P3 occt 演化驱动的增量 geomKey（中风险，主菜）

**现状**：occt 已有**权威**面演化（`splitHashEvolutionByOrigin` 的 modified/deleted），但 `registerCutNewFacesByGeom` 无视它，按几何全量重推「三类命运」——因为该函数同时服务 smlib（其 hash 跨 op 必变，演化不可用）。occt 用户为此支付了 smlib 兼容的成本。
**改法**（kernel-conditional）：
- **occt 路径**：按权威演化分类——幸存面（hash 原样出现在结果）→ geomKey 沿用 memo（P4）；改型面（modified 输出）→ 只观测这些面；新造面（不被演化覆盖）→ 观测并登记 `gen:<op>:<i>`。输入面（a+b）全量观测消失——幸存面的键由 memo 命中。
- **smlib 路径**：保留现几何全量路径不动。
**风险**：① occt 路径的 role 表内容必须与现路径**逐字相等**（改型幸存的几何匹配 vs 权威演化可能在边缘 case 不同）——用 equality 钉测试锁住（同一模型两条路径产出表 equal；不等的 case 必须逐一归因并单独裁决）；② S8 钉测试不删。
**收益评级**：occt 记账成本 **−70%~90%**（观测从「全部面 ×4」降到「改型+新造面 ×1」），重布尔模型端到端 −60%+（按 §2.1 外推）。

### P4 会话级 {hash → geomKey} memo（P3 的依赖件）

**改法**：runtime 会话内维护 `{face hash → geomKey}` 映射（首次观测时写入；occt 上 hash 含 Location，见 §2.3）；上限 + LRU 淘汰（防长会话膨胀，建议 1e4 条量级）；miss 回退现算，**正确性不依赖 memo**。
**风险**：内存上限是策略问题不是正确性问题。
**收益评级**：P3 的使能件（幸存面零观测）；单独无 P3 时收益有限。

## §4 明确不做

- **occt-wasm 内核侧更便宜的面积/质心**（如三角网近似积分）——另仓（occt-wasm）另案，本提案只消重复。
- **惰性/消费侧驱动的 role 表**（选择器不读就不建）——op 后面句柄已释放，无法事后重算；架构级改动，且收益大半被 P3 覆盖。
- **smlib 路径优化**——hash 语义（`ordinalHash`）所限，保留几何全量路径。
- **`projectPointOnFace` / `meshShape`**（profile 中分别 ~10%/5%）——非记账路径，另行归因。

## §5 落地顺序与验收

1. **P1+P2 一次 PR**（纯内部等价）：probe-naming-cost 复测记账增量降 ~25%；core 全量测试绿。
2. **P3+P4 一次 PR**：equality 钉测试先行（occt 演化路径 vs 现几何路径 role 表逐字相等）；probe-naming-cost 60 cut 用例验收：**记账增量（B−A）从 5.65s 降到 ≤1.7s（−70%）**；core 全量测试绿（S4a/S4b/S8 钉测试一个不删）。
3. 计时纪律：**验收只认同会话 A/B**（本机实测同一代码跨会话墙钟差可达 1.6x，见 §2.1 附注）；两探针脚本进仓作回归基尺。

## §6 历史参考

- S4a（2026-12-04 `selector-geom-identity`）：引入面几何键（`face|family|dir|center|area`）作为跨内核身份。
- S4b：`refreshRoleGeomKeys` 按结果现场刷新键——本提案 P1/P3 不改刷新语义，只把「全量重算」变「增量维护」。
- S8：`registerCutNewFacesByGeom` 的几何判定为 smlib 而设计——本提案 P3 让 occt 走自己的权威演化，smlib 原样保留。
