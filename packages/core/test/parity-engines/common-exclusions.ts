/**
 * common-exclusions — `CAD_KERNEL_MAP` 中 `kernel: 'common'` 但未进入双引擎几何对拍矩阵的
 * 成员显式分类台账（P2-2 验收口径）。
 *
 * 口径（2026-12-25）：
 * - `common-ops.test.ts` 的 `COVERED_OPS`（42 个）是**实体几何对拍**覆盖集；
 * - 其余 common 成员不再以「约 104 个未覆盖」挂账，而是按类别逐名登记在本文件，
 *   由 `common-ops.test.ts` 的守卫断言：`COVERED_OPS ∪ EXCLUSIONS = CAD_KERNEL_MAP`
 *   的全部 common 成员（不重、不漏、无过期项）。
 *
 * 分类不是「永久豁免」：`query-measurement` / `sketch-2d` 等若未来扩展
 * `runScriptOnEngine` 支持标量/2D 输出，可从对应类别移入几何对拍矩阵。
 */

/** 未进入几何对拍矩阵的 common 成员类别。 */
export type CommonExclusionCategory =
  | 'deprecated'
  | 'partial-ops'
  | 'query-measurement'
  | 'sketch-2d'
  | 'pmi-annotation'
  | 'assembly-kinematics'
  | 'io-conversion'
  | 'host-structure'

/** 各类别的验收口径说明。 */
export const COMMON_EXCLUSION_REASONS: Readonly<Record<CommonExclusionCategory, string>> = Object.freeze({
  deprecated: '已废弃 API（实施记录 §23 口径：deprecated 一律不参与双引擎对拍），由正式入口覆盖',
  'partial-ops': 'partial op（smlib 部分支持）：由 partial-ops.test.ts 与 partial-classifier.test.ts 输入子空间语料独立覆盖，不进入常规实体对拍矩阵',
  'query-measurement': '返回标量/坐标/包围盒/拓扑查询或纯数据（不进 brepSolids）；对拍需另扩展 helper 支持标量/2D 输出',
  'sketch-2d': '草图/曲线/线框/2D 轮廓构造，输出 Sketch / Wire / Edge / 轮廓数据而非 B-rep 实体',
  'pmi-annotation': 'PMI 注记数据与文本格式化（无实体产物），由 PMI 专项测试覆盖',
  'assembly-kinematics': '装配/机构运动学/装配 placement 求解（纯数据或需多零件上下文，不是单实体几何 op）',
  'io-conversion': '导入导出/网格转换/视图投影/资源加载（文件、文本、SVG、STEP 输出，不是实体）',
  'host-structure': '画布结构/全局配置开关/维护或特殊加工 op（语义不属于通用实体对拍语料，由各自专项测试覆盖）',
})

/** 每个未覆盖成员的显式分类（类别 → 成员名列表；列表内名字必须在 CAD_KERNEL_MAP 中真实存在）。 */
export const COMMON_EXCLUSIONS: Readonly<Record<CommonExclusionCategory, readonly string[]>> = Object.freeze({
  deprecated: [
    'copy', 'dxfExtrude', 'fai_drill', 'fai_extrude', 'fai_split',
    'rotate_euler', 'scale3d', 'svgExtrude', 'text',
  ],
  'partial-ops': ['chamfer'],
  'query-measurement': [
    'area', 'bboxCenter', 'bboxMax', 'bboxMin', 'booleanDiagnose', 'bounds3D',
    'centerOfMass', 'checkProfile', 'checkShape', 'checkSymmetry', 'childShapes',
    'compareSections', 'edgeCount', 'edgeDetails', 'edgeOn', 'edgeRef', 'edges',
    'evolution', 'explainSelection', 'explainSelector', 'faceBySelector', 'faceCount',
    'faceDetails', 'faceFrame', 'faceNormal', 'faceOn', 'faceRef', 'faces',
    'history', 'inspectMassProps', 'isInside', 'isSameShape', 'isSolid', 'isValid',
    'length', 'lineage', 'planeFrame', 'sectionByPlane', 'sections', 'sectionsToJson',
    'shapeInfo', 'shapeType', 'validateSolid', 'vertexCount', 'vertices', 'volume',
    'volumeCenterOfMass',
  ],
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
    'fai_drill_tapper', 'fixShape', 'group', 'healSolid', 'setBooleanOperandValidation',
    'setUnits',
  ],
})