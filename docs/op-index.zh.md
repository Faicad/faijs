# op 意图索引（我要做什么 → 用哪个 op）

[English](op-index.md) | 中文

> 先在这里找意图，再去 `ops-api-inventory.zh.md` 看完整签名、参数与错误码。本索引只解决一件事：**不知道有这个能力**——190 KB 的清单按 op 名排序，适合查、不适合找。

## 1 造基元

| 我要做… | op |
|:--|:--|
| 长方体 / 立方体 | `box` |
| 球 / 椭球 | `sphere` · `ellipsoid` |
| 圆柱 / 圆环体 | `cylinder` · `torus` |
| 圆锥 / 楔形 | `cone` · `wedge` |
| 螺旋（螺纹基底 / 弹簧） | `helix` · `screw` |
| 螺纹孔 | `thread` · `punchHole` |

## 2 布尔与切除

| 我要做… | op |
|:--|:--|
| 加料 / 合并 | `union` · `fuse` · `boolean`（`'union'`） |
| 减料 / 多刀一次切 | `subtract` · `cut`（链式，逐刀都生效） |
| 求交（链式） | `intersect` |
| 一组刀体「都切到的区域」 | `boolean(args, tools, 'intersect')` —— tools **成组**参与 |
| 按平面切两半 | `splitByPlane` |
| 打孔 / 沉台 / 凸台 | `drill` · `pocket` · `boss` |
| 抽壳 / 局部加厚 | `shell` · `thicken` |
| 半边空间裁切 | `halfSpace` |

## 3 剖面与测量

| 我要做… | op |
|:--|:--|
| 截面曲线（投影 / 出图） | `sectionByPlane` |
| 截面面积 | `sectionByPlane` · `area` |
| 体积 / 表面积 / 边长 | `volume` · `area` · `length` |
| 包围盒 / 质心 | `bboxMin` · `bboxMax` · `bboxCenter` · `centerOfMass` |
| 惯量 / 质量属性 | `inertia` · `inspectMassProps` · `volumeCenterOfMass` |
| 面数 / 边数 / 顶点数 / 类型 | `faceCount` · `edgeCount` · `vertexCount` · `shapeType` |
| 两个件差多少（对拍） | `boolean`（双向求 `'intersect'` 再比体积） |

- `sectionByPlane` 缺省给 1D 交线；要**面**（能直接量面积）加 `{ as: 'faces' }`，再 `cad.area`。
- 逐变量的尺寸 / 体积摘要不必自己写测量调用：`executeScript({ measure: true })` 的 `measurements`（逐变量快照）与 CLI 的名册行就够。

## 4 阵列与重复

| 我要做… | op |
|:--|:--|
| 环形阵列 | `circularPattern` —— 位置签名 `(shape, axis, count, angleStep?)`，角度**度**制 |
| 线性阵列 | `linearPattern` —— `(shape, direction, count, spacing)` |
| 矩形（栅格）阵列 | `rectangularPattern` · `gridPattern` |

## 5 变换与定位

| 我要做… | op |
|:--|:--|
| 平移 / 旋转 / 缩放 | `translate` · `rotate` · `rotate_euler` · `scale` · `scale3d` |
| 矩阵 / 位姿装配 | `applyMatrix` · `place` · `locate` |
| 镜像 | `mirror` · `mirrorJoin` |
| 对齐 / 克隆 / 复制 | `alignTo` · `clone` · `copy` |

## 6 特征与曲面

| 我要做… | op |
|:--|:--|
| 倒角 / 圆角（含变半径） | `chamfer` · `fillet` · `filletVariable` |
| 拉伸 / 旋转 / 扫掠 / 放样 | `extrude` · `revolve`（角度**度**制，缺省 360）· `sweep` · `loft` |
| 复杂拉伸（带锥度 / 扭转） | `complexExtrude` · `twistExtrude` · `draftPrism` |
| 曲面补面 / 缝合 | `surface` · `sew` · `sewAndSolidify` · `nonPlanarFace` |
| 偏置 / 加厚曲面 | `offset` · `offset2d` |
| 去特征 / 简化 | `defeature` · `simplify` · `unifySameDomain` |

## 7 草图

| 我要做… | op |
|:--|:--|
| 在平面 / 面上开草图 | `sketchOnPlane` · `sketchOnFace` · `sketchOnSurface` |
| 新建草图 / 画弧 / 写文字 | `createSketch` · `circleArc` · `tangentArc` · `text` |
| 从线框成面 | `faceFromWire` · `wireFromEdges` |

## 8 导入导出

| 我要做… | op |
|:--|:--|
| 读 STEP / BREP / DXF / SVG | `load` · `import_step` · `import_brep` · `dxfExtrude` · `svgExtrude` |
| 写 STEP / STL / 3MF / BREP | `exportStep` · `exportStl` · `export3mf` · `exportBrep` |
| 出图（PNG / SVG / 投影） | `toPNG` · `toSVG` · `projectView` · `projectSheet` |

## 9 装配与校验

| 我要做… | op |
|:--|:--|
| 装配 / 分组 / 机构自由度 | `assembly` · `group` · `mechanismDOF` · `inverseKinematics` · `jointTrajectory` |
| 校验 / 修复 | `validateSolid` · `isValid` · `heal` · `fixShape` |
| 拓扑查询（面 / 边 / 点） | `shapeInfo` · `iterShapes` · `subShapeCount` · `faceDetails` |

## 10 查不到怎么办

1. 在 `ops-api-inventory.zh.md` 里搜关键词（`rg "截面" docs/`）；
2. 仍没有 → 大概率是**档位缺口**，值得提 issue：这不是「你没找到」，而是「确实没有」。
