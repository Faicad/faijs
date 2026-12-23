// WP-09 template: tooth-profile
// Periodic spline-like tooth contour approximated by exact line/arc segments.
// Stability boundary: each tooth is built from the same pitch formula; shared
// vertices are never rounded independently.
const teeth = 12
const rootR = 14
const tipR = 18
const segs = Array.from({ length: teeth }, (_, i) => {
  const a0 = (i / teeth) * 2 * Math.PI
  const a1 = ((i + 0.2) / teeth) * 2 * Math.PI
  const a2 = ((i + 0.8) / teeth) * 2 * Math.PI
  const p0 = [rootR * Math.cos(a0), rootR * Math.sin(a0)]
  const p1 = [tipR * Math.cos(a1), tipR * Math.sin(a1)]
  const p2 = [tipR * Math.cos(a2), tipR * Math.sin(a2)]
  const a3 = ((i + 1) / teeth) * 2 * Math.PI
  const p3 = [rootR * Math.cos(a3), rootR * Math.sin(a3)]
  return [
    { kind: 'line', x1: p0[0], y1: p0[1], x2: p1[0], y2: p1[1] },
    { kind: 'arc', x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], cx: 0, cy: 0, clockwise: false },
    { kind: 'line', x1: p2[0], y1: p2[1], x2: p3[0], y2: p3[1] },
  ]
}).flat()
const sk = cad.profile({ contours: [{ segments: segs }] })
const gear = cad.extrude(sk, { amount: 8 })
cad.exportStep(gear, 'tooth-profile.step')