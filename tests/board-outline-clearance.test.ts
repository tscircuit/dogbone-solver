import { expect, test } from "bun:test"
import { DogboneFanoutSolver } from "../lib/dogbone-fanout-solver"
import type { SimpleRouteJson } from "../lib/types"

test("enforces polygon board outline clearance when choosing dogbone via sites", () => {
  // Inverted L-shaped board: missing bottom-right cutout (x > 5, y < 5).
  const outline = [
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 5, y: 5 },
    { x: 10, y: 5 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ]

  // 2x2 BGA sitting immediately above the concave cutout edge y = 5 (at x = 6..7).
  // Downward dogbone sites (y = 5.0 or y = 4.6) violate the board outline edge y = 5
  // (required via center y >= 5 + 0.45/2 + 0.25 = 5.475), while upward/inward sites are legal.
  const pads = [
    { id: "p00", x: 6.0, y: 5.5 },
    { id: "p10", x: 6.8, y: 5.5 },
    { id: "p01", x: 6.0, y: 6.3 },
    { id: "p11", x: 6.8, y: 6.3 },
  ]

  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaDiameter: 0.45,
    minViaHoleDiameter: 0.2,
    minTraceToPadEdgeClearance: 0.1,
    minBoardEdgeClearance: 0.25,
    bounds: { minX: 0, maxX: 10, minY: 0, maxY: 10 },
    outline,
    obstacles: pads.map((pad) => ({
      type: "rect",
      shape: "circle",
      componentId: "U1",
      layers: ["top"],
      center: { x: pad.x, y: pad.y },
      width: 0.3,
      height: 0.3,
      connectedTo: [pad.id],
    })),
    connections: [
      {
        name: "sig_edge",
        pointsToConnect: [
          { x: 6.0, y: 5.5, layer: "top", pcb_port_id: "p00" },
          { x: 9, y: 9, layer: "bottom", pointId: "exit_edge" },
        ],
      },
    ],
  }

  const solver = new DogboneFanoutSolver({ input })
  solver.solve()
  expect(solver.failed).toBe(false)

  const traces = solver.getOutput()
  expect(traces).toHaveLength(1)
  const via = traces[0]!.route.find((pt) => pt.route_type === "via")!
  expect(via).toBeDefined()

  // For x > 5, the horizontal cutout edge is at y = 5, so any legal via must have
  // y >= 5 + viaDiameter/2 + boardEdgeClearance = 5.475.
  const margin = 0.45 / 2 + 0.25
  expect(via.y).toBeGreaterThanOrEqual(5 + margin - 1e-6)
})

test("rejects dogbone assignment when all via candidates fall outside polygon outline", () => {
  // Small triangular/notched board where only the pads themselves are near the notch tip
  // and all candidate sites around pad (6.0, 5.25) violate outline clearance.
  const outline = [
    { x: 5.5, y: 5.0 },
    { x: 7.3, y: 5.0 },
    { x: 7.3, y: 6.6 },
    { x: 5.5, y: 6.6 },
  ]

  const pads = [
    { id: "p00", x: 6.0, y: 5.4 },
    { id: "p10", x: 6.8, y: 5.4 },
    { id: "p01", x: 6.0, y: 6.2 },
    { id: "p11", x: 6.8, y: 6.2 },
  ]

  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaDiameter: 0.45,
    minViaHoleDiameter: 0.2,
    minTraceToPadEdgeClearance: 0.1,
    minBoardEdgeClearance: 0.5,
    bounds: { minX: 0, maxX: 12, minY: 0, maxY: 12 },
    outline,
    obstacles: pads.map((pad) => ({
      type: "rect",
      shape: "circle",
      componentId: "U1",
      layers: ["top"],
      center: { x: pad.x, y: pad.y },
      width: 0.3,
      height: 0.3,
      connectedTo: [pad.id],
    })),
    connections: pads.map((pad) => ({
      name: `sig_${pad.id}`,
      pointsToConnect: [
        { x: pad.x, y: pad.y, layer: "top", pcb_port_id: pad.id },
        { x: 6.4, y: 5.8, layer: "bottom", pointId: `exit_${pad.id}` },
      ],
    })),
  }

  const solver = new DogboneFanoutSolver({ input })
  solver.solve()
  expect(solver.failed).toBe(true)
})
