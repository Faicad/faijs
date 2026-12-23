const c = cad.cylinder(20, 30)
const loop = { segments: [{ kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }
const f = cad.sketchOnSurface({ contours: [loop], on: c, face: '>Z', scaleMode: 'original' })
const a = cad.area(f)
