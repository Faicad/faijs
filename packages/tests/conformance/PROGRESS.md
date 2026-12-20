# faijs core conformance 进度表

- 生成时间: 2026-12-20T11:44:42.150Z
- faijs 版本: 0.51.2
- 运行器: `packages/tests/conformance/run-core.mjs`（occt-wasm BREP + manifold mesh ports + assetsDir + 默认字体）
- 口径: 通过 = 用例执行成功（无 failedAt / 无抛出），负向语法用例 = 被拒绝且诊断码符合语言契约（`docs/language-design.md` §2）；**gap 只是暂时的、必须解决的待办，不是合法终态**

## 总览

| 集合 | 总数 | 已通过 | 失败 | 暂时 gap |
| --- | --- | --- | --- | --- |
| ops (204 API 最小案例) | 204 | 204 | 0 | 0 |
| syntax (语法特性正/负向) | 85 | 70 | 15 | 0 |
| 合计 | 289 | 274 | 15 | 0 |

## ops 失败 / 暂时 gap（0）

无。204 个符号的最小案例全部通过。

## syntax 失败 / 暂时 gap（15）

| 用例 | 特性 | 期望 | 状态 | 诊断 |
| --- | --- | --- | --- | --- |
| syntax/neg-alias-conflict | conflicting pattern mode aliases rejected | 拒绝 E_ARGS_CONFLICT | 失败 | expected E_ARGS_CONFLICT but got E_PATTERN_MODE — [pattern] E_PATTERN_MODE [faijs/op] pattern: E_PATTERN_MODE: E_PATTERN_MODE: pattern mode alias conflict: linear vs circular — use one of mode/kind/type only |
| syntax/neg-break-stmt | break rejected | 拒绝 E_CONTROL_FLOW | 失败 | expected E_CONTROL_FLOW but got E_SYNTAX — E_SYNTAX [parser] line 1: SyntaxError: Unsyntactic break |
| syntax/neg-call-local-fn-in-body | calling a local function inside a function body rejected | 拒绝 E_STATEMENT | 失败 | expected rejection (E_STATEMENT) but script was accepted |
| syntax/neg-continue-stmt | continue rejected | 拒绝 E_CONTROL_FLOW | 失败 | expected E_CONTROL_FLOW but got E_SYNTAX — E_SYNTAX [parser] line 1: SyntaxError: Unsyntactic continue |
| syntax/neg-duplicate-function-name | duplicate function names rejected | 拒绝 E_STATEMENT | 失败 | expected rejection (E_STATEMENT) but script was accepted |
| syntax/neg-dynamic-import | dynamic import() rejected | 拒绝 E_IMPORT | 失败 | expected E_IMPORT but got E_SECURITY\|SEC_SYNTAX — E_SECURITY [parser] line 1: [security] dangerous syntax: ImportExpression |
| syntax/neg-eval-call | eval rejected | 拒绝 E_SYNTAX | 失败 | expected E_SYNTAX but got E_SECURITY\|SEC_IDENT — E_SECURITY [parser] line 1: [security] SEC_IDENT line 1: "eval" is not allowed |
| syntax/neg-import-in-function | import inside function body rejected | 拒绝 E_IMPORT | 失败 | expected E_IMPORT but got E_SYNTAX — E_SYNTAX [parser] line 2: SyntaxError: 'import' and 'export' may only appear at the top level (2:2) |
| syntax/neg-import-unregistered-module | import of an unregistered namespace rejected | 拒绝 (任意诊断) | 失败 | expected rejection (any diagnostic) but script was accepted |
| syntax/neg-new-expr | new expression rejected | 拒绝 E_SYNTAX | 失败 | expected rejection (E_SYNTAX) but script was accepted |
| syntax/neg-new-function | new Function rejected | 拒绝 E_SYNTAX | 失败 | expected E_SYNTAX but got E_SECURITY\|SEC_IDENT — E_SECURITY [parser] line 1: [security] SEC_IDENT line 1: "Function" is not allowed |
| syntax/neg-unknown-arg-key-box | undeclared option key on cad.box rejected | 拒绝 E_ARGS_UNKNOWN_KEY | 失败 | expected rejection (E_ARGS_UNKNOWN_KEY) but script was accepted |
| syntax/neg-unknown-arg-key-pattern | undeclared option key on linear pattern rejected | 拒绝 E_ARGS_UNKNOWN_KEY | 失败 | expected rejection (E_ARGS_UNKNOWN_KEY) but script was accepted |
| syntax/neg-unknown-local-fn | unknown local function name rejected | 拒绝 E_REFERENCE | 失败 | expected E_REFERENCE but got E_SECURITY\|SEC_FREE_IDENT — E_SECURITY [parser] line 1: [security] SEC_FREE_IDENT line 1: unknown identifier "noSuchFn" (not declared, not a known namespace) |
| syntax/pos-spread-array-literal-args | spread of array literal in positional args folds | 接受并执行 | 失败 | E_VALUE [parser] line 1: cannot statically evaluate spread in arguments (must reference an array param or literal) |

