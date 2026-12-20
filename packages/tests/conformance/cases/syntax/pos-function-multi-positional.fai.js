function mk(w, d, h) {
  return cad.box(w, d, h)
}
const b = mk(10, 20, 30)
const v = cad.volume(b)
