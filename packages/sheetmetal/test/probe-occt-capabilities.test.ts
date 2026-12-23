/**
 * P0 probe: verifies the OCCT platform face exposes every capability the
 * kernel layer relies on, and records the concrete parameter shapes the
 * analysis layer consumes (surfaceData frames, uv bounds, curve kinds).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { authorPart } from '../src/authorFns.js';
import {
  getSheetMetalKernel,
  rawHandle,
  SHEETMETAL_OCCT_METHODS,
} from '../src/kernel/occt.js';
import { describeSurface, classifySurface, uvDomain } from '../src/kernel/surface.js';
import { edgeCurve } from '../src/kernel/edge2d.js';
import { facesOf, edgesOf, sharedEdgeList, faceIndexMap, faceSignature } from '../src/kernel/topology.js';
import { box } from '@faicad/faijs/api';

beforeAll(async () => {
  await initOCCT();
}, 60000);

describe('P0 probe — OCCT platform face', () => {
  it('exposes every whitelisted platform method', () => {
    const { l1, occt } = getSheetMetalKernel();
    expect(l1).toBeDefined();
    for (const name of SHEETMETAL_OCCT_METHODS) {
      expect(typeof (occt as unknown as Record<string, unknown>)[name], name).toBe('function');
    }
  });

  it('reads analytic surface parameters from an authored bend part', async () => {
    const part = await authorPart({
      thickness: 1,
      base: { length: 30, width: 10 },
      flanges: [{ id: 'f1', length: 20, angleDeg: 90, rule: { innerRadius: 2, kFactor: 0.5 } }],
    });
    expect(part.ok).toBe(true);
    if (!part.ok) return;
    const solid = part.value.solid;
    expect(solid).toBeDefined();
    if (solid === undefined) return;

    const faces = facesOf(solid);
    expect(faces.length).toBeGreaterThanOrEqual(6);
    const props = faces.map((f) => describeSurface(f));
    const kinds = props.map((p) => p.kind);
    expect(kinds).toContain('plane');
    expect(kinds).toContain('cylinder');

    const cyl = props.find((p) => p.kind === 'cylinder');
    expect(cyl).toBeDefined();
    if (cyl !== undefined && cyl.kind === 'cylinder') {
      expect(cyl.radius).toBeGreaterThan(0);
      expect(Math.abs(cyl.axisDir[1])).toBeCloseTo(1, 6);
      expect(cyl.uMax).toBeGreaterThan(cyl.uMin);
      expect(cyl.vMax).toBeGreaterThan(cyl.vMin);
    }
    const plane = props.find((p) => p.kind === 'plane');
    expect(plane).toBeDefined();
    if (plane !== undefined && plane.kind === 'plane') {
      expect(Math.hypot(...plane.normal)).toBeCloseTo(1, 9);
    }

    // Two faces of the base panel are antiparallel planes 1 mm apart.
    const baseFaces = faces.filter((f) => classifySurface(f) === 'plane');
    expect(baseFaces.length).toBeGreaterThanOrEqual(2);

    // Every face has a UV domain and at least one edge.
    for (const f of faces) {
      const uv = uvDomain(f);
      expect(uv.uMax).toBeGreaterThanOrEqual(uv.uMin);
      expect(edgesOf(f).length).toBeGreaterThan(0);
    }
  });

  it('reads edge curve data and shared edges / face identity', async () => {
    const b = (await box({ width: 20, depth: 10, height: 2 })) as never;
    const faces = facesOf(b);
    expect(faces.length).toBe(6);
    const e = edgesOf(faces[0] as never)[0];
    expect(e).toBeDefined();
    if (e === undefined) return;
    const info = edgeCurve(e);
    expect(info.kind).toBe('line');
    expect(info.length).toBeGreaterThan(0);
    expect(info.first).not.toBeCloseTo(info.last, 9);

    // Adjacent faces share at least one edge.
    let shared = 0;
    for (let i = 0; i < faces.length; i += 1) {
      for (let j = i + 1; j < faces.length; j += 1) {
        shared += sharedEdgeList(faces[i]!, faces[j]!, b).length;
      }
    }
    expect(shared).toBeGreaterThan(0);

    const idx = faceIndexMap(b);
    expect(idx.get(faces[0]!)).toBe(0);
    const sig = faceSignature(faces[0]!, b);
    expect(sig.index).toBe(0);
    expect(sig.area).toBeGreaterThan(0);
  });

  it('surfaces queries needed by the V2 unfold return exact data', async () => {
    const { occt } = getSheetMetalKernel();
    const b = await box({ width: 20, depth: 10, height: 2 });
    const faces = facesOf(b as never);
    const f = faces[0]!;
    const h = rawHandle(f);
    const uv = occt.uvBounds(h as never);
    const p = occt.pointOnSurface(h as never, 0.5 * (uv.uMin + uv.uMax), 0.5 * (uv.vMin + uv.vMax));
    expect(Number.isFinite(p.x)).toBe(true);
    const uv2 = occt.uvFromPoint(h as never, p);
    expect(Number.isFinite(uv2.u)).toBe(true);
    const n = occt.surfaceNormal(h as never, 0.5 * (uv.uMin + uv.uMax), 0.5 * (uv.vMin + uv.vMax));
    const off = { x: p.x + n.x * 5, y: p.y + n.y * 5, z: p.z + n.z * 5 };
    const proj = occt.projectPointOnFace(h as never, off);
    expect(Math.hypot(proj.x - p.x, proj.y - p.y, proj.z - p.z)).toBeLessThan(1e-6);
    const data = occt.surfaceData(h as never) as Record<string, unknown>;
    expect(data.kind).toBe('plane');
    const cyl = occt.getFaceCylinderData(h as never);
    expect(cyl).toBeNull();
  });
});
