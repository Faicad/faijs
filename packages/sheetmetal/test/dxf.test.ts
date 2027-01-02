import { describe, it, expect, beforeAll } from 'vitest';
import { readDXF } from '@faicad/faijs/dxf';
import { initOCCT } from './setup.js';
import { unfold } from '../src/unfoldFns.js';
import { flatPatternToDXF, multiPatternToDXF } from '../src/dxfFns.js';
import type { BendRule, FlatPattern, SheetMetalPart } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

function rule(kFactor: number, innerRadius: number): BendRule {
  return { innerRadius, kFactor };
}

function makePart(direction: 'up' | 'down'): SheetMetalPart {
  return {
    thickness: 1.0,
    baseLength: 30,
    width: 20,
    flanges: [
      {
        id: 'flange-1',
        baseEdge: { kind: 'index', faceIndex: 0, edgeIndex: 0 },
        length: 20,
        lengthEnd: 20,
        span: 20,
        angleDeg: 90,
        angleRad: Math.PI / 2,
        rule: rule(0.44, 1.0),
      },
    ],
    bends: [
      {
        id: 'flange-1',
        axisOrigin: [0, 0, 0],
        axisDir: [0, 1, 0],
        angleDeg: 90,
        angleRad: Math.PI / 2,
        direction,
        rule: rule(0.44, 1.0),
      },
    ],
  };
}

function unfoldPattern(direction: 'up' | 'down'): FlatPattern {
  const result = unfold(makePart(direction));
  if (!result.ok) throw new Error('unfold failed');
  return result.value.pattern;
}

describe('flatPatternToDXF — structure', () => {
  it('emits the required SECTIONs and EOF', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const dxf = r.value;
    expect(dxf).toContain('SECTION');
    expect(dxf).toContain('HEADER');
    expect(dxf).toContain('TABLES');
    expect(dxf).toContain('ENTITIES');
    expect(dxf).toContain('ENDSEC');
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
  });

  it('sets INSUNITS=4 (mm) in the header', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toContain('$INSUNITS');
    const lines = r.value.split('\n');
    const idx = lines.indexOf('$INSUNITS');
    expect(idx).toBeGreaterThan(-1);
    expect(lines[idx + 2]).toBe('4');
  });

  it('declares the fabrication layers OUTLINE / HOLES / BEND_LINES / FORM_CUTS / TEXT', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    for (const layer of ['OUTLINE', 'HOLES', 'BEND_LINES', 'FORM_CUTS', 'TEXT']) {
      expect(r.value).toContain(layer);
    }
  });

  it('LAYER table includes default layer 0 plus the five fabrication layers', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const back = readDXF(r.value);
    expect(back.layers.list().map((l) => l.name)).toEqual([
      '0', 'OUTLINE', 'HOLES', 'BEND_LINES', 'FORM_CUTS', 'TEXT',
    ]);
  });

  it('is R2000-conformant: $HANDSEED + AcDb subclass markers on every entity', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toContain('$HANDSEED');
    expect(r.value).toContain('AcDbEntity');
    expect(r.value).toContain('AcDbPolyline');
    expect(r.value).toContain('AcDbLine');
    expect(r.value).toContain('AcDbMText');
    // MTEXT reference rectangle width (group 41) so readers size the text box
    const lines = r.value.split('\n');
    const mtextIdx = lines.indexOf('MTEXT');
    expect(lines.indexOf('41', mtextIdx)).toBeGreaterThan(-1);
  });
});

describe('flatPatternToDXF — entities', async () => {
  it('emits a closed outline polyline with all corner vertices', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toContain('LWPOLYLINE');
    const lines = r.value.split('\n');
    const idx = lines.indexOf('LWPOLYLINE');
    const vertexCountIdx = lines.indexOf('90', idx);
    expect(lines[vertexCountIdx + 1]).toBe('4');
  });

  it('emits a LINE and an MTEXT annotation per bend line', async () => {
    const pattern = unfoldPattern('up');
    expect(pattern.bendLines).toHaveLength(1);
    const r = flatPatternToDXF(pattern);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toContain('LINE');
    expect(r.value).toContain('MTEXT');
    const mtext = readDXF(r.value).query('MTEXT')[0];
    expect(mtext?.type).toBe('MTEXT');
    if (mtext?.type === 'MTEXT') expect(mtext.text).toContain('∠90° U');
  });

  it('routes up bends to BEND_LINES, annotates on TEXT with U', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = r.value.split('\n');
    const subIdx = lines.indexOf('AcDbLine');
    expect(lines[subIdx - 2]).toBe('BEND_LINES');
    const mtextIdx = lines.indexOf('MTEXT');
    expect(lines[lines.indexOf('8', mtextIdx) + 1]).toBe('TEXT');
    const mtext = readDXF(r.value).query('MTEXT')[0];
    expect(mtext?.type).toBe('MTEXT');
    if (mtext?.type === 'MTEXT') {
      expect(mtext.text).toContain('∠90° U');
      expect(mtext.text).not.toContain('∠90° D');
    }
  });

  it('routes down bends to BEND_LINES, annotates on TEXT with D', async () => {
    const r = flatPatternToDXF(unfoldPattern('down'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = r.value.split('\n');
    const subIdx = lines.indexOf('AcDbLine');
    expect(lines[subIdx - 2]).toBe('BEND_LINES');
    const mtextIdx = lines.indexOf('MTEXT');
    expect(lines[lines.indexOf('8', mtextIdx) + 1]).toBe('TEXT');
    const mtext = readDXF(r.value).query('MTEXT')[0];
    expect(mtext?.type).toBe('MTEXT');
    if (mtext?.type === 'MTEXT') expect(mtext.text).toContain('∠90° D');
  });
});

