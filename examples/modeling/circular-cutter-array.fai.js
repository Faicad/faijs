// WP-09 template: circular-cutter-array
// Wedge cutter copied around Z with circularPattern, then subtracted from a disc.
// Stability boundary: cutter must intersect the rim; count/angleStep in radians.
const disc = cad.cylinder(40, 6, { pnt: [0, 0, 0] })
const wedge = cad.box(12, 4, 8, { pnt: [34, -2, -1] })
const cutters = cad.circularPattern(wedge, [0, 0, 1], 6, DEGREE(60))
const result = cad.subtract(disc, cutters)
cad.exportStep(result, 'circular-cutter-array.step')