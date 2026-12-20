const a = cad.box(20, 20, 20)
const b = cad.box(10, 10, 20, { pnt: [5, 5, 0] })
const r = cad.boolean([a], [b], 'subtract')
const v = cad.volume(r)
