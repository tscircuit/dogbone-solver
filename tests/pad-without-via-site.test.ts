import { expect, test } from "bun:test"
import { DogboneFanoutSolver } from "lib"
import { smallGrid } from "./fixtures/small-grid"
import { snapshot } from "./fixtures/snapshot"
test("one pad without a via site withholds every dogbone", async () => {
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
  const solver = new DogboneFanoutSolver(input)
  solver.solve()
  expect(solver.failed).toBe(true)
  expect(() => solver.getOutput()).toThrow(
    "No complete local dogbone assignment",
  )
  await expect(
    snapshot(solver, "PAD OVER A BACK-SIDE PAD: no dogbone for any pad"),
  ).toMatchSvgSnapshot(import.meta.path)
})
