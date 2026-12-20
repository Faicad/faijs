const joints = [{ type: 'revolute', parent: 'part0', child: 'part1', axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, value: 0 }]
const dof = cad.mechanismDOF({ joints })
