# op intent index (what I want to do → which op)

English | [中文](op-index.zh.md)

> Find the intent here first, then open `ops-api-inventory.md` for full signatures, parameters and error codes. This index solves exactly one problem: **not knowing the capability exists** — the 190 KB inventory is sorted by op name, good for lookup, bad for discovery.

## 1 Primitives

| I want to… | op |
|:--|:--|
| Box / cube | `box` |
| Sphere / ellipsoid | `sphere` · `ellipsoid` |
| Cylinder / torus | `cylinder` · `torus` |
| Cone / wedge | `cone` · `wedge` |
| Helix (thread base / spring) | `helix` · `screw` |
| Threaded hole | `thread` · `punchHole` |

## 2 Booleans and cuts

| I want to… | op |
|:--|:--|
| Add material / merge | `union` · `fuse` · `boolean` (with `'union'`) |
| Remove material / cut with several tools at once | `subtract` · `cut` (chained, every tool takes effect) |
| Intersect (chained) | `intersect` |
| The region a **group** of tools all cut | `boolean(args, tools, 'intersect')` — tools join as a group |
| Split in two along a plane | `splitByPlane` |
| Hole / pocket / boss | `drill` · `pocket` · `boss` |
| Shell / local thickening | `shell` · `thicken` |
| Trim with a half space | `halfSpace` |

## 3 Sections and measurement

| I want to… | op |
|:--|:--|
| Section curves (for projection / drawings) | `sectionByPlane` |
| Section area | `sectionByPlane` · `area` |
| Volume / surface area / edge length | `volume` · `area` · `length` |
| Bounding box / center of mass | `bboxMin` · `bboxMax` · `bboxCenter` · `centerOfMass` |
| Inertia / mass properties | `inertia` · `inspectMassProps` · `volumeCenterOfMass` |
| Face / edge / vertex counts and shape type | `faceCount` · `edgeCount` · `vertexCount` · `shapeType` |
| How far two parts differ (diffing) | `boolean` (compute `'intersect'` both ways, compare volumes) |

- `sectionByPlane` returns 1D curves by default; add `{ as: 'faces' }` to get a **face** you can feed to `cad.area`.
- Per-variable size / volume summaries need no hand-written measurement calls: the `measurements` of `executeScript({ measure: true })` (per-variable snapshot) and the CLI roster line are enough.

## 4 Patterns and repetition

| I want to… | op |
|:--|:--|
| Circular pattern | `circularPattern` — positional signature `(shape, axis, count, angleStep?)`, angles in **degrees** |
| Linear pattern | `linearPattern` — `(shape, direction, count, spacing)` |
| Rectangular (grid) pattern | `rectangularPattern` · `gridPattern` |

## 5 Transform and placement

| I want to… | op |
|:--|:--|
| Translate / rotate / scale | `translate` · `rotate` · `rotate_euler` · `scale` · `scale3d` |
| Matrix / pose assembly | `applyMatrix` · `place` · `locate` |
| Mirror | `mirror` · `mirrorJoin` |
| Align / clone / copy | `alignTo` · `clone` · `copy` |

## 6 Features and surfaces

| I want to… | op |
|:--|:--|
| Chamfer / fillet (including variable radius) | `chamfer` · `fillet` · `filletVariable` |
| Extrude / revolve / sweep / loft | `extrude` · `revolve` (angle in **degrees**, default 360) · `sweep` · `loft` |
| Complex extrude (draft / twist) | `complexExtrude` · `twistExtrude` · `draftPrism` |
| Patch surfaces / stitching | `surface` · `sew` · `sewAndSolidify` · `nonPlanarFace` |
| Offset / thicken surfaces | `offset` · `offset2d` |
| Remove features / simplify | `defeature` · `simplify` · `unifySameDomain` |

## 7 Sketching

| I want to… | op |
|:--|:--|
| Start a sketch on a plane / face | `sketchOnPlane` · `sketchOnFace` · `sketchOnSurface` |
| New sketch / arc / text | `createSketch` · `circleArc` · `tangentArc` · `text` |
| Make a face from wires | `faceFromWire` · `wireFromEdges` |

## 8 Import and export

| I want to… | op |
|:--|:--|
| Read STEP / BREP / DXF / SVG | `load` · `import_step` · `import_brep` · `dxfExtrude` · `svgExtrude` |
| Write STEP / STL / 3MF / BREP | `exportStep` · `exportStl` · `export3mf` · `exportBrep` |
| Rasterise / project (PNG / SVG) | `toPNG` · `toSVG` · `projectView` · `projectSheet` |

## 9 Assembly and validation

| I want to… | op |
|:--|:--|
| Assembly / grouping / mechanism DOF | `assembly` · `group` · `mechanismDOF` · `inverseKinematics` · `jointTrajectory` |
| Validate / repair | `validateSolid` · `isValid` · `heal` · `fixShape` |
| Topology queries (faces / edges / vertices) | `shapeInfo` · `iterShapes` · `subShapeCount` · `faceDetails` |

## 10 When you cannot find it

1. Search the inventory for a keyword (`rg "section" docs/ops-api-inventory.md`);
2. Still nothing → most likely a **missing tier** of capability, worth an issue: it is not "you did not find it", it is "it genuinely does not exist".
