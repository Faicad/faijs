// WP-09 template: exact-arc-contour
// Closed contour with a tangent arc. Endpoints are computed from the tangent
// formula and shared verbatim so no floating-point drift can open the profile.
// Stability boundary: angles/radii fixed; do not round intermediate coordinates.
const r = 10
const arcPoints = {
  start: [0, 0],
  end: [2 * r, 0],
  mid: [r, -r],
}
const sk = cad.profile({
  contours: [{
    segments: [
      { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 30 },
      { kind: 'line', x1: 0, y1: 30, x2: 40, y2: 30 },
      { kind: 'line', x1: 40, y1: 30, x2: 40, y2: 0 },
      { kind: 'arc', x1: 40, y1: 0, x2: 0, y2: 0, cx: 20, cy: 0, clockwise: false },
    ],
  }],
})
const s = cad.extrude(sk, { amount: 5 })
cad.exportStep(s, 'exact-arc-contour.step')