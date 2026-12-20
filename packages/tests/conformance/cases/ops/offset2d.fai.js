const c = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true })
const outer = cad.offset2d(c, 2)
const l = cad.length(outer)
