# 一等参考系类型 Frame：平面/坐标系碎片统一

> 2026-12-10｜状态：**方案（未实施）**——本方案是裁决请求：是否引入一等参考系类型并合一命名平面表。
> 相关：`packages/core/src/api/geom-types/planeTypes.ts`、`packages/core/src/api/geom-types/planeOps.ts`、`packages/core/src/geometry2d/bridge/plane.ts`、`packages/core/src/api/sketch-on-plane.ts`、`packages/core/src/sketch/attach.ts`、`packages/core/src/api/view/projectionPlanes.ts`

---

## §0 背景与红线

仓库红线（AGENTS.md）：

> 拓扑数据必须来自faijs，其他使用faijs的上层应用不准自己写拓扑；而且拓扑数据必须和显示拾取时的mesh必须一一对应。

「放置/参考系」是拓扑数据的载体。它目前在库内有八处平行定义、三套字段名、两张已漂移的命名平面表（§1）。本方案提议引入**一等参考系类型 `Frame`** 并收敛这些站点——让「面/边查询 → 参考系 → 草图/附着/放置」成为一条类型连贯的链，而不是每层各自的手搓结构体。

## §1 碎片清单

### §1.1 同一概念的八处定义

| # | 站点 | 类型 | 字段名 | Vec3 形态 |
|---|---|---|---|---|
| 1 | `api/geom-types/planeTypes.ts:11` | `Plane` | `origin, xDir, yDir, zDir` | 只读三元组 |
| 2 | `geometry2d/bridge/plane.ts:40` | `Plane`（**同名不同形**） | `origin, xDir, yDir, zDir` | `{x,y,z}` 对象 |
| 3 | `api/sketch-on-plane.ts:30` | `PlaneSpec` | `name?, origin?, normal?, xAxis?` | `Vec3Input`（两形态） |
| 4 | `sketch/attach.ts:18` | `Frame` | `origin, xAxis, yAxis, zAxis` | 三元组 |
| 5 | `api/geom-types/planeOps.ts:82` | `PLANES_CONFIG` | 命名平面表（12 名） | 三元组 |
| 6 | `geometry2d/bridge/plane.ts:94` | `NAMED_PLANES` | 命名平面表（9 名，**已漂移**：缺 `ZX`/`YX`/`ZY`） | `{x,y,z}` 对象 |
| 7 | `api/geom-types/planeOps.ts:41` | `createPlane`/`createNamedPlane`/`resolvePlane` | 构造器（`Result` 返回） | — |
| 8 | `geometry2d/bridge/plane.ts:77` | `makePlane`/`namedPlane` | 构造器（throw 返回，**同一 least-aligned-axis 算法第二份实现**） | — |

### §1.2 代价（已发生的）

- **同名 import 冲突**：一个文件同时需要 geom-types `Plane` 与 bridge `Plane` 时必须起别名——两个「官方」类型不能同场出现。
- **表漂移是事实不是假设**：两张命名平面表一个 12 名一个 9 名（§1.1 #5/#6）。值今天恰好一致，靠的是人肉同步。
- **算法复制**：`createPlane` 与 `makePlane` 各自实现了 gp_Ax3 的 least-aligned-axis 推导（`planeOps.ts:52-66` 与 `bridge/plane.ts:84-88`）。
- **字段名三套**：`xDir`（#1/#2）、`xAxis`（#3/#4）、`normal`（#3）——写跨层代码时每个边界都要一次心算映射。

## §2 设计

### D1 一等类型 `Frame`

```ts
/** 正交右手参考系：原点 + 三个单位轴。2D (x,y) → `origin + x·xDir + y·yDir`。 */
export interface Frame {
  readonly origin: Vec3   // geom-types Vec3（只读三元组，.fai.js 字面量同形）
  readonly xDir: Vec3
  readonly yDir: Vec3
  readonly zDir: Vec3
}
```

