"""Generate DXF fixtures for the faijs `dxf` namespace tests.

Requires ezdxf >= 1.4 (development-time script only; tests consume the
committed .dxf files and never invoke Python). Run from any directory:

    python generate_fixtures.py

The files are deterministic ASCII DXF outputs. A few edge-case fixtures
(insert-edge.dxf, legacy-default-closed.dxf) are written directly as minimal
ASCII DXF because ezdxf refuses to emit invalid/cyclic references or missing
group-70 flags.
"""
from __future__ import annotations

import math
from pathlib import Path

import ezdxf
from ezdxf.entities import Spline

OUT = Path(__file__).resolve().parent


def add_common_layers(doc):
    doc.layers.add("OUTLINE", color=7, linetype="Continuous")
    doc.layers.add("HOLES", color=3, linetype="Continuous")
    doc.layers.add("TEXT", color=2, linetype="Continuous")
    doc.linetypes.add("DOT", [0.0, -2.0], description="Dot . . . .")
    off = doc.layers.add("OFFLAYER", color=7, linetype="DOT")
    off.off()
    off.dxf.plot = 0
    return doc


def add_sample_geometry(msp):
    msp.add_line((0, 0), (10, 0), dxfattribs={"layer": "OUTLINE"})
    msp.add_circle((10, 10), 5, dxfattribs={"layer": "OUTLINE"})
    msp.add_arc((20, 0), 4, 0, 90, dxfattribs={"layer": "OUTLINE"})
    msp.add_lwpolyline([(0, 0), (10, 0), (10, 5), (0, 5)], close=True, dxfattribs={"layer": "OUTLINE"})
    msp.add_lwpolyline([(2, 2), (8, 2)], close=False, dxfattribs={"layer": "OUTLINE"})
    msp.add_point((3, 4), dxfattribs={"layer": "OUTLINE"})
    msp.add_text("Ø66", dxfattribs={"layer": "TEXT", "height": 2.5, "rotation": 15})
    msp.add_mtext("∠90° U/D\\Psecond line", dxfattribs={"layer": "TEXT", "char_height": 3.0, "width": 25, "insert": (15, 20), "attachment_point": 1})
    msp.add_ellipse((30, 10), major_axis=(6, 0), ratio=0.5, dxfattribs={"layer": "OUTLINE"})
    msp.add_ellipse((50, 10), major_axis=(4, 3), ratio=0.4, start_param=0.25, end_param=2.0, dxfattribs={"layer": "OUTLINE"})


def add_control_spline(msp, rational=False):
    spline = msp.add_spline()
    spline.dxf.degree = 3
    spline.dxf.flags = 8
    ctrl = [(0, 0), (5, 10), (10, -5), (15, 5), (20, 0)]
    knots = [0, 0, 0, 0, 0.5, 1, 1, 1, 1]
    spline.knots = knots
    spline.control_points = ctrl
    if rational:
        spline.weights = [1.0, 2.0, 1.0, 0.5, 1.0]
        spline.dxf.flags = 8 | 4
    return spline


def make_basic():
    doc = ezdxf.new("R2000", setup=False)
    add_common_layers(doc)
    msp = doc.modelspace()
    add_sample_geometry(msp)
    add_control_spline(msp, rational=True)
    msp.dxf.extmin = (-12.0, -34.0, 0.0)
    msp.dxf.extmax = (120.0, 240.0, 5.0)
    doc.saveas(OUT / "basic-r2000.dxf")


def make_versions():
    for tag, dxfversion, filename in [
        ("AC1015", "R2000", "version-ac1015.dxf"),
        ("AC1018", "R2004", "version-ac1018.dxf"),
        ("AC1021", "R2007", "version-ac1021.dxf"),
        ("AC1024", "R2010", "version-ac1024.dxf"),
        ("AC1027", "R2013", "version-ac1027.dxf"),
        ("AC1032", "R2018", "version-ac1032.dxf"),
    ]:
        doc = ezdxf.new(dxfversion, setup=False)
        add_common_layers(doc)
        msp = doc.modelspace()
        msp.add_line((0, 0), (25, 12), dxfattribs={"layer": "OUTLINE"})
        msp.add_circle((10, 10), 3, dxfattribs={"layer": "OUTLINE"})
        msp.add_lwpolyline([(0, 0), (8, 0), (8, 8)], close=True, dxfattribs={"layer": "OUTLINE"})
        msp.add_ellipse((20, 5), major_axis=(4, 1), ratio=0.6, dxfattribs={"layer": "OUTLINE"})
        msp.add_text("Ø66 直径", dxfattribs={"layer": "TEXT", "height": 2.5})
        add_control_spline(msp, rational=False)
        doc.saveas(OUT / filename)
        assert tag  # keep mapping explicit


