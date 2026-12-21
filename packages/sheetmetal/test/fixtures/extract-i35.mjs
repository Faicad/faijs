/**
 * Extract the i35 solid (0-based index 35) from the library STEP file
 * `D:/Faicad/faijs-step/library/027.step` into `fixtures/i35.step`.
 *
 * Usage:
 *   node packages/sheetmetal/test/fixtures/extract-i35.mjs [source.step] [output.step]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { exportStepFromSolidsHighLevel } from '@faicad/faijs/occt-kernel/highLevelApi';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.argv[2] ?? 'D:/Faicad/faijs-step/library/027.step');
const output = resolve(process.argv[3] ?? join(here, 'i35.step'));
const index = 35;

const kernel = await initOcctWasm();
const raw = readFileSync(source);
const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
const root = kernel.importStep(buffer);
const solids = kernel.getSubShapes(root, 'solid');
console.log(`solids: ${solids.length}, extracting index ${index}`);
if (solids.length <= index) throw new Error(`STEP has only ${solids.length} solids`);
const step = await exportStepFromSolidsHighLevel([{ solid: solids[index], name: 'i35' }]);
writeFileSync(output, Buffer.from(step));
console.log(`wrote ${output} (${step.byteLength} bytes)`);