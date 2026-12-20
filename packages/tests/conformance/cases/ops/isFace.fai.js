const f = cad.faceFromWire(cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true }))
const r = cad.isFace(f)
