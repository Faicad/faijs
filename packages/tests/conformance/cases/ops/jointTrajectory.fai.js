const joints = [{ type: 'revolute', parent: 'part0', child: 'part1', axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, min: -90, max: 90, value: 0 }]
const traj = cad.jointTrajectory({ joints, from: { part1: 0 }, to: { part1: 90 }, steps: 2 })
