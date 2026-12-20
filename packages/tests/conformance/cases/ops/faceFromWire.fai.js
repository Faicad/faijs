const w = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true })
const f = cad.faceFromWire(w)
const a = cad.area(f)