describe('flatPatternToDXF — validation', async () => {
  it('rejects a non-positive text height', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'), { textHeight: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('INVALID_TEXT_HEIGHT');
  });

  it('honors a custom text height on MTEXT', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'), { textHeight: 3.5 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = r.value.split('\n');
    const mtextIdx = lines.indexOf('MTEXT');
    const heightCodeIdx = lines.indexOf('40', mtextIdx);
    expect(lines[heightCodeIdx + 1]).toBe('3.5');
  });
});

describe('flatPatternToDXF — read-back through core dxf', () => {
  function pairs(dxf: string): Array<[string, string]> {
    const lines = dxf.split('\n');
    const out: Array<[string, string]> = [];
    for (let i = 0; i + 1 < lines.length; i += 2) out.push([lines[i]!.trim(), lines[i + 1]!]);
    return out;
  }

  it('round-trips with no warnings, correct layers/colors/annotations and unique handles', async () => {
    const r = flatPatternToDXF(unfoldPattern('up'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const back = readDXF(r.value);
    expect(back.warnings).toEqual([]);
    expect(back.header.INSUNITS).toBe(4);
    for (const [name, color] of [
      ['OUTLINE', 7], ['HOLES', 3], ['BEND_LINES', 1], ['FORM_CUTS', 4], ['TEXT', 2],
    ] as const) {
      expect(back.layers.get(name)?.color).toBe(color);
      expect(back.layers.get(name)?.linetype).toBe('CONTINUOUS');
    }
    const entities = back.modelspace().entities;
    const outline = entities.find((e) => e.layer === 'OUTLINE');
    expect(outline?.type).toBe('LWPOLYLINE');
    if (outline?.type === 'LWPOLYLINE') {
      expect(outline.closed).toBe(true);
      expect(outline.points).toHaveLength(4);
    }
    const bend = entities.find((e) => e.layer === 'BEND_LINES');
    expect(bend?.type).toBe('LINE');
    const annotation = entities.find((e) => e.layer === 'TEXT');
    expect(annotation?.type).toBe('MTEXT');
    if (annotation?.type === 'MTEXT') expect(annotation.text).toBe('∠90° U');
    expect(back.query('UNKNOWN').length).toBe(0);

    // Handles: every group-5 value is unique and below $HANDSEED.
    const p = pairs(r.value);
    let seed = 0;
    let maxHandle = 0;
    const handles = new Set<string>();
    for (let i = 0; i < p.length; i++) {
      const [code, value] = p[i]!;
      if (code === '9' && value === '$HANDSEED') {
        seed = parseInt(p[i + 1]![1], 16);
        i++;
      } else if (code === '5') {
        expect(handles.has(value)).toBe(false);
        handles.add(value);
        maxHandle = Math.max(maxHandle, parseInt(value, 16));
      }
    }
    expect(seed).toBeGreaterThan(maxHandle);

    // Second write of the read-back document is byte-identical.
    expect(back.toDXF()).toBe(r.value);
  });

  it('multiPatternToDXF applies each pattern transform to geometry and annotations', async () => {
    const pattern = unfoldPattern('up');
    const tf = (p: [number, number]): [number, number] => [p[1] + 100, -p[0] + 50];
    const r = multiPatternToDXF([
      { pattern, transform: (p) => p },
      { pattern, transform: tf },
    ], { textHeight: 4 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const back = readDXF(r.value);
    const lines = back.query('LINE').filter((e) => e.layer === 'BEND_LINES');
    expect(lines).toHaveLength(2);
    if (lines[0]?.type === 'LINE' && lines[1]?.type === 'LINE') {
      expect(lines[1].start[0]).toBeCloseTo(lines[0].start[1] + 100, 6);
      expect(lines[1].start[1]).toBeCloseTo(-lines[0].start[0] + 50, 6);
      expect(lines[1].end[0]).toBeCloseTo(lines[0].end[1] + 100, 6);
      expect(lines[1].end[1]).toBeCloseTo(-lines[0].end[0] + 50, 6);
      const mid: [number, number] = [
        (lines[0].start[0] + lines[0].end[0]) / 2,
        (lines[0].start[1] + lines[0].end[1]) / 2,
      ];
      const mtexts = back.query('MTEXT');
      expect(mtexts).toHaveLength(2);
      const second = mtexts[1];
      if (second?.type === 'MTEXT') {
        expect(second.position[0]).toBeCloseTo(mid[1] + 100, 6);
        expect(second.position[1]).toBeCloseTo(-mid[0] + 50, 6);
        expect(second.height).toBe(4);
      }
    }
  });
});
