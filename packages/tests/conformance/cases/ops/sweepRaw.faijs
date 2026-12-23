const sec = cad.beginSketch('XY').circle(2).build()
const path = cad.wire([[0, 0, 0], [0, 0, 50]])
const body = cad.sweepRaw(sec, path, { orientation: 'frenet' })
const v = cad.volume(body)
