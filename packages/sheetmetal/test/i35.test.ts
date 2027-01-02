import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initOCCT } from './setup.js';
import { I35_THICKNESS, reconstructI35 } from './fixtures/reconstruct-i35.js';
import { applyMatrix, measureVolume } from '@faicad/faijs/api';
import { readDXF } from '@faicad/faijs/dxf';
import { getBounds } from '../src/geometryOps.js';
import {
  fold,
  flatPatternToDXF,
  partToFlatInput,
  unfold,
  validatePart,
  type SheetMetalPart,
} from '../src/index.js';
import { compareStepFiles } from '@faicad/faijs/node';
import { brepOf } from '@faicad/faijs/sdk';
import { exportStepFromSolidsHighLevel } from '@faicad/faijs/occt-kernel/highLevelApi';

const FIXTURE_STEP = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/i35.step');

// Fixture baseline read from fixtures/i35.step (see test/fixtures/README.md).
const FIXTURE_VOLUME = 7.185277073991034;
const FIXTURE_BBOX = {
  xMin: 52.39999990005144,
  xMax: 55.600000100051,
  yMin: -1.5500001000000003,
  yMax: 2.453468952154,
  zMin: -12.4250001,
  zMax: -1.7174710291091821,
} as const;

// Canonical reconstruction frame -> fixture pose:
// Xref = 55.6 - x, Yref = 0.45 + z, Zref = -12.125 + y.
const CANONICAL_TO_FIXTURE = {
  linear: [-1, 0, 0, 0, 0, 1, 0, 1, 0],
  translation: [55.6, 0.45, -12.125],
} as const;

let part: SheetMetalPart;

beforeAll(async () => {
  await initOCCT();
  part = await reconstructI35();
}, 300000);