def make_blocks_insert():
    doc = ezdxf.new("R2000", setup=False)
    add_common_layers(doc)
    unit = doc.blocks.new("UNIT", base_point=(0, 0))
    unit.add_line((0, 0), (10, 0), dxfattribs={"layer": "OUTLINE"})
    unit.add_circle((0, 0), 2, dxfattribs={"layer": "OUTLINE"})
    unit.add_arc((0, 0), 2, 0, 90, dxfattribs={"layer": "OUTLINE"})
    unit.add_ellipse((0, 0), major_axis=(3, 0), ratio=0.5, dxfattribs={"layer": "OUTLINE"})
    unit.add_lwpolyline([(0, 0), (3, 0), (3, 4)], close=True, dxfattribs={"layer": "OUTLINE", "color": 3})

    nested = doc.blocks.new("NEST", base_point=(0, 0))
    nested.add_line((0, -1), (0, 1), dxfattribs={"layer": "HOLES"})
    nested.add_blockref("UNIT", (1, 1), dxfattribs={"xscale": 0.5, "yscale": 0.5, "rotation": 45})

    dotunit = doc.blocks.new("DOTUNIT", base_point=(0, 0))
    dotunit.add_circle((0, 0), 0.5, dxfattribs={"layer": "HOLES"})

    unused = doc.blocks.new("UNUSED", base_point=(0, 0))
    unused.add_line((0, 0), (1, 1), dxfattribs={"layer": "OUTLINE"})

    msp = doc.modelspace()
    msp.add_blockref("UNIT", (10, 5), dxfattribs={"xscale": 1, "yscale": 1, "rotation": 0})
    msp.add_blockref("UNIT", (30, 5), dxfattribs={"xscale": 2, "yscale": 1, "rotation": 30, "layer": "HOLES"})
    msp.add_blockref("NEST", (50, 5), dxfattribs={"xscale": 1, "yscale": 1, "rotation": 0})
    msp.add_blockref(
        "DOTUNIT",
        (70, 5),
        dxfattribs={
            "column_count": 3,
            "row_count": 2,
            "column_spacing": 5,
            "row_spacing": 10,
            "rotation": 90,
        },
    )
    doc.saveas(OUT / "blocks-insert.dxf")


def make_spline():
    doc = ezdxf.new("R2000", setup=False)
    add_common_layers(doc)
    msp = doc.modelspace()
    add_control_spline(msp, rational=False)
    # Fit-only spline (group 74 / 11-21 points, no control points).
    msp.add_spline(fit_points=[(0, 0), (2, 4), (6, 1), (9, 5)], dxfattribs={"layer": "OUTLINE"})
    doc.saveas(OUT / "spline.dxf")

    text = (OUT / "spline.dxf").read_text(encoding="utf-8")
    # Bad knots: remove one group-40 knot pair from the first SPLINE.
    def remove_group(lines_in, group_code, entity_type="SPLINE", max_remove=1):
        out = []
        i = 0
        removed = 0
        entity = ""
        while i + 1 < len(lines_in):
            code = lines_in[i].strip()
            value = lines_in[i + 1].strip()
            if code == "0":
                entity = value
            if entity == entity_type and code == group_code and removed < max_remove:
                removed += 1
                i += 2
                continue
            out.append(lines_in[i])
            out.append(lines_in[i + 1])
            i += 2
        if i < len(lines_in):
            out.append(lines_in[i])
        return out, removed

    lines, removed_knot = remove_group(text.splitlines(), "40")
    assert removed_knot == 1
    (OUT / "spline-bad-knots.dxf").write_text("\n".join(lines) + "\n", encoding="utf-8")

    # Bad weights: dedicated file with a single rational spline, one group-41 removed.
    d2 = ezdxf.new("R2000", setup=False)
    add_common_layers(d2)
    add_control_spline(d2.modelspace(), rational=True)
    d2.saveas(OUT / "_tmp_weights.dxf")
    lines2 = (OUT / "_tmp_weights.dxf").read_text(encoding="utf-8").splitlines()
    out2, removed_weight = remove_group(lines2, "41")
    assert removed_weight == 1
    (OUT / "spline-bad-weights.dxf").write_text("\n".join(out2) + "\n", encoding="utf-8")
    (OUT / "_tmp_weights.dxf").unlink()


