/**
 * @vitest-environment node
 *
 * Cross-worker TopoKey / Role transport: runtime TopoKeys (Shape origins) are
 * converted to ExportedTopoKey DTOs (bare variable names + encoded Role strings)
 * before `node:worker_threads` `postMessage`, and re-imported at the receiving
 * end via an explicit resolver back to the same Shape objects.
 */
import { describe, expect, it } from 'vitest'
import { Worker } from 'node:worker_threads'
import {
  exportTopoKey,
  filletFaceRole,
  importTopoKey,
  incidentRole,
  namedRole,
  xsectRole,
} from '../../src/topology/journal/role'
import type { ExportedTopoKey, TopoKey } from '../../src/topology/journal/types'
import type { PartNaming } from '../../src/topology/naming/types'
import { makeOrigins, resetExportNameBindings, resolverOf } from './_support/shape-origin'

describe('TopoKey / Role trees across node:worker_threads postMessage', () => {
  it('worker structuredClone round-trip of ExportedTopoKey DTOs re-imports to identical Shape origins', async () => {
    resetExportNameBindings()
    const shapes = makeOrigins('base', 'filletted', 'combined')
    const base = shapes.base!
    const topFace: TopoKey = { kind: 'face', origin: base, role: namedRole('top') }
    const leftFace: TopoKey = { kind: 'face', origin: base, role: namedRole('left') }
    const rimEdge: TopoKey = { kind: 'edge', origin: base, role: namedRole('front-top') }
    const transitionRole = filletFaceRole(rimEdge)
    const xsectRoleValue = xsectRole(topFace, leftFace)
    const faceRimKey: TopoKey = { kind: 'face', origin: shapes.filletted!, role: transitionRole }
    const edgeKey: TopoKey = { kind: 'edge', origin: shapes.combined!, role: xsectRoleValue }
    const vertexKey: TopoKey = {
      kind: 'vertex',
      origin: shapes.filletted!,
      role: incidentRole([rimEdge, { kind: 'edge', origin: base, role: namedRole('back-top') }]),
    }

    const exportedNaming: PartNaming = {
      source: 'brep',
      faceNaming: [
        { topoKey: exportTopoKey(faceRimKey), hint: { kind: 'face' } },
        { topoKey: null, hint: { kind: 'face' } },
        { topoKey: exportTopoKey(topFace), hint: { kind: 'face' } },
      ],
      edgeNaming: [
        { topoKey: exportTopoKey(edgeKey), hint: { kind: 'edge' } },
        { topoKey: null, hint: { kind: 'edge' } },
      ],
      vertexNaming: [
        { topoKey: exportTopoKey(vertexKey), hint: { kind: 'vertex' } },
        { topoKey: null, hint: { kind: 'vertex' } },
      ],
    } as unknown as PartNaming

    const workerSource = [
      "const { parentPort } = require('node:worker_threads')",
      "parentPort.on('message', (m) => parentPort.postMessage(structuredClone(m)))",
    ].join('\n')
    const worker = new Worker(workerSource, { eval: true })
    let received: PartNaming
    try {
      received = await new Promise<PartNaming>((resolve, reject) => {
        worker.once('message', (msg: unknown) => resolve(msg as PartNaming))
        worker.once('error', reject)
        worker.postMessage(exportedNaming)
      })
    } finally {
      await worker.terminate()
    }

    const resolveShape = resolverOf(shapes)
    const faceRow = received.faceNaming[0]!
    const exportedFace = faceRow.topoKey as unknown as ExportedTopoKey
    expect(exportedFace.origin).toBe('filletted')
    const reFace = importTopoKey(exportedFace, resolveShape)
    expect(reFace.origin).toBe(shapes.filletted)
    expect(reFace.role.type).toBe('fillet-face')
    const parent = (reFace.role as unknown as { parent: TopoKey }).parent
    expect(parent.origin).toBe(base)
    expect((parent.role as unknown as { name: string }).name).toBe('front-top')

    expect(received.faceNaming[1]!.topoKey).toBeNull()
    expect(Object.keys(received.faceNaming[0]!).sort()).toEqual(['hint', 'topoKey'])
    expect(importTopoKey(received.faceNaming[2]!.topoKey as unknown as ExportedTopoKey, resolveShape)).toEqual(topFace)
    expect(received.edgeNaming[1]!.topoKey).toBeNull()
    expect(received.vertexNaming[1]!.topoKey).toBeNull()

    const reEdge = importTopoKey(received.edgeNaming[0]!.topoKey as unknown as ExportedTopoKey, resolveShape)
    expect(reEdge.origin).toBe(shapes.combined)
    const xsect = reEdge.role as unknown as { type: string; faces: TopoKey[] }
    expect(xsect.type).toBe('xsect')
    expect(xsect.faces.map((f) => f.origin)).toEqual([base, base])

    const reVertex = importTopoKey(received.vertexNaming![0]!.topoKey as unknown as ExportedTopoKey, resolveShape)
    expect(reVertex.origin).toBe(shapes.filletted)
    const incident = reVertex.role as unknown as { type: string; edges: TopoKey[] }
    expect(incident.type).toBe('incident')
    expect(incident.edges.map((e) => e.origin)).toEqual([base, base])

    // Exported DTOs are pure JSON; import always produces Shape object origins.
    for (const key of [faceRimKey, edgeKey, vertexKey]) {
      expect(JSON.stringify(exportTopoKey(key))).toBe(JSON.stringify(exportTopoKey(key)))
      expect(importTopoKey(exportTopoKey(key), resolveShape).origin).toBe(key.origin)
    }
  }, 60_000)
})
