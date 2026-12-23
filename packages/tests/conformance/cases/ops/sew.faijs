const f1 = cad.faceFromWire(cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true }))
const f2 = cad.faceFromWire(cad.wire([[0,10,0],[10,10,0],[10,10,10],[0,10,10]], { closed: true }))
const sh = cad.sew([f1, f2], { tolerance: 1e-5 })
const a = cad.area(sh)
