/**
 * P2 acceptance: planar profile base (outer loop + holes).
 *
 * Covers the acceptance matrix of the OCCT single-kernel implementation plan
 * (docs/plans/2026-12-23-sheetmetal-occt-single-kernel-implementation-plan.md
 * §6.1 / §8 P2): analytic area, outline segment count, hole loops, facade entry,
 * solid validity/volume, and the INVALID_BASE error paths.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isErr, isOk, measureVolume, isValid, unwrap } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { unfold } from '../src/unfoldFns.js';
import { sheetMetal } from '../src/facade.js';
import type { BaseSpec, Loop2D, Point2D, Segment2D, SheetMetalPart, UnfoldResultV2 } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

function sweepOfArc(a: Extract<Segment2D, { kind: 'arc' }>): number {
  const d = Math.hypot(a.start[0] - a.end[0], a.start[1] - a.end[1]);
  if (d <= 1e-9) return a.ccw ? 2 * Math.PI : -2 * Math.PI;
  const a0 = Math.atan2(a.start[1] - a.center[1], a.start[0] - a.center[0]);
  const a1 = Math.atan2(a.end[1] - a.center[1], a.end[0] - a.center[0]);
  let span = a1 - a0;
  while (span <= 0) span += 2 * Math.PI;
  while (span > 2 * Math.PI) span -= 2 * Math.PI;
  return a.ccw ? span : -(2 * Math.PI - span);
}

/** Exact signed area of a loop (CCW positive). */
function loopArea(loop: Loop2D): number {
  let area = 0;
  for (const s of loop) {
    if (s.kind === 'line') {
      area += 0.5 * (s.start[0] * s.end[1] - s.end[0] * s.start[1]);
    } else if (s.kind === 'arc') {
      const r = s.radius;
      const cx = s.center[0];
      const cy = s.center[1];
      const a0 = Math.atan2(s.start[1] - cy, s.start[0] - cx);
      const sw = sweepOfArc(s);
      const a1 = a0 + sw;
      area +=
        0.5 *
        (r * cx * (Math.sin(a1) - Math.sin(a0)) - r * cy * (Math.cos(a1) - Math.cos(a0)) + r * r * sw);
    } else {
      const pts = s.points;
      for (let i = 0; i + 1 < pts.length; i += 1) {
        const a = pts[i] as Point2D;
        const b = pts[i + 1] as Point2D;
        area += 0.5 * (a[0] * b[1] - b[0] * a[1]);
      }
    }
  }
  return area;
}

/** Rounded rectangle 60×40 with corner radius r, CCW from the bottom-left tangent point. */
function roundedRect60x40(r: number): Loop2D {
  const q = (r * Math.SQRT1_2);
  return [
    { kind: 'line', start: [r, 0], end: [60 - r, 0] },
    { kind: 'arc', center: [60 - r, r], radius: r, start: [60 - r, 0], end: [60, r], mid: [60 - r + q, r - q], ccw: true },
    { kind: 'line', start: [60, r], end: [60, 40 - r] },
    { kind: 'arc', center: [60 - r, 40 - r], radius: r, start: [60, 40 - r], end: [60 - r, 40], mid: [60 - r + q, 40 - r + q], ccw: true },
    { kind: 'line', start: [60 - r, 40], end: [r, 40] },
    { kind: 'arc', center: [r, 40 - r], radius: r, start: [r, 40], end: [0, 40 - r], mid: [r - q, 40 - r + q], ccw: true },
    { kind: 'line', start: [0, 40 - r], end: [0, r] },
    { kind: 'arc', center: [r, r], radius: r, start: [0, r], end: [r, 0], mid: [r - q, r - q], ccw: true },
  ];
}

function circleLoop(center: Point2D, radius: number, ccw: boolean): Loop2D {
  const right: Point2D = [center[0] + radius, center[1]];
  const left: Point2D = [center[0] - radius, center[1]];
  return [
    {
      kind: 'arc',
      center: [...center] as Point2D,
      radius,
      start: right,
      end: right,
      mid: left,
      ccw,
    },
  ];
}

