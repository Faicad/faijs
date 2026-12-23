const part0 = cad.box(40, 40, 20)
const frame = cad.faceFrame({ on: part0, face: '>Z' })
const hole = cad.beginSketch(frame).circle(5).extrude({ length: -20, combine: 'cut', baseFeature: part0 })
const v = cad.volume(hole)