- 落位：`api/geom-types`（第一方纯类型之家，`Plane` 已在此）。
- 字段名取 `xDir/yDir/zDir`（八站点中的多数派，#1/#2/#5/#6）。
- `Plane`（geom-types 形）降级为 `export type Plane = Frame` 别名——公开面不 break，内部逐步换名。
- bridge `Plane`（`{x,y,z}` 对象形）保留为**内部桥接形态**，经既有 `toVec3` 在边界归一；它的公开出现面（`lift-on-plane` 的类型引用）改引 `Frame`。

### D2 命名平面单表

- `api/geom-types` 一张 `NAMED_FRAMES: Record<PlaneName, {xDir, normal}>`（以现 `PLANES_CONFIG` 12 名为基准）。
- bridge `NAMED_PLANES` 删除，`namedPlane` 委托 `createNamedPlane` 后转桥接形态。
- 约定**显式文档化**（今天的隐式约定）：`top/bottom = ±Y`、`front/back = ±Z`（CadQuery 命名视图口径，与 `cadquery-selectors/grammar.ts:65` 的 `NAMED_VIEW` 一致）。bridge 表缺的 `ZX/YX/ZY` 随合一补齐。

### D3 构造器合一

- `createPlane`/`createNamedPlane`/`resolvePlane` 是唯一构造器（least-aligned-axis 算法一份）。
- bridge `makePlane`/`namedPlane` 变薄委托（保持 throw 语义与 `{x,y,z}` 返回形态，签名不动）。
- 补 `frameFromPoints(a, b, c): Frame`（三点定面；attach `threePoints` 模式与草图场景共用）与 `frameMatrix(f): Mat4`（列主序 4×4，放 place/attach 消费矩阵的路径）。

### D4 站点收编

| 站点 | 收编 |
|---|---|
| `PlaneSpec`（sketch-on-plane） | `plane` 参数 widen：`PlaneSpec \| Frame \| PlaneName`；`resolvePlane`（sketch-on-plane.ts:70）归一到 `Frame` |
| `sketch/attach.ts` `Frame` | 删除本地定义，字段改名对齐（`xAxis→xDir` 等，同文件内机械替换） |
| `PlaneConfig`（view） | **不并入**（§2 D5） |

### D5 明确不并（避免过度统一）

- **`api/view/projectionPlanes.ts` 不并入**：`dir` 是**相机视线方向**，不是平面法向——`front` 视图沿 −Y 看、`front` 命名平面法向 +Z，两个概念两种约定，各有物理含义。保持独立、相互文档引用。
- **cadquery-selectors 的 `NAMED_VIEW` 表不动**：CadQuery parity 锁（selector-parity 覆盖门）；它与 D2 表值本就一致。
- **assembly `EntityRef` 不并入**：那是实体引用（TopoRef/快照），不是坐标系。
- **不引入 `Placement`/transform 类型**：`Mat4` 已有；`Frame` 是纯几何参考系，不带缩放/平移语义。

## §3 迁移

1. **类型先行（零行为变更）**：`api/geom-types` 加 `Frame` + `Plane = Frame` 别名 + 单表；全库 typecheck 绿。
2. **站点逐换**：bridge 表委托 → attach 字段对齐 → `PlaneSpec` widen。每步独立可回滚，公开导出面只 widen 不 break。
3. **钉测试先落**：命名平面 12 名 × 六轴值逐项钉（防再漂移）；`frameMatrix` 与 `makePlane` 的一致性；`PlaneSpec` 三形态归一。

## §4 验收

- 全库 grep：命名平面表定义仅 `api/geom-types` 一处；`interface Plane` 定义仅一处（bridge 形为内部形态，不进公开导出）。
- 同文件 import geom-types 与 geometry2d 平面类型不再需要别名。
- `createNamedPlane('top').normal === [0,1,0]`、`('front').normal === [0,0,1]` 钉值；bridge `namedPlane('ZX')` 不再抛错（补齐漂移名）。
- `sketchOnPlane` 接受 `Frame` 直入；attach 模式产物类型即 `Frame`。
