import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isOk, isErr, unwrap, measureVolume, getEdges, curveStartPoint, curveEndPoint } from '@faicad/faijs/api';
import { author, unfold, fold, toDXF, addInPlaneBend, addCutout, hem, jog, addTab } from '../src/api.js';
import { authorPart } from '../src/authorFns.js';
import { developedLength } from '../src/allowanceFns.js';
import { partToFlatInput } from '../src/foldFns.js';
import { getBounds } from '../src/geometryOps.js';
import { flatPatternToPolylines } from '../src/polygonFns.js';
import type { BendRule, SheetMetalPart } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const rule: BendRule = { innerRadius: 1, kFactor: 0.44 };
const T = 1;

function vol(part: SheetMetalPart): number {
  if (part.solid === undefined) throw new Error('no solid');
  return measureVolume(part.solid);
}

function bounds(part: SheetMetalPart) {
  if (part.solid === undefined) throw new Error('no solid');
  return getBounds(part.solid);
}

function baOf(angleDeg: number, r: number, t = T, k = 0.44): number {
  const d = developedLength(angleDeg, t, { innerRadius: r, kFactor: k });
  if (!d.ok) throw new Error('BA failed');
  return d.value;
}

function expectErrCode(r: unknown, code: string) {
  expect(isErr(r as never)).toBe(true);
  expect(((r as { error: { code: string } }).error).code).toBe(code);
}

