const p = cad.box(60, 60, 30)
const q = cad.fai_drill_tapper(p, { drill: 'Ø2.5 完全贯穿', tap: 'M3-6H 完全贯穿', position: [30, 30, 30], direction: 'z' })
const v = cad.volume(q)
