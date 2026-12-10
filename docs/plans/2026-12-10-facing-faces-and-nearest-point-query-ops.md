# 朝向面查询与形状级最近点投影 op（facingFaces / projectPointOnShape）

> 2026-12-10｜状态：**方案（未实施）**
> 相关：`packages/core/src/api/face-by-selector.ts`、`packages/core/src/api/measure-query/index.ts`、`packages/core/src/api/cadquery-selectors/predicates.ts`、`packages/core/src/api/up-to.ts`、`packages/core/src/brep/engine/primitives.ts`

---

## §0 裁决背景

仓库红线（AGENTS.md）：

> 拓扑数据必须来自faijs，其他使用faijs的上层应用不准自己写拓扑；而且拓扑数据必须和显示拾取时的mesh必须一一对应。

「面枚举 + 逐面求值 + 归约」是拓扑知识。它目前散在特征层各写一遍（§1 的两个手搓现场），本方案把其中两个高频形态收编为查询 op。

## §1 缺口：两个高频查询只有组件、没有 op

### §1.1 朝向面查询：现有两条路各缺一半

「这个方向上的那张面」是特征/PMI 的高频问题。现状两条路都答不好：

| 现有面 | 语义 | 缺口 |
|---|---|---|
| `+Z` / `-Z`（DirectionSelector，`cadquery-selectors/predicates.ts:67`） | 法向对齐，容差 `DIR_TOLERANCE = 1e-4` rad ≈ **0.0057°**（`predicates.ts:21`） | 容差不可配；对斜面、拔模面、带装配容差的面一概拒绝 |
| `>Z` / 命名视图 / `faceBySelector`（`api/face-by-selector.ts:16-19`） | **质心极值**，不检查法向 | 该文件自述：「`+Z`/`-Z` 在这里只是 `>Z`/`<Z` 的别名，不做『法向必须平行』的 DirectionSelector 判定」——选出的可能是斜面 |

选择器语法按 CadQuery parity 锁死（`cadquery-selectors/grammar.ts` 的 `SYNTAX_FEATURES` 覆盖门），**不走扩语法的路**。特征 op 的入参形态已经允许直接喂引用（`ShellFaceSelector = FaceTopoRef | string`，`api/shell.ts:37`）——缺的是产出这些引用、且法向判定与容差都可用的查询 op。

仓库内已有手搓近似：`api/up-to.ts:141-167` `resolveNextFacePlane` 自己写了「`\|cos\| ≥ 0.5` + face-center projection」，JSDoc 自标 *"Approximation (documented boundary): face centers, not exact curve/surface intersection"*。

### §1.2 形状级最近点：L1 有、每面 op 有、shape 级没有

L1 `projectPointOnFace`（`brep/engine/primitives.ts:134`）的注释明说动机：*「`snap` 需要真实最近点而不是面中心」*，occt-only。op 面 `cad.projectPointOnFace(face, point)`（`api/measure-query/index.ts:211`）是**每面**版。「solid 上离点 P 最近的位置与法向」（snap / attach / 测量）要求调用方手搓：`getSubShapes` 迭代 + 逐面投影 + 取 min——每个需要它的调用方都在重写同一段面迭代。

### §1.3 公共形态

两个缺口是同一段代码的形状：**面枚举 + 逐面便宜求值 + 归约**。它是拓扑知识（怎么枚举面、法向在哪取、哪些面参与判定），不应散在特征层各写一遍。

## §2 设计

### D1 `cad.facingFaces(of, direction, toleranceDeg = 1.0): FaceTopoRef[]`

