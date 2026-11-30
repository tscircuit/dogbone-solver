import { expect, test } from "bun:test"
import { DogboneFanoutSolver } from "lib"
import { smallGrid } from "./fixtures/small-grid"
import { snapshot } from "./fixtures/snapshot"
test("two pads with one via site between them: one gets it, the other is left to the router", async () => {
  const input = smallGrid()
  // Back-side pads cover every via site of the two lower balls except the
  // one between them, so both pads can only use that site.
  for (const center of [
    { x: -0.4, y: -0.4 },
    { x: -0.4, y: 0.4 },
    { x: 0.4, y: 0.4 },
    { x: 1.2, y: -0.4 },
    { x: 1.2, y: 0.4 },
  ])
    input.input.obstacles.push({
      type: "rect",
      center,
      width: 0.2,
      height: 0.2,
      layers: ["bottom"],
      connectedTo: [],
    })
  const solver = new DogboneFanoutSolver({
    ...input,
    allowUnassignedPads: true,
  })
  solver.solve()
  expect(solver.failed).toBe(false)
  // The first of two equally constrained pads keeps the shared site.
  expect(solver.unassignedConnectionNames).toEqual(["signal_1"])
  const vias = solver
    .getOutput()
    .map((trace) => trace.route.find((point) => point.route_type === "via"))
  expect(vias).toHaveLength(3)
  expect(vias).toContainEqual(expect.objectContaining({ x: 0.4, y: -0.4 }))
  await expect(
    snapshot(solver, "ONE SITE FOR TWO PADS: 3 dogbones, 1 pad left"),
  ).toMatchSvgSnapshot(import.meta.path)
})
