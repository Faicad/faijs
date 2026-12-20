const p = cad.box(40, 40, 20)
const bp = cad.bandProfiles(p, { axis: 'z' })
const page = cad.sliceBandProfiles(bp, { offset: 0, limit: 10 })
