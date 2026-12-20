const joints = [{ type: 'revolute', parent: 'part0', child: 'part1', axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, min: -180, max: 180, value: 0 }]
const ik = cad.inverseKinematics({ joints, endEffector: 'part1', target: { position: [10, 0, 0] } })
