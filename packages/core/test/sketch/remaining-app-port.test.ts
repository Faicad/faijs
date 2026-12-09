/**
 * Phase 10: FreeCAD remaining App-layer tests port — carbon copy, expression, placement.
 *
 * Source files:
 * - TestSketchCarbonCopyReverseMapping.py (1 App test)
 * - TestSketchExpression.py (1 App test)
 * - TestPlacementUpdate.py (4 GUI tests)
 *
 * Status tags:
 * - BLOCKED:fcstd-port: carbon copy test requires FCStd fixture (lives in fcstd-port repo)
 * - INCOMPATIBLE:expression: requires FreeCAD expression engine (D13: faijs uses JS)
 * - GUI: requires GUI runtime (host contract test, not faijs unit test)
 */
import { describe, it } from 'vitest'

describe('Remaining App-layer tests', () => {
  // BLOCKED:fcstd-port — test_CarbonCopyReverseMapping
  // This test loads a .FCStd file with 7 sketches and performs carbon copy
  // operations between them, verifying reverse mapping of geometry.
  // The FCStd fixture is at ../fcstd-port/test/FreeCAD/fixtures/.
  // The test must run in fcstd-port, not in faijs core (core cannot unpack FCStd).
  // faijs's carbonCopy function exists but the test requires the full FCStd pipeline.
  it.skip('test_CarbonCopyReverseMapping: BLOCKED:fcstd-port (requires FCStd fixture)', () => {
    // Port target: fcstd-port/test/FreeCAD/carbon-copy-port.test.ts
    // The test loads TestSketchCarbonCopyReverseMapping.FCStd, performs 5 carbon
    // copy operations, and verifies 46 geometry endpoints across 5 sketches.
  })

  // INCOMPATIBLE:expression — testConstraintWithExpression
  it.skip('testConstraintWithExpression: INCOMPATIBLE:expression (faijs uses JS expressions)', () => {
    // FreeCAD uses setExpression("Constraints[N]", ".Constraints.Length") to
    // bind constraint values to named expression references. faijs uses JS
    // expressions directly in the script — there is no separate expression
    // engine to test. The test also verifies circular reference detection,
    // which is a FreeCAD-specific runtime behavior.
  })

  // GUI tests — all 4 from TestPlacementUpdate.py
  it.skip('test_attachment_offset_updates_in_edit_mode: GUI (host contract test)', () => {
    // Requires FreeCADGui.ActiveDocument.setEdit() + EditingTransform.
    // This is a GUI-layer test for sketch placement updates during edit mode.
    // Belongs to app_faicad host-side contract tests.
  })

  it.skip('test_multiple_attachment_offset_updates: GUI (host contract test)', () => {
    // Same GUI dependency as above.
  })

  it.skip('test_no_update_when_not_editing: GUI (host contract test)', () => {
    // Same GUI dependency.
  })

  it.skip('test_unattached_sketch_placement_updates: GUI (host contract test)', () => {
    // Same GUI dependency.
  })
})
