const c = cad.approximatePoints([[0,0,0],[5,3,0],[10,0,0]])
const up = cad.curveDegreeElevate(c, 2)
const l = cad.length(up)