- 语义：**平面面**中，外法向与 `direction` 夹角 ≤ `toleranceDeg` 的全部面，返回 `FaceTopoRef[]`（面枚举序，稳定）。无命中返回 `[]`（列表查询不抛错）。
- 平面限定与 CadQuery `BaseDirSelector` 同口径（`predicates.ts:78-87`：direction-motivated 选择器只作用于 planar faces / linear edges）。曲面被拒不是遗漏——「朝向」对单一法向采样的曲面面没有定义，静默用 UV 中点采样冒充会误导。
- 法向取值：`uvBounds` 中点的 `surfaceNormal`（与 `captureFaceHint` 同源，`topology/naming/geom-hint.ts`）。
- 参数：`direction: Vec3` 内部归一，零向量抛错；`toleranceDeg ∈ (0, 180]`，默认 1.0。
- 返回 `FaceTopoRef`（`hint` 含 surfaceType/normal/center/area，`topology/naming/types.ts:27-35`）：
  - 直接可喂特征 op 参数（`shell.openFaces`、PMI `target`）；
  - 「最远/极值」是调用方三行归约（`hint.center` 点积取 max），不进 op 面。
- 无 role 血统（nameless）：抛 `TopoRefError` 不静默降级（红线同 `faceBySelector`，`api/face-by-selector.ts:84-89`）。
- 引擎：**中立**（`surfaceType`/`uvBounds`/`surfaceNormal` 两内核同实现——naming 层 `captureFaceHint` 已全引擎在用）。
- 落位：与 `api/face-by-selector.ts` 同族的新模块（方向驱动的面查询）。

### D2 `cad.projectPointOnShape(of, point): { location: Vec3; normal: Vec3 }`

- 语义：solid 上距 `point` 最近的位置 `location`，以及**投影点处**的法向 `normal`。
- 法向在投影点取值（`uvFromPoint` → `surfaceNormal(face, u, v)`），不是面中心法向——投影 op 的法向就该在投影处；仅对胜出面多两次便宜求值。
- 引擎：**occt-only** 平台 op（`assertEngineFor('projectPointOnShape', ['occt'])`，与 `cad.projectPointOnFace`/`cad.uvFromPoint` 同口径）。
- 无面 / 无 BREP：显式抛错（`E_PROJECTPOINTONSHAPE_NO_FACE` 族），不返回伪值。
- 落位：`api/measure-query/index.ts`。

### 明确不做

- 不扩选择器语法：CadQuery parity 锁；容差维度走 op 参数，不走新 token。
- 不做「最远朝向面」定案 op（`faceBySelector` 式单值版）：`facingFaces` + 调用方归约已覆盖，v1 不加面。
- 不做 per-face 数据批量查询（center/normal/area 列表）：`iterShapes` + measure-query 单点组合可达，暂无重复实现证据。
- `up-to.ts#resolveNextFacePlane` **评估过、不收编**：「沿方向第一个到达面」（min-t + cap filter）与「朝向面」（法向对齐）语义不同，保持自有实现。

## §3 迁移与登记

- 全新增 op，零迁移面。
- `ops-api-inventory` 登记两条（doc-sync 链首）；`api-namespace.ts` / `api/index.ts` 导出面同步；JSDoc `@name`/`@group 查询`/`@qual ok` 齐全。
- 上层应用的手搓路径不强制迁移（op 落地后由各应用按自己的收敛节奏消费）。

## §4 验收（钉测试）

- `facingFaces`：
  - box 六面：`direction=[0,0,1]`、tol 1° → 恰 1 面（顶面），hint.normal ≈ +Z；
  - 容差边界：0.5° 斜面在 tol=1 内命中、tol=0.25 外不命中；
  - 圆柱侧面被拒（PLANE 限定，曲面不冒充）；
  - 无命中 → `[]`；nameless 输入 → `TopoRefError`；
  - 中立性：occt 与 smlib/brepkit 同输入同结果。
- `projectPointOnShape`：
  - box 顶面上方点 → location 落顶面、normal ≈ +Z；
  - 角点外邻域 → location 落最近角；
  - 斜面构造用例：投影处法向 ≠ 面中心法向（钉「投影处采样」语义）；
  - 非 occt 引擎 → `E_BREP_UNSUPPORTED`；无面输入 → 显式错误。
