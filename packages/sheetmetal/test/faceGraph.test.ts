/**
 * P1: analyze/faceGraph — tangent face graph, connected component, root face
 * selection.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { box, sphere } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { buildFaceGraph, rootComponent, selectRootFace } from '../src/analyze/faceGraph.js';
import { detectFlatPanels } from '../src/analyze/flatPanels.js';
import { faceCentroid } from '../src/analyze/scan.js';
import type { Solid, UnfoldOptions } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const rule = { innerRadius: 2, kFactor: 0.5 };

function errorCodeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

describe('buildFaceGraph', () => {
  it('indexes every face of a box with analytic surface props and area; no tangent edges at sharp corners', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const graph = buildFaceGraph(b);
    expect(graph.solid).toBe(b);
    expect(graph.nodes).toHaveLength(6);
    expect(graph.nodes.map((n) => n.index)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const n of graph.nodes) {
      expect(n.surface.kind).toBe('plane');
      expect(n.area).toBeGreaterThan(0);
      expect(n.face).toBeDefined();
    }
    // 4 side faces (20 x 2 = 40) + 2 large faces (20 x 20 = 400).
    const areas = graph.nodes.map((n) => n.area).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(40, 9);
    expect(areas[1]).toBeCloseTo(40, 9);
    expect(areas[2]).toBeCloseTo(40, 9);
    expect(areas[3]).toBeCloseTo(40, 9);
    expect(areas[4]).toBeCloseTo(400, 9);
    expect(areas[5]).toBeCloseTo(400, 9);
    // Sharp 90° corners are not tangent.
    expect(graph.edges).toEqual([]);
  });

  it('connects bend cylinders to their adjacent panels on an authored L bracket', async () => {
    const part = await authorPart({
      thickness: 1,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    expect(part.ok).toBe(true);
    if (!part.ok) return;
    const graph = buildFaceGraph(part.value.solid as Solid);

    const kinds = graph.nodes.map((n) => n.surface.kind);
    expect(kinds.filter((k) => k === 'plane').length).toBeGreaterThan(0);
    expect(kinds.filter((k) => k === 'cylinder').length).toBe(4);
    expect(graph.edges.length).toBeGreaterThan(0);
    for (const e of graph.edges) {
      expect(e.a).toBeLessThan(e.b);
      expect(e.sharedEdges.length).toBeGreaterThan(0);
      const na = graph.nodes[e.a];
      const nb = graph.nodes[e.b];
      expect(na).toBeDefined();
      expect(nb).toBeDefined();
      // Every tangent edge in this part joins a cylinder to a plane (bend tangent line).
      const pair = [na?.surface.kind, nb?.surface.kind].sort().join('-');
      expect(['cylinder-plane', 'plane-plane']).toContain(pair);
    }
    // Each bend cylinder is tangent to exactly two panel faces (its two shared edges).
    const cylinderNeighbours = new Map<number, number>();
    for (const e of graph.edges) {
      for (const idx of [e.a, e.b]) {
        if (graph.nodes[idx]?.surface.kind === 'cylinder') {
          cylinderNeighbours.set(idx, (cylinderNeighbours.get(idx) ?? 0) + 1);
        }
      }
    }
    for (const [, deg] of cylinderNeighbours) expect(deg).toBe(2);
  });
});

describe('rootComponent', () => {
  it('returns only the root face for a box (no tangent edges)', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const graph = buildFaceGraph(b);
    const root = selectRootFace(graph, b);
    const comp = rootComponent(graph, root);
    expect(comp.nodes).toEqual([root]);
    expect(comp.edges).toEqual([]);
  });

  it('collects the tangent-connected sheet side of an L bracket', async () => {
    const part = await authorPart({
      thickness: 1,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    expect(part.ok).toBe(true);
    if (!part.ok) return;
    const solid = part.value.solid as Solid;
    const graph = buildFaceGraph(solid);
    const root = selectRootFace(graph, solid);
    const comp = rootComponent(graph, root);
    const compSet = new Set(comp.nodes);

    // Root + 2 bend inner cylinders + 2 flange faces (top side of the sheet).
    expect(comp.nodes).toHaveLength(5);
    expect(compSet.has(root)).toBe(true);
    expect(comp.edges).toHaveLength(4);
    for (const e of comp.edges) {
      expect(compSet.has(e.a)).toBe(true);
      expect(compSet.has(e.b)).toBe(true);
    }
    const rootNode = graph.nodes[root];
    expect(rootNode?.surface.kind).toBe('plane');
    // The opposite (bottom) base face is NOT tangent-connected to the top face.
    const panels = detectFlatPanels(solid, graph, 1);
    const basePanel = panels.find((p) => p.repIndex === root || p.otherIndex === root);
    expect(basePanel).toBeDefined();
    if (basePanel !== undefined) {
      const mate = basePanel.repIndex === root ? basePanel.otherIndex : basePanel.repIndex;
      expect(compSet.has(mate)).toBe(false);
    }
    // The component holds exactly one cylinder per bend and both tangent edges of it.
    const cylInComp = comp.nodes.filter((i) => graph.nodes[i]?.surface.kind === 'cylinder');
    expect(cylInComp).toHaveLength(2);
  });

  it('starting from the opposite sheet side yields the other component', async () => {
    const part = await authorPart({
      thickness: 1,
      base: { length: 40, width: 40 },
      flanges: [{ id: 'f', length: 18, angleDeg: 90, rule, side: 'xmax' }],
    });
    expect(part.ok).toBe(true);
    if (!part.ok) return;
    const solid = part.value.solid as Solid;
    const graph = buildFaceGraph(solid);
    const panels = detectFlatPanels(solid, graph, 1);
    expect(panels).toHaveLength(2);
    const [p0, p1] = panels;
    expect(p0).toBeDefined();
    expect(p1).toBeDefined();
    if (p0 === undefined || p1 === undefined) return;
    const a = rootComponent(graph, p0.repIndex);
    // Pick the flange-panel side that is NOT in the base's component (the bottom sheet side).
    const otherSide = a.nodes.includes(p1.repIndex) ? p1.otherIndex : p1.repIndex;
    const b = rootComponent(graph, otherSide);
    expect(a.nodes).toHaveLength(3);
    expect(b.nodes).toHaveLength(3);
    expect(a.nodes.some((i) => b.nodes.includes(i))).toBe(false);
  });
});

describe('selectRootFace', () => {
  async function lSolid(): Promise<Solid> {
    const part = await authorPart({
      thickness: 1,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    if (!part.ok) throw new Error(part.error.message);
    return part.value.solid as Solid;
  }

  it('defaults to the largest planar face', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const gb = buildFaceGraph(b);
    const rb = selectRootFace(gb, b);
    const nb = gb.nodes[rb];
    expect(nb?.surface.kind).toBe('plane');
    expect(nb?.area).toBeCloseTo(400, 9);
    if (nb?.surface.kind === 'plane') expect(Math.abs(nb.surface.normal[2])).toBeCloseTo(1, 9);

    const solid = await lSolid();
    const graph = buildFaceGraph(solid);
    const root = selectRootFace(graph, solid);
    const maxArea = Math.max(
      ...graph.nodes.filter((n) => n.surface.kind === 'plane').map((n) => n.area)
    );
    expect(graph.nodes[root]?.surface.kind).toBe('plane');
    expect(graph.nodes[root]?.area).toBeCloseTo(maxArea, 6);
  });

  it('accepts an explicit face index and a point (+ normal) on a planar face', async () => {
    const solid = await lSolid();
    const graph = buildFaceGraph(solid);
    const root = selectRootFace(graph, solid);
    const optsIdx: UnfoldOptions = { rootFace: root };
    expect(selectRootFace(graph, solid, optsIdx)).toBe(root);

    const node = graph.nodes[root];
    if (node === undefined) return;
    const c = faceCentroid(node.face);
    const at: [number, number, number] = [c[0], c[1], c[2]];
    expect(selectRootFace(graph, solid, { rootFace: { at } })).toBe(root);
    expect(selectRootFace(graph, solid, { rootFace: { at, normal: [0, 0, 1] } })).toBe(root);
    // The normal filter is orientation-tolerant (parallel or anti-parallel to the plane normal).
    expect(selectRootFace(graph, solid, { rootFace: { at, normal: [0, 0, -1] } })).toBe(root);
    // A normal that is not parallel to the face is rejected.
    const wrongNormal = errorCodeOf(() =>
      selectRootFace(graph, solid, { rootFace: { at, normal: [1, 0, 0] } })
    );
    expect(wrongNormal).toBe('NO_ROOT_FACE');

    // A flange panel face index also works.
    const panels = detectFlatPanels(solid, graph, 1);
    const flange = panels.find((p) => Math.abs(Math.abs(p.normal[2]) - 1) > 0.5);
    expect(flange).toBeDefined();
    if (flange !== undefined) {
      expect(selectRootFace(graph, solid, { rootFace: flange.repIndex })).toBe(flange.repIndex);
    }
  });

  it('throws NO_ROOT_FACE for missing / non-planar / off-body root specifications', async () => {
    const solid = await lSolid();
    const graph = buildFaceGraph(solid);

    expect(errorCodeOf(() => selectRootFace(graph, solid, { rootFace: 9999 }))).toBe('NO_ROOT_FACE');
    expect(errorCodeOf(() => selectRootFace(graph, solid, { rootFace: -1 }))).toBe('NO_ROOT_FACE');
    const cyl = graph.nodes.find((n) => n.surface.kind === 'cylinder');
    expect(cyl).toBeDefined();
    if (cyl !== undefined) {
      expect(errorCodeOf(() => selectRootFace(graph, solid, { rootFace: cyl.index }))).toBe(
        'NO_ROOT_FACE'
      );
    }
    expect(
      errorCodeOf(() => selectRootFace(graph, solid, { rootFace: { at: [1000, 1000, 1000] } }))
    ).toBe('NO_ROOT_FACE');

    // A planar face not belonging to any flat panel is accepted by the selector itself;
    // panel membership is enforced by the unfold engine (see unfoldV2 tests).
    const panels = detectFlatPanels(solid, graph, 1);
    const panelFaces = new Set<number>();
    for (const p of panels) {
      panelFaces.add(p.repIndex);
      panelFaces.add(p.otherIndex);
    }
    const rim = graph.nodes.find((n) => n.surface.kind === 'plane' && !panelFaces.has(n.index));
    expect(rim).toBeDefined();
    if (rim !== undefined) {
      expect(selectRootFace(graph, solid, { rootFace: rim.index })).toBe(rim.index);
    }
  });

  it('a sphere graph has no planar face to select (NO_ROOT_FACE)', async () => {
    const sph = (await sphere({ radius: 8 })) as unknown as Solid;
    const graph = buildFaceGraph(sph);
    expect(graph.nodes.length).toBeGreaterThan(0);
    expect(graph.nodes.some((n) => n.surface.kind === 'plane')).toBe(false);
    expect(errorCodeOf(() => selectRootFace(graph, sph))).toBe('NO_ROOT_FACE');
  });
});
