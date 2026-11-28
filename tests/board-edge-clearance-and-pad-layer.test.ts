import { expect, test } from "bun:test"
import { DogboneFanoutSolver } from "../lib"
import { smallGrid } from "./fixtures/small-grid"

test("avoids out-of-bounds perimeter via sites near board edge and filters non-SMT/opposite-layer obstacles", () => {
  const base = smallGrid("top")
  const solver = new DogboneFanoutSolver({
    fanoutRoutingLayers: base.fanoutRoutingLayers,
    input: {
      ...base.input,
      minBoardEdgeClearance: 0.1,
      bounds: { minX: -2, maxX: 3, minY: -0.2, maxY: 3 },
      obstacles: [
        {
          type: "rect",
          shape: "circle",
          center: { x: 0, y: 0 },
          width: 0.35,
          height: 0.35,
          layers: ["bottom"],
          componentId: "C_bottom",
          connectedTo: ["bottom_cap_port"],
        },
        ...base.input.obstacles,
        {
          type: "rect",
          shape: "circle",
          center: { x: 0.15, y: 1.8 },
          width: 0.5,
          height: 0.5,
          layers: ["top", "inner1", "inner2", "bottom"],
          componentId: "U1",
          isNonPlatedHole: true,
          connectedTo: [],
        },
      ],
    },
  })

  solver.solve()
  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)

  const output = solver.getOutput()
  expect(output).toHaveLength(4)
  for (const trace of output) {
    const via = trace.route.find((pt) => pt.route_type === "via")
    expect(via).toBeDefined()
    if (via && via.route_type === "via") {
      expect(via.y).toBeGreaterThanOrEqual(0.05 - 1e-6)
    }
  }
})
