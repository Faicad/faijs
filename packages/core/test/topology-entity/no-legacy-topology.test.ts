/**
 * Static anti-regression guard for the Phase 3 topology redesign.
 *
 * Scans the public/runtime source tree for removed legacy topology concepts and
 * verifies the cad namespace no longer exposes the deleted APIs.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApiNamespace } from '@faicad/faijs/api/api-namespace'

const srcRoot = fileURLToPath(new URL('../../src', import.meta.url))

function collectSources(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) collectSources(p, files)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) files.push(p)
  }
  return files
}

const FORBIDDEN: Array<{ label: string; pattern: RegExp }> = [
  { label: 'TopoKey', pattern: /\bTopoKey\b/ },
  { label: 'TopoJournal', pattern: /\bTopoJournal\b/ },
  { label: 'ExportedTopoKey', pattern: /\bExportedTopoKey\b/ },
  { label: 'originKey', pattern: /\boriginKey\b/ },
  { label: 'exportTopoKey/importTopoKey', pattern: /\b(?:export|import)TopoKey\b/ },
  { label: 'cad.topo', pattern: /\bcad\.topo\b/ },
  { label: 'cad.faceBySelector', pattern: /\bcad\.faceBySelector\b/ },
  { label: 'faceRef/edgeRef legacy API', pattern: /\b(?:cad\.)?(?:face|edge)Ref\b/ },
  { label: 'legacy TopoRef/FaceTopoRef/EdgeTopoRef', pattern: /\b(?:Face|Edge|Vertex)?TopoRef\b/ },
  { label: 'RoleName/RoleQualifier/FaceIdentity', pattern: /\b(?:RoleName|RoleQualifier|FaceIdentity)\b/ },
  { label: 'legacy topology Role type', pattern: /\bRole\b/ },
  { label: 'legacy error classes', pattern: /\b(?:TopoRefError|SelectionEmptyError|SelectorMeshUnsupportedError)\b/ },
  { label: 'legacy E_TOPO_ORIGIN_*', pattern: /E_TOPO_ORIGIN_/ },
  { label: 'legacy E_TOPO_ROLE_*', pattern: /E_TOPO_ROLE_/ },
  { label: 'legacy E_SELECTOR_EMPTY/E_SELECTOR_MESH_UNSUPPORTED', pattern: /E_SELECTOR_(?:EMPTY|MESH_UNSUPPORTED)/ },
]

describe('topology Phase 3 static guard', () => {
  it('core runtime/public source contains no removed legacy topology identifiers', () => {
    const violations: string[] = []
    for (const file of collectSources(srcRoot)) {
      const rel = relative(srcRoot, file).split(sep).join('/')
      // Offline legacy migration input types may keep legacy names in the future.
      if (rel.startsWith('topology/migrate/')) continue
      const text = readFileSync(file, 'utf8')
      for (const { label, pattern } of FORBIDDEN) {
        const lines = text.split(/\r?\n/)
        lines.forEach((line, idx) => {
          if (pattern.test(line)) violations.push(`${rel}:${idx + 1} [${label}] ${line.trim()}`)
        })
      }
    }
    expect(violations).toEqual([])
  })

  it('cad namespace no longer exposes removed legacy topology APIs', () => {
    const ns = createApiNamespace() as unknown as Record<string, unknown>
    for (const name of [
      'topo', 'faceBySelector', 'faceRef', 'edgeRef',
      'exportTopoKey', 'importTopoKey', 'history', 'evolutionImages',
    ]) {
      expect(name in ns, `cad.${name} must be removed`).toBe(false)
    }
  })
})