def make_polyline3d():
    doc = ezdxf.new("R2000", setup=False)
    add_common_layers(doc)
    msp = doc.modelspace()
    msp.add_polyline3d([(0, 0, 0), (10, 0, 5), (10, 10, 2.5)], dxfattribs={"layer": "OUTLINE"})
    msp.add_lwpolyline([(0, 0), (10, 0), (10, 10)], close=True, dxfattribs={"layer": "OUTLINE", "elevation": 12.5})
    doc.saveas(OUT / "polyline3d.dxf")


HEADER_AND_TABLES = """0
SECTION
2
HEADER
9
$ACADVER
1
AC1015
0
ENDSEC
0
SECTION
2
TABLES
0
TABLE
2
LAYER
70
1
0
LAYER
2
0
70
0
62
7
6
CONTINUOUS
0
ENDTAB
0
ENDSEC
0
SECTION
2
ENTITIES
"""


def make_edge_fixtures():
    # Missing block definition.
    missing = HEADER_AND_TABLES + """0
INSERT
8
0
2
NOPE
10
5
20
5
41
1
42
1
50
0
0
ENDSEC
0
EOF
"""
    (OUT / "insert-missing-block.dxf").write_text(missing, encoding="utf-8")

    # Cycle A -> B -> A, with a line in each block, plus unreferenced block UNUSED.
    cycle = HEADER_AND_TABLES + """0
INSERT
8
0
2
A
10
0
20
0
0
ENDSEC
0
SECTION
2
BLOCKS
0
BLOCK
8
0
2
A
70
0
10
0
20
0
30
0
3
A
1

0
LINE
8
0
10
0
20
0
11
1
21
0
0
INSERT
8
0
2
B
10
0
20
0
0
ENDBLK
8
0
0
BLOCK
8
0
2
B
70
0
10
0
20
0
30
0
3
B
1

0
LINE
8
0
10
0
20
0
11
0
21
1
0
INSERT
8
0
2
A
10
0
20
0
0
ENDBLK
8
0
0
BLOCK
8
0
2
UNUSED
70
0
10
0
20
0
30
0
3
UNUSED
1

0
LINE
8
0
14
0
24
0
0
ENDBLK
8
0
0
ENDSEC
0
EOF
"""
    (OUT / "insert-cycle.dxf").write_text(cycle, encoding="utf-8")

    # Missing group 70 on LWPOLYLINE/POLYLINE means closed; explicit 70=0 means open.
    legacy = HEADER_AND_TABLES + """0
LWPOLYLINE
8
0
90
3
10
0
20
0
10
10
20
0
10
10
20
10
0
LWPOLYLINE
8
0
70
0
90
2
10
0
20
0
10
5
20
0
0
POLYLINE
8
0
66
1
10
0
20
0
30
0
0
VERTEX
8
0
10
0
20
0
0
VERTEX
8
0
10
4
20
0
0
VERTEX
8
0
10
4
20
4
0
SEQEND
8
0
0
ENDSEC
0
EOF
"""
    (OUT / "legacy-default-closed.dxf").write_text(legacy, encoding="utf-8")


def main():
    make_basic()
    make_versions()
    make_blocks_insert()
    make_spline()
    make_polyline3d()
    make_edge_fixtures()
    print(f"generated DXF fixtures in {OUT}")


if __name__ == "__main__":
    main()
