import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const srcRoot = join(here, '..', '..', 'src')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.ts')) out.push(full)
  }
  return out
}

function read(relPath: string): string {
  return readFileSync(join(srcRoot, relPath), 'utf8')
}

describe('topology journal static import guards', () => {
  it('journal/** never imports lineage, naming resolution or scoring modules', () => {
    const files = walk(join(srcRoot, 'topology', 'journal'))
    expect(files.length).toBeGreaterThan(0)
    const forbidden = /from\s+['"][^'"]*(topology\/naming|naming\/lineage|naming\/score|naming\/resolve|lineage-resolve)['"]/
    const offenders = files
      .filter((file) => forbidden.test(readFileSync(file, 'utf8')))
      .map((file) => relative(srcRoot, file))
    expect(offenders).toEqual([])
  })

  it('journal/** and runtime resolution entries never call the offline migration helpers', () => {
    const files = [
      ...walk(join(srcRoot, 'topology', 'journal')),
      join(srcRoot, 'topology', 'naming', 'resolver.ts'),
      join(srcRoot, 'api', 'topo-resolve.ts'),
    ]
    const offenders = files
      .filter((file) => {
        const text = readFileSync(file, 'utf8')
        return /migrateLegacyRefs|legacyRoleToRole/.test(text) || /from\s+['"][^'"]*naming\/migrate['"]/.test(text)
      })
      .map((file) => relative(srcRoot, file))
    expect(offenders).toEqual([])
  })

  it('edgeRef/faceRef sources do not import the legacy role table or lineage modules', () => {
    for (const rel of ['api/edge-ref.ts', 'api/face-ref.ts']) {
      const text = read(rel)
      expect(text).not.toMatch(/from\s+['"][^'"]*(roles|lineage|capture-topo-ref|resolve-edge|resolve-face)['"]/)
      expect(text).not.toMatch(/\bfindOriginRole\b|\brecoverEdgeFaceRole\b|\bLegacyRoleTable\b/)
    }
  })

  it('no source file imports the removed legacy resolution/scoring modules', () => {
    const forbidden = /from\s+['"][^'"]*(naming\/resolve-face|naming\/resolve-edge|naming\/resolve-vertex|naming\/resolve-derived|naming\/score)['"]/
    const offenders = walk(srcRoot)
      .filter((file) => forbidden.test(readFileSync(file, 'utf8')))
      .map((file) => relative(srcRoot, file))
    expect(offenders).toEqual([])
  })

  it('package exports no longer expose the removed legacy resolution subpath', () => {
    const pkg = JSON.parse(readFileSync(join(srcRoot, '..', 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
    expect(pkg.exports['./topology/naming/resolve-face']).toBeUndefined()
  })
})