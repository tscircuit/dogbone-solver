import { expect, test } from "bun:test"
import { validateRoutedCopperDrc } from "@tscircuit/fanout-solver"
import { DogboneFanoutSolver, type DogboneFanoutSolverInput } from "lib"
import type { Obstacle } from "lib/types"
import am3352 from "./fixtures/am3352.json"

function buildChainedGridInput(): DogboneFanoutSolverInput {
  const orderedPadCoords: Array<[number, number]> = [
    [0, 0.8],
    [0.8, 0.8],
    [1.6, 0.8],
    [2.4, 0.8],
    [0.8, 0],
    [1.6, 0],
    [2.4, 0],
    [0, 0],
  ]

  const pads: Obstacle[] = orderedPadCoords.map(([x, y], index) => ({
    type: "rect",
    shape: "circle",
    center: { x, y },
    width: 0.4,
    height: 0.4,
    layers: ["top"],
    componentId: "u1",
    connectedTo: [`signal_${index}`],
  }))
  // Block interstitial sites so:
  // - (1.6, 0.8) and (2.4, 0.8) share only (2.0, 1.2) -> one must stay unassigned
  // - (0, 0.8) takes (-0.4, 0.4), leaving (0, 0) needing (0.4, -0.4)
  // - (0.8, 0), (1.6, 0), (2.4, 0) each have two bottom-row sites and initially
  //   claim (0.4, -0.4), (1.2, -0.4), (2.0, -0.4), so fitting (0, 0) requires
  //   shifting all three right by one pitch.
  const blockers: Obstacle[] = [
    { x: -0.4, y: -0.4 },
    { x: -0.4, y: 1.2 },
    { x: 0.4, y: 0.4 },
    { x: 1.2, y: 0.4 },
    { x: 2.0, y: 0.4 },
    { x: 2.8, y: 0.4 },
    { x: 1.2, y: 1.2 },
    { x: 2.8, y: 1.2 },
  ].map((center) => ({
    type: "rect",
    center,
    width: 0.2,
    height: 0.2,
    layers: ["bottom"],
    connectedTo: [],
  }))

  const connections = orderedPadCoords.map(([x, y], index) => ({
    name: `signal_${index}`,
    source_trace_id: `source_${index}`,
    pointsToConnect: [{ x, y, layer: "top", pcb_port_id: `pad_${index}` }],
  }))

  return {
    input: {
      layerCount: 4,
      minTraceWidth: 0.1,
      minViaPadDiameter: 0.3,
      minViaHoleDiameter: 0.15,
      minTraceToPadEdgeClearance: 0.1,
      minViaEdgeToPadEdgeClearance: 0.1,
      minViaHoleEdgeToViaHoleEdgeClearance: 0.15,
      minBoardEdgeClearance: 0.1,
      bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
      obstacles: [...pads, ...blockers],
      connections,
      traces: [],
      buses: [],
      differentialPairs: [],
    },
    fanoutRoutingLayers: ["inner2"],
    allowUnassignedPads: true,
  }
}

test("allowUnassignedPads shifts earlier sites instead of dropping an assignable pad", () => {
  const params = buildChainedGridInput()
  const solver = new DogboneFanoutSolver(params)
  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.unassignedConnectionNames).toEqual(["signal_3"])
  const traces = solver.getOutput()
  expect(traces).toHaveLength(7)

  const nameByPortId = new Map(
    params.input.connections.map((c) => [
      c.pointsToConnect[0]!.pcb_port_id!,
      c.name,
    ]),
  )
  const auditInput = { ...params.input, traces: [] }
  const drc = validateRoutedCopperDrc({
    inputSrj: auditInput,
    routedSrj: {
      ...auditInput,
      traces: traces.map((trace) => ({
        ...trace,
        connection_name: nameByPortId.get(trace.connectsTo![0]!)!,
      })),
    },
    clearance: params.input.minTraceToPadEdgeClearance!,
    allowBlindAndBuriedVias: false,
  })
  expect(drc.issues).toEqual([])
  expect(drc.valid).toBe(true)
})

test("AM3352 with one shared interior site leaves only that conflicting pad unassigned", () => {
  const params = structuredClone(am3352) as DogboneFanoutSolverInput
  // Block 5 of the 6 adjacent interstitial sites around the interior ball pair
  // (-4.4, -4.4) and (-3.6, -4.4), leaving them only (-4.0, -4.8).
  for (const center of [
    { x: -4.8, y: -4.8 },
    { x: -4.8, y: -4.0 },
    { x: -4.0, y: -4.0 },
    { x: -3.2, y: -4.8 },
    { x: -3.2, y: -4.0 },
  ]) {
    params.input.obstacles.push({
      type: "rect",
      center,
      width: 0.2,
      height: 0.2,
      layers: ["bottom"],
      connectedTo: [],
    })
  }

  const solver = new DogboneFanoutSolver({
    ...params,
    allowUnassignedPads: true,
  })
  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.unassignedConnectionNames).toHaveLength(1)
  const traces = solver.getOutput()
  expect(traces).toHaveLength(323)

  const droppedConnection = params.input.connections.find(
    (c) => c.name === solver.unassignedConnectionNames[0],
  )!
  const droppedPoint = droppedConnection.pointsToConnect[0]!
  expect(
    Math.hypot(droppedPoint.x - -3.6, droppedPoint.y - -4.4) < 1e-4 ||
      Math.hypot(droppedPoint.x - -4.4, droppedPoint.y - -4.4) < 1e-4,
  ).toBe(true)

  const nameByPortId = new Map(
    params.input.connections.map((c) => [
      c.pointsToConnect[0]!.pcb_port_id!,
      c.name,
    ]),
  )
  const auditInput = { ...params.input, traces: [] }
  const drc = validateRoutedCopperDrc({
    inputSrj: auditInput,
    routedSrj: {
      ...auditInput,
      traces: traces.map((trace) => ({
        ...trace,
        connection_name: nameByPortId.get(trace.connectsTo![0]!)!,
      })),
    },
    clearance: params.input.minTraceToPadEdgeClearance!,
    allowBlindAndBuriedVias: false,
  })
  expect(drc.issues).toEqual([])
  expect(drc.valid).toBe(true)
})