## syntax 通过明细（70）

| 用例 | 类型 | 特性 | 契约出处 |
| --- | --- | --- | --- |
| syntax/neg-alias-unknown-value | 负向 | unknown pattern mode value rejected | docs/language-design.md §2.5 (unknown value is an error naming the legal set) |
| syntax/neg-class-declaration | 负向 | class declaration rejected (security red line) | docs/language-design.md §2.3 |
| syntax/neg-const-reassign | 负向 | re-assignment must be a cad.op() call | docs/language-design.md §2.3 |
| syntax/neg-do-while | 负向 | do-while loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-export-declaration | 负向 | export declaration rejected | docs/language-design.md §2.1 forbidden (E_SYNTAX) |
| syntax/neg-export-default-non-fn | 负向 | export default non-function rejected | docs/language-design.md §2.1 forbidden (E_SYNTAX) |
| syntax/neg-for-in | 负向 | for-in loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-for-loop | 负向 | for loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-for-of | 负向 | for-of loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-free-ident | 负向 | undeclared identifier outside safe globals rejected | docs/language-design.md §2.7 (SEC_FREE_IDENT) |
| syntax/neg-function-destructure-params | 负向 | destructured function params rejected (plain identifiers only) | docs/language-design.md §2.3 |
| syntax/neg-import-non-contiguous | 负向 | non-contiguous top-level imports rejected | docs/language-design.md §2.1 forbidden (E_IMPORT) |
| syntax/neg-labeled-stmt | 负向 | labeled statement rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-reserved-assign | 负向 | assignment to reserved unit name rejected | docs/language-design.md §2.7 (SEC_RESERVED_ASSIGN) |
| syntax/neg-reserved-declare | 负向 | declaration shadowing reserved unit name rejected | docs/language-design.md §2.7 (SEC_RESERVED_ASSIGN) |
| syntax/neg-switch | 负向 | switch statement rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-throw | 负向 | throw statement rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-try-catch | 负向 | try/catch rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-try-finally | 负向 | try/finally rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-while | 负向 | while loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) |
| syntax/neg-with-statement | 负向 | with statement rejected | docs/language-design.md §2.3 |
| syntax/pos-alias-pattern-kind | 正向 | pattern alias kind accepted | docs/language-design.md §2.5 |
| syntax/pos-alias-pattern-type | 正向 | pattern alias type accepted | docs/language-design.md §2.5 |
| syntax/pos-arg-fold-expr | 正向 | foldable binary expressions in positional args | docs/language-design.md §2.1 / §2.5 |
| syntax/pos-array-index-read | 正向 | array literal with index access in args | docs/language-design.md §2.4 |
| syntax/pos-assigned-member-call | 正向 | assigned member method call on shape | docs/language-design.md §2.1 / §2.3 |
| syntax/pos-await-in-export-default | 正向 | await inside export default async container | docs/language-design.md §2.1 / §2.2 |
| syntax/pos-await-stripped | 正向 | optional await on statement call is stripped | docs/language-design.md §2.1 |
| syntax/pos-builtin-degree-converter | 正向 | DEGREE built-in converts degrees to radians | docs/language-design.md §2.7 |
| syntax/pos-chained-shape-method | 正向 | chained shape method: cad.box().fillet() | docs/language-design.md §2.3 |
| syntax/pos-chained-sketch-builder | 正向 | chained sketch builder: beginSketch().rect().extrude() | docs/language-design.md §2.3 |
| syntax/pos-comments | 正向 | line and block comments | docs/language-design.md §2.2 / §2.3 |
| syntax/pos-const-destructure-op | 正向 | const { k } = cad.op() destructuring | docs/language-design.md §2.3 |
| syntax/pos-container-api-version-header | 正向 | // apiVersion: 1 header | docs/language-design.md §2.2 |
| syntax/pos-container-export-default | 正向 | export default async (cad) => { … } container | docs/language-design.md §2.2 |
| syntax/pos-data-arrow-in-args | 正向 | pure data arrow inside comprehension expression | docs/language-design.md §2.1 (map/filter/flatMap) |
| syntax/pos-function-def-call | 正向 | top-level function definition called from top level | docs/language-design.md §2.1 / §2.3 |
| syntax/pos-function-destructure-return | 正向 | destructuring const from local function return object | docs/language-design.md §2.3 |
| syntax/pos-function-if-else-body | 正向 | if/else inside function body | docs/language-design.md §2.1 / §2.3 |
| syntax/pos-function-local-let-const-var | 正向 | local let/const/var inside function body | docs/language-design.md §2.3 |
| syntax/pos-function-multi-positional | 正向 | local function with several positional parameters | docs/language-design.md §2.3 |
| syntax/pos-function-nested-def | 正向 | nested function definition inside function body | docs/language-design.md §2.3 |
| syntax/pos-function-options-by-name | 正向 | local fn call: trailing object keys bind remaining params by name | docs/language-design.md §2.1 / §2.3 |
| syntax/pos-function-reassign-call | 正向 | re-assignment with local function call | docs/language-design.md §2.3 |
| syntax/pos-function-return-array | 正向 | local function returning an array | docs/language-design.md §2.3 |
| syntax/pos-function-side-effect-call | 正向 | bare side-effect call to local function | docs/language-design.md §2.3 |
| syntax/pos-global-date-now | 正向 | JS global Date (Date.now) | docs/language-design.md §2.7 |
| syntax/pos-global-json | 正向 | JS global JSON | docs/language-design.md §2.7 |
| syntax/pos-global-math | 正向 | JS global Math usable in args | docs/language-design.md §2.7 |
| syntax/pos-global-number-string-boolean | 正向 | JS globals Number / String / Boolean | docs/language-design.md §2.7 |
| syntax/pos-global-object-array | 正向 | JS globals Object / Array | docs/language-design.md §2.7 |
| syntax/pos-global-parseint | 正向 | JS global parseInt | docs/language-design.md §2.7 |
| syntax/pos-if-in-export-default | 正向 | if/else block inside export default container | docs/language-design.md §2.1 |
| syntax/pos-import-registered-namespace | 正向 | top-level import of a registered namespace | docs/language-design.md §2.1 |
| syntax/pos-let-reassign-op | 正向 | let declaration + reassignment via cad op | docs/language-design.md §2.3 |
| syntax/pos-logical-unary-expr | 正向 | logical and unary expressions in if condition / args | docs/language-design.md §2.1 / §2.4 |
| syntax/pos-negative-literal-expr | 正向 | unary minus fold on literals | docs/language-design.md §2.4 |
| syntax/pos-nested-call-arg | 正向 | nested namespace call as argument (query ref) | docs/language-design.md §2.4 / §2.5 |
| syntax/pos-param-const-fold | 正向 | const parameter folded from literal expression | docs/language-design.md §2.3 / §2.4 |
| syntax/pos-runtime-expression-member | 正向 | member-access chain on statement variable at runtime | docs/language-design.md §2.4 |
| syntax/pos-runtime-expression-var | 正向 | statement-variable expression kept as ExprIR (ternary) | docs/language-design.md §2.4 |
| syntax/pos-shadow-js-global | 正向 | script declaration may shadow a JS global | docs/language-design.md §2.7 |
| syntax/pos-template-literal-fold | 正向 | template literal folds | docs/language-design.md §2.4 |
| syntax/pos-ternary-fold | 正向 | ternary over literals folds | docs/language-design.md §2.4 |
| syntax/pos-top-level-if-else | 正向 | top-level if/else block (condition node) | docs/language-design.md §2.1 / §2.3 |
| syntax/pos-top-level-if-no-else | 正向 | top-level if without else | docs/language-design.md §2.1 |
| syntax/pos-top-return-array | 正向 | top-level return [ { shape } ] | docs/language-design.md §2.1 / §2.3 |
| syntax/pos-top-return-object | 正向 | top-level return { shape: … } | docs/language-design.md §2.1 / §2.3 |
| syntax/pos-unicode-identifier | 正向 | hand-written code may use any legal JS identifier | docs/language-design.md §2.6 |
| syntax/pos-unit-constants-fold | 正向 | built-in unit constants MM / CM / INCH fold statically | docs/language-design.md §2.7 |

