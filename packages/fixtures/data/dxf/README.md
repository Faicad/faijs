# DXF test fixtures

English | [中文](README.zh.md)

These `.dxf` files are committed test inputs for the faijs `dxf` namespace
reader/writer. They are consumed by
`packages/core/test/dxf/dxf-read-fixtures.test.ts`; the test suite never calls
Python or ezdxf.

Regeneration (development-time only, requires ezdxf 1.4.x):

```powershell
python packages/fixtures/data/dxf/generate_fixtures.py
```

Fixture coverage:

| File | Purpose |
| --- | --- |
| `basic-r2000.dxf` | R2000 sample with LINE/CIRCLE/ARC/LWPOLYLINE/POINT/TEXT/MTEXT/ELLIPSE/SPLINE, DOT linetype, off/non-plot layer, custom `$EXTMIN`/`$EXTMAX` |
| `version-ac1015.dxf` … `version-ac1032.dxf` | Same subset written in AC1015/AC1018/AC1021/AC1024/AC1027/AC1032; read normalizes to R2000 and records `sourceAcadRelease` |
| `blocks-insert.dxf` | INSERT expansion: uniform + non-uniform scale (circle/arc → ellipse), nested block, MINSERT 2×3 array rotated 90°, unreferenced block warning |
| `spline.dxf` | Control-point spline + fit-only spline |
| `spline-bad-knots.dxf` | Control spline with one knot removed (warning + regenerated clamped knots) |
| `spline-bad-weights.dxf` | Rational spline with one weight removed (warning + weights dropped) |
| `polyline3d.dxf` | 3D POLYLINE with per-vertex Z; LWPOLYLINE with group 38 elevation |
| `insert-missing-block.dxf` | Hand-authored minimal DXF: INSERT references a missing block |
| `insert-cycle.dxf` | Hand-authored minimal DXF: A→B→A block cycle, plus unreferenced block |
| `legacy-default-closed.dxf` | Hand-authored minimal DXF: missing group 70 means closed, explicit `70=0` means open |

The last three files are minimal hand-authored ASCII DXF because ezdxf refuses
to write invalid block references/cycles or missing group-70 flags.
