/**
 * common-exclusions — `CAD_KERNEL_MAP` 中 `kernel: 'common'` 但未进入双引擎对拍矩阵的
 * 成员显式分类台账（P2-2 验收口径）。
 *
 * 口径（2026-12-26）：
 * - 双引擎对拍覆盖集分两份：
 *   1. `common-ops.test.ts` 的 `COVERED_OPS`（42 个）—— 实体几何对拍（volume / area / centroid / bbox / 拓扑计数）；
 *   2. `query-parity.test.ts` 的 `QUERY_COVERED_OPS`（47 个）—— query / measurement 标量级对拍
 *      （`runScriptOnEngine(engine, script, null)` 读 `values.v`；逐项标注一致 / 表示差异 / 引擎能力差异）。
 * - 其余 common 成员按类别逐名登记在本文件，由 `common-ops.test.ts` 的守卫断言：
 *   `COVERED_OPS ∪ QUERY_COVERED_OPS ∪ EXCLUSIONS = CAD_KERNEL_MAP` 的全部 common 成员
 *   （不重、不漏、无过期项）。
 *
 * 分类不是「永久豁免」：`sketch-2d` 等若未来扩展标量/2D 输出对拍，可从对应类别移入对拍矩阵。
 */

/** 未进入对拍矩阵的 common 成员类别。 */
export type CommonExclusionCategory =
  | 'deprecated'
  | 'partial-ops'
  | 'sketch-2d'
  | 'pmi-annotation'
  | 'assembly-kinematics'
  | 'io-conversion'
  | 'host-structure'
  | 'scalar-count-queries'
  | 'topology-entity-selection'

/** 各类别的验收口径说明。 */
export const COMMON_EXCLUSION_REASONS: Readonly<Record<CommonExclusionCategory, string>> = Object.freeze({
  deprecated: '已废弃 API（实施记录 §23 口径：deprecated 一律不参与双引擎对拍），由正式入口覆盖',
  'partial-ops': 'partial op（smlib 部分支持）：由 partial-ops.test.ts 与 partial-classifier.test.ts 输入子空间语料独立覆盖，不进入常规实体对拍矩阵',
  'sketch-2d': '草图/曲线/线框/2D 轮廓构造，输出 Sketch / Wire / Edge / 轮廓数据而非 B-rep 实体',
  'pmi-annotation': 'PMI 注记数据与文本格式化（无实体产物），由 PMI 专项测试覆盖',
  'assembly-kinematics': '装配/机构运动学/装配 placement 求解（纯数据或需多零件上下文，不是单实体几何 op）',
  'io-conversion': '导入导出/网格转换/视图投影/资源加载（文件、文本、SVG、STEP 输出，不是实体）',
  'host-structure': '画布结构/全局配置开关/维护或特殊加工 op（语义不属于通用实体对拍语料，由各自专项测试覆盖）',
  'scalar-count-queries': '拓扑子形状计数查询（edgeN/faceN/vertexN，标量计数），由 subshape 专项测试覆盖',
  'topology-entity-selection': '当前态实体选择/关系与新生实体集合（返回 EntityRef/Selection 而非实体或标量），由 topology-entity 与 topology-evolution 专项测试覆盖',
})

/** 每个未覆盖成员的显式分类（类别 → 成员名列表；列表内名字必须在 CAD_KERNEL_MAP 中真实存在）。 */
export const COMMON_EXCLUSIONS: Readonly<Record<CommonExclusionCategory, readonly string[]>> = Object.freeze({
  deprecated: [
    'copy', 'dxfExtrude', 'fai_drill', 'fai_extrude', 'fai_split',
    'svgExtrude', 'text',
  ],
  'partial-ops': ['chamfer'],
  'sketch-2d': [
    'approximateEdge', 'approximateFace', 'bandProfiles', 'beginSketch', 'circleArc',
    'ellipseArc', 'ellipseEdge', 'faceFromWire', 'formatBandProfilesSummary', 'helix',
    'profileFromRings', 'segLine', 'sketch', 'sketchOnFace', 'sketchOnPlane',
    'sliceBandProfiles', 'slotSegments', 'tangentArc', 'wireOn',
  ],
  'pmi-annotation': [
    'formatGeneralNote', 'formatThreadHole', 'pmiDatums', 'pmiGeneralNotes',
    'pmiGeneralSurfaceTextures', 'pmiItems', 'pmiLocalSurfaceTextures', 'pmiOn',
    'pmiThreads',
  ],
  'assembly-kinematics': [
    'assembly', 'inverseKinematics', 'jointTrajectory', 'mechanismDOF', 'stepPlacements',
  ],
  'io-conversion': [
    'asset', 'export3mf', 'exportStep', 'exportStepInfo', 'exportStl', 'fromMesh',
    'importStep', 'import_step', 'load', 'projectSheet', 'projectView', 'viewCamera',
  ],
  'host-structure': [
    'exportTopoKey', 'fai_drill_tapper', 'fixShape', 'group', 'healSolid', 'importTopoKey',
    'setBooleanOperandValidation', 'setUnits', 'topo',
  ],
  'scalar-count-queries': ['edgeN', 'faceN', 'vertexN'],
  'topology-entity-selection': ['created', 'face', 'select', 'sharedEdge', 'sharedEdges', 'vertex'],
})