const c1 = cad.beginSketch('XY').circle(5).build()
const c2 = cad.translate(cad.beginSketch('XY').circle(3).build(), { offset: [0, 0, 20] })
const p = cad.loft([c1, c2])
const v = cad.volume(p)
