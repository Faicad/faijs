const c1 = cad.beginSketch('XY').circle(5).build()
const c2 = cad.translate(cad.beginSketch('XY').circle(3).build(), { offset: [0, 0, 20] })
const p = cad.loftAdvanced([c1, c2], { ruled: true })
const v = cad.volume(p)
