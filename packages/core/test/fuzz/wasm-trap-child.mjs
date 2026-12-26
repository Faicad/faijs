/**
 * P2-6 wasm trap canary child. Deliberately executes a WebAssembly
 * `unreachable` trap without catching it; the uncaught RuntimeError must
 * terminate only this child (non-zero exit, stderr mentions unreachable),
 * never the parent vitest worker.
 */
const bytes = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic + version
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,             // type: () -> ()
  0x03, 0x02, 0x01, 0x00,                         // function section
  0x07, 0x07, 0x01, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x00, // export "run"
  0x0a, 0x05, 0x01, 0x03, 0x00, 0x00, 0x0b,       // code: unreachable; end
])
const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes))
const run = instance.exports.run
run()