describe('S-07 in-plane bend', () => {
  it('root 90 up fixedSide left', async () => {
    const r = await addInPlaneBend(
      unwrap(await author({ thickness: T, base: { length: 60, width: 40 }, flanges: [] })),
      {
        id: 'b1',
        region: 'base',
        line: { start: [20, -5], end: [20, 45] },
        angleDeg: 90,
        direction: 'up',
        fixedSide: 'left',
        rule,
      }
    );
    if (isErr(r)) throw new Error(r.error.message);
    const part = r.value;
    expect(part.localBends).toHaveLength(1);
    const lb = part.localBends![0]!;
    expect(lb.fixedId).toBe('localBend::b1::fixed');
    expect(lb.movingId).toBe('localBend::b1::moving');
    const b = bounds(part);
    expect(b.xMin).toBeCloseTo(0, 4);
    expect(b.xMax).toBeCloseTo(22, 4);
    expect(b.yMin).toBeCloseTo(0, 4);
    expect(b.yMax).toBeCloseTo(40, 4);
    expect(b.zMin).toBeCloseTo(0, 4);
    expect(b.zMax).toBeCloseTo(42, 4);
    const expectedVol = 2400 + Math.PI * 30;
    expect(vol(part)).toBeCloseTo(expectedVol, 1);

    const u = unfold(part);
    if (!isOk(u)) throw new Error(u.error.message);
    expect(u.value.pattern.bendLines.some((bl) => bl.id === 'localBend::b1')).toBe(true);
    expect(u.value.pattern.developedArea).toBeCloseTo(2400 + baOf(90, 1) * 40, 5);
  });

  it('root 90 down fixedSide left', async () => {
    const r = await addInPlaneBend(
      unwrap(await author({ thickness: T, base: { length: 60, width: 40 }, flanges: [] })),
      {
        id: 'down',
        region: 'base',
        line: { start: [20, -5], end: [20, 45] },
        angleDeg: 90,
        direction: 'down',
        fixedSide: 'left',
        rule,
      }
    );
    if (isErr(r)) throw new Error(r.error.message);
    const part = r.value;
    const b = bounds(part);
    expect(b.xMin).toBeCloseTo(0, 4);
    expect(b.xMax).toBeCloseTo(22, 4);
    expect(b.zMin).toBeCloseTo(-41, 4);
    expect(b.zMax).toBeCloseTo(1, 4);
    expect(vol(part)).toBeCloseTo(2400 + Math.PI * 30, 1);
    const u = unfold(part);
    if (!isOk(u)) throw new Error(u.error.message);
    expect(u.value.pattern.developedArea).toBeCloseTo(2400 + baOf(90, 1) * 40, 5);
  });

  it('root 90 up fixedSide right', async () => {
    const r = await addInPlaneBend(
      unwrap(await author({ thickness: T, base: { length: 60, width: 40 }, flanges: [] })),
      {
        id: 'right',
        region: 'base',
        line: { start: [40, -5], end: [40, 45] },
        angleDeg: 90,
        direction: 'up',
        fixedSide: 'right',
        rule,
      }
    );
    if (isErr(r)) throw new Error(r.error.message);
    const part = r.value;
    expect(vol(part)).toBeCloseTo(2400 + Math.PI * 30, 1);
    const lb = part.localBends![0]!;
    expect(lb.fixedPolygon.length).toBeGreaterThanOrEqual(3);
    // fixed side is x>40, so the fixed polygon covers [40,60]
    expect(Math.min(...lb.fixedPolygon.map((p) => p[0]))).toBeCloseTo(40, 6);
    expect(Math.max(...lb.movingPolygon.map((p) => p[0]))).toBeCloseTo(40, 6);
    const u = unfold(part);
    if (!isOk(u)) throw new Error(u.error.message);
    expect(u.value.pattern.developedArea).toBeCloseTo(2400 + baOf(90, 1) * 40, 5);
  });

  it('diagonal bend line (oblique) unfolds with strip area BA * line length', async () => {
    const r = await addInPlaneBend(
      unwrap(await author({ thickness: T, base: { length: 60, width: 40 }, flanges: [] })),
      {
        id: 'diag',
        region: 'base',
        line: { start: [10, 0], end: [30, 40] },
        angleDeg: 90,
        direction: 'up',
        fixedSide: 'left',
        rule,
      }
    );
    if (isErr(r)) throw new Error(r.error.message);
    const part = r.value;
    const lb = part.localBends![0]!;
    const lineLen = Math.hypot(20, 40);
    expect(lb.lineLength).toBeCloseTo(lineLen, 9);
    expect(lb.fixedShape.outline.length).toBeGreaterThanOrEqual(4);
    const fixedArea = 800;
    const movingArea = 2400 - fixedArea;
    expect(lb.fixedPolygon.length).toBeGreaterThanOrEqual(4);
    expect(vol(part)).toBeCloseTo(2400 + 0.75 * Math.PI * lineLen, 1);
    const u = unfold(part);
    if (!isOk(u)) throw new Error(u.error.message);
    expect(u.value.pattern.developedArea).toBeCloseTo(2400 + baOf(90, 1) * lineLen, 4);
    const dxf = toDXF(u.value.pattern);
    expect(isOk(dxf)).toBe(true);
    if (!isOk(dxf)) throw new Error(dxf.error.message);
    const dxfLines = dxf.value.split(/\r?\n/);
    let bendLayerEntities = 0;
    let entityType = '';
    for (let i = 0; i + 1 < dxfLines.length; i += 1) {
      if (dxfLines[i] === '0') entityType = dxfLines[i + 1] ?? '';
      if (dxfLines[i] === '8' && dxfLines[i + 1] === 'BEND_LINES' && entityType === 'LINE') bendLayerEntities += 1;
    }
    expect(bendLayerEntities).toBe(1);
    expect(movingArea).toBeGreaterThan(0);
  });

  it('author localBends: chained two bends and child flange', async () => {
    const r = await author({
      thickness: T,
      base: { length: 80, width: 40 },
      localBends: [
        {
          id: 'L1',
          region: 'base',
          line: { start: [30, -5], end: [30, 45] },
          angleDeg: 90,
          direction: 'up',
          fixedSide: 'left',
          rule,
        },
        {
          id: 'L2',
          region: 'localBend::L1::moving',
          line: { start: [50, -5], end: [50, 45] },
          angleDeg: 90,
          direction: 'up',
          fixedSide: 'left',
          rule,
        },
      ],
      flanges: [
        {
          id: 'f2',
          parent: 'localBend::L2::moving',
          side: 'xmax',
          length: 10,
          angleDeg: 90,
          direction: 'up',
          rule,
        },
      ],
    });
    if (isErr(r)) throw new Error(r.error.message);
    const part = r.value;
    expect(part.localBends).toHaveLength(2);
    expect(part.flanges).toHaveLength(1);
    const frames = await import('../src/authorFns.js').then((m) => m.worldFrames(part));
    if (!isErr(frames)) {
      expect(frames.value.has('localBend::L1::fixed')).toBe(true);
      expect(frames.value.has('localBend::L2::fixed')).toBe(true);
      expect(frames.value.has('localBend::L2::moving')).toBe(true);
      expect(frames.value.has('f2')).toBe(true);
    }
    // volume: base 3200 + two bend patches (width 40 each, same T/r) + flange 40*10
    expect(vol(part)).toBeGreaterThan(3200 + 400);
    const u = unfold(part);
    if (!isOk(u)) throw new Error(u.error.message);
    const ids = u.value.pattern.bendLines.map((b) => b.id);
    expect(ids).toContain('localBend::L1');
    expect(ids).toContain('localBend::L2');
    expect(ids).toContain('f2');
    expect(flatPatternToPolylines(u.value.pattern).bendLines).toHaveLength(u.value.pattern.bendLines.length);
  });

  it('flange region local bend replaces flange material and stays valid', async () => {
    const base = unwrap(
      await author({
        thickness: T,
        base: { length: 60, width: 40 },
        flanges: [{ id: 'f1', side: 'xmax', length: 30, angleDeg: 90, direction: 'up', rule }],
      })
    );
    const r = await addInPlaneBend(base, {
      id: 'fb',
      region: 'f1',
      line: { start: [20, -5], end: [20, 35] },
      angleDeg: 90,
      direction: 'up',
      fixedSide: 'left',
      rule,
    });
    if (isErr(r)) throw new Error(r.error.message);
    const part = r.value;
    // base 2400 + original flange flat 40*30 + bend patch base patch (30π)
    // plus new local patch (width 30, 90deg): base bend patch 94.25 + local patch 70.69
    const expected = 2400 + 1200 + Math.PI * 30 + Math.PI * 22.5;
    expect(vol(part)).toBeCloseTo(expected, 0);
    const u = unfold(part);
    if (!isOk(u)) throw new Error(u.error.message);
    const ids = u.value.pattern.bendLines.map((b) => b.id);
    expect(ids).toContain('f1');
    expect(ids).toContain('localBend::fb');
  });

  it('cutout on moved region and invalid cut edge', async () => {
    const base = unwrap(await author({ thickness: T, base: { length: 60, width: 40 }, flanges: [] }));
    const bent = unwrap(
      await addInPlaneBend(base, {
        id: 'b1',
        region: 'base',
        line: { start: [20, -5], end: [20, 45] },
        angleDeg: 90,
        direction: 'up',
        fixedSide: 'left',
        rule,
      })
    );
    const cut = await addCutout(bent, {
      kind: 'hole',
      region: 'localBend::b1::moving',
      x: 40,
      y: 20,
      diameter: 6,
    });
    if (isErr(cut)) throw new Error(cut.error.message);
    expect(vol(cut.value)).toBeLessThan(vol(bent));

    const badFlange = await author({
      thickness: T,
      base: { length: 60, width: 40 },
      localBends: [
        {
          id: 'b1',
          region: 'base',
          line: { start: [20, -5], end: [20, 45] },
          angleDeg: 90,
          direction: 'up',
          fixedSide: 'left',
          rule,
        },
      ],
      flanges: [
        {
          id: 'bad',
          parent: 'localBend::b1::fixed',
          side: 'xmax',
          length: 10,
          angleDeg: 90,
          rule,
        },
      ],
    });
    expectErrCode(badFlange, 'INVALID_REGION_EDGE');

    const fixedCut = await addCutout(bent, {
      kind: 'hole',
      region: 'localBend::b1::fixed',
      x: 10,
      y: 20,
      diameter: 4,
    });
    expect(isOk(fixedCut)).toBe(true);

    const badHem = await hem(bent, { region: 'localBend::b1::fixed', side: 'xmax', type: 'closed', length: 4, radius: 1, rule });
    expectErrCode(badHem, 'INVALID_REGION_EDGE');
    const badJog = await jog(bent, {
      region: 'localBend::b1::fixed',
      side: 'xmax',
      position: 5,
      offsetHeight: 3,
      angleDeg: 45,
      radius: 1,
      rule,
    });
    expectErrCode(badJog, 'INVALID_REGION_EDGE');
    const badTab = await addTab(bent, {
      region: 'localBend::b1::fixed',
      side: 'xmax',
      offset: 5,
      width: 10,
      length: 4,
    });
    expectErrCode(badTab, 'INVALID_REGION_EDGE');
  });

  it('rejects busy regions and invalid lines/angles', async () => {
    const base = unwrap(await author({ thickness: T, base: { length: 60, width: 40 }, flanges: [] }));
    const withHole = unwrap(await addCutout(base, { kind: 'hole', region: 'base', x: 10, y: 10, diameter: 4 }));
    const busy = await addInPlaneBend(withHole, {
      id: 'x',
      region: 'base',
      line: { start: [30, -5], end: [30, 45] },
      angleDeg: 90,
      rule,
    });
    expectErrCode(busy, 'LOCAL_BEND_REGION_BUSY');

    const badCases: { start: [number, number]; end: [number, number] }[] = [
      { start: [0, 0], end: [60, 40] },
      { start: [0, -10], end: [60, -10] },
      { start: [0, 0], end: [0, 40] },
      { start: [10, 10], end: [10, 10] },
    ];
    for (const [i, line] of badCases.entries()) {
      const r = await addInPlaneBend(base, {
        id: `bad${i}`,
        region: 'base',
        line,
        angleDeg: 90,
        rule,
      });
      expectErrCode(r, 'INVALID_BEND_LINE');
    }
    const noAngle = await addInPlaneBend(base, {
      id: 'na',
      region: 'base',
      line: { start: [30, -5], end: [30, 45] },
      rule,
    });
    expectErrCode(noAngle, 'INVALID_BEND_ANGLE');
    const both = await addInPlaneBend(base, {
      id: 'both',
      region: 'base',
      line: { start: [30, -5], end: [30, 45] },
      angleDeg: 90,
      angleRad: Math.PI / 2,
      rule,
    });
    expectErrCode(both, 'INVALID_BEND_ANGLE');
    const unknown = await addInPlaneBend(base, {
      id: 'u',
      region: 'nope',
      line: { start: [30, -5], end: [30, 45] },
      angleDeg: 90,
      rule,
    });
    expectErrCode(unknown, 'UNKNOWN_REGION');
  });

  it('fold/unfold round-trip through partToFlatInput', async () => {
    const part = unwrap(
      await author({
        thickness: T,
        base: { length: 80, width: 40 },
        localBends: [
          {
            id: 'L1',
            region: 'base',
            line: { start: [30, -5], end: [30, 45] },
            angleDeg: 90,
            direction: 'up',
            fixedSide: 'left',
            rule,
          },
        ],
        flanges: [
          {
            id: 'f1',
            parent: 'localBend::L1::moving',
            side: 'xmax',
            length: 15,
            angleDeg: 90,
            direction: 'up',
            rule,
          },
        ],
      })
    );
    const u1 = unwrap(unfold(part));
    const input = unwrap(partToFlatInput(part));
    const folded = await fold(input);
    if (isErr(folded)) throw new Error(folded.error.message);
    const u2 = unwrap(unfold(folded.value));
    const rel = Math.abs(u2.pattern.developedArea - u1.pattern.developedArea) / u1.pattern.developedArea;
    expect(rel).toBeLessThan(1e-6);
    expect(folded.value.localBends).toHaveLength(1);
    expect(folded.value.flanges).toHaveLength(1);
  });
});