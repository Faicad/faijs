/**
 * @vitest-environment node
 *
 * Cross-worker TopoKey / Role transport: a PartNaming carrying nested derived
 * roles (fillet-rim / xsect / incident) must survive a real
 * `node:worker_threads` `postMessage` round-trip with runtime Role objects
 * (not encoded strings) and stay consistent with exportTopoKey/importTopoKey.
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
import type { TopoKey } from '../../src/topology/journal/types'
import type { PartNaming } from '../../src/topology/naming/types'

const topFace: TopoKey = { kind: 'face', origin: 'var:base', role: namedRole('top') }
const leftFace: TopoKey = { kind: 'face', origin: 'var:base', role: namedRole('left') }
const rimEdge: TopoKey = { kind: 'edge', origin: 'var:base', role: namedRole('front-top') }
const transitionRole = filletFaceRole(rimEdge)
const xsectRoleValue = xsectRole(topFace, leftFace)
const faceRimKey: TopoKey = { kind: 'face', origin: 'var:filletted', role: transitionRole }
const edgeKey: TopoKey = { kind: 'edge', origin: 'var:combined', role: xsectRoleValue }
const vertexKey: TopoKey = {
  kind: 'vertex',
  origin: 'var:filletted',
  role: incidentRole([rimEdge, { kind: 'edge', origin: 'var:base', role: namedRole('back-top') }]),
}

// Hints are opaque payload for this transport test; only topoKey bytes matter.
const naming = {
  source: 'brep',
  faceNaming: [
    { topoKey: faceRimKey, hint: { kind: 'face' } },
    { topoKey: null, hint: { kind: 'face' } },
    { topoKey: topFace, hint: { kind: 'face' } },
  ],
  edgeNaming: [
    { topoKey: edgeKey, hint: { kind: 'edge' } },
    { topoKey: null, hint: { kind: 'edge' } },
  ],
  vertexNaming: [
    { topoKey: vertexKey, hint: { kind: 'vertex' } },
    { topoKey: null, hint: { kind: 'vertex' } },
  ],
} satisfies PartNaming

describe('TopoKey / Role trees across node:worker_threads postMessage', () => {
  it('worker structuredClone round-trip keeps nested roles as objects and export/import consistent', async () => {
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
        worker.postMessage(naming)
      })
    } finally {
      await worker.terminate()
    }

    const faceRow = received.faceNaming[0]!
    const transition = faceRow.topoKey!.role as unknown as { type: string; parent: TopoKey }
    expect(typeof faceRow.topoKey!.role).toBe('object')
    expect(transition.type).toBe('fillet-face')
    expect(transition.parent.kind).toBe('edge')
    expect(transition.parent.origin).toBe('var:base')
    expect(typeof transition.parent.role).toBe('object')
    expect((transition.parent.role as unknown as { name: string }).name).toBe('front-top')

    // xsect is an edge role whose nested face keys must arrive as intact objects.
    expect(received.faceNaming[1]!.topoKey).toBeNull()
    expect(Object.keys(received.faceNaming[0]!).sort()).toEqual(['hint', 'topoKey'])
    expect(received.faceNaming[2]!.topoKey).toEqual(topFace)
    expect(received.edgeNaming[1]!.topoKey).toBeNull()
    expect(received.vertexNaming[1]!.topoKey).toBeNull()
    const xsect = edgeKey.role as unknown as { type: string; faces: TopoKey[] }
    expect(xsect.type).toBe('xsect')
    expect(xsect.faces).toHaveLength(2)
    expect(xsect.faces.map((f) => f.origin)).toEqual(['var:base', 'var:base'])
    expect(xsect.faces.every((f) => typeof f.role === 'object')).toBe(true)

    const edge = received.edgeNaming[0]!.topoKey!
    const edgeXsect = edge.role as unknown as { type: string; faces: TopoKey[] }
    expect(typeof edge.role).toBe('object')
    expect(edgeXsect.type).toBe('xsect')
    expect(edgeXsect.faces.map((f) => f.origin)).toEqual(['var:base', 'var:base'])
    expect(edge).toEqual(edgeKey)

    const vertex = received.vertexNaming![0]!.topoKey!
    const incident = vertex.role as unknown as { type: string; edges: TopoKey[] }
    expect(incident.type).toBe('incident')
    expect(incident.edges.map((e) => e.origin)).toEqual(['var:base', 'var:base'])
    expect(vertex).toEqual(vertexKey)

    // Export/import round-trip matches the runtime Object trees after the worker hop.
    for (const key of [faceRimKey, edgeKey, vertexKey]) {
      expect(importTopoKey(exportTopoKey(key))).toEqual(key)
    }
    const reimported = importTopoKey(exportTopoKey(faceRow.topoKey!))
    expect(reimported).toEqual(faceRimKey)
    expect(typeof reimported.role).toBe('object')
  }, 60_000)
})