## ops 通过明细（204）

| API | 用例 | 结果 |
| --- | --- | --- |
| box | ops/box | 通过 |
| sphere | ops/sphere | 通过 |
| cylinder | ops/cylinder | 通过 |
| cone | ops/cone | 通过 |
| wedge | ops/wedge | 通过 |
| screw | ops/screw | 通过 |
| profile | ops/profile | 通过 |
| sketchOnPlane | ops/sketchOnPlane | 通过 |
| sketchOnFace | ops/sketchOnFace | 通过 |
| sketchOnSurface | ops/sketchOnSurface | 通过 |
| punchHole | ops/punchHole | 通过 |
| wire | ops/wire | 通过 |
| wireFromEdges | ops/wireFromEdges | 通过 |
| faceFromWire | ops/faceFromWire | 通过 |
| helix | ops/helix | 通过 |
| validateSolid | ops/validateSolid | 通过 |
| checkShape | ops/checkShape | 通过 |
| evolution | ops/evolution | 通过 |
| history | ops/history | 通过 |
| lineage | ops/lineage | 通过 |
| setUnits | ops/setUnits | 通过 |
| sections | ops/sections | 通过 |
| profileFromRings | ops/profileFromRings | 通过 |
| sectionsToJson | ops/sectionsToJson | 通过 |
| compareSections | ops/compareSections | 通过 |
| bandProfiles | ops/bandProfiles | 通过 |
| sliceBandProfiles | ops/sliceBandProfiles | 通过 |
| formatBandProfilesSummary | ops/formatBandProfilesSummary | 通过 |
| translate | ops/translate | 通过 |
| rotate_euler | ops/rotate_euler | 通过 |
| scale | ops/scale | 通过 |
| scale3d | ops/scale3d | 通过 |
| chamfer | ops/chamfer | 通过 |
| fillet | ops/fillet | 通过 |
| shell | ops/shell | 通过 |
| draft | ops/draft | 通过 |
| thicken | ops/thicken | 通过 |
| filletVariable | ops/filletVariable | 通过 |
| splitByPlane | ops/splitByPlane | 通过 |
| sectionByPlane | ops/sectionByPlane | 通过 |
| defeature | ops/defeature | 通过 |
| reverseShape | ops/reverseShape | 通过 |
| unifySameDomain | ops/unifySameDomain | 通过 |
| sew | ops/sew | 通过 |
| sewAndSolidify | ops/sewAndSolidify | 通过 |
| removeHolesFromFace | ops/removeHolesFromFace | 通过 |
| union | ops/union | 通过 |
| subtract | ops/subtract | 通过 |
| intersect | ops/intersect | 通过 |
| extrude | ops/extrude | 通过 |
| revolve | ops/revolve | 通过 |
| sweep | ops/sweep | 通过 |
| sweepRaw | ops/sweepRaw | 通过 |
| loft | ops/loft | 通过 |
| loftAdvanced | ops/loftAdvanced | 通过 |
| surface | ops/surface | 通过 |
| offset2d | ops/offset2d | 通过 |
| solidFromFaces | ops/solidFromFaces | 通过 |
| halfSpace | ops/halfSpace | 通过 |
| exportStl | ops/exportStl | 通过 |
| exportBrep | ops/exportBrep | 通过 |
| exportStep | ops/exportStep | 通过 |
| exportStepInfo | ops/exportStepInfo | 通过 |
| export3mf | ops/export3mf | 通过 |
| isEdge | ops/isEdge | 通过 |
| isFace | ops/isFace | 通过 |
| isShell | ops/isShell | 通过 |
| isVertex | ops/isVertex | 通过 |
| isWire | ops/isWire | 通过 |
| isCompound | ops/isCompound | 通过 |
| isCompSolid | ops/isCompSolid | 通过 |
| isEqual | ops/isEqual | 通过 |
| toSVG | ops/toSVG | 通过 |
| toMultiviewSVG | ops/toMultiviewSVG | 通过 |
| toPNG | ops/toPNG | 通过 |
| toMultiviewPNG | ops/toMultiviewPNG | 通过 |
| edge | ops/edge | 通过 |
| circleArc | ops/circleArc | 通过 |
| ellipseEdge | ops/ellipseEdge | 通过 |
| ellipseArc | ops/ellipseArc | 通过 |
| tangentArc | ops/tangentArc | 通过 |
| approximatePoints | ops/approximatePoints | 通过 |
| interpolateWithTangents | ops/interpolateWithTangents | 通过 |
| curveDegreeElevate | ops/curveDegreeElevate | 通过 |
| curveKnotInsert | ops/curveKnotInsert | 通过 |
| curveKnotRemove | ops/curveKnotRemove | 通过 |
| curveIsPeriodic | ops/curveIsPeriodic | 通过 |
| faceOnSurface | ops/faceOnSurface | 通过 |
| nonPlanarFace | ops/nonPlanarFace | 通过 |
| makeSolid | ops/makeSolid | 通过 |
| reverseSurfaceU | ops/reverseSurfaceU | 通过 |
| outerWire | ops/outerWire | 通过 |
| draftPrism | ops/draftPrism | 通过 |
| containsPoint | ops/containsPoint | 通过 |
| isInside | ops/isInside | 通过 |
| distanceBetween | ops/distanceBetween | 通过 |
| inertia | ops/inertia | 通过 |
| linearCenterOfMass | ops/linearCenterOfMass | 通过 |
| volumeCenterOfMass | ops/volumeCenterOfMass | 通过 |
| shapeInfo | ops/shapeInfo | 通过 |
| faceDetails | ops/faceDetails | 通过 |
| edgeDetails | ops/edgeDetails | 通过 |
| projectPointOnEdge | ops/projectPointOnEdge | 通过 |
| projectPointOnFace | ops/projectPointOnFace | 通过 |
| classifyPointOnFace | ops/classifyPointOnFace | 通过 |
| uvFromPoint | ops/uvFromPoint | 通过 |
| vertexPosition | ops/vertexPosition | 通过 |
| subShapeCount | ops/subShapeCount | 通过 |
| iterShapes | ops/iterShapes | 通过 |
| liftCurve2d | ops/liftCurve2d | 通过 |
| commonCells | ops/commonCells | 通过 |
| boolean | ops/boolean | 通过 |
| alignTo | ops/alignTo | 通过 |
| faceNormal | ops/faceNormal | 通过 |
| bboxCenter | ops/bboxCenter | 通过 |
| bboxMin | ops/bboxMin | 通过 |
| bboxMax | ops/bboxMax | 通过 |
| edgeRef | ops/edgeRef | 通过 |
| faceRef | ops/faceRef | 通过 |
| jointTrajectory | ops/jointTrajectory | 通过 |
| inverseKinematics | ops/inverseKinematics | 通过 |
| mechanismDOF | ops/mechanismDOF | 通过 |
| asset | ops/asset | 通过 |
| import_brep | ops/import_brep | 通过 |
| import_step | ops/import_step | 通过 |
| importStep | ops/importStep | 通过 |
| fromMesh | ops/fromMesh | 通过 |
| compound | ops/compound | 通过 |
| place | ops/place | 通过 |
| createSketch | ops/createSketch | 通过 |
| sketch | ops/sketch | 通过 |
| beginSketch | ops/beginSketch | 通过 |
| fai_drill | ops/fai_drill | 通过 |
| fai_drill_tapper | ops/fai_drill_tapper | 通过 |
| fai_extrude | ops/fai_extrude | 通过 |
| fai_split | ops/fai_split | 通过 |
| group | ops/group | 通过 |
| assembly | ops/assembly | 通过 |
| copy | ops/copy | 通过 |
| load | ops/load | 通过 |
| text | ops/text | 通过 |
| svgExtrude | ops/svgExtrude | 通过 |
| dxfExtrude | ops/dxfExtrude | 通过 |
| cut | ops/cut | 通过 |
| fuse | ops/fuse | 通过 |
| split | ops/split | 通过 |
| linearPattern | ops/linearPattern | 通过 |
| circularPattern | ops/circularPattern | 通过 |
| gridPattern | ops/gridPattern | 通过 |
| rectangularPattern | ops/rectangularPattern | 通过 |
| pattern | ops/pattern | 通过 |
| mirrorJoin | ops/mirrorJoin | 通过 |
| mirror | ops/mirror | 通过 |
| clone | ops/clone | 通过 |
| setBooleanOperandValidation | ops/setBooleanOperandValidation | 通过 |
| pmiItems | ops/pmiItems | 通过 |
| pmiOn | ops/pmiOn | 通过 |
| pmiDatums | ops/pmiDatums | 通过 |
| pmiThreads | ops/pmiThreads | 通过 |
| pmiGeneralNotes | ops/pmiGeneralNotes | 通过 |
| pmiGeneralSurfaceTextures | ops/pmiGeneralSurfaceTextures | 通过 |
| pmiLocalSurfaceTextures | ops/pmiLocalSurfaceTextures | 通过 |
| formatThreadHole | ops/formatThreadHole | 通过 |
| formatGeneralNote | ops/formatGeneralNote | 通过 |
| faceBySelector | ops/faceBySelector | 通过 |
| faceFrame | ops/faceFrame | 通过 |
| planeFrame | ops/planeFrame | 通过 |
| torus | ops/torus | 通过 |
| inspectMassProps | ops/inspectMassProps | 通过 |
| area | ops/area | 通过 |
| length | ops/length | 通过 |
| volume | ops/volume | 通过 |
| centerOfMass | ops/centerOfMass | 通过 |
| bounds3D | ops/bounds3D | 通过 |
| faceCount | ops/faceCount | 通过 |
| edgeCount | ops/edgeCount | 通过 |
| vertexCount | ops/vertexCount | 通过 |
| isSolid | ops/isSolid | 通过 |
| shapeType | ops/shapeType | 通过 |
| viewCamera | ops/viewCamera | 通过 |
| projectView | ops/projectView | 通过 |
| projectSheet | ops/projectSheet | 通过 |
| complexExtrude | ops/complexExtrude | 通过 |
| twistExtrude | ops/twistExtrude | 通过 |
| roof | ops/roof | 通过 |
| drill | ops/drill | 通过 |
| pocket | ops/pocket | 通过 |
| boss | ops/boss | 通过 |
| thread | ops/thread | 通过 |
| convexHull | ops/convexHull | 通过 |
| makeBaseBox | ops/makeBaseBox | 通过 |
| ellipsoid | ops/ellipsoid | 通过 |
| rotate | ops/rotate | 通过 |
| applyMatrix | ops/applyMatrix | 通过 |
| locate | ops/locate | 通过 |
| offset | ops/offset | 通过 |
| heal | ops/heal | 通过 |
| simplify | ops/simplify | 通过 |
| isValid | ops/isValid | 通过 |
| isSameShape | ops/isSameShape | 通过 |
| autoHeal | ops/autoHeal | 通过 |
| fixShape | ops/fixShape | 通过 |
| healSolid | ops/healSolid | 通过 |
| fixSelfIntersection | ops/fixSelfIntersection | 通过 |
