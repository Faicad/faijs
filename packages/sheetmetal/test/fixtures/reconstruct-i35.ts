/**
 * Reference reconstruction of the 027 i35 sheet-metal specimen using only the
 * public `@faicad/sheetmetal` API (source entry, same as the package export).
 *
 * Canonical modeling frame (right-handed):
 *   x = 55.6 - Xref   (0..3.2)
 *   y = Zref + 12.125 (0..4.7 base; arm extends to +y)
 *   z = Yref - 0.45   (base sheet thickness 0..0.25)
 * The test maps this frame back onto the fixture pose with
 *   Xref = 55.6 - x, Yref = 0.45 + z, Zref = -12.125 + y.
 */
import {
  authorPart,
  addCutouts,
  addForm,
  type CutoutSpec,
  type SheetMetalPart,
} from '../../src/index.js';

export const I35_THICKNESS = 0.25;

const RULE_ARM = { innerRadius: 0.3, kFactor: 0.44 };
const RULE_EAR = { innerRadius: 0.05, kFactor: 0.44 };
const RULE_CURL = { innerRadius: 0.5, kFactor: 0.44 };

function arcPoints(cx: number, cy: number, radius: number, start: number, end: number, segments: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= segments; i += 1) {
    const a = start + ((end - start) * i) / segments;
    pts.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return pts;
}

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: unknown }, step: string): T {
  if (!result.ok) throw new Error(`i35 reference reconstruction failed at ${step}: ${JSON.stringify(result.error)}`);
  return result.value;
}

export async function reconstructI35(): Promise<SheetMetalPart> {
  const authored = await authorPart({
    thickness: I35_THICKNESS,
    base: { length: 3.2, width: 4.7 },
    flanges: [
      // Main spring arm: 20 deg up, 2.8473 span, tapers after 3.17665.
      { id: 'arm', side: 'ymax', offset: 0.1763, width: 2.8473, length: 4.94166, angleDeg: 20, direction: 'up', rule: RULE_ARM },
      // Top 90 deg curl: r_inner 0.5 / r_outer 0.75 (thickness 0.25), no flat extension.
      { id: 'curl', parent: 'arm', side: 'ymax', offset: 0.5857, width: 1.67477, length: 0.001, angleDeg: 90, direction: 'down', rule: RULE_CURL },
      // Rear 90 deg ear: r_inner 0.05 / r_outer 0.30.
      { id: 'ear', side: 'ymin', offset: 1.1, width: 1.0, length: 1.95, angleDeg: 90, direction: 'down', rule: RULE_EAR },
    ],
  });
  let part = unwrap(authored, 'authorPart');

  const baseCuts: CutoutSpec[] = [
    // Two r=0.2 semicircular notches on the bottom edge (canonical y=0).
    { kind: 'polygon', region: 'base', points: arcPoints(0.9, 0, 0.2, 0, Math.PI, 24) },
    { kind: 'polygon', region: 'base', points: arcPoints(2.3, 0, 0.2, 0, Math.PI, 24) },
    // Side slots left/right (canonical y 2.6..3.7).
    { kind: 'polygon', region: 'base', points: [[0, 2.6], [0.7, 2.6], [0.7, 3.7], [0, 3.7]] },
    { kind: 'polygon', region: 'base', points: [[2.5, 2.6], [3.2, 2.6], [3.2, 3.7], [2.5, 3.7]] },
    // Top taper triangles from full 3.2 width to 2.8473 at y=4.7.
    { kind: 'polygon', region: 'base', points: [[0, 3.7], [0.1763, 4.7], [0, 4.7]] },
    { kind: 'polygon', region: 'base', points: [[3.2, 3.7], [3.2, 4.7], [3.0237, 4.7]] },
  ];
  part = unwrap(await addCutouts(part, baseCuts), 'base cutouts');

  const armCuts: CutoutSpec[] = [
    // Linear taper 2.8473 -> 1.67477 at arm length 3.17665, shoulder 2.795 at root.
    { kind: 'polygon', region: 'arm', points: [[0, 0], [0.026, 0], [0.5861, 3.17665], [0.5861, 4.94166], [0, 4.94166]] },
    { kind: 'polygon', region: 'arm', points: [[2.8473, 0], [2.8473, 4.94166], [2.2612, 4.94166], [2.2612, 3.17665], [2.8213, 0]] },
  ];
  part = unwrap(await addCutouts(part, armCuts), 'arm cutouts');

  // Left/right 30 deg hooks. The louver form feature is the declared fold-capable
  // representation for an in-region bent tab (fold replays forms).
  const hookWidth = 1.049;
  const hookHeight = hookWidth * Math.tan(Math.PI / 6);
  for (const xc of [0.3, 2.9]) {
    part = unwrap(
      await addForm(part, {
        kind: 'louver',
        region: 'base',
        x: xc,
        y: 2.6 + hookWidth / 2,
        length: 0.6,
        width: hookWidth,
        height: hookHeight,
        direction: 'up',
      }),
      `hook louver x=${xc}`,
    );
  }
  return part;
}
