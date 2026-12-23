// WP-09 template: revolved-shell
// Revolved shell around Z with a coaxial hub and bore. Profile plane contains
// the axis (XZ). Angles are radians via DEGREE().
const sk = cad.profile({
  plane: 'XZ',
  contours: [{
    segments: [
      { kind: 'line', x1: 5, y1: 0, x2: 20, y2: 0 },
      { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 12 },
      { kind: 'line', x1: 20, y1: 12, x2: 5, y2: 12 },
      { kind: 'line', x1: 5, y1: 12, x2: 5, y2: 0 },
    ],
  }],
})
const body = cad.revolve(sk, { axis: [0, 0, 1], angle: DEGREE(360) })
cad.exportStep(body, 'revolved-shell.step')