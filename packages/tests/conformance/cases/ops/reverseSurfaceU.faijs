const f = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }] })
const flipped = cad.reverseSurfaceU(f)
const a = cad.area(flipped)
