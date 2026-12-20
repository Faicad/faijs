const s = cad.dxfExtrude({ dxf: cad.asset('logo.dxf'), depth: 5, targetLongSide: 20 })
const v = cad.volume(s)
