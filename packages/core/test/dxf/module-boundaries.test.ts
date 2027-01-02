/**
 * @vitest-environment node
 *
 * Static module-boundary guard for the pure 2D contour stack: DXF document
 * model, geometry2d contour layer, and SVG syntax layer must never import BREP
 * or kernel modules. The compatibility dxf-import shell is also kept out of the
 * production dxfExtrude path.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../src')

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...tsFiles(full))
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

function importSpecifiers(source: string): string[] {
  return [...source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!)
}

function importsPath(source: string, patterns: RegExp[]): string[] {
  return importSpecifiers(source).filter((s) => patterns.some((p) => p.test(s)))
}

describe('pure 2D contour module boundaries', () => {
  it('dxf/ and geometry2d/contours.ts never import brep or kernel modules', () => {
    const files = [...tsFiles(join(SRC, 'dxf')), join(SRC, 'geometry2d', 'contours.ts')]
    const forbidden = [/(^|\/)brep(\/|$)/, /occt/, /smlib/, /kernel/]
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      expect(importsPath(source, forbidden), `forbidden import in ${file}`).toEqual([])
    }
  })

  it('SVG syntax / pure curve layer never import brep or kernel modules', () => {
    const files = [
      join(SRC, 'geometry2d', 'svg-syntax.ts'),
      join(SRC, 'geometry2d', 'svg-to-curves.ts'),
      join(SRC, 'primitives', 'svg', 'svg-path.ts'),
    ]
    const forbidden = [/(^|\/)brep(\/|$)/, /occt/, /smlib/, /kernel/]
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      expect(importsPath(source, forbidden), `forbidden import in ${file}`).toEqual([])
    }
  })

  it('dxfExtrude production path does not import the deprecated dxf-import shell', () => {
    const source = readFileSync(join(SRC, 'extra', 'ops', 'dxf-extrude.ts'), 'utf8')
    expect(importsPath(source, [/dxf-import/])).toEqual([])
    const toSolid = readFileSync(join(SRC, 'brep', 'dxf', 'dxf-to-solid.ts'), 'utf8')
    expect(importsPath(toSolid, [/dxf-import/])).toEqual([])
    // parseDxfEntities lives only in the compatibility shell.
    expect(readFileSync(join(SRC, 'brep', 'dxf', 'dxf-import.ts'), 'utf8')).toContain('parseDxfEntities')
    const all = tsFiles(join(SRC, 'dxf'))
      .concat(tsFiles(join(SRC, 'api')), tsFiles(join(SRC, 'geometry2d')), tsFiles(join(SRC, 'extra')))
    for (const file of all) {
      expect(readFileSync(file, 'utf8'), `parseDxfEntities outside compatibility shell: ${file}`).not.toContain('parseDxfEntities')
    }
  })
})
