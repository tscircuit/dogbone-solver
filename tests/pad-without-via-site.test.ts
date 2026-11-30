import { expect, test } from "bun:test"
import { DogboneFanoutSolver } from "lib"
import { smallGrid } from "./fixtures/small-grid"
import { snapshot } from "./fixtures/snapshot"
test("a pad without a via site is left to the router; the others get dogbones", async () => {
  const input = smallGrid()
  // A back-side pad under the first ball covers each of its via sites.
  input.input.obstacles.push({
    type: "rect",
    center: { x: 0, y: 0 },
    width: 1.2,
    height: 1.2,
    layers: ["bottom"],
    connectedTo: [],
  })
  const solver = new DogboneFanoutSolver({
    ...input,
    allowUnassignedPads: true,
  })
  solver.solve()
  expect(solver.failed).toBe(false)
  expect(solver.unassignedConnectionNames).toEqual(["signal_0"])
  expect(solver.getOutput()).toHaveLength(3)
  await expect(
    snapshot(solver, "PAD OVER A BACK-SIDE PAD: 3 dogbones, 1 pad left"),
  ).toMatchSvgSnapshot(import.meta.path)
})