describe('S-08/S-09 i35 specimen — curl end and end-to-end acceptance', () => {
  it('models the 90 deg curl end with FlangeSpec r_inner=0.5 / r_outer=0.75 (no hem extension)', async () => {
    const curl = part.flanges.find((f) => f.id === 'curl');
    expect(curl, 'curl flange must be authored through FlangeSpec').toBeDefined();
    if (curl === undefined) return;
    expect(curl.angleDeg).toBeCloseTo(90, 12);
    expect(curl.rule.innerRadius).toBeCloseTo(0.5, 12);
    expect(curl.rule.innerRadius + part.thickness).toBeCloseTo(0.75, 12);
    expect(I35_THICKNESS).toBeCloseTo(0.25, 12);
    // S-08: no HemSpec extension or hem feature is used for the curl.
    expect((part.hems ?? []).length).toBe(0);
    expect(part.forms?.filter((f) => f.spec.kind === 'louver').length).toBe(2);

    const solid = part.solid;
    expect(solid, 'reconstructed part must have a folded solid').toBeDefined();
    if (solid === undefined) return;
    const posed = await applyMatrix(solid as never, CANONICAL_TO_FIXTURE as never);
    const bounds = getBounds(posed);
    // The curl end defines the fixture-pose outer envelope; assert both the
    // envelope (bbox) and volume against the fixture baseline.
    expect(Math.abs(bounds.xMin - FIXTURE_BBOX.xMin), `xMin diff=${Math.abs(bounds.xMin - FIXTURE_BBOX.xMin)}`).toBeLessThanOrEqual(0.05);
    expect(Math.abs(bounds.xMax - FIXTURE_BBOX.xMax), `xMax diff=${Math.abs(bounds.xMax - FIXTURE_BBOX.xMax)}`).toBeLessThanOrEqual(0.05);
    expect(Math.abs(bounds.yMin - FIXTURE_BBOX.yMin), `yMin diff=${Math.abs(bounds.yMin - FIXTURE_BBOX.yMin)}`).toBeLessThanOrEqual(0.05);
    expect(Math.abs(bounds.yMax - FIXTURE_BBOX.yMax), `yMax diff=${Math.abs(bounds.yMax - FIXTURE_BBOX.yMax)}`).toBeLessThanOrEqual(0.05);
    expect(Math.abs(bounds.zMin - FIXTURE_BBOX.zMin), `zMin diff=${Math.abs(bounds.zMin - FIXTURE_BBOX.zMin)}`).toBeLessThanOrEqual(0.05);
    expect(Math.abs(bounds.zMax - FIXTURE_BBOX.zMax), `zMax diff=${Math.abs(bounds.zMax - FIXTURE_BBOX.zMax)}`).toBeLessThanOrEqual(0.05);
    const vol = measureVolume(posed);
    const volRel = Math.abs(vol - FIXTURE_VOLUME) / FIXTURE_VOLUME;
    expect(volRel, `volume=${vol} ref=${FIXTURE_VOLUME} rel=${volRel}`).toBeLessThanOrEqual(0.005);
  });

  it('passes validatePart with zero INVALID_SOLID/COLLISION errors', () => {
    const warnings = validatePart(part);
    const errors = warnings.filter((w) => w.code === 'INVALID_SOLID' || w.code === 'COLLISION');
    expect(errors, `validatePart errors: ${JSON.stringify(errors)}`).toEqual([]);
    // The reference ear intentionally has r_inner=0.05 < thickness=0.25, so the
    // advisory MIN_RADIUS warning is expected; it is not a validation error.
    // P5 added advisory manufacturability checks (HOLE_TO_BEND / CUTOUT_SPACING);
    // only MIN_RADIUS and those new advisories are allowed here.
    const allowed = new Set(['MIN_RADIUS', 'HOLE_TO_BEND', 'CUTOUT_SPACING']);
    expect(warnings.every((w) => allowed.has(w.code))).toBe(true);
  });

  it('unfolds to a non-degenerate flat pattern without incomplete-detection errors', () => {
    const unfolded = unfold(part);
    expect(unfolded.ok, unfolded.ok ? '' : `unfold failed: ${JSON.stringify(unfolded.error)}`).toBe(true);
    if (!unfolded.ok) return;
    const { pattern, warnings } = unfolded.value;
    const forbidden = warnings.filter((w) => w.code === 'DETECTION_INCOMPLETE');
    expect(forbidden, `unfold warnings: ${JSON.stringify(warnings)}`).toEqual([]);
    expect(pattern.developedArea).toBeGreaterThan(0);
    expect(Number.isFinite(pattern.developedArea)).toBe(true);
    expect(pattern.bendLines.map((b) => b.id).sort()).toEqual(['arm', 'curl', 'ear']);
    expect(pattern.bendLines.map((b) => Math.round(b.angleDeg)).sort((a, b) => a - b)).toEqual([20, 90, 90]);
    expect(pattern.formHinges).toHaveLength(2);
    expect(pattern.formCuts).toHaveLength(2);
  });

  it('replays fold and keeps unfold-fold-unfold area within 1e-6 relative', async () => {
    const first = unfold(part);
    expect(first.ok, first.ok ? '' : JSON.stringify(first.error)).toBe(true);
    if (!first.ok) return;
    const flatInput = partToFlatInput(part);
    expect(flatInput.ok, flatInput.ok ? '' : `partToFlatInput failed: ${JSON.stringify(flatInput.error)}`).toBe(true);
    if (!flatInput.ok) return;
    const folded = await fold(flatInput.value);
    expect(folded.ok, folded.ok ? '' : `fold failed: ${JSON.stringify(folded.error)}`).toBe(true);
    if (!folded.ok) return;
    const second = unfold(folded.value);
    expect(second.ok, second.ok ? '' : `unfold after fold failed: ${JSON.stringify(second.error)}`).toBe(true);
    if (!second.ok) return;
    const area1 = first.value.pattern.developedArea;
    const area2 = second.value.pattern.developedArea;
    const rel = Math.abs(area2 - area1) / area1;
    expect(rel, `unfold-fold-unfold area drift: area1=${area1} area2=${area2} rel=${rel}`).toBeLessThanOrEqual(1e-6);
  });

  it('exports DXF with the expected bend-line count', () => {
    const unfolded = unfold(part);
    expect(unfolded.ok).toBe(true);
    if (!unfolded.ok) return;
    const dxf = flatPatternToDXF(unfolded.value.pattern);
    expect(dxf.ok, dxf.ok ? '' : `DXF failed: ${JSON.stringify(dxf.error)}`).toBe(true);
    if (!dxf.ok) return;
    const text = dxf.value;
    expect(text).toContain('SECTION');
    expect(text).toContain('OUTLINE');
    expect(text).toContain('BEND_LINES');
    expect(text).toContain('BEND_LINES');
    expect(text).toContain('FORM_CUTS');
    expect(text.trimEnd().endsWith('EOF')).toBe(true);
    const annotations = readDXF(text).query('MTEXT').filter((e) => e.type === 'MTEXT' && e.text.startsWith('∠'));
    expect(annotations, `DXF bend annotations: ${JSON.stringify(annotations)}`).toHaveLength(3);
  });

  it('matches fixtures/i35.step via compareStepFiles (EQUIVALENT, volume <= 0.5%, bbox <= 0.05 mm)', async () => {
    const solid = part.solid;
    expect(solid).toBeDefined();
    if (solid === undefined) return;
    const posed = await applyMatrix(solid as never, CANONICAL_TO_FIXTURE as never);
    const handle = brepOf(posed as never);
    expect(handle, 'posed solid must carry a BREP handle').toBeDefined();
    const step = await exportStepFromSolidsHighLevel([
      { solid: handle as never, name: 'i35-reference-reconstruction' },
    ] as never);
    const tmp = mkdtempSync(join(tmpdir(), 'faijs-sheetmetal-i35-'));
    const reconPath = join(tmp, 'i35-reconstructed.step');
    writeFileSync(reconPath, Buffer.from(step));
    try {
      const cmp = await compareStepFiles(FIXTURE_STEP, reconPath, {
        linearTolerance: 0.05,
        volumeRelativeTolerance: 0.005,
        // Bound the boolean residual below the 0.5% volume budget (0.0359 mm3)
        // while still requiring real boolean-difference evidence.
        booleanVolumeTolerance: 0.02,
      });
      const axisDiff = {
        xMin: Math.abs(cmp.bbox.a.xmin - cmp.bbox.b.xmin),
        xMax: Math.abs(cmp.bbox.a.xmax - cmp.bbox.b.xmax),
        yMin: Math.abs(cmp.bbox.a.ymin - cmp.bbox.b.ymin),
        yMax: Math.abs(cmp.bbox.a.ymax - cmp.bbox.b.ymax),
        zMin: Math.abs(cmp.bbox.a.zmin - cmp.bbox.b.zmin),
        zMax: Math.abs(cmp.bbox.a.zmax - cmp.bbox.b.zmax),
      };
      const volumeRel = Math.abs(cmp.volume.diff) / cmp.volume.a;
      const summary = [
        `compare equivalent=${cmp.equivalent}`,
        `bbox maxDiff=${cmp.bbox.maxDiff} axis=${JSON.stringify(axisDiff)}`,
        `volume a=${cmp.volume.a} b=${cmp.volume.b} diff=${cmp.volume.diff} rel=${volumeRel}`,
        `boolean aMinusB=${cmp.booleanDiff.aMinusB.volume} bMinusA=${cmp.booleanDiff.bMinusA.volume}`,
        `details=${cmp.details.join(' | ')}`,
      ].join('\n');
      expect(cmp.equivalent, summary).toBe(true);
      expect(volumeRel, summary).toBeLessThanOrEqual(0.005);
      expect(cmp.bbox.maxDiff, summary).toBeLessThanOrEqual(0.05);
      for (const [axis, diff] of Object.entries(axisDiff)) {
        expect(diff, `${summary}\naxis ${axis} diff=${diff}`).toBeLessThanOrEqual(0.05);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
