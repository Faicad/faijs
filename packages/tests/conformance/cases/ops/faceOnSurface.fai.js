const host = cad.surface({ points: [[-5,-5,0],[0,-5,3],[5,-5,0],[-5,0,3],[0,0,5],[5,0,3],[-5,5,0],[0,5,3],[5,5,0]], rows: 3, cols: 3 })
const boundary = cad.outerWire(host)
const f = cad.faceOnSurface(host, boundary)
const a = cad.area(f)