function rectLoop(x0: number, y0: number, x1: number, y1: number): Loop2D {
  return [
    { kind: 'line', start: [x0, y0], end: [x1, y0] },
    { kind: 'line', start: [x1, y0], end: [x1, y1] },
    { kind: 'line', start: [x1, y1], end: [x0, y1] },
    { kind: 'line', start: [x0, y1], end: [x0, y0] },
  ];
}

const T = 1.5;
const R = 5;

function baseKind(spec: BaseSpec | undefined): string | undefined {
  if (spec === undefined) return undefined;
  return (spec as { kind?: string }).kind ?? 'flat';
}

describe('P2 profile base', () => {
  it('authors and unfolds a rounded rectangle with a circular hole to the analytic area', async () => {
    const outer = roundedRect60x40(R);
    const hole = circleLoop([20, 20], 4, true);
    const res = await authorPart({ thickness: T, base: { kind: 'profile', loops: [outer, hole] }, flanges: [] });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const part = res.value;
    expect(part.baseLength).toBeCloseTo(60, 9);
    expect(part.width).toBeCloseTo(40, 9);
    expect(baseKind(part.baseSpec)).toBe('profile');
    expect(part.solid).toBeDefined();
    expect(isValid(part.solid!)).toBe(true);

    const expectedOuter = 60 * 40 - (4 - Math.PI) * R * R;
    const expectedHole = Math.PI * 16;
    const expectedArea = expectedOuter - expectedHole;
    expect(measureVolume(part.solid!)).toBeCloseTo(expectedArea * T, 4);

    const flatRes = unfold(part);
    expect(isOk(flatRes), isOk(flatRes) ? '' : JSON.stringify(flatRes.error)).toBe(true);
    if (!flatRes.ok) return;
    const flat = flatRes.value as UnfoldResultV2;
    const rel = Math.abs(flat.pattern.developedArea - expectedArea) / expectedArea;
    expect(rel, `area=${flat.pattern.developedArea} expected=${expectedArea} rel=${rel}`).toBeLessThanOrEqual(1e-6);
    expect(flat.report.totalFlatSize[0]).toBeCloseTo(60, 6);
    expect(flat.report.totalFlatSize[1]).toBeCloseTo(40, 6);
    expect(flat.loops).toHaveLength(2);
    expect(flat.outlineLoop).toHaveLength(8);
    expect(flat.holeLoops).toHaveLength(1);
    expect(loopArea(flat.outlineLoop)).toBeCloseTo(expectedOuter, 6);
    expect(Math.abs(loopArea(flat.holeLoops[0]!))).toBeCloseTo(expectedHole, 6);
    expect(flat.diagnostics.thickness?.value).toBeCloseTo(T, 6);
  });

  it('unfolds a plain rectangular profile loop with 4 outline segments', async () => {
    const res = await authorPart({ thickness: 1, base: { kind: 'profile', loops: [rectLoop(0, 0, 50, 30)] }, flanges: [] });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const flatRes = unfold(res.value);
    expect(isOk(flatRes), isOk(flatRes) ? '' : JSON.stringify(flatRes.error)).toBe(true);
    if (!flatRes.ok) return;
    const flat = flatRes.value as UnfoldResultV2;
    expect(flat.pattern.developedArea).toBeCloseTo(1500, 6);
    expect(flat.outlineLoop).toHaveLength(4);
    expect(flat.holeLoops).toHaveLength(0);
    expect(flat.report.totalFlatSize[0]).toBeCloseTo(50, 6);
    expect(flat.report.totalFlatSize[1]).toBeCloseTo(30, 6);
  });

  it('normalizes the loop origin to (0,0) and supports multiple holes', async () => {
    const rect = rectLoop(10, 20, 70, 60); // lives in a shifted frame
    const h1 = circleLoop([30, 35], 3, true);
    const h2 = rectLoop(45, 30, 55, 40);
    const res = await authorPart({ thickness: 1, base: { kind: 'profile', loops: [rect, h1, h2] }, flanges: [] });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    expect(res.value.baseLength).toBeCloseTo(60, 9);
    expect(res.value.width).toBeCloseTo(40, 9);
    const spec = res.value.baseSpec;
    if (spec === undefined || !('loops' in spec)) throw new Error('expected profile base spec');
    const xMin = Math.min(...spec.loops.flatMap((l) => l.map((s) => Math.min(s.start[0], s.end[0]))));
    const yMin = Math.min(...spec.loops.flatMap((l) => l.map((s) => Math.min(s.start[1], s.end[1]))));
    expect(xMin).toBeCloseTo(0, 9);
    expect(yMin).toBeCloseTo(0, 9);

    const flatRes = unfold(res.value);
    expect(isOk(flatRes), isOk(flatRes) ? '' : JSON.stringify(flatRes.error)).toBe(true);
    if (!flatRes.ok) return;
    const flat = flatRes.value as UnfoldResultV2;
    const expected = 60 * 40 - Math.PI * 9 - 100;
    expect(flat.pattern.developedArea).toBeCloseTo(expected, 6);
    expect(flat.loops).toHaveLength(3);
    expect(flat.holeLoops).toHaveLength(2);
  });

  it('reaches the same part through the fluent facade profileBase() entry', async () => {
    const loops: Loop2D[] = [roundedRect60x40(R), circleLoop([20, 20], 4, true)];
    const handle = await sheetMetal({ length: 1, width: 1 }, T).profileBase(loops).build();
    const part: SheetMetalPart = handle.get();
    expect(baseKind(part.baseSpec)).toBe('profile');
    expect(part.baseLength).toBeCloseTo(60, 9);
    expect(part.width).toBeCloseTo(40, 9);
    const flat = handle.unfold() as UnfoldResultV2;
    const expected = 60 * 40 - (4 - Math.PI) * R * R - Math.PI * 16;
    expect(flat.pattern.developedArea).toBeCloseTo(expected, 6);
    expect(flat.loops).toHaveLength(2);
  });

  it('rejects malformed profile bases with INVALID_BASE', async () => {
    const cases: { name: string; loops: Loop2D[] }[] = [
      { name: 'empty loops', loops: [] },
      {
        name: 'unclosed loop',
        loops: [
          [
            { kind: 'line', start: [0, 0], end: [40, 0] },
            { kind: 'line', start: [40, 0], end: [40, 30] },
            { kind: 'line', start: [40, 30], end: [0, 30] },
            { kind: 'line', start: [0, 30], end: [0, 1] },
          ],
        ],
      },
      {
        name: 'zero-width loop',
        loops: [
          [
            { kind: 'line', start: [0, 0], end: [40, 0] },
            { kind: 'line', start: [40, 0], end: [40, 0] },
            { kind: 'line', start: [40, 0], end: [0, 0] },
            { kind: 'line', start: [0, 0], end: [0, 0] },
          ],
        ],
      },
      {
        name: 'hole as large as the outline',
        loops: [rectLoop(0, 0, 10, 10), rectLoop(0, 0, 12, 12)],
      },
      {
        name: 'non-finite coordinates',
        loops: [
          [
            { kind: 'line', start: [0, 0], end: [Number.NaN, 0] },
            { kind: 'line', start: [Number.NaN, 0], end: [0, 10] },
            { kind: 'line', start: [0, 10], end: [0, 0] },
          ],
        ],
      },
      {
        name: 'arc with non-positive radius',
        loops: [
          [
            { kind: 'arc', center: [0, 0], radius: 0, start: [0, 0], end: [0, 0], mid: [0, 0], ccw: true },
          ],
        ],
      },
    ];
    for (const c of cases) {
      const r = await authorPart({ thickness: 1, base: { kind: 'profile', loops: c.loops }, flanges: [] });
      expect(isErr(r), `${c.name}: expected error`).toBe(true);
      if (isErr(r)) expect(r.error.code, `${c.name}: code`).toBe('INVALID_BASE');
    }
  });

  it('rejects an unknown base kind with INVALID_BASE', async () => {
    const r = await authorPart({
      thickness: 1,
      base: { kind: 'bogus', length: 10, width: 10 } as unknown as BaseSpec,
      flanges: [],
    });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.code).toBe('INVALID_BASE');
  });

  it('keeps the legacy flat base behavior (no kind field) intact', async () => {
    const part = unwrap(await authorPart({ thickness: 1, base: { length: 40, width: 30 }, flanges: [] }));
    expect(part.baseSpec).toEqual({ length: 40, width: 30 });
    expect(part.baseLength).toBe(40);
    expect(part.width).toBe(30);
  });
});