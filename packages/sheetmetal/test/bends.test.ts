/**
 * P1: analyze/bends + analyze/flatPanels — bend band detection and flat-panel
 * pairing.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { box, cut, fuse, sphere } from '@faicad/faijs/api';
import { authorPart, type AuthorSpec } from '../src/authorFns.js';
import { buildFaceGraph } from '../src/analyze/faceGraph.js';
import { detectBends, facesShareEdge } from '../src/analyze/bends.js';
import { detectFlatPanels } from '../src/analyze/flatPanels.js';
import { cylinder } from '../src/geometryOps.js';
import type { Solid } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 1;
const R = 2;
const rule = { innerRadius: R, kFactor: 0.5 };

async function solidOf(spec: AuthorSpec): Promise<Solid> {
  const part = await authorPart(spec);
  if (!part.ok) throw new Error(part.error.message);
  return part.value.solid as Solid;
}

function distToAxis(p: readonly number[], o: readonly number[], d: readonly number[]): number {
  const w = [p[0]! - o[0]!, p[1]! - o[1]!, p[2]! - o[2]!];
  const along = w[0]! * d[0]! + w[1]! * d[1]! + w[2]! * d[2]!;
  return Math.hypot(w[0]! - d[0]! * along, w[1]! - d[1]! * along, w[2]! - d[2]! * along);
}

describe('detectFlatPanels', () => {
  it('pairs the two large faces of a box into one flat panel', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const graph = buildFaceGraph(b);
    const panels = detectFlatPanels(b, graph, 2);
    expect(panels).toHaveLength(1);
    const p = panels[0]!;
    expect(p.area).toBeCloseTo(400, 9);
    expect(p.repArea).toBeCloseTo(400, 9);
    expect(p.otherArea).toBeCloseTo(400, 9);
    expect(p.face).toBe(p.repIndex);
    expect(p.mate).toBe(p.otherIndex);
    expect(p.face).not.toBe(p.mate);
    expect(Math.abs(p.normal[2])).toBeCloseTo(1, 9);
    expect(p.boundary).toHaveLength(4);
    expect(p.rep).toBeDefined();
    expect(p.other).toBeDefined();
  });

  it('finds one panel per sheet wall of an L bracket (base + 2 flanges)', async () => {
    const solid = await solidOf({
      thickness: T,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    const graph = buildFaceGraph(solid);
    const panels = detectFlatPanels(solid, graph, T);
    expect(panels).toHaveLength(3);
    const areas = panels.map((p) => p.area).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(720, 6);
    expect(areas[1]).toBeCloseTo(720, 6);
    expect(areas[2]).toBeCloseTo(1600, 6);

    const pairs = new Set<string>();
    for (const p of panels) {
      expect(p.face).not.toBe(p.mate);
      pairs.add(`${p.repIndex}-${p.otherIndex}`);
      const len = Math.hypot(...p.normal);
      expect(len).toBeCloseTo(1, 9);
      expect(p.boundary.length).toBeGreaterThanOrEqual(3);
      // The opposite faces are separated by the thickness along the normal.
      const nodeRep = graph.nodes[p.repIndex];
      const nodeOther = graph.nodes[p.otherIndex];
      expect(nodeRep?.surface.kind).toBe('plane');
      expect(nodeOther?.surface.kind).toBe('plane');
      if (nodeRep?.surface.kind === 'plane' && nodeOther?.surface.kind === 'plane') {
        const n1 = nodeRep.surface.normal;
        const n2 = nodeOther.surface.normal;
        expect(n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]).toBeCloseTo(-1, 6);
        const d = [
          nodeOther.surface.origin[0] - nodeRep.surface.origin[0],
          nodeOther.surface.origin[1] - nodeRep.surface.origin[1],
          nodeOther.surface.origin[2] - nodeRep.surface.origin[2],
        ];
        expect(Math.abs(d[0]! * n1[0]! + d[1]! * n1[1]! + d[2]! * n1[2]!)).toBeCloseTo(T, 6);
      }
    }
    expect(pairs.size).toBe(3);
    // Panel normals span the three axes (one horizontal + two vertical walls).
    const axes = panels.map((p) => p.normal.map((c) => Math.abs(c)).map((c) => (c > 0.99 ? 1 : 0)).join(''));
    expect(axes.some((a) => a === '001')).toBe(true);
    expect(axes.filter((a) => a === '001').length).toBe(1);
  });

  it('yields one panel (with exact hole area) for a plate with a round hole', async () => {
    const plate = (await box({ width: 60, depth: 40, height: 1 })) as unknown as Solid;
    const hole = (await cylinder(4, 6, { at: [15, 20, -2], axis: [0, 0, 1] })) as unknown as Solid;
    const cutSolid = (await cut(plate as never, hole as never)) as unknown as Solid;
    const graph = buildFaceGraph(cutSolid);
    const panels = detectFlatPanels(cutSolid, graph, 1);
    expect(panels).toHaveLength(1);
    const expected = 60 * 40 - Math.PI * 16;
    expect(panels[0]?.area).toBeCloseTo(expected, 6);
  });

  it('returns nothing when no opposed planar pair exists (sphere)', async () => {
    const sph = (await sphere({ radius: 8 })) as unknown as Solid;
    const graph = buildFaceGraph(sph);
    expect(detectFlatPanels(sph, graph, 1)).toEqual([]);
  });
});

describe('detectBends', () => {
  it('detects both 90° bends of an L bracket with radius, angle, span and centerline', async () => {
    const solid = await solidOf({
      thickness: T,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    const graph = buildFaceGraph(solid);
    const { bands, diagnostics } = detectBends(solid, graph, T);
    expect(diagnostics).toEqual([]);
    expect(bands).toHaveLength(2);
    for (const b of bands) {
      expect(b.radius).toBeCloseTo(R, 9);
      expect(b.angleDeg).toBeCloseTo(90, 6);
      expect(b.angleRad).toBeCloseTo(Math.PI / 2, 6);
      expect(b.span).toBeCloseTo(40, 6);
      expect(b.axialMax - b.axialMin).toBeCloseTo(b.span, 9);
      expect(b.direction).toBe('up');
      expect(Math.hypot(...b.axisDir)).toBeCloseTo(1, 9);
      expect(b.innerFace).not.toBe(b.outerFace);
      // Inner/outer face radius difference equals the thickness.
      const inner = graph.nodes[b.innerFace];
      const outer = graph.nodes[b.outerFace];
      expect(inner?.surface.kind).toBe('cylinder');
      expect(outer?.surface.kind).toBe('cylinder');
      if (inner?.surface.kind === 'cylinder' && outer?.surface.kind === 'cylinder') {
        expect(inner.surface.radius).toBeCloseTo(R, 9);
        expect(outer.surface.radius).toBeCloseTo(R + T, 9);
      }
      // Centerline rides the mid-radius (R + T/2) cylinder with mid = midpoint.
      const rMid = R + T / 2;
      const cl = b.centerline;
      expect(distToAxis(cl.start, b.axisOrigin, b.axisDir)).toBeCloseTo(rMid, 6);
      expect(distToAxis(cl.mid, b.axisOrigin, b.axisDir)).toBeCloseTo(rMid, 6);
      expect(distToAxis(cl.end, b.axisOrigin, b.axisDir)).toBeCloseTo(rMid, 6);
      for (let k = 0; k < 3; k += 1) {
        expect(cl.mid[k]).toBeCloseTo(0.5 * (cl.start[k]! + cl.end[k]!), 6);
      }
      // start/end are the axial extremes.
      const proj = (p: readonly number[]): number =>
        (p[0]! - b.axisOrigin[0]!) * b.axisDir[0]! +
        (p[1]! - b.axisOrigin[1]!) * b.axisDir[1]! +
        (p[2]! - b.axisOrigin[2]!) * b.axisDir[2]!;
      const ts = proj(cl.start);
      const te = proj(cl.end);
      expect(Math.min(ts, te)).toBeCloseTo(b.axialMin, 6);
      expect(Math.max(ts, te)).toBeCloseTo(b.axialMax, 6);
    }
    // The two bend axes are perpendicular and lie along X/Y.
    const a0 = bands[0]!;
    const a1 = bands[1]!;
    expect(Math.abs(a0.axisDir[0] * a1.axisDir[0] + a0.axisDir[1] * a1.axisDir[1] + a0.axisDir[2] * a1.axisDir[2])).toBeLessThan(1e-6);
  });

  it('reports direction "down" for a down-folded flange', async () => {
    const solid = await solidOf({
      thickness: T,
      base: { length: 30, width: 12 },
      flanges: [{ id: 'd', length: 16, angleDeg: 90, rule, side: 'xmax', direction: 'down' }],
    });
    const graph = buildFaceGraph(solid);
    const { bands, diagnostics } = detectBends(solid, graph, T);
    expect(diagnostics).toEqual([]);
    expect(bands).toHaveLength(1);
    expect(bands[0]?.direction).toBe('down');
    expect(bands[0]?.radius).toBeCloseTo(R, 9);
    expect(bands[0]?.angleDeg).toBeCloseTo(90, 6);
  });

  it('reports the real axial span of a partial flange', async () => {
    const solid = await solidOf({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [{ id: 'p', length: 12, angleDeg: 90, rule, side: 'ymax', offset: 10, width: 15 }],
    });
    const graph = buildFaceGraph(solid);
    const { bands, diagnostics } = detectBends(solid, graph, T);
    expect(diagnostics).toEqual([]);
    expect(bands).toHaveLength(1);
    const band = bands[0]!;
    expect(band.radius).toBeCloseTo(R, 9);
    expect(band.angleDeg).toBeCloseTo(90, 6);
    expect(band.span).toBeCloseTo(15, 6);
    // A partial bend is shorter than its full-edge sibling (span < edge length 40).
    expect(band.span).toBeLessThan(40);
    expect(band.span).toBeGreaterThan(0);
  });

  it('detects a 180° bend as coaxial quarter-turn bands sharing one axis', async () => {
    const solid = await solidOf({
      thickness: T,
      base: { length: 40, width: 20 },
      flanges: [{ id: 'f', length: 15, angleDeg: 180, rule, side: 'xmax' }],
    });
    const graph = buildFaceGraph(solid);
    const { bands, diagnostics } = detectBends(solid, graph, T);
    expect(diagnostics).toEqual([]);
    // A 180° bend is built from two 90° cylindrical faces; each pairs with its outer face.
    expect(bands.length).toBeGreaterThanOrEqual(1);
    let sweepSum = 0;
    for (const b of bands) {
      expect(b.radius).toBeCloseTo(R, 9);
      expect(b.span).toBeCloseTo(20, 6);
      sweepSum += b.angleDeg;
    }
    expect(sweepSum).toBeCloseTo(180, 3);
    for (let i = 1; i < bands.length; i += 1) {
      const a = bands[0]!;
      const b = bands[i]!;
      expect(Math.abs(a.axisDir[0] * b.axisDir[0] + a.axisDir[1] * b.axisDir[1] + a.axisDir[2] * b.axisDir[2])).toBeCloseTo(1, 6);
    }
  });

  it('ignores through-sheet cylinders (a hole) and warns on unpaired non-feature cylinders (a boss)', async () => {
    const plate = (await box({ width: 60, depth: 40, height: 1 })) as unknown as Solid;
    const hole = (await cylinder(4, 6, { at: [15, 20, -2], axis: [0, 0, 1] })) as unknown as Solid;
    const holed = (await cut(plate as never, hole as never)) as unknown as Solid;
    const gh = buildFaceGraph(holed);
    const rh = detectBends(holed, gh, 1);
    expect(rh.bands).toEqual([]);
    expect(rh.diagnostics).toEqual([]);

    const boss = (await cylinder(1.5, 2, { at: [30, 20, 1], axis: [0, 0, 1] })) as unknown as Solid;
    const withBoss = (await fuse(plate as never, boss as never)) as unknown as Solid;
    const gb = buildFaceGraph(withBoss);
    const rb = detectBends(withBoss, gb, 1);
    expect(rb.bands).toEqual([]);
    expect(rb.diagnostics.map((d) => d.code)).toContain('DETECTION_INCOMPLETE');
  });

  it('finds no bands on a plain box', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const graph = buildFaceGraph(b);
    const res = detectBends(b, graph, 2);
    expect(res.bands).toEqual([]);
    expect(res.diagnostics).toEqual([]);
  });
});

describe('facesShareEdge', () => {
  it('is true for box faces meeting at an edge and false for opposite faces', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const graph = buildFaceGraph(b);
    const top = graph.nodes.find(
      (n) => n.surface.kind === 'plane' && n.surface.normal[2] > 0.99
    );
    const bottom = graph.nodes.find(
      (n) => n.surface.kind === 'plane' && n.surface.normal[2] < -0.99
    );
    const side = graph.nodes.find(
      (n) => n.surface.kind === 'plane' && Math.abs(n.surface.normal[0]) > 0.99
    );
    expect(top).toBeDefined();
    expect(bottom).toBeDefined();
    expect(side).toBeDefined();
    if (top === undefined || bottom === undefined || side === undefined) return;
    expect(facesShareEdge(top.face, bottom.face)).toBe(false);
    expect(facesShareEdge(top.face, side.face)).toBe(true);
    expect(facesShareEdge(top.face, top.face)).toBe(true);
  });
});
