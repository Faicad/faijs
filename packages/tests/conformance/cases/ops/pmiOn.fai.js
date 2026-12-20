const part0 = cad.box(40, 40, 20)
const ref = cad.faceBySelector(part0, '>Z')
part0.addDatum({ identifier: 'A', datumType: 'datumPlane', target: ref })
const items = cad.pmiOn(part0, ref)
