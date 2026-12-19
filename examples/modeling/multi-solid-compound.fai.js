// WP-09 template: multi-solid-compound
// Multiple solids modeled independently and combined as a compound (assembly).
// Each member is created from a deterministic primitive; do not union them if
// they are meant to stay separate solids. STEP export preserves all members.
const body = cad.box(40, 24, 8, { pnt: [-20, -12, 0] })
const boss = cad.cylinder(6, 10, { pnt: [0, 0, 8] })
const pin = cad.cylinder(2, 16, { pnt: [12, 0, 0] })
const assembly = cad.compound([body, boss, pin])
cad.exportStep(assembly, 'multi-solid-compound.step')