const f = cad.planeFrame({ plane: 'XZ', offset: 5 })
const sk = cad.beginSketch(f).rect(10, 10).build()
const a = cad.area(sk)
