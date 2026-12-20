const w = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true })
const p = cad.twistExtrude(w, DEGREE(30), [5, 5, 0], [0, 0, 10])
const v = cad.volume(p)
