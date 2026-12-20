const w = cad.wire([[0,0,0],[20,0,0],[20,20,0],[0,20,0]], { closed: true })
const p = cad.roof(w, { angle: DEGREE(45) })
const v = cad.volume(p)
