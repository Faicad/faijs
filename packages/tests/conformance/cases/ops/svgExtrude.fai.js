const s = cad.svgExtrude({ svg: cad.asset('logo.svg'), depth: 5, targetLongSide: 20 })
const v = cad.volume(s)
